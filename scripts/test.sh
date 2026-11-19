#!/bin/bash
# All tests: the shared tutorial format and links, the web UI's step logic and recording drafts, and a cross-check
# that the Swift app decodes tutorial links exactly as the website encodes them.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
step() { printf '\033[1m▸ %s\033[0m\n' "$1"; }

step "shared"
(cd shared && bun test 2>&1 | tail -n 4)
step "web"
(cd web && bun test 2>&1 | tail -n 4)

step "links: web → mac"
source scripts/swift-flags.sh
mkdir -p mac/.build
swiftc "${SWIFT_FLAGS[@]}" mac/Sources/heycanvas/LessonLoader.swift mac/Tests/main.swift -o mac/.build/link-check
node mac/Tests/encode-fixtures.mjs | mac/.build/link-check
