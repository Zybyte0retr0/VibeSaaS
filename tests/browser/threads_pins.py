"""After npm run build: fios nas salas de comunidade e mensagens fixadas (canal e sala) in Chromium at 1280 and 390 px.

Temporary PGlite database, synthetic accounts, no external request. Set SHOTS to a directory to save screenshots.
Verifica: responder em fio (ao vivo nas duas telas, contagem na sala), editar e remover, moderação, digitando, fixar e desafixar
(canal e sala) ao vivo, só quem administra vê os botões, nenhuma palavra de rótulo quebrada no meio e nenhuma rolagem horizontal.
Rode com: python tests/browser/csp_guard.py tests/browser/threads_pins.py
"""
import os
import re
import shutil
import subprocess
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from signup import signup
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
    SELECT w.id, b.id, 'member' FROM workspace w JOIN account o ON o.id = w.owner_id AND o.email = 'dona@example.test',
      account b WHERE b.email = 'membro@example.test'`);
  console.log('joined');
});
"""
LABELS = ".thread-link, .pin-form button, .pin-actions a, .pin-actions button, .pins h2, .thread-back a, .thread-title, .msg-actions summary, .msg-actions button, .msg-actions a.open-thread, .composer button, .read-only, .live-status"


def register(browser, origin, name, email, viewport, external):
    page = browser.new_context(viewport=viewport).new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-thread-form-pass")
    page.locator('input[name="age"]').check()
    signup(page, origin)
    return page


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def clean(page, label):
    assert not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"), f"rolagem horizontal em {label}"
    # Nenhuma palavra de rótulo da interface quebra por dentro: cada palavra ocupa um único retângulo de linha.
    broken = page.evaluate("""(selector) => {
      const out = [];
      for (const root of document.querySelectorAll(selector)) {
        const box = root.getBoundingClientRect();
        if (!box.width && !box.height) continue;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (const match of node.data.matchAll(/\\S+/g)) {
            const range = document.createRange();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
            if (new Set(rects.map(rect => Math.round(rect.top))).size > 1) out.push(match[0]);
          }
        }
      }
      return out;
    }""", LABELS)
    assert not broken, f"palavra quebrada em {label}: {broken}"


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        dona = register(browser, origin, "Dona", "dona@example.test", {"width": 1280, "height": 800}, external)
        membro = register(browser, origin, "Membro", "membro@example.test", {"width": 390, "height": 780}, external)
        app.stdin.write("JOIN\n")
        app.stdin.flush()
        assert app.stdout.readline().strip() == "joined"

        # ---- Canal do workspace: fixadas ao vivo ----
        membro.goto(origin + "/workspaces")
        with membro.expect_navigation():
            membro.get_by_role("button", name="Abrir", exact=True).click()
        dona.goto(origin + "/")
        membro.goto(origin + "/")
        membro.get_by_label("Mensagem").fill("Regra do canal: revisar antes de mesclar")
        with membro.expect_navigation():
            membro.get_by_role("button", name="Enviar").click()
        expect(dona.locator(".history article")).to_have_count(1)
        expect(membro.locator(".pin-form")).to_have_count(0)
        expect(membro.locator("[data-pins]")).to_be_hidden()
        dona.locator(".history article .pin-form button").click()  # sem script: formulário nativo; a página recarrega
        dona.wait_for_load_state()
        expect(dona.locator("[data-pins] li")).to_have_count(1)
        expect(membro.locator("[data-pins] li")).to_have_count(1)
        expect(membro.locator("[data-pins] li p")).to_have_text("Regra do canal: revisar antes de mesclar")
        expect(membro.locator("[data-pins] li button")).to_have_count(0)
        clean(dona, "canal fixada 1280")
        clean(membro, "canal fixada 390")
        shot(dona, "fixadas-1-canal-1280")
        shot(membro, "fixadas-2-canal-390")
        # Segunda mensagem ao vivo ganha o botão Fixar para quem administra; desafixar some nas duas telas.
        membro.locator(".composer textarea").fill("outra mensagem ao vivo")
        with membro.expect_navigation():
            membro.get_by_role("button", name="Enviar").click()
        expect(dona.locator(".history article")).to_have_count(2)
        expect(dona.locator(".history article").nth(1).locator(".pin-form button")).to_have_text("Fixar")
        dona.locator("[data-pins] form button").click()
        dona.wait_for_load_state()
        expect(dona.locator("[data-pins]")).to_be_hidden()
        expect(membro.locator("[data-pins]")).to_be_hidden()

        # ---- Comunidade: criar, entrar, conversar ----
        dona.get_by_role("link", name="Comunidades").first.click()
        dona.get_by_label("Nome", exact=True).fill("Dev com SI")
        dona.get_by_label("Tema", exact=True).nth(1).fill("SI e AGI")
        dona.get_by_label("Linguagem", exact=True).nth(1).fill("geral")
        dona.get_by_label("Idioma", exact=True).nth(1).fill("português")
        dona.get_by_label("Pública · entrada direta").check()
        submit(dona, "Criar comunidade", "/communities", origin)
        base = urlparse(dona.url).path
        membro.goto(origin + base)
        with membro.expect_navigation():
            membro.get_by_role("button", name="Entrar na comunidade").click()
        expect(membro.get_by_role("heading", name="# geral")).to_be_visible()
        dona.get_by_label("Mensagem").fill("Alguém já testou agentes locais?")
        with dona.expect_navigation():
            dona.get_by_role("button", name="Enviar").click()
        expect(membro.locator(".community-history article")).to_have_count(1)
        expect(membro.get_by_role("link", name="Responder")).to_have_count(1)
        expect(membro.locator(".pin-form")).to_have_count(0)
        room_url = membro.url

        # ---- Fio: a dona mantém a sala aberta numa aba e o fio em outra ----
        sala_dona = dona
        fio_dona = dona.context.new_page()
        membro.locator(".community-history article").first.hover()
        membro.get_by_role("link", name="Responder").click()
        expect(membro.get_by_role("heading", name="Respostas", exact=True)).to_be_visible()
        thread_url = membro.url
        assert "/threads/" in thread_url
        fio_dona.goto(thread_url)
        expect(fio_dona.get_by_text("Alguém já testou agentes locais?")).to_be_visible()
        membro.get_by_label("Resposta", exact=True).fill("Sim, com Ollama.")
        with membro.expect_navigation():
            membro.get_by_role("button", name="Responder", exact=True).click()
        expect(membro.locator(".community-replies article")).to_have_count(1)
        expect(fio_dona.locator(".community-replies article")).to_have_count(1)          # ao vivo
        expect(sala_dona.get_by_role("link", name="1 resposta")).to_have_count(1)       # contagem ao vivo na sala
        shot(fio_dona, "fio-1-ao-vivo-1280")
        shot(membro, "fio-2-resposta-390")
        # Digitando: o aviso é efêmero, então espera o fluxo do membro estar aberto (a presença chega por ele) antes da dona digitar.
        expect(membro.locator(".presence-online")).to_contain_text("Dona")
        dona.wait_for_timeout(2300)  # a taxa de digitação é de um aviso por conta a cada 2 s, em qualquer sala
        fio_dona.get_by_label("Resposta", exact=True).type("Qual modelo?", delay=30)
        expect(membro.locator(".presence-typing")).to_contain_text("Dona está digitando")
        shot(membro, "fio-3-digitando-390")
        fio_dona.get_by_label("Resposta", exact=True).fill("Qual modelo?")
        with fio_dona.expect_navigation():
            fio_dona.get_by_role("button", name="Responder", exact=True).click()
        expect(membro.locator(".community-replies article")).to_have_count(2)
        expect(sala_dona.get_by_role("link", name="2 respostas")).to_have_count(1)
        # Editar a própria resposta: aparece como editada nas duas telas.
        membro.locator(".community-replies article").first.hover()
        membro.locator(".community-replies article").first.get_by_text("Editar", exact=True).click()
        membro.locator(".community-replies article").first.locator("textarea").fill("Sim, com Ollama e llama.cpp.")
        with membro.expect_navigation():
            membro.locator(".community-replies article").first.get_by_role("button", name="Salvar").click()
        expect(membro.locator(".community-replies article").first).to_contain_text("(editada)")
        expect(fio_dona.locator(".community-replies article").first).to_contain_text("Sim, com Ollama e llama.cpp.")
        expect(fio_dona.locator(".community-replies article").first).to_contain_text("(editada)")
        clean(membro, "fio 390")
        clean(fio_dona, "fio 1280")
        shot(membro, "fio-4-editada-390")
        # A dona (dona da comunidade) remove a resposta do membro: some nas duas telas e a contagem cai.
        fio_dona.on("dialog", lambda dialog: dialog.accept())
        fio_dona.locator(".community-replies article").first.hover()
        fio_dona.locator(".community-replies article").first.get_by_role("button", name="Remover").click()
        fio_dona.wait_for_load_state()
        expect(membro.locator(".community-replies article").first).to_contain_text("Resposta removida")
        expect(sala_dona.get_by_role("link", name="1 resposta")).to_have_count(1)
        shot(membro, "fio-5-removida-390")
        # Membro não vê Remover nas respostas dos outros nem Fixar.
        expect(membro.locator(".community-replies article").nth(1).get_by_role("button", name="Remover")).to_have_count(0)

        # ---- Fixadas na sala ----
        membro.goto(room_url)
        sala_dona.goto(room_url)
        sala_dona.locator(".community-history article").first.hover()
        sala_dona.locator(".community-history article .pin-form button").first.click()
        sala_dona.wait_for_load_state()
        expect(sala_dona.locator("[data-pins] li")).to_have_count(1)
        expect(membro.locator("[data-pins] li")).to_have_count(1)                      # ao vivo
        expect(membro.locator("[data-pins] li p")).to_have_text("Alguém já testou agentes locais?")
        expect(membro.locator(".community-history article[data-pinned]")).to_have_count(1)
        clean(sala_dona, "sala fixada 1280")
        clean(membro, "sala fixada 390")
        shot(sala_dona, "fixadas-3-sala-1280")
        shot(membro, "fixadas-4-sala-390")
        sala_dona.locator("[data-pins] form button").click()
        sala_dona.wait_for_load_state()
        expect(sala_dona.locator("[data-pins]")).to_be_hidden()
        expect(membro.locator("[data-pins]")).to_be_hidden()
        expect(membro.locator(".community-history article[data-pinned]")).to_have_count(0)
        # Teclado: o link do fio é alcançável por Tab e abre com Enter.
        membro.locator(".thread-link").first.focus()
        membro.keyboard.press("Enter")
        expect(membro.get_by_role("heading", name="Respostas", exact=True)).to_be_visible()
        assert not external, f"requisição externa: {external}"
        browser.close()
    finally:
        app.terminate()
print("ok threads_pins")
