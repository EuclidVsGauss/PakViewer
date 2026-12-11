"""Super tiles: the multi-tile brushes of the original map editor (twin of static/js/lib/supertiles.js).

A .tmp stores no brushes, but its cells give them away. The tile set is a row of imported images
("sheets"), each stored row by row with its own width: 6 tiles (96 px) in most maps, 3-20 in others.
The editor copied rectangles of a sheet onto the map, so inside one placement the cell to the right
holds ``tile + 1`` and the cell below ``tile + stride`` (the sheet width). The usual brush is 6x4 tiles
(96x64 px). Later placements cover parts of earlier ones, so this is a heuristic: it finds most
brushes, not all, and a partly covered brush shows up as a smaller one.

``find_placements`` splits the cells greedily into such rectangles; ``analyse`` groups placements that
share tiles into sheets and counts the placed rectangles (brushes).
"""
from __future__ import annotations

import struct
from collections import Counter


def cells_of(m: dict) -> list[int]:
    w, h = m["w"], m["h"]
    return list(struct.unpack(f"<{w * h}h", bytes(m["cells"])))


def find_placements(cells: list[int], w: int, h: int) -> list[dict]:
    used = bytearray(w * h)
    out = []
    for r in range(h):
        for q in range(w):
            if used[r * w + q]:
                continue
            t = cells[r * w + q]
            run = 1
            while q + run < w and not used[r * w + q + run] and cells[r * w + q + run] == t + run:
                run += 1
            stride = run
            if r + 1 < h and not used[(r + 1) * w + q]:
                d = cells[(r + 1) * w + q] - t
                if d >= run:
                    stride = d
            rows = 1
            while r + rows < h and all(not used[(r + rows) * w + q + j]
                                       and cells[(r + rows) * w + q + j] == t + rows * stride + j for j in range(run)):
                rows += 1
            if rows == 1:
                stride = run
            for i in range(rows):
                used[(r + i) * w + q:(r + i) * w + q + run] = b"\x01" * run
            out.append({"x": q, "y": r, "w": run, "h": rows, "base": t, "stride": stride})
    return out


def _mode(pairs) -> int | None:
    best, n = None, -1
    for k, v in pairs:
        if v > n:
            best, n = k, v
    return best


def analyse_cells(cells: list[int], w: int, h: int, tile_count: int, keep_partial: bool = False,
                  min_cells: int = 4) -> dict:
    pl = [p for p in find_placements(cells, w, h) if p["w"] * p["h"] >= 2]
    par = list(range(len(pl)))

    def find(i):
        while par[i] != i:
            par[i] = par[par[i]]
            i = par[i]
        return i

    owner = [-1] * max(1, tile_count)
    for k, p in enumerate(pl):
        for i in range(p["h"]):
            for j in range(p["w"]):
                t = p["base"] + i * p["stride"] + j
                if not 0 <= t < tile_count:
                    continue
                if owner[t] >= 0:
                    par[find(k)] = find(owner[t])
                else:
                    owner[t] = k
    groups: dict[int, list] = {}
    for k, p in enumerate(pl):
        groups.setdefault(find(k), []).append(p)
    sheets = []
    for g in groups.values():
        st = Counter()
        for p in g:
            if p["h"] >= 2:
                st[p["stride"]] += p["w"] * p["h"]
        min_base = min(p["base"] for p in g)
        S = _mode(st.items()) if st else max(p["base"] + p["w"] for p in g) - min_base
        best_c, best_wrap = 0, None
        for c in range(S):
            wr = sum(1 for p in g if (p["base"] - min_base + c) % S + p["w"] > S)
            if best_wrap is None or wr < best_wrap:
                best_c, best_wrap = c, wr
        origin = min_base - best_c
        sheet = {"id": len(sheets), "origin": origin, "stride": S, "row0": None, "rows": 0, "uses": len(g)}
        r1 = 0
        for p in g:
            d = p["base"] - origin
            p["sheet"], p["row"], p["col"] = len(sheets), d // S, d % S
            p["fits"] = (p["h"] == 1 or p["stride"] == S) and p["col"] + p["w"] <= S
            sheet["row0"] = p["row"] if sheet["row0"] is None else min(sheet["row0"], p["row"])
            r1 = max(r1, p["row"] + p["h"])
        sheet["rows"] = r1 - sheet["row0"]
        sheets.append(sheet)
    order = sorted(sheets, key=lambda s: s["origin"] + s["row0"] * s["stride"])

    counts: dict[tuple, dict] = {}
    covered = 0
    for p in pl:
        stride = sheets[p["sheet"]]["stride"] if p["h"] == 1 else p["stride"]
        k = (p["base"], p["w"], p["h"], stride)
        b = counts.get(k)
        if b is None:
            b = counts[k] = {"first": p["base"], "w": p["w"], "h": p["h"], "stride": stride,
                             "sheet": p["sheet"] if p["fits"] else -1, "row": p["row"], "col": p["col"], "uses": 0, "partial": 0}
        b["uses"] += 1
        covered += p["w"] * p["h"]
    brushes = [b for b in counts.values() if b["w"] * b["h"] >= min_cells]
    if not keep_partial:
        brushes.sort(key=lambda b: (-(b["w"] * b["h"]), -b["uses"]))
        kept: list[dict] = []
        for b in brushes:
            host = None
            if b["sheet"] >= 0:
                host = next((k for k in kept if k["sheet"] == b["sheet"] and k["uses"] >= b["uses"]
                             and b["col"] >= k["col"] and b["row"] >= k["row"]
                             and b["col"] + b["w"] <= k["col"] + k["w"] and b["row"] + b["h"] <= k["row"] + k["h"]), None)
            if host:
                host["partial"] += b["uses"]
            else:
                kept.append(b)
        brushes = kept
    brushes.sort(key=lambda b: (-(b["uses"] + b["partial"]), -(b["w"] * b["h"])))
    sheet_w = _mode((s["stride"], s["uses"]) for s in sheets) or 1
    return {"sheets": order, "sheetWidth": sheet_w, "brushes": brushes, "placements": len(pl),
            "cellsInBrushes": covered / max(1, w * h)}


def analyse(m: dict, limit: int = 50, keep_partial: bool = False, min_cells: int = 4) -> dict:
    """Sheets and the most used brushes of one parsed map (parse_tmp_raw), for the MCP server."""
    an = analyse_cells(cells_of(m), m["w"], m["h"], m["tileCount"], keep_partial, min_cells)
    return {
        "sheetWidth": an["sheetWidth"],
        "sheets": [{k: s[k] for k in ("origin", "stride", "row0", "rows", "uses")} for s in an["sheets"]
                   if s["stride"] <= 32 and s["rows"] * s["stride"] >= 4],
        "placements": an["placements"],
        "cellsInBrushes": round(an["cellsInBrushes"], 3),
        "brushCount": len(an["brushes"]),
        "brushes": [{k: b[k] for k in ("first", "w", "h", "stride", "uses", "partial")} for b in an["brushes"][:limit]],
        "note": "brush tile (i, j) = first + i*stride + j; placed at map cell (x, y) it sets cell (x+j, y+i). "
                "Sheet tile (row, col) = origin + row*stride + col for row0 <= row < row0+rows. "
                "'partial' counts placements of the brush that were later partly painted over.",
    }
