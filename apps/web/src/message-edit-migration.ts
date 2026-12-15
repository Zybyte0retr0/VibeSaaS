// Editar e apagar as próprias mensagens (canal, resposta de thread e conversa direta). Aditiva: só colunas anuláveis e índices parciais.
// `changed_at` é o relógio da última alteração (edição ou exclusão) e alimenta o cursor composto (changed_at, id) do tempo real,
// sob a mesma trava da sala usada para inserir. Quem apaga troca o texto por um marcador de um caractere (a restrição de 1 a 2000
// continua valendo) e `deleted_at` manda: a leitura nunca devolve o marcador. O texto antigo não é guardado.
const tables = [
  { table: 'message', scope: 'channel_id' },
  { table: 'channel_reply', scope: 'parent_id' },
  { table: 'direct_message', scope: 'conversation_id' }
] as const;

export const messageEditMigration = {
  version: 1036,
  sql: tables.map(({ table, scope }) => `
    ALTER TABLE ${table} ADD COLUMN edited_at timestamptz, ADD COLUMN deleted_at timestamptz, ADD COLUMN changed_at timestamptz;
    CREATE INDEX ${table}_changed ON ${table}(${scope}, changed_at, id) WHERE changed_at IS NOT NULL;
    CREATE INDEX ${table}_changed_by ON ${table}(author_id, changed_at) WHERE changed_at IS NOT NULL;`).join('\n')
} as const;
