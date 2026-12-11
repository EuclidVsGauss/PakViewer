// Layered virtual file system over files chosen in the browser (pakviewer/archive/pak.py).
//
// Sources are Blob/File objects; pak directories are read with Blob.slice, so nothing is
// loaded into memory until an entry is opened, and nothing leaves the browser.
// Layers, lowest priority first: enabled paks in engine order, loose files ("game folder"),
// then the browser workspace (files saved from the editor).
import { decompress } from './lzss.js';
import { dv, latin1 } from './bytes.js';

export const ENGINE_ORDER = ['visual.pak', 'hazard.pak', 'music.pak', 'hpatch.001', 'hpatch.002'];
export const GAME_FOLDER = 'game folder';
export const WORKSPACE = 'workspace';
const PATCH_RE = /^hpatch\.\d{3}$/i;

export function isPakName(name) {
  const low = name.toLowerCase();
  return low.endsWith('.pak') || PATCH_RE.test(low);
}

export function engineSort(names, key = (x) => x) {
  const rank = (n) => {
    const i = ENGINE_ORDER.indexOf(key(n).toLowerCase());
    return i < 0 ? ENGINE_ORDER.length : i;
  };
  return [...names].sort((a, b) => rank(a) - rank(b) || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

const extOf = (name) => (name.includes('.') ? name.split('.').pop().toLowerCase() : '');

async function readBlob(blob, start, end) {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

export async function readPakDirectory(blob) {
  const total = blob.size;
  if (total < 9) return [];
  const tr = dv(await readBlob(blob, total - 9, total));
  const offset = tr.getInt32(0, true); const count = tr.getInt32(4, true);
  if (count <= 0 || offset < 0 || offset >= total) return [];
  const d = await readBlob(blob, offset, total);
  const v = dv(d);
  const out = [];
  let p = 0;
  for (let i = 0; i < count && p + 14 <= d.length; i++) {
    const nl = d[p]; const comp = d[p + 1];
    const start = v.getInt32(p + 2, true); const csize = v.getInt32(p + 6, true); const size = v.getInt32(p + 10, true);
    const name = latin1(d.subarray(p + 14, p + 14 + nl));
    p += 14 + nl + 1;
    out.push({ name, compressed: comp, start, csize, size });
  }
  return out;
}

export class LocalArchive {
  constructor() {
    this.sources = [];       // {id, name, path, blob, size, isPak, enabled, entries}
    this.workspace = new Map(); // lower name -> {name, data: Uint8Array, mtime}
    this.useWorkspace = true;
    this.index = new Map();  // lower name -> [entry...] lowest priority first
    this.cache = new Map();
    this.cacheBytes = 0;
    this.cacheLimit = 192 * 1024 * 1024;
    this.nextId = 1;
  }

  get paks() { return engineSort(this.sources.filter((s) => s.isPak), (s) => s.name); }
  get available() { return this.paks.map((s) => s.name); }
  get enabled() { return this.paks.filter((s) => s.enabled).map((s) => s.name); }

  // Add Files/Blobs: [{name, path?, blob}]. A file with the same name replaces the old one.
  async addFiles(items) {
    const added = []; const replaced = [];
    for (const it of items) {
      const low = it.name.toLowerCase();
      const old = this.sources.findIndex((s) => s.name.toLowerCase() === low);
      const src = { id: this.nextId++, name: it.name, path: it.path || it.name, blob: it.blob, size: it.blob.size,
        isPak: isPakName(it.name), enabled: true, entries: null, error: null };
      if (src.isPak) {
        try { src.entries = await readPakDirectory(it.blob); } catch (e) { src.error = String(e); src.entries = []; }
        if (!src.entries.length && !src.error) src.error = 'no pak directory found';
      }
      if (old >= 0) { replaced.push(this.sources[old].name); this.sources[old] = src; } else this.sources.push(src);
      added.push(src);
    }
    this.reload();
    return { added, replaced };
  }

  removeSource(id) { this.sources = this.sources.filter((s) => s.id !== id); this.reload(); }
  clearSources() { this.sources = []; this.reload(); }
  setEnabled(id, on) { const s = this.sources.find((x) => x.id === id); if (s) s.enabled = on; this.reload(); }

  setEnabledPaks(names) {
    const set = new Set(names);
    for (const s of this.sources) if (s.isPak) s.enabled = set.has(s.name);
    this.reload();
  }

  reload() {
    this.index = new Map();
    const push = (e) => {
      const k = e.name.toLowerCase();
      if (!this.index.has(k)) this.index.set(k, []);
      this.index.get(k).push(e);
    };
    for (const s of this.paks) {
      if (!s.enabled) continue;
      for (const e of s.entries || []) push({ ...e, layer: s.name, src: s });
    }
    for (const s of [...this.sources].filter((x) => !x.isPak && x.enabled).sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1))) {
      push({ name: s.name, compressed: 0, start: 0, csize: s.size, size: s.size, layer: GAME_FOLDER, src: s });
    }
    if (this.useWorkspace) {
      for (const w of [...this.workspace.values()].sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1))) {
        push({ name: w.name, compressed: 0, start: 0, csize: w.data.length, size: w.data.length, layer: WORKSPACE, ws: w });
      }
    }
    this.cache.clear();
    this.cacheBytes = 0;
  }

  entry(name, source) {
    const cands = this.index.get(name.toLowerCase());
    if (!cands) return null;
    if (source) return cands.find((e) => e.layer === source) || null;
    return cands[cands.length - 1];
  }

  exists(name) { return this.index.has(String(name).toLowerCase()); }

  async read(name, source) {
    const e = this.entry(name, source);
    if (!e) { const err = new Error(`404 ${name} not found`); err.status = 404; throw err; }
    if (e.ws) return e.ws.data;
    const key = `${e.layer}|${e.name.toLowerCase()}|${e.size}|${e.src.id}`;
    const hit = this.cache.get(key);
    if (hit) { this.cache.delete(key); this.cache.set(key, hit); return hit; }
    const raw = await readBlob(e.src.blob, e.start, e.start + e.csize);
    const data = e.compressed === 1 ? decompress(raw, e.size) : raw.subarray(0, e.size);
    if (data.length <= this.cacheLimit / 4) {
      this.cache.set(key, data);
      this.cacheBytes += data.length;
      for (const [k, v] of this.cache) {
        if (this.cacheBytes <= this.cacheLimit) break;
        this.cache.delete(k); this.cacheBytes -= v.length;
      }
    }
    return data;
  }

  listing() {
    const out = [];
    for (const cands of this.index.values()) {
      const top = cands[cands.length - 1];
      out.push({ name: top.name, ext: extOf(top.name), size: top.size, csize: top.csize, compressed: top.compressed,
        source: top.layer, shadowed: cands.slice(0, -1).map((c) => c.layer) });
    }
    out.sort((a, b) => { const x = a.name.toLowerCase(); const y = b.name.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; });
    return out;
  }

  namesWithExt(ext) {
    ext = ext.toLowerCase().replace(/^\./, '');
    const out = [];
    for (const cands of this.index.values()) {
      const top = cands[cands.length - 1];
      if (extOf(top.name) === ext) out.push(top.name);
    }
    return out.sort((a, b) => { const x = a.toLowerCase(); const y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; });
  }
}
