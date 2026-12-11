// Movie player for .mv files. Frames are decoded in the browser from the decompressed stream.
// The soundtrack (visual.txt) is the clock.
import { api } from '../core/api.js';
import { h, clear, put, button, checkbox, select, kv, fmtTime, fmtSize } from '../core/ui.js';
import { RGB565_RGBA, toRgb565 } from '../lib/gfx.js';

const W = 640; const H = 160; const SNAP_EVERY = 50;

export class MoviePlayer {
  constructor(name, info) {
    this.name = name; this.info = info;
    this.fps = info.fps || 15;
    this.canvas = h('canvas', { width: W, height: H * 2, class: 'movie' });
    this.ctx = this.canvas.getContext('2d');
    this.frameImg = new ImageData(W, H);
    this.screen = new Uint32Array(this.frameImg.data.buffer);
    this.palette = new Uint32Array(256);
    this.decoded = -1;
    this.snaps = new Map();
    this.lineMode = 'double';
    this.loop = false;
    this.playing = false;
    this.status = h('span', { class: 'muted' }, 'Loading…');
    this.seek = h('input', { type: 'range', min: 0, max: Math.max(0, info.frames - 1), value: 0, class: 'scrub', disabled: true });
    this.playBtn = button('▶ Play', () => this.toggle(), { disabled: true });
    this.time = h('span', { class: 'mono' }, '');
    this.audio = info.sound ? new Audio() : null;
    if (this.audio) api.audioSrc(info.sound).then((u) => { this.audio.src = u; }).catch(() => { this.audio = null; });
    this.root = h('div', { class: 'movieplayer' },
      h('div', { class: 'moviestage' }, this.canvas),
      h('div', { class: 'toolbar' },
        button('⏮', () => this.goto(0), { title: 'Rewind' }),
        button('◀', () => { this.pause(); this.goto(this.cur - 1); }, { title: 'Previous frame' }),
        this.playBtn,
        button('▶|', () => { this.pause(); this.goto(this.cur + 1); }, { title: 'Next frame' }),
        checkbox('Loop', false, (v) => { this.loop = v; }),
        h('label', {}, 'Lines ', select([['double', 'Doubled (patched)'], ['scan', 'Scanlines (original)']], this.lineMode, (v) => { this.lineMode = v; this.draw(); })),
        this.time, this.status),
      this.seek);
    this.seek.addEventListener('input', () => { this.pause(); this.goto(+this.seek.value); });
    this.cur = 0;
    this.load();
  }

  async load() {
    const [idx, buf] = await Promise.all([api.movieIndex(this.name), api.movieData(this.name, (got, total) => {
      this.status.textContent = `Loading ${fmtSize(got)} / ${fmtSize(total)}`;
    })]);
    this.offsets = idx.offsets;
    this.data = buf;
    this.status.textContent = `${this.offsets.length} frames · ${this.fps.toFixed(2)} fps${this.info.sound ? ` · sound ${this.info.sound}` : ' · no soundtrack'}`;
    this.seek.disabled = false; this.playBtn.disabled = false;
    this.goto(0);
  }

  decodeNext() {
    const i = this.decoded + 1;
    const d = this.data; let p = this.offsets[i];
    const pc = d[p] | (d[p + 1] << 8); p += 2;
    for (let k = 0; k < pc; k++, p += 3) this.palette[k] = RGB565_RGBA[toRgb565(d[p], d[p + 1], d[p + 2])];
    const scr = this.screen; const pal = this.palette;
    let o = 0; const total = W * H;
    while (o < total) {
      const b = d[p++];
      if (b === 0) { o += d[p] | (d[p + 1] << 8); p += 2; }
      else if (b > 0x80) { const c = pal[d[p++]]; for (let n = b - 0x80; n > 0; n--) scr[o++] = c; }
      else { for (let n = b; n > 0; n--) scr[o++] = pal[d[p++]]; }
    }
    this.decoded = i;
    if (i % SNAP_EVERY === 0 && !this.snaps.has(i)) this.snaps.set(i, [scr.slice(), pal.slice()]);
  }

  goto(n) {
    if (!this.data) return;
    n = Math.max(0, Math.min(this.offsets.length - 1, n));
    // frames are deltas: jump to the nearest snapshot at or before n, then decode forward
    let best = -1;
    for (const k of this.snaps.keys()) if (k <= n && k > best) best = k;
    if (n < this.decoded || best > this.decoded) {
      if (best >= 0) {
        const [s, pl] = this.snaps.get(best);
        this.screen.set(s); this.palette.set(pl); this.decoded = best;
      } else { this.screen.fill(0); this.palette.fill(0); this.decoded = -1; }
    }
    while (this.decoded < n) this.decodeNext();
    this.cur = n;
    this.seek.value = n;
    this.time.textContent = `frame ${n + 1}/${this.offsets.length} · ${fmtTime(n / this.fps)} / ${fmtTime(this.offsets.length / this.fps)}`;
    if (!this.playing && this.audio) this.audio.currentTime = n / this.fps;
    this.draw();
  }

  draw() {
    const ctx = this.ctx;
    if (!this._tmp) { this._tmp = h('canvas', { width: W, height: H }); }
    this._tmp.getContext('2d').putImageData(this.frameImg, 0, 0);
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H * 2);
    ctx.imageSmoothingEnabled = false;
    if (this.lineMode === 'double') ctx.drawImage(this._tmp, 0, 0, W, H * 2);
    else for (let y = 0; y < H; y++) ctx.drawImage(this._tmp, 0, y, W, 1, 0, y * 2, W, 1);
  }

  toggle() { if (this.playing) this.pause(); else this.play(); }

  play() {
    if (this.cur >= this.offsets.length - 1) this.goto(0);
    this.playing = true; this.playBtn.textContent = '⏸ Pause';
    const t0 = performance.now() - this.cur / this.fps * 1000;
    if (this.audio) { this.audio.currentTime = this.cur / this.fps; this.audio.play().catch(() => {}); }
    const step = () => {
      if (!this.playing) return;
      if (!this.root.isConnected) { this.pause(); return; }
      const t = this.audio && !this.audio.paused ? this.audio.currentTime : (performance.now() - t0) / 1000;
      const f = Math.floor(t * this.fps);
      if (f >= this.offsets.length) {
        if (this.loop) { this.pause(); this.goto(0); this.play(); return; }
        this.pause(); return;
      }
      if (f !== this.cur) this.goto(f);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  pause() {
    this.playing = false; this.playBtn.textContent = '▶ Play';
    this.audio?.pause();
  }
}

export default {
  id: 'movie',
  render(el, view) {
    const m = view.movie;
    const p = new MoviePlayer(view.name, m);
    put(clear(el), 
      kv([['Frames', m.frames], ['Frame size', `${m.width}×${m.height} (shown line-doubled, 640×320)`],
        ['Soundtrack', m.sound ? `${m.sound} @ ${m.rate} Hz` : 'none in visual.txt'], ['Playback rate', `${m.fps.toFixed(2)} fps`],
        ['Decompressed size', fmtSize(m.bytes)]]),
      p.root);
  },
};
