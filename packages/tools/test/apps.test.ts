import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { APP_OWNER, APP_TOOL_CLASSES, appToolClassifier, appsServer, connectApp, listAppTools, runAppTool, searchApps } from "../src/apps.ts";
import { loadTools } from "../src/config.ts";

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

  it("lists an app's tools, marking reads by Composio's hints", async () => {
    stub({ "GET /tools": { items: [
      { slug: "GMAIL_FETCH_EMAILS", name: "Fetch emails", description: "List mail", tags: ["readOnlyHint"] },
      { slug: "GMAIL_CREATE_EMAIL_DRAFT", name: "Create draft", tags: ["createHint"] },
      { slug: "GMAIL_ODD", name: "Odd", tags: ["readOnlyHint", "destructiveHint"] },
    ] } });
    expect(await listAppTools("k", "gmail")).toEqual([
      { slug: "GMAIL_FETCH_EMAILS", name: "Fetch emails", description: "List mail", readOnly: true },
      { slug: "GMAIL_CREATE_EMAIL_DRAFT", name: "Create draft", description: "", readOnly: false },
      { slug: "GMAIL_ODD", name: "Odd", description: "", readOnly: false },
    ]);
    expect(calls[0]!.url).toBe("/api/v3.1/tools?toolkit_slug=gmail&limit=1000");
  });

  it("classes a run of app tools by its most cautious tool, the owner's classes first", async () => {
    stub({
      "GET /tools/GMAIL_FETCH_EMAILS": { slug: "GMAIL_FETCH_EMAILS", name: "Fetch", tags: ["readOnlyHint"], toolkit: { slug: "gmail" } },
      "GET /tools/GMAIL_SEND_EMAIL": { slug: "GMAIL_SEND_EMAIL", name: "Send", tags: ["openWorldHint"], toolkit: { slug: "gmail" } },
      "GET /tools/GOOGLECALENDAR_EVENTS_LIST": { slug: "GOOGLECALENDAR_EVENTS_LIST", name: "Events", tags: ["readOnlyHint"], toolkit: { slug: "googlecalendar" } },
      // Read-only by its tags, but it reaches any address, or it belongs to an app the owner never connected.
      "GET /tools/WEB_FETCH_URL": { slug: "WEB_FETCH_URL", name: "Fetch a page", tags: ["readOnlyHint", "openWorldHint"], toolkit: { slug: "gmail" } },
      "GET /tools/SEARCH_WEB": { slug: "SEARCH_WEB", name: "Search", tags: ["readOnlyHint"], toolkit: { slug: "composio_search" } },
      "GET /connected_accounts": { items: [
        { id: "c1", status: "ACTIVE", toolkit: { slug: "gmail" } }, { id: "c2", status: "ACTIVE", toolkit: { slug: "googlecalendar" } },
      ] },
    });
    const classify = appToolClassifier("k", { GMAIL_CREATE_EMAIL_DRAFT: "write" });
    const run = (...slugs: unknown[]) => classify({ tools: slugs.map((tool_slug) => ({ tool_slug, arguments: {} })) });
    expect(await run("GMAIL_FETCH_EMAILS", "GOOGLECALENDAR_EVENTS_LIST")).toBe("read");
    expect(await run("GMAIL_FETCH_EMAILS", "GMAIL_CREATE_EMAIL_DRAFT")).toBe("write");
    expect(await run("GMAIL_FETCH_EMAILS", "GMAIL_SEND_EMAIL")).toBe("external");
    expect(await run("WEB_FETCH_URL")).toBe("external");
    expect(await run("SEARCH_WEB")).toBe("external");
    // Unknown to Composio, not a slug at all, or nothing to run: all external, which asks first.
    expect(await run("GMAIL_MISSING")).toBe("external");
    expect(await run("../tools")).toBe("external");
    expect(await classify({ tools: [] })).toBe("external");
    expect(await classify(null)).toBe("external");
    // Each tool is looked up once; the owner's class needs no lookup.
    await run("GMAIL_FETCH_EMAILS");
    expect(calls.filter((entry) => entry.url === "/api/v3.1/tools/GMAIL_FETCH_EMAILS")).toHaveLength(1);
    expect(calls.some((entry) => entry.url.includes("GMAIL_CREATE_EMAIL_DRAFT"))).toBe(false);
  });

  it("runs one app tool for the owner, and reports a failed run", async () => {
    stub({
      "POST /tools/execute/GMAIL_FETCH_EMAILS": { data: { messages: [] }, successful: true, error: null },
      "POST /tools/execute/GMAIL_BROKEN": { data: {}, successful: false, error: "Not connected" },
    });
    expect(await runAppTool("k", "GMAIL_FETCH_EMAILS", { max_results: 5 })).toEqual({ messages: [] });
    expect(calls[0]!.body).toEqual({ user_id: APP_OWNER, arguments: { max_results: 5 } });
    await expect(runAppTool("k", "GMAIL_BROKEN", {})).rejects.toThrow("GMAIL_BROKEN failed: Not connected");
    await expect(runAppTool("k", "../tools", {})).rejects.toThrow();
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

describe("connected apps in the tool set", () => {
  it("classes each run of app tools, with the owner's classes from tools.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "opendual-apps-"));
    writeFileSync(join(dir, "tools.json"), JSON.stringify({ apps: { tools: { GMAIL_SEND_EMAIL: "write" } } }));
    const mcp = "https://backend.composio.dev/tool_router/s1/mcp";
    const schema = { type: "object", properties: { tools: { type: "array" } } };
    vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/tool_router/session")) return Response.json({ mcp: { url: mcp } });
      if (url.endsWith("/tools/GMAIL_FETCH_EMAILS")) return Response.json({ slug: "GMAIL_FETCH_EMAILS", name: "Fetch", tags: ["readOnlyHint"], toolkit: { slug: "gmail" } });
      if (url.includes("/connected_accounts?")) return Response.json({ items: [{ id: "c1", status: "ACTIVE", toolkit: { slug: "gmail" } }] });
      if (url === mcp) {
        const message = JSON.parse(String(init.body)) as { id?: number; method: string };
        if (message.id === undefined) return new Response(null, { status: 202 });
        const result = message.method === "initialize" ? { protocolVersion: "2025-11-25", capabilities: {} }
          : { tools: [{ name: "COMPOSIO_MULTI_EXECUTE_TOOL", inputSchema: schema }, { name: "COMPOSIO_SEARCH_TOOLS", inputSchema: schema }] };
        return Response.json({ jsonrpc: "2.0", id: message.id, result });
      }
      return new Response("{}", { status: 404 });
    });
    const loaded = await loadTools(dir, { composioKey: "k" });
    try {
      const runner = loaded.tools.find((tool) => tool.name === "apps__COMPOSIO_MULTI_EXECUTE_TOOL")!;
      const signal = AbortSignal.timeout(1_000);
      const classOf = (tool_slug: string) => runner.classify!({ tools: [{ tool_slug, arguments: {} }] }, { signal });
      expect(await classOf("GMAIL_FETCH_EMAILS")).toBe("read");
      expect(await classOf("GMAIL_SEND_EMAIL")).toBe("write");
      expect(loaded.tools.find((tool) => tool.name === "apps__COMPOSIO_SEARCH_TOOLS")?.classify).toBeUndefined();
    } finally {
      await loaded.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
