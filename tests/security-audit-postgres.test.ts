import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hashToken } from '../apps/web/src/auth.ts';
import { CommunityError, joinCommunity } from '../apps/web/src/communities.ts';
import type { Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { insertWorkspace, maxOwnedWorkspaces, selectWorkspace, WorkspaceLimit } from '../apps/web/src/workspaces.ts';
import { createInvite } from '../apps/web/src/collaboration.ts';
import { createChannel } from '../apps/web/src/messages.ts';
import { importFeed } from '../apps/web/src/feed.ts';
import { maxActiveInvites, maxChannels, maxFeedImportsPerHour, ResourceLimit } from '../apps/web/src/limits.ts';

// Limites de taxa da auditoria (docs/SECURITY_AUDIT.md) sob concorrência real, em PostgreSQL DESCARTÁVEL,
// pelo mesmo pool de produção (openPostgres: 4 conexões simultâneas). Opt-in e só com banco próprio:
//   TALKBYTE_TEST_SOCKET=/tmp/talkbyte-pg.XXXXXXXX TALKBYTE_AUDIT_DB=<banco criado só para este teste>
const socket = process.env.TALKBYTE_TEST_SOCKET;
const database = process.env.TALKBYTE_AUDIT_DB;
const skip = socket && database ? false : 'defina TALKBYTE_TEST_SOCKET e TALKBYTE_AUDIT_DB para executar contra PostgreSQL descartável';
const domain = '@audit-limits.test';

async function account(db: Database, label: string) {
  const { rows: [row] } = await db.query<{ id: string }>(
    "INSERT INTO account (email, name, password) VALUES ($1, $2, 'fixture') RETURNING id", [`${label}-${randomUUID().slice(0, 8)}${domain}`, label]);
  return row.id;
}

async function sessions(db: Database, id: string, total: number) {
  const tokens: string[] = [];
  for (let index = 0; index < total; index++) {
    const token = randomBytes(32).toString('base64url');
    await db.query('INSERT INTO session (token_hash, account_id) VALUES ($1, $2)', [hashToken(token), id]);
    tokens.push(token);
  }
  return tokens;
}

async function open() {
  const db = await openPostgres(socket!, database!, process.env.TALKBYTE_AUDIT_USER ?? 'postgres');
  const { rows: [foreign] } = await db.query<{ total: number }>('SELECT count(*)::int AS total FROM account WHERE email NOT LIKE $1', [`%${domain}`]);
  assert.equal(Number(foreign.total), 0, 'A base contém contas reais: use somente PostgreSQL descartável.');
  return db;
}

test('PostgreSQL: pedidos de entrada paralelos em 14 comunidades param no 10º (429)', { skip, timeout: 120000 }, async () => {
  const db = await open();
  try {
    const owner = await account(db, 'dono');
    const guest = await account(db, 'visita');
    const [token] = await sessions(db, guest, 1);
    const communities: string[] = [];
    for (let index = 0; index < 14; index++) {
      const { rows: [row] } = await db.query<{ id: string }>(`
        INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
        VALUES ($1,$2,'','t','l','p','approval',$3) RETURNING id`, [`aud-${randomUUID().slice(0, 8)}`, `Com ${index}`, owner]);
      await db.query("INSERT INTO community_member (community_id, account_id, state) VALUES ($1,$2,'active')", [row.id, owner]);
      await db.query("INSERT INTO community_room (community_id, name, position) VALUES ($1,'geral',1)", [row.id]);
      communities.push(row.id);
    }
    const results = await Promise.allSettled(communities.map(community => joinCommunity(db, guest, token, community)));
    const accepted = results.filter(result => result.status === 'fulfilled');
    const refused = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    assert.equal(accepted.length, 10, 'exatamente 10 pedidos passam por hora');
    assert.equal(refused.length, 4);
    for (const result of refused) assert.ok(result.reason instanceof CommunityError && result.reason.status === 429, String(result.reason));
    const { rows: [pending] } = await db.query<{ total: number }>(
      "SELECT count(*)::int AS total FROM community_member WHERE account_id=$1 AND state='pending'", [guest]);
    assert.equal(Number(pending.total), 10);
  } finally {
    await db.query('DELETE FROM community WHERE owner_id IN (SELECT id FROM account WHERE email LIKE $1)', [`%${domain}`]).catch(() => undefined);
    await db.query('DELETE FROM account WHERE email LIKE $1', [`%${domain}`]).catch(() => undefined);
    await db.close();
  }
});

test('PostgreSQL: criação paralela de workspaces em 14 sessões da mesma conta nunca passa do teto', { skip, timeout: 120000 }, async () => {
  const db = await open();
  try {
    const owner = await account(db, 'dona');
    // A conta já tem 15 workspaces; 14 sessões pedem mais um ao mesmo tempo (o pool de produção atende 4 e enfileira poucos).
    for (let index = 0; index < 15; index++) {
      const { rows: [row] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1, 'Existente') RETURNING id", [owner]);
      await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [row.id]);
    }
    const tokens = await sessions(db, owner, 14);
    const results = await Promise.allSettled(tokens.map((token, index) => selectWorkspace(db, owner, token, { create: `Espaço ${index}` })));
    const created = results.filter(result => result.status === 'fulfilled' && result.value);
    const refused = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    assert.equal(created.length, maxOwnedWorkspaces - 15);
    assert.equal(refused.length, 14 - (maxOwnedWorkspaces - 15));
    for (const result of refused) assert.ok(result.reason instanceof WorkspaceLimit, String(result.reason));
    const { rows: [owned] } = await db.query<{ total: number }>('SELECT count(*)::int AS total FROM workspace WHERE owner_id=$1', [owner]);
    assert.equal(Number(owned.total), maxOwnedWorkspaces);
  } finally {
    await db.query('DELETE FROM account WHERE email LIKE $1', [`%${domain}`]).catch(() => undefined);
    await db.close();
  }
});

test('PostgreSQL: convites, canais e importações do Feed em corrida nunca passam do teto', { skip, timeout: 120000 }, async () => {
  const db = await open();
  try {
    const owner = await account(db, 'dona');
    const workspace = await db.transaction(tx => insertWorkspace(tx, owner, 'Teto'));
    const tokens = await sessions(db, owner, 12);
    const refusals = (results: PromiseSettledResult<unknown>[]) => results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');

    await db.query(`INSERT INTO invitation (workspace_id, creator_id, role, token_hash)
      SELECT $1, $2, 'member', 'seed-' || n FROM generate_series(1, $3::int) n`, [workspace, owner, maxActiveInvites - 5]);
    const invites = await Promise.allSettled(tokens.map(token => createInvite(db, workspace, owner, token, 'member')));
    assert.equal(invites.length - refusals(invites).length, 5);
    for (const result of refusals(invites)) assert.ok(result.reason instanceof ResourceLimit && result.reason.status === 429, String(result.reason));
    assert.equal(Number((await db.query<{ total: number }>('SELECT count(*)::int AS total FROM invitation WHERE workspace_id=$1', [workspace])).rows[0].total), maxActiveInvites);

    // O canal "geral" já existe: sobram 5 vagas depois de semear (teto - 6) canais.
    await db.query("INSERT INTO channel (workspace_id, name) SELECT $1, 'seed' || n FROM generate_series(1, $2::int) n", [workspace, maxChannels - 6]);
    const channels = await Promise.allSettled(tokens.map((token, index) => createChannel(db, workspace, owner, token, `novo${index}`)));
    assert.equal(channels.length - refusals(channels).length, 5);
    for (const result of refusals(channels)) assert.ok(result.reason instanceof ResourceLimit, String(result.reason));
    assert.equal(Number((await db.query<{ total: number }>('SELECT count(*)::int AS total FROM channel WHERE workspace_id=$1', [workspace])).rows[0].total), maxChannels);

    await db.query('INSERT INTO feed_import (account_id, added) SELECT $1, 0 FROM generate_series(1, $2::int)', [owner, maxFeedImportsPerHour - 5]);
    const imports = await Promise.allSettled(Array.from({ length: 12 }, (_, index) =>
      importFeed(db, owner, [{ url: `https://exemplo.test/${index}`, title: `t${index}` }])));
    assert.equal(imports.length - refusals(imports).length, 5);
    for (const result of refusals(imports)) assert.ok(result.reason instanceof ResourceLimit, String(result.reason));
    assert.equal(Number((await db.query<{ total: number }>('SELECT count(*)::int AS total FROM feed_import WHERE account_id=$1', [owner])).rows[0].total), maxFeedImportsPerHour);
  } finally {
    await db.query('DELETE FROM account WHERE email LIKE $1', [`%${domain}`]).catch(() => undefined);
    await db.close();
  }
});
