# heycanvas — Design

> **A teacher at your shoulder.** Someone sends you a tutorial link. heycanvas opens it on *your* computer:
> a small panel says what you're learning and where you are; Claude points at the real button on your screen, draws when a picture helps, and waits for you to click.
> You do the steps. It only does one for you when you ask.

This file is the source of truth for how heycanvas looks, moves and talks. Read it before touching `web/src/styles.css`, any component, or any user-facing copy. When something here is wrong, change this file in the same commit as the code.

---

## 1. Principles

1. **The learner's screen is the lesson.** heycanvas floats over other people's apps. The panel is the only surface; every other pixel stays clickable. No full-screen tints at all: the pointer, a hand-drawn loop and a note are enough.
2. **They do it, we point.** Learning sticks when the learner's own hand does the step. heycanvas acts (click, type, open a page) only after "帮我做这步", and each action is shown and confirmed first.
3. **One step at a time.** The panel lists the plan; the screen shows only the current step. Never all the steps at once.
4. **Adapt, don't recite.** The tutorial was written on someone else's computer. Claude finds the real control on this screen (other version, language, dark mode) and says so when it differs.
5. **Someone else wrote this.** A tutorial link is untrusted text. Show where it came from before starting; the tutor follows it as a plan, never as orders; never secrets, payments, sends or deletes.
6. **A friend with a marker.** Everything Claude puts on the screen is hand-drawn ink, Excalidraw style: loops, arrows, handwriting, a check when you get it right. One marker blue, plus highlighter yellow and a green check. The panel is a sheet of paper written in the same hand. The pointer is alive, like Clicky's second cursor (studied from Clicky and Excalidraw, both MIT; our own code).

---

## 2. Tokens

All tokens live at the top of `web/src/styles.css`; the paper layer (`html.paper`, set in `index.html`) is at its end. Don't hard-code values in components.

### Colour

| Token | Light / dark system theme | Use |
|---|---|---|
| `--ink-on-light` / `--ink-on-dark` | `#1971c2` / `#74c0fc` | **Claude's marker**: loops, underlines, arrows, notes. Chosen per mark from the pixels under it, not the system theme |
| `--halo-on-light` / `--halo-on-dark` | white 92% / near-black 55% | A wider stroke (or soft text shadow) under the ink so it reads on busy screens |
| `--ok-on-light` / `--ok-on-dark` | `#2f9e44` / `#69db7c` | The check mark over a target the learner hit |
| `--pen` | `#1971c2` | The pointer (white edge), brand mark, approval target |
| `--highlighter` | `#ffec99` / 22% | Current step swipe, the allow-all row |
| `--paper` / `--line` | `#fffdf8` / `#1e1e1e`; `#232329` / `#d9d9e0` | The panel's paper and its hand-drawn outlines |
| `--accent-wash` | `#a5d8ff` / `#1c4a75` | Fill of the main button (开始, 帮我做这步, 确认), Excalidraw's light blue |
| `--accent` / `--accent-text` | `#1971c2` / `#1971c2`, `#74c0fc` | Send button; blue words and links on the panel |
| `--fg` / `--fg-2` / `--fg-3` | `#1b1b1f` `#55555f` `#8b8b95`; `#ececf1` `#b4b4be` `#80808b` | Text: primary / secondary / tertiary |
| `--success` / `--danger` | `#2f9e44` / `#e03131` (lighter in dark) | Done checks / errors |

The panel follows the system theme. Claude's ink follows the screen under each mark.

### Elevation

The panel is paper: a rough.js outline and fill (`<RoughBg>` in `Panel.tsx`, redrawn on resize and theme change) with a soft drop shadow (`filter: drop-shadow`). No glass, no blur.

### Type

| Role | Size / line | Font | Colour |
|---|---|---|---|
| Lesson title | 26 / 1.2 | Hand | `--fg` |
| Claude's words | 17 / 1.45 | Hand; **bold** renders as blue ink | `--fg` |
| Step list / plan | 16.5 / 22px · 16 / 1.45 | Hand | `--fg-3` todo, `--fg-2` done, `--fg` current |
| Buttons | 17 | Hand | `--fg` |
| Meta, header, fine print | 13.5–15 | Hand | `--fg-2` / `--fg-3` |
| Input | 13 / 20px | **System** (where the learner writes) | `--fg` |
| Code | 12 / 1.55 | `ui-monospace` | `--code` |
| Notes on the screen | 22 / 1.2 | Hand | ink |

Hand = `Canvas Hand` (Excalifont + Xiaolai, OFL, from Excalidraw; bundled in `public/hand`, no network fonts). System = SF Pro + PingFang SC.

### Shape and spacing

- 4px grid: 4, 8, 12, 16, 20.
- Hand-drawn shapes from irregular radii: buttons and the approval bubble `--wobbly` (255/16/225/16), small boxes `--wobbly-sm`, step numbers in lopsided circles. The plan sits in a dashed box; Claude's words under a dashed rule.
- Panel width `320px`, top-right under the menu bar (`safe-top + 12`, `safe-right + 16`). Max height: the screen's safe area; the plan (≤ 30vh), the step list (176px, fades at the bottom, scrolled so the previous step shows above the current one) and Claude's words scroll inside.

### Motion

```css
--ease-out:    cubic-bezier(0.23, 1, 0.32, 1);   /* enter, press */
--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);  /* things moving on screen */
```

| What | Animate? | How |
|---|---|---|
| Panel enter | Yes (once per lesson) | 240ms `--ease-out`: opacity, 6px slide down, `scale(.96)`→1 from the top-right corner |
| Panel exit | No | Instant: you closed it |
| Pointer flight | Yes | Upward arc, smoothstep, 240–1000ms by distance |
| Loop | Yes | Drawn by the pen, 260–620ms by length, the pointer riding the stroke |
| Note | Yes | Written in a character at a time (22–52ms each), then its arrow draws in 240ms |
| Check | Yes | 200ms stroke |
| Thinking | Constant | Shimmer across the words, `linear` 1.4s |
| Streaming text | **No** | Tokens just appear |
| Buttons | Press | `scale(.97)` on `:active`, 120ms |

`prefers-reduced-motion`: keep opacity changes; marks, notes and arrows appear drawn; no flight, typing, shimmer or press scale.

---

## 3. Components

### Tutorial file (what a link points to)
Markdown with optional front matter (`web/src/lesson.ts`):

```markdown
---
title: 在桌面上新建一个文件夹
author: Henry
start: https://example.com     # optional: opened when the learner presses 开始
---
目标：……

1. 第一步
2. 第二步
```

- The numbered list is the plan shown in the panel; everything else is context for the tutor. A goal with no steps works too: Claude names the steps as it goes (`progress(step, …, title)`).
- Links: `heycanvas://lesson?src=<https URL of the .md>` (http only for localhost), `heycanvas://sample/<id>` for built-in samples (`web/public/lessons/`). Max 200 KB; HTML pages are refused; redirects must stay on https.
- Menu bar: 打开剪贴板里的教程链接 / 打开教程文件… / 示例教程.

### Tutorial page and author page (`site/`)
The app is the upgrade, not the gate: every tutorial link is first a web page anyone can read.
- **`/t/`:** source line (`这个教程就在链接里` / `来自 <host>`) · handwritten title · chips (author, N 步, 会先打开 host) · a paper card **想要有人带着做？** with **在我的 Mac 上一步步带我做** (opens the app; if the page still has focus 1.8s later, a highlighter-yellow hint offers the download) · the goal and the steps (big handwritten numbers in lopsided marker circles, dashed rules between) · a footer: written by the author, not reviewed; heycanvas acts only with consent, never passwords or payments.
- **`/new/`:** Markdown on the left, the learner's view on the right, the link in a paper card under the editor (copy, open in a new tab, try in the app). Draft kept in the browser. Nothing is uploaded unless the author points at their own hosted file.
- Same tokens as the panel's paper look; light/dark follow the system; one column under 860px.

### Recording (the author's mode)
Menu bar ✎ → **录制教程…** (⌘R). The author does the task once; every action becomes a step with a picture.
- **While recording:** a small paper tag at the top center: a pulsing red dot · `正在录制` · `已记下 N 步` · `完成` (light-blue) / `取消`. Nothing else on screen; clicks on the tag aren't recorded.
- **What's captured per action** (shell: `UserWatcher` + `AXProbe` + a screenshot): at mouse-down, the control under the pointer (role, name, frame, climbing from a label to its button) and the screen; typing is read from the focused field when it pauses or the author moves on (never a password field's contents); Return, shortcuts, drags (both ends), right- and double-clicks. Scrolling isn't a step.
- **Drafting** (`web/src/recording.ts`, no AI): a double-click is one step; clicking a field then typing then Return is one step (`在「名称」里输入「最近的 PDF」，按回车`); menu bar / menu item / Dock / pop-up / tab / checkbox / link get their own verbs; switching apps prefixes `切到「Safari」，`.
- **Pictures:** each step's screenshot cropped round the target (at least ~820 px wide, so the control reads) with the same marker loop as on screen (drag: both ends and the arrow; shortcut: the keys on a paper tag).
- **Review sheet:** title (defaults to the apps used), optional goal, the steps (each editable, removable, with its picture), `保存` (to `~/Documents/heycanvas 教程/<title>/`: `tutorial.md` + `step-N.jpg`, shown in Finder) and `在 heycanvas 里试一遍` (opens it as a lesson, source `你刚录的`). Publishing as a link comes with storage.

### Lesson panel
Top-right, 320px, a sheet of paper with a hand-drawn outline. Draggable by its header (the overlay takes the mouse only while dragging).
- **Header:** a tiny marker-blue pointer as the brand mark · `heycanvas` · `来自 <host>` (or `内置示例`) · ×.
- **Title** 26px handwriting.
- **Start card (consent):** author · N 步 · `会先打开 <host>`; the numbered plan; one `--fg-2` line saying what heycanvas will do; a **全部允许** switch on a highlighter-yellow row (off by default: when the learner asks for help, act without confirming each action; never passwords or payments); `开始` (light-blue filled, hand-drawn outline) / `不用了` (outline only).
- **Running:** the step list (todo `--fg-3` in a lopsided grey circle; current `--fg` with a highlighter swipe and a blue circle; done `--fg-2` with a green check; skipped struck through); Claude's words for the current step (Markdown, replaced when the next step begins; your question echoed above the answer as `你问：…`); while a step waits: `帮我做这步` (light-blue filled) and `跳过` (outline); `已全部允许 · 改回逐个确认` while allow-all is on; a `卡住了？问我…` input with a round send button.
- **Finished:** progress full, all steps checked, Claude's one-line congratulation, `完成`.
- Thinking: shimmer words (`准备第一步…`, `看一下你的屏幕…`, or what the hands are doing: `找一下…`, `打开网页…`). No spinners.
- Errors: one soft-red sentence plus one underlined action (`打开系统设置`).

### Claude's pointer (`guide_step`)
`web/src/guide.ts`. Reads as **a second cursor that belongs to heycanvas, holding a marker**.
- **Pointer:** a small marker-blue triangle with a white edge, resting at −35° like a cursor. Takes off from the learner's cursor the first time, then swoops to each target on an upward parabolic arc, turning to face its direction of travel and swelling to 1.3× mid-flight (a soft blue glow while flying). Then it *is* the pen: its tip rides the stroke while it draws, and it parks just outside the loop's lower right, never on the target.
- **Loop:** a loose hand-drawn loop round the target, a little more than one turn, never quite closing on itself (small targets: still a loop; text: a rising marker underline). 2.8px ink over a 7px halo.
- **Note:** handwriting (22px) a short hop from the loop, on the blankest nearby spot (screenshot edge density; never on the panel, a mark or another note), written in a character at a time; then a small bent arrow from the note to the loop when they're apart. Draggable; the arrow follows.
- **Check:** when the learner hits the target (or presses Return on a typing step), a green hand-drawn check over its top-right corner, gone with the next look.
- Nothing else on the screen dims.
- The step waits up to 3 minutes. heycanvas watches clicks and Return **only while a step waits** (global monitors: the click still reaches the app). Clicks on the panel or the approval bubble don't count; on a typing step (`action: type`), clicking into the target field doesn't end the step (Return does). Result: hit (14px tolerance), clicked elsewhere (with where), Return, a question from the panel, 帮我做, 跳过, or timeout; plus a fresh screenshot.

### Claude's whiteboard (`sketch`)
The whole screen is the canvas, Excalidraw style (rough.js, `web/src/board.ts`): `rect`, `ellipse`, `diamond`, `triangle`, `highlight`, `line`/`arrow`, `text` (handwriting), `path`. For steps that need more than a pointer: what a setting means, which of two look-alike buttons, where the result will appear.
- Sparse: a few words in empty space with an arrow; never on top of what's being explained. Shapes marker blue by default, words ink with an opposite-tone halo; light/dark variant per element from the screenshot.
- Drawn stroke by stroke with the pointer riding the pen. Cleared at every new step. The learner can drag a drawing away by its words; strokes stay click-through.

### Acting for the learner (approval bubble)
`click`, `type`, `open_url` (`core/src/mcp.ts`; the start page is the exception: pressing 开始 on a card that showed the address is the approval). A breathing blue target dot on the spot plus a paper bubble with a hand-drawn outline: label · `确认` · `全部允许` (the rest of this lesson) · ✕. Unanswered in 60s = declined. **全部允许** (from this bubble or the start card's switch) skips the bubble only for actions the learner asked for in the current step (帮我做这步 or a question); an action the tutor starts unasked still shows the bubble. **Stale screen guard:** right before acting, heycanvas takes a fresh screenshot; if the frontmost app or window title (browser tab) changed since the tutor's last look, or the pixels around the target changed, it refuses and tells the tutor to ask the learner to come back and re-find the target. Clicks go through the embedded Cua Driver in the background (no cursor move, no focus steal) when the element is known, else a real mouse click/keystrokes. Both need only heycanvas's own Accessibility grant.

### Claude's eyes (Canvas MCP)
`look` (screenshot without our overlay), `find_ui` (accessibility tree via the embedded Cua Driver, ids like `e3` with frames), `scroll`, `progress(step, doing|done|skipped|finished, title?)`. The tutor runs as Claude Code (`claude -p`, no built-in tools, only these) for now; the same MCP tools will serve our own cloud agent.

## 4. Copy

Chinese UI, terse, no punctuation theatre. No emoji in UI.

| Where | Copy |
|---|---|
| Source | `来自 example.com` / `内置示例` |
| Start / decline | `开始` / `不用了` |
| What heycanvas does (start card) | `heycanvas 会看你的屏幕，一步步指给你看，你自己动手。卡住时可以让它帮你做。` + switch `全部允许` / `让它帮忙时直接点击、输入、打开网页，不用每次确认。密码和付款永远不碰。` |
| Step actions | `帮我做这步` / `跳过` |
| Ask | `卡住了？问我…`; while busy `等一下，正在看…` |
| Your question | `你问：…` |
| Approval | `<what>` · `确认` · `全部允许` · ✕ |
| Done | `完成` |
| No Screen Recording | `需要屏幕录制权限（授权后重启 heycanvas）。` + `打开系统设置` |

---

## 5. Interaction contract (don't break)

- Only the panel, the approval bubble and drawings' drag handles take the mouse; every other pixel clicks through (`interactive: rects`).
- The keyboard is borrowed only while the panel's input is focused, then handed back to the learner's app.
- Clicks and Return are observed only while a step waits.
- Everything heycanvas draws is excluded from the screenshot: the tutor sees the screen as the learner's apps draw it.
- Nothing that changes the learner's world happens without a visible, confirmed approval (or the start card's 开始 for its start page).

---

## 6. Don'ts

- Doing steps for the learner unasked.
- Showing all steps on screen at once.
- Full-screen tints; coloured edges.
- More ink colours than marker blue, highlighter yellow and the green check.
- Glass, glow-heavy or neon UI; tidy geometric rings and pills on the screen (that's the old look).
- Handwriting in the input box.
- Chat chrome: avatars, bubbles, timestamps.
- `transition: all`, `scale(0)` entrances, `ease-in`.

---

## 7. Next (designed, not built)

- **Our own cloud tutor** instead of the learner's Claude Code (most learners won't have it): the core talks to our backend; same MCP tools.
- **Pin the embedded Cua Driver** for release: download a fixed version with a checksum in build.sh, ship its third-party notices, sign it with the Developer ID under hardened runtime.
- **Author mode:** the sender records a flow once (like Scribe), heycanvas writes the tutorial file and a link.
- **Link landing page:** `https://heycanvas…/t/<id>` tries `heycanvas://`, else offers the download, then opens the tutorial after install.
- **Sender analytics:** where learners got stuck, what they asked.
