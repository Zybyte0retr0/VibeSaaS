// Exercise only the official App Server initialization on a new, empty profile.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCodexHandshake } from '../apps/bridge/adapters/codex-contract.mjs';

const profile = await mkdtemp(join(tmpdir(), 'talkbyte-codex-probe-'));
const env = { PATH: process.env.PATH, HOME: profile, USERPROFILE: profile, CODEX_HOME: profile };
if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot;
const child = spawn('codex', ['app-server', '--listen', 'stdio://'], {
  cwd: profile, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true
});
const closed = new Promise(resolve => child.once('close', resolve));
const timeout = setTimeout(() => child.kill('SIGKILL'), 8000);
child.stdin.on('error', () => {}); // The exit and reply below determine probe status.
try {
  await once(child, 'spawn');
  const handshake = createCodexHandshake({ id: 1, clientVersion: '0.1.0' });
  child.stdin.write(JSON.stringify(handshake.request) + '\n');
  let input = Buffer.alloc(0);
  let negotiated = false;
  for await (const chunk of child.stdout) {
    if (negotiated) continue;
    input = Buffer.concat([input, chunk]);
    const end = input.indexOf(10);
    if ((end < 0 ? input.length : end) > 16384) throw new Error();
    if (end < 0) continue;
    const result = handshake.receive(input.toString('utf8', 0, end));
    if (result.status !== 'contract-only') throw new Error();
    child.stdin.end(JSON.stringify(result.notification) + '\n');
    negotiated = true;
  }
  if (await closed !== 0 || !negotiated) throw new Error();
  console.log(JSON.stringify({ provider: 'codex', transport: 'stdio', initialized: true, inference: false }));
} catch {
  console.error('O App Server não concluiu a negociação no perfil temporário.');
  process.exitCode = 1;
} finally {
  child.kill('SIGKILL');
  await closed;
  clearTimeout(timeout);
  await rm(profile, { recursive: true, force: true });
}
