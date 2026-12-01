import Anthropic from "@anthropic-ai/sdk";
import { ProviderError, type Message, type Provider } from "../types.ts";

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";

export interface AnthropicProviderOptions {
  client?: Anthropic;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
}

/**
 * Claude over the Messages API, streamed. Server-side refusal fallback is on ("default": the API reroutes a
 * declined turn by refusal category). Tool inputs stream eagerly; the loop validates every input with zod and
 * never runs a tool from a refused or max_tokens turn, which is what eager streaming requires of the client.
 */
export function anthropicProvider(options: AnthropicProviderOptions = {}): Provider {
  const client = options.client ?? new Anthropic();
  const model = options.model ?? DEFAULT_ANTHROPIC_MODEL;
  return {
    id: `anthropic:${model}`,
    async turn(request) {
      // The SDK already retries 429/5xx and failed connections. What it leaves is a stream that broke or ended with
      // tool input it could not parse: re-issue that turn, at most twice, and only while no text has been shown.
      for (let attempt = 0; ; attempt++) {
        let connected = false;
        let shown = false;
        try {
          const stream = client.beta.messages.stream(
            {
              model,
              max_tokens: request.maxTokens,
              system: request.system,
              messages: [...request.messages],
              tools: request.tools.map((tool) => ({ ...tool, eager_input_streaming: true })),
              output_config: { effort: options.effort ?? "high" },
              cache_control: { type: "ephemeral" },
              betas: ["server-side-fallback-2026-07-01"],
              fallbacks: "default",
            },
            { signal: request.signal },
          );
          stream.on("connect", () => { connected = true; });
          stream.on("text", (delta) => {
            shown = true;
            request.onText?.(delta);
          });
          return (await stream.finalMessage()) as Message;
        } catch (error) {
          if (error instanceof Anthropic.APIError || !connected || shown || request.signal.aborted || attempt >= 2) {
            throw classify(error, connected);
          }
        }
      }
    },
  };
}

/** Marks errors the request itself causes as not transient, so they do not open the provider breaker. */
function classify(error: unknown, connected: boolean): unknown {
  if (error instanceof Anthropic.APIError && error.status !== undefined) {
    const status = error.status;
    const transient = status >= 500 || status === 408 || status === 409 || status === 429;
    return transient ? error : new ProviderError(`${status}: ${error.message}`, false);
  }
  // Failing before any request was sent (no credentials, bad options) is configuration, not an outage.
  if (!connected && !(error instanceof Anthropic.APIConnectionError)) {
    return new ProviderError(error instanceof Error ? error.message : String(error), false);
  }
  return error;
}
