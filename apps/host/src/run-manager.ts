import { randomUUID } from "node:crypto";
import { ProviderBreaker } from "@opendual/core/guards";
import { runAgent, type RunResult } from "@opendual/core/loop";
import type { ApprovalRequest } from "@opendual/core/policy";
import type { Tool } from "@opendual/core/tools";
import type { MessageParam, Provider } from "@opendual/core/types";
import type { Approval, ApprovalDecision, Run, Settings, StreamEvent } from "@opendual/protocol";
import { DEFAULT_LIMITS } from "@opendual/core/types";
import { runCodex, type CodexCommand } from "./codex.ts";
import { compactedHistory } from "./memory.ts";
import { followUpTool } from "./scheduling.ts";
import type { SqliteStore } from "./sqlite-store.ts";

/** What the model and the owner read for a request the host could not finish. */
export const INTERRUPTED_NOTE =
  "This request was interrupted because OpenDual stopped before finishing it. I will not continue it unless you ask again.";

interface ActiveRun {
  id: string;
  controller: AbortController;
  done: Promise<void>;
}

interface WaitingApproval {
  signal: AbortSignal;
  settle: (approved: boolean) => void;
}

interface RunManagerOptions {
  store: SqliteStore;
  settings: () => Settings;
  provider: (settings: Settings) => Provider;
  redactProviderError?: (message: string) => string;
  system: () => string;
  tools: readonly Tool[];
  publish: (event: StreamEvent) => void;
  /** The owner's Codex, found when first needed, and the workspace a writing Codex run is confined to. */
  codex?: { command: () => Promise<CodexCommand | undefined>; workspace: string | undefined; env?: NodeJS.ProcessEnv };
}

export class RunManager {
  private readonly options: RunManagerOptions;
  private readonly store: SqliteStore;
  private readonly active = new Map<string, ActiveRun>();
  private readonly waiting = new Map<string, WaitingApproval>();
  private readonly breakers = new WeakMap<Provider, ProviderBreaker>();
  private closing = false;
  private failed = false;

  constructor(options: RunManagerOptions) {
    this.options = options;
    this.store = options.store;
  }

  start(): void {
    const unfinished = this.store.unfinishedRuns();
    for (const run of unfinished) {
      if (run.status !== "running") continue;
      this.finish(run, "interrupted");
    }
    for (const conversationId of new Set(unfinished.map((run) => run.conversationId))) this.kick(conversationId);
  }

  async close(): Promise<void> {
    this.closing = true;
    const active = [...this.active.values()];
    for (const run of active) run.controller.abort();
    await Promise.all(active.map((run) => run.done));
  }

  enqueue(conversationId: string, text: string, onQueued?: (run: Run) => void): Run | undefined {
    if (this.closing || this.failed) return undefined;
    const run: Run = {
      id: randomUUID(), conversationId, status: "queued", createdAt: Date.now(),
      startedAt: null, finishedAt: null, outcome: null, error: null,
    };
    const event = this.store.transaction(() => {
      this.store.saveRun(run);
      this.store.appendMessage(run.id, run.createdAt, { role: "user", content: text });
      onQueued?.(run);
      return this.append(run, { type: "run.updated", run });
    });
    this.options.publish(event);
    this.kick(conversationId);
    return run;
  }

  stop(run: Run): void {
    if (run.status === "queued") this.finish(run, "stopped");
    const active = this.active.get(run.conversationId);
    if (active?.id === run.id) active.controller.abort();
  }

  answer(approval: Approval, decision: ApprovalDecision): Approval | undefined {
    const waiter = this.waiting.get(approval.id);
    if (approval.status !== "pending" || !waiter || waiter.signal.aborted || Date.now() >= approval.expiresAt) return;
    const updated = this.updateApproval(approval, decision === "approve" ? "approved" : "rejected");
    waiter.settle(updated.status === "approved");
    return updated;
  }

  private kick(conversationId: string): void {
    if (this.closing || this.failed || this.active.has(conversationId)) return;
    const queued = this.store.nextQueuedRun(conversationId);
    if (!queued) return;
    const controller = new AbortController();
    const done = Promise.resolve().then(() => this.execute(queued, controller)).finally(() => {
      this.active.delete(conversationId);
    }).then(() => this.kick(conversationId)).catch(() => {
      this.failed = true;
      console.error("OpenDual host could not persist a run. Restart the host after checking local storage.");
    });
    this.active.set(conversationId, { id: queued.id, controller, done });
  }

  private async execute(queued: Run, controller: AbortController): Promise<void> {
    // A queued run can be stopped before its scheduled task starts.
    if (this.store.getRun(queued.id)?.status !== "queued") return;
    if (controller.signal.aborted) {
      this.finish(queued, "stopped");
      return;
    }
    const run: Run = { ...queued, status: "running", startedAt: Date.now() };
    const started = this.store.transaction(() => {
      this.store.saveRun(run);
      return this.append(run, { type: "run.updated", run });
    });
    this.options.publish(started);

    let writeFailed = false;
    const journal = (data: StreamEvent["data"], at = Date.now()) => {
      if (writeFailed) return;
      try {
        this.options.publish(this.append(run, data, at));
      } catch {
        writeFailed = true;
        controller.abort();
      }
    };
    let system: string;
    try {
      system = this.options.system();
    } catch (error) {
      // A broken owner.md stops runs (it may hold instructions the owner relies on), with a message that says why.
      this.finish(run, "host_error", error instanceof Error ? error.message : "The system prompt could not be built.");
      return;
    }
    // Saved as produced, so a crash keeps every completed step (see recoveryMessages).
    const onMessage = (message: MessageParam) => {
      if (writeFailed) return;
      try {
        this.store.appendMessage(run.id, Date.now(), message);
      } catch {
        writeFailed = true;
        controller.abort();
      }
    };
    let result: RunResult;
    try {
      const settings = this.options.settings();
      const kind = this.store.schedule.runKind(run.id);
      if (settings.provider === "codex") {
        result = kind === "reminder" || kind === "follow_up"
          ? this.withoutModel(run, kind, onMessage, journal)
          : await this.onCodex(run, settings, system, controller, onMessage, journal);
        if (writeFailed) this.finish(run, "host_error", "The host could not save the run log.");
        else this.finish(run, result.outcome, result.error);
        return;
      }
      const provider = this.options.provider(settings);
      const breaker = this.breakers.get(provider) ?? new ProviderBreaker();
      this.breakers.set(provider, breaker);
      result = await runAgent({
        runId: run.id,
        provider, breaker, policy: settings.policy, system,
        // Reminder text and follow-ups are model-written: reminders only deliver text, follow-ups only draft.
        tools: kind === "follow_up" ? [followUpTool] : kind === "reminder" ? [] : this.options.tools,
        history: (request) => compactedHistory(this.store, run.id, provider, request), signal: controller.signal,
        redactProviderError: this.options.redactProviderError,
        onMessage,
        onText: (delta) => journal({ type: "text.delta", delta }),
        onEvent: (event) => journal({ type: "harness.event", event }, event.at),
        approver: (request) => this.ask(run, request, settings.policy.approvalTimeoutMs, controller),
      });
    } catch {
      this.finish(run, "host_error", "The host could not complete this run.");
      return;
    }
    if (writeFailed) this.finish(run, "host_error", "The host could not save the run log.");
    else this.finish(run, result.outcome, result.error);
  }

  private async onCodex(run: Run, settings: Settings, system: string, controller: AbortController,
    onMessage: (message: MessageParam) => void, journal: (data: StreamEvent["data"], at?: number) => void): Promise<RunResult> {
    const command = await this.options.codex?.command();
    if (!command) {
      return { outcome: "provider_error", added: [], text: "", steps: 0, outputTokens: 0,
        error: "Codex was not found. Install the Codex app (or the codex CLI) and sign in with ChatGPT, or set OPENDUAL_CODEX_PATH." };
    }
    return runCodex({
      command, runId: run.id, settings, system, history: this.store.modelHistory(run.id),
      threadId: this.store.codexThread(run.conversationId),
      saveThreadId: (threadId) => this.store.saveCodexThread(run.conversationId, threadId),
      workspace: this.options.codex?.workspace, signal: controller.signal, deadlineMs: DEFAULT_LIMITS.deadlineMs,
      env: this.options.codex?.env, onMessage, redactError: this.options.redactProviderError,
      onText: (delta) => journal({ type: "text.delta", delta }),
      onEvent: (event) => journal({ type: "harness.event", event }, event.at),
    });
  }

  /**
   * Scheduled reminders and follow-ups with Codex selected. A reminder needs no model, and a follow-up draft needs
   * an approval Codex cannot ask for, so both are delivered as plain messages.
   */
  private withoutModel(run: Run, kind: "reminder" | "follow_up", onMessage: (message: MessageParam) => void,
    journal: (data: StreamEvent["data"], at?: number) => void): RunResult {
    const last = this.store.modelHistory(run.id).at(-1);
    const prompt = typeof last?.content === "string" ? last.content : "";
    let detail: unknown;
    try {
      detail = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
    } catch { /* an older prompt shape: fall back to generic text */ }
    const text = kind === "reminder"
      ? `Reminder: ${typeof detail === "string" ? detail : "a reminder you set is due."}`
      : `A follow-up is due: ${detail && typeof detail === "object" ? JSON.stringify(detail) : "a commitment you made."} `
        + "Codex runs cannot ask for your approval, so no draft was written. Choose an API-key provider in Settings for drafted follow-ups.";
    const at = Date.now();
    const event = (body: object) => journal({ type: "harness.event", event: { runId: run.id, at, ...body } as never }, at);
    event({ type: "run.started", provider: "opendual:scheduled" });
    journal({ type: "text.delta", delta: text });
    onMessage({ role: "assistant", content: [{ type: "text", text, citations: null }] });
    event({ type: "run.finished", outcome: "done", steps: 0, outputTokens: 0 });
    return { outcome: "done", added: [], text, steps: 0, outputTokens: 0 };
  }

  private ask(run: Run, request: ApprovalRequest, timeout: number, controller: AbortController): Promise<boolean> {
    if (request.signal.aborted) return Promise.resolve(false);
    const at = Date.now();
    const approval: Approval = {
      id: randomUUID(), runId: run.id, conversationId: run.conversationId,
      tool: request.tool, actionClass: request.actionClass, input: request.input,
      status: "pending", createdAt: at, expiresAt: at + timeout, resolvedAt: null,
    };
    return new Promise((resolve) => {
      const settle = (approved: boolean) => {
        request.signal.removeEventListener("abort", onAbort);
        this.waiting.delete(approval.id);
        resolve(approved);
      };
      const onAbort = () => {
        settle(false);
        try {
          this.updateApproval(approval, controller.signal.aborted ? "cancelled" : "expired");
        } catch {
          controller.abort();
        }
      };
      try {
        const event = this.store.transaction(() => {
          this.store.saveApproval(approval);
          return this.append(run, { type: "approval.updated", approval }, at);
        });
        this.waiting.set(approval.id, { signal: request.signal, settle });
        request.signal.addEventListener("abort", onAbort, { once: true });
        this.options.publish(event);
      } catch {
        settle(false);
        controller.abort();
      }
    });
  }

  private updateApproval(approval: Approval, status: Approval["status"]): Approval {
    const updated = { ...approval, status, resolvedAt: Date.now() };
    const event = this.store.transaction(() => {
      this.store.saveApproval(updated);
      return this.append({ id: approval.runId, conversationId: approval.conversationId }, { type: "approval.updated", approval: updated });
    });
    this.options.publish(event);
    return updated;
  }

  private finish(run: Run, outcome: NonNullable<Run["outcome"]>, error?: string): void {
    const at = Date.now();
    const finished: Run = { ...run, status: "finished", finishedAt: at, outcome, error: error ?? null };
    const events = this.store.transaction(() => {
      const changes: StreamEvent[] = [];
      for (const pending of this.store.pendingApprovals(run.id)) {
        const approval: Approval = { ...pending, status: "cancelled", resolvedAt: at };
        this.store.saveApproval(approval);
        changes.push(this.append(run, { type: "approval.updated", approval }, at));
      }
      if (outcome === "interrupted" || outcome === "host_error") {
        for (const message of this.recoveryMessages(run)) this.store.appendMessage(run.id, at, message);
      }
      this.store.saveRun(finished);
      changes.push(this.append(run, { type: "run.updated", run: finished }, at));
      return changes;
    });
    for (const event of events) this.options.publish(event);
  }

  /**
   * Closes a run the loop never finished, so later runs get a valid, honest history: every tool call it left open
   * gets an "interrupted" result, and a short note says the request stopped. Without the note the run has no
   * reply and the model would never see the request; without the results the next request would be rejected.
   */
  private recoveryMessages(run: Run): MessageParam[] {
    const own = this.store.listMessages(run.conversationId).filter((stored) => stored.runId === run.id);
    const last = own.at(-1)?.message;
    const repairs: MessageParam[] = [];
    if (last?.role === "assistant") {
      const calls = typeof last.content === "string" ? [] : last.content.filter((block) => block.type === "tool_use");
      if (!calls.length) return repairs; // It already ended with a reply.
      repairs.push({ role: "user", content: calls.map((call) => ({
        type: "tool_result" as const, tool_use_id: call.id, is_error: true,
        content: "Interrupted: OpenDual stopped before this tool reported a result. It may or may not have run.",
      })) });
    }
    repairs.push({ role: "assistant", content: INTERRUPTED_NOTE });
    return repairs;
  }

  private append(run: Pick<Run, "id" | "conversationId">, data: StreamEvent["data"], at = Date.now()): StreamEvent {
    return this.store.appendEvent({ runId: run.id, conversationId: run.conversationId, data, at });
  }
}
