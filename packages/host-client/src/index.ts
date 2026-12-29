import { randomBytes, timingSafeEqual } from "node:crypto";
import { Agent, request, type IncomingMessage } from "node:http";
import { createInterface } from "node:readline";
import { hostIdentityProof, LOOPBACK } from "@opendual/host/config";
import { errorSchema, hostIdentitySchema, MASCOT_HEADER, streamEventSchema, type StreamEvent } from "@opendual/protocol";
import { presenceResults, type HandledEvent, type Presence, type PresenceEvent, type PresenceEventInput } from "@opendual/protocol/presence";
import { WebSocket } from "ws";
import type { z, ZodType } from "zod";

export class HostError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function jsonRequest(url: URL, agent: Agent, { token, body: value, method = "GET", maxBytes = 4 * 1024 * 1024, timeoutMs = 10_000, headers = {} }: {
  token?: string;
  headers?: Record<string, string>;
  /** Sent as JSON, or bytes as they are. */
  body?: object;
  method?: "GET" | "POST" | "PUT" | "DELETE";
  maxBytes?: number;
  timeoutMs?: number;
}) {
  const body = value === undefined || Buffer.isBuffer(value) ? value : JSON.stringify(value);
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const outbound = request(url, {
      agent,
      method,
      headers: {
        [MASCOT_HEADER]: "1",
        ...headers,
        ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { "Content-Type": Buffer.isBuffer(body) ? "application/octet-stream" : "application/json", "Content-Length": Buffer.byteLength(body) }),
      },
      signal: AbortSignal.timeout(timeoutMs),
    }, resolve);
    outbound.once("error", reject);
    outbound.end(body);
  });
  const socket = response.socket;
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error("OpenDual host response is too large.");
    chunks.push(chunk);
  }
  const result: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return { status: response.statusCode ?? 0, value: result, socket };
}

async function authenticateHost(base: URL, port: number, token: string, headers: Record<string, string>): Promise<Agent> {
  const agent = new Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 });
  try {
    const nonce = randomBytes(32).toString("base64url");
    const identity = new URL("/v1/identity", base);
    identity.searchParams.set("nonce", nonce);
    const { status, value, socket } = await jsonRequest(identity, agent, { maxBytes: 512, headers });
    const parsed = hostIdentitySchema.safeParse(value);
    const expected = Buffer.from(hostIdentityProof(token, port, nonce));
    if (status !== 200 || !parsed.success || !timingSafeEqual(expected, Buffer.from(parsed.data.proof))) {
      throw new Error("Invalid OpenDual host proof.");
    }
    // This agent now owns only the authenticated socket. It must never reconnect with credentials.
    agent.createConnection = (_options, callback) => {
      const error = new Error("The verified OpenDual host connection closed.");
      if (!callback) throw error;
      callback(error, socket);
      return undefined;
    };
    return agent;
  } catch (cause) {
    agent.destroy();
    throw new Error("Could not verify the local OpenDual host.", { cause });
  }
}

type Result<E extends PresenceEvent> = E["type"] extends HandledEvent ? z.infer<(typeof presenceResults)[E["type"]]> : never;

/** What `send` takes: an event a presence may leave a defaulted field out of, with the type of the one that is sent. */
type Sent<E extends PresenceEventInput> = Extract<PresenceEvent, { type: E["type"] }>;

function presenceParams(url: URL, presence: Presence): void {
  url.searchParams.set("presence", presence.kind);
  url.searchParams.set("name", presence.name);
  url.searchParams.set("can", presence.can.join(","));
}

/** `hostPort` is the port the host itself listens on, when `port` is a local end of a tunnel to it. */
export function hostClient(port: number, token: string, verifyError = "Could not verify the local OpenDual host.", hostPort = port) {
  const base = new URL(`http://${LOOPBACK}:${port}`);
  // The host answers only to its own port in the Host header, so through a tunnel the client says that one.
  const headers: Record<string, string> = hostPort === port ? {} : { Host: `${LOOPBACK}:${hostPort}` };
  const connect = () => authenticateHost(base, hostPort, token, headers).catch((cause: unknown) => { throw new Error(verifyError, { cause }); });
  const client = {
    async request<T>(path: string, schema: ZodType<T>, body?: object, method: "GET" | "POST" | "PUT" | "DELETE" = body === undefined ? "GET" : "POST", timeoutMs?: number): Promise<T> {
      const agent = await connect();
      try {
        const { status, value } = await jsonRequest(new URL(path, base), agent, { token, body, method, headers, timeoutMs });
        if (status < 200 || status >= 300) {
          const error = errorSchema.safeParse(value);
          throw new HostError(status, error.success ? error.data.error : "OpenDual host request failed.", error.data?.code);
        }
        return schema.parse(value);
      } finally {
        agent.destroy();
      }
    },
    /** Opens a file of the project folder to read. Its Content-Length says how large it is. */
    async file(path: string): Promise<IncomingMessage> {
      const agent = await connect();
      try {
        const url = new URL("/v1/files", base);
        url.searchParams.set("path", path);
        const response = await new Promise<IncomingMessage>((resolve, reject) => {
          const outbound = request(url, { agent, headers: { ...headers, Authorization: `Bearer ${token}` } }, (incoming) => {
            outbound.setTimeout(0);
            resolve(incoming);
          });
          outbound.once("error", reject);
          outbound.setTimeout(10_000, () => outbound.destroy(new Error("The file did not open in time.")));
          outbound.end();
        });
        if (response.statusCode !== 200) {
          const chunks: Buffer[] = [];
          for await (const chunk of response as AsyncIterable<Buffer>) chunks.push(chunk);
          const error = errorSchema.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          throw new HostError(response.statusCode ?? 0, error.data?.error ?? "The file could not be opened.");
        }
        response.once("close", () => agent.destroy());
        response.on("error", () => {}); // a reader that is not there yet; the one that comes sees it too
        return response;
      } catch (error) {
        agent.destroy();
        throw error;
      }
    },
    /** Sends one presence event to the host and returns what the host answered. */
    async send<E extends PresenceEventInput>(presence: Presence, event: E): Promise<Result<Sent<E>>> {
      const schema = (presenceResults as Record<string, ZodType>)[event.type];
      if (!schema) throw new Error(`The host does not handle ${event.type} yet.`);
      return client.request("/v1/presence/events", schema, { presence, event }) as Promise<Result<Sent<E>>>;
    },
    async stream({ conversationId, runId, after, presence }: { conversationId: string; runId?: string; after?: number; presence: Presence }): Promise<WebSocket> {
      const agent = await connect();
      const streamUrl = new URL("/v1/stream", base);
      streamUrl.protocol = "ws:";
      streamUrl.searchParams.set("conversationId", conversationId);
      presenceParams(streamUrl, presence);
      if (runId !== undefined) streamUrl.searchParams.set("runId", runId);
      if (after !== undefined) streamUrl.searchParams.set("after", String(after));
      try {
        const socket = new WebSocket(streamUrl, {
          agent, headers: { ...headers, Authorization: `Bearer ${token}` },
          handshakeTimeout: 10_000, followRedirects: false, maxPayload: 4 * 1024 * 1024,
        });
        socket.once("close", () => agent.destroy());
        return socket;
      } catch (error) {
        agent.destroy();
        throw error;
      }
    },
    async events({ conversationId, after = 0, presence }: { conversationId: string; after?: number; presence: Presence },
      signal: AbortSignal): Promise<AsyncIterable<StreamEvent>> {
      signal.throwIfAborted();
      const agent = await connect();
      try {
        const url = new URL("/v1/events", base);
        url.searchParams.set("conversationId", conversationId);
        presenceParams(url, presence);
        const response = await new Promise<IncomingMessage>((resolve, reject) => {
          const outbound = request(url, { agent, signal, headers: {
            ...headers, Authorization: `Bearer ${token}`, Accept: "text/event-stream", "Last-Event-ID": String(after),
          } }, (incoming) => {
            outbound.setTimeout(0);
            resolve(incoming);
          });
          outbound.once("error", reject);
          outbound.setTimeout(10_000, () => outbound.destroy(new Error("The event stream did not open in time.")));
          outbound.end();
        });
        if (response.statusCode !== 200 || response.headers["content-type"]?.split(";")[0] !== "text/event-stream") {
          throw new HostError(response.statusCode ?? 0, "The host could not open the event stream.");
        }
        // Guard a disconnect between the headers and the consumer attaching its reader.
        response.on("error", () => {});
        return readEvents(response, agent);
      } catch (error) {
        agent.destroy();
        throw error;
      }
    },
  };
  return client;
}

async function* readEvents(response: IncomingMessage, agent: Agent): AsyncGenerator<StreamEvent> {
  const lines = createInterface({ input: response, crlfDelay: Infinity });
  try {
    let parts: string[] = [];
    for await (const line of lines) {
      if (line.startsWith("data:")) parts.push(line.slice(5).replace(/^ /, ""));
      if (line === "" && parts.length) {
        const event = streamEventSchema.parse(JSON.parse(parts.join("\n")));
        parts = [];
        yield event;
      }
    }
  } finally {
    lines.close();
    agent.destroy();
  }
}

export type HostClient = ReturnType<typeof hostClient>;
