"""Run after npm run build. Optional argument: private directory for synthetic screenshots."""

import json
import math
import subprocess
import time
from tempfile import TemporaryDirectory
import shutil
from auth_forms import SERVER, ROOT, submit
from playwright.sync_api import expect, sync_playwright
from signup import signup
from pathlib import Path
import sys

# Only the in-memory fixture accepts this expiry command, never the application.
SERVER += """
process.stdin.on('data', async () => {
  await db.exec("UPDATE device_pairing SET expires_at = now() - interval '1 second'");
  console.log("expired");
});
"""
shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
with (
    subprocess.Popen(
        ["node", "--input-type=module", "-e", SERVER],
        cwd=ROOT,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as app,
    sync_playwright() as pw,
    TemporaryDirectory() as profile,
):
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        b = pw.chromium.launch(executable_path=shutil.which("chromium"))
        p = b.new_page(viewport={"width": 1024, "height": 640})
        p.set_default_timeout(5000)
        errors = []
        p.on("pageerror", lambda error: errors.append(error.name))
        p.goto(origin + "/register")
        p.get_by_label("Nome de exibição (apelido)").fill(
            "Luna • Desenvolvimento de Ferramentas de Plataforma"
        )
        p.get_by_label("E-mail").fill("test@example.test")
        p.get_by_label("Senha").fill("synthetic-auth-form")
        p.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
        signup(p, origin)
        channel = p.locator("[name=channel]").input_value()

        def post(path, fields):
            res = p.request.post(
                origin + path, form=fields, headers={"Origin": origin}, max_redirects=0
            )
            # O preenchimento passa da taxa de envio: espera o prazo que o servidor pede, como uma pessoa faria.
            for _ in range(20):
                if res.status != 429:
                    break
                time.sleep(int(res.headers["retry-after"]))
                res = p.request.post(
                    origin + path, form=fields, headers={"Origin": origin}, max_redirects=0
                )
            assert res.status == 303, (path, res.status)

        for name in [
            "backend",
            "design",
            "documentação",
            "frontend",
            "infra",
            "mobile",
            "produto",
            "releases",
            "produto-" + "a" * 32,
        ] + [f"sprint-{i:02}" for i in range(90)]:
            post("/channels", {"name": name})
        for i in range(93):
            post(
                "/messages",
                {
                    "channel": channel,
                    "body": f"Revisão {i + 1} · "
                    + [
                        "Vamos revisar o fluxo de cadastro?",
                        "A navegação por teclado já passou nos testes.",
                        "https://example.test/" + "a" * 140,
                        "@equipe A próxima etapa é validar a versão no desktop.",
                    ][i % 4],
                },
            )
        for body in [
            "https://example.test/" + "z" * 1800,
            "Revisão do parser\n```ts\nconst text = '<img src=x> @equipe';\n"
            + "x" * 300
            + "\n```",
            "Deixei uma sugestão para @equipe no canal de backend.",
            "Que tal separar a validação do envio?",
            "```ts\nconst ready = await checkBuild();\nif (ready) publishPreview();\n```",
        ]:
            post("/messages", {"channel": channel, "body": body})
        p.goto(origin + "/?channel=" + channel)
        assert p.locator("[data-channel]").count() == 100
        assert p.locator(".snippet").count() == 2
        assert not p.locator(".snippet mark, .snippet img").count()
        assert "<img src=x>" in p.locator(".snippet code").first.inner_text()
        p.locator(".copy-code").last.click()
        p.get_by_text("Copiado", exact=True).wait_for()
        search = p.get_by_label("Filtrar canais")
        search.fill("sprint-89")
        assert p.locator("[data-channel]:visible").count() == 1
        search.press("Escape")
        assert p.locator("[data-channel]:visible").count() == 100
        history = p.locator(".history")
        options = p.locator(".options")

        def top(panel):
            return panel.evaluate("e=>e.scrollTop")

        def check():
            assert p.evaluate(
                "document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight"
            )
            expect(p.locator(".composer")).to_be_in_viewport(ratio=1)
            assert p.locator(".conversation header").evaluate(
                "e=>e.getBoundingClientRect().top>=0"
            )

        def capture(label):
            if shots:
                p.screenshot(path=shots / f"{label}.png")

        for w, h in [(1920, 1080), (1366, 768), (1280, 800), (1153, 700), (1024, 640), (819, 512), (390, 844)]:
            p.set_viewport_size({"width": w, "height": h})
            check()
            # Start away from both ends so stray wheel events cannot go unnoticed.
            history.evaluate("e=>e.scrollTop=(e.scrollHeight-e.clientHeight)/2")
            prior = top(history)
            assert prior > 400
            if w == 1920:
                capture("wide")
            if w < 721:
                capture("mobile")
                p.locator(".drawer-open").click()
                expect(p.locator(".drawer-open")).to_have_attribute("aria-expanded", "true")
            else:
                options.evaluate("e=>e.scrollTop=0")
                options.hover()
                p.mouse.wheel(0, 300)
                p.wait_for_function('()=>document.querySelector(".options").scrollTop>0')
                assert top(history) == prior
                check()
            if w == 1024:
                p.mouse.wheel(0, options.evaluate("e=>e.scrollHeight"))
            else:
                options.focus()
                p.keyboard.press("End")
            p.wait_for_function("""() => {
                const e = document.querySelector(".options");
                return e.scrollTop > 0 && e.scrollTop + e.clientHeight >= e.scrollHeight - 1;
            }""")
            expect(p.get_by_role("link", name="# sprint-89")).to_be_in_viewport(ratio=1)
            expect(p.get_by_role("button", name="Criar canal")).to_be_in_viewport(ratio=1)
            assert options.evaluate("e=>e.scrollWidth<=e.clientWidth")
            assert history.evaluate("e=>e.scrollWidth<=e.clientWidth")
            assert top(history) == prior
            if w < 721:
                p.keyboard.press("Escape")
                expect(p.locator(".drawer-open")).to_have_attribute("aria-expanded", "false")
                expect(p.locator(".drawer-open")).to_be_focused()
            else:
                offset = top(options)
                history.hover()
                p.mouse.wheel(0, -400)
                p.wait_for_function(
                    'before=>document.querySelector(".history").scrollTop<before',
                    arg=prior,
                )
                assert top(options) == offset
            check()
        p.set_viewport_size({"width": 1024, "height": 640})
        options.evaluate("e=>e.scrollTop=0")
        history.evaluate("e=>e.scrollTop=e.scrollHeight")
        capture("chat")
        history.evaluate("e=>e.scrollTop=120")
        pos = top(history)
        draft = p.locator(".composer textarea")
        draft.fill("Rascunho temporário")
        post("/messages", {"channel": channel, "body": "Evento enquanto leio"})
        unread = p.locator(".unread")
        expect(unread).to_have_text("1 nova ↓")
        expect(unread).to_be_visible()
        assert top(history) == pos
        expect(draft).to_have_value("Rascunho temporário")
        unread.click()
        expect(unread).to_be_hidden()
        expect(history.get_by_text("Evento enquanto leio", exact=True)).to_be_in_viewport(ratio=1)
        assert history.evaluate("e=>e.scrollHeight-e.clientHeight-e.scrollTop<=1")
        expect(draft).to_have_value("Rascunho temporário")
        history.evaluate("(e,pos)=>e.scrollTop=pos", pos)
        p.get_by_role("link", name="# backend").click()
        p.wait_for_selector('.conversation h1:has-text("backend")')
        assert p.locator(".composer textarea").input_value() == ""
        p.get_by_role("link", name="# geral").click()
        p.wait_for_selector('.conversation h1:has-text("geral")')
        assert p.locator(".composer textarea").input_value() == "Rascunho temporário"
        assert abs(top(history) - pos) <= 1
        p.locator(".composer button").click()
        p.locator(".history p").get_by_text("Rascunho temporário", exact=True).wait_for()
        p.get_by_role("link", name="# sprint-89").click()
        p.wait_for_selector('.conversation h1:has-text("sprint-89")')
        post("/messages", {"channel": channel, "body": "Novo no outro canal"})
        p.get_by_role("link", name="# backend").click()
        p.locator("[data-room] .badge").wait_for()
        p.get_by_role("link", name="Mensagens diretas").click()
        p.wait_for_selector('h1:has-text("Mensagens diretas")')
        p.get_by_text("Voltar ao workspace").click()
        p.wait_for_selector('.conversation h1:has-text("geral")')
        check()
        if not p.locator("details.tools").evaluate("e => e.open"):
            p.get_by_text("Mais ferramentas", exact=True).click()
        p.locator('a[href="/feed"]').click()
        p.locator("[name=rss]").fill("<rss/>")
        p.locator(".publish button").click()
        p.get_by_text("Tentar novamente").wait_for()
        items = "".join(
            f"<item><title>{title}</title><link>https://example.test/{i}</link></item>"
            for i, title in enumerate(
                [
                    "Como revisar uma migração do PostgreSQL com segurança",
                    "Um guia prático de acessibilidade para aplicativos de desktop",
                    "O que aprendemos testando streaming e cancelamento",
                    "https://example.test/" + "x" * 180,
                ]
            )
        )
        p.locator("[name=rss]").fill(f"<rss><channel>{items}</channel></rss>")
        p.locator(".publish button").click()
        p.locator(".post").first.wait_for()
        assert p.locator(".post").count() == 4
        capture("feed")
        p.set_viewport_size({"width": 390, "height": 844})
        assert p.evaluate("document.documentElement.scrollWidth <= innerWidth")
        favorite = p.locator(".post button").last
        favorite.scroll_into_view_if_needed()
        previous = p.evaluate("scrollY")
        status = p.locator(".feed [data-feedback]")
        imported = status.inner_text()
        assert imported and previous > 0
        for pressed in ("true", "false"):
            favorite.click()
            expect(favorite).to_have_attribute("aria-pressed", pressed)
            expect(status).to_have_text(imported)
            assert abs(p.evaluate("scrollY") - previous) < 2
        p.goto(origin + "/devices")
        assert p.evaluate("document.documentElement.scrollWidth <= innerWidth")
        capture("devices")
        p.get_by_label("Sua senha atual").fill("synthetic-auth-form")
        p.get_by_role("button", name="Gerar código de pareamento").click()
        p.locator("[data-pair] time").wait_for()
        assert p.evaluate("document.documentElement.scrollWidth <= innerWidth")
        app.stdin.write("expire\n")
        app.stdin.flush()
        assert app.stdout.readline().strip() == "expired"
        p.get_by_text("Código expirado.").wait_for(timeout=9000)
        assert p.locator("[name=pairing-code]").input_value() == ""
        p.get_by_label("Sua senha atual").fill("synthetic-auth-form")
        p.get_by_text("Gerar novo código").click()
        p.locator("[data-pair] time").wait_for()
        p.context.set_offline(True)
        p.get_by_text("Sem confirmação do servidor.", exact=False).wait_for(
            timeout=12000
        )
        p.context.set_offline(False)
        p.get_by_text("Aguardando o Bridge", exact=False).wait_for(timeout=9000)
        p.get_by_text("Copiar código").click()
        p.get_by_text("Código copiado").wait_for()
        code = p.locator("[name=pairing-code]").input_value()
        paired = p.request.post(
            origin + "/api/bridge/v1/pair",
            form={"code": code, "name": "Estação de testes"},
        )
        assert paired.status == 201
        p.get_by_text("Pareamento concluído", exact=False).wait_for(timeout=9000)
        assert p.locator("[name=pairing-code]").input_value() == ""
        p.get_by_text("Atualizar lista").click()
        p.once("dialog", lambda dialog: dialog.dismiss())
        p.get_by_role("button", name="Revogar dispositivo", exact=True).click()
        p.once("dialog", lambda dialog: dialog.accept())
        p.get_by_role("button", name="Revogar dispositivo", exact=True).click()
        p.get_by_text("Revogado", exact=False).wait_for()
        assert not errors, errors
        print(
            "Chromium",
            b.version,
            "OK: painéis, SSE, rascunho, envio, Feed, pareamento e revogação",
        )
        b.close()

        # Real Chromium zoom, independently of the responsive viewport checks above.
        for factor in [1.25, 1.5]:
            directory = Path(profile) / str(factor) / "Default"
            directory.mkdir(parents=True)
            prefs = {"partition": {"default_zoom_level": {"x": math.log(factor, 1.2)}}}
            (directory / "Preferences").write_text(json.dumps(prefs))
            zoom = pw.chromium.launch_persistent_context(
                directory.parent,
                executable_path=shutil.which("chromium"),
                viewport={"width": 1024, "height": 640},
                device_scale_factor=1,
            )
            p = zoom.pages[0]
            p.goto(origin + "/login")
            p.get_by_label("E-mail").fill("test@example.test")
            p.get_by_label("Senha").fill("synthetic-auth-form")
            p.evaluate("() => document.querySelectorAll('input[name=age]').forEach(box => { box.checked = true; })")
            submit(p, "Entrar", "/login", origin)
            p.locator(".composer").wait_for()
            assert p.evaluate("devicePixelRatio") == factor
            assert abs(p.evaluate("innerWidth") - 1024 / factor) < 1
            check()
            capture(f"zoom-{int(factor * 100)}")
            zoom.close()
    finally:
        app.terminate()
