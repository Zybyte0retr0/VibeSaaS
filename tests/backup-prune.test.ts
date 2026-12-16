import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { test } from 'node:test';
import { pruneBackups, PruneError } from '../apps/web/src/backup-prune.ts';

// Expurgo de backups antigos (LGPD fase 5). Só arquivos sintéticos vazios em diretório temporário.
const day = 86_400_000;
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'talkbyte-prune-'));
  const now = Date.now();
  const make = async (name: string, ageDays: number) => { const path = join(dir, name); await writeFile(path, ''); await utimes(path, new Date(now - ageDays * day), new Date(now - ageDays * day)); return path; };
  return { dir, now, make };
}

test('simula por padrão e, com --apply, apaga só backups vencidos fora dos mais recentes', async () => {
  const { dir, now, make } = await fixture();
  try {
    for (const [name, age] of [['talkbyte-1.dump', 1], ['talkbyte-2.dump', 2], ['talkbyte-3.sql.gz', 3], ['talkbyte-old-a.dump', 60], ['talkbyte-old-b.tar.gz', 90], ['TALKBYTE-old-c.BAK', 400]] as const) await make(name, age);
    await make('notas.txt', 500); await make('outro-sistema.dump', 500); await make('talkbyte-config.json', 500);
    await mkdir(join(dir, 'talkbyte-pasta.dump'));
    const dry = await pruneBackups({ dir, days: 35, keep: 3, now });
    assert.equal(dry.dryRun, true);
    assert.deepEqual(dry.expired.sort(), ['TALKBYTE-old-c.BAK', 'talkbyte-old-a.dump', 'talkbyte-old-b.tar.gz']);
    assert.deepEqual(dry.removed, []);
    assert.ok(existsSync(join(dir, 'talkbyte-old-a.dump')), 'simulação não apaga');
    const real = await pruneBackups({ dir, days: 35, keep: 3, now, apply: true });
    assert.deepEqual(real.removed.sort(), dry.expired.sort());
    for (const keepName of ['talkbyte-1.dump', 'talkbyte-2.dump', 'talkbyte-3.sql.gz', 'notas.txt', 'outro-sistema.dump', 'talkbyte-config.json', 'talkbyte-pasta.dump']) assert.ok(existsSync(join(dir, keepName)), keepName);
    for (const gone of dry.expired) assert.ok(!existsSync(join(dir, gone)), gone);
    assert.deepEqual((await pruneBackups({ dir, days: 35, keep: 3, now, apply: true })).removed, [], 'idempotente');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('os mais recentes ficam mesmo vencidos, links simbólicos não são seguidos e opções inválidas são recusadas', async () => {
  const { dir, now, make } = await fixture();
  const outside = await mkdtemp(join(tmpdir(), 'talkbyte-prune-out-'));
  try {
    for (const [name, age] of [['talkbyte-a.dump', 100], ['talkbyte-b.dump', 200], ['talkbyte-c.dump', 300], ['talkbyte-d.dump', 400]] as const) await make(name, age);
    const result = await pruneBackups({ dir, days: 35, keep: 3, now, apply: true });
    assert.deepEqual(result.removed, ['talkbyte-d.dump'], 'mantém os 3 mais recentes mesmo vencidos');
    const target = join(outside, 'precioso.dump');
    await writeFile(target, 'não apagar');
    await utimes(target, new Date(now - 900 * day), new Date(now - 900 * day));
    let linked = true;
    try { await symlink(target, join(dir, 'talkbyte-link.dump')); } catch { linked = false; }
    await pruneBackups({ dir, days: 35, keep: 1, now, apply: true });
    if (linked) assert.ok(existsSync(target), 'o alvo do link nunca é apagado');
    await assert.rejects(pruneBackups({ dir: 'relativo/backups' }), PruneError);
    await assert.rejects(pruneBackups({ dir: parse(dir).root }), /raiz do disco/);
    for (const days of [0, 6, 3651, 1.5]) await assert.rejects(pruneBackups({ dir, days }), /prazo/);
    await assert.rejects(pruneBackups({ dir, keep: 0 }), /Manter de 1/);
    await assert.rejects(pruneBackups({ dir, prefix: '../x' }), /Prefixo/);
  } finally { await rm(dir, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});

test('recusa diretório que contém o registro de exclusões e o script em linha de comando respeita a simulação', async () => {
  const { dir, now, make } = await fixture();
  try {
    await make('talkbyte-velho.dump', 90); await make('talkbyte-novo.dump', 1);
    await assert.rejects(pruneBackups({ dir, ledgerFile: join(dir, 'deletion-ledger.jsonl') }), /dentro do diretório de backups/);
    const fine = await pruneBackups({ dir, ledgerFile: join(tmpdir(), 'talkbyte-ledger-fora.jsonl'), keep: 1, now });
    assert.deepEqual(fine.expired, ['talkbyte-velho.dump']);
    const script = (...args: string[]) => spawnSync(process.execPath, ['scripts/prune-backups.mjs', ...args], { encoding: 'utf8', env: { ...process.env, TALKBYTE_DELETION_LEDGER_FILE: '' } });
    assert.equal(script().status, 2);
    const dry = script('--dir', dir, '--keep', '1');
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /SIMULAÇÃO/);
    assert.ok(existsSync(join(dir, 'talkbyte-velho.dump')));
    const applied = script('--dir', dir, '--keep', '1', '--apply');
    assert.equal(applied.status, 0, applied.stderr);
    assert.ok(!existsSync(join(dir, 'talkbyte-velho.dump')));
    assert.ok(existsSync(join(dir, 'talkbyte-novo.dump')));
    assert.equal(script('--dir', dir, '--days', '3').status, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
