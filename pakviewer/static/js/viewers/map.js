import { h, clear, put, button } from '../core/ui.js';
import { MapView } from '../lib/mapview.js';

export default {
  id: 'map',
  render(el, view, app) {
    const mv = new MapView(view.map, { title: view.name });
    const scenes = view.map.scenes || [];
    put(clear(el), 
      scenes.length ? h('div', { class: 'links' }, 'Used by scenes: ', scenes.map((s) =>
        h('span', {}, button(`#${s} ▸`, () => app.openSmart('scenes', s), { class: 'tiny', title: 'Show the scene with its units and objects' }), ' ')))
        : h('div', { class: 'muted' }, 'No scene in scene.txt uses this map.'),
      mv.root);
  },
};
