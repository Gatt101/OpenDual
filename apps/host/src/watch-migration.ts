// What each app watch has already seen, and the conversation its runs and meeting preps go to.
export const watchMigration = `
  CREATE TABLE app_watches (
    kind TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    seen TEXT NOT NULL
  ) STRICT;
`;
