"""After npm run build: Ollama, Claude Code e Codex no mesmo computador, com chats ativos ao mesmo tempo, em Chromium a 1280 e 390 px.

PGlite temporário, contas e textos sintéticos, três Bridges (protocolo v2) com modelos simulados e a mesma credencial de computador,
sem requisição externa. SHOTS=<pasta> salva capturas.
Rode com: python tests/browser/csp_guard.py tests/browser/multi_adapter.py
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
import { executeRemoteAgent } from './apps/bridge/adapters/remote-agent.mjs';
import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
const db = await openDatabase();
const app = createTalkByteServer(db);
let origin;
app.listen(0, '127.0.0.1', () => { origin = `http://127.0.0.1:${app.address().port}`; console.log(app.address().port); });
const running = new Map();
const simulated = id => ({ id, async *streamText({ signal, beforeSend }) {
  await beforeSend();
  for (let n = 1; n <= (id === 'ollama' ? 60 : 200); n++) { await wait(400, undefined, { signal }); yield { type: 'text', text: id + ' trecho ' + n + '. ' }; }
} });
process.stdin.on('data', async data => {
  const command = String(data).trim();
  if (command.startsWith('stop ')) { running.set(command.slice(5), false); console.log('stopped'); return; }
  const { rows: [w] } = await db.query('SELECT id FROM workspace');
  const token = randomBytes(32).toString('base64url');
  await db.query('INSERT INTO device (workspace_id, name, token_hash) VALUES ($1, $2, $3)', [w.id, 'PC de casa', hashToken(token)]);
  const request = (endpoint, fields) => fetch(origin + '/api/bridge/v1/agent/' + endpoint, { method: 'POST', body: new URLSearchParams(fields), headers: { Authorization: 'Bearer ' + token } });
  for (const [id, model] of [['ollama', 'llama3.2:3b'], ['claude-code', 'sonnet'], ['codex', 'default']]) {
    running.set(id, true);
    (async () => { while (running.get(id)) {
      await executeRemoteAgent({ request, adapter: simulated(id), model, approve: async () => { await wait(1500); return true; } }).catch(() => {});
      await wait(300);
    } })();
  }
  console.log(w.id);
});
"""

def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"))

def no_overflow(page, label):
    assert not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"), "rolagem horizontal em " + label

def answer(page):
    return page.locator('.ai-message[data-role="assistant"]').last

with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium") or "/opt/pw-browsers/chromium")
        external, errors = [], []
        context = browser.new_context(viewport={"width": 1280, "height": 800})
        page = context.new_page()
        context.on("request", lambda r: external.append(r.url) if urlparse(r.url).netloc != urlparse(origin).netloc else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(origin + "/register")
        page.get_by_label("Nome de exibição").fill("Ana")
        page.get_by_label("E-mail").fill("ana@example.test")
        page.get_by_label("Senha").fill("synthetic-edit-form-pass")
        page.locator('input[name="age"]').check()
        submit(page, "Criar workspace", "/register", origin)
        app.stdin.write("SEED\n"); app.stdin.flush()
        ws = app.stdout.readline().strip()
        page.wait_for_timeout(1200)

        page.goto(origin + "/agent?workspace=" + ws)
        nav = page.get_by_role("navigation", name="IAs")
        expect(nav.get_by_role("link")).to_have_count(4)  # avisos + 3 chats do mesmo computador
        expect(nav.locator('.ai-state[data-state="online"]')).to_have_count(3)
        shot(page, "1280-tres-online")

        def ask(target, model, text):
            target.get_by_role("navigation", name="IAs").get_by_role("link", name=model).click()
            target.get_by_label("Nova mensagem").fill(text)
            target.get_by_role("button", name="Solicitar aprovação").click()

        # Um contexto por chat: no HTTP/1.1 o navegador abre até 6 conexões por origem e cada aba do app mantém dois fluxos ao vivo.
        def separate():
            extra = browser.new_context(viewport={"width": 1280, "height": 800}, storage_state=context.storage_state())
            extra.on("request", lambda r: external.append(r.url) if urlparse(r.url).netloc != urlparse(origin).netloc else None)
            return extra
        ask(page, "llama3.2", "Pergunta para o modelo local.")
        other = separate().new_page()
        other.on("pageerror", lambda e: errors.append(str(e)))
        other.goto(origin + "/agent?workspace=" + ws)
        ask(other, "sonnet", "Pergunta para o Claude Code.")
        third = separate().new_page()
        third.on("pageerror", lambda e: errors.append(str(e)))
        third.goto(origin + "/agent?workspace=" + ws)
        ask(third, "default", "Pergunta para o Codex.")
        screens = ((page, "ollama"), (other, "claude-code"), (third, "codex"))
        for target, name in screens:
            expect(answer(target)).to_contain_text(name + " trecho 2.", timeout=20000)
        for target, name in screens:
            thread = target.locator(".ai-thread").inner_text()
            assert not [other_name for _, other_name in screens if other_name != name and other_name + " trecho" in thread], "respostas misturadas"
        expect(page.get_by_role("navigation", name="IAs").locator('.ai-state[data-state="busy"]')).to_have_count(3, timeout=10000)
        for target, label in screens:
            shot(target, "1280-simultaneo-" + label)
            no_overflow(target, label + " 1280")
            target.set_viewport_size({"width": 390, "height": 780})
            shot(target, "390-simultaneo-" + label)
            no_overflow(target, label + " 390")
        page.get_by_role("button", name="Menu").click()
        expect(page.get_by_role("navigation", name="IAs").locator('.ai-state[data-state="busy"]')).to_have_count(3)
        shot(page, "390-lateral-simultaneo")

        # O Claude Code simulado sai do ar; o Ollama termina normalmente e continua online.
        answer(third).get_by_role("button", name="Parar").click()
        answer(other).get_by_role("button", name="Parar").click()
        app.stdin.write("stop claude-code\n"); app.stdin.flush()
        assert app.stdout.readline().strip() == "stopped"
        page.set_viewport_size({"width": 1280, "height": 800})
        expect(answer(page)).to_contain_text("Concluída", timeout=45000)
        page.wait_for_timeout(11000)
        page.goto(origin + "/agent?workspace=" + ws)
        nav = page.get_by_role("navigation", name="IAs")
        expect(nav.get_by_role("link", name="sonnet")).to_contain_text("Offline")
        expect(nav.get_by_role("link", name="llama3.2")).to_contain_text("Online")
        shot(page, "1280-um-desconectado")
        page.set_viewport_size({"width": 390, "height": 780})
        page.get_by_role("button", name="Menu").click()
        shot(page, "390-um-desconectado")
        no_overflow(page, "desconectado 390")
        page.goto(origin + "/settings/integrations")
        no_overflow(page, "integrações 390")
        shot(page, "390-integracoes")
        assert not external, external
        assert not errors, errors
        print("multi_adapter: ok")
    finally:
        app.kill()
