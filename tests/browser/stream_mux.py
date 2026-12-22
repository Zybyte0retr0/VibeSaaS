"""After npm run build: cinco abas do mesmo contexto do Chromium, todas atualizando ao vivo, a 1280 e 390 px.

HTTP/1.1 permite 6 conexões por origem. Com um EventSource por recurso e por aba, a terceira ou quarta aba travava as demais.
PGlite temporário, contas e textos sintéticos, um Bridge (protocolo v2) com modelo simulado, sem requisição externa.
SHOTS=<pasta> salva capturas. NO_WORKER=1 repete sem SharedWorker (um fluxo por aba).
Rode com: python tests/browser/csp_guard.py tests/browser/stream_mux.py
"""
import json, os, shutil, subprocess, time
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, submit

SHOTS = os.environ.get("SHOTS")
NO_WORKER = os.environ.get("NO_WORKER") == "1"
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { hashToken } from './dist/apps/web/src/auth.js';
import { liveStats } from './dist/apps/web/src/live-hub.js';
import { executeRemoteAgent } from './apps/bridge/adapters/remote-agent.mjs';
import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
const db = await openDatabase();
const app = createTalkByteServer(db);
let streams = 0;
app.prependListener('request', (req, res) => {
  if (req.method !== 'GET' || !(req.url ?? '').split('?')[0].endsWith('/events')) return;
  streams++; res.once('close', () => streams--);
});
let origin;
app.listen(0, '127.0.0.1', () => { origin = `http://127.0.0.1:${app.address().port}`; console.log(app.address().port); });
const simulated = { async *streamText({ signal, beforeSend }) {
  await beforeSend();
  for (let n = 1; n <= 250; n++) { await wait(400, undefined, { signal }); yield { type: 'text', text: 'trecho ' + n + '. ' }; }
} };
process.stdin.on('data', async data => {
  if (String(data).trim() === 'stats') return console.log(JSON.stringify({ streams, channels: liveStats(db).connections }));
  const { rows: [w] } = await db.query('SELECT id FROM workspace');
  const token = randomBytes(32).toString('base64url');
  await db.query('INSERT INTO device (workspace_id, name, token_hash) VALUES ($1, $2, $3)', [w.id, 'PC de casa', hashToken(token)]);
  const request = (endpoint, fields) => fetch(origin + '/api/bridge/v1/agent/' + endpoint, { method: 'POST', body: new URLSearchParams(fields), headers: { Authorization: 'Bearer ' + token } });
  (async () => { for (;;) {
    await executeRemoteAgent({ request, adapter: simulated, model: 'llama3.2:3b', approve: async () => { await wait(500); return true; } }).catch(() => {});
    await wait(300);
  } })();
  console.log(w.id);
});
"""

def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"))

def stats(app):
    app.stdin.write("stats\n"); app.stdin.flush()
    return json.loads(app.stdout.readline())

def settled(app, check):
    for _ in range(100):
        current = stats(app)
        if check(current):
            return current
        time.sleep(0.1)
    raise AssertionError(f"servidor não convergiu: {current}")

def received(page):
    text = page.locator('.ai-message[data-role="assistant"] [data-output]').last.inner_text()
    return text.count("trecho")

with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium") or "/opt/pw-browsers/chromium")
        external, errors = [], []
        context = browser.new_context(viewport={"width": 1280, "height": 800})
        context.set_default_timeout(15000)
        if NO_WORKER:
            context.add_init_script("delete window.SharedWorker")
        context.on("request", lambda r: external.append(r.url) if urlparse(r.url).netloc != urlparse(origin).netloc else None)

        def tab():
            page = context.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            return page

        first = tab()
        first.goto(origin + "/register")
        first.get_by_label("Nome de exibição").fill("Ana")
        first.get_by_label("E-mail").fill("ana@example.test")
        first.get_by_label("Senha").fill("synthetic-edit-form-pass")
        first.locator('input[name="age"]').check()
        submit(first, "Criar workspace", "/register", origin)
        app.stdin.write("SEED\n"); app.stdin.flush()
        ws = app.stdout.readline().strip()
        time.sleep(1.2)

        first.goto(origin + "/agent?workspace=" + ws)
        first.get_by_label("Nova mensagem").fill("Pergunta longa.")
        first.get_by_role("button", name="Solicitar aprovação").click()
        expect(first.locator(".ai-message[data-role=\"assistant\"] [data-output]")).to_contain_text("trecho 2.")

        events = first.locator("[data-agent-events]").last.get_attribute("data-agent-events")
        session = parse_qs(urlparse(events).query)["session"][0]

        # Três abas de chat por IA e duas do canal do workspace.
        chats, rooms = [first], []
        for index in range(2):
            page = tab()
            page.goto(origin + "/agent?workspace=" + ws + "&session=" + session)
            chats.append(page)
        for index in range(2):
            page = tab()
            page.goto(origin + "/?workspace=" + ws)
            rooms.append(page)

        before = [received(page) for page in chats]
        time.sleep(3)
        after = [received(page) for page in chats]
        assert all(b > a + 2 for a, b in zip(before, after)), f"chats parados: {before} -> {after}"

        # Envio por uma aba com as cinco abertas: o POST não fica na fila e as duas salas recebem ao vivo.
        for number, sender in enumerate(rooms):
            sender.locator("#composer textarea").fill(f"Aviso ao vivo {number}")
            sender.locator("#composer button").click()
            for page in rooms:
                expect(page.locator("#main-content")).to_contain_text(f"Aviso ao vivo {number}")
        now = settled(app, lambda s: s["streams"] == (5 if NO_WORKER else 1) and s["channels"] == 8)
        print("5 abas:", now)
        for number, page in enumerate(chats + rooms, 1):
            shot(page, f"1280-aba{number}" + ("-sem-worker" if NO_WORKER else ""))
        for number, page in enumerate((chats[1], rooms[1]), 1):
            page.set_viewport_size({"width": 390, "height": 780})
            assert not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth")
            shot(page, f"390-aba{number}" + ("-sem-worker" if NO_WORKER else ""))

        # Uma aba do Feed entra no mesmo fluxo e avisa da publicação de outra conta.
        feed = tab()
        feed.goto(origin + "/posts")
        settled(app, lambda s: s["streams"] == (6 if NO_WORKER else 1) and s["channels"] == 8)
        other = browser.new_context()
        author = other.new_page()
        author.goto(origin + "/register")
        author.get_by_label("Nome de exibição").fill("Beto")
        author.get_by_label("E-mail").fill("beto@example.test")
        author.get_by_label("Senha").fill("synthetic-edit-form-pass")
        author.locator('input[name="age"]').check()
        submit(author, "Criar workspace", "/register", origin)
        author.goto(origin + "/posts")
        form = author.locator("form.composer-card[action='/posts']")
        form.get_by_label("Texto", exact=True).fill("Publicação para o aviso ao vivo")
        submit(author, "Publicar", "/posts", origin)
        other.close()
        expect(feed.locator(".feed-fresh")).to_contain_text("1 publicação nova")
        shot(feed, "1280-feed" + ("-sem-worker" if NO_WORKER else ""))
        feed.close()
        settled(app, lambda s: s["streams"] == (5 if NO_WORKER else 1) and s["channels"] == 8)

        # Fechar abas libera os canais no servidor.
        channels = now["channels"]
        for page in rooms:
            page.close()
        settled(app, lambda s: s["channels"] < channels and s["streams"] == (3 if NO_WORKER else 1))
        left = [received(page) for page in chats]
        time.sleep(2)
        assert all(received(page) > count for page, count in zip(chats, left)), "as abas restantes pararam"
        for page in chats:
            page.close()
        settled(app, lambda s: s == {"streams": 0, "channels": 0})
        assert not external, external
        assert not errors, errors
        print("stream_mux: ok" + (" (sem SharedWorker)" if NO_WORKER else ""))
    finally:
        app.kill()
