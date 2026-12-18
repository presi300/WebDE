#!/usr/bin/env python3
"""A single-instance app for tests, as VS Code and Zen are.

Usage: single.py DIR

The first copy holds DIR/lock and shows tests/apps/probe.py's window (title
"single", app id `webde-probe`), its log in DIR/log. A copy started while
it runs, in any session, hands over to it and ends at once (its window
would open where the first copy runs), logging "handed over". The first
copy ends with exit code 1 when its window closes, as Zen does.
"""

import fcntl
import os
import subprocess
import sys

if len(sys.argv) != 2:
    sys.exit(__doc__)
folder = sys.argv[1]
os.makedirs(folder, exist_ok=True)
lock = open(os.path.join(folder, "lock"), "w")
try:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    with open(os.path.join(folder, "log"), "a") as log:
        log.write("handed over\n")
    sys.exit(0)
subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "probe.py"), folder, "single"])
sys.exit(1)
