"""Minimal PNG encode/decode (stdlib only), for the MCP server.

Decodes non-interlaced 8-bit greyscale, grey+alpha, RGB, RGBA and palette images (also 1/2/4-bit
palette/grey) to RGBA bytes; encodes RGBA.
"""
from __future__ import annotations

import struct
import zlib

_SIG = b"\x89PNG\r\n\x1a\n"


def encode_png(w: int, h: int, rgba: bytes) -> bytes:
    stride = w * 4
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        raw += rgba[y * stride:(y + 1) * stride]

    def chunk(t: bytes, d: bytes) -> bytes:
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    return (_SIG + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b""))


def decode_png(data: bytes) -> tuple[int, int, bytes]:
    """Returns (width, height, RGBA bytes)."""
    if data[:8] != _SIG:
        raise ValueError("not a PNG file")
    p = 8
    idat = bytearray()
    plte = b""
    trns = b""
    w = h = depth = ctype = interlace = 0
    while p < len(data):
        (ln,) = struct.unpack_from(">I", data, p)
        t = data[p + 4:p + 8]
        d = data[p + 8:p + 8 + ln]
        p += 12 + ln
        if t == b"IHDR":
            w, h, depth, ctype, _, _, interlace = struct.unpack(">IIBBBBB", d)
        elif t == b"PLTE":
            plte = d
        elif t == b"tRNS":
            trns = d
        elif t == b"IDAT":
            idat += d
        elif t == b"IEND":
            break
    if interlace:
        raise ValueError("interlaced PNGs are not supported; re-save without interlacing")
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[ctype]
    if depth != 8 and not (depth in (1, 2, 4) and ctype in (0, 3)):
        raise ValueError(f"unsupported PNG bit depth {depth} for colour type {ctype}")
    bpp = max(1, channels * depth // 8)
    stride = (w * channels * depth + 7) // 8
    raw = zlib.decompress(bytes(idat))
    out = bytearray(h * stride)
    prev = bytearray(stride)
    i = 0
    for y in range(h):
        f = raw[i]
        line = bytearray(raw[i + 1:i + 1 + stride])
        i += 1 + stride
        if f == 1:
            for x in range(bpp, stride):
                line[x] = (line[x] + line[x - bpp]) & 255
        elif f == 2:
            for x in range(stride):
                line[x] = (line[x] + prev[x]) & 255
        elif f == 3:
            for x in range(stride):
                a = line[x - bpp] if x >= bpp else 0
                line[x] = (line[x] + ((a + prev[x]) >> 1)) & 255
        elif f == 4:
            for x in range(stride):
                a = line[x - bpp] if x >= bpp else 0
                b = prev[x]
                c = prev[x - bpp] if x >= bpp else 0
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                pr = a if pa <= pb and pa <= pc else (b if pb <= pc else c)
                line[x] = (line[x] + pr) & 255
        out[y * stride:(y + 1) * stride] = line
        prev = line
    rgba = bytearray(w * h * 4)
    if depth < 8:
        vals = []
        mask = (1 << depth) - 1
        for y in range(h):
            row = out[y * stride:(y + 1) * stride]
            for x in range(w):
                bit = x * depth
                vals.append((row[bit >> 3] >> (8 - depth - (bit & 7))) & mask)
        src = vals
        if ctype == 0:
            src = [v * 255 // mask for v in vals]
    else:
        src = out
    if ctype == 6:
        rgba[:] = src
    elif ctype == 2:
        rgba[0::4], rgba[1::4], rgba[2::4] = src[0::3], src[1::3], src[2::3]
        rgba[3::4] = b"\xff" * (w * h)
        if len(trns) == 6:
            key = (trns[1], trns[3], trns[5])
            for k in range(w * h):
                if (rgba[4 * k], rgba[4 * k + 1], rgba[4 * k + 2]) == key:
                    rgba[4 * k + 3] = 0
    elif ctype == 0:
        g = bytes(src)
        rgba[0::4] = rgba[1::4] = rgba[2::4] = g
        rgba[3::4] = b"\xff" * (w * h)
    elif ctype == 4:
        rgba[0::4] = rgba[1::4] = rgba[2::4] = bytes(src[0::2])
        rgba[3::4] = bytes(src[1::2])
    else:  # palette
        for k, v in enumerate(src):
            rgba[4 * k:4 * k + 3] = plte[3 * v:3 * v + 3]
            rgba[4 * k + 3] = trns[v] if v < len(trns) else 255
    return w, h, bytes(rgba)
