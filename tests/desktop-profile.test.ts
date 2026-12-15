import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { testProfile } from '../apps/web/src/desktop-profile.ts';

const ok = { real: (value: string) => value, isEmptyDirectory: () => true };

test('sem argumento nem variável o perfil padrão do usuário é mantido', () => {
  assert.equal(testProfile(['TalkByte.exe'], {}, 'C:\\Users\\a\\AppData\\Local\\Temp', ok, path.win32), undefined);
  assert.equal(testProfile([], {}, '/tmp', ok, path.posix), undefined);
});

test('aceita só diretório vazio dentro do tmp (Windows e POSIX)', () => {
  const tmp = 'C:\\Users\\a\\AppData\\Local\\Temp';
  const dir = tmp + '\\tb-smoke-profile-1';
  assert.equal(testProfile(['--talkbyte-test-profile=' + dir], {}, tmp, ok, path.win32), dir);
  assert.equal(testProfile([], { TALKBYTE_TEST_PROFILE: '/tmp/x1' }, '/tmp', ok, path.posix), '/tmp/x1');
});

test('recusa caminho fora do tmp, o próprio tmp, relativo, não vazio, inexistente e fuga por ..', () => {
  const win = (value: string) => testProfile(['--talkbyte-test-profile=' + value], {}, 'C:\\Temp', ok, path.win32);
  assert.throws(() => win('C:\\Users\\a\\AppData\\Roaming'), /pasta temporária/);
  assert.throws(() => win('C:\\Temp'), /pasta temporária/);
  assert.throws(() => win('D:\\Temp\\x'), /pasta temporária/);
  assert.throws(() => win('C:\\Temp\\..\\Users\\a'), /pasta temporária/);
  assert.throws(() => win('relativo'), /absoluto/);
  assert.throws(() => win(''), /absoluto/);
  assert.throws(() => testProfile(['--talkbyte-test-profile=/home/a/.config'], {}, '/tmp', ok, path.posix), /pasta temporária/);
  assert.throws(() => testProfile(['--talkbyte-test-profile=/tmp/x'], {}, '/tmp',
    { real: ok.real, isEmptyDirectory: () => false }, path.posix), /vazio/);
  assert.throws(() => testProfile(['--talkbyte-test-profile=/tmp/x'], {}, '/tmp',
    { real: () => { throw new Error('ENOENT'); }, isEmptyDirectory: () => true }, path.posix), /não existe/);
  // link simbólico que aponta para fora do tmp: realpath devolve o destino real
  assert.throws(() => testProfile(['--talkbyte-test-profile=/tmp/link'], {}, '/tmp',
    { real: v => v === '/tmp/link' ? '/home/a/.config' : v, isEmptyDirectory: () => true }, path.posix), /pasta temporária/);
});
