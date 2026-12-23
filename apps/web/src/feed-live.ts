// Feed ao vivo: fluxo próprio, pequeno e isolado do LiveHub. Só contagens saem daqui, nunca texto; o navegador oferece atualizar.
// Um temporizador por servidor percorre as conexões em série (uma vaga do pool por vez). Cada passada confere a sessão de novo:
// logout, revogação emergencial, expiração ou exclusão encerram o fluxo.
import type { ServerResponse } from 'node:http';
import { hashToken } from './auth.ts';
import { maxChannels, virtualResponses } from './stream-mux.ts';
import type { Database } from './database.ts';
import { visiblePost } from './posts.ts';
import { noBlock } from './feed-visibility.ts';
import { unreadCount } from './feed-notices.ts';

export const feedLiveMs = 3000;
const perAccount = 6;
const total = 300;

type Conn = { res: ServerResponse; account: string; tokenHash: string; post: string | null; after: string; inbox: boolean; last: string; beat: number };
type State = { event: string; data: string };

export function feedLive(db: Database, everyMs = feedLiveMs) {
  const open = new Set<Conn>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let running = false;

  const drop = (conn: Conn) => {
    open.delete(conn);
    if (!open.size && timer) { clearInterval(timer); timer = undefined; }
  };

  // Todo canal leva também o total de avisos não lidos (só o número). `inbox` é o canal das páginas sem lista ao vivo.
  async function state(conn: Conn): Promise<State[]> {
    const { rows: [session] } = await db.query(
      'SELECT 1 FROM session WHERE account_id=$1 AND token_hash=$2 AND expires_at > clock_timestamp()', [conn.account, conn.tokenHash]);
    if (!session) return [{ event: 'revoked', data: '{}' }];
    const unread = { event: 'unread', data: JSON.stringify({ count: await unreadCount(db, conn.account) }) };
    if (conn.inbox) return [unread];
    if (conn.post === null) {
      const { rows: [row] } = await db.query<{ total: number }>(`
        SELECT count(*)::int AS total FROM (SELECT 1 FROM post p WHERE p.id > $2::bigint AND p.author_id <> $1 AND ${visiblePost} LIMIT 100) fresh`,
      [conn.account, conn.after]);
      return [{ event: 'fresh', data: JSON.stringify({ count: Number(row.total) }) }, unread];
    }
    const { rows: [row] } = await db.query<{ likes: number; comments: number; stamp: string; reactions: unknown }>(`
      SELECT (SELECT count(*)::int FROM post_like l WHERE l.post_id=p.id AND ${noBlock('$1', 'l.account_id')}) AS likes,
        (SELECT count(*)::int FROM post_comment c WHERE c.post_id=p.id AND c.removed_at IS NULL
          AND ${noBlock('$1', 'c.author_id')}) AS comments,
        concat_ws('/', p.edited_at::text, (SELECT max(c.edited_at)::text FROM post_comment c WHERE c.post_id=p.id),
          (SELECT max(c.removed_at)::text FROM post_comment c WHERE c.post_id=p.id), (SELECT max(c.id) FROM post_comment c WHERE c.post_id=p.id)) AS stamp,
        (SELECT coalesce(json_object_agg(r.code, r.total), '{}'::json) FROM (
          SELECT x.code, count(*)::int AS total FROM post_reaction x WHERE x.post_id=p.id AND ${noBlock('$1', 'x.account_id')}
          GROUP BY x.code ORDER BY x.code) r) AS reactions
      FROM post p WHERE p.id=$2::bigint AND ${visiblePost}`, [conn.account, conn.post]);
    return row ? [{ event: 'post', data: JSON.stringify(row) }, unread] : [{ event: 'gone', data: '{}' }];
  }

  // Devolve false quando a conexão acabou.
  async function deliver(conn: Conn) {
    if (conn.res.destroyed || conn.res.writableEnded) return false;
    const events = await state(conn);
    const [{ event }] = events;
    if (conn.res.destroyed || conn.res.writableEnded) return false;
    if (event === 'revoked' || event === 'gone') {
      conn.res.end(`event: ${event}\ndata: {}\n\n`);
      return false;
    }
    const message = events.map(item => `event: ${item.event}\ndata: ${item.data}\n\n`).join('');
    if (conn.res.writableNeedDrain) return true;
    if (message !== conn.last) {
      conn.last = message;
      conn.res.write(`id: ${conn.after}\n${message}`);
    } else if (Date.now() - conn.beat > 25_000) {
      conn.beat = Date.now();
      conn.res.write(': ok\n\n');
    }
    return true;
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      for (const conn of [...open]) {
        try {
          if (!await deliver(conn)) drop(conn);
        } catch {
          conn.res.end();
          drop(conn);
        }
      }
    } finally { running = false; }
  }

  return {
    size: () => open.size,
    tick,
    close() {
      for (const conn of open) conn.res.end();
      open.clear();
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    /** `inbox` = só o contador de avisos. `post` vazio = lista. `after` = maior publicação já vista (na lista); vem da página ou de Last-Event-ID. */
    async open(res: ServerResponse, account: string, token: string, post: string, after: string, inbox = false): Promise<'ok' | 'cursor' | 'busy' | 'denied'> {
      if (!/^\d{1,18}$/.test(after) || (post && !/^\d{1,18}$/.test(post))) return 'cursor';
      // No fluxo único, uma reabertura pode chegar antes de o servidor soltar os canais antigos: a folga evita derrubar abas. Cada canal
      // ainda custa consultas, por isso há teto.
      const limit = virtualResponses.has(res) ? maxChannels : perAccount;
      if (open.size >= total || [...open].filter(item => item.account === account).length >= limit) return 'busy';
      // Cursor do futuro (banco restaurado ou valor forjado) é trazido para o maior que existe.
      const { rows: [row] } = await db.query<{ after: string }>(
        'SELECT least($1::bigint, (SELECT coalesce(max(id), 0) FROM post))::text AS after', [after]);
      const conn: Conn = { res, account, tokenHash: hashToken(token), post: post || null, after: row.after, inbox, last: '', beat: Date.now() };
      const [first] = await state(conn);
      if (first.event === 'revoked' || first.event === 'gone') return 'denied';
      if (res.destroyed) return 'ok';
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no', 'Cache-Control': 'no-store, no-transform' });
      res.write('retry: 4000\n\n');
      open.add(conn);
      res.once('close', () => drop(conn));
      if (!await deliver(conn)) drop(conn);
      timer ??= setInterval(() => void tick(), everyMs).unref();
      return 'ok';
    }
  };
}
