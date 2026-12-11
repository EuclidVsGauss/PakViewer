"""Archive browsing: paks, file listing, parsed views, raw bytes, hex pages."""
from __future__ import annotations

import io

from flask import Blueprint, abort, jsonify, request, send_file

from ..archive.pak import source_name
from ..formats import all_handlers, handler_for
from ..formats.registry import b64
from .common import read_or_404, state

bp = Blueprint("core", __name__, url_prefix="/api")


@bp.get("/status")
def status():
    st = state()
    return jsonify({
        "gameDir": st.game_dir,
        "workspace": st.workspace,
        "useWorkspace": st.use_workspace,
        "available": st.archive.available,
        "enabled": st.archive.enabled,
        "paks": [{"name": p.name, "entries": len(p.entries)} for p in st.archive.paks],
        "formats": {h.__class__.__name__: {"exts": list(h.exts), "viewer": h.viewer, "label": h.label}
                    for h in all_handlers()},
    })


@bp.post("/paks")
def set_paks():
    st = state()
    body = request.get_json(force=True) or {}
    enabled = body.get("enabled")
    if enabled is not None and not isinstance(enabled, list):
        abort(400, "enabled must be a list")
    st.reload(enabled, body.get("useWorkspace"))
    return status()


@bp.get("/files")
def files():
    st = state()
    rows = st.archive.listing()
    for r in rows:
        h = handler_for(r["name"])
        r["viewer"] = h.viewer
        r["label"] = h.label
    return jsonify(rows)


@bp.get("/view/<name>")
def view(name):
    st = state()
    data = read_or_404(name)
    h = handler_for(name)
    e = st.archive.entry(name, request.args.get("source") or None)
    try:
        payload = h.parse(data, name, st.ctx)
        err = None
    except Exception as exc:  # noqa: BLE001 - show the failure instead of a 500
        payload, err = {}, f"{type(exc).__name__}: {exc}"
        h = handler_for("x.__nonexistent__")
        payload = h.parse(data, name, st.ctx)
    cands = st.archive.index.get(name.lower(), [])
    return jsonify({
        "name": e.name, "viewer": h.viewer, "label": h.label, "size": len(data),
        "csize": e.csize, "compressed": e.compressed,
        "source": source_name(e), "sources": [source_name(c) for c in cands],
        "error": err, **payload,
    })


@bp.get("/raw/<name>")
def raw(name):
    data = read_or_404(name)
    return send_file(io.BytesIO(data), mimetype="application/octet-stream",
                     as_attachment=request.args.get("download") == "1", download_name=name)


@bp.get("/hex/<name>")
def hexpage(name):
    data = read_or_404(name)
    off = max(0, int(request.args.get("offset", 0)))
    ln = min(65536, max(16, int(request.args.get("length", 4096))))
    return jsonify({"offset": off, "length": len(data), "chunk": b64(data[off : off + ln])})


@bp.get("/search")
def search():
    """Find files whose decompressed contents contain a byte string (text files only by default)."""
    st = state()
    q = (request.args.get("q") or "").encode("latin-1", "ignore")
    exts = (request.args.get("exts") or "txt,act,lst,bat").split(",")
    if not q:
        return jsonify([])
    hits = []
    for r in st.archive.listing():
        if r["ext"] not in exts:
            continue
        d = st.archive.read(r["name"])
        i = d.find(q)
        if i >= 0:
            line = d.count(b"\n", 0, i) + 1
            hits.append({"name": r["name"], "line": line, "count": d.count(q)})
    return jsonify(hits)
