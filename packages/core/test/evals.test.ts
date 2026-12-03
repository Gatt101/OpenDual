import { expect, it } from "vitest";
import { goldenScenario } from "../evals/golden.ts";
import { evaluate, loadScenarios } from "../evals/scenario.ts";

it("passes the checked-in scripted evaluations and their golden trace", async () => {
  const scenarios = await loadScenarios();
  expect(scenarios.length).toBeGreaterThanOrEqual(10);
  const results = await Promise.all(scenarios.map(async (scenario) => ({ name: scenario.name, failures: await evaluate(scenario) })));
  expect(results.filter(({ failures }) => failures.length)).toEqual([]);
  expect(results).toContainEqual({ name: "Golden trace from a completed run", failures: [] });
});

it("replays a converted run with synthetic names, arguments, and answers", async () => {
  const privateInput = "private owner data";
  const privateTool = "owner_specific_tool";
  const call = { tool: privateTool, callId: "private_call_id" };
  const trace = [
    { type: "run.started", provider: "private_provider" },
    { type: "model.response", step: 1, stopReason: "tool_use", inputTokens: 30, outputTokens: 4 },
    { type: "tool.call", step: 1, ...call, input: { privateInput } },
    { type: "policy.decision", ...call, actionClass: "write", decision: "ask", result: "rejected" },
    { type: "tool.result", ...call, isError: true, truncated: false, ms: 3 },
    { type: "model.response", step: 2, stopReason: "end_turn", inputTokens: 60, outputTokens: 6 },
    { type: "run.finished", outcome: "done", steps: 2, outputTokens: 10 },
  ].map((event) => JSON.stringify({ ...event, runId: "private_run", at: 1 })).join("\n");
  const scenario = goldenScenario(trace);
  expect(JSON.stringify(scenario)).not.toMatch(/private|owner_specific_tool/);
  expect(scenario.runs[0]?.approvals).toEqual(["reject"]);
  expect(await evaluate(scenario)).toEqual([]);
});
