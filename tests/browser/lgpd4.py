"""After npm run build: LGPD fase 4 em Chromium a 1280 e 390 px: painel do controlador do workspace, aviso de retenção e bloqueio por 2FA obrigatória.

Banco PGlite temporário, contas sintéticas, nenhuma requisição externa. Defina SHOTS para salvar capturas.
Rode com: python tests/browser/csp_guard.py tests/browser/lgpd4.py
Ana é a dona do workspace; Beto entra por convite como membro e abre um pedido LGPD sobre os dados do workspace.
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
PASSWORD = "synthetic-lgpd4-form"
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { createInterface } from 'node:readline';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
createInterface({ input: process.stdin }).on('line', async line => {
  if (line === 'WS') {
    const { rows: [row] } = await db.query("SELECT w.id FROM workspace w JOIN account a ON a.id = w.owner_id WHERE a.email = 'ana@example.test'");
    console.log(row.id);
  }
  if (line === 'EFFECTIVE') { await db.query("UPDATE workspace_policy SET retention_effective_at = now() - interval '1 minute'"); console.log('ok'); }
});
"""

BROKEN = """() => {
  const broken = [];
  for (const cell of document.querySelectorAll('main h1, main h2, main h3, main p, main dd, main dt, main li, main label, main legend, main button, main a, main strong, main small, .privacy-table th, .privacy-table td, .privacy-table caption')) {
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
  return [...new Set(broken)];
}"""


def register(browser, origin, name, email, viewport, external):
    page = browser.new_context(viewport=viewport, accept_downloads=True).new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(PASSWORD)
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    with page.expect_response(lambda r: r.url == origin + "/register" and r.request.method == "POST"):
        page.get_by_role("button", name="Criar workspace", exact=True).click()
    after_signup(page, origin)
    return page


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def checks(page):
    broken = page.evaluate(BROKEN)
    assert not broken, f"palavra quebrada no meio em {page.url}: {broken}"
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), f"rolagem horizontal em {page.url} a {page.viewport_size['width']} px (conteúdo {page.evaluate('document.documentElement.scrollWidth')})"


def say(app, line):
    app.stdin.write(line + "\n")
    app.stdin.flush()
    return app.stdout.readline().strip()


def submit(page, route, status=303):
    form = page.locator(f'form[action*="{route}"]').first
    with page.expect_response(lambda r: r.request.method == "POST" and route in r.url) as event:
        form.get_by_role("button").last.click()
    assert event.value.status == status, f"{route} HTTP {event.value.status}"


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        for width, label in ((1280, "1280"), (390, "390")):
            height = 900 if width > 600 else 844
            if width == 1280:
                ana = register(browser, origin, "Ana", "ana@example.test", {"width": width, "height": height}, external)
                beto = register(browser, origin, "Beto", "beto@example.test", {"width": width, "height": height}, external)
                workspace = say(app, "WS")
                # Convite do dono e aceite do Beto.
                ana.goto(origin + "/access")
                ana.locator('select[name="role"]').first.select_option("member")
                with ana.expect_response(lambda r: r.request.method == "POST" and "/access/invites" in r.url):
                    ana.get_by_role("button", name="Criar convite").click()
                code = ana.get_by_label("Código do convite").input_value()
                accepted = beto.request.post(origin + "/invites/accept", form={"code": code}, headers={"Origin": origin}, max_redirects=0)
                assert accepted.status == 303
                # Pedido LGPD do Beto sobre os dados do workspace: aparece no painel da Ana com prazo.
                opened = beto.request.post(origin + "/settings/privacy/requests", headers={"Origin": origin}, max_redirects=0,
                                           form={"kind": "access", "detail": "Quero saber o que o workspace guarda sobre mim.", "scope": "workspace", "workspace": workspace})
                assert opened.status == 303, opened.status
            else:
                ana = browser.new_context(viewport={"width": width, "height": height}).new_page()
                ana.goto(origin + "/login")
                ana.get_by_label("E-mail").fill("ana@example.test")
                ana.get_by_label("Senha").fill(PASSWORD)
                ana.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
                with ana.expect_response(lambda r: r.url == origin + "/login" and r.request.method == "POST"):
                    ana.get_by_role("button", name="Entrar", exact=True).click()
                beto = browser.new_context(viewport={"width": width, "height": height}).new_page()
                beto.goto(origin + "/login")
                beto.get_by_label("E-mail").fill("beto@example.test")
                beto.get_by_label("Senha").fill(PASSWORD)
                beto.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
                with beto.expect_response(lambda r: r.url == origin + "/login" and r.request.method == "POST"):
                    beto.get_by_role("button", name="Entrar", exact=True).click()
                workspace = say(app, "WS")
                chosen = beto.request.post(origin + "/workspaces/select", form={"workspace": workspace}, headers={"Origin": origin}, max_redirects=0)
                assert chosen.status == 303

            # Painel do dono: visão geral, pedidos com prazo, formulários e poderes.
            ana.goto(f"{origin}/workspace-privacy?workspace={workspace}")
            expect(ana.get_by_role("heading", name="Privacidade do workspace")).to_be_visible()
            expect(ana.get_by_role("heading", name="Pedidos LGPD do workspace")).to_be_visible()
            expect(ana.get_by_role("cell", name=re.compile("Vence em"))).to_be_visible()
            expect(ana.get_by_role("heading", name="Poderes do administrador e limites de privacidade")).to_be_visible()
            checks(ana)
            shot(ana, f"lgpd4-{label}-painel")

            # Retenção: salva com senha; o aviso chega ao membro e o painel mostra a vigência futura.
            if width == 1280:
                ana.locator('form[action*="/workspace-privacy/retention"] input[name="days"]').fill("90")
                ana.locator('form[action*="/workspace-privacy/retention"] input[name="password"]').fill(PASSWORD)
                ana.once("dialog", lambda dialog: dialog.accept())
                submit(ana, "/workspace-privacy/retention")
                expect(ana.locator("main p.notice")).to_contain_text("Retenção salva")
                checks(ana)
                shot(ana, "lgpd4-1280-painel-retencao-salva")
                beto.goto(f"{origin}/?workspace={workspace}")
                expect(beto.locator(".retention-notice")).to_contain_text("com mais de 90 dias")
                shot(beto, "lgpd4-1280-aviso-retencao-membro")
                # Senha errada: erro acessível, nada muda.
                ana.locator('form[action*="/workspace-privacy/two-factor"] input[name="mode"][value="on"]').check()
                ana.locator('form[action*="/workspace-privacy/two-factor"] input[name="password"]').fill("senha-errada-sintetica")
                submit(ana, "/workspace-privacy/two-factor", 403)
                expect(ana.locator("#twofactor-error")).to_contain_text("Senha incorreta")
                checks(ana)
                shot(ana, "lgpd4-1280-painel-senha-errada")
                # 2FA obrigatória.
                ana.locator('form[action*="/workspace-privacy/two-factor"] input[name="mode"][value="on"]').check()
                ana.locator('form[action*="/workspace-privacy/two-factor"] input[name="password"]').fill(PASSWORD)
                submit(ana, "/workspace-privacy/two-factor")
                # A conexão aberta do Beto foi encerrada na hora (a tela avisa que o acesso terminou).
                expect(beto.get_by_text("O acesso a esta conversa terminou.")).to_be_visible()
            beto.goto(f"{origin}/?workspace={workspace}")
            expect(beto.get_by_role("heading", name="Verificação em duas etapas obrigatória")).to_be_visible()
            checks(beto)
            shot(beto, f"lgpd4-{label}-bloqueio-2fa")

            # Exportação: baixa o JSON do workspace.
            ana.goto(f"{origin}/workspace-privacy?workspace={workspace}")
            ana.locator('form[action*="/workspace-privacy/export"] input[name="password"]').fill(PASSWORD)
            with ana.expect_download() as download:
                ana.get_by_role("button", name="Baixar dados do workspace").click()
            assert download.value.suggested_filename == "talkbyte-workspace.json"

            # Trilha: mostra as decisões e a exportação; central de privacidade traz o mesmo quadro de poderes.
            ana.goto(f"{origin}/workspace-privacy?workspace={workspace}")
            expect(ana.get_by_role("cell", name="Política de 2FA alterada").first).to_be_visible()
            expect(ana.get_by_role("cell", name="Exportação gerada").first).to_be_visible()
            checks(ana)
            shot(ana, f"lgpd4-{label}-trilha")
            beto.goto(origin + "/settings/privacy")
            expect(beto.get_by_role("heading", name="Poderes do administrador e limites de privacidade")).to_be_visible()
            checks(beto)
            shot(beto, f"lgpd4-{label}-central-poderes")
            # Um membro não abre o painel (bloqueado pela 2FA obrigatória ele recebe 403; sem bloqueio, 404: tests/workspace-policy.test.ts).
            assert beto.request.get(f"{origin}/workspace-privacy?workspace={workspace}").status in (403, 404)
        assert not external, f"requisições externas: {external}"
    finally:
        app.stdin.close()
        app.terminate()
