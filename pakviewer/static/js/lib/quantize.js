// Convert RGBA images into engine sprite frames: index 0 transparent, 1 shadow,
// 2..255 palette colours in RGB565 (median cut when an image has more than 254 colours).
import { toRgb565 } from './gfx.js';

export const DEFAULT_IMPORT = {
  alphaSolid: 200,     // alpha >= this -> opaque colour
  alphaShadow: 24,     // alphaShadow <= alpha < alphaSolid and dark -> shadow
  shadowMaxLuma: 96,   // max brightness of a pixel to count as shadow
  keyColor: null,      // e.g. 0xF81F (magenta) treated as transparent
};

function medianCut(colors, max) {
  // colors: Map<565, count>
  let boxes = [[...colors.entries()]];
  const ch = (c, k) => (k === 0 ? (c >> 11) & 31 : k === 1 ? (c >> 5) & 63 : c & 31);
  while (boxes.length < max) {
    let bi = -1; let bk = 0; let br = -1;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      for (let k = 0; k < 3; k++) {
        let mn = 99; let mx = -1;
        for (const [c] of b) { const v = ch(c, k) * (k === 1 ? 1 : 2); if (v < mn) mn = v; if (v > mx) mx = v; }
        if (mx - mn > br) { br = mx - mn; bi = i; bk = k; }
      }
    });
    if (bi < 0) break;
    const b = boxes[bi].sort((a, c) => ch(a[0], bk) - ch(c[0], bk));
    let total = 0; b.forEach(([, n]) => { total += n; });
    let acc = 0; let cut = 1;
    for (let i = 0; i < b.length - 1; i++) { acc += b[i][1]; if (acc >= total / 2) { cut = i + 1; break; } }
    boxes.splice(bi, 1, b.slice(0, cut), b.slice(cut));
  }
  const palette = []; const map = new Map();
  boxes.forEach((b) => {
    let r = 0; let g = 0; let bl = 0; let n = 0;
    for (const [c, cnt] of b) { r += ((c >> 11) & 31) * cnt; g += ((c >> 5) & 63) * cnt; bl += (c & 31) * cnt; n += cnt; }
    const avg = (Math.round(r / n) << 11) | (Math.round(g / n) << 5) | Math.round(bl / n);
    const idx = palette.length;
    palette.push(avg);
    for (const [c] of b) map.set(c, idx);
  });
  return { palette, map };
}

// imageData: ImageData. Returns {w, h, pixels: Uint8Array, palette: number[256], colors}
export function quantizeImage(imageData, opts = DEFAULT_IMPORT) {
  const { width: w, height: h, data } = imageData;
  const n = w * h;
  const cls = new Int32Array(n); // -1 transparent, -2 shadow, else 565
  const counts = new Map();
  for (let i = 0; i < n; i++) {
    const r = data[i * 4]; const g = data[i * 4 + 1]; const b = data[i * 4 + 2]; const a = data[i * 4 + 3];
    const c = toRgb565(r, g, b);
    if (a >= opts.alphaSolid && c !== opts.keyColor) {
      cls[i] = c; counts.set(c, (counts.get(c) || 0) + 1);
    } else if (a >= opts.alphaShadow && (r * 299 + g * 587 + b * 114) / 1000 <= opts.shadowMaxLuma) cls[i] = -2;
    else cls[i] = -1;
  }
  let palette; let map;
  if (counts.size <= 254) {
    palette = [...counts.keys()];
    map = new Map(palette.map((c, i) => [c, i]));
  } else ({ palette, map } = medianCut(counts, 254));
  const pixels = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = cls[i];
    pixels[i] = v === -1 ? 0 : v === -2 ? 1 : map.get(v) + 2;
  }
  const full = new Array(256).fill(0);
  palette.forEach((c, i) => { full[i + 2] = c; });
  return { w, h, pixels, palette: full, colors: palette.length + 2 };
}

export async function fileToImageData(file) {
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  return ctx.getImageData(0, 0, c.width, c.height);
}

export function sliceStrip(img, frameW) {
  const out = [];
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const ctx = c.getContext('2d');
  ctx.putImageData(img, 0, 0);
  for (let x = 0; x + frameW <= img.width; x += frameW) out.push(ctx.getImageData(x, 0, frameW, img.height));
  return out;
}

// Frame -> RGBA ImageData (for PNG export); shadow pixels become 50% black.
export function frameToImageData(frame, pixels, lut) {
  const img = new ImageData(frame.w, frame.h);
  const d = new Uint32Array(img.data.buffer);
  for (let i = 0; i < pixels.length; i++) {
    const v = pixels[i];
    d[i] = v === 0 ? 0 : v === 1 ? (128 << 24) >>> 0 : lut[frame.palette[v] & 0xffff];
  }
  return img;
}
