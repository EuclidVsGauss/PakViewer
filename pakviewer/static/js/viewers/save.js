// hazard.sav viewer: 7 slots with party, equipment, inventory and game flags
import { api, cached } from '../core/api.js';
import { h, clear, put, button, kv, message } from '../core/ui.js';
import { drawFrame, frameBounds, makeCanvas } from '../lib/gfx.js';
import { resolveFrame, DIR_SOUTH } from '../lib/player.js';

const loadAct = (name) => cached(`act:${name.toLowerCase()}`, () => api.act(name));
const RES = [['FireResistance', 'fire'], ['IceResistance', 'ice'], ['LightningResistance', 'lightning'], ['WindResistance', 'wind'], ['LandResistance', 'land']];

async function portrait(actName) {
  const c = makeCanvas(48, 64);
  c.classList.add('pixelated', 'portrait');
  try {
    const d = await loadAct(actName);
    if (!d.sprite) return c;
    const ai = Math.max(0, d.act.actions.findIndex((a) => a.name === 'stand'));
    const dir = d.directionCount > DIR_SOUTH ? DIR_SOUTH : 0;
    const { frame } = resolveFrame(d, ai, dir, 0);
    if (!frame) return c;
    const b = frameBounds(frame, 0, 0, d.act);
    c.width = b.w + 4; c.height = b.h + 4;
    drawFrame(c.getContext('2d'), frame, 2 - b.x, 2 - b.y, { dx: d.act.dx, dy: d.act.dy });
    c.style.width = `${c.width * 2}px`;
  } catch (_) { /* missing act: leave blank */ }
  return c;
}

// One item, cast to the struct its equipFlags category selects (ItemFlag::CATEGORY_MASK).
const ITEM_HEAD = ['Slot', 'Item', 'Qty', 'Id', 'Struct fields'];
function itemRow(slotName, it) {
  const sf = it.structFields || it.fields || {};
  // consumables (InventoryItemStruct a..n parameters) only show the parameters that are set;
  // sharants have no fields: both stay blank when there is nothing to show
  const entries = Object.entries(sf).filter(([, v]) => v || it.category !== 'consumable');
  const chips = entries.map(([k, v]) => h('span', { class: v ? '' : 'z' }, `${k} ${v}`));
  if (it.spellTypeName || it.spellEffectName) chips.unshift(h('strong', {}, [it.spellTypeName, it.spellEffectName].filter(Boolean).join(' · ')));
  const pad = (it.padding || []).some((v) => v) ? h('span', { class: 'bad', title: 'non-zero padding (nothing[])' }, `padding ${it.padding.join(' ')}`) : null;
  return h('tr', {},
    h('td', {}, slotName),
    h('td', { title: it.description }, it.name, it.group && it.group !== '0' ? h('div', { class: 'muted small' }, `group ${it.group}`) : null),
    h('td', {}, it.quantity),
    h('td', { class: 'mono small' }, `#${it.typeId}`),
    h('td', { class: 'small' }, chips.length ? h('div', { class: 'fieldchips' }, chips) : null, pad));
}

const itemTable = (rows) => h('table', { class: 'grid small' }, h('tr', {}, ITEM_HEAD.map((t) => h('th', {}, t))), rows);

function characterCard(c, app) {
  const s = c.stats;
  const pic = h('div', { class: 'portraitbox' });
  if (c.townAct) portrait(c.townAct).then((cv) => pic.append(cv));
  const equip = Object.entries(c.equipment);
  const spells = equip.filter(([k]) => k.startsWith('spell'));
  const gear = equip.filter(([k]) => !k.startsWith('spell'));
  return h('div', { class: 'panel charcard' },
    h('div', { class: 'charhead' }, pic,
      h('div', {},
        h('h3', {}, c.name.toUpperCase(), ' ', h('span', { class: `badge ${c.inParty ? 'ws' : ''}` }, c.inParty ? 'in party' : 'benched')),
        kv([
          ['Level', `${s.Level}  (exp ${s.Experience.toLocaleString()})`],
          ['HP / MP', `${s.CurrentHp}/${s.MaxHp} · ${s.CurrentMp}/${s.MaxMp}`],
          ['Power · hit · guard · speed', `${s.Power} · ${s.ToHit} · ${s.Guard} · ${s.Speed}`],
          ['Resist', RES.map(([k, n]) => `${n} ${s[k]}`).join(', ')],
          ['Sight · barrage', `${s.Eye} · ${s.Barrage}`],
          ['Growth (pow/hit/guard/spd)', `${s.PowerGrowth}/${s.ToHitGrowth}/${s.GuardGrowth}/${s.SpeedGrowth}`],
          ['Outfit', h('span', {}, `${s.SpriteOutfitLevel} → `,
            c.townAct ? button(c.townAct, () => app.openSmart('acts', c.townAct), { class: 'tiny' }) : '', ' ',
            c.battleAct ? button(c.battleAct, () => app.openSmart('acts', c.battleAct), { class: 'tiny' }) : '')],
        ]))),
    gear.length ? itemTable(gear.map(([k, it]) => itemRow(k, it))) : h('div', { class: 'muted' }, 'No equipment'),
    spells.length ? h('details', {}, h('summary', {}, `Spells (${spells.length})`), itemTable(spells.map(([k, it]) => itemRow(k, it)))) : null);
}

function slotView(slot, idx, app) {
  if (slot.partial) {
    return h('div', {},
      message('This save uses a slot layout that the decompiled source does not document, so only the slot header and checksum are decoded.', 'warn'),
      kv([['Description', slot.description], ['Scene', slot.scene], ['Spawn', `${slot.x}, ${slot.y}`],
        ['Checksum', slot.checksum.ok ? `${slot.checksum.stored} ✓` : `stored ${slot.checksum.stored}, computed ${slot.checksum.computed} ✗`]]));
  }
  const flagStr = Object.entries(slot.flags).map(([k, v]) => (v === 1 ? k : `${k}=${v}`)).join(',');
  const flagRows = Object.entries(slot.flags).map(([k, v]) => ({ k, v, users: slot.flagsTested?.[k] || [] }));
  const flagTable = h('table', { class: 'grid small' });
  const flagFilter = h('input', { type: 'search', placeholder: `Filter ${flagRows.length} set flags (number or scene/script)…` });
  const drawFlags = () => {
    const q = flagFilter.value.toLowerCase();
    put(clear(flagTable), h('tr', {}, h('th', {}, 'Flag'), h('th', {}, 'Value'), h('th', {}, 'Tested / set by')),
      flagRows.filter((r) => !q || r.k === q || r.users.some((u) => u.toLowerCase().includes(q))).map((r) => h('tr', {},
        h('td', { class: 'mono' }, r.k), h('td', { class: 'mono' }, r.v),
        h('td', {}, r.users.map((u) => {
          const m = u.match(/^scene #(\S+)/);
          return h('span', {}, m ? button(u, () => app.openSmart('scenes', m[1], { flags: flagStr }), { class: 'tiny' }) : h('span', { class: 'muted small' }, u), ' ');
        })))));
  };
  flagFilter.addEventListener('input', drawFlags);
  drawFlags();
  return h('div', {},
    kv([
      ['Description', slot.description],
      ['Scene', h('span', {}, h('code', {}, slot.scene), ' ',
        slot.sceneExists ? button('Show scene with this save\'s flags ▸', () => app.openSmart('scenes', slot.scene,
          { flags: flagStr, marker: { x: slot.x, y: slot.y, label: `save slot ${idx + 1} spawn` } })) : h('span', { class: 'muted' }, '(not in scene.txt)'))],
      ['Party spawn (grid)', `${slot.x}, ${slot.y}`],
      ['Gold', slot.gold.toLocaleString()],
      ['Characters', `${slot.characters.filter((c) => c.inParty).length} in party, ${slot.characters.filter((c) => !c.inParty).length} benched`],
      ['Checksum', slot.checksum.ok ? `${slot.checksum.stored} ✓ (sum of first 45136 bytes & 0x3ff)`
        : h('span', { class: 'bad' }, `stored ${slot.checksum.stored}, computed ${slot.checksum.computed} ✗ (the engine does not check it)`)],
    ]),
    h('h3', {}, 'Characters'),
    h('div', { class: 'charcards' }, slot.characters.map((c) => characterCard(c, app))),
    h('h3', {}, `Inventory (${slot.inventory.length}/32)`),
    h('p', { class: 'muted small' }, 'Each item is read with the struct its equipFlags category selects (ItemFlag::CATEGORY_MASK): consumables as InventoryItemStruct, weapons as InventoryItemWeapon, and so on. Zero fields are greyed out.'),
    slot.inventory.length ? itemTable(slot.inventory.map((it) => itemRow(it.slot, it))) : h('div', { class: 'muted' }, 'empty'),
    h('h3', {}, `Game flags (${flagRows.length} set)`), flagFilter, flagTable);
}

export function renderSave(el, view, app) {
  const sv = view.save;
  const body = h('div');
  const tabs = h('div', { class: 'toolbar slotbar' });
  const btns = sv.slots.map((s, i) => {
    const b = button(`${i + 1}: ${s.empty ? 'EMPTY' : s.description}`, () => pick(i), { class: s.empty ? 'muted' : '' });
    tabs.append(b);
    return b;
  });
  function pick(i) {
    btns.forEach((b, k) => b.classList.toggle('active', k === i));
    put(clear(body), slotView(sv.slots[i], i, app));
  }
  put(clear(el),
    h('div', { class: 'muted' }, `${sv.format} · ${sv.slots.length} slots`),
    sv.slots.length ? [tabs, body] : message('Not a recognised save file.', 'warn'));
  const first = sv.slots.findIndex((s) => !s.empty);
  if (sv.slots.length) pick(first < 0 ? 0 : first);
}

export default { id: 'save', render: renderSave };
