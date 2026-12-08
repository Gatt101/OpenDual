import type { Settings } from "@opendual/protocol";
import { expect, it, vi } from "vitest";
import type { Memory } from "../src/orchestrator.ts";
import { codexRunner, type CodexEngine, type CodexRunnerOptions, type EngineProcess } from "../src/runners/codex.ts";
import { settings, setup, typed } from "./orchestrator-fixture.ts";

const codexSettings: Settings = { ...settings, provider: "codex", model: "default" };
type Frame = { id?: number; method?: string; params?: Record<string, unknown> };

/** Codex's app server in memory: answers each request the runner writes. `complete: false` streams "Hel" and hangs. */
function fakeCodex(options: { complete?: boolean; resumeFails?: boolean } = {}) {
  const queue: string[] = [];
  const sent: Frame[] = [];
  const closes: number[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  const end = () => {
    closed = true;
    wake?.();
  };
  const push = (frame: object) => {
    queue.push(JSON.stringify(frame));
    wake?.();
  };
  const delta = (text: string) => ({ method: "item/agentMessage/delta", params: { threadId: "thread1", turnId: "turn1", itemId: "m1", delta: text } });
  const process: EngineProcess = {
    lines: {
      async next() {
        while (!queue.length && !closed) await new Promise<void>((resolve) => { wake = resolve; });
        return queue.length ? { value: queue.shift()!, done: false } : { value: undefined, done: true };
      },
    },
    write(line) {
      const frame = JSON.parse(line) as Frame;
      sent.push(frame);
      if (frame.method === "initialize") push({ id: frame.id, result: {} });
      if (frame.method === "thread/resume") {
        push(options.resumeFails ? { id: frame.id, error: { message: "thread not found" } } : { id: frame.id, result: { thread: { id: "thread1" } } });
      }
      if (frame.method === "thread/start") push({ id: frame.id, result: { thread: { id: "thread1" } } });
      if (frame.method === "turn/start") {
        push({ id: frame.id, result: { turn: { id: "turn1" } } });
        if (options.complete === false) return push(delta("Hel"));
        push(delta("Hello"));
        push({ method: "turn/completed", params: { threadId: "thread1", turn: { id: "turn1", status: "completed" } } });
      }
    },
    error: () => undefined,
    stderr: () => "",
    async close(graceMs) {
      closes.push(graceMs);
      end();
    },
  };
  // Like the host's process, aborting the run's signal ends the output.
  const start = vi.fn<CodexEngine["start"]>(async (signal) => {
    signal.addEventListener("abort", end, { once: true });
    return process;
  });
  return { start, sent, closes };
}

function withCodex(
  codex: ReturnType<typeof fakeCodex>, engine: Partial<CodexEngine> = {}, chosen: Settings = codexSettings,
  runner: Partial<Pick<CodexRunnerOptions, "deadlineMs" | "memory">> = {},
) {
  const threads = new Map<string, string | undefined>();
  let memory: Memory | undefined;
  const engineRunner = codexRunner({
    memory: { transcript: (runId) => memory!.transcript(runId) }, replyStyle: "Be brief.",
    engine: {
      start: codex.start, workspace: undefined, scratch: "/scratch",
      threads: { get: (id) => threads.get(id), save: (id, thread) => threads.set(id, thread) }, ...engine,
    },
    ...runner,
  });
  const app = setup({ engine: engineRunner }, { settings: chosen });
  memory = app.memory;
  return { ...app, threads };
}

it("hands the whole run to the engine process, keeps its thread, and gives it time to save on exit", async () => {
  const codex = fakeCodex();
  const app = withCodex(codex);
  const run = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "What is here?" })!;
  expect(await app.finished(run.id)).toMatchObject({ outcome: "done" });
  expect(app.threads.get("a")).toBe("thread1");
  const turn = codex.sent.find((frame) => frame.method === "turn/start")!;
  expect(turn.params).toMatchObject({ threadId: "thread1", cwd: "/scratch", sandboxPolicy: { type: "readOnly" } });
  expect(JSON.stringify(turn.params)).toContain("System prompt");
  expect(app.messages.at(-1)?.message).toEqual({ role: "assistant", content: [{ type: "text", text: "Hello", citations: null }] });
  expect(app.published.some((event) => event.data.type === "text.delta" && event.data.delta === "Hello")).toBe(true);
  expect(codex.closes).toEqual([250]);
});

it("starts a new thread when Codex no longer has the saved one", async () => {
  const codex = fakeCodex({ resumeFails: true });
  const app = withCodex(codex);
  app.threads.set("a", "lost");
  const run = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Hi" })!;
  expect(await app.finished(run.id)).toMatchObject({ outcome: "done" });
  expect(codex.sent.map((frame) => frame.method)).toEqual(["initialize", "initialized", "thread/resume", "thread/start", "turn/start"]);
  expect(app.threads.get("a")).toBe("thread1");
});

it("stops mid-reply, keeps the partial reply, and closes the process at once", async () => {
  const codex = fakeCodex({ complete: false });
  const app = withCodex(codex);
  const run = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Hi" })!;
  await vi.waitFor(() => expect(app.published.some((event) => event.data.type === "text.delta")).toBe(true));
  app.orchestrator.stop(app.runs.get(run.id)!);
  expect(await app.finished(run.id)).toMatchObject({ outcome: "stopped" });
  expect(app.messages.at(-1)?.message).toEqual({ role: "assistant", content: [{ type: "text", text: "Hel", citations: null }] });
  expect(codex.closes).toEqual([0]);
});

it("refuses file edits without a workspace before looking for Codex", async () => {
  const codex = fakeCodex();
  const app = withCodex(codex, {}, { ...codexSettings, codexSandbox: "workspace-write" });
  const run = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Edit" })!;
  expect(await app.finished(run.id)).toMatchObject({ outcome: "provider_error", error: "Choose a workspace before enabling Codex file edits." });
  expect(codex.start).not.toHaveBeenCalled();
});

it("explains a missing engine instead of failing silently", async () => {
  const app = withCodex(fakeCodex(), { start: async () => undefined });
  const run = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Hi" })!;
  expect(await app.finished(run.id)).toMatchObject({ outcome: "provider_error", error: expect.stringContaining("Codex was not found") });
});

it("starts the run deadline only once Codex is running, and still enforces it", async () => {
  // Finding Codex can take seconds on Windows; that time does not count against the run.
  const slow = fakeCodex();
  const late = withCodex(slow, { start: async (signal) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return slow.start(signal);
  } }, codexSettings, { deadlineMs: 50 });
  const run = late.orchestrator.submit({ conversationId: "a", origin: typed, text: "Hi" })!;
  expect(await late.finished(run.id)).toMatchObject({ outcome: "done" });

  const hung = fakeCodex({ complete: false });
  const app = withCodex(hung, {}, codexSettings, { deadlineMs: 50 });
  const stuck = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Hi" })!;
  expect(await app.finished(stuck.id)).toMatchObject({ outcome: "deadline" });
  expect(hung.closes).toEqual([0]);
});

it("starts no Codex process when the conversation cannot be read", async () => {
  const codex = fakeCodex();
  const app = withCodex(codex, {}, codexSettings, { memory: { transcript: () => { throw new Error("database is locked"); } } });
  const run = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Hi" })!;
  expect(await app.finished(run.id)).toMatchObject({ outcome: "host_error", error: "The host could not complete this run." });
  expect(codex.start).not.toHaveBeenCalled();
});
