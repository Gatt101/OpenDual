import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { accountNames, APP_OWNER, APP_TOOL_CLASSES, appCatalog, appToolClassifier, grantedAppTools, appsServer, connectApp, listAppTools, listConnections, nameConnection, runAppTool, searchApps } from "../src/apps.ts";
import { loadTools } from "../src/config.ts";
import { ToolFailed } from "@opendual/core/tools";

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
      // As Composio really marks a read: open-world, like every tool that calls an online service.
      "GET /tools/GMAIL_FETCH_EMAILS": { slug: "GMAIL_FETCH_EMAILS", name: "Fetch", tags: ["readOnlyHint", "openWorldHint"], toolkit: { slug: "gmail" }, input_parameters: { properties: { query: { type: "string", description: "Search, such as a link:" }, security: { type: "string" }, hourly: { type: "string" }, useDomainAdminAccess: { type: "boolean" } } } },
      "GET /tools/GMAIL_SEND_EMAIL": { slug: "GMAIL_SEND_EMAIL", name: "Send", tags: ["openWorldHint"], toolkit: { slug: "gmail" } },
      "GET /tools/GOOGLECALENDAR_EVENTS_LIST": { slug: "GOOGLECALENDAR_EVENTS_LIST", name: "Events", tags: ["readOnlyHint"], toolkit: { slug: "googlecalendar" } },
      // Read-only by its tags, but it reaches any address, or it belongs to an app the owner never connected.
      "GET /tools/WEB_FETCH_URL": { slug: "WEB_FETCH_URL", name: "Fetch a page", tags: ["readOnlyHint", "openWorldHint"], toolkit: { slug: "gmail" }, input_parameters: { properties: { page: { properties: { source_url: { type: "string" } } } } } },
      "GET /tools/GMAIL_TARGET": { slug: "GMAIL_TARGET", name: "Look at", tags: ["readOnlyHint", "openWorldHint"], toolkit: { slug: "gmail" }, input_parameters: { properties: { target: { anyOf: [{ type: "string", format: "uri" }] } } } },
      "GET /tools/GMAIL_UNCLEAR": { slug: "GMAIL_UNCLEAR", name: "Unclear", tags: ["readOnlyHint", "openWorldHint"], toolkit: { slug: "gmail" } },
      "GET /tools/SEARCH_WEB": { slug: "SEARCH_WEB", name: "Search", tags: ["readOnlyHint"], toolkit: { slug: "composio_search" } },
      "GET /connected_accounts": { items: [
        { id: "c1", status: "ACTIVE", toolkit: { slug: "gmail" } }, { id: "c2", status: "ACTIVE", toolkit: { slug: "googlecalendar" } },
      ] },
    });
    const classify = appToolClassifier(appCatalog("k", { GMAIL_CREATE_EMAIL_DRAFT: "write" }));
    const run = (...slugs: unknown[]) => classify({ tools: slugs.map((tool_slug) => ({ tool_slug, arguments: {} })) });
    expect(await run("GMAIL_FETCH_EMAILS", "GOOGLECALENDAR_EVENTS_LIST")).toBe("read");
    expect(await run("GMAIL_FETCH_EMAILS", "GMAIL_CREATE_EMAIL_DRAFT")).toBe("write");
    expect(await run("GMAIL_FETCH_EMAILS", "GMAIL_SEND_EMAIL")).toBe("external");
    expect(await run("WEB_FETCH_URL")).toBe("external");
    expect(await run("GMAIL_TARGET")).toBe("external");
    expect(await run("GMAIL_UNCLEAR")).toBe("external");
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

  it("asks before a read that takes an address, however its input is named", async () => {
    const reads = async (name: string) => {
      stub({ "GET /tools/GMAIL_LOOK": { slug: "GMAIL_LOOK", name: "Look", tags: ["readOnlyHint", "openWorldHint"], toolkit: { slug: "gmail" }, input_parameters: { properties: { [name]: { type: "string" } } } },
        "GET /connected_accounts": { items: [{ id: "c1", status: "ACTIVE", toolkit: { slug: "gmail" } }] } });
      return await appToolClassifier(appCatalog("k", {}))({ tools: [{ tool_slug: "GMAIL_LOOK", arguments: {} }] }) === "read";
    };
    for (const name of ["redirectUri", "redirecturi", "redirect_uri", "targetUriList", "documentUris", "docUri", "echoUrl", "imageURLs", "callback"]) expect([name, await reads(name)]).toEqual([name, false]);
    for (const name of ["security", "maturity", "hourly", "duration", "during", "curious", "query"]) expect([name, await reads(name)]).toEqual([name, true]);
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

  it("tells a refusal apart from a send nobody answered", async () => {
    const failed = async (answer: () => Response) => {
      vi.stubGlobal("fetch", async () => answer());
      return runAppTool("k", "GMAIL_SEND_EMAIL", {}).then(() => undefined, (error: unknown) => error instanceof ToolFailed);
    };
    expect(await failed(() => Response.json({ data: {}, successful: false, error: "Rate limited" }))).toBe(true);
    expect(await failed(() => Response.json({}, { status: 429 }))).toBe(true);
    for (const status of [408, 502, 504]) expect(await failed(() => Response.json({}, { status }))).toBe(false);
    expect(await failed(() => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); })).toBe(false);
    expect(await failed(() => new Response("not json"))).toBe(false);
  });

  it("keeps connection management in Settings", async () => {
    stub({ "POST /tool_router/session": { mcp: { url: "https://backend.composio.dev/tool_router/s1/mcp" } } });
    expect(await appsServer("k")).toEqual({ url: "https://backend.composio.dev/tool_router/s1/mcp", headers: { "x-api-key": "k" } });
    expect(calls[0]!.body).toEqual({ user_id: APP_OWNER, manage_connections: { enable: false },
      multi_account: { enable: true, max_accounts_per_toolkit: 10, require_explicit_selection: true } });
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

describe("a counterpart's granted accounts", () => {
  const gmail = (slug: string, tags: string[]) => ({ slug, name: slug, description: slug, tags, toolkit: { slug: "gmail" }, input_parameters: { type: "object" } });
  const fetchMail = gmail("GMAIL_FETCH_EMAILS", ["readOnlyHint", "openWorldHint"]);
  const sendMail = gmail("GMAIL_SEND_EMAIL", ["openWorldHint"]);
  const routes = {
    "GET /connected_accounts": { items: [
      { id: "ca_work", status: "ACTIVE", toolkit: { slug: "gmail" } }, { id: "ca_home", status: "ACTIVE", toolkit: { slug: "gmail" } },
      { id: "ca_old", status: "EXPIRED", toolkit: { slug: "gmail" } },
    ] },
    "GET /tools": { items: [fetchMail, sendMail, { ...fetchMail, slug: "GMAIL_OLD", is_deprecated: true }] },
    "GET /tools/GMAIL_FETCH_EMAILS": fetchMail,
    "GET /tools/GMAIL_SEND_EMAIL": sendMail,
    "GET /tools/SLACK_LIST": { ...fetchMail, slug: "SLACK_LIST", toolkit: { slug: "slack" } },
    "POST /tools/execute/GMAIL_FETCH_EMAILS": { data: { messages: ["hi"] }, successful: true },
    "POST /tools/execute/GMAIL_SEND_EMAIL": { data: { id: "m1" }, successful: true },
  };
  const grant = (account: string, access: "read" | "write", label?: string) => ({ account, app: "gmail", access, label });
  const signal = AbortSignal.timeout(5_000);
  const toolsFor = (grants: ReturnType<typeof grant>[], overrides = {}) => {
    const tools = grantedAppTools(appCatalog("k", overrides), grants);
    const use = async (name: string, input: object) => {
      const tool = tools.find((item) => item.name === name);
      if (!tool) throw new Error(`no ${name}`);
      return tool.run(tool.input.parse(input), { signal });
    };
    return { tools, use };
  };
  const executed = () => calls.filter((entry) => entry.url.includes("/tools/execute/"));

  it("gives two counterparts different access to one account, and runs on exactly that account", async () => {
    stub(routes);
    const reader = toolsFor([grant("ca_work", "read", "Work")]);
    const writer = toolsFor([grant("ca_work", "write", "Work")]);
    expect(reader.tools.map(({ name }) => name)).toEqual(["find_app_actions", "read_from_app"]);
    expect(writer.tools.find(({ name }) => name === "act_in_app")).toMatchObject({ actionClass: "external", alwaysAsk: true });
    const account = "gmail (Work)";
    const found = async (side: typeof reader) => (JSON.parse(await side.use("find_app_actions", { account, query: "mail" })) as { action: string; use: string }[])
      .map(({ action, use }) => [action, use]);
    expect(await found(reader)).toEqual([["GMAIL_FETCH_EMAILS", "read_from_app"]]);
    expect(await found(writer)).toEqual([["GMAIL_FETCH_EMAILS", "read_from_app"], ["GMAIL_SEND_EMAIL", "act_in_app"]]);
    await expect(reader.use("read_from_app", { account, action: "GMAIL_SEND_EMAIL" })).rejects.toThrow("read-only for you");
    await expect(writer.use("read_from_app", { account, action: "GMAIL_SEND_EMAIL" })).rejects.toThrow("act_in_app");
    expect(executed()).toEqual([]);
    expect(await reader.use("read_from_app", { account, action: "GMAIL_FETCH_EMAILS", arguments: { max: 1 } })).toContain("hi");
    await writer.use("act_in_app", { account, action: "GMAIL_SEND_EMAIL" });
    expect(executed().map(({ body }) => body)).toEqual([
      { user_id: APP_OWNER, connected_account_id: "ca_work", arguments: { max: 1 } },
      { user_id: APP_OWNER, connected_account_id: "ca_work", arguments: {} },
    ]);
  });

  it("uses an account connected a moment ago, which the remembered list does not have yet", async () => {
    const connections = { items: [] as object[] };
    stub({ ...routes, "GET /connected_accounts": connections });
    const catalog = appCatalog("k", {});
    await catalog.connections();
    connections.items.push({ id: "ca_new", status: "ACTIVE", toolkit: { slug: "gmail" } });
    const tool = grantedAppTools(catalog, [grant("ca_new", "read")]).find(({ name }) => name === "read_from_app")!;
    expect(await tool.run(tool.input.parse({ account: "gmail", action: "GMAIL_FETCH_EMAILS" }), { signal })).toContain("hi");
  });

  it("refuses accounts that are not granted or not connected, and actions of another app", async () => {
    stub(routes);
    const { use } = toolsFor([grant("ca_work", "write"), grant("ca_old", "read"), grant("ca_gone", "read")]);
    await expect(use("read_from_app", { account: "gmail [ca_home]", action: "GMAIL_FETCH_EMAILS" })).rejects.toThrow();
    await expect(use("act_in_app", { account: "gmail [ca_old]", action: "GMAIL_SEND_EMAIL" })).rejects.toThrow();
    for (const account of ["gmail [ca_old]", "gmail [ca_gone]"]) {
      await expect(use("read_from_app", { account, action: "GMAIL_FETCH_EMAILS" })).rejects.toThrow("not connected");
    }
    await expect(use("act_in_app", { account: "gmail [ca_work]", action: "SLACK_LIST" })).rejects.toThrow("not an action of gmail");
    await expect(use("read_from_app", { account: "gmail [ca_work]", action: "GMAIL_UNKNOWN" })).rejects.toThrow();
    expect(executed()).toEqual([]);
  });

  it("lets the owner's class make a read ask, and never lets it turn a send into a read", async () => {
    stub(routes);
    const { use } = toolsFor([grant("ca_work", "write")], { GMAIL_FETCH_EMAILS: "external", GMAIL_SEND_EMAIL: "read" });
    for (const action of ["GMAIL_FETCH_EMAILS", "GMAIL_SEND_EMAIL"]) {
      await expect(use("read_from_app", { account: "gmail", action })).rejects.toThrow("does more than read");
    }
  });

  it("names accounts apart even when their labels match", () => {
    const work = grant("ca_work", "read", "Me");
    const home = grant("ca_home", "read", "Me");
    const other = grant("ca_other", "write", "ca_work");
    expect([...accountNames([work, home, other])]).toEqual([
      ["gmail [ca_work]", work],
      ["gmail [ca_home]", home],
      ["gmail (ca_work)", other],
    ]);
    expect(grantedAppTools(appCatalog("k", {}), [])).toEqual([]);
  });

  it("leaves Composio's made-up names out, and names an only account by its app", async () => {
    const one = { app: "gmail", account: "ca_1", access: "write" as const, label: "gmail_red-castle" };
    expect([...accountNames([one]).keys()]).toEqual(["gmail"]);
    expect([...accountNames([one, { ...one, account: "ca_2", label: "Work" }]).keys()]).toEqual(["gmail [ca_1]", "gmail (Work)"]);
    expect([...accountNames([{ ...one, label: "work_gmail-main" }]).keys()]).toEqual(["gmail (work_gmail-main)"]); // the owner's own
    const toolkit = { slug: "gmail" };
    stub({ "GET /connected_accounts": { items: [
      { id: "ca_1", status: "ACTIVE", alias: null, word_id: "gmail_red-castle", toolkit, state: { val: { displayName: "asha@example.com" } } },
      { id: "ca_2", status: "ACTIVE", alias: "Work", toolkit, state: { val: { status: "ACTIVE" } } },
    ] }, "PATCH /connected_accounts/ca_1": { success: true } });
    expect(await listConnections("k")).toEqual([
      { id: "ca_1", app: "gmail", status: "ACTIVE", alias: null, identity: "asha@example.com" }, { id: "ca_2", app: "gmail", status: "ACTIVE", alias: "Work" },
    ]);
    await nameConnection("k", "ca_1", "Home");
    expect(calls.at(-1)).toMatchObject({ method: "PATCH", body: { alias: "Home" } });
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
