import { readCursor } from '../apps/web/src/page-cursor.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Database } from '../apps/web/src/database.ts';
import { openTarget } from './perf-target.ts';
import { listCommunities } from '../apps/web/src/communities/queries.ts';
import { listCatalog } from '../apps/web/src/skills.ts';

// Migração 1026: índices pg_trgm para a busca por trecho (ILIKE '%termo%') de comunidades e skills.
// Padrão: carga pequena (PGlite). TALKBYTE_PERF=1: 200 000 comunidades e 200 000 skills sintéticas, com EXPLAIN ANALYZE
// e tempos antes (sem os índices) e depois (com eles). Para PostgreSQL use TALKBYTE_PERF_SOCKET + TALKBYTE_PERF_DATABASE
// (perf_<número>, vazio e descartável), como em perf-budget.test.ts. Os números só vão para a saída; nada é gravado.
const heavy = process.env.TALKBYTE_PERF === '1';
const total = heavy ? 200000 : 1500;
const runs = heavy ? 30 : 3;
const words = ['dados', 'agentes', 'devops', 'frontend', 'segurança', 'ÁGUA', 'café', 'rust', 'node', 'banco', 'redes', 'nuvem',
  'testes', 'design', 'carreira', 'vagas', 'mobile', 'jogos', 'robótica', 'ciência'];
const indexes = ['community_name_trgm', 'community_description_trgm', 'skill_slug_trgm', 'skill_description_trgm'];
const createIndexes = `
  CREATE INDEX community_name_trgm ON community USING gin (name gin_trgm_ops);
  CREATE INDEX community_description_trgm ON community USING gin (description gin_trgm_ops);
  CREATE INDEX skill_slug_trgm ON skill USING gin (slug gin_trgm_ops);
  CREATE INDEX skill_description_trgm ON skill USING gin (description gin_trgm_ops)`;
// 'ab' (menos de 3 caracteres) mantém o comportamento atual; os demais exercitam %, _, \, acento e caixa.
const terms = ['ab', 'a', 'SEGURANÇA', 'segurança', 'agua', 'água', 'CAFÉ', '50%', '50% de', 'a_b', 'a\\b', '100_', 'dados 77', 'comunidade 1234',
  'sintética 4321', 'rust node', "d'água", 'nada-disso-existe'];

// Cada ensaio parte do zero e devolve o banco como estava: apaga a carga sintética e recria os índices que removeu.
async function clean(db: Database) {
  await db.exec(`TRUNCATE skill, community CASCADE; DELETE FROM account WHERE email LIKE 'busca%@perf.test'`);
  const { rows } = await db.query("SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'");
  if (rows.length) await db.exec(createIndexes.replace(/CREATE INDEX /g, 'CREATE INDEX IF NOT EXISTS '));
}

async function seed(db: Database) {
  await clean(db);
  await db.query(`INSERT INTO account (email, name, password) SELECT 'busca' || n || '@perf.test', 'Conta ' || n, 'x' FROM generate_series(1, 20) n`);
  // Em lotes: o pool do PostgreSQL limita cada consulta a poucos segundos.
  for (let from = 1; from <= total; from += 5000) {
  const to = Math.min(total, from + 4999);
  await db.query(`INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
    SELECT 'comunidade-' || g, 'Comunidade ' || g || ' ' || ($2::text[])[1 + g % 20],
      'Descrição sintética ' || g || ' ' || ($2::text[])[1 + (g * 7) % 20] || CASE WHEN g % 97 = 0 THEN ' 50% de a_b e a\\b 100_' ELSE '' END,
      'ia', 'pt', 'BR', 'public', a.id
    FROM generate_series($1::int, $3::int) g JOIN (SELECT id, row_number() OVER (ORDER BY id) n FROM account) a ON a.n = 1 + g % 20`, [from, words, to]);
  await db.query(`INSERT INTO skill (owner_id, slug, description, license, targets, visibility)
    SELECT a.id, 'skill-' || g || '-w' || (g % 20), 'Skill sintética ' || g || ' ' || ($2::text[])[1 + (g * 7) % 20]
      || CASE WHEN g % 89 = 0 THEN ' 50% de a_b e a\\b 100_' ELSE '' END, 'MIT', ARRAY['claude'], 'public'
    FROM generate_series($1::int, $3::int) g JOIN (SELECT id, row_number() OVER (ORDER BY id) n FROM account) a ON a.n = 1 + g % 20`, [from, words, to]);
  }
  await db.exec('ANALYZE');
}

async function trigramAvailable(db: Database) {
  const { rows } = await db.query("SELECT count(*)::int AS n FROM pg_indexes WHERE indexname = ANY($1)", [indexes]);
  return rows[0].n === indexes.length;
}

async function results(db: Database, viewer: string) {
  const out: Record<string, unknown> = {};
  for (const term of terms) {
    out['c:' + term] = (await listCommunities(db, viewer, { q: term, topic: '', language: '', locale: '' })).items.map(item => item.id);
    const { next } = await listCommunities(db, viewer, { q: term, topic: '', language: '', locale: '' });
    out['c2:' + term] = next ? (await listCommunities(db, viewer, { q: term, topic: '', language: '', locale: '',
      cursor: readCursor(new URLSearchParams(next), () => true)! })).items.map(item => item.id) : [];
    out['s:' + term] = (await listCatalog(db, viewer, { query: term })).map(item => item.id);
  }
  return out;
}

test('busca com índice trigrama devolve exatamente o mesmo resultado que sem índice', { timeout: heavy ? 1800000 : 240000 }, async t => {
  const db = await openTarget(false);
  t.after(async () => { await clean(db); await db.close(); });
  await seed(db);
  const { rows: [account] } = await db.query<{ id: string }>("SELECT id FROM account WHERE email = 'busca1@perf.test'");
  const indexed = await trigramAvailable(db);
  if (!indexed) t.diagnostic('pg_trgm indisponível: a migração 1026 seguiu sem índices; comparação apenas de sanidade.');
  const withIndex = await results(db, account.id);
  for (const name of indexes) await db.exec(`DROP INDEX IF EXISTS ${name}`);
  const without = await results(db, account.id);
  assert.deepEqual(withIndex, without);
  // Sanidade: os termos com metacaracteres encontram só o texto literal, e a ordem é estável.
  assert((without['c:50%'] as string[]).length > 0 && (without['c:a_b'] as string[]).length > 0 && (without['c:a\\b'] as string[]).length > 0);
  assert.equal((without['c:nada-disso-existe'] as string[]).length, 0);
  assert((without['s:SEGURANÇA'] as string[]).length > 0, 'ILIKE ignora caixa em ASCII e em acentos já na caixa certa');
});

test('migração 1026 cria os índices trigrama e reabre sem erro', async t => {
  const db = await openTarget(false);
  t.after(() => db.close());
  const { rows } = await db.query<{ version: number }>('SELECT version FROM talkbyte_migration WHERE version = 1026');
  assert.equal(rows.length, 1);
  assert.equal(await trigramAvailable(db), true);
});

test('EXPLAIN e tempos da busca antes e depois dos índices', { skip: !heavy, timeout: 3600000 }, async t => {
  const db = await openTarget(false);
  t.after(async () => { await clean(db); await db.close(); });
  await seed(db);
  const { rows: [account] } = await db.query<{ id: string }>("SELECT id FROM account WHERE email = 'busca1@perf.test'");
  const cases: { name: string; sql: string; params: unknown[]; run: () => Promise<unknown> }[] = [];
  const like = (value: string) => '%' + value.replace(/[\\%_]/g, character => '\\' + character) + '%';
  for (const term of ['segurança', 'comunidade 123456', 'dados 77', 'nada-disso-existe', 'ab']) {
    cases.push({
      name: `comunidades "${term}"`, params: [like(term)], run: () => listCommunities(db, account.id, { q: term, topic: '', language: '', locale: '' }),
      sql: `SELECT c.id FROM community c WHERE (c.name ILIKE $1 OR c.description ILIKE $1) ORDER BY lower(c.name), c.id LIMIT 21`
    });
    cases.push({
      name: `skills "${term}"`, params: [account.id, like(term).slice(1, -1).replace(/\\/g, '\\')], run: () => listCatalog(db, account.id, { query: term }),
      sql: `SELECT s.id FROM skill s JOIN account a ON a.id=s.owner_id WHERE s.removed_at IS NULL AND s.visibility='public' AND $1::uuid IS NOT NULL
        AND (s.slug ILIKE '%' || $2 || '%' ESCAPE '\\' OR s.description ILIKE '%' || $2 || '%' ESCAPE '\\') ORDER BY s.updated_at DESC, s.id DESC LIMIT 50`
    });
  }
  async function phase(label: string) {
    for (const item of cases) {
      for (let warm = 0; warm < 2; warm++) await item.run();
      const times: number[] = [];
      for (let index = 0; index < runs; index++) { const start = performance.now(); await item.run(); times.push(performance.now() - start); }
      times.sort((a, b) => a - b);
      const plan = (await db.query<Record<string, string>>('EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY ON) ' + item.sql, item.params)).rows
        .map(row => Object.values(row)[0]).filter(line => /Scan|Execution Time|Bitmap/.test(line)).map(line => line.trim()).join(' | ');
      console.log(`${label} ${item.name}: p50 ${times[Math.floor(times.length / 2)].toFixed(1)} ms, p95 ${times[Math.ceil(times.length * 0.95) - 1].toFixed(1)} ms :: ${plan}`);
    }
  }
  for (const name of indexes) await db.exec(`DROP INDEX IF EXISTS ${name}`);
  await db.exec('ANALYZE');
  await phase('ANTES ');
  await db.exec(createIndexes);
  await db.exec('ANALYZE');
  await phase('DEPOIS');
});
