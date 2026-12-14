// Minimal MCP server over stdio (JSON-RPC 2.0, one message per line) for Claude Code --permission-prompt-tool.
// It holds no policy: it forwards each request to the Bridge's loopback endpoint and fails closed.
import { createInterface } from 'node:readline';

const endpoint = process.env.TALKBYTE_APPROVAL_URL ?? '';
const token = process.env.TALKBYTE_APPROVAL_TOKEN ?? '';
const refusal = { behavior: 'deny', message: 'Recusado pelo TalkByte.' };
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
const fail = (id, code, message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');

async function decide(args) {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/approve' || !/^[\w-]{20,128}$/.test(token)) return refusal;
    if (!args || typeof args.tool_name !== 'string' || !args.input || typeof args.input !== 'object' || Array.isArray(args.input)) return refusal;
    const body = JSON.stringify({ tool_name: args.tool_name, input: args.input,
      ...(typeof args.tool_use_id === 'string' ? { tool_use_id: args.tool_use_id } : {}) });
    if (Buffer.byteLength(body) > 65536) return refusal;
    const response = await fetch(url, { method: 'POST', redirect: 'error', body,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(60_000) });
    if (response.status !== 200) return refusal;
    const text = await response.text();
    if (text.length > 4096) return refusal;
    return JSON.parse(text)?.allow === true ? { behavior: 'allow', updatedInput: args.input } : refusal;
  } catch { return refusal; }
}

const tool = {
  name: 'approve',
  description: 'Pede ao TalkByte a decisão sobre uma permissão de ferramenta.',
  inputSchema: {
    type: 'object',
    properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } },
    required: ['tool_name', 'input']
  }
};

async function handle(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.method !== 'string') return;
  const { id, method, params } = message;
  const wantsReply = id !== undefined && id !== null && (typeof id === 'string' || Number.isSafeInteger(id));
  if (!wantsReply) return;
  if (method === 'initialize') {
    const version = typeof params?.protocolVersion === 'string' && params.protocolVersion.length <= 32 ? params.protocolVersion : '2025-06-18';
    return reply(id, { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'talkbyte-approval', version: '1.0.0' } });
  }
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: [tool] });
  if (method === 'tools/call') {
    if (params?.name !== 'approve') return fail(id, -32602, 'Ferramenta desconhecida.');
    const verdict = await decide(params.arguments);
    return reply(id, { content: [{ type: 'text', text: JSON.stringify(verdict) }] });
  }
  return fail(id, -32601, 'Método não suportado.');
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', line => {
  if (line.length > 1_048_576) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  handle(message).catch(() => {});
});
lines.on('close', () => process.exit(0));
