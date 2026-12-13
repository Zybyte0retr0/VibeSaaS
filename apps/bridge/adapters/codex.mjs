import { cliIdentity, exchange } from './cli.mjs';
import { createCodexHandshake } from './codex-contract.mjs';

export function createCodexAdapter(transport = exchange) {
  return {
    ...cliIdentity('codex'),
    async *start({ model, prompt, signal, beforeSend }) {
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
          if (frame.error || ('id' in frame && frame.method)) break;
          if ('id' in frame) {
            if (frame.id === 4 && !toolsChecked) {
              if (!Array.isArray(frame.result?.data) || frame.result.data.length || frame.result.nextCursor) break;
              toolsChecked = true;
              send({ id:2, method:'thread/start', params:{
                model, ephemeral:true, sandbox:'read-only', approvalPolicy:'untrusted'
              } });
            } else if (toolsChecked && frame.id === 2 && !threadId) {
              const result = frame.result;
              threadId = result?.thread?.id;
              if (typeof threadId !== 'string' || !threadId || result.model !== model ||
                  result.sandbox?.type !== 'readOnly' || result.approvalPolicy !== 'untrusted') break;
              await beforeSend();
              send({ id:3, method:'turn/start', params:{ threadId, input:[{ type:'text', text:prompt }] } });
            } else if (frame.id === 3 && threadId && !turnId) {
              turnId = frame.result?.turn?.id;
              if (typeof turnId !== 'string' || !turnId) break;
            } else break;
            continue;
          }
          const p = frame.params;
          if (frame.method === 'item/started' && !['userMessage','agentMessage','reasoning'].includes(p?.item?.type)) break;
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
      });
    }
  };
}
