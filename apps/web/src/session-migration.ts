// Limpeza de sessões. Aditiva: só cria índice, nenhuma linha ou coluna muda.
// A limpeza em lotes (session-cleanup.ts) procura sessões vencidas pela expiração; sem o índice varreria a tabela inteira.
export const sessionExpiryMigration = {
  version: 1024,
  sql: `CREATE INDEX session_by_expiry ON session (expires_at);`
} as const;
