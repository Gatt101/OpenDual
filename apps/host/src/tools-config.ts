import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { McpServerInfo } from "@opendual/protocol/controls";
import { configuredMcpTransport, parseToolsConfig, readToolsConfig, TOOLS_CONFIG_FILE, toolsConfigSchema, type McpServerConfig, type ToolsConfig } from "@opendual/tools";
import { appToolClassSchema, type AppToolClass } from "@opendual/tools/apps";
import { McpClient, mcpTools } from "@opendual/tools/mcp";
import { z } from "zod";
import type { KeyVault } from "./owner-controls.ts";
import { prepareDataDirectory } from "./private-data.ts";

/** A desktop's secure storage, which keeps MCP tokens encrypted in tools.json. */
interface TokenStore {
  sealMcpToken(name: string, url: string, token: string): Promise<string>;
  openMcpToken(name: string, url: string, encrypted: string): Promise<string | undefined>;
}

const inputSchema = z.object({
  name: z.string().trim().regex(/^[A-Za-z0-9-]{1,32}$/, "Use letters, digits and - for the name, at most 32.").refine((name) => name !== "apps", "The name apps is taken by your connected apps."),
  url: z.string().trim().optional(),
  token: z.string().trim().max(4096).optional(),
  command: z.string().trim().max(1000).optional(),
});

export interface McpCredential {
  name: string;
  url: string;
  encryptedToken: string;
  token: string;
}

/** Return display data without the configured headers or the saved bearer token. */
export async function listServers(dataDir: string): Promise<McpServerInfo[]> {
  const { servers } = await readToolsConfig(dataDir);
  return Object.entries(servers).map(([name, server]) => ({
    name,
    target: server.url ?? [server.command, ...(server.args ?? [])].join(" "),
    kind: server.url ? "url" : "command",
    signedIn: Boolean(server.encryptedToken || (server.headers && Object.keys(server.headers).length)),
  }));
}

/** Checks that the server answers and lists its tools, then saves it. Returns how many tools it offers. */
export async function addServer(dataDir: string, input: unknown, vault: Pick<KeyVault, "sealMcpToken">): Promise<number> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Check the server details.");
  const { name, url, token, command } = parsed.data;
  const checkName = ({ servers }: ToolsConfig) => {
    if (Object.hasOwn(servers, name)) throw new Error(`A server named ${name} already exists.`);
  };
  checkName(await readToolsConfig(dataDir));
  // Split on spaces; a part with spaces in it goes in double quotes, like a path under Program Files.
  const [program, ...args] = [...(command ?? "").matchAll(/"([^"]*)"|(\S+)/g)].map((part) => part[1] ?? part[2]!);
  const grantId = randomUUID().replaceAll("-", "");
  const server: McpServerConfig = url ? { grantId, url } : { grantId, command: program ?? "", args, cwd: "." };
  const next = toolsConfigSchema.safeParse({ servers: { [name]: server } });
  if (!next.success) throw new Error(next.error.issues.map((issue) => issue.message).join(" "));
  if (url && token) {
    if (vault.sealMcpToken) server.encryptedToken = await vault.sealMcpToken(name, url, token);
    else server.headers = { Authorization: `Bearer ${token}` };
  }

  const signal = AbortSignal.timeout(15_000);
  let client: McpClient | undefined;
  let count: number;
  try {
    client = await McpClient.connect(configuredMcpTransport(dataDir, server, url ? token : undefined), signal);
    count = (await mcpTools(client, { server: name }, signal)).tools.length;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`The server did not answer: ${token ? detail.replaceAll(token, "[redacted]") : detail}`);
  } finally {
    await client?.close();
  }
  updateConfig(dataDir, (config) => {
    checkName(config);
    return { ...config, servers: { ...config.servers, [name]: server } };
  });
  return count;
}

export function removeServer(dataDir: string, name: unknown): void {
  const key = z.string().parse(name);
  updateConfig(dataDir, (config) => {
    if (!Object.hasOwn(config.servers, key)) return config;
    const { [key]: _removed, ...servers } = config.servers;
    return { ...config, servers };
  });
}

/** Migrate existing bearer headers when the system store is available, then unlock tokens for this worker. */
export async function loadMcpCredentials(dataDir: string, credentials: TokenStore): Promise<McpCredential[]> {
  let config = await readToolsConfig(dataDir);
  const migrated = new Map<string, { url: string; header: string; value: string; encryptedToken: string }>();
  for (const [name, { url, headers, encryptedToken }] of Object.entries(config.servers)) {
    if (!url || !headers || encryptedToken) continue;
    const auth = Object.entries(headers).find(([header]) => header.toLowerCase() === "authorization");
    const token = auth?.[1].match(/^Bearer[ \t]+(\S+)$/i)?.[1];
    if (!auth || !token) continue;
    const sealed = await credentials.sealMcpToken(name, url, token).catch(() => undefined);
    if (sealed) migrated.set(name, { url, header: auth[0], value: auth[1], encryptedToken: sealed });
  }
  if (migrated.size) {
    prepareDataDirectory(dataDir);
    config = updateConfig(dataDir, (current) => {
      const servers = { ...current.servers };
      for (const [name, saved] of migrated) {
        const server = servers[name];
        if (server?.url !== saved.url || server.encryptedToken || server.headers?.[saved.header] !== saved.value) continue;
        const { [saved.header]: _authorization, ...headers } = server.headers;
        servers[name] = { ...server, headers, encryptedToken: saved.encryptedToken };
      }
      return { ...current, servers };
    });
  }

  const unlocked: McpCredential[] = [];
  for (const [name, { url, encryptedToken }] of Object.entries(config.servers)) {
    if (!url || !encryptedToken) continue;
    const token = await credentials.openMcpToken(name, url, encryptedToken);
    if (token) unlocked.push({ name, url, encryptedToken, token });
  }
  return unlocked;
}

/** Header values kept readable in tools.json, so they can be cut from anything a server sends back. */
export async function headerSecrets(dataDir: string): Promise<string[]> {
  const { servers } = await readToolsConfig(dataDir);
  return Object.values(servers).flatMap(({ headers }) => Object.values(headers ?? {}))
    .map((value) => value.replace(/^Bearer[ \t]+/i, "")).filter(Boolean);
}

/** Whether `path` is `folder` or somewhere under it. */
export function isInside(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

/** The real path of a folder the file tools may work in. Files there are read without asking, so OpenDual's own data may not be in reach. */
export function usableFolder(dataDir: string, path: string): string {
  let folder: string;
  try {
    folder = realpathSync.native(path);
    if (!statSync(folder).isDirectory()) throw new Error("Not a folder.");
  } catch {
    throw new Error("That folder could not be opened.");
  }
  if (dirname(folder) === folder) throw new Error("Choose a folder, not a whole drive.");
  // Saved keys sit next to the data folder.
  const own = dirname(realpathSync.native(dataDir));
  if (isInside(folder, own) || isInside(own, folder)) throw new Error("OpenDual's own data is in that folder. Choose a more specific one, such as a project.");
  return folder;
}

export function setWorkspaceFolder(dataDir: string, folder: string): void {
  updateConfig(dataDir, (config) => ({ ...config, workspace: folder }));
}

/** The owner's classes for app tools, by Composio slug. */
export async function appToolClasses(dataDir: string): Promise<Record<string, AppToolClass>> {
  return (await readToolsConfig(dataDir)).apps?.tools ?? {};
}

/** Sets or clears (null) the owner's class for one app tool. */
export function setAppToolClass(dataDir: string, slugInput: unknown, classInput: unknown): void {
  const slug = z.string().regex(/^[A-Z0-9_]{1,128}$/).parse(slugInput);
  const chosen = appToolClassSchema.nullable().parse(classInput);
  updateConfig(dataDir, (current) => {
    const { [slug]: _old, ...others } = current.apps?.tools ?? {};
    return { ...current, apps: { tools: chosen ? { ...others, [slug]: chosen } : others } };
  });
}

/** Re-read and atomically replace the latest file in one turn, after all asynchronous probes and encryption. */
function updateConfig(dataDir: string, update: (current: ToolsConfig) => ToolsConfig): ToolsConfig {
  const path = join(dataDir, TOOLS_CONFIG_FILE);
  let current: ToolsConfig;
  try {
    current = parseToolsConfig(readFileSync(path, "utf8"));
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    current = toolsConfigSchema.parse({});
  }
  const config = update(current);
  if (config === current) return current;
  const temporary = `${path}.${randomUUID()}`;
  try {
    writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
  return config;
}
