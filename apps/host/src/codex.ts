// The Codex engine: whole runs handed to the owner's own Codex program, which uses its own sign-in (a ChatGPT plan).
// OpenDual never sees that sign-in. Codex runs its own agent loop and tools under its own sandbox, so OpenDual's
// approval policy does not apply inside a Codex run; the owner is told so in Settings.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import type { RunResult } from "@opendual/core/loop";
import type { EventSink, MessageParam } from "@opendual/core/types";
import type { CodexStatus, ModelOption, Settings } from "@opendual/protocol";
import { REPLY_STYLE } from "./demo.ts";

/** How to start Codex: the program, and arguments that go before Codex's own (tests run a script through node). */
export interface CodexCommand {
  file: string;
  args: string[];
}

const SECRET_ENV = /^(ANTHROPIC_|OPENAI_|CODEX_API_KEY$|COMPOSIO_API_KEY$|OPENDUAL_)/i;

/**
 * The owner's Codex: OPENDUAL_CODEX_PATH, else `codex` on PATH, else (Windows) the one inside the Codex app.
 * The path comes from the environment, never from settings, so nothing that can edit settings can choose a program.
 */
export async function findCodex(env: NodeJS.ProcessEnv = process.env): Promise<CodexCommand | undefined> {
  if (env.OPENDUAL_CODEX_PATH) return existsSync(env.OPENDUAL_CODEX_PATH) ? { file: env.OPENDUAL_CODEX_PATH, args: [] } : undefined;
  const names = process.platform === "win32" ? ["codex.exe"] : ["codex"];
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean)) {
    for (const name of names) if (existsSync(join(dir, name))) return { file: join(dir, name), args: [] };
  }
  if (process.platform === "win32") {
    const found = await output("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "(Get-AppxPackage -Name OpenAI.Codex).InstallLocation"], env, 10_000);
    const location = found.stdout.trim().split(/\r?\n/)[0];
    const file = location && join(location, "app", "resources", "codex.exe");
    if (file && existsSync(file)) return { file, args: [] };
  }
  return undefined;
}

/** The environment Codex gets: everything but API keys, so it runs on the owner's Codex sign-in. */
function codexEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && !SECRET_ENV.test(entry[0])));
}

/** A short command's output, without blocking the host. */
function output(file: string, args: string[], env: NodeJS.ProcessEnv, timeout: number): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { encoding: "utf8", timeout, windowsHide: true, env: codexEnvironment(env), maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}

/** Whether Codex is installed and signed in. Only Codex's own one-line answer is returned, never any credential. */
export async function codexStatus(command: CodexCommand | undefined, env: NodeJS.ProcessEnv = process.env): Promise<CodexStatus> {
  if (!command) return { found: false, signedIn: null };
  const result = await output(command.file, [...command.args, "login", "status"], env, 15_000);
  const line = `${result.stdout}\n${result.stderr}`.trim().split(/\r?\n/).find(Boolean) ?? "";
  return { found: true, signedIn: result.ok && /logged in/i.test(line) ? line.slice(0, 200) : null };
}

export interface CodexRunOptions {
  command: CodexCommand;
  runId: string;
  settings: Settings;
  system: string;
  /** The conversation through the owner's new message. */
  history: readonly MessageParam[];
  /** Codex's own thread for this conversation, if it has one. */
  threadId: string | undefined;
  saveThreadId: (threadId: string | undefined) => void;
  /** The tools.json workspace: the only place a workspace-write run may change files. */
  workspace: string | undefined;
  signal: AbortSignal;
  deadlineMs: number;
  onEvent: EventSink;
  onText: (delta: string) => void;
  onMessage: (message: MessageParam) => void;
  redactError?: (message: string) => string;
  env?: NodeJS.ProcessEnv;
}

type CodexItem = {
  id: string;
  type: string;
  text?: string;
  command?: string;
  exitCode?: number | null;
  status?: string;
  changes?: unknown;
  server?: string;
  tool?: string;
  query?: string;
};
interface CodexNotice {
  threadId?: string;
  turnId?: string;
  itemId?: string;
  delta?: string;
  item?: CodexItem;
  turn?: { id: string; status: string; error?: { message?: string } };
  tokenUsage?: { last?: { inputTokens: number; outputTokens: number } };
}
interface RpcFrame {
  id?: number | string;
  method?: string;
  params?: CodexNotice;
  error?: { message?: string };
  result?: { thread?: { id?: string }; turn?: { id?: string } };
}

function text(message: MessageParam): string {
  const content = message.content ?? "";
  if (typeof content === "string") return content;
  return content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

/** Give new threads the full context. Resumed threads get the current message and reply style. */
function prompt(options: CodexRunOptions, fresh: boolean): string {
  const latest = text(options.history.at(-1) ?? { role: "user", content: "" });
  if (!fresh) return `<reply_style>\n${REPLY_STYLE}\n</reply_style>\n\n${latest}`;
  // ponytail: the most recent 100,000 characters of earlier conversation; older turns are left out.
  const earlier = options.history.slice(0, -1).map((message) => `${message.role === "user" ? "Owner" : "Assistant"}: ${text(message)}`)
    .filter((line) => !line.endsWith(": ")).join("\n\n").slice(-100_000);
  return [
    `<assistant_instructions>\n${options.system}\n</assistant_instructions>`,
    ...(earlier ? [`<earlier conversation, for context only>\n${earlier}\n</earlier conversation>`] : []),
    latest,
  ].join("\n\n");
}

function toolName(item: CodexItem): string | undefined {
  if (item.type === "commandExecution") return "codex.shell";
  if (item.type === "fileChange") return "codex.edit";
  if (item.type === "webSearch") return "codex.web_search";
  if (item.type === "mcpToolCall") return `codex.mcp.${item.server ?? "server"}.${item.tool ?? "tool"}`;
  return undefined;
}

function toolInput(item: CodexItem): unknown {
  if (item.type === "commandExecution") return { command: item.command };
  if (item.type === "fileChange") return { changes: item.changes };
  if (item.type === "webSearch") return { query: item.query };
  return {};
}

/**
 * The models the owner's plan offers, asked of their own Codex (`model/list`), for the picker in Settings. This only
 * reads Codex's catalog; it starts no turn and uses none of the plan.
 */
export async function listCodexModels(command: CodexCommand, env: NodeJS.ProcessEnv = process.env): Promise<ModelOption[]> {
  const child = spawn(command.file, [...command.args, "app-server", "--listen", "stdio://"], {
    env: codexEnvironment(env), windowsHide: true, signal: AbortSignal.timeout(20_000),
  });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  let next = 0;
  const send = (frame: object) => child.stdin.write(`${JSON.stringify(frame)}\n`);
  const request = async (method: string, params: object): Promise<unknown> => {
    const id = ++next;
    send({ id, method, params });
    for (;;) {
      const line = await lines.next();
      if (line.done) throw new Error("Codex closed before listing its models.");
      let frame: { id?: unknown; method?: string; error?: { message?: string }; result?: unknown };
      try {
        frame = JSON.parse(line.value) as typeof frame;
      } catch {
        continue;
      }
      if (frame.method) {
        if (frame.id !== undefined) send({ id: frame.id, error: { code: -32601, message: "Unavailable while listing models." } });
      } else if (frame.id === id) {
        if (frame.error) throw new Error(frame.error.message ?? "Codex could not list its models.");
        return frame.result;
      }
    }
  };
  try {
    await request("initialize", { clientInfo: { name: "opendual", title: null, version: "0.0.1" }, capabilities: null });
    send({ method: "initialized" });
    const models: ModelOption[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const result = await request("model/list", { includeHidden: false, cursor }) as {
        data?: Array<{ model?: unknown; displayName?: unknown; hidden?: unknown; isDefault?: unknown }>; nextCursor?: string | null;
      } | undefined;
      for (const model of result?.data ?? []) {
        if (typeof model.model !== "string" || model.hidden === true) continue;
        models.push({ id: model.model, name: typeof model.displayName === "string" ? model.displayName : model.model, isDefault: model.isDefault === true });
      }
      cursor = result?.nextCursor ?? null;
      if (!cursor) break;
    }
    return models;
  } finally {
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
}

/** Subscribe to app-server's reply deltas while keeping its own Codex sign-in and sandbox. */
export async function runCodex(options: CodexRunOptions): Promise<RunResult> {
  const { settings } = options;
  const writable = settings.codexSandbox === "workspace-write";
  if (writable && !options.workspace) {
    return { outcome: "provider_error", added: [], text: "", steps: 0, outputTokens: 0,
      error: "Choose a workspace before enabling Codex file edits." };
  }
  const cwd = options.workspace ?? tmpdir();
  const deadline = AbortSignal.timeout(options.deadlineMs);
  const signal = AbortSignal.any([deadline, options.signal]);
  const child = spawn(options.command.file, [...options.command.args, "app-server", "--listen", "stdio://"], {
    env: codexEnvironment(options.env ?? process.env), windowsHide: true, signal,
  });
  let processError: Error | undefined;
  child.on("error", (error) => { processError = error; });
  child.stdin.on("error", () => {});
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4_000); });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const reader = lines[Symbol.asyncIterator]();
  const releaseOutput = () => {
    lines.close();
    child.stdout.destroy();
    child.stderr.destroy();
  };
  signal.addEventListener("abort", releaseOutput, { once: true });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  let requestId = 0;
  let threadId: string | undefined;
  let turnId: string | undefined;
  let terminal: CodexNotice["turn"];
  let inputTokens = 0;
  let outputTokens = 0;
  const messages = new Map<string, string>();
  const tools = new Map<string, number>();

  const emit = (event: Parameters<EventSink>[0] extends infer E ? (E extends unknown ? Omit<E, "runId" | "at"> : never) : never) => {
    options.onEvent({ ...event, runId: options.runId, at: Date.now() } as Parameters<EventSink>[0]);
  };
  const write = (frame: object) => {
    signal.throwIfAborted();
    if (processError) throw processError;
    child.stdin.write(`${JSON.stringify(frame)}\n`);
  };

  function append(id: string, delta: string): void {
    if (!delta) return;
    if (!messages.has(id) && messages.size) options.onText("\n\n");
    messages.set(id, (messages.get(id) ?? "") + delta);
    options.onText(delta);
  }

  function notice(method: string, data: CodexNotice | undefined): void {
    if (!data || !threadId || data.threadId !== threadId) return;
    const updateId = data.turnId ?? data.turn?.id;
    if (turnId && updateId && updateId !== turnId) return;
    turnId ??= updateId;
    if (method === "item/agentMessage/delta" && data.itemId && typeof data.delta === "string") {
      append(data.itemId, data.delta);
    } else if (method === "thread/tokenUsage/updated" && data.tokenUsage?.last) {
      ({ inputTokens, outputTokens } = data.tokenUsage.last);
    } else if (method === "turn/completed") {
      terminal = data.turn;
    } else if ((method === "item/started" || method === "item/completed") && data.item) {
      const item = data.item;
      if (item.type === "agentMessage" && method === "item/completed" && typeof item.text === "string") {
        const sent = messages.get(item.id) ?? "";
        if (item.text.startsWith(sent)) append(item.id, item.text.slice(sent.length));
        messages.set(item.id, item.text);
        return;
      }
      const tool = toolName(item);
      if (!tool) return;
      if (!tools.has(item.id)) {
        tools.set(item.id, Date.now());
        emit({ type: "tool.call", step: 1, tool, callId: item.id, input: toolInput(item) });
      }
      if (method === "item/completed") {
        const isError = ["failed", "declined"].includes(item.status ?? "") || (item.exitCode != null && item.exitCode !== 0);
        emit({ type: "tool.result", tool, callId: item.id, isError, truncated: false, ms: Date.now() - tools.get(item.id)! });
      }
    }
  }

  async function read(): Promise<RpcFrame> {
    for (;;) {
      signal.throwIfAborted();
      const next = await reader.next();
      signal.throwIfAborted();
      if (next.done) throw processError ?? new Error(stderr.trim().split(/\r?\n/).at(-1) || "Codex disconnected.");
      const frame: unknown = JSON.parse(next.value);
      if (frame && typeof frame === "object") return frame as RpcFrame;
    }
  }

  function dispatch(frame: RpcFrame): void {
    if (!frame.method) return;
    if (frame.id !== undefined) {
      write({ id: frame.id, error: { code: -32601, message: "This request is unavailable in the desktop host." } });
    } else {
      notice(frame.method, frame.params);
    }
  }

  async function request(method: string, params: object): Promise<RpcFrame["result"]> {
    const id = ++requestId;
    write({ id, method, params });
    for (;;) {
      const frame = await read();
      if (!frame.method && frame.id === id) {
        if (frame.error) throw new Error(frame.error.message ?? "Codex rejected the request.");
        return frame.result;
      }
      dispatch(frame);
    }
  }

  emit({ type: "run.started", provider: `codex:${settings.model || "default"}` });
  let problem: string | undefined;
  try {
    await request("initialize", { clientInfo: { name: "opendual", title: null, version: "0.0.1" }, capabilities: null });
    write({ method: "initialized" });
    const threadParams = {
      cwd, approvalPolicy: "never", sandbox: settings.codexSandbox,
      ...(settings.model && settings.model !== "default" ? { model: settings.model } : {}),
      config: writable ? { sandbox_workspace_write: {
        network_access: false, exclude_tmpdir_env_var: true, exclude_slash_tmp: true, writable_roots: [],
      } } : undefined,
    };
    let thread: Awaited<ReturnType<typeof request>>;
    if (options.threadId) {
      try {
        thread = await request("thread/resume", { ...threadParams, threadId: options.threadId });
      } catch (error) {
        if (!(error instanceof Error) || !/not found|unknown thread|no rollout|failed to (?:load|resume) thread/i.test(error.message)) throw error;
        options.saveThreadId(undefined);
      }
    }
    const resumed = Boolean(thread?.thread?.id);
    thread ??= await request("thread/start", threadParams);
    threadId = thread?.thread?.id;
    if (!threadId) throw new Error("Codex did not return a thread.");
    options.saveThreadId(threadId);
    const started = await request("turn/start", {
      threadId, cwd, effort: settings.effort, approvalPolicy: "never",
      sandboxPolicy: writable
        ? { type: "workspaceWrite", writableRoots: [cwd], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true }
        : { type: "readOnly", networkAccess: false },
      input: [{ type: "text", text: prompt(options, !resumed), text_elements: [] }],
    });
    turnId ??= started?.turn?.id;
    while (!terminal) dispatch(await read());
    if (terminal.status !== "completed") problem = terminal.error?.message ?? "Codex did not complete the turn.";
  } catch (error) {
    problem = error instanceof Error ? error.message : "Codex disconnected.";
  } finally {
    child.stdin.end();
    // Give Codex a short chance to flush its saved thread after a completed turn.
    if (terminal && !signal.aborted) await Promise.race([exited, delay(250, undefined, { ref: false })]);
    signal.removeEventListener("abort", releaseOutput);
    releaseOutput();
    child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }

  const reply = [...messages.values()].join("\n\n").trim();
  if (reply) options.onMessage({ role: "assistant", content: [{ type: "text", text: reply, citations: null }] });
  const steps = terminal?.status === "completed" ? 1 : 0;
  if (steps) emit({ type: "model.response", step: steps, stopReason: "end_turn", outputTokens, inputTokens });
  const outcome = options.signal.aborted ? "stopped" : deadline.aborted ? "deadline" : problem ? "provider_error" : "done";
  const error = outcome === "provider_error" && problem ? (options.redactError?.(problem) ?? problem).slice(0, 1_000) : undefined;
  emit({ type: "run.finished", outcome, steps, outputTokens, ...(error ? { error } : {}) });
  return { outcome, added: [], text: reply, steps, outputTokens, ...(error ? { error } : {}) };
}
