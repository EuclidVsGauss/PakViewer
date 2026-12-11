# PakViewer

An app for browsing, previewing and editing the data files of *Hazard*. 

No game data is included: bring your own copy of the game.

There are three ways to use it:

- **On the web** at <https://euclidvsgauss.github.io/PakViewer/>: nothing to install; Drag and drop .pak and .sav files 
or pick your game folder in the Files tab. Your files stay on your computer.
- **Locally with the Flask app** (below): the same viewer, reading a game folder directly.
- **As an MCP server for AI agents** (see [MCP server for agents](#mcp-server-for-agents)): this needs
  the download; the web page cannot act as one.

## Screenshots

**Animations:** an act played with its sprite sheet, with the action, the 8 directions, play once or
loop, frame stepping, shadow, anchor and frame-bound overlays.

![Animations: want2-3.act playing its stand action](screenshots/animations.png)

**Bestiary:** every enemy with its stats, resistances and drop chances, sortable by any column.

![Bestiary: enemy stats, resistances and drop tables](screenshots/bestiary.png)

**Scenes:** a scene from `scene.txt` composed onto its map, with units, objects, gates, layer toggles
and collision / line-of-sight overlays.

![Scenes: scene hd1 composed onto its map](screenshots/scenes.png)


## Running it locally

Requires Python 3.9 or newer (`item_compiler.py` needs 3.11). Paths in this README such as
`formats/sprite.py` or `static/js/...` are inside the `pakviewer/` package folder.

```sh
pip install -r requirements.txt
python run.py                                     # no game folder: add the files in the browser
python run.py --game-dir /path/to/game            # loads every *.pak and hpatch.NNN in the folder
python run.py --game-dir ... --exclude hpatch.002
python run.py --game-dir ... --only hazard.pak music.pak
# then open http://127.0.0.1:5000
```

The archives load in engine order: `visual.pak`, `hazard.pak`, `music.pak`, `hpatch.001`,
`hpatch.002`, then any other `*.pak`
alphabetically. Later archives override earlier ones. You can switch paks on and off in the top bar while the app runs.
Loose files in the game folder (such as `hazard.sav`) sit above the paks, because the engine
opens a loose file before searching the paks. When an entry exists in more than one place,
the raw view lets you pick which version to show.

A C compiler is optional. If `cc` is available, LZSS and ADPCM decoding are compiled into
`.cache/` (next to `run.py`, which also holds the decoded audio and movie cache) on first use,
which makes them about 100× faster. Without a compiler the
pure-Python code runs instead. Set `PAKVIEWER_NO_NATIVE=1` to force the Python code.

## Two data sources

The **Files** tab picks where the data comes from:

- **Server folder**: the `--game-dir` the server was started with (parsed by the Python code).
- **Files in this browser**: drop files or a whole game folder on the page, or use *Choose
  files…* / *Choose a folder…*. A filter decides what is kept: only the game files
  (`visual.pak`, `hazard.pak`, `music.pak`, `hpatch.001`, `hpatch.002`, `hazard.sav`), any
  `*.pak` / `*.sav` / `hpatch.*`, or every file (loose files then override archive entries, like
  files next to the game). The files are **not uploaded**: `static/js/local/` is a JavaScript
  port of the parsers that reads them in the page with `Blob.slice`, so even the 180 MB archives
  are only read entry by entry. The list is forgotten when the page reloads. In this mode the
  editor workspace is kept in the browser's IndexedDB and built paks are downloaded.

Without `--game-dir` the app starts in browser mode.

## Static hosting (no server)

The browser mode needs no server at all, so the viewer can also be published as a static site:

```sh
python build_static.py              # writes dist/: index.html + static/
python -m http.server -d dist       # try it locally at http://127.0.0.1:8000
```

`dist/` works from any path and on any static host. At startup the page asks the Flask API for a
game folder; on a static host that request fails and the page opens in "Files in this browser"
mode, so visitors use their own game files and nothing is uploaded. The repository's workflow
`.github/workflows/pages.yml` publishes it to GitHub Pages on every push to `main` that touches the
front end (one-time setup: Settings → Pages → Source: *GitHub Actions*).

## Tabs

| Tab | What it does |
|---|---|
| **Files** | Data source (server folder or browser files), drop zone, file/folder pickers and the list of added files (enable, remove, load order). |
| **Raw files** | Lists every entry in the enabled paks and the workspace, with a viewer for each format, a hex view and a download button. |
| **Smart browser** | Shows linked data. Animations: an act played with its sprite (action, 8 directions, play once, loop, step, rewind, tick speed; the zoom fits the whole animation), grouped by how scene.txt and script-e.txt place it: characters (playable), enemies and npcs by the `UserFlag` side/kind of their `user`/`talker`/`user0` lines (`boss` counts as an enemy), chests (`box`/`box0`), objects (`door`, `switch`, `button`, `movetile`, `anibg`, `cloud`), effects (`%d.act`) and unplaced. Bestiary: every act placed as an enemy, in a table sortable by any column: the stand sprite facing south, name, HP with the other stats and the spell (`@hp`, `@mp`, `@power`, `@speed`, `@tohit`, `@eye`, `@guard`, `@addexp`, `@magic`), the non-zero resistances per element (Immune at 100%; lightning is read but ignored by the original engine), and the drop table (`@item`: one entry is picked at random on death, only for units placed with `DROPS_ITEM`) with each item's chance. Sprite sheets, grouped by direction, and exported as one PNG in which every frame's centre of mass (its anchor, or the centroid of its pixels) sits on the same point of a grid cell, either one row per direction, one action per row (each direction on its own row) with the action's frame steps as columns, or a fixed number of columns (optional JSON with the grid and row labels). Maps: layers, background sprites shown separately, tile set. Scenes: scene.txt composed onto its map with every unit and object, if/elseif evaluated from game flags. Also sound effects, music, movies and save games (open a save's scene with its flags and spawn point). Save-game items are cast to the struct their `equipFlags` category selects (`ItemFlag::CATEGORY_MASK`: `InventoryItemStruct`, `InventoryItemWeapon`, …) with all their fields. |
| **Editor** | Animation & sprite editor: change an act, add actions, import PNG frames into a sprite sheet (quantised to the engine's palette, shadow and anchor format), reorder, duplicate or delete frames, set anchors. Map editor: paint ground tiles (one tile or a super tile, the original editor's multi-tile brushes) and cell attributes, flood fill, place / move / delete background sprites on their 3 layers, resize, undo, zoom in / out / fit (also + and − keys); the palette offers the map's own tiles and sprites and a library of every tile and background sprite of every `.tmp` (de-duplicated, filterable by map). Text editor. Workspace manager and patch-pak builder. |

Files saved in the editor go to `workspace/` next to `run.py` (`--workspace` changes it). That
folder acts like loose files next to the game: the engine opens a loose file before looking in the
paks. The **Workspace & patch pak** editor bundles workspace files into a pak, written to `output/`
beside the workspace. Name it `hpatch.001` or
`hpatch.002` so the engine loads it. The app never writes into the game folder.

## File formats

| Ext | Module | Notes |
|---|---|---|
| `.pak` | `archive/pak.py` | Trailer, directory, stored or LZSS entries (`archive/lzss.py`, with a compressor). |
| `.act` | `formats/sprite.py` | `spr dx dy framesPerDir`, then action lines, `@property` lines and `end`. |
| `.spr` | `formats/sprite.py` | RLE frames, each with its own RGB565 palette (an empty palette reuses the previous frame's). Index 0 is transparent, index 1 is a 50% shadow. Frames are stored direction-major. |
| `.tmp` | `formats/tmp.py` | 16×16 tiles, cell map, attributes (collision and sight), background sprites, placed instances on 3 depth layers. `encode_tmp` writes it back (byte-identical for all original maps). |
| `scene.txt` | `game/scene.py` | All 30 commands, if/elseif/endif, check, object placement rules. |
| `.snd` | `formats/audio.py` | Unsigned 8-bit mono. The sample rate comes from sfx.txt or visual.txt. |
| `.pcm` | `formats/audio.py` | IMA-style 4-bit ADPCM, served as WAV. |
| `.mv` | `formats/movie.py` | 640×160 delta-RLE frames with per-frame palettes. Decoded in the browser, timed by the soundtrack. |
| `.bmp`, `.fnt` | `formats/sprite.py` | 8-bit BMP; 8×16 (efont) and 16×16 (Korean) glyph sets. |
| `.sav` | `formats/save.py` | 7 `GameState` slots: party, stats, equipment, spells, inventory, gold, game flags, checksum. Items are read with the struct of their `ItemFlag` category. The flags link to the scenes and scripts that test them. The older save inside hazard.pak only gets its header decoded, because its layout isn't in the source. |
| `.exe` | `formats/generic.py` | PE header, sections, strings. |
| `.ico`, `.cur` | `formats/generic.py`, `viewers/ico.js` | Windows icon/cursor: directory parsed by the backends, PNG or DIB images (1–32 bit, AND mask) decoded in the browser. |
| other | `formats/generic.py` | Text or hex. Text is ASCII except Korean in Johab, the DOS-era Korean encoding (ASCII bytes stay ASCII; a Hangul syllable is two bytes; symbols and Hanja are the rows of KS X 1001 re-packed): the developers' notes in `item00.txt` and the dialogue of `script-e.txt` in `HazardKorean.pak`, whose editor stored lone jamo such as "ㄳ" in the symbol area, which Python's own `johab` codec rejects. Both backends therefore decode Johab themselves (`formats/generic.py`, `static/js/local/bytes.js`; browsers have no Johab decoder) and the text editor saves such files back byte-identically. |

## MCP server for agents

`mcp.py` is a small [MCP](https://modelcontextprotocol.io) server (stdio, standard library only,
no Flask) over the same Python parsers, so an AI agent can look things up and make files.

An MCP client starts the server as a program on your computer, so this needs the download: the
hosted web page cannot serve as an MCP server. The game files are read from your disk and are not
uploaded anywhere.

1. Get the code (no `pip install` needed for the MCP server):

   ```sh
   git clone https://github.com/USER/RevengePakViewer.git
   ```

2. Register it with your client, using absolute paths.

   **Claude Code:**

   ```sh
   claude mcp add hazard -- python3 /abs/path/to/<repo>/mcp.py --game-dir /path/to/game
   ```

   Add `--scope user` to make it available in every project instead of only the current one.

   **Claude Desktop and other clients** that use a JSON config (`claude_desktop_config.json`, etc.):

   ```json
   {
     "mcpServers": {
       "hazard": {
         "command": "python3",
         "args": ["/abs/path/to/<repo>/mcp.py", "--game-dir", "/path/to/game"]
       }
     }
   }
   ```

   On Windows use `python` (or the full path to `python.exe`) and paths like `C:\\Games\\Hazard`.

3. Restart the client (or run `/mcp` in Claude Code) and check that the `hazard` tools are listed.

Options: `--only hazard.pak music.pak` / `--exclude hpatch.002` choose the paks, `--workspace DIR`
and `--output DIR` move the created files and built paks. Instead of `--game-dir` you can set
`HAZARD_GAME_DIR`. If you move the code later, register the server again with the new path.

| Tools | |
|---|---|
| `list_files`, `describe`, `read_text`, `search_text`, `extract`, `items` | browse the paks, game folder and workspace |
| `get_act`, `export_sprite_sheet` | an act's frames and anchors; one PNG with every anchor on the same cell point (a row per direction) |
| `map_info`, `render_map`, `render_tileset` | map metadata with its super tiles; the map or its tile sheet as PNG |
| `import_sprite_sheet` | PNG sheet → `.spr` (+ `.act`), quantised to the engine's palette, shadow and anchor format |
| `map_from_png`, `write_map` | PNG → `.tmp`; create or edit a map with fill / set / stamp (super-tile brush) / attr / sprite ops |
| `write_text`, `workspace`, `build_patch_pak` | text files, workspace listing, patch pak in `output/` |

Created files go to the same `workspace/` as the web editor, and paks to `output/` (both next to
`mcp.py`). `export_sprite_sheet` returns the `frame_w`/`frame_h`/anchor to feed back into
`import_sprite_sheet`, and an unedited round trip gives the same pixels. PNG tools take `preview: true`
to return the image inline as well.

### Super tiles

A `.tmp` doesn't store brushes, but its cell map shows them. The detection is in
`static/js/lib/supertiles.js`, with a Python twin in `pakviewer/game/supertiles.py` that returns the
same results. The tile set is a series of imported images ("sheets"), each stored row by row at its own
width: 6 tiles (96 px) in most maps, 3–20 in others. The original editor copied rectangles of a sheet
onto the map, so inside one placement the cell to the right is `tile + 1` and the cell below is
`tile + stride`. The most common brush is 6×4 tiles (96×64 px).

The detector splits the cells into such rectangles and groups the ones that share tiles into sheets.
It then counts each placed rectangle as a brush. A brush inside a larger brush of the same sheet that was
placed at least as often counts as a partly covered use of the larger one. This is a heuristic: later
placements paint over earlier ones, so some brushes only appear in part.

In the map editor, the **Tile brush** and **Fill** tools can paint a **single tile** or a **super tile**:
- The **Super tiles** palette tab lists the detected brushes, most used first, and shows the tile set as
  its sheets. Clicking a sheet tile picks the most used brush containing it; dragging cuts out any
  rectangle.
- *From* takes brushes from another map; their tiles are copied into this one.
- Shift+click on the map picks the block the clicked cell was placed with.
- Dragging a stroke lays the brush out on a grid that starts at the first click. Fill repeats the brush
  pattern, aligned to the clicked cell.
- *Drop unused tiles* keeps the tiles in their original order, so a saved map keeps its sheets.

## Item compiler

`item_compiler.py` rebuilds the item files (`item00.txt`, `item00.act`, `item00.spr`) from a TOML
config: new or changed item rows, with sprites taken from existing frames or from PNGs that are
appended to (or overwrite frames of) the sprite sheet. Fixed or automatically assigned item ids.
Optionally it packs the result, plus other files, into a patch pak.

```sh
cp items.example.toml my-items.toml          # the example documents every option
python3 item_compiler.py my-items.toml --dry-run
python3 item_compiler.py my-items.toml
```

The base files come from the game paks (patch paks are skipped, so rebuilding never builds on its own
output) unless the config names local copies. Standard library only; needs Python 3.11 or newer.

## Adding functionality

Every parser exists twice: in Python (`pakviewer/formats`, `pakviewer/game`) for the server
folder, and in JavaScript (`static/js/local/`) for browser files. Both return the same JSON
(binary fields as base64 from the server, `Uint8Array` locally), and `static/js/core/api.js`
sends each call to the backend of the current mode. Change both when you change a format.

- **New file type:** add a `FormatHandler` subclass decorated with `@register` in
  `pakviewer/formats/`, and import it in `formats/__init__.py`; add the same parser to
  `static/js/local/formats.js` and a case in `LocalBackend.parse` (`local/backend.js`). Its `viewer` names a JS
  module: add `static/js/viewers/<id>.js` exporting `{ id, render(el, view, app) }` and
  import it in `viewers/index.js`.
- **New API:** add a blueprint module under `pakviewer/web/` and list it in `BLUEPRINTS`
  in `app.py`, or pass it to `create_app(extra_blueprints=[...])`; add the call to both
  `server` and `browser` in `core/api.js` and implement it in `LocalBackend`.
- **New tab:** call `registerTab({ id, title, order, mount, activate })` from a module
  imported in `static/js/app.js`.
- **New Smart-browser section or editor:** call `registerSmartSection(...)` in
  `tabs/smart.js` or `registerEditor(...)` in `tabs/editor.js`.
- **Shared building blocks:** `lib/gfx.js` (RGB565, frames with shadows and anchors),
  `lib/player.js` (animation player), `lib/mapview.js` (layered map and scene renderer),
  `lib/mapedit.js` (map editor), `lib/sheetexport.js` (aligned sprite-sheet PNG),
  `lib/userflags.js` (UserFlag decoding), `lib/quantize.js` (PNG to engine frame),
  `lib/supertiles.js` (super-tile detection).

Cross-tab navigation goes through `app.openFile(name)`, `app.openSmart(section, name)`
and `app.openEditor(editor, name)`.
