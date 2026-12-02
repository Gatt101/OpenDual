// The phone's client against a real host and companion, using Node's own fetch and WebSocket (as React Native has).
import { webcrypto } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCompanion } from "@opendual/companion";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import { defineTool } from "@opendual/core/tools";
import { startHost } from "@opendual/host";
import { readToken } from "@opendual/host/config";
import { hostClient } from "@opendual/host-client";
import type { StreamEvent } from "@opendual/protocol";
import { envelopeSchema, open, parsePairingLink, seal, type Pairing } from "@opendual/secure-channel";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { CompanionError, companionClient, UNPAIRED_CLOSE } from "../src/index.ts";

const random = (bytes: number) => webcrypto.getRandomValues(new Uint8Array(bytes));
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function world(script: Parameters<typeof scriptedProvider>[0] = []) {
  const hostDir = await mkdtemp(join(tmpdir(), "opendual-client-host-"));
  const companionDir = await mkdtemp(join(tmpdir(), "opendual-client-companion-"));
  cleanup.push(() => rm(hostDir, { recursive: true, force: true }), () => rm(companionDir, { recursive: true, force: true }));
  const save = vi.fn(() => "Saved.");
  const host = await startHost({
    dataDir: hostDir, port: 0, provider: scriptedProvider(script),
    tools: [defineTool({ name: "save", description: "Save a test value.", actionClass: "write", input: z.object({ text: z.string() }), run: save })],
  });
  cleanup.push(() => host.close());
  const hostPort = Number(new URL(host.url).port);
  const companion = await startCompanion({
    dataDir: companionDir, port: 0, bind: "127.0.0.1", urls: (port) => [`http://127.0.0.1:${port}`],
    host: async () => hostClient(hostPort, readToken(hostDir)),
  });
  cleanup.push(() => companion.close());
  return { companion, save };
}

async function pairedClient(app: Awaited<ReturnType<typeof world>>, change: (pairing: Pairing) => Pairing = (p) => p) {
  const pairing = change(parsePairingLink(app.companion.pair().link));
  const client = companionClient({ pairing, random });
  await expect(client.call({ op: "pair", name: "Test phone" })).resolves.toEqual({ name: "Test phone" });
  return { client, pairing };
}

function collect(client: ReturnType<typeof companionClient>, conversationId: string) {
  const events: StreamEvent[] = [];
  const closed: Array<{ code: number; reason: string }> = [];
  const close = client.stream(conversationId, 0, { onEvent: (event) => events.push(event), onClose: (code, reason) => closed.push({ code, reason }) });
  cleanup.push(async () => close());
  const until = async <T>(find: () => T | undefined): Promise<T> => {
    for (let waited = 0; waited < 4000; waited += 25) {
      const found = find();
      if (found !== undefined) return found;
      if (closed.length) throw new Error(`Stream closed: ${closed[0]!.code}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("Timed out.");
  };
  return { events, closed, until };
}

it("pairs, sends, streams, approves and sees the run finish", async () => {
  const app = await world([call({ name: "save", input: { text: "test value" } }), say("Saved the value.")]);
  const { client } = await pairedClient(app);
  const conversation = await client.call({ op: "createConversation", title: "Phone chat" });
  const live = collect(client, conversation.id);

  const run = await client.call({ op: "send", conversationId: conversation.id, text: "Save a value." });
  const approval = await live.until(() => live.events.flatMap((event) =>
    event.data.type === "approval.updated" && event.data.approval.status === "pending" ? [event.data.approval] : [])[0]);
  expect(app.save).not.toHaveBeenCalled();
  await expect(client.call({ op: "decide", approvalId: approval.id, decision: "approve" })).resolves.toMatchObject({ status: "approved" });
  const finished = await live.until(() => live.events.find((event) =>
    event.runId === run.id && event.data.type === "run.updated" && event.data.run.status === "finished"));
  expect(finished.data).toMatchObject({ run: { outcome: "done" } });
  expect(app.save).toHaveBeenCalledTimes(1);
  const state = await client.call({ op: "conversation", conversationId: conversation.id });
  expect(state.messages.map((message) => message.text)).toEqual(["Save a value.", "Saved the value."]);
});

it("falls back to the next address when one cannot be reached", async () => {
  const app = await world();
  const { client } = await pairedClient(app, (pairing) => ({ ...pairing, urls: ["http://127.0.0.1:9", ...pairing.urls] }));
  await expect(client.call({ op: "conversations" })).resolves.toEqual([]);
});

it("reports a removed phone, and closes its stream", async () => {
  const app = await world();
  const { client, pairing } = await pairedClient(app);
  const conversation = await client.call({ op: "createConversation" });
  const live = collect(client, conversation.id);
  await new Promise((resolve) => setTimeout(resolve, 200));
  app.companion.revoke(pairing.deviceId);
  await live.until(() => live.closed[0]);
  expect(live.closed[0]!.code).toBe(4401);
  const error = await client.call({ op: "conversations" }).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(CompanionError);
  expect(error).toMatchObject({ status: 401, outcomeUnknown: false });
});

it("marks a timed-out request as possibly done, so the app re-reads instead of resending", async () => {
  const hanging: typeof fetch = (_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
  });
  const pairing = parsePairingLink((await world()).companion.pair().link);
  const client = companionClient({ pairing, random, fetch: hanging, timeoutMs: 30 });
  const error = await client.call({ op: "send", conversationId: crypto.randomUUID(), text: "Hello" }).catch((cause: unknown) => cause);
  expect(error).toMatchObject({ status: 0, outcomeUnknown: true });
});

it("tells a removed phone it is unpaired when it opens a stream, so it stops retrying", async () => {
  const app = await world();
  const { client, pairing } = await pairedClient(app);
  const conversation = await client.call({ op: "createConversation" });
  app.companion.revoke(pairing.deviceId);
  const live = collect(client, conversation.id);
  await live.until(() => live.closed[0]).catch(() => undefined);
  expect(live.closed[0]?.code).toBe(UNPAIRED_CLOSE);
});

it("answers a repeated pair with a sealed 409, which only the key holder can receive", async () => {
  const app = await world();
  const { client } = await pairedClient(app);
  const error = await client.call({ op: "pair", name: "Again" }).catch((cause: unknown) => cause);
  expect(error).toMatchObject({ status: 409, outcomeUnknown: false });
});

it("treats a successful answer it cannot read as a request that may have run", async () => {
  const pairing = parsePairingLink((await world()).companion.pair().link);
  const odd: typeof fetch = async (_url, init) => {
    const request = open(pairing.key, envelopeSchema.parse(JSON.parse(String(init?.body))), "request") as { id: string };
    const reply = seal(pairing.key, pairing.deviceId, "response", { t: Date.now(), id: request.id.slice(0, 21) + "x", re: request.id, ok: true, value: "not a run" }, random);
    return new Response(JSON.stringify(reply), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const client = companionClient({ pairing, random, fetch: odd });
  const error = await client.call({ op: "send", conversationId: crypto.randomUUID(), text: "Hello" }).catch((cause: unknown) => cause);
  expect(error).toMatchObject({ status: 502, outcomeUnknown: true });
});

it("times out a reply whose body stalls", async () => {
  const pairing = parsePairingLink((await world()).companion.pair().link);
  const stalling: typeof fetch = async (_url, init) => ({
    status: 200,
    json: () => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
  }) as Response;
  const client = companionClient({ pairing, random, fetch: stalling, timeoutMs: 30 });
  const error = await client.call({ op: "conversations" }).catch((cause: unknown) => cause);
  expect(error).toMatchObject({ status: 0, outcomeUnknown: true });
});

it("moves the stream to the next address when one cannot be reached", async () => {
  const app = await world();
  const { client, pairing } = await pairedClient(app, (p) => ({ ...p, urls: ["http://127.0.0.1:9", ...p.urls] }));
  const conversation = await client.call({ op: "createConversation" });
  const phone = companionClient({ pairing, random }); // a fresh client starts at the dead address
  const closes: number[] = [];
  let opened = false;
  const waitFor = async (done: () => boolean) => {
    for (let waited = 0; !done(); waited += 25) {
      if (waited > 4000) throw new Error("Timed out.");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  phone.stream(conversation.id, 0, { onEvent: () => {}, onClose: (code) => closes.push(code) });
  await waitFor(() => closes.length > 0);
  const close = phone.stream(conversation.id, 0, { onEvent: () => {}, onOpen: () => { opened = true; }, onClose: (code) => closes.push(code) });
  cleanup.push(async () => close());
  await waitFor(() => opened);
  expect(closes).toHaveLength(1);
});
