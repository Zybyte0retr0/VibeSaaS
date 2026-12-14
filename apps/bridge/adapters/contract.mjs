// V3 describes a single verified model on one local instance. Never load modules from the wire.
const methods = new Map([
  ['detect', 'detect'], ['models.list', 'models'], ['auth.status', 'authStatus'],
  ['chat.text', 'start'], ['cancel', 'cancel'], ['limit.read', 'readLimit'], ['approval.relay', 'start'],
  ['session.resume', 'start'], ['cancel.confirm', 'stop']
]);

export function ollamaGateway(adapter) {
  return {
    id: 'ollama', kind: 'local-http', contractVersion: 3,
    detect: adapter.detect, models: adapter.models,
    capabilities: () => ['detect', 'models.list', 'chat.text', 'cancel'],
    cancel(controller) { controller.abort(); return 'requested'; },
    async *start(request) {
      for await (const event of adapter.streamText(request)) {
        if (event.type === 'text') yield event.text;
      }
    }
  };
}

export async function describe(adapter, id, model) {
  if (adapter.id !== id || adapter.contractVersion !== 3 ||
      !['cli', 'sdk', 'local-http', 'cloud-api'].includes(adapter.kind) ||
      typeof model !== 'string' || !/^[\w][\w./:-]{0,99}$/.test(model)) throw new Error('Contrato incompatível.');
  const detection = await adapter.detect();
  if (!detection.available || !/^[\w.+-]{1,40}$/.test(detection.version ?? '')) throw new Error('Versão indisponível.');
  const capabilities = [...new Set(await adapter.capabilities())];
  if (!capabilities.includes('detect') || capabilities.some(key =>
    !methods.has(key) || typeof adapter[methods.get(key)] !== 'function')) throw new Error('Capacidade inválida.');
  const auth = capabilities.includes('auth.status') ? await adapter.authStatus() : 'unknown';
  if (!['ok', 'missing', 'unknown'].includes(auth)) throw new Error('Estado inválido.');
  if (capabilities.includes('models.list') && !(await adapter.models()).includes(model)) throw new Error('Modelo indisponível.');
  if (id !== 'ollama' && auth !== 'ok') capabilities.splice(0, capabilities.length, 'detect', ...capabilities.filter(c => c === 'auth.status'));
  return { adapter: id, model, version: detection.version, contractVersion: 3, auth, capabilities };
}

// A1 accepts text only. Tool requests fail closed, errors never carry provider details.
export async function* textEvents(adapter, request) {
  let bytes = 0;
  let seq = 0;
  for await (const part of adapter.start(request)) {
    request.signal.throwIfAborted();
    if (typeof part !== 'string' || !part || (bytes += Buffer.byteLength(part)) > 65536) throw new Error('Saída inválida.');
    for (const delta of part.match(/[\s\S]{1,1024}/gu)) {
      if (++seq >= 512) throw new Error('Limite de eventos.');
      yield { type: 'text', seq, delta };
    }
  }
  if (!seq) throw new Error('Resposta vazia.');
  yield { type: 'status', seq: ++seq, state: 'done' };
}
