import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const exec = promisify(execFile);

test('instalador Node funciona em qualquer sistema: instala, atualiza e remove sem tocar na credencial', async () => {
  const root = await mkdtemp(join(tmpdir(), 'talkbyte-desktop-'));
  const directory = join(root, 'private');
  const env = { ...process.env, TALKBYTE_BRIDGE_DIR: directory };
  const install = (action: string) => exec(process.execPath, ['scripts/bridge/install.mjs', action], { env });
  const cli = (...args: string[]) => exec(process.execPath, ['apps/bridge/desktop.mjs', ...args], { env });
  const launcher = process.platform === 'win32' ? 'talkbyte-bridge.cmd' : 'talkbyte-bridge';
  try {
    await install('install');
    assert((await stat(join(directory, 'install', launcher))).isFile());
    if (process.platform !== 'win32') assert.equal((await stat(directory)).mode & 0o777, 0o700);
    assert.deepEqual(JSON.parse((await cli('status')).stdout), { pairing: 'missing' });
    await assert.rejects(install('install'), /já está instalado/);
    await install('update');
    await install('uninstall');
    await assert.rejects(stat(join(directory, 'install')), { code: 'ENOENT' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('instalador POSIX valida a instalação e preserva a credencial ao atualizar ou remover', {
  skip: process.platform === 'win32'
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'talkbyte-desktop-'));
  const directory = join(root, 'private');
  const env = { ...process.env, TALKBYTE_BRIDGE_DIR: directory };
  const install = (action: string) => exec('sh', ['scripts/bridge/install.sh', action], { env });
  const cli = (...args: string[]) => exec(join(directory, 'install', 'talkbyte-bridge'), args, { env });
  const device = join(directory, 'device.json');
  const synthetic = JSON.stringify({ origin: 'http://127.0.0.1:3000', token: 'f'.repeat(43) });
  try {
    await install('install');
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
    assert.deepEqual(JSON.parse((await cli('status')).stdout), { pairing: 'missing' });
    await writeFile(device, synthetic, { mode: 0o600 });
    await assert.rejects(install('install'), /já está instalado/);
    assert.deepEqual(JSON.parse((await cli('status')).stdout), { pairing: 'configured' });
    assert.doesNotMatch((await cli('doctor')).stdout, /ffff|127\.0\.0\.1|device\.json/);
    await install('update');
    assert.equal(await readFile(device, 'utf8'), synthetic);
    await install('uninstall');
    assert.equal(await readFile(device, 'utf8'), synthetic);
    await assert.rejects(stat(join(directory, 'install')), { code: 'ENOENT' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Bridge recusa credenciais POSIX expostas e links', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'talkbyte-desktop-'));
  const directory = join(root, 'private');
  const env = { ...process.env, TALKBYTE_BRIDGE_DIR: directory };
  const cli = (...args: string[]) => exec(process.execPath, ['apps/bridge/desktop.mjs', ...args], { env });
  const device = join(directory, 'device.json');
  try {
    await cli('setup');
    await writeFile(device, JSON.stringify({ origin: 'http://localhost:3000', token: 'f'.repeat(43) }));
    await chmod(device, 0o644);
    assert.deepEqual(JSON.parse((await cli('status')).stdout), { pairing: 'invalid' });
    await rm(device);
    const target = join(root, 'target.json');
    await writeFile(target, '{}', { mode: 0o600 });
    await symlink(target, device);
    assert.deepEqual(JSON.parse((await cli('status')).stdout), { pairing: 'invalid' });
    await mkdir(join(directory, 'install'));
    await assert.rejects(exec(process.execPath, ['scripts/bridge/install.mjs', 'uninstall'], { env }), /não está marcado/);
    assert((await stat(join(directory, 'install'))).isDirectory());
  } finally { await rm(root, { recursive: true, force: true }); }
});
