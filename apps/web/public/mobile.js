{
function readLinkCode() {
  const fragment = location.hash.slice(1);
  if (fragment) history.replaceState(null, '', location.pathname + location.search);
  const redeem = document.querySelector('#redeem');
  if (redeem && /^[A-F0-9]{24}$/.test(fragment)) {
    redeem.open = true;
    redeem.querySelector('[name=code]').value = fragment;
    redeem.querySelector('[name=label]').focus();
}
}
window.addEventListener('hashchange', readLinkCode);
readLinkCode();
const panel = document.querySelector('[data-code-expiry]');
if (panel) {
  const tick = () => {
    const left = Math.ceil((Number(panel.dataset.codeExpiry) - Date.now()) / 1000);
    if (left <= 0) panel.textContent = 'Código expirado. Gere outro em Dispositivos.';
    else {
      panel.querySelector('time').textContent = 'Expira em ' + left + ' s';
      setTimeout(tick, 1000);
    }
  };
  tick();
  window.addEventListener('pagehide', () => panel.replaceChildren());
}
function offline() {
  for (const button of document.querySelectorAll('.mobile button')) button.disabled = !navigator.onLine;
}
window.addEventListener('offline', offline);
window.addEventListener('online', offline);
document.addEventListener('submit', event => { if (!navigator.onLine) event.preventDefault(); });
offline();

const cards = document.querySelector('[data-approvals]');
const feedback = document.querySelector('[data-decision]');
let displayed = '';
let deciding = false;
async function decide(card, choice) {
  if (deciding || !navigator.onLine) return;
  deciding = true;
  cards.replaceChildren();
  displayed = '';
  try {
    const response = await fetch('/mobile/decide'+cards.dataset.approvals, {
      method:'POST', body:new URLSearchParams({id:card.id,attempt:card.attempt,choice}),
      redirect:'error', signal:AbortSignal.timeout(5000)
    });
    const result = await response.json();
    const label = result.decision === 'allow' ? 'Permitido' : 'Recusado';
    feedback.textContent = result.accepted ? label : 'Já decidido. '+label;
  } catch {
    feedback.textContent = 'Resultado incerto. Confira o estado antes de continuar.';
  } finally { deciding = false; }
}
function draw(card) {
  const box = document.createElement('article');
  box.className = 'ai-chat';
  const title = document.createElement('h2');
  title.textContent = card.summary+' · '+card.scope;
  const target = document.createElement('p');
  target.textContent = [card.name,card.adapter,card.model,card.attempt.slice(0,8)].join(' · ');
  box.append(title,target);
  for (const [choice,label] of [['allow','Permitir'],['deny','Recusar']]) {
    const button = document.createElement('button');
    button.textContent = label;
    button.addEventListener('click',()=>decide(card,choice));
    box.append(button);
  }
  return box;
}
async function refresh() {
  try {
    if (!navigator.onLine || document.hidden || deciding) return;
    const response = await fetch('/mobile/approvals'+cards.dataset.approvals, {
      cache:'no-store',redirect:'error',signal:AbortSignal.timeout(4000)
    });
    if (!response.ok) throw new Error();
    const list = await response.json();
    const ids = list.map(card=>card.id).join(',');
    if (!deciding && displayed !== ids) {
      cards.replaceChildren(...list.map(draw));
      displayed = ids;
      offline();
    }
  } catch {
    cards.replaceChildren();
    displayed = '';
  } finally { setTimeout(refresh,1500); }
}
void refresh();
}

window.addEventListener('pagehide', () => {
  for (const field of document.querySelectorAll('textarea[name="prompt"]')) field.value = '';
  document.querySelector('[data-approvals]')?.replaceChildren();
});
