import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import pg from 'pg';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { orderedMigrations } from '../apps/web/src/migration-plan.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';

// As migrações dos adaptadores (1065 e 1066) têm número menor que as já instaladas pela main (1067 a 1078): um banco atualizado as recebe
// depois das maiores. Aqui o banco antigo é montado sem elas, com dados sintéticos, e reaberto pelo caminho real. Instalação limpa junto.
// Como recriam listas CHECK fora de ordem, nenhum valor aceito por uma migração mais nova pode sumir.
const socket = process.env.TALKBYTE_TEST_SOCKET;
const adapterVersions = [1065, 1066];
const adapters = ['claude-code', 'codex'];
const newest = Math.max(...orderedMigrations.map(item => item.version));
const plan = `CREATE TABLE talkbyte_migration (version integer PRIMARY KEY, applied_at timestamptz DEFAULT now() NOT NULL)`;

type Exec = (sql: string) => Promise<unknown>;
type Query = (sql: string) => Promise<{ rows: unknown[] }>;
type Rule = { name: string; definition: string };
const rulesSql = `
  SELECT conrelid::regclass::text || '.' || conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE contype = 'c' AND connamespace = 'public'::regnamespace
  UNION ALL SELECT oid::regprocedure::text, pg_get_functiondef(oid) FROM pg_proc WHERE proname = 'talkbyte_device_allows'
  ORDER BY 1`;
const rules = async (query: Query) => (await query(rulesSql)).rows as Rule[];
// Todo valor literal aceito antes continua aceito depois; no fim, o esquema atualizado é igual ao de uma instalação em ordem.
function preserved(before: Rule[], after: Rule[], reference: Rule[]) {
  const now = new Map(after.map(rule => [rule.name, rule.definition]));
  // A função muda de corpo de propósito (a forma antiga passa a delegar à nova); ela é conferida contra a referência.
  for (const rule of before.filter(item => !item.name.startsWith('talkbyte_device_allows'))) {
    for (const [literal] of rule.definition.matchAll(/'[^']*'/g)) assert(now.get(rule.name)?.includes(literal), `${rule.name} perdeu ${literal}`);
  }
  assert.deepEqual(after, reference);
}
async function installAll(exec: Exec, skip: number[] = []) {
  await exec(plan);
  for (const { version, sql } of orderedMigrations) {
    if (skip.includes(version)) continue;
    await exec(sql);
    await exec(`INSERT INTO talkbyte_migration(version) VALUES (${version})`);
  }
}
async function installWithout(exec: Exec, missing = adapterVersions) {
  await installAll(exec, missing);
  await exec(`
    INSERT INTO account(email, name, password) VALUES ('dona@example.test', 'Dona', 'fixture');
    INSERT INTO workspace(owner_id, name) SELECT id, 'Fixture' FROM account;
    INSERT INTO device(workspace_id, name, token_hash) SELECT id, 'PC', 'fixture' FROM workspace;
    INSERT INTO agent_job(owner_id, workspace_id, device_id, model) SELECT w.owner_id, w.id, d.id, 'llama' FROM workspace w JOIN device d ON d.workspace_id = w.id;
    INSERT INTO workspace_ai_policy(workspace_id, providers) SELECT id, ARRAY['ollama'] FROM workspace
  `);
}

async function check(db: Database, upgraded: boolean) {
  const { rows } = await db.query<{ version: number }>('SELECT version FROM talkbyte_migration ORDER BY version');
  assert.deepEqual(rows.map(row => row.version), orderedMigrations.map(item => item.version).sort((a, b) => a - b));
  assert(newest >= 1078 && newest > Math.max(...adapterVersions));
  if (!upgraded) {
    await db.query("INSERT INTO account(email, name, password) VALUES ('dona@example.test', 'Dona', 'fixture')");
    await db.query("INSERT INTO workspace(owner_id, name) SELECT id, 'Fixture' FROM account");
    await db.query("INSERT INTO device(workspace_id, name, token_hash) SELECT id, 'PC', 'fixture' FROM workspace");
  }
  const { rows: [base] } = await db.query<{ owner: string; space: string; device: string }>(
    'SELECT w.owner_id AS owner, w.id AS space, d.id AS device FROM workspace w JOIN device d ON d.workspace_id = w.id');
  const allows = async (provider: string) => (await db.query<{ ok: boolean }>(
    "SELECT talkbyte_device_allows($1::uuid, 'generate', 'm', $2) AS ok", [base.device, provider])).rows[0].ok;
  const job = (adapter: string) => db.query('INSERT INTO agent_job(owner_id, workspace_id, device_id, adapter, model) VALUES ($1, $2, $3, $4, $5)',
    [base.owner, base.space, base.device, adapter, 'm']);
  // Política antiga só com Ollama continua negando os provedores novos; sem política, permitido.
  if (upgraded) for (const adapter of adapters) assert.equal(await allows(adapter), false);
  for (const adapter of adapters) {
    await db.query('UPDATE workspace_ai_policy SET providers = $1::text[]', [['ollama', ...adapters]]);
    assert.equal(await allows(adapter), true);
    await job(adapter);
  }
  assert.equal(await allows('cursor'), false);
  await assert.rejects(job('cursor'));
  // Uma execução ativa por computador e adaptador (1070) continua valendo para os novos.
  await assert.rejects(job(adapters[0]));
}

for (const upgraded of [true, false]) {
  const label = upgraded ? 'banco já em 1078 recebe as migrações dos adaptadores sem perder listas CHECK' : 'instalação limpa aplica as migrações dos adaptadores';
  test(`PGlite: ${label}`, { timeout: 60000 }, async () => {
    const folder = await mkdtemp(join(tmpdir(), 'talkbyte-adapters-'));
    try {
      let before: Rule[] = [];
      if (upgraded) {
        const old = new PGlite(folder, { extensions: { pg_trgm } });
        try {
          await installWithout(sql => old.exec(sql));
          before = await rules(sql => old.query(sql));
        } finally { await old.close(); }
      }
      const db = await openDatabase(folder);
      try {
        if (upgraded) {
          const fresh = new PGlite({ extensions: { pg_trgm } });
          try {
            await installAll(sql => fresh.exec(sql));
            preserved(before, await rules(sql => db.query(sql)), await rules(sql => fresh.query(sql)));
          } finally { await fresh.close(); }
        }
        await check(db, upgraded);
      } finally { await db.close(); }
    } finally { await rm(folder, { recursive: true, force: true }); }
  });

  test(`PostgreSQL: ${label}`, { skip: !socket, timeout: 60000 }, async () => {
    const name = 'migrate_' + randomBytes(6).toString('hex');
    const admin = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    const connect = async (database: string) => {
      const client = new pg.Client({ host: socket, port: 5432, user: 'postgres', database, ssl: false });
      await client.connect();
      return client;
    };
    try {
      let before: Rule[] = [];
      if (upgraded) {
        const old = await connect(name);
        try {
          await installWithout(sql => old.query(sql));
          before = await rules(sql => old.query(sql));
        } finally { await old.end(); }
      }
      const db = await openPostgres(socket!, name, 'postgres');
      try {
        if (upgraded) {
          await admin.query(`CREATE DATABASE ${name}_ref`);
          const fresh = await connect(name + '_ref');
          try {
            await installAll(sql => fresh.query(sql));
            preserved(before, await rules(sql => db.query(sql)), await rules(sql => fresh.query(sql)));
          } finally { await fresh.end(); }
        }
        await check(db, upgraded);
      } finally { await db.close(); }
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${name}_ref WITH (FORCE)`);
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    }
  });
}

// Quem já testou o rascunho do Claude Code tem a 1065 e as da main; só falta a 1066.
test('PGlite: banco já em 1078 e com a 1065 recebe só a 1066', { timeout: 60000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-adapters-'));
  try {
    const old = new PGlite(folder, { extensions: { pg_trgm } });
    try { await installWithout(sql => old.exec(sql), [1066]); } finally { await old.close(); }
    const db = await openDatabase(folder);
    try { await check(db, true); } finally { await db.close(); }
  } finally { await rm(folder, { recursive: true, force: true }); }
});
