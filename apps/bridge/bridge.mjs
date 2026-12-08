import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { stdin, stderr } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { setTimeout } from 'node:timers/promises';

const directory = process.env.TALKBYTE_BRIDGE_DIR ?? join(homedir(), '.talkbyte-bridge');
const config = join(directory, 'device.json');

function trustedOrigin(value) {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) {
    throw new Error('Use HTTPS ou HTTP no loopback.');
  }
  return url.origin;
}

function request(origin, path, options) {
  return fetch(new URL('/api/bridge/v1/' + path, trustedOrigin(origin)), {
    ...options, redirect: 'error', signal: AbortSignal.timeout(10_000)
  });
}

async function pair(origin, name) {
  origin = trustedOrigin(origin);
  if (!name || name.length > 60) throw new Error('Informe um nome de até 60 caracteres.');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const prompt = createInterface({ input: stdin, output: stderr });
  const code = await prompt.question('Código de pareamento: ').finally(() => prompt.close());
  const response = await request(origin, 'pair', {
    method: 'POST', body: new URLSearchParams({ code: code.trim(), name })
  });
  if (response.status !== 201) throw new Error(`Pareamento recusado (${response.status}).`);
  const { token } = await response.json();
  if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) throw new Error('Credencial inválida.');
  await writeFile(config, JSON.stringify({ origin, token }), { mode: 0o600, flag: 'wx' });
  console.log('Dispositivo pareado.');
}

async function connect(once) {
  const { origin, token } = JSON.parse(await readFile(config, 'utf8'));
  if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) throw new Error('Credencial inválida.');
  do {
    let response;
    try {
      response = await request(origin, 'heartbeat', {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }
      });
    } catch {
      if (once) throw new Error('Não foi possível conectar ao TalkByte.');
    }
    if (response?.status === 401) throw new Error('Dispositivo revogado ou credencial inválida.');
    if (once) {
      if (response?.status !== 204) throw new Error('Heartbeat não confirmado.');
      console.log('Heartbeat confirmado.');
      return;
    }
    await setTimeout(30_000);
  } while (true);
}

try {
  const [, , command, origin, name] = process.argv;
  if (command === 'pair') await pair(origin, name);
  else if (command === 'connect') await connect(origin === '--once');
  else throw new Error('Use pair ORIGEM NOME ou connect [--once].');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
