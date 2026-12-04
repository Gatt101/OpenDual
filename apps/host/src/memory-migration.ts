export const memoryMigration = `
  CREATE TABLE memory_facts (
    search_text TEXT PRIMARY KEY,
    fact TEXT NOT NULL
  ) STRICT;
  CREATE TABLE history_compactions (
    through_run_id TEXT PRIMARY KEY REFERENCES runs(id),
    body TEXT NOT NULL
  ) STRICT;
`;
