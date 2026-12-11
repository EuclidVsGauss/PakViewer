"""Movies (.mv)

    u16 frameCount
    per frame:
        u16 paletteCount, paletteCount * (u8 r, g, b)   entries 0..n-1 replaced, rest kept
        delta-coded 640x160 indexed frame (palette lookup happens at decode time):
            0x00        : u16 skip (pixels keep the previous frame's colour)
            b > 0x80    : run of (b - 0x80) pixels of palette[next byte]
            else        : b literal palette indices
    Rows are drawn with line doubling to 640x320 at y=80.
The browser decodes frames itself (static/js/viewers/movie.js); the server only provides the
decompressed stream and a frame-offset index.
"""
from __future__ import annotations

import struct

from .registry import FormatHandler, register

FRAME_W, FRAME_H = 640, 160


def index_frames(data: bytes, limit: int | None = None) -> list[int]:
    """Byte offsets of each frame in the decompressed stream."""
    (n,) = struct.unpack_from("<H", data, 0)
    offs = []
    p = 2
    total = FRAME_W * FRAME_H
    ln = len(data)
    for _ in range(n if limit is None else min(n, limit)):
        if p + 2 > ln:
            break
        offs.append(p)
        (pc,) = struct.unpack_from("<H", data, p)
        p += 2 + pc * 3
        d = 0
        while d < total and p < ln:
            b = data[p]
            if b == 0:
                d += data[p + 1] | (data[p + 2] << 8)
                p += 3
            elif b > 0x80:
                d += b - 0x80
                p += 2
            else:
                d += b
                p += 1 + b
    return offs


@register
class MvHandler(FormatHandler):
    exts = ("mv",)
    viewer = "movie"
    label = "Movie"

    def parse(self, data, name, ctx):
        (n,) = struct.unpack_from("<H", data, 0)
        snd, rate = ctx.movie_sound(name)
        fps = None
        if snd and ctx.archive.exists(snd):
            e = ctx.archive.entry(snd)
            dur = e.size / rate
            fps = n / dur if dur > 0 else None
        return {"movie": {"frames": n, "width": FRAME_W, "height": FRAME_H, "sound": snd, "rate": rate,
                          "fps": fps or 15.0, "bytes": len(data)}}
