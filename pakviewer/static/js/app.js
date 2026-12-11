// App shell: top bar (pak selection), tab strip, cross-tab navigation.
import { api, clearCache, getMode, setMode } from './core/api.js';
import { getTabs, emit, on } from './core/registry.js';
import { h, clear, toast } from './core/ui.js';
import './viewers/index.js';
import './tabs/files.js';
import './tabs/raw.js';
import './tabs/smart.js';
import './tabs/bestiary.js';
import './tabs/editor.js';

const app = {
  tabs: {},
  current: null,
  select(id, args) {
    const tab = this.tabs[id];
    if (!tab) return;
    for (const [k, t] of Object.entries(this.tabs)) {
      t.el.style.display = k === id ? '' : 'none';
      t.btn.classList.toggle('active', k === id);
    }
    if (!tab.mounted) { tab.def.mount(tab.el, app); tab.mounted = true; }
    this.current = id;
    if (args) tab.def.activate?.(args);
    history.replaceState(null, '', `#${id}`);
  },
  openFile(name, opts = {}) { this.select('raw', { name, ...opts }); },
  openSmart(section, name, opts) { this.select('smart', { section, name, opts }); },
  openEditor(editor, name) { this.select('editor', { editor, name }); },
};
window.pakviewer = app; // handy from the dev console

async function renderPaks(bar) {
  const st = await api.status();
  clear(bar);
  const local = getMode() === 'local';
  bar.append(h('span', { class: 'brand' }, 'Hazard PakViewer'),
    h('button', { type: 'button', class: `modepill ${local ? 'local' : ''}`, title: 'Change in the Files tab', onclick: () => app.select('files') },
      local ? 'Files in this browser' : 'Server folder'),
    h('span', { class: 'muted small', title: st.gameDir }, local ? '' : st.gameDir));
  const box = h('span', { class: 'paks' });
  const enabled = new Set(st.enabled);
  for (const p of st.available) {
    const info = st.paks.find((x) => x.name === p);
    const input = h('input', { type: 'checkbox', checked: enabled.has(p) });
    input.addEventListener('change', async () => {
      if (input.checked) enabled.add(p); else enabled.delete(p);
      await api.setPaks(st.available.filter((x) => enabled.has(x)));
      clearCache();
      emit('archive-changed');
      renderPaks(bar);
      toast(`Paks: ${[...enabled].join(', ') || 'none'}`);
    });
    box.append(h('label', { class: 'check pak', title: info ? `${info.entries} entries` : 'disabled' }, input, p));
  }
  if (!st.available.length) box.append(h('span', { class: 'muted small' }, local ? 'No archives added yet — open the Files tab.' : 'No archives in the server folder.'));
  const ws = h('input', { type: 'checkbox', checked: st.useWorkspace });
  ws.addEventListener('change', async () => {
    await api.setPaks(null, ws.checked); clearCache(); emit('archive-changed');
  });
  box.append(h('label', { class: 'check pak ws', title: st.workspace }, ws, 'workspace'));
  bar.append(box, h('span', { class: 'muted small' }, 'Load order left → right; later sources override earlier ones.'));
}

function boot() {
  const bar = h('header', { class: 'topbar' });
  const strip = h('nav', { class: 'tabs' });
  const main = h('main');
  document.body.append(bar, strip, main);
  for (const def of getTabs()) {
    const el = h('section', { class: 'tab', style: { display: 'none' } });
    const btn = h('button', { type: 'button', onclick: () => app.select(def.id) }, def.title);
    strip.append(btn);
    main.append(el);
    app.tabs[def.id] = { def, el, btn, mounted: false };
  }
  const redraw = () => renderPaks(bar).catch((e) => toast(String(e), 'error'));
  on('mode-changed', redraw);
  on('archive-changed', redraw);
  return redraw;
}

// Without a server game folder (or without a server answering) start in browser-files mode.
async function start() {
  let st = null;
  try { st = await api.serverStatus(); } catch (_) { /* static hosting or server down */ }
  if (!st || !st.available?.length) setMode('local');
  boot()();
  const first = location.hash.slice(1);
  const empty = getMode() === 'local' && !(await api.status()).available.length;
  app.select(app.tabs[first] && !empty ? first : empty ? 'files' : 'raw');
}

start();
