// Tab 1: raw browser — every entry of the enabled paks (+ workspace), one viewer per format.
import { api } from '../core/api.js';
import { registerTab, getViewer, on } from '../core/registry.js';
import { h, clear, put, fmtSize, button, select, loading, message, toast } from '../core/ui.js';

const SMART_FOR = { act: 'acts', spr: 'sprites', tmp: 'maps', pcm: 'music', snd: 'sfx', mv: 'movies', sav: 'saves' };
const EDIT_FOR = { act: 'act', spr: 'act', tmp: 'map', txt: 'text', lst: 'text', bat: 'text' };

registerTab({
  id: 'raw',
  title: 'Raw files',
  order: 10,
  mount(el, app) {
    const list = h('div', { class: 'list' });
    const filter = h('input', { type: 'search', placeholder: 'Filter by name…', class: 'filter' });
    const extBar = h('div', { class: 'chips' });
    const srcSel = h('select');
    const pane = h('div', { class: 'viewpane' }, message('Pick a file on the left.'));
    const count = h('div', { class: 'muted small' });
    el.append(h('div', { class: 'split' },
      h('aside', { class: 'sidebar' }, filter, extBar, h('label', { class: 'small' }, 'Source ', srcSel), count, list),
      pane));

    let rows = [];
    let ext = '';
    let current = null;
    let cleanup = null;

    async function refresh() {
      const [files, st] = await Promise.all([api.files(), api.status().catch(() => null)]);
      rows = files;
      const exts = {};
      // every source that holds a file, also when a later pak overrides all of its files (hazard.pak under
      // HazardKorean.pak), in load order
      const found = new Set();
      rows.forEach((r) => { exts[r.ext] = (exts[r.ext] || 0) + 1; found.add(r.source); r.shadowed.forEach((x) => found.add(x)); });
      const order = st?.available || [];
      const rank = (x) => { const i = order.indexOf(x); return i < 0 ? order.length : i; };
      const srcs = [...found].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
      put(clear(extBar), 
        h('button', { class: ext === '' ? 'chip active' : 'chip', onclick: () => { ext = ''; refresh(); } }, `all ${rows.length}`),
        Object.entries(exts).sort((a, b) => b[1] - a[1]).map(([e, n]) =>
          h('button', { class: ext === e ? 'chip active' : 'chip', onclick: () => { ext = ext === e ? '' : e; refresh(); } }, `.${e || '∅'} ${n}`)));
      const prev = srcSel.value;
      put(clear(srcSel), h('option', { value: '' }, 'any (active version)'), srcs.map((s) => h('option', { value: s, selected: s === prev }, s)));
      draw();
    }

    function draw() {
      clear(list);
      const q = filter.value.toLowerCase();
      const src = srcSel.value;
      let n = 0;
      for (const r of rows) {
        if (ext && r.ext !== ext) continue;
        if (src && r.source !== src && !r.shadowed.includes(src)) continue;
        if (q && !r.name.toLowerCase().includes(q)) continue;
        n++;
        if (n > 4000) continue;
        // with a source picked, open that source's version of the file
        const version = src && src !== r.source ? src : undefined;
        const row = h('div', { class: `row ${current === r.name ? 'active' : ''}`, title: `${r.label} · ${r.source}${r.shadowed.length ? ` (overrides ${r.shadowed.join(', ')})` : ''}`,
          onclick: () => open(r.name, { source: version }) },
        h('span', { class: 'name' }, r.name),
        r.shadowed.length ? h('span', { class: 'badge warn', title: `overrides ${r.shadowed.join(', ')}` }, '↑') : null,
        h('span', { class: `badge src ${(version || r.source) === 'workspace' ? 'ws' : ''}` }, (version || r.source).replace('.pak', '')),
        h('span', { class: 'sub' }, fmtSize(r.size)));
        list.append(row);
      }
      count.textContent = `${n} file(s)`;
    }

    async function open(name, { source, forceHex } = {}) {
      current = name;
      draw();
      cleanup?.();
      cleanup = null;
      put(clear(pane), loading(`Loading ${name}…`));
      try {
        const view = await api.view(name, source);
        view.sourceOverride = source;
        const e = name.split('.').pop().toLowerCase();
        const head = h('div', { class: 'viewhead' },
          h('h2', {}, view.name),
          h('span', { class: 'muted' }, `${view.label} · ${fmtSize(view.size)}${view.compressed ? ` (LZSS, ${fmtSize(view.csize)} packed)` : ' (stored)'}`),
          view.sources.length > 1 ? h('label', {}, ' Version ', select(view.sources.map((s, i) => [s, `${s}${i === view.sources.length - 1 ? ' (active)' : ''}`]),
            source || view.source, (v) => open(name, { source: v === view.sources[view.sources.length - 1] ? undefined : v }))) : h('span', { class: 'badge src' }, view.source),
          h('span', { class: 'spacer' }),
          button(forceHex ? 'Parsed view' : 'Hex view', () => open(name, { source, forceHex: !forceHex })),
          button('Download', () => api.download(name, source).catch((e) => toast(String(e), 'error'))),
          SMART_FOR[e] ? button('Open in Smart browser', () => app.openSmart(SMART_FOR[e], name)) : null,
          EDIT_FOR[e] ? button('Edit a copy', () => app.openEditor(EDIT_FOR[e], name)) : null);
        const body = h('div', { class: 'viewbody' });
        put(clear(pane), head, view.error ? message(`Parser error, showing hex: ${view.error}`, 'warn') : null, body);
        const viewer = getViewer(forceHex ? 'hex' : view.viewer);
        cleanup = viewer.render(body, view, app) || null;
      } catch (err) {
        put(clear(pane), message(String(err), 'error'));
      }
    }

    filter.addEventListener('input', draw);
    srcSel.addEventListener('change', draw);
    on('archive-changed', refresh);
    refresh();
    this.open = open;
  },
  activate(args) { if (args?.name) this.open(args.name, args); },
});
