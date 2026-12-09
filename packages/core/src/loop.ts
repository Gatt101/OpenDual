// The OpenDual agent loop: model turn → tool calls (validated, gated, time-boxed) → results → next turn,
// until the model ends its turn or a guard ends the run. History is append-only.
import { gate, DEFAULT_POLICY, type Approver, type Policy } from "./policy.ts";
import { ProviderBreaker, RunGuards, untilAborted, whenAborted } from "./guards.ts";
import { toolSpec, type Tool } from "./tools.ts";

const ACTION_CLASSES = new Set<unknown>(["read", "write", "external", "commitment"]);
import {
  DEFAULT_LIMITS, ProviderError,
  type EventSink, type Limits, type Message, type MessageParam, type Outcome, type Provider, type RunEvent,
  type ToolResultBlock, type ToolUseBlock, type TurnRequest,
} from "./types.ts";

export interface RunOptions {
  runId?: string;
  provider: Provider;
  system: string;
  /** The conversation through the latest user message, optionally prepared once within the run deadline. */
  history: readonly MessageParam[] | ((request: HistoryRequest) => Promise<readonly MessageParam[]>);
  tools?: readonly Tool[];
  policy?: Policy;
  approver?: Approver;
  limits?: Partial<Limits>;
  /** Share one breaker per provider across runs. */
  breaker?: ProviderBreaker;
  onEvent?: EventSink;
  /** Each message as the run adds it, so a host can save progress before the run ends. */
  onMessage?: (message: MessageParam) => void;
  onText?: (delta: string) => void;
  redactProviderError?: (message: string) => string;
  signal?: AbortSignal;
  now?: () => number;
}

/** What a history function gets: the run's prompt and tools, its signal, and `spend` to count model calls it makes. */
export interface HistoryRequest extends Pick<TurnRequest, "system" | "tools" | "signal"> {
  spend(outputTokens: number): void;
}

export interface RunResult {
  outcome: Outcome;
  /** Messages this run added, to append to the conversation. */
  added: MessageParam[];
  /** Text of the last assistant message this run added. */
  text: string;
  steps: number;
  outputTokens: number;
  /** Set when the outcome is provider_error. */
  error?: string;
}

// ponytail: Date+random ids, not crypto.randomUUID, which React Native lacks without a polyfill.
const newRunId = () => `run_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export async function runAgent(options: RunOptions): Promise<RunResult> {
  const now = options.now ?? Date.now;
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const policy = options.policy ?? DEFAULT_POLICY;
  const breaker = options.breaker ?? new ProviderBreaker();
  const caller = options.signal;
  const deadline = new AbortController();
  const signal = caller ? AbortSignal.any([caller, deadline.signal]) : deadline.signal;
  const tools = new Map((options.tools ?? []).map((tool) => [tool.name, tool]));
  const specs = [...tools.values()].map(toolSpec);
  const guards = new RunGuards(limits, now);
  const runId = options.runId ?? newRunId();
  const added: MessageParam[] = [];

  type Body = RunEvent extends infer E ? (E extends RunEvent ? Omit<E, "runId" | "at"> : never) : never;
  const emit = (event: Body) => {
    try {
      options.onEvent?.({ ...event, runId, at: now() } as RunEvent);
    } catch {
      // ponytail: a failing log sink must not kill the run; its events are lost. Report sink health if that matters.
    }
  };

  const append = (message: MessageParam) => {
    added.push(message);
    try {
      options.onMessage?.(message);
    } catch {
      // The host handles its own storage failures (it stops the run); the loop keeps its own copy either way.
    }
  };

  const finish = (outcome: Outcome, error?: string): RunResult => {
    emit({ type: "run.finished", outcome, steps: guards.steps, outputTokens: guards.outputTokens, ...(error ? { error } : {}) });
    return { outcome, added, text: lastText(added), steps: guards.steps, outputTokens: guards.outputTokens, ...(error ? { error } : {}) };
  };
  const trip = (tripped: { guard: Outcome; detail: string }) => {
    emit({ type: "guard.tripped", ...tripped });
    return finish(tripped.guard);
  };

  const interrupted = (): RunResult | undefined => {
    if (caller?.aborted) return finish("stopped");
    const expired = guards.deadline(deadline.signal.aborted);
    return expired && trip(expired);
  };
  const timer = setTimeout(() => deadline.abort(), Math.max(0, Math.min(limits.deadlineMs, 2_147_483_647)));
  try {
    return await runLoop();
  } finally {
    clearTimeout(timer);
  }

  async function runLoop(): Promise<RunResult> {
    emit({ type: "run.started", provider: options.provider.id });
    let history = typeof options.history === "function" ? undefined : options.history;
    while (true) {
      const ended = interrupted();
      if (ended) return ended;
      const tripped = guards.beforeTurn();
      if (tripped) return trip(tripped);
      if (!breaker.allows()) return finish("provider_unavailable");

      if (typeof options.history === "function" && !history) {
        // Tokens spent preparing history (compaction) count toward this run's budget.
        history = await options.history({ system: options.system, tools: specs, signal, spend: (tokens) => { guards.outputTokens += tokens; } });
        const cancelled = interrupted();
        if (cancelled) return cancelled;
        const exhausted = guards.beforeTurn();
        if (exhausted) return trip(exhausted);
      }

      let message: Message;
      let streamedText = false;
      try {
        message = await untilAborted(() => options.provider.turn({
          system: options.system,
          messages: [...(history ?? []), ...added],
          tools: specs,
          maxTokens: Math.min(limits.maxTokensPerTurn, limits.maxOutputTokens - guards.outputTokens),
          signal,
          onText: options.onText && ((delta) => {
            if (!delta || signal.aborted || guards.deadline()) return;
            streamedText = true;
            options.onText?.(delta);
          }),
        }), signal);
        breaker.success();
      } catch (error) {
        const aborted = interrupted();
        if (aborted) return aborted;
        if (!(error instanceof ProviderError && !error.transient)) breaker.failure();
        const detail = error instanceof Error ? error.message : String(error);
        return finish("provider_error", options.redactProviderError?.(detail) ?? detail);
      }

      const tooLate = interrupted();
      if (tooLate) return tooLate;
      guards.steps += 1;
      guards.outputTokens += message.usage.output_tokens;
      emit({
        type: "model.response", step: guards.steps, stopReason: message.stop_reason,
        outputTokens: message.usage.output_tokens, inputTokens: message.usage.input_tokens,
      });

      const calls = message.content.filter((block): block is ToolUseBlock => block.type === "tool_use");
      const stop = message.stop_reason;
      if (stop === "refusal") return finish("refused");
      const truncated = stop === "max_tokens" || stop === "model_context_window_exceeded";
      // A cut-off tool call cannot be answered. Keep complete blocks on all other turns.
      if (truncated && calls.length) return finish("truncated");
      append({ role: "assistant", content: message.content });
      if (!streamedText && options.onText) {
        const text = lastText(added);
        if (text) options.onText(text);
      }
      if (truncated) return finish("truncated");
      if (calls.length === 0) {
        if (stop === "pause_turn") continue;
        return interrupted() ?? finish("done");
      }

      const batch = await runTools(calls, guards.steps);
      append({ role: "user", content: batch.results });
      const cancelled = interrupted();
      if (cancelled) return cancelled;
      if (batch.tripped) return trip(batch.tripped);
    }
  }

  async function runTools(calls: ToolUseBlock[], step: number) {
    const results: ToolResultBlock[] = [];
    const pending: Array<Promise<void>> = [];
    let repeated: string | undefined;
    /** Per call: true/false for a tool that ran or failed to; undefined when the owner or a stop kept it from running. */
    const errors: Array<boolean | undefined> = [];
    const notRun = (call: ToolUseBlock, index: number, why: string, started: number) => {
      results[index] = { type: "tool_result", tool_use_id: call.id, content: `Not run: ${why}.`, is_error: true };
      emit({ type: "tool.result", callId: call.id, tool: call.name, isError: true, ms: now() - started, truncated: false });
    };

    const done = (call: ToolUseBlock, index: number, content: string, isError: boolean, started: number) => {
      const cut = content.length > limits.maxToolResultChars;
      const text = cut
        ? `${content.slice(0, limits.maxToolResultChars)}\n[truncated: ${content.length - limits.maxToolResultChars} more characters]`
        : content;
      results[index] = { type: "tool_result", tool_use_id: call.id, content: text, ...(isError ? { is_error: true } : {}) };
      errors[index] = isError;
      emit({ type: "tool.result", callId: call.id, tool: call.name, isError, ms: now() - started, truncated: cut });
    };

    // Gate one call at a time, so the owner sees one question at a time; run the allowed ones together.
    for (const [index, call] of calls.entries()) {
      const started = now();
      emit({ type: "tool.call", step, callId: call.id, tool: call.name, input: call.input });
      // After a stop, nothing else starts. Each call still gets a result, so the history stays valid.
      if (signal.aborted || guards.deadline()) {
        notRun(call, index, "the run was stopped", started);
        continue;
      }
      const tool = tools.get(call.name);
      if (!tool) {
        done(call, index, `Unknown tool "${call.name}".`, true, started);
        continue;
      }
      if (guards.repeated(call.name, call.input)) {
        repeated ??= call.name;
        done(call, index, `Not run: this exact call was already made ${limits.maxRepeatCalls} times.`, true, started);
        continue;
      }
      const parsed = tool.input.safeParse(call.input);
      if (!parsed.success) {
        done(call, index, `Invalid input: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ")}`, true, started);
        continue;
      }
      // A classifier that fails, answers something else or is cut off by a stop falls back to the tool's own class,
      // which for a tool that runs others is the cautious one.
      const classified = tool.classify
        ? await untilAborted(async () => tool.classify!(parsed.data, { signal, runId }), signal).catch(() => tool.actionClass)
        : tool.actionClass;
      const actionClass = ACTION_CLASSES.has(classified) ? classified : tool.actionClass;
      const gated = await gate(policy, options.approver, {
        tool: tool.name, actionClass, input: parsed.data, ...(tool.alwaysAsk ? { alwaysAsk: true } : {}),
      }, signal);
      emit({ type: "policy.decision", callId: call.id, tool: tool.name, actionClass, decision: gated.decision, result: gated.result });
      if (gated.result === "stopped" || signal.aborted || guards.deadline()) {
        notRun(call, index, "the run was stopped", started);
        continue;
      }
      if (gated.result !== "allowed" && gated.result !== "approved") {
        // The owner's answer, not a tool failure: it neither counts toward nor resets the error streak.
        notRun(call, index, `${gated.result} by the owner's policy. Do not retry it; continue without it or ask the owner`, started);
        continue;
      }
      pending.push(execute(tool, parsed.data).then(({ content, isError }) => done(call, index, content, isError, started)));
    }
    await Promise.all(pending);

    let tripped: { guard: Outcome; detail: string } | undefined;
    for (const isError of errors) if (isError !== undefined) tripped ??= guards.toolResult(isError);
    if (repeated) tripped = { guard: "loop_detected", detail: `"${repeated}" called with the same input more than ${limits.maxRepeatCalls} times` };
    return { results, tripped };
  }

  async function execute(tool: Tool, input: unknown): Promise<{ content: string; isError: boolean }> {
    const timeout = AbortSignal.timeout(limits.toolTimeoutMs);
    const toolSignal = AbortSignal.any([signal, timeout]);
    const aborted = whenAborted(toolSignal).then(() => { throw new Error("aborted"); });
    try {
      const content = await Promise.race([Promise.resolve().then(() => {
        toolSignal.throwIfAborted();
        if (guards.deadline()) throw new Error("The run deadline expired.");
        return tool.run(input, { signal: toolSignal, runId });
      }), aborted]);
      return { content, isError: false };
    } catch (error) {
      if (timeout.aborted && !signal.aborted) return { content: `Timed out after ${limits.toolTimeoutMs} ms.`, isError: true };
      return { content: `Error: ${error instanceof Error ? error.message : String(error)}`, isError: true };
    }
  }
}

function lastText(added: readonly MessageParam[]): string {
  for (let index = added.length - 1; index >= 0; index--) {
    const message = added[index]!;
    if (message.role !== "assistant" || typeof message.content === "string") continue;
    return message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
  }
  return "";
}
