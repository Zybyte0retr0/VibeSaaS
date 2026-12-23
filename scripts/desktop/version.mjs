// Fonte única da versão da prévia: release.json. Pacotes, instaladores e rascunho leem daqui.
// Uso: node scripts/desktop/version.mjs [campo]   (sem campo: JSON com todos)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function releaseInfo(version) {
  const found = /^(\d+\.\d+\.\d+)-preview\.([1-9]\d*)$/.exec(version);
  if (!found) throw new Error('Versão inválida em scripts/desktop/release.json (esperado X.Y.Z-preview.N).');
  const [, base, preview] = found;
  return {
    version, base, preview,
    tag: 'v' + version,
    debVersion: `${base}~preview.${preview}`,
    title: `TalkByte ${base} Preview ${preview}`
  };
}

export const release = releaseInfo(JSON.parse(readFileSync(new URL('release.json', import.meta.url), 'utf8')).version);

// Definições para o windows.nsi (gravadas por uninstall-list.mjs, que roda antes do makensis).
export const nsisDefines = info => [
  `!define Version "${info.version}"`, `!define BaseVersion "${info.base}"`, `!define Preview "${info.preview}"`
].join('\r\n') + '\r\n';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const field = process.argv[2];
  if (field && !Object.hasOwn(release, field)) throw new Error('Campo desconhecido.');
  console.log(field ? release[field] : JSON.stringify(release));
}
