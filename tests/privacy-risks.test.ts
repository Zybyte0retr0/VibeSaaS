import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const { renderRisks } = await import(new URL('../scripts/privacy-risks.mjs', import.meta.url).href);
type Feature = { id: string; route: string; source: string; test: string; privacy_by_default: string; risk: string; mitigation: string };
const data = JSON.parse(readFileSync('compliance/lgpd/risks.json', 'utf8')) as { features: Feature[] };

test('matriz de riscos: documento atualizado e referências existentes no código', () => {
  assert.equal(readFileSync('compliance/lgpd/RISCOS.md', 'utf8'), renderRisks(data), 'rode node scripts/privacy-risks.mjs');
  const server = readFileSync('apps/web/src/server.ts', 'utf8') + readFileSync('apps/web/src/static-files.ts', 'utf8');
  assert(data.features.length >= 12);
  assert.equal(new Set(data.features.map(item => item.id)).size, data.features.length);
  for (const item of data.features) {
    assert(existsSync(item.source), item.source);
    assert(existsSync(item.test), item.test);
    assert(new RegExp(`['"\`]${item.route}`).test(server) || existsSync('apps/web/public' + item.route), item.route);
    for (const field of [item.privacy_by_default, item.risk, item.mitigation]) assert(field.length > 20, item.id);
  }
});
