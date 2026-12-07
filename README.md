<div align="center">

# heycanvas

### Stop saying *"no, the other button."*

**The open-source screen pen, scroll-locked annotator, infinite board, and presenter toolkit for macOS.**

[![Download v0.1.1](https://img.shields.io/badge/Download-heycanvas.dmg-1f3fd1?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/jiatastic/heycanvas/releases/latest)
[![macOS 14+](https://img.shields.io/badge/macOS-14%2B%20Apple%20Silicon-111111?style=for-the-badge)](https://github.com/jiatastic/heycanvas/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-eab308?style=for-the-badge)](LICENSE)

*Draw over any app (**Double-tap `⌥`** or `⌥D`). Keep scrolling — your ink stays glued to the page (`G`) and auto-hides when you switch apps or browser tabs.<br/>Freeze screens onto an infinite board (`F`). Present with a laser (`K`), cursor halo (`⌃1`), spotlight (`⌃2`), and live 60fps zoom loupe (`⌃3`).*

```bash
brew install --cask --no-quarantine jiatastic/tap/heycanvas
```

<br/>

<img src="assets/demo.gif" alt="heycanvas 5-act demo: hand-drawn annotations, scroll-locked ink following code, auto-fading laser, cursor halo & spotlight, live 2.5x zoom loupe, and freezing onto an infinite board" width="100%" />

</div>

---

## The Problem

Explaining something on a computer shouldn't take a screenshot, a second app, three arrows, and a 10-minute call that could have been a circle.

Existing screen-drawing tools cost $15, freeze your workflow until you clear the screen, detach the moment you scroll a page, and throw away everything you drew the second you're done.

**heycanvas gives you a pen directly on your Mac — for free.**

---

## How It Flows

```mermaid
flowchart LR
    A["⌥⌥ / ⌥D Draw on Screen<br/>Pen · Highlighter · Laser · Shapes · Text"] --> B["Esc Keep Working<br/>Hold ⌥ anytime to add ink"]
    B --> C["G Vision Scroll-Lock<br/>Ink moves with scrolling pages & windows"]
    A --> D["F Freeze to Board<br/>Screen + ink land on an infinite canvas"]
    A --> E["⌘S Export PNG<br/>Saves to ~/Pictures & copies to clipboard"]
    F["⌃1 Halo · ⌃2 Spotlight · ⌃3 Zoom<br/>Native 60fps presenter tools anytime"]
```

---

## Screen Layer vs. Infinite Board

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/hero-screen.png" alt="Drawing over a vibrant startup launch page and dark live-telemetry dashboard with laser pointer, straight highlighter, and translucent fill" />
      <br/>
      <sub><b>Screen Layer (<code>⌥D</code>)</b> — Hand-drawn ink & glowing laser that reads cleanly on both light and dark apps</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/hero-board.png" alt="Launch desktop frozen onto the warm dot-grid infinite board with selection handles and zoom" />
      <br/>
      <sub><b>Infinite Board (<code>F</code> / <code>B</code>)</b> — Freeze multiple screens side by side, pan/zoom, and connect ideas (auto-saved locally)</sub>
    </td>
  </tr>
</table>

---

## Why heycanvas?

| Capability | **heycanvas** | Presentify | macOS Screenshot |
| --- | :---: | :---: | :---: |
| Price | **Free & Open Source (MIT)** | $14.99 | Built-in |
| Draw over any app & full-screen Space | ✅ | ✅ | ❌ |
| Keep clicking & typing while ink stays (`Esc` + hold `⌥`) | ✅ | ✅ | ❌ |
| **Annotations follow scrolling pages & dragged windows (`G`)** | ✅ *(60fps Apple Vision)* | ❌ | ❌ |
| **Auto-hide & restore drawings per app / window / browser tab** | ✅ | ❌ | ❌ |
| **Freeze screens onto a persistent infinite board (`F`)** | ✅ | ❌ *(single blank board)* | ❌ |
| **Editable vector shapes** (select, resize, recolor, paste, 200× undo) | ✅ | Limited | ❌ |
| Auto-fading Laser (`K`), Highlighter (`M`), `⌥` Translucent Fill | ✅ | ✅ | ❌ |
| Cursor Halo (`⌃1`), Spotlight (`⌃2`), 60fps Zoom Loupe (`⌃3`) | ✅ | ✅ | ❌ |
| Multi-display native overlays | ✅ | ✅ | ❌ |
| Instant composite PNG save + clipboard copy (`⌘S`) | ✅ | Manual screenshot | Static only |

---

## Built for 4 Everyday Moments

1. **Live calls & demos (Zoom / Meet / Slack Huddles)** — Point with the fading laser (`K`), highlight metrics with translucent boxes (`R` + `⌥`), hit `Esc` to keep clicking your live app, and hold `⌥` to add strokes mid-sentence.
2. **Async bug reports & PR reviews** — Circle the off-by-one bug, straight-highlight the failing test (`M` + `⇧`), press `⌘S`, and paste the annotated PNG straight into Slack, Linear, or GitHub in 3 seconds.
3. **Tutorials, courses & Loom recordings** — Toggle **Cursor Halo (`⌃1`)** with left/right click ripples, **Spotlight (`⌃2`)** to dim distractions, and **Zoom Loupe (`⌃3`)** so tiny code and menus stay sharp on 4K recordings. Press **`Esc`** anytime to dismiss.
4. **Visual thinking across multiple screens** — Press **`F`** to freeze a PR, a Figma frame, and a dashboard onto one infinite warm-paper board (`board.json`), line them up, and draw arrows between them.

---

## Install

### Homebrew *(recommended — macOS 14+ · Apple Silicon)*

```bash
brew install --cask --no-quarantine jiatastic/tap/heycanvas
```

> `--no-quarantine` skips the Gatekeeper prompt for ad-hoc open-source builds. Upgrade anytime with `brew upgrade --cask --no-quarantine heycanvas`.

### Direct Download

1. Download **`heycanvas.dmg`** from [**GitHub Releases**](https://github.com/jiatastic/heycanvas/releases/latest).
2. Drag **`heycanvas.app`** into **`Applications`**.
3. Community builds are not Apple-notarized yet — run once in Terminal so macOS Gatekeeper lets it open:
   ```bash
   xattr -cr /Applications/heycanvas.app
   ```
4. Launch **heycanvas**, look for the **✎** icon in your menu bar, and **Double-tap `⌥`** (or press `⌥D`) anywhere to start drawing.

### Build from Source

Requires **macOS 14+**, **Apple Silicon**, **Xcode Command Line Tools** (`swiftc`), and **[Bun](https://bun.sh)**.

```bash
git clone https://github.com/jiatastic/heycanvas.git
cd heycanvas
bun install
./scripts/build.sh --run
```

Want to try just the drawing canvas in a browser?

```bash
bun run dev:web   # open http://localhost:5173/?draw
```

---

## Shortcuts

### Global *(work from any app)*

| Shortcut | Action |
| :--- | :--- |
| `⌥⌥` *(double-tap)* / `⌥D` | Toggle **Draw on Screen** ↔ **Pass Mode** *(drawings stay visible)* |
| `Hold ⌥` + drag | Quick-draw over live apps while in Pass Mode |
| `⌃1` | Toggle **Cursor Highlight Halo** *(with left/right click ripples)* |
| `⌃2` | Toggle **Spotlight** *(dims surrounding screen)* |
| `⌃3` | Toggle **Live Zoom Loupe** *(1.5× – 4.0×)* |
| `⌃=` / `⌃−` | Resize Spotlight or Zoom magnification *(active only while on)* |
| `Esc` | Leave Draw Mode → Pass Mode, or instantly dismiss Spotlight / Zoom |

<details>
<summary><b>All drawing &amp; board shortcuts (click to expand)</b></summary>

<br/>

| Key | Tool / Action |
| :--- | :--- |
| `V` | Select *(drag to move, handles to resize, `⇧` lock aspect/axis)* |
| `P` | Pen *(smooth hand-drawn stroke)* |
| `M` | Highlighter *(hold `⇧` for crisp straight line)* |
| `K` | Laser pointer *(glowing trail that fades out automatically)* |
| `A` / `L` | Arrow / Line *(hold `⇧` to snap 15°)* |
| `R` / `O` | Rectangle / Ellipse *(hold `⌥` for translucent fill, `⇧` square/circle)* |
| `T` | Text *(double-click canvas or text; `⌘Enter` / `Esc` to commit)* |
| `E` | Eraser |
| `1` – `4` | Ink colors: blue, black, red, highlighter yellow *(also recolors selection)* |
| `[` / `]` | Stroke weight: Fine / Medium / Bold *(also updates selection)* |
| `G` | Toggle **Follow Scroll** *(Apple Vision pixel tracking on screen layer)* |
| `F` / `B` | **Freeze** screen onto board / toggle **Board** view |
| `H` / `Space`-drag | Pan on board · pinch or `⌘±` zoom · `⇧1` fit all · `⇧2` fit selection · `⇧0` 100% |
| `⌘S` / `⌘⇧C` | Save PNG to `~/Pictures/heycanvas` & copy / Copy PNG only |
| `⌘C` / `⌘V` / `⌘D` | Copy / Paste *(shapes, screenshots, Finder images, text)* / Duplicate |
| `C` | Clear current layer *(`⌘Z` to undo)* |
| `⌘Z` / `⌘⇧Z` | Undo / Redo *(200 steps per layer)* |
| `⇧H` | Hide or show floating toolbar |

</details>

---

## Privacy & Permissions

- **100% local.** No account, no cloud sync, no analytics.
- **Screen Recording** is the only optional macOS permission — used strictly on-device for **Freeze (`F`)**, **Export (`⌘S`)**, **Zoom Loupe (`⌃3`)**, and **Vision Scroll-Lock (`G`)**. Drawing, laser pointer, cursor halo, spotlight, and wheel-fallback scroll tracking all work without it.
- Data lives on your disk:
  - Infinite board: `~/Library/Application Support/heycanvas/board.json`
  - Exported PNGs: `~/Pictures/heycanvas/`
  - Logs: `~/Library/Logs/heycanvas.log`

---

## Architecture

```text
mac/      Native Swift shell (macOS 14+)
          ├── OverlayController.swift    Multi-display click-through WKWebView panels
          ├── PresenterController.swift  CoreAnimation cursor halo, spotlight, zero-copy SCStream loupe
          ├── ScrollTracker.swift        Apple Vision pixel-lock tracking + scroll-wheel fallback
          └── HotKey.swift               Zero-permission Carbon global shortcuts
web/      TypeScript drawing engine (~95% platform-agnostic)
          └── src/sketch/                Immutable scene model, rough.js SVG renderer, PNG exporter
shared/   Bundled handwriting fonts (Excalifont + Xiaolai, OFL-1.1)
scripts/  build.sh, package-dmg.sh, test.sh
```

```bash
./scripts/test.sh        # scene geometry, history & clipboard tests
bun run typecheck        # TypeScript strict check
./scripts/build.sh --run # build, sign locally, and launch
./scripts/package-dmg.sh # build drag-to-Applications DMG
```

---

## License

Code is licensed under the **[MIT License](LICENSE)**.
Handwriting fonts (`Excalifont` and `Xiaolai`, originally from Excalidraw) in `shared/hand/` are licensed under **[OFL-1.1](https://openfontlicense.org/)**.
