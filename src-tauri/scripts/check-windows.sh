#!/bin/bash
# Typecheck + clippy the Windows build on macOS — no Windows SDK needed.
#
# ring's C sources and tauri's .rc resources need MSVC tools (cl, lib,
# llvm-rc). `cargo check` links nothing, so stand-ins that only create the
# expected output files are enough, and every #[cfg(target_os = "windows")]
# arm of OUR code is checked for real. Use it before pushing (CI minutes are
# scarce); it is not a substitute for running the app on Windows.
set -euo pipefail
cd "$(dirname "$0")/.."
rustup target add x86_64-pc-windows-msvc >/dev/null
fake="$(pwd)/target/fake-msvc"
mkdir -p "$fake"
cat > "$fake/cl" <<'SH'
#!/bin/sh
# compile / archive stand-in: create the -Fo / -out: / -o target, nothing else
next=0
for a in "$@"; do
  if [ "$next" = 1 ]; then : > "$a"; next=0; continue; fi
  case "$a" in
    -Fo*|/Fo*) : > "${a#???}" ;;
    -out:*|/OUT:*|-OUT:*) : > "${a#*:}" ;;
    -o) next=1 ;;
  esac
done
SH
cat > "$fake/llvm-rc" <<'SH'
#!/bin/sh
# resource compiler stand-in: create the /fo target
prev=""
for a in "$@"; do
  case "$prev" in /fo|-fo|/FO|-FO) : > "$a" ;; esac
  case "$a" in /fo?*|-fo?*) : > "${a#???}" ;; esac
  prev="$a"
done
SH
cp "$fake/cl" "$fake/lib"
chmod +x "$fake/cl" "$fake/lib" "$fake/llvm-rc"
export PATH="$fake:$PATH"
export CC_x86_64_pc_windows_msvc="$fake/cl" AR_x86_64_pc_windows_msvc="$fake/lib"
cargo clippy --target x86_64-pc-windows-msvc --all-targets -- -D warnings
echo "Windows target: check + clippy clean"
