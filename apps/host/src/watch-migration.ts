// What each app watch has already seen, as JSON its watch reads.
export const watchMigration = `
  CREATE TABLE app_watches (
    kind TEXT PRIMARY KEY,
    state TEXT NOT NULL
  ) STRICT;
`;
