import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { eraseDueAccount, exportChunks } from '../apps/web/src/account-data.ts';
import { AgentSessions, maxActiveJobsPerOwner } from '../apps/web/src/agent-sessions.ts';
import { setRetention } from '../apps/web/src/agent-chats.ts';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// A3 · Chat individual por IA (migração 1067). Contas, computadores e textos sintéticos; o Bridge e o protocolo v2 são os reais, o modelo é
// simulado. PGlite sempre; PostgreSQL com TALKBYTE_TEST_SOCKET.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };
async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'chats_' + randomBytes(6).toString('hex');
  const admin = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => { await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}

const { executeRemoteAgent } = await import(pathToFileURL(join(process.cwd(), 'apps/bridge/adapters/remote-agent.mjs')).href);

// Modelo simulado: cada `say` vira um trecho; `done` conclui. Respeita o cancelamento do Bridge.
function model() {
  const queue: (string | null)[] = [];
  let wake = () => {};
  const push = (item: string | null) => { queue.push(item); wake(); };
  return {
    say: (text: string) => push(text),
    done: () => push(null),
    adapter: {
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

async function harness(open: () => Promise<Opened>) {
  const opened = await open();
  const db = opened.db;
  const server = createTalkByteServer(db);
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
    const { rows: [{ id }] } = await db.query<{ id: string }>('SELECT owner_id AS id FROM workspace WHERE id = $1', [workspace]);
    return { id, cookie, token: cookie.split('=')[1], workspace, scope: '?workspace=' + workspace };
  };
  type Owner = Awaited<ReturnType<typeof register>>;
  const pair = async (owner: Owner, name: string, modelName = 'fixture-local') => {
    const page = await post('/devices/pair' + owner.scope, { password: 'test-only-passphrase' }, owner.cookie);
    const code = (await page.text()).match(/name="pairing-code" readonly value="([\w-]+)"/)![1];
    const device = await (await api('/api/bridge/v1/pair', { code, name })).json() as { id: string; token: string };
    const request = (endpoint: string, fields: Record<string, string>) => api('/api/bridge/v1/agent/' + endpoint, fields, device.token);
    const announce = async () => assert.equal((await request('next', { model: modelName })).status, 204);
    await announce();
    return { ...device, owner, model: modelName, request, announce, selection: `${device.id}|${modelName}` };
  };
  type Device = Awaited<ReturnType<typeof pair>>;
  const states = async (owner: Owner) => await (await get('/agent/chats' + owner.scope, owner.cookie)).json() as { id: string; state: string }[];
  const chatOf = async (device: Device) => {
    await states(device.owner);
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM agent_chat WHERE device_id = $1 AND model = $2', [device.id, device.model]);
    return row.id;
  };
  const send = async (device: Device, chat: string, prompt: string) => {
    const response = await post('/agent/start' + device.owner.scope, { selection: device.selection, chat, prompt }, device.owner.cookie, { Accept: 'application/json' });
    assert.equal(response.status, 201);
    return await response.json() as { session: string; events: string; sent: string };
  };
  // O Bridge de verdade (protocolo v2) com aprovação local simulada.
  const work = (device: Device, adapter: unknown) =>
    executeRemoteAgent({ request: device.request, adapter, model: device.model, approve: () => true }) as Promise<string>;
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
    return { until, text: () => text, close: () => reader.cancel() };
  };
  const stored = async () => (await db.query<{ chat_id: string; role: string; body: string }>(
    'SELECT chat_id, role, body FROM agent_chat_message ORDER BY created_at, id')).rows;
  const close = async () => { server.close(); server.closeAllConnections(); await opened.close(); };
  return { db, post, get, register, pair, states, chatOf, send, work, stream, stored, close };
}

const ids = (frames: string) => [...frames.matchAll(/^id: (\d+)$/gm)].map(match => Number(match[1]));

// Nenhuma coluna de texto de nenhuma tabela contém o marcador.
async function absentEverywhere(db: Database, marker: string) {
  const { rows } = await db.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'");
  for (const { table_name: table } of rows) {
    const found = await db.query(`SELECT 1 FROM "${table.replaceAll('"', '')}" t WHERE position($1 in t::text) > 0 LIMIT 1`, [marker]);
    assert.equal(found.rows.length, 0, `texto volátil gravado em ${table}`);
  }
}

const engines = [['PGlite', pglite, false], ['PostgreSQL', postgres, !socket]] as const;
for (const [engine, open, skip] of engines) {
  test(`${engine}: a mesma IA em dois computadores, ao mesmo tempo, sem misturar texto e sem gravar nada`, { skip, timeout: 60000 }, async () => {
    const h = await harness(open);
    try {
      const ana = await h.register('Ana');
      const casa = await h.pair(ana, 'PC de casa');
      const note = await h.pair(ana, 'Notebook');
      const chatCasa = await h.chatOf(casa);
      const chatNote = await h.chatOf(note);
      assert.notEqual(chatCasa, chatNote);
      await casa.announce(); await note.announce();
      assert.deepEqual((await h.states(ana)).map(item => item.state), ['online', 'online']);
      const first = await h.send(casa, chatCasa, 'pergunta-volatil-casa');
      const second = await h.send(note, chatNote, 'pergunta-volatil-note');
      assert((await h.states(ana)).every(item => item.state === 'busy'));
      const a = await h.stream(first.events, ana.cookie);
      const b = await h.stream(second.events, ana.cookie);
      const left = model();
      const right = model();
      const workers = [h.work(casa, left.adapter), h.work(note, right.adapter)];
      left.say('resposta-casa-1 '); right.say('resposta-note-1 ');
      await a.until('resposta-casa-1'); await b.until('resposta-note-1');
      right.say('resposta-note-2'); left.say('resposta-casa-2');
      right.done(); left.done();
      assert.deepEqual(await Promise.all(workers), ['completed', 'completed']);
      const casaFrames = await a.until('event: closed');
      const noteFrames = await b.until('event: closed');
      assert(casaFrames.includes('resposta-casa-2') && !casaFrames.includes('resposta-note'));
      assert(noteFrames.includes('resposta-note-2') && !noteFrames.includes('resposta-casa'));
      assert.equal(new Set(ids(casaFrames)).size, ids(casaFrames).length);
      // Tentativa de um chat pedida dentro do outro: recusada, na leitura, na página e na parada.
      const crossed = first.events.replace(`chat=${chatCasa}`, `chat=${chatNote}`);
      assert.equal((await h.get(crossed, ana.cookie)).status, 404);
      const page = await (await h.get(`/agent${ana.scope}&chat=${chatNote}&session=${first.session}`, ana.cookie)).text();
      assert(!page.includes('data-attempt') && !page.includes('pergunta-volatil-casa'));
      assert.equal((await h.post('/agent/cancel' + ana.scope, { id: first.session, chat: chatNote }, ana.cookie)).status, 404);
      // Avisos de limite não recebem texto; o banco não tem nenhum trecho.
      const limits = await (await h.get(`/agent${ana.scope}&room=limits`, ana.cookie)).text();
      assert(!limits.includes('volatil') && !limits.includes('resposta-casa'));
      assert.deepEqual(await h.stored(), []);
      await absentEverywhere(h.db, 'resposta-casa');
      await absentEverywhere(h.db, 'pergunta-volatil');
    } finally { await h.close(); }
  });

  test(`${engine}: reconexão no meio do streaming retoma pelo cursor, sem repetir, e cursor inválido é recusado`, { skip, timeout: 60000 }, async () => {
    const h = await harness(open);
    try {
      const ana = await h.register('Ana');
      const casa = await h.pair(ana, 'PC de casa');
      const chat = await h.chatOf(casa);
      await casa.announce();
      const attempt = await h.send(casa, chat, 'pergunta');
      const before = await h.stream(attempt.events, ana.cookie);
      const ai = model();
      const worker = h.work(casa, ai.adapter);
      ai.say('primeiro ');
      const seen = await before.until('primeiro');
      const cursor = String(ids(seen).at(-1));
      await before.close();
      ai.say('segundo ');
      const after = await h.stream(attempt.events, ana.cookie, { 'Last-Event-ID': cursor });
      await after.until('segundo');
      for (const bad of ['999', '-1', 'abc', '1e2']) {
        assert.equal((await h.get(attempt.events, ana.cookie, { 'Last-Event-ID': bad })).status, 404, bad);
      }
      ai.say('terceiro'); ai.done();
      assert.equal(await worker, 'completed');
      const rest = await after.until('event: closed');
      assert(!rest.includes('primeiro') && rest.includes('terceiro'));
      assert(ids(rest).every(id => id > Number(cursor)));
      assert.equal(rest.split('segundo').length - 1, 1);
    } finally { await h.close(); }
  });

  test(`${engine}: outra conta não lê, não envia, não para nem muda o histórico`, { skip, timeout: 60000 }, async () => {
    const h = await harness(open);
    try {
      const ana = await h.register('Ana');
      const bia = await h.register('Bia');
      const casa = await h.pair(ana, 'PC da Ana');
      const chat = await h.chatOf(casa);
      assert.equal((await h.post('/agent/history' + ana.scope, { chat, days: '30' }, ana.cookie)).status, 303);
      await casa.announce();
      const attempt = await h.send(casa, chat, 'segredo-da-ana');
      for (const scope of [bia.scope, ana.scope]) {
        assert.equal((await h.get(`/agent${scope}&chat=${chat}`, bia.cookie)).status, 404);
        assert.equal((await h.get(`/agent/events${scope}&chat=${chat}&session=${attempt.session}`, bia.cookie)).status, 404);
        assert.equal((await h.post('/agent/history' + scope, { chat, days: 'off' }, bia.cookie)).status, 404);
        assert.equal((await h.post('/agent/cancel' + scope, { id: attempt.session }, bia.cookie)).status, 404);
      }
      assert.equal((await h.post('/agent/start' + bia.scope, { selection: casa.selection, chat, prompt: 'x' }, bia.cookie)).status, 400);
      assert.deepEqual(await h.states(bia), []);
      const theirs = await (await h.get('/agent' + bia.scope, bia.cookie)).text();
      assert(!theirs.includes('segredo-da-ana') && !theirs.includes('PC da Ana'));
      assert.equal((await h.stored()).length, 1);
    } finally { await h.close(); }
  });

  test(`${engine}: histórico opcional grava uma vez, respeita prazo e exclusão, e sai na exportação e na exclusão da conta`, { skip, timeout: 60000 }, async () => {
    const h = await harness(open);
    try {
      const ana = await h.register('Ana');
      const casa = await h.pair(ana, 'PC de casa');
      const chat = await h.chatOf(casa);
      const history = (days: string) => h.post('/agent/history' + ana.scope, { chat, days }, ana.cookie);
      const turn = async (prompt: string, reply: string, during?: () => Promise<unknown>) => {
        await casa.announce();
        const attempt = await h.send(casa, chat, prompt);
        const ai = model();
        const watching = await h.stream(attempt.events, ana.cookie);
        const worker = h.work(casa, ai.adapter);
        ai.say(reply);
        await watching.until(reply);
        await during?.();
        ai.done();
        assert.equal(await worker, 'completed');
        await watching.until('event: closed');
        return attempt;
      };
      assert.equal((await history('15')).status, 400);
      await turn('desligado-pergunta', 'desligado-resposta');
      await absentEverywhere(h.db, 'desligado-');

      assert.equal((await history('30')).status, 303);
      await turn('guardada <b>pergunta</b>', 'guardada <script>resposta</script>');
      assert.deepEqual((await h.stored()).map(item => [item.chat_id, item.role, item.body]), [
        [chat, 'user', 'guardada <b>pergunta</b>'], [chat, 'assistant', 'guardada <script>resposta</script>']]);
      const page = await (await h.get(`/agent${ana.scope}&chat=${chat}`, ana.cookie)).text();
      assert(page.includes('guardada &lt;script&gt;resposta') && !page.includes('<script>resposta'));
      await absentEverywhere(h.db, 'desligado-');
      const audit = await h.db.query("SELECT 1 FROM audit_event e WHERE position('guardada' in e::text) > 0");
      assert.equal(audit.rows.length, 0);

      // Desligar durante a resposta e religar: a resposta atrasada é descartada.
      await turn('atrasada-pergunta', 'atrasada-resposta', async () => {
        assert.equal((await history('off')).status, 303);
        assert.equal((await history('90')).status, 303);
      });
      assert.deepEqual(await h.stored(), []);

      // Ligar durante uma resposta não guarda a tentativa em curso.
      assert.equal((await history('off')).status, 303);
      await turn('meio-pergunta', 'meio-resposta', () => history('7'));
      assert.deepEqual(await h.stored(), []);

      await history('90');
      await turn('longa-pergunta', 'longa-resposta');
      // Prazo menor vale para o que já existe; nunca estende.
      await history('7');
      await history('90');
      const { rows: [age] } = await h.db.query<{ days: number }>(
        'SELECT max(EXTRACT(EPOCH FROM expires_at - created_at))::float8 / 86400 AS days FROM agent_chat_message');
      assert(Number(age.days) <= 7.001);
      const exportText = async () => { let out = ''; for await (const chunk of exportChunks(h.db, ana.id)) out += chunk; return JSON.parse(out); };
      const exported = await exportText();
      assert.deepEqual(exported.ai_chat_messages.map((row: { body: string }) => row.body).sort(), ['longa-pergunta', 'longa-resposta']);
      assert.equal(exported.ai_chats[0].device, 'PC de casa');

      // Vencida: some da leitura na hora e do banco na retenção.
      await h.db.query("UPDATE agent_chat_message SET expires_at = clock_timestamp() - interval '1 second' WHERE role = 'user'");
      const expired = await (await h.get(`/agent${ana.scope}&chat=${chat}`, ana.cookie)).text();
      assert(!expired.includes('longa-pergunta') && expired.includes('longa-resposta'));
      assert.equal((await exportText()).ai_chat_messages.length, 1);
      assert.equal((await runRetention(h.db, {})).agent_chat_message, 1);
      assert.equal((await h.stored()).length, 1);

      // Sem a sessão vigente nada muda.
      assert.equal(await setRetention(h.db, { account: ana.id, workspace: ana.workspace, tokenHash: hashToken('outra') }, chat, null), false);
      await h.db.query("UPDATE account SET deletion_requested_at = now() - interval '8 days', deletion_due_at = now() - interval '1 day' WHERE id = $1", [ana.id]);
      assert.equal((await eraseDueAccount(h.db, ana.id)).ok, true);
      assert.deepEqual(await h.stored(), []);
      assert.equal((await h.db.query('SELECT 1 FROM agent_chat')).rows.length, 0);
    } finally { await h.close(); }
  });

  test(`${engine}: parar, estados das conexões e computador revogado`, { skip, timeout: 60000 }, async () => {
    const h = await harness(open);
    try {
      const ana = await h.register('Ana');
      const casa = await h.pair(ana, 'PC de casa');
      const chat = await h.chatOf(casa);
      await h.post('/agent/history' + ana.scope, { chat, days: '7' }, ana.cookie);
      await casa.announce();
      const attempt = await h.send(casa, chat, 'parar-pergunta');
      const watching = await h.stream(attempt.events, ana.cookie);
      const ai = model();
      const worker = h.work(casa, ai.adapter);
      ai.say('parcial');
      await watching.until('parcial');
      assert.equal((await h.post('/agent/cancel' + ana.scope, { id: attempt.session, chat }, ana.cookie, { Accept: 'application/json' })).status, 200);
      assert.equal(await worker, 'cancelled');
      assert.match(await watching.until('event: closed'), /transport_aborted/);
      // Resposta incompleta não vai para o histórico.
      assert.deepEqual((await h.stored()).map(item => item.role), ['user']);
      const sample = { provider: 'ollama', model: casa.model, cycle: '1', state: 'limited', observedAt: String(Date.now()) };
      await casa.announce();
      assert.equal((await casa.request('limit', sample)).status, 204);
      assert.equal((await h.states(ana))[0].state, 'limited');
      const home = await (await h.get('/' + ana.scope, ana.cookie)).text();
      assert.match(home, /aria-label="IAs"/);
      assert.match(home, /Limite atingido/);
      // O Bridge passa a anunciar outro modelo: o chat antigo fica offline e não aceita envio.
      assert.equal((await casa.request('next', { model: 'outro-modelo' })).status, 204);
      assert.equal((await h.states(ana)).find(item => item.id === chat)!.state, 'offline');
      assert.equal((await h.post('/agent/start' + ana.scope, { selection: casa.selection, chat, prompt: 'x' }, ana.cookie)).status, 409);
      assert.equal((await h.post('/devices/revoke' + ana.scope, { id: casa.id }, ana.cookie)).status, 303);
      const revoked = await h.states(ana);
      assert.deepEqual(revoked.map(item => [item.id, item.state]), [[chat, 'revoked']]);
      assert.equal((await h.post('/agent/history' + ana.scope, { chat, days: '30' }, ana.cookie)).status, 404);
      assert.equal((await h.post('/agent/history' + ana.scope, { chat, days: 'off' }, ana.cookie)).status, 303);
      assert.deepEqual(await h.states(ana), []);
    } finally { await h.close(); }
  });

  test(`${engine}: texto volátil some depois que ninguém acompanha, no logout, e há teto de execuções por conta`, { skip, timeout: 60000 }, async () => {
    const opened = await open();
    const db = opened.db;
    try {
      const { rows: [{ id: owner }] } = await db.query<{ id: string }>("INSERT INTO account (email, name, password) VALUES ('v@example.test', 'V', 'x') RETURNING id");
      const { rows: [{ id: workspace }] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1, 'V') RETURNING id", [owner]);
      await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [workspace]);
      const agents = new AgentSessions(db, 40);
      const devices: string[] = [];
      for (let n = 0; n <= maxActiveJobsPerOwner; n++) {
        const { rows: [{ id }] } = await db.query<{ id: string }>('INSERT INTO device (workspace_id, name, token_hash) VALUES ($1, $2, $3) RETURNING id',
          [workspace, 'PC ' + n, hashToken('d' + n)]);
        agents.advertise(id, 'm', owner);
        devices.push(id);
      }
      const jobs: (string | undefined)[] = [];
      for (const device of devices) jobs.push(await agents.create(owner, workspace, device, 'm', 'texto ' + jobs.length));
      assert.equal(jobs.filter(Boolean).length, maxActiveJobsPerOwner);
      assert.equal(jobs.at(-1), undefined);
      const [first, second] = jobs as string[];
      // Sessão encerrada não cria tentativa.
      await createSession(db, owner);
      assert.equal(await agents.create(owner, workspace, devices.at(-1)!, 'm', 'x', hashToken('inexistente')), undefined);
      const finish = async (id: string, device: string) => {
        const grant = await agents.issueDispatchGrant(id, device, 'agent.text.generate', 'm');
        assert(grant && await agents.consumeDispatchGrant(id, device, 'agent.text.generate', 'm', grant.token));
        assert(await agents.apply(id, device, 'text', 3, 'trecho'));
        assert(await agents.apply(id, device, 'completed', 0, ''));
      };
      const leave = agents.watch(first);
      await finish(first, devices[0]);
      await wait(80);
      assert.equal(agents.textOf(first, 'completed', 3), 'trecho', 'com alguém acompanhando o texto fica');
      leave();
      assert.equal(agents.textOf(first, 'completed', 3), 'trecho', 'uma reconexão rápida ainda encontra o texto');
      await wait(80);
      assert.equal(agents.sentOf(first), undefined);
      assert.equal(agents.textOf(first, 'completed', 3), undefined);
      await finish(second, devices[1]);
      agents.forgetOwner(owner);
      assert.equal(agents.textOf(second, 'completed', 3), undefined);
      assert.equal(agents.sentOf(second), undefined);
      assert.equal((await db.query('SELECT 1 FROM agent_chat_message')).rows.length, 0);
    } finally { await opened.close(); }
  });
}
