"""After npm run build: responsável de privacidade com passkey (migração 1053) em Chromium a 1280 e 390 px.

Banco PGlite temporário, contas sintéticas, nenhuma requisição externa. Defina SHOTS para salvar capturas.
Rode com: python tests/browser/csp_guard.py tests/browser/officer_passkey.py
Mostra: a página 403 de conta sem fator, a de sessão aberta só com senha e a revogação emergencial confirmada por passkey (autenticador virtual do DevTools).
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
PASSWORD = "synthetic-officer-form"
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { createInterface } from 'node:readline';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
createInterface({ input: process.stdin }).on('line', async line => {
  const [command, arg] = line.split(' ');
  if (command === 'ID') console.log((await one('SELECT id FROM account WHERE email = $1', [arg])).id);
  if (command === 'OFFICER') {
    const { id } = await one('SELECT id FROM account WHERE email = $1', [arg]);
    process.env.TALKBYTE_PRIVACY_OFFICERS = [process.env.TALKBYTE_PRIVACY_OFFICERS, id].filter(Boolean).join(',');
    console.log('ok');
  }
  if (command === 'SESSIONS') console.log((await one('SELECT count(*)::int AS n FROM session s JOIN account a ON a.id = s.account_id WHERE a.email = $1', [arg])).n);
  if (command === 'METHOD') console.log((await one('SELECT auth_method FROM session s JOIN account a ON a.id = s.account_id WHERE a.email = $1 ORDER BY s.created_at DESC LIMIT 1', [arg])).auth_method);
});
"""

BROKEN = """() => {
  const broken = [];
  for (const cell of document.querySelectorAll('main h1, main h2, main h3, main p, main label, main legend, main button, main a, main strong')) {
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
    broken = [word for word in page.evaluate(BROKEN) if not re.fullmatch(r"[0-9a-f-]{20,}", word)]
    assert not broken, f"palavra quebrada no meio em {page.url}: {broken}"
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), f"rolagem horizontal em {page.url} a {page.viewport_size['width']} px"


def say(app, line):
    app.stdin.write(line + "\n")
    app.stdin.flush()
    return app.stdout.readline().strip()


def new_page(browser, origin, width, external):
    context = browser.new_context(viewport={"width": width, "height": 900 if width > 600 else 844})
    page = context.new_page()
    page.on("request", lambda request: external.append(request.url) if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    return page


def authenticator(page):
    cdp = page.context.new_cdp_session(page)
    cdp.send("WebAuthn.enable")
    cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {"protocol": "ctap2", "transport": "internal", "hasResidentKey": True,
             "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True}})


def register(browser, origin, name, email, width, external):
    page = new_page(browser, origin, width, external)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(PASSWORD)
    page.get_by_label("Declaro ter pelo menos 18 anos de idade.").check()
    with page.expect_response(lambda r: r.url == origin + "/register" and r.request.method == "POST"):
        page.get_by_role("button", name="Criar workspace", exact=True).click()
    after_signup(page, origin)
    return page


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://localhost:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        for width, label in ((1280, "1280"), (390, "390")):
            # Beto: responsável sem 2FA e sem passkey. A página 403 manda ativar a 2FA ou cadastrar uma passkey.
            beto_email = f"beto{label}@example.test"
            beto = register(browser, origin, f"Beto {label}", beto_email, width, external)
            assert say(app, f"OFFICER {beto_email}") == "ok"
            response = beto.goto(origin + "/settings/privacy/audit")
            assert response.status == 403, response.status
            expect(beto.get_by_role("heading", name="Ative a verificação em duas etapas")).to_be_visible()
            expect(beto.get_by_text(re.compile("ative a verificação em duas etapas ou cadastre uma passkey"))).to_be_visible()
            expect(beto.get_by_role("link", name="Cadastrar uma passkey")).to_be_visible()
            checks(beto)
            shot(beto, f"officer-{label}-403-sem-fator")

            # Ana: tem a passkey, mas a sessão atual foi aberta só com a senha.
            ana_email = f"ana{label}@example.test"
            ana = register(browser, origin, f"Ana {label}", ana_email, width, external)
            authenticator(ana)
            assert say(app, f"OFFICER {ana_email}") == "ok"
            ana.goto(origin + "/settings#passkeys")
            form = ana.locator("form[data-passkey-register]")
            form.get_by_label("Senha atual").fill(PASSWORD)
            form.get_by_role("button", name="Criar passkey").click()
            ana.wait_for_url(re.compile(r"/settings\?passkey=added"), timeout=8000)
            response = ana.goto(origin + "/settings/privacy/emergency")
            assert response.status == 403, response.status
            expect(ana.get_by_role("heading", name="Entre de novo com um segundo fator")).to_be_visible()
            checks(ana)
            shot(ana, f"officer-{label}-403-sessao-so-senha")

            # Login com passkey: a sessão vale; a revogação emergencial pede a passkey, não o código.
            ana.context.clear_cookies()
            ana.goto(origin + "/login")
            ana.get_by_role("button", name="Entrar com passkey").click()
            ana.wait_for_url(origin + "/")
            assert say(app, f"METHOD {ana_email}") == "passkey"
            ana.goto(origin + "/settings/privacy/emergency")
            expect(ana.get_by_role("heading", name="Revogação emergencial")).to_be_visible()
            expect(ana.get_by_role("button", name="Revogar agora com passkey")).to_be_visible()
            assert ana.locator('input[name="code"]').count() == 0
            beto_id = say(app, f"ID {beto_email}")
            ana.get_by_label(re.compile("^Id da conta")).fill(beto_id)
            ana.get_by_label("Frase de confirmação").fill("REVOGAR " + beto_id[:8])
            ana.get_by_label("Sua senha atual").fill(PASSWORD)
            checks(ana)
            shot(ana, f"officer-{label}-emergencia-passkey")
            assert say(app, f"SESSIONS {beto_email}") == "1"
            ana.get_by_role("button", name="Revogar agora com passkey").click()
            expect(ana.get_by_text("Revogação concluída")).to_be_visible()
            assert say(app, f"SESSIONS {beto_email}") == "0"
            checks(ana)
            shot(ana, f"officer-{label}-emergencia-concluida")

        assert not external, f"requisições externas: {external}"
        print("officer_passkey: ok em 1280 e 390 px")
    finally:
        app.stdin.close()
        app.terminate()
