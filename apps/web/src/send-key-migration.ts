// Envio de mensagens sem duplicar (canal, thread e direta). Aditiva: uma coluna anulável e um índice único parcial por tabela.
// Mensagens antigas ficam com NULL. Com o isolamento opcional por linha já instalado, o papel de chat ganha só a escrita da coluna nova.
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
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'talkbyte_chat') AND has_table_privilege('talkbyte_chat', '${table}', 'SELECT') THEN
        GRANT INSERT (send_key) ON ${table} TO talkbyte_chat;
      END IF;
    END $$;`).join('\n')
} as const;
