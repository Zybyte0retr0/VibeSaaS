"""After npm run build: LGPD fase 8 em Chromium a 1280 e 390 px: painel de integrações, política de IA do workspace e resposta do limite de login.

Banco PGlite temporário, contas sintéticas, nenhuma requisição externa. Defina SHOTS para salvar capturas (fora do repositório).
Rode com: python tests/browser/csp_guard.py tests/browser/lgpd8.py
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
PASSWORD = "synthetic-lgpd8-form"
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { recordMiss, loginKey } from './dist/apps/web/src/login-limit.js';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
createInterface({ input: process.stdin }).on('line', async line => {
  const [command, arg, extra] = line.split(' ');
  const account = await one('SELECT id FROM account WHERE email = $1', [arg]);
  if (command === 'WS') console.log((await one('SELECT id FROM workspace WHERE owner_id = $1', [account.id])).id);
  if (command === 'DEVICE') {
    const space = await one('SELECT id FROM workspace WHERE owner_id = $1', [account.id]);
    await db.query("INSERT INTO device (workspace_id, name, token_hash) VALUES ($1, $2, $3)", [space.id, extra, randomBytes(16).toString('hex')]);
    console.log('ok');
  }
  if (command === 'MISS') {
    for (let i = 0; i < 10; i++) await recordMiss(db, loginKey(arg), account.id, 'Chrome em Linux · rede 203.0.113.0/24');
    console.log('ok');
  }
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


def fill_auth(page, email, password, button):
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(password)
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    page.get_by_role("button", name=button, exact=True).click()


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://localhost:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        for width, label in ((1280, "1280"), (390, "390")):
            email = f"ana{label}@example.test"
            context = browser.new_context(viewport={"width": width, "height": 900 if width > 600 else 844})
            context.set_default_timeout(15000)
            page = context.new_page()
            page.on("request", lambda request: external.append(request.url) if urlparse(request.url).netloc != urlparse(origin).netloc else None)
            page.goto(origin + "/register")
            page.get_by_label("Nome de exibição").fill(f"Ana {label}")
            page.get_by_label("Declaro ter pelo menos 18 anos de idade.").check()
            with page.expect_response(lambda r: r.url == origin + "/register" and r.request.method == "POST"):
                fill_auth(page, email, PASSWORD, "Criar workspace")
            after_signup(page, origin)
            assert say(app, f"DEVICE {email} Notebook-da-Ana") == "ok"
            workspace = say(app, f"WS {email}")

            # Painel de integrações.
            page.goto(origin + "/settings")
            page.get_by_role("link", name="Integrações e permissões").click()
            expect(page.get_by_role("heading", name="Integrações e permissões")).to_be_visible()
            expect(page.get_by_role("heading", name="Notebook-da-Ana")).to_be_visible()
            expect(page.get_by_text("não há permissão por subagente")).to_be_visible()
            checks(page)
            shot(page, f"lgpd8-{label}-integracoes")
            page.get_by_label("Modelos permitidos").fill("llama3, qwen2.5")
            page.get_by_label("Diagnóstico (conferir se o Bridge responde)").uncheck()
            page.get_by_role("button", name="Salvar permissões").click()
            expect(page.get_by_text("Permissões salvas.")).to_be_visible()
            expect(page.get_by_label("Modelos permitidos")).to_have_value("llama3, qwen2.5")
            expect(page.get_by_label("Diagnóstico (conferir se o Bridge responde)")).not_to_be_checked()
            page.get_by_role("button", name="Desativar este dispositivo (pausa)").click()
            expect(page.get_by_text("Dispositivo desativado.")).to_be_visible()
            expect(page.get_by_text("Pausado").first).to_be_visible()
            checks(page)
            shot(page, f"lgpd8-{label}-integracoes-pausado")
            page.keyboard.press("Tab")
            assert page.evaluate("() => document.activeElement !== document.body")

            # Política de IA do workspace.
            page.goto(f"{origin}/workspace-privacy?workspace={workspace}#ai")
            section = page.locator("#ai")
            expect(section.get_by_role("heading", name="IA permitida neste workspace")).to_be_visible()
            section.get_by_label("Desligada neste workspace").check()
            section.get_by_label("Sua senha").fill(PASSWORD)
            section.get_by_role("button", name="Salvar política de IA").click()
            expect(page.get_by_text("Política de IA salva.")).to_be_visible()
            expect(page.locator("#ai").get_by_text("IA desligada").first).to_be_visible()
            checks(page)
            shot(page, f"lgpd8-{label}-politica-ia")

            # Limite de login: depois de 10 erros a resposta continua genérica, sem Retry-After e sem sessão.
            assert say(app, f"MISS {email}") == "ok"
            other = browser.new_context(viewport={"width": width, "height": 844}).new_page()
            other.goto(origin + "/login")
            with other.expect_response(lambda r: r.url == origin + "/login" and r.request.method == "POST") as event:
                fill_auth(other, email, PASSWORD, "Entrar")
            assert event.value.status == 401 and event.value.headers.get("retry-after") is None
            expect(other.get_by_text("E-mail ou senha inválidos.")).to_be_visible()
            checks(other)
            shot(other, f"lgpd8-{label}-login-em-espera")
            context.close()
        assert not external, f"requisições externas: {external}"
    finally:
        app.terminate()
