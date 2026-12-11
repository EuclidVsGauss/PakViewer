#!/usr/bin/env python3
"""Start Hazard PakViewer.

    python run.py                                     # no game folder: add files in the browser (Files tab)
    python run.py --game-dir /path/to/game            # loads every *.pak / hpatch.NNN in the directory
    python run.py --game-dir ... --exclude hpatch.002
    python run.py --game-dir ... --only hazard.pak music.pak

Paks can also be toggled at runtime in the browser (top bar).
"""
from __future__ import annotations

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from pakviewer.app import create_app  # noqa: E402
from pakviewer.archive.pak import Archive  # noqa: E402

DEFAULT_GAME_DIR = os.environ.get("HAZARD_GAME_DIR", "")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--game-dir", default=DEFAULT_GAME_DIR, help="directory containing the .pak files "
                    "(or set HAZARD_GAME_DIR)")
    ap.add_argument("--exclude", nargs="*", default=[], help="pak files to leave out")
    ap.add_argument("--only", nargs="*", default=None, help="load only these pak files")
    ap.add_argument("--workspace", default=None, help="directory for files created in the editor "
                    "(default: ./workspace)")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=5000)
    ap.add_argument("--debug", action="store_true")
    args = ap.parse_args()

    if args.game_dir and not os.path.isdir(args.game_dir):
        ap.error(f"--game-dir {args.game_dir} is not a directory")
    found = Archive.discover(args.game_dir)
    if args.game_dir and not found:
        print(f"warning: no .pak files in {args.game_dir}")
    if not args.game_dir:
        print("no --game-dir: open the Files tab in the browser and add the game files there "
              "(they stay in the browser and are not uploaded)")
    excl = {e.lower() for e in args.exclude}
    enabled = [p for p in found if p.lower() not in excl]
    if args.only is not None:
        only = {o.lower() for o in args.only}
        enabled = [p for p in enabled if p.lower() in only]
    print(f"paks found: {', '.join(found)}")
    print(f"enabled:    {', '.join(enabled) or '(none)'}")

    app = create_app(os.path.abspath(args.game_dir) if args.game_dir else "", enabled, args.workspace)
    app.run(host=args.host, port=args.port, debug=args.debug, threaded=True)


if __name__ == "__main__":
    main()
