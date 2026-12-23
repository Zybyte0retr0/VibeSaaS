"""After npm run build: LGPD fase 3 em Chromium a 1280 e 390 px: registro de incidentes, trilha de auditoria e aviso sobre conversas.

Banco PGlite temporário, contas sintéticas, nenhuma requisição externa. Defina SHOTS para salvar capturas.
Rode com: python tests/browser/csp_guard.py tests/browser/lgpd3.py
Ana é a responsável (linha "OFFICER" no stdin) com 2FA (linha "FACTOR"); Beto é um titular comum.
"""
import os
import shutil
import subprocess
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from signup import after_signup
from auth_forms import ROOT

SHOTS = os.environ.get("SHOTS")
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { createInterface } from 'node:readline';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
createInterface({ input: process.stdin }).on('line', async line => {
  const { rows: [ana] } = await db.query("SELECT id FROM account WHERE email = 'ana@example.test'");
  if (line === 'OFFICER') process.env.TALKBYTE_PRIVACY_OFFICERS = ana.id;
  // Acesso privilegiado exige sessão aberta com fator forte (privileged.ts), como em tests/strong-session.ts.
  if (line === 'FACTOR') await db.query("UPDATE session SET auth_method = 'totp' WHERE account_id = $1", [ana.id]);
  if (line === 'FACTOR') await db.query("INSERT INTO account_totp (account_id, secret, enabled_at) VALUES ($1, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', now())", [ana.id]);
  console.log('ok');
});
"""

BROKEN = """() => {
  const broken = [];
  for (const cell of document.querySelectorAll('main h1, main h2, main h3, main p, main dd, main dt, main li, main label, main legend, main button, main a, main strong, .privacy-table th, .privacy-table td, .privacy-table caption')) {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of node.textContent.matchAll(/\\S+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
        const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)));
        if (lines.size > 1) broken.push(match[0]);
      }
    }
  }
  return [...new Set(broken)];
}"""


def register(browser, origin, name, email, viewport, external):
    page = browser.new_context(viewport=viewport).new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-lgpd3-form")
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    with page.expect_response(lambda r: r.url == origin + "/register" and r.request.method == "POST"):
        page.get_by_role("button", name="Criar workspace", exact=True).click()
    after_signup(page, origin)
    return page


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def checks(page):
    broken = page.evaluate(BROKEN)
    assert not broken, f"palavra quebrada no meio em {page.url}: {broken}"
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), f"rolagem horizontal em {page.url} a {page.viewport_size['width']} px (conteúdo {page.evaluate('document.documentElement.scrollWidth')})"


def act(page, origin, route):
    """Envia o formulário cujo action termina em `route` (o primeiro, se houver mais de um)."""
    form = page.locator(f'form[action$="{route}"]').first
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith(route)) as event:
        form.get_by_role("button").last.click()
    assert event.value.status == 303, f"{route} HTTP {event.value.status}"


def say(app, line):
    app.stdin.write(line + "\n")
    app.stdin.flush()
    assert app.stdout.readline().strip() == "ok"


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        ana = register(browser, origin, "Ana", "ana@example.test", {"width": 1280, "height": 900}, external)
        beto = register(browser, origin, "Beto", "beto@example.test", {"width": 1280, "height": 900}, external)
        say(app, "OFFICER")

        # Sem 2FA: página de ativação em vez do registro.
        ana.goto(origin + "/settings/privacy/incidents")
        expect(ana.get_by_role("heading", name="Ative a verificação em duas etapas")).to_be_visible()
        checks(ana)
        say(app, "FACTOR")

        # Central: bloco do responsável com incidentes e trilha; aviso sobre conversas.
        ana.goto(origin + "/settings/privacy")
        expect(ana.get_by_role("link", name="Registro de incidentes")).to_be_visible()
        expect(ana.get_by_role("link", name="Trilha de auditoria")).to_be_visible()
        expect(ana.get_by_text("Leitura de conversas pela CEZBYTE")).to_be_visible()
        checks(ana)
        shot(ana, "lgpd3-1280-central-responsavel")

        # Abrir incidente (ciência há 10 dias: os prazos já venceram).
        ana.goto(origin + "/settings/privacy/incidents")
        expect(ana.get_by_role("heading", name="Registro de incidentes")).to_be_visible()
        checks(ana)
        shot(ana, "lgpd3-1280-incidentes-lista")
        ana.get_by_label("Título (3 a 120 caracteres)").fill("Arquivo de apoio exposto em exercício")
        ana.get_by_label("Resumo do que se sabe, sem dados pessoais (10 a 2000 caracteres)").fill("Exercício de simulação: arquivo de apoio acessível por engano por algumas horas.")
        ana.get_by_label("Gravidade inicial").select_option("high")
        detected = (datetime.now(timezone.utc) - timedelta(days=10, hours=3)).strftime("%Y-%m-%d %H:%M")
        ana.get_by_label("Quando a equipe tomou ciência (AAAA‑MM‑DD HH:MM, horário de Brasília; em branco = agora)").fill(detected)
        act(ana, origin, "/settings/privacy/incidents")
        expect(ana.get_by_role("heading", name="Incidente")).to_be_visible()
        expect(ana.get_by_text("VENCIDO (decisão pendente)").first).to_be_visible()
        code = ana.locator("h1 .nw").inner_text()
        checks(ana)
        shot(ana, "lgpd3-1280-incidente-aberto")

        # Dados, risco, contenção, decisões, comunicação, encerramento.
        ana.get_by_label("Contato (e-mail)").check()
        ana.get_by_label("Quantidade de titulares (só o número)").fill("12")
        ana.get_by_label("Base da contagem").select_option("estimate")
        act(ana, origin, f"/settings/privacy/incidents/{code}/impact")
        ana.get_by_label("Dados de autenticação em sistemas").check()
        ana.get_by_label("Fundamentação (10 a 1500 caracteres, sem dados pessoais)").fill("Dados de contato expostos; possível phishing.")
        act(ana, origin, f"/settings/privacy/incidents/{code}/risk")
        ana.locator('form[action$="/containment"] select').select_option("contained")
        ana.get_by_label("O que foi feito (10 a 1500 caracteres)").fill("Arquivo removido e links revogados.")
        act(ana, origin, f"/settings/privacy/incidents/{code}/containment")
        # ANPD: comunicar. Titulares: não comunicar, com justificativa.
        def notice_form(which, route):
            return ana.locator(f'form[action$="{route}"]:has(input[name=notice][value={which}])')

        def send_notice(which, route):
            with ana.expect_response(lambda r: r.request.method == "POST" and r.url.endswith(route)) as event:
                notice_form(which, route).get_by_role("button").click()
            assert event.value.status == 303, f"{route} HTTP {event.value.status}"

        notice_form("anpd", "/decide").get_by_label("Decisão").select_option("notify")
        send_notice("anpd", "/decide")
        notice_form("holders", "/decide").get_by_label("Decisão").select_option("dont_notify")
        notice_form("holders", "/decide").get_by_label("Justificativa (10 a 1500 caracteres; obrigatória para não comunicar)").fill("Sem dano relevante aos titulares neste exercício.")
        send_notice("holders", "/decide")
        notice_form("anpd", "/communicated").get_by_label("Referência do envio (opcional, até 80 caracteres; sem dados pessoais)").fill("protocolo-fake-001")
        send_notice("anpd", "/communicated")
        checks(ana)
        shot(ana, "lgpd3-1280-incidente-andamento")
        ana.get_by_label("Lições aprendidas (10 a 2000 caracteres)").fill("Revisar a publicação de arquivos de apoio.")
        act(ana, origin, f"/settings/privacy/incidents/{code}/close")
        expect(ana.get_by_text("Lições aprendidas").first).to_be_visible()
        expect(ana.locator("ol.timeline li", has_text="Incidente encerrado")).to_have_count(1)
        checks(ana)
        shot(ana, "lgpd3-1280-incidente-encerrado")

        # Trilha de auditoria (1280): evento de login, incidente e visualização.
        ana.goto(origin + "/settings/privacy/audit")
        expect(ana.get_by_role("heading", name="Trilha de auditoria")).to_be_visible()
        expect(ana.get_by_role("cell", name="incident.closed")).to_be_visible()
        checks(ana)
        shot(ana, "lgpd3-1280-auditoria")
        ana.get_by_label("Grupo ou ação (ex.: login ou login.failure)").fill("incident")
        ana.get_by_role("button", name="Filtrar").click()
        expect(ana.get_by_role("cell", name="login.success")).to_have_count(0)
        checks(ana)

        # Celular (390 px): lista, incidente, trilha, central de um titular comum.
        ana.set_viewport_size({"width": 390, "height": 800})
        for route, name in [("/settings/privacy", "central-responsavel"), ("/settings/privacy/incidents?all=1", "incidentes-lista"),
                            (f"/settings/privacy/incidents/{code}", "incidente-encerrado"), ("/settings/privacy/audit", "auditoria")]:
            ana.goto(origin + route)
            checks(ana)
            shot(ana, "lgpd3-390-" + name)
        ana.goto(origin + "/settings/privacy/incidents")
        checks(ana)
        shot(ana, "lgpd3-390-incidentes-abrir")

        # Titular comum: sem acesso, e com o aviso sobre conversas.
        beto.set_viewport_size({"width": 390, "height": 800})
        response = beto.goto(origin + "/settings/privacy/incidents")
        assert response.status == 404
        response = beto.goto(origin + "/settings/privacy/audit")
        assert response.status == 404
        beto.goto(origin + "/settings/privacy")
        expect(beto.get_by_text("Leitura de conversas pela CEZBYTE")).to_be_visible()
        expect(beto.get_by_role("link", name="Registro de incidentes")).to_have_count(0)
        checks(beto)
        shot(beto, "lgpd3-390-titular-aviso-conversas")
        assert not external, external
        print("LGPD fase 3 aprovada em 1280 e 390 px.")
    finally:
        app.terminate()
