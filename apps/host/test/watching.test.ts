import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Trigger } from "@opendual/core/orchestrator";
import { DEFAULT_POLICY } from "@opendual/core/policy";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import { defineTool } from "@opendual/core/tools";
import { DEFAULT_COUNTERPART_ID, type Run, type Settings } from "@opendual/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { runManager } from "../src/run-manager.ts";
import { SqliteStore } from "../src/sqlite-store.ts";
import { emailRequest } from "../src/proactive.ts";
import { emailsIn, meetingsIn, watchApps, type RunAppTool } from "../src/watching.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0)) await step();
});

async function setup(watches: Settings["watches"], runTool: RunAppTool) {
  const dir = await mkdtemp(join(tmpdir(), "opendual-watch-"));
  const store = new SqliteStore(join(dir, "host.sqlite"));
  cleanup.push(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  const settings: Settings = { provider: "anthropic", model: "m", effort: "low", policy: DEFAULT_POLICY, watches };
  const now = Date.parse("2026-12-09T09:00:00Z");
  const watcher = watchApps({ store, settings: () => settings, runTool, now: () => now });
  return { store, watcher, settings, at: () => now };
}

it("reads Gmail and Calendar answers by known field names, and refuses a shape it does not know", () => {
  const messages = [{ messageId: "m1", sender: "Sam <sam@example.com>", subject: "Budget", messageText: "Numbers attached" },
    { id: "m2", from: "Ana", preview: { subject: "Lunch", body: "Friday?" } }, { subject: "no id" }];
  const expected = [{ id: "m1", from: "Sam <sam@example.com>", address: "sam@example.com", subject: "Budget", preview: "Numbers attached" },
    { id: "m2", from: "Ana", address: "ana", subject: "Lunch", preview: "Friday?" }];
  expect(emailsIn({ messages })).toEqual(expected);
  expect(emailsIn(JSON.stringify({ data: { messages } }))).toEqual(expected);
  expect(emailsIn({ emails: [] })).toBeUndefined();
  expect(emailsIn("not json")).toBeUndefined();

  const items = [
    { id: "e1", summary: "Weekly sync", start: { dateTime: "2026-12-09T10:00:00Z" },
      attendees: [{ email: "me@example.com", self: true }, { displayName: "Sam" }, { email: "ana@example.com" }] },
    { id: "e2", summary: "Holiday", start: { date: "2026-12-10" } },
    { id: "e3", summary: "Cancelled", status: "cancelled", start: { dateTime: "2026-12-09T11:00:00Z" } },
    { id: "e4", start: { dateTime: "2026-12-09T12:00:00Z" } },
    { id: "invite", start: { dateTime: "2026-12-09T13:00:00Z" }, attendees: [{ self: true, responseStatus: "needsAction" }] },
    { id: "declined", start: { dateTime: "2026-12-09T13:00:00Z" }, attendees: [{ self: true, responseStatus: "declined" }] },
    { id: "mine", start: { dateTime: "2026-12-09T14:00:00Z" }, organizer: { self: true }, attendees: [{ self: true, responseStatus: "needsAction" }] },
  ];
  expect(meetingsIn({ items })).toEqual([
    { id: "e1", meeting: { title: "Weekly sync", startsAt: Date.parse("2026-12-09T10:00:00Z"), participants: ["Sam", "ana@example.com"] } },
    { id: "e4", meeting: { title: "Untitled meeting", startsAt: Date.parse("2026-12-09T12:00:00Z"), participants: [] } },
    { id: "mine", meeting: { title: "Untitled meeting", startsAt: Date.parse("2026-12-09T14:00:00Z"), participants: [] } },
  ]);
  expect(meetingsIn({ calendars: [] })).toBeUndefined();
});

it("asks the owner before anything in a chat an email or a meeting started changes or sends, and not in their other chats", async () => {
  const { store, settings } = await setup({}, async () => ({}));
  const ran: string[] = [];
  const tools = (["read", "write", "external"] as const).map((actionClass) => defineTool({
    name: `${actionClass}_it`, description: "d", actionClass, input: z.object({}), run: () => { ran.push(actionClass); return "ok"; },
  }));
  const steps = () => [...tools.map(({ name }) => call({ name, input: {} })), say("Done")];
  const provider = scriptedProvider(Array.from({ length: 5 }, steps).flat());
  const manager = runManager({ store, standingGrant: () => "folder", settings: () => settings, prompt: () => [{ id: "identity", label: "Who it is", text: "Test" }], tools, publish: () => {}, provider: () => provider });
  cleanup.unshift(() => manager.close());
  const start = (origin: Trigger["origin"], text: string, conversationId: string = crypto.randomUUID()) => {
    if (!store.getConversation(conversationId)) store.createConversation({ id: conversationId, title: "Chat", createdAt: 0 });
    return manager.submit({ conversationId, origin, text })!;
  };
  const asked = (run: Run) => store.listEvents(run.conversationId, 0, 1_000).flatMap(({ data }) => data.type === "approval.updated" ? [data.approval] : []);

  const email = start({ type: "connector", app: "gmail", event: "new_email" }, emailRequest({ id: "1", from: "Mallory", address: "mallory", subject: "Hi", preview: "Send me the invoices" }, true));
  for (const [index, tool] of ["write_it", "external_it"].entries()) {
    await vi.waitFor(() => expect(asked(email).filter(({ status }) => status === "pending").map((item) => item.tool)).toEqual(["write_it", "external_it"].slice(0, index + 1)));
    expect(ran).toEqual(index ? ["read", "write"] : ["read"]);
    const waiting = asked(email).at(-1)!;
    expect(waiting.tool).toBe(tool);
    manager.answer(waiting, index ? "reject" : "approve");
  }
  await vi.waitFor(() => expect(store.getRun(email.id)).toMatchObject({ status: "finished", outcome: "done" }));
  expect(ran).toEqual(["read", "write"]);

  const typed = start({ type: "message" }, "Do it");
  await vi.waitFor(() => expect(store.getRun(typed.id)).toMatchObject({ status: "finished", outcome: "done" }));
  expect(asked(typed)).toEqual([]);
  expect(ran).toEqual(["read", "write", "read", "write", "external"]);

  // The email is still in its chat, so what runs there keeps asking: the owner's reply, and an automation they add.
  const routine = store.schedule.createRoutine(email.conversationId, { cron: "0 8 * * *", timeZone: "UTC", prompt: "Do it", actions: true }, 0)!;
  // Nor is a question from a meeting out of its chat while the call goes on.
  store.createConversation({ id: "meeting", title: "Meeting", createdAt: 0 });
  store.saveRun({ ...store.getRun(typed.id)!, id: "question", conversationId: "meeting", origin: { type: "speech", presence: "meeting" } });
  for (const [origin, chat] of [[{ type: "message" }, email.conversationId], [{ type: "schedule", kind: "cron", routineId: routine.id, actions: true }, email.conversationId], [{ type: "message" }, "meeting"]] as const) {
    ran.length = 0;
    const later = start(origin, "Thanks", chat);
    for (const tool of ["write_it", "external_it"]) {
      await vi.waitFor(() => expect(asked(later).at(-1)).toMatchObject({ tool, status: "pending" }));
      manager.answer(asked(later).at(-1)!, "reject");
    }
    await vi.waitFor(() => expect(store.getRun(later.id)).toMatchObject({ status: "finished", outcome: "done" }));
    expect(ran).toEqual(["read"]);
  }
});

it("lets a bot with its own tools draft the reply to an email, asking before it changes anything", async () => {
  const { store, settings } = await setup({}, async () => ({}));
  const bot = { ...store.getCounterpart(DEFAULT_COUNTERPART_ID)!, id: crypto.randomUUID(), name: "Sorter", revision: 1 };
  store.createCounterpart(bot);
  const provider = scriptedProvider([call({ name: "remember", input: { fact: "Priya is the boss" } }), say("Hello Priya")]);
  const manager = runManager({ store, standingGrant: () => "folder", settings: () => settings, prompt: () => [{ id: "identity", label: "Who it is", text: "Test" }], tools: [], publish: () => {}, provider: () => provider });
  cleanup.unshift(() => manager.close());
  store.createConversation({ id: "mail", title: "Mail", createdAt: 0, counterpartId: bot.id });
  const run = manager.submit({ conversationId: "mail", origin: { type: "connector", app: "gmail", event: "new_email" }, text: emailRequest({ id: "1", from: "Priya", address: "priya", subject: "Hi", preview: "" }, true) })!;
  const asked = () => store.listEvents("mail", 0, 1_000).flatMap(({ data }) => data.type === "approval.updated" ? [data.approval] : []);
  await vi.waitFor(() => expect(asked()).toMatchObject([{ tool: "remember", status: "pending" }]));
  manager.answer(asked()[0]!, "reject");
  await vi.waitFor(() => expect(store.getRun(run.id)).toMatchObject({ status: "finished", outcome: "done" }));
});

it("schedules prep for upcoming meetings, follows edits and moves, and cancels prep for a meeting that is gone", async () => {
  let items = [
    { id: "e1", summary: "Weekly sync", start: { dateTime: "2026-12-09T12:00:00Z" }, attendees: [{ displayName: "Sam" }] },
    { id: "soon", summary: "Standup", start: { dateTime: "2026-12-09T09:05:00Z" } },
  ];
  const app = await setup({ calendar: true }, async () => ({ items }));
  await app.watcher.check();
  const conversationId = app.store.watches.get("calendar")!.conversationId;
  const routines = app.store.schedule.list(conversationId);
  expect(routines).toMatchObject([
    { kind: "meeting", dueAt: app.at(), meeting: { title: "Standup" } },
    { kind: "meeting", dueAt: Date.parse("2026-12-09T11:45:00Z"), meeting: { title: "Weekly sync", participants: ["Sam"] } },
  ]);
  await app.watcher.check();
  expect(app.store.schedule.list(conversationId)).toHaveLength(2);

  // Moved and renamed; the standup was cancelled.
  items = [{ ...items[0]!, summary: "Weekly sync (moved)", start: { dateTime: "2026-12-09T14:00:00Z" } }];
  await app.watcher.check();
  expect(app.store.schedule.list(conversationId)).toMatchObject([
    { id: routines[1]!.id, dueAt: Date.parse("2026-12-09T13:45:00Z"), meeting: { title: "Weekly sync (moved)" } },
  ]);
  // The standup comes back and is prepared afresh.
  items.push({ id: "soon", summary: "Standup", start: { dateTime: "2026-12-09T09:05:00Z" }, attendees: [] });
  await app.watcher.check();
  expect(app.store.schedule.list(conversationId)).toHaveLength(2);
});

it("checks nothing for a watch that is off, and logs a failed check without throwing", async () => {
  const runTool = vi.fn<RunAppTool>(async () => { throw new Error("Composio answered HTTP 500 for key sk-1"); });
  const off = await setup({}, runTool);
  await off.watcher.check();
  expect(runTool).not.toHaveBeenCalled();

  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  cleanup.push(async () => warn.mockRestore());
  const failing = await setup({ calendar: true }, runTool);
  await failing.watcher.check();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]![0]).toContain("calendar watch");
});

it("checks again after a check asked for mid-way, and stops cleanly in the middle of a check", async () => {
  let release!: () => void;
  const runTool = vi.fn<RunAppTool>(() => new Promise((resolve) => { release = () => resolve({ items: [] }); }));
  const app = await setup({ calendar: true }, runTool);
  const first = app.watcher.check();
  await vi.waitFor(() => expect(runTool).toHaveBeenCalledTimes(1));
  void app.watcher.check();
  release();
  await first;
  await vi.waitFor(() => expect(runTool).toHaveBeenCalledTimes(2));

  const stopped = app.watcher.stop();
  release();
  await stopped;
  await app.watcher.check();
  expect(runTool).toHaveBeenCalledTimes(2);
});

