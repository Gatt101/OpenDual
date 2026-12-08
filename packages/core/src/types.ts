// Core types of the OpenDual harness. The package is portable across runtimes.
import type Anthropic from "@anthropic-ai/sdk";
import type { RunEvent } from "@opendual/protocol";
export type { ActionClass, Decision, Outcome, RunEvent } from "@opendual/protocol";

// The model message shape is the Anthropic beta Messages shape. Other providers translate to and from it.
export type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type Message = Anthropic.Beta.Messages.BetaMessage;
export type CompactionBlock = Anthropic.Beta.Messages.BetaCompactionBlockParam;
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
  /** The HTTP status the server answered with, when it answered. */
  readonly status: number | undefined;
  constructor(message: string, transient: boolean, status?: number) {
    super(message);
    this.name = "ProviderError";
    this.transient = transient;
    this.status = status;
  }
}

/** One model call. Throws on failure; the provider breaker counts the transient failures. */
export interface Provider {
  readonly id: string;
  turn(request: TurnRequest): Promise<Message>;
  /** Summarizes completed turns using the provider's native format, when available. */
  compact?(request: Omit<TurnRequest, "maxTokens" | "onText">): Promise<{ block: CompactionBlock; outputTokens: number } | undefined>;
}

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

export type EventSink = (event: RunEvent) => void;
