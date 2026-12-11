import { freemem } from 'node:os';
import { createLocalAgentSession } from './local-session.mjs';
import { createOllamaAdapter } from './ollama.mjs';

const maxTokens = 64;
const timeoutMs = 30_000;
const diagnosticPrompt = 'Escreva uma lista numerada de dez exemplos fictícios de animais. Use uma palavra por exemplo.';

export async function ollamaInventory(adapter = createOllamaAdapter()) {
  const memoryMiB = Math.floor(Math.min(freemem(), process.availableMemory()) / (1024 * 1024));
  const detection = await adapter.detect();
  if (!detection.available) return { availability: 'unavailable', version: null, memoryMiB, models: [] };
  try {
    return { availability: 'detected', version: detection.version, memoryMiB, models: await adapter.models() };
  } catch {
    return { availability: 'model-list-unavailable', version: detection.version, memoryMiB, models: [] };
  }
}

export async function validateOllama({
  model, mode = 'complete', approve, transport = fetch
}) {
  if (!['complete', 'cancel', 'revoke'].includes(mode)) throw new Error('Teste inválido.');
  let requestSignal;
  const adapter = createOllamaAdapter({ transport: async (url, options) => {
    if (url.pathname === '/api/chat') requestSignal = options.signal;
    return transport(url, options);
  } });
  const { availability, version, memoryMiB, models } = await ollamaInventory(adapter);
  const report = {
    provider: 'ollama', model, mode, version, memoryMiB, maxTokens, timeoutMs,
    status: 'unavailable', chunks: 0, outputBytes: 0, firstTextMs: null, elapsedMs: null,
    localStopMs: null, transportAbortSignal: false, providerCompletion: 'unknown', outputTokens: null
  };
  if (availability !== 'detected') return report;
  if (!models.includes(model)) return { ...report, status: 'model-not-installed' };
  if (!await approve({ model, mode, version, memoryMiB, maxTokens, timeoutMs })) {
    return { ...report, status: 'not-authorized' };
  }
  if (!(await ollamaInventory(adapter)).models.includes(model)) {
    return { ...report, status: 'model-unavailable-after-approval' };
  }

  const localAdapter = { streamText: request => adapter.streamText({ ...request, maxTokens }) };
  const session = createLocalAgentSession(localAdapter, {
    model, prompt: diagnosticPrompt, approved: true, expiresAt: Date.now() + timeoutMs
  });
  const started = performance.now();
  let stopRequested = null;
  try {
    for await (const event of session.run()) {
      if (event.type === 'text') {
        report.chunks++;
        report.outputBytes += Buffer.byteLength(event.text);
        report.firstTextMs ??= Math.round(performance.now() - started);
        if (mode !== 'complete' && stopRequested === null) {
          stopRequested = performance.now();
          if (mode === 'cancel') session.cancel();
          else session.revoke();
        }
      } else if (event.type === 'completed') {
        report.providerCompletion = 'completed';
        report.outputTokens = event.tokenCount;
      }
    }
    report.status = mode === 'complete' && report.firstTextMs !== null ? 'completed' :
      mode === 'complete' ? 'no-text' : 'completed-before-stop';
  } catch {
    if (stopRequested !== null && requestSignal?.aborted) {
      report.status = mode === 'cancel' ? 'local-cancelled' : 'local-revoked';
      report.localStopMs = Math.round(performance.now() - stopRequested);
      report.transportAbortSignal = true;
    } else {
      report.status = 'stream-incomplete';
    }
  }
  report.elapsedMs = Math.round(performance.now() - started);
  return report;
}
