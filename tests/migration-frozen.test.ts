import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { orderedMigrations } from '../apps/web/src/migration-plan.ts';
import { sqlHash } from '../scripts/migration-hash.mjs';

// Bancos existentes não reaplicam uma versão já instalada: editar o SQL publicado os deixaria diferentes dos novos.
// Correção de esquema é sempre uma migração nova. Para registrar versões recém-publicadas: node scripts/freeze-migrations.mjs
const frozen = JSON.parse(readFileSync('tests/migration-hashes.json', 'utf8')) as Record<string, string>;

test('o SQL das migrações publicadas não muda', t => {
  const plan = new Map(orderedMigrations.map(item => [String(item.version), item.sql]));
  const changed = Object.entries(frozen).filter(([version, hash]) => !plan.has(version) || sqlHash(plan.get(version)!) !== hash)
    .map(([version]) => version);
  assert.deepEqual(changed, [], 'Migração publicada alterada ou removida. Desfaça a mudança e crie uma versão nova.');
  const pending = [...plan.keys()].filter(version => !(version in frozen));
  if (pending.length) t.diagnostic(`Ainda sem registro (rode node scripts/freeze-migrations.mjs na main): ${pending.join(', ')}`);
});
