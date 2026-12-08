import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineTool, toolSpec } from "@opendual/core/tools";
import type { Run } from "@opendual/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { startScheduler, withCommitmentDetails } from "../src/scheduling.ts";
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
