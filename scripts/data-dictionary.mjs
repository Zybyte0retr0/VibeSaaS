import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../compliance/lgpd/', import.meta.url);
const { tables, other } = JSON.parse(await readFile(new URL('fields.json', root), 'utf8'));
const output = `# Dicionário de dados do TalkByte

Gerado por \`node scripts/data-dictionary.mjs\` a partir de \`fields.json\`. A classificação conservadora de cada linha vale para todos os campos listados. Os prazos são padrões técnicos configuráveis, sujeitos à validação jurídica. A ausência de prazo confirmado não autoriza descarte.

Origem e destino padrão das tabelas abaixo são os serviços internos do TalkByte e o banco PostgreSQL ou PGlite. Consulte [os fluxos, titulares e destinatários](DATA_INVENTORY.md). Evidências de dependências e exclusão em \`apps/web/src/migration-plan.ts\`, \`retention.ts\` e \`account-data.ts\`.

| Armazenamento | Campos | Categoria | Finalidade | Classificação | Retenção e evento |
|---|---|---|---|---|---|
${[...tables, ...other].map(row => '| ' + row.join(' | ') + ' |').join('\n')}
`;
const target = new URL('FIELDS.md', root);
if (process.argv.includes('--check')) {
  if (await readFile(target, 'utf8') !== output) throw Error('Atualize FIELDS.md com node scripts/data-dictionary.mjs');
} else await writeFile(target, output);
