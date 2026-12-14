{
const cards = document.querySelector('[data-approvals]');
const feedback = document.querySelector('[data-decision]');
let displayed = '';
let deciding = false;
let retired = false;
let revision = 0;
let timer;
function offline() {
  for (const button of cards.querySelectorAll('button')) button.disabled = !navigator.onLine;
}
window.addEventListener('offline', offline);
window.addEventListener('online', offline);
async function decide(card, choice) {
  if (retired || deciding || !navigator.onLine) return;
  deciding = true;
  revision++;
  cards.replaceChildren();
  displayed = '';
  try {
    const response = await fetch(cards.dataset.approvalsDecide+cards.dataset.approvals, {
      method:'POST', body:new URLSearchParams({id:card.id,attempt:card.attempt,choice,...(card.chat ? {chat:card.chat} : {})}),
      redirect:'error', signal:AbortSignal.timeout(5000)
    });
    const result = await response.json();
    if (retired) return;
    if (!['allow','deny'].includes(result.decision)) throw new Error();
    const label = result.decision === 'allow' ? 'Permitido' : 'Recusado';
    feedback.textContent = result.accepted ? label : 'Já decidido. '+label;
  } catch {
    if (!retired) feedback.textContent = 'Resultado incerto. Confira o estado antes de continuar.';
  } finally { deciding = false; }
}
function draw(card) {
  const box = document.createElement('article');
  box.className = 'ai-chat';
  const title = document.createElement('h2');
  title.textContent = card.summary+' · '+card.scope;
  const target = document.createElement('p');
  target.textContent = [card.name,card.adapter,card.model,...(card.folder ? ['Pasta '+card.folder] : []),card.attempt.slice(0,8)].join(' · ');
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
    const current = revision;
    const response = await fetch(cards.dataset.approvalsList+cards.dataset.approvals, {
      cache:'no-store',redirect:'error',signal:AbortSignal.timeout(4000)
    });
    if (!response.ok) throw new Error();
    const list = await response.json();
    if (retired || revision !== current) return;
    const ids = list.map(card=>card.id).join(',');
    if (!deciding && displayed !== ids) {
      feedback.textContent = list.length ? '' : 'Pedido encerrado.';
      cards.replaceChildren(...list.map(draw));
      displayed = ids;
      offline();
    }
  } catch {
    cards.replaceChildren();
    displayed = '';
  } finally { if (!retired) timer = setTimeout(refresh,1500); }
}
void refresh();
window.addEventListener('pagehide', () => {
  retired = true;
  clearTimeout(timer);
  cards.replaceChildren();
  feedback.textContent = '';
});
}
