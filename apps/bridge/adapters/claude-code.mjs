import { cliIdentity, exchange } from './cli.mjs';
import { createClaudeOutputContract } from './claude-contract.mjs';
import { approvalTool, folderTools, mapTool, prepareApproval } from './claude-folder.mjs';

const allowedInit = new Set([...folderTools, approvalTool]);

// folders: enables the authorized-folder mode. Without a job folder the text-only mode is unchanged.
export function createClaudeAdapter(transport = exchange, { folders = false } = {}) {
  return {
    ...cliIdentity('claude-code', { folders }),
    async *start({ model, prompt, signal, beforeSend, workspace, requestApproval }) {
      const folder = workspace !== undefined;
      if (folder && (!folders || typeof workspace.root !== 'string' || typeof requestApproval !== 'function')) {
        throw new Error('Pasta não autorizada neste adaptador.');
      }
      let approval;
      try {
        if (folder) {
          const root = workspace.root;
          approval = await prepareApproval(async ({ name, input, ref }) => {
            const mapped = mapTool(name, input, root);
            return mapped ? requestApproval({ ref, ...mapped }) : false;
          });
        }
        const args = folder ? ['-p','--verbose','--output-format','stream-json','--include-partial-messages',
          '--model',model,'--tools',folderTools.join(','),'--permission-mode','default','--disable-slash-commands',
          '--strict-mcp-config','--mcp-config',approval.file,'--permission-prompt-tool',approvalTool,'--no-session-persistence'] :
          ['-p','--verbose','--output-format','stream-json','--include-partial-messages',
          '--model',model,'--tools','','--permission-mode','dontAsk','--disable-slash-commands',
          '--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--no-session-persistence'];
        yield* transport('claude-code', args, signal, async function* (send, frames) {
          await beforeSend();
          send(prompt);
          let decoder;
          for await (const frame of frames) {
            if (!decoder) {
              const tools = frame.tools;
              const initialized = frame.type === 'system' && frame.subtype === 'init' && Array.isArray(tools) &&
                (folder ? tools.every(name => allowedInit.has(name)) : tools.length === 0);
              if (!initialized) break;
              decoder = createClaudeOutputContract(frame.session_id, folder ? 4096 : undefined);
              continue;
            }
            const block = frame.event?.content_block;
            // Tool content is never text output. Only the fixed folder tools may appear, and only in folder mode.
            if (block?.type === 'tool_use' && !(folder && allowedInit.has(block.name))) break;
            if (frame.parent_tool_use_id) break;
            const event = decoder.accept(frame);
            if (event.status === 'completed') return;
            if (event.status === 'text') yield event.text;
            else if (event.status !== 'ignored') break;
          }
          throw new Error('Resposta Claude incompatível.');
        }, folder ? { cwd: workspace.root, maxFrames: 4096 } : undefined);
      } finally {
        await approval?.close();
      }
    }
  };
}
