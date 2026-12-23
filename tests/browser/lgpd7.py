"""After npm run build: LGPD fase 7 em Chromium a 1280 e 390 px: rotação do token, alertas de segurança, passkey nas ações sensíveis, cópia externa da ponta, cookies e link de pular.

Banco PGlite temporário, contas sintéticas, nenhuma requisição externa. Defina SHOTS para salvar capturas.
Rode com: python tests/browser/csp_guard.py tests/browser/lgpd7.py
Origem http://localhost:PORT (rpId "localhost"). Registro e login com passkey são REAIS: o navegador chama navigator.credentials contra o autenticador virtual
(WebAuthn.addVirtualAuthenticator, CTAP2, interno, com verificação do usuário), e o servidor confere a assinatura de verdade.
"""
import os
import re
import shutil
import subprocess
import tempfile
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from signup import after_signup
from auth_forms import ROOT

SHOTS = os.environ.get("SHOTS")
PASSWORD = "synthetic-lgpd7-form"
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { syncHeadFile } from './dist/apps/web/src/audit-chain.js';
import { totpCode } from './dist/apps/web/src/two-factor.js';
import { createInterface } from 'node:readline';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
createInterface({ input: process.stdin }).on('line', async line => {
  const [command, arg] = line.split(' ');
  if (command === 'CODE') {
    const { id } = await one('SELECT id FROM account WHERE email = $1', [arg]);
    await db.query('UPDATE account_totp SET last_step = 0 WHERE account_id = $1', [id]);
    const { secret } = await one('SELECT secret FROM account_totp WHERE account_id = $1', [id]);
    console.log(totpCode(db.secrets.open(secret, 'totp:' + id)));
  }
  if (command === 'ID') console.log((await one('SELECT id FROM account WHERE email = $1', [arg])).id);
  if (command === 'OFFICER') {
    const { id } = await one('SELECT id FROM account WHERE email = $1', [arg]);
    process.env.TALKBYTE_PRIVACY_OFFICERS = [process.env.TALKBYTE_PRIVACY_OFFICERS, id].filter(Boolean).join(',');
    // Acesso privilegiado exige sessão aberta com fator forte (privileged.ts), como em tests/strong-session.ts.
    await db.query("UPDATE session SET auth_method = 'totp' WHERE account_id = $1", [id]);
    console.log('ok');
  }
  if (command === 'AGE') {
    await db.query("UPDATE session SET issued_at = clock_timestamp() - interval '7 hours' WHERE account_id = (SELECT id FROM account WHERE email = $1) AND rotated_to IS NULL", [arg]);
    console.log('ok');
  }
  if (command === 'HEADFILE') {
    process.env.TALKBYTE_AUDIT_HEAD_FILE = arg;
    console.log((await syncHeadFile(db, arg)).state);
  }
  if (command === 'ROWS') console.log((await one('SELECT count(*)::int AS n FROM session s WHERE s.account_id = (SELECT id FROM account WHERE email = $1) AND s.rotated_to IS NULL AND s.expires_at > now()', [arg])).n);
});
"""

BROKEN = """() => {
  const broken = [];
  for (const cell of document.querySelectorAll('main h1, main h2, main h3, main p, main dd, main dt, main li, main label, main legend, main button, main a, main strong, main small, .privacy-table th, .privacy-table td, .privacy-table caption')) {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of node.textContent.matchAll(/[^\\s-]+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
        const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)));
        if (lines.size > 1) broken.push(match[0]);
      }
    }
  }
  return [...new Set(broken)];
}"""


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)


def checks(page):
    # Quebra depois de hífen ("e-mail") é quebra permitida entre partes: cada parte é medida separada. Hash e id longos quebram por design.
    broken = [word for word in page.evaluate(BROKEN) if not re.fullmatch(r"[0-9a-f-]{20,}", word)]
    assert not broken, f"palavra quebrada no meio em {page.url}: {broken}"
    wide = page.evaluate("() => [...document.querySelectorAll('main *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 4).map(e => e.tagName + '.' + e.className + ':' + e.textContent.slice(0, 40))")
    if not page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"):
        shot(page, 'overflow-debug')
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), f"rolagem horizontal em {page.url} a {page.viewport_size['width']} px: {wide}"


def say(app, line):
    app.stdin.write(line + "\n")
    app.stdin.flush()
    return app.stdout.readline().strip()


def new_page(browser, origin, width, external):
    context = browser.new_context(viewport={"width": width, "height": 900 if width > 600 else 844}, accept_downloads=True)
    page = context.new_page()
    page.on("request", lambda request: external.append(request.url) if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    return page


def authenticator(page):
    cdp = page.context.new_cdp_session(page)
    cdp.send("WebAuthn.enable")
    cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {"protocol": "ctap2", "transport": "internal", "hasResidentKey": True,
             "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True}})
    return cdp


def register(browser, origin, name, email, width, external):
    page = new_page(browser, origin, width, external)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(PASSWORD)
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    page.get_by_label("Declaro ter pelo menos 18 anos de idade.").check()
    with page.expect_response(lambda r: r.url == origin + "/register" and r.request.method == "POST"):
        page.get_by_role("button", name="Criar workspace", exact=True).click()
    after_signup(page, origin)
    return page


def password_login(page, origin, email, expect_path):
    page.context.clear_cookies()
    page.goto(origin + "/login")
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill(PASSWORD)
    page.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
    with page.expect_response(lambda r: r.url == origin + "/login" and r.request.method == "POST") as event:
        page.get_by_role("button", name="Entrar", exact=True).click()
    assert event.value.headers.get("location") == expect_path, event.value.headers.get("location")


def enable_2fa(page, app, origin, email):
    page.goto(origin + "/settings")
    start = page.locator('form[action="/settings/2fa/start"]')
    start.get_by_label("Senha atual").fill(PASSWORD)
    with page.expect_response(lambda r: "/settings/2fa/start" in r.url):
        start.get_by_role("button").click()
    confirm = page.locator('form[action="/settings/2fa/confirm"]')
    confirm.get_by_label(re.compile("Código de 6 dígitos")).fill(say(app, f"CODE {email}"))
    with page.expect_response(lambda r: "/settings/2fa/confirm" in r.url):
        confirm.get_by_role("button").click()
    expect(page.get_by_text("Verificação em duas etapas ativada.").first).to_be_visible()



def session_cookie(page):
    return next(item["value"] for item in page.context.cookies() if item["name"].endswith("tb_session"))


def full_page_skip_hidden(page):
    """O link some por recorte sem foco: 1x1 px, recortado, e não aparece em captura de página inteira."""
    info = page.evaluate("""() => { const el = document.querySelector('.skip-link'); const box = el.getBoundingClientRect(); const style = getComputedStyle(el);
      return { w: box.width, h: box.height, clip: style.clipPath, focused: document.activeElement === el }; }""")
    assert info["w"] <= 1.5 and info["h"] <= 1.5 and "inset" in info["clip"] and not info["focused"], info
    page.keyboard.press("Tab")
    shown = page.evaluate("""() => { const el = document.activeElement; const box = el.getBoundingClientRect();
      return { ok: el.classList.contains('skip-link'), w: box.width, clip: getComputedStyle(el).clipPath }; }""")
    assert shown["ok"] and shown["w"] > 100 and shown["clip"] == "none", shown
    page.evaluate("() => document.activeElement.blur()")


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://localhost:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        headfile = os.path.join(tempfile.mkdtemp(prefix="tb-head-"), "head.txt")
        for width, label in ((1280, "1280"), (390, "390")):
            email = f"ana{label}@example.test"
            ana = register(browser, origin, f"Ana {label}", email, width, external)
            authenticator(ana)

            # Link de pular: recortado sem foco, visível com foco, e nenhum "fantasma" no meio da captura de página inteira.
            ana.goto(origin + "/settings")
            full_page_skip_hidden(ana)
            checks(ana)
            shot(ana, f"lgpd7-{label}-configuracoes")

            # Rotação: com o token velho, a próxima página traz cookie novo e continua logada; sem mudar a lista de sessões.
            before = session_cookie(ana)
            assert say(app, f"AGE {email}") == "ok"
            ana.goto(origin + "/settings/privacy")
            after = session_cookie(ana)
            assert before != after, "cookie de sessão não foi trocado"
            expect(ana.get_by_role("heading", name="Privacidade e segurança")).to_be_visible()
            assert say(app, f"ROWS {email}") == "1"
            expect(ana.get_by_text("(esta sessão)")).to_have_count(1)

            # Cookies e rastreadores na central.
            ana.goto(origin + "/settings/privacy#cookies")
            expect(ana.get_by_role("heading", name="Cookies e rastreadores")).to_be_visible()
            expect(ana.get_by_text("não existe banner de consentimento")).to_be_visible()
            checks(ana)
            shot(ana, f"lgpd7-{label}-cookies")

            # Passkey + 2FA: exportar sem digitar o código, só com a passkey.
            ana.goto(origin + "/settings#passkeys")
            form = ana.locator("form[data-passkey-register]")
            form.get_by_label(re.compile("^Nome da passkey")).fill(f"Notebook {label}")
            form.get_by_label("Senha atual").fill(PASSWORD)
            form.get_by_role("button", name="Criar passkey").click()
            ana.wait_for_url(re.compile(r"/settings\?passkey=added"), timeout=8000)
            enable_2fa(ana, app, origin, email)
            ana.goto(origin + "/settings#export-title")
            export = ana.locator('form[action="/settings/export"]')
            expect(export.get_by_role("button", name="Usar passkey em vez do código")).to_be_visible()
            checks(ana)
            shot(ana, f"lgpd7-{label}-exportar-com-passkey")
            export.get_by_label("Senha atual").fill(PASSWORD)
            with ana.expect_download(timeout=10000) as download:
                export.get_by_role("button", name="Usar passkey em vez do código").click()
            assert download.value.suggested_filename == "talkbyte-meus-dados.json"
            # Uso único: a segunda exportação sem código é recusada.
            ana.goto(origin + "/settings#export-title")
            export = ana.locator('form[action="/settings/export"]')
            export.get_by_label("Senha atual").fill(PASSWORD)
            export.get_by_label(re.compile("^Código do aplicativo")).fill("")
            export.get_by_label(re.compile("^Código do aplicativo")).evaluate("el => el.required = false")
            with ana.expect_response(lambda r: "/settings/export" in r.url) as event:
                export.get_by_role("button", name="Baixar meus dados").click()
            assert event.value.status == 403, event.value.status

            # Alertas: outro navegador entra na conta da Beto (sem 2FA) e a faixa aparece nas duas sessões até marcar como visto.
            beto_email = f"beto{label}@example.test"
            beto = register(browser, origin, f"Beto {label}", beto_email, width, external)
            context = browser.new_context(viewport={"width": width, "height": 900 if width > 600 else 844}, user_agent="Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0")
            other = context.new_page()
            other.on("request", lambda request: external.append(request.url) if urlparse(request.url).netloc != urlparse(origin).netloc else None)
            password_login(other, origin, beto_email, "/")
            beto.goto(origin + "/settings/privacy")
            banner = beto.get_by_role("region", name="Alertas de segurança da conta")
            expect(banner).to_be_visible()
            expect(banner).to_contain_text("Firefox em Linux")
            expect(banner).to_contain_text("127.0.0.0/24")
            checks(beto)
            shot(beto, f"lgpd7-{label}-faixa-de-alerta")
            banner.get_by_role("link", name="Ver e responder").click()
            expect(beto.get_by_role("heading", name="Alertas de segurança")).to_be_visible()
            checks(beto)
            shot(beto, f"lgpd7-{label}-alertas")
            beto.get_by_role("button", name="Não fui eu: encerrar outras sessões").click()
            expect(beto.get_by_text("Sessões encerradas.")).to_be_visible()
            expect(beto.get_by_role("link", name="troque a senha")).to_be_visible()
            checks(beto)
            shot(beto, f"lgpd7-{label}-nao-fui-eu")
            other.goto(origin + "/settings")
            expect(other.get_by_text("Entre para continuar.")).to_be_visible()
            assert not beto.get_by_role("region", name="Alertas de segurança da conta").count(), "faixa some depois de responder"
            context.close()

            # Responsável: cópia externa da ponta na verificação e rótulo do Id da conta.
            dan = register(browser, origin, f"Dan {label}", f"dan{label}@example.test", width, external)
            enable_2fa(dan, app, origin, f"dan{label}@example.test")
            assert say(app, f"OFFICER dan{label}@example.test") == "ok"
            assert say(app, f"HEADFILE {headfile}{label}") == "ok"
            dan.goto(origin + "/settings/privacy/audit/verify")
            dan.get_by_role("button", name="Verificar a cadeia agora").click()
            expect(dan.get_by_text("A cópia externa confere com a trilha.")).to_be_visible()
            checks(dan)
            shot(dan, f"lgpd7-{label}-cadeia-copia-externa")
            dan.goto(origin + "/settings/privacy/emergency")
            expect(dan.get_by_label(re.compile(r"^Id da conta \(completo;"))).to_be_visible()
            checks(dan)
            shot(dan, f"lgpd7-{label}-emergencia")

        assert not external, f"requisições externas: {external}"
        print("lgpd7: ok em 1280 e 390 px")
    finally:
        app.stdin.close()
        app.terminate()
