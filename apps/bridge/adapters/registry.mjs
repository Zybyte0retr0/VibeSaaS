import { createClaudeAdapter } from './claude-code.mjs';
import { createCodexAdapter } from './codex.mjs';
import { describe, ollamaGateway } from './contract.mjs';
import { createOllamaAdapter } from './ollama.mjs';

// Only factories explicitly installed by trusted Bridge code can be selected.
// A discovery or quota adapter never receives an execution grant.
export function createRegistry(entries = [{ id: 'ollama', create: createOllamaAdapter },
  { id: 'codex', create: createCodexAdapter }, { id: 'claude-code', create: createClaudeAdapter }]) {
  const providers = new Map();
  for (const { id, create } of entries) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(id) || providers.has(id) || typeof create !== 'function') {
      throw new Error('Provedor inválido ou duplicado.');
    }
    providers.set(id, create);
  }
  return {
    async gateway(id, model, options = {}) {
      const factory = providers.get(id);
      if (!factory) throw new Error("Provedor não registrado.");
      const adapter = id === "ollama" ? ollamaGateway(factory()) : factory(undefined, { folders: options.folders === true, native: options.native === true });
      const announcement = await describe(adapter, id, model);
      return { announcement, execution: announcement.capabilities.includes("chat.text") ? adapter : undefined,
        async reportLimit(request, connection) {
          if (!connection || !announcement.capabilities.includes('limit.read')) return false;
          const sample = await adapter.readLimit(model);
          if (!sample || !['limited','available'].includes(sample.state) ||
              ![sample.cycle,sample.observedAt,sample.sequence].every(Number.isSafeInteger)) return false;
          const {state,cycle,observedAt,sequence,resetAt} = sample;
          return (await request('limit',{connection,state,cycle,observedAt,sequence,
            ...(Number.isSafeInteger(resetAt) ? {resetAt} : {})})).status === 204;
        }
      };
    },
    async connect(id, model) {
      const factory = providers.get(id);
      if (!factory) throw new Error('Provedor não registrado.');
      const adapter = factory();
      if (!adapter.models || !(await adapter.models()).includes(model)) throw new Error('Modelo indisponível.');
      return {
        provider: id, model,
        // Protocol v2 only authorizes Ollama. Never route another tool as Ollama.
        execution: id === 'ollama' && typeof adapter.streamText === 'function' ? adapter : undefined,
        async reportLimit(request) {
          if (typeof adapter.readLimit !== 'function') return false;
          const sample = await adapter.readLimit(model);
          if (!sample || !['limited', 'available'].includes(sample.state) ||
              !Number.isSafeInteger(sample.observedAt) || !Number.isSafeInteger(sample.cycle)) return false;
          const { state, observedAt, cycle } = sample;
          const response = await request('limit', { provider: id, model, state, observedAt, cycle });
          return response.status === 204;
        }
      };
    }
  };
}
