#!/bin/bash
# The whole release, on the maintainer's Mac: no CI, no hosted runner.
#
#   src-tauri/scripts/release.sh vX.Y.Z             # build + upload to a draft
#   src-tauri/scripts/release.sh vX.Y.Z --publish   # …then publish it
#   src-tauri/scripts/release.sh vX.Y.Z --dry-run   # build + sign only
#   … --notes FILE   (or RELEASE_NOTES=FILE)          # what's new, Markdown
#   … --required                                     # no "Remind me later"
#
# macOS (Apple Silicon + Intel): `tauri build` signs the app with the
# Developer ID from the login keychain (hardened runtime); each .dmg is signed,
# notarized (Apple checks the app inside it too) and stapled. Windows: built
# here with cargo-xwin + NSIS (src-tauri/scripts/setup-windows-build.sh once);
# Windows has no code-signing cert, so SmartScreen asks once. Updater bundles
# are signed with ~/.tauri/renviel.key (password in the keychain). Everything
# goes to a draft release in the source's own repository (the app's updater
# endpoints point there) with a latest.json for every platform; --publish
# un-drafts it and copies latest.json to the rolling `beta` feed unless that
# feed already offers a newer version (a stable hotfix after a newer beta must
# not move it back).
#
# The release's tag names the commit its files were built from, so a release
# needs a clean tree at a commit that is on GitHub's main (--dry-run doesn't).
#
# The notes file (plain Markdown) is English first; other languages may
# follow, each opened by a line `<!-- lang: tr -->` — the app's What's new and
# the site's release notes show the reader's language, else the English. Its
# English part becomes latest.json `notes`, the whole of it the top of the
# GitHub release body, with the other languages folded away there. Without one the feed's notes only point at the release
# page, so write them there then. --required writes `required: true` into the
# feed: the app's update card then offers no "Remind me later".
#
# Needs: gh signed in with write access to therwn/renviel, and the
# App Store Connect API key: APPLE_API_KEY_PATH (default: the first
# ~/.tauri/notary/AuthKey_*.p8; key id from its name, or APPLE_API_KEY_ID)
# plus APPLE_API_ISSUER (or the file ~/.tauri/notary/issuer).
set -euo pipefail

fail() { echo "error: $*" >&2; exit 1; }

TAG="${1:?usage: release.sh vX.Y.Z [--publish|--dry-run] [--notes FILE] [--required]}"
shift
MODE=""
NOTES="${RELEASE_NOTES:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --publish | --dry-run)
      [ -z "$MODE" ] || [ "$MODE" = "$1" ] || fail "--publish and --dry-run exclude each other"
      MODE="$1" ;;
    --notes) [ $# -ge 2 ] || fail "--notes needs a file"; NOTES="$2"; shift ;;
    --notes=*) NOTES="${1#--notes=}" ;;
    --required) export RENVIEL_REQUIRED=1 ;;
    *) fail "unknown argument: $1" ;;
  esac
  shift
done
if [ -n "$NOTES" ]; then
  [ -f "$NOTES" ] || fail "release notes file not found: $NOTES"
  grep -q '[^[:space:]]' "$NOTES" || fail "release notes file is empty: $NOTES"
  # absolute before the cd below — the path is relative to where this started
  NOTES="$(cd "$(dirname "$NOTES")" && pwd)/$(basename "$NOTES")"
fi
REPO=therwn/renviel
cd "$(dirname "$0")/../.."

# the tag can only name a commit: nothing here may differ from it, now or when
# the last build is done (an edit while it runs would be in the files)
commit=$(git rev-parse HEAD)
same_as_commit() {
  [ -z "$(git status --porcelain)" ] || fail "the tree has changes that aren't committed: $(git status --porcelain | head -3 | tr '\n' ' ')"
  [ "$(git rev-parse HEAD)" = "$commit" ] || fail "HEAD moved while this ran: the files were built from $commit"
}
# …and one people can open: on GitHub's main, with no other commit under this tag
tag_is_free() {
  local on_main tagged
  on_main=$(gh api "repos/$REPO/compare/$commit...main" --jq .status 2>/dev/null) || on_main=
  case "$on_main" in identical | ahead) ;; *) fail "commit $commit isn't on $REPO's main: push it first" ;; esac
  # gh prints GitHub's answer for a missing tag too, so only its exit code counts
  tagged=$(gh api "repos/$REPO/git/ref/tags/$TAG" --jq .object.sha 2>/dev/null) || return 0
  [ "$tagged" = "$commit" ] || fail "$TAG is published from another commit ($tagged): raise the version"
  # new files under the beta feed's old signatures: only --publish puts that right
  [ "$MODE" = --publish ] || fail "$TAG is published already: rebuild it with --publish, or raise the version"
}

# the notes as the release page shows them (other languages folded away), made
# before the long build: a mistyped `<!-- lang: … -->` stops here
page_notes=
[ -z "$NOTES" ] || page_notes=$(node src-tauri/scripts/release-feed.mjs page-notes "$NOTES") || fail "can't read the release notes: $NOTES"

ver=$(node -p "require('./src-tauri/tauri.conf.json').version")
[ "v$ver" = "$TAG" ] || fail "$TAG doesn't match tauri.conf.json version $ver"
# one build time for every binary of this release (build.rs bakes it in) and
# the feed's pub_date: the version can stay the same through the beta — an
# installed copy updates when the feed's build is newer than its own
# (main::update_is_newer). Rerunning a release rebuilds, so it restamps.
export RENVIEL_BUILD_TS="${RENVIEL_BUILD_TS:-$(date +%s)}"

identity=$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application:[^"]*\)".*/\1/p' | head -1)
[ -n "$identity" ] || fail "no \"Developer ID Application\" identity in the keychain"
[ -f "$HOME/.tauri/renviel.key" ] || fail "updater key ~/.tauri/renviel.key is missing"
export PATH="$HOME/.renviel-build/nsis/bin:$HOME/.renviel-build/llvm/bin:$PATH"
command -v makensis >/dev/null && command -v clang-cl >/dev/null && command -v cargo-xwin >/dev/null ||
  fail "Windows build tools missing — run src-tauri/scripts/setup-windows-build.sh once"
# makensis aborts with std::bad_alloc on macOS without a UTF-8 locale (NSIS bug #1165)
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8

if [ "$MODE" != --dry-run ]; then
  key="${APPLE_API_KEY_PATH:-$(ls "$HOME"/.tauri/notary/AuthKey_*.p8 2>/dev/null | head -1)}"
  [ -n "$key" ] && [ -f "$key" ] || fail "App Store Connect key not found (APPLE_API_KEY_PATH or ~/.tauri/notary/AuthKey_<id>.p8)"
  key_id="${APPLE_API_KEY_ID:-$(basename "$key" .p8 | sed 's/^AuthKey_//')}"
  issuer="${APPLE_API_ISSUER:-$(cat "$HOME/.tauri/notary/issuer" 2>/dev/null || true)}"
  [ -n "$issuer" ] || fail "APPLE_API_ISSUER not set (or ~/.tauri/notary/issuer)"
  notary=(--key "$key" --key-id "$key_id" --issuer "$issuer")
  gh auth status >/dev/null 2>&1 || fail "gh isn't signed in"
  same_as_commit
  tag_is_free
  # warned before the long build, so there's time to Ctrl-C and add them
  [ -n "$NOTES" ] || echo "warning: no --notes FILE / RELEASE_NOTES — the update dialog will only point at the release page" >&2
fi

export APPLE_SIGNING_IDENTITY="$identity"
TAURI_SIGNING_PRIVATE_KEY="$(cat "$HOME/.tauri/renviel.key")"
export TAURI_SIGNING_PRIVATE_KEY
# the key is encrypted; its password lives in the login keychain only
TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(security find-generic-password -s renviel-updater-key -a renviel -w 2>/dev/null)" ||
  fail "updater key password missing from the login keychain (service renviel-updater-key, account renviel)"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD
# a wrong password would only show after the first build, so sign something now
probe=$(mktemp -d)
echo probe > "$probe/file"
npx tauri signer sign "$probe/file" >/dev/null 2>&1 || fail "the updater key doesn't open with the keychain's password"
rm -rf "$probe"

# off in tauri.conf.json: it needs the key above, and a build from source has none
updater='{"bundle":{"createUpdaterArtifacts":true}}'

# rustc writes each crate's source path into the binary (panic locations):
# neutral names instead of this Mac's folders. The last matching prefix wins,
# so the home folder comes first. cargo-xwin reads RUSTFLAGS and adds its own.
case "$HOME$PWD" in *[[:space:]]*) fail "the compiler flags can't hold a path with a space: $HOME, $PWD" ;; esac
export RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }\
--remap-path-prefix=$HOME=/home \
--remap-path-prefix=$PWD=/renviel \
--remap-path-prefix=$HOME/.rustup=/rustup \
--remap-path-prefix=$HOME/.cargo/registry/src=/cargo"

# stops the release when a built program still names this Mac's home folder
no_home_paths() {
  local bin="$1" re hits
  [ -f "$bin" ] || fail "$bin was not built"
  re=$(printf '%s\n' "$HOME" "/Users/$(id -un)" | sed 's/[][\.*^$]/\\&/g; s/$/[ -~]\\{0,100\\}/')
  # grep exits 1 when nothing matches, 2 when it couldn't read
  hits=$(LC_ALL=C grep -a -o -e "$re" "$bin") || [ $? -eq 1 ] || fail "couldn't check $bin"
  [ -n "$hits" ] || return 0
  printf '%s\n' "$hits" | sort -u | sed -n '1,5p' >&2
  fail "$bin holds this Mac's home folder ($(printf '%s\n' "$hits" | wc -l | tr -d ' ') times)"
}

out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
declare -a submissions=()

# macOS: build + sign both, send both .dmg files to Apple, wait later
for target in aarch64-apple-darwin x86_64-apple-darwin; do
  arch=$([ "$target" = aarch64-apple-darwin ] && echo aarch64 || echo x64)
  echo "==> $target"
  rustup target add "$target" >/dev/null
  bundle="src-tauri/target/$target/release/bundle"
  # an earlier version's update bundle has the same name: never ship that one
  rm -f "$bundle/macos/Renviel.app.tar.gz" "$bundle/macos/Renviel.app.tar.gz.sig"
  npx tauri build --target "$target" --config "$updater"
  no_home_paths "$bundle/macos/Renviel.app/Contents/MacOS/Renviel"
  codesign --verify --strict "$bundle/macos/Renviel.app"
  dmg="$out/Renviel_${ver}_${arch}.dmg"
  # the exact file this version's build wrote: the bundle folder persists
  # between releases, and a glob + head -1 could ship an older build's dmg
  # under this version's name
  built="$bundle/dmg/Renviel_${ver}_${arch}.dmg"
  [ -f "$built" ] || fail "$built was not built (tauri wrote: $(ls "$bundle"/dmg 2>/dev/null | tr '\n' ' '))"
  cp "$built" "$dmg"
  codesign --force --sign "$identity" --timestamp "$dmg"
  cp "$bundle/macos/Renviel.app.tar.gz" "$out/Renviel_${arch}.app.tar.gz"
  cp "$bundle/macos/Renviel.app.tar.gz.sig" "$out/Renviel_${arch}.app.tar.gz.sig"
  if [ "$MODE" != --dry-run ]; then
    id=$(xcrun notarytool submit "$dmg" "${notary[@]}" --output-format json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).id))')
    echo "    notarization $id"
    submissions+=("$id:$dmg")
  fi
done

# Windows, cross-compiled while Apple works
echo "==> x86_64-pc-windows-msvc"
# C code's own paths (`__FILE__` in aws-lc-sys): its build renames them on
# macOS, not for clang-cl. The cc crate adds TARGET_CFLAGS to cargo-xwin's
# flags; host tools don't get them.
TARGET_CFLAGS="${TARGET_CFLAGS:+$TARGET_CFLAGS }/clang:-ffile-prefix-map=$HOME=/home" \
  npx tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis --config "$updater"
no_home_paths src-tauri/target/x86_64-pc-windows-msvc/release/Renviel.exe
nsis="src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis"
cp "$nsis/Renviel_${ver}_x64-setup.exe" "$nsis/Renviel_${ver}_x64-setup.exe.sig" "$out/"

if [ "$MODE" = --dry-run ]; then
  ls -la "$out"
  echo "dry run: built and signed, nothing notarized or uploaded"
  exit 0
fi

same_as_commit
for s in "${submissions[@]}"; do
  id="${s%%:*}" dmg="${s#*:}"
  xcrun notarytool wait "$id" "${notary[@]}" --timeout 2h
  status=$(xcrun notarytool info "$id" "${notary[@]}" --output-format json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).status))')
  if [ "$status" != Accepted ]; then
    xcrun notarytool log "$id" "${notary[@]}" || true
    fail "notarization $id: $status"
  fi
  xcrun stapler staple "$dmg"
  spctl -a -t open --context context:primary-signature "$dmg"
done

# latest.json for every platform (the updater prefers the NSIS installer),
# with the notes the in-app update dialog shows
node src-tauri/scripts/release-feed.mjs latest "$out" "$TAG" "$ver" "$REPO" "$NOTES"

# the Homebrew cask and winget manifests of this build (the stapled .dmg files'
# sums), rendered into packaging/out only: submitting them is the owner's step
# (packaging/README.md). A failure here never stops the release.
node packaging/generate.mjs --dir "$out" --out "$PWD/packaging/out" || echo "    packaging manifests not rendered"

# the release page: what's new (when given) above the downloads
files="https://github.com/$REPO/releases/download/$TAG"
{
  [ -z "$NOTES" ] || printf "### What's new\n\n%s\n\n" "$page_notes"
  # "### Download" ends the notes for the app and the site: keep it as it is
  cat <<EOF
### Download

- [macOS, Apple Silicon]($files/Renviel_${ver}_aarch64.dmg)
- [macOS, Intel]($files/Renviel_${ver}_x64.dmg)
- [Windows]($files/Renviel_${ver}_x64-setup.exe)

If Windows shows “Windows protected your PC”, click **More info**, then **Run anyway**.
EOF
} > "$out/notes.md"

# the draft (reused when this reruns for the same tag)
release_id=$(gh api "repos/$REPO/releases?per_page=30" --jq ".[] | select(.tag_name == \"$TAG\") | .id" | head -1)
if [ -z "$release_id" ]; then
  prerelease=$([[ "$TAG" == *-* ]] && echo true || echo false)
  release_id=$(gh api "repos/$REPO/releases" -f tag_name="$TAG" -f target_commitish="$commit" \
    -f name="Renviel $TAG" -F body=@"$out/notes.md" -F draft=true -F prerelease="$prerelease" --jq .id)
else
  # a rerun: the draft's tag goes to the commit of the new files
  gh api -X PATCH "repos/$REPO/releases/$release_id" -f target_commitish="$commit" >/dev/null
  # …and with (new) notes, the page stays in step with the feed's
  [ -z "$NOTES" ] || gh api -X PATCH "repos/$REPO/releases/$release_id" -F body=@"$out/notes.md" >/dev/null
fi
gh release upload "$TAG" -R "$REPO" --clobber \
  "$out"/*.dmg "$out"/*.app.tar.gz "$out"/*.app.tar.gz.sig \
  "$out/Renviel_${ver}_x64-setup.exe" "$out/Renviel_${ver}_x64-setup.exe.sig" "$out/latest.json"
echo "==> $TAG draft is complete"

if [ "$MODE" = --publish ]; then
  gh api -X PATCH "repos/$REPO/releases/$release_id" -F draft=false >/dev/null
  # the in-app beta channel reads releases/download/beta/latest.json
  gh release view beta -R "$REPO" >/dev/null 2>&1 ||
    gh release create beta -R "$REPO" --target main --prerelease \
      --title "Beta channel feed" --notes "Update feed for the in-app beta channel — download installers from the versioned releases."
  # …but never backwards: a stable hotfix published after a newer beta would
  # take that beta out of the feed (stable users who pick Beta get nothing)
  has_feed=$(gh release view beta -R "$REPO" --json assets --jq 'any(.assets[]; .name == "latest.json")')
  [ "$has_feed" != true ] || gh release download beta -R "$REPO" -p latest.json -O "$out/beta-latest.json"
  verdict=$(node src-tauri/scripts/release-feed.mjs beta-verdict "$out/latest.json" "$out/beta-latest.json")
  if [ "$verdict" = replace ]; then
    gh release upload beta "$out/latest.json" -R "$REPO" --clobber
  else
    echo "    beta feed left at ${verdict#keep } (newer than $ver)"
  fi
  echo "==> $TAG published"
fi
