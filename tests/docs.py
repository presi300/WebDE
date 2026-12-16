#!/usr/bin/env python3
"""Every file and folder the docs mention exists: run from anywhere, prints
those that don't. Only paths from the top of the project are checked
(`src/…`, `web/…`), and links between documents."""

import glob
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = ["AGENTS.md", "README.md", "future_work.md", "tests/README.md", "vendor/README.md", *sorted(glob.glob("docs/*.md", root_dir=ROOT))]
# A path in backticks, without placeholders (`src/<job>/`) and patterns.
PATH = re.compile(r"`((?:src|web|tests|docs|nix|crates|vendor|contrib|examples|fuzz)/[\w./@-]*)`")
LINK = re.compile(r"\]\(([^)#:\s]+)(?:#[^)]*)?\)")
# Made by a build.
BUILT = ("web/dist", "web/packages/shell/dist")

missing = []
for doc in DOCS:
    with open(os.path.join(ROOT, doc)) as file:
        for number, line in enumerate(file, 1):
            base = os.path.join(ROOT, "vendor/smithay") if doc.startswith("vendor/") else ROOT
            paths = [(path, base) for path in PATH.findall(line)]
            paths += [(path, os.path.join(ROOT, os.path.dirname(doc))) for path in LINK.findall(line)]
            missing += [f"{doc}:{number}: {path}" for path, base in paths if not path.startswith(BUILT) and not any(os.path.exists(os.path.join(b, path)) for b in (base, ROOT))]

print("\n".join(missing) or "every path in the docs exists")
sys.exit(bool(missing))
