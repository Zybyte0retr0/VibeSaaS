import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, mkdir, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { prunePglite } from '../scripts/desktop/prune.mjs';

const source = 'node_modules/@electric-sql/pglite';

async function files(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await files(path, base));
    else out.push(path.slice(base.length + 1).split(sep).join('/'));
  }
  return out;
}

test('poda sintética: remove mapas e extensões, preserva o resto', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tb-prune-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'dist/contrib'), { recursive: true });
  for (const name of ['dist/pglite.wasm', 'dist/pglite.data', 'dist/initdb.wasm', 'dist/index.js', 'dist/pg_trgm.tar.gz',
    'dist/contrib/pg_trgm.js', 'package.json', 'dist/hstore.tar.gz', 'dist/index.js.map', 'dist/contrib/pg_trgm.js.map']) {
    await writeFile(join(root, name), 'x');
  }
  const removed = await prunePglite(root);
  assert.equal(removed.length, 3);
  assert.deepEqual((await files(root)).sort(), ['dist/contrib/pg_trgm.js', 'dist/index.js', 'dist/initdb.wasm',
    'dist/pg_trgm.tar.gz', 'dist/pglite.data', 'dist/pglite.wasm', 'package.json']);
});

test('PGlite podado abre, migra por completo e busca com índice trgm', { timeout: 120000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'tb-pruned-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const copy = join(root, 'node_modules/@electric-sql/pglite');
  await cp(source, copy, { recursive: true });
  const before = await files(copy);
  const removed = await prunePglite(copy);
  const after = new Set(await files(copy));
  assert.ok(removed.length > 20 && after.size < before.length);
  for (const keep of ['dist/pglite.wasm', 'dist/pglite.data', 'dist/initdb.wasm', 'dist/pg_trgm.tar.gz', 'dist/contrib/pg_trgm.js']) {
    assert.ok(after.has(keep), keep);
  }
  assert.ok(![...after].some(name => name.endsWith('.map') || (name.endsWith('.tar.gz') && !name.endsWith('pg_trgm.tar.gz'))));
  // Mesmo layout do desktop: dist/apps/web/src ao lado de node_modules/@electric-sql/pglite.
  await cp('apps/web/src', join(root, 'apps/web/src'), { recursive: true });
  for (const dep of ['saxes', 'xmlchars']) await symlink(join(process.cwd(), 'node_modules', dep), join(root, 'node_modules', dep), 'junction');
  await writeFile(join(root, 'probe.ts'), `
    import { openDatabase } from './apps/web/src/database.ts';
    import { orderedMigrations } from './apps/web/src/migration-plan.ts';
    const db = await openDatabase(process.argv[2]);
    const applied = (await db.query('SELECT count(*)::int AS n FROM talkbyte_migration')).rows[0].n;
    const ext = (await db.query("SELECT count(*)::int AS n FROM pg_extension WHERE extname = 'pg_trgm'")).rows[0].n;
    const idx = (await db.query("SELECT count(*)::int AS n FROM pg_indexes WHERE indexname LIKE '%_trgm'")).rows[0].n;
    await db.exec("CREATE TABLE probe_trgm (t text); CREATE INDEX probe_trgm_idx ON probe_trgm USING gin (t gin_trgm_ops); INSERT INTO probe_trgm VALUES ('typescript'), ('rustacean'), ('golang')");
    const hit = (await db.query("SELECT t FROM probe_trgm WHERE t % 'typescrip' OR t ILIKE '%ustace%' ORDER BY t")).rows.map(r => r.t);
    await db.close();
    console.log(JSON.stringify({ applied, expected: orderedMigrations.length, ext, idx, hit }));`);
  const out = execFileSync(process.execPath, ['--no-warnings', 'probe.ts', join(root, 'data')],
    { cwd: root, encoding: 'utf8', timeout: 100000 });
  const result = JSON.parse(out.trim().split('\n').pop()!);
  assert.equal(result.applied, result.expected);
  assert.equal(result.ext, 1);
  assert.ok(result.idx >= 4, 'índices trgm da migração 1026');
  assert.deepEqual(result.hit, ['rustacean', 'typescript']);
  assert.ok((await stat(join(root, 'data'))).isDirectory());
});
