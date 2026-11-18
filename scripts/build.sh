#!/bin/bash
# Build web UI + core + mac shell into build/Canvas.app.
#   ./scripts/build.sh          build
#   ./scripts/build.sh --run    build, quit the running copy, launch the new one
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
APP="$ROOT/build/Canvas.app"

step() { printf '\033[1m▸ %s\033[0m\n' "$1"; }

step "web (Excalidraw UI)"
(cd web && bun install --silent && bun run build >/dev/null)

step "core (TypeScript → single binary)"
(cd core && bun install --silent && bun run build >/dev/null)

step "mac shell (Swift)"
SWIFT_FLAGS=(-O -swift-version 5 -target arm64-apple-macos14.0 -sdk "$(xcrun --show-sdk-path)")
# Some Command Line Tools installs ship two modulemaps defining SwiftBridging; hide the stale one.
CLT_SWIFT=/Library/Developer/CommandLineTools/usr/include/swift
if [[ -f "$CLT_SWIFT/module.modulemap" && -f "$CLT_SWIFT/bridging.modulemap" && "$(xcode-select -p)" == /Library/Developer/CommandLineTools ]]; then
  FIX="$ROOT/mac/.build/toolchain-fix"
  mkdir -p "$FIX" && : >"$FIX/empty.modulemap"
  cat >"$FIX/overlay.yaml" <<EOF
{"version":0,"case-sensitive":"false","roots":[{"type":"directory","name":"$CLT_SWIFT","contents":[{"type":"file","name":"module.modulemap","external-contents":"$FIX/empty.modulemap"}]}]}
EOF
  SWIFT_FLAGS+=(-vfsoverlay "$FIX/overlay.yaml" -Xcc -ivfsoverlay -Xcc "$FIX/overlay.yaml")
fi
mkdir -p mac/.build
swiftc "${SWIFT_FLAGS[@]}" mac/Sources/Canvas/*.swift \
  -framework ScreenCaptureKit -framework WebKit -framework Speech -framework AVFoundation \
  -o mac/.build/Canvas

step "bundle"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp mac/Info.plist "$APP/Contents/Info.plist"
cp mac/.build/Canvas "$APP/Contents/MacOS/Canvas"
cp core/dist/canvas-core "$APP/Contents/MacOS/canvas-core"
cp -R web/dist "$APP/Contents/Resources/web"
# A real spoken clip to warm Whisper's GPU kernels at launch (silence/noise gets skipped by its VAD).
WARM="$ROOT/mac/.build/warmup"
if [[ ! -f "$WARM.wav" ]]; then
  say -v Samantha -o "$WARM.aiff" "Hey Canvas, can you take a look at this for me? 帮我看一下这个报错是什么意思。"
  afconvert -f WAVE -d LEI16@16000 -c 1 "$WARM.aiff" "$WARM.wav"
fi
cp "$WARM.wav" "$APP/Contents/Resources/warmup.wav"

step "sign"
./scripts/setup-signing.sh >/dev/null
KEYCHAIN="$ROOT/.signing/dev.keychain-db"
security unlock-keychain -p canvas-dev "$KEYCHAIN"
# codesign only finds identities in the search list: add ours for the duration, then restore.
ORIG_KEYCHAINS=()
while IFS= read -r k; do ORIG_KEYCHAINS+=("$k"); done < <(security list-keychains -d user | tr -d '"' | sed 's/^ *//')
restore() { security list-keychains -d user -s "${ORIG_KEYCHAINS[@]}"; }
trap restore EXIT
security list-keychains -d user -s "${ORIG_KEYCHAINS[@]}" "$KEYCHAIN"
codesign -f --keychain "$KEYCHAIN" -s "Canvas Local Dev" "$APP/Contents/MacOS/canvas-core"
codesign -f --keychain "$KEYCHAIN" -s "Canvas Local Dev" "$APP"
restore
trap - EXIT

echo "✓ $APP"

if [[ "${1:-}" == "--run" ]]; then
  pkill -x Canvas 2>/dev/null && sleep 0.5 || true
  open "$APP"
  echo "✓ launched — hold ⌃⌥ and draw"
fi
