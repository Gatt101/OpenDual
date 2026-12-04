export const schedulingMigration = `
  CREATE TABLE routines (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    due_at INTEGER NOT NULL,
    body TEXT NOT NULL
  ) STRICT;
  CREATE INDEX routines_due ON routines(due_at);
  CREATE TABLE commitments (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    run_id TEXT NOT NULL REFERENCES runs(id),
    body TEXT NOT NULL
  ) STRICT;
  CREATE TABLE scheduled_runs (
    run_id TEXT PRIMARY KEY REFERENCES runs(id),
    kind TEXT NOT NULL,
    commitment_id TEXT REFERENCES commitments(id)
  ) STRICT;
`;
