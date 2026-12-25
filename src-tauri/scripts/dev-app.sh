#!/bin/bash
# Cargo runner for `cargo run` / `tauri dev` on macOS: wraps the freshly built
# binary in a minimal .app bundle and opens it via LaunchServices. This makes the
# app its own TCC responsible process — running the bare binary under a
# terminal/IDE attributes privacy requests (mic, speech recognition) to the
# parent app, which lacks the usage descriptions and gets the app killed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN_PATH="$1"
shift || true

# Non-app binaries (tests, benches, build helpers) run directly.
if [[ "$(basename "$BIN_PATH")" != "Renviel" ]]; then
  exec "$BIN_PATH" "$@"
fi

APP="$(dirname "$BIN_PATH")/Renviel.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN_PATH" "$APP/Contents/MacOS/Renviel"
echo -n "APPL????" > "$APP/Contents/PkgInfo"
[ -f "$ROOT/icons/icon.icns" ] && cp "$ROOT/icons/icon.icns" "$APP/Contents/Resources/icon.icns"

PLIST="$APP/Contents/Info.plist"
cp "$ROOT/Info.plist" "$PLIST"
pb() { /usr/libexec/PlistBuddy -c "Add :$1 string $2" "$PLIST" 2>/dev/null || /usr/libexec/PlistBuddy -c "Set :$1 $2" "$PLIST"; }
pb CFBundlePackageType APPL
pb CFBundleExecutable Renviel
pb CFBundleIdentifier com.renviel.app
pb CFBundleName Renviel
pb CFBundleDisplayName Renviel
pb CFBundleShortVersionString 0.1.0
pb CFBundleVersion 0.1.0
pb CFBundleIconFile icon.icns
pb LSMinimumSystemVersion 11.0
pb NSPrincipalClass NSApplication
/usr/libexec/PlistBuddy -c "Add :NSHighResolutionCapable bool true" "$PLIST" 2>/dev/null || true

# Sign with a stable identity so macOS recognizes the dev app across
# rebuilds. Adhoc signatures are cdhash-based: every relink looks like a new
# app, so TCC (mic/speech) re-prompts and the Keychain asks again for the
# account token even after "Always Allow". Preference: a self-signed
# "Renviel Dev" cert, else any "Apple Development" identity; adhoc only if
# neither exists. The identifier is pinned so the designated requirement
# (identity + identifier) stays identical between builds.
IDENTITIES="$(security find-identity -v -p codesigning 2>/dev/null)"
SIGN_ID=""
if printf '%s' "$IDENTITIES" | grep -q '"Renviel Dev"'; then
  SIGN_ID="Renviel Dev"
else
  SIGN_ID="$(printf '%s\n' "$IDENTITIES" | sed -n 's/.*"\(Apple Development:[^"]*\)".*/\1/p' | head -n 1)"
fi
if [ -n "$SIGN_ID" ]; then
  codesign --force --identifier com.renviel.app -s "$SIGN_ID" "$APP" >/dev/null 2>&1 \
    || echo "dev-app: codesign with \"$SIGN_ID\" failed — using adhoc signature" >&2
fi
touch "$APP"

# Only this checkout's dev app is ever stopped. An installed Renviel holds the
# single-instance lock and the same ~/.renviel, so the dev app can't open
# beside it: say so instead of killing it (its turns and terminals with it).
DEV_BIN="$APP/Contents/MacOS/Renviel"
dev_pids() { ps -Axo pid=,comm= | awk -v bin="$DEV_BIN" '{ pid=$1; sub(/^ *[0-9]+ /, ""); if ($0 == bin) print pid }'; }
cleanup() { local p; for p in $(dev_pids); do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT INT TERM
cleanup
for _ in 1 2 3 4 5 6 7 8 9 10; do
  pgrep -x Renviel >/dev/null || break
  sleep 0.3
done
if pgrep -x Renviel >/dev/null; then
  echo "dev-app: Renviel is already running. Quit it, then run this again (a dev build uses the same ~/.renviel)." >&2
  exit 1
fi

if (($#)); then
  open -n -W "$APP" --args "$@"
else
  open -n -W "$APP"
fi
