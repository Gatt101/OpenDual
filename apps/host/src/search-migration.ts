// Search over memory: an FTS5 keyword index of facts and conversation summaries, kept in step by triggers, and a
// column on each for its embedding and the model that made it. A row with no embedding, or one from another model,
// is still found by keyword.
export const searchMigration = `
  CREATE VIRTUAL TABLE memory_search USING fts5(text, kind UNINDEXED, ref UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
  INSERT INTO memory_search (text, kind, ref) SELECT fact, 'fact', search_text FROM memory_facts;
  INSERT INTO memory_search (text, kind, ref)
    SELECT json_extract(body, '$.summary'), 'summary', through_run_id FROM history_compactions;
  CREATE TRIGGER memory_fact_added AFTER INSERT ON memory_facts BEGIN
    INSERT INTO memory_search (text, kind, ref) VALUES (new.fact, 'fact', new.search_text);
  END;
  CREATE TRIGGER memory_fact_forgotten AFTER DELETE ON memory_facts BEGIN
    DELETE FROM memory_search WHERE kind = 'fact' AND ref = old.search_text;
  END;
  CREATE TRIGGER history_compaction_added AFTER INSERT ON history_compactions BEGIN
    INSERT INTO memory_search (text, kind, ref) VALUES (json_extract(new.body, '$.summary'), 'summary', new.through_run_id);
  END;
  ALTER TABLE memory_facts ADD COLUMN vector BLOB;
  ALTER TABLE memory_facts ADD COLUMN vector_model TEXT;
  ALTER TABLE history_compactions ADD COLUMN vector BLOB;
  ALTER TABLE history_compactions ADD COLUMN vector_model TEXT;
`;
