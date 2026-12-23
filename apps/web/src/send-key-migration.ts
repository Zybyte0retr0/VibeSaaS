// Envio de mensagens sem duplicar (canal, thread e direta). Aditiva: uma coluna anulável e um índice único parcial por tabela.
// Mensagens antigas ficam com NULL. O valor leva o resumo do texto (send-key.ts) e não pode sobreviver a ele: qualquer escrita em body ou
// deleted_at (edição, exclusão, retenção, reaplicação de exclusões) deixa só a parte da chave, na mesma escrita, por gatilho. A chave pura
// continua bloqueando a repetição do formulário original. Se outra linha do mesmo formulário já guarda a chave pura, esta fica NULL (índice
// único). O gatilho não exige permissão de UPDATE na coluna. Com o isolamento opcional por linha já instalado, o papel de chat ganha só a escrita da coluna nova.
const tables = [
  { table: 'message', scope: 'channel_id' },
  { table: 'channel_reply', scope: 'parent_id' },
  { table: 'direct_message', scope: 'conversation_id' }
] as const;

export const sendKeyMigration = {
  version: 1078,
  sql: tables.map(({ table, scope }) => `
    ALTER TABLE ${table} ADD COLUMN send_key text CHECK (char_length(send_key) <= 80);
    CREATE UNIQUE INDEX ${table}_send_key ON ${table}(${scope}, author_id, send_key) WHERE send_key IS NOT NULL;
    CREATE FUNCTION talkbyte_send_key_${table}() RETURNS trigger LANGUAGE plpgsql AS $strip$
    BEGIN
      NEW.send_key = split_part(OLD.send_key, '.', 1);
      IF EXISTS (SELECT 1 FROM ${table} WHERE ${scope} = OLD.${scope} AND author_id = OLD.author_id AND send_key = NEW.send_key AND id <> OLD.id) THEN
        NEW.send_key = NULL;
      END IF;
      RETURN NEW;
    END $strip$;
    CREATE TRIGGER ${table}_send_key_strip BEFORE UPDATE OF body, deleted_at ON ${table}
      FOR EACH ROW WHEN (OLD.send_key IS NOT NULL) EXECUTE FUNCTION talkbyte_send_key_${table}();
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'talkbyte_chat') AND has_table_privilege('talkbyte_chat', '${table}', 'SELECT') THEN
        GRANT INSERT (send_key) ON ${table} TO talkbyte_chat;
      END IF;
    END $$;`).join('\n')
} as const;
