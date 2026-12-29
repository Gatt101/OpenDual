// Each bot's private browser: one of the browsers already on this computer, run without a window on a profile of its
// own. The bot works in it through browser-tools.ts; the owner watches it and can take over from the Computer tab.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { untilAborted } from "@opendual/core/guards";
import { BROWSER_HEIGHT, BROWSER_WIDTH, type BrowserAction, type BrowserInput, type BrowserState, type BrowserView } from "@opendual/protocol";
import type { BrowserContext, CDPSession, Dialog, Page } from "playwright-core";
import { Lesson } from "./browser-lesson.ts";
import { guardedProxy, type GuardedProxy } from "./browser-proxy.ts";
import { Replays } from "./browser-replay.ts";
import { RequestError } from "./request-error.ts";

const IDLE_MS = 30 * 60_000;
/** An owner who walked away gives control back, so the bot does not wait for good. */
const AWAY_MS = 10 * 60_000;
const UNWATCHED_MS = 5_000;
/** How long a request for a new picture waits for the page to change. */
const FRAME_WAIT_MS = 1_000;
/** The longest one step of the bot may take. A page can hang for good, and must not take the browser with it. */
const STEP_MS = 60_000;
const STOP_MS = 3_000;
/** The longest the owner's own click or address waits. The picture shows the rest. */
const ACT_MS = 8_000;
const MAX_OPEN = 4;
const MAX_TABS = 10;
const MAX_FILES = 200;

export interface BrowserOptions {
  /** The browser program. Without one, the first known browser on this computer. */
  path?: string;
  /** Whether a question about this bot's page is waiting for the owner, so the page must stay as it is. */
  needed?: (bot: string) => boolean;
  /** For tests, whose pages are on this computer. */
  allowPrivateNetwork?: boolean;
  /** On a server, the socket of its place for commands: localhost is a site one of them serves (see browser-proxy.ts). */
  sites?: string;
}

/** A browser OpenDual can drive, or undefined when this computer has none. Brave comes first: it took about a tenth less memory than Chrome. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string | undefined {
  const programs = [env.PROGRAMFILES, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter((folder) => folder !== undefined);
  const windows = ["BraveSoftware/Brave-Browser/Application/brave.exe", "Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"];
  const known = platform === "win32" ? windows.flatMap((path) => programs.map((folder) => join(folder, path)))
    : platform === "darwin" ? ["Brave Browser", "Google Chrome", "Microsoft Edge", "Chromium"].map((name) => `/Applications/${name}.app/Contents/MacOS/${name}`)
      : ["brave-browser", "google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "microsoft-edge"].map((name) => `/usr/bin/${name}`);
  return [env.OPENDUAL_BROWSER_PATH, ...known].find((path) => path && existsSync(path));
}

/** The browser gets what a program needs to start, never the keys in the host's environment. */
function browserEnvironment(): Record<string, string> {
  const needed = /^(?:path|systemroot|systemdrive|windir|comspec|temp|tmp|tmpdir|home|homedrive|homepath|userprofile|username|user|appdata|localappdata|programdata|programfiles.*|commonprogram.*|number_of_processors|processor_.*|os|lang|lc_.*|tz|xdg_.*|display|wayland_display|dbus_session_bus_address)$/i;
  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => needed.test(entry[0]) && entry[1] !== undefined));
}

/**
 * What stays off in Edge. It would sign a bot in to the Microsoft account of whoever uses this computer, and open its list
 * of downloads as a tab. Only the last such list counts, so Playwright's own follows; a test compares the two.
 */
const EDGE_OFF = [
  "msImplicitSignin", "msDownloadsHub",
  "AvoidUnnecessaryBeforeUnloadCheckSync", "DestroyProfileOnBrowserClose", "HttpsUpgrades", "HttpsFirstBalancedModeAutoEnable", "LensOverlay", "MediaRouter",
  "PaintHolding", "SuppressFullscreenFromUnfocusedView", "ThirdPartyStoragePartitioning", "AvoidCorsURLLoaderRestartOnRedirect", "TcpPortRandomizationWin",
  "OptimizationHints", "NetworkTimeServiceQuerying", "AimEnabled", "PreconnectToSearch", "msForceBrowserSignIn", "msEdgeUpdateLaunchServicesPreferredVersion",
];

/** How every browser here starts. The host closes its browsers itself; Playwright would end the whole process. */
export const launchSettings = (path: string) => ({
  args: /msedge|microsoft.edge/i.test(path) ? [`--disable-features=${EDGE_OFF.join(",")}`] : [],
  executablePath: path, headless: true, chromiumSandbox: true, env: browserEnvironment(), handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
});

/** The address as http or https, or undefined for anything else: files, scripts and the browser's own pages stay closed. */
export function webAddress(text: string): string | undefined {
  const guess = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text) ? text : /^[^\s/]+\.[^\s/]+(?:[/?#:].*)?$|^localhost\b/i.test(text) ? `${/^localhost\b/i.test(text) ? "http" : "https"}://${text}` : undefined;
  if (!guess || !URL.canParse(guess)) return undefined;
  const url = new URL(guess);
  return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password ? url.href : undefined;
}

const hostOf = (address: string) => URL.canParse(address) && /^https?:/.test(address) ? new URL(address).hostname : undefined;

export interface OpenBrowser {
  bot: string;
  context: BrowserContext;
  page: Page;
  proxy: GuardedProxy;
  usedAt: number;
  /** The run that last read the page. Another run, or the owner, may have changed it since, so only this one may act on it. */
  seenBy?: string;
  /** What the bot is doing right now, so the owner takes over after it and not in the middle. */
  step?: Promise<unknown>;
  /** Tabs that read a page on the side, and whether the next tab to open is one. */
  aside: Set<Page>;
  openingAside?: boolean;
  /** The tab in front before the newest one, for when that turns out to be a pop-up of a tab on the side. */
  before?: { page: Page; seenBy: string | undefined };
  /** What the bot's step did, in the owner's words, for the replay. */
  did?: string;
  /** Messages for the bot's next look: files that arrived, questions a page asked. */
  notes: string[];
  owner?: { since: number; done: Promise<void>; finish: () => void; visited: Set<string> };
  /** A page's question, waiting for the owner. */
  dialog?: Dialog;
  cast?: { page: Page; session: Promise<CDPSession | undefined> };
  watchedAt: number;
  frame: { seq: number; jpeg: string };
  frameWaiters: Set<() => void>;
}

/** The tabs the owner and the bot work in, without one that only reads a page on the side. */
export const tabsOf = (browser: Pick<OpenBrowser, "context" | "aside">): Page[] => browser.context.pages().filter((page) => !browser.aside.has(page));

/** Files that run no scripts, so they can pass as they are, however big. An unknown or missing type may still turn out to be a page. */
const INERT = /^(?:image\/(?!svg)|audio\/|video\/|text\/(?:plain|csv)\b|application\/(?:pdf|json|zip|octet-stream)\b)/i;

/**
 * Has the browser itself refuse new tabs from `page`, whatever its links, forms and scripts do. One that opened while
 * `page` closes would look like the bot's own tab. The request still goes through the proxy; its answer is handed over
 * again with a rule added, since Chrome ignores a rule that is only added to the headers of an answer passing by. A file
 * to save is refused: nobody wants it here, and Edge would open its list of downloads in a new tab.
 */
async function noPopups(context: BrowserContext, page: Page): Promise<void> {
  const session = await context.newCDPSession(page);
  session.on("Fetch.requestPaused", ({ requestId, responseStatusCode: status, responseStatusText, responseHeaders = [] }) => {
    const answer = async () => {
      if (status === undefined) return session.send("Fetch.continueRequest", { requestId });
      const header = (wanted: string) => responseHeaders.filter(({ name }) => name.toLowerCase() === wanted).map(({ value }) => value.trim());
      if (header("content-disposition").some((value) => /^attachment\b/i.test(value))) throw new Error("A file to save");
      const types = header("content-type");
      if ((status >= 300 && status < 400) || status === 204 || (types.length === 1 && INERT.test(types[0]!))) return session.send("Fetch.continueResponse", { requestId });
      const { body, base64Encoded } = await session.send("Fetch.getResponseBody", { requestId });
      return session.send("Fetch.fulfillRequest", {
        requestId, responseCode: status, body: base64Encoded ? body : Buffer.from(body).toString("base64"),
        responsePhrase: responseStatusText || "Unknown", // without one it refuses codes it has no name for, such as Cloudflare's 520
        // The body is already unpacked.
        responseHeaders: [...responseHeaders.filter(({ name }) => !/^(?:content-(?:encoding|length)|transfer-encoding)$/i.test(name)),
          { name: "Content-Security-Policy", value: "sandbox allow-scripts allow-same-origin allow-forms" }],
      });
    };
    void answer().catch(() => session.send("Fetch.failRequest", { requestId, errorReason: "Failed" })).catch(() => {}); // never left waiting
  });
  // A page that a site's own service worker answers would never come past here.
  await session.send("Network.enable");
  await session.send("Network.setBypassServiceWorker", { bypass: true });
  await session.send("Fetch.enable", { patterns: [{ resourceType: "Document", requestStage: "Response" }] });
}

/** The browser is in use, so a page was not read on the side. It says nothing about the page. */
export class BrowserBusy extends Error {}

export class Browsers {
  readonly path: string | undefined;
  readonly replays: Replays;
  private readonly root: string;
  private readonly allowPrivateNetwork: boolean;
  private readonly sites: string | undefined;
  private readonly needed: (bot: string) => boolean;
  private readonly closing = new Map<string, Promise<void>>();
  private launches: Promise<unknown> = Promise.resolve();
  private readonly opened = new Map<string, Promise<OpenBrowser>>();
  private readonly live = new Map<string, OpenBrowser>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly working = new Set<string>();
  /** What the owner is showing, or showed, each bot. */
  private readonly lessons = new Map<string, Lesson | undefined>();
  private readonly timer: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(root: string, options: BrowserOptions = {}) {
    this.root = root;
    this.replays = new Replays(root);
    this.path = options.path ?? findBrowser();
    this.allowPrivateNetwork = options.allowPrivateNetwork ?? false;
    this.sites = options.sites;
    this.needed = options.needed ?? (() => false);
    this.timer = setInterval(() => this.tidy(), 2_000);
    this.timer.unref();
  }

  private folder(bot: string, name: "profile" | "files"): string { return join(this.root, bot, name); }
  private lessonFile(bot: string): string { return join(this.root, bot, "lesson.json"); }

  /** What the owner showed the bot. Finished steps are also on disk, so they outlast the host until they are saved or thrown away. */
  private lessonOf(bot: string): Lesson | undefined {
    if (!this.lessons.has(bot)) {
      let steps: unknown;
      try { steps = JSON.parse(readFileSync(this.lessonFile(bot), "utf8")); } catch { /* nothing was shown */ }
      this.lessons.set(bot, Array.isArray(steps) ? Lesson.shown(steps.filter((step) => typeof step === "string")) : undefined);
    }
    return this.lessons.get(bot);
  }

  private keepLesson(bot: string, lesson: Lesson): void {
    try {
      mkdirSync(join(this.root, bot), { recursive: true });
      writeFileSync(this.lessonFile(bot), JSON.stringify(lesson.steps), { mode: 0o600 });
    } catch { /* still there until the host stops */ }
  }

  private forgetLesson(bot: string): void {
    this.lessons.set(bot, undefined);
    rmSync(this.lessonFile(bot), { force: true });
  }

  private sitesFile(bot: string): string { return join(this.root, bot, "sites.json"); }

  private savedSites(bot: string): string[] {
    try {
      const value: unknown = JSON.parse(readFileSync(this.sitesFile(bot), "utf8"));
      return Array.isArray(value) ? value.filter((site) => typeof site === "string") : [];
    } catch {
      return []; // nothing saved yet
    }
  }

  private saveSites(bot: string, sites: string[]): void {
    mkdirSync(join(this.root, bot), { recursive: true });
    writeFileSync(this.sitesFile(bot), JSON.stringify([...new Set(sites)].sort()), { mode: 0o600 });
  }

  /** One thing at a time in each browser, in the order asked. */
  serial<T>(bot: string, work: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(bot) ?? Promise.resolve()).then(async () => {
      this.working.add(bot);
      try { return await work(); } finally { this.working.delete(bot); }
    });
    this.queues.set(bot, next.catch(() => {}));
    return next;
  }

  /** Waits while the owner has control. */
  async ownerDone(bot: string, signal: AbortSignal): Promise<void> {
    for (let owner = this.live.get(bot)?.owner; owner; owner = this.live.get(bot)?.owner) {
      signal.throwIfAborted();
      await Promise.race([owner.done, new Promise((_, reject) => { signal.addEventListener("abort", () => reject(new Error("Stopped.")), { once: true }); })]);
    }
  }

  /** One step of the bot. A page that hangs, or goes on after a stop, loses its browser instead of holding up everything after it. */
  async bounded<T>(browser: OpenBrowser, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const doing = work();
    browser.step = doing.catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = () => {};
    const overdue = new Promise<"overdue">((resolve) => {
      timer = setTimeout(resolve, STEP_MS, "overdue");
      stopped = () => { clearTimeout(timer); timer = setTimeout(resolve, STOP_MS, "overdue"); };
      signal.addEventListener("abort", stopped, { once: true });
    });
    try {
      const first = await Promise.race([doing.then((value) => ({ value })), overdue]);
      if (first !== "overdue") return first.value;
      browser.step = undefined;
      // The owner took over meanwhile. The browser is theirs, so only the step ends.
      if (browser.owner) throw new Error("The page stopped answering, and the owner has control. Look at the page again.");
      await this.close(browser.bot);
      throw new Error("The page stopped answering, so the browser was closed. Open the page again.");
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stopped);
    }
  }

  async open(bot: string): Promise<OpenBrowser> {
    await this.closing.get(bot); // its profile is in use until it is gone
    const running = this.opened.get(bot);
    if (running) return running;
    // One at a time, so two that start together count each other toward the most that may be open.
    const opening = this.launches.then(() => this.launch(bot));
    this.launches = opening.catch(() => {});
    this.opened.set(bot, opening);
    opening.catch(() => { if (this.opened.get(bot) === opening) this.opened.delete(bot); });
    return opening;
  }

  private async launch(bot: string): Promise<OpenBrowser> {
    if (this.closed) throw new Error("OpenDual is closing.");
    if (!this.path) throw new Error("This computer has no browser OpenDual can use. The owner can install Brave, Google Chrome or Microsoft Edge.");
    if (this.live.size >= MAX_OPEN) {
      const idle = [...this.live.values()].filter((item) => !item.owner && !this.working.has(item.bot) && !this.needed(item.bot)).sort((left, right) => left.usedAt - right.usedAt)[0];
      if (!idle) throw new Error(`${MAX_OPEN} browsers are already in use. Try again when one is free.`);
      await this.close(idle.bot);
    }
    const { chromium } = await import("playwright-core");
    const proxy = await guardedProxy({ allowPrivateNetwork: this.allowPrivateNetwork, sites: this.sites });
    let context: BrowserContext;
    const settings = launchSettings(this.path);
    try {
      const profile = this.folder(bot, "profile");
      mkdirSync(profile, { recursive: true });
      context = await chromium.launchPersistentContext(profile, {
        ...settings, viewport: { width: BROWSER_WIDTH, height: BROWSER_HEIGHT },
        // Chromium skips a proxy for this computer's own addresses unless told not to.
        proxy: { server: proxy.url, bypass: "<-loopback>" },
        args: [...settings.args, "--webrtc-ip-handling-policy=disable_non_proxied_udp"],
      });
    } catch (cause) {
      proxy.close();
      throw new Error(process.env.OPENDUAL_VPS === "1"
        ? "The browser could not start on this server. With Docker, the owner can download compose.yaml and seccomp.json again and restart OpenDual. Without it, they can check that its browser opens there."
        : "The browser could not start. The owner can check that Brave, Chrome or Edge opens on this computer.", { cause });
    }
    context.setDefaultTimeout(10_000);
    context.setDefaultNavigationTimeout(30_000);
    const page = context.pages()[0] ?? await context.newPage();
    // A profile that was used before opens with one more empty tab.
    for (const extra of context.pages()) if (extra !== page && extra.url() === "about:blank") await extra.close().catch(() => {});
    const browser: OpenBrowser = {
      bot, context, page, proxy, usedAt: Date.now(), notes: [], watchedAt: 0, frame: { seq: 0, jpeg: "" }, frameWaiters: new Set(), aside: new Set(),
    };
    context.pages().forEach((item) => this.follow(browser, item));
    context.on("page", (item) => {
      if (browser.openingAside) { browser.openingAside = false; browser.aside.add(item); return; }
      this.follow(browser, item);
      if (tabsOf(browser).length > MAX_TABS) { void item.close().catch(() => {}); return; }
      browser.before = { page: browser.page, seenBy: browser.seenBy };
      browser.page = item; // a page opened by a click is where the work goes on
      browser.seenBy = undefined;
    });
    context.on("close", () => {
      proxy.close();
      browser.owner?.finish();
      const lesson = this.lessons.get(bot);
      if (lesson?.recording) { lesson.recording = false; this.keepLesson(bot, lesson); }
      if (this.live.get(bot) === browser) { this.live.delete(bot); this.opened.delete(bot); }
    });
    this.live.set(bot, browser);
    if (this.closed) { await context.close(); throw new Error("OpenDual is closing."); }
    return browser;
  }

  private follow(browser: OpenBrowser, page: Page): void {
    page.on("close", () => {
      if (browser.page === page) browser.page = tabsOf(browser).findLast((item) => !item.isClosed()) ?? page;
      if (browser.dialog?.page() === page) browser.dialog = undefined;
      if (!browser.aside.has(page)) browser.seenBy = undefined;
    });
    // The bot's answer to a question is always no: yes could confirm something only the owner may. The owner answers for themselves.
    page.on("dialog", (dialog) => {
      if (dialog.type() === "beforeunload") { void dialog.accept().catch(() => {}); return; } // whoever is leaving the page means to
      if (browser.owner) {
        void browser.dialog?.dismiss().catch(() => {});
        browser.dialog = dialog;
        return;
      }
      if (browser.notes.length < 20) browser.notes.push(`The page asked "${dialog.message().slice(0, 300)}" and got the answer no.`);
      void dialog.dismiss().catch(() => {});
    });
    page.on("framenavigated", (frame) => {
      const host = frame === page.mainFrame() ? hostOf(frame.url()) : undefined;
      if (host) browser.owner?.visited.add(host);
    });
    page.on("download", (download) => {
      void (async () => {
        const folder = this.folder(browser.bot, "files");
        mkdirSync(folder, { recursive: true });
        if (readdirSync(folder).length >= MAX_FILES) { await download.cancel(); browser.notes.push("A download was refused: the folder is full."); return; }
        const wanted = download.suggestedFilename().replace(/[^\p{L}\p{N} ._()-]/gu, "_").replace(/^\.+/, "").slice(-120) || "download";
        const dot = wanted.lastIndexOf(".");
        // Windows acts on these when they are opened, or even just shown, so they arrive under a name it does not act on.
        const active = /\.(?:url|scf|lnk|library-ms|searchconnector-ms|ini|exe|msi|msix|appx|appinstaller|bat|cmd|com|scr|pif|ps1|js|jse|vbs|vbe|wsf|hta|reg|cpl|jar|iso|img|vhdx?)$/i.test(wanted) ? ".download" : "";
        let name = `${wanted}${active}`;
        for (let copy = 2; existsSync(join(folder, name)); copy++) name = dot > 0 ? `${wanted.slice(0, dot)} (${copy})${wanted.slice(dot)}${active}` : `${wanted} (${copy})`;
        await download.saveAs(join(folder, name));
        browser.notes.push(`Downloaded "${name}". Read it with browser_file; the owner finds it in the Computer tab.`);
      })().catch(() => { browser.notes.push("A download did not finish."); });
    });
  }

  filesFolder(bot: string): string { return this.folder(bot, "files"); }

  async state(bot: string): Promise<BrowserState> {
    const browser = this.live.get(bot);
    let files: BrowserState["files"] = [];
    try {
      const folder = this.folder(bot, "files");
      files = readdirSync(folder).map((name) => ({ name, bytes: statSync(join(folder, name)).size }));
    } catch { /* nothing was downloaded yet */ }
    const lesson = this.lessonOf(bot);
    const base = { available: this.path !== undefined, sites: this.savedSites(bot), files, ...(lesson && { lesson: { recording: lesson.recording, steps: lesson.steps } }) };
    if (!browser) return { ...base, open: false, control: "bot", address: "", tabs: [] };
    const tabs = await Promise.all(tabsOf(browser).map(async (page) => ({
      title: (await Promise.race([page.title().catch(() => ""), new Promise<string>((resolve) => { setTimeout(resolve, 500, ""); })])).slice(0, 200) || hostOf(page.url()) || "New tab",
      active: page === browser.page,
    })));
    const address = browser.page.url();
    const { dialog } = browser;
    const kind = dialog?.type();
    return { ...base, open: true, control: browser.owner ? "owner" : "bot", address: address === "about:blank" ? "" : address, tabs,
      ...(dialog && (kind === "alert" || kind === "confirm" || kind === "prompt") && { question: { kind, site: hostOf(dialog.page()?.url() ?? "") ?? "", message: dialog.message().slice(0, 2_000), value: dialog.defaultValue().slice(0, 2_000) } }) };
  }

  /** The state and, once the page looks different from picture `after`, a new picture. Never opens a closed browser. */
  async view(bot: string, after: number): Promise<BrowserView> {
    const browser = this.live.get(bot);
    if (!browser) return this.state(bot);
    browser.watchedAt = Date.now();
    await this.cast(browser);
    if (browser.frame.seq === after || !browser.frame.jpeg) {
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); browser.frameWaiters.delete(done); resolve(); };
        const timer = setTimeout(done, FRAME_WAIT_MS);
        browser.frameWaiters.add(done);
      });
    }
    const { frame } = browser;
    return { ...await this.state(bot), ...(frame.jpeg && frame.seq !== after && { frame: { ...frame } }) };
  }

  private async cast(browser: OpenBrowser): Promise<void> {
    const { page } = browser;
    if (browser.cast?.page === page) return;
    this.uncast(browser);
    const cast: NonNullable<OpenBrowser["cast"]> = { page, session: browser.context.newCDPSession(page).catch(() => undefined) };
    browser.cast = cast;
    const session = await cast.session;
    try {
      if (!session) throw new Error("The tab closed.");
      const show = (jpeg: string) => {
        browser.frame = { seq: browser.frame.seq + 1, jpeg };
        for (const waiter of browser.frameWaiters) waiter();
      };
      session.on("Page.screencastFrame", ({ data, sessionId }) => {
        void session.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
        if (browser.cast === cast) show(data);
      });
      await session.send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: BROWSER_WIDTH, maxHeight: BROWSER_HEIGHT });
      // A page that sits still sends one picture, which can be from before it was painted. This one is painted.
      // Not waited for: a stuck page, or one asking a question, never answers. Newer pictures win over it.
      const { seq } = browser.frame;
      void session.send("Page.captureScreenshot", { format: "jpeg", quality: 60 }).then(({ data }) => {
        if (browser.cast === cast && browser.frame.seq <= seq + 1) show(data);
      }).catch(() => {});
    } catch {
      if (browser.cast === cast) browser.cast = undefined; // the tab closed meanwhile; the next view tries the one now in front
    }
  }

  /** What a page says, read in a tab of its own that closes again. The tabs the bot and the owner use stay as they are. */
  async readPage(bot: string, address: string, signal: AbortSignal): Promise<string> {
    if (this.live.get(bot)?.owner) throw new BrowserBusy("The owner is using the browser.");
    let begun = false;
    let late = false;
    const reading = this.serial(bot, async () => {
      signal.throwIfAborted();
      if (late) return ""; // whoever asked no longer waits
      begun = true;
      const running = this.live.has(bot);
      const browser = await this.open(bot);
      try {
        return await this.readAside(browser, address, AbortSignal.any([signal, AbortSignal.timeout(STEP_MS)]));
      } finally {
        // Opened only for this, and nobody went on to use it.
        if (!running && !browser.owner && browser.page.url() === "about:blank") await this.close(bot);
      }
    });
    reading.catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const busy = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { if (!begun) { late = true; reject(new BrowserBusy("The browser was busy for too long.")); } }, STEP_MS);
    });
    try {
      return await untilAborted(() => Promise.race([reading, busy]), signal);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Whatever this page does, only its own tab closes. */
  private async readAside(browser: OpenBrowser, address: string, signal: AbortSignal): Promise<string> {
    const already = new Set(browser.aside);
    browser.openingAside = true;
    const opening = browser.context.newPage().finally(() => { browser.openingAside = false; });
    const page = await untilAborted(() => opening, signal).catch((error: unknown) => {
      void opening.then((late) => late.close()).catch(() => {});
      throw error;
    });
    // The owner opened a tab in the same moment, and the two were taken for each other.
    for (const other of browser.aside) if (other !== page && !already.has(other)) { browser.aside.delete(other); this.follow(browser, other); browser.page = other; }
    browser.aside.add(page);
    page.on("close", () => browser.aside.delete(page));
    const dismiss = (popup: Page) => {
      browser.aside.add(popup);
      popup.on("popup", dismiss);
      if (browser.page === popup && browser.before) { browser.page = browser.before.page; browser.seenBy = browser.before.seenBy; }
      popup.on("close", () => browser.aside.delete(popup));
      void popup.close().catch(() => {});
    };
    page.on("popup", dismiss);
    page.on("dialog", (dialog) => void dialog.dismiss().catch(() => {}));
    page.on("download", (download) => void download.cancel().catch(() => {}));
    try {
      return await untilAborted(async () => {
        await noPopups(browser.context, page);
        const response = await page.goto(address, { waitUntil: "domcontentloaded" });
        if (response && response.status() >= 400) throw new Error(`The site answered with error ${response.status()}.`);
        await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
        return page.locator("body").innerText();
      }, signal);
    } catch (error) {
      throw new Error(error instanceof Error && error.message.startsWith("The site") ? error.message : "The page could not be opened.");
    } finally {
      void page.close().catch(() => {});
    }
  }

  private uncast(browser: OpenBrowser): void {
    void browser.cast?.session.then((session) => session?.detach()).catch(() => {});
    browser.cast = undefined;
  }

  /** What the owner does from the Computer tab. Anything on the page needs control first, so they and the bot never act at once. */
  async act(bot: string, action: BrowserAction): Promise<BrowserState> {
    if (action.type === "clear") {
      this.forgetLesson(bot);
      // Closing first ends whatever the bot is doing or waiting for, which holds the queue.
      await this.close(bot);
      await this.serial(bot, async () => {
        await this.close(bot);
        await rm(this.folder(bot, "profile"), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        this.saveSites(bot, []);
        await this.replays.clear(bot);
      });
      return this.state(bot);
    }
    if (action.type === "signOut") {
      const held = this.live.get(bot);
      if (held?.owner) await this.signOut(held, action.site); // the bot is waiting, so nothing else is under way
      else await this.serial(bot, async () => this.signOut(await this.open(bot), action.site));
      return this.state(bot);
    }
    if (action.type === "forget") {
      this.forgetLesson(bot);
      return this.state(bot);
    }
    if (action.type === "release") {
      const browser = this.live.get(bot);
      if (browser) await this.release(browser);
      return this.state(bot);
    }
    if (action.type === "take" || action.type === "teach") {
      const browser = await this.open(bot).catch((error: unknown) => { throw new RequestError(409, error instanceof Error ? error.message : "The browser could not start."); });
      if (!browser.owner) {
        let finish = () => {};
        const done = new Promise<void>((resolve) => { finish = resolve; });
        browser.owner = { since: Date.now(), done, finish, visited: new Set([hostOf(browser.page.url())].filter((host) => host !== undefined)) };
        const late = await Promise.race([browser.step, new Promise((resolve) => { setTimeout(resolve, 5_000, "late"); })]) === "late";
        // Still opening a page, which would replace whatever the owner does next.
        if (late) {
          const session = await browser.context.newCDPSession(browser.page).catch(() => undefined);
          await Promise.race([session?.send("Page.stopLoading").catch(() => {}), new Promise((resolve) => { setTimeout(resolve, 1_000); })]);
          void session?.detach().catch(() => {});
        }
        browser.seenBy = undefined;
      }
      if (action.type === "teach" && browser.owner) this.lessons.set(bot, new Lesson(browser.page.url()));
      return this.state(bot);
    }
    const browser = this.live.get(bot);
    if (!browser?.owner) throw new RequestError(409, "Take control first.");
    browser.owner.since = browser.usedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const working = this.drive(browser, action);
    working.catch(() => {});
    try {
      await Promise.race([working, new Promise((resolve) => { timer = setTimeout(resolve, ACT_MS); })]);
    } finally {
      clearTimeout(timer);
    }
    return this.state(bot);
  }

  private async drive(browser: OpenBrowser, action: BrowserAction): Promise<void> {
    const { page, owner } = browser;
    const lesson = this.lessons.get(browser.bot);
    const goal = action.type === "go" ? webAddress(action.address) ?? `https://duckduckgo.com/?q=${encodeURIComponent(action.address)}` : "";
    if (lesson?.recording && action.type !== "input") {
      const tab = action.type === "selectTab" ? tabsOf(browser)[action.tab] : undefined;
      await lesson.act(page, action, { address: goal, tab: await tab?.title().catch(() => ""), question: browser.dialog?.message() });
    }
    const quiet = () => {}; // a page that is slow or down shows as such in the picture
    switch (action.type) {
      case "go": await page.goto(goal, { waitUntil: "commit" }).catch(quiet); break;
      case "back": await page.goBack({ waitUntil: "commit" }).catch(quiet); break;
      case "forward": await page.goForward({ waitUntil: "commit" }).catch(quiet); break;
      case "reload": await page.reload({ waitUntil: "commit" }).catch(quiet); break;
      case "newTab": await browser.context.newPage(); break;
      case "selectTab": browser.page = tabsOf(browser)[action.tab] ?? page; await browser.page.bringToFront(); break;
      case "closeTab": {
        if (tabsOf(browser).length === 1) await browser.context.newPage(); // the browser closes with its last tab
        await tabsOf(browser)[action.tab]?.close();
        break;
      }
      case "input":
        for (const event of action.events) {
          await lesson?.input(page, event);
          if (browser.owner !== owner) return; // handed back while a slow page held these up
          await input(page, event);
        }
        break;
      case "answer": {
        const { dialog } = browser;
        browser.dialog = undefined;
        await (action.accept ? dialog?.accept(action.text) : dialog?.dismiss())?.catch(quiet);
        break;
      }
    }
  }

  async release(browser: OpenBrowser): Promise<void> {
    const { owner } = browser;
    if (!owner) return;
    const lesson = this.lessons.get(browser.bot);
    if (lesson?.recording) { await lesson.finish(browser.page); this.keepLesson(browser.bot, lesson); }
    const kept: string[] = [];
    for (const host of new Set([...this.savedSites(browser.bot), ...owner.visited])) {
      const cookies = await browser.context.cookies([`https://${host}`, `http://${host}`]).catch(() => []);
      if (cookies.length) kept.push(host);
    }
    if (browser.owner !== owner) return; // handed back meanwhile, and perhaps taken again
    // The list of sites is a convenience. A full disk must not leave the bot waiting.
    try { this.saveSites(browser.bot, kept); } catch { /* shown again after the next sign-in */ }
    browser.owner = undefined;
    // Only now, so that a question which follows this one goes to the bot's own answer.
    void browser.dialog?.dismiss().catch(() => {});
    browser.dialog = undefined;
    browser.seenBy = undefined;
    browser.usedAt = Date.now();
    owner.finish();
  }

  private async signOut(browser: OpenBrowser, site: string): Promise<void> {
    for (const { name, domain, path } of await browser.context.cookies([`https://${site}`, `http://${site}`])) {
      await browser.context.clearCookies({ name, domain, path });
    }
    const session = await browser.context.newCDPSession(browser.page);
    for (const origin of [`https://${site}`, `http://${site}`]) await session.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
    await session.detach();
    this.saveSites(browser.bot, this.savedSites(browser.bot).filter((item) => item !== site));
    browser.seenBy = undefined;
  }

  private tidy(): void {
    const now = Date.now();
    for (const browser of this.live.values()) {
      if (browser.cast && now - browser.watchedAt > UNWATCHED_MS) this.uncast(browser);
      if (browser.owner && now - browser.owner.since > AWAY_MS) void this.release(browser);
      if (!browser.owner && !this.working.has(browser.bot) && now - Math.max(browser.usedAt, browser.watchedAt) > IDLE_MS && !this.needed(browser.bot)) void this.close(browser.bot);
    }
  }

  /** Closes one browser. Its sign-ins stay on disk. */
  close(bot: string): Promise<void> {
    const already = this.closing.get(bot);
    if (already) return already;
    const closing = (async () => {
      const browser = await this.opened.get(bot)?.catch(() => undefined);
      if (!browser) return;
      await this.release(browser);
      await browser.context.close().catch(() => {});
    })().finally(() => { this.closing.delete(bot); });
    this.closing.set(bot, closing);
    return closing;
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    await Promise.all([...this.opened.keys()].map((bot) => this.close(bot)));
  }
}

async function input(page: Page, event: BrowserInput): Promise<void> {
  switch (event.kind) {
    case "move": return page.mouse.move(event.x, event.y);
    case "down": await page.mouse.move(event.x, event.y); return page.mouse.down({ clickCount: event.clicks ?? 1 });
    case "up": await page.mouse.move(event.x, event.y); return page.mouse.up({ clickCount: event.clicks ?? 1 });
    case "wheel": await page.mouse.move(event.x, event.y); return page.mouse.wheel(event.dx, event.dy);
    case "text": return event.text.length === 1 ? page.keyboard.type(event.text) : page.keyboard.insertText(event.text); // one key at a time reaches code boxes that listen for keys
    case "key": return page.keyboard.press(event.key).catch(() => { /* a key this browser does not know */ });
  }
}
