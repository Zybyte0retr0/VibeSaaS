import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

const script = readFileSync('scripts/desktop/windows-local.ps1', 'utf8');
const workflow = readFileSync('.github/workflows/desktop.yml', 'utf8');
const config = JSON.parse(readFileSync('scripts/desktop/electron.json', 'utf8')) as {
  version: string; baseUrl: string; sha256: Record<string, string>;
};

test('versão e hash do Electron vêm de um único arquivo, usado por script e workflow', () => {
  assert.match(config.version, /^\d+\.\d+\.\d+$/);
  for (const platform of ['win32', 'linux']) assert.match(config.sha256[platform] ?? '', /^[0-9a-f]{64}$/);
  assert.ok(script.includes('scripts\\desktop\\electron.json'));
  assert.ok(workflow.includes('scripts/desktop/electron.json'));
  assert.ok(script.includes('.sha256.win32'));
  assert.ok(script.includes('Get-FileHash'));
  // O workflow não repete versão nem hash.
  assert.ok(!workflow.includes(config.version));
  for (const hash of Object.values(config.sha256)) {
    assert.ok(!workflow.includes(hash));
    assert.ok(!script.includes(hash));
  }
  assert.ok(!script.includes(config.version));
});

test('script não enfraquece a segurança e só baixa de github.com/electron', () => {
  assert.ok(!/-ExecutionPolicy\s+Bypass/i.test(script));
  assert.ok(!/Set-ExecutionPolicy/i.test(script));
  assert.ok(!/RunAs/i.test(script));
  assert.ok(!/--no-sandbox/i.test(script));
  assert.ok(!/netsh|New-NetFirewallRule/i.test(script));
  assert.equal(config.baseUrl, 'https://github.com/electron/electron/releases/download');
  const urls = [...script.matchAll(/https?:\/\/[^\s'")]+/g)].map(m => m[0]);
  for (const url of urls) {
    assert.ok(
      url.startsWith('https://github.com/electron/') || url === 'https://nodejs.org' || url === 'https://nodejs.org)'
        || url.startsWith('https://nsis.sourceforge.io'),
      url
    );
  }
  assert.ok(!urls.some(u => u.includes('electron') && !u.startsWith('https://github.com/electron/')));
});

test('.gitignore cobre cache, bundle e packages', () => {
  const ignore = readFileSync('.gitignore', 'utf8').split(/\r?\n/);
  for (const entry of ['.desktop-cache/', 'bundle/', 'packages/']) assert.ok(ignore.includes(entry));
});

test('script começa com BOM UTF-8 (Windows PowerShell 5.1 lê sem BOM como ANSI)', () => {
  const bytes = readFileSync('scripts/desktop/windows-local.ps1');
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.ok(![...bytes.subarray(3, 6)].every((b, i) => b === [0xef, 0xbb, 0xbf][i]));
});

test('-Fumaca roda o roteiro de fumaça com o TalkByte.exe do bundle e imprime PASSOU/FALHOU', () => {
  assert.match(script, /\[switch\]\$Fumaca/);
  assert.ok(script.includes('tests\\desktop-smoke.mjs'));
  assert.ok(!script.includes('--perfil-real'));
  assert.ok(script.includes("'PASSOU'") && script.includes("'FALHOU'"));
  const smoke = readFileSync('tests/desktop-smoke.mjs', 'utf8');
  for (const route of ['/dashboard', '/direct?', '/posts', '/communities', '/settings']) assert.ok(smoke.includes(route), route);
  assert.ok(smoke.includes('--talkbyte-test-profile=') && !smoke.includes('--perfil-real'));
  const main = readFileSync('scripts/desktop/main.mjs', 'utf8');
  assert.ok(main.includes("launchBackend(app.getPath('appData')"));
  // Só o contêiner root desliga a sandbox; nunca no Windows.
  assert.match(smoke, /const root = !windows && process\.getuid\(\) === 0;/);
});

test('cada prévia tem uma chave de desinstalação própria e versão consistente', () => {
  const nsi = readFileSync('scripts/desktop/windows.nsi', 'utf8');
  const stage = readFileSync('scripts/desktop/stage.mjs', 'utf8');
  const number = stage.match(/version: '0\.1\.0-preview\.(\d+)'/)?.[1];
  assert(number);
  assert(nsi.includes(`!define AppName "TalkByte Preview ${number}"`));
  assert(nsi.includes(`\\Uninstall\\TalkBytePreview${number}"`));
  assert(nsi.includes(`"DisplayVersion" "0.1.0-preview.${number}"`));
});
