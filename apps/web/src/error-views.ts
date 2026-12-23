import { brand, escapeHtml, page } from './views.ts';

// Erro visto por quem navega (GET que aceita HTML). Visitante recebe a mesma tela em qualquer endereço protegido ou
// inexistente: a resposta não diz quais rotas existem.
export function errorPage(status: 401 | 404, message: string) {
  const [title, detail, href, link] = status === 401
    ? ['Entre para continuar.', 'Esta página só aparece para quem está conectado, ou o endereço não existe.', '/login', 'Ir para o login']
    : ['Página não encontrada', message === 'Página não encontrada.' ? '' : message, '/', 'Voltar ao início'];
  return page(title.replace(/\.$/, ''), `<main id="main-content" class="access-panel" tabindex="-1">
    <header>${brand}</header>
    <h1>${title}</h1>${detail ? `<p>${escapeHtml(detail)}</p>` : ''}
    <p><a href="${href}">${link}</a></p></main>`);
}
