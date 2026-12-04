import { afterEach, describe, expect, it, vi } from "vitest";
import { APP_OWNER, APP_TOOL_CLASSES, appsServer, connectApp, searchApps } from "../src/apps.ts";

const calls: { method: string; url: string; body?: unknown; key: string | null }[] = [];
function stub(routes: Record<string, unknown>) {
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    calls.push({ method: init.method ?? "GET", url: url.pathname + url.search, body: init.body ? JSON.parse(String(init.body)) : undefined,
      key: new Headers(init.headers).get("x-api-key") });
    const route = `${init.method ?? "GET"} ${url.pathname.replace("/api/v3.1", "")}`;
    if (!(route in routes)) return new Response(JSON.stringify({ error: { message: "nope" } }), { status: 404 });
    return Response.json(routes[route]);
  });
}
afterEach(() => { vi.unstubAllGlobals(); calls.length = 0; });

describe("apps", () => {
  it("lists only apps that connect with browser sign-in", async () => {
    stub({ "GET /toolkits": { items: [
      { slug: "gmail", name: "Gmail", composio_managed_auth_schemes: ["OAUTH2"], meta: { description: "Mail" } },
      { slug: "hackernews", name: "Hacker News", no_auth: true },
      { slug: "custom", name: "Custom", composio_managed_auth_schemes: [] },
    ] } });
    expect(await searchApps("k", "mail")).toEqual([{ slug: "gmail", name: "Gmail", description: "Mail" }]);
    expect(calls[0]!.key).toBe("k");
  });

  it("creates a managed auth config when none exists, then a sign-in link", async () => {
    stub({
      "GET /auth_configs": { items: [{ id: "ac_old", status: "DISABLED", toolkit: { slug: "gmail" } }] },
      "POST /auth_configs": { auth_config: { id: "ac_new" } },
      "POST /connected_accounts/link": { redirect_url: "https://connect.composio.dev/link/abc" },
    });
    expect(await connectApp("k", "gmail")).toBe("https://connect.composio.dev/link/abc");
    expect(calls[1]!.body).toEqual({ toolkit: { slug: "gmail" }, auth_config: { type: "use_composio_managed_auth" } });
    expect(calls[2]!.body).toEqual({ auth_config_id: "ac_new", user_id: APP_OWNER });
    await expect(connectApp("k", "../x")).rejects.toThrow();
  });

  it("keeps connection management in Settings", async () => {
    stub({ "POST /tool_router/session": { mcp: { url: "https://backend.composio.dev/tool_router/s1/mcp" } } });
    expect(await appsServer("k")).toEqual({ url: "https://backend.composio.dev/tool_router/s1/mcp", headers: { "x-api-key": "k" } });
    expect(calls[0]!.body).toEqual({ user_id: APP_OWNER, manage_connections: { enable: false } });
    expect(Object.hasOwn(APP_TOOL_CLASSES, "COMPOSIO_MANAGE_CONNECTIONS")).toBe(false);
  });

  it.each(["https://example.com/mcp", "https://connect.composio.dev/mcp", "https://backend.composio.dev:8443/mcp"])("rejects MCP address outside the API origin: %s", async (url) => {
    stub({ "POST /tool_router/session": { mcp: { url } } });
    await expect(appsServer("k")).rejects.toThrow("unexpected MCP address");
  });

  it("explains a rejected key", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 401 }));
    await expect(searchApps("bad", "x")).rejects.toThrow("Composio did not accept the key.");
  });
});
