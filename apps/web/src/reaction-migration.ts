// Reações em mensagens de canal, respostas de thread e conversas diretas. Aditiva: três tabelas novas, nenhuma linha alterada.
// Uma reação é (mensagem, conta, código): o mesmo código só entra uma vez por conta e mensagem. O código vem de uma lista fechada
// (reaction-codes.ts), então nenhum texto livre é guardado. As chaves estrangeiras em cascata apagam as reações junto com a
// mensagem (workspace removido) e com a conta (exclusão do titular). O índice por conta serve à exportação e a essa exclusão.
import { reactionCodes } from './reaction-codes.ts';

const codes = reactionCodes.map(item => `'${item.code}'`).join(',');
// Mensagem apagada (pela pessoa, pela retenção do workspace, pela reaplicação do registro de exclusões ou pela exclusão da conta)
// perde as reações no mesmo comando: um gatilho cobre todos os caminhos, inclusive os em lote.
const tables = [
  { table: 'channel_reaction', target: 'message_id', parent: 'message' },
  { table: 'thread_reaction', target: 'reply_id', parent: 'channel_reply' },
  { table: 'direct_reaction', target: 'message_id', parent: 'direct_message' }
] as const;

export const reactionMigration = {
  version: 1054,
  sql: tables.map(({ table, target, parent }) => `
    CREATE TABLE ${table} (
      ${target} bigint NOT NULL REFERENCES ${parent}(id) ON DELETE CASCADE,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      code text NOT NULL CHECK (code IN (${codes})),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (${target}, account_id, code)
    );
    CREATE INDEX ${table}_by_account ON ${table}(account_id, created_at DESC);
    CREATE FUNCTION ${table}_purge() RETURNS trigger LANGUAGE plpgsql AS $purge$
    BEGIN
      DELETE FROM ${table} WHERE ${target} = NEW.id;
      RETURN NULL;
    END
    $purge$;
    CREATE TRIGGER ${parent}_reaction_purge AFTER UPDATE OF deleted_at ON ${parent}
      FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION ${table}_purge();`).join('\n')
} as const;
