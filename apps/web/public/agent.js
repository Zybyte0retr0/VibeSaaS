const panel = document.querySelector('[data-agent-events]');
const stream = new EventSource(panel.dataset.agentEvents);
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
  ['transport_abort_unconfirmed', 'Sessão cancelada. Interrupção do transporte sem confirmação']
]);
let cursor = 0;
stream.addEventListener('output', event => {
  const next = Number(event.lastEventId);
  if (next <= cursor) return;
  cursor = next;
  const { state, text, reason } = JSON.parse(event.data);
  if (text) result.append(document.createTextNode(text));
  status.textContent = state === 'expired' && reason === 'transport_abort_unconfirmed'
    ? 'Sessão expirada. Interrupção do transporte sem confirmação'
    : cancellationLabels.get(reason) ?? labels.get(state) ?? '';
  if (state === 'revoked' || state === 'interrupted') result.replaceChildren();
});
stream.addEventListener('error', () => { status.textContent = 'Reconectando'; });
stream.addEventListener('closed', () => {
  stream.close();
  panel.querySelector('form')?.remove();
});
stream.addEventListener('revoked', () => {
  stream.close();
  result.replaceChildren();
  panel.querySelector('form')?.remove();
  status.textContent = 'Acesso revogado.';
});
