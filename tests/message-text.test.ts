import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { cleanMessage } from '../apps/web/src/message-text.ts';

const evil = 'a‮b⁦c⁧d⁨e⁩f‎g‏h؜ij\u0007k\u0085l\u007Fm‪n';
const clean = 'abcdefghijklmn';

test('cleanMessage remove bidi e controles, preserva \\n, \\t, acentos e emoji com ZWJ', () => {
  assert.equal(cleanMessage(evil), clean);
  assert.equal(cleanMessage('  linha1\r\nlinha2\ttab\u0001  '), 'linha1\nlinha2\ttab');
  const family = '👨‍👩‍👧 ação ✔️ 🏳️‍🌈';
  assert.equal(cleanMessage(family), family);
  assert.equal(cleanMessage('‮‏'), '');
});

test('canal, thread, DM e comunidade gravam o texto sem U+202E e controles', { timeout: 30000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const request = (path: string, cookie = '', fields?: Record<string, string>) => fetch(origin + path, {
    method: fields ? 'POST' : 'GET', body: fields && new URLSearchParams(fields), redirect: 'manual',
    headers: { Origin: origin, Cookie: cookie }
  });
  try {
    const signup = async (name: string) => {
      const response = await request('/register', '', { name, email: `${name}@example.test`, age: '1', password: 'test-only-passphrase' });
      assert.equal(response.status, 303);
      return response.headers.get('set-cookie')!.split(';')[0];
    };
    const owner = await signup('owner');
    const member = await signup('member');
    const home = await (await request('/', owner)).text();
    const workspace = home.match(/access\?workspace=([\w-]+)/)![1];
    const scope = '?workspace=' + workspace;
    const code = (await (await request('/access/invites' + scope, owner, { role: 'member' })).text())
      .match(/name="invite-code" readonly value="([\w-]+)"/)![1];
    await request('/invites/accept', member, { code });
    const room = (await request('/channels' + scope, owner, { name: 'bidi' })).headers.get('location')!;
    const channel = new URL(room, origin).searchParams.get('channel')!;

    // Canal
    assert.equal((await request('/messages' + scope, member, { channel, body: evil })).status, 303);
    const page = await (await request(room, owner)).text();
    assert.match(page, new RegExp(clean));
    assert.doesNotMatch(page, /[‪-‮⁦-⁩‎‏؜]/);
    assert.equal((await request('/messages' + scope, member, { channel, body: 'a\0b' })).status, 400);
    // Só controles: rejeitada.
    assert.equal((await request('/messages' + scope, member, { channel, body: '‮‏' })).status, 400);
    // Thread
    const parent = page.match(/data-id="(\d+)"/)![1];
    const reply = await request('/threads/reply' + scope + `&channel=${channel}&message=${parent}`, member, { body: 'r' + evil });
    assert.equal(reply.status, 303);
    const thread = await (await request(`/threads${scope}&channel=${channel}&message=${parent}`, owner)).text();
    assert.match(thread, new RegExp('r' + clean));
    assert.doesNotMatch(thread, /[‪-‮⁦-⁩‎‏؜]/);
    // DM
    const contacts = await (await request('/direct' + scope, owner)).text();
    const peer = contacts.match(/<option value="([\w-]+)">member/)![1];
    const dm = (await request('/direct/start' + scope, owner, { peer })).headers.get('location')!;
    const conversation = new URL(dm, origin).searchParams.get('conversation')!;
    assert.equal((await request('/direct/send' + scope, owner, { conversation, body: 'd' + evil })).status, 303);
    const direct = await (await request(dm, member)).text();
    assert.match(direct, new RegExp('d' + clean));
    assert.doesNotMatch(direct, /[‪-‮⁦-⁩‎‏؜]/);
    // Comunidade
    const created = await request('/communities', owner, { name: 'Bidi', topic: 'x', language: 'geral', locale: 'português',
      description: 'teste sintético', visibility: 'public' });
    const base = created.headers.get('location')!;
    const events = (await (await request(base, owner)).text()).match(/data-community-events="([^"]+)"/)![1].replaceAll('&amp;', '&');
    const roomPath = events.replace(/\/events\?.*$/, '');
    assert.equal((await request(roomPath + '/messages', owner, { body: 'c' + evil })).status, 303);
    const community = await (await request(roomPath, owner)).text();
    assert.match(community, new RegExp('c' + clean));
    assert.doesNotMatch(community, /[‪-‮⁦-⁩‎‏؜]/);
  } finally {
    server.close();
    server.closeAllConnections();
    await db.close();
  }
});
