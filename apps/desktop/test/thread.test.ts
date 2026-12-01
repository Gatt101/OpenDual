import type { Approval, Run, StreamEvent } from "@opendual/protocol";
import { expect, it } from "vitest";
import { approvalInput } from "../src/renderer/approval.tsx";
import { emptyThread, mergeConversations, mergeThread, receiveEvent } from "../src/renderer/thread.ts";

const running: Run = {
  id: "run", conversationId: "thread", createdAt: 0, startedAt: 1, finishedAt: null, status: "running", outcome: null, error: null,
};
const approval: Approval = {
  id: "approval", runId: running.id, conversationId: running.conversationId, tool: "write_note", actionClass: "write",
  input: { text: "Test note" }, status: "pending", createdAt: 2, expiresAt: 50, resolvedAt: null,
};
const event = (seq: number, data: StreamEvent["data"]): StreamEvent => ({
  conversationId: running.conversationId, runId: running.id, at: seq, seq, data,
});

it("keeps the latest committed status while replaying earlier run and approval events", () => {
  const saved = { ...approval, status: "approved" as const, resolvedAt: 4 };
  const finished: Run = { ...running, status: "finished", outcome: "done", finishedAt: 6 };
  const snapshot = mergeThread(emptyThread("thread"), "thread", { runs: [finished], approvals: [saved], messages: [] });
  const withRun = receiveEvent(snapshot, event(1, { type: "run.updated", run: running }));
  const withApproval = receiveEvent(withRun, event(2, { type: "approval.updated", approval }));
  expect(withApproval.runs).toEqual([finished]);
  expect(withApproval.approvals).toEqual([saved]);
  expect(withApproval.events).toHaveLength(2);
});

it("streams in order, suppresses duplicate replay, and ignores another conversation", () => {
  const first = receiveEvent(emptyThread("thread"), event(1, { type: "text.delta", delta: "Hello" }));
  expect(receiveEvent(first, event(1, { type: "text.delta", delta: "Hello" }))).toBe(first);
  expect(receiveEvent(first, { ...event(2, { type: "text.delta", delta: " ignored" }), conversationId: "other" })).toBe(first);
  const selected = receiveEvent(first, event(3, { type: "text.delta", delta: " there." }));
  expect(selected.drafts[running.id]).toBe("Hello there.");
  expect(selected.cursor).toBe(3);
});

it("keeps streaming a running run after a snapshot that already holds its first steps", () => {
  const draft = receiveEvent(emptyThread("thread"), event(1, { type: "text.delta", delta: "Saving it now." }));
  const partial = { id: 1, conversationId: "thread", runId: running.id, role: "assistant" as const, text: "Saving it now.", createdAt: 1 };
  const reopened = mergeThread(draft, "thread", { runs: [running], approvals: [], messages: [partial] });
  expect(reopened.drafts[running.id]).toBe("Saving it now.");
  const more = receiveEvent(reopened, event(2, { type: "text.delta", delta: " Done." }));
  expect(more.drafts[running.id]).toBe("Saving it now. Done.");

  const finished: Run = { ...running, status: "finished", outcome: "done", finishedAt: 3 };
  const final = mergeThread(more, "thread", { runs: [finished], approvals: [], messages: [{ ...partial, text: "Saving it now. Done." }] });
  expect(final.drafts[running.id]).toBeUndefined();
  expect(receiveEvent(final, event(4, { type: "text.delta", delta: " replayed" })).drafts[running.id]).toBeUndefined();
});

it("keeps a newly created conversation when an older list response arrives", () => {
  const created = { id: "new", title: "New message", createdAt: 20 };
  const retained = { id: "previous", title: "Previous conversation", createdAt: 10 };
  expect(mergeConversations([created, retained], [retained])).toEqual([created, retained]);
});

it("shows directional controls in approval inputs as visible JSON escapes", () => {
  const control = String.fromCodePoint(0x202e);
  const input = { text: "Fixture " + control + " note" };
  const displayed = approvalInput(input);
  expect(displayed).toContain("\\u202e");
  expect(displayed).not.toContain(control);
  expect(JSON.parse(displayed)).toEqual(input);
});
