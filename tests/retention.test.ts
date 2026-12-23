import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { retentionConfig, runRetention, startRetention } from '../apps/web/src/retention.ts';
import { seedLifecycle } from './lifecycle-seed.ts';

// Retenção (migração 1040): padrões conservadores, tarefas idempotentes e contagens auditáveis. Dados sintéticos, PGlite.
const count = async (db: Database, sql: string, params: unknown[] = []) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, params)).rows[0].n;
const hash = (n: number) => n.toString(16).padStart(64, '0');

test('padrões conservadores e valores inválidos voltam ao padrão', () => {
  const defaults = retentionConfig({});
  assert.deepEqual(defaults, { loginChallengeHours: 24, trustedDeviceGraceDays: 7, codeMissDays: 7, trackingCodeDays: 90, requestTextDays: 0, auditDays: 0, auditTrailDays: 0,
    feedImportDays: 180, feedEntryDays: 0, runLogDays: 400, intervalMinutes: 10, securityAlertDays: 90, seenDeviceDays: 180, loginMissDays: 1, limitNoticeDays: 7, feedNoticeDays: 90 });
  const odd = retentionConfig({ TALKBYTE_RETENTION_AUDIT_DAYS: '10', TALKBYTE_RETENTION_REQUEST_TEXT_DAYS: '30', TALKBYTE_RETENTION_CODE_MISS_DAYS: '0',
    TALKBYTE_RETENTION_LOGIN_CHALLENGE_HOURS: 'abc', TALKBYTE_RETENTION_TRACKING_CODE_DAYS: '-5', TALKBYTE_RETENTION_FEED_ENTRY_DAYS: '1; DROP' });
  assert.equal(odd.auditDays, 180, 'abaixo do piso vira o piso (auditoria nunca antes de 6 meses)');
  assert.equal(odd.requestTextDays, 365);
  assert.equal(odd.codeMissDays, 7, 'tarefa de segurança não se desliga');
  assert.equal(odd.loginChallengeHours, 24);
  assert.equal(odd.trackingCodeDays, 90);
  assert.equal(odd.feedEntryDays, 0);
  assert.equal(retentionConfig({ TALKBYTE_RETENTION_TRACKING_CODE_DAYS: '0' }).trackingCodeDays, 0);
});

test('desafios de login, dispositivos lembrados e erros de código vencidos saem; os vigentes ficam', async () => {
  const db = await openDatabase();
  try {
    const seed = await seedLifecycle(db);
    await db.query(`INSERT INTO account_login_challenge (token_hash, account_id, expires_at) VALUES ($1,$3,clock_timestamp() - interval '3 days'),
      ($2,$3,clock_timestamp() - interval '1 hour'),($4,$3,clock_timestamp() + interval '5 minutes')`, [hash(1), hash(2), seed.ana, hash(3)]);
    await db.query(`INSERT INTO account_trusted_device (account_id, token_hash, label, expires_at) VALUES ($2,$1,'a',clock_timestamp() - interval '30 days'),
      ($2,$3,'b',clock_timestamp() - interval '1 day'),($2,$4,'c',clock_timestamp() + interval '10 days')`, [hash(11), seed.ana, hash(12), hash(13)]);
    await db.query(`INSERT INTO account_code_miss (account_id, at) VALUES ($1, clock_timestamp() - interval '20 days'), ($1, clock_timestamp())`, [seed.ana]);
    const report = await runRetention(db, {});
    assert.equal(report.login_challenge, 1);
    assert.equal(report.trusted_device, 1);
    assert.equal(report.code_miss, 1);
    assert.equal(await count(db, 'account_login_challenge'), 2);
    assert.equal(await count(db, 'account_trusted_device'), 2);
    assert.equal(await count(db, 'account_code_miss'), 1);
    const again = await runRetention(db, {});
    assert.equal(again.login_challenge, 0);
    assert.equal(again.trusted_device, 0);
    const runs = await db.query<{ job: string; removed: number }>('SELECT job, removed FROM retention_run ORDER BY job');
    assert.deepEqual(runs.rows.map(row => `${row.job}:${row.removed}`), ['code_miss:1', 'login_challenge:1', 'trusted_device:1']);
    assert(!JSON.stringify(runs.rows).includes('example.test'), 'a trilha guarda só contagens');
  } finally { await db.close(); }
});

test('lotes pequenos esgotam o que venceu e execuções repetidas não apagam a mais', async () => {
  const db = await openDatabase();
  try {
    const seed = await seedLifecycle(db);
    for (let i = 0; i < 25; i++) {
      await db.query(`INSERT INTO account_code_miss (account_id, at) VALUES ($1, clock_timestamp() - interval '30 days')`, [seed.ana]);
    }
    await db.query(`INSERT INTO account_code_miss (account_id) VALUES ($1)`, [seed.ana]);
    const report = await runRetention(db, {}, 10);
    assert.equal(report.code_miss, 25);
    assert.equal(await count(db, 'account_code_miss'), 1);
  } finally { await db.close(); }
});

test('código de acompanhamento de solicitação pública encerrada deixa de valer; a aberta e a conta não mudam', async () => {
  const db = await openDatabase();
  try {
    const seed = await seedLifecycle(db);
    const add = async (protocol: string, code: string, closed: string | null) => (await db.query<{ id: string }>(`INSERT INTO privacy_request
      (protocol, channel, kind, detail, contact, tracking_hash, closed_at, status) VALUES ($1,'public','access','pedido','x@example.test',$2,
      ${closed ? `clock_timestamp() - interval '${closed}'` : 'NULL'}, '${closed ? 'answered' : 'received'}') RETURNING id`, [protocol, hash(Number(code))])).rows[0].id;
    const old = await add('LGPD-2026-AAAAAAA2', '21', '120 days');
    const recent = await add('LGPD-2026-AAAAAAA3', '22', '10 days');
    const open = await add('LGPD-2026-AAAAAAA4', '23', null);
    const report = await runRetention(db, {});
    assert.equal(report.tracking_code, 1);
    const { rows } = await db.query<{ id: string; tracking_hash: string; tracking_expired_at: Date | null; detail: string | null }>('SELECT id, tracking_hash, tracking_expired_at, detail FROM privacy_request WHERE channel=\'public\'');
    const by = (id: string) => rows.find(row => row.id === id)!;
    assert(by(old).tracking_expired_at);
    assert.notEqual(by(old).tracking_hash, hash(21), 'o código antigo não confere mais');
    assert.match(by(old).tracking_hash, /^[0-9a-f]{64}$/);
    assert.equal(by(old).detail, 'pedido', 'o texto não é tocado por esta tarefa');
    assert.equal(by(recent).tracking_hash, hash(22));
    assert.equal(by(open).tracking_hash, hash(23));
    assert.equal((await runRetention(db, {})).tracking_code, 0, 'idempotente');
    assert.equal((await runRetention(db, { TALKBYTE_RETENTION_TRACKING_CODE_DAYS: '0' })).tracking_code, undefined, 'zero desliga');
    assert.equal(await count(db, 'privacy_request WHERE account_id = $1', [seed.beto]), 1);
  } finally { await db.close(); }
});

test('tarefas que podem ser obrigação de guarda ficam desligadas por padrão e, ligadas, respeitam o piso', async () => {
  const db = await openDatabase();
  try {
    const seed = await seedLifecycle(db);
    await db.query(`UPDATE privacy_request SET status='answered', closed_at = clock_timestamp() - interval '800 days', responded_at = clock_timestamp() WHERE id=$1`, [seed.request]);
    await db.query(`INSERT INTO post_action (actor_id, action, created_at) VALUES ($1,'remove', clock_timestamp() - interval '400 days'), ($1,'remove', clock_timestamp() - interval '10 days')`, [seed.ana]);
    await db.query(`INSERT INTO community_action (community_id, actor_id, action, created_at) VALUES ($1,$2,'x', clock_timestamp() - interval '400 days')`, [seed.community, seed.ana]);
    await db.query(`INSERT INTO feed_source (account_id, name) VALUES ($1,'fonte')`, [seed.ana]);
    await db.query(`INSERT INTO feed_entry (account_id, url, title, imported_at, favorite) VALUES ($1,'https://a.example/1','a', clock_timestamp() - interval '500 days', false),
      ($1,'https://a.example/2','b', clock_timestamp() - interval '500 days', true)`, [seed.ana]);
    await db.query(`INSERT INTO feed_import (account_id, added, imported_at) VALUES ($1,1, clock_timestamp() - interval '300 days'), ($1,1, clock_timestamp())`, [seed.ana]);
    const normal = await runRetention(db, {});
    assert.equal(normal.post_action_audit, undefined);
    assert.equal(normal.request_text, undefined);
    assert.equal(normal.feed_entry, undefined);
    assert.equal(normal.feed_import_log, 1, 'o log de importações (só contagem) tem prazo padrão');
    assert.equal(await count(db, 'post_action'), 2);
    assert.equal(await count(db, 'privacy_request WHERE detail IS NOT NULL'), 1);
    const on = await runRetention(db, { TALKBYTE_RETENTION_AUDIT_DAYS: '30', TALKBYTE_RETENTION_REQUEST_TEXT_DAYS: '365', TALKBYTE_RETENTION_FEED_ENTRY_DAYS: '90' });
    assert.equal(on.post_action_audit, 1, '400 dias > piso de 180');
    assert.equal(on.community_action_audit, 1);
    assert.equal(on.request_text, 1);
    assert.equal(on.feed_entry, 1, 'favorito nunca é apagado');
    assert.equal(await count(db, 'post_action'), 1);
    assert.equal(await count(db, 'feed_entry'), 1);
    const { rows: [req] } = await db.query<{ detail: string | null; contact: string | null; protocol: string; status: string }>('SELECT detail, contact, protocol, status FROM privacy_request WHERE id=$1', [seed.request]);
    assert.equal(req.detail, null);
    assert.equal(req.contact, null);
    assert.match(req.protocol, /^LGPD-/);
    assert.equal(req.status, 'answered');
    assert.equal(await count(db, `deletion_ledger WHERE kind='privacy_request' AND ref=$1`, [seed.request]), 1, 'texto eliminado entra no registro de exclusões');
  } finally { await db.close(); }
});

test('sessões vencidas e exclusões de conta vencidas rodam no mesmo agendador', async () => {
  const db = await openDatabase();
  try {
    const seed = await seedLifecycle(db);
    await db.query(`UPDATE session SET expires_at = clock_timestamp() - interval '2 days' WHERE account_id = $1`, [seed.beto]);
    await db.query(`UPDATE account SET deletion_requested_at = clock_timestamp() - interval '8 days', deletion_due_at = clock_timestamp() - interval '1 day' WHERE id = $1`, [seed.ana]);
    await db.query(`DELETE FROM membership WHERE account_id = $1`, [seed.beto]);
    await db.query(`DELETE FROM direct_conversation`);
    await db.query(`DELETE FROM community_message`);
    await db.query(`DELETE FROM community_member WHERE account_id = $1`, [seed.beto]);
    const report = await runRetention(db, {});
    assert.equal(report.sessions, 1);
    assert.equal(report.account_deletions, 1);
  } finally { await db.close(); }
});

test('agendador: um timer só, repetição sem sobreposição e parada limpa', async () => {
  const db = await openDatabase();
  try {
    const seed = await seedLifecycle(db);
    await db.query(`INSERT INTO account_code_miss (account_id, at) VALUES ($1, clock_timestamp() - interval '30 days')`, [seed.ana]);
    const stop = startRetention(db, {}, 20);
    const end = Date.now() + 8000;
    while (Date.now() < end && await count(db, 'account_code_miss')) await new Promise(done => setTimeout(done, 50));
    stop();
    assert.equal(await count(db, 'account_code_miss'), 0);
  } finally { await db.close(); }
});
