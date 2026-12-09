import { memoryMigration } from "./memory-migration.ts";
import { schedulingMigration } from "./scheduling-migration.ts";
import { codexMigration } from "./codex-migration.ts";
import { laneMigration } from "./lane-migration.ts";
import { originMigration } from "./origin-migration.ts";
import { searchMigration } from "./search-migration.ts";
import { meetingMigration } from "./meeting-migration.ts";
import { watchMigration } from "./watch-migration.ts";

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
] as const;
