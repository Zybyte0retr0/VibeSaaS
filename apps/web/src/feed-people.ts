// Pessoas no Feed: bloquear pelo próprio Feed, listas de seguidores/seguindo/bloqueados e a busca.
// O bloqueio usa a mesma account_block das Comunidades, sem exigir comunidade em comum.
import type { Database, Queryable } from './database.ts';
import { retireBlockerStreams } from './communities/moderation.ts';
import { activeAccount, noBlock, visiblePost } from './feed-visibility.ts';
import { pairExclusive } from './feed-notices.ts';
import { normalizeUsername, validNickname } from './identity.ts';
import { likePattern, SearchTimeout } from './message-search.ts';
import {
  PostError, pageSize, postCursorPattern, postKinds, postSelect, postSession, postTopics, runPost, type PostItem
} from './posts.ts';

const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const userPattern = /^[a-z][a-z0-9_-]{2,29}$/;
const missing = () => new PostError(404, 'Pessoa indisponível.');

export async function setFeedBlock(db: Database, account: string, token: string, target: string, blocked: boolean) {
  if (!idPattern.test(target)) throw missing();
  return runPost(db, async tx => {
    await postSession(tx, account, token);
    if (target === account) throw new PostError(400, 'Não é possível bloquear a própria conta.');
    await pairExclusive(tx, account, target);
    let changed: unknown[];
    if (blocked) {
      // Só quem já pode ter sido visto: perfil encontrável, autor de algo no Feed ou ligado por seguir. O resto responde igual a inexistente.
      const { rows: [found] } = await tx.query(`
        SELECT 1 FROM account a WHERE a.id=$1 AND a.removed_at IS NULL AND (a.discoverable
          OR EXISTS (SELECT 1 FROM account_follow f WHERE (f.follower_id=$2 AND f.followed_id=a.id) OR (f.follower_id=a.id AND f.followed_id=$2))
          OR EXISTS (SELECT 1 FROM post p WHERE p.author_id=a.id) OR EXISTS (SELECT 1 FROM post_comment c WHERE c.author_id=a.id))`,
      [target, account]);
      if (!found) throw missing();
      changed = (await tx.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING 1', [account, target])).rows;
      await tx.query('DELETE FROM account_follow WHERE (follower_id=$1 AND followed_id=$2) OR (follower_id=$2 AND followed_id=$1)', [account, target]);
      await tx.query('DELETE FROM feed_notification WHERE (account_id=$1 AND actor_id=$2) OR (account_id=$2 AND actor_id=$1)', [account, target]);
    } else {
      changed = (await tx.query('DELETE FROM account_block WHERE blocker_id=$1 AND blocked_id=$2 RETURNING 1', [account, target])).rows;
    }
    // As Comunidades leem a mesma tabela: fluxos abertos de quem bloqueou são reabertos já filtrados (como no bloqueio de lá).
    if (changed.length) await retireBlockerStreams(tx, account);
    return true;
  });
}

export async function listBlocked(db: Queryable, account: string) {
  const { rows } = await db.query<{ account_id: string; name: string; username: string | null }>(`
    SELECT b.blocked_id AS account_id, a.name, CASE WHEN a.discoverable THEN a.username END AS username
    FROM account_block b JOIN account a ON a.id=b.blocked_id
    WHERE b.blocker_id=$1 ORDER BY lower(a.name), b.blocked_id LIMIT 500`, [account]);
  return rows;
}

export type Person = { account_id: string; name: string; username: string | null };
const followCursor = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6})_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** Quem segue `owner` ou quem `owner` segue. Para terceiros, só quem aceitou `feed_people`; a própria pessoa vê a lista dela inteira. */
export async function listConnections(db: Queryable, viewer: string, owner: string, side: 'followers' | 'following', cursor = '') {
  const match = cursor.match(followCursor);
  if (cursor && !match) return { items: [] as Person[], next: null };
  const [near, far] = side === 'followers' ? ['followed_id', 'follower_id'] : ['follower_id', 'followed_id'];
  const { rows } = await db.query<Person & { cursor: string }>(`
    SELECT a.id AS account_id, a.name, CASE WHEN a.discoverable OR a.id=$1 THEN a.username END AS username,
      to_char(f.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '_' || a.id::text AS cursor
    FROM account_follow f JOIN account a ON a.id=f.${far}
    WHERE f.${near}=$2 AND a.removed_at IS NULL AND ((a.discoverable AND a.feed_people) OR a.id=$1 OR $1::uuid=$2::uuid)
      AND (a.id=$1 OR ${activeAccount('a.id')}) AND ${noBlock('$1', 'a.id')}
      AND ($3::timestamp IS NULL OR (f.created_at, f.${far}) < ($3::timestamp AT TIME ZONE 'UTC', $4::uuid))
    ORDER BY f.created_at DESC, f.${far} DESC LIMIT ${pageSize + 1}`, [viewer, owner, match?.[1] ?? null, match?.[2] ?? null]);
  const items = rows.slice(0, pageSize);
  return { items: items as Person[], next: rows.length > pageSize ? items[items.length - 1].cursor : null };
}

export type FoundPerson = Person & { username: string; headline: string };

async function bounded<T>(db: Database, work: (tx: Queryable) => Promise<T>) {
  return db.transaction(async tx => {
    // Mesmo teto da busca de mensagens: termo comum em base grande não segura o servidor.
    await tx.query("SET LOCAL statement_timeout = '5s'");
    return work(tx);
  }).catch(error => {
    if ((error as { code?: string })?.code === '57014') throw new SearchTimeout();
    throw error;
  });
}

// SQL fixo, montado uma vez com as regras de visibilidade; tudo que vem de fora entra por parâmetro.
const peopleSql = `
  SELECT a.id AS account_id, a.name, a.username, coalesce(d.headline, '') AS headline
  FROM account a LEFT JOIN dev_profile d ON d.account_id=a.id
  WHERE a.discoverable AND a.removed_at IS NULL AND a.id<>$1 AND ${activeAccount('a.id')} AND ${noBlock('$1', 'a.id')}
    AND ((a.feed_people AND (a.username ILIKE $2 OR a.name ILIKE $2)) OR a.username=$4 OR a.public_code=$5)
    AND a.username COLLATE "C" > $3::text
  ORDER BY a.username COLLATE "C" LIMIT ${pageSize + 1}`;

/**
 * Parte do usuário ou do nome acha só quem aceitou `feed_people`; usuário ou código exato acha quem aceitou `discoverable`,
 * como a busca de identidade. Quem não aceitou responde igual a quem não existe. O cursor é o último usuário da página.
 */
export async function searchPeople(db: Database, viewer: string, term: string, cursor = '') {
  if (cursor && !userPattern.test(cursor)) return { items: [] as FoundPerson[], next: null };
  const username = normalizeUsername(term.replace(/^@/, '')) ?? '';
  const code = /^[A-Za-z0-9]{11}$/.test(term) ? term.toUpperCase() : '';
  const { rows } = await bounded(db, tx => tx.query<FoundPerson>(peopleSql, [viewer, likePattern(term), cursor, username, code]));
  const page = rows.slice(0, pageSize);
  // Apelidos antigos podem trazer um contato: nunca saem pela busca (mesmo filtro de findProfile).
  return { items: page.filter(item => validNickname(item.name)), next: rows.length > pageSize ? page[page.length - 1].username : null };
}

export type PostFilter = { term: string; topic: string; kind: string };

const postsSql = `
  SELECT ${postSelect} FROM (
    SELECT p.* FROM post p WHERE ${visiblePost}
      AND ($2::text IS NULL OR p.body ILIKE $2 OR p.code ILIKE $2)
      AND ($3::text IS NULL OR p.topic=$3) AND ($4::text IS NULL OR p.kind=$4)
      AND ($5::timestamp IS NULL OR (p.created_at, p.id) < ($5::timestamp AT TIME ZONE 'UTC', $6::bigint))
    ORDER BY p.created_at DESC, p.id DESC LIMIT ${pageSize + 1}) p
  JOIN account a ON a.id=p.author_id ORDER BY p.created_at DESC, p.id DESC`;

export async function searchPosts(db: Database, viewer: string, filter: PostFilter, cursor = '') {
  const match = cursor.match(postCursorPattern);
  if ((cursor && !match) || (filter.topic && !(postTopics as readonly string[]).includes(filter.topic)) ||
      (filter.kind && !(postKinds as readonly string[]).includes(filter.kind))) return { items: [] as PostItem[], next: null };
  const { rows } = await bounded(db, tx => tx.query<PostItem>(postsSql,
    [viewer, filter.term ? likePattern(filter.term) : null, filter.topic || null, filter.kind || null, match?.[1] ?? null, match?.[2] ?? null]));
  const items = rows.slice(0, pageSize);
  return { items, next: rows.length > pageSize ? items[items.length - 1].cursor : null };
}
