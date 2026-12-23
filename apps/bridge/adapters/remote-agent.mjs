import { setTimeout as wait } from 'node:timers/promises';
import { createLocalAgentSession } from './local-session.mjs';

const maximumLifetime = 10 * 60_000;

// Texto de terminal seguro: o conteúdo remoto aparece escapado (\uXXXX), nunca interpretado pelo terminal.
// JSON.stringify já escapa C0; aqui entram C1 (CSI 0x9b), bidi, largura zero e separadores Unicode.
export function terminalSafe(value) {
  return JSON.stringify(String(value)).replace(
    /[\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/gu,
    character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0')
  );
}

const ollamaDescription = { label: 'Ollama', limits: 'Até 256 tokens, contexto 2048 e 60 segundos, somente texto.' };

export function describeJob(job, model, { label, limits } = ollamaDescription) {
  return `TalkByte · ${terminalSafe(label).slice(1, -1)} · agent.text.generate · ` +
    terminalSafe({ sessão: job.id, dispositivo: job.device, modelo: model, expira: new Date(job.expiresAt).toISOString() }) +
    `\nTexto enviado ao modelo: ${terminalSafe(job.prompt)}\n` +
    `${limits} Compartilhar resposta com o solicitante? [s/N] `;
}

export async function executeRemoteAgent({ request, adapter, approve, model, signal, report }) {
  // O adaptador entra no fio só quando não é o Ollama: servidor e Bridge antigos continuam compatíveis.
  const provider = adapter.id ?? 'ollama';
  const tag = provider === 'ollama' ? {} : { adapter: provider };
  const next = await request('next', { model, ...tag });
  if (next.status === 204) return 'idle';
  if (next.status !== 200) throw Object.assign(new Error('Consulta ao Bridge recusada.'), { status: next.status });
  const job = await next.json();
  if ((job.adapter ?? 'ollama') !== provider || job.version !== 2 || job.operation !== 'agent.text.generate' || job.model !== model ||
      typeof job.device !== 'string' || !/^[\w-]{1,64}$/.test(job.device) || !/^[\da-f-]{36}$/i.test(job.id) ||
      !Number.isFinite(job.expiresAt) || job.expiresAt - Date.now() > maximumLifetime ||
      typeof job.prompt !== 'string' || !job.prompt.trim() || Buffer.byteLength(job.prompt) > 4096) {
    throw new Error('Operação do Bridge inválida.');
  }
  const event = (action, extra = {}) => request('event', { id: job.id, action, ...extra });
  if ((await approve(job)) !== true) {
    return (await event('deny')).status === 204 ? 'denied' : 'unavailable';
  }
  const local = createLocalAgentSession(adapter, { ...job, approved: true });
  const scope = { id: job.id, operation: job.operation, model, ...tag };
  const issued = await request('grant', scope);
  if (issued.status !== 200) return 'unavailable';
  const grant = await issued.json();
  if (!grant || typeof grant.token !== 'string' || !/^[\w-]{43}$/.test(grant.token) ||
      !Number.isFinite(grant.expiresAt) || grant.expiresAt > job.expiresAt || grant.expiresAt <= Date.now()) {
    return 'unavailable';
  }
  const stop = new AbortController();
  let reason;
  const check = async () => {
    const response = await request('state', { id: job.id });
    if (response.status !== 200) return 'unavailable';
    const { state } = await response.json();
    return state;
  };
  const acknowledgeCancellation = async action => {
    const ack = await event(action).catch(() => undefined);
    return ack?.status === 204 ? 'cancelled' : 'unavailable';
  };
  // Approval and dispatch are separate requests. Check for intervening revocation first.
  const initialState = await check().catch(() => 'unavailable');
  if (initialState !== 'running') {
    local.revoke();
    if (initialState === 'cancelling') return acknowledgeCancellation('cancelled_before_dispatch');
    return ['revoked', 'cancelled', 'expired', 'interrupted'].includes(initialState) ? initialState : 'unavailable';
  }
  const dispatch = await request('dispatch', { ...scope, token: grant.token });
  if (dispatch.status !== 204) {
    if (dispatch.status === 409 && await check().catch(() => 'unavailable') === 'cancelling') {
      return acknowledgeCancellation('cancelled_before_dispatch');
    }
    return 'unavailable';
  }
  // Dispatch consumes the grant. Authorization can change while its response is in transit.
  const finalState = await check().catch(() => 'unavailable');
  if (finalState !== 'running' || Date.now() >= grant.expiresAt) {
    local.revoke();
    if (finalState === 'cancelling') return acknowledgeCancellation('cancelled_before_provider');
    return 'unavailable';
  }
  const monitor = (async () => {
    try {
      while (!stop.signal.aborted) {
        await wait(250, undefined, { signal: stop.signal });
        const state = await check();
        if (state !== 'running') {
          reason = state;
          local.revoke();
          return;
        }
      }
    } catch {
      if (!stop.signal.aborted) {
        reason = 'unavailable';
        local.revoke();
      }
    }
  })();

  // A fresh model lookup may take longer than a monitor interval or outlive the grant.
  let started = false;
  const beforeSend = async () => {
    if (await check() !== 'running' || reason || Date.now() >= grant.expiresAt) {
      throw new Error('Autorização indisponível após verificar o modelo.');
    }
    started = true;
  };
  let sequence = 2;
  // Ctrl+C: encerra o transporte local e registra a tentativa como falha, sem deixar o job pendurado.
  const interrupt = () => local.revoke();
  signal?.addEventListener('abort', interrupt, { once: true });
  if (signal?.aborted) interrupt();
  try {
    for await (const item of local.run({ beforeSend })) {
      started = true;
      if (item.type !== 'text') continue;
      for (const chunk of item.text.match(/[\s\S]{1,900}/gu) ?? []) {
        if (reason || (await event('text', { sequence: String(++sequence), text: chunk })).status !== 204) {
          throw new Error('O servidor recusou o evento.');
        }
      }
    }
    if (!reason && !signal?.aborted && (await event('completed')).status === 204) return 'completed';
    throw new Error('Conclusão recusada.');
  } catch (error) {
    // Só um código fixo do próprio adaptador chega ao terminal local; nunca texto do provedor nem do prompt.
    if (typeof error?.code === 'string' && /^[a-z_]{1,20}$/.test(error.code)) report?.(error.code, error.message);
    const aborted = reason === 'cancelling' && error?.name === 'AbortError';
    const state = await check().catch(() => reason);
    if (state === 'cancelling') {
      if (!started) return acknowledgeCancellation('cancelled_before_provider');
      // A rejected completion or output event alone does not prove a transport abort.
      return acknowledgeCancellation(aborted ? 'cancelled' : 'cancelled_unconfirmed');
    }
    if (state === 'running') await event('failed').catch(() => {});
    return state === 'running' ? 'failed' : (state ?? 'unavailable');
  } finally {
    signal?.removeEventListener('abort', interrupt);
    local.cancel();
    stop.abort();
    await monitor;
  }
}

export const retryDelay = failures => Math.min(30_000, 1000 * 2 ** Math.min(failures - 1, 5));

// Atende um pedido por vez até o sinal de parada. A aprovação é pedida de novo a cada mensagem e a concessão continua de uso único:
// o laço só repete `executeRemoteAgent`, que não guarda estado entre pedidos. Falha de rede ou do servidor espera 1, 2, 4... até 30 s.
export async function serveRemoteAgent({ request, adapter, approve, model, signal, report, reportLimit, log = () => {}, sleep = wait }) {
  let failures = 0;
  while (!signal.aborted) {
    let delay = 500;
    try {
      await reportLimit?.(request);
      const result = await executeRemoteAgent({ request, adapter, approve, model, signal, report });
      if (failures) log('Conexão restabelecida.');
      failures = 0;
      if (result !== 'idle') log(`Sessão encerrada: ${result}. Aguardando o próximo pedido (Ctrl+C para sair).`);
    } catch (error) {
      if (signal.aborted) break;
      // Credencial recusada ou pedido que o servidor nunca vai aceitar: insistir não resolve.
      if (error?.status === 401) throw new Error('Dispositivo revogado ou credencial inválida.');
      if (error?.status === 400) throw error;
      delay = retryDelay(++failures);
      log(`Sem conexão com o TalkByte ou resposta inesperada. Nova tentativa em ${delay / 1000} s.`);
    }
    await sleep(delay, undefined, { signal }).catch(() => {});
  }
}
