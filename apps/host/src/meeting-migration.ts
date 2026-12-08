// The prep cache for each conversation's latest prepared meeting: what memory held about it shortly before it began.
export const meetingMigration = `
  CREATE TABLE meeting_preps (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id),
    body TEXT NOT NULL
  ) STRICT;
`;
