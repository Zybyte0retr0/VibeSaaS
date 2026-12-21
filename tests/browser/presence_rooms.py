"""After npm run build: presença e "digitando…" em thread e em sala de comunidade, Chromium a 1280 e 390 px.

Banco PGlite temporário, contas sintéticas, nenhuma requisição externa. SHOTS=<pasta> salva capturas.
O servidor de teste lê "JOIN" do stdin: coloca Beto no workspace de Ana e cria uma mensagem-mãe; devolve a URL da thread.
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
  const { rows: [row] } = await db.query(`
    WITH ws AS (SELECT w.id FROM workspace w JOIN account o ON o.id = w.owner_id AND o.email = 'ana@example.test'),
    ch AS (SELECT c.id, c.workspace_id FROM channel c JOIN ws ON ws.id = c.workspace_id ORDER BY c.name LIMIT 1),
    msg AS (INSERT INTO message (channel_id, author_id, body)
      SELECT ch.id, a.id, 'Mensagem sintética para a thread' FROM ch, account a WHERE a.email = 'ana@example.test' RETURNING id)
    SELECT ch.workspace_id AS workspace, ch.id AS channel, msg.id::text AS message FROM ch, msg`);
  console.log(JSON.stringify(row));
});
"""


def register(browser, origin, name, email, viewport, external):
    page = browser.new_context(viewport=viewport).new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-presence-form")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    submit(page, "Criar workspace", "/register", origin)
    return page


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def fits(page):
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), page.url


def typing_cycle(writer, reader, label, tag):
    """Quem escreve digita; o outro vê o aviso (região polite) e ele some ao enviar."""
    writer.get_by_role("textbox", name=label).type("oi", delay=50)
    expect(reader.locator(".presence-typing")).to_have_text("Beto está digitando…")
    assert reader.locator(".presence-typing").get_attribute("aria-live") == "polite"
    shot(reader, tag + "-1280-typing")
    shot(writer, tag + "-390-writer")


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        import json
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        ana = register(browser, origin, "Ana", "ana@example.test", {"width": 1280, "height": 800}, external)
        beto = register(browser, origin, "Beto", "beto@example.test", {"width": 390, "height": 780}, external)
        app.stdin.write("JOIN\n")
        app.stdin.flush()
        info = json.loads(app.stdout.readline())
        thread = f"/threads?workspace={info['workspace']}&channel={info['channel']}&message={info['message']}"
        beto.goto(origin + "/workspaces")
        with beto.expect_navigation():
            beto.get_by_role("button", name="Abrir", exact=True).click()

        # Thread.
        ana.goto(origin + thread)
        beto.goto(origin + thread)
        expect(ana.locator("[data-presence] .presence-online")).to_contain_text("2 pessoas online: Ana, Beto")
        expect(beto.locator("[data-presence] .presence-online")).to_contain_text("2 pessoas online")
        shot(ana, "thread-1280-online")
        shot(beto, "thread-390-online")
        typing_cycle(beto, ana, "Resposta", "thread")
        beto.get_by_role("button", name="Responder").click()
        expect(ana.locator(".presence-typing")).to_have_text("")
        fits(ana)
        fits(beto)

        # Sala de comunidade.
        ana.goto(origin + "/communities")
        ana.get_by_label("Nome", exact=True).fill("Sala Viva")
        ana.get_by_label("Tema", exact=True).nth(1).fill("teste")
        ana.get_by_label("Linguagem", exact=True).nth(1).fill("geral")
        ana.get_by_label("Idioma", exact=True).nth(1).fill("português")
        ana.get_by_label("Descrição").fill("Comunidade sintética")
        ana.get_by_label("Pública · entrada direta").check()
        submit(ana, "Criar comunidade", "/communities", origin)
        expect(ana.get_by_role("heading", name="# geral")).to_be_visible()
        base = urlparse(ana.url).path
        beto.goto(origin + base)
        submit(beto, "Entrar na comunidade", base + "/join", origin)
        expect(beto.get_by_role("heading", name="# geral")).to_be_visible()
        ana.goto(origin + base)
        expect(ana.locator("[data-presence] .presence-online")).to_contain_text("2 pessoas online: Ana, Beto")
        expect(beto.locator("[data-presence] .presence-online")).to_contain_text("2 pessoas online")
        shot(ana, "community-1280-online")
        shot(beto, "community-390-online")
        beto.wait_for_timeout(2200)  # a taxa por conta (2 s) vale entre salas
        typing_cycle(beto, ana, "Mensagem", "community")
        beto.get_by_role("textbox", name="Mensagem").fill("Olá da sala")
        beto.get_by_role("button", name="Enviar").click()
        expect(ana.get_by_text("Olá da sala")).to_be_visible(timeout=8000)
        expect(ana.locator(".presence-typing")).to_have_text("")
        fits(ana)
        fits(beto)
        assert not external, external
        print("Presença em thread e sala de comunidade aprovada em 1280 e 390 px.")
    finally:
        app.terminate()
