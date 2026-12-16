// Passkeys (WebAuthn) no navegador, JavaScript nativo e sem inline (CSP). Quatro usos, escolhidos por data-passkey:
//   "login": entrar sem senha; "second": segundo passo do login (depois da senha); "register": criar uma passkey em Configurações;
//   "stepup": passkey no lugar do código do aplicativo ao exportar os dados, agendar a exclusão ou trocar a senha (Configurações).
// O servidor guarda o desafio (uso único, 5 minutos) e confere tudo; aqui só se traduz entre base64url e ArrayBuffer.
(() => {
  const toBuffer = text => {
    const base = text.replace(/-/g, '+').replace(/_/g, '/');
    const bytes = atob(base + '='.repeat((4 - base.length % 4) % 4));
    return Uint8Array.from(bytes, char => char.charCodeAt(0)).buffer;
  };
  const toText = buffer => {
    let out = '';
    for (const byte of new Uint8Array(buffer)) out += String.fromCharCode(byte);
    return btoa(out).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const post = async (path, fields) => {
    const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(fields) });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, data };
  };
  const supported = Boolean(window.PublicKeyCredential && navigator.credentials);
  const messages = {
    NotAllowedError: 'A operação foi cancelada ou demorou demais. Tente de novo.',
    InvalidStateError: 'Este aparelho já tem uma passkey desta conta.',
    SecurityError: 'O navegador recusou a passkey para este endereço.',
    NotSupportedError: 'Este aparelho não oferece passkey com verificação do usuário.'
  };
  const say = (box, text, bad) => {
    const status = box.querySelector('[data-passkey-status]');
    if (!status) return;
    status.textContent = text;
    status.classList.toggle('error', Boolean(bad));
    if (bad) status.setAttribute('role', 'alert'); else status.setAttribute('role', 'status');
  };
  const allow = list => (list || []).map(item => ({ type: 'public-key', id: toBuffer(item.id) }));
  const asset = response => response && response.response;

  async function login(kind, box) {
    const base = kind === 'second' ? '/login/code/passkey' : '/login/passkey';
    const asked = await post(base + '/options', {});
    if (!asked.ok) return say(box, asked.data.error || 'Não foi possível iniciar.', true);
    const o = asked.data;
    const credential = await navigator.credentials.get({ publicKey: { challenge: toBuffer(o.challenge), rpId: o.rpId, timeout: o.timeout,
      userVerification: o.userVerification, allowCredentials: allow(o.allowCredentials) } });
    const r = asset(credential);
    const payload = { id: credential.id, clientDataJSON: toText(r.clientDataJSON), authenticatorData: toText(r.authenticatorData), signature: toText(r.signature),
      userHandle: r.userHandle ? toText(r.userHandle) : '' };
    const done = await post(base + '/verify', { payload: JSON.stringify(payload) });
    if (!done.ok) return say(box, done.data.error || 'A passkey não foi aceita.', true);
    window.location.assign(done.data.redirect || '/');
  }

  async function register(form, box) {
    const fields = Object.fromEntries(new FormData(form));
    const asked = await post('/settings/passkeys/options', fields);
    if (!asked.ok) return say(box, asked.data.error || 'Não foi possível iniciar.', true);
    const o = asked.data;
    const credential = await navigator.credentials.create({ publicKey: { challenge: toBuffer(o.challenge), rp: o.rp, timeout: o.timeout, attestation: 'none',
      user: { id: toBuffer(o.user.id), name: o.user.name, displayName: o.user.displayName }, pubKeyCredParams: o.pubKeyCredParams,
      authenticatorSelection: o.authenticatorSelection, excludeCredentials: allow(o.excludeCredentials) } });
    const r = asset(credential);
    const payload = { clientDataJSON: toText(r.clientDataJSON), attestationObject: toText(r.attestationObject), label: fields.label || '' };
    const done = await post('/settings/passkeys/register', { payload: JSON.stringify(payload) });
    if (!done.ok) return say(box, done.data.error || 'A passkey não foi aceita.', true);
    window.location.assign('/settings?passkey=added#passkeys');
  }

  async function stepup(form, box, button) {
    const code = form.querySelector('[name="code"]');
    const wasRequired = code ? code.required : false;
    if (code) code.required = false;
    const ready = form.reportValidity();
    if (code) code.required = wasRequired;
    if (!ready) return;
    const asked = await post('/settings/stepup/options', {});
    if (!asked.ok) return say(box, asked.data.error || 'Não foi possível iniciar.', true);
    const o = asked.data;
    const credential = await navigator.credentials.get({ publicKey: { challenge: toBuffer(o.challenge), rpId: o.rpId, timeout: o.timeout,
      userVerification: o.userVerification, allowCredentials: allow(o.allowCredentials) } });
    const r = asset(credential);
    const payload = { id: credential.id, clientDataJSON: toText(r.clientDataJSON), authenticatorData: toText(r.authenticatorData), signature: toText(r.signature),
      userHandle: r.userHandle ? toText(r.userHandle) : '', purpose: button.dataset.purpose };
    const done = await post('/settings/stepup/verify', { payload: JSON.stringify(payload) });
    if (!done.ok) return say(box, done.data.error || 'A passkey não foi aceita.', true);
    // A concessão fica no servidor (5 minutos, uma vez); o formulário segue com o campo do código vazio.
    if (code) { code.value = ''; code.required = false; }
    say(box, 'Passkey aceita. Enviando...');
    form.requestSubmit();
  }

  for (const button of document.querySelectorAll('[data-passkey]')) {
    const kind = button.dataset.passkey;
    const form = button.closest('form');
    const box = kind === 'register' || kind === 'stepup' ? form : button.closest('[data-passkey-box]');
    if (!box) continue;
    if (!supported) { say(box, 'Este navegador não oferece passkeys. Use a senha' + (kind === 'register' ? ' e crie a passkey em outro navegador.' : kind === 'stepup' ? ' e o código do aplicativo.' : '.')); continue; }
    button.hidden = false;
    const run = async () => {
      if (kind === 'register' && !form.reportValidity()) return;
      button.disabled = true;
      say(box, 'Aguardando o aparelho (PIN, biometria ou chave de segurança)...');
      try {
        if (kind === 'register') await register(form, box); else if (kind === 'stepup') await stepup(form, box, button); else await login(kind, box);
      } catch (error) {
        say(box, messages[error && error.name] || 'Não foi possível concluir a passkey.', true);
      } finally { button.disabled = false; }
    };
    button.addEventListener('click', run);
    if (kind === 'register') form.addEventListener('submit', event => { event.preventDefault(); run(); });
  }
})();
