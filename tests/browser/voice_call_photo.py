"""After npm run build: foto de perfil na ligação de voz, duas contas no Chromium, sem nada simulado nas imagens.

Ana envia um GIF animado de 2 MB pelo formulário do Perfil; Beto a vê na ligação. Parada em silêncio, animada só enquanto Ana fala
(microfone falso com fala e silêncio alternados), parada ao silenciar e, com movimento reduzido, só o anel. Também confere o
cache privado curto de /avatars e que a troca não baixa a imagem de novo. Defina SHOTS para as telas (escala 2).
"""
import math
import os
import random
import shutil
import struct
import subprocess
import tempfile
import wave
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from signup import signup
from auth_forms import ROOT
from photos import animated_gif

SHOTS = os.environ.get("SHOTS")
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
process.stdin.on('data', async () => {
  await db.query(`INSERT INTO membership (workspace_id, account_id, role)
    SELECT w.id, b.id, 'member' FROM workspace w JOIN account o ON o.id = w.owner_id AND o.email = 'ana@example.test', account b WHERE b.email = 'beto@example.test'`);
  console.log('done');
});
"""


def write_wav(path, speech, silence, rate=48000):
    """Fala sintética: harmônicos de 140 Hz com envelope de sílabas e um pouco de ruído; depois silêncio."""
    random.seed(7)
    frames = bytearray()
    for i in range(int(rate * (speech + silence))):
        t = i / rate
        value = 0.0
        if t < speech:
            pitch = 140 + 25 * math.sin(2 * math.pi * 1.7 * t)
            tone = sum(math.sin(2 * math.pi * pitch * n * t) / n for n in range(1, 12))
            envelope = 0.55 + 0.45 * abs(math.sin(2 * math.pi * 3.5 * t))
            value = max(-1.0, min(1.0, 0.28 * tone * envelope + random.uniform(-0.02, 0.02)))
        frames += struct.pack("<h", int(value * 30000))
    with wave.open(path, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(bytes(frames))


INIT = """
(() => {
  const Native = window.RTCPeerConnection;
  window.__pcs = [];
  window.__tracks = [];
  window.RTCPeerConnection = class extends Native { constructor(...args) { super(...args); window.__pcs.push(this); } };
  const media = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
  if (media) navigator.mediaDevices.getUserMedia = async options => {
    const stream = await media(options);
    window.__tracks.push(...stream.getTracks());
    window.__constraints = options;
    return stream;
  };
})();
"""
# Registra, a cada mudança, se o bloco estava "falando" e qual imagem mostrava.
WATCH = """name => {
  const tile = [...document.querySelectorAll('.call-tile')].find(item => item.querySelector('strong').textContent.startsWith(name));
  window.__seen = [];
  const note = () => window.__seen.push({ speaking: tile.classList.contains('speaking'), src: tile.querySelector('img')?.getAttribute('src') ?? '',
    text: tile.querySelector('.call-talking').textContent });
  note();
  new MutationObserver(note).observe(tile, { subtree: true, attributes: true, childList: true, characterData: true });
}"""


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def fits(page):
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), page.url


def tile(page, name):
    return page.locator(".call-tile").filter(has=page.locator("strong", has_text=name))


# O desenho muda com o tempo? Só o miolo: o anel de quem fala passa pelos cantos da imagem.
def moves(page, image):
    image.scroll_into_view_if_needed()
    box = image.bounding_box()
    middle = {"x": box["x"] + box["width"] / 4, "y": box["y"] + box["height"] / 4, "width": box["width"] / 2, "height": box["height"] / 2}
    first = page.screenshot(clip=middle)
    for _ in range(8):
        page.wait_for_timeout(130)
        if page.screenshot(clip=middle) != first:
            return True
    return False


with tempfile.TemporaryDirectory() as folder, \
        subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as app, \
        sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        talking, quiet = os.path.join(folder, "fala.wav"), os.path.join(folder, "silencio.wav")
        write_wav(talking, 4, 4)
        write_wav(quiet, 0, 3)
        gif_path = os.path.join(folder, "foto.gif")
        with open(gif_path, "wb") as out:
            out.write(animated_gif(1024, 4))
        assert 2 * 1024 * 1024 < os.path.getsize(gif_path) < 3 * 1024 * 1024, os.path.getsize(gif_path)
        external, served = [], []

        def register(name, viewport, audio):
            browser = pw.chromium.launch(executable_path=shutil.which("chromium") or "/opt/pw-browsers/chromium", args=[
                "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", f"--use-file-for-fake-audio-capture={audio}"])
            context = browser.new_context(viewport=viewport, device_scale_factor=2)
            context.add_init_script(INIT)
            context.on("request", lambda request: external.append(request.url)
                       if urlparse(request.url).netloc != urlparse(origin).netloc else None)
            context.on("response", lambda response: served.append(response) if "/avatars/" in response.url else None)
            page = context.new_page()
            page.goto(origin + "/register")
            page.get_by_label("Nome de exibição").fill(name)
            page.get_by_label("E-mail").fill(f"{name.lower()}@example.test")
            page.get_by_label("Senha").fill("synthetic-call-form-1")
            page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
            signup(page, origin)
            return page

        def open_call(page, label):
            with page.expect_popup() as popup:
                page.get_by_role("link", name=label).click()
            window = popup.value
            window.set_viewport_size(page.viewport_size)
            window.wait_for_load_state()
            window.get_by_role("button", name="Entrar na ligação").click()
            expect(window.locator("[data-call-live]")).to_be_visible()
            return window

        ana = register("Ana", {"width": 1280, "height": 800}, talking)
        beto = register("Beto", {"width": 390, "height": 780}, quiet)
        ana.goto(origin + "/profile")
        ana.locator("[data-photo-input]").set_input_files(gif_path)
        with ana.expect_navigation():
            ana.get_by_role("button", name="Salvar foto").click()
        app.stdin.write("JOIN\n")
        app.stdin.flush()
        assert app.stdout.readline().strip() == "done"
        beto.goto(origin + "/workspaces")
        with beto.expect_navigation():
            beto.get_by_role("button", name="Abrir", exact=True).click()
        ana.goto(origin + "/")
        a = open_call(ana, "Ligar")
        beto.goto(origin + "/")
        b = open_call(beto, "Entrar na ligação (1)")
        for window, name in ((a, "Beto"), (b, "Ana")):
            expect(tile(window, name).locator(".call-connection")).to_have_text("conectado", timeout=20000)

        def speaking(window, on):
            window.wait_for_function("""on => {
              const tile = [...document.querySelectorAll('.call-tile')].find(item => item.querySelector('strong').textContent.startsWith('Ana'));
              const src = tile.querySelector('img').getAttribute('src');
              return tile.classList.contains('speaking') === on && src.includes('/animated') === on;
            }""", arg=on, timeout=20000)

        for window, size in ((a, "1280"), (b, "390")):
            photo = tile(window, "Ana").locator("img")
            expect(photo).to_be_visible()
            assert photo.evaluate("image => image.complete && image.naturalWidth > 0")
            # Começa no silêncio do ciclo, depois de uma fala.
            speaking(window, True)
            speaking(window, False)
            assert not moves(window, photo), "parada em silêncio"
            shot(window, f"ligacao-foto-{size}-silencio")
            speaking(window, True)
            assert moves(window, photo), "animada enquanto fala"
            shot(window, f"ligacao-foto-{size}-falando")
            speaking(window, False)
            assert not moves(window, photo), "parada de novo"
            fits(window)
        assert tile(b, "Beto").locator("img").count() == 0, "sem foto: inicial"

        # Mudo: um ciclo inteiro sem animar.
        a.locator("main").click(position={"x": 5, "y": 5})
        a.keyboard.press("m")
        expect(tile(b, "Ana").locator(".call-muted")).to_have_text("mudo")
        b.wait_for_timeout(1000)
        for window in (a, b):
            window.evaluate(WATCH, "Ana")
        b.wait_for_timeout(9000)
        for window in (a, b):
            assert not any(item["speaking"] or "/animated" in item["src"] for item in window.evaluate("() => window.__seen"))
        assert not moves(b, tile(b, "Ana").locator("img")), "parada no mudo"
        shot(b, "ligacao-foto-390-mudo")
        a.keyboard.press("m")

        # Movimento reduzido (sistema) e, depois, a preferência de Aparência do dispositivo: só o anel.
        for how in ("sistema", "aparencia"):
            if how == "sistema":
                b.emulate_media(reduced_motion="reduce")
            else:
                b.emulate_media(reduced_motion="no-preference")
                b.evaluate("() => { document.documentElement.dataset.motion = 'reduce'; }")
            speaking_tile = tile(b, "Ana")
            b.wait_for_timeout(500)
            b.evaluate(WATCH, "Ana")
            b.wait_for_function("() => window.__seen.some(item => item.speaking)", timeout=20000)
            expect(speaking_tile).to_have_class("call-tile speaking")
            assert not moves(b, speaking_tile.locator("img")), "parada com movimento reduzido"
            assert not any("/animated" in item["src"] for item in b.evaluate("() => window.__seen"))
            shot(b, f"ligacao-foto-390-reduzido-{how}")

        headers = [response.all_headers() for response in served if response.status == 200]
        assert headers and all(item["cache-control"] == "private, max-age=60" and item["vary"] == "Cookie" for item in headers), headers
        assert any("/animated" in response.url for response in served) and not external, external
        print(f"Foto na ligação aprovada em 1280 e 390 px ({len(served)} respostas de /avatars).")
    finally:
        app.terminate()
