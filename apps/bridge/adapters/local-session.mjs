import { randomUUID } from 'node:crypto';

// This grant exists only in the operator's process. The web server cannot mint it.
export function createLocalAgentSession(adapter, { model, prompt, approved, expiresAt }) {
  if (approved !== true || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new Error('A operação requer aprovação local válida.');
  }
  const id = randomUUID();
  const controller = new AbortController();
  let consumed = false;
  const cancel = () => controller.abort();
  return {
    id,
    operation: 'agent.text.generate',
    cancel,
    revoke: cancel,
    async *run({ beforeSend } = {}) {
      if (consumed || expiresAt <= Date.now() || controller.signal.aborted) {
        throw new Error('A autorização venceu, foi revogada ou já foi usada.');
      }
      consumed = true;
      const timer = setTimeout(cancel, Math.min(expiresAt - Date.now(), 60_000));
      try {
        for await (const event of adapter.streamText({ model, prompt, signal: controller.signal, beforeSend })) {
          controller.signal.throwIfAborted();
          yield { ...event, sessionId: id };
        }
      } finally {
        clearTimeout(timer);
        cancel();
      }
    }
  };
}
