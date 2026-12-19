#!/usr/bin/env python3
"""A stand-in for Flatpak's sandbox, for tests.

Usage: sandbox.py APP_ID COMMAND...

Like `flatpak run`, it becomes the sandbox (bwrap) in the process that ran
it, with an environment that names neither the session's Wayland socket
nor its bus (Flatpak gives bwrap a cleaned one), and runs COMMAND inside
with FLATPAK_ID=APP_ID and the environment it was given. It ends when
COMMAND does.
"""

import json
import os
import subprocess
import sys

if len(sys.argv) > 2 and sys.argv[1] == "--env-fd":
    # Inside: the environment it was started with comes in a file in memory.
    with os.fdopen(int(sys.argv[2])) as f:
        f.seek(0)
        env = json.load(f)
    app_id, command = sys.argv[3], sys.argv[4:]
    env["FLATPAK_ID"] = app_id
    sys.exit(subprocess.run(command, env=env).returncode)

if len(sys.argv) < 3:
    sys.exit(__doc__)
# (Not a pipe: it holds 64 KiB, and the dev shell's environment is bigger.)
file = os.memfd_create("environment", 0)
with os.fdopen(os.dup(file), "w") as f:
    json.dump(dict(os.environ), f)
# The same process, with an empty environment, as bwrap's.
os.execve(sys.executable, [sys.executable, __file__, "--env-fd", str(file), *sys.argv[1:]], {})
