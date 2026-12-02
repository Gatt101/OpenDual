import { mkdtemp, readFile, rm } from "node:fs/promises";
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
import { envelopeSchema, newId, newKey, open, parsePairingLink, seal, type Pairing } from "@opendual/secure-channel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { z } from "zod";
import { startCompanion, type Companion } from "../src/companion.ts";
import { isPrivateAddress } from "../src/network.ts";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function directory(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function setup(script: Parameters<typeof scriptedProvider>[0] = [], hold: { until?: Promise<void> } = {}) {
  let offset = 0;
  const clock = () => Date.now() + offset;
  const save = vi.fn(() => "Saved.");
  const hostDir = await directory("opendual-companion-host-");
  const host: OpenDualHost = await startHost({
    dataDir: hostDir, port: 0, provider: scriptedProvider(script),
    tools: [defineTool({ name: "save", description: "Save a test value.", actionClass: "write", input: z.object({ text: z.string() }), run: save })],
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
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ c: "x".repeat(200 * 1024) }),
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

describe("send and approve", () => {
  it("runs a conversation, approves the tool and sees the run finish, all through the companion", async () => {
    const app = await setup([call({ name: "save", input: { text: "test value" } }), say("Saved the value.")]);
    const { device } = await paired(app);
    const created = await device.request({ op: "createConversation", title: "Phone chat" });
    const conversation = companionResults.createConversation.parse(created.reply?.ok && created.reply.value);
    const stream = device.stream(conversation.id);

    const sent = await device.request({ op: "send", conversationId: conversation.id, text: "Save a value." });
    const run = companionResults.send.parse(sent.reply?.ok && sent.reply.value);
    const pending = await stream.until((frame) => frame.event.data.type === "approval.updated" && frame.event.data.approval.status === "pending");
    if (pending.event.data.type !== "approval.updated") throw new Error("Expected an approval.");
    expect(app.save).not.toHaveBeenCalled();

    const decided = await device.request({ op: "decide", approvalId: pending.event.data.approval.id, decision: "approve" });
    expect(decided.reply).toMatchObject({ ok: true, value: { status: "approved" } });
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
    expect(audit).toContain('"op":"decide"');
    expect(audit).not.toContain("Save a value.");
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
