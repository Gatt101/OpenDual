// The Codex engine runner: whole runs handed to the owner's own Codex, which uses its own sign-in (a ChatGPT plan).
// OpenDual never sees that sign-in. Codex runs its own agent loop and tools under its own sandbox, so OpenDual's
// approval policy does not apply inside a Codex run; the owner is told so in Settings. This file speaks Codex's
// app-server protocol; the host starts the process and hands it over as an EngineProcess.
import type { RunResult } from "../loop.ts";
import type { Memory, Runner, RunnerContext } from "../orchestrator.ts";
import { DEFAULT_LIMITS, type EventSink, type MessageParam } from "../types.ts";

/** A running engine process, as the host gives it: JSON lines out, JSON lines in. */
export interface EngineProcess {
  /** Standard output, one line at a time. Ends when the process exits or the run's signal aborts. */
  readonly lines: AsyncIterator<string>;
  write(line: string): void;
  /** Why the process failed to start or died, if it did. */
  error(): Error | undefined;
  /** The end of standard error, for an error message. */
  stderr(): string;
  /** Ends input, waits up to `graceMs` for the process to exit on its own, then kills it. */
  close(graceMs: number): Promise<void>;
}

export interface CodexEngine {
  /** Starts Codex's app server, or resolves undefined when Codex is not installed. Aborting the signal kills it. */
  start(signal: AbortSignal): Promise<EngineProcess | undefined>;
  /** The tools.json workspace: the only place a workspace-write run may change files. */
  workspace: string | undefined;
  /** Where a read-only run works when there is no workspace. */
  scratch: string;
  /** Codex's own thread for each conversation. */
  threads: { get(conversationId: string): string | undefined; save(conversationId: string, threadId: string | undefined): void };
}

export interface CodexRunnerOptions {
  engine: CodexEngine;
  memory: Pick<Memory, "transcript">;
  /** Repeated on every resumed turn, since Codex keeps the first turn's instructions only. */
  replyStyle: string;
  deadlineMs?: number;
  redactError?: (message: string) => string;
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
function prompt(history: readonly MessageParam[], system: string, replyStyle: string, fresh: boolean): string {
  const latest = text(history.at(-1) ?? { role: "user", content: "" });
  if (!fresh) return `<reply_style>\n${replyStyle}\n</reply_style>\n\n${latest}`;
  // ponytail: the most recent 100,000 characters of earlier conversation; older turns are left out.
  const earlier = history.slice(0, -1).map((message) => `${message.role === "user" ? "Owner" : "Assistant"}: ${text(message)}`)
    .filter((line) => !line.endsWith(": ")).join("\n\n").slice(-100_000);
  return [
    `<assistant_instructions>\n${system}\n</assistant_instructions>`,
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

const failed = (error: string): RunResult => ({ outcome: "provider_error", added: [], text: "", steps: 0, outputTokens: 0, error });

export function codexRunner(options: CodexRunnerOptions): Runner {
  return (context) => runCodex(options, context);
}

/** Subscribe to app-server's reply deltas while keeping its own Codex sign-in and sandbox. */
async function runCodex(options: CodexRunnerOptions, context: RunnerContext): Promise<RunResult> {
  const { engine } = options;
  const { settings, run } = context;
  const writable = settings.codexSandbox === "workspace-write";
  if (writable && !engine.workspace) return failed("Choose a workspace before enabling Codex file edits.");
  const cwd = engine.workspace ?? engine.scratch;
  // Read before Codex starts, so a storage failure leaves no process behind and ends the run as a host error.
  const history = options.memory.transcript(run.id);
  const saved = engine.threads.get(run.conversationId);
  // The deadline starts once Codex has been found and started, as finding it can take seconds on Windows.
  const timeout = new AbortController();
  const signal = AbortSignal.any([timeout.signal, context.signal]);
  const child = await engine.start(signal);
  if (!child) {
    return failed("Codex was not found. Install the Codex app (or the codex CLI) and sign in with ChatGPT, or set OPENDUAL_CODEX_PATH.");
  }
  const timer = setTimeout(() => timeout.abort(), options.deadlineMs ?? DEFAULT_LIMITS.deadlineMs);
  let requestId = 0;
  let threadId: string | undefined;
  let turnId: string | undefined;
  let terminal: CodexNotice["turn"];
  let inputTokens = 0;
  let outputTokens = 0;
  const messages = new Map<string, string>();
  const tools = new Map<string, number>();

  const emit = (event: Parameters<EventSink>[0] extends infer E ? (E extends unknown ? Omit<E, "runId" | "at"> : never) : never) => {
    context.onEvent({ ...event, runId: run.id, at: Date.now() } as Parameters<EventSink>[0]);
  };
  const write = (frame: object) => {
    signal.throwIfAborted();
    const problem = child.error();
    if (problem) throw problem;
    child.write(`${JSON.stringify(frame)}\n`);
  };

  function append(id: string, delta: string): void {
    if (!delta) return;
    if (!messages.has(id) && messages.size) context.onText("\n\n");
    messages.set(id, (messages.get(id) ?? "") + delta);
    context.onText(delta);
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
      const next = await child!.lines.next();
      signal.throwIfAborted();
      if (next.done) throw child!.error() ?? new Error(child!.stderr().trim().split(/\r?\n/).at(-1) || "Codex disconnected.");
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
    if (saved) {
      try {
        thread = await request("thread/resume", { ...threadParams, threadId: saved });
      } catch (error) {
        if (!(error instanceof Error) || !/not found|unknown thread|no rollout|failed to (?:load|resume) thread/i.test(error.message)) throw error;
        engine.threads.save(run.conversationId, undefined);
      }
    }
    const resumed = Boolean(thread?.thread?.id);
    thread ??= await request("thread/start", threadParams);
    threadId = thread?.thread?.id;
    if (!threadId) throw new Error("Codex did not return a thread.");
    engine.threads.save(run.conversationId, threadId);
    const started = await request("turn/start", {
      threadId, cwd, effort: settings.effort, approvalPolicy: "never",
      sandboxPolicy: writable
        ? { type: "workspaceWrite", writableRoots: [cwd], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true }
        : { type: "readOnly", networkAccess: false },
      input: [{ type: "text", text: prompt(history, context.system, options.replyStyle, !resumed), text_elements: [] }],
    });
    turnId ??= started?.turn?.id;
    while (!terminal) dispatch(await read());
    if (terminal.status !== "completed") problem = terminal.error?.message ?? "Codex did not complete the turn.";
  } catch (error) {
    problem = error instanceof Error ? error.message : "Codex disconnected.";
  } finally {
    // Give Codex a short chance to flush its saved thread after a completed turn.
    await child.close(terminal && !signal.aborted ? 250 : 0);
    clearTimeout(timer);
  }

  const reply = [...messages.values()].join("\n\n").trim();
  if (reply) context.onMessage({ role: "assistant", content: [{ type: "text", text: reply, citations: null }] });
  const steps = terminal?.status === "completed" ? 1 : 0;
  if (steps) emit({ type: "model.response", step: steps, stopReason: "end_turn", outputTokens, inputTokens });
  const outcome = context.signal.aborted ? "stopped" : timeout.signal.aborted ? "deadline" : problem ? "provider_error" : "done";
  const error = outcome === "provider_error" && problem ? (options.redactError?.(problem) ?? problem).slice(0, 1_000) : undefined;
  emit({ type: "run.finished", outcome, steps, outputTokens, ...(error ? { error } : {}) });
  return { outcome, added: [], text: reply, steps, outputTokens, ...(error ? { error } : {}) };
}
