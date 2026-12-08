export const laneMigration = `
  ALTER TABLE runs ADD COLUMN lane TEXT NOT NULL DEFAULT 'normal' CHECK (lane IN ('normal', 'realtime'));
  UPDATE runs SET body = json_set(body, '$.lane', 'normal') WHERE json_type(body, '$.lane') IS NULL;
  DROP INDEX one_running_run;
  CREATE UNIQUE INDEX one_running_run_per_lane ON runs(conversation_id, lane) WHERE status = 'running';
  CREATE INDEX conversation_lane_runs ON runs(conversation_id, lane, status);
`;
