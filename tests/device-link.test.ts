import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { eraseDueAccount, exportChunks } from '../apps/web/src/account-data.ts';
import { AgentNotices } from '../apps/web/src/agent-notices.ts';
import { hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { codeMinutes, maxCodeMisses, matchCode, normalizeCode } from '../apps/web/src/device-link.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { encodeQr } from '../apps/web/src/qr.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// A2 · Ligar o celular ao computador (migração 1069). Contas, computadores e textos sintéticos; o Bridge e o protocolo v2 são os reais, o
// modelo é simulado. PGlite sempre; PostgreSQL com TALKBYTE_TEST_SOCKET.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };
async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'link_' + randomBytes(6).toString('hex');
  const admin = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => { await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}

const { executeRemoteAgent } = await import(pathToFileURL(join(process.cwd(), 'apps/bridge/adapters/remote-agent.mjs')).href);
const echo = { async *streamText({ beforeSend }: { beforeSend: () => Promise<void> }) { await beforeSend(); yield { type: 'text', text: 'resposta sintética' }; } };

// Um "navegador": guarda os cookies e envia a Origin certa.
function browser(origin: string) {
  const jar = new Map<string, string>();
  const cookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
  const keep = (response: Response) => {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const at = pair.indexOf('=');
      if (pair.slice(at + 1)) jar.set(pair.slice(0, at), pair.slice(at + 1)); else jar.delete(pair.slice(0, at));
    }
    return response;
  };
  return {
    jar,
    token: () => jar.get('tb_session') ?? '',
    get: async (path: string, headers: Record<string, string> = {}) => keep(await fetch(origin + path, { headers: { Cookie: cookie(), ...headers }, redirect: 'manual' })),
    post: async (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) => keep(await fetch(origin + path, {
      method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: origin, Cookie: cookie(), ...headers }
    }))
  };
}
type Browser = ReturnType<typeof browser>;

async function harness(open: () => Promise<Opened>) {
  const opened = await open();
  const db = opened.db;
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const api = (path: string, fields: Record<string, string>, bearer = '') => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), headers: bearer ? { Authorization: 'Bearer ' + bearer } : {}
  });
  const account = async (name: string) => {
    const pc = browser(origin);
    const email = `${name.toLowerCase()}@example.test`, password = 'test-only-passphrase';
    assert.equal((await pc.post('/register', { name, email, password, age: '1' })).status, 303);
    const workspace = (await (await pc.get('/')).text()).match(/\/devices\?workspace=([\w-]+)/)![1];
    const { rows: [{ id }] } = await db.query<{ id: string }>('SELECT owner_id AS id FROM workspace WHERE id = $1', [workspace]);
    const login = async () => {
      const other = browser(origin);
      assert.equal((await other.post('/login', { email, password })).status, 303);
      return other;
    };
    return { id, pc, workspace, scope: '?workspace=' + workspace, login };
  };
  type Owner = Awaited<ReturnType<typeof account>>;
  const pair = async (owner: Owner, name: string, model = 'fixture-local') => {
    const html = await (await owner.pc.post('/devices/pair' + owner.scope, { password: 'test-only-passphrase' })).text();
    const code = html.match(/name="pairing-code" readonly value="([\w-]+)"/)![1];
    const device = await (await api('/api/bridge/v1/pair', { code, name })).json() as { id: string; token: string };
    const request = (endpoint: string, fields: Record<string, string>) => api('/api/bridge/v1/agent/' + endpoint, fields, device.token);
    assert.equal((await request('next', { model })).status, 204);
    return { ...device, name, model, request, selection: `${device.id}|${model}` };
  };
  const issue = async (pc: Browser, device: string) => {
    const html = await (await pc.post('/settings/phones/code', { device })).text();
    const code = html.match(/data-pair-code>([0-9A-Z]{4}-[0-9A-Z]{4})</)![1];
    assert.match(html, /<svg class="qr"/);
    return { code, html };
  };
  const pendingOf = async (pc: Browser) => (await (await pc.get('/settings/phones/status')).json() as { pending: string[] }).pending;
  // Vínculo completo: código no computador, resgate no celular, Permitir no computador.
  const link = async (owner: Owner, device: string, phone?: Browser) => {
    phone ??= await owner.login();
    const { code } = await issue(owner.pc, device);
    assert.equal((await phone.post('/link', { code, label: 'Celular de teste' })).status, 303);
    const [pending] = await pendingOf(owner.pc);
    assert.equal((await owner.pc.post('/settings/phones/decide', { id: pending, decision: 'allow' })).status, 200);
    return phone;
  };
  const chatOf = async (owner: Owner, device: string) => {
    await owner.pc.get('/agent/chats' + owner.scope);
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM agent_chat WHERE device_id = $1', [device]);
    return row.id;
  };
  const phones = async (owner: Owner) => (await db.query<{ id: string }>('SELECT id FROM device_phone WHERE owner_id = $1', [owner.id])).rows;
  const sessionAlive = async (client: Browser) => (await client.get('/settings')).status === 200;
  const close = async () => { server.close(); server.closeAllConnections(); await opened.close(); };
  return { db, origin, api, account, pair, issue, link, pendingOf, chatOf, phones, sessionAlive, close };
}

async function reader(response: Response) {
  assert.equal(response.status, 200);
  const stream = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  return {
    text: () => text,
    until: async (needle: string) => {
      while (!text.includes(needle)) {
        const next = await stream.read();
        if (next.done) break;
        text += decoder.decode(next.value, { stream: true });
      }
      assert(text.includes(needle), `faltou ${needle} em ${text}`);
    },
    ended: async () => { for (;;) { const next = await stream.read(); if (next.done) return text; text += decoder.decode(next.value, { stream: true }); } },
    close: () => stream.cancel()
  };
}

for (const [engine, open] of [['PGlite', pglite], ...(socket ? [['PostgreSQL', postgres]] : [])] as [string, () => Promise<Opened>][]) {
  test(`${engine}: código curto, só o hash no banco, uso único, validade e Permitir no computador`, async () => {
    const h = await harness(open);
    try {
      const ana = await h.account('Ana');
      const one = await h.pair(ana, 'PC um');
      const { code, html } = await h.issue(ana.pc, one.id);
      assert.equal(codeMinutes, 5);
      assert.match(html, new RegExp(`${h.origin}/link`));
      const plain = normalizeCode(code);
      const { rows: [row] } = await h.db.query<{ code_hash: string; seconds: number }>(
        'SELECT code_hash, extract(epoch FROM expires_at - clock_timestamp())::int AS seconds FROM device_link_code');
      assert.equal(row.code_hash, hashToken(plain));
      assert(row.seconds > 280 && row.seconds <= 300);
      // Nenhuma coluna de texto de nenhuma tabela guarda o código em claro.
      const { rows: tables } = await h.db.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'");
      for (const { table_name } of tables) {
        const { rows: [hit] } = await h.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${table_name}" t WHERE position($1 in t::text) > 0`, [plain]);
        assert.equal(hit.n, 0, table_name);
      }
      // O mesmo navegador que gerou não pode ser o celular.
      assert.equal((await ana.pc.post('/link', { code, label: 'x' })).status, 400);
      const phone = await ana.login();
      assert.equal((await phone.post('/link', { code: code.toLowerCase(), label: '<b>Meu</b>' })).status, 303);
      assert(phone.jar.size === 2, 'cookie do aparelho');
      // Uso único.
      assert.equal((await (await ana.login()).post('/link', { code, label: 'outro' })).status, 400);
      // Antes do Permitir: o celular não vê chat nenhum e não vale.
      assert.deepEqual(await (await phone.get('/agent/chats' + ana.scope)).json(), []);
      const waiting = await (await phone.get('/link')).text();
      const [pending] = await h.pendingOf(ana.pc);
      assert(waiting.includes(matchCode(pending)));
      const review = await (await ana.pc.get('/settings/phones')).text();
      assert(review.includes('Permitir este celular?') && review.includes(matchCode(pending)) && review.includes('&lt;b&gt;Meu&lt;/b&gt;'));
      assert(!review.includes('<b>Meu'));
      // O próprio celular não se autoriza, nem um outro navegador que não gerou o código.
      assert.equal((await phone.post('/settings/phones/decide', { id: pending, decision: 'allow' })).status, 403);
      assert.equal((await (await ana.login()).post('/settings/phones/decide', { id: pending, decision: 'allow' })).status, 404);
      assert.equal((await ana.pc.post('/settings/phones/decide', { id: pending, decision: 'allow' }, { Origin: 'http://evil.example' })).status, 403);
      assert.equal((await ana.pc.post('/settings/phones/decide', { id: pending, decision: 'allow' })).status, 200);
      assert.equal((await ana.pc.post('/settings/phones/decide', { id: pending, decision: 'allow' })).status, 404);
      assert.equal((await (await phone.get('/agent/chats' + ana.scope)).json() as unknown[]).length, 1);

      // Código vencido.
      const late = await h.issue(ana.pc, one.id);
      await h.db.query("UPDATE device_link_code SET expires_at = clock_timestamp() - interval '1 second'");
      assert.equal((await (await ana.login()).post('/link', { code: late.code, label: 'x' })).status, 400);
      // Pedido vencido não pode mais ser permitido.
      const two = await h.pair(ana, 'PC dois');
      const stale = await ana.login();
      assert.equal((await stale.post('/link', { code: (await h.issue(ana.pc, two.id)).code, label: 'lento' })).status, 303);
      const [old] = await h.pendingOf(ana.pc);
      await h.db.query("UPDATE device_link SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [old]);
      assert.equal((await ana.pc.post('/settings/phones/decide', { id: old, decision: 'allow' })).status, 404);
      // Recusar derruba a sessão do aparelho.
      const refused = await ana.login();
      assert.equal((await refused.post('/link', { code: (await h.issue(ana.pc, two.id)).code, label: 'estranho' })).status, 303);
      const [asked] = await h.pendingOf(ana.pc);
      assert.equal((await ana.pc.post('/settings/phones/decide', { id: asked, decision: 'deny' })).status, 200);
      assert.equal(await h.sessionAlive(refused), false);
    } finally { await h.close(); }
  });

  test(`${engine}: força bruta, outra conta e isolamento entre contas`, async () => {
    const h = await harness(open);
    try {
      const ana = await h.account('Ana');
      const bia = await h.account('Bia');
      const mine = await h.pair(ana, 'PC da Ana');
      const theirs = await h.pair(bia, 'PC da Bia');
      // Outra conta não resgata o código, nem gera para computador alheio.
      const { code } = await h.issue(ana.pc, mine.id);
      assert.equal((await (await bia.login()).post('/link', { code, label: 'x' })).status, 400);
      assert.equal((await bia.pc.post('/settings/phones/code', { device: mine.id })).status, 404);
      assert.equal((await ana.pc.post('/settings/phones/code', { device: theirs.id })).status, 404);
      // O código continua vivo para a dona depois das tentativas de outra conta, e morre após cinco erros dela.
      const phone = await ana.login();
      for (let n = 0; n < maxCodeMisses; n++) {
        const wrong = code.replace('-', '') === 'AAAAAAAA' ? 'BBBBBBBB' : 'AAAAAAAA';
        assert.equal((await phone.post('/link', { code: wrong, label: 'x' })).status, 400);
      }
      assert.equal((await phone.post('/link', { code, label: 'x' })).status, 400);
      assert.equal((await h.db.query('SELECT 1 FROM device_link_code')).rows.length, 0);
      // Limite de tentativas por conta.
      let status = 0;
      for (let n = 0; n < 12 && status !== 429; n++) status = (await phone.post('/link', { code: 'CCCCCCCC', label: 'x' })).status;
      assert.equal(status, 429);
      // Um pedido de outra conta não é decidível nem revogável.
      const biaPhone = await bia.login();
      assert.equal((await biaPhone.post('/link', { code: (await h.issue(bia.pc, theirs.id)).code, label: 'da Bia' })).status, 303);
      const [pending] = await h.pendingOf(bia.pc);
      assert.deepEqual(await h.pendingOf(ana.pc), []);
      assert.equal((await ana.pc.post('/settings/phones/decide', { id: pending, decision: 'allow' })).status, 404);
      const [{ id }] = await h.phones(bia);
      assert.equal((await ana.pc.post('/settings/phones/revoke', { id })).status, 404);
      assert.equal(await h.sessionAlive(biaPhone), true);
      // O cookie do aparelho de uma conta não vale nada em outra.
      assert.equal((await (await ana.pc.get('/settings/phones')).text()).includes('da Bia'), false);
      // Nenhum código em trilha.
      const { rows } = await h.db.query<{ all: string }>('SELECT coalesce(string_agg(t::text, $1), $1) AS all FROM audit_event t', ['|']);
      assert(!rows[0].all.includes(code) && !rows[0].all.includes(code.replace('-', '')));
    } finally { await h.close(); }
  });

  test(`${engine}: celular ligado vê só o computador permitido; aprovação continua no computador; cursor conferido`, async () => {
    const h = await harness(open);
    try {
      const ana = await h.account('Ana');
      const one = await h.pair(ana, 'PC ligado');
      const two = await h.pair(ana, 'PC fora');
      const chat = await h.chatOf(ana, one.id);
      const other = await h.chatOf(ana, two.id);
      const phone = await h.link(ana, one.id);

      const home = await (await phone.get('/agent' + ana.scope)).text();
      assert(home.includes('PC ligado') && !home.includes('PC fora'));
      assert.equal((await phone.get(`/agent${ana.scope}&chat=${other}`)).status, 404);
      assert(!(await (await phone.get('/' + ana.scope)).text()).includes('PC fora'));
      assert.equal((await phone.get('/devices' + ana.scope)).status, 403);
      assert.equal((await phone.post('/devices/revoke' + ana.scope, { id: two.id })).status, 403);
      assert.equal((await phone.get('/remote' + ana.scope)).status, 403);
      assert.equal((await phone.get('/settings/integrations')).status, 403);
      assert.equal((await phone.post('/settings/phones/code', { device: one.id })).status, 403);
      assert.equal((await phone.post('/agent/start' + ana.scope, { selection: two.selection, prompt: 'oi' })).status, 404);
      assert.equal((await phone.post('/agent/start' + ana.scope, { selection: two.selection, chat: other, prompt: 'oi' })).status, 404);
      assert.equal((await phone.post('/agent/history' + ana.scope, { chat: other, days: '7' })).status, 404);

      // Tarefa do computador não ligado: o celular não acompanha nem cancela.
      const hidden = await (await ana.pc.post('/agent/start' + ana.scope, { selection: two.selection, chat: other, prompt: 'segredo do outro' }, { Accept: 'application/json' })).json() as { session: string; events: string };
      assert.equal((await phone.get(hidden.events)).status, 404);
      assert.equal((await phone.post('/agent/cancel' + ana.scope, { id: hidden.session })).status, 404);
      assert(!(await (await phone.get(`/agent${ana.scope}&session=${hidden.session}`)).text()).includes('segredo do outro'));

      // Pedido do celular: fica aguardando a aprovação no computador; o celular recebe a resposta.
      const sent = await (await phone.post('/agent/start' + ana.scope, { selection: one.selection, chat, prompt: 'do celular' }, { Accept: 'application/json' })).json() as { session: string; events: string };
      const { rows: [job] } = await h.db.query<{ state: string; phone_id: string }>('SELECT state, phone_id FROM agent_job WHERE id = $1', [sent.session]);
      assert.equal(job.state, 'pending');
      assert.equal(job.phone_id, (await h.phones(ana))[0].id);
      const stream = await reader(await phone.get(sent.events));
      assert.equal(await executeRemoteAgent({ request: one.request, adapter: echo, model: one.model, approve: () => true }), 'completed');
      await stream.until('resposta sintética');
      await stream.close();
      assert.equal((await phone.get(sent.events, { 'Last-Event-ID': '999' })).status, 404);

      // Um login novo no mesmo celular (mesmo cookie de aparelho) volta restrito.
      await phone.post('/logout', {});
      assert.equal((await phone.post('/login', { email: 'ana@example.test', password: 'test-only-passphrase' })).status, 303);
      assert.equal((await phone.get('/devices' + ana.scope)).status, 403);
      assert.equal((await ana.pc.get('/devices' + ana.scope)).status, 200);
    } finally { await h.close(); }
  });

  test(`${engine}: revogar derruba sessão e SSE na hora, cancela o que o aparelho pediu e preserva o computador`, async () => {
    const h = await harness(open);
    try {
      const ana = await h.account('Ana');
      const one = await h.pair(ana, 'PC um');
      const chat = await h.chatOf(ana, one.id);
      const phone = await h.link(ana, one.id);
      const sent = await (await phone.post('/agent/start' + ana.scope, { selection: one.selection, chat, prompt: 'pendente' }, { Accept: 'application/json' })).json() as { session: string; events: string };
      const agent = await reader(await phone.get(sent.events));
      const page = await (await phone.get('/agent' + ana.scope + '&room=limits')).text();
      const notices = await reader(await phone.get(page.match(/data-alerts="([^"]+)"/)![1].replaceAll('&amp;', '&') + '&after=0'));
      const events = await reader(await phone.get((await (await phone.get('/' + ana.scope)).text()).match(/data-events="([^"]+)"/)![1].replaceAll('&amp;', '&')));
      // O fluxo único usa a mesma revalidação do vínculo.
      const query = new URLSearchParams({ s: '1', u: (await (await phone.get('/' + ana.scope)).text()).match(/data-events="([^"]+)"/)![1].replaceAll('&amp;', '&'), c: '' });
      const mux = await reader(await phone.get('/mux/events?' + query));
      const [{ id }] = await h.phones(ana);
      const started = Date.now();
      assert.equal((await ana.pc.post('/settings/phones/revoke', { id })).status, 200);
      await Promise.all([agent.ended(), notices.ended(), events.ended(), mux.ended()]);
      assert(Date.now() - started < 3000, 'streams encerrados em poucos segundos');
      assert.equal(await h.sessionAlive(phone), false);
      assert.equal((await phone.get(sent.events)).status, 401);
      const { rows: [job] } = await h.db.query<{ state: string; end_reason: string }>('SELECT state, end_reason FROM agent_job WHERE id = $1', [sent.session]);
      assert.deepEqual([job.state, job.end_reason], ['revoked', 'link_revoked']);
      assert.equal((await one.request('grant', { id: sent.session, operation: 'agent.text.generate', model: one.model })).status, 409);
      assert.equal((await h.phones(ana)).length, 0);
      assert.equal(await h.sessionAlive(ana.pc), true);

      // Revogar o computador também derruba o celular ligado a ele (não sobra uma sessão sem restrição).
      const again = await h.link(ana, one.id);
      assert.equal((await ana.pc.post('/devices/revoke' + ana.scope, { id: one.id })).status, 303);
      assert.equal(await h.sessionAlive(again), false);
      assert.equal((await h.phones(ana)).length, 0);

      // O próprio celular pode se desligar.
      const two = await h.pair(ana, 'PC dois');
      const self = await h.link(ana, two.id);
      const [mine] = await h.phones(ana);
      assert.equal((await self.post('/settings/phones/revoke', { id: mine.id })).status, 303);
      assert.equal(await h.sessionAlive(self), false);
      assert.equal(self.jar.size, 0);
    } finally { await h.close(); }
  });

  test(`${engine}: avisos só do computador ligado, na lista, no fluxo ao vivo e na leitura`, async () => {
    const h = await harness(open);
    try {
      const ana = await h.account('Ana');
      const one = await h.pair(ana, 'PC um');
      const two = await h.pair(ana, 'PC dois');
      const phone = await h.link(ana, one.id);
      const notices = new AgentNotices(h.db);
      const signal = (device: string, state: string, observedAt: number) => notices.report(device,
        new URLSearchParams({ provider: 'fixture', model: 'fixture-local', state, observedAt: String(observedAt), cycle: '1' }), observedAt);
      for (const device of [two, one]) {
        await signal(device.id, 'limited', Date.now() - 2000);
        await signal(device.id, 'available', Date.now() - 1000);
      }
      const hash = hashToken(phone.token());
      assert.deepEqual((await notices.list(ana.id, hash)).map(item => item.device), ['PC um']);
      assert.equal(await notices.unread(ana.id, hash), 1);
      assert.equal(await notices.unread(ana.id, hashToken(ana.pc.token())), 2);
      const page = await (await phone.get('/agent' + ana.scope + '&room=limits')).text();
      const live = await reader(await phone.get(page.match(/data-alerts="([^"]+)"/)![1].replaceAll('&amp;', '&') + '&after=0'));
      await live.until('PC um');
      await wait(1200);
      assert(!live.text().includes('PC dois'));
      await live.close();
      const all = await notices.list(ana.id, hashToken(ana.pc.token()));
      const foreign = all.find(item => item.device === 'PC dois')!;
      assert.equal((await phone.post('/agent/read' + ana.scope, { id: foreign.id, upto: '0' })).status, 404);
      assert.equal((await phone.post('/agent/read' + ana.scope, { id: 'all', upto: String(all[0].seq) })).status, 303);
      assert.equal(await notices.unread(ana.id, hashToken(ana.pc.token())), 1);
    } finally { await h.close(); }
  });

  test(`${engine}: envio do celular disputando com a revogação não deixa tarefa viva nem trava`, async () => {
    const h = await harness(open);
    try {
      const ana = await h.account('Ana');
      for (let round = 0; round < 6; round++) {
        const one = await h.pair(ana, 'PC ' + round);
        const chat = await h.chatOf(ana, one.id);
        const phone = await h.link(ana, one.id);
        const { rows: [{ id }] } = await h.db.query<{ id: string }>('SELECT phone_id AS id FROM device_link WHERE device_id = $1', [one.id]);
        const send = phone.post('/agent/start' + ana.scope, { selection: one.selection, chat, prompt: 'corrida ' + round }, { Accept: 'application/json' });
        // Metade revoga o aparelho, metade o computador.
        const revoke = round % 2 ? ana.pc.post('/devices/revoke' + ana.scope, { id: one.id }) : ana.pc.post('/settings/phones/revoke', { id });
        const [sent, revoked] = await Promise.all([send, revoke]);
        assert([201, 400, 401, 403, 404, 409].includes(sent.status), 'envio: ' + sent.status);
        assert([200, 303].includes(revoked.status), 'revogação: ' + revoked.status);
        assert.equal(await h.sessionAlive(phone), false);
        const { rows } = await h.db.query("SELECT 1 FROM agent_job WHERE device_id = $1 AND state IN ('pending', 'running', 'cancelling')", [one.id]);
        assert.equal(rows.length, 0);
      }
    } finally { await h.close(); }
  });

  test(`${engine}: exportação, retenção e exclusão da conta`, async () => {
    const h = await harness(open);
    try {
      const ana = await h.account('Ana');
      const one = await h.pair(ana, 'PC exportado');
      await h.link(ana, one.id);
      let text = '';
      for await (const chunk of exportChunks(h.db, ana.id)) text += chunk;
      const data = JSON.parse(text) as { linked_phones: { label: string; computers: { computer: string }[] }[] };
      assert.equal(data.linked_phones[0].label, 'Celular de teste');
      assert.equal(data.linked_phones[0].computers[0].computer, 'PC exportado');
      assert(!text.includes('phone_hash'));
      await h.issue(ana.pc, one.id);
      await h.db.query("UPDATE device_link_code SET expires_at = clock_timestamp() - interval '1 hour'");
      assert.equal((await runRetention(h.db)).device_link_code, 1);
      await h.db.query("UPDATE device_phone SET last_used_at = clock_timestamp() - interval '91 days'");
      assert.equal((await runRetention(h.db)).device_phone, 1);
      await h.link(ana, one.id);
      await h.db.query("UPDATE account SET deletion_requested_at = clock_timestamp() - interval '8 days', deletion_due_at = clock_timestamp() - interval '1 day' WHERE id = $1", [ana.id]);
      assert.equal((await eraseDueAccount(h.db, ana.id)).ok, true);
      for (const table of ['device_phone', 'device_link', 'device_phone_session', 'device_link_code']) {
        assert.equal((await h.db.query(`SELECT 1 FROM ${table}`)).rows.length, 0, table);
      }
    } finally { await h.close(); }
  });
}

test('o link de vínculo cabe no QR gerado localmente, inclusive com um nome de host longo', () => {
  const code = encodeQr(`http://computador-com-nome-bem-longo.rede.local:3000/link#c=ABCDEFGH`);
  assert(code.size >= 21);
});
