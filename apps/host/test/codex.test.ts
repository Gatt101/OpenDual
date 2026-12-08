// The Codex engine against a fake `codex` program: how it is called, what streams back, and what Codex never gets.
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_POLICY } from "@opendual/core/policy";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import {
  approvalSchema, approvalsSchema, codexStatusSchema, conversationSchema, messagesSchema, modelsSchema, runSchema, runsSchema, settingsSchema,
  streamEventSchema, workspaceStatusSchema, type Run,
} from "@opendual/protocol";
import { afterEach, expect, it, vi } from "vitest";
import type { ZodType } from "zod";
import { readToken } from "../src/config.ts";
import { startHost, type HostOptions, type OpenDualHost } from "../src/host.ts";

const asOwner = (event: object) => ({ presence: { kind: "desktop", name: "Test", can: ["text", "owner"] }, event });

const fake = fileURLToPath(new URL("./fake-codex.mjs", import.meta.url));
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.unstubAllEnvs();
});

async function codexHost(extra: Partial<HostOptions> = {}, settings: Partial<HostOptions["initialSettings"]> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "opendual-codex-"));
  const workspace = await mkdtemp(join(tmpdir(), "opendual-workspace-"));
  const log = join(dataDir, "..", `${dataDir.split(/[\\/]/).at(-1)}-calls.jsonl`);
  const env = { ...process.env, FAKE_CODEX_LOG: log, OPENAI_API_KEY: "must-not-reach-codex", COMPOSIO_API_KEY: "must-not-reach-codex" };
  const host: OpenDualHost = await startHost({
    dataDir, port: 0, tools: [],
    codex: { command: { file: process.execPath, args: [fake] }, workspace, env },
    initialSettings: { provider: "codex", model: "default", effort: "medium", policy: DEFAULT_POLICY, ...settings },
    ...extra,
  });
  cleanup.push(async () => {
    await host.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
    await rm(log, { force: true });
  });
  const auth = { Authorization: `Bearer ${readToken(dataDir)}` };
  async function json<T>(path: string, schema: ZodType<T>, method = "GET", body?: object): Promise<T> {
    const response = await fetch(`${host.url}${path}`, {
      method, headers: { ...auth, ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body),
    });
    expect(response.ok, `${method} ${path}: ${response.status}`).toBe(true);
    return schema.parse(await response.json());
  }
  async function finished(runId: string): Promise<Run> {
    for (let attempt = 0; attempt < 200; attempt++) {
      const run = await json(`/v1/runs/${runId}`, runSchema);
      if (run.status === "finished") return run;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("run did not finish");
  }
  const calls = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as {
    args: string[]; input: string; openaiKey: string | null; composioKey: string | null;
    threadRequest: { method: string; params: Record<string, unknown> }; turn: Record<string, unknown>;
  });
  async function* events(conversationId: string, after = 0) {
    const controller = new AbortController();
    try {
      const response = await fetch(`${host.url}/v1/events?conversationId=${conversationId}&presence=desktop&can=text,owner`, {
        headers: { ...auth, "Last-Event-ID": String(after) }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4_000)]),
      });
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      let buffer = "";
      for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const data = frame.split("\n").find((line) => line.startsWith("data: "));
          if (data) yield streamEventSchema.parse(JSON.parse(data.slice(6)));
        }
      }
    } finally {
      controller.abort();
    }
  }
  return { host, json, finished, calls, workspace, events };
}

it("resumes a Codex thread with its current message and reply style", async () => {
  const app = await codexHost();
  const conversation = await app.json("/v1/conversations", conversationSchema, "POST", { title: "Codex" });
  const base = `/v1/conversations/${conversation.id}`;

  const first = await app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "owner.message", conversationId: conversation.id, text: "What is in this folder?" }));
  expect(await app.finished(first.id)).toMatchObject({ outcome: "done", error: null });
  const second = await app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "owner.message", conversationId: conversation.id, text: "And now?" }));
  expect(await app.finished(second.id)).toMatchObject({ outcome: "done" });

  const [one, two] = app.calls();
  expect(one!.args).toEqual(["app-server", "--listen", "stdio://"]);
  expect(one!.threadRequest).toMatchObject({ method: "thread/start", params: { cwd: app.workspace, sandbox: "read-only", approvalPolicy: "never" } });
  expect(one!.turn).toMatchObject({ effort: "medium", sandboxPolicy: { type: "readOnly", networkAccess: false } });
  expect(one!.input).toContain("<assistant_instructions>");
  expect(one!.input).toContain("Skip the self-introduction unless asked.");
  expect(one!.input.endsWith("What is in this folder?")).toBe(true);
  expect(two!.threadRequest).toMatchObject({ method: "thread/resume", params: { threadId: "thread-1" } });
  expect(two!.input).toBe("<reply_style>\nReply directly in the first person. Skip the self-introduction unless asked.\n</reply_style>\n\nAnd now?");
  // API keys stay out of Codex, so it runs on the owner's own Codex sign-in.
  expect([one!.openaiKey, two!.openaiKey]).toEqual([null, null]);
  expect([one!.composioKey, two!.composioKey]).toEqual([null, null]);

  const messages = await app.json(`${base}/messages`, messagesSchema);
  expect(messages.filter((message) => message.role === "assistant").map((message) => message.text)).toEqual(["Hello from thread-1", "Hello from thread-1"]);
});

it("changes workspace access for subsequent runs and gives Codex the bounded write policy", async () => {
  const app = await codexHost({}, { model: "gpt-test" });
  const workspace = await app.json("/v1/workspace", workspaceStatusSchema);
  expect(workspace).toEqual({ provider: "codex", path: app.workspace, codexSandbox: "read-only" });
  await app.json("/v1/workspace", workspaceStatusSchema, "PUT", { codexSandbox: "workspace-write" });
  const conversation = await app.json("/v1/conversations", conversationSchema, "POST", { title: "Edit" });
  const run = await app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "owner.message", conversationId: conversation.id, text: "Write a file" }));
  await app.finished(run.id);
  expect(app.calls()[0]).toMatchObject({
    threadRequest: { params: { sandbox: "workspace-write", model: "gpt-test" } },
    turn: { cwd: app.workspace, sandboxPolicy: {
      type: "workspaceWrite", writableRoots: [app.workspace], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true,
    } },
  });
  expect(readFileSync(join(app.workspace, "hello.txt"), "utf8")).toBe("Fixture file written.");
});

it("delivers a true reply delta over SSE before the run finishes and replays from the cursor", async () => {
  const app = await codexHost();
  const conversation = await app.json("/v1/conversations", conversationSchema, "POST", { title: "Live" });
  expect((await fetch(`${app.host.url}/v1/events?conversationId=${conversation.id}`)).status).toBe(401);
  const run = await app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "owner.message", conversationId: conversation.id, text: "Hold the reply" }));
  let cursor = 0;
  for await (const event of app.events(conversation.id)) {
    if (event.data.type !== "text.delta") continue;
    expect(event.data.delta).toBe("Hello ");
    expect(await app.json(`/v1/runs/${run.id}`, runSchema)).toMatchObject({ status: "running" });
    cursor = event.seq;
    break;
  }
  expect(cursor).toBeGreaterThan(0);
  writeFileSync(join(app.workspace, "release-reply"), "");
  const remaining: string[] = [];
  for await (const event of app.events(conversation.id, cursor)) {
    expect(event.seq).toBeGreaterThan(cursor);
    if (event.data.type === "text.delta") remaining.push(event.data.delta);
    if (event.data.type === "run.updated" && event.data.run.status === "finished") break;
  }
  expect(remaining).toEqual(["from thread-1"]);
});

it("stops a streaming Codex run and keeps its partial reply", async () => {
  const app = await codexHost();
  const conversation = await app.json("/v1/conversations", conversationSchema, "POST", { title: "Stop" });
  const base = `/v1/conversations/${conversation.id}`;
  const run = await app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "owner.message", conversationId: conversation.id, text: "Hold the reply" }));
  for await (const event of app.events(conversation.id)) {
    if (event.data.type !== "text.delta") continue;
    await app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "run.stop", runId: run.id }));
    break;
  }
  expect(await app.finished(run.id)).toMatchObject({ outcome: "stopped" });
  expect((await app.json(`${base}/messages`, messagesSchema)).at(-1)).toMatchObject({ role: "assistant", text: "Hello" });
});

it("lists the models the owner's Codex plan offers, for the picker in Settings", async () => {
  const app = await codexHost();
  expect(await app.json("/v1/models", modelsSchema, "POST", { provider: "codex" })).toEqual({ models: [
    { id: "gpt-a", name: "GPT-A", isDefault: true },
    { id: "gpt-b", name: "GPT-B", isDefault: false },
  ] });
});

it("says whether Codex is installed and signed in, without exposing anything else", async () => {
  const app = await codexHost();
  expect(await app.json("/v1/engines/codex", codexStatusSchema)).toEqual({ found: true, signedIn: "Logged in using ChatGPT" });
});

it("explains a missing Codex instead of failing silently", async () => {
  vi.stubEnv("OPENDUAL_CODEX_PATH", join(tmpdir(), "no-such-codex.exe"));
  const app = await codexHost({ codex: { workspace: tmpdir() } });
  const conversation = await app.json("/v1/conversations", conversationSchema, "POST", { title: "Missing" });
  const run = await app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "owner.message", conversationId: conversation.id, text: "Hi" }));
  expect(await app.finished(run.id)).toMatchObject({ outcome: "provider_error", error: expect.stringContaining("Codex was not found") });
});

it("delivers a reminder without a model call while Codex is selected", async () => {
  let time = Date.parse("2026-12-03T09:00:00Z");
  let tick: (() => void) | undefined;
  const clock = { now: () => time, poll: (callback: () => void) => { tick = callback; return () => { tick = undefined; }; } };
  const app = await codexHost({
    scheduleClock: clock, tools: undefined,
    provider: scriptedProvider([call({ name: "remind_me", input: { at: "2026-12-03T09:01:00Z", text: "Stretch" } }), say("Set.")]),
  }, { provider: "anthropic", model: "claude-test" });
  const conversation = await app.json("/v1/conversations", conversationSchema, "POST", { title: "Reminder" });
  const base = `/v1/conversations/${conversation.id}`;
  const run = await app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "owner.message", conversationId: conversation.id, text: "Remind me to stretch" }));
  for (let attempt = 0; attempt < 200; attempt++) {
    const [pending] = (await app.json(`${base}/approvals`, approvalsSchema)).filter((approval) => approval.status === "pending");
    if (pending) {
      await app.json("/v1/presence/events", approvalSchema, "POST", asOwner({ type: "approval.answer", approvalId: pending.id, decision: "approve" }));
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  await app.finished(run.id);
  const current = await app.json("/v1/settings", settingsSchema);
  await app.json("/v1/settings", settingsSchema, "PUT", { ...current, provider: "codex", model: "default" });
  time += 60_000;
  tick?.();
  const runs = await app.json(`${base}/runs`, runsSchema);
  expect(runs[0]!.origin).toEqual({ type: "message", presence: "desktop" });
  expect(runs[1]!.origin).toEqual({ type: "schedule", kind: "reminder", routineId: expect.any(String) });
  expect(await app.finished(runs[1]!.id)).toMatchObject({ outcome: "done" });
  const messages = await app.json(`${base}/messages`, messagesSchema);
  expect(messages.at(-1)).toMatchObject({ role: "assistant", text: "Reminder: Stretch" });
});
