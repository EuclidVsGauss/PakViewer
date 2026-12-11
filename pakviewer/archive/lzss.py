"""LZSS codec used by pak entries with the "compressed" flag set.

Decompression mirrors LZSS. A matching compressor is provided so the
editor can write compressed entries the engine can read.
"""
from __future__ import annotations

import ctypes

from .. import native

WINDOW = 0x2000
MAX_DIST = 0xFFF
MAX_LEN = 0xF + 2
MIN_LEN = 3  # a match costs 2 bytes, so only matches >= 3 save space


def decompress(src: bytes, size: int) -> bytes:
    lib = native.get_lib()
    if lib is not None:
        buf = ctypes.create_string_buffer(size)
        n = lib.lzss_decompress(src, len(src), buf, size)
        return buf.raw[:n]
    return _decompress_py(src, size)


def _decompress_py(src: bytes, size: int) -> bytes:
    win = bytearray(WINDOW)
    out = bytearray()
    ip, n, cnt = 0, len(src), 0
    while len(out) < size and ip < n:
        ctrl = src[ip]
        ip += 1
        for _ in range(8):
            if len(out) >= size:
                break
            if ctrl & 1:
                h = src[ip] | (src[ip + 1] << 8) if ip + 1 < n else (src[ip] if ip < n else 0)
                ip += 2
                ln = (h >> 12) + 2
                s = (cnt - (h & 0xFFF)) & 0xFFFF
                for k in range(ln):
                    v = win[(s + k) & 0x1FFF]
                    win[cnt & 0x1FFF] = v
                    out.append(v)
                    cnt += 1
            else:
                if ip >= n:
                    return bytes(out)
                v = src[ip]
                ip += 1
                win[cnt & 0x1FFF] = v
                out.append(v)
                cnt += 1
            ctrl >>= 1
    return bytes(out[:size])


def compress(data: bytes) -> bytes:
    """Greedy LZSS compressor producing streams the engine's decoder accepts.

    Distances are limited to 0xFFF and lengths to 17 (4-bit field + 2).
    """
    out = bytearray()
    n = len(data)
    i = 0
    # hash chains on 3-byte prefixes for speed
    head: dict[bytes, list[int]] = {}
    while i < n:
        ctrl_pos = len(out)
        out.append(0)
        ctrl = 0
        for bit in range(8):
            if i >= n:
                break
            best_len, best_dist = 0, 0
            if i + MIN_LEN <= n:
                key = data[i:i + 3]
                cands = head.get(key)
                if cands:
                    for p in reversed(cands[-48:]):
                        dist = i - p
                        if dist > MAX_DIST:
                            break
                        ln = 0
                        # never overlap source and destination, so the stream decodes the
                        # same whether the reader copies byte-wise or with memmove semantics
                        lim = min(MAX_LEN, n - i, dist)
                        while ln < lim and data[p + ln] == data[i + ln]:
                            ln += 1
                        if ln > best_len:
                            best_len, best_dist = ln, dist
                            if ln == MAX_LEN:
                                break
            if best_len >= MIN_LEN:
                h = ((best_len - 2) << 12) | best_dist
                out += bytes((h & 0xFF, h >> 8))
                ctrl |= 1 << bit
                step = best_len
            else:
                out.append(data[i])
                step = 1
            for j in range(i, min(i + step, n - 2)):
                head.setdefault(data[j:j + 3], []).append(j)
            i += step
        out[ctrl_pos] = ctrl
    return bytes(out)
