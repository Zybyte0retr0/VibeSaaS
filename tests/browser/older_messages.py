"""After npm run build: "Mensagens mais antigas" em Chromium a 1280 e 390 px: a página anterior entra no topo sem mover a leitura,
foco e anúncio, edição e reação ao vivo sobre mensagem carregada, limite da página, link direto, sem JavaScript, sala e fio de
comunidade. Banco PGlite temporário, contas e textos sintéticos, nenhum pedido externo. SHOTS grava prints em escala 2 e
SEED muda a quantidade de mensagens do canal (padrão 700). As medidas saem no terminal.
Rode com: python tests/browser/csp_guard.py tests/browser/older_messages.py
"""
import os
import shutil
import subprocess
import time
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT
from signup import signup

SHOTS = os.environ.get("SHOTS")
SEED = int(os.environ.get("SEED", "700"))
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
const account = "SELECT id FROM account WHERE email = 'ana@example.test'";
const channel = `SELECT c.id FROM channel c JOIN workspace w ON w.id = c.workspace_id WHERE w.owner_id = (${account}) LIMIT 1`;
process.stdin.on('data', async data => {
  const [command, value] = String(data).trim().split(' ');
  if (command === 'channel') {
    await db.query(`INSERT INTO message (channel_id, author_id, body, created_at)
      SELECT (${channel}), (${account}), CASE WHEN n = $1::int - 120 THEN 'Guia do deploy: https://example.test/guia'
        ELSE 'Mensagem fictícia número ' || n END, now() - make_interval(mins => ($1::int - n) * 7)
      FROM generate_series(1, $1::int) n`, [value]);
    await db.query(`INSERT INTO channel_reply (parent_id, author_id, body) SELECT (SELECT max(id) FROM message), (${account}), 'Resposta fictícia ' || n FROM generate_series(1, 90) n`);
  }
  if (command === 'room') {
    // Datadas de ontem: a mensagem ao vivo abre "Hoje" e a carga não conta no limite de envios da conta.
    await db.query(`INSERT INTO community_message (community_id, room_id, author_id, body, created_at)
      SELECT r.community_id, r.id, (${account}), 'Ideia fictícia número ' || n, now() - interval '1 day' FROM community_room r, generate_series(1, $1::int) n WHERE r.position = 1`, [value]);
    await db.query(`INSERT INTO community_reply (community_id, room_id, message_id, author_id, body, created_at)
      SELECT m.community_id, m.room_id, m.id, (${account}), 'Retorno fictício ' || n, now() - interval '1 day'
      FROM (SELECT * FROM community_message ORDER BY id DESC LIMIT 1) m, generate_series(1, 230) n`);
  }
  let answer = 'ok';
  if (command === 'turn') {
    // Canal cuja última mensagem é de ontem: a próxima abre um dia novo.
    const { rows: [made] } = await db.query(`INSERT INTO channel (workspace_id, name) SELECT w.id, 'virada-' || $1 FROM workspace w WHERE w.owner_id = (${account}) LIMIT 1 RETURNING id`, [value]);
    await db.query(`INSERT INTO message (channel_id, author_id, body, created_at) VALUES ($1, (${account}), 'Última mensagem de ontem', now() - interval '1 day')`, [made.id]);
    answer = 'ok ' + made.id;
  }
  if (command === 'drop') app.closeAllConnections();
  console.log(answer);
});
"""

VIEWPORTS = [("1280", {"width": 1280, "height": 800}, False), ("390", {"width": 390, "height": 780}, True)]


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"))


def no_overflow(page, label):
    assert not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"), f"rolagem horizontal em {label}"


def check_days(page, box, label):
    """Um separador por dia, em ordem, sempre antes de uma mensagem; nenhuma sequência atravessa um separador."""
    problems = page.locator(box).evaluate("""node => {
      const marks = [...node.querySelectorAll(':scope > .day-separator:not([data-root])')];
      const days = marks.map(mark => mark.dataset.day), found = [];
      if (!marks.length) found.push('sem separador');
      if (String(days) !== String([...new Set(days)].sort())) found.push('repetido ou fora de ordem: ' + days);
      for (const mark of marks) {
        const next = mark.nextElementSibling;
        if (next?.tagName !== 'ARTICLE') found.push('separador solto: ' + mark.dataset.day);
        else if (next.classList.contains('continued')) found.push('sequência atravessa o dia ' + mark.dataset.day);
      }
      let day = '';
      const format = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
      for (const item of node.querySelectorAll(':scope > .day-separator:not([data-root]), :scope > article:not([data-root])')) {
        if (item.dataset.day) day = item.dataset.day;
        else if (format.format(new Date(item.querySelector('time').dateTime)) !== day) { found.push('mensagem no dia errado: ' + item.dataset.id); break; }
      }
      return found;
    }""")
    assert not problems, f"{label}: {problems}"


def load_older(page, box, label):
    """Clica no link com o topo à vista e confere que a primeira mensagem não se move."""
    history = page.locator(box)
    history.evaluate("node => node.scrollTop = 0")
    first = history.locator("article:not([data-root])").first
    first_id = first.get_attribute("data-id")
    anchor = history.locator(f'article[data-id="{first_id}"]:not([data-root])')
    # Posição dentro do histórico: a linha de presença acima dele pode aparecer a qualquer momento.
    where = lambda: anchor.evaluate("node => node.getBoundingClientRect().top - node.closest('.history, .community-history').getBoundingClientRect().top")
    top = where()
    before = history.locator("article:not([data-root])").count()
    link = history.get_by_role("link", name="Mensagens mais antigas")
    assert link.bounding_box()["height"] >= 44, "alvo de toque menor que 44 px"
    started = time.monotonic()
    link.click()
    expect(page.locator(".older-status")).to_contain_text("carregada")
    elapsed = (time.monotonic() - started) * 1000
    after = history.locator("article:not([data-root])").count()
    assert after > before, f"nada carregado em {label}"
    assert abs(where() - top) <= 2, f"a leitura se moveu em {label}: {top} -> {where()}"
    expect(anchor).to_be_focused()
    expect(page.locator(".older-status")).to_contain_text(f"{after - before} mensagens mais antigas carregadas.")
    ids = history.locator("article:not([data-root])").evaluate_all("nodes => nodes.map(node => Number(node.dataset.id))")
    assert ids == sorted(set(ids)), f"ordem ou repetição em {label}"
    check_days(page, box, label)
    return before, after, elapsed


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []

        def tell(command):
            app.stdin.write(command + "\n")
            app.stdin.flush()
            answer = app.stdout.readline().strip()
            assert answer.startswith("ok")
            return answer[3:]

        def context(viewport, touch, **options):
            made = browser.new_context(viewport=viewport, has_touch=touch, is_mobile=touch, device_scale_factor=2, **options)
            made.on("request", lambda request: external.append(request.url)
                    if urlparse(request.url).netloc not in (urlparse(origin).netloc, "") else None)
            return made

        setup = context(*VIEWPORTS[0][1:])
        page = setup.new_page()
        page.goto(origin + "/register")
        page.get_by_label("Nome de exibição").fill("Ana")
        page.get_by_label("E-mail").fill("ana@example.test")
        page.get_by_label("Senha").fill("synthetic-history-pass")
        page.locator('input[name="age"]').check()
        signup(page, origin)
        tell(f"channel {SEED}")
        page.goto(origin + "/communities")
        page.goto(origin + "/")
        state = setup.storage_state()
        response = page.request.post(origin + "/communities", headers={"Origin": origin}, form={
            "name": "Dev com SI", "topic": "SI", "language": "geral", "locale": "português", "description": "", "visibility": "public"}, max_redirects=0)
        base = response.headers["location"]
        tell("room 130")

        for label, viewport, touch in VIEWPORTS:
            made = context(viewport, touch, storage_state=state)
            page = made.new_page()
            page.on("dialog", lambda dialog: dialog.accept())
            started = time.monotonic()
            page.goto(origin + "/")
            expect(page.locator(".history article")).to_have_count(100)
            print(f"[{label}] abrir canal com {SEED} mensagens: {(time.monotonic() - started) * 1000:.0f} ms, "
                  f"{len(page.content()) // 1024} KB de HTML")
            page.locator(".history").evaluate("node => node.scrollTop = 0")
            shot(page, f"canal-{label}-topo")
            before, after, elapsed = load_older(page, ".history", f"canal {label}")
            print(f"[{label}] carregar mais antigas: {before} -> {after} artigos em {elapsed:.0f} ms")
            assert (before, after) == (100, 150)
            page.locator(".history").evaluate("node => node.scrollTop -= 220")
            shot(page, f"canal-{label}-carregadas")
            no_overflow(page, f"canal {label}")
            # O link do texto antigo foi desenhado como os demais.
            expect(page.locator('.history a[href="https://example.test/guia"]')).to_have_count(1)

            # Edição e reação em mensagem carregada chegam ao vivo (outra aba da mesma conta).
            oldest = page.locator(".history article").first.get_attribute("data-id")
            other = made.new_page()
            other.goto(origin + "/")
            workspace = other.locator("form.side-search input[name=workspace]").input_value()
            revision = other.locator(".workspace").get_attribute("data-scope")
            for path, form in [("edit", {"kind": "channel", "id": oldest, "body": f"Editada ao vivo ({label})"}),
                               ("react", {"kind": "channel", "id": oldest, "code": "party"})]:
                result = other.request.post(f"{origin}/messages/{path}?workspace={workspace}&v={revision}",
                                            headers={"Origin": origin}, form=form, max_redirects=0)
                assert result.status == 303, result.status
            target = page.locator(f'.history article[data-id="{oldest}"]')
            expect(target.locator("p")).to_have_text(f"Editada ao vivo ({label})")
            expect(target.locator(".reactions .count")).to_have_text("1")
            # Mensagem nova continua chegando no fim, sem levar quem lê o histórico.
            top = page.locator(".history").evaluate("node => node.scrollTop")
            other.get_by_label("Mensagem", exact=True).fill(f"Novidade fictícia {label}")
            with other.expect_navigation():
                other.get_by_role("button", name="Enviar").click()
            expect(page.locator(".history article").last).to_contain_text(f"Novidade fictícia {label}")
            assert abs(page.locator(".history").evaluate("node => node.scrollTop") - top) <= 2
            other.close()

            # Teclado: Enter no link; depois, o limite da página (500) devolve o link à navegação comum.
            history = page.locator(".history")
            expect(history.locator(".day-separator").last).to_have_text("Hoje")
            history.locator("a[data-older]").focus()
            page.keyboard.press("Enter")
            expect(page.locator(".older-status")).to_contain_text("50 mensagens")
            while history.locator("article").count() < 500:
                count = history.locator("article").count()
                started = time.monotonic()
                history.locator("a[data-older]").click()
                expect(history.locator("article")).not_to_have_count(count)
                last = (time.monotonic() - started) * 1000
            print(f"[{label}] último carregamento com {history.locator('article').count()} artigos: {last:.0f} ms; "
                  f"nós no DOM: {page.evaluate('document.getElementsByTagName(\"*\").length')}")
            check_days(page, ".history", f"500 {label}")
            # Com 500 mensagens há pelo menos dois dias anteriores na tela, a qualquer hora do dia.
            history.locator('.day-separator:text-is("Ontem")').first.evaluate("node => node.scrollIntoView({ block: 'center' })")
            shot(page, f"canal-{label}-dias")
            with page.expect_navigation():
                history.locator("a[data-older]").click()
            assert "before=" in page.url
            expect(page.locator(".history article")).to_have_count(50)
            expect(page.get_by_role("link", name="Voltar às mensagens recentes")).to_be_visible()
            expect(page.locator("#composer")).to_have_count(0)
            no_overflow(page, f"página antiga {label}")

            # Link direto para mensagem antiga abre no ponto certo; "Início da conversa" no começo.
            middle = int(page.locator(".history article").nth(20).get_attribute("data-id"))
            page.goto(f"{origin}/?workspace={workspace}&before={middle + 1}#m-channel-{middle}")
            expect(page.locator(f"#m-channel-{middle}")).to_be_in_viewport()
            shot(page, f"canal-{label}-link-direto")
            first_ids = page.evaluate("Number(document.querySelector('.history article').dataset.id)")
            page.goto(f"{origin}/?workspace={workspace}&before={first_ids - SEED + 600}")
            while page.locator(".history a[data-older]").count():
                count = page.locator(".history article").count()
                page.locator(".history a[data-older]").click()
                expect(page.locator(".history article")).not_to_have_count(count)
            expect(page.locator(".history .history-start")).to_have_text("Início da conversa")
            page.locator(".history").evaluate("node => node.scrollTop = 0")
            shot(page, f"canal-{label}-inicio")
            # Link direto para mensagem recente, na tela ao vivo, também não é levado para o fim.
            page.goto(f"{origin}/")
            recent = page.locator(".history article").nth(5).get_attribute("data-id")
            page.goto(f"{origin}/?workspace={workspace}#m-channel-{recent}")
            expect(page.locator(f"#m-channel-{recent}")).to_be_in_viewport()

            # Virada do dia com a tela aberta: a mensagem nova abre "Hoje", inclusive depois de o fluxo cair e voltar.
            channel = tell(f"turn {label}")
            page.goto(f"{origin}/?workspace={workspace}&channel={channel}")
            marks = page.locator(".history .day-separator")
            expect(marks).to_have_text(["Ontem"])
            for round in range(2):
                if round:
                    tell("drop")
                    expect(page.locator(".live-status")).to_have_text("", timeout=15000)
                sender = made.new_page()
                sender.goto(f"{origin}/?workspace={workspace}&channel={channel}")
                sender.get_by_label("Mensagem", exact=True).fill(f"Depois da meia-noite {round}")
                with sender.expect_navigation():
                    sender.get_by_role("button", name="Enviar").click()
                sender.close()
                expect(page.locator(".history article")).to_have_count(2 + round, timeout=15000)
                expect(marks).to_have_text(["Ontem", "Hoje"])
            check_days(page, ".history", f"virada {label}")
            shot(page, f"canal-{label}-virada")
            # Passada a meia-noite sem mensagem nova, os rótulos se atualizam sozinhos.
            # Relógio adiantado vale para o contexto inteiro: usa um só para isto.
            tomorrow = context(viewport, touch, storage_state=state)
            later = tomorrow.new_page()
            later.clock.install()
            later.goto(f"{origin}/?workspace={workspace}&channel={channel}")
            expect(later.locator(".history .day-separator")).to_have_text(["Ontem", "Hoje"])
            later.clock.fast_forward("24:00:00")
            expect(later.locator(".history .day-separator").last).to_have_text("Ontem")
            expect(later.locator(".history .day-separator").first).not_to_have_text("Ontem")
            tomorrow.close()

            # Thread do canal.
            page.goto(origin + "/")
            thread_base = page.locator(".history").get_attribute("data-thread-base")
            # As respostas estão na última mensagem criada na carga (as mais novas vieram depois, nas outras telas).
            root = page.locator(".history article", has_text=f"Mensagem fictícia número {SEED}").get_attribute("data-id")
            page.goto(f"{origin}{thread_base}&message={root}")
            assert load_older(page, ".history", f"thread {label}")[:2] == (50, 90)
            expect(page.locator(".history .history-start")).to_be_visible()

            # Sala e fio de comunidade.
            page.goto(origin + base)
            expect(page.locator(".community-history article")).to_have_count(50)
            assert load_older(page, ".community-history", f"sala {label}")[:2] == (50, 100)
            shot(page, f"sala-{label}-carregadas")
            oldest = page.locator(".community-history article").first
            if oldest.locator(".msg-more").is_visible():  # no toque, o "⋯" abre a folha
                oldest.locator(".msg-more").click()
            else:
                oldest.hover()
            oldest.locator(".react-add summary").click()
            oldest.locator('.react-menu form[data-code="up"] button').click()
            expect(oldest.locator(".reactions .count").first).to_have_text("1")
            no_overflow(page, f"sala {label}")
            # Mensagem ao vivo na sala: abre "Hoje" na primeira vez e não repete o separador na segunda.
            sender = made.new_page()
            sender.goto(page.url)
            sender.get_by_label("Mensagem", exact=True).fill(f"Ideia ao vivo {label}")
            with sender.expect_navigation():
                sender.get_by_role("button", name="Enviar").click()
            sender.close()
            expect(page.locator(".community-history article").last).to_contain_text(f"Ideia ao vivo {label}")
            check_days(page, ".community-history", f"sala ao vivo {label}")
            expect(page.locator(".community-history .day-separator")).to_have_text(["Ontem", "Hoje"])
            page.goto(origin + base)
            page.locator(".community-history article", has_text="Ideia fictícia número 130").locator(".thread-link").click()
            expect(page.locator(".community-replies article")).to_have_count(200)
            assert load_older(page, ".community-replies", f"fio {label}")[:2] == (200, 230)
            no_overflow(page, f"fio {label}")
            made.close()

            # Sem JavaScript o link é uma navegação comum.
            plain = context(viewport, touch, storage_state=state, java_script_enabled=False)
            page = plain.new_page()
            page.goto(origin + "/")
            with page.expect_navigation():
                page.get_by_role("link", name="Mensagens mais antigas").click()
            assert "before=" in page.url
            expect(page.locator(".history article")).to_have_count(50)
            check_days(page, ".history", f"sem JavaScript {label}")
            shot(page, f"canal-{label}-sem-javascript")
            with page.expect_navigation():
                page.get_by_role("link", name="Voltar às mensagens recentes").click()
            expect(page.locator(".history article")).to_have_count(100)
            plain.close()

        assert not external, external
        browser.close()
        print("Mensagens mais antigas: 1280 e 390 px aprovados.")
    finally:
        app.terminate()
