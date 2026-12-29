// What the screens ask when they run in a browser tab. apps/web answers, on the server OpenDual runs on.
import type { StreamEvent } from "@opendual/protocol";
import { projectFile, webLink } from "@opendual/protocol/web-link";
import { channels, type ChatPlace, type DesktopApi, type FeedStatus } from "../shared/bridge.ts";
import { chatFileName, chatMarkdown } from "../shared/export-chat.ts";
import { diagnosticsReport } from "../shared/diagnostics.ts";

const RETRY_MS = 1_000;
/** Where the page keeps its half of the sign-in. The cookie holds the other. */
const KEY = "opendual.key";
const key = () => localStorage.getItem(KEY) ?? "";

/** The one chat whose events are shown, and the last one received. */
interface Watched { id: string; after: number; source?: EventSource; retry?: ReturnType<typeof setTimeout> }

async function answerTo(path: string, init?: RequestInit): Promise<{ status: number; body: { value?: unknown; open?: string } }> {
  const headers = { ...init?.headers as Record<string, string> | undefined, "X-OpenDual-Key": key() };
  const response = await fetch(path, { ...init, headers }).catch(() => { throw new Error("OpenDual can't be reached. Check your connection."); });
  const body = await response.json().catch(() => ({})) as { value?: unknown; open?: string; error?: string };
  if (!response.ok && response.status !== 401) throw new Error(body.error ?? "OpenDual can't be reached right now.");
  return { status: response.status, body };
}

const post = (path: string, value: unknown) => answerTo(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });

/** Downloads something the page holds. */
function save(content: Blob, name: string): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(content);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000); // some browsers read a large file only after the click
}

/** Whether this browser is signed in. */
export const signedIn = async () => (await answerTo("/api/session")).status === 200;

export async function signIn(code: string): Promise<void> {
  localStorage.setItem(KEY, (await post("/api/sign-in", { code })).body.value as string);
}

/** Whether OpenDual runs in the desktop app on one of the owner's computers, rather than on a server. */
export const onDesktop = async () => (await answerTo("/api/place")).body.value === "desktop";

/** `signedOut` is called when this browser is no longer signed in, whoever ended it. */
export function webApi(signedOut: () => void, desktop = false): DesktopApi {
  async function asked(answer: ReturnType<typeof answerTo>) {
    const { status, body } = await answer;
    if (status !== 401) return body;
    signedOut();
    throw new Error("Sign in again to go on.");
  }
  async function call(method: string, args: unknown[]) {
    // JSON has no undefined: at the end it would arrive as null, which is not the same as nothing.
    while (args.length && args.at(-1) === undefined) args = args.slice(0, -1);
    return asked(post("/api/call", { method, args }));
  }
  /** Calls something that opens a sign-in page. The tab is opened at the click, because browsers block one that comes later. */
  async function callInTab(method: string, args: unknown[]): Promise<unknown> {
    const tab = window.open("", "_blank");
    if (!tab) throw new Error("Your browser blocked the sign-in page. Allow pop-ups for this address, then try again.");
    tab.opener = null; // the page it goes to must not reach this one
    try {
      const { value, open } = await call(method, args);
      const url = webLink(open);
      if (url) tab.location.replace(url);
      else tab.close();
      return value;
    } catch (error) {
      tab.close();
      throw error;
    }
  }

  const events = new Set<(event: StreamEvent) => void>();
  const states = new Set<(status: FeedStatus) => void>();
  let watched: Watched | undefined;
  const tell = (chat: Watched, state: FeedStatus["state"]) => {
    if (watched === chat) for (const listener of states) listener({ conversationId: chat.id, state });
  };
  // ponytail: one stream per tab. Without HTTP/2 (an SSH tunnel, or this computer), a browser allows six connections in
  // all, so with a chat open in six tabs nothing else gets through. Share one stream between tabs if anyone gets there.
  function connect(chat: Watched): void {
    const source = new EventSource(`/api/events?${new URLSearchParams({ conversation: chat.id, after: String(chat.after), key: key() })}`);
    chat.source = source;
    source.onopen = () => tell(chat, "live");
    source.onmessage = ({ data }: MessageEvent<string>) => {
      const event = JSON.parse(data) as StreamEvent;
      if (watched !== chat || event.seq <= chat.after) return;
      chat.after = event.seq;
      for (const listener of events) listener(event);
    };
    source.onerror = () => {
      tell(chat, "reconnecting");
      // It connects again by itself, except after a refusal, such as while OpenDual restarts.
      if (source.readyState !== EventSource.CLOSED || watched !== chat) return;
      clearTimeout(chat.retry);
      chat.retry = setTimeout(() => connect(chat), RETRY_MS);
    };
  }
  const listen = <T>(listeners: Set<T>) => (listener: T) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };

  const clicks = new Set<(chat: ChatPlace) => void>();
  // A page opened over plain http from another computer has no notifications at all.
  const notifications = !globalThis.isSecureContext || typeof Notification === "undefined" ? undefined : {
    state: () => Notification.permission === "granted" ? "on" as const : Notification.permission === "denied" ? "blocked" as const : "off" as const,
    ask: async () => { await Notification.requestPermission(); },
  };
  const everyCall = Object.fromEntries(Object.keys(channels).map((method) =>
    [method, async (...args: unknown[]) => (await call(method, args)).value])) as unknown as DesktopApi;
  const api: DesktopApi = {
    ...everyCall,
    // The one server there is: a browser cannot switch to another.
    remote: async () => ({ active: "server", servers: [{ id: "server", name: desktop ? "your computer" : "your server", target: location.host }] }),
    chooseFolder: async (path) => (await call("setFolder", [path])).value as Awaited<ReturnType<DesktopApi["chooseFolder"]>>,
    async readDocument(name, bytes) {
      // Only the kind is in the address, which a proxy may log. A ZIP is unpacked in a folder of its name.
      const kind = name.slice(name.lastIndexOf("."));
      const headers = { "X-OpenDual-Name": encodeURIComponent(name) };
      return (await asked(answerTo(`/api/document?${new URLSearchParams({ kind })}`, { method: "POST", body: bytes, headers }))).value as string;
    },
    // ponytail: the browser holds the whole file before it saves it. A one-time address would stream it, if files get that large.
    async openFile(link) {
      const response = await fetch("/api/file", { method: "POST", headers: { "Content-Type": "application/json", "X-OpenDual-Key": key() }, body: JSON.stringify({ link }) })
        .catch(() => { throw new Error("OpenDual can't be reached. Check your connection."); });
      if (response.status === 401) { signedOut(); throw new Error("Sign in again to go on."); }
      if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error ?? "The file could not be downloaded.");
      save(await response.blob().catch(() => { throw new Error("The download was cut off. Try again."); }), projectFile(link)!.split("/").at(-1)!);
    },
    async openLink(value) {
      const url = webLink(value);
      if (!url) throw new Error("That link could not be opened.");
      window.open(url, "_blank", "noopener,noreferrer");
    },
    connectApp: (slug) => callInTab("connectApp", [slug]) as ReturnType<DesktopApi["connectApp"]>,
    connectChatGpt: () => callInTab("connectChatGpt", []) as ReturnType<DesktopApi["connectChatGpt"]>,
    copyMessage: async (text) => navigator.clipboard.writeText(text),
    /** A browser has no save window, so the chat is downloaded. */
    async exportChat(id) {
      const { chat, bot, state } = (await call("exportChat", [id])).value as { chat: Parameters<typeof chatMarkdown>[0]; bot: string; state: Parameters<typeof chatMarkdown>[2] };
      save(new Blob([chatMarkdown(chat, bot, state)], { type: "text/markdown" }), chatFileName(chat.title));
    },
    async copyDiagnostics() {
      const host = await api.status();
      const settings = host.running ? await api.settings().catch(() => undefined) : undefined;
      const [credential, apps, phone] = await Promise.all([
        settings && settings.provider !== "codex" ? api.credential(settings.provider, settings.baseUrl).catch(() => undefined) : undefined,
        api.apps().catch(() => undefined),
        api.phone().catch(() => undefined),
      ]);
      const text = diagnosticsReport({ version: "in a browser", runtime: navigator.userAgent, os: desktop ? "the desktop app" : "a server", home: "", host, settings, credential, apps, phone });
      return { text, copied: await api.copyMessage(text).then(() => true, () => false) };
    },
    async watch(id) {
      if (watched?.id === id) return;
      clearTimeout(watched?.retry);
      watched?.source?.close();
      watched = id === null ? undefined : { id, after: 0 };
      if (!watched) return;
      tell(watched, "connecting");
      connect(watched);
    },
    onEvent: listen(events),
    onStatus: listen(states),
    startsAtLogin: undefined, setStartsAtLogin: undefined, // the desktop app's own
    // ponytail: only while a tab is open. Web Push reaches a closed one, through the browser maker's servers.
    async notify({ title, body, ...chat }) {
      if (document.hasFocus() || notifications?.state() !== "on") return;
      const notification = new Notification(title, { body, tag: chat.conversationId }); // the same tag replaces that chat's last one
      notification.onclick = () => {
        window.focus();
        notification.close();
        for (const listener of clicks) listener(chat);
      };
    },
    browserNotifications: notifications,
    onOpenChat: listen(clicks),
    setTheme: async () => {}, // the page changed already, and there is no window around it
    ready: () => {},
    onDesktop: desktop,
    async signOut(everywhere) {
      await asked(post("/api/sign-out", { everywhere }));
      signedOut();
    },
  };
  return api;
}
