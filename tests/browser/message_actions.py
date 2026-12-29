"""After npm run build: ações das mensagens nas salas e fios das comunidades, em Chromium, com banco temporário e contas sintéticas.

1280 px com mouse, 1280 px só com teclado e 390 px com toque. Em repouso só aparecem as contagens, o link com o número de
respostas e, no toque, o "⋯". Cada ação funciona de verdade pela barra ou pela folha. A mensagem recebida ao vivo tem o
mesmo HTML da página. Set SHOTS to a directory to save screenshots.
Rode com: python tests/browser/csp_guard.py tests/browser/message_actions.py
"""
import os
import shutil
import subprocess
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from signup import signup
from auth_forms import ROOT, SERVER, submit

SHOTS = os.environ.get("SHOTS")
# Estrutura do artigo sem depender de espaços nem da ordem dos atributos.
CANONICAL = """node => {
  const walk = n => n.nodeType === 3 ? n.textContent.trim() : n.nodeType !== 1 ? '' :
    `<${n.localName} ${[...n.attributes].filter(a => a.name !== 'tabindex').map(a => a.name + '=' + a.value).sort().join(' ')}>` +
    [...n.childNodes].map(walk).join('') + `</${n.localName}>`;
  return walk(node);
}"""
# Controles da mensagem que a pessoa vê agora (opacidade e display contam).
VISIBLE = """node => [...node.querySelectorAll('button, a, summary, select, textarea')].filter(item =>
  item.checkVisibility({ opacityProperty: true, visibilityProperty: true })).map(item =>
  item.className.split(' ')[0] || item.getAttribute('aria-label') || item.textContent.trim())"""


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"))


def register(browser, origin, name, email, options, external):
    context = browser.new_context(**options)
    page = context.new_page()
    page.on("request", lambda request: external.append(request.url)
            if urlparse(request.url).netloc != urlparse(origin).netloc else None)
    page.goto(origin + "/register")
    page.get_by_label("Nome de exibição").fill(name)
    page.get_by_label("E-mail").fill(email)
    page.get_by_label("Senha").fill("synthetic-actions-form-pass")
    page.locator('input[name="age"]').check()
    signup(page, origin)
    page.on("dialog", lambda dialog: dialog.accept())
    return page


class Hand:
    """A mesma pessoa usando mouse, só teclado ou toque."""

    def __init__(self, page, mode):
        self.page, self.mode = page, mode

    def press(self, target):
        if self.mode == "toque":
            target.tap()
        elif self.mode == "mouse":
            target.click()
        else:
            handle = target.element_handle()
            for _ in range(150):
                if self.page.evaluate("node => document.activeElement === node", handle):
                    break
                self.page.keyboard.press("Tab")
            else:
                raise AssertionError(f"não alcançado por Tab: {target}")
            assert handle.evaluate("node => node.checkVisibility({ opacityProperty: true }) && getComputedStyle(node).outlineStyle !== 'none'"), \
                f"sem foco visível: {target}"
            self.page.keyboard.press("Enter")

    def open(self, article):
        if self.mode == "toque":
            more = article.locator(".msg-more")
            box = more.bounding_box()
            assert box["width"] >= 44 and box["height"] >= 44, box
            more.tap()
            expect(article.locator(".msg-actions")).to_be_visible()
            for item in article.locator(".msg-actions > a, .msg-actions > button, .msg-actions summary, .msg-actions > form > button").all():
                assert item.bounding_box()["height"] >= 44, item
        elif self.mode == "mouse":
            article.hover()

    def submit(self, target):
        with self.page.expect_navigation():
            self.press(target)


def send(page, label, button, text):
    page.get_by_label(label, exact=True).fill(text)
    with page.expect_navigation():
        page.get_by_role("button", name=button, exact=True).click()


def article_of(page, box, text):
    return page.locator(f"{box} > article", has_text=text)


def resting(page, box, mode):
    page.mouse.move(0, 0)
    page.evaluate("document.activeElement?.blur()")
    expected = {"thread-link", "reaction"} | ({"msg-more"} if mode == "toque" else set())
    for article in page.locator(f"{box} > article").all():
        extra = [item for item in article.evaluate(VISIBLE) if item not in expected]
        assert not extra, f"ações à vista em repouso ({mode}): {extra}"
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "rolagem horizontal"
    assert page.locator(box).evaluate("node => node.scrollWidth <= node.clientWidth"), "rolagem horizontal na conversa"


def same_as_server(page, box, text):
    live = article_of(page, box, text)
    expect(live).to_have_count(1)
    before = live.evaluate(CANONICAL)
    page.reload()
    after = article_of(page, box, text).evaluate(CANONICAL)
    assert before == after, f"ao vivo difere da página:\n{before}\n{after}"


def report_panel(hand, article, label):
    """O painel de denúncia cabe inteiro na tela (topo e última mensagem), Esc o fecha e devolve o foco."""
    page = hand.page
    hand.open(article)
    summary = article.locator(".msg-tools:not(.reply-edit) > summary")
    hand.press(summary)
    send_button = article.get_by_role("button", name="Enviar denúncia")
    expect(send_button).to_be_visible()
    expect(send_button).to_be_in_viewport(ratio=1)
    assert send_button.evaluate("""node => { const b = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)); }"""), f"painel encoberto ({label})"
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), label
    shot(page, "denuncia-" + label)
    if hand.mode == "teclado":
        page.keyboard.press("Tab")
    else:
        article.locator("select").focus()
    page.keyboard.press("Escape")
    expect(send_button).to_be_hidden()
    expect(summary).to_be_focused()
    if hand.mode == "toque":
        page.keyboard.press("Escape")
        expect(article.locator(".msg-actions")).to_be_hidden()
        expect(article.locator(".msg-more")).to_be_focused()


with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT,
                      stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        wide = {"viewport": {"width": 1280, "height": 800}}
        narrow = {"viewport": {"width": 390, "height": 780}, "has_touch": True, "is_mobile": True}
        dona = register(browser, origin, "Dona", "dona@example.test", wide, external)
        fulana = register(browser, origin, "Fulana", "fulana@example.test", narrow, external)

        dona.get_by_role("link", name="Comunidades").first.click()
        dona.get_by_label("Nome", exact=True).fill("Dev com SI")
        dona.get_by_label("Tema", exact=True).nth(1).fill("SI")
        dona.get_by_label("Linguagem", exact=True).nth(1).fill("geral")
        dona.get_by_label("Idioma", exact=True).nth(1).fill("português")
        dona.get_by_label("Pública · entrada direta").check()
        submit(dona, "Criar comunidade", "/communities", origin)
        base = urlparse(dona.url).path
        fulana.goto(origin + base)
        with fulana.expect_navigation():
            fulana.get_by_role("button", name="Entrar na comunidade").click()
        room_url = fulana.url.split("#")[0]
        dona.goto(room_url)
        other = dona.context.new_page()  # aba de quem escreve, para a outra receber ao vivo
        other.on("dialog", lambda dialog: dialog.accept())
        other.goto(room_url)
        second = fulana.context.new_page()
        second.goto(room_url)
        keys = browser.new_context(storage_state=dona.context.storage_state(), **wide).new_page()
        keys.on("dialog", lambda dialog: dialog.accept())
        keys_member = browser.new_context(storage_state=fulana.context.storage_state(), **wide).new_page()
        keys_member.on("dialog", lambda dialog: dialog.accept())

        room = ".community-history"
        send(other, "Mensagem", "Enviar", "Primeira mensagem da sala")  # fica no topo, de quem modera
        for mode, owner, member in (("mouse", dona, None), ("teclado", keys, keys_member), ("toque", None, fulana)):
            # Quem não tem a tela deste modo usa a sua própria.
            owner_page = owner or dona
            member_page = member or fulana
            owner_hand = Hand(owner_page, mode if owner else "mouse")
            member_hand = Hand(member_page, mode if member else "toque")
            if mode == "mouse":
                member_hand = Hand(member_page, "toque")
            owner_page.goto(room_url)
            member_page.goto(room_url)

            # Ao vivo igual à página, para quem modera e para quem não modera.
            text = f"Pergunta sintética {mode}"
            send(second, "Mensagem", "Enviar", text)
            same_as_server(owner_page, room, text)
            text_owner = f"Aviso sintético {mode}"
            send(other, "Mensagem", "Enviar", text_owner)
            same_as_server(member_page, room, text_owner)
            owner_page.reload()
            resting(owner_page, room, owner_hand.mode)
            resting(member_page, room, member_hand.mode)
            expect(owner_page.get_by_role("group", name="Ações de Fulana").first).to_be_attached()
            assert owner_page.locator(f"{room} .msg-bar:not([aria-live=off])").count() == 0

            # Reagir (sem recarregar) pela lista; a contagem fica visível e o foco volta.
            asked = article_of(member_page, room, text_owner)
            member_hand.open(asked)
            member_hand.press(asked.locator(".react-add > summary"))
            member_hand.press(asked.locator(".react-menu button[title='Amei']"))
            expect(asked.locator(".reactions .count")).to_have_text("1")
            expect(asked.locator(".react-menu")).to_be_hidden()
            expect(asked.locator(".msg-more" if member_hand.mode == "toque" else ".react-add > summary")).to_be_focused()
            expect(article_of(owner_page, room, text_owner).locator(".reactions .count")).to_have_text("1")

            # Denunciar e bloquear (quem não é o autor).
            report_panel(member_hand, asked, f"sala-ultima-{mode}")
            member_page.locator(room).evaluate("node => node.scrollTop = 0")
            report_panel(member_hand, member_page.locator(f"{room} > article").first, f"sala-topo-{mode}")
            member_hand.open(asked)
            member_hand.press(asked.locator(".msg-tools > summary"))
            member_hand.submit(asked.get_by_role("button", name="Enviar denúncia"))
            expect(member_page.get_by_text("Denúncia registrada")).to_be_visible()
            member_page.goto(room_url)
            asked = article_of(member_page, room, text_owner)
            member_hand.open(asked)
            member_hand.submit(asked.get_by_role("button", name="Bloquear"))
            expect(article_of(member_page, room, text_owner)).to_have_count(0)
            member_page.goto(origin + "/community-blocks")
            with member_page.expect_navigation():
                member_page.get_by_role("button", name="Desbloquear").click()
            member_page.goto(room_url)

            # Fixar e desafixar (moderação).
            target = article_of(owner_page, room, text)
            owner_hand.open(target)
            owner_hand.submit(target.get_by_role("button", name="Fixar", exact=True))
            expect(owner_page.locator("[data-pins] li")).to_have_count(1)
            expect(article_of(member_page, room, text)).to_have_attribute("data-pinned", "")
            target = article_of(owner_page, room, text)
            owner_hand.open(target)
            owner_hand.submit(target.get_by_role("button", name="Desafixar", exact=True))
            expect(owner_page.locator("[data-pins]")).to_be_hidden()

            # Responder abre o fio; a primeira resposta faz o link com o número aparecer ao vivo.
            target = article_of(member_page, room, text)
            expect(target.locator(".thread-link")).to_have_count(0)
            member_hand.open(target)
            member_hand.submit(target.get_by_role("link", name="Responder"))
            expect(member_page.get_by_role("heading", name="Respostas", exact=True)).to_be_visible()
            thread_url = member_page.url
            thread = ".community-replies"
            owner_page.goto(thread_url)
            writer = second.context.new_page()
            writer.goto(thread_url)
            send(writer, "Resposta", "Responder", f"Resposta sintética {mode}")
            expect(article_of(owner_page, room, text).locator(".thread-link")).to_have_count(0)
            same_as_server(owner_page, thread, f"Resposta sintética {mode}")
            expect(article_of(member_page, thread, f"Resposta sintética {mode}")).to_have_count(1)
            boss = other.context.new_page()
            boss.goto(thread_url)
            send(boss, "Resposta", "Responder", f"Retorno sintético {mode}")
            same_as_server(member_page, thread, f"Retorno sintético {mode}")
            resting(owner_page, thread, owner_hand.mode)
            resting(member_page, thread, member_hand.mode)
            expect(member_page.locator(".thread-root .msg-bar")).to_have_count(0)

            # Reagir, editar (autor), denunciar e bloquear no fio.
            mine = article_of(member_page, thread, f"Resposta sintética {mode}")
            member_hand.open(mine)
            member_hand.press(mine.locator(".react-add > summary"))
            member_hand.press(mine.locator(".react-menu button[title='Feito']"))
            expect(mine.locator(".reactions .count")).to_have_text("1")
            member_hand.open(mine)
            member_hand.press(mine.locator(".reply-edit > summary"))
            mine.locator("textarea").fill(f"Resposta editada {mode}")
            member_hand.submit(mine.get_by_role("button", name="Salvar"))
            expect(article_of(member_page, thread, f"Resposta editada {mode}")).to_contain_text("(editada)")
            expect(article_of(owner_page, thread, f"Resposta editada {mode}")).to_contain_text("(editada)")
            theirs = article_of(member_page, thread, f"Retorno sintético {mode}")
            report_panel(member_hand, theirs, f"fio-{mode}")
            member_hand.open(theirs)
            member_hand.press(theirs.locator(".msg-tools > summary"))
            member_hand.submit(theirs.get_by_role("button", name="Enviar denúncia"))
            expect(member_page.get_by_text("Denúncia registrada")).to_be_visible()
            member_page.goto(thread_url)
            theirs = article_of(member_page, thread, f"Retorno sintético {mode}")
            member_hand.open(theirs)
            member_hand.submit(theirs.get_by_role("button", name="Bloquear"))
            member_page.goto(origin + "/community-blocks")
            with member_page.expect_navigation():
                member_page.get_by_role("button", name="Desbloquear").click()

            # Remover resposta e mensagem: somem as ações; o link do fio continua se houver respostas.
            owner_page.goto(thread_url)
            gone = article_of(owner_page, thread, f"Resposta editada {mode}")
            owner_hand.open(gone)
            owner_hand.submit(gone.get_by_role("button", name="Remover"))
            expect(owner_page.locator(f"{thread} .removed")).to_have_count(1)
            owner_page.goto(room_url)
            member_page.goto(room_url)
            expect(article_of(member_page, room, text).locator(".thread-link")).to_have_text("1 resposta")
            shot(owner_page, f"repouso-{mode}")
            target = article_of(owner_page, room, text)
            owner_hand.open(target)
            shot(owner_page, f"aberta-{mode}")
            owner_hand.submit(target.get_by_role("button", name="Remover"))
            removed = member_page.locator(f"{room} > article", has=member_page.locator(".removed")).last
            expect(removed.locator(".thread-link")).to_have_text("1 resposta")
            expect(removed.locator(".msg-bar")).to_have_count(0)
            expect(removed.locator(".reactions")).to_have_count(0)
            writer.close()
            boss.close()

        assert not external, f"requisição externa: {external}"
        browser.close()
    finally:
        app.terminate()
print("ok message_actions")
