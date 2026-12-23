import { acceptInvite, createInvite, revokeAccess } from '../apps/web/src/collaboration.ts';
import { startDirect, sendDirect } from '../apps/web/src/direct.ts';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { openStream } from '../apps/web/src/live.ts';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { hashToken, hashPassword } from '../apps/web/src/auth.ts';
import { insertAccount } from '../apps/web/src/identity.ts';
import { orderedMigrations, prepareMigration } from '../apps/web/src/migration-plan.ts';
import { createChannel, sendChannelMessage } from '../apps/web/src/messages.ts';
import { createProject, createProjectTask, updateProjectTask } from '../apps/web/src/projects.ts';
import { sendChannelReply } from '../apps/web/src/threads.ts';
import { PsqlConnection } from './postgres-psql.ts';

// CRITICAL-10: revocation versus writes in conventional PostgreSQL, with real independent backends.
// Opt-in: TALKBYTE_PG_PSQL is the command that opens psql on a DISPOSABLE database, for example
//   TALKBYTE_PG_PSQL="psql -h /tmp/talkbyte-pg -U postgres -d talkbyte_test"
//   TALKBYTE_PG_PSQL="docker exec -i talkbyte-pg psql -U postgres -d talkbyte_test"
const command = process.env.TALKBYTE_PG_PSQL?.trim().split(/\s+/);
const skip = command ? false : 'defina TALKBYTE_PG_PSQL para executar contra PostgreSQL descartável';
const domain = '@concurrency.test';

type Fixture = Awaited<ReturnType<typeof seed>>;
type Write = {
  name: string;
  revocations: string[];
  role?: 'administrator';
  effect: (db: PsqlConnection, f: Fixture) => Promise<string>;
  prepare: (db: PsqlConnection, f: Fixture) => Promise<(writer: PsqlConnection) => Promise<boolean>>;
};
type Revocation = { sql: string; params: (f: Fixture) => unknown[] };

const revocations: Record<string, Revocation> = {
  // Same statement as POST /access/revoke-member in server.ts.
  remove: {
    sql: `DELETE FROM membership USING workspace
      WHERE membership.workspace_id = workspace.id AND workspace.id = $1
        AND workspace.owner_id = $2 AND membership.account_id = $3`,
    params: f => [f.workspace, f.owner, f.member]
  },
  demote: {
    sql: "UPDATE membership SET role = 'guest' WHERE workspace_id = $1 AND account_id = $2",
    params: f => [f.workspace, f.member]
  },
  downgrade: {
    sql: "UPDATE membership SET role = 'member' WHERE workspace_id = $1 AND account_id = $2",
    params: f => [f.workspace, f.member]
  },
  logout: { sql: 'DELETE FROM session WHERE token_hash = $1', params: f => [hashToken(f.token)] }
};

// Same steps as migrate() in database.ts; psql returns text, so versions are compared as text.
async function migrate(db: PsqlConnection) {
  await db.transaction(async tx => {
    await tx.exec(prepareMigration);
    const { rows } = await tx.query<{ version: string }>('SELECT version::text AS version FROM talkbyte_migration');
    const applied = new Set(rows.map(row => row.version));
    for (const { version, sql } of orderedMigrations) {
      if (applied.has(String(version))) continue;
      await tx.exec(sql);
      await tx.query('INSERT INTO talkbyte_migration (version) VALUES ($1)', [version]);
    }
  });
}

async function count(db: PsqlConnection, sql: string, params: unknown[]) {
  const { rows: [row] } = await db.query<{ total: string }>(sql, params);
  return row.total;
}

const directCount = (db: PsqlConnection, f: Fixture) => count(db, `
  SELECT count(*)::text AS total FROM direct_message m JOIN direct_conversation c
  ON c.id=m.conversation_id WHERE c.workspace_id=$1`, [f.workspace]);

const writes: Write[] = [
  {
    name: 'criação de canal',
    role: 'administrator',
    revocations: ['remove', 'downgrade', 'logout'],
    effect: (db, f) => count(db, 'SELECT count(*)::text AS total FROM channel WHERE workspace_id=$1', [f.workspace]),
    prepare: async (_, f) => {
      const name = randomUUID();
      return async writer => Boolean(await createChannel(writer, f.workspace, f.member, f.token, name));
    }
  },
  {
    name: 'abertura de conversa',
    revocations: ['logout', 'remove', 'demote'],
    effect: (db, f) => count(db, 'SELECT count(*)::text AS total FROM direct_conversation WHERE workspace_id=$1', [f.workspace]),
    prepare: async (db, f) => {
      // A fresh peer makes every successful start observable even with ON CONFLICT.
      const { rows: [peer] } = await db.query<{ id: string }>(
        "INSERT INTO account(email,name,password) VALUES ($1,'peer','fixture') RETURNING id", [randomUUID() + domain]);
      await db.query("INSERT INTO membership(workspace_id,account_id,role) VALUES ($1,$2,'member')", [f.workspace, peer.id]);
      return async writer => Boolean(await startDirect(writer, f.workspace, f.member, f.token, peer.id));
    }
  },
  {
    name: 'mensagem direta do membro',
    revocations: ['logout', 'remove', 'demote'],
    effect: directCount,
    prepare: async (_, f) => writer => sendDirect(writer, f.workspace, f.member, f.token, f.direct, 'member')
  },
  {
    name: 'mensagem direta para membro',
    revocations: ['remove', 'demote'],
    effect: directCount,
    prepare: async (_, f) => writer => sendDirect(writer, f.workspace, f.owner, f.ownerToken, f.direct, 'owner')
  },
  {
    name: 'resposta em thread',
    revocations: ['remove', 'demote', 'logout'],
    effect: (db, f) => count(db, 'SELECT count(*)::text AS total FROM channel_reply WHERE author_id = $1', [f.member]),
    prepare: async (_, f) => writer => sendChannelReply(writer, f.workspace, f.member, f.token, f.channel, f.parent, 'reply')
  },
  {
    name: 'mensagem no canal',
    revocations: ['remove', 'demote', 'logout'],
    effect: (db, f) => count(db, 'SELECT count(*)::text AS total FROM message WHERE author_id = $1', [f.member]),
    prepare: async (_, f) => writer => sendChannelMessage(writer, f.workspace, f.member, f.token, f.channel, 'message')
  },
  {
    name: 'criação de Project',
    revocations: ['remove', 'demote'],
    effect: (db, f) => count(db, 'SELECT count(*)::text AS total FROM project WHERE workspace_id = $1', [f.workspace]),
    prepare: async (_, f) => async writer => Boolean(await createProject(writer, f.workspace, f.member, 'project'))
  },
  {
    name: 'criação de tarefa',
    revocations: ['remove', 'demote'],
    effect: (db, f) => count(db, 'SELECT count(*)::text AS total FROM project_task WHERE project_id = $1', [f.project]),
    prepare: async (_, f) => writer => createProjectTask(writer, f.workspace, f.member, f.project, 'task')
  },
  {
    name: 'atualização de tarefa',
    revocations: ['remove', 'demote'],
    effect: (db, f) => count(db, "SELECT COALESCE(completed_at::text, 'aberta') AS total FROM project_task WHERE id = $1", [f.task]),
    prepare: async (db, f) => {
      const open = await count(db, "SELECT (completed_at IS NULL)::text AS total FROM project_task WHERE id = $1", [f.task]);
      return writer => updateProjectTask(writer, f.workspace, f.member, f.project, f.task, open === 'true');
    }
  }
];

async function seed(db: PsqlConnection) {
  const suffix = randomUUID().slice(0, 8);
  const account = async (role: string) => (await db.query<{ id: string }>(
    "INSERT INTO account (email, name, password) VALUES ($1, $2, 'fixture') RETURNING id",
    [`${role}-${suffix}${domain}`, role]
  )).rows[0].id;
  const [owner, member, guest, outsider] = [await account('owner'), await account('member'), await account('guest'), await account('outsider')];
  const space = async (id: string) => {
    const { rows: [row] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1, 'Fixture') RETURNING id", [id]);
    await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [row.id]);
    const { rows: [channel] } = await db.query<{ id: string }>("INSERT INTO channel (workspace_id, name) VALUES ($1, 'geral') RETURNING id", [row.id]);
    const { rows: [parent] } = await db.query<{ id: string }>(
      "INSERT INTO message (channel_id, author_id, body) VALUES ($1, $2, 'root') RETURNING id::text", [channel.id, id]);
    const { rows: [project] } = await db.query<{ id: string }>("INSERT INTO project (workspace_id, title) VALUES ($1, 'Fixture') RETURNING id", [row.id]);
    const { rows: [task] } = await db.query<{ id: string }>("INSERT INTO project_task (project_id, title) VALUES ($1, 'Fixture') RETURNING id", [project.id]);
    return { workspace: row.id, channel: channel.id, parent: parent.id, project: project.id, task: task.id };
  };
  const first = await space(owner);
  const second = await space(outsider);
  await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1, $2, 'guest')", [first.workspace, guest]);
  const token = randomBytes(32).toString('base64url');
  const guestToken = randomBytes(32).toString('base64url');
  await db.query('INSERT INTO session (token_hash, account_id) VALUES ($1, $2)', [hashToken(guestToken), guest]);
  const ownerToken = randomBytes(32).toString('base64url');
  await db.query('INSERT INTO session(token_hash, account_id) VALUES ($1,$2)', [hashToken(ownerToken), owner]);
  const { rows: [pair] } = await db.query<{ id: string }>(`
    INSERT INTO direct_conversation(workspace_id,first_id,second_id)
    VALUES ($1,LEAST($2::uuid,$3::uuid),GREATEST($2::uuid,$3::uuid)) RETURNING id
  `, [first.workspace, owner, member]);
  return { ...first, direct: pair.id, ownerToken, owner, member, guest, outsider, token, guestToken, second };
}

async function grant(db: PsqlConnection, f: Fixture, role: 'member' | 'administrator' = 'member') {
  await db.query(`INSERT INTO membership (workspace_id, account_id, role) VALUES ($1, $2, $3)
    ON CONFLICT (workspace_id, account_id) DO UPDATE SET role = EXCLUDED.role`, [f.workspace, f.member, role]);
  await db.query(`INSERT INTO session (token_hash, account_id) VALUES ($1, $2)
    ON CONFLICT (token_hash) DO NOTHING`, [hashToken(f.token), f.member]);
}

// Proves a real lock wait: the backend is waiting for a heavyweight lock held by `holder`.
async function waitForLock(observer: PsqlConnection, waiter: number, holder: number) {
  for (let attempt = 0; attempt < 250; attempt++) {
    const { rows: [row] } = await observer.query<{ wait: string | null; blockers: string }>(`
      SELECT wait_event_type AS wait, pg_blocking_pids(pid)::text AS blockers FROM pg_stat_activity WHERE pid = $1::int
    `, [waiter]);
    if (row?.wait === 'Lock' && row.blockers.replace(/[{}]/g, '').split(',').map(Number).includes(holder)) return row.blockers;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`backend ${waiter} não ficou bloqueado por ${holder}`);
}

async function withConnections(run: (c: { setup: PsqlConnection; writer: PsqlConnection; revoker: PsqlConnection; observer: PsqlConnection; f: Fixture }) => Promise<void>) {
  assert(command);
  const setup = await PsqlConnection.open(command);
  const [writer, revoker, observer] = [await PsqlConnection.open(command), await PsqlConnection.open(command), await PsqlConnection.open(command)];
  try {
    await migrate(setup);
    const foreign = await count(setup, 'SELECT count(*)::text AS total FROM account WHERE email NOT LIKE $1', [`%${domain}`]);
    assert.equal(foreign, '0', 'A base contém contas reais: use somente PostgreSQL descartável.');
    const f = await seed(setup);
    try {
      await run({ setup, writer, revoker, observer, f });
    } finally {
      // A failed assertion can leave a transaction open; end it before removing fixtures.
      writer.beforeCommit = undefined;
      for (const connection of [revoker, writer]) await connection.query('ROLLBACK');
      await setup.query('DELETE FROM account WHERE email LIKE $1', [`%${domain}`]);
    }
  } finally {
    for (const connection of [writer, revoker, observer, setup]) await connection.close();
  }
}

test('PostgreSQL: contas anteriores à 1006 recebem identidade privada e preservam vínculos', { skip }, async () => {
  const db = await PsqlConnection.open(command!);
  try {
    await db.query('BEGIN');
    // A transaction-local search path keeps the legacy schema independent of other tests.
    await db.exec('CREATE SCHEMA talkbyte_identity_test; SET LOCAL search_path TO talkbyte_identity_test');
    await db.exec(prepareMigration);
    const owner = randomUUID();
    for (const { version, sql } of orderedMigrations) {
      if (version === 1006) {
        await db.query(`INSERT INTO account(id,email,name,password) VALUES
          ($1,'one@concurrency.test','Mesmo nome','fixture'),
          (gen_random_uuid(),'two@concurrency.test','Mesmo nome','fixture')`, [owner]);
        await db.query("INSERT INTO workspace(owner_id,name) VALUES ($1,'Fixture')", [owner]);
        await db.query("INSERT INTO session(token_hash,account_id) VALUES ('fixture',$1)", [owner]);
      }
      await db.exec(sql);
      await db.query('INSERT INTO talkbyte_migration(version) VALUES ($1)', [version]);
    }
    assert.equal(await count(db, 'SELECT count(*) AS total FROM talkbyte_migration WHERE version=1007', []), '1');
    assert.equal(await count(db, `SELECT count(*) AS total FROM workspace w JOIN account a ON a.id=w.owner_id
      WHERE a.id=$1 AND a.email='one@concurrency.test' AND a.password='fixture'`, [owner]), '1');
    const { rows } = await db.query<{ username: string; public_code: string }>(`
      SELECT username, public_code FROM account WHERE NOT discoverable AND name='Mesmo nome'`);
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.match(row.username, /^[a-z][a-z0-9_-]{2,29}$/);
      assert.match(row.public_code, /^[A-Z0-9]{11}$/);
    }
    assert.notEqual(rows[0].username, rows[1].username);
    assert.notEqual(rows[0].public_code, rows[1].public_code);
    assert.equal(await count(db, `SELECT count(*) AS total FROM session s JOIN workspace w
      ON w.id=s.active_workspace WHERE w.owner_id=$1 AND s.account_id=$1`, [owner]), '1');
    await db.query("INSERT INTO workspace(owner_id,name) VALUES ($1,'Second')", [owner]);
    assert.equal(await count(db, "SELECT count(*) AS total FROM workspace_access WHERE account_id=$1 AND role='owner'", [owner]), '2');
    assert.equal(await count(db, 'SELECT count(*) AS total FROM talkbyte_migration WHERE version=1008', []), '1');
  } finally {
    // Closing this connection rolls back all DDL and the synthetic accounts.
    await db.close();
  }
});

for (const [name, competing] of [['mesmonome', 'ＭＥＳＭＯＮＯＭＥ'], ['robo', 'r0bo']])
test(`PostgreSQL: dois cadastros simultâneos disputam ${name} e ${competing}`, { skip }, async () => {
  await withConnections(async ({ writer, revoker: contender, observer }) => {
    await writer.query('BEGIN');
    const winner = await insertAccount(writer, 'winner' + domain, 'Equipe', 'fixture', name, false);
    const pending = contender.transaction(tx =>
      insertAccount(tx, 'contender' + domain, 'Equipe', 'fixture', competing, false));
    pending.catch(() => undefined);
    try {
      await waitForLock(observer, contender.pid, writer.pid);
    } finally {
      await writer.query('COMMIT');
    }
    await assert.rejects(pending, { code: '23505' });
    const { rows } = await observer.query('SELECT id,username FROM account WHERE email IN ($1,$2)',
      ['winner' + domain, 'contender' + domain]);
    assert.deepEqual(rows, [{ id: winner, username: name }]);
  });
});

for (const isolation of ['READ COMMITTED', 'REPEATABLE READ'])
test(`PostgreSQL: revogação antes da escrita rejeita a gravação pendente em ${isolation}`, { skip }, async (t: TestContext) => {
  await withConnections(async ({ setup, writer, revoker, observer, f }) => {
    if (isolation === 'REPEATABLE READ') await writer.query('SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    else await writer.query('SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL READ COMMITTED');
    for (const write of writes) for (const kind of write.revocations) {
      const revocation = revocations[kind];
      await grant(setup, f, write.role);
      const before = await write.effect(setup, f);
      const run = await write.prepare(setup, f);
      await revoker.query('BEGIN');
      assert.equal((await revoker.query(revocation.sql, revocation.params(f))).affectedRows, 1);
      const pending = run(writer);
      pending.catch(() => undefined);
      let blockers: string;
      try {
        blockers = await waitForLock(observer, writer.pid, revoker.pid);
      } finally {
        await revoker.query('COMMIT');
      }
      assert.equal(await pending, false, `${write.name} aceita após ${kind}`);
      assert.equal(await write.effect(setup, f), before, `${write.name} gravou após ${kind}`);
      t.diagnostic(`${write.name} / ${kind}: escrita esperou ${blockers}, revogação confirmada primeiro, gravação rejeitada`);
    }
  });
});

test('PostgreSQL: escrita antes da revogação conclui e a revogação espera o commit', { skip }, async (t: TestContext) => {
  await withConnections(async ({ setup, writer, revoker, observer, f }) => {
    for (const write of writes) for (const kind of write.revocations) {
      const revocation = revocations[kind];
      await grant(setup, f, write.role);
      const before = await write.effect(setup, f);
      const run = await write.prepare(setup, f);
      let release!: () => void;
      let reached!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const atCommit = new Promise<void>(resolve => { reached = resolve; });
      writer.beforeCommit = async () => { reached(); await gate; };
      const pending = run(writer);
      let blockers: string;
      let revoking: ReturnType<PsqlConnection['query']>;
      try {
        await Promise.race([atCommit, pending.then(() => assert.fail('transação sem barreira'))]);
        await revoker.query('BEGIN');
        revoking = revoker.query(revocation.sql, revocation.params(f));
        revoking.catch(() => undefined);
        blockers = await waitForLock(observer, revoker.pid, writer.pid);
      } finally {
        release();
      }
      try {
        assert.equal(await pending, true, `${write.name} rejeitada antes de ${kind}`);
      } finally {
        writer.beforeCommit = undefined;
      }
      assert.equal((await revoking).affectedRows, 1);
      await revoker.query('COMMIT');
      assert.notEqual(await write.effect(setup, f), before);
      const after = await write.effect(setup, f);
      assert.equal(await (await write.prepare(setup, f))(writer), false, `${write.name} aceita depois de ${kind}`);
      assert.equal(await write.effect(setup, f), after);
      t.diagnostic(`${write.name} / ${kind}: revogação esperou ${blockers}, escrita confirmada antes, nova escrita rejeitada`);
    }
  });
});

test('PostgreSQL: isolamento entre workspaces, convidados e membros removidos', { skip }, async () => {
  await withConnections(async ({ setup, writer, f }) => {
    await grant(setup, f);
    const other = f.second;
    const denied: [string, () => Promise<unknown>][] = [
      ['canal com sessão alheia', () => createChannel(writer, f.workspace, f.owner, f.token, 'blocked')],
      ['canal em outro workspace', () => createChannel(writer, other.workspace, f.owner, f.ownerToken, 'blocked')],
      ['conversa com sessão alheia', () => startDirect(writer, f.workspace, f.member, f.ownerToken, f.owner)],
      ['envio com sessão alheia', () => sendDirect(writer, f.workspace, f.member, f.ownerToken, f.direct, 'x')],
      ['envio em outro workspace', () => sendDirect(writer, other.workspace, f.member, f.token, f.direct, 'x')],
      ['resposta em outro workspace', () => sendChannelReply(writer, other.workspace, f.member, f.token, other.channel, other.parent, 'x')],
      ['resposta com workspace trocado', () => sendChannelReply(writer, f.workspace, f.member, f.token, other.channel, other.parent, 'x')],
      ['sessão alheia no canal', () => sendChannelMessage(writer, f.workspace, f.member, f.guestToken, f.channel, 'x')],
      ['mensagem em outro workspace', () => sendChannelMessage(writer, f.workspace, f.member, f.token, other.channel, 'x')],
      ['Project em outro workspace', () => createProject(writer, other.workspace, f.member, 'x')],
      ['tarefa em Project alheio', () => createProjectTask(writer, f.workspace, f.member, other.project, 'x')],
      ['tarefa alheia', () => updateProjectTask(writer, f.workspace, f.member, f.project, other.task, true)],
      ['convidado responde', () => sendChannelReply(writer, f.workspace, f.guest, f.guestToken, f.channel, f.parent, 'x')],
      ['convidado cria Project', () => createProject(writer, f.workspace, f.guest, 'x')],
      ['convidado cria tarefa', () => createProjectTask(writer, f.workspace, f.guest, f.project, 'x')],
      ['externo envia mensagem', () => sendChannelMessage(writer, f.workspace, f.outsider, f.token, f.channel, 'x')]
    ];
    for (const [name, run] of denied) assert(!await run(), name);
    await setup.query('DELETE FROM membership WHERE workspace_id = $1 AND account_id = $2', [f.workspace, f.member]);
    assert.equal(await sendChannelReply(writer, f.workspace, f.member, f.token, f.channel, f.parent, 'x'), false);
    assert.equal(await sendChannelMessage(writer, f.workspace, f.member, f.token, f.channel, 'x'), false);
    assert.equal(await createProject(writer, f.workspace, f.member, 'x'), undefined);
    assert.equal(await updateProjectTask(writer, f.workspace, f.member, f.project, f.task, true), false);
    const written = await count(setup, `SELECT (
      (SELECT count(*) FROM direct_message WHERE body = 'x') +
      (SELECT count(*) FROM channel_reply WHERE body = 'x') + (SELECT count(*) FROM message WHERE body = 'x')
      + (SELECT count(*) FROM project WHERE title = 'x') + (SELECT count(*) FROM project_task WHERE title = 'x'))::text AS total`, []);
    assert.equal(written, '0');
  });
});

// Capture the initial SSE batch from the real channel reader, then disconnect
// before its polling timer. Each subsequent batch resumes at the last frame ID.
async function batch(db: PsqlConnection, f: Fixture, cursor: string) {
  let frames = '';
  const response = Object.assign(new EventEmitter(), {
    writeHead() {},
    write(chunk: string) { frames += chunk; return true; }
  });
  try {
    assert(await openStream(db, response as unknown as ServerResponse, f.token, f.workspace, f.channel, cursor));
    return Array.from(frames.matchAll(/^id: (\d+)$/gm), match => match[1]);
  } finally {
    response.emit('close');
  }
}

test('PostgreSQL: controle sem trava perde o ID menor ao retomar o SSE de canal', { skip }, async t => {
  await withConnections(async ({ setup, writer, revoker: second, observer, f }) => {
    await grant(setup, f);
    // Negative control: bypass the channel lock only in this synthetic fixture.
    const insert = async (db: PsqlConnection, body: string) => (await db.query<{ id: string }>(
      'INSERT INTO message(channel_id, author_id, body) VALUES ($1, $2, $3) RETURNING id::text',
      [f.channel, f.member, body])).rows[0].id;
    await writer.query('BEGIN');
    const low = await insert(writer, 'first');
    const high = await insert(second, 'second');
    assert(BigInt(low) < BigInt(high));
    const delivered = await batch(observer, f, f.parent);
    assert.deepEqual(delivered, [high]);
    await writer.query('COMMIT');
    assert.deepEqual(await batch(observer, f, delivered[0]), []);
    assert.deepEqual(await batch(observer, f, f.parent), [low, high]);
    t.diagnostic(`sem trava: ID ${high} entregue antes do commit de ${low}, retomada vazia`);
  });
});

test('PostgreSQL: duas escritas no canal preservam a ordem de commit e o cursor SSE', { skip }, async t => {
  await withConnections(async ({ setup, writer, revoker: second, observer, f }) => {
    await grant(setup, f);
    assert.notEqual(writer.pid, second.pid);
    const inserted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    writer.beforeCommit = async () => { inserted.resolve(); await release.promise; };
    const send = (db: PsqlConnection, body: string) => sendChannelMessage(db, f.workspace, f.member, f.token, f.channel, body);
    const first = send(writer, 'first');
    let next: Promise<boolean>;
    try {
      await Promise.race([inserted.promise, first.then(() => assert.fail('commit sem barreira'))]);
      next = send(second, 'second');
      next.catch(() => undefined);
      await waitForLock(observer, second.pid, writer.pid);
      assert.deepEqual(await batch(observer, f, f.parent), []);
    } finally {
      release.resolve();
      writer.beforeCommit = undefined;
      assert.equal(await first, true);
    }
    assert.equal(await next, true);
    const { rows } = await observer.query<{ id: string; body: string }>(
      'SELECT id::text, body FROM message WHERE channel_id = $1 AND id > $2 ORDER BY message.id', [f.channel, f.parent]);
    assert.deepEqual(rows.map(row => row.body), ['first', 'second']);
    const [low, high] = rows.map(row => row.id);
    assert(BigInt(low) < BigInt(high));
    assert.deepEqual(await batch(observer, f, f.parent), [low, high]);
    assert.deepEqual(await batch(observer, f, low), [high]);
    assert.deepEqual(await batch(observer, f, high), []);
    t.diagnostic(`backend ${second.pid} esperou ${writer.pid}, SSE entregou ${low}, ${high} em ordem`);
  });
});

async function messageId(db: PsqlConnection, channel: string, body: string) {
  const { rows } = await db.query<{ id: string }>(
    'SELECT id::text FROM message WHERE channel_id = $1 AND body = $2', [channel, body]);
  assert.equal(rows.length, 1);
  return rows[0].id;
}

test('PostgreSQL: rollback libera o escritor do mesmo canal sem publicar o ID revertido', { skip }, async t => {
  await withConnections(async ({ setup, writer, revoker: second, observer, f }) => {
    await grant(setup, f);
    const abort = new Error('rollback intencional');
    let discarded = '';
    let pending: Promise<boolean> | undefined;
    writer.beforeCommit = async () => {
      discarded = await messageId(writer, f.channel, 'discard');
      pending = sendChannelMessage(second, f.workspace, f.member, f.token, f.channel, 'kept');
      pending.catch(() => undefined);
      await waitForLock(observer, second.pid, writer.pid);
      assert.deepEqual(await batch(observer, f, f.parent), []);
      throw abort;
    };
    await assert.rejects(sendChannelMessage(writer, f.workspace, f.member, f.token, f.channel, 'discard'),
      error => error === abort);
    assert.equal(await pending, true);
    const kept = await messageId(observer, f.channel, 'kept');
    assert(BigInt(kept) > BigInt(discarded));
    assert.equal(await count(observer, 'SELECT count(*)::text AS total FROM message WHERE id = $1', [discarded]), '0');
    assert.deepEqual(await batch(observer, f, f.parent), [kept]);
    assert.deepEqual(await batch(observer, f, kept), []);
    t.diagnostic(`rollback de ${discarded} liberou ${second.pid}, SSE entregou somente ${kept}`);
  });
});

test('PostgreSQL: canais distintos do mesmo workspace confirmam escritas independentemente', { skip }, async t => {
  await withConnections(async ({ setup, writer, revoker: second, observer, f }) => {
    await grant(setup, f);
    assert.notEqual(writer.pid, second.pid);
    const { rows: [other] } = await setup.query<{ id: string }>(
      "INSERT INTO channel (workspace_id, name) VALUES ($1, 'outro') RETURNING id", [f.workspace]);
    const sibling = { ...f, channel: other.id };
    // A workspace-wide lock would prevent the nested commit. Bound that failure.
    await second.query("SET lock_timeout = '3s'");
    writer.beforeCommit = async () => {
      await messageId(writer, f.channel, 'first');
      assert(await sendChannelMessage(second, f.workspace, f.member, f.token, sibling.channel, 'second'));
      const id = await messageId(observer, sibling.channel, 'second');
      assert.deepEqual(await batch(observer, sibling, '0'), [id]);
      assert.deepEqual(await batch(observer, f, f.parent), []);
      t.diagnostic(`canal B confirmou ${id} enquanto a transação do canal A continuava aberta`);
    };
    assert(await sendChannelMessage(writer, f.workspace, f.member, f.token, f.channel, 'first'));
    const first = await messageId(observer, f.channel, 'first');
    const last = await messageId(observer, sibling.channel, 'second');
    assert(BigInt(first) < BigInt(last));
    assert.deepEqual(await batch(observer, f, f.parent), [first]);
    assert.deepEqual(await batch(observer, sibling, last), []);
  });
});

for (const target of ['canal', 'conversa direta'])
test(`PostgreSQL: sessão que expira na fila de ${target} não autoriza a escrita`, { skip }, async () => {
  await withConnections(async ({ setup, writer, revoker, observer, f }) => {
    await grant(setup, f);
    await revoker.query('BEGIN');
    if (target === 'canal') await revoker.query('SELECT id FROM channel WHERE id=$1 FOR UPDATE', [f.channel]);
    else await revoker.query('SELECT id FROM direct_conversation WHERE id=$1 FOR UPDATE', [f.direct]);
    await setup.query("UPDATE session SET expires_at=clock_timestamp()+interval '1 second' WHERE token_hash=$1", [hashToken(f.token)]);
    const pending = target === 'canal'
      ? sendChannelMessage(writer, f.workspace, f.member, f.token, f.channel, 'expired')
      : sendDirect(writer, f.workspace, f.member, f.token, f.direct, 'expired');
    pending.catch(() => undefined);
    try {
      await waitForLock(observer, writer.pid, revoker.pid);
      await observer.query('SELECT pg_sleep(1.05)');
    } finally {
      await revoker.query('COMMIT');
    }
    assert.equal(await pending, false);
    assert.equal(await directCount(setup, f), '0');
    assert.equal(await openStream(observer, {} as ServerResponse, f.token, f.workspace, f.channel, f.parent), false);
    assert.equal(await count(setup, 'SELECT count(*)::text AS total FROM message WHERE author_id=$1', [f.member]), '0');
  });
});

test('PostgreSQL: convite vencido na fila desfaz a associação e convite revogado não pode ser usado', { skip }, async () => {
  await withConnections(async ({ setup, writer, revoker, observer, f }) => {
    await setup.query('INSERT INTO session(token_hash,account_id) VALUES ($1,$2)', [hashToken(f.token), f.member]);
    // Convite de administrador exige a senha do dono (sintética).
    const proof = { password: 'test-only-passphrase' };
    await setup.query('UPDATE account SET password=$2 WHERE id=$1', [f.owner, await hashPassword(proof.password)]);
    assert.equal(await createInvite(setup, f.workspace, f.owner, f.token, 'administrator', null, proof), undefined);
    for (const mode of ['expire', 'revoke', 'logout']) {
      const code = await createInvite(setup, f.workspace, f.owner, f.ownerToken, 'administrator', null, proof);
      assert(code);
      const hash = hashToken(code);
      const { rows: [invite] } = await setup.query<{id: string}>('SELECT id FROM invitation WHERE token_hash=$1', [hash]);
      assert(!await acceptInvite(writer, f.member, f.ownerToken, code));
      assert(!await revokeAccess(writer, f.workspace, f.owner, f.token, 'invite', invite.id));
      if (mode === 'expire') {
        await setup.query("UPDATE invitation SET expires_at=clock_timestamp()+interval '1 second' WHERE id=$1", [invite.id]);
      }
      await revoker.query('BEGIN');
      if (mode === 'logout') await revoker.query('DELETE FROM session WHERE token_hash=$1', [hashToken(f.token)]);
      else await revoker.query('SELECT id FROM invitation WHERE id=$1 FOR UPDATE', [invite.id]);
      const pending = acceptInvite(writer, f.member, f.token, code);
      pending.catch(() => undefined);
      try {
        await waitForLock(observer, writer.pid, revoker.pid);
        if (mode === 'expire') await observer.query('SELECT pg_sleep(1.05)');
        if (mode === 'revoke') await revoker.query('UPDATE invitation SET revoked_at=clock_timestamp() WHERE id=$1', [invite.id]);
      } finally {
        await revoker.query('COMMIT');
      }
      assert.equal(await pending, undefined);
      assert.equal(await count(setup, 'SELECT count(*)::text AS total FROM membership WHERE account_id=$1', [f.member]), '0');
      assert.equal(await count(setup, 'SELECT count(*)::text AS total FROM invitation WHERE id=$1 AND used_at IS NOT NULL', [invite.id]), '0');
    }
    await grant(setup, f);
    assert(!await revokeAccess(writer, f.workspace, f.owner, f.token, 'member', f.member));
    assert(!await revokeAccess(writer, f.workspace, f.member, f.token, 'member', f.guest));
    assert(await revokeAccess(writer, f.workspace, f.owner, f.ownerToken, 'member', f.member));
  });
});

test('PostgreSQL: dois participantes disputam o mesmo convite de uso único', { skip }, async () => {
  await withConnections(async ({ setup, writer, revoker, f }) => {
    const invite = await createInvite(setup, f.workspace, f.owner, f.ownerToken, 'member');
    assert(invite);
    const otherToken = randomBytes(32).toString('base64url');
    await setup.query('INSERT INTO session(token_hash,account_id) VALUES ($1,$2),($3,$4)',
      [hashToken(f.token), f.member, hashToken(otherToken), f.outsider]);
    const results = await Promise.all([
      acceptInvite(writer, f.member, f.token, invite),
      acceptInvite(revoker, f.outsider, otherToken, invite)
    ]);
    assert.deepEqual(results.filter(Boolean), [f.workspace]);
    assert.equal(await count(setup, 'SELECT count(*) AS total FROM membership WHERE workspace_id=$1 AND account_id IN ($2,$3)',
      [f.workspace, f.member, f.outsider]), '1');
  });
});
