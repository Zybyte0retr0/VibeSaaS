"""After npm run build: ligar o celular ao computador (A2) em Chromium, computador a 1280 px e celular a 390 px.

PGlite temporário, contas e textos sintéticos, Bridge real (protocolo v2) com modelo simulado, sem requisição externa. SHOTS=<pasta> salva capturas.
Verifica código e QR, Permitir explícito, chat pelo celular com aprovação no computador, corte na revogação, teclado e sem rolagem horizontal.
Rode com: python tests/browser/csp_guard.py tests/browser/device_link.py
"""
import os, shutil, socket, subprocess
from urllib.parse import urlparse
from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, submit

SHOTS = os.environ.get("SHOTS")

# Um endereço de rede desta máquina (como o celular usaria); sem rede, cai no loopback.
def address():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("192.0.2.1", 9))
            return probe.getsockname()[0]
    except OSError:
        return "127.0.0.1"

HOST = address()
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { hashToken } from './dist/apps/web/src/auth.js';
import { executeRemoteAgent } from './apps/bridge/adapters/remote-agent.mjs';
import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
const db = await openDatabase();
const app = createTalkByteServer(db);
let origin;
const host = process.argv[1];
app.listen(0, host, () => { origin = `http://${host}:${app.address().port}`; console.log(app.address().port); });
const adapter = { async *streamText({ signal, beforeSend }) {
  await beforeSend();
  yield { type: 'text', text: 'Resposta simulada para o celular. ' };
  for (let n = 1; n <= 4; n++) { await wait(300, undefined, { signal }); yield { type: 'text', text: 'Trecho ' + n + '. ' }; }
} };
process.stdin.once('data', async () => {
  const { rows: [w] } = await db.query('SELECT id FROM workspace');
  for (const [name, model] of [['PC de casa', 'llama3.2:3b'], ['Notebook do trabalho', 'qwen2.5-coder:7b']]) {
    const token = randomBytes(32).toString('base64url');
    await db.query('INSERT INTO device (workspace_id, name, token_hash) VALUES ($1, $2, $3)', [w.id, name, hashToken(token)]);
    const request = (endpoint, fields) => fetch(origin + '/api/bridge/v1/agent/' + endpoint, { method: 'POST', body: new URLSearchParams(fields), headers: { Authorization: 'Bearer ' + token } });
    (async () => { for (;;) {
      await executeRemoteAgent({ request, adapter, model, approve: async () => { await wait(2500); return true; } }).catch(() => {});
      await wait(300);
    } })();
  }
  console.log(w.id);
});
"""

def shot(page, name, full=True):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=full)

def no_overflow(page, label):
    assert not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"), "rolagem horizontal em " + label

def focus_visible(page, locator, label):
    locator.focus()
    page.keyboard.press("Shift+Tab")
    page.keyboard.press("Tab")
    style = locator.evaluate("e => { const s = getComputedStyle(e); return s.outlineStyle + ' ' + s.outlineWidth + ' ' + s.boxShadow }")
    assert not style.startswith("none 0px none") and not style.startswith("none"), f"foco invisível em {label}: {style}"

with subprocess.Popen(["node", "--input-type=module", "-e", SERVER, HOST], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://{HOST}:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium") or "/opt/pw-browsers/chromium", args=["--no-proxy-server"])
        external, errors = [], []
        def watch(page):
            page.on("request", lambda r: external.append(r.url) if urlparse(r.url).netloc != urlparse(origin).netloc else None)
            page.on("pageerror", lambda e: errors.append(str(e)))
            return page
        pc = watch(browser.new_context(viewport={"width": 1280, "height": 900}).new_page())
        phone = watch(browser.new_context(viewport={"width": 390, "height": 780}, is_mobile=True, has_touch=True).new_page())

        pc.goto(origin + "/register")
        pc.get_by_label("Nome de exibição").fill("Ana")
        pc.get_by_label("E-mail").fill("ana@example.test")
        pc.get_by_label("Senha").fill("synthetic-edit-form-pass")
        pc.locator('input[name="age"]').check()
        submit(pc, "Criar workspace", "/register", origin)
        app.stdin.write("SEED\n"); app.stdin.flush()
        ws = app.stdout.readline().strip()
        pc.wait_for_timeout(800)

        pc.goto(origin + "/settings")
        pc.get_by_role("link", name="Ligar o celular ao computador").click()
        expect(pc.get_by_role("heading", level=1)).to_have_text("Aparelhos ligados")
        pc.get_by_label("Computador que o celular vai ver").select_option(label="PC de casa · " + pc.get_by_label("Computador que o celular vai ver").locator("option").first.inner_text().split(" · ")[1])
        focus_visible(pc, pc.get_by_role("button", name="Gerar código"), "Gerar código")
        pc.get_by_role("button", name="Gerar código").click()
        code = pc.locator("[data-pair-code]").inner_text().strip()
        expect(pc.get_by_role("img", name="QR code do link para ligar o celular. O mesmo código está escrito acima.")).to_be_visible()
        no_overflow(pc, "código 1280")
        shot(pc, "1280-codigo-e-qr")

        # Celular: entra na mesma conta e abre o link do QR.
        phone.goto(origin + "/link")
        expect(phone).to_have_url(origin + "/login")
        phone.get_by_label("E-mail").fill("ana@example.test")
        phone.get_by_label("Senha").fill("synthetic-edit-form-pass")
        submit(phone, "Entrar", "/login", origin)
        phone.goto(origin + "/link#c=" + code.replace("-", ""))
        expect(phone.get_by_label("Código")).to_have_value(code)
        assert "#" not in phone.url, "o código saiu da barra de endereço"
        phone.get_by_label("Nome deste aparelho").fill("Celular da Ana")
        no_overflow(phone, "digitar código 390")
        shot(phone, "390-digitar-codigo")
        focus_visible(phone, phone.get_by_role("button", name="Ligar"), "Ligar")
        phone.get_by_role("button", name="Ligar").click()
        expect(phone.get_by_role("heading", name="Falta o Permitir no computador")).to_be_visible()
        match = phone.locator(".pair-digits").inner_text().strip()
        no_overflow(phone, "aguardando 390")
        shot(phone, "390-aguardando")

        # O computador percebe o pedido sozinho.
        expect(pc.get_by_role("heading", name="Permitir este celular?")).to_be_visible(timeout=15000)
        expect(pc.locator(".pair-match")).to_have_text(match)
        no_overflow(pc, "pedido 1280")
        shot(pc, "1280-pedido")
        focus_visible(pc, pc.get_by_role("button", name="Permitir"), "Permitir")
        pc.get_by_role("button", name="Permitir").click()
        expect(pc.get_by_text("Celular ligado.")).to_be_visible()

        expect(phone.get_by_role("heading", name="Aparelho ligado")).to_be_visible(timeout=15000)
        shot(phone, "390-ligado")
        phone.get_by_role("button", name="Abrir os chats de IA").click()
        expect(phone.get_by_role("heading", level=1)).to_contain_text("PC de casa")
        assert "Notebook do trabalho" not in phone.content()
        phone.get_by_label("Nova mensagem").fill("Pergunta enviada do celular")
        phone.get_by_role("button", name="Solicitar aprovação").click()
        expect(phone.get_by_role("heading", name="Aprove no computador PC de casa")).to_be_visible()
        no_overflow(phone, "aprovação 390")
        shot(phone, "390-aprovacao-no-computador", full=False)
        answer = phone.locator('.ai-message[data-role="assistant"]').last
        expect(answer).to_contain_text("Trecho 4.", timeout=20000)
        expect(answer).to_contain_text("Concluída", timeout=20000)
        no_overflow(phone, "resposta 390")
        shot(phone, "390-resposta", full=False)
        phone.goto(origin + "/agent?workspace=" + ws + "&room=limits")
        expect(phone.get_by_role("heading", level=1)).to_have_text("Avisos de limites")
        no_overflow(phone, "avisos 390")
        shot(phone, "390-avisos", full=False)
        phone.goto(origin + "/settings/phones")
        expect(phone.get_by_role("heading", name="Este aparelho")).to_be_visible()
        no_overflow(phone, "este aparelho 390")
        shot(phone, "390-este-aparelho")
        phone.goto(origin + "/agent?workspace=" + ws)

        pc.goto(origin + "/settings/phones")
        expect(pc.get_by_role("heading", name="Celular da Ana")).to_be_visible()
        no_overflow(pc, "lista 1280")
        shot(pc, "1280-aparelhos-ligados")
        pc.set_viewport_size({"width": 390, "height": 780})
        no_overflow(pc, "lista 390")
        shot(pc, "390-aparelhos-ligados")
        pc.set_viewport_size({"width": 1280, "height": 900})
        pc.get_by_role("button", name="Revogar Celular da Ana").click()
        expect(pc.get_by_text("Aparelho revogado.")).to_be_visible()
        expect(pc.get_by_text("Nenhum aparelho ligado.")).to_be_visible()
        shot(pc, "1280-revogado")
        phone.reload()
        expect(phone.get_by_text("Entre para continuar.").or_(phone.get_by_role("button", name="Entrar", exact=True)).first).to_be_visible()
        assert not external, external
        assert not errors, errors
        print("device_link: ok")
    finally:
        app.kill()
