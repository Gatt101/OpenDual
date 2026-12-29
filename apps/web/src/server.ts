// OpenDual in a browser tab, for its owner. Serves the desktop app's own screens, signs the owner in, and runs what the
// screens ask against the host. It listens on this computer only: Tailscale Serve, the owner's own HTTPS proxy or an SSH
// tunnel carries it further. The host's token stays here; a browser only ever holds a token of its own.
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { LOOPBACK } from "@opendual/host/config";
import { prepareDataDirectory } from "@opendual/host/private-data";
import type { HostClient } from "@opendual/host-client";
import type { OwnerControls } from "@opendual/host/owner-controls";
import { hostRestarted, linkedFile, ownerService, withUnpackedZip } from "@opendual/host-client/owner-service";
import { cursorSchema, idSchema, settingsSchema } from "@opendual/protocol";
import { startedSchema } from "@opendual/protocol/controls";
import type { Presence } from "@opendual/protocol/presence";
import { attachmentDocumentKind, documentText, MAX_DOCUMENT_BYTES } from "@opendual/tools/documents";
import { z } from "zod";
import { browserName, SESSION_MS, SignIn } from "./sign-in.ts";

export const DEFAULT_WEB_PORT = 45434;
/** ponytail: a browser counts as a desktop, because an older desktop app refuses a kind it does not know. Add "web" once those are gone. */
const presence: Presence = { kind: "desktop", name: "Browser", can: ["text", "owner"] };
/** A message can carry 900,000 characters of attachments, before what JSON adds. The host has the same limit. */
const MAX_CALL_BYTES = 1_200_000;
/** Keeps a quiet stream from being closed on the way, and notices a browser that is gone. */
const BEAT_MS = 20_000;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff",
};
const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface WebOptions {
  /** The service's own private folder: which browsers are signed in. */
  dataDir: string;
  /** The built page. */
  pageDir: string;
  /** A verified client of the local host. Called per request, so a restarted host is picked up. */
  host: () => Promise<HostClient>;
  port?: number;
  /** The https:// address the owner opens, when something in front of this service carries it. Only that one is answered then, and this computer's own. */
  url?: string;
  /** When the desktop app runs this on the owner's computer: the app has that computer's keys, apps and phones, and its host. */
  desktop?: { controls: OwnerControls; restart(): Promise<unknown>; isOwnFolder(path: string): boolean };
  now?: () => number;
  beatMs?: number;
  log?: (line: string) => void;
}

/** Every file of the page, read once. A request can only name one of these, never a path. */
function readPage(directory: string): Map<string, { type: string; body: Buffer }> {
  if (!existsSync(join(directory, "web.html"))) throw new Error(`There is no page in ${directory}. Start OpenDual with pnpm web, which builds it.`);
  const files = readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const page = new Map(files.map((entry) => {
    const file = join(entry.parentPath, entry.name);
    return [`/${relative(directory, file).replaceAll("\\", "/")}`, { type: TYPES[extname(file)] ?? "application/octet-stream", body: readFileSync(file) }];
  }));
  return page.set("/", page.get("/web.html")!);
}

/** The address the browser used. Only what carries requests here can say it was HTTPS. */
function addressOf(request: IncomingMessage): URL | null {
  const secure = String(request.headers["x-forwarded-proto"] ?? "").split(",")[0]!.trim() === "https";
  return URL.parse(`${secure ? "https" : "http"}://${request.headers.host ?? ""}`);
}

const isLocal = ({ hostname }: URL) => hostname === "localhost" || hostname === LOOPBACK || hostname === "[::1]";
/** This computer's own address for the page. A cookie at plain localhost would also be sent to whatever else runs there, on any port. */
const LOCAL_NAME = "opendual.localhost";

/** Whether the page itself is asking, not another site open in the same browser. */
function fromPage(request: IncomingMessage, address: URL): boolean {
  const site = request.headers["sec-fetch-site"];
  if (site !== undefined) return site === "same-origin";
  const { origin } = request.headers;
  return origin === undefined ? request.method === "GET" : origin === address.origin;
}

async function readBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Refused(413, "That is too large to send.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson<T>(request: IncomingMessage, schema: z.ZodType<T>, maxBytes = 4_096): Promise<T> {
  if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") throw new Refused(415, "Expected a JSON request.");
  const body = (await readBody(request, maxBytes)).toString("utf8");
  try {
    return schema.parse(JSON.parse(body));
  } catch {
    throw new Refused(400, "Invalid request.");
  }
}

export async function startWeb(options: WebOptions) {
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const { desktop } = options;
  prepareDataDirectory(options.dataDir);
  const signIn = new SignIn(options.dataDir, now);
  const page = readPage(options.pageDir);
  const publicUrl = options.url === undefined ? undefined : URL.parse(options.url);
  if (publicUrl === null || (publicUrl && publicUrl.protocol !== "https:")) throw new Error("The address for browsers, OPENDUAL_WEB_URL, must start with https://.");
  /** What each signed-in browser is watching, ended when it is signed out. */
  const streams = new Map<AbortController, string>();
  let refusedAt = -Infinity;

  function signOut(id?: string): number {
    const ended = signIn.end(id);
    for (const { id: gone, name } of ended) {
      for (const [stream, browser] of streams) if (browser === gone) stream.abort();
      log(`Signed out: ${name} (${gone}).`);
    }
    return ended.length;
  }

  async function status() {
    try {
      await (await options.host()).request("/v1/settings", settingsSchema);
      return { running: true, dataFolder: "" };
    } catch (error) {
      return { running: false, dataFolder: "", error: error instanceof Error ? error.message : "It could not be reached." };
    }
  }

  /** Runs one of the owner's calls. A sign-in page it wants to open is opened by the browser that asked. */
  async function call(method: string, args: unknown[]): Promise<{ value: unknown; open?: string }> {
    let open: string | undefined;
    const calls = {
      ...ownerService({
        client: options.host, presence, controls: () => desktop?.controls ?? "your server", isOwnFolder: desktop?.isOwnFolder,
        openExternal: async (url) => { open = url; },
        restarted: (before) => hostRestarted(options.host, before),
      }),
      status,
      async restartHost() {
        if (desktop) await desktop.restart();
        else {
          const { started } = await (await options.host()).request("/v1/restart", startedSchema, {}, "POST");
          await hostRestarted(options.host, started);
        }
        return status();
      },
    };
    if (!Object.hasOwn(calls, method)) throw new Refused(404, "OpenDual cannot do that from a browser.");
    // The screens never send one. A bot that was given a shell on this computer can still run programs, so this is only one way less.
    if (method === "addMcpServer" && (args[0] as { command?: unknown } | null | undefined)?.command !== undefined) {
      throw new Refused(403, "From a browser, add MCP servers by web address.");
    }
    // OpenAI's page goes back to the computer OpenDual runs on, where no other computer's browser can follow.
    if (method === "connectChatGpt" && desktop) throw new Refused(403, "Connect ChatGPT in OpenDual on that computer. It then works here too.");
    const value = await (calls as Record<string, (...args: unknown[]) => unknown>)[method]!(...args);
    return { value, ...(open !== undefined && { open }) };
  }

  /** Sends the browser what happens in one chat, from after the last event it has. */
  async function watch(request: IncomingMessage, response: ServerResponse, url: URL, browser: string): Promise<void> {
    const conversationId = idSchema.parse(url.searchParams.get("conversation"));
    const after = cursorSchema.parse(Number(request.headers["last-event-id"] ?? url.searchParams.get("after") ?? 0));
    const controller = new AbortController();
    streams.set(controller, browser);
    response.once("close", () => controller.abort());
    let beat: ReturnType<typeof setInterval> | undefined;
    try {
      const events = await (await options.host()).events({ conversationId, after, presence }, controller.signal);
      response.writeHead(200, { "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
      response.write("retry: 1000\n\n");
      beat = setInterval(() => {
        if (signIn.list().some(({ id }) => id === browser)) response.write(":\n\n");
        else controller.abort(); // its 30 days ended while it was open
      }, options.beatMs ?? BEAT_MS);
      for await (const event of events) {
        if (!response.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`)) await once(response, "drain", { signal: controller.signal });
      }
    } catch (error) {
      if (!response.headersSent) throw error;
    } finally {
      clearInterval(beat);
      streams.delete(controller);
    }
    response.end(); // the browser connects again by itself
  }

  async function api(request: IncomingMessage, response: ServerResponse, url: URL): Promise<unknown> {
    if (!fromPage(request, url)) throw new Refused(403, "This request did not come from OpenDual's own page.");
    // The prefix makes browsers take a cookie of this name only from this name itself, over HTTPS. They still send it to
    // whatever else runs at this name on another port, so it holds half of the token. The page keeps the other half, where
    // only its own address can read it.
    const secure = url.protocol === "https:";
    const name = secure ? "__Host-opendual" : "opendual";
    const cookie = (value: string, ageMs: number) =>
      response.setHeader("Set-Cookie", `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${ageMs / 1000}${secure ? "; Secure" : ""}`);
    const route = `${request.method} ${url.pathname}`;
    // Before signing in, so the page can say where to get a code.
    if (route === "GET /api/place") return { value: desktop ? "desktop" : "server" };

    if (route === "POST /api/sign-in") {
      const { code } = await readJson(request, z.object({ code: z.string().max(100) }));
      const signed = signIn.redeem(code, browserName(request.headers["user-agent"]));
      if (!signed) {
        if (now() - refusedAt > 60_000) log("A sign-in code was refused. Others in the next minute are not listed.");
        if (now() - refusedAt > 60_000) refusedAt = now();
        throw new Refused(403, "That code is wrong, already used or too old. Make a new one.");
      }
      log(`Signed in: ${signed.browser.name} (${signed.browser.id}).`);
      const half = signed.token.length / 2;
      cookie(signed.token.slice(0, half), SESSION_MS);
      return { value: signed.token.slice(half) };
    }

    const kept = request.headers.cookie?.split(/; */).find((item) => item.startsWith(`${name}=`))?.slice(name.length + 1) ?? "";
    // An event stream cannot send a header. In a proxy's log, this half opens nothing without the cookie.
    const token = `${kept}${request.headers["x-opendual-key"] ?? url.searchParams.get("key") ?? ""}`;
    const used = signIn.use(token);
    if (!used) throw new Refused(401, "Sign in first.");
    if (used.noted) cookie(kept, SESSION_MS);
    /** For after a body has arrived, which can take minutes: the browser may have been signed out meanwhile. */
    const still = <T>(body: T): T => {
      if (!signIn.use(token)) throw new Refused(401, "Sign in first.");
      return body;
    };

    if (route === "GET /api/session") return {};
    if (route === "POST /api/sign-out") {
      const { everywhere } = still(await readJson(request, z.object({ everywhere: z.boolean() })));
      signOut(everywhere ? undefined : used.browser.id);
      cookie("", 0);
      return {};
    }
    if (route === "POST /api/call") {
      const { method, args } = still(await readJson(request, z.object({ method: z.string().max(50), args: z.array(z.unknown()).max(5) }), MAX_CALL_BYTES));
      return call(method, args);
    }
    if (route === "POST /api/document") {
      const kind = attachmentDocumentKind(url.searchParams.get("kind") ?? "");
      if (!kind) throw new Refused(400, "That kind of file cannot be read.");
      const bytes = still(await readBody(request, MAX_DOCUMENT_BYTES));
      const text = await documentText(bytes, kind);
      return { value: kind === ".zip" ? await withUnpackedZip(await options.host(), decodeURIComponent(String(request.headers["x-opendual-name"] ?? "ZIP")), bytes, text) : text };
    }
    // A POST, so the file's name is in no proxy's log.
    if (route === "POST /api/file") {
      const { link } = still(await readJson(request, z.object({ link: z.string().max(2_048) })));
      const { stream } = await linkedFile(await options.host(), link);
      response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment", "Content-Length": stream.headers["content-length"] });
      return pipeline(stream, response);
    }
    if (route === "GET /api/events") return watch(request, response, url, used.browser.id);
    throw new Refused(404, "Not found.");
  }

  const server = createServer((request, response) => {
    for (const [name, value] of Object.entries(HEADERS)) response.setHeader(name, value);
    const answer = (code: number, value: unknown) => {
      if (response.headersSent) return void response.destroy();
      // What was not read of a refused upload would otherwise be taken for the next request.
      if (!request.complete) response.setHeader("Connection", "close");
      response.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    };
    const address = addressOf(request);
    if (address?.protocol === "http:" && isLocal(address) && request.method === "GET" && request.url === "/") {
      // Browsers carry the code after the # along.
      return void response.writeHead(302, { Location: `http://${LOCAL_NAME}${address.port && `:${address.port}`}/` }).end();
    }
    if (!address || !(address.protocol === "https:" ? !publicUrl || address.host === publicUrl.host : address.hostname === LOCAL_NAME)) {
      return answer(403, { error: "Open OpenDual at its own https:// address." });
    }
    const url = URL.parse(request.url ?? "/", address);
    if (!url || url.origin !== address.origin) return answer(400, { error: "Invalid address." });
    if (url.pathname.startsWith("/api/")) {
      void api(request, response, url).then((value) => { if (value !== undefined) answer(200, value); }, (error: unknown) => {
        answer(error instanceof Refused ? error.status : 400, { error: error instanceof Error ? error.message : "That did not work." });
      });
      return;
    }
    const file = request.method === "GET" || request.method === "HEAD" ? page.get(url.pathname) : undefined;
    if (!file) return answer(404, { error: "Not found." });
    // A built file's name changes with what is in it.
    if (url.pathname.startsWith("/assets/")) response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    response.writeHead(200, { "Content-Type": file.type, "Content-Length": file.body.length }).end(request.method === "HEAD" ? undefined : file.body);
  });
  server.listen(options.port ?? DEFAULT_WEB_PORT, LOOPBACK);
  await once(server, "listening").catch((cause: NodeJS.ErrnoException) => {
    throw cause.code === "EADDRINUSE" ? new Error(`Something else is using port ${options.port ?? DEFAULT_WEB_PORT}. Stop it, or set OPENDUAL_WEB_PORT to another port.`, { cause }) : cause;
  });
  const { port } = server.address() as AddressInfo;
  const url = publicUrl?.origin ?? `http://${LOCAL_NAME}:${port}`;

  return {
    port, url,
    /** A link that signs one browser in. The code is after the #, so it is in no request and no proxy's log. */
    link() {
      const { code, expiresAt } = signIn.code();
      return { code, expiresAt, link: `${url}/#code=${code}` };
    },
    /** Ends this code, if it was not used yet. */
    cancel: (code: string) => signIn.cancel(code),
    browsers: () => signIn.list().map(({ id, name, usedAt }) => ({ id, name, usedAt })),
    /** Signs out one browser, or without an id every one. Returns how many. */
    signOut,
    async close() {
      const stopped = once(server, "close");
      server.close();
      for (const stream of streams.keys()) stream.abort();
      server.closeAllConnections();
      await stopped;
    },
  };
}

export type Web = Awaited<ReturnType<typeof startWeb>>;
