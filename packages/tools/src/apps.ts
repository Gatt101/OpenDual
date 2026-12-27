// Connected apps through Composio: the owner's own Composio key, browser sign-in for each app, and one tool-router
// MCP server that gives the Dual a few meta-tools (find a tool, run it) instead of every app's schemas.
import { defineTool, ToolFailed, type Tool } from "@opendual/core/tools";
import { grantName, type ActionClass, type AppGrant } from "@opendual/protocol";
import { z } from "zod";
import type { HttpServer } from "./mcp.ts";

const API = "https://backend.composio.dev/api/v3.1";
/** Every connection belongs to this Composio user. ponytail: one owner per key; per-owner ids if a key is ever shared. */
export const APP_OWNER = "opendual-owner";

/** Tool-router tools that only look things up. The rest (running an app tool, the workbench) ask first. */
export const APP_TOOL_CLASSES: Record<string, ActionClass> = {
  COMPOSIO_SEARCH_TOOLS: "read",
  COMPOSIO_GET_TOOL_SCHEMAS: "read",
  COMPOSIO_WAIT_FOR_CONNECTIONS: "read",
  // COMPOSIO_MULTI_EXECUTE_TOOL is classed per call by the app tools it runs: see appToolClassifier.
};

/** The router tool that runs app tools. Its class comes from the app tools in each call. */
export const APP_RUNNER = "COMPOSIO_MULTI_EXECUTE_TOOL";
/** The classes the owner can give an app tool. A commitment needs details only OpenDual's own tools collect. */
export const appToolClassSchema = z.enum(["read", "write", "external"]);
export type AppToolClass = z.infer<typeof appToolClassSchema>;

export interface AppInfo { slug: string; name: string; description: string }
/** `alias` is the owner's name for the account. `identity` is who the app says it is, such as an address: only for the owner's screen. */
export interface AppConnection { id: string; app: string; status: string; alias: string | null; identity?: string }

const errorSchema = z.object({ error: z.object({ message: z.string() }).partial() }).partial();

/** Running an app action can take a while, and giving up early hides whether it happened. */
const RUN_MS = 60_000;

async function call<T>(key: string, path: string, schema: z.ZodType<T>, options: {
  body?: unknown; method?: string; signal?: AbortSignal; timeoutMs?: number;
} = {}): Promise<T> {
  const { body, method = body === undefined ? "GET" : "POST", signal, timeoutMs = 15_000 } = options;
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(API + path, {
    method,
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { "x-api-key": key, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const detail = errorSchema.safeParse(value).data?.error?.message;
    // Refused. From 500 on, or when it gave up waiting, the app may have acted all the same.
    const Failure = response.status < 500 && response.status !== 408 ? ToolFailed : Error;
    throw new Failure(response.status === 401 ? "Composio did not accept the key." : `Composio answered HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : "."}`);
  }
  return schema.parse(value);
}

const toolkitsSchema = z.object({
  items: z.array(z.object({
    slug: z.string(), name: z.string(), no_auth: z.boolean().optional(),
    composio_managed_auth_schemes: z.array(z.string()).nullish(),
    meta: z.object({ description: z.string().nullish() }).partial().nullish(),
  })),
});

/** Apps that connect with browser sign-in alone. Apps that need no sign-in, or the owner's own OAuth app, are left out. */
export async function searchApps(key: string, query: string): Promise<AppInfo[]> {
  const params = new URLSearchParams({ search: query.slice(0, 100), limit: "30", sort_by: "usage" });
  const { items } = await call(key, `/toolkits?${params}`, toolkitsSchema);
  return items.filter((item) => !item.no_auth && item.composio_managed_auth_schemes?.length)
    .map((item) => ({ slug: item.slug, name: item.name, description: item.meta?.description ?? "" }));
}

const connectionsSchema = z.object({
  items: z.array(z.object({ id: z.string(), status: z.string(), alias: z.string().nullish(), toolkit: z.object({ slug: z.string() }),
    state: z.object({ val: z.object({ displayName: z.string() }) }).optional().catch(undefined) })),
});

export async function listConnections(key: string): Promise<AppConnection[]> {
  const params = new URLSearchParams({ user_ids: APP_OWNER, limit: "100" });
  const { items } = await call(key, `/connected_accounts?${params}`, connectionsSchema);
  return items.map((item) => {
    const identity = item.state?.val.displayName.trim().slice(0, 100);
    return { id: item.id, app: item.toolkit.slug, status: item.status, alias: item.alias || null, ...(identity && { identity }) };
  });
}

/** Names one connected account. Composio refuses a name another account of the same app has. */
export async function nameConnection(key: string, id: string, name: string): Promise<void> {
  await call(key, `/connected_accounts/${encodeURIComponent(slugSchema.parse(id))}`, z.unknown(), { method: "PATCH", body: { alias: name } });
}

const slugSchema = z.string().regex(/^[a-z0-9_-]{1,64}$/i);

/** Starts a browser sign-in for one app. Returns the address to open; the connection turns ACTIVE when it finishes. */
export async function connectApp(key: string, appSlug: string): Promise<string> {
  const slug = slugSchema.parse(appSlug);
  const configs = await call(key, `/auth_configs?${new URLSearchParams({ toolkit_slug: slug, is_composio_managed: "true" })}`,
    z.object({ items: z.array(z.object({ id: z.string(), status: z.string(), toolkit: z.object({ slug: z.string() }) })) }));
  const existing = configs.items.find((item) => item.status === "ENABLED" && item.toolkit.slug === slug)?.id;
  const authConfig = existing ?? (await call(key, "/auth_configs", z.object({ auth_config: z.object({ id: z.string() }) }), {
    body: { toolkit: { slug }, auth_config: { type: "use_composio_managed_auth" } },
  })).auth_config.id;
  const link = await call(key, "/connected_accounts/link", z.object({ redirect_url: z.url() }), {
    body: { auth_config_id: authConfig, user_id: APP_OWNER },
  });
  return link.redirect_url;
}

export interface AppTool { slug: string; name: string; description: string; readOnly: boolean }

const toolSchema = z.object({
  slug: z.string(), name: z.string(), description: z.string().nullish(), tags: z.array(z.string()).nullish(),
  toolkit: z.object({ slug: z.string() }).nullish(),
  input_parameters: z.record(z.string(), z.unknown()).nullish(), is_deprecated: z.boolean().nullish(),
});

/** Leaves out hourly, security, during and maturity. A capital U starts a word, as in redirectUri, so it always counts. */
const ADDRESS_NAME = /(?<!ho)url|(?<![cdt])uri|ur[il]s?$|link|domain|website|webpage|host|endpoint|webhook|callback|proxy|^(?:site|href|src|email)$/i;
const ADDRESS_WORD = /U(?:rl|ri|RL|RI)/;
const ADDRESS_FORMATS: unknown[] = ["uri", "uri-reference", "iri", "iri-reference", "url", "hostname", "email"];

/**
 * Whether an action has an input, at any depth, that takes an address outside the app. Numbers and switches cannot.
 * ponytail: goes by names and declared formats; one that only its description mentions, or a free-form object, is missed.
 */
function takesAddress(schema: unknown, name = ""): boolean {
  if (typeof schema !== "object" || schema === null) return false;
  const { type, format } = schema as { type?: unknown; format?: unknown };
  if (type === "boolean" || type === "integer" || type === "number") return false;
  if (ADDRESS_NAME.test(name) || ADDRESS_WORD.test(name) || ADDRESS_FORMATS.includes(format)) return true;
  return Object.entries(schema).some(([key, inner]) => takesAddress(inner, key));
}

/**
 * Composio's hints: a read-only tool that does not also create, update or delete anything. It marks nearly every tool
 * as open-world, since each one calls an online service, so that hint alone says little: such a tool still reads,
 * unless it takes an address, which could carry data out to anyone.
 */
function readOnly({ tags, input_parameters: input }: Pick<z.infer<typeof toolSchema>, "tags" | "input_parameters">): boolean {
  if (!tags?.includes("readOnlyHint") || tags.some((tag) => tag === "createHint" || tag === "updateHint" || tag === "destructiveHint")) return false;
  return !tags.includes("openWorldHint") || (input != null && !takesAddress(input));
}

/** One app's tools, as Composio describes them. ponytail: the first 1,000 only; page with next_cursor if an app has more. */
export async function listAppTools(key: string, appSlug: string): Promise<AppTool[]> {
  const params = new URLSearchParams({ toolkit_slug: slugSchema.parse(appSlug), limit: "1000" });
  const { items } = await call(key, `/tools?${params}`, z.object({ items: z.array(toolSchema) }));
  return items.map((item) => ({ slug: item.slug, name: item.name, description: item.description ?? "", readOnly: readOnly(item) }));
}

const toolSlugSchema = z.string().regex(/^[A-Z0-9_]{1,128}$/);
const rank: Record<AppToolClass, number> = { read: 0, write: 1, external: 2 };

/** How long the list of connected apps is trusted before the classifier asks Composio again. */
const CONNECTED_MS = 60_000;

export interface AppCatalog {
  key: string;
  overrides: Readonly<Record<string, AppToolClass>>;
  /** One app tool, looked up once. A failed lookup is not remembered, so the next call tries again. */
  tool(slug: string): Promise<{ readOnly: boolean; app: string | undefined }>;
  /** The owner's accounts, trusted for a minute unless a fresh answer is asked for. */
  connections(fresh?: boolean): Promise<AppConnection[]>;
}

export function appCatalog(key: string, overrides: Readonly<Record<string, AppToolClass>>): AppCatalog {
  const known = new Map<string, ReturnType<AppCatalog["tool"]>>();
  let connected: { at: number; items: Promise<AppConnection[]> } | undefined;
  return {
    key, overrides,
    tool(slug) {
      let found = known.get(slug);
      if (!found) {
        found = call(key, `/tools/${encodeURIComponent(toolSlugSchema.parse(slug))}`, toolSchema)
          .then((tool) => ({ readOnly: readOnly(tool), app: tool.toolkit?.slug }));
        found.catch(() => known.delete(slug));
        known.set(slug, found);
      }
      return found;
    },
    connections(fresh = false) {
      if (fresh || !connected || Date.now() - connected.at > CONNECTED_MS) {
        const items = listConnections(key);
        items.catch(() => { connected = undefined; });
        connected = { at: Date.now(), items };
      }
      return connected.items;
    },
  };
}

/**
 * Classes a call of the router's runner by the app tools it runs: the owner's class for a tool, else read for a tool
 * Composio marks read-only in an app the owner connected, else external. The router can reach Composio's whole
 * catalog, so a tool from an app the owner never connected (and never saw in Settings) always asks. A call is as
 * cautious as its most cautious tool, and anything unexpected (an unknown slug, a failed lookup) is external, which
 * asks first by default.
 */
export function appToolClassifier(catalog: AppCatalog) {
  const classOf = async (slug: string): Promise<AppToolClass> => {
    if (Object.hasOwn(catalog.overrides, slug)) return catalog.overrides[slug]!;
    try {
      const tool = await catalog.tool(slug);
      return tool.readOnly && (await catalog.connections()).some((item) => item.status === "ACTIVE" && item.app === tool.app) ? "read" : "external";
    } catch {
      return "external";
    }
  };
  return async (input: unknown): Promise<AppToolClass> => {
    const calls = (input as { tools?: unknown } | null)?.tools;
    if (!Array.isArray(calls) || calls.length === 0) return "external";
    const classes = await Promise.all(calls.map((item: unknown) => {
      const slug = toolSlugSchema.safeParse((item as { tool_slug?: unknown } | null)?.tool_slug);
      return slug.success ? classOf(slug.data) : Promise.resolve("external" as const);
    }));
    return classes.reduce((most, next) => rank[next] > rank[most] ? next : most);
  };
}

const MAX_ACTIONS = 8;
/** An action's input schema past this size is left out: a search result would cost more than it helps. */
const MAX_PARAMETERS_CHARS = 8_000;

/** The app's name alone for its only account, else friendly names where unique. Brackets keep ID fallbacks distinct from every friendly name. */
export function accountNames(grants: readonly AppGrant[]): Map<string, AppGrant> {
  const named = (grant: AppGrant) => {
    const name = grantName(grant);
    return name ? `${grant.app} (${name})` : grants.some((other) => other !== grant && other.app === grant.app) ? `${grant.app} [${grant.account}]` : grant.app;
  };
  return new Map(grants.map((grant) => [
    grants.filter((other) => named(other) === named(grant)).length > 1 ? `${grant.app} [${grant.account}]` : named(grant), grant,
  ]));
}

/**
 * A counterpart's way into the accounts it was granted: find an action, run one that only reads, or run one that
 * changes something, which always asks. Each call is one action on one account, checked here against the grant, the
 * owner's live connections and the action's own app, so nothing the model writes can reach past the grant.
 */
export function grantedAppTools(catalog: AppCatalog, grants: readonly AppGrant[]): Tool[] {
  const names = accountNames(grants);
  if (!names.size) return [];
  const accountIn = (allowed: readonly string[]) => z.enum(allowed as [string, ...string[]]).describe("Which connected account to use");
  const all = [...names.keys()];
  const acting = all.filter((name) => names.get(name)!.access === "write");
  const onlyReads = (slug: string, marked: boolean) => marked && (!Object.hasOwn(catalog.overrides, slug) || catalog.overrides[slug] === "read");

  const run = async (account: string, action: string, args: Record<string, unknown>, reading: boolean, signal: AbortSignal) => {
    const grant = names.get(account)!;
    const live = (connections: readonly AppConnection[]) => connections.some((item) => item.id === grant.account && item.app === grant.app && item.status === "ACTIVE");
    const [tool, connected] = await Promise.all([catalog.tool(action), catalog.connections().then(live)]);
    if (tool.app !== grant.app) throw new ToolFailed(`${action} is not an action of ${grant.app}.`);
    // An account connected a moment ago is not in the remembered list yet.
    if (!connected && !live(await catalog.connections(true))) {
      throw new ToolFailed(`${account} is not connected. The owner can reconnect it in Settings, Status.`);
    }
    if (reading && !onlyReads(action, tool.readOnly)) {
      throw new Error(acting.includes(account) ? `${action} does more than read. Use act_in_app.` : `${action} does more than read, and ${account} is read-only for you.`);
    }
    return JSON.stringify(await runAppTool(catalog.key, action, args, { account: grant.account, signal }));
  };
  const action = toolSlugSchema.describe("The action's name, from find_app_actions");
  const args = z.record(z.string(), z.unknown()).default({}).describe("The action's input, matching its schema");

  const tools = [
    defineTool({
      name: "find_app_actions",
      description: "Find what you can do in a connected account, such as reading mail or listing events. Returns action names with their input schemas.",
      actionClass: "read",
      input: z.strictObject({ account: accountIn(all), query: z.string().trim().min(1).max(200).describe("What you want to do, in a few words") }),
      run: async ({ account, query }, { signal }) => {
        const grant = names.get(account)!;
        const params = new URLSearchParams({ toolkit_slug: grant.app, query, limit: "40" });
        const { items } = await call(catalog.key, `/tools?${params}`, z.object({ items: z.array(toolSchema) }), { signal });
        const usable = items.filter((item) => item.toolkit?.slug === grant.app && !item.is_deprecated)
          .map((item) => ({ item, reads: onlyReads(item.slug, readOnly(item)) }))
          .filter(({ reads }) => reads || grant.access === "write").slice(0, MAX_ACTIONS);
        if (!usable.length) return "No matching action. Try other words.";
        return JSON.stringify(usable.map(({ item, reads }) => ({
          action: item.slug, does: (item.description ?? item.name).slice(0, 500), use: reads ? "read_from_app" : "act_in_app",
          arguments: JSON.stringify(item.input_parameters ?? {}).length > MAX_PARAMETERS_CHARS ? "(schema too large to show)" : item.input_parameters,
        })));
      },
    }),
    defineTool({
      name: "read_from_app",
      description: "Run one app action that only reads, such as fetching mail. Find the action first.",
      actionClass: "read",
      input: z.strictObject({ account: accountIn(all), action, arguments: args }),
      run: (input, { signal }) => run(input.account, input.action, input.arguments, true, signal),
    }),
  ];
  if (acting.length) tools.push(defineTool({
    name: "act_in_app",
    description: "Run one app action that sends, creates, changes or deletes something.",
    actionClass: "external",
    alwaysAsk: true,
    input: z.strictObject({ account: accountIn(acting), action, arguments: args }),
    run: (input, { signal }) => run(input.account, input.action, input.arguments, false, signal),
  }));
  return tools;
}

/**
 * Runs one app tool for the owner: on the given account, or on whichever Composio picks. It checks nothing, so callers
 * do: the host's own watches run tools they chose, and a counterpart's calls go through grantedAppTools.
 */
export async function runAppTool(key: string, slug: string, args: Record<string, unknown>,
  { account, signal }: { account?: string; signal?: AbortSignal } = {}): Promise<unknown> {
  const result = await call(key, `/tools/execute/${encodeURIComponent(toolSlugSchema.parse(slug))}`,
    z.object({ data: z.unknown(), successful: z.boolean(), error: z.string().nullish() }), {
      body: { user_id: APP_OWNER, ...(account && { connected_account_id: account }), arguments: args },
      signal, timeoutMs: RUN_MS,
    });
  if (!result.successful) throw new ToolFailed(`${slug} failed${result.error ? `: ${result.error.slice(0, 200)}` : "."}`);
  return result.data;
}

export async function disconnectApp(key: string, id: string): Promise<void> {
  await call(key, `/connected_accounts/${encodeURIComponent(slugSchema.parse(id))}`, z.unknown(), { method: "DELETE" });
}

/** The tool-router MCP server for the owner's connected apps. The key goes only to Composio's own https origin. */
export async function appsServer(key: string): Promise<HttpServer> {
  const session = await call(key, "/tool_router/session", z.object({ mcp: z.object({ url: z.url() }) }), {
    // Without this the Dual reaches only the newest account of each app. It must say which one, so mail never leaves from the wrong one.
    body: { user_id: APP_OWNER, manage_connections: { enable: false }, multi_account: { enable: true, max_accounts_per_toolkit: 10, require_explicit_selection: true } },
  });
  const url = new URL(session.mcp.url);
  if (url.origin !== new URL(API).origin || url.username || url.password) {
    throw new Error("Composio returned an unexpected MCP address.");
  }
  return { url: url.href, headers: { "x-api-key": key } };
}
