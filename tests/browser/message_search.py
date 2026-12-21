"""After npm run build: busca de mensagens (atalho "/", resultados com trecho marcado, links), "Opções" ao vivo na própria mensagem
recebida em outra aba e a raiz editada na página da thread voltando para a thread, em Chromium a 1280 e 390 px.

Temporary PGlite database, synthetic accounts, no external request. Set SHOTS to a directory to save screenshots.
Rode com: python tests/browser/csp_guard.py tests/browser/message_search.py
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
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.on("dialog", lambda dialog: dialog.accept())
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-search-form-pass")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    submit(page, "Criar workspace", "/register", origin)
    return page


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def no_overflow(page, label):
    wide = page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth")
    assert not wide, f"rolagem horizontal em {label}"


def send(page, text):
    page.get_by_label("Mensagem").fill(text)
    with page.expect_navigation():
        page.get_by_role("button", name="Enviar").click()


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

        # Opções ao vivo: uma segunda aba da Ana recebe a mensagem dela sem recarregar, já com "Opções"; a do Beto não.
        ana2 = ana.context.new_page()
        ana2.goto(ana.url)
        ana2.evaluate("window.__marker = 'sem-recarga'")
        beto.goto(ana.url)
        send(ana, "Plano de deploy <b>sem html</b> para amanhã")
        expect(ana2.locator(".history article")).to_have_count(1)
        expect(ana2.locator(".history .msg-tools")).to_have_count(1)
        expect(beto.locator(".history article")).to_have_count(1)
        expect(beto.locator(".history .msg-tools")).to_have_count(0)
        assert ana2.evaluate("window.__marker") == "sem-recarga"
        ana2.locator(".msg-tools summary").click()
        ana2.get_by_label("Editar mensagem").fill("Plano de deploy revisado")
        with ana2.expect_navigation():
            ana2.get_by_role("button", name="Salvar edição").click()
        expect(ana2.locator(".history article p")).to_have_text("Plano de deploy revisado")
        ana2.close()

        # Beto responde na thread e Ana envia uma mensagem direta combinada com ele; depois a busca.
        beto.get_by_role("link", name="Abrir thread").click()
        beto.locator("form.composer textarea").fill("o deploy da noite foi adiado")
        with beto.expect_navigation():
            beto.get_by_role("button", name="Responder").click()
        ws = ana.locator("form.side-search input[name=workspace]").input_value()
        ana.goto(f"{origin}/direct?workspace={ws}")
        ana.locator("select[name=peer]").select_option(label="Beto")
        with ana.expect_navigation():
            ana.get_by_role("button", name="Abrir conversa").click()
        send(ana, "combinado: o deploy sai às 18h")

        # Atalho "/" foca a busca (1280); fora de campos de texto.
        ana.goto(origin + "/")
        ana.locator("body").click(position={"x": 5, "y": 5})
        ana.keyboard.press("/")
        expect(ana.locator("[data-message-search]")).to_be_focused()
        ana.keyboard.type("DEPLOY")
        expect(ana.locator("[data-message-search]")).to_have_value("DEPLOY")  # a barra não foi engolida no campo
        with ana.expect_navigation():
            ana.keyboard.press("Enter")
        assert "/search" in ana.url
        expect(ana.locator("ol.hits li")).to_have_count(3)
        expect(ana.locator("ol.hits mark").first).to_be_visible()
        marks = ana.locator("ol.hits mark").all_text_contents()
        assert any(item.lower() == "deploy" for item in marks), marks
        assert ana.locator("ol.hits b").count() == 0, "HTML do usuário foi interpretado"
        shot(ana, "search-1280-results")
        no_overflow(ana, "1280 resultados")

        # Segue o primeiro link (a conversa direta, a mais recente): a mensagem fica em destaque (:target).
        link = ana.locator("ol.hits a").first
        with ana.expect_navigation():
            link.click()
        assert "#m-" in ana.url
        expect(ana.locator("article:target")).to_have_count(1)
        shot(ana, "search-1280-target")

        # Celular: o menu esconde a barra; "/" abre o menu e foca a busca.
        beto.goto(origin + "/")
        beto.locator("body").click(position={"x": 5, "y": 5})
        beto.keyboard.press("/")
        expect(beto.locator("[data-message-search]")).to_be_focused()
        beto.keyboard.type("deploy")
        shot(beto, "search-390-menu")
        with beto.expect_navigation():
            beto.keyboard.press("Enter")
        expect(beto.locator("ol.hits li")).to_have_count(3)
        shot(beto, "search-390-results")
        no_overflow(beto, "390 resultados")
        with beto.expect_navigation():
            beto.get_by_role("link", name="Abrir thread").first.click()
        expect(beto.locator("article:target")).to_have_count(1)
        shot(beto, "search-390-thread-target")
        thread_url = beto.url

        # Sem resultado e termo curto.
        beto.goto(f"{origin}/search?q=zzzzqq&workspace={ws}")
        expect(beto.get_by_role("status").filter(has_text="Nenhum resultado")).to_be_visible()
        shot(beto, "search-390-empty")

        # (a) Editar a mensagem raiz na página da thread volta para a thread.
        ana.goto(thread_url.split("#")[0])
        assert "/threads" in ana.url, ana.url
        ana.locator("article[data-root] .msg-tools summary").click()
        ana.locator("article[data-root]").get_by_label("Editar mensagem").fill("Plano de deploy final")
        with ana.expect_navigation():
            ana.locator("article[data-root]").get_by_role("button", name="Salvar edição").click()
        assert "/threads" in ana.url, ana.url
        expect(ana.locator("article[data-root] p")).to_have_text("Plano de deploy final")
        shot(ana, "search-1280-thread-after-edit")

        assert not external, f"requisições externas: {external}"
        print("message_search: ok")
    finally:
        browser.close() if "browser" in dir() else None
        app.stdin.close()
        app.terminate()
