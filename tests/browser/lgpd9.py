"""After npm run build: LGPD lacunas em Chromium a 1280 e 390 px: exportação com escopo, exceções da exclusão, representantes e envio ao agente.

Banco PGlite temporário, contas sintéticas, nenhuma requisição externa. Defina SHOTS para salvar capturas.
Rode com: python tests/browser/csp_guard.py tests/browser/lgpd9.py
"""
import os
import re
import shutil
import subprocess
import urllib.parse
import urllib.request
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
"""
BROKEN = """() => {
  const broken = [];
  for (const root of document.querySelectorAll('main')) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.parentElement.checkVisibility()) continue;
      for (const match of node.textContent.matchAll(/[^\\s\\-]+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
        const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)));
        if (lines.size > 1) broken.push(match[0]);
      }
    }
  }
  return broken;
}"""


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def check(page):
    broken = page.evaluate(BROKEN)
    assert not broken, f"palavra quebrada no meio em {page.url}: {broken}"
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), "rolagem horizontal em " + page.url


def register(browser, origin, name, email, viewport, external):
    page = browser.new_context(viewport=viewport).new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-lgpd9-form")
    page.locator("input[name=age]").check()
    submit(page, "Criar workspace", "/register", origin)
    return page


def post(url, fields, headers=None):
    request = urllib.request.Request(url, data=urllib.parse.urlencode(fields).encode(), headers=headers or {}, method="POST")
    with urllib.request.urlopen(request) as response:
        return response.read().decode()


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        for label, name, email, size in (("1280", "Ana", "ana@example.test", {"width": 1280, "height": 900}),
                                         ("390", "Beto", "beto@example.test", {"width": 390, "height": 800})):
            page = register(browser, origin, name, email, size, external)
            scope = re.search(r"workspace=([\w-]+)", page.content()).group(1)

            # Exportação com escopo.
            page.goto(origin + "/settings")
            expect(page.get_by_text("Portabilidade (art. 18, V)")).to_be_visible()
            page.get_by_role("radio", name=re.compile("Portabilidade")).check()
            page.get_by_text("Escolher partes").click()
            page.get_by_label("Publicações", exact=True).check()
            expect(page.get_by_text("Sessões").first).to_be_visible()
            check(page)
            shot(page, f"export-{label}")
            with page.expect_download() as download:
                form = page.locator('form[action="/settings/export"]')
                form.get_by_label("Senha atual").fill("synthetic-lgpd9-form")
                form.get_by_role("button", name="Baixar meus dados").click()
            body = open(download.value.path(), encoding="utf-8").read()
            assert '"mode":"portability"' in body and '"sections_included":["posts"]' in body, body[:300]

            # Exceções da exclusão.
            page.goto(origin + "/settings#delete")
            page.get_by_text("O que é apagado e o que permanece, e por quê").click()
            expect(page.get_by_text("Permanece, por quê")).to_be_visible()
            expect(page.get_by_text("ainda está em validação jurídica")).to_be_visible()
            check(page)
            shot(page, f"delete-{label}")

            # Representantes na central e no canal público.
            page.goto(origin + "/settings/privacy")
            page.get_by_text("Estou pedindo por outra pessoa").click()
            expect(page.get_by_text("a plataforma não os recebe nem guarda")).to_be_visible()
            check(page)
            shot(page, f"privacy-{label}")
            page.goto(origin + "/privacidade")
            page.get_by_text("Estou pedindo por outra pessoa").click()
            check(page)
            shot(page, f"public-{label}")

            # Agente: pareia um dispositivo sintético pela API e usa o chat.
            html = page.request.post(origin + f"/devices/pair?workspace={scope}", headers={"Origin": origin},
                                     form={"password": "synthetic-lgpd9-form"}).text()
            code = re.search(r'name="pairing-code" readonly value="([\w-]+)"', html).group(1)
            device = __import__("json").loads(post(origin + "/api/bridge/v1/pair", {"code": code, "name": "PC"}))
            post(origin + "/api/bridge/v1/agent/next", {"model": "fixture-local"}, {"Authorization": "Bearer " + device["token"]})
            page.goto(origin + f"/agent?workspace={scope}")
            expect(page.get_by_label("Nova mensagem")).to_be_visible()
            expect(page.get_by_label("Enviar sem mascarar dados pessoais")).not_to_be_checked()
            check(page)
            shot(page, f"agent-{label}")
            page.get_by_label("Nova mensagem").fill("use a senha = hunter2xyz agora")
            page.get_by_role("button", name="Solicitar aprovação").click()
            expect(page.get_by_text("parecia conter credenciais")).to_be_visible()
            check(page)
            shot(page, f"agent-blocked-{label}")
            page.goto(origin + f"/agent?workspace={scope}")
            page.get_by_label("Nova mensagem").fill("meu CPF é 529.982.247-25")
            page.get_by_role("button", name="Solicitar aprovação").click()
            expect(page.get_by_text("foi mascarado antes do envio")).to_be_visible()
            check(page)
            shot(page, f"agent-masked-{label}")
        assert not external, f"requisições externas: {external}"
        print("lgpd9 ok")
    finally:
        app.terminate()
