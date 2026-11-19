# heycanvas

Send someone a link; heycanvas teaches it on their own Mac. It shows what they're learning and where they are, points at the real button on their screen, draws when a picture helps, and waits for them to click. It does a step for them only when they ask (and they confirm each action).

## Use

```bash
bun install                   # all packages (a bun workspace)
./scripts/build.sh --run      # build + launch build/heycanvas.app (menu bar ✎)
./scripts/test.sh             # tests: tutorial format & links, step logic, recording drafts, web→app link decoding
```

- Menu bar ✎ → **示例教程**: three built-in tutorials (Finder, System Settings, Google).
- Open a tutorial link: `open 'heycanvas://lesson?src=https://example.com/my-tutorial.md'`, or copy the link and use ✎ → **打开剪贴板里的教程链接**.
- Or ✎ → **打开教程文件…** for a local `.md`.

Permissions: **Screen Recording** (the tutor sees the screen) and **Accessibility** (reading buttons, noticing Return, clicking/typing when asked). Grant both in System Settings > Privacy & Security, then quit & reopen.

## Sharing (the website, `site/`)

A static site, no server: `bun run dev:site` (build: `cd site && bun run build` → `site/dist`).

- `/new/`: write a tutorial, see it as the learner will, copy a link. The tutorial travels **inside the link** (deflated + base64url in the `#fragment`, never sent to any server), or points at a `.md` you host.
- `/t/#<code>` or `/t/?src=<https url>`: anyone can read the tutorial in a browser, no install. **在我的 Mac 上一步步带我做** opens it in the app (`heycanvas://lesson?md=<code>` / `?src=`); if nothing happens, the page offers the download (`site/src/config.ts` `DOWNLOAD_URL`, empty until there's a notarized build).
- The app's **打开剪贴板里的教程链接** also accepts these web links.
- Lines after `<!-- tutor -->` are for the tutor only: the web page hides them, the app passes them on.

## Recording a tutorial

Menu bar ✎ → **录制教程…** (⌘R), do the task once, press **完成** on the tag at the top. Each click, typed field, shortcut and drag becomes a step with a circled screenshot; edit the words, then **保存** (`~/Documents/heycanvas 教程/<title>/tutorial.md` + images) or **在 heycanvas 里试一遍**. Needs Screen Recording + Accessibility. UI demo without the app: `/?demo=record`.

## Writing a tutorial

A Markdown file, hosted anywhere over https (a GitHub gist's "Raw" link works):

```markdown
---
title: 用 Google 只搜最近一周的结果
author: Henry
start: https://www.google.com        # optional, opened when the learner presses 开始
---
目标：搜索「Apple 发布会」，并把结果限定在过去一周。

1. 在 Google 搜索框里输入「Apple 发布会」，按回车
2. 点搜索框下面的「工具」
3. 点「时间不限」，改成「过去一周」
```

The numbered list is the plan shown to the learner; anything else is context for the tutor. Steps are optional: a goal alone works. Easiest: write it on the site's `/new/` page and copy the link. Direct app links: `heycanvas://lesson?src=<URL-encoded raw URL>` or `heycanvas://lesson?md=<code>`. Samples: `web/public/lessons/`.

## How it works

```
mac/     Swift shell    click-through overlay, heycanvas:// links, lesson loading, screenshots, recording, click/type/scroll; hosts web/
web/     React UI       lesson panel, Claude's pointer (guide.ts) and whiteboard (board.ts), tool runner (App.tsx),
                        reading other apps' controls (cua.ts), did-they-do-the-step (steps.ts), recording drafts (recording.ts)
core/    TypeScript     one `claude -p` per lesson over stream-json + the heycanvas MCP server (the tutor's tools)
site/    static site    the tutorial page (/t), writing one (/new), the home note
shared/  TypeScript     what they share: the tutorial format (lesson.ts), tutorial links (link.ts), the core protocol,
                        the handwriting fonts (hand/, served at /hand by every Vite app via vite-hand.mjs)
```

One bun workspace (`package.json` at the root, one `bun.lock`); packages import each other as `@heycanvas/shared/…`. Tests live next to each package (`shared/test`, `web/test`) plus `mac/Tests` (the Swift side of tutorial links); `scripts/test.sh` runs them all.

- The tutor gets the tutorial (as untrusted data) plus a screenshot, and teaches through MCP tools: `guide_step` (point at one step, wait for the learner's click), `sketch`, `progress`, `find_ui`, `look`, `scroll`, and, only when asked, `click` / `type` / `open_url`.
- web <-> shell: `window.webkit.messageHandlers.native` / `window.__native(msg)`; shell <-> core: JSON lines (`shared/src/protocol.ts`; the shell <-> web messages extend it in `web/src/protocol.ts`).
- `find_ui` and background clicks use [Cua Driver](https://github.com/trycua/cua) (MIT), **bundled inside the app** at `Contents/Helpers/cua-driver` and run in Cua's embedded mode (`mac/Sources/heycanvas/CuaHost.swift`): macOS charges its Accessibility / Screen Recording use to heycanvas, so learners grant heycanvas once and never install or see Cua. Telemetry and update checks are off. `build.sh` copies it from `$CUA_DRIVER_BIN` or an installed `/Applications/CuaDriver.app` (see `mac/vendor/cua-driver/README.md`); without it the tutor falls back to screenshot coordinates and real mouse clicks.
- For now the tutor is the learner's local Claude Code (needs `claude` installed and logged in). See DESIGN.md "Next" for the cloud tutor.

## Config (env vars on the app / core)

- `HEYCANVAS_MODEL` — pass `--model` to Claude Code
- `HEYCANVAS_CLAUDE_PATH` — explicit path to `claude`
- `HEYCANVAS_DEV_URL=http://localhost:5173` — load the UI from `bun run dev:web` for hot reload
- `HEYCANVAS_CORE_PATH` — run another core binary

Try the UI without the app: `bun run dev:web`, then `/?demo` (a running lesson), `/?demo=consent` (the start card), `/?demo=record` (the recording review); more in `web/src/demo.ts`. Debug the web UI in the app: Safari > Develop > [this Mac] > heycanvas.

## Build notes

- Needs bun + Swift (Command Line Tools are enough), and Node ≥ 22 for `scripts/test.sh`. `scripts/swift-flags.sh` works around a CLT install that ships two `SwiftBridging` modulemaps.
- Logs: `~/Library/Logs/heycanvas.log` (app), `heycanvas-cua.log` (Cua Driver).
- Signing: `scripts/setup-signing.sh` creates a self-signed identity in `.signing/dev.keychain-db` (not your login keychain) so permission grants survive rebuilds. Undo: `rm -rf .signing`. Its name ("Canvas Local Dev") and the bundle id (`local.canvas.app`) predate the rename and stay until Developer ID signing: macOS ties the permission grants to both.
- Handwriting fonts: Excalifont + Xiaolai (OFL-1.1) from Excalidraw, vendored into `shared/hand` by `shared/vendor-hand-fonts.mjs`.
