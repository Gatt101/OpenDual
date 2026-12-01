import { randomBytes, timingSafeEqual } from "node:crypto";
import { Agent, request, type IncomingMessage } from "node:http";
import { hostIdentityProof, LOOPBACK } from "@opendual/host/config";
import { errorSchema, hostIdentitySchema, type Run } from "@opendual/protocol";
import { WebSocket } from "ws";
import type { ZodType } from "zod";

export class HostError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function jsonRequest(url: URL, agent: Agent, { token, post, maxBytes = 4 * 1024 * 1024 }: {
  token?: string;
  post?: object;
  maxBytes?: number;
}) {
  const body = post === undefined ? undefined : JSON.stringify(post);
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const outbound = request(url, {
      agent,
      method: post === undefined ? "GET" : "POST",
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
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return { status: response.statusCode ?? 0, value, socket };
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
    throw new Error("Could not verify the local OpenDual host. Start it with pnpm host.", { cause });
  }
}

export function hostClient(port: number, token: string) {
  const base = new URL(`http://${LOOPBACK}:${port}`);
  return {
    async request<T>(path: string, schema: ZodType<T>, post?: object): Promise<T> {
      const agent = await authenticateHost(base, port, token);
      try {
        const { status, value } = await jsonRequest(new URL(path, base), agent, { token, post });
        if (status < 200 || status >= 300) {
          const error = errorSchema.safeParse(value);
          throw new HostError(status, error.success ? error.data.error : "OpenDual host request failed.");
        }
        return schema.parse(value);
      } finally {
        agent.destroy();
      }
    },
    async stream(run: Run): Promise<WebSocket> {
      const agent = await authenticateHost(base, port, token);
      const streamUrl = new URL("/v1/stream", base);
      streamUrl.protocol = "ws:";
      streamUrl.search = new URLSearchParams({ conversationId: run.conversationId, runId: run.id }).toString();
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
