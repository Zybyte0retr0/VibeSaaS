"""Run after npm run build. Optional argument: private directory for synthetic screenshots."""

import json
import math
import subprocess
from tempfile import TemporaryDirectory
import shutil
from auth_forms import SERVER, ROOT, submit
from playwright.sync_api import expect, sync_playwright
from pathlib import Path
import sys

shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
with (
    subprocess.Popen(
        ["node", "--input-type=module", "-e", SERVER],
        cwd=ROOT,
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
        p.get_by_label("Nome").fill("Luna")
        p.get_by_label("E-mail").fill("test@example.test")
        p.get_by_label("Senha").fill("synthetic-auth-form")
        submit(p, "Criar workspace", "/register", origin)
        channel = p.locator("[name=channel]").input_value()

        def post(path, fields):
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
        ] + [f"sprint-{i:02}" for i in range(48)]:
            post("/channels", {"name": name})
        for i in range(80):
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
        p.goto(origin + "/?channel=" + channel)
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

        for w, h in [(1366, 768), (1024, 640), (819, 512), (390, 844)]:
            p.set_viewport_size({"width": w, "height": h})
            check()
            # Start away from both ends so stray wheel events cannot go unnoticed.
            history.evaluate("e=>e.scrollTop=(e.scrollHeight-e.clientHeight)/2")
            prior = top(history)
            assert prior > 400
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
            expect(p.get_by_role("link", name="# sprint-47")).to_be_in_viewport(ratio=1)
            expect(p.get_by_role("button", name="Criar canal")).to_be_in_viewport(ratio=1)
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
        assert p.locator("textarea").input_value() == ""
        p.get_by_role("link", name="# geral").click()
        p.wait_for_selector('.conversation h1:has-text("geral")')
        assert p.locator("textarea").input_value() == "Rascunho temporário"
        assert abs(top(history) - pos) <= 1
        p.locator(".composer button").click()
        p.get_by_text("Rascunho temporário", exact=True).wait_for()
        p.get_by_role("link", name="# sprint-47").click()
        p.wait_for_selector('.conversation h1:has-text("sprint-47")')
        post("/messages", {"channel": channel, "body": "Novo no outro canal"})
        p.get_by_role("link", name="# backend").click()
        p.locator("[data-room] .badge").wait_for()
        p.get_by_role("link", name="Mensagens diretas").click()
        p.wait_for_selector('h1:has-text("Mensagens diretas")')
        p.get_by_text("Voltar ao workspace").click()
        p.wait_for_selector('.conversation h1:has-text("geral")')
        check()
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
        favorite.click()
        p.locator(".post [aria-pressed=true]").wait_for()
        assert abs(p.evaluate("scrollY") - previous) < 2
        p.goto(origin + "/devices")
        assert p.evaluate("document.documentElement.scrollWidth <= innerWidth")
        capture("devices")
        p.get_by_role("button", name="Gerar código de pareamento").click()
        p.locator("[data-pair] time").wait_for()
        assert p.evaluate("document.documentElement.scrollWidth <= innerWidth")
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
        p.get_by_text("Revogar dispositivo").click()
        p.once("dialog", lambda dialog: dialog.accept())
        p.get_by_text("Revogar dispositivo").click()
        p.get_by_text("Revogado", exact=False).wait_for()
        assert not errors, errors
        print(
            "Chromium",
            b.version,
            "OK: painéis, SSE, rascunho, envio, Feed, pareamento e revogação",
        )
        b.close()

        # Real Chromium zoom, independently of the responsive viewport checks above.
        directory = Path(profile) / "Default"
        directory.mkdir()
        prefs = {"partition": {"default_zoom_level": {"x": math.log(1.25, 1.2)}}}
        (directory / "Preferences").write_text(json.dumps(prefs))
        zoom = pw.chromium.launch_persistent_context(
            profile,
            executable_path=shutil.which("chromium"),
            viewport={"width": 1024, "height": 640},
            device_scale_factor=1,
        )
        p = zoom.pages[0]
        p.goto(origin + "/login")
        p.get_by_label("E-mail").fill("test@example.test")
        p.get_by_label("Senha").fill("synthetic-auth-form")
        submit(p, "Entrar", "/login", origin)
        p.locator(".composer").wait_for()
        assert p.evaluate("devicePixelRatio === 1.25 && innerWidth === 819")
        check()
        capture("zoom")
        zoom.close()
    finally:
        app.terminate()
