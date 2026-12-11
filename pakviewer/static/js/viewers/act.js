// .act viewer: parsed header/actions/properties, source text, and an inline animation preview.
import { api } from '../core/api.js';
import { h, clear, put, kv, button, message } from '../core/ui.js';
import { AnimationPlayer } from '../lib/player.js';
import { textPanel } from './text.js';

export default {
  id: 'act',
  render(el, view, app) {
    const a = view.act;
    const preview = h('div');
    const table = h('table', { class: 'grid' },
      h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'Steps'), h('th', {}, 'Frame sequence')),
      a.actions.map((x) => h('tr', {}, h('td', {}, x.name), h('td', {}, x.frames.length), h('td', { class: 'mono' }, x.frames.join(' ')))));
    const props = Object.keys(a.props).length ? h('table', { class: 'grid' },
      h('tr', {}, h('th', {}, 'Property'), h('th', {}, 'Values')),
      Object.entries(a.props).map(([k, v]) => h('tr', {}, h('td', {}, '@' + k), h('td', { class: 'mono' }, v.join(' '))))) : null;
    put(clear(el), 
      kv([
        ['Sprite sheet', a.sprExists ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); app.openFile(a.spr); } }, a.spr) : `${a.spr} (missing)`],
        ['Act offset (dx, dy)', `${a.dx}, ${a.dy}`],
        ['Frames per direction', a.framesPerDir || '0 (single direction)'],
      ]),
      a.warnings.length ? message(a.warnings.join('\n'), 'warn') : null,
      h('div', { class: 'toolbar' },
        button('▶ Preview animation here', async () => {
          put(clear(preview), h('div', { class: 'loading' }, 'Loading sprite…'));
          const data = await api.act(view.name);
          if (!data.sprite) { put(clear(preview), message('Sprite sheet not found', 'warn')); return; }
          const p = new AnimationPlayer(data, { zoom: 2 });
          put(clear(preview), p.root);
        }),
        button('Open in Smart browser', () => app.openSmart('acts', view.name)),
        button('Edit a copy', () => app.openEditor('act', view.name))),
      preview, table, props,
      h('details', {}, h('summary', {}, 'Source text'), textPanel(view.text, { app })));
  },
};
