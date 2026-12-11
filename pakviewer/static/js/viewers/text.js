// Text viewer with line numbers, section index (#name), search and links to referenced files.
import { h, clear, put, button } from '../core/ui.js';

function esc(s) { return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]); }

export function textPanel(text, { links = [], sections = [], app, name } = {}) {
  const linkSet = new Set(links);
  const lines = text.split('\n');
  const body = h('div', { class: 'textbody' });
  const re = /([\w\-]+\.(?:act|spr|tmp|snd|pcm|mv|bmp|txt|fnt))/gi;
  const html = lines.map((l, i) => {
    let s = esc(l);
    if (linkSet.size) s = s.replace(re, (m) => (linkSet.has(m.toLowerCase()) ? `<a href="#" data-file="${m}">${m}</a>` : m));
    if (/^\s*;/.test(l)) s = `<span class="cmt">${s}</span>`;
    else if (l.startsWith('#')) s = `<span class="sec">${s}</span>`;
    return `<div class="ln" data-line="${i + 1}"><span class="no">${i + 1}</span><span class="tx">${s || ' '}</span></div>`;
  }).join('');
  body.innerHTML = html;
  body.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-file]');
    if (a) { e.preventDefault(); app?.openFile(a.dataset.file); }
  });
  const goto = (line) => {
    const el = body.querySelector(`.ln[data-line="${line}"]`);
    if (el) { el.scrollIntoView({ block: 'start' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1200); }
  };
  const find = h('input', { type: 'search', placeholder: 'Find…' });
  let lastHit = 0;
  find.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const q = find.value.toLowerCase();
    if (!q) return;
    for (let k = 1; k <= lines.length; k++) {
      const i = (lastHit + k) % lines.length;
      if (lines[i].toLowerCase().includes(q)) { lastHit = i; goto(i + 1); return; }
    }
  });
  const isScene = /^scene\.txt$/i.test(name || '');
  const secList = sections.length ? h('div', { class: 'sections' },
    h('input', { type: 'search', placeholder: `${sections.length} sections…`, oninput: (e) => {
      const q = e.target.value.toLowerCase();
      secList.querySelectorAll('.secrow').forEach((r) => { r.style.display = r.dataset.n.includes(q) ? '' : 'none'; });
    } }),
    sections.map((s) => h('div', { class: 'secrow', dataset: { n: s.name.toLowerCase() } },
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); goto(s.line + 1); } }, '#' + s.name),
      isScene && app ? button('scene ▸', () => app.openSmart('scenes', s.name), { class: 'tiny', title: 'Show this scene on its map' }) : null))) : null;
  const root = h('div', { class: 'textview' },
    h('div', { class: 'toolbar' }, find, h('span', { class: 'muted' }, `${lines.length} lines${links.length ? ` · ${links.length} linked files` : ''}`)),
    h('div', { class: 'textcols' }, secList, body));
  root.goto = goto;
  return root;
}

export default {
  id: 'text',
  render(el, view, app) {
    put(clear(el), textPanel(view.text, { links: view.links, sections: view.sections, app, name: view.name }));
  },
};
