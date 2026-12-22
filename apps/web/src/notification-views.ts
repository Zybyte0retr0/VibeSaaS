// Configurações → Notificações e a lista da sala "Avisos de limites". Nomes de computador e modelo passam por escapeHtml.
import type { Notice, NoticePreferences } from './agent-notices.ts';
import { brand, dateFormatter, escapeHtml, page } from './views.ts';

const windows: Record<string, string> = { session: 'de sessão', daily: 'diário', weekly: 'semanal', monthly: 'mensal' };

// Mesma estrutura montada no navegador para avisos que chegam ao vivo (public/limits.js).
export function noticeTitle(item: Pick<Notice, 'kind' | 'window'>) {
  const limit = Object.hasOwn(windows, item.window) ? `Limite ${windows[item.window]}` : 'Limite';
  return item.kind === 'restored' ? `${limit} restabelecido · confirmado` : `Lembrete: ${limit.toLowerCase()} · estimado`;
}

const time = (at: number) => `<time datetime="${new Date(at).toISOString()}">${escapeHtml(dateFormatter.format(new Date(at)))}</time>`;

function noticeCard(item: Notice, scope: string) {
  return `<li class="ai-message notice-card" data-notice="${item.id}" data-unread-item="${item.unread}">
    <h2>${escapeHtml(noticeTitle(item))}</h2>
    <p class="notice-source">${escapeHtml(`${item.provider} · ${item.model} · ${item.device}`)}</p>
    ${item.kind === 'estimated' ? '<p class="notice-source">O horário de reset informado passou, sem confirmação.</p>' : ''}
    <p class="notice-times"><span>Avisado em ${time(item.at)}</span>${item.resetAt ? `<span>Reset informado ${time(item.resetAt)}</span>` : ''}</p>
    ${item.unread ? `<form action="/agent/read${scope}" method="post"><input type="hidden" name="id" value="${item.id}"><button class="secondary">Marcar como lido</button></form>` : '<p class="notice-read">Lido</p>'}
  </li>`;
}

export function noticeList(items: Notice[], scope: string) {
  return `<ul class="ai-notices" role="list" aria-label="Avisos de limite" data-notice-list>${items.map(item => noticeCard(item, scope)).join('')
    || '<li class="notice-empty" data-notice-empty>Nenhum retorno de limite informado.</li>'}</ul>`;
}

export function notificationsPage(view: {
  account: string; preferences: NoticePreferences; push: { enabled: boolean; key: string };
  devices: { id: string; label: string; created_at: Date }[]; saved: boolean;
  feed: { comments: boolean; reactions: boolean; follows: boolean; mentions: boolean };
}) {
  const check = (name: string, checked: boolean, title: string, detail: string) =>
    `<label class="discovery"><input type="checkbox" name="${name}" value="1"${checked ? ' checked' : ''}> ${title}</label><p><small>${detail}</small></p>`;
  return page('Notificações', `<main id="main-content" class="access-panel settings" tabindex="-1">
    <header>${brand}<nav class="header-links" aria-label="Navegação"><a href="/settings">Voltar às configurações</a><a href="/notices">Avisos de limites</a></nav></header>
    <h1>Notificações</h1>
    <form method="post" action="/settings/notifications">
      <fieldset><legend>Tipos de aviso</legend>
        ${check('restored', view.preferences.restored, 'Alertar quando o limite voltar', 'O retorno confirmado sempre aparece na sala. Desligar só silencia o alerta.')}
        ${check('estimated', view.preferences.estimated, 'Lembrete estimado no horário de reset', 'Só quando a ferramenta informar o horário. Aparece como Estimado e não afirma que o limite voltou.')}
      </fieldset>
      <button>Salvar notificações</button>
      ${view.saved ? '<span role="status">Preferências salvas.</span>' : ''}
    </form>
    <form method="post" action="/settings/notifications/feed">
      <fieldset><legend>Avisos do Feed</legend>
        ${check('comments', view.feed.comments, 'Comentários e respostas', 'Quando comentam na sua publicação ou respondem ao seu comentário.')}
        ${check('reactions', view.feed.reactions, 'Curtidas e reações', 'Um aviso por pessoa e publicação.')}
        ${check('follows', view.feed.follows, 'Novos seguidores', 'Quando alguém começa a seguir você.')}
        ${check('mentions', view.feed.mentions, 'Menções', 'Quando escrevem @seu-usuario. Só chega se você ativou “Aparecer na busca por nome, nas listas de seguidores e receber menções no Feed” em Privacidade.')}
      </fieldset>
      <button>Salvar avisos do Feed</button>
    </form>
    <p><a href="/posts/notifications">Ver avisos do Feed</a></p>
    <section aria-labelledby="browser-title">
      <h2 id="browser-title">Neste navegador</h2>
      <p>Alerta com texto fixo, sem provedor, modelo ou conversa. Vale com a aba de Chats de IA aberta.</p>
      <button type="button" class="secondary" data-notify>Ativar notificações neste aparelho</button>
      <p role="status" data-permission></p>
    </section>
    <section aria-labelledby="push-title">
      <h2 id="push-title">Com a página fechada (Web Push)</h2>
      ${view.push.enabled ? `<p>O aviso passa pelo serviço de push do seu navegador (Google, Mozilla, Microsoft ou Apple) sem conteúdo. Sair da conta interrompe o envio.</p>
      <button type="button" class="secondary" data-push="${view.push.key}">Ativar push neste aparelho</button>
      <p role="status" data-push-status></p>`
      : '<p>Desligado neste servidor. O dono do servidor liga com a variável TALKBYTE_WEB_PUSH=1.</p>'}
      ${view.devices.length ? `<h3>Aparelhos inscritos</h3><ul>${view.devices.map(item => `<li>${escapeHtml(item.label)} · desde ${escapeHtml(dateFormatter.format(item.created_at))}
        <form method="post" action="/settings/push/remove"><input type="hidden" name="id" value="${item.id}"><button class="secondary">Revogar</button></form></li>`).join('')}</ul>` : ''}
    </section>
    <span hidden data-account="${view.account}"></span>
  </main>`, '/limits.js');
}
