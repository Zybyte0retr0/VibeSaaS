import { cp, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { prunePglite } from './prune.mjs';

// Fontes do servidor local compartilhadas pelas versões Electron e Tauri. Uma só lista, uma só poda.
export const runtimeSources = ['dist/apps/web/src', 'apps/web/public', 'node_modules/@electric-sql/pglite',
  'node_modules/saxes', 'node_modules/xmlchars'];

// Copia o servidor para `app` (relativo a `base`) e poda o PGlite. Não escreve main.mjs nem package.json.
export async function stageRuntime(app, base = '.') {
  await mkdir(app, { recursive: true });
  for (const source of runtimeSources) await cp(resolve(base, source), join(app, source), { recursive: true });
  await prunePglite(join(app, 'node_modules/@electric-sql/pglite'));
}
