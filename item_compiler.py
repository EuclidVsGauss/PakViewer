#!/usr/bin/env python3
"""Item compiler: build item00.txt / item00.act / item00.spr (and optionally a patch pak) from a TOML config.

    python3 item_compiler.py items.toml [--dry-run]

The base files come from the game paks (hpatch.* paks are skipped so a rebuild never stacks on its own
output) unless the config names local base files. The config lists items; each one either replaces the
row/act line of an existing item id or adds a new one, and its frames either point at existing frames
of item00.spr or name PNGs that are appended to (or overwrite frames of) item00.spr. See items.example.toml.

How the engine reads these files:
  * item00.txt   rows "<id> <19 digits> <price> "<name>" "<description>" "<unused>" <stats...> 999",
                 terminated by a lone 0; at most 299 rows, ids < 500, name < 42 bytes, description < 80,
                 at most 15 stat values before the 999.
  * item00.act   item <id> uses the action named "@<id>"; its frames are
                 0 = on the ground, 1 = inventory / shop / equipment icon, 2 = small icon (sidebar quick
                 slots, sharant sockets). A frame index wraps modulo the frame count, so one frame serves all.
  * item00.spr   RLE frames; 0 = transparent, 1 = 50 % shadow. A frame that stores fewer than 256 colours
                 keeps the rest of the previous frame's palette, so overwriting a frame re-encodes its
                 successor with an explicit palette.
"""
from __future__ import annotations

import argparse
import base64
import os
import re
import struct
import sys
import tomllib

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)

from pakviewer.archive.pak import Archive, write_pak  # noqa: E402
from pakviewer.formats.generic import encode_text  # noqa: E402
from pakviewer.formats.sprite import parse_spr, rle_encode  # noqa: E402
from pakviewer.mcp_server import quantize  # noqa: E402
from pakviewer.png import decode_png  # noqa: E402

MAX_ITEM_ID = 499
MAX_ROWS = 299
ROW_RE = re.compile(r'^\s*(\d+)\s+(\d{19})\s+(-?\d+)\s+"([^"]*)"\s+"([^"]*)"\s+"([^"]*)"((?:\s+-?\d+)*)\s+999\b')
ITEM_LINE_RE = re.compile(r"^\s*(\d+)\s+\d{19}\s")


class ConfigError(Exception):
    pass


# ----------------------------------------------------------------------------- base files
def read_local_text(path: str) -> bytes:
    """Game text files are single-byte/Johab. A copy saved from an editor as UTF-8 (each byte shown as its
    Latin-1 character) is turned back into the original bytes."""
    data = open(path, "rb").read()
    try:
        s = data.decode("utf-8")
    except UnicodeDecodeError:
        return data
    if any(ord(c) > 127 for c in s):
        return s.encode("latin-1") if max(map(ord, s)) < 256 else encode_text(s)
    return data


def load_bases(cfg: dict, cfg_dir: str) -> dict[str, bytes]:
    base = cfg.get("base", {})
    archive = None
    out = {}
    for name in ("item00.txt", "item00.act", "item00.spr"):
        key = name.split(".")[1]
        local = base.get(key)
        if local:
            p = os.path.join(cfg_dir, local)
            out[name] = read_local_text(p) if key != "spr" else open(p, "rb").read()
            continue
        if archive is None:
            gd = os.path.expanduser(base.get("game_dir") or os.environ.get("HAZARD_GAME_DIR", ""))
            if not os.path.isdir(gd):
                raise ConfigError("[base] game_dir (or HAZARD_GAME_DIR) must name the game folder")
            paks = [p for p in Archive.discover(gd) if not p.lower().startswith("hpatch.")]
            if base.get("pak"):
                paks = [p for p in paks if p.lower() == base["pak"].lower()]
            archive = Archive(gd, paks)
        out[name] = archive.read(name)
    return out


# ----------------------------------------------------------------------------- item00.spr
def split_spr(data: bytes) -> list[bytes]:
    """The raw bytes of each frame (same walk as parse_spr), so untouched frames are copied verbatim."""
    (count,) = struct.unpack_from("<h", data, 0)
    p, blobs = 2, []
    for _ in range(count):
        start = p
        (ncol,) = struct.unpack_from("<h", data, p)
        p += 2 + max(ncol, 0) * 2
        _, _, w, h = struct.unpack_from("<hhhh", data, p)
        p += 8
        total, i = max(w, 0) * max(h, 0), 0
        while i < total:
            b = data[p]
            if b > 128:
                i += b & 127
                p += 2
            else:
                i += b
                p += 1 + b
        blobs.append(data[start:p])
    return blobs


def encode_frame(w: int, h: int, ax: int, ay: int, palette: list[int], pix: bytes) -> bytes:
    ncol = min(len(palette), 256)
    return (struct.pack("<h", ncol) + struct.pack(f"<{ncol}H", *palette[:ncol]) +
            struct.pack("<hhhh", ax, ay, w, h) + rle_encode(pix))


def png_frame(path: str, anchor) -> bytes:
    w, h, rgba = decode_png(open(path, "rb").read())[:3]
    pal, (pix,) = quantize([(w, h, rgba)])
    pal = pal[: max(max(pix) + 1, 2)]
    ax, ay = anchor if anchor else ((w - 1) // 2, (h - 1) // 2)
    return encode_frame(w, h, int(ax), int(ay), pal, pix)


# ----------------------------------------------------------------------------- item00.act
def act_lines(text: str) -> tuple[list[str], int]:
    lines = text.split("\r\n")
    end = next(i for i, l in enumerate(lines) if l.strip() == "end")
    return lines, end


def act_frames(lines: list[str], end: int, item_id: int) -> list[int] | None:
    for l in lines[:end]:
        t = l.split()
        if t and t[0] == f"@{item_id}":
            return [int(x) for x in t[1:]]
    return None


# ----------------------------------------------------------------------------- compile
def compile_items(cfg: dict, cfg_dir: str, bases: dict[str, bytes]) -> tuple[dict[str, bytes], list[str]]:
    log = []
    txt = bases["item00.txt"].decode("latin-1").split("\r\n")
    term = next((i for i, l in enumerate(txt) if l.strip() == "0"), None)
    if term is None:
        raise ConfigError("base item00.txt has no terminating 0 line")
    row_at = {int(m.group(1)): i for i, l in enumerate(txt[:term]) if (m := ITEM_LINE_RE.match(l))}
    act, act_end = act_lines(bases["item00.act"].decode("latin-1"))
    spr = bases["item00.spr"]
    blobs = split_spr(spr)
    base_frames = len(blobs)
    effective = parse_spr(spr)["frames"]  # palettes as each frame sees them
    replaced: set[int] = set()
    png_index: dict[tuple, int] = {}

    def frame_ref(entry, where: str) -> int:
        if isinstance(entry, int):
            if not 0 <= entry < base_frames:
                raise ConfigError(f"{where}: frame {entry} is not in item00.spr (0..{base_frames - 1})")
            return entry
        if isinstance(entry, str):
            entry = {"png": entry}
        if not isinstance(entry, dict) or "png" not in entry:
            raise ConfigError(f"{where}: a frame is a frame number, a PNG path or {{png = ..., at = ..., anchor = [x, y]}}")
        path = os.path.normpath(os.path.join(cfg_dir, entry["png"]))
        if not os.path.isfile(path):
            raise ConfigError(f"{where}: {path} not found")
        anchor = tuple(entry["anchor"]) if "anchor" in entry else None
        at = entry.get("at")
        data = png_frame(path, anchor)
        if at is not None:
            if not 0 <= at < base_frames:
                raise ConfigError(f"{where}: at = {at} is not an existing frame (0..{base_frames - 1})")
            if at in replaced and blobs[at] != data:
                raise ConfigError(f"{where}: frame {at} is overwritten twice with different images")
            blobs[at] = data
            replaced.add(at)
            return at
        key = (path, anchor)
        if key not in png_index:
            png_index[key] = len(blobs)
            blobs.append(data)
            log.append(f"  frame {png_index[key]:4d} <- {os.path.relpath(path, cfg_dir)}")
        return png_index[key]

    items = cfg.get("item", [])
    used_ids = set(row_at)
    fixed = [it["id"] for it in items if isinstance(it.get("id"), int)]
    next_auto = int(cfg.get("auto_id_start", max(used_ids | set(fixed) | {0}) + 1))
    new_rows: list[str] = []
    for n, it in enumerate(items, 1):
        where = f"item #{n}" + (f" ({it['name']})" if "name" in it else "")
        iid = it.get("id", "auto")
        if iid == "auto":
            while next_auto in used_ids or next_auto in fixed:
                next_auto += 1
            iid = next_auto
        if not isinstance(iid, int) or not 1 <= iid <= MAX_ITEM_ID:
            raise ConfigError(f"{where}: id must be 1..{MAX_ITEM_ID} or \"auto\"")
        used_ids.add(iid)

        # -- the row
        row = it.get("row")
        if row is not None:
            line = f"{iid} {row.strip()}"
            m = ROW_RE.match(line)
            if not m:
                raise ConfigError(f"{where}: row must look like "
                                  '<19 digits> <price> "<name>" "<description>" "" <stats...> 999')
            name_b, desc_b = encode_text(m.group(4)), encode_text(m.group(5))
            if len(name_b) > 41 or len(desc_b) > 79 or len(m.group(7).split()) > 15:
                raise ConfigError(f"{where}: name <= 41 bytes, description <= 79 bytes, <= 15 stats before 999")
            if iid in row_at:
                txt[row_at[iid]] = line
                state = "replaced row"
            else:
                new_rows.append(line)
                state = "new row"
        elif iid not in row_at:
            raise ConfigError(f"{where}: id {iid} has no row in item00.txt, so give one")
        else:
            state = "row kept"

        # -- the act line
        frames = None
        if "frames" in it:
            fl = it["frames"] if isinstance(it["frames"], list) else [it["frames"]]
            if not fl:
                raise ConfigError(f"{where}: frames is empty (the engine shows a message box)")
            frames = [frame_ref(f, where) for f in fl]
        elif "frames_from" in it:
            frames = act_frames(act, act_end, it["frames_from"])
            if frames is None:
                raise ConfigError(f"{where}: frames_from = {it['frames_from']} has no @-line in item00.act")
        old = act_frames(act, act_end, iid)
        if frames is not None:
            text = f"@{iid} " + " ".join(map(str, frames))
            idx = next((i for i, l in enumerate(act[:act_end]) if l.split()[:1] == [f"@{iid}"]), None)
            if idx is None:
                act.insert(act_end, text)
                act_end += 1
            else:
                act[idx] = text
        elif old is None:
            raise ConfigError(f"{where}: id {iid} has no @{iid} line in item00.act, so give frames or frames_from")
        name = m.group(4) if row is not None else ITEM_LINE_RE.sub("", txt[row_at[iid]]).split('"')[1]
        log.append(f"id {iid:3d} {name.replace('|', ' '):24s} {state:13s} frames {frames if frames is not None else old}")

    if new_rows:
        last = max(row_at.values()) if row_at else term - 1
        txt[last + 1:last + 1] = new_rows
    total = len(row_at) + len(new_rows)
    if total > MAX_ROWS:
        raise ConfigError(f"item00.txt would have {total} rows; the engine holds {MAX_ROWS}")

    # successors of overwritten frames lose the palette they inherited: write it explicitly
    for k in sorted(replaced):
        s = k + 1
        if s < base_frames and s not in replaced and struct.unpack_from("<h", blobs[s], 0)[0] < 256:
            fr = effective[s]

            pix = base64.b64decode(fr["pixels"])
            blobs[s] = encode_frame(fr["w"], fr["h"], fr["ax"], fr["ay"], fr["palette"], pix)
            log.append(f"  frame {s:4d} given an explicit palette (frame {k} was overwritten)")
    for k in sorted(replaced):
        log.append(f"  frame {k:4d} overwritten")
    if len(blobs) > 32767:
        raise ConfigError("item00.spr would exceed 32767 frames")

    out = {
        "item00.txt": "\r\n".join(txt).encode("latin-1"),
        "item00.act": "\r\n".join(act).encode("latin-1"),
        "item00.spr": struct.pack("<h", len(blobs)) + b"".join(blobs),
    }
    log.append(f"{total} item rows, {len(blobs)} sprite frames ({len(blobs) - base_frames} new)")
    return out, log


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("config")
    ap.add_argument("--dry-run", action="store_true", help="check and report, write nothing")
    args = ap.parse_args()
    cfg_path = os.path.abspath(args.config)
    cfg_dir = os.path.dirname(cfg_path)
    try:
        with open(cfg_path, "rb") as f:
            cfg = tomllib.load(f)
        bases = load_bases(cfg, cfg_dir)
        files, log = compile_items(cfg, cfg_dir, bases)
    except (ConfigError, tomllib.TOMLDecodeError) as e:
        sys.exit(f"error: {e}")
    print("\n".join(log))
    if args.dry_run:
        return
    out_cfg = cfg.get("output", {})
    out_dir = os.path.join(cfg_dir, out_cfg.get("dir", "build"))
    os.makedirs(out_dir, exist_ok=True)
    for name, data in files.items():
        with open(os.path.join(out_dir, name), "wb") as f:
            f.write(data)
        print(f"wrote {os.path.join(out_dir, name)} ({len(data)} bytes)")
    pak = out_cfg.get("pak")
    if pak:
        entries = list(files.items())
        for extra in out_cfg.get("pak_include", []):
            p = os.path.join(cfg_dir, extra)
            entries.append((os.path.basename(p), open(p, "rb").read()))
        pak_path = os.path.join(out_dir, pak)
        write_pak(pak_path, entries)
        print(f"wrote {pak_path}: " + ", ".join(n for n, _ in entries))


if __name__ == "__main__":
    main()
