"""Executa um roteiro Chromium de tests/browser e falha se alguma página registrar violação de CSP no console.

Uso (após npm run build, com chromium e Playwright): python tests/browser/csp_guard.py tests/browser/devprofile.py
Cada página criada pelo roteiro ganha um ouvinte de console e de erro de página; no fim, qualquer mensagem de
Content Security Policy derruba a execução. Nenhum dado real é usado.
"""
import runpy
import sys

from playwright.sync_api import Browser, Page

violations = []


def watch(page: Page):
    def on_console(message):
        text = message.text
        if "Content Security Policy" in text or "Content-Security-Policy" in text or "violates the following" in text:
            violations.append(f"{page.url}: {text}")
    page.on("console", on_console)
    page.on("pageerror", lambda error: violations.append(f"{page.url}: {error}") if "Content Security Policy" in str(error) else None)


_new_context = Browser.new_context
_new_page = Browser.new_page


def new_context(self, *args, **kwargs):
    context = _new_context(self, *args, **kwargs)
    context.on("page", watch)
    return context


def new_page(self, *args, **kwargs):
    page = _new_page(self, *args, **kwargs)
    page.context.on("page", watch)
    watch(page)
    return page


Browser.new_context = new_context
Browser.new_page = new_page
script = sys.argv[1]
sys.argv = sys.argv[1:]
sys.path.insert(0, __import__("os").path.dirname(__import__("os").path.abspath(script)))
try:
    runpy.run_path(script, run_name="__main__")
finally:
    if violations:
        print("VIOLAÇÕES DE CSP:", *sorted(set(violations)), sep="\n  ")
        sys.exit(1)
    print("csp_guard: sem violações de CSP em", script)
