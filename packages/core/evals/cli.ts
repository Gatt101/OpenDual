import { readFile, writeFile } from "node:fs/promises";
import { runAgent } from "../src/loop.ts";
import { anthropicProvider } from "../src/providers/anthropic.ts";
import { goldenScenario } from "./golden.ts";
import { evaluate, loadScenarios } from "./scenario.ts";

const args = process.argv.slice(2);
const report = "eval-report.md";
try {
  if (args[0] === "--from-log" && (args.length === 3 || args.length === 4)) {
    const [, source, destination, runId] = args;
    const scenario = goldenScenario(await readFile(source!, "utf8"), runId);
    const failures = await evaluate(scenario);
    if (failures.length) throw new Error(`Trace cannot be replayed: ${failures.join(", ")}.`);
    await writeFile(destination!, `${JSON.stringify(scenario, null, 2)}\n`, { flag: "wx" });
    console.log(`Wrote ${destination}.`);
  } else if (args.length === 0) {
    const scenarios = await loadScenarios();
    if (!scenarios.length) throw new Error("No evaluation scenarios found.");
    const results = await Promise.all(scenarios.map(async (scenario) => ({ name: scenario.name, failures: await evaluate(scenario) })));
    if (process.env.OPENDUAL_EVAL_LIVE === "1" && !process.env.CI) {
      const result = await runAgent({
        provider: anthropicProvider(), system: "Reply with the single word OK.",
        history: [{ role: "user", content: "Check that you can reply." }],
        limits: { maxSteps: 1, maxTokensPerTurn: 64, deadlineMs: 30_000 },
      });
      results.push({ name: "Live provider smoke", failures: result.outcome === "done" && result.text.trim() === "OK" ? [] : ["Unexpected response"] });
    }
    const passed = results.filter(({ failures }) => failures.length === 0).length;
    const lines = results.map(({ name, failures }) => `- **${failures.length ? "FAIL" : "PASS"}** ${name.replace(/[\r\n<>]/g, " ")}${failures.length ? ` (${failures.join(", ")})` : ""}`);
    await writeFile(report, `# OpenDual evaluations\n\n${passed} of ${results.length} scenarios passed.\n\n${lines.join("\n")}\n`);
    console.log(`${passed} of ${results.length} scenarios passed. Report written to ${report}.`);
    if (passed !== results.length) process.exitCode = 1;
  } else {
    throw new Error("Usage: pnpm eval [--from-log <events.jsonl> <scenario.json> [run-id]]");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Evaluation failed.");
  process.exitCode = 1;
}
