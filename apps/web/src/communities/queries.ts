import { olderPageSize } from '../older.ts';
import type { Queryable } from '../database.ts';
import { cursorPage, encodeCursor, type PageCursor } from '../page-cursor.ts';
import { attachCommunityReactions } from './reactions.ts';
import type { Community, CommunityMessage, CommunityRole, Membership, MemberState, Room } from './shared.ts';

export type CatalogFilter = { q: string; topic: string; language: string; locale: string; cursor?: PageCursor };

export async function listCommunities(db: Queryable, account: string, filter: CatalogFilter) {
  const like = (value: string) => '%' + value.replace(/[\\%_]/g, character => '\\' + character) + '%';
  // A página (filtros, ordem, cursor e LIMIT) é escolhida primeiro, só com ids e o índice community_by_name;
  // contagem de membros e estado da pessoa são calculados depois, para as linhas devolvidas.
  const { cursor } = filter;
  const direction = cursor?.back ? 'DESC' : 'ASC';
  const { rows } = await db.query<Community & { state: MemberState | null; sort: string }>(`
    SELECT c.id, c.slug, c.name, c.description, c.topic, c.language, c.locale, c.visibility, c.owner_id,
      (SELECT count(*)::int FROM community_member a WHERE a.community_id=c.id AND a.state='active') AS members,
      m.state, lower(c.name) AS sort
    FROM (
      SELECT c.id FROM community c
      WHERE ($2='' OR c.name ILIKE $2 OR c.description ILIKE $2)
        AND ($3='' OR lower(c.topic)=lower($3)) AND ($4='' OR lower(c.language)=lower($4)) AND ($5='' OR lower(c.locale)=lower($5))
        ${cursor ? `AND (lower(c.name), c.id) ${cursor.back ? '<' : '>'} ($6, $7::uuid)` : ''}
      ORDER BY lower(c.name) ${direction}, c.id ${direction} LIMIT 21
    ) page JOIN community c ON c.id=page.id
    LEFT JOIN community_member m ON m.community_id=c.id AND m.account_id=$1
    ORDER BY lower(c.name) ${direction}, c.id ${direction}
  `, [account, filter.q ? like(filter.q) : '', filter.topic, filter.language, filter.locale, ...(cursor ? [cursor.key, cursor.id] : [])]);
  return cursorPage(rows, 20, cursor, row => encodeCursor(row.sort, row.id));
}

// Um texto em formato de UUID só vale como id: um endereço (slug) igual ao UUID de outra comunidade não a sequestra.
export async function getCommunity(db: Queryable, account: string, id: string) {
  const { rows: [row] } = await db.query<Community & Membership>(`
    SELECT c.id, c.slug, c.name, c.description, c.topic, c.language, c.locale, c.visibility, c.owner_id,
      (SELECT count(*)::int FROM community_member a WHERE a.community_id=c.id AND a.state='active') AS members,
      m.state, m.muted_until, m.access_version,
      CASE WHEN c.owner_id=$2 THEN 'owner' WHEN m.state='active' THEN m.role END AS role
    FROM community c LEFT JOIN community_member m ON m.community_id=c.id AND m.account_id=$2
    WHERE CASE WHEN $1 ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN c.id::text=$1 ELSE c.slug=$1 END
  `, [id, account]);
  if (!row) return;
  const { state, role, muted_until, access_version, ...community } = row;
  return { community: community as Community, membership: { state, role, muted_until, access_version } as Membership };
}

// Reads require an active membership; returns undefined otherwise (indistinguishable from absence).
export async function readable(db: Queryable, account: string, community: string, room?: string) {
  const { rows: [row] } = await db.query<{ ok: boolean; room: string | null }>(`
    SELECT true AS ok, r.id AS room FROM community_member m
    LEFT JOIN community_room r ON r.community_id=m.community_id AND (r.id::text=$3 OR ($3='' AND r.position=1))
    WHERE m.community_id=$1 AND m.account_id=$2 AND m.state='active'
  `, [community, account, room ?? '']);
  if (!row || !row.room) return;
  return row.room;
}

export async function listRooms(db: Queryable, community: string) {
  const { rows } = await db.query<Room>('SELECT id, name, position FROM community_room WHERE community_id=$1 ORDER BY position', [community]);
  return rows;
}

const visibleMessages = `
  SELECT msg.id::text AS id, a.name AS author, msg.author_id, msg.body, msg.created_at, msg.removed_at IS NOT NULL AS removed
  FROM community_message msg JOIN account a ON a.id=msg.author_id
  WHERE msg.room_id=$1 AND NOT EXISTS (SELECT FROM account_block b WHERE b.blocker_id=$2 AND b.blocked_id=msg.author_id)`;

// Uma página da sala: as mais recentes ou as anteriores a `before`. `older` é o cursor da página seguinte, se houver.
export async function historyPage(db: Queryable, account: string, community: string, room: string, before: string | null = null) {
  if (!await readable(db, account, community, room)) return;
  const { rows } = await db.query<CommunityMessage>(`SELECT * FROM (${visibleMessages} AND msg.id < coalesce($3::bigint, 9223372036854775807)
    ORDER BY msg.id DESC LIMIT ${olderPageSize + 1}) recent ORDER BY id::bigint`, [room, account, before]);
  const messages = rows.slice(-olderPageSize);
  await attachCommunityReactions(db, 'message', messages, account);
  return { messages, older: rows.length > olderPageSize ? messages[0].id : undefined };
}

export async function history(db: Queryable, account: string, community: string, room: string) {
  return (await historyPage(db, account, community, room))?.messages;
}

export async function messagesAfter(db: Queryable, account: string, room: string, after: string) {
  const { rows } = await db.query<CommunityMessage>(`${visibleMessages} AND msg.id > $3::bigint ORDER BY msg.id LIMIT 100`,
    [room, account, after]);
  return rows;
}

export async function listMembers(db: Queryable, account: string, community: string) {
  if (!await readable(db, account, community)) return;
  const { rows } = await db.query<{ account_id: string; name: string; role: CommunityRole }>(`
    SELECT m.account_id, a.name, CASE WHEN c.owner_id=m.account_id THEN 'owner' ELSE m.role END AS role
    FROM community_member m JOIN account a ON a.id=m.account_id JOIN community c ON c.id=m.community_id
    WHERE m.community_id=$1 AND m.state='active'
      AND NOT EXISTS (SELECT FROM account_block b WHERE b.blocker_id=$2 AND b.blocked_id=m.account_id)
    ORDER BY (c.owner_id=m.account_id) DESC, m.role DESC, lower(a.name), m.account_id LIMIT 500`, [community, account]);
  return rows;
}

export async function listBlocks(db: Queryable, account: string) {
  const { rows } = await db.query<{ account_id: string; name: string }>(`
    SELECT b.blocked_id AS account_id, a.name FROM account_block b JOIN account a ON a.id=b.blocked_id
    WHERE b.blocker_id=$1 ORDER BY lower(a.name), b.blocked_id`, [account]);
  return rows;
}

export type CommunityNews = { id: string; name: string; news: number; latest: Date };

// Novidades desde `since` nas comunidades em que a conta participa. Só tabelas de comunidades e bloqueios:
// nada de workspace. Mensagens removidas, próprias e de pessoas bloqueadas não contam.
export async function communityNews(db: Queryable, account: string, since: Date, limit = 10) {
  // Por comunidade, no máximo 100 mensagens (a tela mostra "99+"), da mais nova para trás pelo índice (community_id, created_at).
  const { rows } = await db.query<CommunityNews>(`
    SELECT c.id, c.name, n.news, n.latest
    FROM community_member me JOIN community c ON c.id=me.community_id
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS news, max(recent.created_at) AS latest FROM (
        SELECT msg.created_at FROM community_message msg
        WHERE msg.community_id = ANY(ARRAY[c.id]) AND msg.removed_at IS NULL AND msg.created_at > $2 AND msg.author_id <> $1
          AND NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id=$1 AND b.blocked_id=msg.author_id)
        ORDER BY msg.community_id DESC, msg.created_at DESC LIMIT 100) recent) n
    WHERE me.account_id=$1 AND me.state='active' AND n.news > 0
    ORDER BY n.news DESC, c.name, c.id LIMIT $3`, [account, since, limit]);
  return rows;
}
