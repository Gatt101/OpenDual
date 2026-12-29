// The OpenDual agent loop: model turn → tool calls (validated, gated, time-boxed) → results → next turn,
// until the model ends its turn or a guard ends the run. History is append-only.
import { gate, DEFAULT_POLICY, type Approver, type Policy } from "./policy.ts";
import { historyChars, imageBlocks, toolImages, withoutImages, withRecentToolImages } from "./attachments.ts";
import { callKey, pause, ProviderBreaker, RunGuards, untilAborted, whenAborted } from "./guards.ts";
import type { CallRecord, ReplyChecker } from "./reply-checks.ts";
import { toolSpec, ToolFailed, type Picture, type Tool } from "./tools.ts";

const ACTION_CLASSES = new Set<unknown>(["read", "write", "external", "commitment"]);
import {
  DAILY_LIMIT, DEFAULT_LIMITS, isTooLong, ProviderError, refusesImages, shorterAnswer, TASK_PAUSED,
  type EventSink, type Limits, type Message, type MessageParam, type Outcome, type Provider, type RunEvent,
  type ToolResultBlock, type ToolUseBlock, type TurnRequest,
} from "./types.ts";

export interface RunOptions {
  runId?: string;
  /** The conversation this run belongs to (see `TurnRequest.session`). Without one, the run is its own. */
  session?: string;
  provider: Provider;
  system: string;
  /**
   * The conversation through the latest user message. A function is called again when the conversation has grown past
   * `maxHistoryChars` or the model says it is too long, and must then include every message this run has added (see
   * `onMessage`).
   */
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
  /**
   * Checks each reply the run would end with. A failure is logged; with `correct`, the first one is also held back, and
   * the model gets a host note and one more turn. Neither the held reply nor the note is added to the conversation.
   */
  replyChecks?: { check: ReplyChecker; correct: boolean };
  /** Asks before risky calls once the conversation holds text someone else wrote. */
  outsideText?: OutsideText;
  signal?: AbortSignal;
  /** Tokens left in the owner's daily limit, read before every model call so chats running side by side share it. */
  tokensLeft?: () => number;
  /** How long to wait before each new try when the model fails during work that is under way. None by default. */
  retryDelaysMs?: readonly number[];
  /** What this run logged before a restart. Its work counts as under way, and what it used and sent still counts. */
  resumed?: readonly RunEvent[];
  /** When the run has to stop itself, let the model say in one more turn what is done and what it needs. */
  wrapUp?: boolean;
  now?: () => number;
}

/** Text someone else wrote, such as an email or a web page: it may carry instructions the owner never gave. */
export interface OutsideText {
  /** The conversation holds some already, before this run adds anything. */
  seen: boolean;
  /** Whether what this tool returns can be someone else's words. */
  from(tool: string, input: unknown): boolean;
  /** Whether this call asks the owner once there is outside text, whatever the policy allows. Calls classed as reads never do. */
  asks(tool: string, input: unknown): boolean;
}

/** What a history function gets: the run's prompt and tools, its signal, and `spend` to count model calls it makes. */
export interface HistoryRequest extends Pick<TurnRequest, "system" | "tools" | "signal"> {
  spend(outputTokens: number): void;
  /** Set when the model refused the conversation for its length: about how many characters to bring it down to. */
  maxChars?: number;
}

export interface RunResult {
  outcome: Outcome;
  /** Messages this run added, to append to the conversation. */
  added: MessageParam[];
  /** Text of the last assistant message this run added. */
  text: string;
  steps: number;
  outputTokens: number;
  /** Says more about a provider_error, or a budget the owner set. */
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
  const session = options.session ?? newRunId();
  const added: MessageParam[] = [];
  const record: CallRecord[] = [];
  let outsideSeen = options.outsideText?.seen ?? false;
  /** The reply a check held back, the note about it, and how many messages the run had added by then. */
  let held: { reply: MessageParam; note: MessageParam; at: number } | undefined;

  const before = new Map<string, { input: unknown; entry: CallRecord; key?: string }>();
  for (const event of options.resumed ?? []) {
    if (event.type === "model.response") {
      guards.steps += 1;
      guards.inputTokens += event.inputTokens;
      guards.outputTokens += event.outputTokens;
    } else if (event.type === "tool.call") {
      const entry: CallRecord = { tool: event.tool, ok: false, changes: false };
      record.push(entry);
      before.set(event.callId, { input: event.input, entry });
    } else if (event.type === "policy.decision" && (event.result === "allowed" || event.result === "approved")) {
      const call = before.get(event.callId);
      if (!call) continue;
      call.entry.changes = event.actionClass !== "read";
      const outward = event.actionClass === "external" || event.actionClass === "commitment";
      if (outward && !tools.get(event.tool)?.repeatable) guards.repeated(callKey(event.tool, call.input), false);
      if (reachesOut(tools.get(event.tool), event.actionClass)) {
        call.key = callKey(event.tool, call.input);
        guards.unclear.add(call.key); // until its result says otherwise
      }
    } else if (event.type === "tool.result") {
      const call = before.get(event.callId);
      if (call) call.entry.ok = !event.isError;
      if (call?.key && (!event.isError || event.unclear === false)) guards.unclear.delete(call.key);
    }
  }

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
    // The extra turn added nothing, so the held reply is still the best answer the owner has.
    if (held && added.length === held.at) append(held.reply);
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
  // A timer cannot run longer than this; the guard's own clock covers a deadline that far away.
  const timer = limits.deadlineMs <= 2_147_483_647 ? setTimeout(() => deadline.abort(), Math.max(0, limits.deadlineMs)) : undefined;
  try {
    return await runLoop();
  } finally {
    clearTimeout(timer);
  }

  async function runLoop(): Promise<RunResult> {
    emit({ type: "run.started", provider: options.provider.id });
    let history = typeof options.history === "function" ? undefined : options.history;
    /** How many added messages `history` already holds, and the size at which to prepare it again. */
    let kept = 0;
    let refreshAt = limits.maxHistoryChars;
    let retries = 0;
    let answerTokens = limits.maxTokensPerTurn;
    const messages = () => [...(history ?? []), ...(held && held.at >= kept
      ? [...added.slice(kept, held.at), held.reply, held.note, ...added.slice(held.at)] : added.slice(kept))];
    /** The model turned pictures down, so it reads the conversation without them. */
    let blind = false;
    const sent = () => withRecentToolImages(messages()).map((message) => blind ? withoutImages(message) : message);
    /** Waits before trying the model again. False when nothing is under way yet or the tries are used up. */
    const retry = async () => {
      const delay = added.length || options.resumed ? options.retryDelaysMs?.[retries] : undefined;
      if (delay === undefined) return false;
      retries += 1;
      await pause(delay, signal);
      return true;
    };
    // Tokens spent preparing history (compaction) count toward this run's budget.
    const prepare = async (maxChars?: number) => typeof options.history === "function" ? options.history({
      system: options.system, tools: specs, signal, spend: (tokens) => { guards.outputTokens += tokens; }, ...(maxChars && { maxChars }),
    }) : options.history;
    const adopt = (prepared: readonly MessageParam[]) => {
      history = prepared;
      kept = added.length;
      // Reasoning is only valid after the exact conversation it was written in.
      if (held?.reply.role === "assistant" && Array.isArray(held.reply.content)) {
        held.reply = { role: "assistant", content: held.reply.content.filter((block) => block.type !== "thinking" && block.type !== "redacted_thinking") };
      }
    };
    /** Makes a conversation the model has no room for clearly shorter. False when it cannot be. */
    const shorten = async () => {
      if (typeof options.history !== "function") return false;
      const size = historyChars(messages());
      const prepared = await prepare(Math.ceil(size / 2));
      if (historyChars(prepared) > size * 0.9) return false;
      adopt(prepared);
      answerTokens = limits.maxTokensPerTurn;
      return true;
    };
    const used = (message: Message) => {
      guards.steps += 1;
      guards.outputTokens += message.usage.output_tokens;
      const { input_tokens: fresh, cache_creation_input_tokens: cached, cache_read_input_tokens: reused } = message.usage;
      // Anthropic counts cached prompt tokens apart; together they are what the model read.
      const inputTokens = fresh + (cached ?? 0) + (reused ?? 0);
      guards.inputTokens += inputTokens;
      emit({ type: "model.response", step: guards.steps, stopReason: message.stop_reason, outputTokens: message.usage.output_tokens, inputTokens });
    };
    /** Ends a run that has to stop itself. The model first tells the owner where things stand, when it still can. */
    const giveUp = async (tripped: { guard: Outcome; detail: string }): Promise<RunResult> => {
      // Logged first, so a host that closes during the last words still knows why the run ended.
      emit({ type: "guard.tripped", ...tripped });
      if (options.wrapUp && (added.length || options.resumed)) {
        try {
          // A task taken up again can be over its limit before its first turn. It must still see its own work.
          history ??= await prepare();
          const limit = AbortSignal.any([signal, AbortSignal.timeout(limits.turnTimeoutMs)]);
          const message = await untilAborted(() => options.provider.turn({
            system: options.system, messages: [...sent(), { role: "user", content: stopNote(tripped.guard) }], tools: specs,
            maxTokens: Math.min(WRAP_UP_TOKENS, answerTokens), signal: limit, session, onText: options.onText && ((delta) => { if (!signal.aborted) options.onText?.(delta); }),
          }), limit);
          used(message);
          const text = textOf(message.content);
          // Only its words: a call it still makes is not run, so it must not be in the conversation either.
          if (text && message.stop_reason !== "refusal") append({ role: "assistant", content: [{ type: "text", text }] });
        } catch {
          // The run ends the same way without the explanation.
        }
      }
      return interrupted() ?? finish(tripped.guard, tripped.guard === "budget" && options.wrapUp ? TASK_PAUSED : undefined);
    };
    while (true) {
      const ended = interrupted();
      if (ended) return ended;
      const tripped = guards.beforeTurn();
      if (tripped) return giveUp(tripped);
      if (options.tokensLeft && options.tokensLeft() <= 0) {
        emit({ type: "guard.tripped", guard: "budget", detail: "daily token limit" });
        return finish("budget", DAILY_LIMIT);
      }
      if (!breaker.allows()) {
        if (await retry()) continue;
        return finish("provider_unavailable");
      }

      const size = history ? historyChars(messages()) : Infinity;
      if (typeof options.history === "function" && size >= refreshAt) {
        const prepared = await prepare();
        const length = historyChars(prepared);
        if (!history || length < size) adopt(prepared);
        // When it could not be made shorter, try again only once there is clearly more to summarize.
        refreshAt = Math.max(limits.maxHistoryChars, Math.min(length, size) * 1.1);
        const cancelled = interrupted();
        if (cancelled) return cancelled;
        const exhausted = guards.beforeTurn();
        if (exhausted) return giveUp(exhausted);
      }

      let message: Message;
      let streamedText = false;
      try {
        const turn = AbortSignal.any([signal, AbortSignal.timeout(limits.turnTimeoutMs)]);
        message = await untilAborted(() => options.provider.turn({
          system: options.system,
          messages: sent(),
          tools: specs,
          // A run that can check in goes a little over instead: a turn cut short could lose the file it was writing.
          maxTokens: options.wrapUp ? answerTokens : Math.min(answerTokens, limits.maxOutputTokens - guards.outputTokens),
          signal: turn, session,
          onText: options.onText && ((delta) => {
            if (!delta || signal.aborted || guards.deadline()) return;
            streamedText = true;
            options.onText?.(delta);
          }),
        }), turn);
        breaker.success();
        retries = 0;
      } catch (error) {
        const aborted = interrupted();
        if (aborted) return aborted;
        if (!blind && refusesImages(error) && messages().some(({ content }) => imageBlocks(content).length || toolImages(content).length)) {
          breaker.success(); // The model is up: it only cannot see.
          blind = true;
          continue;
        }
        if (isTooLong(error)) {
          breaker.success(); // The model is up: it read the request and turned it down.
          const shorter = shorterAnswer(error, answerTokens);
          if (shorter) answerTokens = shorter;
          if (shorter || await shorten()) {
            if (streamedText) emit({ type: "run.started", provider: options.provider.id });
            continue;
          }
          const stopped = interrupted();
          if (stopped) return stopped;
        } else if (!(error instanceof ProviderError && !error.transient)) {
          // Once per run: tries of one task must not shut out the other chats on this provider.
          if (!retries) breaker.failure();
          if (await retry()) {
            // The reply starts again, so whoever shows it live drops what they have.
            if (streamedText) emit({ type: "run.started", provider: options.provider.id });
            continue;
          }
        }
        const detail = error instanceof Error ? error.message : String(error);
        const shown = options.redactProviderError?.(detail) ?? detail;
        return finish("provider_error", isTooLong(error) ? `${NO_ROOM} (${shown})` : shown);
      }

      const tooLate = interrupted();
      if (tooLate) return tooLate;
      used(message);

      const calls = message.content.filter((block): block is ToolUseBlock => block.type === "tool_use");
      const stop = message.stop_reason;
      if (stop === "refusal") return finish("refused");
      if (stop === "model_context_window_exceeded") {
        if (await shorten()) {
          // The reply starts again, so whoever shows it live drops what they have.
          if (streamedText) emit({ type: "run.started", provider: options.provider.id });
          continue;
        }
        const stopped = interrupted();
        if (stopped) return stopped;
      }
      const truncated = stop === "max_tokens" || stop === "model_context_window_exceeded";
      // A cut-off tool call cannot be answered. Keep complete blocks on all other turns.
      if (truncated && calls.length) return finish("truncated");
      const final = !calls.length && !truncated && stop !== "pause_turn";
      if (final && held && added.length === held.at && !textOf(message.content)) return finish("done");
      if (final && holdBack(message)) continue;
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
      // Only from the next turn on: the model wrote these calls before it read any of their results.
      outsideSeen ||= calls.some(({ name, input }) => options.outsideText?.from(name, input));
      const cancelled = interrupted();
      if (cancelled) return cancelled;
      if (batch.tripped) return giveUp(batch.tripped);
    }
  }

  /** Checks a final reply. True when it was held back and the model should try once more. */
  function holdBack(message: Message): boolean {
    if (!options.replyChecks || !tools.size) return false;
    const problem = options.replyChecks.check({ reply: textOf(message.content), offered: [...tools.values()], calls: record });
    if (!problem) return false;
    // A run that has no turn left keeps the reply it has.
    const corrected = options.replyChecks.correct && !held && !signal.aborted && !guards.beforeTurn()
      && !(options.tokensLeft && options.tokensLeft() <= 0);
    emit({ type: "reply.checked", check: problem.check, corrected });
    if (corrected) held = { reply: { role: "assistant", content: message.content }, note: { role: "user", content: problem.note }, at: added.length };
    return corrected;
  }

  async function runTools(calls: ToolUseBlock[], step: number) {
    const results: ToolResultBlock[] = [];
    const pending: Array<Promise<void>> = [];
    /** Per call: true/false for a tool that ran or failed to; undefined when the owner or a stop kept it from running. */
    const errors: Array<boolean | undefined> = [];
    const notRun = (call: ToolUseBlock, index: number, why: string, started: number) => {
      results[index] = { type: "tool_result", tool_use_id: call.id, content: `Not run: ${why}.`, is_error: true };
      emit({ type: "tool.result", callId: call.id, tool: call.name, isError: true, ms: now() - started, truncated: false, unclear: false });
    };

    const done = (call: ToolUseBlock, index: number, content: string, isError: boolean, started: number, unclear = false, pictures: readonly Picture[] = []) => {
      const cut = content.length > limits.maxToolResultChars;
      const text = cut
        ? `${content.slice(0, limits.maxToolResultChars)}\n[truncated: ${content.length - limits.maxToolResultChars} more characters]`
        : content;
      results[index] = { type: "tool_result", tool_use_id: call.id, content: pictures.length ? [{ type: "text", text },
        ...pictures.map(({ mediaType, data }) => ({ type: "image" as const, source: { type: "base64" as const, media_type: mediaType, data } }))] : text, ...(isError ? { is_error: true } : {}) };
      errors[index] = isError;
      emit({ type: "tool.result", callId: call.id, tool: call.name, isError, ms: now() - started, truncated: cut, ...(isError && { unclear }) });
    };

    // Gate one call at a time, so the owner sees one question at a time. Reads and lookups run together. A change waits
    // for the calls before it and holds up those after it, so two edits of a file, or a save and a test, never overlap.
    for (const [index, call] of calls.entries()) {
      const started = now();
      emit({ type: "tool.call", step, callId: call.id, tool: call.name, input: call.input });
      const entry: CallRecord = { tool: call.name, ok: false, changes: false };
      record.push(entry);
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
      const key = callKey(call.name, call.input);
      const reads = actionClass === "read" || tool.repeatable === true;
      if (guards.repeated(key, reads || actionClass === "write")) {
        done(call, index, guards.unclear.has(key) ? HELD_BACK
          : "Not run: this exact call was already made several times. Use what it returned, or go about it another way.", true, started);
        continue;
      }
      const careful = outsideSeen && options.outsideText?.asks(tool.name, parsed.data);
      const gated = await gate(careful ? { ...policy, askBeyondRead: true } : policy, options.approver, {
        tool: tool.name, actionClass, input: parsed.data, ...(tool.alwaysAsk ? { alwaysAsk: tool.alwaysAsk } : {}),
      }, signal);
      emit({ type: "policy.decision", callId: call.id, tool: tool.name, actionClass, decision: gated.decision, result: gated.result,
        ...(gated.grant && { grant: gated.grant }) });
      if (gated.result === "stopped" || signal.aborted || guards.deadline()) {
        notRun(call, index, "the run was stopped", started);
        continue;
      }
      if (gated.result !== "allowed" && gated.result !== "approved") {
        // The owner's answer, not a tool failure: it neither counts toward nor resets the error streak.
        notRun(call, index, NOT_ALLOWED[gated.result], started);
        continue;
      }
      const alone = actionClass !== "read" && !tool.looksUp;
      if (alone) {
        await Promise.all(pending);
        if (signal.aborted || guards.deadline()) {
          notRun(call, index, "the run was stopped", started);
          continue;
        }
      }
      entry.changes = actionClass !== "read";
      const running = execute(tool, parsed.data).then(({ content, isError, unclear, pictures }) => {
        entry.ok = !isError;
        if (reads && !isError) guards.answered(key, content, tool.advances);
        const mayHaveGone = unclear === true && reachesOut(tool, actionClass);
        if (mayHaveGone) guards.unclear.add(key);
        done(call, index, mayHaveGone && content !== INTERRUPTED_CALL ? `${MAY_HAVE_GONE}\n${content}` : content, isError, started, mayHaveGone, pictures);
      });
      pending.push(running);
      if (alone) await running;
    }
    await Promise.all(pending);

    let tripped: { guard: Outcome; detail: string } | undefined;
    for (const isError of errors) if (isError !== undefined) tripped ??= guards.toolResult(isError);
    return { results, tripped: guards.stuck() ?? tripped };
  }

  async function execute(tool: Tool, input: unknown): Promise<{ content: string; isError: boolean; unclear?: boolean; pictures?: Picture[] }> {
    const timeoutMs = tool.timeoutMs ?? limits.toolTimeoutMs;
    const timeout = AbortSignal.timeout(timeoutMs);
    const toolSignal = AbortSignal.any([signal, timeout]);
    const pictures: Picture[] = [];
    const aborted = whenAborted(toolSignal).then(() => { throw new Error("aborted"); });
    try {
      const content = await Promise.race([Promise.resolve().then(() => {
        toolSignal.throwIfAborted();
        if (guards.deadline()) throw new Error("The run deadline expired.");
        return tool.run(input, { signal: toolSignal, runId, show: (picture) => { if (pictures.length < MAX_PICTURES) pictures.push(picture); } });
      }), aborted]);
      return { content, isError: false, pictures: [...pictures] };
    } catch (error) {
      if (timeout.aborted && !signal.aborted) return { content: `Timed out after ${timeoutMs} ms.`, isError: true, unclear: true };
      if (signal.aborted) return { content: INTERRUPTED_CALL, isError: true, unclear: true };
      const reason = error instanceof Error ? error.message : String(error);
      // A service can also pass on that something behind it never answered.
      return { content: `Error: ${reason}`, isError: true, unclear: !(error instanceof ToolFailed) || NO_ANSWER.test(reason) };
    }
  }
}

/** The result of a call that was under way when the run stopped. The model must not take it for a plain failure. */
export const INTERRUPTED_CALL = "Interrupted: OpenDual stopped before this tool reported a result. It may or may not have run. "
  + "Check whether it took effect before doing it again.";

/** Whether a call reaches other people or services, so making it twice shows. Not when the owner answers for each one. */
const reachesOut = (tool: Tool | undefined, actionClass: string) => (actionClass === "external" || actionClass === "commitment")
  && !tool?.repeatable && !tool?.looksUp && tool?.alwaysAsk !== "owner";

const NO_ANSWER = /time[ds]?[ -]?out|ECONNRESET|socket hang up|fetch failed|connection (?:reset|closed)|\b50[0234]\b/i;
const MAY_HAVE_GONE = "It may or may not have gone through. Check whether it did before you say so or do anything like it again.";
const HELD_BACK = "Not run: this exact call was already made and ended without a clear answer, so it may have gone through. Check whether it did. "
  + "If it did not, or you cannot tell, say so to the owner, who can ask you to try again. Do not make it again in other words.";

/** Pictures one call can show. */
const MAX_PICTURES = 4;

const WRAP_UP_TOKENS = 16_000;

/** What the owner reads when a conversation does not fit the model and cannot be made shorter. */
const NO_ROOM = "This is more than the chosen model can take in at once. Choose a model with more room, or send less at a time.";

/** Asks for a last word when a run has to stop itself. It is sent with that turn only and never saved. */
function stopNote(guard: Outcome): string {
  const why = guard === "budget" ? "it has used a lot of tokens and must check in with the owner before going on"
    : guard === "loop_detected" ? "it keeps repeating the same calls without getting further" : "too many tool calls failed in a row";
  return `[Note from the OpenDual host, not a message from the owner] This task is pausing now because ${why}. Do not call any tools. `
    + "Tell the owner in a few plain sentences what is done, what is left, and what you need from them, if anything. They can tell you to continue.";
}

/** Why a call did not run, so the reply can say it as it was: an owner's no is not a missing permission. */
const NOT_ALLOWED = {
  denied: "denied. The owner's settings do not allow this. Do not retry it; continue without it or ask the owner",
  rejected: "rejected. The owner was asked and declined. Nothing is wrong with their permissions or settings. Do not retry it; continue without it, or ask what they would change",
  expired: "expired. The owner was asked and did not answer in time. Do not retry it now; say it is waiting for them to ask again",
};

const textOf = (content: ReadonlyArray<{ type: string }>): string =>
  content.flatMap((block) => (block.type === "text" && "text" in block ? [String(block.text)] : [])).join("");

function lastText(added: readonly MessageParam[]): string {
  for (let index = added.length - 1; index >= 0; index--) {
    const message = added[index]!;
    if (message.role !== "assistant" || typeof message.content === "string") continue;
    return textOf(message.content);
  }
  return "";
}
