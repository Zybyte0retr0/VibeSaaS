"""After npm run build: "Ir para…", status, silenciar, salvar e marcar como não lida em Chromium, com banco temporário e contas
sintéticas. 1280 px (mouse e teclado) e 390 px (toque). Set SHOTS to a directory to save screenshots.
Rode com: python tests/browser/csp_guard.py tests/browser/slack_discord.py
"""
import os
import re
import shutil
import subprocess

from playwright.sync_api import expect, sync_playwright
from signup import signup
from auth_forms import ROOT, SERVER, submit

SHOTS = os.environ.get("SHOTS")


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"))


def fits(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"rolagem horizontal em {page.url}"


def register(browser, origin, name, email, **options):
    page = browser.new_context(**options).new_page()
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-slack-form-pass")
    page.locator('input[name="age"]').check()
    signup(page, origin)
    page.on("dialog", lambda dialog: dialog.accept())
    return page


def send(page, text):
    page.get_by_label("Mensagem", exact=True).fill(text)
    with page.expect_navigation():
        page.get_by_role("button", name="Enviar", exact=True).click()


def article(page, text):
    return page.locator(".history > article", has_text=text)


def extra(page, text, action, touch=False):
    item = article(page, text)
    if touch:
        item.locator(".msg-more").tap()
    else:
        item.hover()
    item.locator(".msg-extra > summary").click()
    item.get_by_role("button", name=action, exact=True).click()


def run(origin, browser):
    desktop = {"viewport": {"width": 1280, "height": 800}, "device_scale_factor": 2}
    mobile = {"viewport": {"width": 390, "height": 844}, "device_scale_factor": 2, "has_touch": True, "is_mobile": True}
    owner = register(browser, origin, "Dona Teste", "dona@example.test", **desktop)
    owner.goto(origin + "/access")
    owner.locator('form[action^="/access/invites"] button').first.click()
    code = owner.locator('input[name="invite-code"]').input_value()
    member = register(browser, origin, "Membra Teste", "membra@example.test", **mobile)
    member.goto(origin + "/")
    member.locator(".drawer-open").tap()
    member.locator("details.tools > summary").tap()
    member.locator("details.invite > summary").tap()
    member.locator('details.invite input[name="code"]').fill(code)
    with member.expect_navigation():
        member.get_by_role("button", name="Participar", exact=True).tap()
    shared = member.url

    owner.goto(shared)
    owner.get_by_label("Novo canal").fill("produto")
    with owner.expect_navigation():
        owner.get_by_role("button", name="Criar canal").click()
    product = owner.url
    owner.goto(shared)
    send(owner, "primeira mensagem sintética")
    send(owner, "segunda mensagem sintética")

    # Status: formulário no perfil.
    owner.goto(origin + "/profile")
    owner.get_by_label("Emoji").select_option("☕")
    owner.get_by_label("Texto (opcional)").fill("Pausa para o café")
    with owner.expect_navigation():
        owner.get_by_role("button", name="Salvar status").click()
    expect(owner.get_by_role("status").filter(has_text="Status atualizado")).to_be_visible()
    shot(owner, "status-perfil-1280")
    fits(owner)

    # "Ir para…": atalho, botão, setas, Enter, Esc e foco de volta.
    owner.goto(shared)
    field = owner.get_by_label("Mensagem", exact=True)
    field.click()
    owner.keyboard.press("Control+k")
    dialog = owner.get_by_role("dialog", name="Ir para…")
    expect(dialog).to_be_visible()
    combo = dialog.get_by_role("combobox")
    expect(combo).to_be_focused()
    expect(dialog.get_by_role("option").first).to_be_visible()
    combo.fill("prod")
    expect(dialog.get_by_role("option")).to_have_count(1)
    expect(dialog.get_by_role("option").first).to_have_attribute("aria-selected", "true")
    owner.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    expect(field).to_be_focused()
    owner.get_by_role("button", name="Ir para…").click()
    expect(dialog.get_by_role("option").first).to_be_visible()
    for _ in range(3):
        owner.keyboard.press("Tab")
        assert owner.evaluate("document.querySelector('dialog.goto').contains(document.activeElement) || document.activeElement === document.body"), "foco saiu do diálogo"
    combo.focus()
    shot(owner, "ir-para-1280")
    first = combo.get_attribute("aria-activedescendant")
    owner.keyboard.press("ArrowDown")
    assert combo.get_attribute("aria-activedescendant") != first
    combo.fill("produto")
    with owner.expect_navigation():
        owner.keyboard.press("Enter")
    assert owner.url == origin + "/" + product.split("/", 3)[3].split("#")[0] or "channel=" in owner.url
    expect(owner.locator("h1")).to_contain_text("produto")
    # "/" continua focando a busca.
    owner.locator("h1").click()
    owner.keyboard.press("/")
    expect(owner.locator("[data-message-search]")).to_be_focused()

    # "Mais": salvar e marcar como não lida, no celular (folha de ações).
    member.goto(shared)
    fits(member)
    extra(member, "primeira mensagem", "Salvar", touch=True)
    expect(member.locator(".live-status")).to_have_text("Mensagem salva.")
    article(member, "primeira mensagem").locator(".msg-more").tap()
    article(member, "primeira mensagem").locator(".msg-extra > summary").click()
    expect(article(member, "primeira mensagem").get_by_role("button", name="Remover dos salvos")).to_be_visible()
    shot(member, "mais-390")
    member.locator(".msg-actions:popover-open .msg-close").tap()

    # Computador: em repouso nada aparece; o menu "Mais" abre pelo mouse.
    other = register(browser, origin, "Terceira", "terceira@example.test", **desktop)
    member.goto(shared)
    wide = member.context.browser.new_context(storage_state=member.context.storage_state(), **desktop).new_page()
    wide.goto(shared)
    article(wide, "primeira mensagem").hover()
    article(wide, "primeira mensagem").locator(".msg-extra > summary").click()
    shot(wide, "mais-1280")
    fits(wide)
    article(wide, "primeira mensagem").locator(".msg-extra > summary").click()

    # Mensagem ao vivo ganha o mesmo menu.
    owner.goto(shared)
    send(owner, "terceira ao vivo")
    live = article(wide, "terceira ao vivo")
    expect(live).to_have_count(1)
    live.hover()
    live.locator(".msg-extra > summary").click()
    live.get_by_role("button", name="Marcar como não lida").click()
    expect(wide.locator(".live-status")).to_have_text("Marcada como não lida.")
    expect(live).to_have_class(re.compile("unread-from"))
    # A linha de "não lidas" não pode quebrar a grade da mensagem.
    assert live.bounding_box()["height"] < 80, live.bounding_box()
    shot(wide, "nao-lida-1280")
    # Continua não lida depois de outra mensagem ao vivo; só ao abrir de novo conta como lida.
    send(owner, "quarta ao vivo")
    expect(article(wide, "quarta ao vivo")).to_have_count(1)
    wide.wait_for_timeout(600)
    wide.goto(origin + "/dashboard")
    expect(wide.locator("section[aria-labelledby=dash-channels]")).to_contain_text("geral")
    wide.goto(shared)
    wide.goto(origin + "/dashboard")
    expect(wide.locator("section[aria-labelledby=dash-channels]")).to_contain_text("Todos os canais estão em dia.")

    # Salvos.
    wide.goto(origin + "/saved")
    expect(wide.get_by_text("primeira mensagem sintética")).to_be_visible()
    shot(wide, "salvos-1280")
    member.goto(origin + "/saved")
    fits(member)
    shot(member, "salvos-390")
    with member.expect_navigation():
        member.get_by_role("button", name="Concluir").tap()
    expect(member.get_by_role("status").filter(has_text="concluído")).to_be_visible()
    with member.expect_navigation():
        member.get_by_role("link", name="Ver mensagem").tap()
    expect(article(member, "primeira mensagem")).to_be_in_viewport()

    # Silenciar: o outro canal aberto em outra aba fica apagado sem recarregar.
    member.goto(shared)
    wide.goto(shared)
    member.locator(".mute-menu > summary").tap()
    shot(member, "silenciar-390")
    fits(member)
    with member.expect_navigation():
        member.get_by_role("button", name="Até reativar").tap()
    expect(wide.locator("#sidebar a[data-room].muted", has_text="geral")).to_have_count(1)
    expect(wide.locator(".mute-menu > summary")).to_have_text("Silenciado até reativar")
    wide.reload()
    shot(wide, "silenciado-1280")
    # Zoom de 200% (640x400): o painel de silenciar, fechado ou aberto, cabe na tela.
    wide.set_viewport_size({"width": 640, "height": 400})
    wide.goto(shared)
    inside = """() => [...document.querySelectorAll('.room-tools button')].every(e => {
      const r = e.getBoundingClientRect(); return r.width === 0 || r.left >= 0 && r.right <= innerWidth + 1; })"""
    assert wide.evaluate(inside)
    wide.locator(".mute-menu > summary").click()
    assert wide.evaluate(inside)
    wide.set_viewport_size(desktop["viewport"])

    # Conversa direta: status no cabeçalho e na lista de pessoas; "Ir para…" abre a pessoa.
    member.goto(origin + "/dashboard")
    member.get_by_role("button", name="Ir para…").tap()
    box = member.get_by_role("dialog", name="Ir para…")
    box.get_by_role("combobox").fill("dona")
    expect(box.get_by_role("option").first).to_be_visible()
    shot(member, "ir-para-390")
    fits(member)
    with member.expect_navigation():
        box.get_by_role("option", name="Dona Teste Pessoas").first.tap()
    expect(member.locator(".peer-status")).to_contain_text("Pausa para o café")
    fits(member)
    shot(member, "status-direta-390")
    wide.goto(member.url)
    shot(wide, "status-direta-1280")
    other.close()


def main():
    command = shutil.which("node")
    server = subprocess.Popen([command, "--input-type=module", "-e", SERVER], cwd=ROOT, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True)
    try:
        origin = f"http://127.0.0.1:{int(server.stdout.readline())}"
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM") or shutil.which("chromium"))
            try:
                run(origin, browser)
            finally:
                browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)
    print("slack_discord: ok")


main()
