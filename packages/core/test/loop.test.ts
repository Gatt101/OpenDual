import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent, type RunOptions } from "../src/loop.ts";
import { historyChars, withoutAttachments } from "../src/attachments.ts";
import { ProviderBreaker } from "../src/guards.ts";
import { DEFAULT_POLICY } from "../src/policy.ts";
import { replyChecker } from "../src/reply-checks.ts";
import { defineTool, ToolFailed } from "../src/tools.ts";
import { isTooLong, ProviderError, type MessageParam, type RunEvent } from "../src/types.ts";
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
  it("counts cached prompt tokens as input", async () => {
    const provider = scriptedProvider([say("hi")]);
    const { events } = await run([], { provider: { ...provider, turn: async (request) => {
      const message = await provider.turn(request);
      return { ...message, usage: { ...message.usage, input_tokens: 3, cache_creation_input_tokens: 20, cache_read_input_tokens: 400 } };
    } } });
    expect(events.find((event) => event.type === "model.response")).toMatchObject({ inputTokens: 423 });
  });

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
    // Both turns say they belong to the same conversation, even when nobody named one.
    if (process.env.OPENDUAL_LOOP_VIA !== "openai") expect([typeof provider.requests[0]!.session, provider.requests[1]!.session]).toEqual(["string", provider.requests[0]!.session]);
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

describe("pictures from tools", () => {
  const data = "iVBORw0KGgo=";
  const look = defineTool({
    name: "look", description: "Shows a picture", actionClass: "read", repeatable: true, input: z.object({ n: z.number() }),
    run: ({ n }, { show }) => { show?.({ mediaType: "image/png", data }); return `picture ${n}`; },
  });
  const picturesIn = (provider: ReturnType<typeof scriptedProvider>, request: number) =>
    JSON.stringify(provider.requests[request]!.messages).split(data).length - 1;

  it("shows the model what a tool pictured, and counts it as a picture, not as text", async () => {
    const { result, provider } = await run([call({ name: "look", input: { n: 1 } }), say("A red square.")], { tools: [look] });
    expect(lastResults(result.added)[0]!.content).toEqual([
      { type: "text", text: "picture 1" }, { type: "image", source: { type: "base64", media_type: "image/png", data } },
    ]);
    expect(picturesIn(provider, 1)).toBe(1);
    const huge = structuredClone(result.added);
    (lastResults(huge)[0]!.content as unknown as Array<{ source?: { data: string } }>)[1]!.source!.data = data.repeat(50_000);
    expect(historyChars(huge)).toBeLessThan(10_000);
    expect(JSON.stringify(withoutAttachments(result.added[1]!))).toMatch(/picture 1.*\[picture\]/);
  });

  it("goes on in words when the model cannot see", async () => {
    const { result, provider } = await run([
      call({ name: "look", input: { n: 1 } }), { error: "404: No endpoints found that support image input", transient: false }, say("I could not look at it."),
    ], { tools: [look] });
    expect(result).toMatchObject({ outcome: "done", text: "I could not look at it." });
    expect([picturesIn(provider, 1), picturesIn(provider, 2)]).toEqual([1, 0]);
    expect(JSON.stringify(provider.requests[2]!.messages)).toContain("you have not seen it");
  });

  it("sends only the recent ones again", async () => {
    const { provider } = await run([...Array.from({ length: 20 }, (_, n) => call({ name: "look", input: { n } })), say("ok")], { tools: [look] });
    expect(picturesIn(provider, 15)).toBe(15);
    expect(picturesIn(provider, 16)).toBe(8);
    expect(picturesIn(provider, 20)).toBe(12);
    expect(JSON.stringify(provider.requests[20]!.messages)).toContain("it was shown earlier");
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
    // Three calls run, the next three are refused, and then the run ends.
    const { result, events } = await run([same, same, same, same, same, same, say("never")]);
    expect(events.filter((e) => e.type === "policy.decision")).toHaveLength(3);
    expect(result.outcome).toBe("loop_detected");
    expect(events.some((e) => e.type === "guard.tripped" && e.guard === "loop_detected")).toBe(true);
    // The blocked call still gets a result, so the conversation stays valid.
    expect(lastResults(result.added)[0]!.is_error).toBe(true);
  });

  it("lets a call that moves on repeat for as long as each answer is new, but not in circles", async () => {
    const pages = async (answer: (n: number) => string, advances: boolean) => {
      let n = 0;
      const next = defineTool({ name: "next", description: "Next page", actionClass: "read", advances, input: z.object({}), run: () => answer(n += 1) });
      await run([...Array.from({ length: 30 }, () => call({ name: "next", input: {} })), say("done")], { tools: [next] });
      return n;
    };
    expect(await pages((n) => `page ${n}`, true)).toBe(30);
    expect(await pages((n) => `page ${n % 2}`, true)).toBeLessThan(15);
    expect(await pages((n) => `page ${n}`, false)).toBe(12);
  });

  it("treats the same input with different key order as a repeat", async () => {
    const turns = [{ text: "a", n: 1 }, { n: 1, text: "a" }].flatMap((input) => [call({ name: "echo", input }), call({ name: "echo", input })]);
    const { result } = await run([...turns, ...turns, say("x")], { limits: { maxRepeatCalls: 3 } });
    expect(result.outcome).toBe("loop_detected");
  });

  it("trips tool_error_streak after consecutive failures", async () => {
    const fails = [1, 2, 3].map((n) => call({ name: "fail", input: { n } }));
    const { result } = await run([...fails, say("never")], { limits: { maxToolErrorStreak: 3 } });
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

describe("long tasks", () => {
  const steps = (count: number) => Array.from({ length: count }, (_, n) => call({ name: "echo", input: { text: String(n) } }));

  it("works through many steps to the end", async () => {
    const { result } = await run([...steps(120), say("All done.")]);
    expect(result).toMatchObject({ outcome: "done", text: "All done.", steps: 121 });
  });

  it("lets a read repeat while its answer changes, but not forever, and never a repeated send", async () => {
    let n = 0;
    let sent = 0;
    const poll = defineTool({ name: "poll", description: "Check", actionClass: "read", input: z.object({}), run: () => `state ${++n}` });
    const send = defineTool({ name: "send", description: "Send", actionClass: "external", input: z.object({}), run: () => `sent ${++sent}` });
    const extra = { tools: [poll, send, echo], policy: { ...DEFAULT_POLICY, classes: { ...DEFAULT_POLICY.classes, external: "allow" as const } } };
    expect((await run([...Array.from({ length: 10 }, () => call({ name: "poll", input: {} })), say("ok")], extra)).result.outcome).toBe("done");
    expect(n).toBe(10);
    expect((await run([...Array.from({ length: 30 }, () => call({ name: "poll", input: {} })), say("ok")], extra)).result.outcome).toBe("loop_detected");
    // The same send stays counted however much other work lies between.
    const between = Array.from({ length: 5 }, (_, round) => [call({ name: "send", input: {} }),
      ...Array.from({ length: 25 }, (__, k) => call({ name: "echo", input: { text: `${round}-${k}` } }))]).flat();
    expect((await run([...between, say("ok")], extra)).result.outcome).toBe("done");
    expect(sent).toBe(3);
  });

  it("allows the same read again later in the task", async () => {
    const again = call({ name: "echo", input: { text: "same" } });
    const { result, events } = await run([...Array.from({ length: 5 }, () => [again, ...steps(21)]).flat(), say("ok")]);
    expect(result.outcome).toBe("done");
    expect(events.filter((e) => e.type === "tool.result" && e.isError)).toHaveLength(0);
  });

  it("waits out a model outage once work is under way, and only then", async () => {
    const { result } = await run([...steps(1), { error: "503" }, { error: "503" }, say("Back.")], { retryDelaysMs: [1, 1] });
    expect(result).toMatchObject({ outcome: "done", text: "Back." });
    expect((await run([...steps(1), { error: "503" }, { error: "503" }, say("x")], { retryDelaysMs: [1] })).result.outcome).toBe("provider_error");
    expect((await run([...steps(1), { error: "401", transient: false }, say("x")], { retryDelaysMs: [1] })).result.outcome).toBe("provider_error");
    expect((await run([{ error: "503" }, say("x")], { retryDelaysMs: [1] })).result.outcome).toBe("provider_error");
    expect((await run([{ error: "503" }, say("ok")], { retryDelaysMs: [1], resumed: [] })).result.outcome).toBe("done");
  });

  it("ends a wait for the model at once when the owner stops", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const { result } = await run([...steps(1), { error: "503" }, say("x")], { retryDelaysMs: [60_000], signal: controller.signal });
    expect(result.outcome).toBe("stopped");
  });

  it("gives up on a model call that never answers, and tries again", async () => {
    const { result } = await run([...steps(1), () => new Promise(() => {}), say("Back.")], { retryDelaysMs: [1], limits: { turnTimeoutMs: 25 } });
    expect(result).toMatchObject({ outcome: "done", text: "Back." });
  });

  it("says where things stand before it pauses, without running or saving another call", async () => {
    const { result, provider, events } = await run([...steps(2), { text: "Two done, one left.", calls: [{ name: "echo", input: { text: "no" } }] }],
      { wrapUp: true, limits: { maxOutputTokens: 20 } });
    expect(result).toMatchObject({ outcome: "budget", text: "Two done, one left.", error: "This task has used a lot of tokens, so it paused to check with you." });
    expect(result.added.at(-1)).toEqual({ role: "assistant", content: [{ type: "text", text: "Two done, one left." }] });
    expect(JSON.stringify(provider.requests.at(-1)!.messages.at(-1))).toContain("must check in with the owner");
    expect(events.filter((e) => e.type === "tool.call")).toHaveLength(2);
    // Without that last turn it still pauses.
    expect((await run(steps(2), { wrapUp: true, limits: { maxOutputTokens: 20 } })).result.outcome).toBe("budget");
  });

  it("keeps counting what it used and sent before a restart", async () => {
    let sent = 0;
    const send = defineTool({ name: "send", description: "Send", actionClass: "external", input: z.object({}), run: () => `sent ${++sent}` });
    const extra = { tools: [send, echo], policy: { ...DEFAULT_POLICY, classes: { ...DEFAULT_POLICY.classes, external: "allow" as const } } };
    const sendCall = call({ name: "send", input: {} });
    const first = await run([sendCall, sendCall, say("x")], extra);
    expect((await run([sendCall, sendCall, say("ok")], { ...extra, resumed: first.events })).result.outcome).toBe("done");
    expect(sent).toBe(3);
    const spent = await run([say("Where things stand.")],
      { resumed: first.events, wrapUp: true, limits: { maxOutputTokens: 10 }, history: async () => [{ role: "user", content: "The original request" }] });
    expect(spent.provider.requests[0]!.messages[0]).toEqual({ role: "user", content: "The original request" });
    expect(spent.result).toMatchObject({ outcome: "budget", text: "Where things stand." });
  });

  it("ends a task that pairs each refused repeat with one new read", async () => {
    const pair = (n: number) => call({ name: "echo", input: { text: "same" } }, { name: "echo", input: { text: String(n) } });
    const { result } = await run([...Array.from({ length: 30 }, (_, n) => pair(n)), say("x")]);
    expect(result.outcome).toBe("loop_detected");
  });

  it("does not shut out other chats while one task retries", async () => {
    const breaker = new ProviderBreaker();
    const outage = Array.from({ length: 5 }, () => ({ error: "503" }));
    expect((await run([...steps(1), ...outage, say("ok")], { breaker, retryDelaysMs: [1, 1, 1, 1, 1] })).result.outcome).toBe("done");
    expect((await run([...steps(1), ...outage, say("ok")], { breaker, retryDelaysMs: [1, 1, 1] })).result.outcome).toBe("provider_error");
    expect(breaker.allows()).toBe(true);
  });

  it("prepares the history again when it has grown too long", async () => {
    const saved: MessageParam[] = [...user];
    let prepared = 0;
    const { result, provider } = await run([...steps(6), say("ok")], {
      limits: { maxHistoryChars: 600 },
      onMessage: (message) => saved.push(message),
      history: async () => (prepared++ ? [{ role: "user", content: "short" }, ...saved.slice(-2)] : [...saved]),
    });
    expect(result.outcome).toBe("done");
    expect(prepared).toBeGreaterThan(1);
    const last = provider.requests.at(-1)!.messages;
    expect(last[0]).toEqual({ role: "user", content: "short" });
    // Nothing is lost or sent twice after the switch.
    const ids = last.flatMap((message) => Array.isArray(message.content) ? message.content.flatMap((block) => block.type === "tool_use" ? [block.id] : []) : []);
    expect(new Set(ids).size).toBe(ids.length);
    expect(last.at(-1)).toEqual(result.added.at(-2));
  });

  describe("when the model says it is too long", () => {
    const tooLong: ScriptedTurn = { error: "400: prompt is too long: 210000 tokens > 200000 maximum", transient: false };
    const long: MessageParam[] = [{ role: "user", content: "x".repeat(1_000) }];

    it("shortens the conversation until the model takes it", async () => {
      const rooms: Array<number | undefined> = [];
      const breaker = new ProviderBreaker();
      const { result, provider } = await run([...steps(1), tooLong, tooLong, say("ok")], {
        breaker, history: async ({ maxChars }) => { rooms.push(maxChars); return maxChars ? [{ role: "user", content: "x".repeat(maxChars) }] : long; },
      });
      expect(result).toMatchObject({ outcome: "done", text: "ok" });
      expect(rooms[0]).toBeUndefined();
      expect(rooms).toHaveLength(3);
      expect(rooms[2]).toBeLessThan(rooms[1]!);
      expect(provider.requests.at(-1)!.messages).toEqual([{ role: "user", content: "x".repeat(rooms[2]!) }]);
    });

    it("ends with a plain reason when nothing more can go", async () => {
      const { result, provider } = await run([tooLong, say("never")], { history: async () => long });
      expect(result.outcome).toBe("provider_error");
      expect(result.error).toContain("Choose a model with more room");
      expect(provider.requests).toHaveLength(1);
    });

    it("first asks for a shorter answer when the answer is what does not fit", async () => {
      let prepared = 0;
      const { result, provider } = await run([
        { error: "400: This model's maximum context length is 32768 tokens. However, you requested 70000 tokens (6000 in the messages, 64000 in the completion).", transient: false },
        say("ok"),
      ], { history: async () => { prepared++; return long; } });
      expect(result.outcome).toBe("done");
      expect(prepared).toBe(1);
      expect(provider.requests[1]!.maxTokens).toBeLessThan(provider.requests[0]!.maxTokens);
    });

    anthropicOnly("starts the reply again when the model ran out of room while writing it", async () => {
      const { result } = await run([{ text: "Half a rep", stop: "model_context_window_exceeded" }, say("ok")], {
        history: async ({ maxChars }) => maxChars ? user : long,
      });
      expect(result).toMatchObject({ outcome: "done", text: "ok" });
      expect(result.added).toHaveLength(1);
    });

    it("asks for full answers again once the conversation is shorter", async () => {
      const both: ScriptedTurn = { error: "400: maximum context length is 128000 tokens. You requested 194000 (130000 in the messages, 64000 in the completion).", transient: false };
      const { result, provider } = await run([both, both, both, say("ok")], { history: async ({ maxChars }) => maxChars ? user : long });
      expect(result.outcome).toBe("done");
      expect(provider.requests.map(({ maxTokens }) => maxTokens)).toEqual([64_000, 16_000, 4_000, 64_000]);
    });

    it("tries again right after an outage too", async () => {
      let time = 0;
      const breaker = new ProviderBreaker(1, 1_000, () => time);
      breaker.failure();
      time = 2_000;
      const { result } = await run([tooLong, say("ok")], { breaker, history: async ({ maxChars }) => maxChars ? user : long });
      expect(result.outcome).toBe("done");
    });

    it("clears a half-shown reply before it starts again", async () => {
      const inner = scriptedProvider([say("ok")]);
      let first = true;
      const { result, events } = await run([], { onText: () => {}, history: async ({ maxChars }) => maxChars ? user : long, provider: { ...inner, turn: async (request) => {
        if (!first) return inner.turn(request);
        first = false;
        request.onText?.("Half a rep");
        throw new ProviderError("Reached context length", false);
      } } });
      expect(result.text).toBe("ok");
      expect(events.filter(({ type }) => type === "run.started")).toHaveLength(2);
    });

    it("tells that error from others", () => {
      for (const message of [
        "413: Request too large", "400: This model's maximum context length is 8192 tokens.", "Your input exceeds the context window of this model. (context_length_exceeded)",
        "400: the request exceeds the available context size, try increasing it", "400: The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).",
        "400: Prompt contains 40000 tokens, too large for model with 32768 maximum context length", "400: Input is too long for requested model.",
        "400: This model's maximum prompt length is 131072 but the request contains 200000 tokens.", "400: Please reduce the length of the messages or completion.",
        "400: Invalid request: Your request exceeded model token limit: 131072", "400: Prompt exceeds max length", "400: Range of input length should be [1, 98304]",
        "400: prompt token count of 70000 exceeds the limit of 64000", "422: `inputs` tokens + `max_new_tokens` must be <= 4096. Given: 5000",
      ]) expect(isTooLong(new ProviderError(message, false)), message).toBe(true);
      for (const message of [
        "401: invalid key", "503: overloaded", "429: This request would exceed your rate limit of 30,000 input tokens per minute",
        "400: messages.0: image exceeds 5 MB maximum", "400: tools.3.name: String too long",
        "504: The request took too long to process", "400: Invalid 'input[2].call_id': string too long. Expected a string with maximum length 64",
      ]) expect(isTooLong(new Error(message)), message).toBe(false);
    });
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
      { approver: async () => false, limits: { maxToolErrorStreak: 3 } },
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

describe("reply checks", () => {
  const correct = { policy: { ...DEFAULT_POLICY, tools: { save: "allow" as const } }, replyChecks: { check: replyChecker([]), correct: true } };
  const checked = (events: RunEvent[]) => events.flatMap((event) => event.type === "reply.checked" ? [[event.check, event.corrected]] : []);

  it("holds back a false claim, lets the model do the work, and keeps only the true reply", async () => {
    const { result, events, provider } = await run([say("✅ Saved."), call({ name: "save", input: { text: "a" } }), say("Saved it.")], correct);
    expect(result).toMatchObject({ outcome: "done", text: "Saved it.", steps: 3 });
    expect(checked(events)).toEqual([["claimed", true]]); // and the true claim passes
    const second = provider.requests[1]!.messages;
    expect(JSON.stringify(second[1])).toContain("✅ Saved.");
    expect(second[2]).toMatchObject({ role: "user", content: expect.stringContaining("[Note from the OpenDual host") });
    // The note stays where it was said while the run goes on, and neither is saved.
    expect(provider.requests[2]!.messages.slice(0, 3)).toEqual(second);
    expect(result.added).toHaveLength(3);
    expect(JSON.stringify(result.added)).not.toMatch(/✅|Note from/);
  });

  it("corrects once a run, then keeps the reply and logs that it still fails", async () => {
    const { result, events, provider } = await run([say("I'll check that."), say("Let me look at it.")], correct);
    expect(result).toMatchObject({ outcome: "done", text: "Let me look at it." });
    expect(checked(events)).toEqual([["promised", true], ["promised", false]]);
    expect(provider.requests).toHaveLength(2);
  });

  it("only logs when correcting is off, and stays quiet about an honest reply", async () => {
    const watched = await run([say("Saved.")], { replyChecks: { check: replyChecker([]), correct: false } });
    expect(watched.result).toMatchObject({ outcome: "done", text: "Saved.", steps: 1 });
    expect(checked(watched.events)).toEqual([["claimed", false]]);
    const honest = await run([call({ name: "save", input: { text: "a" } }), say("Saved.")], correct);
    expect(checked(honest.events)).toEqual([]);
    expect((await run([say("Saved.")], { ...correct, tools: [] })).result.steps).toBe(1);
  });

  it("keeps the held reply when the extra turn cannot happen, fails or says nothing", async () => {
    const full = await run([say("Saved.")], { ...correct, limits: { maxSteps: 1 } });
    expect(full.result).toMatchObject({ outcome: "done", text: "Saved." });
    expect(checked(full.events)).toEqual([["claimed", false]]);
    const failed = await run([say("Saved."), { error: "down" }], correct);
    expect(failed.result).toMatchObject({ outcome: "provider_error", text: "Saved." });
    expect(failed.result.added).toHaveLength(1);
    const empty = await run([say("Saved."), say("")], correct);
    expect(empty.result).toMatchObject({ outcome: "done", text: "Saved." });
    expect(empty.result.added).toHaveLength(1);
  });
});

it("asks for risky calls from the turn after outside text came in, never for reads, and still refuses what is denied", async () => {
  const text = (value: string) => ({ text: value });
  const asked: string[] = [];
  const { result } = await run([
    // The model wrote both calls before it saw what the first one returned.
    call({ name: "echo", input: text("mail") }, { name: "save", input: text("same turn") }),
    call({ name: "save", input: text("later") }), call({ name: "echo", input: text("again") }), say("ok"),
  ], {
    policy: { ...DEFAULT_POLICY, autoApprove: true },
    outsideText: { seen: false, from: (tool) => tool === "echo", asks: (tool) => tool === "save" },
    approver: async ({ input }) => { asked.push((input as { text: string }).text); return true; },
  });
  expect(result.outcome).toBe("done");
  expect(asked).toEqual(["later"]);

  const denied = await run([call({ name: "save", input: text("x") }), say("ok")], {
    policy: { ...DEFAULT_POLICY, autoApprove: true, tools: { save: "deny" } },
    outsideText: { seen: true, from: () => true, asks: () => true }, approver: async () => true,
  });
  expect(JSON.stringify(denied.result.added)).toContain("Not run: denied");
});

describe("the order of calls in one turn", () => {
  const input = z.object({ id: z.string() });
  function traced() {
    const log: string[] = [];
    const tool = (name: string, extra: object) => defineTool({
      name, description: name, actionClass: "read", input, ...extra,
      run: async ({ id }) => {
        log.push(`${id}+`);
        await new Promise((resolve) => setTimeout(resolve, 20));
        log.push(`${id}-`);
        return id;
      },
    });
    return { log, tools: [tool("look", {}), tool("search", { actionClass: "external", looksUp: true }), tool("change", { actionClass: "write" }), tool("send", { actionClass: "external" })] };
  }
  const policy = { ...DEFAULT_POLICY, autoApprove: true };

  it("runs changes alone and in order, and lookups between them together", async () => {
    const { log, tools } = traced();
    const { result } = await run([call(
      { name: "look", input: { id: "a" } }, { name: "search", input: { id: "b" } }, { name: "change", input: { id: "c" } },
      { name: "send", input: { id: "d" } }, { name: "look", input: { id: "e" } }, { name: "search", input: { id: "f" } },
    ), say("ok")], { tools, policy });
    expect(log.slice(0, 2)).toEqual(["a+", "b+"]);
    expect(log.slice(4, 8)).toEqual(["c+", "c-", "d+", "d-"]);
    expect(log.slice(8, 10)).toEqual(["e+", "f+"]);
    expect((result.added[1]!.content as Array<{ content: string }>).map(({ content }) => content)).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("does not start a change that was waiting when the run stopped, and says so", async () => {
    const { log, tools } = traced();
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 5);
    const { result } = await run([call({ name: "look", input: { id: "a" } }, { name: "change", input: { id: "b" } })], { tools, policy, signal: stop.signal });
    expect(result.outcome).toBe("stopped");
    expect(log).not.toContain("b+");
    expect(JSON.stringify(result.added[1])).toContain("Not run: the run was stopped");
  });
});

describe("a send that ended without a clear answer", () => {
  const policy = { ...DEFAULT_POLICY, autoApprove: true };
  const sender = (fail: () => Promise<string> | string, extra: object = {}) => {
    const sent: string[] = [];
    const tool = defineTool({ name: "send", description: "Send", actionClass: "external", timeoutMs: 20, input: z.object({ to: z.string() }), ...extra,
      run: ({ to }) => { sent.push(to); return fail(); } });
    return { sent, tool };
  };
  const to = (name: string) => call({ name: "send", input: { to: name } });
  const never = () => new Promise<string>(() => {});

  it.each([["times out", never], ["loses its connection", () => { throw new TypeError("fetch failed"); }],
    ["reports a time-out of its own", () => { throw new ToolFailed("GMAIL_SEND failed: upstream request timed out"); }],
    ["reports a lost connection behind it", () => { throw new ToolFailed("GMAIL_SEND failed: read ECONNRESET"); }], ["reports a bad gateway", () => { throw new ToolFailed("GMAIL_SEND failed: 502 Bad Gateway"); }]] as const)("is not made again when it %s", async (_how, fail) => {
    const { sent, tool } = sender(fail);
    const { result } = await run([to("asha"), to("asha"), to("ravi"), to("asha"), say("I could not tell whether it went out.")], { tools: [tool], policy });
    expect(sent).toEqual(["asha", "ravi"]);
    expect(result.outcome).toBe("done");
    const results = JSON.stringify(result.added);
    expect(results).toContain("It may or may not have gone through");
    expect(results).toContain("Not run: this exact call was already made");
  });

  it("holds back the second of two in the same turn", async () => {
    const { sent, tool } = sender(never);
    const twice = { name: "send", input: { to: "asha" } };
    await run([call(twice, twice), say("ok")], { tools: [tool], policy });
    expect(sent).toEqual(["asha"]);
  });

  it("may be tried again when the service said it failed, or when nothing is sent", async () => {
    for (const [fail, extra] of [[() => { throw new ToolFailed("rate limited"); }, {}], [never, { looksUp: true }], [never, { actionClass: "read" }], [never, { repeatable: true }],
      [never, { alwaysAsk: "owner" }]] as const) {
      const { sent, tool } = sender(fail, extra);
      await run([to("asha"), to("asha"), say("ok")], { tools: [tool], policy, approver: async () => true });
      expect(sent).toEqual(["asha", "asha"]);
    }
  });

  it("may be made after a restart when the service had said it failed, or it never began", async () => {
    const { sent, tool } = sender(() => { throw new ToolFailed("rate limited"); });
    const failed = await run([to("asha"), say("x")], { tools: [tool], policy });
    await run([to("asha"), say("ok")], { tools: [tool], policy, resumed: failed.events });
    expect(sent).toEqual(["asha", "asha"]);

    const stop = new AbortController();
    const waits = defineTool({ name: "waits", description: "Reads", actionClass: "read", input: z.object({}), run: () => { stop.abort(); return never(); } });
    const other = sender(() => "sent");
    const cut = await run([call({ name: "waits", input: {} }, { name: "send", input: { to: "ravi" } })], { tools: [waits, other.tool], policy, signal: stop.signal });
    expect(other.sent).toEqual([]);
    await run([to("ravi"), say("ok")], { tools: [waits, other.tool], policy, resumed: cut.events });
    expect(other.sent).toEqual(["ravi"]);
  });

  it("keeps its warning when the error is very long", async () => {
    const { tool } = sender(() => { throw new Error("x".repeat(500)); });
    const { result } = await run([to("asha"), say("ok")], { tools: [tool], policy, limits: { maxToolResultChars: 200 } });
    expect(JSON.stringify(result.added)).toContain("It may or may not have gone through");
  });

  it("is still held back after a restart, whether it was cut off or had failed", async () => {
    const { sent, tool } = sender(never);
    const first = await run([to("asha"), say("x")], { tools: [tool], policy });
    for (const resumed of [first.events, first.events.filter(({ type }) => type !== "tool.result")]) {
      await run([to("asha"), say("ok")], { tools: [tool], policy, resumed });
    }
    expect(sent).toEqual(["asha"]);
  });
});
