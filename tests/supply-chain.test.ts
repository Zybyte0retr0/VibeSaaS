import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// LGPD-148 (SBOM e atualização de dependências) e LGPD-092 (Bridge sem privilégio elevado).
const { buildSbom } = await import(new URL('../scripts/security/sbom.mjs', import.meta.url).href);
const { privilegeState } = await import(new URL('../apps/bridge/privilege.mjs', import.meta.url).href);

test('SBOM CycloneDX sai do package-lock, só com dependências de produção e sem caminho local', () => {
  const bom = buildSbom();
  assert.equal(bom.bomFormat, 'CycloneDX');
  assert.equal(bom.metadata.component.name, 'talkbyte');
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as { packages: Record<string, { dev?: boolean }> };
  const production = new Set(Object.entries(lock.packages).filter(([path, item]) => path && !item.dev).map(([path]) => path.replace(/^.*node_modules\//, '')));
  assert(bom.components.length >= 5 && bom.components.every((item: { name: string }) => production.has(item.name)));
  const names = bom.components.map((item: { name: string }) => item.name);
  for (const name of ['pg', 'saxes', '@electric-sql/pglite']) assert(names.includes(name), name);
  assert(!names.includes('eslint') && !names.includes('typescript'));
  assert.doesNotMatch(JSON.stringify(bom), /\/home\/|C:\\\\|worktree/);
});

test('Dependabot cobre npm e GitHub Actions e o CI gera o SBOM', () => {
  const config = readFileSync('.github/dependabot.yml', 'utf8');
  assert.match(config, /package-ecosystem: npm/);
  assert.match(config, /package-ecosystem: github-actions/);
  assert.match(readFileSync('.github/workflows/quality.yml', 'utf8'), /node scripts\/security\/sbom\.mjs/);
});

test('o Bridge detecta processo elevado no Linux e no Windows sem executar nada no teste', () => {
  assert.equal(privilegeState({ platform: 'linux', uid: 0 }), 'elevated');
  assert.equal(privilegeState({ platform: 'linux', uid: 1000 }), 'normal');
  assert.equal(privilegeState({ platform: 'linux', uid: undefined }), 'unknown');
  assert.equal(privilegeState({ platform: 'win32', probe: () => true }), 'elevated');
  assert.equal(privilegeState({ platform: 'win32', probe: () => false }), 'normal');
  assert.equal(privilegeState({ platform: 'win32', probe: () => undefined }), 'unknown');
});

test('minutas de segurança e Remote Control existem, apontam para arquivos reais e ficam pendentes de validação', () => {
  for (const file of ['compliance/security/POLITICA_SI.md', 'compliance/security/PEDIDOS_JUDICIAIS_ANPD.md', 'compliance/legal/REMOTE_CONTROL_TERMS.md']) {
    const text = readFileSync(file, 'utf8');
    assert.match(text, /PENDENTE_DE_VALIDACAO/, file);
    for (const [, path] of text.matchAll(/`((?:apps|scripts|tests|compliance|docs|\.github)\/[\w./-]+\.\w+)`/g)) assert(existsSync(path), `${file}: ${path}`);
  }
  const policy = readFileSync('compliance/security/POLITICA_SI.md', 'utf8');
  for (const level of ['Crítica', 'Alta', 'Média', 'Baixa']) assert.match(policy, new RegExp(`\\| ${level} \\(`));
  assert.match(readFileSync('SECURITY.md', 'utf8'), /Divulgação responsável e prazos/);
});
