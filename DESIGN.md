# heycanvas — Design

> **Your screen is a canvas.** ⌃⌥D and you're drawing on top of whatever is open. Esc and the screen is yours again,
> drawings still there; hold ⌥ to add to them. F freezes the screen onto an infinite board to keep thinking around it.

This file is the source of truth for how heycanvas looks, moves and talks. Read it before touching `web/src/styles.css` or any user-facing copy. When something here is wrong, change this file in the same commit as the code.

---

## 1. Principles

1. **The screen stays yours.** heycanvas floats over other people's apps. Off, it's invisible and click-through; using the screen (pass), only the toolbar takes the mouse; drawing never needs heycanvas to be the active app.
2. **Ink is hand-drawn.** Shapes are rough.js (seeded, so a shape looks the same every redraw and in an export), text is the hand font. Four colours: blue, black, red, highlighter yellow; three stroke weights (Fine, Medium, Bold); translucent fill with ⌥ on boxes/ellipses; laser pointer (`K`) fades away without polluting the scene.
3. **The chrome is a small light window.** The toolbar and the zoom chip: a white page, a hairline edge darker at the top, one soft shadow. No glass, no blur, light in dark mode too.
4. **Keys you already know.** tldraw/Excalidraw letters for tools, ⌘ shortcuts for the rest; ⇧ constrains.
5. **Nothing is lost by accident.** Undo for every change (per layer), the board saves itself, ✕ only wipes the screen layer.

---

## 2. Tokens

All tokens live at the top of `web/src/styles.css`. Don't hard-code values.

- Window: `--win` (#fff), `--frame-edge` (black 55% → 16%, 0.5px), `--win-shadow` (`0 10px 24px` black 14% + `0 1px 3px` black 10%).
- Active tool: `--mark` (highlighter yellow 35%) behind the icon, `--strong` icon. Quiet hover: `--hush`.
- Selection: `--accent` (#1971c2): 1.5px box, white square handles, a faint box per shape when several are selected.
- Board paper: `#fbfaf7` with a 1px dot grid (black 13%) that pans and zooms with the camera.
- Type: Inter Variable + PingFang SC (`--font`) for the chrome; `Canvas Hand` (Excalifont + Xiaolai, `--hand`) for text on the canvas.
- Motion: `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` for enters and presses; camera glides 200–520ms (centre straight, zoom on a log scale). `prefers-reduced-motion`: the camera jumps.

---

## 3. Interaction contract (don't break)

- Off: every pixel clicks through. Pass: only the toolbar (and everything while plain ⌥ is held, started between clicks; a stroke in progress finishes after ⌥ comes up).
- Draw mode borrows the keyboard without activating heycanvas; leaving it hands the keyboard back to the app you were in.
- Screenshots (freeze, export) leave heycanvas's own windows out.
- Pasteboard text is untrusted: shapes are rebuilt field by field (`scene.ts` `sanitize`).

---

## 4. Copy

English, terse, sentence case, no exclamation marks, no emoji. Tooltips name the tool and its key (`Pen — P`). Toasts say what happened (`Saved to Pictures › heycanvas, and copied`).

---

## 5. Next

- Pressure-like pen (perfect-freehand).
- Arrows that stay attached to shapes; sticky notes.
- Noticing when the screen under the drawings changed.
- Developer ID signing, notarization, settings (custom shortcuts, Launch at Login).
