import { createClaudeCodeAdapter } from './claude-code.mjs';
import { createCodexAdapter } from './codex.mjs';
import { createOllamaAdapter } from './ollama.mjs';

// Execução de texto do protocolo v2 só para adaptadores revisados e instalados aqui. Nenhum outro id recebe concessão.
const executable = new Set(['ollama', 'claude-code', 'codex']);

// Only factories explicitly installed by trusted Bridge code can be selected.
// A discovery or quota adapter never receives an execution grant.
export function createRegistry(entries = [{ id: 'ollama', create: createOllamaAdapter }, { id: 'claude-code', create: createClaudeCodeAdapter },
  { id: 'codex', create: createCodexAdapter }]) {
  const providers = new Map();
  for (const { id, create } of entries) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(id) || providers.has(id) || typeof create !== 'function') {
      throw new Error('Provedor inválido ou duplicado.');
    }
    providers.set(id, create);
  }
  return {
    async connect(id, model) {
      const factory = providers.get(id);
      if (!factory) throw new Error('Provedor não registrado.');
      const adapter = factory();
      if (!(await adapter.models()).includes(model)) throw new Error('Modelo indisponível.');
      return {
        provider: id, model,
        // O protocolo v2 só autoriza adaptadores revisados (Ollama, Claude Code, Codex). O adaptador deve declarar o próprio id.
        execution: executable.has(id) && adapter.id === id && typeof adapter.streamText === 'function' ? adapter : undefined,
        async reportLimit(request) {
          if (typeof adapter.readLimit !== 'function') return false;
          const sample = await adapter.readLimit(model);
          if (!sample || !['limited', 'available'].includes(sample.state) ||
              !Number.isSafeInteger(sample.observedAt) || !Number.isSafeInteger(sample.cycle)) return false;
          const { state, observedAt, cycle, window, resetAt } = sample;
          // Só metadados previstos pelo servidor; qualquer outro campo do adaptador fica no computador.
          const response = await request('limit', { provider: id, model, state, observedAt, cycle,
            ...(['session', 'daily', 'weekly', 'monthly'].includes(window) ? { window } : {}),
            ...(state === 'limited' && Number.isSafeInteger(resetAt) && resetAt > observedAt ? { resetAt } : {}) });
          return response.status === 204;
        }
      };
    }
  };
}
