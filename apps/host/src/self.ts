// What a Dual knows about its own setup: live facts for its prompt, and the status and help tools. Everything here may
// reach the model, so it holds names and states only: never a key, a token, a server address or a full path.
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { decide } from "@opendual/core/policy";
import { defineTool, type Tool } from "@opendual/core/tools";
import { catalogApps, popularApps } from "@opendual/protocol/app-catalog";
import { CONNECT_APP, connectChoices, connectInputSchema } from "@opendual/protocol/connect";
import { mcpPresets } from "@opendual/protocol/mcp-catalog";
import { ASK_TEAM, computerOf, DEFAULT_COUNTERPART_ID, presetOf, type CounterpartProfile, type Settings } from "@opendual/protocol";
import { accountNames, type AppConnection } from "@opendual/tools/apps";
import { z } from "zod";
import { nativeSettings, type Grantable } from "./counterpart-run.ts";
import { guide, topicIds } from "./guide.ts";
import { teammates } from "./team.ts";
import type { SqliteStore } from "./sqlite-store.ts";

/** Phone access, as the process that runs it reports it. */
export interface PhoneFacts { enabled: boolean; running: boolean; paired: number }

/** What was last learned from outside the host. Missing means not known yet. */
interface Outside { connections?: readonly AppConnection[]; phone?: PhoneFacts }

export interface SelfOptions {
  store: SqliteStore;
  settings: () => Settings;
  grantable?: Grantable;
  /** OpenDual's own folder, used until the owner chooses one. */
  ownFolder: string;
  version?: string;
  phone?: () => Promise<PhoneFacts>;
  /** This host runs on a server. */
  server?: boolean;
  now: () => number;
  redact: (message: string) => string;
}

/** How long a preview waits for outside facts before showing what is known. */
const PREVIEW_MS = 3_000;
/** How long after a Connect button was shown the known accounts may be out of date: about as long as a sign-in stays open. */
const OFFERED_MS = 15 * 60_000;

/** One line of a name that came from outside, so it cannot add lines of its own to the prompt. */
const plain = (text: string) => text.replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 80);
const OFFER = `Show the owner a Connect button with ${CONNECT_APP}, or if you don't have that tool, say they can connect it in Settings → Apps.`;
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function modelLine(settings: Settings): string {
  const { id, name } = presetOf(settings);
  const through = id === "codex" ? "the owner's ChatGPT subscription" : id === "custom" ? "a custom server" : name;
  const model = id === "codex" && settings.model === "default" ? "the model ChatGPT picks automatically" : plain(settings.model);
  const fast = settings.fastModel && settings.fastModel !== settings.model ? ` Quick live replies use ${plain(settings.fastModel)}.` : "";
  return `Model: ${model}, through ${through}.${fast}`;
}

/** An account without a name shows its id when the app has another one, so the Dual can still say which it means. */
const accountName = ({ id, app, alias }: AppConnection, all: readonly AppConnection[]) =>
  alias ? `${app} (${plain(alias)})` : all.some((other) => other.id !== id && other.app === app) ? `${app} [${id}]` : app;

export function selfKnowledge(options: SelfOptions) {
  const { store, grantable } = options;
  const outside: Outside = {};
  let offeredAt = -Infinity;

  /** Asks again, keeping the last answer when one cannot be had. The catalog trusts its own answer for a minute. */
  async function refresh(): Promise<void> {
    await Promise.all([
      grantable?.apps?.connections().then((connections) => { outside.connections = connections; }, () => {}),
      options.phone?.().then((phone) => { outside.phone = phone; }, () => {}),
    ]);
  }

  function appsLine(profile: CounterpartProfile, connections: readonly AppConnection[] | undefined): string {
    if (!grantable?.apps) return `Apps: none connected. ${OFFER}`;
    const broken = "needs reconnecting in Settings → Status";
    if (profile.id !== DEFAULT_COUNTERPART_ID) {
      const granted = [...accountNames(profile.apps ?? [])].map(([name, { app, account, access }]) => { // named as in its tools
        const live = connections?.find((item) => item.id === account && item.app === app)?.status === "ACTIVE";
        return `${plain(name)}, ${access === "write" ? "read and act" : "read only"}${connections && !live ? `, ${broken}` : ""}`;
      });
      return granted.length ? `Apps you may use: ${granted.join("; ")}.` : `Apps: you were not given any. ${OFFER}`;
    }
    if (!connections) return "Apps: set up, not checked yet. Use opendual_status to see them.";
    if (!connections.length) return `Apps: none connected. ${OFFER}`;
    return `Connected apps: ${connections.map((item) => `${accountName(item, connections)}${item.status === "ACTIVE" ? "" : `, ${broken}`}`).join("; ")}.`;
  }

  function folderLine(profile: CounterpartProfile, settings: Settings): string {
    const root = grantable?.workspace?.root;
    if (!root) return "Project folder: not available.";
    const main = profile.id === DEFAULT_COUNTERPART_ID;
    if (!main && profile.workspace?.root !== root) return "Project folder: you have no file access. The owner can allow it in your Abilities tab.";
    const saves = decide(settings.policy, "write_file", "write") !== "deny";
    const name = root === options.ownFolder ? "none chosen, so files go in OpenDual's own folder" : `"${plain(basename(root) || "a whole drive")}"`;
    const lost = grantable.unavailable ? " The folder the owner chose cannot be opened right now." : "";
    return `Project folder: ${name}, ${saves ? "which you read and save in" : "which you read; the owner's rules block saving"}.${lost} To give the owner a file from it, link it in your reply by its path in the folder, with %20 for a space: [film.mp4](project:out/film.mp4). They get it with one click.`;
  }

  /** Only on a server: elsewhere the owner's Dual alone runs commands, and its tool says all there is to know. */
  function commandsLine(profile: CounterpartProfile, settings: Settings): string | undefined {
    if (!options.server) return undefined;
    const shell = grantable?.workspace?.tools.find(({ name }) => name === "run_shell");
    if (!shell) return "Commands: this server runs none. The owner can turn them on by updating OpenDual on the server with Docker and its new compose.yaml.";
    const usable = (profile.id === DEFAULT_COUNTERPART_ID || profile.workspace?.root === grantable?.workspace?.root) && decide(settings.policy, shell.name, shell.actionClass) !== "deny";
    return usable ? "Commands: you can run programs on this server, in a place of their own that holds the project folder and none of the owner's keys. Render, convert, build and test there yourself, and hand over the finished file. If a change goes wrong or the owner wants the old files back, use undo_files."
      + (grantable?.browser && computerOf(profile) !== "off" ? " To try out a site or app you make, start its server with run_shell in the background, then use your browser at http://localhost:PORT. The owner can see and use it there too, in your Computer tab. Stop the job when you are done with it." : "")
      : "Commands: you cannot run programs without file access. The owner can allow it in your Abilities tab.";
  }

  function browserLine(profile: CounterpartProfile): string {
    if (!grantable?.browser) return "Browser: this computer has none you can use. The owner can install Brave, Google Chrome or Microsoft Edge.";
    const mode = computerOf(profile);
    if (mode === "off") return "Browser: off. The owner can turn it on in your Computer tab.";
    return `Browser: you have a private one, which the owner can watch and take over in your Computer tab. ${mode === "browser"
      ? "The owner wants you to use it for any website, even when a connected app could do the job."
      : "Use a connected app, web search or web_fetch when one of them can do the job, and the browser for sites that need clicking, forms or a sign-in."}`;
  }

  function automationsLine(profile: CounterpartProfile, settings: Settings): string {
    const mine = (conversation: { counterpartId?: string } | undefined) => (conversation?.counterpartId ?? DEFAULT_COUNTERPART_ID) === profile.id;
    const routines = store.schedule.overview(options.now()).filter(({ conversation }) => mine(conversation)).map(({ routine }) => routine);
    const automations = routines.filter(({ kind }) => kind === "cron");
    const on = automations.filter((routine) => routine.kind !== "cron" || routine.enabled !== false);
    const reminders = routines.filter(({ kind }) => kind === "reminder").length;
    const events = store.watches.drafts.list().filter(({ enabled, conversationId }) => enabled && mine(store.getConversation(conversationId))).length;
    const parts = [
      automations.length ? `${plural(automations.length, "automation")}${on.length < automations.length ? ` (${automations.length - on.length} paused)` : ""}` : "no automations",
      ...(events ? [`${events} started by new mail or meetings`] : []),
      ...(reminders ? [plural(reminders, "reminder")] : []),
    ];
    let next = "";
    if (on.length) {
      const timeZone = settings.owner?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      const at = new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeStyle: "short", timeZone }).format(Math.min(...on.map(({ dueAt }) => dueAt)));
      next = ` The next automation runs ${at} (${timeZone}).`;
    }
    return `Scheduled with you: ${parts.join(", ")}.${next}`;
  }

  function teamLine(profile: CounterpartProfile): string | undefined {
    const team = teammates(store, profile.id);
    if (!team.length || !grantable) return undefined;
    // ponytail: the first 20 bots; the owner can name any other one in the chat.
    const each = team.slice(0, 20).map(({ name, role, responsibilities, paused }) => `${plain(name)} (${plain(role)}${paused ? ", paused" : ""})${responsibilities.length ? `: ${responsibilities.slice(0, 3).map(plain).join(", ")}` : ""}`);
    return `Your teammates, the owner's other bots: ${each.join("; ")}. When a task needs their work or their access, split it: tell the owner in a line or two who does what, give out the parts that don't wait for each other in one go (${ASK_TEAM}), and go on with what comes back. `
      + "Check their results against each other and against the owner's limits before you act on them. Booking, paying or sending still needs the owner's yes, with the facts in front of them.";
  }

  function phoneLine(phone: PhoneFacts | undefined): string | undefined {
    if (!phone) return undefined;
    if (!phone.enabled) return "Phone: access is off. The owner turns it on in Settings → Phone.";
    return `Phone: access is on${phone.running ? "" : " but not running"}, ${phone.paired ? `${plural(phone.paired, "phone")} paired` : "no phone paired"}.`;
  }

  const versionLine = `OpenDual version: ${options.version ?? "unknown, running from source"}.`;

  /** One line per fact, for the prompt: what this Dual itself may use, from what the host already knows. */
  function facts(profile: CounterpartProfile, settings: Settings): string[] {
    // For the next prompt; this one cannot wait on the network.
    void refresh();
    const main = profile.id === DEFAULT_COUNTERPART_ID;
    // The owner may have just used a Connect button, so what was known before it is not repeated as fact.
    const connections = options.now() - offeredAt < OFFERED_MS ? undefined : outside.connections;
    return [
      versionLine, modelLine(settings), appsLine(profile, connections), folderLine(profile, settings), commandsLine(profile, settings), browserLine(profile),
      automationsLine(profile, settings), teamLine(profile), main ? phoneLine(outside.phone) : undefined,
    ].filter((line) => line !== undefined);
  }

  /** The Dual a tool call belongs to, and the settings its model runs with. */
  function caller(runId: string | undefined) {
    const run = runId && store.getRun(runId);
    const chat = run && store.getConversation(run.conversationId);
    const profile = chat && store.getCounterpart(chat.counterpartId ?? DEFAULT_COUNTERPART_ID);
    if (!profile) throw new Error("Only a host conversation can check OpenDual.");
    const settings = options.settings();
    return { profile, settings: profile.id === DEFAULT_COUNTERPART_ID && !chat.model ? settings : nativeSettings(profile, settings, chat) };
  }

  async function status(runId: string | undefined): Promise<string> {
    const { profile, settings } = caller(runId);
    const main = profile.id === DEFAULT_COUNTERPART_ID;
    const lines = [versionLine, "Host: running.", `${modelLine(settings)} It is working: it is answering now.`];

    // A counterpart with no apps learns nothing about the owner's accounts, not even that a check failed.
    if (grantable?.apps && (main || profile.apps?.length)) {
      try {
        outside.connections = await grantable.apps.connections(true);
        lines.push(`${appsLine(profile, outside.connections)} Checked just now. To test one further, read something small from it with your app tools.`);
      } catch (error) {
        lines.push(`Apps: could not be checked: ${plain(options.redact(error instanceof Error ? error.message : String(error)))}`);
      }
    } else {
      lines.push(appsLine(profile, undefined));
    }

    const root = grantable?.workspace?.root;
    const folder = folderLine(profile, settings);
    const opens = !root || (!main && profile.workspace?.root !== root) || existsSync(root);
    lines.push(opens ? folder : `${folder} It cannot be opened now: it may have been moved or deleted.`);

    const given = ({ name, id }: { name: string; id: string }) => main || profile.servers?.some((grant) => grant.name === name && grant.id === id);
    for (const { name, tools } of (grantable?.servers ?? []).filter(given)) lines.push(`MCP server ${name}: loaded, ${plural(tools.length, "tool")}.`);
    for (const { name, id } of (grantable?.missing ?? []).filter(given)) {
      // The one without an id is OpenDual's own way to the default Dual's apps.
      lines.push(`${id ? `MCP server ${name}` : "App tools"}: did not load when OpenDual started. A server at a web address is tried again every half minute; for anything else, restart the host in Settings → Status.`);
    }
    lines.push(browserLine(profile), automationsLine(profile, settings));

    if (main && options.phone) {
      try {
        outside.phone = await options.phone();
        lines.push(phoneLine(outside.phone)!);
      } catch {
        lines.push("Phone: could not be checked. See Settings → Phone.");
      }
    }
    return lines.join("\n");
  }

  /** Says what the owner now sees. The card itself is drawn by the desktop or the phone, from the same words. */
  function offer(input: unknown): string {
    const { found, unknown } = connectChoices(input);
    const lines: string[] = [];
    if (found.length) {
      offeredAt = options.now();
      lines.push(`A card with a button is now under your reply for: ${found.map((item) => item.kind === "app" ? item.app.name : `${item.server.title} (MCP server)`).join(", ")}. `
        + "It signs the owner in, asks for a key or token itself if one is needed, and lets them turn it on for you. If it is already connected, the card says so, and its Manage button opens Settings → Apps, for a second account or one that stopped working. "
        + "Tell them in one short sentence to use the button below. Don't say that you added or connected anything, don't list steps, and never ask for a password, key or token in the chat. "
        + "The card shows on their computer and in the phone app. On the phone it signs in to apps; MCP servers, the one-time setup for apps and turning an app on for you stay on the computer, and the card says so. Check with opendual_status before you say it is connected.");
    }
    for (const { name, near } of unknown) {
      lines.push(near.length ? `No card for "${plain(name)}": it could be ${near.join(", ")}. Call this again with the exact name, or ask the owner which one.`
        : `No card for "${plain(name)}": it is not in OpenDual's lists. The search in Settings → Apps also finds newer apps, and Settings → MCP servers takes any server by its address.`);
    }
    return lines.join("\n") || "Name at least one app or MCP server.";
  }

  const tools: Tool[] = [
    defineTool({
      name: CONNECT_APP, actionClass: "read",
      description: "Show the owner a Connect button in this chat for an app or MCP server. Use it when they want to connect one, or a task needs one you don't have. "
        + `It only shows the button; the owner decides. OpenDual has ${catalogApps.size} apps, such as ${popularApps.map((slug) => catalogApps.get(slug)!.name).join(", ")}, and many more for `
        + `mail, files, tasks, sales, money, marketing, design and code. MCP servers: ${mcpPresets.map(({ title }) => title).join(", ")}. `
        + "To see what exists for a need, pass a word for it, such as invoices.",
      input: connectInputSchema,
      run: (input) => offer(input),
    }),
    defineTool({
      name: "opendual_status", actionClass: "read",
      description: "Check OpenDual itself right now: version, model, whether each connected app account you may use is still connected, the project folder, "
        + "tool servers, schedules and phone access. Use it when the owner asks whether something is connected or working. It only looks; it changes nothing.",
      input: z.strictObject({}),
      run: (_input, { signal, runId }) => {
        signal.throwIfAborted();
        return status(runId);
      },
    }),
    defineTool({
      name: "opendual_help", actionClass: "read",
      description: "OpenDual's own guide: how to use a feature and where it is in the app. Read it before answering how to do something in OpenDual. "
        + `Topics: ${guide.map(({ id, title }) => `${id} (${title})`).join(", ")}.`,
      input: z.strictObject({ topic: z.enum(topicIds).describe("The topic closest to the question") }),
      run: ({ topic }) => {
        const { title, text } = guide.find(({ id }) => id === topic)!;
        return `# ${title}\n${text}`;
      },
    }),
  ];

  return {
    facts, tools, refresh,
    /** Refreshes the facts for a preview, without holding it up for a slow service. */
    settle: () => Promise.race([refresh(), new Promise<void>((resolve) => { setTimeout(resolve, PREVIEW_MS).unref(); })]),
  };
}

/** The tools every Dual has in a chat, whatever else it was given. */
export const SELF_TOOLS: readonly string[] = [CONNECT_APP, "opendual_status", "opendual_help"];
