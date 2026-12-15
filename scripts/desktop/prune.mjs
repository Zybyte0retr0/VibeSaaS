import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

// Extensões do PGlite que o app carrega (apps/web/src/database.ts: contrib/pg_trgm). As demais
// (*.tar.gz de contrib) nunca são importadas e só pesam no instalador.
export const keepExtensions = new Set(['pg_trgm.tar.gz']);

// Remove de uma cópia do PGlite os mapas de código-fonte e as extensões não carregadas.
// Preserva wasm, data, JS, initdb e tudo o que não for .map ou *.tar.gz. Devolve os caminhos removidos.
export async function prunePglite(root) {
  const removed = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith('.map') || (entry.name.endsWith('.tar.gz') && !keepExtensions.has(entry.name))) {
        await rm(path);
        removed.push(path);
      }
    }
  }
  await walk(root);
  return removed;
}
