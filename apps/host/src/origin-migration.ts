// Gives every run from before origins were recorded the origin it can be shown to have, and retires the table that
// held scheduled runs' kinds, which the origin now carries. A run whose first message is the hand-off note was a
// hand-off; a real-time run was speech; anything else was a typed message from an unknown presence.
export const originMigration = `
  UPDATE runs SET body = json_set(body, '$.origin', json_patch(
    json_object('type', 'schedule', 'kind', s.kind), json_object('commitmentId', s.commitment_id)
  )) FROM scheduled_runs s WHERE s.run_id = runs.id;
  UPDATE runs SET body = json_set(body, '$.origin', json_object('type', 'hand_off'))
  WHERE json_type(body, '$.origin') IS NULL AND instr((
    SELECT json_extract(m.body, '$.content') FROM messages m WHERE m.run_id = runs.id ORDER BY m.id LIMIT 1
  ), '[Note from the OpenDual host, not typed by the owner] During a live turn,') = 1;
  UPDATE runs SET body = json_set(body, '$.origin', json_object('type', CASE lane WHEN 'realtime' THEN 'speech' ELSE 'message' END))
  WHERE json_type(body, '$.origin') IS NULL;
  DROP TABLE scheduled_runs;
`;
