import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, stat, symlink, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
// @ts-expect-error módulos .mjs sem tipos
import { FolderError, folderStore, inside, validateFolder } from '../apps/bridge/folders.mjs';
// @ts-expect-error módulos .mjs sem tipos
import { mapTool, prepareApproval, startApprovalServer } from '../apps/bridge/adapters/claude-folder.mjs';
import { internalAddress, allowedEndpoint } from '../apps/web/src/web-push.ts';

// Auditoria dos agentes (Etapa 12). Só caminhos e dados sintéticos em diretórios temporários.
const windows = process.platform === 'win32';

async function sandbox() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'tb-audit-')));
  const home = join(base, 'users', 'ana');
  const project = join(home, 'proj');
  await mkdir(project, { recursive: true });
  return { base, home, project, done: () => rm(base, { recursive: true, force: true }) };
}

test('pastas: dados do TalkByte e credenciais conhecidas nunca são autorizáveis, mesmo sem protectedPaths', { skip: windows }, async () => {
  const s = await sandbox();
  try {
    const sensitive = ['.talkbyte-bridge', '.config/TalkByte', 'Library/Application Support/TalkByte',
      '.ssh', '.gnupg', '.aws', '.claude', '.codex'];
    for (const name of sensitive) {
      const dir = join(s.home, name);
      await mkdir(join(dir, 'sub'), { recursive: true });
      await assert.rejects(validateFolder(dir, { home: s.home }), FolderError, name);
      await assert.rejects(validateFolder(join(dir, 'sub'), { home: s.home }), FolderError, name + '/sub');
    }
    // Pelo registro, inclusive a revalidação em get().
    const store = folderStore(join(s.base, 'registro'));
    await assert.rejects(store.add(join(s.home, '.config', 'TalkByte'), { home: s.home }), FolderError);
    const ok = await store.add(s.project, { home: s.home });
    assert.equal((await store.get(ok.id, { home: s.home }))?.path, s.project);
  } finally { await s.done(); }
});

test('pastas: pasta registrada trocada por link depois deixa de valer (TOCTOU da aprovação, parte verificável)', { skip: windows }, async () => {
  const s = await sandbox();
  try {
    const store = folderStore(join(s.base, 'registro'));
    const entry = await store.add(s.project, { home: s.home });
    const outside = join(s.base, 'fora');
    await mkdir(outside);
    await rm(s.project, { recursive: true });
    await symlink(outside, s.project);
    assert.equal(await store.get(entry.id, { home: s.home }), undefined);
    // Limite documentado: depois da checagem o CLI executa. Um link criado dentro da pasta
    // entre inside() e o uso não é visto; por isso o relay confere de novo antes de cada decisão.
    await rm(s.project);
    await mkdir(s.project);
    await symlink(outside, join(s.project, 'atalho'));
    assert.equal(await inside(s.project, 'atalho/x.txt'), false);
    assert.equal(await inside(s.project, join(s.project, 'atalho')), false);
  } finally { await s.done(); }
});

test('inside: ~, junções e formas absolutas equivalentes não saem da pasta', { skip: windows }, async () => {
  const s = await sandbox();
  try {
    await mkdir(join(s.project, 'a'));
    await symlink('/', join(s.project, 'raiz'));
    for (const target of ['~/.ssh/id_rsa', '~', '~x/y', '../x', 'a/../../x', join(s.project, '..', 'x'),
      s.project + '/../proj-irma/x', 'raiz/etc/passwd', '/etc/passwd', 'a/\0b']) {
      assert.equal(await inside(s.project, target), false, target);
    }
    assert.equal(await inside(s.project, 'a/novo.txt'), true);
    assert.equal(await inside(s.project, join(s.project, 'a')), true);
  } finally { await s.done(); }
});

test('mapTool: padrões de glob com chaves, ~ e ".." embutido são recusados', () => {
  const root = '/pasta';
  for (const pattern of ['{../,}segredo', '{..,a}/x', '**/..', 'a/{b/../..,c}', '~/x', '/etc/*', '..\\x']) {
    assert.equal(mapTool('Glob', { pattern }, root), undefined, pattern);
    assert.equal(mapTool('Grep', { pattern: 'x', glob: pattern }, root), undefined, pattern);
  }
  assert.deepEqual(mapTool('Glob', { pattern: 'src/**/*.{ts,tsx}' }, root)?.paths, [root]);
  assert.equal(mapTool('Read', { file_path: 1 }, root), undefined);
  assert.equal(mapTool('toString', { file_path: 'a' }, root), undefined);
  assert.equal(mapTool('__proto__', { file_path: 'a' }, root), undefined);
});

test('aprovação: arquivos privados 0600 em diretório 0700 e o token não vai ao argv nem ao log', { skip: windows }, async () => {
  const seen: unknown[] = [];
  const approval = await prepareApproval(async (q: unknown) => { seen.push(q); return true; });
  try {
    const mode = async (path: string) => (await stat(path)).mode & 0o777;
    const dir = approval.file.replace(/\/mcp\.json$/, '');
    assert.equal(await mode(dir), 0o700);
    assert.equal(await mode(approval.file), 0o600);
    const config = JSON.parse(await readFile(approval.file, 'utf8'));
    const server = config.mcpServers.talkbyte;
    assert.deepEqual(Object.keys(server.env).sort(), ['TALKBYTE_APPROVAL_TOKEN', 'TALKBYTE_APPROVAL_URL']);
    assert.deepEqual(server.args.length, 1);
    assert.equal(server.args.some((arg: string) => arg.includes(server.env.TALKBYTE_APPROVAL_TOKEN)), false);
    assert.match(server.env.TALKBYTE_APPROVAL_URL, /^http:\/\/127\.0\.0\.1:\d+\/approve$/);
  } finally { await approval.close(); }
  await assert.rejects(stat(approval.file));
});

test('servidor de aprovação: entradas maliciosas do CLI não viram permissão e o servidor fecha', async () => {
  const seen: Array<{ name: string; input: unknown }> = [];
  const server = await startApprovalServer(async (q: { name: string; input: unknown }) => { seen.push(q); return false; });
  try {
    const headers = { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json' };
    const post = (body: string, extra: Record<string, string> = {}) =>
      fetch(server.url, { method: 'POST', body, headers: { ...headers, ...extra }, redirect: 'error' });
    assert.equal((await post('{"tool_name":1}')).status, 400);
    assert.equal((await post('null')).status, 400);
    assert.equal((await post('[]')).status, 400);
    const deep = '['.repeat(60_000);
    assert.equal((await post(deep)).status, 400);
    // Token com a mesma sequência em maiúsculas, com espaços ou truncado.
    for (const value of [server.token, 'Bearer ' + server.token.toUpperCase(), 'Bearer ' + server.token.slice(0, -1),
      'bearer ' + server.token, 'Bearer  ' + server.token]) {
      const response = await fetch(server.url, { method: 'POST', body: '{}', headers: { Authorization: value } });
      assert.equal(response.status, 401, value.slice(0, 12));
    }
    const refused = await post(JSON.stringify({ tool_name: 'Read', input: { file_path: '%2e%2e/%2e%2e/etc/passwd' }, tool_use_id: 'x'.repeat(5000) }));
    assert.deepEqual(await refused.json(), { allow: false });
    assert.equal(seen.length, 1);
    // O servidor só vale no loopback.
    assert.match(server.url, /^http:\/\/127\.0\.0\.1:/);
  } finally { await server.close(); }
  await assert.rejects(fetch(server.url, { method: 'POST', body: '{}' }));
});

test('web push: endereços internos em formas alternativas e hosts fora da lista são recusados', () => {
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a00:1', '::ffff:c0a8:1', '::127.0.0.1', '::7f00:1',
    '64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::', '2002:a9fe:a9fe::1', '0:0:0:0:0:ffff:7f00:1', 'fe80::1', 'fd00::1', '169.254.169.254', '100.64.0.1']) {
    assert.equal(internalAddress(address), true, address);
  }
  for (const address of ['8.8.8.8', '142.250.0.1', '2607:f8b0:4004:c07::5f', '::ffff:808:808', '64:ff9b::808:808', '2002:808:808::1']) {
    assert.equal(internalAddress(address), false, address);
  }
  for (const endpoint of ['https://fcm.googleapis.com./x', 'https://fcm.googleapis.com:444/x', 'https://127.0.0.1/x', 'http://fcm.googleapis.com/x',
    'https://user@fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.test/x', 'https://evil.test/fcm.googleapis.com', 'https://[::1]/x',
    'https://x.notify.windows.com.evil.test/x']) {
    assert.equal(allowedEndpoint(endpoint), false, endpoint);
  }
  assert.equal(allowedEndpoint('https://fcm.googleapis.com/fcm/send/abc'), true);
  assert.equal(allowedEndpoint('https://abc123.notify.windows.com/w/?token=x'), true);
});

test('servidor desktop: só a credencial efêmera exata e o Host de loopback passam; nada vale por cookie ou query', async () => {
  const { openDatabase } = await import('../apps/web/src/database.ts');
  const { createTalkByteServer } = await import('../apps/web/src/server.ts');
  const db = await openDatabase();
  const key = 'k'.repeat(64);
  const server = createTalkByteServer(db, undefined, key);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const status = (headers: Record<string, string>, path = '/health') => fetch(origin + path, { headers }).then(r => r.status);
    assert.equal(await status({ 'X-TalkByte-Desktop': key }), 200);
    for (const value of ['', 'k'.repeat(63), 'k'.repeat(65), 'K'.repeat(64), key + ', ' + key]) {
      assert.equal(await status({ 'X-TalkByte-Desktop': value }), 403, value.slice(0, 8));
    }
    assert.equal(await status({}), 403);
    assert.equal(await status({ Cookie: 'x-talkbyte-desktop=' + key }), 403);
    assert.equal(await status({}, '/health?x-talkbyte-desktop=' + key), 403);
    // Host de outra origem (DNS rebinding) é recusado mesmo com a credencial. fetch não deixa trocar o Host.
    const { request } = await import('node:http');
    const withHost = (host: string) => new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: address.port, path: '/health', headers: { Host: host, 'X-TalkByte-Desktop': key } },
        res => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('error', reject);
      req.end();
    });
    assert.equal(await withHost(`127.0.0.1:${address.port}`), 200);
    assert.equal(await withHost('evil.test'), 403);
    assert.equal(await withHost(`localhost:${address.port}`), 403);
  } finally { server.closeAllConnections(); server.close(); await db.close(); }
});

test('ambiente dos filhos: só a lista fechada; segredos do processo e extras fora da lista nunca chegam ao CLI', { skip: windows }, async () => {
  const { chmod, writeFile: write } = await import('node:fs/promises');
  // @ts-expect-error módulo .mjs sem tipos
  const { exchange } = await import('../apps/bridge/adapters/cli.mjs');
  const bin = await mkdtemp(join(tmpdir(), 'tb-bin-'));
  const secrets: Record<string, string> = { TALKBYTE_DEVICE_TOKEN: 'a', TB_SESSION_COOKIE: 'b', ANTHROPIC_API_KEY: 'c', OPENAI_API_KEY: 'd',
    GITHUB_TOKEN: 'e', NODE_OPTIONS: '--require=/x', LD_PRELOAD: '/x.so', TALKBYTE_BRIDGE_DIR: '/x', DATABASE_URL: 'f' };
  const saved = Object.fromEntries(Object.keys(secrets).concat('PATH').map(key => [key, process.env[key]]));
  try {
    await write(join(bin, 'claude'), '#!/bin/sh\nnode -e \'process.stdout.write(JSON.stringify({env:process.env})+"\\n")\'\n');
    await chmod(join(bin, 'claude'), 0o700);
    Object.assign(process.env, secrets, { PATH: bin + ':' + process.env.PATH });
    const run = async (extra?: Record<string, string>) => {
      const seen: Array<{ env: Record<string, string> }> = [];
      for await (const item of exchange('claude-code', [], new AbortController().signal, async function* (_send: unknown, frames: AsyncIterable<{ env: Record<string, string> }>) {
        for await (const frame of frames) yield frame;
      }, extra ? { env: extra } : {})) seen.push(item);
      return seen[0].env;
    };
    const allowed = new Set(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'TMP', 'TEMP', 'LANG', 'PWD', 'SHLVL', '_', 'OLDPWD']);
    const plain = await run();
    for (const name of Object.keys(plain)) assert.ok(allowed.has(name), name);
    for (const name of Object.keys(secrets)) assert.equal(name in plain, false, name);
    const withApproval = await run({ TALKBYTE_APPROVAL_URL: 'http://127.0.0.1:1/approve', TALKBYTE_APPROVAL_TOKEN: 'x'.repeat(43) });
    assert.equal(withApproval.TALKBYTE_APPROVAL_TOKEN, 'x'.repeat(43));
    for (const name of Object.keys(secrets)) assert.equal(name in withApproval, false, name);
    await assert.rejects(run({ ANTHROPIC_API_KEY: 'x' }));
    await assert.rejects(run({ TALKBYTE_APPROVAL_TOKEN: 'x'.repeat(600) }));
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(bin, { recursive: true, force: true });
  }
});

test('Electron: janela isolada, sem permissões, sem janelas novas e preload mínimo (guarda estática)', async () => {
  const main = await readFile(new URL('../scripts/desktop/main.mjs', import.meta.url), 'utf8');
  const preload = await readFile(new URL('../scripts/desktop/preload.cjs', import.meta.url), 'utf8');
  for (const needle of ['nodeIntegration: false', 'contextIsolation: true', 'sandbox: true', 'webSecurity: true', 'webviewTag: false',
    "setWindowOpenHandler(() => ({ action: 'deny' }))", 'setPermissionRequestHandler((_sender, _permission, allow) => allow(false))',
    'setPermissionCheckHandler(() => false)', 'if (!local(details.url)) return done({ cancel: true })', 'event.senderFrame === event.sender.mainFrame']) {
    assert.ok(main.includes(needle), needle);
  }
  assert.equal(/nodeIntegration:\s*true|sandbox:\s*false|contextIsolation:\s*false|webSecurity:\s*false|allowRunningInsecureContent|enableRemoteModule/.test(main), false);
  // O preload expõe apenas notify/onOpen e as três chamadas de pastas, sem caminhos nem ipcRenderer.
  assert.deepEqual([...preload.matchAll(/exposeInMainWorld\('(\w+)'/g)].map(match => match[1]), ['talkbyteDesktop', 'talkbyte']);
  assert.deepEqual([...preload.matchAll(/ipcRenderer\.(send|invoke)\('([\w:-]+)'/g)].map(match => match[2]).sort(),
    ['talkbyte:folders', 'talkbyte:folders', 'talkbyte:folders', ...Array(4).fill('talkbyte:music'), 'talkbyte:notice']);
  assert.equal(/exposeInMainWorld\([^)]*ipcRenderer\s*[,)]/.test(preload), false);
  // Todo canal IPC valida remetente, quadro principal e origem antes de agir.
  assert.equal([...main.matchAll(/ipcMain\.(on|handle)\(/g)].length, 3);
});
