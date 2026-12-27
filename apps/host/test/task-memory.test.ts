// What the model still knows about a long task after summaries, a pause and a Continue.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgent } from "@opendual/core/loop";
import { defineTool } from "@opendual/core/tools";
import { ProviderError, type Message, type MessageParam, type Provider, type TurnRequest } from "@opendual/core/types";
import { CONTINUE_TEXT, DEFAULT_COUNTERPART_ID, type Run } from "@opendual/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { chatSummarizer, IDLE_SUMMARY_MS } from "../src/background-memory.ts";
import { defaultSettings } from "../src/host.ts";
import { compactedHistory, HISTORY_CHARS } from "../src/memory.ts";
import { SqliteStore } from "../src/sqlite-store.ts";

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "opendual-task-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const store = new SqliteStore(join(dir, "host.sqlite"));
  cleanup.push(() => store.close());
  store.createConversation({ id: "chat", title: "Task", createdAt: 1, counterpartId: DEFAULT_COUNTERPART_ID });
  const save = (id: string, status: Run["status"] = "running", conversationId = "chat") => store.saveRun({
    id, conversationId, status, lane: "normal", origin: { type: "message" }, createdAt: 1, startedAt: 1,
    finishedAt: status === "finished" ? 2 : null, outcome: status === "finished" ? "budget" : null, error: null,
  });
  const begin = (id: string, content: Extract<MessageParam, { role: "user" }>["content"], conversationId = "chat") => {
    save(id, "running", conversationId);
    store.appendMessage(id, 1, { role: "user", content });
  };
  /** About 100k characters of finished steps. */
  const work = (id: string, rounds = 1) => {
    for (let n = 0; n < rounds * 10; n++) {
      store.appendMessage(id, 1, { role: "assistant", content: [{ type: "tool_use", id: `${id}-${n}`, name: "read", input: {} }] } as MessageParam);
      store.appendMessage(id, 1, { role: "user", content: [{ type: "tool_result", tool_use_id: `${id}-${n}`, content: "x".repeat(10_000) }] });
    }
  };
  const seen: TurnRequest[] = [];
  const provider: Provider = { id: "fake", turn: async (request) => {
    seen.push(request);
    return { id: "m", type: "message", role: "assistant", model: "fake", content: [{ type: "text", text: "Sent rows 1 to 3." }],
      stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Message;
  } };
  const history = async (id: string) => JSON.stringify(await compactedHistory(store, id, provider,
    { system: "s", tools: [], signal: new AbortController().signal, spend: () => {} }));
  return { store, save, begin, work, provider, seen, history };
}

const request: Extract<MessageParam, { role: "user" }>["content"] = [
  { type: "text", text: "Email each row." },
  { type: "document", title: "rows.csv", source: { type: "text", media_type: "text/plain", data: "ana@example.com" } },
];

it("keeps the owner's request and file through a pause, Continue and further summaries", async () => {
  const app = await setup();
  app.begin("a", request);
  app.work("a", 3);
  expect(await app.history("a")).toContain("ana@example.com");
  expect(app.seen).toHaveLength(1);
  app.work("a", 2);
  app.save("a", "finished");

  // Two presses, because the first one never reached the model.
  app.begin("b", CONTINUE_TEXT);
  app.save("b", "finished");
  app.begin("c", CONTINUE_TEXT);
  for (const rounds of [0, 3, 3]) {
    app.work("c", rounds);
    const text = await app.history("c");
    expect(text).toContain("Email each row.");
    expect(text).toContain("ana@example.com");
    expect(text.length).toBeLessThan(HISTORY_CHARS * 1.1);
    expect(text.split(CONTINUE_TEXT)).toHaveLength(2);
  }
  expect(await app.history("c")).toContain("do not repeat finished work");
});

it("does not tell the next message to carry on with a task the owner stopped", async () => {
  const app = await setup();
  app.begin("a", request);
  app.work("a", 3);
  await app.history("a");
  app.save("a", "finished");
  app.begin("b", "What time is it?");
  const text = await app.history("b");
  expect(text).toContain("Only go on with it if the owner asks");
  expect(text).not.toContain("Carry on from where");
});

it("summarizes a chat with a long task within bounds, and one failing chat does not hold up the rest", async () => {
  const app = await setup();
  app.store.createConversation({ id: "older", title: "Older", createdAt: 1, counterpartId: DEFAULT_COUNTERPART_ID });
  app.begin("small", "Plan Lisbon", "older");
  app.store.appendMessage("small", 1, { role: "assistant", content: [{ type: "text", text: "Planned.", citations: null }] });
  app.save("small", "finished", "older");
  app.begin("a", request);
  app.work("a", 3);
  await app.history("a");
  app.work("a", 6);
  app.save("a", "finished");
  app.seen.length = 0;

  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  cleanup.push(() => warned.mockRestore());
  let time = IDLE_SUMMARY_MS + 10;
  let fail = true;
  const summarizer = chatSummarizer({
    store: app.store, now: () => time, settings: () => defaultSettings({ OPENDUAL_PROVIDER: "anthropic", OPENDUAL_MODEL: "m" }),
    provider: () => ({ id: "fake", turn: (turn) => {
      const long = JSON.stringify(turn.messages).includes("Sent rows 1 to 3.");
      if (!long || !fail) return app.provider.turn(turn);
      app.seen.push(turn);
      return Promise.reject(new Error("too long"));
    } }),
  });
  cleanup.push(() => summarizer.close());
  await summarizer.kick();
  await summarizer.kick();
  expect(app.seen).toHaveLength(2);
  for (const turn of app.seen) expect(JSON.stringify(turn.messages).length).toBeLessThan(HISTORY_CHARS * 1.2);
  fail = false;
  time += 61 * 60_000;
  await summarizer.kick();
  await summarizer.kick();
  expect(app.seen).toHaveLength(3);
});

/** A model with little room: it refuses what does not fit, the summary requests too. */
function smallModel(room: number, answer: (request: TurnRequest) => Array<Record<string, unknown>> = () => [{ type: "text", text: "Hello." }], summarizes = true) {
  const taken: TurnRequest[] = [];
  const summaries: string[] = [];
  let refused = 0;
  const provider: Provider = { id: "small", turn: async (request) => {
    const size = JSON.stringify([request.system, request.messages]).length;
    if (size > room) {
      refused++;
      throw new ProviderError(`400: prompt is too long: ${size} tokens > ${room} maximum`, false);
    }
    const summary = request.system.startsWith("Summarize");
    if (summary && !summarizes) throw new Error("no answer");
    if (summary) summaries.push(JSON.stringify(request.messages));
    else taken.push({ ...request, messages: [...request.messages] });
    const content = summary ? [{ type: "text", text: `Summary ${summaries.length}.` }] : answer(request);
    return { id: "m", type: "message", role: "assistant", model: "small", content, stop_reason: content.some(({ type }) => type === "tool_use") ? "tool_use" : "end_turn",
      stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Message;
  } };
  return { provider, taken, summaries, refused: () => refused };
}

const readAll = defineTool({ name: "read", description: "Reads", actionClass: "read", input: z.object({ n: z.number() }), run: ({ n }) => `Email ${n}: ${"y".repeat(15_000)}` });

const send = async (app: Awaited<ReturnType<typeof setup>>, id: string, text: string, provider: Provider) => {
  app.begin(id, text);
  const result = await runAgent({
    runId: id, provider, system: "s", tools: [readAll], history: (request) => compactedHistory(app.store, id, provider, request),
    onMessage: (message) => app.store.appendMessage(id, 1, message),
  });
  app.save(id, "finished");
  return result;
};

it("keeps a long chat going on a model with little room", async () => {
  const app = await setup();
  app.begin("a", request);
  app.store.appendMessage("a", 1, { role: "assistant", content: [{ type: "text", text: "First fact.", citations: null }] });
  app.work("a", 1);
  app.store.appendMessage("a", 1, { role: "assistant", content: [{ type: "text", text: "Last fact.", citations: null }] });
  app.save("a", "finished");

  // The chat sat idle first, so it already has a background summary up to the same message.
  app.store.memory.saveChatSummary({ conversationId: "chat", throughRunId: "a", summary: "Idle summary", oneLine: "Idle", updatedAt: 1 });
  const model = smallModel(30_000);
  expect(await send(app, "b", "hello?", model.provider)).toMatchObject({ outcome: "done", text: "Hello." });
  // Nothing was left out of the summary, though it took several requests.
  expect(model.summaries.join()).toContain("First fact.");
  expect(model.summaries.join()).toContain("Last fact.");
  expect(JSON.stringify(model.taken[0]!.messages)).toContain(`Summary ${model.summaries.length}.`);

  const before = [model.refused(), model.summaries.length];
  expect(await send(app, "c", "and now?", model.provider)).toMatchObject({ outcome: "done" });
  expect([model.refused(), model.summaries.length]).toEqual(before);
});

it("cuts long results short when the latest step alone is too long, and keeps them whole in the chat", async () => {
  const app = await setup();
  const model = smallModel(30_000, ({ messages }) => JSON.stringify(messages).includes("tool_result") ? [{ type: "text", text: "Read." }]
    : [1, 2, 3].map((n) => ({ type: "tool_use", id: `t${n}`, name: "read", input: { n } })));
  expect(await send(app, "a", "Read my mail", model.provider)).toMatchObject({ outcome: "done", text: "Read." });
  const seen = JSON.stringify(model.taken.at(-1)!.messages);
  for (const n of [1, 2, 3]) expect(seen).toContain(`Email ${n}:`);
  expect(seen).toContain("cut short to fit this model");
  expect(JSON.stringify(app.store.historyRows("a")).length).toBeGreaterThan(45_000);
});

it("still answers when the chat cannot be summarized", async () => {
  const app = await setup();
  app.begin("a", "Tell me a story");
  app.store.appendMessage("a", 1, { role: "assistant", content: [{ type: "text", text: "z".repeat(60_000), citations: null }] });
  app.save("a", "finished");
  const model = smallModel(30_000, undefined, false);
  expect(await send(app, "b", "hello?", model.provider)).toMatchObject({ outcome: "done", text: "Hello." });
  expect(JSON.stringify(model.taken[0]!.messages)).toContain("left out");
});

it("shortens a chat that was already summarized in the background", async () => {
  const app = await setup();
  app.begin("a", request);
  app.work("a", 3);
  app.save("a", "finished");
  app.store.memory.saveChatSummary({ conversationId: "chat", throughRunId: "a", summary: "Idle summary", oneLine: "Idle", updatedAt: 1 });
  app.begin("b", "What time is it?");
  expect(await app.history("b")).toContain("Sent rows 1 to 3.");
  expect(app.store.memory.latestCompaction("b")).toMatchObject({ throughRunId: "a", summary: "Sent rows 1 to 3." });
});

it("cuts results short before it leaves out a chat it cannot summarize", async () => {
  const app = await setup();
  app.begin("a", "Read my mail");
  app.work("a", 1);
  app.save("a", "finished");
  const model = smallModel(60_000, undefined, false);
  expect(await send(app, "b", "hello?", model.provider)).toMatchObject({ outcome: "done" });
  const seen = JSON.stringify(model.taken[0]!.messages);
  expect(seen).toContain("Read my mail");
  expect(seen).not.toContain("left out");
});

it("never cuts the record of what a continued task has done", async () => {
  const app = await setup();
  app.begin("a", "Email every row");
  app.work("a", 1);
  const last = app.store.historyRows("a").at(-1)!.id;
  app.store.memory.saveRunSummary("a", last, Array.from({ length: 1_200 }, (_, n) => `Sent row ${n}, it went through.`).join("\n"));
  app.save("a", "finished");
  const model = smallModel(30_000, undefined, false);
  expect(await send(app, "b", CONTINUE_TEXT, model.provider)).toMatchObject({ outcome: "provider_error" });
  expect(model.taken).toHaveLength(0);
});

it("summarizes in words when the provider's own way is refused for its length", async () => {
  const app = await setup();
  app.begin("a", "Read my mail");
  app.work("a", 1);
  app.save("a", "finished");
  const model = smallModel(30_000);
  await send(app, "b", "hello?", { ...model.provider, compact: async () => { throw new ProviderError("413: Request too large", false); } });
  expect(JSON.stringify(model.taken[0]!.messages)).toContain(`Summary ${model.summaries.length}.`);
});

it("says so when the record of finished steps had to be cut, however the owner asks to go on", async () => {
  const app = await setup();
  app.begin("a", "Email every row");
  app.work("a", 1);
  app.store.memory.saveRunSummary("a", app.store.historyRows("a").at(-1)!.id, Array.from({ length: 1_200 }, (_, n) => `Sent row ${n}, it went through.`).join("\n"));
  app.save("a", "finished");
  const model = smallModel(30_000, undefined, false);
  expect(await send(app, "b", "Yes, go on with the rest", model.provider)).toMatchObject({ outcome: "done" });
  expect(JSON.stringify(model.taken[0]!.messages)).toContain("Check what is already done before you send");
});
