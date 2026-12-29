import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { say, scriptedProvider } from "@opendual/core/providers/scripted";
import { startHost, type OpenDualHost } from "@opendual/host";
import { readToken } from "@opendual/host/config";
import { hostClient } from "@opendual/host-client";
import { MAX_TEXT_ATTACHMENT_CHARS, type StreamEvent } from "@opendual/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { writeWord } from "../../../packages/tools/src/documents/write-word.ts";
import { writeZip } from "../../../packages/tools/src/documents/zip.ts";
import { channels, type FeedStatus } from "../../desktop/src/shared/bridge.ts";
import { readFileAttachment, TEXT_ACCEPT } from "../../desktop/src/renderer/attachments.ts";
import { onDesktop, signedIn, signIn, webApi } from "../../desktop/src/web/api.ts";
import { KeyFile } from "../../host/src/key-file.ts";
import { command } from "../src/command.ts";
import { startWeb, type WebOptions } from "../src/server.ts";
import { browserName, SignIn } from "../src/sign-in.ts";

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); vi.unstubAllGlobals(); });

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "opendual-web-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  mkdirSync(join(root, "page", "assets"), { recursive: true });
  writeFileSync(join(root, "page", "web.html"), "<!doctype html>the page");
  writeFileSync(join(root, "page", "assets", "web-1.js"), "run()");
  writeFileSync(join(root, "secret.txt"), "not part of the page");
});

let time = 0;
async function web(extra: Partial<WebOptions> = {}) {
  const service = await startWeb({
    dataDir: join(root, "web"), pageDir: join(root, "page"), port: 0, now: () => Date.now() + time,
    host: async () => { throw new Error("OpenDual is not running on this server."); }, ...extra,
  });
  cleanup.push(() => service.close());
  return service;
}
beforeEach(() => { time = 0; });

/** A request with any headers: fetch would not let the test choose the Host or where it says it comes from. */
function ask(port: number, path: string, { method = "GET", body, headers = {} }: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }>((resolve, reject) => {
    const outbound = request({ port, host: "127.0.0.1", path, method, headers: {
      Host: `opendual.localhost:${port}`, "Sec-Fetch-Site": "same-origin", ...(body !== undefined && { "Content-Type": "application/json" }), ...headers,
    } }, (response) => {
      let text = "";
      response.on("data", (part) => { text += part; });
      response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers, text }));
    });
    outbound.on("error", reject);
    outbound.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
const cookieOf = (answer: { headers: Record<string, string | string[] | undefined> }) => String(answer.headers["set-cookie"]);
/** What a browser that got this answer to its code sends from then on: the cookie, and what the page kept. */
const signedAs = (answer: Awaited<ReturnType<typeof ask>>) => ({ Cookie: cookieOf(answer).split(";")[0]!, "X-OpenDual-Key": (JSON.parse(answer.text) as { value: string }).value });

it("signs a browser in once per code, and keeps only a hash of what it holds", () => {
  const now = () => time;
  const access = new SignIn(root, now);
  expect(access.redeem("", "Chrome")).toBeUndefined(); // before any code was made
  const first = access.code().code;
  const second = access.code().code;
  expect(second).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  expect(access.redeem(first, "Chrome")).toBeUndefined(); // a new code ends the one before
  const signed = access.redeem(` ${second.toLowerCase().replaceAll("-", " ").replaceAll("0", "o").replaceAll("1", "l")} `, "Chrome")!;
  expect(signed.token).toHaveLength(86);
  expect(access.redeem(second, "Chrome")).toBeUndefined();

  const cancelled = access.code().code;
  access.cancel("another code");
  access.cancel(cancelled);
  expect(access.redeem(cancelled, "Chrome")).toBeUndefined();

  const late = access.code().code;
  time = 10 * 60_000;
  expect(access.redeem(late, "Chrome")).toBeUndefined();

  expect(readFileSync(join(root, "browsers.json"), "utf8")).not.toContain(signed.token);
  const again = new SignIn(root, now); // the service was restarted
  expect(again.use(signed.token)?.browser.id).toBe(signed.browser.id);
  expect(again.use("x".repeat(43))).toBeUndefined();
  expect(again.end(signed.browser.id)).toHaveLength(1);
  expect(again.use(signed.token)).toBeUndefined();
  expect(new SignIn(root, now).use(signed.token)).toBeUndefined();
});

it("keeps a browser signed in while it is used, and forgets it after 30 days without", () => {
  const day = 24 * 60 * 60_000;
  const access = new SignIn(root, () => time);
  const { token } = access.redeem(access.code().code, "Chrome")!;
  expect(access.use(token)!.noted).toBe(false);
  time = 29 * day;
  expect(access.use(token)!.noted).toBe(true);
  time = 58 * day;
  expect(new SignIn(root, () => time).use(token)).toBeDefined();
  time = 88 * day + 1;
  expect(access.use(token)).toBeUndefined();
  expect(access.list()).toEqual([]);
});

it("names a browser by what it says it is", () => {
  expect(browserName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36")).toBe("Chrome on Windows");
  expect(browserName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15")).toBe("Safari on macOS");
  expect(browserName("\u001b[31mcurl")).toBe("A browser");
});

it("gives out the page's own files and nothing else, with a policy that runs only its own code", async () => {
  const { port } = await web();
  const page = await ask(port, "/");
  expect(page).toMatchObject({ status: 200, text: "<!doctype html>the page" });
  expect(page.headers["content-security-policy"]).toContain("default-src 'none'; script-src 'self'");
  expect(page.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(page.headers["cache-control"]).toBe("no-store");
  expect(await ask(port, "/assets/web-1.js")).toMatchObject({ status: 200, text: "run()" });
  for (const path of ["/../secret.txt", "/assets/../../secret.txt", "/%2e%2e/secret.txt", "/assets", "/web/browsers.json"]) {
    expect((await ask(port, path)).status, path).toBe(404);
  }
});

it("says what to do when the page was not built or the port is taken", async () => {
  await expect(web({ pageDir: join(root, "nothing") })).rejects.toThrow("Start OpenDual with pnpm web");
  const { port } = await web();
  await expect(web({ dataDir: join(root, "second"), port })).rejects.toThrow(`Something else is using port ${port}.`);
});

it("answers only over HTTPS or on the computer itself, and only at its own address", async () => {
  const { port } = await web();
  const status = async (host: string, proto?: string, at = port) => (await ask(at, "/", { headers: { Host: host, ...(proto && { "X-Forwarded-Proto": proto }) } })).status;
  // Plain localhost shares its cookies with every other port, so it only leads to the page's own name.
  for (const name of ["localhost", "127.0.0.1", "[::1]"]) {
    const there = await ask(port, "/", { headers: { Host: `${name}:${port}` } });
    expect([there.status, there.headers.location], name).toEqual([302, `http://opendual.localhost:${port}/`]);
    expect((await ask(port, "/api/sign-in", { method: "POST", body: { code: "x" }, headers: { Host: `${name}:${port}` } })).status, name).toBe(403);
  }
  expect(await status(`opendual.localhost:${port}`)).toBe(200);
  expect(await status(`x.opendual.localhost:${port}`)).toBe(403);
  expect(await status("my-server.tail1234.ts.net", "https")).toBe(200);
  expect(await status("my-server.tail1234.ts.net", "http")).toBe(403);
  expect(await status("evil.example")).toBe(403); // a name pointed at this computer
  const named = await web({ dataDir: join(root, "named"), url: "https://dual.example/" });
  expect(named.link().link).toMatch(/^https:\/\/dual\.example\/#code=/);
  expect(await status("dual.example", "https", named.port)).toBe(200);
  expect(await status("other.example", "https", named.port)).toBe(403);
  for (const url of ["http://dual.example", "dual.example"]) await expect(web({ dataDir: join(root, "plain"), url })).rejects.toThrow("OPENDUAL_WEB_URL, must start with https://");
});

it("does nothing for a browser that is not signed in, or for another site's page", async () => {
  const log: string[] = [];
  const service = await web({ log: (line) => log.push(line) });
  const { port } = service;
  const call = { method: "POST", body: { method: "settings", args: [] } };
  for (const [path, how] of [["/api/session", {}], ["/api/call", call], ["/api/document?kind=.pdf", { method: "POST", body: {} }], ["/api/events?conversation=x", {}], ["/api/sign-out", { method: "POST", body: { everywhere: true } }]] as const) {
    expect((await ask(port, path, how)).status, path).toBe(401);
  }
  const { code } = service.link();
  const signIn = (headers: Record<string, string>) => ask(port, "/api/sign-in", { method: "POST", body: { code }, headers });
  expect((await signIn({ "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  expect((await signIn({ "Sec-Fetch-Site": "same-site" })).status).toBe(403); // another name under the same domain
  expect((await signIn({ "Content-Type": "text/plain" })).status).toBe(415);
  expect((await ask(port, "/api/sign-in", { method: "POST", body: { code: "WRONG" } })).status).toBe(403);

  const signed = await signIn({ "User-Agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537" });
  expect(signed.status).toBe(200);
  expect(cookieOf(signed)).toMatch(/^opendual=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
  const mine = signedAs(signed);
  expect((await ask(port, "/api/session", { headers: mine })).status).toBe(200);
  expect((await ask(port, "/api/call", { ...call, headers: { ...mine, "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
  // Whatever runs at the same name on another port is sent the cookie too, but never what the page keeps.
  const { Cookie, "X-OpenDual-Key": key } = mine;
  const events = "/api/events?conversation=c2486a01-9465-4430-a372-265a564698de";
  for (const headers of [{ Cookie }, { "X-OpenDual-Key": key }, { Cookie, "X-OpenDual-Key": key.replace(/^./, (first) => first === "A" ? "B" : "A") }] as Record<string, string>[]) {
    expect((await ask(port, "/api/session", { headers })).status).toBe(401);
    expect((await ask(port, "/api/call", { ...call, headers })).status).toBe(401);
    expect((await ask(port, events, { headers })).status).toBe(401);
  }
  expect((await ask(port, `${events}&key=${key}`, { headers: { Cookie } })).text).toContain("not running"); // let in, as far as the host
  time = 61 * 60_000; // used again after an hour: the same half is sent back, for another 30 days
  const renewed = await ask(port, "/api/session", { headers: mine });
  expect([renewed.status, cookieOf(renewed)]).toEqual([200, cookieOf(signed)]);
  // Over HTTPS the cookie's name is a different, stricter one.
  const Host = "my-server.ts.net";
  const secure = { Host, "X-Forwarded-Proto": "https" };
  expect((await ask(port, "/api/session", { headers: { ...mine, ...secure } })).status).toBe(401);
  const overHttps = await ask(port, "/api/sign-in", { method: "POST", body: { code: service.link().code }, headers: secure });
  expect(cookieOf(overHttps)).toMatch(/^__Host-opendual=.*; Secure$/);

  for (const method of ["constructor", "toString", "__proto__", "connectRemote", "openDataFolder"]) {
    expect((await ask(port, "/api/call", { method: "POST", body: { method, args: [] }, headers: mine })).status, method).toBe(404);
  }
  const program = { method: "addMcpServer", args: [{ name: "x", command: "node -v" }] };
  expect((await ask(port, "/api/call", { method: "POST", body: program, headers: mine })).status).toBe(403);
  expect(service.browsers()).toMatchObject([{ name: "Chrome on Windows" }, { name: "A browser" }]);
  expect(command(service, "browsers")).toContain("Chrome on Windows, last used 20");
  expect(command(service, "sign-out", service.browsers()[0]!.id)).toBe("Signed out one browser.\n");
  expect((await ask(port, "/api/session", { headers: mine })).status).toBe(401);
  expect(command(service, "sign-out", "all")).toBe("Signed out one browser.\n");
  expect(command(service, "browsers")).toBe("No browser is signed in.\n");
  expect(() => command(service, "sign-out")).toThrow("Use link");
  expect(log.join("\n")).toContain("Signed in: Chrome on Windows");
  expect(log.join("\n")).not.toContain(code.replaceAll("-", ""));
  expect(log.join("\n")).not.toContain(code);
});

it("does nothing more for a browser that is signed out while its request arrives, or whose time ends while it watches", async () => {
  const events = vi.fn(async (_: unknown, signal: AbortSignal) => (async function* () { await new Promise((done) => { signal.addEventListener("abort", done); }); yield* []; })());
  const asked = vi.fn(async () => ({ started: "x" }));
  const service = await web({ beatMs: 20, host: async () => ({ events, request: asked }) as never });
  const { port } = service;
  const signIn = async () => signedAs(await ask(port, "/api/sign-in", { method: "POST", body: { code: service.link().code } }));
  const start = (path: string, method: string, mine: Record<string, string>, more = {}) => request({ port, host: "127.0.0.1", path, method,
    headers: { ...more, Host: `opendual.localhost:${port}`, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json", ...mine } });

  for (const [path, body] of [["/api/call", { method: "status", args: [] }], ["/api/sign-out", { everywhere: true }]] as const) {
    const slow = start(path, "POST", await signIn());
    const answered = new Promise<number>((resolve, reject) => { slow.on("response", (response) => { response.resume(); resolve(response.statusCode!); }); slow.on("error", reject); });
    slow.write("{");
    await ask(port, "/"); // the service has the first part by now
    service.signOut();
    const other = await signIn();
    slow.end(JSON.stringify(body).slice(1));
    expect(await answered, path).toBe(401);
    expect((await ask(port, "/api/session", { headers: other })).status).toBe(200);
  }
  expect(asked).not.toHaveBeenCalled();

  const watching = start("/api/events?conversation=c2486a01-9465-4430-a372-265a564698de&after=2", "GET", await signIn(), { "Last-Event-ID": "7" });
  const ended = new Promise((resolve, reject) => { watching.on("response", (response) => { response.resume(); response.on("end", resolve); }); watching.on("error", reject); });
  watching.end();
  // A browser that connects again asks for its first address, and says separately how far it got.
  await vi.waitFor(() => expect(events).toHaveBeenCalledWith(expect.objectContaining({ after: 7 }), expect.anything()));
  time = 31 * 24 * 60 * 60_000;
  await ended;
});

it("asks for the page's own address from a browser that does not say where a request comes from", async () => {
  const service = await web();
  const { port } = service;
  const from = (origin?: string) => new Promise<number>((resolve, reject) => {
    const outbound = request({ port, host: "127.0.0.1", path: "/api/sign-in", method: "POST",
      headers: { Host: `opendual.localhost:${port}`, "Content-Type": "application/json", ...(origin && { Origin: origin }) } }, (response) => { response.resume(); resolve(response.statusCode!); });
    outbound.on("error", reject);
    outbound.end(JSON.stringify({ code: service.link().code }));
  });
  expect(await from()).toBe(403);
  expect(await from("https://evil.example")).toBe(403);
  expect(await from(`http://opendual.localhost:${port}`)).toBe(200);
});

/** Just enough of a browser for the page's own code to run against the real service: cookies, tabs and event streams. */
function browser(url: string) {
  let cookie = "";
  // Browsers find a name under localhost by themselves. Node asks the system, which may not know it.
  const send = (path: string, { method, headers, body, signal }: RequestInit) => new Promise<Response>((resolve, reject) => {
    const { host, port } = new URL(url);
    const outbound = request({ port, host: "127.0.0.1", path, method: method ?? "GET", headers: { ...headers as Record<string, string>, Host: host }, signal: signal ?? undefined },
      (response) => resolve(new Response(Readable.toWeb(response) as never, { status: response.statusCode!, headers: response.headers as Record<string, string> })));
    outbound.on("error", reject);
    outbound.end(body instanceof ArrayBuffer ? Buffer.from(body) : body);
  });
  const go = async (path: string, init: RequestInit = {}) => {
    const response = await send(path, { ...init, headers: { ...init.headers as Record<string, string>, "Sec-Fetch-Site": "same-origin", ...(cookie && { Cookie: cookie }) } });
    const set = response.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    return response;
  };
  class Source {
    static CLOSED = 2;
    readyState = 0;
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onerror?: () => void;
    private readonly stop = new AbortController();
    constructor(path: string) { void this.run(path); }
    private async run(path: string) {
      try {
        const response = await go(path, { signal: this.stop.signal });
        if (!response.ok) throw new Error();
        this.onopen?.();
        let text = "";
        for await (const part of response.body!.pipeThrough(new TextDecoderStream() as never) as unknown as AsyncIterable<string>) {
          text += part;
          const messages = text.split("\n\n");
          text = messages.pop()!;
          for (const message of messages) {
            const data = message.split("\n").find((line) => line.startsWith("data: "));
            if (data) this.onmessage?.({ data: data.slice(6) });
          }
        }
      } catch { /* closed, or refused */ }
      if (this.stop.signal.aborted) return;
      this.readyState = Source.CLOSED;
      this.onerror?.();
    }
    close() { this.readyState = Source.CLOSED; this.stop.abort(); }
  }
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (name: string) => kept.get(name) ?? null, setItem: (name: string, value: string) => kept.set(name, value) });
  const tab = { opener: {} as unknown, close: vi.fn(), location: { replace: vi.fn() } };
  const open = vi.fn((): typeof tab | null => tab);
  vi.stubGlobal("fetch", go);
  vi.stubGlobal("EventSource", Source);
  vi.stubGlobal("location", new URL(url));
  vi.stubGlobal("window", { open });
  return { tab, open };
}

/** A host that starts again on the same port, as it does on a server. */
async function host() {
  const dataDir = join(root, "host");
  let port = 0;
  let running!: OpenDualHost;
  const start = async () => {
    running = await startHost({
      dataDir, port, provider: scriptedProvider([say("Hello from the server.")]), browser: false, allowRealApps: false,
      manage: { vault: new KeyFile(dataDir), restart: () => { restarted = running.close().then(start); } },
    });
    port = Number(new URL(running.url).port);
  };
  let restarted = start();
  await restarted;
  cleanup.push(async () => { await restarted; await running.close(); });
  return async () => hostClient(port, readToken(dataDir), "OpenDual is not running on this server.");
}

it("runs the desktop app's own screens' calls from a browser: chat live, restart, sign out", async () => {
  const service = await web({ host: await host() });
  const { tab, open } = browser(`http://opendual.localhost:${service.port}`);
  const signedOut = vi.fn();
  const api = webApi(signedOut);

  expect(await signedIn()).toBe(false);
  await expect(signIn("nope")).rejects.toThrow("That code is wrong");
  await expect(api.settings()).rejects.toThrow("Sign in again");
  expect(signedOut).toHaveBeenCalledTimes(1);
  await signIn(service.link().code);
  expect(await signedIn()).toBe(true);

  const { active, servers } = await api.remote();
  expect(servers.find(({ id }) => id === active)?.name).toBe("your server");
  expect(await api.status()).toMatchObject({ running: true });
  const chat = await api.create("From Chrome", undefined);
  expect((await api.list()).map(({ id }) => id)).toEqual([chat.id]);
  const seen: StreamEvent[] = [];
  const states: FeedStatus["state"][] = [];
  api.onEvent((event) => seen.push(event));
  api.onStatus(({ state }) => states.push(state));
  await api.watch(chat.id);
  await vi.waitFor(() => expect(states).toEqual(["connecting", "live"]));
  const run = await api.send(chat.id, "Hi");
  await vi.waitFor(() => expect(seen.some(({ data }) => data.type === "run.updated" && data.run.id === run.id && data.run.status === "finished")).toBe(true));
  expect(seen.flatMap(({ data }) => data.type === "text.delta" ? [data.delta] : []).join("")).toBe("Hello from the server.");
  expect((await api.conversation(chat.id)).messages.at(-1)).toMatchObject({ role: "assistant", text: "Hello from the server." });
  expect((await api.conversation(chat.id)).runs[0]).toMatchObject({ origin: { type: "message", presence: "desktop" } });

  expect(await api.restartHost()).toMatchObject({ running: true });
  await vi.waitFor(() => expect(states.slice(2)).toContain("live"), { timeout: 5_000 });
  const next = await api.send(chat.id, "Hi again");
  await vi.waitFor(() => expect(seen.some(({ data }) => data.type === "run.updated" && data.run.id === next.id && data.run.status === "finished")).toBe(true));
  expect(new Set(seen.map(({ seq }) => seq)).size).toBe(seen.length); // nothing twice
  expect(await api.credential("anthropic")).toMatchObject({ source: "missing" });
  expect(await api.saveKey("anthropic", "test-key")).toMatchObject({ source: "stored" });

  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("navigator", { userAgent: "A browser", clipboard: { writeText } });
  expect(await api.copyDiagnostics()).toMatchObject({ copied: true });
  writeText.mockRejectedValueOnce(new Error("Write permission denied."));
  expect(await api.copyDiagnostics()).toMatchObject({ copied: false, text: expect.stringContaining("Host: running") }); // still there to copy by hand

  const bytes = new Uint8Array(writeWord("The refund rule")).buffer;
  expect(await api.readDocument("Private name.docx", bytes)).toContain("The refund rule");
  await expect(api.readDocument("run.exe", bytes)).rejects.toThrow("cannot be read");
  expect(TEXT_ACCEPT.split(",")).toContain(".zip");
  const skillZip = new File([new Uint8Array(writeZip({
    "skill/example.ts": "export const speed = 2;",
    "skill/logo.png": "\u0000binary",
    "skill/SKILL.md": "# Motion",
  }))], "motion.ZIP");
  const attached = await readFileAttachment(skillZip, api.readDocument);
  expect(attached).toMatchObject({ attachment: { kind: "text", name: "motion.ZIP", mediaType: "text/plain" }, cut: false });
  const text = attached.attachment.kind === "text" ? attached.attachment.text : "";
  expect(text).toMatch(/^\[Unpacked in the project folder: Attachments\/motion, 3 files\./);
  expect(text.endsWith('--- File: "skill/SKILL.md" ---\n# Motion\n\n--- File: "skill/example.ts" ---\nexport const speed = 2;')).toBe(true);
  const largeZip = new File([new Uint8Array(writeZip({
    "skill/SKILL.md": "x".repeat(MAX_TEXT_ATTACHMENT_CHARS),
  }))], "large.zip");
  expect(await readFileAttachment(largeZip, api.readDocument)).toMatchObject({
    attachment: { text: expect.stringContaining("[cut: read the rest in the folder named above.]") },
    cut: false, // nothing for the owner to do: the bot has all of it in the folder
  });
  // A picture is in none of the text above, and comes back whole.
  const saved: { name: string; content: Blob }[] = [];
  const link = { href: "", download: "", click() { saved.push({ name: this.download, content: made }); } };
  let made = new Blob();
  vi.stubGlobal("document", { createElement: () => link });
  vi.spyOn(URL, "createObjectURL").mockImplementation((content) => { made = content as Blob; return "blob:x"; });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  await api.openFile("project:Attachments/motion/logo.png");
  expect([saved[0]!.name, await saved[0]!.content.text()]).toEqual(["logo.png", "\u0000binary"]);
  await expect(api.openFile("project:Attachments/gone.mp4")).rejects.toThrow("not in the project folder any more");
  await expect(api.openFile("project:..%2F..%2Ftoken")).rejects.toThrow("may not go up");
  await expect(readFileAttachment(new File(["broken"], "broken.zip"), api.readDocument)).rejects.toThrow("damaged");
  const connecting = api.connectApp("gmail");
  expect(open).toHaveBeenCalledTimes(1); // at the click, before anything is asked
  await expect(connecting).rejects.toThrow(); // no Composio key yet
  expect(tab.close).toHaveBeenCalled();
  expect(tab.location.replace).not.toHaveBeenCalled();
  open.mockReturnValueOnce(null);
  await expect(api.connectChatGpt()).rejects.toThrow("blocked");
  await expect(api.openLink("javascript:alert(1)")).rejects.toThrow("could not be opened");

  await vi.waitFor(() => expect(states.at(-1)).toBe("live"), { timeout: 5_000 });
  service.signOut(); // from the server
  await vi.waitFor(() => expect(states.at(-1)).toBe("reconnecting"));
  await expect(api.settings()).rejects.toThrow("Sign in again");
  expect(signedOut).toHaveBeenCalledTimes(2);
  await api.watch(null);
}, 30_000);

it("answers every call the screens make, but for what only a computer's own window can do", async () => {
  const service = await web();
  const { port } = service;
  const signed = await ask(port, "/api/sign-in", { method: "POST", body: { code: service.link().code } });
  const unknown: string[] = [];
  for (const method of Object.keys(channels)) {
    if ((await ask(port, "/api/call", { method: "POST", body: { method, args: [] }, headers: signedAs(signed) })).status === 404) unknown.push(method);
  }
  const inThePage = ["openLink", "chooseFolder", "watch", "remote", "readDocument", "openFile", "setTheme", "copyDiagnostics", "copyMessage", "event", "feedStatus", "ready", "notify", "openChat"];
  const hidden = ["connectRemote", "chooseSshKey", "ownSshKey", "switchComputer", "removeRemote", "openDataFolder", "openDownloads", "devices", "setDevices", "deviceCode", "cancelDeviceCode", "signOutDevice", "startsAtLogin", "setStartsAtLogin"];
  expect(unknown.toSorted()).toEqual([...inThePage, ...hidden].toSorted());
});

it("asks the desktop app about its computer's keys, apps and phones, and restarts through it", async () => {
  const credential = vi.fn(async () => ({ source: "stored", available: true }));
  const restart = vi.fn(async () => {});
  const service = await web({
    host: async () => ({ request: async (path: string) => path === "/v1/workspace" ? { path: "C:/data/workspace" } : {} }) as never,
    desktop: { controls: { credential } as never, restart, isOwnFolder: (path) => path.startsWith("C:/data") },
  });
  browser(`http://opendual.localhost:${service.port}`);
  expect(await onDesktop()).toBe(true); // before signing in
  await signIn(service.link().code);
  const api = webApi(() => {}, true);
  expect((await api.remote()).servers[0]!.name).toBe("your computer");
  expect(await api.credential("anthropic")).toMatchObject({ source: "stored" });
  expect(await api.workspace()).toMatchObject({ own: true });
  expect(await api.restartHost()).toMatchObject({ running: true });
  expect(restart).toHaveBeenCalledTimes(1);
  await expect(api.connectChatGpt()).rejects.toThrow("in OpenDual on that computer");
});
