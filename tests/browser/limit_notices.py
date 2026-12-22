"""After npm run build: avisos de limite (A4) em Chromium a 1280 e 390 px.

PGlite temporário, contas, computadores e sinais sintéticos; nenhuma requisição externa (o push não é enviado a serviço algum).
SHOTS=<pasta> salva capturas. Verifica a sala ao vivo, o contador na lateral, o alerta do navegador só após consentimento e sem
detalhes, preferências, marcar como lido, duas abas, outra conta e ausência de rolagem horizontal.
Rode com: python tests/browser/csp_guard.py tests/browser/limit_notices.py
"""
import os, shutil, subprocess
from urllib.parse import urlparse
from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, submit

SHOTS = os.environ.get("SHOTS")
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { hashToken } from './dist/apps/web/src/auth.js';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
const db = await openDatabase();
const app = createTalkByteServer(db, undefined, undefined, undefined, undefined, { enabled: true });
let origin, token, cycle = 0;
app.listen(0, '127.0.0.1', () => { origin = `http://127.0.0.1:${app.address().port}`; console.log(app.address().port); });
const signal = async (state, extra = {}) => {
  const response = await fetch(origin + '/api/bridge/v1/agent/limit', { method: 'POST', headers: { Authorization: 'Bearer ' + token },
    body: new URLSearchParams({ provider: 'codex', model: 'modelo-ficticio', state, cycle: String(cycle), observedAt: String(Date.now()), ...extra }) });
  if (response.status !== 204) throw new Error('sinal recusado ' + response.status);
  await new Promise(resolve => setTimeout(resolve, 5));
};
for await (const line of createInterface({ input: process.stdin })) {
  if (line === 'SEED') {
    const { rows: [w] } = await db.query('SELECT id FROM workspace ORDER BY name LIMIT 1');
    token = randomBytes(32).toString('base64url');
    await db.query('INSERT INTO device (workspace_id, name, token_hash) VALUES ($1, $2, $3)', [w.id, 'PC de casa', hashToken(token)]);
  } else {
    cycle++;
    await signal('limited', { window: 'weekly', resetAt: String(Date.now() + 3600000) });
    await signal('available');
  }
  console.log('ok');
}
"""
# Registra os alertas do navegador sem depender do sistema operacional.
FAKE_NOTIFICATION = """
window.__alerts = [];
window.Notification = class { static permission = 'default';
  static async requestPermission() { window.Notification.permission = 'granted'; return 'granted'; }
  constructor(title, options) { window.__alerts.push([title, options.body]); } close() {} };
"""

def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)

def no_overflow(page, label):
    assert not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"), "rolagem horizontal em " + label

def register(page, origin, name):
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(name.lower() + "@example.test")
    page.get_by_label("Senha").fill("synthetic-edit-form-pass")
    page.locator('input[name="age"]').check()
    submit(page, "Criar workspace", "/register", origin)

with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    def send(line):
        app.stdin.write(line + "\n"); app.stdin.flush()
        assert app.stdout.readline().strip() == "ok"
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium") or "/opt/pw-browsers/chromium")
        external, errors = [], []
        context = browser.new_context(viewport={"width": 1280, "height": 800})
        context.add_init_script(FAKE_NOTIFICATION)
        context.on("request", lambda r: external.append(r.url) if urlparse(r.url).netloc != urlparse(origin).netloc else None)
        page = context.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        register(page, origin, "Ana")
        send("SEED")

        page.goto(origin + "/notices")
        expect(page.get_by_role("heading", level=1)).to_have_text("Avisos de limites")
        items = page.locator("[data-notice]")
        counter = page.locator("#sidebar [data-unread]")
        expect(counter).to_have_text("0")
        assert page.evaluate("window.__alerts.length") == 0 and page.evaluate("Notification.permission") == "default", "nada pedido ao abrir"
        shot(page, "1280-sala-vazia")
        page.get_by_role("button", name="Ativar notificações neste aparelho").click()
        expect(page.get_by_text("Notificações ativas neste navegador.")).to_be_visible()

        send("NOTICE")
        expect(items).to_have_count(1)
        expect(items.first.get_by_role("heading", name="Limite semanal restabelecido · confirmado")).to_be_visible()
        assert items.first.locator("time[datetime]").count() == 2
        assert items.first.evaluate("node => getComputedStyle(node).listStyleType") == "none"
        expect(page.locator("[data-alerts]")).to_have_text("Novo aviso de limite.")
        assert page.locator("[data-alerts]").bounding_box()["width"] <= 1, "aviso ao leitor de tela não aparece na sala"
        expect(items.first).to_contain_text("PC de casa")
        expect(counter).to_have_text("1")
        page.wait_for_function("window.__alerts.length === 1")
        assert page.evaluate("window.__alerts[0]") == ["TalkByte", "Há um novo aviso das IAs"]
        shot(page, "1280-sala-ao-vivo")
        no_overflow(page, "sala 1280")

        # Reabrir não duplica nem alerta de novo; marcar como lido vale nas duas abas.
        other = context.new_page()
        other.goto(origin + "/notices")
        expect(other.locator("[data-notice]")).to_have_count(1)
        other.get_by_role("button", name="Marcar como lido").click()
        expect(other.locator("[data-notice]")).to_contain_text("Lido")
        expect(counter).to_have_text("0")
        other.close()

        page.goto(origin + "/settings/notifications")
        expect(page.get_by_role("button", name="Ativar push neste aparelho")).to_be_visible()
        shot(page, "1280-preferencias")
        no_overflow(page, "preferências 1280")
        page.get_by_label("Alertar quando o limite voltar").uncheck()
        page.get_by_label("Lembrete estimado no horário de reset").check()
        page.get_by_role("button", name="Salvar notificações").click()
        expect(page.get_by_text("Preferências salvas.")).to_be_visible()

        page.goto(origin + "/notices")
        send("NOTICE")
        expect(items).to_have_count(2)
        expect(counter).to_have_text("1")
        page.wait_for_timeout(1500)
        assert page.evaluate("window.__alerts.length") == 0, "alerta desligado na conta"
        page.get_by_role("button", name="Marcar tudo como lido").click()
        expect(counter).to_have_text("0")

        page.set_viewport_size({"width": 390, "height": 780})
        page.reload()
        expect(items).to_have_count(2)
        send("NOTICE")
        expect(items).to_have_count(3)
        no_overflow(page, "sala 390")
        assert not page.evaluate("document.documentElement.scrollHeight > document.documentElement.clientHeight"), "a sala rola por dentro, não a página"
        # Foco por teclado visível no botão do cartão não lido.
        items.first.get_by_role("button", name="Marcar como lido").focus()
        page.keyboard.press("Shift+Tab"); page.keyboard.press("Tab")
        assert items.first.get_by_role("button", name="Marcar como lido").evaluate("node => node.matches(':focus-visible') && getComputedStyle(node).outlineStyle !== 'none'")
        shot(page, "390-foco")
        shot(page, "390-sala")
        page.get_by_role("button", name="Menu").click()
        expect(page.get_by_role("navigation", name="IAs").get_by_role("link", name="Avisos de limites")).to_be_visible()
        expect(counter).to_have_text("1")
        shot(page, "390-lateral")
        page.goto(origin + "/settings/notifications")
        no_overflow(page, "preferências 390")
        shot(page, "390-preferencias")

        stranger = browser.new_context(viewport={"width": 390, "height": 780}).new_page()
        register(stranger, origin, "Bia")
        stranger.goto(origin + "/notices")
        expect(stranger.get_by_text("Nenhum retorno de limite informado.")).to_be_visible()
        assert "PC de casa" not in stranger.content()
        assert not external, external
        assert not errors, errors
        print("limit_notices: ok")
    finally:
        app.kill()
