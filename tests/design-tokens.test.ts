import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../apps/web/public/style.css', import.meta.url), 'utf8');
const skills = readFileSync(new URL('../apps/web/src/skill-views.ts', import.meta.url), 'utf8');
const posts = readFileSync(new URL('../apps/web/src/post-views.ts', import.meta.url), 'utf8');
const communities = readFileSync(new URL('../apps/web/src/community-views.ts', import.meta.url), 'utf8');

test('design system: escalas definidas e tamanhos fora delas não voltam', () => {
  for (const token of ['--fs-xs', '--fs-2xl', '--space-1', '--space-8', '--radius-sm', '--radius-lg', '--radius-pill', '--control-h', '--control-h-sm']) {
    assert.match(css, new RegExp(`${token}:`), token);
  }
  const sizes = [...css.matchAll(/font-size: ([^;}]+)/g)].map(match => match[1]);
  const loose = sizes.filter(size => /^[\d.]+rem$/.test(size));
  assert.deepEqual(loose, []);
  assert.ok(!/@media \(max-width: \d+px\)/.test(css), 'breakpoints em rem');
  assert.ok(!/font-weight: (550|650|750)/.test(css));
});

test('design system: cabeçalhos marcam a página atual e a marca não quebra', () => {
  for (const source of [skills, posts, communities]) assert.match(source, /aria-current="page"/);
  assert.match(css, /\.brand \{ white-space: nowrap; \}/);
});
