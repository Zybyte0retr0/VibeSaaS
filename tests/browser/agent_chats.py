"""Inject a deterministic SSE transport into the real chat client."""
import shutil
from playwright.sync_api import expect, sync_playwright
from auth_forms import ROOT


def verify():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page()
        page.set_content('''<section data-agent-events="http://127.0.0.1/agent/events?session=fixture">
          <p role="status"></p><pre></pre><form></form></section>''')
        page.evaluate("""() => {
          window.sources = [];
          window.EventSource = class extends EventTarget {
            static CLOSED = 2;
            readyState = 0;
            constructor(url) { super(); this.url = String(url); sources.push(this); }
            close() { this.closed = true; }
          };
          window.emit = (index,sequence,text,state='running') => sources[index].dispatchEvent(
            new MessageEvent('output',{lastEventId:'fixture:'+sequence,data:JSON.stringify({sequence,text,state})}));
        }""")
        page.add_script_tag(path=ROOT / "apps/web/public/agent.js")
        page.evaluate("emit(0,1,'A'); emit(0,1,'A'); emit(0,3,'C'); emit(0,2,'late')")
        page.wait_for_function("sources.length === 2")
        assert page.evaluate("new URL(sources[1].url).searchParams.get('after')") == "fixture:1"
        page.evaluate("emit(1,2,'B'); emit(1,3,'C'); sources[1].dispatchEvent(new Event('error'))")
        page.wait_for_function("sources.length === 3")
        assert page.evaluate("new URL(sources[2].url).searchParams.get('after')") == "fixture:3"
        page.evaluate("emit(2,3,'C'); emit(2,4,'','completed'); emit(2,5,'late')")
        expect(page.locator("pre")).to_have_text("ABC")
        assert page.evaluate("sources.every(s => s.closed)")
        page.evaluate("dispatchEvent(new Event('pagehide'))")
        expect(page.locator("pre")).to_be_empty()
        browser.close()
        print("Chromium: lacuna, duplicata, retomada e fechamento OK.")


if __name__ == "__main__":
    verify()
