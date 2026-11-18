# Canvas

Hold ⌃⌥, circle anything on your screen, let go, ask. The answer streams in next to your marks, from your local Claude Code (your subscription, no API key). Nothing blocks your screen: the overlay is click-through except for the answer card.

## Use

```bash
./scripts/build.sh --run      # build + launch build/Canvas.app
```

| | |
|---|---|
| hold `⌃⌥` + drag | draw (hand-drawn ink, Excalidraw's perfect-freehand) |
| release | question card next to the marks; type, `Enter` (empty = "what is this?") |
| hold `⌃⌥` ≥0.4s without drawing | ask about the whole screen |
| hold `⌃⌥` again + draw | new question, same conversation |
| tap `⌃⌥` / `Esc` / × | dismiss |

⌃⌥ + any other key is ignored (your other shortcuts keep working).

First launch: grant **Input Monitoring** (for ⌃⌥) and **Screen Recording** (System Settings > Privacy & Security), then quit & reopen Canvas. macOS may also ask to let Canvas "bypass the private window picker": allow.

## Voice

- Tap `⌃⌥` = voice mode (always listening, ~1.5s pause ends a sentence); hold `⌃⌥` = push-to-talk while drawing.
- Speech-to-text runs locally. Menu ✎ → 识别引擎:
  - **SenseVoice (default)**: SenseVoiceSmall on the Neural Engine, ~10-40ms per sentence, auto language (strong on Chinese/English mixed). CoreML models from `FluidInference/sensevoice-small-coreml` in `~/Library/Application Support/Canvas/models/sensevoice` (240MB). First load compiles for the ANE (~100s, once); after that ~0.2s. Pipeline adapted from FluidAudio (Apache-2.0) without the package (`mac/Sources/Canvas/SenseVoice.swift`).
  - **Whisper**: whisper.cpp `whisper-server` (needs `brew install whisper-cpp` + `ggml-large-v3-turbo-q5_0.bin` and `ggml-silero-v6.2.0.bin` in the models folder). More accurate on English names, ~0.6-1.5s. Only runs while selected.
  - Fallback: Apple's recognizer.
- Mic: built-in by default (menu ✎ → 麦克风), so AirPods don't drop into call mode.

## How it works

```
mac/   Swift shell    click-through overlay panel, ⌃⌥ event tap, ScreenCaptureKit, keyboard handoff, hosts web/
web/   React UI       ink, card, hold state machine, screenshot + ink compositing          (shared)
core/  TypeScript     one long-lived `claude -p` per canvas session over stream-json      (shared)
```

- web <-> shell: `window.webkit.messageHandlers.native` / `window.__native(msg)` (WebView2 path stubbed in `web/src/bridge.ts` for a future Windows shell)
- shell <-> core: JSON lines over stdin/stdout, see `core/src/protocol.ts`
- What the model gets: the whole screen with your marks (≤1568px), plus a full-res crop around the marks, plus frontmost app + window title.
- Claude Code is spawned when you start holding ⌃⌥, so its ~5s boot overlaps with drawing (first token ~2s after Enter).

## Config (env vars on the app / core)

- `CANVAS_MODEL` — pass `--model` to Claude Code (default: your Claude Code default)
- `CANVAS_CLAUDE_PATH` — explicit path to `claude`
- `CANVAS_DEV_URL=http://localhost:5173` — load the UI from `cd web && bun run dev` for hot reload

Debug the web UI: Safari > Develop > [this Mac] > Canvas.

## Build notes

- Needs bun + Swift (Command Line Tools are enough). `scripts/build.sh` works around a CLT install that ships two `SwiftBridging` modulemaps.
- Signing: `scripts/setup-signing.sh` creates a self-signed identity in `.signing/dev.keychain-db` (not your login keychain) so the Screen Recording grant survives rebuilds. Undo: `rm -rf .signing`.

## Next

- [ ] Browser URL in context (AppleScript, Safari/Chrome/Arc)
- [ ] Action mode: pin a project, let Claude Code edit it ("circle the error → fix it")
- [ ] Talk while holding ⌃⌥ (on-device speech recognition)
- [ ] The AI draws back: hand-drawn circles/arrows at what it's talking about
- [ ] Multi-display polish (currently: the display under the mouse)
