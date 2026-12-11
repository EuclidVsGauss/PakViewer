// Audio viewer: waveform, play/pause, rewind, seek, loop; .snd sample-rate override.
import { api } from '../core/api.js';
import { h, clear, put, button, select, checkbox, kv, fmtTime } from '../core/ui.js';
import { makeCanvas } from '../lib/gfx.js';

export class AudioPlayer {
  constructor(name, info, { source } = {}) {
    this.name = name; this.info = info; this.source = source;
    this.rate = info.kind === 'snd' ? info.rate : null;
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.wave = makeCanvas(900, 120);
    this.wave.classList.add('wave');
    this.time = h('span', { class: 'mono' }, '0:00 / 0:00');
    this.seek = h('input', { type: 'range', min: 0, max: 1000, value: 0, class: 'scrub' });
    this.playBtn = button('▶ Play', () => this.toggle());
    this.root = h('div', { class: 'audioplayer' },
      this.wave,
      h('div', { class: 'toolbar' },
        button('⏮', () => { this.audio.currentTime = 0; }, { title: 'Rewind' }),
        button('−5s', () => { this.audio.currentTime = Math.max(0, this.audio.currentTime - 5); }),
        this.playBtn,
        button('+5s', () => { this.audio.currentTime = Math.min(this.audio.duration || 0, this.audio.currentTime + 5); }),
        button('⏹', () => { this.audio.pause(); this.audio.currentTime = 0; }, { title: 'Stop' }),
        checkbox('Loop', false, (v) => { this.audio.loop = v; }),
        h('label', {}, 'Volume ', h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: 1, oninput: (e) => { this.audio.volume = +e.target.value; } })),
        info.kind === 'snd' ? h('label', {}, 'Sample rate ', select([[8000, '8000'], [11025, '11025'], [22050, '22050'], [44100, '44100']], this.rate, (v) => this.setRate(+v))) : null,
        this.time),
      this.seek);
    this.seek.addEventListener('input', () => { if (this.audio.duration) this.audio.currentTime = this.audio.duration * this.seek.value / 1000; });
    this.wave.addEventListener('click', (e) => {
      const r = this.wave.getBoundingClientRect();
      if (this.audio.duration) this.audio.currentTime = this.audio.duration * (e.clientX - r.left) / r.width;
    });
    this.audio.addEventListener('play', () => { this.playBtn.textContent = '⏸ Pause'; });
    this.audio.addEventListener('pause', () => { this.playBtn.textContent = '▶ Play'; });
    this.setRate(this.rate);
    const loop = () => {
      if (!this.root.isConnected && this._mounted) { this.audio.pause(); return; }
      this._mounted = this._mounted || this.root.isConnected;
      this.drawHead();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  url() { return api.audioSrc(this.name, this.rate, this.source); }

  download() { return api.downloadAudio(this.name, this.rate, this.source); }

  async setRate(rate) {
    this.rate = rate;
    const t = this.audio.currentTime;
    this.audio.src = await this.url();
    this.audio.currentTime = t || 0;
    this.loadWave();
  }

  toggle() { if (this.audio.paused) this.audio.play(); else this.audio.pause(); }

  async loadWave() {
    const buf = await (await fetch(await this.url())).arrayBuffer();
    const dv = new DataView(buf);
    // locate "data" chunk
    let p = 12; let off = 44; let len = buf.byteLength - 44; let bits = 16; let ch = 1;
    while (p + 8 <= buf.byteLength) {
      const id = String.fromCharCode(dv.getUint8(p), dv.getUint8(p + 1), dv.getUint8(p + 2), dv.getUint8(p + 3));
      const sz = dv.getUint32(p + 4, true);
      if (id === 'fmt ') { ch = dv.getUint16(p + 10, true); bits = dv.getUint16(p + 22, true); }
      if (id === 'data') { off = p + 8; len = sz; break; }
      p += 8 + sz;
    }
    const W = this.wave.width; const H = this.wave.height;
    const bps = bits / 8; const frames = Math.floor(len / (bps * ch));
    const peaks = new Float32Array(W * 2);
    for (let x = 0; x < W; x++) {
      const a = Math.floor(x * frames / W); const b = Math.max(a + 1, Math.floor((x + 1) * frames / W));
      let mn = 1; let mx = -1;
      const step = Math.max(1, Math.floor((b - a) / 200));
      for (let i = a; i < b; i += step) {
        const q = off + i * bps * ch;
        const v = bits === 8 ? (dv.getUint8(q) - 128) / 128 : dv.getInt16(q, true) / 32768;
        if (v < mn) mn = v; if (v > mx) mx = v;
      }
      peaks[x * 2] = mn; peaks[x * 2 + 1] = mx;
    }
    this.peaks = peaks;
    this.drawWave();
  }

  drawWave() {
    const ctx = this.wave.getContext('2d');
    const W = this.wave.width; const H = this.wave.height;
    const css = getComputedStyle(document.body);
    ctx.fillStyle = css.getPropertyValue('--panel2') || '#222';
    ctx.fillRect(0, 0, W, H);
    if (!this.peaks) return;
    ctx.fillStyle = css.getPropertyValue('--accent') || '#4af';
    for (let x = 0; x < W; x++) {
      const y1 = (1 - this.peaks[x * 2 + 1]) * H / 2; const y2 = (1 - this.peaks[x * 2]) * H / 2;
      ctx.fillRect(x, y1, 1, Math.max(1, y2 - y1));
    }
    this._waveImg = ctx.getImageData(0, 0, W, H);
  }

  drawHead() {
    const d = this.audio.duration || 0; const t = this.audio.currentTime || 0;
    this.time.textContent = `${fmtTime(t)} / ${fmtTime(d)}`;
    if (d) this.seek.value = Math.round(t / d * 1000);
    if (!this._waveImg) return;
    const ctx = this.wave.getContext('2d');
    ctx.putImageData(this._waveImg, 0, 0);
    if (d) { ctx.fillStyle = '#f44'; ctx.fillRect(Math.floor(t / d * this.wave.width), 0, 2, this.wave.height); }
  }
}

export default {
  id: 'audio',
  render(el, view) {
    const a = view.audio;
    const p = new AudioPlayer(view.name, a, { source: view.sourceOverride });
    put(clear(el), 
      kv([
        ['Encoding', a.kind === 'snd' ? 'unsigned 8-bit PCM, mono' : `4-bit ADPCM → ${a.bits}-bit, ${a.channels} channel(s)`],
        ['Sample rate', `${a.rate} Hz${a.kind === 'snd' ? ' (from sfx.txt / visual.txt; override below)' : ''}`],
        ['Duration', fmtTime(a.duration)],
        a.refs?.length ? ['Referenced by', a.refs.slice(0, 30).join(', ') + (a.refs.length > 30 ? ' …' : '')] : null,
      ]),
      p.root,
      h('div', { class: 'toolbar' }, button('Download WAV', () => p.download())));
  },
};
