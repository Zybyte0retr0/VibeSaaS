// Run after npm run build. Only a new private temporary database is opened.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { openDatabase } from '../dist/apps/web/src/database.js';
import { createTalkByteServer } from '../dist/apps/web/src/server.js';

const directory = await mkdtemp(join(tmpdir(), 'talkbyte-benchmark-'));
try {
  for (const run of ['new-database', 'reopened-database']) {
    const started = performance.now();
    const db = await openDatabase(join(directory, 'postgres'));
    const server = createTalkByteServer(db);
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const origin = 'http://127.0.0.1:' + server.address().port;
      async function health() {
        const response = await fetch(origin + '/health', { signal: AbortSignal.timeout(5000) });
        if (!response.ok || (await response.json()).status !== 'ok') throw new Error('Falha em /health.');
      }
      await health();
      const startupMs = Math.round(performance.now() - started);
      const times = [];
      for (let sample = 0; sample < 30; sample++) {
        const before = performance.now();
        await health();
        times.push(performance.now() - before);
      }
      times.sort((a, b) => a - b);
      const idle = performance.now();
      const before = process.cpuUsage();
      await delay(2000);
      const cpu = process.cpuUsage(before);
      console.log(JSON.stringify({
        run, platform: process.platform, arch: process.arch, node: process.version, startupMs,
        healthSamples: times.length, healthP95Ms: Number(times[Math.ceil(times.length * 0.95) - 1].toFixed(2)),
        idleSampleMs: Math.round(performance.now() - idle), idleCpuMs: Math.round((cpu.user + cpu.system) / 1000),
        rssMiB: Math.round(process.memoryUsage().rss / 1048576)
      }));
    } finally {
      if (server.listening) await new Promise(resolve => server.close(resolve));
      await db.close();
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
