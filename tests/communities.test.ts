import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { createSession } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { insertWorkspace } from '../apps/web/src/workspaces.ts';
import {
  CommunityError, containsLink, createCommunity, createRoom, decideReport, history, joinCommunity, leaveCommunity,
  listCommunities, listMembers, moderate, moderationQueue, myReports, readable, removeMessage, reportCommunity,
  sendCommunityMessage, setBlock
} from '../apps/web/src/communities.ts';

// Synthetic accounts and messages only.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };

async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}

async function postgres(): Promise<Opened> {
  const name = 'community_' + randomBytes(6).toString('hex');
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => {
    await db.close();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  } };
}

async function person(db: Database, name: string, ageMinutes = 120) {
  const { rows: [row] } = await db.query<{ id: string }>(`INSERT INTO account (name, email, password, registered_at)
    VALUES ($1, $2, 'fixture', clock_timestamp() - make_interval(mins => $3::int)) RETURNING id`,
  [name, `${name.toLowerCase()}-${randomBytes(3).toString('hex')}@example.test`, ageMinutes]);
  return { id: row.id, token: await createSession(db, row.id) };
}

const input = (name: string, visibility = 'public') => ({
  name, description: 'Superinteligência, AGI e programação', topic: 'SI e AGI', language: 'geral', locale: 'português', visibility
});

async function rejects(promise: Promise<unknown>, status: number) {
  await assert.rejects(promise, (error: unknown) => error instanceof CommunityError && error.status === status);
}

function suite(label: string, open: () => Promise<Opened>, skip = false) {
  test(`${label}: 1016 cria tabelas vazias, criação atômica, catálogo e limite de salas`, { skip }, async () => {
    const { db, close } = await open();
    try {
      for (const table of ['community', 'community_member', 'community_room', 'community_message', 'community_report', 'account_block']) {
        assert.equal((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0);
      }
      const owner = await person(db, 'Dona');
      const other = await person(db, 'Outro');
      // Fail the #geral insert: the community and owner row must roll back too.
      await db.exec(`CREATE FUNCTION fail_room() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic'; END $$;
        CREATE TRIGGER fail_room BEFORE INSERT ON community_room FOR EACH ROW EXECUTE FUNCTION fail_room();`);
      await assert.rejects(createCommunity(db, owner.id, owner.token, input('Dev com SI')));
      assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM community')).rows[0].n, 0);
      assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM community_member')).rows[0].n, 0);
      await db.exec('DROP TRIGGER fail_room ON community_room; DROP FUNCTION fail_room();');

      const id = await createCommunity(db, owner.id, owner.token, input('Dev com SI'));
      assert.equal((await db.query<{ slug: string }>('SELECT slug FROM community WHERE id=$1', [id])).rows[0].slug, 'dev-com-si');
      await rejects(createCommunity(db, other.id, other.token, input('Dev com SI')), 409);
      await rejects(createCommunity(db, other.id, 'x'.repeat(43), input('Outra')), 403);
      await rejects(createCommunity(db, other.id, other.token, { ...input('Ok'), visibility: 'secret' }), 400);
      const found = await listCommunities(db, other.id, { q: '', topic: 'si e agi', language: 'GERAL', locale: 'Português', page: 1 });
      assert.deepEqual(found.items.map(item => item.name), ['Dev com SI']);
      assert.equal((await listCommunities(db, other.id, { q: '%', topic: '', language: '', locale: '', page: 1 })).items.length, 0);
      assert.equal((await listCommunities(db, other.id, { q: '', topic: '', language: 'rust', locale: '', page: 1 })).items.length, 0);

      for (let index = 2; index <= 19; index++) await createRoom(db, owner.id, owner.token, id, `sala-${index}`);
      await rejects(createRoom(db, other.id, other.token, id, 'intrusa'), 403);
      const race = await Promise.allSettled([createRoom(db, owner.id, owner.token, id, 'a'), createRoom(db, owner.id, owner.token, id, 'b')]);
      assert.equal(race.filter(item => item.status === 'fulfilled').length, 1);
      assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM community_room WHERE community_id=$1', [id])).rows[0].n, 20);
    } finally {
      await close();
    }
  });

  test(`${label}: aprovação, recusa, isolamento entre comunidades e workspaces`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const owner = await person(db, 'Dona');
      const mod = await person(db, 'Moderadora');
      const asker = await person(db, 'Pedinte');
      const colleague = await person(db, 'Colega');
      const workspace = await db.transaction(tx => insertWorkspace(tx, owner.id, 'Empresa'));
      await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'administrator')", [workspace, colleague.id]);
      const closed = await createCommunity(db, owner.id, owner.token, input('Fechada', 'approval'));
      const other = await createCommunity(db, colleague.id, colleague.token, input('Vizinha'));
      const room = (await readable(db, owner.id, closed))!;
      const otherRoom = (await readable(db, colleague.id, other))!;
      await sendCommunityMessage(db, owner.id, owner.token, closed, room, 'segredo da comunidade');

      // Workspace administrator without community membership sees nothing.
      assert.equal(await history(db, colleague.id, closed, room), undefined);
      await rejects(sendCommunityMessage(db, colleague.id, colleague.token, closed, room, 'oi'), 404);
      // Room of another community is unavailable even to its owner.
      await rejects(sendCommunityMessage(db, colleague.id, colleague.token, closed, otherRoom, 'cruzado'), 404);
      await rejects(sendCommunityMessage(db, owner.id, owner.token, closed, otherRoom, 'cruzado'), 404);
      assert.equal(await history(db, owner.id, closed, otherRoom), undefined);

      assert.equal(await joinCommunity(db, asker.id, asker.token, closed), 'pending');
      assert.equal(await history(db, asker.id, closed, room), undefined);
      await rejects(sendCommunityMessage(db, asker.id, asker.token, closed, room, 'cheguei'), 404);
      await rejects(reportCommunity(db, asker.id, asker.token, closed, { account: owner.id }, 'spam'), 404);
      // Being in a community grants no workspace access.
      assert.equal((await db.query('SELECT 1 FROM workspace_access WHERE account_id=$1', [asker.id])).rows.length, 0);

      assert.equal(await joinCommunity(db, mod.id, mod.token, closed), 'pending');
      const version = async (account: string) => (await db.query<{ v: string }>(
        'SELECT access_version AS v FROM community_member WHERE community_id=$1 AND account_id=$2', [closed, account])).rows[0].v;
      await rejects(moderate(db, owner.id, owner.token, closed, mod.id, 'approve', { version: 'stale' }), 409);
      await moderate(db, owner.id, owner.token, closed, mod.id, 'approve', { version: await version(mod.id) });
      await moderate(db, owner.id, owner.token, closed, mod.id, 'promote');

      // Opposite decisions on one request: exactly one wins.
      const pending = await version(asker.id);
      const decisions = await Promise.allSettled([
        moderate(db, owner.id, owner.token, closed, asker.id, 'decline', { version: pending }),
        moderate(db, mod.id, mod.token, closed, asker.id, 'approve', { version: pending })
      ]);
      assert.equal(decisions.filter(item => item.status === 'fulfilled').length, 1);
      const state = (await db.query<{ state: string }>('SELECT state FROM community_member WHERE community_id=$1 AND account_id=$2',
        [closed, asker.id])).rows[0].state;
      if (state === 'declined') {
        assert.equal(await history(db, asker.id, closed, room), undefined);
        await rejects(sendCommunityMessage(db, asker.id, asker.token, closed, room, 'recusado'), 404);
        assert.equal(await joinCommunity(db, asker.id, asker.token, closed), 'pending');
      } else {
        assert.equal(state, 'active');
        assert.equal((await history(db, asker.id, closed, room))?.[0].body, 'segredo da comunidade');
      }
      await leaveCommunity(db, mod.id, mod.token, closed);
      assert.equal(await history(db, mod.id, closed, room), undefined);
      await rejects(leaveCommunity(db, owner.id, owner.token, closed), 409);
    } finally {
      await close();
    }
  });

  test(`${label}: expulsão durante escrita, silêncio, papéis e remoção`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const owner = await person(db, 'Dona');
      const mod = await person(db, 'Mod');
      const mod2 = await person(db, 'Mod2');
      const member = await person(db, 'Membro');
      const id = await createCommunity(db, owner.id, owner.token, input('Pública'));
      const room = (await readable(db, owner.id, id))!;
      for (const account of [mod, mod2, member]) await joinCommunity(db, account.id, account.token, id);
      await moderate(db, owner.id, owner.token, id, mod.id, 'promote');
      await moderate(db, owner.id, owner.token, id, mod2.id, 'promote');
      await rejects(moderate(db, mod.id, mod.token, id, mod2.id, 'expel'), 403);
      await rejects(moderate(db, mod.id, mod.token, id, owner.id, 'mute', { minutes: 5 }), 403);
      await rejects(moderate(db, mod.id, mod.token, id, member.id, 'promote'), 403);
      await rejects(moderate(db, member.id, member.token, id, mod.id, 'mute', { minutes: 5 }), 404);

      await moderate(db, mod.id, mod.token, id, member.id, 'mute', { minutes: 30 });
      await rejects(sendCommunityMessage(db, member.id, member.token, id, room, 'calado'), 403);
      assert.ok(await history(db, member.id, id, room));
      await db.query("UPDATE community_member SET muted_until=clock_timestamp() - interval '1 second' WHERE account_id=$1", [member.id]);
      const kept = await sendCommunityMessage(db, member.id, member.token, id, room, 'voltei');

      // Expulsion racing a write: either the write commits before, or it is refused after.
      const race = await Promise.allSettled([
        sendCommunityMessage(db, member.id, member.token, id, room, 'disputa'),
        moderate(db, mod.id, mod.token, id, member.id, 'expel')
      ]);
      assert.equal(race[1].status, 'fulfilled');
      const after = (await history(db, owner.id, id, room))!.map(item => item.body);
      assert.equal(after.includes('disputa'), race[0].status === 'fulfilled');
      await rejects(sendCommunityMessage(db, member.id, member.token, id, room, 'depois'), 404);
      assert.equal(await history(db, member.id, id, room), undefined);
      await rejects(joinCommunity(db, member.id, member.token, id), 403);
      await rejects(moderate(db, mod.id, mod.token, id, member.id, 'unban'), 403);
      await moderate(db, owner.id, owner.token, id, member.id, 'unban');
      assert.equal(await joinCommunity(db, member.id, member.token, id), 'active');

      const ownerMessage = await sendCommunityMessage(db, owner.id, owner.token, id, room, 'da dona');
      await rejects(removeMessage(db, member.id, member.token, id, ownerMessage), 403);
      await rejects(removeMessage(db, mod.id, mod.token, id, ownerMessage), 403);
      await removeMessage(db, mod.id, mod.token, id, kept);
      const removed = (await history(db, member.id, id, room))!.find(item => item.id === kept)!;
      assert.equal(removed.body, null);
      assert.equal(removed.removed, true);

      // Demoting a moderator during a decision: the decision after the demotion is refused.
      await moderate(db, owner.id, owner.token, id, mod.id, 'demote');
      await rejects(moderate(db, mod.id, mod.token, id, member.id, 'mute', { minutes: 5 }), 404);
      const queue = await moderationQueue(db, owner.id, id);
      assert.ok(queue?.actions.some(item => item.action === 'expel'));
      assert.equal(await moderationQueue(db, member.id, id), undefined);
    } finally {
      await close();
    }
  });

  test(`${label}: denúncia sigilosa, decisão única, bloqueio pessoal`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const owner = await person(db, 'Dona');
      const mod = await person(db, 'Mod');
      const reporter = await person(db, 'Denunciante');
      const target = await person(db, 'Alvo');
      const third = await person(db, 'Terceira');
      const id = await createCommunity(db, owner.id, owner.token, input('Pública'));
      const elsewhere = await createCommunity(db, third.id, third.token, input('Outra'));
      const room = (await readable(db, owner.id, id))!;
      for (const account of [mod, reporter, target, third]) await joinCommunity(db, account.id, account.token, id);
      await moderate(db, owner.id, owner.token, id, mod.id, 'promote');
      const message = await sendCommunityMessage(db, target.id, target.token, id, room, 'mensagem ofensiva sintética');

      assert.equal(await reportCommunity(db, reporter.id, reporter.token, id, { message }, 'abuse'), 'created');
      assert.equal(await reportCommunity(db, reporter.id, reporter.token, id, { message }, 'abuse'), 'duplicate');
      await rejects(reportCommunity(db, reporter.id, reporter.token, elsewhere, { message }, 'abuse'), 404);
      await rejects(reportCommunity(db, reporter.id, reporter.token, id, { account: reporter.id }, 'spam'), 404);
      await rejects(reportCommunity(db, reporter.id, reporter.token, id, { message }, 'invented'), 400);
      // A report against a moderator is hidden from moderators and goes to the owner.
      await reportCommunity(db, reporter.id, reporter.token, id, { account: mod.id }, 'harassment');

      const modQueue = (await moderationQueue(db, mod.id, id))!;
      assert.equal(modQueue.reports.length, 1);
      assert.doesNotMatch(JSON.stringify(modQueue.reports), new RegExp(reporter.id + '|Denunciante'));
      const ownerQueue = (await moderationQueue(db, owner.id, id))!;
      assert.equal(ownerQueue.reports.length, 2);
      assert.doesNotMatch(JSON.stringify(ownerQueue.reports), new RegExp(reporter.id + '|Denunciante'));
      assert.equal(await moderationQueue(db, target.id, id), undefined);

      const report = modQueue.reports[0].id;
      const decisions = await Promise.allSettled([
        decideReport(db, mod.id, mod.token, id, report, 'mute', 10),
        decideReport(db, owner.id, owner.token, id, report, 'expel')
      ]);
      assert.equal(decisions.filter(item => item.status === 'fulfilled').length, 1);
      await rejects(decideReport(db, owner.id, owner.token, id, report, 'dismiss'), 409);
      const mod2Report = ownerQueue.reports.find(item => item.target_id === mod.id)!.id;
      await rejects(decideReport(db, mod.id, mod.token, id, mod2Report, 'dismiss'), 403);
      await decideReport(db, owner.id, owner.token, id, mod2Report, 'dismiss');
      assert.deepEqual((await myReports(db, reporter.id, id)).map(item => item.state).sort(), ['actioned', 'dismissed']);

      // Personal block: the blocker stops seeing the author; the third account still does.
      const visible = await sendCommunityMessage(db, mod.id, mod.token, id, room, 'visível para terceiros');
      await setBlock(db, reporter.id, reporter.token, mod.id, true);
      await setBlock(db, reporter.id, reporter.token, mod.id, true);
      assert.ok(!(await history(db, reporter.id, id, room))!.some(item => item.id === visible));
      assert.ok(!(await listMembers(db, reporter.id, id))!.some(item => item.account_id === mod.id));
      assert.ok((await history(db, third.id, id, room))!.some(item => item.id === visible));
      assert.ok((await listMembers(db, third.id, id))!.some(item => item.account_id === mod.id));
      await setBlock(db, reporter.id, reporter.token, mod.id, false);
      assert.ok((await history(db, reporter.id, id, room))!.some(item => item.id === visible));
      const stranger = await person(db, 'Estranha');
      await rejects(setBlock(db, reporter.id, reporter.token, stranger.id, true), 404);
    } finally {
      await close();
    }
  });

  test(`${label}: limite de taxa concorrente e links de contas novas`, { skip }, async () => {
    const previous = process.env.TALKBYTE_COMMUNITY_MESSAGES_PER_MINUTE;
    process.env.TALKBYTE_COMMUNITY_MESSAGES_PER_MINUTE = '3';
    const { db, close } = await open();
    try {
      const owner = await person(db, 'Dona');
      const id = await createCommunity(db, owner.id, owner.token, input('Taxa'));
      const room = (await readable(db, owner.id, id))!;
      const second = await createRoom(db, owner.id, owner.token, id, 'outra');
      await sendCommunityMessage(db, owner.id, owner.token, id, room, 'um');
      await sendCommunityMessage(db, owner.id, owner.token, id, second, 'dois');
      const last = await Promise.allSettled([
        sendCommunityMessage(db, owner.id, owner.token, id, room, 'três-a'),
        sendCommunityMessage(db, owner.id, owner.token, id, second, 'três-b')
      ]);
      assert.equal(last.filter(item => item.status === 'fulfilled').length, 1);
      const refused = last.find(item => item.status === 'rejected') as PromiseRejectedResult;
      assert.equal(refused.reason.status, 429);
      assert.ok(refused.reason.retryAfter >= 1 && refused.reason.retryAfter <= 60);
      await db.query("UPDATE community_message SET created_at=created_at - interval '61 seconds' WHERE author_id=$1", [owner.id]);
      await sendCommunityMessage(db, owner.id, owner.token, id, room, 'liberado');

      const fresh = await person(db, 'Nova', 0);
      await joinCommunity(db, fresh.id, fresh.token, id);
      for (const body of ['veja https://exemplo.com', 'WWW.Exemplo.Org', 'exemplo . com', 'exem​plo.com', 'ｅｘｅｍｐｌｏ．ｃｏｍ', 'ftp://x', 'hxxps exemplo']) {
        await rejects(sendCommunityMessage(db, fresh.id, fresh.token, id, room, body), 403);
      }
      await sendCommunityMessage(db, fresh.id, fresh.token, id, room, 'node.js e e.g. são texto comum');
      await db.query("UPDATE account SET registered_at=clock_timestamp() - interval '59 minutes 59 seconds' WHERE id=$1", [fresh.id]);
      await db.query("UPDATE community_message SET created_at=created_at - interval '61 seconds' WHERE author_id=$1", [fresh.id]);
      await rejects(sendCommunityMessage(db, fresh.id, fresh.token, id, room, 'exemplo.com'), 403);
      await db.query("UPDATE account SET registered_at=clock_timestamp() - interval '60 minutes 1 second' WHERE id=$1", [fresh.id]);
      await sendCommunityMessage(db, fresh.id, fresh.token, id, room, 'exemplo.com');
    } finally {
      await close();
      if (previous === undefined) delete process.env.TALKBYTE_COMMUNITY_MESSAGES_PER_MINUTE;
      else process.env.TALKBYTE_COMMUNITY_MESSAGES_PER_MINUTE = previous;
    }
  });

  test(`${label}: auditoria de comunidade tem teto por ator por hora, mesmo em corrida`, { skip, timeout: 120000 }, async () => {
    const { db, close } = await open();
    try {
      const owner = await person(db, 'Dona');
      const guest = await person(db, 'Visita');
      const id = await createCommunity(db, owner.id, owner.token, input('Teto de auditoria'));
      await joinCommunity(db, guest.id, guest.token, id);
      // 295 ações de moderação já registradas na última hora (fixture sintética): restam 5 vagas.
      await db.query(`INSERT INTO community_action (community_id, actor_id, target_id, action)
        SELECT $1, $2, $3, 'mute' FROM generate_series(1, 295)`, [id, owner.id, guest.id]);
      const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) =>
        moderate(db, owner.id, owner.token, id, guest.id, index % 2 ? 'unmute' : 'mute', { minutes: 5 })));
      const refused = results.filter((item): item is PromiseRejectedResult => item.status === 'rejected');
      for (const item of refused) assert.ok(item.reason instanceof CommunityError && item.reason.status === 429, String(item.reason));
      assert.equal(results.length - refused.length, 5);
      assert.match((refused[0].reason as CommunityError).message, /ações de moderação/);
      const { rows: [total] } = await db.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM community_action WHERE actor_id=$1 AND action NOT IN ('join','request','cancel','leave','create')", [owner.id]);
      assert.equal(Number(total.n), 300);
      // Ações com mais de uma hora não contam: a vaga volta.
      await db.query("UPDATE community_action SET created_at=created_at - interval '2 hours' WHERE actor_id=$1", [owner.id]);
      await moderate(db, owner.id, owner.token, id, guest.id, 'unmute');
    } finally {
      await close();
    }
  });

  test(`${label}: setBlock exige associação atual em comum (ex-membro e expulso dão 404)`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const owner = await person(db, 'Dona');
      const mine = await person(db, 'Minha');
      const left = await person(db, 'Saiu');
      const expelled = await person(db, 'Expulso');
      const stay = await person(db, 'Fica');
      const id = await createCommunity(db, owner.id, owner.token, input('Bloqueio atual'));
      for (const who of [mine, left, expelled, stay]) await joinCommunity(db, who.id, who.token, id);
      await leaveCommunity(db, left.id, left.token, id);
      await moderate(db, owner.id, owner.token, id, expelled.id, 'expel');
      await rejects(setBlock(db, mine.id, mine.token, left.id, true), 404);
      await rejects(setBlock(db, mine.id, mine.token, expelled.id, true), 404);
      await setBlock(db, mine.id, mine.token, stay.id, true);
      // Desbloquear continua permitido a qualquer momento, mesmo depois de a pessoa sair.
      await leaveCommunity(db, stay.id, stay.token, id);
      await setBlock(db, mine.id, mine.token, stay.id, false);
      assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM account_block WHERE blocker_id=$1', [mine.id])).rows[0].n, 0);
    } finally {
      await close();
    }
  });
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);

test('links disfarçados são detectados com a mesma normalização da tela', () => {
  assert.equal(containsLink('texto comum sobre AGI'), false);
  assert.equal(containsLink('github.com/x'), true);
  assert.equal(containsLink('exemplo[.]com'), true);
  assert.equal(containsLink('exemplo (dot) com'), true);
});
