import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const launch = (...args: string[]) => exec(process.execPath, ['scripts/release/launch.mjs', ...args]);

test('diagnóstico de prévia informa quando a porta já está ocupada', async () => {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  try {
    const address = listener.address();
    assert(address && typeof address === 'object');
    await assert.rejects(launch('doctor', '--port', String(address.port)), /Porta .* já em uso/);
    await assert.rejects(launch('start', '--port', '65536'), /entre 1 e 65535/);
    assert(listener.listening);
  } finally {
    const closed = once(listener, 'close');
    listener.close();
    await closed;
  }
});
