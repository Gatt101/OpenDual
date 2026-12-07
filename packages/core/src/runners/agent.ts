// The agent runner: OpenDual's own loop on the provider the owner chose, with one breaker per provider shared
// across runs, and tools narrowed for scheduled runs.
import type { Settings } from "@opendual/protocol";
import { ProviderBreaker } from "../guards.ts";
import { runAgent } from "../loop.ts";
import type { Memory, Runner } from "../orchestrator.ts";
import type { Tool } from "../tools.ts";
import type { Provider } from "../types.ts";

export interface AgentRunnerOptions {
  provider: (settings: Settings) => Provider;
  memory: Pick<Memory, "history">;
  tools: readonly Tool[];
  /** The only tools a follow-up run gets: it drafts a follow-up and does nothing else. */
  followUpTools: readonly Tool[];
  redactProviderError?: (message: string) => string;
}

export function agentRunner(options: AgentRunnerOptions): Runner {
  const breakers = new WeakMap<Provider, ProviderBreaker>();
  return (context) => {
    const provider = options.provider(context.settings);
    const breaker = breakers.get(provider) ?? new ProviderBreaker();
    breakers.set(provider, breaker);
    return runAgent({
      runId: context.run.id,
      provider, breaker, policy: context.settings.policy, system: context.system,
      // Reminder text and follow-ups are model-written: reminders only deliver text, follow-ups only draft.
      tools: context.kind === "follow_up" ? options.followUpTools : context.kind === "reminder" ? [] : options.tools,
      history: (request) => options.memory.history(context.run.id, provider, request), signal: context.signal,
      redactProviderError: options.redactProviderError,
      onMessage: context.onMessage, onText: context.onText, onEvent: context.onEvent, approver: context.approve,
    });
  };
}
