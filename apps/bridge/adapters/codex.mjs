import { cliIdentity, exchange } from './cli.mjs';
import { createHash } from 'node:crypto';
import { createCodexHandshake } from './codex-contract.mjs';

// Folder mode only. Method names come from codex-rs/app-server-protocol (common.rs). The exact decision
// values ('accept' | 'decline') and the fileChange item shape need confirmation in a real Codex test.
const reference = id => 'x-' + createHash('sha256').update(id).digest('hex').slice(0, 24);

export function createCodexAdapter(transport = exchange, { folders = false } = {}) {
  return {
    ...cliIdentity('codex', { folders }),
    async *start({ model, prompt, signal, beforeSend, workspace, requestApproval }) {
      const folder = workspace !== undefined;
      if (folder && (!folders || typeof workspace.root !== 'string' || typeof requestApproval !== 'function')) {
        throw new Error('Pasta não autorizada neste adaptador.');
      }
      const changes = new Map();
      const args = ['app-server','--listen','stdio://','-c','features.shell_tool=false',
        '-c','web_search="disabled"','-c','mcp_servers={}'];
      yield* transport('codex', args, signal, async function* (send, frames) {
        const handshake = createCodexHandshake({ id:1, clientVersion:'0.1.0' });
        send(handshake.request);
        let initialized = false;
        let threadId, turnId, toolsChecked = false;
        for await (const frame of frames) {
          if (!initialized) {
            const response = handshake.receive(JSON.stringify(frame));
            if (response.status !== 'contract-only') break;
            initialized = true;
            send(response.notification);
            send({ id:4, method:'mcpServerStatus/list', params:{} });
            continue;
          }
          // An inbound request (including any tool approval) ends the process without granting it.
          if (frame.error) break;
          if ('id' in frame && frame.method) {
            if (!folder) break;
            const q = frame.params;
            if (frame.method === 'item/commandExecution/requestApproval') {
              send({ id:frame.id, result:{ decision:'decline' } });
              continue;
            }
            if (frame.method === 'item/fileChange/requestApproval' && threadId && q?.threadId === threadId &&
                typeof q.itemId === 'string') {
              const paths = changes.get(q.itemId);
              const allowed = paths?.length ? await requestApproval({ ref:reference(q.itemId), kind:'write',
                tool:'Alteração de arquivo', paths }) === true : false;
              send({ id:frame.id, result:{ decision: allowed ? 'accept' : 'decline' } });
              continue;
            }
            send({ id:frame.id, error:{ code:-32601, message:'Recusado pelo TalkByte.' } });
            break;
          }
          if ('id' in frame) {
            if (frame.id === 4 && !toolsChecked) {
              if (!Array.isArray(frame.result?.data) || frame.result.data.length || frame.result.nextCursor) break;
              toolsChecked = true;
              send({ id:2, method:'thread/start', params: folder ?
                { model, ephemeral:true, cwd:workspace.root, sandbox:'workspace-write', approvalPolicy:'untrusted' } :
                { model, ephemeral:true, sandbox:'read-only', approvalPolicy:'untrusted' } });
            } else if (toolsChecked && frame.id === 2 && !threadId) {
              const result = frame.result;
              threadId = result?.thread?.id;
              if (typeof threadId !== 'string' || !threadId || result.model !== model ||
                  result.sandbox?.type !== (folder ? 'workspaceWrite' : 'readOnly') || result.approvalPolicy !== 'untrusted') break;
              await beforeSend();
              send({ id:3, method:'turn/start', params:{ threadId, input:[{ type:'text', text:prompt }] } });
            } else if (frame.id === 3 && threadId && !turnId) {
              turnId = frame.result?.turn?.id;
              if (typeof turnId !== 'string' || !turnId) break;
            } else break;
            continue;
          }
          const p = frame.params;
          if (frame.method === 'item/started') {
            const item = p?.item;
            if (folder && item?.type === 'fileChange') {
              const paths = Array.isArray(item.changes) ? item.changes.map(change => change?.path) : [];
              if (typeof item.id !== 'string' || !paths.length || paths.length > 64 || paths.some(path => typeof path !== 'string') ||
                  (!changes.has(item.id) && changes.size >= 256)) break;
              changes.set(item.id, paths);
            } else if (!['userMessage','agentMessage','reasoning'].includes(item?.type)) break;
          }
          if (frame.method !== 'item/agentMessage/delta' && frame.method !== 'turn/completed') continue;
          if (!turnId || p.threadId !== threadId) break;
          if (frame.method === 'turn/completed') {
            if (p.turn?.id === turnId && p.turn.status === 'completed') return;
            break;
          }
          if (p.turnId !== turnId || typeof p.delta !== 'string') break;
          yield p.delta;
        }
        throw new Error('Resposta Codex incompatível.');
      }, folder ? { cwd: workspace.root, maxFrames: 4096 } : undefined);
    }
  };
}
