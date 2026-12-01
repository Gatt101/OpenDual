import type { Approval, Conversation, Run, StreamEvent } from "@opendual/protocol";
import type { ConversationState } from "../shared/bridge.ts";

export interface Thread extends ConversationState {
  id: string | null;
  cursor: number;
  events: StreamEvent[];
  drafts: Record<string, string>;
}

export function emptyThread(id: string | null): Thread {
  return { id, messages: [], runs: [], approvals: [], cursor: 0, events: [], drafts: {} };
}

export function mergeConversations(existing: Conversation[], incoming: Conversation[]): Conversation[] {
  const byId = new Map([...existing, ...incoming].map((item) => [item.id, item]));
  return [...byId.values()].sort((left, right) => right.createdAt - left.createdAt);
}

const rank = { queued: 0, running: 1, finished: 2 } as const;

export function recordRun(thread: Thread, run: Run): Thread {
  if (run.conversationId !== thread.id) return thread;
  const last = thread.runs.find((item) => item.id === run.id);
  if (last && rank[last.status] > rank[run.status]) return thread;
  return { ...thread, runs: last ? thread.runs.map((item) => item.id === run.id ? run : item) : [...thread.runs, run] };
}

export function recordApproval(thread: Thread, approval: Approval): Thread {
  if (approval.conversationId !== thread.id) return thread;
  const last = thread.approvals.find((item) => item.id === approval.id);
  if (last && last.status !== "pending" && approval.status === "pending") return thread;
  const approvals = last
    ? thread.approvals.map((item) => item.id === approval.id ? approval : item)
    : [...thread.approvals, approval];
  return { ...thread, approvals };
}

export function mergeThread(thread: Thread, id: string, snapshot: ConversationState): Thread {
  if (thread.id !== id) return thread;
  let withMessages = thread;
  if (snapshot.messages.length >= thread.messages.length) {
    // A running run's saved messages are partial; its live draft stays until the run finishes.
    const finished = new Set(snapshot.runs.filter(({ status }) => status === "finished").map(({ id }) => id));
    const answered = new Set(snapshot.messages.filter((message) => message.role === "assistant" && finished.has(message.runId)).map(({ runId }) => runId));
    const drafts = Object.fromEntries(Object.entries(thread.drafts).filter(([runId]) => !answered.has(runId)));
    withMessages = { ...thread, messages: snapshot.messages, drafts };
  }
  return snapshot.approvals.reduce(recordApproval, snapshot.runs.reduce(recordRun, withMessages));
}

export function receiveEvent(thread: Thread, event: StreamEvent): Thread {
  if (thread.id !== event.conversationId || event.seq <= thread.cursor) return thread;
  const { data } = event;
  const next: Thread = { ...thread, cursor: event.seq };
  if (data.type === "text.delta") {
    const done = thread.runs.some((run) => run.id === event.runId && run.status === "finished");
    if (done && thread.messages.some((message) => message.runId === event.runId && message.role === "assistant")) return next;
    return { ...next, drafts: { ...next.drafts, [event.runId]: (next.drafts[event.runId] ?? "") + data.delta } };
  }
  next.events = [...thread.events, event];
  if (data.type === "run.updated") return recordRun(next, data.run);
  if (data.type === "approval.updated") return recordApproval(next, data.approval);
  return next;
}
