import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { activeAccount, noBlock, visiblePost } from './feed-visibility.ts';
import { mentionNames } from './mentions.ts';

// Avisos do Feed (migração 1072). Gravados na mesma transação da ação que os causa. Nada de texto: só quem, o quê e onde.
// Ordem de travas: sessão → taxa → suspensão → publicação → par de contas (em ordem de conta do destinatário) → aviso.

export type NoticeKind = 'comment' | 'reply' | 'like' | 'reaction' | 'follow' | 'mention';
export type FeedPreferences = { comments: boolean; reactions: boolean; follows: boolean; mentions: boolean };
export const noticePageSize = 20;

const preferenceColumn: Record<NoticeKind, string> = {
  comment: 'feed_comments', reply: 'feed_comments', like: 'feed_reactions', reaction: 'feed_reactions',
  follow: 'feed_follows', mention: 'feed_mentions'
};

// Compartilhada por quem cria vínculo entre duas pessoas (aviso, seguir); exclusiva por quem bloqueia. Assim nada nasce depois do bloqueio.
const pairSharedSql = `SELECT pg_advisory_xact_lock_shared(hashtext('talkbyte.post.pair'), hashtext(least($1::text,$2::text) || greatest($1::text,$2::text)))`;
const pairExclusiveSql = `SELECT pg_advisory_xact_lock(hashtext('talkbyte.post.pair'), hashtext(least($1::text,$2::text) || greatest($1::text,$2::text)))`;
export const pairShared = (tx: Queryable, a: string, b: string) => tx.query(pairSharedSql, [a, b]);
export const pairExclusive = (tx: Queryable, a: string, b: string) => tx.query(pairExclusiveSql, [a, b]);

// SQL fixo, montado uma vez: a coluna da preferência vem da lista acima, nunca de um valor de fora.
const insertSql = (kind: NoticeKind) => `
  INSERT INTO feed_notification (account_id, actor_id, kind, post_id, comment_id)
  SELECT a.id, $2::uuid, $3::text, $4::bigint, $5::bigint FROM account a
  WHERE a.id=$1 AND a.removed_at IS NULL AND a.processing_blocked_at IS NULL AND ${noBlock('a.id', '$2::uuid')} AND ${activeAccount('$2::uuid')}
    AND coalesce((SELECT n.${preferenceColumn[kind]} FROM notification_pref n WHERE n.account_id=a.id), true)
    AND ($4::bigint IS NULL OR EXISTS (SELECT 1 FROM post p WHERE p.id=$4::bigint AND ${visiblePost}))
    AND ($3::text <> 'mention' OR (a.discoverable AND a.feed_people AND NOT EXISTS (SELECT 1 FROM feed_notification x
      WHERE x.account_id=a.id AND x.actor_id=$2::uuid AND x.post_id=$4::bigint AND x.comment_id IS NOT DISTINCT FROM $5::bigint)))
  ON CONFLICT DO NOTHING RETURNING id`;
const inserts = Object.fromEntries((Object.keys(preferenceColumn) as NoticeKind[]).map(kind => [kind, insertSql(kind)])) as Record<NoticeKind, string>;

/** Para cada destinatário, os tipos possíveis em ordem de prioridade: entra o primeiro permitido, e só ele. */
export async function notify(tx: Queryable, actor: string, wanted: Map<string, NoticeKind[]>, post: string | null, comment: string | null = null) {
  for (const account of [...wanted.keys()].sort()) {
    if (account === actor) continue;
    await pairShared(tx, actor, account);
    for (const kind of wanted.get(account)!) {
      const { rows } = await tx.query(inserts[kind], [account, actor, kind, post, comment]);
      if (rows.length) break;
    }
  }
}

/**
 * Acrescenta `mention` aos destinatários citados no texto e ainda não citados no texto anterior. Só quem aceitou `feed_people`.
 * A linha da conta fica travada (FOR SHARE, em ordem de conta) até o commit: uma retirada concorrente ou termina antes e é vista
 * aqui, ou espera. Depois que ela confirma, nenhum aviso de menção novo nasce.
 */
export async function addMentions(tx: Queryable, wanted: Map<string, NoticeKind[]>, body: string, before = '') {
  const old = new Set(mentionNames(before));
  const names = mentionNames(body).filter(name => !old.has(name));
  if (!names.length) return wanted;
  const { rows } = await tx.query<{ id: string }>(`SELECT id FROM account
    WHERE discoverable AND feed_people AND username = ANY(string_to_array($1, ',')) ORDER BY id FOR SHARE`, [names.join(',')]).catch(accessLockError);
  for (const { id } of rows) wanted.set(id, [...wanted.get(id) ?? [], 'mention']);
  return wanted;
}

/** Curtida, reação ou seguir desfeito: o aviso ainda não lido some junto. */
export async function withdraw(tx: Queryable, actor: string, kind: 'like' | 'reaction' | 'follow', target: { post: string } | { account: string }) {
  if ('post' in target) await tx.query('DELETE FROM feed_notification WHERE actor_id=$1 AND kind=$2 AND read_at IS NULL AND post_id=$3::bigint', [actor, kind, target.post]);
  else await tx.query('DELETE FROM feed_notification WHERE actor_id=$1 AND kind=$2 AND read_at IS NULL AND account_id=$3::uuid', [actor, kind, target.account]);
}

// A mesma regra na lista e no contador: $1 é o destinatário, `a` é quem causou o aviso.
export const visibleNotice = `a.removed_at IS NULL AND ${activeAccount('n.actor_id')} AND ${noBlock('$1', 'n.actor_id')}
  AND (n.post_id IS NULL OR EXISTS (SELECT 1 FROM post p WHERE p.id=n.post_id AND ${visiblePost}))
  AND (n.comment_id IS NULL OR EXISTS (SELECT 1 FROM post_comment c WHERE c.id=n.comment_id AND c.removed_at IS NULL))`;

const unreadSql = `SELECT count(*)::int AS total FROM (SELECT 1 FROM feed_notification n JOIN account a ON a.id=n.actor_id
  WHERE n.account_id=$1 AND n.read_at IS NULL AND ${visibleNotice} LIMIT 100) unread`;
export async function unreadCount(db: Queryable, account: string) {
  const { rows: [row] } = await db.query<{ total: number }>(unreadSql, [account]);
  return Number(row.total);
}

export type NoticeItem = {
  id: string; kind: NoticeKind; post_id: string | null; comment_id: string | null; created_at: Date; unread: boolean;
  actor: string; username: string | null;
};

export async function listNotifications(db: Queryable, account: string, cursor = '') {
  if (cursor && !/^\d{1,18}$/.test(cursor)) return { items: [] as NoticeItem[], next: null };
  const { rows } = await db.query<NoticeItem>(`
    SELECT n.id::text, n.kind, n.post_id::text, n.comment_id::text, n.created_at, n.read_at IS NULL AS unread,
      a.name AS actor, CASE WHEN a.discoverable THEN a.username END AS username
    FROM feed_notification n JOIN account a ON a.id=n.actor_id
    WHERE n.account_id=$1 AND ($2::bigint IS NULL OR n.id < $2::bigint) AND ${visibleNotice}
    ORDER BY n.id DESC LIMIT ${noticePageSize + 1}`, [account, cursor || null]);
  const items = rows.slice(0, noticePageSize);
  return { items, next: rows.length > noticePageSize ? items[items.length - 1].id : null };
}

async function owned(db: Database, account: string, token: string, work: (tx: Queryable) => Promise<unknown>) {
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return false;
    await work(tx);
    return true;
  }).catch(denyConflict(false));
}

/** `which` é o número do aviso ou "all". */
export async function markNoticesRead(db: Database, account: string, token: string, which: string) {
  if (which !== 'all' && !/^\d{1,18}$/.test(which)) return false;
  return owned(db, account, token, tx => tx.query(
    'UPDATE feed_notification SET read_at=clock_timestamp() WHERE account_id=$1 AND read_at IS NULL AND ($2::bigint IS NULL OR id=$2::bigint)',
    [account, which === 'all' ? null : which]));
}

export async function feedPreferences(db: Queryable, account: string): Promise<FeedPreferences> {
  const { rows: [row] } = await db.query<FeedPreferences>(`SELECT feed_comments AS comments, feed_reactions AS reactions,
    feed_follows AS follows, feed_mentions AS mentions FROM notification_pref WHERE account_id=$1`, [account]);
  return row ?? { comments: true, reactions: true, follows: true, mentions: true };
}

// Só as colunas do Feed: as preferências de avisos de limite ficam como estão (e vice-versa em agent-notices.ts).
export async function saveFeedPreferences(db: Database, account: string, token: string, value: FeedPreferences) {
  return owned(db, account, token, tx => tx.query(`
    INSERT INTO notification_pref (account_id, feed_comments, feed_reactions, feed_follows, feed_mentions)
    VALUES ($1, $2::boolean, $3::boolean, $4::boolean, $5::boolean)
    ON CONFLICT (account_id) DO UPDATE SET feed_comments=excluded.feed_comments, feed_reactions=excluded.feed_reactions,
      feed_follows=excluded.feed_follows, feed_mentions=excluded.feed_mentions`,
  [account, value.comments, value.reactions, value.follows, value.mentions]));
}
