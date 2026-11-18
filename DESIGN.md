# Canvas — Design

> **Tracing paper.** Canvas is a sheet of tracing paper laid over your screen.
> You mark it in fuchsia ink. Claude sketches back on the same sheet, by hand, and pins a short note beside your marks.
> Everything else stays out of the way.

This file is the source of truth for how Canvas looks, moves and talks. Read it before touching `web/src/styles.css`, any component, or any user-facing copy. When something here is wrong, change this file in the same commit as the code.

---

## 1. Principles

1. **The screen is the content.** Canvas floats over other people's apps. Chrome is the minimum needed to tell you what state you're in. No full-screen tints, no edge borders, no banners.
2. **Ink is the only colour.** Fuchsia belongs to *your* marks (plus the one dot that says "the pen is live"). Claude draws in neutral chalk/pencil. Every UI surface is neutral: black/white alphas on paper. **Never blue.** Never coloured buttons.
3. **Notes, not chat.** An answer is a short note pinned to a mark, not a chat window. No avatars, no bubbles, no headers with app names.
4. **Follow the pen.** Things appear where your attention already is: at the end of your last stroke, next to the cursor. The only fixed-position element is the pen-mode pill.
5. **Keyboard is instant; first sight gets motion.** Anything triggered by ⌃⌥ (hundreds of times a day) appears with no animation. Things you look at (a note arriving) get a short, precise entrance.
6. **Teach once, then get quiet.** Persistent UI never contains instructions. Hints show for the first few uses, then disappear for good.

---

## 2. Tokens

All tokens live at the top of `web/src/styles.css`. Don't hard-code values in components.

### Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--paper` | `#ffffff` | `#1d1d1f` | Every surface (pill, ask, note) |
| `--fg` | `oklch(0.15 0 0)` | `rgb(255 255 255 / .92)` | Primary text, send button fill |
| `--fg-2` | `rgb(0 0 0 / .49)` | `rgb(255 255 255 / .56)` | Secondary text, follow-up questions |
| `--fg-3` | `rgb(0 0 0 / .27)` | `rgb(255 255 255 / .32)` | Placeholders, kbd hints, × |
| `--hairline` | `rgb(0 0 0 / .07)` | `rgb(255 255 255 / .09)` | Dividers, rings |
| `--wash` | `rgb(0 0 0 / .045)` | `rgb(255 255 255 / .07)` | Code backgrounds, hover fills |
| `--ink` | `#d61fb4` | same | **User marks only** (+ the live dot). Fuchsia, not red: see "Why fuchsia" below |
| `--ink-halo` | `rgb(255 255 255 / .7)` | same | 1.5px halo so ink reads on dark apps |
| `--claude` / `--claude-deep` / `--claude-ink` | `#34d399` / `#047857` / `#052e1f` | same | **Claude's marks only**: pointer, frames, label pills. Deep strokes on light screens, text on mint is `--claude-ink` |

**Why fuchsia (2026-11-17 study, 180 Claude calls + colour metrics).** Claude identified the circled target equally well in every candidate colour, so the choice is about people. Red `#e03131` is ΔE(OKLab) 0.026 from GitHub's deletion red and VS Code's error red, so it vanishes on exactly the things developers circle, and for protan/deutan users it turns the same olive as error text. Fuchsia `#d61fb4` is 0.143 from the nearest UI colour (0.099 / 0.160 under deutan / protan), stays saturated (turns blue-violet) under CVD, and matches red's contrast on white and dark (4.45 / 3.74). Yellow/lime fail on white (~1.5:1); orange collides with warning yellow under deutan. Don't switch back to red.

Surfaces follow the system appearance (`prefers-color-scheme`), because the apps underneath usually do too.

### Elevation

Paper floats over arbitrary content, so it needs both a hairline ring (edge on same-colour backgrounds) and a soft lift (separation on busy ones). Never backdrop blur: it turns to mud over code and text.

```css
--ring: 0 0 0 1px var(--hairline);
--lift: 0 1px 2px rgb(0 0 0 / .06), 0 10px 28px -8px rgb(0 0 0 / .28);
box-shadow: var(--ring), var(--lift);
```

### Type

| Role | Size / line | Weight | Colour |
|---|---|---|---|
| Body (answers) | 13.5 / 1.6 | 400 | `--fg` |
| Input | 13.5 / 20px | 400 | `--fg`; placeholder `--fg-3` |
| UI label (pill) | 12 / 16px | 500 | `--fg` |
| Meta (follow-up question) | 12.5 / 1.5 | 500 | `--fg-2` |
| kbd | 11 / 16px | 500 | `--fg-3`, `--wash` bg, radius 5 |
| Code | 12 / 1.55 | 400 | `--fg`, `ui-monospace` |

Font stack: `"Inter Variable", "PingFang SC", -apple-system, system-ui, sans-serif`. Inter is bundled (`@fontsource-variable/inter`); no network fonts. `font-feature-settings: "cv11", "ss03"` for Inter's single-storey a and rounded quotes. Only weights 400 and 500. Bold in markdown renders as 500 + `--fg`.

### Shape and spacing

- 4px grid: 4, 8, 12, 16, 20.
- Radius: pill `999px`, ask pill `18px` (height 36), note `12px`, inner blocks `8px`, inline code / kbd `5px`.
- Note width `360px`. Ask pill width `320px`. Max height: whatever is free between the mark and the safe area, capped at `60vh`; the body scrolls, the note never grows off-screen.

### Motion

```css
--ease-out:    cubic-bezier(0.23, 1, 0.32, 1);   /* enter, press */
--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);  /* things moving on screen */
```

| What | Animate? | How |
|---|---|---|
| Pen-mode pill, cursor dot | **No.** Keyboard-triggered, many times a day | Appear/disappear instantly |
| Ask pill enter | Yes | 160ms `--ease-out`: opacity 0→1, `scale(.97)`→1, 4px slide *from the mark's side*; `transform-origin` on the side facing the mark |
| Ask pill → note | Yes | Same element; the note's body fades in 180ms, with `blur(2px)`→0 to hide the size change |
| Note exit | No | Instant: you asked it to go away |
| Ink clear | Yes | 140ms opacity only (exit faster than enter) |
| Thinking | Constant | Shimmer across the word, `linear` 1.4s infinite |
| Streaming text | **No** | Tokens just appear; animating each token is noise |
| Buttons | Press | `scale(.96)` on `:active`, 120ms |
| Capture (the moment you press ↵) | Feedback | Ink dips to 55% opacity and back over 220ms: the shutter |

`prefers-reduced-motion`: keep opacity changes, drop every transform and the shimmer.

---

## 3. Components

### Ink (your marks)
- perfect-freehand, Excalidraw's freedraw settings, `size: 6`, simulated pressure.
- Fill `--ink`, 1.5px `--ink-halo` stroke underneath (canvas `lineWidth: 3`). The halo is what makes red legible on a dark editor; don't remove it, and don't thicken it: at 2px+ it reads as a sticker outline.
- Ink is never selectable or editable. Clearing is all-or-nothing (× on the note, Esc while drawing).

### Cursor dot
- While the pen is live (holding ⌃⌥, or pen mode): a 7px `--ink` dot with a 2px white ring, offset `(+12, +12)` from the cursor. Cursor itself becomes `crosshair`.
- First 3 uses ever: a tip appears beside the dot, as a `--paper` pill, 12px, "松开 ⌃⌥ 提问". After that, only the dot. The counter lives in `localStorage` (`canvas.tips`).
- Future states reuse the dot's spot: listening = 3-bar waveform, thinking = the dot pulses.

### Pen-mode pill
- Top centre, `safe-top + 8px`. 28px tall, `--paper`, ring + lift.
- Content: live dot · `画笔` · kbd `⌃⌥`. Nothing else. The whole pill is a button: click = back to using the computer.
- No edge border, no tint. The pill and the dot are enough.

### Ask pill (composing)
- Appears beside the last stroke (placement rules below), focused, empty.
- Placeholder `问点什么…`. Right side: kbd `↵` while empty; a 24px `--fg` circle with a white ↑ once there's text. Never red.
- × (clear) is hidden until hover. Esc also clears.
- Empty ↵ asks the default question ("这是什么？").

### Note (answer)
- The ask pill becomes the note (same position, same element).
- No header, no app chip. A hover-only × sits top-right.
- First question is not repeated (you just typed it). Follow-ups show their question as a `--fg-2` meta line above the answer, separated by a hairline.
- Body is markdown: tight lists (4px between items), inline code on `--wash`, code blocks on `--wash` radius 8, links `--fg` with a `--fg-3` underline.
- Footer: a quiet `追问…` input separated by a hairline. Send works like the ask pill.
- Thinking: the word `思考中` with a shimmer. No spinner, no dots.
- Errors: one `--fg` sentence plus one action as an underlined link (e.g. `打开屏幕录制设置`). Errors are not red: red means ink.

### Placement (shared by ask pill and note)
The note must never hide what it talks about.
- Anchor = bounds of the **latest** stroke; once Claude has drawn, its **latest mark** (the note follows the conversation, e.g. after a scroll). Obstacles = the user's strokes (each separately), Claude's marks and tags.
- Nine candidates: right / left / below / above the anchor, the four safe-area corners, right-middle. Pick the lowest score: overlap with the anchor ×4 + overlap with obstacles ×2 + distance from the anchor ×30 + how busy the screen is there (edge density from the screenshot, 0..1) ×40 000, so the note settles in blank margins rather than on content.
- Re-placed every time Claude adds a mark; the note glides there (240ms `--ease-in-out`).
- Max height `min(46vh, free space)`; the body scrolls. Short answers are the real fix (see the prompt: takeaway + ≤3 bullets; several items → label them on screen instead of listing).
- **Draggable** by the grip (hover shows a 36px bar at the top). Once dragged it stays put until the next question. During a drag the overlay takes the whole mouse.
- **Tone follows the screen under it**, not the system theme: light paper over light content, dark over dark (luminance < 0.5 from the clean screenshot). A black block on a white web page reads as an error.

### Claude's pointer (showing back)
Claude answers on the screen, not only in the note. Marks come from `<draw n kind x y w h label/>` tags in the reply (Image-1 pixels, parsed by `web/src/sketch.ts` while streaming) or from the `draw` / `guide_step` tools; `web/src/guide.ts` performs them. It reads as **a second cursor that belongs to Claude**, not as a second person scribbling: the user's ink is the loose hand, Claude's is precise.
- **Colour:** mint `--claude #34d399` (frames, pills, pointer), `--claude-deep #047857` for strokes on light screens, `--claude-ink #052e1f` for text on mint. Never the user's fuchsia. A soft mint glow lifts marks off any background.
- **Pointer:** a mint arrow nib. It takes off from the user's cursor the first time, then flies to each mark's corner on a slight arc (260–700ms by distance, ease-in-out) and stays parked on the last mark. Marks happen in the order the model writes them, so ① is pointed at while the note talks about ①.
- **Kinds:** `box` / `circle` → a rounded dashed frame (radius ≤12) that draws itself in, then the dash slowly marches (alive, not blinking). `underline` → a solid mint rule under the text. `point` → a ring.
- **Labels:** a solid mint pill, `(n) label`, Inter 600 15px, 32px tall, number in a dark badge. Placed flush beside the target where that spot is blank; otherwise it slides outward along the row/column until it covers nothing (scored by screenshot edge density + edge-to-edge gap; never on a mark, another label, the note or a diagram). A leader line with a dot joins it to the frame when it sits more than 14px away.
- **Draggable:** every label, every diagram and the note can be dragged out of the way; the overlay takes the mouse only while dragging. The leader line follows.
- **Spotlight:** in teaching mode the current step's frame is cut out of a soft dim over the rest of the screen (box-shadow, breathing slowly), so the eye knows where to go.
- **The note** leads with a one-line takeaway in the handwriting face (21px); details follow in Inter. Text refers to marks as ①②③.
- Reduced motion: no flight, no marching, no breathing; marks just appear.
- Pointing accuracy (12 targets, 6 scenes): 12/12 inside the target, median centre error 9px, vertical error ≤3px.
- Try it without the app: `cd web && bun run dev`, then `http://localhost:5173/?demo` (light form) or `?demo=dark` (code editor).

### Claude's hands (Canvas MCP)
The agent drives the canvas through Canvas's own MCP server (`core/src/mcp.ts`, localhost + random token), so the same tools work for Claude Code now and Codex later:
- `look`: fresh screenshot (with the user's marks); becomes the coordinate frame.
- `scroll(x, y, dy)`: scrolls whatever is under the point, in ≤90px steps 14ms apart, like a trackpad. The cursor hops there and straight back. Clears all marks first (they'd be pinned to the old position), waits 450ms for momentum, returns a fresh screenshot.
- `draw(marks)`: same rendering as inline `<draw/>` tags. A mark can name a `find_ui` element instead of x/y, so it lands on the control's real frame.
- `find_ui(query)` (needs **Cua Driver** installed): reads the frontmost app's accessibility tree through `cua-driver call get_window_state` and hands the model short ids (`e3`) with frames. `click`/`type` with an element id go through Cua **in the background** (no cursor, no focus steal); when Cua reports the action probably had no effect (e.g. background clicks in Dia's web content), Canvas falls back to a real mouse click at the element's centre. Either way the approval target is drawn first.
- The note shows what the hands are doing as a shimmer line (`看一眼…`, `往下翻…`) until the next words arrive.
- Read-only and drawing tools run without asking. Anything that changes the user's world (click, type) must first be drawn on screen and confirmed with ⌃⌥; the user moving the mouse or pressing Esc stops the agent.

### Claude's whiteboard (the `sketch` tool) — the main way Claude explains
The whole screen is the canvas. Claude draws Excalidraw-style elements straight onto it, no cards, no frames: `rect`, `ellipse`, `diamond`, `triangle`, `highlight` (translucent marker), `line`/`arrow` (gently bowed, open two-line head), `text` (handwriting, `Canvas Hand`), `path`. Rendered with rough.js (`web/src/board.ts`).
- **Composition:** a few words in empty space with an arrow to the thing; a circle round the important bit; a small diagram (flow, comparison, triangle) in a calm area. Sparse: 1-4 notes, or one picture under ~15 elements. Never write over what's being explained.
- **Colour:** shapes default to Claude's mint, words to ink (white on dark screens, near-black on light), each with an opposite-tone halo. Also red, blue, yellow, orange for distinctions. Never the user's fuchsia. Light/dark variant picked per element from the screenshot.
- **Performance:** elements are drawn in the order Claude wrote them, stroke by stroke, with Claude's pointer riding the pen.
- **Moving:** one tool call = one group; the user drags a group by its words. Strokes stay click-through so the app underneath still works.
- A new question clears the board (the user's ink stays). `diagram` (paper card) is retired; `draw` remains only for quick ①②③ pointers.
- Try it: `cd web && bun run dev`, then `?demo=board`.

### Teaching mode (one step at a time)
`guide_step(n, label, element | x,y, action)`: for "teach me / how do I / 教我", Claude shows one step (mint frame + numbered label + spotlight on that spot), then waits up to 90s for the user. Canvas listens to clicks / Return **only while a step waits** (listen-only tap, the click still reaches the app), says whether the user hit the target (14px tolerance) or where they clicked instead, and returns a fresh screenshot. Clicks on Canvas's own note don't count. Claude then explains the next step, or gently redirects.

## 4. Copy

Chinese UI, terse, no punctuation theatre.

| Where | Copy |
|---|---|
| Ask placeholder | `问点什么…` |
| Follow-up placeholder | `追问…` |
| Capturing / thinking | `看一眼…` / `想想…` |
| Pen pill | `画笔` + `⌃⌥` |
| First-use tip | `松开 ⌃⌥ 提问` |
| Default question (sent, not shown) | `这是什么？解释一下我标出来的内容。` |
| No Screen Recording | `需要屏幕录制权限。` + link `打开设置` |

Rules: no emoji in UI; shortcuts are always kbd chips, never inline text like "Esc 退出"; never explain a gesture in persistent UI.

---

## 5. Interaction contract (don't break)

- Outside drawing, only paper surfaces take the mouse; every other pixel clicks through to the app underneath (`interactive: rects`).
- The keyboard is borrowed only while an ask/follow-up input is focused, then handed back to the previous app.
- ⌃⌥ + any other key is never ours.
- Everything Canvas draws is excluded from the screenshot; the web layer composites your ink itself, so the model sees exactly what you see.

---

## 6. Don'ts

- Full-screen tints, vignettes, coloured edges.
- Red anywhere except ink and the live dot. Blue anywhere.
- Backdrop blur on surfaces.
- Chat chrome: avatars, bubbles, timestamps, "AI" labels, app-name chips.
- Instructions in persistent UI.
- Animating keyboard-triggered UI, per-token streaming animation, anything over 250ms.
- `transition: all`, `scale(0)` entrances, `ease-in`.

---

## 7. Next (designed, not built)

- **Laser.** Cursor trail in `--ink` at 50%, fading over 1.2s, click-through. The last 3s of trail go to the model as marks.
- **Voice.** Hold Fn: the cursor dot becomes a waveform; live transcript appears in the ask pill as you speak.
