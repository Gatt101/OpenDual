import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import { defineTool } from "@opendual/core/tools";
import { readToken } from "@opendual/host/config";
import { startHost, type OpenDualHost } from "@opendual/host";
import { hostClient } from "@opendual/host-client";
import {
  companionResponseSchema, companionResults, streamFrameSchema, type CompanionResponse, type StreamFrame,
} from "@opendual/protocol/companion";
import { conversationSchema, counterpartProfileSchema, counterpartProfilesSchema, DEFAULT_COUNTERPART_ID, inboxSchema, mascotFor, runSchema, settingsSchema } from "@opendual/protocol";
import type { Presence } from "@opendual/protocol/presence";
import { envelopeSchema, newId, newKey, open, parsePairingLink, seal, type Pairing } from "@opendual/secure-channel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { z } from "zod";
import { startCompanion, type Companion } from "../src/companion.ts";
import { isPrivateAddress } from "../src/network.ts";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function directory(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function setup(script: Parameters<typeof scriptedProvider>[0] = [], hold: { until?: Promise<void> } = {}, ownTools = false) {
  let offset = 0;
  const clock = () => Date.now() + offset;
  const save = vi.fn(() => "Saved.");
  const hostDir = await directory("opendual-companion-host-");
  const host: OpenDualHost = await startHost({
    dataDir: hostDir, port: 0, provider: scriptedProvider(script),
    ...(ownTools ? { browser: false } : { tools: [defineTool({ name: "save", description: "Save a test value.", actionClass: "write", input: z.object({ text: z.string() }), run: save })] }),
  });
  cleanup.push(() => host.close());
  const hostPort = Number(new URL(host.url).port);
  const dataDir = await directory("opendual-companion-");
  const companion: Companion = await startCompanion({
    dataDir, port: 0, bind: "127.0.0.1", now: clock,
    urls: (port) => [`http://127.0.0.1:${port}`],
    host: async () => {
      await hold.until;
      return hostClient(hostPort, readToken(hostDir));
    },
  });
  cleanup.push(() => companion.close());
  const base = `http://127.0.0.1:${companion.port}`;
  return { companion, base, dataDir, hostDir, hostPort, save, clock, advance: (ms: number) => { offset += ms; } };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** A test phone that speaks the sealed protocol. */
function phone(app: Setup, pairing: Pick<Pairing, "deviceId" | "key">) {
  const body = (payload: object) => seal(pairing.key, pairing.deviceId, "request", { t: app.clock(), id: newId(), ...payload });
  async function post(sealed: object): Promise<{ status: number; reply?: CompanionResponse; plain?: unknown }> {
    const response = await fetch(`${app.base}/v1/call`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sealed), signal: AbortSignal.timeout(4000),
    });
    const json: unknown = await response.json();
    if (response.status !== 200) return { status: response.status, plain: json };
    return { status: 200, reply: companionResponseSchema.parse(open(pairing.key, envelopeSchema.parse(json), "response")) };
  }
  async function request(payload: { op: string } & Record<string, unknown>) {
    const sealed = body(payload);
    const result = await post(sealed);
    if (result.reply) expect(result.reply.re).toBe((open(pairing.key, sealed, "request") as { id: string }).id);
    return result;
  }
  function stream(conversationId: string) {
    const socket = new WebSocket(`${app.base.replace("http:", "ws:")}/v1/stream`);
    cleanup.push(async () => socket.terminate());
    const frames: StreamFrame[] = [];
    const waiters: Array<() => void> = [];
    const openId = newId();
    let closed: { code: number } | undefined;
    socket.on("open", () => socket.send(JSON.stringify(seal(pairing.key, pairing.deviceId, "stream-open", {
      t: app.clock(), id: openId, conversationId, after: 0,
    }))));
    socket.on("message", (raw) => {
      const frame = streamFrameSchema.parse(open(pairing.key, envelopeSchema.parse(JSON.parse(String(raw))), "frame"));
      expect(frame.re).toBe(openId);
      expect(frame.s).toBe(frames.length); // counted from 0, no gaps
      frames.push(frame);
      for (const wake of waiters.splice(0)) wake();
    });
    socket.on("close", (code) => {
      closed = { code };
      for (const wake of waiters.splice(0)) wake();
    });
    async function until(predicate: (frame: StreamFrame) => boolean): Promise<StreamFrame> {
      const deadline = Date.now() + 4000;
      for (;;) {
        const found = frames.find(predicate);
        if (found) return found;
        if (closed) throw new Error(`Stream closed with ${closed.code}.`);
        if (Date.now() > deadline) throw new Error("Timed out waiting for a frame.");
        await new Promise<void>((resolve) => { waiters.push(resolve); setTimeout(resolve, 100); });
      }
    }
    const closedWith = async () => {
      while (!closed) await new Promise<void>((resolve) => { waiters.push(resolve); setTimeout(resolve, 100); });
      return closed.code;
    };
    return { frames, until, closedWith };
  }
  return { request, post, body, stream };
}

async function paired(app: Setup, name = "Test phone") {
  const pairing = parsePairingLink(app.companion.pair().link);
  const device = phone(app, pairing);
  const result = await device.request({ op: "pair", name });
  expect(result.reply).toMatchObject({ ok: true, value: { name } });
  return { pairing, device };
}

describe("pairing", () => {
  it("pairs once with the code's key, and only then allows other operations", async () => {
    const app = await setup();
    const offer = app.companion.pair();
    expect(offer.urls).toEqual([app.base]);
    expect(offer.qr.size).toBeGreaterThan(20);
    const pairing = parsePairingLink(offer.link);
    const device = phone(app, pairing);

    expect((await device.request({ op: "conversations" })).reply).toMatchObject({ ok: false, status: 403 });
    expect((await device.request({ op: "pair", name: "Test phone" })).reply).toMatchObject({ ok: true });
    expect(app.companion.devices()).toMatchObject([{ id: pairing.deviceId, name: "Test phone", status: "paired" }]);
    expect((await device.request({ op: "pair", name: "Again" })).reply).toMatchObject({ ok: false, status: 409 });
    expect((await device.request({ op: "conversations" })).reply).toMatchObject({ ok: true, value: [] });

    const stranger = phone(app, { deviceId: newId(), key: newKey() });
    expect((await stranger.request({ op: "conversations" })).status).toBe(401);
  });

  it("refuses a pairing code after it expires", async () => {
    const app = await setup();
    const pairing = parsePairingLink(app.companion.pair().link);
    app.advance(5 * 60_000 + 1);
    expect((await phone(app, pairing).request({ op: "pair", name: "Late phone" })).status).toBe(401);
    expect(app.companion.devices()).toEqual([]);
  });

  it("keeps only the newest pairing code, and cancels unused codes without touching paired devices", async () => {
    const app = await setup();
    const first = parsePairingLink(app.companion.pair().link);
    const second = parsePairingLink(app.companion.pair().link);
    expect((await phone(app, first).request({ op: "pair", name: "Old code" })).status).toBe(401);
    expect((await phone(app, second).request({ op: "pair", name: "New code" })).reply).toMatchObject({ ok: true });

    const hidden = parsePairingLink(app.companion.pair().link);
    expect(app.companion.cancelPairing(hidden.deviceId)).toBe(true);
    expect((await phone(app, hidden).request({ op: "pair", name: "Hidden code" })).status).toBe(401);
    expect(app.companion.cancelPairing(second.deviceId)).toBe(false);
    expect(app.companion.devices()).toMatchObject([{ id: second.deviceId, status: "paired" }]);
  });

  it("keeps paired devices across restarts", async () => {
    const app = await setup();
    const { pairing } = await paired(app);
    await app.companion.close();
    const again = await startCompanion({
      dataDir: app.dataDir, port: 0, bind: "127.0.0.1", urls: (port) => [`http://127.0.0.1:${port}`],
      host: async () => { throw new Error("not needed"); },
    });
    cleanup.push(() => again.close());
    expect(again.devices()).toMatchObject([{ id: pairing.deviceId, status: "paired", name: "Test phone" }]);
  });
});

describe("allowlist and replay", () => {
  it("rejects operations outside the allowlist, host paths, plaintext and replays", async () => {
    const app = await setup();
    const { device } = await paired(app);
    expect((await device.request({ op: "settings" })).status).toBe(400);
    expect((await device.request({ op: "saveSettings", model: "x" })).status).toBe(400);
    for (const path of ["/v1/settings", "/v1/conversations"]) {
      expect((await fetch(app.base + path)).status).toBe(404);
    }
    const plaintext = await fetch(`${app.base}/v1/call`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "conversations" }),
    });
    expect(plaintext.status).toBe(401);

    const sealed = device.body({ op: "conversations" });
    expect((await device.post(sealed)).reply).toMatchObject({ ok: true });
    // The replay's answer is unsealed, so it can never stand in for the sealed answer to the original.
    const replayed = await device.post(sealed);
    expect(replayed.status).toBe(409);
    expect(replayed.reply).toBeUndefined();
  });

  it("rejects a request captured before a restart", async () => {
    const app = await setup();
    const { pairing, device } = await paired(app);
    const captured = device.body({ op: "conversations" });
    await app.companion.close();
    app.advance(10);
    const again = await startCompanion({
      dataDir: app.dataDir, port: 0, bind: "127.0.0.1", now: app.clock, urls: (port) => [`http://127.0.0.1:${port}`],
      host: async () => hostClient(app.hostPort, readToken(app.hostDir)),
    });
    cleanup.push(() => again.close());
    const post = (body: object) => fetch(`http://127.0.0.1:${again.port}/v1/call`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    expect((await post(captured)).status).toBe(409);
    expect((await post(seal(pairing.key, pairing.deviceId, "request", { t: app.clock(), id: newId(), op: "conversations" }))).status).toBe(200);
  });

  it("never locks a paired phone out, however many bad requests share its address", async () => {
    const app = await setup();
    const { device } = await paired(app);
    for (let i = 0; i < 25; i++) {
      const junk = await fetch(`${app.base}/v1/call`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      expect(junk.status).toBe(401);
    }
    expect((await device.request({ op: "conversations" })).reply).toMatchObject({ ok: true });
  });

  it("refuses request bodies larger than any valid request", async () => {
    const app = await setup();
    const big = await fetch(`${app.base}/v1/call`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ c: "x".repeat(300 * 1024) }),
    });
    expect(big.status).toBe(413);
  });
});

describe("revocation", () => {
  it("removes a device: its requests fail and its open stream closes", async () => {
    const app = await setup();
    const { pairing, device } = await paired(app);
    const created = await device.request({ op: "createConversation", title: "Phone chat" });
    const conversation = companionResults.createConversation.parse(created.reply?.ok && created.reply.value);
    const stream = device.stream(conversation.id);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(app.companion.revoke(pairing.deviceId)).toBe(true);
    expect(await stream.closedWith()).toBe(4401);
    expect((await device.request({ op: "conversations" })).status).toBe(401);
    expect(app.companion.devices()).toEqual([]);
  });
});

describe("revocation while a stream opens", () => {
  it("closes a stream whose device is removed while the host is still connecting", async () => {
    const hold: { until?: Promise<void> } = {};
    const app = await setup([], hold);
    const { pairing, device } = await paired(app);
    const created = await device.request({ op: "createConversation", title: "Phone chat" });
    const conversation = companionResults.createConversation.parse(created.reply?.ok && created.reply.value);
    let release!: () => void;
    hold.until = new Promise((resolve) => { release = resolve; });
    const stream = device.stream(conversation.id);
    await new Promise((resolve) => setTimeout(resolve, 200)); // the open is now waiting on the host
    app.companion.revoke(pairing.deviceId);
    release();
    expect(await stream.closedWith()).toBe(4401);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(stream.frames).toHaveLength(0);
  });
});

describe("send and execute", () => {
  it("runs a conversation and its tool automatically through the companion", async () => {
    const app = await setup([call({ name: "save", input: { text: "test value" } }), say("Saved the value.")]);
    const { device } = await paired(app);
    const created = await device.request({ op: "createConversation", title: "Phone chat" });
    const conversation = companionResults.createConversation.parse(created.reply?.ok && created.reply.value);
    const stream = device.stream(conversation.id);

    const sent = await device.request({ op: "send", conversationId: conversation.id, text: "Save a value." });
    const run = companionResults.send.parse(sent.reply?.ok && sent.reply.value);
    const done = await stream.until((frame) => frame.event.runId === run.id && frame.event.data.type === "run.updated"
      && frame.event.data.run.status === "finished");
    expect(done.event.data).toMatchObject({ run: { outcome: "done" } });
    expect(app.save).toHaveBeenCalledTimes(1);

    const state = await device.request({ op: "conversation", conversationId: conversation.id });
    const snapshot = companionResults.conversation.parse(state.reply?.ok && state.reply.value);
    expect(snapshot.messages).toMatchObject([{ role: "user", text: "Save a value." }, { role: "assistant", text: "Saved the value." }]);

    // The audit log records what the device did, never what it said.
    const audit = await readFile(join(app.dataDir, "audit.jsonl"), "utf8");
    expect(audit).toContain('"op":"send"');
    expect(audit).not.toContain('"op":"decide"');
    expect(audit).not.toContain("Save a value.");
  });

  it("forwards attachments, and logs how many and how large they were but never what they were", async () => {
    const app = await setup([say("Seen.")]);
    const { device } = await paired(app);
    const created = await device.request({ op: "createConversation", title: "Phone chat" });
    const conversation = companionResults.createConversation.parse(created.reply?.ok && created.reply.value);
    const attachments = [
      { kind: "text", name: "private-notes.txt", mediaType: "text/plain", text: "SECRET FILE BODY" },
      { kind: "image", name: "private-photo.png", mediaType: "image/png", data: "iVBORw0KGgo=" },
    ];

    const sent = await device.request({ op: "send", conversationId: conversation.id, text: "What is this?", attachments });
    const run = companionResults.send.parse(sent.reply?.ok && sent.reply.value);
    await expect.poll(async () => ((await fetch(`http://127.0.0.1:${app.hostPort}/v1/runs/${run.id}`, { headers: { Authorization: `Bearer ${readToken(app.hostDir)}` } })
      .then((response) => response.json())) as { status: string }).status).toBe("finished");

    const audit = await readFile(join(app.dataDir, "audit.jsonl"), "utf8");
    expect(audit).toContain('"files":2');
    expect(audit).toContain('"bytes":28');
    expect(audit).not.toContain("private-notes.txt");
    expect(audit).not.toContain("private-photo.png");
    expect(audit).not.toContain("SECRET FILE BODY");
  });

  it("still refuses a request body the phone cannot send", async () => {
    const app = await setup();
    const { device } = await paired(app);
    const created = await device.request({ op: "createConversation", title: "Phone chat" });
    const conversation = companionResults.createConversation.parse(created.reply?.ok && created.reply.value);
    const big = await fetch(`${app.base}/v1/call`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(device.body({
        op: "send", conversationId: conversation.id, text: "",
        attachments: [{ kind: "text", name: "big.txt", mediaType: "text/plain", text: "x".repeat(200 * 1024) }],
      })),
    });
    expect(big.status).toBe(413);
  });
});

describe("counterparts", () => {
  const desktop: Presence = { kind: "desktop", name: "Desktop", can: ["text", "owner"] };
  const value = <K extends keyof typeof companionResults>(op: K, { reply }: { reply?: CompanionResponse }) =>
    companionResults[op].parse(reply?.ok && reply.value) as z.infer<(typeof companionResults)[K]>;

  async function withAtlas(script: Parameters<typeof scriptedProvider>[0] = [], ownTools = false) {
    const app = await setup(script, {}, ownTools);
    const host = hostClient(app.hostPort, readToken(app.hostDir));
    const atlas = await host.request("/v1/counterparts", counterpartProfileSchema, {
      id: crypto.randomUUID(), templateId: "senior-developer", templateVersion: 1, name: "Atlas", color: "sky",
      model: { kind: "configured", modelId: "private-model" },
    });
    return { app, host, atlas, device: (await paired(app)).device };
  }

  it("shows on the phone what a counterpart completed on the desktop", async () => {
    const { app, host, atlas, device } = await withAtlas([call({ name: "remember", input: { fact: "Prefers small diffs" } }), say("Saved.")]);
    const chat = await host.request("/v1/conversations", conversationSchema, { title: "Review", counterpartId: atlas.id });
    const run = await host.send(desktop, { type: "owner.message", conversationId: chat.id, text: "Remember this" });

    const stream = device.stream(chat.id);
    await stream.until((frame) => frame.event.data.type === "run.updated" && frame.event.data.run.status === "finished");
    const waiting = value("counterparts", await device.request({ op: "counterparts" }));
    expect(waiting.counterparts.find(({ id }) => id === atlas.id)).toEqual({
      id: atlas.id, name: "Atlas", role: atlas.role, templateId: "senior-developer", color: "sky", avatar: mascotFor(atlas),
    });
    expect(value("conversations", await device.request({ op: "conversations", counterpartId: atlas.id }))).toMatchObject([{ id: chat.id }]);
    // A phone app from before counterparts asks without one, and still gets the default Dual's chats only.
    expect(value("conversations", await device.request({ op: "conversations" }))).toEqual([]);

    const { approvals } = value("conversation", await device.request({ op: "conversation", conversationId: chat.id }));
    expect(approvals).toEqual([]);
    expect(await host.request(`/v1/runs/${run.id}`, runSchema)).toMatchObject({ outcome: "done" });
    expect(await readFile(join(app.dataDir, "audit.jsonl"), "utf8")).toContain(atlas.id);
  });

  it("says how an app stands and where to sign in, for listed apps only and never whose account it is", async () => {
    vi.stubEnv("COMPOSIO_API_KEY", "composio-secret-key");
    let link = "https://connect.composio.dev/link/one";
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname !== "backend.composio.dev") return real(input, init);
      if (url.pathname.endsWith("/link")) return Response.json({ redirect_url: link });
      if (url.pathname.endsWith("/auth_configs")) return Response.json({ items: [{ id: "ac_1", status: "ENABLED", toolkit: { slug: "gmail" } }] });
      return url.pathname.endsWith("/connected_accounts") ? Response.json({ items: [
        { id: "ca_mail", status: "ACTIVE", alias: "Work", toolkit: { slug: "gmail" }, state: { val: { displayName: "owner@example.com" } } },
        { id: "ca_old", status: "EXPIRED", toolkit: { slug: "outlook" } },
      ] }) : new Response("{}", { status: 404 });
    });
    const { app, atlas, device } = await withAtlas([], true);
    const ask = async (slug: string, counterpartId: string) => (await device.request({ op: "appConnection", app: slug, counterpartId })).reply;
    expect(await ask("gmail", DEFAULT_COUNTERPART_ID)).toMatchObject({ ok: true, value: { state: "connected", usable: true } });
    const other = await ask("gmail", atlas.id);
    expect(other).toMatchObject({ ok: true, value: { state: "connected", usable: false } });
    expect(JSON.stringify(other)).not.toMatch(/ca_mail|Work|owner@/);
    expect(await ask("outlook", DEFAULT_COUNTERPART_ID)).toMatchObject({ ok: true, value: { state: "expired", usable: false } });
    expect(await ask("slack", DEFAULT_COUNTERPART_ID)).toMatchObject({ ok: true, value: { state: "none", usable: false } });
    for (const slug of ["made_up", "../settings"]) expect((await device.request({ op: "connectApp", app: slug })).status).toBe(400);
    expect((await device.request({ op: "connectApp", app: "gmail" })).reply).toMatchObject({ ok: true, value: { url: link } });
    link = "http://plain.example/";
    expect((await device.request({ op: "connectApp", app: "gmail" })).reply).toMatchObject({ ok: false });
    expect(await readFile(join(app.dataDir, "audit.jsonl"), "utf8")).not.toContain("connect.composio.dev");
  });

  it("starts a chat for a counterpart, but not for an archived one", async () => {
    const { host, atlas, device } = await withAtlas();
    expect(value("createConversation", await device.request({ op: "createConversation", title: "From my phone", counterpartId: atlas.id })))
      .toMatchObject({ title: "From my phone", counterpartId: atlas.id });
    await host.request(`/v1/counterparts/${atlas.id}`, counterpartProfileSchema, { revision: atlas.revision, status: "archived" }, "PUT");
    expect(value("counterparts", await device.request({ op: "counterparts" })).counterparts.map(({ id }) => id)).toEqual([DEFAULT_COUNTERPART_ID]);
    expect((await device.request({ op: "createConversation", counterpartId: atlas.id })).reply).toMatchObject({ ok: false, status: 409 });
  });

  it("sets up a fresh computer from the phone, once, and never with access", async () => {
    const app = await setup();
    const { device } = await paired(app);
    const list = async () => value("counterparts", await device.request({ op: "counterparts" }));
    expect(await list()).toMatchObject({ dual: null, fresh: true });
    const { professions, jobs } = value("setupChoices", await device.request({ op: "setupChoices" }));
    const { areas: suggested, id: profession, title, standards } = professions[0]!;
    expect(suggested.flatMap((area) => area.jobs).filter((name) => !jobs.some(({ id }) => id === name))).toEqual([]);
    const areas = suggested.map(({ name }) => ({ id: crypto.randomUUID(), name }));
    const input = {
      op: "setUpDual",
      dual: { profession, title, standards, never: "", voice: { tone: 50, detail: 50, initiative: 50 }, areas },
      bots: suggested.map(({ jobs: [templateId] }, index) => ({ id: crypto.randomUUID(), templateId: templateId!, areaId: areas[index]!.id })),
    };

    // The phone has no way to say what a bot may reach.
    const [first, ...others] = input.bots;
    for (const extra of [{ workspace: { root: "/", access: "write" } }, { web: true }, { apps: [] }]) {
      expect((await device.request({ ...input, bots: [{ ...first!, ...extra }, ...others] })).status).toBe(400);
    }
    expect((await list()).dual).toBeNull();

    // A lost answer is asked for again and makes nothing twice.
    for (let attempt = 0; attempt < 2; attempt++) expect((await device.request(input)).reply).toMatchObject({ ok: true, value: {} });
    const after = await list();
    expect(after).toMatchObject({ fresh: false, dual: { title, areas } });
    expect(after.counterparts).toHaveLength(1 + input.bots.length);
    expect(after.counterparts.find(({ id }) => id === first!.id)?.areaId).toBe(first!.areaId);
    const profiles = await hostClient(app.hostPort, readToken(app.hostDir)).request("/v1/counterparts", counterpartProfilesSchema);
    for (const bot of profiles.filter(({ id }) => id !== DEFAULT_COUNTERPART_ID)) {
      expect([bot.workspace ?? null, bot.web ?? false, bot.apps ?? [], bot.servers ?? []]).toEqual([null, false, [], []]);
    }
    // Once there is a Dual, a phone cannot replace it.
    expect((await device.request({ ...input, dual: { ...input.dual, title: "Someone else" } })).reply).toMatchObject({ ok: false, status: 409 });
  });

  it("shows a bot, changes it and archives it, without its private details or any say in what it may use", async () => {
    const { app, host, atlas, device } = await withAtlas();
    const show = async () => value("bot", await device.request({ op: "bot", counterpartId: atlas.id }));
    const bot = await show();
    expect(bot).toMatchObject({ name: "Atlas", uses: { files: "none", web: false, browser: false, apps: [], servers: [] }, usage: { messages: 0 } });
    expect(JSON.stringify(bot)).not.toContain("private-model");
    expect(value("bot", await device.request({ op: "bot", counterpartId: DEFAULT_COUNTERPART_ID })).uses).toBeNull();
    const helper = await host.request("/v1/counterparts", counterpartProfileSchema, {
      id: crypto.randomUUID(), templateId: "custom", templateVersion: 1, name: "Helper", web: true, computer: "browser",
      apps: [{ account: "ca_private", app: "gmail", label: "me@private.test", access: "read" }], servers: [{ name: "Context7", id: "0123456789abcdef0123456789abcdef" }],
    });
    expect(value("bot", await device.request({ op: "bot", counterpartId: helper.id })).uses)
      .toEqual({ files: "none", web: true, browser: true, apps: [{ app: "gmail", access: "read" }], servers: ["Context7"] });

    const edit = { op: "changeBot", counterpartId: atlas.id, revision: bot.revision };
    for (const grant of [{ web: true }, { workspace: null }, { apps: [] }, { servers: [] }, { computer: "auto" }, { dailyTokens: null }, { model: { kind: "inherit" } }, { playbook: "" }, { avatar: { kind: "upload", data: "data:image/jpeg;base64,/9j/4AAQ" } }]) {
      expect((await device.request({ ...edit, ...grant })).status).toBe(400);
    }
    expect((await device.request({ ...edit, name: "Nova", style: "SECRET STYLE", paused: true })).reply).toMatchObject({ ok: true, value: {} });
    expect(await show()).toMatchObject({ name: "Nova", style: "SECRET STYLE", paused: true, role: atlas.role });
    expect((await device.request({ ...edit, name: "Old" })).reply).toMatchObject({ ok: false, status: 409 });
    expect((await device.request({ ...edit, revision: bot.revision + 1, status: "archived" })).reply).toMatchObject({ ok: true });
    expect(value("archivedBots", await device.request({ op: "archivedBots" }))).toMatchObject([{ id: atlas.id, name: "Nova" }]);

    const made = { op: "createBot", counterpartId: crypto.randomUUID(), templateId: "custom", name: "Receipts", role: "Receipts", responsibilities: ["Sort receipts"] };
    expect((await device.request({ ...made, web: true })).status).toBe(400);
    for (let tries = 0; tries < 2; tries++) expect((await device.request(made)).reply).toMatchObject({ ok: true });
    expect((await device.request({ ...made, counterpartId: crypto.randomUUID(), templateId: "no-such-job" })).reply).toMatchObject({ ok: false, status: 404 });
    const saved = (await host.request("/v1/counterparts", counterpartProfilesSchema)).filter(({ name }) => name === "Receipts");
    expect(saved).toMatchObject([{ responsibilities: ["Sort receipts"], status: "active" }]);
    expect([saved[0]!.workspace, saved[0]!.web, saved[0]!.apps, saved[0]!.servers]).toEqual([undefined, undefined, undefined, undefined]);
    expect(await readFile(join(app.dataDir, "audit.jsonl"), "utf8")).not.toContain("SECRET STYLE");
  });

  it("shows what a bot remembers and did, and forgets or pins a fact but never shares it", async () => {
    const { app, host, atlas, device } = await withAtlas([call({ name: "remember", input: { fact: "SECRET FACT" } }), say("Saved.")]);
    const chat = await host.request("/v1/conversations", conversationSchema, { title: "Review", counterpartId: atlas.id });
    await host.send(desktop, { type: "owner.message", conversationId: chat.id, text: "Remember this" });
    const about = { counterpartId: atlas.id };
    const facts = async () => value("memory", await device.request({ op: "memory", ...about }));
    await expect.poll(async () => (await facts()).map(({ text }) => text), { timeout: 10_000 }).toEqual(["SECRET FACT"]);
    const [fact] = await facts();
    expect(Object.keys(fact!).sort()).toEqual(["id", "owner", "pinned", "recipients", "source", "text"]);
    const change = { op: "changeMemory", ...about, factId: fact!.id };
    expect((await device.request({ ...change, action: "share", recipient: DEFAULT_COUNTERPART_ID })).status).toBe(400);
    expect((await device.request({ ...change, action: "pin" })).reply).toMatchObject({ ok: true, value: {} });
    expect(await facts()).toMatchObject([{ pinned: true }]);
    const actions = value("actions", await device.request({ op: "actions", ...about }));
    expect(actions).toMatchObject([{ tool: "remember", title: "Review", conversationId: chat.id, result: "allowed" }]);
    expect(value("actions", await device.request({ op: "actions", ...about, before: actions[0]!.seq }))).toEqual([]);
    expect((await device.request({ ...change, action: "forget" })).reply).toMatchObject({ ok: true });
    expect(await facts()).toEqual([]);
    expect(await readFile(join(app.dataDir, "audit.jsonl"), "utf8")).not.toContain("SECRET FACT");
  });

  it("reads and saves the owner's notes, and picks a chat's model without seeing where it runs", async () => {
    const { app, host, atlas, device } = await withAtlas();
    expect(value("ownerNotes", await device.request({ op: "ownerNotes" }))).toEqual({ text: "", shared: false });
    expect((await device.request({ op: "saveOwnerNotes", text: "SECRET NOTES" })).reply).toMatchObject({ ok: true, value: {} });
    expect(value("ownerNotes", await device.request({ op: "ownerNotes" }))).toEqual({ text: "SECRET NOTES", shared: true });

    const models = createServer((_request, response) => response.setHeader("Content-Type", "application/json").end(JSON.stringify({ data: [{ id: "small" }, { id: "large" }] })));
    await new Promise<void>((resolve) => { models.listen(0, "127.0.0.1", resolve); });
    cleanup.push(() => new Promise((resolve) => { models.close(resolve); models.closeAllConnections(); }));
    const baseUrl = `http://127.0.0.1:${(models.address() as AddressInfo).port}/v1`;
    const settings = await host.request("/v1/settings", settingsSchema);
    await host.request("/v1/settings", settingsSchema, { ...settings, provider: "openai-compatible", baseUrl, model: "small" }, "PUT");
    const chat = await host.request("/v1/conversations", conversationSchema, { title: "Review", counterpartId: atlas.id });
    const about = { conversationId: chat.id };
    const model = async () => value("chatModel", await device.request({ op: "chatModel", ...about }));
    const choose = async (choice: unknown) => (await device.request({ op: "setChatModel", ...about, choice })).reply;
    const custom = { id: "custom", name: "Custom server" };
    const before = await model();
    expect(before).toMatchObject({ own: null, usual: { modelId: "private-model" } });
    const services = value("modelServices", await device.request({ op: "modelServices" }));
    expect(services[0]).toEqual(custom);
    expect(value("serviceModels", await device.request({ op: "serviceModels", service: "custom" }))).toEqual(expect.arrayContaining([{ id: "small" }, { id: "large" }]));
    // A phone names a service; it can neither send an address nor use a service the owner did not set up.
    expect((await device.request({ op: "setChatModel", ...about, choice: { service: "custom", modelId: "large", baseUrl: "http://evil.example/v1" } })).status).toBe(400);
    expect(await choose({ service: "groq", modelId: "large" })).toMatchObject({ ok: false, status: 404 });
    expect(await choose({ service: "custom", modelId: "large" })).toMatchObject({ ok: true, value: {} });
    expect(await host.request(`/v1/conversations/${chat.id}`, conversationSchema)).toMatchObject({ model: { provider: "openai-compatible", modelId: "large", baseUrl } });
    expect(await model()).toEqual({ ...before, own: { service: custom, modelId: "large" } });
    const listed = value("conversations", await device.request({ op: "conversations", counterpartId: atlas.id }));
    expect(listed.map(({ id }) => id)).toContain(chat.id);
    expect(JSON.stringify(listed)).not.toContain("127.0.0.1");
    expect(await choose(null)).toMatchObject({ ok: true });
    expect(await model()).toMatchObject({ own: null });
    expect(JSON.stringify([services, await model()])).not.toContain("127.0.0.1");
    await host.request("/v1/settings", settingsSchema, { ...settings, provider: "openai-compatible", baseUrl: "http://127.0.0.1:9/v1", model: "small" }, "PUT");
    const { reply } = await device.request({ op: "serviceModels", service: "custom" });
    expect(reply).toMatchObject({ ok: false, error: expect.stringMatching(/^Could not list the AI models\./) });
    expect(JSON.stringify(reply)).not.toContain("127.0.0.1");
    expect(await readFile(join(app.dataDir, "audit.jsonl"), "utf8")).not.toContain("SECRET NOTES");
  });

  it("sets what a bot does by itself, without its words in the log", async () => {
    const { app, device, atlas } = await withAtlas([]);
    const about = { op: "setProactive", counterpartId: atlas.id };
    expect((await device.request({ ...about, level: "tell", matters: "SECRET CUSTOMER" })).reply).toMatchObject({ ok: true, value: {} });
    expect(value("proactive", await device.request({ op: "proactive" })).bots).toContainEqual(expect.objectContaining({ counterpartId: atlas.id, level: "tell", matters: "SECRET CUSTOMER", ready: false }));
    expect((await device.request({ ...about, level: "act" })).status).toBe(400);
    expect((await device.request({ op: "answerAlert", alertId: atlas.id, action: "seen" })).reply).toMatchObject({ ok: false, status: 404 });
    expect((await device.request({ op: "declineProactive" })).reply).toMatchObject({ ok: true });
    const audit = await readFile(join(app.dataDir, "audit.jsonl"), "utf8");
    expect(audit).toContain('"level":"tell","changed":["level","matters"]');
    expect(audit).not.toContain("SECRET CUSTOMER");
  });

  it("makes, changes, runs and deletes an automation, which can only draft", async () => {
    const { app, host, device } = await withAtlas([say("Your briefing.")]);
    const chat = value("createConversation", await device.request({ op: "createConversation", title: "Plans" }));
    const made = { op: "createAutomation", conversationId: chat.id, prompt: "SECRET PROMPT", cron: "0 8 * * *", timeZone: "UTC" };
    for (const extra of [{ saves: true }, { actions: true }, { draftOnly: false }]) expect((await device.request({ ...made, ...extra })).status).toBe(400);
    expect((await device.request(made)).reply).toMatchObject({ ok: true, value: {} });

    const list = async () => value("automations", await device.request({ op: "automations" })).items;
    const [item] = await list();
    expect(item).toMatchObject({ routine: { kind: "cron", draftOnly: true, prompt: "SECRET PROMPT" }, conversation: { id: chat.id, title: "Plans" }, last: null });
    const automationId = item!.routine.id;
    expect((await device.request({ op: "changeAutomation", automationId, name: "Morning", cron: "30 9 * * 1-5", enabled: false })).reply).toMatchObject({ ok: true });
    expect((await list())[0]!.routine).toMatchObject({ name: "Morning", cron: "30 9 * * 1-5", enabled: false, draftOnly: true });
    expect((await device.request({ op: "changeAutomation", automationId, saves: true })).status).toBe(400);
    expect((await device.request({ op: "changeAutomation", automationId, cron: "never" })).reply).toMatchObject({ ok: false, status: 400 });

    expect((await device.request({ op: "runAutomation", automationId })).reply).toMatchObject({ ok: true });
    await expect.poll(async () => (await list())[0]!.last, { timeout: 10_000 }).toBe("done");
    const inbox = value("inbox", await device.request({ op: "inbox" }));
    expect(inbox).toEqual(await host.request("/v1/inbox", inboxSchema));
    expect(inbox).toMatchObject({ active: [], recent: [{ conversationId: chat.id, title: "Plans", outcome: "done" }] });
    expect((await device.request({ op: "deleteAutomation", automationId })).reply).toMatchObject({ ok: true });
    expect(await list()).toEqual([]);

    const audit = await readFile(join(app.dataDir, "audit.jsonl"), "utf8");
    expect(audit).toContain(`"ok":true,"automationId":"${automationId}","enabled":false,"changed":["name","cron","enabled"]`);
    expect(audit).toContain(`"ok":false,"automationId":"${automationId}","changed":["cron"]`);
    expect(audit).not.toContain("SECRET PROMPT");
  });

  it("never sends the phone the account an app automation uses", () => {
    const item = { id: crypto.randomUUID(), conversationId: crypto.randomUUID(), counterpartId: DEFAULT_COUNTERPART_ID, app: "gmail", account: "ca_private", prompt: "Draft", enabled: true, title: "Mail", last: null };
    expect(companionResults.automations.parse({ items: [], apps: [item] }).apps[0]).not.toHaveProperty("account");
  });

  it("keeps the list when a newer desktop uses a colour this app does not know", () => {
    const item = { id: DEFAULT_COUNTERPART_ID, name: "Dual", role: "Assistant", templateId: "personal", color: "teal" };
    expect(companionResults.counterparts.parse({ counterparts: [item], activity: [] }).counterparts[0]).toMatchObject({ name: "Dual", color: undefined });
  });
});

describe("network", () => {
  it("allows only local network, tailnet and loopback addresses", () => {
    for (const address of ["192.168.1.5", "10.0.0.2", "172.20.1.1", "100.101.102.103", "127.0.0.1", "::1", "::ffff:192.168.1.5", "fd12:3456::1"]) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
    for (const address of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2001:4860::8888", "::ffff:8.8.8.8", "not an address"]) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });
});
