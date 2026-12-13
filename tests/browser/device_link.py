"""Local PWA test. Requires Chromium, Playwright, Pillow, pyzbar and libzbar."""
import io
import shutil
import subprocess
from urllib.parse import urlparse, parse_qs

from PIL import Image
from pyzbar.pyzbar import decode
from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, SERVER, submit

# The test server alone authorizes this synthetic relay version.
fixture = SERVER.replace("createTalkByteServer(db)", "createTalkByteServer(db,undefined,undefined,new Set(['codex@1.0']))")


def verify():
    with subprocess.Popen(["node", "--input-type=module", "-e", fixture], cwd=ROOT,
                          stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
        try:
            origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
            browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
            desk = browser.new_page()
            phone = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
            for page, route in [(desk, "/register"), (phone, "/login")]:
                page.goto(origin + route)
                if page == desk:
                    page.get_by_label("Nome").fill("Demo")
                page.get_by_label("E-mail").fill("mobile@example.test")
                page.get_by_label("Senha").fill("fixture-synthetic")
                submit(page, "Criar workspace" if page == desk else "Entrar", route, origin)
            desk.get_by_role("link", name="Dispositivos").first.click()
            scope = "?" + urlparse(desk.url).query
            desk.get_by_text("Gerar código de pareamento", exact=True).click()
            code = desk.locator('[name=pairing-code]').input_value()
            api = origin + "/api/bridge/v1/"
            pair = desk.request.post(api + "pair", form={"code": code, "name": "PC"}).json()

            def send(path, **fields):
                res = desk.request.post(api + path, headers={"Authorization": "Bearer " + pair["token"]}, form=fields)
                assert res.ok, (path, res.status)
                return res.json() if res.status != 204 else None

            mobile = origin + "/mobile" + scope
            for manual in [True, False]:
                desk.goto(origin + "/devices" + scope)
                desk.get_by_text("Vincular celular", exact=True).click()
                panel = desk.locator("[data-code-expiry]")
                qr = decode(Image.open(io.BytesIO(panel.locator("svg").screenshot())))[0].data.decode()
                assert qr == mobile + "#" + panel.locator("code").first.text_content()
                phone.goto(mobile if manual else qr)
                if manual:
                    phone.locator("summary").first.click()
                    phone.locator("[name=code]").fill(qr.split("#")[1])
                expect(phone.locator("[name=code]")).to_have_value(qr.split("#")[1])
                assert "#" not in phone.url
                phone.get_by_label("Apelido do celular").fill("Teste")
                phone.get_by_text("Solicitar vínculo", exact=True).click()
                expect(phone.get_by_text("Aguardando confirmação", exact=False)).to_be_visible()
                pending = send("link/next")
                send("link/decide", id=pending["id"], decision="deny" if manual else "allow")
                phone.reload()
                if manual:
                    expect(phone.get_by_text("Nenhum vínculo ativo.")).to_be_visible()
            expect(phone.get_by_text("Sem IA disponível", exact=False)).to_be_visible()
            assert phone.request.get(origin + "/agent" + scope).status == 403

            def announce(instance="fixture"):
                return send("agent/announce", adapter="codex", version="1.0", model="small", instance=instance,
                            contractVersion="3", auth="ok", capabilities="detect,auth.status,chat.text,cancel,approval.relay")["connection"]

            connection = announce()
            desk.goto(origin + "/integrations" + scope)
            desk.get_by_text("Conectar", exact=True).click()
            desk.goto(mobile)
            phone.reload()
            phone.context.set_offline(True)
            expect(phone.get_by_text("Solicitar aprovação local")).to_be_disabled()
            phone.context.set_offline(False)
            expect(phone.get_by_text("Solicitar aprovação local")).to_be_enabled()
            assert send("agent/next", connection=connection, model="small") is None
            history = phone.locator("[data-chat-history]")
            expect(history).to_contain_text("Histórico desligado")
            history.locator("summary").click()
            history.locator("select").select_option("30")
            history.get_by_text("Ativar histórico", exact=True).click()
            expect(history).to_contain_text("Histórico ativado · 30 dias")
            for cancel in [False, True]:
                announce()
                phone.locator("textarea").fill("Synthetic")
                phone.get_by_text("Solicitar aprovação local").click()
                phone.wait_for_url("**/mobile?*session=*")
                job = send("agent/next", connection=connection, model="small")
                target = dict(id=job["id"], connection=connection)
                assert job["id"] == parse_qs(urlparse(phone.url).query)["session"][0]
                grant = send("agent/grant", **target, operation=job["operation"], model="small")
                send("agent/dispatch", **target, operation=job["operation"], model="small", token=grant["token"])
                if cancel:
                    phone.get_by_text("Parar", exact=True).click()
                    expect(phone.get_by_text("Pedido de parada enviado")).to_be_visible()
                    send("agent/event", **target, action="cancelled_unconfirmed", sequence="1")
                    expect(phone.get_by_text("Interrupção do transporte", exact=False)).to_be_visible()
                else:
                    approval = send("agent/approval", **target, ref="fixture", kind="read", scope="demo")
                    desk.goto(origin + "/agent" + scope + "&session=" + job["id"])
                    for page in [phone, desk]:
                        expect(page.get_by_text("Permitir", exact=True)).to_be_visible()
                    assert phone.evaluate("document.documentElement.scrollWidth <= innerWidth")
                    phone.get_by_text("Permitir", exact=True).click()
                    expect(phone.get_by_text("Permitido", exact=True)).to_be_visible()
                    losing = desk.request.post(mobile.replace("/mobile?", "/mobile/decide?"),
                                               headers={"Origin": origin},
                                               form={"id": approval["approval"], "attempt": job["id"], "choice": "deny"})
                    assert losing.status == 409 and losing.json()["decision"] == "allow"
                    assert send("agent/decision", **target, **approval)["decision"] == "allow"
                    expect(desk.get_by_text("Permitir", exact=True)).to_have_count(0)
                    send("agent/event", **target, action="text", sequence="1", text="OK")
                    send("agent/event", **target, action="completed", sequence="2")
                    expect(phone.locator(".agent-output")).to_have_text("OK")
                    phone.goto(mobile)
                    expect(history.locator("li")).to_have_count(2)
                    expect(history.locator("ol")).to_contain_text("Synthetic")
                    expect(history.locator("ol")).to_contain_text("OK")
                    assert phone.evaluate("""async () => {
                      for (const key of await caches.keys()) {
                        const cache = await caches.open(key);
                        for (const req of await cache.keys()) {
                          if (req.url.includes('/agent/') || (await (await cache.match(req)).text()).includes('Synthetic')) return false;
                        }
                      }
                      return true;
                    }""")
                    history.locator("summary").click()
                    phone.once("dialog", lambda dialog: dialog.dismiss())
                    history.locator("[data-erase]").click()
                    expect(history.locator("li")).to_have_count(2)
                    phone.once("dialog", lambda dialog: dialog.accept())
                    history.locator("[data-erase]").click()
                    expect(history).to_contain_text("Histórico desligado")
                    phone.reload()
                    expect(history).to_contain_text("Histórico desligado")
                    expect(history.locator("li")).to_have_count(0)
            # A second chat on the same computer must not inherit the first response.
            second = announce("second")
            announce()
            desk.goto(origin + "/integrations" + scope)
            desk.get_by_text("Conectar", exact=True).click()
            desk.goto(origin + "/agent" + scope)
            desk.locator("nav a").filter(has_text="fixture").click()
            desk.locator("textarea").fill("Synthetic A")
            desk.get_by_text("Solicitar aprovação", exact=True).click()
            expect(desk.locator("[data-sent]")).to_contain_text("Synthetic A")
            first_url = desk.url
            job = send("agent/next", connection=connection, model="small")
            target = dict(id=job["id"], connection=connection)
            grant = send("agent/grant", **target, operation=job["operation"], model="small")
            send("agent/dispatch", **target, operation=job["operation"], model="small", token=grant["token"])
            send("agent/event", **target, action="text", sequence="1", text="<private-A>")
            expect(desk.locator(".agent-output")).to_have_text("<private-A>")
            link = desk.locator("nav a").filter(has_text="second")
            link.focus()
            with desk.expect_response(lambda r: "/agent/close?" in r.url) as close, desk.expect_navigation():
                link.press("Enter")
            assert close.value.status == 204
            expect(desk.locator("textarea")).to_have_value("")
            desk.locator("textarea").fill("Synthetic B")
            desk.get_by_text("Solicitar aprovação", exact=True).click()
            expect(desk.locator("[data-sent]")).to_contain_text("Synthetic B")
            assert send("agent/next", connection=second, model="small")["prompt"] == "Synthetic B"
            send("agent/event", **target, action="text", sequence="2", text="late-A")
            send("agent/event", **target, action="completed", sequence="3")
            expect(desk.locator(".agent-output")).to_be_empty()
            desk.goto(first_url)
            expect(desk.get_by_text("Texto temporário indisponível.", exact=False)).to_be_visible()
            expect(desk.locator("[data-sent]")).to_have_count(0)
            browser.close()
            print("Chromium 390 px: código, QR, confirmação, offline, decisão, SSE e cancelamento OK.")
        finally:
            app.terminate()


if __name__ == "__main__":
    verify()
