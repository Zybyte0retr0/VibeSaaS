"""After npm run build: LGPD fase 6 em Chromium a 1280 e 390 px: passkeys (autenticador virtual do DevTools), integridade da trilha e revogação emergencial.

Banco PGlite temporário, contas sintéticas, nenhuma requisição externa. Defina SHOTS para salvar capturas.
Rode com: python tests/browser/csp_guard.py tests/browser/lgpd6.py
Origem http://localhost:PORT (rpId "localhost"). Registro e login com passkey são REAIS: o navegador chama navigator.credentials contra o autenticador virtual
(WebAuthn.addVirtualAuthenticator, CTAP2, interno, com verificação do usuário), e o servidor confere a assinatura de verdade.
"""
import os
import re
import shutil
import subprocess
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from signup import after_signup
from auth_forms import ROOT

SHOTS = os.environ.get("SHOTS")
PASSWORD = "synthetic-lgpd6-form"
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { totpCode } from './dist/apps/web/src/two-factor.js';
import { createInterface } from 'node:readline';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
let saved;
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
createInterface({ input: process.stdin }).on('line', async line => {
  const [command, arg] = line.split(' ');
  if (command === 'CODE') {
    const { id } = await one('SELECT id FROM account WHERE email = $1', [arg]);
    await db.query('UPDATE account_totp SET last_step = 0 WHERE account_id = $1', [id]);
    const { secret } = await one('SELECT secret FROM account_totp WHERE account_id = $1', [id]);
    console.log(totpCode(db.secrets.open(secret, 'totp:' + id)));
  }
  if (command === 'ID') console.log((await one('SELECT id FROM account WHERE email = $1', [arg])).id);
  if (command === 'OFFICER') {
    const { id } = await one('SELECT id FROM account WHERE email = $1', [arg]);
    process.env.TALKBYTE_PRIVACY_OFFICERS = [process.env.TALKBYTE_PRIVACY_OFFICERS, id].filter(Boolean).join(',');
    // Acesso privilegiado exige sessão aberta com fator forte (privileged.ts), como em tests/strong-session.ts.
    await db.query("UPDATE session SET auth_method = 'totp' WHERE account_id = $1", [id]);
    console.log('ok');
  }
  if (command === 'TAMPER' || command === 'RESTORE') {
    await db.transaction(async tx => {
      await tx.query('ALTER TABLE audit_event DISABLE TRIGGER audit_event_immutable');
      if (command === 'TAMPER') {
        saved = await tx.query("SELECT chain_seq, result FROM audit_event WHERE chain_seq = (SELECT min(chain_seq) + 1 FROM audit_event)").then(r => r.rows[0]);
        await tx.query("UPDATE audit_event SET result = CASE WHEN result = 'failed' THEN 'denied' ELSE 'failed' END WHERE chain_seq = $1", [saved.chain_seq]);
      } else await tx.query('UPDATE audit_event SET result = $2 WHERE chain_seq = $1', [saved.chain_seq, saved.result]);
      await tx.query('ALTER TABLE audit_event ENABLE TRIGGER audit_event_immutable');
    });
    console.log('ok');
  }
  if (command === 'PASSKEYS') console.log((await one('SELECT count(*)::int AS n FROM account_passkey')).n);
});
"""

BROKEN = """() => {
  const broken = [];
  for (const cell of document.querySelectorAll('main h1, main h2, main h3, main p, main dd, main dt, main li, main label, main legend, main button, main a, main strong, main small, .privacy-table th, .privacy-table td, .privacy-table caption')) {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of node.textContent.matchAll(/[^\\s-]+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
        const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)));
        if (lines.size > 1) broken.push(match[0]);
      }
    }
  }
  return [...new Set(broken)];
}"""


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def checks(page):
    # Quebra depois de hífen ("e-mail") é quebra permitida entre partes: cada parte é medida separada. Hash e id longos quebram por design.
    broken = [word for word in page.evaluate(BROKEN) if not re.fullmatch(r"[0-9a-f-]{20,}", word)]
    assert not broken, f"palavra quebrada no meio em {page.url}: {broken}"
    wide = page.evaluate("() => [...document.querySelectorAll('main *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 4).map(e => e.tagName + '.' + e.className + ':' + e.textContent.slice(0, 40))")
    if not page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"):
        shot(page, 'overflow-debug')
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), f"rolagem horizontal em {page.url} a {page.viewport_size['width']} px: {wide}"


def say(app, line):
    app.stdin.write(line + "\n")
    app.stdin.flush()
    return app.stdout.readline().strip()


def new_page(browser, origin, width, external):
    context = browser.new_context(viewport={"width": width, "height": 900 if width > 600 else 844}, accept_downloads=True)
    page = context.new_page()
    page.on("request", lambda request: external.append(request.url) if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    return page


def authenticator(page):
    cdp = page.context.new_cdp_session(page)
    cdp.send("WebAuthn.enable")
    cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {"protocol": "ctap2", "transport": "internal", "hasResidentKey": True,
             "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True}})
    return cdp


def register(browser, origin, name, email, width, external):
    page = new_page(browser, origin, width, external)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(PASSWORD)
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    page.get_by_label("Declaro ter pelo menos 18 anos de idade.").check()
    with page.expect_response(lambda r: r.url == origin + "/register" and r.request.method == "POST"):
        page.get_by_role("button", name="Criar workspace", exact=True).click()
    after_signup(page, origin)
    return page


def password_login(page, origin, email, expect_path):
    page.context.clear_cookies()
    page.goto(origin + "/login")
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(PASSWORD)
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    with page.expect_response(lambda r: r.url == origin + "/login" and r.request.method == "POST") as event:
        page.get_by_role("button", name="Entrar", exact=True).click()
    assert event.value.headers.get("location") == expect_path, event.value.headers.get("location")


def enable_2fa(page, app, origin, email):
    page.goto(origin + "/settings")
    start = page.locator('form[action="/settings/2fa/start"]')
    start.get_by_label("Senha atual").fill(PASSWORD)
    with page.expect_response(lambda r: "/settings/2fa/start" in r.url):
        start.get_by_role("button").click()
    confirm = page.locator('form[action="/settings/2fa/confirm"]')
    confirm.get_by_label(re.compile("Código de 6 dígitos")).fill(say(app, f"CODE {email}"))
    with page.expect_response(lambda r: "/settings/2fa/confirm" in r.url):
        confirm.get_by_role("button").click()
    expect(page.get_by_text("Verificação em duas etapas ativada.").first).to_be_visible()


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://localhost:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        for width, label in ((1280, "1280"), (390, "390")):
            email = f"ana{label}@example.test"
            ana = register(browser, origin, f"Ana {label}", email, width, external)
            authenticator(ana)

            # Configurações > Segurança > Passkeys: criação real com o autenticador virtual.
            ana.goto(origin + "/settings#passkeys")
            expect(ana.get_by_role("heading", name="Passkeys")).to_be_visible()
            expect(ana.get_by_role("button", name="Criar passkey")).to_be_visible()
            expect(ana.get_by_text("Nenhuma passkey cadastrada.")).to_be_visible()
            checks(ana)
            shot(ana, f"lgpd6-{label}-passkeys-vazio")
            form = ana.locator("form[data-passkey-register]")
            form.get_by_label(re.compile("^Nome da passkey")).fill(f"Notebook {label}")
            form.get_by_label("Senha atual").fill("senha-errada-errada")
            form.get_by_role("button", name="Criar passkey").click()
            expect(form.locator("[data-passkey-status]")).to_contain_text("Senha incorreta.")
            checks(ana)
            shot(ana, f"lgpd6-{label}-passkeys-senha-errada")
            form.get_by_label("Senha atual").fill(PASSWORD)
            form.get_by_role("button", name="Criar passkey").click()
            try:
                ana.wait_for_url(re.compile(r"/settings\?passkey=added"), timeout=8000)
            except Exception:
                raise AssertionError("passkey não criada: " + form.locator("[data-passkey-status]").inner_text())
            expect(ana.get_by_text("Passkey criada.").first).to_be_visible()
            expect(ana.get_by_text(f"Notebook {label}").first).to_be_visible()
            assert say(app, "PASSKEYS") == "1"
            checks(ana)
            shot(ana, f"lgpd6-{label}-passkey-criada")

            # Login com passkey, sem senha: o navegador assina o desafio e o servidor confere.
            ana.context.clear_cookies()
            ana.goto(origin + "/login")
            expect(ana.get_by_role("button", name="Entrar com passkey")).to_be_visible()
            checks(ana)
            shot(ana, f"lgpd6-{label}-login-com-passkey")
            ana.get_by_role("button", name="Entrar com passkey").click()
            ana.wait_for_url(origin + "/")
            ana.goto(origin + "/settings")
            expect(ana.get_by_role("heading", name="Configurações")).to_be_visible()

            # Com 2FA ativa: a passkey é alternativa ao código no segundo passo.
            enable_2fa(ana, app, origin, email)
            password_login(ana, origin, email, "/login/code")
            expect(ana.get_by_role("button", name="Usar passkey")).to_be_visible()
            checks(ana)
            shot(ana, f"lgpd6-{label}-segundo-passo")
            ana.get_by_role("button", name="Usar passkey").click()
            ana.wait_for_url(origin + "/")

            # Remover a passkey: senha e código.
            ana.goto(origin + "/settings#passkeys")
            remove = ana.locator('form[action="/settings/passkeys/remove"]')
            remove.get_by_label("Senha atual").fill(PASSWORD)
            remove.get_by_label(re.compile("^Código do aplicativo")).fill(say(app, f"CODE {email}"))
            with ana.expect_response(lambda r: "/settings/passkeys/remove" in r.url) as event:
                remove.get_by_role("button", name="Remover passkey").click()
            assert event.value.status == 200
            expect(ana.get_by_text("Passkey removida.").first).to_be_visible()
            checks(ana)
            shot(ana, f"lgpd6-{label}-passkey-removida")

            # Responsável de privacidade: integridade da trilha e revogação emergencial.
            dan = register(browser, origin, f"Dan {label}", f"dan{label}@example.test", width, external)
            enable_2fa(dan, app, origin, f"dan{label}@example.test")
            assert say(app, f"OFFICER dan{label}@example.test") == "ok"
            dan.goto(origin + "/settings/privacy")
            expect(dan.get_by_role("link", name="Integridade da trilha")).to_be_visible()
            checks(dan)
            shot(dan, f"lgpd6-{label}-central-responsavel")
            dan.get_by_role("link", name="Integridade da trilha").click()
            dan.get_by_role("button", name="Verificar a cadeia agora").click()
            expect(dan.get_by_text("Cadeia íntegra.")).to_be_visible()
            checks(dan)
            shot(dan, f"lgpd6-{label}-cadeia-integra")
            assert say(app, "TAMPER") == "ok"
            dan.get_by_role("button", name="Verificar a cadeia agora").click()
            expect(dan.get_by_text("Cadeia quebrada.")).to_be_visible()
            expect(dan.get_by_text(re.compile("evento alterado"))).to_be_visible()
            checks(dan)
            shot(dan, f"lgpd6-{label}-cadeia-quebrada")
            assert say(app, "RESTORE") == "ok"

            dan.goto(origin + "/settings/privacy/emergency")
            expect(dan.get_by_role("heading", name="Revogação emergencial")).to_be_visible()
            checks(dan)
            shot(dan, f"lgpd6-{label}-emergencia")
            account = say(app, f"ID {email}")
            dan.get_by_label(re.compile("^Id da conta")).fill(account)
            dan.get_by_label("Frase de confirmação").fill("REVOGAR " + account[:8])
            dan.get_by_label("Sua senha atual").fill(PASSWORD)
            dan.get_by_label(re.compile("^Código da sua verificação")).fill(say(app, f"CODE dan{label}@example.test"))
            checks(dan)
            shot(dan, f"lgpd6-{label}-emergencia-preenchida")
            dan.get_by_role("button", name="Revogar agora").click()
            expect(dan.get_by_text("Revogação concluída")).to_be_visible()
            checks(dan)
            shot(dan, f"lgpd6-{label}-emergencia-concluida")
            ana.goto(origin + "/settings")
            expect(ana.get_by_text("Entre para continuar.")).to_be_visible()

        assert not external, f"requisições externas: {external}"
        print("lgpd6: ok em 1280 e 390 px")
    finally:
        app.stdin.close()
        app.terminate()
