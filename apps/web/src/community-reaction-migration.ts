// Reações nas mensagens das salas e nas respostas de fio das comunidades. Aditiva: duas tabelas novas, duas colunas anuláveis e índices;
// nenhuma linha muda. Tabelas próprias das comunidades: nada aqui lê ou escreve tabela de workspace.
// Uma reação é (alvo, conta, código); o código vem da lista fechada de reaction-codes.ts, então nenhum texto livre é guardado.
// As chaves em cascata apagam as reações junto com a mensagem (comunidade removida) e com o vínculo do membro; a exclusão de conta
// que mantém o vínculo (há texto dependente) apaga as reações da conta por comando próprio (account-data.ts).
// `reaction_changed_at` é o relógio da última reação no alvo e alimenta o cursor composto (reaction_changed_at, id) do tempo real,
// escrito sob a trava da sala (a mesma que serializa o INSERT). O evento leva só contagens, nunca quem reagiu.
import { reactionCodes } from './reaction-codes.ts';

const codes = reactionCodes.map(item => `'${item.code}'`).join(',');

export const communityReactionMigration = {
  version: 1063,
  sql: `
    ALTER TABLE community_message ADD COLUMN reaction_changed_at timestamptz;
    ALTER TABLE community_reply ADD COLUMN reaction_changed_at timestamptz;
    CREATE INDEX community_message_reacted ON community_message(room_id, reaction_changed_at, id) WHERE reaction_changed_at IS NOT NULL;
    CREATE INDEX community_reply_reacted ON community_reply(room_id, reaction_changed_at, id) WHERE reaction_changed_at IS NOT NULL;
    CREATE UNIQUE INDEX community_reply_community_id ON community_reply(community_id, id);

    CREATE TABLE community_reaction (
      message_id bigint NOT NULL,
      community_id uuid NOT NULL,
      account_id uuid NOT NULL,
      code text NOT NULL CHECK (code IN (${codes})),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (message_id, account_id, code),
      FOREIGN KEY (community_id, message_id) REFERENCES community_message(community_id, id) ON DELETE CASCADE,
      FOREIGN KEY (community_id, account_id) REFERENCES community_member(community_id, account_id) ON DELETE CASCADE
    );
    CREATE INDEX community_reaction_by_account ON community_reaction(account_id, created_at DESC);

    CREATE TABLE community_reply_reaction (
      reply_id bigint NOT NULL,
      community_id uuid NOT NULL,
      account_id uuid NOT NULL,
      code text NOT NULL CHECK (code IN (${codes})),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (reply_id, account_id, code),
      FOREIGN KEY (community_id, reply_id) REFERENCES community_reply(community_id, id) ON DELETE CASCADE,
      FOREIGN KEY (community_id, account_id) REFERENCES community_member(community_id, account_id) ON DELETE CASCADE
    );
    CREATE INDEX community_reply_reaction_by_account ON community_reply_reaction(account_id, created_at DESC);
  `
} as const;

// Denúncia de respostas de fio. Aditiva nos dados: uma coluna anulável e a troca do índice de denúncias abertas, que passa a incluir
// a resposta (sem isso, denunciar a pessoa e denunciar a resposta dela colidiriam). Nenhuma linha muda. Mesma fila e mesmas decisões
// das mensagens da sala; a decisão 'delete-message' vale para a resposta e a trilha registra 'delete-reply'.
export const communityReplyReportMigration = {
  version: 1064,
  sql: `
    ALTER TABLE community_report ADD COLUMN reply_id bigint;
    ALTER TABLE community_report ADD CONSTRAINT community_report_reply_fk
      FOREIGN KEY (community_id, reply_id) REFERENCES community_reply(community_id, id) ON DELETE CASCADE;
    ALTER TABLE community_report ADD CONSTRAINT community_report_one_target CHECK (message_id IS NULL OR reply_id IS NULL);
    DROP INDEX community_report_open;
    CREATE UNIQUE INDEX community_report_open ON community_report(reporter_id, target_id, coalesce(message_id, 0), coalesce(reply_id, 0))
      WHERE state = 'open';
  `
} as const;
