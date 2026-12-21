"""After npm run build: editar e apagar a própria mensagem (canal) in Chromium at 1280 and 390 px.

Temporary PGlite database, synthetic accounts, no external request. Set SHOTS to a directory to save screenshots.
Verifica: Opções só na própria mensagem, edição com "(editado)", atualização ao vivo na outra tela sem recarregar,
exclusão ao vivo ("Mensagem apagada."), teclado (Enter abre, Escape fecha e devolve o foco) e ausência de rolagem horizontal.
Rode com: python tests/browser/csp_guard.py tests/browser/message_edit.py
"""
import os
import shutil
import subprocess
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, submit

SHOTS = os.environ.get("SHOTS")
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
process.stdin.on('data', async () => {
  await db.query(`INSERT INTO membership (workspace_id, account_id, role)
    SELECT w.id, b.id, 'member' FROM workspace w JOIN account o ON o.id = w.owner_id AND o.email = 'ana@example.test',
      account b WHERE b.email = 'beto@example.test'`);
  console.log('joined');
});
"""


def register(browser, origin, name, email, viewport, external):
    page = browser.new_context(viewport=viewport).new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.on("dialog", lambda dialog: dialog.accept())
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-edit-form-pass")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    page.locator('input[name="age"]').check()
    submit(page, "Criar workspace", "/register", origin)
    return page


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def no_overflow(page, label):
    wide = page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth")
    assert not wide, f"rolagem horizontal em {label}"


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        ana = register(browser, origin, "Ana", "ana@example.test", {"width": 1280, "height": 800}, external)
        beto = register(browser, origin, "Beto", "beto@example.test", {"width": 390, "height": 780}, external)
        app.stdin.write("JOIN\n")
        app.stdin.flush()
        assert app.stdout.readline().strip() == "joined"
        beto.goto(origin + "/workspaces")
        with beto.expect_navigation():
            beto.get_by_role("button", name="Abrir", exact=True).click()
        ana.goto(origin + "/")

        # Ana envia; a mensagem dela tem Opções, a tela do Beto (outra conta) não.
        ana.get_by_label("Mensagem").fill("primeira mensagem de teste")
        with ana.expect_navigation():
            ana.get_by_role("button", name="Enviar").click()
        expect(beto.locator(".history article")).to_have_count(1)
        expect(beto.locator(".history article p")).to_have_text("primeira mensagem de teste")
        expect(beto.locator(".msg-tools")).to_have_count(0)
        expect(ana.locator(".msg-tools")).to_have_count(1)

        # Teclado: Enter abre as Opções (foco visível no summary) e Escape fecha devolvendo o foco.
        summary = ana.locator(".msg-tools summary")
        summary.focus()
        ana.keyboard.press("Enter")
        expect(ana.locator(".msg-tools")).to_have_attribute("open", "")
        shot(ana, "message-edit-1280-options")
        ana.keyboard.press("Escape")
        expect(ana.locator(".msg-tools")).not_to_have_attribute("open", "")
        assert ana.evaluate("document.activeElement.tagName") == "SUMMARY"

        # Edição: o texto muda para as duas contas, a do Beto sem recarregar a página.
        marker = beto.evaluate("window.__marker = 'sem-recarga'")
        ana.locator(".msg-tools summary").click()
        ana.get_by_label("Editar mensagem").fill("mensagem corrigida <b>sem html</b>")
        with ana.expect_navigation():
            ana.get_by_role("button", name="Salvar edição").click()
        expect(ana.locator(".history article p")).to_have_text("mensagem corrigida <b>sem html</b>")
        expect(ana.locator(".history .edited")).to_have_text("(editado)")
        expect(beto.locator(".history article p")).to_have_text("mensagem corrigida <b>sem html</b>")
        expect(beto.locator(".history .edited")).to_have_text("(editado)")
        assert beto.evaluate("window.__marker") == "sem-recarga", "a tela do Beto foi recarregada"
        assert beto.locator(".history article p b").count() == 0
        shot(ana, "message-edit-1280-edited")
        shot(beto, "message-edit-390-edited")
        no_overflow(beto, "390 editado")

        # Beto responde; a mensagem dele é dele (Opções no celular), e ele a apaga: Ana vê a exclusão ao vivo.
        beto.get_by_label("Mensagem").fill("mensagem do Beto")
        with beto.expect_navigation():
            beto.get_by_role("button", name="Enviar").click()
        expect(ana.locator(".history article")).to_have_count(2)
        expect(ana.locator(".msg-tools")).to_have_count(1)
        expect(beto.locator(".msg-tools")).to_have_count(1)
        beto.locator(".msg-tools summary").click()
        shot(beto, "message-edit-390-options")
        no_overflow(beto, "390 opções")
        with beto.expect_navigation():
            beto.get_by_role("button", name="Apagar mensagem").click()
        expect(beto.locator(".history article.continued, .history article").nth(1).locator("p")).to_have_text("Mensagem apagada.")
        expect(ana.locator(".history article").nth(1).locator("p")).to_have_text("Mensagem apagada.")
        expect(ana.locator(".history article").nth(1).locator("p")).to_have_class("deleted")
        expect(beto.locator(".msg-tools")).to_have_count(0)
        shot(ana, "message-edit-1280-deleted")
        shot(beto, "message-edit-390-deleted")
        no_overflow(ana, "1280 apagada")

        assert not external, f"requisições externas: {external}"
        print("message_edit: ok")
    finally:
        browser.close() if "browser" in dir() else None
        app.stdin.close()
        app.terminate()
