import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { say, scriptedProvider } from "@opendual/core/providers/scripted";
import { DEFAULT_COUNTERPART_ID, type Conversation, type Run, type Settings } from "@opendual/protocol";
import { afterEach, expect, it } from "vitest";
import { chatSummarizer } from "../src/background-memory.ts";
import { readToken } from "../src/config.ts";
import { defaultSettings, startHost, type HostOptions } from "../src/host.ts";
import { factLearner } from "../src/learning.ts";
import { SqliteStore } from "../src/sqlite-store.ts";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

const NOW = Date.now();
const DAY = 86_400_000;
const settings = defaultSettings({ OPENDUAL_PROVIDER: "anthropic", OPENDUAL_MODEL: "main-model" });

async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "opendual-manage-chats-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

function openStore(dir: string) {
  const store = new SqliteStore(join(dir, "host.sqlite"));
  cleanup.push(async () => { try { store.close(); } catch { /* closed by the test */ } });
  return store;
}

/** A chat with one finished request about `word`, which took 100 tokens in and 20 out. */
function addChat(store: SqliteStore, title: string, word: string) {
  const chat = store.createConversation({ id: randomUUID(), title, createdAt: NOW - DAY });
  const run = {
    id: randomUUID(), conversationId: chat.id, status: "finished", lane: "normal", origin: { type: "message" }, createdAt: NOW - 3_000, startedAt: NOW - 3_000, finishedAt: NOW - 1_000,
    outcome: "done", error: null, counterpart: { id: DEFAULT_COUNTERPART_ID, revision: 1, name: "Dual", provider: "anthropic", service: "anthropic", model: "main-model", runner: "agent" },
  } satisfies Run;
  store.saveRun(run);
  store.appendMessage(run.id, NOW - 3_000, { role: "user", content: `Tell me about ${word}` });
  store.appendMessage(run.id, NOW - 1_000, { role: "assistant", content: `${word} is nice.` });
  store.appendEvent({ runId: run.id, conversationId: chat.id, at: NOW - 2_000, data: { type: "harness.event", event: { type: "model.response", runId: run.id, at: NOW - 2_000, step: 1, stopReason: "end_turn", inputTokens: 100, outputTokens: 20 } } });
  return { chat, run };
}

const summarize = (store: SqliteStore, { chat, run }: ReturnType<typeof addChat>, text: string) =>
  store.memory.saveChatSummary({ conversationId: chat.id, throughRunId: run.id, summary: text, oneLine: text, updatedAt: NOW });

it("deletes everything of a chat, keeps other chats, facts and token counts", async () => {
  const dir = await folder();
  const store = openStore(dir);
  const gone = addChat(store, "Secret zebra", "zebra");
  const kept = addChat(store, "Other", "lion");
  const { id } = gone.chat;
  summarize(store, gone, "The zebra summary");
  summarize(store, kept, "The lion summary");
  store.memory.saveRunSummary(gone.run.id, store.listMessages(id)[0]!.id, "zebra steps");
  store.saveApproval({ id: randomUUID(), runId: gone.run.id, conversationId: id, tool: "write_note", actionClass: "write", input: { text: "zebra" }, status: "approved", createdAt: NOW, expiresAt: NOW, resolvedAt: NOW });
  const meeting = { title: "Zoo", startsAt: NOW, participants: [] };
  store.memory.saveMeetingPrep(id, { meeting, notes: [{ kind: "summary", text: "The zebra summary" }] });
  store.memory.saveMeetingPrep(kept.chat.id, { meeting, notes: [{ kind: "summary", text: "The zebra summary" }, { kind: "summary", text: "The lion summary" }] });
  const routine = store.schedule.createRoutine(id, { cron: "0 9 * * *", timeZone: "UTC", prompt: "zebra news" }, NOW)!;
  store.schedule.savePage(routine.id, { text: "zebra page", failures: 0 });
  store.schedule.recordCommitment(gone.run.id, { what: "zebra report", to: "Sam", by: new Date(NOW + 5 * DAY).toISOString() }, NOW);
  store.watches.drafts.create({ conversationId: id, app: "gmail", account: "ca_1", prompt: "zebra mail" }, NOW);
  store.watches.save("calendar", { conversationId: id, meetings: {} });
  store.memory.remember("The owner likes stripes", DEFAULT_COUNTERPART_ID, { source: "learned", sourceRunId: gone.run.id, sourceConversationId: id });
  const spending = store.spending(30, NOW);
  const { messages: _before, ...tokens } = store.usage(DEFAULT_COUNTERPART_ID, NOW - DAY);

  store.deleteConversation(id);

  // No row of any table, search index included, still says a word of it or points at it.
  const db = new DatabaseSync(join(dir, "host.sqlite"), { readOnly: true });
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB '*_data' AND name NOT GLOB '*_idx' AND name NOT GLOB '*_docsize'").all();
  expect(tables.length).toBeGreaterThan(15);
  for (const { name } of tables) {
    const rows = JSON.stringify(db.prepare(`SELECT * FROM "${String(name)}"`).all());
    for (const trace of ["zebra", id, gone.run.id]) expect(rows, `${String(name)} has ${trace}`).not.toContain(trace);
  }
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  db.close();

  expect(store.chats.search(DEFAULT_COUNTERPART_ID, "zebra")).toEqual([]);
  expect(store.chats.search(DEFAULT_COUNTERPART_ID, "lion")).toHaveLength(2);
  expect(store.memory.recall("zebra lion").map(({ text }) => text)).toEqual(["The lion summary"]);
  expect(store.memory.recentChats(DEFAULT_COUNTERPART_ID).map(({ title }) => title)).toEqual(["Other"]);
  expect(store.memory.meetingPrep(kept.chat.id)?.notes).toEqual([{ kind: "summary", text: "The lion summary" }]);
  expect([store.schedule.overview(NOW), store.schedule.watches(), store.watches.drafts.list()]).toEqual([[], 0, []]);
  expect(store.listConversations().map(({ title }) => title)).toEqual(["Other"]);
  const [fact] = store.memory.facts(DEFAULT_COUNTERPART_ID);
  expect(fact).toMatchObject({ text: "The owner likes stripes", source: "learned" });
  expect(fact).not.toHaveProperty("sourceConversationId");
  expect(store.spending(30, NOW)).toEqual(spending);
  expect(store.usage(DEFAULT_COUNTERPART_ID, NOW - DAY)).toEqual({ messages: 1, ...tokens });
  expect(tokens).toEqual({ inputTokens: 200, outputTokens: 40 });
});

it("saves no summary and no fact from a chat deleted while the model was working", async () => {
  const store = openStore(await folder());
  const first = addChat(store, "First", "zebra");
  const second = addChat(store, "Second", "lion");
  const deleting = (chat: Conversation, reply: string) => (_settings: Settings) => {
    const model = scriptedProvider([say(reply)]);
    return { id: "bg", turn: (request: Parameters<typeof model.turn>[0]) => {
      if (store.getConversation(chat.id)) store.deleteConversation(chat.id);
      return model.turn(request);
    } };
  };
  await factLearner({ store, settings: () => settings, provider: deleting(first.chat, '["Likes zebra stripes"]') }).kick(first.run.id);
  expect(store.memory.facts(DEFAULT_COUNTERPART_ID)).toEqual([]);

  // The pass picks both chats up front. The first call deletes the other one, which is then never sent to a model.
  const third = addChat(store, "Third", "tiger");
  store.saveRun({ ...third.run, finishedAt: NOW });
  let calls = 0;
  const provider = deleting(second.chat, "A tiger summary");
  await chatSummarizer({ store, settings: () => settings, idleMs: -60_000, provider: (chosen) => { calls += 1; return provider(chosen); } }).kick();
  expect(calls).toBe(1);
  expect(store.memory.recentChats(DEFAULT_COUNTERPART_ID).map(({ title }) => title)).toEqual(["Third"]);
  const provider3 = deleting(third.chat, "Late");
  store.saveRun({ ...third.run, id: randomUUID(), finishedAt: NOW });
  store.appendMessage(store.listRuns(third.chat.id)[1]!.id, NOW, { role: "assistant", content: "More" });
  await chatSummarizer({ store, settings: () => settings, idleMs: -60_000, provider: provider3 }).kick();
  expect(store.memory.recall("late")).toEqual([]);
});

async function start(dataDir: string, options: Partial<HostOptions>) {
  const host = await startHost({ dataDir, port: 0, ...options });
  cleanup.push(() => host.close());
  const headers = { Authorization: `Bearer ${readToken(dataDir)}`, "Content-Type": "application/json" };
  const ask = async (method: string, path: string, body?: object) => {
    const response = await fetch(`${host.url}/v1/${path}`, { method, headers, ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  const send = async (id: string, text: string) => (await ask("POST", "presence/events", {
    presence: { kind: "desktop", name: "Test", can: ["text", "owner"] }, event: { type: "owner.message", conversationId: id, text },
  })).body as Run;
  const finished = (id: string) => expect.poll(async () => (await ask("GET", `runs/${id}`)).body.status).toBe("finished");
  return { ask, send, finished };
}

it("renames a chat without touching its model, and sets the model without touching the title", async () => {
  const { ask } = await start(await folder(), { provider: scriptedProvider([]) });
  const { body: chat } = await ask("POST", "conversations", { title: "Before" });
  const path = `conversations/${chat.id}`;
  const model = { kind: "configured", provider: "anthropic", modelId: "other-model" };
  expect((await ask("PUT", path, { model })).body).toEqual({ ...chat, model });
  expect((await ask("PUT", path, { title: "  After " })).body).toEqual({ ...chat, title: "After", model });
  expect((await ask("PUT", path, { model: null })).body).toEqual({ ...chat, title: "After" });
  for (const body of [{}, { title: " " }, { title: "x".repeat(201) }, { title: "Ok", id: "x" }]) expect((await ask("PUT", path, body)).status).toBe(400);
  expect((await ask("GET", path)).body.title).toBe("After");
});

it("refuses to delete a chat with work under way, and deletes it once that has ended", async () => {
  const dataDir = await folder();
  const { ask, send, finished } = await start(dataDir, { provider: scriptedProvider([() => new Promise(() => {}), say("Hello.")]) });
  const { body: chat } = await ask("POST", "conversations", { title: "Busy" });
  const path = `conversations/${chat.id}`;
  const stuck = await send(chat.id, "Wait");
  const refused = await ask("DELETE", path);
  expect([refused.status, refused.body.error]).toEqual([409, expect.stringContaining("still working")]);
  await ask("POST", "presence/events", { presence: { kind: "desktop", name: "Test", can: ["text", "owner"] }, event: { type: "run.stop", runId: stuck.id } });
  await finished(stuck.id);
  const answered = await send(chat.id, "Hi");
  await finished(answered.id);
  const pictures = join(dataDir, "browser", DEFAULT_COUNTERPART_ID, "replay", answered.id);
  mkdirSync(pictures, { recursive: true });
  writeFileSync(join(pictures, "0.jpg"), "picture");
  expect((await ask("POST", `${path}/routines`, { cron: "0 9 * * *", prompt: "News" })).status).toBe(201);

  expect(await ask("DELETE", path)).toEqual({ status: 200, body: chat });
  expect((await ask("GET", "conversations")).body).toEqual([]);
  expect((await ask("GET", "routines")).body).toEqual([]);
  expect((await ask("GET", "inbox")).body.recent).toEqual([]);
  expect((await ask("GET", `runs/${answered.id}`)).status).toBe(404);
  expect(existsSync(pictures)).toBe(false);
  expect((await ask("DELETE", path)).body).toEqual({ error: "This chat was deleted.", code: "chat-deleted" });
  // Deleting the last chat does not make a used computer look new.
  expect((await ask("GET", "dual")).body.fresh).toBe(false);
  expect((await ask("GET", "settings")).body.setupDone).toBe(true);
});

it("keeps the calendar's chat while OpenDual prepares meetings in it", async () => {
  const dataDir = await folder();
  const store = openStore(dataDir);
  const { chat } = addChat(store, "Meetings", "zoo");
  store.watches.save("calendar", { conversationId: chat.id, meetings: {} });
  store.saveSettings({ ...settings, watches: { calendar: true } });
  store.close();
  const { ask } = await start(dataDir, { provider: scriptedProvider([]) });
  const refused = await ask("DELETE", `conversations/${chat.id}`);
  expect([refused.status, refused.body.error]).toEqual([409, expect.stringContaining("Settings → Apps")]);
  await ask("PUT", "settings", settings);
  expect((await ask("DELETE", `conversations/${chat.id}`)).status).toBe(200);
});
