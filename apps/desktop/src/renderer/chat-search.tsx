import { useEffect, useRef, useState, type KeyboardEvent as KeyPress } from "react";
import { Search } from "lucide-react";
import { chatSearchQuerySchema, FOUND_CHATS, type CounterpartProfile, type FoundChat } from "@opendual/protocol";
import type { DesktopApi } from "../shared/bridge.ts";
import { errorText } from "../shared/model-setup.ts";
import { Avatar } from "./identity.tsx";

const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dayAndYear = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const when = (at: number) => (new Date(at).getFullYear() === new Date().getFullYear() ? day : dayAndYear).format(at);
const mac = globalThis.navigator?.platform.startsWith("Mac");

/** What came back for one search: the chats, or why there are none to show. */
type Answer = { query: string; chats: FoundChat[]; problem?: string };

/** The search field above the bots. While it has text, the chats it finds are shown instead of the bots. */
export function ChatSearch({ api, profiles, open }: {
  api: DesktopApi;
  profiles: CounterpartProfile[];
  open: (counterpartId: string, conversationId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [answer, setAnswer] = useState<Answer>();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const wanted = query.trim();

  useEffect(() => {
    setAnswer((last) => wanted ? last : undefined);
    if (!wanted) return;
    let current = true;
    const timer = setTimeout(() => void api.searchChats(wanted).then((chats) => { if (current) setAnswer({ query: wanted, chats }); })
      .catch((error: unknown) => { if (current) setAnswer({ query: wanted, chats: [], problem: errorText(error, "Could not search your chats.") }); }), 200);
    return () => { current = false; clearTimeout(timer); };
  }, [api, wanted]);

  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      if (event.key !== "k" || !(mac ? event.metaKey : event.ctrlKey) || event.defaultPrevented) return; // a bot's browser takes its own keys
      event.preventDefault();
      input.current?.select();
    };
    document.addEventListener("keydown", focus);
    return () => document.removeEventListener("keydown", focus);
  }, []);

  function choose(chat: FoundChat) {
    setQuery("");
    open(chat.counterpartId, chat.conversationId);
  }

  /** Enter opens the first chat, the arrow keys move through the chats, and Escape clears the search from anywhere in it. */
  function keys(event: KeyPress) {
    if (event.nativeEvent.isComposing) return;
    const stops: Element[] = [input.current!, ...list.current?.querySelectorAll("button") ?? []];
    const at = stops.indexOf(document.activeElement!);
    const next = stops[at + (event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0)];
    const first = answer?.query === wanted ? answer.chats[0] : undefined;
    if (event.key === "Escape" && query) {
      setQuery("");
      input.current?.focus();
    } else if (event.key === "Enter" && at === 0 && first) choose(first);
    else if (event.key.startsWith("Arrow") && next && next !== stops[at]) (next as HTMLElement).focus();
    else return;
    event.preventDefault();
  }

  return <>
    <label className="settings-search chat-search" onKeyDown={keys}><Search aria-hidden="true" />
      <input ref={input} type="search" aria-label="Search chats" aria-keyshortcuts={mac ? "Meta+K" : "Control+K"} title={`Search the chats of all your bots (${mac ? "Cmd" : "Ctrl"}+K)`} placeholder="Search chats"
        maxLength={chatSearchQuerySchema.maxLength ?? undefined} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    {wanted && <div ref={list} className="sidebar-scroll found-chats" role="region" aria-label="Found chats" onKeyDown={keys}>
      <FoundChats answer={answer} waiting={answer?.query !== wanted} profiles={profiles} open={choose} />
    </div>}
  </>;
}

/** What a search found. The last chats stay in view until the next answer. */
export function FoundChats({ answer, waiting, profiles, open }: { answer: Answer | undefined; waiting: boolean; profiles: CounterpartProfile[]; open: (chat: FoundChat) => void }) {
  const count = answer?.chats.length ?? 0;
  return <>
    <p className="sidebar-label" role="status">{waiting ? "Searching…" : answer?.problem ?? (count === FOUND_CHATS ? `First ${count} chats` : count ? `${count} ${count === 1 ? "chat" : "chats"}` : "No chat matches.")}</p>
    <div className="row-list">{answer?.chats.map((chat) => {
      const profile = profiles.find(({ id }) => id === chat.counterpartId);
      return <button type="button" key={chat.conversationId} className="inbox-row" onClick={() => open(chat)}>
        <Avatar profile={profile} size={28} />
        <span className="inbox-text"><strong title={chat.title}>{chat.title}</strong><span><time dateTime={new Date(chat.at).toISOString()}>{when(chat.at)}</time> · {profile?.name ?? "OpenDual"}</span>
          {chat.snippet.length > 0 && <span className="found-snippet">{chat.snippet.map((part, index) => index % 2 ? <mark key={index}>{part}</mark> : part)}</span>}</span>
      </button>;
    })}</div>
  </>;
}
