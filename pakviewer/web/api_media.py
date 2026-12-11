"""Audio and movie streaming.

Decoded audio (WAV) and decompressed movie streams are cached on disk so the browser can
seek with HTTP range requests.
"""
from __future__ import annotations

import hashlib
import os

from flask import Blueprint, abort, jsonify, request, send_file

from ..archive.pak import source_name
from ..formats import audio, movie
from .common import read_or_404, state

bp = Blueprint("media", __name__, url_prefix="/api")


def _cache_path(kind: str, name: str, extra: str = "") -> tuple[str, str]:
    st = state()
    e = st.archive.entry(name, request.args.get("source") or None)
    if e is None:
        abort(404)
    src = source_name(e)
    key = hashlib.sha1(f"{src}|{e.name}|{e.size}|{getattr(e, 'start', 0)}|{getattr(e, 'mtime', 0)}|{extra}".encode()).hexdigest()[:16]
    d = os.path.join(st.cache_dir, kind)
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, f"{key}_{e.name}"), e.name


@bp.get("/audio/<name>")
def audio_wav(name):
    low = name.lower()
    rate = request.args.get("rate", type=int)
    path, real = _cache_path("wav", name, str(rate or ""))
    path += ".wav"
    if not os.path.exists(path):
        data = read_or_404(name)
        if low.endswith(".pcm"):
            wav = audio.pcm_to_wav(data)
        elif low.endswith(".snd"):
            wav = audio.snd_to_wav(data, rate or state().ctx.snd_rate(name)[0])
        else:
            abort(415, "not an audio file")
        tmp = path + ".part"
        with open(tmp, "wb") as f:
            f.write(wav)
        os.replace(tmp, path)
    return send_file(path, mimetype="audio/wav", conditional=True,
                     as_attachment=request.args.get("download") == "1",
                     download_name=os.path.splitext(real)[0] + ".wav")


@bp.get("/movie/<name>/stream")
def movie_stream(name):
    """Decompressed .mv bytes; decoded in the browser."""
    path, _ = _cache_path("mv", name)
    if not os.path.exists(path):
        data = read_or_404(name)
        tmp = path + ".part"
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
    return send_file(path, mimetype="application/octet-stream", conditional=True)


@bp.get("/movie/<name>/index")
def movie_index(name):
    path, _ = _cache_path("mv", name)
    idx_path = path + ".idx.json"
    if os.path.exists(idx_path):
        with open(idx_path) as f:
            return f.read(), 200, {"Content-Type": "application/json"}
    data = read_or_404(name)
    offs = movie.index_frames(data)
    import json

    js = json.dumps({"frames": len(offs), "offsets": offs})
    with open(idx_path, "w") as f:
        f.write(js)
    return js, 200, {"Content-Type": "application/json"}


@bp.get("/movies")
def movies():
    st = state()
    out = []
    for v in st.ctx.visual_table():
        out.append({**v, "exists": st.archive.exists(v["movie"]), "soundExists": st.archive.exists(v["sound"])})
    known = {v["movie"].lower() for v in out}
    for n in st.archive.names_with_ext("mv"):
        if n.lower() not in known:
            out.append({"movie": n, "sound": None, "rate": 22050, "exists": True, "soundExists": False})
    return jsonify(out)
