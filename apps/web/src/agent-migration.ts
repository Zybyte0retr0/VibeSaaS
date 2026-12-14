export const agentAuditMigration = {
  version: 1001,
  sql: `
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
  `
} as const;

export const dispatchGrantMigration = {
  version: 1005,
  sql: `
    ALTER TABLE agent_job
      ADD COLUMN dispatch_hash text,
      ADD COLUMN dispatch_expires_at timestamptz,
      ADD COLUMN dispatched_at timestamptz;
  `
} as const;

export const gatewayMigration = {
  version: 1012,
  sql: `
    CREATE TABLE agent_connection (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL REFERENCES account ON DELETE CASCADE,
      device_id uuid NOT NULL REFERENCES device ON DELETE CASCADE,
      adapter_id text NOT NULL CHECK (adapter_id IN ('claude-code','codex','ollama')),
      instance_label text NOT NULL,
      model text NOT NULL,
      version text NOT NULL,
      contract_version integer NOT NULL CHECK (contract_version = 3),
      capabilities jsonb NOT NULL,
      auth_state text NOT NULL CHECK (auth_state IN ('unknown','ok','missing')),
      enabled boolean NOT NULL DEFAULT false,
      last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      revoked_at timestamptz,
      UNIQUE(device_id, adapter_id, instance_label),
      UNIQUE(id, device_id, owner_id, adapter_id, model)
    );
    ALTER TABLE agent_job DROP CONSTRAINT agent_job_adapter_check,
      ADD COLUMN connection_id uuid,
      ADD COLUMN provider_seq integer NOT NULL DEFAULT 0,
      ADD CHECK (connection_id IS NOT NULL OR adapter = 'ollama'),
      ADD FOREIGN KEY (connection_id, device_id, owner_id, adapter, model)
        REFERENCES agent_connection(id, device_id, owner_id, adapter_id, model) ON DELETE CASCADE;
    DROP INDEX agent_job_active_owner;
    DROP INDEX agent_job_active_device;
    CREATE UNIQUE INDEX agent_job_active_owner ON agent_job(owner_id)
      WHERE connection_id IS NULL AND state IN ('pending','running','cancelling');
    CREATE UNIQUE INDEX agent_job_active_device ON agent_job(device_id)
      WHERE connection_id IS NULL AND state IN ('pending','running','cancelling');
    CREATE UNIQUE INDEX agent_job_active_connection ON agent_job(connection_id)
      WHERE state IN ('pending','running','cancelling');
  `
} as const;
