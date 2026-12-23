// Registra o SHA-256 do SQL das migrações já publicadas na main (tests/migration-hashes.json).
// Só ACRESCENTA versões novas; nunca troca o hash de uma versão registrada. Rode na main, depois do merge de uma migração:
//   node scripts/freeze-migrations.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { orderedMigrations } from '../apps/web/src/migration-plan.ts';
import { sqlHash } from './migration-hash.mjs';

const path = new URL('../tests/migration-hashes.json', import.meta.url);
let frozen = {};
try { frozen = JSON.parse(readFileSync(path, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const added = orderedMigrations.filter(item => !(item.version in frozen));
for (const item of added) frozen[item.version] = sqlHash(item.sql);
writeFileSync(path, JSON.stringify(frozen, null, 2) + '\n');
console.log(added.length ? 'Registradas: ' + added.map(item => item.version).join(', ') : 'Nada novo.');
