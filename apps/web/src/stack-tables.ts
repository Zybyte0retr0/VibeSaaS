// Tabelas da central de privacidade, da trilha de auditoria e dos poderes do administrador em tela estreita.
// O CSS (style.css, `table[data-stack]`) empilha cada linha como bloco rótulo + valor; para isso cada célula recebe `data-label` com o título
// da coluna. Como `display: block` faz alguns leitores de tela perderem a semântica de tabela, os papéis ARIA ficam explícitos no HTML
// (table, rowgroup, row, columnheader, rowheader, cell). Só texto fixo das próprias telas: nada vindo de pessoas entra no atributo.
const tablePattern = /<table class="privacy-table([^"]*)">([\s\S]*?)<\/table>/g;
const cellPattern = /<(td|th)\b([^>]*)>/g;
const label = (html: string) => html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function stackOne(classes: string, body: string) {
  const head = body.match(/<thead>([\s\S]*?)<\/thead>/)?.[1] ?? '';
  const labels = [...head.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(match => label(match[1]));
  let out = body
    .replace('<thead>', '<thead role="rowgroup">')
    .replace(/<tbody>/g, '<tbody role="rowgroup">');
  // Cada linha reinicia a contagem de colunas; `colspan` avança a contagem e a célula não ganha rótulo.
  out = out.replace(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/g, (_row, attributes: string, cells: string) => {
    let column = 0;
    const isHead = /<th scope="col"/.test(cells);
    const marked = cells.replace(cellPattern, (_cell, tag: string, rest: string) => {
      const span = Number(/\bcolspan="(\d+)"/.exec(rest)?.[1] ?? 1);
      const own = labels[column];
      column += span;
      if (tag === 'th') return `<th${rest} role="${isHead ? 'columnheader' : 'rowheader'}">`;
      return `<td${rest} role="cell"${span === 1 && own ? ` data-label="${own}"` : ''}>`;
    });
    return `<tr${attributes} role="row">${marked}</tr>`;
  });
  return `<table class="privacy-table${classes}" role="table" data-stack>${out}</table>`;
}

export function stackTables(html: string) {
  return html.includes('<table class="privacy-table') ? html.replace(tablePattern, (_all, classes: string, body: string) => stackOne(classes, body)) : html;
}
