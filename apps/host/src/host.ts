import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { anthropicProvider, DEFAULT_ANTHROPIC_MODEL, listAnthropicModels } from "@opendual/core/providers/anthropic";
import { DEFAULT_OPENAI_BASE_URL, embed, listModels, openaiCompatibleProvider } from "@opendual/core/providers/openai";
import { DEFAULT_POLICY } from "@opendual/core/policy";
import type { Tool } from "@opendual/core/tools";
import type { Provider } from "@opendual/core/types";
import { loadTools, type LoadedTools, type McpTokenResolver } from "@opendual/tools";
import { runAppTool } from "@opendual/tools/apps";
import {
  createConversationSchema, createRoutineSchema, cursorSchema, hostNonceSchema, idSchema, modelsRequestSchema,
  settingsSchema, workspaceAccessSchema,
  type ModelOption, type Settings, type SettingsInput, type StreamEvent, type TranscriptMessage,
} from "@opendual/protocol";
import { canReceive, ownerEvents, presenceRequestSchema, presenceSchema, type Capability } from "@opendual/protocol/presence";
import { WebSocket, WebSocketServer } from "ws";
import type { ZodType } from "zod";
import { DEFAULT_PORT, hostIdentityProof, LOOPBACK, readToken, savedOpenAIKeys, secretRedactor, tokenPath } from "./config.ts";
import { DEMO_SYSTEM, demoTools } from "./demo.ts";
import { memoryIndexer, memoryTools, withOwner, withOwnerProfile, type Embedder } from "./memory.ts";
import { prepareDataDirectory } from "./private-data.ts";
import { runManager } from "./run-manager.ts";
import { codexStatus, findCodex, listCodexModels, type CodexCommand } from "./codex.ts";
import { MAX_ROUTINES, schedulingTools, startScheduler, systemClock, withCommitmentDetails, type SchedulerClock } from "./scheduling.ts";
import { SqliteStore } from "./sqlite-store.ts";
import { WATCH_EVERY_MS, watchApps, type RunAppTool } from "./watching.ts";

export interface HostOptions {
  dataDir: string;
  port?: number;
  provider?: Provider;
  redactProviderError?: (message: string) => string;
  system?: string;
  /** Replaces the default tools: the demo tools, the built-in tools and the MCP servers in tools.json. */
  tools?: readonly Tool[];
  /** Unlocks tokens saved through desktop Settings. */
  mcpToken?: McpTokenResolver;
  initialSettings?: SettingsInput;
  scheduleClock?: SchedulerClock;
  /** Replaces running app tools through the owner's Composio key, for the app watches (tests). */
  runAppTool?: RunAppTool;
  /** Replaces finding the owner's Codex, and the folder a writing Codex run may change (tests). */
  codex?: { command?: CodexCommand; workspace?: string; env?: NodeJS.ProcessEnv };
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

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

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

async function readJson<T>(request: IncomingMessage, schema: ZodType<T>): Promise<T> {
  if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw new RequestError(415, "Expected a JSON request.");
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > 96 * 1024) throw new RequestError(413, "Request body is too large.");
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RequestError(400, "Invalid JSON.");
  }
  return validate(schema, value);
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
    const scheduleClock = options.scheduleClock ?? systemClock;
    let tools = options.tools;
    if (!tools) {
      const builtIn = [...demoTools(options.dataDir), ...memoryTools(store.memory, () => embedderFor(store?.getSettings())), ...schedulingTools(store, scheduleClock)];
      loaded = await loadTools(options.dataDir, {
        reserved: builtIn.map((tool) => tool.name), composioKey: process.env.COMPOSIO_API_KEY || undefined,
        mcpToken: options.mcpToken,
      });
      const redact = options.redactProviderError ?? secretRedactor(process.env);
      for (const problem of loaded.problems) console.warn(`OpenDual tools: ${redact(problem)}`);
      tools = [...builtIn, ...loaded.tools];
    }
    const ledger = store.schedule;
    const commitments = (tool: Tool) => withCommitmentDetails(tool, (runId, details) => ledger.recordCommitment(runId, details, scheduleClock.now()));
    const codex = { ...options.codex, workspace: options.codex?.workspace ?? loaded?.workspace };
    return await listen({ ...options, tools: tools.map(commitments), scheduleClock, codex }, token, store, release);
  } catch (error) {
    await release();
    throw error;
  }
}

async function listen(options: HostOptions & { tools: readonly Tool[]; scheduleClock: SchedulerClock }, token: string, store: SqliteStore, release: () => Promise<void>): Promise<OpenDualHost> {
  const wsServer = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1024 });
  const subscribers = new Set<Subscription>();
  const auth = Buffer.from(`Bearer ${token}`);
  // Read only when nothing is saved, so a bad environment cannot stop a host that has saved settings.
  let defaults = options.initialSettings;
  // Settings saved before first-run setup existed, or conversations without saved settings, mean an owner already set up.
  const settings = () => {
    const saved = store.getSettings();
    return settingsSchema.parse(saved ? { setupDone: true, ...saved } : { ...(defaults ??= environmentSettings()), setupDone: store.listConversations().length > 0 });
  };
  const indexer = memoryIndexer(store.memory, () => embedderFor(store.getSettings()), options.redactProviderError ?? secretRedactor(process.env));
  const providers = new Map<string, Provider>();
  // Found when first needed and kept; a Codex that is not found yet is looked for again next time.
  let codexFound = options.codex?.command;
  const codexCommand = async () => (codexFound ??= await findCodex());
  const manager = runManager({
    codex: { command: codexCommand, workspace: options.codex?.workspace, env: options.codex?.env },
    store, settings, system: () => withOwnerProfile(withOwner(options.system ?? DEMO_SYSTEM, settings().owner), options.dataDir), tools: options.tools,
    embedder: () => embedderFor(store.getSettings()),
    redactProviderError: options.redactProviderError ?? secretRedactor(process.env),
    provider: (current) => {
      if (options.provider) return options.provider;
      const key = JSON.stringify([current.provider, current.baseUrl, current.model, current.effort]);
      // Keep the four most recently used configurations, so each lane keeps its provider and breaker.
      const provider = providers.get(key) ?? providerFor(current);
      providers.delete(key);
      providers.set(key, provider);
      if (providers.size > 4) providers.delete(providers.keys().next().value!);
      return provider;
    },
    publish: (event) => {
      for (const subscription of subscribers) {
        if (event.conversationId === subscription.conversationId && event.seq > subscription.cursor
          && (!subscription.runId || event.runId === subscription.runId) && canReceive(subscription.can, event)
          && subscription.send(event)) {
          subscription.cursor = event.seq;
        }
      }
    },
  });
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, (request, response) => {
    void route(request, response).catch((error: unknown) => {
      if (response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      request.resume();
      if (error instanceof RequestError) respond(response, error.status, { error: error.message });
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

  async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = checkedUrl(request);
    if (request.method === "GET" && url.pathname === "/v1/identity") {
      const nonce = validate(hostNonceSchema, url.searchParams.get("nonce"));
      return respond(response, 200, { proof: hostIdentityProof(token, port, nonce) });
    }
    requireAuth(request);
    if (request.method === "GET" && url.pathname === "/v1/events") return openEventStream(url, request, response);
    if (request.method === "POST" && url.pathname === "/v1/presence/events") {
      const { presence, event } = await readJson(request, presenceRequestSchema);
      if (ownerEvents.has(event.type) && !presence.can.includes("owner")) {
        throw new RequestError(403, "Only an owner presence can send this event.");
      }
      switch (event.type) {
        case "owner.message":
        case "owner.speech": {
          found(store.getConversation(event.conversationId));
          const origin = { type: event.type === "owner.speech" ? "speech" : "message", presence: presence.kind } as const;
          const run = manager.submit({ conversationId: event.conversationId, text: event.text, origin });
          if (!run) throw new RequestError(503, "The host cannot start new runs.");
          return respond(response, 202, run);
        }
        case "run.stop": {
          manager.stop(found(store.getRun(event.runId)));
          return respond(response, 202, found(store.getRun(event.runId)));
        }
        case "approval.answer": {
          const approval = manager.answer(found(store.getApproval(event.approvalId)), event.decision);
          if (!approval) throw new RequestError(409, "This approval is no longer pending.");
          return respond(response, 200, approval);
        }
        case "meeting.started":
        case "meeting.ended":
        case "meeting.question":
          // ponytail: accepted by the contract only; handled once Claude Meet (X2) is integrated.
          throw new RequestError(501, "Meeting events are not handled yet.");
      }
    }
    if (url.pathname === "/v1/workspace" && (request.method === "GET" || request.method === "PUT")) {
      const update = request.method === "PUT" ? await readJson(request, workspaceAccessSchema) : undefined;
      const current = settings();
      const path = options.codex?.workspace ?? null;
      if (update && (current.provider !== "codex" || (update.codexSandbox === "workspace-write" && !path))) {
        throw new RequestError(409, "Select Codex and configure a workspace before changing its access.");
      }
      if (update) store.saveSettings({ ...current, ...update });
      return respond(response, 200, { path, provider: current.provider, codexSandbox: update?.codexSandbox ?? current.codexSandbox });
    }
    const [version, collection, id, action, ...rest] = url.pathname.slice(1).split("/");
    if (version !== "v1" || rest.length) throw new RequestError(404, "Not found.");
    const method = request.method;
    if (collection === "conversations" && id === undefined) {
      if (method === "GET") return respond(response, 200, store.listConversations());
      if (method === "POST") {
        const { title } = await readJson(request, createConversationSchema);
        const conversation = { id: randomUUID(), title, createdAt: Date.now() };
        store.createConversation(conversation);
        return respond(response, 201, conversation);
      }
    }
    if (collection === "conversations" && id && idSchema.safeParse(id).success) {
      const conversation = found(store.getConversation(id));
      if (method === "GET" && action === undefined) return respond(response, 200, conversation);
      if (action === "messages" && method === "GET") {
        const messages: TranscriptMessage[] = store.listMessages(id).flatMap(({ id: messageId, runId, createdAt, message }) => {
          if (message.role === "system") return [];
          const text = typeof message.content === "string" ? message.content :
            message.content?.flatMap((block) => block.type === "text" ? [block.text] : []).join("");
          return text ? [{ id: messageId, conversationId: id, runId, role: message.role, text, createdAt }] : [];
        });
        return respond(response, 200, messages);
      }
      if (action === "runs" && method === "GET") return respond(response, 200, store.listRuns(id));
      if (action === "approvals" && method === "GET") return respond(response, 200, store.listApprovals(id));
      if (action === "commitments" && method === "GET") return respond(response, 200, store.schedule.commitments(id));
      if (action === "routines" && method === "GET") return respond(response, 200, store.schedule.list(id));
      if (action === "routines" && method === "POST") {
        found(store.getConversation(id));
        const input = await readJson(request, createRoutineSchema);
        if (store.schedule.count(id) >= MAX_ROUTINES) throw new RequestError(409, `A conversation can have at most ${MAX_ROUTINES} routines.`);
        const routine = store.schedule.createRoutine(id, input, options.scheduleClock.now());
        if (!routine) throw new RequestError(400, "Expected a valid five-field cron expression and time zone.");
        return respond(response, 201, routine);
      }
    }
    if (collection === "routines" && id && !action && method === "DELETE" && idSchema.safeParse(id).success) {
      if (!store.schedule.cancel(id)) throw new RequestError(404, "Not found.");
      response.writeHead(204).end();
      return;
    }
    if (collection === "runs" && id && idSchema.safeParse(id).success) {
      if (method === "GET" && action === undefined) return respond(response, 200, found(store.getRun(id)));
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
        return respond(response, 200, { models: await listCodexModels(command, options.codex?.env) });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new RequestError(502, `Could not list models: ${secretRedactor(process.env)(detail).slice(0, 300)}`);
      }
    }
    if (collection === "engines" && id === "codex" && action === undefined && method === "GET") {
      return respond(response, 200, await codexStatus(await codexCommand(), options.codex?.env));
    }
    if (collection === "settings" && id === undefined) {
      if (method === "GET") return respond(response, 200, settings());
      if (method === "PUT") {
        const updated = await readJson(request, settingsSchema);
        store.saveSettings(updated);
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

  const composioKey = process.env.COMPOSIO_API_KEY || undefined;
  const watches = watchApps({
    store, settings, submit: (trigger) => manager.submit(trigger),
    runTool: options.runAppTool ?? (composioKey ? (slug, args) => runAppTool(composioKey, slug, args) : undefined),
    now: () => options.scheduleClock.now(), redact: options.redactProviderError ?? secretRedactor(process.env),
  });
  let watchTimer: ReturnType<typeof setInterval> | undefined;
  let stopScheduler: () => void;
  try {
    const listening = once(server, "listening");
    server.listen(options.port ?? DEFAULT_PORT, LOOPBACK);
    await listening;
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a loopback TCP listener.");
    port = address.port;
    manager.start();
    indexer.kick();
    stopScheduler = startScheduler(store.schedule, options.scheduleClock, (trigger, onQueued) => manager.submit(trigger, onQueued));
    watchTimer = setInterval(() => void watches.check(), WATCH_EVERY_MS);
    watchTimer.unref();
    void watches.check();
  } catch (error) {
    server.close();
    server.closeAllConnections();
    wsServer.close();
    indexer.close();
    await manager.close();
    throw error;
  }
  let closing: Promise<void> | undefined;
  return {
    url: `http://${LOOPBACK}:${port}`,
    close: () => closing ??= (async () => {
      stopScheduler();
      clearInterval(watchTimer);
      indexer.close();
      const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const client of wsServer.clients) client.terminate();
      server.closeAllConnections();
      wsServer.close();
      try {
        await Promise.all([stopped, manager.close(), watches.stop()]);
      } finally {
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

/** The model provider the owner chose. Codex is not a model provider: the orchestrator hands it whole runs. */
export function providerFor(settings: Settings, env: NodeJS.ProcessEnv = process.env): Provider {
  if (settings.provider === "openai-compatible") {
    return openaiCompatibleProvider({ baseUrl: settings.baseUrl, model: settings.model, apiKey: openaiKeyFor(settings.baseUrl, env) });
  }
  if (settings.provider === "codex") throw new Error("Codex runs through the Codex engine, not a model provider.");
  return anthropicProvider({ model: settings.model, effort: settings.effort });
}

/** Models an API-key provider offers, for the picker in Settings. Codex's list comes from Codex (listCodexModels). */
export async function modelsFor(provider: Settings["provider"], baseUrl: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<ModelOption[]> {
  const signal = AbortSignal.timeout(10_000);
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
