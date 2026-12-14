import { cp, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const app = resolve('bundle/resources/app');
await mkdir(app, { recursive: true });
for (const source of ['dist/apps/web/src', 'apps/web/public', 'node_modules/@electric-sql/pglite',
  'node_modules/saxes', 'node_modules/xmlchars']) {
  await cp(source, join(app, source), { recursive: true });
}
await mkdir(join(app, 'apps/bridge'), { recursive: true });
for (const file of ['folders.mjs', 'music.mjs', 'private-device.mjs']) await cp('apps/bridge/' + file, join(app, 'apps/bridge', file));
await cp('scripts/desktop/main.mjs', join(app, 'main.mjs'));
await cp('scripts/desktop/media-session.ps1', join(app, 'media-session.ps1'));
await cp('scripts/desktop/preload.cjs', join(app, 'preload.cjs'));
await writeFile(join(app, 'package.json'), JSON.stringify({
  name: 'talkbyte', productName: 'TalkByte', version: '0.1.0-preview.7', type: 'module', main: 'main.mjs'
}));
await mkdir('packages', { recursive: true });
