// Textos iguais aos de scripts/desktop/main.mjs (Electron). O código chega em ?code=; ações são links tb-action:.
const advice = {
  busy: 'Este perfil já está aberto. Feche a outra instância antes de tentar novamente.',
  unavailable: 'Não foi possível abrir o banco local. Confira o espaço livre e as permissões do perfil.',
  startup: 'A abertura do banco e do servidor local passou de 45 segundos.',
  screen: 'A interface não respondeu. Feche o aplicativo e confira a integridade da instalação.',
  lost: 'O servidor local parou. Confira o histórico antes de repetir o último envio.',
  slow: 'O banco ainda está fechando.',
  close: 'Não foi possível confirmar o fechamento do banco. Confira os dados ao reabrir.'
};
const params = new URLSearchParams(location.search);
const code = Object.hasOwn(advice, params.get('code') ?? '') ? params.get('code') : 'screen';
const version = params.get('v') ?? '';
document.getElementById('message').textContent = advice[code];
document.getElementById('detail').textContent = code === 'slow'
  ? 'Encerrar agora pode interromper uma gravação. Prefira aguardar. (TB-WAIT)'
  : 'TalkByte Ultra ' + version + ' · TB-' + code.toUpperCase() + ' · Não apague o perfil. Nenhuma operação será reenviada.';
const buttons = code === 'slow' ? [['Aguardar', 'wait'], ['Encerrar agora', 'kill']]
  : code === 'close' ? [['Fechar', 'close']] : [['Fechar', 'close'], ['Reiniciar aplicativo', 'restart']];
for (const [label, action] of buttons) {
  const link = document.createElement('a');
  link.href = 'tb-action:' + action;
  link.textContent = label;
  document.getElementById('actions').append(link);
}
document.querySelector('.actions a')?.focus();
