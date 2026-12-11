#!/usr/bin/env python3
"""MCP server (stdio) for the Hazard game data: browse the paks, export / import sprite sheets and
maps, build patch paks. Standard library only (Flask is not needed).

    python mcp.py --game-dir /path/to/game [--only hazard.pak ...] [--workspace DIR] [--output DIR]

Register it with Claude Code, for example:

    claude mcp add hazard -- python3 /abs/path/to/<repo>/mcp.py --game-dir /path/to/game
"""
from __future__ import annotations

import argparse
import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)

from pakviewer.archive.pak import Archive  # noqa: E402
from pakviewer.mcp_server import Server, serve  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--game-dir", default=os.environ.get("HAZARD_GAME_DIR", ""))
    ap.add_argument("--exclude", nargs="*", default=[])
    ap.add_argument("--only", nargs="*", default=None)
    ap.add_argument("--workspace", default=os.path.join(ROOT, "workspace"),
                    help="where created files go (default: the web editor's workspace/)")
    ap.add_argument("--output", default=os.path.join(ROOT, "output"), help="where patch paks go")
    args = ap.parse_args()
    if not args.game_dir or not os.path.isdir(args.game_dir):
        ap.error("--game-dir (or HAZARD_GAME_DIR) must name the game folder")
    found = Archive.discover(args.game_dir)
    excl = {e.lower() for e in args.exclude}
    enabled = [p for p in found if p.lower() not in excl]
    if args.only is not None:
        only = {o.lower() for o in args.only}
        enabled = [p for p in enabled if p.lower() in only]
    serve(Server(os.path.abspath(args.game_dir), enabled, os.path.abspath(args.workspace), os.path.abspath(args.output)))


if __name__ == "__main__":
    main()
