"""After npm run build: 2FA no login, QR de ativação e dispositivos lembrados in Chromium at 1280 and 390 px.

Temporary PGlite database, synthetic accounts, no external request. Set SHOTS to a directory to save screenshots.
Fluxo por viewport (62 s de pausa entre os dois por causa do limite de 15 requisições por minuto por IP): cadastro, ativar 2FA lendo o QR (o SVG renderizado é fotografado, amostrado módulo a módulo e decodificado por
tests/qr-decode.ts, que não importa o codificador), sair, entrar com código + lembrar, sair, entrar só com a senha, remover o
dispositivo em Configurações, entrar pedindo código de novo e usar um código de recuperação (consumido).
O segredo TOTP é gerado no teste e nunca é um segredo real.
Rode com: python tests/browser/csp_guard.py tests/browser/twofa_login.py
"""
import base64
import hashlib
import hmac
import os
import re
import shutil
import struct
import subprocess
import time
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, submit

SHOTS = os.environ.get("SHOTS")
PASSWORD = "synthetic-twofa-login-pass"
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
"""
DECODE = """
import { decodeQr, parseMatrix } from './tests/qr-decode.ts';
let text = '';
for await (const chunk of process.stdin) text += chunk;
const result = decodeQr(parseMatrix(text));
console.log(JSON.stringify(result));
"""


def totp(secret, step):
    key = base64.b32decode(secret.replace(" ", "").upper())
    mac = hmac.new(key, struct.pack(">Q", step), hashlib.sha1).digest()
    offset = mac[19] & 15
    return f"{(struct.unpack('>I', mac[offset:offset + 4])[0] & 0x7fffffff) % 10**6:06d}"


class Clock:
    """Cada passo TOTP vale uma vez (anti-replay): entrega o próximo passo livre, esperando a janela de ±1 se preciso."""

    def __init__(self):
        self.last = 0

    def next(self, secret):
        step = max(self.last + 1, int(time.time() // 30))
        while step > int(time.time() // 30) + 1:
            time.sleep(1)
        self.last = step
        return totp(secret, step)


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def no_overflow(page, label):
    wide = page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth")
    assert not wide, f"rolagem horizontal em {label}"


def leave(page, origin):
    status = page.evaluate("fetch('/logout', { method: 'POST', redirect: 'manual' }).then(r => r.type)")
    assert status in ("opaqueredirect", "basic"), status
    page.goto(origin + "/login")


def decode_qr(page, expected_prefix):
    """Fotografa o SVG renderizado, amostra o centro de cada módulo e decodifica com o decodificador de testes."""
    svg = page.locator("svg.qr")
    box = svg.bounding_box()
    view = svg.evaluate("el => el.viewBox.baseVal.width")
    png = svg.screenshot()
    from io import BytesIO
    from PIL import Image
    image = Image.open(BytesIO(png)).convert("L")
    total = int(view)
    size = total - 8
    rows = []
    for y in range(size):
        row = ""
        for x in range(size):
            px = int((x + 4 + 0.5) * image.width / total)
            py = int((y + 4 + 0.5) * image.height / total)
            row += "#" if image.getpixel((px, py)) < 128 else "."
        rows.append(row)
    out = subprocess.run(["node", "--input-type=module", "-e", DECODE], cwd=ROOT, input="\n".join(rows), text=True,
                         capture_output=True, check=True).stdout
    import json
    result = json.loads(out)
    assert result["errors"] == 0, result
    assert result["text"].startswith(expected_prefix), result["text"]
    assert box["width"] >= 150, box
    return result


def flow(browser, origin, who, viewport, external):
    page = browser.new_context(viewport=viewport).new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    email = f"{who}@example.test"
    tag = f"{who}-{viewport['width']}"
    clock = Clock()
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(who.capitalize())
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(PASSWORD)
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    submit(page, "Criar workspace", "/register", origin)

    # 1. Ativar com QR
    page.goto(origin + "/settings")
    page.locator('form[action="/settings/2fa/start"] input[name=password]').fill(PASSWORD)
    page.get_by_role("button", name="Ativar verificação em duas etapas").click()
    expect(page.locator("svg.qr")).to_be_visible()
    shot(page, f"{tag}-1-ativar-qr")
    no_overflow(page, "ativação")
    secret = page.locator("#totp-key").inner_text().replace(" ", "")
    assert re.fullmatch(r"[A-Z2-7]{32}", secret), "chave em texto continua visível"
    decoded = decode_qr(page, "otpauth://totp/TalkByte:")
    assert f"secret={secret}" in decoded["text"] and "issuer=TalkByte&algorithm=SHA1&digits=6&period=30" in decoded["text"]
    page.get_by_label("Código de 6 dígitos do aplicativo").fill(clock.next(secret))
    page.get_by_role("button", name="Confirmar e ativar").click()
    expect(page.locator(".recovery-codes li").first).to_be_visible()
    codes = [item.inner_text() for item in page.locator(".recovery-codes code").all()]
    assert len(codes) == 8
    shot(page, f"{tag}-2-codigos")

    # 2. Sair e entrar com o código, lembrando o dispositivo
    leave(page, origin)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(PASSWORD)
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    with page.expect_response(lambda r: r.url == origin + "/login" and r.request.method == "POST"):
        page.get_by_role("button", name="Entrar", exact=True).click()
    page.wait_for_url(origin + "/login/code")
    expect(page.get_by_role("heading", name="Código do autenticador")).to_be_visible()
    field = page.get_by_label("Código de 6 dígitos do aplicativo")
    assert field.get_attribute("inputmode") == "numeric" and field.get_attribute("autocomplete") == "one-time-code"
    shot(page, f"{tag}-3-codigo")
    no_overflow(page, "página do código")
    field.fill("000000")
    page.get_by_role("button", name="Entrar", exact=True).click()
    expect(page.get_by_text("Restam 4 tentativas")).to_be_visible()
    shot(page, f"{tag}-4-codigo-errado")
    page.get_by_label("Código de 6 dígitos do aplicativo").fill(clock.next(secret))
    page.get_by_label("Lembrar este dispositivo por 30 dias").check()
    with page.expect_response(lambda r: r.url == origin + "/login/code" and r.request.method == "POST") as event:
        page.get_by_role("button", name="Entrar", exact=True).click()
    assert event.value.status == 303, event.value.status
    expect(page.locator('form[action="/logout"]')).to_have_count(1)
    assert any(c["name"].startswith("tb_td_") and c["httpOnly"] and c["sameSite"] == "Strict" for c in page.context.cookies())

    # 3. Entrar só com a senha
    leave(page, origin)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(PASSWORD)
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    submit(page, "Entrar", "/login", origin)
    expect(page.locator('form[action="/logout"]')).to_have_count(1)
    assert "/login/code" not in page.url

    # 4. Remover o dispositivo em Configurações
    page.goto(origin + "/settings#trusted")
    expect(page.get_by_role("heading", name="Dispositivos lembrados")).to_be_visible()
    expect(page.locator(".trusted-list li")).to_have_count(1)
    shot(page, f"{tag}-5-dispositivos")
    no_overflow(page, "dispositivos lembrados")
    page.locator(".trusted-list").get_by_role("button", name=re.compile("^Remover ")).click()
    expect(page.get_by_text("Nenhum dispositivo lembrado.")).to_be_visible()
    shot(page, f"{tag}-6-removido")

    # 5. De novo pede o código; usa um código de recuperação (uso único)
    leave(page, origin)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(PASSWORD)
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    with page.expect_response(lambda r: r.url == origin + "/login" and r.request.method == "POST"):
        page.get_by_role("button", name="Entrar", exact=True).click()
    page.wait_for_url(origin + "/login/code")
    page.get_by_role("link", name="Usar código de recuperação").click()
    page.get_by_label(re.compile("Código de recuperação")).fill(codes[0])
    shot(page, f"{tag}-7-recuperacao")
    with page.expect_response(lambda r: r.url == origin + "/login/code" and r.request.method == "POST") as event:
        page.get_by_role("button", name="Entrar", exact=True).click()
    assert event.value.status == 303
    expect(page.locator('form[action="/logout"]')).to_have_count(1)
    leave(page, origin)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(PASSWORD)
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    with page.expect_response(lambda r: r.url == origin + "/login" and r.request.method == "POST"):
        page.get_by_role("button", name="Entrar", exact=True).click()
    page.get_by_role("link", name="Usar código de recuperação").click()
    page.get_by_label(re.compile("Código de recuperação")).fill(codes[0])
    with page.expect_response(lambda r: r.url == origin + "/login/code" and r.request.method == "POST") as event:
        page.get_by_role("button", name="Entrar", exact=True).click()
    assert event.value.status == 401, "o código de recuperação só vale uma vez"
    expect(page.get_by_text("Código inválido ou já usado")).to_be_visible()
    shot(page, f"{tag}-8-recuperacao-usada")
    print(f"{who} ({viewport['width']} px): QR decodificado, login com código, lembrar, remover e recuperação aprovados.")


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdout=subprocess.PIPE, text=True) as app, \
        sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        flow(browser, origin, "ana", {"width": 1280, "height": 800}, external)
        time.sleep(62)  # o limite de autenticação é de 15 requisições por minuto por IP; o segundo viewport começa em janela nova
        flow(browser, origin, "beto", {"width": 390, "height": 780}, external)
        assert not external, f"requisições externas: {external}"
        browser.close()
    finally:
        app.terminate()
