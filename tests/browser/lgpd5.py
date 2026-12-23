"""After npm run build: LGPD fase 5 em Chromium a 1280 e 390 px: incidentes do workspace, aviso ao controlador, convidado com validade,
relatório do painel e declaração de idade mínima.

Banco PGlite temporário, contas sintéticas, nenhuma requisição externa. Defina SHOTS para salvar capturas.
Rode com: python tests/browser/csp_guard.py tests/browser/lgpd5.py
Ana é a dona; Gui entra como convidado com validade; Dan é responsável de privacidade (2FA simulada no banco) e avisa o workspace da Ana.
"""
import os
import re
import shutil
import subprocess
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from signup import after_signup
from auth_forms import ROOT

SHOTS = os.environ.get("SHOTS")
PASSWORD = "synthetic-lgpd5-form"
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { runRetention } from './dist/apps/web/src/retention.js';
import { createSession } from './dist/apps/web/src/auth.js';
import { createInterface } from 'node:readline';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
createInterface({ input: process.stdin }).on('line', async line => {
  if (line === 'WS') console.log((await one("SELECT w.id FROM workspace w JOIN account a ON a.id = w.owner_id WHERE a.email = 'ana@example.test'")).id);
  if (line === 'OFFICER') {
    const { id } = await one("SELECT id FROM account WHERE email = 'dan@example.test'");
    process.env.TALKBYTE_PRIVACY_OFFICERS = id;
    await db.query("INSERT INTO account_totp (account_id, secret, enabled_at) VALUES ($1, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', clock_timestamp()) ON CONFLICT (account_id) DO UPDATE SET enabled_at = clock_timestamp()", [id]);
    // Acesso privilegiado exige sessão aberta com fator forte (privileged.ts), como em tests/strong-session.ts.
    await db.query("UPDATE session SET auth_method = 'totp' WHERE account_id = $1", [id]);
    console.log('ok');
  }
  if (line === 'DAN_SESSION') {
    const { id } = await one("SELECT id FROM account WHERE email = 'dan@example.test'");
    const token = await createSession(db, id);
    await db.query("UPDATE session SET auth_method = 'totp' WHERE account_id = $1", [id]);
    console.log(token);
  }
  if (line === 'FORGET_AGE') {
    await db.transaction(async tx => {
      await tx.query("SELECT set_config('talkbyte.erasing', 'on', true)");
      await tx.query("DELETE FROM consent_record WHERE purpose = 'age_declaration'");
    });
    console.log('ok');
  }
  if (line === 'EXPIRE') {
    await db.query("UPDATE membership SET expires_at = clock_timestamp() - interval '1 minute' WHERE role = 'guest'");
    console.log(JSON.stringify(await runRetention(db, {})));
  }
});
"""

BROKEN = """() => {
  const broken = [];
  for (const cell of document.querySelectorAll('main h1, main h2, main h3, main p, main dd, main dt, main li, main label, main legend, main button, main a, main strong, main small, .privacy-table th, .privacy-table td, .privacy-table caption')) {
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


def watch_external(page, origin, external):
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)


def new_page(browser, origin, width, external):
    page = browser.new_context(viewport={"width": width, "height": 900 if width > 600 else 844}, accept_downloads=True).new_page()
    watch_external(page, origin, external)
    return page


def register(browser, origin, name, email, width, external, shot_form=None):
    page = new_page(browser, origin, width, external)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(PASSWORD)
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    box = page.get_by_label("Declaro ter pelo menos 18 anos de idade.")
    expect(box).to_be_visible()
    if shot_form:
        checks(page)
        shot(page, shot_form)
    box.check()
    with page.expect_response(lambda r: r.url == origin + "/register" and r.request.method == "POST"):
        page.get_by_role("button", name="Criar workspace", exact=True).click()
    after_signup(page, origin)
    return page


def login(browser, origin, email, width, external, expect_path="/"):
    page = new_page(browser, origin, width, external)
    page.goto(origin + "/login")
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(PASSWORD)
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    with page.expect_response(lambda r: r.url == origin + "/login" and r.request.method == "POST") as event:
        page.get_by_role("button", name="Entrar", exact=True).click()
    assert event.value.headers.get("location") == expect_path, event.value.headers.get("location")
    return page


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def checks(page):
    broken = page.evaluate(BROKEN)
    assert not broken, f"palavra quebrada no meio em {page.url}: {broken}"
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), f"rolagem horizontal em {page.url} a {page.viewport_size['width']} px (conteúdo {page.evaluate('document.documentElement.scrollWidth')})"


def say(app, line):
    app.stdin.write(line + "\n")
    app.stdin.flush()
    return app.stdout.readline().strip()


def submit(page, route, status=303):
    form = page.locator(f'form[action*="{route}"]').first
    with page.expect_response(lambda r: r.request.method == "POST" and route in r.url) as event:
        form.get_by_role("button").last.click()
    assert event.value.status == status, f"{route} HTTP {event.value.status}"
    return event.value


def code_from(url):
    return re.search(r"INC-\d{4}-[A-Z0-9]{8}", url).group(0)


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        for width, label in ((1280, "1280"), (390, "390")):
            if width == 1280:
                ana = register(browser, origin, "Ana", "ana@example.test", width, external, "lgpd5-1280-cadastro")
                gui = register(browser, origin, "Gui", "gui@example.test", width, external)
                dan = register(browser, origin, "Dan", "dan@example.test", width, external)
                workspace = say(app, "WS")
                assert say(app, "OFFICER") == "ok"
                # Convite de convidado com validade de 7 dias, pelo painel de acesso.
                ana.goto(f"{origin}/access?workspace={workspace}")
                ana.locator('select[name="role"]').first.select_option("guest")
                ana.get_by_label(re.compile("Validade do convidado em dias")).first.fill("7")
                checks(ana)
                with ana.expect_response(lambda r: r.request.method == "POST" and "/access/invites" in r.url):
                    ana.get_by_role("button", name="Criar convite").click()
                code = ana.get_by_label("Código do convite").input_value()
                accepted = gui.request.post(origin + "/invites/accept", form={"code": code}, headers={"Origin": origin}, max_redirects=0)
                assert accepted.status == 303
                ana.goto(f"{origin}/access?workspace={workspace}")
                expect(ana.get_by_text("Acesso até").first).to_be_visible()
                checks(ana)
                shot(ana, "lgpd5-1280-acesso-validade")
            else:
                ana = login(browser, origin, "ana@example.test", width, external)
                # O responsável tem 2FA (simulada no banco): a sessão vem direto do servidor de teste, sem passar pelo código.
                dan = new_page(browser, origin, width, external)
                dan.context.add_cookies([{"name": "tb_session", "value": say(app, "DAN_SESSION"), "url": origin}])
                workspace = say(app, "WS")
                register(browser, origin, "Eva", "eva@example.test", width, external, "lgpd5-390-cadastro")

            # Incidente do próprio workspace, aberto pelo dono.
            ana.goto(f"{origin}/workspace-privacy?workspace={workspace}")
            ana.get_by_role("link", name="Registro de incidentes do workspace").click()
            expect(ana.get_by_role("heading", name="Incidentes do workspace")).to_be_visible()
            ana.get_by_label(re.compile("^Título")).fill(f"Acesso indevido {label}")
            ana.get_by_label(re.compile("^Resumo")).fill("Um acesso indevido foi observado em uma conta de teste, sem dados pessoais aqui.")
            checks(ana)
            shot(ana, f"lgpd5-{label}-incidentes-lista")
            response = submit(ana, "/workspace-privacy/incidents")
            ana.wait_for_load_state()
            expect(ana.get_by_role("heading", name=re.compile("^Incidente INC-"))).to_be_visible()
            checks(ana)
            shot(ana, f"lgpd5-{label}-incidente-do-workspace")

            # Responsável da plataforma abre um incidente e avisa o workspace da Ana.
            dan.goto(origin + "/settings/privacy/incidents")
            dan.get_by_label(re.compile("^Título")).fill(f"Incidente da plataforma {label}")
            dan.get_by_label(re.compile("^Resumo")).fill("Credenciais de integração podem ter sido expostas; sem dados pessoais neste texto.")
            submit(dan, "/settings/privacy/incidents")
            dan.wait_for_load_state()
            expect(dan.get_by_role("heading", name="Workspaces afetados (aviso ao controlador cliente)")).to_be_visible()
            dan.get_by_label(re.compile("^Identificadores dos workspaces")).fill(workspace)
            dan.get_by_label(re.compile("^Mensagem ao dono")).fill("Troque as chaves de integração do workspace e confirme a ciência neste painel.")
            checks(dan)
            submit(dan, "/workspaces")
            dan.wait_for_load_state()
            expect(dan.get_by_text("Aguardando").first).to_be_visible()
            checks(dan)
            shot(dan, f"lgpd5-{label}-aviso-responsavel")

            # O dono vê o aviso no painel e na central, relatório e identificador.
            ana.goto(f"{origin}/settings/privacy")
            expect(ana.get_by_role("heading", name="Avisos de incidentes nos seus workspaces")).to_be_visible()
            checks(ana)
            shot(ana, f"lgpd5-{label}-central-aviso")
            ana.goto(f"{origin}/workspace-privacy?workspace={workspace}")
            expect(ana.get_by_role("heading", name="Incidentes e avisos")).to_be_visible()
            expect(ana.get_by_text("Troque as chaves de integração").first).to_be_visible()
            expect(ana.get_by_role("heading", name="Relatório do painel")).to_be_visible()
            checks(ana)
            shot(ana, f"lgpd5-{label}-painel-avisos")
            submit(ana, "/ack")
            ana.wait_for_load_state()
            expect(ana.get_by_text("Ciência registrada.").first).to_be_visible()
            checks(ana)
            shot(ana, f"lgpd5-{label}-painel-ciencia")
            with ana.expect_download() as download:
                ana.get_by_role("link", name="Baixar o relatório (JSON)").click()
            assert download.value.suggested_filename == "talkbyte-workspace-report.json"

            if width == 1280:
                # Convidado vencido: o agendador remove o acesso e o convidado perde o workspace.
                assert '"guest_expiry":1' in say(app, "EXPIRE")
                assert gui.request.get(f"{origin}/?workspace={workspace}").status in (403, 404)
                ana.goto(f"{origin}/workspace-privacy?workspace={workspace}")
                expect(ana.get_by_role("cell", name="Acesso de convidado encerrado por validade").first).to_be_visible()
                checks(ana)
                shot(ana, "lgpd5-1280-trilha-expiracao")

            # Conta anterior à regra de idade: o login leva à declaração, "Agora não" segue sem trancar.
            say(app, "FORGET_AGE")
            old = login(browser, origin, "ana@example.test", width, external, "/age")
            expect(old.get_by_role("heading", name="Idade mínima para usar o TalkByte")).to_be_visible()
            checks(old)
            shot(old, f"lgpd5-{label}-idade")
            old.get_by_role("link", name="Agora não").click()
            old.wait_for_load_state()
            assert old.url.rstrip("/") == origin, old.url
            old.goto(origin + "/age")
            old.get_by_label("Declaro ter pelo menos 18 anos de idade.").check()
            submit(old, "/age")
            old.goto(origin + "/settings/privacy")
            expect(old.get_by_text("Declaração de idade mínima (18 anos)").first).to_be_visible()
        assert not external, f"requisições externas: {external}"
        print("lgpd5: incidentes do workspace, aviso, validade, relatório e idade mínima aprovados a 1280 e 390 px.")
    finally:
        app.stdin.close()
        app.terminate()
