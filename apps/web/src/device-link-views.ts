// A2 · Telas do vínculo: "Aparelhos ligados" (computador) e "Ligar este aparelho" (celular). Todo texto de pessoas passa por escapeHtml.
import { dateText } from './account-views.ts';
import { codeMinutes, matchCode, type Computer, type LinkedPhone, type OwnLink, type PendingLink } from './device-link.ts';
import { qrSvg } from './qr.ts';
import { brand, escapeHtml as esc, page } from './views.ts';

const time = (date: Date) => `<time datetime="${date.toISOString()}">${esc(dateText(date))}</time>`;
const clock = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
export const groupCode = (code: string) => code.slice(0, 4) + '-' + code.slice(4);

export type PhonesView = {
  computers: Computer[]; phones: LinkedPhone[]; pending: PendingLink[]; self?: string; origin: string; desktop: boolean; loopback: boolean; cleartext: boolean;
  issued?: { code: string; expires: Date; computer: string; device: string }; notice?: string; error?: string;
};

function issuer(view: PhonesView) {
  if (view.self) return '';
  if (view.desktop) {
    return `<section class="privacy-zone" id="link"><h2>Ligar um celular</h2>
      <p>Ainda não disponível no aplicativo de computador. O servidor dele só responde a este computador; para o celular alcançá-lo seria preciso abrir uma porta na sua rede, e o aplicativo não abre portas nem altera o firewall. Para ligar um celular, use o servidor web do TalkByte na sua rede.</p></section>`;
  }
  const form = !view.computers.length
    ? '<p>Primeiro pareie o Bridge deste computador em Dispositivos, dentro de um workspace seu.</p>'
    : `<form method="post" action="/settings/phones/code">
        <label>Computador que o celular vai ver
          <select name="device">${view.computers.map(item => `<option value="${item.id}"${item.id === view.issued?.device ? ' selected' : ''}>${esc(item.name)} · ${esc(item.workspace_name)}</option>`).join('')}</select></label>
        <button>Gerar código</button></form>`;
  const url = view.issued ? `${view.origin}/link#c=${view.issued.code}` : '';
  return `<section class="privacy-zone" id="link"><h2>Ligar um celular</h2>
    <p>No celular, na mesma rede, entre com a sua conta e abra <strong class="wrap-anywhere">${esc(view.origin)}/link</strong>. O código vale ${codeMinutes} minutos, uma vez. Nada é ligado sem o seu Permitir aqui.</p>
    ${view.loopback ? '<p role="note" class="notice">Você abriu o TalkByte por um endereço deste computador (localhost), que o celular não alcança. Abra pelo endereço da rede para gerar um link que funcione.</p>' : ''}
    ${view.issued ? `<div class="link-code" role="status">
      <p>Código para <strong>${esc(view.issued.computer)}</strong>, válido até ${esc(clock.format(view.issued.expires))}</p>
      <p class="pair-digits" data-pair-code>${groupCode(view.issued.code)}</p>
      <div class="qr-box">${qrSvg(url, 'QR code do link para ligar o celular. O mesmo código está escrito acima.')}</div>
      <p><small>O QR abre o mesmo endereço com o código. Ele aparece só desta vez.</small></p>
    </div>` : ''}
    ${form}</section>`;
}

export function phonesPage(view: PhonesView) {
  return page('Aparelhos ligados', `<main id="main-content" class="access-panel settings privacy phones" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/settings">Configurações</a> <a href="/">Voltar ao workspace</a></nav></header>
    <h1>Aparelhos ligados</h1>
    <p>Um celular ligado entra com a sua conta e passa a ver só os chats de IA e os avisos dos computadores que você permitir. Cada pedido à IA continua sendo aprovado no terminal do computador.</p>
    ${view.cleartext ? '<p role="note" class="notice">Este endereço não usa HTTPS: pela rede, senha e textos passam sem cifra. Use só numa rede sua.</p>' : ''}
    ${view.notice ? `<p role="status" class="notice">${esc(view.notice)}</p>` : ''}
    ${view.error ? `<p role="alert" class="error">${esc(view.error)}</p>` : ''}
    ${view.pending.length ? `<section class="privacy-zone pair-request" id="pending" aria-labelledby="pending-title"><h2 id="pending-title">Permitir este celular?</h2>
      ${view.pending.map(item => `<div class="pair-card">
        <p><strong>${esc(item.label)}</strong> quer ver os chats de IA de <strong>${esc(item.computer)}</strong>.</p>
        <p>Confira se o celular na sua mão mostra <strong class="pair-match">${matchCode(item.id)}</strong>. Se não reconhecer, recuse: o aparelho perde o acesso na hora.</p>
        <form method="post" action="/settings/phones/decide"><input type="hidden" name="id" value="${item.id}">
          <button name="decision" value="allow">Permitir</button>
          <button name="decision" value="deny" class="secondary danger">Recusar</button></form>
      </div>`).join('')}</section>` : ''}
    ${issuer(view)}
    <section class="privacy-zone" id="phones" aria-labelledby="phones-title"><h2 id="phones-title">${view.self ? 'Este aparelho' : 'Ligados agora'}</h2>
      ${view.phones.map(phone => `<div class="pair-card">
        <h3>${esc(phone.label)}</h3>
        <dl class="facts"><dt>Computadores</dt><dd>${esc(phone.computers)}</dd>
          <dt>Último uso</dt><dd>${time(phone.last_used_at)}</dd>
          <dt>Ligado em</dt><dd>${time(phone.created_at)}</dd>
          <dt>Sessão</dt><dd>${phone.open ? 'Aberta' : 'Encerrada. Volta restrita quando este aparelho entrar de novo.'}</dd></dl>
        <form method="post" action="/settings/phones/revoke"><input type="hidden" name="id" value="${phone.id}">
          <button class="secondary danger">Revogar ${esc(phone.label)}</button></form>
      </div>`).join('') || '<p>Nenhum aparelho ligado.</p>'}
      <p><small>Revogar encerra as sessões do aparelho e as tarefas que ele pediu. Se o celular foi perdido, troque também a senha: quem souber a senha consegue entrar de novo como um navegador comum.</small></p>
    </section>
    <span hidden data-watch="/settings/phones/status" data-seen="${view.pending.map(item => item.id).join(',')}" data-next="/settings/phones#pending"></span>
  </main>`, '/link.js');
}

export type LinkView = { links: OwnLink[]; label: string; error?: string };

export function linkPage(view: LinkView) {
  const waiting = view.links.filter(item => !item.approved);
  const ready = view.links.filter(item => item.approved);
  const workspaces = [...new Set(ready.map(item => item.workspace_id))];
  return page('Ligar este aparelho', `<main id="main-content" class="access-panel settings privacy phones" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/">Voltar ao workspace</a></nav></header>
    <h1>Ligar este aparelho</h1>
    ${view.error ? `<p role="alert" class="error" id="link-error">${esc(view.error)}</p>` : ''}
    ${waiting.map(item => `<section class="privacy-zone pair-request"><h2>Falta o Permitir no computador</h2>
      <p>No navegador que gerou o código, confirme o pedido para <strong>${esc(item.computer)}</strong>. Os dois lados devem mostrar</p>
      <p class="pair-digits">${matchCode(item.id)}</p><p role="status">Aguardando. Esta tela atualiza sozinha.</p></section>`).join('')}
    ${ready.length ? `<section class="privacy-zone"><h2>Aparelho ligado</h2>
      <p>Você vê os chats de IA e os avisos de: <strong>${esc(ready.map(item => item.computer).join(', '))}</strong>.</p>
      ${workspaces.map((id, index) => `<form method="post" action="/link/open"><input type="hidden" name="workspace" value="${id}">
        <button>Abrir os chats de IA${workspaces.length > 1 ? ` (${index + 1})` : ''}</button></form>`).join('')}
      <p><a href="/settings/phones">Ver ou revogar este aparelho</a></p></section>` : ''}
    ${waiting.length ? '' : `<section class="privacy-zone"><h2>${ready.length ? 'Ligar a outro computador' : 'Digite o código'}</h2>
      <p>O código aparece no computador, em Configurações, Aparelhos ligados.</p>
      <form method="post" action="/link">
        <label>Código<input name="code" required maxlength="12" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" data-link-code${view.error ? ' aria-describedby="link-error"' : ''}></label>
        <label>Nome deste aparelho<input name="label" required maxlength="40" value="${esc(view.label.slice(0, 40))}"></label>
        <button>Ligar</button></form></section>`}
    <span hidden data-watch="/link/status" data-seen="${waiting.map(item => item.id).join(',')}" data-next="/link"></span>
  </main>`, '/link.js');
}
