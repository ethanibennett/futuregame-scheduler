#!/bin/bash
# The Watch complication's faces drawn on the Mac (scripts/watch-shots/main.swift, ImageRenderer): every family, a
# session running, paused and before its first stack, none, and a Watch not paired, on a dark face, as one sheet. A
# check of the layout, not of watchOS's own drawing (it tints and clips each family on the face).
#   scripts/watch-shots.sh [out.png]        (macOS with Xcode's toolchain)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/watch-shots.png}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
swiftc -parse-as-library -O -o "$TMP/shots" \
  "$ROOT/ios/App/FuturegameWatchWidgets/CashComplication.swift" "$ROOT/scripts/watch-shots/main.swift"
"$TMP/shots" "$OUT"
