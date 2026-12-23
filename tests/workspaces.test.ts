import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSession, getViewer, listAccess } from '../apps/web/src/auth.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { insertWorkspace, selectWorkspace } from '../apps/web/src/workspaces.ts';

test('1008: vários espaços, preferência persistente e seleção isolada por sessão', async () => {
  const path = await mkdtemp(join(tmpdir(), 'tb-spaces-'));
  let db = await openDatabase(path);
  try {
    const { rows: [me, peer] } = await db.query<{id: string}>(`INSERT INTO account(name,email,password)
      VALUES ('A','a@example.test','fixture'),('B','b@example.test','fixture') RETURNING id`);
    const first = await db.transaction(tx => insertWorkspace(tx, me.id, 'Primeira'));
    const client = await db.transaction(tx => insertWorkspace(tx, peer.id, 'Cliente'));
    const team = await db.transaction(tx => insertWorkspace(tx, peer.id, 'Equipe'));
    const a = await createSession(db, me.id);
    const b = await createSession(db, me.id);
    assert.equal(await selectWorkspace(db, me.id, a, { select: client }), undefined);
    assert.equal(await selectWorkspace(db, me.id, a, { create: ' ' }), undefined);
    await assert.rejects(db.query("INSERT INTO membership VALUES ($1,$2,'member')",[first,me.id]), { code: '23514' });
    await db.query("INSERT INTO membership VALUES ($1,$3,'guest'),($2,$3,'member')", [client, team, me.id]);
    const second = await selectWorkspace(db, me.id, a, { create: 'A segunda' });
    assert.ok(second);
    assert.equal((await getViewer(db, a))?.active?.workspace_id, second);
    assert.equal((await getViewer(db, b))?.active?.workspace_id, first);
    assert.equal((await listAccess(db, me.id)).length, 4);
    assert.equal(await selectWorkspace(db, me.id, a, { select: client }), client);
    await db.close();
    db = await openDatabase(path);
    assert.equal((await getViewer(db, a))?.active?.role, 'guest');
    assert.equal((await getViewer(db, b))?.active?.workspace_id, first);
    assert.equal((await getViewer(db, await createSession(db, me.id)))?.active?.workspace_id, client);
    await db.query('DELETE FROM membership WHERE workspace_id=$1', [client]);
    assert.equal((await getViewer(db, a))?.active, undefined);
    assert.equal((await getViewer(db, await createSession(db, me.id)))?.active, undefined);
    assert.deepEqual((await db.query('SELECT name FROM channel WHERE workspace_id=$1', [second])).rows, [{name:'geral'}]);
  } finally {
    await db.close();
    await rm(path, { recursive: true, force: true });
  }
});
