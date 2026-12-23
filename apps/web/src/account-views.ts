import type { Access, AccountNotice } from './auth.ts';
import { groupSecret, type TwoFactorState } from './two-factor.ts';
import { deletionGraceDays } from './account-data.ts';
import { deletionOutcomeLabels, deletionOutcomes, type OutcomeKind } from './deletion-outcomes.ts';
import { trustedDays, type TrustedDevice } from './login.ts';
import { qrSvg } from './qr.ts';
import type { Passkey } from './passkeys.ts';
import { maxPasskeys } from './passkeys.ts';
import { alertTitles, type AlertKind } from './security-alerts.ts';

// HTML da seção Segurança, da zona de perigo e dos avisos globais da conta. Todo texto dinâmico passa por escape.
const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value: string) => value.replace(/[&<>"']/g, character => entities[character]);

export const dateText = (date: Date) => new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
}).format(date) + ' (horário de Brasília)';
const time = (date: Date) => `<time datetime="${date.toISOString()}">${esc(dateText(date))}</time>`;

export type SecurityView = {
  phone?: boolean; username: string; twoFactor: TwoFactorState; otherSessions: number; trusted?: TrustedDevice[];
  passkeys?: Passkey[]; passkeyUi?: { available: boolean; reason?: string };
  deletion?: { requested: Date; due: Date; blockKind?: 'workspace' | 'community'; blockName?: string };
};
export type SecurityFlash = {
  setup?: { secret: string; uri: string }; codes?: string[]; regenerated?: boolean; notice?: string;
  error?: { area: 'start' | 'confirm' | 'disable' | 'recovery' | 'sessions' | 'request' | 'cancel' | 'password' | 'passkey'; message: string };
  removePasskeys?: boolean;
};

// Passkey no lugar do código (stepup, migração 1052): só aparece com passkey cadastrada e disponível. O botão é ligado por public/passkey.js.
export const stepUpControl = (purpose: 'export' | 'deletion' | 'password' | 'twofactor_disable', view: Pick<SecurityView, 'passkeys' | 'passkeyUi'>) =>
  view.passkeyUi?.available && view.passkeys?.length
    ? `<button type="button" class="secondary" data-passkey="stepup" data-purpose="${purpose}" hidden>Usar passkey em vez do código</button>
        <p role="status" data-passkey-status></p>` : '';

const err = (flash: SecurityFlash, area: NonNullable<SecurityFlash['error']>['area']) =>
  flash.error?.area === area ? `<p id="${area}-error" class="error" role="alert">${esc(flash.error.message)}</p>` : '';
const describe = (flash: SecurityFlash, area: NonNullable<SecurityFlash['error']>['area']) =>
  flash.error?.area === area ? ` aria-describedby="${area}-error"` : '';

export function deviceLinks(access: Access[]) {
  const links = access.filter(item => item.role === 'owner').map(item =>
    `<li><a href="/devices?workspace=${item.workspace_id}">${esc(item.workspace_name)}</a></li>`);
  return `<section><h2>Aparelhos ligados</h2><p><a href="/settings/phones">Ligar o celular ao computador</a>: código e QR, aparelhos ligados, último uso e revogação.</p></section><section><h2>Agentes e dispositivos</h2><p><a href="/settings/integrations">Integrações e permissões</a>: dispositivos, operações e modelos permitidos de todos os seus workspaces.</p>${links.length ? `<p>Confira os vínculos do Bridge e revogue acessos por workspace.</p><ul>${links.join('')}</ul>` : ''}</section>`;
}

// Avisos no topo de TODAS as páginas (inseridos pelo servidor em cada resposta HTML de sessão).
export function accountBanners(notice: AccountNotice | undefined) {
  if (!notice) return '';
  let out = notice.remote ? `<div data-remote-activity aria-live="polite">${notice.remote.map(item => `<div class="account-banner account-banner-warning" role="status">
    Controle remoto ativo · ${esc(item.workspace_name)}
    <a href="/devices?workspace=${item.workspace_id}">Ver detalhes e revogar acesso</a></div>`).join('')}</div>` : '';
  // A faixa de sete dias (só um aviso; não dispensa o código) continua mesmo depois de o alerta ser marcado como visto.
  const since = notice.twoFactorSince;
  const activation = since && `Verificação em duas etapas ativada em ${time(since)}. Não foi você? <a href="/settings#password">Troque a senha</a> e avise o responsável pelo servidor: desativar exige um código da própria verificação. Se você perdeu o acesso, a saída é a <a href="/settings#recovery">chave de recuperação</a>.`;
  const current = since && notice.alerts?.items.find(item => item.kind === 'twofactor_enable' && item.at >= since);
  // Um só aviso para alertas e recuperação em espera: em janela baixa ele continua com até um terço da altura (style.css).
  const waiting = notice.recovery ?? [];
  if (notice.alerts || waiting.length) {
    const { total, items } = notice.alerts ?? { total: 0, items: [] };
    const recovery = waiting.map(item => `<strong>${item.kind === 'operator' ? 'O responsável do servidor emitiu um código de recuperação desta conta' : 'Foi pedida uma nova chave de recuperação sem a chave antiga'}.</strong> Passa a valer em ${time(item.ready)}. Não foi você? Toque em "Não fui eu" e troque a senha.`).join(' ');
    const summary = total ? ` <strong>${total === 1 ? '1 alerta de segurança não visto' : `${total} alertas de segurança não vistos`}.</strong> ${items.map(item => item === current ? activation : `${esc(alertTitles[item.kind as AlertKind] ?? 'Alerta de segurança')}${item.detail ? `: ${esc(item.detail)}` : ''} (${time(item.at)}).`).join(' ')}${total > items.length ? ' E outros.' : ''}` : '';
    out += `<div class="account-banner account-banner-danger account-alerts${waiting.length ? ' account-recovery' : ''}" role="region" aria-label="${waiting.length ? 'Recuperação de conta em espera' : 'Alertas de segurança da conta'}">
      <p>${recovery}${summary}</p>
      <a href="/settings/alerts">Ver e responder</a>${waiting.length ? '\n      <a href="/settings#password">Trocar a senha</a>' : ''}
      ${total ? '<form method="post" action="/settings/alerts/seen"><input type="hidden" name="id" value="all"><button class="secondary">Marcar como visto</button></form>' : ''}
      ${waiting.length ? '<form method="post" action="/settings/recovery/cancel"><input type="hidden" name="notme" value="1"><button class="secondary">Não fui eu</button></form>'
    : '<form method="post" action="/settings/alerts/not-me"><input type="hidden" name="id" value="all"><button class="secondary">Não fui eu</button></form>'}
    </div>`;
  }
  if (notice.deletionDue) {
    out += `<div class="account-banner account-banner-danger" role="region" aria-label="Exclusão de conta agendada">
      <p><strong>Exclusão agendada para ${time(notice.deletionDue)}.</strong> <a href="/settings#cancel-deletion">Cancelar</a>${notice.blockKind
    ? ` <span>A exclusão não foi executada: você ainda é dono ${notice.blockKind === 'workspace' ? 'do workspace' : 'da comunidade'} <q>${esc(notice.blockName ?? '')}</q> com outras pessoas. Resolva isso ou cancele.</span>` : ''}</p>
    </div>`;
  }
  if (activation && !current) {
    out += `<div class="account-banner account-banner-warning" role="region" aria-label="Segurança da conta">
      <p>${activation}</p>
    </div>`;
  }
  return out;
}

// Celular ligado: os controles de senha, 2FA e passkeys nem aparecem (o servidor também recusa).
const onComputer = '<p class="hint">Este aparelho está ligado como celular. Faça isso no computador.</p>';

function passkeySection(view: SecurityView, flash: SecurityFlash) {
  const list = view.passkeys ?? [];
  const ui = view.passkeyUi ?? { available: false };
  const needCode = view.twoFactor.status === 'on';
  const items = list.map(item => `<li><span><strong>${esc(item.label)}</strong>${item.backedUp ? ' <span class="badge">sincronizada</span>' : ''}<br>
          <small>Criada em ${time(item.created)} · ${item.lastUsed ? `último uso em ${time(item.lastUsed)}` : 'ainda não usada'}</small></span></li>`).join('');
  const reauth = (describing: boolean) => `<label>Senha atual<input type="password" name="password" autocomplete="current-password" required maxlength="128"${describing ? describe(flash, 'passkey') : ''}></label>
        ${needCode ? '<label>Código do aplicativo ou de recuperação<input name="code" autocomplete="one-time-code" required maxlength="24" spellcheck="false"></label>' : ''}`;
  return `<h3 id="passkeys">Passkeys</h3>
      <p>Entre sem senha, com o PIN, a biometria ou a chave de segurança do aparelho. Uma passkey com verificação do usuário vale como senha mais segundo fator: dispensa o código do aplicativo. A chave privada nunca sai do aparelho; o TalkByte guarda só a chave pública. Trocar a senha só apaga passkeys se você marcar essa opção${view.phone ? '.' : '; remova aqui as de aparelhos que você perdeu. Criar ou remover uma passkey encerra as outras sessões da conta.'}</p>
      ${list.length ? `<ul class="trusted-list">${items}</ul>` : '<p>Nenhuma passkey cadastrada.</p>'}
      ${err(flash, 'passkey')}
      ${view.phone ? onComputer : ui.available ? `${list.length < maxPasskeys ? `<form method="post" action="/settings/passkeys/options" data-passkey-register>
        <label>Nome da passkey (opcional)<input name="label" maxlength="40" autocomplete="off" placeholder="Ex.: Notebook do trabalho"></label>
        ${reauth(true)}
        <button type="button" data-passkey="register" hidden>Criar passkey</button>
        <p role="status" data-passkey-status></p>
      </form>` : `<p>Limite de ${maxPasskeys} passkeys atingido. Remova uma para criar outra.</p>`}
      ${list.length ? `<form method="post" action="/settings/passkeys/remove">
        <label>Passkey a remover<select name="id" required>${list.map(item => `<option value="${esc(item.id)}">${esc(item.label)}</option>`).join('')}</select></label>
        ${reauth(false)}
        <button class="secondary">Remover passkey</button>
      </form>` : ''}` : `<p class="hint">${esc(ui.reason ?? 'Passkeys indisponíveis neste ambiente.')}</p>
      ${list.length ? `<p>Suas passkeys continuam guardadas e voltam a funcionar quando você acessar pelo navegador.</p>` : ''}`}`;
}

function trustedSection(view: SecurityView) {
  if (view.twoFactor.status !== 'on' && !view.trusted?.length) return '';
  const list = view.trusted ?? [];
  const items = list.map(item => `<li>
        <span><strong>${esc(item.label)}</strong>${item.current ? ' <span class="badge">este dispositivo</span>' : ''}<br>
          <small>Lembrado em ${time(item.created)} · último uso em ${time(item.lastUsed)} · vale até ${time(item.expires)}</small></span>
        <form method="post" action="/settings/trusted/remove"><input type="hidden" name="id" value="${esc(item.id)}">
          <button class="secondary" aria-label="Remover ${esc(item.label)}, lembrado em ${esc(dateText(item.created))}">Remover</button></form>
      </li>`).join('');
  return `<h3 id="trusted">Dispositivos lembrados</h3>
      <p>Nos navegadores marcados com "Lembrar este dispositivo por ${trustedDays} dias" o login pede só a senha. Remova os que você não usa mais ou que não são seus. Trocar a senha ou desativar a verificação em duas etapas remove todos.</p>
      ${list.length ? `<ul class="trusted-list">${items}</ul>
      <form method="post" action="/settings/trusted/remove-all"><button class="secondary">Remover todos os dispositivos lembrados</button></form>`
    : '<p>Nenhum dispositivo lembrado.</p>'}`;
}

function passwordForm(view: SecurityView, flash: SecurityFlash) {
  const { twoFactor } = view;
  return `      <p>Trocar a senha revoga tudo o que dá acesso à conta, menos esta sessão: as outras sessões, os dispositivos lembrados, os computadores do Bridge (e códigos de pareamento), os aparelhos ligados, os avisos push e os convites de administrador que você deixou pendentes. <strong>Os computadores terão de ser pareados de novo</strong>${twoFactor.status === 'on' ? '. Exige também um código da verificação em duas etapas' : ''}. Uma exclusão agendada não é cancelada por isso.</p>
      <form method="post" action="/settings/password">
        <label>Senha atual<input type="password" name="current" autocomplete="current-password" required maxlength="128"${describe(flash, 'password')}></label>
        <label>Nova senha (12 a 128 caracteres)<input type="password" name="password" autocomplete="new-password" required minlength="12" maxlength="128"></label>
        <label>Confirmar a nova senha<input type="password" name="confirm" autocomplete="new-password" required minlength="12" maxlength="128"></label>
        ${view.passkeys?.length ? `<p>Passkeys desta conta (continuam valendo se você não marcar a opção):</p>
        <ul class="trusted-list">${view.passkeys.map(item => `<li><span><strong>${esc(item.label)}</strong><br><small>Criada em ${time(item.created)}</small></span></li>`).join('')}</ul>
        <label><input type="checkbox" name="passkeys" value="remove"${flash.removePasskeys ? ' checked' : ''}> Remover também as passkeys</label>` : ''}
        ${twoFactor.status === 'on' ? `<label>Código do aplicativo ou de recuperação<input name="code" autocomplete="one-time-code" required maxlength="24" spellcheck="false"></label>
        ${stepUpControl('password', view)}` : ''}
        <button>Trocar senha</button>${err(flash, 'password')}
      </form>`;
}

export function securitySection(view: SecurityView, flash: SecurityFlash = {}) {
  const { twoFactor } = view;
  let factor: string;
  if (view.phone) {
    factor = `<p>${twoFactor.status === 'on' ? `<strong>Ativada</strong> em ${time(twoFactor.enabledAt as Date)}.` : 'Desativada.'}</p>${onComputer}`;
  } else if (flash.codes) {
    factor = `<div class="recovery" role="status">
      <p><strong>${flash.regenerated ? 'Códigos novos gerados. Os anteriores deixaram de valer.' : 'Verificação em duas etapas ativada.'}</strong> Guarde estes ${flash.codes.length} códigos de recuperação em um lugar seguro. Cada um vale uma vez e <strong>esta é a única vez em que aparecem</strong>.</p>
      <ul class="recovery-codes">${flash.codes.map(code => `<li><code>${esc(code)}</code></li>`).join('')}</ul>
    </div>`;
  } else if (flash.setup) {
    factor = `<div class="totp-setup">
      <p>No Google Authenticator, no Microsoft Authenticator ou em outro aplicativo autenticador (TOTP), escolha adicionar conta e <strong>leia o QR code</strong>. O código só aparece nesta tela e não fica guardado em nenhum lugar do navegador.</p>
      <div class="qr-box">${qrSvg(flash.setup.uri, 'QR code para o aplicativo autenticador. A mesma informação está na chave escrita abaixo.')}</div>
      <p>Sem câmera ou sem conseguir ler? Digite a chave. Tipo: baseado em tempo, SHA-1, 6 dígitos, 30 segundos.</p>
      <p><span id="totp-key-label">Chave</span>: <code id="totp-key" class="totp-key" aria-labelledby="totp-key-label">${esc(groupSecret(flash.setup.secret))}</code>
        <button type="button" class="secondary" data-copy-target="totp-key">Copiar chave</button></p>
      <p><span id="totp-uri-label">Endereço otpauth</span> (se o aplicativo aceitar colar): <code id="totp-uri" class="totp-uri" aria-labelledby="totp-uri-label">${esc(flash.setup.uri)}</code></p>
      <form method="post" action="/settings/2fa/confirm">
        <label>Código de 6 dígitos do aplicativo<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required maxlength="8"${describe(flash, 'confirm')}></label>
        <button>Confirmar e ativar</button>${err(flash, 'confirm')}
      </form>
    </div>`;
  } else if (twoFactor.status === 'on') {
    factor = `<p><strong>Ativada</strong> em ${time(twoFactor.enabledAt as Date)}. Códigos de recuperação restantes: ${twoFactor.recoveryLeft}.</p>
      ${twoFactor.recoveryWeak ? '<p class="error">Seus códigos de recuperação são do formato antigo, mais curto. Eles continuam valendo, mas gere códigos novos e guarde-os.</p>' : ''}
      <p>Ela é pedida no login (senha e depois o código do aplicativo ou um código de recuperação) e protege ações sensíveis: pedir a exclusão da conta, exportar os dados, trocar a senha e desativar a própria verificação.</p>
      <form method="post" action="/settings/2fa/recovery">
        <label>Senha atual<input type="password" name="password" autocomplete="current-password" required maxlength="128"${describe(flash, 'recovery')}></label>
        <label>Código do aplicativo ou de recuperação<input name="code" autocomplete="one-time-code" required maxlength="24" spellcheck="false"></label>
        <button class="secondary">Gerar novos códigos de recuperação</button>${err(flash, 'recovery')}
      </form>
      <form method="post" action="/settings/2fa/disable">
        <label>Senha atual<input type="password" name="password" autocomplete="current-password" required maxlength="128"${describe(flash, 'disable')}></label>
        <label>Código do aplicativo ou de recuperação<input name="code" autocomplete="one-time-code" required maxlength="24" spellcheck="false"></label>
        ${stepUpControl('twofactor_disable', view)}
        <p class="hint">Sem o celular, use um dos códigos de recuperação. Desativar encerra as outras sessões.</p>
        <button class="secondary">Desativar verificação em duas etapas</button>${err(flash, 'disable')}
      </form>`;
  } else {
    factor = `${twoFactor.status === 'pending' ? `<p>Há uma ativação iniciada (vale por 30 minutos). Digite o código do aplicativo para concluir ou gere uma nova chave abaixo (a anterior deixa de valer).</p>
      <form method="post" action="/settings/2fa/confirm">
        <label>Código de 6 dígitos do aplicativo<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required maxlength="8"${describe(flash, 'confirm')}></label>
        <button>Confirmar e ativar</button>${err(flash, 'confirm')}
      </form>` : ''}
      <p>Opcional e sem custo, com um aplicativo autenticador (TOTP). Passa a ser pedida no login e nas ações sensíveis, como pedir a exclusão da conta. Ativar encerra as outras sessões. Recomendamos ativar. Guarde os códigos de recuperação: sem e-mail nem SMS, são a única saída se você perder o celular.</p>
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
      ${passkeySection(view, flash)}
      ${trustedSection(view)}
      <h3 id="password">Senha</h3>
      ${view.phone ? onComputer : passwordForm(view, flash)}
      <h3>Sessões</h3>
      <p>${view.otherSessions === 0 ? 'Não há outras sessões abertas nesta conta.' : view.otherSessions === 1 ? 'Há 1 outra sessão aberta nesta conta.' : `Há ${view.otherSessions} outras sessões abertas nesta conta.`}</p>
      <form method="post" action="/settings/sessions/revoke-others">
        <button class="secondary"${view.otherSessions === 0 ? ' disabled' : ''}>Sair de todas as outras sessões</button>
      </form>
    </section>`;
}

function deletionDetails() {
  const kinds: OutcomeKind[] = ['deleted', 'anonymized', 'kept'];
  return `<details><summary>O que é apagado e o que permanece, e por quê</summary>${kinds.map(kind => `
        <h3>${deletionOutcomeLabels[kind]}</h3><ul>${deletionOutcomes.filter(item => item.kind === kind).map(item =>
    `<li>${esc(item.what)}. <em>${esc(item.why)}</em></li>`).join('')}</ul>`).join('')}
        <p>O enquadramento legal de cada exceção (LGPD, art. 16) ainda está em validação jurídica. Pedidos sobre o que permanece podem ser feitos na <a href="/settings/privacy">central de privacidade</a>.</p></details>`;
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
      ${deletionDetails()}
      ${on ? '<p>A verificação em duas etapas está ativa: o pedido exige também um código.</p>'
    : '<p class="warn"><strong>Recomendado:</strong> ative a verificação em duas etapas em Segurança. Sem ela, quem souber sua senha consegue agendar a exclusão (você ainda poderá cancelar durante o prazo).</p>'}
      <form method="post" action="/settings/deletion/request">
        <label><span>Digite seu nome de usuário (<code>${esc(view.username)}</code>)</span><input name="username" autocomplete="off" autocapitalize="none" spellcheck="false" required maxlength="40"${describe(flash, 'request')}></label>
        <label>Senha atual (digitada agora)<input type="password" name="password" autocomplete="current-password" required maxlength="128"></label>
        ${on ? `<label>Código do aplicativo ou de recuperação<input name="code" autocomplete="one-time-code" required maxlength="24" spellcheck="false"></label>
        ${stepUpControl('deletion', view)}` : ''}
        <button>Agendar a exclusão da minha conta</button>${err(flash, 'request')}
      </form>
    </section>`;
}
