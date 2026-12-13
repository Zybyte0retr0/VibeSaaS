import type { Queryable } from './database.ts';

export const agentChatMigration = {
  version: 1014,
  sql: `
    ALTER TABLE agent_connection ADD UNIQUE (id, owner_id);
    CREATE TABLE agent_chat (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL,
      connection_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      keep_history boolean NOT NULL DEFAULT false,
      retention_days smallint,
      CHECK ((NOT keep_history AND retention_days IS NULL) OR
             (keep_history AND retention_days IS NOT NULL AND retention_days IN (7, 30, 90))),
      FOREIGN KEY (connection_id, owner_id) REFERENCES agent_connection(id, owner_id) ON DELETE CASCADE,
      UNIQUE (owner_id, connection_id),
      UNIQUE (id, owner_id, connection_id)
    );
    INSERT INTO agent_chat (owner_id, connection_id) SELECT owner_id, id FROM agent_connection;

    ALTER TABLE agent_job ADD COLUMN chat_id uuid,
      ADD CHECK (chat_id IS NULL OR connection_id IS NOT NULL),
      ADD FOREIGN KEY (chat_id, owner_id, connection_id) REFERENCES agent_chat(id, owner_id, connection_id);

    -- A limpeza da auditoria de sete dias não controla a retenção das mensagens.
    CREATE TABLE agent_chat_message (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      chat_id uuid NOT NULL REFERENCES agent_chat(id) ON DELETE CASCADE,
      attempt_id uuid NOT NULL,
      role text NOT NULL CHECK (role IN ('user', 'assistant')),
      body text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
      UNIQUE (chat_id, attempt_id, role)
    );
    CREATE INDEX agent_chat_message_expiry ON agent_chat_message(expires_at);
  `
} as const;

// Called under the device and connection locks, including repeated announcements.
export async function ensureAgentChat(tx: Queryable, owner: string, connection: string) {
  await tx.query(`
    INSERT INTO agent_chat (owner_id, connection_id) VALUES ($1, $2)
    ON CONFLICT (owner_id, connection_id) DO NOTHING
  `, [owner, connection]);
}
