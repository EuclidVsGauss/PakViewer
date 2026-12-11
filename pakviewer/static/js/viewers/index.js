// Registers every built-in viewer. To support a new file type, add a viewer module and
// import it here; its `id` must match the `viewer` of the Python FormatHandler.
import { registerViewer } from '../core/registry.js';
import hex from './hex.js';
import text from './text.js';
import exe from './exe.js';
import sprite from './sprite.js';
import act from './act.js';
import map from './map.js';
import audio from './audio.js';
import movie from './movie.js';
import bmp from './bmp.js';
import font from './font.js';
import save from './save.js';
import ico from './ico.js';

[hex, text, exe, sprite, act, map, audio, movie, bmp, font, save, ico].forEach(registerViewer);
