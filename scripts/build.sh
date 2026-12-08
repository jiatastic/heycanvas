#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
APP="$ROOT/build/heycanvas.app"

step() { printf '\033[1m▸ %s\033[0m\n' "$1"; }

step "packages"
bun install --silent

step "web (the drawing)"
(cd web && bun run build >/dev/null)

step "mac shell (Swift)"
source scripts/swift-flags.sh
mkdir -p mac/.build
swiftc -O "${SWIFT_FLAGS[@]}" mac/Sources/heycanvas/*.swift \
  -framework ScreenCaptureKit -framework WebKit -framework UniformTypeIdentifiers -framework Carbon \
  -framework QuartzCore -framework CoreMedia -framework CoreVideo -framework IOSurface -framework ServiceManagement \
  -o mac/.build/heycanvas

step "bundle"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp mac/Info.plist "$APP/Contents/Info.plist"
cp mac/.build/heycanvas "$APP/Contents/MacOS/heycanvas"
cp -R web/dist "$APP/Contents/Resources/web"

step "sign"
if [[ "${CI:-}" == "true" || "${HEYCANVAS_SIGN_ADHOC:-}" == "1" ]]; then
  codesign -f -s - "$APP"
else
  ./scripts/setup-signing.sh >/dev/null
  KEYCHAIN="$ROOT/.signing/dev.keychain-db"
  security unlock-keychain -p canvas-dev "$KEYCHAIN"
  ORIG_KEYCHAINS=()
  while IFS= read -r k; do ORIG_KEYCHAINS+=("$k"); done < <(security list-keychains -d user | tr -d '"' | sed 's/^ *//')
  restore() { security list-keychains -d user -s "${ORIG_KEYCHAINS[@]}"; }
  trap restore EXIT
  security list-keychains -d user -s "${ORIG_KEYCHAINS[@]}" "$KEYCHAIN"
  codesign -f --keychain "$KEYCHAIN" -s "Canvas Local Dev" "$APP"
  restore
  trap - EXIT
fi

echo "✓ $APP"

if [[ "${1:-}" == "--run" ]]; then
  pkill -x heycanvas 2>/dev/null && sleep 0.5 || true
  pkill -x Canvas 2>/dev/null || true
  open "$APP"
  echo "✓ launched — double-tap ⌥ (or press ⌥D) to draw on the screen (or menu bar ✎ → Draw on Screen)"
fi
