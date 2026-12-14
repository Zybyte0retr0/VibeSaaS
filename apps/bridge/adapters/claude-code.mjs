import { cliIdentity, exchange } from './cli.mjs';
import { createClaudeOutputContract } from './claude-contract.mjs';

export function createClaudeAdapter(transport = exchange) {
  return {
    ...cliIdentity('claude-code'),
    async *start({ model, prompt, signal, beforeSend }) {
      const args = ['-p','--verbose','--output-format','stream-json','--include-partial-messages',
        '--model',model,'--tools','','--permission-mode','dontAsk','--disable-slash-commands',
        '--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--no-session-persistence'];
      yield* transport('claude-code', args, signal, async function* (send, frames) {
        await beforeSend();
        send(prompt);
        let decoder;
        for await (const frame of frames) {
          if (!decoder) {
            if (frame.type !== 'system' || frame.subtype !== 'init' || frame.tools?.length !== 0) break;
            decoder = createClaudeOutputContract(frame.session_id);
            continue;
          }
          if (frame.event?.content_block?.type === 'tool_use' || frame.parent_tool_use_id) break;
          const event = decoder.accept(frame);
          if (event.status === 'completed') return;
          if (event.status === 'text') yield event.text;
          else if (event.status !== 'ignored') break;
        }
        throw new Error('Resposta Claude incompatível.');
      });
    }
  };
}
