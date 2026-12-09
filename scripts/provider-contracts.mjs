import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const codexCapabilities = {
  ClientRequest: ['initialize', 'thread/start', 'thread/resume', 'turn/start', 'turn/interrupt'],
  ServerNotification: ['item/agentMessage/delta', 'turn/completed'],
  ServerRequest: ['item/commandExecution/requestApproval']
};

export function inspectCodex(schemas) {
  const missing = [];
  for (const [category, expected] of Object.entries(codexCapabilities)) {
    const alternatives = schemas[category]?.oneOf;
    const methods = Array.isArray(alternatives) ? alternatives.flatMap(item => {
      const method = item?.properties?.method;
      if (typeof method?.const === 'string') return [method.const];
      return Array.isArray(method?.enum) ? method.enum.filter(value => typeof value === 'string') : [];
    }) : [];
    for (const name of expected) if (!methods.includes(name)) missing.push(`${category}:${name}`);
  }
  return { provider: 'codex-app-server', status: missing.length ? 'incomplete' : 'contract-only', missing };
}

function inspectMembers(declaration) {
  const members = declaration && (ts.isInterfaceDeclaration(declaration) ? declaration.members :
    ts.isTypeAliasDeclaration(declaration) && ts.isTypeLiteralNode(declaration.type) ? declaration.type.members : []);
  return new Set((members ?? []).map(member => member.name?.text));
}

export function inspectClaude(declarations) {
  const ast = ts.createSourceFile('sdk.d.ts', declarations, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const exports = new Map(ast.statements.filter(node =>
    node.name && ts.isIdentifier(node.name) && node.modifiers?.some(token => token.kind === ts.SyntaxKind.ExportKeyword)
  ).map(node => [node.name.text, node]));
  const missing = [];
  if (!exports.has('query') || !ts.isFunctionDeclaration(exports.get('query'))) missing.push('query');
  if (!exports.has('SDKPartialAssistantMessage') || !ts.isTypeAliasDeclaration(exports.get('SDKPartialAssistantMessage'))) {
    missing.push('SDKPartialAssistantMessage');
  }
  for (const [name, expected] of Object.entries({
    Query: ['interrupt', 'supportedModels'],
    Options: ['abortController', 'canUseTool', 'includePartialMessages', 'resume']
  })) {
    const members = inspectMembers(exports.get(name));
    for (const member of expected) if (!members.has(member)) missing.push(`${name}.${member}`);
  }
  if (ast.parseDiagnostics.length) missing.push('valid TypeScript declarations');
  return { provider: 'claude-agent-sdk', status: missing.length ? 'incomplete' : 'contract-only', missing };
}

async function readArtifact(path) {
  const metadata = await stat(path);
  if (!metadata.isFile() || metadata.size > 8 * 1024 * 1024) throw new Error('Artefato ausente ou acima do limite.');
  return readFile(path, 'utf8');
}

async function main([provider, artifact]) {
  if (!artifact || !['codex', 'claude'].includes(provider)) {
    throw new Error('Uso: node scripts/provider-contracts.mjs codex DIRETÓRIO ou claude SDK.D.TS');
  }
  const result = provider === 'codex' ? inspectCodex(Object.fromEntries(
    await Promise.all(Object.keys(codexCapabilities).map(async category => [
      category, JSON.parse(await readArtifact(join(artifact, category + '.json')))
    ]))
  )) : inspectClaude(await readArtifact(artifact));
  console.log(JSON.stringify(result));
  if (result.missing.length) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main(process.argv.slice(2)).catch(() => {
    console.error('Falha de validação do artefato. Informe um arquivo ou diretório local válido.');
    process.exitCode = 1;
  });
}
