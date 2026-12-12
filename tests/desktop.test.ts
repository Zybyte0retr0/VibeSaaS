import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopData, startDesktop } from '../apps/web/src/desktop.ts';

test('desktop com banco novo, acesso privado e reinício', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'TalkByte desktop '));
  assert.equal(desktopData(root), join(root, 'TalkByte', 'postgres'));
  assert.throws(() => desktopData(''));
  let instance = await startDesktop(root);
  t.after(async () => {
    await instance.close();
    await rm(root, { recursive: true, force: true });
  });
  const request = (path: string, cookie = '', fields?: Record<string, string>) =>
    fetch(instance.origin + path, {
      method: fields ? 'POST' : 'GET', body: fields && new URLSearchParams(fields),
      headers: { 'X-TalkByte-Desktop': instance.key, Origin: instance.origin, Cookie: cookie },
      redirect: 'manual', signal: AbortSignal.timeout(8000)
    });
  assert.equal((await fetch(instance.origin + '/health')).status, 403);
  assert.equal((await request('/health')).status, 200);
  assert.match(await (await request('/style.css')).text(), /--red: #FF454F;/);
  const signup = async (name: string) => {
    const credentials = { name, email: name + '@desktop.test', password: 'synthetic-only' };
    const response = await request('/register', '', credentials);
    assert.equal(response.status, 303);
    return { credentials, cookie: response.headers.get('set-cookie')!.split(';')[0] };
  };
  const owner = await signup('owner');
  const member = await signup('member');
  const home = await (await request('/', owner.cookie)).text();
  const workspace = home.match(/access\?workspace=([\w-]+)/)?.[1];
  assert(workspace);
  const scope = '?workspace=' + workspace;
  const invite = await request('/access/invites' + scope, owner.cookie, { role: 'member' });
  const code = (await invite.text()).match(/name="invite-code" readonly value="([\w-]+)"/)?.[1];
  assert(code);
  assert.equal((await request('/invites/accept', member.cookie, { code })).status, 303);
  const created = await request('/channels' + scope, owner.cookie, { name: 'desktop' });
  const room = created.headers.get('location')!;
  const channel = new URL(room, instance.origin).searchParams.get('channel');
  assert(channel);
  assert.equal((await request('/messages' + scope, member.cookie, { channel, body: 'channel-check' })).status, 303);
  const contacts = await (await request('/direct' + scope, owner.cookie)).text();
  const peer = contacts.match(/<option value="([\w-]+)">member/)?.[1];
  assert(peer);
  const dm = await request('/direct/start' + scope, owner.cookie, { peer });
  const location = dm.headers.get('location')!;
  const conversation = new URL(location, instance.origin).searchParams.get('conversation');
  assert(conversation);
  assert.equal((await request('/direct/send' + scope, owner.cookie, { conversation, body: 'direct-check' })).status, 303);
  assert.match(await (await request(location, member.cookie)).text(), /direct-check/);
  assert.equal((await request('/logout', owner.cookie, {})).status, 303);
  const previous = instance.key;
  await instance.close();
  instance = await startDesktop(root);
  assert.notEqual(instance.key, previous);
  assert.equal((await request('/', owner.cookie)).headers.get('location'), '/login');
  const login = await request('/login', '', owner.credentials);
  assert.equal(login.status, 303);
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  assert.match(await (await request(room, cookie)).text(), /channel-check/);
  assert.match(await (await request(location, cookie)).text(), /direct-check/);
});
