// Dashboard inicial. Aditivo: nenhuma linha existente é alterada além das duas colunas novas de account.
// 1021 está reservada para a tarefa de desempenho. 'github' já é aceito na preferência, mas só vale com a conta ligada (1023).
export const dashboardMigration = {
  version: 1022,
  sql: `
    ALTER TABLE account ADD COLUMN home_page text NOT NULL DEFAULT 'workspace'
      CHECK (home_page IN ('workspace', 'dashboard', 'github'));
    -- Sem cursor de leitura, só mensagens posteriores a este instante contam como novas (evita milhares de "não lidas" ao instalar).
    ALTER TABLE account ADD COLUMN read_baseline timestamptz NOT NULL DEFAULT now();

    CREATE TABLE channel_read (
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      channel_id uuid NOT NULL REFERENCES channel(id) ON DELETE CASCADE,
      last_id bigint NOT NULL CHECK (last_id >= 0),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (account_id, channel_id)
    );
    CREATE TABLE direct_read (
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      conversation_id uuid NOT NULL REFERENCES direct_conversation(id) ON DELETE CASCADE,
      last_id bigint NOT NULL CHECK (last_id >= 0),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (account_id, conversation_id)
    );

    -- @usuario em mensagens de canal. A linha é gravada na transação da mensagem; a leitura confere o acesso atual.
    CREATE TABLE mention (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
      channel_id uuid NOT NULL REFERENCES channel(id) ON DELETE CASCADE,
      message_id bigint NOT NULL REFERENCES message(id) ON DELETE CASCADE,
      author_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (account_id <> author_id)
    );
    CREATE UNIQUE INDEX mention_once ON mention(message_id, account_id);
    CREATE INDEX mention_inbox ON mention(account_id, workspace_id, message_id DESC);

    -- Janela do painel: "since" é o início da visita atual (uma visita termina após 30 min sem abrir o painel).
    CREATE TABLE dashboard_visit (
      account_id uuid PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
      last_visit timestamptz NOT NULL,
      since timestamptz NOT NULL
    );

    CREATE INDEX dashboard_like_recent ON post_like(created_at);
    CREATE INDEX dashboard_comment_recent ON post_comment(created_at) WHERE removed_at IS NULL;
    CREATE INDEX dashboard_community_recent ON community_message(community_id, created_at) WHERE removed_at IS NULL;
  `
} as const;
