"""After npm run build, exercise all account themes with a temporary PGlite database."""
import shutil
import subprocess
from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, SERVER, submit

with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page()
        page.goto(origin + "/register")
        page.get_by_label("Nome de exibição").fill("Sol")
        page.get_by_label("E-mail").fill("theme@example.test")
        page.get_by_label("Senha").fill("synthetic-theme-form")
        page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
        submit(page, "Criar workspace", "/register", origin)
        page.get_by_role("link", name="Configurações", exact=True).click()
        page.set_viewport_size({"width": 360, "height": 720})
        for theme in ("light", "ocean", "orbit", "graphite", "midnight", "contrast", "terminal", "classic"):
            choice = page.locator(f'input[value="{theme}"]')
            choice.check()
            submit(page, "Salvar tema", "/settings", origin)
            expect(page.locator("html")).to_have_attribute("data-theme", theme)
            expect(choice).to_be_checked()
            expect(page.get_by_text("Tema salvo.")).to_be_visible()
            assert page.evaluate("""() => {
              const root = document.documentElement;
              const canvas = getComputedStyle(root).getPropertyValue('--canvas').trim();
              return root.scrollWidth <= innerWidth &&
                canvas === document.querySelector('meta[name=theme-color]').content;
            }""")
        expect(page.locator(".theme-preview")).to_have_count(9)
        expect(page.locator(".sample-chat")).to_have_count(10)
        assert page.locator(".theme-preview").evaluate_all("""cards => cards.every(card =>
          card.clientWidth >= 140 && card.clientHeight >= 64 && card.scrollWidth <= card.clientWidth)""")
        page.emulate_media(color_scheme="light")
        expect(page.locator("html")).to_have_attribute("data-theme", "classic")
        assert page.locator("body").evaluate("body => getComputedStyle(body).backgroundColor") == "rgb(9, 9, 11)"
        system = page.get_by_role("radio", name="Seguir o sistema")
        system.check()
        submit(page, "Salvar tema", "/settings", origin)
        expect(page.locator("html")).to_have_attribute("data-theme", "system")
        expect(system).to_be_checked()

        def verify(scheme, palette, color):
            page.emulate_media(color_scheme=scheme)
            expect(page.locator("html")).to_have_attribute("data-palette", palette)
            expect(page.locator('meta[name="theme-color"]')).to_have_attribute("content", color)
            assert page.evaluate("""color => {
              const style = getComputedStyle(document.documentElement);
              return style.getPropertyValue('--canvas').trim() === color;
            }""", color)
            if page.url.startswith(origin + "/settings"):
                sample = page.locator(f'.sample[data-theme="{palette}"]').first
                background = sample.evaluate("e => getComputedStyle(e).backgroundColor")
                expect(page.locator("body")).to_have_css("background-color", background)
            url = page.locator('link[rel="manifest"]').get_attribute("href")
            manifest = page.request.get(origin + url).json()
            assert manifest["theme_color"] == manifest["background_color"] == color

        verify("light", "light", "#FFFFFF")
        page.evaluate("window.stillHere = true")
        verify("dark", "classic", "#09090B")
        assert page.evaluate("window.stillHere")
        page.reload()
        expect(system).to_be_checked()
        verify("dark", "classic", "#09090B")
        page.goto(origin + "/")
        verify("light", "light", "#FFFFFF")
        browser.close()
        print("Chromium: oito temas, miniaturas, largura móvel, sistema claro/escuro e manifesto OK")
    finally:
        app.terminate()
