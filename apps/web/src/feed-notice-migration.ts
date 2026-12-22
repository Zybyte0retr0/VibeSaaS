// Feed, parte 2: avisos (curtida, reação, comentário, resposta, seguir e menção), preferências e índices de busca e listas.
// Aditiva sobre a 1071 e a 1068. O aviso guarda só quem, o quê e onde: nunca o texto da publicação.
// Finalidade própria `feed_people` (desligada por padrão): aparecer na busca por parte do nome, nas listas de seguidores e receber
// menções. Só existe junto de `discoverable`, que continua valendo exatamente o que valia (usuário ou código exato).
export const feedNoticeMigration = {
  version: 1072,
  sql: `
    ALTER TABLE account ADD COLUMN feed_people boolean NOT NULL DEFAULT false;
    ALTER TABLE account ADD CONSTRAINT account_feed_people_check CHECK (NOT feed_people OR discoverable);
    ALTER TABLE consent_record DROP CONSTRAINT consent_record_purpose_check;
    ALTER TABLE consent_record ADD CONSTRAINT consent_record_purpose_check CHECK (purpose IN ('discoverable','presence','age_declaration','feed_people'));

    CREATE TABLE feed_notification (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      actor_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('comment', 'reply', 'like', 'reaction', 'follow', 'mention')),
      post_id bigint REFERENCES post(id) ON DELETE CASCADE,
      comment_id bigint REFERENCES post_comment(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      read_at timestamptz,
      CHECK (account_id <> actor_id),
      CHECK ((kind = 'follow') = (post_id IS NULL)),
      CHECK (kind NOT IN ('comment', 'reply') OR comment_id IS NOT NULL),
      CHECK (kind NOT IN ('like', 'reaction', 'follow') OR comment_id IS NULL)
    );
    -- Alternar curtida, reação, seguir ou menção não empilha avisos.
    CREATE UNIQUE INDEX feed_notification_once ON feed_notification (account_id, actor_id, kind, (COALESCE(post_id, 0)), (COALESCE(comment_id, 0)))
      WHERE kind IN ('like', 'reaction', 'follow', 'mention');
    CREATE INDEX feed_notification_inbox ON feed_notification (account_id, id DESC);
    CREATE INDEX feed_notification_unread ON feed_notification (account_id, id DESC) WHERE read_at IS NULL;
    CREATE INDEX feed_notification_actor ON feed_notification (actor_id, post_id);
    CREATE INDEX feed_notification_post ON feed_notification (post_id);
    CREATE INDEX feed_notification_comment ON feed_notification (comment_id);
    CREATE INDEX feed_notification_age ON feed_notification (created_at);

    ALTER TABLE notification_pref ADD COLUMN feed_comments boolean NOT NULL DEFAULT true;
    ALTER TABLE notification_pref ADD COLUMN feed_reactions boolean NOT NULL DEFAULT true;
    ALTER TABLE notification_pref ADD COLUMN feed_follows boolean NOT NULL DEFAULT true;
    ALTER TABLE notification_pref ADD COLUMN feed_mentions boolean NOT NULL DEFAULT true;

    -- Busca sem extensão: filtros e cursor por índice; o trecho em si é conferido com ILIKE, com teto de tempo.
    CREATE INDEX post_by_kind ON post (kind, created_at DESC, id DESC) WHERE removed_at IS NULL AND kind <> '';
    CREATE INDEX account_discoverable ON account ((username COLLATE "C")) WHERE discoverable;
    CREATE INDEX account_follow_followers ON account_follow (followed_id, created_at DESC, follower_id DESC);
    CREATE INDEX account_follow_following ON account_follow (follower_id, created_at DESC, followed_id DESC);

    -- Trigram só onde a pg_trgm já existe (criada pela 1026); sem ela a busca continua correta, apenas varre.
    DO $search$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
        CREATE INDEX IF NOT EXISTS post_body_trgm ON post USING gin (body gin_trgm_ops) WHERE removed_at IS NULL;
        CREATE INDEX IF NOT EXISTS post_code_trgm ON post USING gin (code gin_trgm_ops) WHERE removed_at IS NULL AND code IS NOT NULL;
        CREATE INDEX IF NOT EXISTS account_username_trgm ON account USING gin (username gin_trgm_ops) WHERE feed_people;
        CREATE INDEX IF NOT EXISTS account_name_trgm ON account USING gin (name gin_trgm_ops) WHERE feed_people;
      END IF;
    END
    $search$;
  `
} as const;
