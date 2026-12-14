const panel = document.querySelector('[data-agent-events]');
const endpoint = new URL(panel.dataset.agentEvents, location.href);
const attempt = endpoint.searchParams.get('session');
const result = panel.querySelector('pre');
const status = panel.querySelector('[role="status"]');
const labels = new Map([
  ['pending', 'Aguardando aprovação local'], ['running', 'Execução autorizada'],
  ['cancelling', 'Pedido de parada enviado'], ['completed', 'Concluída'],
  ['cancelled', 'Cancelada no Bridge. Parada no provedor sem confirmação'], ['denied', 'Recusada'], ['failed', 'Falha na geração'],
  ['interrupted', 'Interrompida. Resultado desconhecido'], ['expired', 'Sessão expirada'], ['revoked', 'Dispositivo revogado']
]);
const cancellationLabels = new Map([
  ['cancelled_before_start', 'Cancelada antes da aprovação'],
  ['bridge_reported_not_started', 'Cancelada antes do despacho'],
  ['bridge_stopped_before_provider', 'O Bridge cancelou antes de enviar ao provedor'],
  ['transport_aborted', 'Bridge recebeu o pedido e interrompeu o transporte. Parada do provedor sem confirmação'],
  ['provider_confirmed', 'A ferramenta confirmou que parou.'],
  ['transport_abort_unconfirmed', 'Sessão cancelada. Interrupção do transporte sem confirmação']
]);
let cursor = 0;
let retries = 0;
let stream;
let timer;

function stop(message) {
  clearTimeout(timer);
  stream?.close();
  stream = null;
  panel.querySelector('form')?.remove();
  if (message) {
    document.querySelector("[data-sent]")?.remove();
    result.replaceChildren();
    status.textContent = message;
  }
}

function connect() {
  if (cursor) endpoint.searchParams.set('after', attempt + ':' + cursor);
  const source = new EventSource(endpoint);
  stream = source;
  function retry() {
    if (source !== stream) return;
    source.close();
    stream = null;
    if (++retries > 4) return stop('Não foi possível retomar a resposta.');
    status.textContent = 'Reconectando';
    timer = setTimeout(connect, 300 * retries);
  }
  source.addEventListener('output', event => {
    if (stream !== source) return;
    let data;
    try { data = JSON.parse(event.data); } catch { return retry(); }
    const next = data?.sequence;
    if (!Number.isSafeInteger(next) || event.lastEventId !== attempt + ':' + next) return retry();
    if (next <= cursor) return;
    if (next !== cursor + 1) return retry();
    const { state, text, reason } = data;
    if (text) result.append(document.createTextNode(text));
    status.textContent = state === 'expired' && reason === 'transport_abort_unconfirmed'
      ? 'Sessão expirada. Interrupção do transporte sem confirmação'
      : cancellationLabels.get(reason) ?? labels.get(state) ?? '';
    cursor = next;
    if (!['pending', 'running', 'cancelling'].includes(state)) {
      stop(state === 'revoked' || state === 'interrupted' ? labels.get(state) : '');
    }
  });
  source.addEventListener('error', () => {
    if (source !== stream) return;
    if (source.readyState === EventSource.CLOSED) return stop('Sessão indisponível.');
    retry();
  });
  for (const [type,message] of [['closed',''], ['revoked','Acesso revogado.'],
    ['unavailable','Texto temporário indisponível. A solicitação não foi repetida.']]) {
    source.addEventListener(type, () => { if (source === stream) stop(message); });
  }
}
connect();

let closing = false;
async function leave() {
  stop('Conversa fechada.');
  const chat = endpoint.searchParams.get('chat');
  if (!chat || closing) return;
  closing = true;
  try {
    const response = await fetch('/agent/close?workspace=' + endpoint.searchParams.get('workspace'), {
      method:'POST', body:new URLSearchParams({ id:attempt, chat }), keepalive:true,
      redirect:'error', signal:AbortSignal.timeout(2000)
    });
    closing = response.ok;
  } catch { closing = false; } // The server also bounds the lifetime of volatile text.
}
document.addEventListener('click', async event => {
  const link = event.target.closest('a[href]');
  if (!link || event.defaultPrevented || event.button || event.ctrlKey || event.metaKey ||
      event.shiftKey || event.altKey || link.target || link.origin !== location.origin ||
      link.hash || !link.closest('main')) return;
  event.preventDefault();
  await leave();
  location.assign(link.href);
});
window.addEventListener('pagehide', leave);

stream.addEventListener('revoked', () => {
  stream.close();
  document.querySelector('main')?.replaceChildren();
  location.replace('/workspaces');
});
