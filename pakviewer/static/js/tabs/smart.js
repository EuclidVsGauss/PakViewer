// Tab 2: smart browser — files linked together the way the game uses them.
// Each section is a small module in SECTIONS; add one to extend this tab.
import { api, cached } from '../core/api.js';
import { registerTab, on } from '../core/registry.js';
import { h, clear, put, button, checkbox, select, filterList, kv, loading, message, fmtTime } from '../core/ui.js';
import { AnimationPlayer, DIR_NAMES, DIR_SOUTH } from '../lib/player.js';
import { MapView } from '../lib/mapview.js';
import { AudioPlayer } from '../viewers/audio.js';
import { MoviePlayer } from '../viewers/movie.js';
import { frameGallery } from '../viewers/sprite.js';
import { renderSave } from '../viewers/save.js';
import { ROLE_LABELS } from '../lib/userflags.js';
import { exportAlignedSheet } from '../lib/sheetexport.js';

export const loadAct = (name) => cached(`act:${name.toLowerCase()}`, () => api.act(name));

// ------------------------------------------------------------------------- sections
const SECTIONS = [];
// s.after: id of the section to insert after (default: append)
export function registerSmartSection(s) {
  const i = s.after ? SECTIONS.findIndex((x) => x.id === s.after) : -1;
  if (i >= 0) SECTIONS.splice(i + 1, 0, s); else SECTIONS.push(s);
}

function twoPane(el) {
  const side = h('aside', { class: 'sidebar' });
  const main = h('div', { class: 'viewpane' }, message('Pick an entry on the left.'));
  el.append(h('div', { class: 'split' }, side, main));
  return { side, main };
}

registerSmartSection({
  id: 'acts', title: 'Animations',
  async mount(el, app) {
    const { side, main } = twoPane(el);
    const fl = filterList({ placeholder: 'Filter acts, sprites, actions…', onpick: (r) => show(r.key) });
    const only = h('div', { class: 'chips' });
    side.append(only, fl);
    const acts = await api.acts();
    const byName = Object.fromEntries(acts.map((a) => [a.name.toLowerCase(), a]));
    // Groups come from how scene.txt / script-e.txt place each act: the UserFlag side and kind of
    // user/talker/user0 lines, box/box0 (chests), door/switch/button/movetile/anibg/cloud (objects).
    let group = 'all';
    const count = (r) => acts.filter((a) => a.roles.includes(r)).length;
    const groups = ['all', 'characters', 'enemies', 'npcs', 'chests', 'objects', 'effects', 'unplaced'];
    const setRows = () => fl.setRows(acts.filter((a) => group === 'all' || a.roles.includes(group)).map((a) => ({
      key: a.name, search: `${a.spr} ${a.actions.join(' ')} ${a.roles.join(' ')}`,
      sub: `${a.roles.filter((r) => r !== 'unplaced').join('/')}${a.sprExists ? '' : ' · spr ✗'}`,
    })));
    groups.forEach((g) => only.append(h('button', { class: `chip ${g === 'all' ? 'active' : ''}`, title: ROLE_LABELS[g] || 'every act',
      onclick: (e) => { group = g; only.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === e.currentTarget)); setRows(); } },
    `${g} ${g === 'all' ? acts.length : count(g)}`)));
    setRows();
    let player = null;
    async function show(name, opts = {}) {
      fl.setActive(name);
      player?.destroy();
      put(clear(main), loading());
      const data = await loadAct(name);
      if (!data.sprite) { put(clear(main), message(`${name}: sprite sheet ${data.act.spr} is missing`, 'warn')); return; }
      player = new AnimationPlayer(data, { zoom: 3, action: opts.action });
      const props = Object.entries(data.act.props);
      const info = byName[name.toLowerCase()];
      put(clear(main), 
        h('div', { class: 'viewhead' }, h('h2', {}, name), h('span', { class: 'muted' },
          `${data.act.actions.length} actions · ${data.sprite.frames.length} frames · ${data.directionCount} direction(s) × ${data.act.framesPerDir || data.sprite.frames.length}`),
        h('span', { class: 'spacer' }),
        button('Raw act', () => app.openFile(name)), button(`Raw ${data.act.spr}`, () => app.openFile(data.act.spr)),
        button('Edit a copy', () => app.openEditor('act', name))),
        info ? h('div', { class: 'links' }, info.roles.map((r) => h('span', { class: `badge role-${r}`, title: ROLE_LABELS[r] }, r)), ' ',
          info.uses ? h('span', { class: 'muted small' }, `placed ${info.uses}× in scene.txt / script-e.txt`) : null) : null,
        player.root,
        props.length ? h('details', {}, h('summary', {}, `Properties (${props.length})`),
          kv(props.map(([k, v]) => ['@' + k, v.join(' ')]))) : null);
    }
    this.show = show;
  },
  open(name, opts) { this.show?.(name, opts); },
});

registerSmartSection({
  id: 'sprites', title: 'Sprite sheets',
  async mount(el, app) {
    const { side, main } = twoPane(el);
    const fl = filterList({ placeholder: 'Filter sprites…', onpick: (r) => show(r.key) });
    side.append(fl);
    const [files, acts] = await Promise.all([api.files(), api.acts()]);
    const users = {};
    acts.forEach((a) => { (users[a.spr.toLowerCase()] ||= []).push(a.name); });
    fl.setRows(files.filter((f) => f.ext === 'spr').map((f) => ({ key: f.name, sub: `${(users[f.name.toLowerCase()] || []).length} act(s)` })));
    async function show(name) {
      fl.setActive(name);
      put(clear(main), loading());
      const s = (await api.sprite(name)).sprite;
      const using = users[name.toLowerCase()] || [];
      let layout = null; let actData = null;
      if (using.length) {
        actData = await loadAct(using[0]).catch(() => null);
        if (actData && actData.act.framesPerDir > 0 && actData.directionCount > 1) layout = actData;
      }
      const body = h('div');
      const render = (byDir) => {
        clear(body);
        if (byDir && layout) {
          const fpd = layout.act.framesPerDir;
          for (let d = 0; d < layout.directionCount; d++) {
            body.append(h('h3', {}, `Direction ${d} (${DIR_NAMES[d]}) — frames ${d * fpd}…${d * fpd + fpd - 1}`),
              frameGallery(s.frames.slice(d * fpd, d * fpd + fpd), { labels: (i) => `#${d * fpd + i}` }));
          }
        } else body.append(frameGallery(s.frames));
      };
      put(clear(main), 
        h('div', { class: 'viewhead' }, h('h2', {}, name), h('span', { class: 'muted' }, `${s.frameCount} frames`), h('span', { class: 'spacer' }),
          button('Raw view', () => app.openFile(name))),
        h('div', { class: 'links' }, using.length ? ['Animated by: ', using.map((a) => h('span', {}, button(a, () => app.openSmart('acts', a), { class: 'tiny' }), ' '))] : 'Not used by any act.'),
        exportAlignedSheet(name, s.frames, actData ? { fpd: actData.act.framesPerDir, dirs: actData.directionCount, actions: actData.act.actions, actName: actData.name } : null),
        layout ? checkbox(`Group by direction (${layout.directionCount} × ${layout.act.framesPerDir}, from ${layout.name})`, true, (v) => render(v)) : null,
        body);
      render(true);
    }
    this.show = show;
  },
  open(name) { this.show?.(name); },
});

// Resolve scene drawables into objects with loaded act data.
async function loadSceneObjects(objs, { dirMode = 'south' } = {}) {
  const acts = [...new Set(objs.filter((o) => o.act && o.actExists).map((o) => o.act))];
  const loaded = {};
  await Promise.all(acts.map(async (a) => { try { loaded[a.toLowerCase()] = await loadAct(a); } catch (_) { /* missing */ } }));
  let seed = 1;
  return objs.map((o) => {
    const data = o.act ? loaded[o.act.toLowerCase()] : null;
    const out = { ...o, data: data?.sprite ? data : null };
    if (out.data && !out.data.act.actions.some((a) => a.name === o.action)) out.action = out.data.act.actions[0]?.name;
    if (o.kind === 'unit') {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      out.dir = dirMode === 'random' ? (seed % 9) % 8 : dirMode === 'south' ? DIR_SOUTH : +dirMode;
      out.phase = seed % 32;
    }
    return out;
  });
}

registerSmartSection({
  id: 'maps', title: 'Maps',
  async mount(el, app) {
    const { side, main } = twoPane(el);
    const fl = filterList({ placeholder: 'Filter maps…', onpick: (r) => show(r.key) });
    side.append(fl);
    const maps = await api.maps();
    fl.setRows(maps.map((m) => ({ key: m.name, sub: m.scenes.length ? `${m.scenes.length} scene(s)` : '', search: m.scenes.join(' ') })));
    async function show(name) {
      fl.setActive(name);
      put(clear(main), loading());
      const m = (await api.map(name)).map;
      const mv = new MapView(m, { title: name });
      put(clear(main), 
        h('div', { class: 'viewhead' }, h('h2', {}, name), h('span', { class: 'spacer' }),
          m.scenes.length ? h('label', {}, 'Open scene ', select([['', '—'], ...m.scenes.map((s) => [s, '#' + s])], '', (v) => v && app.openSmart('scenes', v))) : h('span', { class: 'muted' }, 'no scenes'),
          button('Raw view', () => app.openFile(name)), button('Edit a copy', () => app.openEditor('map', name))),
        mv.root);
    }
    this.show = show;
  },
  open(name) { this.show?.(name); },
});

registerSmartSection({
  id: 'scenes', title: 'Scenes',
  async mount(el, app) {
    const { side, main } = twoPane(el);
    const fl = filterList({ placeholder: 'Filter scenes or maps…', onpick: (r) => show(r.key) });
    side.append(fl);
    const scenes = await api.scenes();
    fl.setRows(scenes.map((s) => ({ key: s.name, sub: s.meta.map || '', search: s.meta.map || '' })));
    const opts = { all: false, flags: '', town: 'auto', dir: 'south', animate: false };
    let mv = null;
    async function show(name) {
      fl.setActive(name);
      put(clear(main), loading(`Composing scene #${name}…`));
      const sc = await api.scene(name, opts);
      if (!sc.mapExists) { put(clear(main), message(`Map ${sc.meta.map} not found`, 'warn')); return; }
      const [m, objs] = await Promise.all([api.map(sc.meta.map).then((r) => r.map), loadSceneObjects(sc.objects, { dirMode: opts.dir })]);
      if (opts.marker) {
        const { x, y, label } = opts.marker;
        objs.push({ kind: 'marker', cmd: 'save point', label, text: label, line: '-', cond: [], live: true,
          px: (x + 1) * 16, py: (y + 1) * 16 });
      }
      mv = new MapView(m, {
        title: name, objects: objs,
        onpick: (o, box) => {
          if (o.act) box.append(button('Animate this act', () => app.openSmart('acts', o.act, { action: o.action })));
          if (o.target) box.append(button(`Go to #${o.target}`, () => show(o.target)));
        },
      });
      const flagsIn = h('input', { type: 'text', value: opts.flags, placeholder: 'e.g. 11=1,203', size: 18, title: 'Game flags (comma separated, N or N=V). Unset flags are 0.' });
      flagsIn.addEventListener('change', () => { opts.flags = flagsIn.value; show(name); });
      const units = objs.filter((o) => o.kind === 'unit').length;
      const missing = objs.filter((o) => o.act && !o.data).map((o) => o.act);
      const cmdTable = h('table', { class: 'grid cmds' },
        h('tr', {}, h('th', {}, 'Line'), h('th', {}, 'Command'), h('th', {}, 'Condition')),
        sc.commands.map((c) => h('tr', { class: c.live ? '' : 'inactive' }, h('td', {}, c.line), h('td', { class: 'mono' }, c.text), h('td', {}, c.cond.join(' & ')))));
      put(clear(main), 
        h('div', { class: 'viewhead' }, h('h2', {}, `#${name}`),
          h('span', { class: 'muted' }, `map ${sc.meta.map} · type ${sc.meta.type ?? '?'} · music ${sc.meta.music ?? '-'} · viewport ${sc.meta.viewport ?? '-'} · magic ${sc.meta.magic ?? '-'}`),
          h('span', { class: 'spacer' }),
          sc.meta.music != null ? button(`♪ track${String(sc.meta.music).padStart(2, '0')}`, () => app.openSmart('music', `track${String(sc.meta.music).padStart(2, '0')}.pcm`)) : null,
          button('Map only', () => app.openSmart('maps', sc.meta.map)),
          button('scene.txt', () => app.openFile('scene.txt'))),
        h('div', { class: 'toolbar' },
          checkbox('Show every if/elseif branch', opts.all, (v) => { opts.all = v; show(name); }),
          h('label', {}, 'Flags ', flagsIn),
          sc.flagsUsed.length ? h('span', { class: 'muted small' }, `tested: ${sc.flagsUsed.join(', ')}`) : null,
          h('label', {}, 'Party sprites ', select([['auto', 'auto (type 1 = town)'], ['1', 'town (…t.act)'], ['0', 'battle (…b.act)']], opts.town, (v) => { opts.town = v; show(name); })),
          h('label', {}, 'Unit facing ', select([['south', 'S'], ['random', 'random (as engine)'], ...DIR_NAMES.map((d, i) => [String(i), d]).filter((_, i) => i !== DIR_SOUTH)], opts.dir, (v) => { opts.dir = v; show(name); }))),
        h('div', { class: 'muted small' }, `${units} units · ${objs.filter((o) => o.kind === 'object' || o.kind === 'anim').length} objects · ${objs.filter((o) => o.kind === 'area').length} gates/rects` +
          (missing.length ? ` · missing acts: ${[...new Set(missing)].join(', ')}` : '')),
        mv.root,
        h('details', {}, h('summary', {}, `Scene commands (${sc.commands.length})`), cmdTable));
    }
    this.show = show;
    // opts from other views: {flags: '11=1,203', marker: {x, y, label}}
    this.setOpts = (o = {}) => {
      if (o.flags != null) opts.flags = o.flags;
      opts.marker = o.marker || null;
    };
  },
  open(name, o) { this.setOpts?.(o); this.show?.(name); },
});

registerSmartSection({
  id: 'sfx', title: 'Sound effects',
  async mount(el, app) {
    const { side, main } = twoPane(el);
    const fl = filterList({ placeholder: 'Filter sounds…', onpick: (r) => show(r.key) });
    side.append(fl);
    const files = (await api.files()).filter((f) => f.ext === 'snd');
    const sfx = await api.view('sfx.txt').catch(() => null);
    const ids = {};
    (sfx?.text || '').split('\n').forEach((l) => { const p = l.trim().split(/\s+/); if (p.length >= 3 && /^\d+$/.test(p[0])) (ids[p[1].toLowerCase()] ||= []).push(p[0]); });
    fl.setRows(files.map((f) => ({ key: f.name, sub: ids[f.name.toLowerCase()] ? `sfx ${ids[f.name.toLowerCase()].join(',')}` : '' })));
    async function show(name) {
      fl.setActive(name);
      const v = await api.view(name);
      const p = new AudioPlayer(name, v.audio);
      put(clear(main), h('div', { class: 'viewhead' }, h('h2', {}, name), h('span', { class: 'muted' }, `${v.audio.rate} Hz · ${fmtTime(v.audio.duration)}`),
        h('span', { class: 'spacer' }), button('Raw view', () => app.openFile(name))),
      v.audio.refs.length ? h('div', { class: 'muted' }, v.audio.refs.join(', ')) : null, p.root);
      p.audio.play().catch(() => {});
    }
    this.show = show;
  },
  open(name) { this.show?.(name); },
});

registerSmartSection({
  id: 'music', title: 'Music',
  async mount(el, app) {
    const { side, main } = twoPane(el);
    const fl = filterList({ placeholder: 'Filter tracks…', onpick: (r) => show(r.key) });
    side.append(fl);
    const files = (await api.files()).filter((f) => f.ext === 'pcm');
    fl.setRows(files.map((f) => ({ key: f.name })));
    async function show(name) {
      fl.setActive(name);
      put(clear(main), loading('Decoding ADPCM…'));
      const v = await api.view(name);
      const p = new AudioPlayer(name, v.audio);
      put(clear(main), h('div', { class: 'viewhead' }, h('h2', {}, name), h('span', { class: 'muted' },
        `${v.audio.rate} Hz · ${v.audio.channels} ch · ${fmtTime(v.audio.duration)}`), h('span', { class: 'spacer' }), button('Raw view', () => app.openFile(name))),
      p.root,
      v.audio.refs.length ? h('div', { class: 'links' }, `Played in ${v.audio.refs.length} scene(s): `,
        v.audio.refs.map((s) => h('span', {}, button(s, () => app.openSmart('scenes', s.slice(1)), { class: 'tiny' }), ' '))) : null);
    }
    this.show = show;
  },
  open(name) { this.show?.(name); },
});

registerSmartSection({
  id: 'movies', title: 'Movies',
  async mount(el, app) {
    const { side, main } = twoPane(el);
    const fl = filterList({ placeholder: 'Filter movies…', onpick: (r) => show(r.key) });
    side.append(fl);
    const movies = await api.movies();
    fl.setRows(movies.filter((m) => m.exists).map((m) => ({ key: m.movie, sub: m.sound || '' })));
    let player = null;
    async function show(name) {
      fl.setActive(name);
      player?.pause();
      const v = await api.view(name);
      player = new MoviePlayer(name, v.movie);
      put(clear(main), h('div', { class: 'viewhead' }, h('h2', {}, name), h('span', { class: 'muted' },
        `${v.movie.frames} frames · ${v.movie.fps.toFixed(2)} fps · sound ${v.movie.sound || 'none'}`), h('span', { class: 'spacer' }),
      button('Raw view', () => app.openFile(name))), player.root);
    }
    this.show = show;
  },
  open(name) { this.show?.(name); },
});

registerSmartSection({
  id: 'saves', title: 'Save games',
  async mount(el, app) {
    const { side, main } = twoPane(el);
    const fl = filterList({ placeholder: 'Save files…', onpick: (r) => show(r.name, r.source) });
    side.append(h('p', { class: 'muted small' }, 'The engine reads hazard.sav from the game folder; the copy inside hazard.pak is an older build\'s.'), fl);
    const rows = (await api.files()).filter((f) => f.ext === 'sav');
    fl.setRows(rows.flatMap((f) => [f.source, ...f.shadowed].map((src, i) => ({
      key: `${f.name} · ${src}`, name: f.name, source: i === 0 ? undefined : src, sub: i === 0 ? 'active' : 'shadowed',
    }))));
    async function show(name, source) {
      put(clear(main), loading());
      const v = await api.view(name, source);
      const host = h('div');
      put(clear(main), h('div', { class: 'viewhead' }, h('h2', {}, name), h('span', { class: 'badge src' }, v.source),
        h('span', { class: 'spacer' }), button('Raw view', () => app.openFile(name, { source }))), host);
      renderSave(host, v, app);
    }
    this.show = show;
    if (rows.length) { fl.setActive(`${rows[0].name} · ${rows[0].source}`); show(rows[0].name); }
  },
  open(name) { this.show?.(name); },
});

// ------------------------------------------------------------------------- tab
registerTab({
  id: 'smart',
  title: 'Smart browser',
  order: 20,
  mount(el, app) {
    this.app = app;
    this.body = h('div', { class: 'tabbody' });
    this.mounted = {};
    this.nav = (() => {
      const nav = h('nav', { class: 'subnav horizontal' });
      SECTIONS.forEach((s) => nav.append(h('button', { type: 'button', dataset: { id: s.id }, onclick: () => this.show(s.id) }, s.title)));
      return nav;
    })();
    el.append(this.nav, this.body);
    on('archive-changed', () => {
      for (const s of SECTIONS) s.show = undefined;
      this.mounted = {};
      clear(this.body);
      if (this.current) this.show(this.current);
    });
    this.show(SECTIONS[0].id);
  },
  async show(id, name, opts) {
    this.current = id;
    this.nav.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.id === id));
    const s = SECTIONS.find((x) => x.id === id);
    for (const [k, v] of Object.entries(this.mounted)) v.style.display = k === id ? '' : 'none';
    if (!this.mounted[id]) {
      const el = h('div', { class: 'section' });
      this.mounted[id] = el;
      this.body.append(el);
      this.mounted[id].pending = s.mount(el, this.app);
    }
    await this.mounted[id].pending;
    if (name) s.open(name, opts);
  },
  activate(args) { if (args?.section) this.show(args.section, args.name, args.opts); },
});
