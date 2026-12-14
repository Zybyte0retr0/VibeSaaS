"""Authorized folders and remote approvals with synthetic ids, labels and a synthetic Bridge."""
import json
import re
import shutil
import subprocess
from urllib.parse import urlparse, parse_qs

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, SERVER, submit

fixture = SERVER.replace("createTalkByteServer(db)", "createTalkByteServer(db,undefined,undefined,new Set(['codex@1.0']))")
FOLDER_A = "11111111-1111-4111-8111-111111111111"
FOLDER_B = "22222222-2222-4222-8222-222222222222"
LABELS = {FOLDER_A: "Projeto Fictício A", FOLDER_B: "Projeto Fictício B"}


def run(width, height):
    with subprocess.Popen(["node", "--input-type=module", "-e", fixture], cwd=ROOT,
                          stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
        try:
            origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
            browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
            desk = browser.new_page(viewport={"width": width, "height": height})
            phone = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
            external = []
            for page in (desk, phone):
                page.on("request", lambda r: external.append(r.url) if not r.url.startswith((origin, "data:", "blob:")) else None)
            for page, route in [(desk, "/register"), (phone, "/login")]:
                page.goto(origin + route)
                if page == desk:
                    page.get_by_label("Nome").fill("Demo")
                page.get_by_label("E-mail").fill("folders@example.test")
                page.get_by_label("Senha").fill("fixture-synthetic")
                submit(page, "Criar workspace" if page == desk else "Entrar", route, origin)
            workspace = desk.evaluate("document.querySelector('a[href*=\"workspace=\"]').href")
            scope = "?" + urlparse(workspace).query
            desk.goto(origin + "/devices" + scope)
            desk.get_by_text("Gerar código de pareamento", exact=True).click()
            code = desk.locator("[name=pairing-code]").input_value()
            api = origin + "/api/bridge/v1/"
            pair = desk.request.post(api + "pair", form={"code": code, "name": "PC"}).json()

            def raw(path, **fields):
                return desk.request.post(api + path, headers={"Authorization": "Bearer " + pair["token"]}, form=fields)

            def send(path, **fields):
                res = raw(path, **fields)
                assert res.ok, (path, res.status)
                return res.json() if res.status != 204 else None

            def start_attempt(connection, model="small"):
                job = send("agent/next", connection=connection, model=model)
                target = dict(id=job["id"], connection=connection)
                grant = send("agent/grant", **target, operation=job["operation"], model=model)
                send("agent/dispatch", **target, operation=job["operation"], model=model, token=grant["token"])
                return job, target

            def fits(page):
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

            def visible_focus(locator):
                locator.focus()
                locator.page.keyboard.press("Shift+Tab")
                locator.page.keyboard.press("Tab")
                assert locator.evaluate("e => { const s = getComputedStyle(e); return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 || s.boxShadow !== 'none'; }")

            # Pair the phone.
            mobile = origin + "/mobile" + scope
            desk.goto(origin + "/devices" + scope)
            desk.get_by_text("Vincular celular", exact=True).click()
            panel = desk.locator("[data-code-expiry]")
            linkcode = panel.locator("code").first.text_content()
            phone.goto(mobile)
            phone.locator("summary").first.click()
            phone.locator("[name=code]").fill(linkcode)
            phone.get_by_label("Apelido do celular").fill("Teste")
            phone.get_by_text("Solicitar vínculo", exact=True).click()
            send("link/decide", id=send("link/next")["id"], decision="allow")

            connection = send("agent/announce", adapter="codex", version="1.0", model="small", instance="fixture",
                              contractVersion="3", auth="ok",
                              capabilities="detect,auth.status,chat.text,cancel,approval.relay")["connection"]
            desk.goto(origin + "/integrations" + scope)
            desk.get_by_text("Conectar", exact=True).click()
            assert raw("agent/folders", folders="not-json").status == 400
            send("agent/folders", folders=json.dumps([{"id": i, "label": l} for i, l in LABELS.items()]))

            # Integrations lists the synced folders; no absolute path anywhere.
            desk.goto(origin + "/integrations" + scope)
            for label in LABELS.values():
                expect(desk.get_by_text(label, exact=True).first).to_be_visible()
            fits(desk)

            # Phone: the folder select appears only for the approval.relay connection.
            phone.goto(mobile)
            expect(phone.get_by_label("Pasta autorizada")).to_be_visible()
            expect(phone.get_by_label("Pasta autorizada").locator("option").first).to_have_text("Sem pasta (só texto)")
            visible_focus(phone.get_by_label("Pasta autorizada"))
            fits(phone)
            phone.get_by_label("Pasta autorizada").select_option(FOLDER_A)
            phone.locator("textarea").fill("Synthetic mobile")
            phone.get_by_text("Solicitar aprovação local").click()
            phone.wait_for_url("**/mobile?*session=*")
            job, target = start_attempt(connection)
            assert job["id"] == parse_qs(urlparse(phone.url).query)["session"][0]
            approval = send("agent/approval", **target, ref="fixture", kind="write", scope="demo")
            expect(phone.get_by_text("Pasta " + LABELS[FOLDER_A], exact=False)).to_be_visible()
            phone.get_by_text("Permitir", exact=True).click()
            expect(phone.get_by_text("Permitido", exact=True)).to_be_visible()
            assert send("agent/decision", **target, **approval)["decision"] == "allow"
            send("agent/event", **target, action="text", sequence="1", text="OK")
            send("agent/event", **target, action="completed", sequence="2")
            fits(phone)

            # Desktop attempt with a folder.
            desk.goto(origin + "/agent" + scope)
            desk.locator("nav a").filter(has_text="fixture").click()
            select = desk.get_by_label("Pasta autorizada")
            expect(select).to_be_visible()
            expect(select.locator("option").first).to_have_text("Sem pasta (só texto)")
            visible_focus(select)
            select.select_option(FOLDER_A)
            desk.locator("textarea").fill("Synthetic desk")
            desk.get_by_text("Solicitar aprovação", exact=True).click()
            expect(desk.locator("[data-sent]")).to_contain_text("Synthetic desk")
            first_url = desk.url
            job, target = start_attempt(connection)
            approval = send("agent/approval", **target, ref="fixture", kind="write", scope="demo")
            desk.goto(first_url)
            expect(desk.get_by_text("Pasta " + LABELS[FOLDER_A], exact=False)).to_be_visible()
            desk.get_by_text("Permitir", exact=True).click()
            expect(desk.get_by_text("Permitido", exact=True)).to_be_visible()
            losing = desk.request.post(origin + "/agent/decide" + scope, headers={"Origin": origin},
                                       form={"id": approval["approval"], "attempt": job["id"], "choice": "deny"})
            assert losing.status == 409, losing.status
            assert send("agent/decision", **target, **approval)["decision"] == "allow"
            send("agent/event", **target, action="completed", sequence="1")
            fits(desk)

            # A second attempt, on folder B, does not receive the first decision.
            desk.goto(origin + "/agent" + scope)
            desk.locator("nav a").filter(has_text="fixture").click()
            desk.get_by_label("Pasta autorizada").select_option(FOLDER_B)
            desk.locator("textarea").fill("Synthetic second")
            desk.get_by_text("Solicitar aprovação", exact=True).click()
            expect(desk.locator("[data-sent]")).to_contain_text("Synthetic second")
            second_url = desk.url
            job2, target2 = start_attempt(connection)
            assert job2["id"] != job["id"]
            approval2 = send("agent/approval", **target2, ref="fixture", kind="write", scope="demo")
            assert raw("agent/decision", **target2, approval=approval["approval"]).status == 409
            assert raw("agent/decision", **target2, approval=approval2["approval"]).status == 204
            desk.goto(second_url)
            expect(desk.get_by_text("Pasta " + LABELS[FOLDER_B], exact=False)).to_be_visible()
            expect(desk.get_by_text("Permitir", exact=True)).to_be_visible()

            # Revoking folder B ends the attempt and the card disappears.
            desk.goto(origin + "/integrations" + scope)
            box = desk.locator("form").filter(has_text="Confirmo a revogação de " + LABELS[FOLDER_B])
            box.get_by_label("Confirmo a revogação").check()
            visible_focus(box.get_by_text("Revogar pasta", exact=True))
            box.get_by_text("Revogar pasta", exact=True).click()
            expect(desk.get_by_text("Revogada")).to_have_count(1)
            assert send("agent/state", **target2)["state"] == "revoked"
            assert raw("agent/decision", **target2, approval=approval2["approval"]).status in (404, 409)
            desk.goto(second_url)
            expect(desk.get_by_text("Permitir", exact=True)).to_have_count(0)
            desk.goto(origin + "/agent" + scope)
            desk.locator("nav a").filter(has_text="fixture").click()
            expect(desk.get_by_label("Pasta autorizada").locator("option")).to_have_count(2)
            fits(desk)

            # No absolute path or external request.
            for page, route in [(desk, "/integrations"), (desk, "/agent"), (phone, "/mobile")]:
                page.goto(origin + route + scope)
                assert not re.search(r"(?:/home/|/Users/|[A-Za-z]:\\\\|/tmp/)", page.content()), route
            assert not external, external
            browser.close()
            print(f"Chromium {width}x{height}: pastas, aprovação, revogação e rede OK.")
        finally:
            app.terminate()


def verify():
    run(1280, 800)
    run(390, 844)


if __name__ == "__main__":
    verify()
