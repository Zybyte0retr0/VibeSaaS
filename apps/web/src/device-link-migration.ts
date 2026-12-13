export const deviceLinkMigration = {
  version: 1013,
  sql: `
    ALTER TABLE session ADD COLUMN family_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
      ADD COLUMN mobile boolean NOT NULL DEFAULT false;
    ALTER TABLE device ADD UNIQUE (id,workspace_id);
    ALTER TABLE workspace ADD UNIQUE (id,owner_id);

    CREATE TABLE device_link_code (
      hash text PRIMARY KEY,
      owner_id uuid NOT NULL, workspace_id uuid NOT NULL, desktop_device_id uuid NOT NULL,
      expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '5 minutes',
      used_at timestamptz,
      FOREIGN KEY (desktop_device_id,workspace_id) REFERENCES device(id,workspace_id) ON DELETE CASCADE,
      FOREIGN KEY (workspace_id,owner_id) REFERENCES workspace(id,owner_id) ON DELETE CASCADE
    );
    CREATE INDEX link_code_expiry ON device_link_code(expires_at);
    CREATE TABLE device_link (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL, workspace_id uuid NOT NULL, desktop_device_id uuid NOT NULL,
      mobile_session_family uuid NOT NULL, label text NOT NULL CHECK (length(label) BETWEEN 1 AND 40),
      expires_at timestamptz NOT NULL, approved_at timestamptz, last_used_at timestamptz, revoked_at timestamptz,
      FOREIGN KEY (desktop_device_id,workspace_id) REFERENCES device(id,workspace_id) ON DELETE CASCADE,
      FOREIGN KEY (workspace_id,owner_id) REFERENCES workspace(id,owner_id) ON DELETE CASCADE,
      UNIQUE (id,desktop_device_id,workspace_id,owner_id)
    );
    CREATE UNIQUE INDEX live_mobile_device ON device_link(desktop_device_id,mobile_session_family)
      WHERE revoked_at IS NULL;
    CREATE INDEX mobile_family ON device_link(mobile_session_family);
    CREATE VIEW active_device_link AS
      SELECT l.* FROM device_link l JOIN session s ON s.family_id=l.mobile_session_family
      JOIN device d ON d.id=l.desktop_device_id
      WHERE s.mobile AND s.account_id=l.owner_id AND s.active_workspace=l.workspace_id
        AND s.expires_at>clock_timestamp() AND l.approved_at IS NOT NULL
        AND l.revoked_at IS NULL AND d.revoked_at IS NULL;

    ALTER TABLE agent_job ADD COLUMN device_link_id uuid,
      ADD CHECK (device_link_id IS NULL OR connection_id IS NOT NULL),
      ADD FOREIGN KEY (device_link_id,device_id,workspace_id,owner_id)
        REFERENCES device_link(id,desktop_device_id,workspace_id,owner_id) ON DELETE CASCADE;
    CREATE INDEX mobile_attempt ON agent_job(device_link_id) WHERE device_link_id IS NOT NULL;
    CREATE TABLE approval_request (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      attempt_id uuid NOT NULL REFERENCES agent_job ON DELETE CASCADE,
      provider_request text NOT NULL CHECK (length(provider_request) BETWEEN 1 AND 80),
      kind text NOT NULL CHECK (kind IN ('read','write','command')),
      summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 160),
      scope text NOT NULL CHECK (length(scope) BETWEEN 1 AND 80),
      created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
      decided_at timestamptz, decided_by_link uuid REFERENCES device_link,
      decision text CHECK (decision IN ('allow','deny','invalidated')),
      delivered_at timestamptz,
      CHECK ((decision IS NULL) = (decided_at IS NULL)),
      UNIQUE(attempt_id,provider_request)
    );
  `
} as const;
