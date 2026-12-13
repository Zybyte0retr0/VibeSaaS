import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../apps/web/public/style.css', import.meta.url), 'utf8');
const root = css.match(/:root\s*\{([^}]+)\}/)![1];

function luminance(hex: string) {
  assert.match(hex, /^#[a-f0-9]{6}$/i);
  const [r,g,b] = hex.slice(1).match(/../g)!.map(pair => {
    const n = parseInt(pair, 16) / 255;
    return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4;
  });
  return .2126*r + .7152*g + .0722*b;
}

function checkPalette(tokens: string) {
  const colors = new Map(Array.from(tokens.matchAll(/--([\w-]+):\s*(#[a-f0-9]+);/gi), m => [m[1],m[2]]));
  if (tokens.includes('--signal: var(--red)')) colors.set('signal', colors.get('red')!);
  function check(fg: string, bg: string, minimum = 4.5) {
    const a = luminance(colors.get(fg)!);
    const b = luminance(colors.get(bg)!);
    const ratio = (Math.max(a,b)+.05) / (Math.min(a,b)+.05);
    assert(ratio >= minimum, fg + ' / ' + bg + ' = ' + ratio);
  }
  for (const bg of ['canvas', 'panel', 'surface', 'raised', 'selected', 'tint']) {
    for (const fg of ['text','muted','link','danger','highlight','success']) check(fg, bg);
    check('control', bg, 3);
    check('signal', bg, 3);
  }
  check('text','hover');
  check('canvas','highlight');
  for (const bg of ['accent','accent-hover']) check('on-accent', bg);
}

test('tema padrão: contraste do texto, controles, avisos, ações e foco', () => {
  checkPalette(root);
  assert.doesNotMatch(css.slice(css.indexOf('* { box-sizing')), /#[0-9a-f]{3,8}\b/i);
  assert.match(css, /:focus-visible \{ outline: 2px solid var\(--highlight\)/);
});

for (const theme of ['light', 'orbit', 'ocean', 'graphite', 'midnight', 'contrast']) {
  test('contraste do tema ' + theme, () => {
    const tokens = css.split('[data-theme="' + theme + '"] {')[1].split('}')[0];
    checkPalette(tokens);
  });
}
