import { hashToken } from './auth.ts';
import { denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { countLinks } from './communities.ts';
import { validNickname } from './identity.ts';
import { stripHidden } from './text-safety.ts';
import { PostError, pageSize, postCursorPattern, postLanguages, postSelect, type PostItem } from './posts.ts';

// Perfil público de dev (migração 1027). Só lê e grava dev_profile, account, account_follow, account_block,
// account_feed_suspension e post (via as mesmas regras de visibilidade do Feed). Nada de workspace ou comunidade.
// Ordem de travas na escrita: sessão → linha do perfil (UPSERT). O limite por minuto fica na rota.

export type DevProfileInput = { headline: string; bio: string; languages: string[] };
export type DevProfile = {
  account_id: string; username: string; name: string; headline: string; bio: string; languages: string[];
  followers: number; following: number; is_self: boolean; is_following: boolean; discoverable: boolean;
};

const conflict = Symbol('conflict');

function clean(raw: unknown, max: number, multiline: boolean) {
  if (typeof raw !== 'string') return undefined;
  const value = stripHidden(raw.replace(/\r\n?/g, '\n'), character => multiline && character === '\n' ? '\n' : ' ').trim();
  return value.length <= max ? value : undefined;
}

// Mesmo filtro do apelido, aplicado a janelas curtas de palavras (o filtro limita 60 caracteres por texto).
function polite(value: string) {
  const words = value.split(/\s+/).filter(Boolean);
  for (let start = 0; start < words.length; start++) {
    let chunk = '';
    for (let end = start; end < words.length && chunk.length + words[end].length < 50; end++) chunk += (chunk ? ' ' : '') + words[end];
    if (chunk && !validNickname(chunk)) return false;
  }
  return true;
}

function plain(value: string) {
  if (/@\s*[^\s@]+\.\s*[a-z]{2,}|(?:\p{Nd}[\s().+-]*){8}|https?:|www\./iu.test(value.normalize('NFKC'))) return false;
  if (/(?:^|\s)[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*/iu.test(value) || countLinks(value) > 0) return false;
  return polite(value);
}

export async function saveDevProfile(db: Database, account: string, token: string, input: DevProfileInput) {
  const headline = clean(input?.headline, 60, false);
  const bio = clean(input?.bio, 280, true);
  const raw = input?.languages;
  const languages = Array.isArray(raw) && raw.every(item => typeof item === 'string')
    ? [...new Set(raw as string[])] : undefined;
  if (headline === undefined || bio === undefined || !languages || languages.length > 5 ||
      languages.some(item => !(postLanguages as readonly string[]).includes(item)) || languages.includes('text')) {
    throw new PostError(400, 'Use até 60 caracteres no título, 280 na bio e até 5 linguagens da lista.');
  }
  if (!plain(headline) || !plain(bio)) {
    throw new PostError(400, 'Sem links, e-mails, telefones ou palavrões no título e na bio.');
  }
  const result = await db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) throw new PostError(403, 'Sessão inválida.');
    await tx.query(`
      INSERT INTO dev_profile (account_id, headline, bio, languages) VALUES ($1,$2,$3,$4)
      ON CONFLICT (account_id) DO UPDATE SET headline=EXCLUDED.headline, bio=EXCLUDED.bio,
        languages=EXCLUDED.languages, updated_at=now()`, [account, headline, bio, languages]);
    return true;
  }).catch(denyConflict<typeof conflict>(conflict));
  if (result === conflict) throw new PostError(409, 'O acesso mudou durante a operação. Tente novamente.');
}

// Indisponível (null) para: usuário inexistente, perfil que não aceitou ser encontrado, bloqueio em qualquer
// sentido e conta suspensa do Feed (para os outros). A própria pessoa sempre vê o seu.
export async function getDevProfile(db: Queryable, viewer: string, username: string): Promise<DevProfile | null> {
  if (!/^[a-z][a-z0-9_-]{2,29}$/.test(username)) return null;
  const { rows: [row] } = await db.query<DevProfile>(`
    SELECT a.id AS account_id, a.username, a.name, a.discoverable,
      coalesce(d.headline, '') AS headline, coalesce(d.bio, '') AS bio, coalesce(d.languages, '{}') AS languages,
      (SELECT count(*)::int FROM account_follow f WHERE f.followed_id=a.id) AS followers,
      (SELECT count(*)::int FROM account_follow f WHERE f.follower_id=a.id) AS following,
      a.id=$1 AS is_self,
      EXISTS (SELECT 1 FROM account_follow f WHERE f.follower_id=$1 AND f.followed_id=a.id) AS is_following
    FROM account a LEFT JOIN dev_profile d ON d.account_id=a.id
    WHERE a.username=$2 AND (a.id=$1 OR (a.discoverable AND a.processing_blocked_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM account_block b WHERE (b.blocker_id=$1 AND b.blocked_id=a.id) OR (b.blocker_id=a.id AND b.blocked_id=$1))
      AND NOT EXISTS (SELECT 1 FROM account_feed_suspension s WHERE s.account_id=a.id AND s.until > clock_timestamp()) AND NOT EXISTS (SELECT 1 FROM account bl WHERE bl.id=a.id AND bl.processing_blocked_at IS NOT NULL)))`,
  [viewer, username]);
  return row ?? null;
}

// Mesma regra de visibilidade do Feed (removidos, suspensos, bloqueados), restrita a um autor.
export async function listAuthorPosts(db: Queryable, viewer: string, author: string, cursor = '') {
  const match = cursor.match(postCursorPattern);
  if (cursor && !match) return { items: [] as PostItem[], next: null };
  const params: unknown[] = [viewer, author];
  let paging = '';
  if (match) {
    params.push(match[1], match[2]);
    paging = ` AND (p.created_at, p.id) < ($3::timestamp AT TIME ZONE 'UTC', $4::bigint)`;
  }
  const { rows } = await db.query<PostItem>(`
    SELECT ${postSelect} FROM (
      SELECT p.* FROM post p WHERE p.author_id=$2 AND p.removed_at IS NULL${paging}
        AND ($2=$1 OR (NOT EXISTS (SELECT 1 FROM account_feed_suspension s WHERE s.account_id=p.author_id AND s.until > clock_timestamp()) AND NOT EXISTS (SELECT 1 FROM account bl WHERE bl.id=p.author_id AND bl.processing_blocked_at IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id=$1 AND b.blocked_id=p.author_id)))
      ORDER BY p.created_at DESC, p.id DESC LIMIT ${pageSize + 1}) p
    JOIN account a ON a.id=p.author_id ORDER BY p.created_at DESC, p.id DESC`, params);
  const items = rows.slice(0, pageSize);
  return { items, next: rows.length > pageSize ? items[items.length - 1].cursor : null };
}
