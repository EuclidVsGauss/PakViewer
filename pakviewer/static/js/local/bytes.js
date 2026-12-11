// Byte helpers for the in-browser backend (the JS twin of the Python parsers).

export function u8(buf) { return buf instanceof Uint8Array ? buf : new Uint8Array(buf); }

export function dv(bytes) { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }

// A copy that owns its whole ArrayBuffer (so `new Int16Array(x.buffer)` is safe).
export function own(bytes) { return new Uint8Array(bytes); }

export function latin1(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return s;
}

export function fromLatin1(s) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out[i] = c < 256 ? c : 63; }
  return out;
}

// --- Johab (Korean, DOS-era games) ------------------------------------------------------------------
// ASCII bytes stay ASCII; every other character is two bytes, big-endian:
//   first byte 0x84-0xD3: Hangul, bit 15 set and three 5-bit codes (initial consonant, vowel, final);
//   first byte 0xD9-0xDE / 0xE0-0xF9: symbols and Hanja, the rows of KS X 1001 (EUC-KR) re-packed.
// Browsers have no Johab decoder: Hangul is arithmetic, the symbol area goes through KS X 1001 and the
// browser's EUC-KR decoder. The game's text editor stored lone jamo (the "ㄳ" of script-e.txt in
// HazardKorean.pak) in the symbol area (KS X 1001 row 0x24); they are written back there.
// Mirrors pakviewer/formats/generic.py.

// Johab code -> jamo index; -1 = not a code, the fill codes are handled by the caller.
const JOHAB_INITIAL = [-1, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1];
const JOHAB_MEDIAL = [-1, -1, -1, 0, 1, 2, 3, 4, -1, -1, 5, 6, 7, 8, 9, 10, -1, -1, 11, 12, 13, 14, 15, 16, -1, -1, 17, 18, 19, 20, -1, -1];
const JOHAB_FINAL = [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, -1, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, -1, -1];
// Jamo index -> Hangul compatibility jamo (a lone consonant or vowel).
const COMPAT_INITIAL = [0x3131, 0x3132, 0x3134, 0x3137, 0x3138, 0x3139, 0x3141, 0x3142, 0x3143, 0x3145, 0x3146, 0x3147, 0x3148, 0x3149, 0x314a, 0x314b, 0x314c, 0x314d, 0x314e];
const COMPAT_FINAL = [0, 0x3131, 0x3132, 0x3133, 0x3134, 0x3135, 0x3136, 0x3137, 0x3139, 0x313a, 0x313b, 0x313c, 0x313d, 0x313e, 0x313f, 0x3140, 0x3141, 0x3142, 0x3144, 0x3145, 0x3146, 0x3147, 0x3148, 0x314a, 0x314b, 0x314c, 0x314d, 0x314e];
const FILL_INITIAL = 1;
const FILL_MEDIAL = 2;

// One Johab Hangul code (first byte 0x84-0xD3) -> a character, or null.
function johabHangul(code) {
  if ((code & 0x8000) === 0) return null;
  const i = (code >> 10) & 0x1f, m = (code >> 5) & 0x1f, f = code & 0x1f;
  const ci = JOHAB_INITIAL[i], cm = JOHAB_MEDIAL[m], cf = JOHAB_FINAL[f];
  if (ci >= 0 && cm >= 0 && cf >= 0) return String.fromCharCode(0xac00 + (ci * 21 + cm) * 28 + cf);
  // A lone consonant or vowel: the other parts are fill codes.
  if (ci >= 0 && m === FILL_MEDIAL && cf === 0) return String.fromCharCode(COMPAT_INITIAL[ci]);
  if (i === FILL_INITIAL && cm >= 0 && cf === 0) return String.fromCharCode(0x314f + cm);
  if (i === FILL_INITIAL && m === FILL_MEDIAL && cf > 0) return String.fromCharCode(COMPAT_FINAL[cf]);
  if (i === FILL_INITIAL && m === FILL_MEDIAL && cf === 0) return '\u3000'; // all three empty: a wide space
  return null;
}

// Johab symbol/Hanja code -> KS X 1001 [row, column], or null.
function johabSymbolToKs(lead, trail) {
  let row;
  if (lead >= 0xd9 && lead <= 0xde) row = (lead - 0xd9) * 2 + 0x21;
  else if (lead >= 0xe0 && lead <= 0xf9) row = (lead - 0xe0) * 2 + 0x4a;
  else return null;
  if (trail >= 0x31 && trail <= 0x7e) return [row, trail - 0x10];
  if (trail >= 0x91 && trail <= 0xa0) return [row, trail - 0x22];
  if (trail >= 0xa1 && trail <= 0xfe) return [row + 1, trail - 0x80];
  return null;
}

function ksToJohabSymbol(row, col) {
  let lead, first;
  if (row >= 0x21 && row <= 0x2c) { lead = 0xd9 + ((row - 0x21) >> 1); first = (row - 0x21) % 2 === 0; }
  else if (row >= 0x4a && row <= 0x7d) { lead = 0xe0 + ((row - 0x4a) >> 1); first = (row - 0x4a) % 2 === 0; }
  else return null;
  if (col < 0x21 || col > 0x7e) return null;
  if (!first) return [lead, col + 0x80];
  return [lead, col <= 0x6e ? col + 0x10 : col + 0x22];
}

let ksDecoder = null;
function ksChar(row, col) {
  ksDecoder ||= new TextDecoder('euc-kr', { fatal: true });
  try {
    const s = ksDecoder.decode(new Uint8Array([row | 0x80, col | 0x80]));
    return s.length === 1 ? s : null;
  } catch (_) { return null; }
}

// Character -> KS X 1001 [row, column], built once from the browser's EUC-KR decoder.
let ksIndex = null;
function ksOf(ch) {
  if (!ksIndex) {
    ksIndex = new Map();
    for (let row = 0x21; row <= 0x7d; row++) {
      for (let col = 0x21; col <= 0x7e; col++) {
        const c = ksChar(row, col);
        if (c !== null && !ksIndex.has(c)) ksIndex.set(c, [row, col]);
      }
    }
  }
  return ksIndex.get(ch) ?? null;
}

// Johab bytes -> text, or null if they are not Johab or hold no Korean character at all.
export function decodeJohab(bytes) {
  let out = '';
  let korean = false;
  for (let k = 0; k < bytes.length; k++) {
    const b = bytes[k];
    if (b < 0x80) { out += String.fromCharCode(b); continue; }
    if (k + 1 >= bytes.length) return null;
    let ch = null;
    if (b >= 0x84 && b <= 0xd3) ch = johabHangul((b << 8) | bytes[k + 1]);
    else {
      const ks = johabSymbolToKs(b, bytes[k + 1]);
      if (ks) ch = ksChar(ks[0], ks[1]);
    }
    if (ch === null) return null;
    out += ch;
    korean = true;
    k++;
  }
  return korean ? out : null;
}

// Text -> Johab bytes (lone jamo in the symbol area, as the game's files have them), or null.
export function encodeJohab(text) {
  const out = [];
  for (const ch of text) {
    const o = ch.codePointAt(0);
    if (o < 0x80) { out.push(o); continue; }
    if (o >= 0xac00 && o <= 0xd7a3) {
      const n = o - 0xac00;
      const ci = Math.floor(n / 588), cm = Math.floor((n % 588) / 28), cf = n % 28;
      const code = 0x8000 | (JOHAB_INITIAL.indexOf(ci) << 10) | (JOHAB_MEDIAL.indexOf(cm) << 5) | JOHAB_FINAL.indexOf(cf);
      out.push(code >> 8, code & 0xff);
      continue;
    }
    const ks = ksOf(ch);
    const sym = ks ? ksToJohabSymbol(ks[0], ks[1]) : null;
    if (!sym) return null;
    out.push(sym[0], sym[1]);
  }
  return new Uint8Array(out);
}

// pakviewer/formats/generic.py decode_text_with_encoding: utf-8, then johab (if it holds Korean), then
// cp949 (euc-kr), then latin-1. Returns [text, encoding].
export function decodeTextWithEncoding(bytes) {
  try { return [new TextDecoder('utf-8', { fatal: true }).decode(bytes), 'utf-8']; } catch (_) { /* next */ }
  const johab = decodeJohab(bytes);
  if (johab !== null) return [johab, 'johab'];
  try { return [new TextDecoder('euc-kr', { fatal: true }).decode(bytes), 'cp949']; } catch (_) { /* next */ }
  return [latin1(bytes), 'latin-1'];
}

export function decodeText(bytes) { return decodeTextWithEncoding(bytes)[0]; }

// pakviewer/formats/generic.py encode_text: Johab text back to Johab; else Latin-1 when it fits, else Johab
// (Korean typed into a plain file), else Latin-1 with '?'. (Browsers cannot encode CP949; such text is
// written as Johab.)
export function encodeText(text, encoding) {
  if (encoding === 'johab' || encoding === 'cp949') {
    const j = encodeJohab(text);
    if (j !== null) return j;
  }
  let fits = true;
  for (let i = 0; i < text.length && fits; i++) fits = text.charCodeAt(i) < 256;
  if (fits) return fromLatin1(text);
  return encodeJohab(text) ?? fromLatin1(text);
}

export function cstr(bytes) {
  const z = bytes.indexOf(0);
  return latin1(z < 0 ? bytes : bytes.subarray(0, z));
}

export function b64(bytes) {
  return btoa(latin1(bytes));
}

export function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// Growable little-endian writer.
export class Writer {
  constructor(cap = 1 << 16) { this.buf = new Uint8Array(cap); this.n = 0; }
  ensure(k) {
    if (this.n + k <= this.buf.length) return;
    let c = this.buf.length * 2;
    while (c < this.n + k) c *= 2;
    const b = new Uint8Array(c); b.set(this.buf.subarray(0, this.n)); this.buf = b;
  }
  u8(v) { this.ensure(1); this.buf[this.n++] = v & 0xff; }
  i16(v) { this.ensure(2); new DataView(this.buf.buffer).setInt16(this.n, v, true); this.n += 2; }
  u16(v) { this.ensure(2); new DataView(this.buf.buffer).setUint16(this.n, v & 0xffff, true); this.n += 2; }
  i32(v) { this.ensure(4); new DataView(this.buf.buffer).setInt32(this.n, v, true); this.n += 4; }
  bytes(b) { this.ensure(b.length); this.buf.set(b, this.n); this.n += b.length; }
  result() { return this.buf.slice(0, this.n); }
}

// Python-style modulo (result has the sign of the divisor)
export const mod = (a, b) => ((a % b) + b) % b;

// whitespace split without empty strings (Python str.split())
export const words = (s) => s.split(/\s+/).filter(Boolean);

// 53-bit hash (cyrb53) of a byte array, used to de-duplicate map tiles and sprites
export function hashBytes(bytes, seed = 0) {
  let h1 = 0xdeadbeef ^ seed; let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < bytes.length; i++) {
    const ch = bytes[i];
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

export function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
