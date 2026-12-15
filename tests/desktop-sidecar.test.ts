import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

test('sidecar Tauri: chave vem por stdin, cookie libera o servidor, "close" fecha o banco', { timeout: 60000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'TalkByte sidecar '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = 'cd'.repeat(32);
  const child = spawn(process.execPath, ['--experimental-transform-types', '--no-warnings', 'apps/web/src/desktop-sidecar.ts'], { stdio: ['pipe', 'pipe', 'ignore'], env: {} });
  t.after(() => { child.kill(); });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  child.stdin.write(JSON.stringify({ root, key }) + '\n');
  const ready = JSON.parse((await lines.next()).value as string) as { state: string; origin: string };
  assert.equal(ready.state, 'ready');
  assert.match(ready.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal((await fetch(ready.origin + '/health')).status, 403);
  const entered = await fetch(`${ready.origin}/__desktop/enter?k=${key}`);
  assert.equal(entered.status, 200);
  const cookie = entered.headers.get('set-cookie')!.split(';')[0]!;
  assert.equal((await fetch(ready.origin + '/health', { headers: { Cookie: cookie } })).status, 200);
  child.stdin.write('close\n');
  assert.deepEqual(JSON.parse((await lines.next()).value as string), { state: 'closed' });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
});

test('sidecar Tauri: segundo processo no mesmo perfil responde busy e chave inválida responde unavailable', { timeout: 60000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'TalkByte sidecar '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const start = (key: string) => {
    const child = spawn(process.execPath, ['--experimental-transform-types', '--no-warnings', 'apps/web/src/desktop-sidecar.ts'], { stdio: ['pipe', 'pipe', 'ignore'], env: {} });
    t.after(() => { child.kill(); });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    child.stdin.write(JSON.stringify({ root, key }) + '\n');
    return { child, next: async () => JSON.parse((await lines.next()).value as string) as { state: string } };
  };
  const first = start('ef'.repeat(32));
  assert.equal((await first.next()).state, 'ready');
  const second = start('ab'.repeat(32));
  assert.equal((await second.next()).state, 'busy');
  const bad = start('curta');
  assert.equal((await bad.next()).state, 'unavailable');
  first.child.stdin.end();
  assert.equal((await first.next()).state, 'closed');
});
