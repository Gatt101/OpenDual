import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runAgent } from "@opendual/core/loop";
import { DEFAULT_POLICY, type ApprovalRequest } from "@opendual/core/policy";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import { toolSpec } from "@opendual/core/tools";
import type { MessageParam } from "@opendual/core/types";
import { afterEach, describe, expect, it } from "vitest";
import { loadTools, readToolsConfig, type LoadedTools } from "../src/config.ts";
import { httpTransport, McpClient, mcpTools } from "../src/mcp.ts";

const fakeServer = fileURLToPath(new URL("./fixtures/fake-mcp-server.ts", import.meta.url));
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function dataDir(config?: object): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "opendual-mcp-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  if (config) writeFileSync(join(dir, "tools.json"), JSON.stringify(config));
  return dir;
}

async function load(config: object): Promise<LoadedTools> {
  const loaded = await loadTools(await dataDir(config));
  cleanup.push(() => loaded.close());
  return loaded;
}

const fake = (extra: object = {}) => ({ servers: { fake: { command: process.execPath, args: [fakeServer], ...extra } } });

/** Runs one scripted turn of tool calls; returns the tool results and the approvals asked. */
async function runCalls(loaded: LoadedTools, calls: Array<{ name: string; input: unknown }>, approve = true) {
  const asked: ApprovalRequest[] = [];
  const result = await runAgent({
    provider: scriptedProvider([call(...calls), say("done")]),
    system: "test", history: [{ role: "user", content: "go" }], tools: loaded.tools, policy: DEFAULT_POLICY,
    limits: { toolTimeoutMs: 1000 },
    approver: async (request) => {
      asked.push(request);
      return approve;
    },
  });
  const message = result.added.findLast((entry: MessageParam) => entry.role === "user")!;
  return { results: message.content as Array<{ content: string; is_error?: boolean }>, asked };
}

describe("MCP over stdio", () => {
  it("offers every page of the server's tools under the server's name, beside the built-in tools", async () => {
    const loaded = await load(fake());
    const names = loaded.tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining([
      "read_file", "list_files", "write_file", "web_fetch", "run_shell", "fake__echo", "fake__fail", "fake__hang", "fake__calls",
    ]));
    expect(names).not.toContain("fake__bad_schema");
    expect(loaded.problems).toEqual([expect.stringContaining("\"bad schema\": its input schema is too large or cannot be checked")]);
    const echo = loaded.tools.find((tool) => tool.name === "fake__echo")!;
    expect(toolSpec(echo).input_schema).toMatchObject({ type: "object", required: ["text"], properties: { text: { maxLength: 20 } } });
    expect(echo.description).toContain("[MCP server \"fake\"] Echo the text back");
  });

  it("treats unclassified tools as external, so they ask first", async () => {
    const loaded = await load(fake());
    const { results, asked } = await runCalls(loaded, [{ name: "fake__echo", input: { text: "hi" } }]);
    expect(asked.map((request) => [request.tool, request.actionClass])).toEqual([["fake__echo", "external"]]);
    expect(results[0]!.content).toBe("echo:hi");
  });

  it("applies the owner's class for the server and per tool", async () => {
    const loaded = await load(fake({ class: "write", tools: { echo: "read" } }));
    expect(loaded.tools.find((tool) => tool.name === "fake__fail")!.actionClass).toBe("write");
    const { results, asked } = await runCalls(loaded, [{ name: "fake__echo", input: { text: "hi" } }]);
    expect(asked).toEqual([]);
    expect(results[0]!.content).toBe("echo:hi");
  });

  it("validates input against the server's schema before calling", async () => {
    const loaded = await load(fake({ class: "read" }));
    const { results } = await runCalls(loaded, [
      { name: "fake__echo", input: { text: 5 } },
      { name: "fake__echo", input: { text: "x".repeat(21) } },
      { name: "fake__echo", input: { text: "ok", extra: true } },
      { name: "fake__calls", input: {} },
    ]);
    expect(results.slice(0, 3).every((result) => result.is_error && result.content.startsWith("Invalid input"))).toBe(true);
    expect(results[3]!.content).toBe("{\"calls\":1}");
  });

  it("reports server errors and timeouts as tool errors", async () => {
    const loaded = await load(fake({ class: "read" }));
    const { results } = await runCalls(loaded, [{ name: "fake__fail", input: {} }, { name: "fake__hang", input: {} }]);
    expect(results[0]).toMatchObject({ content: "Error: it broke", is_error: true });
    expect(results[1]).toMatchObject({ content: "Timed out after 1000 ms.", is_error: true });
  });

  it("does not run a server's regex patterns in the host, so a crafted input cannot freeze it", async () => {
    const loaded = await load(fake({ class: "read" }));
    const started = Date.now();
    const { results } = await runCalls(loaded, [{ name: "fake__slow_pattern", input: { text: `${"a".repeat(40)}!` } }]);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(results[0]!.content).toBe("the server checks its own pattern");
    expect(toolSpec(loaded.tools.find((tool) => tool.name === "fake__slow_pattern")!).input_schema)
      .toMatchObject({ properties: { text: { pattern: "^(a+)+$" } } });
  });

  it("fails the waiting call and every later one when the server exits", async () => {
    const loaded = await load(fake({ class: "read" }));
    const { results } = await runCalls(loaded, [{ name: "fake__crash", input: {} }]);
    expect(results[0]).toMatchObject({ content: "Error: The MCP server exited (3).", is_error: true });
    const again = await runCalls(loaded, [{ name: "fake__calls", input: {} }]);
    expect(again.results[0]).toMatchObject({ content: "Error: The MCP server exited (3).", is_error: true });
  });

  it("does not run a call the owner rejects", async () => {
    const loaded = await load(fake());
    const { results } = await runCalls(loaded, [{ name: "fake__echo", input: { text: "hi" } }], false);
    expect(results[0]!.content).toContain("rejected");
  });

  it("keeps the built-in tools when a server cannot start", async () => {
    const loaded = await load({ servers: { broken: { command: join(tmpdir(), "no-such-mcp-server") } } });
    expect(loaded.tools.map((tool) => tool.name)).toContain("read_file");
    expect(loaded.problems).toEqual([expect.stringMatching(/^broken: not connected/)]);
  });
});

describe("tools.json", () => {
  it("defaults to the built-in tools when there is no file", async () => {
    expect(await readToolsConfig(await dataDir())).toEqual({ servers: {} });
  });

  it.each([
    [{ servers: { "bad_name": { command: "x" } } }, "Server names"],
    [{ servers: { remote: { url: "http://example.com/mcp" } } }, "Use https"],
    [{ servers: { local: { command: "x", class: "everything" } } }, "class"],
    [{ servers: { both: { command: "x", url: "https://example.com/mcp" } } }, "either a command"],
    [{ servers: { neither: { class: "read" } } }, "either a command"],
    [{ unknown: true }, "unknown"],
  ])("rejects %j", async (config, message) => {
    await expect(readToolsConfig(await dataDir(config))).rejects.toThrow(message);
  });

  it.each([".", "..", "../.."])("refuses a workspace of %j, which would expose the data directory", async (workspace) => {
    await expect(loadTools(await dataDir({ workspace }))).rejects.toThrow("may not be the OpenDual data directory");
  });

  it("accepts plain http only for a server on this computer", async () => {
    const config = await readToolsConfig(await dataDir({ servers: { local: { url: "http://127.0.0.1:9/mcp" } } }));
    expect(config.servers.local).toEqual({ url: "http://127.0.0.1:9/mcp" });
  });
});

describe("MCP over streamable HTTP", () => {
  let server: Server;
  let seen: Array<{ session?: string; version?: string; method?: string }> = [];

  /** With `forgetFirstSession`, the first tools/call finds the server has forgotten session-1. */
  async function start(forgetFirstSession = false): Promise<string> {
    seen = [];
    let sessions = 0;
    let forgotten = false;
    server = createServer(async (request, response) => {
      if (request.method === "DELETE") {
        seen.push({ method: "DELETE", session: request.headers["mcp-session-id"] as string });
        response.writeHead(204).end();
        return;
      }
      let body = "";
      for await (const chunk of request) body += chunk;
      const message = JSON.parse(body) as { id?: number; method: string; params?: { arguments?: { text?: string } } };
      seen.push({ method: message.method, session: request.headers["mcp-session-id"] as string, version: request.headers["mcp-protocol-version"] as string });
      if (message.id === undefined) {
        response.writeHead(202).end();
      } else if (forgetFirstSession && !forgotten && message.method === "tools/call") {
        forgotten = true;
        response.writeHead(404).end();
      } else if (message.method === "initialize") {
        response.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": `session-${++sessions}` });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-11-25", capabilities: {} } }));
      } else if (message.method === "tools/list") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "shout", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] } }));
      } else {
        // The answer arrives as an event stream, after a progress notice, with "\r\n" pairs split across writes.
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write(`data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: {} })}\n\n`);
        const answer = JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: message.params?.arguments?.text?.toUpperCase() }] } });
        for (const part of ["event: message\r", `\ndata: ${answer}\r\n\r`, "\n"]) {
          response.write(part);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        response.end();
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  }

  it("keeps the session, states the protocol version and reads event-stream answers", async () => {
    const url = await start();
    const signal = AbortSignal.timeout(5000);
    const client = await McpClient.connect(httpTransport({ url, headers: { Authorization: "Bearer test" } }), signal);
    const { tools } = await mcpTools(client, { server: "remote", actionClass: "read" }, signal);
    expect(tools.map((tool) => tool.name)).toEqual(["remote__shout"]);
    expect(await tools[0]!.run({ text: "quiet" }, { signal })).toBe("QUIET");
    await client.close();
    expect(seen).toEqual([
      { method: "initialize", session: undefined, version: undefined },
      { method: "notifications/initialized", session: "session-1", version: "2025-11-25" },
      { method: "tools/list", session: "session-1", version: "2025-11-25" },
      { method: "tools/call", session: "session-1", version: "2025-11-25" },
      { method: "DELETE", session: "session-1" },
    ]);
  });

  it("starts a new session and retries once when the server forgot the old one", async () => {
    const url = await start(true);
    const signal = AbortSignal.timeout(5000);
    const client = await McpClient.connect(httpTransport({ url }), signal);
    const { tools } = await mcpTools(client, { server: "remote" }, signal);
    expect(await tools[0]!.run({ text: "again" }, { signal })).toBe("AGAIN");
    await client.close();
    expect(seen.map(({ method, session }) => `${method} ${session}`)).toEqual([
      "initialize undefined", "notifications/initialized session-1", "tools/list session-1", "tools/call session-1",
      "initialize undefined", "notifications/initialized session-2", "tools/call session-2", "DELETE session-2",
    ]);
  });
});
