import { randomInt } from 'node:crypto';
import type { Database, Queryable } from './database.ts';
import { hashToken } from './auth.ts';
import { lockSession, denyConflict } from './access-lock.ts';
import { recordConsent, saveDiscovery } from './privacy.ts';
import { hasHidden, stripHidden } from './text-safety.ts';

export type Profile = { username: string; name: string; public_code: string; discoverable: boolean; feed_people: boolean };
// Fold compatibility forms (including full-width letters), then restrict scripts
// before case conversion. Lookalike ASCII handles are reserved by migration 1007.
export function normalizeUsername(raw: string) {
  const name = raw.normalize('NFKC').trim();
  if (!/^[A-Za-z][A-Za-z0-9_-]{2,29}$/.test(name)) return;
  return name.toLowerCase();
}

// Nomes que passariam por oficiais. Comparados sem separadores, com 0/o e 1/i/l iguais e sem dígitos no fim. Vale só para quem cria a
// conta ou troca de nome; contas existentes continuam como estão.
const fold = (value: string) => value.replace(/[_-]/g, '').replace(/0/g, 'o').replace(/[1l]/g, 'i');
const reserved = new Set(['abuse', 'adm', 'admin', 'administracao', 'administrador', 'administrator', 'ajuda', 'dpo', 'encarregado', 'equipe',
  'everyone', 'help', 'mod', 'moderacao', 'moderador', 'moderation', 'moderator', 'null', 'official', 'oficial', 'postmaster', 'privacidade',
  'privacy', 'removida', 'root', 'security', 'seguranca', 'sistema', 'staff', 'support', 'suporte', 'sysadmin', 'system', 'team', 'todos',
  'undefined', 'webmaster'].map(fold));
export function reservedUsername(handle: string) {
  return fold(handle).includes(fold('talkbyte')) || reserved.has(fold(handle))
    || reserved.has(fold(handle.replace(/[_-]/g, '').replace(/[0-9]+$/, '')));
}

const blockedWords = new Set([
  'merda', 'porra', 'caralho', 'puta', 'puto', 'foda', 'fodase', 'cuzao', 'buceta',
  'cacete', 'pqp', 'fdp', 'filhodaputa', 'arrombado', 'arrombada',
  'fuck', 'fucker', 'fucking', 'motherfucker', 'shit', 'bullshit', 'bitch', 'asshole', 'dickhead'
]);
const maxWord = Math.max(...[...blockedWords].map(word => word.length));

export function validNickname(name: string, max = 60) {
  if (!name.trim() || name.length > max || hasHidden(name) || !/[\p{L}\p{N}\p{P}\p{S}]/u.test(name)) return false;
  // Os filtros abaixo olham o texto sem os invisíveis permitidos, para eles não separarem um telefone ou uma palavra.
  const text = stripHidden(name).replace(/\p{Default_Ignorable_Code_Point}/gu, '').normalize('NFKC');
  if (/[^\s@]\s*@\s*[^\s@]+\s*\.\s*[^\s@]|(?:\p{Nd}[\s().+-]*){8}|https?:\/\//iu.test(text)) return false;
  const folded = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const substitutions: Record<string, string> = {
    '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i'
  };
  // Check whole words and adjacent fragments, never substrings of a legitimate word.
  for (const variant of [folded, folded.replace(/[013457@$!]/g, c => substitutions[c])]) {
    const words = variant.split(/[^a-z0-9]+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      let candidate = '';
      for (let j = i; j < words.length && candidate.length < maxWord; j++) {
        candidate += words[j];
        if (blockedWords.has(candidate)) return false;
      }
    }
  }
  return true;
}

export class PublicCodeExhausted extends Error {}

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
function publicCode() {
  return Array.from({ length: 11 }, () => alphabet[randomInt(alphabet.length)]).join('');
}

export async function insertAccount(tx: Queryable, email: string, name: string, password: string,
  username: string, visible: boolean, generate = publicCode, feedPeople = false) {
  const handle = username ? normalizeUsername(username) : 'dev-' + publicCode().toLowerCase();
  if (!handle || (username && reservedUsername(handle)) || !validNickname(name)) throw new TypeError('Identidade inválida.');
  for (let attempt = 0; attempt < 5; attempt++) {
    const { rows: [created] } = await tx.query<{ id: string }>(`
      INSERT INTO account(email,name,password,username,public_code,discoverable,feed_people)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (public_code) DO NOTHING RETURNING id
    `, [email, name, password, handle, generate(), visible || feedPeople, feedPeople]);
    if (created) {
      await recordConsent(tx, created.id, 'discoverable', visible || feedPeople, 'signup');
      await recordConsent(tx, created.id, 'feed_people', feedPeople, 'signup');
      return created.id;
    }
  }
  throw new PublicCodeExhausted('Não foi possível reservar o código público.');
}

// `feedPeople` ausente mantém a opção atual. Desmarcar `visible` desliga as duas; marcar só a segunda liga as duas.
export function editProfile(db: Database, account: string, token: string, username: string, name: string, visible: boolean, feedPeople?: boolean) {
  const hash = hashToken(token);
  const handle = normalizeUsername(username);
  return db.transaction(async tx => {
    if (!handle || !validNickname(name) || !await lockSession(tx, account, hash)) return false;
    const { rows: [before] } = await tx.query<{ discoverable: boolean; feed_people: boolean; username: string }>(
      'SELECT discoverable, feed_people, username FROM account WHERE id=$1 FOR UPDATE', [account]);
    if (handle !== before?.username && reservedUsername(handle)) return false;
    const result = await tx.query(`UPDATE account SET username=$2, name=$3
      WHERE id=$1 AND EXISTS (SELECT 1 FROM session WHERE account_id=$1 AND token_hash=$4 AND expires_at>clock_timestamp())`,
      [account, handle, name, hash]);
    if (result.affectedRows && before) {
      const turnedOff = before.discoverable && !visible;
      const people = turnedOff ? false : feedPeople ?? (before.feed_people && visible);
      await saveDiscovery(tx, account, before, people || visible, people, 'profile');
    }
    return !!result.affectedRows;
  }).catch(denyConflict(false));
}

export async function findProfile(db: Database, query: string, byCode: boolean) {
  const value = byCode ? (/^[A-Za-z0-9]{11}$/.test(query) ? query.toUpperCase() : undefined)
    : normalizeUsername(query);
  if (!value) return;
  const { rows } = await db.query<Pick<Profile, 'username' | 'name' | 'public_code'>>(byCode
    ? 'SELECT username,name,public_code FROM account WHERE discoverable AND processing_blocked_at IS NULL AND public_code=$1'
    : 'SELECT username,name,public_code FROM account WHERE discoverable AND processing_blocked_at IS NULL AND username=$1',
  [value]);
  // Legacy nicknames can contain a contact address. Never publish them via search.
  return rows[0] && validNickname(rows[0].name) ? rows[0] : undefined;
}
