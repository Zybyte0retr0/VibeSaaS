const panel = document.querySelector('[data-agent-events]');
const stream = new EventSource(panel.dataset.agentEvents);
const result = panel.querySelector('pre');
const status = panel.querySelector('[role="status"]');
const labels = new Map([
  ['pending', 'Aguardando aprovação local'], ['running', 'Gerando resposta'],
  ['cancelling', 'Aguardando confirmação de cancelamento'], ['completed', 'Concluída'],
  ['cancelled', 'Cancelada no Bridge. Parada no provedor sem confirmação'], ['denied', 'Recusada'], ['failed', 'Falha na geração'],
  ['interrupted', 'Interrompida. Resultado desconhecido'], ['expired', 'Sessão expirada'], ['revoked', 'Dispositivo revogado']
]);
let cursor = 0;
stream.addEventListener('output', event => {
  const next = Number(event.lastEventId);
  if (next <= cursor) return;
  cursor = next;
  const { state, text } = JSON.parse(event.data);
  if (text) result.append(document.createTextNode(text));
  status.textContent = labels.get(state) ?? '';
  if (state === 'revoked' || state === 'interrupted') result.replaceChildren();
});
stream.addEventListener('error', () => { status.textContent = 'Reconectando'; });
stream.addEventListener('closed', () => {
  stream.close();
  panel.querySelector('form')?.remove();
});
