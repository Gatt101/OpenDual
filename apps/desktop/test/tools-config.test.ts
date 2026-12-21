import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, parse } from "node:path";
import { fileURLToPath } from "node:url";
import { loadTools } from "@opendual/tools";
import { scriptedProvider } from "@opendual/core/providers/scripted";
import { startHost } from "@opendual/host";
import { readToken } from "@opendual/host/config";
import { hostClient } from "@opendual/host-client";
import { afterEach, expect, it, vi } from "vitest";
import { Credentials } from "../src/main/credentials.ts";
import { hostService } from "../src/main/service.ts";
import type { Supervisor } from "../src/main/supervisor.ts";
import { addServer, appToolClasses, listServers, loadMcpCredentials, removeServer, setAppToolClass, setWorkspaceFolder, usableFolder } from "@opendual/host/tools-config";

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

it("keeps the grant ID across reloads and gives a replacement server a new ID", async () => {
  const dir = dataDir();
  const storage = credentials(dir);
  const server = { name: "mail", url: "https://example.com/mcp" };
  fakeHttp();

  async function readGrantId() {
    const tokens = await loadMcpCredentials(dir, storage);
    const loaded = await loadTools(dir, { mcpToken: () => tokens[0]?.token });
    try {
      expect(loaded.servers).toHaveLength(1);
      return loaded.servers[0]!.id;
    } finally {
      await loaded.close();
    }
  }

  await addServer(dir, { ...server, token: "first-test-token" }, storage);
  const original = await readGrantId();
  expect(await readGrantId()).toBe(original);

  removeServer(dir, server.name);
  await addServer(dir, { ...server, token: "replacement-test-token" }, storage);
  expect(await readGrantId()).not.toBe(original);
});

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
    servers: {
      fast: { grantId: expect.stringMatching(/^[0-9a-f]{32}$/), url: "https://example.com/fast" },
      slow: { grantId: expect.stringMatching(/^[0-9a-f]{32}$/), url: "https://example.com/slow" },
    },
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
  const supervisor = { dataDirectory: dir, restartLocal: vi.fn(async () => {}) } as unknown as Supervisor;
  const service = hostService(supervisor, credentials(dir), async () => {});
  try {
    await expect(service.apps()).resolves.toMatchObject({
      key: { source: "stored", available: true }, connections: [], error: expect.stringContaining("Replace it or remove it"),
    });
    await expect(service.saveAppsKey(null)).resolves.toMatchObject({ key: { source: "missing" } });
    expect(supervisor.restartLocal).toHaveBeenCalledOnce();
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

it("keeps the project folder away from OpenDual's own data, and starts without a folder that is gone", async () => {
  const base = mkdtempSync(join(tmpdir(), "opendual-folder-"));
  dirs.push(base);
  const dataDir = join(base, "app", "host-data");
  const project = join(base, "project");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(project);
  writeFileSync(join(base, "file.txt"), "");
  symlinkSync(join(base, "app"), join(project, "link"), "junction");
  // Saved keys sit in app/, beside host-data, so that folder and everything around it is refused too.
  for (const bad of [base, join(base, "app"), dataDir, parse(base).root, join(project, "link")]) expect(() => usableFolder(dataDir, bad)).toThrow(/own data|whole drive/);
  for (const bad of [join(base, "missing"), join(base, "file.txt")]) expect(() => usableFolder(dataDir, bad)).toThrow("could not be opened");
  expect(existsSync(join(dataDir, "tools.json"))).toBe(false);

  setWorkspaceFolder(dataDir, usableFolder(dataDir, project));
  expect(basename((await loadTools(dataDir)).workspace)).toBe("project");

  renameSync(project, join(base, "moved"));
  const loaded = await loadTools(dataDir);
  expect(loaded.workspace).toBe(join(dataDir, "workspace"));
  expect(basename(loaded.unavailable ?? "")).toBe("project");
  expect(existsSync(project)).toBe(false);
});

it("moves to another folder, stands in for a missing one, and changes nothing while work waits", async () => {
  const base = mkdtempSync(join(tmpdir(), "opendual-move-"));
  dirs.push(base);
  const directory = join(base, "app", "host-data");
  const project = join(base, "project");
  mkdirSync(directory, { recursive: true });
  mkdirSync(project);
  const provider = scriptedProvider([() => new Promise(() => {})]);
  const start = () => startHost({ dataDir: directory, port: 0, provider });
  let host = await start();
  const client = async () => hostClient(Number(new URL(host.url).port), readToken(directory));
  const supervisor = { dataDirectory: directory, client, local: client, restartLocal: async () => { await host.close(); host = await start(); return client(); } };
  const service = hostService(supervisor as unknown as Supervisor, credentials(directory), async () => {});
  try {
    expect(await service.setFolder(project)).toMatchObject({ own: false, unavailable: null });
    renameSync(project, join(base, "away"));
    await supervisor.restartLocal();
    expect(await service.workspace()).toMatchObject({ own: true, unavailable: expect.any(String) });
    renameSync(join(base, "away"), project);
    await supervisor.restartLocal();
    expect(await service.workspace()).toMatchObject({ own: false, unavailable: null });

    const chat = await service.create("Waiting");
    const run = await service.send(chat.id, "Save a note");
    await expect.poll(async () => (await service.inbox()).active[0]?.state).toBe("working");
    await expect(service.setFolder(base)).rejects.toThrow("still working");
    await service.stop(run.id);
  } finally {
    await host.close();
  }
});
