"""After npm run build: faixa de controle remoto, Configurações e Dispositivos em Chromium a 1280 e 390 px.

PGlite temporário, conta sintética, sem requisição externa. SHOTS=<pasta> salva capturas.
Verifica faixa ativa, nome de dispositivo escapado, ausência de rolagem horizontal (botão de revogar todos) e a faixa sumindo após a revogação.
Rode com: python tests/browser/csp_guard.py tests/browser/remote_activity.py
"""
import os, shutil, subprocess, sys
from urllib.parse import urlparse
from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, submit

SHOTS = os.environ.get("SHOTS")
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
process.stdin.on('data', async () => {
  const { rows: [d] } = await db.query(`INSERT INTO device (workspace_id, name, token_hash) SELECT id, 'Notebook de teste <b>x</b>', 'sintetico-hash' FROM workspace RETURNING id, workspace_id`);
  await db.query(`INSERT INTO remote_session (device_id, operation, state) VALUES ($1, 'bridge.probe', 'running')`, [d.id]);
  console.log(d.workspace_id);
});
"""

def register(browser, origin, name, email, viewport, external):
    page = browser.new_context(viewport=viewport).new_page()
    page.on("request", lambda r: external.append(r.url) if urlparse(r.url).netloc != urlparse(origin).netloc else None)
    page.on("dialog", lambda d: d.accept())
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-edit-form-pass")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    page.locator('input[name="age"]').check()
    submit(page, "Criar workspace", "/register", origin)
    return page

def shot(page, name):
    if not SHOTS:
        return
    os.makedirs(SHOTS, exist_ok=True)
    page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)

def no_overflow(page, label):
    assert not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"), "rolagem horizontal em " + label

with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        ana = register(browser, origin, "Ana", "ana@example.test", {"width": 1280, "height": 800}, external)
        app.stdin.write("SEED\n"); app.stdin.flush()
        ws = app.stdout.readline().strip()
        for label, vp in (("1280", {"width": 1280, "height": 800}), ("390", {"width": 390, "height": 780})):
            ana.set_viewport_size(vp)
            ana.goto(origin + "/")
            banner = ana.locator("[data-remote-activity] .account-banner")
            expect(banner).to_have_count(1)
            assert "Controle remoto ativo" in banner.inner_text()
            shot(ana, f"workspace-faixa-{label}"); no_overflow(ana, "workspace " + label)
            ana.goto(origin + "/settings")
            expect(ana.get_by_role("heading", name="Agentes e dispositivos")).to_be_visible()
            shot(ana, f"settings-{label}"); no_overflow(ana, "settings " + label)
            ana.goto(origin + "/devices?workspace=" + ws)
            expect(ana.get_by_text("Diagnóstico remoto ativo")).to_be_visible()
            assert ana.locator("li strong", has_text="<b>x</b>").count() == 1 and ana.locator("li strong b").count() == 0
            shot(ana, f"devices-{label}"); no_overflow(ana, "devices " + label)
        # a faixa acompanha a consulta periódica: revogar tudo e ver a faixa sumir sem recarregar outra página
        ana.goto(origin + "/")
        other = ana.context.new_page()
        other.on("dialog", lambda d: d.accept())
        other.goto(origin + "/devices?workspace=" + ws)
        with other.expect_navigation():
            other.get_by_role("button", name="Revogar todos os dispositivos e códigos deste workspace").click()
        expect(ana.locator("[data-remote-activity] .account-banner")).to_have_count(0, timeout=15000)
        shot(ana, "workspace-faixa-revogada-1280")
        assert not external, external
        print("OK")
    finally:
        app.kill()
