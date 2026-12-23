#!/usr/bin/env node
// Binário `claude` SIMULADO (fixture sintética). Não é a CLI real, não fala com rede nem com conta alguma.
// O comportamento vem do início do prompt lido da entrada padrão, pois o Bridge limpa o ambiente (MODE:xxx).
import { spawn } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('2.1.0 (Claude Code)');
  process.exit(0);
}
let prompt = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) prompt += chunk;
const [, mode = 'ok', extra = ''] = /^MODE:([\w-]+)(?::(\S+))?/.exec(prompt) ?? [];
let counter = 0;
const emit = (frame, id = 'sess-1') => process.stdout.write(JSON.stringify({ session_id: id, uuid: `u-${++counter}`, ...frame }) + '\n');
const init = (tools = []) => emit({ type: 'system', subtype: 'init', tools, mcp_servers: [], model: 'simulado' });
const delta = text => emit({ type: 'stream_event', parent_tool_use_id: null,
  event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
const result = (extraFields = {}) => emit({ type: 'result', subtype: 'success', is_error: false, result: 'fim', ...extraFields });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

if (mode === 'ok') {
  init(); delta('Olá, '); delta('mundo'); delta('!'); emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'Olá, mundo!' }] } }); result();
} else if (mode === 'fallback') {
  init(); result({ result: 'Resposta sem deltas' });
} else if (mode === 'inspect') {
  init();
  delta(JSON.stringify({ args, cwd: process.cwd(), entries: readdirSync(process.cwd()), env: Object.keys(process.env).sort() }));
  result();
} else if (mode === 'auth') {
  init(); emit({ type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Invalid API key' }] } });
  emit({ type: 'result', subtype: 'success', is_error: true, result: 'segredo-do-provedor' });
} else if (mode === 'error') {
  init(); emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'segredo-do-provedor' });
} else if (mode === 'tools') {
  init(['Bash']); delta('não deveria sair'); result();
} else if (mode === 'tooluse') {
  init(); emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'id' } }] } }); result();
} else if (mode === 'otherid') {
  init(); emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } } }, 'sess-2'); result();
} else if (mode === 'badjson') {
  process.stdout.write('isto não é json\n');
} else if (mode === 'silent') {
  init(); delta('parcial'); process.exit(1);
} else if (mode === 'huge') {
  init(); const block = 'a'.repeat(4000); for (let i = 0; i < 40; i++) delta(block); result();
} else if (mode === 'hugeline') {
  process.stdout.write('{"x":"' + 'b'.repeat(300_000) + '"}\n');
  await pause(30_000);
} else if (mode === 'flood') {
  init(); for (let i = 0; i < 3000; i++) delta('.'); result();
} else if (mode === 'hang' || mode === 'slow') {
  // extra = arquivo que recebe o pid do processo e o do neto (que deve morrer junto).
  const grandchild = spawn('sleep', ['600'], { stdio: 'ignore' });
  if (extra) writeFileSync(extra, `${process.pid} ${grandchild.pid}`);
  init(); if (mode === 'slow') delta('começo');
  setInterval(() => {}, 1000);
  await pause(600_000);
} else {
  result();
}
