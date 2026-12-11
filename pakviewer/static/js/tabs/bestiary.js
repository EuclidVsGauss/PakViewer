// Smart browser section "Bestiary": every act that scene.txt / script-e.txt place as an enemy, with the
// stats, resistances, magic and drop table the engine reads from its @lines (GameContext.bestiary in
// game/context.py and local/context.js).
import { api, cached } from '../core/api.js';
import { h, clear, put, button, checkbox, loading, message } from '../core/ui.js';
import { buildFrame, makeCanvas } from '../lib/gfx.js';
import { registerSmartSection } from './smart.js';

// Element order and look.
const ELEMENTS = [
  { key: 'fire', label: 'Fire', sym: '🔥', cls: 'el-fire' },
  { key: 'ice', label: 'Ice', sym: '❄', cls: 'el-ice', note100: 'At 100% it also cannot be frozen.' },
  { key: 'lightning', label: 'Lightning', sym: '⚡', cls: 'el-lightning' },
  { key: 'wind', label: 'Wind', sym: '🌀', cls: 'el-wind' },
  { key: 'land', label: 'Land', sym: '⛰', cls: 'el-land' },
];

const STATS = [
  ['mp', 'MP'], ['power', 'Power'],
  ['speed', 'Speed', 'Value of @speed.'],
  ['tohit', 'ToHit', 'Value of @tohit.'],
  ['eye', 'Eye'], ['guard', 'Guard'], ['addexp', 'AddEXP'],
];

const pct = (n, d) => {
  const v = (100 * n) / d;
  return `${Number.isInteger(v) ? v : v.toFixed(1)}%`;
};
const dropChance = (m) => (m.slots ? m.drops.filter((d) => d.id > 0).reduce((s, d) => s + d.count, 0) / m.slots : 0);
const resTotal = (m) => ELEMENTS.reduce((s, e) => s + Math.min(100, m.res[e.key]), 0);

// column: header, sort key (number or string), cell renderer
const COLUMNS = [
  { id: 'sprite', title: 'Sprite', sort: (m) => m.frame?.h ?? 0, cell: (m) => spriteCell(m) },
  { id: 'name', title: 'Name', sort: (m) => m.name.toLowerCase(), cell: (m, app) => nameCell(m, app) },
  { id: 'hp', title: 'HP', sort: (m) => m.stats.hp, cell: (m) => statsCell(m) },
  { id: 'res', title: 'Resistances', sort: resTotal, cell: (m) => resCell(m) },
  { id: 'drops', title: 'Droppable items', sort: dropChance, cell: (m) => dropsCell(m) },
];

function spriteCell(m) {
  if (!m.frame) return h('span', { class: 'muted small' }, m.spr ? `${m.spr} missing` : 'no sprite');
  const b = buildFrame(m.frame);
  const c = makeCanvas(b.w, b.h);
  const cx = c.getContext('2d');
  if (b.shadow) cx.drawImage(b.shadow, 0, 0);
  cx.drawImage(b.solid, 0, 0);
  const scale = Math.min(2, 112 / Math.max(b.w, b.h, 1));
  c.style.width = `${Math.round(b.w * scale)}px`;
  c.classList.add('pixelated');
  c.title = `${m.spr}: stand, facing south (${b.w}×${b.h})`;
  return c;
}

function nameCell(m, app) {
  const base = m.name.replace(/\.act$/i, '');
  return h('div', {},
    h('a', { href: '#', title: 'Animate this act', onclick: (e) => { e.preventDefault(); app.openSmart('acts', m.name); } }, base),
    h('div', { class: 'muted small' }, `placed ${m.placements}×`));
}

function statsCell(m) {
  if (!m.hasStats) return h('span', { class: 'muted small', title: 'The act has no @hp line; the engine reads every missing stat as 0.' }, 'no stats');
  return h('div', { class: 'bst-stats' },
    h('div', { class: 'bst-hp' }, m.stats.hp.toLocaleString('en')),
    h('table', { class: 'bst-kv' },
      STATS.map(([k, label, note]) => h('tr', { title: note || '' }, h('th', {}, label + (note ? '*' : '')), h('td', {}, m.stats[k].toLocaleString('en')))),
      h('tr', {}, h('th', {}, 'Magic'), h('td', {}, magicText(m)))));
}

// @magic is cast only by units placed with a caster AI (UserFlag AI_CASTER_3..5)
function magicText(m) {
  if (!m.magic) return '—';
  const label = `${m.magic.name ?? 'item'} (#${m.magic.id})`;
  if (!m.casterPlacements) return h('span', { class: 'muted', title: 'No placement uses a caster AI (UserFlag AI_CASTER_3..5), so this is never cast.' }, `${label}, never cast`);
  if (m.casterPlacements < m.placements) return h('span', { title: 'Only units placed with a caster AI (UserFlag AI_CASTER_3..5) cast it.' }, `${label}, cast in ${m.casterPlacements} of ${m.placements} placements`);
  return label;
}

function resCell(m) {
  const chips = ELEMENTS.filter((e) => m.res[e.key] > 0).map((e) => {
    const v = m.res[e.key];
    return h('span', { class: `bst-res ${e.cls}${e.note ? ' bst-ignored' : ''}`, title: `${e.label} resistance ${v}%${v >= 100 && e.note100 ? ` ${e.note100}` : ''}${e.note ? `\n${e.note}` : ''}` },
      `${e.sym} ${v >= 100 ? 'Immune' : `${v}%`}`);
  });
  if (m.statusImmunePlacements) {
    chips.push(h('span', { class: 'bst-res el-status', title: 'Placed with UserFlag::STATUS_IMMUNE: the Gloomy and Wander effects do not affect it.' },
      `✦ Status immune${m.statusImmunePlacements < m.placements ? ` (${m.statusImmunePlacements}/${m.placements} placements)` : ''}`));
  }
  return chips.length ? h('div', { class: 'bst-reslist' }, chips) : h('span', { class: 'muted' }, '—');
}

function dropsCell(m) {
  if (!m.slots) return h('span', { class: 'muted' }, '—');
  const never = m.dropPlacements === 0;
  const rows = m.drops.filter((d) => d.id > 0).map((d) => h('li', {},
    h('span', { class: 'bst-item' }, d.name ?? `item #${d.id}`), ' ', h('span', { class: 'bst-pct' }, pct(d.count, m.slots))));
  const nothing = m.drops.find((d) => d.id <= 0);
  const notes = [];
  if (never) notes.push('never drops: every placement lacks UserFlag::DROPS_ITEM');
  else if (m.dropPlacements < m.placements) notes.push(`drops only in ${m.dropPlacements} of ${m.placements} placements (UserFlag::DROPS_ITEM)`);
  return h('div', { class: never ? 'bst-never' : '' },
    rows.length ? h('ul', { class: 'bst-drops' }, rows) : null,
    nothing ? h('div', { class: 'muted small' }, `nothing ${pct(nothing.count, m.slots)}`) : null,
    h('div', { class: 'muted small', title: 'On death the engine picks one entry of the act\'s @item list at random.' }, `${m.slots} @item slot${m.slots === 1 ? '' : 's'}`),
    notes.map((n) => h('div', { class: 'small warn-text' }, n)));
}

registerSmartSection({
  id: 'bestiary', title: 'Bestiary', after: 'acts',
  async mount(el, app) {
    put(el, loading('Reading enemy acts…'));
    let rows;
    try { rows = await cached('bestiary', () => api.bestiary()); } catch (e) { put(clear(el), message(String(e), 'error')); return; }
    if (!rows.length) { put(clear(el), message('No enemies found: scene.txt / script-e.txt place no enemy acts in the enabled files.', 'warn')); return; }
    let sortBy = 'name'; let dir = 1; let filter = ''; let withStatsOnly = false;
    const tbody = h('tbody');
    const head = h('tr');
    const count = h('span', { class: 'muted' });
    const drawHead = () => {
      clear(head);
      for (const c of COLUMNS) {
        head.append(h('th', { class: 'sortable', title: `Sort by ${c.title.toLowerCase()}`, onclick: () => {
          if (sortBy === c.id) dir = -dir; else { sortBy = c.id; dir = c.id === 'name' ? 1 : -1; }
          drawHead(); drawBody();
        } }, c.title, sortBy === c.id ? (dir > 0 ? ' ▲' : ' ▼') : ''));
      }
    };
    const drawBody = () => {
      const col = COLUMNS.find((c) => c.id === sortBy);
      const f = filter.toLowerCase();
      const shown = rows.filter((m) => (!withStatsOnly || m.hasStats) && (!f || m.name.toLowerCase().includes(f)
        || m.drops.some((d) => (d.name || '').toLowerCase().includes(f)) || (m.magic?.name || '').toLowerCase().includes(f)))
        .sort((a, b) => {
          const x = col.sort(a); const y = col.sort(b);
          return (x < y ? -1 : x > y ? 1 : a.name.localeCompare(b.name)) * dir;
        });
      clear(tbody);
      for (const m of shown) tbody.append(h('tr', {}, COLUMNS.map((c) => h('td', { class: `bst-${c.id}` }, c.cell(m, app)))));
      count.textContent = `${shown.length} of ${rows.length} enemies`;
    };
    const search = h('input', { type: 'search', placeholder: 'Filter by name, item or spell…', size: 28 });
    search.addEventListener('input', () => { filter = search.value.trim(); drawBody(); });
    drawHead(); drawBody();
    put(clear(el),
      h('div', { class: 'toolbar' }, search,
        checkbox('Only acts with stats', withStatsOnly, (v) => { withStatsOnly = v; drawBody(); }),
        count, h('span', { class: 'spacer' }),
        button('scene.txt', () => app.openFile('scene.txt'))),
      h('div', { class: 'muted small' }, 'Every act placed with the enemy side (user / talker / user0 lines of scene.txt and script-e.txt, and boss). ' +
        'Stats are the act\'s @lines as the engine loads them; * see the tooltip. Click a header to sort.'),
      h('div', { class: 'bst-wrap' }, h('table', { class: 'grid bestiary' }, h('thead', {}, head), tbody)));
  },
  open() {},
});
