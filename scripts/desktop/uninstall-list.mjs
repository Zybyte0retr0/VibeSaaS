// Generate an explicit removal list from the staged runtime, excluding user files.
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nsisDefines, release } from './version.mjs';

const lines = [];
async function visit(directory) {
  for (const item of await readdir(join('bundle', ...directory), { withFileTypes: true })) {
    if (/[$"\r\n\\]/.test(item.name) || item.isSymbolicLink()) throw new Error('Recurso inválido');
    const parts = [...directory, item.name];
    const target = '"$INSTDIR\\' + parts.join('\\') + '"';
    if (item.isDirectory()) {
      await visit(parts);
      lines.push('RMDir ' + target);
    } else if (directory.length || item.name !== 'TalkByte.exe') {
      lines.push('Delete ' + target);
    }
  }
}
await visit([]);
await writeFile('packages/remove.nsh', lines.join('\r\n') + '\r\n');
await writeFile('packages/version.nsh', nsisDefines(release));
