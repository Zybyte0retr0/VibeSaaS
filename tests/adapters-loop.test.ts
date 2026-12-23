import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Adaptadores de agente no laço contínuo do Bridge (serveRemoteAgent), com o protocolo real e o executável SIMULADO.
const load = (path: string) => import(pathToFileURL(join(process.cwd(), 'apps/bridge/adapters', path)).href);
const { serveRemoteAgent, describeJob } = await load('remote-agent.mjs');
const { createClaudeCodeAdapter } = await load('claude-code.mjs');
const { createCodexAdapter } = await load('codex.mjs');

const agents = [
  { create: createClaudeCodeAdapter, simulator: 'tests/fixtures/claude-sim.mjs', model: 'sonnet', label: /Claude Code/ },
  { create: createCodexAdapter, simulator: 'tests/fixtures/codex-sim.mjs', model: 'default', label: /Codex/ }
];

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(ready: () => boolean | Promise<boolean>) {
  for (let index = 0; index < 500 && !await ready(); index++) await wait(20);
  assert(await ready(), 'não convergiu');
}

for (const agent of agents) {
  test(`laço contínuo com ${agent.create().id}: aprovação a cada mensagem, falha informada e Ctrl+C encerra o processo`, { timeout: 60000 }, async () => {
    const db = await openDatabase();
    const server = createTalkByteServer(db);
    const folder = await mkdtemp(join(tmpdir(), 'talkbyte-loop-'));
    server.listen(0, '127.0.0.1');
    const stopping = new AbortController();
    let serving: Promise<void> | undefined;
    try {
      await once(server, 'listening');
      const address = server.address();
      assert(address && typeof address !== 'string');
      const origin = `http://127.0.0.1:${address.port}`;
      const post = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
        fetch(origin + path, { method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers });
      const account = await post('/register', { name: 'Ana', email: 'ana@example.test', age: '1', password: 'test-only-passphrase' }, { Origin: origin });
      const cookie = account.headers.get('set-cookie')!.split(';')[0];
      const web = { Origin: origin, Cookie: cookie, Accept: 'application/json' };
      const workspace = (await (await fetch(origin + '/', { headers: web })).text()).match(/\/devices\?workspace=([\w-]+)/)![1];
      const page = await (await post('/devices/pair?workspace=' + workspace, { password: 'test-only-passphrase' }, web)).text();
      const code = page.match(/name="pairing-code" readonly value="([\w-]+)"/)![1];
      const device = await (await post('/api/bridge/v1/pair', { code, name: 'PC' })).json() as { id: string; token: string };
      const request = (endpoint: string, fields: Record<string, string>) =>
        post('/api/bridge/v1/agent/' + endpoint, fields, { Authorization: 'Bearer ' + device.token });

      const adapter = agent.create({ command: resolve(agent.simulator) });
      const asked: string[] = [];
      const reports: string[] = [];
      serving = serveRemoteAgent({ request, adapter, model: agent.model, signal: stopping.signal,
        sleep: async (_ms: number, _value: unknown, options: { signal: AbortSignal }) => { await wait(20, undefined, options); },
        report: (code: string) => reports.push(code),
        approve: (job: { prompt: string }) => {
          asked.push(job.prompt);
          assert.match(describeJob({ ...job, id: 'x', device: 'y', expiresAt: Date.now() }, agent.model, adapter.describe), agent.label);
          return job.prompt !== 'recusar';
        } }) as Promise<void>;

      await until(async () => ((await (await fetch(origin + '/agent/chats?workspace=' + workspace, { headers: web })).json()) as { state: string }[])
        .some(chat => chat.state === 'online'));
      const { rows: [chat] } = await db.query<{ id: string }>('SELECT id FROM agent_chat WHERE adapter = $1', [adapter.id]);
      const state = async (id: string) => (await db.query<{ state: string }>('SELECT state FROM agent_job WHERE id = $1', [id])).rows[0].state;
      const send = async (prompt: string) => {
        const response = await post('/agent/start?workspace=' + workspace, { selection: `${device.id}|${agent.model}`, chat: chat.id, prompt }, web);
        assert.equal(response.status, 201);
        return (await response.json() as { session: string }).session;
      };
      for (const [prompt, expected] of [['MODE:ok', 'completed'], ['recusar', 'denied'], ['MODE:auth', 'failed'], ['MODE:ok', 'completed']]) {
        const id = await send(prompt);
        await until(async () => await state(id) === expected);
      }
      assert.deepEqual(asked, ['MODE:ok', 'recusar', 'MODE:auth', 'MODE:ok']);
      assert.deepEqual(reports, ['auth']);

      // Ctrl+C no meio da geração: falha (nunca "concluída"), processo do agente e o neto encerrados e laço terminado.
      const pids = join(folder, 'pids');
      const last = await send('MODE:hang:' + pids);
      let found: number[] = [];
      await until(async () => (found = (await readFile(pids, 'utf8').catch(() => '')).split(' ').filter(Boolean).map(Number)).length === 2);
      stopping.abort();
      await serving;
      assert.equal(await state(last), 'failed');
      await until(() => found.every(pid => !alive(pid)));
    } finally {
      stopping.abort();
      await serving?.catch(() => {});
      server.closeAllConnections();
      server.close();
      await db.close();
      await rm(folder, { recursive: true, force: true });
    }
  });
}
