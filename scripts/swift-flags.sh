# Sourced by build.sh and test.sh: sets SWIFT_FLAGS for swiftc (macOS 14, arm64).
SWIFT_FLAGS=(-swift-version 5 -target arm64-apple-macos14.0 -sdk "$(xcrun --show-sdk-path)")
# Some Command Line Tools installs ship two modulemaps defining SwiftBridging; hide the stale one.
CLT_SWIFT=/Library/Developer/CommandLineTools/usr/include/swift
if [[ -f "$CLT_SWIFT/module.modulemap" && -f "$CLT_SWIFT/bridging.modulemap" && "$(xcode-select -p)" == /Library/Developer/CommandLineTools ]]; then
  FIX="$ROOT/mac/.build/toolchain-fix"
  mkdir -p "$FIX" && : >"$FIX/empty.modulemap"
  cat >"$FIX/overlay.yaml" <<JSON
{"version":0,"case-sensitive":"false","roots":[{"type":"directory","name":"$CLT_SWIFT","contents":[{"type":"file","name":"module.modulemap","external-contents":"$FIX/empty.modulemap"}]}]}
JSON
  SWIFT_FLAGS+=(-vfsoverlay "$FIX/overlay.yaml" -Xcc -ivfsoverlay -Xcc "$FIX/overlay.yaml")
fi
