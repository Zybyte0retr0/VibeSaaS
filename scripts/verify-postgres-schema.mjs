import { existsSync } from 'node:fs';
import { migrations } from '../apps/web/src/migrations.ts';
import { agentAuditMigration, dispatchGrantMigration } from '../apps/web/src/agent-migration.ts';

const ordered = migrations.map((sql, index) => ({ version: index + 1, sql }));
ordered.push(agentAuditMigration);
const dmPath = new URL('../apps/web/src/dm-migration.ts', import.meta.url);
if (existsSync(dmPath)) ordered.push((await import(dmPath.href)).dmMigration);
ordered.push(dispatchGrantMigration);
if (new Set(ordered.map(item => item.version)).size !== ordered.length) {
  throw new Error('Identificadores de migração duplicados.');
}

process.stdout.write(`\\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE IF NOT EXISTS talkbyte_migration (
  version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
);
LOCK TABLE talkbyte_migration IN EXCLUSIVE MODE;
`);
for (const { version, sql } of ordered) {
  process.stdout.write(`
SELECT EXISTS (SELECT 1 FROM talkbyte_migration WHERE version = ${version}) AS applied \\gset
\\if :applied
\\else
${sql}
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
BEGIN
  INSERT INTO account (email, name, password) VALUES ('fixture-owner', 'Owner', 'fixture') RETURNING id INTO fixture_owner;
  INSERT INTO account (email, name, password) VALUES ('fixture-outsider', 'Outsider', 'fixture') RETURNING id INTO outsider;
  INSERT INTO workspace (owner_id, name) VALUES (fixture_owner, 'Fixture workspace') RETURNING id INTO fixture_workspace;
  IF EXISTS (SELECT FROM workspace_access WHERE workspace_id = fixture_workspace AND account_id = outsider) THEN
    RAISE EXCEPTION 'Unexpected workspace access';
  END IF;
  INSERT INTO device (workspace_id, name, token_hash)
    VALUES (fixture_workspace, 'Fixture device', 'fixture-device') RETURNING id INTO fixture_device;
  INSERT INTO agent_job (owner_id, workspace_id, device_id, model)
    VALUES (fixture_owner, fixture_workspace, fixture_device, 'fixture-model') RETURNING id INTO fixture_job;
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
