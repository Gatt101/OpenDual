import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgent } from "@opendual/core/loop";
import { DEFAULT_POLICY, type ApprovalRequest } from "@opendual/core/policy";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import type { MessageParam } from "@opendual/core/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { shellTool } from "../src/shell.ts";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "opendual-shell-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const node = `"${process.execPath}"`;
const signal = new AbortController().signal;

async function runShell(command: string, approve: ((request: ApprovalRequest) => Promise<boolean>) | undefined) {
  const tool = shellTool(dir);
  // Even a policy that allows everything cannot skip the question.
  const policy = { ...DEFAULT_POLICY, classes: { read: "allow", write: "allow", external: "allow", commitment: "allow" } as const, tools: { run_shell: "allow" as const } };
  const result = await runAgent({
    provider: scriptedProvider([call({ name: "run_shell", input: { command } }), say("done")]),
    system: "test", history: [{ role: "user", content: "run it" }], tools: [tool], policy, approver: approve,
  });
  const results = result.added.findLast((message: MessageParam) => message.role === "user")!.content as Array<{ content: string; is_error?: boolean }>;
  return results[0]!;
}

it("keeps the start and the end of a long output, where the error is, even through the harness's own limit", async () => {
  // writeSync, because console.log queues what does not fit, and then Node's own console.error goes ahead of it.
  const result = await runShell(`${node} -e "const { writeSync } = require('fs'); writeSync(1, 'first line\\n'); for (let i = 0; i < 9000; i++) writeSync(1, 'building part ' + i + '\\n'); writeSync(2, 'Error: missing font\\n')"`, async () => true);
  expect(result.content).toMatch(/^Exit code 0\nfirst line\n/);
  expect(result.content).toMatch(/\[cut: \d+ characters left out here\]/);
  expect(result.content).toContain("building part 8999\n");
  expect(result.content).toContain("Error: missing font\n");
  if (process.platform !== "win32") expect(result.content.trimEnd()).toMatch(/building part 8999\nError: missing font$/);
  expect(result.content).not.toContain("[truncated");
});

describe("run_shell", () => {
  it("asks the owner before every command, even when the policy allows it", async () => {
    const asked: ApprovalRequest[] = [];
    const result = await runShell(`${node} -e "console.log('hi from shell')"`, async (request) => {
      asked.push(request);
      return true;
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.input).toEqual({ command: `${node} -e "console.log('hi from shell')"` });
    expect(result.content).toContain("Exit code 0");
    expect(result.content).toContain("hi from shell");
  });

  it("does not run when the owner says no or nobody can answer", async () => {
    expect((await runShell(`${node} -e "1"`, async () => false)).content).toContain("rejected");
    expect((await runShell(`${node} -e "1"`, undefined)).content).toContain("denied");
  });

  it("stops a command that runs too long", async () => {
    const tool = shellTool(dir, { timeoutMs: 300 });
    const started = Date.now();
    await expect(tool.run({ command: `${node} -e "console.log('started'); setTimeout(() => {}, 20000)"` }, { signal }))
      .rejects.toThrow(/Timed out[\s\S]*started/);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("returns soon after the command exits, even if something it started keeps the output open", async () => {
    const tool = shellTool(dir);
    const started = Date.now();
    const background = "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'inherit' }).unref(); console.log('parent done')";
    expect(await tool.run({ command: `${node} -e "${background}"` }, { signal })).toContain("parent done");
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("stops a running command when the run is stopped", async () => {
    const controller = new AbortController();
    const running = shellTool(dir).run({ command: `${node} -e "setTimeout(() => {}, 20000)"` }, { signal: controller.signal });
    setTimeout(() => controller.abort(), 300);
    await expect(running).rejects.toThrow("Stopped");
  });

  it("caps the output and hides secret-looking environment variables", async () => {
    process.env.OPENDUAL_TEST_API_KEY = "sk-test-hidden";
    try {
      const tool = shellTool(dir, { maxOutputChars: 50 });
      const shown = await tool.run({ command: `${node} -e "console.log(process.env.OPENDUAL_TEST_API_KEY ?? 'no key'); console.log('y'.repeat(500))"` }, { signal });
      expect(shown).toContain("no key");
      expect(shown).not.toContain("sk-test-hidden");
      expect(shown).toMatch(/\[cut: \d+ characters left out here\]/);
    } finally {
      delete process.env.OPENDUAL_TEST_API_KEY;
    }
  });
});
