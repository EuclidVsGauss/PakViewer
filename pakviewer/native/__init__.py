"""Loader for the optional C accelerator.

The shared library is compiled on demand into the cache directory with the system
C compiler. If that fails, ``lib`` stays ``None`` and callers use the pure-Python code.
"""
from __future__ import annotations

import ctypes
import hashlib
import os
import shutil
import subprocess
import sys
import threading

_SRC = os.path.join(os.path.dirname(__file__), "hazard_native.c")
_lock = threading.Lock()
_lib = None
_tried = False


def _build(cache_dir: str):
    cc = os.environ.get("CC") or shutil.which("cc") or shutil.which("clang") or shutil.which("gcc")
    if not cc:
        return None
    with open(_SRC, "rb") as f:
        digest = hashlib.sha1(f.read()).hexdigest()[:12]
    ext = ".dylib" if sys.platform == "darwin" else ".so"
    out = os.path.join(cache_dir, f"hazard_native_{digest}{ext}")
    if not os.path.exists(out):
        os.makedirs(cache_dir, exist_ok=True)
        tmp = out + ".tmp"
        r = subprocess.run([cc, "-O2", "-shared", "-fPIC", "-o", tmp, _SRC], capture_output=True)
        if r.returncode != 0:
            return None
        os.replace(tmp, out)
    lib = ctypes.CDLL(out)
    lib.lzss_decompress.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_int]
    lib.lzss_decompress.restype = ctypes.c_int
    lib.adpcm_decode.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_int, ctypes.c_int]
    lib.adpcm_decode.restype = ctypes.c_int
    return lib


def get_lib(cache_dir: str | None = None):
    """Return the ctypes library, or None when no compiler is available."""
    global _lib, _tried
    if _tried:
        return _lib
    with _lock:
        if not _tried:
            _tried = True
            if os.environ.get("PAKVIEWER_NO_NATIVE"):
                return None
            try:
                _lib = _build(cache_dir or os.path.join(os.path.dirname(__file__), "..", "..", ".cache"))
            except Exception:  # noqa: BLE001 - any failure just disables acceleration
                _lib = None
    return _lib
