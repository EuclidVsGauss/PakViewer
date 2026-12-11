"""Audio: sound effects (.snd) and music (.pcm).

.snd  raw unsigned 8-bit mono PCM; the sample
      rate comes from sfx.txt / visual.txt (default 22050).
.pcm  header i32 bitsPerSample, i32 rate, i32 channels,
      i32 bytesPerChannel (decoded byte length / 2), then 4-bit IMA-style ADPCM, one nibble
      per 16-bit output sample, low nibble first, interleaved channels.
"""
from __future__ import annotations

import ctypes
import io
import struct
import wave

from .. import native
from .registry import FormatHandler, register

STEP = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
        73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408,
        449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
        2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630,
        9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794,
        32767]
IDX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8]


def pcm_header(data: bytes) -> dict:
    bits, rate, ch, bpc = struct.unpack_from("<iiii", data, 0)
    return {"bits": bits, "rate": rate, "channels": ch, "bytesPerChannel": bpc,
            "samples": bpc, "duration": bpc / max(rate * ch, 1)}


def adpcm_decode(src: bytes, nsamples: int, channels: int) -> bytes:
    lib = native.get_lib()
    if lib is not None:
        buf = ctypes.create_string_buffer(nsamples * 2)
        n = lib.adpcm_decode(src, len(src), buf, nsamples, channels)
        return buf.raw[: n * 2]
    out = bytearray(nsamples * 2)
    idx, val = [0, 0], [0, 0]
    ip, toggle, cur = 0, 0, 0
    for i in range(nsamples):
        ch = 1 if (channels & (i * 2)) else 0
        if not toggle:
            if ip >= len(src):
                return bytes(out[: i * 2])
            cur = src[ip]
            ip += 1
            nib = cur & 0xF
        else:
            nib = cur >> 4
        d = (STEP[idx[ch]] * (((nib & 7) * 2) + 1)) >> 3
        v = val[ch] - d if nib & 8 else val[ch] + d
        v = -32768 if v < -32768 else 32767 if v > 32767 else v
        val[ch] = v
        struct.pack_into("<h", out, i * 2, v)
        k = idx[ch] + IDX[nib]
        idx[ch] = 0 if k < 0 else 88 if k > 88 else k
        toggle ^= 1
    return bytes(out)


def to_wav(pcm: bytes, rate: int, channels: int, width: int) -> bytes:
    bio = io.BytesIO()
    with wave.open(bio, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(width)
        w.setframerate(rate)
        w.writeframes(pcm)
    return bio.getvalue()


def pcm_to_wav(data: bytes) -> bytes:
    h = pcm_header(data)
    # bytesPerChannel*2 decoded bytes == bytesPerChannel int16 samples (all channels)
    pcm = adpcm_decode(data[16:], h["samples"], h["channels"])
    return to_wav(pcm, h["rate"], max(h["channels"], 1), 2)


def snd_to_wav(data: bytes, rate: int) -> bytes:
    return to_wav(data, rate, 1, 1)


@register
class SndHandler(FormatHandler):
    exts = ("snd",)
    viewer = "audio"
    label = "Sound effect (8-bit PCM)"

    def parse(self, data, name, ctx):
        rate, refs = ctx.snd_rate(name)
        return {"audio": {"kind": "snd", "rate": rate, "channels": 1, "bits": 8, "samples": len(data),
                          "duration": len(data) / rate, "refs": refs}}


@register
class PcmHandler(FormatHandler):
    exts = ("pcm",)
    viewer = "audio"
    label = "Music (ADPCM)"

    def parse(self, data, name, ctx):
        h = pcm_header(data)
        h["kind"] = "pcm"
        h["refs"] = ctx.music_refs(name)
        return {"audio": h}
