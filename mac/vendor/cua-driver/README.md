# Cua Driver (embedded)

heycanvas ships [Cua Driver](https://github.com/trycua/cua) (MIT, © Cua AI, Inc.) inside the app at
`Contents/Helpers/cua-driver`, run in Cua's *embedded mode* (`serve --embedded`, see `mac/Sources/heycanvas/CuaHost.swift`):
macOS attributes its Accessibility / Screen Recording use to heycanvas, telemetry and update checks are off.

The binary is not committed. `scripts/build.sh` copies it from `$CUA_DRIVER_BIN`, or from an installed
`/Applications/CuaDriver.app`, thins it to arm64 and re-signs it with heycanvas's identity.
Without it the app still works: the tutor falls back to screenshot coordinates and real mouse clicks.

Before a public release: pin a version (download the release archive + verify its checksum in build.sh)
and include the third-party notices of the crates compiled into the binary alongside LICENSE.md.
