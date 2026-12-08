import type { Viewer } from './auth.ts';

export type Channel = { id: string; name: string };
export type Message = { author: string; body: string; created_at: Date };

const entities: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
};
export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => entities[character]);

const brand = '<a class="brand" href="/"><span>&gt;_</span>TalkByte</a>';

function page(title: string, content: string) {
  return `<!doctype html>
  <html lang="pt-BR">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${escapeHtml(title)} · TalkByte</title>
    <link rel="stylesheet" href="/style.css">
  </head>
  <body>${content}</body>
  </html>`;
}

export function authPage(mode: 'login' | 'register', error = '') {
  const register = mode === 'register';
  const title = register ? 'Crie seu workspace' : 'Entre no seu workspace';
  return page(title, `<main class="auth-layout">
    <section class="intro">
      ${brand}
      <div><h1>Seu trabalho.<br><em>Em um só lugar.</em></h1>
      <p>Organize conversas em canais e mantenha as decisões junto do trabalho.</p></div>
    </section>
    <section class="auth-panel">
      <form method="post" action="/${mode}">
        <h2>${title}</h2>
        ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
        ${register ? '<label>Nome<input name="name" autocomplete="name" required maxlength="60"></label>' : ''}
        <label>E-mail<input name="email" type="email" autocomplete="email" required maxlength="254"></label>
        <label>Senha<input name="password" type="password" autocomplete="${register ? 'new-password' : 'current-password'}" required ${register ? 'minlength="12"' : ''} maxlength="128"></label>
        ${register ? '<small>Use pelo menos 12 caracteres.</small>' : ''}
        <button>${register ? 'Criar workspace' : 'Entrar'}</button>
        <a href="/${register ? 'login' : 'register'}">${register ? 'Já tenho uma conta' : 'Criar conta'}</a>
      </form>
    </section>
  </main>`);
}

const dateFormatter = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo'
});

export function workspacePage(viewer: Viewer, channels: Channel[], active: Channel, messages: Message[], error = '') {
  return page(active.name, `<div class="workspace">
    <aside>
      ${brand}
      <div class="workspace-label">${escapeHtml(viewer.workspace_name)}</div>
      <nav aria-label="Canais">
        <h2>Canais</h2>
        ${channels.map(channel => `<a href="/?channel=${channel.id}" ${channel.id === active.id ? 'aria-current="page"' : ''}><span>#</span> ${escapeHtml(channel.name)}</a>`).join('')}
      </nav>
      <form class="channel-form" method="post" action="/channels">
        <label>Novo canal<input name="name" required maxlength="40" placeholder="ex. produto"></label>
        <button aria-label="Criar canal">+</button>
      </form>
      <footer><span>${escapeHtml(viewer.name)}</span><form method="post" action="/logout"><button>Sair</button></form></footer>
    </aside>
    <main class="conversation">
      <header><h1><span>#</span> ${escapeHtml(active.name)}</h1></header>
      ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
      <section class="history" aria-label="Últimas mensagens">
        ${messages.length ? messages.map(message => `<article>
          <div class="avatar" aria-hidden="true">${escapeHtml(Array.from(message.author)[0].toUpperCase())}</div>
          <div class="message"><strong>${escapeHtml(message.author)}</strong>
            <time datetime="${message.created_at.toISOString()}">${dateFormatter.format(message.created_at)}</time>
            <p>${escapeHtml(message.body)}</p>
          </div>
        </article>`).join('') : '<div class="empty"><span aria-hidden="true">#</span><h2>Comece a conversa</h2><p>Envie a primeira mensagem neste canal.</p></div>'}
      </section>
      <form class="composer" id="composer" method="post" action="/messages">
        <input type="hidden" name="channel" value="${active.id}">
        <label>Mensagem<textarea name="body" required maxlength="2000" rows="2" placeholder="Escreva uma mensagem"></textarea></label>
        <button>Enviar</button>
      </form>
    </main>
  </div>`);
}
