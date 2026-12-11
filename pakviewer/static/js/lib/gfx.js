// Game graphics primitives: RGB565 colours, indexed sprite frames, shadows.
//
// Engine rules (see pakviewer/formats/sprite.py):
//   index 0 = transparent, index 1 = shadow (destination halved: RenderWithDirectDrawSurface),
//   other indices = palette[i] (RGB565).
//   A frame drawn at (x, y) has its top-left at (x - (ax - dx), y - (ay - dy)).

// base64 (server) or Uint8Array (browser backend) -> Uint8Array that owns its whole buffer
export function b64bytes(s) {
  if (s instanceof Uint8Array) return s.byteOffset === 0 && s.byteLength === s.buffer.byteLength ? s : s.slice();
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// RGB565 -> packed little-endian RGBA (as Uint32 for ImageData views)
export function rgb565(c) {
  const r = (c >> 8) & 0xf8; const g = (c >> 3) & 0xfc; const b = (c << 3) & 0xf8;
  return [r | (r >> 5), g | (g >> 6), b | (b >> 5)];
}
const LUT = new Uint32Array(65536);
for (let c = 0; c < 65536; c++) {
  const [r, g, b] = rgb565(c);
  LUT[c] = (255 << 24) | (b << 16) | (g << 8) | r;
}
export const RGB565_RGBA = LUT;

export function toRgb565(r, g, b) { return ((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b >> 3); }
export function cssColor(c) { const [r, g, b] = rgb565(c); return `rgb(${r},${g},${b})`; }

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w); c.height = Math.max(1, h);
  return c;
}

const SHADOW = (128 << 24) >>> 0; // black at 50%

// Build solid + shadow canvases for one indexed frame.
// frame: {w, h, palette:[565...], pixels: Uint8Array|base64}
export function buildFrame(frame) {
  if (frame._built) return frame._built;
  const { w, h } = frame;
  const pix = b64bytes(frame.pixels);
  const pal = new Uint32Array(256);
  for (let i = 0; i < 256; i++) pal[i] = LUT[(frame.palette?.[i] ?? 0) & 0xffff];
  const solid = makeCanvas(w, h);
  const shadow = makeCanvas(w, h);
  let hasShadow = false;
  if (w > 0 && h > 0) {
    const si = new ImageData(w, h); const sh = new ImageData(w, h);
    const s32 = new Uint32Array(si.data.buffer); const h32 = new Uint32Array(sh.data.buffer);
    for (let i = 0, n = w * h; i < n; i++) {
      const v = pix[i];
      if (v === 0) continue;
      if (v === 1) { h32[i] = SHADOW; hasShadow = true; } else s32[i] = pal[v];
    }
    solid.getContext('2d').putImageData(si, 0, 0);
    if (hasShadow) shadow.getContext('2d').putImageData(sh, 0, 0);
  }
  frame._pix = pix;
  frame._built = { solid, shadow: hasShadow ? shadow : null, w, h };
  return frame._built;
}

// Draw a sprite frame with the engine's anchor rule. opts: {dx, dy, shadows, solid}
export function drawFrame(ctx, frame, x, y, opts = {}) {
  if (!frame) return;
  const b = buildFrame(frame);
  const ox = x - ((frame.ax ?? frame.cx ?? 0) - (opts.dx || 0));
  const oy = y - ((frame.ay ?? frame.cy ?? 0) - (opts.dy || 0));
  if (opts.shadows !== false && b.shadow && opts.part !== 'solid') ctx.drawImage(b.shadow, ox, oy);
  if (opts.part !== 'shadow') ctx.drawImage(b.solid, ox, oy);
  return { x: ox, y: oy, w: b.w, h: b.h };
}

export function frameBounds(frame, x, y, opts = {}) {
  const ox = x - ((frame.ax ?? frame.cx ?? 0) - (opts.dx || 0));
  const oy = y - ((frame.ay ?? frame.cy ?? 0) - (opts.dy || 0));
  return { x: ox, y: oy, w: frame.w, h: frame.h };
}

// Backgrounds used behind sprites
export const BACKGROUNDS = {
  checker: 'Checkerboard', grass: 'Grass green', sand: 'Sand', black: 'Black', white: 'White', magenta: 'Magenta',
};
export function paintBackground(ctx, w, h, kind) {
  const solid = { black: '#000', white: '#fff', magenta: '#f0f', grass: '#4d6b2e', sand: '#b59a6a' }[kind];
  if (solid) { ctx.fillStyle = solid; ctx.fillRect(0, 0, w, h); return; }
  const s = 8;
  for (let y = 0; y < h; y += s) {
    for (let x = 0; x < w; x += s) {
      ctx.fillStyle = ((x / s + y / s) & 1) ? '#7a7a7a' : '#9a9a9a';
      ctx.fillRect(x, y, s, s);
    }
  }
}

export function crosshair(ctx, x, y, color = '#ff3b3b', r = 5) {
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x - r + 0.5, y + 0.5); ctx.lineTo(x + r + 0.5, y + 0.5);
  ctx.moveTo(x + 0.5, y - r + 0.5); ctx.lineTo(x + 0.5, y + r + 0.5);
  ctx.stroke();
  ctx.restore();
}

// Canvas of a palette (16 per row)
export function paletteCanvas(palette, count = 256, size = 10) {
  const cols = 16; const rows = Math.ceil(count / cols);
  const c = makeCanvas(cols * size, rows * size);
  const ctx = c.getContext('2d');
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = cssColor(palette[i] || 0);
    ctx.fillRect((i % cols) * size, Math.floor(i / cols) * size, size - 1, size - 1);
  }
  c.title = 'Palette (index 0 = transparent, 1 = shadow)';
  return c;
}
