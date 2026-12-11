// Cross-file knowledge (pakviewer/game/context.py) and save games (pakviewer/formats/save.py).
import { cstr, decodeText, dv, hashBytes, bytesEqual, words } from './bytes.js';
import { parseAct, parseSpr, parseTmp } from './formats.js';
import { CHARACTER_ACTS, parseScenes, roleForCommand } from './scene.js';

export class GameContext {
  constructor(archive) { this.archive = archive; this.memo = new Map(); }

  invalidate() { this.memo.clear(); }

  memoize(key, fn) {
    if (!this.memo.has(key)) this.memo.set(key, fn().catch((e) => { this.memo.delete(key); throw e; }));
    return this.memo.get(key);
  }

  async text(name) {
    if (!this.archive.exists(name)) return null;
    return decodeText(await this.archive.read(name));
  }

  // ------------------------------------------------------------------ acts
  actIndex() {
    return this.memoize('acts', async () => {
      const out = {};
      for (const n of this.archive.namesWithExt('act')) {
        try {
          const a = parseAct(decodeText(await this.archive.read(n)));
          out[n.toLowerCase()] = { name: n, spr: a.spr, actions: a.actions.map((x) => x.name) };
        } catch (e) { out[n.toLowerCase()] = { name: n, spr: '', actions: [], error: String(e) }; }
      }
      return out;
    });
  }

  async actsUsingSpr(spr) {
    const low = spr.toLowerCase();
    return Object.values(await this.actIndex()).filter((v) => v.spr.toLowerCase() === low).map((v) => v.name);
  }

  scriptCommands() {
    return this.memoize('script', async () => { const t = await this.text('script-e.txt'); return t ? parseScenes(t) : {}; });
  }

  actRoles() {
    return this.memoize('roles', async () => {
      const out = {};
      const rec = (a) => (out[a.toLowerCase()] ||= { roles: new Set(), flags: {}, uses: 0 });
      const add = (act, role, flags) => {
        const r = rec(act);
        r.roles.add(role); r.uses++;
        if (typeof flags === 'number') { const k = flags.toString(16); r.flags[k] = (r.flags[k] || 0) + 1; }
      };
      for (const scenes of [await this.scenes(), await this.scriptCommands()]) {
        for (const sc of Object.values(scenes)) {
          for (const c of sc.commands) {
            const role = roleForCommand(c);
            const { act } = c;
            if (!role || typeof act !== 'string' || !act) continue;
            if (act.toLowerCase().endsWith('.act')) add(act, role, c.flags);
            else if (CHARACTER_ACTS[act.toLowerCase()]) for (const a of CHARACTER_ACTS[act.toLowerCase()]) add(a + '.act', 'characters', c.flags);
          }
        }
      }
      for (const a of [...Object.values(CHARACTER_ACTS).flat(), 'wtoby']) rec(a + '.act').roles.add('characters');
      for (const n of this.archive.namesWithExt('act')) if (/^\d+\.act$/i.test(n)) rec(n).roles.add('effects');
      for (const r of Object.values(out)) r.roles = [...r.roles].sort();
      return out;
    });
  }

  // ------------------------------------------------------------------ sounds
  sfxTable() {
    return this.memoize('sfx', async () => {
      const out = {};
      for (const line of ((await this.text('sfx.txt')) || '').split(/\r?\n/)) {
        const p = words(line);
        if (p.length >= 3 && /^\d+$/.test(p[0])) {
          const rec = (out[p[1].toLowerCase()] ||= [parseInt(p[2], 10), []]);
          rec[1].push(parseInt(p[0], 10));
        }
      }
      return out;
    });
  }

  visualTable() {
    return this.memoize('visual', async () => {
      const out = [];
      for (const line of ((await this.text('visual.txt')) || '').split(/\r?\n/)) {
        const p = words(line);
        if (p.length >= 3 && p[0] !== 'end') out.push({ movie: p[0], sound: p[1], rate: parseInt(p[2], 10) });
      }
      return out;
    });
  }

  async sndRate(name) {
    const low = name.toLowerCase();
    const rec = (await this.sfxTable())[low];
    if (rec) return [rec[0], rec[1].map((i) => `sfx.txt id ${i}`)];
    for (const v of await this.visualTable()) if (v.sound.toLowerCase() === low) return [v.rate, [`visual.txt soundtrack of ${v.movie}`]];
    return [22050, []];
  }

  async movieSound(name) {
    for (const v of await this.visualTable()) if (v.movie.toLowerCase() === name.toLowerCase()) return [v.sound, v.rate];
    return [null, 22050];
  }

  async musicRefs(name) {
    const m = name.toLowerCase().match(/^track(\d+)\.pcm/);
    if (!m) return [];
    const track = parseInt(m[1], 10);
    return Object.values(await this.scenes()).filter((s) => s.meta.music === track).map((s) => `#${s.name}`).slice(0, 200);
  }

  // ------------------------------------------------------------------ scenes
  scenes() {
    return this.memoize('scenes', async () => { const t = await this.text('scene.txt'); return t ? parseScenes(t) : {}; });
  }

  async scenesUsingMap(tmp) {
    const low = tmp.toLowerCase();
    return Object.entries(await this.scenes()).filter(([, s]) => String(s.meta.map ?? '').toLowerCase() === low).map(([n]) => n);
  }

  outfits() {
    return this.memoize('outfits', async () => {
      const toks = words((await this.text('default.txt')) || '');
      const out = {};
      let i = 0;
      while (i < toks.length) {
        const nm = toks[i];
        if (CHARACTER_ACTS[nm] && i + 22 < toks.length) {
          if (/^[+-]?\d+$/.test(toks[i + 22])) out[nm] = parseInt(toks[i + 22], 10);
          i += 23;
        } else if (nm === 'end') break;
        else i++;
      }
      return out;
    });
  }

  // ------------------------------------------------------------------ items / flags
  itemTable() {
    return this.memoize('items', async () => {
      const out = {};
      const t = (await this.text('item00.txt')) || '';
      for (const m of t.matchAll(/^\s*(\d+)\s+(\d{19})\s+(-?\d+)\s+"([^"]*)"\s+"([^"]*)"/gm)) {
        const desc = m[5].replace(/\|/g, ' ').trim();
        const br = desc.match(/^\[([^\]]+)\]/);
        const name = br ? br[1].trim() : m[4].replace(/\|/g, ' ').trim();
        out[parseInt(m[1], 10)] = { name, description: desc, price: parseInt(m[3], 10) };
      }
      return out;
    });
  }

  // Enemy acts with their stats, resistances, magic and drop table (game/context.py bestiary()).
  bestiary() {
    return this.memoize('bestiary', async () => {
      const roles = await this.actRoles();
      const items = await this.itemTable();
      // gold piles: item group 1, the next number is the amount
      const gold = {};
      for (const m of ((await this.text('item00.txt')) || '').matchAll(/^\s*(\d+)\s+\d{19}\s+-?\d+\s+"[^"]*"\s+"[^"]*"\s+"[^"]*"\s+1\s+(-?\d+)/gm)) gold[parseInt(m[1], 10)] = parseInt(m[2], 10);
      const itemName = (i) => (i in gold ? `${gold[i]} GOLD` : items[i]?.name ?? null);
      const out = [];
      for (const low of Object.keys(roles).sort()) {
        const r = roles[low];
        if (!r.roles.includes('enemies') || !this.archive.exists(low)) continue;
        let act;
        try { act = parseAct(decodeText(await this.archive.read(low))); } catch (_) { continue; }
        const { props } = act;
        const first = (k) => (props[k]?.length ? props[k][0] : 0);
        const stats = {};
        for (const k of ['hp', 'mp', 'power', 'speed', 'tohit', 'guard', 'eye', 'addexp']) stats[k] = first(k);
        const res = {};
        for (const [k, p] of [['fire', 'res-f'], ['ice', 'res-i'], ['lightning', 'res-li'], ['wind', 'res-w'], ['land', 'res-la']]) res[k] = Math.max(0, first(p));
        const magicId = first('magic');
        const magic = magicId > 0 ? { id: magicId, name: items[magicId]?.name ?? null } : null;
        const slots = props.item || [];
        const counts = new Map();
        for (const i of slots) counts.set(i, (counts.get(i) || 0) + 1);
        const drops = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])
          .map(([id, count]) => ({ id, name: id > 0 ? itemName(id) : null, count }));
        const flags = Object.entries(r.flags).map(([k, n]) => [parseInt(k, 16), n]);
        let frame = null;
        if (act.spr && this.archive.exists(act.spr)) {
          try {
            const spr = parseSpr(await this.archive.read(act.spr));
            const stand = act.actions.find((a) => a.name === 'stand' && a.frames.length) || act.actions.find((a) => a.frames.length);
            const total = spr.frames.length; const fpd = act.framesPerDir;
            const dirs = fpd > 0 && total ? Math.max(1, Math.floor(total / fpd)) : 1;
            if (stand) {
              const idx = stand.frames[0] + (dirs > 7 ? 7 * fpd : 0); // 7 = south (player.js DIR_SOUTH)
              frame = idx >= 0 && idx < total ? spr.frames[idx] : null;
            }
          } catch (_) { frame = null; }
        }
        out.push({
          name: this.archive.entry(low).name, spr: act.spr, hasStats: 'hp' in props, stats, res, magic, drops,
          slots: slots.length, placements: r.uses,
          dropPlacements: flags.filter(([f]) => f & 0x400).reduce((s, [, n]) => s + n, 0), // UserFlag::DROPS_ITEM
          statusImmunePlacements: flags.filter(([f]) => f & 0x400000).reduce((s, [, n]) => s + n, 0), // UserFlag::STATUS_IMMUNE
          // AI_CASTER_3..5: the only AI types that cast @magic
          casterPlacements: flags.filter(([f]) => (f & 0x1c0000) >= 0xc0000 && (f & 0x1c0000) <= 0x140000).reduce((s, [, n]) => s + n, 0),
          frame,
        });
      }
      return out;
    });
  }

  flagIndex() {
    return this.memoize('flags', async () => {
      const idx = {};
      const add = (f, s) => (idx[f] ||= new Set()).add(s);
      for (const [name, s] of Object.entries(await this.scenes())) {
        for (const c of s.commands) {
          if (c.cmd === 'if') add(c.flag, `scene #${name}`);
          else if (c.cmd === 'check' && typeof c.flag === 'number') add(c.flag, `scene #${name} (sets)`);
        }
      }
      let sec = null;
      for (const line of ((await this.text('script-e.txt')) || '').split(/\r?\n/)) {
        const ln = line.trim();
        if (ln.startsWith('#')) { sec = words(ln.slice(1))[0] || null; continue; }
        const m = ln.match(/^(if|check)\s+!?(\d+)/);
        if (m && sec) add(parseInt(m[2], 10), `script #${sec}` + (m[1] === 'check' ? ' (sets)' : ''));
      }
      const out = {};
      for (const [k, v] of Object.entries(idx)) out[k] = [...v].sort();
      return out;
    });
  }

  async flagUsers(flag) { return ((await this.flagIndex())[flag] || []).slice(0, 12); }

  textLinks(name, text) {
    const found = new Set();
    for (const m of text.matchAll(/[\w-]+\.(?:act|spr|tmp|snd|pcm|mv|bmp|txt|fnt)/gi)) if (this.archive.exists(m[0])) found.add(m[0].toLowerCase());
    return [...found].sort();
  }

  // ------------------------------------------------------------------ map editor library
  tileLibrary(progress) {
    return this.memoize('library', async () => {
      const tiles = []; const tileIds = new Map(); // hash -> [id...]
      const sprites = []; const spriteIds = new Map();
      const maps = [];
      const names = this.archive.namesWithExt('tmp');
      let k = 0;
      for (const n of names) {
        progress?.(k++, names.length, n);
        let m;
        try { m = parseTmp(await this.archive.read(n)); } catch (_) { continue; }
        const mt = [];
        for (let i = 0; i < m.tileCount; i++) {
          const t = m.tiles.subarray(i * 512, i * 512 + 512);
          const hsh = hashBytes(t);
          const bucket = tileIds.get(hsh) || [];
          let id = bucket.find((j) => bytesEqual(tiles[j], t));
          if (id === undefined) { id = tiles.length; tiles.push(t.slice()); bucket.push(id); tileIds.set(hsh, bucket); }
          mt.push(id);
        }
        const uses = new Array(m.sprites.length).fill(0);
        for (const inst of m.instances) if (inst.sprite >= 0 && inst.sprite < uses.length) uses[inst.sprite]++;
        const ms = [];
        m.sprites.forEach((sp, j) => {
          const pal = new Uint8Array(new Uint16Array(sp.palette).buffer);
          const hsh = `${sp.w},${sp.h},${sp.cx},${sp.cy},${sp.overlay},${hashBytes(sp.pixels)},${hashBytes(pal)}`;
          const bucket = spriteIds.get(hsh) || [];
          let id = bucket.find((x) => bytesEqual(sprites[x].pixels, sp.pixels) && sprites[x].palette.every((c, q) => c === sp.palette[q]));
          if (id === undefined) { id = sprites.length; sprites.push({ ...sp, id, maps: [], uses: 0 }); bucket.push(id); spriteIds.set(hsh, bucket); }
          if (!sprites[id].maps.includes(n)) sprites[id].maps.push(n);
          sprites[id].uses += uses[j];
          ms.push(id);
        });
        maps.push({ name: n, w: m.w, h: m.h, tiles: mt, sprites: ms });
      }
      progress?.(names.length, names.length, '');
      return { tiles, sprites, maps };
    });
  }
}

// ----------------------------------------------------------------------------- save games
const SLOTS = 7; const SLOT_SIZE = 45168; const CHECKSUM_SPAN = 45136; const ITEM_SIZE = 76; const CHAR_SIZE = 3448;
const CHAR_NAMES = ['rick', 'armi', 'bar', 'meil', 'enlike', 'aris', 'sha', 'dov', 'varcu', 'snaik'];
const STAT_FIELDS = ['CurrentHp', 'MaxHp', 'CurrentMp', 'MaxMp', 'Power', 'ToHit', 'Guard', 'Speed',
  'FireResistance', 'IceResistance', 'LightningResistance', 'WindResistance', 'LandResistance',
  'Eye', 'Barrage', 'PowerGrowth', 'ToHitGrowth', 'GuardGrowth', 'SpeedGrowth',
  'Experience', 'Level', 'SpriteOutfitLevel', 'TimeGauge', 'ExpPerKill'];
const ITEM_COMMON = ['quantity', 'typeId', 'equipFlags', 'actOffset', 'itemGroup'];
export const ITEM_FIELDS = {
  weapon: ['currentPower', 'maxPower', 'toHit', 'maxToHit', 'resFire', 'resIce', 'resLightning', 'resWind', 'resLand', 'numberSharants', 'mp'],
  armor: ['currentPower', 'maxPower', 'currentToHit', 'maxToHit', 'currentGuard', 'maxGuard', 'currentSpeed', 'maxSpeed',
    'resFire', 'resIce', 'resLightning', 'resWind', 'resLand', 'mp'],
  bracer: ['currentPower', 'maxPower', 'currentGuard', 'maxGuard', 'resLand'],
  boots: ['speed', 'resFire', 'resIce', 'resLightning', 'resWind', 'resLand'],
  accessory: ['hp', 'mp', 'resLand', 'resLightning', 'resFire', 'resWind', 'resIce', 'power', 'maxPower', 'guard', 'maxGuard'],
  spell: ['spellType', 'spellEffect', 'spellLevel', 'spellExp', 'spellTypeAsMpCostIndex', 'actAnimationNumber',
    'experienceAwardedPerCast', 'spellPower', 'spellExpRequired2', 'spellExpRequired3', 'spellExpRequired4',
    'spellExpRequired5', 'spellExpRequired6'],
  sharant: [],
  consumable: [...'abcdefghijklmn'].map((c) => `${c}Parameter`),
};
const CATEGORIES = { 0x000: ['consumable', 'InventoryItemStruct'], 0x100: ['weapon', 'InventoryItemWeapon'], 0x200: ['armor', 'InventoryItemArmor'],
  0x300: ['bracer', 'InventoryItemBracer'], 0x400: ['boots', 'InventoryItemBoots'], 0x500: ['accessory', 'InventoryItemAccessory'],
  0x600: ['sharant', 'InventoryItemSharant'], 0x700: ['spell', 'InventoryItemSpell'] };
const STRUCT_OF = Object.fromEntries(Object.values(CATEGORIES));
const ITEM_FLAG_BITS = [[0x1, 'COLLECTABLE'], [0x2, 'STACKABLE'], [0x4, 'SELLABLE'], [0x8, 'DISCARDABLE'],
  [0x10, 'CONSUMED_ON_USE'], [0x20, 'SECOND_GRID'], [0x40, 'QUICK_SLOT']];
const SPELL_TYPES = { 1: 'Magic', 2: 'Special', 3: 'Summon' };
const SPELL_EFFECTS = { 1: 'FireDamage', 2: 'IceDamage', 3: 'LightningDamage', 4: 'WindDamage', 5: 'EarthDamage', 6: 'HealAlly',
  7: 'Gloomy', 8: 'Wander', 9: 'CureGloomy', 10: 'CureWander', 11: 'HalveHp', 12: 'CureAllEffects' };
const EQUIP_LAYOUT = [['weapon', 'weapon'], ['armor', 'armor'], ['bracer', 'bracer'], ['boots', 'boots'],
  ...[1, 2].map((i) => [`accessory${i}`, 'accessory']),
  ...Array.from({ length: 28 }, (_, i) => [`spell${i + 1}`, 'spell']),
  ...Array.from({ length: 6 }, (_, i) => [`sharant${i + 1}`, 'sharant']),
  ...Array.from({ length: 4 }, (_, i) => [`active${i + 1}`, 'consumable'])];
const ITEM_GROUPS = { 1: 'Gold', 2: 'HP recovery', 3: 'MP recovery', 4: 'Status recovery', 5: 'Holdable', 6: 'Map' };

function parseItem(buf, off, declared, names) {
  const v = dv(buf);
  const vals = Array.from({ length: 19 }, (_, i) => v.getInt32(off + i * 4, true));
  if (vals[0] === 0 && vals[1] === 0) return null;
  const it = Object.fromEntries(ITEM_COMMON.map((k, i) => [k, vals[i]]));
  const flags = it.equipFlags;
  const [kind, struct] = CATEGORIES[flags & 0x700];
  Object.assign(it, { category: kind, struct, flags: ITEM_FLAG_BITS.filter(([b]) => flags & b).map(([, n]) => n),
    notEquippableBy: CHAR_NAMES.filter((_, i) => flags & (1 << (11 + i))) });
  const fn = ITEM_FIELDS[kind];
  it.structFields = Object.fromEntries(fn.map((k, i) => [k, vals[5 + i]]));
  it.padding = vals.slice(5 + fn.length);
  it.fields = Object.fromEntries(Object.entries(it.structFields).filter(([, x]) => x));
  if (kind === 'spell') { it.spellTypeName = SPELL_TYPES[it.structFields.spellType] ?? null; it.spellEffectName = SPELL_EFFECTS[it.structFields.spellEffect] ?? null; }
  if (declared && declared !== kind) it.slotStruct = STRUCT_OF[declared];
  const ref = names[it.typeId];
  it.name = ref ? ref.name : `item ${it.typeId}`;
  it.description = ref ? ref.description : '';
  it.group = ITEM_GROUPS[it.itemGroup] ?? String(it.itemGroup);
  return it;
}

function sum(bytes) { let s = 0; for (let i = 0; i < bytes.length; i++) s += bytes[i]; return s; }

function parseSlot(buf, names) {
  const v = dv(buf);
  const stored = v.getInt32(SLOT_SIZE - 4, true);
  const computed = sum(buf.subarray(0, CHECKSUM_SPAN)) & 0x3ff;
  const desc = cstr(buf.subarray(0, 30));
  const slot = { description: desc, empty: (desc === '' || desc === 'EMPTY') && !buf.subarray(30, 60).some((b) => b),
    scene: cstr(buf.subarray(30, 52)), x: v.getInt32(52, true), y: v.getInt32(56, true),
    checksum: { stored, computed, ok: stored === computed } };
  const chars = [];
  for (let c = 0; c < 10; c++) {
    const o = 60 + c * CHAR_SIZE;
    const pf = v.getInt32(o, true); const uflags = v.getInt32(o + 4, true);
    if (pf === 0) break;
    const cid = pf - (pf < 11 ? 1 : 11);
    const stats = Object.fromEntries(STAT_FIELDS.map((k, i) => [k, v.getInt32(o + 8 + i * 4, true)]));
    const name = cid >= 0 && cid < 10 ? CHAR_NAMES[cid] : `#${cid}`;
    const outfit = Math.max(0, Math.min(3, stats.SpriteOutfitLevel));
    const acts = CHARACTER_ACTS[name];
    const equipment = {};
    const eo = o + 8 + 96;
    EQUIP_LAYOUT.forEach(([sn, kind], i) => { const it = parseItem(buf, eo + i * ITEM_SIZE, kind, names); if (it) equipment[sn] = it; });
    chars.push({ partyFlag: pf, characterId: cid, name, inParty: pf < 11, userFlags: (uflags >>> 0).toString(16), stats, equipment,
      townAct: acts ? acts[outfit * 2 + 1] + '.act' : null, battleAct: acts ? acts[outfit * 2] + '.act' : null });
  }
  slot.characters = chars;
  const base = 60 + 10 * CHAR_SIZE;
  slot.gold = v.getUint32(base, true);
  slot.inventory = [];
  for (let i = 0; i < 32; i++) { const it = parseItem(buf, base + 4 + i * ITEM_SIZE, null, names); if (it) { it.slot = i; slot.inventory.push(it); } }
  slot.flags = {};
  for (let i = 0; i < 2047; i++) { const f = v.getInt32(SLOT_SIZE - 8192 + i * 4, true); if (f) slot.flags[String(i)] = f; }
  return slot;
}

export function parseSave(data, names) {
  if (data.length === SLOTS * SLOT_SIZE) {
    return { format: 'GameState (45168-byte slots)', documented: true, slotSize: SLOT_SIZE,
      slots: Array.from({ length: SLOTS }, (_, i) => parseSlot(data.subarray(i * SLOT_SIZE, (i + 1) * SLOT_SIZE), names)) };
  }
  const size = data.length % SLOTS === 0 ? data.length / SLOTS : 0;
  const slots = [];
  for (let i = 0; i < (size ? SLOTS : 0); i++) {
    const b = data.subarray(i * size, (i + 1) * size);
    const v = dv(b);
    const stored = v.getInt32(size - 4, true); const computed = sum(b.subarray(0, size - 32)) & 0x3ff;
    const desc = cstr(b.subarray(0, 30));
    slots.push({ description: desc, scene: cstr(b.subarray(30, 52)), x: v.getInt32(52, true), y: v.getInt32(56, true),
      empty: desc === '' || desc === 'EMPTY', checksum: { stored, computed, ok: stored === computed }, partial: true });
  }
  return { format: size ? `unknown layout (${size}-byte slots)` : 'unknown layout', documented: false, slotSize: size, slots };
}
