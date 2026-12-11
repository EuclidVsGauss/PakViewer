"""A small MCP server (stdio, JSON-RPC 2.0, standard library only) over the pakviewer parsers.

It lets another agent browse the game archives, export sprite sheets and maps as PNG, and write
new sprites, acts, maps and text files into the same ``workspace/`` the web editor uses (loose files
that shadow the paks), then bundle them into a patch pak in ``output/``. It never writes into the
game folder. Start it with ``python mcp.py --game-dir /path/to/game`` (see README).

Tools return JSON as text. PNG exports are written to the path the caller gives; ``preview: true``
also returns the image inline so a multimodal agent can look at it.
"""
from __future__ import annotations

import base64
import json
import os
import struct
import sys
import traceback
from collections import Counter

from . import formats  # noqa: F401  (registers handlers)
from .archive.pak import Archive, is_pak_name, source_name, write_pak
from .formats.generic import decode_text, encode_text
from .formats.registry import handler_for
from .formats.sprite import DIRECTIONS, encode_spr, parse_act, parse_spr, write_act
from .formats.tmp import encode_tmp, parse_tmp_raw
from .game import supertiles
from .game.context import GameContext
from .png import decode_png, encode_png

PROTOCOL = "2025-06-18"


# ----------------------------------------------------------------------------- colour helpers
def rgb565(c: int) -> tuple[int, int, int]:
    """Same expansion as static/js/lib/gfx.js."""
    r = (c >> 8) & 0xF8
    g = (c >> 3) & 0xFC
    b = (c << 3) & 0xF8
    return r | (r >> 5), g | (g >> 6), b | (b >> 5)


def to565(r: int, g: int, b: int) -> int:
    return ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)


def _median_cut(colors: Counter, n: int) -> list[int]:
    """Reduce weighted RGB565 colours to at most n RGB565 colours."""
    boxes = [list(colors.items())]
    while len(boxes) < n:
        boxes.sort(key=lambda b: len(b), reverse=True)
        box = boxes.pop(0)
        if len(box) < 2:
            boxes.append(box)
            break
        rgb = [(rgb565(c), k) for c, k in box]
        spans = [max(x[0][i] for x in rgb) - min(x[0][i] for x in rgb) for i in range(3)]
        ch = spans.index(max(spans))
        box.sort(key=lambda ck: rgb565(ck[0])[ch])
        total = sum(k for _, k in box)
        acc, cut = 0, 1
        for i, (_, k) in enumerate(box):
            acc += k
            if acc >= total / 2:
                cut = max(1, min(len(box) - 1, i + 1))
                break
        boxes += [box[:cut], box[cut:]]
    out = []
    for box in boxes:
        tot = sum(k for _, k in box) or 1
        r = sum(rgb565(c)[0] * k for c, k in box) // tot
        g = sum(rgb565(c)[1] * k for c, k in box) // tot
        b = sum(rgb565(c)[2] * k for c, k in box) // tot
        out.append(to565(r, g, b))
    return out


def quantize(images: list[tuple[int, int, bytes]], alpha_cut: int = 64, shadow_cut: int = 224):
    """RGBA images -> (palette, [indexed bytes]). alpha < alpha_cut -> 0 (transparent),
    alpha < shadow_cut -> 1 (the engine's 50 % shadow), else a palette colour (indices 2..255)."""
    counts: Counter = Counter()
    for w, h, px in images:
        for k in range(w * h):
            if px[4 * k + 3] >= shadow_cut:
                counts[to565(px[4 * k], px[4 * k + 1], px[4 * k + 2])] += 1
    cols = list(counts) if len(counts) <= 254 else _median_cut(counts, 254)
    lut = {c: i + 2 for i, c in enumerate(cols)}
    rgb = [rgb565(c) for c in cols]
    for c in counts:
        if c not in lut:
            r, g, b = rgb565(c)
            best = min(range(len(rgb)), key=lambda i: (rgb[i][0] - r) ** 2 + (rgb[i][1] - g) ** 2 + (rgb[i][2] - b) ** 2)
            lut[c] = best + 2
    out = []
    for w, h, px in images:
        ind = bytearray(w * h)
        for k in range(w * h):
            a = px[4 * k + 3]
            if a < alpha_cut:
                continue
            ind[k] = 1 if a < shadow_cut else lut[to565(px[4 * k], px[4 * k + 1], px[4 * k + 2])]
        out.append(bytes(ind))
    return [0, 0] + cols, out


def frame_rgba(fr: dict) -> bytes:
    pal = fr["palette"]
    pix = base64.b64decode(fr["pixels"]) if isinstance(fr["pixels"], str) else fr["pixels"]
    lut = [(0, 0, 0, 0), (0, 0, 0, 128)] + [rgb565(c) + (255,) for c in pal[2:256]]
    lut += [(0, 0, 0, 255)] * (256 - len(lut))
    return b"".join(bytes(lut[v]) for v in pix)


# ----------------------------------------------------------------------------- server
class Server:
    def __init__(self, game_dir: str, enabled: list[str] | None, workspace: str, output_dir: str):
        self.workspace = workspace
        self.output_dir = output_dir
        os.makedirs(workspace, exist_ok=True)
        self.archive = Archive(game_dir, enabled, workspace)
        self.ctx = GameContext(self.archive)

    def reload(self):
        self.archive.reload(self.archive.enabled)
        self.ctx.invalidate()

    # ------------------------------------------------------------------ helpers
    def _read(self, name: str) -> bytes:
        try:
            return self.archive.read(name)
        except FileNotFoundError:
            raise ValueError(f"{name} is not in the enabled paks, the game folder or the workspace") from None

    def _ws_path(self, name: str) -> str:
        name = (name or "").strip()
        if not name or "/" in name or "\\" in name or name.startswith(".") or len(name) > 255:
            raise ValueError(f"invalid file name {name!r} (pak entries are flat names like rick.spr)")
        name.encode("latin-1")
        return os.path.join(self.workspace, name)

    def _write_ws(self, name: str, data: bytes, overwrite: bool) -> dict:
        p = self._ws_path(name)
        if os.path.exists(p) and not overwrite:
            raise ValueError(f"{name} already exists in the workspace (pass overwrite: true)")
        with open(p, "wb") as f:
            f.write(data)
        self.reload()
        return {"saved": name, "size": len(data), "path": p}

    @staticmethod
    def _out_path(path: str) -> str:
        path = os.path.abspath(os.path.expanduser(path))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        return path

    def _png_result(self, path: str, w: int, h: int, rgba: bytes, info: dict, preview: bool):
        data = encode_png(w, h, rgba)
        path = self._out_path(path)
        with open(path, "wb") as f:
            f.write(data)
        info = {"png": path, "width": w, "height": h, **info}
        if preview:
            return [{"type": "text", "text": json.dumps(info, indent=1)},
                    {"type": "image", "data": base64.b64encode(data).decode(), "mimeType": "image/png"}]
        return info

    def _sprite_for(self, name: str):
        """(act or None, parsed spr) for an .act or .spr name."""
        if name.lower().endswith(".act"):
            act = parse_act(decode_text(self._read(name)))
            if not self.archive.exists(act["spr"]):
                raise ValueError(f"{name} uses {act['spr']}, which is missing")
            return act, parse_spr(self.archive.read(act["spr"]))
        return None, parse_spr(self._read(name))

    # ------------------------------------------------------------------ read tools
    def t_list_files(self, ext: str = "", contains: str = "", limit: int = 300, offset: int = 0):
        rows = self.archive.listing()
        if ext:
            exts = {e.lower().lstrip(".") for e in ext.split(",")}
            rows = [r for r in rows if r["ext"] in exts]
        if contains:
            rows = [r for r in rows if contains.lower() in r["name"].lower()]
        total = len(rows)
        rows = rows[offset:offset + limit]
        return {"total": total, "offset": offset, "enabled": self.archive.enabled,
                "files": [{"name": r["name"], "size": r["size"], "source": r["source"],
                           **({"shadows": r["shadowed"]} if r["shadowed"] else {})} for r in rows]}

    def t_describe(self, name: str, max_string: int = 300):
        data = self._read(name)
        h = handler_for(name)
        payload = h.parse(data, name, self.ctx)

        def trim(v):
            if isinstance(v, str) and len(v) > max_string:
                return f"<{len(v)} chars elided>"
            if isinstance(v, dict):
                return {k: trim(x) for k, x in v.items()}
            if isinstance(v, list):
                if len(v) > 64 and all(isinstance(x, (int, float)) for x in v):
                    return f"<list of {len(v)} numbers>"
                return [trim(x) for x in v[:200]] + ([f"<{len(v) - 200} more>"] if len(v) > 200 else [])
            return v

        e = self.archive.entry(name)
        return {"name": e.name, "label": h.label, "size": len(data), "source": source_name(e), **trim(payload)}

    def t_read_text(self, name: str):
        return {"name": name, "text": decode_text(self._read(name))}

    def t_search_text(self, query: str, exts: str = "txt,act,lst,bat", limit: int = 100):
        hits = []
        want = {e.strip().lower() for e in exts.split(",")}
        q = query.lower()
        for r in self.archive.listing():
            if r["ext"] not in want:
                continue
            for i, line in enumerate(decode_text(self.archive.read(r["name"])).splitlines()):
                if q in line.lower():
                    hits.append({"file": r["name"], "line": i + 1, "text": line.strip()[:200]})
                    if len(hits) >= limit:
                        return {"hits": hits, "truncated": True}
        return {"hits": hits, "truncated": False}

    def t_extract(self, name: str, out_path: str):
        data = self._read(name)
        p = self._out_path(out_path)
        with open(p, "wb") as f:
            f.write(data)
        return {"written": p, "size": len(data)}

    def t_get_act(self, name: str):
        act, spr = self._sprite_for(name)
        frames = [{"i": i, "w": f["w"], "h": f["h"], "ax": f["ax"], "ay": f["ay"], "ownPalette": f["ownPalette"]}
                  for i, f in enumerate(spr["frames"])]
        out = {"name": name, "frameCount": len(frames), "frames": frames}
        if act:
            fpd = act["framesPerDir"]
            out["act"] = act
            out["directionCount"] = max(1, len(frames) // fpd) if fpd > 0 else 1
            out["directions"] = DIRECTIONS
            out["frameRule"] = "sheet frame = direction * framesPerDir + step; action lists hold steps"
        return out

    def t_export_sprite_sheet(self, name: str, out_path: str, columns: int = 0, preview: bool = False):
        act, spr = self._sprite_for(name)
        frames = spr["frames"]
        if not frames:
            raise ValueError("the sprite has no frames")
        n = len(frames)
        fpd = act["framesPerDir"] if act and act["framesPerDir"] > 0 else 0
        cols = columns or (fpd if fpd and n % fpd == 0 else min(n, 8))
        rows = (n + cols - 1) // cols
        AX = max(f["ax"] for f in frames)
        AY = max(f["ay"] for f in frames)
        cw = max(1, AX + max(f["w"] - f["ax"] for f in frames))
        ch = max(1, AY + max(f["h"] - f["ay"] for f in frames))
        W, H = cols * cw, rows * ch
        img = bytearray(W * H * 4)
        for i, f in enumerate(frames):
            ox = (i % cols) * cw + AX - f["ax"]
            oy = (i // cols) * ch + AY - f["ay"]
            px = frame_rgba(f)
            for y in range(f["h"]):
                d = ((oy + y) * W + ox) * 4
                img[d:d + f["w"] * 4] = px[y * f["w"] * 4:(y + 1) * f["w"] * 4]
        info = {"cellWidth": cw, "cellHeight": ch, "columns": cols, "rows": rows, "anchorInCell": [AX, AY],
                "frames": n, "layout": "row-major; frame i at column i % columns, row i // columns",
                "shadow": "index 1 (50 % shadow) is exported as black with alpha 128"}
        if act:
            info.update({"act": {k: act[k] for k in ("spr", "dx", "dy", "framesPerDir", "actions", "props")}})
            if fpd and cols == fpd:
                info["rowDirections"] = DIRECTIONS[:rows] if rows <= 8 else None
        info["reimport"] = {"frame_w": cw, "frame_h": ch, "anchor_x": AX, "anchor_y": AY}
        return self._png_result(out_path, W, H, bytes(img), info, preview)

    def t_map_info(self, name: str, include_cells: bool = False, brushes: int = 40):
        m = parse_tmp_raw(self._read(name))
        out = {"name": name, "w": m["w"], "h": m["h"], "tileCount": m["tileCount"],
               "pixelSize": [m["pixelW"], m["pixelH"]], "spriteCount": len(m["sprites"]),
               "sprites": [{"i": i, "w": s["w"], "h": s["h"], "cx": s["cx"], "cy": s["cy"], "overlay": s["overlay"],
                            "hasShadow": s["hasShadow"]} for i, s in enumerate(m["sprites"])],
               "instances": m["instances"], "scenes": self.ctx.scenes_using_map(name),
               "attrBits": "bits 0-1 collision/sight, bits 2-3 see-through",
               "superTiles": supertiles.analyse(m, brushes)}
        attrs = Counter(m["attrs"])
        out["attrHistogram"] = {str(k): v for k, v in sorted(attrs.items())}
        if include_cells:
            c = supertiles.cells_of(m)
            w = m["w"]
            out["cells"] = [c[r * w:(r + 1) * w] for r in range(m["h"])]
            out["attrs"] = [list(m["attrs"][r * w:(r + 1) * w]) for r in range(m["h"])]
        return out

    def _tile_rgb(self, tiles: bytes, count: int) -> list[bytes]:
        out = []
        for t in range(count):
            vals = struct.unpack_from("<256H", tiles, t * 512)
            out.append(b"".join(bytes(rgb565(v) + (255,)) for v in vals))
        return out

    def t_render_map(self, name: str, out_path: str, sprites: bool = True, shadows: bool = True,
                     grid: bool = False, preview: bool = False):
        m = parse_tmp_raw(self._read(name))
        w, h = m["w"], m["h"]
        W, H = m["pixelW"], m["pixelH"]
        img = bytearray(b"\x00\x00\x00\xff" * (W * H))
        tiles = self._tile_rgb(m["tiles"], m["tileCount"])
        cells = supertiles.cells_of(m)
        for r in range(h):
            for c in range(w):
                t = cells[r * w + c]
                if 0 <= t < len(tiles):
                    tb = tiles[t]
                    for y in range(16):
                        d = (((r + 1) * 16 + y) * W + (c + 1) * 16) * 4
                        img[d:d + 64] = tb[y * 64:(y + 1) * 64]
        if sprites:
            items = []
            for inst in m["instances"]:
                s = m["sprites"][inst["sprite"]] if 0 <= inst["sprite"] < len(m["sprites"]) else None
                if not s:
                    continue
                items.append((inst["depth"], 0, inst, s))
                if shadows and s["hasShadow"]:
                    items.append((inst["y"] + 0.5, 1, inst, s))
            for _, kind, inst, s in sorted(items, key=lambda x: (x[0], x[1])):
                pal = s["palette"]
                x0, y0 = inst["x"] - s["cx"], inst["y"] - s["cy"]
                pix = s["pixels"]
                for y in range(s["h"]):
                    yy = y0 + y
                    if not 0 <= yy < H:
                        continue
                    row = pix[y * s["w"]:(y + 1) * s["w"]]
                    for x, v in enumerate(row):
                        xx = x0 + x
                        if v == 0 or not 0 <= xx < W or (v == 1) != (kind == 1):
                            continue
                        d = (yy * W + xx) * 4
                        if v == 1:
                            img[d], img[d + 1], img[d + 2] = img[d] >> 1, img[d + 1] >> 1, img[d + 2] >> 1
                        else:
                            img[d:d + 3] = bytes(rgb565(pal[v]))
        if grid:
            for x in range(16, W, 16):
                for y in range(H):
                    img[(y * W + x) * 4:(y * W + x) * 4 + 3] = b"\x40\x40\x40"
            for y in range(16, H, 16):
                img[y * W * 4:(y + 1) * W * 4] = b"\x40\x40\x40\xff" * W
        info = {"cellOrigin": "cell (row r, col c) is drawn at pixel ((c+1)*16, (r+1)*16); the map has a 16 px border",
                "instances": len(m["instances"])}
        return self._png_result(out_path, W, H, bytes(img), info, preview)

    def t_render_tileset(self, name: str, out_path: str, sheet_width: int = 0, preview: bool = False):
        m = parse_tmp_raw(self._read(name))
        n = m["tileCount"]
        tiles = self._tile_rgb(m["tiles"], n)
        if sheet_width:
            sheets = [{"origin": 0, "stride": sheet_width, "row0": 0, "rows": (n + sheet_width - 1) // sheet_width, "uses": 0}]
        else:
            sheets = supertiles.analyse(m, 0)["sheets"]
        W = max(s["stride"] for s in sheets) * 17 + 1 if sheets else 18
        H = sum(s["rows"] * 17 + 6 for s in sheets) + 1
        img = bytearray(b"\x30\x30\x30\xff" * (W * H))
        y0 = 0
        placed = []
        for s in sheets:
            placed.append({**s, "pngY": y0})
            for row in range(s["rows"]):
                for col in range(s["stride"]):
                    t = s["origin"] + (s["row0"] + row) * s["stride"] + col
                    if not 0 <= t < n:
                        continue
                    for y in range(16):
                        d = ((y0 + row * 17 + 1 + y) * W + col * 17 + 1) * 4
                        img[d:d + 64] = tiles[t][y * 64:(y + 1) * 64]
            y0 += s["rows"] * 17 + 6
            img[(y0 - 3) * W * 4:(y0 - 2) * W * 4] = b"\xa0\xa0\x40\xff" * W  # separator line
        info = {"sheets": placed,
                "layout": "sheets stacked top to bottom (a yellow line between them); in a sheet, tile "
                          "origin + (row0 + r)*stride + c sits at column c, row r, 17 px apart (1 px grid line), "
                          "starting at pngY"}
        return self._png_result(out_path, W, H, bytes(img), info, preview)

    def t_items(self, contains: str = "", limit: int = 400):
        rows = [{"id": k, **v} for k, v in sorted(self.ctx.item_table().items())
                if not contains or contains.lower() in (v["name"] + v["description"]).lower()]
        return {"items": rows[:limit], "total": len(rows)}

    # ------------------------------------------------------------------ write tools
    def t_write_text(self, name: str, text: str, overwrite: bool = False):
        data = encode_text(text.replace("\r\n", "\n").replace("\n", "\r\n"))
        return self._write_ws(name, data, overwrite)

    def t_import_sprite_sheet(self, png_path: str, spr_name: str, frame_w: int, frame_h: int,
                              frame_count: int = 0, anchor_x: int | None = None, anchor_y: int | None = None,
                              act_name: str = "", frames_per_dir: int = 0, actions: dict | None = None,
                              props: dict | None = None, dx: int = 0, dy: int = 0, overwrite: bool = False):
        with open(os.path.expanduser(png_path), "rb") as f:
            W, H, rgba = decode_png(f.read())
        cols, rows = W // frame_w, H // frame_h
        if cols < 1 or rows < 1:
            raise ValueError(f"the image ({W}x{H}) is smaller than one {frame_w}x{frame_h} frame")
        n = frame_count or cols * rows
        ax0 = frame_w // 2 if anchor_x is None else anchor_x
        ay0 = frame_h - 1 if anchor_y is None else anchor_y
        cells = []
        for i in range(n):
            cx, cy = (i % cols) * frame_w, (i // cols) * frame_h
            px = bytearray()
            for y in range(frame_h):
                d = ((cy + y) * W + cx) * 4
                px += rgba[d:d + frame_w * 4]
            # crop to the visible pixels; the anchor keeps its place
            xs = [k % frame_w for k in range(frame_w * frame_h) if px[4 * k + 3] >= 64]
            ys = [k // frame_w for k in range(frame_w * frame_h) if px[4 * k + 3] >= 64]
            if xs:
                x0, x1, y0, y1 = min(xs), max(xs) + 1, min(ys), max(ys) + 1
            else:
                x0, x1, y0, y1 = 0, 1, 0, 1
            cw, chh = x1 - x0, y1 - y0
            crop = bytearray()
            for y in range(y0, y1):
                crop += px[(y * frame_w + x0) * 4:(y * frame_w + x1) * 4]
            cells.append((cw, chh, bytes(crop), ax0 - x0, ay0 - y0))
        pal, indexed = quantize([(c[0], c[1], c[2]) for c in cells])
        frames = [{"w": c[0], "h": c[1], "ax": c[3], "ay": c[4], "palette": pal, "pixels": ind,
                   "writePalette": i == 0} for i, (c, ind) in enumerate(zip(cells, indexed))]
        res = {"spr": self._write_ws(spr_name, encode_spr(frames), overwrite), "frames": n,
               "colors": len(pal) - 2, "anchor": [ax0, ay0]}
        if act_name:
            fpd = frames_per_dir or n
            act = {"spr": spr_name, "dx": dx, "dy": dy, "framesPerDir": fpd,
                   "actions": [{"name": k, "frames": [int(x) for x in v]} for k, v in (actions or {"stand": list(range(fpd))}).items()],
                   "props": props or {}}
            res["act"] = self._write_ws(act_name, write_act(act).encode("latin-1", "replace"), overwrite)
            res["directions"] = (n // fpd) if fpd else 1
        return res

    def t_map_from_png(self, png_path: str, name: str, attr: int = 0, copy_sprites_from: str = "",
                       overwrite: bool = False):
        with open(os.path.expanduser(png_path), "rb") as f:
            W, H, rgba = decode_png(f.read())
        if W % 16 or H % 16:
            raise ValueError(f"the image must be a multiple of 16 px in both directions (got {W}x{H})")
        w, h = W // 16, H // 16
        tiles: dict[bytes, int] = {}
        cells = []
        for r in range(h):
            for c in range(w):
                vals = []
                for y in range(16):
                    d = ((r * 16 + y) * W + c * 16) * 4
                    for x in range(16):
                        p = d + 4 * x
                        vals.append(to565(rgba[p], rgba[p + 1], rgba[p + 2]))
                key = struct.pack("<256H", *vals)
                cells.append(tiles.setdefault(key, len(tiles)))
        if len(tiles) > 32767:
            raise ValueError("too many distinct tiles")
        m = {"w": w, "h": h, "tiles": b"".join(tiles), "cells": struct.pack(f"<{w * h}h", *cells),
             "attrs": bytes([attr & 0xFF]) * (w * h), "sprites": [], "instances": []}
        if copy_sprites_from:
            src = parse_tmp_raw(self._read(copy_sprites_from))
            m["sprites"] = src["sprites"]
        res = self._write_ws(name, encode_tmp(m), overwrite)
        return {**res, "w": w, "h": h, "tileCount": len(tiles),
                "note": "the image covers the cells only; the engine adds a 16 px border around the map"}

    def t_write_map(self, out_name: str, base: str = "", w: int = 0, h: int = 0, fill_tile: int = 0,
                    ops: list | None = None, overwrite: bool = False):
        if base:
            m = parse_tmp_raw(self._read(base))
        else:
            if not (w and h):
                raise ValueError("give a base map, or w and h for an empty map (tiles then come from tiles_from)")
            m = {"w": w, "h": h, "tileCount": 0, "tiles": b"", "cells": struct.pack(f"<{w * h}h", *([fill_tile] * (w * h))),
                 "attrs": bytes(w * h), "sprites": [], "instances": []}
        cells = supertiles.cells_of(m)
        attrs = bytearray(m["attrs"])
        cw, chh = m["w"], m["h"]
        tiles = bytearray(m["tiles"])
        sprites = list(m["sprites"])
        instances = [dict(i) for i in m["instances"]]
        if (w and w != cw) or (h and h != chh):
            nw, nh = w or cw, h or chh
            nc, na = [fill_tile] * (nw * nh), bytearray(nw * nh)
            for r in range(min(chh, nh)):
                for c in range(min(cw, nw)):
                    nc[r * nw + c] = cells[r * cw + c]
                    na[r * nw + c] = attrs[r * cw + c]
            cells, attrs, cw, chh = nc, na, nw, nh
        sheet_w = supertiles.analyse(m, 0)["sheetWidth"] if base else 6
        shift = 0  # stamps' first_tile is relative to the tile set appended by the last tiles_from
        log = []

        def inside(x, y):
            return 0 <= x < cw and 0 <= y < chh

        for op in ops or []:
            kind = op.get("op")
            x, y = int(op.get("x", 0)), int(op.get("y", 0))
            if kind == "tiles_from":
                src = parse_tmp_raw(self._read(op["map"]))
                start = len(tiles) // 512
                tiles += src["tiles"]
                log.append(f"appended {src['tileCount']} tiles of {op['map']} as {start}..{start + src['tileCount'] - 1}; "
                           "later stamps count first_tile from there")
                shift = start
                sheet_w = supertiles.analyse(src, 0)["sheetWidth"]
            elif kind == "sprites_from":
                src = parse_tmp_raw(self._read(op["map"]))
                log.append(f"appended {len(src['sprites'])} sprites of {op['map']} as {len(sprites)}..")
                sprites += src["sprites"]
            elif kind == "fill":
                for i in range(int(op.get("h", 1))):
                    for j in range(int(op.get("w", 1))):
                        if inside(x + j, y + i):
                            cells[(y + i) * cw + x + j] = int(op["tile"])
                            if "attr" in op:
                                attrs[(y + i) * cw + x + j] = int(op["attr"]) & 0xFF
            elif kind == "set":
                grid = op["tiles"] if isinstance(op.get("tiles"), list) else [[op["tile"]]]
                for i, row in enumerate(grid):
                    for j, t in enumerate(row):
                        if t is not None and inside(x + j, y + i):
                            cells[(y + i) * cw + x + j] = int(t)
            elif kind == "stamp":
                sw_, sh_ = int(op.get("w", sheet_w)), int(op.get("h", 4))
                stride = int(op.get("stride", sheet_w))
                first = shift + int(op["first_tile"])
                for i in range(sh_):
                    for j in range(sw_):
                        if inside(x + j, y + i):
                            cells[(y + i) * cw + x + j] = first + i * stride + j
            elif kind == "attr":
                for i in range(int(op.get("h", 1))):
                    for j in range(int(op.get("w", 1))):
                        if inside(x + j, y + i):
                            attrs[(y + i) * cw + x + j] = int(op["value"]) & 0xFF
            elif kind == "clear_instances":
                instances = []
            elif kind == "add_instance":
                instances.append({"x": x, "y": y, "layer": int(op.get("layer", 0)), "sprite": int(op["sprite"])})
            elif kind == "remove_instances":
                rm = set(int(i) for i in op["indices"])
                instances = [v for i, v in enumerate(instances) if i not in rm]
            else:
                raise ValueError(f"unknown op {kind!r}")
        ntiles = len(tiles) // 512
        bad = sorted({t for t in cells if not 0 <= t < ntiles})
        if bad:
            raise ValueError(f"cells use tiles outside 0..{ntiles - 1}: {bad[:10]}")
        bad_s = [i for i, v in enumerate(instances) if not 0 <= v["sprite"] < len(sprites)]
        if bad_s:
            raise ValueError(f"instances {bad_s[:10]} use sprites outside 0..{len(sprites) - 1}")
        out = {"w": cw, "h": chh, "tiles": bytes(tiles), "cells": struct.pack(f"<{cw * chh}h", *cells),
               "attrs": bytes(attrs), "sprites": sprites, "instances": instances}
        res = self._write_ws(out_name, encode_tmp(out), overwrite)
        return {**res, "w": cw, "h": chh, "tileCount": ntiles, "sprites": len(sprites),
                "instances": len(instances), "log": log}

    def t_workspace(self, delete: str = ""):
        if delete:
            p = self._ws_path(delete)
            if not os.path.isfile(p):
                raise ValueError(f"{delete} is not in the workspace")
            os.remove(p)
            self.reload()
        files = []
        for n in sorted(os.listdir(self.workspace)):
            p = os.path.join(self.workspace, n)
            if os.path.isfile(p) and not n.startswith("."):
                shadows = [source_name(c) for c in self.archive.index.get(n.lower(), []) if source_name(c) != "workspace"]
                files.append({"name": n, "size": os.path.getsize(p), "shadows": shadows})
        return {"dir": self.workspace, "files": files, "outputDir": self.output_dir}

    def t_build_patch_pak(self, name: str = "hpatch.001", files: list | None = None, compress: bool = True):
        if "/" in name or "\\" in name:
            raise ValueError("give a file name, not a path; paks go to the output directory")
        if not is_pak_name(name):
            name += ".pak"
        wanted = files or [f["name"] for f in self.t_workspace()["files"]]
        data = []
        for n in wanted:
            p = self._ws_path(n)
            if not os.path.isfile(p):
                raise ValueError(f"{n} is not in the workspace")
            with open(p, "rb") as f:
                data.append((n, f.read()))
        if not data:
            raise ValueError("the workspace is empty")
        os.makedirs(self.output_dir, exist_ok=True)
        out = os.path.join(self.output_dir, name)
        return {"pak": out, "entries": write_pak(out, data, compress=compress),
                "note": "name it hpatch.001 or hpatch.002 and put it next to the game so the engine loads it"}


# ----------------------------------------------------------------------------- tool table
S, I, B, A, O = ({"type": "string"}, {"type": "integer"}, {"type": "boolean"}, {"type": "array"}, {"type": "object"})


def _schema(req: list[str], **props):
    return {"type": "object", "properties": {k: (dict(v[0], description=v[1]) if isinstance(v, tuple) else v)
                                             for k, v in props.items()}, "required": req}


TOOLS = {
    "list_files": ("List entries of the enabled paks, loose game files and the workspace (later sources shadow "
                   "earlier ones).",
                   _schema([], ext=(S, "comma-separated extensions, e.g. 'act,spr'"), contains=(S, "substring of the name"),
                           limit=I, offset=I)),
    "describe": ("Parse any file with the pakviewer format handlers and return the JSON (binary fields elided).",
                 _schema(["name"], name=S, max_string=(I, "longer strings are elided (default 300)"))),
    "read_text": ("Return a text file (scene.txt, script-e.txt, item00.txt, *.act ...), decoded like the viewer.",
                  _schema(["name"], name=S)),
    "search_text": ("Find lines containing a string in the text files.",
                    _schema(["query"], query=S, exts=(S, "default 'txt,act,lst,bat'"), limit=I)),
    "extract": ("Write an entry's decompressed bytes to a local file.", _schema(["name", "out_path"], name=S, out_path=S)),
    "items": ("The item table from item00.txt (id, name, description, price).", _schema([], contains=S, limit=I)),
    "get_act": ("An .act (or bare .spr) with its frame sizes and anchors, actions and direction count.",
                _schema(["name"], name=S)),
    "export_sprite_sheet": ("Export an .act/.spr as one PNG: every frame in an equal cell with all anchors on the "
                            "same point; for acts one row per direction (SW W NW N NE E SE S) by default. Returns "
                            "the values to re-import an edited sheet.",
                            _schema(["name", "out_path"], name=S, out_path=S,
                                    columns=(I, "frames per row (default framesPerDir)"),
                                    preview=(B, "also return the PNG inline"))),
    "map_info": ("A .tmp map: size, tile count, sprites, placed instances, attribute histogram, the scenes that use "
                 "it and its super tiles (the multi-tile brushes of the original editor, as sheet rectangles).",
                 _schema(["name"], name=S, include_cells=(B, "include the cell and attribute grids"),
                         brushes=(I, "how many brushes to list (default 40)"))),
    "render_map": ("Render a .tmp map to PNG (tiles, background sprites by depth, shadows).",
                   _schema(["name", "out_path"], name=S, out_path=S, sprites=B, shadows=B,
                           grid=(B, "draw the 16 px cell grid"), preview=B)),
    "render_tileset": ("Render a map's tile set as the imported sheets (each at its own width), so super-tile "
                       "brushes are visible as rectangles.",
                       _schema(["name", "out_path"], name=S, out_path=S,
                               sheet_width=(I, "one sheet of this width instead of the detected sheets"), preview=B)),
    "import_sprite_sheet": ("Build a .spr (and optionally an .act) in the workspace from a PNG sheet of equal "
                            "cells, row-major. Alpha < 64 = transparent, alpha < 224 = the engine's 50 % shadow, "
                            "else colour (quantised to 254 RGB565 colours). For directional units use one row per "
                            "direction in the order SW W NW N NE E SE S and frames_per_dir columns.",
                            _schema(["png_path", "spr_name", "frame_w", "frame_h"], png_path=S, spr_name=S,
                                    frame_w=I, frame_h=I, frame_count=(I, "default: every cell"),
                                    anchor_x=(I, "anchor in cell pixels (default frame_w/2)"),
                                    anchor_y=(I, "default frame_h-1 (feet)"),
                                    act_name=(S, "also write this .act"), frames_per_dir=I,
                                    actions=(O, "{action: [step, ...]} (default stand: all steps)"),
                                    props=(O, "{prop: [values]} written as @prop lines"), dx=I, dy=I, overwrite=B)),
    "map_from_png": ("Make a .tmp from a PNG (multiple of 16 px): it is cut into 16x16 tiles (duplicates merged). "
                     "All cells get the same attribute byte; edit them with write_map.",
                     _schema(["png_path", "name"], png_path=S, name=S, attr=(I, "attribute byte for every cell (0 = walkable)"),
                             copy_sprites_from=(S, "copy the background sprite library of this .tmp"), overwrite=B)),
    "write_map": ("Create or edit a .tmp in the workspace. Start from `base` (an existing map) or an empty w x h map, "
                  "then apply ops in order: {op:'tiles_from', map} appends a map's tile set (and switches stamps to "
                  "its sheet); {op:'sprites_from', map}; {op:'fill', x,y,w,h,tile[,attr]}; {op:'set', x,y,tiles:[[..]]}; "
                  "{op:'stamp', x,y,first_tile,w,h,stride} places a super-tile brush (values from map_info's brushes; after "
                  "tiles_from, first_tile counts in that map's tiles); "
                  "{op:'attr', x,y,w,h,value}; {op:'add_instance', x,y,layer,sprite} (map pixels); "
                  "{op:'remove_instances', indices}; {op:'clear_instances'}. Giving w/h with a base resizes it.",
                  _schema(["out_name"], out_name=S, base=S, w=I, h=I, fill_tile=I, ops={"type": "array", "items": O},
                          overwrite=B)),
    "write_text": ("Write a text file (act, scene.txt, script ...) into the workspace (CRLF line ends).",
                   _schema(["name", "text"], name=S, text=S, overwrite=B)),
    "workspace": ("List the workspace files (and which pak entries they shadow), or delete one.",
                  _schema([], delete=(S, "file to delete"))),
    "build_patch_pak": ("Bundle workspace files into a pak in the output directory (name it hpatch.001/002).",
                        _schema([], name=S, files={"type": "array", "items": S}, compress=B)),
}


def serve(server: Server, inp=sys.stdin, out=sys.stdout):
    def send(obj):
        out.write(json.dumps(obj, ensure_ascii=False) + "\n")
        out.flush()

    for line in inp:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            send({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}})
            continue
        mid, method, params = msg.get("id"), msg.get("method"), msg.get("params") or {}
        if mid is None:  # notification
            continue
        if method == "initialize":
            send({"jsonrpc": "2.0", "id": mid, "result": {
                "protocolVersion": params.get("protocolVersion") or PROTOCOL,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "hazard-pakviewer", "version": "1.0"},
                "instructions": "Hazard game data. Read with list_files/describe/get_act/"
                                "map_info; export PNGs with export_sprite_sheet/render_map/render_tileset; create "
                                "files in the workspace with import_sprite_sheet/map_from_png/write_map/write_text, "
                                "then build_patch_pak. Workspace files shadow pak entries immediately."}})
        elif method == "ping":
            send({"jsonrpc": "2.0", "id": mid, "result": {}})
        elif method == "tools/list":
            send({"jsonrpc": "2.0", "id": mid, "result": {"tools": [
                {"name": n, "description": d, "inputSchema": s} for n, (d, s) in TOOLS.items()]}})
        elif method == "tools/call":
            name = params.get("name")
            fn = getattr(server, f"t_{name}", None) if name in TOOLS else None
            if fn is None:
                send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": f"unknown tool {name}"}})
                continue
            try:
                res = fn(**(params.get("arguments") or {}))
                content = res if isinstance(res, list) else [{"type": "text", "text": json.dumps(res, ensure_ascii=False, indent=1)}]
                send({"jsonrpc": "2.0", "id": mid, "result": {"content": content, "isError": False}})
            except Exception as exc:  # noqa: BLE001 - report to the agent
                detail = f"{type(exc).__name__}: {exc}"
                if not isinstance(exc, (ValueError, TypeError, FileNotFoundError)):
                    detail += "\n" + traceback.format_exc(limit=3)
                send({"jsonrpc": "2.0", "id": mid, "result": {"content": [{"type": "text", "text": detail}], "isError": True}})
        else:
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method {method} not found"}})
