#!/usr/bin/env python3
"""An mdBook preprocessor (book.toml runs it) for the links that work on GitHub but not in the book:
those that leave the book's folder go to the repository (`git-repository-url` in book.toml), and
those to its index, README.md, to the page mdBook makes of it."""

import json
import posixpath
import re
import sys

# A relative link's file, and its heading if it has one.
LINK = re.compile(r"\]\((?!\w+:|#)([^)#\s]+)(#[^)\s]*)?\)")


def rewrite(text, page, repository, book):
    def link(m):
        target = posixpath.normpath(posixpath.join(book, posixpath.dirname(page), m[1]))
        heading = m[2] or ""
        if target == f"{book}/README.md":
            up = posixpath.relpath("index.md", posixpath.dirname(page) or ".")
            return f"]({up}{heading})"
        if not target.startswith(f"{book}/"):
            return f"]({repository}/blob/HEAD/{target}{heading})"
        return m[0]

    # Not in code blocks.
    parts = re.split(r"(^```.*?^```)", text, flags=re.M | re.S)
    return "".join(p if p.startswith("```") else LINK.sub(link, p) for p in parts)


def chapters(items):
    for item in items:
        if isinstance(item, dict) and (chapter := item.get("Chapter")):
            yield chapter
            yield from chapters(chapter["sub_items"])


if sys.argv[1:2] == ["supports"]:
    sys.exit(0)
context, book = json.load(sys.stdin)
repository = context["config"]["output"]["html"]["git-repository-url"].rstrip("/")
for chapter in chapters(book["items"]):
    if chapter.get("source_path"):
        chapter["content"] = rewrite(chapter["content"], chapter["source_path"], repository, context["config"]["book"]["src"])
json.dump(book, sys.stdout)
