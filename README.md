# heycanvas

**Your Mac's screen is a canvas.** Draw over any app, keep working with your drawings attached to scrolling pages, freeze screens onto an infinite board, and run live cursor/spotlight/zoom tools for demos and recordings.

Free and open source (MIT). Native macOS menu bar app (macOS 14+, Apple Silicon). 100% local — no account, no telemetry.

---

## Features

- **Draw over anything (`⌃⌥D`)**: Transparent overlay above all apps (including full-screen apps and multi-display setups) with hand-drawn [rough.js](https://roughjs.com/) shapes and handwriting fonts.
- **Keep working (`Esc` + hold `⌥`)**: Press `Esc` to hand the screen back to your apps while drawings stay visible. Hold `⌥` and drag anytime to add strokes without switching modes.
- **Follow scroll (`G`)**: In pass mode, annotations stick to scrolling web pages, docs, and moving windows via Apple Vision pixel tracking (falls back to scroll-wheel tracking if Screen Recording permission is not granted).
- **Freeze to an infinite board (`F` / `B`)**: Capture the screen + your annotations onto a persistent warm-paper infinite canvas (`board.json`), line up multiple screens side by side, pan/zoom, and draw arrows between them.
- **Presenter & recording tools (work anytime, outside draw mode)**:
  - **`⌃1`** Cursor highlight halo with left/right click ripples
  - **`⌃2`** Spotlight dimming around the cursor
  - **`⌃3`** Live 60fps zoom loupe (`1.5×`–`4.0×`)
  - **`⌃=` / `⌃−`** Resize spotlight or magnification; **`Esc`** exits spotlight/zoom immediately
- **Vector editing & instant export**: Select, move, resize, recolor (`1–4`), adjust stroke weight (`[`/`]`), paste images/text (`⌘V`), 200-step undo/redo, and **`⌘S`** to save a composite PNG to `~/Pictures/heycanvas` and copy it to the clipboard.

---

## Install

### Option 1: Download from Releases

1. Download `heycanvas.dmg` from [GitHub Releases](https://github.com/jiatastic/heycanvas/releases).
2. Drag **heycanvas.app** into **Applications**.
3. Because community builds are not notarized with an Apple Developer ID yet, run once in Terminal before opening:
   ```bash
   xattr -cr /Applications/heycanvas.app
   ```
4. Launch **heycanvas** (look for the ✎ icon in the menu bar).

### Option 2: Build from source

Requires **macOS 14+**, **Apple Silicon**, **Xcode Command Line Tools** (`swiftc`), and **[Bun](https://bun.sh)**.

```bash
git clone https://github.com/jiatastic/heycanvas.git
cd heycanvas
bun install
./scripts/build.sh --run
```

Try the drawing engine in a browser without the Mac shell:

```bash
bun run dev:web
# open http://localhost:5173/?draw
```

---

## Shortcuts

### Global (anywhere on your Mac)

| Shortcut | Action |
|---|---|
| `⌃⌥D` | Toggle drawing on screen / pass mode (drawings stay) |
| `⌃1` | Toggle cursor highlight halo + click ripples |
| `⌃2` | Toggle spotlight dimming |
| `⌃3` | Toggle live zoom loupe |
| `⌃=` / `⌃−` | Resize spotlight or zoom level (while active) |
| `Esc` | Exit draw mode to pass mode, or dismiss spotlight/zoom |
| Hold `⌥` + drag | Quick-draw over apps while in pass mode |

### Drawing tools (in draw mode)

| Key | Tool / Action |
|---|---|
| `V` | Select (drag to move, handles to resize, `⇧` constrain) |
| `P` | Pen |
| `M` | Highlighter (`⇧` for straight line) |
| `K` | Laser pointer (glows and fades out automatically) |
| `A` / `L` | Arrow / Line (`⇧` snaps to 15°) |
| `R` / `O` | Rectangle / Ellipse (hold `⌥` for translucent fill, `⇧` square/circle) |
| `T` | Text (double-click canvas or existing text; `⌘Enter` / `Esc` to commit) |
| `E` | Eraser |
| `1`–`4` | Ink colors: blue, black, red, highlighter yellow (also recolors selection) |
| `[` / `]` | Stroke weight: Fine / Medium / Bold (also updates selection) |
| `G` | Toggle Follow scroll (screen layer) |
| `F` / `B` | Freeze screen to board / Switch between screen & board |
| `H` / `Space`-drag | Pan on board; pinch or `⌘±` zoom; `⇧1` fit all, `⇧2` fit selection, `⇧0` 100% |
| `⌘S` / `⌘⇧C` | Save PNG to `~/Pictures/heycanvas` & copy / Copy PNG only |
| `C` | Clear current layer (`⌘Z` to undo) |
| `⌘Z` / `⌘⇧Z` | Undo / Redo (per layer) |
| `⇧H` | Hide/show floating toolbar |

---

## Permissions & Privacy

- **Screen Recording** is the only optional macOS permission. It is used solely on-device for **Freeze (`F`)**, **Export (`⌘S`)**, **Zoom Loupe (`⌃3`)**, and **Vision Follow Scroll (`G`)**. Drawing, laser pointer, cursor halo, spotlight, and wheel-fallback scrolling work without it.
- Everything stays on your Mac. The infinite board is stored locally at `~/Library/Application Support/heycanvas/board.json`, exported PNGs go to `~/Pictures/heycanvas`, and logs go to `~/Library/Logs/heycanvas.log`.

---

## Architecture

```text
mac/     Swift shell    Multi-display click-through overlays (OverlayController.swift),
                        native CoreAnimation presenter tools (PresenterController.swift),
                        Apple Vision scroll tracking (ScrollTracker.swift), Carbon hotkeys
web/     Drawing engine src/sketch/: scene.ts (immutable shapes, geometry, camera, undo),
                        render.ts (rough.js SVG), export.ts (PNG), index.ts (tools & UI)
shared/  Assets         Bundled handwriting fonts (Excalifont + Xiaolai, OFL-1.1)
scripts/ Tooling        build.sh, package-dmg.sh, test.sh, setup-signing.sh
```

### Development & Testing

```bash
./scripts/test.sh        # scene model unit tests (bun test)
bun run typecheck        # TypeScript check
./scripts/build.sh --run # build, sign locally, and relaunch heycanvas.app
./scripts/package-dmg.sh # package build/heycanvas.dmg for distribution
```

For hot-reloading the WebView UI inside the Mac app:

```bash
bun run dev:web
HEYCANVAS_DEV_URL=http://localhost:5173 ./build/heycanvas.app/Contents/MacOS/heycanvas
```

---

## License

Code is licensed under the [MIT License](LICENSE). Handwriting fonts (`Excalifont` and `Xiaolai`, originally from Excalidraw) in `shared/hand/` are licensed under [OFL-1.1](https://openfontlicense.org/).
