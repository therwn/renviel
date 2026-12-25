#!/bin/bash
# One-time setup for building the Windows installer ON THIS MAC (Tauri's
# cross-compilation: cargo-xwin + NSIS) — no Windows machine, no GitHub
# Actions minutes, no Homebrew / sudo. Everything lands in ~/.renviel-build:
#
#   llvm/   clang-cl, lld-link, llvm-rc, llvm-lib (+ clang's headers) cut from
#           the official LLVM macOS release
#   nsis/   makensis 3.12 built from source (the Homebrew recipe) + the
#           official Windows stubs/plugins in share/nsis
#   venv/   scons (NSIS build) and Pillow (nsis-art.py)
#
# Everything this script fetches is pinned: the NSIS source + stubs and the
# LLVM tarball by SHA-256 (checked on a file BEFORE it is unpacked), scons
# and Pillow by version + wheel hashes (`pip --require-hashes`), cargo-xwin
# by exact version (`cargo install --locked`). To move one, change the pin
# and its digest together, from the publisher's own metadata (GitHub's
# release API `assets[].digest`, PyPI's JSON API `urls[].digests.sha256`).
#
# cargo-xwin downloads Microsoft's CRT / Windows SDK on the first build — the
# Visual Studio Build Tools license applies (accepted by the project owner).
set -euo pipefail

B="$HOME/.renviel-build"
LLVM_TAG=llvmorg-23.1.2
NSIS_VER=3.12
NSIS_SRC_SHA=f3ed7a8e4aa2cf4e8cf47d3b563a02559e0cb4934db2662b2f9661b824e2b186
NSIS_ZIP_SHA=56581f90db321581c5381193d796fffcf2d24b2f8fed2160a6c6a3baa67f2c4f
# SHA-256 of LLVM-23.1.2-macOS-ARM64.tar.xz as GitHub's release API records
# it (llvm/llvm-project, tag llvmorg-23.1.2, assets[].digest, 2026-10-10)
LLVM_SHA=d7c26fc6177e42842e2d1ffaad31aec057c56a924392b1a23d830abe2c5d53b1
XWIN_VER=0.23.1
mkdir -p "$B/src"

rustup target add x86_64-pc-windows-msvc
# an installed cargo-xwin of another version is replaced by the pinned one
xwin_have=$(cargo install --list | grep "^cargo-xwin v$XWIN_VER:" || true)
[ -n "$xwin_have" ] || cargo install --locked --version "$XWIN_VER" cargo-xwin

if [ ! -x "$B/llvm/bin/clang-cl" ]; then
  echo "==> LLVM (${LLVM_TAG#llvmorg-}, only the Windows cross tools)"
  llvm_name="LLVM-${LLVM_TAG#llvmorg-}-macOS-ARM64.tar.xz"
  # to a file first and checked, never streamed into tar unverified (1.5 GB)
  rm -f "$B/src/$llvm_name"
  curl -fSL --retry 3 -o "$B/src/$llvm_name" \
    "https://github.com/llvm/llvm-project/releases/download/$LLVM_TAG/$llvm_name"
  if ! (cd "$B/src" && printf '%s  %s\n' "$LLVM_SHA" "$llvm_name" | shasum -a 256 -c -); then
    rm -f "$B/src/$llvm_name"
    echo "LLVM download does not match its pinned SHA-256; removed it." >&2
    exit 1
  fi
  mkdir -p "$B/llvm"
  tar -xJf "$B/src/$llvm_name" -C "$B/llvm" --strip-components=1 \
    --include '*/bin/clang' --include '*/bin/clang-[0-9]*' --include '*/bin/clang-cl' \
    --include '*/bin/lld' --include '*/bin/lld-link' --include '*/bin/llvm-rc' \
    --include '*/bin/llvm-ar' --include '*/bin/llvm-lib' --include '*/lib/clang/*'
  rm -f "$B/src/$llvm_name"
fi

python3 -m venv "$B/venv"
# Both packages have no dependencies, so the file lists the whole tree. The
# hashes are the wheels PyPI publishes for the pinned versions (pillow: every
# macOS wheel of the release, so any Python the venv was made with works;
# --only-binary keeps pip from building an unhashed sdist's build deps).
cat > "$B/src/build-requirements.txt" <<'REQ'
scons==4.11.1 \
    --hash=sha256:454cef364348053422696e3d2ecb4fa593c96a624f955842eaaea64f95c8d11d
pillow==12.3.0 \
    --hash=sha256:6c0016e7b354317c4e9e525b937ac8596c38d2d232b419529b9cd7a1cd46e39a \
    --hash=sha256:bcc33feacfaefce60c12fd500a277533bdc02b10a19f7f6d348763d8140bbba7 \
    --hash=sha256:00808c5e14ef63ac5161091d242999076604ff74b883423a11e5d7bbb38bf756 \
    --hash=sha256:37d6d0a00072fd2948eb22bce7e1475f34569d90c87c59f7a2ec59541b77f7a6 \
    --hash=sha256:ba09209fbe443b4acccebe845d8a138b89a8f4fbaeedd44953490b5315d5e965 \
    --hash=sha256:ffd0c5368496f41b0944be820fcb7a838aa6e623d250b01acf2643939c3f99d7 \
    --hash=sha256:7a743ff716f746fc19a9557f60dab1600d4613255f8a7aeb3cdde4db7eb15a66 \
    --hash=sha256:d69141514cc30b774ceea5e3ed3a6635c8d8a96edf664689b890f4089111fb35 \
    --hash=sha256:ba54cfebe86920a559a7c4d6b9050791c20513650a1952ebe3368c7dc70306f8 \
    --hash=sha256:e158cb00350dc278f3b91551101aa7d12415a66ebf2c91d8d5ac14e56ddd3ad0 \
    --hash=sha256:164b31cd1a0490ab6efae01aa5df49da7061be0af1b30e035b6e9a1bfe34ee6e \
    --hash=sha256:5afb51d599ea772b8365ae807ae557f18bccfe46ab261fd1c2a9ed700fc6eb17 \
    --hash=sha256:dc624f6bc473dacdf7ef7eb8678d0d08edf15cd94fad6ae5c7d6cc67a4e4902f \
    --hash=sha256:71d6097b330eea8fd15097780c8e89cb1a8ce7838669f48c5bacd6f663dd4701 \
    --hash=sha256:e9871b1ffbfa9656b60aeee92ed5136a5742696006fa322b29ea3d8da0ecc9cf \
    --hash=sha256:53aa02d20d10c3d814d536aa4e5ac9b84ca0ff5a88377963b085ad6822f93e64 \
    --hash=sha256:b3c777e849237620b022f7f297dd67705f9f5cf1685f09f02e46f93e92725468 \
    --hash=sha256:b343699e8308bdc51978310e1c959c584e7869cc8c40780058c87da7781a1e94
REQ
"$B/venv/bin/pip" install -q --require-hashes --only-binary=:all: --no-deps \
  -r "$B/src/build-requirements.txt"

if [ ! -x "$B/nsis/bin/makensis" ]; then
  echo "==> makensis $NSIS_VER"
  cd "$B/src"
  curl -fsSL -o "nsis-$NSIS_VER-src.tar.bz2" "https://downloads.sourceforge.net/project/nsis/NSIS%203/$NSIS_VER/nsis-$NSIS_VER-src.tar.bz2"
  curl -fsSL -o "nsis-$NSIS_VER.zip" "https://downloads.sourceforge.net/project/nsis/NSIS%203/$NSIS_VER/nsis-$NSIS_VER.zip"
  printf '%s  %s\n%s  %s\n' "$NSIS_SRC_SHA" "nsis-$NSIS_VER-src.tar.bz2" "$NSIS_ZIP_SHA" "nsis-$NSIS_VER.zip" | shasum -a 256 -c
  rm -rf "nsis-$NSIS_VER-src" zip && tar -xjf "nsis-$NSIS_VER-src.tar.bz2"
  (cd "nsis-$NSIS_VER-src" && "$B/venv/bin/scons" makensis CC=/usr/bin/clang CXX=/usr/bin/clang++ \
    PREFIX="$B/nsis" PREFIX_DOC="$B/nsis/share/nsis/Docs" SKIPMISC=all SKIPPLUGINS=all \
    SKIPSTUBS=all SKIPUTILS=all STRIP=0 VERSION="$NSIS_VER")
  mkdir -p "$B/nsis/bin" "$B/nsis/share/nsis" zip
  cp "nsis-$NSIS_VER-src/build/urelease/makensis/makensis" "$B/nsis/bin/"
  unzip -q "nsis-$NSIS_VER.zip" -d zip && cp -R "zip/nsis-$NSIS_VER/"* "$B/nsis/share/nsis/"
fi

echo "Windows build tools ready in $B"
