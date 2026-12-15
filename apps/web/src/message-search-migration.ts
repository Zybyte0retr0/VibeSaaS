// Busca de mensagens (canal, resposta de thread e conversa direta) por trecho: ILIKE '%termo%' apoiado em índices trigram.
// Aditiva: só índices GIN parciais (mensagens apagadas, que guardam só o marcador, ficam fora do índice); nenhuma coluna ou linha muda.
// Mesma regra da 1026: sem permissão para criar a extensão (ou sem pg_trgm no servidor) a migração segue sem os índices e avisa;
// a busca continua correta, apenas varre as mensagens do workspace. Em bases grandes, a criação do índice bloqueia escritas na tabela enquanto roda.
export const messageSearchMigration = {
  version: 1037,
  sql: `
    DO $search$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
        IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_trgm') THEN
          BEGIN
            CREATE EXTENSION IF NOT EXISTS pg_trgm;
          EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'talkbyte 1037: pg_trgm não pôde ser criada (%); índices da busca de mensagens ignorados.', SQLERRM;
          END;
        ELSE
          RAISE WARNING 'talkbyte 1037: pg_trgm indisponível neste servidor; índices da busca de mensagens ignorados.';
        END IF;
      END IF;
      IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
        CREATE INDEX IF NOT EXISTS message_body_trgm ON message USING gin (body gin_trgm_ops) WHERE deleted_at IS NULL;
        CREATE INDEX IF NOT EXISTS channel_reply_body_trgm ON channel_reply USING gin (body gin_trgm_ops) WHERE deleted_at IS NULL;
        CREATE INDEX IF NOT EXISTS direct_message_body_trgm ON direct_message USING gin (body gin_trgm_ops) WHERE deleted_at IS NULL;
      END IF;
    END
    $search$;`
} as const;
