"""Sprite (.spr), animation (.act), bitmap (.bmp) and font (.fnt) formats.

.spr
    i16 frameCount
    per frame:
        i16 colorCount, colorCount * u16 RGB565
            (colorCount == 0 keeps the previous frame's palette: the engine reuses one
             256-entry palette buffer and only overwrites the first colorCount entries)
        i16 anchorX, anchorY, width, height
        RLE pixels until width*height are filled:
            b > 128 : run of (b & 127) copies of the next byte
            else    : b literal bytes
    Pixel index 0 is transparent, 1 is a 50% shadow, anything else uses the palette.
    Frames are stored direction-major: frame = dir * framesPerDir + f.
    The sprite's top-left is drawn at (x - (anchorX - act.dx), y - (anchorY - act.dy)).

.act  text, "<spr> <dx> <dy> <framesPerDir>" then lines "<action> <frame> <frame> ..." until "end".
    Lines whose name starts with "@" hold properties (sfx, hp, item ...).
"""
from __future__ import annotations

import re
import struct

from .generic import decode_text
from .registry import FormatHandler, b64, register

# Facing of each direction block in a sprite sheet (frame = step + dir * framesPerDir)
DIRECTIONS = ["SW", "W", "NW", "N", "NE", "E", "SE", "S"]


# ----------------------------------------------------------------------------- .spr
def parse_spr(data: bytes) -> dict:
    p = 0
    (count,) = struct.unpack_from("<h", data, p)
    p += 2
    palette = [0] * 256
    frames = []
    for _ in range(max(count, 0)):
        if p + 2 > len(data):
            break
        (ncol,) = struct.unpack_from("<h", data, p)
        p += 2
        own_palette = ncol > 0
        if ncol > 0:
            ncol = min(ncol, 256)
            cols = struct.unpack_from(f"<{ncol}H", data, p)
            p += ncol * 2
            palette[:ncol] = cols
        ax, ay, w, h = struct.unpack_from("<hhhh", data, p)
        p += 8
        total = max(w, 0) * max(h, 0)
        pix = bytearray(total)
        i = 0
        while i < total and p < len(data):
            b = data[p]
            p += 1
            if b > 128:
                n = b & 127
                v = data[p]
                p += 1
                end = min(i + n, total)
                pix[i:end] = bytes((v,)) * (end - i)
                i += n
            else:
                chunk = data[p : p + b]
                p += b
                end = min(i + b, total)
                pix[i:end] = chunk[: end - i]
                i += b
        frames.append({"w": w, "h": h, "ax": ax, "ay": ay, "ownPalette": own_palette,
                       "colors": ncol, "palette": list(palette), "pixels": b64(bytes(pix))})
    return {"frameCount": count, "frames": frames, "trailing": len(data) - p}


def encode_spr(frames: list[dict]) -> bytes:
    """Inverse of parse_spr. Each frame: w, h, ax, ay, palette (list of RGB565), pixels (bytes)."""
    out = bytearray(struct.pack("<h", len(frames)))
    for fr in frames:
        pal = list(fr.get("palette") or [])
        pix: bytes = fr["pixels"]
        used = (max(pix) + 1) if pix else 0
        ncol = max(used, min(len(pal), 256)) if fr.get("writePalette", True) else 0
        ncol = min(ncol, 256)
        pal = (pal + [0] * 256)[:ncol]
        out += struct.pack("<h", ncol)
        if ncol:
            out += struct.pack(f"<{ncol}H", *pal)
        out += struct.pack("<hhhh", fr["ax"], fr["ay"], fr["w"], fr["h"])
        out += rle_encode(pix)
    return bytes(out)


def rle_encode(pix: bytes) -> bytes:
    out = bytearray()
    i, n = 0, len(pix)
    lit = bytearray()

    def flush():
        while lit:
            chunk = lit[:128]
            out.append(len(chunk))
            out.extend(chunk)
            del lit[:128]

    while i < n:
        j = i
        while j < n and j - i < 127 and pix[j] == pix[i]:
            j += 1
        run = j - i
        if run >= 3:
            flush()
            out.append(0x80 | run)
            out.append(pix[i])
            i = j
        else:
            lit.append(pix[i])
            i += 1
    flush()
    return bytes(out)


@register
class SprHandler(FormatHandler):
    exts = ("spr",)
    viewer = "sprite"
    label = "Sprite sheet"

    def parse(self, data, name, ctx):
        spr = parse_spr(data)
        spr["usedBy"] = ctx.acts_using_spr(name)
        return {"sprite": spr}


# ----------------------------------------------------------------------------- .act
_INT = re.compile(r"^-?\d+$")


def parse_act(text: str) -> dict:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    tokens = text.split()
    spr = tokens[0] if tokens else ""
    nums = []
    k = 1
    while len(nums) < 3 and k < len(tokens) and _INT.match(tokens[k]):
        nums.append(int(tokens[k]))
        k += 1
    while len(nums) < 3:
        nums.append(0)
    dx, dy, fpd = nums
    # locate end of header in line terms: count tokens consumed
    lines = text.split("\n")
    consumed, li = 0, 0
    while li < len(lines) and consumed < k:
        consumed += len(lines[li].split())
        li += 1
    actions, props, warnings = [], {}, []
    for line in lines[li:]:
        parts = line.split()
        if not parts:
            continue
        nm = parts[0]
        if nm == "end":
            break
        if nm.startswith(";"):
            continue
        vals = []
        for t in parts[1:]:
            if _INT.match(t):
                vals.append(int(t))
            else:
                warnings.append(f"non-numeric value {t!r} in line {nm!r}")
        if nm.startswith("@"):
            props[nm[1:]] = vals
        else:
            if not vals:
                warnings.append(f"action {nm!r} has no frames (the engine shows a message box)")
            actions.append({"name": nm, "frames": vals})
    return {"spr": spr, "dx": dx, "dy": dy, "framesPerDir": fpd, "actions": actions, "props": props,
            "warnings": warnings}


def write_act(act: dict) -> str:
    lines = [f"{act['spr']}", "", f"{int(act.get('dx', 0))} {int(act.get('dy', 0))}", "",
             f"{int(act.get('framesPerDir', 0))}", ""]
    width = max([len(a["name"]) for a in act.get("actions", [])] + [6]) + 2
    for a in act.get("actions", []):
        lines.append(a["name"].ljust(width) + " ".join(str(int(f)) for f in a["frames"]))
    if act.get("props"):
        lines.append("")
        for k, v in act["props"].items():
            vals = v if isinstance(v, list) else [v]
            lines.append(("@" + k).ljust(width) + " ".join(str(int(x)) for x in vals))
    lines += ["", "end", ""]
    return "\r\n".join(lines)


@register
class ActHandler(FormatHandler):
    exts = ("act",)
    viewer = "act"
    label = "Animation definition"

    def parse(self, data, name, ctx):
        text = decode_text(data)
        act = parse_act(text)
        act["sprExists"] = ctx.archive.exists(act["spr"])
        return {"act": act, "text": text, "directions": DIRECTIONS}


# ----------------------------------------------------------------------------- .bmp
def parse_bmp(data: bytes) -> dict:
    """8-bit palettised, bottom-up."""
    if data[:2] != b"BM":
        return {"error": "not a BMP"}
    w, h = struct.unpack_from("<ii", data, 18)
    bpp, = struct.unpack_from("<H", data, 28)
    clr_used, = struct.unpack_from("<I", data, 46)
    off, = struct.unpack_from("<I", data, 10)
    ncol = clr_used or (1 << bpp if bpp <= 8 else 0)
    pal = []
    p = 54
    for i in range(ncol):
        b, g, r = data[p], data[p + 1], data[p + 2]
        pal.append(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3))
        p += 4
    pal += [0] * (256 - len(pal))
    stride = (w + 3) & ~3
    pix = bytearray(w * abs(h))
    if bpp == 8:
        for row in range(abs(h)):
            src = off + row * stride
            dst = (abs(h) - 1 - row) * w if h > 0 else row * w
            pix[dst : dst + w] = data[src : src + w]
    return {"w": w, "h": abs(h), "bpp": bpp, "colors": ncol, "palette": pal, "pixels": b64(bytes(pix))}


@register
class BmpHandler(FormatHandler):
    exts = ("bmp",)
    viewer = "bmp"
    label = "Bitmap"

    def parse(self, data, name, ctx):
        return {"bmp": parse_bmp(data)}


# ----------------------------------------------------------------------------- .fnt
@register
class FntHandler(FormatHandler):
    exts = ("fnt",)
    viewer = "font"
    label = "Bitmap font"

    def parse(self, data, name, ctx):
        # efont.fnt: 256 glyphs, 8x16, 1 byte per row
        # font.fnt : Korean Johab component glyphs, 16x16, 2 bytes per row (0x3d00 bytes)
        if len(data) == 4096:
            gw, gh, bpr = 8, 16, 1
        else:
            gw, gh, bpr = 16, 16, 2
        return {"font": {"glyphW": gw, "glyphH": gh, "bytesPerRow": bpr,
                         "count": len(data) // (gh * bpr), "data": b64(data)}}
