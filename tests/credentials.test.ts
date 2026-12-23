import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { AgentSessions } from '../apps/web/src/agent-sessions.ts';
import { createSession, hashPassword } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import {
  base32Decode, checkFactor, confirmTwoFactor, isRecoveryShape, regenerateRecovery, startTwoFactor, totpCode, twoFactorState, boxOf
} from '../apps/web/src/two-factor.ts';

// Códigos de recuperação e releitura do pedido pendente do Bridge. Dados sintéticos, banco temporário.
async function account(db: Database) {
  const { rows: [row] } = await db.query<{ id: string }>(
    "INSERT INTO account (email, name, password, username) VALUES ('c@example.test','C',$1,'c-dev') RETURNING id", [await hashPassword('test-only-passphrase')]);
  return row.id;
}

test('códigos de recuperação: 80 bits novos, antigos valem com aviso, gerar novos exige o segundo fator', async () => {
  const db = await openDatabase();
  try {
    const id = await account(db);
    const session = await createSession(db, id);
    const started = await startTwoFactor(db, id, session, 'c-dev');
    assert(started.ok);
    const at = Date.now();
    const enabled = await confirmTwoFactor(db, id, session, totpCode(started.secret, at), at);
    assert(enabled.ok);
    assert.equal(enabled.codes.length, 8);
    for (const code of enabled.codes) {
      assert.match(code, /^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
      assert.equal(base32Decode(code).length * 8, 80);
      assert.equal(isRecoveryShape(code.toLowerCase().replaceAll('-', ' ')), true);
    }
    const stored = await db.query<{ salt: string; hash: string; bits: number }>('SELECT salt, hash, bits FROM account_recovery_code');
    assert.ok(stored.rows.every(row => row.bits === 80 && /^[0-9a-f]{64}$/.test(row.hash)));
    assert.equal((await twoFactorState(db, id)).recoveryWeak, false);
    for (const bad of ['A'.repeat(11), 'A'.repeat(15), 'A'.repeat(17), 'A1'.repeat(8)]) assert.equal(isRecoveryShape(bad), false, bad);

    // Um código do formato antigo, como ficaria gravado antes da migração (bits fica no padrão 50).
    const salt = randomBytes(16).toString('hex');
    await db.query('INSERT INTO account_recovery_code (account_id, salt, hash) VALUES ($1,$2,$3)',
      [id, salt, createHash('sha256').update(`${salt}:ABCDEFGHIJ`).digest('hex')]);
    assert.equal((await twoFactorState(db, id)).recoveryWeak, true);
    assert.equal(await db.transaction(tx => checkFactor(boxOf(db), tx, id, 'abcde-fghij')), 'ok');
    assert.equal((await twoFactorState(db, id)).recoveryWeak, false, 'código usado não conta');

    assert.deepEqual(await regenerateRecovery(db, id, session, '000000', at), { ok: false, reason: 'code' });
    assert.deepEqual(await regenerateRecovery(db, id, 'sessao-falsa', enabled.codes[0]), { ok: false, reason: 'session' });
    const renewed = await regenerateRecovery(db, id, session, enabled.codes[0]);
    assert(renewed.ok);
    assert.equal(await db.transaction(tx => checkFactor(boxOf(db), tx, id, enabled.codes[1])), 'bad', 'os anteriores deixam de valer');
    assert.equal(await db.transaction(tx => checkFactor(boxOf(db), tx, id, renewed.codes[1])), 'ok');
  } finally { await db.close(); }
});

// Item do relatório: o pedido pendente pode ser lido mais de uma vez. Só quem tem o token do computador lê; o que autoriza o envio ao
// modelo é a concessão, de uso único, e a primeira concessão tira o pedido da fila. A releitura é necessária para o Bridge que reinicia.
test('pedido pendente pode ser relido, mas só uma concessão e um despacho existem, e depois dela não há releitura', async () => {
  const db = await openDatabase();
  try {
    const owner = await account(db);
    const { rows: [space] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1,'W') RETURNING id", [owner]);
    await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [space.id]);
    const { rows: [device] } = await db.query<{ id: string }>(
      "INSERT INTO device (workspace_id, name, token_hash) VALUES ($1,'PC','fixture') RETURNING id", [space.id]);
    const agents = new AgentSessions(db);
    assert.equal(agents.advertise(device.id, 'fixture-local', owner), true);
    const id = await agents.create(owner, space.id, device.id, 'fixture-local', 'texto sintético');
    assert(id);
    const first = await agents.next(device.id, 'fixture-local');
    assert.equal(first?.id, id);
    assert.deepEqual(await agents.next(device.id, 'fixture-local'), first);
    const grants = await Promise.all([0, 1].map(() => agents.issueDispatchGrant(id, device.id, 'agent.text.generate', 'fixture-local')));
    const issued = grants.filter(Boolean);
    assert.equal(issued.length, 1);
    assert.equal(await agents.next(device.id, 'fixture-local'), undefined);
    const consume = () => agents.consumeDispatchGrant(id, device.id, 'agent.text.generate', 'fixture-local', issued[0]!.token);
    assert.equal(await consume(), true);
    assert.equal(await consume(), false);
  } finally { await db.close(); }
});
