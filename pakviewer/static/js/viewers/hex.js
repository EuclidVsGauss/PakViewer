import { api } from '../core/api.js';
import { h, clear, put, button } from '../core/ui.js';
import { b64bytes } from '../lib/gfx.js';

const PAGE = 4096;

export function hexDump(bytes, base) {
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const row = bytes.subarray(i, i + 16);
    let hex = ''; let asc = '';
    for (let j = 0; j < 16; j++) {
      if (j < row.length) {
        hex += row[j].toString(16).padStart(2, '0') + (j === 7 ? '  ' : ' ');
        asc += row[j] >= 32 && row[j] < 127 ? String.fromCharCode(row[j]) : '.';
      } else hex += j === 7 ? '    ' : '   ';
    }
    lines.push(`${(base + i).toString(16).padStart(8, '0')}  ${hex} ${asc}`);
  }
  return lines.join('\n');
}

// Paged hex view; reused by other viewers for their "raw" section.
export function hexPanel(view) {
  const pre = h('pre', { class: 'hex' });
  const pos = h('input', { type: 'text', value: '0', size: 10, title: 'Offset (hex with 0x, or decimal)' });
  const info = h('span', { class: 'muted' });
  let offset = 0;
  async function load(off) {
    offset = Math.max(0, Math.min(off, Math.max(0, view.size - 1)));
    offset -= offset % 16;
    const r = await api.hex(view.name, offset, PAGE, view.sourceOverride);
    pre.textContent = hexDump(b64bytes(r.chunk), offset);
    pos.value = '0x' + offset.toString(16);
    info.textContent = `${offset}–${Math.min(offset + PAGE, r.length)} of ${r.length} bytes`;
  }
  pos.addEventListener('change', () => load(parseInt(pos.value, pos.value.startsWith('0x') ? 16 : 10) || 0));
  const bar = h('div', { class: 'toolbar' },
    button('⇤', () => load(0)), button('◀', () => load(offset - PAGE)), pos,
    button('▶', () => load(offset + PAGE)), button('⇥', () => load(view.size - PAGE)), info);
  load(0);
  return h('div', { class: 'hexpanel' }, bar, pre);
}

export default {
  id: 'hex',
  render(el, view) {
    put(clear(el), hexPanel(view));
  },
};
