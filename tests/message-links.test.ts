import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { messageHtml, splitLinks } from '../apps/web/src/links.ts';

const links = (text: string) => splitLinks(text).filter(part => part.link).map(part => part.text);
const long = 'https://example.test/' + 'a'.repeat(2100);
const corpus: [string, string[]][] = [
  ['veja https://example.test/guia.', ['https://example.test/guia']],
  ['(ver http://example.test/pr?id=2&x=1).', ['http://example.test/pr?id=2&x=1']],
  ['https://pt.wikipedia.test/wiki/Python_(linguagem), ok?', ['https://pt.wikipedia.test/wiki/Python_(linguagem)']],
  ['HTTPS://Example.test/A e “https://example.test/b”', ['HTTPS://Example.test/A', 'https://example.test/b']],
  ['https://medium.test/@pessoa!', ['https://medium.test/@pessoa']],
  ['javascript:alert(1) data:text/html,x vbscript:x file:///etc ftp://example.test //example.test www.example.test', []],
  ['<a href="https://example.test">x</a>', ['https://example.test']],
  ['https://example.test"onmouseover="alert(1)', ['https://example.test']],
  ['https://example.test/\u202Egpj.exe e https://exa\u200Bmple.test e https://example.test/\u2066x', []],
  ['https://usuario:segredo@example.test/ https://usuario@example.test', []],
  ['http:// https://. https://[', []],
  [long, []],
  ['sem endereço', []]
];

test('links: só http e https, sem credenciais, invisíveis ou endereços enormes; pontuação fora', () => {
  for (const [text, expected] of corpus) {
    assert.deepEqual(links(text), expected, JSON.stringify(text.slice(0, 80)));
    assert.equal(splitLinks(text).map(part => part.text).join(''), text, 'nenhum caractere se perde');
  }
});

test('links: o navegador (live.js) usa a mesma regra do servidor', () => {
  const live = readFileSync(new URL('../apps/web/public/live.js', import.meta.url), 'utf8');
  const block = live.slice(live.indexOf('// links:início'), live.indexOf('// links:fim'));
  const browser = new Function(`${block}\nreturn splitLinks;`)() as typeof splitLinks;
  for (const [text] of corpus) assert.deepEqual(browser(text), splitLinks(text), JSON.stringify(text.slice(0, 80)));
});

test('links: HTML escapado, atributos seguros e nada dentro de bloco de código', () => {
  const html = messageHtml('<img src=x onerror=1> https://example.test/?a=1&b=<2');
  assert.equal(html, '&lt;img src=x onerror=1&gt; <a href="https://example.test/?a=1&amp;b=" target="_blank" rel="noopener noreferrer nofollow">https://example.test/?a=1&amp;b=</a>&lt;2');
  const fenced = messageHtml('antes https://a.test\n```js\nfetch("https://b.test")\n```\ndepois https://c.test');
  assert.equal(fenced.match(/<a /g)?.length, 2);
  assert.doesNotMatch(fenced, /href="https:\/\/b\.test/);
});
