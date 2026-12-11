from __future__ import annotations

from flask import abort, current_app, request


def state():
    return current_app.extensions["pakviewer"]


def read_or_404(name: str) -> bytes:
    st = state()
    src = request.args.get("source") or None
    try:
        return st.archive.read(name, src)
    except FileNotFoundError:
        abort(404, f"{name} not found")


def safe_name(name: str) -> str:
    """Pak entry names are flat; reject anything that looks like a path."""
    name = (name or "").strip()
    if not name or "/" in name or "\\" in name or name.startswith(".") or len(name) > 255:
        abort(400, "invalid file name")
    try:
        name.encode("latin-1")
    except UnicodeEncodeError:
        abort(400, "file names must be latin-1")
    return name
