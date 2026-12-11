// Map (.tmp) renderer with layers, optionally composed with scene objects.
//
// Engine rules (pakviewer/formats/tmp.py):
//   cell (r,c) at ((c+1)*16, (r+1)*16); sprite instance top-left = (x - cx, y - cy);
//   depth: layer 0 -> y, layer 1 -> y+496, layer 2 -> y+960; shadows sit at depth y and
//   darken whatever was drawn below them (painter's order).
import { h, clear, checkbox, button, select, zoomHost, zoomControls, kv } from '../core/ui.js';
import { b64bytes, buildFrame, crosshair, drawFrame, makeCanvas, RGB565_RGBA } from './gfx.js';
import { resolveFrame } from './player.js';
import { decodeUserFlags } from './userflags.js';

const LAYER_NAMES = ['Layer 0 (depth y)', 'Layer 1 (y+496)', 'Layer 2 (y+960)'];

export class MapView {
  // map: parsed tmp; opts: {objects?: [{...drawable, data}], title?, onpick?}
  constructor(map, opts = {}) {
    this.map = map;
    this.opts = opts;
    this.objects = opts.objects || [];
    this.cells = new Int16Array(b64bytes(map.cells).buffer);
    this.attrs = b64bytes(map.attrs);
    this.tiles = new Uint16Array(b64bytes(map.tiles).buffer);
    this.layers = {
      tiles: true, bg0: true, bg1: true, bg2: true, shadows: true, objects: true, objShadows: true,
      areas: true, labels: false, grid: false, collision: false, sight: false, bounds: false,
    };
    this.mode = 'map';
    this.counter = 0;
    this.animate = false;
    this.selected = null;
    this.highlightSprite = -1;
    this.canvas = makeCanvas(map.pixelW, map.pixelH);
    this.ctx = this.canvas.getContext('2d');
    this.root = h('div', { class: 'mapview' });
    this.layerCounts = [0, 0, 0];
    for (const i of map.instances) this.layerCounts[Math.min(2, Math.max(0, i.layer))]++;
    this.build();
    this.render();
  }

  baseCanvas() {
    if (this._base) return this._base;
    const { map } = this;
    const W = map.pixelW; const H = map.pixelH;
    const img = new ImageData(W, H);
    const d32 = new Uint32Array(img.data.buffer);
    for (let r = 0; r < map.h; r++) {
      for (let c = 0; c < map.w; c++) {
        const t = this.cells[r * map.w + c];
        if (t < 0 || t >= map.tileCount) continue;
        const ox = (c + 1) * 16; const oy = (r + 1) * 16;
        const base = t * 256;
        for (let y = 0; y < 16; y++) {
          let di = (oy + y) * W + ox;
          let si = base + y * 16;
          for (let x = 0; x < 16; x++) d32[di++] = RGB565_RGBA[this.tiles[si++]];
        }
      }
    }
    const c = makeCanvas(W, H);
    c.getContext('2d').putImageData(img, 0, 0);
    this._base = c;
    return c;
  }

  build() {
    const r = this.root;
    clear(r);
    this.host = zoomHost(this.canvas, { zoom: 1 });
    this.hover = h('div', { class: 'hoverinfo' }, 'Hover the map for coordinates');
    this.detail = h('div', { class: 'detail' });
    const L = this.layers;
    const cb = (key, label) => checkbox(label, L[key], (v) => { L[key] = v; this.render(); });
    const modeSel = select([['map', 'Composed map'], ['sprites', 'Background sprites separately'], ['tiles', 'Tile set']],
      this.mode, (v) => { this.mode = v; this.render(); });
    const layerBox = h('div', { class: 'layers' },
      h('strong', {}, 'Layers'),
      cb('tiles', 'Ground tiles'),
      cb('bg0', `${LAYER_NAMES[0]} — ${this.layerCounts[0]}`),
      cb('bg1', `${LAYER_NAMES[1]} — ${this.layerCounts[1]}`),
      cb('bg2', `${LAYER_NAMES[2]} — ${this.layerCounts[2]}`),
      cb('shadows', 'Background shadows'),
      this.objects.length ? cb('objects', `Scene objects — ${this.objects.filter((o) => o.act).length}`) : null,
      this.objects.length ? cb('objShadows', 'Object shadows') : null,
      this.objects.length ? cb('areas', 'Gates / rects') : null,
      this.objects.length ? cb('labels', 'Labels') : null,
      h('strong', {}, 'Overlays'),
      cb('collision', 'Collision (walls)'),
      cb('sight', 'Line of sight'),
      cb('grid', '16px grid'),
      cb('bounds', 'Sprite bounds'));
    const animBtn = this.objects.length ? checkbox('Animate', this.animate, (v) => { this.animate = v; if (v) this.tick(); }) : null;
    const tb = h('div', { class: 'toolbar' }, modeSel, zoomControls(this.host), animBtn,
      button('Export PNG', () => this.exportPng()),
      h('span', { class: 'muted' }, `${this.map.w}×${this.map.h} tiles · ${this.map.tileCount} unique tiles · ${this.map.sprites.length} sprites · ${this.map.instances.length} placed`));
    this.side = h('div', { class: 'mapside' }, layerBox, this.hover, this.detail);
    this.galleryHost = h('div', { class: 'gallery' });
    r.append(tb, h('div', { class: 'mapbody' }, h('div', { class: 'mapmain' }, this.host, this.galleryHost), this.side));
    this.canvas.addEventListener('mousemove', (e) => this.onHover(e));
    this.canvas.addEventListener('click', (e) => this.onClick(e));
  }

  setObjects(objs) { this.objects = objs; this.build(); this.render(); }

  // ---------------------------------------------------------------------------------
  render() {
    const isMap = this.mode === 'map';
    this.host.style.display = isMap ? '' : 'none';
    this.galleryHost.style.display = isMap ? 'none' : '';
    if (!isMap) { this.renderGallery(); return; }
    const { ctx, map, layers: L } = this;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, map.pixelW, map.pixelH);
    if (L.tiles) ctx.drawImage(this.baseCanvas(), 0, 0);

    const items = [];
    const sprites = map.sprites;
    map.instances.forEach((inst, idx) => {
      const layer = Math.min(2, Math.max(0, inst.layer));
      if (!L[`bg${layer}`]) return;
      const spr = sprites[inst.sprite];
      if (!spr) return;
      items.push({ d: inst.depth, o: 0, f: () => {
        const b = buildFrame(spr);
        ctx.drawImage(b.solid, inst.x - spr.cx, inst.y - spr.cy);
      } });
      if (L.shadows && spr.hasShadow) {
        items.push({ d: inst.y + 0.5, o: 1, f: () => {
          const b = buildFrame(spr);
          if (b.shadow) ctx.drawImage(b.shadow, inst.x - spr.cx, inst.y - spr.cy);
        } });
      }
      inst._idx = idx;
    });
    if (L.objects) {
      for (const o of this.objects) {
        if (!o.data) continue;
        const ai = Math.max(0, o.data.act.actions.findIndex((a) => a.name === o.action));
        const { frame } = resolveFrame(o.data, ai, o.dir ?? 0, this.counter + (o.phase || 0));
        if (!frame) continue;
        const opt = { dx: o.data.act.dx, dy: o.data.act.dy };
        items.push({ d: o.depth, o: 0, f: () => drawFrame(ctx, frame, o.px, o.py, { ...opt, part: 'solid' }) });
        if (L.objShadows) items.push({ d: (o.shadowDepth ?? o.depth) + 0.5, o: 1, f: () => drawFrame(ctx, frame, o.px, o.py, { ...opt, part: 'shadow' }) });
      }
    }
    items.sort((a, b) => a.d - b.d || a.o - b.o);
    for (const it of items) it.f();

    if (L.collision || L.sight) this.drawAttrs();
    if (L.grid) this.drawGrid();
    if (L.bounds || this.highlightSprite >= 0) this.drawBounds();
    if (this.objects.length) this.drawSceneOverlays();
    if (this.selected?.box) {
      const b = this.selected.box;
      ctx.strokeStyle = '#ff0'; ctx.lineWidth = 2;
      ctx.strokeRect(b.x, b.y, b.w, b.h); ctx.lineWidth = 1;
    }
  }

  drawAttrs() {
    const { ctx, map, attrs, layers: L } = this;
    for (let r = 0; r < map.h; r++) {
      for (let c = 0; c < map.w; c++) {
        const a = attrs[r * map.w + c];
        const x = (c + 1) * 16; const y = (r + 1) * 16;
        // FillTmpTileLayout: (a&3)==1 -> wall; (a&3)!=0 -> opaque unless (a&0xc)!=0
        if (L.collision && (a & 3) === 1) { ctx.fillStyle = 'rgba(255,40,40,0.45)'; ctx.fillRect(x, y, 16, 16); }
        if (L.sight && (a & 3) !== 0 && (a & 0xc) === 0) { ctx.fillStyle = 'rgba(40,120,255,0.35)'; ctx.fillRect(x, y, 16, 16); }
        if (L.sight && (a & 0xc) !== 0) { ctx.fillStyle = 'rgba(40,255,160,0.30)'; ctx.fillRect(x, y, 16, 16); }
      }
    }
  }

  drawGrid() {
    const { ctx, map } = this;
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.beginPath();
    for (let x = 0; x <= map.pixelW; x += 16) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, map.pixelH); }
    for (let y = 0; y <= map.pixelH; y += 16) { ctx.moveTo(0, y + 0.5); ctx.lineTo(map.pixelW, y + 0.5); }
    ctx.stroke();
  }

  drawBounds() {
    const { ctx, map } = this;
    for (const inst of map.instances) {
      const spr = map.sprites[inst.sprite];
      if (!spr) continue;
      const hl = inst.sprite === this.highlightSprite;
      if (!this.layers.bounds && !hl) continue;
      ctx.strokeStyle = hl ? '#ff0' : ['#0ff', '#f0f', '#fa0'][Math.min(2, inst.layer)];
      ctx.lineWidth = hl ? 2 : 1;
      ctx.strokeRect(inst.x - spr.cx + 0.5, inst.y - spr.cy + 0.5, spr.w - 1, spr.h - 1);
    }
    ctx.lineWidth = 1;
  }

  drawSceneOverlays() {
    const { ctx, layers: L } = this;
    ctx.font = '10px monospace';
    for (const o of this.objects) {
      if (o.kind === 'area' && L.areas) {
        ctx.fillStyle = o.cmd === 'rect' ? 'rgba(255,200,0,0.18)' : 'rgba(0,200,255,0.2)';
        ctx.strokeStyle = o.cmd === 'rect' ? '#fc0' : '#0cf';
        ctx.fillRect(o.x1, o.y1, o.x2 - o.x1, o.y2 - o.y1);
        ctx.strokeRect(o.x1 + 0.5, o.y1 + 0.5, o.x2 - o.x1 - 1, o.y2 - o.y1 - 1);
        if (L.labels || true) {
          ctx.fillStyle = '#fff';
          ctx.fillText(o.cmd === 'rect' ? `rect script ${o.script}` : `→ ${o.target}`, o.x1 + 2, o.y1 + 10);
        }
      } else if (o.kind === 'marker' || (o.act && !o.data && L.objects)) {
        ctx.fillStyle = '#f0f';
        ctx.fillRect(o.px - 3, o.py - 3, 6, 6);
        if (L.labels) { ctx.fillStyle = '#fff'; ctx.fillText(o.label || o.act || o.cmd, o.px + 5, o.py); }
      }
      if (L.labels && o.data) {
        ctx.fillStyle = '#fff';
        ctx.fillText(o.character || o.act.replace(/\.act$/i, ''), o.px - 10, o.py + 12);
        crosshair(ctx, o.px, o.py, '#ff0', 3);
      }
    }
  }

  // ---------------------------------------------------------------------------------
  renderGallery() {
    const g = clear(this.galleryHost);
    const { map } = this;
    if (this.mode === 'tiles') {
      const cols = 32;
      const rows = Math.ceil(map.tileCount / cols);
      const c = makeCanvas(cols * 17, rows * 17);
      const cx = c.getContext('2d');
      const img = new ImageData(16, 16);
      const d32 = new Uint32Array(img.data.buffer);
      for (let t = 0; t < map.tileCount; t++) {
        for (let i = 0; i < 256; i++) d32[i] = RGB565_RGBA[this.tiles[t * 256 + i]];
        cx.putImageData(img, (t % cols) * 17, Math.floor(t / cols) * 17);
      }
      c.style.width = `${c.width * 2}px`;
      c.classList.add('pixelated');
      g.append(h('p', { class: 'muted' }, `${map.tileCount} unique 16×16 ground tiles (index = row × 32 + column)`), c);
      return;
    }
    const usage = new Array(map.sprites.length).fill(0);
    const layersOf = map.sprites.map(() => new Set());
    for (const i of map.instances) { usage[i.sprite]++; layersOf[i.sprite]?.add(i.layer); }
    map.sprites.forEach((spr, idx) => {
      const b = buildFrame(spr);
      const c = makeCanvas(spr.w, spr.h);
      const cx = c.getContext('2d');
      cx.fillStyle = '#5a6a4a'; cx.fillRect(0, 0, spr.w, spr.h);
      if (this.layers.shadows && b.shadow) cx.drawImage(b.shadow, 0, 0);
      cx.drawImage(b.solid, 0, 0);
      crosshair(cx, spr.cx, spr.cy);
      c.classList.add('pixelated');
      const card = h('div', { class: `card ${idx === this.highlightSprite ? 'active' : ''}`, onclick: () => {
        this.highlightSprite = this.highlightSprite === idx ? -1 : idx;
        this.renderGallery();
      } }, c, h('div', {}, `#${idx} ${spr.w}×${spr.h}`),
      h('div', { class: 'muted' }, `centre ${spr.cx},${spr.cy} · overlay ${spr.overlay}`),
      h('div', { class: 'muted' }, `placed ${usage[idx]}× · layer ${[...layersOf[idx]].join('/') || '-'}`));
      g.append(card);
    });
    if (this.highlightSprite >= 0) {
      g.prepend(h('p', { class: 'muted' }, `Sprite #${this.highlightSprite} is highlighted on the composed map.`));
    }
  }

  // ---------------------------------------------------------------------------------
  pixelAt(e) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: Math.floor((e.clientX - rect.left) * this.canvas.width / rect.width),
      y: Math.floor((e.clientY - rect.top) * this.canvas.height / rect.height),
    };
  }

  hitTest(x, y) {
    // topmost scene object, then background instances (highest depth first)
    const hits = [];
    for (const o of this.objects) {
      if (o.kind === 'area') {
        if (x >= o.x1 && x < o.x2 && y >= o.y1 && y < o.y2) hits.push({ d: -1, kind: 'area', o, box: { x: o.x1, y: o.y1, w: o.x2 - o.x1, h: o.y2 - o.y1 } });
        continue;
      }
      if (!o.data) {
        if (o.px != null && Math.abs(x - o.px) < 5 && Math.abs(y - o.py) < 5) hits.push({ d: 1e9, kind: 'object', o, box: { x: o.px - 4, y: o.py - 4, w: 8, h: 8 } });
        continue;
      }
      const ai = Math.max(0, o.data.act.actions.findIndex((a) => a.name === o.action));
      const { frame } = resolveFrame(o.data, ai, o.dir ?? 0, this.counter + (o.phase || 0));
      if (!frame) continue;
      const bx = o.px - (frame.ax - o.data.act.dx); const by = o.py - (frame.ay - o.data.act.dy);
      if (x >= bx && x < bx + frame.w && y >= by && y < by + frame.h) {
        buildFrame(frame);
        const v = frame._pix[(y - by) * frame.w + (x - bx)];
        if (v > 1) hits.push({ d: o.depth, kind: 'object', o, box: { x: bx, y: by, w: frame.w, h: frame.h } });
      }
    }
    for (const inst of this.map.instances) {
      const spr = this.map.sprites[inst.sprite];
      if (!spr || !this.layers[`bg${Math.min(2, Math.max(0, inst.layer))}`]) continue;
      const bx = inst.x - spr.cx; const by = inst.y - spr.cy;
      if (x >= bx && x < bx + spr.w && y >= by && y < by + spr.h) {
        buildFrame(spr);
        const v = spr._pix[(y - by) * spr.w + (x - bx)];
        if (v > 1) hits.push({ d: inst.depth, kind: 'bg', inst, spr, box: { x: bx, y: by, w: spr.w, h: spr.h } });
      }
    }
    hits.sort((a, b) => b.d - a.d);
    return hits;
  }

  onHover(e) {
    const { x, y } = this.pixelAt(e);
    const c = Math.floor(x / 16) - 1; const r = Math.floor(y / 16) - 1;
    const { map } = this;
    let txt = `pixel ${x},${y} · scene grid ${c},${r}`;
    if (c >= 0 && r >= 0 && c < map.w && r < map.h) {
      const a = this.attrs[r * map.w + c];
      txt += ` · tile #${this.cells[r * map.w + c]} · attr 0x${a.toString(16).padStart(2, '0')}` +
        `${(a & 3) === 1 ? ' wall' : ''}${(a & 3) && !(a & 0xc) ? ' opaque' : ''}`;
    }
    const hit = this.hitTest(x, y)[0];
    if (hit) txt += hit.kind === 'bg' ? ` · bg sprite #${hit.inst.sprite} (layer ${hit.inst.layer})` : ` · ${hit.o.cmd} ${hit.o.act || hit.o.target || ''}`;
    this.hover.textContent = txt;
  }

  onClick(e) {
    const { x, y } = this.pixelAt(e);
    const hit = this.hitTest(x, y)[0];
    this.selected = hit || null;
    clear(this.detail);
    if (hit?.kind === 'bg') {
      const { inst, spr } = hit;
      this.detail.append(kv([
        ['Background sprite', `#${inst.sprite}`], ['Position', `${inst.x}, ${inst.y}`], ['Layer', `${inst.layer} (depth ${inst.depth})`],
        ['Size', `${spr.w}×${spr.h}`], ['Centre', `${spr.cx}, ${spr.cy}`], ['Overlay byte', spr.overlay], ['Shadow', spr.hasShadow ? 'yes' : 'no'],
      ]), button('Highlight all placements', () => { this.highlightSprite = inst.sprite; this.render(); }));
    } else if (hit) {
      const o = hit.o;
      this.detail.append(kv([
        ['Command', o.cmd], ['Line', o.line], ['Source', h('code', {}, o.text)],
        o.character ? ['Character', o.character] : null,
        o.flags != null ? ['User flags', h('span', {}, h('code', {}, Number(o.flags).toString(16)), ' ', h('span', { class: 'muted small' }, decodeUserFlags(o.flags).join(' · ')))] : null,
        o.act ? ['Act', o.act] : null, o.action ? ['Action', o.action] : null,
        o.cond?.length ? ['Conditions', o.cond.join(' & ')] : null,
        o.target ? ['Target scene', o.target] : null,
      ]));
      this.opts.onpick?.(o, this.detail);
    }
    this.render();
  }

  tick() {
    if (!this.animate || !this.root.isConnected) return;
    this.counter++;
    this.render();
    setTimeout(() => requestAnimationFrame(() => this.tick()), this.opts.tickMs || 45);
  }

  exportPng() {
    this.canvas.toBlob((b) => {
      const a = h('a', { href: URL.createObjectURL(b), download: `${this.opts.title || 'map'}.png` });
      document.body.append(a); a.click(); a.remove();
    });
  }
}
