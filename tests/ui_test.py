#!/usr/bin/env python3
"""WebDE default shell test: the built-in shell works in a browser.

Run it with `tests/ui.sh` (inside `nix develop`). It starts a WebDE of its
own (spare port, its own folders, like the smoke test) and drives the
default shell in headless Chromium through the DevTools protocol:

  desktop    a login link opens the desktop, connected
  menu       the app menu opens with its search focused; typing filters
             the apps; Escape clears the search, then closes it
  status     the quick settings: the connection, its tiles, Do not disturb,
             streaming quality (kept and used), a part in place; it opens
             Settings
  settings   every section of Settings shows
  search     the search finds settings across sections, with the words
             marked; a search for nothing shows the empty state; Escape
             clears it; Enter shows the first result in its section
  advanced   a section's advanced settings are folded away until opened
  save       a system setting changed from the search's results is saved
             to config.toml with the Save bar, and can be reset
  shell      the theme, picked from its pictures in Appearance, applies at
             once; the window buttons' style and placement apply apart
  link       Settings opened at one setting (the desktop's "Change
             wallpaper…") shows it marked in its section
  streaming  Streaming's quality cards choose and keep a quality; its
             resolution slider at 25 % makes an app draw at a quarter of the width
  sound      an app's sound is decoded here as Opus (WebCodecs), and comes
             uncompressed once Sound quality asks for it
  kiosk      with the kiosk in use (faked: the page's answers
             for it are replaced), its settings show, and a change is sent
  tasks      the task manager: a pinned app's icon starts it; its icon
             marks a window, then two (middle-click opens another);
             hovering shows both, with stills, without taking the keyboard;
             clicking lists them to choose from; a preview's close button
             closes its window; Escape hides them
  pills      the option "A button per window" shows the old window list
  frames     window buttons are icons on the left (close, maximize, minimize)
             and the icon on the right; pressing one
             leaves the keyboard with the app; the title bar's menu (kit
             icons) moves by the arrows and closes with Escape
  dialogs    renaming a session asks in a dialog with the name in its
             field: Enter renames, Escape cancels
  menus      an app's own actions in the launcher's and task bar's menus; the
             desktop's and a title bar's menus
  snap       dragging a window to an edge: the outline, half, own size back,
             maximized at the top, a quarter in a corner; the window menu,
             Super+Right, and the setting off
  overview   Super+W shows every window side by side (none overlapping, none
             bigger than it is); typing, Escape, the arrows and Enter; from
             the desktop's menu; a click outside closes it
  desks      virtual desktops: added in the overview, a window dropped on one
             or moved from its menu, hidden elsewhere (and the host told),
             Ctrl+Super+Right, the pager, kept after a reload, removed
  notify     an app's notification shows with its actions, and Dismiss; one
             that goes by itself waits in the clock's menu (after a reload
             too); Do not disturb, Clear all
             takes it away
  files      an app's file dialog (the FileChooser portal, called by
             gdbus) lists the folder, folders first; the arrows select;
             typing searches the folder and the ones below it, and a
             folder found is opened by a double click; Backspace goes up;
             the file chosen goes back to the app
  launcher   Alt+F1 opens the launcher; Tab and the arrows pick a category,
             typing searches again; Enter starts the app found, which then
             shows in the Frequent row; the arrows move from it to the list;
             WebDE's own Settings is found; a search for nothing offers to
             run it; Super on its own opens and closes it
  attached   a window made another's dialog stays above it; a window's own
             icon shows in the task bar; a tab pulled out of a window goes
             with the pointer, which reaches what's below, and snaps; a
             window its app named comes back where it was
  pens       the browser's touchpad pinch reaches an app as one, and its pen
             with its pressure, tilt and turn
  game       over a full-screen app that holds the mouse: a window that opens
             stays in front and gets the mouse, and so does Super+W's list
             of all windows; the game isn't resized
  shortcuts  Settings lists every shortcut; one added from the Add menu, its
             keys recorded by pressing them, minimizes the window in front;
             a sequence (wait, minimize) runs its steps in turn; a
             multibind runs both shortcuts on its keys and notifies, and
             a sequence's step runs it; chips
             filter; Delete; back to the defaults, the keys reach the app
  switcher   Alt+Tab: a quick press switches to the window before; held,
             the cards (minimized ones marked), Tab and Shift+Tab move,
             letting go switches; Esc stays; Alt+` too, and Q closes
  appkeys    an app's global shortcuts (the GlobalShortcuts portal, through
             xdg-desktop-portal): the page asks, the keys reach the app as
             press and release, Settings changes them and the app hears,
             keys sent to the app are listed under its heading with its own,
             a multibind runs a shell action and the app's shortcut together,
             a known app isn't asked again, Forget (skipped without the
             portal frontend)
  widgets    the desktop's menu adds a clock and a note; each widget's
             menu removes it; the bar's clock shows the month, PageDown the
             next, and back
  monitor    the launcher finds the system monitor, which shows the
             machine and the sessions; a group of processes folds
  auth       an authentication prompt (the server's answers faked) asks
             for the password, with the field focused; Enter sends it
  picker     with no session shown, the picker lists them; one opens
  mobile     a mobile session shows the home screen and the navigation
             bar; the status bar opens the quick settings
  lock       a password change elsewhere locks this browser: the lock
             screen says a wrong password is wrong, and the right one
             unlocks it
  login      without its cookie, the browser shows the login screen
  errors     the page reported no errors (but the refused requests of
             the lock and login steps)

Standard library only (the browser client is the shell test's).
"""

import argparse
import base64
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

SECTIONS = ["Appearance", "Desktop & bars", "Sound", "Displays & input", "Keyboard shortcuts", "Streaming", "Apps", "Sessions", "Devices & sign-in", "System", "About"]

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

# Authentication prompts, for the page only (polkit isn't here): one
# request, gone once it's answered.
FAKE_AUTH = """(() => {
  const real = window.fetch;
  window.__authAnswers = [];
  const req = {id: 7, action: 'org.example.webde.test', message: 'Authentication is needed to change the test settings.', icon: '',
    command: '/usr/bin/true --test', users: ['root'], user: 'root', session: null, prompt: 'Password: ', echo: false, error: '', info: ''};
  const answer = (v) => new Response(JSON.stringify(v), {status: 200, headers: {'content-type': 'application/json'}});
  window.fetch = async (u, o) => {
    const url = String(u);
    if (url.includes('/api/auth/wait/')) {
      if (!/\\/wait\\/0$/.test(url)) await new Promise((r) => setTimeout(r, 300));
      const done = window.__authAnswers.length > 0;
      return answer({version: done ? 2 : 1, registered: true, status: '', requests: done ? [] : [req]});
    }
    if (/\\/api\\/auth\\/\\d+$/.test(url)) { window.__authAnswers.push(JSON.parse(o.body)); return answer({}); }
    return real(u, o);
  };
})()"""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--binary", default=os.path.join(smoke.ROOT, "target/release/webde"))
    ap.add_argument("--keep", action="store_true", help="keep the temporary folder (logs) afterwards")
    ap.add_argument("--shots", metavar="DIR", help="save screenshots of the steps there")
    ap.add_argument("--only", metavar="STEP,…", help="run only these steps (after desktop), to work on them")
    ap.add_argument("--dark", action="store_true", help="in the dark theme (the test's defaults have the light one)")
    args = ap.parse_args()
    if not shutil.which("chromium"):
        sys.exit("needs chromium on PATH (run it inside `nix develop`)")
    tmp = f"/tmp/webdeuitest{os.getpid()}"
    os.mkdir(tmp)
    w = smoke.WebDE(args.binary, tmp, smoke.free_port(), False)
    # An app with actions of its own (for their menus), in a folder of its own.
    os.makedirs(f"{tmp}/data/applications")
    with open(f"{tmp}/data/applications/webde-test-actions.desktop", "w") as f:
        f.write("[Desktop Entry]\nType=Application\nName=Test actions\nExec=true\nActions=note;\n\n"
                f"[Desktop Action note]\nName=Write a note\nExec=touch {tmp}/action-ran\n")
    w.env["XDG_DATA_DIRS"] = f"{tmp}/data:" + os.environ.get("XDG_DATA_DIRS", "/usr/local/share:/usr/share")
    if args.dark:
        w.env["WEBDE__SHELL__THEME__MODE"] = "dark"
    browser, failed = None, []
    print(f"WebDE default shell test on port {w.port} ({tmp})", flush=True)
    try:
        w.start()
        _, link, _ = w.cli("--login-link")
        cookie = w.login(link.strip().replace("http:", "https:"))
        check(w.post("/api/password", {"new": smoke.PASSWORD}, cookie=cookie)[0] == 200, "setting the password")
        dport = smoke.free_port()
        browser = subprocess.Popen(["chromium", "--headless=new", "--no-sandbox", "--ignore-certificate-errors", "--disable-gpu",
                                    "--autoplay-policy=no-user-gesture-required",  # the sound step plays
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

        def shot(name):
            if args.shots:
                os.makedirs(args.shots, exist_ok=True)
                with open(f"{args.shots}/{name}.png", "wb") as f:
                    f.write(base64.b64decode(tab.call("Page.captureScreenshot", format="png")["data"]))

        def center(sel):
            return tab.js(f"(() => {{ const r = document.querySelector({json.dumps(sel)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }})()")

        def open_settings():
            tab.js("document.querySelector('.quick-btn').click()")
            tab.until("document.querySelector('.quick-popover')", 5, "the quick settings")
            tab.js("document.querySelector('.quick-head-actions [aria-label=Settings]').click()")
            tab.until("document.querySelector('.settings-nav input[type=search]')", 15, "Settings")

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
            tab.js(f"[...document.querySelectorAll('.settings-nav .k-nav-item')].find(b => b.textContent.trim() === {json.dumps(name)}).click()")
            time.sleep(0.2)

        def close_settings():
            tab.js("document.querySelector('.settings').closest('[data-id]').querySelector('.k-wbtn.k-close').click()")
            tab.until("!document.querySelector('.settings')", 10, "Settings to close")

        def desktop():
            _, link2, _ = w.cli("--login-link")
            tab.call("Page.navigate", url=link2.strip().replace("http:", "https:"))
            tab.until("document.querySelector('.bar .quick-btn .k-dot-ok')", 30, "the desktop, connected")
            check(tab.js("document.querySelectorAll('.bar .task-icons').length") == 1, "the bar has the task manager (icons)")
            check(tab.js("document.querySelectorAll('.bar .task').length") == 0, "and no button per window")
            shot("desktop")

        def menu():
            tab.js("document.querySelector('.menu-btn').click()")
            tab.until("document.querySelectorAll('.app-menu .app-item').length > 0", 15, "the app menu and its apps")
            check(tab.js("document.activeElement === document.querySelector('.app-menu input[type=search]')"), "the search has the keyboard")
            shot("menu")
            tab.type("foot")
            tab.until("[...document.querySelectorAll('.app-menu .app-item b')].every(b => /foot/i.test(b.closest('.app-item').innerText))", 5, "the apps filtered")
            tab.call("Input.dispatchKeyEvent", type="keyDown", key="Escape", code="Escape")
            tab.call("Input.dispatchKeyEvent", type="keyUp", key="Escape", code="Escape")
            time.sleep(0.2)
            check(tab.js("document.querySelector('.app-menu input[type=search]')?.value") == "", "the first Escape clears the search")
            check(tab.js("!!document.querySelector('.app-menu')"), "and leaves it open")
            tab.call("Input.dispatchKeyEvent", type="keyDown", key="Escape", code="Escape")
            tab.call("Input.dispatchKeyEvent", type="keyUp", key="Escape", code="Escape")
            tab.until("!document.querySelector('.app-menu')", 5, "the second Escape to close it")

        def status():
            tab.js("document.querySelector('.quick-btn').click()")
            tab.until("document.querySelector('.quick-popover')", 5, "the quick settings")
            text = tab.js("document.querySelector('.quick-popover').innerText")
            check("Connected" in text and "fps" in text, f"the connection in the quick settings: {text[:200]!r}")
            tiles = tab.js("[...document.querySelectorAll('.quick-tile .k-toggle-tile-label')].map(t => t.textContent)")
            for t in ("Sound", "Microphone", "Do not disturb", "Full screen"):
                check(t in tiles, f"a {t} tile: {tiles}")
            acts = tab.js("[...document.querySelectorAll('.quick-head-actions button')].map(b => b.getAttribute('aria-label'))")
            check(acts[:3] == ["Paste to apps", "Monitor", "Settings"], f"its actions: {acts}")
            # Placed from its real size (not the opening animation's) and
            # from the bar's edge: never over the bar, never off screen.
            time.sleep(0.4)
            r = tab.js("(() => { const m = document.querySelector('.quick-popover').getBoundingClientRect(), b = document.querySelector('.bar').getBoundingClientRect(); return [m.bottom, b.top, m.right, innerWidth]; })()")
            check(r[0] <= r[1] and r[2] <= r[3], f"the quick settings above the bar and on screen: {r}")
            shot("quick-settings")
            # Do not disturb, from here as from the clock's menu.
            tab.js("[...document.querySelectorAll('.quick-tile')].find(b => b.textContent.startsWith('Do not disturb')).click()")
            tab.until("localStorage.getItem('webde.quiet') === '1' && document.querySelector('.quick-btn .lucide-bell-off')", 5, "Do not disturb on, shown on the button")
            tab.js("[...document.querySelectorAll('.quick-tile')].find(b => b.textContent.startsWith('Do not disturb')).click()")
            tab.until("localStorage.getItem('webde.quiet') === null", 5, "Do not disturb off")
            # Streaming quality: this browser's, sent to the session.
            quality = "[...document.querySelectorAll('.quick-quality [role=tab]')]"
            tab.js(f"{quality}.find(t => t.textContent === 'Lossless').click()")
            tab.until("JSON.parse(localStorage.getItem('webde.stream') || '{}').quality === 'lossless'", 5, "Lossless kept for this browser")
            tab.until("webde.manager.active.net?.prefs?.quality === 'lossless'", 10, "and used by the session")
            tab.js(f"{quality}.find(t => t.textContent === 'Automatic').click()")
            tab.until("webde.manager.active.net?.prefs?.quality === 'auto'", 10, "Automatic again")
            # A part opens in place: the sessions.
            tab.js("[...document.querySelectorAll('.quick-parts button')].find(b => b.textContent === 'Sessions').click()")
            tab.until("document.querySelector('.quick-part .session-list')", 5, "the sessions in the panel")
            tab.js("document.querySelector('.quick-btn').click()")
            tab.until("!document.querySelector('.quick-popover')", 5, "the quick settings to close")
            open_settings()

        def settings():
            names = tab.js("[...document.querySelectorAll('.settings-nav .k-nav-item')].map(b => b.textContent.trim())")
            check(names == SECTIONS, f"the sections: {names}")
            for name in SECTIONS:
                open_section(name)
                tab.until(f"document.querySelector('.settings-nav .k-nav-item.k-on')?.textContent.trim() === {json.dumps(name)}", 5, f"{name} chosen")
                check(len(shown()) > 0, f"{name} shows no settings")
                shot("settings-" + name.split()[0].lower())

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
            check(tab.js("document.querySelector('.settings-nav .k-nav-item.k-on')?.textContent.trim()") == "Appearance", "Enter opens the first result's section")
            check(tab.js("document.querySelector('.k-target')?.dataset.setting") == "theme.wallpaper", "and marks the setting")

        def advanced():
            open_section("Displays & input")
            check("keys.test" not in shown(), "the key test is folded away")
            tab.js("document.querySelector('.settings-advanced button').click()")
            time.sleep(0.2)
            check("keys.test" in shown(), "Advanced shows the key test")

        def save():
            search("restore sessions")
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

        def card(setting, value):
            tab.js(f"""document.querySelector('[data-setting="{setting}"] [role=radio][data-value="{value}"]').click()""")
            time.sleep(0.3)

        def shell():
            search("theme")
            check(tab.js("!!document.querySelector('[data-setting=\"theme.mode\"]')"), "the theme is found")
            search("")
            open_section("Appearance")
            check(tab.js("document.querySelectorAll('[data-setting=\"theme.mode\"] .k-card .k-mini .k-titlebar').length") == 2, "the themes as pictures, with a title bar")
            was = tab.js("document.querySelector('[data-setting=\"theme.mode\"] [role=radio][aria-checked=true]').dataset.value")
            other = "dark" if was == "light" else "light"
            card("theme.mode", other)
            tab.until(f"document.documentElement.classList.contains('light') === {json.dumps(other == 'light')}", 5, f"the {other} theme")
            card("theme.mode", was)
            # The window buttons' style and placement apply apart.
            card("theme.buttonStyle", "circles")
            tab.until("document.querySelector('.window .k-titlebar.k-left .k-wbtns.k-circles')", 5, "circles, still on the left")
            card("theme.buttons", "right")
            tab.until("document.querySelector('.window .k-titlebar.k-right .k-wbtns.k-circles')", 5, "circles on the right")
            check(tab.js("document.querySelectorAll('[data-setting=\"theme.buttons\"] .k-mini .k-circles').length") == 2, "the placement's pictures show the circles")
            shot("settings-window-buttons")
            card("theme.buttonStyle", "icons")
            tab.until("document.querySelector('.window .k-titlebar.k-right .k-wbtns:not(.k-circles)')", 5, "icons, still on the right")
            card("theme.buttons", "left")
            tab.until("document.querySelector('.window .k-titlebar.k-left .k-wbtns:not(.k-circles)')", 5, "back on the left")

        def link_():
            close_settings()
            tab.js("document.querySelector('.desktop-bg').dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, clientX: 600, clientY: 300}))")
            tab.until("[...document.querySelectorAll('button, [role=menuitem]')].some(b => b.textContent.includes('Change wallpaper'))", 5, "the desktop's menu")
            tab.js("[...document.querySelectorAll('button, [role=menuitem]')].find(b => b.textContent.includes('Change wallpaper')).click()")
            tab.until("document.querySelector('.k-target')?.dataset.setting === 'theme.wallpaper'", 15, "the wallpaper setting, marked")
            check(tab.js("document.querySelector('.settings-nav .k-nav-item.k-on')?.textContent.trim()") == "Appearance", "in Appearance")
            # The quick settings' link scrolls Settings to the setting, and
            # nothing around it: the desktop must not move.
            # (With Settings partly below the screen's edge, centring the
            # setting used to scroll the whole desktop.)
            tab.js("(() => { const s = webde.manager.active; const w = [...s.wins.values()].find(x => x.kind === 'web'); window.__y = w.y; w.y = 420; s.changed(); })()")
            time.sleep(0.5)
            tab.js("document.querySelector('.quick-btn').click()")
            tab.until("document.querySelector('.quick-popover')", 5, "the quick settings")
            tab.js("[...document.querySelectorAll('.quick-quality button')].find(b => b.textContent === 'More settings').click()")
            tab.until("document.querySelector('.k-target')?.dataset.setting === 'stream.own.quality'", 15, "the quality setting, marked")
            time.sleep(0.5)
            moved = tab.js("[document.scrollingElement, ...document.querySelectorAll('*')].filter(e => e && (e.scrollTop || e.scrollLeft) && !e.closest('.settings-body')).map(e => (e.className || e.tagName) + ' ' + e.scrollTop).slice(0, 5)")
            tab.js("(() => { const s = webde.manager.active; const w = [...s.wins.values()].find(x => x.kind === 'web'); w.y = window.__y; s.changed(); })()")
            check(not moved, f"nothing outside Settings scrolled: {moved}")

        def streaming():
            open_section("Streaming")
            tab.until("document.querySelector('[data-setting=\"stream.own.quality\"] .k-card')", 5, "the quality cards")
            check(tab.js("document.querySelectorAll('.set-live .k-stat').length") == 4, "the live numbers")
            tab.js("[...document.querySelectorAll('.k-card')].find(c => c.textContent.startsWith('Low bandwidth')).click()")
            tab.until("document.querySelector('.k-card[aria-checked=true]')?.textContent.startsWith('Low bandwidth')", 5, "a card chosen")
            check(json.loads(tab.js("localStorage.getItem('webde.stream')") or "{}").get("quality") == "low", "and kept")
            shot("streaming")
            tab.js("document.querySelector('[data-setting=\"stream.own.reset\"]').scrollIntoView()")
            shot("streaming-more")
            tab.js("[...document.querySelectorAll('.k-card')].find(c => c.textContent.startsWith('Automatic')).click()")
            tab.js("webde.manager.active.spawn('foot')")
            tab.until("document.querySelector('.window:not(.web) canvas')?.width > 100", 20, "an app's window")
            ratio = "(() => { const c = document.querySelector('.window:not(.web) canvas'); return c.width / c.getBoundingClientRect().width; })()"
            check(abs(tab.js(ratio) - 1) < 0.05, f"drawn at full resolution ({tab.js(ratio)})")
            def resolution(pct):
                tab.js(f"""(() => {{ const i = document.querySelector('[data-setting="stream.own.resolution"] input[type=range]');
                  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '{pct}');
                  i.dispatchEvent(new Event('input', {{bubbles: true}}));
                  i.dispatchEvent(new PointerEvent('pointerup', {{bubbles: true}})); }})()""")
            size = "(() => { const r = document.querySelector('.window:not(.web) canvas').getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height); })()"
            before = tab.js(size)
            resolution(25)
            tab.until(f"Math.abs({ratio} - 0.25) < 0.03", 15, "the app drawn at a quarter of the pixels")
            # Apps still draw at 1× (they get scales below 1 wrong: VSCode came
            # out small): the window keeps its size, only fewer pixels are sent.
            time.sleep(1)
            check(tab.js(size) == before, f"the window keeps its size ({before}, now {tab.js(size)})")
            check(tab.js("document.querySelector('.set-resolution .k-weak').textContent").startswith("320 × "), "the size shown")
            resolution(100)
            tab.until(f"Math.abs({ratio} - 1) < 0.05", 15, "back at full resolution")
            tab.js("document.querySelector('.window:not(.web)').querySelector('.k-wbtn.k-close').click()")
            tab.until("!document.querySelector('.window:not(.web)')", 10, "the app closed")

        def sound():
            # The session's sound: decoded as Opus here, PCM when this
            # browser's settings ask for uncompressed.
            check(tab.js("webde.manager.active.audioAvailable"), "the session has sound (is PipeWire/PulseAudio running?)")
            tab.js("""(() => { const p = webde.manager.active.player; window.__snd = { opus: 0, pcm: 0, out: 0 };
              const push = p.push.bind(p); p.push = (b) => { __snd[new Uint8Array(b, 0, 1)[0] === 8 ? 'opus' : 'pcm']++; push(b); };
              const dec = p.decoded.bind(p); p.decoded = (a) => { __snd.out++; dec(a); }; })()""")
            tab.js("webde.manager.active.startAudio()")
            # Short, never moved to another output (see the smoke test).
            tab.js("webde.manager.active.spawn('head -c 1152000 /dev/urandom | timeout 8 pacat --rate=48000 --channels=2 --format=s16le --property=node.dont-reconnect=true')")
            tab.until("__snd.out > 20", 15, "Opus decoded in the browser")
            check(tab.js("__snd.pcm") == 0 and not tab.js("webde.manager.active.player.opusBroken"), f"only Opus: {tab.js('__snd')}")
            card = "[...document.querySelectorAll('[data-setting=\"stream.own.sound\"] .k-card')].find(c => c.textContent.startsWith({}))"
            tab.js(card.format("'Uncompressed'") + ".click()")
            tab.until("__snd.pcm > 10", 5, "uncompressed sound once chosen")
            check(json.loads(tab.js("localStorage.getItem('webde.stream')") or "{}").get("sound") == "uncompressed", "and kept")
            tab.js("document.querySelector('[data-setting=\"stream.own.sound\"]').scrollIntoView()")
            shot("streaming-sound")
            tab.js(card.format("'High'") + ".click()")
            opus = tab.js("__snd.opus")
            tab.until(f"__snd.opus > {opus} + 10", 5, "Opus again")
            tab.js("webde.manager.active.send({ t: 'audio', on: false })")

        def kiosk():
            close_settings()
            tab.js(FAKE_KIOSK)
            open_settings()
            open_section("Displays & input")
            tab.until("document.querySelector('[data-setting=\"kiosk.touchpad.tap\"]')", 10, "the kiosk's touchpad settings")
            tab.js("document.querySelector('[data-setting=\"kiosk.touchpad.tap\"] button').click()")
            tab.until("window.__kioskPuts.length > 0", 5, "the change to be sent")
            check(tab.js("window.__kioskPuts.at(-1).touchpad.tap") is False, "tap to click turned off")
            search("refresh rate")
            check("kiosk.screens" in shown(), f"“refresh rate” finds the screens: {shown()}")
            search("")
            open_section("Keyboard shortcuts")
            tab.until("document.querySelector('[data-setting=\"kiosk.shortcuts\"]')", 10, "the kiosk's shortcuts")
            heads = tab.js("[...document.querySelectorAll('.settings-body h3')].map(h => h.textContent)")
            check(heads[:1] == ["Kiosk"], f"the kiosk's shortcuts under their own heading ({heads})")
            check(tab.js("!!document.querySelector('[data-setting=\"keys.shortcuts\"] .sc-list')"), "the list of every shortcut above them")
            shot("keyboard-shortcuts")

        icon = ".task-icon[aria-label^='foot']"

        def marks():
            return tab.js(f"document.querySelector({json.dumps(icon)})?.querySelectorAll('.task-mark').length ?? -1")

        def windows():
            return tab.js("document.querySelectorAll('.window').length")

        def tasks():
            close_settings()
            check(marks() == 0, "foot (pinned) is in the task manager, not running")
            tab.js(f"document.querySelector({json.dumps(icon)}).click()")
            tab.until(f"document.querySelector({json.dumps(icon)}).classList.contains('running')", 20, "foot to start from its icon")
            check(marks() == 1, f"one window marked ({marks()})")
            check(tab.js("document.querySelectorAll('.task-icon.running').length") == 1, "foot's window joins its pinned icon")
            x, y = center(icon)
            tab.call("Input.dispatchMouseEvent", type="mousePressed", x=x, y=y, button="middle", buttons=4, clickCount=1)
            tab.call("Input.dispatchMouseEvent", type="mouseReleased", x=x, y=y, button="middle", buttons=0, clickCount=1)
            tab.until(f"document.querySelector({json.dumps(icon)}).querySelectorAll('.task-mark').length === 2", 20, "a second window from a middle-click")
            check(windows() == 2, f"two windows ({windows()})")
            tab.mouse("mouseMoved", 640, 300)
            tab.mouse("mouseMoved", x, y)
            tab.until("document.querySelectorAll('.task-previews .task-preview').length === 2", 5, "both windows shown on hover")
            check(tab.js("document.querySelector('.task-previews').classList.contains('k-passive')"), "shown passively")
            check(not tab.js("document.querySelector('.task-previews').contains(document.activeElement)"), "the keyboard stays with the app")
            tab.until("document.querySelectorAll('.task-preview canvas:not([style*=none])').length === 2", 10, "stills of both windows")
            shot("previews")
            tab.mouse("mouseMoved", 640, 300)
            tab.until("!document.querySelector('.task-previews')", 5, "the previews to hide when the pointer leaves")
            tab.js(f"document.querySelector({json.dumps(icon)}).click()")
            tab.until("document.querySelector('.task-previews:not(.k-passive)')", 5, "a click to list the windows")
            tab.js("document.querySelector('.task-preview .k-wcard-close').click()")
            tab.until(f"document.querySelector({json.dumps(icon)}).querySelectorAll('.task-mark').length === 1", 10, "a preview's close button to close its window")
            tab.until("document.querySelectorAll('.task-preview').length === 1", 5, "the list to follow")
            tab.call("Input.dispatchKeyEvent", type="keyDown", key="Escape", code="Escape")
            tab.call("Input.dispatchKeyEvent", type="keyUp", key="Escape", code="Escape")
            tab.until("!document.querySelector('.task-previews')", 5, "Escape to hide the list")

        def pills():
            open_settings()
            open_section("Desktop & bars")
            tab.js("[...document.querySelectorAll('.set-bar button')].find(b => b.textContent === 'A button per window').click()")
            tab.until("document.querySelectorAll('.bar .tasks .task').length === 2", 5, "a button per window (foot and Settings)")
            check(tab.js("document.querySelectorAll('.bar .task-icons').length") == 0, "instead of the icons")
            shot("pills")
            tab.js("[...document.querySelectorAll('.set-bar button')].find(b => b.textContent === 'A button per window').click()")
            tab.until("document.querySelectorAll('.bar .task-icons').length === 1", 5, "the icons back")
            # The widgets' order: Alt with an arrow moves one, and dragging.
            labels = "[...document.querySelector('.set-bar .k-reorder').querySelectorAll('.k-reorder-label')].map(e => e.textContent)"
            before = tab.js(labels)
            tab.js("document.querySelector('.set-bar .k-reorder').focus()")
            press("ArrowDown", "ArrowDown", 40)
            press("ArrowDown", "ArrowDown", 40, modifiers=1)
            moved = tab.js(labels)
            check(moved == [before[1], before[0]] + before[2:], f"Alt+↓ moves the first one down: {moved}")
            check(tab.js("document.querySelector('.set-bar .k-sr').textContent") == f"{before[0]} moved to 2 of {len(before)}", "and says so")
            r = tab.js("(() => { const i = document.querySelectorAll('.set-bar .k-reorder-item'); const a = i[1].querySelector('.k-reorder-grip').getBoundingClientRect(), b = i[0].getBoundingClientRect(); return [a.x + a.width / 2, a.y + a.height / 2, b.y + 4]; })()")
            tab.call("Input.dispatchMouseEvent", type="mousePressed", x=r[0], y=r[1], button="left", clickCount=1)
            for k in range(1, 6):
                tab.call("Input.dispatchMouseEvent", type="mouseMoved", x=r[0], y=r[1] + (r[2] - r[1]) * k / 5, button="left", buttons=1)
                time.sleep(0.03)
            check(tab.js("!!document.querySelector('.set-bar .k-reorder-item.k-lifted')"), "a dragged widget lifts")
            tab.call("Input.dispatchMouseEvent", type="mouseReleased", x=r[0], y=r[2], button="left", clickCount=1)
            tab.until(f"JSON.stringify({labels}) === {json.dumps(json.dumps(before, separators=(',', ':')))}", 5, "dragging it back up")

        def press(key, code, vk, modifiers=0, up=True):
            tab.call("Input.dispatchKeyEvent", type="rawKeyDown", key=key, code=code, windowsVirtualKeyCode=vk, modifiers=modifiers)
            if up:
                tab.call("Input.dispatchKeyEvent", type="keyUp", key=key, code=code, windowsVirtualKeyCode=vk, modifiers=0)
            time.sleep(0.15)

        def chord(*keys):
            """Presses keys in turn as a keyboard does (each held: its modifier
            set on the next), then lets go backwards. keys: (key, code, vk)."""
            bits = {"Alt": 1, "Control": 2, "Meta": 4, "Shift": 8}
            mods = 0
            for k, code, vk in keys:
                mods |= bits.get(k, 0)
                tab.call("Input.dispatchKeyEvent", type="rawKeyDown", key=k, code=code, windowsVirtualKeyCode=vk, modifiers=mods)
            for k, code, vk in reversed(keys):
                mods &= ~bits.get(k, 0)
                tab.call("Input.dispatchKeyEvent", type="keyUp", key=k, code=code, windowsVirtualKeyCode=vk, modifiers=mods)
            time.sleep(0.15)

        CTRL, SHIFT, SUPER, ALT = ("Control", "ControlLeft", 17), ("Shift", "ShiftLeft", 16), ("Meta", "MetaLeft", 91), ("Alt", "AltLeft", 18)

        def launcher_open():
            return tab.js("!!document.querySelector('.app-menu')")

        def launcher():
            close_settings()
            press("F1", "F1", 112, modifiers=1)
            tab.until("document.querySelector('.app-menu .app-item')", 10, "Alt+F1 to open the launcher")
            check(tab.js("document.activeElement === document.querySelector('.app-menu input[type=search]')"), "its search has the keyboard")
            check(tab.js("document.querySelector('.launcher-cat.k-on')?.textContent") == "All apps", "All apps shown first")
            check(not tab.js("document.querySelector('.launcher-tiles')"), "no Frequent row before anything was started from it")
            press("Tab", "Tab", 9)
            check(tab.js("document.activeElement?.classList.contains('launcher-cat')"), "Tab goes to the categories")
            press("ArrowDown", "ArrowDown", 40)
            second = tab.js("document.querySelectorAll('.launcher-cat')[1].textContent")
            check(tab.js("document.querySelector('.launcher-cat.k-on')?.textContent") == second, f"the arrows pick a category ({second})")
            check(tab.js("document.querySelector('.launcher-heading')?.textContent") == second, "and its apps show")
            shot("launcher-category")
            tab.type("foot")
            check(tab.js("document.activeElement === document.querySelector('.app-menu input[type=search]')"), "typing goes back to the search")
            tab.until("document.querySelector('.app-menu input[type=search]').value === 'foot'", 5, "the search to get the letters")
            first = tab.js("document.querySelector('.launcher-apps [data-selected] b')?.textContent")
            check(first and first.lower().startswith("foot"), f"foot found first ({first})")
            before = windows()
            press("Enter", "Enter", 13)
            tab.until(f"document.querySelectorAll('.window').length === {before + 1}", 20, "Enter to start it")
            check(not launcher_open(), "the launcher closes")
            press("F1", "F1", 112, modifiers=1)
            tab.until("document.querySelector('.launcher-tiles .launcher-tile')", 10, "foot in the Frequent row")
            check(tab.js("document.querySelector('.launcher-tile')?.dataset.selected") == "true", "the Frequent row selected first")
            shot("launcher")
            press("ArrowDown", "ArrowDown", 40)
            check(tab.js("!!document.querySelector('.launcher-apps .app-item[data-selected]')"), "Down moves into the list")
            press("ArrowUp", "ArrowUp", 38)
            check(tab.js("!!document.querySelector('.launcher-tile[data-selected]')"), "Up goes back to the row")
            tab.type("settings")
            tab.until("document.querySelector('.launcher-apps [data-selected] b')?.textContent === 'Settings'", 5, "WebDE's Settings found first")
            press("Enter", "Enter", 13)
            tab.until("document.querySelector('.settings')", 15, "Enter to open Settings")
            close_settings()
            press("F1", "F1", 112, modifiers=1)
            tab.until("document.querySelector('.app-menu')", 10, "the launcher")
            tab.type("zzqqzz")
            tab.until("document.querySelector('.launcher-none')", 5, "the empty state")
            check(tab.js("document.querySelector('.launcher-apps [data-selected]')?.textContent.includes('Run')"), "offering to run it")
            shot("launcher-none")
            press("F1", "F1", 112, modifiers=1)
            tab.until("!document.querySelector('.app-menu')", 5, "Alt+F1 to close it")
            press("Meta", "MetaLeft", 91, modifiers=4)
            tab.until("document.querySelector('.app-menu')", 5, "Super to open it")
            press("Meta", "MetaLeft", 91, modifiers=4)
            tab.until("!document.querySelector('.app-menu')", 5, "Super to close it")

        def menu_labels():
            return tab.js("[...document.querySelectorAll('.k-menu-item .k-menu-label')].map(l => l.textContent)")

        def right_click(sel):
            tab.js(f"""(() => {{ const e = document.querySelector({json.dumps(sel)}), r = e.getBoundingClientRect();
              e.dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2}})); }})()""")

        def menus():
            # An app's own actions, in the launcher's menu and the task bar's.
            press("F1", "F1", 112, modifiers=1)
            tab.until("document.querySelector('.app-menu')", 10, "the launcher")
            tab.type("test actions")
            tab.until("document.querySelector('.launcher-apps [data-selected] b')?.textContent === 'Test actions'", 10, "the test app")
            right_click(".launcher-apps [data-selected]")
            tab.until("document.querySelector('.k-menu-item')", 5, "its menu")
            labels = menu_labels()
            check(labels[:2] == ["Open", "Write a note"], f"its own action after Open: {labels}")
            tab.js("[...document.querySelectorAll('.k-menu-item')].find(b => b.textContent === 'Write a note').click()")
            end = time.time() + 15
            while time.time() < end and not os.path.exists(f"{tmp}/action-ran"):
                time.sleep(0.2)
            check(os.path.exists(f"{tmp}/action-ran"), "the action ran in the session")
            check(not launcher_open(), "and the launcher closed")
            os.remove(f"{tmp}/action-ran")
            tab.js("webde.shell.update(c => { c.pinned.push({id: 't-act', name: 'Test actions', cmd: 'true', icon: ''}); return c; })")
            tab.until("document.querySelector('.task-icon[aria-label=\"Test actions\"]')", 5, "the app pinned")
            right_click('.task-icon[aria-label="Test actions"]')
            tab.until("document.querySelector('.k-menu-item')", 5, "the task's menu")
            labels = menu_labels()
            check("Write a note" in labels and "Unpin from the bar" in labels, f"the task's menu: {labels}")
            shot("task-menu")
            tab.js("[...document.querySelectorAll('.k-menu-item')].find(b => b.textContent === 'Unpin from the bar').click()")
            tab.until("!document.querySelector('.task-icon[aria-label=\"Test actions\"]')", 5, "it unpinned")
            # The desktop's menu, and a title bar's.
            right_click(".desktop-bg")
            tab.until("document.querySelector('.k-menu-item')", 5, "the desktop's menu")
            check("Change wallpaper…" in menu_labels(), f"the desktop's menu: {menu_labels()}")
            press("Escape", "Escape", 27)
            tab.until("!document.querySelector('.k-menu-item')", 5, "Escape to close it")
            right_click(".window .k-titlebar")
            tab.until("document.querySelector('.k-menu-item')", 5, "a title bar's menu")
            labels = menu_labels()
            check(all(x in labels for x in ("Minimize", "Close")), f"a title bar's menu: {labels}")
            press("Escape", "Escape", 27)
            tab.until("!document.querySelector('.k-menu-item')", 5, "Escape to close it")

        def snap():
            wid = tab.js("(() => { const s = webde.manager.active; const w = [...s.wins.values()].find(w => w.kind === 'toplevel' && !w.minimized && w.ssd && !w.maximized); s.focus(w.id); return w.id; })()")
            win = f"webde.manager.active.wins.get({wid})"
            before = tab.js(f"(() => {{ const w = {win}; return [w.x, w.y, w.geo.w, w.geo.h]; }})()")
            W, H = tab.js("(() => { const a = webde.manager.active.workArea; return [a.w, a.h]; })()")

            def drag_to(x, y, release=True):
                time.sleep(0.3)
                sx, sy = tab.js(f"(() => {{ const r = document.querySelector('.window[data-id=\"{wid}\"] .k-titlebar-title').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }})()")
                tab.call("Input.dispatchMouseEvent", type="mousePressed", x=sx, y=sy, button="left", buttons=1, clickCount=1)
                for k in range(1, 9):
                    tab.call("Input.dispatchMouseEvent", type="mouseMoved", x=sx + (x - sx) * k / 8, y=sy + (y - sy) * k / 8, button="left", buttons=1)
                    time.sleep(0.03)
                if release:
                    tab.call("Input.dispatchMouseEvent", type="mouseReleased", x=x, y=y, button="left", buttons=0, clickCount=1)

            # A side: an outline of the half first, then the half.
            drag_to(1, H / 2, release=False)
            tab.until("document.querySelector('.snap-preview')", 3, "the outline while dragging to the left edge")
            r = tab.js("(() => { const r = document.querySelector('.snap-preview').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()")
            time.sleep(0.2)
            r = tab.js("(() => { const r = document.querySelector('.snap-preview').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()")
            check(r[0] == 0 and r[1] == 0 and abs(r[2] - W // 2) <= 1 and abs(r[3] - H) <= 1, f"the outline is the left half: {r}")
            shot("snap-preview")
            tab.call("Input.dispatchMouseEvent", type="mouseReleased", x=1, y=H / 2, button="left", buttons=0, clickCount=1)
            tab.until(f"{win}.tiled === 'left' && !document.querySelector('.snap-preview')", 3, "letting go to snap it")
            tab.until(f"Math.abs({win}.geo.w - {W // 2}) <= 2", 10, "the app to take half the screen")
            # Dragged away, it gets its own size back.
            drag_to(W / 2, H / 3)
            tab.until(f"!{win}.tiled && {win}.geo.w === {before[2]} && {win}.geo.h === {before[3]}", 10, f"its own size back ({before[2]}×{before[3]})")
            # The top maximizes; a corner takes a quarter.
            drag_to(W / 2, 1)
            tab.until(f"{win}.maximized", 3, "the top edge to maximize it")
            drag_to(W - 1, 1)
            tab.until(f"{win}.tiled === 'top-right' && !{win}.maximized", 3, "a corner to snap it to a quarter")
            tab.until(f"Math.abs({win}.geo.w - {W - W // 2}) <= 2 && Math.abs({win}.geo.h + 32 - {H // 2}) <= 34", 10, "the app to take the quarter")
            # From the window menu, and with Super and an arrow.
            right_click(f'.window[data-id="{wid}"] .k-titlebar')
            tab.until("document.querySelector('.k-menu-item')", 5, "the window menu")
            check("Left half" in menu_labels() and "Own size again" in menu_labels(), f"snapping in the window menu: {menu_labels()}")
            tab.js("[...document.querySelectorAll('.k-menu-item')].find(b => b.textContent === 'Own size again').click()")
            tab.until(f"!{win}.tiled && {win}.geo.w === {before[2]}", 10, "its own size from the menu")
            press("ArrowRight", "ArrowRight", 39, modifiers=4)
            tab.until(f"{win}.tiled === 'right'", 3, "Super+Right to snap it right")
            press("ArrowRight", "ArrowRight", 39, modifiers=4)
            tab.until(f"!{win}.tiled", 3, "again to undo it")
            # Off in Settings: no outline, no snapping.
            tab.js("webde.shell.update(c => { c.theme.snap = false; return c; })")
            drag_to(1, H / 2)
            time.sleep(0.3)
            check(tab.js(f"!{win}.tiled && !document.querySelector('.snap-preview')"), "snapping off")
            tab.js("webde.shell.update(c => { delete c.theme.snap; return c; })")
            tab.js(f"(() => {{ const w = {win}; w.x = {before[0]}; w.y = {before[1]}; webde.manager.active.layout(w); }})()")

        def overview():
            cards = "[...document.querySelectorAll('.overview .k-wcard')]"
            tab.js("webde.manager.active.focus(null)")
            press("w", "KeyW", 87, modifiers=4)
            tab.until("document.querySelector('.overview .k-wcard')", 10, "Super+W to show all windows")
            n = tab.js("webde.manager.active.appWindows.length")
            tab.until(f"{cards}.length === {n}", 5, f"a card for each of the {n} windows")
            check(tab.js("document.activeElement === document.querySelector('.overview input[type=search]')"), "its search has the keyboard")
            time.sleep(0.4)  # its opening animation
            # Side by side, on screen, none bigger than its window.
            boxes = tab.js(f"{cards}.map(c => {{ const r = c.getBoundingClientRect(); return [r.x, r.y, r.right, r.bottom]; }})")
            overlap = any(a[0] < b[2] - 1 and b[0] < a[2] - 1 and a[1] < b[3] - 1 and b[1] < a[3] - 1 for i, a in enumerate(boxes) for b in boxes[i + 1:])
            check(not overlap, f"the cards don't overlap: {boxes}")
            check(all(b[0] >= 0 and b[1] >= 0 and b[2] <= 1280 and b[3] <= 760 for b in boxes), f"and are on screen: {boxes}")
            big = tab.js(f"{cards}.some(c => {{ const w = webde.manager.active.wins.get(+c.closest('.overview-item').dataset.id); return w?.geo && c.querySelector('.k-wcard-still').clientWidth > w.geo.w + 1; }})")
            check(not big, "none bigger than its window")
            shot("overview")
            # Typing finds windows; Escape clears, then closes.
            tab.type("zzqq")
            tab.until("document.querySelector('.overview-empty')?.textContent.includes('zzqq')", 5, "no window matching")
            press("Escape", "Escape", 27)
            tab.until(f"{cards}.length === {n}", 5, "Escape to clear the search")
            # The arrows pick a window, Enter brings it forward.
            first = tab.js("+document.querySelector('.overview .k-wcard.k-active').closest('.overview-item').dataset.id")
            press("ArrowRight", "ArrowRight", 39)
            second = tab.js("+document.querySelector('.overview .k-wcard.k-active').closest('.overview-item').dataset.id")
            check(second != first, "Right picks the next window")
            press("Enter", "Enter", 13)
            tab.until(f"!document.querySelector('.overview') && webde.manager.active.focusedId === {second}", 5, "Enter to bring it forward and close")
            # From the desktop's menu; a click on the empty space closes it.
            right_click(".desktop-bg")
            tab.until("document.querySelector('.k-menu-item')", 5, "the desktop's menu")
            tab.js("[...document.querySelectorAll('.k-menu-item')].find(b => b.textContent.startsWith('Show all windows')).click()")
            tab.until("document.querySelector('.overview .k-wcard')", 5, "the overview from the desktop's menu")
            tab.call("Input.dispatchMouseEvent", type="mousePressed", x=4, y=700, button="left", buttons=1, clickCount=1)
            tab.call("Input.dispatchMouseEvent", type="mouseReleased", x=4, y=700, button="left", buttons=0, clickCount=1)
            tab.until("!document.querySelector('.overview')", 5, "a click on the empty space to close it")

        def desks():
            S = "webde.manager.active"
            check(tab.js("!document.querySelector('.bar .desks')"), "no pager while there's one desktop")
            ids = tab.js(f"{S}.deskWindows.filter(w => w.kind === 'toplevel').map(w => w.id)")
            check(len(ids) >= 2, f"two app windows to work with: {ids}")
            a, b = ids[0], ids[1]
            # The overview's strip: a window dragged onto + (with the mouse,
            # as a person would) goes to a new desktop.
            press("w", "KeyW", 87, modifiers=4)
            tab.until("document.querySelectorAll('.ov-desks .ov-desk').length === 2", 10, "a desktop and + in the overview")
            r = tab.js(f"""(() => {{ const a = document.querySelector('.overview-item[data-id="{b}"] .k-wcard-main').getBoundingClientRect(),
              b = document.querySelector('.ov-desk.add .ov-desk-pic').getBoundingClientRect();
              return [a.x + a.width / 2, a.y + a.height / 2, b.x + b.width / 2, b.y + b.height / 2]; }})()""")
            tab.call("Input.dispatchMouseEvent", type="mousePressed", x=r[0], y=r[1], button="left", buttons=1, clickCount=1)
            for k in range(1, 11):
                tab.call("Input.dispatchMouseEvent", type="mouseMoved", x=r[0] + (r[2] - r[0]) * k / 10, y=r[1] + (r[3] - r[1]) * k / 10, button="left", buttons=1)
                time.sleep(0.03)
            tab.call("Input.dispatchMouseEvent", type="mouseReleased", x=r[2], y=r[3], button="left", buttons=0, clickCount=1)
            tab.until(f"{S}.desks.count === 2 && {S}.wins.get({b}).desk === 1 && !document.querySelector('.overview-item[data-id=\"{b}\"]')",
                      5, "a window dragged onto + to go to a new Desktop 2")
            tab.until("document.querySelectorAll('.ov-desks .ov-desk').length === 3", 5, "Desktop 2 in the strip")
            check(tab.js("document.activeElement?.closest('.overview-search') !== null"), "the keys back in the search after the drop")
            tab.until("document.querySelectorAll('.bar .desks .desk-btn').length === 2", 5, "the pager in the bar, with two")
            tab.until("document.querySelectorAll('.ov-desk')[1].querySelectorAll('.ov-desk-win').length === 1", 5, "and show in its picture")
            shot("overview-desks")
            press("Escape", "Escape", 27)
            tab.until("!document.querySelector('.overview')", 5, "Escape to close the overview")
            check(tab.js(f"document.querySelector('.window[data-id=\"{b}\"]').classList.contains('off-desk')"), "the moved window hidden here")
            tab.until(f"{S}.wins.get({b}).hiddenSent === true", 5, "and the host told nobody sees it")
            check(tab.js(f"!document.querySelector('.task-icon') || ![...document.querySelectorAll('.task-icon')].some(t => t.getAttribute('aria-label')?.includes('{b}'))"), "the task bar shows this desktop's")
            # The window menu moves one too; Ctrl+Super+Right goes there.
            right_click(f'.window[data-id="{a}"] .k-titlebar')
            tab.until("document.querySelector('.k-menu-item')", 5, "the window menu")
            tab.js("[...document.querySelectorAll('.k-menu-item')].find(b => b.textContent.startsWith('Move to desktop')).click()")
            tab.until("[...document.querySelectorAll('.k-menu-item')].some(b => b.textContent === 'Desktop 2')", 5, "its desktops")
            tab.js("[...document.querySelectorAll('.k-menu-item')].find(b => b.textContent === 'Desktop 2').click()")
            tab.until(f"{S}.wins.get({a}).desk === 1", 5, "the menu to move it")
            press("ArrowRight", "ArrowRight", 39, modifiers=6)
            tab.until(f"{S}.desks.current === 1 && [{a}, {b}].includes({S}.focusedId)", 5, "Ctrl+Super+Right to go to Desktop 2, its front window focused")
            check(tab.js(f"!document.querySelector('.window[data-id=\"{a}\"]').classList.contains('off-desk')"), "its windows shown")
            shot("desks")
            # The pager: a click goes back.
            tab.js("document.querySelectorAll('.bar .desk-btn')[0].click()")
            tab.until(f"{S}.desks.current === 0", 5, "the pager's 1 to go back")
            # Kept by the session: a reload shows them as they were.
            tab.call("Page.reload")
            tab.until("document.querySelector('.bar .quick-btn .k-dot-ok')", 30, "the desktop again")
            tab.until(f"{S}.desks.count === 2 && {S}.wins.get({a})?.desk === 1 && {S}.wins.get({b})?.desk === 1", 10, "the desktops after a reload")
            # Removing Desktop 2 brings its windows back here.
            tab.js("document.querySelectorAll('.bar .desk-btn')[1].dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: 600, clientY: 770}))")
            tab.until("document.querySelector('.k-menu-item')", 5, "a desktop's menu")
            tab.js("[...document.querySelectorAll('.k-menu-item')].find(b => b.textContent.startsWith('Remove Desktop 2')).click()")
            tab.until(f"{S}.desks.count === 1 && {S}.wins.get({a}).desk === 0 && {S}.wins.get({b}).desk === 0", 5, "its windows back on Desktop 1")
            tab.until("!document.querySelector('.bar .desks')", 5, "the pager gone again")
            check(tab.js(f"!document.querySelector('.window[data-id=\"{a}\"]').classList.contains('off-desk')"), "the windows shown")

        def attached():
            S = "webde.manager.active"
            apps = os.path.join(smoke.ROOT, "tests/apps/protocols.py")
            def find(title):
                return f"[...{S}.wins.values()].find(w => w.title === '{title}')"
            def ctl(what, cmd):
                with open(f"{tmp}/{what}/ctl", "w") as f:
                    f.write(cmd + "\n")
            def mouse(kind, x, y, held):
                tab.call("Input.dispatchMouseEvent", type=kind, x=x, y=y, button="left", buttons=1 if held else 0, clickCount=0 if kind == "mouseMoved" else 1)
            # Dialogs of other apps' windows (xdg-foreign) stay above them.
            tab.js(f"{S}.spawn({json.dumps(f'python3 {apps} {tmp}/windows windows')})")
            tab.until(f"{find('protocols windows')}?.geo && {find('protocols dialog')}?.geo", 15, "two windows")
            ctl("windows", "join")
            tab.until(f"{find('protocols dialog')}.parent === {find('protocols windows')}.id", 5, "one to become the other's dialog")
            tab.js(f"{S}.focus({find('protocols windows')}.id)")
            check(tab.js(f"{find('protocols dialog')}.z > {find('protocols windows')}.z"), "a dialog stays above its window when that comes forward")
            check(tab.js(f"!{S}.deskWindows.some(w => w.title === 'protocols dialog')"), "and has no place of its own in the task bar")
            # A window's own icon, and the app's again.
            img = f"[...document.querySelectorAll('.bar img')].find(i => i.src === {find('protocols windows')}.icon)"
            ctl("windows", "icon")
            tab.until(f"{img}?.naturalWidth === 128", 5, "its own icon in the task bar")
            shot("attached")
            ctl("windows", "noicon")
            tab.until(f"!{find('protocols windows')}.icon", 5, "no icon of its own any more")
            tab.js(f"{S}.spawn('pkill -f {tmp}/windows')")
            tab.until(f"!{find('protocols windows')}", 5, "them to close")
            # A browser's tab pulled out of its window (xdg-toplevel-drag).
            tab.js(f"{S}.spawn({json.dumps(f'python3 {apps} {tmp}/tab tab')})")
            tab.until(f"{find('protocols main')}?.geo", 15, "a window to pull a tab from")
            x, y = center(f".window[data-id=\"{tab.js(find('protocols main') + '.id')}\"] .hit")
            mouse("mouseMoved", x, y, False)
            mouse("mousePressed", x, y, True)
            ctl("tab", "pull")
            tab.until(f"{find('protocols tab')}?.carried", 5, "the tab as a window, going with the pointer")
            mouse("mouseMoved", x + 40, y + 30, True)
            at = tab.js(f"(() => {{ const w = {find('protocols tab')}, r = document.querySelector(`.window[data-id=\"${{w.id}}\"] .content`).getBoundingClientRect(); return [r.x, r.y]; }})()")
            check(abs(at[0] - (x + 20)) <= 1 and abs(at[1] - (y + 20)) <= 1, f"held where the app said: {at}, pointer {x + 40}, {y + 30}")
            check(tab.js(f"document.elementFromPoint({x + 40}, {y + 30}).closest('.window')?.dataset.id === String({find('protocols main')}.id)"), "the pointer reaches what's below it")
            mouse("mouseMoved", 2, 400, True)
            tab.until("document.querySelector('.snap-preview')", 5, "where it would snap")
            shot("pulled")
            mouse("mouseReleased", 2, 400, False)
            tab.until(f"{find('protocols tab')}.tiled === 'left' && !{find('protocols tab')}.carried && !document.querySelector('.snap-preview')", 5, "it to snap to the left half")
            tab.js(f"{S}.spawn('pkill -f {tmp}/tab')")
            tab.until(f"!{find('protocols main')}", 5, "it to close")
            # An app that remembers its window (xdg-session-management):
            # opened again, it's where it was, in front.
            named = f"{S}.spawn({json.dumps(f'python3 {apps} {tmp}/named named-launch')})"
            tab.js(named)
            tab.until(f"{find('protocols named')}?.geo", 15, "a window its app names")
            tab.js(f"(() => {{ const w = {find('protocols named')}; w.x = 333; w.y = 211; {S}.layout(w); }})()")
            time.sleep(1)  # (the page tells the host in batches)
            tab.js(f"{S}.spawn('pkill -f {tmp}/named')")
            tab.until(f"!{find('protocols named')}", 5, "it to close")
            tab.js(named)
            tab.until(f"{find('protocols named')}?.geo", 15, "it again")
            check(tab.js(f"(() => {{ const w = {find('protocols named')}; return [w.x, w.y, w.id === {S}.focusedId]; }})()") == [333, 211, True], "where it was, in front")
            tab.js(f"{S}.spawn('pkill -f {tmp}/named')")
            tab.until(f"!{find('protocols named')}", 5, "it to close")

        def pens():
            S = "webde.manager.active"
            apps = os.path.join(smoke.ROOT, "tests/apps/protocols.py")
            win = f"[...{S}.wins.values()].find(w => w.title === 'protocols input')"
            def log():
                with open(f"{tmp}/input/log") as f:
                    return f.read().split("\n")[:-1]
            def got(want, what):
                end = time.time() + 5
                while not any(x.startswith(want) for x in log()) and time.time() < end:
                    time.sleep(0.05)
                check(any(x.startswith(want) for x in log()), f"{what}: no {want!r} in {log()[-12:]}")
            def mouse(kind, x, y, **more):
                tab.call("Input.dispatchMouseEvent", type=kind, x=x, y=y, **more)
            tab.js(f"{S}.spawn({json.dumps(f'python3 {apps} {tmp}/input input')})")
            tab.until(f"{win}?.geo", 15, "its window")
            x, y = center(f".window[data-id=\"{tab.js(win + '.id')}\"] .hit")
            mouse("mouseMoved", x, y)
            got("pointer enter", "the mouse over it")
            # A touchpad pinch, as Chromium gives it (Ctrl+wheel, Ctrl not held).
            for _ in range(3):
                mouse("mouseWheel", x, y, deltaX=0, deltaY=-10.5, modifiers=2)
            got("pinch scale=1.4", "a pinch")
            got("pinch end cancelled=0", "its end")
            # A pen's stroke.
            pen = {"pointerType": "pen", "tiltX": 25, "tiltY": -5, "twist": 40}
            mouse("mouseMoved", x, y, **pen)
            mouse("mousePressed", x, y, button="left", buttons=1, clickCount=1, force=0.25, **pen)
            mouse("mouseMoved", x + 20, y + 10, button="left", buttons=1, force=0.75, **pen)
            mouse("mouseReleased", x + 20, y + 10, button="left", buttons=0, clickCount=1, **pen)
            for want, what in (("in pen", "the pen over it"), ("tilt 25.0,-5.0", "its tilt"), ("turn 40.0", "its turn"), ("down", "its tip down"),
                               ("pressure 16384", "its pressure"), ("pressure 49151", "harder"), ("up", "its tip up")):
                got(want, what)
            check(not [l for l in log() if l.startswith("pointer button")], "no clicks of a mouse")
            mouse("mouseMoved", x, 2, **pen)
            got("out", "the pen gone to the bar")
            tab.js(f"{S}.spawn('pkill -f {tmp}/input')")
            tab.until(f"!{win}", 5, "it to close")

        def game():
            S = "webde.manager.active"
            apps = os.path.join(smoke.ROOT, "tests/apps/protocols.py")
            def find(title):
                return f"[...{S}.wins.values()].find(w => w.title === '{title}')"
            def front():
                return tab.js(f"({S}.deskWindows.filter(w => !w.minimized).sort((a, b) => b.z - a.z)[0] || {{}}).title + ', keyboard: ' + {S}.wins.get({S}.focusedId)?.title")
            def mouse(kind, x, y, **more):
                tab.call("Input.dispatchMouseEvent", type=kind, x=x, y=y, **more)
            def locked(asks=False):
                # Browsers capture the mouse only on a click.
                mouse("mouseMoved", 640, 400)
                if asks:
                    tab.until(f"{S}.softLock", 5, "the game to want the mouse")
                for kind in ("mousePressed", "mouseReleased"):
                    mouse(kind, 640, 400, button="left", buttons=1 if kind == "mousePressed" else 0, clickCount=1)
                tab.until("document.pointerLockElement", 5, "the game to hold the mouse")
                time.sleep(0.3)
                with open(f"{tmp}/game/log") as f:
                    said = f.read().split("\n")
                check(said[-3:-1] == ["button 0x110 1", "button 0x110 0"], f"and to get the click that gave it the mouse: {said[-5:-1]}")
            tab.js(f"{S}.spawn({json.dumps(f'python3 {apps} {tmp}/game game')})")
            tab.until(f"{find('protocols game')}?.geo?.w === innerWidth", 15, "a game filling the screen, with no bars")
            locked(asks=True)
            # A window that opens comes in front of it, and stays there.
            tab.js(f"{S}.spawn({json.dumps(f'python3 {apps} {tmp}/over named-launch')})")
            tab.until(f"{find('protocols named')}?.geo", 15, "a window opened over the game")
            time.sleep(1)
            shot("over-game")
            check(front() == "protocols named, keyboard: protocols named", f"the new window is in front of the game: {front()}")
            check(tab.js("!document.pointerLockElement"), "and the game let go of the mouse")
            check(tab.js(f"!!document.querySelector('.bar') && {find('protocols game')}.geo.h === innerHeight"), "and kept its size, with the bars back")
            # The game doesn't take the mouse as it passes over it.
            mouse("mouseMoved", 1200, 700)
            time.sleep(0.5)
            check(tab.js(f"!document.pointerLockElement && !{S}.lockWin"), "nor takes it back from behind")
            # Back to the game, then all windows over it.
            tab.js(f"{S}.focus({find('protocols game')}.id)")
            time.sleep(0.5)
            locked()
            press("w", "KeyW", 87, modifiers=4)
            tab.until("document.querySelectorAll('.overview .k-wcard').length >= 2", 5, "Super+W to show all windows over the game")
            time.sleep(1)
            shot("overview-game")
            check(tab.js("!!document.elementFromPoint(640, 400)?.closest('.overview')"), "on top of it")
            check(tab.js("!document.pointerLockElement"), "with the mouse free to pick one")
            x, y = center(f".overview-item[data-id=\"{tab.js(find('protocols named') + '.id')}\"] .k-wcard-still")
            for kind in ("mousePressed", "mouseReleased"):
                mouse(kind, x, y, button="left", buttons=1 if kind == "mousePressed" else 0, clickCount=1)
            time.sleep(1)
            check(front() == "protocols named, keyboard: protocols named", f"the one picked is in front: {front()}")
            # A zoomed page isn't a whole number of pixels: windows cover all
            # of it, and the game has one size, bars or not (800.6 is 800 to
            # innerHeight and 801 to clientHeight).
            page = "document.documentElement.style"
            tab.js(f"{page}.width = '1279.4px'; {page}.height = '800.6px'; {S}.maximize({find('protocols named')}, true); 0")
            # (What the page asks for: these apps draw one size only.)
            def asked(title):
                return f"(({{ w, h }}) => w + 'x' + h)({find(title)}.sizeOverride || {{}})"
            size = asked("protocols game")
            tab.until(f"{size} === '1280x801'", 5, "the game to fill a page of 1279.4 by 800.6 from behind the bars")
            uncovered = f"""(() => {{
              const d = {S}.desktop.getBoundingClientRect(), w = {find('protocols named')}, c = w.surface.canvas.getBoundingClientRect();
              return [d.right - c.left - w.sizeOverride.w, d.bottom - c.top - w.sizeOverride.h];
            }})()"""
            tab.until(f"{uncovered}.every(v => v < 0.02)", 5, "a maximized window to reach the desktop's edges")
            tab.js(f"window.__sizes = new Set(); window.__watch = setInterval(() => __sizes.add({size}), 10); {S}.focus({find('protocols game')}.id)")
            time.sleep(1)
            sizes = tab.js("clearInterval(__watch), !document.querySelector('.bar')?.offsetParent + ': ' + [...__sizes]")
            check(sizes.endswith(": 1280x801"), f"and the game to keep its size in front: {sizes}")
            tab.js(f"{page}.width = {page}.height = ''; 0")
            for what in ("over", "game"):
                tab.js(f"{S}.spawn('pkill -f {tmp}/{what}')")
            tab.until(f"!{find('protocols game')}", 5, "them to close")

        # The Keyboard shortcuts page: its rows, the add menu, the editor.
        SC = '[data-setting="keys.shortcuts"]'

        def sc_rows():
            return tab.js(f"""[...document.querySelectorAll('{SC} .sc-row')].map(r => [
              r.querySelector('.sc-keys').innerText.replace(/\\s+/g, ' ').trim(), r.querySelector('.sc-title').textContent,
              r.querySelector('.sc-kind').textContent, r.querySelector('.sc-row-note')?.textContent || ''])""")

        def click_text(scope, text):
            ok = tab.js(f"""(() => {{ const b = [...document.querySelectorAll({json.dumps(scope)})].find(b => b.textContent.trim() === {json.dumps(text)});
              if (b) b.click(); return !!b; }})()""")
            check(ok, f"a “{text}” button")

        def add_shortcut(kind):
            click_text(f"{SC} button", "Add a shortcut")
            tab.until("document.querySelector('.sc-add .k-menu-item')", 5, "the kinds of shortcut")
            check(tab.js("[...document.querySelectorAll('.sc-add .k-menu-item')].find(b => b.textContent.startsWith('App’s own')).disabled"),
                  "apps’ own listed, but not to add here")
            overlap = tab.js("""(() => { const r = [...document.querySelectorAll('.sc-add .k-menu-item')].map(b => b.getBoundingClientRect());
              return r.some((x, i) => i && x.top < r[i - 1].bottom - 0.5) || [...document.querySelectorAll('.sc-add .k-menu-item')]
                .some(b => b.scrollHeight > b.clientHeight + 1); })()""")
            check(not overlap, "the kinds' descriptions fit their items")
            shot("shortcut-add")
            tab.js(f"[...document.querySelectorAll('.sc-add .k-menu-item')].find(b => b.querySelector('.k-menu-label').textContent === {json.dumps(kind)}).click()")
            tab.until("document.querySelector('.sc-editor')", 5, f"the {kind} editor")

        def record(i, *keys):
            """Clicks the editor's i-th KeyField and presses `keys` (press() args)."""
            tab.js(f"document.querySelectorAll('.sc-editor .k-keyfield')[{i}].focus()")
            tab.js(f"document.querySelectorAll('.sc-editor .k-keyfield')[{i}].click()")
            press(*keys)

        def pick(i, value):
            tab.js(f"""(() => {{ const sel = document.querySelectorAll('.sc-editor select')[{i}];
              Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, {json.dumps(value)});
              sel.dispatchEvent(new Event('change', {{bubbles: true}})); }})()""")
            time.sleep(0.2)

        def type_in(sel, text):
            tab.js(f"""(() => {{ const i = document.querySelector({json.dumps(sel)});
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, {json.dumps(text)});
              i.dispatchEvent(new Event('input', {{bubbles: true}})); }})()""")
            time.sleep(0.2)

        def stored():
            return json.loads(tab.js("localStorage.getItem('webde.shortcuts') || 'null'"))

        def shortcuts_():
            # Settings → Keyboard shortcuts lists the defaults; one is added
            # by pressing its keys, and works on the window in front; a
            # sequence runs its steps in turn.
            tab.js("webde.manager.active.spawn('foot')") if not tab.js("[...webde.manager.active.wins.values()].some(w => w.kind === 'toplevel')") else None
            tab.until("[...webde.manager.active.wins.values()].some(w => w.kind === 'toplevel')", 20, "an app's window")
            tab.js("webde.openSettings('shortcuts', 'keys.shortcuts')")
            tab.until(f"document.querySelectorAll('{SC} .sc-row').length === 10", 15, "the ten default shortcuts")
            rows = sc_rows()
            check([r[0] for r in rows][:4] == ["Super", "Alt F1", "Alt `", "Alt Tab"], f"Super, Alt+F1, Alt+` and Alt+Tab ({rows})")
            check([r[1] for r in rows][4:] == ["Snap the window to the left half", "Snap the window to the right half", "Maximize or restore the window", "Show all windows",
                                                "Go to the desktop on the left", "Go to the desktop on the right"],
                  f"then Super and the arrows, Super+W, Ctrl+Super and the arrows ({rows})")
            check([r[2] for r in rows] == ["Shell"] * 10, "all the shell's")
            check("usually keep" in rows[3][3], "Alt+Tab marked as kept by browsers")
            check(not tab.js(f"document.querySelector('{SC} .sc-warning')"), "no warning while apps can ask for shortcuts")
            tab.js("webde.manager.active.appShortcutsProblem = 'dbus_off'; webde.manager.active.changed()")
            tab.until(f"document.querySelector('{SC} .sc-warning')?.textContent.includes('Session D-Bus is off')", 5, "a warning when they can't, saying why")
            tab.js("webde.manager.active.appShortcutsProblem = null; webde.manager.active.changed()")
            tab.until(f"!document.querySelector('{SC} .sc-warning')", 5, "the warning gone")
            add_shortcut("Shell action")
            check(tab.js("document.querySelector('.sc-editor .k-dialog-actions .k-btn-primary').disabled"), "nothing to add without keys")
            # Every modifier at once, pressed in turn.
            record_chord = lambda *k: (tab.js("document.querySelectorAll('.sc-editor .k-keyfield')[0].focus()"),
                                       tab.js("document.querySelectorAll('.sc-editor .k-keyfield')[0].click()"), chord(*k))
            record_chord(CTRL, SHIFT, SUPER, ("r", "KeyR", 82))
            got = tab.js("document.querySelector('.sc-editor .k-keyfield').innerText.replace(/\\s+/g, ' ').trim()")
            check(got == "Ctrl Shift Super R", f"Ctrl+Shift+Super+R recorded ({got})")
            record(0, "m", "KeyM", 77, 1)
            tab.until("document.querySelector('.sc-editor .k-keyfield').innerText.replace(/\\s+/g, ' ').trim() === 'Alt M'", 5, "Alt+M recorded")
            check(not launcher_open(), "recording keys runs no shortcut")
            pick(0, "minimize")
            click_text(".sc-editor button", "Add")
            tab.until("!document.querySelector('.sc-editor')", 5, "the editor to close")
            check(stored()[10] == {"keys": "Alt+KeyM", "action": "minimize"}, f"Alt+M to minimize, kept ({stored()})")
            check(sc_rows()[10][:3] == ["Alt M", "Minimize the window", "Shell"], f"in the list ({sc_rows()[10]})")
            # A sequence: wait, then minimize.
            add_shortcut("Sequence")
            record(0, "n", "KeyN", 78, 1)
            type_in(".sc-editor input[aria-label=Name]", "Wait, then minimize")
            click_text(".sc-editor .sc-add-step button", "Wait")
            type_in(".sc-editor .sc-seconds input", "1")
            click_text(".sc-editor .sc-add-step button", "Shell action")
            pick(0, "minimize")
            tab.until("document.querySelectorAll('.sc-editor .sc-step').length === 2", 5, "two steps")
            tab.js("document.querySelector('.sc-editor [aria-label=\"Move down\"]').click()")
            time.sleep(0.2)
            tab.js("document.querySelector('.sc-editor [aria-label=\"Move down\"]').click()")
            time.sleep(0.2)
            shot("shortcut-sequence")
            click_text(".sc-editor button", "Add")
            tab.until("!document.querySelector('.sc-editor')", 5, "the editor to close")
            seq = stored()[11]
            check(seq == {"keys": "Alt+KeyN", "action": "sequence", "name": "Wait, then minimize", "steps": [{"action": "wait", "ms": 1000}, {"action": "minimize"}]},
                  f"the sequence kept, its steps in order ({seq})")
            check(sc_rows()[11][1:3] == ["Wait, then minimize", "Sequence"] and sc_rows()[11][0] == "Alt N", f"in the list ({sc_rows()[11]})")
            # Send keys: running apps first in its app list.
            add_shortcut("Send keys to an app")
            opts = tab.js("[...document.querySelector('.sc-editor select').options].map(o => o.textContent)")
            check(opts[0] == "Choose an app" and opts[1].endswith("(running)"), f"running apps first ({opts[:3]})")
            shot("shortcut-send")
            click_text(".sc-editor button", "Cancel")
            tab.until("!document.querySelector('.sc-editor')", 5, "the editor to close")
            # The filter chips.
            click_text(f"{SC} .sc-filters button", "Sequences1")
            tab.until(f"document.querySelectorAll('{SC} .sc-row').length === 1", 5, "only the sequence")
            click_text(f"{SC} .sc-filters button", "All12")
            tab.until(f"document.querySelectorAll('{SC} .sc-row').length === 12", 5, "all of them again")
            shot("shortcuts")
            close_settings()
            wid = tab.js("[...webde.manager.active.wins.values()].find(w => w.kind === 'toplevel').id")
            tab.js(f"webde.manager.active.focus({wid})")
            press("m", "KeyM", 77, modifiers=1)
            tab.until(f"webde.manager.active.wins.get({wid}).minimized", 5, "Alt+M to minimize the window in front")
            tab.js(f"webde.manager.active.minimize(webde.manager.active.wins.get({wid}), false); webde.manager.active.focus({wid})")
            tab.until(f"!webde.manager.active.wins.get({wid}).minimized", 5, "the window back")
            tab.js("localStorage.setItem('webde.shortcuts', JSON.stringify([...JSON.parse(localStorage.getItem('webde.shortcuts')), {keys: 'Ctrl+Alt+Shift+Super+KeyR', action: 'minimize'}]))")
            chord(CTRL, ALT, SHIFT, SUPER, ("r", "KeyR", 82))
            tab.until(f"webde.manager.active.wins.get({wid}).minimized", 5, "Ctrl+Alt+Shift+Super+R to work too")
            tab.js("localStorage.setItem('webde.shortcuts', JSON.stringify(JSON.parse(localStorage.getItem('webde.shortcuts')).filter(b => b.keys !== 'Ctrl+Alt+Shift+Super+KeyR')))")
            tab.js(f"webde.manager.active.minimize(webde.manager.active.wins.get({wid}), false); webde.manager.active.focus({wid})")
            tab.until(f"!webde.manager.active.wins.get({wid}).minimized", 5, "the window back")
            press("n", "KeyN", 78, modifiers=1)
            check(not tab.js(f"webde.manager.active.wins.get({wid}).minimized"), "the sequence waits first")
            tab.until(f"webde.manager.active.wins.get({wid}).minimized", 5, "then minimizes")
            tab.js(f"webde.manager.active.minimize(webde.manager.active.wins.get({wid}), false)")
            # A multibind: both shortcuts on its keys run, and its notification shows.
            before = tab.js("localStorage.getItem('webde.shortcuts')")
            ran = f"{tmp}/multi-ran"
            tab.js(f"""localStorage.setItem('webde.shortcuts', JSON.stringify([...JSON.parse(localStorage.getItem('webde.shortcuts')),
              {{keys: 'Alt+KeyJ', action: 'minimize'}}, {{keys: 'Alt+KeyJ', action: 'command', command: {json.dumps('touch ' + ran)}}}]))""")
            tab.js("webde.openSettings('shortcuts', 'keys.shortcuts')")
            tab.until(f"document.querySelectorAll('{SC} .sc-row').length === 14", 15, "the two shortcuts on Alt+J")
            check("only the first" in sc_rows()[13][3], f"without a multibind, only the first works ({sc_rows()[13][3]})")
            add_shortcut("Multibind")
            record(0, "j", "KeyJ", 74, 1)
            tab.until("document.querySelectorAll('.sc-editor .sc-members li').length === 2", 5, "what it runs, listed")
            members = tab.js("[...document.querySelectorAll('.sc-editor .sc-members li')].map(l => l.textContent)")
            check(members == ["Minimize the window", f"Run touch {ran}"], f"both shortcuts on its keys ({members})")
            type_in(".sc-editor input[aria-label=Name]", "Both")
            type_in(".sc-editor input[aria-label=Notification]", "Both ran")
            shot("shortcut-multibind")
            click_text(".sc-editor button", "Add")
            tab.until("!document.querySelector('.sc-editor')", 5, "the editor to close")
            rows = sc_rows()
            check(all("Runs with the multibind “Both”" in r[3] for r in rows[12:14]), f"each marked as running with it ({rows[12:14]})")
            check(rows[14][1:3] == ["Both", "Multibind"] and rows[14][3] == "", f"the multibind, with no warning ({rows[14]})")
            close_settings()
            tab.js(f"webde.manager.active.focus({wid})")
            press("j", "KeyJ", 74, modifiers=1)
            tab.until(f"webde.manager.active.wins.get({wid}).minimized", 5, "Alt+J to minimize")
            deadline = time.time() + 10
            while time.time() < deadline and not os.path.exists(ran):
                time.sleep(0.2)
            check(os.path.exists(ran), "and to run the command too")
            tab.until("[...document.querySelectorAll('.k-toast')].some(t => t.textContent.includes('Both ran'))", 5, "its notification")
            # A sequence runs it, with a notification of its own.
            os.remove(ran)
            tab.js(f"webde.manager.active.minimize(webde.manager.active.wins.get({wid}), false); webde.manager.active.focus({wid})")
            tab.until(f"!webde.manager.active.wins.get({wid}).minimized", 5, "the window back")
            mid = [b for b in stored() if b["action"] == "multi"][0]["id"]
            tab.js(f"""localStorage.setItem('webde.shortcuts', JSON.stringify([...JSON.parse(localStorage.getItem('webde.shortcuts')),
              {{keys: 'Alt+KeyU', action: 'sequence', notify: 'Sequence ran', steps: [{{action: 'multi', ref: {json.dumps(mid)}}}]}}]))""")
            press("u", "KeyU", 85, modifiers=1)
            tab.until(f"webde.manager.active.wins.get({wid}).minimized", 5, "a sequence's multibind step to minimize")
            tab.until("[...document.querySelectorAll('.k-toast')].some(t => t.textContent.includes('Sequence ran'))", 5, "the sequence's notification")
            deadline = time.time() + 10
            while time.time() < deadline and not os.path.exists(ran):
                time.sleep(0.2)
            check(os.path.exists(ran), "and the command")
            tab.js(f"webde.manager.active.minimize(webde.manager.active.wins.get({wid}), false)")
            tab.js(f"localStorage.setItem('webde.shortcuts', {json.dumps(before)})")
            # Changed, then deleted, in its editor.
            tab.js("webde.openSettings('shortcuts', 'keys.shortcuts')")
            tab.until(f"document.querySelectorAll('{SC} .sc-row').length === 12", 15, "the list")
            tab.js(f"document.querySelectorAll('{SC} .sc-row')[11].click()")
            tab.until("document.querySelector('.sc-editor')", 5, "its editor")
            click_text(".sc-editor button", "Delete")
            tab.until(f"document.querySelectorAll('{SC} .sc-row').length === 11", 5, "the sequence gone")
            click_text(f"{SC} button", "Back to the default shortcuts")
            tab.until("localStorage.getItem('webde.shortcuts') === null", 5, "the defaults back")
            close_settings()
            tab.js(f"webde.manager.active.focus({wid})")
            press("m", "KeyM", 77, modifiers=1)
            time.sleep(0.3)
            check(not tab.js(f"webde.manager.active.wins.get({wid}).minimized"), "Alt+M reaches the app again")

        def switcher():
            # Alt+Tab: the windows, most recent first, the one before the
            # front one picked; Tab moves, letting go of Alt switches.
            S = "webde.manager.active"
            tops = f"[...{S}.wins.values()].filter(w => w.kind === 'toplevel' && !w.parent)"
            while tab.js(f"{tops}.length") < 3:
                n = tab.js(f"{tops}.length")
                tab.js(f"{S}.spawn('foot')")
                tab.until(f"{tops}.length > {n}", 20, "another foot window")
            ids = tab.js(f"{tops}.map(w => w.id)")[:3]
            for i in ids:
                tab.js(f"{S}.focus({i})")
            a, b, c = ids
            def alt(down):
                tab.call("Input.dispatchKeyEvent", type="rawKeyDown" if down else "keyUp", key="Alt", code="AltLeft", windowsVirtualKeyCode=18, modifiers=1 if down else 0)
            def held(key, code, vk, mods=1):
                tab.call("Input.dispatchKeyEvent", type="rawKeyDown", key=key, code=code, windowsVirtualKeyCode=vk, modifiers=mods)
                tab.call("Input.dispatchKeyEvent", type="keyUp", key=key, code=code, windowsVirtualKeyCode=vk, modifiers=mods)
            def tab_():
                held("Tab", "Tab", 9)
            picked = "[...document.querySelectorAll('.switcher [role=option]')].findIndex(o => o.getAttribute('aria-selected') === 'true')"
            focused = lambda: tab.js(f"{S}.focusedId")
            # A quick Alt+Tab switches without showing anything.
            tab.js("window.__seen = false; new MutationObserver(() => { if (document.querySelector('.switcher')) window.__seen = true; }).observe(document.body, {childList: true, subtree: true})")
            alt(True); tab_(); alt(False)
            tab.until(f"{S}.focusedId === {b}", 5, "a quick Alt+Tab to switch to the window before")
            check(not tab.js("window.__seen"), "without showing the switcher")
            # Held: the cards. Now B, C, A; C picked.
            tab.js(f"{S}.minimize({S}.wins.get({a}), true)")
            alt(True); tab_()
            tab.until("document.querySelector('.switcher')", 5, "the switcher, while Alt is held")
            check(tab.js("document.querySelectorAll('.switcher [role=option]').length") == 3, "a card per window")
            check(tab.js(picked) == 1, "the window before picked")
            tab_()
            check(tab.js(picked) == 2, "Tab moves on")
            check(tab.js("document.querySelectorAll('.switcher .k-wcard')[2].classList.contains('k-minimized') && document.querySelector('.switcher .k-wcard-tag')?.textContent === 'Minimized'"), "the minimized window says so")
            check("minimized" in tab.js("document.querySelector('.switcher-app').textContent"), "and so does the line under the cards")
            shot("switcher")
            held("Tab", "Tab", 9, mods=9)
            check(tab.js(picked) == 1, "Shift+Tab goes back")
            tab_()
            alt(False)
            tab.until(f"{S}.focusedId === {a} && !{S}.wins.get({a}).minimized", 5, "letting go of Alt to switch, bringing the minimized window back")
            check(not tab.js("document.querySelector('.switcher')"), "the switcher gone")
            # Esc stays.
            alt(True); tab_()
            tab.until("document.querySelector('.switcher')", 5, "the switcher again")
            held("Escape", "Escape", 27)
            tab.until("!document.querySelector('.switcher')", 5, "Esc to close it")
            alt(False)
            time.sleep(0.2)
            check(focused() == a, "staying on the same window")
            # Alt+` too; Q closes the picked window.
            alt(True); held("`", "Backquote", 192)
            tab.until("document.querySelector('.switcher')", 5, "Alt+` to open it")
            gone = tab.js(f"[...document.querySelectorAll('.switcher [role=option]')][{picked}].title")
            held("q", "KeyQ", 81)
            tab.until("document.querySelectorAll('.switcher [role=option]').length === 2", 10, "Q to close the picked window")
            check(tab.js(picked) >= 0, "another window picked")
            alt(False)
            tab.until("!document.querySelector('.switcher')", 5, "letting go to close it")
            check(tab.js(f"{tops}.length") == 2, f"one window closed ({gone})")

        def appkeys():
            # The portal takes app ids of installed apps only: foot's.
            app = "foot"
            S = "webde.manager.active"
            script = os.path.join(smoke.ROOT, "tests/apps/shortcut_app.py")

            def start(log):
                open(log, "w").close()
                tab.js(f"{S}.spawn({json.dumps(f'python3 {script} {app} {log}')})")

            def read(log):
                with open(log) as f:
                    return f.read().splitlines()

            def wait_line(log, prefix, what, t=15):
                deadline = time.time() + t
                while time.time() < deadline:
                    hit = [x for x in read(log) if x.startswith(prefix)]
                    if hit:
                        return hit[-1]
                    if any(x.startswith("error") for x in read(log)):
                        break
                    time.sleep(0.1)
                raise Failed(f"{what}: the app's log says {read(log)}")

            def stop(log):
                subprocess.run(["pkill", "-f", log], check=False)

            def key(kind, key, code, vk, mods):
                tab.call("Input.dispatchKeyEvent", type=kind, key=key, code=code, windowsVirtualKeyCode=vk, modifiers=mods)

            def ctrl_alt(down):
                if down:
                    key("rawKeyDown", "Control", "ControlLeft", 17, 2)
                    key("rawKeyDown", "Alt", "AltLeft", 18, 3)
                else:
                    key("keyUp", "Alt", "AltLeft", 18, 2)
                    key("keyUp", "Control", "ControlLeft", 17, 0)

            log = f"{tmp}/shortcuts1.log"
            start(log)
            deadline = time.time() + 20
            while time.time() < deadline and not tab.js("!!document.querySelector('.app-shortcuts-dialog')"):
                if any(x.startswith("error") for x in read(log)):
                    break
                time.sleep(0.2)
            errors = [x for x in read(log) if x.startswith("error")]
            if errors and ("ServiceUnknown" in errors[0] or "UnknownMethod" in errors[0] or "UnknownInterface" in errors[0]):
                print(f"  (skipped: no xdg-desktop-portal with GlobalShortcuts here: {errors[0]})", flush=True)
                return
            check(not errors, f"the app reaches the portal ({errors})")
            tab.until("document.querySelector('.app-shortcuts-dialog')", 5, "the page asking which keys")
            rows = tab.js("[...document.querySelectorAll('.app-shortcuts-dialog .app-shortcut')].map(r => [r.querySelector('.app-shortcut-what').textContent, r.querySelector('.k-keyfield').innerText.replace(/\\s+/g, ' ').trim()])")
            check(rows == [["Push to talk", "Ctrl Alt T"], ["Mute the microphone", "Ctrl Alt M"]], f"its shortcuts with the keys it suggests ({rows})")
            shot("app-shortcuts")
            # No keys for "mute"; allow.
            tab.js("document.querySelectorAll('.app-shortcuts-dialog .k-keyfield')[1].focus()")
            tab.js("document.querySelectorAll('.app-shortcuts-dialog .k-keyfield')[1].click()")
            press("Backspace", "Backspace", 8)
            tab.until("document.querySelectorAll('.app-shortcuts-dialog .k-keyfield')[1].innerText.trim() === 'None'", 5, "mute cleared")
            tab.js("[...document.querySelectorAll('.app-shortcuts-dialog button')].find(b => b.textContent === 'Allow').click()")
            tab.until("!document.querySelector('.app-shortcuts-dialog')", 5, "the dialog to close")
            line = wait_line(log, "bound", "the app to get its keys")
            check(line == "bound talk=Ctrl+Alt+T mute=", f"talk on Ctrl+Alt+T, mute on none ({line})")
            # Push to talk: down, then up.
            tab.until(f"{S}.appShortcuts.some(a => a.app === {json.dumps(app)} && a.shortcuts.some(x => x.id === 'talk' && x.active))", 5, "the page to know the keys")
            ctrl_alt(True)
            key("rawKeyDown", "t", "KeyT", 84, 3)
            wait_line(log, "activated talk", "Ctrl+Alt+T to reach the app")
            check(not any(x.startswith("deactivated") for x in read(log)), "still held")
            key("keyUp", "t", "KeyT", 84, 3)
            wait_line(log, "deactivated talk", "letting go to reach the app")
            ctrl_alt(False)
            # Settings changes them; the app hears.
            check(tab.js("document.querySelector('.app-shortcuts-dialog h2, .k-dialog h2')") is None, "no dialog left")
            tab.js("webde.openSettings('shortcuts', 'keys.shortcuts')")
            tab.until(f"[...document.querySelectorAll('{SC} .sc-row')].filter(r => r.querySelector('.sc-kind').textContent === 'App’s own').length === 2", 15, "the app's shortcuts in Settings")
            own = [r for r in sc_rows() if r[2] == "App’s own"]
            check([r[:2] for r in own] == [["Ctrl Alt T", "Push to talk"], ["None", "Mute the microphone"]], f"with their keys ({own})")
            check("Foot asked for this" in tab.js(f"[...document.querySelectorAll('{SC} .sc-row')].find(r => r.textContent.includes('Push to talk')).textContent"), "saying which app asked")
            # Keys sent to the same app go under its heading too.
            add_shortcut("Send keys to an app")
            record(0, "k", "KeyK", 75, 3)
            record(1, "l", "KeyL", 76, 2)
            tab.js("""(() => { const sel = document.querySelector('.sc-editor select');
              const o = [...sel.options].find(o => o.textContent.startsWith('Foot'));
              Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, o.value);
              sel.dispatchEvent(new Event('change', {bubbles: true})); })()""")
            time.sleep(0.2)
            click_text(".sc-editor button", "Add")
            tab.until("!document.querySelector('.sc-editor')", 5, "the editor to close")
            groups = tab.js(f"""[...document.querySelectorAll('{SC} .sc-group')].map(g => [g.querySelector('.k-group-title')?.textContent,
              [...g.querySelectorAll('.sc-row .sc-title')].map(t => t.textContent)])""")
            check([g[0] for g in groups] == ["WebDE", "Foot"], f"WebDE's, then the app's ({groups})")
            check(groups[1][1] == ["Keys to Foot", "Push to talk", "Mute the microphone"], f"the app's own and the keys sent to it together ({groups[1][1]})")
            shot("shortcuts-by-app")
            tab.js(f"[...document.querySelectorAll('{SC} .sc-row')].find(r => r.textContent.includes('Keys to Foot')).click()")
            tab.until("document.querySelector('.sc-editor')", 5, "its editor")
            click_text(".sc-editor button", "Delete")
            tab.until(f"![...document.querySelectorAll('{SC} .sc-row')].some(r => r.textContent.includes('Keys to Foot'))", 5, "it gone")
            click_text(f"{SC} .sc-filters button", "Apps’ own2")
            tab.until(f"document.querySelectorAll('{SC} .sc-row').length === 2", 5, "only apps' own")
            tab.js(f"document.querySelectorAll('{SC} .sc-row')[0].click()")
            tab.until("document.querySelector('.sc-editor')", 5, "its editor")
            tab.js("document.querySelector('.sc-editor .k-keyfield').focus()")
            tab.js("document.querySelector('.sc-editor .k-keyfield').click()")
            ctrl_alt(True)
            key("rawKeyDown", "y", "KeyY", 89, 3)
            key("keyUp", "y", "KeyY", 89, 3)
            ctrl_alt(False)
            time.sleep(0.2)
            click_text(".sc-editor button", "Save")
            line = wait_line(log, "changed", "the app to hear of new keys")
            check(line == "changed talk=Ctrl+Alt+Y mute=", f"talk now on Ctrl+Alt+Y ({line})")
            shot("app-shortcuts-settings")
            close_settings()
            # A multibind on the app's keys: the shell's action runs too, and
            # the app still gets press and release.
            def wait_count(line, n, what):
                deadline = time.time() + 10
                while time.time() < deadline and read(log).count(line) < n:
                    time.sleep(0.1)
                check(read(log).count(line) >= n, f"{what} ({read(log)[-4:]})")
            before = tab.js("localStorage.getItem('webde.shortcuts')")
            tab.js("""localStorage.setItem('webde.shortcuts', JSON.stringify([...JSON.parse(localStorage.getItem('webde.shortcuts') || 'null') ?? [
              {keys: 'Super', action: 'apps'}, {keys: 'Alt+F1', action: 'apps'}, {keys: 'Alt+Backquote', action: 'switch'}, {keys: 'Alt+Tab', action: 'switch'}],
              {keys: 'Ctrl+Alt+KeyY', action: 'minimize'}, {keys: 'Ctrl+Alt+KeyY', action: 'multi', id: 'm1'}]))""")
            wid = tab.js(f"[...{S}.wins.values()].find(w => w.kind === 'toplevel').id")
            tab.js(f"{S}.focus({wid})")
            n_on, n_off = read(log).count("activated talk"), read(log).count("deactivated talk")
            ctrl_alt(True)
            key("rawKeyDown", "y", "KeyY", 89, 3)
            wait_count("activated talk", n_on + 1, "a multibind to press the app's shortcut")
            tab.until(f"{S}.wins.get({wid}).minimized", 5, "and to run the shell's action on the same keys")
            check(read(log).count("deactivated talk") == n_off, "the app's shortcut held while the keys are")
            key("keyUp", "y", "KeyY", 89, 3)
            wait_count("deactivated talk", n_off + 1, "let go with them")
            ctrl_alt(False)
            tab.js(f"{S}.minimize({S}.wins.get({wid}), false)")
            tab.js(f"(v => v === null ? localStorage.removeItem('webde.shortcuts') : localStorage.setItem('webde.shortcuts', v))({json.dumps(before)})")
            stop(log)
            # Known: bound at once, nobody asked.
            tab.js("window.__asked = false; new MutationObserver(() => { if (document.querySelector('.app-shortcuts-dialog')) window.__asked = true; }).observe(document.body, {childList: true, subtree: true})")
            log = f"{tmp}/shortcuts2.log"
            start(log)
            line = wait_line(log, "bound", "the app to start again", 20)
            check(line == "bound talk=Ctrl+Alt+Y mute=", f"its keys from before ({line})")
            check(not tab.js("window.__asked"), "without asking")
            # Forget: it would ask again.
            tab.js("webde.openSettings('shortcuts', 'keys.shortcuts')")
            tab.until(f"[...document.querySelectorAll('{SC} .sc-row')].some(r => r.textContent.includes('Push to talk'))", 15, "the app in Settings")
            tab.js(f"[...document.querySelectorAll('{SC} .sc-row')].find(r => r.textContent.includes('Push to talk')).click()")
            tab.until("document.querySelector('.sc-editor')", 5, "its editor")
            click_text(".sc-editor button", "Forget Foot’s shortcuts")
            tab.until(f"![...document.querySelectorAll('{SC} .sc-row')].some(r => r.textContent.includes('Push to talk'))", 5, "Forget to take it away")
            line = wait_line(log, "changed", "the app to hear its keys went")
            check(line == "changed talk= mute=", f"no keys left ({line})")
            close_settings()
            stop(log)

        def frames():
            order = tab.js("[...document.querySelector('.window .k-titlebar.k-left .k-wbtns').children].map(b => b.classList[1])")
            check(order == ["k-close", "k-max", "k-min"], f"buttons on the left: close, maximize, minimize ({order})")
            check(not tab.js("document.querySelector('.window .k-wbtns.k-circles')"), "as icons (the default style)")
            check(tab.js("document.querySelector('.window .k-titlebar').lastElementChild.classList.contains('k-wicon')"), "the icon on the right")
            tab.js("""document.querySelector('.window .k-titlebar .k-titlebar-title').dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, clientX: 400, clientY: 80}))""")
            tab.until("document.querySelector('.k-context-menu')", 5, "the title bar's menu")
            check(tab.js("document.querySelectorAll('.k-context-menu .k-menu-item svg').length") >= 4, "its items have icons")
            check(tab.js("document.querySelector('.k-context-menu').contains(document.activeElement)"), "the menu has the keyboard")
            first = tab.js("document.activeElement.textContent")
            press("ArrowDown", "ArrowDown", 40)
            check(tab.js("document.activeElement.textContent") != first, "the arrows move through it")
            shot("window-menu")
            press("Escape", "Escape", 27)
            tab.until("!document.querySelector('.k-context-menu')", 5, "Escape to close it")
            x, y = center(".window .k-wbtn.k-min")
            before = tab.js("document.querySelectorAll('.window.minimized').length")
            tab.mouse("mousePressed", x, y, 1)
            tab.mouse("mouseReleased", x, y)
            tab.until(f"document.querySelectorAll('.window.minimized').length === {before + 1}", 5, "Minimize")
            check(not tab.js("document.activeElement?.classList.contains('k-wbtn')"), "the button didn't take the keyboard")

        def session_name():
            return tab.js("document.querySelector('.sessions-btn span')?.textContent")

        def dialogs():
            was = session_name()
            for cancel in (True, False):
                tab.js("if (!document.querySelector('.sessions-menu')) document.querySelector('.sessions-btn').click()")
                tab.until("document.querySelector('.session-row')", 5, "the sessions")
                tab.js("document.querySelector('.session-row').dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, clientX: 900, clientY: 600}))")
                tab.until("document.querySelector('.k-context-menu')", 5, "the session's menu")
                tab.js("[...document.querySelectorAll('.k-context-menu .k-menu-item')].find(b => b.textContent.startsWith('Rename')).click()")
                tab.until("document.querySelector('.k-dialog input')", 5, "the rename dialog")
                check(tab.js("document.activeElement === document.querySelector('.k-dialog input')"), "its field has the keyboard")
                v = tab.js("document.querySelector('.k-dialog input').value"); check(v == was, f"with the name in it ({v!r}, {was!r})")
                if cancel:
                    shot("dialog")
                    press("Escape", "Escape", 27)
                    tab.until("!document.querySelector('.k-dialog')", 5, "Escape to cancel")
                    continue
                tab.js("""(() => { const i = document.querySelector('.k-dialog input');
                  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Renamed');
                  i.dispatchEvent(new Event('input', {bubbles: true})); })()""")
                tab.type("\n")
                tab.until("!document.querySelector('.k-dialog')", 5, "Enter to rename")
            tab.until("document.querySelector('.sessions-btn span')?.textContent === 'Renamed'", 10, "the session renamed")
            tab.js("if (document.querySelector('.sessions-menu')) document.querySelector('.sessions-btn').click()")
            tab.until("!document.querySelector('.sessions-menu')", 5, "the sessions to close")

        def notify():
            def send(summary, body, timeout):
                cmd = ("gdbus call --session --dest org.freedesktop.Notifications --object-path /org/freedesktop/Notifications "
                       f"--method org.freedesktop.Notifications.Notify Test 0 '' {summary} '{body}' "
                       f"'[\"default\", \"Open\", \"reply\", \"Reply\"]' '{{}}' 'int32 {timeout}'")
                tab.js(f"webde.manager.active.spawn({json.dumps(cmd)})")
            titles = "[...document.querySelectorAll('.notifications .k-notification-title')].map(t => t.textContent)"
            listed = "[...document.querySelectorAll('.notice-list .k-notification-title')].map(t => t.textContent)"
            # One that stays until dismissed; dismissed, it's gone for good.
            send("Hello", "A test notification", 0)
            tab.until(f"{titles}.includes('Hello')", 15, "the notification")
            check(tab.js("[...document.querySelectorAll('.k-notification-actions button')].map(b => b.textContent)") == ["Reply"], "with its action")
            shot("notification")
            tab.js("document.querySelector('.k-notification-close').click()")
            tab.until("!document.querySelector('.k-notification')", 5, "Dismiss to take it away")
            check(tab.js("webde.manager.active.notificationList.length") == 0, "and out of the list")
            # One the app leaves to us: it pops up, goes away by itself, and
            # waits in the clock's menu (a dot on the clock).
            send("Later", "Read this later", -1)
            tab.until(f"{titles}.includes('Later')", 15, "the second notification")
            tab.until("!document.querySelector('.notifications')", 12, "it to go away by itself")
            check(tab.js("!!document.querySelector('.bar .clock .clock-dot')"), "a dot on the clock")
            tab.js("document.querySelector('.bar .clock').click()")
            tab.until(f"JSON.stringify({listed}) === '[\"Later\"]'", 5, "it in the clock's menu")
            check(tab.js("document.querySelector('.notice-list .k-notification-head').innerText").endswith("Now"), "with when it came")
            shot("notification-list")
            # The list outlives the page (the session keeps it).
            tab.call("Page.reload")
            tab.until("document.querySelector('.bar .quick-btn .k-dot-ok')", 30, "the desktop again")
            tab.until("document.querySelector('.bar .clock .clock-dot')", 5, "the dot after a reload")
            tab.js("document.querySelector('.bar .clock').click()")
            tab.until(f"JSON.stringify({listed}) === '[\"Later\"]'", 5, "the list after a reload")
            # Do not disturb: new ones go straight to the list.
            tab.js("document.querySelector('.notice-list-quiet [role=switch]').click()")
            send("Quiet", "No pop-up", -1)
            tab.until(f"{listed}.includes('Quiet')", 15, "the quiet one in the list")
            check(not tab.js("document.querySelector('.notifications')"), "without popping up")
            # Clear all empties it.
            tab.js("[...document.querySelectorAll('.notice-list-head button')].find(b => b.textContent === 'Clear all').click()")
            tab.until("document.querySelector('.notice-list .k-empty')", 5, "Clear all to empty the list")
            check(tab.js("!document.querySelector('.bar .clock .clock-dot')"), "and the dot to go")
            tab.js("document.querySelector('.notice-list-quiet [role=switch]').click()")
            check(tab.js("localStorage.getItem('webde.quiet')") is None, "Do not disturb off again")
            tab.js("document.querySelector('.bar .clock').click()")
            tab.until("!document.querySelector('.notice-list')", 5, "the menu to close")
            if args.shots:
                # The crash screen, faked (for the screenshot only).
                tab.js("(() => { const s = webde.manager.active; window.__was = [s.crash, s.status]; s.crash = {name: 'x', reason: 'The compositor stopped (signal 11).'}; s.status = 'ended'; s.changed(); })()")
                time.sleep(0.3)
                shot("crash")
                tab.js("(() => { const s = webde.manager.active; [s.crash, s.status] = window.__was; s.changed(); })()")
                tab.until("!document.querySelector('.k-message')", 5, "the faked crash screen gone")

        def files():
            root = f"{tmp}/files"
            for d in ("Projects/alpha", "Projects/beta/Photos 2024"):
                os.makedirs(f"{root}/{d}")
            for f in ("Projects/alpha/notes.txt", "photo.png", "readme.md"):
                open(f"{root}/{f}", "w").close()
            with open(f"{tmp}/pick.sh", "w") as f:
                f.write("gdbus call --session --timeout 120 --dest org.freedesktop.impl.portal.desktop.webde "
                        "--object-path /org/freedesktop/portal/desktop --method org.freedesktop.impl.portal.FileChooser.OpenFile "
                        f"/org/freedesktop/portal/desktop/request/1_1/t1 test '' 'Pick a file' \"{{'current_folder': <@ay {list(root.encode()) + [0]}>}}\" "
                        f"> {tmp}/picked.txt\n")
            tab.js(f"webde.manager.active.spawn({json.dumps(f'sh {tmp}/pick.sh')})")
            tab.until("document.querySelector('.file-dialog')", 15, "the file dialog")
            tab.until("document.querySelectorAll('.file-dialog .fd-entry').length === 3", 15, "the file dialog with the folder")
            names = tab.js("[...document.querySelectorAll('.fd-entry .fd-name > span')].map(e => e.textContent)")
            check(names == ["Projects", "photo.png", "readme.md"], f"folders first: {names}")
            check(tab.js("document.activeElement === document.querySelector('.fd-list')"), "the list has the keyboard")
            press("ArrowDown", "ArrowDown", 40)
            check(tab.js("document.querySelector('.fd-entry.selected .fd-name > span')?.textContent") == "Projects", "the arrows select")
            tab.type("photos")
            tab.until("document.querySelector('.fd-search input')?.value === 'photos'", 5, "typing to search")
            tab.until("document.querySelector('.fd-entry .fd-name small')", 10, "a folder found below")
            found = tab.js("[...document.querySelectorAll('.fd-entry')].map(e => e.innerText.split('\\n').slice(0, 2).join(' | '))")
            check(found == ["Photos 2024 | in Projects/beta"], f"found: {found}")
            shot("file-search")
            tab.js("document.querySelector('.fd-entry').dispatchEvent(new MouseEvent('dblclick', {bubbles: true}))")
            path = "document.querySelector('.fd-path input').value"
            tab.until(f"{path}.endsWith('/Photos 2024/')", 5, "the folder found opened")
            check(tab.js("document.querySelector('.fd-search input').value") == "", "and the search cleared")
            tab.js("document.querySelector('.fd-list').focus()")
            press("Backspace", "Backspace", 8)
            tab.until(f"{path}.endsWith('/beta/')", 5, "Backspace to go up")

            # The path: typed, it lists the folders that match.
            def type_path(text):
                tab.js(f"""(() => {{ const i = document.querySelector('.fd-path input'); i.focus();
                  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, {json.dumps(text)});
                  i.dispatchEvent(new Event('input', {{bubbles: true}})); }})()""")
                time.sleep(0.2)
            options = "[...document.querySelectorAll('.fd-path .k-combobox-option')].map(o => o.textContent)"
            type_path(f"{root}/Pro")
            tab.until(f"JSON.stringify({options}) === '[\"Projects/\"]'", 5, "the folder that matches")
            press("Tab", "Tab", 9)
            check(tab.js(path) == f"{root}/Projects/", f"Tab completes: {tab.js(path)!r}")
            tab.until(f"JSON.stringify({options}) === '[\"alpha/\",\"beta/\"]'", 5, "the folders inside")
            type_path(f"{root}/Projects/b")
            tab.until(f"{options}.length === 1", 5, "one left")
            press("/", "Slash", 191)
            check(tab.js(path) == f"{root}/Projects/beta/", f"/ goes into it: {tab.js(path)!r}")
            tab.until(f"{options}[0] === 'Photos 2024/'", 5, "its folders")
            shot("file-path")
            press("Escape", "Escape", 27)
            check(tab.js("!!document.querySelector('.file-dialog') && !document.querySelector('.fd-path .k-combobox-list')"), "Escape closes the list, not the dialog")
            type_path(root)
            press("Enter", "Enter", 13)
            tab.until("document.querySelectorAll('.file-dialog .fd-entry').length === 3", 5, "back in the first folder")
            check(tab.js("document.activeElement === document.querySelector('.fd-list')"), "and the list has the keyboard")
            tab.js("[...document.querySelectorAll('.fd-entry')].find(e => e.innerText.startsWith('photo.png')).click()")
            shot("file-dialog")
            tab.js("[...document.querySelectorAll('.fd-actions button')].find(b => b.textContent === 'Open').click()")
            tab.until("!document.querySelector('.file-dialog')", 5, "the dialog to close")
            deadline = time.time() + 10
            while time.time() < deadline and not os.path.getsize(f"{tmp}/picked.txt"):
                time.sleep(0.2)
            with open(f"{tmp}/picked.txt") as f:
                out = f.read()
            check("photo.png" in out, f"the app got the file: {out!r}")

        def context_menu(sel, item):
            tab.js(f"""(() => {{ const e = [...document.querySelectorAll({json.dumps(sel)})].at(-1), r = e.getBoundingClientRect();
              e.dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, clientX: r.x + 8, clientY: r.y + 8}})); }})()""")
            tab.until("document.querySelector('.k-context-menu')", 5, f"the menu of {sel}")
            tab.js(f"[...document.querySelectorAll('.k-context-menu .k-menu-item')].find(b => b.textContent.startsWith({json.dumps(item)})).click()")
            tab.until("!document.querySelector('.k-context-menu')", 5, "the menu to close")

        def widgets():
            def count(kind):
                return tab.js(f"document.querySelectorAll('.desk-widget.kind-{kind}').length")
            had = {k: count(k) for k in ("clock", "note")}
            for kind, item in (("clock", "Add clock"), ("note", "Add note")):
                context_menu(".desktop-bg", item)
                tab.until(f"document.querySelectorAll('.desk-widget.kind-{kind}').length === {had[kind] + 1}", 5, f"a {kind} widget added")
            check(tab.js("/\\d:\\d\\d/.test(document.querySelector('.big-clock').textContent)"), "the clock shows the time")
            shot("widgets")
            for kind in ("clock", "note"):
                context_menu(f".desk-widget.kind-{kind}", "Remove widget")
                tab.until(f"document.querySelectorAll('.desk-widget.kind-{kind}').length === {had[kind]}", 5, f"the {kind} widget removed")
            # The bar's clock opens the month, today marked; PageDown goes to
            # the next month, and "Back to this month" back.
            tab.js("document.querySelector('.bar .clock').click()")
            tab.until("document.querySelector('.calendar-popover .k-calendar-day.k-today')", 5, "the calendar, today marked")
            month = tab.js("document.querySelector('.k-calendar-month').textContent")
            tab.js("document.querySelector('.k-calendar-day.k-today').focus()")
            press("PageDown", "PageDown", 34)
            tab.until(f"document.querySelector('.k-calendar-month').textContent !== {json.dumps(month)}", 5, "PageDown to show the next month")
            check(tab.js("document.activeElement?.classList.contains('k-calendar-day')"), "a day keeps the keyboard")
            tab.js("document.querySelector('.k-calendar-back').click()")
            tab.until(f"document.querySelector('.k-calendar-month').textContent === {json.dumps(month)}", 5, "back to this month")
            press("Escape", "Escape", 27)
            tab.until("!document.querySelector('.calendar-popover')", 5, "Escape to close it")

        def monitor():
            # A test app of two processes, ended one at a time from the monitor.
            mark = "^sleep 7341"
            def gone(m):
                return subprocess.run(["pgrep", "-f", m], capture_output=True).returncode != 0

            def wait(m, what):
                deadline = time.time() + 10
                while not gone(m):
                    if time.time() > deadline:
                        raise Failed(f"timed out waiting for {what}")
                    time.sleep(0.2)
            tab.js("webde.manager.active.spawn(\"sh -c 'sleep 7341 & sleep 7342; true'\")")
            tab.js("document.querySelector('.menu-btn').click()")
            tab.until("document.querySelector('.app-menu input[type=search]')", 10, "the launcher")
            tab.type("monitor")
            tab.until("[...document.querySelectorAll('.app-menu .app-item')].some(b => b.innerText.includes('System monitor'))", 5, "the monitor found")
            tab.js("[...document.querySelectorAll('.app-menu .app-item')].find(b => b.innerText.includes('System monitor')).click()")
            tab.until("document.querySelector('.sysmon .mon-processes tbody tr[data-key]')", 20, "the processes")
            groups = tab.js("[...document.querySelectorAll('.mon-processes .k-table-group')].map(g => g.innerText)")
            check(any(g.startswith("WebDE") for g in groups), f"WebDE's own processes in a group ({groups})")
            # A group folds from its heading.
            tab.js("[...document.querySelectorAll('.mon-processes .k-table-group-toggle')].find(b => b.innerText.startsWith('WebDE')).click()")
            tab.until("[...document.querySelectorAll('.mon-processes .k-table-group-toggle')].find(b => b.innerText.startsWith('WebDE')).getAttribute('aria-expanded') === 'false'", 5, "WebDE's group folded")
            tab.js("[...document.querySelectorAll('.mon-processes .k-table-group-toggle')].find(b => b.innerText.startsWith('WebDE')).click()")
            shot("monitor")
            # One process of the app: found by its command line, ended with Delete.
            tab.js("document.querySelector('.mon-search input').focus()")
            tab.type("7341")
            sel = "[...document.querySelectorAll('.mon-processes tr[data-key^=\"p:\"]')].find(r => (r.title || '') === 'sleep 7341')"
            tab.until(sel, 10, "the test process, found by its command line")
            tab.js(f"{sel}.click(); document.querySelector('.mon-table-wrap').focus()")
            tab.until(f"{sel}.classList.contains('k-on')", 5, "it selected")
            press("Delete", "Delete", 46)
            wait(mark, "the process to end")
            check(not gone("^sleep 7342"), "the app's other process still runs")
            # The rest of the app, from its right-click menu.
            tab.js("document.querySelector('.mon-search input').select()")
            tab.type("7342")
            tab.until("document.querySelector('.mon-processes tr[data-key^=\"a:\"]')", 10, "the app")
            context_menu(".mon-processes tr[data-key^='a:']", "End task")
            wait("^sleep 7342", "the app to end")
            # Performance: resources listed, one picked.
            tab.js("[...document.querySelectorAll('.mon-nav .k-nav-item')].find(b => b.innerText === 'Performance').click()")
            tab.until("document.querySelectorAll('.mon-resource').length >= 4", 10, "CPU, memory, network and WebDE")
            tab.js("[...document.querySelectorAll('.mon-resource')].find(b => b.innerText.startsWith('Memory')).click()")
            tab.until("document.querySelector('.mon-detail h2')?.innerText === 'Memory'", 5, "memory in detail")
            time.sleep(2)
            shot("monitor-performance")
            # Sessions: this one, marked as this tab's, with its apps.
            tab.js("[...document.querySelectorAll('.mon-nav .k-nav-item')].find(b => b.innerText === 'Sessions').click()")
            tab.until("document.querySelector('.mon-sessions tbody tr .k-badge')", 10, "this tab's session")
            check("Open in this tab" not in tab.js("document.querySelector('.mon-session .mon-detail-head').innerText"), "it's shown as open here")
            shot("monitor-sessions")
            tab.js("document.querySelector('.sysmon').closest('[data-id]').querySelector('.k-wbtn.k-close').click()")
            tab.until("!document.querySelector('.sysmon')", 5, "the monitor to close")
            subprocess.run(["pkill", "-f", "^sleep 734[12]"])

        def auth():
            tab.call("Page.enable")
            sid = tab.call("Page.addScriptToEvaluateOnNewDocument", source=FAKE_AUTH)["identifier"]
            tab.call("Page.reload")
            tab.until("document.querySelector('.auth-dialog input')", 20, "the authentication prompt")
            tab.until("document.activeElement === document.querySelector('.auth-dialog input')", 5, "its field to have the keyboard")
            check("change the test settings" in tab.js("document.querySelector('.auth-dialog').innerText"), "the app's message")
            shot("auth")
            tab.type("secret\n")
            tab.until("window.__authAnswers.some(a => a.response === 'secret')", 5, "the password sent")
            tab.until("!document.querySelector('.auth-dialog')", 5, "the prompt to go")
            tab.call("Page.removeScriptToEvaluateOnNewDocument", identifier=sid)
            tab.call("Page.reload")
            tab.until("document.querySelector('.bar .quick-btn .k-dot-ok')", 30, "the desktop again")

        def picker():
            tab.js("webde.manager.list.forEach(i => webde.manager.detach(i.id))")
            tab.until("document.querySelector('.k-message.picker .session-row')", 10, "the session picker")
            shot("picker")
            tab.js("document.querySelector('.picker .session-main').click()")
            tab.until("!document.querySelector('.picker') && document.querySelector('.bar .quick-btn .k-dot-ok')", 20, "the session opened")

        def mobile():
            was = tab.js("webde.manager.activeId")
            tab.js("webde.manager.create(undefined, true)")
            tab.until("document.querySelector('.shell.mobile .m-nav') && document.querySelector('.m-home .m-search input')", 30, "the mobile shell")
            tab.until("document.querySelectorAll('.m-home .m-app').length > 0", 15, "the home screen's apps")
            shot("mobile-home")
            tab.js("""(() => { const c = document.querySelector('.m-clock');
              c.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, clientY: 10}));
              c.dispatchEvent(new PointerEvent('pointerup', {bubbles: true, clientY: 10})); })()""")
            tab.until("document.querySelectorAll('.m-sheet .m-tile').length >= 6", 5, "the quick settings")
            time.sleep(0.4)  # its opening animation
            shot("mobile-sheet")
            tiles = tab.js("[...document.querySelectorAll('.m-sheet .m-tile')].map(t => [t.querySelector('.k-toggle-tile-label').textContent, t.getAttribute('aria-pressed'), t.querySelector('.k-toggle-tile-state')?.textContent ?? null])")
            kb = next(t for t in tiles if t[0] == "Keyboard")
            check(kb[1] in ("true", "false") and kb[2] in ("On", "Off"), f"a setting's tile says its state in words: {kb}")
            st = next(t for t in tiles if t[0] == "Settings")
            check(st[1] is None and st[2] is None, f"an action's tile has none: {st}")
            # The app switcher: a card per window (WindowCard), its close button.
            tab.js("[...document.querySelectorAll('.m-sheet .m-tile')].find(t => t.textContent.startsWith('Settings')).click()")
            tab.until("!document.querySelector('.m-sheet')", 5, "the quick settings to close")
            tab.until("document.querySelector('.settings')", 15, "Settings open on the phone")
            tab.js("document.querySelector('.m-nav-btn[title=\"Open apps\"]').click()")
            tab.until("document.querySelector('.m-switcher .m-card .k-wcard-title')?.textContent === 'Settings'", 5, "its card in the switcher")
            shot("mobile-switcher")
            tab.js("document.querySelector('.m-card .k-wcard-close').click()")
            tab.until("!document.querySelector('.m-card') && !document.querySelector('.settings')", 5, "its close button to close it")
            mid = tab.js("webde.manager.activeId")
            check(mid != was, "a new session")
            tab.js(f"webde.manager.end({json.dumps(mid)})")
            tab.js(f"webde.manager.activate({json.dumps(was)})")
            tab.until("!document.querySelector('.shell.mobile') && document.querySelector('.bar .quick-btn .k-dot-ok')", 20, "back on the desktop session")

        refused = []  # the events of the lock and login steps (requests answered 401/403 there)

        def lock():
            start = len(tab.events)
            check(w.post("/api/password", {"current": smoke.PASSWORD, "new": smoke.NEW_PASSWORD}, cookie=cookie)[0] == 200, "changing the password")
            tab.call("Page.reload")
            tab.until("document.querySelector('.login-card input[type=password]')", 20, "the lock screen")
            tab.until("document.activeElement === document.querySelector('.login-card input')", 5, "its field to have the keyboard")
            tab.type("wrong\n")
            tab.until("document.querySelector('.login-card .k-error')", 10, "a wrong password refused")
            shot("lock")
            tab.type(smoke.NEW_PASSWORD + "\n")
            tab.until("document.querySelector('.bar .quick-btn .k-dot-ok')", 30, "unlocked, the desktop")
            refused.append((start, len(tab.events)))

        def login():
            start = len(tab.events)
            tab.call("Network.clearBrowserCookies")
            tab.call("Page.reload")
            tab.until("document.querySelector('.login-card h2')?.textContent === 'Log in to WebDE'", 20, "the login screen")
            check(tab.js("document.querySelector('.login-command')?.textContent") == "webde --login-link", "with the command to run here")
            shot("login")
            refused.append((start, len(tab.events)))
            desktop()

        def errors():
            bad = []
            for i, m in enumerate(tab.events):
                if m.get("method") == "Log.entryAdded" and any(a <= i < b for a, b in refused) and m["params"]["entry"].get("source") == "network":
                    continue
                if m.get("method") == "Runtime.exceptionThrown":
                    bad.append(m["params"]["exceptionDetails"].get("text", ""))
                elif m.get("method") == "Log.entryAdded" and m["params"]["entry"]["level"] == "error":
                    # An app without an icon (this machine's apps): its letter shows.
                    if "/api/icon/" in m["params"]["entry"].get("url", "") and "404" in m["params"]["entry"]["text"]:
                        continue
                    bad.append(m["params"]["entry"]["text"] + " " + m["params"]["entry"].get("url", ""))
                elif m.get("method") == "Runtime.consoleAPICalled" and m["params"]["type"] == "error":
                    bad.append(json.dumps(m["params"]["args"])[:200])
            check(not bad, f"page errors: {bad[:3]}")

        steps = (("desktop", desktop), ("menu", menu), ("status", status), ("settings", settings), ("search", search_), ("advanced", advanced), ("save", save),
                         ("shell", shell), ("link", link_), ("streaming", streaming), ("sound", sound), ("kiosk", kiosk), ("tasks", tasks), ("pills", pills), ("files", files), ("launcher", launcher), ("menus", menus), ("snap", snap), ("overview", overview), ("desks", desks), ("attached", attached), ("pens", pens), ("game", game), ("shortcuts", shortcuts_), ("switcher", switcher), ("appkeys", appkeys), ("frames", frames), ("dialogs", dialogs), ("notify", notify),
                 ("widgets", widgets), ("monitor", monitor), ("auth", auth), ("picker", picker), ("mobile", mobile), ("lock", lock), ("login", login), ("errors", errors))
        only = set(args.only.split(",")) if args.only else None
        for name, fn in steps:
            if only is None or name == "desktop" or name in only:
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
