// Super tiles: the multi-tile brushes of the original map editor (twin of pakviewer/game/supertiles.py).
//
// A .tmp stores no brushes, but its cells give them away. The tile set is a row of imported images
// ("sheets"), each stored row by row with its own width: 6 tiles (96 px) in most maps, 3-20 in others.
// The editor copied rectangles of a sheet onto the map, so inside one placement the cell to the right
// holds tile + 1 and the cell below tile + stride (the sheet width). The usual brush is 6x4 tiles
// (96x64 px). Later placements cover parts of earlier ones, so this is a heuristic: it finds most
// brushes, not all, and a partly covered brush shows up as a smaller one.
//
//   findPlacements  greedy split of the cells into such rectangles
//   analyse         sheets (placements that share tiles, with their common stride) and brushes
//                   (placed rectangles counted by use)

export function findPlacements(cells, w, h) {
  const used = new Uint8Array(w * h);
  const out = [];
  for (let r = 0; r < h; r++) {
    for (let q = 0; q < w; q++) {
      if (used[r * w + q]) continue;
      const t = cells[r * w + q];
      let run = 1;
      while (q + run < w && !used[r * w + q + run] && cells[r * w + q + run] === t + run) run++;
      let stride = run;
      if (r + 1 < h && !used[(r + 1) * w + q]) {
        const d = cells[(r + 1) * w + q] - t;
        if (d >= run) stride = d;
      }
      let rows = 1;
      for (;;) {
        if (r + rows >= h) break;
        let ok = true;
        for (let j = 0; j < run && ok; j++) {
          const i = (r + rows) * w + q + j;
          ok = !used[i] && cells[i] === t + rows * stride + j;
        }
        if (!ok) break;
        rows++;
      }
      if (rows === 1) stride = run;
      for (let i = 0; i < rows; i++) used.fill(1, (r + i) * w + q, (r + i) * w + q + run);
      out.push({ x: q, y: r, w: run, h: rows, base: t, stride });
    }
  }
  return out;
}

const mode = (pairs) => { let best = null; let n = -1; for (const [k, v] of pairs) if (v > n) { n = v; best = k; } return best; };

// m: {cells, w, h, tileCount}. Returns
//   sheets:  [{origin, stride, row0, rows, uses}] tile at sheet (row, col) = origin + row*stride + col
//   brushes: [{first, w, h, stride, sheet, row, col, uses, partial}] tile (i, j) = first + i*stride + j
// Brushes smaller than minCells are dropped; one lying inside a larger brush of the same sheet that was
// placed at least as often is counted as a partly covered use of it (unless keepPartial).
export function analyse(m, { keepPartial = false, minCells = 4 } = {}) {
  const { w, h, tileCount } = m;
  const pl = findPlacements(m.cells, w, h).filter((p) => p.w * p.h >= 2);

  // sheets: union placements that share a tile
  const par = pl.map((_, i) => i);
  const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  const owner = new Int32Array(Math.max(1, tileCount)).fill(-1);
  pl.forEach((p, k) => {
    for (let i = 0; i < p.h; i++) {
      for (let j = 0; j < p.w; j++) {
        const t = p.base + i * p.stride + j;
        if (t < 0 || t >= tileCount) continue;
        if (owner[t] >= 0) par[find(k)] = find(owner[t]); else owner[t] = k;
      }
    }
  });
  const groups = new Map();
  pl.forEach((p, k) => { const r = find(k); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(p); });
  const sheets = [];
  for (const g of groups.values()) {
    const st = new Map();
    for (const p of g) if (p.h >= 2) st.set(p.stride, (st.get(p.stride) || 0) + p.w * p.h);
    const minBase = Math.min(...g.map((p) => p.base));
    const S = st.size ? mode(st) : Math.max(...g.map((p) => p.base + p.w)) - minBase;
    // the sheet's left edge: the column shift that makes the fewest placements wrap around
    let bestC = 0; let bestWrap = Infinity;
    for (let c = 0; c < S; c++) {
      let wr = 0;
      for (const p of g) if ((((p.base - minBase + c) % S) + S) % S + p.w > S) wr++;
      if (wr < bestWrap) { bestWrap = wr; bestC = c; }
    }
    const origin = minBase - bestC;
    const sheet = { origin, stride: S, row0: Infinity, rows: 0, uses: g.length };
    let r1 = 0;
    for (const p of g) {
      const d = p.base - origin;
      p.sheet = sheets.length; p.row = Math.floor(d / S); p.col = ((d % S) + S) % S;
      p.fits = (p.h === 1 || p.stride === S) && p.col + p.w <= S;
      sheet.row0 = Math.min(sheet.row0, p.row); r1 = Math.max(r1, p.row + p.h);
    }
    sheet.rows = r1 - sheet.row0;
    sheets.push(sheet);
  }
  sheets.forEach((s, i) => { s.id = i; });
  const order = sheets.slice().sort((a, b) => a.origin + a.row0 * a.stride - (b.origin + b.row0 * b.stride));

  // brushes: placed rectangles, counted
  const counts = new Map();
  let covered = 0;
  for (const p of pl) {
    const stride = p.h === 1 ? sheets[p.sheet].stride : p.stride;
    const k = `${p.base},${p.w},${p.h},${stride}`;
    let b = counts.get(k);
    if (!b) {
      b = { first: p.base, w: p.w, h: p.h, stride, sheet: p.fits ? p.sheet : -1, row: p.row, col: p.col, uses: 0, partial: 0 };
      counts.set(k, b);
    }
    b.uses++; covered += p.w * p.h;
  }
  let brushes = [...counts.values()].filter((b) => b.w * b.h >= minCells);
  if (!keepPartial) {
    brushes.sort((a, b) => b.w * b.h - a.w * a.h || b.uses - a.uses);
    const kept = [];
    for (const b of brushes) {
      const host = b.sheet < 0 ? null : kept.find((k) => k.sheet === b.sheet && k.uses >= b.uses
        && b.col >= k.col && b.row >= k.row && b.col + b.w <= k.col + k.w && b.row + b.h <= k.row + k.h);
      if (host) host.partial += b.uses; else kept.push(b);
    }
    brushes = kept;
  }
  brushes.sort((a, b) => b.uses + b.partial - (a.uses + a.partial) || b.w * b.h - a.w * a.h);
  const sheetWidth = mode(sheets.map((s) => [s.stride, s.uses])) || 1;
  return { sheets: order, sheetWidth, brushes, placements: pl.length, cellsInBrushes: covered / Math.max(1, w * h) };
}

// Tile indices of a brush (null outside the tile set).
export function brushTiles(b, tileCount) {
  const out = [];
  for (let i = 0; i < b.h; i++) for (let j = 0; j < b.w; j++) { const t = b.first + i * b.stride + j; out.push(t >= 0 && t < tileCount ? t : null); }
  return out;
}

// Tile indices of a rectangle of a sheet (sheet rows/cols, as in analyse().sheets).
export function sheetRect(sheet, tileCount, col, row, w, h) {
  return brushTiles({ first: sheet.origin + row * sheet.stride + col, w, h, stride: sheet.stride }, tileCount);
}
