import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { readEvalRuns } from "./eval-results.ts";
import { accountToName, connectionFor, moveAppAccess, relabelGrants } from "./app-access.ts";
import { abilitiesOf, counterpartIdentity, dualText, FILE_TOOLS, mayWrite, nativeSettings, type Grantable } from "./counterpart-run.ts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { counterpartTemplates } from "./counterpart-templates.ts";
import { professions } from "./jobs.ts";
import { acceptProposal, counterpartTools, createProfile, requireArea, requireRoom, setUpDual, type NewCounterpartOptions } from "./new-counterpart.ts";
import { pageWatches, WATCH_PAGE } from "./page-watch.ts";
import { jobBook, jobWatch } from "./shell-jobs.ts";
import { pdfPrinter } from "./print-pdf.ts";
import { RequestError } from "./request-error.ts";
import { Browsers, type BrowserOptions } from "./browser.ts";
import { browserTools, isBrowserTool } from "./browser-tools.ts";
import { RESEARCH_MANY, researchTool } from "./research.ts";
import { WEB_SEARCH, webSearchTool } from "./web-search.ts";
import { anthropicProvider, DEFAULT_ANTHROPIC_MODEL, listAnthropicModels } from "@opendual/core/providers/anthropic";
import { attachmentsOf, plainText } from "@opendual/core/attachments";
import { codexModels } from "@opendual/core/providers/codex";
import { DEFAULT_OPENAI_BASE_URL, OPENCODE_BASE_URL, OPENCODE_GO_BASE_URL, embed, listModels, openCodeModels, openaiCompatibleProvider } from "@opendual/core/providers/openai";
import { decide, DEFAULT_POLICY } from "@opendual/core/policy";
import type { Tool } from "@opendual/core/tools";
import type { Provider } from "@opendual/core/types";
import { loadTools, type LoadedServer, type LoadedTools, type McpTokenResolver } from "@opendual/tools";
import { connectApp, nameConnection, runAppTool } from "@opendual/tools/apps";
import { MAX_DOCUMENT_BYTES } from "@opendual/tools/documents";
import { openProjectFile, unpackZip } from "@opendual/tools/project-files";
import {
  createConversationSchema, alertChangeSchema, proactiveChangeSchema, createAppRoutineSchema, createRoutineSchema, routineEnabledSchema, updateRoutineSchema, cursorSchema, hostNonceSchema, idSchema, modelsRequestSchema,
  createGrantSchema, moveAppAccessSchema, nameAppAccountSchema, revokeGrantSchema, createCounterpartSchema, updateCounterpartSchema, dualSchema, setupDualSchema, DEFAULT_COUNTERPART_ID, PROPOSE_COUNTERPART,
  chatSearchQuerySchema, settingsSchema, updateConversationSchema, memoryChangeSchema, ownerProfileSchema, browserActionSchema, computerOf, MASCOT_HEADER,
  type Activity, type Conversation, type CounterpartProfile, type ModelOption, type Settings, type SettingsInput, type StreamEvent, type TranscriptMessage,
} from "@opendual/protocol";
import { catalogSlugSchema } from "@opendual/protocol/connect";
import { controlRequestSchema, type ControlMethod } from "@opendual/protocol/controls";
import { canReceive, ownerEvents, presenceRequestSchema, presenceSchema, type Capability } from "@opendual/protocol/presence";
import { WebSocket, WebSocketServer } from "ws";
import { z, ZodError, type ZodType } from "zod";
import { DEFAULT_PORT, hostIdentityProof, LOOPBACK, readToken, savedOpenAIKeys, secretRedactor, tokenPath } from "./config.ts";
import { ASSISTANT_SYSTEM, assistantTools } from "./assistant.ts";
import { chatSearchTools } from "./chat-search.ts";
import { memoryIndexer, memoryTools, readOwnerProfile, saveOwnerProfile, type Embedder } from "./memory.ts";
import { chatSummarizer } from "./background-memory.ts";
import { factLearner } from "./learning.ts";
import { attendMeetings, type Meetings } from "./meetings.ts";
import { promptSections, type PromptSection } from "./prompt.ts";
import { selfKnowledge, type PhoneFacts } from "./self.ts";
import { prepareDataDirectory } from "./private-data.ts";
import { runManager } from "./run-manager.ts";
import { teamwork } from "./team.ts";
import { modelServices } from "./model-services.ts";
import { serviceUsage } from "./service-usage.ts";
import { chatGptLimits, chatGptSaved, chatGptSignIn, codexEngine, findCodex, listCodexModels, type CodexCommand } from "./codex.ts";
import { MAX_ROUTINES, schedulingTools, startScheduler, systemClock, withCommitmentDetails, type SchedulerClock } from "./scheduling.ts";
import { SqliteStore } from "./sqlite-store.ts";
import { MAX_GRANTS } from "./grants.ts";
import type { Updater } from "./updates.ts";
import { ownerControls, type KeyVault, type PhoneControl } from "./owner-controls.ts";
import { checkDrafts, draftBlock } from "./app-routines.ts";
import { proactive } from "./proactive.ts";
import { WATCH_EVERY_MS, watchApps, type RunAppTool } from "./watching.ts";

export interface HostOptions {
  dataDir: string;
  port?: number;
  provider?: Provider;
  /** Provider for background chat summaries and learning. Real hosts reuse the configured provider; tests supply their own so scripted chat turns are never consumed. */
  backgroundProvider?: (settings: Settings) => Provider;
  redactProviderError?: (message: string) => string;
  system?: string;
  /** Replaces the default tools: the built-in tools and the MCP servers in tools.json. */
  tools?: readonly Tool[];
  /** Added to the default tools, each replacing a default one of the same name (evals: stand-in apps and web pages). */
  standIns?: readonly Tool[];
  /** Unlocks tokens saved through desktop Settings. */
  mcpToken?: McpTokenResolver;
  /** Settings for a host with none saved yet. */
  initialSettings?: SettingsInput;
  /** The model and owner from a server setup that was just run. They replace the saved ones, once. */
  setup?: Settings;
  serverWorkspace?: string;
  /** Where a server's container for commands listens. */
  commandsSocket?: string;
  /** Lets the owner manage this host's keys, apps, MCP servers, folder and phones over /v1/control (a server's host). */
  manage?: { vault: KeyVault; phone?: PhoneControl; updater?: Updater; serverRoot?: string; restart(): void };
  scheduleClock?: SchedulerClock;
  /** Replaces running app tools through the owner's Composio key, for the app watches (tests). */
  runAppTool?: RunAppTool;
  /**
   * Final replies are always checked against what the run did, and failures go in the run log. With `correct`, a reply
   * that fails is held back and the model tries once more. Off until live evals show how often the checks are wrong.
   */
  correctReplies?: boolean;
  /** The app's version, for the Dual to tell the owner. A host run from source has none. */
  version?: string;
  /** Asks whoever runs phone access how it is. */
  phone?: () => Promise<PhoneFacts>;
  /** Eval hosts never touch a real connected app, even when this process has a key. */
  allowRealApps?: boolean;
  /** The browser bots use, instead of one found on this computer (tests). `false` for none. */
  browser?: BrowserOptions | false;
  /** Replaces finding the owner's Codex, and its folder with an existing ChatGPT sign-in (tests and live evals). */
  codex?: { command?: CodexCommand; env?: NodeJS.ProcessEnv; home?: string };
}

export interface OpenDualHost {
  url: string;
  close(): Promise<void>;
}

interface Subscription {
  conversationId: string;
  runId?: string;
  cursor: number;
  /** What the presence on the other end can receive. */
  can: ReadonlySet<Capability>;
  send(event: StreamEvent): boolean;
}

const MAX_STREAM_BYTES = 4 * 1024 * 1024;
/** A counterpart edit can carry an uploaded avatar, which is capped at 128 KB before JSON overhead. */
const COUNTERPART_BYTES = 256 * 1024;
/** A message can carry attachments, which are capped at 900,000 characters before JSON overhead. */
const PRESENCE_BYTES = 1_200_000;
/** How long a file may take to arrive. */
const FILE_MS = 5 * 60_000;
/** How much finished work the Inbox lists. */
const RECENT_RUNS = 50;
const USAGE_DAYS = 30;
/** How many actions one page of the audit list holds. */
const AUDIT_PAGE = 50;

function validate<T>(schema: ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new RequestError(400, "Invalid request.");
  return parsed.data;
}

function found<T>(value: T | undefined): T {
  if (value === undefined) throw new RequestError(404, "Not found.");
  return value;
}

function respond(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}

async function readBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new RequestError(413, "Request body is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson<T>(request: IncomingMessage, schema: ZodType<T>, maxBytes = 96 * 1024): Promise<T> {
  if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw new RequestError(415, "Expected a JSON request.");
  }
  const body = await readBody(request, maxBytes);
  let value: unknown;
  try {
    value = JSON.parse(body.toString("utf8"));
  } catch {
    throw new RequestError(400, "Invalid JSON.");
  }
  return validate(schema, value);
}

/** Our own reasons are plain. The system's name the full path. */
function fileProblem(error: unknown): never {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  if (code === "ENOENT") throw new RequestError(410, "That file is not in the project folder any more.");
  throw new RequestError(400, code === "ENOSPC" ? "The disk is full." : code || !(error instanceof Error) ? "The project folder could not be used." : error.message);
}

function loadToken(dataDir: string): string {
  try {
    return readToken(dataDir);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    const token = randomBytes(32).toString("base64url");
    writeFileSync(tokenPath(dataDir), `${token}\n`, { flag: "wx", mode: 0o600 });
    return token;
  }
}

export async function startHost(options: HostOptions): Promise<OpenDualHost> {
  prepareDataDirectory(options.dataDir);
  // A separate SQLite lock protects the data directory for the life of the host, including after a crash.
  const lease = new DatabaseSync(join(options.dataDir, "host-lock.sqlite"));
  try {
    lease.exec("BEGIN EXCLUSIVE");
  } catch (cause) {
    lease.close();
    throw new Error("Could not lock the OpenDual data directory. Check whether another host is running.", { cause });
  }

  let store: SqliteStore | undefined;
  let loaded: LoadedTools | undefined;
  const release = async () => {
    try {
      await loaded?.close();
    } finally {
      try {
        store?.close();
      } finally {
        lease.close();
      }
    }
  };
  try {
    const token = loadToken(options.dataDir);
    store = new SqliteStore(join(options.dataDir, "host.sqlite"));
    if (options.setup) {
      const { provider, baseUrl, model, owner } = options.setup;
      const saved = store.getSettings();
      const same = saved?.provider === provider && saved.baseUrl === baseUrl;
      // Setup asks only for the model and the owner, so approvals and the rest stay as the owner chose them.
      store.saveSettings(settingsSchema.parse({
        ...options.setup, ...saved, provider, baseUrl, model, owner, fastModel: same ? saved.fastModel : undefined, setupDone: true,
      }));
    }
    const scheduleClock = options.scheduleClock ?? systemClock;
    let tools = options.tools;
    if (!tools) {
      const builtIn = [...assistantTools(options.dataDir), ...memoryTools(store.memory, () => embedderFor(store?.getSettings())), ...chatSearchTools(store.chats, DEFAULT_COUNTERPART_ID), ...schedulingTools(store, scheduleClock)];
      loaded = await loadTools(options.dataDir, {
        ...(options.serverWorkspace && { restrictedServer: true, workspace: options.serverWorkspace, commandsSocket: options.commandsSocket, jobs: jobBook(store) }),
        reserved: builtIn.map((tool) => tool.name), composioKey: options.allowRealApps === false ? undefined : process.env.COMPOSIO_API_KEY || undefined,
        mcpToken: options.mcpToken, printPdf: options.browser === false ? undefined : pdfPrinter(options.browser?.path),
      });
      const redact = options.redactProviderError ?? secretRedactor(process.env);
      for (const problem of loaded.problems) console.warn(`OpenDual tools: ${redact(problem)}`);
      const replaced = new Set(options.standIns?.map((tool) => tool.name));
      tools = [...builtIn, ...loaded.tools].filter((tool) => !replaced.has(tool.name)).concat(options.standIns ?? []);
    }
    const meetings = attendMeetings({
      store, servers: loaded?.servers ?? [], now: () => scheduleClock.now(), redact: options.redactProviderError ?? secretRedactor(process.env),
    });
    const ledger = store.schedule;
    const commitments = (tool: Tool) => withCommitmentDetails(tool, (runId, details) => ledger.recordCommitment(runId, details, scheduleClock.now()));
    const workspace = loaded && {
      root: realpathSync(loaded.workspace),
      // A server's commands reach the project folder and nothing else, so a bot that works there may run them. On the
      // owner's own computer a command can do anything they can, so only their Dual has it.
      tools: loaded.tools.filter(({ name }) => FILE_TOOLS.includes(name) || (options.serverWorkspace && ["run_shell", "check_job", "undo_files"].includes(name))),
    };
    const ready = (server: LoadedServer) => ({ ...server, tools: meetings.tools(server.tools).map(commitments) });
    const servers = loaded?.servers.map(ready) ?? [];
    const grantable: Grantable | undefined = loaded && {
      unavailable: loaded.unavailable,
      workspace, web: loaded.tools.filter((tool) => tool.name === "web_fetch"), apps: loaded.apps, missing: loaded.missing, servers,
    };
    const lateServers = async (): Promise<Tool[]> => (await loaded?.retry() ?? []).flatMap((server) => {
      meetings.add(server);
      servers.push(ready(server));
      return servers.at(-1)!.tools;
    });
    return await listen({ ...options, tools: meetings.tools(tools).map(commitments), scheduleClock, grantable, meetings, lateServers }, token, store, release);
  } catch (error) {
    await release();
    throw error;
  }
}

/** How often MCP servers that did not answer are tried again. */
const LATE_SERVERS_MS = 30_000;

interface Prepared {
  tools: readonly Tool[];
  scheduleClock: SchedulerClock;
  grantable?: Grantable;
  meetings: Meetings;
  /** The tools of MCP servers that were not up yet when this host started, such as one on this computer after a reboot. */
  lateServers: () => Promise<Tool[]>;
}

async function listen(given: HostOptions & Prepared, token: string, store: SqliteStore, release: () => Promise<void>): Promise<OpenDualHost> {
  // Tools given to replace the defaults are the whole set, so only the default ones get a search; a stand-in wins.
  const search: Tool | undefined = given.grantable && !given.tools.some(({ name }) => name === WEB_SEARCH) ? webSearchTool({
    store, settings: () => settings(), provider: (current) => modelProvider(current),
    redact: given.redactProviderError ?? secretRedactor(process.env), now: () => given.scheduleClock.now(),
  }) : undefined;
  const fetchPage = given.tools.find(({ name }) => name === "web_fetch");
  const research: Tool | undefined = search && fetchPage && !given.tools.some(({ name }) => name === RESEARCH_MANY) ? researchTool({
    store, settings: () => settings(), provider: (current) => modelProvider(current), tools: [search, fetchPage],
    redact: given.redactProviderError ?? secretRedactor(process.env), now: () => given.scheduleClock.now(),
  }) : undefined;
  const web = [...search ? [search] : [], ...research ? [research] : []];
  const browsers = given.grantable && given.browser !== false && given.allowRealApps !== false ? new Browsers(join(given.dataDir, "browser"), {
    ...given.browser, sites: given.commandsSocket, needed: (bot) => store.openApprovals().some(({ conversationId, tool }) => isBrowserTool({ name: tool }) && counterpartOf(conversationId) === bot),
  }) : undefined;
  const browser = browsers?.path === undefined ? undefined : browserTools(browsers, (runId) => {
    const run = runId && store.getRun(runId);
    const profile = run && store.getCounterpart(counterpartOf(run.conversationId));
    if (!profile || computerOf(profile) === "off") throw new Error("The browser is off for you. The owner can turn it on in your Computer tab.");
    return profile.id;
  });
  const pages = given.grantable && !given.tools.some(({ name }) => name === WATCH_PAGE) ? pageWatches({
    store, settings: () => settings(), provider: (current) => (given.backgroundProvider ?? modelProvider)(current), clock: given.scheduleClock,
    redact: given.redactProviderError ?? secretRedactor(process.env), submit: (trigger, queued) => manager.submit(trigger, queued),
    fetchPage, ...(browser && { browsePage: (bot, url, signal) => browsers!.readPage(bot, url, signal) }),
  }) : undefined;
  const options: typeof given = given.grantable ? {
    ...given, tools: [...given.tools, ...web, ...browser ?? [], ...pages ? [pages.tool] : []],
    grantable: { ...given.grantable, ...(web.length && { web: [...given.grantable.web ?? [], ...web] }), ...(browser && { browser }) },
  } : given;
  const jobs = given.grantable && given.commandsSocket ? jobWatch({ store, socket: given.commandsSocket, submit: (trigger, queued) => manager.submit(trigger, queued) }) : undefined;
  const wsServer = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1024 });
  const subscribers = new Set<Subscription>();
  const auth = Buffer.from(`Bearer ${token}`);
  // Read only when nothing is saved, so a bad environment cannot stop a host that has saved settings.
  let defaults = options.initialSettings;
  // Settings saved before first-run setup existed, or conversations without saved settings, mean an owner already set up.
  const settings = () => {
    const saved = store.getSettings();
    return settingsSchema.parse(saved ? { setupDone: true, ...saved } : { ...(defaults ??= environmentSettings()), setupDone: store.everChatted() });
  };
  const indexer = memoryIndexer(store.memory, () => embedderFor(store.getSettings()), options.redactProviderError ?? secretRedactor(process.env));
  const providers = new Map<string, Provider>();
  const modelProvider = (current: Settings): Provider => {
    if (options.provider) return options.provider;
    const key = JSON.stringify([current.provider, current.baseUrl, current.model, current.effort]);
    // Keep the most recently used configurations, so each lane keeps its provider and breaker.
    const provider = providers.get(key) ?? (current.provider === "codex" ? codex.provider(current) : providerFor(current, process.env, options.version));
    providers.delete(key);
    providers.set(key, provider);
    if (providers.size > 12) providers.delete(providers.keys().next().value!);
    return provider;
  };
  const backgroundModel = options.backgroundProvider ?? (options.provider ? undefined : modelProvider);
  const summarizer = backgroundModel ? chatSummarizer({
    store, settings, provider: backgroundModel,
    redact: options.redactProviderError ?? secretRedactor(process.env),
  }) : undefined;
  const learner = backgroundModel ? factLearner({
    store, settings, provider: backgroundModel,
    redact: options.redactProviderError ?? secretRedactor(process.env),
  }) : undefined;
  // Found when first needed and kept; a Codex that is not found yet is looked for again next time.
  let codexFound = options.codex?.command;
  const codexCommand = async () => {
    // An update of the Codex app moves the program, so a path that is gone is looked for again.
    if (codexFound && !existsSync(codexFound.file)) codexFound = undefined;
    return codexFound ??= await findCodex();
  };
  // OpenDual's own Codex folder, so the owner connects ChatGPT here and never finds the terminal's sign-in already in use.
  const codexEnv = { ...(options.codex?.env ?? process.env), CODEX_HOME: options.codex?.home ?? join(options.dataDir, "codex") };
  mkdirSync(codexEnv.CODEX_HOME, { recursive: true });
  const engine = codexEngine(codexCommand, codexEnv);
  const codex = codexModels(engine);
  const signIn = chatGptSignIn(codexCommand, codexEnv, () => codex.renew(), Boolean(options.serverWorkspace));
  const services = () => modelServices(settings(), { env: process.env, keyFor: openaiKeyFor, chatGpt: chatGptSaved(codexEnv.CODEX_HOME) });
  const closeCodex = () => {
    signIn.cancel();
    codex.close();
    engine.close();
  };
  const self = selfKnowledge({
    store, settings, grantable: options.grantable, ownFolder: join(realpathSync(options.dataDir), "workspace"),
    version: options.version, phone: options.phone, server: options.serverWorkspace !== undefined, now: () => options.scheduleClock.now(),
    redact: options.redactProviderError ?? secretRedactor(process.env),
  });
  const folder = options.grantable?.workspace?.root;
  const newCounterpart: NewCounterpartOptions = {
    store, folder, now: () => options.scheduleClock.now(),
    timeZone: () => settings().owner?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  const team = teamwork({ store, submit: (trigger) => manager.submit(trigger), stop: (run) => manager.stop(run), now: () => options.scheduleClock.now() });
  // Tools given to replace the defaults are the whole set; a stand-in of the same name wins.
  const tools: Tool[] = options.grantable
    ? [...options.tools, ...[...self.tools, team.tool, ...counterpartTools(newCounterpart)].filter(({ name }) => !options.tools.some((tool) => tool.name === name))] : [...options.tools];
  /** The default Dual is the owner's Dual itself: it leads the team and answers for all of its areas. */
  const mainIdentity = () => {
    const base = options.system ?? ASSISTANT_SYSTEM;
    const dual = store.getDual();
    if (!dual) return base;
    return `${base}\n\n${dualText(dual)}\nYou are this Dual, and you lead its bots. The owner's areas of work: ${dual.areas.map(({ name }) => name).join("; ")}. `
      + "When a bot has the job, give it that part and work with what it hands back; if you cannot ask it here, say which bot it is. When none does and the work will come back, offer a new bot in the area it fits.";
  };
  /**
   * A run's prompt sections. The default Dual always reads the owner's profile; a counterpart reads it only when the
   * owner chose to share it. Name and time zone reach every Dual.
   */
  const promptFor = ({ id, settings: running, conversationId }: { id: string; settings: Settings; conversationId?: string }): PromptSection[] => {
    const current = settings();
    const counterpart = found(store.getCounterpart(id));
    const main = id === DEFAULT_COUNTERPART_ID;
    return promptSections({
      identity: main ? mainIdentity() : counterpartIdentity(counterpart, store.getDual()), model: running, owner: current.owner,
      profile: main || current.ownerNotesShared ? readOwnerProfile(options.dataDir) : undefined,
      known: store.memory.knownFacts(id),
      recentChats: store.memory.recentChats(id, { excludeConversationId: conversationId }),
      facts: [
        ...(options.serverWorkspace ? ["This host runs on the Linux VPS service."] : []),
        ...self.facts(counterpart, running),
      ],
    });
  };
  const manager = runManager({
    grantable: options.grantable,
    standingGrant: (run, request) => {
      const profile = run.counterpart && store.getCounterpart(run.counterpart.id);
      if (request.tool !== "write_file" || !folder || !profile || !mayWrite(profile, folder)) return undefined;
      // A chat another bot started always asks: the permission is for what the owner asks for.
      if (store.listRuns(run.conversationId).some(({ origin }) => origin.type === "team")) return undefined;
      // The run keeps the rules it started with; a permission must not outlive the owner forbidding saves meanwhile.
      if (decide(settings().policy, request.tool, "write") === "deny") return undefined;
      return store.grants.use(profile.id, folder, request.input, options.scheduleClock.now());
    },
    store, settings, tools, prompt: promptFor, team: options.meetings.team, correctReplies: options.correctReplies,
    embedder: () => embedderFor(store.getSettings()),
    redactProviderError: options.redactProviderError ?? secretRedactor(process.env),
    provider: modelProvider,
    publish: (event) => {
      for (const subscription of subscribers) {
        if (event.conversationId === subscription.conversationId && event.seq > subscription.cursor
          && (!subscription.runId || event.runId === subscription.runId) && canReceive(subscription.can, event)
          && subscription.send(event)) {
          subscription.cursor = event.seq;
        }
      }
      if (event.data.type !== "run.updated" || event.data.run.status !== "finished") return;
      const { run } = event.data;
      options.meetings.finished(run);
      team.finished(run);
      if (run.outcome === "done" && run.origin.type === "message") void learner?.kick(run.id);
    },
  });
  // A ZIP on its way to a server over a slow connection takes minutes.
  const server = createServer({ headersTimeout: 10_000, requestTimeout: FILE_MS }, (request, response) => {
    void route(request, response).catch((error: unknown) => {
      if (response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      request.resume();
      if (error instanceof RequestError) respond(response, error.status, { error: error.message, ...(error.code && { code: error.code }) });
      else respond(response, 500, { error: "The host could not complete the request." });
    });
  });
  let port: number;
  function checkedUrl(request: IncomingMessage): URL {
    const host = request.headers.host?.toLowerCase();
    const loopback = [LOOPBACK, "localhost", "[::1]"];
    if (request.headersDistinct.host?.length !== 1 || !host
      || !loopback.some((address) => host === address || host === `${address}:${port}`)) {
      throw new RequestError(403, "Expected a loopback Host header.");
    }
    if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.includes("\\")) {
      throw new RequestError(400, "Invalid request target.");
    }
    return new URL(request.url, `http://${LOOPBACK}`);
  }

  function requireAuth(request: IncomingMessage): void {
    const supplied = Buffer.from(request.headers.authorization ?? "");
    if (supplied.length !== auth.length || !timingSafeEqual(auth, supplied)) {
      throw new RequestError(401, "Authentication required.");
    }
  }

  function subscriptionFor(url: URL, lastEventId?: string): Omit<Subscription, "send"> {
    const conversationId = validate(idSchema, url.searchParams.get("conversationId"));
    found(store.getConversation(conversationId));
    const runId = url.searchParams.get("runId") ?? undefined;
    if (runId !== undefined && store.getRun(validate(idSchema, runId))?.conversationId !== conversationId) {
      throw new RequestError(404, "Not found.");
    }
    const rawCursor = lastEventId ?? url.searchParams.get("after") ?? "0";
    if (!/^\d+$/.test(rawCursor)) throw new RequestError(400, "Invalid replay cursor.");
    // The presence says who is listening and what it can receive; actions it cannot receive are never sent.
    const { can } = validate(presenceSchema, {
      kind: url.searchParams.get("presence"), name: url.searchParams.get("name") ?? url.searchParams.get("presence"),
      can: url.searchParams.get("can")?.split(",").filter(Boolean) ?? [],
    });
    return { conversationId, runId, cursor: validate(cursorSchema, Number(rawCursor)), can: new Set(can) };
  }

  function subscribe(subscription: Subscription): void {
    // Replay and register in the same tick so live events cannot fall between them.
    for (let after = subscription.cursor; ;) {
      const page = store.listEvents(subscription.conversationId, after, 100, subscription.runId);
      for (const event of page) {
        after = event.seq;
        if (!canReceive(subscription.can, event)) continue;
        if (!subscription.send(event)) return;
        subscription.cursor = event.seq;
      }
      if (page.length < 100) break;
    }
    subscribers.add(subscription);
  }

  function openEventStream(url: URL, request: IncomingMessage, response: ServerResponse): void {
    const after = request.headers["last-event-id"];
    const selection = subscriptionFor(url, typeof after === "string" ? after : undefined);
    response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-store" });
    response.flushHeaders();
    const write = (frame: string) => {
      if (response.destroyed || response.writableEnded) return false;
      if (response.writableLength + Buffer.byteLength(frame) > MAX_STREAM_BYTES) {
        response.end();
        return false;
      }
      response.write(frame);
      return true;
    };
    const subscription = { ...selection, send: (event: StreamEvent) => write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`) };
    const heartbeat = setInterval(() => write(": keep-alive\n\n"), 15_000);
    heartbeat.unref();
    response.on("error", () => response.destroy());
    response.once("close", () => { clearInterval(heartbeat); subscribers.delete(subscription); });
    subscribe(subscription);
  }

  /** What each conversation with unfinished work is doing: waiting on the owner beats working. */
  function activity(): Activity[] {
    // ponytail: scans unfinished runs on each poll; fine while runs are few, push over the event stream if not.
    const items = new Map<string, Activity>();
    for (const run of store.unfinishedRuns()) {
      const conversation = store.getConversation(run.conversationId);
      if (!conversation || items.get(conversation.id)?.state === "waiting") continue;
      items.set(conversation.id, {
        counterpartId: conversation.counterpartId ?? DEFAULT_COUNTERPART_ID, conversationId: conversation.id,
        title: conversation.title, state: store.pendingApprovals(run.id).length > 0 ? "waiting" : "working",
      });
    }
    return [...items.values()];
  }

  function activeCounterpart(id: string) {
    const profile = found(store.getCounterpart(id));
    if (profile.status === "archived") throw new RequestError(409, "Restore this counterpart first.", "counterpart-archived");
    return profile;
  }

  /** Stops what a counterpart is running, and with `queued` what is waiting too. */
  function stopRuns(id: string, queued: boolean): void {
    const chats = new Set(store.listConversations(id).map((chat) => chat.id));
    for (const run of store.unfinishedRuns()) {
      if (chats.has(run.conversationId) && (queued || run.status === "running")) manager.stop(run);
    }
  }

  function chatOf(id: string): Conversation {
    const conversation = store.getConversation(id);
    if (!conversation) throw new RequestError(404, "This chat was deleted.", "chat-deleted");
    return conversation;
  }

  /** Why a chat cannot be deleted now, or undefined when it can. */
  function keepsChat(id: string): string | undefined {
    const runs = store.listRuns(id);
    if (runs.some(({ status }) => status !== "finished")) return "This chat is still working or waiting for your answer. Stop it or let it finish, then delete it.";
    // A bot that goes on after a restart looks for the parts it gave out in their chats.
    if (runs.some(({ origin }) => origin.type === "team" && (store.getRun(origin.runId)?.status ?? "finished") !== "finished")) {
      return "Another bot is still working with what was done in this chat. Let it finish, then delete this one.";
    }
    // Work a meeting gave to a bot looks back at the run that asked, to know it must still ask the owner.
    const here = new Set(runs.map((run) => run.id));
    if (store.unfinishedRuns().some(({ origin }) => origin.type === "hand_off" && origin.runId && here.has(origin.runId))) {
      return "A bot is still working on something from this chat. Let it finish, then delete this one.";
    }
    if (options.meetings.inChat(id)) return "The meeting in this chat has not ended yet. Delete the chat once its notes are written.";
    if (settings().watches?.calendar && store.watches.get("calendar")?.conversationId === id) {
      return "OpenDual prepares for your calendar meetings in this chat. Turn that off in Settings → Apps first, then delete it.";
    }
    return undefined;
  }

  function requireRunnable(conversationId: string, typed: boolean): void {
    const conversation = chatOf(conversationId);
    const profile = activeCounterpart(conversation.counterpartId ?? DEFAULT_COUNTERPART_ID);
    if (profile.id === DEFAULT_COUNTERPART_ID) return;
    if (!typed) throw new RequestError(409, "This counterpart supports typed requests only.");
  }

  /** The answer goes out first. A caller that left early still gets its change put to use. */
  function restartAfter(response: ServerResponse): void {
    if (response.destroyed) options.manage?.restart();
    else response.once("close", () => options.manage?.restart());
  }

  const counterpartOf = (conversationId: string) => store.getConversation(conversationId)?.counterpartId ?? DEFAULT_COUNTERPART_ID;

  /** New work is refused while the owner has the counterpart paused or it used up its day; its chats and settings stay usable. */
  function requireStarted(conversationId: string): void {
    const id = counterpartOf(conversationId);
    const reason = store.blocked(id);
    const name = store.getCounterpart(id)?.name;
    if (reason === "paused") throw new RequestError(409, `${name} is paused. Resume it to send a message.`, "counterpart-paused");
    if (reason === "daily-limit") throw new RequestError(409, `${name} reached its daily token limit. Raise the limit in its profile, or try again later.`, "daily-limit");
  }

  /** Names this run of the host, so whoever asked for a restart can tell when the next one answers. */
  const started = randomUUID();
  const { manage } = options;
  /** A change was made that the next run of the host puts to use. Reads after it do not ask for another. */
  let restarting = false;
  const restartingControls = new Set<ControlMethod>(["saveKey", "saveAppsKey", "setAppToolClass", "addMcpServer", "removeMcpServer", "setFolder"]);
  const controls = manage && ownerControls({
    dataDir: options.dataDir, vault: manage.vault, phone: manage.phone, updater: manage.updater, serverRoot: manage.serverRoot,
    busy: async () => activity().length > 0,
    restart: async () => { restarting = true; },
  });

  async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = checkedUrl(request);
    if (request.method === "GET" && url.pathname === "/v1/identity") {
      const nonce = validate(hostNonceSchema, url.searchParams.get("nonce"));
      return respond(response, 200, { proof: hostIdentityProof(token, port, nonce) });
    }
    requireAuth(request);
    if (request.method === "GET" && url.pathname === "/v1/events") return openEventStream(url, request, response);
    if (request.method === "POST" && url.pathname === "/v1/presence/events") {
      const { presence, event } = await readJson(request, presenceRequestSchema, PRESENCE_BYTES);
      if (ownerEvents.has(event.type) && !presence.can.includes("owner")) {
        throw new RequestError(403, "Only an owner presence can send this event.");
      }
      switch (event.type) {
        case "owner.message":
        case "owner.speech": {
          requireRunnable(event.conversationId, event.type === "owner.message");
          requireStarted(event.conversationId);
          const origin = { type: event.type === "owner.speech" ? "speech" : "message", presence: presence.kind } as const;
          const run = manager.submit({
            conversationId: event.conversationId, text: event.text, origin,
            ...(event.type === "owner.message" && event.attachments.length ? { attachments: event.attachments } : {}),
          });
          if (!run) throw new RequestError(503, "The host cannot start new runs.");
          return respond(response, 202, run);
        }
        case "run.stop": {
          manager.stop(found(store.getRun(event.runId)));
          return respond(response, 202, found(store.getRun(event.runId)));
        }
        case "approval.answer": {
          const asked = found(store.getApproval(event.approvalId));
          const proposed = asked.tool === PROPOSE_COUNTERPART;
          if (event.counterpart && !proposed) throw new RequestError(400, "This approval does not create a counterpart.");
          if (event.decision === "approve_chat" && !asked.forChat) throw new RequestError(400, "This needs your answer each time.");
          const approval = manager.answer(asked, event.decision, proposed ? () => acceptProposal(newCounterpart, asked, event.counterpart) : undefined);
          if (!approval) throw new RequestError(409, "This approval is no longer pending.", "approval-closed");
          return respond(response, 200, approval);
        }
        case "meeting.started":
        case "meeting.ended":
        case "meeting.question":
          // ponytail: accepted by the contract only; handled once Claude Meet (X2) is integrated.
          throw new RequestError(501, "Meeting events are not handled yet.");
      }
    }
    if (manage && controls && url.pathname === "/v1/control" && request.method === "POST") {
      const { method, args } = await readJson(request, controlRequestSchema);
      try {
        const value = await controls[method](...args);
        return respond(response, 200, { value, started, restarting: restarting && restartingControls.has(method) });
      } catch (error) {
        if (error instanceof ZodError) throw new RequestError(400, "Check what you entered, then try again.");
        const redact = options.redactProviderError ?? secretRedactor(process.env);
        throw new RequestError(409, redact(error instanceof Error ? error.message : "That did not work.").slice(0, 500));
      } finally {
        if (restarting && restartingControls.has(method)) restartAfter(response);
      }
    }
    if (manage && url.pathname === "/v1/restart") {
      if (request.method === "GET") return respond(response, 200, { started });
      if (request.method === "POST") {
        restartAfter(response);
        return respond(response, 202, { started });
      }
    }
    if (url.pathname === "/v1/workspace" && request.method === "GET") {
      return respond(response, 200, { path: folder ?? null, unavailable: options.grantable?.unavailable ?? null });
    }
    if (url.pathname === "/v1/files" && (request.method === "GET" || request.method === "POST")) {
      if (!folder) throw new RequestError(409, "Choose a project folder first.");
      const name = validate(z.string().min(1).max(1024), url.searchParams.get("path"));
      if (request.method === "POST") {
        const bytes = await readBody(request, MAX_DOCUMENT_BYTES);
        return respond(response, 201, await unpackZip(folder, name, bytes).catch(fileProblem));
      }
      const file = await openProjectFile(folder, name).catch(fileProblem);
      response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": file.size, "Cache-Control": "no-store" });
      if (!file.size) { await file.handle.close(); return void response.end(); }
      // A file still being written is sent as long as it was when asked for.
      return pipeline(file.handle.createReadStream({ end: file.size - 1 }), response);
    }
    const [version, collection, id, action, ...rest] = url.pathname.slice(1).split("/");
    if (version !== "v1" || rest.length) throw new RequestError(404, "Not found.");
    const method = request.method;
    if (collection === "activity" && id === undefined && method === "GET") return respond(response, 200, activity());
    if (collection === "inbox" && id === undefined && method === "GET") {
      const recent = store.recentRuns(RECENT_RUNS).map(({ run, conversation }) => ({
        counterpartId: conversation.counterpartId ?? DEFAULT_COUNTERPART_ID, conversationId: conversation.id, runId: run.id,
        title: conversation.title, outcome: run.outcome, finishedAt: run.finishedAt ?? run.createdAt,
        ...(run.lane === "realtime" && { live: true }),
      }));
      return respond(response, 200, { active: activity(), recent, alerts: bots.alerts() });
    }
    if (collection === "alerts" && id && !action && method === "PUT") {
      const alert = found(store.proactive.alert(id));
      const { action: did } = await readJson(request, alertChangeSchema);
      if (did === "mute") bots.mute(alert);
      else store.proactive.see(alert.conversationId);
      return respond(response, 200, null);
    }
    if (collection === "proactive" && !action) {
      if (id === undefined && method === "DELETE") store.proactive.decline(); // the offer, not anyone's setting
      else if (id && method === "PUT") {
        const { id: bot } = activeCounterpart(id);
        store.proactive.change(bot, await readJson(request, proactiveChangeSchema), options.scheduleClock.now());
        void watches.check();
      } else if (id !== undefined || method !== "GET") throw new RequestError(404, "Not found.");
      return respond(response, 200, await bots.overview());
    }
    if (collection === "search" && id === undefined && method === "GET") {
      return respond(response, 200, store.chats.searchAll(validate(chatSearchQuerySchema, url.searchParams.get("q"))));
    }
    if (collection === "owner-profile" && id === undefined) {
      if (method === "GET") {
        try {
          return respond(response, 200, { text: readOwnerProfile(options.dataDir) });
        } catch (error) {
          throw new RequestError(409, `${error instanceof Error ? error.message : "The owner profile cannot be read."} Saving new notes replaces it.`);
        }
      }
      if (method === "PUT") {
        const { text } = await readJson(request, ownerProfileSchema);
        if (Buffer.byteLength(text) > 32 * 1024) throw new RequestError(400, "Keep this under 32 KB.");
        saveOwnerProfile(options.dataDir, text);
        if (!settings().ownerNotesShared) store.saveSettings({ ...settings(), ownerNotesShared: true });
        return respond(response, 200, { text: readOwnerProfile(options.dataDir) });
      }
    }
    if (collection === "abilities" && id === undefined && method === "GET") {
      return respond(response, 200, abilitiesOf(options.grantable ?? {}));
    }
    if (collection === "counterpart-templates" && id === undefined && method === "GET") {
      return respond(response, 200, counterpartTemplates);
    }
    if (collection === "professions" && id === undefined && method === "GET") return respond(response, 200, professions);
    if (collection === "dual" && action === undefined) {
      const state = () => {
        const dual = store.getDual() ?? null;
        return { dual, fresh: !dual && !store.everChatted() && store.listCounterparts().length === 1 };
      };
      if (id === undefined && method === "GET") return respond(response, 200, state());
      if (id === "setup" && method === "POST") {
        setUpDual(newCounterpart, await readJson(request, setupDualSchema));
        return respond(response, 200, state());
      }
      if (id === undefined && method === "PUT") {
        // Reaches each bot with its next message; work under way keeps what it started with.
        const changes = await readJson(request, dualSchema);
        if (!store.getDual()) throw new RequestError(409, "Set up your Dual first.");
        if (!store.saveDual({ ...changes, revision: changes.revision + 1 })) throw new RequestError(409, "Your Dual was changed on another device. Reload and try again.", "revision-conflict");
        return respond(response, 200, state());
      }
    }
    if (collection === "counterparts" && action === undefined) {
      // An app from before mascots refuses every bot over one, so it gets the picture it would have shown by itself.
      const shown = ({ avatar, ...profile }: CounterpartProfile): CounterpartProfile =>
        avatar && (avatar.kind !== "mascot" || request.headers[MASCOT_HEADER]) ? { ...profile, avatar } : profile;
      if (id === undefined && method === "GET") return respond(response, 200, store.listCounterparts().map(shown));
      if (id === undefined && method === "POST") {
        const input = await readJson(request, createCounterpartSchema, COUNTERPART_BYTES);
        const { profile, created } = createProfile({ store, folder }, input);
        return respond(response, created ? 201 : 200, shown(profile));
      }
      if (id && idSchema.safeParse(id).success) {
        if (method === "GET") return respond(response, 200, shown(found(store.getCounterpart(id))));
        if (method === "PUT") {
          const changes = await readJson(request, updateCounterpartSchema, COUNTERPART_BYTES);
          const current = found(store.getCounterpart(id));
          // That app also sends its own picture back with any edit, which must not replace the mascot it never saw.
          if (!request.headers[MASCOT_HEADER] && current.avatar?.kind === "mascot" && changes.avatar?.kind === "preset") delete changes.avatar;
          if (changes.workspace && (id === DEFAULT_COUNTERPART_ID || changes.workspace.root !== folder)) {
            throw new RequestError(400, "Choose the configured workspace for a scoped counterpart.", "workspace-not-allowed");
          }
          if (id === DEFAULT_COUNTERPART_ID && (changes.apps?.length || changes.servers?.length || changes.web)) {
            throw new RequestError(400, "The default Dual already uses everything you connected.");
          }
          if (id === DEFAULT_COUNTERPART_ID && changes.status === "archived") {
            throw new RequestError(409, "The default Dual must stay active.");
          }
          if (current.status === "archived" && changes.status === "active") requireRoom(store);
          requireArea(store, changes.areaId);
          const updated = { ...current, ...changes, revision: changes.revision + 1 };
          if (!Number.isSafeInteger(updated.revision) || !store.updateCounterpart(updated)) {
            throw new RequestError(409, "This bot was changed on another device. Try again.", "revision-conflict");
          }
          // Losing the folder ends its standing permissions, so giving access back later starts by asking again.
          if (id !== DEFAULT_COUNTERPART_ID && !updated.workspace) store.grants.revokeAll(id, options.scheduleClock.now());
          // Pausing or archiving stops everything, queued work included. Another edit stops what started under the old profile.
          const halted = store.held(id) !== undefined;
          if (halted || id !== DEFAULT_COUNTERPART_ID) stopRuns(id, halted);
          if (computerOf(updated) === "off") void browsers?.close(id);
          return respond(response, 200, shown(updated));
        }
      }
    }
    if (collection === "counterparts" && action === "usage" && method === "GET" && id && idSchema.safeParse(id).success) {
      found(store.getCounterpart(id));
      return respond(response, 200, { days: USAGE_DAYS, ...store.usage(id, Date.now() - USAGE_DAYS * 86_400_000) });
    }
    if (collection === "counterparts" && action === "audit" && method === "GET" && id && idSchema.safeParse(id).success) {
      found(store.getCounterpart(id));
      const before = url.searchParams.get("before");
      if (before !== null && !/^\d+$/.test(before)) throw new RequestError(400, "Invalid page.");
      return respond(response, 200, store.audit(id, before === null ? Number.MAX_SAFE_INTEGER : validate(cursorSchema, Number(before)), AUDIT_PAGE));
    }
    if (collection === "counterparts" && action === "prompt" && method === "GET" && id && idSchema.safeParse(id).success) {
      const profile = found(store.getCounterpart(id));
      const chatParam = url.searchParams.get("conversationId");
      const conversationId = chatParam === null ? undefined : validate(idSchema, chatParam);
      let sections: PromptSection[];
      try {
        await self.settle();
        sections = promptFor({ id, settings: id === DEFAULT_COUNTERPART_ID ? settings() : nativeSettings(profile, settings()), conversationId });
      } catch (error) {
        // A broken owner profile stops runs too; say why instead of a bare error.
        throw new RequestError(409, error instanceof Error ? error.message : "The prompt could not be built.");
      }
      return respond(response, 200, sections.map((section) => ({ ...section, chars: section.text.length })));
    }
    if (collection === "browser" && action === undefined && id && idSchema.safeParse(id).success) {
      found(store.getCounterpart(id));
      if (!browsers) return respond(response, 200, { available: false, open: false, control: "bot", address: "", tabs: [], sites: [], files: [] });
      if (method === "GET") return respond(response, 200, await browsers.view(id, validate(cursorSchema, Number(url.searchParams.get("after") ?? "0"))));
      if (method === "POST") {
        const input = await readJson(request, browserActionSchema);
        if ((input.type === "take" || input.type === "teach") && computerOf(activeCounterpart(id)) === "off") throw new RequestError(409, "Turn the browser on first.");
        return respond(response, 200, await browsers.act(id, input));
      }
    }
    if (collection === "replays" && action === undefined && method === "GET" && id && idSchema.safeParse(id).success) {
      const run = found(store.getRun(id));
      const bot = counterpartOf(run.conversationId);
      const shot = url.searchParams.get("shot");
      if (shot === null) return respond(response, 200, await browsers?.replays.list(bot, id) ?? []);
      return respond(response, 200, { jpeg: await browsers?.replays.picture(bot, id, validate(cursorSchema, Number(shot))) ?? null });
    }
    if (collection === "spending" && id === undefined && method === "GET") return respond(response, 200, store.spending(USAGE_DAYS, Date.now()));
    if (collection === "evals" && id === undefined && method === "GET") return respond(response, 200, readEvalRuns(join(options.dataDir, "evals.sqlite")));
    if (collection === "counterparts" && action === "grants" && id && idSchema.safeParse(id).success) {
      found(store.getCounterpart(id));
      const now = options.scheduleClock.now();
      const grants = () => folder ? store.grants.list(id, folder, now) : [];
      if (method === "GET") return respond(response, 200, grants());
      if (method === "POST") {
        const input = await readJson(request, createGrantSchema);
        activeCounterpart(id);
        const profile = found(store.getCounterpart(id)); // read after the body, so access removed meanwhile counts
        if (!folder || !mayWrite(profile, folder)) throw new RequestError(409, `Turn on the project folder for ${profile.name} first.`);
        if (grants().length >= MAX_GRANTS) throw new RequestError(409, `A counterpart can have at most ${MAX_GRANTS} permissions like this.`);
        store.grants.create(id, folder, input, now);
        return respond(response, 201, grants());
      }
    }
    if (collection === "grants" && id && !action && method === "PUT" && idSchema.safeParse(id).success) {
      await readJson(request, revokeGrantSchema);
      const now = options.scheduleClock.now();
      const counterpartId = found(store.grants.revoke(id, now));
      return respond(response, 200, folder ? store.grants.list(counterpartId, folder, now) : []);
    }
    if (collection === "counterparts" && action === "memory" && id && idSchema.safeParse(id).success) {
      found(store.getCounterpart(id));
      if (method === "GET") return respond(response, 200, store.memory.facts(id));
      if (method === "PUT") {
        const change = await readJson(request, memoryChangeSchema);
        if (change.action === "share") activeCounterpart(change.recipient);
        if (!store.memory.change(id, change)) throw new RequestError(404, "No matching owned fact.");
        return respond(response, 200, store.memory.facts(id));
      }
    }
    if (collection === "conversations" && id === undefined) {
      if (method === "GET") {
        const counterpartId = validate(idSchema, url.searchParams.get("counterpartId") ?? DEFAULT_COUNTERPART_ID);
        found(store.getCounterpart(counterpartId));
        return respond(response, 200, store.listConversations(counterpartId));
      }
      if (method === "POST") {
        const { title, counterpartId = DEFAULT_COUNTERPART_ID } = await readJson(request, createConversationSchema);
        activeCounterpart(counterpartId);
        const conversation = { id: randomUUID(), title, counterpartId, createdAt: Date.now() };
        const created = store.createConversation(conversation);
        // Opening a new chat summarizes this Dual's earlier chats that have new finished replies.
        void summarizer?.kick({ onlyCounterpart: counterpartId, excludeConversationId: created.id });
        return respond(response, 201, created);
      }
    }
    if (collection === "conversations" && id && idSchema.safeParse(id).success) {
      const conversation = chatOf(id);
      if (method === "GET" && action === undefined) return respond(response, 200, conversation);
      if (method === "PUT" && action === undefined) {
        // A model applies from the next message; a reply already under way keeps its own.
        const { title, model } = await readJson(request, updateConversationSchema);
        const { model: previous, ...rest } = chatOf(id); // read after the body, so a change made meanwhile is kept
        const next = model === undefined ? previous : model;
        return respond(response, 200, store.saveConversation({ ...rest, ...(title !== undefined && { title }), ...(next && { model: next }) }));
      }
      if (method === "DELETE" && action === undefined) {
        const reason = keepsChat(id);
        if (reason) throw new RequestError(409, reason);
        const bot = counterpartOf(id);
        const runs = store.listRuns(id);
        store.deleteConversation(id);
        // The chat is gone by now, so a picture that cannot be removed is only logged.
        await Promise.all(runs.map((run) => browsers?.replays.remove(bot, run.id))).catch(() => {
          console.warn("OpenDual could not remove the browser pictures of a deleted chat.");
        });
        return respond(response, 200, conversation);
      }
      if (action === "messages" && method === "GET") {
        const messages: TranscriptMessage[] = store.listMessages(id).flatMap(({ id: messageId, runId, createdAt, message }) => {
          if (message.role === "system") return [];
          // What was typed or answered, never a file's contents; the attachments travel beside it in full.
          const text = plainText(message.content);
          const attachments = message.role === "user" ? attachmentsOf(message.content) : [];
          if (!text && !attachments.length) return [];
          return [{
            id: messageId, conversationId: id, runId, role: message.role, text, createdAt,
            ...(attachments.length ? { attachments } : {}),
          }];
        });
        return respond(response, 200, messages);
      }
      if (action === "runs" && method === "GET") return respond(response, 200, store.listRuns(id));
      if (action === "approvals" && method === "GET") return respond(response, 200, store.listApprovals(id));
      if (action === "commitments" && method === "GET") return respond(response, 200, store.schedule.commitments(id));
      if (action === "routines" && method === "GET") return respond(response, 200, store.schedule.list(id));
      if (action === "routines" && method === "POST") {
        const input = await readJson(request, createRoutineSchema);
        requireRunnable(id, true);
        if (input.saves) {
          const profile = found(store.getCounterpart(counterpartOf(id)));
          if (!folder || !mayWrite(profile, folder)) throw new RequestError(409, `Turn on the project folder for ${profile.name} first.`);
        }
        if (store.schedule.count(id) >= MAX_ROUTINES) throw new RequestError(409, `A conversation can have at most ${MAX_ROUTINES} routines.`);
        const routine = store.schedule.createRoutine(id, input, options.scheduleClock.now());
        if (!routine) throw new RequestError(400, "Expected a valid five-field cron expression and time zone.");
        return respond(response, 201, routine);
      }
    }
    if (collection === "app-access" && id === undefined && method === "POST") {
      const input = await readJson(request, moveAppAccessSchema);
      const apps = options.grantable?.apps;
      if (!apps) throw new RequestError(409, "Connect the account in Settings first.");
      const connections = await apps.connections(true).catch(() => { throw new RequestError(502, "Could not check your apps. Try again."); });
      const using = store.listCounterparts().filter((profile) => profile.apps?.some((item) => item.account === input.from));
      const moved = moveAppAccess(store, connections, input);
      // As after any other edit: what started under the old profile can no longer use its tools.
      for (const { id: bot } of using) stopRuns(bot, false);
      if (moved.automations) void watches.check();
      return respond(response, 200, moved);
    }
    if (collection === "app-connections" && id && !action && (method === "GET" || method === "POST")) {
      const app = validate(catalogSlugSchema, id);
      const apps = options.grantable?.apps;
      if (method === "POST") {
        if (!apps) throw new RequestError(409, "Set up apps in Settings first.");
        const page = await connectApp(apps.key, app).catch(() => { throw new RequestError(502, "Could not open the sign-in page. Try again."); });
        return respond(response, 200, { url: page });
      }
      const profile = found(store.getCounterpart(validate(idSchema, url.searchParams.get("counterpartId") ?? DEFAULT_COUNTERPART_ID)));
      if (!apps) return respond(response, 200, { state: "no-key", usable: false });
      const connections = await apps.connections(true).catch(() => { throw new RequestError(502, "Could not check your apps. Try again."); });
      return respond(response, 200, connectionFor(connections, app, profile));
    }
    if (collection === "app-names" && id === undefined && method === "POST") {
      const input = await readJson(request, nameAppAccountSchema);
      const apps = options.grantable?.apps;
      if (!apps) throw new RequestError(409, "Connect the account in Settings first.");
      const connections = await apps.connections(true).catch(() => { throw new RequestError(502, "Could not check your apps. Try again."); });
      const item = accountToName(connections, input);
      if (item.alias !== input.name) await nameConnection(apps.key, item.id, input.name).catch(() => { throw new RequestError(502, "Composio did not save the name. Try again, or use another name."); });
      // As after any other edit: what started under the old profile can no longer use its tools.
      for (const bot of relabelGrants(store, input)) stopRuns(bot, false);
      void apps.connections(true).catch(() => {}); // the Dual is told the new name from its next message
      return respond(response, 200, null);
    }
    if (collection === "app-routines" && !action) {
      const drafts = store.watches.drafts;
      if (id === undefined && method === "GET") return respond(response, 200, drafts.list());
      if (id === undefined && method === "POST") {
        const input = await readJson(request, createAppRoutineSchema);
        requireRunnable(input.conversationId, true);
        const block = draftBlock(store, input, settings());
        if (block && block !== "paused") throw new RequestError(409, "Check this chat’s model, account access and read permissions.");
        if (!options.grantable?.apps) throw new RequestError(409, "Connect the account in Settings first.");
        const existing = drafts.all();
        if (existing.length >= MAX_ROUTINES) throw new RequestError(409, "This computer has reached the app routine limit.");
        if (existing.some((item) => item.conversationId === input.conversationId && item.app === input.app && item.account === input.account)) {
          throw new RequestError(409, "This chat already has a routine for that account.");
        }
        drafts.create(input, options.scheduleClock.now());
        void watches.check();
        return respond(response, 201, drafts.list());
      }
      if (id && idSchema.safeParse(id).success && method === "PUT") {
        const { enabled } = await readJson(request, routineEnabledSchema);
        drafts.enable(found(drafts.get(id)), enabled, options.scheduleClock.now());
        if (enabled) void watches.check();
        return respond(response, 200, drafts.list());
      }
    }
    if (collection === "routines" && id === undefined && method === "GET") {
      return respond(response, 200, store.schedule.overview(options.scheduleClock.now()));
    }
    if (collection === "routines" && id && !action && method === "PUT" && idSchema.safeParse(id).success) {
      const input = await readJson(request, updateRoutineSchema);
      const existing = found(store.schedule.get(id));
      const editsSchedule = input.name !== undefined || input.prompt !== undefined || input.cron !== undefined || input.timeZone !== undefined;
      if (editsSchedule && existing.kind !== "cron") throw new RequestError(409, "Only a recurring automation can be edited.");
      if (editsSchedule && store.schedule.update(id, input, options.scheduleClock.now()) === undefined) {
        throw new RequestError(400, existing.kind === "cron" && existing.watch ? "A page can be checked every 15 minutes at most." : "Expected a valid five-field cron expression and time zone.");
      }
      if (input.enabled !== undefined) found(store.schedule.setEnabled(id, input.enabled, options.scheduleClock.now()));
      return respond(response, 200, found(store.schedule.get(id)));
    }
    if (collection === "routines" && id && action === "run" && method === "POST" && idSchema.safeParse(id).success) {
      return respond(response, 200, found(store.schedule.runNow(id, options.scheduleClock.now())));
    }
    if (collection === "routines" && id && !action && method === "DELETE" && idSchema.safeParse(id).success) {
      const removed = found(store.schedule.get(id));
      if (!store.schedule.cancel(id)) throw new RequestError(404, "Not found.");
      return respond(response, 200, removed);
    }
    if (collection === "runs" && id && idSchema.safeParse(id).success) {
      if (method === "GET" && action === undefined) return respond(response, 200, found(store.getRun(id)));
      if (method === "GET" && action === "team") return respond(response, 200, team.parts(found(store.getRun(id)).id));
      if (method === "POST" && action === "eval-case") {
        const run = found(store.getRun(id));
        if (run.status !== "finished") throw new RequestError(409, "Wait for this answer to finish before reporting it.");
        const messages = store.listMessages(run.conversationId).filter((message) => message.runId === id).map(({ message }) => message);
        const caseId = `reported-${randomBytes(6).toString("hex")}`;
        try {
          // Load the eval harness only for an explicit report; it starts a separate throwaway host with a scripted model.
          const { captureScenario } = await import("../evals/capture.ts");
          await captureScenario(messages, {
            id: caseId, about: "The owner reported this answer as bad.", timeZone: settings().owner?.timeZone ?? "UTC",
            ownerName: settings().owner?.name, dataDir: options.dataDir,
            destination: join(options.dataDir, "evals", "scenarios", `${caseId}.json`),
          });
        } catch {
          throw new RequestError(409, "This answer could not be saved as an eval case.");
        }
        return respond(response, 201, { id: caseId });
      }
    }
    if (collection === "approvals" && id && idSchema.safeParse(id).success) {
      if (method === "GET" && action === undefined) return respond(response, 200, found(store.getApproval(id)));
    }
    if (collection === "models" && id === undefined && method === "POST") {
      const { provider, baseUrl } = await readJson(request, modelsRequestSchema);
      try {
        if (provider !== "codex") return respond(response, 200, { models: await modelsFor(provider, baseUrl) });
        const command = await codexCommand();
        if (!command) throw new Error("Codex was not found.");
        return respond(response, 200, { models: await listCodexModels(command, codexEnv) });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new RequestError(502, `Could not list models: ${secretRedactor(process.env)(detail).slice(0, 300)}`);
      }
    }
    if (collection === "services" && id === undefined && method === "GET") return respond(response, 200, services());
    if (collection === "services" && id === "usage" && action === undefined && method === "GET") {
      const only = url.searchParams.get("service");
      return respond(response, 200, await serviceUsage(services().filter((service) => only === null || service.id === only), store.spending(USAGE_DAYS, Date.now()), {
        keyFor: openaiKeyFor,
        chatGpt: async () => {
          const command = await codexCommand();
          if (!command) throw new Error("Codex was not found.");
          return chatGptLimits(command, codexEnv);
        },
      }));
    }
    if (collection === "engines" && id === "codex" && action === undefined && method === "GET") {
      return respond(response, 200, await signIn.status());
    }
    if (collection === "engines" && id === "codex" && action === undefined && method === "DELETE") {
      try {
        await signIn.disconnect();
      } catch (error) {
        throw new RequestError(502, `Could not disconnect ChatGPT: ${secretRedactor(process.env)(error instanceof Error ? error.message : String(error)).slice(0, 300)}`);
      }
      return respond(response, 200, await signIn.status());
    }
    if (collection === "engines" && id === "codex" && action === "sign-in") {
      if (method === "POST") {
        try {
          return respond(response, 200, { url: await signIn.start() });
        } catch (error) {
          throw new RequestError(502, `Could not start the ChatGPT sign-in: ${secretRedactor(process.env)(error instanceof Error ? error.message : String(error)).slice(0, 300)}`);
        }
      }
      if (method === "DELETE") {
        signIn.cancel();
        return respond(response, 200, await signIn.status());
      }
    }
    if (collection === "settings" && id === undefined) {
      if (method === "GET") return respond(response, 200, settings());
      if (method === "PUT") {
        const previous = settings();
        // Only saving the notes themselves shares them, so this mark is the host's to set.
        const { ownerNotesShared: _, ...input } = await readJson(request, settingsSchema);
        const updated = { ...input, ...(previous.ownerNotesShared && { ownerNotesShared: true }) };
        store.saveSettings(updated);
        if (!isDeepStrictEqual(previous.policy, updated.policy)) {
          for (const run of store.unfinishedRuns()) {
            if (run.counterpart && run.counterpart.id !== DEFAULT_COUNTERPART_ID) manager.stop(run);
          }
        }
        indexer.kick();
        void watches.check();
        return respond(response, 200, updated);
      }
    }
    throw new RequestError(404, "Not found.");
  }

  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    try {
      const url = checkedUrl(request);
      requireAuth(request);
      if (url.pathname !== "/v1/stream") throw new RequestError(404, "Not found.");
      const selection = subscriptionFor(url);
      wsServer.handleUpgrade(request, socket, head, (client) => {
        const subscription = { ...selection, send: (event: StreamEvent) => send(client, event) };
        client.on("error", () => client.terminate());
        client.on("close", () => subscribers.delete(subscription));
        client.on("message", () => client.close(1008, "Use HTTP for commands"));
        try {
          subscribe(subscription);
        } catch {
          client.terminate();
        }
      });
    } catch (error) {
      const status = error instanceof RequestError ? error.status : 500;
      socket.end(`HTTP/1.1 ${status} Request rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
  });

  const composioKey = options.allowRealApps === false ? undefined : process.env.COMPOSIO_API_KEY || undefined;
  const bots = proactive({
    store, settings, provider: (current) => (options.backgroundProvider ?? modelProvider)(current), submit: (trigger) => manager.submit(trigger),
    catalog: options.grantable?.apps, now: () => options.scheduleClock.now(), redact: options.redactProviderError ?? secretRedactor(process.env),
  });
  const watches = watchApps({
    store, settings, checkMail: (runTool) => bots.check(runTool),
    checkDrafts: (closed) => checkDrafts({
      store, settings, catalog: options.grantable?.apps, now: () => options.scheduleClock.now(),
      submit: (trigger, queued) => manager.submit(trigger, queued),
      read: (slug, args, account) => runAppTool(options.grantable!.apps!.key, slug, args, { account }),
    }, closed),
    runTool: options.runAppTool ?? (composioKey ? (slug, args, account) => runAppTool(composioKey, slug, args, { account }) : undefined),
    now: () => options.scheduleClock.now(), redact: options.redactProviderError ?? secretRedactor(process.env),
  });
  let watchTimer: ReturnType<typeof setInterval> | undefined;
  let lateTimer: ReturnType<typeof setInterval> | undefined;
  let stopScheduler: () => void;
  try {
    const listening = once(server, "listening");
    server.listen(options.port ?? DEFAULT_PORT, LOOPBACK);
    await listening;
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a loopback TCP listener.");
    port = address.port;
    void self.refresh();
    manager.start();
    options.meetings.start(manager);
    indexer.kick();
    summarizer?.start();
    stopScheduler = startScheduler(store.schedule, options.scheduleClock, (trigger, onQueued) => manager.submit(trigger, onQueued),
      // Reminders and meeting prep cost little or nothing, so only a pause holds them.
      ({ kind, conversationId }) => kind === "reminder" || kind === "meeting" ? store.held(counterpartOf(conversationId)) : store.blocked(counterpartOf(conversationId)),
      (id) => void pages?.check(id));
    watchTimer = setInterval(() => void watches.check(), WATCH_EVERY_MS);
    watchTimer.unref();
    bots.adopt();
    void watches.check();
    jobs?.start();
    lateTimer = setInterval(() => void options.lateServers().then((late) => tools.push(...late)), LATE_SERVERS_MS);
    lateTimer.unref();
  } catch (error) {
    server.close();
    server.closeAllConnections();
    wsServer.close();
    indexer.close();
    summarizer?.close();
    learner?.close();
    await Promise.all([manager.close(), options.meetings.stop()]);
    await browsers?.closeAll();
    closeCodex();
    throw error;
  }
  let closing: Promise<void> | undefined;
  return {
    url: `http://${LOOPBACK}:${port}`,
    close: () => closing ??= (async () => {
      stopScheduler();
      jobs?.stop();
      clearInterval(watchTimer);
      clearInterval(lateTimer);
      indexer.close();
      summarizer?.close();
      learner?.close();
      const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const client of wsServer.clients) client.terminate();
      server.closeAllConnections();
      wsServer.close();
      try {
        bots.stop();
        await Promise.all([stopped, manager.close(), watches.stop(), pages?.stop(), options.meetings.stop()]);
        await browsers?.closeAll();
      } finally {
        closeCodex();
        await release();
      }
    })(),
  };
}

function send(socket: WebSocket, event: StreamEvent): boolean {
  if (socket.readyState !== WebSocket.OPEN) return false;
  const data = JSON.stringify(event);
  if (socket.bufferedAmount + Buffer.byteLength(data) > MAX_STREAM_BYTES) {
    socket.terminate();
    return false;
  }
  socket.send(data);
  return true;
}

/**
 * The key for an OpenAI-compatible server, bound to that server's origin: a key the desktop saved for it, or else
 * `OPENAI_API_KEY` when it belongs there (OPENDUAL_OPENAI_KEY_ORIGIN, else OPENDUAL_BASE_URL, else OpenAI).
 * Any other server gets no key, so switching servers never hands one server's key to another.
 */
export function openaiKeyFor(baseUrl: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const origin = new URL(baseUrl ?? DEFAULT_OPENAI_BASE_URL).origin;
  const saved = savedOpenAIKeys(env)[origin];
  if (saved) return saved;
  const keyFor = env.OPENDUAL_OPENAI_KEY_ORIGIN || env.OPENDUAL_BASE_URL || DEFAULT_OPENAI_BASE_URL;
  return URL.canParse(keyFor) && new URL(keyFor).origin === origin ? env.OPENAI_API_KEY || undefined : undefined;
}

/** Embeddings for memory from the server the owner chose, with that server's key, or undefined when they chose none. */
export function embedderFor(settings: Settings | undefined, env: NodeJS.ProcessEnv = process.env): Embedder | undefined {
  const config = settings?.embeddings;
  // Settings saved before a server was required have none: embeddings stay off rather than pick one.
  if (!config?.baseUrl) return undefined;
  const { baseUrl, model } = config;
  const apiKey = openaiKeyFor(baseUrl, env);
  return {
    // The whole server URL, not only its origin: one origin can serve several APIs, each with its own models.
    model: `${model} @ ${new URL(baseUrl).href.replace(/\/+$/, "")}`,
    embed: (texts, signal) => embed({ baseUrl, model, apiKey, signal }, texts),
  };
}

/** The OpenCode address in these settings, or undefined for any other server. */
const openCodeUrl = (baseUrl: string | undefined) => [OPENCODE_BASE_URL, OPENCODE_GO_BASE_URL].find((url) => url === baseUrl?.replace(/\/+$/, ""));

/** The API model provider the owner chose. Codex needs the owner's program, which the host starts (codexEngine). */
export function providerFor(settings: Settings, env: NodeJS.ProcessEnv = process.env, version?: string): Provider {
  if (settings.provider === "openai-compatible") {
    const apiKey = openaiKeyFor(settings.baseUrl, env);
    const openCode = openCodeUrl(settings.baseUrl);
    if (openCode) {
      // OpenCode asks every agent to say which one it is, and to give each conversation an id of its own.
      const headers = ({ session = "" }: { session?: string }) => ({ "user-agent": version ? `OpenDual/${version}` : "OpenDual", "x-opencode-session": session });
      let resolved: Provider | undefined;
      return { id: `opencode:${settings.model}`, async turn(request) {
        if (!resolved) {
          const model = (await openCodeModels(openCode, request.signal)).find((item) => item.id === settings.model);
          if (!model) throw new Error("This OpenCode model is not available in a supported API format. Choose another model.");
          resolved = openaiCompatibleProvider({ baseUrl: openCode, model: settings.model, apiKey, api: model.api, returnsReasoning: model.returnsReasoning, headers });
        }
        // A call outside any chat is a conversation of its own, and stays the same one when it is tried again.
        return resolved.turn({ ...request, session: request.session ?? randomUUID() });
      } };
    }
    return openaiCompatibleProvider({ baseUrl: settings.baseUrl, model: settings.model, apiKey });
  }
  if (settings.provider === "codex") throw new Error("Codex is started by the host, not reached over an API.");
  return anthropicProvider({ model: settings.model, effort: settings.effort });
}

/** Models an API-key provider offers, for the picker in Settings. Codex's list comes from Codex (listCodexModels). */
export async function modelsFor(provider: Settings["provider"], baseUrl: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<ModelOption[]> {
  const signal = AbortSignal.timeout(10_000);
  const openCode = openCodeUrl(baseUrl);
  if (provider === "openai-compatible" && openCode) return (await openCodeModels(openCode, signal)).map(({ id }) => ({ id })).sort((a, b) => a.id.localeCompare(b.id));
  if (provider === "openai-compatible") return (await listModels({ baseUrl, apiKey: openaiKeyFor(baseUrl, env), signal })).map((id) => ({ id }));
  if (provider === "anthropic") return (await listAnthropicModels({ signal })).map((id) => ({ id }));
  return [];
}

/** The environment's settings, or Claude's defaults with a warning, so a bad variable never locks Settings. */
function environmentSettings(): Settings {
  try {
    return defaultSettings();
  } catch (error) {
    console.warn(`OpenDual: ${error instanceof Error ? error.message : String(error)} Using the default provider until Settings are saved.`);
    return defaultSettings({});
  }
}

/**
 * Settings for a host with none saved yet. The environment picks the model: OPENDUAL_PROVIDER (anthropic or
 * openai-compatible), OPENDUAL_BASE_URL and OPENDUAL_MODEL. The owner's saved settings always win.
 */
export function defaultSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const result = settingsSchema.safeParse({
    provider: env.OPENDUAL_PROVIDER || undefined, baseUrl: env.OPENDUAL_BASE_URL || undefined,
    model: env.OPENDUAL_MODEL || (env.OPENDUAL_PROVIDER === "codex" ? "default" : DEFAULT_ANTHROPIC_MODEL), effort: "high", policy: DEFAULT_POLICY,
  });
  if (!result.success) {
    throw new Error(`Check OPENDUAL_PROVIDER, OPENDUAL_BASE_URL and OPENDUAL_MODEL: ${result.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`);
  }
  if (result.data.provider === "openai-compatible" && !env.OPENDUAL_MODEL) throw new Error("Set OPENDUAL_MODEL to the model the OpenAI-compatible server should run.");
  return result.data;
}
