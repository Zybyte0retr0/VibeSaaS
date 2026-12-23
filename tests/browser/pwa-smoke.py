"""Exercise the TalkByte PWA against a fresh local development database."""

import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright


def run(origin: str, executable: str | None, screenshots: Path | None):
    def capture(page, name):
        if screenshots is not None:
            screenshots.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=screenshots / name, full_page=True)

    with sync_playwright() as playwright, TemporaryDirectory(prefix="talkbyte-chromium-") as profile:
        phone = playwright.chromium.launch_persistent_context(
            profile,
            executable_path=executable,
            viewport={"width": 360, "height": 800},
            is_mobile=True,
            has_touch=True,
            reduced_motion="reduce",
        )
        page = phone.new_page()
        page.goto(f"{origin}/login")
        page.keyboard.press("Tab")
        expect(page.get_by_role("link", name="Pular para o conteúdo")).to_be_focused()
        page.keyboard.press("Enter")
        expect(page.locator("#main-content")).to_be_focused()
        page.get_by_label("E-mail").fill("pwa-smoke@example.test")
        page.get_by_label("Senha").fill("wrong-synthetic-password")
        page.get_by_role("button", name="Entrar").click()
        expect(page.get_by_role("alert")).to_be_visible()
        capture(page, "talkbyte-pwa-login-mobile.png")

        responses = [
            page.request.get(f"{origin}/manifest.webmanifest"),
            page.request.get(f"{origin}/pwa/icon-192.png"),
            page.request.get(f"{origin}/pwa/icon-512.png"),
        ]
        manifest, small_icon, large_icon = responses
        assert manifest.ok and manifest.json()["display"] == "standalone"
        assert all(icon.ok and icon.headers["content-type"] == "image/png" for icon in [small_icon, large_icon])
        page.wait_for_function("Boolean(navigator.serviceWorker.controller)")
        devtools = phone.new_cdp_session(page)
        installation = devtools.send("Page.getInstallabilityErrors")
        assert installation["installabilityErrors"] == [], installation

        page.get_by_role("link", name="Criar conta").click()
        page.get_by_label("Nome de exibição (apelido)").fill("QA TalkByte")
        page.get_by_label("E-mail").fill("pwa-smoke@example.test")
        page.get_by_label("Senha").fill("synthetic-mobile-test")
        page.locator('input[name="age"]').check()
        page.get_by_role("button", name="Criar workspace").click()
        page.get_by_role("link", name="Agora não (gere outra depois em Configurações)", exact=True).click()
        expect(page.get_by_role("heading", name="Comece a conversa")).to_be_visible()
        page.get_by_role("button", name="Menu", exact=True).click()
        page.get_by_role("link", name="Ir para a conversa").click()
        expect(page.locator("#main-content")).to_be_focused()
        page.get_by_role("textbox", name="Mensagem").fill("marcador sintético da página privada")
        page.get_by_role("button", name="Enviar").click()
        expect(page.get_by_text("marcador sintético da página privada").first).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        assert page.get_by_role("button", name="Enviar").evaluate(
            "node => node.getBoundingClientRect().height >= 44 && getComputedStyle(node).transitionDuration === '0s'"
        )
        page.goto(f"{origin}/feed")
        expect(page.get_by_role("heading", name="Fontes (RSS e Atom)", exact=True)).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        page.goto(f"{origin}/")
        expect(page.get_by_text("marcador sintético da página privada").first).to_be_visible()
        capture(page, "talkbyte-pwa-workspace-mobile.png")

        cached = page.evaluate("""async () => {
          const keys = await caches.keys();
          return Promise.all(keys.map(async key => {
            const cache = await caches.open(key);
            return (await cache.keys()).map(entry => new URL(entry.url).pathname).sort();
          }));
        }""")
        assert cached == [["/pwa/offline.css", "/pwa/offline.html"]]
        phone.set_offline(True)
        expect(page.locator("[data-connection-status]")).to_contain_text("Sem conexão")
        page.reload()
        expect(page.get_by_role("heading", name="Sem conexão")).to_be_visible()
        expect(page.get_by_text("marcador sintético da página privada")).to_have_count(0)
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        assert page.locator("html").evaluate("node => getComputedStyle(node).backgroundColor === 'rgb(9, 9, 11)'")
        capture(page, "talkbyte-pwa-offline-mobile.png")
        phone.set_offline(False)
        page.get_by_role("link", name="Tentar novamente").click()
        expect(page.get_by_text("marcador sintético da página privada").first).to_be_visible()
        phone.close()

        browser = playwright.chromium.launch(executable_path=executable)
        desktop = browser.new_page(viewport={"width": 1280, "height": 900})
        desktop.goto(f"{origin}/login")
        expect(desktop.get_by_role("heading", name="Entre no seu workspace")).to_be_visible()
        assert desktop.evaluate("document.documentElement.scrollWidth === innerWidth")
        capture(desktop, "talkbyte-pwa-login-desktop.png")
        browser.close()

    print("Chromium: manifesto instalável, foco, navegação mobile, SSE online e fallback offline sem cache privado.")


if __name__ == "__main__":
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument("origin", help="Origem de um TalkByte local em uma base descartável.")
    options.add_argument("--executable", help="Binário Chromium local, se não usar o do Playwright.")
    options.add_argument("--screenshots", type=Path)
    args = options.parse_args()
    run(args.origin.rstrip("/"), args.executable, args.screenshots)
