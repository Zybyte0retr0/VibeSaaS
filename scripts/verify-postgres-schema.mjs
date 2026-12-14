import { orderedMigrations, prepareMigration } from '../apps/web/src/migration-plan.ts';

process.stdout.write(`\\set ON_ERROR_STOP on
BEGIN;
${prepareMigration};
`);
for (const { version, sql } of orderedMigrations) {
  // Some migrations omit the final semicolon; psql would merge them with the INSERT below.
  const statement = sql.trimEnd().replace(/;?$/, ';');
  process.stdout.write(`
SELECT EXISTS (SELECT 1 FROM talkbyte_migration WHERE version = ${version}) AS applied \\gset
\\if :applied
\\else
${statement}
INSERT INTO talkbyte_migration(version) VALUES (${version});
\\endif
`);
}
process.stdout.write(`
COMMIT;
BEGIN;
DO $test$
DECLARE
  fixture_owner uuid;
  outsider uuid;
  fixture_workspace uuid;
  fixture_device uuid;
  fixture_job uuid;
  fixture_channel uuid;
  fixture_message bigint;
  fixture_project uuid;
BEGIN
  INSERT INTO account (email, name, password) VALUES ('fixture-owner', 'Owner', 'fixture') RETURNING id INTO fixture_owner;
  INSERT INTO account (email, name, password) VALUES ('fixture-outsider', 'Outsider', 'fixture') RETURNING id INTO outsider;
  INSERT INTO workspace (owner_id, name) VALUES (fixture_owner, 'Fixture workspace') RETURNING id INTO fixture_workspace;
  IF EXISTS (SELECT FROM workspace_access WHERE workspace_id = fixture_workspace AND account_id = outsider) THEN
    RAISE EXCEPTION 'Unexpected workspace access';
  END IF;
  INSERT INTO channel (workspace_id, name) VALUES (fixture_workspace, 'fixture') RETURNING id INTO fixture_channel;
  INSERT INTO message (channel_id, author_id, body)
    VALUES (fixture_channel, fixture_owner, 'fixture') RETURNING id INTO fixture_message;
  INSERT INTO channel_reply (parent_id, author_id, body) VALUES (fixture_message, fixture_owner, 'fixture');
  INSERT INTO project (workspace_id, title) VALUES (fixture_workspace, 'fixture') RETURNING id INTO fixture_project;
  INSERT INTO project_task (project_id, title) VALUES (fixture_project, 'fixture');
  DELETE FROM message WHERE id = fixture_message;
  DELETE FROM project WHERE id = fixture_project;
  IF EXISTS (SELECT FROM channel_reply WHERE parent_id = fixture_message)
    OR EXISTS (SELECT FROM project_task WHERE project_id = fixture_project) THEN
    RAISE EXCEPTION 'Dependent records were not deleted';
  END IF;
  INSERT INTO device (workspace_id, name, token_hash)
    VALUES (fixture_workspace, 'Fixture device', 'fixture-device') RETURNING id INTO fixture_device;
  INSERT INTO agent_job (owner_id, workspace_id, device_id, model, dispatched_at)
    VALUES (fixture_owner, fixture_workspace, fixture_device, 'fixture-model', NULL) RETURNING id INTO fixture_job;
  BEGIN
    INSERT INTO agent_job (owner_id, workspace_id, device_id, model)
      VALUES (fixture_owner, fixture_workspace, fixture_device, 'fixture-model');
    RAISE EXCEPTION 'Concurrent job was accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  INSERT INTO agent_job_event (session_id, sequence, state, kind) VALUES (fixture_job, 1, 'pending', 'state');
  BEGIN
    INSERT INTO agent_job_event (session_id, sequence, state, kind) VALUES (fixture_job, 1, 'pending', 'state');
    RAISE EXCEPTION 'Repeated event sequence was accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END;
$test$;
ROLLBACK;
SELECT current_setting('server_version') AS postgres_version, count(*) AS migrations
FROM talkbyte_migration;
`);
