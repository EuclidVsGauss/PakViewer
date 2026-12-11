// Small DOM helpers shared by all modules.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }

// append children, skipping null/false (native append() would insert the text "null")
export function put(el, ...kids) {
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function fmtSize(n) {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function fmtTime(s) {
  if (!isFinite(s)) return '0:00';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

export function select(options, value, onchange, attrs = {}) {
  const el = h('select', attrs, options.map((o) => {
    const [v, label] = Array.isArray(o) ? o : [o, o];
    return h('option', { value: v, selected: String(v) === String(value) }, label);
  }));
  // Run the handler after the event: handlers often re-render the view the select is in (the Version
  // select of the raw browser), and Safari's tab crashes when a <select> is removed from the page while its
  // native menu is still dispatching the change.
  el.addEventListener('change', () => {
    const v = el.value;
    el.blur();
    setTimeout(() => onchange(v), 0);
  });
  return el;
}

export function checkbox(label, checked, onchange, attrs = {}) {
  const input = h('input', { type: 'checkbox', checked });
  input.addEventListener('change', () => onchange(input.checked));
  return h('label', { class: 'check', ...attrs }, input, label);
}

export function button(label, onclick, attrs = {}) {
  return h('button', { type: 'button', onclick, ...attrs }, label);
}

export function toolbar(...items) { return h('div', { class: 'toolbar' }, ...items); }

export function kv(rows) {
  return h('table', { class: 'kv' }, rows.filter(Boolean).map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v))));
}

export function message(text, kind = 'info') { return h('div', { class: `msg ${kind}` }, text); }

export function loading(text = 'Loading…') { return h('div', { class: 'loading' }, text); }

let toastTimer;
export function toast(text, kind = 'info') {
  let el = document.getElementById('toast');
  if (!el) { el = h('div', { id: 'toast' }); document.body.append(el); }
  el.className = `show ${kind}`;
  el.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, 3500);
}

export function download(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// Sub-navigation (vertical list of sections inside a tab)
export function subnav(items, onpick) {
  const nav = h('nav', { class: 'subnav' });
  const btns = items.map((it) => {
    const b = h('button', { type: 'button', onclick: () => pick(it.id) }, it.title);
    b.dataset.id = it.id;
    nav.append(b);
    return b;
  });
  function pick(id) {
    btns.forEach((b) => b.classList.toggle('active', b.dataset.id === id));
    onpick(id);
  }
  nav.pick = pick;
  return nav;
}

// Filterable list with a search box. rows: [{key, label, sub?, title?}]
export function filterList({ placeholder = 'Filter…', onpick, render } = {}) {
  const input = h('input', { type: 'search', placeholder, class: 'filter' });
  const list = h('div', { class: 'list' });
  const root = h('div', { class: 'filterlist' }, input, list);
  let rows = [];
  let active = null;
  const draw = () => {
    clear(list);
    const q = input.value.toLowerCase();
    let shown = 0;
    for (const r of rows) {
      if (q && !(r.key + ' ' + (r.search || '')).toLowerCase().includes(q)) continue;
      if (shown++ > 3000) { list.append(h('div', { class: 'more' }, 'Refine the filter to see more…')); break; }
      const el = render ? render(r) : h('div', { class: 'row' }, h('span', {}, r.label ?? r.key),
        r.sub ? h('span', { class: 'sub' }, r.sub) : null);
      el.classList.add('row');
      if (r.key === active) el.classList.add('active');
      el.title = r.title || r.key;
      el.addEventListener('click', () => { active = r.key; draw(); onpick?.(r); });
      list.append(el);
    }
  };
  input.addEventListener('input', draw);
  root.setRows = (rs) => { rows = rs; draw(); };
  root.setActive = (k) => { active = k; draw(); };
  root.input = input;
  return root;
}

// Zoomable, pannable canvas host
export function zoomHost(canvas, { zoom = 1, onzoom } = {}) {
  const wrap = h('div', { class: 'zoomhost' }, canvas);
  let z = zoom;
  wrap.listeners = [];
  const apply = () => {
    canvas.style.width = `${canvas.width * z}px`;
    canvas.style.height = `${canvas.height * z}px`;
    onzoom?.(z);
    wrap.listeners.forEach((f) => f(z));
  };
  wrap.setZoom = (nz) => { if (!Number.isFinite(nz)) return; z = Math.max(0.125, Math.min(16, nz)); apply(); };
  wrap.getZoom = () => z;
  // largest zoom (whole steps from 1x up, max 8x) that shows the whole canvas in w x h pixels
  wrap.fit = (w, h) => {
    if (!(w > 0) || !(h > 0)) return;
    const f = Math.min(w / Math.max(1, canvas.width), h / Math.max(1, canvas.height));
    wrap.setZoom(f >= 1 ? Math.min(8, Math.floor(f)) : f >= 0.5 ? 0.5 : 0.25);
  };
  wrap.refresh = apply;
  wrap.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const fx = (e.clientX - rect.left) / rect.width;
    const fy = (e.clientY - rect.top) / rect.height;
    wrap.setZoom(z * (e.deltaY < 0 ? 1.25 : 0.8));
    const r2 = canvas.getBoundingClientRect();
    wrap.scrollLeft += (r2.left + fx * r2.width) - e.clientX;
    wrap.scrollTop += (r2.top + fy * r2.height) - e.clientY;
  }, { passive: false });
  // drag to pan (middle button, or Alt + left button); window listeners only live during a drag
  wrap.addEventListener('mousedown', (e) => {
    if (e.button !== 1 && !(e.button === 0 && e.altKey)) return;
    const drag = { x: e.clientX, y: e.clientY, l: wrap.scrollLeft, t: wrap.scrollTop };
    const move = (ev) => {
      wrap.scrollLeft = drag.l - (ev.clientX - drag.x);
      wrap.scrollTop = drag.t - (ev.clientY - drag.y);
    };
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    e.preventDefault();
  });
  apply();
  return wrap;
}

export function zoomControls(host, steps = [0.25, 0.5, 1, 2, 3, 4, 6, 8], { labels = false, fit } = {}) {
  const sel = select(steps.map((s) => [s, `${s * 100}%`]), host.getZoom(), (v) => host.setZoom(+v));
  const sync = (z) => {
    if (![...sel.options].some((o) => +o.value === z)) {
      [...sel.options].filter((o) => o.dataset.custom).forEach((o) => o.remove());
      const o = h('option', { value: z, dataset: { custom: '1' } }, `${Math.round(z * 100)}%`);
      sel.append(o);
    }
    sel.value = String(z);
  };
  host.listeners?.push(sync);
  sync(host.getZoom());
  // step through the list (zoom in/out from the current level, even when it is not a listed step)
  const next = (dir) => {
    const z = host.getZoom();
    const cand = dir > 0 ? steps.find((s) => s > z + 1e-9) : [...steps].reverse().find((s) => s < z - 1e-9);
    host.setZoom(cand ?? z);
  };
  return h('span', { class: 'zoomctl' },
    button(labels ? '− Zoom out' : '−', () => next(-1), { title: 'Zoom out (Ctrl+wheel)' }),
    sel,
    button(labels ? '+ Zoom in' : '+', () => next(1), { title: 'Zoom in (Ctrl+wheel)' }),
    fit ? button('Fit', fit, { title: 'Zoom so the whole canvas is visible' }) : null);
}
