#!/bin/bash
# Build heycanvas.app and package a drag-to-Applications DMG at build/heycanvas.dmg.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"

./scripts/build.sh

APP="$ROOT/build/heycanvas.app"
DMG="$ROOT/build/heycanvas.dmg"
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

cp -R "$APP" "$STAGE/heycanvas.app"
ln -s /Applications "$STAGE/Applications"

rm -f "$DMG"
hdiutil create -volname "heycanvas" -srcfolder "$STAGE" -ov -format UDZO "$DMG" >/dev/null
echo "✓ $DMG ($(du -h "$DMG" | awk '{print $1}'))"
