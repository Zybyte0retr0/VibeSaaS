// Separadores de dia das conversas ("Hoje", "Ontem", "12 de dezembro de 2026"), no mesmo fuso das datas do app.
// O public/live.js tem a mesma regra entre os marcadores "dias" (tests/day-separators.test.ts confere os dois).
const keyFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
const longFormat = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });

export const dayKey = (at: Date) => keyFormat.format(at);

export function dayLabel(key: string, now = new Date()) {
  const today = dayKey(now);
  if (key === today) return 'Hoje';
  if (key === new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10)) return 'Ontem';
  return longFormat.format(new Date(key + 'T12:00:00Z'));
}

export const daySeparator = (key: string, now = new Date(), root = false) =>
  `<div class="day-separator" data-day="${key}"${root ? ' data-root' : ''}>${dayLabel(key, now)}</div>`;

// Um separador antes da primeira mensagem de cada dia. O dia só avança: os ids seguem a ordem de envio, e uma data gravada
// instantes antes da meia-noite por quem esperou a vez não repete o dia anterior no meio do seguinte.
export function withDays<T extends { created_at: Date }>(items: T[], article: (item: T) => string, now = new Date()) {
  let last = '';
  return items.map(item => {
    const key = dayKey(item.created_at);
    if (key <= last) return article(item);
    last = key;
    return daySeparator(key, now) + article(item);
  }).join('');
}
