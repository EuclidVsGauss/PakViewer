"""scene.txt parser

A scene starts with ``#name`` and runs until the next ``#``.
Each line is a command. ``if N`` / ``if !N`` test game flag N,
``elseif`` acts as "else", ``endif`` closes; ``check N V`` sets a flag while parsing.

``parse_scenes`` returns the raw command list per scene (with nesting info) and
``evaluate`` resolves the if/elseif blocks for a given flag set and converts the commands
into drawable objects in map pixel space.
"""
from __future__ import annotations

import re

# command -> list of (field name, type) ; types: s=str, d=int, x=hex
SCHEMAS: dict[str, list[tuple[str, str]]] = {
    "command": [("value", "d")],
    "camera": [("value", "d")],
    "talkbox": [("script", "d")],
    "door": [("act", "s"), ("x", "d"), ("y", "d"), ("unlockType", "x"), ("flag", "d")],
    "button": [("act", "s"), ("x", "d"), ("y", "d"), ("dir", "d"), ("flag", "d")],
    "movetile": [("act", "s"), ("x", "d"), ("y", "d"), ("dx", "d"), ("dy", "d"), ("flag1", "d"),
                 ("flag2", "d"), ("flag3", "d")],
    "check": [("flag", "d"), ("value", "d")],
    "music": [("track", "d")],
    "type": [("value", "d")],
    "viewport": [("value", "d")],
    "magic": [("value", "d")],
    "gate": [("x1", "d"), ("y1", "d"), ("x2", "d"), ("y2", "d"), ("scene", "s"), ("tx", "d"), ("ty", "d")],
    "gate0": [("x1", "d"), ("y1", "d"), ("x2", "d"), ("y2", "d"), ("scene", "s"), ("tx", "d"), ("ty", "d")],
    "anibg": [("act", "s"), ("action", "s"), ("x", "d"), ("y", "d"), ("layer", "d")],
    "cloud": [("spr", "s"), ("act", "s"), ("x1", "d"), ("y1", "d"), ("x2", "d"), ("y2", "d"), ("max", "d")],
    "map": [("tmp", "s")],
    "user": [("act", "s"), ("x", "d"), ("y", "d"), ("flags", "x")],
    "talker": [("act", "s"), ("x", "d"), ("y", "d"), ("flags", "x"), ("script", "d")],
    "user0": [("act", "s"), ("x", "d"), ("y", "d"), ("flags", "x"), ("deathScript", "d")],
    "box0": [("act", "s"), ("x", "d"), ("y", "d"), ("dir", "d"), ("flag", "d")],
    "box": [("act", "s"), ("x", "d"), ("y", "d"), ("dir", "d")],
    "noise": [("sfx", "d")],
    "item": [("x", "d"), ("y", "d"), ("item", "d")],
    "switch": [("act", "s"), ("x", "d"), ("y", "d"), ("dir", "d"), ("flag", "d"), ("permanent", "d")],
    "rect": [("x1", "d"), ("y1", "d"), ("x2", "d"), ("y2", "d"), ("script", "d"), ("flag", "d")],
    "step": [("value", "d")],
    "boss": [("act", "s"), ("x", "d"), ("y", "d"), ("flag1", "d"), ("flag2", "d")],
}

# Characters: per outfit level (battle, town) act.
CHARACTER_ACTS = {
    "rick": ["rick1b", "rick1t", "rick2b", "rick2t", "rick3b", "rick3t", "rick4b", "rickbt"],
    "armi": ["armi1b", "armi1t", "armi2b", "armi2t", "armi3b", "armi3t", "armi3b", "armi3t"],
    "bar": ["bar1b", "bar1t", "bar2b", "bar2t", "bar3b", "bar3t", "bar3b", "bar3t"],
    "meil": ["meil1b", "meil1t", "meil2b", "meil2t", "meil3b", "meil3t", "meil3b", "meil3t"],
    "enlike": ["enli1b", "enli1t", "enli2b", "enli2t", "enli3b", "enli3t", "enli3b", "enli3t"],
    "aris": ["aris1b", "aris1t", "aris2b", "aris2t", "aris3b", "aris3t", "aris3b", "aris3t"],
    "sha": ["sha1b", "sha1t", "sha2b", "sha2t", "sha3b", "sha3t", "sha3b", "sha3t"],
    "dov": ["dov1b", "dov1t", "dov2b", "dov2t", "dov3b", "dov3t", "dov3b", "dov3t"],
    "varcu": ["varcu1b", "varcu1t", "varcu2b", "varcu2t", "varcu3b", "varcu3t", "varcu3b", "varcu3t"],
    "snaik": ["snaik1b", "snaik1t", "snaik2b", "snaik2t", "snaik3b", "snaik3t", "snaik4b", "snaik4t"],
}

BOX_ACTIONS = ["fstand", "bstand", "lstand", "rstand", "fopened", "bopened", "lopened", "ropened"]
SWITCH_STAND = ["fstand", "bstand", "lstand", "rstand"]
SWITCH_OPEN = ["fopened", "bopened", "lopened", "ropened"]


# UserFlag
SIDE_MASK, SIDE_ENEMY, SIDE_PLAYER = 0x3, 0x1, 0x2
KIND_MASK, KIND_PARTY = 0x70, 0x10
WORLDMAP_CHARACTER = 0x200000
OBJECT_COMMANDS = ("door", "switch", "button", "movetile", "anibg", "cloud")


def role_for_user_flags(flags) -> str:
    """characters / enemies / npcs for the flag word of a user, talker or user0 line."""
    if not isinstance(flags, int):
        return "npcs"
    if (flags & SIDE_MASK) == SIDE_PLAYER or (flags & KIND_MASK) == KIND_PARTY or flags & WORLDMAP_CHARACTER:
        return "characters"
    if (flags & SIDE_MASK) == SIDE_ENEMY:
        return "enemies"
    return "npcs"


def role_for_command(c: dict) -> str | None:
    """Role of the act a scene/script command places: units by their UserFlag side and kind,
    box/box0 are chests (KIND_OPEN), boss is an enemy, door/switch/button/... are objects."""
    cmd = c["cmd"]
    if cmd in ("user", "talker", "user0"):
        return role_for_user_flags(c.get("flags"))
    if cmd in ("box", "box0"):
        return "chests"
    if cmd == "boss":
        return "enemies"
    if cmd in OBJECT_COMMANDS:
        return "objects"
    return None


def _conv(tok: str, typ: str):
    if typ == "s":
        return tok
    try:
        return int(tok, 16) if typ == "x" else int(tok)
    except ValueError:
        return tok


def parse_scenes(text: str) -> dict[str, dict]:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    scenes: dict[str, dict] = {}
    cur = None
    for lineno, raw in enumerate(text.split("\n"), 1):
        line = raw.strip()
        if not line:
            continue
        if line.startswith("#"):
            name = line[1:].split()[0] if line[1:].split() else ""
            cur = {"name": name, "line": lineno, "commands": []}
            scenes[name] = cur
            continue
        if cur is None:
            continue
        if line.startswith(";"):
            cur["commands"].append({"cmd": ";", "text": line, "line": lineno})
            continue
        toks = line.split(";")[0].split()
        if not toks:
            continue
        cmd, args = toks[0], toks[1:]
        entry = {"cmd": cmd, "line": lineno, "text": line}
        if cmd == "if":
            a = args[0] if args else "0"
            entry["negate"] = a.startswith("!")
            entry["flag"] = int(re.sub(r"\D", "", a) or 0)
        elif cmd in SCHEMAS:
            for (fname, typ), tok in zip(SCHEMAS[cmd], args):
                entry[fname] = _conv(tok, typ)
        elif cmd not in ("elseif", "endif"):
            entry["unknown"] = True
        cur["commands"].append(entry)
    for s in scenes.values():
        meta = {}
        for c in s["commands"]:
            if c["cmd"] in ("map", "type", "music", "viewport", "magic", "command", "camera") and c["cmd"] not in meta:
                meta[c["cmd"]] = c.get("tmp", c.get("value", c.get("track")))
        s["meta"] = meta
    return scenes


def evaluate(scene: dict, flags: dict[int, int] | None = None, show_all: bool = False) -> list[dict]:
    """Walk the command list like the engine does, returning commands with an ``active`` flag.

    With ``show_all`` every command is active (all branches shown), but its condition stack
    is still reported in ``cond``.
    """
    flags = dict(flags or {})
    out = []
    # stack of [executing_parent, branch_taken, currently_executing, description]
    stack: list[list] = []
    executing = True
    for c in scene["commands"]:
        cmd = c["cmd"]
        if cmd == ";":
            continue
        if cmd == "if":
            val = flags.get(c["flag"], 0)
            take = (val != 0) != c["negate"]
            desc = ("!" if c["negate"] else "") + str(c["flag"])
            stack.append([executing, take, desc])
            executing = executing and take
            continue
        if cmd == "elseif":
            if stack:
                parent, taken, desc = stack[-1]
                stack[-1] = [parent, True, "not " + desc]
                executing = parent and not taken
            continue
        if cmd == "endif":
            if stack:
                executing = stack.pop()[0]
            continue
        cond = [s[2] for s in stack]
        active = executing or show_all
        if executing and cmd == "check":
            flags[c["flag"]] = c["value"]
        item = dict(c)
        item["active"] = active
        item["live"] = executing
        item["cond"] = cond
        out.append(item)
    return out


def character_act(name: str, outfit: int, town: bool) -> str | None:
    acts = CHARACTER_ACTS.get(name)
    if not acts:
        return None
    outfit = max(0, min(outfit, 3))
    return acts[outfit * 2 + (1 if town else 0)] + ".act"


def drawables(cmds: list[dict], map_type: int, outfits: dict[str, int], town_override: bool | None = None) -> list[dict]:
    """Turn evaluated commands into objects with map pixel positions.

    Positions follow the engine's Process*/DrawSprite calls: most objects draw at
    ((x+1)*16, (y+1)*16); animated backgrounds at (x*16, y*16).
    """
    town = (map_type == 1) if town_override is None else town_override
    objs = []
    for c in cmds:
        if not c.get("active"):
            continue
        cmd = c["cmd"]
        o = {"cmd": cmd, "line": c["line"], "text": c["text"], "cond": c["cond"], "live": c["live"]}
        if cmd in ("user", "talker", "user0"):
            act = c.get("act", "")
            if not act.lower().endswith(".act"):
                o["character"] = act
                act = character_act(act, outfits.get(act, 0), town) or act
            o.update(kind="unit", act=act, action="stand", px=(c["x"] + 1) * 16, py=(c["y"] + 1) * 16,
                     depth=c["y"] * 16 + 0x1F0, shadowDepth=c["y"] * 16 + 0x1E0, dir=None,
                     flags=c.get("flags"))
        elif cmd in ("box0", "box"):
            d = c.get("dir", 0)
            o.update(kind="object", act=c["act"], action=BOX_ACTIONS[d % 8], px=(c["x"] + 1) * 16,
                     py=(c["y"] + 1) * 16, depth=(c["y"] + 1) * 16 + 0x1E0, shadowDepth=(c["y"] + 1) * 16)
        elif cmd == "door":
            o.update(kind="object", act=c["act"], action="fstand", px=(c["x"] + 1) * 16, py=(c["y"] + 1) * 16,
                     depth=(c["y"] + 1) * 16 + 0x1E0, shadowDepth=(c["y"] + 1) * 16)
        elif cmd == "switch":
            d = c.get("dir", 0) % 4
            o.update(kind="object", act=c["act"], action=SWITCH_STAND[d], altAction=SWITCH_OPEN[d],
                     px=(c["x"] + 1) * 16, py=(c["y"] + 1) * 16, depth=(c["y"] + 1) * 16 + 0x1E0, shadowDepth=(c["y"] + 1) * 16)
        elif cmd == "button":
            d = c.get("dir", 0) % 4
            o.update(kind="object", act=c["act"], action=SWITCH_STAND[d], px=(c["x"] + 1) * 16,
                     py=(c["y"] + 1) * 16, depth=(c["y"] + 1) * 16)
        elif cmd == "movetile":
            o.update(kind="object", act=c["act"], action="stand", px=c["x"] * 16 + 16, py=c["y"] * 16 + 16,
                     depth=c["y"] * 16 + 16)
        elif cmd == "anibg":
            layer = c.get("layer", 0)
            off = 0 if layer == 0 else 30 if layer == 1 else 60
            o.update(kind="anim", act=c["act"], action=c["action"], px=c["x"] * 16, py=c["y"] * 16,
                     depth=(c["y"] + off) * 16)
        elif cmd == "boss":
            o.update(kind="object", act=c["act"], action="stand1", px=(c["x"] + 1) * 16, py=(c["y"] + 1) * 16,
                     depth=(c["y"] + 1) * 16 + 0x3C0)
        elif cmd in ("gate", "gate0", "rect"):
            o.update(kind="area", x1=(c["x1"] + 1) * 16, y1=(c["y1"] + 1) * 16, x2=(c["x2"] + 2) * 16,
                     y2=(c["y2"] + 2) * 16, target=c.get("scene"), script=c.get("script"))
        elif cmd == "item":
            o.update(kind="marker", px=(c["x"] + 1) * 16, py=(c["y"] + 1) * 16, label=f"item {c.get('item')}")
        elif cmd == "cloud":
            o.update(kind="marker", px=(c["x1"] + 1) * 16, py=(c["y1"] + 1) * 16, act=c.get("act"),
                     label=f"cloud {c.get('spr')}")
        else:
            continue
        objs.append(o)
    return objs
