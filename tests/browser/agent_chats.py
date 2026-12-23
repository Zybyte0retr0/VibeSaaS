"""After npm run build: chats de IA (A3) em Chromium a 1280 e 390 px.

PGlite temporário, contas e textos sintéticos, Bridge real (protocolo v2) com modelo simulado, sem requisição externa. SHOTS=<pasta> salva capturas.
Verifica a seção IAs, aprovação local, streaming, envio sem recarregar, parada, histórico ligado e desligado, texto como texto e sem rolagem horizontal.
Rode com: python tests/browser/csp_guard.py tests/browser/agent_chats.py
"""
import os, re, shutil, subprocess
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
const adapter = { async *streamText({ prompt, signal, beforeSend }) {
  await beforeSend();
  const slow = prompt.includes('devagar');
  yield { type: 'text', text: 'Resposta simulada <img src=x onerror=alert(1)> para o pedido. ' };
  for (let n = 1; n <= (slow ? 80 : 4); n++) { await wait(400, undefined, { signal }); yield { type: 'text', text: 'Trecho ' + n + '. ' }; }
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

def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"))

def no_overflow(page, label):
    assert not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"), "rolagem horizontal em " + label

with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium") or "/opt/pw-browsers/chromium")
        external, errors = [], []
        page = browser.new_context(viewport={"width": 1280, "height": 800}).new_page()
        page.on("request", lambda r: external.append(r.url) if urlparse(r.url).netloc != urlparse(origin).netloc else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        dialogs = []
        page.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))
        page.goto(origin + "/register")
        page.get_by_label("Nome de exibição").fill("Ana")
        page.get_by_label("E-mail").fill("ana@example.test")
        page.get_by_label("Senha").fill("synthetic-edit-form-pass")
        page.locator('input[name="age"]').check()
        submit(page, "Criar workspace", "/register", origin)
        app.stdin.write("SEED\n"); app.stdin.flush()
        ws = app.stdout.readline().strip()
        page.wait_for_timeout(800)

        page.goto(origin + "/")
        nav = page.get_by_role("navigation", name="IAs")
        expect(nav.get_by_role("link")).to_have_count(3)  # avisos fixos no topo + 2 chats
        expect(nav).to_contain_text("Online")
        shot(page, "1280-lateral-workspace")
        nav.get_by_role("link", name="llama3.2:3b").click()
        expect(page.get_by_role("heading", level=1)).to_contain_text("PC de casa")
        shot(page, "1280-chat-vazio")

        box = page.get_by_label("Nova mensagem")
        box.fill("Explique o que é um índice.")
        page.get_by_role("button", name="Solicitar aprovação").click()
        expect(page.get_by_role("heading", name="Aprove no computador")).to_be_visible()
        expect(page.get_by_role("button", name="Solicitar aprovação")).to_be_disabled()
        shot(page, "1280-aprovacao")
        answer = page.locator('.ai-message[data-role="assistant"]').last
        expect(answer).to_contain_text("Trecho 1.", timeout=15000)
        shot(page, "1280-streaming")
        expect(answer).to_contain_text("Concluída", timeout=15000)
        expect(answer).to_contain_text("<img src=x onerror=alert(1)>")
        assert page.locator(".agent-output img").count() == 0
        expect(page.get_by_role("heading", name="Aprove no computador")).to_be_hidden()
        expect(answer.get_by_role("button", name="Parar")).to_be_hidden()

        # Segundo envio na mesma tela: o anterior continua visível e nada recarrega.
        box.fill("Pode responder devagar?")
        page.get_by_role("button", name="Solicitar aprovação").click()
        answers = page.locator('.ai-message[data-role="assistant"]')
        expect(answers).to_have_count(2)
        answer = answers.nth(1)
        expect(answer).to_contain_text("Trecho 2.", timeout=15000)
        # O outro chat não mostra nada deste.
        other = page.context.new_page()
        other.goto(origin + "/agent?workspace=" + ws)
        other.get_by_role("navigation", name="IAs").get_by_role("link", name="qwen2.5-coder").click()
        expect(other.get_by_role("heading", level=1)).to_contain_text("Notebook")
        assert "Trecho" not in other.locator(".history").inner_text()
        other.close()
        answer.get_by_role("button", name="Parar").click()
        expect(answer).to_contain_text(re.compile("Transporte interrompido|Interrupção do transporte"), timeout=15000)
        expect(answer.get_by_role("button", name="Parar")).to_be_hidden()
        expect(page.locator(".conversation header .ai-state")).to_have_text("Online")
        shot(page, "1280-parada")

        box.fill("minha senha é: password=hunter2hunter2")
        page.get_by_role("button", name="Solicitar aprovação").click()
        expect(page.locator("[data-feedback]")).to_contain_text("credenciais")

        # Histórico desligado: recarregar não traz o texto depois que ele sai da tela e da sessão.
        page.get_by_text("Histórico: desligado").click()
        page.get_by_label("Guardar histórico deste chat").select_option("7")
        page.get_by_role("button", name="Ligar histórico").click()
        expect(page.get_by_text("Preferência de histórico salva.")).to_be_visible()
        page.get_by_label("Nova mensagem").fill("Mensagem que fica guardada")
        page.get_by_role("button", name="Solicitar aprovação").click()
        expect(page.locator('.ai-message[data-attempt], .ai-message[data-role="assistant"]').filter(has_text="Trecho 4.").last).to_contain_text("Concluída", timeout=20000)
        page.goto(page.url.split("&session")[0].split("&saved")[0])
        expect(page.locator(".ai-thread")).to_contain_text("Mensagem que fica guardada")
        expect(page.locator(".ai-thread")).to_contain_text("Trecho 4.")
        assert "índice" not in page.locator(".ai-thread").inner_text()
        shot(page, "1280-historico")
        no_overflow(page, "chat 1280")

        page.set_viewport_size({"width": 390, "height": 780})
        shot(page, "390-historico")
        no_overflow(page, "chat 390")
        page.get_by_role("button", name="Menu").click()
        expect(page.get_by_role("navigation", name="IAs")).to_be_visible()
        shot(page, "390-lateral")
        page.get_by_role("navigation", name="IAs").get_by_role("link", name="qwen2.5-coder").click()
        page.get_by_label("Nova mensagem").fill("Teste no celular devagar")
        page.get_by_role("button", name="Solicitar aprovação").click()
        expect(page.get_by_role("heading", name="Aprove no computador")).to_be_visible()
        no_overflow(page, "aprovação 390")
        shot(page, "390-aprovacao")
        answer = page.locator('.ai-message[data-role="assistant"]').last
        expect(answer).to_contain_text("Trecho 3.", timeout=20000)
        no_overflow(page, "streaming 390")
        shot(page, "390-streaming")
        answer.get_by_role("button", name="Parar").click()
        expect(answer).to_contain_text(re.compile("Transporte interrompido|Interrupção do transporte"), timeout=15000)

        page.goto(origin + "/agent?workspace=" + ws + "&room=limits")
        expect(page.get_by_role("heading", level=1)).to_have_text("Avisos de limites")
        assert "guardada" not in page.content()
        no_overflow(page, "avisos 390")
        shot(page, "390-avisos")

        page.set_viewport_size({"width": 1280, "height": 800})
        page.goto(origin + "/agent?workspace=" + ws)
        page.get_by_role("navigation", name="IAs").get_by_role("link", name="llama3.2").click()
        page.get_by_text("Histórico: guardado por 7 dias").click()
        page.get_by_role("button", name="Desligar e apagar").click()
        expect(page.get_by_text("Histórico: desligado")).to_be_visible()
        assert dialogs and "apagar" in dialogs[-1]
        assert "Mensagem que fica guardada" not in page.content()

        # Janela baixa: quem rola é a conversa inteira; o fim da resposta que está chegando continua à vista.
        page.set_viewport_size({"width": 640, "height": 512})
        page.get_by_label("Nova mensagem").fill("Janela pequena, responda devagar")
        page.get_by_role("button", name="Solicitar aprovação").click()
        answer = page.locator('.ai-message[data-role="assistant"]').last
        expect(answer).to_contain_text("Trecho 30.", timeout=30000)
        expect(answer).to_be_in_viewport()
        end = answer.bounding_box()
        assert 0 < end["y"] + end["height"] <= 513, end
        shot(page, "640-streaming")
        answer.get_by_role("button", name="Parar").click()
        expect(answer).to_contain_text(re.compile("Transporte interrompido|Interrupção do transporte"), timeout=15000)
        assert not external, external
        assert not errors, errors
        print("agent_chats: ok")
    finally:
        app.kill()
