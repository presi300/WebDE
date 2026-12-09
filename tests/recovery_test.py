#!/usr/bin/env python3
"""WebDE recovery test: a session gets over its helpers dying.

Run it with `nix develop -c ./tests/recovery.sh`. Like the session test it
starts a WebDE of its own (spare port, its own folders) and acts as the page
itself; then it breaks things on purpose, only ever its own processes (found
by the marker in their environment):

  xwayland    killed: the page is told, it's started again on the same
              display, and a new X11 app works
  bus         the session's D-Bus bus killed: the page is told, it's started
              again with WebDE's services on it, and a new tray icon shows
  sound       the session's own speaker removed (as a sound server restart
              does): the page is told, the devices are set up again, and an
              app playing shows in the mixer. Only the test session's own
              devices are touched.
  hang        the session frozen (SIGSTOP): the session list says it's not
              responding; resumed, it is again
"""

import argparse
import os
import shutil
import signal
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import smoke  # noqa: E402
from session_test import APPS, Page, Probe, is_  # noqa: E402
from smoke import Failed, check  # noqa: E402


def session_procs(w, name):
    """PIDs of this test's processes whose program is `name`: ones with the
    test's marker, or started by one (Xwayland gets a clean environment)."""
    ours = set(w.ours())
    out = []
    for p in os.listdir("/proc"):
        if not p.isdigit():
            continue
        try:
            with open(f"/proc/{p}/stat") as f:
                stat = f.read()
        except OSError:
            continue
        # pid (comm) state ppid ...
        comm = stat[stat.index("(") + 1:stat.rindex(")")]
        ppid = int(stat[stat.rindex(")") + 2:].split()[1])
        if comm == name and (int(p) in ours or ppid in ours):
            out.append(int(p))
    return out


def display_of(page, tmp, tag):
    """DISPLAY as apps the session starts now get it."""
    out = f"{tmp}/display-{tag}"
    page.spawn(f"sh -c 'echo \"$DISPLAY\" > {out}'")
    end = time.time() + 10
    while time.time() < end and not (os.path.exists(out) and open(out).read()):
        page.pump(0.2)
    return open(out).read().strip() if os.path.exists(out) else ""


def check_xwayland(w, page, tmp):
    before = display_of(page, tmp, "before")
    Probe(page, tmp, "x11-before", x11=True)
    pids = session_procs(w, "Xwayland")
    check(len(pids) == 1, f"one Xwayland of the session's: {pids}")
    m = page.mark()
    os.kill(pids[0], signal.SIGKILL)
    page.expect(lambda x: x.get("t") == "error" and "Xwayland" in x.get("msg", ""), 10, "the page to be told", m)
    page.expect(lambda x: x.get("t") == "destroy", 10, "the X11 window to go", m)
    end = time.time() + 15
    while time.time() < end and not [p for p in session_procs(w, "Xwayland") if p != pids[0]]:
        page.pump(0.3)
    check([p for p in session_procs(w, "Xwayland") if p != pids[0]], "Xwayland started again")
    page.pump(1)
    after = display_of(page, tmp, "after")
    check(before and after == before, f"on the same display ({before!r} → {after!r})")
    p = Probe(page, tmp, "x11-after", x11=True)
    check(p.win.get("x11") is True, "a new X11 app works")


def check_bus(w, page, tmp):
    pids = session_procs(w, "dbus-daemon")
    check(len(pids) == 1, f"one bus of the session's: {pids}")
    m = page.mark()
    os.kill(pids[0], signal.SIGKILL)
    page.expect(lambda x: x.get("t") == "error" and "D-Bus" in x.get("msg", ""), 10, "the page to be told", m)
    page.expect(lambda x: x.get("t") == "tray" and x.get("items") == [], 10, "the tray emptied", m)
    end = time.time() + 15
    while time.time() < end and not [p for p in session_procs(w, "dbus-daemon") if p != pids[0]]:
        page.pump(0.3)
    check([p for p in session_procs(w, "dbus-daemon") if p != pids[0]], "the bus started again")
    page.pump(1)
    # WebDE's services are on the new bus: a new tray icon shows.
    log_dir = f"{tmp}/apps/tray-after"
    os.makedirs(log_dir, exist_ok=True)
    m = page.mark()
    page.spawn(f"python3 {APPS}/tray_item.py {log_dir}/log")
    page.expect(lambda x: x.get("t") == "tray" and any(i.get("app") == "webde-test-tray" for i in x.get("items", [])), 15, "a tray icon on the new bus", m)
    page.spawn(f"pkill -f {log_dir}")


def check_sound(page, hello):
    if not hello.get("audio"):
        raise Failed("the session has no sound (is PipeWire/PulseAudio running?)")
    sink = "webde_" + "".join(c if c.isalnum() else "_" for c in hello["socket"])
    modules = subprocess.run(["pactl", "list", "short", "modules"], capture_output=True, text=True).stdout
    ours = [line.split("\t")[0] for line in modules.splitlines() if f"sink_name={sink} " in line + " "]
    check(len(ours) == 1, f"the session's speaker ({sink}): {ours}")
    page.send({"t": "audio", "on": True})
    m = page.mark()
    subprocess.run(["pactl", "unload-module", ours[0]], check=True)
    page.expect(lambda x: x.get("t") == "error" and "sound devices" in x.get("msg", ""), 10, "the page to be told", m)
    page.expect(lambda x: x.get("t") == "mixer" and x.get("output") is not None, 20, "the devices back", m)
    m = page.mark()
    page.spawn("head -c 960000 /dev/urandom | timeout 6 pacat --rate=48000 --channels=2 --format=s16le "
               "--client-name=webde-recovery-test --property=node.dont-reconnect=true")
    page.expect(lambda x: x.get("t") == "mixer" and any(a.get("name") == "webde-recovery-test" for a in x.get("apps", [])), 15,
                "an app playing on the new devices", m)
    page.send({"t": "audio", "on": False})


def session_info(w, cookie, sid):
    return next((s for s in w.get("/api/sessions", cookie=cookie)[1].get("sessions", []) if s["id"] == sid), {})


def check_hang(w, cookie, sid, page):
    info = session_info(w, cookie, sid)
    check(info.get("responding") is True and info.get("pid"), f"responding to begin with: {info}")
    pid = info["pid"]
    check(pid in w.ours(), "the session is the test's own")
    os.kill(pid, signal.SIGSTOP)
    try:
        end = time.time() + 20
        while time.time() < end and session_info(w, cookie, sid).get("responding") is not False:
            time.sleep(0.5)
        info = session_info(w, cookie, sid)
        check(info.get("responding") is False, f"marked not responding while frozen: {info}")
    finally:
        os.kill(pid, signal.SIGCONT)
    end = time.time() + 10
    while time.time() < end and session_info(w, cookie, sid).get("responding") is not True:
        page.pump(0.5)
    check(session_info(w, cookie, sid).get("responding") is True, "responding again once resumed")
    # (A loop stuck while the process runs is what the session's watchdog
    # logs; it can't be caused from outside, so its unit tests cover it.)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--binary", default=os.path.join(smoke.ROOT, "target/release/webde"))
    ap.add_argument("--keep", action="store_true", help="keep the temporary folder (logs) afterwards")
    ap.add_argument("--only", help="run only these checks (comma-separated names)")
    args = ap.parse_args()
    tmp = f"/tmp/webderecoverytest{os.getpid()}"
    os.mkdir(tmp)
    w = smoke.WebDE(args.binary, tmp, smoke.free_port(), False)
    failed, done = [], 0
    print(f"WebDE recovery test on port {w.port} ({tmp})", flush=True)
    try:
        w.start()
        _, link, _ = w.cli("--login-link")
        cookie = w.login(link.strip().replace("http:", "https:"))
        check(w.post("/api/password", {"new": smoke.PASSWORD}, cookie=cookie)[0] == 200, "setting the password")
        sid = smoke.check_session(w, cookie)
        ws, hello = smoke.open_socket(w, cookie, sid)
        page = Page(ws)
        checks = [
            ("xwayland", lambda: check_xwayland(w, page, tmp)),
            ("bus", lambda: check_bus(w, page, tmp)),
            ("sound", lambda: check_sound(page, hello)),
            ("hang", lambda: check_hang(w, cookie, sid, page)),
        ]
        only = set(args.only.split(",")) if args.only else None
        for name, fn in checks:
            if only and name not in only:
                continue
            t = time.time()
            try:
                fn()
                done += 1
                print(f"  ok    {name} ({time.time() - t:.1f}s)", flush=True)
            except (Failed, EOFError, OSError) as e:
                failed.append(name)
                print(f"  FAIL  {name}: {e or type(e).__name__}", flush=True)
                page.pump(1)
    except (Failed, EOFError, OSError) as e:
        failed.append("setup")
        print(f"  FAIL  setup: {e or type(e).__name__}", flush=True)
    finally:
        w.stop()
        if failed or args.keep:
            print(f"logs: {tmp}/logs, {tmp}/server.out")
        else:
            shutil.rmtree(tmp, ignore_errors=True)
    print(f"{done} passed, {len(failed)} failed" + (f": {', '.join(failed)}" if failed else ""))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
