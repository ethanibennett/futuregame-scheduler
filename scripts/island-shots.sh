#!/usr/bin/env bash
# The Live Activity as iOS draws it, in the simulator (owner, 2026-11-30, of the island's buttons: "Screenshots of the
# island stuff", then yes to a step that takes them on its own). Pictures for a person to look at, not a gate.
#
# The Debug app starts a made-up activity at launch (FG_ISLAND_DEMO, IslandDemo in AppDelegate.swift: a cash session
# running or paused, a tournament run with re-entry open or closed). This puts the app in the background (Settings
# opens over it) and photographs the compact island, then waits for the alert the app sends from the background and
# photographs that: iOS shows an alert as the EXPANDED island on a phone with one, and as the lock screen's card in a
# banner on a phone without (the simulator has no lock button a script can press). Pictures go to $OUT.
#
# Run by .github/workflows/ios-build-check.yml after the hand-link check, whose Debug build it reuses (it builds the
# app itself when there is none). By hand on the Mac, from the repo root:
#   ./scripts/island-shots.sh
# Env: DEVICES ("Name|Fallback;Next phone"), DEMOS ("cash paused tournament closed"), OUT (default island-shots/).
set -uo pipefail

DEVICES="${DEVICES:-iPhone 17 Pro|iPhone 16 Pro;iPhone 16e|iPhone SE (3rd generation)}"
DEMOS="${DEMOS:-cash paused tournament closed waiting}"
APPID="app.futurega.me.beta"
OUT="${OUT:-island-shots}"
BUILD_DIR="${RUNNER_TEMP:-/tmp}/alc-build"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# ── The app, Debug, for the simulator (as scripts/app-link-check.sh builds it) ─
build() {
  set -e
  [ -d node_modules ] || npm install
  local hash; hash=$(shasum vite-app/package-lock.json | cut -d' ' -f1)
  local stamp=vite-app/node_modules/.install-lock-hash
  if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$hash" ]; then (cd vite-app && npm ci); echo "$hash" > "$stamp"; fi
  node build.js
  npx cap sync ios
  ./scripts/build-capacitor-xcframeworks.sh --ios-only
  rm -rf "$BUILD_DIR"
  xcodebuild -project ios/App/App.xcodeproj -scheme futurega.me -configuration Debug \
    -destination 'generic/platform=iOS Simulator' -derivedDataPath "$BUILD_DIR" \
    CODE_SIGNING_ALLOWED=NO build > "${RUNNER_TEMP:-/tmp}/island-xcodebuild.log" 2>&1 \
    || { tail -60 "${RUNNER_TEMP:-/tmp}/island-xcodebuild.log"; return 1; }
  set +e
}

app() { find "$BUILD_DIR/Build/Products/Debug-iphonesimulator" -maxdepth 1 -name '*.app' 2>/dev/null | head -1; }
APP=$(app)
if [ -z "$APP" ]; then
  ( build ) || { echo "- FAIL: the app did not build for the simulator" >> "$SUMMARY"; exit 1; }
  APP=$(app)
fi
[ -n "$APP" ] || { echo "no .app built" >&2; exit 1; }
echo "app: $APP"
# A ref from before the made-up activity (IslandDemo) has nothing to photograph.
if ! grep -rqa FG_ISLAND_DEMO "$APP"; then
  echo "- SKIP: this build has no made-up activity (FG_ISLAND_DEMO)" >> "$SUMMARY"; echo "no FG_ISLAND_DEMO in the app"; exit 0
fi

# Wait up to $2 seconds for a line of the app's output.
waitfor() {
  local log="$1" limit="$2" pat="$3" t=0
  while [ "$t" -lt "$limit" ]; do
    grep -q "$pat" "$log" 2>/dev/null && return 0
    sleep 1; t=$((t + 1))
  done
  return 1
}

rm -rf "$OUT" && mkdir -p "$OUT"
echo "### The Live Activity in the simulator" >> "$SUMMARY"
SHOTS=0
IFS=';' read -ra PHONES <<< "$DEVICES"
for GROUP in "${PHONES[@]}"; do
  PICK=$(xcrun simctl list devices available -j | WANT="$GROUP" /usr/bin/python3 -c "
import json, os, sys
d = json.load(sys.stdin)['devices']
for want in os.environ['WANT'].split('|'):
    rows = [x for rt, xs in d.items() if 'iOS' in rt for x in xs if x['name'] == want.strip()]
    if rows:
        print(rows[-1]['udid'] + ' ' + want.strip()); break
")
  if [ -z "$PICK" ]; then echo "- SKIP $GROUP: no such simulator here" >> "$SUMMARY"; continue; fi
  UDID="${PICK%% *}"; NAME="${PICK#* }"; SLUG=$(echo "$NAME" | tr -c 'A-Za-z0-9' '-')
  xcrun simctl shutdown "$UDID" 2>/dev/null || true
  xcrun simctl erase "$UDID"
  xcrun simctl boot "$UDID" 2>/dev/null || true
  xcrun simctl bootstatus "$UDID" -b > /dev/null
  # The clock in the status bar at 9:41, as Apple's own pictures, so two runs compare.
  xcrun simctl status_bar "$UDID" override --time "9:41" --batteryState charged --batteryLevel 100 2>/dev/null || true
  xcrun simctl install "$UDID" "$APP"
  for DEMO in $DEMOS; do
    LOG="$OUT/${SLUG}${DEMO}.log"
    # --console-pty: on a pipe the app's stdout is block-buffered and lost when the app is ended.
    SIMCTL_CHILD_FG_ISLAND_DEMO="$DEMO" xcrun simctl launch --console-pty --terminate-running-process "$UDID" "$APPID" > "$LOG" 2>&1 &
    LPID=$!
    if ! waitfor "$LOG" 60 '\[island-demo\] started'; then
      echo "- $NAME, $DEMO: the activity did not start ($(grep -o '\[island-demo\].*' "$LOG" | head -1))" >> "$SUMMARY"
    else
      sleep 2
      xcrun simctl launch "$UDID" com.apple.Preferences > /dev/null 2>&1 || true
      if waitfor "$LOG" 20 '\[island-demo\] background'; then
        sleep 2
        xcrun simctl io "$UDID" screenshot "$OUT/${SLUG}${DEMO}-1-compact.png" > /dev/null 2>&1 && SHOTS=$((SHOTS + 1))
        if waitfor "$LOG" 20 '\[island-demo\] alert 1'; then
          sleep 1
          xcrun simctl io "$UDID" screenshot "$OUT/${SLUG}${DEMO}-2-alert.png" > /dev/null 2>&1 && SHOTS=$((SHOTS + 1))
          sleep 2
          xcrun simctl io "$UDID" screenshot "$OUT/${SLUG}${DEMO}-3-alert.png" > /dev/null 2>&1 && SHOTS=$((SHOTS + 1))
        else
          echo "- $NAME, $DEMO: no alert was sent" >> "$SUMMARY"
        fi
        echo "- $NAME, $DEMO: photographed" >> "$SUMMARY"
      else
        echo "- $NAME, $DEMO: the app never went to the background" >> "$SUMMARY"
      fi
    fi
    xcrun simctl terminate "$UDID" "$APPID" 2>/dev/null || true
    kill "$LPID" 2>/dev/null || true
    wait "$LPID" 2>/dev/null || true
  done
  xcrun simctl shutdown "$UDID" 2>/dev/null || true
done
echo "$SHOTS pictures in $OUT"
[ "$SHOTS" -gt 0 ] || exit 1
