"""Linked ("smart") views: acts with their sprites, maps with scenes, scene composition."""
from __future__ import annotations

from flask import Blueprint, abort, jsonify, request

from ..formats.generic import decode_text
from ..formats.sprite import DIRECTIONS, parse_act, parse_spr
from ..formats.tmp import parse_tmp
from ..game import scene as scene_mod
from .common import read_or_404, state

bp = Blueprint("smart", __name__, url_prefix="/api/smart")


@bp.get("/acts")
def acts():
    st = state()
    idx = st.ctx.act_index()
    roles = st.ctx.act_roles()
    sprs = {n.lower() for n in st.archive.names_with_ext("spr")}
    rows = []
    for v in sorted(idx.values(), key=lambda r: r["name"].lower()):
        r = roles.get(v["name"].lower()) or {"roles": [], "flags": {}, "uses": 0}
        rows.append({**v, "sprExists": v["spr"].lower() in sprs, "roles": r["roles"] or ["unplaced"],
                     "userFlags": r["flags"], "uses": r["uses"]})
    return jsonify(rows)


@bp.get("/act/<name>")
def act(name):
    """An act together with its decoded sprite sheet."""
    st = state()
    a = parse_act(decode_text(read_or_404(name)))
    spr = None
    if st.archive.exists(a["spr"]):
        spr = parse_spr(st.archive.read(a["spr"]))
    total = len(spr["frames"]) if spr else 0
    fpd = a["framesPerDir"]
    dirs = max(1, total // fpd) if fpd > 0 and total else 1
    return jsonify({"name": name, "act": a, "sprite": spr, "directionCount": dirs, "directions": DIRECTIONS})


@bp.get("/sprite/<name>")
def sprite(name):
    """A bare sprite sheet (no act): every frame becomes its own 1-frame action."""
    return jsonify({"name": name, "sprite": parse_spr(read_or_404(name))})


@bp.get("/bestiary")
def bestiary():
    """Enemy acts with stats, resistances, magic and drop table (GameContext.bestiary)."""
    return jsonify(state().ctx.bestiary())


@bp.get("/maps")
def maps():
    st = state()
    out = []
    for n in st.archive.names_with_ext("tmp"):
        out.append({"name": n, "scenes": st.ctx.scenes_using_map(n)})
    return jsonify(out)


@bp.get("/map/<name>")
def map_(name):
    st = state()
    m = parse_tmp(read_or_404(name))
    m["scenes"] = st.ctx.scenes_using_map(name)
    return jsonify({"name": name, "map": m})


@bp.get("/scenes")
def scenes():
    st = state()
    out = []
    for n, s in st.ctx.scenes().items():
        counts: dict[str, int] = {}
        for c in s["commands"]:
            counts[c["cmd"]] = counts.get(c["cmd"], 0) + 1
        out.append({"name": n, "line": s["line"], "meta": s["meta"], "counts": counts})
    return jsonify(out)


@bp.get("/scene/<name>")
def scene(name):
    st = state()
    s = st.ctx.scenes().get(name)
    if s is None:
        abort(404, "no such scene")
    flags = {}
    for part in (request.args.get("flags") or "").split(","):
        if "=" in part:
            k, v = part.split("=", 1)
            if k.strip().isdigit():
                flags[int(k)] = int(v or 0)
        elif part.strip().isdigit():
            flags[int(part)] = 1
    show_all = request.args.get("all") == "1"
    town = request.args.get("town")
    town_override = None if town in (None, "", "auto") else town == "1"
    cmds = scene_mod.evaluate(s, flags, show_all)
    map_type = int(s["meta"].get("type") or 0)
    objs = scene_mod.drawables(cmds, map_type, st.ctx.outfits(), town_override)
    for o in objs:
        if "act" in o and o["act"]:
            o["actExists"] = st.archive.exists(o["act"])
    flags_used = sorted({c["flag"] for c in s["commands"] if c["cmd"] == "if"})
    return jsonify({"name": name, "meta": s["meta"], "commands": cmds, "objects": objs,
                    "flagsUsed": flags_used, "mapExists": st.archive.exists(str(s["meta"].get("map", "")))})
