import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import type { Store, StoredMessage } from "@opendual/core/store";
import type { MessageParam } from "@opendual/core/types";
import type { Approval, Conversation, Lane, Run, Settings, StreamEvent } from "@opendual/protocol";
import { migrations } from "./migrations.ts";
import { MemoryStore } from "./memory.ts";
import { ScheduleStore, type ScheduledRunKind } from "./scheduling.ts";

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

export class SqliteStore implements Store {
  private readonly db: DatabaseSync;
  readonly memory: MemoryStore;
  readonly schedule: ScheduleStore;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.memory = new MemoryStore(this.db);
    this.schedule = new ScheduleStore(this.db);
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

  transaction<T>(write: () => T): T {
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

  listConversations(): Conversation[] {
    return this.db.prepare("SELECT body FROM conversations ORDER BY rowid DESC").all().map(decode<Conversation>);
  }

  getConversation(id: string): Conversation | undefined {
    return optional(this.db.prepare("SELECT body FROM conversations WHERE id = ?").get(id));
  }

  createConversation(conversation: Conversation): void {
    this.db.prepare("INSERT INTO conversations (id, body) VALUES (?, ?)").run(conversation.id, JSON.stringify(conversation));
  }

  listRuns(conversationId: string): Run[] {
    return this.db.prepare("SELECT body FROM runs WHERE conversation_id = ? ORDER BY rowid").all(conversationId).map(decode<Run>);
  }

  getRun(id: string): Run | undefined {
    return optional(this.db.prepare("SELECT body FROM runs WHERE id = ?").get(id));
  }

  nextQueuedRun(conversationId: string, lane: Lane): Run | undefined {
    return optional(this.db.prepare(
      "SELECT body FROM runs WHERE conversation_id = ? AND lane = ? AND status = 'queued' ORDER BY rowid LIMIT 1",
    ).get(conversationId, lane));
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
    // is history too. Compaction never advances past this run while it is unfinished, so nothing is skipped.
    return this.db.prepare(`
      SELECT m.id, m.run_id, m.created_at, m.body FROM messages m
      JOIN runs r ON r.id = m.run_id
      JOIN runs current ON current.id = ? AND current.conversation_id = r.conversation_id
      WHERE r.id = current.id OR (
        r.status = 'finished'
        AND (r.rowid < current.rowid OR json_extract(r.body, '$.finishedAt') <= json_extract(current.body, '$.startedAt'))
        AND r.rowid > COALESCE((SELECT rowid FROM runs WHERE id = ?), 0)
        AND EXISTS (SELECT 1 FROM messages WHERE run_id = r.id AND role = 'assistant')
      )
      ORDER BY r.id = current.id, r.rowid, m.id
    `).all(runId, afterRunId ?? null).map(storedMessage);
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

  /** The kind of scheduled run, for runs a routine started. */
  runKind(runId: string): ScheduledRunKind | undefined {
    return this.schedule.runKind(runId);
  }

  /** Codex keeps its own copy of a conversation; this is the id of that thread. */
  codexThread(conversationId: string): string | undefined {
    const row = this.db.prepare("SELECT thread_id FROM codex_threads WHERE conversation_id = ?").get(conversationId);
    return row && String(row.thread_id);
  }

  saveCodexThread(conversationId: string, threadId: string | undefined): void {
    if (threadId === undefined) this.db.prepare("DELETE FROM codex_threads WHERE conversation_id = ?").run(conversationId);
    else this.db.prepare("INSERT INTO codex_threads (conversation_id, thread_id) VALUES (?, ?) ON CONFLICT(conversation_id) DO UPDATE SET thread_id = excluded.thread_id").run(conversationId, threadId);
  }

  getSettings(): Settings | undefined {
    return optional(this.db.prepare("SELECT body FROM settings WHERE id = 1").get());
  }

  saveSettings(settings: Settings): void {
    this.db.prepare("INSERT INTO settings (id, body) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body")
      .run(JSON.stringify(settings));
  }
}
