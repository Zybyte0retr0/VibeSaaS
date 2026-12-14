"""Private limit inbox with two tabs and synthetic notices only."""
import shutil
import subprocess

from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT, SERVER, submit

fixture = SERVER.replace("const app =", """
import { hashPassword } from './dist/apps/web/src/auth.js';
const password = await hashPassword('fixture-synthetic');
await db.query(`INSERT INTO account(name,email,password) VALUES ('Demo','inbox@example.test',$1)`, [password]);
await db.exec(`
  INSERT INTO workspace(owner_id,name) SELECT id,'Demo' FROM account;
  INSERT INTO device(workspace_id,name,token_hash) SELECT id,'PC','fixture' FROM workspace;
  INSERT INTO agent_connection(owner_id,device_id,adapter_id,instance_label,model,version,contract_version,capabilities,auth_state,enabled)
    SELECT w.owner_id,d.id,'codex','fixture','small','fixture',3,'["limit.read"]','ok',true
    FROM device d JOIN workspace w ON w.id=d.workspace_id;
  INSERT INTO limit_meter(connection_id,owner_id,model,cycle,state,observation_seq,observed_at,reset_at)
    SELECT id,owner_id,model,22,'limited',1,now(),date_trunc('second',now())+interval '1 hour' FROM agent_connection;
  INSERT INTO limit_notice(owner_id,connection_id,model,cycle,kind,created_at)
    SELECT owner_id,id,model,n,CASE WHEN n=21 THEN 'estimated' ELSE 'confirmed' END,
      now() - (21-n)*interval '1 second' FROM agent_connection,generate_series(1,21) n;
`);
const app =""")


fixture = fixture.replace("createTalkByteServer(db)", "createTalkByteServer(db,undefined,undefined,undefined,new Set(['codex@fixture']))")


def verify():
    with subprocess.Popen(["node", "--input-type=module", "-e", fixture], cwd=ROOT,
                          stdout=subprocess.PIPE, text=True) as app, sync_playwright() as pw:
        try:
            origin = f"http://127.0.0.1:{int(app.stdout.readline())}"
            browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
            context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
            first, second = context.new_page(), context.new_page()
            first.goto(origin + "/login")
            first.get_by_label("E-mail").fill("inbox@example.test")
            first.get_by_label("Senha").fill("fixture-synthetic")
            submit(first, "Entrar", "/login", origin)
            for tab in [first, second]:
                tab.goto(origin + "/notices")
                expect(tab.locator("[data-unread]")).to_have_text("21")
                expect(tab.locator(".notice-list li")).to_have_count(20)
                labels = tab.locator(".notice-list strong")
                expect(labels.first).to_have_text("Estimado · confira a cota")
                expect(labels.nth(1)).to_have_text("Confirmado · limite restabelecido")
                expect(tab.locator("textarea, [data-agent-events], [name=prompt]")).to_have_count(0)
                assert tab.evaluate("document.documentElement.scrollWidth <= innerWidth")
            assert first.request.put(origin + "/api/limit-reminders", headers={"Origin": "https://other.invalid"},
                                     form={"enabled": "true"}).status == 403
            first.get_by_text("Lembrar no horário estimado", exact=True).click()
            expect(first.locator("[data-reminder]")).to_have_text("Cancelar lembrete")
            second.reload()
            second.get_by_text("Cancelar lembrete", exact=True).click()
            expect(second.locator("[data-reminder]")).to_have_text("Lembrar no horário estimado")
            first.reload()
            expect(first.locator("[data-reminder]")).to_have_text("Lembrar no horário estimado")
            for tab in [first, second]:
                tab.locator("[data-read]").first.click()
                expect(tab.locator("[data-unread]")).to_have_text("20")
            second.get_by_text("Avisos anteriores", exact=True).click()
            expect(second.locator(".notice-list li")).to_have_count(1)
            second.locator("[data-read]").click()
            expect(second.locator("[data-unread]")).to_have_text("19")
            first.reload()
            expect(first.locator("[data-unread]")).to_have_text("19")
            browser.close()
            print("Chromium 390 px: lembrete, cancelamento, paginação, leitura em duas abas e isolamento da sala OK.")
        finally:
            app.terminate()
            app.wait(timeout=10)


if __name__ == "__main__":
    verify()
