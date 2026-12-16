"""After npm run build: "Só neste aparelho", fonte, densidade, animações, Terminal, selo Cezbyte e zoom de 200%."""
import shutil
import subprocess
from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, SERVER, submit

THEMES = ("classic", "light", "orbit", "ocean", "graphite", "midnight", "contrast", "terminal", "system")
PAGES = ("/", "/settings", "/posts", "/skills", "/communities", "/agent")


def register(browser, origin, email, viewport=None, **options):
    context = browser.new_context(viewport=viewport or {"width": 1280, "height": 800}, **options)
    page = context.new_page()
    page.errors = []
    page.on("pageerror", lambda error: page.errors.append(str(error)))
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill("Sol")
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-appearance")
    page.locator('input[name="age"]').check()
    submit(page, "Criar workspace", "/register", origin)
    return page


def device(page, name, value):
    page.locator(f'[name="device-{name}"]').select_option(value)


def css(page, selector, prop):
    return page.locator(selector).first.evaluate("(e, p) => getComputedStyle(e)[p]", prop)


def fits(page):
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), page.url


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        page = register(browser, origin, "one@example.test", reduced_motion="no-preference")
        other = register(browser, origin, "two@example.test")
        page.goto(origin + "/settings")
        expect(page.locator("[data-device-appearance]")).to_be_visible()

        # Só neste aparelho: sobrepõe a conta sem alterá-la, antes da primeira pintura.
        device(page, "theme", "terminal")
        expect(page.locator("html")).to_have_attribute("data-theme", "terminal")
        expect(page.locator('input[value="classic"]')).to_be_checked()
        assert page.evaluate("document.querySelector('meta[name=theme-color]').content") == "#000000"
        page.goto(origin + "/settings", wait_until="commit")
        page.wait_for_function("document.documentElement.dataset.theme !== undefined")
        page.goto(origin + "/posts", wait_until="domcontentloaded")
        assert page.evaluate("document.documentElement.dataset.theme") == "terminal"
        assert css(page, "body", "backgroundColor") == "rgb(0, 0, 0)"
        assert "mono" in css(page, "body", "fontFamily").lower() or "Cascadia" in css(page, "body", "fontFamily")
        page.goto(origin + "/settings")
        assert "mono" in css(page, "button", "fontFamily").lower() or "Cascadia" in css(page, "button", "fontFamily")
        other.goto(origin + "/settings")
        expect(other.locator("html")).to_have_attribute("data-theme", "classic")
        page.evaluate("localStorage.setItem('talkbyte.appearance', JSON.stringify({theme: '\"><x', size: 'huge', density: 7}))")
        page.reload()
        expect(page.locator("html")).to_have_attribute("data-theme", "classic")
        assert page.evaluate("document.documentElement.dataset.size === undefined && document.documentElement.dataset.density === undefined")
        device(page, "theme", "terminal")
        page.get_by_role("button", name="Voltar a seguir a conta").click()
        expect(page.locator("html")).to_have_attribute("data-theme", "classic")
        assert page.evaluate("localStorage.getItem('talkbyte.appearance')") is None
        expect(page.locator('[name="device-theme"]')).to_have_value("account")

        # Fonte, densidade e animações.
        assert css(page, "html", "fontSize") == "16px"
        device(page, "size", "large")
        assert css(page, "html", "fontSize") == "18px"
        device(page, "size", "larger")
        assert css(page, "html", "fontSize") == "20px"
        fits(page)
        normal = float(css(page, 'button:has-text("Salvar tema")', "paddingTop")[:-2])
        device(page, "density", "compact")
        assert float(css(page, 'button:has-text("Salvar tema")', "paddingTop")[:-2]) < normal
        assert css(page, 'button:has-text("Salvar tema")', "transitionDuration") == "0.15s"
        device(page, "motion", "reduce")
        assert css(page, 'button:has-text("Salvar tema")', "transitionDuration") == "0s"
        page.reload()
        expect(page.locator('[name="device-motion"]')).to_have_value("reduce")
        expect(page.locator('[name="device-size"]')).to_have_value("larger")
        page.get_by_role("button", name="Voltar a seguir a conta").click()
        assert css(page, "html", "fontSize") == "16px"
        assert css(page, 'button:has-text("Salvar tema")', "transitionDuration") == "0.15s"

        # Selo Cezbyte e rodapé em todos os temas, 390 px sem estouro.
        page.set_viewport_size({"width": 390, "height": 800})
        for theme in THEMES:
            device(page, "theme", theme)
            seal = page.locator(".signature .seal img")
            expect(seal).to_be_visible()
            assert seal.evaluate("img => img.complete && img.naturalWidth === 385")
            assert css(page, ".seal", "backgroundColor") == "rgb(255, 251, 240)"
            fits(page)
        page.get_by_role("button", name="Voltar a seguir a conta").click()

        # Zoom de 200%: 1280x800 vira 640x400; também 390 px. Sem rolagem lateral, sem corte e com foco visível.
        for size in ({"width": 640, "height": 400}, {"width": 390, "height": 800}):
            for theme in ("classic", "light", "terminal"):
                page.evaluate("t => localStorage.setItem('talkbyte.appearance', JSON.stringify({theme: t}))", theme)
                page.set_viewport_size(size)
                for route in PAGES:
                    page.goto(origin + route)
                    fits(page)
                    page.keyboard.press("Tab")
                    page.keyboard.press("Tab")
                    page.keyboard.press("Tab")
                    focus = page.evaluate("""() => {
                      const e = document.activeElement; const s = getComputedStyle(e); const r = e.getBoundingClientRect();
                      return { tag: e.tagName, outline: s.outlineStyle, width: parseFloat(s.outlineWidth), left: r.left, right: r.right };
                    }""")
                    assert focus["tag"] != "BODY" and focus["outline"] != "none" and focus["width"] >= 2, (route, theme, focus)
                    assert focus["right"] > 0 and focus["left"] < size["width"], (route, theme, focus)
                    assert page.evaluate("""() => [...document.querySelectorAll('h1, h2, button, input, select')].every(e => {
                      const r = e.getBoundingClientRect();
                      return r.width === 0 || r.left >= -1 && r.right <= innerWidth + 1 || e.closest('[hidden], nav, aside, [role=listbox], .rail');
                    })"""), (route, theme, size)
        assert not page.errors, page.errors  # ex.: funções globais de appearance.js não podem colidir com live.js
        browser.close()
        print("Chromium: só neste aparelho, fonte, densidade, animações, Terminal, selo e zoom de 200% OK")
    finally:
        app.terminate()
