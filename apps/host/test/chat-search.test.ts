import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MessageParam } from "@opendual/core/types";
import { DEFAULT_COUNTERPART_ID, FOUND_CHATS, type RunOrigin } from "@opendual/protocol";
import { afterEach, expect, it } from "vitest";
import { chatSearchMigration } from "../src/chat-search-migration.ts";
import { chatSearchTools } from "../src/chat-search.ts";
import { migrations } from "../src/migrations.ts";
import { SqliteStore } from "../src/sqlite-store.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

const DAY = Date.UTC(2026, 10, 3, 12);
const OTHER = "00000000-0000-4000-8000-000000000002";
let counter = 0;

async function temp() {
  const dir = await mkdtemp(join(tmpdir(), "opendual-chat-search-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

function chat(store: SqliteStore, title: string, counterpartId = DEFAULT_COUNTERPART_ID) {
  const id = crypto.randomUUID();
  store.createConversation({ id, title, createdAt: DAY, counterpartId } as never);
  return id;
}

function run(store: SqliteStore, conversationId: string, origin: RunOrigin = { type: "message" }) {
  const id = crypto.randomUUID();
  store.saveRun({
    id, conversationId, status: "finished", lane: "normal", origin, createdAt: DAY, startedAt: DAY, finishedAt: DAY, outcome: "completed", error: null,
  } as never);
  return id;
}

const say = (store: SqliteStore, runId: string, message: MessageParam, at = DAY + counter++) => store.appendMessage(runId, at, message);

function addOther(store: SqliteStore) {
  store.createCounterpart({
    id: OTHER, name: "Other", templateId: "personal", templateVersion: 1, revision: 1, role: "Helper", style: "Be brief.",
    responsibilities: ["Help"], model: { kind: "inherit" }, mode: "copilot", status: "active",
  } as never);
}

async function openStore() {
  const store = new SqliteStore(join(await temp(), "host.sqlite"));
  cleanup.push(async () => store.close());
  return store;
}

const call = (store: SqliteStore, scope: string, input: Record<string, unknown>, runId?: string) =>
  chatSearchTools(store.chats, scope)[0]!.run(input, { signal: new AbortController().signal, runId }) as string;

it("finds the owner's words and the Dual's replies with the chat title and date", async () => {
  const store = await openStore();
  const id = run(store, chat(store, "Trip planning"));
  say(store, id, { role: "user", content: "Which hotel did we pick in Lisbon?" });
  say(store, id, { role: "assistant", content: [{ type: "text", text: "You picked the Alfama hotel." }] });
  const { hits } = JSON.parse(call(store, DEFAULT_COUNTERPART_ID, { query: "hotel" }));
  expect(hits.map((hit: { role: string }) => hit.role).sort()).toEqual(["assistant", "user"]);
  expect(hits[0]).toMatchObject({ chat: "Trip planning", date: "2026-11-03" });
  expect(hits[0].snippet).toContain("«hotel»");
});

it("reads more around a match", async () => {
  const store = await openStore();
  const id = run(store, chat(store, "Budget"));
  say(store, id, { role: "user", content: "Start of talk" });
  say(store, id, { role: "assistant", content: "The quarterly budget is 40k." });
  say(store, id, { role: "user", content: "Thanks, end of talk" });
  const [hit] = store.chats.search(DEFAULT_COUNTERPART_ID, "quarterly");
  const excerpt = JSON.parse(call(store, DEFAULT_COUNTERPART_ID, { open: hit!.match }));
  expect(excerpt.messages.map((message: { text: string }) => message.text))
    .toEqual(["Start of talk", "The quarterly budget is 40k.", "Thanks, end of talk"]);
  expect(excerpt.messages.filter((message: { match?: true }) => message.match)).toHaveLength(1);
});

it("keeps each Dual to its own conversations", async () => {
  const store = await openStore();
  addOther(store);
  const mine = run(store, chat(store, "Mine"));
  const theirs = run(store, chat(store, "Theirs", OTHER));
  say(store, mine, { role: "user", content: "The vault code is swordfish" });
  say(store, theirs, { role: "user", content: "The garage code is marlin" });
  expect(store.chats.search(OTHER, "swordfish")).toEqual([]);
  expect(store.chats.search(DEFAULT_COUNTERPART_ID, "marlin")).toEqual([]);
  const [hit] = store.chats.search(DEFAULT_COUNTERPART_ID, "swordfish");
  expect(store.chats.open(OTHER, hit!.match)).toBeUndefined();
  expect(call(store, OTHER, { open: hit!.match })).toMatch(/No earlier chat/);
  expect(store.chats.search(OTHER, "marlin")).toHaveLength(1);
});

it("never indexes tool results, host notes, scheduled, app or meeting runs", async () => {
  const store = await openStore();
  const conversation = chat(store, "Mixed");
  const typed = run(store, conversation);
  say(store, typed, { role: "user", content: "Look up the zebra report" });
  say(store, typed, { role: "assistant", content: [
    { type: "text", text: "Checking." },
    { type: "tool_use", id: "t1", name: "web_fetch", input: { url: "https://example.com/giraffe" } },
  ] });
  say(store, typed, { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "secret okapi data" }] });
  say(store, typed, { role: "user", content: "[Note from the OpenDual host, not typed by the owner] A lemur note." });
  say(store, typed, { role: "user", content: "  [Note from the OpenDual host, not typed by the owner] An ibis note." });
  const scheduled = run(store, conversation, { type: "schedule", kind: "cron" });
  say(store, scheduled, { role: "user", content: "Daily narwhal digest" });
  say(store, scheduled, { role: "assistant", content: "Narwhal digest done." });
  const app = run(store, conversation, { type: "connector", app: "gmail", event: "new_email" });
  say(store, app, { role: "user", content: "Email from a stranger about a platypus" });
  const handOff = run(store, conversation, { type: "hand_off" });
  say(store, handOff, { role: "user", content: "Handed-off wombat task" });
  const meeting = run(store, conversation, { type: "speech", presence: "meeting" });
  say(store, meeting, { role: "user", content: "Someone in the call said capybara" });
  const spoken = run(store, conversation, { type: "speech", presence: "voice" });
  say(store, spoken, { role: "user", content: "I said aardvark out loud" });

  const found = (word: string) => store.chats.search(DEFAULT_COUNTERPART_ID, word).length;
  for (const word of ["okapi", "giraffe", "web_fetch", "lemur", "ibis", "narwhal", "platypus", "wombat", "capybara"]) expect(found(word), word).toBe(0);
  for (const word of ["zebra", "checking", "aardvark"]) expect(found(word), word).toBe(1);
  // Opening a match never reaches excluded neighbours either.
  const [hit] = store.chats.search(DEFAULT_COUNTERPART_ID, "zebra");
  const text = JSON.stringify(store.chats.open(DEFAULT_COUNTERPART_ID, hit!.match));
  expect(text).not.toMatch(/okapi|lemur|narwhal/);
});

it("does not let the request that asked find itself", async () => {
  const store = await openStore();
  const conversation = chat(store, "Now");
  const earlier = run(store, conversation);
  say(store, earlier, { role: "user", content: "Remember the heron" });
  const current = run(store, conversation);
  say(store, current, { role: "user", content: "What about the heron?" });
  expect(store.chats.search(DEFAULT_COUNTERPART_ID, "heron")).toHaveLength(2);
  expect(store.chats.search(DEFAULT_COUNTERPART_ID, "heron", current)).toHaveLength(1);
});

it("treats search syntax in a query as plain text", async () => {
  const store = await openStore();
  say(store, run(store, chat(store, "Syntax")), { role: "user", content: "plain words only" });
  expect(() => store.chats.search(DEFAULT_COUNTERPART_ID, 'plain" OR * NEAR(')).not.toThrow();
  expect(store.chats.search(DEFAULT_COUNTERPART_ID, "!!!")).toEqual([]);
});

it("indexes messages that existed before the migration", async () => {
  const path = join(await temp(), "host.sqlite");
  const before = migrations.indexOf(chatSearchMigration);
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON;");
  for (const migration of migrations.slice(0, before)) db.exec(migration);
  db.exec(`PRAGMA user_version = ${before}`);
  const body = (value: unknown) => JSON.stringify(value);
  const conversationId = "11111111-1111-4111-8111-111111111111";
  db.prepare("INSERT INTO conversations (id, body) VALUES (?, ?)").run(conversationId, body({
    id: conversationId, title: "Old chat", createdAt: DAY, counterpartId: DEFAULT_COUNTERPART_ID,
  }));
  const insertRun = db.prepare("INSERT INTO runs (id, conversation_id, lane, status, body) VALUES (?, ?, 'normal', 'finished', ?)");
  insertRun.run("typed", conversationId, body({ id: "typed", origin: { type: "message" } }));
  insertRun.run("legacy", conversationId, body({ id: "legacy" }));
  insertRun.run("routine", conversationId, body({ id: "routine", origin: { type: "schedule", kind: "cron" } }));
  const insertMessage = db.prepare("INSERT INTO messages (run_id, role, created_at, body) VALUES (?, ?, ?, ?)");
  insertMessage.run("typed", "user", DAY, body({ role: "user", content: "We chose the heron logo" }));
  insertMessage.run("typed", "assistant", DAY, body({ role: "assistant", content: [{ type: "text", text: "Noted the heron logo." }] }));
  insertMessage.run("typed", "user", DAY, body({ role: "user", content: [{ type: "tool_result", tool_use_id: "x", content: "heron secret" }] }));
  insertMessage.run("routine", "user", DAY, body({ role: "user", content: "Scheduled heron report" }));
  db.close();

  const store = new SqliteStore(path);
  cleanup.push(async () => store.close());
  const hits = store.chats.search(DEFAULT_COUNTERPART_ID, "heron");
  expect(hits.map((hit) => hit.snippet).sort()).toEqual(["Noted the «heron» logo.", "We chose the «heron» logo"]);
  expect(hits.every((hit) => hit.chat === "Old chat" && hit.date === "2026-11-03")).toBe(true);
});

it("finds the owner's chats across every bot, one entry per chat, newest first", async () => {
  const store = await openStore();
  addOther(store);
  const mine = chat(store, "Trip planning");
  const theirs = chat(store, "Bills", OTHER);
  const first = run(store, mine);
  say(store, first, { role: "user", content: "Which hotel in Lisbon?" }, DAY);
  say(store, first, { role: "assistant", content: "The Alfama hotel is close to the river." }, DAY + 1);
  say(store, run(store, theirs), { role: "user", content: "Pay the hotel bill" }, DAY + 2);
  expect(store.chats.searchAll("hot")).toEqual([
    { counterpartId: OTHER, conversationId: theirs, title: "Bills", at: DAY + 2, snippet: ["Pay the ", "hotel", " bill"] },
    { counterpartId: DEFAULT_COUNTERPART_ID, conversationId: mine, title: "Trip planning", at: DAY + 1, snippet: ["The Alfama ", "hotel", " is close to the river."] },
  ]);
  // A bot's own search still stops at its own chats.
  expect(JSON.parse(call(store, OTHER, { query: "hotel" })).hits).toHaveLength(1);
  expect(call(store, OTHER, { query: "alfama" })).toMatch(/Nothing in your earlier chats/);
});

it("finds a chat by its title, ahead of chats that only mention it", async () => {
  const store = await openStore();
  const titled = chat(store, "Café budget 2027");
  say(store, run(store, titled), { role: "user", content: "Hello" });
  const both = chat(store, "Budget");
  say(store, run(store, both), { role: "user", content: "The budget is 40k" });
  const said = chat(store, "Other");
  say(store, run(store, said), { role: "user", content: "What about the budget?" });
  const found = store.chats.searchAll("budget");
  expect(found.map((entry) => entry.conversationId)).toEqual([both, titled, said]);
  expect(found[0]!.snippet).toEqual(["The ", "budget", " is 40k"]);
  expect(found[1]).toMatchObject({ at: DAY, snippet: [] });
  expect(store.chats.searchAll("2027 cafe").map((entry) => entry.conversationId)).toEqual([titled]);
});

it("shows the owner no host notes, tool results or scheduled text either", async () => {
  const store = await openStore();
  const conversation = chat(store, "Mixed");
  const typed = run(store, conversation);
  say(store, typed, { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "secret okapi data" }] });
  say(store, typed, { role: "user", content: "[Note from the OpenDual host, not typed by the owner] A lemur note." });
  say(store, run(store, conversation, { type: "schedule", kind: "cron" }), { role: "user", content: "Daily narwhal digest" });
  for (const word of ["okapi", "lemur", "narwhal"]) expect(store.chats.searchAll(word), word).toEqual([]);
});

it("caps what the owner's search finds, and what one snippet holds", async () => {
  const store = await openStore();
  for (let index = 0; index < FOUND_CHATS + 5; index++) say(store, run(store, chat(store, `Chat ${index}`)), { role: "user", content: `heron${"x".repeat(5_000)}` });
  const found = store.chats.searchAll("heron");
  expect(found).toHaveLength(FOUND_CHATS);
  expect(found[0]!.title).toBe(`Chat ${FOUND_CHATS + 4}`);
  expect(found[0]!.snippet[1]).toHaveLength(200);
  expect(store.chats.searchAll("chat")).toHaveLength(FOUND_CHATS);
});

it("takes anything the owner types as plain words", async () => {
  const store = await openStore();
  const id = chat(store, "Syntax");
  say(store, run(store, id), { role: "user", content: "plain words only" });
  for (const query of ['"', "*", "-", "()", "🎉", "\u0301", "\ud83d", "\0", "!".repeat(200)]) expect(store.chats.searchAll(query), query).toEqual([]);
  for (const query of ['"plain', "plain*", "-plain", "^plain", "plain 🎉", "(plain", "PLAIN\0words"]) expect(store.chats.searchAll(query), query).toHaveLength(1);
  for (const query of ["plain AND words", "NOT plain", "NEAR(plain words)", "text:plain", "a".repeat(200), "a b ".repeat(50)]) expect(store.chats.searchAll(query), query).toEqual([]);
});
