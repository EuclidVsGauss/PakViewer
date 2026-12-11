"""Pak archive reading/writing and the layered virtual file system.

Format:
    [entry data ...]
    directory: per entry
        u8  nameLength
        u8  compressed (0 = stored, 1 = LZSS)
        i32 start
        i32 compressedLength
        i32 uncompressedLength
        char name[nameLength + 1]   (NUL terminated)
    trailer (last 9 bytes): i32 directoryOffset, i32 entryCount, u8 (unused by the engine)

Lookup: a loose file on disk wins,
otherwise the most recently loaded pak containing the (case-insensitive) name wins.
"""
from __future__ import annotations

import os
import re
import struct
import threading
from collections import OrderedDict
from dataclasses import dataclass, field

from . import lzss

# Engine load order.
# Later entries override earlier ones. The patch archives are named "hpatch.001" / "hpatch.002".
ENGINE_ORDER = ["visual.pak", "hazard.pak", "music.pak", "hpatch.001", "hpatch.002"]
_PATCH_RE = re.compile(r"^hpatch\.\d{3}$", re.I)


def is_pak_name(name: str) -> bool:
    """Archives the viewer loads: *.pak plus the engine's patch archives hpatch.NNN."""
    low = name.lower()
    return low.endswith(".pak") or bool(_PATCH_RE.match(low))
TRAILER_BYTE = 0x12
GAME_FOLDER = "game folder"


@dataclass
class PakEntry:
    name: str
    compressed: int
    start: int
    csize: int
    size: int
    pak: "PakFile" = field(repr=False)

    @property
    def ext(self) -> str:
        return self.name.rsplit(".", 1)[-1].lower() if "." in self.name else ""

    def read_raw(self) -> bytes:
        return self.pak.read_at(self.start, self.csize)

    def read(self) -> bytes:
        raw = self.read_raw()
        if self.compressed == 1:
            return lzss.decompress(raw, self.size)
        return raw[: self.size]


class PakFile:
    def __init__(self, path: str):
        self.path = path
        self.name = os.path.basename(path)
        self._lock = threading.Lock()
        self._fh = open(path, "rb")
        self.entries: list[PakEntry] = self._read_directory()

    def _read_directory(self) -> list[PakEntry]:
        f = self._fh
        f.seek(0, 2)
        total = f.tell()
        if total < 9:
            return []
        f.seek(-9, 2)
        offset, count = struct.unpack("<ii", f.read(8))
        if count <= 0 or not (0 <= offset < total):
            return []
        f.seek(offset)
        blob = f.read(total - offset)
        out, p = [], 0
        for _ in range(count):
            nl, comp = blob[p], blob[p + 1]
            start, csize, size = struct.unpack_from("<iii", blob, p + 2)
            name = blob[p + 14 : p + 14 + nl].decode("latin-1")
            p += 14 + nl + 1
            out.append(PakEntry(name, comp, start, csize, size, self))
        return out

    def read_at(self, start: int, length: int) -> bytes:
        with self._lock:
            self._fh.seek(start)
            return self._fh.read(length)

    def close(self):
        self._fh.close()


def write_pak(path: str, files: list[tuple[str, bytes]], compress: bool = True) -> list[dict]:
    """Write a pak archive. ``files`` is a list of (name, data). Returns directory info."""
    info = []
    with open(path, "wb") as f:
        dir_entries = []
        for name, data in files:
            payload = data
            flag = 0
            if compress and data:
                c = lzss.compress(data)
                if len(c) < len(data):
                    payload, flag = c, 1
            start = f.tell()
            f.write(payload)
            dir_entries.append((name, flag, start, len(payload), len(data)))
            info.append({"name": name, "compressed": flag, "csize": len(payload), "size": len(data)})
        offset = f.tell()
        for name, flag, start, csize, size in dir_entries:
            nb = name.encode("latin-1")
            f.write(struct.pack("<BBiii", len(nb), flag, start, csize, size))
            f.write(nb + b"\0")
        f.write(struct.pack("<iiB", offset, len(dir_entries), TRAILER_BYTE))
    return info


class LooseEntry:
    """A file on disk that shadows pak entries (the engine checks loose files first)."""

    compressed = 0

    def __init__(self, path: str, layer: str):
        self.path = path
        self.name = os.path.basename(path)
        st = os.stat(path)
        self.size = st.st_size
        self.mtime = st.st_mtime_ns
        self.csize = self.size
        self.start = 0
        self.layer = layer

    @property
    def ext(self) -> str:
        return self.name.rsplit(".", 1)[-1].lower() if "." in self.name else ""

    def read(self) -> bytes:
        with open(self.path, "rb") as f:
            return f.read()


class Archive:
    """Layered VFS over the enabled pak files plus an optional workspace directory."""

    def __init__(self, game_dir: str | None, enabled: list[str] | None = None, workspace: str | None = None,
                 cache_bytes: int = 192 * 1024 * 1024):
        self.game_dir = game_dir
        self.workspace = workspace
        self.available = self.discover(game_dir)
        self.enabled = [p for p in self.available if enabled is None or p in enabled]
        self.paks: list[PakFile] = []
        self.index: dict[str, list] = {}  # lower name -> [entry, ...] lowest priority first
        self._cache: OrderedDict[tuple, bytes] = OrderedDict()
        self._cache_bytes = 0
        self._cache_limit = cache_bytes
        self._lock = threading.Lock()
        self.reload()

    @staticmethod
    def discover(game_dir: str | None) -> list[str]:
        if not game_dir or not os.path.isdir(game_dir):
            return []
        names = sorted(n for n in os.listdir(game_dir) if is_pak_name(n) and os.path.isfile(os.path.join(game_dir, n)))

        def key(n):
            low = n.lower()
            return (ENGINE_ORDER.index(low), n) if low in ENGINE_ORDER else (len(ENGINE_ORDER), n)

        return sorted(names, key=key)

    def reload(self, enabled: list[str] | None = None):
        with self._lock:
            if enabled is not None:
                self.available = self.discover(self.game_dir)
                self.enabled = [p for p in self.available if p in enabled]
            for p in self.paks:
                p.close()
            self.paks = [PakFile(os.path.join(self.game_dir, n)) for n in self.enabled]
            self.index = {}
            for pak in self.paks:
                for e in pak.entries:
                    self.index.setdefault(e.name.lower(), []).append(e)
            # loose files next to the game are opened before any pak
            for n in sorted(os.listdir(self.game_dir)) if self.game_dir and os.path.isdir(self.game_dir) else []:
                p = os.path.join(self.game_dir, n)
                if os.path.isfile(p) and not n.startswith(".") and not is_pak_name(n):
                    self.index.setdefault(n.lower(), []).append(LooseEntry(p, GAME_FOLDER))
            if self.workspace and os.path.isdir(self.workspace):
                for n in sorted(os.listdir(self.workspace)):
                    p = os.path.join(self.workspace, n)
                    if os.path.isfile(p) and not n.startswith("."):
                        self.index.setdefault(n.lower(), []).append(LooseEntry(p, "workspace"))
            self._cache.clear()
            self._cache_bytes = 0

    # -- lookup -------------------------------------------------------------------------
    def entry(self, name: str, source: str | None = None):
        cands = self.index.get(name.lower())
        if not cands:
            return None
        if source:
            for e in cands:
                if source_name(e) == source:
                    return e
            return None
        return cands[-1]

    def exists(self, name: str) -> bool:
        return name.lower() in self.index

    def read(self, name: str, source: str | None = None) -> bytes:
        e = self.entry(name, source)
        if e is None:
            raise FileNotFoundError(name)
        key = (source_name(e), e.name.lower(), getattr(e, "size", 0), getattr(e, "mtime", 0))
        with self._lock:
            if key in self._cache:
                self._cache.move_to_end(key)
                return self._cache[key]
        data = e.read()
        if len(data) <= self._cache_limit // 4:
            with self._lock:
                self._cache[key] = data
                self._cache_bytes += len(data)
                while self._cache_bytes > self._cache_limit and self._cache:
                    _, old = self._cache.popitem(last=False)
                    self._cache_bytes -= len(old)
        return data

    def listing(self) -> list[dict]:
        out = []
        for low, cands in self.index.items():
            top = cands[-1]
            out.append({
                "name": top.name,
                "ext": top.ext,
                "size": top.size,
                "csize": top.csize,
                "compressed": top.compressed,
                "source": source_name(top),
                "shadowed": [source_name(c) for c in cands[:-1]],
            })
        out.sort(key=lambda r: r["name"].lower())
        return out

    def names_with_ext(self, ext: str) -> list[str]:
        ext = ext.lower().lstrip(".")
        return sorted((c[-1].name for c in self.index.values() if c[-1].ext == ext), key=str.lower)


def source_name(e) -> str:
    return e.pak.name if isinstance(e, PakEntry) else e.layer
