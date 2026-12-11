"""Fallback handlers: hex dump, text, Windows executables and icons."""
from __future__ import annotations

import struct

from .registry import FormatHandler, b64, register

HEX_PAGE = 4096


def _hexpage(data: bytes, offset: int = 0, length: int = HEX_PAGE) -> dict:
    from .registry import b64

    return {"offset": offset, "length": len(data), "chunk": b64(data[offset : offset + length])}


@register
class HexHandler(FormatHandler):
    exts = ("*",)
    viewer = "hex"
    label = "Binary data"

    def parse(self, data, name, ctx):
        return {"hex": _hexpage(data)}


# --- Johab -------------------------------------------------------------------------------------------------
# The Korean encoding of DOS-era games. ASCII bytes stay ASCII; every other character is two bytes:
#   first byte 0x84-0xD3: a Hangul syllable (or a lone jamo), three 5-bit codes for its parts;
#   first byte 0xD9-0xDE / 0xE0-0xF9: symbols and Hanja, the rows of KS X 1001 (EUC-KR) re-packed.
# The game's text editor stored lone jamo (e.g. the 4 "ㄳ" in script-e.txt of HazardKorean.pak) in the
# symbol area as KS X 1001 row 0x24, which Python's "johab" codec does not accept, so the symbol area is
# decoded here through KS X 1001. static/js/local/bytes.js does the same.


def _johab_symbol_to_ks(lead: int, trail: int):
    """Johab symbol/Hanja code -> KS X 1001 (row, column), or None."""
    if 0xD9 <= lead <= 0xDE:
        row = (lead - 0xD9) * 2 + 0x21
    elif 0xE0 <= lead <= 0xF9:
        row = (lead - 0xE0) * 2 + 0x4A
    else:
        return None
    if 0x31 <= trail <= 0x7E:
        return row, trail - 0x10
    if 0x91 <= trail <= 0xA0:
        return row, trail - 0x22
    if 0xA1 <= trail <= 0xFE:
        return row + 1, trail - 0x80
    return None


def _ks_to_johab_symbol(row: int, col: int):
    """Inverse of _johab_symbol_to_ks."""
    if 0x21 <= row <= 0x2C:
        lead, first = 0xD9 + (row - 0x21) // 2, (row - 0x21) % 2 == 0
    elif 0x4A <= row <= 0x7D:
        lead, first = 0xE0 + (row - 0x4A) // 2, (row - 0x4A) % 2 == 0
    else:
        return None
    if not 0x21 <= col <= 0x7E:
        return None
    if not first:
        return lead, col + 0x80
    return lead, (col + 0x10) if col <= 0x6E else (col + 0x22)


def decode_johab(data: bytes):
    """Johab bytes -> text, or None if they are not Johab or hold no Korean character at all."""
    out = []
    korean = False
    i = 0
    n = len(data)
    while i < n:
        b = data[i]
        if b < 0x80:
            out.append(chr(b))
            i += 1
            continue
        if i + 1 >= n:
            return None
        pair = data[i : i + 2]
        ch = None
        if 0x84 <= b <= 0xD3:
            try:
                ch = pair.decode("johab")
            except UnicodeDecodeError:
                return None
        else:
            ks = _johab_symbol_to_ks(b, data[i + 1])
            if ks is None:
                return None
            try:
                ch = bytes([ks[0] | 0x80, ks[1] | 0x80]).decode("cp949")
            except UnicodeDecodeError:
                return None
        out.append(ch)
        korean = True
        i += 2
    return "".join(out) if korean else None


def encode_johab(text: str):
    """Text -> Johab bytes (lone jamo in the symbol area, as the game's files have them), or None."""
    out = bytearray()
    for ch in text:
        o = ord(ch)
        if o < 0x80:
            out.append(o)
            continue
        if 0xAC00 <= o <= 0xD7A3:
            out += ch.encode("johab")
            continue
        try:
            ks = ch.encode("cp949")
        except UnicodeEncodeError:
            return None
        sym = _ks_to_johab_symbol(ks[0] & 0x7F, ks[1] & 0x7F) if len(ks) == 2 else None
        if sym is None:
            return None
        out += bytes(sym)
    return bytes(out)


def decode_text_with_encoding(data: bytes) -> tuple[str, str]:
    """Decodes a game text file and says how.

    The game's text is ASCII except Korean in Johab (see above): the developers' notes in item00.txt and
    the Korean script-e.txt of HazardKorean.pak. Order: UTF-8 (plain ASCII files), Johab (only if it holds
    Korean), CP949 (EUC-KR), Latin-1 (never fails)."""
    try:
        return data.decode("utf-8"), "utf-8"
    except UnicodeDecodeError:
        pass
    text = decode_johab(data)
    if text is not None:
        return text, "johab"
    try:
        return data.decode("cp949"), "cp949"
    except UnicodeDecodeError:
        pass
    return data.decode("latin-1"), "latin-1"


def decode_text(data: bytes) -> str:
    return decode_text_with_encoding(data)[0]


def encode_text(text: str, encoding: str | None = None) -> bytes:
    """Inverse of decode_text_with_encoding for saving. Korean text goes back to the encoding it came from
    (Johab, CP949); everything else is written as Latin-1 when it fits (the engine reads bytes, not UTF-8),
    else as Johab (Hangul typed into a plain file), else Latin-1 with '?' for what does not fit."""
    if encoding == "johab":
        data = encode_johab(text)
        if data is not None:
            return data
    if encoding == "cp949":
        try:
            return text.encode("cp949")
        except UnicodeEncodeError:
            pass
    try:
        return text.encode("latin-1")
    except UnicodeEncodeError:
        pass
    data = encode_johab(text)
    return data if data is not None else text.encode("latin-1", "replace")


@register
class TextHandler(FormatHandler):
    exts = ("txt", "lst", "bat", "ini", "cfg")
    viewer = "text"
    label = "Text"

    def parse(self, data, name, ctx):
        text, encoding = decode_text_with_encoding(data)
        text = text.replace("\r\n", "\n")
        sections = []
        for i, line in enumerate(text.split("\n")):
            if line.startswith("#") and len(line) > 1:
                sections.append({"name": line[1:].strip(), "line": i})
        return {"text": text, "encoding": encoding, "sections": sections, "links": ctx.text_links(name, text)}


@register
class ExeHandler(FormatHandler):
    exts = ("exe", "dll")
    viewer = "exe"
    label = "Executable"

    def parse(self, data, name, ctx):
        info: dict = {"format": "unknown"}
        if data[:2] == b"MZ":
            info["format"] = "MZ (DOS)"
            pe_off = struct.unpack_from("<I", data, 0x3C)[0] if len(data) > 0x40 else 0
            if data[pe_off : pe_off + 4] == b"PE\0\0":
                machine, nsec, stamp = struct.unpack_from("<HHI", data, pe_off + 4)
                opt = pe_off + 24
                magic = struct.unpack_from("<H", data, opt)[0]
                entry = struct.unpack_from("<I", data, opt + 16)[0]
                base = struct.unpack_from("<I", data, opt + 28)[0] if magic == 0x10B else None
                info.update(format="PE32" if magic == 0x10B else "PE", machine=hex(machine), timestamp=stamp,
                            entry=hex(entry), image_base=hex(base) if base is not None else None)
                sz_opt = struct.unpack_from("<H", data, pe_off + 20)[0]
                sec = opt + sz_opt
                secs = []
                for i in range(nsec):
                    s = sec + i * 40
                    nm = data[s : s + 8].rstrip(b"\0").decode("latin-1")
                    vsize, va, rsize, rptr = struct.unpack_from("<IIII", data, s + 8)
                    secs.append({"name": nm, "va": hex(va), "vsize": vsize, "rsize": rsize, "rptr": hex(rptr)})
                info["sections"] = secs
        strings = []
        cur = bytearray()
        for b in data[: 2 * 1024 * 1024]:
            if 32 <= b < 127:
                cur.append(b)
            else:
                if len(cur) >= 6:
                    strings.append(cur.decode())
                cur = bytearray()
            if len(strings) >= 3000:
                break
        info["strings"] = strings
        return {"exe": info, "hex": _hexpage(data)}


def parse_ico(data: bytes) -> dict:
    """Windows icon / cursor: ICONDIR (reserved, type 1 = icon / 2 = cursor, count) followed by
    16-byte ICONDIRENTRYs. Each image is a PNG or a headerless BMP (BITMAPINFOHEADER with doubled
    height, colour (XOR) bitmap, then the 1-bit AND transparency mask). The pixels are decoded in
    the browser (static/js/viewers/ico.js)."""
    reserved, typ, count = struct.unpack_from("<HHH", data, 0)
    if reserved != 0 or typ not in (1, 2):
        raise ValueError("not an icon file")
    entries = []
    for i in range(count):
        o = 6 + i * 16
        if o + 16 > len(data):
            break
        w, h, colors, _, planes, bpp, size, offset = struct.unpack_from("<BBBBHHII", data, o)
        fmt = "png" if data[offset:offset + 8] == b"\x89PNG\r\n\x1a\n" else "bmp"
        entries.append({"w": w or 256, "h": h or 256, "colors": colors, "planes": planes, "bpp": bpp,
                        "size": size, "offset": offset, "format": fmt,
                        **({"hotspotX": planes, "hotspotY": bpp} if typ == 2 else {})})
    return {"type": "cursor" if typ == 2 else "icon", "entries": entries, "data": b64(data)}


@register
class IcoHandler(FormatHandler):
    exts = ("ico", "cur")
    viewer = "ico"
    label = "Windows icon"

    def parse(self, data, name, ctx):
        return {"ico": parse_ico(data)}
