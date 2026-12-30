import { DEFAULT_COUNTERPART_ID, type Approval, type Run, type StreamEvent } from "@opendual/protocol";
import { expect, it } from "vitest";
import { automatedRequest, chatsFor, approvalAsk, approvalFields, approvalRecord, approvalShort, emptyThread, foldReply, isSettled, mergeConversations, mergeThread, receiveEvent, recordApproval, wholeReply } from "../src/index.ts";

const running: Run = {
  id: "run", conversationId: "thread", lane: "normal", origin: { type: "message" }, createdAt: 0, startedAt: 1, finishedAt: null, status: "running", outcome: null, error: null,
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

it("keeps each counterpart's chats apart when the owner switches quickly and lists arrive late", () => {
  const dev = "6f1c1c7e-8f0a-4f43-9d55-2f6e3f0f2a10";
  const personal = { id: "p", title: "Groceries", createdAt: 5 };
  const review = { id: "d", title: "Review", createdAt: 6, counterpartId: dev };
  // Switched to Dev, then a slow Personal Dual list answers.
  expect(chatsFor(dev, [], [personal])).toEqual([]);
  expect(chatsFor(dev, [review], [personal, review])).toEqual([review]);
  // And back: Dev's chats drop, legacy chats without a counterpart belong to Personal Dual.
  expect(chatsFor(DEFAULT_COUNTERPART_ID, [review], [personal])).toEqual([personal]);
});

it("catches up on an approval answered elsewhere while the desktop was reconnecting", () => {
  const waiting = recordApproval(receiveEvent(emptyThread("thread"), event(1, { type: "run.updated", run: running })), approval);
  expect(waiting.approvals[0]?.status).toBe("pending");
  const approved = { ...approval, status: "approved" as const, resolvedAt: 9 };
  const finished: Run = { ...running, status: "finished", outcome: "done", finishedAt: 10 };
  const reconnected = mergeThread(waiting, "thread", { runs: [finished], approvals: [approved], messages: [] });
  expect(reconnected.approvals).toEqual([approved]);
  expect(reconnected.runs).toEqual([finished]);
  // The stream then replays from the old cursor: the earlier pending state cannot bring the card back.
  const replayed = receiveEvent(reconnected, event(2, { type: "approval.updated", approval }));
  expect(replayed.approvals).toEqual([approved]);
  // A snapshot for the chat the owner already left changes nothing.
  expect(mergeThread(reconnected, "other", { runs: [], approvals: [], messages: [] })).toBe(reconnected);
});

it("shows scheduled and handed-off requests as notes, not as words the owner typed", () => {
  expect(automatedRequest({ type: "message", presence: "phone" }, "Hi")).toBeUndefined();
  expect(automatedRequest({ type: "speech" }, "Hi")).toBeUndefined();
  expect(automatedRequest({ type: "schedule", kind: "cron" }, "Summarize my inbox")).toBe("Scheduled routine: Summarize my inbox");
  expect(automatedRequest({ type: "schedule", kind: "cron", draftOnly: true, page: "https://shop.example/tv" }, "[Note…")).toBe("Checked a page you watch: shop.example");
  expect(automatedRequest({ type: "schedule", kind: "reminder" }, "Deliver this scheduled reminder…")).toBe("A reminder you set is due");
  expect(automatedRequest({ type: "schedule", kind: "follow_up" }, "Prepare a follow-up…")).toBe("A follow-up is due");
  const meeting = { title: "Weekly sync", startsAt: 0, participants: [] };
  expect(automatedRequest({ type: "schedule", kind: "meeting", meeting }, "Prepare memory…")).toBe("Preparing for \"Weekly sync\"");
  expect(automatedRequest({ type: "hand_off" }, "[Note from the OpenDual host…]")).toBe("Background work handed off from a live reply");
  expect(automatedRequest({ type: "connector", app: "gmail", event: "new_email" }, "[Note…]")).toBe("A new email arrived");
  expect(automatedRequest({ type: "connector", app: "openmeet", event: "meeting_ended" }, "[Note…]")).toBe("The meeting ended");
  const inMeeting = (name: string) => automatedRequest({ type: "speech", presence: "meeting" }, `[Note…]\n\n<captions>\nSam: Hi\n</captions>\n\n<${name}>\nIs it &lt;ready>?\n</${name}>`);
  expect(inMeeting("question")).toBe("Asked in the meeting: Is it <ready>?");
  expect(inMeeting("message")).toBe("Written to you privately in the meeting: Is it <ready>?");
  const note = "[Note…]\n\n<live_request>\nCompare &lt;quotes>\n</live_request>\n\n<task>\nEmail Sam the &lt;b>cheaper</b> one\n</task>";
  expect(automatedRequest({ type: "hand_off" }, note)).toBe("Background work handed off from a live reply: Email Sam the <b>cheaper</b> one");
});

it("drops what streamed of a reply that was held back", () => {
  const draft = receiveEvent(emptyThread("thread"), event(1, { type: "text.delta", delta: "Saved." }));
  const checked = (corrected: boolean) => event(2, { type: "harness.event", event: { runId: running.id, at: 2, type: "reply.checked", check: "claimed", corrected } });
  expect(receiveEvent(draft, checked(false)).drafts[running.id]).toBe("Saved.");
  const again = receiveEvent(receiveEvent(draft, checked(true)), event(3, { type: "text.delta", delta: "It is not saved." }));
  expect(again.drafts[running.id]).toBe("It is not saved.");
});

it("keeps the answer apart from the short notes on the way, but never folds away more than it shows", () => {
  const reply = (...texts: string[]) => foldReply(texts.map((text, id) => ({ id, conversationId: "thread", runId: "run", role: "assistant" as const, text, createdAt: id })), "run");
  const split = (...texts: string[]) => { const { answer, notes } = reply(...texts)!; return [answer.text, notes]; };
  const answer = "The draft is ready, with the video attached.";
  expect(split("Checking your mail.", "", answer)).toEqual([answer, ["Checking your mail."]]);
  expect(split("Your meeting is at 3 pm.", "Saved.")).toEqual(["Your meeting is at 3 pm.\n\nSaved.", []]);
  expect(split("- One\n- Two", answer)).toEqual([`- One\n- Two\n\n${answer}`, []]);
  expect(split("Checking your mail.")).toEqual(["Checking your mail.", []]);
  expect(reply()).toBeUndefined();
});

it("puts an answered approval in one line, without the account's internal id", () => {
  const draft: Approval = { ...approval, tool: "act_in_app", status: "approved", counterpart: { id: "c", name: "Video Generator" }, input: { account: "gmail [ca_nB4Me7fNLLYx]", action: "GMAIL_CREATE_EMAIL_DRAFT" } };
  expect(approvalRecord(draft)).toBe("Approved: create email draft in Gmail");
  expect(approvalAsk(draft)).toBe("Create email draft in Gmail");
  expect(approvalRecord({ ...draft, tool: "write_file", input: { path: "my_file.md", content: "" } })).toBe("Approved: write my_file.md");
  expect(isSettled(draft)).toBe(true);
  expect(isSettled(approval)).toBe(false);
  expect(isSettled({ ...draft, tool: "propose_counterpart" })).toBe(false);
});

it("reads a request as labelled lines that leave out only what is empty", () => {
  const fields = (tool: string, input: unknown) => approvalFields({ ...approval, tool, input });
  expect(fields("act_in_app", { account: "gmail [ca_nB4Me7fNLLYx]", action: "GMAIL_SEND_EMAIL", arguments: {
    recipient_email: "sam@example.com", cc: ["a@example.com", "b@example.com"], bcc: [], body: "Hi\u202e", is_html: false, attachment: { name: "a.mp4" }, thread_id: "",
  } })).toEqual([
    { label: "Account", text: "Account LLYx" }, { label: "To", text: "sam@example.com" }, { label: "Cc", text: "a@example.com, b@example.com" },
    { label: "Message", text: "Hi\\u202e" }, { label: "Is html", text: "No" }, { label: "Attachment", text: '{\n  "name": "a.mp4"\n}' },
  ]);
  expect(fields("act_in_app", { account: "gmail (Work)", action: "GMAIL_SEND_EMAIL", arguments: "odd" })).toBeUndefined();
  expect(fields("save", { account: "x [y]", text: "Hello" })).toEqual([{ label: "Account", text: "x [y]" }, { label: "Text", text: "Hello" }]);
  expect(fields("write_file", { path: "a", content: "b" })).toBeUndefined();
});

it("asks in one short question and one line, whatever it wants to do", () => {
  const short = (tool: string, input: unknown) => { const { ask, line } = approvalShort({ ...approval, tool, input }); return [ask, line]; };
  expect(short("run_shell", { command: "npm install\nnpm test", internet: false })).toEqual(["Run this command?", "npm install\nnpm test"]);
  expect(short("run_shell", { command: "npm i", internet: true, background: true })[0]).toBe("Run this command in the background with internet access?");
  // A command is never cut: what is hidden could be what matters.
  expect(short("run_shell", { command: "x".repeat(5_000) })[1]).toHaveLength(5_000);
  expect(short("write_file", { path: "a.md", content: "one\ntwo" })).toEqual(["Write a.md?", "2 lines"]);
  expect(short("write_file", { path: "a.md", edits: [{ find: "old", replace: "new\nline" }] })).toEqual(["Write a.md?", "2 lines in, 1 out"]);
  expect(short("remember", { fact: "Prefers trains" })).toEqual(["Remember a fact?", "Prefers trains"]);
  expect(short("github__create_issue", { title: "Bug" })).toEqual(["Create issue in GitHub?", "Bug"]);
  expect(short("remind_me", { at: "2027-01-02", text: "Call" })).toEqual(["Set a reminder?", "At: 2027-01-02 · Text: Call"]);
  // A long text cannot push out who it goes to, and what is left out is counted.
  const mail = short("act_in_app", { account: "gmail", action: "GMAIL_SEND_EMAIL", arguments: { body: "b".repeat(500), recipient_email: "sam@example.com", subject: "Hi", cc: ["c@example.com"], bcc: ["d@example.com"], is_html: true } });
  expect(mail).toEqual(["Send email in Gmail?", "To: sam@example.com · Cc: c@example.com · Bcc: d@example.com · Subject: Hi · +2 more"]);
  // Nor can fields a bot put before it, or a field name of its own making.
  const last = short("act_in_app", { account: "slack", action: "SLACK_SEND_MESSAGE", arguments: { a: 1, b: 2, c: 3, d: 4, ["n".repeat(400)]: 5, channel: "#all-staff" } })[1]!;
  expect(last).toMatch(/^Channel: #all-staff · /);
  expect(last.length).toBeLessThan(200);
  const many = Object.fromEntries(["to", "cc", "bcc", "email_1", "email_2", "recipient_email"].map((name) => [name, `${name}@example.com`]));
  expect(short("act_in_app", { account: "gmail", action: "GMAIL_SEND_EMAIL", arguments: many })[1]).toContain("To: recipient_email@example.com");
  expect(approvalRecord({ ...approval, tool: "run_shell", status: "approved", input: { command: "npm test" } })).toBe("Approved: run npm test");
});

it("shows what a bot wrote between its steps as one reply", () => {
  const said = (id: number, runId: string, role: "user" | "assistant", text: string) => ({ id, conversationId: "thread", runId, role, text, createdAt: id });
  const messages = [said(1, "run", "user", "Help me"), said(2, "run", "assistant", "I'll check."), said(3, "run", "assistant", ""), said(4, "run", "assistant", "Here is the plan.\n"), said(5, "next", "assistant", "Other")];
  expect(wholeReply(messages, "run")).toEqual({ ...messages[3], text: "I'll check.\n\nHere is the plan." });
  expect(wholeReply(messages.slice(0, 1), "run")).toBeUndefined();

  const written = [
    event(1, { type: "text.delta", delta: "I'll check." }),
    event(2, { type: "harness.event", event: { type: "tool.call", callId: "one", tool: "read_file", input: {} } } as StreamEvent["data"]),
    event(3, { type: "harness.event", event: { type: "tool.call", callId: "two", tool: "read_file", input: {} } } as StreamEvent["data"]),
    event(4, { type: "text.delta", delta: "Here is the plan." }),
  ].reduce(receiveEvent, emptyThread("thread"));
  expect(written.drafts.run).toBe("I'll check.\n\nHere is the plan.");
});
