import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// Puro e testável com path.win32: no Windows o perfil vem de os.homedir() (USERPROFILE), nunca de HOME.
export function bridgeDirectoryFor(env, home, api = { join, resolve }) {
  return api.resolve(env.TALKBYTE_BRIDGE_DIR ?? api.join(home, '.talkbyte-bridge'));
}

export const bridgeDirectory = bridgeDirectoryFor(process.env, homedir());
const config = join(bridgeDirectory, 'device.json');
const windows = process.platform === 'win32';

export function trustedOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Informe uma origem TalkByte válida.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) {
    throw new Error('Use HTTPS ou HTTP no loopback.');
  }
  // Com a verificação desligada, qualquer intermediário leria a credencial do dispositivo.
  if (url.protocol === 'https:' && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error('Reative a verificação de certificado (NODE_TLS_REJECT_UNAUTHORIZED=0 não é aceito).');
  }
  return url.origin;
}

export function assertPrivate(metadata, directory, isWindows = windows, uid = isWindows ? 0 : process.getuid()) {
  if (directory ? !metadata.isDirectory() : !metadata.isFile()) {
    throw new Error('O armazenamento do Bridge deve ser um caminho local comum, sem links.');
  }
  if (!isWindows && (metadata.uid !== uid || (metadata.mode & 0o077) !== 0)) {
    throw new Error(directory ? 'O diretório do Bridge deve pertencer à sua conta e ter permissão 0700.' :
      'A credencial do Bridge deve pertencer à sua conta e ter permissão 0600.');
  }
  if (!directory && metadata.nlink !== 1) throw new Error('A credencial não pode ter links adicionais.');
}

async function privateDirectory(create) {
  if (create) await mkdir(bridgeDirectory, { recursive: true, mode: 0o700 });
  assertPrivate(await lstat(bridgeDirectory), true);
}

export async function setupDeviceDirectory() {
  await privateDirectory(true);
}

function dpapi(operation, text) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser',
    '$value = [Console]::In.ReadToEnd()',
    operation === 'protect'
      ? '$bytes = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($value), $null, $scope); [Console]::Write([Convert]::ToBase64String($bytes))'
      : '$bytes = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($value), $null, $scope); [Console]::Write([Text.Encoding]::UTF8.GetString($bytes))'
  ].join('; ');
  const executable = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    input: text, encoding: 'utf8', timeout: 30000, maxBuffer: 8192, windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore']
  });
  if (result.error || result.status !== 0 || !result.stdout) {
    throw new Error('O armazenamento DPAPI do Bridge não está disponível para esta conta.');
  }
  return result.stdout;
}

export async function assertUnpaired() {
  await setupDeviceDirectory();
  try {
    await lstat(config);
    throw new Error('Já existe um pareamento local. Revogue o dispositivo anterior antes de trocar a configuração.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (windows) dpapi('protect', 'TalkByte Bridge DPAPI check');
}

export async function writeDevice(origin, token) {
  await setupDeviceDirectory();
  const payload = JSON.stringify({ origin: trustedOrigin(origin), token });
  const serialized = windows ? JSON.stringify({ dpapi: dpapi('protect', payload) }) : payload;
  const file = await open(config, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try { await file.writeFile(serialized, 'utf8'); } finally { await file.close(); }
}

export async function readDevice() {
  await privateDirectory(false);
  assertPrivate(await lstat(config), false);
  const flags = constants.O_RDONLY | (windows ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const file = await open(config, flags);
  const buffer = Buffer.alloc(8193);
  let bytes = 0;
  try {
    const metadata = await file.stat();
    assertPrivate(metadata, false);
    if (metadata.size > 8192) throw new Error('Credencial do Bridge inválida.');
    while (bytes < buffer.length) {
      const result = await file.read(buffer, bytes, buffer.length - bytes, bytes);
      if (!result.bytesRead) break;
      bytes += result.bytesRead;
    }
  } finally { await file.close(); }
  if (bytes > 8192) throw new Error('Credencial do Bridge inválida.');
  const serialized = buffer.subarray(0, bytes).toString('utf8');
  let record;
  try { record = JSON.parse(serialized); } catch { throw new Error('Credencial do Bridge inválida.'); }
  if (windows) {
    if (typeof record?.dpapi !== 'string') {
      throw new Error('Credencial legada sem DPAPI. Revogue o dispositivo e faça um novo pareamento.');
    }
    try { record = JSON.parse(dpapi('unprotect', record.dpapi)); }
    catch { throw new Error('A credencial DPAPI não pôde ser aberta por esta conta.'); }
  }
  if (typeof record?.token !== 'string' || !/^[\w-]{43}$/.test(record.token)) {
    throw new Error('Credencial do Bridge inválida.');
  }
  return { origin: trustedOrigin(record.origin), token: record.token };
}

export async function pairingStatus() {
  try { await readDevice(); return 'configured'; }
  catch (error) { return error.code === 'ENOENT' ? 'missing' : 'invalid'; }
}
