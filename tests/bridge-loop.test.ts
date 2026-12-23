import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Bridge contínuo (protocolo v2 real, modelo simulado): vários pedidos em sequência, aprovação a cada um, reconexão e parada.
const { serveRemoteAgent, retryDelay } = await import(pathToFileURL(join(process.cwd(), 'apps/bridge/adapters/remote-agent.mjs')).href);

async function until(ready: () => boolean | Promise<boolean>) {
  for (let index = 0; index < 500 && !await ready(); index++) await wait(20);
  assert(await ready(), 'não convergiu');
}

test('espera exponencial limitada a 30 s', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 40].map(retryDelay), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

test('o Bridge continua atendendo: aprovação a cada mensagem, reconexão, Ctrl+C e revogação', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(origin + path, { method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers });
  const stopping = new AbortController();
  let serving: Promise<void> | undefined;
  try {
    const account = await post('/register', { name: 'Ana', email: 'ana@example.test', age: '1', password: 'test-only-passphrase' }, { Origin: origin });
    const cookie = account.headers.get('set-cookie')!.split(';')[0];
    const web = { Origin: origin, Cookie: cookie, Accept: 'application/json' };
    const workspace = (await (await fetch(origin + '/', { headers: web })).text()).match(/\/devices\?workspace=([\w-]+)/)![1];
    const page = await (await post('/devices/pair?workspace=' + workspace, { password: 'test-only-passphrase' }, web)).text();
    const code = page.match(/name="pairing-code" readonly value="([\w-]+)"/)![1];
    const device = await (await post('/api/bridge/v1/pair', { code, name: 'PC' })).json() as { id: string; token: string };

    let outage = 0;
    const grants: Record<string, string>[] = [];
    const request = async (endpoint: string, fields: Record<string, string>) => {
      if (outage > 0 && endpoint === 'next') { outage--; throw new TypeError('rede fora'); }
      const response = await post('/api/bridge/v1/agent/' + endpoint, fields, { Authorization: 'Bearer ' + device.token });
      if (endpoint === 'dispatch') grants.push(fields);
      return response;
    };
    let hold = false;
    const adapter = {
      async *streamText({ prompt, signal, beforeSend }: { prompt: string; signal: AbortSignal; beforeSend: () => Promise<void> }) {
        await beforeSend();
        yield { type: 'text', text: 'resposta de ' + prompt };
        if (hold) await wait(60_000, undefined, { signal });
      }
    };
    const asked: string[] = [];
    const delays: number[] = [];
    const lines: string[] = [];
    const sleep = async (ms: number, _value: unknown, options: { signal: AbortSignal }) => {
      if (ms >= 1000) delays.push(ms);
      await wait(20, undefined, options);
    };
    serving = serveRemoteAgent({ request, adapter, model: 'fixture', signal: stopping.signal, sleep, log: (line: string) => lines.push(line),
      approve: (job: { prompt: string }) => { asked.push(job.prompt); return job.prompt !== 'recusar'; } }) as Promise<void>;

    const announced = async () => ((await (await fetch(origin + '/agent/chats?workspace=' + workspace, { headers: web })).json()) as { state: string }[])
      .some(chat => chat.state === 'online');
    await until(announced);
    const state = async (id: string) => (await db.query<{ state: string }>('SELECT state FROM agent_job WHERE id = $1', [id])).rows[0].state;
    const send = async (prompt: string) => {
      const response = await post('/agent/start?workspace=' + workspace, { selection: device.id + '|fixture', prompt }, web);
      assert.equal(response.status, 201);
      return (await response.json() as { session: string }).session;
    };
    const ended = async (prompt: string, expected: string) => {
      const id = await send(prompt);
      await until(async () => await state(id) === expected);
    };
    await ended('primeira', 'completed');
    await ended('recusar', 'denied');
    await ended('terceira', 'completed');
    assert.deepEqual(asked, ['primeira', 'recusar', 'terceira']);
    // A concessão continua de uso único: reapresentar a primeira é recusado.
    assert.equal((await request('dispatch', grants[0])).status, 409);
    grants.pop();

    outage = 4;
    await until(() => outage === 0 && lines.includes('Conexão restabelecida.'));
    assert.deepEqual(delays.slice(0, 4), [1000, 2000, 4000, 8000]);
    await ended('depois da queda', 'completed');

    // Ctrl+C no meio da geração: a tentativa vira falha (nunca "concluída" com texto pela metade) e o laço termina.
    hold = true;
    const last = await send('interrompida');
    await until(async () => await state(last) === 'running' && grants.length === 4);
    await wait(200);
    stopping.abort();
    await serving;
    assert.equal(await state(last), 'failed');

    // Dispositivo revogado: o laço não insiste.
    assert.equal((await post('/devices/revoke?workspace=' + workspace, { id: device.id }, web)).status, 303);
    await assert.rejects(serveRemoteAgent({ request, adapter, model: 'fixture', approve: () => true, signal: new AbortController().signal }) as Promise<void>,
      /revogado/);
  } finally {
    stopping.abort();
    await serving?.catch(() => {});
    server.close();
    server.closeAllConnections();
    await db.close();
  }
});
