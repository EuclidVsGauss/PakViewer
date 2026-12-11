// Map (.tmp) editor: paint ground tiles and cell attributes, place background sprites.
//
// The palette offers the map's own tiles and sprites plus a library of every ground tile and
// background sprite of every .tmp in the enabled archives (de-duplicated; GameContext.tile_library
// on the server, local/context.js in the browser). Picking a library tile or sprite copies it
// into this map's own tables; unused entries are dropped when saving.
//
// Super tiles (lib/supertiles.js): the tile brush and the fill can paint either one tile or a
// multi-tile brush. Brushes are detected from how the map's cells use its tile sheet (a heuristic),
// cut out of the sheet by hand, Shift+clicked on the map, or taken from another map.
//
// Layout rules are the engine's (formats/tmp.py): cell (r, c) at ((c+1)*16, (r+1)*16); a sprite
// instance at (x, y) has its top-left at (x - cx, y - cy) and depth y / y+496 / y+960 by layer.
import { api } from '../core/api.js';
import { h, clear, put, button, checkbox, select, zoomHost, zoomControls, kv, message, toast, download, fmtSize } from '../core/ui.js';
import { b64bytes, buildFrame, crosshair, makeCanvas, RGB565_RGBA } from './gfx.js';
import { analyse, brushTiles, findPlacements, sheetRect } from './supertiles.js';

const LAYER_DEPTH = (layer, y) => (layer === 0 ? y : layer < 2 ? y + 496 : y + 960);
const TOOLS = [
  ['tile', 'Tile brush', 'Paint the selected ground tile or super tile (Shift+click: pick)'],
  ['fill', 'Fill', 'Flood-fill connected cells that have the same tile (with a super tile: its pattern)'],
  ['attr', 'Attributes', 'Paint the cell attribute value (collision / sight)'],
  ['pick', 'Pick', 'Pick the tile and attribute of a cell'],
  ['sprite', 'Place sprite', 'Place the selected background sprite with its centre at the click'],
  ['select', 'Select / move', 'Click a placed sprite to select it, drag to move; Delete removes it'],
];
const ATTR_PRESETS = [[0, '0 · free'], [1, '1 · wall (blocks movement & sight)'], [2, '2 · blocks sight'], [3, '3 · blocks sight'],
  [5, '5 · wall, see-through'], [6, '6 · see-through'], [9, '9 · wall, see-through']];
const LIB_COLS = 11; const LIB_PAGE = LIB_COLS * 36; const SPR_PAGE = 48;

const tileKey = (t) => String.fromCharCode.apply(null, t);
const spriteKey = (s) => `${s.w},${s.h},${s.cx},${s.cy},${s.overlay}|${String.fromCharCode.apply(null, s.palette)}|${tileKeyBytes(s.pixels)}`;
function tileKeyBytes(u8) { let k = ''; for (let i = 0; i < u8.length; i += 0x8000) k += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return k; }

function tileCanvas(tile, scale = 1) {
  const c = makeCanvas(16, 16);
  const img = new ImageData(16, 16);
  const d = new Uint32Array(img.data.buffer);
  for (let i = 0; i < 256; i++) d[i] = RGB565_RGBA[tile[i]];
  c.getContext('2d').putImageData(img, 0, 0);
  if (scale !== 1) { c.style.width = `${16 * scale}px`; c.classList.add('pixelated'); }
  return c;
}

// Canvas of a w x h block of tiles; getTile(i) returns the 256-entry tile of block cell i or null.
function blockCanvas(w, h, getTile) {
  const c = makeCanvas(w * 16, h * 16);
  const img = new ImageData(w * 16, h * 16);
  const d32 = new Uint32Array(img.data.buffer);
  for (let i = 0; i < w * h; i++) {
    const t = getTile(i);
    if (!t) continue;
    const ox = (i % w) * 16; const oy = Math.floor(i / w) * 16;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) d32[(oy + y) * w * 16 + ox + x] = RGB565_RGBA[t[y * 16 + x]];
  }
  c.getContext('2d').putImageData(img, 0, 0);
  return c;
}

function spriteThumb(spr, max = 72) {
  const b = buildFrame(spr);
  const c = makeCanvas(spr.w, spr.h);
  const cx = c.getContext('2d');
  cx.fillStyle = '#4d5a3c'; cx.fillRect(0, 0, spr.w, spr.h);
  if (b.shadow) cx.drawImage(b.shadow, 0, 0);
  cx.drawImage(b.solid, 0, 0);
  const s = Math.min(1, max / Math.max(spr.w, spr.h));
  c.style.width = `${Math.max(8, Math.round(spr.w * s))}px`;
  return c;
}

// Library of tiles and sprites from every .tmp (shared by every editor instance)
let LIB = null;
async function loadLibrary(onprogress) {
  if (LIB) return LIB;
  const idx = await api.library((k, n, name) => onprogress?.(`Reading maps ${k}/${n} ${name}`));
  const tiles = new Uint16Array(idx.tileCount * 256);
  for (let start = 0; start < idx.tileCount; start += 8192) {
    onprogress?.(`Loading tiles ${start}/${idx.tileCount}`);
    const r = await api.libraryTiles(start, 8192);
    const b = b64bytes(r.tiles);
    tiles.set(new Uint16Array(b.buffer, b.byteOffset, b.byteLength / 2), start * 256);
  }
  LIB = { ...idx, tiles, spriteCache: new Map() };
  return LIB;
}
export function resetLibrary() { LIB = null; }
export function markLibraryStale() { if (LIB) LIB.stale = true; }
async function librarySprites(ids) {
  const want = ids.filter((i) => !LIB.spriteCache.has(i));
  for (let k = 0; k < want.length; k += 64) {
    const r = await api.librarySprites(want.slice(k, k + 64));
    for (const s of r.sprites) LIB.spriteCache.set(s.id, { ...s, pixels: b64bytes(s.pixels) });
  }
  return ids.map((i) => LIB.spriteCache.get(i)).filter(Boolean);
}

export class MapEditor {
  constructor(el, app, { onSaved } = {}) {
    this.el = el; this.app = app; this.onSaved = onSaved;
    this.tool = 'tile';
    this.selTile = 0; this.selSprite = -1; this.selInst = -1;
    this.attrValue = 1; this.paintAttrWithTile = false; this.placeLayer = 0; this.snap = 0;
    this.view = { tiles: true, bg0: true, bg1: true, bg2: true, shadows: true, grid: false, attrs: false, bounds: false };
    this.palTab = 'maptiles'; this.libMap = ''; this.libPage = 0; this.sprPage = 0; this.sprFilter = '';
    this.undoStack = []; this.redoStack = [];
    this.dirty = false;
    // super tiles: brushMode 'single' | 'super'; brush = {w, h, tiles: [doc tile index | null], label, rect}
    this.brushMode = 'single'; this.brush = null;
    this.stSource = ''; this.stSrc = null; this.stPartial = false; this.stMin = 4;
    this.newDoc(40, 30);
  }

  // ------------------------------------------------------------------ document
  newDoc(w, h) {
    this.name = 'new.tmp'; this.origin = null;
    const black = new Uint16Array(256);
    this.doc = { w, h, tiles: [black], cells: new Int16Array(w * h), attrs: new Uint8Array(w * h), sprites: [], instances: [] };
    this.indexTiles(); this.indexSprites();
    this.selTile = 0; this.selSprite = -1; this.selInst = -1; this.brush = null;
    this.undoStack = []; this.redoStack = []; this.dirty = false;
    this.build();
  }

  async load(name) {
    put(clear(this.el), h('div', { class: 'loading' }, `Loading ${name}…`));
    try {
      const m = (await api.map(name)).map;
      const tb = b64bytes(m.tiles); const cb = b64bytes(m.cells);
      const tiles = [];
      for (let i = 0; i < m.tileCount; i++) tiles.push(new Uint16Array(tb.buffer.slice(i * 512, i * 512 + 512)));
      this.doc = { w: m.w, h: m.h, tiles, cells: new Int16Array(cb.buffer.slice(0)), attrs: b64bytes(m.attrs).slice(),
        sprites: m.sprites.map((s) => ({ ...s, pixels: b64bytes(s.pixels) })),
        instances: m.instances.map((i) => ({ x: i.x, y: i.y, layer: i.layer, sprite: i.sprite })) };
      if (!tiles.length) this.doc.tiles.push(new Uint16Array(256));
      this.name = name; this.origin = name;
      this.indexTiles(); this.indexSprites();
      this.selTile = 0; this.selSprite = this.doc.sprites.length ? 0 : -1; this.selInst = -1; this.brush = null;
      this.undoStack = []; this.redoStack = []; this.dirty = false;
      this.build();
    } catch (e) { put(clear(this.el), message(String(e), 'error')); }
  }

  indexTiles() { this.tileIdx = new Map(); this.doc.tiles.forEach((t, i) => { if (!this.tileIdx.has(tileKey(t))) this.tileIdx.set(tileKey(t), i); }); }
  indexSprites() { this.sprIdx = new Map(); this.doc.sprites.forEach((s, i) => { const k = spriteKey(s); if (!this.sprIdx.has(k)) this.sprIdx.set(k, i); }); }

  addTile(t) {
    const k = tileKey(t);
    if (this.tileIdx.has(k)) return this.tileIdx.get(k);
    this.doc.tiles.push(t.slice()); this.tileIdx.set(k, this.doc.tiles.length - 1);
    return this.doc.tiles.length - 1;
  }

  addSprite(s) {
    const spr = { w: s.w, h: s.h, cx: s.cx, cy: s.cy, overlay: s.overlay, palette: [...s.palette], pixels: s.pixels, hasShadow: s.hasShadow };
    const k = spriteKey(spr);
    if (this.sprIdx.has(k)) return this.sprIdx.get(k);
    this.doc.sprites.push(spr); this.sprIdx.set(k, this.doc.sprites.length - 1);
    return this.doc.sprites.length - 1;
  }

  snapshot() { return { w: this.doc.w, h: this.doc.h, cells: this.doc.cells.slice(), attrs: this.doc.attrs.slice(), instances: this.doc.instances.map((i) => ({ ...i })) }; }
  pushUndo() { this.undoStack.push(this.snapshot()); if (this.undoStack.length > 60) this.undoStack.shift(); this.redoStack = []; this.dirty = true; }
  restore(s) { Object.assign(this.doc, { w: s.w, h: s.h, cells: s.cells, attrs: s.attrs, instances: s.instances }); this.selInst = -1; }
  undo() { const s = this.undoStack.pop(); if (!s) return; this.redoStack.push(this.snapshot()); const resized = s.w !== this.doc.w || s.h !== this.doc.h; this.restore(s); if (resized) this.build(); else { this.redrawBase(); this.paint(); this.renderSelection(); } }
  redo() { const s = this.redoStack.pop(); if (!s) return; this.undoStack.push(this.snapshot()); const resized = s.w !== this.doc.w || s.h !== this.doc.h; this.restore(s); if (resized) this.build(); else { this.redrawBase(); this.paint(); this.renderSelection(); } }

  resize(w, h) {
    w = Math.max(1, Math.min(1000, w | 0)); h = Math.max(1, Math.min(1000, h | 0));
    if (w === this.doc.w && h === this.doc.h) return;
    this.pushUndo();
    const cells = new Int16Array(w * h).fill(this.selTile); const attrs = new Uint8Array(w * h);
    for (let r = 0; r < Math.min(h, this.doc.h); r++) {
      for (let c = 0; c < Math.min(w, this.doc.w); c++) { cells[r * w + c] = this.doc.cells[r * this.doc.w + c]; attrs[r * w + c] = this.doc.attrs[r * this.doc.w + c]; }
    }
    Object.assign(this.doc, { w, h, cells, attrs });
    this.build();
  }

  // Compact the tables (drop unused tiles and sprites) and encode the .tmp body
  payload(compact = true) {
    const d = this.doc;
    let tiles = d.tiles; let cells = d.cells; let sprites = d.sprites; let instances = d.instances;
    if (compact) {
      const tmap = new Map(); const nt = [];
      // keep the tiles in their order (not first use) so the tile sheet, and with it the super tiles, survives
      [...new Set(d.cells)].sort((a, b) => a - b).forEach((t) => { tmap.set(t, nt.length); nt.push(d.tiles[t] || new Uint16Array(256)); });
      cells = d.cells.map((t) => tmap.get(t));
      tiles = nt;
      const smap = new Map(); const ns = [];
      instances = d.instances.filter((i) => d.sprites[i.sprite]).map((i) => {
        if (!smap.has(i.sprite)) { smap.set(i.sprite, ns.length); ns.push(d.sprites[i.sprite]); }
        return { ...i, sprite: smap.get(i.sprite) };
      });
      sprites = ns;
    }
    const tb = new Uint8Array(tiles.length * 512);
    tiles.forEach((t, i) => tb.set(new Uint8Array(t.buffer, t.byteOffset, 512), i * 512));
    return { w: d.w, h: d.h, tiles: tb, cells: new Uint8Array(cells.buffer.slice(0)), attrs: d.attrs,
      sprites: sprites.map((s) => ({ w: s.w, h: s.h, cx: s.cx, cy: s.cy, overlay: s.overlay, palette: s.palette, pixels: s.pixels })),
      instances: instances.map((i) => ({ x: Math.round(i.x), y: Math.round(i.y), layer: i.layer, sprite: i.sprite })) };
  }

  // ------------------------------------------------------------------ UI
  build() {
    const d = this.doc;
    this.W = (d.w + 2) * 16; this.H = (d.h + 2) * 16;
    this.base = makeCanvas(this.W, this.H);
    this.canvas = makeCanvas(this.W, this.H);
    this.ctx = this.canvas.getContext('2d');
    this.host = zoomHost(this.canvas, { zoom: 2 });
    this.status = h('div', { class: 'hoverinfo' }, 'Hover the map');
    this.selBox = h('div', { class: 'selinfo' });
    this.palette = h('div', { class: 'palette' });
    this.palTabs = h('div', { class: 'chips' });
    this.redrawBase();

    const nameIn = h('input', { type: 'text', value: this.name, size: 16, onchange: (e) => { this.name = e.target.value.trim(); } });
    let compact = true;
    const picker = h('select', {}, h('option', { value: '' }, '— open a .tmp —'));
    api.files().then((rows) => rows.filter((r) => r.ext === 'tmp').forEach((r) => picker.append(h('option', { value: r.name, selected: r.name === this.origin }, r.name))));
    picker.addEventListener('change', () => { if (picker.value && this.confirmDiscard()) this.load(picker.value); });
    const wIn = h('input', { type: 'number', value: d.w, min: 1, max: 1000, style: { width: '5em' } });
    const hIn = h('input', { type: 'number', value: d.h, min: 1, max: 1000, style: { width: '5em' } });
    const L = this.view;
    const vcb = (k, label) => checkbox(label, L[k], (v) => { L[k] = v; this.paint(); });
    this.toolBtns = h('span', { class: 'toolbtns' }, TOOLS.map(([id, label, title]) => button(label, () => this.setTool(id), { title, dataset: { tool: id } })));

    put(clear(this.el), h('div', { class: 'mapedit' },
      h('div', { class: 'toolbar' },
        button('New', () => { if (this.confirmDiscard()) this.newDoc(+wIn.value || 40, +hIn.value || 30); }, { title: 'New empty map of the size on the right' }),
        picker, h('label', {}, 'Name ', nameIn),
        h('label', {}, 'Size ', wIn, '×', hIn), button('Resize', () => this.resize(+wIn.value, +hIn.value), { title: 'Keep the top-left part; new cells get the selected tile' }),
        button('↶', () => this.undo(), { title: 'Undo (Ctrl+Z)' }), button('↷', () => this.redo(), { title: 'Redo (Ctrl+Y)' }),
        checkbox('Drop unused tiles/sprites', compact, (v) => { compact = v; }),
        button('💾 Save to workspace', () => this.save(compact)),
        button('⬇ Download', async () => { try { download(await api.encode({ name: this.name, tmp: this.payload(compact) }), this.name); } catch (e) { toast(String(e), 'error'); } }),
        this.origin ? h('span', { class: 'muted small' }, `from ${this.origin}`) : null),
      h('div', { class: 'toolbar' }, this.toolBtns,
        h('span', { class: 'muted' }, '|'), zoomControls(this.host, [0.25, 0.5, 1, 2, 3, 4, 6, 8, 12, 16], { labels: true, fit: () => this.fitZoom() }),
        vcb('tiles', 'tiles'), vcb('bg0', 'layer 0'), vcb('bg1', 'layer 1'), vcb('bg2', 'layer 2'), vcb('shadows', 'shadows'),
        vcb('attrs', 'attributes'), vcb('grid', 'grid'), vcb('bounds', 'sprite bounds')),
      h('div', { class: 'mapedit-body' },
        h('div', { class: 'mapedit-canvas' }, this.host, this.status),
        h('div', { class: 'mapedit-side' }, this.toolPanel = h('div', { class: 'panel' }), this.selBox, this.palTabs, this.palette))));

    this.canvas.addEventListener('mousedown', (e) => this.onDown(e));
    this.canvas.addEventListener('mousemove', (e) => this.onMove(e));
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    if (!this._keys) {
      this._keys = (e) => this.onKey(e);
      window.addEventListener('keydown', this._keys);
    }
    this.setTool(this.tool);
    this.renderPalette();
    this.renderSelection();
    this.paint();
  }

  fitZoom() {
    const r = this.host.getBoundingClientRect();
    const w = (this.host.clientWidth || r.width || (window.innerWidth || 1400) - 420) - 4;
    const hh = (this.host.clientHeight || r.height || (window.innerHeight || 900) - 260) - 4;
    const f = Math.min(w / this.W, hh / this.H);
    if (!(f > 0)) return;
    this.host.setZoom(f >= 1 ? Math.min(16, Math.floor(f)) : Math.max(0.125, Math.floor(f * 8) / 8));
  }

  confirmDiscard() { return !this.dirty || confirm('Discard the unsaved changes to this map?'); }

  setTool(t) {
    this.tool = t;
    this.toolBtns.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
    const p = clear(this.toolPanel);
    const attrSel = select([...ATTR_PRESETS, ...(ATTR_PRESETS.some((a) => a[0] === this.attrValue) ? [] : [[this.attrValue, `${this.attrValue} · custom`]])],
      this.attrValue, (v) => { this.attrValue = +v; });
    const attrNum = h('input', { type: 'number', min: 0, max: 255, value: this.attrValue, style: { width: '4.5em' }, onchange: (e) => { this.attrValue = (+e.target.value) & 255; this.setTool(this.tool); } });
    if (t === 'tile' || t === 'fill') {
      const modeBtn = (m, label, title) => button(label, () => {
        this.brushMode = m;
        if (m === 'super' && this.palTab !== 'super') { this.palTab = 'super'; this.renderPalette(); }
        this.setTool(this.tool); this.paint();
      }, { class: `tiny ${this.brushMode === m ? 'active' : ''}`, title });
      p.append(h('div', { class: 'toolbar' }, h('span', {}, 'Paint '),
        modeBtn('single', 'Single tile', 'Paint one 16×16 tile'),
        modeBtn('super', 'Super tile', 'Paint a multi-tile brush (pick one in the Super tiles tab, or Shift+click the map)')));
      if (this.brushMode === 'super') {
        const b = this.brush;
        p.append(b ? h('div', { class: 'toolbar' }, this.brushThumb(b, 96), h('span', { class: 'muted small' }, `${b.w}×${b.h} tiles (${b.w * 16}×${b.h * 16} px)${b.label ? ` · ${b.label}` : ''}`))
          : h('p', { class: 'muted small' }, 'Pick a super tile in the Super tiles tab, or Shift+click a cell of the map to take the block it belongs to.'));
        p.append(h('p', { class: 'muted small' }, t === 'fill' ? 'The fill repeats the brush, aligned to the clicked cell.' : 'The click sets the top-left cell; dragging lays the brush out on a grid from the first click.'));
      } else {
        p.append(h('div', { class: 'toolbar' }, h('span', {}, 'Tile '), this.selTileCanvas(), h('span', { class: 'muted small' }, `#${this.selTile} of ${this.doc.tiles.length} in this map`)));
      }
      p.append(checkbox('Also set the attribute', this.paintAttrWithTile, (v) => { this.paintAttrWithTile = v; }), h('div', { class: 'toolbar' }, attrSel, attrNum));
    } else if (t === 'attr') {
      p.append(h('div', { class: 'toolbar' }, h('span', {}, 'Attribute '), attrSel, attrNum),
        h('p', { class: 'muted small' }, 'Bits 0-1: 1 = wall; any non-zero value blocks sight unless bits 2-3 are set (see-through). Turn on "attributes" to see them.'));
    } else if (t === 'sprite') {
      const s = this.doc.sprites[this.selSprite];
      p.append(h('div', { class: 'toolbar' }, s ? spriteThumb(s, 56) : h('span', { class: 'muted' }, 'Pick a sprite in the palette below'),
        h('label', {}, 'Layer ', select([[0, '0 (depth y)'], [1, '1 (y+496)'], [2, '2 (y+960)']], this.placeLayer, (v) => { this.placeLayer = +v; })),
        h('label', {}, 'Snap ', select([[0, 'off'], [8, '8 px'], [16, '16 px']], this.snap, (v) => { this.snap = +v; }))));
    } else if (t === 'select') {
      p.append(h('p', { class: 'muted small' }, 'Click a placed sprite to select it; drag to move (Shift: snap to 16 px). Arrow keys nudge, Delete removes.'));
    } else p.append(h('p', { class: 'muted small' }, 'Click a cell to pick its tile and attribute.'));
  }

  selTileCanvas() { const t = this.doc.tiles[this.selTile]; return t ? tileCanvas(t, 2) : h('span', {}, '-'); }

  superMode() { return this.brushMode === 'super' && this.brush && (this.tool === 'tile' || this.tool === 'fill'); }

  brushThumb(b, max = 96) {
    if (!b._cv) b._cv = blockCanvas(b.w, b.h, (i) => (b.tiles[i] == null ? null : this.doc.tiles[b.tiles[i]]));
    const c = makeCanvas(b._cv.width, b._cv.height);
    c.getContext('2d').drawImage(b._cv, 0, 0);
    c.classList.add('pixelated');
    const s = Math.min(2, max / Math.max(c.width, c.height));
    c.style.width = `${Math.max(8, Math.round(c.width * s))}px`;
    return c;
  }

  setBrush(b) {
    this.brush = b; this.brushMode = 'super';
    if (!['tile', 'fill'].includes(this.tool)) this.tool = 'tile';
    this.setTool(this.tool); this.paint();
  }

  // Place the brush with its top-left at (r0, c0); empty brush cells (null) leave the map unchanged.
  stampAt(r0, c0) {
    const b = this.brush; const attr = this.paintAttrWithTile ? this.attrValue : null;
    for (let i = 0; i < b.h; i++) {
      for (let j = 0; j < b.w; j++) {
        const t = b.tiles[i * b.w + j]; const r = r0 + i; const c = c0 + j;
        if (t == null || r < 0 || c < 0 || r >= this.doc.h || c >= this.doc.w) continue;
        this.setCell({ r, c }, t, attr);
      }
    }
  }

  // ------------------------------------------------------------------ rendering
  drawCell(r, c) {
    if (!this._cellImg) { this._cellImg = new ImageData(16, 16); this._cell32 = new Uint32Array(this._cellImg.data.buffer); }
    const t = this.doc.tiles[this.doc.cells[r * this.doc.w + c]];
    if (t) for (let i = 0; i < 256; i++) this._cell32[i] = RGB565_RGBA[t[i]]; else this._cell32.fill(0xff000000);
    this.base.getContext('2d').putImageData(this._cellImg, (c + 1) * 16, (r + 1) * 16);
  }

  redrawBase() {
    const { w, h: hh } = this.doc;
    const img = new ImageData(this.W, this.H);
    const d32 = new Uint32Array(img.data.buffer);
    d32.fill(0xff000000);
    for (let r = 0; r < hh; r++) {
      for (let c = 0; c < w; c++) {
        const t = this.doc.tiles[this.doc.cells[r * w + c]];
        if (!t) continue;
        const ox = (c + 1) * 16; const oy = (r + 1) * 16;
        for (let y = 0; y < 16; y++) {
          let di = (oy + y) * this.W + ox; let si = y * 16;
          for (let x = 0; x < 16; x++) d32[di++] = RGB565_RGBA[t[si++]];
        }
      }
    }
    this.base.getContext('2d').putImageData(img, 0, 0);
  }

  paint() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = null; this.draw(); });
  }

  draw() {
    const { ctx, doc, view: L } = this;
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, this.W, this.H);
    if (L.tiles) ctx.drawImage(this.base, 0, 0);
    const items = [];
    doc.instances.forEach((inst, k) => {
      const layer = Math.min(2, Math.max(0, inst.layer));
      if (!L[`bg${layer}`]) return;
      const spr = doc.sprites[inst.sprite];
      if (!spr) return;
      const b = buildFrame(spr);
      const x = Math.round(inst.x - spr.cx); const y = Math.round(inst.y - spr.cy);
      items.push({ d: LAYER_DEPTH(layer, inst.y), o: 0, k, f: () => ctx.drawImage(b.solid, x, y) });
      if (L.shadows && b.shadow) items.push({ d: inst.y + 0.5, o: 1, k, f: () => ctx.drawImage(b.shadow, x, y) });
    });
    items.sort((a, b) => a.d - b.d || a.o - b.o || a.k - b.k);
    for (const it of items) it.f();
    if (L.attrs) {
      for (let r = 0; r < doc.h; r++) {
        for (let c = 0; c < doc.w; c++) {
          const a = doc.attrs[r * doc.w + c];
          if (!a) continue;
          const x = (c + 1) * 16; const y = (r + 1) * 16;
          if ((a & 3) === 1) { ctx.fillStyle = 'rgba(255,40,40,0.45)'; ctx.fillRect(x, y, 16, 16); }
          if ((a & 3) !== 0 && (a & 0xc) === 0) { ctx.fillStyle = 'rgba(40,120,255,0.35)'; ctx.fillRect(x, y, 16, 16); }
          if ((a & 0xc) !== 0) { ctx.fillStyle = 'rgba(40,255,160,0.30)'; ctx.fillRect(x, y, 16, 16); }
        }
      }
    }
    if (L.grid) {
      ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.beginPath();
      for (let x = 16; x <= this.W - 16; x += 16) { ctx.moveTo(x + 0.5, 16); ctx.lineTo(x + 0.5, this.H - 16); }
      for (let y = 16; y <= this.H - 16; y += 16) { ctx.moveTo(16, y + 0.5); ctx.lineTo(this.W - 16, y + 0.5); }
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.strokeRect(15.5, 15.5, doc.w * 16 + 1, doc.h * 16 + 1);
    doc.instances.forEach((inst, k) => {
      const spr = doc.sprites[inst.sprite];
      if (!spr) return;
      const sel = k === this.selInst;
      if (!L.bounds && !sel) return;
      ctx.strokeStyle = sel ? '#ff0' : ['#0ff', '#f0f', '#fa0'][Math.min(2, Math.max(0, inst.layer))];
      ctx.lineWidth = sel ? 2 : 1;
      ctx.strokeRect(Math.round(inst.x - spr.cx) + 0.5, Math.round(inst.y - spr.cy) + 0.5, spr.w - 1, spr.h - 1);
      if (sel) crosshair(ctx, inst.x, inst.y, '#ff0', 4);
    });
    ctx.lineWidth = 1;
    if (this.hover && this.tool === 'tile' && this.superMode() && this.hover.cell) {
      const { r, c } = this.alignedCell(this.hover.cell); const b = this.brush;
      if (!b._cv) this.brushThumb(b);
      ctx.globalAlpha = 0.7; ctx.drawImage(b._cv, (c + 1) * 16, (r + 1) * 16); ctx.globalAlpha = 1;
      ctx.strokeStyle = '#ff0'; ctx.strokeRect((c + 1) * 16 + 0.5, (r + 1) * 16 + 0.5, b.w * 16 - 1, b.h * 16 - 1);
    } else if (this.hover && (this.tool === 'tile' || this.tool === 'attr' || this.tool === 'fill' || this.tool === 'pick') && this.hover.cell) {
      const { r, c } = this.hover.cell;
      ctx.strokeStyle = '#ff0'; ctx.strokeRect((c + 1) * 16 + 0.5, (r + 1) * 16 + 0.5, 15, 15);
    }
    if (this.hover && this.tool === 'sprite' && this.doc.sprites[this.selSprite]) {
      const s = this.doc.sprites[this.selSprite]; const b = buildFrame(s);
      const [x, y] = this.snapXY(this.hover.x, this.hover.y);
      ctx.globalAlpha = 0.6; ctx.drawImage(b.solid, x - s.cx, y - s.cy); ctx.globalAlpha = 1;
      crosshair(ctx, x, y, '#ff0', 4);
    }
  }

  // ------------------------------------------------------------------ input
  pixelAt(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = Math.floor((e.clientX - rect.left) * this.canvas.width / rect.width);
    const y = Math.floor((e.clientY - rect.top) * this.canvas.height / rect.height);
    const c = Math.floor(x / 16) - 1; const r = Math.floor(y / 16) - 1;
    return { x, y, cell: c >= 0 && r >= 0 && c < this.doc.w && r < this.doc.h ? { r, c } : null };
  }

  snapXY(x, y) { return this.snap ? [Math.round(x / this.snap) * this.snap, Math.round(y / this.snap) * this.snap] : [x, y]; }

  hitInstance(x, y) {
    let best = -1; let bd = -Infinity;
    this.doc.instances.forEach((inst, k) => {
      const spr = this.doc.sprites[inst.sprite];
      if (!spr || !this.view[`bg${Math.min(2, Math.max(0, inst.layer))}`]) return;
      const bx = Math.round(inst.x - spr.cx); const by = Math.round(inst.y - spr.cy);
      if (x < bx || y < by || x >= bx + spr.w || y >= by + spr.h) return;
      buildFrame(spr);
      if (spr._pix[(y - by) * spr.w + (x - bx)] <= 1) return;
      const d = LAYER_DEPTH(inst.layer, inst.y);
      if (d >= bd) { bd = d; best = k; }
    });
    return best;
  }

  setCell(cell, tile, attr) {
    const i = cell.r * this.doc.w + cell.c;
    let ch = false;
    if (tile != null && this.doc.cells[i] !== tile) { this.doc.cells[i] = tile; this.drawCell(cell.r, cell.c); ch = true; }
    if (attr != null && this.doc.attrs[i] !== attr) { this.doc.attrs[i] = attr; ch = true; }
    return ch;
  }

  // During a super-tile stroke the brush is laid out on a grid that starts at the first click.
  alignedCell(cell) {
    const o = this.strokeOrigin; const b = this.brush;
    if (!o || !b) return cell;
    return { r: o.r + Math.floor((cell.r - o.r) / b.h) * b.h, c: o.c + Math.floor((cell.c - o.c) / b.w) * b.w };
  }

  applyAt(p) {
    if (!p.cell) return;
    if (this.tool === 'tile' && this.superMode()) {
      const { r, c } = this.alignedCell(p.cell);
      const k = `${r},${c}`;
      if (k !== this._lastStamp) { this._lastStamp = k; this.stampAt(r, c); }
    } else if (this.tool === 'tile') this.setCell(p.cell, this.selTile, this.paintAttrWithTile ? this.attrValue : null);
    else if (this.tool === 'attr') this.setCell(p.cell, null, this.attrValue);
    this.paint();
  }

  flood(cell) {
    const { w, h: hh, cells } = this.doc;
    const from = cells[cell.r * w + cell.c];
    const b = this.superMode() ? this.brush : null;
    if (!b && from === this.selTile && !this.paintAttrWithTile) return;
    const seen = new Uint8Array(w * hh); const stack = [cell.r * w + cell.c];
    while (stack.length) {
      const i = stack.pop();
      if (seen[i] || cells[i] !== from) continue;
      seen[i] = 1;
      const r = (i / w) | 0; const c = i % w;
      if (b) {
        const t = b.tiles[(((r - cell.r) % b.h + b.h) % b.h) * b.w + (((c - cell.c) % b.w + b.w) % b.w)];
        if (t != null) cells[i] = t;
      } else cells[i] = this.selTile;
      if (this.paintAttrWithTile) this.doc.attrs[i] = this.attrValue;
      if (c > 0) stack.push(i - 1); if (c < w - 1) stack.push(i + 1); if (r > 0) stack.push(i - w); if (r < hh - 1) stack.push(i + w);
    }
    this.redrawBase(); this.paint();
  }

  onDown(e) {
    if (e.button === 1 || (e.button === 0 && e.altKey)) return; // pan (zoomHost)
    const p = this.pixelAt(e);
    if (e.button === 2 || (e.shiftKey && this.tool !== 'select')) { this.pickAt(p); return; }
    if (e.button !== 0) return;
    if (this.tool === 'pick') { this.pickAt(p); return; }
    if (this.tool === 'fill') { if (p.cell) { this.pushUndo(); this.flood(p.cell); } return; }
    if (this.tool === 'sprite') {
      if (!this.doc.sprites[this.selSprite]) { toast('Pick a sprite in the palette first', 'warn'); return; }
      const [x, y] = this.snapXY(p.x, p.y);
      this.pushUndo();
      this.doc.instances.push({ x, y, layer: this.placeLayer, sprite: this.selSprite });
      this.selInst = this.doc.instances.length - 1;
      this.renderSelection(); this.paint();
      return;
    }
    if (this.tool === 'select') {
      const k = this.hitInstance(p.x, p.y);
      this.selInst = k;
      this.renderSelection(); this.paint();
      if (k < 0) return;
      const inst = this.doc.instances[k];
      const start = { x: p.x, y: p.y, ix: inst.x, iy: inst.y };
      let moved = false;
      const move = (ev) => {
        const q = this.pixelAt(ev);
        let nx = start.ix + q.x - start.x; let ny = start.iy + q.y - start.y;
        if (ev.shiftKey) { nx = Math.round(nx / 16) * 16; ny = Math.round(ny / 16) * 16; }
        if (!moved && (nx !== inst.x || ny !== inst.y)) { this.pushUndo(); moved = true; }
        const cur = this.doc.instances[this.selInst];
        if (cur) { cur.x = nx; cur.y = ny; }
        this.paint();
      };
      const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); this.renderSelection(); };
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
      return;
    }
    // tile / attr strokes
    this.pushUndo();
    this.strokeOrigin = p.cell; this._lastStamp = null;
    this.applyAt(p);
    const move = (ev) => this.applyAt(this.pixelAt(ev));
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); this.strokeOrigin = null; };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  }

  pickAt(p) {
    if (!p.cell) return;
    if (this.brushMode === 'super' && (this.tool === 'tile' || this.tool === 'fill')) {
      // take the block the clicked cell was placed with
      const { w, h: hh, cells } = this.doc;
      const pl = findPlacements(cells, w, hh).find((q) => p.cell.c >= q.x && p.cell.c < q.x + q.w && p.cell.r >= q.y && p.cell.r < q.y + q.h);
      if (pl) {
        const tiles = [];
        for (let i = 0; i < pl.h; i++) for (let j = 0; j < pl.w; j++) tiles.push(cells[(pl.y + i) * w + pl.x + j]);
        this.attrValue = this.doc.attrs[p.cell.r * w + p.cell.c];
        this.setBrush({ w: pl.w, h: pl.h, tiles, label: `picked at ${pl.x},${pl.y}` });
        if (this.palTab === 'super') this.renderPalette();
        toast(`Picked a ${pl.w}×${pl.h} super tile`);
        return;
      }
    }
    const i = p.cell.r * this.doc.w + p.cell.c;
    this.selTile = this.doc.cells[i];
    this.attrValue = this.doc.attrs[i];
    if (this.tool === 'pick') this.setTool('tile'); else this.setTool(this.tool);
    if (this.palTab === 'maptiles') this.renderPalette();
    toast(`Picked tile #${this.selTile}, attribute ${this.attrValue}`);
  }

  onMove(e) {
    const p = this.pixelAt(e);
    this.hover = p;
    let txt = `pixel ${p.x},${p.y}`;
    if (p.cell) {
      const i = p.cell.r * this.doc.w + p.cell.c;
      txt += ` · cell ${p.cell.c},${p.cell.r} · tile #${this.doc.cells[i]} · attr ${this.doc.attrs[i]}`;
    }
    const k = this.hitInstance(p.x, p.y);
    if (k >= 0) { const inst = this.doc.instances[k]; txt += ` · sprite #${inst.sprite} at ${inst.x},${inst.y} layer ${inst.layer}`; }
    this.status.textContent = txt;
    if (this.tool !== 'select') this.paint();
  }

  onKey(e) {
    if (!this.el.isConnected || this.el.offsetParent === null) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); this.redo(); return; }
    if (!e.ctrlKey && !e.metaKey && (e.key === '+' || e.key === '=')) { e.preventDefault(); this.host.setZoom(this.host.getZoom() * 2); return; }
    if (!e.ctrlKey && !e.metaKey && e.key === '-') { e.preventDefault(); this.host.setZoom(this.host.getZoom() / 2); return; }
    const inst = this.doc.instances[this.selInst];
    if (!inst) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); this.deleteSelected(); return; }
    const step = e.shiftKey ? 16 : 1;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (d) { e.preventDefault(); this.pushUndo(); inst.x += d[0]; inst.y += d[1]; this.paint(); this.renderSelection(); }
  }

  deleteSelected() {
    if (this.selInst < 0) return;
    this.pushUndo();
    this.doc.instances.splice(this.selInst, 1);
    this.selInst = -1;
    this.renderSelection(); this.paint();
  }

  renderSelection() {
    const box = clear(this.selBox);
    const inst = this.doc.instances[this.selInst];
    if (!inst) { box.append(h('div', { class: 'muted small' }, `${this.doc.w}×${this.doc.h} cells · ${this.doc.tiles.length} tiles · ${this.doc.sprites.length} sprites · ${this.doc.instances.length} placed`)); return; }
    const spr = this.doc.sprites[inst.sprite];
    const num = (v, on) => h('input', { type: 'number', value: v, style: { width: '5em' }, onchange: (e) => { this.pushUndo(); on(+e.target.value); this.paint(); this.renderSelection(); } });
    box.append(h('div', { class: 'panel' }, h('h3', {}, `Placed sprite #${this.selInst}`),
      kv([['Sprite', `#${inst.sprite} ${spr ? `${spr.w}×${spr.h}, centre ${spr.cx},${spr.cy}` : ''}`],
        ['Position', h('span', {}, num(inst.x, (v) => { inst.x = v; }), ' ', num(inst.y, (v) => { inst.y = v; }))],
        ['Layer', select([[0, '0 (depth y)'], [1, '1 (y+496)'], [2, '2 (y+960)']], inst.layer, (v) => { this.pushUndo(); inst.layer = +v; this.paint(); })]]),
      h('div', { class: 'toolbar' },
        button('Duplicate', () => { this.pushUndo(); this.doc.instances.push({ ...inst, x: inst.x + 16, y: inst.y + 16 }); this.selInst = this.doc.instances.length - 1; this.renderSelection(); this.paint(); }),
        button('Use for placing', () => { this.selSprite = inst.sprite; this.placeLayer = inst.layer; this.setTool('sprite'); }),
        button('Delete', () => this.deleteSelected(), { class: 'danger' }))));
  }

  // ------------------------------------------------------------------ palette
  renderPalette() {
    const tabs = [['maptiles', `Map tiles ${this.doc.tiles.length}`], ['super', 'Super tiles'], ['libtiles', `All tiles${LIB ? ` ${LIB.tileCount}` : ''}`],
      ['mapsprites', `Map sprites ${this.doc.sprites.length}`], ['libsprites', `All sprites${LIB ? ` ${LIB.sprites.length}` : ''}`]];
    put(clear(this.palTabs), tabs.map(([id, label]) => h('button', { class: `chip ${this.palTab === id ? 'active' : ''}`, onclick: () => { this.palTab = id; this.renderPalette(); } }, label)));
    const p = clear(this.palette);
    if (LIB?.stale && (this.palTab === 'libtiles' || this.palTab === 'libsprites')) {
      p.append(h('div', { class: 'toolbar' }, h('span', { class: 'muted small' }, 'The archives changed since the library was built.'),
        button('Rebuild', () => { resetLibrary(); this.renderPalette(); }, { class: 'tiny' })));
    }
    if (this.palTab === 'maptiles') p.append(this.tileSheet(this.doc.tiles.length, (i) => this.doc.tiles[i], (i) => { this.selTile = i; this.brushMode = 'single'; if (!['tile', 'fill'].includes(this.tool)) this.setTool('tile'); else this.setTool(this.tool); this.renderPalette(); }, this.selTile));
    else if (this.palTab === 'super') this.renderSuperTiles(p);
    else if (this.palTab === 'mapsprites') p.append(this.spriteGrid(this.doc.sprites.map((s, i) => ({ ...s, _i: i })), (s) => { this.selSprite = s._i; this.setTool('sprite'); this.renderPalette(); }, (s) => s._i === this.selSprite));
    else if (!LIB) {
      const status = h('div', { class: 'muted small' });
      p.append(h('p', { class: 'muted small' }, 'The library collects every ground tile and background sprite of every map in the enabled archives (duplicates removed). Building it reads all .tmp files once.'),
        button('Load the library', async () => {
          try { await loadLibrary((t) => { status.textContent = t; }); this.renderPalette(); } catch (e) { status.textContent = String(e); }
        }), status);
    } else if (this.palTab === 'libtiles') this.renderLibTiles(p);
    else this.renderLibSprites(p);
  }

  // ------------------------------------------------------------------ super tiles palette
  async renderSuperTiles(p) {
    const srcSel = h('select', {}, h('option', { value: '' }, 'this map'));
    api.files().then((rows) => rows.filter((r) => r.ext === 'tmp' && r.name !== this.origin)
      .forEach((r) => srcSel.append(h('option', { value: r.name, selected: r.name === this.stSource }, r.name))));
    srcSel.addEventListener('change', () => { this.stSource = srcSel.value; this.renderPalette(); });
    const minSel = select([[2, '≥ 2 tiles'], [4, '≥ 4 tiles'], [12, '≥ 12 tiles'], [24, '≥ 24 tiles']], this.stMin, (v) => { this.stMin = +v; this.renderPalette(); });
    p.append(h('div', { class: 'toolbar' }, h('label', {}, 'From ', srcSel), minSel,
      checkbox('partly covered', this.stPartial, (v) => { this.stPartial = v; this.renderPalette(); }, { title: 'Also list brushes that lie inside a larger, more used one (usually that brush partly painted over)' })));
    const body = h('div', { class: 'loading' }, 'Detecting…');
    p.append(body);

    // source: this map (its tile indices) or another map (tiles are copied in when a brush is picked)
    let src;
    if (!this.stSource) {
      const d = this.doc;
      src = { name: '', w: d.w, h: d.h, cells: d.cells, tileCount: d.tiles.length, tile: (t) => d.tiles[t] };
    } else {
      try {
        if (this.stSrc?.name !== this.stSource) {
          const m = (await api.map(this.stSource)).map;
          const tb = b64bytes(m.tiles); const cb = b64bytes(m.cells);
          const tiles = [];
          for (let i = 0; i < m.tileCount; i++) tiles.push(new Uint16Array(tb.buffer.slice(i * 512, i * 512 + 512)));
          this.stSrc = { name: this.stSource, w: m.w, h: m.h, cells: new Int16Array(cb.buffer.slice(0)), tileCount: m.tileCount, tile: (t) => tiles[t] };
        }
        src = this.stSrc;
      } catch (e) { body.replaceWith(message(String(e), 'error')); return; }
      if (!body.isConnected) return;
    }
    const an = analyse(src, { keepPartial: this.stPartial, minCells: this.stMin });
    const take = (tiles, w, hh, label, key, sheetPos) => {
      const idx = src.name ? tiles.map((t) => (t == null ? null : this.addTile(src.tile(t)))) : tiles;
      this.setBrush({ w, h: hh, tiles: idx, label: src.name ? `${label} of ${src.name}` : label, key: `${src.name}|${key}`, sheetPos });
      if (src.name) toast(`Copied the ${w}×${hh} super tile into this map's tiles`);
      this.renderPalette();
    };
    const keyOf = (first, w, hh, stride) => `${first},${w},${hh},${stride}`;
    const pickBrush = (b) => {
      const sh = an.sheets.find((x) => x.id === b.sheet);
      take(brushTiles(b, src.tileCount), b.w, b.h, `tile #${b.first}`, keyOf(b.first, b.w, b.h, b.stride),
        sh ? { origin: sh.origin, stride: sh.stride, col: b.col, row: b.row } : null);
    };

    const list = an.brushes.slice(0, 200);
    const cards = list.length ? h('div', { class: 'sprlist' }, list.map((b) => {
      const tl = brushTiles(b, src.tileCount);
      const cv = blockCanvas(b.w, b.h, (i) => (tl[i] == null ? null : src.tile(tl[i])));
      cv.classList.add('pixelated');
      cv.style.width = `${Math.min(96, b.w * 16)}px`;
      const used = `${b.uses}×${b.partial ? ` +${b.partial} partly` : ''}`;
      const active = this.brush?.key === `${src.name}|${keyOf(b.first, b.w, b.h, b.stride)}`;
      return h('div', { class: `card ${active ? 'active' : ''}`, title: `${b.w}×${b.h} tiles · placed ${used} · first tile #${b.first}, sheet ${b.stride} wide`, onclick: () => pickBrush(b) },
        cv, h('div', {}, `${b.w}×${b.h}`), h('div', { class: 'muted' }, used));
    })) : h('div', { class: 'muted' }, 'No super tiles detected (the map may have been painted tile by tile).');

    const sheets = an.sheets.filter((sh) => sh.stride <= 32 && sh.rows * sh.stride >= 4); // wider ones are single-row noise
    body.replaceWith(h('div', {},
      h('p', { class: 'muted small' }, `Detected from how the cells use the tile set: ${an.brushes.length} brushes in ${sheets.length} sheet(s), `
        + `${Math.round(an.cellsInBrushes * 100)}% of the cells. It's a heuristic: if a brush is missing, cut it out of a sheet below.`),
      cards,
      h('h4', {}, 'Tile sheets'),
      h('p', { class: 'muted small' }, 'The tile set as the imported images. Click a tile: the most used brush that contains it. Drag: any rectangle.'),
      sheets.map((sh) => h('div', {},
        h('div', { class: 'muted small' }, `tiles #${Math.max(0, sh.origin + sh.row0 * sh.stride)}–#${Math.min(src.tileCount, sh.origin + (sh.row0 + sh.rows) * sh.stride) - 1} · ${sh.stride} wide · ${sh.uses} placements`),
        this.superSheet(an, sh, src, take, keyOf)))));
  }

  // One sheet of the tile set; click picks the most used brush containing the tile, drag a rectangle.
  superSheet(an, sh, src, take, keyOf) {
    const sw = sh.stride; const rows = sh.rows; const s = 17;
    const tileAt = (row, col) => { const t = sh.origin + (sh.row0 + row) * sw + col; return t >= 0 && t < src.tileCount ? t : null; };
    const c = makeCanvas(sw * s, Math.max(1, rows) * s);
    const cx = c.getContext('2d');
    const img = new ImageData(16, 16); const d32 = new Uint32Array(img.data.buffer);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < sw; col++) {
        const t = tileAt(row, col);
        if (t == null) continue;
        const tile = src.tile(t);
        for (let k = 0; k < 256; k++) d32[k] = RGB565_RGBA[tile[k]];
        cx.putImageData(img, col * s, row * s);
      }
    }
    const base = makeCanvas(c.width, c.height); base.getContext('2d').drawImage(c, 0, 0);
    const outline = (col, row, w, hh, color) => { cx.strokeStyle = color; cx.lineWidth = 2; cx.strokeRect(col * s, row * s, w * s - 1, hh * s - 1); };
    const redraw = (drag) => {
      cx.drawImage(base, 0, 0);
      const b = this.brush;
      if (b?.sheetPos && b.key?.startsWith(`${src.name}|`) && b.sheetPos.origin === sh.origin && b.sheetPos.stride === sw) outline(b.sheetPos.col, b.sheetPos.row - sh.row0, b.w, b.h, '#ff0');
      if (drag) outline(drag.col, drag.row, drag.w, drag.h, '#0ff');
    };
    redraw();
    c.classList.add('tilesheet', 'pixelated');
    c.style.width = `${c.width * (sw > 8 || rows > 40 ? 1 : 2)}px`;
    const at = (e) => {
      const r = c.getBoundingClientRect();
      return [Math.max(0, Math.min(sw - 1, Math.floor((e.clientX - r.left) / r.width * sw))),
        Math.max(0, Math.min(rows - 1, Math.floor((e.clientY - r.top) / r.height * rows)))];
    };
    const takeRect = (col, row, w, hh, label, key) => {
      const tiles = sheetRect(sh, src.tileCount, col, sh.row0 + row, w, hh);
      if (tiles.every((t) => t == null)) { redraw(); return; }
      take(tiles, w, hh, label, key, { origin: sh.origin, stride: sw, col, row: sh.row0 + row });
    };
    c.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const [x0, y0] = at(e); let rect = null;
      const move = (ev) => {
        const [x1, y1] = at(ev);
        if (x1 === x0 && y1 === y0 && !rect) return;
        rect = { col: Math.min(x0, x1), row: Math.min(y0, y1), w: Math.abs(x1 - x0) + 1, h: Math.abs(y1 - y0) + 1 };
        redraw(rect);
      };
      const up = () => {
        window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
        if (rect) { takeRect(rect.col, rect.row, rect.w, rect.h, `${rect.w}×${rect.h} from the sheet`, `rect ${sh.origin},${sw},${rect.col},${sh.row0 + rect.row},${rect.w},${rect.h}`); return; }
        const t = tileAt(y0, x0);
        if (t == null) return;
        // the most used detected brush of this sheet that contains the tile (all sizes), else the tile alone
        const all = analyse(src, { keepPartial: true, minCells: 1 }).brushes;
        const hit = all.filter((b) => b.stride === sw && brushTiles(b, src.tileCount).includes(t) && (b.first - sh.origin) % sw + b.w <= sw)
          .sort((a, b) => b.uses - a.uses || b.w * b.h - a.w * a.h)[0];
        if (hit) {
          const d = hit.first - sh.origin;
          takeRect(d % sw, Math.floor(d / sw) - sh.row0, hit.w, hit.h, `tile #${hit.first}`, keyOf(hit.first, hit.w, hit.h, hit.stride));
        } else takeRect(x0, y0, 1, 1, `tile #${t}`, `rect ${sh.origin},${sw},${x0},${sh.row0 + y0},1,1`);
      };
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
    });
    c.addEventListener('mousemove', (e) => {
      const [x, y] = at(e); const t = tileAt(y, x);
      c.title = t != null ? `tile #${t}` : '';
    });
    return c;
  }

  tileSheet(count, get, onpick, active, ids) {
    const cols = LIB_COLS; const rows = Math.ceil(count / cols); const s = 17;
    const c = makeCanvas(cols * s, Math.max(1, rows) * s);
    const cx = c.getContext('2d');
    const img = new ImageData(16, 16); const d32 = new Uint32Array(img.data.buffer);
    for (let i = 0; i < count; i++) {
      const t = get(i);
      if (!t) continue;
      for (let k = 0; k < 256; k++) d32[k] = RGB565_RGBA[t[k]];
      cx.putImageData(img, (i % cols) * s, Math.floor(i / cols) * s);
    }
    if (active >= 0 && active < count) { cx.strokeStyle = '#ff0'; cx.lineWidth = 1; cx.strokeRect((active % cols) * s - 0.5, Math.floor(active / cols) * s - 0.5, 17, 17); }
    c.classList.add('tilesheet');
    c.style.width = `${c.width * 2}px`;
    c.addEventListener('click', (e) => {
      const r = c.getBoundingClientRect();
      const i = Math.floor((e.clientY - r.top) / r.height * c.height / s) * cols + Math.floor((e.clientX - r.left) / r.width * c.width / s);
      if (i >= 0 && i < count) onpick(i);
    });
    c.addEventListener('mousemove', (e) => {
      const r = c.getBoundingClientRect();
      const i = Math.floor((e.clientY - r.top) / r.height * c.height / s) * cols + Math.floor((e.clientX - r.left) / r.width * c.width / s);
      c.title = i >= 0 && i < count ? (ids ? `library tile #${ids[i]}` : `tile #${i}`) : '';
    });
    return c;
  }

  mapFilterSelect(onchange) {
    return select([['', `every map (${LIB.maps.length})`], ...LIB.maps.map((m) => [m.name, `${m.name} (${m.tiles.length} tiles, ${m.sprites.length} sprites)`])], this.libMap, (v) => { this.libMap = v; this.libPage = 0; this.sprPage = 0; onchange(); }, { style: { maxWidth: '100%' } });
  }

  renderLibTiles(p) {
    const ids = this.libMap ? LIB.maps.find((m) => m.name === this.libMap)?.tiles || [] : null;
    const total = ids ? ids.length : LIB.tileCount;
    const pages = Math.max(1, Math.ceil(total / LIB_PAGE));
    this.libPage = Math.min(this.libPage, pages - 1);
    const start = this.libPage * LIB_PAGE; const n = Math.min(LIB_PAGE, total - start);
    const pageIds = Array.from({ length: n }, (_, i) => (ids ? ids[start + i] : start + i));
    p.append(h('div', { class: 'toolbar' }, this.mapFilterSelect(() => this.renderPalette())),
      h('div', { class: 'toolbar' }, button('◀', () => { this.libPage = Math.max(0, this.libPage - 1); this.renderPalette(); }, { disabled: this.libPage === 0 }),
        h('span', { class: 'muted small' }, `page ${this.libPage + 1}/${pages} · ${total} tiles`),
        button('▶', () => { this.libPage = Math.min(pages - 1, this.libPage + 1); this.renderPalette(); }, { disabled: this.libPage >= pages - 1 })),
      h('p', { class: 'muted small' }, 'Click a tile to add it to this map and paint with it.'),
      this.tileSheet(n, (i) => LIB.tiles.subarray(pageIds[i] * 256, pageIds[i] * 256 + 256), (i) => {
        this.selTile = this.addTile(LIB.tiles.subarray(pageIds[i] * 256, pageIds[i] * 256 + 256));
        this.brushMode = 'single';
        if (!['tile', 'fill'].includes(this.tool)) this.setTool('tile'); else this.setTool(this.tool);
        toast(`Tile added as #${this.selTile} of this map`);
        this.renderPalette();
      }, -1, pageIds));
  }

  async renderLibSprites(p) {
    const q = this.sprFilter.toLowerCase();
    let list = LIB.sprites;
    if (this.libMap) list = list.filter((s) => s.maps.includes(this.libMap));
    if (q) list = list.filter((s) => s.maps.some((m) => m.toLowerCase().includes(q)) || `${s.w}x${s.h}` === q);
    const pages = Math.max(1, Math.ceil(list.length / SPR_PAGE));
    this.sprPage = Math.min(this.sprPage, pages - 1);
    const page = list.slice(this.sprPage * SPR_PAGE, this.sprPage * SPR_PAGE + SPR_PAGE);
    const filterIn = h('input', { type: 'search', placeholder: 'map name or WxH', value: this.sprFilter, size: 14 });
    filterIn.addEventListener('change', () => { this.sprFilter = filterIn.value.trim(); this.sprPage = 0; this.renderPalette(); });
    const grid = h('div', { class: 'loading' }, 'Loading sprites…');
    p.append(h('div', { class: 'toolbar' }, this.mapFilterSelect(() => this.renderPalette())),
      h('div', { class: 'toolbar' }, filterIn,
        button('◀', () => { this.sprPage = Math.max(0, this.sprPage - 1); this.renderPalette(); }, { disabled: this.sprPage === 0 }),
        h('span', { class: 'muted small' }, `page ${this.sprPage + 1}/${pages} · ${list.length} sprites`),
        button('▶', () => { this.sprPage = Math.min(pages - 1, this.sprPage + 1); this.renderPalette(); }, { disabled: this.sprPage >= pages - 1 })),
      grid);
    const sprites = await librarySprites(page.map((s) => s.id));
    if (!grid.isConnected) return;
    grid.replaceWith(this.spriteGrid(sprites, (s) => {
      this.selSprite = this.addSprite(s);
      this.setTool('sprite');
      toast(`Sprite added as #${this.selSprite} of this map — click on the map to place it`);
    }, () => false, (s) => `#${s.id} ${s.w}×${s.h} · placed ${s.uses}× in ${s.maps.length} map(s): ${s.maps.slice(0, 6).join(', ')}${s.maps.length > 6 ? '…' : ''}`));
  }

  spriteGrid(sprites, onpick, isActive, titleOf) {
    if (!sprites.length) return h('div', { class: 'muted' }, 'No sprites.');
    return h('div', { class: 'sprlist' }, sprites.map((s) => h('div', { class: `card ${isActive(s) ? 'active' : ''}`, title: titleOf ? titleOf(s) : `${s.w}×${s.h}, centre ${s.cx},${s.cy}`, onclick: () => onpick(s) },
      spriteThumb(s), h('div', {}, `${s.w}×${s.h}`), s.maps ? h('div', { class: 'muted' }, `${s.maps.length} map(s)`) : h('div', { class: 'muted' }, `#${s._i}`))));
  }

  // ------------------------------------------------------------------ save
  async save(compact) {
    const name = (this.name || '').trim();
    if (!/\.tmp$/i.test(name)) { toast('The file name must end in .tmp', 'warn'); return; }
    const body = { name, tmp: this.payload(compact) };
    try {
      let r;
      try { r = await api.save(body); } catch (e) {
        if (e.status === 409 && confirm(`${name} already exists in the workspace. Overwrite it?`)) r = await api.save({ ...body, overwrite: true }); else throw e;
      }
      this.dirty = false;
      if (this.onSaved) this.onSaved(r); else toast(`Saved ${r.saved} (${fmtSize(r.size)}) to the workspace`, 'ok');
    } catch (e) { toast(String(e), 'error'); }
  }
}
