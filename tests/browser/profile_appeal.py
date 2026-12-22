"""After npm run build: aviso e recurso de perfil de dev in Chromium at 1280 and 390 px.

Temporary PGlite database, synthetic accounts, no external request. A moderadora é definida pela entrada padrão do
servidor (TALKBYTE_FEED_MODERATORS lido em cada chamada). Set SHOTS to a directory to save screenshots.
"""
import os
import shutil
import subprocess
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, submit

SHOTS = os.environ.get("SHOTS")
SERVER = """
import { createInterface } from 'node:readline';
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
createInterface({ input: process.stdin }).on('line', async email => {
  const { rows: [row] } = await db.query('SELECT id FROM account WHERE email=$1', [email]);
  process.env.TALKBYTE_FEED_MODERATORS = row.id;
  await db.query("INSERT INTO account_totp (account_id, secret, enabled_at) VALUES ($1, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', now())", [row.id]);
  // Acesso privilegiado exige sessão aberta com fator forte (privileged.ts), como em tests/strong-session.ts.
  await db.query("UPDATE session SET auth_method = 'totp' WHERE account_id = $1", [row.id]);
  console.log('ok');
});
"""


def register(browser, origin, name, email, viewport, external):
    page = browser.new_context(viewport=viewport).new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-report-form")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    submit(page, "Criar workspace", "/register", origin)
    return page


def no_horizontal_scroll(page):
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), page.url


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        alvo = register(browser, origin, "Alvo", "alvo@example.test", {"width": 390, "height": 780}, external)
        beto = register(browser, origin, "Beto", "beto@example.test", {"width": 1280, "height": 800}, external)
        moda = register(browser, origin, "Moda", "moda@example.test", {"width": 1280, "height": 800}, external)
        app.stdin.write("moda@example.test\n")
        app.stdin.flush()
        assert app.stdout.readline().strip() == "ok"

        alvo.goto(origin + "/profile")
        alvo.get_by_label("Permitir que outras contas encontrem meu perfil").check()
        submit(alvo, "Salvar perfil", "/profile", origin)
        alvo.goto(origin + "/posts/profile")
        expect(alvo.get_by_role("heading", name="Avisos da moderação")).to_have_count(0)
        alvo.get_by_label("Título (até 60 caracteres)").fill("Oferta imperdível")
        alvo.get_by_label("Bio (até 280 caracteres)").fill("Compre agora, <b>sem</b> <script>window.hacked=1</script> custo")
        submit(alvo, "Salvar perfil", "/posts/profile", origin)
        alvo.goto(origin + "/posts/profile")
        username = alvo.get_by_role("link", name="Ver meu perfil público").get_attribute("href").rsplit("/", 1)[1]

        beto.goto(origin + f"/posts/u/{username}")
        beto.get_by_text("Denunciar perfil").click()
        beto.get_by_label("Motivo").select_option("harassment")
        submit(beto, "Enviar denúncia", f"/posts/u/{username}/report", origin)

        moda.goto(origin + "/posts/moderation")
        moda.get_by_label("Decisão").select_option("clear")
        submit(moda, "Decidir", "/posts/moderation/profile/" + moda.locator("form[action*='/moderation/profile/']").get_attribute("action").rsplit("/", 1)[1], origin)

        # A pessoa vê o aviso (390 px), com o texto removido escapado e sem quem denunciou.
        alvo.goto(origin + "/posts/profile")
        expect(alvo.get_by_role("heading", name="Avisos da moderação")).to_be_visible()
        expect(alvo.get_by_text("Perfil limpo", exact=False).first).to_be_visible()
        expect(alvo.locator(".moderation-notices blockquote")).to_contain_text("<script>window.hacked=1</script>")
        assert alvo.locator("main script, main b").count() == 0
        assert alvo.evaluate("() => window.hacked") is None
        expect(alvo.get_by_text("Beto")).to_have_count(0)
        no_horizontal_scroll(alvo)
        shot(alvo, "01-aviso-390")
        field = alvo.get_by_label("Por que esta decisão deve ser revista?", exact=False)
        field.focus()
        assert alvo.evaluate("() => getComputedStyle(document.activeElement).outlineStyle") != "none"
        field.fill("curto")
        alvo.get_by_role("button", name="Enviar recurso").click()  # validação do navegador (minlength) segura o envio
        assert "/appeal" not in alvo.url
        field.fill("A bio era uma brincadeira interna e já foi removida, peço revisão.")
        notice = alvo.locator("form[action*='/notices/']").get_attribute("action")
        submit(alvo, "Enviar recurso", notice, origin)
        expect(alvo.get_by_text("Recurso enviado à moderação.")).to_be_visible()
        expect(alvo.get_by_text("Recurso em análise pela moderação.")).to_be_visible()
        expect(alvo.get_by_role("button", name="Enviar recurso")).to_have_count(0)
        no_horizontal_scroll(alvo)
        shot(alvo, "02-recurso-enviado-390")

        # Moderação vê o recurso (1280) e aceita; só moderação vê a seção.
        expect(beto.get_by_text("Recursos de perfis")).to_have_count(0)
        moda.goto(origin + "/posts/moderation")
        expect(moda.get_by_role("heading", name="Recursos de perfis")).to_be_visible()
        expect(moda.locator("[aria-labelledby=open-appeals] blockquote").last).to_contain_text("brincadeira interna")
        no_horizontal_scroll(moda)
        shot(moda, "03-recursos-1280")
        moda.locator("[aria-labelledby=open-appeals] select").select_option("accept")
        submit(moda, "Decidir", "/posts/moderation/appeal/" + moda.locator("form[action*='/moderation/appeal/']").get_attribute("action").rsplit("/", 1)[1], origin)
        expect(moda.get_by_text("Nenhum recurso aberto.")).to_be_visible()
        expect(moda.get_by_text("aceitou o recurso de perfil de Alvo")).to_be_visible()
        shot(moda, "04-aceito-1280")

        alvo.goto(origin + "/posts/profile")
        expect(alvo.get_by_text("Recurso aceito: a decisão foi revertida.")).to_be_visible()
        expect(alvo.get_by_label("Título (até 60 caracteres)")).to_have_value("Oferta imperdível")
        no_horizontal_scroll(alvo)
        shot(alvo, "05-aceito-390")
        assert not external, external
        print("profile appeal browser OK")
    finally:
        app.terminate()
