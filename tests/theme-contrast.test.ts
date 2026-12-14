import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { themes } from '../apps/web/src/themes.ts';

const css = readFileSync(new URL('../apps/web/public/style.css', import.meta.url), 'utf8');
const appearance = readFileSync(new URL('../apps/web/public/appearance.js', import.meta.url), 'utf8');

function tokens(theme: string) {
  const selector = theme === 'classic' ? ':root {' : '[data-theme="' + theme + '"] {';
  const body = css.split(selector)[1]?.split('}')[0];
  assert(body, 'bloco do tema ' + theme);
  const colors = new Map(Array.from(body.matchAll(/--([\w-]+):\s*(#[a-f0-9]{6});/gi), match => [match[1], match[2]]));
  if (body.includes('--signal: var(--red)')) colors.set('signal', colors.get('red')!);
  return colors;
}
function luminance(hex: string) {
  const [r, g, b] = hex.slice(1).match(/../g)!.map(pair => {
    const n = parseInt(pair, 16) / 255;
    return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
}
export const ratio = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + .05) / (y + .05);
};

const concrete = Object.keys(themes).filter(id => id !== 'system');
const surfaces = ['canvas', 'panel', 'surface', 'raised', 'selected', 'tint'];

for (const id of concrete) {
  test('contraste WCAG do tema ' + id, () => {
    const colors = tokens(id);
    const failures: string[] = [];
    const need = (fg: string, bg: string, minimum: number) => {
      const value = ratio(colors.get(fg)!, colors.get(bg)!);
      if (value < minimum) failures.push(`${fg}/${bg} ${value.toFixed(2)} < ${minimum}`);
    };
    for (const bg of surfaces) {
      for (const fg of ['text', 'muted', 'link', 'danger', 'success']) need(fg, bg, 4.5);
      // destaque (texto e ícones de realce) e foco
      need('highlight', bg, 4.5);
      need('control', bg, 3);
      need('signal', bg, 3);
    }
    // Botões ficam sobre canvas, painel e superfície; a borda do botão precisa de 3:1 nesses fundos.
    for (const bg of ['canvas', 'panel', 'surface']) need('accent', bg, 3);
    need('text', 'hover', 4.5);
    need('muted', 'hover', 3);
    need('on-accent', 'accent', 4.5);
    need('on-accent', 'accent-hover', 4.5);
    need('canvas', 'highlight', 4.5);
    assert.deepEqual(failures, []);
  });
}

test('o canvas de themes.ts, usado no theme-color e no manifesto, é o do CSS', () => {
  for (const id of concrete) assert.equal(tokens(id).get('canvas')!.toUpperCase(), themes[id as keyof typeof themes].canvas);
  assert.equal(themes.terminal.canvas, '#000000');
});

test('o tema Terminal usa a paleta do TalkByte e fonte monoespaçada', () => {
  const colors = tokens('terminal');
  assert.equal(colors.get('canvas'), '#000000');
  assert.equal(colors.get('highlight'), '#FFD400');
  assert.match(css, /:root\[data-theme="terminal"\][^{]*\{ font-family: var\(--mono\); \}/);
});

test('appearance.js só aceita os temas e opções conhecidos', () => {
  assert.match(appearance, /Object\.hasOwn\(canvases, stored\.theme\)/);
  assert.match(appearance, /size: \['default', 'large', 'larger'\]/);
  assert.match(appearance, /density: \['comfortable', 'compact'\]/);
  assert.match(appearance, /motion: \['system', 'reduce'\]/);
  assert.match(css, /:root\[data-size="larger"\]/);
  assert.match(css, /\[data-density="compact"\]/);
  assert.match(css, /\[data-motion="reduce"\]/);
});

test('o foco usa a cor de destaque com 3:1 ou mais contra cada fundo', () => {
  assert.match(css, /:focus-visible \{ outline: 2px solid var\(--highlight\)/);
  for (const id of concrete) {
    const colors = tokens(id);
    for (const bg of surfaces) assert(ratio(colors.get('highlight')!, colors.get(bg)!) >= 3, id + ' ' + bg);
  }
});

test('selo da logo Cezbyte (fundo creme opaco para as elipses e o texto pretos): borda do tema 3:1 e texto da assinatura 4,5:1 em todos os temas', () => {
  assert.match(css, /\.seal \{[^}]*background: var\(--seal\)/);
  assert.match(css, /--seal: #FFFBF0;/);
  for (const id of concrete) {
    const colors = tokens(id);
    assert(ratio(colors.get('control')!, colors.get('canvas')!) >= 3, id + ' borda');
    assert(ratio(colors.get('muted')!, colors.get('canvas')!) >= 4.5, id + ' texto');
  }
});
