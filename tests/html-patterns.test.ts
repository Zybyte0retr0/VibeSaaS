import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// O navegador compila `pattern` com a flag v: hífen solto em classe e outros símbolos sem escape invalidam o campo.
test('todo pattern="..." do código compila com a flag v', () => {
  const dir = new URL('../apps/web/src/', import.meta.url);
  const found: string[] = [];
  for (const file of readdirSync(dir).filter(name => name.endsWith('.ts'))) {
    const source = readFileSync(new URL(file, dir), 'utf8');
    for (const match of source.matchAll(/\bpattern="([^"]*)"/g)) found.push(match[1].replaceAll('\\\\', '\\'));
  }
  assert(found.length > 0, 'nenhum pattern encontrado');
  for (const pattern of found) {
    assert.doesNotThrow(() => new RegExp(`^(?:${pattern})$`, 'v'), `pattern inválido no modo v: ${pattern}`);
  }
  assert(found.includes('[a-z0-9\\-]*'));
});
