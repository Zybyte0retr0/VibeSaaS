const loopback = 'http://127.0.0.1:11434';
const maximumBytes = 64 * 1024;

export const ollamaCapabilities = Object.freeze({
  detect: true, textStreaming: true, cancelTransport: true,
  tools: false, projectAccess: false, remoteProjects: false
});

async function* readLines(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) throw new Error('Resposta excedeu o limite.');
      pending += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, newline).trim();
        pending = pending.slice(newline + 1);
        if (line) yield line;
      }
    }
    pending += decoder.decode();
    if (pending.trim()) yield pending.trim();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createOllamaAdapter({ transport = fetch } = {}) {
  async function call(path, options) {
    const response = await transport(new URL(path, loopback), {
      ...options, redirect: 'error'
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error('Ollama local indisponível.');
    }
    return response.body;
  }

  return {
    id: 'ollama',
    capabilities: ollamaCapabilities,
    async detect() {
      try {
        const response = await call('/api/version', { signal: AbortSignal.timeout(2000) });
        let json = '';
        for await (const line of readLines(response)) json += line;
        const { version } = JSON.parse(json);
        if (typeof version !== 'string' || !/^[\w.+-]{1,40}$/.test(version)) throw new Error('Versão inválida.');
        return { available: true, version, capabilities: ollamaCapabilities };
      } catch {
        return { available: false, capabilities: ollamaCapabilities };
      }
    },

    async models() {
      const response = await call('/api/tags', { signal: AbortSignal.timeout(2000) });
      let json = '';
      for await (const line of readLines(response)) json += line;
      const { models } = JSON.parse(json);
      if (!Array.isArray(models)) return [];
      return models.filter(item => typeof item?.name === 'string' && !item.remote_model && !item.remote_host &&
        /^[\w./:-]{1,100}$/.test(item.name) && !item.name.toLowerCase().endsWith('-cloud')).map(item => item.name);
    },

    async *streamText({ model, prompt, signal, maxTokens = 256 }) {
      if (!/^[\w./:-]{1,100}$/.test(model) || model.toLowerCase().endsWith('-cloud') ||
          !prompt.trim() || Buffer.byteLength(prompt) > 4096 ||
          !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 256) {
        throw new Error('Modelo, solicitação ou limite inválido.');
      }
      const lifetime = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
      const body = await call('/api/chat', {
        method: 'POST',
        signal: lifetime,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model, messages: [{ role: 'user', content: prompt }], stream: true,
          options: { num_predict: maxTokens, num_ctx: 2048 }, keep_alive: 0
        })
      });
      let sequence = 0;
      for await (const line of readLines(body)) {
        lifetime.throwIfAborted();
        const event = JSON.parse(line);
        if (event.error || event.message?.tool_calls?.length) throw new Error('Resposta não suportada.');
        if (typeof event.message?.content === 'string' && event.message.content) {
          yield { sequence: ++sequence, type: 'text', text: event.message.content };
        }
        if (event.done === true) {
          const tokenCount = Number.isSafeInteger(event.eval_count) && event.eval_count >= 0 ? event.eval_count : null;
          yield { sequence: ++sequence, type: 'completed', tokenCount };
          return;
        }
      }
      throw new Error('O stream terminou sem confirmação.');
    }
  };
}
