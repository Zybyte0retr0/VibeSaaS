"""After npm run build: reações em mensagens de canal in Chromium at 1280 and 390 px.

Temporary PGlite database, synthetic accounts, no external request. Set SHOTS to a directory to save screenshots.
Verifica: menu "+" com a lista fechada, chip com contagem e aria-pressed, atualização ao vivo na outra tela sem recarregar
(mensagens já na tela e recebidas ao vivo), desfazer, teclado, nome acessível, nenhuma palavra quebrada no meio e nenhuma rolagem horizontal.
Rode com: python tests/browser/csp_guard.py tests/browser/reactions.py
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
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
process.stdin.on('data', async () => {
  await db.query(`INSERT INTO membership (workspace_id, account_id, role)
    SELECT w.id, b.id, 'member' FROM workspace w JOIN account o ON o.id = w.owner_id AND o.email = 'ana@example.test',
      account b WHERE b.email = 'beto@example.test'`);
  console.log('joined');
});
"""


def register(browser, origin, name, email, viewport, external):
    page = browser.new_context(viewport=viewport).new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-react-form-pass")
    page.locator('input[name="age"]').check()
    submit(page, "Criar workspace", "/register", origin)
    return page


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def clean_layout(page, label):
    assert not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"), f"rolagem horizontal em {label}"
    # Nenhum chip quebra por dentro: cada um tem uma única linha de texto e cabe na própria caixa.
    broken = page.evaluate("""() => [...document.querySelectorAll('.reactions .reaction, .react-add summary')].filter(node => {
      const box = node.getBoundingClientRect();
      if (!box.width && !box.height) return false;
      return node.scrollWidth > node.clientWidth + 1 || box.height > 40 || box.width < 28;
    }).map(node => node.textContent)""")
    assert not broken, f"chip quebrado em {label}: {broken}"


def chip(page, code):
    return page.locator(f'.reactions > .react-form[data-code="{code}"] button').first


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        ana = register(browser, origin, "Ana", "ana@example.test", {"width": 1280, "height": 800}, external)
        beto = register(browser, origin, "Beto", "beto@example.test", {"width": 390, "height": 780}, external)
        app.stdin.write("JOIN\n")
        app.stdin.flush()
        assert app.stdout.readline().strip() == "joined"
        beto.goto(origin + "/workspaces")
        with beto.expect_navigation():
            beto.get_by_role("button", name="Abrir", exact=True).click()
        ana.goto(origin + "/")

        ana.get_by_label("Mensagem").fill("primeira mensagem de teste")
        with ana.expect_navigation():
            ana.get_by_role("button", name="Enviar").click()
        expect(beto.locator(".history article")).to_have_count(1)
        # Sem reações ainda: só o "+" (quem escreve pode reagir).
        expect(beto.locator(".reactions > .react-form")).to_have_count(0)
        expect(beto.get_by_role("group", name="Reações")).to_have_count(0)  # o "+" fica na barra de ações
        expect(beto.locator(".msg-actions .react-add")).to_have_count(1)
        shot(ana, "reacoes-1-sem-reacoes-1280")

        # Teclado: o "+" abre com Enter, a reação é um botão com nome acessível.
        beto.locator(".react-add summary").focus()
        beto.keyboard.press("Enter")
        expect(beto.locator(".react-add")).to_have_attribute("open", "")
        expect(beto.get_by_role("button", name="Comemorar", exact=True)).to_be_visible()
        clean_layout(beto, "menu aberto 390")
        shot(beto, "reacoes-2-menu-390")
        beto.get_by_role("button", name="Comemorar", exact=True).click()
        expect(chip(beto, "party")).to_have_attribute("aria-pressed", "true")
        expect(chip(beto, "party")).to_have_attribute("aria-label", "Comemorar, 1 pessoa")
        expect(beto.locator(".react-add")).not_to_have_attribute("open", "")
        # Ana vê ao vivo (sem recarregar), sem marca de "reagi".
        expect(chip(ana, "party")).to_have_attribute("aria-label", "Comemorar, 1 pessoa")
        expect(chip(ana, "party")).to_have_attribute("aria-pressed", "false")
        shot(ana, "reacoes-3-ao-vivo-1280")
        # Ana soma a mesma reação e outra; Beto vê 2.
        chip(ana, "party").click()
        expect(chip(ana, "party")).to_have_attribute("aria-pressed", "true")
        expect(chip(beto, "party")).to_have_attribute("aria-label", "Comemorar, 2 pessoas")
        expect(chip(beto, "party")).to_have_attribute("aria-pressed", "true")
        ana.locator(".react-add summary").click()
        ana.get_by_role("button", name="Feito", exact=True).click()
        expect(chip(beto, "done")).to_have_attribute("aria-pressed", "false")
        clean_layout(ana, "chips 1280")
        clean_layout(beto, "chips 390")
        shot(beto, "reacoes-4-chips-390")
        # Desfazer.
        chip(beto, "party").click()
        expect(chip(ana, "party")).to_have_attribute("aria-label", "Comemorar, 1 pessoa")
        expect(chip(beto, "party")).to_have_attribute("aria-pressed", "false")

        # Mensagem recebida ao vivo também ganha a barra, e reagir nela funciona.
        ana.locator(".composer textarea").fill("segunda mensagem ao vivo")
        with ana.expect_navigation():
            ana.get_by_role("button", name="Enviar").click()
        expect(beto.locator(".history article")).to_have_count(2)
        second = beto.locator(".history article").nth(1)
        second.locator(".react-add summary").click()
        second.get_by_role("button", name="Curtir", exact=True).click()
        expect(second.locator('.reactions > .react-form[data-code="up"] button')).to_have_attribute("aria-label", "Curtir, 1 pessoa")
        expect(ana.locator(".history article").nth(1).locator('.reactions > .react-form[data-code="up"] button')).to_have_attribute("aria-label", "Curtir, 1 pessoa")

        # Recarregar mantém contagens e a marca de cada conta (renderização do servidor).
        beto.reload()
        expect(chip(beto, "up").first).to_have_attribute("aria-pressed", "true")
        expect(beto.locator(".history article").first.locator('.reactions > .react-form[data-code="party"] button')).to_have_attribute("aria-pressed", "false")
        clean_layout(beto, "recarregado 390")
        shot(beto, "reacoes-5-recarregado-390")

        # Apagar a mensagem some com as reações na outra tela.
        ana.locator(".history article").first.locator(".msg-tools summary").click()
        ana.on("dialog", lambda dialog: dialog.accept())
        ana.get_by_role("button", name="Apagar mensagem").first.click()
        ana.wait_for_load_state()
        expect(beto.locator(".history article").first.locator(".reactions")).to_have_count(0)
        shot(beto, "reacoes-6-apagada-390")
        assert not external, f"requisição externa: {external}"
        browser.close()
    finally:
        app.terminate()
print("ok reactions")
