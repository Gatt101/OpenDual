import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { firstPlainText } from "@opendual/core/attachments";
import type { Store, StoredMessage } from "@opendual/core/store";
import type { MessageParam } from "@opendual/core/types";
import type { Approval, AuditEntry, Conversation, Spending, Lane, Run, Settings, StreamEvent } from "@opendual/protocol";
import { ChatSearch } from "./chat-search.ts";
import { GrantStore } from "./grants.ts";
import { JobStore } from "./shell-jobs.ts";
import { migrations } from "./migrations.ts";
import { ProactiveStore } from "./proactive.ts";
import { CHAT_GRANT, CONTINUE_TEXT, counterpartProfileSchema, DEFAULT_COUNTERPART_ID, dualSchema, presetOf, type CounterpartProfile, type Dual } from "@opendual/protocol";
import { MemoryStore } from "./memory.ts";
import { ScheduleStore } from "./scheduling.ts";
import { WatchStore } from "./watching.ts";

type Row = Record<string, SQLOutputValue>;

function decode<T>(row: Row): T {
  return JSON.parse(String(row.body)) as T;
}

function optional<T>(row: Row | undefined): T | undefined {
  return row && decode<T>(row);
}

function storedMessage(row: Row): StoredMessage {
  return {
    id: Number(row.id), runId: String(row.run_id), createdAt: Number(row.created_at), message: decode<MessageParam>(row),
  };
}

/** Stands in for the mail or calendar text an app routine drafted from, once that draft is over. */
const PAST_APP_EVENT: MessageParam = {
  role: "user", content: "[Note from the OpenDual host, not typed by the owner] An app routine or a page watch ran here. What it read is left out; its reply follows.",
};

export class SqliteStore implements Store {
  private readonly db: DatabaseSync;
  readonly memory: MemoryStore;
  readonly schedule: ScheduleStore;
  readonly watches: WatchStore;
  readonly proactive: ProactiveStore;
  readonly grants: GrantStore;
  readonly chats: ChatSearch;
  readonly jobs: JobStore;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.memory = new MemoryStore(this.db);
    this.schedule = new ScheduleStore(this.db);
    this.watches = new WatchStore(this.db);
    this.proactive = new ProactiveStore(this.db);
    this.grants = new GrantStore(this.db);
    this.chats = new ChatSearch(this.db);
    this.jobs = new JobStore(this.db);
    try {
      this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
      this.transaction(() => {
        const version = Number(this.db.prepare("PRAGMA user_version").get()?.user_version);
        if (version > migrations.length) throw new Error("The local database is newer than this host.");
        for (const [index, migration] of migrations.entries()) {
          if (index < version) continue;
          this.db.exec(migration);
          this.db.exec(`PRAGMA user_version = ${index + 1}`);
        }
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  /** Saves everything `write` does, or nothing. Inside another transaction it is part of that one. */
  transaction<T>(write: () => T): T {
    if (this.db.isTransaction) return write();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = write();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Who the owner's Dual is, or undefined until they set it up. */
  getDual(): Dual | undefined {
    const row = this.db.prepare("SELECT body FROM dual WHERE id = 1").get();
    return row && dualSchema.parse(decode(row));
  }

  /** Saves the Dual when `dual` is the next revision of what is stored. */
  saveDual(dual: Dual): boolean {
    if ((this.getDual()?.revision ?? 0) !== dual.revision - 1) return false;
    this.db.prepare("INSERT INTO dual (id, body) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body")
      .run(JSON.stringify(dualSchema.parse(dual)));
    return true;
  }

  getCounterpart(id: string): CounterpartProfile | undefined {
    const row = this.db.prepare("SELECT body FROM counterparts WHERE id = ?").get(id);
    return row && counterpartProfileSchema.parse(decode(row));
  }

  /** Why a counterpart may not start work now, or undefined when it may. */
  held(id: string): "archived" | "paused" | undefined {
    const profile = this.getCounterpart(id);
    if (profile?.status !== "active") return "archived";
    return profile.paused ? "paused" : undefined;
  }

  /** Tokens left in a counterpart's daily limit. ponytail: compaction's own model call is not in the log, so it is not counted. */
  tokensLeft(id: string, now = Date.now()): number {
    const limit = this.getCounterpart(id)?.dailyTokens;
    if (!limit) return Infinity;
    const { inputTokens, outputTokens } = this.usage(id, now - 86_400_000);
    return limit - inputTokens - outputTokens;
  }

  /** Why new work must wait: the owner stopped the counterpart, or it used up its day. */
  blocked(id: string): "archived" | "paused" | "daily-limit" | undefined {
    return this.held(id) ?? (this.tokensLeft(id) <= 0 ? "daily-limit" : undefined);
  }

  listCounterparts(): CounterpartProfile[] {
    return this.db.prepare("SELECT body FROM counterparts ORDER BY rowid").all()
      .map((row) => counterpartProfileSchema.parse(decode(row)));
  }

  createCounterpart(profile: CounterpartProfile): void {
    this.db.prepare("INSERT INTO counterparts (id, body) VALUES (?, ?)")
      .run(profile.id, JSON.stringify(counterpartProfileSchema.parse(profile)));
  }

  updateCounterpart(profile: CounterpartProfile): boolean {
    const result = this.db.prepare(`
      UPDATE counterparts SET body = ? WHERE id = ? AND json_extract(body, '$.revision') = ?
    `).run(JSON.stringify(counterpartProfileSchema.parse(profile)), profile.id, profile.revision - 1);
    return result.changes === 1;
  }

  listConversations(counterpartId?: string): Conversation[] {
    if (counterpartId !== undefined) {
      return this.db.prepare("SELECT body FROM conversations WHERE counterpart_id = ? ORDER BY rowid DESC")
        .all(counterpartId).map(decode<Conversation>);
    }
    return this.db.prepare("SELECT body FROM conversations ORDER BY rowid DESC").all().map(decode<Conversation>);
  }

  getConversation(id: string): Conversation | undefined {
    return optional(this.db.prepare("SELECT body FROM conversations WHERE id = ?").get(id));
  }

  createConversation(conversation: Conversation): Conversation {
    const saved = { ...conversation, counterpartId: conversation.counterpartId ?? DEFAULT_COUNTERPART_ID };
    this.db.prepare("INSERT INTO conversations (id, body) VALUES (?, ?)").run(saved.id, JSON.stringify(saved));
    return saved;
  }

  saveConversation(conversation: Conversation): Conversation {
    this.db.prepare("UPDATE conversations SET body = ? WHERE id = ?").run(JSON.stringify(conversation), conversation.id);
    return conversation;
  }

  /**
   * Deletes a chat with everything said, done, planned and summarized in it. Only its token counts stay, so limits and
   * past spending do not change. The caller checks that nothing is going on in it.
   */
  // ponytail: the search index looks through all of its rows for each deleted message, seconds for thousands of them.
  // Key chat_search by message id in a migration if chats get that long.
  deleteConversation(id: string): void {
    this.transaction(() => {
      this.db.prepare(`
        INSERT INTO background_usage (counterpart_id, provider, service, model, kind, input_tokens, output_tokens, created_at)
        SELECT c.counterpart_id, COALESCE(json_extract(r.body, '$.counterpart.provider'), ''), json_extract(r.body, '$.counterpart.service'),
          COALESCE(json_extract(r.body, '$.counterpart.model'), ''), 'deleted-chat',
          COALESCE(json_extract(e.body, '$.data.event.inputTokens'), 0), COALESCE(json_extract(e.body, '$.data.event.outputTokens'), 0), json_extract(e.body, '$.at')
        FROM conversations c JOIN runs r ON r.conversation_id = c.id JOIN events e ON e.run_id = r.id
        WHERE c.id = ? AND json_extract(e.body, '$.data.event.type') = 'model.response'
      `).run(id);
      this.memory.forgetChat(id);
      // What a watched page said, app routines, and where the calendar's or a meeting's chat was.
      this.db.prepare(`
        DELETE FROM app_watches WHERE json_extract(state, '$.conversationId') = ?1
          OR kind IN (SELECT 'page:' || id FROM routines WHERE conversation_id = ?1)
      `).run(id);
      for (const table of ["routines", "commitments", "alerts"]) this.db.prepare(`DELETE FROM ${table} WHERE conversation_id = ?`).run(id);
      for (const table of ["approvals", "messages", "events"]) {
        this.db.prepare(`DELETE FROM ${table} WHERE run_id IN (SELECT id FROM runs WHERE conversation_id = ?)`).run(id);
      }
      this.db.prepare("DELETE FROM runs WHERE conversation_id = ?").run(id);
      this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
    });
  }

  /** Whether the owner ever chatted here, also when they deleted those chats since. */
  everChatted(): boolean {
    return this.db.prepare("SELECT 1 FROM conversations UNION ALL SELECT 1 FROM background_usage WHERE kind = 'deleted-chat' LIMIT 1").get() !== undefined;
  }

  listRuns(conversationId: string): Run[] {
    return this.db.prepare("SELECT body FROM runs WHERE conversation_id = ? ORDER BY rowid").all(conversationId).map(decode<Run>);
  }

  /** The parts of one request that other bots were asked for. */
  teamRuns(leadId: string): Run[] {
    return this.db.prepare("SELECT body FROM runs WHERE json_extract(body, '$.origin.type') = 'team' AND json_extract(body, '$.origin.runId') = ? ORDER BY rowid").all(leadId).map(decode<Run>);
  }

  getRun(id: string): Run | undefined {
    return optional(this.db.prepare("SELECT body FROM runs WHERE id = ?").get(id));
  }

  nextQueuedRun(conversationId: string, lane: Lane): Run | undefined {
    return optional(this.db.prepare(
      "SELECT body FROM runs WHERE conversation_id = ? AND lane = ? AND status = 'queued' ORDER BY rowid LIMIT 1",
    ).get(conversationId, lane));
  }

  /** The latest finished runs across every conversation, each with its conversation. A part another bot asked for is news only to that bot. */
  // ponytail: sorts every finished run's JSON on each Inbox poll; add an indexed finished_at column if runs pile up.
  recentRuns(limit: number): Array<{ run: Run; conversation: Conversation }> {
    return this.db.prepare(`
      SELECT runs.body AS run, conversations.body AS conversation FROM runs JOIN conversations ON conversations.id = runs.conversation_id
      WHERE runs.status = 'finished' AND COALESCE(json_extract(runs.body, '$.origin.type'), '') != 'team' ORDER BY json_extract(runs.body, '$.finishedAt') DESC, runs.rowid DESC LIMIT ?
    `).all(limit).map((row) => ({ run: JSON.parse(String(row.run)) as Run, conversation: JSON.parse(String(row.conversation)) as Conversation }));
  }

  /** Tokens spent by a background summary or learning call, a web search, a watched page or a research helper, counted against the Dual's daily limit. */
  recordBackgroundUsage(entry: {
    counterpartId: string; settings: Pick<Settings, "provider" | "baseUrl" | "model">; kind: "summary" | "learning" | "search" | "watch" | "research" | "alert";
    inputTokens: number; outputTokens: number; createdAt: number;
  }): void {
    this.db.prepare(`
      INSERT INTO background_usage (counterpart_id, provider, service, model, kind, input_tokens, output_tokens, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(entry.counterpartId, entry.settings.provider, presetOf(entry.settings).id, entry.settings.model, entry.kind, entry.inputTokens, entry.outputTokens, entry.createdAt);
  }

  /** The owner's messages to a counterpart since a time, and the tokens all of its runs and background jobs took. */
  // A run can last for days, so tokens count when they were spent. The model_responses index keeps this quick.
  usage(counterpartId: string, since: number): { messages: number; inputTokens: number; outputTokens: number } {
    const row = this.db.prepare(`
      WITH mine AS (
        SELECT runs.id, json_extract(runs.body, '$.createdAt') AS created, json_extract(runs.body, '$.origin.type') AS origin
        FROM runs JOIN conversations ON conversations.id = runs.conversation_id
        WHERE conversations.counterpart_id = ?1 AND COALESCE(json_extract(runs.body, '$.finishedAt'), ?2) >= ?2
      )
      SELECT (SELECT COUNT(*) FROM mine WHERE created >= ?2 AND COALESCE(origin, 'message') IN ('message', 'speech')) AS messages,
        COALESCE(SUM(json_extract(events.body, '$.data.event.inputTokens')), 0) AS input,
        COALESCE(SUM(json_extract(events.body, '$.data.event.outputTokens')), 0) AS output
      FROM events JOIN mine ON mine.id = events.run_id WHERE json_extract(events.body, '$.data.event.type') = 'model.response'
        AND json_extract(events.body, '$.at') >= ?2
    `).get(counterpartId, since)!;
    const background = this.db.prepare(`
      SELECT COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output
      FROM background_usage WHERE counterpart_id = ? AND created_at >= ?
    `).get(counterpartId, since)!;
    return {
      messages: Number(row.messages),
      inputTokens: Number(row.input) + Number(background.input),
      outputTokens: Number(row.output) + Number(background.output),
    };
  }

  /** What a counterpart did beyond reading, newest first, with who or what allowed it. */
  // ponytail: reads the counterpart's whole log; asked for only when the list opens. Index decisions if it gets slow.
  audit(counterpartId: string, before: number, limit: number): AuditEntry[] {
    const rows = this.db.prepare(`
      SELECT events.seq, events.run_id AS run, events.body, json_extract(runs.body, '$.origin.type') AS origin, conversations.body AS chat
      FROM conversations JOIN events ON events.conversation_id = conversations.id JOIN runs ON runs.id = events.run_id
      WHERE conversations.counterpart_id = ? AND events.seq < ?
        AND json_extract(events.body, '$.data.event.type') = 'policy.decision' AND json_extract(events.body, '$.data.event.actionClass') != 'read'
      ORDER BY events.seq DESC LIMIT ?
    `).all(counterpartId, before, limit);
    // A model can reuse a call id in a later step, so the call is the last one before the decision and the result the first after.
    const near = (compare: "<" | ">", order: "ASC" | "DESC") => this.db.prepare(`
      SELECT body FROM events WHERE run_id = ? AND seq ${compare} ? AND json_extract(body, '$.data.event.callId') = ?
        AND json_extract(body, '$.data.event.type') = ? ORDER BY seq ${order} LIMIT 1
    `);
    const call = near("<", "DESC");
    const result = near(">", "ASC");
    const eventOf = (row: Row | undefined) => row && (decode<{ data: { event: Record<string, unknown> } }>(row)).data.event;
    return rows.map((row) => {
      const decision = eventOf(row)!;
      const at = [row.run!, row.seq!, String(decision.callId)] as const;
      const input = (eventOf(call.get(...at, "tool.call"))?.input ?? {}) as Record<string, unknown>;
      const allowed = decision.result === "allowed" || decision.result === "approved";
      const ended = allowed ? eventOf(result.get(...at, "tool.result")) : undefined;
      const grant = decision.grant === CHAT_GRANT ? "this chat" : typeof decision.grant === "string" ? this.grants.folderOf(decision.grant) : undefined;
      const chat = JSON.parse(String(row.chat)) as Conversation;
      return {
        seq: Number(row.seq), at: Number(decision.at), conversationId: chat.id, title: chat.title, tool: String(decision.tool),
        input: Object.fromEntries(["path", "account", "action"].flatMap((key) => typeof input[key] === "string" ? [[key, input[key].slice(0, 300)]] : [])),
        origin: String(row.origin ?? "message"), result: String(decision.result),
        ...(grant !== undefined && { grant }), ...(ended && { outcome: ended.isError ? "failed" as const : "done" as const }),
      };
    });
  }

  /** Tokens used on each of the last `days` days, by counterpart and model. */
  // ponytail: reads the JSON of every event of those days' runs; asked for only when Spending opens. Keep daily totals if it gets slow.
  spending(days: number, now: number): Spending {
    const list = Array.from({ length: days }, (_, index) => {
      const date = new Date(now);
      date.setDate(date.getDate() - (days - 1 - index));
      return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
    });
    const rows = this.db.prepare(`
      SELECT day, counterpart, provider, service, model, SUM(input) AS input, SUM(output) AS output FROM (
        SELECT date(json_extract(events.body, '$.at') / 1000, 'unixepoch', 'localtime') AS day, conversations.counterpart_id AS counterpart,
          COALESCE(json_extract(runs.body, '$.counterpart.provider'), '') AS provider, json_extract(runs.body, '$.counterpart.service') AS service, COALESCE(json_extract(runs.body, '$.counterpart.model'), '') AS model,
          json_extract(events.body, '$.data.event.inputTokens') AS input, json_extract(events.body, '$.data.event.outputTokens') AS output
        FROM runs CROSS JOIN events ON events.run_id = runs.id JOIN conversations ON conversations.id = events.conversation_id
        WHERE json_extract(events.body, '$.data.event.type') = 'model.response' AND COALESCE(json_extract(runs.body, '$.finishedAt'), ?1) >= ?1
        UNION ALL
        SELECT date(created_at / 1000, 'unixepoch', 'localtime'), counterpart_id, provider, service, model, input_tokens, output_tokens
        FROM background_usage WHERE created_at >= ?1
      ) GROUP BY 1, 2, 3, 4, 5 HAVING day >= ?2 ORDER BY 1, 2, 3, 4, 5
    `).all(now - (days + 1) * 86_400_000, list[0]!);
    return { days: list, rows: rows.map((row) => ({
      day: String(row.day), counterpartId: String(row.counterpart), provider: String(row.provider), ...(row.service != null && { service: String(row.service) }), model: String(row.model),
      inputTokens: Number(row.input), outputTokens: Number(row.output),
    })) };
  }

  unfinishedRuns(): Run[] {
    return this.db.prepare("SELECT body FROM runs WHERE status IN ('queued', 'running') ORDER BY rowid").all().map(decode<Run>);
  }

  saveRun(run: Run): void {
    this.db.prepare(`
      INSERT INTO runs (id, conversation_id, lane, status, body) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET lane = excluded.lane, status = excluded.status, body = excluded.body
    `).run(run.id, run.conversationId, run.lane, run.status, JSON.stringify(run));
  }

  listMessages(conversationId: string): StoredMessage[] {
    return this.db.prepare(`
      SELECT m.id, m.run_id, m.created_at, m.body
      FROM messages m JOIN runs r ON r.id = m.run_id
      WHERE r.conversation_id = ?
      ORDER BY r.rowid, m.id
    `).all(conversationId).map(storedMessage);
  }

  modelHistory(runId: string): MessageParam[] {
    return this.historyRows(runId).map(({ message }) => message);
  }

  hasEarlierUnfinishedRun(runId: string): boolean {
    return this.db.prepare(`
      SELECT 1 FROM runs r JOIN runs current ON current.id = ? AND current.conversation_id = r.conversation_id
      WHERE r.rowid < current.rowid AND r.status != 'finished' LIMIT 1
    `).get(runId) !== undefined;
  }

  /** The message that began a run, after the requests it goes on with when the owner only told it to continue. */
  requestsBehind(runId: string): StoredMessage[] {
    const first = this.db.prepare("SELECT id, run_id, created_at, body FROM messages WHERE run_id = ? ORDER BY id LIMIT 1");
    const before = this.db.prepare(`
      SELECT r.id, CASE WHEN json_extract(r.body, '$.origin.page') IS NOT NULL THEN 'page' ELSE COALESCE(json_extract(r.body, '$.origin.type'), 'message') END AS origin
      FROM runs r JOIN runs current ON current.id = ? AND current.conversation_id = r.conversation_id
      WHERE r.rowid < current.rowid AND r.lane = 'normal' ORDER BY r.rowid DESC LIMIT 1
    `);
    const found: StoredMessage[] = [];
    for (let id: string | undefined = runId; id;) {
      const row = first.get(id);
      if (!row) break;
      const request = storedMessage(row);
      found.unshift(request);
      if (firstPlainText(request.message.content) !== CONTINUE_TEXT) break;
      const earlier: Row | undefined = before.get(id);
      // Never what someone else wrote.
      id = earlier && (earlier.origin === "message" || earlier.origin === "schedule" || earlier.origin === "job") ? String(earlier.id) : undefined;
    }
    return found;
  }

  /** Runs in the same conversation queued after this one. */
  runsQueuedAfter(runId: string): string[] {
    return this.db.prepare(`
      SELECT r.id FROM runs r JOIN runs current ON current.id = ? AND current.conversation_id = r.conversation_id
      WHERE r.rowid > current.rowid
    `).all(runId).map((row) => String(row.id));
  }

  historyRows(runId: string, afterRunId?: string): StoredMessage[] {
    // Keep queued messages out of earlier runs. A run without a model response stays visible in the transcript.
    // A run from the other lane that was queued later but finished before this one started happened first, so it
    // is history too. What strangers wrote reached only the tool-free draft it was for: later runs can have tools, so
    // they see a note in its place, and a meeting's notes without the transcript they were written from. Compaction never
    // advances past this run while it is unfinished, so nothing is skipped.
    return this.db.prepare(`
      SELECT m.id, m.run_id, m.created_at, CASE
        WHEN m.role = 'user' AND r.id != current.id AND (json_extract(r.body, '$.origin.page') IS NOT NULL
          OR (json_extract(r.body, '$.origin.type') = 'connector' AND json_extract(r.body, '$.origin.routineId') IS NOT NULL)) THEN ?
        WHEN m.role = 'user' AND r.id != current.id AND json_extract(r.body, '$.origin.event') = 'meeting_ended' THEN
          json_set(m.body, '$.content', substr(json_extract(m.body, '$.content'), 1, instr(json_extract(m.body, '$.content'), '<transcript>') - 1)
            || '(The transcript is left out here.)')
        ELSE m.body END AS body
      FROM messages m
      JOIN runs r ON r.id = m.run_id
      JOIN runs current ON current.id = ? AND current.conversation_id = r.conversation_id
      WHERE r.id = current.id OR (
        r.status = 'finished'
        AND (r.rowid < current.rowid OR json_extract(r.body, '$.finishedAt') <= json_extract(current.body, '$.startedAt'))
        AND r.rowid > COALESCE((SELECT rowid FROM runs WHERE id = ?), 0)
        AND EXISTS (SELECT 1 FROM messages WHERE run_id = r.id AND role = 'assistant')
      )
      ORDER BY r.id = current.id, r.rowid, m.id
    `).all(JSON.stringify(PAST_APP_EVENT), runId, afterRunId ?? null).map(storedMessage);
  }

  appendMessage(runId: string, createdAt: number, message: MessageParam): void {
    this.db.prepare("INSERT INTO messages (run_id, role, created_at, body) VALUES (?, ?, ?, ?)")
      .run(runId, message.role, createdAt, JSON.stringify(message));
  }

  listApprovals(conversationId: string): Approval[] {
    return this.db.prepare(`
      SELECT a.body FROM approvals a JOIN runs r ON r.id = a.run_id WHERE r.conversation_id = ? ORDER BY a.rowid
    `).all(conversationId).map(decode<Approval>);
  }

  getApproval(id: string): Approval | undefined {
    return optional(this.db.prepare("SELECT body FROM approvals WHERE id = ?").get(id));
  }

  pendingApprovals(runId: string): Approval[] {
    return this.db.prepare("SELECT body FROM approvals WHERE run_id = ? AND status = 'pending'").all(runId).map(decode<Approval>);
  }

  /** Every question the owner has not answered yet, with the chat it is in. */
  openApprovals(): Array<{ conversationId: string; tool: string }> {
    return this.db.prepare(`
      SELECT r.conversation_id AS conversationId, json_extract(a.body, '$.tool') AS tool FROM approvals a JOIN runs r ON r.id = a.run_id WHERE a.status = 'pending'
    `).all().map(({ conversationId, tool }) => ({ conversationId: String(conversationId), tool: String(tool) }));
  }

  saveApproval(approval: Approval): void {
    this.db.prepare(`
      INSERT INTO approvals (id, run_id, status, body) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status = excluded.status, body = excluded.body
    `).run(approval.id, approval.runId, approval.status, JSON.stringify(approval));
  }

  appendEvent(event: Omit<StreamEvent, "seq">): StreamEvent {
    const result = this.db.prepare("INSERT INTO events (conversation_id, run_id, body) VALUES (?, ?, ?)")
      .run(event.conversationId, event.runId, JSON.stringify(event));
    return { ...event, seq: Number(result.lastInsertRowid) };
  }

  listEvents(conversationId: string, after: number, limit: number, runId?: string): StreamEvent[] {
    const rows = runId === undefined
      ? this.db.prepare("SELECT seq, body FROM events WHERE conversation_id = ? AND seq > ? ORDER BY seq LIMIT ?")
        .all(conversationId, after, limit)
      : this.db.prepare("SELECT seq, body FROM events WHERE run_id = ? AND conversation_id = ? AND seq > ? ORDER BY seq LIMIT ?")
        .all(runId, conversationId, after, limit);
    return rows.map((row) => ({ ...decode<Omit<StreamEvent, "seq">>(row), seq: Number(row.seq) }));
  }

  getSettings(): Settings | undefined {
    return optional(this.db.prepare("SELECT body FROM settings WHERE id = 1").get());
  }

  saveSettings(settings: Settings): void {
    this.db.prepare("INSERT INTO settings (id, body) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body")
      .run(JSON.stringify(settings));
  }
}
