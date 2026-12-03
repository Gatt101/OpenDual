import { readdir, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { actionClassSchema, decisionSchema, outcomeSchema, policyResultSchema } from "@opendual/protocol";
import { z } from "zod";
import { ProviderBreaker } from "../src/guards.ts";
import { runAgent } from "../src/loop.ts";
import { DEFAULT_POLICY } from "../src/policy.ts";
import { scriptedProvider, type ScriptedTurn } from "../src/providers/scripted.ts";
import { defineTool } from "../src/tools.ts";
import { DEFAULT_LIMITS, type RunEvent } from "../src/types.ts";

const toolName = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const policyEvent = z.strictObject({ tool: toolName, result: policyResultSchema });
const resultEvent = z.strictObject({ tool: toolName, isError: z.boolean(), truncated: z.boolean() });
const answerSchema = z.enum(["approve", "reject", "expire", "stop"]);
export const approvalAnswers = { approved: "approve", rejected: "reject", expired: "expire", stopped: "stop" } as const;
const turn = z.union([
  z.strictObject({
    text: z.string().optional(), calls: z.array(z.strictObject({ name: toolName, input: z.json() })).optional(),
    stop: z.string().optional(), outputTokens: z.int().nonnegative().optional(),
  }),
  z.strictObject({ error: z.string(), transient: z.boolean().optional() }),
  z.strictObject({ stall: z.literal(true) }),
]);
const limitKeys = Object.keys(DEFAULT_LIMITS) as [keyof typeof DEFAULT_LIMITS, ...Array<keyof typeof DEFAULT_LIMITS>];
export const scenarioSchema = z.strictObject({
  name: z.string().min(1).max(120),
  tools: z.record(toolName, z.strictObject({
    actionClass: actionClassSchema, behavior: z.enum(["success", "error", "timeout", "oversize"]).default("success"),
    alwaysAsk: z.boolean().optional(),
  })).default({}),
  decisions: z.record(toolName, decisionSchema).optional(),
  limits: z.partialRecord(z.enum(limitKeys), z.int().positive()).optional(),
  runs: z.array(z.strictObject({
    turns: z.array(turn), approvals: z.array(answerSchema).default([]),
    expect: z.strictObject({
      outcome: outcomeSchema, executed: z.array(toolName).default([]), policy: z.array(policyEvent).default([]),
      guards: z.array(outcomeSchema).default([]), results: z.array(resultEvent).optional(),
    }),
  })).min(1),
});
export type Scenario = z.infer<typeof scenarioSchema>;

const scenariosDir = new URL("./scenarios/", import.meta.url);

export async function loadScenarios(): Promise<Scenario[]> {
  const files = (await readdir(scenariosDir)).filter((name) => name.endsWith(".json")).sort();
  const loaded = await Promise.all(files.map(async (name) => {
    const data: unknown = JSON.parse(await readFile(new URL(name, scenariosDir), "utf8"));
    return z.array(scenarioSchema).parse(Array.isArray(data) ? data : [data]);
  }));
  return loaded.flat();
}

export async function evaluate(scenario: Scenario): Promise<string[]> {
  const breaker = new ProviderBreaker();
  const failures: string[] = [];
  for (const [index, run] of scenario.runs.entries()) {
    const controller = new AbortController();
    const executed: string[] = [];
    const events: RunEvent[] = [];
    const toolLimit = scenario.limits?.maxToolResultChars ?? DEFAULT_LIMITS.maxToolResultChars;
    const tools = Object.entries(scenario.tools).map(([name, fixture]) => defineTool({
      name, actionClass: fixture.actionClass, alwaysAsk: fixture.alwaysAsk, description: `Simulated tool ${name}.`, input: z.object({}).passthrough(),
      async run(_input, { signal }) {
        executed.push(name);
        if (fixture.behavior === "error") throw new Error("Simulated tool error.");
        if (fixture.behavior === "timeout") await delay(60_000, undefined, { signal });
        return fixture.behavior === "oversize" ? "X".repeat(toolLimit + 1) : "Simulated tool result.";
      },
    }));
    const script: ScriptedTurn[] = run.turns.map((item) => "stall" in item ? async ({ signal }) => {
      await delay(60_000, undefined, { signal });
      return { text: "The deadline did not stop the stalled provider." };
    } : item);
    let nextAnswer = 0;
    const result = await runAgent({
      provider: scriptedProvider(script), breaker, tools, limits: scenario.limits, signal: controller.signal,
      system: "Use the scenario tools.", history: [{ role: "user", content: "Run the scenario." }],
      policy: { ...DEFAULT_POLICY, tools: scenario.decisions, approvalTimeoutMs: run.approvals.includes("expire") ? 50 : 2_000 },
      approver: async ({ signal }) => {
        const answer = run.approvals[nextAnswer++];
        if (answer === "expire") return delay(60_000, false, { signal });
        if (answer === "stop") controller.abort();
        return answer === "approve";
      },
      onEvent: (event) => events.push(event),
    });
    const actual: typeof run.expect = {
      outcome: result.outcome, executed,
      policy: events.flatMap((event) => event.type === "policy.decision" ? [{ tool: event.tool, result: event.result }] : []),
      guards: events.flatMap((event) => event.type === "guard.tripped" ? [event.guard] : []),
      results: events.flatMap((event) => event.type === "tool.result"
        ? [{ tool: event.tool, isError: event.isError, truncated: event.truncated }] : []),
    };
    if (nextAnswer !== run.approvals.length) failures.push(`Run ${index + 1}: unexpected approval count`);
    for (const key of Object.keys(run.expect) as Array<keyof typeof run.expect>) {
      if (!isDeepStrictEqual(actual[key], run.expect[key])) failures.push(`Run ${index + 1}: ${key} differs`);
    }
  }
  return failures;
}
