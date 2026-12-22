"""After npm run build: central de privacidade (LGPD) em Chromium a 1280 e 390 px.

Banco PGlite temporário, contas sintéticas, nenhuma requisição externa. Defina SHOTS para salvar capturas.
Ana é a responsável de privacidade (o servidor de teste recebe a linha "OFFICER" no stdin e define o id dela).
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
  const { rows: [ana] } = await db.query("SELECT id FROM account WHERE email = 'ana@example.test'");
  process.env.TALKBYTE_PRIVACY_OFFICERS = ana.id;
  await db.query("INSERT INTO account_totp (account_id, secret, enabled_at) VALUES ($1, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', now())", [ana.id]);
  // Acesso privilegiado exige sessão aberta com fator forte (privileged.ts), como em tests/strong-session.ts.
  await db.query("UPDATE session SET auth_method = 'totp' WHERE account_id = $1", [ana.id]);
  console.log('officer');
});
"""


def register(browser, origin, name, email, viewport, external):
    page = browser.new_context(viewport=viewport).new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-privacy-form")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    submit(page, "Criar workspace", "/register", origin)
    return page


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


BROKEN = """() => {
  const broken = [];
  for (const cell of document.querySelectorAll('.privacy-table th, .privacy-table td, .privacy-table caption')) {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of node.textContent.matchAll(/\\S+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
        const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)));
        if (lines.size > 1) broken.push(match[0]);
      }
    }
  }
  return broken;
}"""


def no_broken_words(page):
    broken = page.evaluate(BROKEN)
    assert not broken, f"palavra quebrada no meio em {page.url}: {broken}"


def no_overflow(page):
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), page.url


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        ana = register(browser, origin, "Ana", "ana@example.test", {"width": 1280, "height": 900}, external)
        beto = register(browser, origin, "Beto", "beto@example.test", {"width": 390, "height": 800}, external)
        app.stdin.write("OFFICER\n")
        app.stdin.flush()
        assert app.stdout.readline().strip() == "officer"

        # Configurações aponta para a central.
        ana.goto(origin + "/settings")
        ana.get_by_role("link", name="Abrir a central de privacidade").click()
        expect(ana.get_by_role("heading", name="Privacidade e segurança", level=1)).to_be_visible()
        expect(ana.get_by_text("Documentos em validação jurídica")).to_be_visible()
        shot(ana, "privacidade-1280-central")

        # Preferência: desativar a presença gera um registro no histórico.
        ana.locator("form.pref", has_text="Aparecer online").get_by_role("button", name="Desativar").click()
        expect(ana.get_by_text("Alteração registrada.")).to_be_visible()
        expect(ana.locator("#history tbody tr").first).to_contain_text("Revogado")
        no_overflow(ana)
        no_broken_words(ana)

        # Solicitação autenticada.
        ana.get_by_label("O que você quer pedir").select_option("access")
        ana.get_by_label("Detalhes (opcional, até 1500 caracteres)").fill("Quero uma cópia dos meus dados.")
        submit(ana, "Abrir solicitação", "/settings/privacy/requests", origin)
        expect(ana.get_by_text("Solicitação registrada. Protocolo:")).to_be_visible()
        shot(ana, "privacidade-1280-solicitacao")

        # Canal público, sem login (celular).
        visitor = browser.new_context(viewport={"width": 390, "height": 800}).new_page()
        visitor.on("request", lambda request: external.append(request.url)
                   if urlparse(request.url).netloc != urlparse(origin).netloc else None)
        visitor.goto(origin + "/privacidade")
        visitor.get_by_label("O que você quer pedir").first.select_option("elimination")
        visitor.get_by_label("Descreva o pedido (até 1500 caracteres)").fill("Não consigo entrar e quero apagar a conta.")
        with visitor.expect_response(lambda r: r.url == origin + "/privacidade/solicitar" and r.request.method == "POST") as event:
            visitor.get_by_role("button", name="Enviar solicitação", exact=True).click()
        assert event.value.status == 201
        expect(visitor.get_by_text("aparece só esta vez")).to_be_visible()
        no_overflow(visitor)
        shot(visitor, "privacidade-390-publico")
        protocol = visitor.locator(".recovery code").first.inner_text()
        code = visitor.locator(".recovery code").nth(1).inner_text()
        visitor.get_by_label("Protocolo").fill(protocol)
        visitor.get_by_label("Código de acompanhamento").fill(code)
        visitor.get_by_role("button", name="Ver andamento").click()
        expect(visitor.get_by_text("Recebida").first).to_be_visible()

        # Responsável: fila, resposta fundamentada.
        ana.goto(origin + "/settings/privacy")
        ana.get_by_role("link", name="Abrir a fila").click()
        expect(ana.get_by_text("Fila de solicitações LGPD").first).to_be_visible()
        shot(ana, "privacidade-1280-fila")
        no_broken_words(ana)
        expect(ana.locator("strong.late")).to_have_count(0)  # 0 vencida(s) não fica vermelho
        ana.get_by_role("link", name=protocol).click()
        ana.get_by_label("Resposta fundamentada").fill("Atendido: a conta e os dados foram tratados conforme o pedido.")
        ana.get_by_label("Decisão").select_option("answered")
        submit(ana, "Registrar", f"/settings/privacy/queue/{protocol}/decide", origin)
        visitor.reload()
        visitor.goto(visitor.url)
        expect(visitor.get_by_text("Respondida").first).to_be_visible()
        expect(visitor.get_by_text("Atendido: a conta")).to_be_visible()
        shot(visitor, "privacidade-390-acompanhar")
        # Fila no celular (Ana em 390 px), sem palavra quebrada.
        ana.set_viewport_size({"width": 390, "height": 800})
        ana.goto(origin + "/settings/privacy/queue?all=1")
        no_broken_words(ana)
        shot(ana, "privacidade-390-fila")
        ana.goto(origin + "/settings/privacy")
        no_broken_words(ana)

        # Celular: central e sessões sem rolagem horizontal; Beto não vê a fila.
        beto.goto(origin + "/settings/privacy")
        expect(beto.get_by_role("heading", name="Sessões ativas (dispositivos conectados)")).to_be_visible()
        no_overflow(beto)
        shot(beto, "privacidade-390-central")
        no_broken_words(beto)
        assert beto.goto(origin + "/settings/privacy/queue").status == 404
        assert not external, external
        print("Central de privacidade aprovada em 1280 e 390 px.")
    finally:
        app.terminate()
