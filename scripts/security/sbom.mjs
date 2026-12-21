import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// LGPD-148: SBOM CycloneDX gerado do package-lock.json com o npm que já vem com o Node (npm sbom, npm 10.4 ou mais novo). Nada é instalado.
// Uso: node scripts/security/sbom.mjs [arquivo]. O arquivo gerado NÃO é versionado (dist/ e artefatos do CI). Sem rede.
export function buildSbom(root = process.cwd()) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const run = spawnSync(npm, ['sbom', '--package-lock-only', '--sbom-format', 'cyclonedx', '--omit', 'dev'], {
    cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, shell: process.platform === 'win32'
  });
  if (run.status !== 0) throw new Error('npm sbom falhou. Use Node 24 com npm 11 e rode npm ci --ignore-scripts antes.');
  const bom = JSON.parse(run.stdout);
  // Nome estável do componente raiz (a pasta do clone pode ter qualquer nome) e nenhum caminho local no arquivo.
  const meta = bom.metadata;
  if (meta.component) meta.component.name = 'talkbyte';
  return bom;
}

if (import.meta.main) {
  const target = resolve(process.argv[2] ?? 'dist/sbom.cdx.json');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, JSON.stringify(buildSbom(), null, 2) + '\n');
  console.log(`SBOM CycloneDX gravado em ${target}`);
}
