import { setTimeout as wait } from 'node:timers/promises';
import { cliIdentity, exchange } from './cli.mjs';
import { createClaudeOutputContract } from './claude-contract.mjs';
import { approvalTool, folderTools, mapTool, prepareApproval } from './claude-folder.mjs';

const allowedInit = new Set([...folderTools, approvalTool]);
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

// folders: enables the authorized-folder mode. Without a job folder the text-only mode is unchanged.
// native: announces session.resume and cancel.confirm. The session is kept and resumed only when the request
// carries `native` ({ resume?, save, forget }); otherwise the arguments are exactly the ephemeral ones.
export function createClaudeAdapter(transport = exchange, { folders = false, native = false, stopTimeout = 5000 } = {}) {
  let running;
  return {
    ...cliIdentity('claude-code', { folders, native }),
    // SIGINT to the tool (and its process group when the platform allows), then wait for the process to end.
    // Exit of the tool's own process is the confirmation. Anything else is SIGKILL and 'unknown'.
    async stop() {
      const handle = running;
      if (!handle?.alive()) return 'unknown';
      handle.signal('SIGINT');
      const result = await Promise.race([handle.exited.then(() => 'confirmed'),
        wait(stopTimeout).then(() => 'unknown')]);
      if (result !== 'confirmed') handle.signal('SIGKILL');
      return result;
    },
    async *start({ model, prompt, signal, beforeSend, workspace, requestApproval, native: session }) {
      const resume = session?.resume;
      if (session && (typeof session.save !== 'function' || typeof session.forget !== 'function' ||
          (resume !== undefined && !uuid.test(resume)))) throw new Error('Sessão nativa inválida.');
      if (session && !native) throw new Error('Sessão nativa não habilitada.');
      const folder = workspace !== undefined;
      if (folder && (!folders || typeof workspace.root !== 'string' || typeof requestApproval !== 'function')) {
        throw new Error('Pasta não autorizada neste adaptador.');
      }
      let approval;
      let initialized = false;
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
          '--strict-mcp-config','--mcp-config',approval.file,'--permission-prompt-tool',approvalTool,...(session ? [] : ['--no-session-persistence'])] :
          ['-p','--verbose','--output-format','stream-json','--include-partial-messages',
          '--model',model,'--tools','','--permission-mode','dontAsk','--disable-slash-commands',
          '--strict-mcp-config','--mcp-config','{"mcpServers":{}}',...(session ? [] : ['--no-session-persistence'])];
        if (resume) args.push('--resume', resume);
        yield* transport('claude-code', args, signal, async function* (send, frames) {
          await beforeSend();
          send(prompt);
          let decoder;
          for await (const frame of frames) {
            if (!decoder) {
              const tools = frame.tools;
              const valid = frame.type === 'system' && frame.subtype === 'init' && Array.isArray(tools) &&
                (folder ? tools.every(name => allowedInit.has(name)) : tools.length === 0);
              if (!valid) break;
              if (session) {
                // A resumed session must keep its id. A new one must be a uuid to be stored.
                if (typeof frame.session_id !== 'string' || !uuid.test(frame.session_id) ||
                    (resume && frame.session_id.toLowerCase() !== resume.toLowerCase())) break;
                await session.save(frame.session_id);
              }
              initialized = true;
              decoder = createClaudeOutputContract(frame.session_id, folder ? 4096 : undefined);
              continue;
            }
            // A second init is never part of one answer.
            if (frame.type === 'system' && frame.subtype === 'init') break;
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
        }, native ? { ...(folder ? { cwd: workspace.root, maxFrames: 4096 } : {}), group: true,
          register: handle => { running = handle; } } : folder ? { cwd: workspace.root, maxFrames: 4096 } : undefined);
      } catch (error) {
        // A failed resume leaves nothing usable behind. The next attempt starts clean, never silently in this turn.
        if (resume && !initialized) await session.forget().catch(() => {});
        throw error;
      } finally {
        running = undefined;
        await approval?.close();
      }
    }
  };
}
