import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const folderTools = Object.freeze(['Read','Edit','Write','Glob','Grep']);
export const approvalTool = 'mcp__talkbyte__approve';
const reading = new Set(['Read','Glob','Grep']);
const writing = new Map([['Edit','file_path'],['Write','file_path'],['MultiEdit','file_path'],['NotebookEdit','notebook_path']]);
const labels = new Map([['Read','Leitura'],['Glob','Busca de arquivos'],['Grep','Busca em arquivos'],
  ['Edit','Edição'],['Write','Escrita'],['MultiEdit','Edição'],['NotebookEdit','Edição']]);

const escapes = pattern => isAbsolute(pattern) || pattern.startsWith('~') || pattern.includes('\0') ||
  pattern.split(/[\\/]/).includes('..');

// Maps a Claude Code permission request to {kind, tool, paths}. Anything unknown is refused.
export function mapTool(name, input, root) {
  if (typeof name !== 'string' || !input || typeof input !== 'object' || Array.isArray(input)) return;
  const text = value => typeof value === 'string' && value.length > 0 ? value : undefined;
  if (reading.has(name)) {
    if (name === 'Glob' && (typeof input.pattern !== 'string' || escapes(input.pattern))) return;
    if (name === 'Grep' && input.glob !== undefined && (typeof input.glob !== 'string' || escapes(input.glob))) return;
    const path = name === 'Read' ? text(input.file_path) : input.path === undefined ? root : text(input.path);
    return path ? { kind: 'read', tool: labels.get(name), paths: [path] } : undefined;
  }
  const field = writing.get(name);
  const path = field && text(input[field]);
  return path ? { kind: 'write', tool: labels.get(name), paths: [path] } : undefined;
}

const reference = id => 'c-' + createHash('sha256').update(id).digest('hex').slice(0, 24);

// Loopback endpoint used by permission-mcp.mjs. One random token, POST /approve only.
export async function startApprovalServer(decide) {
  const token = randomBytes(32).toString('base64url');
  const expected = createHash('sha256').update('Bearer ' + token).digest();
  let counter = 0;
  const server = createServer((req, res) => {
    const reply = (status, allow = false) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ allow }));
    const given = createHash('sha256').update(String(req.headers.authorization ?? '')).digest();
    if (!timingSafeEqual(given, expected)) return reply(401);
    if (req.method !== 'POST' || req.url !== '/approve') return reply(404);
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      if ((size += chunk.length) > 65536) { reply(413); req.destroy(); } else chunks.push(chunk);
    });
    req.on('end', async () => {
      if (res.headersSent) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (typeof body?.tool_name !== 'string') return reply(400);
        const id = typeof body.tool_use_id === 'string' && body.tool_use_id.length <= 200 ? body.tool_use_id : 'n' + ++counter;
        reply(200, (await decide({ name: body.tool_name, input: body.input, ref: reference(id) })) === true);
      } catch { if (!res.headersSent) reply(400); }
    });
    req.on('error', () => {});
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    token, url: `http://127.0.0.1:${server.address().port}/approve`,
    close: () => new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); })
  };
}

// Per-run private files (directory 0700, mcp.json 0600). Always call close().
export async function prepareApproval(decide) {
  const server = await startApprovalServer(decide);
  let dir;
  try {
    dir = await mkdtemp(join(tmpdir(), 'talkbyte-mcp-'));
    const file = join(dir, 'mcp.json');
    await writeFile(file, JSON.stringify({ mcpServers: { talkbyte: {
      command: process.execPath, args: [fileURLToPath(new URL('./permission-mcp.mjs', import.meta.url))],
      env: { TALKBYTE_APPROVAL_URL: server.url, TALKBYTE_APPROVAL_TOKEN: server.token }
    } } }), { mode: 0o600, flag: 'wx' });
    return { file, async close() { await server.close(); await rm(dir, { recursive: true, force: true }); } };
  } catch (error) {
    await server.close();
    if (dir) await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
