import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { stageRuntime } from './stage-lib.mjs';

// Servidor local da versão Tauri em bundle-tauri/app (o Node e o executável entram depois, em tauri-linux.sh).
const app = resolve('bundle-tauri/app');
await stageRuntime(app);
await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'talkbyte-ultra', version: '0.1.0-preview.7', type: 'module' }));
await mkdir('packages-tauri', { recursive: true });
