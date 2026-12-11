// scene.txt parser and evaluator, ported from pakviewer/game/scene.py
import { mod, words } from './bytes.js';

const SCHEMAS = {
  command: [['value', 'd']], camera: [['value', 'd']], talkbox: [['script', 'd']],
  door: [['act', 's'], ['x', 'd'], ['y', 'd'], ['unlockType', 'x'], ['flag', 'd']],
  button: [['act', 's'], ['x', 'd'], ['y', 'd'], ['dir', 'd'], ['flag', 'd']],
  movetile: [['act', 's'], ['x', 'd'], ['y', 'd'], ['dx', 'd'], ['dy', 'd'], ['flag1', 'd'], ['flag2', 'd'], ['flag3', 'd']],
  check: [['flag', 'd'], ['value', 'd']], music: [['track', 'd']], type: [['value', 'd']], viewport: [['value', 'd']],
  magic: [['value', 'd']],
  gate: [['x1', 'd'], ['y1', 'd'], ['x2', 'd'], ['y2', 'd'], ['scene', 's'], ['tx', 'd'], ['ty', 'd']],
  gate0: [['x1', 'd'], ['y1', 'd'], ['x2', 'd'], ['y2', 'd'], ['scene', 's'], ['tx', 'd'], ['ty', 'd']],
  anibg: [['act', 's'], ['action', 's'], ['x', 'd'], ['y', 'd'], ['layer', 'd']],
  cloud: [['spr', 's'], ['act', 's'], ['x1', 'd'], ['y1', 'd'], ['x2', 'd'], ['y2', 'd'], ['max', 'd']],
  map: [['tmp', 's']],
  user: [['act', 's'], ['x', 'd'], ['y', 'd'], ['flags', 'x']],
  talker: [['act', 's'], ['x', 'd'], ['y', 'd'], ['flags', 'x'], ['script', 'd']],
  user0: [['act', 's'], ['x', 'd'], ['y', 'd'], ['flags', 'x'], ['deathScript', 'd']],
  box0: [['act', 's'], ['x', 'd'], ['y', 'd'], ['dir', 'd'], ['flag', 'd']],
  box: [['act', 's'], ['x', 'd'], ['y', 'd'], ['dir', 'd']],
  noise: [['sfx', 'd']], item: [['x', 'd'], ['y', 'd'], ['item', 'd']],
  switch: [['act', 's'], ['x', 'd'], ['y', 'd'], ['dir', 'd'], ['flag', 'd'], ['permanent', 'd']],
  rect: [['x1', 'd'], ['y1', 'd'], ['x2', 'd'], ['y2', 'd'], ['script', 'd'], ['flag', 'd']],
  step: [['value', 'd']],
  boss: [['act', 's'], ['x', 'd'], ['y', 'd'], ['flag1', 'd'], ['flag2', 'd']],
};

export const CHARACTER_ACTS = {
  rick: ['rick1b', 'rick1t', 'rick2b', 'rick2t', 'rick3b', 'rick3t', 'rick4b', 'rickbt'],
  armi: ['armi1b', 'armi1t', 'armi2b', 'armi2t', 'armi3b', 'armi3t', 'armi3b', 'armi3t'],
  bar: ['bar1b', 'bar1t', 'bar2b', 'bar2t', 'bar3b', 'bar3t', 'bar3b', 'bar3t'],
  meil: ['meil1b', 'meil1t', 'meil2b', 'meil2t', 'meil3b', 'meil3t', 'meil3b', 'meil3t'],
  enlike: ['enli1b', 'enli1t', 'enli2b', 'enli2t', 'enli3b', 'enli3t', 'enli3b', 'enli3t'],
  aris: ['aris1b', 'aris1t', 'aris2b', 'aris2t', 'aris3b', 'aris3t', 'aris3b', 'aris3t'],
  sha: ['sha1b', 'sha1t', 'sha2b', 'sha2t', 'sha3b', 'sha3t', 'sha3b', 'sha3t'],
  dov: ['dov1b', 'dov1t', 'dov2b', 'dov2t', 'dov3b', 'dov3t', 'dov3b', 'dov3t'],
  varcu: ['varcu1b', 'varcu1t', 'varcu2b', 'varcu2t', 'varcu3b', 'varcu3t', 'varcu3b', 'varcu3t'],
  snaik: ['snaik1b', 'snaik1t', 'snaik2b', 'snaik2t', 'snaik3b', 'snaik3t', 'snaik4b', 'snaik4t'],
};

const BOX_ACTIONS = ['fstand', 'bstand', 'lstand', 'rstand', 'fopened', 'bopened', 'lopened', 'ropened'];
const SWITCH_STAND = ['fstand', 'bstand', 'lstand', 'rstand'];
const SWITCH_OPEN = ['fopened', 'bopened', 'lopened', 'ropened'];

// UserFlag
const OBJECT_COMMANDS = new Set(['door', 'switch', 'button', 'movetile', 'anibg', 'cloud']);

export function roleForUserFlags(flags) {
  if (typeof flags !== 'number') return 'npcs';
  if ((flags & 3) === 2 || (flags & 0x70) === 0x10 || (flags & 0x200000)) return 'characters';
  if ((flags & 3) === 1) return 'enemies';
  return 'npcs';
}

export function roleForCommand(c) {
  const { cmd } = c;
  if (cmd === 'user' || cmd === 'talker' || cmd === 'user0') return roleForUserFlags(c.flags);
  if (cmd === 'box' || cmd === 'box0') return 'chests';
  if (cmd === 'boss') return 'enemies';
  if (OBJECT_COMMANDS.has(cmd)) return 'objects';
  return null;
}

function conv(tok, typ) {
  if (typ === 's') return tok;
  if (typ === 'x') return /^[+-]?(0x)?[0-9a-f]+$/i.test(tok) ? parseInt(tok, 16) : tok;
  return /^[+-]?\d+$/.test(tok) ? parseInt(tok, 10) : tok;
}

export function parseScenes(text) {
  text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const scenes = {};
  let cur = null;
  text.split('\n').forEach((raw, i) => {
    const lineno = i + 1;
    const line = raw.trim();
    if (!line) return;
    if (line.startsWith('#')) {
      const name = words(line.slice(1))[0] || '';
      cur = { name, line: lineno, commands: [] };
      scenes[name] = cur;
      return;
    }
    if (!cur) return;
    if (line.startsWith(';')) { cur.commands.push({ cmd: ';', text: line, line: lineno }); return; }
    const toks = words(line.split(';')[0]);
    if (!toks.length) return;
    const [cmd, ...args] = toks;
    const entry = { cmd, line: lineno, text: line };
    if (cmd === 'if') {
      const a = args[0] ?? '0';
      entry.negate = a.startsWith('!');
      entry.flag = parseInt(a.replace(/\D/g, '') || '0', 10);
    } else if (SCHEMAS[cmd]) {
      SCHEMAS[cmd].forEach(([f, t], k) => { if (k < args.length) entry[f] = conv(args[k], t); });
    } else if (cmd !== 'elseif' && cmd !== 'endif') entry.unknown = true;
    cur.commands.push(entry);
  });
  for (const s of Object.values(scenes)) {
    const meta = {};
    for (const c of s.commands) {
      if (['map', 'type', 'music', 'viewport', 'magic', 'command', 'camera'].includes(c.cmd) && !(c.cmd in meta)) {
        meta[c.cmd] = 'tmp' in c ? c.tmp : 'value' in c ? c.value : 'track' in c ? c.track : null;
      }
    }
    s.meta = meta;
  }
  return scenes;
}

export function evaluate(scene, flags = {}, showAll = false) {
  flags = { ...flags };
  const out = [];
  const stack = [];
  let executing = true;
  for (const c of scene.commands) {
    const { cmd } = c;
    if (cmd === ';') continue;
    if (cmd === 'if') {
      const val = flags[c.flag] ?? 0;
      const take = (val !== 0) !== c.negate;
      stack.push([executing, take, (c.negate ? '!' : '') + c.flag]);
      executing = executing && take;
      continue;
    }
    if (cmd === 'elseif') {
      if (stack.length) {
        const [parent, taken, desc] = stack[stack.length - 1];
        stack[stack.length - 1] = [parent, true, 'not ' + desc];
        executing = parent && !taken;
      }
      continue;
    }
    if (cmd === 'endif') { if (stack.length) executing = stack.pop()[0]; continue; }
    const cond = stack.map((s) => s[2]);
    const active = executing || showAll;
    if (executing && cmd === 'check') flags[c.flag] = c.value;
    out.push({ ...c, active, live: executing, cond });
  }
  return out;
}

export function characterAct(name, outfit, town) {
  const acts = CHARACTER_ACTS[name];
  if (!acts) return null;
  outfit = Math.max(0, Math.min(outfit, 3));
  return acts[outfit * 2 + (town ? 1 : 0)] + '.act';
}

export function drawables(cmds, mapType, outfits, townOverride = null) {
  const town = townOverride == null ? mapType === 1 : townOverride;
  const objs = [];
  const n = (v) => (typeof v === 'number' ? v : 0);
  for (const c of cmds) {
    if (!c.active) continue;
    const { cmd } = c;
    const o = { cmd, line: c.line, text: c.text, cond: c.cond, live: c.live };
    const x = n(c.x); const y = n(c.y);
    if (cmd === 'user' || cmd === 'talker' || cmd === 'user0') {
      let act = c.act || '';
      if (!act.toLowerCase().endsWith('.act')) { o.character = act; act = characterAct(act, outfits[act] || 0, town) || act; }
      Object.assign(o, { kind: 'unit', act, action: 'stand', px: (x + 1) * 16, py: (y + 1) * 16, depth: y * 16 + 0x1f0,
        shadowDepth: y * 16 + 0x1e0, dir: null, flags: c.flags ?? null });
    } else if (cmd === 'box0' || cmd === 'box') {
      Object.assign(o, { kind: 'object', act: c.act, action: BOX_ACTIONS[mod(n(c.dir), 8)], px: (x + 1) * 16, py: (y + 1) * 16,
        depth: (y + 1) * 16 + 0x1e0, shadowDepth: (y + 1) * 16 });
    } else if (cmd === 'door') {
      Object.assign(o, { kind: 'object', act: c.act, action: 'fstand', px: (x + 1) * 16, py: (y + 1) * 16, depth: (y + 1) * 16 + 0x1e0, shadowDepth: (y + 1) * 16 });
    } else if (cmd === 'switch') {
      const d = mod(n(c.dir), 4);
      Object.assign(o, { kind: 'object', act: c.act, action: SWITCH_STAND[d], altAction: SWITCH_OPEN[d], px: (x + 1) * 16, py: (y + 1) * 16,
        depth: (y + 1) * 16 + 0x1e0, shadowDepth: (y + 1) * 16 });
    } else if (cmd === 'button') {
      Object.assign(o, { kind: 'object', act: c.act, action: SWITCH_STAND[mod(n(c.dir), 4)], px: (x + 1) * 16, py: (y + 1) * 16, depth: (y + 1) * 16 });
    } else if (cmd === 'movetile') {
      Object.assign(o, { kind: 'object', act: c.act, action: 'stand', px: x * 16 + 16, py: y * 16 + 16, depth: y * 16 + 16 });
    } else if (cmd === 'anibg') {
      const layer = n(c.layer);
      const off = layer === 0 ? 0 : layer === 1 ? 30 : 60;
      Object.assign(o, { kind: 'anim', act: c.act, action: c.action, px: x * 16, py: y * 16, depth: (y + off) * 16 });
    } else if (cmd === 'boss') {
      Object.assign(o, { kind: 'object', act: c.act, action: 'stand1', px: (x + 1) * 16, py: (y + 1) * 16, depth: (y + 1) * 16 + 0x3c0 });
    } else if (cmd === 'gate' || cmd === 'gate0' || cmd === 'rect') {
      Object.assign(o, { kind: 'area', x1: (n(c.x1) + 1) * 16, y1: (n(c.y1) + 1) * 16, x2: (n(c.x2) + 2) * 16, y2: (n(c.y2) + 2) * 16,
        target: c.scene ?? null, script: c.script ?? null });
    } else if (cmd === 'item') {
      Object.assign(o, { kind: 'marker', px: (x + 1) * 16, py: (y + 1) * 16, label: `item ${c.item ?? 'None'}` });
    } else if (cmd === 'cloud') {
      Object.assign(o, { kind: 'marker', px: (n(c.x1) + 1) * 16, py: (n(c.y1) + 1) * 16, act: c.act ?? null, label: `cloud ${c.spr ?? 'None'}` });
    } else continue;
    objs.push(o);
  }
  return objs;
}
