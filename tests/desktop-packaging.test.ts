import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const read = (path: string) => readFileSync(path, 'utf8');
const stage = read('scripts/desktop/stage.mjs');
const nsi = read('scripts/desktop/windows.nsi');
const linux = read('scripts/desktop/linux.sh');
const workflow = read('.github/workflows/desktop.yml');

test('a versão da prévia é a mesma no pacote, nos instaladores e no workflow', () => {
  const number = stage.match(/version: '0\.1\.0-preview\.(\d+)'/)?.[1];
  assert(number);
  const version = '0.1.0-preview.' + number;
  assert(nsi.includes(`!define AppName "TalkByte Preview ${number}"`));
  assert(nsi.includes(`\\Uninstall\\TalkBytePreview${number}"`));
  assert(nsi.includes(`"DisplayVersion" "${version}"`));
  assert(nsi.includes(`TalkByte-${version}-win-x64.exe`));
  assert(linux.includes(`name=TalkByte-${version}\n`));
  assert(linux.includes(`Version: 0.1.0~preview.${number}\n`));
  assert(workflow.includes(`github.head_ref == 'desktop/preview-${number}'`));
  assert(workflow.includes(`gh release create v${version} --target "$TARGET" --draft --prerelease --latest=false`));
  for (const found of workflow.matchAll(/preview\.(\d+)/g)) assert.equal(found[1], number);
});

test('o instalador do Windows é montado no Linux, sem runner Windows', () => {
  assert(!/windows-(latest|\d)/.test(workflow));
  assert(!workflow.includes('pwsh'));
  assert(workflow.includes('apt-get install -y --no-install-recommends nsis'));
  assert(workflow.includes('mv bundle/electron.exe bundle/TalkByte.exe'));
  assert(workflow.includes('diff -r bundle unpacked'));
  for (const action of workflow.matchAll(/uses: \S+@(\S+)/g)) assert.match(action[1], /^[0-9a-f]{40}$/);
  // Caminhos de compilação do .nsi usam o separador do sistema que compila; os de instalação seguem do Windows.
  for (const line of nsi.split('\n').filter(item => /^\s*(OutFile|File |!include)/.test(item))) assert(!line.includes('\\'), line);
});

test('inventário de desinstalação gerado no Linux usa caminhos do Windows', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tb-nsis-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'bundle/resources/app'), { recursive: true });
  await mkdir(join(root, 'packages'));
  for (const file of ['TalkByte.exe', 'ffmpeg.dll', 'resources/app/main.mjs']) await writeFile(join(root, 'bundle', file), 'x');
  execFileSync(process.execPath, [resolve('scripts/desktop/uninstall-list.mjs')], { cwd: root });
  const lines = (await readFile(join(root, 'packages/remove.nsh'), 'utf8')).trim().split('\r\n');
  assert.deepEqual(lines.sort(), [
    'Delete "$INSTDIR\\ffmpeg.dll"', 'Delete "$INSTDIR\\resources\\app\\main.mjs"',
    'RMDir "$INSTDIR\\resources"', 'RMDir "$INSTDIR\\resources\\app"'
  ]);
});
