// App Server uses JSON-RPC-style messages over newline-delimited stdio without a jsonrpc property.
const version = /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/;
const platform = /^[a-z][a-z0-9_-]{0,19}$/;

export function createCodexHandshake({ id, clientVersion }) {
  if (!Number.isSafeInteger(id) || id < 1 || typeof clientVersion !== 'string' ||
      clientVersion.length > 50 || !version.test(clientVersion)) {
    throw new Error('Identidade da negociação inválida.');
  }

  let done = false;
  return {
    request: {
      id, method: 'initialize',
      params: {
        clientInfo: { name: 'talkbyte', title: 'TalkByte', version: clientVersion },
        capabilities: { experimentalApi: false }
      }
    },
    receive(line) {
      if (done) return { status: 'closed' };
      if (typeof line !== 'string' || Buffer.byteLength(line) > 16_384) {
        done = true;
        return { status: 'invalid-response' };
      }
      let frame;
      try { frame = JSON.parse(line); } catch {
        done = true;
        return { status: 'invalid-response' };
      }
      if (!frame || frame.id !== id || 'method' in frame) {
        done = true;
        return { status: 'unexpected-response' };
      }
      done = true;
      if ('error' in frame && !('result' in frame) && Number.isSafeInteger(frame.error?.code)) {
        return { status: 'provider-refused', code: frame.error.code };
      }
      const result = frame.result;
      if ('error' in frame || !result || typeof result.userAgent !== 'string' ||
          !result.userAgent || typeof result.codexHome !== 'string' || !result.codexHome ||
          typeof result.platformFamily !== 'string' || typeof result.platformOs !== 'string' ||
          !platform.test(result.platformFamily) || !platform.test(result.platformOs)) {
        return { status: 'incompatible-response' };
      }
      return {
        status: 'contract-only',
        platformFamily: result.platformFamily,
        platformOs: result.platformOs,
        notification: { method: 'initialized' }
      };
    }
  };
}
