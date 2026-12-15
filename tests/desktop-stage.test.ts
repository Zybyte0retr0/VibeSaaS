import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('stageRuntime copia as fontes compartilhadas e poda o PGlite, sem main.mjs nem package.json', async t => {
  const { stageRuntime, runtimeSources } = await import('../scripts/desktop/stage-lib.mjs');
  const base = await mkdtemp(join(tmpdir(), 'stage-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  for (const source of runtimeSources) {
    await mkdir(join(base, source), { recursive: true });
    await writeFile(join(base, source, 'a.js'), source);
  }
  const pglite = join(base, 'node_modules/@electric-sql/pglite');
  await writeFile(join(pglite, 'a.js.map'), '{}');
  await writeFile(join(pglite, 'postgis.tar.gz'), 'x');
  await writeFile(join(pglite, 'pg_trgm.tar.gz'), 'x');
  const out = join(base, 'out/app');
  await stageRuntime(out, base);
  assert.equal(await readFile(join(out, 'dist/apps/web/src/a.js'), 'utf8'), 'dist/apps/web/src');
  const copied = join(out, 'node_modules/@electric-sql/pglite');
  await stat(join(copied, 'pg_trgm.tar.gz'));
  await assert.rejects(stat(join(copied, 'a.js.map')));
  await assert.rejects(stat(join(copied, 'postgis.tar.gz')));
  await assert.rejects(stat(join(out, 'main.mjs')));
  await assert.rejects(stat(join(out, 'package.json')));
});

test('o sidecar compilado existe e usa só stdin/stdout (sem argv com a chave)', async () => {
  const source = await readFile(new URL('../apps/web/src/desktop-sidecar.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /process\.argv|process\.env/);
  assert.match(source, /cookie: true/);
});
