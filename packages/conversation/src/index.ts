// What a client knows about one conversation: a snapshot from the host, merged with the live event stream.
// Shared by the desktop and the phone app, so both show runs, approvals and streamed text the same way.
import { CONTINUE_TEXT, DAILY_LIMIT, DEFAULT_COUNTERPART_ID, type Approval, type Conversation, type Run, type RunOrigin, type StreamEvent, type TranscriptMessage } from "@opendual/protocol";
import type { ConversationState } from "@opendual/protocol/companion";
import { words } from "./text.ts";

export * from "./avatar.ts";
export * from "./counterpart.ts";
export * from "./dual-setup.ts";
export * from "./mascot.ts";
export * from "./schedule.ts";
export * from "./usage.ts";
export * from "./news.ts";
export * from "./steps.ts";
export * from "./text.ts";

export interface Thread extends ConversationState {
  id: string | null;
  cursor: number;
  events: StreamEvent[];
  drafts: Record<string, string>;
}

const appEvents = { new_email: "A new email arrived", upcoming_meeting: "An upcoming meeting", meeting_ended: "The meeting ended" } as const;

const endings: Partial<Record<NonNullable<Run["outcome"]>, string>> = {
  done: "Done", stopped: "Stopped by you", budget: "Paused",
  loop_detected: "Stopped: it was repeating itself", tool_error_streak: "Stopped: too many steps failed",
  provider_error: "The model reported a problem", provider_unavailable: "The model is not answering",
  interrupted: "Interrupted before it finished", truncated: "The reply was cut short", deadline: "Ran out of time",
};

/** How a request ended, in plain words. */
export const endingText = (outcome: string | null): string => endings[outcome as keyof typeof endings] ?? words(outcome ?? "Finished");

export { CONTINUE_TEXT };

/**
 * Whether a request ended with work under way that the owner can tell it to go on with. Work that started from someone
 * else's words, or that may do only a few things, does not count: a typed "continue" would be allowed more.
 */
export function canContinue(thread: Pick<Thread, "messages" | "events">, run: Run): boolean {
  if (run.status !== "finished" || run.lane !== "normal" || run.error === DAILY_LIMIT) return false;
  const { origin } = run;
  if (origin.type !== "message" && origin.type !== "job" && !(origin.type === "schedule" && origin.kind === "cron" && origin.actions && !origin.draftOnly && !origin.saves)) return false;
  if (!run.outcome || ["done", "stopped", "refused"].includes(run.outcome)) return false;
  // Without any step or reply there is nothing to go on with, unless this was itself an attempt to continue.
  return thread.messages.some((message) => message.runId === run.id && (message.role === "assistant" || message.text === CONTINUE_TEXT))
    || thread.events.some(({ runId, data }) => runId === run.id && data.type === "harness.event" && data.event.type === "tool.call");
}

/**
 * How to show a run's request when the owner neither typed nor said it, or undefined when they did. A routine's
 * prompt is the owner's own words; the other prompts are host notes meant for the model, which end with the part to show.
 */
export function automatedRequest(origin: RunOrigin, text: string): string | undefined {
  const part = (name: string) => {
    const found = new RegExp(`<${name}>\\n([\\s\\S]*)\\n</${name}>$`).exec(text)?.[1]?.replaceAll("&lt;", "<");
    return found ? `: ${found}` : "";
  };
  // The owner sees the model-written task, since it is what any approval in the run comes from.
  if (origin.type === "hand_off") return `Background work handed off from a live reply${part("task")}`;
  if (origin.type === "speech" && origin.presence === "meeting") {
    return part("message") ? `Written to you privately in the meeting${part("message")}` : `Asked in the meeting${part("question")}`;
  }
  if (origin.type === "job") return "Background work ended";
  if (origin.type === "team") return `${origin.by} asked for this: ${origin.task}`;
  if (origin.type === "connector") return appEvents[origin.event];
  if (origin.type !== "schedule") return undefined;
  if (origin.kind === "cron" && origin.page) return `Checked a page you watch: ${URL.canParse(origin.page) ? new URL(origin.page).hostname : origin.page}`;
  if (origin.kind === "cron") return `Scheduled routine: ${text}`;
  if (origin.kind === "meeting") return `Preparing for ${origin.meeting ? `"${origin.meeting.title}"` : "a scheduled meeting"}`;
  return origin.kind === "reminder" ? "A reminder you set is due" : "A follow-up is due";
}

export function emptyThread(id: string | null): Thread {
  return { id, messages: [], runs: [], approvals: [], cursor: 0, events: [], drafts: {} };
}

export function mergeConversations(existing: Conversation[], incoming: Conversation[]): Conversation[] {
  const byId = new Map([...existing, ...incoming].map((item) => [item.id, item]));
  return [...byId.values()].sort((left, right) => right.createdAt - left.createdAt);
}

/** One counterpart's chats. A list that arrives late, after the owner switched counterparts, cannot leak into another's. */
export function chatsFor(counterpartId: string, existing: Conversation[], incoming: Conversation[]): Conversation[] {
  const mine = (item: Conversation) => (item.counterpartId ?? DEFAULT_COUNTERPART_ID) === counterpartId;
  return mergeConversations(existing.filter(mine), incoming.filter(mine));
}

/** What it wrote in one run, as one reply. It is saved in parts, one for each time it stopped to do something. */
export function wholeReply(messages: readonly TranscriptMessage[], runId: string): TranscriptMessage | undefined {
  const parts = messages.filter((message) => message.runId === runId && message.role === "assistant");
  const last = parts.at(-1);
  return last && { ...last, text: parts.map(({ text }) => text.trim()).filter(Boolean).join("\n\n") };
}

/** Longer notes, and notes with lists or several paragraphs, may hold part of the answer. */
const NOTE_LENGTH = 300;

/**
 * A finished reply as its answer, apart from the short notes it wrote between steps ("Checking your mail now").
 * A note as long as the answer stays in it: the last words may only be "Saved" after the real answer.
 */
export function foldReply(messages: readonly TranscriptMessage[], runId: string): { answer: TranscriptMessage; notes: string[] } | undefined {
  const whole = wholeReply(messages, runId);
  if (!whole) return undefined;
  const parts = messages.filter((message) => message.runId === runId && message.role === "assistant").map(({ text }) => text.trim()).filter(Boolean);
  const last = parts.at(-1) ?? "";
  const isNote = (text: string, index: number) => index < parts.length - 1 && text.length <= NOTE_LENGTH && text.length < last.length && !text.includes("\n");
  return { answer: { ...whole, text: parts.filter((text, index) => !isNote(text, index)).join("\n\n") }, notes: parts.filter(isNote) };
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
  // What it writes after a step is a new paragraph, as in the saved reply.
  const draft = next.drafts[event.runId];
  if (data.type === "harness.event" && data.event.type === "tool.call" && draft && !draft.endsWith("\n\n")) {
    return { ...next, drafts: { ...next.drafts, [event.runId]: `${draft}\n\n` } };
  }
  // A held-back reply, or one cut off by a failure or a restart, is being written again, so what streamed of it goes.
  if (data.type === "harness.event" && (data.event.type === "run.started" || (data.event.type === "reply.checked" && data.event.corrected))) {
    const { [event.runId]: _held, ...drafts } = next.drafts;
    return { ...next, drafts };
  }
  return next;
}

export interface EventLine {
  title: string;
  detail?: string;
  tone?: "good" | "warn";
}

/** One line of a run timeline, or undefined for events a timeline does not show. */
export function describeEvent(event: StreamEvent): EventLine | undefined {
  const { data } = event;
  if (data.type === "run.updated") {
    if (data.run.status === "queued") return { title: "Message queued" };
    if (data.run.status === "finished") return { title: words(data.run.outcome ?? "Finished"), detail: data.run.error ?? undefined, tone: data.run.outcome === "done" ? "good" : "warn" };
  }
  if (data.type !== "harness.event") return;
  const item = data.event;
  switch (item.type) {
    case "run.started": return { title: "Run started", detail: item.provider };
    case "tool.call": return { title: words(item.tool), detail: "Tool requested" };
    case "tool.result": return { title: words(item.tool), detail: item.isError ? "Tool returned an error" : "Tool finished", tone: item.isError ? "warn" : undefined };
    case "policy.decision": return { title: words(item.result), detail: `${words(item.tool)} · ${words(item.actionClass)}`, tone: item.result === "approved" || item.result === "allowed" ? "good" : "warn" };
    case "guard.tripped": return { title: words(item.guard), detail: item.detail, tone: "warn" };
    default: return;
  }
}
