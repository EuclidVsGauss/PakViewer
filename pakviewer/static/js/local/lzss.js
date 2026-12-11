// LZSS codec of compressed pak entries (pakviewer/archive/lzss.py).

const MAX_DIST = 0xfff;
const MAX_LEN = 0xf + 2;
const MIN_LEN = 3;

export function decompress(src, size) {
  const win = new Uint8Array(0x2000);
  const out = new Uint8Array(size);
  let ip = 0; let op = 0; let cnt = 0;
  const n = src.length;
  while (op < size && ip < n) {
    let ctrl = src[ip++];
    for (let b = 0; b < 8 && op < size; b++, ctrl >>= 1) {
      if (ctrl & 1) {
        const hd = ip + 1 < n ? src[ip] | (src[ip + 1] << 8) : ip < n ? src[ip] : 0;
        ip += 2;
        const len = (hd >> 12) + 2;
        const s = (cnt - (hd & 0xfff)) & 0xffff;
        for (let k = 0; k < len && op < size; k++) {
          const v = win[(s + k) & 0x1fff];
          win[cnt & 0x1fff] = v;
          out[op++] = v;
          cnt++;
        }
      } else {
        if (ip >= n) return out.subarray(0, op);
        const v = src[ip++];
        win[cnt & 0x1fff] = v;
        out[op++] = v;
        cnt++;
      }
    }
  }
  return op === size ? out : out.subarray(0, op);
}

// Greedy compressor, same stream rules as lzss.compress (no overlapping matches).
export function compress(data) {
  const n = data.length;
  const out = new Uint8Array(n + Math.ceil(n / 8) + 16);
  let o = 0; let i = 0;
  const head = new Map(); // 24-bit prefix -> array of positions
  const key = (p) => data[p] | (data[p + 1] << 8) | (data[p + 2] << 16);
  while (i < n) {
    const ctrlPos = o++;
    let ctrl = 0;
    for (let bit = 0; bit < 8; bit++) {
      if (i >= n) break;
      let bestLen = 0; let bestDist = 0;
      if (i + MIN_LEN <= n) {
        const cands = head.get(key(i));
        if (cands) {
          for (let c = cands.length - 1, tried = 0; c >= 0 && tried < 48; c--, tried++) {
            const p = cands[c];
            const dist = i - p;
            if (dist > MAX_DIST) break;
            const lim = Math.min(MAX_LEN, n - i, dist);
            let ln = 0;
            while (ln < lim && data[p + ln] === data[i + ln]) ln++;
            if (ln > bestLen) { bestLen = ln; bestDist = dist; if (ln === MAX_LEN) break; }
          }
        }
      }
      let step;
      if (bestLen >= MIN_LEN) {
        const hd = ((bestLen - 2) << 12) | bestDist;
        out[o++] = hd & 0xff; out[o++] = hd >> 8;
        ctrl |= 1 << bit;
        step = bestLen;
      } else {
        out[o++] = data[i];
        step = 1;
      }
      for (let j = i; j < Math.min(i + step, n - 2); j++) {
        const k = key(j);
        let arr = head.get(k);
        if (!arr) { arr = []; head.set(k, arr); }
        arr.push(j);
      }
      i += step;
    }
    out[ctrlPos] = ctrl;
  }
  return out.slice(0, o);
}
