"""Workspace isolation in real forms, navigation and live channels. No persistent user profile."""
import shutil
import subprocess
from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, SERVER, submit

with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))

        def tools(page):
            """Abre "Mais ferramentas" (recolhida por padrão) se ainda estiver fechada."""
            if not page.locator("details.tools").evaluate("e => e.open"):
                page.get_by_text("Mais ferramentas", exact=True).click()

        def register(name):
            page = browser.new_page()
            page.set_default_timeout(8000)
            page.goto(origin + "/register")
            page.get_by_label("Nome de exibição").fill(name)
            page.get_by_label("E-mail").fill(name + "@example.test")
            page.get_by_label("Senha").fill("synthetic-space-form")
            page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
            submit(page, "Criar workspace", "/register", origin)
            expect(page.locator(".connected")).to_be_visible()
            return page

        owner = register("Sol")
        peer = register("Lua")
        # Barra superior com os essenciais; ferramentas recolhidas e lembradas só neste aparelho.
        top = owner.get_by_role("navigation", name="Atalhos principais")
        for name in ("Mensagens diretas", "Feed", "Comunidades", "Skills"):
            expect(top.get_by_role("link", name=name)).to_be_visible()
        assert not owner.locator("details.tools").evaluate("e => e.open")
        expect(owner.get_by_role("link", name="Configurações", exact=True)).to_be_visible()
        tools(owner)
        owner.wait_for_function("() => localStorage.getItem('talkbyte-tools') === '1'")
        owner.reload()
        assert owner.locator("details.tools").evaluate("e => e.open")
        owner.get_by_text("Mais ferramentas", exact=True).click()
        owner.wait_for_function("() => localStorage.getItem('talkbyte-tools') === '0'")
        owner.reload()
        assert not owner.locator("details.tools").evaluate("e => e.open")
        owner.locator(".composer textarea").fill("Primeiro espaço")
        owner.get_by_role("button", name="Enviar").click()
        expect(owner.locator(".history p").get_by_text("Primeiro espaço", exact=True)).to_be_visible()
        old = owner.locator(".history").get_attribute("data-events")
        tools(owner)
        owner.get_by_role("link", name="Workspaces", exact=True).click()
        owner.get_by_label("Nome do workspace").fill("Estúdio")
        submit(owner, "Criar workspace", "/workspaces/create", origin)
        expect(owner.locator(".workspace-label")).to_contain_text("Estúdio")
        expect(owner.locator(".history p").get_by_text("Primeiro espaço", exact=True)).to_have_count(0)
        assert owner.request.get(origin + old).status == 404
        owner.locator(".composer textarea").fill("Rascunho privado")
        owner.get_by_role("button", name="Abrir Workspace de Sol").click()
        expect(owner.locator(".history p").get_by_text("Primeiro espaço", exact=True)).to_be_visible()
        expect(owner.locator(".composer textarea")).to_have_value("")
        owner.get_by_role("button", name="Abrir Estúdio").click()
        expect(owner.locator(".workspace-label")).to_contain_text("Estúdio")
        tools(owner)
        owner.get_by_role("link", name="Gerenciar acesso").click()
        owner.get_by_role("button", name="Criar convite").click()
        code = owner.get_by_label("Código do convite").input_value()
        tools(peer)
        peer.get_by_text("Aceitar convite").click()
        peer.locator('input[name="code"]').fill(code)
        submit(peer, "Participar", "/invites/accept", origin)
        expect(peer.locator(".workspace-label")).to_contain_text("Membro")
        expect(peer.locator(".connected")).to_be_visible()
        owner.reload()
        owner.get_by_label("Novo papel").select_option("guest")
        owner.get_by_label("Validade em dias, de 1 a 365").fill("30")
        owner.once("dialog", lambda d: d.accept())
        owner.get_by_role("button", name="Alterar papel").click()
        expect(peer.get_by_text("Escolher workspace")).to_be_visible()
        peer.reload()
        expect(peer.locator(".workspace-label")).to_contain_text("Convidado")
        expect(peer.locator(".composer")).to_have_count(0)
        tools(peer)
        peer.get_by_role("link", name="Workspaces", exact=True).click()
        peer.set_viewport_size({"width": 360, "height": 720})
        assert peer.evaluate("document.documentElement.scrollWidth <= innerWidth")
        peer.once("dialog", lambda d: d.accept())
        peer.get_by_role("button", name="Sair deste workspace").click()
        expect(peer.get_by_text("Estúdio", exact=True)).to_have_count(0)
        expect(peer.get_by_text("Workspace de Lua", exact=True)).to_be_visible()
        browser.close()
        print("Chromium: criação, troca, isolamento, convite, papel, stream e saída OK")
    finally:
        app.terminate()
