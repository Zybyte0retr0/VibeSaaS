import { isIP } from 'node:net';
import type { Database, Queryable } from './database.ts';
import { stopLinkedJobs } from './device-link.ts';
import type { Principal } from './device-link.ts';

function setting(name: string, fallback: number, min: number, max: number) {
  const raw = process.env[name];
  const value = raw && /^\d{1,6}$/.test(raw) ? Number(raw) : fallback;
  return Math.min(max, Math.max(min, value));
}

// A phone link that sees no authenticated action for this long must be confirmed again on the computer.
export const linkIdleMinutes = () => setting('TALKBYTE_LINK_IDLE_MINUTES', 30, 5, 1440);
export const startsPerHour = () => setting('TALKBYTE_REMOTE_STARTS_PER_HOUR', 20, 1, 1000);
export const decisionsPerMinute = () => setting('TALKBYTE_REMOTE_DECISIONS_PER_MINUTE', 20, 1, 1000);
// The account limit is shared by all phones of the account.
const accountShare = (phone: number) => Math.max(phone, Math.ceil(phone * 1.5));

export class RemoteRateError extends Error {
  constructor(public wait: number) { super(`Limite de ações remotas atingido. Aguarde ${wait} s.`); }
}

// Cross-network control stays off until the owner decides (D2). Only the socket address counts,
// never forwarded headers, which a client can forge.
export const crossNetworkEnabled = () => process.env.TALKBYTE_REMOTE_CROSS_NETWORK === '1';

export function localAddress(address: string | undefined) {
  if (!address) return false;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  const ip = mapped ? mapped[1] : address.split('%')[0];
  const kind = isIP(ip);
  if (kind === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
  }
  if (kind === 6) {
    const lower = ip.toLowerCase();
    return lower === '::1' || /^f[cd][0-9a-f]{2}:/.test(lower) || /^fe[89ab][0-9a-f]:/.test(lower);
  }
  return false;
}

// Any forwarding header means a proxy or tunnel sits in front. Only its presence counts, never its value.
const forwarding = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip', 'via'];
export const forwarded = (headers: Record<string, unknown> = {}) => forwarding.some(name => headers[name] !== undefined);
export const remoteOriginAllowed = (address: string | undefined, headers: Record<string, unknown> = {}) =>
  crossNetworkEnabled() || (localAddress(address) && !forwarded(headers));

// Revokes phone links idle past the limit and stops their attempts and pending approvals,
// through the same path as a manual revocation. Authorizing queries also test the idle time themselves.
export async function expireIdleLinks(tx: Queryable, family?: string) {
  const { rows } = await tx.query<{ id: string }>(`
    UPDATE device_link SET revoked_at=clock_timestamp()
    WHERE revoked_at IS NULL AND approved_at IS NOT NULL
      AND COALESCE(last_used_at,approved_at) <= clock_timestamp() - make_interval(mins => $1::int)
      AND ($2::uuid IS NULL OR mobile_session_family=$2)
    RETURNING id`, [linkIdleMinutes(), family ?? null]);
  const stopped: string[] = [];
  for (const row of rows) stopped.push(...await stopLinkedJobs(tx, row.id));
  return stopped;
}

export async function sweepIdleLinks(db: Database, family?: string) {
  return db.transaction(tx => expireIdleLinks(tx, family));
}

async function sessionFamily(tx: Queryable, hash: string) {
  const { rows: [row] } = await tx.query<{ family_id: string }>(
    'SELECT family_id FROM session WHERE token_hash=$1 AND mobile', [hash]);
  return row?.family_id;
}

// Call after the session lock and before other locks. Counts live in the database, so several
// server instances share the limit. Starts, decisions and cancellations by a phone are counted.
export async function chargeRemote(tx: Queryable, kind: 'start' | 'decision', p: Principal) {
  const family = await sessionFamily(tx, p.hash);
  if (!family) return;
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.remote.rate'), hashtext($1))", [p.owner]);
  const phoneLimit = kind === 'start' ? startsPerHour() : decisionsPerMinute();
  const accountLimit = accountShare(phoneLimit);
  const seconds = kind === 'start' ? 3600 : 60;
  const { rows: [rate] } = await tx.query<{ phone: number; account: number; first_phone: Date | null; first_account: Date | null; now: Date }>(
    kind === 'start' ? `
    WITH events AS (
      SELECT j.created_at AS at, l.mobile_session_family AS family FROM agent_job j JOIN device_link l ON l.id=j.device_link_id
      WHERE l.owner_id=$1 AND j.created_at > clock_timestamp() - make_interval(secs => $3::int))
    SELECT count(*) FILTER (WHERE family=$2)::int AS phone, count(*)::int AS account,
      min(at) FILTER (WHERE family=$2) AS first_phone, min(at) AS first_account, clock_timestamp() AS now FROM events`
    : `
    WITH events AS (
      SELECT r.decided_at AS at, l.mobile_session_family AS family FROM approval_request r JOIN device_link l ON l.id=r.decided_by_link
      WHERE l.owner_id=$1 AND r.decided_at > clock_timestamp() - make_interval(secs => $3::int)
      UNION ALL
      SELECT e.created_at, l.mobile_session_family FROM agent_job_event e JOIN agent_job j ON j.id=e.session_id
      JOIN device_link l ON l.id=j.device_link_id
      WHERE l.owner_id=$1 AND e.reason IN ('cancel_requested','cancelled_before_start')
        AND e.created_at > clock_timestamp() - make_interval(secs => $3::int))
    SELECT count(*) FILTER (WHERE family=$2)::int AS phone, count(*)::int AS account,
      min(at) FILTER (WHERE family=$2) AS first_phone, min(at) AS first_account, clock_timestamp() AS now FROM events`,
    [p.owner, family, seconds]);
  const waits: number[] = [];
  const need = (count: number, limit: number, first: Date | null) => {
    if (Number(count) >= limit && first) waits.push(Math.ceil((first.getTime() + seconds * 1000 - rate.now.getTime()) / 1000));
  };
  need(rate.phone, phoneLimit, rate.first_phone);
  need(rate.account, accountLimit, rate.first_account);
  if (waits.length) throw new RemoteRateError(Math.max(1, ...waits));
}

export type ApprovalHistory = { id: string; created_at: Date; decided_at: Date | null; summary: string; folder: string | null;
  adapter: string; computer: string; instance: string; attempt: string; decision: string | null; expired: boolean;
  phone: string | null; by_desktop: boolean };

// Metadata only: no paths, commands or provider text are stored in approval_request.
export async function approvalHistory(db: Database, p: Principal, page: number) {
  const { rows } = await db.query<ApprovalHistory>(`
    SELECT r.id, r.created_at, r.decided_at, r.summary, f.label AS folder, j.adapter, d.name AS computer,
      COALESCE(c.instance_label,'') AS instance, j.id AS attempt, r.decision,
      (r.decision IS NULL AND r.expires_at <= clock_timestamp()) AS expired,
      l.label AS phone, (r.decided_by_account IS NOT NULL) AS by_desktop
    FROM approval_request r JOIN agent_job j ON j.id=r.attempt_id JOIN device d ON d.id=j.device_id
    LEFT JOIN agent_connection c ON c.id=j.connection_id LEFT JOIN agent_folder f ON f.id=j.folder_id
    LEFT JOIN device_link l ON l.id=r.decided_by_link
    WHERE j.owner_id=$2 AND j.workspace_id=$3 AND EXISTS (
      SELECT FROM session s JOIN workspace w ON w.id=s.active_workspace
      WHERE s.token_hash=$1 AND s.account_id=$2 AND NOT s.mobile AND s.expires_at>clock_timestamp()
        AND w.id=$3 AND w.owner_id=$2)
    ORDER BY r.created_at DESC, r.id DESC LIMIT 26 OFFSET $4`, [p.hash, p.owner, p.workspace, page * 25]);
  return { items: rows.slice(0, 25), more: rows.length > 25 };
}
