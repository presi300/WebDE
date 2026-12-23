#!/usr/bin/env python3
"""The docs hold together: run from anywhere, prints what doesn't. Every file
and folder they mention exists (only paths from the top of the project are
checked: `src/…`, `web/…`), links between documents work, down to the heading,
and every page of docs/ is in its index, docs/README.md, and in the website's
table of contents, docs/SUMMARY.md."""

import functools
import glob
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGES = sorted(glob.glob("docs/**/*.md", root_dir=ROOT, recursive=True))
DOCS = ["AGENTS.md", "README.md", "future_work.md", "tests/README.md", "vendor/README.md", *PAGES]
INDEX = "docs/README.md"
CONTENTS = "docs/SUMMARY.md"
# A path in backticks, without placeholders (`src/<job>/`) and patterns.
PATH = re.compile(r"`((?:src|web|tests|docs|nix|crates|vendor|contrib|examples|fuzz)/[\w./@-]*)`")
# A link in the project: its file (none: this one) and its heading.
LINK = re.compile(r"\]\(([^)#:\s]*)(?:#([^)\s]*))?\)")
# Made by a build.
BUILT = ("web/dist", "web/packages/shell/dist")


def lines(doc):
    """The document's lines outside code blocks, numbered."""
    code = False
    with open(os.path.join(ROOT, doc)) as file:
        for number, line in enumerate(file, 1):
            if line.lstrip().startswith("```"):
                code = not code
            elif not code:
                yield number, line


@functools.cache
def headings(doc):
    """The names links to its headings use, as GitHub and mdBook make them."""
    names = set()
    for _, line in lines(doc):
        if title := re.match(r"#+ (.+)", line):
            text = re.sub(r"\]\([^)]*\)", "", title[1].strip().lower())
            name = re.sub(r"[^\w -]", "", text).replace(" ", "-")
            count = 0
            while (unique := f"{name}-{count}" if count else name) in names:
                count += 1
            names.add(unique)
    return names


wrong = []
linked = {INDEX: set(), CONTENTS: set()}
for doc in DOCS:
    base = "vendor/smithay" if doc.startswith("vendor/") else ""
    for number, line in lines(doc):
        for path in PATH.findall(line):
            if not path.startswith(BUILT) and not any(os.path.exists(os.path.join(ROOT, b, path)) for b in (base, "")):
                wrong.append(f"{doc}:{number}: {path} doesn't exist")
        for path, heading in LINK.findall(line):
            target = os.path.normpath(os.path.join(os.path.dirname(doc), path)) if path else doc
            if doc in linked:
                linked[doc].add(target)
            if not os.path.exists(os.path.join(ROOT, target)):
                wrong.append(f"{doc}:{number}: {path} doesn't exist")
            elif heading and target.endswith(".md") and heading not in headings(target):
                wrong.append(f"{doc}:{number}: {target} has no heading #{heading}")
wrong += [f"{doc}: doesn't list {page}" for doc in linked for page in PAGES if page not in (INDEX, CONTENTS) and page not in linked[doc]]

print("\n".join(wrong) or "the docs' paths and links work, and the index is complete")
sys.exit(bool(wrong))
