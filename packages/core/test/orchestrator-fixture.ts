// In-memory adapters for orchestrator tests: the run queue and log a host would back with its database.
import type { Approval, Run, Settings, StreamEvent } from "@opendual/protocol";
import { vi } from "vitest";
import type { RunResult } from "../src/loop.ts";
import { Orchestrator, type Memory, type RunStore, type Runner, type Runners } from "../src/orchestrator.ts";
import { DEFAULT_POLICY } from "../src/policy.ts";
import type { StoredMessage } from "../src/store.ts";

export const settings: Settings = { provider: "anthropic", model: "test", effort: "high", codexSandbox: "read-only", policy: DEFAULT_POLICY };
export const typed = { type: "message", presence: "desktop" } as const;
export const spoken = { type: "speech", presence: "desktop" } as const;
export const done = (outcome: RunResult["outcome"] = "done"): RunResult => ({ outcome, added: [], text: "", steps: 0, outputTokens: 0 });
const unexpected: Runner = () => { throw new Error("This runner should not run."); };

function memoryStore() {
  const runs = new Map<string, Run>();
  const messages: StoredMessage[] = [];
  const approvals = new Map<string, Approval>();
  const events: StreamEvent[] = [];
  const store: RunStore = {
    transaction: (write) => write(),
    getRun: (id) => runs.get(id),
    nextQueuedRun: (conversationId, lane) => [...runs.values()].find((run) => run.conversationId === conversationId && run.lane === lane && run.status === "queued"),
    unfinishedRuns: () => [...runs.values()].filter((run) => run.status !== "finished"),
    saveRun: (run) => { runs.set(run.id, run); },
    appendMessage: (runId, createdAt, message) => { messages.push({ id: messages.length + 1, runId, createdAt, message }); },
    listMessages: (conversationId) => messages.filter((stored) => runs.get(stored.runId)?.conversationId === conversationId),
    pendingApprovals: (runId) => [...approvals.values()].filter((approval) => approval.runId === runId && approval.status === "pending"),
    saveApproval: (approval) => { approvals.set(approval.id, approval); },
    appendEvent: (event) => {
      const saved = { ...event, seq: events.length + 1 };
      events.push(saved);
      return saved;
    },
  };
  return { store, runs, messages, approvals };
}

/** An orchestrator on in-memory adapters, a fake clock and counting ids. Runners not given throw if chosen. */
export function setup(runners: Partial<Runners>, options: { settings?: Settings | (() => Settings); system?: () => string } = {}) {
  const adapters = memoryStore();
  const { store, runs } = adapters;
  const published: StreamEvent[] = [];
  const clock = { time: 1_000, now: () => clock.time };
  let ids = 0;
  const transcript = (runId: string) => {
    const conversationId = runs.get(runId)!.conversationId;
    const messages = store.listMessages(conversationId);
    const history = [];
    for (const run of runs.values()) {
      if (run.conversationId !== conversationId) continue;
      const own = messages.filter((stored) => stored.runId === run.id).map(({ message }) => message);
      if (run.id === runId) return [...history, ...own];
      if (run.status === "finished" && own.some((message) => message.role === "assistant")) history.push(...own);
    }
    return history;
  };
  const preps = new Map<string, string>();
  const memory: Memory = {
    system: options.system ?? (() => "System prompt"), history: async (runId) => transcript(runId), transcript,
    prepareMeeting: async (conversationId, meeting) => {
      preps.set(conversationId, `Notes for ${meeting.title}`);
      return `Prepared for ${meeting.title}.`;
    },
    meetingPrep: (conversationId) => preps.get(conversationId),
  };
  const orchestrator = new Orchestrator({
    store, clock, newId: () => `id${++ids}`, memory, settings: () => typeof options.settings === "function" ? options.settings() : options.settings ?? settings,
    runners: { agent: unexpected, engine: unexpected, scheduled: unexpected, realtime: unexpected, ...runners },
    publish: (event) => published.push(event),
  });
  const finished = (id: string) => vi.waitFor(() => {
    const run = runs.get(id);
    if (run?.status !== "finished") throw new Error("Still running.");
    return run;
  });
  return { ...adapters, orchestrator, published, clock, memory, preps, finished };
}

/** A runner that holds each run until the test releases it, or until the run is stopped. */
export function heldRunner() {
  const started: string[] = [];
  const release = new Map<string, () => void>();
  const runner: Runner = ({ run, signal }) => {
    started.push(run.id);
    return new Promise((resolve) => {
      release.set(run.id, () => resolve(done()));
      signal.addEventListener("abort", () => resolve(done("stopped")), { once: true });
    });
  };
  return { runner, started, release: (id: string) => release.get(id)!() };
}
