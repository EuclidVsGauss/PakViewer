// Windows icon / cursor viewer (.ico, .cur). The backends only parse the ICONDIR
// (formats/generic.py parse_ico, local/formats.js parseIco); the images are decoded here.
//
// Each image is either a PNG or a headerless DIB: BITMAPINFOHEADER (height = 2 × image height),
// palette (bpp <= 8, BGRA), bottom-up colour rows (XOR bitmap), then a 1-bit AND mask in which a
// set bit means transparent. 32-bit images carry their own alpha; the AND mask is used only when
// every alpha byte is 0.
import { h, clear, put, button, kv, message, select, download } from '../core/ui.js';
import { b64bytes, makeCanvas, paintBackground, BACKGROUNDS } from '../lib/gfx.js';

export function decodeDib(bytes, off) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hdr = v.getUint32(off, true);
  const w = v.getInt32(off + 4, true);
  const h2 = v.getInt32(off + 8, true);
  const bpp = v.getUint16(off + 14, true);
  const compression = v.getUint32(off + 16, true);
  const clrUsed = v.getUint32(off + 32, true);
  const hh = Math.abs(h2) >> 1;
  if (compression !== 0 && compression !== 3) throw new Error(`compressed DIB (${compression}) not supported`);
  const ncol = bpp <= 8 ? (clrUsed || 1 << bpp) : 0;
  const palOff = off + hdr;
  const pal = [];
  for (let i = 0; i < ncol; i++) {
    const p = palOff + i * 4;
    pal.push([bytes[p + 2], bytes[p + 1], bytes[p]]);
  }
  const xorOff = palOff + ncol * 4;
  const xorStride = ((w * bpp + 31) >>> 5) * 4;
  const andOff = xorOff + xorStride * hh;
  const andStride = ((w + 31) >>> 5) * 4;
  const rgba = new Uint8ClampedArray(w * hh * 4);
  let anyAlpha = false;
  for (let y = 0; y < hh; y++) {
    const row = xorOff + (h2 > 0 ? hh - 1 - y : y) * xorStride;
    for (let x = 0; x < w; x++) {
      let r = 0; let g = 0; let b = 0; let a = 255;
      if (bpp <= 8) {
        const bit = x * bpp;
        const byte = bytes[row + (bit >> 3)];
        const idx = (byte >> (8 - bpp - (bit & 7))) & ((1 << bpp) - 1);
        [r, g, b] = pal[idx] || [0, 0, 0];
      } else if (bpp === 16) {
        const c = v.getUint16(row + x * 2, true);
        r = ((c >> 10) & 31) * 255 / 31; g = ((c >> 5) & 31) * 255 / 31; b = (c & 31) * 255 / 31;
      } else if (bpp === 24) {
        const p = row + x * 3; b = bytes[p]; g = bytes[p + 1]; r = bytes[p + 2];
      } else if (bpp === 32) {
        const p = row + x * 4; b = bytes[p]; g = bytes[p + 1]; r = bytes[p + 2]; a = bytes[p + 3];
        if (a) anyAlpha = true;
      }
      const o = (y * w + x) * 4;
      rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = a;
    }
  }
  if (bpp !== 32 || !anyAlpha) {
    for (let y = 0; y < hh; y++) {
      const row = andOff + (h2 > 0 ? hh - 1 - y : y) * andStride;
      if (row + andStride > bytes.length) break;
      for (let x = 0; x < w; x++) {
        const masked = (bytes[row + (x >> 3)] >> (7 - (x & 7))) & 1;
        rgba[(y * w + x) * 4 + 3] = masked ? 0 : 255;
      }
    }
  }
  return { w, h: hh, bpp, colors: ncol, rgba };
}

function imageCanvas(img) {
  const c = makeCanvas(img.w, img.h);
  const id = new ImageData(img.w, img.h);
  id.data.set(img.rgba);
  c.getContext('2d').putImageData(id, 0, 0);
  return c;
}

export default {
  id: 'ico',
  render(el, view) {
    const ico = view.ico;
    const data = b64bytes(ico.data);
    let bg = 'checker'; let scale = 4;
    const gallery = h('div', { class: 'frames' });
    const base = view.name.replace(/\.[^.]+$/, '');
    const draw = () => {
      clear(gallery);
      ico.entries.forEach((e, i) => {
        const card = h('div', { class: 'card', style: { cursor: 'default' } });
        const label = `${e.w}×${e.h} · ${e.format === 'png' ? 'PNG' : `${e.bpp || '?'}-bit`}`;
        if (e.format === 'png') {
          const url = URL.createObjectURL(new Blob([data.subarray(e.offset, e.offset + e.size)], { type: 'image/png' }));
          const img = h('img', { src: url, class: 'pixelated', style: { width: `${Math.min(e.w * scale, 512)}px` } });
          card.append(img, h('div', {}, label), button('Download PNG', () => download(new Blob([data.subarray(e.offset, e.offset + e.size)], { type: 'image/png' }), `${base}_${e.w}x${e.h}.png`), { class: 'tiny' }));
        } else {
          try {
            const img = decodeDib(data, e.offset);
            const src = imageCanvas(img);
            const c = makeCanvas(img.w, img.h);
            const cx = c.getContext('2d');
            paintBackground(cx, img.w, img.h, bg);
            cx.drawImage(src, 0, 0);
            c.classList.add('pixelated');
            c.style.width = `${img.w * scale}px`;
            card.append(c, h('div', {}, `${img.w}×${img.h} · ${img.bpp}-bit${img.colors ? `, ${img.colors} colours` : ''}`),
              button('Download PNG', () => src.toBlob((b) => download(b, `${base}_${img.w}x${img.h}.png`)), { class: 'tiny' }));
          } catch (err) { card.append(message(`Image ${i}: ${err.message}`, 'warn')); }
        }
        gallery.append(card);
      });
    };
    put(clear(el),
      kv([['Type', ico.type], ['Images', ico.entries.length],
        ...(ico.type === 'cursor' ? ico.entries.map((e, i) => [`Hotspot ${i}`, `${e.hotspotX}, ${e.hotspotY}`]) : [])]),
      h('div', { class: 'toolbar' },
        h('label', {}, 'Background ', select(Object.entries(BACKGROUNDS), bg, (v) => { bg = v; draw(); })),
        h('label', {}, 'Scale ', select([1, 2, 4, 8], scale, (v) => { scale = +v; draw(); }))),
      gallery,
      h('table', { class: 'grid small' }, h('tr', {}, ['#', 'Size', 'Format', 'Bits', 'Colours', 'Bytes', 'Offset'].map((t) => h('th', {}, t))),
        ico.entries.map((e, i) => h('tr', {}, h('td', {}, i), h('td', {}, `${e.w}×${e.h}`), h('td', {}, e.format), h('td', {}, e.bpp || '-'), h('td', {}, e.colors || '-'), h('td', {}, e.size), h('td', {}, `0x${e.offset.toString(16)}`)))));
    draw();
  },
};
