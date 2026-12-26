#!/bin/sh
# Rebuilds the bundled fonts (owner, 2026-11-27: Inter for the app and the
# site's text, Geist for the site's headings). Needs fontTools + brotli
# (`python3 -m venv v && v/bin/pip install fonttools brotli`, then run with
# that venv's bin on PATH). Sources: google/fonts, ofl/inter and ofl/geist
# (OFL-1.1, no Reserved Font Name). Each file keeps every OpenType feature
# and its name table (the copyright and licence fields), and only:
#   Latin, Latin Extended A/B, IPA/spacing/combining marks, Latin Extended
#   Additional, punctuation, currency (₺ €), letterlike, arrows, the minus,
#   the Mac key symbols (⌘ ⌥ ⇧ ⌫ ⎋ ⏎), geometric shapes, ✓ ✗.
# Inter's optical size is pinned to 14 (text): the app and the site use it
# at 11–20px, and the file drops from 210 KB to 140 KB.
# Usage: scripts/build-fonts.sh <dir with Inter[opsz,wght].ttf and Geist[wght].ttf>
set -eu
SRC=${1:?folder with the google/fonts TTFs}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
U="U+0000-024F,U+0259,U+02B0-036F,U+1E00-1EFF,U+2000-206F,U+20A0-20CF,U+2100-215F,U+2190-21FF,U+2212,U+2215,U+2303,U+2318,U+2325,U+2326,U+232B,U+2387,U+238B,U+23CE,U+25A0-25FF,U+2713,U+2717,U+FEFF,U+FFFD"
T=$(mktemp -d)
fonttools varLib.instancer "$SRC/Inter[opsz,wght].ttf" opsz=14 -o "$T/inter.ttf"
sub() { pyftsubset "$1" --unicodes="$U" --layout-features='*' --name-IDs='*' --name-languages='*' --flavor=woff2 --no-hinting --desubroutinize --output-file="$2"; }
sub "$T/inter.ttf" "$ROOT/src/assets/fonts/inter.woff2"
sub "$SRC/Geist[wght].ttf" "$T/geist.woff2"
# the site (its repository checked out at backend/) cuts both down further by itself
if [ -f "$ROOT/backend/scripts/site-fonts.py" ]; then
  python3 "$ROOT/backend/scripts/site-fonts.py" "$ROOT/src/assets/fonts/inter.woff2" "$T/geist.woff2"
fi
rm -rf "$T"
