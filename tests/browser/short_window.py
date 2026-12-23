"""After npm run build: janelas pequenas (640x512, 1024x640, 390 px) e 1280 px, com e sem o aviso de alertas de segurança.

PGlite temporário, contas e textos sintéticos, sem modelo e sem requisição externa. SHOTS=<pasta> salva capturas.
Confere a geometria de canal, mensagem direta, comunidade, chat de IA e sala de avisos: o cabeçalho cresce com o conteúdo, há uma
só rolagem, o aviso não passa de um terço da janela baixa sem esconder os botões, e a conversa continua utilizável.
Rode com: python tests/browser/csp_guard.py tests/browser/short_window.py
"""
import os, shutil, subprocess
from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT
from signup import signup

SHOTS = os.environ.get("SHOTS")
SIZES = ((640, 512), (1024, 640), (1280, 800), (390, 844))
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { hashToken } from './dist/apps/web/src/auth.js';
import { raiseAlert } from './dist/apps/web/src/security-alerts.js';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
const db = await openDatabase();
const app = createTalkByteServer(db);
let origin;
app.listen(0, '127.0.0.1', () => { origin = `http://127.0.0.1:${app.address().port}`; console.log(app.address().port); });
for await (const command of createInterface({ input: process.stdin })) {
  const { rows: [me] } = await db.query("SELECT id FROM account WHERE email = 'ana@example.test'");
  const { rows: [w] } = await db.query('SELECT id FROM workspace WHERE owner_id = $1', [me.id]);
  if (command === 'SEED') {
    const { rows: [other] } = await db.query("INSERT INTO account (email, name, password, username) SELECT 'bia@example.test', 'Bia', password, 'bia-dev' FROM account WHERE id = $1 RETURNING id", [me.id]);
    await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1, $2, 'member')", [w.id, other.id]);
    const token = randomBytes(32).toString('base64url');
    await db.query('INSERT INTO device (workspace_id, name, token_hash) VALUES ($1, $2, $3)', [w.id, 'Computador de teste', hashToken(token)]);
    const next = () => fetch(origin + '/api/bridge/v1/agent/next', { method: 'POST', body: new URLSearchParams({ model: 'fixture-local' }), headers: { Authorization: 'Bearer ' + token } }).catch(() => {});
    await next();
    setInterval(next, 2000);
    console.log(other.id);
  } else if (command === 'RECOVERY') {
    await db.query(`INSERT INTO account_recovery_pending (account_id, kind, salt, key_hash, ready_at, expires_at)
      VALUES ($1, 'key', $2, $3, now() + interval '7 days', NULL), ($1, 'operator', $2, $3, now() + interval '3 days', now() + interval '5 days')`, [me.id, 'a'.repeat(32), 'b'.repeat(64)]);
    console.log('ok');
  } else {
    for (let index = 0; index < 2; index++) await raiseAlert(db, me.id, 'bridge_pair', 'Workspace de teste com um nome bem comprido ' + index);
    console.log('ok');
  }
}
"""

# Devolve os problemas de geometria da tela atual.
GEOMETRY = """() => {
  const problems = [], height = innerHeight, root = document.documentElement;
  if (root.scrollWidth > root.clientWidth) problems.push('rolagem horizontal');
  if (root.scrollHeight > root.clientHeight + 1) problems.push('a página inteira rola além da conversa');
  const conversation = document.querySelector('.conversation');
  const header = conversation.querySelector(':scope > header');
  const bottom = header.getBoundingClientRect().bottom;
  const cut = [...header.querySelectorAll('h1, a, button, .ai-state')].filter(item => item.offsetParent && item.getBoundingClientRect().bottom > bottom + 1);
  if (cut.length || header.scrollHeight > header.clientHeight + 1) problems.push(`cabeçalho cortado (${header.clientHeight} de ${header.scrollHeight} px)`);
  const scrolls = [conversation, ...conversation.querySelectorAll('*')].filter(item => !item.matches('textarea, select, pre, .top-nav')
    && /auto|scroll/.test(getComputedStyle(item).overflowY) && item.scrollHeight > item.clientHeight + 1);
  if (scrolls.length > 1) problems.push('rolagens: ' + scrolls.map(item => item.className || item.tagName).join(' e '));
  const banner = document.querySelector('.account-banner');
  if (banner) {
    const box = banner.getBoundingClientRect();
    if (height <= 640 && box.height > height / 3 + 1) problems.push(`aviso com ${Math.round(box.height)} de ${height} px`);
    for (const item of banner.querySelectorAll('a, button')) {
      const inner = item.getBoundingClientRect();
      const hit = document.elementFromPoint(inner.x + inner.width / 2, inner.y + inner.height / 2);
      if (inner.bottom > box.bottom + 1 || !item.contains(hit)) problems.push('aviso esconde: ' + item.textContent.trim());
    }
  }
  // O campo de escrever e o botão dele precisam ser alcançáveis, inteiros, dentro da janela.
  for (const control of conversation.querySelectorAll('.composer textarea, .composer button, .ai-composer textarea, .ai-composer-row button, .community-composer textarea, .community-composer button')) {
    if (!control.offsetParent) continue;
    control.scrollIntoView({ block: 'nearest' });
    const box = control.getBoundingClientRect();
    if (box.top < header.getBoundingClientRect().bottom - 1 || box.bottom > height + 1 || box.height < 20) problems.push('campo fora de alcance: ' + control.tagName);
  }
  for (const item of [conversation, ...conversation.querySelectorAll('*')]) item.scrollTop = 0;
  return problems;
}"""

def send(app, command):
    app.stdin.write(command + "\n"); app.stdin.flush()
    return app.stdout.readline().strip()

with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium") or "/opt/pw-browsers/chromium")
        context = browser.new_context(viewport={"width": 1280, "height": 800}, device_scale_factor=2 if SHOTS else 1)
        page = context.new_page()
        page.goto(origin + "/register")
        page.get_by_label("Nome de exibição").fill("Ana")
        page.get_by_label("E-mail").fill("ana@example.test")
        page.get_by_label("Senha").fill("synthetic-edit-form-pass")
        page.locator('input[name="age"]').check()
        signup(page, origin)
        send(app, "SEED")
        page.goto(origin + "/")
        workspace = page.locator('a[href^="/devices?workspace="]').first.get_attribute("href").split("=")[1]
        for index in range(12):
            page.locator("#composer textarea").fill(f"Mensagem sintética número {index} no canal.")
            page.locator("#composer button").click()
            expect(page.locator(".history")).to_contain_text(f"número {index} no canal")
        channel = page.url
        page.goto(origin + "/direct?workspace=" + workspace)
        page.get_by_role("button", name="Abrir conversa").click()
        expect(page.locator("#composer textarea")).to_be_attached()
        for index in range(8):
            page.locator("#composer textarea").fill(f"Mensagem direta sintética número {index}.")
            page.locator("#composer button").click()
            expect(page.locator(".history")).to_contain_text(f"número {index}")
        direct = page.url
        page.goto(origin + "/communities")
        form = page.locator(".community-create")
        for name, value in (("name", "Comunidade de teste"), ("topic", "testes"), ("language", "TypeScript"), ("locale", "pt-BR")):
            form.locator(f'[name="{name}"]').fill(value)
        form.locator("button").click()
        page.locator('a[href*="/rooms/"]').first.click()
        community = page.url
        page.goto(origin + "/agent?workspace=" + workspace)
        chat = origin + page.get_by_role("navigation", name="IAs").get_by_role("link", name="fixture-local").get_attribute("href")
        screens = {"canal": channel, "direta": direct, "comunidade": community, "ia": chat, "avisos-ia": origin + "/agent?workspace=" + workspace + "&room=limits"}
        # Páginas de mensagens antigas: o link de volta fica acima do histórico e não pode criar segunda rolagem.
        older = "before=9223372036854775807"
        screens["canal-antigo"] = channel + ("&" if "?" in channel else "?") + older
        screens["direta-antiga"] = direct.split("#")[0] + "&" + older
        screens["comunidade-antiga"] = community.split("#")[0] + "?" + older

        failures = []
        for alerts in (0, 2, "recuperacao"):
            if alerts == 2:
                send(app, "ALERTS")
            elif alerts:
                send(app, "RECOVERY")
            for name, url in screens.items():
                for width, height in SIZES:
                    page.set_viewport_size({"width": width, "height": height})
                    page.goto(url)
                    expect(page.locator(".account-banner")).to_have_count(1 if alerts else 0)
                    if SHOTS:
                        os.makedirs(SHOTS, exist_ok=True)
                        page.screenshot(path=os.path.join(SHOTS, f"{name}-{width}x{height}-{alerts}.png"))
                    for problem in page.evaluate(GEOMETRY):
                        failures.append(f"{name} {width}x{height} alertas={alerts}: {problem}")
        assert not failures, "\n".join(failures)
        print(f"janelas pequenas: {len(screens)} telas em {len(SIZES)} tamanhos, com 0 e 2 alertas e recuperação em espera, sem falha de geometria")
        browser.close()
    finally:
        app.kill()
