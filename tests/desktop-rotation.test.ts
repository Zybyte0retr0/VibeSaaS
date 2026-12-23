import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// A pasta é lida uma vez, ao carregar o módulo: os dois testes usam a mesma, só com dados sintéticos.
const directory = await mkdtemp(join(tmpdir(), 'talkbyte-app-rotation-'));
process.env.TALKBYTE_BRIDGE_DIR = directory;
after(() => rm(directory, { recursive: true, force: true }));

// O Bridge do aplicativo troca a credencial quando o servidor pede e passa a usar a nova, também depois de mudar a porta local.
test('app de computador: a credencial troca sozinha e os pedidos seguintes usam a nova', { timeout: 60_000, skip: process.platform === 'win32' }, async () => {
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

// Fechar o app no meio de uma troca não pode deixar a trava para trás (a próxima abertura esperaria 90 s por ela).
test('app de computador: fechar no meio da troca solta a trava, e desligar apaga também as sobras', { timeout: 30_000, skip: process.platform === 'win32' }, async () => {
  await rm(join(directory, 'device.json'), { force: true });
  const load = (file: string) => import(pathToFileURL(join(process.cwd(), 'apps/bridge', file)).href);
  const { createAppAgent } = await load('app-agent.mjs');
  const { writeDevice } = await load('private-device.mjs');
  await writeDevice('http://127.0.0.1:1', 'a'.repeat(43));
  let hung = false;
  const fetcher = async (url: URL, options: { body?: URLSearchParams; signal: AbortSignal }) => {
    if (!url.pathname.endsWith('/rotate')) return new Response(null, { status: 204 });
    if (!options.body?.get('next') && !(await readFile(join(directory, 'device.json'), 'utf8')).includes('next')) {
      return Response.json({ due: true, applied: false });
    }
    hung = true; // O servidor não responde à troca.
    options.signal.throwIfAborted();
    return new Promise<Response>((_resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)));
  };
  const agent = createAppAgent({ send: () => {}, fetcher, pause: 50, adapter: {
    detect: async () => ({ available: true }), models: async () => ['falso:latest'] } });
  await agent.receive({ type: 'configure', origin: 'http://127.0.0.1:2', key: 'chave', model: 'falso:latest', enabled: true });
  for (let tries = 0; !hung && tries < 200; tries++) await wait(25);
  assert(hung);
  const started = Date.now();
  await agent.receive({ type: 'stop' });
  assert(Date.now() - started < 1500, 'o encerramento esperou a troca');
  assert.deepEqual((await readdir(directory)).sort(), ['device.json']);
  await writeFile(join(directory, 'device.0123456789ab.tmp'), 'sobra sintética', { mode: 0o600 });
  await agent.receive({ type: 'unlink', id: 1 });
  assert.deepEqual(await readdir(directory), []);
});
