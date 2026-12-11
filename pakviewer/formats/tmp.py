"""Tile maps (.tmp)

    u16 tileCount, u16 widthTiles, u16 heightTiles
    tileCount * 256 u16 RGB565     16x16 tile bitmaps
    width*height i16               tile index per cell
    width*height u8                cell attributes (bits 0-1 collision/sight, bits 2-3 see-through)
    i16 spriteCount
    per sprite: i16 w, h, centerX, centerY; u8 overlay; w*h u8 pixels; 256 u16 RGB565 palette
    i16 instanceCount
    per instance: i16 x, y, layer, spriteIndex

Map pixel space is (width+2)*16 x (height+2)*16. Cell (r, c) is drawn at ((c+1)*16, (r+1)*16),
sprite instances at (x+16, y+16) with depth y (layer 0), y+496 (layer 1) or y+960 (layer 2).
``encode_tmp`` writes the same layout back (used by the map editor).
"""
from __future__ import annotations

import struct

from .registry import FormatHandler, b64, register

LAYER_DEPTH = {0: 0, 1: 496}


def layer_depth(layer: int, y: int) -> int:
    if layer == 0:
        return y
    if layer < 2:
        return y + 496
    return y + 960


def parse_tmp_raw(data: bytes) -> dict:
    """Parse a .tmp keeping binary fields as bytes (see parse_tmp for the JSON form)."""
    p = 0
    ntiles, w, h = struct.unpack_from("<HHH", data, p)
    p += 6
    tiles = data[p : p + ntiles * 512]
    p += ntiles * 512
    cells = data[p : p + w * h * 2]
    p += w * h * 2
    attrs = data[p : p + w * h]
    p += w * h
    (nspr,) = struct.unpack_from("<h", data, p)
    p += 2
    sprites = []
    for i in range(max(nspr, 0)):
        sw, sh, cx, cy = struct.unpack_from("<hhhh", data, p)
        p += 8
        overlay = data[p]
        p += 1
        pix = data[p : p + sw * sh]
        p += sw * sh
        pal = list(struct.unpack_from("<256H", data, p))
        p += 512
        sprites.append({"w": sw, "h": sh, "cx": cx, "cy": cy, "overlay": overlay,
                        "hasShadow": 1 in pix, "palette": pal, "pixels": bytes(pix)})
    (ninst,) = struct.unpack_from("<h", data, p)
    p += 2
    inst = []
    for i in range(max(ninst, 0)):
        x, y, layer, idx = struct.unpack_from("<hhhh", data, p)
        p += 8
        inst.append({"x": x + 16, "y": y + 16, "layer": layer, "sprite": idx,
                     "depth": layer_depth(layer, y + 16)})
    return {
        "tileCount": ntiles, "w": w, "h": h,
        "pixelW": (w + 2) * 16, "pixelH": (h + 2) * 16,
        "tiles": bytes(tiles), "cells": bytes(cells), "attrs": bytes(attrs),
        "sprites": sprites, "instances": inst, "trailing": len(data) - p,
    }


def parse_tmp(data: bytes) -> dict:
    m = parse_tmp_raw(data)
    for k in ("tiles", "cells", "attrs"):
        m[k] = b64(m[k])
    for s in m["sprites"]:
        s["pixels"] = b64(s["pixels"])
    return m


def encode_tmp(m: dict) -> bytes:
    """Inverse of parse_tmp_raw. Instance x/y are in map pixel space (the file stores x-16, y-16)."""
    w, h = int(m["w"]), int(m["h"])
    tiles = bytes(m["tiles"])
    if len(tiles) % 512:
        raise ValueError("tile data must be a multiple of 512 bytes (16x16 RGB565)")
    cells, attrs = bytes(m["cells"]), bytes(m["attrs"])
    if len(cells) != w * h * 2 or len(attrs) != w * h:
        raise ValueError(f"cells/attrs do not match {w}x{h}")
    out = bytearray(struct.pack("<HHH", len(tiles) // 512, w, h))
    out += tiles + cells + attrs
    out += struct.pack("<h", len(m["sprites"]))
    for s in m["sprites"]:
        pix = bytes(s["pixels"])
        if len(pix) != s["w"] * s["h"]:
            raise ValueError("sprite pixel count does not match its size")
        pal = (list(s.get("palette") or []) + [0] * 256)[:256]
        out += struct.pack("<hhhh", s["w"], s["h"], s["cx"], s["cy"]) + bytes((int(s.get("overlay", 0)) & 0xFF,))
        out += pix + struct.pack("<256H", *[int(c) & 0xFFFF for c in pal])
    out += struct.pack("<h", len(m["instances"]))
    for i in m["instances"]:
        out += struct.pack("<hhhh", int(i["x"]) - 16, int(i["y"]) - 16, int(i["layer"]), int(i["sprite"]))
    return bytes(out)


@register
class TmpHandler(FormatHandler):
    exts = ("tmp",)
    viewer = "map"
    label = "Tile map"

    def parse(self, data, name, ctx):
        m = parse_tmp(data)
        m["scenes"] = ctx.scenes_using_map(name)
        return {"map": m}
