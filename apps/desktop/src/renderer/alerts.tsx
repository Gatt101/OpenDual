// What bots tell the owner by themselves: the card that pops up over the app, the offer to start, and each bot's setting.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { DEFAULT_COUNTERPART_ID, type Alert, type CounterpartProfile, type Proactive, type ProactiveChange, type ProactiveOverview } from "@opendual/protocol";
import type { DesktopApi } from "../shared/bridge.ts";
import { errorText } from "../shared/model-setup.ts";
import { Avatar } from "./identity.tsx";

const SHOWN = 3;
const STAYS_MS = 10_000;
/** The name in "Priya <priya@example.com>", with the address, since anyone can call themselves Priya. */
export const senderOf = (from: string) => from.replace(/^"?([^"<]*?)"?\s*<([^<>]+)>$/, (_all, name: string, address: string) => name ? `${name} (${address})` : address);
export const draftNote = ({ draft, drafted }: Pick<Alert, "draft" | "drafted">) => drafted ? "Reply drafted" : draft ? "Drafting a reply…" : undefined;

/** The alerts that just came in, over whatever the owner is doing. They are also in the Inbox. */
export function AlertCards({ alerts, profiles, open, mute, dismiss }: {
  alerts: readonly Alert[]; profiles: readonly CounterpartProfile[]; open: (alert: Alert) => void; mute: (alert: Alert) => void; dismiss: (id: string) => void;
}) {
  return <div className="alert-cards" role="status" aria-live="polite" aria-label="From your bots">
    {alerts.slice(0, SHOWN).map((alert) => <AlertCard key={alert.id} alert={alert} profile={profiles.find(({ id }) => id === alert.counterpartId)} open={open} mute={mute} dismiss={dismiss} />)}
  </div>;
}

function AlertCard({ alert, profile, open, mute, dismiss }: {
  alert: Alert; profile: CounterpartProfile | undefined; open: (alert: Alert) => void; mute: (alert: Alert) => void; dismiss: (id: string) => void;
}) {
  const card = useRef<HTMLElement>(null);
  // Leaves by itself, but only while the owner could have read it and is not about to press something on it.
  useEffect(() => {
    let left = STAYS_MS;
    const timer = setInterval(() => {
      if (!document.hasFocus() || card.current?.matches(":hover, :focus-within")) return;
      left -= 500;
      if (left <= 0) dismiss(alert.id);
    }, 500);
    return () => clearInterval(timer);
  }, [alert.id, dismiss]);
  const note = draftNote(alert);
  return <article ref={card} className="alert-card">
    <Avatar profile={profile} size={32} />
    <div className="alert-text">
      <small>{profile?.name ?? "OpenDual"}</small>
      <strong>{alert.text}</strong>
      <small title={alert.from}>From {senderOf(alert.from)}</small>
      {note && <small className="alert-note">{note}</small>}
      <div className="alert-actions">
        <button type="button" className="button button-primary" onClick={() => open(alert)}>Open</button>
        <button type="button" className="button button-line" title="Don't tell me about this sender again" onClick={() => mute(alert)}>Not important</button>
      </div>
    </div>
    <button type="button" className="icon-button" aria-label="Dismiss" onClick={() => dismiss(alert.id)}><X aria-hidden="true" /></button>
  </article>;
}

/** Asked once, when Gmail is connected and no bot was ever set to look at it. */
export function ProactiveOffer({ api, name, checked }: { api: DesktopApi; name: string; checked: number }) {
  const [offer, setOffer] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    let current = true;
    void api.proactive().then((state) => { if (current) setOffer(Boolean(state?.offer)); }).catch(() => {});
    return () => { current = false; };
  }, [api, checked]);
  if (note) return <div className="first-tip" role="status"><p>{note}</p><button type="button" className="icon-button" aria-label="Dismiss" onClick={() => setNote("")}><X aria-hidden="true" /></button></div>;
  if (!offer) return null;
  const answer = (ask: Promise<unknown>, done: string) => void ask.then(() => { setOffer(false); setNote(done); }).catch((error: unknown) => setNote(errorText(error, "Could not save this. Try again.")));
  return <div className="first-tip proactive-offer" role="note">
    <p><strong>Want {name} to watch your email?</strong> It tells you when something needs you, and drafts the reply. It never sends without asking.</p>
    <button type="button" className="quiet-button" onClick={() => answer(api.declineProactive(), "")}>Not now</button>
    <button type="button" className="button button-primary" onClick={() => {
      void api.browserNotifications?.ask().catch(() => {}); // a browser allows this only at a click
      answer(api.setProactive(DEFAULT_COUNTERPART_ID, { level: "prepare" }), `${name} looks at new email every five minutes. To say what matters to you, open its Abilities.`);
    }}>Turn on</button>
  </div>;
}

const levels: Array<{ level: Proactive["level"]; label: string; about: string }> = [
  { level: "off", label: "Off", about: "Looks at your email only when you ask." },
  { level: "tell", label: "Tell me", about: "Tells you when a new email needs you." },
  { level: "prepare", label: "Prepare", about: "Tells you, and drafts the reply. It asks before it sends anything." },
];

/** What one bot does by itself about new email. */
export function ProactiveSetting({ api, profile, server }: { api: DesktopApi; profile: CounterpartProfile; server: boolean }) {
  const [state, setState] = useState<ProactiveOverview | null>();
  const [matters, setMatters] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const id = useId();
  useEffect(() => {
    let current = true;
    void api.proactive().then((next) => { if (current) setState(next); }).catch(() => { if (current) setState(null); });
    return () => { current = false; };
  }, [api, profile.id, profile.revision]);
  const save = useCallback(async (change: ProactiveChange) => {
    setBusy(true);
    setProblem("");
    try {
      setState(await api.setProactive(profile.id, change));
      if (change.matters !== undefined) setMatters(undefined);
    } catch (error) {
      setProblem(errorText(error, "Could not save this."));
    } finally {
      setBusy(false);
    }
  }, [api, profile.id]);
  const mine = state?.bots.find(({ counterpartId }) => counterpartId === profile.id);
  if (!mine) return null; // loading, or a server from before this
  const disabled = busy || profile.status === "archived";
  const text = matters ?? mine.matters;
  return <section className="proactive" aria-labelledby={id}>
    <h4 id={id}>Proactive</h4>
    <div className="segmented" role="group" aria-labelledby={id}>
      {levels.map(({ level, label }) => <button type="button" key={level} aria-pressed={mine.level === level} disabled={disabled} onClick={() => { if (mine.level !== level) void save({ level }); }}>{label}</button>)}
    </div>
    <p className="panel-note">{levels.find(({ level }) => level === mine.level)!.about}</p>
    {!mine.ready && <p className="panel-note">{profile.id === DEFAULT_COUNTERPART_ID ? "Connect Gmail first, in Settings → Apps." : `Connect Gmail and let ${profile.name} use it below.`}</p>}
    {mine.ready && mine.problem && <p className="inline-error" role="status">{mine.problem}</p>}
    {mine.level !== "off" && <>
      <label className="proactive-matters">What matters to you?
        <textarea rows={3} maxLength={1_000} value={text} disabled={disabled} placeholder="Customers, my manager, anything with a deadline today. Not newsletters." onChange={(event) => setMatters(event.target.value)} />
      </label>
      {text.trim() !== mine.matters && <button type="button" className="button button-line" disabled={disabled} onClick={() => void save({ matters: text.trim() })}>Save</button>}
      {mine.muted.length > 0 && <details><summary>Never tells you about {mine.muted.length} {mine.muted.length === 1 ? "sender" : "senders"}</summary>
        <ul>{mine.muted.map((sender) => <li key={sender}><span>{sender}</span>
          <button type="button" className="quiet-button" aria-label={`Tell me about ${sender} again`} disabled={disabled} onClick={() => void save({ muted: mine.muted.filter((item) => item !== sender) })}>Remove</button></li>)}</ul></details>}
      <p className="panel-note">{server ? "The server looks every five minutes." : "It looks every five minutes while this computer is on and OpenDual is running."}</p>
    </>}
    {problem && <p role="alert" className="inline-error">{problem}</p>}
  </section>;
}
