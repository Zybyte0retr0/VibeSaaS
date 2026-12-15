// Ciclo de vida dos dados (LGPD, seção 10; lifecycle.ts). Aditiva: tabelas e colunas novas, nenhuma linha existente muda.
// deletion_ledger: só identificadores (tipo + id numérico ou uuid) do que foi apagado ou esvaziado. Nunca guarda conteúdo, nome nem e-mail.
//   Gatilhos AFTER UPDATE gravam a linha quando mensagem, resposta, DM, mensagem de comunidade, post e comentário são apagados,
//   quando uma conta é anonimizada e quando o texto de uma solicitação é eliminado. applied_at nulo = importada de arquivo externo e
//   ainda não reaplicada (reapplyDeletions). Sem chave estrangeira: o registro sobrevive à conta e a qualquer restauração do arquivo.
// data_block + account.processing_blocked_at: bloqueio de dados do art. 18, IV (reversível; um ativo por conta).
// retention_run: contagens por tarefa de retenção (sem dados pessoais). Índices servem só aos jobs de retenção.
const kinds = ['account', 'channel_message', 'thread_reply', 'direct_message', 'community_message', 'post', 'post_comment', 'privacy_request'];
const triggers = [
  ['message', 'channel_message', 'deleted_at'], ['channel_reply', 'thread_reply', 'deleted_at'], ['direct_message', 'direct_message', 'deleted_at'],
  ['community_message', 'community_message', 'removed_at'], ['post', 'post', 'removed_at'], ['post_comment', 'post_comment', 'removed_at'],
  ['account', 'account', 'removed_at']
] as const;

export const lifecycleMigration = {
  version: 1040,
  sql: `
    CREATE TABLE deletion_ledger (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      kind text NOT NULL CHECK (kind IN (${kinds.map(kind => `'${kind}'`).join(',')})),
      ref text NOT NULL CHECK (ref ~ '^[0-9]{1,18}$' OR ref ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      applied_at timestamptz,
      UNIQUE (kind, ref)
    );
    CREATE INDEX deletion_ledger_pending ON deletion_ledger (id) WHERE applied_at IS NULL;
    CREATE FUNCTION talkbyte_ledger_record() RETURNS trigger LANGUAGE plpgsql AS $ledger$
    BEGIN
      INSERT INTO deletion_ledger (kind, ref, applied_at) VALUES (TG_ARGV[0], NEW.id::text, clock_timestamp()) ON CONFLICT (kind, ref) DO NOTHING;
      RETURN NULL;
    END;
    $ledger$;
    ${triggers.map(([table, kind, column]) => `CREATE TRIGGER ${table}_ledger AFTER UPDATE OF ${column} ON ${table}
      FOR EACH ROW WHEN (OLD.${column} IS NULL AND NEW.${column} IS NOT NULL) EXECUTE FUNCTION talkbyte_ledger_record('${kind}');`).join('\n    ')}
    CREATE TRIGGER privacy_request_ledger AFTER UPDATE OF detail, contact, response ON privacy_request
      FOR EACH ROW WHEN ((OLD.detail IS NOT NULL OR OLD.contact IS NOT NULL OR OLD.response IS NOT NULL)
        AND NEW.detail IS NULL AND NEW.contact IS NULL AND NEW.response IS NULL AND NEW.closed_at IS NOT NULL)
      EXECUTE FUNCTION talkbyte_ledger_record('privacy_request');

    ALTER TABLE account ADD COLUMN processing_blocked_at timestamptz;
    CREATE TABLE data_block (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      request_id uuid REFERENCES privacy_request(id) ON DELETE SET NULL,
      blocked_by uuid REFERENCES account(id) ON DELETE SET NULL,
      blocked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      released_by uuid REFERENCES account(id) ON DELETE SET NULL,
      released_at timestamptz
    );
    CREATE UNIQUE INDEX data_block_active ON data_block (account_id) WHERE released_at IS NULL;
    ALTER TABLE privacy_request_event DROP CONSTRAINT privacy_request_event_action_check,
      ADD CONSTRAINT privacy_request_event_action_check CHECK (action IN ('opened','status','assigned','answered','escalated','withdrawn','blocked','released'));

    CREATE TABLE retention_run (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      job text NOT NULL CHECK (char_length(job) BETWEEN 1 AND 40),
      removed integer NOT NULL CHECK (removed >= 0),
      at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX retention_run_recent ON retention_run (at);
    CREATE INDEX account_trusted_device_expiry ON account_trusted_device (expires_at);
    CREATE INDEX account_code_miss_age ON account_code_miss (at);
    CREATE INDEX post_action_age ON post_action (created_at);
    CREATE INDEX community_action_age ON community_action (created_at);
    CREATE INDEX feed_import_age ON feed_import (imported_at);
    CREATE INDEX feed_entry_age ON feed_entry (imported_at) WHERE NOT favorite;
    ALTER TABLE privacy_request ADD COLUMN tracking_expired_at timestamptz;
    CREATE INDEX privacy_request_closed ON privacy_request (closed_at) WHERE closed_at IS NOT NULL
  `
} as const;
