#!/usr/bin/env python3
"""Build the server-less version of the viewer: a folder that any static host (GitHub Pages, Netlify,
a USB stick with `python3 -m http.server`) can serve. It runs in "Files in this browser" mode: the user
picks their own game files and nothing is uploaded.

    python3 build_static.py [--out dist]

Writes <out>/index.html (templates/index.html with the Flask url_for() calls replaced by relative
paths) and copies static/ next to it. Standard library only.
"""
from __future__ import annotations

import argparse
import os
import re
import shutil

ROOT = os.path.dirname(os.path.abspath(__file__))
PKG = os.path.join(ROOT, "pakviewer")
URL_FOR = re.compile(r"""\{\{\s*url_for\(\s*['"]static['"]\s*,\s*filename\s*=\s*['"]([^'"]+)['"]\s*\)\s*\}\}""")


def build(out: str) -> None:
    with open(os.path.join(PKG, "templates", "index.html"), encoding="utf-8") as f:
        html = URL_FOR.sub(lambda m: "static/" + m.group(1), f.read())
    if "{{" in html or "{%" in html:
        raise SystemExit("templates/index.html has template syntax build_static.py does not know how to replace")
    if os.path.isdir(out):
        shutil.rmtree(out)
    shutil.copytree(os.path.join(PKG, "static"), os.path.join(out, "static"),
                    ignore=shutil.ignore_patterns(".DS_Store", "__pycache__"))
    with open(os.path.join(out, "index.html"), "w", encoding="utf-8") as f:
        f.write(html)
    # GitHub Pages: serve the files as they are (no Jekyll processing)
    open(os.path.join(out, ".nojekyll"), "w").close()
    print(f"wrote {out}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=os.path.join(ROOT, "dist"))
    build(os.path.abspath(ap.parse_args().out))


if __name__ == "__main__":
    main()
