# Packaging drafts (Homebrew cask, winget)

Drafts only. Nothing here is submitted, published or uploaded: `generate.mjs`
writes into `packaging/out/` (git-ignored) and stops there. Sending a manifest to
a tap or to `microsoft/winget-pkgs` is a separate step the owner decides on.

| Draft | Goes to | Shape |
|---|---|---|
| `homebrew/renviel.rb.tmpl` | a personal tap `therwn/homebrew-renviel`, `Casks/renviel.rb` | one cask, arm + intel, `auto_updates true`, macOS ≥ 13 |
| `winget/*.tmpl` | `microsoft/winget-pkgs`, `manifests/r/Renviel/Renviel/<version>/` | three files (version, installer, en-US locale), NSIS `/S`, per-user |

Install lines once published: `brew install --cask therwn/renviel/renviel` and
`winget install Renviel.Renviel`.

## Render them

```bash
# from the folder release.sh built into (the .dmg files and the -setup.exe)
node packaging/generate.mjs --dir <folder> [--version 0.0.76] [--date 2026-10-10]
# or with sums you already have
node packaging/generate.mjs --mac-arm <sha256> --mac-intel <sha256> --win <sha256>
```

The version comes from `src-tauri/tauri.conf.json`. The file names are
release.sh's (`Renviel_<v>_aarch64.dmg`, `Renviel_<v>_x64.dmg`,
`Renviel_<v>_x64-setup.exe`); `src/packaging.test.ts` reads release.sh and fails
if they drift apart. A placeholder left unfilled or a malformed sum is an error.

`release.sh` renders them at the end of every non-dry run, after the .dmg files
are stapled (stapling changes their sums), into `packaging/out/`:

```bash
node packaging/generate.mjs --dir "$out" --out "$PWD/packaging/out"
```

## Read this before submitting anything

1. **A rerun breaks the hashes.** Releases get their own versions since
   2026-10-25 (0.0.x), so a manifest can be published per release. But
   `release.sh` rerun for a tag re-uploads with `--clobber`, and a cask or a winget
   manifest pins a sha256 of one exact file: after such a rerun `brew install`
   fails its checksum and winget's validation rejects the manifest. Submit a
   manifest only for a release that won't be rerun, and render it again if it is.
2. **Homebrew's main repository has a notability bar** (the project's GitHub
   repository must have enough stars / forks / watchers). The releases repository
   is not the code repository, so a personal tap is the realistic first step.
3. **winget**: Windows has no code-signing certificate here, so Microsoft's
   validation (Defender / SmartScreen reputation) may flag the installer; the
   NSIS uninstall registry key (`ProductCode`) was not checked and is left out, so
   winget can't detect the installed version on its own yet. License is
   `Apache-2.0` (since 2026-10-26) with the license's own page as its URL.
4. **`zap` removes `~/.renviel`**, i.e. sessions and every account's isolated
   sign-in, but only on `brew uninstall --zap`.
5. Don't put a CLI count in descriptions (site rule), and keep them as general as
   the site's copy.
