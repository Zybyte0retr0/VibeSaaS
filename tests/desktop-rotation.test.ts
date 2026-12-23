import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// O Bridge do aplicativo troca a credencial quando o servidor pede e passa a usar a nova, também depois de mudar a porta local.
test('app de computador: a credencial troca sozinha e os pedidos seguintes usam a nova', { timeout: 60_000, skip: process.platform === 'win32' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'talkbyte-app-rotation-'));
  process.env.TALKBYTE_BRIDGE_DIR = directory;
  t.after(() => rm(directory, { recursive: true, force: true }));
  const load = (file: string) => import(pathToFileURL(join(process.cwd(), 'apps/bridge', file)).href);
  const { createAppAgent } = await load('app-agent.mjs');
  const { writeDevice } = await load('private-device.mjs');
  const old = 'a'.repeat(43);
  await writeDevice('http://127.0.0.1:1', old); // porta de uma abertura anterior
  let valid = old;
  const after: string[] = [];
  const fetcher = async (url: URL, options: { headers: Record<string, string>; body?: URLSearchParams }) => {
    assert.equal(url.origin, 'http://127.0.0.1:2');
    assert.equal(options.headers['X-TalkByte-Desktop'], 'chave');
    const token = options.headers.Authorization.slice(7);
    if (url.pathname.endsWith('/rotate')) {
      if (token !== valid) return new Response(null, { status: 401 });
      const next = options.body?.get('next');
      if (next) valid = next;
      return Response.json(next ? { due: false, applied: true } : { due: valid === old, applied: false });
    }
    if (valid !== old) after.push(token);
    return new Response(null, { status: 204 });
  };
  const agent = createAppAgent({ send: () => {}, fetcher, pause: 50, adapter: {
    detect: async () => ({ available: true }), models: async () => ['falso:latest'] } });
  await agent.receive({ type: 'configure', origin: 'http://127.0.0.1:2', key: 'chave', model: 'falso:latest', enabled: true });
  for (let tries = 0; !after.length && tries < 400; tries++) await wait(50);
  await agent.receive({ type: 'stop' });
  assert.notEqual(valid, old);
  assert(after.length && after.every(token => token === valid));
  assert.equal(JSON.parse(await readFile(join(directory, 'device.json'), 'utf8')).token, valid);
});
