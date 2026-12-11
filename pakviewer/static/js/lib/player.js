// Animation player for an act + sprite sheet, drawn the way the engine draws units:
// per-frame palette, index-1 shadows, anchor offset (ax - act.dx, ay - act.dy), and
// direction-major frame layout (frame = seq[i] + dir * framesPerDir).
import { h, clear, select, checkbox, button, zoomHost, zoomControls } from '../core/ui.js';
import { BACKGROUNDS, buildFrame, crosshair, drawFrame, frameBounds, makeCanvas, paintBackground } from './gfx.js';

// Sprite-sheet direction blocks, verified against the character sprites (orientation 7 faces south).
export const DIR_NAMES = ['SW', 'W', 'NW', 'N', 'NE', 'E', 'SE', 'S'];
export const DIR_SOUTH = 7;
// compass layout for the 3x3 direction picker (orientation index or null)
const COMPASS = [2, 3, 4, 1, null, 5, 0, 7, 6];

export function resolveFrame(data, actionIdx, dir, counter) {
  const { act, sprite } = data;
  const a = act.actions[actionIdx];
  if (!a || !a.frames.length || !sprite) return { frame: null, sprIndex: -1, seqIndex: 0 };
  const n = a.frames.length;
  const seqIndex = ((counter % n) + n) % n;
  const fpd = act.framesPerDir || 0;
  const sprIndex = a.frames[seqIndex] + (dir & 7) * fpd;
  return { frame: sprite.frames[sprIndex] || null, sprIndex, seqIndex };
}

export class AnimationPlayer {
  // data: {name, act, sprite, directionCount}
  constructor(data, opts = {}) {
    this.data = data;
    this.opts = opts;
    this.action = Math.max(0, opts.action != null ? data.act.actions.findIndex((a) => a.name === opts.action) : 0);
    this.dir = opts.dir ?? (this.dirCount > DIR_SOUTH ? DIR_SOUTH : 0);
    this.counter = 0;
    this.mode = opts.autoplay === false ? 'paused' : 'loop';
    this.tickMs = opts.tickMs ?? 45;
    this.bg = opts.bg ?? 'checker';
    this.showShadow = true;
    this.showAnchor = opts.showAnchor ?? false;
    this.showBounds = false;
    this.showGround = false;
    this.canvas = makeCanvas(64, 64);
    this.ctx = this.canvas.getContext('2d');
    this.root = h('div', { class: 'player' });
    this._raf = null;
    this._last = 0;
    this._waits = 0;
    this.build();
    this.layout();
    this.draw();
    this.start();
  }

  get actions() { return this.data.act.actions; }
  get dirCount() { return Math.max(1, Math.min(8, this.data.directionCount || 1)); }

  build() {
    const r = this.root;
    clear(r);
    this.host = zoomHost(this.canvas, { zoom: this.opts.zoom ?? 3 });
    this.info = h('div', { class: 'player-info' });
    this.scrub = h('input', { type: 'range', min: 0, max: 0, value: 0, class: 'scrub' });
    this.scrub.addEventListener('input', () => { this.mode = 'paused'; this.counter = +this.scrub.value; this.syncButtons(); this.draw(); });

    this.actionSel = select(this.actions.map((a, i) => [i, `${a.name} (${a.frames.length})`]), this.action, (v) => {
      this.action = +v; this.counter = 0; this.layout(); this.draw(); this.renderStrip();
    });

    const dirGrid = h('div', { class: 'dirgrid', title: 'Direction (orientation & 7)' });
    this.dirBtns = [];
    for (const d of COMPASS) {
      if (d == null) { dirGrid.append(h('span', { class: 'dirc' }, '•')); continue; }
      const b = button(DIR_NAMES[d], () => { this.dir = d; this.layout(); this.draw(); this.renderStrip(); this.syncButtons(); },
        { disabled: d >= this.dirCount, title: `orientation ${d}` });
      b.dataset.dir = d;
      this.dirBtns.push(b);
      dirGrid.append(b);
    }

    this.btnLoop = button('⟳ Loop', () => this.play('loop'), { title: 'Play looping' });
    this.btnOnce = button('▶ Once', () => { this.counter = 0; this.play('once'); }, { title: 'Play the action once' });
    this.btnPause = button('⏸', () => this.pause(), { title: 'Pause' });
    const controls = h('div', { class: 'player-controls' },
      h('div', { class: 'row' },
        h('label', {}, 'Action ', this.actionSel),
        button('⏮', () => { this.counter = 0; this.draw(); }, { title: 'Rewind' }),
        button('◀', () => this.step(-1), { title: 'Previous frame' }),
        this.btnPause, this.btnOnce, this.btnLoop,
        button('▶|', () => this.step(1), { title: 'Next frame' }),
        h('label', {}, 'Tick ', select([[15, '15 ms'], [30, '30 ms'], [45, '45 ms (game)'], [60, '60 ms'], [90, '90 ms'], [150, '150 ms'], [300, '300 ms']],
          this.tickMs, (v) => { this.tickMs = +v; }))),
      h('div', { class: 'row' },
        dirGrid,
        h('div', { class: 'col' },
          h('label', {}, 'Background ', select(Object.entries(BACKGROUNDS), this.bg, (v) => { this.bg = v; this.draw(); })),
          checkbox('Shadow', this.showShadow, (v) => { this.showShadow = v; this.draw(); }),
          checkbox('Anchor (centre of mass)', this.showAnchor, (v) => { this.showAnchor = v; this.draw(); }),
          checkbox('Frame bounds', this.showBounds, (v) => { this.showBounds = v; this.draw(); }),
          checkbox('16px ground grid', this.showGround, (v) => { this.showGround = v; this.draw(); }),
          zoomControls(this.host, undefined, { fit: () => this.fitZoom() }))),
      this.scrub, this.info);
    this.strip = h('div', { class: 'strip' });
    r.append(h('div', { class: 'player-stage' }, this.host), controls, this.strip);
    this.renderStrip();
    this.syncButtons();
  }

  // compute a stable canvas size covering every frame of the current action/direction
  layout() {
    const a = this.actions[this.action];
    let minx = -16, miny = -16, maxx = 16, maxy = 16;
    if (a) {
      for (let i = 0; i < a.frames.length; i++) {
        const { frame } = resolveFrame(this.data, this.action, this.dir, i);
        if (!frame) continue;
        const b = frameBounds(frame, 0, 0, this.data.act);
        minx = Math.min(minx, b.x); miny = Math.min(miny, b.y);
        maxx = Math.max(maxx, b.x + b.w); maxy = Math.max(maxy, b.y + b.h);
      }
    }
    const pad = 8;
    this.origin = { x: -minx + pad, y: -miny + pad };
    this.canvas.width = maxx - minx + pad * 2;
    this.canvas.height = maxy - miny + pad * 2;
    this.scrub.max = Math.max(0, (a?.frames.length || 1) - 1);
    this.host.refresh();
    if (this.opts.autoZoom !== false) this.fitZoom();
  }

  // zoom so every frame of the current action and direction fits the stage
  fitZoom() {
    if (!this.root.isConnected) { this._fitPending = true; return; }
    this._fitPending = false;
    const w = (this.host.clientWidth || this.root.clientWidth || (window.innerWidth || 1000) * 0.6) - 4;
    const hh = (window.innerHeight || 800) * 0.55 - 4;
    this.host.fit(w, hh);
  }

  draw() {
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    paintBackground(ctx, canvas.width, canvas.height, this.bg);
    const { x, y } = this.origin;
    if (this.showGround) {
      ctx.strokeStyle = 'rgba(255,255,255,0.25)';
      for (let gx = x % 16; gx < canvas.width; gx += 16) { ctx.beginPath(); ctx.moveTo(gx + 0.5, 0); ctx.lineTo(gx + 0.5, canvas.height); ctx.stroke(); }
      for (let gy = y % 16; gy < canvas.height; gy += 16) { ctx.beginPath(); ctx.moveTo(0, gy + 0.5); ctx.lineTo(canvas.width, gy + 0.5); ctx.stroke(); }
    }
    const { frame, sprIndex, seqIndex } = resolveFrame(this.data, this.action, this.dir, this.counter);
    if (frame) {
      const b = drawFrame(ctx, frame, x, y, { dx: this.data.act.dx, dy: this.data.act.dy, shadows: this.showShadow });
      if (this.showBounds) { ctx.strokeStyle = '#3bf'; ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1); }
    }
    if (this.showAnchor) crosshair(ctx, x, y);
    const a = this.actions[this.action];
    this.scrub.value = seqIndex;
    this.info.textContent = a
      ? `${a.name}  step ${seqIndex + 1}/${a.frames.length}  →  spr frame #${sprIndex}` +
        (frame ? `  (${frame.w}×${frame.h}, anchor ${frame.ax},${frame.ay}, act offset ${this.data.act.dx},${this.data.act.dy})` : '  (missing frame)') +
        `  dir ${DIR_NAMES[this.dir]}`
      : 'no actions';
    this.strip.querySelectorAll('.thumb').forEach((t, i) => t.classList.toggle('active', i === seqIndex));
    this.opts.onframe?.(this);
  }

  renderStrip() {
    clear(this.strip);
    const a = this.actions[this.action];
    if (!a) return;
    a.frames.forEach((_, i) => {
      const { frame, sprIndex } = resolveFrame(this.data, this.action, this.dir, i);
      const t = h('div', { class: 'thumb', title: `step ${i} → frame ${sprIndex}`, onclick: () => { this.pause(); this.counter = i; this.draw(); } });
      if (frame) {
        const b = buildFrame(frame);
        const c = makeCanvas(b.w, b.h);
        const cx = c.getContext('2d');
        if (b.shadow) cx.drawImage(b.shadow, 0, 0);
        cx.drawImage(b.solid, 0, 0);
        t.append(c);
      }
      t.append(h('span', {}, sprIndex));
      this.strip.append(t);
    });
  }

  play(mode) { this.mode = mode; this.syncButtons(); this.start(); }
  pause() { this.mode = 'paused'; this.syncButtons(); }
  step(d) { this.pause(); this.counter += d; this.draw(); }

  syncButtons() {
    this.btnLoop.classList.toggle('active', this.mode === 'loop');
    this.btnOnce.classList.toggle('active', this.mode === 'once');
    this.btnPause.classList.toggle('active', this.mode === 'paused');
    this.dirBtns.forEach((b) => b.classList.toggle('active', +b.dataset.dir === this.dir));
  }

  start() {
    if (this._raf) return;
    const loop = (t) => {
      if (!this.root.isConnected && (this._started || ++this._waits > 600)) { this._raf = null; return; }
      if (this.root.isConnected) { this._started = true; if (this._fitPending) this.fitZoom(); }
      this._raf = requestAnimationFrame(loop);
      if (this.mode === 'paused') return;
      if (t - this._last < this.tickMs) return;
      this._last = t;
      const a = this.actions[this.action];
      const n = a?.frames.length || 1;
      if (this.mode === 'once' && this.counter >= n - 1) { this.pause(); return; }
      this.counter = (this.counter + 1) % (this.mode === 'once' ? n : n);
      this.draw();
    };
    this._raf = requestAnimationFrame(loop);
  }

  // used by the editor when the act/sprite data changes
  update(data) {
    this.data = data;
    this.action = Math.min(this.action, Math.max(0, data.act.actions.length - 1));
    this.build(); this.layout(); this.draw();
  }

  destroy() { if (this._raf) cancelAnimationFrame(this._raf); this._raf = null; }
}
