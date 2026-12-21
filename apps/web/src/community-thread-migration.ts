// Respostas em fio (thread) nas salas de comunidade. Aditiva: uma tabela nova e um índice único; nenhuma linha muda.
// Tabela própria das comunidades: nada aqui lê ou escreve tabela de workspace. A resposta pertence a uma mensagem da sala (ela mesma
// uma linha de community_message) e a um membro da comunidade; as duas chaves em cascata apagam as respostas junto com a mensagem
// (comunidade removida) e com o vínculo (exclusão do titular só remove o vínculo quando não há texto dependente).
// `changed_at` é o relógio da última alteração (criação, edição ou remoção) e alimenta o cursor composto (changed_at, id) do tempo real,
// sob a mesma trava de sala usada para inserir. Remover troca o texto por NULL e marca removed_at (a mesma forma das mensagens da sala).
export const communityThreadMigration = {
  version: 1055,
  sql: `
    CREATE UNIQUE INDEX community_message_room_id ON community_message(room_id, id);
    CREATE TABLE community_reply (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      community_id uuid NOT NULL,
      room_id uuid NOT NULL,
      message_id bigint NOT NULL,
      author_id uuid NOT NULL,
      body text CHECK (body IS NULL OR length(body) BETWEEN 1 AND 2000),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      edited_at timestamptz,
      removed_at timestamptz,
      removed_by uuid REFERENCES account(id) ON DELETE SET NULL,
      changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      FOREIGN KEY (community_id, message_id) REFERENCES community_message(community_id, id) ON DELETE CASCADE,
      FOREIGN KEY (room_id, message_id) REFERENCES community_message(room_id, id) ON DELETE CASCADE,
      FOREIGN KEY (community_id, author_id) REFERENCES community_member(community_id, account_id) ON DELETE CASCADE,
      CHECK ((removed_at IS NULL) = (body IS NOT NULL))
    );
    CREATE INDEX community_reply_thread ON community_reply(message_id, id);
    CREATE INDEX community_reply_room_changed ON community_reply(room_id, changed_at, id);
    CREATE INDEX community_reply_thread_changed ON community_reply(message_id, changed_at, id);
    CREATE INDEX community_reply_author ON community_reply(author_id, created_at);
  `
} as const;
