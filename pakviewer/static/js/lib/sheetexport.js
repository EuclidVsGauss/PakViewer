// Export a sprite sheet as one PNG in which every frame's centre of mass sits on the same
// point of its grid cell.
//
// Centre of mass:
//   anchor   - the frame's (ax, ay), the point the engine places on the unit's position
//              (the editor calls it the centre of mass);
//   centroid - the average position of the frame's visible pixels (shadow excluded).
// Every cell has the same size: the largest extent of any frame left/right/above/below its
// centre, plus padding. Index 1 (shadow) is written as 50 % black.
import { h, clear, put, button, checkbox, select, download, toast } from '../core/ui.js';
import { buildFrame, makeCanvas, b64bytes } from './gfx.js';
import { DIR_NAMES } from './player.js';

export function frameCentre(f, mode) {
  if (mode !== 'centroid') return [f.ax, f.ay];
  const pix = b64bytes(f.pixels);
  let sx = 0; let sy = 0; let n = 0;
  for (let y = 0; y < f.h; y++) {
    for (let x = 0; x < f.w; x++) {
      if (pix[y * f.w + x] > 1) { sx += x; sy += y; n++; }
    }
  }
  return n ? [Math.round(sx / n), Math.round(sy / n)] : [f.w >> 1, f.h >> 1];
}

// grid: array of rows, each an array of frame indices (or null for an empty cell)
export function renderAlignedSheet(frames, grid, { mode = 'anchor', pad = 2, shadows = true, bg = 'transparent', guides = false } = {}) {
  const used = [...new Set(grid.flat().filter((i) => i != null && frames[i]))];
  let L = 0; let R = 1; let T = 0; let B = 1;
  const centres = {};
  for (const i of used) {
    const f = frames[i];
    const [cx, cy] = frameCentre(f, mode);
    centres[i] = [cx, cy];
    L = Math.max(L, cx); R = Math.max(R, f.w - cx); T = Math.max(T, cy); B = Math.max(B, f.h - cy);
  }
  const cellW = L + R + pad * 2; const cellH = T + B + pad * 2;
  const cols = Math.max(1, ...grid.map((r) => r.length));
  const c = makeCanvas(cols * cellW, grid.length * cellH);
  const ctx = c.getContext('2d');
  if (bg !== 'transparent') { ctx.fillStyle = bg; ctx.fillRect(0, 0, c.width, c.height); }
  const ox = pad + L; const oy = pad + T;
  grid.forEach((row, r) => row.forEach((i, k) => {
    if (i == null || !frames[i]) return;
    const f = frames[i];
    const b = buildFrame(f);
    const [cx, cy] = centres[i];
    const x = k * cellW + ox - cx; const y = r * cellH + oy - cy;
    if (shadows && b.shadow) ctx.drawImage(b.shadow, x, y);
    ctx.drawImage(b.solid, x, y);
  }));
  if (guides) {
    ctx.strokeStyle = 'rgba(255,0,0,0.6)';
    ctx.beginPath();
    for (let r = 0; r < grid.length; r++) {
      for (let k = 0; k < cols; k++) {
        const x = k * cellW + ox + 0.5; const y = r * cellH + oy + 0.5;
        ctx.moveTo(x - 3, y); ctx.lineTo(x + 4, y); ctx.moveTo(x, y - 3); ctx.lineTo(x, y + 4);
      }
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    for (let r = 0; r <= grid.length; r++) { ctx.beginPath(); ctx.moveTo(0, r * cellH + 0.5); ctx.lineTo(c.width, r * cellH + 0.5); ctx.stroke(); }
    for (let k = 0; k <= cols; k++) { ctx.beginPath(); ctx.moveTo(k * cellW + 0.5, 0); ctx.lineTo(k * cellW + 0.5, c.height); ctx.stroke(); }
  }
  return { canvas: c, cellW, cellH, originX: ox, originY: oy, cols, rows: grid.length };
}

// Panel for the Sprite sheets section. layout: {fpd, dirs, actions, actName} from an act that
// uses this sprite (dirs = 1 when it has no direction blocks), or null.
export function exportAlignedSheet(name, frames, layout) {
  const hasDirs = !!(layout && layout.fpd > 0 && layout.dirs > 1);
  const hasActions = !!(layout && layout.actions?.length);
  const o = { mode: 'anchor', arrange: hasDirs ? 'dirs' : hasActions ? 'actions' : 'cols', cols: hasDirs ? layout.fpd : Math.ceil(Math.sqrt(frames.length)), pad: 2, shadows: true, bg: 'transparent', guides: false, json: true };
  // rows "action × direction": every action once per direction, its frame sequence as columns
  const actionRows = () => {
    const dirs = hasDirs ? layout.dirs : 1;
    const rows = [];
    for (const a of layout.actions) {
      for (let d = 0; d < dirs; d++) {
        rows.push({ label: hasDirs ? `${a.name} ${DIR_NAMES[d]}` : a.name, action: a.name, direction: hasDirs ? DIR_NAMES[d] : null,
          frames: a.frames.map((f) => { const i = f + d * (hasDirs ? layout.fpd : 0); return i >= 0 && i < frames.length ? i : null; }) });
      }
    }
    return rows;
  };
  const preview = h('div', { class: 'zoomhost', style: { maxHeight: '50vh' } });
  const info = h('span', { class: 'muted small' });
  const grid = () => {
    if (o.arrange === 'actions' && hasActions) return actionRows().map((r) => r.frames);
    if (o.arrange === 'dirs' && hasDirs) {
      return Array.from({ length: layout.dirs }, (_, d) => Array.from({ length: layout.fpd }, (_, k) => d * layout.fpd + k).filter((i) => i < frames.length));
    }
    const cols = Math.max(1, o.cols | 0);
    return Array.from({ length: Math.ceil(frames.length / cols) }, (_, r) => Array.from({ length: cols }, (_, k) => (r * cols + k < frames.length ? r * cols + k : null)));
  };
  let last = null;
  const draw = () => {
    last = renderAlignedSheet(frames, grid(), o);
    const pv = renderAlignedSheet(frames, grid(), { ...o, guides: true });
    pv.canvas.classList.add('pixelated');
    pv.canvas.style.width = `${pv.canvas.width * 2}px`;
    put(clear(preview), pv.canvas);
    info.textContent = `${last.cols} × ${last.rows} cells of ${last.cellW}×${last.cellH} px · centre at (${last.originX}, ${last.originY}) in every cell · ${last.canvas.width}×${last.canvas.height} px` +
      (o.arrange === 'dirs' && hasDirs ? ` · rows = directions ${DIR_NAMES.slice(0, layout.dirs).join(', ')}` : '') +
      (o.arrange === 'actions' && hasActions ? ` · rows = ${layout.actions.length} action(s)${hasDirs ? ` × ${layout.dirs} directions` : ''} from ${layout.actName}, columns = frame steps` : '');
  };
  const save = () => {
    const base = name.replace(/\.spr$/i, '');
    last.canvas.toBlob((b) => download(b, `${base}_aligned.png`));
    if (o.json) {
      const meta = { sprite: name, align: o.mode === 'anchor' ? 'anchor (ax, ay)' : 'pixel centroid', cellWidth: last.cellW, cellHeight: last.cellH,
        originX: last.originX, originY: last.originY, columns: last.cols, rows: last.rows,
        frames: grid().flatMap((row, r) => row.map((i, c) => (i == null ? null : { frame: i, column: c, row: r, w: frames[i].w, h: frames[i].h, ax: frames[i].ax, ay: frames[i].ay }))).filter(Boolean) };
      if (o.arrange === 'dirs' && hasDirs) meta.rowDirections = DIR_NAMES.slice(0, layout.dirs);
      if (o.arrange === 'actions' && hasActions) {
        meta.act = layout.actName;
        meta.rowLabels = actionRows().map((r) => ({ action: r.action, direction: r.direction }));
      }
      download(new Blob([JSON.stringify(meta, null, 1)], { type: 'application/json' }), `${base}_aligned.json`);
    }
    toast(`Exported ${base}_aligned.png`, 'ok');
  };
  const colsIn = h('input', { type: 'number', min: 1, value: o.cols, style: { width: '5em' }, onchange: (e) => { o.cols = +e.target.value; draw(); } });
  const root = h('details', { class: 'panel' }, h('summary', {}, 'Export as one aligned PNG'),
    h('div', { class: 'toolbar' },
      h('label', {}, 'Centre of mass ', select([['anchor', 'anchor point (engine)'], ['centroid', 'centroid of visible pixels']], o.mode, (v) => { o.mode = v; draw(); })),
      h('label', {}, 'Layout ', select([
        ...(hasDirs ? [['dirs', `one row per direction (${layout.dirs} × ${layout.fpd})`]] : []),
        ...(hasActions ? [['actions', `One action per row${hasDirs ? ` (× ${layout.dirs} directions)` : ''}`]] : []),
        ['cols', 'fixed number of columns']], o.arrange, (v) => { o.arrange = v; draw(); })),
      h('label', {}, 'Columns ', colsIn),
      h('label', {}, 'Padding ', h('input', { type: 'number', min: 0, value: o.pad, style: { width: '4em' }, onchange: (e) => { o.pad = Math.max(0, +e.target.value); draw(); } })),
      checkbox('Shadows', o.shadows, (v) => { o.shadows = v; draw(); }),
      h('label', {}, 'Background ', select([['transparent', 'transparent'], ['#ff00ff', 'magenta'], ['#000000', 'black']], o.bg, (v) => { o.bg = v; draw(); })),
      checkbox('Also save a .json with the grid', o.json, (v) => { o.json = v; }),
      button('⬇ Download PNG', save)),
    info, preview);
  root.addEventListener('toggle', () => { if (root.open && !last) draw(); });
  return root;
}
