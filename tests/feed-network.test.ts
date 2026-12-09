import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFeedReader, requirePublicIPv4 } from '../apps/web/src/feed-network.ts';

function fixture(status = 200, fields: { location?: string; encoding?: string; size?: number; contentLength?: string } = {}) {
  async function* body() { yield fields.size ? Buffer.alloc(fields.size) : Buffer.from('<rss/>'); }
  return { status, ...fields, body: body(), close() {} };
}

test('feed reader refuses incompatible origins and non-public address families', async () => {
  for (const address of ['127.0.0.1', '169.254.169.254', '10.0.0.1', '100.64.0.1', '198.18.0.1', '::1', '::ffff:127.0.0.1']) {
    assert.throws(() => requirePublicIPv4([address]));
    assert.throws(() => requirePublicIPv4(['93.184.215.14', address]));
  }
  assert.equal(requirePublicIPv4(['93.184.215.14']), '93.184.215.14');
  const read = createFeedReader(['https://feed.example.test'], {
    resolve: async () => { throw new Error('A política de URL deveria impedir a resolução'); }
  });
  for (const url of [
    'http://feed.example.test/feed',
    'https://feed.example.test:8443/feed',
    'https://user@feed.example.test/feed',
    'https://other.example.test/feed',
    'https://127.0.0.1/feed'
  ]) await assert.rejects(() => read(url), /destino requer|lista permitida/);
});

test('each redirect is resolved again and pins the validated address', async () => {
  const addresses = ['93.184.215.14', '93.184.215.15'];
  const passed: string[] = [];
  const read = createFeedReader(['https://feed.example.test'], {
    resolve: async () => [addresses.shift()!],
    transport: async (url, address) => {
      passed.push(address);
      return url.pathname === '/first' ? fixture(302, { location: '/second' }) : fixture();
    }
  });
  assert.equal(await read('https://feed.example.test/first'), '<rss/>');
  assert.deepEqual(passed, ['93.184.215.14', '93.184.215.15']);
  let resolution = 0;
  const rejectChangedAddress = createFeedReader(['https://feed.example.test'], {
    resolve: async () => [++resolution === 1 ? '93.184.215.14' : '192.168.0.1'],
    transport: async () => fixture(302, { location: '/second' })
  });
  await assert.rejects(() => rejectChangedAddress('https://feed.example.test/first'), /destino não permitido/);
});

test('feed reader bounds redirects and response bodies and always closes the response', async () => {
  for (const response of [
    fixture(302, { location: '/again' }),
    fixture(302, { location: 'https://other.example.test/feed' }),
    fixture(200, { encoding: 'gzip' }),
    fixture(200, { size: 256 * 1024 + 1 }),
    fixture(200, { contentLength: String(256 * 1024 + 1) })
  ]) {
    let closed = 0;
    const read = createFeedReader(['https://feed.example.test'], {
      resolve: async () => ['93.184.215.14'],
      transport: async () => ({ ...response, close: () => { closed++; } })
    });
    await assert.rejects(() => read('https://feed.example.test/feed'), /fora da|acima do limite|incompatível/);
    assert.equal(closed, response.location === '/again' ? 4 : 1);
  }
});

test('feed reader rejects concurrent requests beyond four without leaking slots', async () => {
  let release: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const read = createFeedReader(['https://feed.example.test'], {
    resolve: async () => { await gate; return ['93.184.215.14']; },
    transport: async () => fixture()
  });
  const url = 'https://feed.example.test/feed';
  const running = Array.from({ length: 4 }, () => read(url));
  await assert.rejects(() => read(url), /Limite de consultas/);
  release!();
  assert.deepEqual(await Promise.all(running), Array(4).fill('<rss/>'));
  assert.equal(await read(url), '<rss/>');
});
