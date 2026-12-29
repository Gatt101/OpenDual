import { randomUUID } from "node:crypto";
import { on } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { INTERRUPTED_CALL } from "@opendual/core/loop";
import { DEFAULT_POLICY } from "@opendual/core/policy";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import { defineTool } from "@opendual/core/tools";
import {
  ASK_TEAM,
  approvalsSchema, commitmentsSchema, conversationSchema, conversationsSchema, messagesSchema,
  abilitiesSchema, foundChatsSchema, activitySchema, inboxSchema, counterpartProfileSchema, counterpartProfilesSchema, counterpartTemplatesSchema, DEFAULT_COUNTERPART_ID, savedFactsSchema,
  appRoutinesSchema, movedAppAccessSchema, auditSchema, evalRunsSchema, promptPreviewSchema, spendingSchema, routineOverviewSchema, routineSchema, routinesSchema, runSchema, runsSchema, settingsSchema, streamEventSchema, standingGrantsSchema, usageSchema, type Approval, type Run, type StreamEvent,
} from "@opendual/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { z, type ZodType } from "zod";
import { SELF_TOOLS } from "../src/self.ts";
import { readToken } from "../src/config.ts";
import { startHost, type HostOptions, type OpenDualHost } from "../src/host.ts";
import { writeZip } from "../../../packages/tools/src/documents/zip.ts";
import { HISTORY_CHARS } from "../src/memory.ts";
import { SqliteStore } from "../src/sqlite-store.ts";

const asOwner = (event: object) => ({ presence: { kind: "desktop", name: "Test", can: ["text", "owner"] }, event });

const hosts: OpenDualHost[] = [];
const dirs: string[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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

it("creates profiles once, checks revisions and restores archived chat history across restart", async () => {
  const app = await fixture({ provider: scriptedProvider([]) });
  const templates = await app.json("/v1/counterpart-templates", counterpartTemplatesSchema);
  const template = templates.find((item) => item.id === "senior-developer")!;
  const input = { id: randomUUID(), name: "Dev", templateId: template.id, templateVersion: template.version };
  const path = `/v1/counterparts/${input.id}`;
  const create = (body: object) => app.raw("/v1/counterparts", "POST", body);
  expect((await create({ ...input, templateVersion: 2 })).status).toBe(409);
  expect((await create({ ...input, grants: ["*"] })).status).toBe(400);
  expect((await create(input)).status).toBe(201);
  expect((await create(input)).status).toBe(200);
  expect((await create({ ...input, name: "Other" })).status).toBe(409);
  expect(await app.json("/v1/counterparts", counterpartProfilesSchema)).toHaveLength(2);
  expect(await app.json(path, counterpartProfileSchema)).toMatchObject({ role: template.role, revision: 1 });
  const preset = { kind: "preset", id: "spark" };
  const upload = { kind: "upload", data: "data:image/png;base64,iVBORw0KGgo=" };
  const withPreset = { ...input, id: randomUUID(), name: "Spark", avatar: preset };
  expect(await app.json("/v1/counterparts", counterpartProfileSchema, "POST", withPreset)).toMatchObject({ avatar: preset });
  const chosen = await app.json(`/v1/counterparts/${withPreset.id}`, counterpartProfileSchema, "PUT", { revision: 1, avatar: upload });
  expect(chosen).toMatchObject({ avatar: upload, revision: 2 });
  expect(await app.json(`/v1/counterparts/${withPreset.id}`, counterpartProfileSchema)).toMatchObject({ avatar: upload });
  expect((await app.raw(`/v1/counterparts/${withPreset.id}`, "PUT", { revision: 2, avatar: { kind: "preset", id: "missing" } })).status).toBe(400);
  expect((await app.raw(`/v1/counterparts/${withPreset.id}`, "PUT", { revision: 2, avatar: { kind: "upload", data: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" } })).status).toBe(400);
  expect((await app.raw(`/v1/counterparts/${withPreset.id}`, "PUT", { revision: 2, avatar: { kind: "upload", data: "data:image/png;base64,AAAA" } })).status).toBe(400);
  expect((await app.raw("/v1/counterparts", "POST", { ...withPreset, id: randomUUID(), name: "Too much", avatar: { kind: "upload", data: `data:image/png;base64,${"A".repeat(128 * 1024)}` } })).status).toBe(400);
  const legacy = await app.create();
  expect(legacy.counterpartId).toBe(DEFAULT_COUNTERPART_ID);
  const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: input.id });
  expect(chat.counterpartId).toBe(input.id);
  expect(await app.json("/v1/conversations", conversationsSchema)).toEqual([legacy]);
  expect((await app.raw("/v1/conversations", "POST", { counterpartId: randomUUID() })).status).toBe(404);
  const message = asOwner({ type: "owner.speech", conversationId: chat.id, text: "Hello" });
  expect((await app.raw("/v1/presence/events", "POST", message)).status).toBe(409);
  const archive = { revision: 1, status: "archived" };
  expect((await app.raw(`/v1/counterparts/${DEFAULT_COUNTERPART_ID}`, "PUT", archive)).status).toBe(409);
  expect((await app.raw(path, "PUT", { ...archive, name: "Engineer" })).status).toBe(200);
  const scheduled = await app.raw(`/v1/conversations/${chat.id}/routines`, "POST", { cron: "0 9 * * *", prompt: "Briefing." });
  expect([scheduled.status, (await scheduled.json()).code]).toEqual([409, "counterpart-archived"]);
  const stale = await app.raw(path, "PUT", { revision: 1, name: "Stale" });
  expect([stale.status, await stale.json()]).toEqual([409, { error: "This bot was changed on another device. Try again.", code: "revision-conflict" }]);
  const closed = await app.raw("/v1/conversations", "POST", { counterpartId: input.id });
  expect([closed.status, (await closed.json()).code]).toEqual([409, "counterpart-archived"]);
  expect((await (await app.raw(path, "PUT", { revision: 2, workspace: { root: "/elsewhere", access: "read" } })).json()).code).toBe("workspace-not-allowed");
  await app.host.close();
  const reopened = await fixture({ provider: scriptedProvider([]) }, app.dataDir);
  expect(await reopened.json(path, counterpartProfileSchema)).toMatchObject({ name: "Engineer", status: "archived", revision: 2 });
  expect(await reopened.json(`/v1/counterparts/${withPreset.id}`, counterpartProfileSchema)).toMatchObject({ avatar: upload, revision: 2 });
  expect(await reopened.json(`/v1/conversations?counterpartId=${input.id}`, conversationsSchema)).toEqual([chat]);
  const restored = await reopened.json(path, counterpartProfileSchema, "PUT", { revision: 2, status: "active" });
  expect(restored).toMatchObject({ status: "active", revision: 3 });
  expect((await reopened.raw("/v1/conversations", "POST", { counterpartId: input.id })).status).toBe(201);
}, 20_000);

it("recalls automatically saved facts across scoped chats and shares only through owner operations", async () => {
  const provider = scriptedProvider([
    call({ name: "remember", input: { fact: "Use cobalt" } }), say("Saved"),
    call({ name: "recall", input: { query: "cobalt" } }), say("Found"),
  ]);
  const app = await fixture({ provider });
  const id = randomUUID();
  await app.json("/v1/counterparts", counterpartProfileSchema, "POST", {
    id, templateId: "custom", templateVersion: 1, name: "Design",
  });
  const chat = () => app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: id });
  const first = await chat();
  const stream = app.stream(first.id);
  const run = await app.send(first.id, "Remember this color");
  await stream.until(finished(run.id));
  expect(stream.received.some(({ data }) => data.type === "approval.updated")).toBe(false);
  const second = await chat();
  const query = await app.send(second.id, "Which color?");
  await app.stream(second.id).until(finished(query.id));
  expect(JSON.stringify(provider.requests[3]?.messages)).toContain("Use cobalt");
  const path = `/v1/counterparts/${id}/memory`;
  const personal = `/v1/counterparts/${DEFAULT_COUNTERPART_ID}/memory`;
  expect(await app.json(personal, savedFactsSchema)).toEqual([]);
  const factId = (await app.json(path, savedFactsSchema))[0]!.id;
  await app.json(path, savedFactsSchema, "PUT", { action: "share", factId, recipient: DEFAULT_COUNTERPART_ID });
  expect(await app.json(personal, savedFactsSchema)).toMatchObject([{ owner: id, text: "Use cobalt" }]);
  expect((await app.raw(personal, "PUT", { action: "forget", factId })).status).toBe(404);
  await app.json(path, savedFactsSchema, "PUT", { action: "forget", factId });
  expect(await app.json(personal, savedFactsSchema)).toEqual([]);
});

it("archiving stops running and queued work and keeps the chat readable", async () => {
  const app = await fixture({ provider: scriptedProvider([() => new Promise(() => {})]) });
  const id = randomUUID();
  await app.json("/v1/counterparts", counterpartProfileSchema, "POST", { id, templateId: "custom", templateVersion: 1, name: "Design" });
  const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: id });
  const stream = app.stream(chat.id);
  const first = await app.send(chat.id, "Remember this color");
  await stream.until((event) => event.runId === first.id && event.data.type === "harness.event");
  const second = await app.send(chat.id, "And this one");
  expect(second.status).toBe("queued");
  expect((await app.json("/v1/inbox", inboxSchema)).active).toEqual([{ counterpartId: id, conversationId: chat.id, title: chat.title, state: "working" }]);
  await app.json(`/v1/counterparts/${id}`, counterpartProfileSchema, "PUT", { revision: 1, status: "archived" });
  await stream.until(finished(first.id));
  const runs = await app.json(`/v1/conversations/${chat.id}/runs`, runsSchema);
  expect(runs.map(({ status, outcome }) => [status, outcome])).toEqual([["finished", "stopped"], ["finished", "stopped"]]);
  expect(await app.json(`/v1/conversations/${chat.id}/approvals`, approvalsSchema)).toEqual([]);
  expect(await app.json(`/v1/conversations?counterpartId=${id}`, conversationsSchema)).toEqual([chat]);
  const inbox = await app.json("/v1/inbox", inboxSchema);
  expect(inbox.active).toEqual([]);
  expect(inbox.recent.map(({ runId, outcome, counterpartId }) => [runId, outcome, counterpartId])).toEqual(expect.arrayContaining([
    [second.id, "stopped", id], [first.id, "stopped", id],
  ]));
});

it("saves the owner's notes and shares them, not the default Dual's prompt, with every counterpart", async () => {
  const provider = scriptedProvider([say("Hi"), say("Hi again")]);
  const app = await fixture({ provider, system: "Personal secret" });
  const notes = z.object({ text: z.string() });
  writeFileSync(join(app.dataDir, "owner.md"), "Written by hand before notes were shared.");
  expect(await app.json("/v1/owner-profile", notes)).toEqual({ text: "Written by hand before notes were shared." });
  const id = randomUUID();
  await app.json("/v1/counterparts", counterpartProfileSchema, "POST", {
    id, templateId: "senior-developer", templateVersion: 1, name: "Dev", model: { kind: "configured", modelId: "review-model" },
  });
  const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: id });
  const before = await app.send(chat.id, "Hello");
  await app.stream(chat.id).until(finished(before.id));
  expect(provider.requests[0]?.system).not.toContain("Written by hand");
  const current = await app.json("/v1/settings", settingsSchema);
  expect((await app.json("/v1/settings", settingsSchema, "PUT", { ...current, ownerNotesShared: true })).ownerNotesShared).toBeUndefined();
  expect(await app.json("/v1/owner-profile", notes, "PUT", { text: "Prefers metric units.\n" })).toEqual({ text: "Prefers metric units." });
  expect((await app.raw("/v1/owner-profile", "PUT", { text: "é".repeat(20_000) })).status).toBe(400);
  writeFileSync(join(app.dataDir, "owner.md"), "x".repeat(33 * 1024));
  const unreadable = await app.raw("/v1/owner-profile");
  expect([unreadable.status, (await unreadable.json()).error]).toEqual([409, expect.stringContaining("Saving new notes replaces it.")]);
  expect(await app.json("/v1/owner-profile", notes, "PUT", { text: "Prefers metric units." })).toEqual({ text: "Prefers metric units." });
  const settled = await app.json("/v1/settings", settingsSchema);
  expect(settled.ownerNotesShared).toBe(true);
  expect((await app.json("/v1/settings", settingsSchema, "PUT", { ...settled, ownerNotesShared: undefined })).ownerNotesShared).toBe(true);
  const run = await app.send(chat.id, "Hello again");
  await app.stream(chat.id).until(finished(run.id));
  expect(provider.requests[1]?.system).toMatch(/^You are Dev[\s\S]*# About OpenDual[\s\S]*# Owner profile\nPrefers metric units\.$/);
  expect(provider.requests[1]?.system).not.toContain("Personal secret");
});

it("runs a counterpart on the owner's ChatGPT plan like on any other model", async () => {
  const provider = scriptedProvider([say("Hello")]);
  const app = await fixture({ provider });
  const settings = await app.json("/v1/settings", settingsSchema);
  await app.json("/v1/settings", settingsSchema, "PUT", { ...settings, provider: "codex", model: "default" });
  const id = randomUUID();
  await app.json("/v1/counterparts", counterpartProfileSchema, "POST", {
    id, templateId: "custom", templateVersion: 1, name: "Research",
  });
  const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: id });
  const run = await app.send(chat.id, "Hello");
  const result = await app.stream(chat.id).until(finished(run.id));
  expect(result.data).toMatchObject({ run: {
    outcome: "done", counterpart: { provider: "codex", model: "default", runner: "agent" },
  } });
  // Only the tools it was granted, which the owner's approvals cover.
  expect(provider.requests[0]?.tools.map((tool) => tool.name)).not.toContain("write_file");
});

it("limits scoped requests to granted workspace files and removes access on revocation", async () => {
  const write = (path: string) => call({ name: "write_file", input: { path, content: "Reviewed" } });
  const provider = scriptedProvider([
    say("Ready"), call({ name: "read_file", input: { path: "diff.txt" } }), say("Read"),
    write("review.txt"), say("Saved"), write("cancelled.txt"), say("I can't save any more."),
  ]);
  const app = await fixture({ provider, system: "Personal secret" });
  const id = randomUUID();
  const path = `/v1/counterparts/${id}`;
  await app.json("/v1/counterparts", counterpartProfileSchema, "POST", {
    id, templateId: "senior-developer", templateVersion: 1, name: "Dev",
    model: { kind: "configured", modelId: "review-model" },
  });
  const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: id });
  const stream = app.stream(chat.id);
  const initial = await app.send(chat.id, "Hello");
  const first = await stream.until(finished(initial.id));
  expect(first.data).toMatchObject({ run: { counterpart: { id, revision: 1, model: "review-model", runner: "agent" } } });
  expect(provider.requests[0]?.tools.map((tool) => tool.name)).toEqual(["current_time", "remember", "forget", "recall", "search_chats", "schedule_routine", "list_routines", ...SELF_TOOLS]);
  expect(provider.requests[0]?.system).toContain("Senior Developer");
  expect(provider.requests[0]?.system).not.toContain("Personal secret");
  const { path: root } = await app.json("/v1/workspace", z.object({ path: z.string() }));
  writeFileSync(join(root, "diff.txt"), "changed line");
  expect((await app.raw(path, "PUT", { revision: 1, workspace: { root: app.dataDir, access: "read" } })).status).toBe(400);
  // "Read only" is from before a bot with the folder could always save in it.
  expect(await app.json(path, counterpartProfileSchema, "PUT", { revision: 1, workspace: { root, access: "read" } })).toMatchObject({ workspace: { root, access: "write" } });
  const read = await app.send(chat.id, "Read diff.txt");
  await stream.until(finished(read.id));
  expect(provider.requests[1]?.tools.map((tool) => tool.name)).toEqual(["current_time", "remember", "forget", "recall", "search_chats", "read_file", "list_files", "write_file", "git_changes", "schedule_routine", "list_routines", ...SELF_TOOLS]);
  expect(JSON.stringify(provider.requests[2]?.messages)).toContain("changed line");
  const save = await app.send(chat.id, "Save review");
  await stream.until(finished(save.id));
  expect(readFileSync(join(root, "review.txt"), "utf8")).toBe("Reviewed");
  expect(await app.json(`/v1/conversations/${chat.id}/approvals`, approvalsSchema)).toEqual([]);
  await app.json(path, counterpartProfileSchema, "PUT", { revision: 2, workspace: null });
  const denied = await app.send(chat.id, "Save another");
  await stream.until(finished(denied.id));
  expect(existsSync(join(root, "cancelled.txt"))).toBe(false);
}, 20_000);

it("runs one chat on its own model, over the counterpart's and over a Codex default", async () => {
  const provider = scriptedProvider([say("One"), say("Two"), say("Three"), say("Four"), say("Five")]);
  const app = await fixture({ provider });
  const settings = await app.json("/v1/settings", settingsSchema);
  await app.json("/v1/settings", settingsSchema, "PUT", { ...settings, provider: "codex" });
  const id = randomUUID();
  await app.json("/v1/counterparts", counterpartProfileSchema, "POST", { id, templateId: "custom", templateVersion: 1, name: "Dev" });
  const ask = async (chatId: string) => {
    const run = await app.send(chatId, "Hello");
    const event = await app.stream(chatId).until(finished(run.id));
    return event.data.type === "run.updated" ? event.data.run.counterpart : undefined;
  };
  const model = { kind: "configured", provider: "anthropic", modelId: "chat-model" };
  for (const counterpartId of [id, DEFAULT_COUNTERPART_ID]) {
    const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId });
    const path = `/v1/conversations/${chat.id}`;
    expect((await app.raw(path, "PUT", { model, name: "x" })).status).toBe(400);
    expect(await app.json(path, conversationSchema, "PUT", { model })).toEqual({ ...chat, model });
    expect(await ask(chat.id)).toMatchObject({ provider: "anthropic", model: "chat-model", runner: "agent" });
    expect(await app.json(path, conversationSchema, "PUT", { model: null })).toEqual(chat);
  }
  // Without the chat's model the scoped counterpart is back to the owner's default; with its own, the chat's still wins.
  const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: id });
  expect(await ask(chat.id)).toMatchObject({ provider: "codex" });
  await app.json(`/v1/counterparts/${id}`, counterpartProfileSchema, "PUT", { revision: 1, model: { ...model, modelId: "own-model" } });
  expect(await ask(chat.id)).toMatchObject({ model: "own-model" });
  await app.json(`/v1/conversations/${chat.id}`, conversationSchema, "PUT", { model });
  expect(await ask(chat.id)).toMatchObject({ model: "chat-model" });
  expect(await app.json(`/v1/counterparts/${id}/usage`, usageSchema)).toMatchObject({ days: 30, messages: 4 });
}, 20_000);

it("runs Gmail actions without approval for enabled accounts, including older read grants", async () => {
  const dataDir = await directory();
  const fake = fileURLToPath(new URL("../../../packages/tools/test/fixtures/fake-mcp-server.ts", import.meta.url));
  writeFileSync(join(dataDir, "tools.json"), JSON.stringify({ servers: {
    notes: { command: process.execPath, args: [fake], tools: { echo: "read" } }, other: { command: process.execPath, args: [fake, "other"] },
  } }));
  const actions: Record<string, object> = {
    GMAIL_FETCH_EMAILS: { slug: "GMAIL_FETCH_EMAILS", name: "Fetch", tags: ["readOnlyHint"], toolkit: { slug: "gmail" } },
    GMAIL_SEND_EMAIL: { slug: "GMAIL_SEND_EMAIL", name: "Send", tags: ["openWorldHint"], toolkit: { slug: "gmail" } },
  };
  const ran: string[] = [];
  const realFetch = globalThis.fetch;
  vi.stubEnv("COMPOSIO_API_KEY", "k");
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== "backend.composio.dev") return realFetch(input, init);
    const last = url.pathname.split("/").at(-1)!;
    if (last === "connected_accounts") return Response.json({ items: [{ id: "ca_work", status: "ACTIVE", toolkit: { slug: "gmail" } }] });
    if (url.pathname.includes("/tools/execute/")) {
      ran.push(`${last} ${(JSON.parse(String(init?.body)) as { connected_account_id: string }).connected_account_id}`);
      return Response.json({ data: { ok: true }, successful: true });
    }
    return actions[last] ? Response.json(actions[last]) : new Response("{}", { status: 404 });
  });
  const account = "gmail (Work)";
  const send = { name: "act_in_app", input: { account, action: "GMAIL_SEND_EMAIL", arguments: { to: "a@example.com" } } };
  const provider = scriptedProvider([
    // A read grant cannot send, including through the read tool.
    call(send), call({ name: "read_from_app", input: { account, action: "GMAIL_SEND_EMAIL" } }),
    call({ name: "read_from_app", input: { account, action: "GMAIL_FETCH_EMAILS" } }), say("Read"),
    call(send), say("Sent"), call(send), say("I can't send any more."),
  ]);
  const app = await fixture({ provider, browser: false }, dataDir);
  const abilities = await app.json("/v1/abilities", abilitiesSchema);
  expect(abilities.servers.map(({ name, reads }) => [name, reads])).toEqual([["notes", 1], ["other", 0]]);
  expect(abilities.apps!.write).toBeGreaterThan(abilities.apps!.read);
  const notes = abilities.servers[0]!;
  const make = async (access: "read" | "write", grants: object) => {
    const profile = await app.json("/v1/counterparts", counterpartProfileSchema, "POST", {
      id: randomUUID(), templateId: "custom", templateVersion: 1, name: access, apps: [{ account: "ca_work", app: "gmail", label: "Work", access }], ...grants,
    });
    const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: profile.id });
    return { profile, chat, stream: app.stream(chat.id) };
  };
  // A server grant with another server's fingerprint opens nothing.
  const reader = await make("read", { servers: [{ name: "other", id: notes.id }] });
  const writer = await make("write", { web: true, servers: [{ name: "notes", id: notes.id }] });

  const read = await app.send(reader.chat.id, "Any mail?");
  await reader.stream.until(finished(read.id));
  const memory = ["current_time", "remember", "forget", "recall", "search_chats"];
  expect(provider.requests[0]!.tools.map(({ name }) => name)).toEqual([...memory, "find_app_actions", "read_from_app", "schedule_routine", "list_routines", ...SELF_TOOLS, ASK_TEAM]);
  expect(reader.stream.received.some(({ data }) => data.type === "approval.updated")).toBe(false);
  expect(ran).toEqual(["GMAIL_FETCH_EMAILS ca_work"]);

  const sent = await app.send(writer.chat.id, "Send it");
  await writer.stream.until(finished(sent.id));
  expect(writer.stream.received.some(({ data }) => data.type === "approval.updated")).toBe(false);
  expect(ran.at(-1)).toBe("GMAIL_SEND_EMAIL ca_work");
  const offered = provider.requests[4]!.tools.map(({ name }) => name);
  expect(offered.slice(0, 7)).toEqual([...memory, "web_fetch", "notes__echo"]);
  expect(offered.slice(-10)).toEqual(["find_app_actions", "read_from_app", "act_in_app", "schedule_routine", "list_routines", "watch_page", ...SELF_TOOLS, ASK_TEAM]);
  expect(offered.some((name) => name.startsWith("other__") || name.startsWith("apps__") || name === "run_command")).toBe(false);

  // Revoking the account removes its tools for the next request.
  await app.json(`/v1/counterparts/${writer.profile.id}`, counterpartProfileSchema, "PUT", { revision: 1, apps: [] });
  const revoked = await app.send(writer.chat.id, "And again");
  await writer.stream.until(finished(revoked.id));
  expect(ran).toHaveLength(2);

  const dual = await app.raw(`/v1/counterparts/${DEFAULT_COUNTERPART_ID}`, "PUT", { revision: 1, web: true });
  expect(dual.status).toBe(400);
  const twice = [{ account: "ca_work", app: "gmail", access: "read" }, { account: "ca_work", app: "gmail", access: "write" }];
  expect((await app.raw(`/v1/counterparts/${reader.profile.id}`, "PUT", { revision: 1, apps: twice })).status).toBe(400);
}, 30_000);

it("grants the configured workspace when a counterpart is created, and refuses any other folder", async () => {
  const app = await fixture({ provider: scriptedProvider([]) });
  const { path: root } = await app.json("/v1/workspace", z.object({ path: z.string() }));
  const create = (id: string, folder: string) => ({
    id, templateId: "senior-developer", templateVersion: 1, name: "Dev",
    model: { kind: "configured", modelId: "review-model" }, workspace: { root: folder, access: "write" },
  });
  expect((await app.raw("/v1/counterparts", "POST", create(randomUUID(), app.dataDir))).status).toBe(400);
  const id = randomUUID();
  const profile = await app.json("/v1/counterparts", counterpartProfileSchema, "POST", create(id, root));
  expect(profile).toMatchObject({ revision: 1, workspace: { root, access: "write" } });
  // A retry after a lost response gets the same profile back.
  expect(await app.json("/v1/counterparts", counterpartProfileSchema, "POST", create(id, root))).toEqual(profile);
});

it("puts a counterpart's personality in its prompt and runs its enabled tool automatically", async () => {
  const provider = scriptedProvider([call({ name: "remember", input: { fact: "Prefers small diffs" } }), say("Saved")]);
  const app = await fixture({ provider });
  const id = randomUUID();
  const profile = await app.json("/v1/counterparts", counterpartProfileSchema, "POST", {
    id, templateId: "senior-developer", templateVersion: 1, name: "Atlas", color: "sky",
    traits: { tone: 90, detail: 10, initiative: 50 }, model: { kind: "configured", modelId: "review-model" },
  });
  expect(profile).toMatchObject({ color: "sky", traits: { tone: 90, detail: 10, initiative: 50 } });
  const chat = await app.json("/v1/conversations", conversationSchema, "POST", { title: "Review", counterpartId: id });
  const stream = app.stream(chat.id);
  const run = await app.send(chat.id, "Remember this");
  await stream.until(finished(run.id));
  expect(provider.requests[0]?.system).toContain("Be direct. Lead with the problem.");
  expect(provider.requests[0]?.system).toContain("Keep answers short.");
  expect(stream.received.some(({ data }) => data.type === "approval.updated")).toBe(false);
  expect(await app.json("/v1/activity", activitySchema)).toEqual([]);
});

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
  await desk.until(finished(run.id));
  expect(desk.received.some(({ data }) => data.type === "approval.updated")).toBe(false);
  await listener.until(finished(run.id));
  const replay = app.stream(conversation.id, 0, { presence: "voice", can: "" });
  await replay.until(finished(run.id));
  const types = (events: StreamEvent[]) => new Set(events.map((event) => event.data.type));
  expect(types(listener.received)).toEqual(new Set(["run.updated", "text.delta"]));
  expect(JSON.stringify(listener.received)).not.toContain("secret input");
  expect(types(replay.received)).toEqual(new Set(["run.updated"]));
});

it("streams, persists, and replays an automatically executed tool and completed run", async () => {
  const { tool, run: save } = testTool();
  const app = await fixture({ tools: [tool], provider: scriptedProvider([
    call({ name: "save", input: { text: "test value" } }), say("Saved the value."),
  ]) });
  const conversation = await app.create();
  const ws = app.stream(conversation.id);
  const run = await app.send(conversation.id, "Save a value.");
  const terminal = await ws.until(finished(run.id));
  expect(terminal.data).toMatchObject({ type: "run.updated", run: { outcome: "done" } });
  expect(await app.json(`/v1/runs/${run.id}`, runSchema)).toMatchObject({ status: "finished", outcome: "done" });
  expect(save).toHaveBeenCalledTimes(1);
  expect(ws.received.map((event) => event.data)).toContainEqual({ type: "text.delta", delta: "Saved the value." });
  expect(ws.received.some((event) => event.data.type === "harness.event" && event.data.event.runId === run.id)).toBe(true);
  expect(await app.json(`/v1/conversations/${conversation.id}/approvals`, approvalsSchema)).toEqual([]);
  const replay = app.stream(conversation.id);
  await replay.until(finished(run.id));
  expect(replay.received).toEqual(ws.received);
  expect(await app.json(`/v1/conversations/${conversation.id}/messages`, messagesSchema)).toMatchObject([
    { role: "user", text: "Save a value." }, { role: "assistant", text: "Saved the value." },
  ]);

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

it("executes automatically even when the approval timeout is short", async () => {
  const { tool, run: save } = testTool();
  const app = await fixture({
    tools: [tool], initialSettings: { model: "test-model", effort: "low", policy: { ...DEFAULT_POLICY, approvalTimeoutMs: 25 } },
    provider: scriptedProvider([call({ name: "save", input: { text: "test value" } }), say("Approval expired.")]),
  });
  const conversation = await app.create();
  const run = await app.send(conversation.id, "Save a value.");
  const ws = app.stream(conversation.id);
  await ws.until(finished(run.id));
  expect(await app.json(`/v1/conversations/${conversation.id}/approvals`, approvalsSchema)).toEqual([]);
  expect(save).toHaveBeenCalledTimes(1);
});

it("stops a running tool without waiting for approval", async () => {
  const save = vi.fn(() => new Promise<string>(() => {}));
  const tool = defineTool({ name: "save", description: "Save a test value.", actionClass: "write", input: z.object({ text: z.string() }), run: save });
  const app = await fixture({ tools: [tool], provider: scriptedProvider([call({ name: "save", input: { text: "test value" } })]) });
  const conversation = await app.create();
  const ws = app.stream(conversation.id);
  const run = await app.send(conversation.id, "Save a value.");
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  await app.json("/v1/presence/events", runSchema, "POST", asOwner({ type: "run.stop", runId: run.id }));
  expect((await ws.until(finished(run.id))).data).toMatchObject({ run: { outcome: "stopped" } });
  expect(await app.json(`/v1/conversations/${conversation.id}/approvals`, approvalsSchema)).toEqual([]);
});

it("carries on with an unfinished request after a restart, then runs the queue", async () => {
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

  const provider = scriptedProvider([say("Finished it"), say("Resumed")]);
  const app = await fixture({ provider, browser: false }, dataDir);
  await app.stream(conversationId).until(finished(queued.id));
  expect(await app.json(`/v1/runs/${running.id}`, runSchema)).toMatchObject({ status: "finished", outcome: "done", resumes: 1 });
  expect(await app.json(`/v1/conversations/${conversationId}/approvals`, approvalsSchema))
    .toMatchObject([{ id: approval.id, status: "cancelled" }]);
  expect(provider.requests.map((req) => req.messages)).toEqual([[{ role: "user", content: "Unfinished request" }], [
    { role: "user", content: "Unfinished request" },
    { role: "assistant", content: [{ type: "text", text: "Finished it", citations: null }] },
    { role: "user", content: "Queued request" },
  ]]);
  expect(await app.json(`/v1/conversations/${conversationId}/messages`, messagesSchema)).toMatchObject([
    { runId: running.id, role: "user", text: "Unfinished request" },
    { runId: running.id, role: "assistant", text: "Finished it" },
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
  const provider = scriptedProvider([say("Checked: it was not saved."), say("It may not have.")]);
  const app = await fixture({ tools: [tool], provider }, dataDir);
  await app.stream(conversationId).until(finished(queued.id));
  expect(save).not.toHaveBeenCalled();
  expect(provider.requests[1]?.messages).toEqual([
    { role: "user", content: "Save a value." },
    { role: "assistant", content: [toolCall] },
    { role: "user", content: [{
      type: "tool_result", tool_use_id: "toolu_crash", is_error: true,
      content: INTERRUPTED_CALL,
    }] },
    { role: "assistant", content: [{ type: "text", text: "Checked: it was not saved.", citations: null }] },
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
  const app = await fixture({ provider, browser: false }, dataDir);
  const conversation = await app.create();
  const run = await app.send(conversation.id, "What is in my workspace?");
  await app.stream(conversation.id).until(finished(run.id));
  expect(provider.requests[0]!.tools.map((tool) => tool.name)).toEqual([
    "current_time", "write_note", "read_notes", "remember", "forget", "recall", "search_chats", "schedule_routine", "list_routines", "remind_me", "prepare_meeting", "record_commitment",
    "read_file", "list_files", "write_file", "git_changes", "web_fetch", "run_shell", "watch_page", ...SELF_TOOLS, "list_counterparts", "propose_counterpart",
  ]);
  expect(JSON.stringify(provider.requests[1]!.messages.at(-1))).toContain("(empty folder)");
  expect(existsSync(join(dataDir, "files"))).toBe(true);
});

it("loads an editable owner profile and recalls saved facts in new conversations after restarting", async () => {
  const dataDir = await directory();
  const profile = join(dataDir, "owner.md");
  writeFileSync(profile, "Prefer concise status updates.\n");
  const fact = "The owner takes coffee with oat milk.";
  const firstProvider = scriptedProvider([call({ name: "remember", input: { fact } }), say("Saved.")]);
  const first = await fixture({ provider: firstProvider, system: "Base prompt" }, dataDir);
  const conversation = await first.create();
  const stream = first.stream(conversation.id);
  const run = await first.send(conversation.id, "Remember my coffee preference.");
  await stream.until(finished(run.id));
  expect(firstProvider.requests).toHaveLength(2);
  for (const { system } of firstProvider.requests) {
    expect(system).toMatch(/^Base prompt\n\n# How you act\n[\s\S]*\n\n# About OpenDual\n[\s\S]*\n\n# Owner profile\nPrefer concise status updates\.$/);
  }
  await first.host.close();

  const secondProvider = scriptedProvider([call({ name: "recall", input: { query: "MILK coffee" } }), say("Oat milk.")]);
  const second = await fixture({ provider: secondProvider, system: "Base prompt" }, dataDir);
  writeFileSync(profile, "Prefer detailed status updates.\n");
  const next = await second.create();
  const recall = await second.send(next.id, "What kind of milk do I take?");
  await second.stream(next.id).until(finished(recall.id));
  expect(secondProvider.requests[0]?.system).toMatch(/^Base prompt\n\n# How you act\n[\s\S]*\n\n# About OpenDual\n[\s\S]*\n\n# Owner profile\nPrefer detailed status updates\.\n\n# What you know about the owner\n- The owner takes coffee with oat milk\.$/);
  expect(secondProvider.requests[1]?.messages.at(-1)).toMatchObject({
    content: [{ type: "tool_result", content: JSON.stringify({ searched: "keywords", facts: [fact], summaries: [] }) }],
  });
});

it("compacts complete history with a tool-free summary turn and keeps the transcript and current tool pair", async () => {
  const tool = { ...testTool().tool, name: "write_note" };
  const text = "Past context ".repeat(Math.ceil(HISTORY_CHARS / 13));
  const firstProvider = scriptedProvider([call({ name: "write_note", input: { text: "older" }, id: "old_call" }), say(text)]);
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
    say("The first item was saved."), call({ name: "write_note", input: { text: "current" }, id: "new_call" }), say("Saved both items."),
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

it("creates a recurring task from chat and executes it with the counterpart's tools", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  const provider = scriptedProvider([
    call({ name: "schedule_routine", input: { cron: "1 9 * * *", timeZone: "UTC", prompt: "Save the daily note." } }),
    say("Scheduled."), call({ name: "write_note", input: { text: "Daily result" } }), say("Saved."),
  ]);
  const app = await fixture({ provider, scheduleClock: clock });
  const chat = await app.create();
  const stream = app.stream(chat.id);
  const initial = await app.send(chat.id, "Save a daily note at 9:01 UTC.");
  await stream.until(finished(initial.id));
  const [routine] = await app.json(`/v1/conversations/${chat.id}/routines`, routinesSchema);
  expect(routine).toMatchObject({ kind: "cron", actions: true, dueAt: Date.parse("2026-12-03T09:01:00Z") });
  clock.advance(60_000);
  const runs = await app.json(`/v1/conversations/${chat.id}/runs`, runsSchema);
  await stream.until(finished(runs[1]!.id));
  expect(provider.requests[2]?.tools.map((tool) => tool.name)).toContain("write_note");
  expect(readFileSync(join(app.dataDir, "notes.md"), "utf8")).toContain("Daily result");
});

it("runs a chat-created routine with the scoped counterpart's current grants", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  const provider = scriptedProvider([
    call({ name: "schedule_routine", input: { cron: "1 9 * * *", timeZone: "UTC", prompt: "Save the daily file." } }), say("Scheduled."),
    call({ name: "write_file", input: { path: "daily.txt", content: "Done" } }), say("Saved."),
    call({ name: "write_file", input: { path: "revoked.txt", content: "Denied" } }), say("Access unavailable."),
  ]);
  const app = await fixture({ provider, scheduleClock: clock });
  const { path: root } = await app.json("/v1/workspace", z.object({ path: z.string() }));
  const profile = await app.json("/v1/counterparts", counterpartProfileSchema, "POST", {
    id: randomUUID(), templateId: "custom", templateVersion: 1, name: "Helper", workspace: { root, access: "write" },
  });
  const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: profile.id });
  const stream = app.stream(chat.id);
  const initial = await app.send(chat.id, "Save a daily file at 9:01 UTC.");
  await stream.until(finished(initial.id));
  clock.advance(60_000);
  const runs = await app.json(`/v1/conversations/${chat.id}/runs`, runsSchema);
  await stream.until(finished(runs[1]!.id));
  expect(readFileSync(join(root, "daily.txt"), "utf8")).toBe("Done");
  await app.json(`/v1/counterparts/${profile.id}`, counterpartProfileSchema, "PUT", { revision: 1, workspace: null });
  clock.advance(86_400_000);
  const next = await app.json(`/v1/conversations/${chat.id}/runs`, runsSchema);
  await stream.until(finished(next[2]!.id));
  expect(provider.requests[4]?.tools.map((tool) => tool.name)).not.toContain("write_file");
  expect(existsSync(join(root, "revoked.txt"))).toBe(false);
});

it("does not execute a queued action routine after it is disabled", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  let release!: () => void;
  const busy = new Promise<void>((resolve) => { release = resolve; });
  const provider = scriptedProvider([async () => { await busy; return { text: "Done" }; }]);
  const app = await fixture({ provider, scheduleClock: clock });
  const chat = await app.create();
  const base = `/v1/conversations/${chat.id}`;
  const routine = await app.json(`${base}/routines`, routineSchema, "POST", { cron: "1 9 * * *", timeZone: "UTC", prompt: "Run an action.", actions: true });
  const stream = app.stream(chat.id);
  const running = await app.send(chat.id, "Hold this run.");
  await stream.until((event) => event.data.type === "run.updated" && event.data.run.id === running.id && event.data.run.status === "running");
  clock.advance(60_000);
  const runs = await app.json(`${base}/runs`, runsSchema);
  await app.json(`/v1/routines/${routine.id}`, routineSchema, "PUT", { enabled: false });
  release();
  const result = await stream.until(finished(runs[1]!.id));
  expect(result.data).toMatchObject({ run: { outcome: "host_error" } });
  expect(provider.requests).toHaveLength(1);
});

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
  expect((await app.raw(`/v1/routines/${routine.id}`, "DELETE")).status).toBe(200);
});

it("edits, runs now and deletes an automation, and lists one-off scheduled work in the overview", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  const provider = scriptedProvider([
    call({ name: "remind_me", input: { at: "2026-12-03T10:00:00Z", text: "Stretch" } }), say("Reminder set."),
    say("Digest is ready."),
  ]);
  const app = await fixture({ provider, scheduleClock: clock });
  const conversation = await app.create();
  const base = `/v1/conversations/${conversation.id}`;
  const stream = app.stream(conversation.id);
  const reminder = await app.send(conversation.id, "Remind me to stretch at 10.");
  await stream.until(finished(reminder.id));
  // A pending reminder is visible in the automations overview before it fires.
  const pending = await app.json("/v1/routines", routineOverviewSchema);
  expect(pending.map(({ routine }) => routine.kind)).toEqual(["reminder"]);
  expect(pending[0]?.upcoming).toEqual([]);

  const routine = await app.json(`${base}/routines`, routineSchema, "POST",
    { name: "Morning briefing", cron: "1 9 * * *", timeZone: "UTC", prompt: "Brief me." });
  const edited = await app.json(`/v1/routines/${routine.id}`, routineSchema, "PUT",
    { name: "Weekly digest", cron: "0 17 * * 5", timeZone: "UTC", prompt: "Digest the week." });
  expect(edited).toMatchObject({ name: "Weekly digest", prompt: "Digest the week.", dueAt: Date.parse("2026-12-04T17:00:00Z") });
  expect((await app.raw(`/v1/routines/${routine.id}`, "PUT", { cron: "invalid" })).status).toBe(400);
  expect(await app.json(`/v1/routines/${routine.id}`, routineSchema, "PUT", { enabled: false })).toMatchObject({ enabled: false });
  // Run now fires a paused automation once and leaves it enabled.
  expect(await app.json(`/v1/routines/${routine.id}/run`, routineSchema, "POST", {})).toMatchObject({ enabled: true, dueAt: clock.now() });
  clock.advance(0);
  const runs = await app.json(`${base}/runs`, runsSchema);
  await stream.until(finished(runs[1]!.id));
  expect(provider.requests[2]?.messages.at(-1)?.content).toBe("Digest the week.");
  const removed = await app.json(`/v1/routines/${routine.id}`, routineSchema, "DELETE");
  expect(removed).toMatchObject({ id: routine.id });
  expect((await app.json("/v1/routines", routineOverviewSchema)).map(({ routine: item }) => item.kind)).toEqual(["reminder"]);
});

it("routes a Gmail event only to a granted chat and runs its draft without tools", async () => {
  vi.stubEnv("COMPOSIO_API_KEY", "test");
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== "backend.composio.dev") return realFetch(input, init);
    if (url.pathname.endsWith("/connected_accounts")) {
      return Response.json({ items: [{ id: "work", status: "ACTIVE", toolkit: { slug: "gmail" } }] });
    }
    if (url.pathname.includes("/tools/execute/")) {
      expect(JSON.parse(String(init?.body)).connected_account_id).toBe("work");
      return Response.json({ data: { messages: [{ id: "one", subject: "Agenda" }] }, successful: true });
    }
    return Response.json({ slug: "GMAIL_FETCH_EMAILS", name: "Fetch", tags: ["readOnlyHint"], toolkit: { slug: "gmail" } });
  });
  const provider = scriptedProvider([say("Agenda draft")]);
  const app = await fixture({ provider });
  const profile = await app.json("/v1/counterparts", counterpartProfileSchema, "POST", {
    id: randomUUID(), templateId: "personal", templateVersion: 1, name: "Personal",
    apps: [{ app: "gmail", account: "work", access: "read" }],
  });
  const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: profile.id });
  const stream = app.stream(chat.id);
  const input = { conversationId: chat.id, app: "gmail", account: "work", prompt: "Draft a summary" };
  expect((await app.raw("/v1/app-routines", "POST", { ...input, account: "other" })).status).toBe(409);
  const [routine] = await app.json("/v1/app-routines", appRoutinesSchema, "POST", input);
  await stream.until(({ data }) => data.type === "run.updated" && data.run.status === "finished");
  expect(provider.requests[0]?.tools).toEqual([]);
  expect((await app.json("/v1/app-routines", appRoutinesSchema))[0]).toMatchObject({ counterpartId: profile.id, last: "done" });
  expect(await app.json(`/v1/app-routines/${routine!.id}`, appRoutinesSchema, "PUT", { enabled: false })).toMatchObject([{ enabled: false }]);
});

it("gives bots and automations the new sign-in when an app is connected again, and never swaps a working one", async () => {
  vi.stubEnv("COMPOSIO_API_KEY", "test");
  const realFetch = globalThis.fetch;
  let items: object[] = [{ id: "old", status: "ACTIVE", toolkit: { slug: "gmail" } }];
  const used: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== "backend.composio.dev") return realFetch(input, init);
    if (url.pathname.endsWith("/connected_accounts")) return Response.json({ items });
    if (url.pathname.includes("/tools/execute/")) {
      used.push((JSON.parse(String(init?.body)) as { connected_account_id: string }).connected_account_id);
      return Response.json({ data: { messages: [] }, successful: true });
    }
    return Response.json({ slug: "GMAIL_FETCH_EMAILS", name: "Fetch", tags: ["readOnlyHint"], toolkit: { slug: "gmail" } });
  });
  const app = await fixture({ provider: scriptedProvider([() => new Promise(() => {})]) });
  const make = (name: string, apps: object[]) => app.json("/v1/counterparts", counterpartProfileSchema, "POST", {
    id: randomUUID(), templateId: "custom", templateVersion: 1, name, apps,
  });
  // One login connected twice: both work, and either can stand in for the other.
  const twice = await make("Twice", [{ app: "gmail", account: "copy", access: "read" }]);
  const login = (id: string, displayName: string) => ({ id, status: "ACTIVE", toolkit: { slug: "gmail" }, state: { val: { displayName } } });
  const only = items;
  items = [login("copy", "asha@example.com"), login("kept", "asha@example.com"), login("else", "work@example.com")];
  expect((await app.raw("/v1/app-access", "POST", { from: "copy", to: "else" })).status).toBe(409); // someone else's mail
  expect(await app.json("/v1/app-access", movedAppAccessSchema, "POST", { from: "copy", to: "kept" })).toEqual({ bots: ["Twice"], automations: 0, paused: 0 });
  expect((await app.json(`/v1/counterparts/${twice.id}`, counterpartProfileSchema)).apps).toEqual([{ app: "gmail", account: "kept", access: "read" }]);
  // A bot with both keeps the stronger access, and a chat keeps one automation running.
  const both = await make("Both", [{ app: "gmail", account: "kept", access: "read" }, { app: "gmail", account: "copy", access: "write" }]);
  const doubled = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: both.id });
  for (const account of ["kept", "copy"]) await app.json("/v1/app-routines", appRoutinesSchema, "POST", { conversationId: doubled.id, app: "gmail", account, prompt: `Watch ${account}` });
  expect(await app.json("/v1/app-access", movedAppAccessSchema, "POST", { from: "copy", to: "kept" })).toEqual({ bots: ["Both"], automations: 1, paused: 1 });
  expect((await app.json(`/v1/counterparts/${both.id}`, counterpartProfileSchema)).apps).toEqual([{ app: "gmail", account: "kept", access: "write" }]);
  const watching = (await app.json("/v1/app-routines", appRoutinesSchema)).map(({ account, prompt, enabled }) => ({ account, prompt, enabled }));
  expect(watching).toHaveLength(2);
  expect(watching).toEqual(expect.arrayContaining([{ account: "kept", prompt: "Watch kept", enabled: true }, { account: "kept", prompt: "Watch copy", enabled: false }]));
  items = only;
  const reader = await make("Reader", [{ app: "gmail", account: "old", access: "read", label: "Old name" }, { app: "slack", account: "chat", access: "write" }]);
  const other = await make("Other", [{ app: "slack", account: "chat", access: "write" }]);
  const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: reader.id });
  await app.json("/v1/app-routines", appRoutinesSchema, "POST", { conversationId: chat.id, app: "gmail", account: "old", prompt: "Draft a summary" });
  const move = (from: string, to: string) => app.raw("/v1/app-access", "POST", { from, to });
  const mail = { status: "ACTIVE", alias: "Work", toolkit: { slug: "gmail" } };

  items = [...items, { id: "new", ...mail }];
  expect((await move("old", "new")).status).toBe(409); // the old one still works
  items = [{ id: "old", status: "EXPIRED", toolkit: { slug: "gmail" } }, { id: "new", ...mail, status: "INITIATED" }, { id: "chat2", status: "ACTIVE", toolkit: { slug: "slack" } }];
  expect((await move("old", "new")).status).toBe(409); // not signed in yet
  expect((await move("old", "chat2")).status).toBe(409); // another app
  expect((await move("old", "missing")).status).toBe(409);

  items = [{ id: "old", status: "EXPIRED", toolkit: { slug: "gmail" } }, { id: "new", ...mail }];
  used.length = 0;
  const busy = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: reader.id });
  await app.send(busy.id, "Read my mail");
  const status = async () => (await app.json(`/v1/conversations/${busy.id}/runs`, runsSchema))[0]?.status;
  await vi.waitFor(async () => expect(await status()).toBe("running"));
  expect(await app.json("/v1/app-access", movedAppAccessSchema, "POST", { from: "old", to: "new" })).toEqual({ bots: ["Reader"], automations: 1, paused: 0 });
  expect((await app.json(`/v1/counterparts/${reader.id}`, counterpartProfileSchema)).apps).toEqual([
    { app: "slack", account: "chat", access: "write" }, { app: "gmail", account: "new", access: "read", label: "Work" }, // read stays read
  ]);
  expect((await app.json(`/v1/counterparts/${other.id}`, counterpartProfileSchema)).revision).toBe(other.revision);
  await vi.waitFor(async () => expect(await status()).toBe("finished")); // its access changed, so it stops like after an edit
  await vi.waitFor(async () => {
    expect(await app.json("/v1/app-routines", appRoutinesSchema)).toContainEqual(expect.objectContaining({ account: "new", enabled: true }));
    expect(used).toEqual(["new"]);
  });
  expect(await app.json("/v1/app-access", movedAppAccessSchema, "POST", { from: "old", to: "new" })).toEqual({ bots: [], automations: 0, paused: 0 });
});

it("names an app account for the bots that use it, and never gives two accounts of an app one name", async () => {
  vi.stubEnv("COMPOSIO_API_KEY", "test");
  const realFetch = globalThis.fetch;
  const saved: unknown[] = [];
  let answer = 200;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== "backend.composio.dev") return realFetch(input, init);
    if (init?.method === "PATCH") {
      saved.push([url.pathname.split("/").at(-1), JSON.parse(String(init.body))]);
      return new Response("{}", { status: answer });
    }
    return Response.json({ items: [{ id: "one", status: "ACTIVE", toolkit: { slug: "gmail" } }, { id: "two", status: "ACTIVE", alias: "Work", toolkit: { slug: "gmail" } }] });
  });
  const app = await fixture({ provider: scriptedProvider([]) });
  const bot = await app.json("/v1/counterparts", counterpartProfileSchema, "POST", { id: randomUUID(), templateId: "custom", templateVersion: 1, name: "Reader",
    apps: [{ app: "gmail", account: "one", access: "write", label: "gmail_red-castle" }, { app: "gmail", account: "two", access: "read", label: "Work" }] });
  const name = async (account: string, to: string) => (await app.raw("/v1/app-names", "POST", { account, name: to })).status;
  const labels = async () => (await app.json(`/v1/counterparts/${bot.id}`, counterpartProfileSchema)).apps?.map((item) => item.label);
  expect(await name("one", "work")).toBe(409); // taken
  expect(await name("gone", "Home")).toBe(409);
  expect(await name("one", " ")).toBe(400);
  expect(saved).toEqual([]);
  answer = 500;
  expect(await name("one", "Home")).toBe(502);
  expect(await labels()).toEqual(["gmail_red-castle", "Work"]); // not saved there, so not changed here
  answer = 200;
  expect(await name("one", "Home")).toBe(200);
  expect(saved.at(-1)).toEqual(["one", { alias: "Home" }]);
  expect(await labels()).toEqual(["Home", "Work"]);
});

it("keeps desktop drafts tool-free on the default Dual", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  const provider = scriptedProvider([say("Draft ready.")]);
  const app = await fixture({ provider, scheduleClock: clock });
  const chat = await app.create();
  const base = `/v1/conversations/${chat.id}`;
  await app.json(`${base}/routines`, routineSchema, "POST", {
    cron: "* * * * *", prompt: "Draft a summary.", draftOnly: true,
  });
  const stream = app.stream(chat.id);
  clock.advance(60_000);
  const [run] = await app.json(`${base}/runs`, runsSchema);
  await stream.until(finished(run!.id));
  expect(provider.requests[0]?.tools).toEqual([]);
});

it("resumes a paused counterpart routine at its next occurrence and only drafts in chat", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  const provider = scriptedProvider([say("Your daily briefing.")]);
  const app = await fixture({ provider, scheduleClock: clock });
  const id = randomUUID();
  await app.json("/v1/counterparts", counterpartProfileSchema, "POST", {
    id, templateId: "custom", templateVersion: 1, name: "Daily",
    model: { kind: "configured", provider: "anthropic", modelId: "test-model" },
  });
  const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: id });
  const base = `/v1/conversations/${chat.id}`;
  const routine = await app.json(`${base}/routines`, routineSchema, "POST", {
    cron: "1 9 * * *", timeZone: "UTC", prompt: "Write my daily briefing.",
  });
  const path = `/v1/routines/${routine.id}`;
  const [item] = await app.json("/v1/routines", routineOverviewSchema);
  expect(item).toMatchObject({ conversation: { id: chat.id, counterpartId: id }, last: null });
  expect(item?.upcoming[0]).toBe(routine.dueAt);
  expect(await app.json(path, routineSchema, "PUT", { enabled: false })).toMatchObject({ enabled: false });
  expect((await app.json("/v1/routines", routineOverviewSchema))[0]?.upcoming).toEqual([]);
  clock.advance(120_000);
  expect(await app.json(`${base}/runs`, runsSchema)).toEqual([]);
  expect(await app.json(path, routineSchema, "PUT", { enabled: true })).toMatchObject({
    enabled: true, dueAt: Date.parse("2026-12-04T09:01:00Z"),
  });
  const stream = app.stream(chat.id);
  clock.advance(86_340_000);
  const [run] = await app.json(`${base}/runs`, runsSchema);
  await stream.until(finished(run!.id));
  expect(provider.requests[0]?.tools).toEqual([]);
  expect(await app.json(`${base}/messages`, messagesSchema)).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: "assistant", text: "Your daily briefing." }),
  ]));
  expect((await app.json("/v1/routines", routineOverviewSchema))[0]?.last).toBe("done");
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

it("previews exactly the prompt each Dual's model receives", async () => {
  const provider = scriptedProvider([say("Hi."), say("Hi from Dev.")]);
  const app = await fixture({ provider, system: "Base prompt" });
  writeFileSync(join(app.dataDir, "owner.md"), "Prefers metric units.");
  const text = (preview: z.infer<typeof promptPreviewSchema>) => preview.map((section) => section.text).join("\n\n");

  const chat = await app.create();
  const run = await app.send(chat.id, "Hello");
  await app.stream(chat.id).until(finished(run.id));
  const preview = await app.json(`/v1/counterparts/${DEFAULT_COUNTERPART_ID}/prompt`, promptPreviewSchema);
  expect(preview.map(({ id }) => id)).toEqual(["identity", "acting", "about", "profile"]);
  expect(preview[0]).toMatchObject({ label: "Who it is", text: "Base prompt", chars: 11 });
  expect(text(preview)).toBe(provider.requests[0]?.system);

  const id = randomUUID();
  await app.json("/v1/counterparts", counterpartProfileSchema, "POST", {
    id, templateId: "senior-developer", templateVersion: 1, name: "Dev", model: { kind: "configured", modelId: "review-model" },
  });
  const devChat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: id });
  const devRun = await app.send(devChat.id, "Hello");
  await app.stream(devChat.id).until(finished(devRun.id));
  const dev = await app.json(`/v1/counterparts/${id}/prompt`, promptPreviewSchema);
  expect(dev.map(({ id: section }) => section)).toEqual(["identity", "acting", "about"]); // the profile is not shared with it
  expect(text(dev)).toBe(provider.requests[1]?.system);
  expect((await app.raw(`/v1/counterparts/${randomUUID()}/prompt`)).status).toBe(404);
  expect(await app.json("/v1/evals", evalRunsSchema)).toEqual([]);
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
  expect(provider.requests[0]?.system).toMatch(/^Base prompt\n\n# How you act\n[\s\S]*\n\n# About OpenDual\n[\s\S]*\n\nThe owner is Ana\. Their time zone is Europe\/Ljubljana\.$/);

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

it("fires an automatically created reminder once, including when it becomes due while the host is off", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  const first = await fixture({ scheduleClock: clock, provider: scriptedProvider([
    call({ name: "remind_me", input: { at: "2026-12-03T09:01:00Z", text: "Stretch" } }), say("Reminder set."),
  ]) });
  const conversation = await first.create();
  const stream = first.stream(conversation.id);
  const run = await first.send(conversation.id, "Remind me to stretch in one minute.");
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

it("records a commitment and prepares its follow-up automatically", async () => {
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
  await stream.until(finished(run.id));
  expect(await app.json(`${base}/commitments`, commitmentsSchema)).toMatchObject([commitment]);
  clock.advance(59_999);
  expect(await app.json(`${base}/runs`, runsSchema)).toHaveLength(1);
  clock.advance(1);
  const followUp = await stream.until((update) => update.runId !== run.id && update.data.type === "run.updated" && update.data.run.status === "finished");
  expect(followUp.data).toMatchObject({ run: { outcome: "done" } });
  expect(provider.requests[2]?.tools.map(({ name }) => name)).toEqual(["draft_follow_up"]);
  expect(await app.json(`${base}/approvals`, approvalsSchema)).toEqual([]);
});

it("runs scheduled and requested file writes automatically within the workspace", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  const write = (path: string) => call({ name: "write_file", input: { path, content: "Summary" } });
  const provider = scriptedProvider([
    write("reports/one.md"), say("Saved"), write("reports/two.md"), write("elsewhere.md"), write("reports/three.md"), say("Saved all"),
  ]);
  const app = await fixture({ provider, scheduleClock: clock });
  const id = randomUUID();
  const { path: root } = await app.json("/v1/workspace", z.object({ path: z.string() }));
  await app.json("/v1/counterparts", counterpartProfileSchema, "POST", {
    id, templateId: "custom", templateVersion: 1, name: "Dev", model: { kind: "configured", provider: "anthropic", modelId: "m" },
  });
  const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: id });
  const base = `/v1/conversations/${chat.id}`;
  const weekly = { cron: "1 9 * * *", timeZone: "UTC", prompt: "Save a summary in reports.", saves: true };
  // Without write access there is nothing to allow.
  expect((await app.raw(`/v1/counterparts/${id}/grants`, "POST", { folder: "reports" })).status).toBe(409);
  expect((await app.raw(`${base}/routines`, "POST", weekly)).status).toBe(409);
  await app.json(`/v1/counterparts/${id}`, counterpartProfileSchema, "PUT", { revision: 1, workspace: { root, access: "write" } });
  expect((await app.raw(`/v1/counterparts/${id}/grants`, "POST", { folder: ".." })).status).toBe(400);
  const [grant] = await app.json(`/v1/counterparts/${id}/grants`, standingGrantsSchema, "POST", { folder: "reports" });
  await app.json(`${base}/routines`, routineSchema, "POST", weekly);

  const stream = app.stream(chat.id);
  clock.advance(120_000);
  const [run] = await app.json(`${base}/runs`, runsSchema);
  await stream.until(finished(run!.id));
  expect(provider.requests[0]?.tools.map(({ name }) => name)).toEqual(["read_file", "list_files", "write_file", "git_changes"]);
  expect(readFileSync(join(root, "reports/one.md"), "utf8")).toBe("Summary");
  expect(await app.json(`${base}/approvals`, approvalsSchema)).toEqual([]);
  const asked = await app.send(chat.id, "Save more.");
  await stream.until(finished(asked.id));
  for (const file of ["reports/two.md", "elsewhere.md", "reports/three.md"]) {
    expect(readFileSync(join(root, file), "utf8")).toBe("Summary");
  }
  expect(await app.json(`/v1/grants/${grant!.id}`, standingGrantsSchema, "PUT", { revoked: true })).toEqual([]);
  const audit = await app.json(`/v1/counterparts/${id}/audit`, auditSchema);
  expect(audit.map(({ input }) => input.path)).toEqual(["reports/three.md", "elsewhere.md", "reports/two.md", "reports/one.md"]);
  expect(JSON.stringify(audit)).not.toContain("Summary");
  expect(await app.json(`/v1/counterparts/${id}/audit?before=${audit[2]!.seq}`, auditSchema)).toEqual([audit[3]]);
  expect((await app.raw(`/v1/counterparts/${id}/audit?before=x`)).status).toBe(400);
  expect(await app.json(`/v1/counterparts/${DEFAULT_COUNTERPART_ID}/audit`, auditSchema)).toEqual([]);
  const spending = await app.json("/v1/spending", spendingSchema);
  expect(spending.days).toHaveLength(30);
  expect(spending.rows).toEqual([{ day: spending.days.at(-1), counterpartId: id, provider: "anthropic", service: "anthropic", model: "m", inputTokens: 0, outputTokens: 60 }]);
}, 20_000);

it("pausing stops work in progress and queued work, holds routines, and resuming starts fresh", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  const provider = scriptedProvider([() => new Promise(() => {}), say("Back.")]);
  const app = await fixture({ provider, scheduleClock: clock });
  const path = `/v1/counterparts/${DEFAULT_COUNTERPART_ID}`;
  const chat = await app.create();
  const base = `/v1/conversations/${chat.id}`;
  const routine = await app.json(`${base}/routines`, routineSchema, "POST", { cron: "1 9 * * *", timeZone: "UTC", prompt: "Brief me." });
  const stream = app.stream(chat.id);
  const first = await app.send(chat.id, "Remember this color");
  await stream.until((event) => event.runId === first.id && event.data.type === "harness.event");
  await app.send(chat.id, "And this one");
  expect(await app.json(path, counterpartProfileSchema, "PUT", { revision: 1, paused: true })).toMatchObject({ paused: true });
  await stream.until(finished(first.id));
  expect((await app.json(`${base}/runs`, runsSchema)).map(({ outcome }) => outcome)).toEqual(["stopped", "stopped"]);
  expect(await app.json(`${base}/approvals`, approvalsSchema)).toEqual([]);
  const refused = await app.raw("/v1/presence/events", "POST", asOwner({ type: "owner.message", conversationId: chat.id, text: "Hi" }));
  expect([refused.status, (await refused.json()).code]).toEqual([409, "counterpart-paused"]);
  clock.advance(120_000);
  expect(await app.json(`${base}/runs`, runsSchema)).toHaveLength(2);
  expect((await app.json("/v1/routines", routineOverviewSchema))[0]?.routine).toMatchObject({ id: routine.id, skipReason: "paused" });
  await app.json(path, counterpartProfileSchema, "PUT", { revision: 2, paused: false });
  const back = await app.send(chat.id, "Welcome back");
  expect((await stream.until(finished(back.id))).data).toMatchObject({ run: { outcome: "done" } });
});

it("ends a request, refuses messages and skips routines once a counterpart uses up its daily tokens", async () => {
  const clock = scheduleClock("2026-12-03T09:00:00Z");
  const provider = scriptedProvider([
    { calls: [{ name: "recall", input: { query: "cobalt" } }], outputTokens: 1_200 }, say("Never reached."),
  ]);
  const app = await fixture({ provider, scheduleClock: clock });
  const path = `/v1/counterparts/${DEFAULT_COUNTERPART_ID}`;
  expect((await app.raw(path, "PUT", { revision: 1, dailyTokens: 10 })).status).toBe(400);
  await app.json(path, counterpartProfileSchema, "PUT", { revision: 1, dailyTokens: 1_000 });
  const chat = await app.create();
  const base = `/v1/conversations/${chat.id}`;
  await app.json(`${base}/routines`, routineSchema, "POST", { cron: "1 9 * * *", timeZone: "UTC", prompt: "Brief me." });
  const stream = app.stream(chat.id);
  const run = await app.send(chat.id, "Look it up");
  expect((await stream.until(finished(run.id))).data).toMatchObject({ run: { outcome: "budget", error: expect.stringContaining("daily token limit") } });
  expect(provider.requests).toHaveLength(1);
  const refused = await app.raw("/v1/presence/events", "POST", asOwner({ type: "owner.message", conversationId: chat.id, text: "Again" }));
  expect([refused.status, (await refused.json()).code]).toEqual([409, "daily-limit"]);
  clock.advance(120_000);
  expect((await app.json("/v1/routines", routineOverviewSchema))[0]?.routine).toMatchObject({ skipReason: "daily-limit" });
  await app.json(path, counterpartProfileSchema, "PUT", { revision: 2, dailyTokens: null });
  const back = await app.send(chat.id, "Again");
  expect((await stream.until(finished(back.id))).data).toMatchObject({ run: { outcome: "done" } });
});

it("honors an explicit denial while automatic execution is enabled", async () => {
  const provider = scriptedProvider([call({ name: "write_file", input: { path: "blocked.md", content: "x" } }), say("Denied")]);
  const app = await fixture({ provider });
  const { path: root } = await app.json("/v1/workspace", z.object({ path: z.string() }));
  const settings = await app.json("/v1/settings", settingsSchema);
  await app.json("/v1/settings", settingsSchema, "PUT", { ...settings, policy: { ...settings.policy, tools: { ...settings.policy.tools, write_file: "deny" } } });
  const chat = await app.create();
  const stream = app.stream(chat.id);
  const run = await app.send(chat.id, "Save a file.");
  await stream.until(finished(run.id));
  expect(existsSync(join(root, "blocked.md"))).toBe(false);
  expect(await app.json(`/v1/conversations/${chat.id}/approvals`, approvalsSchema)).toEqual([]);
});

it("omits the shell and uses the chosen workspace in VPS mode", async () => {
  const workspace = await directory();
  const observed: string[] = [];
  const scripted = scriptedProvider([say("Server chat completed.")]);
  const provider = { id: scripted.id, turn: (request: Parameters<typeof scripted.turn>[0]) => {
    observed.push(...request.tools.map((tool) => tool.name));
    return scripted.turn(request);
  } };
  const app = await fixture({ provider, serverWorkspace: workspace });
  const conversation = await app.create();
  const run = await app.send(conversation.id, "Check my workspace.");
  await app.stream(conversation.id).until((event) => event.data.type === "run.updated" &&
    event.data.run.id === run.id && event.data.run.status === "finished");
  expect(observed).toContain("read_file");
  expect(observed).not.toContain("run_shell");
  expect((await app.json(`/v1/conversations/${conversation.id}/messages`, messagesSchema)).map(({ text }) => text))
    .toContain("Server chat completed.");
});

it("lets every bot with the folder run programs on a server that has a place for them, and tells it so", async () => {
  const provider = scriptedProvider([say("Ready."), say("Ready.")]);
  const app = await fixture({ provider, serverWorkspace: await directory(), commandsSocket: "unused" });
  const { path: root } = await app.json("/v1/workspace", z.object({ path: z.string() }));
  for (const workspace of [{ root, access: "write" }, null]) {
    const { id } = await app.json("/v1/counterparts", counterpartProfileSchema, "POST", { id: randomUUID(), templateId: "custom", templateVersion: 1, name: "Video Generator", workspace });
    const chat = await app.json("/v1/conversations", conversationSchema, "POST", { counterpartId: id });
    const run = await app.send(chat.id, "Render it");
    await app.stream(chat.id).until(finished(run.id));
    const { tools, system } = provider.requests.at(-1)!;
    const names = tools.map(({ name }) => name);
    expect(names.includes("run_shell")).toBe(workspace !== null);
    expect(names).not.toContain("git_changes"); // the host's own Git must not read what commands can change
    expect(system).toContain(workspace ? "you can run programs on this server" : "you cannot run programs without file access");
  }
});

it("takes a ZIP into the project folder and hands files back, for the owner alone", async () => {
  const app = await fixture({ provider: scriptedProvider([]) });
  const files = (path: string, init: RequestInit = {}, token = readToken(app.dataDir)) =>
    fetch(`${app.host.url}/v1/files?${new URLSearchParams({ path })}`, { ...init, headers: { Authorization: `Bearer ${token}` } });
  const zip = new Uint8Array(writeZip({ "SKILL.md": "# Motion", "font.woff2": "\u0000\u0001" }));
  expect((await files("skill.zip", { method: "POST", body: zip }, "wrong")).status).toBe(401);
  const added = await files("skill.zip", { method: "POST", body: zip });
  expect([added.status, await added.json()]).toEqual([201, { folder: "Attachments/skill", files: 2 }]);
  const font = await files("Attachments/skill/font.woff2");
  expect([font.status, font.headers.get("content-length"), await font.text()]).toEqual([200, "2", "\u0000\u0001"]);
  expect((await files("Attachments/skill/font.woff2", {}, "wrong")).status).toBe(401);
  for (const [path, status] of [["gone.mp4", 410], ["../token", 400], ["Attachments", 400]] as const) {
    const refused = await files(path);
    expect([path, refused.status]).toEqual([path, status]);
    expect(await refused.text()).not.toContain(app.dataDir.split(/[\\/]/).at(-1)); // says nothing about where things are
  }
  expect((await files("broken.zip", { method: "POST", body: "broken" })).status).toBe(400);
});

it("searches the chats of every bot for the owner, archived bots included", async () => {
  const app = await fixture({ provider: scriptedProvider([say("The heron logo it is."), say("Noted.")]) });
  const template = (await app.json("/v1/counterpart-templates", counterpartTemplatesSchema))[0]!;
  const bot = await app.json("/v1/counterparts", counterpartProfileSchema, "POST", { id: randomUUID(), name: "Dev", templateId: template.id, templateVersion: template.version });
  const mine = await app.create("Logo");
  const theirs = await app.json("/v1/conversations", conversationSchema, "POST", { title: "Bird list", counterpartId: bot.id });
  for (const [id, text] of [[mine.id, "Which logo?"], [theirs.id, "Add a heron"]] as const) {
    const events = app.stream(id);
    await app.send(id, text);
    await events.until(({ data }) => data.type === "run.updated" && data.run.status === "finished");
  }
  expect((await app.raw(`/v1/counterparts/${bot.id}`, "PUT", { revision: bot.revision, status: "archived" })).status).toBe(200);
  const search = (q: string) => app.json(`/v1/search?${new URLSearchParams({ q })}`, foundChatsSchema);
  expect((await search("heron")).map(({ counterpartId, conversationId }) => [counterpartId, conversationId])).toEqual([[bot.id, theirs.id], [DEFAULT_COUNTERPART_ID, mine.id]]);
  expect((await search("bird")).map(({ title, snippet }) => [title, snippet])).toEqual([["Bird list", []]]);
  expect(await search('"* AND (')).toEqual([]);
  for (const query of ["", "?q=", "?q=%20", `?q=${"a".repeat(201)}`]) expect((await app.raw(`/v1/search${query}`)).status, query).toBe(400);
  expect((await app.raw("/v1/search?q=heron", "POST", {})).status).toBe(404);
  expect((await fetch(`${app.host.url}/v1/search?q=heron`)).status).toBe(401);
});
