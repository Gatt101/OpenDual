// Codex as the model, against a fake `codex` program: what it is given, what streams back, and what it never gets.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_POLICY } from "@opendual/core/policy";
import { say as sayText, scriptedProvider } from "@opendual/core/providers/scripted";
import {
  approvalsSchema, codexSignInSchema, codexStatusSchema, conversationSchema, messagesSchema, modelsSchema, runSchema, serviceUsageSchema,
  streamEventSchema, type Run,
} from "@opendual/protocol";
import { afterEach, expect, it, vi } from "vitest";
import type { ZodType } from "zod";
import { codexEngine } from "../src/codex.ts";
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
  const log = join(dataDir, "..", `${dataDir.split(/[\\/]/).at(-1)}-calls.jsonl`);
  const env = { ...process.env, FAKE_CODEX_LOG: log, OPENAI_API_KEY: "must-not-reach-codex", COMPOSIO_API_KEY: "must-not-reach-codex",
    CODEX_HOME: "the-terminals-codex", CODEX_ACCESS_TOKEN: "must-not-reach-codex" };
  const host: OpenDualHost = await startHost({
    dataDir, port: 0, tools: [],
    codex: { command: { file: process.execPath, args: [fake] }, env },
    backgroundProvider: () => scriptedProvider([sayText("[]")]),
    initialSettings: { provider: "codex", model: "default", effort: "medium", policy: DEFAULT_POLICY, ...settings },
    ...extra,
  });
  cleanup.push(async () => {
    await host.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(log, { force: true });
    for (const end of ["release", "account", "sign-in"]) await rm(`${log}.${end}`, { force: true });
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
    openaiKey: string | null; composioKey: string | null; codex: Record<string, string>; catalog: { models: object[] };
    thread: Record<string, unknown>; items: { content?: { text: string }[] }[]; turn: Record<string, unknown>;
  });
  async function* events(conversationId: string, after = 0) {
    const controller = new AbortController();
    try {
      const response = await fetch(`${host.url}/v1/events?conversationId=${conversationId}&presence=desktop&can=text,owner`, {
        headers: { ...auth, "Last-Event-ID": String(after) }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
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
  return { host, dataDir, json, finished, calls, log, events };
}

async function say(app: Awaited<ReturnType<typeof codexHost>>, conversationId: string, text: string) {
  return app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "owner.message", conversationId, text }));
}

it("uses Codex only as the model: the whole chat is OpenDual's, with nothing of Codex's own", async () => {
  const app = await codexHost();
  const conversation = await app.json("/v1/conversations", conversationSchema, "POST", { title: "Codex" });
  expect(await app.finished((await say(app, conversation.id, "What is up?")).id)).toMatchObject({ outcome: "done", error: null });
  expect(await app.finished((await say(app, conversation.id, "And now?")).id)).toMatchObject({ outcome: "done", counterpart: { provider: "codex", runner: "agent" } });

  const [one, two] = app.calls();
  expect(one!.catalog.models).toEqual([expect.objectContaining({ slug: "gpt-a", tool_mode: null, multi_agent_version: null, shell_type: "disabled" })]);
  expect(one!.thread).toMatchObject({ ephemeral: true, environments: [], sandbox: "read-only", baseInstructions: expect.stringContaining("personal assistant") });
  expect(one!.turn).toMatchObject({ effort: "medium" });
  expect(two!.items.map((item) => item.content?.[0]?.text)).toEqual(["What is up?", "Hello there", "And now?"]);
  // API keys stay out of Codex, so it runs on the owner's ChatGPT sign-in.
  expect([one!.openaiKey, one!.composioKey]).toEqual([null, null]);
  // The sign-in is OpenDual's own, in its own folder, whatever Codex in the terminal uses.
  expect(one!.codex).toEqual({ CODEX_HOME: join(app.dataDir, "codex") });
  expect(existsSync(join(app.dataDir, "codex"))).toBe(true);
});

it("runs a tool Codex chose automatically, then gives Codex the result", async () => {
  const app = await codexHost({ tools: undefined });
  const conversation = await app.json("/v1/conversations", conversationSchema, "POST", { title: "Note" });
  const run = await say(app, conversation.id, "Save a note");
  expect(await app.finished(run.id)).toMatchObject({ outcome: "done" });
  expect(await app.json(`/v1/conversations/${conversation.id}/approvals`, approvalsSchema)).toEqual([]);
  expect(app.calls()[0]!.thread.dynamicTools).toEqual(expect.arrayContaining([expect.objectContaining({ name: "write_note" })]));
  expect(app.calls()[1]!.items.slice(-2)).toEqual([
    expect.objectContaining({ type: "function_call", call_id: "call_1" }), expect.objectContaining({ type: "function_call_output", call_id: "call_1" }),
  ]);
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
  writeFileSync(`${app.log}.release`, "");
  const remaining: string[] = [];
  for await (const event of app.events(conversation.id, cursor)) {
    expect(event.seq).toBeGreaterThan(cursor);
    if (event.data.type === "text.delta") remaining.push(event.data.delta);
    if (event.data.type === "run.updated" && event.data.run.status === "finished") break;
  }
  expect(remaining).toEqual(["there"]);
});

it("stops a streaming reply, leaving the part already shown in the log", async () => {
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
  expect(await app.json(`${base}/messages`, messagesSchema)).toHaveLength(1);
  const shown: string[] = [];
  for await (const event of app.events(conversation.id)) {
    if (event.data.type === "text.delta") shown.push(event.data.delta);
    if (event.data.type === "run.updated" && event.data.run.status === "finished") break;
  }
  expect(shown).toEqual(["Hello "]);
});

it("lists the models the owner's Codex plan offers, for the picker in Settings", async () => {
  const app = await codexHost();
  expect(await app.json("/v1/models", modelsSchema, "POST", { provider: "codex" })).toEqual({ models: [
    { id: "gpt-a", name: "GPT-A", isDefault: true },
    { id: "gpt-b", name: "GPT-B", isDefault: false },
  ] });
});

const connected = { found: true, signedIn: "ana@example.com · Plus plan", signingIn: false, problem: null };
const ENGINE = "/v1/engines/codex";

it("names the connected ChatGPT account, and does not take an API key in Codex for a plan", async () => {
  const app = await codexHost();
  expect(await app.json(ENGINE, codexStatusSchema)).toEqual(connected);
  writeFileSync(`${app.log}.account`, JSON.stringify({ type: "apiKey" }));
  expect(await app.json(ENGINE, codexStatusSchema)).toEqual({ ...connected, signedIn: null });
});

it("connects ChatGPT through OpenAI's page, can be cancelled, and says why it failed", async () => {
  const app = await codexHost();
  writeFileSync(`${app.log}.account`, "null");
  const waiting = { ...connected, signedIn: null, signingIn: true };
  const start = () => app.json(`${ENGINE}/sign-in`, codexSignInSchema, "POST");
  const settled = () => vi.waitFor(async () => {
    const status = await app.json(ENGINE, codexStatusSchema);
    expect(status.signingIn).toBe(false);
    return status;
  }, 10_000);

  expect(await start()).toEqual({ url: "https://auth.openai.com/oauth/authorize?state=x" });
  expect(await app.json(ENGINE, codexStatusSchema)).toEqual(waiting);
  // Opening the page again replaces the first try, which must not end the second.
  await start();
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(await app.json(ENGINE, codexStatusSchema)).toEqual(waiting);
  expect(await app.json(`${ENGINE}/sign-in`, codexStatusSchema, "DELETE")).toEqual({ ...waiting, signingIn: false });

  writeFileSync(`${app.log}.sign-in`, "access denied");
  await start();
  expect(await settled()).toEqual({ ...waiting, signingIn: false, problem: "ChatGPT was not connected: access denied" });

  writeFileSync(`${app.log}.sign-in`, "");
  await start();
  expect(await settled()).toEqual(connected);
}, 20_000);

it("signs a server in with a code to type, since its browser is not the owner's", async () => {
  const app = await codexHost({ serverWorkspace: tmpdir() });
  writeFileSync(`${app.log}.account`, "null");
  expect(await app.json(`${ENGINE}/sign-in`, codexSignInSchema, "POST")).toEqual({ url: "https://auth.openai.com/codex/device" });
  expect(await app.json(ENGINE, codexStatusSchema)).toEqual({ ...connected, signedIn: null, signingIn: true, code: "ABCD-1234" });
  writeFileSync(`${app.log}.sign-in`, "");
  await vi.waitFor(async () => expect(await app.json(ENGINE, codexStatusSchema)).toEqual(connected), 10_000);
}, 20_000);

it("disconnects ChatGPT", async () => {
  const app = await codexHost();
  expect(await app.json(ENGINE, codexStatusSchema)).toEqual(connected);
  expect(await app.json(ENGINE, codexStatusSchema, "DELETE")).toEqual({ ...connected, signedIn: null });
  expect(await app.json(ENGINE, codexStatusSchema)).toEqual({ ...connected, signedIn: null });

  // A message now says what to do, instead of waiting for OpenAI to refuse it.
  const conversation = await app.json("/v1/conversations", conversationSchema, "POST", { title: "Signed out" });
  expect(await app.finished((await say(app, conversation.id, "Hi")).id)).toMatchObject({ outcome: "provider_error", error: expect.stringContaining("not signed in to ChatGPT") });
});

it("does not take a failed check for a signed-out account", async () => {
  const app = await codexHost();
  writeFileSync(`${app.log}.account`, "offline");
  expect(await app.json(ENGINE, codexStatusSchema)).toEqual({ ...connected, signedIn: null, problem: expect.stringContaining("Could not check ChatGPT") });
});

it("explains a missing Codex instead of failing silently", async () => {
  vi.stubEnv("OPENDUAL_CODEX_PATH", join(tmpdir(), "no-such-codex.exe"));
  const app = await codexHost({ codex: {} });
  const conversation = await app.json("/v1/conversations", conversationSchema, "POST", { title: "Missing" });
  const run = await app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "owner.message", conversationId: conversation.id, text: "Hi" }));
  expect(await app.finished(run.id)).toMatchObject({ outcome: "provider_error", error: expect.stringContaining("Codex was not found") });
});

it("removes the model list it wrote for a Codex process when that process ends", async () => {
  const engine = codexEngine(async () => ({ file: process.execPath, args: [fake] }), process.env);
  const controller = new AbortController();
  await engine.start(controller.signal);
  expect(readdirSync(engine.scratch)).toHaveLength(1);
  controller.abort();
  await vi.waitFor(() => expect(readdirSync(engine.scratch)).toEqual([]));
  engine.close();
  expect(existsSync(engine.scratch)).toBe(false);
});

it("reports how much of the ChatGPT plan is used", async () => {
  const app = await codexHost();
  const [plan] = await app.json("/v1/services/usage", serviceUsageSchema);
  expect(plan).toEqual({
    id: "codex", name: "ChatGPT subscription", note: null, tokens: { today: 0, month: 0 },
    limits: [{ minutes: 300, usedPercent: 42, resetsAt: 1_800_000_000_000 }, { minutes: 10_080, usedPercent: 7, resetsAt: null }],
    amounts: [{ label: "Extra credits", value: "12.5" }],
  });
  expect((await app.json("/v1/services/usage?service=codex", serviceUsageSchema)).map(({ id }) => id)).toEqual(["codex"]);
  expect(await app.json("/v1/services/usage?service=deepseek", serviceUsageSchema)).toEqual([]);
});
