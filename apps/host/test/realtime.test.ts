import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { handOffMessage } from "@opendual/core/orchestrator";
import { DEFAULT_POLICY } from "@opendual/core/policy";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import { defineTool } from "@opendual/core/tools";
import { runSchema, type Run, type Settings } from "@opendual/protocol";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { startHost } from "../src/host.ts";
import { HISTORY_CHARS, compactedHistory } from "../src/memory.ts";
import { migrations } from "../src/migrations.ts";
import { runManager } from "../src/run-manager.ts";
import { SqliteStore } from "../src/sqlite-store.ts";

vi.mock("../src/run-manager.ts", { spy: true });

const conversation = { id: randomUUID(), title: "Test", createdAt: 0 };
const legacyRun = {
  id: randomUUID(), conversationId: conversation.id, status: "queued" as const,
  createdAt: 0, startedAt: null, finishedAt: null, outcome: null, error: null,
};

it("reuses the host's main and fast providers across lane switches and bounds the cache", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "opendual-provider-cache-"));
  const settings: Settings = {
    provider: "openai-compatible", model: "main", fastModel: "fast", effort: "high",
    codexSandbox: "read-only", policy: DEFAULT_POLICY,
  };
  let host: Awaited<ReturnType<typeof startHost>> | undefined;
  try {
    host = await startHost({ dataDir, port: 0, tools: [], initialSettings: settings });
    // Use the factory the host passes to both runners.
    const { provider } = vi.mocked(runManager).mock.lastCall![0];
    const fast = { ...settings, model: "fast", effort: "low" as const };
    const normalProvider = provider(settings);
    const fastProvider = provider(fast);
    expect(fastProvider).not.toBe(normalProvider);
    expect(provider(settings)).toBe(normalProvider);
    expect(provider(fast)).toBe(fastProvider);

    // A fifth configuration evicts only the least recently used one, so both lanes keep their providers.
    const third = provider({ ...settings, model: "third" });
    provider({ ...settings, model: "fourth" });
    provider(settings);
    provider(fast);
    provider({ ...settings, model: "fifth" });
    expect(provider(settings)).toBe(normalProvider);
    expect(provider(fast)).toBe(fastProvider);
    expect(provider({ ...settings, model: "third" })).not.toBe(third);
  } finally {
    await host?.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("opens a pre-lane database and backfills the queued and running runs as normal", async () => {
  const directory = await mkdtemp(join(tmpdir(), "opendual-lanes-"));
  const path = join(directory, "host.sqlite");
  const running = { ...legacyRun, id: randomUUID(), status: "running", startedAt: 1 };
  try {
    const db = new DatabaseSync(path);
    try {
      for (const migration of migrations.slice(0, 4)) db.exec(migration);
      db.exec("PRAGMA user_version = 4");
      db.prepare("INSERT INTO conversations (id, body) VALUES (?, ?)").run(conversation.id, JSON.stringify(conversation));
      const insert = db.prepare("INSERT INTO runs (id, conversation_id, status, body) VALUES (?, ?, ?, ?)");
      for (const run of [running, legacyRun]) insert.run(run.id, run.conversationId, run.status, JSON.stringify(run));
    } finally {
      db.close();
    }

    const store = new SqliteStore(path);
    try {
      expect(store.unfinishedRuns()).toMatchObject([
        { id: running.id, status: "running", lane: "normal" }, { id: legacyRun.id, status: "queued", lane: "normal" },
      ]);
      expect(store.nextQueuedRun(conversation.id, "normal")).toEqual({ ...legacyRun, lane: "normal", origin: { type: "message" } });
      expect(store.nextQueuedRun(conversation.id, "realtime")).toBeUndefined();
      expect(runSchema.parse(legacyRun).lane).toBe("normal");
      expect(runSchema.parse(legacyRun).origin).toEqual({ type: "message" });
      expect(runSchema.parse({ ...legacyRun, origin: { type: "meeting" } }).origin).toEqual({ type: "message" });
    } finally {
      store.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("opens a database from before run origins and gives each old run the origin it can be shown to have", async () => {
  const directory = await mkdtemp(join(tmpdir(), "opendual-origins-"));
  const path = join(directory, "host.sqlite");
  const commitmentId = randomUUID();
  const runs = {
    scheduled: { ...legacyRun, id: randomUUID(), lane: "normal" },
    followUp: { ...legacyRun, id: randomUUID(), lane: "normal" },
    handedOff: { ...legacyRun, id: randomUUID(), lane: "normal" },
    spoken: { ...legacyRun, id: randomUUID(), lane: "realtime", status: "finished", outcome: "done" },
    typed: { ...legacyRun, id: randomUUID(), lane: "normal" },
  };
  try {
    const db = new DatabaseSync(path);
    try {
      for (const migration of migrations.slice(0, 5)) db.exec(migration);
      db.exec("PRAGMA user_version = 5");
      db.prepare("INSERT INTO conversations (id, body) VALUES (?, ?)").run(conversation.id, JSON.stringify(conversation));
      const insert = db.prepare("INSERT INTO runs (id, conversation_id, lane, status, body) VALUES (?, ?, ?, ?, ?)");
      for (const run of Object.values(runs)) insert.run(run.id, run.conversationId, run.lane, run.status, JSON.stringify(run));
      db.prepare("INSERT INTO commitments (id, conversation_id, run_id, body) VALUES (?, ?, ?, '{}')").run(commitmentId, conversation.id, runs.typed.id);
      const scheduled = db.prepare("INSERT INTO scheduled_runs (run_id, kind, commitment_id) VALUES (?, ?, ?)");
      scheduled.run(runs.scheduled.id, "reminder", null);
      scheduled.run(runs.followUp.id, "follow_up", commitmentId);
      const message = db.prepare("INSERT INTO messages (run_id, role, created_at, body) VALUES (?, 'user', 0, ?)");
      message.run(runs.handedOff.id, JSON.stringify({ role: "user", content: handOffMessage("Compare quotes", "Find the cheaper one") }));
      message.run(runs.typed.id, JSON.stringify({ role: "user", content: "During a live turn, ask me first." }));
    } finally {
      db.close();
    }

    const store = new SqliteStore(path);
    try {
      // Read the stored body, not the parsed one, so the schema's default cannot hide a run the migration missed.
      const origin = (run: { id: string }) => store.getRun(run.id)?.origin;
      expect(origin(runs.scheduled)).toEqual({ type: "schedule", kind: "reminder" });
      expect(origin(runs.followUp)).toEqual({ type: "schedule", kind: "follow_up", commitmentId });
      expect(origin(runs.handedOff)).toEqual({ type: "hand_off" });
      expect(origin(runs.spoken)).toEqual({ type: "speech" });
      expect(origin(runs.typed)).toEqual({ type: "message" });
    } finally {
      store.close();
    }
    const migrated = new DatabaseSync(path);
    try {
      expect(migrated.prepare("SELECT name FROM sqlite_master WHERE name = 'scheduled_runs'").get()).toBeUndefined();
    } finally {
      migrated.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps each tool call beside its result in model history when the lanes overlap", async () => {
  const store = new SqliteStore(":memory:");
  store.createConversation(conversation);
  const result = Promise.withResolvers<string>();
  const inspect = vi.fn(() => result.promise);
  const tool = defineTool({ name: "inspect", description: "Inspect", actionClass: "read", input: z.object({}), run: inspect });
  const normal = scriptedProvider([call({ id: "normal-call", name: "inspect", input: {} }), say("Inspected."), say("Here is the summary.")]);
  const realtime = scriptedProvider([call({ id: "live-call", name: "hand_off", input: { task: "Summarize" } }), say("Quick reply.")]);
  const settings: Settings = {
    provider: "anthropic", model: "main", fastModel: "fast", effort: "high", codexSandbox: "read-only",
    policy: { ...DEFAULT_POLICY, tools: { hand_off: "deny" } },
  };
  const manager = runManager({
    store, settings: () => settings, system: () => "Test", tools: [tool],
    provider: ({ model }) => model === "fast" ? realtime : normal, publish: () => {},
  });
  const finished = (run: Run) => vi.waitFor(() => expect(store.getRun(run.id)).toMatchObject({ status: "finished", outcome: "done" }));
  try {
    const first = manager.submit({ conversationId: conversation.id, origin: { type: "message" }, text: "Inspect the records." })!;
    await vi.waitFor(() => expect(inspect).toHaveBeenCalledOnce());
    const live = manager.submit({ conversationId: conversation.id, origin: { type: "speech" }, text: "Answer live." })!;
    await finished(live);
    expect(store.getRun(first.id)?.status).toBe("running");
    expect(realtime.requests[0]?.messages).toEqual([{ role: "user", content: "Answer live." }]);

    result.resolve("Records inspected");
    await finished(first);
    const next = manager.submit({ conversationId: conversation.id, origin: { type: "message" }, text: "Summarize." })!;
    await finished(next);

    const rows = store.historyRows(next.id);
    expect(rows[2]!.id).toBeGreaterThan(rows[6]!.id);
    const expected = [
      { role: "user", content: "Inspect the records." },
      { role: "assistant", content: [{ type: "tool_use", id: "normal-call" }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "normal-call" }] },
      { role: "assistant", content: [{ type: "text", text: "Inspected." }] },
      { role: "user", content: "Answer live." },
      { role: "assistant", content: [{ type: "tool_use", id: "live-call" }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "live-call" }] },
      { role: "assistant", content: [{ type: "text", text: "Quick reply." }] },
      { role: "user", content: "Summarize." },
    ];
    expect(store.modelHistory(next.id)).toMatchObject([...expected, { role: "assistant", content: [{ text: "Here is the summary." }] }]);
    expect(normal.requests[2]?.messages).toMatchObject(expected);
  } finally {
    await manager.close();
    store.close();
  }
});

it("gives a waiting typed request the voice exchanges that finished before it started", () => {
  const store = new SqliteStore(":memory:");
  try {
    store.createConversation(conversation);
    const typed: Run = { ...legacyRun, id: "typed", lane: "normal", origin: { type: "message" } };
    const correction: Run = { ...legacyRun, id: "correction", lane: "realtime", origin: { type: "speech" }, status: "finished", outcome: "done", startedAt: 2, finishedAt: 3 };
    const tooLate: Run = { ...legacyRun, id: "late", lane: "realtime", origin: { type: "speech" }, status: "finished", outcome: "done", startedAt: 5, finishedAt: 9 };
    store.saveRun(typed);
    store.appendMessage(typed.id, 1, { role: "user", content: "Send the draft to Bob." });
    for (const [run, said, reply] of [[correction, "Don't send it to Bob.", "OK."], [tooLate, "Later.", "Noted."]] as const) {
      store.saveRun(run);
      store.appendMessage(run.id, run.startedAt!, { role: "user", content: said });
      store.appendMessage(run.id, run.finishedAt!, { role: "assistant", content: reply });
    }
    store.saveRun({ ...typed, status: "running", startedAt: 4 });

    expect(store.modelHistory(typed.id)).toEqual([
      { role: "user", content: "Don't send it to Bob." },
      { role: "assistant", content: "OK." },
      { role: "user", content: "Send the draft to Bob." },
    ]);
  } finally {
    store.close();
  }
});

it("compacts the runs queued earlier and keeps a later-queued voice turn as it is", async () => {
  const store = new SqliteStore(":memory:");
  try {
    store.createConversation(conversation);
    const earlier: Run = { ...legacyRun, id: "earlier", lane: "normal", origin: { type: "message" }, status: "finished", outcome: "done", finishedAt: 1 };
    const typed: Run = { ...legacyRun, id: "typed", lane: "normal", origin: { type: "message" }, status: "running", startedAt: 4 };
    const voice: Run = { ...legacyRun, id: "voice", lane: "realtime", origin: { type: "speech" }, status: "finished", outcome: "done", startedAt: 2, finishedAt: 3 };
    store.saveRun(earlier);
    store.appendMessage(earlier.id, 0, { role: "user", content: "History" });
    store.appendMessage(earlier.id, 1, { role: "assistant", content: "x".repeat(HISTORY_CHARS) });
    store.saveRun(typed);
    store.appendMessage(typed.id, 1, { role: "user", content: "Send the draft." });
    store.saveRun(voice);
    store.appendMessage(voice.id, 2, { role: "user", content: "Not to Bob." });
    store.appendMessage(voice.id, 3, { role: "assistant", content: "OK." });

    const provider = scriptedProvider([say("Summary")]);
    const request = { system: "", tools: [], signal: new AbortController().signal, spend: () => {} };
    const history = await compactedHistory(store, typed.id, provider, request);
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]?.messages[0]?.content).not.toContain("Not to Bob.");
    expect(history.slice(1)).toEqual([
      { role: "user", content: "Not to Bob." }, { role: "assistant", content: "OK." }, { role: "user", content: "Send the draft." },
    ]);
    expect(store.memory.latestCompaction("next")).toBeUndefined();
    store.saveRun({ ...legacyRun, id: "next", lane: "normal", origin: { type: "message" } });
    expect(store.memory.latestCompaction("next")?.throughRunId).toBe(earlier.id);
  } finally {
    store.close();
  }
});

it("keeps a compaction cursor from skipping an unfinished earlier run", async () => {
  const store = new SqliteStore(":memory:");
  try {
    store.createConversation(conversation);
    const live: Run = { ...legacyRun, id: "live", lane: "realtime", origin: { type: "speech" }, status: "running", startedAt: 1 };
    const earlier: Run = { ...legacyRun, id: "earlier", lane: "normal", origin: { type: "message" }, status: "finished", outcome: "done", finishedAt: 1 };
    const current: Run = { ...legacyRun, id: "current", lane: "normal", origin: { type: "message" }, status: "running", startedAt: 2 };
    store.saveRun(live);
    store.appendMessage(live.id, 0, { role: "user", content: "Live question." });
    store.saveRun(earlier);
    store.appendMessage(earlier.id, 0, { role: "user", content: "History" });
    store.appendMessage(earlier.id, 1, { role: "assistant", content: "x".repeat(HISTORY_CHARS) });
    store.saveRun(current);
    store.appendMessage(current.id, 2, { role: "user", content: "Summarize." });

    const provider = scriptedProvider([say("Summary")]);
    const request = { system: "", tools: [], signal: new AbortController().signal, spend: () => {} };
    expect(await compactedHistory(store, current.id, provider, request)).toHaveLength(3);
    expect(provider.requests).toHaveLength(0);

    store.appendMessage(live.id, 3, { role: "assistant", content: "Live answer." });
    store.saveRun({ ...live, status: "finished", outcome: "done", finishedAt: 3 });
    await compactedHistory(store, current.id, provider, request);
    expect(provider.requests[0]?.messages[0]?.content).toContain("Live answer.");
  } finally {
    store.close();
  }
});
