import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ProviderError } from "@opendual/core/types";
import { settingsSchema } from "@opendual/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { embedderFor } from "../src/host.ts";
import { MAX_FACTS, MEETING_PREP_MS, meetingPrepText, memoryIndexer, memoryTools, prepareMeeting, type Embedder, type QueryVector } from "../src/memory.ts";
import { migrations } from "../src/migrations.ts";
import { searchMigration } from "../src/search-migration.ts";
import { SqliteStore } from "../src/sqlite-store.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0)) await step();
});

async function storeWithConversation() {
  const dir = await mkdtemp(join(tmpdir(), "opendual-memory-"));
  const store = new SqliteStore(join(dir, "host.sqlite"));
  cleanup.push(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  return { store };
}

it("caps saved facts and forgets one by its exact text", async () => {
  const { store } = await storeWithConversation();
  store.memory.remember("Prefers tea");
  expect(store.memory.forget("prefers   TEA")).toBe(true);
  expect(store.memory.recall("tea")).toEqual([]);
  for (let index = 0; index < MAX_FACTS; index++) store.memory.remember(`fact ${index}`);
  expect(() => store.memory.remember("one more")).toThrow(/Forget some/);
});

/** A stand-in embedding model: one dimension per topic, so texts about the same topic land close together. */
const topics = [["milk", "oat", "latte", "coffee", "drink", "beverage"], ["dog", "puppy", "pet", "walk"], ["invoice", "budget", "money"]];
function topicEmbedder(model = "topics") {
  const calls: string[][] = [];
  const embedder: Embedder = {
    model,
    embed: async (texts) => {
      calls.push([...texts]);
      return texts.map((text) => {
        const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
        const vector = Float32Array.from(topics, (topic) => words.filter((word) => topic.includes(word)).length + 0.01);
        const length = Math.hypot(...vector);
        return vector.map((value) => value / length);
      });
    },
  };
  return { embedder, calls };
}

const facts = (store: SqliteStore, query: string, semantic?: QueryVector) =>
  store.memory.recall(query, semantic).flatMap(({ kind, text }) => kind === "fact" ? [text] : []);

it("finds facts by keyword prefix, ranked, and treats search syntax in the query as text", async () => {
  const { store } = await storeWithConversation();
  store.memory.remember("Works on Project Atlas");
  store.memory.remember("Takes oat milk in coffee");
  store.memory.remember("Café visits on Fridays");
  expect(facts(store, "proj")).toEqual(["Works on Project Atlas"]);
  // A Devanagari word is one search word, not its letters: "कल तक" shares letters with "किताब" but not the word.
  store.memory.remember("मुझे किताब पसंद है");
  store.memory.remember("कल तक");
  expect(facts(store, "किताब")).toEqual(["मुझे किताब पसंद है"]);
  expect(facts(store, "OAT coffee")).toEqual(["Takes oat milk in coffee"]);
  expect(facts(store, "cafe")).toEqual(["Café visits on Fridays"]);
  expect(facts(store, "\"atlas\" OR * NEAR(")).toEqual(["Works on Project Atlas"]);
  expect(facts(store, "!!!")).toEqual([]);
});

it("embeds facts in the background and recalls them by meaning, falling back to keywords for the rest", async () => {
  const { store } = await storeWithConversation();
  const { embedder } = topicEmbedder();
  store.memory.remember("Takes oat milk");
  store.memory.remember("Has a puppy named Rex");
  // Before anything is embedded, a query by meaning finds nothing, and a keyword still works.
  const beverage = await embedder.embed(["beverage"], AbortSignal.timeout(1_000));
  expect(facts(store, "beverage", { model: embedder.model, vector: beverage[0]! })).toEqual([]);
  expect(facts(store, "puppy", { model: embedder.model, vector: beverage[0]! })).toEqual(["Has a puppy named Rex"]);

  const indexer = memoryIndexer(store.memory, () => embedder);
  cleanup.push(async () => indexer.close());
  indexer.kick();
  await vi.waitFor(() => expect(store.memory.unembedded(embedder.model, 10)).toEqual([]));
  // Only what is close in meaning comes back: the puppy is not a beverage.
  expect(facts(store, "beverage", { model: embedder.model, vector: beverage[0]! })).toEqual(["Takes oat milk"]);
  // Remembering again embeds the new fact without another kick.
  store.memory.remember("Approves the budget on Mondays");
  await vi.waitFor(() => expect(store.memory.unembedded(embedder.model, 10)).toEqual([]));
  const money = await embedder.embed(["money"], AbortSignal.timeout(1_000));
  expect(facts(store, "money", { model: embedder.model, vector: money[0]! })[0]).toBe("Approves the budget on Mondays");
  // Vectors from another model are never compared: everything is due again for it.
  expect(store.memory.unembedded("other", 10)).toHaveLength(3);
});

it("prepares a meeting from memories close to it in meaning, leaving unrelated ones out", async () => {
  const { store } = await storeWithConversation();
  const conversation = { id: randomUUID(), title: "T", createdAt: 0 };
  store.createConversation(conversation);
  const { embedder } = topicEmbedder();
  for (const fact of ["Takes oat milk", "Has a puppy named Rex", "Owns the money for Q3"]) store.memory.remember(fact);
  const indexer = memoryIndexer(store.memory, () => embedder);
  cleanup.push(async () => indexer.close());
  indexer.kick();
  await vi.waitFor(() => expect(store.memory.unembedded(embedder.model, 10)).toEqual([]));
  const meeting = { title: "Budget review", startsAt: 10_000, participants: ["Money team"] };
  expect(await prepareMeeting(store.memory, embedder, conversation.id, meeting, AbortSignal.timeout(1_000), 0))
    .toBe("Prepared for \"Budget review\" with Money team: 1 note from memory.");
  expect(store.memory.meetingPrep(conversation.id)?.notes).toEqual([{ kind: "fact", text: "Owns the money for Q3" }]);
});

it("indexes conversation summaries, and retries embedding after a failure", async () => {
  const { store } = await storeWithConversation();
  const conversation = { id: randomUUID(), title: "T", createdAt: 0 };
  store.createConversation(conversation);
  const run = { id: randomUUID(), conversationId: conversation.id, status: "finished" as const, lane: "normal" as const, origin: { type: "message" as const },
    createdAt: 0, startedAt: 0, finishedAt: 1, outcome: "done" as const, error: null };
  store.saveRun(run);
  store.memory.saveCompaction({ throughRunId: run.id, summary: "The owner chose the blue invoice template." });
  expect(store.memory.recall("template")).toEqual([{ kind: "summary", text: "The owner chose the blue invoice template." }]);

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  cleanup.push(async () => { vi.useRealTimers(); });
  const { embedder } = topicEmbedder();
  let fail = true;
  const flaky: Embedder = { model: embedder.model, embed: async (texts, signal) => {
    if (fail) throw new Error("server down");
    return embedder.embed(texts, signal);
  } };
  const indexer = memoryIndexer(store.memory, () => flaky);
  cleanup.push(async () => indexer.close());
  indexer.kick();
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
  expect(store.memory.unembedded(embedder.model, 10)).toHaveLength(1);
  fail = false;
  await vi.advanceTimersByTimeAsync(60_000);
  await vi.waitFor(() => expect(store.memory.unembedded(embedder.model, 10)).toEqual([]));
});

it("answers recall by keyword when embeddings are off or the server fails, and by meaning when it answers", async () => {
  const { store } = await storeWithConversation();
  store.memory.remember("Takes oat milk");
  const { embedder } = topicEmbedder();
  const indexer = memoryIndexer(store.memory, () => embedder);
  cleanup.push(async () => indexer.close());
  indexer.kick();
  await vi.waitFor(() => expect(store.memory.unembedded(embedder.model, 10)).toEqual([]));
  const recall = (current: Embedder | undefined) => memoryTools(store.memory, () => current).find((tool) => tool.name === "recall")!;
  const ask = async (current: Embedder | undefined, query: string) =>
    JSON.parse(String(await recall(current).run({ query }, { signal: AbortSignal.timeout(1_000) }))) as unknown;
  expect(await ask(undefined, "beverage")).toEqual({ searched: "keywords", facts: [], summaries: [] });
  expect(await ask({ model: embedder.model, embed: async () => { throw new Error("down"); } }, "milk"))
    .toEqual({ searched: "keywords", facts: ["Takes oat milk"], summaries: [] });
  expect(await ask(embedder, "beverage")).toEqual({ searched: "meaning and keywords", facts: ["Takes oat milk"], summaries: [] });
});

it("indexes facts and summaries saved before search existed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "opendual-search-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "host.sqlite");
  const db = new DatabaseSync(path);
  const searchIndex = migrations.indexOf(searchMigration);
  for (const migration of migrations.slice(0, searchIndex)) db.exec(migration);
  db.exec(`PRAGMA user_version = ${searchIndex}`);
  db.prepare("INSERT INTO memory_facts (search_text, fact) VALUES ('prefers window seats', 'Prefers window seats')").run();
  db.prepare("INSERT INTO conversations (id, body) VALUES ('c', '{}')").run();
  db.prepare("INSERT INTO runs (id, conversation_id, status, body) VALUES ('r', 'c', 'finished', '{}')").run();
  db.prepare("INSERT INTO history_compactions (through_run_id, body) VALUES ('r', ?)").run(JSON.stringify({ throughRunId: "r", summary: "Booked the Lisbon trip." }));
  db.close();

  const store = new SqliteStore(path);
  try {
    expect(store.memory.recall("window")).toEqual([{ kind: "fact", text: "Prefers window seats" }]);
    expect(store.memory.recall("lisbon")).toEqual([{ kind: "summary", text: "Booked the Lisbon trip." }]);
    expect(store.memory.forget("Prefers window seats")).toBe(true);
    expect(store.memory.recall("window")).toEqual([]);
  } finally {
    store.close();
  }
});

it("needs a named embeddings server, and keys its vectors by the whole server URL", () => {
  const base = { model: "m", effort: "low", policy: { classes: { read: "allow", write: "ask", external: "ask", commitment: "ask" }, approvalTimeoutMs: 1_000 } };
  expect(settingsSchema.safeParse({ ...base, embeddings: { model: "nomic-embed-text" } }).success).toBe(false);
  expect(embedderFor(undefined)).toBeUndefined();
  const settings = (baseUrl: string) => settingsSchema.parse({ ...base, embeddings: { baseUrl, model: "nomic-embed-text" } });
  const openai = embedderFor(settings("http://proxy.test/openai/v1/"), {})!;
  const ollama = embedderFor(settings("http://proxy.test/ollama/v1"), {})!;
  expect(openai.model).toBe("nomic-embed-text @ http://proxy.test/openai/v1");
  expect(ollama.model).not.toBe(openai.model);
});

it("marks only texts the server refuses, and retries every row when the server is down or busy", async () => {
  const { store } = await storeWithConversation();
  const { embedder } = topicEmbedder();
  let mode: "down" | "busy" | "picky" = "down";
  let calls = 0;
  const picky: Embedder = {
    model: embedder.model,
    embed: async (texts, signal) => {
      calls += 1;
      if (mode === "down") throw new Error("503: overloaded, key sk-secret");
      if (texts.some((text) => text.includes("refused"))) {
        throw mode === "busy" ? new Error("429: slow down") : new ProviderError("400: input too long", false, 400);
      }
      return embedder.embed(texts, signal);
    },
  };
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  cleanup.push(async () => warn.mockRestore());
  for (const fact of ["Takes oat milk", "This one is refused", "Has a puppy"]) store.memory.remember(fact);
  const indexer = memoryIndexer(store.memory, () => picky, (text) => text.replaceAll("sk-secret", "[redacted]"));
  cleanup.push(async () => indexer.close());
  indexer.kick();
  // Down: one try for the batch, nothing marked, and the log is redacted.
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
  expect(calls).toBe(1);
  expect(warn.mock.calls[0]![0]).toContain("[redacted]");
  expect(store.memory.unembedded(picky.model, 10)).toHaveLength(3);
  // Busy on one text: still nothing marked, so a rate limit never drops a row from search by meaning.
  mode = "busy";
  indexer.kick();
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
  expect(store.memory.unembedded(picky.model, 10)).toHaveLength(3);
  // Refused: the others are embedded, the refused one is marked and found by keyword only.
  mode = "picky";
  indexer.kick();
  await vi.waitFor(() => expect(store.memory.unembedded(picky.model, 10)).toEqual([]));
  const [beverage] = await embedder.embed(["beverage"], AbortSignal.timeout(1_000));
  expect(facts(store, "beverage", { model: picky.model, vector: beverage! })).toEqual(["Takes oat milk"]);
  expect(facts(store, "refused")).toEqual(["This one is refused"]);
  // A refused text on its own is marked too, instead of retrying every minute.
  store.memory.remember("Another refused one");
  await vi.waitFor(() => expect(store.memory.unembedded(picky.model, 10)).toEqual([]));
});

it("embeds a meeting's queries in one call, and never lets a late prep replace a later meeting's", async () => {
  const { store } = await storeWithConversation();
  const conversation = { id: randomUUID(), title: "T", createdAt: 0 };
  store.createConversation(conversation);
  const { embedder, calls } = topicEmbedder();
  const signal = AbortSignal.timeout(1_000);
  const later = { title: "Budget review", startsAt: 20_000, participants: ["Sam", "Ana"] };
  await prepareMeeting(store.memory, embedder, conversation.id, later, signal, 0);
  expect(calls).toEqual([["Budget review", "Sam", "Ana"]]);
  const earlier = { title: "Standup", startsAt: 10_000, participants: [] };
  expect(await prepareMeeting(store.memory, embedder, conversation.id, earlier, signal, 0)).toMatch(/not prepared/);
  expect(store.memory.meetingPrep(conversation.id)?.meeting).toEqual(later);
  // Once the later meeting's prep has run out, any meeting still ahead may take its place.
  const next = { title: "Retro", startsAt: 20_000 + MEETING_PREP_MS + 10_000, participants: [] };
  const old = { title: "Old", startsAt: 0, participants: [] };
  expect(await prepareMeeting(store.memory, undefined, conversation.id, old, signal, 20_000 + MEETING_PREP_MS + 1)).toMatch(/not prepared/);
  await prepareMeeting(store.memory, undefined, conversation.id, next, signal, 20_000 + MEETING_PREP_MS + 1);
  expect(store.memory.meetingPrep(conversation.id)?.meeting).toEqual(next);
});

it("takes a forgotten fact out of meeting preps that copied it", async () => {
  const { store } = await storeWithConversation();
  const conversation = { id: randomUUID(), title: "T", createdAt: 0 };
  store.createConversation(conversation);
  store.memory.remember("Sam owns the budget");
  store.memory.remember("Sam prefers mornings");
  await prepareMeeting(store.memory, undefined, conversation.id, { title: "Sync", startsAt: 10_000, participants: ["Sam"] }, AbortSignal.timeout(1_000), 0);
  expect(store.memory.meetingPrep(conversation.id)?.notes).toHaveLength(2);
  expect(store.memory.forget("sam owns the budget")).toBe(true);
  expect(store.memory.meetingPrep(conversation.id)?.notes).toEqual([{ kind: "fact", text: "Sam prefers mornings" }]);
});

it("reads a damaged meeting prep as none, and lets a moved meeting replace its own prep", async () => {
  const { store } = await storeWithConversation();
  const conversation = { id: randomUUID(), title: "T", createdAt: 0 };
  store.createConversation(conversation);
  const signal = AbortSignal.timeout(1_000);
  await prepareMeeting(store.memory, undefined, conversation.id, { title: "Review", startsAt: 20_000, participants: [] }, signal, 0);
  const moved = { title: "Review", startsAt: 10_000, participants: [] };
  await prepareMeeting(store.memory, undefined, conversation.id, moved, signal, 0);
  expect(store.memory.meetingPrep(conversation.id)?.meeting).toEqual(moved);
  store.memory.saveMeetingPrep(conversation.id, { meeting: null } as never);
  expect(store.memory.meetingPrep(conversation.id)).toBeUndefined();
  expect(meetingPrepText(store.memory, conversation.id, 0)).toBeUndefined();
  store.memory.remember("A fact");
  expect(store.memory.forget("A fact")).toBe(true);
});
