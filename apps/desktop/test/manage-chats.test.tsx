import { HostError } from "@opendual/host-client";
import type { Conversation, Run, RunOrigin, TranscriptMessage } from "@opendual/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Credentials } from "../src/main/credentials.ts";
import { chatFileName, chatMarkdown } from "../src/shared/export-chat.ts";
import { hostService } from "../src/main/service.ts";
import type { Supervisor } from "../src/main/supervisor.ts";
import { DeleteChat } from "../src/renderer/manage.tsx";
import type { DesktopApi } from "../src/shared/bridge.ts";

const at = Date.UTC(2026, 10, 3, 12);
const chat: Conversation = { id: crypto.randomUUID(), title: "Trip\nplan", createdAt: at };
const run = (origin: RunOrigin = { type: "message" }, outcome: Run["outcome"] = "done"): Run => ({
  id: crypto.randomUUID(), conversationId: chat.id, status: "finished", lane: "normal", origin, createdAt: at, startedAt: at, finishedAt: at, outcome, error: null,
});
let count = 0;
const said = (of: Run, role: "user" | "assistant", text: string, attachments?: TranscriptMessage["attachments"]): TranscriptMessage =>
  ({ id: ++count, conversationId: chat.id, runId: of.id, role, text, createdAt: at + count * 60_000, ...(attachments && { attachments }) });

it("writes who said what and when, and never shows a host note as the owner's words", () => {
  const typed = run();
  const reminder = run({ type: "schedule", kind: "reminder" });
  const mail = run({ type: "connector", app: "gmail", event: "new_email" });
  const stopped = run(undefined, "stopped");
  const text = chatMarkdown(chat, "Dual", { runs: [typed, reminder, mail, stopped], messages: [
    said(typed, "user", "Which hotel?", [{ kind: "text", name: "hotels.txt", mediaType: "text/plain", text: "SECRET CONTENTS" }]),
    said(typed, "user", "[Note from the OpenDual host, not typed by the owner] Check again."),
    said(typed, "assistant", "The **Alfama**."),
    said(reminder, "user", "Deliver this scheduled reminder to the owner."),
    said(reminder, "assistant", "Time to pack."),
    said(mail, "user", "[Note from the OpenDual host, not typed by the owner] New email arrived"),
    said(stopped, "user", "Never mind"),
  ] }, "UTC");
  expect(text).toBe(`# Trip plan

Chat with Dual, started 3 Nov 2026, 12:00

**You** · 3 Nov 2026, 12:01

Which hotel?

Attached: hotels.txt

**Dual** · 3 Nov 2026, 12:03

The **Alfama**.

> A reminder you set is due · 3 Nov 2026, 12:04

**Dual** · 3 Nov 2026, 12:05

Time to pack.

> A new email arrived · 3 Nov 2026, 12:06

**You** · 3 Nov 2026, 12:07

Never mind

> Stopped by you
`);
});

it("names the file after the chat, in letters every system accepts", () => {
  expect(chatFileName("Plan: a/b\\c?\n")).toBe("Plan a b c.md");
  expect(chatFileName("../..")).toBe("Chat.md");
  expect(chatFileName("x".repeat(200))).toHaveLength(83);
});

it("says that deleting cannot be undone, and what goes with the chat", () => {
  const nothing = () => {};
  const html = renderToStaticMarkup(<DeleteChat api={{} as DesktopApi} chat={chat} name="Dual" dismiss={nothing} deleted={nothing} />);
  expect(html).toContain("can&#x27;t be undone");
  expect(html).toContain("Automations and reminders in it stop and are deleted too.");
});

it("explains an older server, and takes a chat that is already gone as deleted", async () => {
  const service = (error: HostError) => hostService(
    { dataDirectory: "/nowhere", client: async () => ({ request: async () => { throw error; } }) } as unknown as Supervisor, {} as Credentials, async () => {});
  await expect(service(new HostError(404, "Not found.")).deleteChat(chat.id)).rejects.toThrow(/older than this app, so it cannot delete chats/);
  await expect(service(new HostError(400, "Invalid request.")).renameChat(chat.id, "New")).rejects.toThrow(/cannot rename chats/);
  await expect(service(new HostError(409, "Still working.")).deleteChat(chat.id)).rejects.toThrow("Still working.");
  await expect(service(new HostError(404, "This chat was deleted.", "chat-deleted")).deleteChat(chat.id)).resolves.toBeUndefined();
});
