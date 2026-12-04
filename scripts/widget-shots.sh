#!/bin/bash
# The Bankroll widget's views drawn on the Mac (scripts/widget-shots/main.swift, ImageRenderer): every size, a month up
# and down, a session running and paused, Hide money, signed out, dark and light, and the lock screen's rectangle, as
# one sheet. A check of the layout and the faces, not of iOS's own drawing (see the widget in the Simulator for that).
#   scripts/widget-shots.sh [out.png]        (macOS with Xcode's toolchain)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/widget-shots.png}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
swiftc -parse-as-library -O -o "$TMP/shots" \
  "$ROOT/ios/App/FuturegameWidgets/BankrollWidget.swift" "$ROOT/scripts/widget-shots/main.swift"
"$TMP/shots" "$ROOT/ios/App/FuturegameWidgets" "$OUT"
