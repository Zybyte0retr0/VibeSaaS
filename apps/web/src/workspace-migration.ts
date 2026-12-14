// migrate() wraps the schema change and version marker in the same transaction.
export const workspaceMigration = {
  version: 1008,
  sql: `
    LOCK TABLE workspace, organization, membership IN SHARE ROW EXCLUSIVE MODE;
    DO $migration$
    DECLARE
      spaces bigint := (SELECT count(*) FROM workspace);
      links bigint := (SELECT count(*) FROM membership);
    BEGIN
      ALTER TABLE workspace DROP CONSTRAINT workspace_owner_id_key;
      CREATE INDEX workspace_by_owner ON workspace(owner_id);
      INSERT INTO organization(workspace_id) SELECT id FROM workspace ON CONFLICT DO NOTHING;
      ALTER TABLE account ADD COLUMN preferred_workspace uuid REFERENCES workspace(id) ON DELETE SET NULL;
      ALTER TABLE session
        ADD COLUMN active_workspace uuid REFERENCES workspace(id) ON DELETE SET NULL,
        ADD COLUMN scope_version uuid NOT NULL DEFAULT gen_random_uuid();
      UPDATE session SET active_workspace=w.id FROM workspace w WHERE w.owner_id=session.account_id;
      ALTER TABLE membership ADD COLUMN access_version uuid NOT NULL DEFAULT gen_random_uuid();
      IF spaces <> (SELECT count(*) FROM workspace) OR spaces <> (SELECT count(*) FROM organization)
        OR links <> (SELECT count(*) FROM membership)
        OR EXISTS (SELECT FROM membership m JOIN workspace w ON w.id=m.workspace_id WHERE m.account_id=w.owner_id)
        OR EXISTS (SELECT FROM workspace w LEFT JOIN account a ON a.id=w.owner_id WHERE a.id IS NULL)
      THEN RAISE EXCEPTION 'Invalid workspace associations'; END IF;
    END;
    $migration$;

    CREATE FUNCTION validate_membership() RETURNS trigger LANGUAGE plpgsql AS $guard$
    BEGIN
      IF EXISTS (SELECT FROM workspace WHERE id=NEW.workspace_id AND owner_id=NEW.account_id)
        THEN RAISE check_violation USING MESSAGE='Owner already has access'; END IF;
      NEW.access_version := gen_random_uuid();
      RETURN NEW;
    END;
    $guard$;
    CREATE TRIGGER membership_guard BEFORE INSERT OR UPDATE ON membership
      FOR EACH ROW EXECUTE FUNCTION validate_membership();

    CREATE OR REPLACE VIEW workspace_access AS
      SELECT id AS workspace_id, owner_id AS account_id, 'owner'::text AS role, id AS access_version FROM workspace
      UNION ALL SELECT workspace_id, account_id, role, access_version FROM membership;
  `
} as const;
