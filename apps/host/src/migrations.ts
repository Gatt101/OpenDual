import { grantMigration } from "./grants.ts";
import { memoryMigration } from "./memory-migration.ts";
import { schedulingMigration } from "./scheduling-migration.ts";
import { codexMigration } from "./codex-migration.ts";
import { laneMigration } from "./lane-migration.ts";
import { originMigration } from "./origin-migration.ts";
import { searchMigration } from "./search-migration.ts";
import { meetingMigration } from "./meeting-migration.ts";
import { watchMigration } from "./watch-migration.ts";
import { counterpartMigration } from "./counterpart-migration.ts";
import { scopedMemoryMigration } from "./scoped-memory-migration.ts";
import { chatSearchMigration } from "./chat-search-migration.ts";
import { chatSearchAttachmentsMigration } from "./chat-search-attachments-migration.ts";
import { memoryAcrossChatsMigration } from "./memory-across-chats-migration.ts";

export const migrations = [
  `
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      body TEXT NOT NULL
    ) STRICT;
    CREATE TABLE runs (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id),
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'finished')),
      body TEXT NOT NULL
    ) STRICT;
    CREATE INDEX conversation_runs ON runs(conversation_id, status);
    CREATE UNIQUE INDEX one_running_run ON runs(conversation_id) WHERE status = 'running';
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES runs(id),
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      created_at INTEGER NOT NULL,
      body TEXT NOT NULL
    ) STRICT;
    CREATE INDEX run_messages ON messages(run_id);
    CREATE TABLE events (
      seq INTEGER PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id),
      run_id TEXT NOT NULL REFERENCES runs(id),
      body TEXT NOT NULL
    ) STRICT;
    CREATE INDEX conversation_events ON events(conversation_id);
    CREATE INDEX run_events ON events(run_id);
    CREATE TABLE approvals (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES runs(id),
      status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'cancelled')),
      body TEXT NOT NULL
    ) STRICT;
    CREATE INDEX run_approvals ON approvals(run_id, status);
    CREATE TABLE settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      body TEXT NOT NULL
    ) STRICT;
  `,
  memoryMigration,
  schedulingMigration,
  codexMigration,
  laneMigration,
  originMigration,
  searchMigration,
  meetingMigration,
  watchMigration,
  counterpartMigration,
  scopedMemoryMigration,
  grantMigration,
  // Codex is only a model now, so it has no threads or file access of its own to keep.
  "DROP TABLE codex_threads; UPDATE settings SET body = json_remove(body, '$.codexSandbox');",
  chatSearchMigration,
  memoryAcrossChatsMigration,
  chatSearchAttachmentsMigration,
  // The owner's Dual: its profession, voice and areas of work. No row until the owner sets it up.
  "CREATE TABLE dual (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL) STRICT;",
  // Web searches count toward a Dual's daily limit too. SQLite cannot change a check, so the table is made again.
  `
    CREATE TABLE usage_with_search (
      id INTEGER PRIMARY KEY,
      counterpart_id TEXT NOT NULL REFERENCES counterparts(id),
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('summary', 'learning', 'search')),
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    INSERT INTO usage_with_search SELECT id, counterpart_id, provider, model, kind, input_tokens, output_tokens, created_at FROM background_usage;
    DROP TABLE background_usage;
    ALTER TABLE usage_with_search RENAME TO background_usage;
    CREATE INDEX background_usage_by_counterpart ON background_usage(counterpart_id, created_at);
  `,
  // What a long task did so far, once its older steps no longer fit: everything up to and including one message.
  `
    CREATE TABLE run_summaries (
      run_id TEXT PRIMARY KEY REFERENCES runs(id),
      through_message_id INTEGER NOT NULL REFERENCES messages(id),
      summary TEXT NOT NULL
    ) STRICT;
  `,
  // Tokens are added up before every model call when a counterpart has a daily limit, and a long task logs thousands of events.
  "CREATE INDEX model_responses ON events(run_id) WHERE json_extract(body, '$.data.event.type') = 'model.response';",
  // Watched pages spend tokens too. The kinds are now checked by the code that writes them, so the next one needs no new table.
  `
    CREATE TABLE usage_of_any_kind (
      id INTEGER PRIMARY KEY,
      counterpart_id TEXT NOT NULL REFERENCES counterparts(id),
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      kind TEXT NOT NULL,
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    INSERT INTO usage_of_any_kind SELECT id, counterpart_id, provider, model, kind, input_tokens, output_tokens, created_at FROM background_usage;
    DROP TABLE background_usage;
    ALTER TABLE usage_of_any_kind RENAME TO background_usage;
    CREATE INDEX background_usage_by_counterpart ON background_usage(counterpart_id, created_at);
  `,
  // Two services can speak the same protocol, so tokens name the service they went to.
  "ALTER TABLE background_usage ADD COLUMN service TEXT;",
  // A shared task's card asks for its parts every few seconds.
  "CREATE INDEX team_runs ON runs(json_extract(body, '$.origin.runId')) WHERE json_extract(body, '$.origin.type') = 'team';",
  // What bots told the owner by themselves.
  `
    CREATE TABLE alerts (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id),
      at INTEGER NOT NULL,
      body TEXT NOT NULL
    ) STRICT;
    CREATE INDEX alerts_by_time ON alerts(at);
    CREATE INDEX alerts_by_chat ON alerts(conversation_id);
  `,
] as const;
