"""After npm run build: Communities in Chromium at desktop and 390 px with a temporary PGlite database.

Creates Dev com SI through the form, finds it with the three filters, joins with another account,
chats live in #geral, reports, blocks, expels and checks that no external request is ever made.
"""
import shutil
import subprocess
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from signup import signup
from auth_forms import ROOT, SERVER, submit


def register(browser, origin, name, email, viewport, external):
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-community-form")
    page.locator('input[name="age"]').check()
    signup(page, origin)
    return page


def no_horizontal_scroll(page):
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), page.url


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        owner = register(browser, origin, "Dona", "dona@example.test", {"width": 1280, "height": 800}, external)
        member = register(browser, origin, "Membro", "membro@example.test", {"width": 390, "height": 780}, external)

        owner.get_by_role("link", name="Comunidades").first.click()
        expect(owner.get_by_role("heading", name="Comunidades", exact=True)).to_be_visible()
        owner.get_by_label("Nome", exact=True).fill("Dev com SI")
        owner.get_by_label("Tema", exact=True).nth(1).fill("SI e AGI")
        owner.get_by_label("Linguagem", exact=True).nth(1).fill("geral")
        owner.get_by_label("Idioma", exact=True).nth(1).fill("português")
        owner.get_by_label("Descrição").fill("Superinteligência, AGI e programação")
        owner.get_by_label("Pública · entrada direta").check()
        submit(owner, "Criar comunidade", "/communities", origin)
        expect(owner.get_by_role("heading", name="# geral")).to_be_visible()
        base = urlparse(owner.url).path

        member.goto(origin + "/communities")
        no_horizontal_scroll(member)
        member.get_by_label("Tema", exact=True).first.fill("SI e AGI")
        member.get_by_label("Linguagem", exact=True).first.fill("geral")
        member.get_by_label("Idioma", exact=True).first.fill("português")
        member.get_by_role("button", name="Filtrar").click()
        member.get_by_role("link", name="Dev com SI").click()
        expect(member.get_by_text("O histórico e os participantes só aparecem para membros.")).to_be_visible()
        submit(member, "Entrar na comunidade", base + "/join", origin)
        expect(member.get_by_role("heading", name="# geral")).to_be_visible()
        no_horizontal_scroll(member)

        owner.reload()
        owner.get_by_label("Mensagem").fill("Veja exemplo.com")
        owner.get_by_role("button", name="Enviar").click()
        expect(owner.get_by_role("alert")).to_contain_text("menos de uma hora")
        owner.get_by_label("Mensagem").fill("Olá, Dev com SI. Texto sintético.")
        owner.get_by_role("button", name="Enviar").click()
        expect(member.get_by_text("Olá, Dev com SI.")).to_be_visible(timeout=8000)
        assert member.locator(".community-history a:not(.thread-link):not(.msg-actions a.open-thread)").count() == 0, "texto não pode virar link"

        member.locator(".community-history article").first.hover()  # a barra de ações aparece com o mouse
        member.get_by_text("Denunciar").first.click()
        member.get_by_role("button", name="Enviar denúncia").first.click()
        expect(member.get_by_text("Denúncia registrada")).to_be_visible()

        owner.goto(origin + base + "/moderation")
        expect(owner.get_by_role("heading", name="Denúncias abertas")).to_be_visible()
        assert "Membro" not in owner.locator("#reports").locator("..").inner_text().split("Denúncias abertas")[1].split("Membros e sanções")[0]
        owner.goto(origin + base)

        member.once("dialog", lambda dialog: dialog.accept())
        member.locator(".community-history article").first.hover()
        member.get_by_role("button", name="Bloquear").first.click()
        expect(member.get_by_text("Olá, Dev com SI.")).to_have_count(0, timeout=8000)
        member.goto(origin + "/community-blocks")
        member.once("dialog", lambda dialog: dialog.accept())
        member.get_by_role("button", name="Desbloquear").click()
        member.goto(origin + base)
        expect(member.get_by_text("Olá, Dev com SI.")).to_be_visible()

        owner.goto(origin + base + "/moderation")
        owner.once("dialog", lambda dialog: dialog.accept())
        owner.get_by_role("button", name="Expulsar").first.click()
        expect(member.get_by_text("Você foi expulso desta comunidade.")).to_be_visible(timeout=10000)
        no_horizontal_scroll(member)

        for theme in ("light", "contrast", "classic"):
            owner.goto(origin + "/settings")
            owner.locator(f'input[value="{theme}"]').check()
            submit(owner, "Salvar tema", "/settings", origin)
            owner.goto(origin + base)
            expect(owner.locator("html")).to_have_attribute("data-theme", theme)
            no_horizontal_scroll(owner)

        assert not external, f"pedidos externos: {external}"
        print(f"Chromium {browser.version}: Comunidades aprovadas em 1280 px e 390 px.")
        browser.close()
    finally:
        app.terminate()
