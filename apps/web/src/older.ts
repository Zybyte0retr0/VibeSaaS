import type { Queryable } from './database.ts';

// "Mensagens mais antigas": o cursor é o id da mensagem mais antiga da página (`?before=`). Os ids são dados sob a trava da sala,
// então `id < before` é estável mesmo com mensagens novas ou apagadas, sem OFFSET. O escopo (sala, fio, conversa) vem sempre da
// própria consulta, depois da checagem de acesso: um cursor de outra sala ou de mensagem que não existe mais não revela nada.
export const olderPageSize = 50;

// Quantas mensagens a tela normal de cada tipo mostra e onde elas estão.
const windows = {
  channel: ['message', 'channel_id', 100],
  thread: ['channel_reply', 'parent_id', 50],
  direct: ['direct_message', 'conversation_id', 50],
  community: ['community_message', 'room_id', 50],
  reply: ['community_reply', 'message_id', 200]
} as const;

// Valor de `before` de uma página que termina na mensagem indicada.
export const beforeFor = (id: string) => (BigInt(id) + 1n).toString();

// '' quando a mensagem ainda aparece na tela normal; senão o parâmetro que abre a página em que ela está.
// Só para montar o endereço de volta depois de uma ação já autorizada: `scope` vem do servidor, nunca do pedido.
export async function olderParam(db: Queryable, kind: keyof typeof windows, scope: string, id: string, join: '?' | '&' = '&') {
  const [table, column, size] = windows[kind];
  const { rows: [row] } = await db.query<{ newer: number }>(
    `SELECT count(*)::int AS newer FROM (SELECT 1 FROM ${table} WHERE ${column} = $1 AND id > $2::bigint LIMIT ${size}) later`, [scope, id]);
  return Number(row.newer) < size ? '' : `${join}before=${beforeFor(id)}`;
}
