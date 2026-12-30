// Status, silenciar, salvos e "não lida" (status.ts, mutes.ts, saved.ts, read-state.ts). Aditiva: três tabelas novas e uma coluna
// em channel_read e direct_read. Tudo é da própria conta e sai em cascata com a conta, a sala ou a mensagem.
export const statusEmojiCodes = ['💬', '☕', '🍽️', '📅', '🎧', '🚌', '🏠', '🤒', '🌴', '🎯'] as const;

export const personalMigration = {
  version: 1082,
  sql: `
    CREATE TABLE account_status (
      account_id uuid PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
      emoji text NOT NULL CHECK (emoji IN ('💬','☕','🍽️','📅','🎧','🚌','🏠','🤒','🌴','🎯')),
      body text NOT NULL CHECK (char_length(body) <= 80),
      expires_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX account_status_expiry ON account_status (expires_at) WHERE expires_at IS NOT NULL;
    CREATE TABLE account_mute (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      channel_id uuid REFERENCES channel(id) ON DELETE CASCADE,
      conversation_id uuid REFERENCES direct_conversation(id) ON DELETE CASCADE,
      mentions boolean NOT NULL DEFAULT false,
      until_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      CHECK (num_nonnulls(channel_id, conversation_id) = 1)
    );
    CREATE UNIQUE INDEX account_mute_channel ON account_mute (account_id, channel_id) WHERE channel_id IS NOT NULL;
    CREATE UNIQUE INDEX account_mute_direct ON account_mute (account_id, conversation_id) WHERE conversation_id IS NOT NULL;
    CREATE INDEX account_mute_expiry ON account_mute (until_at) WHERE until_at IS NOT NULL;
    CREATE INDEX account_mute_by_channel ON account_mute (channel_id) WHERE channel_id IS NOT NULL;
    CREATE INDEX account_mute_by_direct ON account_mute (conversation_id) WHERE conversation_id IS NOT NULL;
    CREATE TABLE saved_message (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      message_id bigint REFERENCES message(id) ON DELETE CASCADE,
      reply_id bigint REFERENCES channel_reply(id) ON DELETE CASCADE,
      direct_id bigint REFERENCES direct_message(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      done_at timestamptz,
      CHECK (num_nonnulls(message_id, reply_id, direct_id) = 1)
    );
    CREATE UNIQUE INDEX saved_message_channel ON saved_message (account_id, message_id) WHERE message_id IS NOT NULL;
    CREATE UNIQUE INDEX saved_message_thread ON saved_message (account_id, reply_id) WHERE reply_id IS NOT NULL;
    CREATE UNIQUE INDEX saved_message_direct ON saved_message (account_id, direct_id) WHERE direct_id IS NOT NULL;
    CREATE INDEX saved_message_inbox ON saved_message (account_id, id DESC);
    CREATE INDEX saved_message_by_message ON saved_message (message_id) WHERE message_id IS NOT NULL;
    CREATE INDEX saved_message_by_reply ON saved_message (reply_id) WHERE reply_id IS NOT NULL;
    CREATE INDEX saved_message_by_direct ON saved_message (direct_id) WHERE direct_id IS NOT NULL;
    ALTER TABLE channel_read ADD COLUMN held boolean NOT NULL DEFAULT false;
    ALTER TABLE direct_read ADD COLUMN held boolean NOT NULL DEFAULT false
  `
} as const;
