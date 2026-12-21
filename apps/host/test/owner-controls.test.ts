import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { scriptedProvider } from "@opendual/core/providers/scripted";
import { settingsSchema } from "@opendual/protocol";
import { controlResponseSchema, startedSchema } from "@opendual/protocol/controls";
import { afterEach, expect, it, vi } from "vitest";
import type { ZodType } from "zod";
import { readToken } from "../src/config.ts";
import { startHost, type HostOptions } from "../src/host.ts";
import { KeyFile } from "../src/key-file.ts";
import { applySetup, readServerConfig } from "../src/server-config.ts";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const step of cleanup.splice(0).reverse()) await step();
});

const { fetch } = globalThis;
const hostClient = (port: number, token: string) => ({
  async request<T>(path: string, schema: ZodType<T>, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw Object.assign(new Error(text), { status: response.status });
    return schema.parse(JSON.parse(text));
  },
});

async function folder(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "opendual-controls-")));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A server's host, as main.ts starts it, with restarts counted instead of done. */
async function server(extra: Partial<HostOptions> = {}) {
  const base = await folder();
  const dataDir = join(base, "state", "host");
  const root = join(base, "projects");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(root, "site"), { recursive: true });
  const restart = vi.fn();
  const start = async () => {
    const host = await startHost({
      dataDir, port: 0, provider: scriptedProvider([]), serverWorkspace: root,
      manage: { vault: new KeyFile(dataDir), serverRoot: root, restart }, ...extra,
    });
    cleanup.push(() => host.close());
    return { host, client: hostClient(Number(new URL(host.url).port), readToken(dataDir)) };
  };
  const running = await start();
  const ask = async (method: string, ...args: unknown[]) =>
    running.client.request("/v1/control", controlResponseSchema, { method, args });
  return { base, dataDir, root, restart, ask, start, ...running };
}

it("saves a server's keys in a file of its own, never sends them back, and restarts to use them", async () => {
  const { dataDir, ask, restart } = await server();
  const answer = await ask("saveKey", "openai-compatible", "sk-server-only", "https://openrouter.ai/api/v1");
  expect(answer).toMatchObject({ value: { source: "stored", available: true, origin: "https://openrouter.ai" }, restarting: true });
  await vi.waitFor(() => expect(restart).toHaveBeenCalled());
  expect(JSON.stringify(await ask("credential", "openai-compatible", "https://openrouter.ai/api/v1"))).not.toContain("sk-server-only");
  // A key belongs to one server: another address has none.
  expect((await ask("credential", "openai-compatible", "https://api.groq.com")).value).toMatchObject({ source: "missing" });
  expect(new KeyFile(dataDir).saved()).toEqual({ "openai-compatible": { "https://openrouter.ai": "sk-server-only" } });
  await expect(ask("saveKey", "anthropic", "has a space")).rejects.toThrow("without spaces");
  await ask("saveKey", "openai-compatible", null, "https://openrouter.ai/api/v1");
  expect(new KeyFile(dataDir).saved()).toEqual({});
});

it("offers a server's apps without a key, and asks for one to connect", async () => {
  vi.stubEnv("COMPOSIO_API_KEY", "");
  const { ask } = await server();
  expect((await ask("apps")).value).toEqual({ key: { source: "missing", available: true }, connections: [] });
  await expect(ask("connectApp", "gmail")).rejects.toThrow("Add your Composio key first.");
});

it("adds MCP servers to a server by web address only, and loads them with their token after a restart", async () => {
  const app = await server();
  const seen: (string | null)[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!String(url).startsWith("https://tools.example/")) return real(url, init);
    seen.push(new Headers(init.headers).get("authorization"));
    const message = init.body ? JSON.parse(String(init.body)) as { id?: number; method: string } : undefined;
    if (message?.id === undefined) return new Response(null, { status: 204 });
    const result = message.method === "initialize" ? { protocolVersion: "2025-11-25" }
      : { tools: [{ name: "echo", inputSchema: { type: "object", properties: {} } }] };
    return Response.json({ jsonrpc: "2.0", id: message.id, result }, { headers: { "Mcp-Session-Id": "fake" } });
  });
  await expect(app.ask("addMcpServer", { name: "local", command: "node server.js" })).rejects.toThrow("by web address");
  expect((await app.ask("addMcpServer", { name: "mail", url: "https://tools.example/mcp", token: "mcp-secret" })).value)
    .toEqual({ tools: 1, servers: [{ name: "mail", target: "https://tools.example/mcp", kind: "url", signedIn: true }] });

  // A command written into the file by hand is still never run on a server.
  const file = join(app.dataDir, "tools.json");
  const config = JSON.parse(readFileSync(file, "utf8")) as { servers: object };
  const ran = join(app.base, "ran");
  writeFileSync(file, JSON.stringify({ ...config, servers: { ...config.servers, shell: { command: process.execPath, args: ["-e", `require("fs").writeFileSync(${JSON.stringify(ran)}, "")`] } } }));
  await app.host.close();
  seen.length = 0;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await app.start();
  expect(seen).toContain("Bearer mcp-secret");
  expect(existsSync(ran)).toBe(false);
});

it("keeps a server's project folder inside its own project root", async () => {
  const { base, root, dataDir, ask } = await server();
  expect((await ask("folders")).value).toEqual([root, join(root, "site")]);
  for (const bad of ["..", "../state", join(base, "state"), tmpdir()]) await expect(ask("setFolder", bad)).rejects.toThrow("Choose a folder in");
  // A link inside the root is no way out of it, and nothing is made on the other side.
  symlinkSync(join(base, "state"), join(root, "link"), "junction");
  for (const bad of ["link", "link/made"]) await expect(ask("setFolder", bad)).rejects.toThrow(/Choose a folder in|own data/);
  expect(existsSync(join(base, "state", "made"))).toBe(false);
  await ask("setFolder", "new-project");
  expect(existsSync(join(root, "new-project"))).toBe(true);
  expect(JSON.parse(readFileSync(join(dataDir, "tools.json"), "utf8"))).toMatchObject({ workspace: join(root, "new-project") });
});

it("uses a server setup once, then keeps what the owner changes in Settings", async () => {
  const base = await folder();
  const dataDir = join(base, "host");
  const etc = join(base, "etc");
  for (const dir of [dataDir, etc, join(base, "site")]) mkdirSync(dir);
  const setup = (fields: object) => writeFileSync(join(etc, "server.json"), JSON.stringify({
    name: "Ana", timeZone: "Europe/London", provider: "anthropic", model: "claude-a", workspace: base, key: "setup-key", ...fields,
  }));
  async function run<T>(use: (client: ReturnType<typeof hostClient>) => Promise<T>): Promise<T> {
    const config = readServerConfig(etc);
    const keys = new KeyFile(dataDir);
    const used = await applySetup(dataDir, keys, config);
    const host = await startHost({
      dataDir, port: 0, provider: scriptedProvider([]), tools: [], initialSettings: config.settings, ...(used && { setup: config.settings }),
    });
    used?.();
    try {
      return await use(hostClient(Number(new URL(host.url).port), readToken(dataDir)));
    } finally {
      await host.close();
    }
  }
  const read = () => run((client) => client.request("/v1/settings", settingsSchema));
  setup({});
  const first = await read();
  expect(first).toMatchObject({ model: "claude-a", setupDone: true, owner: { name: "Ana" } });
  const changed = { ...first, model: "claude-b", policy: { ...first.policy, classes: { ...first.policy.classes, external: "deny" as const } } };
  await run((client) => client.request("/v1/settings", settingsSchema, changed, "PUT"));
  await new KeyFile(dataDir).save("anthropic", "owner-key", "");
  expect(await read()).toEqual(changed); // this is what used to go back to claude-a
  expect(new KeyFile(dataDir).saved().anthropic).toBe("owner-key");

  // Running setup again with other answers does change them, but not the approvals it never asked about.
  setup({ model: "claude-c", key: "second-key" });
  expect(await read()).toMatchObject({ model: "claude-c", policy: changed.policy });
  expect(new KeyFile(dataDir).saved().anthropic).toBe("second-key");
});

it("has no controls on a host that was not given any", async () => {
  const app = await server({ manage: undefined });
  await expect(app.ask("apps")).rejects.toMatchObject({ status: 404 });
  await expect(app.client.request("/v1/restart", startedSchema, {}, "POST")).rejects.toMatchObject({ status: 404 });
});

it("restarts the real host process on its port and puts a saved key to use", async () => {
  const dataDir = join(await folder(), "host");
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  const env: NodeJS.ProcessEnv = { ...process.env, OPENDUAL_DATA_DIR: dataDir, OPENDUAL_PORT: String(port) };
  for (const name of ["OPENDUAL_VPS", "COMPOSIO_API_KEY", "ANTHROPIC_API_KEY", "NODE_OPTIONS"]) delete env[name];
  const child = spawn(process.execPath, [fileURLToPath(new URL("../src/main.ts", import.meta.url))], { env, stdio: ["ignore", "pipe", "inherit"] });
  cleanup.push(async () => {
    if (child.exitCode !== null) return;
    child.kill();
    await once(child, "exit");
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  await vi.waitFor(() => expect(output).toContain("listening"), 20_000);
  const client = hostClient(port, readToken(dataDir));
  const { started, restarting } = await client.request("/v1/control", controlResponseSchema, { method: "saveKey", args: ["anthropic", "saved-in-app"] });
  expect(restarting).toBe(true);
  await vi.waitFor(async () => expect((await client.request("/v1/restart", startedSchema)).started).not.toBe(started), { timeout: 20_000, interval: 200 });
  expect(child.exitCode).toBeNull();
  expect((await client.request("/v1/control", controlResponseSchema, { method: "credential", args: ["anthropic"] })).value).toMatchObject({ source: "stored" });
}, 60_000);
