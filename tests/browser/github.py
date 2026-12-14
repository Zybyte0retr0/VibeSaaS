"""Run after npm run build. Optional argument: pasta privada para as capturas de tela (dados fictícios).

Vínculo GitHub pelo Device Flow e Dashboard GitHub, contra um servidor GitHub FALSO local (nenhuma rede externa),
em 1280 e 390 px nos temas classic, light e terminal: código na tela, vínculo concluído, painel, teclado e sem rolagem horizontal.
"""
import shutil
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT

SERVER = """
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
import { GithubService } from './dist/apps/web/src/github-link.js';
const token = 'gho' + '_FAKE0123456789abcdefghijklmnopqrstuv';
let polls = 0;
const fake = createServer((req, res) => {
  const path = new URL(req.url, 'http://fake').pathname;
  const json = data => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  req.resume();
  if (path === '/login/device/code') return json({ device_code: 'DEV', user_code: 'WXYZ-5678', verification_uri: 'x', expires_in: 900, interval: 1 });
  if (path === '/login/oauth/access_token') return json(++polls < 3 ? { error: 'authorization_pending' } : { access_token: token });
  if (req.headers.authorization !== 'Bearer ' + token) return res.writeHead(401).end('{}');
  if (path === '/user') return json({ login: 'luna-dev', id: 77, name: 'Luna Ferreira' });
  if (path === '/graphql') return json({ data: { user: { contributionsCollection: { totalCommitContributions: 23, totalPullRequestContributions: 4,
    totalIssueContributions: 2, totalPullRequestReviewContributions: 6, contributionCalendar: { totalContributions: 35 } } } } });
  if (path === '/search/issues') return json({ items: [
    { title: 'Adiciona busca por usuário na API de perfis com paginação e limites', html_url: 'https://github.com/luna-dev/perfis/pull/12', number: 12,
      repository_url: 'http://fake/repos/luna-dev/perfis', updated_at: '2026-12-13T10:00:00Z' },
    { title: 'Corrige <b>escape</b> no cabeçalho', html_url: 'https://github.com/luna-dev/site/pull/3', number: 3,
      repository_url: 'http://fake/repos/luna-dev/site', updated_at: '2026-12-12T15:30:00Z' }] });
  if (path.endsWith('/events/public')) return json([{ type: 'PushEvent', created_at: '2026-12-13T08:00:00Z', repo: { name: 'luna-dev/perfis' },
    payload: { commits: [{ sha: 'a1b2c3d4e5f6a7b8', message: 'Refatora o módulo de cursor' }, { sha: '0f9e8d7c6b5a4f3e', message: 'Testes do limite de taxa' }] } }]);
  res.writeHead(404).end('{}');
});
fake.listen(0, '127.0.0.1'); await once(fake, 'listening');
const base = 'http://127.0.0.1:' + fake.address().port;
const dir = await mkdtemp(join(tmpdir(), 'talkbyte-gh-'));
const github = new GithubService({ clientId: 'test-client-id', keyFile: join(dir, 'github-token.key'), apiBase: base, oauthBase: base, intervalScale: 0.01 });
const db = await openDatabase();
const app = createTalkByteServer(db, undefined, undefined, undefined, github);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
"""
shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
if shots:
    shots.mkdir(parents=True, exist_ok=True)
OVERFLOW = "() => document.documentElement.scrollWidth - document.documentElement.clientWidth"
THEMES = ["classic", "light", "terminal"]
VIEWS = [1280, 390]

with subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
    try:
        origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        external = []
        n = 0
        for width in VIEWS:
            for theme in THEMES:
                n += 1
                context = browser.new_context(base_url=origin, viewport={"width": width, "height": 900 if width > 500 else 800})
                context.add_init_script("localStorage.setItem('talkbyte.appearance', JSON.stringify({theme: '%s'}))" % theme)
                page = context.new_page()
                page.on("request", lambda r: external.append(r.url) if not r.url.startswith(origin) else None)
                page.on("pageerror", lambda error: external.append("erro: " + str(error)))
                tag = f"{theme}/{width}"
                page.goto("/register")
                page.get_by_label("Nome de exibição").fill("Luna Ferreira")
                page.get_by_label("E-mail").fill(f"luna{n}@example.test")
                page.get_by_label("Senha").fill("synthetic-github-12")
                page.get_by_role("button", name="Criar workspace", exact=True).click()
                page.wait_for_url(origin + "/")
                page.goto("/settings")
                expect(page.get_by_role("heading", name="GitHub")).to_be_visible()
                assert page.get_by_role("link", name="Dashboard GitHub").count() == 0
                page.get_by_role("button", name="Vincular GitHub").focus()
                page.keyboard.press("Enter")
                expect(page.get_by_text("WXYZ-5678")).to_be_visible()
                expect(page.get_by_role("link", name="https://github.com/login/device")).to_be_visible()
                assert page.evaluate(OVERFLOW) <= 0, f"{tag}: rolagem horizontal"
                if shots and theme == "classic":
                    page.locator("#github-title").scroll_into_view_if_needed()
                    page.screenshot(path=str(shots / f"github-codigo-{width}.png"), full_page=True)
                # O servidor conclui o vínculo sozinho e a página recarrega.
                expect(page.get_by_text("Vinculado como")).to_be_visible(timeout=15000)
                assert page.evaluate(OVERFLOW) <= 0
                if shots and theme == "classic":
                    page.screenshot(path=str(shots / f"github-vinculado-{width}.png"), full_page=True)
                page.get_by_role("link", name="Abrir o Dashboard GitHub").click()
                expect(page.get_by_role("heading", name="Dashboard GitHub", level=1)).to_be_visible()
                for title in ["Perfil GitHub", "Contribuições da semana", "Pull requests abertos", "Commits recentes"]:
                    expect(page.get_by_role("heading", name=title)).to_be_visible()
                expect(page.get_by_text("Adiciona busca por usuário")).to_be_visible()
                expect(page.get_by_text("Corrige <b>escape</b> no cabeçalho")).to_be_visible()  # texto literal, não HTML
                assert page.locator("b").filter(has_text="escape").count() == 0
                expect(page.get_by_text("Refatora o módulo de cursor")).to_be_visible()
                assert page.evaluate(OVERFLOW) <= 0, f"{tag}: rolagem horizontal no painel"
                # Teclado: Tab alcança os links dos pull requests com foco visível.
                page.keyboard.press("Tab")
                assert page.evaluate("document.activeElement.classList.contains('skip-link')")
                reached = 0
                for _ in range(40):
                    page.keyboard.press("Tab")
                    info = page.evaluate("""() => { const e = document.activeElement, s = getComputedStyle(e);
                      return { pr: !!e.closest('#gh-prs ~ ul'), ring: parseFloat(s.outlineWidth) * (s.outlineStyle !== 'none') >= 2 || s.boxShadow !== 'none' } }""")
                    if info["pr"]:
                        reached += 1
                        assert info["ring"], f"{tag}: foco invisível"
                assert reached >= 2, f"{tag}: links dos PRs inalcançáveis"
                if shots and theme in ("classic", "light") or shots and width == 390 and theme == "terminal":
                    page.screenshot(path=str(shots / f"github-painel-{theme}-{width}.png"), full_page=True)
                # Tela inicial: Dashboard GitHub só aparece depois do vínculo.
                page.goto("/settings")
                page.locator('input[name="home"][value="github"]').check()
                page.get_by_role("button", name="Salvar tela inicial").click()
                page.goto("/")
                assert page.url == origin + "/dashboard/github", page.url
                # Desvincular.
                page.goto("/settings")
                page.once("dialog", lambda dialog: dialog.accept())
                page.get_by_role("button", name="Desvincular GitHub").click()
                expect(page.get_by_role("button", name="Vincular GitHub")).to_be_visible()
                page.goto("/")
                assert page.url == origin + "/dashboard", page.url
                context.close()
                print(f"ok {tag}")
        assert not external, external
        print(f"Chromium {browser.version}: vínculo GitHub e painel aprovados em {n} combinações.")
        browser.close()
    finally:
        app.terminate()
