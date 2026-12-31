// `opendual setup`, on a server or beside `npx opendual`: who the owner is, what they do, what OpenDual thinks with, and
// their apps. Another program can give the model alone, without questions.
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { modelsFor, providerFor } from "@opendual/host";
import { secretRedactor } from "@opendual/host/config";
import { keyOrigin } from "@opendual/host/owner-controls";
import { workerEnvironment } from "@opendual/host/saved-keys";
import { testServerModel } from "@opendual/host/server-config";
import type { HostClient } from "@opendual/host-client";
import { planFor, setupInput, type Plan } from "@opendual/conversation";
import { codexSignInSchema, codexStatusSchema, dualSchema, dualStateSchema, isLocal, modelsSchema, presets, professionsSchema, settingsSchema, type Preset, type Settings } from "@opendual/protocol";
import { controlResponseSchema, startedSchema } from "@opendual/protocol/controls";
import { connect } from "./host-chat.ts";
import { zonesOf } from "./places.ts";
import { terminalText } from "./terminal.ts";

/** Services a key can be typed for here. A custom address is set in the desktop app. */
const services = presets.filter(({ id }) => id !== "custom");

export const SETUP_USAGE = `Usage: opendual setup [options]

Without options it asks who you are, what you do and what OpenDual should think with.
To choose only the model, without questions:

  --service <id>       ${services.map(({ id }) => id).join(", ").replace(/(.{1,52})(?:, |$)/g, (_, line: string) => `${line}\n                       `).trimEnd()}
                       (codex is a ChatGPT plan: it prints a page and a code to enter there)
  --model <id>         The model. With a key, leave it out to see the ones on offer.
                       A ChatGPT plan has a model of its own.
  --name <name>        Your name, with --time-zone. The desktop app asks if you leave them out.
  --time-zone <zone>   Such as Europe/London

The API key is read from standard input, so it is never part of a command:

  opendual setup --service anthropic --model MODEL < key.txt
`;

/** How setup talks to whoever runs it. */
export interface Prompts {
  /** Somebody is there to answer. */
  interactive: boolean;
  say(text: string): void;
  ask(question: string): Promise<string>;
  /** Like `ask`, without showing what is typed. */
  secret(question: string): Promise<string>;
  /** All of standard input. */
  piped(): Promise<string>;
}

/** The owner pressed Ctrl+C or Ctrl+D. */
class Stopped extends Error {}

function question(prompt: string, output: Writable): Promise<string> {
  const lines = createInterface({ input: stdin, output, terminal: true });
  return new Promise((resolve, reject) => {
    // Ctrl+C and Ctrl+D close it without an answer.
    lines.once("close", () => reject(new Stopped("Setup stopped. Run it again to finish.")));
    lines.question(prompt).then((answer) => { resolve(answer.trim()); lines.close(); }, reject);
  });
}

const terminal: Prompts = {
  interactive: Boolean(stdin.isTTY && stdout.isTTY),
  say: (line) => console.log(terminalText(line)),
  ask: (prompt) => question(prompt, stdout),
  async secret(prompt) {
    stdout.write(prompt);
    try {
      return await question("", new Writable({ write: (_chunk, _encoding, done) => done() }));
    } finally {
      stdout.write("\n");
    }
  },
  piped: () => text(stdin),
};

async function choose(prompts: Prompts, title: string, options: string[]): Promise<number> {
  prompts.say(`${title}\n\n${options.map((option, index) => `  ${index + 1}. ${option}`).join("\n")}\n`);
  for (;;) {
    const picked = Number(await prompts.ask(`Choose 1 to ${options.length}: `));
    if (Number.isInteger(picked) && picked >= 1 && picked <= options.length) return picked - 1;
  }
}

/** Some services offer hundreds of models, so typing part of a name narrows the list. */
async function pickModel(prompts: Prompts, models: string[]): Promise<string> {
  let shown = models;
  for (;;) {
    const short = shown.length <= 30;
    prompts.say(short ? `\n${shown.map((id, index) => `  ${index + 1}. ${id}`).join("\n")}\n` : `\n${shown.length} models. Type part of a name to see fewer.\n`);
    const answer = await prompts.ask(short ? "Choose a model, by number or name: " : "Model: ");
    const picked = models.find((id) => id === answer) ?? (short && /^\d+$/.test(answer) ? shown[Number(answer) - 1] : undefined);
    if (picked) return picked;
    const found = models.filter((id) => id.toLowerCase().includes(answer.toLowerCase()));
    if (!found.length) prompts.say("No model has that in its name.");
    shown = found.length ? found : models;
  }
}

/** Longer than the host waits for Codex. */
const CODEX_MS = 30_000;

async function connectChatGpt(client: HostClient, { say }: Prompts): Promise<void> {
  const status = () => client.request("/v1/engines/codex", codexStatusSchema, undefined, "GET", CODEX_MS);
  let now = await status();
  if (!now.found) throw new Error("A ChatGPT plan needs Codex, which is missing on this server.");
  if (!now.signedIn) {
    const { url } = await client.request("/v1/engines/codex/sign-in", codexSignInSchema, {}, "POST", CODEX_MS);
    now = await status();
    say(`\nOpen this page on any device and sign in to ChatGPT:\n\n  ${url}\n${now.code ? `\nEnter this code there:\n\n  ${now.code}\n` : ""}\nWaiting for you to finish there. This takes up to 10 minutes.`);
    while (now.signingIn) {
      await delay(1_000);
      now = await status();
    }
    if (!now.signedIn) throw new Error(now.problem ?? "ChatGPT was not connected. Run setup again.");
  }
  say("ChatGPT is connected.");
}

/** Waits until the host that answers is no longer the one that was asked to restart. */
async function restarted(client: HostClient, before: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const now = await client.request("/v1/restart", startedSchema).catch(() => undefined);
    if (now && now.started !== before) return;
    if (Date.now() > deadline) throw new Error("The key is saved, but OpenDual did not start again. Look at its log, then run setup again.");
    await delay(250);
  }
}

function options(args: string[]) {
  try {
    return parseArgs({ args, options: {
      service: { type: "string" }, model: { type: "string" }, name: { type: "string" }, "time-zone": { type: "string" }, help: { type: "boolean" },
      /** For what starts this by itself: ask only while setup is not finished. */
      "if-new": { type: "boolean" },
    } }).values;
  } catch {
    // Node's own message repeats what was typed, which may be a key given in the wrong place.
    throw new Error(`Check the options.\n\n${SETUP_USAGE}`);
  }
}

/** Connects a service and tries a model of it. Saves the key, and leaves the choice of model to the caller. */
async function connectModel(client: HostClient, prompts: Prompts, { name, provider, baseUrl, keys }: Preset, wanted?: string): Promise<string> {
  if (provider === "codex") {
    await connectChatGpt(client, prompts);
    if (wanted !== undefined) {
      const { models } = await client.request("/v1/models", modelsSchema, { provider }, "POST", CODEX_MS);
      if (!models.some(({ id }) => id === wanted)) throw new Error(`Your ChatGPT plan does not offer ${wanted}. It offers: ${models.map(({ id }) => id).join(", ")}.`);
    }
    return wanted ?? "default";
  }
  let key = "";
  if (!isLocal(baseUrl)) {
    if (prompts.interactive && keys) prompts.say(`\nCreate a key at ${keys}`);
    key = (prompts.interactive ? await prompts.secret(`${name} API key (it stays hidden): `) : await prompts.piped()).trim();
    if (!/^\S{1,4096}$/.test(key)) throw new Error(key ? "An API key has no spaces. Nothing was changed." : "No API key was given. Nothing was changed.");
  }
  const current = await client.request("/v1/settings", settingsSchema);
  // Only this process has the key until it has worked, in the environment the host will have with it.
  const environment = workerEnvironment(process.env, !key ? {} : provider === "anthropic" ? { anthropic: key } : { [provider]: { [keyOrigin(baseUrl)]: key } });
  for (const variable of Object.keys(process.env)) if (!(variable in environment)) delete process.env[variable];
  Object.assign(process.env, environment);
  const safe = secretRedactor(process.env);
  let models: string[] = [];
  try {
    models = (await modelsFor(provider, baseUrl)).map(({ id }) => id);
  } catch (error) {
    // A service may not list its models. Then the call below decides.
    if (wanted === undefined) throw new Error(`Could not get the models from ${name}. ${isLocal(baseUrl) ? "Is it running?" : "Check the key."} Nothing was changed.\n${safe(error instanceof Error ? error.message : "").slice(0, 300)}`);
  }
  if (wanted === undefined && !prompts.interactive) throw new Error(`Add --model with one of these. Nothing was changed.\n${models.join("\n")}`);
  if (wanted === undefined && !models.length) throw new Error(`${name} lists no models for this key. Nothing was changed.`);
  const model = wanted ?? await pickModel(prompts, models);
  if (!settingsSchema.shape.model.safeParse(model).success) throw new Error("That model name cannot be used. Nothing was changed.");
  prompts.say(`Trying ${model}...`);
  try {
    await testServerModel(providerFor({ ...current, provider, baseUrl, model }));
  } catch {
    throw new Error(models.length && !models.includes(model)
      ? `${name} does not offer ${model}. Nothing was changed. It offers:\n${models.join("\n")}`
      : `${model} from ${name} did not answer. Check the key, and that it may use this model. Nothing was changed.`);
  }
  if (key) await control(client, "saveKey", [provider, key, baseUrl]);
  return model;
}

/** One of the owner's controls, and the restart that puts it to use. */
async function control(client: HostClient, method: "saveKey" | "saveAppsKey", args: unknown[]): Promise<void> {
  const saved = await client.request("/v1/control", controlResponseSchema, { method, args }, "POST", 60_000);
  if (saved.restarting) await restarted(client, saved.started);
}

/** Saves the model. Without the owner's name setup is not over: the app asks for it, with this model already chosen. */
async function saveModel(client: HostClient, { provider, baseUrl }: Preset, model: string, named: Settings["owner"]): Promise<void> {
  try {
    const settings = await client.request("/v1/settings", settingsSchema);
    const owner = named ?? settings.owner;
    // The fast model belongs to its service.
    const fastModel = settings.provider === provider && settings.baseUrl === baseUrl ? settings.fastModel : undefined;
    await client.request("/v1/settings", settingsSchema, { ...settings, provider, baseUrl, model, fastModel, owner, setupDone: Boolean(owner) }, "PUT");
  } catch (cause) {
    throw new Error("The model was not changed, but a new key or ChatGPT sign-in was kept. Run setup again.", { cause });
  }
}
const modelName = ({ name }: Preset, model: string) => model === "default" ? "your ChatGPT plan" : `${model}, from ${name}`;

async function askOwner(prompts: Prompts, known: Settings["owner"]): Promise<NonNullable<Settings["owner"]>> {
  const ownerSchema = settingsSchema.shape.owner.unwrap();
  let name = "";
  while (!ownerSchema.shape.name.safeParse(name).success) name = await prompts.ask(`What should I call you? ${known ? `[${known.name}] ` : ""}`) || known?.name || "";
  for (;;) {
    const place = await prompts.ask(`Which city or country are you in? ${known ? `[${known.timeZone}] ` : ""}`) || known?.timeZone || "";
    const zones = zonesOf(place);
    if (!zones.length) {
      if (place) prompts.say("I don't know that place. Try your country, or a bigger city nearby.");
      continue;
    }
    const timeZone = zones[zones.length > 1 ? await choose(prompts, "\nWhich one is closest?", zones.map((zone) => zone.slice(zone.indexOf("/") + 1).replaceAll("_", " "))) : 0]!;
    prompts.say(`It is ${new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format()} there now.`);
    return { name: name.trim(), timeZone };
  }
}

async function askWork(client: HostClient, prompts: Prompts): Promise<Plan> {
  const professions = await client.request("/v1/professions", professionsSchema);
  const profession = professions[await choose(prompts, "What do you do? I take on your line of work.", professions.map(({ title }) => title))]!;
  const plan = planFor(profession, () => crypto.randomUUID());
  while (!dualSchema.shape.title.safeParse(plan.title).success) plan.title = await prompts.ask("What do you do, in a few words? ");
  // Nobody is asked about bots here, so none are made. The owner adds them in a chat or in the app.
  return { ...plan, bots: [] };
}

/** Returns nothing when the owner wants to decide later, or to keep the model they have. */
async function askModel(client: HostClient, prompts: Prompts, settings: Settings): Promise<{ service: Preset; model: string } | undefined> {
  const first = ["codex", "anthropic", "openai", "gemini", "openrouter"].map((id) => services.find((service) => service.id === id)!);
  const rest = services.filter((service) => !first.includes(service) && (process.env.OPENDUAL_VPS !== "1" || !isLocal(service.baseUrl)));
  const labels = ["Your ChatGPT plan, no key needed", "Claude, with an API key", "OpenAI, with an API key", "Google Gemini, with an API key", "OpenRouter, one key for many models"];
  for (;;) {
    const picked = await choose(prompts, "What should I think with?", [...labels, "Another service", settings.setupDone ? "Keep what I have" : "Decide later"]);
    if (picked > first.length) return undefined;
    const service = picked === first.length ? rest[await choose(prompts, "\nWhich one?", rest.map(({ name, baseUrl }) => isLocal(baseUrl) ? `${name}, on this computer` : name))]! : first[picked]!;
    try {
      const model = await connectModel(client, prompts, service);
      prompts.say(`That works. I think with ${modelName(service, model)}.`);
      return { service, model };
    } catch (error) {
      if (error instanceof Stopped || !(error instanceof Error)) throw error;
      prompts.say(`\n${error.message}\n`); // and ask again
    }
  }
}

async function askApps(client: HostClient, prompts: Prompts): Promise<void> {
  prompts.say("Should I work with your Gmail, calendar and other apps?\nThat takes a free key from https://platform.composio.dev. You can also do it later, in Settings.\n");
  for (;;) {
    const key = await prompts.secret("Composio key (it stays hidden), or Enter to skip: ");
    if (!key) return;
    try {
      await control(client, "saveAppsKey", [key]);
      return prompts.say("That works. Ask me in a chat to connect an app, such as Gmail.");
    } catch (error) {
      if (error instanceof Stopped || !(error instanceof Error)) throw error;
      prompts.say(error.message);
    }
  }
}

/** The questions for a person. Each answer is saved before the next part, so stopping halfway loses nothing. */
async function guide(client: HostClient, prompts: Prompts): Promise<void> {
  const part = (number: number, title: string) => prompts.say(`\n  ${number} of 4  ${title}\n`);
  const before = await client.request("/v1/settings", settingsSchema);
  part(1, "You");
  const owner = await askOwner(prompts, before.owner);
  await client.request("/v1/settings", settingsSchema, { ...before, owner }, "PUT");

  part(2, "Your work");
  const { dual } = await client.request("/v1/dual", dualStateSchema);
  if (dual) prompts.say(`I already know: ${dual.title}. You can change it in the app.`);
  else await client.request("/v1/dual/setup", dualStateSchema, setupInput(await askWork(client, prompts), null), "POST");

  part(3, "My mind");
  const chosen = await askModel(client, prompts, before);
  if (chosen) await saveModel(client, chosen.service, chosen.model, owner);

  part(4, "Your apps");
  await askApps(client, prompts);
  prompts.say(chosen || before.setupDone
    ? `\nHi ${owner.name}. I'm awake${process.env.OPENDUAL_VPS === "1" ? ", and I stay awake when your computer is off" : ""}.`
    : `\nHi ${owner.name}. I know you now, but I can't think until you choose a model. The app asks when you open it.`);
}

/** Where the owner goes next. The installer and `npx opendual` say it themselves. */
const NEXT = `
Open me in a browser:  sudo docker compose exec web opendual-web link
Talk to me here:       sudo docker compose exec host opendual
Or use the desktop app: Settings, then Server.`;

export async function setup(args: string[], prompts: Prompts = terminal): Promise<void> {
  const values = options(args);
  if (values.help) return prompts.say(SETUP_USAGE);
  const started = process.env.OPENDUAL_SETUP; // "installer" or "npm", which start this and go on after it
  if (process.env.OPENDUAL_VPS !== "1" && started !== "npm") throw new Error("This sets up a server. On your own computer, the desktop app does it.");
  if ((values.name === undefined) !== (values["time-zone"] === undefined)) throw new Error("Give --name and --time-zone together.");
  const named = settingsSchema.shape.owner.safeParse(values.name === undefined ? undefined : { name: values.name, timeZone: values["time-zone"] });
  if (!named.success) throw new Error("Check --name and --time-zone. A time zone looks like Europe/London.");
  if (values.service === undefined && !prompts.interactive) throw new Error(`Nobody is here to answer, so give --service.\n\n${SETUP_USAGE}`);

  const client = connect();
  if (values["if-new"]) {
    if ((await client.request("/v1/settings", settingsSchema)).setupDone) return;
  }
  if (values.service === undefined) {
    await guide(client, prompts);
    if (!started) prompts.say(NEXT);
    return;
  }
  const service = services.find(({ id }) => id === values.service);
  if (!service) throw new Error(`There is no service called ${values.service}. Use one of: ${services.map(({ id }) => id).join(", ")}.`);
  const model = await connectModel(client, prompts, service, values.model);
  await saveModel(client, service, model, named.data);
  prompts.say(`\nDone. OpenDual now thinks with ${modelName(service, model)}.`);
  if (!started) prompts.say(NEXT);
}
