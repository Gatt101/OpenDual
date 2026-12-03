export const codexMigration = `
  CREATE TABLE codex_threads (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id),
    thread_id TEXT NOT NULL
  ) STRICT;
`;
