import { runEventSchema } from "@opendual/protocol";
import { callKey } from "../src/guards.ts";
import type { RunEvent } from "../src/types.ts";
import { approvalAnswers, scenarioSchema, type Scenario } from "./scenario.ts";

const stopReasons = new Set(["end_turn", "tool_use", "pause_turn", "stop_sequence", "max_tokens", "refusal", "model_context_window_exceeded"]);

/** Rebuild a completed JSONL trace using synthetic names, arguments, outputs, and identifiers. */
export function goldenScenario(jsonl: string, runId?: string): Scenario {
  const events = jsonl.trim().split(/\r?\n/).map((line, index) => {
    try {
      return runEventSchema.parse(JSON.parse(line));
    } catch {
      throw new Error(`Invalid run event on line ${index + 1}.`);
    }
  });
  const terminal = events.findLast((event) => event.type === "run.finished" && (!runId || event.runId === runId));
  if (terminal?.type !== "run.finished" || terminal.outcome !== "done") throw new Error("Select a completed run with outcome done.");
  const trace = events.filter((event) => event.runId === terminal.runId);
  const names = new Map<string, string>();
  const inputs = new Map<string, number>();
  const tools: Scenario["tools"] = {};
  const decisions: NonNullable<Scenario["decisions"]> = {};
  const answers: Scenario["runs"][number]["approvals"] = [];
  const expected: Scenario["runs"][number]["expect"] = { outcome: "done", executed: [], policy: [], guards: [], results: [] };
  const policyByCall = new Map(trace.filter((event) => event.type === "policy.decision").map((event) => [event.callId, event]));
  const resultByCall = new Map(trace.filter((event) => event.type === "tool.result").map((event) => [event.callId, event]));
  const callsByStep = Map.groupBy(trace.filter((event) => event.type === "tool.call"), (event) => event.step);
  const alias = (call: Extract<RunEvent, { type: "tool.call" }>) => {
    const name = names.get(call.tool) ?? `tool_${names.size + 1}`;
    names.set(call.tool, name);
    const key = callKey(call.tool, call.input);
    const input = inputs.get(key) ?? inputs.size + 1;
    inputs.set(key, input);
    return { name, input: { fixture: input } };
  };
  const turns = trace.filter((event) => event.type === "model.response").map((event) => {
    if (event.stopReason && !stopReasons.has(event.stopReason)) throw new Error("This trace contains an unsupported stop reason.");
    const calls = (callsByStep.get(event.step) ?? []).map((call) => {
      const renamed = alias(call);
      const policy = policyByCall.get(call.callId);
      const result = resultByCall.get(call.callId);
      if (!policy || !result) throw new Error("This trace contains a tool call without a policy decision or a result.");
      const ran = policy.result === "allowed" || policy.result === "approved";
      const fixture = {
        actionClass: policy.actionClass,
        behavior: ran && result.isError ? "error" : ran && result.truncated ? "oversize" : "success",
      } as const;
      const previous = tools[renamed.name];
      if (previous && (previous.actionClass !== fixture.actionClass || decisions[renamed.name] !== policy.decision
        || (ran && expected.executed.includes(renamed.name) && previous.behavior !== fixture.behavior))) {
        throw new Error("This trace changes a tool's policy or result behavior during the run.");
      }
      if (!previous || ran) tools[renamed.name] = fixture;
      decisions[renamed.name] = policy.decision;
      if (policy.result in approvalAnswers) answers.push(approvalAnswers[policy.result as keyof typeof approvalAnswers]);
      if (ran) expected.executed.push(renamed.name);
      expected.policy.push({ tool: renamed.name, result: policy.result });
      return renamed;
    });
    return { text: calls.length ? undefined : "Redacted model response.", calls, stop: event.stopReason ?? undefined, outputTokens: event.outputTokens };
  });
  expected.results = trace.filter((event) => event.type === "tool.result").map((event) => ({
    tool: names.get(event.tool)!, isError: event.isError, truncated: event.truncated,
  }));
  return scenarioSchema.parse({ name: "Golden trace from a completed run", tools, decisions, runs: [{ turns, approvals: answers, expect: expected }] });
}
