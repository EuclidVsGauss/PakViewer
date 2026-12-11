// In-browser backend: the same calls as the Flask API (pakviewer/web/*.py), answered from
// files the user picked in the Files tab. Nothing is uploaded; file contents are read lazily
// with Blob.slice. Editor output is kept in IndexedDB ("browser workspace").
import { LocalArchive, WORKSPACE, isPakName } from './archive.js';
import { GameContext, parseSave } from './context.js';
import { b64, decodeText, decodeTextWithEncoding, encodeText, fromLatin1, own } from './bytes.js';
import { DIRECTIONS, encodeSpr, encodeTmp, indexFrames, parseAct, parseBmp, parseExe, parseIco, parseSpr, parseTmp, pcmHeader,
  pcmToWav, sndToWav, writeAct, writePak } from './formats.js';
import { drawables, evaluate } from './scene.js';

const HANDLERS = [
  { exts: ['*'], viewer: 'hex', label: 'Binary data' },
  { exts: ['txt', 'lst', 'bat', 'ini', 'cfg'], viewer: 'text', label: 'Text' },
  { exts: ['exe', 'dll'], viewer: 'exe', label: 'Executable' },
  { exts: ['spr'], viewer: 'sprite', label: 'Sprite sheet' },
  { exts: ['act'], viewer: 'act', label: 'Animation definition' },
  { exts: ['bmp'], viewer: 'bmp', label: 'Bitmap' },
  { exts: ['fnt'], viewer: 'font', label: 'Bitmap font' },
  { exts: ['tmp'], viewer: 'map', label: 'Tile map' },
  { exts: ['snd'], viewer: 'audio', label: 'Sound effect (8-bit PCM)' },
  { exts: ['pcm'], viewer: 'audio', label: 'Music (ADPCM)' },
  { exts: ['mv'], viewer: 'movie', label: 'Movie' },
  { exts: ['sav'], viewer: 'save', label: 'Save game' },
  { exts: ['ico', 'cur'], viewer: 'ico', label: 'Windows icon' },
];
const BY_EXT = {};
for (const hd of HANDLERS) for (const e of hd.exts) BY_EXT[e] = hd;
export function handlerFor(name) {
  const low = name.toLowerCase();
  const ext = low.includes('.') ? low.split('.').pop() : '';
  return BY_EXT[ext] || BY_EXT['*'];
}

function hexPage(data, offset = 0, length = 4096) {
  return { offset, length: data.length, chunk: own(data.subarray(offset, offset + length)) };
}

function httpError(status, msg) { const e = new Error(`${status} ${msg}`); e.status = status; return e; }

function safeName(name) {
  name = String(name || '').trim();
  if (!name || /[/\\]/.test(name) || name.startsWith('.') || name.length > 255) throw httpError(400, 'invalid file name');
  if (/[^\x00-\xff]/.test(name)) throw httpError(400, 'file names must be latin-1');
  return name;
}

const b64dec = (s) => fromLatin1(atob(s));
const bytesOf = (v) => (typeof v === 'string' ? b64dec(v) : v instanceof Uint8Array ? v : new Uint8Array(v));

// ------------------------------------------------------------------------- IndexedDB workspace
const DB = 'pakviewer-local';
function idb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no IndexedDB')); return; }
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('workspace', { keyPath: 'key' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function idbDo(mode, fn) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('workspace', mode);
    const req = fn(tx.objectStore('workspace'));
    tx.oncomplete = () => { resolve(req?.result); db.close(); };
    tx.onerror = () => { reject(tx.error); db.close(); };
  });
}

export class LocalBackend {
  constructor() {
    this.archive = new LocalArchive();
    this.ctx = new GameContext(this.archive);
    this.ready = this.loadWorkspace();
  }

  async loadWorkspace() {
    try {
      const rows = await idbDo('readonly', (s) => s.getAll());
      for (const r of rows || []) this.archive.workspace.set(r.key, { name: r.name, data: new Uint8Array(r.data), mtime: r.mtime });
      this.archive.reload();
    } catch (_) { /* private mode etc.: workspace stays in memory */ }
  }

  changed() { this.archive.reload(); this.ctx.invalidate(); }

  // ----------------------------------------------------------------- sources (Files tab)
  async addFiles(items) { const r = await this.archive.addFiles(items); this.ctx.invalidate(); return r; }
  removeSource(id) { this.archive.removeSource(id); this.ctx.invalidate(); }
  clearSources() { this.archive.clearSources(); this.ctx.invalidate(); }
  setSourceEnabled(id, on) { this.archive.setEnabled(id, on); this.ctx.invalidate(); }
  sources() { return this.archive.sources; }

  // ----------------------------------------------------------------- core
  async status() {
    await this.ready;
    const a = this.archive;
    return { mode: 'local', gameDir: 'files in this browser', workspace: 'browser storage (IndexedDB)', useWorkspace: a.useWorkspace,
      available: a.available, enabled: a.enabled, paks: a.paks.filter((s) => s.enabled).map((s) => ({ name: s.name, entries: (s.entries || []).length })),
      formats: {} };
  }

  async setPaks(enabled, useWorkspace) {
    if (useWorkspace != null) this.archive.useWorkspace = useWorkspace;
    if (enabled) this.archive.setEnabledPaks(enabled); else this.archive.reload();
    this.ctx.invalidate();
    return this.status();
  }

  async files() {
    await this.ready;
    return this.archive.listing().map((r) => { const hd = handlerFor(r.name); return { ...r, viewer: hd.viewer, label: hd.label }; });
  }

  async read(name, source) { await this.ready; return this.archive.read(name, source); }

  async parse(name, data) {
    const hd = handlerFor(name);
    const ctx = this.ctx;
    switch (hd.viewer) {
      case 'text': {
        const [raw, encoding] = decodeTextWithEncoding(data);
        const text = raw.replace(/\r\n/g, '\n');
        const sections = [];
        text.split('\n').forEach((line, i) => { if (line.startsWith('#') && line.length > 1) sections.push({ name: line.slice(1).trim(), line: i }); });
        return { text, encoding, sections, links: ctx.textLinks(name, text) };
      }
      case 'exe': return { exe: parseExe(data), hex: hexPage(data) };
      case 'sprite': { const spr = parseSpr(data); spr.usedBy = await ctx.actsUsingSpr(name); return { sprite: spr }; }
      case 'act': {
        const text = decodeText(data);
        const act = parseAct(text);
        act.sprExists = this.archive.exists(act.spr);
        return { act, text, directions: DIRECTIONS };
      }
      case 'bmp': return { bmp: parseBmp(data) };
      case 'ico': return { ico: parseIco(data) };
      case 'font': {
        const [gw, gh, bpr] = data.length === 4096 ? [8, 16, 1] : [16, 16, 2];
        return { font: { glyphW: gw, glyphH: gh, bytesPerRow: bpr, count: Math.floor(data.length / (gh * bpr)), data: own(data) } };
      }
      case 'map': { const m = parseTmp(data); m.scenes = await ctx.scenesUsingMap(name); return { map: m }; }
      case 'audio': {
        if (name.toLowerCase().endsWith('.snd')) {
          const [rate, refs] = await ctx.sndRate(name);
          return { audio: { kind: 'snd', rate, channels: 1, bits: 8, samples: data.length, duration: data.length / rate, refs } };
        }
        const hdr = pcmHeader(data);
        return { audio: { ...hdr, kind: 'pcm', refs: await ctx.musicRefs(name) } };
      }
      case 'movie': {
        const n = data[0] | (data[1] << 8);
        const [snd, rate] = await ctx.movieSound(name);
        let fps = null;
        if (snd && this.archive.exists(snd)) { const dur = this.archive.entry(snd).size / rate; fps = dur > 0 ? n / dur : null; }
        return { movie: { frames: n, width: 640, height: 160, sound: snd, rate, fps: fps || 15.0, bytes: data.length } };
      }
      case 'save': {
        const save = parseSave(data, await ctx.itemTable());
        const scenes = await ctx.scenes();
        for (const s of save.slots) {
          s.sceneExists = s.scene in scenes;
          if (s.flags) { s.flagsTested = {}; for (const f of Object.keys(s.flags)) s.flagsTested[f] = await ctx.flagUsers(+f); }
        }
        return { save };
      }
      default: return { hex: hexPage(data) };
    }
  }

  async view(name, source) {
    const data = await this.read(name, source);
    const e = this.archive.entry(name, source);
    let hd = handlerFor(name);
    let payload; let error = null;
    try { payload = await this.parse(name, data); } catch (exc) {
      error = `${exc.name}: ${exc.message}`;
      hd = BY_EXT['*'];
      payload = { hex: hexPage(data) };
    }
    const cands = this.archive.index.get(name.toLowerCase()) || [];
    return { name: e.name, viewer: hd.viewer, label: hd.label, size: data.length, csize: e.csize, compressed: e.compressed,
      source: e.layer, sources: cands.map((c) => c.layer), error, ...payload };
  }

  async hex(name, offset, length, source) {
    const data = await this.read(name, source);
    const off = Math.max(0, offset | 0); const ln = Math.min(65536, Math.max(16, length | 0));
    return { offset: off, length: data.length, chunk: own(data.subarray(off, off + ln)) };
  }

  async search(q) {
    const needle = fromLatin1(q);
    if (!needle.length) return [];
    const exts = ['txt', 'act', 'lst', 'bat'];
    const hits = [];
    for (const r of this.archive.listing()) {
      if (!exts.includes(r.ext)) continue;
      const d = await this.archive.read(r.name);
      let i = -1; let count = 0;
      for (let p = d.indexOf(needle[0]); p >= 0; p = d.indexOf(needle[0], p + 1)) {
        let ok = true;
        for (let k = 1; k < needle.length; k++) if (d[p + k] !== needle[k]) { ok = false; break; }
        if (ok) { if (i < 0) i = p; count++; p += needle.length - 1; }
      }
      if (i >= 0) { let line = 1; for (let k = 0; k < i; k++) if (d[k] === 10) line++; hits.push({ name: r.name, line, count }); }
    }
    return hits;
  }

  // ----------------------------------------------------------------- media
  async audioWav(name, rate, source) {
    const data = await this.read(name, source);
    const low = name.toLowerCase();
    if (low.endsWith('.pcm')) return pcmToWav(data);
    if (low.endsWith('.snd')) return sndToWav(data, rate || (await this.ctx.sndRate(name))[0]);
    throw httpError(415, 'not an audio file');
  }

  async movieIndex(name) { const offs = indexFrames(await this.read(name)); return { frames: offs.length, offsets: offs }; }

  async movies() {
    const out = [];
    for (const v of await this.ctx.visualTable()) out.push({ ...v, exists: this.archive.exists(v.movie), soundExists: this.archive.exists(v.sound) });
    const known = new Set(out.map((v) => v.movie.toLowerCase()));
    for (const n of this.archive.namesWithExt('mv')) if (!known.has(n.toLowerCase())) out.push({ movie: n, sound: null, rate: 22050, exists: true, soundExists: false });
    return out;
  }

  // ----------------------------------------------------------------- smart
  async acts() {
    const idx = await this.ctx.actIndex();
    const roles = await this.ctx.actRoles();
    const sprs = new Set(this.archive.namesWithExt('spr').map((n) => n.toLowerCase()));
    return Object.values(idx).sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1)).map((v) => {
      const r = roles[v.name.toLowerCase()] || { roles: [], flags: {}, uses: 0 };
      return { ...v, sprExists: sprs.has(v.spr.toLowerCase()), roles: r.roles.length ? r.roles : ['unplaced'], userFlags: r.flags, uses: r.uses };
    });
  }

  async act(name) {
    const a = parseAct(decodeText(await this.read(name)));
    const spr = this.archive.exists(a.spr) ? parseSpr(await this.archive.read(a.spr)) : null;
    const total = spr ? spr.frames.length : 0;
    const fpd = a.framesPerDir;
    const dirs = fpd > 0 && total ? Math.max(1, Math.floor(total / fpd)) : 1;
    return { name, act: a, sprite: spr, directionCount: dirs, directions: DIRECTIONS };
  }

  async sprite(name) { return { name, sprite: parseSpr(await this.read(name)) }; }

  async bestiary() { await this.ready; return this.ctx.bestiary(); }

  async maps() {
    const out = [];
    for (const n of this.archive.namesWithExt('tmp')) out.push({ name: n, scenes: await this.ctx.scenesUsingMap(n) });
    return out;
  }

  async map(name) { const m = parseTmp(await this.read(name)); m.scenes = await this.ctx.scenesUsingMap(name); return { name, map: m }; }

  async scenes() {
    return Object.entries(await this.ctx.scenes()).map(([n, s]) => {
      const counts = {};
      for (const c of s.commands) counts[c.cmd] = (counts[c.cmd] || 0) + 1;
      return { name: n, line: s.line, meta: s.meta, counts };
    });
  }

  async scene(name, { flags = '', all = false, town = 'auto' } = {}) {
    const s = (await this.ctx.scenes())[name];
    if (!s) throw httpError(404, 'no such scene');
    const fl = {};
    for (const part of String(flags).split(',')) {
      if (part.includes('=')) {
        const [k, v] = part.split('=', 2);
        if (/^\d+$/.test(k.trim())) fl[parseInt(k, 10)] = parseInt(v || '0', 10) || 0;
      } else if (/^\d+$/.test(part.trim())) fl[parseInt(part, 10)] = 1;
    }
    const townOverride = town == null || town === '' || town === 'auto' ? null : String(town) === '1';
    const cmds = evaluate(s, fl, !!all);
    const mapType = parseInt(s.meta.type || 0, 10) || 0;
    const objs = drawables(cmds, mapType, await this.ctx.outfits(), townOverride);
    for (const o of objs) if (o.act) o.actExists = this.archive.exists(o.act);
    const flagsUsed = [...new Set(s.commands.filter((c) => c.cmd === 'if').map((c) => c.flag))].sort((a, b) => a - b);
    return { name, meta: s.meta, commands: cmds, objects: objs, flagsUsed, mapExists: this.archive.exists(String(s.meta.map ?? '')) };
  }

  // ----------------------------------------------------------------- editor / workspace
  encodeBody(body) {
    if ('text' in body) return encodeText(body.text.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n'), body.encoding);
    if ('b64' in body) return bytesOf(body.b64);
    if ('bytes' in body) return bytesOf(body.bytes);
    if ('act' in body) return fromLatin1(writeAct(body.act));
    if ('spr' in body) {
      return encodeSpr(body.spr.frames.map((fr) => {
        const pix = bytesOf(fr.pixels);
        if (pix.length !== fr.w * fr.h) throw httpError(400, `frame pixel count ${pix.length} != ${fr.w}x${fr.h}`);
        return { w: fr.w | 0, h: fr.h | 0, ax: fr.ax | 0, ay: fr.ay | 0, palette: (fr.palette || []).map((c) => c & 0xffff), pixels: pix, writePalette: fr.writePalette ?? true };
      }));
    }
    if ('tmp' in body) {
      const m = body.tmp;
      try {
        return encodeTmp({ ...m, tiles: bytesOf(m.tiles), cells: bytesOf(m.cells), attrs: bytesOf(m.attrs),
          sprites: (m.sprites || []).map((s) => ({ ...s, pixels: bytesOf(s.pixels) })), instances: m.instances || [] });
      } catch (e) { throw httpError(400, `invalid map: ${e.message}`); }
    }
    throw httpError(400, 'nothing to encode (expected text, b64, act, spr or tmp)');
  }

  wsListing() {
    return [...this.archive.workspace.values()].sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1)).map((w) => ({
      name: w.name, size: w.data.length,
      shadows: (this.archive.index.get(w.name.toLowerCase()) || []).map((c) => c.layer).filter((l) => l !== WORKSPACE),
    }));
  }

  async workspace() {
    await this.ready;
    return { dir: 'browser storage (IndexedDB)', files: this.wsListing(), useWorkspace: this.archive.useWorkspace, outputDir: 'your downloads folder', outputs: [], local: true };
  }

  async save(body) {
    await this.ready;
    const name = safeName(body.name);
    const data = this.encodeBody(body);
    const key = name.toLowerCase();
    if (this.archive.workspace.has(key) && !body.overwrite) throw Object.assign(httpError(409, `${name} already exists in the workspace`), { status: 409 });
    const rec = { name, data, mtime: Date.now() };
    this.archive.workspace.set(key, rec);
    try { await idbDo('readwrite', (s) => s.put({ key, name, data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), mtime: rec.mtime })); } catch (_) { /* memory only */ }
    this.changed();
    return { saved: name, size: data.length, files: this.wsListing() };
  }

  async encode(body) { return new Blob([this.encodeBody(body)], { type: 'application/octet-stream' }); }

  async deleteWs(name) {
    const key = String(name).toLowerCase();
    if (!this.archive.workspace.has(key)) throw httpError(404, 'not found');
    this.archive.workspace.delete(key);
    try { await idbDo('readwrite', (s) => s.delete(key)); } catch (_) { /* ignore */ }
    this.changed();
    return { deleted: name, files: this.wsListing() };
  }

  wsData(name) { const w = this.archive.workspace.get(String(name).toLowerCase()); if (!w) throw httpError(404, 'not found'); return w.data; }

  async buildPak(body) {
    let name = safeName(body.name || 'hpatch.001');
    if (!isPakName(name)) name += '.pak';
    const wanted = body.files || this.wsListing().map((f) => f.name);
    const files = wanted.map((n) => ({ name: safeName(n), data: this.wsData(n) }));
    if (!files.length) throw httpError(400, 'workspace is empty');
    const { bytes, info } = writePak(files, body.compress !== false);
    return { pak: name, path: 'download', entries: info, blob: new Blob([bytes], { type: 'application/octet-stream' }) };
  }

  // ----------------------------------------------------------------- map editor library
  async library(progress) {
    const lib = await this.ctx.tileLibrary(progress);
    return { tileCount: lib.tiles.length, maps: lib.maps,
      sprites: lib.sprites.map((s) => ({ id: s.id, w: s.w, h: s.h, cx: s.cx, cy: s.cy, overlay: s.overlay, hasShadow: s.hasShadow, maps: s.maps, uses: s.uses })) };
  }

  async libraryTiles(start, count) {
    const lib = await this.ctx.tileLibrary();
    start = Math.max(0, start | 0);
    count = Math.max(0, Math.min(count | 0, 8192, lib.tiles.length - start));
    const out = new Uint8Array(count * 512);
    for (let i = 0; i < count; i++) out.set(lib.tiles[start + i], i * 512);
    return { start, count, tiles: out };
  }

  async librarySprites(ids) {
    const lib = await this.ctx.tileLibrary();
    return { sprites: ids.filter((i) => i >= 0 && i < lib.sprites.length).map((i) => ({ ...lib.sprites[i], pixels: own(lib.sprites[i].pixels) })) };
  }
}

export { b64 };
