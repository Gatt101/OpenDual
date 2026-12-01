// Core types of the OpenDual harness. Portable: nothing in src/core imports a Node-only module.
import type Anthropic from "@anthropic-ai/sdk";

// The model message shape is the Anthropic beta Messages shape. Other providers translate to and from it.
export type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type Message = Anthropic.Beta.Messages.BetaMessage;
export type ToolSpec = Anthropic.Beta.Messages.BetaTool;
export type ToolUseBlock = Anthropic.Beta.Messages.BetaToolUseBlock;
export type ToolResultBlock = Anthropic.Beta.Messages.BetaToolResultBlockParam;

export interface TurnRequest {
  system: string;
  messages: readonly MessageParam[];
  tools: readonly ToolSpec[];
  maxTokens: number;
  signal: AbortSignal;
  /** Text as it streams, for live display. Optional: a provider may only deliver the final message. */
  onText?: (delta: string) => void;
}

/**
 * A provider failure that says whether retrying later can help. Throw it with `transient: false` for errors the
 * request itself causes (a 400, a refused key): the breaker does not count those, since they say nothing about
 * the provider being down. Any other thrown error counts as transient.
 */
export class ProviderError extends Error {
  readonly transient: boolean;
  constructor(message: string, transient: boolean) {
    super(message);
    this.name = "ProviderError";
    this.transient = transient;
  }
}

/** One model call. Throws on failure; the provider breaker counts the transient failures. */
export interface Provider {
  readonly id: string;
  turn(request: TurnRequest): Promise<Message>;
}

/** What a tool does, from the owner's point of view. The policy decides per class. */
export type ActionClass = "read" | "write" | "external" | "commitment";
export type Decision = "allow" | "ask" | "deny";

/** Why a run ended. Every run ends with exactly one. */
export type Outcome =
  | "done"                 // the model ended its turn
  | "stopped"              // the caller aborted
  | "refused"              // the model declined (stop_reason refusal)
  | "truncated"            // max_tokens cut a turn that still wanted a tool; the tool was not run
  | "max_steps"            // step guard
  | "budget"               // output-token guard
  | "deadline"             // wall-clock guard
  | "loop_detected"        // the same tool call with the same input, too many times
  | "tool_error_streak"    // too many tool errors in a row
  | "provider_error"       // the model call failed
  | "provider_unavailable"; // the provider breaker is open; no call was made

export interface Limits {
  maxSteps: number;
  maxOutputTokens: number;
  deadlineMs: number;
  maxRepeatCalls: number;
  maxToolErrorStreak: number;
  toolTimeoutMs: number;
  maxToolResultChars: number;
  maxTokensPerTurn: number;
}

export const DEFAULT_LIMITS: Limits = {
  maxSteps: 25,
  maxOutputTokens: 200_000,
  deadlineMs: 10 * 60_000,
  maxRepeatCalls: 3,
  maxToolErrorStreak: 3,
  toolTimeoutMs: 30_000,
  maxToolResultChars: 20_000,
  maxTokensPerTurn: 64_000,
};

/** The run log. Every event is appended; the same stream feeds the UI, log files and tests. */
export type RunEvent = { runId: string; at: number } & (
  | { type: "run.started"; provider: string }
  | { type: "model.response"; step: number; stopReason: string | null; outputTokens: number; inputTokens: number }
  | { type: "tool.call"; step: number; callId: string; tool: string; input: unknown }
  | { type: "policy.decision"; callId: string; tool: string; actionClass: ActionClass; decision: Decision; result: "allowed" | "denied" | "approved" | "rejected" | "expired" | "stopped" }
  | { type: "tool.result"; callId: string; tool: string; isError: boolean; ms: number; truncated: boolean }
  | { type: "guard.tripped"; guard: Outcome; detail: string }
  | { type: "run.finished"; outcome: Outcome; steps: number; outputTokens: number; error?: string }
);

export type EventSink = (event: RunEvent) => void;
