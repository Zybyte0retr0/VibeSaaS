import { cp, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { stageRuntime } from './stage-lib.mjs';

const app = resolve('bundle/resources/app');
await stageRuntime(app);
await cp('scripts/desktop/main.mjs', join(app, 'main.mjs'));
await writeFile(join(app, 'package.json'), JSON.stringify({
  name: 'talkbyte', productName: 'TalkByte', version: '0.1.0-preview.7', type: 'module', main: 'main.mjs'
}));
await mkdir('packages', { recursive: true });
