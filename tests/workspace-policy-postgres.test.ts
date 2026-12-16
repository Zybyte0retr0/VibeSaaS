import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client } from 'pg';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { getPolicy, setPolicy, workspaceTrail } from '../apps/web/src/workspace-policy.ts';
import { seedLifecycle } from './lifecycle-seed.ts';

// Retenção de mensagens por workspace e política de 2FA em PostgreSQL descartável (opt-in: TALKBYTE_TEST_SOCKET). Dados sintéticos.
const socket = process.env.TALKBYTE_TEST_SOCKET;
const skip = socket ? false : 'defina TALKBYTE_TEST_SOCKET para executar contra PostgreSQL descartável';

test('PostgreSQL: retenção por workspace em lotes e execuções simultâneas, política só do dono e trilha isolada', { skip, timeout: 120_000 }, async () => {
  const name = `wspolicy_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  try {
    const seed = await seedLifecycle(db, 'wp');
    const { rows: [other] } = await db.query<{ id: string }>(`INSERT INTO account (email, name, password, username) VALUES ('outra@example.test','Outra','fixture','outra-dev') RETURNING id`);
    const { rows: [otherSpace] } = await db.query<{ id: string }>(`INSERT INTO workspace (owner_id, name) VALUES ($1,'Outro') RETURNING id`, [other.id]);
    await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [otherSpace.id]);
    const { rows: [otherChannel] } = await db.query<{ id: string }>(`INSERT INTO channel (workspace_id, name) VALUES ($1,'geral') RETURNING id`, [otherSpace.id]);
    await db.query(`INSERT INTO message (channel_id, author_id, body, created_at) SELECT $1, $2, 'sintética', now() - interval '400 days' FROM generate_series(1,40)`, [otherChannel.id, other.id]);
    await db.query(`INSERT INTO message (channel_id, author_id, body, created_at) SELECT $1, $2, 'antiga sintética', now() - interval '400 days' FROM generate_series(1,120)`, [seed.channel, seed.beto]);
    await db.query(`INSERT INTO channel_reply (parent_id, author_id, body, created_at) SELECT $1::bigint, $2, 'resposta antiga', now() - interval '400 days' FROM generate_series(1,60)`, [seed.message, seed.beto]);
    // Dono confere no SQL: a conta do Beto não é dona; a da Ana é.
    assert.deepEqual(await setPolicy(db, seed.beto, seed.betoToken, seed.workspace, { retentionDays: 30 }), { ok: false, reason: 'denied' });
    assert.deepEqual(await setPolicy(db, seed.ana, seed.anaToken, seed.workspace, { retentionDays: 30 }), { ok: true });
    const early = await runRetention(db, {});
    assert.equal(early.workspace_message_retention + early.workspace_reply_retention, 0, 'antes da vigência nada é apagado');
    assert.equal((await db.query('SELECT 1 FROM message WHERE deleted_at IS NOT NULL')).rows.length, 0);
    await db.query("UPDATE workspace_policy SET retention_effective_at = clock_timestamp() - interval '1 second'");
    const reports = await Promise.all([runRetention(db, {}, 25), runRetention(db, {}, 25), runRetention(db, {}, 25)]);
    const removed = (job: string) => reports.reduce((sum, item) => sum + Math.max(item[job] ?? 0, 0), 0);
    assert.equal(removed('workspace_message_retention'), 120, 'cada mensagem apagada por exatamente uma execução (a mensagem do seed é recente)');
    assert.equal(removed('workspace_reply_retention'), 60);
    assert.equal((await db.query('SELECT 1 FROM message WHERE deleted_at IS NULL AND channel_id = $1', [otherChannel.id])).rows.length, 40, 'outro workspace intacto');
    assert.equal((await db.query("SELECT 1 FROM deletion_ledger WHERE kind = 'channel_message'")).rows.length, 120);
    assert.equal((await db.query("SELECT 1 FROM direct_message WHERE deleted_at IS NULL")).rows.length, 1, 'mensagem direta intacta');
    // 2FA obrigatória e leitura da trilha pelo dono apenas.
    assert.deepEqual(await setPolicy(db, seed.ana, seed.anaToken, seed.workspace, { requireTwoFactor: true }), { ok: true });
    assert.equal((await getPolicy(db, seed.workspace)).requireTwoFactor, true);
    await db.query("INSERT INTO audit_event (action, result, workspace_id) VALUES ('channel.create','ok',$1), ('channel.create','ok',$2)", [seed.workspace, otherSpace.id]);
    assert.equal((await workspaceTrail(db, seed.ana, seed.workspace)).rows.length, 1);
    assert.equal((await workspaceTrail(db, seed.beto, seed.workspace)).rows.length, 0, 'quem não é dono não lê');
    assert.equal((await workspaceTrail(db, seed.ana, otherSpace.id)).rows.length, 0, 'outro workspace');
  } finally {
    await db.close().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await admin.end().catch(() => {});
  }
});
