import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadTools } from "@opendual/tools";
import { afterEach, expect, it, vi } from "vitest";
import { Credentials } from "../src/main/credentials.ts";
import { hostService } from "../src/main/service.ts";
import type { Supervisor } from "../src/main/supervisor.ts";
import { addServer, appToolClasses, listServers, loadMcpCredentials, removeServer, setAppToolClass } from "../src/main/tools-config.ts";

vi.mock("electron", () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => "test",
    encryptStringAsync: async (value: string) => Buffer.from(value.split("").reverse().join("")),
    decryptStringAsync: async (value: Buffer) => {
      if (value.toString() === "corrupt") throw new Error("unreadable credential");
      return { result: value.toString().split("").reverse().join("") };
    },
  },
}));

const fake = fileURLToPath(new URL("../../../packages/tools/test/fixtures/fake-mcp-server.ts", import.meta.url));
const dirs: string[] = [];
const dataDir = () => { const dir = mkdtempSync(join(tmpdir(), "opendual-tools-")); dirs.push(dir); return dir; };
const credentials = (dir: string) => new Credentials({
  anthropic: join(dir, "anthropic.bin"), "openai-compatible": join(dir, "openai.bin"), composio: join(dir, "composio.bin"),
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("adds a server only after it answers, lists it and removes it", async () => {
  const dir = dataDir();
  const storage = credentials(dir);
  copyFileSync(fake, join(dir, "fixture.ts"));
  const count = await addServer(dir, { name: "fake", command: `"${process.execPath}" ./fixture.ts` }, storage);
  const loaded = await loadTools(dir);
  try {
    expect(count).toBe(6);
    expect(loaded.tools.filter((tool) => tool.name.startsWith("fake__"))).toHaveLength(count);
  } finally {
    await loaded.close();
  }
  expect(await listServers(dir)).toEqual([{ name: "fake", target: `${process.execPath} ./fixture.ts`, kind: "command", signedIn: false }]);
  await expect(addServer(dir, { name: "fake", command: "x" }, storage)).rejects.toThrow("already exists");
  removeServer(dir, "fake");
  expect(JSON.parse(readFileSync(join(dir, "tools.json"), "utf8")).servers).toEqual({});
});

it("refuses bad input and servers that do not answer, saving nothing", async () => {
  const dir = dataDir();
  const storage = credentials(dir);
  await expect(addServer(dir, { name: "apps", url: "https://example.com/mcp" }, storage)).rejects.toThrow("taken");
  await expect(addServer(dir, { name: "web", url: "http://example.com/mcp" }, storage)).rejects.toThrow("https");
  await expect(addServer(dir, { name: "dead", command: `"${process.execPath}" -e 0` }, storage)).rejects.toThrow("did not answer");
  expect(await listServers(dir)).toEqual([]);
});

function fakeHttp(onCall: (url: string, init: RequestInit, method: string) => void | Promise<void> = () => {}) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const message = init.body ? JSON.parse(String(init.body)) as { id?: number; method: string } : undefined;
    await onCall(url, init, message?.method ?? init.method!);
    if (message?.id === undefined) return new Response(null, { status: 204 });
    const result = message.method === "initialize" ? { protocolVersion: "2025-11-25" }
      : { tools: [{ name: "echo", inputSchema: { type: "object", properties: {} } }] };
    return Response.json({ jsonrpc: "2.0", id: message.id, result }, { headers: { "Mcp-Session-Id": "fake" } });
  });
}

it("preserves concurrent changes after a slow probe", async () => {
  const dir = dataDir();
  const storage = credentials(dir);
  const probing = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  fakeHttp(async (url, _init, method) => {
    if (!url.endsWith("/slow") || method !== "tools/list") return;
    probing.resolve();
    await resume.promise;
  });
  const file = join(dir, "tools.json");
  writeFileSync(file, JSON.stringify({ workspace: "files", servers: { old: { url: "https://example.com/old" } } }));
  const slow = addServer(dir, { name: "slow", url: "https://example.com/slow" }, storage);
  try {
    await probing.promise;
    await addServer(dir, { name: "fast", url: "https://example.com/fast" }, storage);
    removeServer(dir, "old");
  } finally {
    resume.resolve();
    await slow;
  }
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
    workspace: "files",
    servers: { fast: { url: "https://example.com/fast" }, slow: { url: "https://example.com/slow" } },
  });
});

it("seals new and legacy bearer tokens and supplies them only to their configured endpoints", async () => {
  const dir = dataDir();
  const storage = credentials(dir);
  const file = join(dir, "tools.json");
  const newUrl = "https://example.com/new";
  const oldUrl = "https://example.com/legacy";
  const seen: Array<[string, string | null, string]> = [];
  fakeHttp((url, init, method) => {
    expect(init.redirect).toBe("error");
    seen.push([url, new Headers(init.headers).get("authorization"), method]);
  });
  writeFileSync(file, JSON.stringify({ servers: {
    legacy: { url: oldUrl, headers: { authorization: "Bearer previous-key", "x-custom": "keep" } },
  } }));
  await addServer(dir, { name: "new", url: newUrl, token: "new-key" }, storage);
  expect(readFileSync(file, "utf8")).not.toContain("new-key");
  const unlocked = await loadMcpCredentials(dir, storage);
  expect(unlocked.map(({ name, url, token }) => ({ name, url, token }))).toEqual([
    { name: "legacy", url: oldUrl, token: "previous-key" }, { name: "new", url: newUrl, token: "new-key" },
  ]);
  const saved = readFileSync(file, "utf8");
  expect(saved).not.toContain("previous-key");
  expect(JSON.parse(saved).servers.legacy.headers).toEqual({ "x-custom": "keep" });
  const encrypted = unlocked[1]!.encryptedToken;
  await expect(storage.openMcpToken("new", oldUrl, encrypted)).resolves.toBeUndefined();
  seen.length = 0;
  const loaded = await loadTools(dir, {
    mcpToken: (name, url, cipher) => unlocked.find((item) => item.name === name && item.url === url && item.encryptedToken === cipher)?.token,
  });
  await loaded.close();
  expect(loaded.problems).toEqual([]);
  expect(seen).toEqual(expect.arrayContaining([
    [oldUrl, "Bearer previous-key", "initialize"], [newUrl, "Bearer new-key", "initialize"],
    [oldUrl, "Bearer previous-key", "DELETE"], [newUrl, "Bearer new-key", "DELETE"],
  ]));
});

it("keeps the Apps controls available when the saved key cannot be opened", async () => {
  const dir = dataDir();
  const file = join(dir, "composio.bin");
  writeFileSync(file, "corrupt");
  vi.stubEnv("COMPOSIO_API_KEY", "");
  const supervisor = { restart: vi.fn(async () => {}) } as unknown as Supervisor;
  const service = hostService(supervisor, credentials(dir), async () => {});
  try {
    await expect(service.apps()).resolves.toMatchObject({
      key: { source: "stored", available: true }, connections: [], error: expect.stringContaining("Replace it or remove it"),
    });
    await expect(service.saveAppsKey(null)).resolves.toMatchObject({ key: { source: "missing" } });
    expect(supervisor.restart).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllEnvs();
  }
});

it("saves the owner's class for an app tool, keeps other settings, and clears it again", async () => {
  const dir = dataDir();
  writeFileSync(join(dir, "tools.json"), JSON.stringify({ workspace: "files", apps: { tools: { GMAIL_FETCH_EMAILS: "read" } } }));
  setAppToolClass(dir, "GMAIL_SEND_EMAIL", "write");
  expect(await appToolClasses(dir)).toEqual({ GMAIL_FETCH_EMAILS: "read", GMAIL_SEND_EMAIL: "write" });
  setAppToolClass(dir, "GMAIL_FETCH_EMAILS", null);
  expect(await appToolClasses(dir)).toEqual({ GMAIL_SEND_EMAIL: "write" });
  expect(JSON.parse(readFileSync(join(dir, "tools.json"), "utf8")).workspace).toBe("files");
  expect(() => setAppToolClass(dir, "../x", "read")).toThrow();
  expect(() => setAppToolClass(dir, "GMAIL_SEND_EMAIL", "commitment")).toThrow();
});
