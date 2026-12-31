import { Archive, CalendarClock, ChevronRight, Download, Gauge, Inbox, MessageSquare, Monitor, Pencil, Plus, Server, Settings as SettingsIcon, SquarePen, Trash2, UserRoundCog } from "lucide-react";
import { byArea, DEFAULT_COUNTERPART_ID, type DualState, type Activity, type Conversation, type CounterpartProfile, type Inbox as InboxFeed } from "@opendual/protocol";
import type { DesktopApi, FeedState, RemoteState } from "../shared/bridge.ts";
import { endedWell, statusOf } from "@opendual/conversation";
import { Avatar } from "./identity.tsx";
import { ChatSearch } from "./chat-search.tsx";
import { shows, type View } from "./view.tsx";

const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** Whether a counterpart finished work the owner has not looked at since `seenAt`. */
export function unread(id: string, recent: InboxFeed["recent"], seenAt: number): boolean {
  return recent.some((item) => item.counterpartId === id && item.finishedAt > seenAt);
}

export function Rail({ view = "advanced", api, profiles, who, activity, recent, ended = recent, seen, conversations, selected, connection, unseen, inboxOpen, inbox, routines, switchTo, openChat, newChat, renameChat, exportChat, deleteChat, create, dual, openDual, edit, archive, settings, usage, computers, switchComputer, addComputer }: {
  /** How much is listed. What waits for the owner always is. */
  view?: View;
  api: DesktopApi;
  profiles: CounterpartProfile[];
  who: string;
  activity: Activity[];
  recent: InboxFeed["recent"];
  /** The same finished work, also in quiet hours, when `recent` is empty. */
  ended?: InboxFeed["recent"];
  /** When the owner last looked at each counterpart. */
  seen: (id: string) => number;
  conversations: Conversation[];
  selected: string | null;
  connection: FeedState;
  /** Alerts from bots the owner has not seen. */
  unseen: number;
  inboxOpen: boolean;
  inbox: () => void;
  routines: () => void;
  switchTo: (id: string) => void;
  openChat: (counterpartId: string, conversationId: string | null) => void;
  /** Starts a new chat with this bot. */
  newChat: (id: string) => void;
  renameChat: (chat: Conversation) => void;
  exportChat: (chat: Conversation) => void;
  deleteChat: (chat: Conversation) => void;
  /** Adds a bot, in this area when one is given. */
  create: (areaId?: string) => void;
  dual: DualState | null | undefined;
  /** Opens the owner's Dual, or its setup when there is none yet. */
  openDual: () => void;
  edit: (id: string) => void;
  archive: (id: string) => void;
  settings: () => void;
  /** What is left of each AI service. */
  usage: () => void;
  /** This computer and the servers saved here; absent until loaded. */
  computers?: RemoteState;
  /** Absent in a browser, which shows the one server it signed in to. */
  switchComputer?: (id: string | null) => void;
  addComputer: () => void;
}) {
  const using = computers?.servers.find(({ id }) => id === computers.active);
  const archived = profiles.filter((profile) => profile.status === "archived");
  const waiting = activity.filter((item) => item.state === "waiting");
  const current = profiles.find(({ id }) => id === who);
  const active = profiles.filter((profile) => profile.status === "active");
  const main = active.find(({ id }) => id === DEFAULT_COUNTERPART_ID);
  const [standard, advanced] = [shows(view, "standard"), shows(view, "advanced")];
  /** Below Advanced the other bots are out of sight, except one that is open or needs the owner. */
  const called = advanced ? [] : active.filter(({ id }) => id !== DEFAULT_COUNTERPART_ID && (id === who || waiting.some(({ counterpartId }) => counterpartId === id)));
  const groups = !advanced ? [] : byArea(active.filter(({ id }) => id !== DEFAULT_COUNTERPART_ID), dual?.dual);
  const row = (profile: CounterpartProfile, title?: string) => {
    const status = profile.paused ? { text: "Paused", tone: "idle" as const } : statusOf(profile.id, activity);
    const showStatus = Boolean(profile.paused) || status.tone !== "idle";
    const fresh = profile.id !== who && unread(profile.id, recent, seen(profile.id));
    return (
      <div className="counterpart-row" key={profile.id}>
        <button type="button" className="counterpart-link" aria-current={profile.id === who ? "true" : undefined} onClick={() => switchTo(profile.id)}>
          <span className="avatar-wrap"><Avatar profile={profile} size={28} state={status.tone} pleased={!profile.paused && endedWell(profile.id, ended)} />{status.tone !== "idle" && <span className={`presence presence-${status.tone}`} aria-hidden="true" />}</span>
          <span className="counterpart-text">
            <span className="counterpart-name"><strong title={profile.name}>{profile.name}</strong>
              {fresh && <span className="unread-dot" title="Finished new work"><span className="sr-only">, finished new work</span></span>}</span>
            {!showStatus && title && <span className="counterpart-status">{title}</span>}
            {showStatus && <span className={`counterpart-status status-${status.tone}`}>{status.text}</span>}
          </span>
        </button>
        {standard && <span className="row-actions">
          <button type="button" className="icon-button small-icon" aria-label={`Edit ${profile.name}`} title="Edit" onClick={() => edit(profile.id)}><Pencil aria-hidden="true" /></button>
          {profile.id !== DEFAULT_COUNTERPART_ID && <button type="button" className="icon-button small-icon" aria-label={`Archive ${profile.name}`} title="Archive"
            onClick={() => archive(profile.id)}><Archive aria-hidden="true" /></button>}
        </span>}
        <button type="button" className="icon-button small-icon row-new" aria-label={`New chat with ${profile.name}`} title={`New chat with ${profile.name}`}
          onClick={() => newChat(profile.id)}><Plus aria-hidden="true" /></button>
      </div>
    );
  };
  return (
    <aside className="sidebar" aria-label="Your Dual, bots and chats">
      {!standard && <button type="button" className="inbox-link" onClick={() => newChat(DEFAULT_COUNTERPART_ID)}><SquarePen aria-hidden="true" /><span>New chat</span></button>}
      {(standard || inboxOpen || waiting.length > 0 || unseen > 0) && <button type="button" className={`inbox-link ${waiting.length || unseen ? "inbox-link-on" : ""}`} aria-pressed={inboxOpen} aria-controls={inboxOpen ? "inbox-panel" : undefined} onClick={inbox}>
        <Inbox aria-hidden="true" /><span>Inbox</span><span className="needs-count">{waiting.length > 0 ? `${waiting.length} waiting` : unseen > 0 && `${unseen} new`}</span>
      </button>}
      {standard && <button type="button" className="inbox-link" onClick={routines}><CalendarClock aria-hidden="true" /><span>Automations</span></button>}
      {advanced && <button type="button" className="inbox-link" onClick={usage}><Gauge aria-hidden="true" /><span>Usage</span></button>}
      {standard && <ChatSearch api={api} profiles={profiles} open={openChat} />}

      <div className="sidebar-scroll">
      <div className="sidebar-label sidebar-label-row">Your Dual
        {dual && (standard || !dual.dual) && <button type="button" className="icon-button small-icon" aria-label={dual.dual ? "Change your Dual" : "Set up your Dual"} title={dual.dual ? "Change your Dual" : "Set up your Dual"}
          onClick={openDual}><UserRoundCog aria-hidden="true" /></button>}
      </div>
      {main && <div className="counterpart-list">{row(main, dual?.dual?.title)}</div>}
      {called.length > 0 && <><div className="sidebar-label">Bots</div><div className="counterpart-list">{called.map((profile) => row(profile))}</div></>}
      {groups.map(({ area, items }) => {
        const busy = items.some(({ id }) => id !== who && statusOf(id, activity).tone === "waiting");
        return <details className="area-group" key={area?.id ?? "other"} open>
          <summary><ChevronRight aria-hidden="true" /><span>{area?.name ?? (dual?.dual ? "Other bots" : "Bots")}</span>
            {busy && <span className="presence presence-waiting"><span className="sr-only">Waiting for you</span></span>}</summary>
          <div className="counterpart-list">
            {items.map((profile) => row(profile))}
            {!items.length && <p className="sidebar-empty">No bots yet</p>}
          </div>
        </details>;
      })}
      {advanced && <button type="button" className="new-chat" onClick={() => create(current?.areaId ?? undefined)}><Plus aria-hidden="true" />Add a bot</button>}
      {archived.length > 0 && (advanced || archived.some(({ id }) => id === who)) && <details className="archived-group" open={archived.some(({ id }) => id === who) || undefined}>
        <summary>Archived <span>{archived.length}</span></summary>
        {archived.map((profile) => <button type="button" key={profile.id} className="counterpart-link" aria-current={profile.id === who ? "true" : undefined}
          onClick={() => switchTo(profile.id)}>
          <Avatar profile={profile} size={24} />
          <span className="counterpart-name"><strong title={profile.name}>{profile.name}</strong></span>
        </button>)}
      </details>}

      <div className="sidebar-label">Chats with {current?.name ?? "OpenDual"}</div>
      <nav className="conversation-list" aria-label="Conversation history">
        {conversations.map((conversation) => (
          <div className="conversation-row" key={conversation.id}>
            <button type="button" className="conversation-link" aria-current={selected === conversation.id ? "page" : undefined} onClick={() => openChat(who, conversation.id)}>
              <MessageSquare className="conversation-icon" aria-hidden="true" /><span title={conversation.title}>{conversation.title}</span><time dateTime={new Date(conversation.createdAt).toISOString()}>{dateFormat.format(conversation.createdAt)}</time>
            </button>
            <span className="row-actions">
              <button type="button" className="icon-button small-icon" aria-label={`Rename ${conversation.title}`} title="Rename" onClick={() => renameChat(conversation)}><Pencil aria-hidden="true" /></button>
              <button type="button" className="icon-button small-icon" aria-label={`Save ${conversation.title} as a file`} title="Save as a file" onClick={() => exportChat(conversation)}><Download aria-hidden="true" /></button>
              <button type="button" className="icon-button small-icon" aria-label={`Delete ${conversation.title}`} title="Delete" onClick={() => deleteChat(conversation)}><Trash2 aria-hidden="true" /></button>
            </span>
          </div>
        ))}
        {!conversations.length && <p className="sidebar-empty">No chats yet</p>}
      </nav>
      </div>
      <footer className="sidebar-footer">
        {switchComputer && (advanced || using) && !!computers?.servers.length && <div className="computer-switch" role="group" aria-label="Computer">
          <button type="button" title="This computer" aria-label="This computer" aria-pressed={!using} onClick={() => switchComputer(null)}><Monitor aria-hidden="true" /></button>
          {computers.servers.map(({ id, name, target }) => <button type="button" key={id} title={`${name} (${target})`} aria-label={name}
            aria-pressed={using?.id === id} onClick={() => switchComputer(id)}><Server aria-hidden="true" /></button>)}
          <button type="button" className="computer-add" title="Add a server" aria-label="Add a server" onClick={addComputer}><Plus aria-hidden="true" /></button>
        </div>}
        <button type="button" className="settings-button" onClick={settings}><SettingsIcon aria-hidden="true" />Settings</button>
        {(standard || using || connection !== "live") && <span className="host-status" role="status"><span className={`dot ${connection === "live" ? "dot-green" : ""}`} />
          {connection === "live" ? (using ? `Connected to ${using.name}` : "Running on this computer")
            : connection === "connecting" ? (using ? `Connecting to ${using.name}` : "Starting OpenDual") : (using ? `Reconnecting to ${using.name}` : "Reconnecting to OpenDual")}
        </span>}
      </footer>
    </aside>
  );
}
