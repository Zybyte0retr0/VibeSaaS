"""A4 7/8 in Chromium: explicit opt-in subscribes once, disabling unsubscribes, and no duplicate in-page alert.

The push service and the service worker registration are synthetic. Real delivery stays with the owner.
"""
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, submit
from limit_notices import fixture

KEYS = """
import { generateKeyPairSync, randomBytes } from 'node:crypto';
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const jwk = privateKey.export({ format: 'jwk' });
const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
console.log(JSON.stringify({ publicKey: pub.toString('base64url'), privateKey: jwk,
  storageKey: randomBytes(32).toString('base64url'), subject: 'mailto:ops@example.test' }));
"""


def verify():
    folder = Path(tempfile.mkdtemp(prefix="talkbyte-push-"))
    keys = folder / "push-keys.json"
    keys.write_text(subprocess.run(["node", "--input-type=module", "-e", KEYS], check=True,
                                   capture_output=True, text=True).stdout)
    server = fixture.replace("import { hashPassword }", "import { loadPushConfig } from './dist/apps/web/src/web-push.js';\nimport { hashPassword }")
    server = server.replace("new Set(['codex@fixture']))",
                            f"new Set(['codex@fixture']),await loadPushConfig({json.dumps(str(keys))}),async()=>({{status:201}}))")
    with subprocess.Popen(["node", "--input-type=module", "-e", server], cwd=ROOT,
                          stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
        try:
            origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
            browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
            context = browser.new_context(service_workers="block")
            context.add_init_script("""
              window.alerts = 0;
              window.Notification = class {
                static permission = 'granted';
                static async requestPermission() { return 'granted'; }
                constructor() { window.alerts++; }
              };
              let current = null;
              const manager = {
                async subscribe(options) {
                  window.subscribeCalls = (window.subscribeCalls || 0) + 1;
                  window.keyLength = options.applicationServerKey.length;
                  current = { endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic-' + Math.random().toString(36).slice(2),
                    toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'B' + 'x'.repeat(86), auth: 'a'.repeat(22) } }; },
                    async unsubscribe() { window.unsubscribed = true; current = null; return true; } };
                  return current;
                },
                async getSubscription() { return current; }
              };
              Object.defineProperty(navigator, 'serviceWorker', { value: {
                ready: Promise.resolve({ pushManager: manager }), register: async () => ({}), controller: null,
                addEventListener() {}
              } });
            """)
            page = context.new_page()
            page.goto(origin + "/login")
            page.get_by_label("E-mail").fill("inbox@example.test")
            page.get_by_label("Senha").fill("fixture-synthetic")
            submit(page, "Entrar", "/login", origin)
            page.goto(origin + "/notices")
            page.get_by_text("Configurações de notificações", exact=True).click()
            enable = page.locator("[data-notify]")
            assert page.evaluate("window.subscribeCalls || 0") == 0, "nenhuma inscrição sem clique"
            with page.expect_response("**/api/push/subscribe") as response:
                enable.click()
            assert response.value.status == 204
            expect(enable).to_have_text("Desativar notificações neste aparelho")
            assert page.evaluate("subscribeCalls") == 1 and page.evaluate("keyLength") == 65

            notice = "00000000-0000-4000-8000-000000000020"

            def incoming(route):
                response = route.fetch()
                data = response.json()
                data["items"][0].update(id=notice)
                route.fulfill(response=response, json=data)

            page.route("**/api/limit-notices", incoming)
            page.evaluate("refreshNotices()")
            assert page.evaluate("alerts") == 0, "push ativo: sem alerta duplicado na página"

            with page.expect_response("**/api/push/unsubscribe") as response:
                enable.click()
            assert response.value.status == 204
            assert page.evaluate("unsubscribed")
            expect(enable).to_have_text("Ativar notificações neste aparelho")
            browser.close()
            print("Chromium: push com clique explícito, cancelamento e sem alerta duplicado OK.")
        finally:
            app.terminate()
            shutil.rmtree(folder, ignore_errors=True)


if __name__ == "__main__":
    verify()
