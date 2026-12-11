// Tab 0: Files — choose where the data comes from.
//   Server folder: the --game-dir the Flask server was started with.
//   This browser:  files dropped or picked here. They are read in the page with Blob.slice
//                  (local/backend.js) and never uploaded; they are forgotten on reload.
import { api, clearCache, getMode, local, setMode } from '../core/api.js';
import { registerTab, emit, on } from '../core/registry.js';
import { h, clear, put, button, fmtSize, message, toast } from '../core/ui.js';
import { ENGINE_ORDER, engineSort } from '../local/archive.js';

const GAME_FILES = ['visual.pak', 'hazard.pak', 'music.pak', 'hpatch.001', 'hpatch.002', 'hazard.sav'];
const FILTERS = [
  ['game', `Only the game files: ${GAME_FILES.join(', ')}`, (n) => GAME_FILES.includes(n.toLowerCase())],
  ['archives', 'Any archive or save: *.pak, *.sav, hpatch.*', (n) => /\.(pak|sav)$/i.test(n) || /^hpatch\./i.test(n)],
  ['all', 'Every file (loose files override archive entries, like files next to the game)', () => true],
];

// Walk dropped items (files and folders) into [{name, path, blob}]
async function fromDataTransfer(dt) {
  const out = [];
  const entries = [...dt.items].map((it) => it.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files].map((f) => ({ name: f.name, path: f.name, blob: f }));
  const fileOf = (e) => new Promise((res, rej) => e.file(res, rej));
  const readAll = (dir) => new Promise((res, rej) => {
    const r = dir.createReader(); const acc = [];
    const next = () => r.readEntries((batch) => { if (!batch.length) res(acc); else { acc.push(...batch); next(); } }, rej);
    next();
  });
  async function walk(e, depth) {
    if (e.isFile) { const f = await fileOf(e); out.push({ name: f.name, path: e.fullPath.replace(/^\//, ''), blob: f }); } else if (e.isDirectory && depth < 8) for (const c of await readAll(e)) await walk(c, depth + 1);
  }
  for (const e of entries) await walk(e, 0);
  return out;
}

registerTab({
  id: 'files',
  title: 'Files',
  order: 5,
  mount(el, app) {
    this.app = app;
    let filter = 'game';
    let serverSt = null;
    const body = h('div', { class: 'filestab' });
    el.append(body);
    const lastAdd = h('div');

    const switchMode = (m) => {
      if (m === getMode()) return;
      setMode(m);
      clearCache();
      emit('mode-changed');
      emit('archive-changed');
      render();
    };

    async function addItems(items) {
      const ok = FILTERS.find((f) => f[0] === filter)[2];
      const keep = items.filter((it) => !it.name.startsWith('.') && ok(it.name));
      const skipped = items.length - keep.length;
      if (!keep.length) {
        put(clear(lastAdd), message(`None of the ${items.length} file(s) matched the filter. Pick a wider filter above.`, 'warn'));
        return;
      }
      put(clear(lastAdd), message(`Reading ${keep.length} file(s)…`));
      const r = await local.addFiles(keep);
      const bad = r.added.filter((s) => s.error);
      put(clear(lastAdd), message(`Added ${r.added.length} file(s)` + (skipped ? `, skipped ${skipped} that did not match the filter` : '') +
        (r.replaced.length ? `. Replaced: ${r.replaced.join(', ')}` : '') + '.' +
        (bad.length ? `\nNot readable as an archive: ${bad.map((s) => `${s.name} (${s.error})`).join(', ')}` : ''), bad.length ? 'warn' : 'ok'));
      if (getMode() !== 'local') { switchMode('local'); toast('Now showing the files from this browser'); } else { clearCache(); emit('archive-changed'); render(); }
    }

    const fileIn = h('input', { type: 'file', multiple: true, style: { display: 'none' } });
    const dirIn = h('input', { type: 'file', multiple: true, webkitdirectory: true, style: { display: 'none' } });
    fileIn.addEventListener('change', () => { addItems([...fileIn.files].map((f) => ({ name: f.name, path: f.name, blob: f }))); fileIn.value = ''; });
    dirIn.addEventListener('change', () => { addItems([...dirIn.files].map((f) => ({ name: f.name, path: f.webkitRelativePath || f.name, blob: f }))); dirIn.value = ''; });

    const drop = h('div', { class: 'dropzone', tabindex: 0 },
      h('div', { class: 'dz-title' }, 'Drop game files or a whole game folder here'),
      h('div', { class: 'muted' }, 'The files are read inside this page and are never uploaded to the server.'),
      h('div', { class: 'toolbar', style: { justifyContent: 'center' } },
        button('Choose files…', () => fileIn.click()), button('Choose a folder…', () => dirIn.click())),
      fileIn, dirIn);
    drop.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', async (e) => {
      e.preventDefault(); drop.classList.remove('over');
      try { addItems(await fromDataTransfer(e.dataTransfer)); } catch (err) { toast(String(err), 'error'); }
    });
    // dropping a file anywhere else in this tab should not navigate away
    el.addEventListener('dragover', (e) => e.preventDefault());
    el.addEventListener('drop', (e) => e.preventDefault());

    function sourceCard(id, title, desc, enabled) {
      const input = h('input', { type: 'radio', name: 'datasource', checked: getMode() === id, disabled: !enabled });
      input.addEventListener('change', () => switchMode(id));
      return h('label', { class: `sourcecard ${getMode() === id ? 'active' : ''} ${enabled ? '' : 'disabled'}` }, input,
        h('div', {}, h('strong', {}, title), h('div', { class: 'muted small' }, desc)));
    }

    function render() {
      const srcs = local.sources();
      const paks = engineSort(srcs.filter((s) => s.isPak), (s) => s.name);
      const loose = srcs.filter((s) => !s.isPak).sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1));
      const hasServer = !!(serverSt && serverSt.available?.length);
      const missing = ENGINE_ORDER.slice(0, 3).filter((n) => !paks.some((s) => s.name.toLowerCase() === n));
      const row = (s, order) => h('tr', { class: s.enabled ? '' : 'inactive' },
        h('td', {}, h('input', { type: 'checkbox', checked: s.enabled, onchange: (e) => { local.setSourceEnabled(s.id, e.target.checked); clearCache(); emit('archive-changed'); render(); } })),
        h('td', { class: 'mono' }, order),
        h('td', {}, s.name),
        h('td', {}, s.isPak ? (s.error ? h('span', { class: 'bad' }, s.error) : `archive · ${(s.entries || []).length} entries`) : 'loose file'),
        h('td', { class: 'nowrap' }, fmtSize(s.size)),
        h('td', { class: 'muted small' }, s.path !== s.name ? s.path : ''),
        h('td', {}, button('Remove', () => { local.removeSource(s.id); clearCache(); emit('archive-changed'); render(); }, { class: 'tiny danger' })));
      put(clear(body),
        h('div', { class: 'panel' }, h('h3', {}, 'Data source'),
          h('div', { class: 'sourcecards' },
            sourceCard('server', 'Server folder', hasServer ? `${serverSt.gameDir} · ${serverSt.available.length} archive(s)`
              : 'Not available: the server was started without --game-dir (or it has no archives).', hasServer),
            sourceCard('local', 'Files in this browser', srcs.length ? `${srcs.length} file(s) added below · never uploaded` : 'Add files below; they stay in this page and are never uploaded.', true))),
        h('div', { class: 'panel' }, h('h3', {}, 'Add files'),
          h('div', { class: 'filterchoice' }, FILTERS.map(([id, label]) => {
            const r = h('input', { type: 'radio', name: 'filefilter', checked: filter === id, onchange: () => { filter = id; } });
            return h('label', { class: 'check' }, r, label);
          })),
          drop, lastAdd),
        h('div', { class: 'panel' }, h('h3', {}, `Files in this browser (${srcs.length})`),
          srcs.length ? [
            h('p', { class: 'muted small' }, 'Archives load in engine order (', ENGINE_ORDER.join(' → '), ', then other archives by name); later ones override earlier ones. ',
              'Loose files override every archive, and the browser workspace (editor output) overrides both. The files are forgotten when the page reloads.'),
            missing.length ? message(`Not added yet: ${missing.join(', ')}. Most views need all three base archives.`, 'warn') : null,
            h('table', { class: 'grid' },
              h('tr', {}, ['On', '#', 'Name', 'Type', 'Size', 'Path', ''].map((t) => h('th', {}, t))),
              paks.map((s, i) => row(s, i + 1)), loose.map((s) => row(s, 'loose'))),
            h('div', { class: 'toolbar' },
              getMode() !== 'local' ? button('Show these files', () => switchMode('local')) : button('Open the Raw files tab', () => app.select('raw')),
              button('Remove all', () => { if (confirm('Remove every file from this list?')) { local.clearSources(); clearCache(); emit('archive-changed'); render(); } }, { class: 'danger' })),
          ] : h('div', { class: 'muted' }, 'Nothing added yet.')));
    }

    api.serverStatus().then((st) => { serverSt = st; render(); }).catch(() => render());
    on('mode-changed', render);
    render();
    this.render = render;
  },
  activate() { this.render?.(); },
});
