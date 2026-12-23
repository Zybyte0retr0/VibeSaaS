"""After npm run build: acabamento das telas em Chromium a 1280 e 390 px (mouse e toque), com dados fictícios.

Verifica: barra de ações que aparece sem deslocar o texto (mouse e teclado), botão de 44 px e folha no toque, ações sem
script, links iguais no HTML e ao vivo, campo de arquivo em português, importação de .xml, pontos do painel, "Revogar
todos" desabilitado, Remote Control sem computador e nenhuma rolagem horizontal (também a 200% de zoom).
Rode com: python tests/browser/csp_guard.py tests/browser/ux_polish.py  (SHOTS=pasta salva prints)
"""
import os
import shutil
import subprocess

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
RSS = b"""<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Teste</title>
<item><title>Item de arquivo</title><link>https://example.test/item</link></item></channel></rss>"""


def shot(page, name, full=False):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=full)


def no_scroll(page, label):
    assert not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"), f"rolagem horizontal em {label}"


def opacity(locator):
    return locator.evaluate("node => getComputedStyle(node).opacity")


def top(locator):
    return locator.evaluate("node => node.getBoundingClientRect().top")


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium") or "/opt/pw-browsers/chromium")

        def context(width=1280, **options):
            return browser.new_context(viewport={"width": width, "height": 800}, device_scale_factor=2, **options)

        def register(name, email):
            page = context().new_page()
            page.goto(origin + "/register")
            page.get_by_label("Nome de exibição").fill(name)
            page.get_by_label("E-mail").fill(email)
            page.get_by_label("Senha").fill("senha-ficticia-123")
            expect(page.locator('input[name="age"]')).not_to_be_checked()
            expect(page.locator('input[name="visible"]')).not_to_be_checked()
            page.locator('input[name="age"]').check()
            submit(page, "Criar workspace", "/register", origin)
            return page

        ana = register("Ana", "ana@example.test")
        beto = register("Beto", "beto@example.test")
        app.stdin.write("JOIN\n")
        app.stdin.flush()
        assert app.stdout.readline().strip() == "joined"
        beto.goto(origin + "/workspaces")
        with beto.expect_navigation():
            beto.get_by_role("button", name="Abrir", exact=True).click()

        # ---- Links iguais ao vivo, por edição e no HTML; javascript: fica como texto ----
        ana.goto(origin + "/")
        beto.goto(origin + "/")
        beto.get_by_label("Mensagem").fill("guia em https://example.test/guia. javascript:alert(1) <b>x</b>")
        with beto.expect_navigation():
            beto.get_by_role("button", name="Enviar").click()
        for page in (ana, beto):
            links = page.locator(".history article p a")
            expect(links).to_have_count(1)
            expect(links).to_have_text("https://example.test/guia")
            expect(links).to_have_attribute("rel", "noopener noreferrer nofollow")
            expect(links).to_have_attribute("target", "_blank")
            expect(page.locator(".history article p b")).to_have_count(0)

        # ---- Barra de ações: só opacidade, sem deslocar o texto; teclado mostra ----
        article = ana.locator(".history article").first
        bar = article.locator(".msg-actions")
        ana.mouse.move(5, 5)
        assert opacity(bar) == "0"
        before = top(article.locator("p"))
        article.hover()
        assert opacity(bar) == "1"
        assert top(article.locator("p")) == before
        shot(ana, "depois-canal-hover-1280")
        ana.mouse.move(5, 5)
        article.locator(".react-add summary").focus()
        assert opacity(bar) == "1"
        ana.keyboard.press("Enter")
        expect(article.locator(".react-menu")).to_be_visible()
        ana.keyboard.press("Escape")
        expect(article.locator(".react-add")).not_to_have_attribute("open", "")
        for control in (article.locator("a.open-thread"), article.locator(".pin-form button")):
            ana.keyboard.press("Tab")
            expect(control).to_be_focused()
        article.locator(".react-add summary").click()
        article.locator(".react-menu button").first.click()
        expect(beto.locator(".history article .reactions > .react-form")).to_have_count(1)
        beto.locator(".history article .msg-tools summary").click()
        beto.locator(".history article .msg-tools textarea").fill("novo endereço https://example.test/novo")
        with beto.expect_navigation():
            beto.locator(".history article .msg-tools").get_by_role("button", name="Salvar edição").click()
        expect(ana.locator(".history article p a")).to_have_text("https://example.test/novo")
        no_scroll(ana, "canal 1280")

        # ---- Toque: um botão de 44 px abre a folha com as mesmas ações ----
        state = ana.context.storage_state()
        phone = context(390, has_touch=True, is_mobile=True, storage_state=state).new_page()
        phone.goto(origin + "/")
        article = phone.locator(".history article").first
        more = article.get_by_role("button", name="Opções de Beto")
        box = more.bounding_box()
        assert box["width"] >= 44 and box["height"] >= 44, box
        expect(article.locator(".pin-form button")).to_be_hidden()
        shot(phone, "depois-canal-toque-390")
        more.tap()
        for control in (article.locator(".pin-form button"), article.locator("a.open-thread"), article.locator(".react-add summary")):
            expect(control).to_be_visible()
            assert control.bounding_box()["height"] >= 44
        shot(phone, "depois-canal-toque-aberto-390")
        article.get_by_role("button", name="Fechar").tap()
        expect(article.locator(".pin-form button")).to_be_hidden()
        no_scroll(phone, "canal 390")

        # Mensagem própria no toque: reagir fecha a folha; "Opções" abre a edição dentro dela.
        phone.get_by_label("Mensagem", exact=True).fill("mensagem da Ana no celular")
        with phone.expect_navigation():
            phone.get_by_role("button", name="Enviar").tap()
        mine = phone.locator(".history article").nth(1)
        mine.get_by_role("button", name="Opções de Ana").tap()
        mine.locator(".react-add summary").tap()
        mine.locator(".react-menu button").first.tap()
        expect(mine.locator(".reactions > .react-form")).to_have_count(1)
        expect(mine.locator(".pin-form button")).to_be_hidden()
        mine.get_by_role("button", name="Opções de Ana").tap()
        mine.locator(".msg-tools summary").tap()
        expect(mine.locator(".msg-tools textarea")).to_be_visible()
        shot(phone, "depois-canal-toque-opcoes-390")
        no_scroll(phone, "opções 390")
        mine.get_by_role("button", name="Fechar").tap()

        # ---- App de computador (Electron): endereços ficam como texto ----
        desktop = context(1280, storage_state=state, user_agent="Mozilla/5.0 Electron/40.0").new_page()
        desktop.goto(origin + "/")
        expect(desktop.locator(".history article p").first).to_contain_text("https://example.test/novo")
        expect(desktop.locator(".history article p a")).to_have_count(0)

        # ---- Sem script: o botão continua abrindo e o formulário nativo fixa ----
        plain = context(390, has_touch=True, is_mobile=True, java_script_enabled=False, storage_state=state).new_page()
        plain.goto(origin + "/")
        plain.get_by_role("button", name="Opções de Beto").tap()
        with plain.expect_navigation():
            plain.locator(".history article").first.locator(".pin-form button").tap()
        expect(plain.locator("[data-pins] li")).to_have_count(1)
        expect(plain.locator(".history article p a").first).to_have_attribute("href", "https://example.test/novo")

        # ---- Painel: ponto só onde há novidade ----
        ana.goto(origin + "/dashboard")
        dots = ana.evaluate("[...document.querySelectorAll('.dash-card h2')].map(h => [h.classList.contains('has-news'), getComputedStyle(h, '::before').content !== 'none'])")
        assert all(flag == dot for flag, dot in dots), dots
        assert any(not flag for flag, _ in dots), dots
        shot(ana, "depois-painel-1280", True)

        # ---- Dispositivos e Remote Control sem computador ----
        ana.goto(origin + "/")
        workspace = ana.locator(".history").get_attribute("data-events").split("workspace=")[1].split("&")[0]
        ana.goto(origin + "/devices?workspace=" + workspace)
        expect(ana.get_by_role("button", name="Revogar todos")).to_be_disabled()
        shot(ana, "depois-dispositivos-1280", True)
        ana.get_by_label("Sua senha atual").fill("senha-ficticia-123")
        ana.get_by_role("button", name="Gerar código de pareamento").click()
        expect(ana.get_by_role("button", name="Revogar todos")).to_be_enabled()
        ana.goto(origin + "/remote?workspace=" + workspace)
        expect(ana.get_by_text("Nenhum computador ligado ainda.")).to_be_visible()
        expect(ana.locator(".pair-steps [data-bridge-origin]")).to_have_text(origin)
        shot(ana, "depois-remote-1280", True)
        ana.set_viewport_size({"width": 390, "height": 800})
        no_scroll(ana, "remote 390")
        shot(ana, "depois-remote-390", True)
        ana.set_viewport_size({"width": 1280, "height": 800})

        # ---- Arquivo em português e importação de .xml ----
        ana.goto(origin + "/feed")
        expect(ana.get_by_text("Escolher arquivo")).to_be_visible()
        expect(ana.get_by_text("Nenhum arquivo escolhido")).to_be_visible()
        field = ana.locator('.publish input[type="file"]')
        field.focus()
        expect(field).to_be_focused()
        field.set_input_files({"name": "fonte.xml", "mimeType": "text/xml", "buffer": RSS})
        expect(ana.locator(".file-name")).to_have_text("fonte.xml")
        shot(ana, "depois-fontes-1280", True)
        ana.get_by_role("button", name="Importar publicações").click()
        expect(ana.get_by_role("link", name="Item de arquivo")).to_be_visible()
        ana.locator(".publish summary").click()
        expect(ana.locator(".file-name")).to_have_text("Nenhum arquivo escolhido")
        ana.set_viewport_size({"width": 390, "height": 800})
        no_scroll(ana, "fontes 390")
        shot(ana, "depois-fontes-390", True)
        ana.goto(origin + "/posts")
        expect(ana.get_by_text("Escolher arquivo")).to_be_visible()
        no_scroll(ana, "feed 390")
        shot(ana, "depois-feed-envio-390", True)

        # ---- 200% de zoom (640 px de largura útil em 1280) ----
        zoom = context(640, storage_state=state).new_page()
        for path in ("/", "/dashboard", "/devices?workspace=" + workspace, "/remote?workspace=" + workspace, "/feed"):
            zoom.goto(origin + path)
            no_scroll(zoom, path + " a 200%")
        anonymous = context(640).new_page()
        anonymous.goto(origin + "/register")
        no_scroll(anonymous, "cadastro a 200%")
        browser.close()
    finally:
        app.terminate()
print("ok ux_polish")
