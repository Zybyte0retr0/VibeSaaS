"""After npm run build: Feed, parte 2 em Chromium, com duas contas (1280 e 390 px), banco e diretório temporários.

Seguir, mencionar, receber o aviso ao vivo, buscar, bloquear e desbloquear, com o contador no cabeçalho.
Rode com: python tests/browser/csp_guard.py tests/browser/feed_people.py
FEED_SHOTS=<pasta> guarda capturas (só dados fictícios).
"""
import os
import shutil
import subprocess
import tempfile
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, submit

SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
const db = await openDatabase('memory://', { keyDir: process.env.FEED_DATA });
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
"""
SHOTS = os.environ.get("FEED_SHOTS")


def shot(page, name):
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), page.url
    assert page.evaluate("() => [...document.querySelectorAll('.posts-page ul, .posts-page ol')].every(l => getComputedStyle(l).listStyleType === 'none')"), page.url
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def register(browser, origin, name, username, viewport, external):
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    page.on("request", lambda request: external.append(request.url)
            if request.url.startswith("http") and urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("Usuário (opcional)").fill(username)
    page.get_by_label("Permitir que outras contas encontrem meu perfil").check()
    page.get_by_label("E-mail").fill(username + "@example.test")
    page.get_by_label("Senha").fill("synthetic-feed-form")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    submit(page, "Criar workspace", "/register", origin)
    page.goto(origin + "/posts")
    return page


with tempfile.TemporaryDirectory() as data, subprocess.Popen(
        ["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdout=subprocess.PIPE, text=True,
        env={**os.environ, "FEED_DATA": data}) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium") or "/opt/pw-browsers/chromium")
        external = []
        ana = register(browser, origin, "Ana Ficticia", "ana-dev", {"width": 1280, "height": 900}, external)
        beto = register(browser, origin, "Beto Ficticio", "beto-dev", {"width": 390, "height": 844}, external)
        bell = beto.locator("header.feed-title [data-feed-unread]")

        # Ana fica na tela de avisos (sem lista ao vivo) e Beto no Feed.
        ana.goto(origin + "/posts/notifications")
        beto.goto(origin + "/posts")
        expect(bell).to_be_hidden()

        # Beto busca a Ana e segue.
        beto.get_by_role("navigation", name="Feed").get_by_role("link", name="Buscar").click()
        beto.get_by_role("link", name="Pessoas", exact=True).last.click()
        beto.get_by_label("Usuário ou nome").fill("ficti")
        beto.get_by_role("button", name="Buscar", exact=True).click()
        expect(beto.get_by_role("list", name="Pessoas encontradas")).to_contain_text("@ana-dev")
        shot(beto, "busca-pessoas-390")
        beto.get_by_role("link", name="Ana Ficticia").click()
        beto.get_by_role("button", name="Seguir", exact=True).click()
        expect(beto.get_by_role("button", name="Deixar de seguir")).to_be_visible()

        # O contador da Ana sobe sozinho, sem recarregar.
        badge = ana.locator("header.feed-title [data-feed-unread]")
        expect(badge).to_have_text("1", timeout=10000)
        ana.reload()
        expect(ana.get_by_text("começou a seguir você")).to_be_visible()

        # Beto menciona a Ana; aparece ao vivo, o nome vira link e não cria marcação.
        beto.goto(origin + "/posts")
        form = beto.locator("form.composer-card[action='/posts']")
        form.get_by_label("Texto", exact=True).fill("Olha isto @ana-dev <img src=x onerror=1> no projeto-ficticio")
        submit(beto, "Publicar", "/posts", origin)
        card = beto.locator(".post-card", has_text="projeto-ficticio")
        expect(card.locator("a.mention")).to_have_attribute("href", "/posts/u/ana-dev")
        assert card.locator("img[src=x]").count() == 0
        expect(badge).to_have_text("2", timeout=10000)
        ana.reload()
        expect(ana.get_by_text("mencionou você em uma publicação")).to_be_visible()
        shot(ana, "avisos-1280")
        ana.set_viewport_size({"width": 390, "height": 844})
        shot(ana, "avisos-390")
        ana.set_viewport_size({"width": 1280, "height": 900})

        # Navegação geral: o contador aparece no item Feed fora do Feed.
        ana.goto(origin + "/dashboard")
        expect(ana.locator(".top-nav [data-feed-unread]")).to_have_text("2")
        ana.screenshot(path=os.path.join(SHOTS, "dashboard-contador-1280.png")) if SHOTS else None
        ana.set_viewport_size({"width": 390, "height": 844})
        expect(ana.locator(".top-nav [data-feed-unread]")).to_be_visible()
        assert ana.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
        ana.screenshot(path=os.path.join(SHOTS, "dashboard-contador-390.png")) if SHOTS else None
        ana.set_viewport_size({"width": 1280, "height": 900})

        # Marcar um (por teclado) e depois todos.
        ana.goto(origin + "/posts/notifications")
        one = ana.get_by_role("button", name="Marcar como lido").first
        one.focus()
        assert one.evaluate("b => getComputedStyle(b).outlineStyle") != "none"
        ana.keyboard.press("Enter")
        expect(badge).to_have_text("1")
        ana.get_by_role("button", name="Marcar todos como lidos").click()
        expect(badge).to_be_hidden()

        # Busca de publicação.
        ana.get_by_role("navigation", name="Feed").get_by_role("link", name="Buscar").click()
        ana.get_by_label("Texto ou código").fill("projeto-ficticio")
        ana.get_by_role("button", name="Buscar", exact=True).click()
        expect(ana.get_by_label("Publicações encontradas")).to_contain_text("Olha isto")
        shot(ana, "busca-1280")

        # Listas de seguidores.
        ana.goto(origin + "/posts/u/ana-dev/followers")
        expect(ana.get_by_role("link", name="Beto Ficticio")).to_be_visible()
        shot(ana, "seguidores-1280")

        # Preferências separadas.
        ana.goto(origin + "/settings/notifications")
        ana.get_by_label("Curtidas e reações").uncheck()
        ana.get_by_role("button", name="Salvar avisos do Feed").click()
        expect(ana.get_by_label("Curtidas e reações")).not_to_be_checked()
        expect(ana.get_by_label("Alertar quando o limite voltar")).to_be_checked()

        # Ana bloqueia pelo Feed: os dois deixam de se ver.
        ana.goto(origin + "/posts")
        blocked = ana.locator(".post-card", has_text="projeto-ficticio")
        blocked.locator(".post-block summary").click()
        blocked.get_by_role("button", name="Bloquear Beto Ficticio").click()
        expect(ana.get_by_text("projeto-ficticio")).to_have_count(0)
        ana.goto(origin + "/posts/blocked")
        expect(ana.get_by_role("button", name="Desbloquear")).to_be_visible()
        shot(ana, "bloqueados-1280")
        beto.goto(origin + "/posts/search?type=people&q=ficti")
        expect(beto.get_by_text("Nada encontrado.")).to_be_visible()
        assert beto.goto(origin + "/posts/u/ana-dev").status == 404
        ana.get_by_role("button", name="Desbloquear").click()
        expect(ana.get_by_text("Você não bloqueou ninguém.")).to_be_visible()
        beto.goto(origin + "/posts/people")
        expect(beto.get_by_text("Você não segue ninguém.")).to_be_visible()
        shot(beto, "pessoas-390")
        assert not external, external
        print(f"Chromium {browser.version}: Feed parte 2 a 1280 e 390 px aprovado.")
        browser.close()
    finally:
        app.terminate()
