"""After npm run build: LGPD fase 2 em Chromium a 1280 e 390 px: 2FA para o responsável, bloqueio de dados e aviso ao titular.

Banco PGlite temporário, contas sintéticas, nenhuma requisição externa. Defina SHOTS para salvar capturas.
Rode com: python tests/browser/csp_guard.py tests/browser/lifecycle.py
Ana é a responsável (linha "OFFICER" no stdin); a linha "FACTOR" confirma a 2FA dela; Beto é o titular.
"""
import os
import shutil
import subprocess
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, submit

SHOTS = os.environ.get("SHOTS")
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { createInterface } from 'node:readline';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
createInterface({ input: process.stdin }).on('line', async line => {
  const { rows: [ana] } = await db.query("SELECT id FROM account WHERE email = 'ana@example.test'");
  if (line === 'OFFICER') process.env.TALKBYTE_PRIVACY_OFFICERS = ana.id;
  // Acesso privilegiado exige sessão aberta com fator forte (privileged.ts), como em tests/strong-session.ts.
  if (line === 'FACTOR') await db.query("UPDATE session SET auth_method = 'totp' WHERE account_id = $1", [ana.id]);
  if (line === 'FACTOR') await db.query("INSERT INTO account_totp (account_id, secret, enabled_at) VALUES ($1, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', now())", [ana.id]);
  console.log('ok');
});
"""

BROKEN = """() => {
  const broken = [];
  for (const cell of document.querySelectorAll('main h1, main h2, main p, main dd, main dt, main li, main label, main button, main a, .privacy-table th, .privacy-table td')) {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of node.textContent.matchAll(/\\S+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
        const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)));
        if (lines.size > 1) broken.push(match[0]);
      }
    }
  }
  return broken;
}"""


def register(browser, origin, name, email, viewport, external):
    page = browser.new_context(viewport=viewport).new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-lifecycle-form")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    submit(page, "Criar workspace", "/register", origin)
    return page


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def checks(page):
    broken = page.evaluate(BROKEN)
    assert not broken, f"palavra quebrada no meio em {page.url}: {broken}"
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), f"rolagem horizontal em {page.url}"


def say(app, line):
    app.stdin.write(line + "\n")
    app.stdin.flush()
    assert app.stdout.readline().strip() == "ok"


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        ana = register(browser, origin, "Ana", "ana@example.test", {"width": 1280, "height": 900}, external)
        beto = register(browser, origin, "Beto", "beto@example.test", {"width": 1280, "height": 900}, external)
        # Beto pede eliminação.
        beto.goto(origin + "/settings/privacy")
        beto.get_by_label("O que você quer pedir").select_option("elimination")
        beto.get_by_label("Detalhes (opcional, até 1500 caracteres)").fill("Quero parar de aparecer na busca e no Feed.")
        submit(beto, "Abrir solicitação", "/settings/privacy/requests", origin)
        expect(beto.get_by_text("Solicitação registrada. Protocolo:")).to_be_visible()
        protocol = beto.locator("p.notice code").first.inner_text()
        say(app, "OFFICER")

        # Responsável sem 2FA: página clara com o link (1280 e 390 px).
        ana.goto(origin + "/settings/privacy/queue")
        expect(ana.get_by_role("heading", name="Ative a verificação em duas etapas")).to_be_visible()
        expect(ana.get_by_role("link", name="Ativar a verificação em duas etapas")).to_have_attribute("href", "/settings#security")
        checks(ana)
        shot(ana, "lgpd2-1280-sem-2fa")
        ana.set_viewport_size({"width": 390, "height": 800})
        ana.goto(origin + f"/settings/privacy/queue/{protocol}")
        expect(ana.get_by_role("heading", name="Ative a verificação em duas etapas")).to_be_visible()
        checks(ana)
        shot(ana, "lgpd2-390-sem-2fa")
        ana.set_viewport_size({"width": 1280, "height": 900})
        say(app, "FACTOR")

        # Com 2FA: fila, pedido e bloqueio.
        ana.goto(origin + "/settings/privacy/queue")
        expect(ana.get_by_text("Fila de solicitações LGPD").first).to_be_visible()
        ana.get_by_role("link", name=protocol).click()
        expect(ana.get_by_role("heading", name="Bloquear o tratamento (art. 18, IV)")).to_be_visible()
        checks(ana)
        shot(ana, "lgpd2-1280-bloqueio-antes")
        submit(ana, "Bloquear o tratamento", f"/settings/privacy/queue/{protocol}/block", origin)
        expect(ana.get_by_role("heading", name="Bloqueio de dados ativo")).to_be_visible()
        expect(ana.locator("ol.timeline li", has_text="Tratamento bloqueado")).to_have_count(1)
        checks(ana)
        shot(ana, "lgpd2-1280-bloqueio-ativo")

        # Titular vê o aviso; Beto não é encontrado ao seguir por nome de usuário.
        beto.goto(origin + "/settings/privacy")
        expect(beto.get_by_role("heading", name="Tratamento bloqueado a seu pedido")).to_be_visible()
        checks(beto)
        shot(beto, "lgpd2-1280-titular-aviso")
        username = beto.locator("dt:has-text('Nome de usuário') + dd").inner_text()
        ana.goto(origin + "/posts/people")
        ana.get_by_label("Nome de usuário ou código de 11 caracteres").fill(username)
        ana.get_by_role("button", name="Seguir").click()
        expect(ana.get_by_text("Pessoa não encontrada.")).to_be_visible()

        # Celular: aviso do titular e pedido bloqueado do responsável.
        beto.set_viewport_size({"width": 390, "height": 800})
        beto.goto(origin + "/settings/privacy")
        expect(beto.get_by_role("heading", name="Tratamento bloqueado a seu pedido")).to_be_visible()
        checks(beto)
        shot(beto, "lgpd2-390-titular-aviso")
        ana.set_viewport_size({"width": 390, "height": 800})
        ana.goto(origin + f"/settings/privacy/queue/{protocol}")
        expect(ana.get_by_role("heading", name="Bloqueio de dados ativo")).to_be_visible()
        checks(ana)
        shot(ana, "lgpd2-390-bloqueio-ativo")

        # Liberar.
        submit(ana, "Liberar o tratamento", f"/settings/privacy/queue/{protocol}/release", origin)
        expect(ana.locator("ol.timeline li", has_text="Tratamento liberado")).to_have_count(1)
        checks(ana)
        shot(ana, "lgpd2-390-liberado")
        beto.goto(origin + "/settings/privacy")
        expect(beto.get_by_role("heading", name="Tratamento bloqueado a seu pedido")).to_have_count(0)
        assert not external, external
        print("LGPD fase 2 aprovada em 1280 e 390 px.")
    finally:
        app.terminate()
