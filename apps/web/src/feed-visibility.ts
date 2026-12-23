// Regras de visibilidade do Feed, em um só lugar (posts, avisos, busca, listas e ao vivo). Os argumentos são sempre
// colunas ou parâmetros escritos no código ($1, a.id); nenhum valor de fora entra no SQL por aqui.

// O bloqueio do Feed vale nos dois sentidos.
export const noBlock = (viewer: string, other: string) =>
  `NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id=${viewer} AND b.blocked_id=${other})
  AND NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id=${other} AND b.blocked_id=${viewer})`;

// Conta fora do Feed para os outros: suspensa ou com o tratamento dos dados bloqueado.
export const activeAccount = (id: string) =>
  `NOT EXISTS (SELECT 1 FROM account_feed_suspension s WHERE s.account_id=${id} AND s.until > clock_timestamp())
  AND NOT EXISTS (SELECT 1 FROM account bl WHERE bl.id=${id} AND bl.processing_blocked_at IS NOT NULL)`;

// $1 é sempre quem lê. Removidos, suspensos (para os outros) e bloqueios em qualquer sentido nunca aparecem.
export const visiblePost = `p.removed_at IS NULL
  AND (p.author_id=$1 OR ${activeAccount('p.author_id')})
  AND ${noBlock('$1', 'p.author_id')}`;
