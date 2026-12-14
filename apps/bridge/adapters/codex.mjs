import { cliIdentity, exchange } from './cli.mjs';
import { createHash } from 'node:crypto';
import { createCodexHandshake } from './codex-contract.mjs';

// Folder mode only. Method names come from codex-rs/app-server-protocol (common.rs). The exact decision
// values ('accept' | 'decline') and the fileChange item shape need confirmation in a real Codex test.
const reference = id => 'x-' + createHash('sha256').update(id).digest('hex').slice(0, 24);

const threadPattern = /^[\w-]{1,128}$/;

// native: announces session.resume and cancel.confirm. A thread is kept (ephemeral:false) and resumed only when the
// request carries `native` ({ resume?, save, forget }). Method names (thread/resume, turn/interrupt) come from
// codex-rs/app-server-protocol and still need confirmation in a real Codex test.
export function createCodexAdapter(transport = exchange, { folders = false, native = false, stopTimeout = 5000 } = {}) {
  let current;
  return {
    ...cliIdentity('codex', { folders, native }),
    // turn/interrupt, then wait for turn/completed of the same turn with status "interrupted".
    stop: () => current?.stop() ?? Promise.resolve('unknown'),
    async *start({ model, prompt, signal, beforeSend, workspace, requestApproval, native: session }) {
      const resume = session?.resume;
      if (session && (!native || typeof session.save !== 'function' || typeof session.forget !== 'function' ||
          (resume !== undefined && !threadPattern.test(resume)))) throw new Error('Sessão nativa inválida.');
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
        let resumeSent = false, threadConfirmed = false, interruptSent = false, interrupted = false, settle, timer;
        const finish = result => { clearTimeout(timer); const done = settle; settle = undefined; done?.(result); };
        current = {
          stop() {
            if (interruptSent || !threadId || !turnId || interrupted) return Promise.resolve('unknown');
            interruptSent = true;
            return new Promise(resolve => {
              settle = resolve;
              timer = setTimeout(() => finish('unknown'), stopTimeout);
              try { send({ id:5, method:'turn/interrupt', params:{ threadId, turnId } }); } catch { finish('unknown'); }
            });
          }
        };
        try {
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
              const place = folder ? { cwd:workspace.root, sandbox:'workspace-write' } : { sandbox:'read-only' };
              if (resume) {
                resumeSent = true;
                send({ id:2, method:'thread/resume', params:{ threadId:resume, model, ...place, approvalPolicy:'untrusted' } });
              } else {
                send({ id:2, method:'thread/start', params:{ model, ephemeral: !session, ...place, approvalPolicy:'untrusted' } });
              }
            } else if (toolsChecked && frame.id === 2 && !threadId) {
              const result = frame.result;
              threadId = result?.thread?.id;
              if (typeof threadId !== 'string' || !threadId || result.model !== model ||
                  result.sandbox?.type !== (folder ? 'workspaceWrite' : 'readOnly') || result.approvalPolicy !== 'untrusted') break;
              if (session) {
                // The resumed thread must be the one asked for. A new thread is stored under its own id.
                if (!threadPattern.test(threadId) || (resume && threadId !== resume)) break;
                await session.save(threadId);
              }
              threadConfirmed = true;
              await beforeSend();
              send({ id:3, method:'turn/start', params:{ threadId, input:[{ type:'text', text:prompt }] } });
            } else if (frame.id === 3 && threadId && !turnId) {
              turnId = frame.result?.turn?.id;
              if (typeof turnId !== 'string' || !turnId) break;
            } else if (frame.id === 5 && interruptSent) {
              // The interrupt response carries no proof. Only turn/completed does.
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
            if (p.turn?.id === turnId && p.turn.status === 'interrupted' && interruptSent) {
              interrupted = true;
              finish('confirmed');
            }
            break;
          }
          if (p.turnId !== turnId || typeof p.delta !== 'string') break;
          yield p.delta;
        }
        // A failed resume leaves nothing usable behind. The next attempt starts clean, never silently in this turn.
        if (resumeSent && !threadConfirmed) await session.forget().catch(() => {});
        throw new Error('Resposta Codex incompatível.');
        } finally {
          finish('unknown');
          current = undefined;
        }
      }, folder ? { cwd: workspace.root, maxFrames: 4096 } : undefined);
    }
  };
}
