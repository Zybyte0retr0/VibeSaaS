import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Adaptadores REAIS do Bridge no mesmo computador, com os simuladores: Ollama com transporte local em memória e o binário `claude`
// e `codex` de tests/fixtures. Nenhuma CLI, conta, modelo ou rede externa.
const load = (path: string) => import(pathToFileURL(join(process.cwd(), 'apps/bridge/adapters', path)).href);
const { executeRemoteAgent } = await load('remote-agent.mjs');
const { createOllamaAdapter } = await load('ollama.mjs');
const { createClaudeCodeAdapter } = await load('claude-code.mjs');
const { createCodexAdapter } = await load('codex.mjs');

const ollama = () => createOllamaAdapter({ transport: async (url: URL) => new Response(url.pathname === '/api/tags'
  ? JSON.stringify({ models: [{ name: 'llama3', model: 'llama3', size: 1, digest: 'a'.repeat(64), details: { format: 'gguf' } }] })
  : JSON.stringify({ message: { content: 'resposta-do-ollama' }, done: false }) + '\n' + JSON.stringify({ done: true }) + '\n') });

test('Ollama, Claude Code e Codex no mesmo computador respondem em chats simultâneos, sem misturar', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    const post = (path: string, fields: Record<string, string>, cookie = '', headers: Record<string, string> = {}) => fetch(origin + path, {
      method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: origin, Cookie: cookie, ...headers } });
    const get = (path: string, cookie: string) => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
    const registered = await post('/register', { name: 'Ana', email: 'ana@example.test', age: '1', password: 'test-only-passphrase' });
    const cookie = registered.headers.get('set-cookie')!.split(';')[0];
    const scope = '?workspace=' + (await (await get('/', cookie)).text()).match(/\/devices\?workspace=([\w-]+)/)![1];
    const code = (await (await post('/devices/pair' + scope, { password: 'test-only-passphrase' }, cookie)).text()).match(/name="pairing-code" readonly value="([\w-]+)"/)![1];
    const device = await (await fetch(origin + '/api/bridge/v1/pair', { method: 'POST', body: new URLSearchParams({ code, name: 'PC' }) })).json() as { id: string; token: string };
    const request = (endpoint: string, fields: Record<string, string>) => fetch(origin + '/api/bridge/v1/agent/' + endpoint, {
      method: 'POST', body: new URLSearchParams(fields), headers: { Authorization: 'Bearer ' + device.token } });

    const bridges = [
      { adapter: ollama(), model: 'llama3', prompt: 'oi ollama', answer: 'resposta-do-ollama' },
      { adapter: createClaudeCodeAdapter({ command: resolve('tests/fixtures/claude-sim.mjs') }), model: 'sonnet', prompt: 'MODE:ok', answer: 'Olá, mundo!' },
      { adapter: createCodexAdapter({ command: resolve('tests/fixtures/codex-sim.mjs') }), model: 'default', prompt: 'MODE:ok', answer: 'Olá, mundo!' }
    ].map(item => ({ ...item, tag: item.adapter.id === 'ollama' ? {} as Record<string, string> : { adapter: item.adapter.id as string } }));
    for (const item of bridges) assert.equal((await request('next', { model: item.model, ...item.tag })).status, 204);
    const chats = await (await get('/agent/chats' + scope, cookie)).json() as unknown[];
    assert.equal(chats.length, bridges.length);

    const sent = [];
    for (const item of bridges) {
      const { rows: [chat] } = await db.query<{ id: string }>('SELECT id FROM agent_chat WHERE adapter = $1', [item.adapter.id]);
      const response = await post('/agent/start' + scope, { selection: `${device.id}|${item.model}`, chat: chat.id, prompt: item.prompt }, cookie, { Accept: 'application/json' });
      assert.equal(response.status, 201);
      sent.push({ ...item, ...await response.json() as { session: string; events: string } });
    }
    // Só libera a aprovação quando todos os Bridges já pegaram a sua tarefa: as execuções ficam ativas ao mesmo tempo.
    let waiting = bridges.length;
    let release = () => {};
    const together = new Promise<void>(done => { release = done; });
    const approve = async () => { if (!--waiting) release(); await together; return true; };
    const results = await Promise.all(sent.map(item => executeRemoteAgent({ request, adapter: item.adapter, model: item.model, approve })));
    assert.deepEqual(results, sent.map(() => 'completed'));
    for (const item of sent) {
      const reader = (await get(item.events, cookie)).body!.getReader();
      const decoder = new TextDecoder();
      let frames = '';
      while (!frames.includes('event: closed')) {
        const next = await reader.read();
        if (next.done) break;
        frames += decoder.decode(next.value, { stream: true });
      }
      await reader.cancel();
      const text = [...frames.matchAll(/^data: (.+)$/gm)].map(match => (JSON.parse(match[1]) as { text?: string }).text ?? '').join('');
      assert.equal(text, item.answer);
    }
    const { rows } = await db.query<{ adapter: string; state: string }>('SELECT adapter, state FROM agent_job ORDER BY adapter');
    assert.deepEqual(rows, sent.map(item => ({ adapter: item.adapter.id as string, state: 'completed' })).sort((a, b) => a.adapter.localeCompare(b.adapter)));
  } finally {
    server.closeAllConnections();
    server.close();
    await db.close();
  }
});
