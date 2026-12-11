// Tab 3: editor — create/modify files and save them to the workspace (which shadows the paks,
// like loose files do in the engine), then bundle them into a patch pak.
// Sections are registered in EDITORS; add one to extend this tab.
import { api, clearCache } from '../core/api.js';
import { registerTab, emit, on } from '../core/registry.js';
import { h, clear, put, button, checkbox, select, kv, message, toast, download, fmtSize, loading } from '../core/ui.js';
import { AnimationPlayer, DIR_NAMES } from '../lib/player.js';
import { b64bytes, buildFrame, crosshair, makeCanvas, paletteCanvas, RGB565_RGBA } from '../lib/gfx.js';
import { DEFAULT_IMPORT, fileToImageData, frameToImageData, quantizeImage, sliceStrip } from '../lib/quantize.js';
import { MapEditor, markLibraryStale, resetLibrary } from '../lib/mapedit.js';

export function bytesToB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

async function saveWithConfirm(body) {
  try {
    return await api.save(body);
  } catch (e) {
    if (e.status === 409 && confirm(`${body.name} already exists in the workspace. Overwrite it?`)) return api.save({ ...body, overwrite: true });
    throw e;
  }
}

function afterSave(r) {
  clearCache();
  toast(`Saved ${r.saved} (${fmtSize(r.size)}) to the workspace`, 'ok');
  emit('archive-changed');
}

const EDITORS = [];
export function registerEditor(e) { EDITORS.push(e); }

// ------------------------------------------------------------------------- workspace
registerEditor({
  id: 'workspace', title: 'Workspace & patch pak',
  mount(el, app) {
    const body = h('div');
    el.append(body);
    const refresh = async () => {
      const ws = await api.workspace();
      const picks = new Set(ws.files.map((f) => f.name));
      const nameIn = h('input', { type: 'text', value: 'hpatch.001', size: 18 });
      let compress = true;
      const result = h('div');
      put(clear(body),
        h('p', { class: 'muted' }, 'Files saved from the editors land in ', h('code', {}, ws.dir),
          '. While the workspace layer is on, they override pak entries with the same name everywhere in this app, the same way a loose file next to the game overrides the paks in the engine.',
          ws.local ? ' (Browser files mode: the workspace lives in this browser only.)' : ''),
        checkbox('Workspace layer enabled', ws.useWorkspace, async (v) => { await api.setPaks(null, v); clearCache(); emit('archive-changed'); refresh(); }),
        ws.files.length ? h('table', { class: 'grid' },
          h('tr', {}, h('th', {}, 'Pack'), h('th', {}, 'File'), h('th', {}, 'Size'), h('th', {}, 'Overrides'), h('th', {}, '')),
          ws.files.map((f) => h('tr', {},
            h('td', {}, h('input', { type: 'checkbox', checked: true, onchange: (e) => (e.target.checked ? picks.add(f.name) : picks.delete(f.name)) })),
            h('td', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); app.openFile(f.name); } }, f.name)),
            h('td', {}, fmtSize(f.size)), h('td', {}, f.shadows.join(', ') || 'new file'),
            h('td', {},
              button('Download', () => api.downloadWs(f.name), { class: 'tiny' }), ' ',
              f.name.match(/\.act$/i) ? button('Edit', () => app.openEditor('act', f.name), { class: 'tiny' }) : null, ' ',
              f.name.match(/\.tmp$/i) ? button('Edit', () => app.openEditor('map', f.name), { class: 'tiny' }) : null, ' ',
              button('Delete', async () => {
                if (!confirm(`Delete ${f.name} from the workspace?`)) return;
                await api.deleteWs(f.name); clearCache(); emit('archive-changed'); refresh();
              }, { class: 'tiny danger' }))))) : message('The workspace is empty. Create files in the other editor sections.'),
        h('h3', {}, 'Build a patch pak'),
        h('p', { class: 'muted' }, 'The engine loads visual.pak, hazard.pak, music.pak, hpatch.001 and hpatch.002 in that order (MainFunction); later archives override earlier ones. ',
          'Name the archive hpatch.001 or hpatch.002 and copy it next to the game to use it. ',
          ws.local ? 'It is downloaded by your browser.' : ['It is written to ', h('code', {}, ws.outputDir), ' (never into the game folder).']),
        h('div', { class: 'toolbar' }, h('label', {}, 'Archive name ', nameIn),
          checkbox('LZSS-compress entries', compress, (v) => { compress = v; }),
          button('Build pak', async () => {
            if (!picks.size) { toast('Nothing selected', 'warn'); return; }
            try {
              const r = await api.buildPak({ name: nameIn.value, files: [...picks], compress });
              if (r.blob) download(r.blob, r.pak);
              const url = api.outputUrl(r.pak);
              put(clear(result), message(r.blob ? `Built ${r.pak} with ${r.entries.length} entries (downloaded).` : `Wrote ${r.path} with ${r.entries.length} entries.`, 'ok'),
                h('table', { class: 'grid' }, r.entries.map((e) => h('tr', {}, h('td', {}, e.name), h('td', {}, e.compressed ? 'LZSS' : 'stored'), h('td', {}, `${fmtSize(e.csize)} / ${fmtSize(e.size)}`)))),
                url ? h('a', { class: 'btn', href: url }, `Download ${r.pak}`) : (r.blob ? button(`Download ${r.pak} again`, () => download(r.blob, r.pak)) : null));
            } catch (e) { toast(String(e), 'error'); }
          })),
        result,
        ws.outputs.length ? h('div', { class: 'links' }, 'Built paks: ', ws.outputs.map((o) => h('span', {}, h('a', { href: api.outputUrl(o) }, o), ' '))) : null);
    };
    this.refresh = refresh;
    on('archive-changed', () => { if (el.isConnected) refresh(); });
    on('mode-changed', () => refresh());
    refresh();
  },
  open() { this.refresh?.(); },
});

// ------------------------------------------------------------------------- animation editor
class ActEditor {
  constructor(el, app) {
    this.el = el; this.app = app;
    this.importOpts = { ...DEFAULT_IMPORT, magenta: false, strip: 0, anchor: 'bottom', mode: 'all', actionName: 'newaction' };
    this.selFrame = 0; this.viewDir = 0;
    this.newDoc();
  }

  newDoc() {
    this.actName = 'new.act'; this.sprName = 'new.spr';
    this.act = { spr: 'new.spr', dx: 0, dy: 0, framesPerDir: 0, actions: [], props: {} };
    this.frames = []; this.dirs = 1; this.sprDirty = true; this.origin = null;
    this.render();
  }

  async load(name) {
    put(clear(this.el), loading(`Loading ${name}…`));
    const d = name.match(/\.spr$/i) ? { act: null, sprite: (await api.sprite(name)).sprite, directionCount: 1 } : await api.act(name);
    if (d.act) {
      this.act = JSON.parse(JSON.stringify(d.act));
      delete this.act.warnings; delete this.act.sprExists;
      this.actName = name; this.sprName = d.act.spr;
    } else {
      this.actName = name.replace(/\.spr$/i, '.act'); this.sprName = name;
      this.act = { spr: name, dx: 0, dy: 0, framesPerDir: 0, actions: [], props: {} };
    }
    this.frames = (d.sprite?.frames || []).map((f) => ({ ...f, pixels: b64bytes(f.pixels) }));
    this.dirs = d.directionCount || 1;
    if (!d.act && d.sprite) this.act.actions = [{ name: 'all', frames: this.frames.map((_, i) => i) }];
    this.sprDirty = false; this.origin = name;
    this.selFrame = 0; this.viewDir = 0;
    this.render();
  }

  get fpd() { return this.act.framesPerDir || 0; }
  get directional() { return this.fpd > 0 && this.dirs > 1; }
  perDirCount() { return this.directional ? this.fpd : this.frames.length; }
  frameIndex(k, d = this.viewDir) { return this.directional ? d * this.fpd + k : k; }

  playerData() {
    return { name: this.actName, act: { ...this.act, spr: this.sprName }, sprite: { frames: this.frames }, directionCount: this.dirs };
  }

  // ----- frame operations (keep action references valid) ------------------------------
  remapRefs(fn) {
    for (const a of this.act.actions) a.frames = a.frames.map(fn).filter((v) => v != null);
  }

  appendFrames(perDir) {
    const n = perDir[0].length;
    let start;
    if (this.directional) {
      const fpd = this.fpd; const out = [];
      for (let d = 0; d < this.dirs; d++) out.push(...this.frames.slice(d * fpd, d * fpd + fpd), ...(perDir[d] || perDir[0]).map((f) => ({ ...f })));
      out.push(...this.frames.slice(this.dirs * fpd));
      this.frames = out; start = fpd; this.act.framesPerDir = fpd + n;
    } else {
      start = this.frames.length; this.frames.push(...perDir[0]);
      if (this.fpd > 0) this.act.framesPerDir += n;
    }
    this.sprDirty = true;
    return start;
  }

  deleteFrame(k) {
    if (this.directional) {
      for (let d = this.dirs - 1; d >= 0; d--) this.frames.splice(d * this.fpd + k, 1);
      this.act.framesPerDir -= 1;
    } else {
      this.frames.splice(k, 1);
      if (this.fpd > 0) this.act.framesPerDir -= 1;
    }
    this.remapRefs((v) => (v === k ? null : v > k ? v - 1 : v));
    this.sprDirty = true;
  }

  swapFrames(a, b) {
    if (b < 0 || b >= this.perDirCount()) return;
    const dirs = this.directional ? this.dirs : 1;
    for (let d = 0; d < dirs; d++) {
      const i = this.frameIndex(a, d); const j = this.frameIndex(b, d);
      [this.frames[i], this.frames[j]] = [this.frames[j], this.frames[i]];
    }
    this.remapRefs((v) => (v === a ? b : v === b ? a : v));
    this.sprDirty = true;
  }

  duplicateFrame(k) {
    const dirs = this.directional ? this.dirs : 1;
    const per = [];
    for (let d = 0; d < dirs; d++) {
      const f = this.frames[this.frameIndex(k, d)];
      per.push([{ ...f, pixels: f.pixels.slice(), _built: undefined }]);
    }
    return this.appendFrames(per);
  }

  // ----- import --------------------------------------------------------------------
  async importFiles(files) {
    const o = this.importOpts;
    const opts = { ...o, keyColor: o.magenta ? 0xF81F : null };
    let images = [];
    for (const f of files) {
      const img = await fileToImageData(f);
      images.push(...(o.strip > 0 ? sliceStrip(img, o.strip) : [img]));
    }
    if (!images.length) return;
    const ref = this.frames[this.frameIndex(Math.min(this.selFrame, this.perDirCount() - 1), 0)];
    const toFrame = (img) => {
      const q = quantizeImage(img, opts);
      let ax; let ay;
      if (o.anchor === 'centre') { ax = q.w >> 1; ay = q.h >> 1; }
      else if (o.anchor === 'copy' && ref) { ax = ref.ax; ay = ref.ay; }
      else { ax = q.w >> 1; ay = q.h - 1; }
      return { w: q.w, h: q.h, ax, ay, palette: q.palette, pixels: q.pixels, colors: q.colors, ownPalette: true };
    };
    const dirs = this.directional ? this.dirs : 1;
    let perDir;
    if (o.mode === 'split' && dirs > 1) {
      if (images.length % dirs) { toast(`${images.length} images can't be split evenly over ${dirs} directions`, 'error'); return; }
      const n = images.length / dirs;
      perDir = Array.from({ length: dirs }, (_, d) => images.slice(d * n, d * n + n).map(toFrame));
    } else {
      const fr = images.map(toFrame);
      perDir = Array.from({ length: dirs }, () => fr);
    }
    const start = this.appendFrames(perDir);
    const n = perDir[0].length;
    if (o.actionName) {
      let name = o.actionName; let k = 2;
      while (this.act.actions.some((a) => a.name === name)) name = `${o.actionName}${k++}`;
      this.act.actions.push({ name, frames: Array.from({ length: n }, (_, i) => start + i) });
    }
    this.selFrame = start;
    toast(`Imported ${n} frame(s)${dirs > 1 ? ` × ${dirs} directions` : ''}`, 'ok');
    this.render();
  }

  // ----- save ----------------------------------------------------------------------
  sprPayload() {
    return {
      frames: this.frames.map((f) => ({ w: f.w, h: f.h, ax: f.ax, ay: f.ay, palette: f.palette, pixels: bytesToB64(f.pixels) })),
    };
  }

  actPayload() { return { ...this.act, spr: this.sprName }; }

  // ----- UI ------------------------------------------------------------------------
  render() {
    const el = clear(this.el);
    const A = this.act;
    const num = (val, on, attrs = {}) => {
      const i = h('input', { type: 'number', value: val, style: { width: '6em' }, ...attrs });
      i.addEventListener('change', () => on(+i.value));
      return i;
    };
    const txt = (val, on, attrs = {}) => {
      const i = h('input', { type: 'text', value: val, ...attrs });
      i.addEventListener('change', () => on(i.value.trim()));
      return i;
    };

    // header
    const header = h('div', { class: 'panel' },
      h('h3', {}, 'Files'),
      h('div', { class: 'toolbar' },
        button('New', () => this.newDoc()),
        h('label', {}, 'Load ', this.loadPicker()),
        this.origin ? h('span', { class: 'muted' }, `loaded from ${this.origin}`) : null),
      kv([
        ['Act file name', txt(this.actName, (v) => { this.actName = v; })],
        ['Sprite file name', h('span', {}, txt(this.sprName, (v) => { this.sprName = v; this.sprDirty = true; }),
          h('span', { class: 'muted small' }, this.sprDirty ? ' (modified — save the sprite too)' : ' (unchanged)'))],
        ['Act offset dx, dy', h('span', {}, num(A.dx, (v) => { A.dx = v; this.refreshPlayer(); }), ' ', num(A.dy, (v) => { A.dy = v; this.refreshPlayer(); }))],
        ['Frames per direction', h('span', {}, num(A.framesPerDir, (v) => { A.framesPerDir = v; this.render(); }), ' ',
          h('span', { class: 'muted small' }, '0 = no directions; otherwise frame = step + direction × this')) ],
        ['Directions', num(this.dirs, (v) => { this.dirs = Math.max(1, Math.min(8, v)); this.render(); }, { min: 1, max: 8 })],
        ['Sprite frames', `${this.frames.length} total`],
      ]),
      h('div', { class: 'toolbar' },
        button('💾 Save act to workspace', () => this.saveAct()),
        button('💾 Save sprite to workspace', () => this.saveSpr()),
        button('💾 Save both', async () => { await this.saveSpr(); await this.saveAct(); }),
        button('⬇ Download act', async () => download(await api.encode({ name: this.actName, act: this.actPayload() }), this.actName)),
        button('⬇ Download spr', async () => download(await api.encode({ name: this.sprName, spr: this.sprPayload() }), this.sprName))));

    // actions
    const actions = h('div', { class: 'panel' }, h('h3', {}, 'Actions'),
      h('p', { class: 'muted small' }, 'Frame numbers are steps within one direction (0 … frames per direction − 1). The engine plays step (counter mod length).'),
      h('table', { class: 'grid actions' },
        h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Frame sequence'), h('th', {}, '')),
        A.actions.map((a, i) => {
          const seq = h('input', { type: 'text', value: a.frames.join(' '), class: 'mono', style: { width: '100%' } });
          seq.addEventListener('change', () => { a.frames = seq.value.split(/[\s,]+/).filter(Boolean).map(Number).filter((n) => Number.isFinite(n)); this.refreshPlayer(); });
          return h('tr', {},
            h('td', {}, txt(a.name, (v) => { a.name = v.replace(/\s+/g, ''); this.refreshPlayer(); }, { size: 10 })),
            h('td', { style: { width: '100%' } }, seq),
            h('td', { class: 'nowrap' },
              button('▶', () => { this.player.action = i; this.player.counter = 0; this.player.build(); this.player.layout(); this.player.draw(); }, { class: 'tiny', title: 'Preview' }),
              button('+sel', () => { a.frames.push(this.selFrame); this.render(); }, { class: 'tiny', title: 'Append the selected frame' }),
              button('↑', () => { if (i) { [A.actions[i - 1], A.actions[i]] = [A.actions[i], A.actions[i - 1]]; this.render(); } }, { class: 'tiny' }),
              button('✕', () => { A.actions.splice(i, 1); this.render(); }, { class: 'tiny danger' })));
        })),
      h('div', { class: 'toolbar' },
        button('+ Add action', () => { A.actions.push({ name: `action${A.actions.length + 1}`, frames: [this.selFrame] }); this.render(); })),
      h('details', {}, h('summary', {}, `Properties (@…) — ${Object.keys(A.props).length}`), this.propsEditor()));

    // frames
    const fpanel = h('div', { class: 'panel' }, h('h3', {}, 'Sprite frames'), this.framesPanel());

    // import
    const ipanel = h('div', { class: 'panel' }, h('h3', {}, 'Import new frames from PNG'), this.importPanel());

    this.playerHost = h('div', { class: 'panel' }, h('h3', {}, 'Preview'));
    this.player?.destroy();
    this.player = null;
    if (this.frames.length && A.actions.length) {
      this.player = new AnimationPlayer(this.playerData(), { zoom: 3 });
      this.playerHost.append(this.player.root);
    } else this.playerHost.append(message('Add frames and at least one action to preview.'));

    el.append(h('div', { class: 'editorgrid' }, h('div', {}, header, actions, ipanel), h('div', {}, this.playerHost, fpanel)));
  }

  refreshPlayer() { if (this.player) this.player.update(this.playerData()); else this.render(); }

  loadPicker() {
    const sel = h('select', {}, h('option', { value: '' }, '— act or spr —'));
    api.files().then((rows) => {
      rows.filter((r) => r.ext === 'act').forEach((r) => sel.append(h('option', { value: r.name }, r.name)));
      sel.append(h('option', { disabled: true }, '──── sprites only ────'));
      rows.filter((r) => r.ext === 'spr').forEach((r) => sel.append(h('option', { value: r.name }, r.name)));
    });
    sel.addEventListener('change', () => sel.value && this.load(sel.value));
    return sel;
  }

  propsEditor() {
    const ta = h('textarea', { rows: 8, class: 'mono', style: { width: '100%' } },
      Object.entries(this.act.props).map(([k, v]) => `${k} ${v.join(' ')}`).join('\n'));
    ta.addEventListener('change', () => {
      const p = {};
      ta.value.split('\n').forEach((l) => { const t = l.trim().replace(/^@/, '').split(/\s+/); if (t[0]) p[t[0]] = t.slice(1).map(Number).filter(Number.isFinite); });
      this.act.props = p;
    });
    return h('div', {}, h('div', { class: 'muted small' }, 'One per line: name values… (written as @name)'), ta);
  }

  framesPanel() {
    const n = this.perDirCount();
    const wrap = h('div');
    const dirSel = this.directional ? h('label', {}, 'Direction ', select(Array.from({ length: this.dirs }, (_, d) => [d, `${d} ${DIR_NAMES[d]}`]), this.viewDir,
      (v) => { this.viewDir = +v; this.render(); })) : null;
    const gallery = h('div', { class: 'frames' });
    for (let k = 0; k < n; k++) {
      const f = this.frames[this.frameIndex(k)];
      if (!f) continue;
      const b = buildFrame(f);
      const c = makeCanvas(b.w + 2, b.h + 2);
      const cx = c.getContext('2d');
      cx.fillStyle = '#6a6a6a'; cx.fillRect(0, 0, c.width, c.height);
      if (b.shadow) cx.drawImage(b.shadow, 1, 1);
      cx.drawImage(b.solid, 1, 1);
      crosshair(cx, f.ax + 1, f.ay + 1, '#ff3b3b', 2);
      c.classList.add('pixelated');
      c.style.width = `${Math.min(c.width * 2, 140)}px`;
      gallery.append(h('div', { class: `card ${k === this.selFrame ? 'active' : ''}`, onclick: () => { this.selFrame = k; this.render(); } }, c, h('div', {}, `#${k}`)));
    }
    const sel = this.frames[this.frameIndex(Math.min(this.selFrame, Math.max(0, n - 1)))];
    let detail = null;
    if (sel) {
      let allDirs = true;
      const setAnchor = (ax, ay) => {
        const dirs = this.directional && allDirs ? this.dirs : 1;
        for (let d = 0; d < dirs; d++) {
          const f = this.frames[this.frameIndex(this.selFrame, this.directional && allDirs ? d : this.viewDir)];
          if (f) { f.ax = ax; f.ay = ay; }
        }
        this.sprDirty = true;
        this.render();
      };
      const big = makeCanvas(sel.w + 16, sel.h + 16);
      const bx = big.getContext('2d');
      bx.fillStyle = '#6a6a6a'; bx.fillRect(0, 0, big.width, big.height);
      const bb = buildFrame(sel);
      if (bb.shadow) bx.drawImage(bb.shadow, 8, 8);
      bx.drawImage(bb.solid, 8, 8);
      crosshair(bx, sel.ax + 8, sel.ay + 8, '#ff3b3b', 6);
      big.classList.add('pixelated');
      const scale = Math.max(1, Math.min(6, Math.floor(260 / Math.max(big.width, big.height))));
      big.style.width = `${big.width * scale}px`;
      big.title = 'Click to place the anchor (centre of mass)';
      big.addEventListener('click', (e) => {
        const r = big.getBoundingClientRect();
        setAnchor(Math.floor((e.clientX - r.left) / r.width * big.width) - 8, Math.floor((e.clientY - r.top) / r.height * big.height) - 8);
      });
      const axIn = h('input', { type: 'number', value: sel.ax, style: { width: '5em' } });
      const ayIn = h('input', { type: 'number', value: sel.ay, style: { width: '5em' } });
      const apply = () => setAnchor(+axIn.value, +ayIn.value);
      axIn.addEventListener('change', apply); ayIn.addEventListener('change', apply);
      detail = h('div', { class: 'framedetail' }, big,
        h('div', {},
          kv([['Frame', `#${this.selFrame}${this.directional ? ` (spr index ${this.frameIndex(this.selFrame)})` : ''}`], ['Size', `${sel.w}×${sel.h}`],
            ['Anchor', h('span', {}, axIn, ' ', ayIn)], ['Colours', sel.colors ?? '?']]),
          this.directional ? checkbox('Anchor edits apply to all directions', allDirs, (v) => { allDirs = v; }) : null,
          h('div', { class: 'toolbar' },
            button('←', () => setAnchor(sel.ax + 1, sel.ay), { title: 'Move sprite left (anchor +1)' }),
            button('→', () => setAnchor(sel.ax - 1, sel.ay)),
            button('↑', () => setAnchor(sel.ax, sel.ay + 1)),
            button('↓', () => setAnchor(sel.ax, sel.ay - 1))),
          h('div', { class: 'toolbar' },
            button('◀ Move', () => { this.swapFrames(this.selFrame, this.selFrame - 1); this.selFrame--; this.render(); }, { disabled: this.selFrame === 0 }),
            button('Move ▶', () => { this.swapFrames(this.selFrame, this.selFrame + 1); this.selFrame++; this.render(); }, { disabled: this.selFrame >= n - 1 }),
            button('Duplicate', () => { this.selFrame = this.duplicateFrame(this.selFrame); this.render(); }),
            button('Delete', () => {
              if (!confirm(`Delete frame #${this.selFrame}${this.directional ? ' in every direction' : ''}? Action references are updated.`)) return;
              this.deleteFrame(this.selFrame); this.selFrame = Math.max(0, this.selFrame - 1); this.render();
            }, { class: 'danger' }),
            button('Export PNG', () => {
              const img = frameToImageData(sel, sel.pixels, RGB565_RGBA);
              const c = makeCanvas(sel.w, sel.h); c.getContext('2d').putImageData(img, 0, 0);
              c.toBlob((b) => download(b, `${this.sprName.replace(/\.spr$/i, '')}_${this.frameIndex(this.selFrame)}.png`));
            })),
          paletteCanvas(sel.palette, Math.max(2, sel.colors || 256), 8)));
    }
    wrap.append(h('div', { class: 'toolbar' }, dirSel, h('span', { class: 'muted small' }, `${n} frame(s) per direction`)), ...[detail, gallery].filter(Boolean));
    return wrap;
  }

  importPanel() {
    const o = this.importOpts;
    const files = h('input', { type: 'file', accept: 'image/png,image/*', multiple: true });
    const dirs = this.directional ? this.dirs : 1;
    return h('div', {},
      h('p', { class: 'muted small' },
        'Opaque pixels become palette colours (RGB565, max 254 per frame), dark half-transparent pixels become the engine shadow (index 1), the rest is transparent. ',
        dirs > 1 ? `This sheet has ${dirs} directions: new frames are added to every direction.` : ''),
      kv([
        ['Images', files],
        ['Split strips', h('span', {}, h('input', { type: 'number', value: o.strip, min: 0, style: { width: '6em' }, onchange: (e) => { o.strip = +e.target.value; } }), ' px frame width (0 = one frame per file)')],
        dirs > 1 ? ['Directions', select([['all', 'same images for every direction'], ['split', `split images evenly: first 1/${dirs} → ${DIR_NAMES[0]}, …`]], o.mode, (v) => { o.mode = v; })] : null,
        ['Anchor', select([['bottom', 'bottom centre'], ['centre', 'centre'], ['copy', 'copy from selected frame']], o.anchor, (v) => { o.anchor = v; })],
        ['Shadow', h('span', {}, 'alpha ≥ ', h('input', { type: 'number', value: o.alphaShadow, style: { width: '4em' }, onchange: (e) => { o.alphaShadow = +e.target.value; } }),
          ' and brightness ≤ ', h('input', { type: 'number', value: o.shadowMaxLuma, style: { width: '4em' }, onchange: (e) => { o.shadowMaxLuma = +e.target.value; } }))],
        ['Opaque from alpha', h('input', { type: 'number', value: o.alphaSolid, style: { width: '4em' }, onchange: (e) => { o.alphaSolid = +e.target.value; } })],
        ['Colour key', checkbox('magenta (#FF00FF) is transparent', o.magenta, (v) => { o.magenta = v; })],
        ['New action', h('span', {}, h('input', { type: 'text', value: o.actionName, size: 12, onchange: (e) => { o.actionName = e.target.value.trim(); } }), ' (empty = only add frames)')],
      ]),
      button('Import', () => { if (files.files.length) this.importFiles([...files.files]); else toast('Choose image files first', 'warn'); }));
  }

  async saveAct() {
    if (!this.act.actions.length) { toast('An act needs at least one action', 'warn'); return; }
    const empty = this.act.actions.filter((a) => !a.frames.length);
    if (empty.length) { toast(`Actions without frames: ${empty.map((a) => a.name).join(', ')}`, 'warn'); return; }
    try { afterSave(await saveWithConfirm({ name: this.actName, act: this.actPayload() })); } catch (e) { toast(String(e), 'error'); }
  }

  async saveSpr() {
    if (!this.frames.length) { toast('No frames to save', 'warn'); return; }
    try { afterSave(await saveWithConfirm({ name: this.sprName, spr: this.sprPayload() })); this.sprDirty = false; } catch (e) { toast(String(e), 'error'); }
  }
}

registerEditor({
  id: 'act', title: 'Animation & sprite editor',
  mount(el, app) { this.ed = new ActEditor(el, app); },
  open(name) { if (name) this.ed.load(name); },
});

// ------------------------------------------------------------------------- map editor
registerEditor({
  id: 'map', title: 'Map editor',
  mount(el, app) {
    this.ed = new MapEditor(el, app, { onSaved: afterSave });
    on('archive-changed', markLibraryStale);
    on('mode-changed', () => { resetLibrary(); if (this.ed.confirmDiscard()) this.ed.newDoc(40, 30); else this.ed.build(); });
  },
  open(name) { if (name && this.ed.confirmDiscard()) this.ed.load(name); },
});

// ------------------------------------------------------------------------- text editor
registerEditor({
  id: 'text', title: 'Text editor',
  mount(el) {
    const nameIn = h('input', { type: 'text', value: 'new.txt', size: 20 });
    const ta = h('textarea', { class: 'mono texteditor', spellcheck: false });
    const pick = h('select', {}, h('option', { value: '' }, '— open a text file —'));
    const fill = () => api.files().then((rows) => {
      put(clear(pick), h('option', { value: '' }, '— open a text file —'));
      rows.filter((r) => r.viewer === 'text' || r.ext === 'act').forEach((r) => pick.append(h('option', { value: r.name }, r.name)));
    });
    fill();
    on('archive-changed', fill);
    let encoding = null; // of the loaded file, so saving writes it back the same way (Johab item00.txt)
    const load = async (name) => {
      const v = await api.view(name);
      ta.value = v.text ?? '';
      encoding = v.encoding ?? null;
      nameIn.value = name;
    };
    pick.addEventListener('change', () => pick.value && load(pick.value));
    el.append(
      h('div', { class: 'toolbar' }, pick, h('label', {}, 'Save as ', nameIn),
        button('💾 Save to workspace', async () => {
          try { afterSave(await saveWithConfirm({ name: nameIn.value, text: ta.value, encoding })); } catch (e) { toast(String(e), 'error'); }
        }),
        button('⬇ Download', async () => download(await api.encode({ name: nameIn.value, text: ta.value, encoding }), nameIn.value))),
      h('p', { class: 'muted small' }, 'Line endings are written as CRLF like the original files. Saving scene.txt or script-e.txt to the workspace makes every view use the edited copy.'),
      ta);
    this.load = load;
  },
  open(name) { if (name) this.load(name); },
});

// ------------------------------------------------------------------------- tab
registerTab({
  id: 'editor',
  title: 'Editor',
  order: 30,
  mount(el, app) {
    this.app = app;
    this.mounted = {};
    this.nav = h('nav', { class: 'subnav horizontal' },
      EDITORS.map((e) => h('button', { type: 'button', dataset: { id: e.id }, onclick: () => this.show(e.id) }, e.title)));
    this.body = h('div', { class: 'tabbody' });
    el.append(this.nav, this.body);
    this.show(EDITORS[0].id);
  },
  show(id, name) {
    this.nav.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.id === id));
    const ed = EDITORS.find((e) => e.id === id);
    for (const [k, v] of Object.entries(this.mounted)) v.style.display = k === id ? '' : 'none';
    if (!this.mounted[id]) {
      const el = h('div', { class: 'section' });
      this.mounted[id] = el;
      this.body.append(el);
      ed.mount(el, this.app);
    }
    ed.open?.(name);
  },
  activate(args) { if (args?.editor) this.show(args.editor, args.name); },
});
