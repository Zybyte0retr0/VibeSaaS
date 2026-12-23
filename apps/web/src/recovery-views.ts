import { dateText } from './account-views.ts';
import { keyWaitDays, type RecoveryState, type Shown } from './recovery.ts';
import { brand, page } from './views.ts';

// Telas da recuperação de conta. Todo texto dinâmico passa por escape; funcionam sem JavaScript (copiar é o único extra).
const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value: string) => value.replace(/[&<>"']/g, character => entities[character]);
const time = (date: Date) => `<time datetime="${date.toISOString()}">${esc(dateText(date))}</time>`;

const layout = (title: string, content: string, script = '') => page(title, `<main id="main-content" tabindex="-1" class="auth-layout">
    <section class="intro">
      ${brand}
      <div><h1>Recupere<br><em>sua conta.</em></h1>
      <p>Sem e-mail e sem SMS: quem abre a conta de novo é a sua chave de recuperação.</p></div>
    </section>
    <section class="auth-panel">${content}</section>
  </main>`, script);

export function recoverPage(error = '', identifier = '') {
  return layout('Perdi o acesso', `<form method="post" action="/recover">
        <h2>Perdi o acesso</h2>
        ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
        <p>Ao concluir, a senha é trocada, a verificação em duas etapas e as passkeys são removidas, e todas as sessões, celulares ligados, computadores e pedidos são encerrados.</p>
        <label>E-mail ou nome de usuário<input name="identifier" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="254" value="${esc(identifier)}"></label>
        <label>Chave de recuperação<input name="key" autocomplete="off" autocapitalize="characters" spellcheck="false" required maxlength="64" aria-describedby="key-help"></label>
        <small id="key-help">Os hífens e espaços são opcionais. O código emitido pelo responsável do servidor também vai aqui, depois da espera.</small>
        <label>Nova senha<input name="password" type="password" autocomplete="new-password" required minlength="12" maxlength="128"></label>
        <label>Confirmar a nova senha<input name="confirm" type="password" autocomplete="new-password" required minlength="12" maxlength="128"></label>
        <button>Recuperar a conta</button>
        <p>Sem a chave? Fale com o responsável pelo servidor. Ele confirma quem você é antes de emitir um código, que só vale depois de alguns dias.</p>
        <a href="/login">Voltar para a entrada</a>
      </form>`);
}

/** A chave aparece só nesta resposta. O download reenvia a própria chave ao servidor, que a devolve como arquivo sem guardar. */
export function recoveryKeyPage(shown: Shown, from: 'signup' | 'recovered' | 'settings') {
  const next = from === 'settings' ? 'settings' : 'home';
  const lead = from === 'recovered' ? 'Conta recuperada. A chave que você usou deixou de valer; esta é a nova.'
    : from === 'signup' ? 'Se você esquecer a senha ou perder o segundo fator, é com ela que a conta volta.'
      : shown.ready ? 'Guarde a chave nova. Até lá, a anterior (se houver) continua valendo.' : 'A chave anterior deixou de valer.';
  return layout('Sua chave de recuperação', `<div class="recovery-key-panel">
      <h2>Sua chave de recuperação</h2>
      <p>${lead}</p>
      ${shown.ready ? `<p class="error" role="status">Esta chave só passa a valer em ${time(shown.ready)} (${keyWaitDays} dias). O pedido aparece em todas as sessões e pode ser cancelado.</p>` : ''}
      <p><strong>Esta é a única vez em que ela aparece.</strong> Guarde fora deste computador, em um lugar só seu. Quem tiver a chave e o seu usuário consegue tomar a conta.</p>
      <p><code id="recovery-key" class="totp-key">${esc(shown.key)}</code></p>
      <p><button type="button" class="secondary" data-copy-target="recovery-key">Copiar chave</button></p>
      <form method="post" action="/settings/recovery/download">
        <input type="hidden" name="key" value="${esc(shown.key)}">
        <button class="secondary">Baixar em texto</button>
      </form>
      <form method="post" action="/settings/recovery/confirm">
        <input type="hidden" name="id" value="${esc(shown.id)}"><input type="hidden" name="next" value="${next}">
        <label class="discovery"><input type="checkbox" name="saved" required> Guardei a chave em um lugar seguro</label>
        <button>Continuar</button>
      </form>
      <p><a href="${next === 'home' ? '/' : '/settings#recovery'}">Agora não (gere outra depois em Configurações)</a></p>
    </div>`, '/settings-device.js');
}

export type RecoveryFlash = { error?: string; notice?: string };

export function recoverySection(state: RecoveryState, options: { phone: boolean; twoFactor: boolean }, flash: RecoveryFlash = {}) {
  const usable = state.key?.confirmed;
  const status = usable ? `<p><strong>Chave ativa</strong> desde ${time(state.key!.created)}.</p>`
    : state.key ? `<p class="error"><strong>Chave não confirmada.</strong> Ela foi gerada em ${time(state.key.created)}, mas você não marcou que a guardou. Se não a tem, gere outra.</p>`
      : '<p class="error"><strong>Você ainda não tem chave de recuperação.</strong> Sem ela, senha esquecida só se resolve com o responsável pelo servidor.</p>';
  const immediate = state.key && !usable && state.key.own;
  const pending = state.pendingKey ? `<p role="status">Há um pedido de nova chave que passa a valer em ${time(state.pendingKey)}.</p>` : '';
  const operator = state.operator ? `<p role="status">O responsável do servidor emitiu um código de recuperação. Ele vale de ${time(state.operator.ready)} a ${time(state.operator.expires)}.</p>` : '';
  const cancel = state.pendingKey || state.operator ? `<form method="post" action="/settings/recovery/cancel"><button class="secondary">Cancelar o pedido em espera</button></form>` : '';
  const form = options.phone ? '<p class="hint">Este aparelho está ligado como celular. Faça isso no computador.</p>' : `<form method="post" action="/settings/recovery">
        <label>Senha atual<input type="password" name="password" autocomplete="current-password" required maxlength="128"></label>
        ${options.twoFactor ? '<label>Código do aplicativo ou de recuperação<input name="code" autocomplete="one-time-code" required maxlength="24" spellcheck="false"></label>' : ''}
        ${state.key ? '<label>Chave atual (opcional)<input name="old" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="64"></label>' : ''}
        <button class="secondary">${state.key ? 'Trocar a chave' : 'Gerar chave de recuperação'}</button>
      </form>`;
  const rule = immediate ? 'Como esta é a sessão que gerou a chave ainda não confirmada, a nova vale na hora.'
    : state.key ? `Com a chave atual, a troca vale na hora. Sem ela, só depois de ${keyWaitDays} dias, com aviso em todas as sessões.`
      : `A chave nova passa a valer depois de ${keyWaitDays} dias, com aviso em todas as sessões: assim, quem só souber sua senha não cria uma chave sem você ver.`;
  return `<section class="security-zone" id="recovery" aria-labelledby="recovery-title">
      <h2 id="recovery-title">Chave de recuperação</h2>
      ${flash.notice ? `<p role="status" class="notice">${esc(flash.notice)}</p>` : ''}
      ${flash.error ? `<p class="error" role="alert">${esc(flash.error)}</p>` : ''}
      ${status}${pending}${operator}${cancel}
      <p>Ela recupera a conta em "Perdi o acesso", na tela de entrada. ${rule}</p>
      ${form}
    </section>`;
}
