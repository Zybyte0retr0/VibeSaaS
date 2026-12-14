import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { test } from 'node:test';
// @ts-expect-error módulo .mjs sem tipos
import { FolderError, folderStore, inside, validateFolder } from '../apps/bridge/folders.mjs';
import { createDesktopFolders } from '../apps/web/src/desktop-folders.ts';

const windows = process.platform === 'win32';

async function sandbox() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'tb-folders-')));
  const home = join(base, 'users', 'ana');
  const bridge = join(home, '.bridge');
  const project = join(home, 'proj');
  await mkdir(project, { recursive: true });
  await mkdir(bridge, { recursive: true });
  return { base, home, bridge, project, done: () => rm(base, { recursive: true, force: true }) };
}
const refuses = (promise: Promise<unknown>) => assert.rejects(promise, FolderError);

test('validateFolder recusa raiz, home, ancestral, protegidos, arquivo, inexistente e relativo', async () => {
  const s = await sandbox();
  try {
    const options = { home: s.home, protectedPaths: [s.bridge] };
    await refuses(validateFolder(parse(s.base).root, options));
    await refuses(validateFolder(s.home, options));
    await refuses(validateFolder(join(s.base, 'users'), options));
    await refuses(validateFolder(s.bridge, options));
    await mkdir(join(s.bridge, 'sub'));
    await refuses(validateFolder(join(s.bridge, 'sub'), options));
    await refuses(validateFolder(s.home, { home: s.base, protectedPaths: [join(s.home, 'proj')] }));
    await writeFile(join(s.project, 'a.txt'), 'x');
    await refuses(validateFolder(join(s.project, 'a.txt'), options));
    await refuses(validateFolder(join(s.project, 'nao-existe'), options));
    await refuses(validateFolder('proj', options));
    await refuses(validateFolder(s.project + '\0', options));
    await refuses(validateFolder(42, options));
    assert.deepEqual(await validateFolder(s.project, options), { path: s.project, label: 'proj' });
  } finally { await s.done(); }
});

test('pasta por symlink é salva como realpath', { skip: windows }, async () => {
  const s = await sandbox();
  try {
    const link = join(s.base, 'atalho');
    await symlink(s.project, link);
    assert.equal((await validateFolder(link, { home: s.home })).path, s.project);
  } finally { await s.done(); }
});

test('inside confina caminhos à pasta autorizada', { skip: windows }, async () => {
  const s = await sandbox();
  try {
    const outside = join(s.base, 'fora');
    await mkdir(outside);
    await mkdir(join(s.project, 'src'));
    await writeFile(join(s.project, 'src', 'a.ts'), 'x');
    await symlink(outside, join(s.project, 'sai'));
    await symlink(join(s.project, 'src'), join(s.project, 'volta'));
    assert.equal(await inside(s.project, join(s.project, 'src', 'a.ts')), true);
    assert.equal(await inside(s.project, 'src/a.ts'), true);
    assert.equal(await inside(s.project, 'src/novo/arquivo.ts'), true);
    assert.equal(await inside(s.project, s.project), true);
    assert.equal(await inside(s.project, '../fora/x'), false);
    assert.equal(await inside(s.project, 'src/../../fora'), false);
    assert.equal(await inside(s.project, outside), false);
    assert.equal(await inside(s.project, 'sai/x.txt'), false);
    assert.equal(await inside(s.project, 'sai'), false);
    assert.equal(await inside(s.project, 'volta/a.ts'), true);
    assert.equal(await inside(s.project, s.project + '-irma/x'), false);
  } finally { await s.done(); }
});

test('folderStore: permissões, deduplicação, limite, remoção e revalidação', async () => {
  const s = await sandbox();
  try {
    const dir = join(s.base, 'store');
    const store = folderStore(dir);
    const options = { home: s.home };
    assert.deepEqual(await store.list(), []);
    const first = await store.add(s.project, options);
    assert.equal((await store.add(s.project, options)).id, first.id);
    assert.equal((await store.list()).length, 1);
    if (!windows) {
      assert.equal((await stat(dir)).mode & 0o777, 0o700);
      assert.equal((await stat(join(dir, 'folders.json'))).mode & 0o777, 0o600);
    }
    assert.equal((await store.get(first.id, options))?.path, s.project);
    await refuses(store.add(dir, options));
    for (let i = 0; i < 31; i++) {
      const extra = join(s.project, 'p' + i);
      await mkdir(extra);
      await store.add(extra, options);
    }
    const over = join(s.project, 'extra');
    await mkdir(over);
    await refuses(store.add(over, options));
    assert.equal(await store.remove(first.id), true);
    assert.equal(await store.remove(first.id), false);
    assert.equal((await store.list()).length, 31);
    const entry = await store.add(over, options);
    await rm(over, { recursive: true });
    assert.equal(await store.get(entry.id, options), undefined);
    assert.equal(await store.get('desconhecido', options), undefined);
  } finally { await s.done(); }
});

test('desktop-folders: só a janela confiável, no quadro principal e na origem, com limite', () => {
  const origin = 'http://127.0.0.1:41234';
  const id = '00000000-0000-4000-8000-000000000001';
  let clock = 0;
  const gate = createDesktopFolders({ trusted: () => ({ id: 1, origin }), now: () => clock, perMinute: 3 });
  const ask = (sender: number, url: string, action: unknown = 'list', mainFrame = true, target: unknown = undefined) =>
    gate.authorize({ sender, mainFrame, url, action, id: target });
  assert.equal(ask(2, origin + '/'), undefined, 'outra janela');
  assert.equal(ask(1, origin + '/', 'list', false), undefined, 'subquadro');
  assert.equal(ask(1, 'https://evil.test/'), undefined, 'origem externa');
  assert.equal(ask(1, 'data:text/html,x'), undefined, 'tela inicial');
  assert.equal(ask(1, origin + '/', 'delete'), undefined, 'ação desconhecida');
  assert.equal(ask(1, origin + '/', 'remove', true, '../x'), undefined, 'id inválido');
  assert.deepEqual(ask(1, origin + '/', 'list'), { action: 'list' });
  assert.deepEqual(ask(1, origin + '/x', 'remove', true, id.toUpperCase()), { action: 'remove', id });
  assert.deepEqual(ask(1, origin + '/', 'pick'), { action: 'pick' });
  assert.equal(ask(1, origin + '/', 'list'), undefined, 'excesso de chamadas');
  clock = 60_001;
  assert.deepEqual(ask(1, origin + '/', 'list'), { action: 'list' });
  gate.close();
  assert.equal(ask(1, origin + '/', 'list'), undefined, 'fechado');
});
