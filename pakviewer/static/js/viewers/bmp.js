import { h, clear, put, checkbox, kv, zoomHost, zoomControls } from '../core/ui.js';
import { b64bytes, makeCanvas, paletteCanvas, RGB565_RGBA } from '../lib/gfx.js';

export default {
  id: 'bmp',
  render(el, view) {
    const b = view.bmp;
    if (b.error) { put(clear(el), h('div', { class: 'msg warn' }, b.error)); return; }
    const pix = b64bytes(b.pixels);
    const c = makeCanvas(b.w, b.h);
    let transparent = /mark/i.test(view.name);
    const draw = () => {
      const img = new ImageData(b.w, b.h);
      const d = new Uint32Array(img.data.buffer);
      for (let i = 0; i < pix.length; i++) d[i] = transparent && pix[i] === 0 ? 0 : RGB565_RGBA[b.palette[pix[i]]];
      c.getContext('2d').putImageData(img, 0, 0);
    };
    draw();
    const host = zoomHost(c, { zoom: 2 });
    put(clear(el), 
      kv([['Size', `${b.w}×${b.h}`], ['Bits per pixel', b.bpp], ['Palette entries', b.colors]]),
      h('div', { class: 'toolbar' }, zoomControls(host),
        checkbox('Index 0 transparent (as DecodeSolidSprite does for mark2.bmp)', transparent, (v) => { transparent = v; draw(); })),
      host, h('div', {}, 'Palette'), paletteCanvas(b.palette, b.colors || 256, 12));
  },
};
