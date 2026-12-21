"""After npm run build: perfil público de dev (/posts/profile e /posts/u/<usuário>) in Chromium at 1280 and 390 px.

Temporary PGlite database, synthetic accounts, no external request. Set SHOTS to a directory to save screenshots.
"""
import os
import shutil
import subprocess
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, SERVER, submit

SHOTS = os.environ.get("SHOTS")


def register(browser, origin, name, email, viewport, external):
    page = browser.new_context(viewport=viewport).new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-profile-form")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    submit(page, "Criar workspace", "/register", origin)
    return page


def no_horizontal_scroll(page):
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), page.url


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def chips_one_line(page, selector, min_height=0):
    """Cada rótulo de linguagem fica em uma linha (sem quebra no meio da palavra), dentro da largura e com o alvo mínimo."""
    result = page.evaluate("""(selector) => [...document.querySelectorAll(selector)].map(el => {
        const text = [...el.childNodes].find(n => n.nodeType === 3 && n.textContent.trim());
        const range = document.createRange();
        range.selectNodeContents(text);
        const lines = new Set([...range.getClientRects()].map(r => Math.round(r.top)));
        const box = el.getBoundingClientRect();
        return { label: el.textContent.trim(), lines: lines.size, left: box.left, right: box.right, height: box.height, width: innerWidth };
    })""", selector)
    assert result, selector
    for item in result:
        assert item["lines"] == 1, ("quebrou", item)
        assert item["left"] >= 0 and item["right"] <= item["width"], ("fora da largura", item)
        assert item["height"] >= min_height, ("alvo pequeno", item)
    return len(result)


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        ana = register(browser, origin, "Ana", "ana@example.test", {"width": 1280, "height": 800}, external)
        beto = register(browser, origin, "Beto", "beto@example.test", {"width": 390, "height": 780}, external)

        # Ana abre o próprio perfil pelo menu do Feed e o edita pelo teclado.
        ana.goto(origin + "/posts")
        ana.get_by_role("link", name="Meu perfil").click()
        expect(ana.get_by_role("heading", name="Meu perfil de dev")).to_be_visible()
        ana.get_by_label("Título (até 60 caracteres)").fill("Backend com <b>Rust</b>")
        ana.get_by_label("Bio (até 280 caracteres)").fill("Gosto de SQL e de café. <script>window.hacked=1</script>")
        ana.get_by_label("Rust").check()
        ana.get_by_label("SQL").check()
        shot(ana, "01-editar-1280")
        # Chips de linguagem: nome inteiro numa linha em 1280, 1024, 768 e 390 px.
        for width in (1280, 1024, 768, 390):
            ana.set_viewport_size({"width": width, "height": 800})
            assert chips_one_line(ana, ".dev-language-options label", 44) >= 10
            no_horizontal_scroll(ana)
        ana.set_viewport_size({"width": 1280, "height": 800})
        ana.get_by_label("Rust").focus()
        assert ana.evaluate("() => getComputedStyle(document.querySelector('.dev-language-options label')"
                            ".closest('.dev-language-options').querySelector('label:has(:focus)')).outlineStyle") != "none"
        submit(ana, "Salvar perfil", "/posts/profile", origin)
        expect(ana.get_by_text("Perfil salvo.")).to_be_visible()
        assert ana.evaluate("() => window.hacked") is None
        assert ana.locator("main b, main script").count() == 0

        # Link na bio é recusado com mensagem acessível e o texto digitado é mantido.
        ana.get_by_label("Bio (até 280 caracteres)").fill("veja https://exemplo.test")
        ana.get_by_role("button", name="Salvar perfil", exact=True).click()
        expect(ana.get_by_role("alert")).to_contain_text("Sem links")
        expect(ana.get_by_label("Bio (até 280 caracteres)")).to_have_value("veja https://exemplo.test")
        ana.get_by_label("Bio (até 280 caracteres)").fill("Gosto de SQL e de café.")
        submit(ana, "Salvar perfil", "/posts/profile", origin)

        # Sem aceitar aparecer na busca, só Ana vê. Depois do consentimento, Beto vê, segue e volta ao perfil.
        ana.get_by_role("link", name="Ver meu perfil público").click()
        expect(ana.get_by_text("Só você vê este perfil")).to_be_visible()
        username = urlparse(ana.url).path.rsplit("/", 1)[1]
        assert beto.goto(origin + f"/posts/u/{username}").status == 404
        ana.goto(origin + "/profile")
        ana.get_by_label("Permitir que outras contas encontrem meu perfil").check()
        submit(ana, "Salvar perfil", "/profile", origin)
        ana.goto(origin + "/posts")
        ana.get_by_label("Texto", exact=True).fill("Primeiro post do perfil")
        submit(ana, "Publicar", "/posts", origin)

        beto.goto(origin + f"/posts/u/{username}")
        expect(beto.get_by_role("heading", name="Ana")).to_be_visible()
        expect(beto.get_by_text("Primeiro post do perfil")).to_be_visible()
        expect(beto.locator(".dev-languages li")).to_have_text(["Rust", "SQL"])
        no_horizontal_scroll(beto)
        for width in (1280, 1024, 768, 390):
            beto.set_viewport_size({"width": width, "height": 780})
            chips_one_line(beto, ".dev-languages li")
        beto.set_viewport_size({"width": 390, "height": 780})
        beto.get_by_role("button", name="Seguir", exact=True).first.click()
        expect(beto.get_by_text("1 seguidor", exact=True)).to_be_visible()
        expect(beto.get_by_role("button", name="Deixar de seguir").first).to_be_visible()
        # Barra do Feed: todo link visível dentro da viewport (a barra quebra linha), sem rolagem horizontal.
        links = beto.locator("header.feed-title nav a")
        assert links.count() >= 6
        for i in range(links.count()):
            box = links.nth(i).bounding_box()
            assert box and box["x"] >= 0 and box["x"] + box["width"] <= 390, (links.nth(i).inner_text(), box)
        # Botões de ação do post alinhados: mesma altura e mesmo centro vertical.
        tools = beto.locator(".post-tools").first
        boxes = [tools.locator(sel).first.bounding_box() for sel in ("button:has-text('Curtir')", "a:has-text('Comentários')", "button:has-text('Salvar')")]
        assert all(b["height"] == boxes[0]["height"] for b in boxes), boxes
        assert all(abs((b["y"] + b["height"] / 2) - (boxes[0]["y"] + boxes[0]["height"] / 2)) < 1 for b in boxes if abs(b["y"] - boxes[0]["y"]) < 2), boxes
        shot(beto, "02-perfil-390")
        ana.goto(origin + f"/posts/u/{username}")
        shot(ana, "03-perfil-1280")

        # Nome do autor no Feed leva ao perfil.
        beto.goto(origin + "/posts")
        beto.get_by_role("link", name="Ana", exact=True).first.click()
        assert beto.url.endswith(f"/posts/u/{username}")
        # Teclado: o foco fica visível no botão de seguir.
        beto.keyboard.press("Tab")
        assert beto.evaluate("() => getComputedStyle(document.activeElement).outlineStyle") != "none"
        assert not external, external
        print("devprofile browser OK")
    finally:
        app.terminate()
