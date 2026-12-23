import { cursorPage, encodeCursor, type PageCursor } from './page-cursor.ts';
import { SaxesParser } from 'saxes';
import type { Database } from './database.ts';
import { lockRate, maxFeedImportsPerHour, maxFeedSources, ResourceLimit } from './limits.ts';

type FeedEntry = { url: string; title: string };

export class InvalidFeed extends Error {}

function safeLink(value: string) {
  if (!value || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
}

export function parseRss(xml: string) {
  const parser = new SaxesParser();
  const entries = new Map<string, FeedEntry>();
  const stack: string[] = [];
  let channel = false;
  let item: { title: string; link: string } | undefined;
  let field: 'title' | 'link' | undefined;

  parser.on('doctype', () => { throw new InvalidFeed('O feed contém declaração DOCTYPE.'); });
  parser.on('error', () => { throw new InvalidFeed('XML inválido.'); });
  parser.on('opentag', ({ name }) => {
    stack.push(name);
    if (stack.length > 32) throw new InvalidFeed('O feed excede o limite de níveis XML.');
    if (stack.length === 1 && name !== 'rss') throw new InvalidFeed('Envie um documento RSS.');
    if (stack.join('/') === 'rss/channel') channel = true;
    if (stack.join('/') === 'rss/channel/item') item = { title: '', link: '' };
    if (item && stack.length === 4 && (name === 'title' || name === 'link')) field = name;
  });
  const text = (value: string) => {
    if (item && field) item[field] += value;
  };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => {
    if (stack.length === 4) field = undefined;
    if (stack.length === 3 && item) {
      const url = safeLink(item.link.trim());
      const title = item.title.trim().slice(0, 240);
      if (url && title && entries.size < 100) entries.set(url, { url, title });
      item = undefined;
    }
    stack.pop();
  });
  parser.write(xml).close();
  if (!channel || !entries.size) throw new InvalidFeed('O RSS não contém publicações com título e link válidos.');
  return [...entries.values()];
}

export type FeedSource = { id: string; name: string; category: string };
export type FeedImport = { source_name: string | null; added: number; imported_at: Date };
export type FeedFilter = { query: string; category: string; favorite: boolean; cursor?: PageCursor };

// Chave do cursor: instante da importação com microssegundos (um lote inteiro tem o mesmo) e a URL como desempate.
export const validFeedCursor = (at: string, url: string) => /^[12]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(at) && url.length <= 4096 &&
  !Number.isNaN(Date.parse(at)) && new Date(at).toISOString().slice(0, 19) === at.slice(0, 19);

export async function createFeedSource(db: Database, account: string, name: string, category: string) {
  return db.transaction(async tx => {
    await lockRate(tx, 'feed.source', account);
    const { rows: [owned] } = await tx.query<{ total: number }>('SELECT count(*)::int AS total FROM feed_source WHERE account_id=$1', [account]);
    if (Number(owned.total) >= maxFeedSources) throw new ResourceLimit(`Limite de ${maxFeedSources} fontes por conta. Remova alguma antes de criar outra.`);
    const result = await tx.query(`
      INSERT INTO feed_source (account_id, name, category) VALUES ($1, $2, $3)
      ON CONFLICT (account_id, name) DO NOTHING
    `, [account, name, category]);
    return Boolean(result.affectedRows);
  });
}

export async function removeFeedSource(db: Database, account: string, source: string) {
  const result = await db.query('DELETE FROM feed_source WHERE account_id = $1 AND id = $2', [account, source]);
  return Boolean(result.affectedRows);
}

export async function importFeed(db: Database, account: string, entries: FeedEntry[], source: string | null = null) {
  return db.transaction(async tx => {
    await lockRate(tx, 'feed.import', account);
    const { rows: [recent] } = await tx.query<{ total: number }>(`SELECT count(*)::int AS total FROM feed_import
      WHERE account_id=$1 AND imported_at > clock_timestamp() - interval '1 hour'`, [account]);
    if (Number(recent.total) >= maxFeedImportsPerHour) {
      throw new ResourceLimit(`Limite de ${maxFeedImportsPerHour} importações por hora. Aguarde para importar de novo.`, 429, 3600);
    }
    let name: string | null = null;
    if (source) {
      const { rows: [selected] } = await tx.query<{ name: string }>(
        'SELECT name FROM feed_source WHERE account_id = $1 AND id = $2 FOR SHARE', [account, source]
      );
      if (!selected) return null;
      name = selected.name;
    }
    const result = await tx.query(`
      INSERT INTO feed_entry (account_id, url, title, source_id)
      SELECT $1, imported.url, imported.title, $3
      FROM jsonb_to_recordset($2::jsonb) AS imported(url text, title text)
      ON CONFLICT (account_id, url) DO NOTHING
    `, [account, JSON.stringify(entries), source]);
    const added = result.affectedRows ?? 0;
    await tx.query('INSERT INTO feed_import (account_id, source_id, source_name, added) VALUES ($1, $2, $3, $4)',
      [account, source, name, added]);
    return added;
  });
}

export async function setFeedFavorite(db: Database, account: string, url: string, favorite: boolean) {
  const result = await db.query('UPDATE feed_entry SET favorite = $3 WHERE account_id = $1 AND url = $2',
    [account, url, favorite]);
  return Boolean(result.affectedRows);
}

export async function listFeed(db: Database, account: string, filter: FeedFilter) {
  const { cursor } = filter;
  // Recentes primeiro (imported_at DESC, url): o índice feed_entry_recent serve os dois sentidos.
  const after = !cursor ? '' : cursor.back
    ? 'AND feed_entry.imported_at >= $5::timestamptz AND (feed_entry.imported_at > $5::timestamptz OR url < $6)'
    : 'AND feed_entry.imported_at <= $5::timestamptz AND (feed_entry.imported_at < $5::timestamptz OR url > $6)';
  const { rows } = await db.query<FeedEntry & { favorite: boolean; imported_at: Date; source_name: string | null; sort: string }>(`
    SELECT feed_entry.url, feed_entry.title, feed_entry.favorite, feed_entry.imported_at, feed_source.name AS source_name,
      to_char(feed_entry.imported_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sort
    FROM feed_entry LEFT JOIN feed_source ON feed_source.id = feed_entry.source_id
      AND feed_source.account_id = feed_entry.account_id
    WHERE feed_entry.account_id = $1 AND (NOT $2::boolean OR favorite)
      AND (strpos(lower(title), lower($3)) > 0 OR strpos(lower(url), lower($3)) > 0 OR $3 = '')
      AND ($4 = '' OR feed_source.category = $4) ${after}
    ORDER BY imported_at ${cursor?.back ? 'ASC' : 'DESC'}, url ${cursor?.back ? 'DESC' : 'ASC'} LIMIT 21
  `, [account, filter.favorite, filter.query, filter.category, ...(cursor ? [cursor.key, cursor.id] : [])]);
  const { rows: sources } = await db.query<FeedSource>(
    'SELECT id, name, category FROM feed_source WHERE account_id = $1 ORDER BY category, name', [account]
  );
  const { rows: history } = await db.query<FeedImport>(`
    SELECT source_name, added, imported_at FROM feed_import WHERE account_id = $1
    ORDER BY imported_at DESC, id LIMIT 20
  `, [account]);
  const { items: entries, previous, next } = cursorPage(rows, 20, cursor, row => encodeCursor(row.sort, row.url));
  return { entries, previous, next, sources, history };
}

export function parseAtom(xml: string) {
  const namespace = 'http://www.w3.org/2005/Atom';
  const parser = new SaxesParser({ xmlns: true });
  const entries = new Map<string, FeedEntry>();
  let depth = 0;
  let titleDepth = 0;
  let item: { title: string; url?: string } | undefined;

  parser.on('doctype', () => { throw new InvalidFeed('O feed contém declaração DOCTYPE.'); });
  parser.on('error', () => { throw new InvalidFeed('XML inválido.'); });
  parser.on('opentag', tag => {
    depth++;
    if (depth > 32) throw new InvalidFeed('O feed excede o limite de níveis XML.');
    if (depth === 1 && (tag.uri !== namespace || tag.local !== 'feed')) {
      throw new InvalidFeed('Envie um documento Atom.');
    }
    if (tag.uri !== namespace) return;
    if (depth === 2 && tag.local === 'entry') item = { title: '' };
    if (!item || depth !== 3) return;
    if (tag.local === 'title') titleDepth = depth;
    if (tag.local === 'link' && !item.url && (tag.attributes.rel?.value ?? 'alternate') === 'alternate') {
      item.url = safeLink(tag.attributes.href?.value ?? '');
    }
  });
  const text = (value: string) => {
    if (item && titleDepth) item.title += value;
  };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => {
    if (depth === titleDepth) titleDepth = 0;
    if (depth === 2 && item) {
      const title = item.title.trim().slice(0, 240);
      if (item.url && title && entries.size < 100) entries.set(item.url, { title, url: item.url });
      item = undefined;
    }
    depth--;
  });
  parser.write(xml).close();
  if (!entries.size) throw new InvalidFeed('O Atom não contém publicações com título e link válidos.');
  return [...entries.values()];
}

export async function exportFeedFavorites(db: Database, account: string, after: string) {
  const { rows } = await db.query<FeedEntry>(
    'SELECT url, title FROM feed_entry WHERE account_id = $1 AND favorite AND url > $2 ORDER BY url LIMIT 100',
    [account, after]
  );
  return { entries: rows, next: rows.length === 100 ? rows[99].url : null };
}
