#!/usr/bin/env node
// Binário `codex` SIMULADO (fixture sintética). Não é a CLI real, não fala com rede nem com conta alguma.
// Imita só o necessário do App Server (JSON-RPC por stdio, sem a propriedade jsonrpc). O comportamento vem do início do texto do turno
// (MODE:xxx[:arquivo]), pois o Bridge limpa o ambiente.
import { spawn } from 'node:child_process';
import { appendFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('codex-cli 0.172.0');
  process.exit(0);
}
const write = frame => process.stdout.write(JSON.stringify(frame) + '\n');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const methods = { thread: undefined, turn: undefined };
const decisions = new Map();
let extraFile = '';
const delta = (text, itemId = 'it-1') => write({ method: 'item/agentMessage/delta', params: { threadId: 'th-1', turnId: 'tu-1', itemId, delta: text } });
const done = (turn = { id: 'tu-1', status: 'completed' }) => write({ method: 'turn/completed', params: { threadId: 'th-1', turn } });

async function behave(mode, extra) {
  extraFile = extra;
  if (mode === 'ok') {
    write({ method: 'turn/started', params: { threadId: 'th-1', turn: { id: 'tu-1', status: 'inProgress' } } });
    write({ method: 'item/started', params: { threadId: 'th-1', item: { type: 'agentMessage', id: 'it-1', text: '' } } });
    delta('Olá, '); delta('mundo'); delta('!');
    write({ method: 'item/completed', params: { threadId: 'th-1', item: { type: 'agentMessage', id: 'it-1', text: 'Olá, mundo!' } } });
    done();
  } else if (mode === 'fallback') {
    write({ method: 'item/completed', params: { threadId: 'th-1', item: { type: 'agentMessage', id: 'it-9', text: 'Resposta sem deltas' } } });
    done();
  } else if (mode === 'inspect') {
    delta(JSON.stringify({ args, cwd: process.cwd(), entries: readdirSync(process.cwd()), env: Object.keys(process.env).sort(), thread: methods.thread, turn: methods.turn }));
    done();
  } else if (mode === 'auth') {
    write({ method: 'error', params: { threadId: 'th-1', willRetry: false, error: { message: 'segredo-do-provedor', codexErrorInfo: 'Unauthorized' } } });
    done({ id: 'tu-1', status: 'failed', error: { message: 'segredo-do-provedor', codexErrorInfo: 'Unauthorized' } });
  } else if (mode === 'ratelimit') {
    done({ id: 'tu-1', status: 'failed', error: { message: 'segredo-do-provedor', codexErrorInfo: 'UsageLimitExceeded' } });
  } else if (mode === 'error') {
    done({ id: 'tu-1', status: 'failed', error: { message: 'segredo-do-provedor', codexErrorInfo: 'Other' } });
  } else if (mode === 'retry') {
    write({ method: 'error', params: { threadId: 'th-1', willRetry: true, error: { message: 'reconectando' } } });
    delta('depois da nova tentativa'); done();
  } else if (mode === 'interrupted') {
    done({ id: 'tu-1', status: 'interrupted' });
  } else if (mode === 'approval' || mode === 'patch' || mode === 'userinput') {
    const method = { approval: 'item/commandExecution/requestApproval', patch: 'item/fileChange/requestApproval', userinput: 'item/tool/requestUserInput' }[mode];
    write({ id: 'srv-1', method, params: { threadId: 'th-1', turnId: 'tu-1', itemId: 'cmd-1', command: 'id' } });
    const answer = await new Promise(resolve => decisions.set('srv-1', resolve));
    if (extra) writeFileSync(extra, JSON.stringify(answer));
    // Se o Bridge não falhasse fechado, a sessão seguiria e o texto "vazaria".
    delta('não deveria sair'); done();
  } else if (mode === 'commanditem') {
    write({ method: 'item/started', params: { threadId: 'th-1', item: { type: 'commandExecution', id: 'cmd-1', command: 'id' } } });
    delta('não deveria sair'); done();
  } else if (mode === 'startedkill') {
    // item/started de comando SEM pedido de aprovação; o processo fica vivo (com neto) para provar o kill imediato.
    const grandchild = spawn('sleep', ['600'], { stdio: 'ignore' });
    if (extra) writeFileSync(extra, `${process.pid} ${grandchild.pid}`);
    write({ method: 'item/started', params: { threadId: 'th-1', item: { type: 'commandExecution', id: 'cmd-1', command: 'id' } } });
    setInterval(() => {}, 1000);
    await pause(600_000);
  } else if (mode === 'searchitem') {
    write({ method: 'item/started', params: { threadId: 'th-1', item: { type: 'webSearch', id: 'w-1' } } });
    write({ method: 'item/started', params: { threadId: 'th-1', item: { type: 'fileChange', id: 'f-1' } } });
    delta('não deveria sair'); done();
  } else if (mode === 'mcpitem') {
    write({ method: 'item/started', params: { threadId: 'th-1', item: { type: 'mcpToolCall', id: 'm-1' } } });
    delta('não deveria sair'); done();
  } else if (mode === 'otherthread') {
    write({ method: 'item/agentMessage/delta', params: { threadId: 'th-2', itemId: 'x', delta: 'x' } });
    done();
  } else if (mode === 'badjson') {
    process.stdout.write('isto não é json\n');
  } else if (mode === 'silent') {
    delta('parcial'); process.exit(1);
  } else if (mode === 'huge') {
    const block = 'a'.repeat(4000);
    for (let i = 0; i < 40; i++) delta(block);
    done();
  } else if (mode === 'hugeline') {
    process.stdout.write('{"x":"' + 'b'.repeat(300_000) + '"}\n');
    await pause(30_000);
  } else if (mode === 'flood') {
    for (let i = 0; i < 3000; i++) delta('.');
    done();
  } else if (mode === 'hang' || mode === 'slow') {
    // extra = arquivo que recebe o pid do processo e o do neto (que deve morrer junto).
    const grandchild = spawn('sleep', ['600'], { stdio: 'ignore' });
    if (extra) writeFileSync(extra, `${process.pid} ${grandchild.pid}`);
    if (mode === 'slow') delta('começo');
    setInterval(() => {}, 1000);
    await pause(600_000);
  } else {
    done();
  }
}

const reader = createInterface({ input: process.stdin });
for await (const line of reader) {
  const frame = JSON.parse(line);
  if (frame.method === undefined && frame.id === 'srv-1') { decisions.get('srv-1')?.(frame); continue; }
  if (frame.method === 'initialize') {
    write({ id: frame.id, result: { userAgent: 'codex-sim/0.172.0', codexHome: '/tmp/codex-sim-home', platformFamily: 'unix', platformOs: 'linux' } });
  } else if (frame.method === 'thread/start') {
    methods.thread = frame.params;
    write({ id: frame.id, result: { thread: { id: 'th-1' } } });
  } else if (frame.method === 'turn/start') {
    methods.turn = frame.params;
    const text = frame.params?.input?.[0]?.text ?? '';
    const [, mode = 'ok', extra = ''] = /^MODE:([\w-]+)(?::(\S+))?/.exec(text) ?? [];
    write({ id: frame.id, result: { turn: { id: 'tu-1', status: 'inProgress' } } });
    behave(mode, extra);
  } else if (frame.method === 'turn/interrupt' && extraFile) {
    appendFileSync(extraFile + '.interrupt', 'x');
  }
}
