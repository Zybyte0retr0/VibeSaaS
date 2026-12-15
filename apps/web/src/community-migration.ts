// D · Comunidades. Additive: no rows are created, no workspace table is touched.
// 1012–1015 stay reserved for the #51–#54 stack (gateway, device link, chats, notices).
export const communityMigration = {
  version: 1016,
  sql: `
    -- Existing accounts keep NULL (treated as older than one hour); new ones get the time.
    ALTER TABLE account ADD COLUMN registered_at timestamptz;
    ALTER TABLE account ALTER COLUMN registered_at SET DEFAULT now();

    CREATE TABLE community (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) BETWEEN 2 AND 48),
      name text NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
      description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
      topic text NOT NULL CHECK (length(topic) BETWEEN 1 AND 40),
      language text NOT NULL CHECK (length(language) BETWEEN 1 AND 40),
      locale text NOT NULL CHECK (length(locale) BETWEEN 1 AND 40),
      visibility text NOT NULL CHECK (visibility IN ('public', 'approval')),
      owner_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX community_catalog ON community(lower(topic), lower(language), lower(locale), id);
    CREATE INDEX community_by_owner ON community(owner_id);

    CREATE TABLE community_member (
      community_id uuid NOT NULL REFERENCES community(id) ON DELETE CASCADE,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      state text NOT NULL CHECK (state IN ('pending', 'active', 'declined', 'left', 'expelled')),
      role text NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'moderator')),
      joined_at timestamptz NOT NULL DEFAULT now(),
      muted_until timestamptz,
      expelled_at timestamptz,
      access_version uuid NOT NULL DEFAULT gen_random_uuid(),
      PRIMARY KEY (community_id, account_id),
      CHECK (state = 'active' OR role = 'member'),
      CHECK ((state = 'expelled') = (expelled_at IS NOT NULL))
    );
    CREATE INDEX community_member_by_account ON community_member(account_id);
    CREATE INDEX community_member_queue ON community_member(community_id, state, joined_at);

    CREATE TABLE community_room (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      community_id uuid NOT NULL REFERENCES community(id) ON DELETE CASCADE,
      name text NOT NULL CHECK (name ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(name) BETWEEN 1 AND 32),
      position smallint NOT NULL CHECK (position BETWEEN 1 AND 20),
      UNIQUE (community_id, name),
      UNIQUE (community_id, position),
      UNIQUE (community_id, id),
      CHECK ((position = 1) = (name = 'geral'))
    );

    CREATE TABLE community_message (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      community_id uuid NOT NULL,
      room_id uuid NOT NULL,
      author_id uuid NOT NULL,
      body text CHECK (body IS NULL OR length(body) BETWEEN 1 AND 2000),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      removed_at timestamptz,
      removed_by uuid REFERENCES account(id) ON DELETE SET NULL,
      UNIQUE (community_id, id),
      FOREIGN KEY (community_id, room_id) REFERENCES community_room(community_id, id) ON DELETE CASCADE,
      FOREIGN KEY (community_id, author_id) REFERENCES community_member(community_id, account_id) ON DELETE CASCADE,
      CHECK ((removed_at IS NULL) = (body IS NOT NULL))
    );
    CREATE INDEX community_message_room ON community_message(room_id, id);
    CREATE INDEX community_message_removed ON community_message(room_id, removed_at) WHERE removed_at IS NOT NULL;
    CREATE INDEX community_message_rate ON community_message(author_id, created_at);

    CREATE TABLE community_report (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      community_id uuid NOT NULL,
      reporter_id uuid NOT NULL,
      message_id bigint,
      target_id uuid NOT NULL,
      reason text NOT NULL CHECK (reason IN ('spam', 'abuse', 'harassment', 'illegal', 'other')),
      created_at timestamptz NOT NULL DEFAULT now(),
      state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'actioned', 'dismissed')),
      handled_by uuid REFERENCES account(id) ON DELETE SET NULL,
      decision text CHECK (decision IN ('dismiss', 'delete-message', 'mute', 'expel')),
      decided_at timestamptz,
      FOREIGN KEY (community_id, reporter_id) REFERENCES community_member(community_id, account_id) ON DELETE CASCADE,
      FOREIGN KEY (community_id, target_id) REFERENCES community_member(community_id, account_id) ON DELETE CASCADE,
      FOREIGN KEY (community_id, message_id) REFERENCES community_message(community_id, id) ON DELETE CASCADE,
      CHECK (reporter_id <> target_id),
      CHECK ((state = 'open') = (decided_at IS NULL))
    );
    CREATE UNIQUE INDEX community_report_open ON community_report(reporter_id, target_id, coalesce(message_id, 0))
      WHERE state = 'open';
    CREATE INDEX community_report_queue ON community_report(community_id, state, created_at, id);

    CREATE TABLE community_action (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      community_id uuid NOT NULL REFERENCES community(id) ON DELETE CASCADE,
      actor_id uuid REFERENCES account(id) ON DELETE SET NULL,
      target_id uuid REFERENCES account(id) ON DELETE SET NULL,
      action text NOT NULL,
      detail text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX community_action_history ON community_action(community_id, id DESC);

    CREATE TABLE account_block (
      blocker_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      blocked_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (blocker_id, blocked_id),
      CHECK (blocker_id <> blocked_id)
    );
  `
} as const;

// Teto de ações por ator e hora (auditBudget em communities/shared.ts). Aditiva: só cria índice, nenhuma linha muda.
// Sem ele a contagem varreria a tabela de auditoria inteira a cada ação de moderação.
export const communityActionActorMigration = {
  version: 1029,
  sql: `CREATE INDEX community_action_actor ON community_action (actor_id, created_at);`
} as const;
