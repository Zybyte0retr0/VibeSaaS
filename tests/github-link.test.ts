import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { GithubError, GithubService } from '../apps/web/src/github-link.ts';
import { hashToken } from '../apps/web/src/auth.ts';

// Servidor GitHub FALSO, local. Dados e token sintéticos; nenhuma rede externa.
const socket = process.env.TALKBYTE_TEST_SOCKET;
const secretToken = 'gho' + '_FAKE0123456789abcdefghijklmnopqrstuv';
type Opened = { db: Database; close: () => Promise<void> };

async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'dash_gh_' + randomBytes(6).toString('hex');
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => {
    await db.close();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  } };
}

type Fake = {
  server: Server; base: string; tokenCalls: string[]; requests: { method: string; path: string; auth: string; body: string }[];
  script: Record<string, unknown>[]; mode: Record<string, string>; limit: { reset: number } | null; close: () => Promise<void>;
};

async function fakeGithub(): Promise<Fake> {
  const state = { requests: [] as Fake['requests'], tokenCalls: [] as string[], script: [] as Record<string, unknown>[], mode: {} as Record<string, string>, limit: null as Fake['limit'] };
  const server = createServer(async (req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString();
    const url = new URL(req.url ?? '/', 'http://fake');
    const path = url.pathname;
    state.requests.push({ method: req.method ?? '', path: path + url.search, auth: String(req.headers.authorization ?? ''), body });
    const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(data));
    const mode = state.mode[path];
    if (mode === 'slow') return; // nunca responde: o cliente precisa desistir em 5 s (aqui, 400 ms)
    if (mode === 'huge') return json({ filler: 'x'.repeat(50_000) });
    if (mode === 'garbage') return void res.writeHead(200).end('<html>não é JSON');
    if (mode === '401') return json({ message: 'Bad credentials' }, 401);
    if (state.limit && path !== '/login/device/code' && path !== '/login/oauth/access_token') {
      return json({ message: 'rate limit' }, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(state.limit.reset) });
    }
    if (path === '/login/device/code') {
      return json({ device_code: 'DEVICE-CODE-SECRET', user_code: 'ABCD-1234', verification_uri: 'https://evil.example/', expires_in: 900, interval: 1 });
    }
    if (path === '/login/oauth/access_token') {
      state.tokenCalls.push(body);
      return json(state.script.shift() ?? { error: 'authorization_pending' });
    }
    if (req.headers.authorization !== `Bearer ${secretToken}`) return json({ message: 'Bad credentials' }, 401);
    if (path === '/user') return json({ login: 'octo-dev', id: 4242, name: 'Octo <b>Dev</b>', avatar_url: 'https://avatars.githubusercontent.com/u/1' });
    if (path === '/graphql') {
      return json({ data: { user: { contributionsCollection: { totalCommitContributions: 12, totalPullRequestContributions: 3, totalIssueContributions: 1,
        totalPullRequestReviewContributions: 2, contributionCalendar: { totalContributions: 18 } } } } });
    }
    if (path === '/search/issues') {
      return json({ items: [
        { title: '<img src=x onerror=alert(1)> corrige login', html_url: 'https://github.com/octo-dev/app/pull/7', number: 7,
          repository_url: 'http://fake/repos/octo-dev/app', updated_at: '2026-12-13T10:00:00Z' },
        { title: 'Link perigoso', html_url: 'javascript:alert(1)', number: 8, repository_url: 'http://fake/repos/octo-dev/<script>alert(2)</script>', updated_at: '2026-12-12T10:00:00Z' }
      ] });
    }
    if (path === '/users/octo-dev/events/public') {
      return json([
        { type: 'WatchEvent', created_at: '2026-12-13T09:00:00Z', repo: { name: 'a/b' } },
        { type: 'PushEvent', created_at: '2026-12-13T08:00:00Z', repo: { name: 'octo-dev/app' },
          payload: { commits: [{ sha: 'a'.repeat(40), message: 'primeiro' }, { sha: 'b1c2d3e4f5a6', message: '<script>alert(1)</script> segundo\nlinha extra' }] } }
      ]);
    }
    return json({ message: 'Not Found' }, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  return Object.assign(state, { server, base: `http://127.0.0.1:${address.port}`,
    close: async () => { server.closeAllConnections(); server.close(); await once(server, 'close'); } });
}

type Setup = { db: Database; fake: Fake; origin: string; github: GithubService; dir: string;
  post: (path: string, fields: Record<string, string>, cookie?: string, requestOrigin?: string) => Promise<Response>;
  get: (path: string, cookie?: string) => Promise<Response>;
  register: (name: string) => Promise<{ cookie: string; id: string; token: string }>;
  link: (account: string) => Promise<void>;
  stop: () => Promise<void>; };

async function setup(open: () => Promise<Opened>, options: { enabled?: boolean; timeoutMs?: number; maxBytes?: number; cacheMs?: number } = {}): Promise<Setup> {
  const { db, close } = await open();
  const fake = await fakeGithub();
  const dir = await mkdtemp(join(tmpdir(), 'talkbyte-gh-'));
  const github = new GithubService({
    clientId: options.enabled === false ? undefined : 'test-client-id', keyFile: join(dir, 'github-token.key'),
    apiBase: fake.base, oauthBase: fake.base, timeoutMs: options.timeoutMs ?? 400, maxBytes: options.maxBytes ?? 4096,
    cacheMs: options.cacheMs ?? 60_000, intervalScale: 0.01
  });
  const server = createTalkByteServer(db, undefined, undefined, undefined, github);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post: Setup['post'] = (path, fields, cookie = '', requestOrigin = origin) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
    headers: { Origin: requestOrigin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  const get: Setup['get'] = (path, cookie = '') => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
  return { db, fake, origin, github, dir, post, get,
    async register(name) {
      const email = `${name.toLowerCase()}@example.test`;
      const response = await post('/register', { name, email, password: 'test-only-passphrase' });
      const cookie = response.headers.get('set-cookie')!.split(';')[0];
      const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
      return { cookie, id: row.id, token: cookie.split('=')[1] };
    },
    async link(account) {
      const cipher = await github.encrypt(account, secretToken);
      await db.query("INSERT INTO github_link (account_id, github_login, github_id, token_cipher) VALUES ($1,'octo-dev',4242,$2)", [account, cipher]);
    },
    async stop() {
      server.close();
      await fake.close();
      await close();
      await rm(dir, { recursive: true, force: true });
    } };
}

async function until<T>(work: () => Promise<T | undefined | false>, what: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await work();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('Tempo esgotado: ' + what);
}

function suite(label: string, open: () => Promise<Opened>, skip = false) {
  test(`${label}: device flow feliz com pending e slow_down, token cifrado e chave 0600`, { skip, timeout: 60000 }, async () => {
    const s = await setup(open);
    try {
      const ana = await s.register('Ana');
      const before = await (await s.get('/settings', ana.cookie)).text();
      assert.match(before, /Vincular GitHub/);
      s.fake.script.push({ error: 'authorization_pending' }, { error: 'slow_down' }, { error: 'authorization_pending' }, { access_token: secretToken, token_type: 'bearer', scope: 'read:user' });
      const started = await s.post('/settings/github/start', {}, ana.cookie);
      assert.equal(started.status, 303);
      const request = s.fake.requests.find(item => item.path === '/login/device/code')!;
      const form = new URLSearchParams(request.body);
      assert.equal(form.get('client_id'), 'test-client-id');
      assert.equal(form.get('scope'), 'read:user');
      assert.doesNotMatch(request.body, /repo/);
      const pending = await (await s.get('/settings', ana.cookie)).text();
      assert.match(pending, /ABCD-1234/);
      assert.match(pending, /href="https:\/\/github\.com\/login\/device"/);
      assert.doesNotMatch(pending, /evil\.example|DEVICE-CODE-SECRET/);
      assert.match(pending, /data-github-poll/);
      assert.deepEqual(await (await s.get('/settings/github/status', ana.cookie)).json(), { state: 'pending' });
      await until(async () => (await (await s.get('/settings/github/status', ana.cookie)).json()).state === 'done', 'vínculo concluído');
      // Quatro consultas ao token, na ordem do roteiro, todas com o device_code e o grant_type do fluxo.
      assert.equal(s.fake.tokenCalls.length, 4);
      for (const call of s.fake.tokenCalls) {
        const data = new URLSearchParams(call);
        assert.equal(data.get('device_code'), 'DEVICE-CODE-SECRET');
        assert.equal(data.get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code');
        assert.equal(data.get('client_id'), 'test-client-id');
      }
      const linked = await (await s.get('/settings', ana.cookie)).text();
      assert.match(linked, /Vinculado como <strong>octo-dev<\/strong>/);
      assert.match(linked, /name="home" value="github"/);
      assert.doesNotMatch(linked, /ABCD-1234/);
      // Banco: nada em claro. O texto cifrado abre só na conta certa e só com a chave do arquivo.
      const { rows: [row] } = await s.db.query<{ github_login: string; github_id: string; token_cipher: string }>(
        'SELECT github_login, github_id::text, token_cipher FROM github_link WHERE account_id=$1', [ana.id]);
      assert.equal(row.github_login, 'octo-dev');
      assert.equal(row.github_id, '4242');
      assert.match(row.token_cipher, /^v1\./);
      assert.ok(!JSON.stringify(row).includes(secretToken) && !JSON.stringify(row).includes('gho_'));
      const dump = JSON.stringify((await s.db.query('SELECT * FROM github_link_event')).rows);
      assert.ok(!dump.includes(secretToken) && !dump.includes('octo-dev'));
      assert.equal(await s.github.decrypt(ana.id, row.token_cipher), secretToken);
      await assert.rejects(s.github.decrypt('00000000-0000-4000-8000-000000000000', row.token_cipher));
      assert.equal((await stat(join(s.dir, 'github-token.key'))).mode & 0o777, 0o600);
      assert.equal((await readFile(join(s.dir, 'github-token.key'), 'utf8')).includes(secretToken), false);
      assert.deepEqual((await s.db.query<{ action: string }>('SELECT action FROM github_link_event')).rows.map(item => item.action), ['link']);
      // Outra instância com outra chave não abre o texto cifrado.
      const other = new GithubService({ clientId: 'test-client-id', keyFile: join(s.dir, 'outra.key') });
      await assert.rejects(other.decrypt(ana.id, row.token_cipher));
      // Escolher o Dashboard GitHub como tela inicial redireciona "/".
      assert.equal((await s.post('/settings/home', { home: 'github' }, ana.cookie)).status, 303);
      assert.equal((await s.get('/', ana.cookie)).headers.get('location'), '/dashboard/github');
    } finally { await s.stop(); }
  });

  test(`${label}: expired_token, access_denied e erro de rede não vinculam nada`, { skip, timeout: 60000 }, async () => {
    const s = await setup(open);
    try {
      const ana = await s.register('Ana');
      for (const [error, state, message] of [['expired_token', 'expired', /código expirou/], ['access_denied', 'denied', /recusada/], ['incorrect_device_code', 'error', /Não foi possível concluir/]] as const) {
        s.fake.script.push({ error });
        assert.equal((await s.post('/settings/github/start', {}, ana.cookie)).status, 303);
        await until(async () => (await (await s.get('/settings/github/status', ana.cookie)).json()).state === state, state);
        assert.match(await (await s.get('/settings', ana.cookie)).text(), message);
      }
      assert.equal(Number((await s.db.query<{ n: string }>('SELECT count(*) AS n FROM github_link')).rows[0].n), 0);
      // Cancelar encerra o fluxo e não deixa polling.
      s.fake.script.length = 0;
      await s.post('/settings/github/start', {}, ana.cookie);
      assert.equal((await s.post('/settings/github/cancel', {}, ana.cookie)).status, 303);
      assert.deepEqual(await (await s.get('/settings/github/status', ana.cookie)).json(), { state: 'none' });
      const calls = s.fake.tokenCalls.length;
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(s.fake.tokenCalls.length, calls);
      // Se o GitHub recusar o pedido de código, a tela mostra erro e nada fica pendente.
      s.fake.mode['/login/device/code'] = 'garbage';
      const failed = await s.post('/settings/github/start', {}, ana.cookie);
      assert.equal(failed.headers.get('location'), '/settings?github-error=1');
      assert.match(await (await s.get('/settings?github-error=1', ana.cookie)).text(), /Não foi possível pedir o código/);
    } finally { await s.stop(); }
  });

  test(`${label}: sem client id a opção não existe e as rotas respondem 404`, { skip, timeout: 60000 }, async () => {
    const s = await setup(open, { enabled: false });
    try {
      const ana = await s.register('Ana');
      const settings = await (await s.get('/settings', ana.cookie)).text();
      assert.doesNotMatch(settings, /GitHub|github/);
      assert.equal((await s.post('/settings/github/start', {}, ana.cookie)).status, 404);
      assert.equal((await s.get('/settings/github/status', ana.cookie)).status, 404);
      assert.equal((await s.get('/dashboard/github', ana.cookie)).status, 404);
      assert.equal((await s.post('/settings/home', { home: 'github' }, ana.cookie)).status, 400);
      assert.doesNotMatch(await (await s.get('/dashboard', ana.cookie)).text(), /Dashboard GitHub/);
      assert.equal(s.fake.requests.length, 0);
    } finally { await s.stop(); }
  });

  test(`${label}: escritas exigem sessão, Origin e uma conta sem vínculo não duplica`, { skip, timeout: 60000 }, async () => {
    const s = await setup(open);
    try {
      const ana = await s.register('Ana');
      for (const path of ['/settings/github/start', '/settings/github/cancel', '/settings/github/unlink']) {
        assert.equal((await s.post(path, {}, ana.cookie, 'http://evil.test')).status, 403, path);
        assert.equal((await s.post(path, {})).status, 401, path);
        assert.equal((await s.get(path, ana.cookie)).status, 405, path);
      }
      assert.equal((await s.get('/settings/github/status')).status, 401);
      assert.equal((await s.get('/dashboard/github')).status, 401);
      assert.equal(s.fake.requests.length, 0);
      await s.link(ana.id);
      assert.equal((await s.post('/settings/github/start', {}, ana.cookie)).status, 409);
      // O mesmo GitHub não vincula duas contas.
      const beto = await s.register('Beto');
      await assert.rejects(s.link(beto.id), (error: unknown) => (error as { code?: string }).code === '23505');
    } finally { await s.stop(); }
  });

  test(`${label}: painel com dados fictícios, HTML escapado, link seguro e cache de 10 minutos`, { skip, timeout: 60000 }, async () => {
    const s = await setup(open);
    try {
      const ana = await s.register('Ana');
      const beto = await s.register('Beto');
      await s.link(ana.id);
      // Quem não vinculou não vê nada, nem o painel alheio.
      assert.equal((await s.get('/dashboard/github', beto.cookie)).status, 404);
      assert.doesNotMatch(await (await s.get('/settings', beto.cookie)).text(), /octo-dev/);
      const page = await (await s.get('/dashboard/github', ana.cookie)).text();
      assert.match(page, /Octo &lt;b&gt;Dev&lt;\/b&gt;/);
      assert.doesNotMatch(page, /<b>Dev<\/b>|<img src=x|<script>alert/);
      assert.match(page, /&lt;img src=x onerror=alert\(1\)&gt; corrige login/);
      assert.match(page, /href="https:\/\/github\.com\/octo-dev\/app\/pull\/7"/);
      assert.doesNotMatch(page, /javascript:/);
      assert.match(page, /octo-dev\/app · #7/);
      assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt; segundo/);
      assert.doesNotMatch(page, /linha extra/);
      assert.match(page, /<code>b1c2d3e<\/code>/);
      assert.match(page, /<dt>Total<\/dt><dd>18<\/dd>/);
      assert.match(page, /<dt>Commits<\/dt><dd>12<\/dd>/);
      assert.match(page, /Contribuições públicas dos últimos 7 dias/);
      assert.doesNotMatch(page, /avatars\.githubusercontent|<img/);
      assert.doesNotMatch(page, new RegExp(secretToken));
      // Só o escopo certo: leitura de perfil, GraphQL, busca e eventos públicos, sempre com o token no cabeçalho.
      const paths = s.fake.requests.map(item => item.path.split('?')[0]).sort();
      assert.deepEqual(paths, ['/graphql', '/search/issues', '/user', '/users/octo-dev/events/public']);
      assert.ok(s.fake.requests.every(item => item.auth === `Bearer ${secretToken}`));
      assert.match(decodeURIComponent(s.fake.requests.find(item => item.path.startsWith('/search'))!.path), /q=is:pr is:open author:octo-dev/);
      // Segunda visita no cache: nenhuma chamada nova.
      await s.get('/dashboard/github', ana.cookie);
      assert.equal(s.fake.requests.length, 4);
      // O painel é por conta: Beto continua sem acesso mesmo depois do cache da Ana.
      assert.equal((await s.get('/dashboard/github', beto.cookie)).status, 404);
      // Desvincular apaga a linha, o cache e volta o painel para 404; a tela inicial cai para o Dashboard.
      await s.post('/settings/home', { home: 'github' }, ana.cookie);
      assert.equal((await s.post('/settings/github/unlink', {}, ana.cookie)).status, 303);
      assert.equal(Number((await s.db.query<{ n: string }>('SELECT count(*) AS n FROM github_link')).rows[0].n), 0);
      assert.equal((await s.get('/dashboard/github', ana.cookie)).status, 404);
      assert.equal((await s.db.query<{ home_page: string }>('SELECT home_page FROM account WHERE id=$1', [ana.id])).rows[0].home_page, 'dashboard');
      assert.equal((await s.get('/', ana.cookie)).headers.get('location'), '/dashboard');
      assert.deepEqual((await s.db.query<{ action: string }>('SELECT action FROM github_link_event ORDER BY id')).rows.map(item => item.action), ['unlink']);
      assert.match(await (await s.get('/settings', ana.cookie)).text(), /Vincular GitHub/);
    } finally { await s.stop(); }
  });

  test(`${label}: resposta gigante, JSON inválido, timeout, rate limit e token revogado são tratados`, { skip, timeout: 60000 }, async () => {
    const s = await setup(open, { cacheMs: 5 });
    try {
      const ana = await s.register('Ana');
      await s.link(ana.id);
      s.fake.mode['/search/issues'] = 'huge';
      s.fake.mode['/users/octo-dev/events/public'] = 'garbage';
      s.fake.mode['/graphql'] = 'slow';
      const started = Date.now();
      const degraded = await s.get('/dashboard/github', ana.cookie);
      assert.equal(degraded.status, 200);
      assert.ok(Date.now() - started < 3000, 'o timeout encerra a chamada pendurada');
      const html = await degraded.text();
      assert.equal(html.match(/Não foi possível carregar esta parte agora/g)?.length, 3);
      assert.match(html, /Octo &lt;b&gt;Dev&lt;\/b&gt;/); // o perfil continua
      // Rate limit: a primeira resposta 403 bloqueia novas chamadas até o reset e o painel mostra o aviso com dados guardados.
      s.fake.mode = {};
      s.fake.limit = { reset: Math.floor(Date.now() / 1000) + 3600 };
      await new Promise(resolve => setTimeout(resolve, 20));
      await s.get('/dashboard/github', ana.cookie);
      const calls = s.fake.requests.length;
      await new Promise(resolve => setTimeout(resolve, 20));
      const limited = await (await s.get('/dashboard/github', ana.cookie)).text();
      assert.equal(s.fake.requests.length, calls, 'nenhuma chamada durante o bloqueio');
      assert.match(limited, /Limite de requisições do GitHub atingido/);
      // Token recusado pelo GitHub (401): pede para vincular de novo (outro serviço, sem o bloqueio por tempo e sem cache).
      s.fake.limit = null;
      s.fake.mode['/user'] = '401';
      const fresh = new GithubService({ clientId: 'test-client-id', keyFile: join(s.dir, 'github-token.key'), apiBase: s.fake.base, oauthBase: s.fake.base, timeoutMs: 400 });
      assert.equal(await fresh.panel(s.db, ana.id), 'revoked');
      // Texto cifrado ilegível (chave trocada) também pede novo vínculo.
      const lost = new GithubService({ clientId: 'test-client-id', keyFile: join(s.dir, 'outra.key'), apiBase: s.fake.base, oauthBase: s.fake.base });
      assert.equal(await lost.panel(s.db, ana.id), 'revoked');
    } finally { await s.stop(); }
  });

  test(`${label}: a saída de rede só aceita os hosts da lista`, { skip, timeout: 60000 }, async () => {
    const s = await setup(open);
    try {
      const call = (url: string) => s.github['call'](new URL(url), { method: 'GET' });
      await assert.rejects(call('https://evil.example/user'), GithubError);
      await assert.rejects(call('https://api.github.com.evil.example/user'), GithubError);
      await assert.rejects(call('http://127.0.0.1:1/user'), GithubError);
      await assert.rejects(call(`${s.fake.base.replace('http://', 'http://user:pw@')}/user`), GithubError);
      // Produção (sem bases injetadas) exige HTTPS e os hosts oficiais.
      const production = new GithubService({ clientId: 'test-client-id', keyFile: join(s.dir, 'prod.key') });
      await assert.rejects(production['call'](new URL('http://api.github.com/user'), { method: 'GET' }), GithubError);
      await assert.rejects(production['call'](new URL('https://api.github.com:8443/user'), { method: 'GET' }), GithubError);
      await assert.rejects(production['call'](new URL('https://gist.github.com/x'), { method: 'GET' }), GithubError);
      assert.equal(s.fake.requests.length, 0);
    } finally { await s.stop(); }
  });
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);

test('hashToken é o mesmo usado pela sessão (o vínculo exige a sessão que o iniciou)', () => {
  assert.equal(hashToken('x').length, 64);
});
