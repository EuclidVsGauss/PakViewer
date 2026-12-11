"""Editor: create files in the workspace directory and build patch paks from them.

Workspace files behave like loose files next to the game (the engine opens loose files
before searching paks), so a saved file immediately shadows the pak version in every view.
Nothing is ever written into the game directory.
"""
from __future__ import annotations

import base64
import io
import os

from flask import Blueprint, abort, jsonify, request, send_file

from ..archive.pak import is_pak_name, source_name, write_pak
from ..formats.generic import encode_text
from ..formats.registry import b64
from ..formats.sprite import encode_spr, write_act
from ..formats.tmp import encode_tmp
from .common import safe_name, state

bp = Blueprint("editor", __name__, url_prefix="/api/editor")


def _output_dir() -> str:
    d = os.path.join(os.path.dirname(state().workspace.rstrip("/")), "output")
    os.makedirs(d, exist_ok=True)
    return d


def _encode(body: dict) -> bytes:
    if "text" in body:
        return encode_text(body["text"].replace("\r\n", "\n").replace("\n", "\r\n"), body.get("encoding"))
    if "b64" in body:
        return base64.b64decode(body["b64"])
    if "act" in body:
        return write_act(body["act"]).encode("latin-1", "replace")
    if "spr" in body:
        frames = []
        for fr in body["spr"]["frames"]:
            pix = base64.b64decode(fr["pixels"])
            w, h = int(fr["w"]), int(fr["h"])
            if len(pix) != w * h:
                abort(400, f"frame pixel count {len(pix)} != {w}x{h}")
            frames.append({"w": w, "h": h, "ax": int(fr["ax"]), "ay": int(fr["ay"]),
                           "palette": [int(c) & 0xFFFF for c in fr.get("palette", [])], "pixels": pix,
                           "writePalette": fr.get("writePalette", True)})
        return encode_spr(frames)
    if "tmp" in body:
        m = dict(body["tmp"])
        for k in ("tiles", "cells", "attrs"):
            m[k] = base64.b64decode(m[k])
        m["sprites"] = [{**sp, "pixels": base64.b64decode(sp["pixels"])} for sp in m.get("sprites", [])]
        m["instances"] = m.get("instances", [])
        try:
            return encode_tmp(m)
        except (ValueError, KeyError) as exc:
            abort(400, f"invalid map: {exc}")
    abort(400, "nothing to encode (expected text, b64, act, spr or tmp)")


def _listing():
    st = state()
    out = []
    for n in sorted(os.listdir(st.workspace)):
        p = os.path.join(st.workspace, n)
        if not os.path.isfile(p) or n.startswith("."):
            continue
        shadows = [source_name(c) for c in st.archive.index.get(n.lower(), []) if source_name(c) != "workspace"]
        out.append({"name": n, "size": os.path.getsize(p), "shadows": shadows})
    return out


@bp.get("/workspace")
def workspace():
    st = state()
    outs = sorted(os.listdir(_output_dir()))
    return jsonify({"dir": st.workspace, "files": _listing(), "useWorkspace": st.use_workspace,
                    "outputDir": _output_dir(), "outputs": outs})


@bp.post("/save")
def save():
    st = state()
    body = request.get_json(force=True) or {}
    name = safe_name(body.get("name"))
    data = _encode(body)
    path = os.path.join(st.workspace, name)
    if os.path.exists(path) and not body.get("overwrite"):
        return jsonify({"error": "exists", "message": f"{name} already exists in the workspace"}), 409
    with open(path, "wb") as f:
        f.write(data)
    st.reload()
    return jsonify({"saved": name, "size": len(data), "files": _listing()})


@bp.post("/encode")
def encode():
    """Encode without saving; returns the file for download."""
    body = request.get_json(force=True) or {}
    name = safe_name(body.get("name") or "file.bin")
    return send_file(io.BytesIO(_encode(body)), mimetype="application/octet-stream", as_attachment=True,
                     download_name=name)


@bp.delete("/workspace/<name>")
def delete(name):
    st = state()
    name = safe_name(name)
    path = os.path.join(st.workspace, name)
    if not os.path.isfile(path):
        abort(404)
    os.remove(path)
    st.reload()
    return jsonify({"deleted": name, "files": _listing()})


@bp.get("/workspace/<name>")
def download(name):
    st = state()
    name = safe_name(name)
    path = os.path.join(st.workspace, name)
    if not os.path.isfile(path):
        abort(404)
    return send_file(path, as_attachment=True, download_name=name)


@bp.post("/build-pak")
def build_pak():
    st = state()
    body = request.get_json(force=True) or {}
    name = safe_name(body.get("name") or "hpatch.001")
    if not is_pak_name(name):
        name += ".pak"
    wanted = body.get("files") or [f["name"] for f in _listing()]
    files = []
    for n in wanted:
        n = safe_name(n)
        p = os.path.join(st.workspace, n)
        if not os.path.isfile(p):
            abort(400, f"{n} is not in the workspace")
        with open(p, "rb") as f:
            files.append((n, f.read()))
    if not files:
        abort(400, "workspace is empty")
    out = os.path.join(_output_dir(), name)
    info = write_pak(out, files, compress=bool(body.get("compress", True)))
    return jsonify({"pak": name, "path": out, "entries": info})


@bp.get("/output/<name>")
def output(name):
    name = safe_name(name)
    path = os.path.join(_output_dir(), name)
    if not os.path.isfile(path):
        abort(404)
    return send_file(path, as_attachment=True, download_name=name)


# ------------------------------------------------------------------ map editor library
@bp.get("/library")
def library():
    """Index of all ground tiles and background sprites across the enabled .tmp files."""
    lib = state().ctx.tile_library()
    return jsonify({
        "tileCount": len(lib["tiles"]) // 512,
        "maps": lib["maps"],
        "sprites": [{"id": s["id"], "w": s["w"], "h": s["h"], "cx": s["cx"], "cy": s["cy"], "overlay": s["overlay"],
                     "hasShadow": s["hasShadow"], "maps": s["maps"], "uses": s["uses"]} for s in lib["sprites"]],
    })


@bp.get("/library/tiles")
def library_tiles():
    lib = state().ctx.tile_library()
    total = len(lib["tiles"]) // 512
    start = max(0, request.args.get("start", 0, type=int))
    count = max(0, min(request.args.get("count", 1024, type=int), 8192, total - start))
    return jsonify({"start": start, "count": count, "tiles": b64(bytes(lib["tiles"][start * 512:(start + count) * 512]))})


@bp.get("/library/sprites")
def library_sprites():
    lib = state().ctx.tile_library()
    out = []
    for part in (request.args.get("ids") or "").split(","):
        if part.strip().isdigit() and int(part) < len(lib["sprites"]):
            sp = lib["sprites"][int(part)]
            out.append({**{k: v for k, v in sp.items() if k != "pixels"}, "pixels": b64(sp["pixels"])})
    return jsonify({"sprites": out})
