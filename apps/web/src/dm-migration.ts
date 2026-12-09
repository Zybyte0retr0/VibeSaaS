export const dmMigration = {
  version: 1002,
  sql: `
    CREATE TABLE direct_conversation (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
      first_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      second_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (first_id < second_id),
      UNIQUE (workspace_id, first_id, second_id)
    );
    CREATE INDEX direct_conversation_peer ON direct_conversation(workspace_id, second_id);
    CREATE TABLE direct_message (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      conversation_id uuid NOT NULL REFERENCES direct_conversation(id) ON DELETE CASCADE,
      author_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX direct_message_history ON direct_message(conversation_id, id DESC);
    CREATE VIEW direct_access AS
      SELECT c.id, c.workspace_id, participant.account_id, participant.peer_id
      FROM direct_conversation c
      JOIN workspace_access first_member
        ON first_member.workspace_id = c.workspace_id AND first_member.account_id = c.first_id
      JOIN workspace_access second_member
        ON second_member.workspace_id = c.workspace_id AND second_member.account_id = c.second_id
      CROSS JOIN LATERAL (VALUES (c.first_id, c.second_id), (c.second_id, c.first_id)) participant(account_id, peer_id)
      WHERE first_member.role <> 'guest' AND second_member.role <> 'guest';
  `
} as const;
