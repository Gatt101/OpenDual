// A small MCP client: stdio and streamable HTTP transports, the handshake, tools/list and tools/call.
// ponytail: only the client side of tools. Resources, prompts, sampling and server-sent GET streams are not used.
import { spawn } from "node:child_process";
import type { ActionClass } from "@opendual/core/types";
import { defineTool, ToolFailed, type Tool } from "@opendual/core/tools";
import { z } from "zod";
import { childEnv, killTree } from "./shell.ts";

export const PROTOCOL_VERSION = "2025-11-25";
const SUPPORTED_VERSIONS = new Set([PROTOCOL_VERSION, "2025-06-18", "2025-03-26"]);
const MAX_MESSAGE_CHARS = 4 * 1024 * 1024;
const MAX_TOOL_PAGES = 20;
const MAX_DESCRIPTION_CHARS = 4000;
const MAX_SCHEMA_CHARS = 16 * 1024;
const MAX_TOOLS_PER_SERVER = 100;

type Id = number | string;
interface RpcMessage {
  jsonrpc?: string;
  id?: Id | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
}

/** Moves JSON-RPC messages. Everything it receives, now or later, goes to `receive`. */
export interface McpTransport {
  receive: (message: RpcMessage) => void;
  /** Set when the transport can no longer carry messages. */
  onClose: (error: Error) => void;
  send(message: RpcMessage, signal?: AbortSignal): Promise<void>;
  /** The negotiated version, for transports that state it on every request. */
  protocolVersion?: string;
  close(): Promise<void>;
}

export interface StdioServer {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

/** Runs the server as a child process and talks over its stdin and stdout, one JSON message per line. */
export function stdioTransport(server: StdioServer): McpTransport {
  // No shell: arguments reach the server as written. On Windows, run .cmd launchers as `cmd /c npx ...`.
  const child = spawn(server.command, server.args ?? [], {
    cwd: server.cwd, env: childEnv(server.env), windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
    detached: process.platform !== "win32",
  });
  let closed = false;
  let ended = false;
  const transport: McpTransport = {
    receive: () => {},
    onClose: () => {},
    async send(message) {
      if (closed || !child.stdin.writable) throw new Error("The MCP server is not running.");
      const line = `${JSON.stringify(message)}\n`;
      await new Promise<void>((resolve, reject) => child.stdin.write(line, (error) => (error ? reject(error) : resolve())));
    },
    async close() {
      if (closed) return;
      closed = true;
      child.stdin.end();
      // Asked nicely first (stdin closed), then killed. The wait is bounded: a server's own child can hold the pipes
      // open after the server exits, and the host must still shut down.
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => child.once("exit", resolve));
        const kill = setTimeout(() => killTree(child), 2000);
        const giveUp = new Promise((resolve) => setTimeout(resolve, 4000).unref());
        await Promise.race([exited, giveUp]);
        clearTimeout(kill);
      }
      child.stdout.destroy();
    },
  };
  const end = (error: Error) => {
    if (ended) return;
    ended = true;
    if (!closed) killTree(child);
    closed = true;
    child.stdout.destroy();
    transport.onClose(error);
  };
  child.on("error", (error) => end(new Error(`Could not start the MCP server: ${error.message}`)));
  child.on("close", (code) => end(new Error(`The MCP server exited (${code ?? "killed"}).`)));
  child.stdin.on("error", () => {});
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    for (let newline = buffer.indexOf("\n"); newline >= 0; newline = buffer.indexOf("\n")) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) parseInto(line, transport.receive);
    }
    if (buffer.length > MAX_MESSAGE_CHARS) {
      buffer = "";
      end(new Error("The MCP server sent an oversized message."));
    }
  });
  return transport;
}

function parseInto(text: string, receive: (message: RpcMessage) => void): void {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return; // Servers sometimes log to stdout; a line that is not JSON is not a message.
  }
  for (const item of Array.isArray(value) ? value : [value]) {
    if (item && typeof item === "object") receive(item as RpcMessage);
  }
}

export interface HttpServer {
  url: string;
  headers?: Record<string, string>;
}

export class SessionExpired extends Error {
  constructor() {
    super("The MCP session expired.");
    this.name = "SessionExpired";
  }
}

/** Streamable HTTP: every message is a POST; the answer comes back as JSON or as a short event stream. */
export function httpTransport(server: HttpServer): McpTransport {
  let session: string | undefined;
  const open = new Set<AbortController>();
  const transport: McpTransport = {
    receive: () => {},
    onClose: () => {},
    async send(message, signal) {
      const controller = new AbortController();
      open.add(controller);
      try {
        const response = await fetch(server.url, {
          method: "POST",
          signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
          redirect: "error",
          headers: {
            ...server.headers,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            ...(session ? { "Mcp-Session-Id": session } : {}),
            ...(transport.protocolVersion ? { "MCP-Protocol-Version": transport.protocolVersion } : {}),
          },
          body: JSON.stringify(message),
        });
        if (response.status === 404 && session) {
          // The server forgot the session. The client starts a new one and retries.
          session = undefined;
          await response.body?.cancel();
          throw new SessionExpired();
        }
        session = response.headers.get("mcp-session-id") ?? session;
        if (!response.ok) {
          await response.body?.cancel();
          throw new (response.status < 500 && response.status !== 408 ? ToolFailed : Error)(`The MCP server answered HTTP ${response.status}.`);
        }
        const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
        if (type === "text/event-stream") await readEvents(response, transport.receive);
        else if (type === "application/json") parseInto(await readText(response), transport.receive);
        else await response.body?.cancel();
      } finally {
        open.delete(controller);
      }
    },
    async close() {
      for (const controller of open) controller.abort();
      const id = session;
      session = undefined;
      if (!id) return;
      // Ends the session on the server. Best effort: the server expires it anyway.
      try {
        const response = await fetch(server.url, {
          method: "DELETE", redirect: "error",
          headers: { ...server.headers, "Mcp-Session-Id": id }, signal: AbortSignal.timeout(2000),
        });
        await response.body?.cancel();
      } catch { /* The remote server can expire the session. */ }
    },
  };
  return transport;
}

async function readText(response: Response): Promise<string> {
  let text = "";
  const decoder = new TextDecoder();
  for await (const chunk of response.body ?? []) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length > MAX_MESSAGE_CHARS) throw new Error("The MCP server sent an oversized message.");
  }
  return text + decoder.decode();
}

async function readEvents(response: Response, receive: (message: RpcMessage) => void): Promise<void> {
  let buffer = "";
  let heldCr = false;
  const decoder = new TextDecoder();
  const flush = (block: string) => {
    const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, ""));
    if (data.length) parseInto(data.join("\n"), receive);
  };
  for await (const chunk of response.body ?? []) {
    // A "\r\n" split across chunks must stay one line break, so a trailing "\r" waits for the next chunk.
    let text: string = (heldCr ? "\r" : "") + decoder.decode(chunk, { stream: true });
    heldCr = text.endsWith("\r");
    if (heldCr) text = text.slice(0, -1);
    buffer += text.replace(/\r\n?/g, "\n");
    for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
      flush(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
    }
    if (buffer.length > MAX_MESSAGE_CHARS) throw new Error("The MCP server sent an oversized event.");
  }
  flush(buffer + (heldCr ? "\n" : "") + decoder.decode());
}

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

const toolListSchema = z.object({
  tools: z.array(z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    inputSchema: z.record(z.string(), z.unknown()),
  })),
  nextCursor: z.string().optional(),
});

const callResultSchema = z.object({
  content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })).default([]),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});

export class McpClient {
  private readonly transport: McpTransport;
  private readonly pending = new Map<Id, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private nextId = 1;
  private closedWith: Error | undefined;

  private constructor(transport: McpTransport) {
    this.transport = transport;
    transport.receive = (message) => this.receive(message);
    transport.onClose = (error) => {
      this.closedWith ??= error;
      for (const waiting of this.pending.values()) waiting.reject(error);
      this.pending.clear();
    };
  }

  /** Runs the handshake. The transport is closed if it fails. */
  static async connect(transport: McpTransport, signal: AbortSignal): Promise<McpClient> {
    const client = new McpClient(transport);
    try {
      await client.handshake(signal);
      return client;
    } catch (error) {
      await transport.close();
      throw error;
    }
  }

  private async handshake(signal: AbortSignal): Promise<void> {
    const result = z.object({ protocolVersion: z.string() }).parse(await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "opendual", version: "0.0.0" },
    }, signal));
    if (!SUPPORTED_VERSIONS.has(result.protocolVersion)) {
      throw new Error(`The MCP server speaks protocol ${result.protocolVersion}, which OpenDual does not support.`);
    }
    this.transport.protocolVersion = result.protocolVersion;
    await this.transport.send({ jsonrpc: "2.0", method: "notifications/initialized" }, signal);
  }

  /** A request, retried once on a new session if the server forgot the old one. */
  private async call(method: string, params: unknown, signal: AbortSignal): Promise<unknown> {
    try {
      return await this.request(method, params, signal);
    } catch (error) {
      if (!(error instanceof SessionExpired)) throw error;
      this.transport.protocolVersion = undefined;
      await this.handshake(signal);
      return this.request(method, params, signal);
    }
  }

  async listTools(signal: AbortSignal): Promise<McpToolInfo[]> {
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page++) {
      const result = toolListSchema.parse(await this.call("tools/list", cursor ? { cursor } : {}, signal));
      tools.push(...result.tools);
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    return tools;
  }

  /** The tool's text. Throws when the server reports the call failed, so the harness marks the result as an error. */
  async callTool(name: string, args: unknown, signal: AbortSignal): Promise<string> {
    const result = callResultSchema.parse(await this.call("tools/call", { name, arguments: args }, signal));
    const parts = result.content.map((block) => block.type === "text" ? block.text ?? "" : `[${block.type} content not shown]`);
    if (!parts.length && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent));
    const text = parts.join("\n") || "(no content)";
    if (result.isError) throw new ToolFailed(text);
    return text;
  }

  close(): Promise<void> {
    return this.transport.close();
  }

  private request(method: string, params: unknown, signal: AbortSignal): Promise<unknown> {
    if (this.closedWith) return Promise.reject(this.closedWith);
    if (signal.aborted) return Promise.reject(signal.reason);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (!this.pending.delete(id)) return;
        reject(signal.reason instanceof Error ? signal.reason : new Error("Cancelled."));
        // The protocol forbids cancelling the handshake itself.
        if (method === "initialize") return;
        void this.transport.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "Cancelled by OpenDual" } })
          .catch(() => {});
      };
      const settle = <T>(done: (value: T) => void) => (value: T) => {
        signal.removeEventListener("abort", onAbort);
        done(value);
      };
      this.pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      signal.addEventListener("abort", onAbort, { once: true });
      this.transport.send({ jsonrpc: "2.0", id, method, params }, signal).catch((error: unknown) => {
        const waiting = this.pending.get(id);
        this.pending.delete(id);
        waiting?.reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  private receive(message: RpcMessage): void {
    if (message.method !== undefined) {
      // A request from the server. OpenDual offers no client features, so only ping gets a real answer.
      if (message.id === undefined || message.id === null) return;
      const reply = message.method === "ping"
        ? { jsonrpc: "2.0", id: message.id, result: {} }
        : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } };
      void this.transport.send(reply).catch(() => {});
      return;
    }
    if (message.id === undefined || message.id === null) return;
    const waiting = this.pending.get(message.id);
    if (!waiting) return;
    this.pending.delete(message.id);
    if (message.error) waiting.reject(new Error(`MCP error: ${String(message.error.message ?? "unknown").slice(0, 500)}`));
    else waiting.resolve(message.result);
  }
}

/** Tool names the model APIs accept. */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

export interface McpServerTools {
  /** Prefixes every tool name, so two servers cannot clash. */
  server: string;
  /** For the whole server. Unclassified tools default to `external`, so the owner is asked first. */
  actionClass?: ActionClass;
  /** Per tool, by the server's own tool name. Wins over the server's class. */
  toolClasses?: Record<string, ActionClass>;
}

/**
 * A copy of the schema for local checks, without regex keywords: a server's pattern could backtrack for minutes and
 * freeze the host. The server still gets the original schema's patterns to enforce, and the model still sees them.
 */
function withoutPatterns(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutPatterns);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "pattern" && key !== "patternProperties")
    .map(([key, entry]) => [key, withoutPatterns(entry)]));
}

/** A server-supplied name, safe to put in a log line. */
const label = (name: string) => JSON.stringify(name.slice(0, 80));

/** Harness tools for a connected server, plus a note for each tool that could not be offered. */
export async function mcpTools(client: McpClient, options: McpServerTools, signal: AbortSignal): Promise<{ tools: Tool[]; problems: string[] }> {
  const tools: Tool[] = [];
  const problems: string[] = [];
  const names = new Set<string>();
  const listed = await client.listTools(signal);
  if (listed.length > MAX_TOOLS_PER_SERVER) {
    problems.push(`${options.server}: offers ${listed.length} tools; only the first ${MAX_TOOLS_PER_SERVER} are used.`);
  }
  for (const info of listed.slice(0, MAX_TOOLS_PER_SERVER)) {
    const name = `${options.server}__${info.name.replace(/[^A-Za-z0-9_-]/g, "_")}`;
    if (!TOOL_NAME.test(name) || names.has(name)) {
      problems.push(`${options.server}: skipped tool ${label(info.name)}: its name is too long or clashes with another.`);
      continue;
    }
    let input: z.ZodType;
    try {
      if (info.inputSchema.type !== "object") throw new Error("not an object schema");
      // Every request carries every schema, so a huge one would cost every turn.
      if (JSON.stringify(info.inputSchema).length > MAX_SCHEMA_CHARS) throw new Error("schema too large");
      input = z.fromJSONSchema(withoutPatterns(info.inputSchema) as Parameters<typeof z.fromJSONSchema>[0]);
    } catch {
      problems.push(`${options.server}: skipped tool ${label(info.name)}: its input schema is too large or cannot be checked.`);
      continue;
    }
    names.add(name);
    const actionClass = (options.toolClasses && Object.hasOwn(options.toolClasses, info.name) ? options.toolClasses[info.name] : undefined)
      ?? options.actionClass ?? "external";
    tools.push(defineTool({
      name,
      // The server's own words: the owner chose to trust this server, but the text is still capped.
      description: `[MCP server "${options.server}"] ${(info.description ?? "").slice(0, MAX_DESCRIPTION_CHARS)}`,
      actionClass,
      input,
      inputSchema: info.inputSchema as Tool["inputSchema"],
      run: (args, context) => client.callTool(info.name, args, context.signal),
    }));
  }
  return { tools, problems };
}
