import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { createSession, hashPassword, hashToken } from '../apps/web/src/auth.ts';
import { heartbeat, newPairing, pairDevice, revokeReusedToken, rotateDeviceToken } from '../apps/web/src/bridge.ts';
import { upgradePassword } from '../apps/web/src/password.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { checkPassword } from '../apps/web/src/two-factor.ts';

// Corridas de credenciais em PostgreSQL descartável (opt-in: TALKBYTE_TEST_SOCKET). Dados sintéticos.
const socket = process.env.TALKBYTE_TEST_SOCKET;
const skip = socket ? false : 'defina TALKBYTE_TEST_SOCKET para executar contra PostgreSQL descartável';

test('PostgreSQL: trocas simultâneas, heartbeat durante a troca, reuso concorrente, regravação e limite de senha', { skip, timeout: 120_000 }, async () => {
  const name = 'credentials_' + randomBytes(6).toString('hex');
  const admin = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  const other = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: name, ssl: false });
  try {
    await other.connect();
    const { rows: [account] } = await db.query<{ id: string }>(
      "INSERT INTO account (email, name, password, username) VALUES ('p@example.test','P',$1,'p-dev') RETURNING id", [await hashPassword('test-only-passphrase')]);
    const { rows: [space] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1,'W') RETURNING id", [account.id]);
    await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [space.id]);
    const code = await newPairing(db, space.id, account.id, await createSession(db, account.id), { password: 'test-only-passphrase' });
    assert(code && code !== 'limit');
    const device = await pairDevice(db, code.code, 'PC');
    assert(device && device !== 'limit');

    await db.query("UPDATE account SET password = 'fixture'");

    let candidate = device.token;
    for (let round = 0; round < 3; round++) {
      await db.query("UPDATE device SET token_issued_at = clock_timestamp() - interval '8 days'");
      const current: string = candidate;
      const proposals = [0, 1, 2, 3].map(() => randomBytes(32).toString('base64url'));
      const [results, beats] = await Promise.all([
        Promise.all(proposals.map(next => rotateDeviceToken(db, current, next))),
        Promise.all(Array.from({ length: 12 }, () => heartbeat(db, current)))
      ]);
      assert.equal(results.filter(item => typeof item === 'object' && item.applied).length, 1, JSON.stringify(results));
      assert.ok(beats.every(Boolean), 'quem usa o token anterior não é recusado durante a troca');
      candidate = proposals[results.findIndex(item => typeof item === 'object' && item.applied)];
      assert.equal((await db.query<{ token_hash: string }>('SELECT token_hash FROM device')).rows[0].token_hash, hashToken(candidate));
    }

    await db.query("UPDATE device_retired_token SET accept_until = clock_timestamp() - interval '1 second'");
    const reuse = await Promise.all(Array.from({ length: 4 }, () => revokeReusedToken(db, device.token)));
    assert.equal(reuse.filter(Boolean).length, 1);
    assert.equal((await db.query('SELECT 1 FROM security_alert')).rows.length, 1);
    assert.equal(await heartbeat(db, candidate), false);

    // Regravação do hash antigo esperando a troca de senha que está por confirmar: a nova senha prevalece.
    await other.query('BEGIN');
    await other.query("UPDATE account SET password = 'trocada' WHERE id = $1", [account.id]);
    const upgrade = upgradePassword(db, account.id, 'senha-antiga-sintetica', 'fixture');
    await new Promise(done => setTimeout(done, 500));
    await other.query('COMMIT');
    assert.equal(await upgrade, undefined);
    assert.equal((await db.query<{ password: string }>('SELECT password FROM account')).rows[0].password, 'trocada');

    // Doze tentativas erradas ao mesmo tempo: só cinco chegam a calcular.
    await db.query('UPDATE account SET password = $1', [await hashPassword('test-only-passphrase')]);
    const tries = await Promise.all(Array.from({ length: 12 }, () => checkPassword(db, account.id, 'senha-errada-123')));
    assert.equal(tries.filter(item => item === 'bad').length, 5);
    assert.equal(tries.filter(item => item === 'limited').length, 7);
  } finally {
    await other.end().catch(() => {});
    await db.close().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await admin.end().catch(() => {});
  }
});
