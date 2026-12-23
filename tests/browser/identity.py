"""Run after npm run build, with the same Chromium and Playwright as auth_forms.py."""

import re
import shutil
import subprocess

from playwright.sync_api import expect, sync_playwright

from auth_forms import ROOT, SERVER, submit


def verify():
    with subprocess.Popen(
        ["node", "--input-type=module", "-e", SERVER],
        cwd=ROOT, stdout=subprocess.PIPE, text=True,
    ) as app, sync_playwright() as pw:
        try:
            origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
            browser = pw.chromium.launch(executable_path=shutil.which("chromium"))

            def register(username):
                page = browser.new_page(viewport={"width": 1024, "height": 640})
                page.goto(origin + "/register")
                page.get_by_label("Nome de exibição (apelido)").fill("Lua")
                page.get_by_label("Usuário (opcional)").fill(username)
                page.get_by_label("E-mail").fill(username + "@example.test")
                page.get_by_label("Senha").fill("synthetic-form-only")
                page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
                submit(page, "Criar workspace", "/register", origin)
                return page

            owner = register("Dev_Test")
            owner.get_by_role("link", name="Perfil e pessoas").click()
            profile = owner.locator("#public-code")
            expect(profile).to_have_value(re.compile(r"^[A-Z0-9]{11}$"))
            code = profile.input_value()
            expect(owner.locator("[name=username]")).to_have_value("dev_test")
            visibility = owner.get_by_role("checkbox", name="Permitir que outras contas")
            expect(visibility).not_to_be_checked()
            # Avoid writing even a synthetic code to the system clipboard.
            owner.evaluate("""Object.defineProperty(navigator, 'clipboard', {
                value: {writeText: async value => {window.copied = value;}}
            }); void 0;""")
            owner.get_by_role("button", name="Copiar código").click()
            expect(owner.locator("[data-copy-status]")).to_have_text("Código copiado.")
            assert owner.evaluate("window.copied") == code

            peer = register("Peer_Test")
            peer.get_by_role("link", name="Perfil e pessoas").click()
            peer.set_viewport_size({"width": 360, "height": 720})

            def search(by, value):
                peer.get_by_label("Buscar por").select_option(by)
                peer.get_by_label("Valor exato").fill(value)
                peer.get_by_role("button", name="Buscar", exact=True).click()
                result = peer.locator("#people [role=status]")
                expect(result).to_be_visible()
                assert peer.evaluate("document.documentElement.scrollWidth <= innerWidth")
                assert "@example.test" not in peer.content().lower()
                return result

            expect(search("code", code)).to_have_text("Nenhum perfil público encontrado.")
            visibility.check()
            owner.get_by_label("Nome de exibição").fill("Lua Nova")
            submit(owner, "Salvar perfil", "/profile", origin)
            expect(profile).to_have_value(code)
            for by, value in [("name", "DEV_TEST"), ("code", code)]:
                result = search(by, value)
                expect(result).to_contain_text("Lua Nova")
                expect(result).to_contain_text("@dev_test")
                expect(result).to_contain_text(code)
            visibility.uncheck()
            submit(owner, "Salvar perfil", "/profile", origin)
            expect(search("name", "dev_test")).to_have_text("Nenhum perfil público encontrado.")
            owner.get_by_role("link", name="Voltar ao workspace").click()
            owner.locator(".composer textarea").fill("Olá!")
            owner.get_by_role("button", name="Enviar").click()
            expect(owner.locator(".message strong")).to_have_text("Lua Nova")
            print(f"Chromium {browser.version}: cadastro, perfil, busca privada e apelido no chat OK")
            browser.close()
        finally:
            app.terminate()


if __name__ == "__main__":
    verify()
