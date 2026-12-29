import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { callsFor, cleanSignal, parseIceServers } from '../apps/web/src/calls.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { allowPermission, callWindowUrl } from '../apps/web/src/desktop-call.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Ligação de voz (docs/LIGACAO.md). Contas, SDPs e candidatos sintéticos.
const offer = JSON.stringify({ type: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' });

test('TALKBYTE_ICE_SERVERS: vazio por padrão; só stun:, turn: e turns:', () => {
  assert.deepEqual(parseIceServers(undefined), []);
  assert.deepEqual(parseIceServers('  '), []);
  assert.deepEqual(parseIceServers('[{"urls":"stun:stun.example.test:3478"},{"urls":["turns:turn.example.test:5349?transport=tcp"],"username":"u","credential":"c"}]'),
    [{ urls: ['stun:stun.example.test:3478'] }, { urls: ['turns:turn.example.test:5349?transport=tcp'], username: 'u', credential: 'c' }]);
  for (const bad of ['{', '{}', '[1]', '[{"urls":"https://x.test"}]', '[{"urls":"javascript:alert(1)"}]', '[{"urls":[]}]', '[{"urls":"stun:a b"}]',
    '[{"urls":"stun:x.test","extra":1}]', '[{"urls":"turn:x.test","credential":5}]']) assert.throws(() => parseIceServers(bad), /TALKBYTE_ICE_SERVERS/, bad);
});

test('sinalização: só áudio, com tamanho limitado e campos reescritos', () => {
  assert.ok(cleanSignal('description', offer));
  assert.equal(cleanSignal('description', JSON.stringify({ type: 'offer', sdp: 'v=0\r\nm=video 9 RTP 96\r\n' })), undefined);
  assert.equal(cleanSignal('description', JSON.stringify({ type: 'offer', sdp: 'v=0\r\nm=audio 9\r\nm=application 9\r\n' })), undefined);
  assert.equal(cleanSignal('description', JSON.stringify({ type: 'rollback', sdp: '' })), undefined);
  assert.equal(cleanSignal('description', JSON.stringify({ type: 'offer', sdp: 'm=audio ' + 'x'.repeat(20_001) })), undefined);
  assert.equal(cleanSignal('candidate', JSON.stringify({ candidate: 'x'.repeat(1001) })), undefined);
  assert.equal(cleanSignal('candidate', 'null'), undefined);
  assert.equal(cleanSignal('outro', offer), undefined);
  assert.deepEqual(cleanSignal('candidate', JSON.stringify({ candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0, extra: 'x' })),
    { candidate: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: null } });
});

test('falando: entra no primeiro bloco, solta só depois de 300 ms e mudo nunca conta', () => {
  const context = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../apps/web/public/call-voice.js', import.meta.url), 'utf8'), context);
  const voice = (context as unknown as { talkbyteVoice: { rms(s: number[]): number; detector(): (l: number, now: number, muted: boolean) => boolean } }).talkbyteVoice;
  assert.equal(voice.rms([0.5, -0.5]), 0.5);
  const detect = voice.detector();
  assert.equal(detect(0.01, 0, false), false);
  assert.equal(detect(0.2, 60, false), true);
  assert.equal(detect(0.025, 120, false), true, 'acima do limiar menor segue falando');
  assert.equal(detect(0, 300, false), true, 'pausa curta');
  assert.equal(detect(0, 421, false), false);
  assert.equal(detect(0.025, 480, false), false, 'para voltar precisa do limiar maior');
  assert.equal(detect(0.2, 540, true), false, 'mudo');
});

test('app de computador: só a janela /call/room da origem local, e só microfone', () => {
  const origin = 'http://127.0.0.1:4321';
  assert.ok(callWindowUrl(origin + '/call/room?workspace=x&channel=y', origin));
  for (const url of [origin + '/', origin + '/call/room2', origin + '/call/events', origin + '/settings', 'http://127.0.0.1:4322/call/room',
    'http://localhost:4321/call/room', 'https://evil.test/call/room', 'http://u:p@127.0.0.1:4321/call/room', 'about:blank', 'data:text/html,x', '']) {
    assert.equal(callWindowUrl(url, origin), false, url);
  }
  assert.equal(callWindowUrl(origin + '/call/room', undefined), false);
  const base = { permission: 'media', callWindow: true, mainFrame: true, requestingUrl: origin + '/call/room?x=1', mediaTypes: ['audio'] };
  assert.ok(allowPermission(base, origin));
  for (const change of [{ callWindow: false }, { mainFrame: false }, { requestingUrl: origin + '/' }, { requestingUrl: 'https://evil.test/call/room' },
    { mediaTypes: ['video'] }, { mediaTypes: ['audio', 'video'] }, { mediaTypes: [] }, { mediaTypes: undefined }, { permission: 'display-capture' },
    { permission: 'geolocation' }, { permission: 'clipboard-read' }, { permission: 'speaker-selection' }]) {
    assert.equal(allowPermission({ ...base, ...change }, origin), false, JSON.stringify(change));
  }
  assert.ok(allowPermission({ ...base, permission: 'notifications', callWindow: false, requestingUrl: origin + '/notices' }, origin));
  const main = readFileSync(new URL('../scripts/desktop/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /setWindowOpenHandler\(\(\{ url \}\) => callWindowUrl/);
  assert.match(main, /setPermissionRequestHandler\(\(sender, permission, allow, details\) =>\s+allow\(allowPermission/);
  assert.match(main, /preload: undefined/);
});

async function boot(t: { after: (fn: () => Promise<void>) => void }) {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const abort = new AbortController();
  t.after(async () => { abort.abort(); server.close(); server.closeAllConnections(); await db.close(); });
  const post = (path: string, fields: Record<string, string>, cookie = '') => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: origin, Cookie: cookie }
  });
  const get = (path: string, cookie = '') => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual', signal: abort.signal });
  async function register(name: string) {
    const email = `${name.toLowerCase()}@call.test`;
    const response = await post('/register', { name, email, age: '1', password: 'test-only-passphrase' });
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
    return { cookie, id: row.id, name };
  }
  function reader(response: Response) {
    assert.equal(response.status, 200);
    const decoder = new TextDecoder();
    const body = response.body!.getReader();
    let text = '';
    let closed = false;
    void (async () => { for (;;) { const { value, done } = await body.read(); if (done) break; text += decoder.decode(value); } closed = true; })().catch(() => { closed = true; });
    return {
      get text() { return text; },
      get closed() { return closed; },
      async until(pattern: RegExp, ms = 4000) {
        const end = Date.now() + ms;
        while (Date.now() < end) { if (pattern.test(text)) return true; await new Promise(done => setTimeout(done, 20)); }
        return false;
      }
    };
  }
  const settle = () => new Promise(done => setTimeout(done, 150));
  return { db, origin, post, get, register, reader, settle, calls: callsFor(db) };
}

test('autorização e isolamento da sinalização, limites, revogação no meio e cabeçalhos', { timeout: 120_000 }, async t => {
  const { db, origin, post, get, register, reader, settle, calls } = await boot(t);
  const ana = await register('Ana'), beto = await register('Beto'), caio = await register('Caio'), gui = await register('Gui'), fora = await register('Fora');
  const { rows: [{ id: workspace }] } = await db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [ana.id]);
  await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member'),($1,$3,'member'),($1,$4,'guest')", [workspace, beto.id, caio.id, gui.id]);
  for (const person of [beto, caio, gui]) assert.equal((await post('/workspaces/select', { workspace }, person.cookie)).status, 303);
  const { rows: [{ id: channel }] } = await db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id=$1 ORDER BY name LIMIT 1', [workspace]);
  const { rows: [{ id: other }] } = await db.query<{ id: string }>("INSERT INTO channel (workspace_id, name) VALUES ($1,'outro') RETURNING id", [workspace]);
  const join = (person: { cookie: string }, at: Record<string, string> = { channel }) => post(`/call/join?workspace=${workspace}`, at, person.cookie);
  const enter = async (person: { cookie: string }, at?: Record<string, string>) => {
    const response = await join(person, at);
    assert.equal(response.status, 200);
    return await response.json() as { peer: string; participants: { peer: string; name: string; photo: unknown }[]; iceServers: unknown[] };
  };
  const listen = async (person: { cookie: string }, peer: string) => reader(await get(`/call/events?peer=${peer}`, person.cookie));
  const signal = (person: { cookie: string }, peer: string, to: string, data = offer, type = 'description') =>
    post('/call/signal', { peer, to, type, data }, person.cookie);

  // Cabeçalhos: microfone só na página da ligação.
  const page = await get(`/call/room?workspace=${workspace}&channel=${channel}`, ana.cookie);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('permissions-policy')!, /microphone=\(self\)/);
  assert.match(page.headers.get('permissions-policy')!, /camera=\(\).*display-capture=\(\)/);
  assert.match(await page.text(), /pode ver o seu endereço IP/);
  for (const path of [`/?workspace=${workspace}&channel=${channel}`, `/call/room?workspace=${workspace}&channel=${fora.id}`, '/settings', '/call.js']) {
    assert.match((await get(path, ana.cookie)).headers.get('permissions-policy')!, /microphone=\(\)/, path);
  }
  const channelPage = await (await get(`/?workspace=${workspace}&channel=${channel}`, beto.cookie)).text();
  assert.match(channelPage, /data-call-open/);
  // Convidado não escreve: sem botão, sem página e sem entrar.
  assert.doesNotMatch(await (await get(`/?workspace=${workspace}&channel=${channel}`, gui.cookie)).text(), /data-call/);
  assert.equal((await get(`/call/room?workspace=${workspace}&channel=${channel}`, gui.cookie)).status, 404);
  assert.equal((await join(gui)).status, 404);
  assert.equal((await join(fora)).status, 404);
  assert.equal((await join(ana, { channel, conversation: channel })).status, 404);

  const watch = reader(await get(`/call/events?workspace=${workspace}&channel=${channel}`, caio.cookie));
  const a = await enter(ana);
  assert.deepEqual(a.iceServers, []);
  const aStream = await listen(ana, a.peer);
  const b = await enter(beto);
  assert.deepEqual(b.participants.map(item => [item.name, item.photo]), [['Ana', null]]);
  // A foto vem dos dados do perfil; removida (pela pessoa ou pela moderação), a linha some e volta a inicial.
  const { rows: [{ v }] } = await db.query<{ v: string }>(`INSERT INTO account_photo (account_id, mime, bytes, animated, width, height)
    VALUES ($1, 'image/png', decode('00','hex'), false, 1, 1) RETURNING version::text AS v`, [beto.id]);
  assert.deepEqual([...await calls.photos([ana.id, beto.id])], [[beto.id, { v, animated: false }]]);
  const rejoin = async () => await (await join(beto)).json() as { peer: string; self: { photo: unknown } };
  assert.deepEqual((await rejoin()).self.photo, { v, animated: false });
  await db.query('DELETE FROM account_photo WHERE account_id=$1', [beto.id]);
  const cleared = await rejoin();
  assert.equal(cleared.self.photo, null);
  b.peer = cleared.peer;
  const bStream = await listen(beto, b.peer);
  const c = await enter(caio, { channel: other });
  const cStream = await listen(caio, c.peer);
  assert(await aStream.until(/event: joined\ndata: \{"peer":"[\w-]{22}","account":"[0-9a-f-]{36}","name":"Beto"/));
  assert(await watch.until(/"count":2,"mine":false,"people":\["Ana","Beto"\]/));

  // Só o destino recebe; quem está fora da ligação não envia nem escuta.
  assert.equal((await signal(ana, a.peer, b.peer)).status, 200);
  assert(await bStream.until(new RegExp(`event: signal\\ndata: \\{"from":"${a.peer}"`)));
  await settle();
  assert.doesNotMatch(aStream.text + cStream.text + watch.text, /event: signal/);
  assert.equal((await signal(caio, c.peer, b.peer)).status, 404, 'outra ligação');
  assert.equal((await signal(caio, a.peer, b.peer)).status, 404, 'participação alheia');
  assert.equal((await signal(fora, a.peer, b.peer)).status, 404);
  assert.equal((await signal(ana, a.peer, c.peer)).status, 404);
  assert.equal((await get(`/call/events?peer=${b.peer}`, caio.cookie)).status, 404);
  assert.equal((await get(`/call/events?peer=${b.peer}`, fora.cookie)).status, 404);
  for (const path of ['/call/mute', '/call/leave']) assert.equal((await post(path, { peer: a.peer, muted: '1' }, beto.cookie)).status, 404, path);
  assert.deepEqual(await (await post('/call/alive', { peer: a.peer }, beto.cookie)).json(), { gone: 'unknown' });
  assert.equal((await signal(ana, a.peer, b.peer, 'x'.repeat(30_000))).status, 400);
  assert.equal((await signal(ana, a.peer, b.peer, 'x'.repeat(80_000))).status, 413);

  assert.equal((await post('/call/mute', { peer: a.peer, muted: '1' }, ana.cookie)).status, 200);
  assert(await bStream.until(/event: state\ndata: \{"peer":"[\w-]{22}","muted":true\}/));

  // Retomada: o cursor evita repetir o que já chegou.
  const resumed = reader(await fetch(`${origin}/call/events?peer=${b.peer}`, { headers: { Cookie: beto.cookie, 'Last-Event-ID': '1' } }));
  assert(await resumed.until(/event: state/));
  assert.doesNotMatch(resumed.text, /event: signal/);
  assert(await (async () => { await settle(); return bStream.closed; })(), 'o fluxo antigo é encerrado');

  // Pelo fluxo único (mux), a mesma rota e a mesma autorização.
  const mux = reader(await get(`/mux/events?s=1&u=${encodeURIComponent('/call/events?peer=' + a.peer)}&c=`, ana.cookie));
  assert(await mux.until(/event: up\ndata: "1"/));
  const denied = reader(await get(`/mux/events?s=1&u=${encodeURIComponent('/call/events?peer=' + a.peer)}&c=`, fora.cookie));
  assert(await denied.until(/event: down\ndata: \["1",404\]/));

  // Uma ligação por conta: entrar em outra janela derruba a anterior com aviso.
  const again = await enter(ana);
  assert(await mux.until(/replaced/));
  assert.deepEqual(await (await post('/call/alive', { peer: a.peer }, ana.cookie)).json(), { gone: 'replaced' });
  assert.equal((await signal(ana, a.peer, b.peer)).status, 404);

  // Bloqueio entre contas: o par não se vê nem troca sinalização.
  await db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2)', [ana.id, beto.id]);
  assert.equal((await signal(ana, again.peer, b.peer)).status, 404);
  await calls.sweep();
  assert(await resumed.until(new RegExp(`event: left\\ndata: \\{"peer":"${again.peer}"\\}`)));
  assert.deepEqual((await enter(beto)).participants, []);
  await db.query('DELETE FROM account_block');

  // Revogação no meio: papel rebaixado, remoção do membro e sessão encerrada tiram na hora e os outros são avisados.
  for (const change of ['guest', 'remove', 'logout'] as const) {
    await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member') ON CONFLICT (workspace_id, account_id) DO UPDATE SET role='member', expires_at=NULL",
      [workspace, caio.id]);
    await post('/workspaces/select', { workspace }, caio.cookie);
    const mine = await enter(ana), theirs = await enter(caio);
    const own = await listen(caio, theirs.peer), seen = await listen(ana, mine.peer);
    if (change === 'guest') await db.query("UPDATE membership SET role='guest', expires_at=now() + interval '1 day' WHERE account_id=$1 AND workspace_id=$2", [caio.id, workspace]);
    else if (change === 'remove') assert.equal((await post(`/access/revoke-member?workspace=${workspace}`, { id: caio.id }, ana.cookie)).status, 303);
    else assert.equal((await post('/logout', {}, caio.cookie)).status, 303);
    assert.equal((await signal(ana, mine.peer, theirs.peer)).status, 404, change + ': nada passa antes mesmo da varredura');
    await calls.sweep();
    assert(await own.until(/event: bye\ndata: \{"reason":"revoked"\}/), change);
    assert(await seen.until(new RegExp(`event: left\\ndata: \\{"peer":"${theirs.peer}"\\}`)), change);
    assert.equal((await signal(caio, theirs.peer, mine.peer)).status, change === 'logout' ? 401 : 404, change);
  }

  // Sem sinal de vida e sem fluxo, a participação vence.
  const idle = await enter(ana);
  await calls.sweep(Date.now() + 14_000);
  assert.deepEqual(await (await post('/call/alive', { peer: idle.peer }, ana.cookie)).json(), { ok: true });
  const { peer } = await enter(ana);
  const realNow = Date.now;
  t.after(async () => { Date.now = realNow; });
  Date.now = () => realNow() - 40_000;
  await post('/call/alive', { peer }, ana.cookie);
  Date.now = realNow;
  await calls.sweep();
  assert.deepEqual(await (await post('/call/alive', { peer }, ana.cookie)).json(), { gone: 'expired' });

  // Lotação: 6 pessoas.
  const extra = [];
  for (const name of ['P1', 'P2', 'P3', 'P4', 'P5', 'P6']) {
    const person = await register(name);
    await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member')", [workspace, person.id]);
    extra.push(person);
  }
  const room = await db.query<{ id: string }>("INSERT INTO channel (workspace_id, name) VALUES ($1,'cheia') RETURNING id", [workspace]);
  const full = { channel: room.rows[0].id };
  const statuses = await Promise.all([ana, ...extra].map(person => join(person, full).then(response => response.status)));
  assert.equal(statuses.filter(status => status === 200).length, 6, statuses.join());
  assert.equal(statuses.filter(status => status === 409).length, 1);

  // Limite de taxa para entrar.
  const tries = [];
  for (let index = 0; index < 14; index++) tries.push((await join(beto)).status);
  assert(tries.includes(429), tries.join());
});

test('conversa direta: só os dois, chamada recebida, recusar e bloqueio', { timeout: 60_000 }, async t => {
  const { db, post, get, register, reader, settle, calls } = await boot(t);
  const ana = await register('Ana'), beto = await register('Beto'), caio = await register('Caio');
  const { rows: [{ id: workspace }] } = await db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [ana.id]);
  await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member'),($1,$3,'member')", [workspace, beto.id, caio.id]);
  const started = await post(`/direct/start?workspace=${workspace}`, { peer: beto.id }, ana.cookie);
  const conversation = /conversation=([0-9a-f-]{36})/.exec(started.headers.get('location')!)![1];
  const join = (person: { cookie: string }) => post(`/call/join?workspace=${workspace}`, { conversation }, person.cookie);
  assert.equal((await join(caio)).status, 404);
  assert.equal((await get(`/call/room?workspace=${workspace}&conversation=${conversation}`, caio.cookie)).status, 404);
  assert.match(await (await get(`/direct?workspace=${workspace}&conversation=${conversation}`, ana.cookie)).text(), /data-call-open/);

  // A chamada aparece em qualquer tela de conversa do destinatário, mesmo com outro workspace ativo; nunca para terceiros.
  const { rows: [{ id: own }] } = await db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [beto.id]);
  const ringing = reader(await get(`/call/events?workspace=${own}`, beto.cookie));
  const stranger = reader(await get(`/call/events?workspace=${workspace}`, caio.cookie));
  const mine = await (await join(ana)).json() as { peer: string };
  const caller = reader(await get(`/call/events?peer=${mine.peer}`, ana.cookie));
  assert(await ringing.until(new RegExp(`"ringing":\\[\\{"workspace":"${workspace}","conversation":"${conversation}","from":"Ana"\\}\\]`)));
  assert.equal((await post(`/call/decline?workspace=${workspace}`, { conversation }, caio.cookie)).status, 404);
  assert.equal((await post(`/call/decline?workspace=${workspace}`, { conversation }, beto.cookie)).status, 200);
  assert(await caller.until(/event: declined\ndata: \{"name":"Beto"\}/));
  assert(await ringing.until(/"ringing":\[\]\}\n\n$/));
  await settle();
  assert.doesNotMatch(stranger.text, /"from"/);

  await db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2)', [beto.id, ana.id]);
  assert.equal((await join(beto)).status, 404);
  await calls.sweep();
  assert(await caller.until(/event: bye\ndata: \{"reason":"revoked"\}/));
  assert.equal((await join(ana)).status, 404);
});
