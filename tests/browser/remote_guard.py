"""Approval history, owner-only access and phone refusal, with synthetic ids and a synthetic Bridge."""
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
                page.get_by_label("E-mail").fill("guard@example.test")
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

            send("agent/folders", folders=json.dumps([{"id": i, "label": l} for i, l in LABELS.items()]))

            # Phone starts and receives one approval on folder A.
            phone.goto(mobile)
            phone.get_by_label("Pasta autorizada").select_option(FOLDER_A)
            phone.locator("textarea").fill("Synthetic mobile")
            phone.get_by_text("Solicitar aprovação local").click()
            phone.wait_for_url("**/mobile?*session=*")
            job, target = start_attempt(connection)
            approval = send("agent/approval", **target, ref="fixture", kind="write", scope="demo")
            expect(phone.get_by_text("Permitir", exact=True)).to_be_visible()
            phone.get_by_text("Permitir", exact=True).click()
            expect(phone.get_by_text("Permitido", exact=True)).to_be_visible()
            assert send("agent/decision", **target, **approval)["decision"] == "allow"
            send("agent/event", **target, action="completed", sequence="1")

            # The owner reads the history from the integrations page.
            desk.goto(origin + "/integrations" + scope)
            link = desk.get_by_role("link", name="Histórico de aprovações")
            visible_focus(link)
            link.click()
            desk.wait_for_url("**/agent/approvals/history*")
            table = desk.locator("table")
            expect(table).to_be_visible()
            row = table.locator("tbody tr").first
            for text in ["Alteração", "Permitido", "Celular Teste", LABELS[FOLDER_A], "codex"]:
                expect(row).to_contain_text(text)
            fits(desk)
            assert not re.search(r"(?:/home/|/Users/|[A-Za-z]:\\\\|/tmp/|demo)", table.inner_text())
            expect(desk.get_by_role("link", name="Mais antigas")).to_have_count(0)

            # The phone session cannot read the history, and another page of it is empty.
            denied = phone.request.get(origin + "/agent/approvals/history" + scope)
            assert denied.status == 403, denied.status
            desk.goto(origin + "/agent/approvals/history" + scope + "&page=9")
            expect(desk.get_by_text("Nenhuma aprovação registrada.")).to_be_visible()

            # A mobile screen after the history keeps fitting.
            phone.goto(mobile)
            fits(phone)
            assert not external, external
            browser.close()
            print(f"Chromium {width}x{height}: histórico de aprovações, acesso do dono e celular OK.")
        finally:
            app.terminate()


def verify():
    run(1280, 800)
    run(390, 844)


if __name__ == "__main__":
    verify()
