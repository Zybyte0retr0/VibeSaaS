"""A4 6/8 in Chromium with a synthetic desktop bridge. The real Electron run stays with the owner."""
import shutil
import subprocess

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, submit
from limit_notices import fixture


def verify():
    with subprocess.Popen(["node", "--input-type=module", "-e", fixture], cwd=ROOT,
                          stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
        try:
            origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
            browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
            context = browser.new_context(service_workers="block", viewport={"width": 1180, "height": 800})
            # Stand-in for preload.cjs: records ids only, like ipcRenderer.send.
            context.add_init_script("""
              window.sent = [];
              window.requests = 0;
              window.Notification = class {
                static permission = 'denied';
                static async requestPermission() { window.requests++; return 'denied'; }
                constructor() { window.browserAlerts = (window.browserAlerts || 0) + 1; }
              };
              window.talkbyteDesktop = Object.freeze({
                notify: id => window.sent.push(String(id)),
                onOpen: callback => { window.openNotices = callback; }
              });
            """)
            page = context.new_page()
            page.goto(origin + "/login")
            page.get_by_label("E-mail").fill("inbox@example.test")
            page.get_by_label("Senha").fill("fixture-synthetic")
            submit(page, "Entrar", "/login", origin)
            page.goto(origin + "/notices")
            page.get_by_text("Configurações de notificações", exact=True).click()
            enable = page.locator("[data-notify]")
            expect(enable).to_be_enabled()
            enable.click()
            expect(enable).to_have_text("Desativar notificações neste aparelho")
            expect(page.locator("[data-permission]")).to_have_text("Notificações ativas neste aplicativo.")
            assert page.evaluate("requests") == 0

            notice = "00000000-0000-4000-8000-000000000010"

            def incoming(route):
                response = route.fetch()
                data = response.json()
                data["items"][0].update(id=notice, model="private-fixture", device="hidden-device")
                route.fulfill(response=response, json=data)

            page.route("**/api/limit-notices", incoming)
            page.evaluate("refreshNotices()")
            assert page.evaluate("sent") == [notice]
            second = context.new_page()
            second.goto(origin + "/notices")
            second.route("**/api/limit-notices", incoming)
            second.evaluate("refreshNotices()")
            assert second.evaluate("sent") == [], "a segunda aba não repete o aviso"
            assert page.evaluate("window.browserAlerts || 0") == 0

            # The click from the main process opens the room only for the same session.
            page.goto(origin + "/")
            page.goto(origin + "/notices")
            page.evaluate("openNotices()")
            page.wait_for_url(origin + "/notices")
            other = context.new_page()
            assert other.request.post(origin + "/logout", headers={"Origin": origin}).ok
            other.goto(origin + "/register")
            other.get_by_label("Nome").fill("Other")
            other.get_by_label("E-mail").fill("desktop-second@example.test")
            other.get_by_label("Senha").fill("fixture-synthetic")
            submit(other, "Criar workspace", "/register", origin)
            second.evaluate("openNotices()")
            expect(second.locator("[data-alerts]")).to_have_text("Reabra a sala para validar sua sessão.")
            browser.close()
            print("Chromium: canal desktop simulado, aviso único, sem texto privado e troca de conta OK.")
        finally:
            app.terminate()


if __name__ == "__main__":
    verify()
