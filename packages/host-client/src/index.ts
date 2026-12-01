import { randomBytes, timingSafeEqual } from "node:crypto";
import { Agent, request, type IncomingMessage } from "node:http";
import { hostIdentityProof, LOOPBACK } from "@opendual/host/config";
import { errorSchema, hostIdentitySchema } from "@opendual/protocol";
import { WebSocket } from "ws";
import type { ZodType } from "zod";

export class HostError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function jsonRequest(url: URL, agent: Agent, { token, body: value, method = "GET", maxBytes = 4 * 1024 * 1024 }: {
  token?: string;
  body?: object;
  method?: "GET" | "POST" | "PUT";
  maxBytes?: number;
}) {
  const body = value === undefined ? undefined : JSON.stringify(value);
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const outbound = request(url, {
      agent,
      method,
      headers: {
        ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }),
      },
      signal: AbortSignal.timeout(10_000),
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

async function authenticateHost(base: URL, port: number, token: string): Promise<Agent> {
  const agent = new Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 });
  try {
    const nonce = randomBytes(32).toString("base64url");
    const identity = new URL("/v1/identity", base);
    identity.searchParams.set("nonce", nonce);
    const { status, value, socket } = await jsonRequest(identity, agent, { maxBytes: 512 });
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

export function hostClient(port: number, token: string, verifyError = "Could not verify the local OpenDual host.") {
  const base = new URL(`http://${LOOPBACK}:${port}`);
  const connect = () => authenticateHost(base, port, token).catch((cause: unknown) => { throw new Error(verifyError, { cause }); });
  return {
    async request<T>(path: string, schema: ZodType<T>, body?: object, method: "GET" | "POST" | "PUT" = body === undefined ? "GET" : "POST"): Promise<T> {
      const agent = await connect();
      try {
        const { status, value } = await jsonRequest(new URL(path, base), agent, { token, body, method });
        if (status < 200 || status >= 300) {
          const error = errorSchema.safeParse(value);
          throw new HostError(status, error.success ? error.data.error : "OpenDual host request failed.");
        }
        return schema.parse(value);
      } finally {
        agent.destroy();
      }
    },
    async stream({ conversationId, runId, after }: { conversationId: string; runId?: string; after?: number }): Promise<WebSocket> {
      const agent = await connect();
      const streamUrl = new URL("/v1/stream", base);
      streamUrl.protocol = "ws:";
      streamUrl.searchParams.set("conversationId", conversationId);
      if (runId !== undefined) streamUrl.searchParams.set("runId", runId);
      if (after !== undefined) streamUrl.searchParams.set("after", String(after));
      try {
        const socket = new WebSocket(streamUrl, {
          agent, headers: { Authorization: `Bearer ${token}` },
          handshakeTimeout: 10_000, followRedirects: false, maxPayload: 4 * 1024 * 1024,
        });
        socket.once("close", () => agent.destroy());
        return socket;
      } catch (error) {
        agent.destroy();
        throw error;
      }
    },
  };
}

export type HostClient = ReturnType<typeof hostClient>;
