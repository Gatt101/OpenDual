// The agent runner: OpenDual's own loop on the provider the owner chose, with one breaker per provider shared
// across runs, and tools narrowed for scheduled runs.
import type { Settings } from "@opendual/protocol";
import { ProviderBreaker } from "../guards.ts";
import { runAgent, type OutsideText } from "../loop.ts";
import type { Memory, Runner } from "../orchestrator.ts";
import type { ReplyChecker } from "../reply-checks.ts";
import type { Tool } from "../tools.ts";
import type { Provider } from "../types.ts";

/** Waits out a model outage of about half an hour once a task is under way, such as a lost connection. */
const RETRY_DELAYS_MS = [5_000, 30_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000];

export interface AgentRunnerOptions {
  provider: (settings: Settings) => Provider;
  memory: Pick<Memory, "history">;
  tools: readonly Tool[];
  /** The only tools a follow-up run gets: it drafts a follow-up and does nothing else. */
  followUpTools: readonly Tool[];
  redactProviderError?: (message: string) => string;
  /** Checks on final replies. Reminders and follow-up drafts are skipped: they only deliver text. */
  replyChecks?: { check: ReplyChecker; correct: boolean };
  /** What the run's conversation holds that someone else wrote, and which calls then ask. */
  outsideText?: (conversationId: string) => OutsideText;
  /** Only tests change these. */
  retryDelaysMs?: readonly number[];
}

export function agentRunner(options: AgentRunnerOptions): Runner {
  const breakers = new WeakMap<Provider, ProviderBreaker>();
  return (context) => {
    const provider = options.provider(context.settings);
    const breaker = breakers.get(provider) ?? new ProviderBreaker();
    breakers.set(provider, breaker);
    return runAgent({
      runId: context.run.id, session: context.run.conversationId,
      provider, breaker, policy: context.settings.policy, system: context.system,
      // Reminder text and follow-ups are model-written: reminders only deliver text, follow-ups only draft.
      tools: context.kind === "follow_up" ? options.followUpTools : context.kind === "reminder" ? [] : context.scopedTools ?? options.tools,
      history: (request) => options.memory.history(context.run.id, provider, request),
      signal: context.signal,
      // A reminder is a few words the owner is waiting for, so it arrives even past the limit.
      tokensLeft: context.kind === "reminder" ? undefined : context.tokensLeft,
      retryDelaysMs: options.retryDelaysMs ?? RETRY_DELAYS_MS, resumed: context.earlier, wrapUp: true,
      redactProviderError: options.redactProviderError, outsideText: options.outsideText?.(context.run.conversationId),
      replyChecks: context.kind === "follow_up" || context.kind === "reminder" ? undefined : options.replyChecks,
      onMessage: context.onMessage, onText: context.onText, onEvent: context.onEvent, approver: context.approve,
    });
  };
}
