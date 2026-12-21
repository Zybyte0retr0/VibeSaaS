import { dateText } from './account-views.ts';
import { breakLabels, headStateLabels, type ChainReport, type HeadCheck } from './audit-chain.ts';
import { expectedPhrase, type EmergencyCounts } from './emergency.ts';
import { brand, escapeHtml as esc, page } from './views.ts';

// Telas do responsável de privacidade: verificação da cadeia da trilha e revogação emergencial. Só texto escapado; nada de conteúdo de conversa.
const nav = '<nav aria-label="Navegação"><a href="/settings/privacy">Central de privacidade</a></nav>';

export function verifyPage(report: ChainReport | undefined, error = '', head?: HeadCheck) {
  return page('Integridade da trilha', `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}${nav}</header>
    <h1>Integridade da trilha de auditoria</h1>
    <p>Cada evento novo guarda o hash do anterior e o próprio hash. A verificação recalcula a cadeia inteira e aponta o <strong>primeiro elo quebrado</strong>. Ela não prova sozinha que o final não foi cortado nem que o banco não foi refeito por inteiro: com TALKBYTE_AUDIT_HEAD_FILE o agendador guarda o hash da ponta num arquivo fora do banco e esta tela o compara.</p>
    ${error ? `<p role="alert" class="error">${esc(error)}</p>` : ''}
    ${report ? (report.ok
    ? `<div role="status" class="notice"><p><strong>Cadeia íntegra.</strong> ${report.checked} eventos verificados${report.before ? `; ${report.before} eventos anteriores ao encadeamento não têm hash e não são verificáveis` : ''}.</p>
      ${report.head ? `<p>Hash da ponta (sequência ${report.last}): <code class="wrap-code">${esc(report.head)}</code></p>` : '<p>Ainda não há eventos encadeados.</p>'}</div>`
    : `<div role="alert" class="error"><p><strong>Cadeia quebrada.</strong> Primeiro elo com problema: ${report.broken.seq === null ? 'evento' : `sequência ${report.broken.seq}, evento`} ${esc(report.broken.id)}: ${esc(breakLabels[report.broken.reason])}.</p>
      <p>Eventos anteriores a ele que estão íntegros: ${report.checked}. Trate como incidente: abra um registro em <a href="/settings/privacy/incidents">Incidentes</a> e preserve o banco.</p></div>`) : ''}
    ${head ? `<h2>Cópia externa do hash da ponta</h2>
    <p role="${head.state === 'cut' || head.state === 'altered' ? 'alert' : 'status'}" class="${head.state === 'cut' || head.state === 'altered' || head.state === 'unreadable' ? 'error' : 'notice'}">${esc(headStateLabels[head.state])}${head.state !== 'off' && head.state !== 'unreadable' ? ` Linhas no arquivo: ${head.lines}${head.fileSeq !== null ? `; última sequência copiada: ${head.fileSeq}` : ''}${head.dbSeq !== null ? `; ponta no banco: ${head.dbSeq}` : ''}.` : ''}</p>` : ''}
    <form method="post" action="/settings/privacy/audit/verify"><button>Verificar a cadeia agora</button></form>
    <p><a href="/settings/privacy/audit">Voltar à trilha</a></p></main>`);
}

export type EmergencyFactors = { totp: boolean; passkey: boolean };

export function emergencyPage(state: { error?: string; done?: EmergencyCounts; scope?: string; incident?: string } = {}, form: { account?: string } = {}, factors: EmergencyFactors = { totp: true, passkey: false }) {
  const phraseAll = expectedPhrase();
  // Código do aplicativo e/ou passkey (finalidade 'emergency' do /settings/stepup, passkey.js). Só passkey: sem campo de código nem envio comum.
  const codeField = factors.totp
    ? `<label>Código da sua verificação em duas etapas${factors.passkey ? ' (deixe em branco para usar a passkey)' : ''}<input name="code" ${factors.passkey ? '' : 'required '}maxlength="16" autocomplete="one-time-code" spellcheck="false"></label>`
    : factors.passkey ? '<p>Sua conta confirma esta ação com a passkey: o PIN, a biometria ou a chave de segurança do aparelho.</p>' : '';
  const passkeyButton = factors.passkey
    ? `<button type="button" class="${factors.totp ? 'secondary' : ''}" data-passkey="stepup" data-purpose="emergency" hidden>Revogar agora com passkey</button>
      <p role="status" data-passkey-status></p>` : '';
  return page('Revogação emergencial', `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}${nav}</header>
    <h1>Revogação emergencial</h1>
    <p>Use quando uma conta, uma credencial ou a plataforma pode estar comprometida. A ação <strong>encerra todas as sessões</strong>, apaga os dispositivos lembrados e os desafios de login pendentes e <strong>revoga os dispositivos do Bridge</strong>. A sua sessão atual é mantida. Ela <strong>não troca a senha</strong> de ninguém: quem sabe a senha ainda consegue entrar de novo (e o 2FA, quando ativo, continua valendo).</p>
    ${state.error ? `<p role="alert" class="error">${esc(state.error)}</p>` : ''}
    ${state.done ? `<div role="status" class="notice"><p><strong>Revogação concluída</strong> (${esc(state.scope ?? '')}): ${state.done.sessions} sessões encerradas, ${state.done.trusted} dispositivos lembrados apagados, ${state.done.challenges} logins pendentes cancelados, ${state.done.devices} dispositivos do Bridge revogados, ${state.done.pairings} pareamentos em aberto apagados, ${state.done.passkeys} passkeys removidas. O ato ficou na trilha${state.incident ? ` e na linha do tempo do incidente ${esc(state.incident)}` : ''}.</p></div>` : ''}
    <section class="danger-zone" aria-labelledby="revoke-title"><h2 id="revoke-title">Executar a revogação</h2>
    <form method="post" action="/settings/privacy/emergency">
      <fieldset><legend>Alcance</legend>
        <label>Id da conta (completo; deixe em branco para TODAS as contas)<input name="account" maxlength="36" autocomplete="off" spellcheck="false" value="${esc(form.account ?? '')}" placeholder="00000000-0000-0000-0000-000000000000"></label>
        <label class="discovery"><input type="checkbox" name="passkeys" value="1"> Remover também as passkeys (só vale para uma conta)</label>
        <label>Código do incidente em aberto (opcional)<input name="incident" maxlength="17" autocomplete="off" spellcheck="false" placeholder="INC-2026-ABCD1234"></label>
      </fieldset>
      <fieldset><legend>Confirmação forte</legend>
        <p>Digite a frase exata: <code>REVOGAR</code> e os 8 primeiros caracteres do id da conta, ou <code>${esc(phraseAll)}</code> para todas as contas.</p>
        <label>Frase de confirmação<input name="phrase" required maxlength="40" autocomplete="off" spellcheck="false"></label>
        <label>Sua senha atual<input type="password" name="password" required maxlength="128" autocomplete="current-password"></label>
        ${codeField}
      </fieldset>
      ${factors.totp || !factors.passkey ? '<button>Revogar agora</button>' : ''}
      ${passkeyButton}
    </form></section>
    <h2>Sem acesso ao aplicativo</h2>
    <p>No servidor, com o aplicativo parado, rode <code>node scripts/emergency-revoke.mjs</code> com <code>--account ID</code> ou <code>--all</code>, mais <code>--confirm</code> e a frase de confirmação. O roteiro completo está no arquivo <code>compliance/security/<wbr>INCIDENT_RESPONSE.md</code>.</p>
    <p class="hint">Gerado em ${esc(dateText(new Date()))}.</p></main>`, factors.passkey ? '/passkey.js' : '');
}
