import { readCursor } from '../apps/web/src/page-cursor.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Database } from '../apps/web/src/database.ts';
import { openTarget } from './perf-target.ts';
import { listCommunities, type CatalogFilter } from '../apps/web/src/communities/queries.ts';
import { listPosts, type Tab } from '../apps/web/src/posts.ts';

// As consultas do Feed e do catálogo foram reescritas na Etapa 12 (docs/SECURITY_AUDIT.md). Aqui cada rota é comparada, página
// a página, com a consulta original (copiada abaixo como referência) em dados sintéticos com empates de horário, apagados,
// bloqueios, suspensão, seguidos e salvos. A ordem e o conteúdo precisam ser idênticos.
const visible = `p.removed_at IS NULL
  AND (p.author_id=$1 OR NOT EXISTS (SELECT 1 FROM account_feed_suspension s WHERE s.account_id=p.author_id AND s.until > clock_timestamp()))
  AND NOT EXISTS (SELECT 1 FROM account_block b WHERE (b.blocker_id=$1 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$1))`;

async function referencePage(db: Database, viewer: string, tab: Tab, topic: string, cursor: string) {
  const params: unknown[] = [viewer];
  const where = [visible];
  if (tab === 'seguindo') where.push('EXISTS (SELECT 1 FROM account_follow f WHERE f.follower_id=$1 AND f.followed_id=p.author_id)');
  if (tab === 'topicos' && topic) { params.push(topic); where.push(`p.topic=$${params.length}`); }
  const match = cursor.match(/^(.+)_(\d+)$/);
  if (match) {
    params.push(match[1], match[2]);
    where.push(`(p.created_at, p.id) < ($${params.length - 1}::timestamp AT TIME ZONE 'UTC', $${params.length}::bigint)`);
  }
  const from = tab === 'salvos' ? 'post p JOIN post_save sv ON sv.post_id=p.id AND sv.account_id=$1' : 'post p';
  const sql = `SELECT p.id::text, to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '_' || p.id::text AS cursor,
    (SELECT count(*)::int FROM post_like l WHERE l.post_id=p.id AND NOT EXISTS (SELECT 1 FROM account_block b
      WHERE (b.blocker_id=$1 AND b.blocked_id=l.account_id) OR (b.blocker_id=l.account_id AND b.blocked_id=$1))) AS likes
    FROM ${from} JOIN account a ON a.id=p.author_id WHERE ${where.join(' AND ')} ORDER BY p.created_at DESC, p.id DESC LIMIT 21`;
  const { rows } = await db.query<{ id: string; cursor: string; likes: number }>(sql, params);
  return rows;
}

test('Feed reescrito devolve as mesmas páginas da consulta original, em todas as abas', { timeout: 120000 }, async t => {
  const db = await openTarget(false);
  t.after(() => db.close());
  await db.query(`INSERT INTO account (email, name, password) SELECT 'eq' || n || '@perf.test', 'Pessoa ' || n, 'x' FROM generate_series(1, 12) n`);
  const ids = (await db.query<{ id: string }>('SELECT id FROM account ORDER BY length(email), email')).rows.map(row => row.id);
  const [viewer, ...others] = ids;
  // 300 posts de 11 autores; horários repetidos de propósito (grupos de 7) para exercitar o desempate por id.
  await db.query(`INSERT INTO post (author_id, topic, body, created_at)
    SELECT a.id, (ARRAY['ia','si','agi'])[1 + g % 3], 'post ' || g, timestamptz '2026-01-01' + ((g / 7) || ' minutes')::interval
    FROM generate_series(1, 300) g JOIN (SELECT id, row_number() OVER (ORDER BY id) n FROM account WHERE id <> $1) a ON a.n = 1 + g % 11 ORDER BY g`, [viewer]);
  await db.query('UPDATE post SET body = NULL, removed_at = now() WHERE id % 13 = 0');
  await db.query('INSERT INTO account_follow (follower_id, followed_id) SELECT $1::uuid, unnest($2::uuid[])', [viewer, others.slice(0, 6)]);
  await db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1, $2)', [viewer, others[1]]);
  await db.query("INSERT INTO account_feed_suspension (account_id, until) VALUES ($1, now() + interval '1 day')", [others[2]]);
  await db.query("INSERT INTO account_feed_suspension (account_id, until) VALUES ($1, now() - interval '1 day')", [others[3]]);
  await db.query('INSERT INTO post_save (post_id, account_id) SELECT id, $1::uuid FROM post WHERE id % 5 = 0', [viewer]);
  await db.query('INSERT INTO post_like (post_id, account_id) SELECT id, unnest($1::uuid[]) FROM post WHERE id % 3 = 0', [others.slice(0, 4)]);
  await db.exec('ANALYZE');

  for (const [tab, topic] of [['recentes', ''], ['seguindo', ''], ['topicos', 'ia'], ['topicos', ''], ['salvos', '']] as const) {
    for (const reader of [viewer, others[0]]) {
      let cursor = '';
      let seen = 0;
      for (let pageNumber = 0; pageNumber < 40; pageNumber++) {
        const expected = await referencePage(db, reader, tab, topic, cursor);
        const actual = await listPosts(db, reader, tab, topic, cursor);
        assert.deepEqual(actual.items.map(item => item.id), expected.slice(0, 20).map(row => row.id), `${tab}/${topic} página ${pageNumber}`);
        assert.deepEqual(actual.items.map(item => item.likes), expected.slice(0, 20).map(row => row.likes));
        assert.equal(actual.next, expected.length > 20 ? expected[19].cursor : null);
        seen += actual.items.length;
        if (!actual.next) break;
        cursor = actual.next;
      }
      if (reader === viewer && tab !== 'salvos') assert(seen > 20, `${tab} deve ter mais de uma página para valer a comparação`);
    }
  }
  // Quem é bloqueado ou está suspenso nunca aparece em "seguindo", e o cursor inválido continua vazio.
  const following = await listPosts(db, viewer, 'seguindo');
  assert(following.items.length > 0);
  assert(following.items.every(item => item.author_id !== others[1] && item.author_id !== others[2]));
  assert.deepEqual(await listPosts(db, viewer, 'seguindo', '', 'lixo'), { items: [], next: null });
});

test('catálogo de comunidades reescrito mantém ordem, filtros e paginação da consulta original', { timeout: 120000 }, async t => {
  const db = await openTarget(false);
  t.after(() => db.close());
  await db.query(`INSERT INTO account (email, name, password) SELECT 'cat' || n || '@perf.test', 'Conta ' || n, 'x' FROM generate_series(1, 6) n`);
  const ids = (await db.query<{ id: string }>('SELECT id FROM account ORDER BY email')).rows.map(row => row.id);
  // Nomes com maiúsculas, acento e repetição, para provar que lower(name), id continua sendo a ordem.
  await db.query(`INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
    SELECT 'c-' || g, (ARRAY['Alfa','alfa','Beta','ÁGUA','zeta'])[1 + g % 5] || ' ' || (g % 9), 'Descrição ' || g % 4,
      (ARRAY['IA','si','Web'])[1 + g % 3], (ARRAY['pt','EN'])[1 + g % 2], 'BR', 'public', $1
    FROM generate_series(1, 95) g`, [ids[0]]);
  await db.query(`INSERT INTO community_member (community_id, account_id, state)
    SELECT c.id, a.id, CASE WHEN (row_number() OVER (PARTITION BY c.id ORDER BY a.id)) % 3 = 0 THEN 'pending' ELSE 'active' END
    FROM community c, unnest($1::uuid[]) a(id) WHERE c.slug NOT LIKE '%0'`, [ids]);
  await db.exec('ANALYZE');
  const reference = async (account: string, filter: CatalogFilter & { page: number }) => {
    const like = (value: string) => '%' + value.replace(/[\\%_]/g, character => '\\' + character) + '%';
    const { rows } = await db.query<{ id: string; members: number; state: string | null }>(`
      SELECT c.id, (SELECT count(*)::int FROM community_member a WHERE a.community_id=c.id AND a.state='active') AS members, m.state
      FROM community c LEFT JOIN community_member m ON m.community_id=c.id AND m.account_id=$1
      WHERE ($2='' OR c.name ILIKE $2 OR c.description ILIKE $2)
        AND ($3='' OR lower(c.topic)=lower($3)) AND ($4='' OR lower(c.language)=lower($4)) AND ($5='' OR lower(c.locale)=lower($5))
      ORDER BY lower(c.name), c.id LIMIT 21 OFFSET $6`,
    [account, filter.q ? like(filter.q) : '', filter.topic, filter.language, filter.locale, (filter.page - 1) * 20]);
    return rows;
  };
  const blank = { q: '', topic: '', language: '', locale: '', page: 1 };
  for (const base of [blank, { ...blank, q: 'alfa' }, { ...blank, q: 'descri' }, { ...blank, topic: 'ia', language: 'PT' }, { ...blank, q: '%' }, { ...blank, locale: 'br' }]) {
    for (const account of [ids[0], ids[3]]) {
      // Cada página por cursor bate com a mesma página calculada pela consulta de referência (OFFSET).
      let cursor: CatalogFilter['cursor'];
      for (let page = 1; page <= 7; page++) {
        const filter = { ...base, page };
        const expected = await reference(account, filter);
        const actual = await listCommunities(db, account, { ...base, cursor });
        assert.deepEqual(actual.items.map(item => [item.id, item.members, item.state]),
          expected.slice(0, 20).map(row => [row.id, row.members, row.state]), JSON.stringify(filter));
        assert.equal(Boolean(actual.next), expected.length > 20, JSON.stringify(filter));
        if (!actual.next) break;
        cursor = readCursor(new URLSearchParams(actual.next), () => true)!;
      }
    }
  }
  assert.equal((await listCommunities(db, ids[0], blank)).items.length, 20);
});
