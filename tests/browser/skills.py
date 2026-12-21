"""After npm run build: Repertório de skills (/skills) in Chromium at desktop and 390 px with a temporary PGlite database.

Publishes a skill, checks that hostile text stays inert, downloads the exact bytes, shares publicly and
that no external request is ever made. Nothing is executed or installed by the page.
"""
import shutil
import subprocess
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, SERVER, submit

HOSTILE = '<script>window.hacked=1</script> "q" </pre><b>x</b>'
SKILL = f"---\nname: revisor\ndescription: Revisa código <i>com cuidado</i>\n---\n# Revisor\n{HOSTILE}\n"


def register(browser, origin, name, email, viewport, external):
    context = browser.new_context(viewport=viewport, accept_downloads=True)
    page = context.new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-skills-form")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    submit(page, "Criar workspace", "/register", origin)
    return page


def no_horizontal_scroll(page):
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), page.url


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        ana = register(browser, origin, "Ana", "ana@example.test", {"width": 1280, "height": 800}, external)
        beto = register(browser, origin, "Beto", "beto@example.test", {"width": 390, "height": 780}, external)

        ana.get_by_role("link", name="Skills", exact=True).click()
        expect(ana.get_by_role("heading", name="Catálogo de skills")).to_be_visible()
        expect(ana.get_by_text("Nenhuma skill pública por aqui.")).to_be_visible()
        ana.get_by_role("link", name="Nova skill").click()

        # Sem licença o navegador nem envia; com tudo preenchido, publica como privada.
        ana.get_by_label("SKILL.md (comece").fill(SKILL)
        ana.get_by_role("button", name="Publicar skill").click()
        assert ana.url.endswith("/skills/new"), ana.url
        ana.get_by_label("Licença (obrigatória)").select_option("MIT")
        ana.get_by_text("Arquivos de apoio").click()
        ana.get_by_label("Caminho 1").fill("ref/guia.md")
        ana.get_by_label("Conteúdo 1").fill("# Guia\nsegunda linha")
        submit(ana, "Publicar skill", "/skills", origin)
        expect(ana.get_by_role("heading", name="revisor")).to_be_visible()
        assert ana.evaluate("() => window.hacked") is None
        assert ana.locator("main b, main i, main script").count() == 0
        assert HOSTILE in ana.locator("pre code").first.inner_text() or HOSTILE in ana.locator("main").inner_text()
        no_horizontal_scroll(ana)
        skill_url = ana.url

        # Privada: outra conta recebe o 404 do servidor.
        beto.goto(skill_url)
        expect(beto.get_by_text("Skill indisponível.")).to_be_visible()
        beto.goto(origin + "/skills")
        expect(beto.get_by_text("Nenhuma skill pública por aqui.")).to_be_visible()

        ana.get_by_label("Compartilhamento").first.select_option("public")
        ana.get_by_role("button", name="Salvar", exact=True).click()
        ana.wait_for_url(skill_url)

        beto.goto(origin + "/skills")
        no_horizontal_scroll(beto)
        beto.get_by_label("Buscar").fill("REVIS")
        beto.get_by_label("Ferramenta").select_option("codex")
        beto.get_by_role("button", name="Filtrar").click()
        expect(beto.get_by_role("link", name="revisor")).to_be_visible()
        beto.get_by_role("link", name="revisor").click()
        expect(beto.get_by_role("heading", name="revisor")).to_be_visible()
        assert beto.locator("textarea").count() == 0
        beto.keyboard.press("Tab")
        assert beto.evaluate("() => getComputedStyle(document.activeElement).outlineStyle") != "none"
        no_horizontal_scroll(beto)

        beto.get_by_role("link", name="Exportar esta versão").click()
        expect(beto.get_by_text(".claude/skills/revisor/").first).to_be_visible()
        expect(beto.get_by_text(".agents/skills/revisor/").first).to_be_visible()
        no_horizontal_scroll(beto)
        with beto.expect_download() as download:
            beto.get_by_role("link", name="SKILL.md", exact=True).first.click()
        path = download.value.path()
        assert open(path, "rb").read() == SKILL.encode("utf-8")
        assert download.value.suggested_filename == "SKILL.md"
        assert beto.evaluate("() => window.hacked") is None

        # Nova versão pelo dono e diferença.
        ana.goto(skill_url)
        ana.get_by_label("SKILL.md (comece").fill(SKILL.replace("# Revisor", "# Revisor 2"))
        submit(ana, "Publicar nova versão", skill_url.replace(origin, "") + "/versions", origin)
        expect(ana.get_by_text("Versão publicada.")).to_be_visible()
        ana.get_by_role("link", name="diferença com v1").click()
        expect(ana.get_by_text("+ # Revisor 2")).to_be_visible()
        no_horizontal_scroll(ana)

        beto.goto(skill_url)
        beto.get_by_text("Denunciar").first.click()
        beto.get_by_role("button", name="Enviar denúncia").click()
        expect(beto.get_by_text("Denúncia enviada.")).to_be_visible()
        beto.goto(origin + "/skills/moderation")
        expect(beto.get_by_text("Página indisponível.")).to_be_visible()

        for theme in ("light", "contrast", "classic"):
            ana.goto(origin + "/settings")
            ana.locator(f'input[value="{theme}"]').check()
            submit(ana, "Salvar tema", "/settings", origin)
            ana.goto(skill_url)
            expect(ana.locator("html")).to_have_attribute("data-theme", theme)
            no_horizontal_scroll(ana)

        assert not external, f"pedidos externos: {external}"
        print(f"Chromium {browser.version}: Skills aprovado em 1280 px e 390 px.")
        browser.close()
    finally:
        app.terminate()
