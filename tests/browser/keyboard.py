"""After npm run build: percorre as telas só com o teclado, em 1280 e 390 px e nos temas classic, light e terminal.

Verifica pular para o conteúdo, ordem do Tab em ordem de documento, foco visível e nunca coberto, alcance de todo
controle, <details> e o menu com Enter/Espaço/Escape, devolução do foco, anúncios (role=status/alert) e, no DOM,
rótulos, nomes, alt, um h1, landmarks e aria-current. Dados fictícios, banco temporário, nenhuma rede externa.
Use KEYBOARD_THEMES=classic KEYBOARD_VIEWS=1280 para rodar só uma combinação.
"""
import os
import shutil
import subprocess

from playwright.sync_api import expect, sync_playwright
from signup import LATER
from auth_forms import ROOT, SERVER

THEMES = os.environ.get("KEYBOARD_THEMES", "classic,light,terminal").split(",")
VIEWS = [int(item) for item in os.environ.get("KEYBOARD_VIEWS", "1280,390").split(",")]
FOCUSABLE = ('a[href],button,input:not([type=hidden]):not([type=radio]),select,textarea,summary,'
             '[tabindex]:not([tabindex="-1"])')

STATE = """() => {
  const e = document.activeElement;
  if (!e || e === document.body || e === document.documentElement) return null;
  const r = e.getBoundingClientRect(), s = getComputedStyle(e);
  const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
  const y = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
  const top = document.elementFromPoint(x, y);
  const shadow = s.boxShadow !== 'none' && /\\d+px/.test(s.boxShadow);
  return {
    tag: e.tagName.toLowerCase(), id: e.id, text: (e.getAttribute('aria-label') || e.textContent || e.name || '').trim().slice(0, 40),
    w: r.width, h: r.height, left: r.left, right: r.right, top: r.top, bottom: r.bottom,
    outline: s.outlineStyle !== 'none' ? parseFloat(s.outlineWidth) : 0, shadow,
    cover: top ? top.tagName + '.' + top.className + ' ' + (top.getAttribute('aria-label')||'') : '', rect: [r.top, r.bottom, r.left, r.right].join(), covered: !!top && top !== e && !e.contains(top) && !top.contains(e),
    order: Array.prototype.indexOf.call(document.querySelectorAll('*'), e),
    visible: e.checkVisibility({ visibilityProperty: true }) && r.width > 0 && r.height > 0,
    again: !!e.dataset.kbSeen, mark: (e.dataset.kbSeen = '1')
  };
}"""

AUDIT = """() => {
  const out = [];
  const named = e => (e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.getAttribute('title')
    || (e.labels && e.labels.length) || e.closest('label') || '').toString().length > 0;
  for (const e of document.querySelectorAll('input:not([type=hidden]):not([type=submit]), select, textarea'))
    if (!named(e)) out.push('sem rótulo: ' + e.outerHTML.slice(0, 90));
  for (const e of document.querySelectorAll('button:not([hidden]), [role=button], a[href]'))
    if (!(e.getAttribute('aria-label') || e.textContent.trim() || e.getAttribute('title'))) out.push('sem nome: ' + e.outerHTML.slice(0, 90));
  for (const e of document.querySelectorAll('img')) if (!e.hasAttribute('alt')) out.push('img sem alt: ' + e.src);
  const h1 = document.querySelectorAll('h1').length;
  if (h1 !== 1) out.push('h1 = ' + h1);
  if (document.querySelectorAll('main').length !== 1) out.push('main != 1');
  if (!document.querySelector('nav') && !document.querySelector('.auth-layout')) out.push('sem nav');
  const nav = document.querySelectorAll('nav [aria-current]').length;
  const links = document.querySelectorAll('nav.post-tabs, nav[aria-label=Salas], nav[aria-label=Canais]');
  if (links.length && !nav) out.push('nav sem aria-current');
  for (const e of document.querySelectorAll('[tabindex="0"]:not(a):not(button):not(input):not(summary):not(textarea):not(select)'))
    if (!e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby')) out.push('região rolável sem nome: ' + e.className);
  const ids = new Set();
  for (const e of document.querySelectorAll('[id]')) { if (ids.has(e.id)) out.push('id duplicado ' + e.id); ids.add(e.id); }
  return out;
}"""

UNREACHED = """() => Array.from(document.querySelectorAll('%s')).filter(e =>
  !e.disabled && e.checkVisibility({ visibilityProperty: true }) && !e.closest('[inert]') && e.tabIndex >= 0
  && !e.dataset.kbSeen && e.getBoundingClientRect().width > 0 && !e.closest('[hidden]')
).map(e => e.outerHTML.slice(0, 100))""" % FOCUSABLE


def audit(page, tag):
    problems = page.evaluate(AUDIT)
    assert not problems, f"{tag}: {problems}"


def walk(page, tag, limit=260):
    """Tab do início ao fim. Foco visível, descoberto, em ordem de documento e sem armadilha."""
    # Recomeça o ponto de partida do Tab no topo: com âncora no endereço (ex.: #comentarios) o reload começaria no meio da página.
    page.evaluate("() => window.history.replaceState(window.history.state, '', location.pathname + location.search)")
    page.reload()
    seen, last = [], -1
    for step in range(limit):
        page.keyboard.press("Tab")
        state = page.evaluate(STATE)
        if state is None or state["again"]:  # voltou ao início: ciclo completo, sem armadilha
            break
        label = f"{tag} #{step} <{state['tag']}> {state['text']!r}"
        assert state["visible"], f"{label}: foco em elemento oculto ou fora da tela"
        assert state["outline"] >= 2 or state["shadow"] or state["tag"] == "textarea" or state["tag"] == "input", \
            f"{label}: foco sem contorno de 2 px"
        assert not state["covered"], f"{label}: foco coberto por " + state['cover'] + ' ' + state['rect']
        assert state["right"] > 0 and state["left"] < page.viewport_size["width"], f"{label}: fora da largura"
        assert state["order"] >= last, f"{label}: Tab fora da ordem do documento"
        last = state["order"]
        seen.append(state)
    else:
        raise AssertionError(f"{tag}: armadilha de foco (sem ciclo em {limit} Tabs)")
    assert seen, f"{tag}: nada focável"
    missing = page.evaluate(UNREACHED)
    assert not missing, f"{tag}: controles inalcançáveis: {missing}"
    return seen


def skip_link(page, tag):
    page.reload()
    page.keyboard.press("Tab")
    assert page.evaluate("document.activeElement.classList.contains('skip-link')"), f"{tag}: primeiro Tab não é o link de pular"
    box = page.evaluate("(() => { const r = document.activeElement.getBoundingClientRect(); return [r.top, r.bottom, r.left]; })()")
    assert box[0] >= 0 and box[1] <= page.viewport_size["height"], f"{tag}: link de pular fora da tela ao focar"
    page.keyboard.press("Enter")
    assert page.evaluate("document.activeElement.id") == "main-content", f"{tag}: pular não levou ao conteúdo"


def visit(page, origin, path, tag, tabs=True):
    page.goto(origin + path)
    audit(page, tag)
    skip_link(page, tag)
    if tabs:
        walk(page, tag)
    page.evaluate("() => document.activeElement?.blur()")


def focused(page, handle):
    return page.evaluate("e => e === document.activeElement", handle)


def tab_to(page, locator, limit=200):
    """Chega ao controle só com Tab (ou Shift+Tab). Falha se for inalcançável."""
    handle = locator.first.element_handle()
    assert handle, f"controle inexistente: {locator}"
    if focused(page, handle):
        return handle
    for key in ("Tab", "Shift+Tab"):
        page.evaluate("() => { document.activeElement?.blur(); scrollTo(0, 0); }")
        for _ in range(limit):
            page.keyboard.press(key)
            if focused(page, handle):
                return handle
    raise AssertionError(f"inalcançável por teclado: {locator}")


def fill(page, locator, text):
    tab_to(page, locator)
    page.keyboard.press("Control+A")
    page.keyboard.type(text)


def press(page, locator, key="Enter", navigate=True):
    tab_to(page, locator)
    if navigate:
        with page.expect_navigation():
            page.keyboard.press(key)
    else:
        page.keyboard.press(key)


def announces(page, tag):
    live = page.locator('[role=status], [role=alert], [aria-live]').count()
    assert live, f"{tag}: sem região de anúncio"


def open_menu(page, tag):
    """Em 390 px o menu lateral é uma gaveta: abre com Enter, Escape fecha e devolve o foco ao botão."""
    if page.viewport_size["width"] > 720:
        return
    toggle = page.locator(".drawer-open")
    tab_to(page, toggle)
    page.keyboard.press("Enter")
    assert page.evaluate("document.activeElement.classList.contains('drawer-close')"), f"{tag}: gaveta não focou Fechar"
    seen = walk(page, tag + " gaveta", 120) if False else None
    for _ in range(60):  # o conteúdo atrás é inerte: o foco fica na gaveta ou sai para o navegador
        page.keyboard.press("Tab")
        assert page.evaluate("!document.activeElement.closest('main, .skip-link')"), f"{tag}: foco alcançou o conteúdo atrás da gaveta"
    page.keyboard.press("Escape")
    assert page.evaluate("document.activeElement.classList.contains('drawer-open')"), f"{tag}: Escape não devolveu o foco"
    page.keyboard.press("Enter")
    return seen


def details_toggle(page, summary, tag, keep_open=False):
    handle = tab_to(page, summary)
    was = page.evaluate("e => e.parentElement.open", handle)
    page.keyboard.press("Enter")
    assert page.evaluate("e => e.parentElement.open", handle) != was, f"{tag}: Enter não alterna <details>"
    page.keyboard.press("Space")
    assert page.evaluate("e => e.parentElement.open", handle) == was, f"{tag}: Espaço não alterna <details>"
    assert focused(page, handle), f"{tag}: <details> perdeu o foco"
    # Escape: com o <details> aberto e o foco dentro dele, fecha e devolve o foco ao summary.
    if not page.evaluate("e => e.parentElement.open", handle):
        page.keyboard.press("Enter")
    assert page.evaluate("e => e.parentElement.open", handle), f"{tag}: Enter não abriu para o teste de Escape"
    inside = page.evaluate("e => !!e.parentElement.querySelector('a[href],button,input:not([type=hidden]),select,textarea')", handle)
    if inside:
        page.keyboard.press("Tab")
        assert page.evaluate("e => e.parentElement.contains(document.activeElement) && document.activeElement !== e", handle), f"{tag}: Tab não entrou no <details>"
    page.keyboard.press("Escape")
    assert not page.evaluate("e => e.parentElement.open", handle), f"{tag}: Escape não fechou o <details>"
    assert focused(page, handle), f"{tag}: Escape não devolveu o foco ao summary"
    if keep_open:
        page.keyboard.press("Enter")
        assert page.evaluate("e => e.parentElement.open", handle)


def new_user(browser, origin, theme, width, n, errors):
    context = browser.new_context(viewport={"width": width, "height": 800 if width > 500 else 780})
    context.add_init_script("localStorage.setItem('talkbyte.appearance', JSON.stringify({theme: '%s'}))" % theme)
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    tag = f"{theme}/{width}"
    # Entrada errada primeiro: o erro precisa ser anunciado (role=alert).
    visit(page, origin, "/login", tag + " login")
    fill(page, page.get_by_label("E-mail"), "ninguem@example.test")
    fill(page, page.get_by_label("Senha"), "senha-errada-123")
    press(page, page.get_by_role("button", name="Entrar", exact=True))
    expect(page.get_by_role("alert")).to_be_visible()
    visit(page, origin, "/register", tag + " cadastro")
    fill(page, page.get_by_label("Nome de exibição"), f"Teclado {n}")
    fill(page, page.get_by_label("E-mail"), f"kb{n}-{theme}-{width}@example.test")
    fill(page, page.get_by_label("Senha"), "synthetic-keyboard-form")
    page.locator("input[name=age]").check()
    press(page, page.get_by_role("button", name="Criar workspace", exact=True))
    press(page, page.get_by_role("link", name=LATER, exact=True))
    assert page.url.rstrip("/") == origin, page.url
    return page, tag


def run(browser, origin, theme, width, n):
    errors = []
    page, tag = new_user(browser, origin, theme, width, n, errors)

    # Workspace: canal, mensagem, thread.
    visit(page, origin, "/", tag + " workspace")
    open_menu(page, tag)
    if width <= 720:
        page.keyboard.press("Escape")
    if width > 720:
        details_toggle(page, page.get_by_text("Mais ferramentas"), tag, keep_open=True)
        details_toggle(page, page.get_by_text("Aceitar convite"), tag)
    if width <= 720:
        tab_to(page, page.locator(".drawer-open"))
        page.keyboard.press("Enter")
    fill(page, page.get_by_label("Novo canal"), f"produto{n}")
    with page.expect_navigation():
        page.keyboard.press("Enter")
    expect(page.get_by_role("heading", name=f"# produto{n}")).to_be_visible()
    fill(page, page.get_by_label("Mensagem", exact=True), "Olá do teclado")
    press(page, page.get_by_role("button", name="Enviar"))
    expect(page.locator(".history p").get_by_text("Olá do teclado")).to_be_visible()
    visit(page, origin, page.url.replace(origin, ""), tag + " canal com mensagem")
    press(page, page.get_by_role("link", name="Abrir thread").first)
    audit(page, tag + " thread")
    fill(page, page.get_by_label("Resposta", exact=True), "Resposta pelo teclado")
    press(page, page.get_by_role("button", name="Responder"))
    expect(page.locator(".history p").get_by_text("Resposta pelo teclado")).to_be_visible()
    walk(page, tag + " thread")

    workspace = page.evaluate("new URL(document.querySelector('a[href*=\"workspace=\"]').href).searchParams.get('workspace')")
    visit(page, origin, f"/direct?workspace={workspace}", tag + " direct")
    visit(page, origin, "/workspaces", tag + " workspaces")
    fill(page, page.get_by_label("Nome", exact=False).first, f"Segundo {n}")
    press(page, page.get_by_role("button", name="Criar workspace").first)
    page.goto(origin + "/")  # o segundo workspace virou o ativo da sessão
    workspace = page.evaluate("new URL(document.querySelector('a[href*=\"workspace=\"]').href).searchParams.get('workspace')")
    visit(page, origin, f"/access?workspace={workspace}", tag + " acesso")
    visit(page, origin, "/dashboard", tag + " dashboard")
    visit(page, origin, "/profile", tag + " perfil")

    # Configurações: "Só neste aparelho" muda a densidade só com o teclado.
    visit(page, origin, "/settings", tag + " configurações")
    density = page.locator('[name="device-density"]')
    tab_to(page, density)
    page.keyboard.press("ArrowDown")
    expect(page.locator("html")).to_have_attribute("data-density", "compact")
    press(page, page.get_by_role("button", name="Voltar a seguir a conta"), navigate=False)
    expect(page.locator("html")).not_to_have_attribute("data-density", "compact")
    walk(page, tag + " configurações2")

    visit(page, origin, "/feed", tag + " leitor rss")
    details_toggle(page, page.locator(".publish summary"), tag + " rss")

    # Feed: publicar, curtir, salvar, comentar, denunciar.
    visit(page, origin, "/posts", tag + " feed")
    fill(page, page.get_by_label("Texto", exact=True), f"Publicado {n} só com teclado")
    press(page, page.get_by_role("button", name="Publicar"))
    expect(page.get_by_text(f"Publicado {n} só com teclado")).to_be_visible()
    audit(page, tag + " feed publicado")
    press(page, page.get_by_role("button", name="Curtir (0)").first)
    press(page, page.get_by_role("button", name="Salvar", exact=True).first)
    press(page, page.get_by_role("link", name="Comentários (0)").first)
    audit(page, tag + " publicação")
    fill(page, page.get_by_label("Novo comentário"), "Comentário pelo teclado")
    press(page, page.get_by_role("button", name="Comentar"))
    expect(page.get_by_text("Comentário pelo teclado").first).to_be_visible()
    walk(page, tag + " publicação2")
    visit(page, origin, "/posts/saved", tag + " salvos")
    visit(page, origin, "/posts/people", tag + " pessoas")

    # Skills: criar, ver versão, baixar.
    visit(page, origin, "/skills", tag + " skills")
    press(page, page.get_by_role("link", name="Nova skill"))
    audit(page, tag + " nova skill")
    tab_to(page, page.get_by_label("Licença (obrigatória)"))
    page.keyboard.type("MIT")
    fill(page, page.get_by_label("SKILL.md (comece"),
         f"---\nname: kb{n}-{theme}-{width}\ndescription: Skill de teste de teclado.\n---\nCorpo.")
    press(page, page.get_by_role("button", name="Publicar skill"))
    audit(page, tag + " skill")
    walk(page, tag + " skill")
    press(page, page.get_by_role("link", name="v1").first)
    audit(page, tag + " versão")
    walk(page, tag + " versão")
    download = page.get_by_role("link", name="manifest.json").first
    tab_to(page, download)
    with page.expect_download():
        page.keyboard.press("Enter")

    # Comunidades: criar, entrar na sala, mensagem, ferramentas de moderação.
    visit(page, origin, "/communities", tag + " comunidades")
    fill(page, page.get_by_label("Nome", exact=True).nth(1) if page.get_by_label("Nome", exact=True).count() > 1 else page.get_by_label("Nome", exact=True), f"Dev {n} {theme} {width}")
    fill(page, page.get_by_label("Tema", exact=True).nth(1), "SI e AGI")
    fill(page, page.get_by_label("Linguagem", exact=True).nth(1), "geral")
    fill(page, page.get_by_label("Idioma", exact=True).nth(1), "português")
    press(page, page.get_by_role("button", name="Criar comunidade"))
    expect(page.get_by_role("heading", name="# geral")).to_be_visible()
    audit(page, tag + " sala")
    walk(page, tag + " sala")
    fill(page, page.get_by_label("Mensagem", exact=True), "Mensagem da sala")
    press(page, page.get_by_role("button", name="Enviar"))
    expect(page.get_by_text("Mensagem da sala")).to_be_visible()
    room = page.url.replace(origin, "")
    base = room.split("/rooms/")[0]

    # Segunda conta, só com teclado: entrar na comunidade, denunciar no Feed e na sala, confirmar sem perder o foco.
    other, _ = new_user(browser, origin, theme, width, n + 100, errors)
    other.goto(origin + base)
    audit(other, tag + " comunidade")
    press(other, other.get_by_role("button", name="Entrar na comunidade"))
    expect(other.get_by_role("heading", name="# geral")).to_be_visible()
    visit(other, origin, room, tag + " sala de membro")
    details_toggle(other, other.get_by_text("Denunciar").first, tag + " denúncia", keep_open=True)
    press(other, other.get_by_role("button", name="Enviar denúncia").first)
    expect(other.get_by_role("status").filter(has_text="Denúncia")).to_be_visible()
    block = other.get_by_role("button", name="Bloquear").first
    tab_to(other, block)
    other.once("dialog", lambda dialog: dialog.dismiss())
    other.keyboard.press("Enter")
    assert focused(other, block.element_handle()), tag + ": o foco não voltou ao botão após o diálogo"
    other.goto(origin + "/posts")
    details_toggle(other, other.get_by_text("Denunciar").first, tag + " denúncia do feed", keep_open=True)
    press(other, other.get_by_role("button", name="Enviar denúncia").first)
    expect(other.get_by_role("status").filter(has_text="Denúncia enviada.")).to_be_visible()
    other.context.close()

    visit(page, origin, base + "/members", tag + " membros")
    visit(page, origin, base + "/moderation", tag + " moderação")
    visit(page, origin, "/community-blocks", tag + " bloqueados")
    visit(page, origin, "/agent", tag + " avisos")
    visit(page, origin, "/agent?room=limits", tag + " avisos de limites")
    expect(page.get_by_role('navigation', name='IAs', include_hidden=True).locator('[aria-current=page]')).to_have_count(1)
    visit(page, origin, "/devices?workspace=" + workspace, tag + " dispositivos")
    assert not errors, errors
    page.context.close()


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
    count = 0
    for width in VIEWS:
        for theme in THEMES:
            count += 1
            # Um servidor por combinação: o limite de 15 tentativas de login por minuto não pode mascarar falhas.
            with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT,
                                  stdout=subprocess.PIPE, text=True) as app:
                try:
                    origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
                    run(browser, origin, theme, width, count)
                    print(f"ok {theme} {width}px")
                finally:
                    app.terminate()
    print(f"Chromium {browser.version}: teclado aprovado em {count} combinações.")
    browser.close()
