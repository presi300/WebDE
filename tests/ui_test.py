#!/usr/bin/env python3
"""WebDE default shell test: the built-in shell works in a browser.

Run it with `tests/ui.sh` (inside `nix develop`). It starts a WebDE of its
own (spare port, its own folders, like the smoke test) and drives the
default shell in headless Chromium through the DevTools protocol:

  desktop    a login link opens the desktop, connected
  settings   the bar's Settings button opens Settings; every section shows
  search     the search finds settings across sections, with the words
             marked; a search for nothing shows the empty state; Escape
             clears it; Enter shows the first result in its section
  advanced   a section's advanced settings are folded away until opened
  save       a system setting changed from the search's results is saved
             to config.toml with the Save bar, and can be reset
  shell      a shell setting changed in the results applies at once
  link       Settings opened at one setting (the desktop's "Change
             wallpaper…") shows it marked in its section
  kiosk      with this machine's screen in use (faked: the page's answers
             for it are replaced), its settings show, and a change is sent
  errors     the page reported no errors

Standard library only (the browser client is the shell test's).
"""

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import tomllib
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import smoke  # noqa: E402
from smoke import Failed, check  # noqa: E402
from shell_test import DevTools  # noqa: E402

SECTIONS = ["Appearance", "Desktop & bars", "Sound", "Displays & input", "Apps", "Sessions", "Devices & sign-in", "System", "About"]

# The kiosk's answers, for the page only (sway isn't running here).
FAKE_KIOSK = """(() => {
  const real = window.fetch;
  window.__kioskPuts = [];
  const pointer = {accel_profile: 'adaptive', speed: 0, natural_scroll: false, left_handed: false, scroll_factor: 1, tap: true, disable_while_typing: true};
  const info = {available: true, inputs: [{name: 'pad', type: 'touchpad'}],
    outputs: [{name: 'DP-1', description: 'Test screen', active: true, scale: 1, adaptive_sync: false, current: '1920x1080@60Hz', modes: ['1920x1080@60Hz']}],
    settings: {mouse: {...pointer}, touchpad: {...pointer}, keyboard: {layout: 'us', variant: '', options: '', repeat_delay: 600, repeat_rate: 25}, outputs: [], shortcuts: []}};
  const answer = (v) => new Response(JSON.stringify(v), {status: 200, headers: {'content-type': 'application/json'}});
  window.fetch = async (u, o) => {
    const url = String(u), method = (o && o.method) || 'GET';
    if (url.endsWith('/api/config') && method === 'GET') { const j = await (await real(u, o)).json(); j.kiosk = true; return answer(j); }
    if (url.endsWith('/api/kiosk')) { if (method === 'PUT') { window.__kioskPuts.push(JSON.parse(o.body)); return answer({}); } return answer(info); }
    return real(u, o);
  };
})()"""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--binary", default=os.path.join(smoke.ROOT, "target/release/webde"))
    ap.add_argument("--keep", action="store_true", help="keep the temporary folder (logs) afterwards")
    args = ap.parse_args()
    if not shutil.which("chromium"):
        sys.exit("needs chromium on PATH (run it inside `nix develop`)")
    tmp = f"/tmp/webdeuitest{os.getpid()}"
    os.mkdir(tmp)
    w = smoke.WebDE(args.binary, tmp, smoke.free_port(), False)
    browser, failed = None, []
    print(f"WebDE default shell test on port {w.port} ({tmp})", flush=True)
    try:
        w.start()
        _, link, _ = w.cli("--login-link")
        cookie = w.login(link.strip().replace("http:", "https:"))
        check(w.post("/api/password", {"new": smoke.PASSWORD}, cookie=cookie)[0] == 200, "setting the password")
        dport = smoke.free_port()
        browser = subprocess.Popen(["chromium", "--headless=new", "--no-sandbox", "--ignore-certificate-errors", "--disable-gpu",
                                    f"--user-data-dir={tmp}/chromium", f"--remote-debugging-port={dport}", "--window-size=1280,800", "about:blank"],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        page = None
        for _ in range(100):
            try:
                page = next(t for t in json.load(urllib.request.urlopen(f"http://127.0.0.1:{dport}/json")) if t["type"] == "page")
                break
            except (OSError, StopIteration, ValueError):
                time.sleep(0.1)
        check(page, "Chromium's DevTools didn't answer")
        tab = DevTools(dport, page["webSocketDebuggerUrl"].split(str(dport), 1)[1])
        tab.call("Runtime.enable")
        tab.call("Log.enable")
        tab.call("Emulation.setFocusEmulationEnabled", enabled=True)
        tab.call("Emulation.setDeviceMetricsOverride", width=1280, height=800, deviceScaleFactor=1, mobile=False)

        def step(name, fn):
            try:
                fn()
                print(f"  ok    {name}", flush=True)
            except (Failed, OSError, EOFError) as e:
                failed.append(name)
                print(f"  FAIL  {name}: {e}", flush=True)
                raise

        def search(text):
            tab.js(f"""(() => {{
              const i = document.querySelector('.settings-nav input[type=search]');
              i.focus();
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, {json.dumps(text)});
              i.dispatchEvent(new Event('input', {{bubbles: true}}));
            }})()""")
            time.sleep(0.2)

        def key(name):
            tab.js(f"document.querySelector('.settings-nav input[type=search]').dispatchEvent(new KeyboardEvent('keydown', {{key: {json.dumps(name)}, bubbles: true}}))")
            time.sleep(0.2)

        def shown():
            return tab.js("[...document.querySelectorAll('.settings-body [data-setting]')].map(e => e.dataset.setting)")

        def choose(setting, value):
            tab.js(f"""(() => {{
              const s = document.querySelector('[data-setting="{setting}"] select');
              Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, {json.dumps(value)});
              s.dispatchEvent(new Event('change', {{bubbles: true}}));
            }})()""")
            time.sleep(0.3)

        def open_section(name):
            tab.js(f"[...document.querySelectorAll('.settings-section')].find(b => b.textContent.trim() === {json.dumps(name)}).click()")
            time.sleep(0.2)

        def close_settings():
            tab.js("document.querySelector('.settings').closest('[data-id]').querySelector('.wbtn.close').click()")
            tab.until("!document.querySelector('.settings')", 10, "Settings to close")

        def desktop():
            _, link2, _ = w.cli("--login-link")
            tab.call("Page.navigate", url=link2.strip().replace("http:", "https:"))
            tab.until("document.body.innerText.includes('connected')", 30, "the desktop")

        def settings():
            tab.js("[...document.querySelectorAll('button')].find(b => b.title === 'Settings').click()")
            tab.until("document.querySelector('.settings-nav input[type=search]')", 15, "Settings")
            names = tab.js("[...document.querySelectorAll('.settings-section')].map(b => b.textContent.trim())")
            check(names == SECTIONS, f"the sections: {names}")
            for name in SECTIONS:
                open_section(name)
                tab.until(f"document.querySelector('.settings-section.k-on')?.textContent.trim() === {json.dumps(name)}", 5, f"{name} chosen")
                check(len(shown()) > 0, f"{name} shows no settings")

        def search_():
            search("microphone")
            found = shown()
            check("sound.input" in found and "sound.echoCancellation" in found, f"“microphone” found {found}")
            check(tab.js("document.querySelectorAll('.settings-body mark').length") > 0, "the words are marked")
            search("dark")
            check(shown()[:1] == ["theme.mode"], f"“dark” (a choice of Theme) found {shown()}")
            search("frame rate")
            check({"stream.own.max_fps", "stream.max_fps"} <= set(shown()), f"“frame rate” found {shown()} (advanced ones too)")
            search("xyzzy")
            check(tab.js("document.querySelector('.settings-empty')?.innerText.includes('No settings match')"), "the empty state")
            key("Escape")
            check(tab.js("document.querySelector('.settings-nav input[type=search]').value") == "", "Escape clears the search")
            search("wallpaper")
            key("Enter")
            check(tab.js("document.querySelector('.settings-section.k-on')?.textContent.trim()") == "Appearance", "Enter opens the first result's section")
            check(tab.js("document.querySelector('.k-target')?.dataset.setting") == "theme.wallpaper", "and marks the setting")

        def advanced():
            open_section("Displays & input")
            check("keys.test" not in shown(), "the key test is folded away")
            tab.js("document.querySelector('.settings-advanced button').click()")
            time.sleep(0.2)
            check("keys.test" in shown(), "Advanced shows the key test")

        def save():
            search("restore after")
            choose("session.restore", "never")
            check(tab.js("document.querySelector('.settings-save')?.innerText.includes('1 system setting changed')"), "the Save bar")
            tab.js("[...document.querySelectorAll('.settings-save button')].find(b => b.textContent === 'Save').click()")
            tab.until("!document.querySelector('.settings-save')", 10, "the Save bar to go")
            with open(f"{tmp}/cfg/config.toml", "rb") as f:
                check(tomllib.load(f).get("session", {}).get("restore") == "never", "config.toml holds the change")
            tab.js("[...document.querySelectorAll('[data-setting=\"session.restore\"] button')].find(b => b.textContent === 'Reset').click()")
            time.sleep(0.2)
            check(tab.js("document.querySelector('[data-setting=\"session.restore\"] select').value") == "ask", "Reset goes back to the default")
            tab.js("[...document.querySelectorAll('.settings-save button')].find(b => b.textContent === 'Discard').click()")
            tab.until("!document.querySelector('.settings-save')", 5, "Discard")

        def shell():
            search("theme")
            was = tab.js("document.querySelector('[data-setting=\"theme.mode\"] select').value")
            other = "dark" if was == "light" else "light"
            choose("theme.mode", other)
            tab.until(f"document.documentElement.classList.contains('light') === {json.dumps(other == 'light')}", 5, f"the {other} theme")
            choose("theme.mode", was)

        def link_():
            close_settings()
            tab.js("document.querySelector('.desktop-bg').dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, clientX: 600, clientY: 300}))")
            tab.until("[...document.querySelectorAll('button, [role=menuitem]')].some(b => b.textContent.includes('Change wallpaper'))", 5, "the desktop's menu")
            tab.js("[...document.querySelectorAll('button, [role=menuitem]')].find(b => b.textContent.includes('Change wallpaper')).click()")
            tab.until("document.querySelector('.k-target')?.dataset.setting === 'theme.wallpaper'", 15, "the wallpaper setting, marked")
            check(tab.js("document.querySelector('.settings-section.k-on')?.textContent.trim()") == "Appearance", "in Appearance")

        def kiosk():
            close_settings()
            tab.js(FAKE_KIOSK)
            tab.js("[...document.querySelectorAll('button')].find(b => b.title === 'Settings').click()")
            tab.until("document.querySelector('.settings')", 15, "Settings")
            open_section("Displays & input")
            tab.until("document.querySelector('[data-setting=\"kiosk.touchpad.tap\"]')", 10, "the kiosk's touchpad settings")
            tab.js("document.querySelector('[data-setting=\"kiosk.touchpad.tap\"] button').click()")
            tab.until("window.__kioskPuts.length > 0", 5, "the change to be sent")
            check(tab.js("window.__kioskPuts.at(-1).touchpad.tap") is False, "tap to click turned off")
            search("refresh rate")
            check("kiosk.screens" in shown(), f"“refresh rate” finds the screens: {shown()}")

        def errors():
            bad = []
            for m in tab.events:
                if m.get("method") == "Runtime.exceptionThrown":
                    bad.append(m["params"]["exceptionDetails"].get("text", ""))
                elif m.get("method") == "Log.entryAdded" and m["params"]["entry"]["level"] == "error":
                    bad.append(m["params"]["entry"]["text"] + " " + m["params"]["entry"].get("url", ""))
                elif m.get("method") == "Runtime.consoleAPICalled" and m["params"]["type"] == "error":
                    bad.append(json.dumps(m["params"]["args"])[:200])
            check(not bad, f"page errors: {bad[:3]}")

        for name, fn in (("desktop", desktop), ("settings", settings), ("search", search_), ("advanced", advanced), ("save", save),
                         ("shell", shell), ("link", link_), ("kiosk", kiosk), ("errors", errors)):
            step(name, fn)
    except (Failed, OSError, EOFError):
        pass
    finally:
        if browser:
            os.killpg(browser.pid, signal.SIGKILL)
            browser.wait()
        w.stop()
        if failed or args.keep:
            print(f"logs: {tmp}/logs, {tmp}/server.out")
        else:
            shutil.rmtree(tmp, ignore_errors=True)
    print("FAILED: " + ", ".join(failed) if failed else "all passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
