"""Real local sessions and preferences. Synthetic notification permission and incoming notice."""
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
            context = browser.new_context(service_workers="block", viewport={"width": 390, "height": 844})
            context.add_init_script("""
              window.requests = 0;
              window.alerts = [];
              window.Notification = class {
                static permission = 'default';
                static async requestPermission() {
                  window.requests++;
                  return this.permission = window.answer || 'denied';
                }
                constructor(title, options) { window.alerts.push({title, options}); (window.shown ||= []).push(this); }
                close() {}
              };
            """)
            page = context.new_page()
            page.goto(origin + "/login")
            page.get_by_label("E-mail").fill("inbox@example.test")
            page.get_by_label("Senha").fill("fixture-synthetic")
            submit(page, "Entrar", "/login", origin)
            page.goto(origin + "/notices")
            page.get_by_text("Configurações de notificações", exact=True).click()
            limits = page.get_by_label("Avisos de limite", exact=True)
            expect(limits).to_be_checked()
            expect(page.get_by_label("Feeds", exact=True)).not_to_be_checked()
            assert page.evaluate("requests") == 0
            enable = page.locator("[data-notify]")
            enable.click()
            expect(page.locator("[data-permission]")).to_contain_text("bloqueadas")
            expect(page.locator("[data-unread]")).to_have_text("21")
            assert page.evaluate("requests") == 1
            page.reload()
            page.get_by_text("Configurações de notificações", exact=True).click()
            page.evaluate("window.answer = 'granted'")
            enable.click()
            expect(enable).to_have_text("Desativar notificações neste aparelho")
            assert page.evaluate("requests") == 1

            def incoming(route):
                response = route.fetch()
                if not response.ok:
                    route.fulfill(response=response)
                    return
                data = response.json()
                data["items"][0].update(id=notice, model="private-fixture", device="hidden-device")
                route.fulfill(response=response, json=data)

            notice = "00000000-0000-4000-8000-000000000001"
            page.route("**/api/limit-notices", incoming)
            page.evaluate("refreshNotices()")
            assert page.evaluate("alerts.length") == 1
            payload = page.evaluate("alerts[0]")
            assert payload["title"] == "Há um novo aviso das IAs"
            assert "private-fixture" not in str(payload) and "hidden-device" not in str(payload)
            # Permission belongs to the origin. A second tab must not repeat the same alert.
            duplicate = context.new_page()
            duplicate.goto(origin + "/notices")
            duplicate.evaluate("Notification.permission = 'granted'")
            duplicate.route("**/api/limit-notices", incoming)
            duplicate.evaluate("refreshNotices()")
            assert duplicate.evaluate("alerts.length") == 0
            assert duplicate.evaluate("requests") == 0
            notice = "00000000-0000-4000-8000-000000000003"
            duplicate.evaluate("refreshNotices()")
            assert duplicate.evaluate("alerts.length") == 1
            limits.uncheck()
            save = page.get_by_role("button", name="Salvar preferências")
            save.click()
            expect(page.locator("[data-pref-status]")).to_have_text("Preferências salvas.")
            notice = "00000000-0000-4000-8000-000000000002"
            page.evaluate("refreshNotices()")
            assert page.evaluate("alerts.length") == 1
            enable.click()
            expect(enable).to_have_text("Ativar notificações neste aparelho")
            page.reload()
            page.get_by_text("Configurações de notificações", exact=True).click()
            expect(limits).not_to_be_checked()
            assert page.evaluate("requests") == 0
            other = context.new_page()
            assert other.request.post(origin + "/logout", headers={"Origin": origin}).ok
            other.goto(origin + "/register")
            other.get_by_label("Nome").fill("Other")
            other.get_by_label("E-mail").fill("second@example.test")
            other.get_by_label("Senha").fill("fixture-synthetic")
            submit(other, "Criar workspace", "/register", origin)
            with page.expect_response("**/api/notification-preferences") as response:
                save.click()
            assert response.value.status == 403
            assert other.request.get(origin + "/api/notification-preferences").json()["limitNotices"]
            assert page.evaluate("alerts.length") == 0
            # A notification shown to the first account must not open the new account's notices.
            before = duplicate.url
            duplicate.evaluate("shown[0].onclick()")
            expect(duplicate.locator("[data-alerts]")).to_have_text("Reabra a sala para validar sua sessão.")
            assert duplicate.url == before
            browser.close()
            print("Chromium: permissão, alerta genérico, desativação, persistência e troca de conta OK.")
        finally:
            app.terminate()
            app.wait(timeout=10)


if __name__ == "__main__":
    verify()
