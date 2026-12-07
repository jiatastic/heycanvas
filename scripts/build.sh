#!/bin/bash
# Build the drawing (web/) + the mac shell into build/heycanvas.app.
#   ./scripts/build.sh          build
#   ./scripts/build.sh --run    build, quit the running copy, launch the new one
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
  -framework QuartzCore -framework CoreMedia -framework CoreVideo -framework IOSurface \
  -framework Vision -framework CoreImage \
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
  # The local signing identity keeps its old name: macOS ties the Screen Recording grant to it (and to the bundle
  # id), so renaming either would ask for the permission again. Both change with Developer ID.
  ./scripts/setup-signing.sh >/dev/null
  KEYCHAIN="$ROOT/.signing/dev.keychain-db"
  security unlock-keychain -p canvas-dev "$KEYCHAIN"
  # codesign only finds identities in the search list: add ours for the duration, then restore.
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
  pkill -x Canvas 2>/dev/null || true # builds from before the rename
  open "$APP"
  echo "✓ launched — double-tap ⌥ (or press ⌥D) to draw on the screen (or menu bar ✎ → Draw on Screen)"
fi
