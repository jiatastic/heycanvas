#!/bin/bash
# One-time: create a self-signed code-signing identity in a project-local keychain.
#
# Why: macOS ties the Screen Recording permission to the app's signature. Ad-hoc
# signatures change on every build, so you'd re-grant permission after each rebuild.
# A stable (even self-signed) identity keeps the grant across rebuilds.
#
# The identity lives in .signing/dev.keychain-db (gitignored) with a fixed password,
# so builds never prompt and your login keychain is untouched.
# Undo: rm -rf .signing
set -euo pipefail
cd "$(dirname "$0")/.."

NAME="Canvas Local Dev"
DIR="$PWD/.signing"
KEYCHAIN="$DIR/dev.keychain-db"
PASS="canvas-dev"

if [[ -f "$KEYCHAIN" ]] && security find-certificate -c "$NAME" "$KEYCHAIN" >/dev/null 2>&1; then
  echo "✓ signing identity '$NAME' ready ($KEYCHAIN)"
  exit 0
fi

mkdir -p "$DIR"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
  -keyout "$TMP/key.pem" -out "$TMP/cert.pem" -subj "/CN=$NAME" \
  -addext "basicConstraints=critical,CA:false" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" 2>/dev/null
/usr/bin/openssl pkcs12 -export -inkey "$TMP/key.pem" -in "$TMP/cert.pem" \
  -out "$TMP/id.p12" -passout pass:canvas -name "$NAME" 2>/dev/null

rm -f "$KEYCHAIN"
security create-keychain -p "$PASS" "$KEYCHAIN"
security set-keychain-settings "$KEYCHAIN"  # never auto-lock
security unlock-keychain -p "$PASS" "$KEYCHAIN"
security import "$TMP/id.p12" -k "$KEYCHAIN" -P canvas -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$PASS" "$KEYCHAIN" >/dev/null
echo "✓ created signing identity '$NAME' in $KEYCHAIN"
