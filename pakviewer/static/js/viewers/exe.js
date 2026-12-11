import { h, clear, put, kv } from '../core/ui.js';
import { hexPanel } from './hex.js';

export default {
  id: 'exe',
  render(el, view) {
    const x = view.exe;
    const strings = h('pre', { class: 'strings' }, x.strings.join('\n'));
    const filter = h('input', { type: 'search', placeholder: `Filter ${x.strings.length} strings…`, oninput: () => {
      const q = filter.value.toLowerCase();
      strings.textContent = x.strings.filter((s) => s.toLowerCase().includes(q)).join('\n');
    } });
    put(clear(el), 
      kv([['Format', x.format], x.machine && ['Machine', x.machine], x.entry && ['Entry point', x.entry],
        x.image_base && ['Image base', x.image_base], x.timestamp && ['Link time', new Date(x.timestamp * 1000).toISOString()]]),
      x.sections ? h('table', { class: 'grid' }, h('tr', {}, ['Section', 'VA', 'Virtual size', 'Raw size', 'Raw ptr'].map((t) => h('th', {}, t))),
        x.sections.map((s) => h('tr', {}, [s.name, s.va, s.vsize, s.rsize, s.rptr].map((t) => h('td', {}, t))))) : null,
      h('details', {}, h('summary', {}, 'Strings'), filter, strings),
      h('details', {}, h('summary', {}, 'Hex'), hexPanel(view)));
  },
};
