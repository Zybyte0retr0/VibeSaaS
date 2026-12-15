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
