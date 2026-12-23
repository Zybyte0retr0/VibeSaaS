import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { dayKey, dayLabel, withDays } from '../apps/web/src/days.ts';

// Separadores de dia: virada do dia no fuso do app (America/Sao_Paulo, -03:00), virada de mês e de ano e a mesma regra no navegador.
const at = (value: string) => new Date(value);
const now = at('2027-01-01T03:00:01Z'); // 00:00:01 de 1º de janeiro no fuso do app.

test('dias: a virada segue o fuso do app, não o UTC', () => {
  assert.equal(dayKey(at('2026-12-13T02:59:59.999Z')), '2026-12-12');
  assert.equal(dayKey(at('2026-12-13T03:00:00Z')), '2026-12-13');
  assert.equal(dayLabel('2027-01-01', now), 'Hoje');
  assert.equal(dayLabel('2026-12-31', now), 'Ontem');
  assert.equal(dayLabel('2026-12-30', now), '30 de dezembro de 2026');
  assert.equal(dayLabel('2026-12-12', now), '12 de dezembro de 2026');
  assert.equal(dayLabel('2027-01-01', at('2027-01-01T02:59:59Z')), '1 de janeiro de 2027', 'data adiantada mostra a data');
  assert.equal(dayLabel('2027-02-28', at('2027-03-01T12:00:00Z')), 'Ontem');
});

test('dias: um separador por dia, na ordem, sem voltar ao dia anterior', () => {
  const list = ['2026-12-30T12:00:00Z', '2026-12-31T23:00:00Z', '2027-01-01T02:59:59Z', '2027-01-01T03:00:00Z', '2027-01-01T02:59:58Z', '2027-01-01T04:00:00Z']
    .map(value => ({ created_at: at(value) }));
  const html = withDays(list, () => '<article></article>', now);
  assert.deepEqual([...html.matchAll(/data-day="([^"]+)">([^<]+)</g)].map(match => [match[1], match[2]]),
    [['2026-12-30', '30 de dezembro de 2026'], ['2026-12-31', 'Ontem'], ['2027-01-01', 'Hoje']]);
  assert.equal(html.match(/<article>/g)?.length, list.length);
  assert.equal(withDays([], () => '', now), '');
});

test('dias: o navegador (live.js) usa a mesma regra do servidor', () => {
  const live = readFileSync(new URL('../apps/web/public/live.js', import.meta.url), 'utf8');
  const block = live.slice(live.indexOf('// dias:início'), live.indexOf('// dias:fim'));
  const browser = new Function(`${block}\nreturn { dayKey, dayLabel };`)() as { dayKey: typeof dayKey; dayLabel: typeof dayLabel };
  for (let hour = -24 * 45; hour <= 48; hour += 7) {
    const moment = new Date(now.getTime() + hour * 3_600_000 + 1);
    assert.equal(browser.dayKey(moment), dayKey(moment));
    assert.equal(browser.dayLabel(dayKey(moment), now), dayLabel(dayKey(moment), now));
  }
});
