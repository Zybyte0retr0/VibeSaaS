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
  await db.query('INSERT INTO session (token_hash, account_id) VALUES ($1, $2)', [
    hashToken(token), accountId
  ]);
  return token;
}

export type Viewer = {
  id: string;
  name: string;
  workspace_id: string;
  workspace_name: string;
};

export async function getViewer(db: Database, token: string) {
  if (!token) return undefined;
  const { rows } = await db.query<Viewer>(`
    SELECT account.id, account.name, workspace.id AS workspace_id,
      workspace.name AS workspace_name
    FROM session
    JOIN account ON account.id = session.account_id
    JOIN workspace ON workspace.owner_id = account.id
    WHERE session.token_hash = $1 AND session.expires_at > now()
  `, [hashToken(token)]);
  return rows[0];
}
