export const threadMigration = {
  version: 1003,
  sql: `
    CREATE TABLE channel_reply (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      parent_id bigint NOT NULL REFERENCES message(id) ON DELETE CASCADE,
      author_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX channel_reply_history ON channel_reply(parent_id, id DESC);
  `
} as const;
