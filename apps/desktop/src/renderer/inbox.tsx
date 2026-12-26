import { useState } from "react";
import { X } from "lucide-react";
import type { CounterpartProfile, Inbox } from "@opendual/protocol";
import { endingText } from "@opendual/conversation";
import { draftNote } from "./alerts.tsx";
import { Avatar } from "./identity.tsx";

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const when = (at: number) => new Date(at).toDateString() === new Date().toDateString() ? time.format(at) : day.format(at);

/** One place for what needs the owner and what finished, across every counterpart. */
export function InboxPanel({ inbox, profiles, open, close }: {
  inbox: Inbox;
  profiles: CounterpartProfile[];
  open: (counterpartId: string, conversationId: string) => void;
  close: () => void;
}) {
  const [who, setWho] = useState("");
  const mine = <T extends { counterpartId: string }>(items: T[]) => who ? items.filter((item) => item.counterpartId === who) : items;
  const waiting = mine(inbox.active.filter((item) => item.state === "waiting"));
  const working = mine(inbox.active.filter((item) => item.state === "working"));
  const alerts = mine(inbox.alerts ?? []);
  const told = new Set(alerts.map(({ runId }) => runId));
  const recent = mine(inbox.recent).filter(({ runId }) => !told.has(runId));
  const profileOf = (id: string) => profiles.find((profile) => profile.id === id);
  const row = (key: string, { counterpartId, conversationId, title }: { counterpartId: string; conversationId: string; title: string }, note: string, tone?: string) => {
    const profile = profileOf(counterpartId);
    return <button type="button" key={key} className="inbox-row" onClick={() => open(counterpartId, conversationId)}>
      <Avatar profile={profile} size={28} />
      <span className="inbox-text"><strong>{profile?.name ?? "OpenDual"}</strong><span title={title}>{title}</span></span>
      <em className={tone}>{note}</em>
    </button>;
  };

  return (
    <aside id="inbox-panel" className="profile-panel" aria-label="Inbox">
      <header className="panel-tabs">
        <h2 className="panel-title">Inbox</h2>
        <select aria-label="Show work from" value={who} onChange={(event) => setWho(event.target.value)}>
          <option value="">Everyone</option>
          {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
        </select>
        <button type="button" className="icon-button" aria-label="Close inbox" onClick={close}><X aria-hidden="true" /></button>
      </header>
      <div className="panel-body">
        <section aria-labelledby="inbox-waiting">
          <h3 id="inbox-waiting">Waiting for you</h3>
          {waiting.length > 0
            ? <div className="row-list">{waiting.map((item) => row(item.conversationId, item, "Needs approval", "status-waiting"))}</div>
            : <p className="panel-note">Nothing waiting.</p>}
        </section>
        {alerts.length > 0 && <section aria-labelledby="inbox-alerts">
          <h3 id="inbox-alerts">For you</h3>
          <div className="row-list">{alerts.map((alert) => row(alert.id, { ...alert, title: alert.text }, [draftNote(alert), when(alert.at)].filter(Boolean).join(" · "), alert.seen ? undefined : "status-working"))}</div>
        </section>}
        {working.length > 0 && <section aria-labelledby="inbox-working">
          <h3 id="inbox-working">In progress</h3>
          <div className="row-list">{working.map((item) => row(item.conversationId, item, "Working", "status-working"))}</div>
        </section>}
        <section aria-labelledby="inbox-recent">
          <h3 id="inbox-recent">Recent work</h3>
          {recent.length > 0
            ? <div className="row-list">{recent.map((item) => row(item.runId, item, `${endingText(item.outcome)} · ${when(item.finishedAt)}`,
              item.outcome === "done" || item.outcome === "stopped" ? undefined : "status-waiting"))}</div>
            : <p className="panel-note">Nothing finished yet.</p>}
        </section>
      </div>
    </aside>
  );
}
