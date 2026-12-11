// Bitmap font viewer. efont.fnt: 256 glyphs 8x16 (1 byte/row, MSB = left pixel), drawn
// with '|' as line break. font.fnt: Korean Johab component glyphs 16x16.
import { h, clear, put, zoomHost, zoomControls } from '../core/ui.js';
import { b64bytes, makeCanvas } from '../lib/gfx.js';

function glyphPixels(data, f, idx, fn) {
  const base = idx * f.glyphH * f.bytesPerRow;
  for (let y = 0; y < f.glyphH; y++) {
    for (let bx = 0; bx < f.bytesPerRow; bx++) {
      const v = data[base + y * f.bytesPerRow + bx];
      for (let b = 0; b < 8; b++) if (v & (0x80 >> b)) fn(bx * 8 + b, y);
    }
  }
}

export default {
  id: 'font',
  render(el, view) {
    const f = view.font;
    const data = b64bytes(f.data);
    const cols = 16; const rows = Math.ceil(f.count / cols);
    const cw = f.glyphW + 2; const ch = f.glyphH + 2;
    const grid = makeCanvas(cols * cw, rows * ch);
    const g = grid.getContext('2d');
    g.fillStyle = '#123'; g.fillRect(0, 0, grid.width, grid.height);
    g.fillStyle = '#fff';
    for (let i = 0; i < f.count; i++) {
      const ox = (i % cols) * cw + 1; const oy = Math.floor(i / cols) * ch + 1;
      glyphPixels(data, f, i, (x, y) => g.fillRect(ox + x, oy + y, 1, 1));
    }
    const host = zoomHost(grid, { zoom: 3 });
    grid.addEventListener('mousemove', (e) => {
      const r = grid.getBoundingClientRect();
      const i = Math.floor((e.clientY - r.top) / r.height * rows) * cols + Math.floor((e.clientX - r.left) / r.width * cols);
      grid.title = `glyph ${i} (0x${i.toString(16)})${f.glyphW === 8 && i >= 32 && i < 127 ? ` '${String.fromCharCode(i)}'` : ''}`;
    });
    const preview = makeCanvas(480, 64);
    const input = h('input', { type: 'text', value: 'Hello Rick!|Where is the money you owe me?', size: 60 });
    const drawPreview = () => {
      const p = preview.getContext('2d');
      const lines = input.value.split('|');
      preview.width = Math.max(64, Math.max(...lines.map((l) => l.length)) * f.glyphW + 8);
      preview.height = lines.length * 16 + 8;
      p.fillStyle = '#123'; p.fillRect(0, 0, preview.width, preview.height);
      p.fillStyle = 'rgb(255,255,248)';
      lines.forEach((l, li) => [...l].forEach((c, ci) => {
        const code = c.charCodeAt(0) & 0xff;
        glyphPixels(data, f, code, (x, y) => p.fillRect(4 + ci * f.glyphW + x, 4 + li * 16 + y, 1, 1));
      }));
      preview.style.width = `${preview.width * 2}px`;
    };
    input.addEventListener('input', drawPreview);
    preview.classList.add('pixelated');
    put(clear(el), 
      h('div', { class: 'muted' }, `${f.count} glyphs, ${f.glyphW}×${f.glyphH}`),
      f.glyphW === 8 ? h('div', { class: 'toolbar' }, 'Preview (| = new line): ', input) : null,
      f.glyphW === 8 ? preview : null,
      h('div', { class: 'toolbar' }, zoomControls(host)), host);
    if (f.glyphW === 8) drawPreview();
  },
};
