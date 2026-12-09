#!/usr/bin/env python3
"""WebDE shell test: a shell built only on the client library works.

Run it with `tests/shell.sh` (inside `nix develop`). It starts a WebDE of its
own (spare port, its own folders, like the smoke test) serving the example
shell, web/examples/minimal-shell, from a folder (--shell-dir), and drives it
in headless Chromium through the DevTools protocol:

  login     the shell's password screen sets the WebDE password
  app       the bar's Terminal button opens a window that draws, placed by
            the shell's window policy, started with the command from the
            shell's own settings ([shells.minimal], a system default here)
  move      dragging its title bar moves it
  input     keys typed into it reach the app (it creates a file)
  close     its close button closes it
  settings  the shell saves its settings to shell-minimal.json, not shell.json
  errors    the page reported no errors

Standard library only (the WebSocket client is the smoke test's).
"""

import argparse
import base64
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import smoke  # noqa: E402
from smoke import Failed, check  # noqa: E402

SHELL = os.path.join(smoke.ROOT, "web/examples/minimal-shell/dist")
PASSWORD = "shell test pass 1"
# DevTools key codes for what's typed.
CODES = {**{c: f"Key{c.upper()}" for c in "abcdefghijklmnopqrstuvwxyz"}, **{d: f"Digit{d}" for d in "0123456789"},
         "/": "Slash", " ": "Space", "\n": "Enter"}


class DevTools(smoke.Socket):
    """A browser tab, over the DevTools protocol (plain WebSocket)."""

    def __init__(self, port, path):
        self.s = socket.create_connection(("127.0.0.1", port), timeout=10)
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall(f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                       f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode())
        head = b""
        while b"\r\n\r\n" not in head:
            head += self.s.recv(1)
        self.buf, self.closed, self.n, self.events = b"", False, 0, []

    def call(self, method, **params):
        self.n += 1
        self.send({"id": self.n, "method": method, "params": params})
        while True:
            m = self.recv(30)
            if m is None:
                raise Failed(f"no answer to {method}")
            msg = m[1]
            if msg.get("id") == self.n:
                if "error" in msg:
                    raise Failed(f"{method}: {msg['error']}")
                return msg.get("result", {})
            self.events.append(msg)

    def js(self, expr):
        r = self.call("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
        if "exceptionDetails" in r:
            raise Failed(f"script failed: {r['exceptionDetails'].get('exception', {}).get('description', '')[:200]}")
        return r.get("result", {}).get("value")

    def until(self, expr, timeout, what):
        deadline = time.time() + timeout
        while time.time() < deadline:
            if self.js(f"!!({expr})"):
                return
            time.sleep(0.2)
        seen = self.js("location.pathname + ': ' + document.body.innerText.slice(0, 200).replace(/\\s+/g, ' ')")
        raise Failed(f"timed out waiting for {what} (the page shows {seen!r})")

    def mouse(self, kind, x, y, buttons=0):
        self.call("Input.dispatchMouseEvent", type=kind, x=x, y=y, button="left" if kind != "mouseMoved" else "none",
                  buttons=buttons, clickCount=1)

    def type(self, text):
        for ch in text:
            code = CODES[ch]
            key = "Enter" if ch == "\n" else ch
            extra = {"text": "\r" if ch == "\n" else ch}
            self.call("Input.dispatchKeyEvent", type="keyDown", key=key, code=code, **extra)
            self.call("Input.dispatchKeyEvent", type="keyUp", key=key, code=code)


def win_box(tab):
    """The window's frame on the page: [x, y, width, height]."""
    return tab.js("(()=>{const r=document.querySelector('.win:not(.minimized)')?.getBoundingClientRect(); return r && [r.x, r.y, r.width, r.height]})()")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--binary", default=os.path.join(smoke.ROOT, "target/release/webde"))
    ap.add_argument("--keep", action="store_true", help="keep the temporary folder (logs) afterwards")
    args = ap.parse_args()
    if not os.path.isfile(os.path.join(SHELL, "index.html")):
        sys.exit("build the example shell first (run tests/shell.sh)")
    if not shutil.which("chromium") or not shutil.which("foot"):
        sys.exit("needs chromium and foot on PATH (run it inside `nix develop`)")
    # A folder whose name can be typed without Shift (the input check
    # types a path into the terminal).
    tmp = f"/tmp/webdeshelltest{os.getpid()}"
    os.mkdir(tmp)
    w = smoke.WebDE(args.binary, tmp, smoke.free_port(), False)
    w.env["WEBDE_SHELL_DIR"] = SHELL
    # The shell's own setting, as a system default ([shells.minimal]).
    w.env["WEBDE__SHELLS__MINIMAL__terminal"] = "foot --title minimal-term"
    browser, failed = None, []
    print(f"WebDE shell test on port {w.port} ({tmp})", flush=True)
    try:
        w.start()
        _, link, _ = w.cli("--login-link")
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

        def login():
            tab.call("Page.navigate", url=link.strip().replace("http:", "https:"))
            tab.until("document.querySelector('.login input')", 15, "the password screen")
            tab.js(f"(()=>{{const i=document.querySelector('.login input'); i.value={json.dumps(PASSWORD)}; i.form.requestSubmit();}})()")
            tab.until("document.querySelector('.desk')", 20, "the desktop")

        def app():
            tab.until("[...document.querySelectorAll('.bar button')].some(b=>b.textContent==='Terminal')", 15, "the Terminal button")
            tab.js("[...document.querySelectorAll('.bar button')].find(b=>b.textContent==='Terminal').click()")
            tab.until("(()=>{const c=document.querySelector('.win canvas'); return c && c.width > 0})()", 20, "the terminal's first frame")
            # Placed by the shell's window policy (setWindowPolicy).
            at = tab.js("(()=>{const d=document.querySelector('.desk').getBoundingClientRect(), r=document.querySelector('.win').getBoundingClientRect(); return [r.x-d.x, r.y-d.y]})()")
            check(at == [16, 16], f"the window opened where the shell's policy put it: {at}")
            # Started with the command from the shell's settings.
            tab.until("[...document.querySelectorAll('.bar button')].some(b=>b.textContent==='minimal-term')", 10, "the title from the shell's settings")

        def move():
            x, y, _, _ = win_box(tab)
            tx, ty = x + 60, y + 14  # on the title bar
            tab.mouse("mouseMoved", tx, ty)
            tab.mouse("mousePressed", tx, ty, 1)
            for i in range(1, 11):
                tab.mouse("mouseMoved", tx + 15 * i, ty + 8 * i, 1)
            tab.mouse("mouseReleased", tx + 150, ty + 80)
            time.sleep(0.3)
            nx, ny, _, _ = win_box(tab)
            check(abs(nx - x - 150) <= 2 and abs(ny - y - 80) <= 2, f"the window moved from {x},{y} to {nx},{ny} (not by 150,80)")

        def input_():
            x, y, ww, hh = win_box(tab)
            cx, cy = x + ww / 2, y + 28 + (hh - 28) / 2
            tab.mouse("mouseMoved", cx, cy)
            tab.mouse("mousePressed", cx, cy, 1)
            tab.mouse("mouseReleased", cx, cy)
            time.sleep(0.5)
            tab.type(f"touch {tmp}/typed\n")
            deadline = time.time() + 10
            while time.time() < deadline and not os.path.exists(f"{tmp}/typed"):
                time.sleep(0.2)
            check(os.path.exists(f"{tmp}/typed"), "typed keys didn't reach the terminal")

        def close():
            tab.js("document.querySelector('.win .title button').click()")
            tab.until("!document.querySelector('.win')", 10, "the window to close")

        def settings():
            status = tab.js("""fetch('/api/shell/minimal', {method: 'PUT', headers: {'X-WebDE': '1', 'Content-Type': 'application/json'},
                               body: JSON.stringify({terminal: 'foot'})}).then(r => r.status)""")
            check(status == 200, f"saving the shell's settings: {status}")
            with open(f"{tmp}/cfg/shell-minimal.json") as f:
                check(json.load(f) == {"terminal": "foot"}, "shell-minimal.json holds the change")
            check(not os.path.exists(f"{tmp}/cfg/shell.json"), "the default shell's shell.json is left alone")

        def errors():
            bad = []
            for m in tab.events:
                if m.get("method") == "Runtime.exceptionThrown":
                    bad.append(m["params"]["exceptionDetails"].get("text", ""))
                elif m.get("method") == "Log.entryAdded" and m["params"]["entry"]["level"] == "error":
                    bad.append(m["params"]["entry"]["text"] + " " + m["params"]["entry"].get("url", ""))
                elif m.get("method") == "Runtime.consoleAPICalled" and m["params"]["type"] in ("error", "warning"):
                    bad.append(json.dumps(m["params"]["args"])[:200])
            check(not bad, f"page errors: {bad[:3]}")

        for name, fn in (("login", login), ("app", app), ("move", move), ("input", input_), ("close", close), ("settings", settings), ("errors", errors)):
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
