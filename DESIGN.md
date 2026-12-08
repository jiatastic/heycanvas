# heycanvas — Design

> **Your screen is a canvas.** Double-tap `⌥` (or `⌥D`) and you're drawing on top of whatever is open. `Esc` and the screen is yours again,
> drawings still there; hold `⌥` to add to them. `F` freezes the screen onto an infinite board to keep thinking around it.

This file is the source of truth for how heycanvas looks, moves and talks. Read it before touching `web/src/styles.css` or any user-facing copy. When something here is wrong, change this file in the same commit as the code.

---

## 1. Principles

1. **The screen stays yours.** heycanvas floats over other people's apps. Off, it's invisible and click-through; drawing shows a crisp 3px blue screen-edge frame and the full toolbar; using the screen (pass) drops the frame and collapses the bar into a compact pill, letting every other pixel click through.
2. **Ink is hand-drawn.** Freehand pen strokes use variable-width `perfect-freehand` outlines; geometric shapes are rough.js (seeded, identical on redraw and export); text uses the hand font. Four colours: blue, black, red, highlighter yellow; three stroke weights (Fine, Medium, Bold); translucent fill with `⌥` on boxes/ellipses; laser pointer (`K`) fades away without polluting the scene.
3. **Zero ambiguity between locked and unlocked.** Draw Mode shows a solid blue `● Drawing  Esc` pill, a 3px blue screen border, and full tools. Pass Mode removes the border and shrinks to a frosted compact pill (`✎ Draw  ⌥⌥`, `Hold ⌥`, Clear, Close) with clickable Undo toast recovery.
4. **Per-app / per-tab memory.** Switching apps, windows, Spaces, or browser tabs hides that screen layer and restores it when you switch back (multi-display independent, toggleable in the menu bar).
5. **Nothing is lost by accident.** 200-step undo per layer, disabled button states when nothing is undoable/clearable, persistent local board (`board.json`), `✕` only wipes the screen layer.

---

## 2. Tokens

All tokens live at the top of `web/src/styles.css`. Don't hard-code values.

- Window: `--win` (#fff), `--frame-edge` (black 55% → 16%, 0.5px), `--win-shadow` (`0 10px 24px` black 14% + `0 1px 3px` black 10%).
- Brand / locked mode: `--brand` (#1f3fd1), `--brand-hover` (#1a35b3).
- Active tool: `--mark` (highlighter yellow 35%) behind the icon, `--strong` icon. Quiet hover: `--hush`.
- Selection: `--accent` (#1971c2): 1.5px box, white square handles, a faint box per shape when several are selected.
- Board paper: `#fbfaf7` with a 1px dot grid (black 13%) that pans and zooms with the camera.
- Type: Inter Variable + PingFang SC (`--font`) for the chrome; `Canvas Hand` (Excalifont + Xiaolai, `--hand`) for text on the canvas.
- Motion: `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` for enters and presses; camera glides 200–520ms (centre straight, zoom on a log scale). `prefers-reduced-motion`: animations disable and camera jumps.

---

## 3. Interaction contract (don't break)

- Off: every pixel clicks through. Pass: only the compact pill (and actionable toasts) take the mouse, plus the full screen while plain `⌥` is held for ≥ 95ms between clicks (so double-tap `⌥` never flickers); a stroke in progress finishes after `⌥` comes up.
- Draw mode borrows the keyboard without activating heycanvas; leaving it hands the keyboard back to the app you were in.
- Screenshots (freeze, export) and the zoom loupe leave heycanvas's own windows out.
- Pasteboard text is untrusted: shapes are rebuilt field by field (`scene.ts` `sanitize`).

---

## 4. Copy

English, terse, sentence case, no exclamation marks, no emoji. Tooltips name the tool and its key (`Pen — P`). Toasts say what happened (`Saved to Pictures › heycanvas, and copied`).

---

## 5. Next

- Arrows that stay attached to shapes; sticky notes.
- Developer ID signing, notarization, custom shortcuts UI.
