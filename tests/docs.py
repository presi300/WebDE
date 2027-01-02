#!/usr/bin/env python3
"""The docs and the manual hold together: run from anywhere, prints what
doesn't. Every file and folder they mention exists (only paths from the top of
the project are checked: `src/…`, `web/…`), links between documents and to
pictures work, down to the heading, and every page is in its index:
docs/README.md, or manual/SUMMARY.md, the website's table of contents.

The manual says what docs/ says, for other readers (docs/WRITING.md, "Keep both
the same"). Each of its pages names those it covers, and manual/covers.txt has
their checksums from when the two were last compared. After comparing:
    python3 tests/docs.py --compared docs/guide/sessions.md …"""

import functools
import glob
import hashlib
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGES = sorted(glob.glob("docs/**/*.md", root_dir=ROOT, recursive=True))
MANUAL = sorted(glob.glob("manual/**/*.md", root_dir=ROOT, recursive=True))
DOCS = ["AGENTS.md", "README.md", "future_work.md", "tests/README.md", "vendor/README.md", *PAGES, *MANUAL]
INDEX = "docs/README.md"
CONTENTS = "manual/SUMMARY.md"
# Parts that pages include, not pages.
PARTS = "manual/parts/"
# A path in backticks, without placeholders (`src/<job>/`) and patterns.
PATH = re.compile(r"`((?:src|web|tests|docs|nix|crates|vendor|contrib|examples|fuzz)/[\w./@-]*)`")
# A link in the project: its file (none: this one) and its heading.
LINK = re.compile(r"\]\(([^)#:\s]*)(?:#([^)\s]*))?\)")
# The manual's pictures, and what its pages cover.
PICTURES = "manual/images"
COVERS = re.compile(r"<!-- covers: (.+?) -->")
COMPARED = "manual/covers.txt"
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


def read(doc):
    with open(os.path.join(ROOT, doc)) as file:
        return file.read()


def checksum(doc):
    return hashlib.sha256(read(doc).encode()).hexdigest()[:16]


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
        # (The choices of a page's chooser, contrib/book/systems.js.)
        names.update(re.findall(r'<a href="#([\w-]+)">', line))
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
for index, pages in ((INDEX, PAGES), (CONTENTS, [p for p in MANUAL if not p.startswith(PARTS)])):
    wrong += [f"{index}: doesn't list {page}" for page in pages if page != index and page not in linked[index]]
text = "".join(read(doc) for doc in DOCS)
wrong += [f"{PICTURES}/{name}: no page shows it" for name in sorted(os.listdir(os.path.join(ROOT, PICTURES))) if name not in text]

# What each page of docs/ is covered by.
covered = {}
for page in MANUAL:
    found = COVERS.search(read(page))
    for doc in found[1].split(", ") if found else ():
        covered.setdefault(doc, []).append(page)
    if not found and page not in (CONTENTS, "manual/README.md") and not page.startswith(PARTS):
        wrong.append(f"{page}: doesn't say which pages of docs/ it covers (<!-- covers: … -->)")
wrong += [f"{pages[0]}: covers {doc}, which doesn't exist" for doc, pages in covered.items() if doc not in PAGES]
wrong += [f"{doc}: no page of the manual covers it" for doc in PAGES if doc.startswith("docs/guide/") and doc not in covered]

compared = dict(line.split() for line in read(COMPARED).splitlines() if line and not line.startswith("#"))
if sys.argv[1:2] == ["--compared"]:
    for doc in sys.argv[2:]:
        if doc not in covered or doc not in PAGES:
            sys.exit(f"{doc}: no page of the manual covers it")
        compared[doc] = checksum(doc)
    with open(os.path.join(ROOT, COMPARED), "w") as file:
        file.write("# The pages of docs/ as they were when the manual was last compared with them (tests/docs.py).\n")
        file.writelines(f"{doc} {compared[doc]}\n" for doc in sorted(compared) if doc in covered)
for doc, pages in sorted(covered.items()):
    if doc in PAGES and compared.get(doc) != checksum(doc):
        wrong.append(f"{doc}: changed since the manual was compared with it. See whether {', '.join(pages)} still say the same, "
                     f"and then run: python3 tests/docs.py --compared {doc}")

print("\n".join(wrong) or "the docs' and the manual's paths and links work, their indexes are complete, and both were compared")
sys.exit(bool(wrong))
