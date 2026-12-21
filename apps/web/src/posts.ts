import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { countLinks } from './communities.ts';
import { normalizeUsername } from './identity.ts';
import { postLanguages, postTopics } from './post-migration.ts';
import { requireActiveFactor } from './privileged.ts';

// Feed próprio. Separado do leitor RSS (feed.ts, tabelas feed_*) e das comunidades: nenhuma consulta daqui
// lê essas tabelas. Só account_block (1016) é reaproveitada para esconder pessoas bloqueadas.
// Ordem de travas: sessão → taxa (advisory, por conta) → suspensão → linha do post → o resto.

export { postLanguages, postTopics };
export const topicLabels: Record<string, string> = {
  ia: 'IA', si: 'SI', agi: 'AGI', programacao: 'Programação', carreira: 'Carreira dev', saas: 'Abrir um SaaS',
  ferramentas: 'Ferramentas', vagas: 'Vagas'
};
export const languageLabels: Record<string, string> = {
  text: 'Texto', javascript: 'JavaScript', typescript: 'TypeScript', python: 'Python', rust: 'Rust', go: 'Go', java: 'Java',
  c: 'C', cpp: 'C++', csharp: 'C#', sql: 'SQL', bash: 'Bash', html: 'HTML', css: 'CSS', json: 'JSON', yaml: 'YAML', markdown: 'Markdown'
};
export const reportReasons = {
  spam: 'Spam', abuse: 'Abuso', harassment: 'Assédio', illegal: 'Conteúdo ilegal', other: 'Outro motivo'
} as const;
export const reportDecisions = ['dismiss', 'remove', 'suspend'] as const;
export type ReportDecision = typeof reportDecisions[number];
export type Tab = 'seguindo' | 'topicos' | 'recentes' | 'salvos';
export const pageSize = 20;

export class PostError extends Error {
  status: number;
  retryAfter?: number;
  constructor(status: number, message: string, retryAfter?: number) { super(message); this.status = status; this.retryAfter = retryAfter; }
}

const conflict = Symbol('conflict');
async function run<T>(db: Database, operation: (tx: Queryable) => Promise<T>): Promise<T> {
  const result = await db.transaction(operation).catch(denyConflict<typeof conflict>(conflict));
  if (result === conflict) throw new PostError(409, 'O acesso mudou durante a operação. Tente novamente.');
  return result;
}
const unavailable = () => new PostError(404, 'Publicação indisponível.');

async function session(tx: Queryable, account: string, token: string) {
  if (!await lockSession(tx, account, hashToken(token))) throw new PostError(403, 'Sessão inválida.');
}

function limitFrom(name: string, fallback: number, max: number) {
  const value = Number(process.env[name] ?? fallback);
  return Number.isInteger(value) && value >= 1 && value <= max ? value : fallback;
}
export const postLimit = () => limitFrom('TALKBYTE_FEED_POSTS_PER_HOUR', 10, 200);
export const commentLimit = () => limitFrom('TALKBYTE_FEED_COMMENTS_PER_HOUR', 60, 1000);

const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export function moderators() {
  return new Set((process.env.TALKBYTE_FEED_MODERATORS ?? '').split(',').map(item => item.trim().toLowerCase()).filter(item => idPattern.test(item)));
}
export const isModerator = (account: string) => moderators().has(account.toLowerCase());

function text(raw: string, max: number) {
  const value = raw.replace(/\r\n?/g, '\n').replace(/[\0\p{Cc}\p{Cf}]/gu, character => character === '\n' ? '\n' : ' ').trim();
  return value.length >= 1 && value.length <= max ? value : undefined;
}
function code(raw: string) {
  const value = raw.replace(/\r\n?/g, '\n').replace(/[\0\p{Cc}]/gu, character => character === '\n' || character === '\t' ? character : ' ').replace(/\s+$/, '');
  return value.trim() ? (value.length <= 8000 ? value : undefined) : '';
}

export type PostInput = { topic: string; body: string; language?: string; code?: string };

// Contagem por hora inclui os removidos: apagar não devolve a cota.
async function hourly(tx: Queryable, table: 'post' | 'post_comment', account: string, limit: number, what: string) {
  const { rows: [rate] } = await tx.query<{ total: number; wait: number }>(`
    SELECT count(*)::int AS total,
      ceil(extract(epoch FROM min(created_at) + interval '1 hour' - clock_timestamp()))::int AS wait
    FROM (SELECT created_at FROM ${table} WHERE author_id=$1 AND created_at > clock_timestamp() - interval '1 hour'
      ORDER BY created_at DESC LIMIT $2) recent`, [account, limit]);
  if (Number(rate.total) >= limit) {
    const wait = Math.max(1, Number(rate.wait));
    throw new PostError(429, `Limite de ${what} por hora atingido. Aguarde ${wait} s.`, wait);
  }
}

// A suspensão é uma linha nova (INSERT ... ON CONFLICT), que FOR SHARE não consegue travar enquanto não existe.
// Quem escreve toma esta trava compartilhada ANTES de ler a suspensão; quem suspende toma a exclusiva da conta alvo.
// Assim nenhuma escrita confirma depois de a suspensão tomar efeito (ordem: sessão → taxa → suspensão → recurso).
const suspensionLock = (tx: Queryable, account: string) =>
  tx.query("SELECT pg_advisory_xact_lock_shared(hashtext('talkbyte.post.suspension'), hashtext($1))", [account]);

async function notSuspended(tx: Queryable, account: string) {
  await suspensionLock(tx, account);
  const { rows: [row] } = await tx.query<{ until: Date }>(
    'SELECT until FROM account_feed_suspension WHERE account_id=$1 AND until > clock_timestamp() FOR SHARE', [account]).catch(accessLockError);
  if (row) throw new PostError(403, `Sua conta está suspensa do Feed até ${row.until.toISOString()}.`);
  // Bloqueio de dados (art. 18, IV): enquanto durar, nada novo é publicado no Feed. A leitura da própria conta continua.
  const { rows: [blocked] } = await tx.query('SELECT 1 FROM account WHERE id=$1 AND processing_blocked_at IS NOT NULL', [account]);
  if (blocked) throw new PostError(403, 'O tratamento dos seus dados está bloqueado a pedido (art. 18, IV da LGPD). Novas publicações ficam suspensas até a liberação.');
}

// $1 é sempre quem lê. Removidos, suspensos (para os outros) e bloqueados por quem lê nunca aparecem.
export const visiblePost = `p.removed_at IS NULL
  AND (p.author_id=$1 OR NOT EXISTS (SELECT 1 FROM account_feed_suspension s WHERE s.account_id=p.author_id AND s.until > clock_timestamp()) AND NOT EXISTS (SELECT 1 FROM account bl WHERE bl.id=p.author_id AND bl.processing_blocked_at IS NOT NULL))
  AND NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id=$1 AND b.blocked_id=p.author_id)`;

export async function createPost(db: Database, account: string, token: string, input: PostInput) {
  const body = text(input.body, 2000);
  const snippet = code(input.code ?? '');
  const language = input.language ?? '';
  if (!body || !(postTopics as readonly string[]).includes(input.topic) || snippet === undefined ||
      (snippet && !(postLanguages as readonly string[]).includes(language))) {
    throw new PostError(400, 'Escolha um tópico, escreva até 2000 caracteres e, se houver código, uma linguagem e até 8000 caracteres.');
  }
  if (countLinks(body) > 4) throw new PostError(400, 'Use no máximo 4 links por publicação.');
  const limit = postLimit();
  return run(db, async tx => {
    await session(tx, account, token);
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.post.rate'), hashtext($1))", [account]);
    await notSuspended(tx, account);
    await hourly(tx, 'post', account, limit, 'publicações');
    const { rows: [row] } = await tx.query<{ id: string }>(`
      INSERT INTO post (author_id, topic, body, code_language, code) VALUES ($1,$2,$3,$4,$5) RETURNING id::text`,
    [account, input.topic, body, snippet ? language : null, snippet || null]);
    return row.id;
  });
}

export type PostItem = {
  id: string; author_id: string; author: string; author_username: string | null; topic: string; body: string; code_language: string | null; code: string | null;
  created_at: Date; cursor: string; likes: number; comments: number; liked: boolean; saved: boolean; following: boolean;
};
const cursorPattern = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6})_(\d{1,18})$/;
const select = `p.id::text, p.author_id, a.name AS author, CASE WHEN a.discoverable OR a.id=$1 THEN a.username END AS author_username,
  p.topic, p.body, p.code_language, p.code, p.created_at,
  to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '_' || p.id::text AS cursor,
  (SELECT count(*)::int FROM post_like l WHERE l.post_id=p.id) AS likes,
  (SELECT count(*)::int FROM post_comment c WHERE c.post_id=p.id AND c.removed_at IS NULL) AS comments,
  EXISTS (SELECT 1 FROM post_like l WHERE l.post_id=p.id AND l.account_id=$1) AS liked,
  EXISTS (SELECT 1 FROM post_save v WHERE v.post_id=p.id AND v.account_id=$1) AS saved,
  EXISTS (SELECT 1 FROM account_follow f WHERE f.follower_id=$1 AND f.followed_id=p.author_id) AS following`;

export { select as postSelect, cursorPattern as postCursorPattern };

export function parseTab(value: string | null): Tab {
  return value === 'seguindo' || value === 'topicos' || value === 'salvos' ? value : 'recentes';
}

// Cursor estável: (created_at, id) estritamente menor. Publicações novas ficam acima da primeira página
// e nunca entram nas seguintes; nada se repete nem se perde.
export async function listPosts(db: Queryable, viewer: string, tab: Tab, topic = '', cursor = '') {
  const params: unknown[] = [viewer];
  const where = [visiblePost];
  const from = tab === 'salvos' ? 'post p JOIN post_save sv ON sv.post_id=p.id AND sv.account_id=$1' : 'post p';
  if (tab === 'topicos' && topic) {
    if (!(postTopics as readonly string[]).includes(topic)) return { items: [] as PostItem[], next: null };
    params.push(topic);
    where.push(`p.topic=$${params.length}`);
  }
  const match = cursor.match(cursorPattern);
  if (cursor && !match) return { items: [] as PostItem[], next: null };
  let paging = '';
  if (match) {
    params.push(match[1], match[2]);
    paging = `(p.created_at, p.id) < ($${params.length - 1}::timestamp AT TIME ZONE 'UTC', $${params.length}::bigint)`;
    where.push(paging);
  }
  const order = 'ORDER BY p.created_at DESC, p.id DESC LIMIT ' + (pageSize + 1);
  // A página sai primeiro, só com as colunas do post: contagens, curtidas e o resto são calculados depois do LIMIT,
  // para as 21 linhas devolvidas (antes o planejador varria post_like inteira a cada página).
  // "Seguindo" parte das pessoas seguidas (no máximo 500) e usa post_by_author: custo limitado, sem varrer o Feed todo.
  // Bloqueio e suspensão dependem só do autor e são aplicados antes, às pessoas seguidas (mesma regra de visiblePost).
  const page = tab === 'seguindo'
    ? 'SELECT p.* FROM (SELECT f.followed_id FROM account_follow f WHERE f.follower_id=$1' +
      ' AND NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id=$1 AND b.blocked_id=f.followed_id)' +
      ' AND (f.followed_id=$1 OR NOT EXISTS (SELECT 1 FROM account_feed_suspension s WHERE s.account_id=f.followed_id AND s.until > clock_timestamp()) AND NOT EXISTS (SELECT 1 FROM account bl WHERE bl.id=f.followed_id AND bl.processing_blocked_at IS NOT NULL))) fw' +
      ' CROSS JOIN LATERAL (SELECT p.* FROM post p WHERE p.author_id=fw.followed_id AND p.removed_at IS NULL' +
      (paging ? ' AND ' + paging : '') + ' ' + order + ') p ' + order
    : 'SELECT p.* FROM ' + from + ' WHERE ' + where.join(' AND ') + ' ' + order;
  const sql = 'SELECT ' + select + ' FROM (' + page + ') p JOIN account a ON a.id=p.author_id ORDER BY p.created_at DESC, p.id DESC';
  const { rows } = await db.query<PostItem>(sql, params);
  const items = rows.slice(0, pageSize);
  return { items, next: rows.length > pageSize ? items[items.length - 1].cursor : null };
}

export type CommentItem = {
  id: string; parent_id: string | null; author_id: string; author: string; body: string | null; created_at: Date; removed: boolean;
};

export async function getPost(db: Queryable, viewer: string, id: string) {
  if (!/^\d{1,18}$/.test(id)) return;
  const { rows: [post] } = await db.query<PostItem>(
    `SELECT ${select} FROM post p JOIN account a ON a.id=p.author_id WHERE p.id=$2::bigint AND ${visiblePost}`, [viewer, id]);
  if (!post) return;
  // Respostas de um nível. Um comentário removido com respostas continua como marcador.
  const { rows: comments } = await db.query<CommentItem>(`
    SELECT c.id::text, c.parent_id::text, c.author_id, a.name AS author, c.body, c.created_at, c.removed_at IS NOT NULL AS removed
    FROM post_comment c JOIN account a ON a.id=c.author_id
    WHERE c.post_id=$2::bigint
      AND (c.removed_at IS NULL OR EXISTS (SELECT 1 FROM post_comment r WHERE r.parent_id=c.id AND r.removed_at IS NULL))
      AND (c.author_id=$1 OR NOT EXISTS (SELECT 1 FROM account_feed_suspension s WHERE s.account_id=c.author_id AND s.until > clock_timestamp()) AND NOT EXISTS (SELECT 1 FROM account bl WHERE bl.id=c.author_id AND bl.processing_blocked_at IS NOT NULL))
      AND NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id=$1 AND b.blocked_id=c.author_id)
    ORDER BY c.created_at, c.id LIMIT 300`, [viewer, id]);
  return { post, comments };
}

// Trava a linha do post (visível) até o fim da transação.
async function lockVisible(tx: Queryable, viewer: string, id: string) {
  if (!/^\d{1,18}$/.test(id)) throw unavailable();
  // O autor pode ser suspenso agora mesmo: trava compartilhada antes de testar a visibilidade.
  const { rows: [owner] } = await tx.query<{ author_id: string }>('SELECT author_id FROM post WHERE id=$1::bigint', [id]);
  if (owner) await suspensionLock(tx, owner.author_id);
  const { rows: [row] } = await tx.query<{ id: string; author_id: string }>(
    `SELECT p.id::text, p.author_id FROM post p WHERE p.id=$2::bigint AND ${visiblePost} FOR SHARE OF p`, [viewer, id]).catch(accessLockError);
  if (!row) throw unavailable();
  return row;
}

export async function setLike(db: Database, account: string, token: string, post: string, like: boolean) {
  return run(db, async tx => {
    await session(tx, account, token);
    if (like) {
      await notSuspended(tx, account);
      await lockVisible(tx, account, post);
      await tx.query('INSERT INTO post_like (post_id, account_id) VALUES ($1::bigint,$2) ON CONFLICT DO NOTHING', [post, account]);
    } else {
      await tx.query('DELETE FROM post_like WHERE post_id=$1::bigint AND account_id=$2', [/^\d{1,18}$/.test(post) ? post : '0', account]);
    }
    return true;
  });
}

export async function setSave(db: Database, account: string, token: string, post: string, save: boolean) {
  return run(db, async tx => {
    await session(tx, account, token);
    if (save) {
      await lockVisible(tx, account, post);
      await tx.query('INSERT INTO post_save (post_id, account_id) VALUES ($1::bigint,$2) ON CONFLICT DO NOTHING', [post, account]);
    } else {
      await tx.query('DELETE FROM post_save WHERE post_id=$1::bigint AND account_id=$2', [/^\d{1,18}$/.test(post) ? post : '0', account]);
    }
    return true;
  });
}

export async function addComment(db: Database, account: string, token: string, post: string, raw: string, parent?: string) {
  const body = text(raw, 2000);
  if (!body) throw new PostError(400, 'O comentário deve ter de 1 a 2000 caracteres.');
  if (parent !== undefined && !/^\d{1,18}$/.test(parent)) throw new PostError(404, 'Comentário indisponível.');
  const limit = commentLimit();
  return run(db, async tx => {
    await session(tx, account, token);
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.post.comment-rate'), hashtext($1))", [account]);
    await notSuspended(tx, account);
    await hourly(tx, 'post_comment', account, limit, 'comentários');
    await lockVisible(tx, account, post);
    if (parent !== undefined) {
      const { rows: [row] } = await tx.query(`
        SELECT 1 FROM post_comment c WHERE c.id=$1::bigint AND c.post_id=$2::bigint AND c.parent_id IS NULL AND c.removed_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id=$3 AND b.blocked_id=c.author_id) FOR SHARE OF c`,
      [parent, post, account]).catch(accessLockError);
      if (!row) throw new PostError(404, 'Comentário indisponível ou já é uma resposta.');
    }
    const { rows: [created] } = await tx.query<{ id: string }>(
      'INSERT INTO post_comment (post_id, parent_id, author_id, body) VALUES ($1::bigint,$2::bigint,$3,$4) RETURNING id::text',
      [post, parent ?? null, account, body]);
    return created.id;
  });
}

async function audit(tx: Queryable, actor: string, target: string | null, post: string | null, action: string, detail = '') {
  await tx.query('INSERT INTO post_action (actor_id, target_id, post_id, action, detail) VALUES ($1,$2,$3::bigint,$4,$5)',
    [actor, target, post, action, detail]);
}

const takeDown = `UPDATE post SET body=NULL, code=NULL, code_language=NULL, removed_at=clock_timestamp(), removed_by=$2
  WHERE id=$1::bigint AND removed_at IS NULL`;

// Só o autor ou uma conta de moderação. A cota por hora continua gasta.
export async function removePost(db: Database, actor: string, token: string, post: string) {
  if (!/^\d{1,18}$/.test(post)) throw unavailable();
  return run(db, async tx => {
    await session(tx, actor, token);
    const { rows: [row] } = await tx.query<{ author_id: string }>(
      'SELECT author_id FROM post WHERE id=$1::bigint AND removed_at IS NULL FOR UPDATE', [post]).catch(accessLockError);
    if (!row) throw unavailable();
    if (row.author_id !== actor && !isModerator(actor)) throw unavailable();
    if (row.author_id !== actor) await requireActiveFactor(tx, actor, 'moderator', token);
    await tx.query(takeDown, [post, actor]);
    await tx.query(`UPDATE post_report SET state='actioned', decision='remove', decided_at=clock_timestamp(), handled_by=$2
      WHERE post_id=$1::bigint AND state='open'`, [post, actor]);
    await audit(tx, actor, row.author_id, post, row.author_id === actor ? 'remove-own' : 'remove');
    return true;
  });
}

export async function removeComment(db: Database, actor: string, token: string, comment: string) {
  if (!/^\d{1,18}$/.test(comment)) throw new PostError(404, 'Comentário indisponível.');
  return run(db, async tx => {
    await session(tx, actor, token);
    const { rows: [row] } = await tx.query<{ author_id: string; post_id: string }>(
      'SELECT author_id, post_id::text FROM post_comment WHERE id=$1::bigint AND removed_at IS NULL FOR UPDATE', [comment]).catch(accessLockError);
    if (!row || (row.author_id !== actor && !isModerator(actor))) throw new PostError(404, 'Comentário indisponível.');
    if (row.author_id !== actor) await requireActiveFactor(tx, actor, 'moderator', token);
    await tx.query('UPDATE post_comment SET body=NULL, removed_at=clock_timestamp(), removed_by=$2 WHERE id=$1::bigint', [comment, actor]);
    await audit(tx, actor, row.author_id, row.post_id, row.author_id === actor ? 'remove-comment-own' : 'remove-comment');
    return row.post_id;
  });
}

export async function reportPost(db: Database, reporter: string, token: string, post: string, reason: string) {
  if (!(reason in reportReasons)) throw new PostError(400, 'Motivo inválido.');
  return run(db, async tx => {
    await session(tx, reporter, token);
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.post.report'), hashtext($1))", [reporter]);
    const target = await lockVisible(tx, reporter, post);
    if (target.author_id === reporter) throw new PostError(400, 'Você não pode denunciar a própria publicação.');
    const { rows: [open] } = await tx.query<{ total: number }>("SELECT count(*)::int AS total FROM post_report WHERE reporter_id=$1 AND state='open'", [reporter]);
    if (Number(open.total) >= 30) throw new PostError(429, 'Muitas denúncias em análise. Aguarde a moderação.');
    // Repetir a denúncia aberta é idempotente e não revela nada.
    await tx.query(`INSERT INTO post_report (post_id, reporter_id, target_id, reason) VALUES ($1::bigint,$2,$3,$4)
      ON CONFLICT (reporter_id, post_id) WHERE state='open' DO NOTHING`, [post, reporter, target.author_id, reason]);
    return true;
  });
}

// A fila nunca inclui quem denunciou, nem casos contra o próprio moderador.
export async function moderationQueue(db: Queryable, viewer: string, token: string) {
  if (!isModerator(viewer)) return;
  await requireActiveFactor(db, viewer, 'moderator', token);
  const { rows: reports } = await db.query<{ id: string; post_id: string; reason: keyof typeof reportReasons; target: string; target_id: string; excerpt: string | null; created_at: Date }>(`
    SELECT r.id, r.post_id::text, r.reason, a.name AS target, r.target_id, left(p.body, 280) AS excerpt, r.created_at
    FROM post_report r JOIN account a ON a.id=r.target_id JOIN post p ON p.id=r.post_id
    WHERE r.state='open' AND r.target_id<>$1 ORDER BY r.created_at, r.id LIMIT 100`, [viewer]);
  const { rows: actions } = await db.query<{ actor: string | null; target: string | null; action: string; detail: string; created_at: Date }>(`
    SELECT ac.name AS actor, tg.name AS target, x.action, x.detail, x.created_at FROM post_action x
    LEFT JOIN account ac ON ac.id=x.actor_id LEFT JOIN account tg ON tg.id=x.target_id ORDER BY x.id DESC LIMIT 50`);
  return { reports, actions };
}

export async function decideReport(db: Database, actor: string, token: string, report: string, decision: string, hours: number) {
  if (!isModerator(actor)) throw new PostError(403, 'Apenas a moderação decide denúncias.');
  if (!(reportDecisions as readonly string[]).includes(decision) || !idPattern.test(report) ||
      (decision === 'suspend' && !(Number.isInteger(hours) && hours >= 1 && hours <= 8760))) {
    throw new PostError(400, 'Decisão inválida.');
  }
  return run(db, async tx => {
    await session(tx, actor, token);
    await requireActiveFactor(tx, actor, 'moderator', token);
    const { rows: [row] } = await tx.query<{ post_id: string; target_id: string }>(
      "SELECT post_id::text, target_id FROM post_report WHERE id=$1 AND state='open' AND target_id<>$2 FOR UPDATE", [report, actor]).catch(accessLockError);
    if (!row) throw new PostError(409, 'Denúncia inexistente ou já decidida.');
    if (decision === 'suspend' && isModerator(row.target_id)) throw new PostError(403, 'Contas de moderação não são suspensas aqui.');
    // Antes de qualquer UPDATE: quem escreve segura a trava compartilhada e depois espera linhas de post e denúncia.
    if (decision === 'suspend') await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.post.suspension'), hashtext($1))", [row.target_id]);
    const state = decision === 'dismiss' ? 'dismissed' : 'actioned';
    if (decision === 'dismiss') {
      await tx.query("UPDATE post_report SET state=$2, decision=$3, handled_by=$4, decided_at=clock_timestamp() WHERE id=$1", [report, state, decision, actor]);
    } else {
      await tx.query(takeDown, [row.post_id, actor]);
      await tx.query(`UPDATE post_report SET state=$2, decision=$3, handled_by=$4, decided_at=clock_timestamp()
        WHERE post_id=$1::bigint AND state='open'`, [row.post_id, state, decision, actor]);
    }
    if (decision === 'suspend') {
      await tx.query(`INSERT INTO account_feed_suspension (account_id, until, reason, created_by)
        VALUES ($1, clock_timestamp() + make_interval(hours => $2::int), 'denúncia', $3)
        ON CONFLICT (account_id) DO UPDATE SET until=EXCLUDED.until, reason=EXCLUDED.reason, created_by=EXCLUDED.created_by, created_at=now()`,
      [row.target_id, hours, actor]);
    }
    await audit(tx, actor, row.target_id, row.post_id, decision, decision === 'suspend' ? `${hours} h` : '');
    return true;
  });
}

export async function myReports(db: Queryable, account: string) {
  const { rows } = await db.query<{ reason: keyof typeof reportReasons; state: string; created_at: Date }>(
    'SELECT reason, state, created_at FROM post_report WHERE reporter_id=$1 ORDER BY created_at DESC, id LIMIT 20', [account]);
  return rows;
}

export async function suspensionOf(db: Queryable, account: string) {
  const { rows: [row] } = await db.query<{ until: Date }>(
    'SELECT until FROM account_feed_suspension WHERE account_id=$1 AND until > clock_timestamp()', [account]);
  return row?.until ?? null;
}

// Seguir pelo nome de usuário ou pelo código de 11 caracteres: só perfis que aceitaram aparecer na busca.
export async function setFollow(db: Database, account: string, token: string, target: { id?: string; who?: string }, follow: boolean) {
  return run(db, async tx => {
    await session(tx, account, token);
    let id = target.id;
    if (!id) {
      const who = (target.who ?? '').trim();
      const code = /^[A-Za-z0-9]{11}$/.test(who) ? who.toUpperCase() : undefined;
      const username = normalizeUsername(who.replace(/^@/, ''));
      if (!code && !username) throw new PostError(400, 'Informe um nome de usuário ou um código de 11 caracteres.');
      const { rows: [found] } = await tx.query<{ id: string }>(
        'SELECT id FROM account WHERE discoverable AND processing_blocked_at IS NULL AND (public_code=$1 OR username=$2) ORDER BY (public_code=$1) DESC LIMIT 1',
        [code ?? '', username ?? '']);
      if (!found) throw new PostError(404, 'Pessoa não encontrada.');
      id = found.id;
    } else if (!idPattern.test(id)) throw new PostError(404, 'Pessoa não encontrada.');
    if (id === account) throw new PostError(400, 'Você não pode seguir a si mesmo.');
    if (follow) {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.post.follow'), hashtext($1))", [account]);
      const { rows: [target] } = await tx.query(
        `SELECT 1 FROM account a WHERE a.id=$1 AND NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id=$2 AND b.blocked_id=a.id)`, [id, account]);
      if (!target) throw new PostError(404, 'Pessoa não encontrada.');
      const { rows: [count] } = await tx.query<{ total: number }>('SELECT count(*)::int AS total FROM account_follow WHERE follower_id=$1', [account]);
      if (Number(count.total) >= 500) throw new PostError(429, 'Limite de 500 pessoas seguidas.');
      await tx.query('INSERT INTO account_follow (follower_id, followed_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [account, id]);
    } else {
      await tx.query('DELETE FROM account_follow WHERE follower_id=$1 AND followed_id=$2', [account, id]);
    }
    return true;
  });
}

export async function listFollowing(db: Queryable, account: string) {
  const { rows } = await db.query<{ account_id: string; name: string }>(`
    SELECT f.followed_id AS account_id, a.name FROM account_follow f JOIN account a ON a.id=f.followed_id
    WHERE f.follower_id=$1 ORDER BY lower(a.name), f.followed_id LIMIT 500`, [account]);
  return rows;
}

export type TrendingPost = { id: string; author: string; topic: string; excerpt: string; created_at: Date; likes: number; comments: number };

// "Em alta" é só contagem: curtidas e comentários de OUTRAS pessoas feitos depois de `since`, sobre publicações visíveis
// a quem lê (sem removidos, suspensos nem bloqueados). Sem recomendação personalizada; empate pela publicação mais recente.
export async function trendingPosts(db: Queryable, viewer: string, since: Date, limit = 10) {
  const { rows } = await db.query<TrendingPost>(`
    SELECT p.id::text, a.name AS author, p.topic, left(p.body, 160) AS excerpt, p.created_at, hot.likes, hot.comments
    FROM post p JOIN account a ON a.id=p.author_id
    CROSS JOIN LATERAL (SELECT
      (SELECT count(*)::int FROM post_like l WHERE l.post_id=p.id AND l.created_at > $2 AND l.account_id <> $1) AS likes,
      (SELECT count(*)::int FROM post_comment c WHERE c.post_id=p.id AND c.removed_at IS NULL AND c.created_at > $2 AND c.author_id <> $1
        AND NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id=$1 AND b.blocked_id=c.author_id)
        AND NOT EXISTS (SELECT 1 FROM account_feed_suspension s WHERE s.account_id=c.author_id AND s.until > clock_timestamp()) AND NOT EXISTS (SELECT 1 FROM account bl WHERE bl.id=c.author_id AND bl.processing_blocked_at IS NOT NULL)) AS comments
    ) hot
    WHERE ${visiblePost} AND (p.created_at > $2 OR hot.likes > 0 OR hot.comments > 0)
    ORDER BY hot.likes + hot.comments DESC, p.created_at DESC, p.id DESC LIMIT $3`, [viewer, since, limit]);
  return rows;
}
