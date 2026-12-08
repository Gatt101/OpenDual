import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_POLICY } from "@opendual/core/policy";
import { defineTool, toolSpec } from "@opendual/core/tools";
import type { Run, Settings } from "@opendual/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { MEETING_PREP_MS, meetingPrepText } from "../src/memory.ts";
import { runManager } from "../src/run-manager.ts";
import { schedulingTools, startScheduler, withCommitmentDetails } from "../src/scheduling.ts";
import { SqliteStore } from "../src/sqlite-store.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0)) await step();
});

async function storeWithConversation() {
  const dir = await mkdtemp(join(tmpdir(), "opendual-schedule-"));
  const store = new SqliteStore(join(dir, "host.sqlite"));
  cleanup.push(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  const conversationId = randomUUID();
  store.createConversation({ id: conversationId, title: "Test", createdAt: 0 });
  return { store, conversationId };
}

const settings: Settings = { provider: "anthropic", model: "test", effort: "low", codexSandbox: "read-only", policy: DEFAULT_POLICY };
const details = { what: "Send the report", to: "Finance", by: "2026-12-10T09:00:00Z" };
const context = { signal: new AbortController().signal, runId: "run-1" };

it("records a commitment only after its action ran without error", async () => {
  const recorded = vi.fn();
  const failing = withCommitmentDetails(defineTool({
    name: "send", actionClass: "commitment", description: "Send", input: z.object({ to: z.string() }),
    run: () => { throw new Error("server down"); },
  }), recorded);
  await expect(failing.run({ commitment: details, arguments: { to: "x" } }, context)).rejects.toThrow("server down");
  expect(recorded).not.toHaveBeenCalled();

  const working = withCommitmentDetails(defineTool({
    name: "send", actionClass: "commitment", description: "Send", input: z.object({ to: z.string() }),
    run: ({ to }) => `sent to ${to}`,
  }), recorded);
  expect(await working.run({ commitment: details, arguments: { to: "x" } }, context)).toBe("sent to x");
  expect(recorded).toHaveBeenCalledWith("run-1", details);
});

it("points $ref inside a wrapped tool's schema at its new place under arguments", () => {
  const tool = defineTool({
    name: "promise", actionClass: "commitment", description: "Promise", input: z.object({}),
    inputSchema: {
      type: "object", properties: { item: { $ref: "#/$defs/item" } },
      $defs: { item: { type: "object", properties: { next: { $ref: "#/$defs/item" } } } },
    },
    run: () => "ok",
  });
  const schema = toolSpec(withCommitmentDetails(tool, () => {})).input_schema as { properties: { arguments: unknown } };
  expect(schema.properties.arguments).toMatchObject({
    properties: { item: { $ref: "#/properties/arguments/$defs/item" } },
    $defs: { item: { properties: { next: { $ref: "#/properties/arguments/$defs/item" } } } },
  });
});

it("sets a broken routine aside for an hour and still fires the routines behind it", async () => {
  const { store, conversationId } = await storeWithConversation();
  const now = Date.parse("2026-12-03T09:00:00Z");
  // A routine whose time zone no longer exists: computing its next occurrence throws.
  store.schedule.save({ id: randomUUID(), conversationId, kind: "cron", cron: "* * * * *", timeZone: "Gone/Nowhere", dueAt: now - 2, prompt: "broken" });
  store.schedule.save({ id: randomUUID(), conversationId, kind: "reminder", dueAt: now - 1, prompt: "fine" });
  const queued: string[] = [];
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const stop = startScheduler(store.schedule, { now: () => now, poll: () => () => {} }, ({ conversationId: id, text: prompt, origin }, onQueued) => {
    const run: Run = { id: randomUUID(), conversationId: id, lane: "normal", origin, status: "queued", createdAt: now, startedAt: null, finishedAt: null, outcome: null, error: null };
    // The host runs onQueued inside the enqueue transaction; a throw there means no run was created.
    store.transaction(() => {
      store.saveRun(run);
      onQueued(run);
    });
    queued.push(prompt);
    return run;
  });
  stop();
  errors.mockRestore();
  expect(queued).toEqual(["fine"]);
  expect(store.schedule.list(conversationId)).toMatchObject([{ prompt: "broken", dueAt: now + 3_600_000 }]);
});

it("prepares a meeting shortly before it starts, and live turns read the prep until a while after", async () => {
  const { store, conversationId } = await storeWithConversation();
  store.memory.remember("Sam owns the Q3 budget");
  store.memory.remember("Weekly sync notes go to the shared drive");
  store.memory.remember("Prefers tea");
  // Near the real time: the run manager prepares by its own clock, and a meeting long over is not prepared.
  const hour = 3_600_000;
  const base = Math.floor(Date.now() / hour) * hour;
  const iso = (at: number) => new Date(at).toISOString();
  let now = base;
  const clock = { now: () => now, poll: () => () => {} };
  const asker = { id: randomUUID(), conversationId, lane: "normal" as const, origin: { type: "message" as const }, status: "running" as const,
    createdAt: now, startedAt: now, finishedAt: null, outcome: null, error: null };
  store.saveRun(asker);
  const prepare = schedulingTools(store, clock).find((tool) => tool.name === "prepare_meeting")!;
  const startsAt = iso(base + hour);
  await expect(Promise.resolve().then(() => prepare.run({ title: "Weekly sync", startsAt, participants: ["Sam"] }, { signal: AbortSignal.timeout(1_000), runId: asker.id })))
    .resolves.toBe(`Meeting prep scheduled for ${iso(base + 45 * 60_000)}.`);
  await expect(Promise.resolve().then(() => prepare.run({ title: "Past", startsAt: iso(base - hour) }, { signal: AbortSignal.timeout(1_000), runId: asker.id })))
    .rejects.toThrow(/future/);

  const manager = runManager({ store, settings: () => settings, system: () => "Test", tools: [], publish: () => {},
    provider: () => { throw new Error("Meeting prep needs no model."); } });
  cleanup.push(() => manager.close());
  manager.start();
  now = base + 45 * 60_000;
  const queued: Run[] = [];
  const stop = startScheduler(store.schedule, clock, (trigger, onQueued) => {
    const run = manager.submit(trigger, onQueued);
    if (run) queued.push(run);
    return run;
  });
  stop();
  expect(queued).toMatchObject([{ origin: { type: "schedule", kind: "meeting", meeting: { title: "Weekly sync", participants: ["Sam"] } } }]);
  await vi.waitFor(() => expect(store.getRun(queued[0]!.id)).toMatchObject({ status: "finished", outcome: "done" }));
  expect(store.modelHistory(queued[0]!.id).at(-1)).toMatchObject({ content: [{ text: "Prepared for \"Weekly sync\" with Sam: 2 notes from memory." }] });

  const prep = meetingPrepText(store.memory, conversationId, now)!;
  expect(prep).toContain(`Meeting: Weekly sync, starting ${startsAt}.`);
  expect(prep).toContain("- Sam owns the Q3 budget");
  expect(prep).toContain("- Weekly sync notes go to the shared drive");
  expect(prep).not.toContain("tea");
  expect(meetingPrepText(store.memory, conversationId, Date.parse(startsAt) + MEETING_PREP_MS + 1)).toBeUndefined();
});
