// A3 · Chat individual por IA. Um chat por conexão (computador × adaptador × modelo) do dono do workspace. O adaptador é texto livre
// (formato conferido), para que provedores novos entrem sem outra migração. O texto só é gravado quando o dono liga o histórico do chat.
// agent_job_active_owner sai: duas IAs (computadores diferentes) respondem ao mesmo tempo. Continua uma execução por computador
// (agent_job_active_device) e o teto por conta passa a ser conferido sob a trava de taxa (agent-sessions.ts).
export const agentChatMigration = {
  version: 1067,
  sql: `
    CREATE TABLE agent_chat (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
      device_id uuid NOT NULL REFERENCES device(id) ON DELETE CASCADE,
      adapter text NOT NULL CHECK (adapter ~ '^[a-z][a-z0-9-]{0,31}$'),
      model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 100),
      retention_days integer CHECK (retention_days IN (7, 30, 90)),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (owner_id, device_id, adapter, model)
    );
    ALTER TABLE agent_job ADD COLUMN chat_id uuid REFERENCES agent_chat(id) ON DELETE SET NULL;
    CREATE INDEX agent_job_chat ON agent_job(chat_id, created_at);
    INSERT INTO agent_chat (owner_id, workspace_id, device_id, adapter, model)
      SELECT DISTINCT owner_id, workspace_id, device_id, adapter, model FROM agent_job;
    UPDATE agent_job j SET chat_id = c.id FROM agent_chat c
      WHERE c.owner_id = j.owner_id AND c.device_id = j.device_id AND c.adapter = j.adapter AND c.model = j.model;
    -- attempt_id sem chave estrangeira: a tentativa some em 7 dias e a mensagem pode durar 90.
    CREATE TABLE agent_chat_message (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      chat_id uuid NOT NULL REFERENCES agent_chat(id) ON DELETE CASCADE,
      attempt_id uuid NOT NULL,
      role text NOT NULL CHECK (role IN ('user', 'assistant')),
      body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 65536),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      expires_at timestamptz NOT NULL,
      UNIQUE (chat_id, attempt_id, role)
    );
    CREATE INDEX agent_chat_message_expiry ON agent_chat_message(expires_at);
    CREATE INDEX agent_chat_message_order ON agent_chat_message(chat_id, created_at);
    DROP INDEX agent_job_active_owner;
    CREATE INDEX agent_job_owner_active ON agent_job(owner_id) WHERE state IN ('pending', 'running', 'cancelling');
  `
} as const;
