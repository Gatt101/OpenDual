import { useEffect, useState, type CSSProperties } from "react";
import { SkeletonRows } from "./skeleton.tsx";
import { Activity, Archive, Blocks, Brain, Maximize2, Minimize2, Monitor, Pencil, Plug, RotateCcw, UserRound, X } from "lucide-react";
import { DEFAULT_COUNTERPART_ID, type Conversation, type CounterpartProfile, type Dual, type SavedFact, type Settings, type UpdateCounterpart, type Usage } from "@opendual/protocol";
import type { Thread } from "@opendual/conversation";
import type { DesktopApi } from "../shared/bridge.ts";
import { errorText } from "../shared/model-setup.ts";
import { Audit } from "./audit.tsx";
import { Ability, AbilityPicker, grantsOf, type Grants } from "./abilities.tsx";
import { ProactiveSetting } from "./alerts.tsx";
import { Computer } from "./computer.tsx";
import { colorOf, usageText } from "@opendual/conversation";
import { Avatar, type AvatarState } from "./identity.tsx";
import { Timeline } from "./timeline.tsx";

export type Tab = "profile" | "abilities" | "computer" | "activity" | "memory";
const tabs = [
  { id: "profile", name: "Profile", icon: UserRound }, { id: "abilities", name: "Abilities", icon: Blocks }, { id: "computer", name: "Computer", icon: Monitor },
  { id: "activity", name: "Activity", icon: Activity }, { id: "memory", name: "Memory", icon: Brain },
] as const;

/** The model a chat runs on: its own, else the counterpart's, else the owner's default. */
export function modelOf(profile: CounterpartProfile | undefined, settings: Settings | undefined, chat?: Conversation): string {
  const id = chat?.model?.modelId ?? (profile?.model.kind === "configured" ? profile.model.modelId : settings?.model ?? "Default model");
  return id === "default" ? "ChatGPT" : id;
}

export function ProfilePanel({ api, dual, openDual, profile, profiles, settings, thread, folder, tab, setTab, close, edit, archive, restore, changed, reload, working, state, pleased, paused, openApps, openChat, full, setFull, widen, server }: {
  api: DesktopApi;
  dual: Dual | null | undefined;
  openDual: () => void;
  profile: CounterpartProfile | undefined;
  profiles: CounterpartProfile[];
  settings: Settings | undefined;
  thread: Thread;
  /** The project folder OpenDual is set up with, the only one a counterpart can be granted. */
  folder: string | null;
  tab: Tab;
  setTab: (tab: Tab) => void;
  close: () => void;
  edit: () => void;
  archive: () => void;
  restore: () => void;
  changed: (profile: CounterpartProfile) => void;
  reload: () => void;
  /** It has work in progress, which changing what it may use stops. */
  working: boolean;
  /** What its picture acts out. */
  state?: AvatarState;
  pleased?: boolean;
  /** Settings is open over the panel. */
  paused: boolean;
  openApps: () => void;
  openChat: (conversationId: string) => void;
  /** The panel covers the chat. */
  full: boolean;
  setFull: (full: boolean) => void;
  widen: (wide: boolean) => void;
  /** The window shows a server, whose files this computer cannot open. */
  server: boolean;
}) {
  const [facts, setFacts] = useState<SavedFact[]>();
  const [problem, setProblem] = useState("");
  const [granting, setGranting] = useState(false);
  /** The activity tab shows every chat's actions instead of this chat's steps. */
  const [everything, setEverything] = useState(false);
  const [usage, setUsage] = useState<Usage | "failed">();
  const id = profile?.id;
  useEffect(() => {
    if (tab !== "profile" || !id) return;
    let active = true;
    void api.usage(id).then((value) => { if (active) setUsage(value); }).catch(() => { if (active) setUsage("failed"); });
    return () => { active = false; };
  }, [api, id, tab]);
  useEffect(() => {
    if (tab !== "memory" || !id) return;
    let active = true;
    setFacts(undefined);
    void api.facts(id).then((items) => { if (active) setFacts(items); }).catch(() => { if (active) setFacts([]); });
    return () => { active = false; };
  }, [api, id, tab]);

  const scoped = id !== DEFAULT_COUNTERPART_ID;
  const area = dual?.areas.find((item) => item.id === profile?.areaId)?.name;
  const grant = ({ access, ...rest }: Partial<Grants>) => save({
    ...rest, ...(access && { workspace: access === "none" || !folder ? null : { root: folder, access } }),
  }, "Could not change what it can use.");
  async function save(changes: Omit<UpdateCounterpart, "revision">, failure: string) {
    if (!profile) return;
    setProblem("");
    setGranting(true);
    try {
      changed(await api.updateCounterpart(profile.id, { revision: profile.revision, ...changes }));
    } catch (error) {
      setProblem(errorText(error, failure));
      reload();
    } finally {
      setGranting(false);
    }
  }
  const [moreVoice, setMoreVoice] = useState(false);
  const [moreHandles, setMoreHandles] = useState(false);
  const nameOf = (owner: string) => profiles.find((item) => item.id === owner)?.name ?? "another bot";
  return (
    <aside id="profile-panel" className="profile-panel" aria-label={`${profile?.name ?? "Counterpart"} profile`} style={{ "--cp": colorOf(profile) } as CSSProperties}>
      <header className="panel-tabs">
        <div role="tablist" aria-label="Panel">
          {tabs.map(({ id: item, name, icon: Icon }) => (
            <button type="button" role="tab" key={item} aria-label={name} title={name} aria-selected={tab === item} onClick={() => setTab(item)}><Icon aria-hidden="true" /></button>
          ))}
        </div>
        <button type="button" className="icon-button" aria-label={full ? "Shrink panel" : "Expand panel"} title={full ? "Shrink panel" : "Expand panel"} aria-pressed={full} onClick={() => setFull(!full)}>
          {full ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}</button>
        <button type="button" className="icon-button" aria-label="Close panel" onClick={close}><X aria-hidden="true" /></button>
      </header>

      {tab === "profile" && profile && <div className="panel-body">
        <div className="panel-identity">
          <Avatar key={profile.id} profile={profile} size={52} state={state} pleased={pleased} />
          <div><h2>{profile.name}</h2><span className="panel-role">{profile.role}</span>{profile.status === "archived" && <span className="panel-role status-waiting">Archived</span>}</div>
          <button type="button" className="icon-button panel-edit" aria-label={`Edit ${profile.name}`} title="Edit" onClick={edit}><Pencil aria-hidden="true" /></button>
        </div>
        {profile.style && <div>
          <p className={`panel-voice${moreVoice ? " panel-voice-open" : ""}`}>{profile.style}</p>
          {(profile.style.length > 120 || profile.style.includes("\n")) && (
            <button type="button" className="quiet-button panel-more" onClick={() => setMoreVoice((value) => !value)}>
              {moreVoice ? "Show less" : "Show more"}
            </button>
          )}
        </div>}

        {profile.responsibilities.length > 0 && <section>
          <h3>Handles</h3>
          <ul className="panel-list">{(moreHandles ? profile.responsibilities : profile.responsibilities.slice(0, 3)).map((item) => <li key={item}>{item}</li>)}</ul>
          {profile.responsibilities.length > 3 && (
            <button type="button" className="quiet-button panel-more" onClick={() => setMoreHandles((value) => !value)}>
              {moreHandles ? "Show less" : `Show more (${profile.responsibilities.length - 3})`}
            </button>
          )}
        </section>}

        {profile.playbook && <details className="panel-playbook">
          <summary>How it does the job</summary>
          <p>{profile.playbook}</p>
        </details>}

        <section>
          <h3>Details</h3>
          <dl className="panel-facts">
            {dual && !scoped && <div><dt>Work</dt><dd>{dual.title}</dd></div>}
            {dual && (area || !scoped) && <div><dt>{scoped ? "Area" : "Areas"}</dt><dd>{scoped ? area : dual.areas.map(({ name }) => name).join(", ")}</dd></div>}
            <div><dt>Model</dt><dd>{modelOf(profile, settings)}</dd></div>
            <div><dt>Last {typeof usage === "object" ? usage.days : 30} days</dt><dd>{!usage ? "Loading" : usage === "failed" ? "Could not load usage" : usageText(usage)}</dd></div>
          </dl>
          {dual && <button type="button" className="quiet-button panel-more" title={scoped ? `${profile.name} follows its standards and voice` : undefined} onClick={openDual}>{scoped ? "Open your Dual" : "Change your Dual"}</button>}
        </section>

        {profile.status === "active" && <section>
          <h3>Limits</h3>
          {problem && <p role="alert" className="inline-error">{problem}</p>}
          <label className="switch-row">Pause {profile.name}<input type="checkbox" role="switch" className="switch" checked={profile.paused ?? false} disabled={granting}
            onChange={(event) => void save({ paused: event.target.checked }, "Could not change this.")} /></label>
          <p className="panel-note">{profile.paused ? "Paused. Nothing new starts." : "Stops current work, cancels waiting messages and holds automations."}
            {!scoped && " New email is not checked while paused."}</p>
          <DailyLimit key={profile.dailyTokens ?? "none"} value={profile.dailyTokens ?? null} disabled={granting} stops={working && scoped}
            save={(dailyTokens) => void save({ dailyTokens }, "Could not save the limit.")} />
        </section>}

        {scoped && <section className="panel-manage">
          {profile.status === "archived"
            ? <button type="button" className="button button-primary" onClick={restore}><RotateCcw aria-hidden="true" />Restore {profile.name}</button>
            : <button type="button" className="button button-line" onClick={archive}><Archive aria-hidden="true" />Archive {profile.name}</button>}
        </section>}
      </div>}

      {tab === "abilities" && profile && <div className="panel-body">
        <ProactiveSetting key={profile.id} api={api} profile={profile} server={server} />
        {scoped ? <>
          <p className="panel-note">{profile.name} uses what is on without asking, including to send and change things.
            {working && ` Saving stops what ${profile.name} is working on now.`}</p>
          {problem && <p role="alert" className="inline-error">{problem}</p>}
          <AbilityPicker api={api} name={profile.name} folder={folder} grants={grantsOf(profile, folder)} change={(next) => void grant(next)}
            disabled={granting || profile.status === "archived"} others={profiles.filter((item) => item.id !== id)} paused={paused} openApps={openApps} moved={reload} />
        </> : <>
          <Ability icon={Plug} name="All of OpenDual's tools" detail="Notes, reminders, memory and connected apps">By your rules</Ability>
          <button type="button" className="button button-line" onClick={openApps}>Connect apps</button>
        </>}
      </div>}

      {tab === "computer" && profile && <Computer api={api} profile={profile} widen={widen} paused={paused} server={server} problem={problem} zone={settings?.owner?.timeZone} openChat={openChat}
        stops={working && scoped} disabled={granting || profile.status === "archived"} change={(computer) => void save({ computer }, "Could not change this.")} />}

      {tab === "activity" && <>
        <div className="panel-switch" role="group" aria-label="What to show">
          <button type="button" aria-pressed={!everything} onClick={() => setEverything(false)}>This chat</button>
          <button type="button" aria-pressed={everything} onClick={() => setEverything(true)}>All actions</button>
        </div>
        {everything && profile ? <Audit api={api} id={profile.id} name={profile.name} working={working} open={openChat} /> : <Timeline thread={thread} />}
      </>}

      {tab === "memory" && <div className="panel-body">
        {!facts && <SkeletonRows rows={3} label="Loading memory" />}
        {facts?.length === 0 && <p className="panel-note">No memories yet. Ask {profile?.name ?? "your Dual"} in a chat to remember something.</p>}
        {!!facts?.length && <div className="facts">{facts.map((fact) => <div className="fact" key={fact.id}>
          <span>{fact.text}</span>
          <div className="fact-meta"><small>{fact.source === "learned" && "Learned · "}{fact.owner !== id ? `Shared by ${nameOf(fact.owner)}` : fact.recipients.length ? `Shared with ${fact.recipients.map(nameOf).join(", ")}` : "Private"}</small>
          {fact.owner === id && fact.source === "learned" && <button type="button" className="quiet-button"
            aria-label={`Forget learned fact: ${fact.text}`}
            onClick={() => void api.changeFact(id, { action: "forget", factId: fact.id }).then(setFacts).catch(() => setProblem("Could not forget this fact."))}>Forget</button>}</div>
        </div>)}</div>}
        {!!facts?.length && <p className="panel-note">Share or pin facts under Memory in Settings</p>}
      </div>}
    </aside>
  );
}

/** The most tokens a counterpart may use in 24 hours. Empty means no limit. */
function DailyLimit({ value, disabled, stops, save }: { value: number | null; disabled: boolean; stops: boolean; save: (value: number | null) => void }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const next = text.trim() ? Number(text) : null;
  return <form onSubmit={(event) => { event.preventDefault(); save(next); }}>
    <div className="limit-form">
      <label>Daily token limit<input type="number" min={1000} max={1_000_000_000} step={1} placeholder="No limit" value={text} onChange={(event) => setText(event.target.value)} /></label>
      <button className="button button-line" disabled={disabled || next === value}>Save</button>
    </div>
    <p className="panel-note">Work stops at the limit, reminders still arrive.{stops && " Saving stops its current work."}</p>
  </form>;
}
