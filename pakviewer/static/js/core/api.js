// Data access for every tab. Two backends answer the same calls:
//   server  - the Flask API (pakviewer/web/*.py), reading the --game-dir folder on the server;
//   local   - local/backend.js, reading files chosen in the Files tab inside the browser
//             (nothing is uploaded).
// Binary fields come back as base64 strings from the server and as Uint8Array locally;
// lib/gfx.js b64bytes() accepts both.
import { LocalBackend } from '../local/backend.js';

const enc = encodeURIComponent;

async function req(url, opts = {}) {
  const r = await fetch(url, opts);
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const t = await r.text();
      const m = t.match(/<p>(.*?)<\/p>/s);
      msg += ': ' + (m ? m[1] : t.slice(0, 200));
    } catch (_) { /* ignore */ }
    const err = new Error(msg);
    err.status = r.status;
    throw err;
  }
  return r;
}

const json = async (url, opts) => (await req(url, opts)).json();
const post = async (url, body) => (await req(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})).json();
const qs = (source) => (source ? `source=${enc(source)}` : '');

function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
function saveUrl(url) {
  const a = document.createElement('a');
  a.href = url; a.download = '';
  document.body.append(a); a.click(); a.remove();
}

// JSON payloads for the server must carry bytes as base64
function toB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
const forServer = (body) => JSON.parse(JSON.stringify(body, (k, v) => (v instanceof Uint8Array ? toB64(v) : v)));

export const local = new LocalBackend();
let mode = 'server';
const blobUrls = new Map();

export function getMode() { return mode; }
export const isLocal = () => mode === 'local';
export function setMode(m) {
  if (m === mode) return;
  mode = m;
  clearCache();
}

const server = {
  status: () => json('/api/status'),
  setPaks: (enabled, useWorkspace) => post('/api/paks', { enabled, useWorkspace }),
  files: () => json('/api/files'),
  view: (name, source) => json(`/api/view/${enc(name)}?${qs(source)}`),
  hex: (name, offset, length, source) => json(`/api/hex/${enc(name)}?offset=${offset}&length=${length}&${qs(source)}`),
  raw: async (name, source) => new Uint8Array(await (await req(`/api/raw/${enc(name)}?${qs(source)}`)).arrayBuffer()),
  download: async (name, source) => saveUrl(`/api/raw/${enc(name)}?download=1&${qs(source)}`),
  audioSrc: async (name, rate, source) => `/api/audio/${enc(name)}?${rate ? `rate=${rate}&` : ''}${qs(source)}`,
  downloadAudio: async (name, rate, source) => saveUrl(`/api/audio/${enc(name)}?download=1&${rate ? `rate=${rate}&` : ''}${qs(source)}`),
  movieIndex: (name) => json(`/api/movie/${enc(name)}/index`),
  async movieData(name, onprogress) {
    const resp = await req(`/api/movie/${enc(name)}/stream`);
    const total = +resp.headers.get('Content-Length') || 0;
    if (!total || !resp.body) return new Uint8Array(await resp.arrayBuffer());
    const reader = resp.body.getReader();
    const buf = new Uint8Array(total);
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf.set(value, got); got += value.length;
      onprogress?.(got, total);
    }
    return buf;
  },
  movies: () => json('/api/movies'),
  search: (q) => json(`/api/search?q=${enc(q)}`),

  acts: () => json('/api/smart/acts'),
  act: (name) => json(`/api/smart/act/${enc(name)}`),
  sprite: (name) => json(`/api/smart/sprite/${enc(name)}`),
  bestiary: () => json('/api/smart/bestiary'),
  maps: () => json('/api/smart/maps'),
  map: (name) => json(`/api/smart/map/${enc(name)}`),
  scenes: () => json('/api/smart/scenes'),
  scene: (name, { flags = '', all = false, town = 'auto' } = {}) =>
    json(`/api/smart/scene/${enc(name)}?flags=${enc(flags)}&all=${all ? 1 : 0}&town=${town}`),

  workspace: () => json('/api/editor/workspace'),
  save: (body) => post('/api/editor/save', forServer(body)),
  encode: async (body) => (await req('/api/editor/encode', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(forServer(body)),
  })).blob(),
  deleteWs: async (name) => (await req(`/api/editor/workspace/${enc(name)}`, { method: 'DELETE' })).json(),
  downloadWs: async (name) => saveUrl(`/api/editor/workspace/${enc(name)}`),
  buildPak: (body) => post('/api/editor/build-pak', body),
  outputUrl: (name) => `/api/editor/output/${enc(name)}`,

  library: () => json('/api/editor/library'),
  libraryTiles: (start, count) => json(`/api/editor/library/tiles?start=${start}&count=${count}`),
  librarySprites: (ids) => json(`/api/editor/library/sprites?ids=${ids.join(',')}`),
};

const browser = {
  status: () => local.status(),
  setPaks: (enabled, useWorkspace) => local.setPaks(enabled, useWorkspace),
  files: () => local.files(),
  view: (name, source) => local.view(name, source),
  hex: (name, offset, length, source) => local.hex(name, offset, length, source),
  raw: (name, source) => local.read(name, source),
  download: async (name, source) => saveBlob(new Blob([await local.read(name, source)]), name),
  async audioSrc(name, rate, source) {
    const key = `${name.toLowerCase()}|${rate || ''}|${source || ''}`;
    if (!blobUrls.has(key)) {
      const wav = await local.audioWav(name, rate, source);
      blobUrls.set(key, URL.createObjectURL(new Blob([wav], { type: 'audio/wav' })));
    }
    return blobUrls.get(key);
  },
  downloadAudio: async (name, rate, source) => saveBlob(new Blob([await local.audioWav(name, rate, source)], { type: 'audio/wav' }), name.replace(/\.[^.]+$/, '') + '.wav'),
  movieIndex: (name) => local.movieIndex(name),
  movieData: (name) => local.read(name),
  movies: () => local.movies(),
  search: (q) => local.search(q),

  acts: () => local.acts(),
  act: (name) => local.act(name),
  sprite: (name) => local.sprite(name),
  bestiary: () => local.bestiary(),
  maps: () => local.maps(),
  map: (name) => local.map(name),
  scenes: () => local.scenes(),
  scene: (name, opts) => local.scene(name, opts),

  workspace: () => local.workspace(),
  save: (body) => local.save(body),
  encode: (body) => local.encode(body),
  deleteWs: (name) => local.deleteWs(name),
  downloadWs: async (name) => saveBlob(new Blob([local.wsData(name)]), name),
  buildPak: (body) => local.buildPak(body),
  outputUrl: () => null,

  library: (progress) => local.library(progress),
  libraryTiles: (start, count) => local.libraryTiles(start, count),
  librarySprites: (ids) => local.librarySprites(ids),
};

// api.x(...) forwards to the backend of the current mode
export const api = {};
for (const k of Object.keys(server)) api[k] = (...args) => (mode === 'local' ? browser : server)[k](...args);
api.serverStatus = () => server.status();

// Cache for heavy decoded resources keyed by name (cleared when paks or the mode change).
const cache = new Map();
export function cached(key, fn) {
  const k = `${mode}:${key}`;
  if (!cache.has(k)) cache.set(k, fn().catch((e) => { cache.delete(k); throw e; }));
  return cache.get(k);
}
export function clearCache() {
  cache.clear();
  for (const u of blobUrls.values()) URL.revokeObjectURL(u);
  blobUrls.clear();
}
