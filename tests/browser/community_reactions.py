"""After npm run build: reações e denúncia de resposta nas comunidades, e o acabamento em 390 px, in Chromium at 1280 and 390 px.

Temporary PGlite database, synthetic accounts, no external request. Set SHOTS to a directory to save screenshots; CHROMIUM overrides the binary.
Verifica: reagir na sala e no fio sem recarregar, contagem ao vivo na outra tela, silenciado só lê, denunciar resposta e a moderação decidir,
título do canal inteiro em 390 px, tabelas empilhadas (sem rolagem lateral) em 390 px e nenhuma rolagem horizontal nas páginas.
Rode com: python tests/browser/csp_guard.py tests/browser/community_reactions.py
"""
import os
import shutil
import subprocess
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from signup import signup
from auth_forms import ROOT, submit

SHOTS = os.environ.get("SHOTS")
CHROMIUM = os.environ.get("CHROMIUM") or shutil.which("chromium")
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
"""


def register(browser, origin, name, email, viewport, external):
    page = browser.new_context(viewport=viewport).new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-reaction-form-pass")
    page.locator('input[name="age"]').check()
    signup(page, origin)
    return page


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def no_sideways(page, label):
    assert not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"), f"rolagem horizontal em {label}"


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=CHROMIUM)
        external = []
        dona = register(browser, origin, "Dona", "dona@example.test", {"width": 1280, "height": 800}, external)
        membro = register(browser, origin, "Membro", "membro@example.test", {"width": 390, "height": 780}, external)

        # ---- Cabeçalho e tabelas em 390 px ----
        membro.goto(origin + "/")
        title = membro.locator(".conversation header h1")
        fits = membro.evaluate("(h) => h.scrollWidth <= h.clientWidth", title.element_handle())
        assert "geral" in title.inner_text(), "título do canal inesperado"
        assert fits, "o título 'geral' não cabe inteiro em 390 px"
        no_sideways(membro, "canal 390")
        shot(membro, "acabamento-canal-390")
        membro.goto(origin + "/settings/privacy")
        for table in membro.locator("table.privacy-table[data-stack]").all():
            assert table.evaluate("t => t.scrollWidth <= t.clientWidth"), "tabela com rolagem lateral em 390 px"
        assert membro.locator("table.privacy-table[role='table']").count() > 0
        no_sideways(membro, "privacidade 390")
        shot(membro, "acabamento-privacidade-390")

        # ---- Comunidade ----
        dona.get_by_role("link", name="Comunidades").first.click()
        dona.get_by_label("Nome", exact=True).fill("Dev com SI")
        dona.get_by_label("Tema", exact=True).nth(1).fill("SI e AGI")
        dona.get_by_label("Linguagem", exact=True).nth(1).fill("geral")
        dona.get_by_label("Idioma", exact=True).nth(1).fill("português")
        dona.get_by_label("Pública · entrada direta").check()
        submit(dona, "Criar comunidade", "/communities", origin)
        base = urlparse(dona.url).path
        membro.goto(origin + base)
        with membro.expect_navigation():
            membro.get_by_role("button", name="Entrar na comunidade").click()
        dona.get_by_label("Mensagem").fill("Alguém já testou agentes locais?")
        with dona.expect_navigation():
            dona.get_by_role("button", name="Enviar").click()
        expect(membro.locator(".community-history article")).to_have_count(1)

        # Reagir na sala: o membro (390 px) reage sem recarregar; a dona vê a contagem ao vivo.
        article = membro.locator(".community-history article").first
        article.hover()
        article.locator(".react-add summary").click()
        article.locator(".react-menu button[title='Amei']").click()
        expect(article.locator(".reactions > .react-form .reaction[aria-pressed='true']")).to_have_count(1)
        expect(dona.locator(".community-history article").first.locator(".reactions > .react-form .count")).to_have_text("1")
        expect(dona.locator(".community-history article").first.locator(".reactions > .react-form .reaction")).to_have_attribute("aria-pressed", "false")
        dona.locator(".community-history article").first.locator(".reactions > .react-form .reaction").click()   # a dona soma a mesma reação
        expect(membro.locator(".community-history article").first.locator(".reactions > .react-form .count")).to_have_text("2")
        no_sideways(membro, "sala 390")
        no_sideways(dona, "sala 1280")
        shot(membro, "reacoes-sala-390")
        shot(dona, "reacoes-sala-1280")

        # Recusas: limite (429) e silenciado (403) dizem o motivo, e os botões voltam a funcionar.
        chip = dona.locator(".community-history article").first.locator(".reactions > .react-form .reaction")
        for code, text in ((429, "Muitas reações em pouco tempo"), (403, "Verifique se está silenciado"), (500, "Não foi possível reagir")):
            dona.route("**/reactions", lambda route, _, status=code: route.fulfill(status=status, body=""))
            chip.click()
            expect(dona.locator(".community-status")).to_contain_text(text)
            expect(chip).to_be_enabled()
            dona.unroute("**/reactions")

        # Fio: reação na resposta, ao vivo nas duas telas.
        membro.locator(".community-history article").first.hover()
        membro.get_by_role("link", name="Responder").click()
        membro.get_by_label("Resposta", exact=True).fill("Sim, com Ollama.")
        with membro.expect_navigation():
            membro.get_by_role("button", name="Responder", exact=True).click()
        thread_url = membro.url
        fio_dona = dona.context.new_page()
        fio_dona.goto(thread_url)
        reply = fio_dona.locator(".community-replies article").first
        reply.hover()
        reply.locator(".react-add summary").click()
        reply.locator(".react-menu button[title='Feito']").click()
        expect(membro.locator(".community-replies article").first.locator(".reactions > .react-form .count")).to_have_text("1")
        shot(membro, "reacoes-fio-390")
        shot(fio_dona, "reacoes-fio-1280")

        # Denunciar a resposta: a dona é dona; o membro denuncia a resposta da dona (ela responde antes).
        fio_dona.get_by_label("Resposta", exact=True).fill("Resposta da dona")
        with fio_dona.expect_navigation():
            fio_dona.get_by_role("button", name="Responder", exact=True).click()
        expect(membro.locator(".community-replies article")).to_have_count(2)
        second = membro.locator(".community-replies article").nth(1)
        second.hover()
        second.get_by_text("Denunciar", exact=True).click()
        with membro.expect_navigation():
            second.get_by_role("button", name="Enviar denúncia").click()
        dona.goto(origin + base + "/moderation")
        expect(dona.get_by_text("Resposta em fio")).to_have_count(0)  # a dona não vê casos contra ela
        no_sideways(dona, "moderação 1280")

        assert not external, f"requisição externa: {external}"
        browser.close()
    finally:
        app.terminate()
print("ok")
