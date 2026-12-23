import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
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
  // O servidor local escuta em 127.0.0.1. No Windows, "localhost" pode resolver primeiro para ::1 e falhar.
  if (url.protocol === 'http:' && url.hostname === 'localhost') url.hostname = '127.0.0.1';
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

export function powershellPath(env = process.env, api = { join }) {
  return api.join(env.SystemRoot ?? env.windir ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

// Mensagens acionáveis, sem repassar a saída do PowerShell (pode conter dados sensíveis).
export function dpapiFailure(result, executable) {
  if (result.error?.code === 'ENOENT') {
    return `Windows PowerShell 5.1 não encontrado em ${executable}. O Bridge usa o DPAPI por ele. Ative o recurso "Windows PowerShell 2.0/5.1" do Windows ou defina SystemRoot corretamente e tente de novo.`;
  }
  if (result.error?.code === 'ETIMEDOUT') {
    return 'O PowerShell demorou mais de 30 s para acessar o DPAPI. Feche processos travados do PowerShell, confira o antivírus e tente de novo.';
  }
  if (result.error) {
    return `Não foi possível iniciar o PowerShell (${result.error.code ?? 'erro'}). Confira se ${executable} pode ser executado por esta conta.`;
  }
  if (result.status !== 0) {
    return `O DPAPI do Windows falhou (código ${result.status ?? 'desconhecido'}). Use a mesma conta do Windows que fez o pareamento e confira se o PowerShell não está em modo restrito por política.`;
  }
  return 'O DPAPI do Windows não devolveu dados. Tente de novo; se persistir, revogue o dispositivo e faça um novo pareamento.';
}

export function dpapi(operation, text, deps = {}) {
  const run = deps.spawn ?? spawnSync;
  const env = deps.env ?? process.env;
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser',
    '$value = [Console]::In.ReadToEnd()',
    operation === 'protect'
      ? '$bytes = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($value), $null, $scope); [Console]::Write([Convert]::ToBase64String($bytes))'
      : '$bytes = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($value), $null, $scope); [Console]::Write([Text.Encoding]::UTF8.GetString($bytes))'
  ].join('; ');
  const executable = powershellPath(env, deps.path);
  const result = run(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    input: text, encoding: 'utf8', timeout: 30000, maxBuffer: 8192, windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore']
  });
  if (result.error || result.status !== 0 || !result.stdout) throw new Error(dpapiFailure(result, executable));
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

// Só um processo por vez grava a credencial: vários adaptadores no mesmo computador dividem o mesmo arquivo.
const lockPath = join(bridgeDirectory, 'device.lock');
const staleLockMs = 90_000;

async function locked(work) {
  const deadline = Date.now() + staleLockMs + 5000;
  for (;;) {
    try {
      await (await open(lockPath, 'wx', 0o600)).close();
      break;
    } catch (error) {
      // No Windows, abrir um arquivo que está sendo apagado devolve EPERM.
      if (error.code !== 'EEXIST' && !(windows && error.code === 'EPERM')) throw error;
      const held = await lstat(lockPath).catch(() => undefined);
      // Processo encerrado no meio: a trava velha é descartada.
      if (held && Date.now() - held.mtimeMs > staleLockMs) await rm(lockPath, { force: true });
      else if (Date.now() > deadline) throw new Error('Outro processo do Bridge está usando a credencial. Tente de novo.');
      else await sleep(100);
    }
  }
  try { return await work(); } finally { await rm(lockPath, { force: true }); }
}

// Troca o arquivo inteiro de uma vez (temporário, fsync, rename). Uma queda deixa o conteúdo antigo ou o novo, nunca metade.
async function replaceRecord(record) {
  const payload = JSON.stringify(record);
  const serialized = windows ? JSON.stringify({ dpapi: dpapi('protect', payload) }) : payload;
  for (const name of await readdir(bridgeDirectory)) {
    // Sobras de uma queda anterior (contêm a credencial). Quem grava segura a trava, então nenhuma está em uso.
    if (/^device\.[\da-f]{12}\.tmp$/.test(name)) await rm(join(bridgeDirectory, name), { force: true });
  }
  const temporary = join(bridgeDirectory, `device.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const file = await open(temporary, 'wx', 0o600);
    try { await file.writeFile(serialized, 'utf8'); await file.sync(); } finally { await file.close(); }
    for (let attempt = 1; ; attempt++) {
      try { await rename(temporary, config); break; }
      catch (error) {
        // Windows: leitor ou antivírus com o arquivo aberto recusa a substituição por um instante.
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 20) throw error;
        await sleep(25 * attempt);
      }
    }
  } finally { await rm(temporary, { force: true }); }
  if (!windows) {
    const directory = await open(bridgeDirectory, 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  }
}

export async function writeDevice(origin, token) {
  await setupDeviceDirectory();
  await locked(async () => {
    const existing = await lstat(config).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (existing) throw Object.assign(new Error('Já existe um pareamento local.'), { code: 'EEXIST' });
    await replaceRecord({ origin: trustedOrigin(origin), token });
  });
}

const validToken = value => typeof value === 'string' && /^[\w-]{43}$/.test(value);

export async function readDevice() {
  await privateDirectory(false);
  const flags = constants.O_RDONLY | (windows ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let buffer;
  let bytes;
  for (let attempt = 1; ; attempt++) {
    assertPrivate(await lstat(config), false);
    const file = await open(config, flags);
    buffer = Buffer.alloc(8193);
    bytes = 0;
    try {
      const metadata = await file.stat();
      // Zero links: outro processo substituiu o arquivo entre a abertura e a conferência. Lê o novo.
      if (metadata.nlink === 0 && attempt < 10) continue;
      assertPrivate(metadata, false);
      if (metadata.size > 8192) throw new Error('Credencial do Bridge inválida.');
      while (bytes < buffer.length) {
        const result = await file.read(buffer, bytes, buffer.length - bytes, bytes);
        if (!result.bytesRead) break;
        bytes += result.bytesRead;
      }
    } finally { await file.close(); }
    break;
  }
  if (bytes > 8192) throw new Error('Credencial do Bridge inválida.');
  const serialized = buffer.subarray(0, bytes).toString('utf8');
  let record;
  try { record = JSON.parse(serialized); } catch { throw new Error('Credencial do Bridge inválida.'); }
  if (windows) {
    if (typeof record?.dpapi !== 'string') {
      throw new Error('Credencial legada sem DPAPI. Revogue o dispositivo e faça um novo pareamento.');
    }
    const opened = dpapi('unprotect', record.dpapi);
    try { record = JSON.parse(opened); }
    catch { throw new Error('A credencial DPAPI não pôde ser aberta por esta conta.'); }
  }
  if (!validToken(record?.token) || (record.next !== undefined && !validToken(record.next))) {
    throw new Error('Credencial do Bridge inválida.');
  }
  return { origin: trustedOrigin(record.origin), token: record.token, ...(record.next ? { next: record.next } : {}) };
}

// Rotação da credencial pela conexão de saída. O token novo é gravado (`next`) ANTES de ir ao servidor: depois de uma queda em qualquer
// ponto, o próximo uso descobre qual dos dois vale. `send(origin, token, fields)` chama POST /api/bridge/v1/rotate.
export function openCredential(send, { checkEveryMs = 60 * 60_000 } = {}) {
  let cached;
  let stamp;
  let checked = -Infinity;

  // Relê só quando o arquivo muda (no Windows cada leitura passa pelo DPAPI).
  async function load() {
    const { ino, mtimeMs, size } = await lstat(config);
    const seen = `${ino}:${mtimeMs}:${size}`;
    if (seen !== stamp) { cached = await readDevice(); stamp = seen; }
    return cached;
  }

  async function commit(origin, token) {
    await replaceRecord({ origin, token });
    stamp = undefined;
    return load();
  }

  // Resolve uma troca pendente (deste processo, de outro ou de antes de uma queda). Sempre com a trava.
  async function settle() {
    const record = await load();
    if (!record.next) return record;
    const { origin, token, next } = record;
    const probe = await send(origin, next, {});
    if (probe.status === 200) return commit(origin, next);
    if (probe.status !== 401) throw new Error(`Troca de credencial não confirmada (${probe.status}).`);
    const applied = await send(origin, token, { next });
    if (applied.status === 200) return commit(origin, (await applied.json()).applied ? next : token);
    // Os dois recusados: revogado ou expirado. Quem chamou recebe o 401 e avisa.
    if (applied.status === 401) return { origin, token };
    throw new Error(`Troca de credencial não confirmada (${applied.status}).`);
  }

  async function current() {
    const record = await load();
    return record.next ? locked(settle) : record;
  }

  // Pergunta ao servidor, no máximo uma vez por intervalo, se já é hora de trocar. Falha não interrompe o Bridge.
  async function rotate() {
    if (Date.now() - checked < checkEveryMs) return;
    checked = Date.now();
    try {
      const { origin, token } = await current();
      const answer = await send(origin, token, {});
      // Servidor antigo, sem rotação, ou credencial recusada (o pedido seguinte informa).
      if (answer.status !== 200 || !(await answer.json()).due) return;
      await locked(async () => {
        const record = await load();
        if (record.token === token && !record.next) {
          await replaceRecord({ origin, token, next: randomBytes(32).toString('base64url') });
          stamp = undefined;
        }
        await settle();
      });
    } catch {
      checked = Date.now() - checkEveryMs + Math.min(checkEveryMs, 60_000);
    }
  }

  return { current, rotate };
}

export async function pairingStatus() {
  try { await readDevice(); return 'configured'; }
  catch (error) { return error.code === 'ENOENT' ? 'missing' : 'invalid'; }
}
