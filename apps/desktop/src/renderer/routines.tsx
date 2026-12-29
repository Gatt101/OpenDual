import { useEffect, useRef, useState } from "react";
import { Info, MoreHorizontal } from "lucide-react";
import { cronForPicker, endingText, nextDayLabel, oneOffText, plainSchedule, promptTitle, routineFacts, scheduleFor, skipped, suggestion, weekDays, type CronRoutine, type OneOff } from "@opendual/conversation";
import { DEFAULT_COUNTERPART_ID, type AppRoutine, type Conversation, type CounterpartProfile, type RoutineOverview, type UpdateRoutine } from "@opendual/protocol";
import type { AppConnection, DesktopApi } from "../shared/bridge.ts";
import { accountName } from "./app-name.ts";
import { errorText } from "../shared/model-setup.ts";
import { TimeZoneField, zoneLabel } from "./time-zone.tsx";
import { Avatar } from "./identity.tsx";
import { Frame } from "./manage.tsx";
import { SkeletonRows } from "./skeleton.tsx";

type Entry = RoutineOverview[number];
export type CronEntry = Entry & { routine: CronRoutine };
export type OneOffEntry = Entry & { routine: OneOff };
const owner = ({ conversation }: Entry) => conversation.counterpartId ?? DEFAULT_COUNTERPART_ID;
const date = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** The choices of a "Repeat" list. */
export const RepeatOptions = () => <>
  <option value="*">Every day</option><option value="1-5">Weekdays</option>
  {weekDays.map((day, index) => <option key={day} value={index}>Every {day}</option>)}
</>;

export function weekOf(items: RoutineOverview, today: Date) {
  const events = items.flatMap((item) => item.upcoming.map((at) => ({ item, at }))).sort((a, b) => a.at - b.at);
  return Array.from({ length: 7 }, (_, index) => {
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() + index);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { start, events: events.filter(({ at }) => at >= start.getTime() && at < end.getTime()) };
  });
}

function RowMenu({ label, busy, edit, run, askDelete }: {
  label: string; busy: boolean; edit?: () => void; run?: () => void; askDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", key); };
  }, [open]);
  return <div className="routine-menu-wrap" ref={root}>
    <button ref={trigger} type="button" className="icon-button" aria-label={`More actions for ${label}`} title="More actions"
      aria-haspopup="menu" aria-expanded={open} disabled={busy} onClick={() => setOpen((value) => !value)}>
      <MoreHorizontal aria-hidden="true" />
    </button>
    {open && <div className="menu routine-menu" role="menu">
      {edit && <button type="button" role="menuitem" onClick={() => { setOpen(false); edit(); }}>Edit</button>}
      {run && <button type="button" role="menuitem" onClick={() => { setOpen(false); run(); }}>Run now</button>}
      <button type="button" role="menuitem" className="menu-danger" onClick={() => { setOpen(false); askDelete(); }}>Delete</button>
    </div>}
  </div>;
}

function PromptText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 120 || text.includes("\n");
  return <>
    <p className={`routine-prompt${expanded ? " routine-prompt-open" : ""}`}>{text}</p>
    {long && <button type="button" className="quiet-button routine-expand" onClick={() => setExpanded((value) => !value)}>
      {expanded ? "Show less" : "Show more"}
    </button>}
  </>;
}

export function RoutineRow({ item, name, profile, archived, busy, toggle, run, remove, edit, open }: {
  item: CronEntry; name: string; profile?: CounterpartProfile; archived: boolean; busy: boolean;
  toggle: () => void; run: () => void; remove: () => void; edit: () => void; open: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const { routine, last } = item;
  const enabled = routine.enabled !== false;
  const title = routine.name?.trim() || promptTitle(routine.prompt);
  const schedule = archived ? `${plainSchedule(routine.cron)}. Archived` : !enabled ? `${plainSchedule(routine.cron)}. Paused` : `${plainSchedule(routine.cron)}. Next: ${nextDayLabel(routine.dueAt)}`;
  const { watch } = routine;
  const { result, access } = routineFacts(routine, last, owner(item) === DEFAULT_COUNTERPART_ID);
  return <article className="routine-row">
    <div className="routine-main">
      <div className="routine-head">
        <button type="button" className="routine-title" onClick={open}>{title}</button>
        <div className="routine-controls">
          <input className="switch" type="checkbox" role="switch" aria-label={`Enable ${title}`} checked={enabled && !archived}
            disabled={busy || archived} onChange={toggle} />
          <RowMenu label={title} busy={busy || archived} edit={!archived ? edit : undefined} run={run} askDelete={() => setConfirming(true)} />
        </div>
      </div>
      <div className="routine-meta">
        <span className="routine-owner"><Avatar profile={profile} size={20} /><span>{name}</span></span>
        <span aria-hidden="true">·</span>
        <span>{schedule}</span>
        <span aria-hidden="true">·</span>
        <span>{result}</span>
        <span aria-hidden="true">·</span>
        <span>{access}</span>
      </div>
      <PromptText text={routine.prompt} />
      {routine.skipReason && <small>{skipped[routine.skipReason]}</small>}
      {watch?.problem && <small>Last check: {watch.problem}</small>}
      {confirming && <div className="routine-confirm" role="alert">
        <span>Delete this automation?</span>
        <button type="button" className="quiet-button" onClick={() => setConfirming(false)}>Cancel</button>
        <button type="button" className="button button-line" disabled={busy} onClick={remove}>Delete</button>
      </div>}
    </div>
  </article>;
}

export function OneOffRow({ item, name, profile, busy, run, remove, open }: {
  item: OneOffEntry; name: string; profile?: CounterpartProfile; busy: boolean; run: () => void; remove: () => void; open: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const { routine } = item;
  const { label, text } = oneOffText(routine);
  return <article className="routine-row">
    <div className="routine-main">
      <div className="routine-head">
        <button type="button" className="routine-title" onClick={open}>{label}</button>
        <div className="routine-controls">
          <RowMenu label={label} busy={busy} run={run} askDelete={() => setConfirming(true)} />
        </div>
      </div>
      <div className="routine-meta">
        <span className="routine-owner"><Avatar profile={profile} size={20} /><span>{name}</span></span>
        <span aria-hidden="true">·</span>
        <span>Runs once, {date.format(routine.dueAt)} at {time.format(routine.dueAt)}</span>
      </div>
      <PromptText text={text} />
      {confirming && <div className="routine-confirm" role="alert">
        <span>Delete this item?</span>
        <button type="button" className="quiet-button" onClick={() => setConfirming(false)}>Cancel</button>
        <button type="button" className="button button-line" disabled={busy} onClick={remove}>Delete</button>
      </div>}
    </div>
  </article>;
}

export function availableAccounts(connections: AppConnection[], profile?: CounterpartProfile) {
  return connections.filter((item) => item.status === "ACTIVE" && (item.app === "gmail" || item.app === "googlecalendar")
    && (profile?.id === DEFAULT_COUNTERPART_ID || profile?.apps?.some((grant) => grant.account === item.id && grant.app === item.app)));
}

function ScheduleForm({ api, profiles, who, selected, zone, editing, saved, cancel }: {
  api: DesktopApi; profiles: CounterpartProfile[]; who: string; selected: string | null; zone?: string;
  editing?: CronRoutine; saved: (id: string) => void; cancel: () => void;
}) {
  const active = profiles.filter((profile) => profile.status === "active");
  const [id, setId] = useState(active.find((profile) => profile.id === who)?.id ?? DEFAULT_COUNTERPART_ID);
  const [chats, setChats] = useState<Conversation[]>();
  const [chat, setChat] = useState("");
  const [edited, setEdited] = useState(false);
  const [event, setEvent] = useState(false);
  const [name, setName] = useState(editing?.name ?? "");
  const [prompt, setPrompt] = useState(editing ? editing.prompt : suggestion(active.find((profile) => profile.id === id)?.templateId).prompt);
  const [saves, setSaves] = useState(false);
  const person = active.find((profile) => profile.id === id);
  const canSave = id === DEFAULT_COUNTERPART_ID || Boolean(person?.workspace);
  const [connections, setConnections] = useState<AppConnection[]>();
  const [account, setAccount] = useState("");
  const accounts = availableAccounts(connections ?? [], active.find((entry) => entry.id === id));
  const source = accounts.find((entry) => entry.id === account);
  useEffect(() => {
    if (!event) return;
    let live = true;
    void api.apps().then((apps) => {
      if (live) { setConnections(apps.connections); setError(apps.error ?? ""); }
    }).catch(() => { if (live) setError("Could not load your connected accounts."); });
    return () => { live = false; };
  }, [api, event]);
  const picker = editing ? cronForPicker(editing.cron) : undefined;
  const [clock, setClock] = useState(picker?.clock ?? "08:00");
  const [repeat, setRepeat] = useState(picker?.repeat ?? (editing ? "custom" : suggestion(active.find((profile) => profile.id === id)?.templateId).repeat));
  const [raw, setRaw] = useState(editing?.cron ?? "");
  const [tz, setTz] = useState(editing?.timeZone ?? zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (editing) return;
    let live = true;
    void api.list(id).then((list) => {
      if (!live) return;
      setChats(list);
      setChat(list.find((entry) => entry.id === selected)?.id ?? list[0]?.id ?? "");
    }).catch((reason) => { if (live) setError(errorText(reason, "Could not load chats.")); });
    return () => { live = false; };
  }, [api, id, selected, editing]);

  async function save() {
    const text = prompt.trim();
    const cron = repeat === "custom" ? raw.trim() : scheduleFor(clock, repeat);
    if (busy || !text || (editing ? !cron : !chat)) return;
    setBusy(true);
    try {
      if (editing) {
        const changes: UpdateRoutine = { prompt: text, cron, timeZone: tz, ...(name.trim() ? { name: name.trim() } : {}) };
        await api.updateRoutine(editing.id, changes);
      } else if (event) {
        if (!source || (source.app !== "gmail" && source.app !== "googlecalendar")) throw new Error("Select a connected account.");
        await api.createAppRoutine({ app: source.app, account: source.id, conversationId: chat, prompt: text });
      } else await api.schedule(chat, { ...(name.trim() ? { name: name.trim() } : {}), prompt: text, cron, timeZone: tz,
        ...(saves && canSave ? { saves: true as const } : { draftOnly: true as const }) });
      saved(id);
    } catch (reason) {
      setError(errorText(reason, "Could not save the automation."));
      setBusy(false);
    }
  }

  return <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <fieldset disabled={busy}>
      <div className="settings-grid">
        <label className="routine-wide">Name
          <input value={name} maxLength={200} placeholder="Optional, e.g. Morning briefing" onChange={(change) => setName(change.target.value)} />
        </label>
        {editing ? <p className="routine-note routine-wide">Runs in the same chat with the same capabilities as before. Only the name, instructions and schedule change.</p> : <>
          <label>Who should do it?
            <select value={id} onChange={(event) => {
              const next = event.target.value;
              setId(next); setAccount(""); setChats(undefined); setChat(""); setError("");
              if (!edited) setPrompt(suggestion(active.find((profile) => profile.id === next)?.templateId).prompt);
            }}>{active.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select>
          </label>
          <label>Deliver to
            <select required value={chat} onChange={(event) => setChat(event.target.value)}>
              {!chats?.length && <option value="">{chats ? "Start a chat first" : "Loading chats…"}</option>}
              {chats?.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
            </select>
          </label>
          <label className="routine-wide">When?
            <select value={event ? "event" : "time"} onChange={(change) => {
              setEvent(change.target.value === "event"); setError(""); setAccount("");
              if (!edited) setPrompt(suggestion(active.find((profile) => profile.id === id)?.templateId).prompt);
            }}>
              <option value="time">On a schedule</option><option value="event">When something happens in an app</option>
            </select>
          </label>
          {event && <label className="routine-wide">Event and account
            <select required value={account} onChange={(change) => {
              const value = change.target.value;
              setAccount(value);
              if (!edited) setPrompt(accounts.find((entry) => entry.id === value)?.app === "gmail"
                ? "Summarize the new mail and draft replies for my review." : "Draft a short briefing for each upcoming meeting.");
            }}>
              <option value="">{connections ? "Choose an account" : "Loading accounts…"}</option>
              {accounts.map((entry) => <option key={entry.id} value={entry.id}>
                {entry.app === "gmail" ? "New primary Gmail messages" : "Google Calendar meetings in the next 24 hours"}{accounts.some((other) => other !== entry && other.app === entry.app) && ` · ${accountName(entry)}`}
              </option>)}
            </select>
            {connections && !accounts.length && "Connect Gmail or Google Calendar in Settings and allow the account in Abilities."}
          </label>}
        </>}
        <label className="routine-wide">What should happen?
          <textarea rows={3} required maxLength={event ? 2000 : 16000} value={prompt} onChange={(event) => { setEdited(true); setPrompt(event.target.value); }} />
        </label>
        {!event && <><label>Repeat<select value={repeat} onChange={(event) => setRepeat(event.target.value)}>
          <RepeatOptions />
          <option value="custom">Custom schedule…</option>
        </select></label>
          {repeat === "custom" ? <label>Cron expression
            <input required value={raw} placeholder="m h dom mon dow, e.g. */30 9-17 * * 1-5" onChange={(change) => setRaw(change.target.value)} />
          </label> : <label>Time<input type="time" required value={clock} onChange={(event) => setClock(event.target.value)} /></label>}
          <TimeZoneField className="routine-wide" value={tz} change={setTz} /></>}
      </div>
      {editing ? <p className="routine-note">The next run is recalculated from the new schedule when you save.</p>
        : event ? <p className="routine-note">Every five minutes, OpenDual checks this account and shares new email previews or upcoming meeting details with this chat’s model. It drafts here and sends nothing.</p>
        : <>
          <label className="switch-row">Let it read and save project files<input type="checkbox" role="switch" className="switch" checked={saves && canSave} disabled={!canSave} onChange={(event) => setSaves(event.target.checked)} /></label>
          {!canSave && <p className="settings-note">Turn on the project folder for {person?.name} under Abilities first.</p>}
          <p className="routine-note">{saves && canSave ? "Name the folder to save in above. The automation can read and save project files automatically."
            : "Drafts use this chat without opening apps or files."} If OpenDual is off, missed times become one {saves && canSave ? "request" : "draft"} when it comes back online.</p>
        </>}
      {error && <p role="alert" className="inline-error">{error}</p>}
      <div className="routine-bar"><button type="button" className="quiet-button" onClick={cancel}>Cancel</button>
        <button className="button button-primary" disabled={editing ? !prompt.trim() || !cronLike(repeat, raw) : !chat || !prompt.trim() || (event && !source)}>
          {editing ? "Save changes" : "Save automation"}</button></div>
    </fieldset>
  </form>;
}

/** Whether the chosen schedule can be submitted, for the save button's disabled state. */
function cronLike(repeat: string, raw: string) {
  return repeat !== "custom" || raw.trim().split(/\s+/).length === 5;
}

export function Routines({ api, profiles, who, selected, zone, dismiss, open, suggest }: {
  api: DesktopApi; profiles: CounterpartProfile[]; who: string; selected: string | null; zone?: string;
  dismiss: () => void; open: (id: string, chat: string) => void; suggest?: boolean;
}) {
  const [creating, setCreating] = useState(!!suggest);
  const [editing, setEditing] = useState<CronRoutine>();
  const [filter, setFilter] = useState("");
  const [week, setWeek] = useState(false);
  const [events, setEvents] = useState<AppRoutine[]>([]);
  const [items, setItems] = useState<RoutineOverview>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (busy || creating || editing) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const [rows, triggers] = await Promise.all([api.routines(), api.appRoutines()]);
        if (live) { setEvents(triggers); setItems(rows); setError(""); }
      } catch (reason) {
        if (live) setError(errorText(reason, "Could not load automations."));
      }
      if (live) timer = setTimeout(refresh, 30_000);
    }
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [api, busy, creating, editing]);
  const [saveError, setSaveError] = useState("");
  /** One shared wrapper for row actions: refresh the list on success, keep the old rows on failure. */
  async function act(action: () => Promise<unknown>, message: string) {
    setBusy(true); setSaveError("");
    try {
      await action();
      setItems(undefined);
    } catch (reason) {
      setSaveError(errorText(reason, message));
    } finally {
      setBusy(false);
    }
  }
  async function toggle(routine: CronRoutine | AppRoutine) {
    if ("app" in routine) {
      setBusy(true); setSaveError("");
      try {
        setEvents(await api.enableAppRoutine(routine.id, !routine.enabled));
      } catch (reason) {
        setSaveError(errorText(reason, "Could not change this automation."));
      } finally {
        setBusy(false);
      }
    } else await act(() => api.enableRoutine(routine.id, routine.enabled === false), "Could not change this automation.");
  }
  const triggers = events.filter((item) => !filter || item.counterpartId === filter);
  const rows = items?.filter((item) => !filter || owner(item) === filter) ?? [];
  const profile = (item: Entry) => profiles.find((entry) => entry.id === owner(item));
  const show = (item: Entry) => open(owner(item), item.conversation.id);
  const oneOffs = rows.filter((item): item is OneOffEntry => item.routine.kind !== "cron");
  const title = creating ? "New automation" : editing ? "Edit automation" : "Automations";
  return <Frame wide title={title} dismiss={dismiss}
    footer={<p>Times are for {zoneLabel(Intl.DateTimeFormat().resolvedOptions().timeZone)}</p>}>
    {creating || editing ? <ScheduleForm api={api} profiles={profiles} who={filter || who} selected={selected} zone={zone} editing={editing}
      cancel={() => { setCreating(false); setEditing(undefined); }}
      saved={(id) => { setFilter(id); setItems(undefined); setCreating(false); setEditing(undefined); setWeek(false); }} /> : <>
      <div className="routine-bar">
        <select aria-label="Filter by bot" value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="">All bots</option>
          {profiles.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
        <div className="segmented" role="group" aria-label="View">
          <button type="button" aria-pressed={!week} onClick={() => setWeek(false)}>List</button>
          <button type="button" aria-pressed={week} onClick={() => setWeek(true)}>Week</button>
        </div>
        <span className="icon-badge routine-limit-info" role="img"
          title="Scheduled drafts and app events share a rolling 24-hour limit of 24 requests per bot and 100 across all bots."
          aria-label="Scheduled drafts and app events share a rolling 24-hour limit of 24 requests per bot and 100 across all bots.">
          <Info aria-hidden="true" />
        </span>
        <button className="button button-primary" onClick={() => setCreating(true)}>New automation</button>
      </div>
      {(saveError || error) && <p className="inline-error" role="alert">{saveError || error}</p>}
      {!items && !error && <SkeletonRows rows={3} label="Loading automations" />}
      {items && !rows.length && !triggers.length && <p className="routine-note">No automations yet. Try a daily briefing or a weekly summary.</p>}
      {!week && rows.map((item) => {
        const routine = item.routine;
        return routine.kind === "cron"
          ? <RoutineRow key={routine.id} item={item as CronEntry} name={profile(item)?.name ?? "Bot"} profile={profile(item)}
            archived={profile(item)?.status === "archived"} busy={busy}
            toggle={() => void toggle(routine)}
            run={() => void act(() => api.runRoutine(routine.id), "Could not run this automation now.")}
            remove={() => void act(() => api.deleteRoutine(routine.id), "Could not delete this automation.")}
            edit={() => setEditing(routine)} open={() => show(item)} />
          : <OneOffRow key={routine.id} item={item as OneOffEntry} name={profile(item)?.name ?? "Bot"} profile={profile(item)} busy={busy}
            run={() => void act(() => api.runRoutine(routine.id), "Could not run this automation now.")}
            remove={() => void act(() => api.deleteRoutine(routine.id), "Could not delete this automation.")}
            open={() => show(item)} />;
      })}
      {week && !!oneOffs.length && <p className="routine-note">Reminders, meeting prep and follow-ups have no fixed slot in the week. Switch to List to manage them.</p>}
      {!week && triggers.map((item) => {
        const person = profiles.find((entry) => entry.id === item.counterpartId);
        const archived = person?.status === "archived";
        return <article key={item.id} className="routine-row">
          <div className="routine-main">
            <div className="routine-head">
              <button type="button" className="routine-title" onClick={() => open(item.counterpartId, item.conversationId)}>{item.title}</button>
              <div className="routine-controls">
                <input type="checkbox" role="switch" className="switch" checked={item.enabled && !archived} aria-label={`Enable ${item.title}`}
                  disabled={busy || archived} onChange={() => void toggle(item)} />
              </div>
            </div>
            <div className="routine-meta">
              <span className="routine-owner"><Avatar profile={person} size={20} /><span>{person?.name ?? "Bot"}</span></span>
              <span aria-hidden="true">·</span>
              <span>{item.app === "gmail" ? "New Gmail messages" : "Upcoming Google Calendar meetings"}</span>
              <span aria-hidden="true">·</span>
              <span>{archived ? "Archived" : !item.enabled ? "Paused" : "Every five minutes"}</span>
              <span aria-hidden="true">·</span>
              <span>{item.last ? `Last: ${endingText(item.last)}` : "No runs yet"}</span>
              <span aria-hidden="true">·</span>
              <span>Drafts only</span>
            </div>
            <PromptText text={item.prompt} />
            {item.skipped && <small>{skipped[item.skipped]}</small>}
          </div>
        </article>;
      })}
      {week && !!rows.length && <>
        {weekOf(rows.filter((item) => profile(item)?.status === "active"), new Date()).map(({ start, events }) =>
          <section className="routine-day" key={start.getTime()}>
            <h3>{date.format(start)}</h3>
            <div>{events.length === 0 ? "Free" : events.map(({ item, at }) =>
              <button key={item.routine.id + at} onClick={() => show(item)}>
                <time>{time.format(at)}</time> {item.routine.kind === "cron"
                  ? `${item.routine.name ?? profile(item)?.name ?? "Automation"} · ${item.routine.prompt}`
                  : `${oneOffText(item.routine).label} · ${oneOffText(item.routine).text}`}
              </button>)}</div>
          </section>)}
        {rows.some((item) => item.upcoming.length === 100) && <p className="routine-note">Showing up to 100 times per automation.</p>}
      </>}
    </>}
  </Frame>;
}
