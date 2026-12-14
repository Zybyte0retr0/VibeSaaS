import type { Theme } from './themes.ts';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Database } from './database.ts';

const deriveKey = promisify(scrypt);

export function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  const key = await deriveKey(password, salt, 64) as Buffer;
  return `${salt}:${key.toString('hex')}`;
}

export async function verifyPassword(password: string, encoded: string) {
  const [salt, hash] = encoded.split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = await deriveKey(password, salt, expected.length) as Buffer;
  return timingSafeEqual(expected, actual);
}

export async function createSession(db: Database, accountId: string) {
  const token = randomBytes(32).toString('base64url');
  await db.query(`INSERT INTO session (token_hash, account_id, active_workspace)
    SELECT $1, id, COALESCE(preferred_workspace,
      (SELECT w.id FROM workspace w WHERE w.owner_id=account.id ORDER BY w.name,w.id LIMIT 1))
    FROM account WHERE id=$2`, [
    hashToken(token), accountId
  ]);
  return token;
}

export const roles = ['administrator', 'member', 'guest'] as const;
export type InviteRole = typeof roles[number];
export type Role = 'owner' | InviteRole;
export type Access = { workspace_id: string; workspace_name: string; role: Role; access_version: string };
export type Viewer = { id: string; name: string; access: Access[]; active: Access | undefined; scope: string; theme: Theme; mobile: boolean };

const permissions = {
  owner: ['read', 'write', 'channels', 'members', 'manage'],
  administrator: ['read', 'write', 'channels', 'members'],
  member: ['read', 'write'],
  guest: ['read']
} as const satisfies Record<Role, readonly string[]>;

export function permits(role: Role, action: 'read' | 'write' | 'channels' | 'members' | 'manage') {
  return (permissions[role] as readonly string[]).includes(action);
}

export async function getViewer(db: Database, token: string): Promise<Viewer | undefined> {
  if (!token) return undefined;
  const { rows } = await db.query<{ id: string; name: string; active_workspace: string | null; scope_version: string; theme: Theme; mobile: boolean } & Access>(`
    SELECT account.id, account.name, account.theme, workspace.id AS workspace_id,
      workspace.name AS workspace_name, access.role, access.access_version, session.active_workspace, session.scope_version, session.mobile
    FROM session
    JOIN account ON account.id = session.account_id
    JOIN workspace_access access ON access.account_id = account.id
    JOIN workspace ON workspace.id = access.workspace_id
    WHERE session.token_hash = $1 AND session.expires_at > now()
    ORDER BY (access.role = 'owner') DESC, workspace.name, workspace.id
  `, [hashToken(token)]);
  const first = rows[0];
  if (!first) return;
  const access = rows.map(({ workspace_id, workspace_name, role, access_version }) =>
    ({ workspace_id, workspace_name, role, access_version }));
  const active = first.active_workspace === null ? access[0] : access.find(item => item.workspace_id === first.active_workspace);
  return { id: first.id, name: first.name, access, active, scope: first.scope_version, theme: first.theme, mobile: first.mobile };
}
