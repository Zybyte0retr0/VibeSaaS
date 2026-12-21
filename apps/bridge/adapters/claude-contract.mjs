// Frames from Claude Agent SDK 0.3.337. This decoder does not start the SDK or handle tools.
export function createClaudeOutputContract(sessionId, { maxFrames = 512 } = {}) {
  if (!Number.isSafeInteger(maxFrames) || maxFrames < 1 || maxFrames > 8192) throw new Error('Limite inválido.');
  if (typeof sessionId !== 'string' || !/^[\w-]{1,128}$/.test(sessionId)) throw new Error('Sessão inválida.');
  const seen = new Set();
  let sequence = 0;
  let bytes = 0;
  let closed = false;
  return {
    accept(frame) {
      if (closed) return { status: 'closed' };
      if (!frame || frame.session_id !== sessionId || typeof frame.uuid !== 'string' ||
          !/^[\w-]{1,128}$/.test(frame.uuid)) return { status: 'invalid-frame' };
      if (seen.has(frame.uuid)) return { status: 'duplicate' };
      if (seen.size >= maxFrames) {
        closed = true;
        return { status: 'output-limit' };
      }
      seen.add(frame.uuid);
      if (frame.type === 'result') {
        if (typeof frame.subtype !== 'string' || typeof frame.is_error !== 'boolean') {
          closed = true;
          return { status: 'invalid-frame' };
        }
        closed = true;
        return { status: frame.subtype === 'success' && frame.is_error === false ? 'completed' : 'provider-error',
          sequence: ++sequence };
      }
      if (frame.type !== 'stream_event' || frame.parent_tool_use_id !== null) return { status: 'ignored' };
      const delta = frame.event?.type === 'content_block_delta' && frame.event.delta;
      if (!delta || delta.type !== 'text_delta' || typeof delta.text !== 'string') return { status: 'ignored' };
      bytes += Buffer.byteLength(delta.text);
      if (bytes > 64 * 1024) {
        closed = true;
        return { status: 'output-limit' };
      }
      return { status: 'text', text: delta.text, sequence: ++sequence };
    }
  };
}
