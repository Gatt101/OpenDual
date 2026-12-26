// App watches: the host checks connected apps every few minutes, outside any model run. New email goes to the bots that
// are proactive, and a meeting on the calendar in the next day gets meeting prep. Composio delivers
// app events only to a public webhook, and the host listens on loopback, so it asks instead of being told.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Meeting, Settings } from "@opendual/protocol";
import { MAX_PENDING_REMINDERS, MEETING_PREP_LEAD_MS } from "./scheduling.ts";
import { DraftStore } from "./draft-store.ts";
import type { Job, MeetingState } from "./meetings.ts";
import type { SqliteStore } from "./sqlite-store.ts";

/** How often the host checks. ponytail: one pace for every watch; give each its own if a quota gets tight. */
export const WATCH_EVERY_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
/** Meetings the calendar watch remembers, newest last. */
const SEEN_LIMIT = 1_600;

export type RunAppTool = (slug: string, args: Record<string, unknown>, account?: string) => Promise<unknown>;

/** `address` is the sender's, taken before anything is cut, since the name before it is theirs to choose. Empty when Gmail gave none. */
export interface Email { id: string; from: string; address: string; subject: string; preview: string }

const text = (value: unknown, limit: number) => typeof value === "string" ? value.slice(0, limit) : "";
const record = (value: unknown) => value && typeof value === "object" ? value as Record<string, unknown> : undefined;
/** Composio's tool output, which may arrive as JSON text, or wrapped once more in a `data` field. */
function body(data: unknown): Record<string, unknown> | undefined {
  let value = data;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  const outer = record(value);
  return outer && (record(outer.data) ?? outer);
}

// ponytail: Composio documents these tools' inputs but not their outputs, so each field is read from the names
// Gmail and Composio are known to use. A shape matching none of them is reported, never guessed at.

/** Who an email is from, for telling senders apart. */
export const addressOf = (from: string) => (/<([^<>\s]+@[^<>\s]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase().slice(0, 200);

/** The emails in a GMAIL_FETCH_EMAILS answer, or undefined when the answer has an unknown shape. */
export function emailsIn(data: unknown): Email[] | undefined {
  const messages = body(data)?.messages;
  if (!Array.isArray(messages)) return undefined;
  return messages.flatMap((item: unknown) => {
    const message = record(item);
    const preview = record(message?.preview);
    const id = text(message?.messageId ?? message?.id, 200);
    if (!id) return [];
    const from = text(message?.sender ?? message?.from, 10_000);
    return [{
      id, from: from.slice(0, 200), address: addressOf(from),
      subject: text(message?.subject ?? preview?.subject, 200),
      preview: text(message?.messageText ?? preview?.body ?? message?.snippet, 500),
    }];
  });
}

/** The timed meetings in a GOOGLECALENDAR_EVENTS_LIST answer, or undefined when the answer has an unknown shape. */
export function meetingsIn(data: unknown): Array<{ id: string; meeting: Meeting }> | undefined {
  const answer = body(data);
  const items = answer?.items ?? answer?.events;
  if (!Array.isArray(items)) return undefined;
  return items.flatMap((item: unknown) => {
    const event = record(item);
    const startsAt = Date.parse(text(record(event?.start)?.dateTime, 64));
    const id = text(event?.id, 200);
    // All-day events have no start time to prepare before, and cancelled ones will not happen.
    if (!id || !Number.isFinite(startsAt) || event?.status === "cancelled") return [];
    const attendees = Array.isArray(event?.attendees) ? event.attendees.map(record) : [];
    // Anyone can put an invite on the owner's calendar, so one they have not accepted gets no prep until they do.
    const answer = attendees.find((attendee) => attendee?.self === true)?.responseStatus;
    if (answer === "declined" || (answer === "needsAction" && record(event?.organizer)?.self !== true)) return [];
    const participants = attendees.filter((attendee) => attendee && attendee.self !== true)
      .map((attendee) => text(attendee!.displayName, 120) || text(attendee!.email, 120)).filter(Boolean).slice(0, 20);
    return [{ id, meeting: { title: text(event?.summary, 200).trim() || "Untitled meeting", startsAt, participants } }];
  });
}

type WatchKind = "email" | "calendar" | `meeting:${string}` | `work:${string}`;

/** What the email watch from before proactive bots left behind: when it was turned on, and the emails it had seen. */
interface EmailState { since: number; seen: string[] }
/** The calendar watch's state: its conversation, and the routine prepared for each meeting, as last seen. */
interface CalendarState { conversationId: string; meetings: Record<string, { routineId: string; startsAt: number; seen: string }> }

/** What each watch has seen. */
export class WatchStore {
  private readonly db: DatabaseSync;
  readonly drafts: DraftStore;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.drafts = new DraftStore(db);
  }

  get(kind: "email"): EmailState | undefined;
  get(kind: "calendar"): CalendarState | undefined;
  get(kind: `meeting:${string}`): MeetingState | undefined;
  get(kind: `work:${string}`): Job[] | undefined;
  get(kind: WatchKind): unknown {
    const row = this.db.prepare("SELECT state FROM app_watches WHERE kind = ?").get(kind);
    return row && JSON.parse(String(row.state));
  }

  save(kind: "email", state: EmailState): void;
  save(kind: "calendar", state: CalendarState): void;
  save(kind: `meeting:${string}`, state: MeetingState): void;
  save(kind: `work:${string}`, state: Job[]): void;
  save(kind: WatchKind, state: unknown): void {
    this.db.prepare("INSERT INTO app_watches (kind, state) VALUES (?, ?) ON CONFLICT(kind) DO UPDATE SET state = excluded.state")
      .run(kind, JSON.stringify(state));
  }

  forget(kind: WatchKind): void {
    this.db.prepare("DELETE FROM app_watches WHERE kind = ?").run(kind);
  }
}

interface WatchOptions {
  store: SqliteStore;
  settings: () => Settings;
  /** Runs an app tool through the owner's Composio key; absent when no key is set, which turns every watch off. */
  runTool?: RunAppTool;
  /** Looks at new mail for the bots that are proactive. */
  checkMail?: (runTool: RunAppTool) => Promise<void>;
  checkDrafts?: (closed: () => boolean) => Promise<void>;
  now?: () => number;
  /** Makes a log line safe: Composio's error text can echo what was sent. */
  redact?: (text: string) => string;
}

export function watchApps(options: WatchOptions) {
  const { store } = options;
  const now = options.now ?? Date.now;
  let current: Promise<void> | undefined;
  let again = false;
  let closed = false;

  async function checkCalendar(runTool: RunAppTool): Promise<void> {
    const at = now();
    const meetings = meetingsIn(await runTool("GOOGLECALENDAR_EVENTS_LIST", {
      calendarId: "primary", timeMin: new Date(at).toISOString(), timeMax: new Date(at + DAY_MS).toISOString(),
      // ponytail: a day with more meetings than this loses the last ones, and their prep is cancelled.
      singleEvents: true, orderBy: "startTime", maxResults: 250,
    }));
    if (closed) return;
    if (!meetings) throw new Error("Google Calendar answered in a shape OpenDual does not know.");
    let state = store.watches.get("calendar");
    if (!state) {
      state = { conversationId: randomUUID(), meetings: {} };
      store.createConversation({ id: state.conversationId, title: "Meetings", createdAt: at });
      store.watches.save("calendar", state);
    }
    const { conversationId, meetings: seen } = state;
    // ponytail: every calendar meeting shares one conversation, so its prep cache holds the next meeting only; give
    // each meeting its own conversation when meetings get a presence (Claude Meet).
    const pending = new Set(store.schedule.list(conversationId).map((routine) => routine.id));
    const listed = new Set<string>();
    for (const { id, meeting } of meetings) {
      listed.add(id);
      const prior = seen[id];
      const current = JSON.stringify(meeting);
      if (meeting.startsAt <= at || prior?.seen === current) continue;
      const waiting = prior !== undefined && pending.has(prior.routineId);
      // A meeting edited after its prep ran is prepared again only if it moved.
      if (prior && !waiting && prior.startsAt === meeting.startsAt) {
        seen[id] = { ...prior, seen: current };
        continue;
      }
      if (!waiting && pending.size >= MAX_PENDING_REMINDERS) continue;
      // A changed meeting keeps its routine, which now prepares for the meeting as it is.
      const routineId = prior?.routineId ?? randomUUID();
      store.schedule.save({
        id: routineId, conversationId, kind: "meeting", dueAt: Math.max(at, meeting.startsAt - MEETING_PREP_LEAD_MS), meeting,
        prompt: `Prepare memory for the meeting ${JSON.stringify(meeting.title)}.`,
      });
      pending.add(routineId);
      seen[id] = { routineId, startsAt: meeting.startsAt, seen: current };
    }
    // A meeting gone from the next day was cancelled, declined or moved away: its prep is cancelled, and a meeting
    // that comes back is prepared afresh.
    for (const [id, entry] of Object.entries(seen)) {
      if (listed.has(id) || entry.startsAt <= at) continue;
      store.schedule.cancel(entry.routineId);
      delete seen[id];
    }
    const kept = Object.entries(seen).filter(([, entry]) => entry.startsAt > at - DAY_MS).slice(-SEEN_LIMIT);
    store.watches.save("calendar", { conversationId, meetings: Object.fromEntries(kept) });
  }

  /** One check of every watch the owner turned on. A failure is only logged. */
  async function checkAll(runTool: RunAppTool): Promise<void> {
    let settings: Settings;
    try {
      settings = options.settings();
    } catch {
      return; // unreadable settings: the run that needs them reports it
    }
    const { watches } = settings;
    const checks: Array<[WatchKind, (runTool: RunAppTool) => Promise<void>]> = [];
    if (watches?.calendar) checks.push(["calendar", checkCalendar]);
    for (const [kind, run] of checks) {
      if (closed) return;
      await run(runTool).catch((error: unknown) => {
        const detail = (options.redact ?? ((value: string) => value))(error instanceof Error ? error.message : String(error));
        console.warn(`OpenDual could not check the ${kind} watch: ${detail.replace(/\s+/g, " ").slice(0, 300)}. Trying again in five minutes.`);
      });
    }
  }

  /** Checks now, or once the check under way ends, since settings may have changed meanwhile. */
  function check(): Promise<void> {
    const runTool = options.runTool;
    if (closed || (!runTool && !options.checkDrafts)) return Promise.resolve();
    if (current) {
      again = true;
      return current;
    }
    current = (async () => {
      if (runTool) await checkAll(runTool);
      if (runTool && !closed) await options.checkMail?.(runTool);
      if (!closed) await options.checkDrafts?.(() => closed);
    })().catch(() => { console.warn("OpenDual could not check app routines. Retrying in five minutes."); }).finally(() => {
      current = undefined;
      if (again && !closed) {
        again = false;
        void check();
      }
    });
    return current;
  }

  /** Stops checking, and waits for a check under way, so nothing touches the store once the host closes it. */
  async function stop(): Promise<void> {
    closed = true;
    await current;
  }

  return { check, stop };
}
