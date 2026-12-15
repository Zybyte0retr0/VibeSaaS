import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { promisify } from 'node:util';

// Ensaio de backup/restauração com carga sintética. Sem opt-in roda só com volume mínimo e exige
// pg_dump/pg_restore e TALKBYTE_TEST_SOCKET. TALKBYTE_RESTORE_DRILL=1 usa volume pequeno e
// TALKBYTE_PERF=1 acrescenta 10 s de carga concorrente. Nada é gravado em disco do repositório.
const run = promisify(execFile);
const socket = process.env.TALKBYTE_TEST_SOCKET;

function hasTool(name: string) {
  const dirs = [process.env.TALKBYTE_PG_BIN, ...(process.env.PATH ?? '').split(':')];
  if (existsSync('/usr/lib/postgresql')) dirs.push(...readdirSync('/usr/lib/postgresql').map(version => `/usr/lib/postgresql/${version}/bin`));
  return dirs.some(dir => dir && existsSync(`${dir}/${name}`));
}
const ready = Boolean(socket) && hasTool('pg_dump') && hasTool('pg_restore');

async function drill(env: Record<string, string>) {
  try {
    const { stdout } = await run(process.execPath, ['--experimental-transform-types', 'scripts/postgres-restore-drill.mjs'],
      { env: { ...process.env, ...env }, maxBuffer: 1 << 22, timeout: 280_000 });
    return stdout;
  } catch (error) {
    assert.fail(String((error as { stdout?: string }).stdout ?? error).slice(-2000));
  }
}

test('PostgreSQL: backup e restauração com volume mínimo', { skip: !ready, timeout: 290_000 }, async () => {
  const out = await drill({ TALKBYTE_DRILL_PROFILE: 'min', TALKBYTE_DRILL_LOAD: '0' });
  assert.match(out, /pg_restore/);
  assert.match(out, /nenhuma reaplicada/);
  assert.match(out, /RESULTADO ok/);
});

test('PostgreSQL: ensaio de restauração e carga em volume pequeno (TALKBYTE_RESTORE_DRILL=1)', {
  skip: !ready || process.env.TALKBYTE_RESTORE_DRILL !== '1', timeout: 290_000
}, async () => {
  const out = await drill({ TALKBYTE_DRILL_PROFILE: 'small', TALKBYTE_DRILL_SECONDS: '3' });
  assert.match(out, /conferência: idêntico/);
  assert.match(out, /erros=0 descartadas=0/);
  assert.match(out, /RESULTADO ok/);
});

test('PostgreSQL: carga concorrente por 10 s sem erros (TALKBYTE_PERF=1)', {
  skip: !ready || process.env.TALKBYTE_PERF !== '1', timeout: 290_000
}, async () => {
  const out = await drill({ TALKBYTE_DRILL_PROFILE: 'small', TALKBYTE_DRILL_SECONDS: '10', TALKBYTE_DRILL_CONCURRENCY: '8' });
  assert.match(out, /p95=/);
  assert.doesNotMatch(out, /erros=[1-9]/);
  assert.match(out, /RESULTADO ok/);
});
