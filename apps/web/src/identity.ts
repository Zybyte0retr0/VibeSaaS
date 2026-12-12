import { randomInt } from 'node:crypto';
import type { Database, Queryable } from './database.ts';
import { hashToken } from './auth.ts';
import { lockSession, denyConflict } from './access-lock.ts';

export type Profile = { username: string; name: string; public_code: string; discoverable: boolean };
export const validUsername = (name: string) => /^[a-z][a-z0-9_-]{2,29}$/.test(name);
export function validNickname(name: string) {
  if (!name.trim() || name.length > 60 || /[\p{Cc}\p{Cf}]/u.test(name)) return false;
  const normalized = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replaceAll('0','o').replaceAll('4','a').replaceAll('@','a').replaceAll('3','e').replaceAll('1','i');
  const words = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  const blocked = /^(merda|porra|caralho|puta|puto|foda|fodase|cuzao|fuck|shit)$/;
  return !words.some(w => blocked.test(w)) && !blocked.test(words.join(''));
}

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
function publicCode() {
  return Array.from({ length: 11 }, () => alphabet[randomInt(alphabet.length)]).join('');
}

export async function insertAccount(tx: Queryable, email: string, name: string, password: string,
  username: string, visible: boolean, generate = publicCode) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { rows: [created] } = await tx.query<{ id: string }>(`
      INSERT INTO account(email,name,password,username,public_code,discoverable)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (public_code) DO NOTHING RETURNING id
    `, [email, name, password, username || 'dev-' + publicCode().toLowerCase(), generate(), visible]);
    if (created) return created.id;
  }
  throw new Error('Não foi possível reservar o código público.');
}

export function editProfile(db: Database, account: string, token: string, username: string, name: string, visible: boolean) {
  const hash = hashToken(token);
  return db.transaction(async tx => {
    if (!validUsername(username) || !validNickname(name) || !await lockSession(tx, account, hash)) return false;
    await tx.query('SELECT id FROM account WHERE id=$1 FOR UPDATE', [account]);
    const result = await tx.query(`UPDATE account SET username=$2, name=$3, discoverable=$4
      WHERE id=$1 AND EXISTS (SELECT 1 FROM session WHERE account_id=$1 AND token_hash=$5 AND expires_at>clock_timestamp())`,
      [account, username, name, visible, hash]);
    return !!result.affectedRows;
  }).catch(denyConflict(false));
}

export async function findProfile(db: Database, query: string, byCode: boolean) {
  if (byCode ? !/^[A-Za-z0-9]{11}$/.test(query) : !validUsername(query.toLowerCase())) return;
  const { rows } = await db.query<Pick<Profile, 'username' | 'name' | 'public_code'>>(byCode
    ? 'SELECT username,name,public_code FROM account WHERE discoverable AND public_code=$1'
    : 'SELECT username,name,public_code FROM account WHERE discoverable AND username=$1',
  [byCode ? query.toUpperCase() : query.toLowerCase()]);
  return rows[0];
}
