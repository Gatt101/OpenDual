import type { Settings } from "@opendual/protocol";
import { z } from "zod";
import { ProviderBreaker } from "../guards.ts";
import { runAgent } from "../loop.ts";
import type { Memory, Runner } from "../orchestrator.ts";
import { defineTool } from "../tools.ts";
import type { Provider } from "../types.ts";

const HISTORY_MESSAGES = 20;
const MAX_STEPS = 3;
const MAX_OUTPUT_TOKENS = 1_024;
const MAX_TOKENS_PER_TURN = 512;
const DEADLINE_MS = 20_000;

interface RealtimeRunnerOptions {
  provider: (settings: Settings) => Provider;
  memory: Pick<Memory, "transcript">;
  redactProviderError?: (message: string) => string;
}

export function realtimeRunner(options: RealtimeRunnerOptions): Runner {
  const breakers = new WeakMap<Provider, ProviderBreaker>();
  return async (context) => {
    const { run, settings } = context;
    if (settings.provider === "codex") {
      // ponytail: Add a separate fast provider setting so Codex can stay the normal runner.
      return {
        outcome: "provider_unavailable", added: [], text: "", steps: 0, outputTokens: 0,
        error: "Real-time turns need an API model provider; Codex runs whole tasks.",
      };
    }

    const provider = options.provider({ ...settings, model: settings.fastModel ?? settings.model, effort: "low" });
    const breaker = breakers.get(provider) ?? new ProviderBreaker();
    breakers.set(provider, breaker);
    const tail = options.memory.transcript(run.id).slice(-HISTORY_MESSAGES);
    const start = tail.findIndex((message) => message.role === "user" && typeof message.content === "string");
    let handedOff = false;
    const handOff = defineTool({
      name: "hand_off", description: "Queue deeper work for a background run, once per real-time run. Include the context it needs.",
      // A live turn never waits for approval. The queued normal run is gated by its own policy.
      actionClass: "read", input: z.object({ task: z.string().trim().min(1).max(4_000) }),
      run: ({ task }) => {
        if (handedOff) throw new Error("Only one hand-off is allowed per real-time run.");
        handedOff = true;
        if (!context.handOff(task)) throw new Error("The host could not queue the background run.");
        return "Queued for background work.";
      },
    });
    return runAgent({
      runId: run.id, provider, breaker, policy: settings.policy,
      system: `${context.system}\n\nAnswer briefly. Use hand_off for work that needs a longer turn.`,
      history: start === -1 ? [] : tail.slice(start), tools: [handOff], signal: context.signal,
      limits: { maxSteps: MAX_STEPS, maxOutputTokens: MAX_OUTPUT_TOKENS, maxTokensPerTurn: MAX_TOKENS_PER_TURN, deadlineMs: DEADLINE_MS },
      redactProviderError: options.redactProviderError,
      onMessage: context.onMessage, onText: context.onText, onEvent: context.onEvent,
    });
  };
}
