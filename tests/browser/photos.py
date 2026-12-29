"""After npm run build: foto de perfil em Chromium, 1280 e 390 px, banco temporário e contas sintéticas.

Envia um GIF animado, confere a prévia, e que ele fica PARADO em canal (inclusive mensagem ao vivo), thread, conversa direta,
comunidade, Feed, Meu perfil e barra lateral: o src é sempre a versão parada, a animada nunca é pedida e o desenho não muda.
Remove a foto, confere a volta à inicial (também quando a imagem falha) e o envio sem JavaScript.
Set SHOTS to a directory to save screenshots. Rode com: python tests/browser/csp_guard.py tests/browser/photos.py
"""
import os
import shutil
import subprocess
import tempfile
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from signup import signup
from auth_forms import ROOT

SHOTS = os.environ.get("SHOTS")
# O servidor aceita pela entrada padrão o pedido de pôr uma conta no workspace de outra (o convite tem roteiro próprio).
SERVER = """
import { createInterface } from 'node:readline';
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
createInterface({ input: process.stdin }).on('line', async () => {
  const { rows: [joined] } = await db.query(`INSERT INTO membership (workspace_id, account_id, role)
    SELECT w.id, b.id, 'member' FROM account a JOIN workspace w ON w.owner_id=a.id, account b
    WHERE a.email='ana@example.test' AND b.email='bia@example.test' RETURNING workspace_id::text AS id`);
  console.log(joined.id);
});
"""


def animated_gif(side=96):
    def lzw(pixels):
        codes = []
        for index, pixel in enumerate(pixels):
            if index % 2 == 0:
                codes.append(4)
            codes.append(pixel)
        codes.append(5)
        out, bits, held = bytearray(), 0, 0
        for code in codes:
            bits |= code << held
            held += 3
            while held >= 8:
                out.append(bits & 255)
                bits >>= 8
                held -= 8
        if held:
            out.append(bits & 255)
        blocks = bytearray()
        for at in range(0, len(out), 255):
            part = out[at:at + 255]
            blocks += bytes([len(part)]) + part
        return bytes(blocks) + b"\0"

    def frame(mouth):
        pixels = []
        for y in range(side):
            for x in range(side):
                eye = side * .28 < y < side * .42 and (side * .26 < x < side * .4 or side * .6 < x < side * .74)
                lips = side * .62 < y < side * (.62 + mouth) and side * .3 < x < side * .7
                pixels.append(2 if eye or lips else 0 if (x + y) < side * 1.15 else 1)
        size = side.to_bytes(2, "little")
        return b"\x21\xf9\x04\x00\x14\x00\x00\x00\x2c\x00\x00\x00\x00" + size + size + b"\x00\x02" + lzw(pixels)

    size = side.to_bytes(2, "little")
    palette = bytes([250, 204, 21, 220, 38, 38, 12, 12, 12, 255, 255, 255])
    return b"GIF89a" + size + size + b"\x81\x00\x00" + palette + frame(.08) + frame(.24) + b"\x3b"


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"))


def check_still(page, where, expected=1):
    """Toda foto na tela: versão parada no src, carregada, e nenhuma rolagem horizontal."""
    images = page.locator(".avatar > img")
    assert images.count() >= expected, (where, images.count())
    for image in images.all():
        source = image.get_attribute("src")
        assert source.startswith("/avatars/") and "/animated" not in source, (where, source)
        assert "/animated?v=" in image.get_attribute("data-animated"), where
        if image.is_visible():
            image.evaluate("node => node.scrollIntoView({ block: 'nearest' })")
            expect(image).to_have_js_property("complete", True)
            assert image.evaluate("node => node.naturalWidth") > 0, where
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), (where, "rolagem horizontal")


def register(context, origin, name, email):
    page = context.new_page()
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-photo-form-pass")
    page.locator('input[name="age"]').check()
    signup(page, origin)
    return page


def press(page, label):
    with page.expect_navigation():
        page.get_by_role("button", name=label, exact=True).click()


def send(page, text):
    page.locator("#composer textarea").fill(text)
    with page.expect_navigation():
        page.locator("#composer button:not([type=button])").last.click()


def run(width, browser, origin, app, path):
    def context(**extra):
        made = browser.new_context(viewport={"width": width, "height": 860}, device_scale_factor=2,
                                   has_touch=width < 500, **extra)
        made.on("request", lambda request: requests.append(request.url))
        return made

    requests = []
    ana_context, bia_context = context(), context()
    ana = register(ana_context, origin, "Ana Souza", "ana@example.test")
    bia = register(bia_context, origin, "Bia Lima", "bia@example.test")
    app.stdin.write("join\n")
    app.stdin.flush()
    space = app.stdout.readline().strip()


    ana.goto(origin + "/profile")
    ana.get_by_label("Escolher imagem").set_input_files(path)
    expect(ana.locator("[data-photo-preview]")).to_be_visible()
    expect(ana.get_by_text("O GIF só se mexe enquanto você fala numa ligação.")).to_be_visible()
    ana.get_by_label("Escolher imagem").focus()
    shot(ana, f"{width}-previa")
    press(ana, "Salvar foto")
    expect(ana.get_by_text("Foto salva.")).to_be_visible()
    check_still(ana, "perfil", 1)
    photo = ana.locator(".photo-now .avatar")
    before = photo.screenshot()
    ana.wait_for_timeout(700)
    assert photo.screenshot() == before, "a foto se mexeu fora de uma ligação"
    shot(ana, f"{width}-perfil")

    ana.goto(origin + "/")
    send(ana, "mensagem um")
    expect(ana.locator(".history article", has_text="mensagem um")).to_be_visible()
    ana.reload()
    check_still(ana, "canal", 1)
    bia.evaluate("id => fetch('/workspaces/select', { method: 'POST', body: new URLSearchParams({ workspace: id }) })", space)
    bia.goto(origin + "/?workspace=" + space)
    check_still(bia, "canal de outra pessoa", 1)
    bia.wait_for_timeout(1200)
    send(ana, "chegou ao vivo")
    live = bia.locator(".history article", has_text="chegou ao vivo")
    expect(live.locator(".avatar > img")).to_have_count(1)
    check_still(bia, "mensagem ao vivo", 2)
    shot(bia, f"{width}-canal")

    bia.locator(".history article", has_text="mensagem um").locator("a.open-thread").evaluate("node => node.click()")
    bia.wait_for_url("**/threads?**")
    check_still(bia, "thread", 1)

    bia.goto(origin + "/direct?workspace=" + space)
    if width < 500:
        bia.get_by_role("button", name="Menu").click()
    bia.locator("select[name='peer']").select_option(label="Ana Souza")
    press(bia, "Abrir conversa")
    if width < 500:
        bia.get_by_role("button", name="Menu").click()
    check_still(bia, "conversa direta (barra lateral)", 1)

    ana.goto(origin + "/communities")
    ana.get_by_label("Nome", exact=True).fill("Fotos")
    ana.get_by_label("Tema", exact=True).nth(1).fill("SI")
    ana.get_by_label("Linguagem", exact=True).nth(1).fill("geral")
    ana.get_by_label("Idioma", exact=True).nth(1).fill("português")
    ana.get_by_label("Pública · entrada direta").check()
    press(ana, "Criar comunidade")
    send(ana, "na comunidade")
    expect(ana.locator(".community-history article", has_text="na comunidade").locator(".avatar > img")).to_have_count(1)
    ana.reload()
    check_still(ana, "comunidade", 1)

    ana.goto(origin + "/posts")
    ana.locator("form.composer-card textarea[name='body']").fill("Publicação sintética com foto")
    with ana.expect_navigation():
        ana.locator("form.composer-card textarea[name='body']").evaluate("node => node.form.requestSubmit()")
    check_still(ana, "Feed", 1)
    shot(ana, f"{width}-feed")
    ana.goto(origin + "/dashboard")
    check_still(ana, "dashboard (barra lateral)", 0)
    assert not [url for url in requests if "/animated" in url], "a versão animada foi pedida fora da ligação"

    # Imagem que falha: volta a inicial.
    bia.route("**/avatars/**", lambda route: route.abort())
    bia.goto(origin + "/?workspace=" + space)
    expect(bia.locator(".history .avatar > img")).to_have_count(0)
    assert bia.locator(".history .avatar").first.inner_text() == "A"
    bia.unroute("**/avatars/**")

    ana.goto(origin + "/profile")
    press(ana, "Remover foto")
    expect(ana.get_by_text("Foto removida.")).to_be_visible()
    expect(ana.locator(".avatar > img")).to_have_count(0)
    assert ana.locator(".photo-now .avatar").inner_text() == "A"

    # Sem JavaScript: o envio e a remoção são formulários comuns.
    plain = browser.new_context(viewport={"width": width, "height": 860}, java_script_enabled=False,
                                storage_state=ana_context.storage_state())
    page = plain.new_page()
    page.goto(origin + "/profile")
    page.get_by_label("Escolher imagem").set_input_files(path)
    press(page, "Salvar foto")
    expect(page.locator(".photo-now .avatar > img")).to_have_count(1)
    press(page, "Remover foto")
    for made in (plain, ana_context, bia_context):
        made.close()


def main():
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "rosto.gif")
        with open(path, "wb") as file:
            file.write(animated_gif())
        for width in (1280, 390):
            with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as app:
                try:
                    origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
                    with sync_playwright() as automation:
                        browser = automation.chromium.launch(executable_path=shutil.which("chromium"))
                        run(width, browser, origin, app, path)
                        browser.close()
                    print(f"{width} px: foto parada em todas as telas.")
                finally:
                    app.terminate()


if __name__ == "__main__":
    main()
