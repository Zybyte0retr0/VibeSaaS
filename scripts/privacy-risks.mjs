import { readFileSync, writeFileSync } from 'node:fs';

// LGPD-179/181: gera compliance/lgpd/RISCOS.md a partir de compliance/lgpd/risks.json. tests/privacy-risks.test.ts confere que cada
// rota existe no servidor, que cada arquivo e teste citado existe e que o documento está atualizado. Uso: node scripts/privacy-risks.mjs
export function renderRisks(data) {
  const cell = text => String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const rows = data.features.map(item => `| ${cell(item.feature)} | \`${cell(item.route)}\` | ${cell(item.privacy_by_default)} | ${cell(item.risk)} | ${cell(item.mitigation)} | \`${cell(item.test)}\` |`);
  return `# Matriz de riscos de privacidade e privacy by design por funcionalidade

Gerado por \`node scripts/privacy-risks.mjs\` a partir de \`compliance/lgpd/risks.json\`. Não edite à mão. Cada rota, arquivo e teste citado é conferido por \`tests/privacy-risks.test.ts\`. Não é parecer jurídico nem avaliação de impacto (RIPD, LGPD-182, pendente de validação jurídica): é o mapa técnico de onde o código aplica privacidade desde a concepção e por padrão.

| Funcionalidade | Rota de referência | Privacidade por padrão | Risco principal | Mitigação no código | Teste |
|---|---|---|---|---|---|
${rows.join('\n')}
`;
}

if (import.meta.main) {
  writeFileSync('compliance/lgpd/RISCOS.md', renderRisks(JSON.parse(readFileSync('compliance/lgpd/risks.json', 'utf8'))));
  console.log('compliance/lgpd/RISCOS.md atualizado.');
}
