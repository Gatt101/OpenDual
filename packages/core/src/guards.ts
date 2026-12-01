import type { Limits, Outcome } from "./types.ts";

/** Settles when the signal aborts, including when it already has: an abort listener added late never fires. */
export function whenAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
}

/** Stops waiting on an operation even if the operation itself ignores cancellation. */
export async function untilAborted<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: () => void = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([cancelled, Promise.resolve().then(() => {
      signal.throwIfAborted();
      return operation();
    })]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** Stable key for "same tool, same input": object keys sorted, so key order never hides a repeat. */
export function callKey(tool: string, input: unknown): string {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(sorted)
      : value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, sorted(v)]))
        : value;
  return `${tool}:${JSON.stringify(sorted(input))}`;
}

/** Per-run counters. `check*` returns the tripped guard with a reason, or undefined. */
export class RunGuards {
  steps = 0;
  outputTokens = 0;
  private errorStreak = 0;
  private readonly calls = new Map<string, number>();
  private readonly deadlineAt: number;
  private readonly limits: Limits;
  private readonly now: () => number;

  constructor(limits: Limits, now: () => number) {
    this.limits = limits;
    this.now = now;
    this.deadlineAt = now() + limits.deadlineMs;
  }

  deadline(force = false): { guard: Outcome; detail: string } | undefined {
    if (force || this.now() >= this.deadlineAt) return { guard: "deadline", detail: `${this.limits.deadlineMs} ms` };
    return undefined;
  }

  /** Before each model call. */
  beforeTurn(): { guard: Outcome; detail: string } | undefined {
    if (this.steps >= this.limits.maxSteps) return { guard: "max_steps", detail: `${this.steps} steps` };
    if (this.outputTokens >= this.limits.maxOutputTokens) return { guard: "budget", detail: `${this.outputTokens} output tokens` };
    return this.deadline();
  }

  /** Counts a call; true when this exact call has now been made more times than allowed. */
  repeated(tool: string, input: unknown): boolean {
    const key = callKey(tool, input);
    const count = (this.calls.get(key) ?? 0) + 1;
    this.calls.set(key, count);
    return count > this.limits.maxRepeatCalls;
  }

  toolResult(isError: boolean): { guard: Outcome; detail: string } | undefined {
    this.errorStreak = isError ? this.errorStreak + 1 : 0;
    return this.errorStreak >= this.limits.maxToolErrorStreak
      ? { guard: "tool_error_streak", detail: `${this.errorStreak} tool errors in a row` }
      : undefined;
  }
}

/**
 * Shared across runs for one provider. Opens after `threshold` consecutive failed runs and fails fast while open,
 * so an outage does not spend every run's deadline on calls that cannot succeed. One trial call is let through after
 * the cooldown (half-open); its result closes or reopens the breaker.
 */
export class ProviderBreaker {
  private failures = 0;
  private openedAt: number | undefined;
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;

  constructor(threshold = 3, cooldownMs = 60_000, now: () => number = Date.now) {
    this.threshold = threshold;
    this.cooldownMs = cooldownMs;
    this.now = now;
  }

  allows(): boolean {
    if (this.openedAt === undefined) return true;
    if (this.now() - this.openedAt < this.cooldownMs) return false;
    // Half-open: this caller is the one trial. Re-arming the cooldown keeps concurrent runs out until it settles.
    this.openedAt = this.now();
    return true;
  }

  success(): void {
    this.failures = 0;
    this.openedAt = undefined;
  }

  failure(): void {
    this.failures += 1;
    if (this.failures >= this.threshold) this.openedAt = this.now();
  }
}
