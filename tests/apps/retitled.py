"""Run a Python script as an app that writes a title over its command line,
as Electron's do (VS Code): what /proc shows of it is one string, its words
no longer told apart.

Usage: python3 retitled.py <script> [its arguments]"""

import runpy
import sys

with open("/proc/self/stat") as f:
    # (After the name, which may have spaces: from the third field on.)
    fields = f.read().rsplit(")", 1)[1].split()
start, end = int(fields[48 - 3]), int(fields[49 - 3])
with open("/proc/self/mem", "r+b", buffering=0) as memory:
    memory.seek(start)
    words = memory.read(end - start)
    memory.seek(start)
    memory.write(words[:-1].replace(b"\0", b" ") + b"\0")

sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
