"""Após npm run build: o texto digitado não se perde e reenviar não duplica (canal), no Chromium em 1280 e 390 px.

Banco PGlite temporário, conta fictícia, nenhum pedido externo. Verifica: rascunho na aba após recarregar, queda de rede antes e depois
de o servidor gravar, clique duplo, sessão encerrada, limpeza ao confirmar e ao sair, e ausência de rolagem horizontal.
Rode com: python tests/browser/csp_guard.py tests/browser/envio_rascunho.py
"""
import shutil
import subprocess

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, submit

SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
"""
DRAFTS = "Object.keys(sessionStorage).filter(name => name.startsWith('tb-draft:')).length"


def check(browser, origin, width, email):
    context = browser.new_context(viewport={"width": width, "height": 800})
    page = context.new_page()
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill("Ana")
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-draft-pass")
    page.locator('input[name="age"]').check()
    submit(page, "Criar workspace", "/register", origin)
    page.goto(origin + "/")
    box = page.locator("form.composer textarea")
    button = page.locator("form.composer button")
    sent = page.locator(".history article p")

    # Recarregar não perde o texto.
    box.fill("rascunho que sobrevive")
    page.reload()
    expect(box).to_have_value("rascunho que sobrevive")

    # Queda de rede antes de chegar ao servidor: nada é gravado, o texto volta e o reenvio grava uma vez.
    page.route("**/messages*", lambda route: route.abort())
    button.click()
    page.wait_for_load_state()
    page.unroute("**/messages*")
    page.goto(origin + "/")
    expect(box).to_have_value("rascunho que sobrevive")
    expect(sent).to_have_count(0)

    # Queda depois de o servidor gravar: a página confirma a chave, limpa o campo e não há segunda cópia.
    def lose_reply(route):
        route.fetch(max_redirects=0)
        route.abort()
    page.route("**/messages*", lose_reply)
    button.click()
    page.wait_for_load_state()
    page.unroute("**/messages*")
    page.goto(origin + "/")
    expect(sent).to_have_count(1)
    expect(box).to_have_value("")
    assert page.evaluate(DRAFTS) == 0

    # Envio normal e clique duplo.
    box.fill("clique duplo")
    button.dblclick()
    expect(sent).to_have_count(2)
    page.wait_for_load_state()
    page.goto(origin + "/")
    expect(sent).to_have_count(2)
    expect(box).to_have_value("")
    assert page.evaluate(DRAFTS) == 0

    # Sessão encerrada no meio: depois de entrar de novo na mesma aba, o texto está lá.
    box.fill("escrito antes de vencer")
    # Sem clique aqui: a página pode perceber o fim da sessão e remover o formulário sozinha, antes do envio.
    context.clear_cookies()
    page.goto(origin + "/login")
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-draft-pass")
    submit(page, "Entrar", "/login", origin)
    page.goto(origin + "/")
    expect(box).to_have_value("escrito antes de vencer")
    expect(sent).to_have_count(2)
    assert not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"), f"rolagem em {width}"

    # Sair apaga os rascunhos da aba.
    assert page.evaluate(DRAFTS) == 1
    if width < 720:
        page.get_by_role("button", name="Abrir navegação").or_(page.locator(".drawer-open")).first.click()
    submit(page, "Sair", "/logout", origin)
    assert page.evaluate(DRAFTS) == 0
    context.close()


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdout=subprocess.PIPE, text=True) as app, \
        sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        for width, email in ((1280, "ana@example.test"), (390, "bia@example.test")):
            check(browser, origin, width, email)
        browser.close()
        print("Envio e rascunho aprovados em 1280 e 390 px.")
    finally:
        app.terminate()
