// File formats, ported from pakviewer/formats/*.py. Binary fields are returned as Uint8Array
// (the server sends base64 strings; lib/gfx.js b64bytes accepts both).
import { compress } from './lzss.js';
import { Writer, cstr, dv, latin1, own, words } from './bytes.js';

export const DIRECTIONS = ['SW', 'W', 'NW', 'N', 'NE', 'E', 'SE', 'S'];

// ----------------------------------------------------------------------------- .spr
export function parseSpr(data) {
  const v = dv(data);
  let p = 0;
  const count = data.length >= 2 ? v.getInt16(0, true) : 0;
  p += 2;
  const palette = new Array(256).fill(0);
  const frames = [];
  for (let f = 0; f < Math.max(count, 0); f++) {
    if (p + 2 > data.length) break;
    let ncol = v.getInt16(p, true); p += 2;
    const ownPalette = ncol > 0;
    if (ncol > 0) {
      ncol = Math.min(ncol, 256);
      for (let i = 0; i < ncol; i++) palette[i] = v.getUint16(p + i * 2, true);
      p += ncol * 2;
    }
    const ax = v.getInt16(p, true); const ay = v.getInt16(p + 2, true);
    const w = v.getInt16(p + 4, true); const h = v.getInt16(p + 6, true);
    p += 8;
    const total = Math.max(w, 0) * Math.max(h, 0);
    const pix = new Uint8Array(total);
    let i = 0;
    while (i < total && p < data.length) {
      const b = data[p++];
      if (b > 128) {
        const n = b & 127; const val = data[p++];
        pix.fill(val, i, Math.min(i + n, total));
        i += n;
      } else {
        const end = Math.min(i + b, total);
        pix.set(data.subarray(p, p + (end - i)), i);
        p += b; i += b;
      }
    }
    frames.push({ w, h, ax, ay, ownPalette, colors: ncol, palette: palette.slice(), pixels: pix });
  }
  return { frameCount: count, frames, trailing: data.length - p };
}

export function rleEncode(pix) {
  const out = new Writer(pix.length + 64);
  const n = pix.length;
  let lit = [];
  const flush = () => {
    for (let k = 0; k < lit.length; k += 128) {
      const chunk = lit.slice(k, k + 128);
      out.u8(chunk.length); out.bytes(Uint8Array.from(chunk));
    }
    lit = [];
  };
  let i = 0;
  while (i < n) {
    let j = i;
    while (j < n && j - i < 127 && pix[j] === pix[i]) j++;
    const run = j - i;
    if (run >= 3) { flush(); out.u8(0x80 | run); out.u8(pix[i]); i = j; } else { lit.push(pix[i]); i++; }
  }
  flush();
  return out.result();
}

export function encodeSpr(frames) {
  const out = new Writer();
  out.i16(frames.length);
  for (const fr of frames) {
    const pal = [...(fr.palette || [])];
    const pix = fr.pixels;
    let used = 0;
    for (let i = 0; i < pix.length; i++) if (pix[i] + 1 > used) used = pix[i] + 1;
    let ncol = fr.writePalette === false ? 0 : Math.max(used, Math.min(pal.length, 256));
    ncol = Math.min(ncol, 256);
    out.i16(ncol);
    for (let i = 0; i < ncol; i++) out.u16(pal[i] ?? 0);
    out.i16(fr.ax); out.i16(fr.ay); out.i16(fr.w); out.i16(fr.h);
    out.bytes(rleEncode(pix));
  }
  return out.result();
}

// ----------------------------------------------------------------------------- .act
const INT = /^-?\d+$/;

export function parseAct(text) {
  text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const tokens = words(text);
  const spr = tokens[0] || '';
  const nums = [];
  let k = 1;
  while (nums.length < 3 && k < tokens.length && INT.test(tokens[k])) nums.push(parseInt(tokens[k++], 10));
  while (nums.length < 3) nums.push(0);
  const [dx, dy, framesPerDir] = nums;
  const lines = text.split('\n');
  let consumed = 0; let li = 0;
  while (li < lines.length && consumed < k) { consumed += words(lines[li]).length; li++; }
  const actions = []; const props = {}; const warnings = [];
  for (const line of lines.slice(li)) {
    const parts = words(line);
    if (!parts.length) continue;
    const nm = parts[0];
    if (nm === 'end') break;
    if (nm.startsWith(';')) continue;
    const vals = [];
    for (const t of parts.slice(1)) {
      if (INT.test(t)) vals.push(parseInt(t, 10)); else warnings.push(`non-numeric value '${t}' in line '${nm}'`);
    }
    if (nm.startsWith('@')) props[nm.slice(1)] = vals;
    else {
      if (!vals.length) warnings.push(`action '${nm}' has no frames (the engine shows a message box)`);
      actions.push({ name: nm, frames: vals });
    }
  }
  return { spr, dx, dy, framesPerDir, actions, props, warnings };
}

export function writeAct(act) {
  const lines = [`${act.spr}`, '', `${act.dx | 0} ${act.dy | 0}`, '', `${act.framesPerDir | 0}`, ''];
  const width = Math.max(...(act.actions || []).map((a) => a.name.length), 6) + 2;
  for (const a of act.actions || []) lines.push(a.name.padEnd(width) + a.frames.map((f) => f | 0).join(' '));
  const props = Object.entries(act.props || {});
  if (props.length) {
    lines.push('');
    for (const [k, v] of props) lines.push(('@' + k).padEnd(width) + (Array.isArray(v) ? v : [v]).map((x) => x | 0).join(' '));
  }
  lines.push('', 'end', '');
  return lines.join('\r\n');
}

// ----------------------------------------------------------------------------- .bmp
export function parseBmp(data) {
  if (data[0] !== 0x42 || data[1] !== 0x4d) return { error: 'not a BMP' };
  const v = dv(data);
  const w = v.getInt32(18, true); const hh = v.getInt32(22, true);
  const bpp = v.getUint16(28, true); const clrUsed = v.getUint32(46, true); const off = v.getUint32(10, true);
  const ncol = clrUsed || (bpp <= 8 ? 1 << bpp : 0);
  const pal = [];
  let p = 54;
  for (let i = 0; i < ncol; i++, p += 4) {
    const b = data[p]; const g = data[p + 1]; const r = data[p + 2];
    pal.push(((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b >> 3));
  }
  while (pal.length < 256) pal.push(0);
  const h = Math.abs(hh);
  const stride = (w + 3) & ~3;
  const pix = new Uint8Array(w * h);
  if (bpp === 8) {
    for (let row = 0; row < h; row++) {
      const src = off + row * stride;
      const dst = hh > 0 ? (h - 1 - row) * w : row * w;
      pix.set(data.subarray(src, src + w), dst);
    }
  }
  return { w, h, bpp, colors: ncol, palette: pal, pixels: pix };
}

// ----------------------------------------------------------------------------- .tmp
export function layerDepth(layer, y) { return layer === 0 ? y : layer < 2 ? y + 496 : y + 960; }

export function parseTmp(data) {
  const v = dv(data);
  let p = 0;
  const ntiles = v.getUint16(0, true); const w = v.getUint16(2, true); const h = v.getUint16(4, true);
  p = 6;
  const tiles = own(data.subarray(p, p + ntiles * 512)); p += ntiles * 512;
  const cells = own(data.subarray(p, p + w * h * 2)); p += w * h * 2;
  const attrs = own(data.subarray(p, p + w * h)); p += w * h;
  const nspr = v.getInt16(p, true); p += 2;
  const sprites = [];
  for (let i = 0; i < Math.max(nspr, 0); i++) {
    const sw = v.getInt16(p, true); const sh = v.getInt16(p + 2, true);
    const cx = v.getInt16(p + 4, true); const cy = v.getInt16(p + 6, true);
    p += 8;
    const overlay = data[p++];
    const pix = own(data.subarray(p, p + sw * sh)); p += sw * sh;
    const pal = new Array(256);
    for (let k = 0; k < 256; k++) pal[k] = v.getUint16(p + k * 2, true);
    p += 512;
    sprites.push({ w: sw, h: sh, cx, cy, overlay, hasShadow: pix.includes(1), palette: pal, pixels: pix });
  }
  const ninst = v.getInt16(p, true); p += 2;
  const instances = [];
  for (let i = 0; i < Math.max(ninst, 0); i++) {
    const x = v.getInt16(p, true); const y = v.getInt16(p + 2, true);
    const layer = v.getInt16(p + 4, true); const idx = v.getInt16(p + 6, true);
    p += 8;
    instances.push({ x: x + 16, y: y + 16, layer, sprite: idx, depth: layerDepth(layer, y + 16) });
  }
  return { tileCount: ntiles, w, h, pixelW: (w + 2) * 16, pixelH: (h + 2) * 16, tiles, cells, attrs, sprites, instances, trailing: data.length - p };
}

export function encodeTmp(m) {
  const w = m.w | 0; const h = m.h | 0;
  const { tiles, cells, attrs } = m;
  if (tiles.length % 512) throw new Error('tile data must be a multiple of 512 bytes');
  if (cells.length !== w * h * 2 || attrs.length !== w * h) throw new Error(`cells/attrs do not match ${w}x${h}`);
  const out = new Writer(tiles.length + cells.length + attrs.length + 4096);
  out.u16(tiles.length / 512); out.u16(w); out.u16(h);
  out.bytes(tiles); out.bytes(cells); out.bytes(attrs);
  out.i16(m.sprites.length);
  for (const s of m.sprites) {
    if (s.pixels.length !== s.w * s.h) throw new Error('sprite pixel count does not match its size');
    out.i16(s.w); out.i16(s.h); out.i16(s.cx); out.i16(s.cy); out.u8(s.overlay | 0);
    out.bytes(s.pixels);
    for (let k = 0; k < 256; k++) out.u16(s.palette?.[k] ?? 0);
  }
  out.i16(m.instances.length);
  for (const i of m.instances) { out.i16(i.x - 16); out.i16(i.y - 16); out.i16(i.layer); out.i16(i.sprite); }
  return out.result();
}

// ----------------------------------------------------------------------------- audio
const STEP = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
  73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408,
  449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
  2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630,
  9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const IDX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];

export function pcmHeader(data) {
  const v = dv(data);
  const bits = v.getInt32(0, true); const rate = v.getInt32(4, true); const ch = v.getInt32(8, true); const bpc = v.getInt32(12, true);
  return { bits, rate, channels: ch, bytesPerChannel: bpc, samples: bpc, duration: bpc / Math.max(rate * ch, 1) };
}

function adpcmDecode(src, nsamples, channels) {
  const out = new Int16Array(nsamples);
  const idx = [0, 0]; const val = [0, 0];
  let ip = 0; let toggle = 0; let cur = 0;
  for (let i = 0; i < nsamples; i++) {
    const ch = (channels & (i * 2)) ? 1 : 0;
    let nib;
    if (!toggle) {
      if (ip >= src.length) return out.subarray(0, i);
      cur = src[ip++]; nib = cur & 0xf;
    } else nib = cur >> 4;
    const d = (STEP[idx[ch]] * (((nib & 7) * 2) + 1)) >> 3;
    let x = nib & 8 ? val[ch] - d : val[ch] + d;
    x = x < -32768 ? -32768 : x > 32767 ? 32767 : x;
    val[ch] = x; out[i] = x;
    const k = idx[ch] + IDX[nib];
    idx[ch] = k < 0 ? 0 : k > 88 ? 88 : k;
    toggle ^= 1;
  }
  return out;
}

export function toWav(pcmBytes, rate, channels, width) {
  const w = new Writer(pcmBytes.length + 44);
  const asc = (s) => w.bytes(Uint8Array.from(s, (c) => c.charCodeAt(0)));
  asc('RIFF'); w.i32(36 + pcmBytes.length); asc('WAVE');
  asc('fmt '); w.i32(16); w.u16(1); w.u16(channels); w.i32(rate); w.i32(rate * channels * width); w.u16(channels * width); w.u16(width * 8);
  asc('data'); w.i32(pcmBytes.length); w.bytes(pcmBytes);
  if (pcmBytes.length & 1) w.u8(0);
  return w.result();
}

export function pcmToWav(data) {
  const hd = pcmHeader(data);
  const s = adpcmDecode(data.subarray(16), hd.samples, hd.channels);
  return toWav(new Uint8Array(s.buffer, s.byteOffset, s.byteLength), hd.rate, Math.max(hd.channels, 1), 2);
}

export function sndToWav(data, rate) { return toWav(data, rate, 1, 1); }

// ----------------------------------------------------------------------------- movie
export function indexFrames(data) {
  const v = dv(data);
  const n = v.getUint16(0, true);
  const offs = [];
  let p = 2;
  const total = 640 * 160; const ln = data.length;
  for (let f = 0; f < n; f++) {
    if (p + 2 > ln) break;
    offs.push(p);
    const pc = v.getUint16(p, true);
    p += 2 + pc * 3;
    let d = 0;
    while (d < total && p < ln) {
      const b = data[p];
      if (b === 0) { d += data[p + 1] | (data[p + 2] << 8); p += 3; } else if (b > 0x80) { d += b - 0x80; p += 2; } else { d += b; p += 1 + b; }
    }
  }
  return offs;
}

// ----------------------------------------------------------------------------- exe
export function parseExe(data) {
  const info = { format: 'unknown' };
  const v = dv(data);
  if (data[0] === 0x4d && data[1] === 0x5a) {
    info.format = 'MZ (DOS)';
    const pe = data.length > 0x40 ? v.getUint32(0x3c, true) : 0;
    if (pe + 24 < data.length && latin1(data.subarray(pe, pe + 4)) === 'PE\0\0') {
      const machine = v.getUint16(pe + 4, true); const nsec = v.getUint16(pe + 6, true); const stamp = v.getUint32(pe + 8, true);
      const opt = pe + 24;
      const magic = v.getUint16(opt, true);
      const entry = v.getUint32(opt + 16, true);
      const base = magic === 0x10b ? v.getUint32(opt + 28, true) : null;
      Object.assign(info, { format: magic === 0x10b ? 'PE32' : 'PE', machine: '0x' + machine.toString(16), timestamp: stamp,
        entry: '0x' + entry.toString(16), image_base: base != null ? '0x' + base.toString(16) : null });
      const szOpt = v.getUint16(pe + 20, true);
      const sec = opt + szOpt;
      info.sections = [];
      for (let i = 0; i < nsec; i++) {
        const s = sec + i * 40;
        info.sections.push({ name: cstr(data.subarray(s, s + 8)), va: '0x' + v.getUint32(s + 12, true).toString(16), vsize: v.getUint32(s + 8, true),
          rsize: v.getUint32(s + 16, true), rptr: '0x' + v.getUint32(s + 20, true).toString(16) });
      }
    }
  }
  const strings = [];
  let cur = '';
  const lim = Math.min(data.length, 2 * 1024 * 1024);
  for (let i = 0; i < lim; i++) {
    const b = data[i];
    if (b >= 32 && b < 127) cur += String.fromCharCode(b);
    else { if (cur.length >= 6) strings.push(cur); cur = ''; }
    if (strings.length >= 3000) break;
  }
  info.strings = strings;
  return info;
}

// ----------------------------------------------------------------------------- .ico / .cur
// Directory only; static/js/viewers/ico.js decodes the images (pakviewer/formats/generic.py parse_ico).
export function parseIco(data) {
  const v = dv(data);
  const typ = v.getUint16(2, true);
  if (v.getUint16(0, true) !== 0 || (typ !== 1 && typ !== 2)) throw new Error('not an icon file');
  const count = v.getUint16(4, true);
  const entries = [];
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16;
    if (o + 16 > data.length) break;
    const offset = v.getUint32(o + 12, true);
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, k) => data[offset + k] === b);
    const planes = v.getUint16(o + 4, true); const bpp = v.getUint16(o + 6, true);
    entries.push({ w: data[o] || 256, h: data[o + 1] || 256, colors: data[o + 2], planes, bpp, size: v.getUint32(o + 8, true), offset,
      format: png ? 'png' : 'bmp', ...(typ === 2 ? { hotspotX: planes, hotspotY: bpp } : {}) });
  }
  return { type: typ === 2 ? 'cursor' : 'icon', entries, data: own(data) };
}

// ----------------------------------------------------------------------------- pak writer
export function writePak(files, doCompress = true) {
  const out = new Writer(1 << 20);
  const dir = []; const info = [];
  for (const { name, data } of files) {
    let payload = data; let flag = 0;
    if (doCompress && data.length) {
      const c = compress(data);
      if (c.length < data.length) { payload = c; flag = 1; }
    }
    dir.push([name, flag, out.n, payload.length, data.length]);
    out.bytes(payload);
    info.push({ name, compressed: flag, csize: payload.length, size: data.length });
  }
  const offset = out.n;
  for (const [name, flag, start, csize, size] of dir) {
    const nb = Uint8Array.from(name, (c) => c.charCodeAt(0) & 0xff);
    out.u8(nb.length); out.u8(flag); out.i32(start); out.i32(csize); out.i32(size);
    out.bytes(nb); out.u8(0);
  }
  out.i32(offset); out.i32(dir.length); out.u8(0x12);
  return { bytes: out.result(), info };
}
