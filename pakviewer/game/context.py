"""Cross-file knowledge: which act uses which sprite, sound sample rates, scenes per map ...

Everything is computed lazily from the archive and dropped on ``invalidate()`` (called when
the set of enabled paks or the workspace changes).
"""
from __future__ import annotations

import functools
import re
import threading

from ..archive.pak import Archive
from ..formats.generic import decode_text
from ..formats.sprite import parse_act, parse_spr
from ..formats.tmp import parse_tmp_raw
from . import scene as scene_mod


def _cached(fn):
    @functools.wraps(fn)
    def wrapper(self, *a):
        key = (fn.__name__,) + a
        with self._lock:
            if key in self._memo:
                return self._memo[key]
        val = fn(self, *a)
        with self._lock:
            self._memo[key] = val
        return val

    return wrapper


class GameContext:
    def __init__(self, archive: Archive):
        self.archive = archive
        self._memo: dict = {}
        self._lock = threading.Lock()

    def invalidate(self):
        with self._lock:
            self._memo.clear()

    def text(self, name: str) -> str | None:
        if not self.archive.exists(name):
            return None
        return decode_text(self.archive.read(name))

    # ------------------------------------------------------------------ acts / sprites
    @_cached
    def act_index(self) -> dict[str, dict]:
        out = {}
        for n in self.archive.names_with_ext("act"):
            try:
                a = parse_act(decode_text(self.archive.read(n)))
                out[n.lower()] = {"name": n, "spr": a["spr"], "actions": [x["name"] for x in a["actions"]]}
            except Exception as exc:  # noqa: BLE001
                out[n.lower()] = {"name": n, "spr": "", "actions": [], "error": str(exc)}
        return out

    @_cached
    def script_commands(self) -> dict[str, dict]:
        """script-e.txt sections parsed with the scene parser (scripts use the same commands)."""
        t = self.text("script-e.txt")
        return scene_mod.parse_scenes(t) if t else {}

    @_cached
    def act_roles(self) -> dict[str, dict]:
        """How each act is used by scene.txt and script-e.txt, classified by UserFlag.

        lower act name -> {"roles": [...], "flags": {hex word: count}, "uses": n}. Roles:
        characters (playable), enemies, npcs (non-hostile), chests, objects, effects. See
        scene_mod.role_for_command for the rules.
        """
        out: dict[str, dict] = {}

        def add(act: str, role: str, flags=None):
            r = out.setdefault(act.lower(), {"roles": set(), "flags": {}, "uses": 0})
            r["roles"].add(role)
            r["uses"] += 1
            if isinstance(flags, int):
                k = f"{flags:x}"
                r["flags"][k] = r["flags"].get(k, 0) + 1

        for scenes in (self.scenes(), self.script_commands()):
            for sc in scenes.values():
                for c in sc["commands"]:
                    role = scene_mod.role_for_command(c)
                    act = c.get("act")
                    if not role or not isinstance(act, str) or not act:
                        continue
                    if act.lower().endswith(".act"):
                        add(act, role, c.get("flags"))
                    elif act.lower() in scene_mod.CHARACTER_ACTS:
                        for a in scene_mod.CHARACTER_ACTS[act.lower()]:
                            add(a + ".act", "characters", c.get("flags"))
        # party members' acts and the world-map avatar
        for a in [x for acts in scene_mod.CHARACTER_ACTS.values() for x in acts] + ["wtoby"]:
            out.setdefault(a.lower() + ".act", {"roles": set(), "flags": {}, "uses": 0})["roles"].add("characters")
        # spell / effect animations are loaded by number ("%d.act")
        for n in self.archive.names_with_ext("act"):
            if re.match(r"^\d+\.act$", n, re.I):
                out.setdefault(n.lower(), {"roles": set(), "flags": {}, "uses": 0})["roles"].add("effects")
        for r in out.values():
            r["roles"] = sorted(r["roles"])
        return out

    def acts_using_spr(self, spr: str) -> list[str]:
        low = spr.lower()
        return [v["name"] for v in self.act_index().values() if v["spr"].lower() == low]

    # ------------------------------------------------------------------ sounds
    @_cached
    def sfx_table(self) -> dict[str, list]:
        """sfx.txt: '<id> <file.snd> <rate>' -> {file: [rate, [ids]]}."""
        out: dict[str, list] = {}
        t = self.text("sfx.txt") or ""
        for line in t.splitlines():
            p = line.split()
            if len(p) >= 3 and p[0].isdigit():
                rec = out.setdefault(p[1].lower(), [int(p[2]), []])
                rec[1].append(int(p[0]))
        return out

    @_cached
    def visual_table(self) -> list[dict]:
        out = []
        t = self.text("visual.txt") or ""
        for line in t.splitlines():
            p = line.split()
            if len(p) >= 3 and p[0] != "end":
                out.append({"movie": p[0], "sound": p[1], "rate": int(p[2])})
        return out

    def snd_rate(self, name: str) -> tuple[int, list[str]]:
        low = name.lower()
        rec = self.sfx_table().get(low)
        if rec:
            return rec[0], [f"sfx.txt id {i}" for i in rec[1]]
        for v in self.visual_table():
            if v["sound"].lower() == low:
                return v["rate"], [f"visual.txt soundtrack of {v['movie']}"]
        return 22050, []

    def movie_sound(self, name: str) -> tuple[str | None, int]:
        for v in self.visual_table():
            if v["movie"].lower() == name.lower():
                return v["sound"], v["rate"]
        return None, 22050

    def music_refs(self, name: str) -> list[str]:
        m = re.match(r"track(\d+)\.pcm", name.lower())
        if not m:
            return []
        track = int(m.group(1))
        return [f"#{s['name']}" for s in self.scenes().values() if s["meta"].get("music") == track][:200]

    # ------------------------------------------------------------------ scenes
    @_cached
    def scenes(self) -> dict[str, dict]:
        t = self.text("scene.txt")
        return scene_mod.parse_scenes(t) if t else {}

    def scenes_using_map(self, tmp: str) -> list[str]:
        low = tmp.lower()
        return [n for n, s in self.scenes().items() if str(s["meta"].get("map", "")).lower() == low]

    @_cached
    def outfits(self) -> dict[str, int]:
        """SpriteOutfitLevel per character from default.txt."""
        t = self.text("default.txt") or ""
        toks = t.split()
        out = {}
        i = 0
        while i < len(toks):
            nm = toks[i]
            if nm in scene_mod.CHARACTER_ACTS and i + 22 < len(toks):
                try:
                    out[nm] = int(toks[i + 22])
                except ValueError:
                    pass
                i += 23
            elif nm == "end":
                break
            else:
                i += 1
        return out

    # ------------------------------------------------------------------ map editor library
    @_cached
    def tile_library(self) -> dict:
        """Every ground tile and background sprite of every enabled .tmp, de-duplicated.

        tiles: bytearray of 512-byte RGB565 tiles; sprites: list of sprite dicts (bytes pixels)
        with usage counts; maps: per map the library ids of its own tiles and sprites.
        """
        tiles = bytearray()
        tile_ids: dict[bytes, int] = {}
        sprites: list[dict] = []
        sprite_ids: dict[tuple, int] = {}
        maps = []
        for n in self.archive.names_with_ext("tmp"):
            try:
                m = parse_tmp_raw(self.archive.read(n))
            except Exception:  # noqa: BLE001 - skip broken maps
                continue
            mt = []
            for i in range(m["tileCount"]):
                t = m["tiles"][i * 512:(i + 1) * 512]
                tid = tile_ids.get(t)
                if tid is None:
                    tid = tile_ids[t] = len(tile_ids)
                    tiles += t
                mt.append(tid)
            ms = []
            uses = [0] * len(m["sprites"])
            for inst in m["instances"]:
                if 0 <= inst["sprite"] < len(uses):
                    uses[inst["sprite"]] += 1
            for k, sp in enumerate(m["sprites"]):
                key = (sp["w"], sp["h"], sp["cx"], sp["cy"], sp["overlay"], sp["pixels"], tuple(sp["palette"]))
                sid = sprite_ids.get(key)
                if sid is None:
                    sid = sprite_ids[key] = len(sprites)
                    sprites.append({**sp, "id": sid, "maps": [], "uses": 0})
                if n not in sprites[sid]["maps"]:
                    sprites[sid]["maps"].append(n)
                sprites[sid]["uses"] += uses[k]
                ms.append(sid)
            maps.append({"name": n, "w": m["w"], "h": m["h"], "tiles": mt, "sprites": ms})
        return {"tiles": tiles, "sprites": sprites, "maps": maps}

    # ------------------------------------------------------------------ items / flags
    @_cached
    def item_table(self) -> dict[int, dict]:
        """item00.txt:
        id, 19-digit equip flags, price, "name", "description", "..." then stats. '|' is a line break."""
        out = {}
        t = self.text("item00.txt") or ""
        for m in re.finditer(r'(?m)^\s*(\d+)\s+(\d{19})\s+(-?\d+)\s+"([^"]*)"\s+"([^"]*)"', t):
            desc = m.group(5).replace("|", " ").strip()
            # '|' also breaks words ("SUPERSTI|TION"); the description usually repeats the name in brackets
            br = re.match(r"\[([^\]]+)\]", desc)
            name = br.group(1).strip() if br else m.group(4).replace("|", " ").strip()
            out[int(m.group(1))] = {"name": name, "description": desc, "price": int(m.group(3))}
        return out

    @_cached
    def bestiary(self) -> list[dict]:
        """Every act placed as an enemy (scene.txt / script-e.txt), with the stats the engine reads.

        Stats are '@name value' lines of the act:
        @hp @mp @power @speed @tohit @guard @eye @addexp; a missing one reads as 0. Resistances
        (@res-f/-i/-li/-w/-la) are read by the 0x7d22 handler; a value <= 0 counts as 0. @magic is the
        spell's item id. On death a unit placed with
        UserFlag::DROPS_ITEM picks one @item entry at random; 0 drops nothing.
        frame: the first 'stand' frame facing south.
        """
        roles = self.act_roles()
        items = self.item_table()
        # gold piles: item group 1, the next number is the amount
        gold = {int(m.group(1)): int(m.group(2)) for m in re.finditer(
            r'(?m)^\s*(\d+)\s+\d{19}\s+-?\d+\s+"[^"]*"\s+"[^"]*"\s+"[^"]*"\s+1\s+(-?\d+)', self.text("item00.txt") or "")}

        def item_name(i):
            if i in gold:
                return f"{gold[i]} GOLD"
            return items.get(i, {}).get("name")

        out = []
        for low, r in sorted(roles.items()):
            if "enemies" not in r["roles"] or not self.archive.exists(low):
                continue
            try:
                act = parse_act(decode_text(self.archive.read(low)))
            except Exception:  # noqa: BLE001 - unreadable act: skip
                continue
            name = self.archive.entry(low).name
            props = act["props"]

            def first(key):
                v = props.get(key)
                return v[0] if v else 0

            stats = {k: first(k) for k in ("hp", "mp", "power", "speed", "tohit", "guard", "eye", "addexp")}
            res = {k: max(0, first(p)) for k, p in (("fire", "res-f"), ("ice", "res-i"), ("lightning", "res-li"),
                                                     ("wind", "res-w"), ("land", "res-la"))}
            magic_id = first("magic")
            magic = {"id": magic_id, "name": items.get(magic_id, {}).get("name")} if magic_id > 0 else None
            slots = props.get("item") or []
            counts: dict[int, int] = {}
            for i in slots:
                counts[i] = counts.get(i, 0) + 1
            drops = [{"id": i, "name": item_name(i) if i > 0 else None, "count": n}
                     for i, n in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))]
            flags = [(int(k, 16), n) for k, n in r["flags"].items()]
            frame = None
            if act["spr"] and self.archive.exists(act["spr"]):
                try:
                    spr = parse_spr(self.archive.read(act["spr"]))
                    stand = next((a for a in act["actions"] if a["name"] == "stand" and a["frames"]), None) \
                        or next((a for a in act["actions"] if a["frames"]), None)
                    total, fpd = len(spr["frames"]), act["framesPerDir"]
                    dirs = max(1, total // fpd) if fpd > 0 and total else 1
                    if stand:
                        idx = stand["frames"][0] + (7 * fpd if dirs > 7 else 0)  # 7 = south (player.js DIR_SOUTH)
                        frame = spr["frames"][idx] if 0 <= idx < total else None
                except Exception:  # noqa: BLE001 - broken sprite: no picture
                    frame = None
            out.append({
                "name": name, "spr": act["spr"], "hasStats": "hp" in props, "stats": stats, "res": res,
                "magic": magic, "drops": drops, "slots": len(slots), "placements": r["uses"],
                "dropPlacements": sum(n for f, n in flags if f & 0x400),          # UserFlag::DROPS_ITEM
                "statusImmunePlacements": sum(n for f, n in flags if f & 0x400000),  # UserFlag::STATUS_IMMUNE
                # AI_CASTER_3..5: the only AI types that cast @magic
                "casterPlacements": sum(n for f, n in flags if 0xC0000 <= (f & 0x1C0000) <= 0x140000),
                "frame": frame,
            })
        return out

    @_cached
    def flag_index(self) -> dict[int, list[str]]:
        """Which scenes (#scene) and scripts (script #N) test or set each game flag."""
        idx: dict[int, set] = {}
        for name, s in self.scenes().items():
            for c in s["commands"]:
                if c["cmd"] == "if":
                    idx.setdefault(c["flag"], set()).add(f"scene #{name}")
                elif c["cmd"] == "check" and isinstance(c.get("flag"), int):
                    idx.setdefault(c["flag"], set()).add(f"scene #{name} (sets)")
        script = self.text("script-e.txt") or ""
        sec = None
        for line in script.splitlines():
            ln = line.strip()
            if ln.startswith("#"):
                sec = ln[1:].split()[0] if ln[1:].split() else None
                continue
            m = re.match(r"(if|check)\s+!?(\d+)", ln)
            if m and sec:
                idx.setdefault(int(m.group(2)), set()).add(f"script #{sec}" + (" (sets)" if m.group(1) == "check" else ""))
        return {k: sorted(v) for k, v in idx.items()}

    def flag_users(self, flag: int) -> list[str]:
        return self.flag_index().get(flag, [])[:12]

    # ------------------------------------------------------------------ text links
    def text_links(self, name: str, text: str) -> list[str]:
        """File names mentioned in a text file that exist in the archive (for clickable links)."""
        found = set()
        for m in re.finditer(r"[\w\-]+\.(?:act|spr|tmp|snd|pcm|mv|bmp|txt|fnt)", text, re.I):
            if self.archive.exists(m.group(0)):
                found.add(m.group(0).lower())
        return sorted(found)
