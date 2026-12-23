import { cp, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { prunePglite } from './prune.mjs';
import { release } from './version.mjs';

const app = resolve('bundle/resources/app');
await mkdir(app, { recursive: true });
for (const source of ['dist/apps/web/src', 'apps/web/public', 'node_modules/@electric-sql/pglite',
  'node_modules/saxes', 'node_modules/xmlchars']) {
  await cp(source, join(app, source), { recursive: true });
}
await prunePglite(join(app, 'node_modules/@electric-sql/pglite'));
await cp('scripts/desktop/main.mjs', join(app, 'main.mjs'));
await cp('scripts/desktop/preload.cjs', join(app, 'preload.cjs'));
// Bridge do próprio app: só o que ele importa. Roda no Node já embutido no Electron, sem dependência.
for (const file of ['app-agent.mjs', 'private-device.mjs', 'adapters/ollama.mjs', 'adapters/remote-agent.mjs', 'adapters/local-session.mjs']) {
  await cp(join('apps/bridge', file), join(app, 'bridge', file));
}
await writeFile(join(app, 'package.json'), JSON.stringify({
  name: 'talkbyte', productName: 'TalkByte', version: release.version, type: 'module', main: 'main.mjs'
}));
await mkdir('packages', { recursive: true });
