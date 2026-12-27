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

/** Waits, or returns early when the signal aborts. */
export async function pause(ms: number, signal: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); }), whenAborted(signal)]);
  clearTimeout(timer);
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

/** After this many other calls, repeating a read or a save is new work: files and pages change during a long task. */
const REPEAT_WINDOW = 20;
/** Even with new answers each time, one read may not repeat more than this many times the limit in a row. */
const POLLING_FACTOR = 4;

interface Repeats { count: number; total: number; at: number; forgets: boolean; result?: string; answers?: Set<string> }

/** Per-run counters. `check*` returns the tripped guard with a reason, or undefined. */
export class RunGuards {
  steps = 0;
  inputTokens = 0;
  outputTokens = 0;
  private errorStreak = 0;
  private made = 0;
  private refused = 0;
  private refusing = false;
  private progressed = false;
  private readonly calls = new Map<string, Repeats>();
  /** Calls that reach other people and ended without a clear answer. Each may have gone through, so none is made again in this run. */
  readonly unclear = new Set<string>();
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
    if (this.inputTokens >= this.limits.maxInputTokens) return { guard: "budget", detail: `${this.inputTokens} input tokens` };
    return this.deadline();
  }

  /**
   * Counts a call; true when this exact call repeats without progress and must not run again. `forgets` is for calls
   * that are harmless to repeat later. One that reaches other people is counted for the whole run.
   */
  repeated(key: string, forgets: boolean): boolean {
    this.made += 1;
    for (const [known, seen] of this.calls) if (seen.forgets && this.made - seen.at > REPEAT_WINDOW) this.calls.delete(known);
    const seen = this.calls.get(key) ?? { count: 0, total: 0, at: 0, forgets };
    this.calls.set(key, { ...seen, forgets, count: seen.count + 1, total: seen.total + 1, at: this.made });
    const over = this.unclear.has(key) || seen.count >= this.limits.maxRepeatCalls || seen.total >= this.limits.maxRepeatCalls * POLLING_FACTOR;
    if (over) {
      this.refused += 1;
      this.refusing = true;
    }
    return over;
  }

  /** A read that answers something new is progress, so its repeats start over. A call that `advances` is not polling either, unless it goes in circles. */
  answered(key: string, result: string, advances = false): void {
    const seen = this.calls.get(key);
    if (!seen) return;
    if (seen.result !== undefined && seen.result !== result) seen.count = 1;
    seen.result = result;
    if (!advances) return;
    seen.answers ??= new Set();
    if (seen.answers.size && !seen.answers.has(result)) seen.total = 1;
    seen.answers.add(result);
  }

  /** After each turn's calls: the model keeps making ones that were refused as repeats. A turn that got on without any starts over. */
  stuck(): { guard: Outcome; detail: string } | undefined {
    if (this.progressed && !this.refusing) this.refused = 0;
    this.progressed = this.refusing = false;
    return this.refused >= this.limits.maxRepeatCalls ? { guard: "loop_detected", detail: `${this.refused} repeated calls refused` } : undefined;
  }

  toolResult(isError: boolean): { guard: Outcome; detail: string } | undefined {
    this.errorStreak = isError ? this.errorStreak + 1 : 0;
    if (!isError) this.progressed = true;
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
