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

// Reject caller-supplied source overrides, including legacy Ollama cloud tags.
function selectable(name) {
  return typeof name === 'string' && name.length <= 100 &&
    /^(?:[\w-][\w.-]*\/){0,2}[\w-][\w.-]*(?::[\w-][\w.-]*)?$/.test(name) &&
    !/(?:-cloud(?=:|$)|:(?:cloud|local)$)/i.test(name);
}

// Count aliases before filtering. A remote or malformed row must not be hidden
// by a second, apparently local row for the same Ollama reference.
function identity(name) {
  const key = name.trim().toLowerCase().replace(/^registry\.ollama\.ai\//, '').replace(/^library\//, '');
  return key.includes(':') ? key : key + ':latest';
}

function hasRemoteMarker(record) {
  return Object.keys(record).some(key => /^(?:remote|cloud|source$|host$)/i.test(key));
}

// JSON.parse silently keeps the last occurrence of a repeated key. In valid
// JSON each colon outside a string corresponds to one object member.
function parseInventory(json) {
  const inventory = JSON.parse(json);
  const fields = value => value.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1;
  if (!Array.isArray(inventory?.models) || Object.hasOwn(inventory, 'error') ||
      hasRemoteMarker(inventory) || fields(json) !== fields(JSON.stringify(inventory))) {
    throw new Error('Catálogo inválido.');
  }
  return inventory.models;
}

function localNames(rows) {
  const counts = new Map();
  for (const row of rows) {
    const names = [row?.name, row?.model].filter(value => typeof value === 'string');
    for (const key of new Set(names.map(identity))) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return rows.filter(row => selectable(row?.name) && row.name === row.model &&
    counts.get(identity(row.name)) === 1 && !hasRemoteMarker(row) &&
    Number.isSafeInteger(row.size) && row.size > 0 &&
    typeof row.digest === 'string' && /^[a-f0-9]{64}$/i.test(row.digest) &&
    ['gguf', 'safetensors'].includes(row.details?.format) && !hasRemoteMarker(row.details)
  ).map(row => row.name);
}

export function createOllamaAdapter({ transport = fetch } = {}) {
  async function call(path, options) {
    const response = await transport(new URL(path, loopback), {
      ...options, redirect: 'error'
    });
    if (response.status !== 200 || response.redirected || !response.body) {
      await response.body?.cancel();
      throw new Error('Ollama local indisponível.');
    }
    return response.body;
  }

  async function models(signal) {
    const timeout = AbortSignal.timeout(2000);
    const lookup = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      lookup.throwIfAborted();
      const response = await call('/api/tags', { signal: lookup, cache: 'no-store' });
      let json = '';
      for await (const line of readLines(response)) json += line + '\n';
      lookup.throwIfAborted();
      return localNames(parseInventory(json));
    } catch {
      signal?.throwIfAborted();
    }
    throw new Error('Não foi possível verificar a origem local do modelo.');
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

    models,

    async *streamText({ model, prompt, signal, maxTokens = 256, beforeSend }) {
      if (!selectable(model) ||
          !prompt.trim() || Buffer.byteLength(prompt) > 4096 ||
          !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 256) {
        throw new Error('Modelo, solicitação ou limite inválido.');
      }
      const lifetime = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
      if (!(await models(lifetime)).includes(model)) {
        throw new Error('A origem local do modelo não foi confirmada.');
      }
      lifetime.throwIfAborted();
      if (beforeSend) await beforeSend();
      lifetime.throwIfAborted();
      // Ollama's explicit source selector also prevents cloud routing if an alias
      // changes between /api/tags and /api/chat. Never retry without it.
      const localRef = model.includes(':') ? model + ':local' : model + ':latest:local';
      const body = await call('/api/chat', {
        method: 'POST',
        signal: lifetime,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: localRef, messages: [{ role: 'user', content: prompt }], stream: true,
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
