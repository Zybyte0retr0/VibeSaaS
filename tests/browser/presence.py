"""After npm run build: presença e digitação (canal) in Chromium at 1280 and 390 px.

Temporary PGlite database, synthetic accounts, no external request. Set SHOTS to a directory to save screenshots.
O servidor de teste lê a linha "JOIN" do stdin para colocar a segunda conta no workspace da primeira.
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
    page.get_by_label("Senha").fill("synthetic-presence-form")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    submit(page, "Criar workspace", "/register", origin)
    return page


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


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
        # Beto escolhe o workspace de Ana pela tela de workspaces.
        beto.goto(origin + "/workspaces")
        with beto.expect_navigation():
            beto.get_by_role("button", name="Abrir", exact=True).click()

        ana.goto(origin + "/")
        expect(ana.locator("[data-presence] .presence-online")).to_contain_text("2 pessoas online: Ana, Beto")
        expect(beto.locator("[data-presence] .presence-online")).to_contain_text("2 pessoas online")
        shot(ana, "presence-1280-online")
        shot(beto, "presence-390-online")

        # Digitação: Beto digita no celular, Ana vê o aviso (leitor de tela: região polite).
        beto.get_by_label("Mensagem").type("oi", delay=50)
        expect(ana.locator(".presence-typing")).to_have_text("Beto está digitando…")
        assert ana.locator(".presence-typing").get_attribute("aria-live") == "polite"
        shot(ana, "presence-1280-typing")
        # Enviar a mensagem encerra o aviso.
        beto.get_by_role("button", name="Enviar").click()
        expect(ana.locator(".presence-typing")).to_have_text("")

        # Ocultar pelas configurações: Ana deixa de ver Beto e o texto de privacidade aparece.
        beto.goto(origin + "/settings")
        beto.get_by_label("Ficar oculto").check()
        submit(beto, "Salvar presença", "/settings/presence", origin)
        expect(beto.get_by_text("Presença salva.")).to_be_visible()
        shot(beto, "presence-390-settings")
        ana.goto(ana.url)
        expect(ana.locator("[data-presence] .presence-online")).to_contain_text("1 pessoa online: Ana")
        assert ana.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
        assert beto.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
        assert not external, external
        print("Presença e digitação aprovadas em 1280 e 390 px.")
    finally:
        app.terminate()
