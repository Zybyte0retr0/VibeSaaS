"""After npm run build: provedor Claude Code na página Agente, nas Integrações e na política de IA, em Chromium a 1280 e 390 px.

PGlite temporário, conta sintética e Bridge simulado por HTTP (nenhuma CLI real, nenhuma rede externa). SHOTS=<pasta> salva capturas.
Verifica o rótulo do provedor, a nota sem ferramentas, a opção na política do workspace e a ausência de rolagem horizontal.
Rode com: python tests/browser/csp_guard.py tests/browser/claude_code.py
"""
import os, shutil, subprocess, urllib.parse, urllib.request
from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, submit

SHOTS = os.environ.get("SHOTS")
TOKEN = "A" * 43
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { hashToken } from './dist/apps/web/src/auth.js';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
process.stdin.on('data', async () => {
  const { rows: [d] } = await db.query(`INSERT INTO device (workspace_id, name, token_hash) SELECT id, 'Notebook <i>teste</i>', $1 FROM workspace RETURNING workspace_id`, [hashToken('%s')]);
  console.log(d.workspace_id);
});
""" % TOKEN

def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)

def no_overflow(page, label):
    assert not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"), "rolagem horizontal em " + label

def advertise(origin, model):
    body = urllib.parse.urlencode({"model": model, "adapter": "claude-code"}).encode()
    request = urllib.request.Request(origin + "/api/bridge/v1/agent/next", data=body, headers={"Authorization": "Bearer " + TOKEN})
    assert urllib.request.urlopen(request).status == 204

with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path="/opt/pw-browsers/chromium" if os.path.exists("/opt/pw-browsers/chromium") else shutil.which("chromium"))
        external = []
        page = browser.new_context(viewport={"width": 1280, "height": 800}).new_page()
        page.on("request", lambda r: external.append(r.url) if urllib.parse.urlparse(r.url).netloc != urllib.parse.urlparse(origin).netloc else None)
        page.goto(origin + "/register")
        page.get_by_label("Nome de exibição").fill("Ana")
        page.get_by_label("E-mail").fill("ana@example.test")
        page.get_by_label("Senha").fill("synthetic-edit-form-pass")
        page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
        page.locator('input[name="age"]').check()
        submit(page, "Criar workspace", "/register", origin)
        app.stdin.write("SEED\n"); app.stdin.flush()
        ws = app.stdout.readline().strip()
        advertise(origin, "sonnet")
        for label, vp in (("1280", {"width": 1280, "height": 800}), ("390", {"width": 390, "height": 780})):
            page.set_viewport_size(vp)
            page.goto(f"{origin}/agent?workspace={ws}")
            link = page.locator("#sidebar .ai-name", has_text="sonnet")
            expect(link).to_contain_text("Claude Code · Notebook <i>teste</i>")
            expect(page.get_by_text("sem ferramentas nem acesso a arquivos")).to_be_visible()
            assert page.locator(".ai-name i").count() == 0, "nome do dispositivo precisa sair escapado"
            shot(page, f"agente-claude-code-{label}"); no_overflow(page, "agente " + label)
            page.goto(f"{origin}/workspace-privacy?workspace={ws}")
            expect(page.get_by_label("Claude Code (CLI logada na conta de quem usa, pelo Bridge, sem ferramentas)")).to_be_checked()
            shot(page, f"politica-ia-{label}"); no_overflow(page, "política " + label)
            page.goto(origin + "/settings/integrations")
            expect(page.get_by_text("Notebook <i>teste</i>").first).to_be_visible()
            shot(page, f"integracoes-{label}"); no_overflow(page, "integrações " + label)
        assert not external, external
        print("OK")
    finally:
        app.kill()
