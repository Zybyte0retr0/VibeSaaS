"""After npm run build: ligação de voz com 2 e 3 contas no Chromium, em 1280 e 390 px (docs/LIGACAO.md).

Banco PGlite temporário, contas sintéticas, microfone falso alimentado por um WAV gerado aqui (fala sintética e silêncio
alternados para Ana; silêncio para os outros). A foto de perfil é simulada pelo contrato (/avatars/...): GIF animado para Ana,
parada para Caio, nenhuma para Beto. Nada sai da máquina. Defina SHOTS para salvar as telas (escala 2).
"""
import math
import os
import random
import shutil
import struct
import subprocess
import tempfile
import time
import wave
import zlib
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from signup import signup
from auth_forms import ROOT

SHOTS = os.environ.get("SHOTS")
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { callsFor } from './dist/apps/web/src/calls.js';
const db = await openDatabase();
const app = createTalkByteServer(db);
callsFor(db).photos = async ids => {
  const { rows } = await db.query('SELECT id::text, name FROM account WHERE id = ANY($1::uuid[])', [ids]);
  return new Map(rows.filter(row => row.name !== 'Beto').map(row => [row.id, { v: '1', animated: row.name === 'Ana' }]));
};
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
process.stdin.on('data', async data => {
  const [command, email] = data.toString().trim().split(' ');
  if (command === 'JOIN') await db.query(`INSERT INTO membership (workspace_id, account_id, role)
    SELECT w.id, b.id, 'member' FROM workspace w JOIN account o ON o.id = w.owner_id AND o.email = 'ana@example.test', account b WHERE b.email = $1`, [email]);
  if (command === 'REMOVE') await db.query(`DELETE FROM membership m USING account b, workspace w, account o
    WHERE m.account_id = b.id AND b.email = $1 AND m.workspace_id = w.id AND w.owner_id = o.id AND o.email = 'ana@example.test'`, [email]);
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


def png(color, size=64):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    row = b"\0" + bytes(color) * size
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) + \
        chunk(b"IDAT", zlib.compress(row * size)) + chunk(b"IEND", b"")


def gif(size=64):
    """GIF animado de dois quadros (vermelho e amarelo), sem biblioteca."""
    def image(index):
        codes = []
        for i in range(size * size):
            if i % 2 == 0:
                codes.append(4)
            codes.append(index)
        codes.append(5)
        bits = count = 0
        data = bytearray()
        for code in codes:
            bits |= code << count
            count += 3
            while count >= 8:
                data.append(bits & 255)
                bits >>= 8
                count -= 8
        if count:
            data.append(bits)
        blocks = b"".join(bytes([len(data[i:i + 255])]) + data[i:i + 255] for i in range(0, len(data), 255))
        return b"\x21\xf9\x04\x00\x19\x00\x00\x00" + b"\x2c" + struct.pack("<HHHHB", 0, 0, size, size, 0) + b"\x02" + blocks + b"\x00"
    return b"GIF89a" + struct.pack("<HHBBB", size, size, 0x91, 0, 0) + bytes([255, 69, 79, 255, 213, 74, 0, 0, 0, 0, 0, 0]) + \
        b"\x21\xff\x0bNETSCAPE2.0\x03\x01\x00\x00\x00" + image(0) + image(1) + b"\x3b"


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
STATS = """async () => {
  const out = [];
  for (const pc of window.__pcs.filter(item => item.connectionState === 'connected')) {
    let bytes = 0, energy = 0, pair = '';
    const stats = await pc.getStats();
    for (const item of stats.values()) {
      if (item.type === 'inbound-rtp' && item.kind === 'audio') { bytes += item.bytesReceived; energy += item.totalAudioEnergy ?? 0; }
      if (item.type === 'candidate-pair' && item.nominated) pair = stats.get(item.localCandidateId)?.candidateType;
    }
    out.push({ bytes, energy, pair });
  }
  return out;
}"""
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


with tempfile.TemporaryDirectory() as folder, \
        subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as app, \
        sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        talking, quiet = os.path.join(folder, "fala.wav"), os.path.join(folder, "silencio.wav")
        write_wav(talking, 2.5, 3.5)
        write_wav(quiet, 0, 3)
        external, requested = [], []

        def server(command):
            app.stdin.write(command + "\n")
            app.stdin.flush()
            assert app.stdout.readline().strip() == "done"

        def avatars(route):
            url = route.request.url
            requested.append(url)
            if "/animated" in url:
                route.fulfill(body=gif(), content_type="image/gif")
            else:
                route.fulfill(body=png((60, 120, 220)), content_type="image/png")

        def register(name, viewport, audio):
            browser = pw.chromium.launch(executable_path=shutil.which("chromium") or "/opt/pw-browsers/chromium", args=[
                "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", f"--use-file-for-fake-audio-capture={audio}"])
            context = browser.new_context(viewport=viewport, device_scale_factor=2)
            context.add_init_script(INIT)
            context.route("**/avatars/**", avatars)
            context.on("request", lambda request: external.append(request.url)
                       if urlparse(request.url).netloc != urlparse(origin).netloc else None)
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
            return window

        def enter(window):
            window.get_by_role("button", name="Entrar na ligação").click()
            expect(window.locator("[data-call-live]")).to_be_visible()

        ana = register("Ana", {"width": 1280, "height": 800}, talking)
        beto = register("Beto", {"width": 390, "height": 780}, quiet)
        caio = register("Caio", {"width": 1280, "height": 800}, quiet)
        for page in (beto, caio):
            server(f"JOIN {'beto' if page is beto else 'caio'}@example.test")
            page.goto(origin + "/workspaces")
            with page.expect_navigation():
                page.get_by_role("button", name="Abrir", exact=True).click()
        ana.goto(origin + "/")
        beto.goto(origin + "/")
        expect(ana.get_by_role("link", name="Ligar")).to_be_visible()
        fits(beto)

        # Antes de entrar: aviso de IP, escolha do microfone e teste de nível.
        assert ana.evaluate("() => new Set([...document.querySelectorAll('.top-nav a')].map(item => item.offsetTop)).size === 1")
        shot(ana, "ligacao-1280-ligar")
        a = open_call(ana, "Ligar")
        expect(a.get_by_text("pode ver o seu endereço IP")).to_be_visible()
        a.get_by_role("button", name="Testar microfone").click()
        a.wait_for_function("() => document.querySelector('[data-call-level]').value > 0.1")
        assert a.locator("[data-call-mic] option").count() >= 2
        constraints = a.evaluate("() => window.__constraints")
        assert constraints["video"] is False and constraints["audio"]["echoCancellation"] and constraints["audio"]["noiseSuppression"], constraints
        shot(a, "ligacao-1280-antes")
        enter(a)
        expect(a.get_by_text("Só você por enquanto.")).to_be_visible()

        # Beto vê quem está e entra pelo celular.
        expect(beto.get_by_text("Na ligação: Ana")).to_be_visible()
        expect(beto.get_by_role("link", name="Entrar na ligação (1)")).to_be_visible()
        fits(beto)
        shot(beto, "ligacao-390-canal")
        b = open_call(beto, "Entrar na ligação (1)")
        fits(b)
        shot(b, "ligacao-390-antes")
        enter(b)
        for window, name in ((a, "Beto"), (b, "Ana")):
            expect(tile(window, name).locator(".call-connection")).to_have_text("conectado", timeout=20000)

        # O áudio chega de ponta a ponta (sem STUN nem TURN: candidatos locais).
        b.wait_for_timeout(5000)
        first = b.evaluate(STATS)
        assert len(first) == 1 and first[0]["bytes"] > 1000 and first[0]["energy"] > 0 and first[0]["pair"] in ("host", "prflx"), first
        assert a.evaluate(STATS)[0]["bytes"] > 1000

        # A foto de Ana só se mexe enquanto ela fala e volta parada. Beto, calado, nunca aparece falando.
        photo = tile(b, "Ana").locator("img")
        still = photo.get_attribute("src")
        assert photo.get_attribute("data-animated").startswith("/avatars/") and "/animated?v=1" in photo.get_attribute("data-animated")
        b.evaluate(WATCH, "Ana")
        b.wait_for_function("""() => {
          const s = window.__seen;
          const on = s.findIndex(item => item.speaking && item.src.includes('/animated'));
          return on >= 0 && s.slice(on).some(item => !item.speaking && !item.src.includes('/animated'));
        }""", timeout=20000)
        b.wait_for_function("() => window.__seen.at(-1).speaking && window.__seen.at(-1).src.includes('/animated')", timeout=10000)
        expect(tile(b, "Ana").locator(".call-talking")).to_have_text("falando")
        shot(b, "ligacao-390-falando")
        shot(a, "ligacao-1280-falando")
        expect(photo).to_have_attribute("src", still, timeout=10000)
        assert tile(b, "Beto").locator(".call-talking").text_content() == ""
        assert tile(b, "Beto").locator("img").count() == 0, "sem foto: inicial"
        assert b.locator("[aria-live] .call-talking, .call-talking[aria-live]").count() == 0

        # Mudo (atalho M): não conta como falando e a foto fica parada por um ciclo inteiro.
        a.locator("main").click(position={"x": 5, "y": 5})
        a.keyboard.press("m")
        expect(a.get_by_role("button", name="Ativar microfone (M)")).to_have_attribute("aria-pressed", "true")
        expect(tile(b, "Ana").locator(".call-muted")).to_have_text("mudo")
        b.wait_for_timeout(1000)
        b.evaluate(WATCH, "Ana")
        b.wait_for_timeout(7000)
        assert not any(item["speaking"] or "/animated" in item["src"] for item in b.evaluate("() => window.__seen"))
        a.keyboard.press("m")
        expect(tile(b, "Ana").locator(".call-muted")).to_have_text("")

        # prefers-reduced-motion: só o anel.
        b.emulate_media(reduced_motion="reduce")
        b.evaluate(WATCH, "Ana")
        b.wait_for_function("() => window.__seen.some(item => item.speaking)", timeout=10000)
        assert not any("/animated" in item["src"] for item in b.evaluate("() => window.__seen"))
        b.emulate_media(reduced_motion="no-preference")

        # Três pessoas (malha): cada uma conectada às outras duas.
        caio.goto(origin + "/")
        c = open_call(caio, "Entrar na ligação (2)")
        enter(c)
        for window in (a, b, c):
            expect(window.locator(".call-tile")).to_have_count(3)
            expect(window.locator(".call-connection").filter(has_text="conectado")).to_have_count(2, timeout=20000)
        c.wait_for_timeout(3000)
        assert all(item["bytes"] > 0 for item in c.evaluate(STATS)) and len(c.evaluate(STATS)) == 2
        assert tile(a, "Caio").locator("img").get_attribute("data-animated") is None
        tile(a, "Beto").get_by_label("Volume de Beto").fill("40")
        a.wait_for_function("() => !!document.querySelector('.call-tile.speaking')", timeout=10000)
        shot(a, "ligacao-1280-tres")
        b.wait_for_function("() => !!document.querySelector('.call-tile.speaking')", timeout=10000)
        shot(b, "ligacao-390-tres")
        for window in (a, b, c):
            fits(window)

        # A pessoa segue usando o app: navegar na janela principal não mexe na ligação.
        before = b.evaluate(STATS)
        ana.goto(origin + "/dashboard")
        ana.goto(origin + "/")
        expect(ana.get_by_role("link", name="Na ligação")).to_be_visible()
        shot(ana, "ligacao-1280-canal")
        one_line = "() => new Set([...document.querySelectorAll('.top-nav a')].map(item => item.offsetTop)).size === 1"
        assert ana.evaluate(one_line), "cabeçalho em uma linha com a ligação ativa"
        b.wait_for_timeout(2000)
        assert sum(item["bytes"] for item in b.evaluate(STATS)) > sum(item["bytes"] for item in before)
        expect(a.locator(".call-tile")).to_have_count(3)

        # Sair: o microfone para e os outros fecham a conexão.
        c.get_by_role("button", name="Sair da ligação").click()
        expect(c.get_by_text("Você saiu da ligação.")).to_be_visible()
        assert c.evaluate("() => window.__tracks.every(track => track.readyState === 'ended') && window.__pcs.every(pc => pc.connectionState === 'closed')")
        for window in (a, b):
            expect(window.locator(".call-tile")).to_have_count(2)

        # Outra janela da mesma conta derruba a anterior com aviso.
        second = beto.context.new_page()
        second.goto(b.url)
        enter(second)
        expect(b.get_by_text("Você entrou na ligação em outra janela.")).to_be_visible()
        expect(tile(a, "Beto").locator(".call-connection")).to_have_text("conectado", timeout=20000)
        b.close()
        b = second

        # Fechar a janela sai da ligação (bem antes do prazo de 30 s).
        c.close()
        b.close()
        expect(a.locator(".call-tile")).to_have_count(1, timeout=8000)
        beto.goto(origin + "/")
        b = open_call(beto, "Entrar na ligação (1)")
        enter(b)
        expect(tile(a, "Beto").locator(".call-connection")).to_have_text("conectado", timeout=20000)

        # Membro removido no meio: sai na hora e o outro fecha a conexão.
        server("REMOVE beto@example.test")
        expect(b.get_by_text("Você não tem mais acesso a esta ligação.")).to_be_visible(timeout=8000)
        expect(a.locator(".call-tile")).to_have_count(1)
        assert b.evaluate("() => window.__tracks.every(track => track.readyState === 'ended') && window.__pcs.every(pc => pc.connectionState === 'closed')")
        assert a.evaluate("() => window.__pcs.every(pc => pc.connectionState === 'closed')")
        shot(b, "ligacao-390-removido")
        a.close()
        b.close()

        # Conversa direta: chamada recebida com Entrar e Recusar, sem som.
        ana.goto(origin + "/")
        ana.get_by_role("link", name="Mensagens diretas").first.click()
        ana.locator("select[name=peer]").select_option(label="Caio")
        with ana.expect_navigation():
            ana.get_by_role("button", name="Abrir conversa").click()
        caio.goto(origin + "/")
        a = open_call(ana, "Ligar")
        enter(a)
        incoming = caio.get_by_role("alert").filter(has_text="Ana está ligando para você.")
        expect(incoming).to_be_visible()
        fits(caio)
        shot(caio, "ligacao-1280-chamada")
        caio.set_viewport_size({"width": 390, "height": 780})
        fits(caio)
        shot(caio, "ligacao-390-chamada")
        incoming.get_by_role("button", name="Recusar").click()
        expect(incoming).to_have_count(0)
        expect(a.get_by_text("Caio recusou a chamada.")).to_be_visible()
        assert requested and not external, external
        print("Ligação de voz aprovada com 2 e 3 contas em 1280 e 390 px.")
    finally:
        app.terminate()
