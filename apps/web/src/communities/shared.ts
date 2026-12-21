import { hashToken } from '../auth.ts';
import { accessLockError, denyConflict, lockSession } from '../access-lock.ts';
import type { Database, Queryable } from '../database.ts';
import { invalidate } from '../workspace-events.ts';
import { lockRate, maxModerationPerHour } from '../limits.ts';
import type { Reaction } from '../reaction-codes.ts';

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
  id: string; author: string; author_id: string; body: string | null; created_at: Date; removed: boolean; reactions?: Reaction[];
};

export type CommunityReply = {
  id: string; author: string; author_id: string; body: string | null; created_at: Date; edited: boolean; removed: boolean; reactions?: Reaction[];
};

export class CommunityError extends Error {
  status: number;
  retryAfter?: number;
  constructor(status: number, message: string, retryAfter?: number) { super(message); this.status = status; this.retryAfter = retryAfter; }
}

const conflict = Symbol('conflict');
export async function run<T>(db: Database, operation: (tx: Queryable) => Promise<T>): Promise<T> {
  const result = await db.transaction(operation).catch(denyConflict<typeof conflict>(conflict));
  if (result === conflict) throw new CommunityError(409, 'O acesso mudou durante a operação. Tente novamente.');
  return result;
}

export const unavailable = () => new CommunityError(404, 'Comunidade indisponível.');

export async function session(tx: Queryable, account: string, token: string) {
  if (!await lockSession(tx, account, hashToken(token))) throw new CommunityError(403, 'Sessão inválida.');
}

export async function audit(tx: Queryable, community: string, actor: string | null, target: string | null, action: string, detail = '') {
  await tx.query('INSERT INTO community_action (community_id, actor_id, target_id, action, detail) VALUES ($1,$2,$3,$4,$5)',
    [community, actor, target, action, detail]);
}

// Teto por ator e hora das ações de moderação registradas. Chamar logo depois de session(), antes de qualquer
// trava de comunidade ou associação: sessão → taxa (advisory) → comunidade → associações → sala.
export async function auditBudget(tx: Queryable, actor: string) {
  await lockRate(tx, 'community.audit', actor);
  const { rows: [recent] } = await tx.query<{ total: number }>(`
    SELECT count(*)::int AS total FROM community_action
    WHERE actor_id=$1 AND created_at > clock_timestamp() - interval '1 hour'
      AND action NOT IN ('join','request','cancel','leave','create')`, [actor]);
  if (Number(recent.total) >= maxModerationPerHour) {
    throw new CommunityError(429, `Limite de ${maxModerationPerHour} ações de moderação por hora. Aguarde.`, 3600);
  }
}

// Teto de envios por conta e minuto, somando mensagens da sala e respostas de thread (uma só cota). Chamar logo depois de session().
export async function postBudget(tx: Queryable, account: string, limit: number) {
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.community.rate'), hashtext($1))", [account]);
  const { rows: [rate] } = await tx.query<{ total: number; wait: number }>(`
    SELECT count(*)::int AS total,
      ceil(extract(epoch FROM min(created_at) + interval '60 seconds' - clock_timestamp()))::int AS wait
    FROM (
      SELECT created_at FROM (
        SELECT created_at FROM community_message WHERE author_id=$1 AND created_at > clock_timestamp() - interval '60 seconds'
        UNION ALL
        SELECT created_at FROM community_reply WHERE author_id=$1 AND created_at > clock_timestamp() - interval '60 seconds'
      ) both_kinds ORDER BY created_at DESC LIMIT $2) recent`, [account, limit]);
  if (Number(rate.total) >= limit) {
    const wait = Math.max(1, Number(rate.wait));
    throw new CommunityError(429, `Limite de mensagens atingido. Aguarde ${wait} s.`, wait);
  }
}

export async function lockMembers(tx: Queryable, community: string, accounts: string[]) {
  const { rows } = await tx.query<{ account_id: string; state: MemberState; role: 'member' | 'moderator';
    muted_until: Date | null; access_version: string; owner: boolean }>(`
    SELECT m.account_id, m.state, m.role, m.muted_until, m.access_version, c.owner_id=m.account_id AS owner
    FROM community_member m JOIN community c ON c.id=m.community_id
    WHERE m.community_id=$1 AND m.account_id = ANY($2::uuid[])
    ORDER BY m.account_id FOR UPDATE OF m
  `, [community, [...new Set(accounts)].sort()]).catch(accessLockError);
  return new Map(rows.map(row => [row.account_id, row]));
}

export function roleOf(row?: { state: MemberState; role: string; owner: boolean }): CommunityRole | undefined {
  if (!row || row.state !== 'active') return;
  return row.owner ? 'owner' : row.role as CommunityRole;
}

// Moderators act on members only; the owner on everyone but themself.
export function outranks(actor: CommunityRole | undefined, target: CommunityRole | 'none') {
  if (actor === 'owner') return target !== 'owner';
  if (actor === 'moderator') return target === 'member' || target === 'none';
  return false;
}

export async function retire(tx: Queryable, community: string, account: string, previous: string) {
  await tx.query('UPDATE community_member SET access_version=gen_random_uuid() WHERE community_id=$1 AND account_id=$2', [community, account]);
  await invalidate(tx, previous);
}
