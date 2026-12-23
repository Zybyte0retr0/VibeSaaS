import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { AgentSessions, maxActiveJobsPerOwner } from '../apps/web/src/agent-sessions.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Dois Bridges (protocolo v2 real) no MESMO computador, um por adaptador. O segundo adaptador é simulado: o servidor do ensaio aceita
// `claude-code` e o banco temporário recebe o CHECK que a migração do adaptador (#132) vai trazer. PGlite sempre; PostgreSQL com socket.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };
async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'adapters_' + randomBytes(6).toString('hex');
  const admin = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => { await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}
const two = ['ollama', 'claude-code'];
async function allowSecondAdapter(db: Database) {
  await db.query('ALTER TABLE agent_job DROP CONSTRAINT agent_job_adapter_check');
  await db.query("ALTER TABLE agent_job ADD CONSTRAINT agent_job_adapter_check CHECK (adapter IN ('ollama', 'claude-code'))");
}

const { executeRemoteAgent } = await import(pathToFileURL(join(process.cwd(), 'apps/bridge/adapters/remote-agent.mjs')).href);

// Modelo simulado: cada `say` vira um trecho; `done` conclui. O `id` é o que o Bridge envia como adaptador.
function model(id?: string) {
  const queue: (string | null)[] = [];
  let wake = () => {};
  const push = (item: string | null) => { queue.push(item); wake(); };
  return {
    say: (text: string) => push(text),
    done: () => push(null),
    adapter: {
      ...(id ? { id } : {}),
      async *streamText({ signal, beforeSend }: { signal: AbortSignal; beforeSend: () => Promise<void> }) {
        await beforeSend();
        for (;;) {
          while (!queue.length) {
            signal.throwIfAborted();
            await new Promise<void>(resolve => { wake = resolve; signal.addEventListener('abort', () => resolve(), { once: true }); });
          }
          const item = queue.shift();
          if (item === null || item === undefined) return;
          yield { type: 'text', text: item };
        }
      }
    }
  };
}

// Relógio adiantável: os anúncios vencem em 10 s sem o teste esperar de verdade.
function clock(context: TestContext) {
  const real = Date.now.bind(Date);
  let ahead = 0;
  context.mock.method(Date, 'now', () => real() + ahead);
  return (ms: number) => { ahead += ms; };
}

async function harness(open: () => Promise<Opened>, adapters: readonly string[] | null = two) {
  const opened = await open();
  const db = opened.db;
  if (adapters) await allowSecondAdapter(db);
  const server = createTalkByteServer(db, undefined, undefined, undefined, undefined, undefined, adapters ?? undefined);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, cookie = '', headers: Record<string, string> = {}) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: origin, Cookie: cookie, ...headers }
  });
  const get = (path: string, cookie: string, headers: Record<string, string> = {}) =>
    fetch(origin + path, { headers: { Cookie: cookie, ...headers }, redirect: 'manual' });
  const api = (path: string, fields: Record<string, string>, bearer = '') => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), headers: bearer ? { Authorization: 'Bearer ' + bearer } : {}
  });
  const register = async (name: string) => {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, age: '1', password: 'test-only-passphrase' });
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const home = await (await get('/', cookie)).text();
    const workspace = home.match(/\/devices\?workspace=([\w-]+)/)![1];
    return { name, cookie, workspace, scope: '?workspace=' + workspace };
  };
  type Owner = Awaited<ReturnType<typeof register>>;
  const computer = async (owner: Owner, name: string) => {
    const page = await post('/devices/pair' + owner.scope, { password: 'test-only-passphrase' }, owner.cookie);
    const code = (await page.text()).match(/name="pairing-code" readonly value="([\w-]+)"/)![1];
    const device = await (await api('/api/bridge/v1/pair', { code, name })).json() as { id: string; token: string };
    // Um processo do Bridge: mesma credencial do computador, adaptador e modelo próprios. O Ollama não envia o campo (Bridge antigo).
    const bridge = (adapter: string, modelName: string) => {
      const request = (endpoint: string, fields: Record<string, string>) => api('/api/bridge/v1/agent/' + endpoint, fields, device.token);
      const tag: Record<string, string> = adapter === 'ollama' ? {} : { adapter };
      return {
        adapter, model: modelName, request,
        announce: async () => assert.equal((await request('next', { model: modelName, ...tag })).status, 204),
        next: () => request('next', { model: modelName, ...tag }),
        work: (ai: unknown) => executeRemoteAgent({ request, adapter: ai, model: modelName, approve: () => true }) as Promise<string>
      };
    };
    return { ...device, owner, name, bridge };
  };
  const chats = async (owner: Owner) => await (await get('/agent/chats' + owner.scope, owner.cookie)).json() as { id: string; state: string }[];
  const chatOf = async (device: string, adapter: string, modelName: string) => {
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM agent_chat WHERE device_id = $1 AND adapter = $2 AND model = $3', [device, adapter, modelName]);
    return row.id;
  };
  const stateOf = async (owner: Owner, chat: string) => (await chats(owner)).find(item => item.id === chat)!.state;
  const start = (owner: Owner, device: string, modelName: string, chat: string | undefined, prompt: string) =>
    post('/agent/start' + owner.scope, { selection: `${device}|${modelName}`, ...(chat ? { chat } : {}), prompt }, owner.cookie, { Accept: 'application/json' });
  const send = async (owner: Owner, device: string, modelName: string, chat: string, prompt: string) => {
    const response = await start(owner, device, modelName, chat, prompt);
    assert.equal(response.status, 201);
    return await response.json() as { session: string; events: string };
  };
  const stream = async (path: string, cookie: string, headers: Record<string, string> = {}) => {
    const response = await get(path, cookie, headers);
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const until = async (needle: string) => {
      while (!text.includes(needle)) {
        const next = await reader.read();
        if (next.done) break;
        text += decoder.decode(next.value, { stream: true });
      }
      assert(text.includes(needle), `faltou ${needle} em ${text}`);
      return text;
    };
    return { until, close: () => reader.cancel() };
  };
  const close = async () => { server.close(); server.closeAllConnections(); await opened.close(); };
  return { db, post, get, api, register, computer, chats, chatOf, stateOf, start, send, stream, close };
}
const ids = (frames: string) => [...frames.matchAll(/^id: (\d+)$/gm)].map(match => Number(match[1]));

const engines = [['PGlite', pglite, false], ['PostgreSQL', postgres, !socket]] as const;
for (const [engine, open, skip] of engines) {
  test(`${engine}: dois adaptadores no mesmo computador respondem ao mesmo tempo, sem misturar, e a retomada usa o cursor`, { skip, timeout: 60000 }, async () => {
    const h = await harness(open);
    try {
      const ana = await h.register('Ana');
      const pc = await h.computer(ana, 'PC de casa');
      // Mesmo nome de modelo nos dois: quem decide o adaptador é o chat.
      const local = pc.bridge('ollama', 'default');
      const claude = pc.bridge('claude-code', 'default');
      await local.announce(); await claude.announce(); await local.announce();
      assert.deepEqual((await h.chats(ana)).map(item => item.state), ['online', 'online']);
      const chatLocal = await h.chatOf(pc.id, 'ollama', 'default');
      const chatClaude = await h.chatOf(pc.id, 'claude-code', 'default');
      // Sem o chat, o pedido é ambíguo e o servidor não escolhe.
      assert.equal((await h.start(ana, pc.id, 'default', undefined, 'sem chat')).status, 409);
      const first = await h.send(ana, pc.id, 'default', chatLocal, 'para-o-ollama');
      assert.equal(await h.stateOf(ana, chatLocal), 'busy');
      assert.equal(await h.stateOf(ana, chatClaude), 'online', 'o outro adaptador segue livre');
      const second = await h.send(ana, pc.id, 'default', chatClaude, 'para-o-claude');
      // Credencial no texto: volta ao chat de onde saiu, não a outro com o mesmo modelo.
      const blocked = await h.post('/agent/start' + ana.scope, { selection: `${pc.id}|default`, chat: chatClaude, prompt: 'use a chave AKIA' + 'A1B2C3D4E5F6G7H8' }, ana.cookie);
      assert.equal(blocked.status, 303);
      assert.match(blocked.headers.get('location')!, new RegExp(`&chat=${chatClaude}&blocked=1$`));
      // Uma execução por computador e adaptador.
      assert.equal((await h.start(ana, pc.id, 'default', chatLocal, 'de novo')).status, 409);

      // Cada Bridge recebe só a própria tarefa; o outro adaptador não concede nem despacha.
      const envelope = await (await claude.next()).json() as Record<string, unknown>;
      assert.deepEqual([envelope.id, envelope.adapter, envelope.prompt], [second.session, 'claude-code', 'para-o-claude']);
      const old = await (await local.next()).json() as Record<string, unknown>;
      assert.deepEqual([old.id, 'adapter' in old, old.version], [first.session, false, 2], 'envelope do Ollama não muda');
      const scope = { id: second.session, operation: 'agent.text.generate', model: 'default' };
      assert.equal((await claude.request('grant', scope)).status, 409);
      assert.equal((await claude.request('grant', { ...scope, adapter: 'codex' })).status, 400);
      assert.equal((await claude.request('next', { model: 'default', adapter: 'codex' })).status, 400);

      const a = await h.stream(first.events, ana.cookie);
      const b = await h.stream(second.events, ana.cookie);
      const left = model('ollama');
      const right = model('claude-code');
      const workers = [local.work(left.adapter), claude.work(right.adapter)];
      left.say('resposta-ollama-1 '); right.say('resposta-claude-1 ');
      const seen = await a.until('resposta-ollama-1'); await b.until('resposta-claude-1');
      const cursor = String(ids(seen).at(-1));
      await a.close();
      left.say('resposta-ollama-2');
      const resumed = await h.stream(first.events, ana.cookie, { 'Last-Event-ID': cursor });
      await resumed.until('resposta-ollama-2');
      right.say('resposta-claude-2');
      left.done(); right.done();
      assert.deepEqual(await Promise.all(workers), ['completed', 'completed']);
      const localFrames = await resumed.until('event: closed');
      const claudeFrames = await b.until('event: closed');
      assert(!localFrames.includes('resposta-claude') && !claudeFrames.includes('resposta-ollama'));
      assert(!localFrames.includes('resposta-ollama-1') && ids(localFrames).every(id => id > Number(cursor)));
      const { rows } = await h.db.query<{ adapter: string; state: string; chat_id: string }>('SELECT adapter, state, chat_id FROM agent_job ORDER BY adapter');
      assert.deepEqual(rows, [{ adapter: 'claude-code', state: 'completed', chat_id: chatClaude }, { adapter: 'ollama', state: 'completed', chat_id: chatLocal }]);
    } finally { await h.close(); }
  });

  test(`${engine}: desconectar um adaptador não derruba o outro; aviso de limite e revogação atingem o certo`, { skip, timeout: 60000 }, async context => {
    const advance = clock(context);
    const h = await harness(open);
    try {
      const ana = await h.register('Ana');
      const bia = await h.register('Bia');
      const pc = await h.computer(ana, 'PC de casa');
      const local = pc.bridge('ollama', 'llama');
      const claude = pc.bridge('claude-code', 'opus');
      await local.announce(); await claude.announce();
      await h.chats(ana);
      const chatLocal = await h.chatOf(pc.id, 'ollama', 'llama');
      const chatClaude = await h.chatOf(pc.id, 'claude-code', 'opus');

      const sample = { provider: 'claude-code', model: 'opus', cycle: '1', state: 'limited', observedAt: String(Date.now()) };
      assert.equal((await claude.request('limit', sample)).status, 204);
      assert.deepEqual([await h.stateOf(ana, chatClaude), await h.stateOf(ana, chatLocal)], ['limited', 'online']);

      // O Claude Code para de consultar; só o anúncio dele vence.
      advance(9_000);
      await local.announce();
      advance(2_000);
      assert.deepEqual([await h.stateOf(ana, chatClaude), await h.stateOf(ana, chatLocal)], ['offline', 'online']);
      assert.equal((await h.start(ana, pc.id, 'opus', chatClaude, 'x')).status, 409);
      await h.send(ana, pc.id, 'llama', chatLocal, 'segue funcionando');

      // Volta a anunciar e roda junto com a tarefa que o Ollama ainda tem pendente.
      await claude.announce();
      await h.send(ana, pc.id, 'opus', chatClaude, 'voltei');
      // Uma linha por computador, mesmo com duas tarefas ativas.
      const devices = await (await h.get('/devices' + ana.scope, ana.cookie)).text();
      assert.equal(devices.split('<strong>PC de casa</strong>').length - 1, 1);
      assert.match(devices, /claude-code · Aguardando aprovação · ollama · Aguardando aprovação/);
      const panel = await (await h.get('/settings/integrations', ana.cookie)).text();
      assert.equal(panel.split(`id="device-${pc.id}"`).length - 1, 1);
      assert.match(panel, /claude-code · modelo anunciado agora: <code>opus<\/code><br>ollama · modelo anunciado agora: <code>llama<\/code>/);

      // Celular ligado ao computador: os dois chats, e o envio segue para o adaptador do chat.
      const login = await h.post('/login', { email: 'ana@example.test', password: 'test-only-passphrase' });
      const phoneSession = login.headers.get('set-cookie')!.split(';')[0];
      const issued = await (await h.post('/settings/phones/code', { device: pc.id }, ana.cookie)).text();
      const redeemed = await h.post('/link', { code: issued.match(/data-pair-code>([0-9A-Z]{4}-[0-9A-Z]{4})</)![1], label: 'Celular' }, phoneSession);
      assert.equal(redeemed.status, 303);
      const phone = [phoneSession, ...redeemed.headers.getSetCookie().map(line => line.split(';')[0])].join('; ');
      const { pending } = await (await h.get('/settings/phones/status', ana.cookie)).json() as { pending: string[] };
      assert.equal((await h.post('/settings/phones/decide', { id: pending[0], decision: 'allow' }, ana.cookie)).status, 200);
      const phoneOwner = { ...ana, cookie: phone };
      assert.equal((await h.chats(phoneOwner)).length, 2);
      await h.db.query("UPDATE agent_job SET state = 'cancelled', finished_at = now()");
      await claude.announce(); await local.announce();
      const fromPhone = await h.send(phoneOwner, pc.id, 'opus', chatClaude, 'do celular');
      assert.equal((await local.next()).status, 204, 'o Ollama não recebe a tarefa do outro adaptador');
      assert.equal(((await (await claude.next()).json()) as { id: string }).id, fromPhone.session);
      await h.send(phoneOwner, pc.id, 'llama', chatLocal, 'do celular também');

      // Outra conta não vê nem usa nenhum dos dois.
      assert.deepEqual(await h.chats(bia), []);
      for (const chat of [chatLocal, chatClaude]) {
        assert.equal((await h.get(`/agent${bia.scope}&chat=${chat}`, bia.cookie)).status, 404);
        assert.equal((await h.start(bia, pc.id, 'opus', chat, 'x')).status, 400);
      }
      assert.equal((await h.post('/devices/revoke' + ana.scope, { id: pc.id }, ana.cookie)).status, 303);
      const { rows } = await h.db.query<{ state: string }>('SELECT state FROM agent_job ORDER BY state');
      assert.deepEqual(rows.map(row => row.state), ['cancelled', 'cancelled', 'revoked', 'revoked']);
      assert.equal((await local.next()).status, 401);
      assert.equal((await claude.next()).status, 401);
    } finally { await h.close(); }
  });

  test(`${engine}: pedidos simultâneos respeitam um por adaptador, o teto da conta e as permissões do computador`, { skip, timeout: 60000 }, async () => {
    const h = await harness(open);
    try {
      const ana = await h.register('Ana');
      const computers = [];
      for (const name of ['A', 'B', 'C']) computers.push(await h.computer(ana, name));
      const bridges = computers.flatMap(pc => two.map(adapter => ({ pc, bridge: pc.bridge(adapter, 'm') })));
      for (const { bridge } of bridges) await bridge.announce();
      await h.chats(ana);
      const targets = await Promise.all(bridges.map(async ({ pc, bridge }) => ({ pc, chat: await h.chatOf(pc.id, bridge.adapter, 'm') })));
      // Dois pedidos para cada um dos seis destinos, todos juntos.
      const results = await Promise.all([...targets, ...targets].map(({ pc, chat }) => h.start(ana, pc.id, 'm', chat, 'x')));
      assert.equal(results.filter(response => response.status === 201).length, maxActiveJobsPerOwner);
      assert(results.every(response => [201, 409].includes(response.status)));
      const { rows } = await h.db.query<{ total: number }>('SELECT count(DISTINCT (device_id, adapter))::int AS total FROM agent_job');
      assert.equal(rows[0].total, maxActiveJobsPerOwner);

      // Pausar o computador vale para os dois adaptadores.
      await h.db.query("UPDATE agent_job SET state = 'cancelled', finished_at = now()");
      assert.equal((await h.post('/settings/integrations/pause', { id: computers[0].id, mode: 'pause' }, ana.cookie)).status, 303);
      for (const { pc, chat } of targets.slice(0, 2)) assert.equal((await h.start(ana, pc.id, 'm', chat, 'x')).status, 403);
    } finally { await h.close(); }
  });

  test(`${engine}: sem o segundo adaptador instalado, o servidor recusa o anúncio e o Bridge antigo segue igual`, { skip, timeout: 60000 }, async () => {
    const h = await harness(open, null);
    try {
      const ana = await h.register('Ana');
      const pc = await h.computer(ana, 'PC');
      assert.equal((await pc.bridge('claude-code', 'opus').next()).status, 400);
      assert.equal((await pc.bridge('qualquer', 'm').next()).status, 400);
      const local = pc.bridge('ollama', 'llama');
      await local.announce();
      await h.chats(ana);
      const attempt = await h.send(ana, pc.id, 'llama', await h.chatOf(pc.id, 'ollama', 'llama'), 'oi');
      const ai = model();
      const worker = local.work(ai.adapter);
      ai.say('ok'); ai.done();
      assert.equal(await worker, 'completed');
      assert.equal((await h.get(attempt.events, ana.cookie)).status, 200);
      const agents = new AgentSessions(h.db);
      assert.equal(agents.advertise(pc.id, 'opus', 'dono', 'claude-code'), false);
      assert.deepEqual(agents.announced(pc.id), []);
    } finally { await h.close(); }
  });
}
