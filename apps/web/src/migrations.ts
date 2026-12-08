export const migrations = [
  `
      CREATE TABLE IF NOT EXISTS account (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text UNIQUE NOT NULL,
        name text NOT NULL,
        password text NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspace (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id uuid UNIQUE NOT NULL REFERENCES account(id) ON DELETE CASCADE,
        name text NOT NULL
      );
      CREATE TABLE IF NOT EXISTS session (
        token_hash text PRIMARY KEY,
        account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL DEFAULT now() + interval '1 day'
      );
      CREATE TABLE IF NOT EXISTS channel (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
        name text NOT NULL,
        UNIQUE (workspace_id, name)
      );
      CREATE TABLE IF NOT EXISTS message (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        channel_id uuid NOT NULL REFERENCES channel(id) ON DELETE CASCADE,
        author_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
        body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS message_channel_order ON message(channel_id, id DESC);
    `,
  `
      CREATE TABLE IF NOT EXISTS organization (
        workspace_id uuid PRIMARY KEY REFERENCES workspace(id) ON DELETE CASCADE
      );
      INSERT INTO organization (workspace_id) SELECT id FROM workspace ON CONFLICT DO NOTHING;
      CREATE TABLE IF NOT EXISTS membership (
        workspace_id uuid NOT NULL REFERENCES organization(workspace_id) ON DELETE CASCADE,
        account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
        role text NOT NULL CHECK (role IN ('administrator', 'member', 'guest')),
        PRIMARY KEY (workspace_id, account_id)
      );
      CREATE INDEX IF NOT EXISTS membership_by_account ON membership(account_id);
      CREATE OR REPLACE VIEW workspace_access AS
        SELECT id AS workspace_id, owner_id AS account_id, 'owner'::text AS role FROM workspace
        UNION ALL SELECT workspace_id, account_id, role FROM membership;
      CREATE TABLE IF NOT EXISTS invitation (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id uuid NOT NULL REFERENCES organization(workspace_id) ON DELETE CASCADE,
        creator_id uuid REFERENCES account(id) ON DELETE SET NULL,
        token_hash text UNIQUE NOT NULL,
        role text NOT NULL CHECK (role IN ('administrator', 'member', 'guest')),
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
        revoked_at timestamptz,
        used_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS invitation_by_workspace ON invitation(workspace_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS device_pairing (
        token_hash text PRIMARY KEY,
        workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
      );
      CREATE TABLE IF NOT EXISTS device (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
        name text NOT NULL,
        token_hash text UNIQUE NOT NULL,
        last_seen_at timestamptz NOT NULL DEFAULT now(),
        revoked_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS device_workspace ON device(workspace_id);
    `,
  `
    CREATE TABLE bridge_request (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      device_id uuid NOT NULL REFERENCES device(id) ON DELETE CASCADE,
      operation text NOT NULL CHECK (operation = 'bridge.status'),
      state text NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'approved', 'denied', 'cancelled')),
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL DEFAULT now() + interval '5 minutes',
      resolved_at timestamptz
    );
    CREATE INDEX bridge_request_device ON bridge_request(device_id, created_at DESC);
  `,
  `
    CREATE TABLE remote_session (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      device_id uuid NOT NULL REFERENCES device(id) ON DELETE CASCADE,
      operation text NOT NULL CHECK (operation = 'bridge.probe'),
      state text NOT NULL DEFAULT 'pending' CHECK (
        state IN ('pending', 'running', 'completed', 'denied', 'cancelled', 'expired', 'revoked')
      ),
      sequence integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL DEFAULT now() + interval '5 minutes'
    );
    CREATE INDEX remote_session_device ON remote_session(device_id, created_at DESC);
    CREATE UNIQUE INDEX remote_session_one_active ON remote_session(device_id)
      WHERE state IN ('pending', 'running');
    CREATE TABLE remote_session_event (
      session_id uuid NOT NULL REFERENCES remote_session(id) ON DELETE CASCADE,
      sequence integer NOT NULL,
      state text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (session_id, sequence)
    );
  `,
  `
    CREATE TABLE feed_entry (
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      url text NOT NULL,
      title text NOT NULL,
      imported_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (account_id, url)
    );
    CREATE INDEX feed_entry_recent ON feed_entry(account_id, imported_at DESC, url);
  `,
  `
    CREATE TABLE agent_job (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
      device_id uuid NOT NULL REFERENCES device(id) ON DELETE CASCADE,
      adapter text NOT NULL DEFAULT 'ollama' CHECK (adapter = 'ollama'),
      operation text NOT NULL DEFAULT 'agent.text.generate' CHECK (operation = 'agent.text.generate'),
      model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 100),
      state text NOT NULL DEFAULT 'pending' CHECK (state IN (
        'pending', 'running', 'cancelling', 'completed', 'cancelled', 'denied',
        'failed', 'revoked', 'expired', 'interrupted'
      )),
      sequence integer NOT NULL DEFAULT 1 CHECK (sequence BETWEEN 1 AND 514),
      output_bytes integer NOT NULL DEFAULT 0 CHECK (output_bytes BETWEEN 0 AND 65536),
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL DEFAULT now() + interval '90 seconds',
      finished_at timestamptz,
      end_reason text
    );
    CREATE UNIQUE INDEX agent_job_active_owner ON agent_job(owner_id)
      WHERE state IN ('pending', 'running', 'cancelling');
    CREATE UNIQUE INDEX agent_job_active_device ON agent_job(device_id)
      WHERE state IN ('pending', 'running', 'cancelling');
    CREATE INDEX agent_job_finished ON agent_job(finished_at);
    CREATE TABLE agent_job_event (
      session_id uuid NOT NULL REFERENCES agent_job(id) ON DELETE CASCADE,
      sequence integer NOT NULL,
      state text NOT NULL,
      kind text NOT NULL CHECK (kind IN ('state', 'text')),
      reason text,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (session_id, sequence)
    );
  `,
] as const;
