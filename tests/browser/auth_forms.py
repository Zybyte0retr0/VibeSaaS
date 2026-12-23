"""Native form regression check. Run after npm run build with Chromium and Playwright."""
import shutil
import subprocess
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
SERVER = """
import { openDatabase } from './dist/apps/web/src/database.js';
import { createTalkByteServer } from './dist/apps/web/src/server.js';
const db = await openDatabase();
const app = createTalkByteServer(db);
app.listen(0, '127.0.0.1', () => console.log(app.address().port));
"""

def submit(page, label, route, origin):
    with page.expect_response(lambda r: r.url == origin + route and r.request.method == 'POST') as event:
        page.get_by_role('button', name=label, exact=True).click()
    assert event.value.status == 303, f'{route} HTTP {event.value.status}'

def verify():
    with subprocess.Popen(['node', '--input-type=module', '-e', SERVER], cwd=ROOT,
                          stdout=subprocess.PIPE, text=True) as app:
        try:
            origin = f'http://127.0.0.1:{int(app.stdout.readline())}'
            with sync_playwright() as automation:
                browser = automation.chromium.launch(executable_path=shutil.which('chromium'))
                page = browser.new_page()
                page.goto(origin + '/register')
                page.get_by_label('Nome de exibição (apelido)').fill('QA')
                page.get_by_label('E-mail').fill('qa@example.test')
                page.get_by_label('Senha').fill('synthetic-auth-form')
                page.locator('input[name="age"]').check()
                submit(page, 'Criar workspace', '/register', origin)
                submit(page, 'Sair', '/logout', origin)
                page.get_by_label('E-mail').fill('qa@example.test')
                page.get_by_label('Senha').fill('synthetic-auth-form')
                submit(page, 'Entrar', '/login', origin)
                assert page.get_by_role('button', name='Sair').is_visible()
                print(f'Chromium {browser.version}: cadastro, logout e login aprovados.')
                browser.close()
        finally:
            app.terminate()

if __name__ == '__main__':
    verify()
