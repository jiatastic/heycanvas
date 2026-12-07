#!/bin/bash
# Tests: the drawing's scene model (shapes, geometry, camera, undo, clipboard).
set -euo pipefail
cd "$(dirname "$0")/.."
printf '\033[1m▸ %s\033[0m\n' "web"
(cd web && bun test 2>&1 | tail -n 4)
