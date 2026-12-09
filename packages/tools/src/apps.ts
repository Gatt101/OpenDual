// Connected apps through Composio: the owner's own Composio key, browser sign-in for each app, and one tool-router
// MCP server that gives the Dual a few meta-tools (find a tool, run it) instead of every app's schemas.
import type { ActionClass } from "@opendual/protocol";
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
export interface AppConnection { id: string; app: string; status: string; alias: string | null }

const errorSchema = z.object({ error: z.object({ message: z.string() }).partial() }).partial();

async function call<T>(key: string, path: string, schema: z.ZodType<T>, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  const response = await fetch(API + path, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: { "x-api-key": key, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const detail = errorSchema.safeParse(value).data?.error?.message;
    throw new Error(response.status === 401 ? "Composio did not accept the key." : `Composio answered HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : "."}`);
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
  items: z.array(z.object({ id: z.string(), status: z.string(), alias: z.string().nullish(), toolkit: z.object({ slug: z.string() }) })),
});

export async function listConnections(key: string): Promise<AppConnection[]> {
  const params = new URLSearchParams({ user_ids: APP_OWNER, limit: "100" });
  const { items } = await call(key, `/connected_accounts?${params}`, connectionsSchema);
  return items.map((item) => ({ id: item.id, app: item.toolkit.slug, status: item.status, alias: item.alias ?? null }));
}

const slugSchema = z.string().regex(/^[a-z0-9_-]{1,64}$/i);

/** Starts a browser sign-in for one app. Returns the address to open; the connection turns ACTIVE when it finishes. */
export async function connectApp(key: string, appSlug: string): Promise<string> {
  const slug = slugSchema.parse(appSlug);
  const configs = await call(key, `/auth_configs?${new URLSearchParams({ toolkit_slug: slug, is_composio_managed: "true" })}`,
    z.object({ items: z.array(z.object({ id: z.string(), status: z.string(), toolkit: z.object({ slug: z.string() }) })) }));
  const existing = configs.items.find((item) => item.status === "ENABLED" && item.toolkit.slug === slug)?.id;
  const authConfig = existing ?? (await call(key, "/auth_configs", z.object({ auth_config: z.object({ id: z.string() }) }), {
    toolkit: { slug }, auth_config: { type: "use_composio_managed_auth" },
  })).auth_config.id;
  const link = await call(key, "/connected_accounts/link", z.object({ redirect_url: z.url() }), { auth_config_id: authConfig, user_id: APP_OWNER });
  return link.redirect_url;
}

export interface AppTool { slug: string; name: string; description: string; readOnly: boolean }

const toolSchema = z.object({
  slug: z.string(), name: z.string(), description: z.string().nullish(), tags: z.array(z.string()).nullish(),
  toolkit: z.object({ slug: z.string() }).nullish(),
});

/**
 * Composio's hints: a read-only tool that does not also create, update or delete anything, and does not reach out
 * to the open world (a tool that fetches any address or searches the web could carry data out in its arguments).
 */
function readOnly(tags: readonly string[] | null | undefined): boolean {
  return Boolean(tags?.includes("readOnlyHint"))
    && !tags!.some((tag) => tag === "createHint" || tag === "updateHint" || tag === "destructiveHint" || tag === "openWorldHint");
}

/** One app's tools, as Composio describes them. ponytail: the first 1,000 only; page with next_cursor if an app has more. */
export async function listAppTools(key: string, appSlug: string): Promise<AppTool[]> {
  const params = new URLSearchParams({ toolkit_slug: slugSchema.parse(appSlug), limit: "1000" });
  const { items } = await call(key, `/tools?${params}`, z.object({ items: z.array(toolSchema) }));
  return items.map((item) => ({ slug: item.slug, name: item.name, description: item.description ?? "", readOnly: readOnly(item.tags) }));
}

const toolSlugSchema = z.string().regex(/^[A-Z0-9_]{1,128}$/);
const rank: Record<AppToolClass, number> = { read: 0, write: 1, external: 2 };

/** How long the list of connected apps is trusted before the classifier asks Composio again. */
const CONNECTED_MS = 60_000;

/**
 * Classes a call of the router's runner by the app tools it runs: the owner's class for a tool, else read for a tool
 * Composio marks read-only in an app the owner connected, else external. The router can reach Composio's whole
 * catalog, so a tool from an app the owner never connected (and never saw in Settings) always asks. A call is as
 * cautious as its most cautious tool, and anything unexpected (an unknown slug, a failed lookup) is external, which
 * asks first by default.
 */
export function appToolClassifier(key: string, overrides: Readonly<Record<string, AppToolClass>>) {
  const known = new Map<string, Promise<{ readOnly: boolean; app: string | undefined }>>();
  let connected: { at: number; apps: Promise<Set<string>> } | undefined;
  const connectedApps = () => {
    if (!connected || Date.now() - connected.at > CONNECTED_MS) {
      const apps = listConnections(key).then((items) => new Set(items.filter((item) => item.status === "ACTIVE").map((item) => item.app)));
      apps.catch(() => { connected = undefined; });
      connected = { at: Date.now(), apps };
    }
    return connected.apps;
  };
  const classOf = async (slug: string): Promise<AppToolClass> => {
    if (Object.hasOwn(overrides, slug)) return overrides[slug]!;
    let found = known.get(slug);
    if (!found) {
      found = call(key, `/tools/${encodeURIComponent(slug)}`, toolSchema).then((tool) => ({ readOnly: readOnly(tool.tags), app: tool.toolkit?.slug }));
      // A failed lookup is not remembered, so the next call tries again.
      found.catch(() => known.delete(slug));
      known.set(slug, found);
    }
    try {
      const tool = await found;
      return tool.readOnly && tool.app !== undefined && (await connectedApps()).has(tool.app) ? "read" : "external";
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

/**
 * Runs one app tool for the owner, outside any model run: the host's own watches use it to check for new things.
 * Only the host calls it, with tools it chose, never the model.
 */
export async function runAppTool(key: string, slug: string, args: Record<string, unknown>): Promise<unknown> {
  const result = await call(key, `/tools/execute/${encodeURIComponent(toolSlugSchema.parse(slug))}`,
    z.object({ data: z.unknown(), successful: z.boolean(), error: z.string().nullish() }), { user_id: APP_OWNER, arguments: args });
  if (!result.successful) throw new Error(`${slug} failed${result.error ? `: ${result.error.slice(0, 200)}` : "."}`);
  return result.data;
}

export async function disconnectApp(key: string, id: string): Promise<void> {
  await call(key, `/connected_accounts/${encodeURIComponent(slugSchema.parse(id))}`, z.unknown(), undefined, "DELETE");
}

/** The tool-router MCP server for the owner's connected apps. The key goes only to Composio's own https origin. */
export async function appsServer(key: string): Promise<HttpServer> {
  const session = await call(key, "/tool_router/session", z.object({ mcp: z.object({ url: z.url() }) }), {
    user_id: APP_OWNER,
    manage_connections: { enable: false },
  });
  const url = new URL(session.mcp.url);
  if (url.origin !== new URL(API).origin || url.username || url.password) {
    throw new Error("Composio returned an unexpected MCP address.");
  }
  return { url: url.href, headers: { "x-api-key": key } };
}
