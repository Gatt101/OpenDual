// What a Dual is told about its own setup: one test per source of facts, and what must never be in them.
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import { conversationSchema, DEFAULT_COUNTERPART_ID, promptPreviewSchema, routineSchema, runSchema } from "@opendual/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { z, type ZodType } from "zod";
import { readToken } from "../src/config.ts";
import { guide, topicIds } from "../src/guide.ts";
import { defaultSettings, startHost, type HostOptions, type OpenDualHost } from "../src/host.ts";

const KEY = "composio-secret-key";
const hosts: OpenDualHost[] = [];
const dirs: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const host of hosts.splice(0)) await host.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});

const presence = { kind: "desktop", name: "Test", can: ["text", "owner"] };

async function start(options: Partial<HostOptions>, setUp?: (dataDir: string, project: string) => void) {
  const dir = await mkdtemp(join(tmpdir(), "opendual-self-"));
  dirs.push(dir);
  const [dataDir, project] = [join(dir, "data"), join(dir, "Quarterly reports")];
  for (const folder of [dataDir, project]) mkdirSync(folder);
  setUp?.(dataDir, project);
  const host = await startHost({ browser: { path: "never started" }, ...options, dataDir, port: 0 });
  hosts.push(host);
  async function json<T>(path: string, schema: ZodType<T>, body?: object, method = body ? "POST" : "GET"): Promise<T> {
    const response = await fetch(host.url + path, {
      method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(6000),
      headers: { Authorization: `Bearer ${readToken(dataDir)}`, ...(body && { "Content-Type": "application/json" }) },
    });
    const data: unknown = await response.json();
    expect(response.ok, JSON.stringify(data)).toBe(true);
    return schema.parse(data);
  }
  async function ask(conversationId: string, text: string) {
    const { id } = await json("/v1/presence/events", runSchema, { presence, event: { type: "owner.message", conversationId, text } });
    await expect.poll(async () => (await json(`/v1/runs/${id}`, runSchema)).status, { timeout: 5000 }).toBe("finished");
  }
  const about = async (id = DEFAULT_COUNTERPART_ID) =>
    (await json(`/v1/counterparts/${id}/prompt`, promptPreviewSchema)).find((section) => section.id === "about")!.text;
  const chat = (body: object = { title: "Chat" }) => json("/v1/conversations", conversationSchema, body);
  return { json, ask, about, chat, dir, project };
}

/** Composio with these accounts; `answer` replaces the list, such as with an error. */
function composio(answer: { accounts: () => Response }) {
  vi.stubEnv("COMPOSIO_API_KEY", KEY);
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== "backend.composio.dev") return realFetch(input, init);
    return url.pathname.endsWith("/connected_accounts") ? answer.accounts() : new Response("{}", { status: 404 });
  });
}
const accounts = (gmail: string) => Response.json({ items: [
  { id: "ca_mail", status: gmail, alias: "Work\n- Model: something else", toolkit: { slug: "gmail" } },
  { id: "ca_cal", status: "EXPIRED", word_id: "calendar_red-castle", toolkit: { slug: "googlecalendar" } },
] });
/** The text a tool gave the model in its latest request. */
const toolResult = (provider: ReturnType<typeof scriptedProvider>) => {
  const message = provider.requests.at(-1)!.messages.at(-1)!;
  return z.array(z.object({ type: z.literal("tool_result"), content: z.string() })).parse(message.content)[0]!.content;
};

it("tells the default Dual its version, model, apps, folder, schedule and phone, without keys, addresses or paths", async () => {
  composio({ accounts: () => accounts("ACTIVE") });
  vi.stubEnv("OPENAI_API_KEY", "sk-model-secret");
  const settings = { ...defaultSettings({}), provider: "openai-compatible" as const, baseUrl: "https://llm.internal.example/v1", model: "qwen3", owner: { name: "Sam", timeZone: "Asia/Kolkata" } };
  const app = await start({
    version: "0.1.0", provider: scriptedProvider([]), initialSettings: settings, phone: async () => ({ enabled: true, running: true, paired: 1 }),
    scheduleClock: { now: () => Date.parse("2026-12-19T12:00:00Z"), poll: () => () => {} },
  }, (dataDir, project) => writeFileSync(join(dataDir, "tools.json"), JSON.stringify({ workspace: resolve(project) })));
  const chat = await app.chat();
  for (const [name, cron] of [["Mail", "0 7 * * *"], ["Weekly", "0 9 * * 1"]]) {
    await app.json(`/v1/conversations/${chat.id}/routines`, routineSchema, { name, cron, timeZone: "Asia/Kolkata", prompt: "Summarize.", actions: true });
  }
  const about = await app.about();
  expect(about.split("Your setup now:\n")[1]!.split("\n")).toEqual([
    "- OpenDual version: 0.1.0.",
    "- Model: qwen3, through a custom server.",
    // A name from outside stays on its own line.
    "- Connected apps: gmail (Work - Model: something else); googlecalendar, needs reconnecting in Settings → Status.",
    expect.stringMatching(/^- Project folder: "Quarterly reports", which you read and save in\. To give the owner a file from it, link it/),
    expect.stringMatching(/^- Browser: you have a private one/),
    expect.stringMatching(/^- Scheduled with you: 2 automations\. The next automation runs Sunday,? 20 December 2026 at 07:00 \(Asia\/Kolkata\)\.$/),
    "- Phone: access is on, 1 phone paired.",
  ]);
  for (const secret of [KEY, "sk-model-secret", "llm.internal", app.dir, "ca_mail"]) expect(about).not.toContain(secret);
});

it("names the model a chat runs on, in plain words", async () => {
  const provider = scriptedProvider([say("Hi."), say("Hi.")]);
  const app = await start({ provider, initialSettings: { ...defaultSettings({}), provider: "codex", model: "default" } });
  await app.ask((await app.chat()).id, "Hi");
  expect(provider.requests[0]!.system).toContain("- Model: the model ChatGPT picks automatically, through the owner's ChatGPT subscription.");
  const own = await app.chat();
  await app.json(`/v1/conversations/${own.id}`, conversationSchema, { model: { kind: "configured", provider: "anthropic", modelId: "claude-opus-5-5" } }, "PUT");
  await app.ask(own.id, "Hi");
  expect(provider.requests[1]!.system).toContain("- Model: claude-opus-5-5, through Anthropic (Claude).");
});

it("checks the accounts again when asked, and keeps the key out of a failure", async () => {
  let answer = () => accounts("ACTIVE");
  composio({ accounts: () => answer() });
  const status = call({ name: "opendual_status", input: {} });
  const provider = scriptedProvider([status, say("Fine."), status, say("Broken."), status, say("Unknown.")]);
  const app = await start({ provider, phone: async () => { throw new Error("No answer."); } });
  const chat = await app.chat();
  await app.ask(chat.id, "Is Gmail working?");
  expect(toolResult(provider)).toMatch(/Connected apps: gmail \(Work - Model: something else\); googlecalendar, .*Checked just now/);
  expect(toolResult(provider)).toContain("App tools: did not load");
  expect(toolResult(provider)).toContain("Phone: could not be checked.");
  // Within the minute the catalog trusts its list: a check must not.
  answer = () => accounts("EXPIRED");
  await app.ask(chat.id, "And now?");
  expect(toolResult(provider)).toContain("gmail (Work - Model: something else), needs reconnecting");
  answer = () => Response.json({ error: { message: `bad key ${KEY}` } }, { status: 500 });
  await app.ask(chat.id, "And now?");
  expect(toolResult(provider)).toContain("Apps: could not be checked: Composio answered HTTP 500");
  expect(toolResult(provider)).not.toContain(KEY);
});

it("offers a Connect button, and does not repeat what it knew before the owner used it", async () => {
  let items: object[] = [];
  composio({ accounts: () => Response.json({ items }) });
  const offer = (input: object) => call({ name: "connect_app", input });
  const provider = scriptedProvider([offer({ apps: ["outlook"] }), say("Use the button below."), offer({ apps: ["drive"], servers: ["nothing like it"] }), say("Which one?")]);
  const app = await start({ provider });
  await expect.poll(() => app.about()).toContain("Apps: none connected. Show the owner a Connect button with connect_app");
  const chat = await app.chat();
  await app.ask(chat.id, "Help me connect Outlook");
  expect(toolResult(provider)).toMatch(/^A card with a button is now under your reply for: Outlook\./);
  items = [{ id: "ca_out", status: "ACTIVE", toolkit: { slug: "outlook" } }];
  expect(await app.about()).not.toContain("none connected");
  await app.ask(chat.id, "Connect my drive");
  expect(toolResult(provider)).toMatch(/No card for "drive": it could be .*Google Drive.*\nNo card for "nothing like it": it is not in OpenDual's lists/);
});

it("tells a counterpart only about what it was given", async () => {
  composio({ accounts: () => accounts("ACTIVE") });
  const status = call({ name: "opendual_status", input: {} });
  const provider = scriptedProvider([status, say("Fine."), status, say("Two."), status, say("None.")]);
  const app = await start({ provider, phone: async () => ({ enabled: true, running: true, paired: 1 }) });
  const main = await app.chat();
  await app.json(`/v1/conversations/${main.id}/routines`, routineSchema, { name: "Mine", cron: "0 7 * * *", timeZone: "UTC", prompt: "Summarize.", actions: true });
  const make = async (grants: object) => {
    const id = randomUUID();
    await app.json("/v1/counterparts", z.unknown(), { id, templateId: "personal", templateVersion: 1, name: "Helper", ...grants });
    await app.ask((await app.chat({ counterpartId: id })).id, "What can you reach?");
    return { about: await app.about(id), status: toolResult(provider) };
  };
  const mail = await make({ apps: [{ app: "gmail", account: "ca_mail", label: "Work", access: "read" }] });
  const two = await make({ apps: [{ app: "gmail", account: "ca_mail", access: "read" }, { app: "gmail", account: "ca_two", access: "write" }] });
  expect(two.about).toContain("gmail [ca_mail], read only; gmail [ca_two], read and act"); // told apart as in its tools
  const none = await make({});
  for (const text of [mail.about, mail.status]) expect(text).toContain("Apps you may use: gmail (Work), read only.");
  for (const text of [none.about, none.status]) expect(text).toContain("Apps: you were not given any.");
  for (const text of [mail.about, mail.status, none.about, none.status]) {
    expect(text).toContain("you have no file access");
    expect(text).toContain("Scheduled with you: no automations.");
    expect(text).not.toMatch(/googlecalendar|Phone:/);
  }
  expect(none.about + none.status).not.toContain("gmail");
});

it("has a guide page for every topic, and docs/guide.md is the same text", async () => {
  expect(guide.map(({ id }) => id)).toEqual([...topicIds]);
  const page = `# OpenDual guide\n\nHow to use OpenDual, in the same words your Dual reads when you ask it.\n\n${guide.map(({ title, text }) => `## ${title}\n\n${text}`).join("\n\n")}\n`;
  // After changing the guide, write the page again with: pnpm vitest run apps/host/test/self.test.ts -u
  await expect(page).toMatchFileSnapshot("../../../docs/guide.md");
});
