// The owner's tools config (tools.json in the data directory) and the tool set it produces.
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Tool } from "@opendual/core/tools";
import { actionClassSchema } from "@opendual/protocol";
import { z } from "zod";
import { APP_RUNNER, APP_TOOL_CLASSES, appCatalog, appToolClassifier, appToolClassSchema, appsServer, type AppCatalog } from "./apps.ts";
import { checkJobTool, serverShellTool, type JobBook } from "./commands.ts";
import { FileHistory, keepingHistory, undoFilesTool } from "./file-history.ts";
import { gitChangesTool } from "./git.ts";
import { httpTransport, McpClient, mcpTools, stdioTransport, type McpTransport } from "./mcp.ts";
import type { PrintPdf } from "./documents/write.ts";
import { shellTool } from "./shell.ts";
import { webFetchTool } from "./web.ts";
import { workspaceTools } from "./workspace.ts";

export const TOOLS_CONFIG_FILE = "tools.json";

const classes = {
  /** The class for every tool of the server. Without one, tools are `external` and ask first. */
  class: actionClassSchema.optional(),
  /** Per tool, by the server's tool name. */
  tools: z.record(z.string(), actionClassSchema).optional(),
};

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

const serverSchema = z.strictObject({
  ...classes,
  /** Persistent identity for servers added through Settings. Legacy entries use their transport fingerprint. */
  grantId: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  /** A local server, started as a child process and spoken to over stdio. */
  command: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
  /** A remote server, spoken to over streamable HTTP. */
  url: z.url({ protocol: /^https?$/ }).refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" || loopbackHosts.has(url.hostname);
  }, "Use https, except for a server on this computer.").optional(),
  headers: z.record(z.string(), z.string()).optional(),
  /** A desktop bearer token sealed by the operating system. */
  encryptedToken: z.base64().min(1).optional(),
}).refine((server) => server.command !== undefined
  ? server.url === undefined && server.headers === undefined && server.encryptedToken === undefined
  : server.url !== undefined && server.args === undefined && server.env === undefined && server.cwd === undefined,
"Give each server either a command (with args, env, cwd) or a url (with headers).");

const SERVER_NAME = /^[A-Za-z0-9-]{1,32}$/;

export const toolsConfigSchema = z.strictObject({
  /** The folder the file and shell tools work in. Relative paths start at the data directory. */
  workspace: z.string().min(1).optional(),
  /** MCP servers by name. The name prefixes their tools, as `<name>__<tool>`. */
  servers: z.record(z.string(), serverSchema)
    .refine((servers) => Object.keys(servers).every((name) => SERVER_NAME.test(name)), "Server names use letters, digits and -, at most 32.")
    .default({}),
  /** Connected apps: the owner's class for an app tool, by its Composio slug, over the one Composio suggests. */
  apps: z.strictObject({ tools: z.record(z.string().regex(/^[A-Z0-9_]{1,128}$/), appToolClassSchema).default({}) }).optional(),
});

export type ToolsConfig = z.infer<typeof toolsConfigSchema>;
export type McpServerConfig = ToolsConfig["servers"][string];
export type McpTokenResolver = (name: string, url: string, encryptedToken: string) => string | undefined;

export async function readToolsConfig(dataDir: string): Promise<ToolsConfig> {
  let text: string;
  try {
    text = await readFile(join(dataDir, TOOLS_CONFIG_FILE), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return toolsConfigSchema.parse({});
    throw error;
  }
  return parseToolsConfig(text);
}

export function parseToolsConfig(text: string): ToolsConfig {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${TOOLS_CONFIG_FILE} is not valid JSON.`);
  }
  const parsed = toolsConfigSchema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(file)"}: ${issue.message}`).join("; ");
    throw new Error(`${TOOLS_CONFIG_FILE} is invalid: ${issues}`);
  }
  return parsed.data;
}

/** The same transport settings are used by the desktop probe and the running host. */
export function configuredMcpTransport(dataDir: string, server: McpServerConfig, token?: string): McpTransport {
  const { command, args, env, cwd, url } = server;
  if (command !== undefined) return stdioTransport({ command, args, env, cwd: cwd && resolve(dataDir, cwd) });
  if (server.encryptedToken && !token) throw new Error("The saved MCP token could not be opened. Replace the server in Settings.");
  const headers = token ? {
    ...Object.fromEntries(Object.entries(server.headers ?? {}).filter(([name]) => name.toLowerCase() !== "authorization")),
    Authorization: `Bearer ${token}`,
  } : server.headers;
  return httpTransport({ url: url!, headers });
}

/** A connected MCP server on its own, so a counterpart can be granted just this one. */
export interface LoadedServer { name: string; id: string; tools: Tool[] }

/** Keep existing grants for legacy configs; Settings assigns fresh IDs to replacement servers. */
function serverId({ grantId, command, args, cwd, url }: McpServerConfig): string {
  return grantId ?? createHash("sha256").update(JSON.stringify([command, args ?? [], cwd, url])).digest("hex").slice(0, 32);
}

export interface LoadedTools {
  tools: Tool[];
  servers: LoadedServer[];
  /** Servers that are set up but offered nothing: they did not start, or none of their tools can be used. */
  missing: Pick<LoadedServer, "name" | "id">[];
  /** The owner's connected apps, when a Composio key is set. */
  apps?: AppCatalog;
  /** The owner's workspace folder: the only place file tools may change. */
  workspace: string;
  /** The folder the owner chose, when it cannot be opened and OpenDual's own stands in. */
  unavailable?: string;
  /** Servers or tools that could not be offered, for the host's log. */
  problems: string[];
  /** Tries the servers at a web address that did not answer once more, and returns the ones that do now. */
  retry(): Promise<LoadedServer[]>;
  /** Disconnects every MCP server. */
  close(): Promise<void>;
}

const CONNECT_MS = 15_000;
const CHANGES_FILES = new Set(["write_file", "run_shell"]);

/**
 * The built-in tools plus every configured MCP server that connects in time. A server that fails is left out.
 * With a Composio key, the owner's connected apps come as one more server, "apps".
 */
export async function loadTools(dataDir: string, options: {
  /** A server: nothing runs beside the host's keys, so MCP servers by web address only. `workspace` is used until the owner chooses a folder. */
  restrictedServer?: boolean;
  /** Where a server's container for commands listens (see commands.ts). Without it, a server runs no commands. */
  commandsSocket?: string;
  /** Remembers the commands that go on in the background there. Without it, none do. */
  jobs?: JobBook;
  workspace?: string;
  connectTimeoutMs?: number;
  reserved?: readonly string[];
  composioKey?: string;
  mcpToken?: McpTokenResolver;
  /** Makes PDF files. Without it, bots save Word files instead. */
  printPdf?: PrintPdf;
} = {}): Promise<LoadedTools> {
  const saved = await readToolsConfig(dataDir);
  const problems: string[] = [];
  const allowed = Object.entries(saved.servers).filter(([name, { command }]) => {
    if (!options.restrictedServer || command === undefined) return true;
    problems.push(`${name}: left out, because a server runs no commands.`);
    return false;
  });
  const config = options.restrictedServer ? { ...saved, workspace: saved.workspace ?? options.workspace, servers: Object.fromEntries(allowed) } : saved;
  let workspace = resolve(dataDir, config.workspace ?? "workspace");
  let unavailable: string | undefined;
  // A folder chosen elsewhere is never made here: one that was moved, or is on an unplugged drive, must not come back empty.
  // A command could have put a link in the place of a server's folder, to lead the host's own file tools into its data.
  const swapped = options.commandsSocket !== undefined && await realpath(workspace).then((real) => real !== workspace, () => false);
  if (config.workspace && isAbsolute(config.workspace) && (swapped || !(await stat(workspace).catch(() => undefined))?.isDirectory())) {
    unavailable = workspace;
    problems.push("The project folder is not available, so OpenDual's own folder is used until it is back.");
    workspace = resolve(dataDir, "workspace");
  }
  await mkdir(workspace, { recursive: true });
  // read_file runs without asking, so the workspace may never hold the host's token, keys or databases.
  const fromWorkspace = relative(await realpath(workspace), await realpath(dataDir));
  if (fromWorkspace === "" || (fromWorkspace !== ".." && !fromWorkspace.startsWith(`..${sep}`) && !isAbsolute(fromWorkspace))) {
    throw new Error(`${TOOLS_CONFIG_FILE}: the workspace may not be the OpenDual data directory or a folder that contains it.`);
  }
  const builtIn: Tool[] = [
    ...workspaceTools(workspace, { printPdf: options.printPdf }),
    // Where commands share the folder, Git runs as one of them: the host's own Git must not read what they can change under it.
    ...(options.restrictedServer && options.commandsSocket ? [serverShellTool(workspace, options.commandsSocket, options.jobs), ...(options.jobs ? [checkJobTool(options.commandsSocket, options.jobs)] : [])] : [gitChangesTool(workspace)]),
    webFetchTool(),
    ...(options.restrictedServer ? [] : [shellTool(workspace)]),
  ];
  // ponytail: only where bots run commands freely. On the owner's own computer the folder can be their whole Documents,
  // and commands ask first there; add it when copies can say how much of the owner's disk they take.
  if (options.restrictedServer && options.commandsSocket) {
    const history = new FileHistory(await realpath(workspace), join(dataDir, "project-history"));
    for (const [at, tool] of builtIn.entries()) if (CHANGES_FILES.has(tool.name)) builtIn[at] = keepingHistory(tool, history, console.warn);
    builtIn.push(undoFilesTool(history));
  }
  const taken = new Set([...(options.reserved ?? []), ...builtIn.map((tool) => tool.name)]);
  const clients: McpClient[] = [];
  /** The servers that did not answer. */
  const down = new Set<string>();
  const stopping = new AbortController();

  const sources: [string, () => Promise<McpTransport>, Pick<z.infer<typeof serverSchema>, "class" | "tools">, ((tool: Tool) => void)?][] =
    Object.entries(config.servers).map(([name, settings]) => {
      const { url, encryptedToken } = settings;
      return [name, async () => configuredMcpTransport(dataDir, settings,
        url && encryptedToken ? options.mcpToken?.(name, url, encryptedToken) : undefined), settings];
    });
  const composioKey = options.composioKey;
  const apps = composioKey ? appCatalog(composioKey, config.apps?.tools ?? {}) : undefined;
  if (composioKey && apps && !Object.hasOwn(config.servers, "apps")) {
    const classify = appToolClassifier(apps);
    sources.push(["apps", async () => httpTransport(await appsServer(composioKey)), { tools: APP_TOOL_CLASSES }, (tool) => {
      if (tool.name === `apps__${APP_RUNNER}`) tool.classify = classify;
    }]);
  }

  const connect = async ([server, open, settings, adjust]: (typeof sources)[number], signal: AbortSignal) => {
    let client: McpClient | undefined;
    try {
      client = await McpClient.connect(await open(), signal);
      const offered = await mcpTools(client, { server, actionClass: settings.class, toolClasses: settings.tools }, signal);
      clients.push(client);
      down.delete(server);
      problems.push(...offered.problems);
      if (adjust) offered.tools.forEach(adjust);
      return { server, tools: offered.tools };
    } catch (error) {
      // A server that connected but could not list its tools is not used, so it should not keep running.
      await client?.close();
      if (!down.has(server)) problems.push(`${server}: not connected: ${error instanceof Error ? error.message : String(error)}`);
      down.add(server);
      return { server, tools: [] };
    }
  };

  const tools = [...builtIn];
  const servers: LoadedServer[] = [];
  const missing: LoadedTools["missing"] = [];
  const admit = ({ server, tools: offered }: { server: string; tools: Tool[] }) => {
    const usable = offered.filter((tool) => {
      if (taken.has(tool.name)) {
        problems.push(`skipped tool "${tool.name}": the name is already used.`);
        return false;
      }
      taken.add(tool.name);
      return true;
    });
    tools.push(...usable);
    // The Composio router is not a server the owner added: it reaches every account, so it is never granted.
    const settings = Object.hasOwn(config.servers, server) ? config.servers[server] : undefined;
    if (!usable.length) missing.push({ name: server, id: settings ? serverId(settings) : "" });
    else if (settings) servers.push({ name: server, id: serverId(settings), tools: usable });
  };
  const signal = AbortSignal.timeout(options.connectTimeoutMs ?? CONNECT_MS);
  (await Promise.all(sources.map((source) => connect(source, signal)))).forEach(admit);
  return {
    tools,
    servers,
    missing,
    apps,
    workspace,
    unavailable,
    problems,
    // Not the commands: one that keeps failing would be started over and over.
    retry: async () => {
      const wait = AbortSignal.any([stopping.signal, AbortSignal.timeout(CONNECT_MS)]);
      const late = await Promise.all(sources.filter(([server]) => down.has(server) && config.servers[server]?.url).map((source) => connect(source, wait)));
      const before = servers.length;
      for (const answer of late.filter(({ server }) => !down.has(server))) {
        missing.splice(missing.findIndex(({ name }) => name === answer.server), 1);
        admit(answer);
      }
      return servers.slice(before);
    },
    close: async () => {
      stopping.abort();
      await Promise.allSettled(clients.map((client) => client.close()));
    },
  };
}
