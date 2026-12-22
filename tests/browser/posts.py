"""After npm run build: Feed próprio (/posts) in Chromium at desktop and 390 px with a temporary PGlite database.

Publishes with a code block, checks escaping, tabs, follow, like, save, comment, report and
that no external request is ever made. The RSS reader stays reachable as "Fontes".
"""
import shutil
import subprocess
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, SERVER, submit


def register(browser, origin, name, email, viewport, external):
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-posts-form")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    submit(page, "Criar workspace", "/register", origin)
    return page


def no_horizontal_scroll(page):
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), page.url


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        ana = register(browser, origin, "Ana", "ana@example.test", {"width": 1280, "height": 800}, external)
        beto = register(browser, origin, "Beto", "beto@example.test", {"width": 390, "height": 780}, external)

        # Menu: Feed próprio e leitor RSS com nomes distintos.
        ana.get_by_text("Mais ferramentas", exact=True).click()
        expect(ana.get_by_role("link", name="Fontes (RSS)")).to_be_visible()
        ana.get_by_role("link", name="Feed", exact=True).click()
        expect(ana.get_by_role("heading", name="Feed", exact=True)).to_be_visible()
        expect(ana.get_by_text("Nenhuma publicação por aqui.")).to_be_visible()

        ana.get_by_label("Texto", exact=True).fill("Olá <b>devs</b> <script>window.hacked=1</script>")
        ana.get_by_text("Adicionar código ou log de erro").click()
        ana.get_by_label("Linguagem", exact=True).select_option("html")
        ana.get_by_label("Código ou log", exact=True).fill('<div onclick="x()">oi</div></code></pre>')
        submit(ana, "Publicar", "/posts", origin)
        expect(ana.get_by_text("Olá <b>devs</b>")).to_be_visible()
        assert ana.evaluate("() => window.hacked") is None
        assert ana.locator(".post-card b, .post-card script").count() == 0
        assert ana.locator(".post-code pre code").inner_text() == '<div onclick="x()">oi</div></code></pre>'
        no_horizontal_scroll(ana)

        beto.goto(origin + "/posts")
        no_horizontal_scroll(beto)
        expect(beto.locator("html")).to_have_attribute("data-theme", "classic")
        expect(beto.get_by_text("Olá <b>devs</b>")).to_be_visible()
        no_horizontal_scroll(beto)
        # Foco visível nos controles.
        beto.keyboard.press("Tab")
        assert beto.evaluate("() => getComputedStyle(document.activeElement).outlineStyle") != "none"

        beto.get_by_role("link", name="Seguindo").click()
        expect(beto.get_by_text("Você ainda não segue ninguém")).to_be_visible()
        beto.get_by_role("link", name="Recentes").click()
        submit(beto, "Seguir", "/posts/follow", origin)
        beto.get_by_role("link", name="Seguindo").click()
        expect(beto.get_by_text("Olá <b>devs</b>")).to_be_visible()
        beto.get_by_role("link", name="Tópicos").click()
        beto.get_by_role("link", name="IA", exact=True).click()
        beto.wait_for_url("**topic=ia")
        expect(beto.get_by_text("Olá <b>devs</b>")).to_be_visible()
        beto.get_by_role("link", name="Programação", exact=True).click()
        beto.wait_for_url("**topic=programacao")
        expect(beto.get_by_text("Nenhuma publicação por aqui.")).to_be_visible()

        beto.goto(origin + "/posts")
        beto.get_by_role("button", name="Curtir (0)").click()
        expect(beto.get_by_role("button", name="Descurtir (1)")).to_be_visible()
        beto.get_by_role("button", name="Salvar", exact=True).click()
        beto.goto(origin + "/posts/saved")
        expect(beto.get_by_text("Olá <b>devs</b>")).to_be_visible()
        ana.goto(origin + "/posts/saved")
        expect(ana.get_by_text("Você ainda não salvou publicações.")).to_be_visible()

        beto.get_by_role("link", name="Comentários (0)").click()
        beto.get_by_label("Novo comentário").fill("Comentário <i>sintético</i>")
        submit(beto, "Comentar", beto.url.split("#")[0].replace(origin, "") + "/comments", origin)
        expect(beto.locator(".post-comments .post-body", has_text="Comentário <i>sintético</i>")).to_be_visible()
        no_horizontal_scroll(beto)

        beto.get_by_text("Denunciar").first.click()
        beto.get_by_role("button", name="Enviar denúncia").click()
        expect(beto.get_by_text("Denúncia enviada.")).to_be_visible()

        beto.goto(origin + "/posts/moderation")
        expect(beto.get_by_text("Página indisponível.")).to_be_visible()

        for theme in ("light", "contrast", "classic"):
            ana.goto(origin + "/settings")
            ana.locator(f'input[value="{theme}"]').check()
            submit(ana, "Salvar tema", "/settings", origin)
            ana.goto(origin + "/posts")
            expect(ana.locator("html")).to_have_attribute("data-theme", theme)
            no_horizontal_scroll(ana)

        ana.goto(origin + "/feed")
        expect(ana.get_by_role("heading", name="Fontes (RSS e Atom)", exact=True)).to_be_visible()
        expect(ana.get_by_text("Olá <b>devs</b>")).to_have_count(0)

        assert not external, f"pedidos externos: {external}"
        print(f"Chromium {browser.version}: Feed próprio aprovado em 1280 px e 390 px.")
        browser.close()
    finally:
        app.terminate()
