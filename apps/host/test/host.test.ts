import { randomUUID } from "node:crypto";
import { on } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_POLICY } from "@opendual/core/policy";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import { defineTool } from "@opendual/core/tools";
import {
  approvalSchema, approvalsSchema, commitmentsSchema, conversationSchema, conversationsSchema, messagesSchema,
  routineSchema, routinesSchema, runSchema, runsSchema, settingsSchema, streamEventSchema, type Approval, type Run, type StreamEvent,
} from "@opendual/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { z, type ZodType } from "zod";
import { readToken } from "../src/config.ts";
import { startHost, type HostOptions, type OpenDualHost } from "../src/host.ts";
import { HISTORY_CHARS } from "../src/memory.ts";
import { INTERRUPTED_NOTE } from "../src/run-manager.ts";
import { SqliteStore } from "../src/sqlite-store.ts";

const asOwner = (event: object) => ({ presence: { kind: "desktop", name: "Test", can: ["text", "owner"] }, event });

const hosts: OpenDualHost[] = [];
const dirs: string[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const host of hosts.splice(0).reverse()) await host.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function directory(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "opendual-host-"));
  dirs.push(dir);
  return dir;
}

async function fixture(options: Omit<HostOptions, "port" | "dataDir">, dataDir?: string) {
  dataDir ??= await directory();
  const host = await startHost({ ...options, dataDir, port: 0 });
  hosts.push(host);
  const token = readToken(dataDir);
  const auth = { Authorization: `Bearer ${token}` };
  async function raw(path: string, method = "GET", body?: object): Promise<Response> {
    return fetch(host.url + path, {
      method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(4000),
      headers: body ? { ...auth, "Content-Type": "application/json" } : auth,
    });
  }
  async function json<T>(path: string, schema: ZodType<T>, method = "GET", body?: object): Promise<T> {
    const response = await raw(path, method, body);
    const data: unknown = await response.json();
    expect(response.ok, JSON.stringify(data)).toBe(true);
    return schema.parse(data);
  }
  const create = (title = "Test conversation") => json("/v1/conversations", conversationSchema, "POST", { title });
  const send = (id: string, text: string) => json("/v1/presence/events", runSchema, "POST", asOwner({ type: "owner.message", conversationId: id, text }));
  function stream(conversationId: string, after = 0, presence = { presence: "desktop", can: "text,owner" }) {
    const url = new URL("/v1/stream", host.url);
    url.protocol = "ws:";
    url.search = new URLSearchParams({ conversationId, after: String(after), ...presence }).toString();
    const socket = new WebSocket(url, { headers: auth });
    sockets.push(socket);
    const events = on(socket, "message", { close: ["close"], signal: AbortSignal.timeout(4000) });
    const received: StreamEvent[] = [];
    async function until(predicate: (event: StreamEvent) => boolean): Promise<StreamEvent> {
      for (;;) {
        const item = await events.next();
        if (item.done) throw new Error("WebSocket closed before the expected event.");
        const event = streamEventSchema.parse(JSON.parse(String(item.value[0])));
        received.push(event);
        if (predicate(event)) return event;
      }
    }
    return { until, received };
  }
  return { host, dataDir, token, raw, json, create, send, stream };
}

function testTool(run = vi.fn(() => "Saved.")) {
  return { run, tool: defineTool({
    name: "save", description: "Save a test value.", actionClass: "write",
    input: z.object({ text: z.string() }), run,
  }) };
}

const finished = (runId: string) => (event: StreamEvent) =>
  event.runId === runId && event.data.type === "run.updated" && event.data.run.status === "finished";

it("redacts provider error detail before streaming or persisting it", async () => {
  const credential = "fixture-credential";
  const app = await fixture({
    provider: scriptedProvider([{ error: `Invalid key: ${credential}`, transient: false }]),
    redactProviderError: (detail) => detail.replaceAll(credential, "[redacted]"),
  });
  const conversation = await app.create();
  const updates = app.stream(conversation.id);
  const run = await app.send(conversation.id, "Hello.");
  await updates.until(finished(run.id));
  expect(JSON.stringify(updates.received)).not.toContain(credential);
  const saved = await app.json(`/v1/runs/${run.id}`, runSchema);
  expect(saved).toMatchObject({ outcome: "provider_error", error: "Invalid key: [redacted]" });
});

it("takes owner events only from owner presences and leaves meeting events unhandled", async () => {
  const app = await fixture({ provider: scriptedProvider([say("Hi.")]) });
  const conversation = await app.create();
  const meeting = { kind: "meeting", name: "Standup", can: ["speak", "show"] };
  const asMeeting = (event: object) => app.raw("/v1/presence/events", "POST", { presence: meeting, event });
  expect((await asMeeting({ type: "owner.message", conversationId: conversation.id, text: "Hi" })).status).toBe(403);
  // A meeting cannot claim to be the owner, on the events endpoint or on the stream.
  const claimed = { presence: { ...meeting, can: ["speak", "owner"] }, event: { type: "run.stop", runId: randomUUID() } };
  expect((await app.raw("/v1/presence/events", "POST", claimed)).status).toBe(400);
  expect((await app.raw(`/v1/events?conversationId=${conversation.id}&presence=meeting&can=owner`)).status).toBe(400);
  expect((await asMeeting({ type: "meeting.question", conversationId: conversation.id, meetingId: "m1", from: "Ana", text: "Ready?" })).status)
    .toBe(501);
  expect((await app.raw("/v1/presence/events", "POST", asOwner({ type: "owner.message", conversationId: randomUUID(), text: "Hi" }))).status)
    .toBe(404);
  expect((await app.raw("/v1/presence/events", "POST", asOwner({ type: "unknown" }))).status).toBe(400);
  expect((await app.raw(`/v1/conversations/${conversation.id}/messages`, "POST", { text: "Hi" })).status).toBe(404);
  expect(await app.json(`/v1/conversations/${conversation.id}/runs`, runsSchema)).toEqual([]);
});

it("sends owner speech to the real-time lane and typed messages to the normal lane", async () => {
  const app = await fixture({ provider: scriptedProvider([say("Hi."), say("Hello.")]) });
  const conversation = await app.create();
  const post = (type: string) => app.json("/v1/presence/events", runSchema, "POST", asOwner({ type, conversationId: conversation.id, text: "Hi" }));
  expect((await post("owner.speech")).lane).toBe("realtime");
  expect((await post("owner.message")).lane).toBe("normal");
});

it("sends a presence only the actions it can receive, live and on replay", async () => {
  const { tool } = testTool();
  const app = await fixture({ tools: [tool], provider: scriptedProvider([call({ name: "save", input: { text: "secret input" } }), say("Saved.")]) });
  const conversation = await app.create();
  const desk = app.stream(conversation.id);
  const listener = app.stream(conversation.id, 0, { presence: "voice", can: "text" });
  const run = await app.send(conversation.id, "Save it.");
  const pending = await desk.until((event) => event.data.type === "approval.updated");
  if (pending.data.type !== "approval.updated") throw new Error("Expected an approval.");
  await app.json("/v1/presence/events", approvalSchema, "POST", asOwner({ type: "approval.answer", approvalId: pending.data.approval.id, decision: "approve" }));
  await listener.until(finished(run.id));
  const replay = app.stream(conversation.id, 0, { presence: "voice", can: "" });
  await replay.until(finished(run.id));
  const types = (events: StreamEvent[]) => new Set(events.map((event) => event.data.type));
  expect(types(listener.received)).toEqual(new Set(["run.updated", "text.delta"]));
  expect(JSON.stringify(listener.received)).not.toContain("secret input");
  expect(types(replay.received)).toEqual(new Set(["run.updated"]));
});

it("streams, persists, and replays an approval and completed run over HTTP and WebSocket", async () => {
  const { tool, run: save } = testTool();
  const app = await fixture({ tools: [tool], provider: scriptedProvider([
    call({ name: "save", input: { text: "test value" } }), say("Saved the value."),
  ]) });
  const conversation = await app.create();
  const ws = app.stream(conversation.id);
  const run = await app.send(conversation.id, "Save a value.");
  const pending = await ws.until((event) => event.data.type === "approval.updated" && event.data.approval.status === "pending");
  if (pending.data.type !== "approval.updated") throw new Error("Expected an approval.");
  const approvalId = pending.data.approval.id;
  expect(save).not.toHaveBeenCalled();
  expect(await app.json(`/v1/conversations/${conversation.id}/approvals`, approvalsSchema)).toEqual([pending.data.approval]);
  const approved = await app.json("/v1/presence/events", approvalSchema, "POST", asOwner({ type: "approval.answer", approvalId: approvalId, decision: "approve" }));
  expect(approved.status).toBe("approved");
  const terminal = await ws.until(finished(run.id));
  expect(terminal.data).toMatchObject({ type: "run.updated", run: { outcome: "done" } });
  expect(await app.json(`/v1/runs/${run.id}`, runSchema)).toMatchObject({ status: "finished", outcome: "done" });
  expect(save).toHaveBeenCalledTimes(1);
  expect(ws.received.map((event) => event.data)).toContainEqual({ type: "text.delta", delta: "Saved the value." });
  expect(ws.received.some((event) => event.data.type === "harness.event" && event.data.event.runId === run.id)).toBe(true);
  const replay = app.stream(conversation.id, pending.seq);
  await replay.until(finished(run.id));
  expect(replay.received).toEqual(ws.received.filter((event) => event.seq > pending.seq));
  expect(await app.json(`/v1/conversations/${conversation.id}/messages`, messagesSchema)).toMatchObject([
    { role: "user", text: "Save a value." }, { role: "assistant", text: "Saved the value." },
  ]);
  const duplicate = await app.raw("/v1/presence/events", "POST", asOwner({ type: "approval.answer", approvalId: approvalId, decision: "reject" }));
  expect(duplicate.status).toBe(409);
});

it("keeps transcripts, model history, settings, and the token across restarts", async () => {
  const first = await fixture({ provider: scriptedProvider([say("First answer")]) });
  const conversation = await first.create("Persistent");
  const original = await first.send(conversation.id, "First message");
  await first.stream(conversation.id).until(finished(original.id));
  const settings = await first.json("/v1/settings", settingsSchema);
  await first.json("/v1/settings", settingsSchema, "PUT", { ...settings, effort: "low" });
  await first.host.close();

  const provider = scriptedProvider([say("Second answer")]);
  const second = await fixture({ provider }, first.dataDir);
  expect(second.token).toBe(first.token);
  expect(await second.json("/v1/settings", settingsSchema)).toEqual({ ...settings, effort: "low" });
  expect(await second.json("/v1/conversations", conversationsSchema)).toEqual([conversation]);
  expect(await second.json(`/v1/conversations/${conversation.id}/messages`, messagesSchema)).toMatchObject([
    { text: "First message" }, { text: "First answer" },
  ]);
  const later = await second.send(conversation.id, "Second message");
  const replay = second.stream(conversation.id);
  await replay.until(finished(later.id));
  expect(replay.received.some(finished(original.id))).toBe(true);
  expect(provider.requests[0]?.messages).toMatchObject([
    { role: "user", content: "First message" }, { role: "assistant" }, { role: "user", content: "Second message" },
  ]);
});

it("requires loopback Host and bearer authentication on HTTP and WebSocket", async () => {
  const app = await fixture({ provider: scriptedProvider([]) });
  const conversation = await app.create();
  expect(new URL(app.host.url).hostname).toBe("127.0.0.1");
  const unauthorized = await fetch(app.host.url + "/v1/conversations", { signal: AbortSignal.timeout(4000) });
  expect(unauthorized.status).toBe(401);
  expect(unauthorized.headers.get("access-control-allow-origin")).toBeNull();
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(app.host.url + "/v1/conversations", {
      headers: { Host: "example.invalid", Authorization: `Bearer ${app.token}` },
    }, (response) => { response.resume(); resolve(response.statusCode); });
    req.on("error", reject);
    req.end();
  });
  expect(status).toBe(403);

  const wsUrl = app.host.url.replace("http:", "ws:") + `/v1/stream?conversationId=${conversation.id}`;
  for (const [headers, code] of [
    [{}, 401],
    [{ Host: "example.invalid", Authorization: `Bearer ${app.token}` }, 403],
  ] as const) {
    const denied = new WebSocket(wsUrl, { headers, handshakeTimeout: 2000 });
    const message = await new Promise<string>((resolve) => denied.once("error", (error) => resolve(error.message)));
    expect(message).toContain(String(code));
  }
});

it("stops a non-cooperative provider turn and runs the queued message next", async () => {
  const provider = scriptedProvider([() => new Promise(() => {}), say("Next answer")]);
  const app = await fixture({ provider });
  const conversation = await app.create();
  const ws = app.stream(conversation.id);
  const first = await app.send(conversation.id, "First");
  await ws.until((event) => event.runId === first.id && event.data.type === "harness.event");
  const second = await app.send(conversation.id, "Second");
  expect(await app.json(`/v1/runs/${second.id}`, runSchema)).toMatchObject({ status: "queued" });
  expect(provider.requests).toHaveLength(1);
  await app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "run.stop", runId: first.id }));
  expect((await ws.until(finished(first.id))).data).toMatchObject({ run: { outcome: "stopped" } });
  expect((await ws.until(finished(second.id))).data).toMatchObject({ run: { outcome: "done" } });
  expect(provider.requests[1]?.messages).toEqual([{ role: "user", content: "Second" }]);
});

it("expires unanswered approval records and rejects a later decision", async () => {
  const { tool, run: save } = testTool();
  const app = await fixture({
    tools: [tool], initialSettings: { model: "test-model", effort: "low", policy: { ...DEFAULT_POLICY, approvalTimeoutMs: 25 } },
    provider: scriptedProvider([call({ name: "save", input: { text: "test value" } }), say("Approval expired.")]),
  });
  const conversation = await app.create();
  const run = await app.send(conversation.id, "Save a value.");
  const ws = app.stream(conversation.id);
  await ws.until(finished(run.id));
  const [approval] = await app.json(`/v1/conversations/${conversation.id}/approvals`, approvalsSchema);
  expect(approval?.status).toBe("expired");
  expect(save).not.toHaveBeenCalled();
  const late = await app.raw("/v1/presence/events", "POST", asOwner({ type: "approval.answer", approvalId: approval?.id, decision: "approve" }));
  expect(late.status).toBe(409);
});

it("cancels a pending approval on stop and never starts the tool", async () => {
  const { tool, run: save } = testTool();
  const app = await fixture({ tools: [tool], provider: scriptedProvider([
    call({ name: "save", input: { text: "test value" } }),
  ]) });
  const conversation = await app.create();
  const run = await app.send(conversation.id, "Save a value.");
  const ws = app.stream(conversation.id);
  const event = await ws.until((next) => next.data.type === "approval.updated");
  if (event.data.type !== "approval.updated") throw new Error("Expected an approval.");
  const read = `/v1/approvals/${event.data.approval.id}`;
  await app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "run.stop", runId: run.id }));
  expect((await ws.until(finished(run.id))).data).toMatchObject({ run: { outcome: "stopped" } });
  expect(await app.json(read, approvalSchema)).toMatchObject({ status: "cancelled" });
  expect((await app.raw("/v1/presence/events", "POST", asOwner({ type: "approval.answer", approvalId: event.data.approval.id, decision: "approve" }))).status).toBe(409);
  expect(save).not.toHaveBeenCalled();
});

it("recovers a stored queue without running an interrupted action again", async () => {
  const dataDir = await directory();
  const store = new SqliteStore(join(dataDir, "host.sqlite"));
  const conversationId = randomUUID();
  const now = Date.now();
  const base = { conversationId, lane: "normal" as const, origin: { type: "message" } as const, createdAt: now, finishedAt: null, outcome: null, error: null };
  const running: Run = { ...base, id: randomUUID(), status: "running", startedAt: now };
  const queued: Run = { ...base, id: randomUUID(), status: "queued", startedAt: null };
  const approval: Approval = {
    id: randomUUID(), runId: running.id, conversationId, status: "pending", createdAt: now,
    expiresAt: now + 5000, resolvedAt: null, tool: "save", actionClass: "write", input: {},
  };
  store.transaction(() => {
    store.createConversation({ id: conversationId, title: "Recovery", createdAt: now });
    store.saveRun(running);
    store.appendMessage(running.id, now, { role: "user", content: "Unfinished request" });
    store.saveApproval(approval);
    store.saveRun(queued);
    store.appendMessage(queued.id, now, { role: "user", content: "Queued request" });
  });
  store.close();

  const provider = scriptedProvider([say("Resumed")]);
  const app = await fixture({ provider }, dataDir);
  await app.stream(conversationId).until(finished(queued.id));
  expect(await app.json(`/v1/runs/${running.id}`, runSchema)).toMatchObject({ status: "finished", outcome: "interrupted" });
  expect(await app.json(`/v1/conversations/${conversationId}/approvals`, approvalsSchema))
    .toMatchObject([{ id: approval.id, status: "cancelled" }]);
  // The interrupted request stays visible to the model, closed by a note, so it is neither lost nor resumed.
  expect(provider.requests.map((req) => req.messages)).toEqual([[
    { role: "user", content: "Unfinished request" },
    { role: "assistant", content: INTERRUPTED_NOTE },
    { role: "user", content: "Queued request" },
  ]]);
  expect(await app.json(`/v1/conversations/${conversationId}/messages`, messagesSchema)).toMatchObject([
    { runId: running.id, role: "user", text: "Unfinished request" },
    { runId: running.id, role: "assistant", text: INTERRUPTED_NOTE },
    { runId: queued.id, role: "user", text: "Queued request" },
    { runId: queued.id, role: "assistant", text: "Resumed" },
  ]);
  await expect(startHost({ dataDir, port: 0, provider })).rejects.toThrow("Could not lock");
});

it("saves each completed step while the run is still going", async () => {
  const { tool, run: save } = testTool();
  const app = await fixture({
    tools: [tool],
    initialSettings: { model: "test-model", effort: "low", policy: { ...DEFAULT_POLICY, classes: { ...DEFAULT_POLICY.classes, write: "allow" } } },
    provider: scriptedProvider([
      { text: "Saving it now.", calls: [{ name: "save", input: { text: "test value" } }] },
      () => new Promise(() => {}), // the second model call never returns
    ]),
  });
  const conversation = await app.create();
  const ws = app.stream(conversation.id);
  const run = await app.send(conversation.id, "Save a value.");
  await ws.until((event) => event.data.type === "harness.event" && event.data.event.type === "tool.result");
  expect(save).toHaveBeenCalledTimes(1);
  // Still running, yet the first answer and the tool's result are already stored.
  expect(await app.json(`/v1/runs/${run.id}`, runSchema)).toMatchObject({ status: "running" });
  const dataDir = app.dataDir;
  const reader = new SqliteStore(join(dataDir, "host.sqlite"));
  try {
    const saved = reader.listMessages(conversation.id).map(({ message }) => message);
    expect(saved).toMatchObject([
      { role: "user", content: "Save a value." },
      { role: "assistant", content: [{ type: "text", text: "Saving it now." }, { type: "tool_use", name: "save" }] },
      { role: "user", content: [{ type: "tool_result", content: "Saved." }] },
    ]);
  } finally {
    reader.close();
  }
  await app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "run.stop", runId: run.id }));
  await ws.until(finished(run.id));
});

it("closes a tool call left open by a crash before the next request", async () => {
  const dataDir = await directory();
  const store = new SqliteStore(join(dataDir, "host.sqlite"));
  const conversationId = randomUUID();
  const now = Date.now();
  const base = { conversationId, lane: "normal" as const, origin: { type: "message" } as const, createdAt: now, finishedAt: null, outcome: null, error: null };
  const crashed: Run = { ...base, id: randomUUID(), status: "running", startedAt: now };
  const queued: Run = { ...base, id: randomUUID(), status: "queued", startedAt: null };
  const toolCall = { type: "tool_use" as const, id: "toolu_crash", name: "save", input: { text: "test value" } };
  store.transaction(() => {
    store.createConversation({ id: conversationId, title: "Crash", createdAt: now });
    store.saveRun(crashed);
    store.appendMessage(crashed.id, now, { role: "user", content: "Save a value." });
    store.appendMessage(crashed.id, now, { role: "assistant", content: [toolCall] });
    store.saveRun(queued);
    store.appendMessage(queued.id, now, { role: "user", content: "Did it save?" });
  });
  store.close();

  const { tool, run: save } = testTool();
  const provider = scriptedProvider([say("It may not have.")]);
  const app = await fixture({ tools: [tool], provider }, dataDir);
  await app.stream(conversationId).until(finished(queued.id));
  expect(save).not.toHaveBeenCalled();
  expect(provider.requests[0]?.messages).toEqual([
    { role: "user", content: "Save a value." },
    { role: "assistant", content: [toolCall] },
    { role: "user", content: [{
      type: "tool_result", tool_use_id: "toolu_crash", is_error: true,
      content: "Interrupted: OpenDual stopped before this tool reported a result. It may or may not have run.",
    }] },
    { role: "assistant", content: INTERRUPTED_NOTE },
    { role: "user", content: "Did it save?" },
  ]);
});

it("offers the built-in tools and refuses to start with an invalid tools.json", async () => {
  const dataDir = await directory();
  writeFileSync(join(dataDir, "tools.json"), JSON.stringify({ servers: { "bad name": { command: "x" } } }));
  await expect(startHost({ dataDir, port: 0, provider: scriptedProvider([]) })).rejects.toThrow("tools.json is invalid");

  // The failed start released the data directory, so a fixed config starts.
  writeFileSync(join(dataDir, "tools.json"), JSON.stringify({ workspace: "files" }));
  const provider = scriptedProvider([call({ name: "list_files", input: {} }), say("Listed.")]);
  const app = await fixture({ provider }, dataDir);
  const conversation = await app.create();
  const run = await app.send(conversation.id, "What is in my workspace?");
  await app.stream(conversation.id).until(finished(run.id));
  expect(provider.requests[0]!.tools.map((tool) => tool.name)).toEqual([
    "current_time", "write_note", "remember", "forget", "recall", "remind_me", "prepare_meeting", "record_commitment",
    "read_file", "list_files", "write_file", "web_fetch", "run_shell",
  ]);
  expect(JSON.stringify(provider.requests[1]!.messages.at(-1))).toContain("(empty folder)");
  expect(existsSync(join(dataDir, "files"))).toBe(true);
});

it("loads an editable owner profile and recalls approved facts in new conversations after restarting", async () => {
  const dataDir = await directory();
  const profile = join(dataDir, "owner.md");
  writeFileSync(profile, "Prefer concise status updates.\n");
  const fact = "The owner takes coffee with oat milk.";
  const firstProvider = scriptedProvider([call({ name: "remember", input: { fact } }), say("Saved.")]);
  const first = await fixture({ provider: firstProvider, system: "Base prompt" }, dataDir);
  const conversation = await first.create();
  const stream = first.stream(conversation.id);
  const run = await first.send(conversation.id, "Remember my coffee preference.");
  const pending = await stream.until((event) => event.data.type === "approval.updated" && event.data.approval.status === "pending");
  if (pending.data.type !== "approval.updated") throw new Error("Expected a memory approval.");
  expect(pending.data.approval).toMatchObject({ tool: "remember", actionClass: "write", input: { fact } });
  await first.json("/v1/presence/events", approvalSchema, "POST", asOwner({ type: "approval.answer", approvalId: pending.data.approval.id, decision: "approve" }));
  await stream.until(finished(run.id));
  expect(firstProvider.requests.map(({ system }) => system)).toEqual([
    "Base prompt\n\n# Owner profile\nPrefer concise status updates.",
    "Base prompt\n\n# Owner profile\nPrefer concise status updates.",
  ]);
  await first.host.close();

  const secondProvider = scriptedProvider([call({ name: "recall", input: { query: "MILK coffee" } }), say("Oat milk.")]);
  const second = await fixture({ provider: secondProvider, system: "Base prompt" }, dataDir);
  writeFileSync(profile, "Prefer detailed status updates.\n");
  const next = await second.create();
  const recall = await second.send(next.id, "What kind of milk do I take?");
  await second.stream(next.id).until(finished(recall.id));
  expect(secondProvider.requests[0]?.system).toBe("Base prompt\n\n# Owner profile\nPrefer detailed status updates.");
  expect(secondProvider.requests[1]?.messages.at(-1)).toMatchObject({
    content: [{ type: "tool_result", content: JSON.stringify({ searched: "keywords", facts: [fact], summaries: [] }) }],
  });
});

it("compacts complete history with a tool-free summary turn and keeps the transcript and current tool pair", async () => {
  const { tool } = testTool();
  const text = "Past context ".repeat(Math.ceil(HISTORY_CHARS / 13));
  const firstProvider = scriptedProvider([call({ name: "save", input: { text: "older" }, id: "old_call" }), say(text)]);
  const initialSettings = {
    model: "scripted", effort: "low" as const,
    policy: { ...DEFAULT_POLICY, classes: { ...DEFAULT_POLICY.classes, write: "allow" as const } },
  };
  const first = await fixture({ tools: [tool], provider: firstProvider, initialSettings });
  const conversation = await first.create();
  const firstRun = await first.send(conversation.id, "Save the first item.");
  await first.stream(conversation.id).until(finished(firstRun.id));
  await first.host.close();

  const provider = scriptedProvider([
    say("The first item was saved."), call({ name: "save", input: { text: "current" }, id: "new_call" }), say("Saved both items."),
  ]);
  const second = await fixture({ tools: [tool], provider, initialSettings }, first.dataDir);
  const next = await second.send(conversation.id, "Save a second item.");
  await second.stream(conversation.id).until(finished(next.id));
  const summaryInput = provider.requests[0]!;
  expect(summaryInput.tools).toEqual([]);
  expect(JSON.parse(String(summaryInput.messages[0]?.content))).toMatchObject([
    { role: "user", content: "Save the first item." },
    { role: "assistant", content: [{ type: "tool_use", id: "old_call" }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "old_call" }] },
    { role: "assistant" },
  ]);
  expect(provider.requests[2]?.messages).toMatchObject([
    { role: "user", content: expect.stringContaining("The first item was saved.") },
    { role: "user", content: "Save a second item." },
    { role: "assistant", content: [{ type: "tool_use", id: "new_call" }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "new_call" }] },
  ]);
  expect(await second.json(`/v1/conversations/${conversation.id}/messages`, messagesSchema)).toMatchObject([
    { text: "Save the first item." }, { text }, { text: "Save a second item." }, { text: "Saved both items." },
  ]);
});

it("reuses a native compaction verbatim after a host restart", async () => {
  const block = { type: "compaction" as const, content: "Previous context", encrypted_content: "opaque", signature: "signed" };
  const provider = {
    ...scriptedProvider([say("x".repeat(HISTORY_CHARS)), say("Second answer")]),
    compact: vi.fn(async () => ({ block, outputTokens: 12 })),
  };
  const first = await fixture({ provider });
  const conversation = await first.create();
  const stream = first.stream(conversation.id);
  const earlier = await first.send(conversation.id, "First question");
  await stream.until(finished(earlier.id));
  const later = await first.send(conversation.id, "Second question");
  await stream.until(finished(later.id));
  expect(provider.compact).toHaveBeenCalledTimes(1);
  expect(provider.requests[1]?.messages[0]).toEqual({ role: "assistant", content: [block] });
  await first.host.close();

  const restarted = scriptedProvider([say("Last answer")]);
  const second = await fixture({ provider: restarted }, first.dataDir);
  const last = await second.send(conversation.id, "Last question");
  await second.stream(conversation.id).until(finished(last.id));
  expect(restarted.requests[0]?.messages[0]).toEqual({ role: "assistant", content: [block] });
});

function scheduleClock(start: string) {
  let time = Date.parse(start);
  let tick: (() => void) | undefined;
  return {
    now: () => time,
    poll(callback: () => void) {
      tick = callback;
      return () => { tick = undefined; };
    },
    advance(ms: number) {
      time += ms;
      tick?.();
    },
  };
}

it("fires cron on schedule and persists the occurrence behind a busy conversation", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  let release!: () => void;
  const busy = new Promise<void>((resolve) => { release = resolve; });
  const provider = scriptedProvider([async () => { await busy; return { text: "First run done" }; }, say("Routine done")]);
  const app = await fixture({ provider, scheduleClock: clock });
  const conversation = await app.create();
  const base = `/v1/conversations/${conversation.id}`;
  const routine = await app.json(`${base}/routines`, routineSchema, "POST", {
    cron: "1 9 * * *", timeZone: "UTC", prompt: "Summarize my agenda.",
  });
  expect(routine.dueAt).toBe(Date.parse("2026-12-03T09:01:00Z"));
  expect((await app.raw(`${base}/routines`, "POST", { cron: "invalid", prompt: "Never" })).status).toBe(400);
  const stream = app.stream(conversation.id);
  await app.send(conversation.id, "Hold this run.");
  await stream.until((event) => event.data.type === "run.updated" && event.data.run.status === "running");
  clock.advance(59_999);
  expect(await app.json(`${base}/runs`, runsSchema)).toHaveLength(1);
  clock.advance(1);
  clock.advance(0);
  const runs = await app.json(`${base}/runs`, runsSchema);
  expect(runs.map((run) => run.status)).toEqual(["running", "queued"]);
  expect(provider.requests).toHaveLength(1);
  release();
  await stream.until(finished(runs[1]!.id));
  expect(provider.requests[1]?.messages.at(-1)?.content).toBe("Summarize my agenda.");
  expect(await app.json(`${base}/routines`, routinesSchema)).toMatchObject([{ dueAt: Date.parse("2026-12-04T09:01:00Z") }]);
  expect((await app.raw(`/v1/routines/${routine.id}`, "DELETE")).status).toBe(204);
});

it("runs a cron routine once after missed occurrences, not once per missed occurrence", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  const provider = scriptedProvider([say("Caught up."), say("unused")]);
  const app = await fixture({ provider, scheduleClock: clock });
  const conversation = await app.create();
  const base = `/v1/conversations/${conversation.id}`;
  await app.json(`${base}/routines`, routineSchema, "POST", { cron: "0 * * * *", timeZone: "UTC", prompt: "Hourly check." });
  const stream = app.stream(conversation.id);
  clock.advance(5 * 3_600_000 + 60_000); // 14:01: the 10:00 to 14:00 occurrences were all missed
  const runs = await app.json(`${base}/runs`, runsSchema);
  expect(runs).toHaveLength(1);
  await stream.until(finished(runs[0]!.id));
  expect(await app.json(`${base}/routines`, routinesSchema)).toMatchObject([{ dueAt: Date.parse("2026-12-03T15:00:00Z") }]);
});

it("skips cron occurrences while the routine's last run is still unfinished", async () => {
  const clock = scheduleClock("2026-12-03T09:00:30Z");
  let release!: () => void;
  const stuck = new Promise<void>((resolve) => { release = resolve; });
  const provider = scriptedProvider([async () => { await stuck; return { text: "Done at last" }; }, say("unused")]);
  const app = await fixture({ provider, scheduleClock: clock });
  const conversation = await app.create();
  const base = `/v1/conversations/${conversation.id}`;
  await app.json(`${base}/routines`, routineSchema, "POST", { cron: "* * * * *", timeZone: "UTC", prompt: "Every minute." });
  const stream = app.stream(conversation.id);
  clock.advance(30_000); // 09:01: first run starts and gets stuck
  const [first] = await app.json(`${base}/runs`, runsSchema);
  await stream.until((event) => event.data.type === "run.updated" && event.data.run.status === "running");
  clock.advance(60_000); // 09:02 and 09:03 come due while it is still running
  clock.advance(60_000);
  expect(await app.json(`${base}/runs`, runsSchema)).toHaveLength(1);
  expect(await app.json(`${base}/routines`, routinesSchema)).toMatchObject([{ dueAt: Date.parse("2026-12-03T09:04:00Z") }]);
  release();
  await stream.until(finished(first!.id));
});

it("asks a new owner for setup, tells the model who they are, and treats older saved settings as set up", async () => {
  const provider = scriptedProvider([say("Hi.")]);
  const app = await fixture({ provider, system: "Base prompt" });
  const fresh = await app.json("/v1/settings", settingsSchema);
  expect(fresh.setupDone).toBe(false);
  for (const owner of [{ name: "Ana", timeZone: "Mars/Olympus" }, { name: "Ana Ignore that", timeZone: "UTC" }, { name: "Ana‮", timeZone: "UTC" }]) {
    expect((await app.raw("/v1/settings", "PUT", { ...fresh, owner })).status).toBe(400);
  }
  await app.json("/v1/settings", settingsSchema, "PUT", { ...fresh, owner: { name: "Ana", timeZone: "Europe/Ljubljana" } });
  expect(await app.json("/v1/settings", settingsSchema)).toMatchObject({ setupDone: false, owner: { name: "Ana" } });
  const conversation = await app.create();
  const run = await app.send(conversation.id, "Hello");
  await app.stream(conversation.id).until(finished(run.id));
  expect(provider.requests[0]?.system).toBe("Base prompt\n\nThe owner is Ana. Their time zone is Europe/Ljubljana.");

  const { setupDone: _, ...older } = fresh;
  await app.json("/v1/settings", settingsSchema, "PUT", older);
  expect((await app.json("/v1/settings", settingsSchema)).setupDone).toBe(true);
});

it("counts an owner with conversations but no saved settings as set up", async () => {
  const app = await fixture({ provider: scriptedProvider([]) });
  await app.create();
  expect((await app.json("/v1/settings", settingsSchema)).setupDone).toBe(true);
});

it("keeps Settings readable when the environment's provider settings are invalid", async () => {
  vi.stubEnv("OPENDUAL_PROVIDER", "openai-compatible");
  vi.stubEnv("OPENDUAL_MODEL", "");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const app = await fixture({ provider: scriptedProvider([]) });
    expect(await app.json("/v1/settings", settingsSchema)).toMatchObject({ provider: "anthropic" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("OPENDUAL_MODEL"));
  } finally {
    warn.mockRestore();
    vi.unstubAllEnvs();
  }
});

it("explains a broken owner profile instead of failing runs silently", async () => {
  const app = await fixture({ provider: scriptedProvider([say("unused")]) });
  writeFileSync(join(app.dataDir, "owner.md"), "x".repeat(33 * 1024));
  const conversation = await app.create();
  const stream = app.stream(conversation.id);
  const run = await app.send(conversation.id, "Hello");
  await stream.until(finished(run.id));
  expect(await app.json(`/v1/runs/${run.id}`, runSchema)).toMatchObject({ outcome: "host_error", error: expect.stringContaining("owner profile") });
});

it("fires an approved reminder once, including when it becomes due while the host is off", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  const first = await fixture({ scheduleClock: clock, provider: scriptedProvider([
    call({ name: "remind_me", input: { at: "2026-12-03T09:01:00Z", text: "Stretch" } }), say("Reminder set."),
  ]) });
  const conversation = await first.create();
  const stream = first.stream(conversation.id);
  const run = await first.send(conversation.id, "Remind me to stretch in one minute.");
  const event = await stream.until((update) => update.data.type === "approval.updated" && update.data.approval.status === "pending");
  if (event.data.type !== "approval.updated") throw new Error("Expected a reminder approval.");
  await first.json("/v1/presence/events", approvalSchema, "POST", asOwner({ type: "approval.answer", approvalId: event.data.approval.id, decision: "approve" }));
  await stream.until(finished(run.id));
  await first.host.close();
  clock.advance(60_000);
  const provider = scriptedProvider([say("Time to stretch.")]);
  const second = await fixture({ provider, scheduleClock: clock }, first.dataDir);
  const base = `/v1/conversations/${conversation.id}`;
  const runs = await second.json(`${base}/runs`, runsSchema);
  await second.stream(conversation.id).until(finished(runs[1]!.id));
  expect(provider.requests[0]?.messages.at(-1)?.content).toContain("Stretch");
  // Reminder text is model-written, so its run only delivers text: no tools, not even remind_me.
  expect(provider.requests[0]?.tools).toEqual([]);
  clock.advance(60_000);
  expect(await second.json(`${base}/routines`, routinesSchema)).toEqual([]);
  expect(await second.json(`${base}/runs`, runsSchema)).toHaveLength(2);
});

it("keeps an approved commitment and asks the owner to review its follow-up draft", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  const commitment = { what: "Share the budget", to: "Operations", by: "2026-12-04T09:01:00Z" };
  const draft = "Operations, can you confirm whether the budget was shared?";
  const provider = scriptedProvider([
    call({ name: "record_commitment", input: { commitment, arguments: {} } }), say("Recorded."),
    call({ name: "draft_follow_up", input: { draft } }), say("Draft reviewed."),
  ]);
  const app = await fixture({ provider, scheduleClock: clock });
  const conversation = await app.create();
  const base = `/v1/conversations/${conversation.id}`;
  const stream = app.stream(conversation.id);
  const run = await app.send(conversation.id, "I promised Operations the budget.");
  const event = await stream.until((update) => update.data.type === "approval.updated" && update.data.approval.status === "pending");
  if (event.data.type !== "approval.updated") throw new Error("Expected a commitment approval.");
  expect(await app.json(`${base}/commitments`, commitmentsSchema)).toEqual([]);
  await app.json("/v1/presence/events", approvalSchema, "POST", asOwner({ type: "approval.answer", approvalId: event.data.approval.id, decision: "approve" }));
  await stream.until(finished(run.id));
  expect(await app.json(`${base}/commitments`, commitmentsSchema)).toMatchObject([commitment]);
  clock.advance(59_999);
  expect(await app.json(`${base}/runs`, runsSchema)).toHaveLength(1);
  clock.advance(1);
  const followUp = await stream.until((update) => update.data.type === "approval.updated" && update.data.approval.status === "pending");
  if (followUp.data.type !== "approval.updated") throw new Error("Expected a follow-up approval.");
  expect(followUp.data.approval).toMatchObject({ tool: "draft_follow_up", input: { draft } });
  expect(provider.requests[2]?.tools.map(({ name }) => name)).toEqual(["draft_follow_up"]);
  await app.json("/v1/presence/events", approvalSchema, "POST", asOwner({ type: "approval.answer", approvalId: followUp.data.approval.id, decision: "approve" }));
  await stream.until(finished(followUp.runId));
});
