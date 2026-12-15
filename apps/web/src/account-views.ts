import type { AccountNotice } from './auth.ts';
import { graceDays, groupSecret, type TwoFactorState } from './two-factor.ts';
import { deletionGraceDays } from './account-data.ts';

// HTML da seção Segurança, da zona de perigo e dos avisos globais da conta. Todo texto dinâmico passa por escape.
const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value: string) => value.replace(/[&<>"']/g, character => entities[character]);

export const dateText = (date: Date) => new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
}).format(date) + ' (horário de Brasília)';
const time = (date: Date) => `<time datetime="${date.toISOString()}">${esc(dateText(date))}</time>`;

export type SecurityView = {
  username: string; twoFactor: TwoFactorState; otherSessions: number;
  deletion?: { requested: Date; due: Date; blockKind?: 'workspace' | 'community'; blockName?: string };
};
export type SecurityFlash = {
  setup?: { secret: string; uri: string }; codes?: string[]; notice?: string;
  error?: { area: 'start' | 'confirm' | 'disable' | 'sessions' | 'request' | 'cancel' | 'password'; message: string };
};

const err = (flash: SecurityFlash, area: NonNullable<SecurityFlash['error']>['area']) =>
  flash.error?.area === area ? `<p id="${area}-error" class="error" role="alert">${esc(flash.error.message)}</p>` : '';
const describe = (flash: SecurityFlash, area: NonNullable<SecurityFlash['error']>['area']) =>
  flash.error?.area === area ? ` aria-describedby="${area}-error"` : '';

// Avisos no topo de TODAS as páginas (inseridos pelo servidor em cada resposta HTML de sessão).
export function accountBanners(notice: AccountNotice | undefined) {
  if (!notice) return '';
  let out = '';
  if (notice.deletionDue) {
    out += `<div class="account-banner account-banner-danger" role="region" aria-label="Exclusão de conta agendada">
      <p><strong>Exclusão agendada para ${time(notice.deletionDue)}.</strong> <a href="/settings#cancel-deletion">Cancelar</a>${notice.blockKind
    ? ` <span>A exclusão não foi executada: você ainda é dono ${notice.blockKind === 'workspace' ? 'do workspace' : 'da comunidade'} <q>${esc(notice.blockName ?? '')}</q> com outras pessoas. Resolva isso ou cancele.</span>` : ''}</p>
    </div>`;
  }
  if (notice.twoFactorSince) {
    out += `<div class="account-banner account-banner-warning" role="region" aria-label="Verificação em duas etapas ativada">
      <p>Verificação em duas etapas ativada em ${time(notice.twoFactorSince)}. Não foi você? <a href="/settings#security">Desative</a> e <a href="/settings#password">troque a senha</a>.</p>
    </div>`;
  }
  return out;
}

export function securitySection(view: SecurityView, flash: SecurityFlash = {}) {
  const { twoFactor } = view;
  let factor: string;
  if (flash.codes) {
    factor = `<div class="recovery" role="status">
      <p><strong>Verificação em duas etapas ativada.</strong> Guarde estes ${flash.codes.length} códigos de recuperação em um lugar seguro. Cada um vale uma vez e <strong>esta é a única vez em que aparecem</strong>.</p>
      <ul class="recovery-codes">${flash.codes.map(code => `<li><code>${esc(code)}</code></li>`).join('')}</ul>
    </div>`;
  } else if (flash.setup) {
    factor = `<div class="totp-setup">
      <p>No aplicativo autenticador (TOTP), adicione uma conta digitando a chave abaixo. Tipo: baseado em tempo, SHA-1, 6 dígitos, 30 segundos.</p>
      <p><span id="totp-key-label">Chave</span>: <code id="totp-key" class="totp-key" aria-labelledby="totp-key-label">${esc(groupSecret(flash.setup.secret))}</code>
        <button type="button" class="secondary" data-copy-target="totp-key">Copiar chave</button></p>
      <p><span id="totp-uri-label">Endereço otpauth</span> (se o aplicativo aceitar colar): <code id="totp-uri" class="totp-uri" aria-labelledby="totp-uri-label">${esc(flash.setup.uri)}</code></p>
      <form method="post" action="/settings/2fa/confirm">
        <label>Código de 6 dígitos do aplicativo<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required maxlength="8"${describe(flash, 'confirm')}></label>
        <button>Confirmar e ativar</button>${err(flash, 'confirm')}
      </form>
    </div>`;
  } else if (twoFactor.status === 'on') {
    const grace = twoFactor.recent;
    factor = `<p><strong>Ativada</strong> em ${time(twoFactor.enabledAt as Date)}. Códigos de recuperação restantes: ${twoFactor.recoveryLeft}.</p>
      <p>Ela protege ações sensíveis: pedir a exclusão da conta e desativar a própria verificação. Ainda não é pedida no login.</p>
      <form method="post" action="/settings/2fa/disable">
        <label>Senha atual<input type="password" name="password" autocomplete="current-password" required maxlength="128"${describe(flash, 'disable')}></label>
        ${grace
    ? `<p class="hint">Nos primeiros ${graceDays} dias só a senha desativa (caso alguém tenha ativado sem você saber). Depois, também será pedido um código.</p>`
    : '<label>Código do aplicativo ou de recuperação<input name="code" autocomplete="one-time-code" required maxlength="16" spellcheck="false"></label>'}
        <button class="secondary">Desativar verificação em duas etapas</button>${err(flash, 'disable')}
      </form>`;
  } else {
    factor = `${twoFactor.status === 'pending' ? `<p>Há uma ativação iniciada (vale por 30 minutos). Digite o código do aplicativo para concluir ou gere uma nova chave abaixo (a anterior deixa de valer).</p>
      <form method="post" action="/settings/2fa/confirm">
        <label>Código de 6 dígitos do aplicativo<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required maxlength="8"${describe(flash, 'confirm')}></label>
        <button>Confirmar e ativar</button>${err(flash, 'confirm')}
      </form>` : ''}
      <p>Opcional, com um aplicativo autenticador (TOTP). Protege ações sensíveis, como pedir a exclusão da conta. Recomendamos ativar.</p>
      <form method="post" action="/settings/2fa/start">
        <label>Senha atual<input type="password" name="password" autocomplete="current-password" required maxlength="128"${describe(flash, 'start')}></label>
        <button>Ativar verificação em duas etapas</button>${err(flash, 'start')}
      </form>`;
  }
  return `<section class="security-zone" id="security" aria-labelledby="security-title">
      <h2 id="security-title">Segurança</h2>
      ${flash.notice ? `<p role="status" class="notice">${esc(flash.notice)}</p>` : ''}
      <h3>Verificação em duas etapas</h3>
      ${factor}
      <h3 id="password">Senha</h3>
      <p>Trocar a senha encerra todas as outras sessões desta conta${twoFactor.status === 'on' && !twoFactor.recent ? ' e exige também um código da verificação em duas etapas' : ''}. Uma exclusão agendada não é cancelada por isso.</p>
      <form method="post" action="/settings/password">
        <label>Senha atual<input type="password" name="current" autocomplete="current-password" required maxlength="128"${describe(flash, 'password')}></label>
        <label>Nova senha (12 a 128 caracteres)<input type="password" name="password" autocomplete="new-password" required minlength="12" maxlength="128"></label>
        <label>Confirmar a nova senha<input type="password" name="confirm" autocomplete="new-password" required minlength="12" maxlength="128"></label>
        ${twoFactor.status === 'on' && !twoFactor.recent ? '<label>Código do aplicativo ou de recuperação<input name="code" autocomplete="one-time-code" required maxlength="16" spellcheck="false"></label>' : ''}
        <button>Trocar senha</button>${err(flash, 'password')}
      </form>
      <h3>Sessões</h3>
      <p>${view.otherSessions === 0 ? 'Não há outras sessões abertas nesta conta.' : view.otherSessions === 1 ? 'Há 1 outra sessão aberta nesta conta.' : `Há ${view.otherSessions} outras sessões abertas nesta conta.`}</p>
      <form method="post" action="/settings/sessions/revoke-others">
        <button class="secondary"${view.otherSessions === 0 ? ' disabled' : ''}>Sair de todas as outras sessões</button>
      </form>
    </section>`;
}

export function dangerSection(view: SecurityView, flash: SecurityFlash = {}) {
  const on = view.twoFactor.status === 'on';
  if (view.deletion) {
    return `<section class="danger-zone" id="delete" aria-labelledby="delete-title">
      <h2 id="delete-title">Zona de perigo: exclusão da conta agendada</h2>
      <p><strong>Sua conta será excluída em ${time(view.deletion.due)}.</strong> Até lá ela funciona normalmente e você pode exportar seus dados. Cancelar exige só a senha.</p>
      ${view.deletion.blockKind ? `<p class="error" role="status">A exclusão não foi executada: você é dono ${view.deletion.blockKind === 'workspace' ? 'do workspace' : 'da comunidade'} <q>${esc(view.deletion.blockName ?? '')}</q>, que ainda tem outras pessoas. Ela segue agendada e será tentada de novo. Remova as pessoas ou cancele.</p>` : ''}
      <form method="post" action="/settings/deletion/cancel" id="cancel-deletion">
        <label>Senha atual<input type="password" name="password" autocomplete="current-password" required maxlength="128"${describe(flash, 'cancel')}></label>
        <button class="safe">Cancelar a exclusão</button>${err(flash, 'cancel')}
      </form>
    </section>`;
  }
  return `<section class="danger-zone" id="delete" aria-labelledby="delete-title">
      <h2 id="delete-title">Zona de perigo: excluir a conta</h2>
      <p>Pedir a exclusão <strong>não apaga nada na hora</strong>: a conta fica agendada por ${deletionGraceDays} dias, todas as suas sessões mostram um aviso vermelho e você pode cancelar só com a senha. Passado o prazo, a exclusão é definitiva. Sessões, dispositivos do Bridge, perfil de dev, seguidores, bloqueios, skills e Feed pessoal são apagados; publicações e comentários perdem o texto. As mensagens que você enviou em canais, threads, comunidades e conversas diretas permanecem para as outras pessoas como <strong>Conta removida</strong>, sem seu nome, e-mail ou usuário. Seu nome de usuário fica livre e o e-mail pode ser usado em um novo cadastro. Se você é dono de um workspace ou comunidade com outras pessoas, remova-as antes: nesse caso a exclusão não é executada e segue agendada.</p>
      ${on ? '<p>A verificação em duas etapas está ativa: o pedido exige também um código.</p>'
    : '<p class="warn"><strong>Recomendado:</strong> ative a verificação em duas etapas em Segurança. Sem ela, quem souber sua senha consegue agendar a exclusão (você ainda poderá cancelar durante o prazo).</p>'}
      <form method="post" action="/settings/deletion/request">
        <label><span>Digite seu nome de usuário (<code>${esc(view.username)}</code>)</span><input name="username" autocomplete="off" autocapitalize="none" spellcheck="false" required maxlength="40"${describe(flash, 'request')}></label>
        <label>Senha atual (digitada agora)<input type="password" name="password" autocomplete="current-password" required maxlength="128"></label>
        ${on ? '<label>Código do aplicativo ou de recuperação<input name="code" autocomplete="one-time-code" required maxlength="16" spellcheck="false"></label>' : ''}
        <button>Agendar a exclusão da minha conta</button>${err(flash, 'request')}
      </form>
    </section>`;
}
