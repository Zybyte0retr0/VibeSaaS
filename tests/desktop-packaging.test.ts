import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { release, releaseInfo } from '../scripts/desktop/version.mjs';

const read = (path: string) => readFileSync(path, 'utf8');
const stage = read('scripts/desktop/stage.mjs');
const nsi = read('scripts/desktop/windows.nsi');
const linux = read('scripts/desktop/linux.sh');
const workflow = read('.github/workflows/desktop.yml');

test('a versão existe em um único arquivo e os pacotes, instaladores e rascunho leem dele', () => {
  assert.match(release.version, /^\d+\.\d+\.\d+-preview\.[1-9]\d*$/);
  // Nenhum outro arquivo do empacotamento repete número de prévia.
  const others = readdirSync('scripts/desktop').filter(name => name !== 'release.json').map(name => 'scripts/desktop/' + name);
  for (const path of [...others, '.github/workflows/desktop.yml']) {
    assert.doesNotMatch(read(path), /preview[.-]\d|Preview \d/, path);
  }
  assert(stage.includes('version: release.version'));
  assert(linux.includes('version.mjs') && linux.includes('Version: $deb_version'));
  assert(nsi.includes('version.nsh') && nsi.includes('"DisplayVersion" "${Version}"'));
  assert(workflow.includes('node scripts/desktop/version.mjs version'));
  assert.deepEqual(releaseInfo('0.1.0-preview.40'), { version: '0.1.0-preview.40', base: '0.1.0', preview: '40', tag: 'v0.1.0-preview.40',
    debVersion: '0.1.0~preview.40', title: 'TalkByte 0.1.0 Preview 40' });
  for (const bad of ['0.1.0', '0.1.0-preview.0', '0.1.0-preview.1"; x', '0.1.0-preview.1\n2']) assert.throws(() => releaseInfo(bad), bad);
});

test('rascunho só por gesto do dono, sempre rascunho e pré-lançamento, sem sobrescrever versão', () => {
  const [build, draft] = workflow.split('\n  preview-draft:\n');
  // Só o job do rascunho escreve, e só em execução manual do dono com a versão digitada.
  assert.equal(workflow.match(/contents: write/g)?.length, 1);
  assert(draft.includes('contents: write') && !build.includes('gh release'));
  assert(draft.includes("github.event_name == 'workflow_dispatch' && needs.plan.outputs.draft == 'true'"));
  assert(draft.includes('github.actor == github.repository_owner'));
  assert(draft.includes('--draft --prerelease --latest=false'));
  assert(draft.includes('SHA256SUMS.txt'));
  assert(!/--clobber|release (upload|edit|delete)|-X (PATCH|POST|DELETE)|draft=false/.test(workflow));
  assert(build.includes("github.event.pull_request.head.repo.full_name == github.repository"));
  // Entrada digitada chega por variável de ambiente, nunca interpolada no script.
  assert.equal(workflow.match(/\$\{\{ inputs\./g)?.length, 1);
  assert(workflow.includes('CONFIRM: ${{ inputs.confirm_version }}'));
});

test('o instalador do Windows é montado no Linux, sem runner Windows, com Actions fixadas por SHA', () => {
  assert(!/windows-(latest|\d)/.test(workflow));
  assert(!workflow.includes('pwsh'));
  assert(workflow.includes('apt-get install -y --no-install-recommends nsis'));
  assert(workflow.includes('mv bundle/electron.exe bundle/TalkByte.exe'));
  assert(workflow.includes('diff -r bundle unpacked'));
  for (const action of workflow.matchAll(/uses: \S+@(\S+)/g)) assert.match(action[1], /^[0-9a-f]{40}$/);
  // Caminhos de compilação do .nsi usam o separador do sistema que compila; os de instalação seguem do Windows.
  for (const line of nsi.split('\n').filter(item => /^\s*(OutFile|File |!include)/.test(item))) assert(!line.includes('\\'), line);
});

test('inventário de desinstalação e definições de versão gerados no Linux', async t => {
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
  assert((await readFile(join(root, 'packages/version.nsh'), 'utf8')).includes(`!define Version "${release.version}"`));
});

test('backups vão no pacote: o processo principal só importa o que o empacotamento copia', () => {
  const main = read('scripts/desktop/main.mjs');
  // stage.mjs copia a pasta compilada inteira, a pública inteira, main.mjs e preload.cjs.
  for (const part of ['dist/apps/web/src', 'apps/web/public', 'scripts/desktop/main.mjs', 'scripts/desktop/preload.cjs']) assert(stage.includes(`'${part}'`), part);
  for (const [, name] of main.matchAll(/'\.\/dist\/apps\/web\/src\/([\w-]+)\.js'/g)) assert(readdirSync('apps/web/src').includes(name + '.ts'), name);
  assert(main.includes("'./dist/apps/web/src/desktop-backup.js'"));
  assert(readdirSync('apps/web/public').includes('desktop-backup.js'));
  const preload = read('scripts/desktop/preload.cjs');
  for (const action of ['status', 'create', 'open', 'restore']) assert(preload.includes(`backup('${action}'`), action);
});
