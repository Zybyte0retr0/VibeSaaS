import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { desktopData } from '../apps/web/src/desktop.ts';
const bridgeModule = '../apps/bridge/private-device.mjs';
const { assertPrivate, bridgeDirectoryFor } = await import(bridgeModule);

// Simula o Windows com path.win32 injetado: roda igual no Linux e no Windows.
const profile = 'C:\\Users\\teste';

test('pasta de dados do desktop usa separadores e raiz do Windows', () => {
  assert.equal(desktopData(`${profile}\\AppData\\Roaming`, path.win32), `${profile}\\AppData\\Roaming\\TalkByte\\postgres`);
  assert.throws(() => desktopData('', path.win32));
  assert.throws(() => desktopData('AppData\\Roaming', path.win32));
});

test('pasta do Bridge vem do perfil do usuário (os.homedir) ou de TALKBYTE_BRIDGE_DIR', () => {
  assert.equal(bridgeDirectoryFor({}, profile, path.win32), `${profile}\\.talkbyte-bridge`);
  assert.equal(bridgeDirectoryFor({ HOME: '/tmp/ignorado' }, profile, path.win32), `${profile}\\.talkbyte-bridge`);
  assert.equal(bridgeDirectoryFor({ TALKBYTE_BRIDGE_DIR: 'D:\\dados\\ponte' }, profile, path.win32), 'D:\\dados\\ponte');
  assert.equal(bridgeDirectoryFor({}, '/home/ana', path.posix), '/home/ana/.talkbyte-bridge');
});

test('permissões POSIX só valem fora do Windows; tipo e links valem sempre', () => {
  const file = (over = {}) => ({ isFile: () => true, isDirectory: () => false, uid: 1000, mode: 0o100644, nlink: 1, ...over });
  const dir = (over = {}) => ({ isFile: () => false, isDirectory: () => true, uid: 1000, mode: 0o040755, nlink: 2, ...over });
  assert.doesNotThrow(() => assertPrivate(file(), false, true));
  assert.doesNotThrow(() => assertPrivate(dir({ uid: 0 }), true, true));
  assert.throws(() => assertPrivate(file({ nlink: 2 }), false, true), /links adicionais/);
  assert.throws(() => assertPrivate(dir(), false, true), /caminho local comum/);
  assert.throws(() => assertPrivate(file(), true, true), /caminho local comum/);
  assert.throws(() => assertPrivate(file(), false, false, 1000), /0600/);
  assert.throws(() => assertPrivate(dir(), true, false, 1000), /0700/);
  assert.throws(() => assertPrivate(file({ mode: 0o100600, uid: 7 }), false, false, 1000), /0600/);
  assert.doesNotThrow(() => assertPrivate(file({ mode: 0o100600 }), false, false, 1000));
});

test('nenhum código usa URL.pathname como caminho de arquivo nem file:// montado à mão', () => {
  const roots = ['apps/web/src', 'apps/bridge', 'scripts', 'tests'];
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
      if (!/\.(ts|mjs|js)$/.test(entry.name) || entry.name === 'windows-compat.test.ts') continue;
      const text = readFileSync(full, 'utf8');
      if (/import\.meta\.url\)\.pathname|`file:\/\/\$\{/.test(text)) found.push(full);
    }
  };
  roots.forEach(walk);
  assert.deepEqual(found, []);
});

test('.gitignore e fontes de texto toleram CRLF (autocrlf do Git no Windows)', () => {
  assert.deepEqual('a\r\nb\n'.split(/\r?\n/), ['a', 'b', '']);
  assert.match(readFileSync('.gitattributes', 'utf8'), /^\* text=auto eol=lf$/m);
});

const { trustedOrigin, powershellPath, dpapiFailure, dpapi } = await import(bridgeModule);
const { userDataRoot } = await import('../apps/web/src/desktop.ts');

test('Bridge troca localhost HTTP por 127.0.0.1 e mantém o restante', () => {
  assert.equal(trustedOrigin('http://localhost:3000'), 'http://127.0.0.1:3000');
  assert.equal(trustedOrigin('http://LOCALHOST:8080/x'), 'http://127.0.0.1:8080');
  assert.equal(trustedOrigin('http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
  assert.equal(trustedOrigin('http://[::1]:3000'), 'http://[::1]:3000');
  assert.equal(trustedOrigin('https://localhost:3443'), 'https://localhost:3443');
  assert.throws(() => trustedOrigin('http://localhost.evil.test'), /HTTPS/);
});

test('raiz de dados do servidor no Windows usa APPDATA, depois o perfil, senão falha claro', () => {
  assert.equal(userDataRoot({ APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'win32', 'C:\\Users\\a'), 'C:\\Users\\a\\AppData\\Roaming');
  assert.equal(userDataRoot({}, 'win32', 'C:\\Users\\a'), 'C:\\Users\\a\\AppData\\Roaming');
  assert.equal(userDataRoot({ APPDATA: 'relativo' }, 'win32', 'C:\\Users\\a'), 'C:\\Users\\a\\AppData\\Roaming');
  assert.throws(() => userDataRoot({}, 'win32', ''), /APPDATA.*TALKBYTE_DATA/);
  assert.equal(userDataRoot({}, 'linux', '/home/a'), undefined);
});

test('DPAPI: caminho do PowerShell e mensagens acionáveis', () => {
  assert.equal(powershellPath({ SystemRoot: 'D:\\Win' }, path.win32), 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(powershellPath({}, path.win32), 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.match(dpapiFailure({ error: { code: 'ENOENT' } }, 'X'), /PowerShell 5\.1 não encontrado em X/);
  assert.match(dpapiFailure({ error: { code: 'ETIMEDOUT' } }, 'X'), /30 s/);
  assert.match(dpapiFailure({ error: { code: 'EACCES' } }, 'X'), /EACCES/);
  assert.match(dpapiFailure({ status: 1 }, 'X'), /código 1.*mesma conta/);
  assert.match(dpapiFailure({ status: 0, stdout: '' }, 'X'), /não devolveu dados/);
  const fake = (result: object) => ({ env: { SystemRoot: 'C:\\Windows' }, path: path.win32, spawn: () => result });
  assert.throws(() => dpapi('protect', 'x', fake({ error: { code: 'ENOENT' } })), /não encontrado/);
  assert.throws(() => dpapi('unprotect', 'x', fake({ status: 5, stdout: '' })), /código 5/);
  assert.equal(dpapi('protect', 'x', fake({ status: 0, stdout: 'abc' })), 'abc');
});
