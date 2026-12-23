import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { checkExposure, hostGuard, hostName, parseAllowedHosts, type Interfaces } from '../apps/web/src/host-guard.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Validação do cabeçalho Host, regras de partida e aviso de texto sem cifra. Interfaces fictícias onde o resultado depende da máquina.
const nics = (...addresses: string[]): Interfaces => () => ({ eth0: addresses.map(address => ({ address })) }) as unknown as ReturnType<typeof networkInterfaces>;

test('Host: formas aceitas e recusadas de ler', () => {
  for (const [header, name] of [['LOCALHOST:3000', 'localhost'], ['localhost.:3000', 'localhost'], ['127.0.0.1', '127.0.0.1'], ['[::1]:8080', '::1'],
    ['[0:0:0:0:0:0:0:1]', '::1'], ['[::ffff:192.168.0.7]:80', '192.168.0.7'], ['Talk.Example.:443', 'talk.example']]) assert.equal(hostName(header), name, header);
  for (const header of ['', 'a b', 'a@b', 'a/b', 'a,b', 'a:b', 'a:99999', '::1', '[::1', '[abc]', 'a..b', '.a', 'x'.repeat(300)]) assert.equal(hostName(header), undefined, header);
});

test('sem origem pública: loopback sempre; rede só com IP da própria máquina ou nome listado, e o IP é relido', () => {
  let current = ['192.168.1.10', 'fd00::5', 'fe80::1%eth0'];
  const guard = hostGuard(undefined, parseAllowedHosts('meu-pc.local, 172.20.0.9'), () => nics(...current)(), 0);
  for (const name of ['localhost:3000', '127.0.0.1', '[::1]']) for (const bound of ['127.0.0.1', '0.0.0.0']) assert.ok(guard(name, bound, '10.0.0.2'), name);
  assert.equal(guard('192.168.1.10:3000', '127.0.0.1', '127.0.0.1'), false, 'escutando só neste computador');
  assert.equal(guard('meu-pc.local:3000', '127.0.0.1', '127.0.0.1'), false);
  for (const name of ['192.168.1.10:3000', '[FD00:0::5]:3000', '[fe80::1]', 'MEU-PC.local.:3000', '172.20.0.9']) assert.ok(guard(name, '0.0.0.0', '192.168.1.20'), name);
  for (const name of ['192.168.1.11', 'atacante.example', 'meu-pc.local.atacante.example', 'x.localhost']) assert.equal(guard(name, '0.0.0.0', '192.168.1.20'), false, name);
  current = ['192.168.1.44'];
  assert.equal(guard('192.168.1.10', '0.0.0.0', '192.168.1.20'), false, 'IP antigo');
  assert.ok(guard('192.168.1.44', '0.0.0.0', '192.168.1.20'), 'IP novo');
});

test('com origem pública: só o nome dela, e loopback apenas de conexões deste computador', () => {
  const guard = hostGuard('https://talk.example', parseAllowedHosts('outro.example'), nics('192.168.1.10'));
  for (const name of ['talk.example', 'TALK.example:443', 'talk.example.']) assert.ok(guard(name, '0.0.0.0', '203.0.113.9'), name);
  for (const name of ['outro.example', '192.168.1.10', 'sub.talk.example']) assert.equal(guard(name, '0.0.0.0', '127.0.0.1'), false, name);
  assert.ok(guard('127.0.0.1:3000', '0.0.0.0', '::ffff:127.0.0.1'));
  assert.ok(guard('localhost:3000', '127.0.0.1', '::1'));
  assert.equal(guard('localhost:3000', '0.0.0.0', '192.168.1.20'), false);
});

test('partida: origem pública em http só local; endereço público sem https exige escape explícito', () => {
  const home = nics('127.0.0.1', '192.168.1.10', '::1', 'fe80::2', '2001:db8::10');
  const run = (host: string, env: NodeJS.ProcessEnv = {}, interfaces = home) => checkExposure(host, [host], env, interfaces);
  assert.deepEqual(run('127.0.0.1'), { origin: undefined });
  assert.deepEqual(run('::1'), { origin: undefined });
  // 0.0.0.0 só recebe IPv4: o IPv6 global da mesma máquina não conta.
  assert.match(run('0.0.0.0').warning!, /sem cifra/);
  assert.match(run('192.168.1.10').warning!, /TALKBYTE_ALLOWED_HOSTS/);
  for (const host of ['::', '2001:db8::10', '203.0.113.4']) assert.throws(() => run(host), /TALKBYTE_ALLOW_PUBLIC_HTTP=1/, host);
  assert.throws(() => run('0.0.0.0', {}, nics('203.0.113.4')), /endereço público/);
  assert.ok(run('0.0.0.0', { TALKBYTE_ALLOW_PUBLIC_HTTP: '1' }, nics('203.0.113.4')).warning);
  assert.throws(() => run('0.0.0.0', { TALKBYTE_ALLOW_PUBLIC_HTTP: 'sim' }, nics('203.0.113.4')));
  assert.deepEqual(run('0.0.0.0', { TALKBYTE_PUBLIC_ORIGIN: 'https://talk.example/caminho' }, nics('203.0.113.4')), { origin: 'https://talk.example' });
  for (const origin of ['http://localhost:3000', 'http://127.0.0.1', 'http://[::1]:3000', 'http://10.1.2.3', 'http://192.168.1.10:3000', 'http://[fd00::1]']) {
    assert.equal(run('127.0.0.1', { TALKBYTE_PUBLIC_ORIGIN: origin }).origin, new URL(origin).origin);
  }
  for (const origin of ['http://talk.example', 'http://203.0.113.4', 'http://pc.local']) {
    assert.throws(() => run('127.0.0.1', { TALKBYTE_PUBLIC_ORIGIN: origin, TALKBYTE_ALLOW_PUBLIC_HTTP: '1' }), /precisa usar https/, origin);
  }
  for (const origin of ['talk.example', 'ftp://talk.example', 'https://']) assert.throws(() => run('127.0.0.1', { TALKBYTE_PUBLIC_ORIGIN: origin }), /TALKBYTE_PUBLIC_ORIGIN/, origin);
  for (const value of ['http://a.example', 'a.example:3000', 'a.example/x', '*.example']) assert.throws(() => parseAllowedHosts(value), /TALKBYTE_ALLOWED_HOSTS/, value);
  assert.deepEqual([...parseAllowedHosts(' PC.local , fd00::1,[::1],10.0.0.1 ')], ['pc.local', 'fd00::1', '::1', '10.0.0.1']);
});

test('o executável recusa partir sem abrir banco nem porta', { timeout: 60000 }, async () => {
  const data = await mkdtemp(join(tmpdir(), 'tb-host-'));
  try {
    const error = await new Promise<string>(resolve => execFile(process.execPath, ['apps/web/src/main.ts'],
      { env: { ...process.env, TALKBYTE_PUBLIC_ORIGIN: 'http://talk.example', TALKBYTE_DATA: join(data, 'postgres'), PORT: '0' }, timeout: 30000 },
      (failure, _out, stderr) => resolve(failure ? stderr : '')));
    assert.match(error, /^TalkByte: .*precisa usar https/);
    assert.doesNotMatch(error, /\bat \b.*\.ts:/);
    assert.deepEqual(await readdir(data), []);
  } finally { await rm(data, { recursive: true, force: true }); }
});

// Envia linhas cruas: o fetch não permite Host ausente, repetido ou trocado.
function raw(port: number, lines: string[], version = '1.1', body = '') {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let text = '';
    socket.on('connect', () => socket.write(`${lines[0]} HTTP/${version}\r\n${lines.slice(1).map(line => line + '\r\n').join('')}Connection: close\r\n\r\n${body}`));
    socket.on('data', chunk => { text += chunk; });
    socket.on('end', () => resolve({ status: Number(text.split(' ')[1]), text }));
    socket.on('error', reject);
  });
}

test('servidor: 421 antes da autenticação, sem refletir o Host; origem canônica; /health local', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const { port } = address;
  try {
    for (const host of [`127.0.0.1:${port}`, `LocalHost:${port}`, 'localhost.', `[::1]:${port}`]) assert.equal((await raw(port, ['GET /health', `Host: ${host}`])).status, 200, host);
    for (const path of ['GET /health', 'GET /login', 'GET /', 'GET /style.css', 'POST /login', 'POST /api/bridge/v1/heartbeat', 'GET /mux/events?s=1&u=%2Fevents&c=', 'GET /posts/search?q=a', 'GET /posts/notifications', 'POST /posts/notifications/read']) {
      const refused = await raw(port, [path, 'Host: atacante.example', 'Origin: http://atacante.example', 'Content-Length: 0']);
      assert.equal(refused.status, 421, path);
      assert.ok(!refused.text.includes('atacante'), path);
    }
    assert.equal((await raw(port, ['GET /health', 'Host: 192.0.2.10'])).status, 421);
    assert.equal((await raw(port, ['GET /health', `Host: 127.0.0.1:${port}`, `Host: 127.0.0.1:${port}`])).status, 421, 'Host repetido');
    assert.equal((await raw(port, ['GET /health', `host: 127.0.0.1:${port}`, 'HOST: atacante.example'])).status, 421);
    assert.equal((await raw(port, ['GET /health'], '1.0')).status, 421, 'Host ausente em HTTP/1.0');
    assert.equal((await raw(port, ['GET /health'])).status, 400, 'Host ausente em HTTP/1.1 (Node)');
    // Maiúsculas no Host: a origem comparada é a canônica, a mesma que o navegador envia.
    const form = `email=a%40example.test&password=errada-errada`;
    const posted = await raw(port, [`POST /login`, `Host: LOCALHOST:${port}`, `Origin: http://localhost:${port}`, 'Content-Type: application/x-www-form-urlencoded', `Content-Length: ${form.length}`], '1.1', form);
    assert.equal(posted.status, 401, 'passou pela conferência de Host e Origin e chegou ao login');
  } finally {
    server.closeAllConnections(); server.close(); await db.close();
  }
});

test('rede local: celular entra pelo IP, e a tela de aparelhos avisa que não há cifra', { timeout: 60000 }, async t => {
  const lan = Object.values(networkInterfaces()).flatMap(list => list ?? []).find(item => item.family === 'IPv4' && !item.internal)?.address;
  if (!lan) return t.skip('máquina sem interface de rede');
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '0.0.0.0');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  try {
    const origin = `http://${lan}:${address.port}`;
    const registered = await fetch(origin + '/register', { method: 'POST', redirect: 'manual', headers: { Origin: origin },
      body: new URLSearchParams({ name: 'Ana', email: 'ana@example.test', password: 'test-only-passphrase', age: '1' }) });
    assert.equal(registered.status, 303);
    const cookie = registered.headers.getSetCookie()[0].split(';')[0];
    const phones = await (await fetch(origin + '/settings/phones', { headers: { Cookie: cookie } })).text();
    assert.match(phones, /não usa HTTPS: pela rede, senha e textos passam sem cifra/);
    assert.ok(phones.includes(origin + '/link'));
    assert.equal((await raw(address.port, ['GET /health', 'Host: atacante.example'])).status, 421);
  } finally {
    server.closeAllConnections(); server.close(); await db.close();
  }
});
