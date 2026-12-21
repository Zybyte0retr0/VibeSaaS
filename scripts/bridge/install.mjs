import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeDirectory, setupDeviceDirectory } from '../../apps/bridge/private-device.mjs';

const marker = 'talkbyte-bridge-install.json';
const installation = join(bridgeDirectory, 'install');
const operationLock = join(bridgeDirectory, 'install.lock');
const checkout = fileURLToPath(new URL('../../', import.meta.url));

async function activeInstallation() {
  let metadata;
  try { metadata = await lstat(installation); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (!metadata.isDirectory()) throw new Error('O caminho da instalação não é um diretório local.');
  try {
    const file = join(installation, marker);
    if (!(await lstat(file)).isFile()) throw new Error('Marcador inválido.');
    if (JSON.parse(await readFile(file, 'utf8')).name === 'talkbyte-bridge') return true;
  } catch { /* Unknown directories are left intact. */ }
  throw new Error('O caminho de instalação já existe e não está marcado como instalação do TalkByte.');
}

async function bridgeSources() {
  const sourceDirectory = join(checkout, 'apps', 'bridge');
  const adapters = await readdir(join(sourceDirectory, 'adapters'), { withFileTypes: true });
  const files = ['bridge.mjs', 'desktop.mjs', 'private-device.mjs', 'privilege.mjs',
    ...adapters.filter(item => item.isFile() && /^[\w-]+\.mjs$/.test(item.name)).map(item => 'adapters/' + item.name)];
  const optionalModule = join(sourceDirectory, 'providers.mjs');
  try { if ((await lstat(optionalModule)).isFile()) files.push('providers.mjs'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  let manifest;
  try { manifest = JSON.parse(await readFile(join(checkout, 'BRIDGE-SHA256SUMS.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (manifest) {
    const listed = Object.keys(manifest.files ?? {}).filter(name => name.startsWith('apps/bridge/'));
    if (listed.length !== files.length || files.some(file => !listed.includes('apps/bridge/' + file))) {
      throw new Error('A lista de arquivos do pacote não corresponde ao manifesto.');
    }
  }
  const sources = new Map();
  for (const file of files) {
    const path = join(sourceDirectory, file);
    if (!(await lstat(path)).isFile()) throw new Error('O pacote contém um arquivo de execução inválido.');
    const data = await readFile(path);
    if (manifest && createHash('sha256').update(data).digest('hex') !== manifest.files?.['apps/bridge/' + file]) {
      throw new Error('A verificação do conteúdo do pacote falhou.');
    }
    sources.set(file, data);
  }
  const version = manifest?.version ?? JSON.parse(await readFile(join(checkout, 'package.json'), 'utf8')).version;
  return { sources, version };
}

async function prepareInstallation(stage) {
  const { sources, version } = await bridgeSources();
  await mkdir(join(stage, 'adapters'), { mode: 0o700 });
  for (const [file, data] of sources) await writeFile(join(stage, file), data, { mode: 0o600 });
  const launcher = join(stage, 'talkbyte-bridge');
  await writeFile(launcher, [
    '#!/bin/sh',
    'set -eu',
    'script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)',
    'export TALKBYTE_BRIDGE_DIR="$(dirname -- "$script_dir")"',
    'exec node "$script_dir/desktop.mjs" "$@"',
    ''
  ].join('\n'), { mode: 0o700 });
  if (process.platform !== 'win32') await chmod(launcher, 0o700);
  await writeFile(join(stage, 'talkbyte-bridge.cmd'), [
    '@echo off',
    'setlocal',
    'set "TALKBYTE_BRIDGE_DIR=%~dp0.."',
    'node "%~dp0desktop.mjs" %*',
    'exit /b %ERRORLEVEL%',
    ''
  ].join('\r\n'), { mode: 0o600 });
  await writeFile(join(stage, marker), JSON.stringify({ name: 'talkbyte-bridge', version }), { mode: 0o600 });
  return version;
}

async function install(update) {
  const exists = await activeInstallation();
  if (update && !exists) throw new Error('Instale o Bridge antes de atualizar.');
  if (exists && !update) throw new Error('O Bridge já está instalado. Use update.');
  const stage = await mkdtemp(join(bridgeDirectory, 'install-stage-'));
  let backup;
  try {
    const version = await prepareInstallation(stage);
    if (exists) {
      backup = await mkdtemp(join(bridgeDirectory, 'install-backup-'));
      await rmdir(backup);
      await rename(installation, backup);
    }
    try { await rename(stage, installation); }
    catch (error) {
      if (backup) {
        await rename(backup, installation);
        backup = undefined;
      }
      throw error;
    }
    if (backup) await rm(backup, { recursive: true });
    const launcher = process.platform === 'win32' ? 'talkbyte-bridge.cmd' : 'talkbyte-bridge';
    console.log(`TalkByte Bridge ${version} · ${join(installation, launcher)}`);
    console.log('Use doctor para verificar os requisitos e pair para parear.');
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function main([action = 'install', ...rest]) {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Instale Node.js 24 ou posterior.');
  if (rest.length || !['install', 'update', 'uninstall'].includes(action)) {
    throw new Error('Use install, update ou uninstall.');
  }
  await setupDeviceDirectory();
  try { await mkdir(operationLock, { mode: 0o700 }); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('Outra operação de instalação mantém o bloqueio install.lock.');
    throw error;
  }
  try {
    if (action === 'uninstall') {
      if (await activeInstallation()) await rm(installation, { recursive: true });
      console.log('Aplicativo removido. A credencial local foi preservada. Revogue o dispositivo no navegador antes de removê-la.');
    } else await install(action === 'update');
  } finally { await rmdir(operationLock); }
}

try { await main(process.argv.slice(2)); }
catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
