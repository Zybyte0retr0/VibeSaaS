"""After npm run build: "Backups deste computador" em 1280 px, 390 px e janela baixa, com a ponte do aplicativo simulada.

PGlite temporário, conta sintética, nenhum pedido externo e nenhum banco é restaurado (a ponte é um dublê). Confere a lista, o aviso,
os botões por teclado, o erro, a ausência de rolagem horizontal e o caso fora do aplicativo. SHOTS=<pasta> grava prints em escala 2.
Rode com: python tests/browser/csp_guard.py tests/browser/desktop_backup.py
"""
import os
import shutil
import subprocess

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT
from signup import signup

SHOTS = os.environ.get("SHOTS")
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
const db = await openDatabase();
const app = createTalkByteServer(db, undefined, 'chave-sintetica');
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
"""
WEB = SERVER.replace(", undefined, 'chave-sintetica'", "")
BRIDGE = """
const item = (n, reason, days, size) => ({ id: `tb-daily-2026122${n}T101500000Z-000${n}`, reason, size, createdAt: new Date(Date.now() - days * 86400000).toISOString() });
const overview = { failed: false, stale: false, backups: [item(1, 'daily', 0, 6500000), item(2, 'manual', 1, 6400000),
  item(3, 'pre-migration', 3, 6300000), item(4, 'before-restore', 9, 62000000)] };
window.asked = [];
window.talkbyteDesktop = {
  status: async () => ({}), noticeConsent: async () => ({ consent: '' }), setNoticeConsent: async () => ({}),
  backupStatus: async () => ({ overview: window.broken ? { ...overview, failed: true } : overview }),
  createBackup: async () => { window.asked.push('create'); overview.backups.unshift(item(5, 'manual', 0, 6600000)); return { overview }; },
  openBackups: async () => { window.asked.push('open'); return { error: '' }; },
  restoreBackup: async id => { window.asked.push(id); return { error: 'Nada mudou.' }; },
};
"""
SIZES = [("1280", 1280, 800), ("390", 390, 844), ("baixa", 1024, 500)]


def register(page, origin):
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill("Ana")
    page.get_by_label("E-mail").fill("ana@example.test")
    page.get_by_label("Senha").fill("synthetic-edit-form-pass")
    page.locator('input[name="age"]').check()
    signup(page, origin)


def start(source):
    app = subprocess.Popen(["node", "--input-type=module", "-e", source], cwd=ROOT, stdout=subprocess.PIPE, text=True)
    return app, f"http://127.0.0.1:{int(app.stdout.readline())}"


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which("chromium") or "/opt/pw-browsers/chromium")
    app, origin = start(SERVER)
    try:
        for name, width, height in SIZES:
            context = browser.new_context(viewport={"width": width, "height": height}, device_scale_factor=2,
                                          extra_http_headers={"X-TalkByte-Desktop": "chave-sintetica"})
            context.add_init_script(BRIDGE)
            page = context.new_page()
            if name == "1280":
                register(page, origin)
                state = context.storage_state()
            else:
                context.add_cookies(state["cookies"])
            page.goto(origin + "/settings#backups")
            panel = page.locator("[data-desktop-backup]")
            expect(panel.get_by_role("listitem")).to_have_count(4)
            expect(panel.locator("[data-backup-warning]")).to_be_hidden()
            expect(panel.get_by_text("antes de atualizar")).to_be_visible()
            if SHOTS:
                os.makedirs(SHOTS, exist_ok=True)
                panel.scroll_into_view_if_needed()
                panel.screenshot(path=os.path.join(SHOTS, f"backups-{name}.png"))
                page.screenshot(path=os.path.join(SHOTS, f"backups-{name}-janela.png"))
            create = panel.get_by_role("button", name="Fazer backup agora")
            create.focus()
            page.keyboard.press("Enter")
            expect(panel.get_by_role("listitem")).to_have_count(5)
            panel.get_by_role("button", name="Abrir pasta").click()
            panel.get_by_role("button", name="Restaurar o backup de").first.click()
            expect(panel.get_by_role("alert")).to_have_text("Nada mudou.")
            assert page.evaluate("window.asked") == ["create", "open", "tb-daily-20261225T101500000Z-0005"]
            page.evaluate("window.broken = true")
            page.reload()
            page.evaluate("window.broken = true")
            assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), name
            for button in panel.get_by_role("button").all():
                button.scroll_into_view_if_needed()
                assert button.bounding_box()["height"] >= 32, name
            context.close()
        context = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                      extra_http_headers={"X-TalkByte-Desktop": "chave-sintetica"})
        context.add_init_script(BRIDGE + "window.broken = true;")
        context.add_cookies(state["cookies"])
        page = context.new_page()
        page.goto(origin + "/settings#backups")
        warning = page.locator("[data-backup-warning]")
        expect(warning).to_contain_text("O último backup falhou")
        if SHOTS:
            page.locator("[data-desktop-backup]").screenshot(path=os.path.join(SHOTS, "backups-390-falha.png"))
        context.close()
        context = browser.new_context(extra_http_headers={"X-TalkByte-Desktop": "chave-sintetica"})
        context.add_cookies(state["cookies"])
        page = context.new_page()
        page.goto(origin + "/settings")
        expect(page.locator("[data-backup-status]")).to_contain_text("só dentro do aplicativo")
        context.close()
    finally:
        app.kill()
    app, origin = start(WEB)
    try:
        page = browser.new_page()
        register(page, origin)
        page.goto(origin + "/settings")
        expect(page.locator("[data-desktop-backup]")).to_have_count(0)
    finally:
        app.kill()
    browser.close()
    print("backups: 1280, 390 e janela baixa sem rolagem horizontal; ausente na web")
