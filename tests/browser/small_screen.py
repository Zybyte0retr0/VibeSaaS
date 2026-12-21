"""Telas pequenas (1024x768 do ZyOS e outras larguras): sem rolagem horizontal e sem palavra quebrada no meio.

Rode depois de `npm run build`, com Chromium e Playwright Python:
  python3 -B tests/browser/small_screen.py [pasta_de_capturas]
Cadastra uma conta fictícia, percorre as páginas internas alcançáveis pelos links (até 45) e mede, em 390, 768, 1024,
1280 e 1440 px, a rolagem horizontal e as palavras (4+ letras, sem hífen) partidas em duas linhas. Falha se houver qualquer um dos dois
em qualquer largura (antes da correção, 1024 px partia "geral" e "Dashboard" no título do topo).
O navegador vem de TALKBYTE_CHROMIUM, de `chromium` ou de `google-chrome` no PATH.
"""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright
from auth_forms import ROOT, SERVER

WIDTHS = [(390, 844), (768, 1024), (1024, 768), (1280, 800), (1440, 900)]
SKIP = ("/logout", "/api/", "/events", "/export", "/download", "/static", "/pwa/")
DOWNLOADS = (".json", ".csv", ".zip", ".txt", ".xml", ".png", ".js", ".css")
BROKEN = """() => {
  const found = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode, el = node.parentElement;
    if (!el || /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|OPTION)$/.test(el.tagName) || el.getClientRects().length === 0) continue;
    if (getComputedStyle(el).visibility === 'hidden') continue;
    const re = /[\\p{L}\\p{N}]{4,}/gu; let m;
    while ((m = re.exec(node.textContent))) {
      const range = document.createRange(); range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length);
      const tops = new Set([...range.getClientRects()].filter(r => r.width > 0).map(r => Math.round(r.top)));
      if (tops.size > 1) found.push(m[0] + ' em ' + el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).split(' ')[0] : ''));
    }
  }
  return found;
}"""
OVERFLOW = "() => document.documentElement.scrollWidth - document.documentElement.clientWidth"
shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
if shots:
    shots.mkdir(parents=True, exist_ok=True)

def visit(page, path):
    """Abre a página; devolve None se for um download (rotas de exportação sem extensão)."""
    try:
        return page.goto(path)
    except Exception as error:
        if "Download is starting" in str(error):
            return None
        raise


browser_path = os.environ.get("TALKBYTE_CHROMIUM") or shutil.which("chromium") or shutil.which("google-chrome")

with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=browser_path)
        owner = browser.new_context(base_url=origin)
        response = owner.request.post("/register", form={"name": "Ana Lima", "username": "ana-lima", "email": "ana-tela@example.test",
                                                       "password": "synthetic-small-screen-1", "age": "1"}, headers={"Origin": origin}, max_redirects=0)
        assert response.status == 303, response.status
        state = owner.storage_state()
        # Descobre as páginas internas pelos links, a 1280 px, a partir das raízes conhecidas.
        context = browser.new_context(base_url=origin, storage_state=state, viewport={"width": 1280, "height": 800})
        page = context.new_page()
        queue, seen = ["/", "/dashboard", "/posts", "/communities", "/skills", "/settings", "/direct"], []
        while queue and len(seen) < 45:
            path = queue.pop(0)
            if path in seen:
                continue
            if visit(page, path) is None:
                continue
            seen.append(path)
            for href in page.eval_on_selector_all("a[href]", "els => els.map(e => e.getAttribute('href'))"):
                clean = href.replace("&amp;", "&")
                if clean.startswith("/") and not clean.startswith("//") and not any(clean.startswith(s) for s in SKIP) and not clean.split("?")[0].endswith(DOWNLOADS) and clean.split("#")[0] not in seen:
                    queue.append(clean.split("#")[0])
        public = ["/login", "/register"]
        report, failures = {}, []
        for width, height in WIDTHS:
            context = browser.new_context(base_url=origin, storage_state=state, viewport={"width": width, "height": height})
            anonymous = browser.new_context(base_url=origin, viewport={"width": width, "height": height})
            overflow, broken = [], []
            for kind, ctx, paths in (("auth", context, seen), ("public", anonymous, public)):
                view = ctx.new_page()
                for path in paths:
                    response = visit(view, path)
                    if response is None or response.status >= 400:
                        continue
                    if kind == "auth" and "/login" in view.url and path != "/login":
                        continue
                    extra = view.evaluate(OVERFLOW)
                    if extra > 0:
                        overflow.append(f"{path} (+{extra}px)")
                    for word in view.evaluate(BROKEN):
                        broken.append(f"{path}: {word}")
                    if shots and width == 1024:
                        name = "pequena-" + (path.strip("/").replace("/", "-").replace("?", "_").replace("&", "_").replace("=", "-") or "inicio")[:60]
                        view.screenshot(path=str(shots / f"{name}.png"))
            report[width] = {"paginas": len(seen) + len(public), "rolagem_horizontal": overflow, "palavras_quebradas": broken}
            print(f"{width}x{height}: {len(overflow)} com rolagem horizontal, {len(broken)} palavras quebradas")
            for item in overflow + broken:
                print("   ", item)
            if overflow or broken:
                failures.append(width)
        browser.close()
        print(json.dumps({"paginas": seen}, ensure_ascii=False))
        print("FALHOU em " + ", ".join(map(str, failures)) if failures else "PASSOU")
        sys.exit(1 if failures else 0)
    finally:
        app.kill()
