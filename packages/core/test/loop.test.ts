import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent, type RunOptions } from "../src/loop.ts";
import { ProviderBreaker } from "../src/guards.ts";
import { defineTool } from "../src/tools.ts";
import type { MessageParam, RunEvent } from "../src/types.ts";
import { call, say, scriptedProvider, type ScriptedTurn } from "../src/providers/scripted.ts";

const echo = defineTool({
  name: "echo", description: "Echo text", actionClass: "read",
  input: z.object({ text: z.string() }),
  run: ({ text }) => `echo:${text}`,
});
const save = defineTool({
  name: "save", description: "Save text", actionClass: "write",
  input: z.object({ text: z.string() }),
  run: ({ text }) => `saved:${text}`,
});
const failing = defineTool({
  name: "fail", description: "Always fails", actionClass: "read",
  input: z.object({ n: z.number() }),
  run: () => { throw new Error("boom"); },
});
const slow = defineTool({
  name: "slow", description: "Never finishes", actionClass: "read",
  input: z.object({}),
  run: () => new Promise<string>(() => {}),
});
const big = defineTool({
  name: "big", description: "Large output", actionClass: "read",
  input: z.object({}),
  run: () => "x".repeat(50),
});

const user: MessageParam[] = [{ role: "user", content: "hi" }];
// pause_turn is Anthropic-only: chat completions have no such stop. loop-openai.test.ts reruns this suite without it.
const anthropicOnly = it.skipIf(process.env.OPENDUAL_LOOP_VIA === "openai");

async function run(script: ScriptedTurn[], extra: Partial<RunOptions> = {}) {
  const provider = scriptedProvider(script);
  const events: RunEvent[] = [];
  const result = await runAgent({
    provider, system: "test", history: user, tools: [echo, save, failing, slow, big],
    onEvent: (event) => events.push(event), ...extra,
  });
  return { result, events, provider };
}

/** The tool_result blocks of the last user message the run added. */
function lastResults(added: MessageParam[]) {
  const message = added.findLast((m) => m.role === "user")!;
  return message.content as Array<{ tool_use_id: string; content: string; is_error?: boolean }>;
}

describe("runAgent", () => {
  it("ends with done when the model answers without tools", async () => {
    const { result, events } = await run([say("hello")]);
    expect(result.outcome).toBe("done");
    expect(result.text).toBe("hello");
    expect(events.at(0)?.type).toBe("run.started");
    expect(events.at(0)).toMatchObject({ provider: process.env.OPENDUAL_LOOP_VIA === "openai" ? "openai-compatible:fake@127.0.0.1:9" : "scripted" });
    expect(events.filter((e) => e.type === "run.finished")).toHaveLength(1);
  });

  it("surfaces an answer from a provider that returns only its final message", async () => {
    const scripted = scriptedProvider([say("Final answer.")]);
    const received: string[] = [];
    const { result } = await run([], {
      provider: { id: scripted.id, turn: (request) => scripted.turn({ ...request, onText: undefined }) },
      onText: (delta) => received.push(delta),
    });
    expect(result.outcome).toBe("done");
    expect(received).toEqual(["Final answer."]);
  });

  it("runs an allowed tool and sends the result back", async () => {
    const { result, provider } = await run([call({ name: "echo", input: { text: "a" } }), say("done")]);
    expect(result.outcome).toBe("done");
    expect(result.steps).toBe(2);
    const second = provider.requests[1]!.messages;
    expect(second).toHaveLength(3); // user, assistant tool_use, user tool_result
    expect(lastResults(result.added)[0]!.content).toBe("echo:a");
  });

  it("returns every parallel result in one message, in call order", async () => {
    const { result } = await run([
      call({ name: "echo", input: { text: "1" } }, { name: "echo", input: { text: "2" } }),
      say("ok"),
    ]);
    const results = lastResults(result.added);
    expect(results.map((r) => r.content)).toEqual(["echo:1", "echo:2"]);
  });

  it("stops before the first turn when preparing history spent the whole output budget", async () => {
    const provider = scriptedProvider([say("never")]);
    const result = await runAgent({
      provider, system: "", limits: { maxOutputTokens: 100 },
      history: ({ spend }) => { spend(100); return Promise.resolve([{ role: "user", content: "hi" }]); },
    });
    expect(result.outcome).toBe("budget");
    expect(provider.requests).toHaveLength(0);
  });

  it("does not leave the original history modified", async () => {
    const history: MessageParam[] = [{ role: "user", content: "hi" }];
    await runAgent({ provider: scriptedProvider([say("x")]), system: "", history });
    expect(history).toHaveLength(1);
  });
});

describe("policy", () => {
  it("runs an ask tool when the owner approves", async () => {
    const { result, events } = await run([call({ name: "save", input: { text: "n" } }), say("ok")], { approver: async () => true });
    expect(lastResults(result.added)[0]!.content).toBe("saved:n");
    expect(events.find((e) => e.type === "policy.decision")).toMatchObject({ decision: "ask", result: "approved" });
  });

  it("gates each call by the class its input gives, and by the tool's own class when classifying fails", async () => {
    const router = defineTool({
      name: "router", description: "Runs another tool.", actionClass: "external", input: z.object({ target: z.string() }),
      classify: ({ target }) => {
        if (target === "throws") throw new Error("lookup failed");
        if (target === "odd") return "anything" as "read";
        return Promise.resolve(target === "list" ? "read" : "external");
      },
      run: ({ target }) => `ran:${target}`,
    });
    const asked: string[] = [];
    const { events } = await run([
      call({ name: "router", input: { target: "list" } }, { name: "router", input: { target: "send" } },
        { name: "router", input: { target: "throws" } }, { name: "router", input: { target: "odd" } }),
      say("ok"),
    ], { tools: [router], approver: async (request) => { asked.push(`${request.actionClass}:${JSON.stringify(request.input)}`); return true; } });
    expect(asked).toEqual(['external:{"target":"send"}', 'external:{"target":"throws"}', 'external:{"target":"odd"}']);
    expect(events.filter((event) => event.type === "policy.decision").map((event) => event.type === "policy.decision" && [event.actionClass, event.result]))
      .toEqual([["read", "allowed"], ["external", "approved"], ["external", "approved"], ["external", "approved"]]);
  });

  it("stops waiting on a classifier when the run is stopped", async () => {
    const controller = new AbortController();
    const stuck = defineTool({
      name: "stuck", description: "Never classifies.", actionClass: "external", input: z.object({}),
      classify: () => { controller.abort(); return new Promise(() => {}); }, run: () => "ran",
    });
    const { result } = await run([call({ name: "stuck", input: {} }), say("ok")], { tools: [stuck], signal: controller.signal });
    expect(result.outcome).toBe("stopped");
  });

  it("does not run an ask tool the owner rejects", async () => {
    const { result } = await run([call({ name: "save", input: { text: "n" } }), say("ok")], { approver: async () => false });
    const [first] = lastResults(result.added);
    expect(first!.is_error).toBe(true);
    expect(first!.content).toMatch(/rejected/);
    expect(result.outcome).toBe("done");
  });

  it("expires an unanswered ask instead of hanging", async () => {
    const { result, events } = await run([call({ name: "save", input: { text: "n" } }), say("ok")], {
      approver: () => new Promise<boolean>(() => {}),
      policy: { classes: { read: "allow", write: "ask", external: "ask", commitment: "ask" }, approvalTimeoutMs: 20 },
    });
    expect(lastResults(result.added)[0]!.content).toMatch(/expired/);
    expect(events.find((e) => e.type === "policy.decision")).toMatchObject({ result: "expired" });
  });

  it("denies an ask when nobody can approve", async () => {
    const { result } = await run([call({ name: "save", input: { text: "n" } }), say("ok")]);
    expect(lastResults(result.added)[0]!.content).toMatch(/denied/);
  });

  it("lets a per-tool rule override the class rule", async () => {
    const { result } = await run([call({ name: "echo", input: { text: "a" } }), say("ok")], {
      policy: { classes: { read: "allow", write: "ask", external: "ask", commitment: "ask" }, tools: { echo: "deny" }, approvalTimeoutMs: 1000 },
    });
    expect(lastResults(result.added)[0]!.content).toMatch(/denied/);
  });

  it("does not count owner refusals toward the tool error streak", async () => {
    const saves = [1, 2, 3, 4].map((n) => call({ name: "save", input: { text: String(n) } }));
    const { result } = await run([...saves, say("ok")], { approver: async () => false });
    expect(result.outcome).toBe("done");
  });
});

describe("tool errors", () => {
  it("reports an unknown tool to the model", async () => {
    const { result } = await run([call({ name: "nope", input: {} }), say("ok")]);
    expect(lastResults(result.added)[0]).toMatchObject({ is_error: true });
    expect(lastResults(result.added)[0]!.content).toMatch(/Unknown tool/);
  });

  it("rejects input that fails the schema without running the tool", async () => {
    const { result } = await run([call({ name: "echo", input: { text: 5 } }), say("ok")]);
    expect(lastResults(result.added)[0]!.content).toMatch(/Invalid input: text/);
  });

  it("times out a tool that never finishes", async () => {
    const { result } = await run([call({ name: "slow", input: {} }), say("ok")], { limits: { toolTimeoutMs: 20 } });
    expect(lastResults(result.added)[0]!.content).toMatch(/Timed out/);
    expect(result.outcome).toBe("done");
  });

  it("caps an oversized result and marks the cut", async () => {
    const { result, events } = await run([call({ name: "big", input: {} }), say("ok")], { limits: { maxToolResultChars: 10 } });
    expect(lastResults(result.added)[0]!.content).toBe(`${"x".repeat(10)}\n[truncated: 40 more characters]`);
    expect(events.find((e) => e.type === "tool.result")).toMatchObject({ truncated: true });
  });
});

describe("guards", () => {
  it("trips loop_detected on the same call repeated past the limit", async () => {
    const same = call({ name: "echo", input: { text: "a" } });
    const { result, events } = await run([same, same, same, same, say("never")]);
    expect(result.outcome).toBe("loop_detected");
    expect(events.some((e) => e.type === "guard.tripped" && e.guard === "loop_detected")).toBe(true);
    // The blocked call still gets a result, so the conversation stays valid.
    expect(lastResults(result.added)[0]!.is_error).toBe(true);
  });

  it("treats the same input with different key order as a repeat", async () => {
    const turns = [{ text: "a", n: 1 }, { n: 1, text: "a" }].flatMap((input) => [call({ name: "echo", input }), call({ name: "echo", input })]);
    const { result } = await run([...turns, say("x")], { limits: { maxRepeatCalls: 3 } });
    expect(result.outcome).toBe("loop_detected");
  });

  it("trips tool_error_streak after consecutive failures", async () => {
    const fails = [1, 2, 3].map((n) => call({ name: "fail", input: { n } }));
    const { result } = await run([...fails, say("never")]);
    expect(result.outcome).toBe("tool_error_streak");
  });

  it("trips max_steps", async () => {
    const turns = [1, 2, 3].map((n) => call({ name: "echo", input: { text: String(n) } }));
    const { result } = await run(turns, { limits: { maxSteps: 2 } });
    expect(result.outcome).toBe("max_steps");
    expect(result.steps).toBe(2);
  });

  it("trips budget on output tokens", async () => {
    const turns = [1, 2].map((n) => ({ calls: [{ name: "echo", input: { text: String(n) } }], outputTokens: 600 }));
    const { result } = await run(turns, { limits: { maxOutputTokens: 1000 } });
    expect(result.outcome).toBe("budget");
  });

  it("trips deadline", async () => {
    let clock = 0;
    const turns: ScriptedTurn[] = [() => { clock += 5_000; return call({ name: "echo", input: { text: "a" } }) as never; }, say("late")];
    const { result } = await run(turns, { now: () => clock, limits: { deadlineMs: 1_000 } });
    expect(result.outcome).toBe("deadline");
  });

  it("ends a non-cooperative provider turn when the deadline expires", async () => {
    const { result, events } = await run([() => new Promise(() => {})], { limits: { deadlineMs: 25 } });
    expect(result.outcome).toBe("deadline");
    expect(events).toContainEqual(expect.objectContaining({ type: "guard.tripped", guard: "deadline" }));
  });
});

describe("stop reasons", () => {
  it("does not append or run a refused turn", async () => {
    const { result } = await run([{ calls: [{ name: "echo", input: { text: "a" } }], stop: "refusal" }]);
    expect(result.outcome).toBe("refused");
    expect(result.added).toHaveLength(0);
  });

  it("does not run a tool call cut off by max_tokens", async () => {
    const { result, events } = await run([{ calls: [{ name: "echo", input: { text: "a" } }], stop: "max_tokens" }]);
    expect(result.outcome).toBe("truncated");
    expect(result.added).toHaveLength(0);
    expect(events.some((e) => e.type === "tool.call")).toBe(false);
  });

  anthropicOnly("continues after pause_turn", async () => {
    const { result } = await run([{ text: "part", stop: "pause_turn" }, say("rest")]);
    expect(result.outcome).toBe("done");
    expect(result.steps).toBe(2);
  });
});

describe("provider failures", () => {
  it("ends with provider_error and opens the breaker after repeated failures", async () => {
    let clock = 0;
    const breaker = new ProviderBreaker(2, 1_000, () => clock);
    const once = () => runAgent({ provider: scriptedProvider([{ error: "down" }]), system: "", history: user, breaker });
    expect((await once()).outcome).toBe("provider_error");
    expect((await once()).outcome).toBe("provider_error");
    const blocked = scriptedProvider([say("unused")]);
    expect((await runAgent({ provider: blocked, system: "", history: user, breaker })).outcome).toBe("provider_unavailable");
    expect(blocked.requests).toHaveLength(0);
    clock = 1_000; // cooldown over: one trial call goes through and closes the breaker
    expect((await runAgent({ provider: scriptedProvider([say("back")]), system: "", history: user, breaker })).outcome).toBe("done");
  });

  it("ends with stopped when the caller aborts", async () => {
    const controller = new AbortController();
    const turns: ScriptedTurn[] = [() => { controller.abort(); return call({ name: "echo", input: { text: "a" } }) as never; }, say("never")];
    const { result } = await run(turns, { signal: controller.signal });
    expect(result.outcome).toBe("stopped");
  });
});

describe("review fixes", () => {
  it("starts nothing after a stop during an approval, and returns", async () => {
    const controller = new AbortController();
    const { result, events } = await run(
      [call({ name: "save", input: { text: "w" } }, { name: "slow", input: {} }), say("never")],
      { signal: controller.signal, approver: () => { controller.abort(); return new Promise<boolean>(() => {}); } },
    );
    expect(result.outcome).toBe("stopped");
    expect(lastResults(result.added).map((r) => r.content)).toEqual(["Not run: the run was stopped.", "Not run: the run was stopped."]);
    expect(events.find((e) => e.type === "policy.decision")).toMatchObject({ result: "stopped" });
  });

  it("does not open the breaker for errors the request caused", async () => {
    const breaker = new ProviderBreaker(1, 60_000);
    const bad = await runAgent({ provider: scriptedProvider([{ error: "400 bad", transient: false }]), system: "", history: user, breaker });
    expect(bad.outcome).toBe("provider_error");
    expect(bad.error).toBe("400 bad");
    expect((await runAgent({ provider: scriptedProvider([say("ok")]), system: "", history: user, breaker })).outcome).toBe("done");
  });

  it("does not let an owner refusal reset the error streak", async () => {
    const { result } = await run(
      [call({ name: "fail", input: { n: 1 } }), call({ name: "fail", input: { n: 2 } }), call({ name: "save", input: { text: "x" } }), call({ name: "fail", input: { n: 3 } }), say("never")],
      { approver: async () => false },
    );
    expect(result.outcome).toBe("tool_error_streak");
  });

  it("lets exactly one trial call through when the breaker half-opens", () => {
    let clock = 0;
    const breaker = new ProviderBreaker(1, 1_000, () => clock);
    breaker.failure();
    expect(breaker.allows()).toBe(false);
    clock = 1_000;
    expect(breaker.allows()).toBe(true);
    expect(breaker.allows()).toBe(false); // a concurrent caller waits for the trial
    breaker.success();
    expect(breaker.allows()).toBe(true);
  });

  it("treats a throwing approver as a no", async () => {
    const { result } = await run([call({ name: "save", input: { text: "n" } }), say("ok")], { approver: () => { throw new Error("ui gone"); } });
    expect(lastResults(result.added)[0]!.content).toMatch(/rejected/);
    expect(result.outcome).toBe("done");
  });

  it("survives a throwing event sink", async () => {
    const result = await runAgent({ provider: scriptedProvider([call({ name: "echo", input: { text: "a" } }), say("ok")]), system: "", history: user, tools: [echo], onEvent: () => { throw new Error("disk full"); } });
    expect(result.outcome).toBe("done");
  });

  anthropicOnly("answers tool calls that arrive with pause_turn", async () => {
    const { result, provider } = await run([{ calls: [{ name: "echo", input: { text: "p" } }], stop: "pause_turn" }, say("ok")]);
    expect(result.outcome).toBe("done");
    const sent = provider.requests[1]!.messages;
    expect(sent.at(-1)).toMatchObject({ role: "user" });
  });
});
