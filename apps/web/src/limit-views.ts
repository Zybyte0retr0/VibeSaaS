import { escapeHtml, page } from './views.ts';

// Resposta 429 de um envio: nada do que foi digitado se perde. O formulário reenvia os mesmos campos para a mesma rota, que
// confere tudo de novo (sessão, acesso e taxa). Textos e valores sempre escapados.
export function slowDownPage(wait: number, action: string, fields: URLSearchParams, back: string) {
  const hidden = [...fields].filter(([name]) => name !== 'body')
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`).join('');
  const body = fields.get('body');
  return page('Aguarde um pouco', `<main id="main-content" tabindex="-1" class="access-panel settings">
    <h1>Aguarde um pouco</h1>
    <p role="alert">Muitos envios seguidos. Nada foi gravado. Tente de novo em ${wait} s.</p>
    <form method="post" action="${escapeHtml(action)}">${hidden}
      ${body === null ? '' : `<label>Seu texto<textarea name="body" rows="6" maxlength="2000" required>\n${escapeHtml(body)}</textarea></label>`}
      <button>Tentar de novo</button>
    </form>
    <p><a href="${escapeHtml(back)}">Voltar sem enviar</a></p>
  </main>`);
}
