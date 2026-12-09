import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prepareDataDirectory } from "@opendual/host/private-data";
import { configuredMcpTransport, parseToolsConfig, readToolsConfig, TOOLS_CONFIG_FILE, toolsConfigSchema, type McpServerConfig, type ToolsConfig } from "@opendual/tools";
import { appToolClassSchema, type AppToolClass } from "@opendual/tools/apps";
import { McpClient, mcpTools } from "@opendual/tools/mcp";
import { z } from "zod";
import type { McpServerInfo } from "../shared/bridge.ts";
import type { Credentials } from "./credentials.ts";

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
export async function addServer(dataDir: string, input: unknown, credentials: Pick<Credentials, "sealMcpToken">): Promise<number> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Check the server details.");
  const { name, url, token, command } = parsed.data;
  const checkName = ({ servers }: ToolsConfig) => {
    if (Object.hasOwn(servers, name)) throw new Error(`A server named ${name} already exists.`);
  };
  checkName(await readToolsConfig(dataDir));
  // Split on spaces; a part with spaces in it goes in double quotes, like a path under Program Files.
  const [program, ...args] = [...(command ?? "").matchAll(/"([^"]*)"|(\S+)/g)].map((part) => part[1] ?? part[2]!);
  const server: McpServerConfig = url ? { url } : { command: program ?? "", args, cwd: "." };
  const next = toolsConfigSchema.safeParse({ servers: { [name]: server } });
  if (!next.success) throw new Error(next.error.issues.map((issue) => issue.message).join(" "));
  if (url && token) server.encryptedToken = await credentials.sealMcpToken(name, url, token);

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
export async function loadMcpCredentials(dataDir: string, credentials: Pick<Credentials, "sealMcpToken" | "openMcpToken">): Promise<McpCredential[]> {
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
