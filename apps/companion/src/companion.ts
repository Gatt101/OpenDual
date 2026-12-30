// The companion: the only OpenDual process that faces the network. A paired phone reaches it over the local
// network or a tailnet. It decrypts each request, allows only the operations in companionRequestSchema, and
// forwards them to the host over loopback. The host itself keeps its loopback-only listener and is never changed
// for remote access.
import { appendFileSync } from "node:fs";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { prepareDataDirectory } from "@opendual/host/private-data";
import { HostError, type HostClient } from "@opendual/host-client";
import {
  activitySchema, approvalsSchema, appRoutinesSchema, auditSchema, computerOf, conversationSchema, counterpartProfileSchema, counterpartProfilesSchema,
  counterpartTemplatesSchema, DEFAULT_COUNTERPART_ID, dualStateSchema, inboxSchema, messagesSchema, modelServicesSchema, modelsSchema, ownerProfileSchema, presetOf, professionsSchema, routineOverviewSchema,
  routineSchema, runsSchema, savedFactsSchema, serviceOf, serviceUsageSchema, settingsSchema, teamPartsSchema, streamEventSchema, usageSchema, type ConfiguredModel, type CounterpartProfile, type ModelService, type Usage,
  proactiveOverviewSchema,
} from "@opendual/protocol";
import { appConnectionSchema, signInPageSchema } from "@opendual/protocol/connect";
import { type Presence } from "@opendual/protocol/presence";
import { companionCounterpartsSchema, companionRequestSchema, companionResults, phoneAutomationsSchema, phoneBotSchema, setupChoicesSchema, streamOpenSchema, type CompanionRequest, type PhoneModel } from "@opendual/protocol/companion";
import {
  envelopeSchema, FreshnessGuard, newId, open, pairingLink, seal, type Envelope,
} from "@opendual/secure-channel";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { DeviceRegistry, type DeviceInfo, type KnownDevice } from "./devices.ts";
import { advertisedUrls, DEFAULT_COMPANION_PORT, isPrivateAddress, qrMatrix, type QrMatrix } from "./network.ts";

export type { DeviceInfo } from "./devices.ts";
export type { QrMatrix } from "./network.ts";

export interface CompanionOptions {
  /** The companion's own private directory: paired devices and the audit log. */
  dataDir: string;
  /** A verified client of the local host. Called per request, so a restarted host is picked up. */
  host: () => Promise<HostClient>;
  port?: number;
  bind?: string;
  /** The addresses put in pairing codes; by default this machine's local network and tailnet addresses. */
  urls?: (port: number) => string[];
  pairingTtlMs?: number;
  now?: () => number;
}

export interface PairingOffer {
  deviceId: string;
  link: string;
  urls: string[];
  expiresAt: number;
  qr: QrMatrix;
}

export interface Companion {
  port: number;
  urls: string[];
  pair(): PairingOffer;
  devices(): DeviceInfo[];
  revoke(id: string): boolean;
  /** Cancels a pairing code that has not been used. Never removes a paired device. */
  cancelPairing(id: string): boolean;
  close(): Promise<void>;
}

const UNAUTHORIZED = { error: "Unauthorized." };

/** The largest request worth reading: a 16,000-character message plus phone attachments, sealed, with room to spare. */
const MAX_REQUEST_BYTES = 256 * 1024;
const MAX_IN_FLIGHT = 8;

/** Read every few seconds while the app is open. Logging each would bury what the phone actually did. */
const POLLED: ReadonlySet<CompanionRequest["op"]> = new Set(["counterparts", "inbox", "automations", "team", "appConnection"]);

/** What the log says a request was about: ids, switches and the names of what it changed. Never anything the owner wrote. */
function about(request: CompanionRequest): Record<string, unknown> {
  const logged = ["counterpartId", "conversationId", "runId", "automationId", "approvalId", "alertId", "level", "decision", "factId", "action", "modelId", "enabled", "paused", "status", "app"];
  const fields = Object.entries(request);
  return {
    ...Object.fromEntries(fields.filter(([name]) => logged.includes(name))),
    ...(request.op === "setChatModel" && request.choice),
    ...((request.op === "changeBot" || request.op === "changeAutomation" || request.op === "setProactive") && {
      changed: fields.map(([name]) => name).filter((name) => !["op", "t", "id", "revision", "counterpartId", "automationId"].includes(name)),
    }),
  };
}

/**
 * Per address: a token bucket and a cap on requests in flight. There is deliberately no lockout after failures: a
 * 256-bit key gains nothing from one, and anything sharing the phone's address could use it to lock the phone out.
 */
class Limits {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  private readonly inFlight = new Map<string, number>();
  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  allow(address: string): boolean {
    const now = this.now();
    if (!this.buckets.has(address) && this.buckets.size >= 1_000) {
      // Forget idle addresses; never reset the busy ones, or a flood of new addresses would lift every limit.
      for (const [key, bucket] of this.buckets) if (now - bucket.at > 60_000) this.buckets.delete(key);
      if (this.buckets.size >= 1_000) return false;
    }
    const bucket = this.buckets.get(address) ?? { tokens: 40, at: now };
    bucket.tokens = Math.min(40, bucket.tokens + ((now - bucket.at) / 1000) * 10);
    bucket.at = now;
    this.buckets.set(address, bucket);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  /** Claims one of the address's request slots. Call leave() when the request ends. */
  enter(address: string): boolean {
    const count = this.inFlight.get(address) ?? 0;
    if (count >= MAX_IN_FLIGHT) return false;
    this.inFlight.set(address, count + 1);
    return true;
  }

  leave(address: string): void {
    const count = (this.inFlight.get(address) ?? 1) - 1;
    if (count > 0) this.inFlight.set(address, count);
    else this.inFlight.delete(address);
  }
}

/** A bot as its page on the phone shows it. */
function phoneBot(profile: CounterpartProfile, usage: Usage) {
  const { workspace, web = false, apps = [], servers = [] } = profile;
  return phoneBotSchema.parse({
    ...profile, usage,
    uses: profile.id === DEFAULT_COUNTERPART_ID ? null : {
      files: workspace?.access ?? "none", web, browser: computerOf(profile) !== "off", apps, servers: servers.map(({ name }) => name),
    },
  });
}

/** The model a chat was given, and the one it uses without that. */
async function chatModelOf(client: HostClient, conversationId: string): Promise<{ own: PhoneModel | null; usual: PhoneModel }> {
  const [chat, settings] = await Promise.all([client.request(`/v1/conversations/${conversationId}`, conversationSchema), client.request("/v1/settings", settingsSchema)]);
  const bot = await client.request(`/v1/counterparts/${chat.counterpartId ?? DEFAULT_COUNTERPART_ID}`, counterpartProfileSchema);
  const shown = (model: ConfiguredModel | undefined): PhoneModel => {
    const { id, name } = presetOf(serviceOf(model, settings));
    return { service: { id, name }, modelId: model?.modelId ?? settings.model };
  };
  return { own: chat.model ? shown(chat.model) : null, usual: shown(bot.model.kind === "configured" ? bot.model : undefined) };
}

/** Where a service the phone names by id runs. Only the ones set up at the computer have one. */
async function serviceNamed(client: HostClient, id: string): Promise<ModelService> {
  const service = (await client.request("/v1/services", modelServicesSchema)).find((item) => item.id === id);
  if (!service) throw new HostError(404, "This AI service is not set up on your computer. Choose another one.");
  return service;
}

export async function startCompanion(options: CompanionOptions): Promise<Companion> {
  const now = options.now ?? Date.now;
  prepareDataDirectory(options.dataDir);
  const registry = new DeviceRegistry(options.dataDir, now);
  const limits = new Limits(now);
  const guards = new Map<string, FreshnessGuard>();
  const streams = new Map<string, Set<WebSocket>>();
  const auditPath = join(options.dataDir, "audit.jsonl");

  const startedAt = now();
  const fresh = (deviceId: string, message: { t: number; id: string }) => {
    // The replay memory starts empty, so anything sealed before this start could be a captured message replayed.
    if (message.t < startedAt) return false;
    const guard = guards.get(deviceId) ?? new FreshnessGuard(60_000, now);
    guards.set(deviceId, guard);
    return guard.accept(message);
  };
  /** What each device did, without message text. */
  const audit = (entry: Record<string, unknown>) => {
    try {
      appendFileSync(auditPath, `${JSON.stringify({ at: now(), ...entry })}\n`, { mode: 0o600 });
    } catch {
      // ponytail: a full disk loses audit lines rather than blocking the owner's phone.
    }
  };

  /** Opens an envelope from a known device. Anything that fails here gets the same answer, so nothing leaks. */
  function authenticate(raw: unknown, purpose: "request" | "stream-open"): { device: KnownDevice; envelope: Envelope; payload: unknown } | undefined {
    const envelope = envelopeSchema.safeParse(raw);
    if (!envelope.success) return undefined;
    const device = registry.get(envelope.data.d);
    if (!device) return undefined;
    try {
      return { device, envelope: envelope.data, payload: open(device.key, envelope.data, purpose) };
    } catch {
      return undefined;
    }
  }

  /** A paired phone is an owner presence: it shows replies and answers approvals. */
  const phonePresence = (device: KnownDevice): Presence => ({ kind: "phone", name: device.paired ? device.name : "Phone", can: ["text", "owner"] });

  async function perform(request: Exclude<CompanionRequest, { op: "pair" }>, presence: Presence): Promise<unknown> {
    const client = await options.host();
    switch (request.op) {
      case "counterparts": {
        const [profiles, activity, state] = await Promise.all([
          client.request("/v1/counterparts", counterpartProfilesSchema), client.request("/v1/activity", activitySchema),
          client.request("/v1/dual", dualStateSchema),
        ]);
        // The schema keeps only the fields a phone shows; a profile also holds folders, models and grants.
        return companionCounterpartsSchema.parse({ counterparts: profiles.filter(({ status }) => status === "active"), activity, ...state });
      }
      case "setupChoices": {
        const [professions, templates] = await Promise.all([
          client.request("/v1/professions", professionsSchema), client.request("/v1/counterpart-templates", counterpartTemplatesSchema),
        ]);
        return setupChoicesSchema.parse({ professions, jobs: templates.filter(({ playbook }) => playbook) });
      }
      case "setUpDual":
        await client.request("/v1/dual/setup", dualStateSchema, { dual: request.dual, bots: request.bots });
        return {};
      case "conversations":
        return client.request(`/v1/conversations${request.counterpartId ? `?counterpartId=${request.counterpartId}` : ""}`, companionResults.conversations);
      case "createConversation":
        return client.request("/v1/conversations", companionResults.createConversation, {
          ...(request.title && { title: request.title }), ...(request.counterpartId && { counterpartId: request.counterpartId }),
        });
      case "conversation": {
        const base = `/v1/conversations/${request.conversationId}`;
        const [messages, runs, approvals] = await Promise.all([
          client.request(`${base}/messages`, messagesSchema),
          client.request(`${base}/runs`, runsSchema),
          client.request(`${base}/approvals`, approvalsSchema),
        ]);
        return { messages, runs, approvals };
      }
      case "send": return client.send(presence, {
        type: "owner.message", conversationId: request.conversationId, text: request.text, attachments: request.attachments,
      });
      case "stop": return client.send(presence, { type: "run.stop", runId: request.runId });
      case "decide": return client.send(presence, { type: "approval.answer", approvalId: request.approvalId, decision: request.decision });
      case "bot": {
        const path = `/v1/counterparts/${request.counterpartId}`;
        const [profile, usage] = await Promise.all([client.request(path, counterpartProfileSchema), client.request(`${path}/usage`, usageSchema)]);
        return phoneBot(profile, usage);
      }
      case "archivedBots":
        return companionResults.archivedBots.parse((await client.request("/v1/counterparts", counterpartProfilesSchema)).filter(({ status }) => status === "archived"));
      case "changeBot": {
        const { op: _op, t: _t, id: _id, counterpartId, ...changes } = request;
        await client.request(`/v1/counterparts/${counterpartId}`, counterpartProfileSchema, changes, "PUT");
        return {};
      }
      case "createBot": {
        const { op: _op, t: _t, id: _id, counterpartId, ...bot } = request;
        const template = (await client.request("/v1/counterpart-templates", counterpartTemplatesSchema)).find(({ id }) => id === bot.templateId);
        if (!template) throw new HostError(404, "OpenDual on the computer does not have this job.");
        await client.request("/v1/counterparts", counterpartProfileSchema, { id: counterpartId, templateVersion: template.version, ...bot });
        return {};
      }
      case "memory": return companionResults.memory.parse(await client.request(`/v1/counterparts/${request.counterpartId}/memory`, savedFactsSchema));
      case "changeMemory":
        await client.request(`/v1/counterparts/${request.counterpartId}/memory`, savedFactsSchema, { action: request.action, factId: request.factId }, "PUT");
        return {};
      case "actions":
        return client.request(`/v1/counterparts/${request.counterpartId}/audit${request.before === undefined ? "" : `?before=${request.before}`}`, auditSchema);
      case "ownerNotes": {
        const [{ text }, { ownerNotesShared }] = await Promise.all([client.request("/v1/owner-profile", ownerProfileSchema), client.request("/v1/settings", settingsSchema)]);
        return { text, shared: !!ownerNotesShared };
      }
      case "saveOwnerNotes":
        await client.request("/v1/owner-profile", ownerProfileSchema, { text: request.text }, "PUT");
        return {};
      case "chatModel": return chatModelOf(client, request.conversationId);
      case "modelServices": return companionResults.modelServices.parse(await client.request("/v1/services", modelServicesSchema));
      case "serviceModels": {
        const { provider, baseUrl } = await serviceNamed(client, request.service);
        // The service's own words can name its address, which stays on the computer.
        return (await client.request("/v1/models", modelsSchema, { provider, ...(baseUrl && { baseUrl }) }).catch((error: unknown) => {
          throw error instanceof HostError ? new HostError(error.status, "Could not list the AI models. Check the AI model in Settings on your computer.") : error;
        })).models;
      }
      case "setChatModel": {
        const { choice } = request;
        const service = choice && await serviceNamed(client, choice.service);
        await client.request(`/v1/conversations/${request.conversationId}`, conversationSchema, {
          model: service && { kind: "configured", provider: service.provider, modelId: choice!.modelId, ...(service.baseUrl && { baseUrl: service.baseUrl }) },
        }, "PUT");
        return {};
      }
      case "usage": {
        const chat = request.conversationId && await chatModelOf(client, request.conversationId);
        const only = chat && (chat.own ?? chat.usual).service.id;
        const usage = companionResults.usage.parse(await client.request(`/v1/services/usage${only ? `?service=${encodeURIComponent(only)}` : ""}`, serviceUsageSchema));
        return only ? usage.filter(({ id }) => id === only) : usage;
      }
      case "team": return client.request(`/v1/runs/${request.runId}/team`, teamPartsSchema);
      case "inbox": return client.request("/v1/inbox", inboxSchema);
      case "answerAlert":
        await client.request(`/v1/alerts/${request.alertId}`, z.null(), { action: request.action }, "PUT");
        return {};
      case "proactive": return client.request("/v1/proactive", proactiveOverviewSchema);
      case "setProactive": {
        const { op: _op, t: _t, id: _id, counterpartId, ...change } = request;
        await client.request(`/v1/proactive/${counterpartId}`, proactiveOverviewSchema, change, "PUT");
        return {};
      }
      case "declineProactive":
        await client.request("/v1/proactive", proactiveOverviewSchema, undefined, "DELETE");
        return {};
      case "appConnection": return client.request(`/v1/app-connections/${request.app}?counterpartId=${request.counterpartId}`, appConnectionSchema);
      case "connectApp": return client.request(`/v1/app-connections/${request.app}`, signInPageSchema, {});
      case "automations": {
        const [items, apps] = await Promise.all([client.request("/v1/routines", routineOverviewSchema), client.request("/v1/app-routines", appRoutinesSchema)]);
        return phoneAutomationsSchema.parse({ items, apps });
      }
      case "createAutomation": {
        const { conversationId, name, prompt, cron, timeZone } = request;
        await client.request(`/v1/conversations/${conversationId}/routines`, routineSchema, { ...(name && { name }), prompt, cron, timeZone, draftOnly: true });
        return {};
      }
      case "changeAutomation": {
        const { op: _op, t: _t, id: _id, automationId, ...changes } = request;
        await client.request(`/v1/routines/${automationId}`, routineSchema, changes, "PUT");
        return {};
      }
      case "runAutomation":
        await client.request(`/v1/routines/${request.automationId}/run`, routineSchema, {}, "POST");
        return {};
      case "deleteAutomation":
        await client.request(`/v1/routines/${request.automationId}`, routineSchema, undefined, "DELETE");
        return {};
      case "switchAppAutomation":
        await client.request(`/v1/app-routines/${request.automationId}`, appRoutinesSchema, { enabled: request.enabled }, "PUT");
        return {};
    }
  }

  async function call(request: IncomingMessage, response: ServerResponse, address: string): Promise<void> {
    const plain = (status: number, body: object) => {
      response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      response.end(JSON.stringify(body));
    };
    if (!limits.allow(address)) return plain(429, { error: "Too many requests." });
    if (request.method !== "POST" || request.url !== "/v1/call") return plain(404, { error: "Not found." });
    if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return plain(415, { error: "Expected a JSON request." });
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (bytes > MAX_REQUEST_BYTES) return plain(413, { error: "This message is too large. Attach smaller files." });
      chunks.push(chunk);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      raw = undefined;
    }
    const opened = authenticate(raw, "request");
    if (!opened) return plain(401, UNAUTHORIZED);
    const { device, envelope, payload } = opened;
    const parsed = companionRequestSchema.safeParse(payload);
    const requestId = parsed.success ? parsed.data.id : undefined;
    if (!requestId) {
      // It decrypted, so it came from the device, but it names no operation the companion allows.
      const paths = parsed.success ? [] : parsed.error.issues.slice(0, 4).map((issue) => issue.path.join(".").slice(0, 64)).filter(Boolean);
      audit({ device: device.id, op: "rejected", reason: "unsupported", ...(paths.length && { paths }) });
      return plain(400, { error: "Unsupported request." });
    }
    // From here every answer is sealed for this device and names the request it answers.
    const reply = (body: { ok: true; value: unknown } | { ok: false; status: number; error: string }) =>
      plain(200, seal(device.key, envelope.d, "response", { t: now(), id: newId(), re: requestId, ...body }));
    const message = parsed.data!;
    // A stale or repeated request may be someone else's replay of a request that already worked. Its answer is
    // left unsealed, so it can never be passed off to the phone as the sealed answer to the original.
    if (!fresh(device.id, message)) return plain(409, { error: "Stale or repeated request." });

    if (!device.paired) {
      if (message.op !== "pair" || !registry.complete(device.id, message.name)) {
        return reply({ ok: false, status: 403, error: "Finish pairing first." });
      }
      audit({ device: device.id, op: "pair", name: message.name });
      return reply({ ok: true, value: { name: message.name } });
    }
    if (message.op === "pair") return reply({ ok: false, status: 409, error: "This device is already paired." });

    registry.touch(device.id);
    try {
      const value = await perform(message, phonePresence(device));
      if (!POLLED.has(message.op)) audit({
        device: device.id, op: message.op, ok: true, ...about(message),
        ...(message.op === "send" ? {
          chars: message.text.length,
          // How much was attached, never what: no file name and no contents reach the audit log.
          files: message.attachments.length,
          bytes: message.attachments.reduce((total, attachment) => total + (attachment.kind === "text" ? attachment.text.length : attachment.data.length), 0),
        } : {}),
      });
      return reply({ ok: true, value });
    } catch (error) {
      audit({ device: device.id, op: message.op, ok: false, ...about(message) });
      if (error instanceof HostError) {
        // A refused body is the phone's own limit or the host's: say which, in words the owner can act on.
        const reason = error.status === 413 ? "This message is too large. Attach smaller files." : error.message;
        return reply({ ok: false, status: error.status, error: reason });
      }
      return reply({ ok: false, status: 502, error: "The OpenDual host is not reachable." });
    }
  }

  const server = createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, (request, response) => {
    const address = request.socket.remoteAddress ?? "";
    if (!limits.enter(address)) {
      response.writeHead(429, { "Content-Type": "application/json; charset=utf-8", Connection: "close" });
      response.end(JSON.stringify({ error: "Too many requests." }));
      return;
    }
    response.once("close", () => limits.leave(address));
    void call(request, response, address).catch(() => {
      if (response.headersSent) response.destroy();
      else {
        response.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ error: "The companion could not complete the request." }));
      }
    });
  });
  server.maxConnections = 64;
  // Checked on every connection, before a single byte is read.
  server.on("connection", (socket) => {
    if (!isPrivateAddress(socket.remoteAddress ?? "")) socket.destroy();
  });

  const wsServer = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024, perMessageDeflate: false });
  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    const address = request.socket.remoteAddress ?? "";
    if (request.url !== "/v1/stream" || !limits.allow(address)) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    wsServer.handleUpgrade(request, socket, head, (phone) => attach(phone));
  });

  /** The phone's first message opens the stream; the companion then forwards host events, sealed and counted. */
  function attach(phone: WebSocket): void {
    phone.on("error", () => phone.terminate());
    const timer = setTimeout(() => phone.close(1008, "Open the stream first"), 10_000);
    let opened = false;
    phone.on("message", (raw) => {
      if (opened) return phone.close(1008, "Send commands over HTTP");
      opened = true;
      clearTimeout(timer);
      void (async () => {
        let parsedRaw: unknown;
        try {
          parsedRaw = JSON.parse(String(raw));
        } catch {
          parsedRaw = undefined;
        }
        const auth = authenticate(parsedRaw, "stream-open");
        const request = auth && streamOpenSchema.safeParse(auth.payload);
        // 4401 tells the phone it is not paired, so it stops retrying (1008 below means try again, e.g. clock skew).
        if (!auth || !request?.success || !auth.device.paired) return phone.close(4401, "Unauthorized");
        const { device, envelope } = auth;
        if (!fresh(device.id, request.data)) return phone.close(1008, "Stale or repeated request");
        registry.touch(device.id);
        audit({ device: device.id, op: "stream", conversationId: request.data.conversationId });

        // Registered before waiting on the host, so removing the device during the wait still finds this socket.
        const sockets = streams.get(device.id) ?? new Set<WebSocket>();
        sockets.add(phone);
        streams.set(device.id, sockets);
        phone.once("close", () => sockets.delete(phone));
        let upstream: WebSocket;
        try {
          upstream = await (await options.host()).stream({
            conversationId: request.data.conversationId, after: request.data.after, presence: phonePresence(device),
          });
        } catch {
          return phone.close(1011, "Stream unavailable");
        }
        // First, before anything can end it: ws reports an error when a socket closes while still connecting.
        upstream.on("error", () => upstream.terminate());
        // The device may have been removed, or the phone may have left, while the host connected.
        if (!registry.get(device.id)?.paired || phone.readyState !== WebSocket.OPEN) {
          upstream.terminate();
          if (phone.readyState === WebSocket.OPEN) phone.close(4401, "Device removed");
          return;
        }
        let counter = 0;
        upstream.on("message", (data) => {
          const event = (() => {
            try {
              return streamEventSchema.parse(JSON.parse(String(data)));
            } catch {
              return undefined;
            }
          })();
          if (!event) {
            upstream.terminate();
            return;
          }
          if (phone.readyState !== WebSocket.OPEN) return;
          // A phone app from before this event would refuse it and lose the stream. The saved reply still replaces the draft.
          if (event.data.type === "harness.event" && event.data.event.type === "reply.checked") return;
          const frame = seal(device.key, envelope.d, "frame", { t: now(), id: newId(), re: request.data.id, s: counter++, event });
          const text = JSON.stringify(frame);
          if (phone.bufferedAmount + text.length > 4 * 1024 * 1024) return phone.terminate();
          phone.send(text);
        });
        upstream.on("close", () => {
          if (phone.readyState === WebSocket.OPEN) phone.close(1011, "Stream ended");
        });
        phone.once("close", () => upstream.close());
      })().catch(() => phone.terminate());
    });
    phone.once("close", () => clearTimeout(timer));
  }

  const listening = once(server, "listening");
  server.listen(options.port ?? DEFAULT_COMPANION_PORT, options.bind ?? "0.0.0.0");
  try {
    await listening;
  } catch (error) {
    server.close();
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener.");
  const port = address.port;
  const urls = (options.urls ?? advertisedUrls)(port);
  const ttl = options.pairingTtlMs ?? 5 * 60_000;

  let closing: Promise<void> | undefined;
  return {
    port,
    urls,
    pair() {
      if (!urls.length) throw new Error("This computer has no local network or tailnet address a phone can reach.");
      const offer = registry.offer(ttl);
      const link = pairingLink({ urls, deviceId: offer.id, key: offer.key });
      audit({ device: offer.id, op: "offer" });
      return { deviceId: offer.id, link, urls, expiresAt: offer.expiresAt, qr: qrMatrix(link) };
    },
    devices: () => registry.list(),
    revoke(id) {
      const removed = registry.revoke(id);
      guards.delete(id);
      for (const socket of streams.get(id) ?? []) socket.close(4401, "Device removed");
      streams.delete(id);
      if (removed) audit({ device: id, op: "revoke" });
      return removed;
    },
    cancelPairing(id) {
      const cancelled = registry.cancel(id);
      if (cancelled) audit({ device: id, op: "cancel" });
      return cancelled;
    },
    close: () => closing ??= (async () => {
      const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const client of wsServer.clients) client.terminate();
      server.closeAllConnections();
      wsServer.close();
      await stopped;
    })(),
  };
}
