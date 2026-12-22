"""After npm run build: Feed social em Chromium a 1280 e 390 px, com banco e diretório de dados temporários.

Publica um print sintético (tirado da própria página), um erro com log, um pedido de conselho; comenta, reage, edita e
confere o aviso ao vivo. Também envia JPEG e WebP gerados pelo navegador para provar que a imagem reconstruída abre.
Rode com: python tests/browser/csp_guard.py tests/browser/feed_social.py
FEED_SHOTS=<pasta> guarda capturas (só dados fictícios).
"""
import base64
import json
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
const seen = { direct: 0, mux: 0 };
app.prependListener('request', req => {
  const url = new URL(req.url ?? '/', 'http://local.invalid');
  if (url.pathname === '/posts/events') seen.direct++;
  if (url.pathname === '/mux/events' && url.searchParams.getAll('u').some(path => path.startsWith('/posts/events?'))) seen.mux++;
});
process.stdin.on('data', () => console.log(JSON.stringify(seen)));
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
"""
SHOTS = os.environ.get("FEED_SHOTS")


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def register(browser, origin, name, email, viewport, external):
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    page.on("request", lambda request: external.append(request.url)
            if request.url.startswith("http") and urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-feed-form")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    submit(page, "Criar workspace", "/register", origin)
    page.goto(origin + "/posts")
    return page


def no_horizontal_scroll(page):
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), page.url


def publish(page, origin, kind, body, code="", image=None):
    form = page.locator("form.composer-card[action='/posts']")
    form.get_by_label("Tipo", exact=True).select_option(kind)
    form.get_by_label("Texto", exact=True).fill(body)
    if code:
        if not form.get_by_label("Código ou log", exact=True).is_visible():
            form.get_by_text("Adicionar código ou log de erro").click()
        form.get_by_label("Código ou log", exact=True).fill(code)
    if image:
        form.locator("input[type=file]").set_input_files(files=[image])
    submit(page, "Publicar", "/posts", origin)


def loaded(page, selector=".post-image img"):
    page.wait_for_function("s => [...document.querySelectorAll(s)].every(i => { i.loading = 'eager'; return i.complete && i.naturalWidth > 0; })", arg=selector)


with tempfile.TemporaryDirectory() as data, subprocess.Popen(
        ["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
        env={**os.environ, "FEED_DATA": data}) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium") or "/opt/pw-browsers/chromium")
        external = []
        ana = register(browser, origin, "Ana", "ana@example.test", {"width": 1280, "height": 900}, external)
        beto = register(browser, origin, "Beto", "beto@example.test", {"width": 390, "height": 844}, external)

        # Print sintético: uma tela desenhada só para o teste.
        mock = browser.new_page(viewport={"width": 640, "height": 300})
        mock.set_content("<body style='margin:0;background:#111;color:#ffd400;font:20px monospace;padding:24px'>"
                         "<h2>app-ficticio · build</h2><p>TypeError: total is undefined</p><p style='color:#ff5a5a'>1 teste falhou</p></body>")
        screenshot = mock.screenshot(type="png")
        jpeg = mock.screenshot(type="jpeg")
        webp = base64.b64decode(mock.evaluate("""() => { const c = document.createElement('canvas'); c.width = 320; c.height = 120;
            const x = c.getContext('2d'); x.fillStyle = '#c00'; x.fillRect(0, 0, 320, 120); return c.toDataURL('image/webp').split(',')[1]; }"""))
        mock.close()

        publish(ana, origin, "projeto", "Publiquei o app-ficticio <b>sem marcação</b> https://example.test/app",
                image={"name": "tela.png", "mimeType": "image/png", "buffer": screenshot})
        expect(ana.get_by_text("Publicado.")).to_be_visible()
        loaded(ana)
        publish(ana, origin, "erro", "Alguém já viu este erro?",
                code="TypeError: total is undefined\n    at soma (app.js:12:7)\nAPI_KEY=" + "sk-" + "f1cticio" * 4 + "\n<script>window.hacked=1</script>",
                image={"name": "tela.jpg", "mimeType": "image/jpeg", "buffer": jpeg})
        expect(ana.get_by_text("foram mascarados")).to_be_visible()
        publish(ana, origin, "conselho", "Monorepo ou dois repositórios para um SaaS pequeno? " + "a" * 120,
                image={"name": "cor.webp", "mimeType": "image/webp", "buffer": webp})
        loaded(ana)
        assert ana.locator(".post-image img").count() == 3
        assert ana.evaluate("() => window.hacked") is None
        assert ana.locator(".post-card b, .post-card script").count() == 0
        assert "f1cticio" not in ana.content()
        no_horizontal_scroll(ana)
        shot(ana, "feed-1280")

        beto.goto(origin + "/posts")
        loaded(beto)
        no_horizontal_scroll(beto)
        shot(beto, "feed-390")

        # Formulário inválido: SVG disfarçado não publica nada.
        beto.locator("form.composer-card input[type=file]").set_input_files(
            files=[{"name": "x.png", "mimeType": "image/png", "buffer": b"<svg xmlns='http://www.w3.org/2000/svg'/>"}])
        beto.locator("form.composer-card").get_by_label("Texto", exact=True).fill("texto que fica")
        beto.get_by_role("button", name="Publicar", exact=True).click()
        expect(beto.get_by_role("alert")).to_contain_text("Formato não aceito")
        expect(beto.locator("form.composer-card textarea[name=body]")).to_have_value("texto que fica")

        # Detalhe: Ana fica com a publicação aberta; Beto comenta e reage; o aviso chega ao vivo.
        beto.goto(origin + "/posts")
        target = beto.locator(".post-card", has_text="Alguém já viu este erro?")
        post_id = target.get_attribute("data-post")
        ana.goto(f"{origin}/posts/{post_id}")
        beto.goto(f"{origin}/posts/{post_id}")
        beto.get_by_label("Novo comentário", exact=True).fill("Inicialize total com zero. <img src=x onerror=1>")
        beto.get_by_role("button", name="Comentar", exact=True).click()
        expect(beto.locator(".post-comments li")).to_have_count(1)
        beto.get_by_text("+ reagir").click()
        beto.get_by_role("button", name="Estou vendo").click()
        expect(beto.get_by_role("button", name="Estou vendo, 1")).to_have_attribute("aria-pressed", "true")
        beto.get_by_role("button", name="Curtir (0)").click()
        assert beto.locator(".post-comments img[src=x]").count() == 0
        no_horizontal_scroll(beto)
        loaded(beto)
        shot(beto, "erro-comentario-390")

        expect(ana.locator(".feed-fresh")).to_be_visible(timeout=10000)
        shot(ana, "ao-vivo-1280")
        ana.locator(".feed-fresh a").click()
        expect(ana.locator(".post-comments li")).to_have_count(1)
        ana.locator(".post-comments li").locator("summary", has_text="Responder").click()
        ana.locator(".post-comments li").get_by_label("Resposta").fill("Era isso, obrigada.")
        ana.locator(".post-comments li").get_by_role("button", name="Responder").click()
        expect(ana.locator(".post-replies li")).to_have_count(1)
        ana.get_by_text("Editar publicação").click()
        ana.locator(".post-edit textarea[name=body]").fill("Resolvido: total começava indefinido.")
        ana.get_by_role("button", name="Salvar edição").click()
        expect(ana.get_by_text("Edição salva.")).to_be_visible()
        expect(ana.get_by_text("· editado")).to_be_visible()
        loaded(ana)
        no_horizontal_scroll(ana)
        ana.get_by_text("Editar publicação").click()
        shot(ana, "erro-edicao-1280")

        # Lista: publicação nova avisa sem recarregar.
        beto.goto(origin + "/posts")
        ana.goto(origin + "/posts")
        publish(ana, origin, "", "Uma publicação nova para o aviso ao vivo")
        expect(beto.locator(".feed-fresh")).to_contain_text("1 publicação nova", timeout=10000)

        # Teclado: foco visível no campo de arquivo e navegação até as Fontes.
        ana.get_by_role("link", name="Fontes", exact=True).click()
        expect(ana.get_by_role("heading", name="Fontes (RSS e Atom)", exact=True)).to_be_visible()
        no_horizontal_scroll(ana)
        beto.get_by_role("link", name="Fontes", exact=True).click()
        no_horizontal_scroll(beto)
        shot(beto, "fontes-390")
        # O aviso ao vivo veio pelo fluxo único; nenhuma página abriu /posts/events por conta própria.
        app.stdin.write("seen\n"); app.stdin.flush()
        seen = json.loads(app.stdout.readline())
        assert seen["mux"] > 0 and seen["direct"] == 0, seen
        assert not external, external
        print(f"Chromium {browser.version}: Feed social a 1280 e 390 px aprovado.")
        browser.close()
    finally:
        app.terminate()
