import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { stackTables } from '../apps/web/src/stack-tables.ts';

test('tabelas empilháveis ganham rótulo por célula e papéis ARIA, sem tocar outras tabelas', () => {
  const html = `<table class="privacy-table powers-table"><caption>c</caption><thead><tr><th scope="col">Papel</th><th scope="col">Pode &amp; deve</th></tr></thead>
    <tbody><tr><th scope="row">Dono</th><td>tudo</td></tr><tr><td colspan="2">Nenhum evento.</td></tr></tbody></table><table class="outra"><tr><td>x</td></tr></table>`;
  const out = stackTables(html);
  assert.match(out, /<table class="privacy-table powers-table" role="table" data-stack>/);
  assert.match(out, /<th scope="col" role="columnheader">Papel<\/th>/);
  assert.match(out, /<th scope="row" role="rowheader">Dono<\/th><td role="cell" data-label="Pode &amp;amp; deve">tudo<\/td>/);
  assert.match(out, /<td colspan="2" role="cell">Nenhum evento\.<\/td>/);
  assert.match(out, /<tr role="row">/);
  assert.match(out, /<table class="outra"><tr><td>x<\/td><\/tr><\/table>/);
  assert.equal(stackTables('<p>sem tabela</p>'), '<p>sem tabela</p>');
});

test('CSS: título do canal tem prioridade sobre os atalhos e tabelas empilham em tela estreita', async () => {
  const css = await readFile('apps/web/public/style.css', 'utf8');
  assert.match(css, /\.top-nav \{ gap: 0; flex: 0 1000 auto; min-width: 0; \}/);
  assert.match(css, /\.conversation h1 \{ flex: 0 1 auto; min-width: 0;/);
  assert.match(css, /\.privacy-table\[data-stack\] td\[data-label\]::before/);
});
