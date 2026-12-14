import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { invalidate } from './workspace-events.ts';

// Communities never read workspace tables: a workspace role grants nothing here and vice versa.
// Lock order everywhere: session → rate key (advisory) → community row → member rows (by account id) → room.

export type Visibility = 'public' | 'approval';
export type CommunityRole = 'owner' | 'moderator' | 'member';
export type MemberState = 'pending' | 'active' | 'declined' | 'left' | 'expelled';
export type Community = {
  id: string; slug: string; name: string; description: string; topic: string; language: string;
  locale: string; visibility: Visibility; owner_id: string; members: number;
};
export type Membership = {
  state: MemberState | null; role: CommunityRole | null; muted_until: Date | null; access_version: string | null;
};
export type Room = { id: string; name: string; position: number };
export type CommunityMessage = {
  id: string; author: string; author_id: string; body: string | null; created_at: Date; removed: boolean;
};

export class CommunityError extends Error {
  constructor(public status: number, message: string, public retryAfter?: number) { super(message); }
}

const conflict = Symbol('conflict');
async function run<T>(db: Database, operation: (tx: Queryable) => Promise<T>): Promise<T> {
  const result = await db.transaction(operation).catch(denyConflict<typeof conflict>(conflict));
  if (result === conflict) throw new CommunityError(409, 'O acesso mudou durante a operação. Tente novamente.');
  return result;
}

const unavailable = () => new CommunityError(404, 'Comunidade indisponível.');

async function session(tx: Queryable, account: string, token: string) {
  if (!await lockSession(tx, account, hashToken(token))) throw new CommunityError(403, 'Sessão inválida.');
}

export function messageLimit() {
  const value = Number(process.env.TALKBYTE_COMMUNITY_MESSAGES_PER_MINUTE ?? 12);
  return Number.isInteger(value) && value >= 1 && value <= 120 ? value : 12;
}

// Same normalization the client applies before rendering: NFKC, no format characters, lower case.
export function normalizeText(value: string) {
  return value.normalize('NFKC').replace(/[\p{Cf}͏ᅟᅠㅤﾠ]/gu, '').toLowerCase();
}
const tlds = 'com|net|org|io|dev|app|br|me|co|ai|xyz|info|gg|ly|to|sh|tv|us|uk|de|fr|es|pt|ru|cn|jp|in|site|online|link|click|top|club|shop|store|live|biz|ws|cc|tk|ml|ga|cf|gq|zip|mov';
const linkPattern = new RegExp(`(?:[a-z][a-z0-9+.-]{1,20}:\\/\\/|www\\s*\\.|\\b[a-z0-9-]+(?:\\s*\\.\\s*[a-z0-9-]+)*\\s*\\.\\s*(?:${tlds})\\b|\\bhxxps?\\b|\\[\\s*\\.\\s*\\]|\\(\\s*dot\\s*\\))`, 'u');
export function containsLink(value: string) {
  return linkPattern.test(normalizeText(value));
}
// Conta por trecho separado por espaço, com a mesma normalização; um endereço vale um link.
export function countLinks(value: string) {
  return normalizeText(value).split(/\s+/).filter(token => token && linkPattern.test(token)).length;
}

export function slugify(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
}

function clean(value: string | null | undefined, max: number) {
  const text = (value ?? '').replace(/[\0\p{Cc}]/gu, ' ').trim();
  return text.length <= max ? text : undefined;
}

export type CommunityInput = {
  name: string; slug?: string; description: string; topic: string; language: string; locale: string; visibility: string;
};

export function validateInput(input: CommunityInput) {
  const name = clean(input.name, 60);
  const description = clean(input.description, 500);
  const topic = clean(input.topic, 40);
  const language = clean(input.language, 40);
  const locale = clean(input.locale, 40);
  const slug = slugify(input.slug?.trim() || input.name);
  if (!name || name.length < 2 || description === undefined || !topic || !language || !locale ||
      slug.length < 2 || (input.visibility !== 'public' && input.visibility !== 'approval')) return;
  return { name, description, topic, language, locale, slug, visibility: input.visibility as Visibility };
}

async function audit(tx: Queryable, community: string, actor: string | null, target: string | null, action: string, detail = '') {
  await tx.query('INSERT INTO community_action (community_id, actor_id, target_id, action, detail) VALUES ($1,$2,$3,$4,$5)',
    [community, actor, target, action, detail]);
}

export async function createCommunity(db: Database, account: string, token: string, input: CommunityInput) {
  const data = validateInput(input);
  if (!data) throw new CommunityError(400, 'Revise nome, descrição, tema, linguagem, idioma e visibilidade.');
  try {
    return await run(db, async tx => {
      await session(tx, account, token);
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.community.create'), hashtext($1))", [account]);
      const { rows: [owned] } = await tx.query<{ total: number }>('SELECT count(*)::int AS total FROM community WHERE owner_id=$1', [account]);
      if (Number(owned.total) >= 5) throw new CommunityError(429, 'Limite de 5 comunidades por conta.');
      const { rows: [created] } = await tx.query<{ id: string }>(`
        INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [data.slug, data.name, data.description, data.topic, data.language, data.locale, data.visibility, account]);
      await tx.query("INSERT INTO community_member (community_id, account_id, state) VALUES ($1,$2,'active')", [created.id, account]);
      await tx.query("INSERT INTO community_room (community_id, name, position) VALUES ($1,'geral',1)", [created.id]);
      await audit(tx, created.id, account, null, 'create');
      return created.id;
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
      throw new CommunityError(409, 'Já existe uma comunidade com esse endereço.');
    }
    throw error;
  }
}

export type CatalogFilter = { q: string; topic: string; language: string; locale: string; page: number };

export async function listCommunities(db: Queryable, account: string, filter: CatalogFilter) {
  const like = (value: string) => '%' + value.replace(/[\\%_]/g, character => '\\' + character) + '%';
  const { rows } = await db.query<Community & { state: MemberState | null }>(`
    SELECT c.id, c.slug, c.name, c.description, c.topic, c.language, c.locale, c.visibility, c.owner_id,
      (SELECT count(*)::int FROM community_member a WHERE a.community_id=c.id AND a.state='active') AS members,
      m.state
    FROM community c LEFT JOIN community_member m ON m.community_id=c.id AND m.account_id=$1
    WHERE ($2='' OR c.name ILIKE $2 OR c.description ILIKE $2)
      AND ($3='' OR lower(c.topic)=lower($3)) AND ($4='' OR lower(c.language)=lower($4)) AND ($5='' OR lower(c.locale)=lower($5))
    ORDER BY lower(c.name), c.id LIMIT 21 OFFSET $6
  `, [account, filter.q ? like(filter.q) : '', filter.topic, filter.language, filter.locale, (filter.page - 1) * 20]);
  return { items: rows.slice(0, 20), more: rows.length > 20 };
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

export async function history(db: Queryable, account: string, community: string, room: string) {
  if (!await readable(db, account, community, room)) return;
  const { rows } = await db.query<CommunityMessage>(`SELECT * FROM (${visibleMessages} ORDER BY msg.id DESC LIMIT 50) recent ORDER BY id::bigint`,
    [room, account]);
  return rows;
}

export async function messagesAfter(db: Queryable, account: string, room: string, after: string) {
  const { rows } = await db.query<CommunityMessage>(`${visibleMessages} AND msg.id > $3::bigint ORDER BY msg.id LIMIT 100`,
    [room, account, after]);
  return rows;
}

async function lockMembers(tx: Queryable, community: string, accounts: string[]) {
  const { rows } = await tx.query<{ account_id: string; state: MemberState; role: 'member' | 'moderator';
    muted_until: Date | null; access_version: string; owner: boolean }>(`
    SELECT m.account_id, m.state, m.role, m.muted_until, m.access_version, c.owner_id=m.account_id AS owner
    FROM community_member m JOIN community c ON c.id=m.community_id
    WHERE m.community_id=$1 AND m.account_id = ANY($2::uuid[])
    ORDER BY m.account_id FOR UPDATE OF m
  `, [community, [...new Set(accounts)].sort()]).catch(accessLockError);
  return new Map(rows.map(row => [row.account_id, row]));
}

function roleOf(row?: { state: MemberState; role: string; owner: boolean }): CommunityRole | undefined {
  if (!row || row.state !== 'active') return;
  return row.owner ? 'owner' : row.role as CommunityRole;
}

// Moderators act on members only; the owner on everyone but themself.
function outranks(actor: CommunityRole | undefined, target: CommunityRole | 'none') {
  if (actor === 'owner') return target !== 'owner';
  if (actor === 'moderator') return target === 'member' || target === 'none';
  return false;
}

async function retire(tx: Queryable, community: string, account: string, previous: string) {
  await tx.query('UPDATE community_member SET access_version=gen_random_uuid() WHERE community_id=$1 AND account_id=$2', [community, account]);
  await invalidate(tx, previous);
}

export async function joinCommunity(db: Database, account: string, token: string, community: string) {
  return run(db, async tx => {
    await session(tx, account, token);
    const { rows: [target] } = await tx.query<{ visibility: Visibility }>('SELECT visibility FROM community WHERE id=$1', [community]);
    if (!target) throw unavailable();
    // Ordem: sessão → taxa por conta (advisory) → associação. A contagem usa o registro de ações:
    // sair e pedir de novo continua contando, e pedidos paralelos em outras comunidades esperam a vez.
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.community.join'), hashtext($1))", [account]);
    const current = (await lockMembers(tx, community, [account])).get(account);
    if (current?.state === 'active' || current?.state === 'pending') return current.state;
    if (current?.state === 'expelled') throw new CommunityError(403, 'Você foi expulso desta comunidade.');
    const { rows: [recent] } = await tx.query<{ requests: number; total: number }>(`
      SELECT count(*) FILTER (WHERE action='request')::int AS requests, count(*)::int AS total FROM community_action
      WHERE actor_id=$1 AND action IN ('join','request') AND created_at > clock_timestamp() - interval '1 hour'`, [account]);
    if (target.visibility === 'approval' && Number(recent.requests) >= 10) throw new CommunityError(429, 'Muitos pedidos de entrada. Aguarde.', 3600);
    if (Number(recent.total) >= 30) throw new CommunityError(429, 'Muitas entradas em comunidades. Aguarde.', 3600);
    const state = target.visibility === 'public' ? 'active' : 'pending';
    await tx.query(`INSERT INTO community_member (community_id, account_id, state) VALUES ($1,$2,$3)
      ON CONFLICT (community_id, account_id) DO UPDATE SET state=EXCLUDED.state, role='member',
        joined_at=clock_timestamp(), access_version=gen_random_uuid()`, [community, account, state]);
    await audit(tx, community, account, account, state === 'active' ? 'join' : 'request');
    return state;
  });
}

export async function leaveCommunity(db: Database, account: string, token: string, community: string) {
  return run(db, async tx => {
    await session(tx, account, token);
    const current = (await lockMembers(tx, community, [account])).get(account);
    if (!current || (current.state !== 'active' && current.state !== 'pending')) throw unavailable();
    if (current.owner) throw new CommunityError(409, 'O dono não pode sair sem um sucessor.');
    await tx.query("UPDATE community_member SET state='left', role='member', access_version=gen_random_uuid() WHERE community_id=$1 AND account_id=$2",
      [community, account]);
    await invalidate(tx, current.access_version);
    await audit(tx, community, account, account, current.state === 'pending' ? 'cancel' : 'leave');
    return true;
  });
}

export type ModerationAction = 'approve' | 'decline' | 'mute' | 'unmute' | 'expel' | 'remove' | 'unban' | 'promote' | 'demote';
export const moderationActions = ['approve', 'decline', 'mute', 'unmute', 'expel', 'remove', 'unban', 'promote', 'demote'] as const;

async function apply(tx: Queryable, community: string, actor: string, target: string, action: ModerationAction,
  options: { minutes?: number; version?: string }) {
  if (actor === target) throw new CommunityError(403, 'Ação indisponível para a própria conta.');
  const rows = await lockMembers(tx, community, [actor, target]);
  const me = roleOf(rows.get(actor));
  const subject = rows.get(target);
  if (!me || me === 'member' || !subject) throw unavailable();
  const subjectRole = subject.owner ? 'owner' : subject.state === 'active' ? subject.role : 'none';
  const ownerOnly = action === 'unban' || action === 'promote' || action === 'demote';
  if ((ownerOnly && me !== 'owner') || !outranks(me, subjectRole)) throw new CommunityError(403, 'Sem permissão para esta ação.');
  const expected: Record<ModerationAction, MemberState> = {
    approve: 'pending', decline: 'pending', unban: 'expelled', mute: 'active', unmute: 'active',
    expel: 'active', remove: 'active', promote: 'active', demote: 'active'
  };
  if (subject.state !== expected[action] && !(action === 'expel' && subject.state === 'pending')) {
    throw new CommunityError(409, 'A situação desta pessoa mudou.');
  }
  if ((action === 'approve' || action === 'decline') && options.version !== subject.access_version) {
    throw new CommunityError(409, 'Este pedido mudou. Recarregue a fila.');
  }
  if (action === 'promote' && subject.role !== 'member') throw new CommunityError(409, 'Já é moderador.');
  if (action === 'demote' && subject.role !== 'moderator') throw new CommunityError(409, 'Não é moderador.');
  let detail = '';
  const params = [community, target];
  switch (action) {
    case 'approve':
      await tx.query("UPDATE community_member SET state='active', joined_at=clock_timestamp(), access_version=gen_random_uuid() WHERE community_id=$1 AND account_id=$2", params);
      break;
    case 'decline':
      await tx.query("UPDATE community_member SET state='declined', access_version=gen_random_uuid() WHERE community_id=$1 AND account_id=$2", params);
      break;
    case 'mute': {
      const minutes = options.minutes ?? 0;
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) throw new CommunityError(400, 'Prazo inválido (1 minuto a 7 dias).');
      await tx.query("UPDATE community_member SET muted_until=clock_timestamp() + make_interval(mins => $3::int) WHERE community_id=$1 AND account_id=$2",
        [...params, minutes]);
      detail = `${minutes} min`;
      break;
    }
    case 'unmute':
      await tx.query('UPDATE community_member SET muted_until=NULL WHERE community_id=$1 AND account_id=$2', params);
      break;
    case 'expel':
      await tx.query("UPDATE community_member SET state='expelled', role='member', expelled_at=clock_timestamp() WHERE community_id=$1 AND account_id=$2", params);
      await retire(tx, community, target, subject.access_version);
      break;
    case 'remove':
      await tx.query("UPDATE community_member SET state='left', role='member' WHERE community_id=$1 AND account_id=$2", params);
      await retire(tx, community, target, subject.access_version);
      break;
    case 'unban':
      await tx.query("UPDATE community_member SET state='left', expelled_at=NULL WHERE community_id=$1 AND account_id=$2", params);
      break;
    case 'promote': case 'demote':
      await tx.query('UPDATE community_member SET role=$3 WHERE community_id=$1 AND account_id=$2',
        [...params, action === 'promote' ? 'moderator' : 'member']);
      await retire(tx, community, target, subject.access_version);
      break;
  }
  await audit(tx, community, actor, target, action, detail);
}

export async function moderate(db: Database, actor: string, token: string, community: string, target: string,
  action: ModerationAction, options: { minutes?: number; version?: string } = {}) {
  return run(db, async tx => {
    await session(tx, actor, token);
    await apply(tx, community, actor, target, action, options);
    return true;
  });
}

export async function createRoom(db: Database, account: string, token: string, community: string, rawName: string) {
  const name = slugify(rawName).slice(0, 32).replace(/-+$/, '');
  if (!name || name === 'geral') throw new CommunityError(400, 'Nome de sala inválido.');
  try {
    return await run(db, async tx => {
      await session(tx, account, token);
      const { rows: [owner] } = await tx.query('SELECT id FROM community WHERE id=$1 AND owner_id=$2 FOR UPDATE', [community, account])
        .catch(accessLockError);
      if (!owner || roleOf((await lockMembers(tx, community, [account])).get(account)) !== 'owner') {
        throw new CommunityError(403, 'Só o dono cria salas.');
      }
      const { rows: [room] } = await tx.query<{ id: string }>(`
        INSERT INTO community_room (community_id, name, position)
        SELECT $1, $2, coalesce(max(position), 0) + 1 FROM community_room WHERE community_id=$1
        HAVING coalesce(max(position), 0) < 20 RETURNING id`, [community, name]);
      if (!room) throw new CommunityError(409, 'Limite de 20 salas atingido.');
      await audit(tx, community, account, null, 'room', name);
      return room.id;
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') throw new CommunityError(409, 'Já existe uma sala com esse nome.');
    throw error;
  }
}

export async function setVisibility(db: Database, account: string, token: string, community: string, visibility: string) {
  if (visibility !== 'public' && visibility !== 'approval') throw new CommunityError(400, 'Visibilidade inválida.');
  return run(db, async tx => {
    await session(tx, account, token);
    const { rows } = await tx.query('UPDATE community SET visibility=$3 WHERE id=$1 AND owner_id=$2 RETURNING id', [community, account, visibility]);
    if (!rows.length) throw new CommunityError(403, 'Só o dono altera a visibilidade.');
    await audit(tx, community, account, null, 'visibility', visibility);
    return true;
  });
}

export async function sendCommunityMessage(db: Database, account: string, token: string, community: string, room: string, raw: string) {
  const body = raw.replace(/\r\n?/g, '\n').replace(/\0/g, '').trim();
  if (!body || body.length > 2000) throw new CommunityError(400, 'A mensagem deve ter de 1 a 2000 caracteres.');
  const limit = messageLimit();
  return run(db, async tx => {
    await session(tx, account, token);
    // Serialize the count and the insert per account, across rooms and communities.
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.community.rate'), hashtext($1))", [account]);
    const { rows: [rate] } = await tx.query<{ total: number; wait: number }>(`
      SELECT count(*)::int AS total,
        ceil(extract(epoch FROM min(created_at) + interval '60 seconds' - clock_timestamp()))::int AS wait
      FROM (SELECT created_at FROM community_message WHERE author_id=$1 AND created_at > clock_timestamp() - interval '60 seconds'
        ORDER BY created_at DESC LIMIT $2) recent`, [account, limit]);
    if (Number(rate.total) >= limit) {
      const wait = Math.max(1, Number(rate.wait));
      throw new CommunityError(429, `Limite de mensagens atingido. Aguarde ${wait} s.`, wait);
    }
    const { rows: [member] } = await tx.query<{ state: MemberState; muted: boolean; until: Date | null; fresh: boolean }>(`
      SELECT m.state, m.muted_until > clock_timestamp() AS muted, m.muted_until AS until,
        coalesce(a.registered_at > clock_timestamp() - interval '1 hour', false) AS fresh
      FROM community_member m JOIN account a ON a.id=m.account_id
      WHERE m.community_id=$1 AND m.account_id=$2 FOR SHARE OF m`, [community, account]).catch(accessLockError);
    if (!member || member.state !== 'active') throw unavailable();
    if (member.muted) throw new CommunityError(403, `Você está silenciado até ${member.until?.toISOString()}.`);
    if (member.fresh && containsLink(body)) throw new CommunityError(403, 'Contas criadas há menos de uma hora não podem enviar links.');
    // Allocate IDs only after earlier writers in this room commit or roll back.
    const { rows: [target] } = await tx.query('SELECT id FROM community_room WHERE id=$1 AND community_id=$2 FOR UPDATE', [room, community])
      .catch(accessLockError);
    if (!target) throw unavailable();
    const { rows: [inserted] } = await tx.query<{ id: string }>(`
      INSERT INTO community_message (community_id, room_id, author_id, body)
      SELECT $1, $2, $3, $4 FROM session WHERE account_id=$3 AND token_hash=$5 AND expires_at > clock_timestamp()
      RETURNING id::text`, [community, room, account, body, hashToken(token)]);
    if (!inserted) throw new CommunityError(403, 'Sessão inválida.');
    return inserted.id;
  });
}

export async function removeMessage(db: Database, actor: string, token: string, community: string, message: string) {
  if (!/^\d{1,18}$/.test(message)) throw unavailable();
  return run(db, async tx => {
    await session(tx, actor, token);
    const { rows: [found] } = await tx.query<{ author_id: string }>(
      'SELECT author_id FROM community_message WHERE id=$1 AND community_id=$2 AND removed_at IS NULL', [message, community]);
    if (!found) throw unavailable();
    const rows = await lockMembers(tx, community, [actor, found.author_id]);
    const me = roleOf(rows.get(actor));
    const author = rows.get(found.author_id);
    const authorRole = author?.owner ? 'owner' : author?.state === 'active' ? author.role : 'none';
    if (!me || (found.author_id !== actor && !outranks(me, authorRole))) throw new CommunityError(403, 'Sem permissão para remover.');
    await removeLocked(tx, community, actor, message, found.author_id);
    return true;
  });
}

async function removeLocked(tx: Queryable, community: string, actor: string, message: string, author: string) {
  await tx.query(`UPDATE community_message SET body=NULL, removed_at=clock_timestamp(), removed_by=$3
    WHERE id=$1 AND community_id=$2 AND removed_at IS NULL`, [message, community, actor]);
  await audit(tx, community, actor, author, 'delete-message', message);
}

export const reportReasons = { spam: 'Spam', abuse: 'Abuso', harassment: 'Assédio', illegal: 'Conteúdo ilegal', other: 'Outro' } as const;

export async function reportCommunity(db: Database, reporter: string, token: string, community: string,
  target: { message?: string; account?: string }, reason: string) {
  if (!(reason in reportReasons)) throw new CommunityError(400, 'Motivo inválido.');
  if (target.message !== undefined && !/^\d{1,18}$/.test(target.message)) throw unavailable();
  return run(db, async tx => {
    await session(tx, reporter, token);
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.community.report'), hashtext($1))", [reporter]);
    const { rows: [recent] } = await tx.query<{ total: number }>(`SELECT count(*)::int AS total FROM community_report
      WHERE reporter_id=$1 AND created_at > clock_timestamp() - interval '1 hour'`, [reporter]);
    if (Number(recent.total) >= 20) throw new CommunityError(429, 'Muitas denúncias. Aguarde.', 3600);
    let subject = target.account;
    if (target.message) {
      const { rows: [message] } = await tx.query<{ author_id: string }>(`
        SELECT author_id FROM community_message WHERE id=$1 AND community_id=$2 AND removed_at IS NULL`, [target.message, community]);
      subject = message?.author_id;
    }
    if (!subject) throw unavailable();
    const rows = await lockMembers(tx, community, [reporter, subject]);
    if (!roleOf(rows.get(reporter)) || !rows.get(subject) || reporter === subject) throw unavailable();
    const { rows: inserted } = await tx.query(`
      INSERT INTO community_report (community_id, reporter_id, message_id, target_id, reason)
      VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (reporter_id, target_id, coalesce(message_id, 0)) WHERE state='open' DO NOTHING RETURNING id`,
    [community, reporter, target.message ?? null, subject, reason]);
    return inserted.length ? 'created' : 'duplicate';
  });
}

export type QueueReport = { id: string; reason: keyof typeof reportReasons; target: string; target_id: string; excerpt: string | null;
  message_id: string | null; created_at: Date };

// The queue never carries the reporter. Cases against the viewer or against someone they cannot judge are hidden.
export async function moderationQueue(db: Queryable, actor: string, community: string) {
  const { rows: [me] } = await db.query<{ role: CommunityRole }>(`
    SELECT CASE WHEN c.owner_id=m.account_id THEN 'owner' ELSE m.role END AS role
    FROM community_member m JOIN community c ON c.id=m.community_id
    WHERE m.community_id=$1 AND m.account_id=$2 AND m.state='active'`, [community, actor]);
  if (!me || me.role === 'member') return;
  const [requests, reports, members, actions] = await Promise.all([
    db.query<{ account_id: string; name: string; access_version: string; joined_at: Date }>(`
      SELECT m.account_id, a.name, m.access_version, m.joined_at FROM community_member m JOIN account a ON a.id=m.account_id
      WHERE m.community_id=$1 AND m.state='pending' ORDER BY m.joined_at, m.account_id LIMIT 100`, [community]),
    db.query<QueueReport>(`
      SELECT r.id, r.reason, a.name AS target, r.target_id, msg.body AS excerpt, r.message_id::text, r.created_at
      FROM community_report r JOIN account a ON a.id=r.target_id
      JOIN community c ON c.id=r.community_id
      JOIN community_member t ON t.community_id=r.community_id AND t.account_id=r.target_id
      LEFT JOIN community_message msg ON msg.id=r.message_id
      WHERE r.community_id=$1 AND r.state='open' AND r.target_id<>$2 AND c.owner_id<>r.target_id
        AND ($3='owner' OR NOT (t.state='active' AND t.role='moderator'))
      ORDER BY r.created_at, r.id LIMIT 100`, [community, actor, me.role]),
    db.query<{ account_id: string; name: string; role: CommunityRole; state: MemberState; muted_until: Date | null }>(`
      SELECT m.account_id, a.name, CASE WHEN c.owner_id=m.account_id THEN 'owner' ELSE m.role END AS role, m.state,
        CASE WHEN m.muted_until > now() THEN m.muted_until END AS muted_until
      FROM community_member m JOIN account a ON a.id=m.account_id JOIN community c ON c.id=m.community_id
      WHERE m.community_id=$1 AND m.state IN ('active', 'expelled') ORDER BY m.state, lower(a.name), m.account_id LIMIT 500`, [community]),
    db.query<{ action: string; detail: string; actor: string | null; target: string | null; created_at: Date }>(`
      SELECT h.action, h.detail, actor.name AS actor, target.name AS target, h.created_at FROM community_action h
      LEFT JOIN account actor ON actor.id=h.actor_id LEFT JOIN account target ON target.id=h.target_id
      WHERE h.community_id=$1 AND h.action NOT IN ('join', 'request', 'cancel', 'leave', 'create')
      ORDER BY h.id DESC LIMIT 50`, [community])
  ]);
  return { role: me.role, requests: requests.rows, reports: reports.rows, members: members.rows, actions: actions.rows };
}

export const reportDecisions = ['dismiss', 'delete-message', 'mute', 'expel'] as const;
export type ReportDecision = typeof reportDecisions[number];

export async function decideReport(db: Database, actor: string, token: string, community: string, report: string,
  decision: ReportDecision, minutes?: number) {
  return run(db, async tx => {
    await session(tx, actor, token);
    const { rows: [found] } = await tx.query<{ target_id: string; message_id: string | null }>(`
      SELECT target_id, message_id::text FROM community_report WHERE id=$1 AND community_id=$2 AND state='open' FOR UPDATE`,
    [report, community]).catch(accessLockError);
    if (!found) throw new CommunityError(409, 'Esta denúncia já foi decidida.');
    if (found.target_id === actor) throw new CommunityError(403, 'Ninguém decide o próprio caso.');
    if (decision === 'dismiss' || decision === 'delete-message') {
      const rows = await lockMembers(tx, community, [actor, found.target_id]);
      const me = roleOf(rows.get(actor));
      const subject = rows.get(found.target_id);
      const subjectRole = subject?.owner ? 'owner' : subject?.state === 'active' ? subject.role : 'none';
      if (!me || me === 'member' || !outranks(me, subjectRole)) throw new CommunityError(403, 'Sem permissão para decidir.');
      if (decision === 'delete-message') {
        if (!found.message_id) throw new CommunityError(400, 'A denúncia não aponta uma mensagem.');
        await removeLocked(tx, community, actor, found.message_id, found.target_id);
      } else {
        await audit(tx, community, actor, found.target_id, 'dismiss');
      }
    } else {
      await apply(tx, community, actor, found.target_id, decision, { minutes });
    }
    await tx.query(`UPDATE community_report SET state=$2, handled_by=$3, decision=$4, decided_at=clock_timestamp() WHERE id=$1`,
      [report, decision === 'dismiss' ? 'dismissed' : 'actioned', actor, decision]);
    return true;
  });
}

export async function myReports(db: Queryable, account: string, community: string) {
  const { rows } = await db.query<{ reason: keyof typeof reportReasons; state: string; created_at: Date }>(`
    SELECT reason, state, created_at FROM community_report WHERE reporter_id=$1 AND community_id=$2
    ORDER BY created_at DESC LIMIT 20`, [account, community]);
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

// Personal and unilateral: only the blocker's view changes. Their open streams are retired so tabs reload filtered.
export async function setBlock(db: Database, account: string, token: string, target: string, blocked: boolean) {
  return run(db, async tx => {
    await session(tx, account, token);
    if (target === account) throw new CommunityError(400, 'Não é possível bloquear a própria conta.');
    if (blocked) {
      const { rows: [shared] } = await tx.query(`
        SELECT 1 FROM community_member mine JOIN community_member theirs ON theirs.community_id=mine.community_id
        WHERE mine.account_id=$1 AND mine.state='active' AND theirs.account_id=$2 LIMIT 1`, [account, target]);
      if (!shared) throw new CommunityError(404, 'Pessoa indisponível.');
      await tx.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [account, target]);
    } else {
      await tx.query('DELETE FROM account_block WHERE blocker_id=$1 AND blocked_id=$2', [account, target]);
    }
    const { rows } = await tx.query<{ previous: string }>(`
      UPDATE community_member m SET access_version=gen_random_uuid()
      FROM community_member old WHERE old.community_id=m.community_id AND old.account_id=m.account_id
        AND m.account_id=$1 AND m.state='active'
      RETURNING old.access_version AS previous`, [account]);
    for (const row of rows) await invalidate(tx, row.previous);
    return true;
  });
}

export async function listBlocks(db: Queryable, account: string) {
  const { rows } = await db.query<{ account_id: string; name: string }>(`
    SELECT b.blocked_id AS account_id, a.name FROM account_block b JOIN account a ON a.id=b.blocked_id
    WHERE b.blocker_id=$1 ORDER BY lower(a.name), b.blocked_id`, [account]);
  return rows;
}
