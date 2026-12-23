"""Run after npm run build. Optional argument: pasta privada para as capturas de tela (dados fictícios).

Dashboard em 1280 e 390 px nos temas classic, light e terminal: cartões, estados vazios, teclado (Tab, foco visível,
Enter), sem rolagem horizontal, sem pedido externo e a escolha de "Tela inicial" em Configurações.
"""
import json
import shutil
import subprocess
import time
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from signup import after_signup
from auth_forms import ROOT

# Servidor de teste: o canal stdin só existe aqui (executa SQL fictício para montar o cenário), nunca na aplicação.
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
let buffer = '';
process.stdin.on('data', async chunk => {
  buffer += chunk;
  let cut;
  while ((cut = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, cut); buffer = buffer.slice(cut + 1);
    if (!line) continue;
    const { sql, params } = JSON.parse(line);
    const { rows } = await db.query(sql, params ?? []);
    console.log(JSON.stringify(rows));
  }
});
"""
shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
if shots:
    shots.mkdir(parents=True, exist_ok=True)
THEMES = ["classic", "light", "terminal"]
VIEWS = [1280, 390]
OVERFLOW = "() => document.documentElement.scrollWidth - document.documentElement.clientWidth"

with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"

        def sql(query, params=None):
            app.stdin.write(json.dumps({"sql": query, "params": params or []}) + "\n")
            app.stdin.flush()
            return json.loads(app.stdout.readline())

        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []

        def watch(page):
            page.on("request", lambda r: external.append(r.url) if not r.url.startswith(origin) and not r.url.startswith("data:") else None)
            page.on("pageerror", lambda error: external.append("erro: " + str(error)))

        def api(name, username):
            context = browser.new_context(base_url=origin)
            response = context.request.post("/register", form={
                "name": name, "username": username, "email": f"{username}@example.test", "password": "synthetic-dashboard-1", "age": "1"},
                headers={"Origin": origin}, max_redirects=0)
            assert response.status == 303, response.status
            return context

        def post(context, path, fields):
            response = context.request.post(path, form=fields, headers={"Origin": origin}, max_redirects=0)
            # O preenchimento passa da taxa de envio: espera o prazo que o servidor pede, como uma pessoa faria.
            for _ in range(20):
                if response.status != 429:
                    break
                time.sleep(int(response.headers["retry-after"]))
                response = context.request.post(path, form=fields, headers={"Origin": origin}, max_redirects=0)
            assert response.status == 303, (path, response.status)

        ana, beto, caio = api("Ana Lima", "ana-lima"), api("Beto Souza", "beto-souza"), api("Caio Reis", "caio-reis")
        ids = {u: sql("SELECT id FROM account WHERE username=$1", [u])[0]["id"] for u in ("ana-lima", "beto-souza", "caio-reis")}
        workspace = sql("SELECT id FROM workspace WHERE owner_id=$1", [ids["ana-lima"]])[0]["id"]
        sql("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member') RETURNING 1", [workspace, ids["beto-souza"]])
        post(beto, "/workspaces/select", {"workspace": workspace})
        sql("INSERT INTO channel (workspace_id, name) VALUES ($1,'produto') RETURNING 1", [workspace])
        geral = sql("SELECT id FROM channel WHERE workspace_id=$1 AND name='geral'", [workspace])[0]["id"]
        produto = sql("SELECT id FROM channel WHERE workspace_id=$1 AND name='produto'", [workspace])[0]["id"]
        started = beto.request.post("/direct/start", form={"peer": ids["ana-lima"]}, headers={"Origin": origin}, max_redirects=0)
        conversation = started.headers["location"].split("conversation=")[1]

        def chatter():
            for body in ["Bom dia, time! <b>negrito não deve aparecer</b>", "@ana-lima pode revisar o PR da API?", "Deploy de sexta confirmado."]:
                post(beto, "/messages", {"channel": geral, "body": body})
            post(beto, "/messages", {"channel": produto, "body": "Roteiro do trimestre atualizado."})
            for body in ["Tem um minuto?", "Preciso de uma ajuda com a migração."]:
                post(beto, "/direct/send", {"conversation": conversation, "body": body})

        # Comunidade fictícia com novidades (SQL direto: dados sintéticos).
        community = sql("""INSERT INTO community (slug,name,description,topic,language,locale,visibility,owner_id)
          VALUES ('dev-com-si','Dev com SI','Superinteligência e programação','SI e AGI','geral','português','public',$1) RETURNING id""", [ids["caio-reis"]])[0]["id"]
        sql("INSERT INTO community_member (community_id, account_id, state, role) VALUES ($1,$2,'active','member'),($1,$3,'active','member') RETURNING 1",
            [community, ids["caio-reis"], ids["ana-lima"]])
        room = sql("INSERT INTO community_room (community_id,name,position) VALUES ($1,'geral',1) RETURNING id", [community])[0]["id"]
        for body in ["Alguém testou o novo modelo?", "Resultados do benchmark saíram."]:
            sql("INSERT INTO community_message (community_id,room_id,author_id,body) VALUES ($1,$2,$3,$4) RETURNING 1", [community, room, ids["caio-reis"], body])
        # Feed.
        post(caio, "/posts", {"topic": "ia", "body": "Agentes locais já rodam bem em máquinas modestas.", "language": "", "code": ""})
        post(caio, "/posts", {"topic": "programacao", "body": "Dica: escreva o teste antes de corrigir o bug.", "language": "", "code": ""})
        first = sql("SELECT id::text FROM post ORDER BY id LIMIT 1")[0]["id"]
        post(beto, f"/posts/{first}/like", {})
        post(beto, f"/posts/{first}/comments", {"body": "Concordo!"})

        for width in VIEWS:
            for theme in THEMES:
                # Cada combinação entra com um cadastro novo (cookie), para não consumir os dados do cenário: o login
                # pela interface abriria o workspace e marcaria #geral como lido.
                context = browser.new_context(base_url=origin, viewport={"width": width, "height": 900 if width > 500 else 800},
                                              storage_state=ana.storage_state())
                context.add_init_script("localStorage.setItem('talkbyte.appearance', JSON.stringify({theme: '%s'}))" % theme)
                page = context.new_page()
                watch(page)
                tag = f"{theme}/{width}"
                chatter()
                page.goto("/dashboard")
                expect(page.get_by_role("heading", name="Dashboard", level=1)).to_be_visible()
                for title in ["Mensagens diretas", "Menções", "Canais com mensagens novas", "Comunidades que você segue", "Em alta no Feed"]:
                    expect(page.get_by_role("heading", name=title)).to_be_visible()
                expect(page.get_by_label("2 não lidas").first).to_be_visible()
                expect(page.locator("#dash-mentions ~ ul strong", has_text="Beto Souza").first).to_be_visible()
                expect(page.get_by_role("link", name="Dev com SI")).to_be_visible()
                assert page.locator("b").filter(has_text="negrito").count() == 0, "HTML da mensagem não foi escapado"
                assert page.evaluate(OVERFLOW) <= 0, f"{tag}: rolagem horizontal"
                # Teclado: o primeiro Tab é "Pular", depois só controles visíveis com foco marcado, e Enter abre o link.
                page.keyboard.press("Tab")
                assert page.evaluate("document.activeElement.classList.contains('skip-link')")
                page.keyboard.press("Enter")
                assert page.evaluate("document.activeElement.id") == "main-content"
                seen = 0
                for _ in range(40):
                    page.keyboard.press("Tab")
                    info = page.evaluate("""() => { const e = document.activeElement; const s = getComputedStyle(e); const r = e.getBoundingClientRect();
                      return { link: e.closest('.dash-list') !== null, outline: parseFloat(s.outlineWidth) * (s.outlineStyle !== 'none'),
                        shadow: s.boxShadow !== 'none', visible: r.width > 0 && r.height > 0 } }""")
                    assert info["visible"]
                    if info["link"]:
                        seen += 1
                        assert info["outline"] >= 2 or info["shadow"], f"{tag}: foco invisível"
                assert seen >= 5, f"{tag}: links dos cartões inalcançáveis ({seen})"
                if shots and theme == "classic":
                    page.goto("/dashboard")
                    page.screenshot(path=str(shots / f"painel-{width}.png"), full_page=True)
                if shots and theme in ("light", "terminal") and width == 1280:
                    page.screenshot(path=str(shots / f"painel-{theme}-{width}.png"), full_page=True)
                # Abrir um canal marca como lido e o painel reflete.
                page.goto(f"/?channel={geral}")
                page.goto("/dashboard")
                expect(page.get_by_text("Todos os canais estão em dia")).to_have_count(0)  # #produto continua
                expect(page.get_by_role("link", name="produto")).to_be_visible()
                page.get_by_role("button", name="Marcar tudo como lido").click()
                expect(page.get_by_text("Tudo marcado como lido.")).to_be_visible()
                expect(page.get_by_text("Todos os canais estão em dia")).to_be_visible()
                expect(page.get_by_text("Nenhuma mensagem direta nova")).to_be_visible()
                assert page.evaluate(OVERFLOW) <= 0
                if shots and theme == "classic":
                    page.screenshot(path=str(shots / f"painel-vazio-{width}.png"), full_page=True)
                # Configurações: escolha da tela inicial só com teclado e redirecionamento de "/".
                page.goto("/settings")
                expect(page.get_by_role("group", name="Tela inicial")).to_be_visible()
                page.locator('input[name="home"][value="dashboard"]').focus()
                page.keyboard.press("Space")
                page.get_by_role("button", name="Salvar tela inicial").focus()
                page.keyboard.press("Enter")
                expect(page.get_by_text("Tela inicial salva.")).to_be_visible()
                assert page.evaluate(OVERFLOW) <= 0
                if shots and theme == "classic":
                    page.screenshot(path=str(shots / f"configuracoes-{width}.png"), full_page=True)
                page.goto("/")
                assert page.url == origin + "/dashboard", page.url
                page.goto("/settings")
                page.locator('input[name="home"][value="workspace"]').check()
                page.get_by_role("button", name="Salvar tela inicial").click()
                page.goto("/")
                assert page.url == origin + "/", page.url
                # Conta nova: painel vazio e amigável.
                fresh = browser.new_context(base_url=origin, viewport={"width": width, "height": 800})
                fresh.add_init_script("localStorage.setItem('talkbyte.appearance', JSON.stringify({theme: '%s'}))" % theme)
                other = fresh.new_page()
                watch(other)
                other.goto("/register")
                other.get_by_label("Nome de exibição").fill("Vazio %s %s" % (theme, width))
                other.get_by_label("E-mail").fill(f"vazio-{theme}-{width}@example.test")
                other.get_by_label("Senha").fill("synthetic-dashboard-1")
                other.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
                other.get_by_role("button", name="Criar workspace", exact=True).click()
                after_signup(other, origin)
                other.goto("/dashboard")
                expect(other.get_by_text("Ninguém mencionou você")).to_be_visible()
                expect(other.get_by_text("Nenhuma mensagem direta nova")).to_be_visible()
                assert other.evaluate(OVERFLOW) <= 0
                if shots and theme == "classic":
                    other.screenshot(path=str(shots / f"painel-conta-nova-{width}.png"), full_page=True)
                fresh.close()
                context.close()
                print(f"ok {tag}")
        assert not external, external
        print(f"Chromium {browser.version}: dashboard aprovado em {len(THEMES) * len(VIEWS)} combinações.")
        browser.close()
    finally:
        app.terminate()
