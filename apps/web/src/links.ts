// Endereços http(s) em texto de mensagem viram links. Nada é consultado nem pré-visualizado: só marcação.
// A mesma regra roda no navegador (public/live.js, entre os marcadores "links"); tests/message-links.test.ts confere os dois.
// Não vira link: outro esquema, credenciais no endereço, controles ou caracteres invisíveis e de direção, mais de 2048 caracteres.
export type TextPart = { text: string; link: boolean };

const candidate = /(https?:\/\/[^\s<>"']+)/gi;
const hidden = /[\x00-\x1f\x7f-\x9f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;
const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

// Pontuação final fica fora do link; parêntese ou colchete só fica fora quando não tem abertura no próprio endereço.
function trimEnd(url: string) {
  let end = url.length;
  while (end) {
    const last = url[end - 1];
    if ('.,;:!?*`…“”‘’»›。'.includes(last)) end--;
    else if (Object.hasOwn(pairs, last) && url.slice(0, end).split(pairs[last]).length < url.slice(0, end).split(last).length) end--;
    else break;
  }
  return url.slice(0, end);
}

function safe(url: string) {
  if (url.length > 2048 || hidden.test(url)) return false;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function splitLinks(text: string): TextPart[] {
  const parts: TextPart[] = [];
  const add = (value: string, link: boolean) => {
    if (!value) return;
    const previous = parts.at(-1);
    if (!link && previous && !previous.link) previous.text += value;
    else parts.push({ text: value, link });
  };
  for (const [index, part] of text.split(candidate).entries()) {
    if (index % 2 === 0) { add(part, false); continue; }
    const url = trimEnd(part);
    add(url, safe(url));
    add(part.slice(url.length), false);
  }
  return parts;
}

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value: string) => value.replace(/[&<>"']/g, character => entities[character]);
const linked = (text: string) => splitLinks(text).map(part => part.link
  ? `<a href="${escape(part.text)}" target="_blank" rel="noopener noreferrer nofollow">${escape(part.text)}</a>`
  : escape(part.text)).join('');

// HTML de um corpo de mensagem. Dentro de blocos ``` nada vira link, como no navegador.
export function messageHtml(body: string) {
  const fence = /^`{3}[\w+#.-]{0,32}[ \t]*\r?\n[\s\S]*?^`{3}[ \t]*\r?$/gm;
  let html = '';
  let start = 0;
  for (const match of body.matchAll(fence)) {
    html += linked(body.slice(start, match.index)) + escape(match[0]);
    start = match.index + match[0].length;
  }
  return html + linked(body.slice(start));
}
