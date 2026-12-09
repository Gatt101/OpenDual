import type { RunOrigin } from "@opendual/protocol";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { chooseRunner, INTERRUPTED_NOTE, type Runner, type ScheduledKind } from "../src/orchestrator.ts";
import { call, say, scriptedProvider } from "../src/providers/scripted.ts";
import { decide, DEFAULT_POLICY, handOffPolicy } from "../src/policy.ts";
import { agentRunner } from "../src/runners/agent.ts";
import { scheduledRunner } from "../src/runners/scheduled.ts";
import { defineTool } from "../src/tools.ts";
import { done, heldRunner, settings, setup, typed } from "./orchestrator-fixture.ts";

function saving(...turns: Parameters<typeof scriptedProvider>[0]) {
  const save = vi.fn(({ text }: { text: string }) => `saved:${text}`);
  const tool = defineTool({ name: "save", description: "Save text", actionClass: "write", input: z.object({ text: z.string() }), run: save });
  const agent = agentRunner({
    provider: () => scriptedProvider(turns), memory: { history: async () => [{ role: "user", content: "Save a note." }] },
    tools: [tool], followUpTools: [],
  });
  return { save, agent };
}

it("runs one trigger at a time per conversation, conversations side by side, on the clock it is given", async () => {
  const held = heldRunner();
  const app = setup({ agent: held.runner });
  const first = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "One" })!;
  const second = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Two" })!;
  app.clock.time = 2_000;
  const other = app.orchestrator.submit({ conversationId: "b", origin: typed, text: "Elsewhere" })!;
  await vi.waitFor(() => expect(held.started).toEqual([first.id, other.id]));
  expect(app.runs.get(second.id)).toMatchObject({ status: "queued" });
  expect([first.createdAt, other.createdAt]).toEqual([1_000, 2_000]);

  held.release(first.id);
  await vi.waitFor(() => expect(held.started).toEqual([first.id, other.id, second.id]));
  expect(await app.finished(first.id)).toMatchObject({ outcome: "done", finishedAt: 2_000 });
  expect(app.messages.map(({ message }) => message.content)).toEqual(["One", "Two", "Elsewhere"]);
  held.release(second.id);
  held.release(other.id);
  await app.finished(second.id);
});

it("picks the runner from the provider and the run's origin", async () => {
  const normal = (origin: RunOrigin) => ({ lane: "normal" as const, origin });
  const schedule = (kind: ScheduledKind) => normal({ type: "schedule", kind });
  expect(chooseRunner({ provider: "anthropic" }, normal(typed))).toBe("agent");
  expect(chooseRunner({ provider: "openai-compatible" }, schedule("reminder"))).toBe("agent");
  expect(chooseRunner({ provider: "codex" }, normal(typed))).toBe("engine");
  expect(chooseRunner({ provider: "codex" }, schedule("cron"))).toBe("engine");
  expect(chooseRunner({ provider: "codex" }, schedule("reminder"))).toBe("scheduled");
  expect(chooseRunner({ provider: "codex" }, schedule("follow_up"))).toBe("scheduled");

  const scheduled = vi.fn<Runner>(async () => done());
  const app = setup({ scheduled }, { settings: { ...settings, provider: "codex" } });
  const origin = { type: "schedule", kind: "reminder", routineId: "r1" } as const;
  const run = app.orchestrator.submit({ conversationId: "a", origin, text: "Stretch" })!;
  expect(run).toMatchObject({ lane: "normal", origin });
  await app.finished(run.id);
  expect(scheduled).toHaveBeenCalledWith(expect.objectContaining({ kind: "reminder", system: "System prompt" }));
});

it("asks the owner through an approval and continues the run with the answer, once", async () => {
  const { save, agent } = saving(call({ name: "save", input: { text: "note" } }), say("Saved."));
  const app = setup({ agent });
  const run = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Save a note." })!;
  const pending = await vi.waitFor(() => {
    const event = app.published.find((next) => next.data.type === "approval.updated");
    if (event?.data.type !== "approval.updated") throw new Error("No approval yet.");
    return event.data.approval;
  });
  expect(pending).toMatchObject({ tool: "save", status: "pending", input: { text: "note" }, expiresAt: 1_000 + settings.policy.approvalTimeoutMs });
  expect(save).not.toHaveBeenCalled();

  expect(app.orchestrator.answer(pending, "approve")).toMatchObject({ status: "approved" });
  expect(await app.finished(run.id)).toMatchObject({ outcome: "done" });
  expect(save).toHaveBeenCalledOnce();
  expect(app.orchestrator.answer(pending, "reject")).toBeUndefined();
  const texts = app.published.flatMap((event) => event.data.type === "text.delta" ? [event.data.delta] : []);
  expect(texts.join("")).toBe("Saved.");
});

it("asks before every change in handed-off work, even where the owner allows it", async () => {
  const lenient = { ...settings, policy: { ...settings.policy, classes: { ...settings.policy.classes, write: "allow" as const } } };
  const { save, agent } = saving(call({ name: "save", input: { text: "note" } }), say("Saved."));
  const app = setup({ agent }, { settings: lenient });
  const typedRun = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Save a note." })!;
  expect(await app.finished(typedRun.id)).toMatchObject({ outcome: "done" });
  expect(app.approvals.size).toBe(0);

  const handed = app.orchestrator.submit({ conversationId: "a", origin: { type: "hand_off", runId: typedRun.id }, text: "Save a note." })!;
  await vi.waitFor(() => expect([...app.approvals.values()]).toMatchObject([{ runId: handed.id, tool: "save", status: "pending" }]));
  expect(save).toHaveBeenCalledOnce();
  app.orchestrator.stop(app.runs.get(handed.id)!);
  expect(await app.finished(handed.id)).toMatchObject({ outcome: "stopped" });
  expect(save).toHaveBeenCalledOnce();
});

it("makes every change ask in the hand-off policy, keeps reads and denials as the owner set them", () => {
  const policy = handOffPolicy({
    ...DEFAULT_POLICY,
    classes: { read: "deny", write: "allow", external: "deny", commitment: "allow" },
    tools: { send_email: "allow", delete_all: "deny", web_search: "allow" },
  });
  expect(decide(policy, "save", "write")).toBe("ask");
  expect(decide(policy, "promise", "commitment")).toBe("ask");
  expect(decide(policy, "send_email", "external")).toBe("ask");
  expect(decide(policy, "delete_all", "write")).toBe("deny");
  expect(decide(policy, "post", "external")).toBe("deny");
  expect(decide(policy, "web_search", "read")).toBe("allow");
  expect(decide(policy, "read_file", "read")).toBe("deny");
});

it("fails one run, not the host, when the settings cannot be read", async () => {
  const app = setup({ agent: async () => done() }, { settings: () => { throw new Error("SQLITE_BUSY"); } });
  const run = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Hi" })!;
  expect(await app.finished(run.id)).toMatchObject({ outcome: "host_error", error: "The host could not complete this run." });
  expect(app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Again" })).toBeDefined();
});

it("refuses handed-off work under Codex, which cannot ask before acting", async () => {
  const app = setup({}, { settings: { ...settings, provider: "codex" } });
  const run = app.orchestrator.submit({ conversationId: "a", origin: { type: "hand_off" }, text: "Send it." })!;
  expect(await app.finished(run.id)).toMatchObject({ outcome: "provider_unavailable", error: expect.stringContaining("Codex cannot ask") });
});

it("treats a run started by an app event like a hand-off: every change asks, and Codex cannot run it", async () => {
  const origin = { type: "connector", app: "gmail", event: "new_email" } as const;
  const lenient = { ...settings, policy: { ...settings.policy, classes: { ...settings.policy.classes, write: "allow" as const } } };
  const { save, agent } = saving(call({ name: "save", input: { text: "note" } }), say("Saved."));
  const app = setup({ agent }, { settings: lenient });
  const run = app.orchestrator.submit({ conversationId: "a", origin, text: "A new email arrived." })!;
  await vi.waitFor(() => expect([...app.approvals.values()]).toMatchObject([{ runId: run.id, tool: "save", status: "pending" }]));
  expect(save).not.toHaveBeenCalled();
  app.orchestrator.stop(app.runs.get(run.id)!);
  expect(await app.finished(run.id)).toMatchObject({ outcome: "stopped" });

  const codex = setup({}, { settings: { ...settings, provider: "codex" } });
  const refused = codex.orchestrator.submit({ conversationId: "a", origin, text: "A new email arrived." })!;
  expect(await codex.finished(refused.id)).toMatchObject({ outcome: "provider_unavailable", error: expect.stringContaining("app event") });
});

it("expires an unanswered approval, and cancels one whose run is stopped, without running the tool", async () => {
  const quick = { ...settings, policy: { ...settings.policy, approvalTimeoutMs: 20 } };
  const expiring = saving(call({ name: "save", input: { text: "note" } }), say("Skipped it."));
  const app = setup({ agent: expiring.agent }, { settings: quick });
  const run = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Save a note." })!;
  expect(await app.finished(run.id)).toMatchObject({ outcome: "done" });
  expect([...app.approvals.values()]).toMatchObject([{ status: "expired" }]);
  expect(expiring.save).not.toHaveBeenCalled();

  const stopping = saving(call({ name: "save", input: { text: "note" } }), say("Unreachable."));
  const other = setup({ agent: stopping.agent });
  const stopped = other.orchestrator.submit({ conversationId: "a", origin: typed, text: "Save a note." })!;
  await vi.waitFor(() => expect(other.approvals.size).toBe(1));
  other.orchestrator.stop(other.runs.get(stopped.id)!);
  expect(await other.finished(stopped.id)).toMatchObject({ outcome: "stopped" });
  expect([...other.approvals.values()]).toMatchObject([{ status: "cancelled" }]);
  expect(stopping.save).not.toHaveBeenCalled();
});

it("stops a queued run before it starts and an active run through its signal", async () => {
  const held = heldRunner();
  const app = setup({ agent: held.runner });
  const first = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "One" })!;
  const second = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Two" })!;
  await vi.waitFor(() => expect(held.started).toEqual([first.id]));
  app.orchestrator.stop(app.runs.get(second.id)!);
  expect(app.runs.get(second.id)).toMatchObject({ status: "finished", outcome: "stopped" });
  app.orchestrator.stop(app.runs.get(first.id)!);
  expect(await app.finished(first.id)).toMatchObject({ outcome: "stopped" });
  expect(held.started).toEqual([first.id]);
});

it("closes a run a previous host left running and starts the run queued behind it", async () => {
  const held = heldRunner();
  const app = setup({ agent: held.runner });
  const base = { conversationId: "a", lane: "normal" as const, origin: typed, startedAt: null, finishedAt: null, outcome: null, error: null };
  app.store.saveRun({ ...base, id: "left", status: "running", createdAt: 1 });
  app.store.saveRun({ ...base, id: "next", status: "queued", createdAt: 2 });
  app.store.appendMessage("left", 1, { role: "user", content: "Look it up." });
  app.store.appendMessage("left", 1, { role: "assistant", content: [{ type: "tool_use", id: "call1", name: "search", input: {} }] });

  app.orchestrator.start();
  expect(app.runs.get("left")).toMatchObject({ status: "finished", outcome: "interrupted" });
  expect(app.messages.slice(2).map(({ message }) => message)).toEqual([
    { role: "user", content: [expect.objectContaining({ type: "tool_result", tool_use_id: "call1", is_error: true })] },
    { role: "assistant", content: INTERRUPTED_NOTE },
  ]);
  await vi.waitFor(() => expect(held.started).toEqual(["next"]));
  held.release("next");
  await app.finished("next");
});

it("turns a runner crash or a broken system prompt into a host error that says why", async () => {
  const crashing = setup({ agent: async () => { throw new Error("boom"); } });
  const crashed = crashing.orchestrator.submit({ conversationId: "a", origin: typed, text: "Hi" })!;
  expect(await crashing.finished(crashed.id)).toMatchObject({ outcome: "host_error", error: "The host could not complete this run." });

  const agent = vi.fn<Runner>(async () => done());
  const broken = setup({ agent }, { system: () => { throw new Error("owner.md is not valid UTF-8."); } });
  const run = broken.orchestrator.submit({ conversationId: "a", origin: typed, text: "Hi" })!;
  expect(await broken.finished(run.id)).toMatchObject({ outcome: "host_error", error: "owner.md is not valid UTF-8." });
  expect(agent).not.toHaveBeenCalled();
});

it("stops active runs on close, waits for them, and takes no new triggers", async () => {
  const held = heldRunner();
  const app = setup({ agent: held.runner });
  const run = app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Hi" })!;
  await vi.waitFor(() => expect(held.started).toEqual([run.id]));
  await app.orchestrator.close();
  expect(app.runs.get(run.id)).toMatchObject({ status: "finished", outcome: "stopped" });
  expect(app.orchestrator.submit({ conversationId: "a", origin: typed, text: "Again" })).toBeUndefined();
});

it("prepares a scheduled meeting without a model, under any provider", async () => {
  const meeting = { title: "Weekly sync", startsAt: 5_000, participants: ["Sam"] };
  const origin = { type: "schedule", kind: "meeting", meeting } as const;
  for (const provider of ["anthropic", "codex"] as const) {
    expect(chooseRunner({ provider }, { lane: "normal", origin })).toBe("scheduled");
  }
  const app = setup({ scheduled: scheduledRunner({ memory: { transcript: () => [], prepareMeeting: (id, details, signal) => app.memory.prepareMeeting(id, details, signal) }, now: () => 1 }) });
  const run = app.orchestrator.submit({ conversationId: "a", origin, text: "Prepare memory for the meeting." })!;
  expect(await app.finished(run.id)).toMatchObject({ outcome: "done" });
  expect(app.preps.get("a")).toBe("Notes for Weekly sync");
  expect(app.messages.at(-1)?.message).toEqual({ role: "assistant", content: [{ type: "text", text: "Prepared for Weekly sync.", citations: null }] });
});
