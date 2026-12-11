// Plugin registries. Tabs and viewers register themselves here; app.js wires them up.
//
//   registerTab({ id, title, order, mount(el, app), activate?(args) })
//   registerViewer({ id, render(el, view, app) -> optional cleanup fn })
//
// A viewer id matches the `viewer` field the server returns for a file
// (see pakviewer/formats/*.py).

const tabs = [];
const viewers = new Map();
const listeners = new Map();

export function registerTab(tab) {
  tabs.push(tab);
  tabs.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}
export function getTabs() { return tabs; }

export function registerViewer(v) { viewers.set(v.id, v); }
export function getViewer(id) { return viewers.get(id) || viewers.get('hex'); }
export function viewerIds() { return [...viewers.keys()]; }

// tiny event bus
export function on(evt, fn) {
  if (!listeners.has(evt)) listeners.set(evt, new Set());
  listeners.get(evt).add(fn);
  return () => listeners.get(evt).delete(fn);
}
export function emit(evt, ...args) {
  for (const fn of listeners.get(evt) || []) {
    try { fn(...args); } catch (e) { console.error(e); }
  }
}
