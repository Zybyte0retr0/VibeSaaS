// Etapa 12 · Desempenho. Aditiva: só cria índice, nenhuma linha ou coluna muda.
// community_by_name serve a ordem do catálogo (lower(name), id), que antes varria e ordenava a tabela inteira a cada página.
// Os demais ganhos da etapa vieram de reescrever consultas (posts.ts, communities/queries.ts), sem esquema novo.
export const perfIndexMigration = {
  version: 1021,
  sql: `CREATE INDEX community_by_name ON community (lower(name), id);`
} as const;
