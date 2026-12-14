const timeline = document.querySelector('[data-remote-events]');
const connection = document.querySelector('#remote-connection');
const state = document.querySelector('#remote-state');
const stream = new EventSource(timeline.dataset.remoteEvents);
const labels = new Map([
  ['pending', 'Aguardando aprovação'], ['running', 'Em andamento'],
  ['completed', 'Diagnóstico concluído'], ['denied', 'Recusado'],
  ['cancelled', 'Cancelado'], ['expired', 'Expirado'], ['revoked', 'Dispositivo revogado']
]);
let sequence = 0;

stream.addEventListener('open', () => { connection.textContent = 'Conectado'; });
stream.addEventListener('error', () => { connection.textContent = 'Conexão interrompida'; });
stream.addEventListener('closed', () => {
  stream.close();
  connection.textContent = '';
  state.closest('li')?.querySelector('form')?.remove();
});
stream.addEventListener('stage', event => {
  const current = Number(event.lastEventId);
  if (current <= sequence) return;
  const label = labels.get(JSON.parse(event.data).state);
  if (!label) return;
  const entry = document.createElement('li');
  entry.textContent = label;
  timeline.querySelector('ol').append(entry);
  state.textContent = label;
  sequence = current;
});

stream.addEventListener('revoked', () => {
  stream.close();
  document.querySelector('main')?.replaceChildren();
  location.replace('/workspaces');
});
