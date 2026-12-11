// UserFlag decoding: the hex flag word of scene/script
// "user", "talker" and "user0" lines and of saved party members.
const SIDES = ['neutral', 'enemy', 'player', 'side 3'];
const KINDS = { 0x00: 'unit (attack cursor)', 0x10: 'party (select cursor)', 0x20: 'talk', 0x30: 'open', 0x40: 'door', 0x50: 'warp', 0x60: 'kind 6', 0x70: 'kind 7' };
const BITS = [
  [0x4, 'RETALIATES'], [0x80, 'SELECTABLE'], [0x100, 'REVEALS_FOG'], [0x200, 'HIDDEN_IN_FOG'], [0x400, 'DROPS_ITEM'],
  [0x800, 'APPROACH_ADJACENT'], [0x10000, 'AUTONOMOUS'], [0x20000, 'WAKE_WHEN_VISIBLE'], [0x200000, 'WORLDMAP_CHARACTER'],
  [0x400000, 'STATUS_IMMUNE'], [0x1000000, 'NOT_PUSHABLE'],
];
const AI = ['hunter', 'wanderer', 'guard', 'caster 3', 'caster 4', 'caster 5', 'idle 6', 'idle 7'];

export const ROLE_LABELS = {
  characters: 'Playable characters (party side or kind, world-map avatar)', enemies: 'Enemies (enemy side, boss)',
  npcs: 'Non-hostile characters (neutral side)', chests: 'Chests (box, box0)',
  objects: 'Objects (door, switch, button, movetile, anibg, cloud)', effects: 'Effects (%d.act)', unplaced: 'Not placed by any scene or script',
};

export function decodeUserFlags(f) {
  if (typeof f === 'string') f = parseInt(f, 16);
  if (!Number.isFinite(f)) return [];
  const out = [`side ${SIDES[f & 3]}`, `kind ${KINDS[f & 0x70]}`];
  for (const [b, n] of BITS) if (f & b) out.push(n);
  if (f & 0x10000) out.push(`AI ${AI[(f & 0x1c0000) >> 18]}`);
  return out;
}
