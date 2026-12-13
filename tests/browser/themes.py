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
        submit(page, "Criar workspace", "/register", origin)
        page.get_by_role("link", name="Configurações", exact=True).click()
        page.set_viewport_size({"width": 360, "height": 720})
        for theme in ("light", "ocean", "orbit", "graphite", "midnight", "contrast", "classic"):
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
        browser.close()
        print("Chromium: sete temas, seleção, confirmação e largura móvel OK")
    finally:
        app.terminate()
