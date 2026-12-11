// .spr viewer: every frame drawn with its own palette and shadow, anchor marked.
import { h, clear, put, select, checkbox, button } from '../core/ui.js';
import { BACKGROUNDS, buildFrame, crosshair, makeCanvas, paintBackground, paletteCanvas } from '../lib/gfx.js';

export function frameGallery(frames, { onpick, scale = 2, bg = 'checker', shadows = true, anchors = false, labels, perRow } = {}) {
  const wrap = h('div', { class: 'frames', style: perRow ? { gridTemplateColumns: `repeat(${perRow}, max-content)` } : {} });
  frames.forEach((fr, i) => {
    const b = buildFrame(fr);
    const pad = 2;
    const c = makeCanvas(b.w + pad * 2, b.h + pad * 2);
    const cx = c.getContext('2d');
    paintBackground(cx, c.width, c.height, bg);
    if (shadows && b.shadow) cx.drawImage(b.shadow, pad, pad);
    cx.drawImage(b.solid, pad, pad);
    if (anchors) crosshair(cx, fr.ax + pad, fr.ay + pad, '#ff3b3b', 3);
    c.style.width = `${c.width * scale}px`;
    c.classList.add('pixelated');
    const card = h('div', { class: 'card', title: `frame ${i}: ${fr.w}×${fr.h}, anchor ${fr.ax},${fr.ay}, ${fr.colors} colours${fr.ownPalette ? '' : ' (inherited palette)'}` },
      c, h('div', {}, labels ? labels(i) : `#${i}`));
    if (onpick) card.addEventListener('click', () => onpick(i, card));
    wrap.append(card);
  });
  return wrap;
}

export default {
  id: 'sprite',
  render(el, view, app) {
    const spr = view.sprite;
    let bg = 'checker'; let shadows = true; let anchors = false; let scale = 2;
    const detail = h('div', { class: 'detail' });
    const galleryHost = h('div');
    const draw = () => {
      put(clear(galleryHost), frameGallery(spr.frames, { bg, shadows, anchors, scale, onpick: (i, card) => {
        galleryHost.querySelectorAll('.card').forEach((c) => c.classList.remove('active'));
        card.classList.add('active');
        const f = spr.frames[i];
        put(clear(detail), 
          h('div', {}, `Frame #${i}: ${f.w}×${f.h}, anchor (${f.ax}, ${f.ay}), ${f.ownPalette ? `${f.colors} palette entries` : 'palette inherited from previous frame'}`),
          paletteCanvas(f.palette, Math.max(f.colors, 2)));
      } }));
    };
    const used = spr.usedBy || [];
    put(clear(el), 
      h('div', { class: 'toolbar' },
        h('span', {}, `${spr.frameCount} frames`),
        h('label', {}, 'Background ', select(Object.entries(BACKGROUNDS), bg, (v) => { bg = v; draw(); })),
        h('label', {}, 'Scale ', select([1, 2, 3, 4], scale, (v) => { scale = +v; draw(); })),
        checkbox('Shadows', shadows, (v) => { shadows = v; draw(); }),
        checkbox('Anchors', anchors, (v) => { anchors = v; draw(); })),
      used.length ? h('div', { class: 'links' }, 'Used by: ', used.map((a) => h('span', {},
        h('a', { href: '#', onclick: (e) => { e.preventDefault(); app.openFile(a); } }, a), ' ',
        button('▶ animate', () => app.openSmart('acts', a), { class: 'tiny' }), ' '))) :
        h('div', { class: 'muted' }, 'No .act file references this sprite.'),
      detail, galleryHost);
    draw();
  },
};
