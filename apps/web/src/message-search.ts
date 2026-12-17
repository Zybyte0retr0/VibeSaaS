import { restrictRows } from './row-security.ts';
import type { Database } from './database.ts';

// Busca de mensagens: canais e respostas de thread do workspace atual e conversas diretas em que a conta participa.
// Só leitura, uma única instrução SQL: o acesso (workspace_access, direct_read_access) é decidido na mesma consulta que lê o texto, então não há
// janela entre "pode ver" e "ler". Mensagens apagadas (deleted_at) nunca entram. O nome de autor vem de account.name, que a exclusão de conta
// já troca por "Conta removida". Não existe total: só "há mais", para não revelar quantas mensagens existem em salas que a conta não lê.
export const searchPageSize = 20;
export const minTermLength = 3;
export const maxTermLength = 80;
export type SearchScope = 'all' | 'channels' | 'direct';
export type SearchHit = {
  kind: 'channel' | 'thread' | 'direct'; id: string; body: string; author: string; room: string; created_at: Date;
  href: string; where: string; at: string;
};
export type SearchResult = { hits: SearchHit[]; next?: string };

// Termo: aparado, espaços colapsados, de 3 a 80 caracteres, sem controle. Devolve texto de erro quando recusado.
export function cleanTerm(raw: string): { term: string } | { error: string } {
  const term = raw.replace(/\s+/g, ' ').trim();
  const length = Array.from(term).length;
  if (/[\u0000-\u001f\u007f]/.test(term)) return { error: 'Busca inválida.' };
  if (length < minTermLength) return { error: `Digite pelo menos ${minTermLength} caracteres para buscar.` };
  if (length > maxTermLength) return { error: `Use até ${maxTermLength} caracteres na busca.` };
  return { term };
}

export const likePattern = (term: string) => '%' + term.replace(/[\\%_]/g, character => '\\' + character) + '%';
const cursorShape = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)\.([123])\.(\d{1,19})$/;
export function parseCursor(value: string) {
  const match = cursorShape.exec(value);
  if (!match || Number.isNaN(Date.parse(match[1])) || BigInt(match[3]) > 9223372036854775807n) return undefined;
  return { at: match[1], rank: Number(match[2]), id: match[3] };
}

type Row = {
  rank: number; id: string; at: string; created_at: Date; body: string; author: string; room: string;
  channel_id: string | null; parent_id: string | null; conversation: string | null; recent: boolean; before: string;
};
const stamp = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const after = (alias: string, rank: number) =>
  `($4::timestamptz IS NULL OR (${alias}.created_at, ${rank}, ${alias}.id) < ($4::timestamptz, $5::int, $6::bigint))`;

// $1 workspace, $2 conta, $3 padrão ILIKE, $4..$6 cursor (data, tipo, id), $7 canais, $8 conversas diretas.
// Cada ramo traz seus 21 melhores; o filtro "recent" (a mensagem aparece na tela normal da sala?) só roda nas 21 linhas finais.
export const searchSql = `
  WITH found AS (
    (SELECT 1 AS rank, m.id, ${stamp('m.created_at')} AS at, m.created_at, m.body, author.name AS author, ch.name AS room,
        ch.id::text AS channel_id, NULL::text AS parent_id, NULL::text AS conversation
      FROM workspace_access wa JOIN channel ch ON ch.workspace_id = wa.workspace_id
      JOIN message m ON m.channel_id = ch.id JOIN account author ON author.id = m.author_id
      WHERE wa.workspace_id = $1 AND wa.account_id = $2 AND $7::boolean AND m.deleted_at IS NULL AND m.body ILIKE $3 AND ${after('m', 1)}
      ORDER BY m.created_at DESC, m.id DESC LIMIT 21)
    UNION ALL
    (SELECT 2, r.id, ${stamp('r.created_at')}, r.created_at, r.body, author.name, ch.name,
        ch.id::text, r.parent_id::text, NULL::text
      FROM workspace_access wa JOIN channel ch ON ch.workspace_id = wa.workspace_id
      JOIN message root ON root.channel_id = ch.id JOIN channel_reply r ON r.parent_id = root.id
      JOIN account author ON author.id = r.author_id
      WHERE wa.workspace_id = $1 AND wa.account_id = $2 AND $7::boolean AND r.deleted_at IS NULL AND r.body ILIKE $3 AND ${after('r', 2)}
      ORDER BY r.created_at DESC, r.id DESC LIMIT 21)
    UNION ALL
    (SELECT 3, d.id, ${stamp('d.created_at')}, d.created_at, d.body, author.name, peer.name,
        NULL::text, NULL::text, access.id::text
      FROM direct_read_access access JOIN account peer ON peer.id = access.peer_id
      JOIN direct_message d ON d.conversation_id = access.id JOIN account author ON author.id = d.author_id
      WHERE access.workspace_id = $1 AND access.account_id = $2 AND $8::boolean AND d.deleted_at IS NULL AND d.body ILIKE $3 AND ${after('d', 3)}
      ORDER BY d.created_at DESC, d.id DESC LIMIT 21)
  ), page AS (SELECT * FROM found ORDER BY created_at DESC, rank DESC, id DESC LIMIT ${searchPageSize + 1})
  SELECT page.rank, page.id::text AS id, page.at, page.created_at, page.body, page.author, page.room, page.channel_id, page.parent_id,
    page.conversation, (page.id + 1)::text AS before,
    CASE page.rank
      WHEN 1 THEN (SELECT count(*) FROM (SELECT 1 FROM message n WHERE n.channel_id = page.channel_id::uuid AND n.id > page.id LIMIT 100) newer) < 100
      WHEN 2 THEN (SELECT count(*) FROM (SELECT 1 FROM channel_reply n WHERE n.parent_id = page.parent_id::bigint AND n.id > page.id LIMIT 50) newer) < 50
      ELSE (SELECT count(*) FROM (SELECT 1 FROM direct_message n WHERE n.conversation_id = page.conversation::uuid AND n.id > page.id LIMIT 50) newer) < 50
    END AS recent
  FROM page ORDER BY page.created_at DESC, page.rank DESC, page.id DESC`;

export class SearchTimeout extends Error {}

export async function searchMessages(
  db: Database, workspace: string, account: string, term: string, scope: SearchScope, cursor?: { at: string; rank: number; id: string }
): Promise<SearchResult> {
  const parameters = [workspace, account, likePattern(term), cursor?.at ?? null, cursor?.rank ?? null, cursor?.id ?? null, scope !== 'direct', scope !== 'channels'];
  const rows = await db.transaction(async tx => {
    await restrictRows(db, tx, 'chat', account, workspace);
    // Teto de tempo por busca: termos muito comuns em bases enormes não seguram o servidor.
    await tx.query("SET LOCAL statement_timeout = '5s'");
    return (await tx.query<Row>(searchSql, parameters)).rows;
  }).catch(error => {
    if ((error as { code?: string })?.code === '57014') throw new SearchTimeout();
    throw error;
  });
  const shown = rows.slice(0, searchPageSize);
  const last = shown.at(-1);
  const base = `workspace=${workspace}`;
  const hits = shown.map((row): SearchHit => {
    const kind = row.rank === 1 ? 'channel' : row.rank === 2 ? 'thread' : 'direct';
    const anchor = `#m-${kind}-${row.id}`;
    let href: string;
    if (kind === 'channel') {
      href = row.recent ? `/?${base}&channel=${row.channel_id}${anchor}` : `/threads?${base}&channel=${row.channel_id}&message=${row.id}${anchor}`;
    } else if (kind === 'thread') {
      href = `/threads?${base}&channel=${row.channel_id}&message=${row.parent_id}${row.recent ? '' : `&before=${row.before}`}${anchor}`;
    } else {
      href = `/direct?${base}&conversation=${row.conversation}${row.recent ? '' : `&before=${row.before}`}${anchor}`;
    }
    const where = kind === 'direct' ? `Conversa com ${row.room}` : kind === 'thread' ? `Resposta em #${row.room}` : `#${row.room}`;
    return { kind, id: row.id, body: row.body, author: row.author, room: row.room, created_at: row.created_at, href, where, at: row.at };
  });
  const result: SearchResult = { hits };
  if (rows.length > searchPageSize && last) result.next = `${last.at}.${last.rank}.${last.id}`;
  return result;
}

export type Piece = { text: string; mark: boolean };
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Trecho em volta da primeira ocorrência, com todas as ocorrências da janela marcadas. Só devolve texto (a página escapa).
export function excerpt(body: string, term: string, radius = 70): Piece[] {
  const matcher = new RegExp(escapeRegex(term), 'giu');
  const first = matcher.exec(body);
  let start = 0;
  let end = Math.min(body.length, radius * 2 + term.length);
  if (first) {
    start = Math.max(0, first.index - radius);
    end = Math.min(body.length, first.index + term.length + radius);
  }
  // Não corta um par substituto ao meio.
  if (start > 0 && /[\udc00-\udfff]/.test(body[start])) start--;
  if (end < body.length && /[\ud800-\udbff]/.test(body[end - 1])) end++;
  const window = body.slice(start, end);
  const pieces: Piece[] = [];
  const clean = (text: string) => text.replace(/\s+/g, ' ');
  if (start > 0) pieces.push({ text: '…', mark: false });
  let cursor = 0;
  for (const match of window.matchAll(new RegExp(escapeRegex(term), 'giu'))) {
    if (match.index > cursor) pieces.push({ text: clean(window.slice(cursor, match.index)), mark: false });
    pieces.push({ text: clean(match[0]), mark: true });
    cursor = match.index + match[0].length;
  }
  if (cursor < window.length) pieces.push({ text: clean(window.slice(cursor)), mark: false });
  if (end < body.length) pieces.push({ text: '…', mark: false });
  return pieces;
}
