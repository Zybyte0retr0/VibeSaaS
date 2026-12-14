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

// Dono da execução. Aditiva: instância, validade do lease e época (incrementada a cada recuperação).
// Linhas antigas ficam sem dono e sem lease: contam como vencidas.
export const agentLeaseMigration = {
  version: 1028,
  sql: `
    ALTER TABLE agent_job
      ADD COLUMN owner_instance text,
      ADD COLUMN lease_until timestamptz,
      ADD COLUMN epoch integer NOT NULL DEFAULT 0;
  `
} as const;
