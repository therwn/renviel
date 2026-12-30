# Release, CI and packaging

Moved verbatim from `AGENTS.md` (Release / CI) on 2026-11-26; the index is in `AGENTS.md`.

- `.github/workflows/ci.yml` — Windows only (`npm run build` + `npm test`,
  `cargo test`, `cargo clippy --all-targets -D warnings`), rust-cache.
  MANUAL ONLY (`workflow_dispatch`): run the local checks before every push.
  Before a release also `cargo audit` (in src-tauri; a local install:
  `cargo install cargo-audit --locked`) and `npm audit --omit=dev`: read each
  finding, take the fix when one exists, and don't release over one that is reachable.
  There is no release workflow: releases are built here and uploaded to this
  repository's Releases, whose storage/downloads cost nothing and use no
  Actions minutes.
- **Releases are in this repository** (since 0.0.78; owner, 2026-12-30: one
  repository, and copies up to 0.0.77 needn't get updates). Those looked for them
  in a repository of their own, from when the source was private: whoever has one
  installs a newer version by hand, once. `CHANGELOG.md` keeps the notes up to
  0.0.77; 0.0.71 to 0.0.77 are releases here too, notes only, so that What's new
  and the site's release notes don't start empty.
  **A release's tag** is GitHub's, made when the draft is published, on the commit
  the files were built from: release.sh wants a clean tree at a commit that is on
  `main` at GitHub, looks again after the last build, and refuses a tag that is on
  another commit (`src/release-tag.test.ts`). **Push first, then build.** Nothing
  reads the tags, and a tag starts no workflow. The `beta` tag is only the feed's
  and names no build.
- **Releases are built on the dev Mac, for both OSes** (no Actions minutes):
  `src-tauri/scripts/release.sh vX.Y.Z [--publish|--dry-run] [--notes FILE]`
  (or `RELEASE_NOTES=FILE`; unknown args fail; tag = `v<tauri
  .conf.json version>`; `-beta.N` = prerelease). The notes (English
  Markdown) become latest.json `notes` (the update dialog's "What's new"
  shows 1500 chars, cut at a line: `lib/update.ts shownNotes`, so the
  question stays short). Write each point as `- **Title.** One sentence.`
  (What's new shows the bold part as the title and the rest as its line;
  a bold start that runs on, `**Bold**, and more.`, is split at its first
  sentence instead, `notesParts`; owner, 2026-12-07; each point gets the
  picture of its topic from its words, `scenesFor` in updates.md, so a title
  that names its topic, "browser", "tabs", "Settings", picks the right one)
  and the top of the release body (other languages folded, `page-notes`), above
  the version's own download links; `### Download` ends the notes for the app
  and the site, so that line stays as it is; without them the feed
  only points at the release page (never empty). Feed + semver logic:
  `src-tauri/scripts/release-feed.mjs` (tested by
  `src/release-feed.test.ts`). macOS aarch64 + x86_64:
  `tauri build` signs with the Developer ID from the login keychain
  ("Developer ID Application", hardened runtime); each .dmg is signed and submitted to Apple right away, stapled
  + Gatekeeper-checked after the Windows build (one submission per target —
  Apple checks the app inside the .dmg). Windows is cross-compiled here
  (Tauri's documented cargo-xwin + NSIS path; NSIS only — no MSI off
  Windows; no code-signing cert → SmartScreen asks once). Updater bundles
  are signed with `~/.tauri/renviel.key`, which is encrypted: its password is
  read from the login keychain (service `renviel-updater-key`, account
  `renviel`), and the script signs a probe file before it builds. The script has rustc (`RUSTFLAGS`)
  and, for Windows, clang-cl (`TARGET_CFLAGS`) write neutral names instead of
  the build Mac's folders, and stops when a built program still holds the home
  folder (`no_home_paths`, `src/release-paths.test.ts`). It creates/reuses a draft in
  `therwn/renviel`, uploads the .dmg / `.app.tar.gz` /
  `x64-setup.exe` (+ `.sig`) files and a `latest.json` for every platform
  (`windows-x86_64[-nsis]` → the NSIS .exe), and `--publish` un-drafts it
  and copies `latest.json` to the rolling `beta` release only when its
  version is ≥ the one already there (`betaVerdict`: a stable hotfix after
  a newer beta leaves the beta feed alone). Notary key:
  `APPLE_API_KEY_PATH` (default `~/.tauri/notary/AuthKey_<id>.p8`) +
  `APPLE_API_ISSUER` (or `~/.tauri/notary/issuer`) — never committed. A new
  Apple account's first submissions sat "In Progress" 3–6h (now minutes);
  `xcrun notarytool history --key … --key-id … --issuer …` shows them.
  One-time toolchain: `src-tauri/scripts/setup-windows-build.sh` →
  `~/.renviel-build/` (LLVM's clang-cl/lld-link/llvm-rc cut from the
  official macOS release, makensis 3.12 built from source with the official
  Windows stubs in `share/nsis` — the layout tauri-bundler expects next to
  `makensis` — and cargo-xwin, which downloads Microsoft's CRT/SDK: the VS
  Build Tools license, accepted by the owner). makensis aborts with
  `std::bad_alloc` on macOS without a UTF-8 locale (NSIS bug #1165) —
  release.sh exports `LANG`/`LC_ALL`. Don't run a release build while
  editing the tree (a half-edited enum broke the x86_64 build mid-run).
  **A new version makes a new release** (since 2026-10-25): the script creates
  a draft for the tag, uploads into it and `--publish` un-drafts it and moves
  the beta feed. GitHub's "latest" must be the new release (the stable feed
  and the site's downloads follow it): check `gh release view --json
  isLatest` afterwards and `gh release edit <tag> --latest` if needed.
  The beta feed never moves backwards (`betaVerdict`). Rerunning for a tag
  that is already published needs the same commit and `--publish`, and
  re-uploads with `--clobber` (no draft stage: its files change as they
  upload, `latest.json` last). Everything before
  the upload is local and fails closed (a failed build or notarization
  publishes nothing); `--dry-run` builds and signs both macOS targets and
  the Windows installer and uploads nothing, but it can't catch a build that
  runs wrong.
- **Pre-release checks** (done 2026-10-02 for the first public release; each
  is read-only): (1) the tree = `origin/main`, then every gate on it —
  `npm run build`, `npm test`, `cargo clippy --all-targets -D warnings`,
  `cargo test`, `src-tauri/scripts/check-windows.sh` — plus `cargo audit`
  and `npm audit --omit=dev` (as in the CI bullet above);
  (2) the machine: a "Developer ID Application" identity
  (`security find-identity -v -p codesigning`), `~/.tauri/renviel.key` and
  its keychain password, the notary key + issuer (the script stops at once without them), the Windows
  toolchain in `~/.renviel-build`, the three rust targets, `gh` with push
  access to this repository; (3) the server's own checks (`backend/AGENTS.md`); (4) the published release's age against `git log --since`; (5) `npm run
  model-watch` (below) says "No drift found", or each finding was looked at;
  (6) the same for `npm run catalog-watch`.
  **`npm run model-watch`** (`scripts/model-watch.mjs`, Node, no
  dependencies; run before a release and about weekly BY HAND, there is no
  scheduler on purpose): a Markdown report on stdout and in
  `scripts/out/model-watch.md` (git-ignored), exit 1 on drift (`--no-fail`
  = always 0, `--offline` = no network). Read-only: it edits no source, uses
  no account, key or token and runs no turn; CLIs are started with a clean
  environment (every `CLAUDE_*`, `ANTHROPIC_*`, `OPENAI_*`, `GH_*`… variable
  dropped) and throwaway homes that are removed afterwards. What it checks:
  (1) each CLI copy found where the app looks (`tools/node_modules/.bin`,
  `~/.renviel/cli/bin`, `~/.local/bin`, `~/.grok/bin`, PATH): `--version`
  against its newest release (npm for the packages `installer.rs` and
  `tools/package.json` name, x.ai for Grok Build, the ACP registry for
  Antigravity); a copy behind it is a note, not drift. `LOOKED_AT` in the
  script holds the version of each CLI whose changes were last read through
  and tried with Renviel: a release past it is listed under "To look at" (a
  note too); raise the line once that is done; (2) `Provider::static_models`: Claude against its own `list_models`
  answer, Grok against `grok models` (signed out, Grok 2 names none), Copilot against
  (a) `copilot help config` and (b) models.dev `github-copilot` (the Qwen
  check went with Qwen, 2026-11-26); drift = an id
  of ours nobody knows, or an id the CLI itself names that we lack (ids left
  out on purpose sit in the script's `LEFT_OUT` with a reason); the effort
  flag sets (model.rs, providers.ts, Claude's list, `copilot --help`);
  (3) `pricing.ts`: `PRICES_CHECKED` older than 30 days, the "$in/$out per
  Mtok" Claude Code prints, and models.dev's cost fields for anthropic /
  openai / google / xai (models priced there and not here are notes). What it
  can't: anything behind a login (Codex and OpenCode lists
  are per account and read live by the app), a model newer than the
  INSTALLED CLI knows (update the CLIs first), the vendors' price pages
  themselves (models.dev is a community catalog: a difference only says
  "open the page"), long-context / cache-write / batch prices, and whether a
  listed id really runs on a given plan. A network failure or a CLI that
  doesn't answer in 20 s becomes "not checked: reason" in its section. Pure
  parts are tested (`src/model-watch.test.ts`, fixtures only).
  **`npm run catalog-watch`** (`scripts/catalog-watch.mjs`, 2026-12-28; by hand
  too) does the same for the ready-made lists: each MCP package (gone,
  deprecated, a year without a release) or remote address (answers, and takes
  new clients, which mcp-remote needs), docs links, repositories (archived,
  moved), plugins against the two marketplaces, and each skill's pin and
  whether its SKILL.md changed upstream (its other files aren't compared). A
  newer `mcp-remote` than the app starts is a note: try it, then raise
  `MCP_REMOTE` in engine.rs. `-- --start` also starts every server in a throwaway
  home up to its tools, its missing key or its sign-in (macOS, half a minute).
  Use `GITHUB_TOKEN=$(gh auth token)`, or GitHub's limit leaves most repositories
  unchecked. Report in `scripts/out/catalog-watch.md`; tests in
  `src/catalog-watch.test.ts`.
  **The first public release ran 2026-10-02** (`release.sh <tag> --publish
  --notes <file>`, 9 minutes start to finish with warm caches: both macOS
  targets build, sign and go to Apple, Windows cross-compiles while Apple
  works, both notarizations came back Accepted within minutes). Expected
  noise in its log, not failures: `tauri build` prints "skipping app
  notarization" (the script notarizes the .dmg itself, with `notarytool`) and
  "Signing … is only supported on Windows hosts" (no Windows certificate).
  What to check afterwards, all read-only: the release's nine files carry
  today's upload time, `releases/latest/download/latest.json` and
  `releases/download/beta/latest.json` show the new `pub_date` and notes, the
  three installers answer 200 with their sizes, then (after the site deploy)
  the live `/download/*` routes land on them. GitHub keeps the reused
  release's `published_at` (the 2026-09-26 date on its page); that is only
  cosmetic. The README follows the site's copy rules (no CLI count; "another
  provider", never "another account", at a limit); its pictures are
  `docs/images/`, a light and a dark one each, the session taken from
  `npm run dev` with `?shot&pr=clean&lang=en&theme=light` in a 1200x660 window at 2x.
- **Package manifests (drafts only)** (`packaging/`; 2026-10-10): a Homebrew cask
  (personal tap `therwn/homebrew-renviel`) and three winget manifests
  (`Renviel.Renviel`, NSIS `/S`, per-user, `Apache-2.0`) as `*.tmpl` with `@VERSION@`
  and sha256 placeholders, plus `packaging/generate.mjs`
  (`--dir <folder with release.sh's three files>` or explicit sums; version from
  tauri.conf.json) that renders them into `packaging/out/` (git-ignored) and nothing
  else — it never uploads, submits or opens a PR, and a leftover placeholder or a bad
  sum is an error. `src/packaging.test.ts` ties the file names to release.sh. release.sh
  renders them at the end of every run that isn't a dry one, and submits nothing. **Before publishing**: releases get their own
  versions since 2026-10-25 (0.0.x), but a rerun over a tag re-uploads with
  `--clobber`, and a manifest's sha256 then stops matching (brew refuses,
  winget's validation rejects): publish a manifest only for a release that
  won't be rerun. Also in
  the README: Homebrew core's notability bar (hence a tap), winget's validation of an
  unsigned installer, the unchecked NSIS `ProductCode`, `zap` removing `~/.renviel`.
  Verified: the render on stand-in files (ruby -c on the cask), 4 vitest. Not
  verified: `brew audit` / `brew install` and `winget validate` (neither tool was run).
  **Decided 2026-10-21**: nothing is submitted (no tap, no winget PR) while every
  build had the same version — a published manifest whose hash stops matching at the next
  upload is a broken package with Renviel's name on it. The drafts stay ready
  (versions move since 2026-10-25; submitting is still the owner's call).
  **2026-10-26**: still not submitted — `brew` isn't
  installed here, so the cask can't be audited or installed first, and winget's
  validation needs Windows and meets the unsigned installer; the site download
  and the in-app updater already cover both OSes.
- **Windows installer look**: `bundle.windows.nsis` = `installerIcon`,
  `headerImage` (150×57, the app icon on the light header strip) and
  `sidebarImage` (164×314, dark panel with the dot-matrix mark tinted in
  the `EdgeLight` palette) — both BMPs generated by
  `src-tauri/scripts/nsis-art.py` (Pillow; no text, so no font licensing) —
  plus `languages: [English]` (settings.md "English only for now"; no
  selector) and `installMode: currentUser`. A fully custom dark page theme
  would need a custom NSIS template (tauri's `template`) — not done.
- **macOS install window** (owner, 2026-12-02: the plain default):
  `bundle.macOS.dmg` = `background`
  `dmg/background.tiff` (the 660 × 400 picture at 1× and 2×, one TIFF so
  Finder draws the sharp one), `windowSize` 660 × **428** (Finder counts its
  28 pt title bar: 400 left the picture's foot cut off), the app at (180, 176)
  and Applications at (480, 176), centres, 128 pt icons: what is centred is
  what the eye sees of the icon WITH its label — the artwork's top (~12 pt
  inside the 128 pt box, measured in the real window) to the label pill's
  foot — lifted 3 pt (owner, 2026-12-02: at 200, icons alone centred, the
  pair sat low). The picture is the
  sign-in screen's dot field, a calm patch under each icon, the way in dots
  ending in a chevron of dots, and a light pill under each label: over a
  picture Finder writes the labels in BLACK, dark theme or not (seen in the
  real window). `node src-tauri/scripts/dmg-background.mjs` draws it (plain
  Node: it rasterises the dots and writes the PNGs itself, `tiffutil` joins
  them); `src/dmg-background.test.ts` keeps the spots, the window and the
  picture together. Checked by building a DMG (`npx tauri build --bundles dmg
  --target aarch64-apple-darwin`) and opening it.
- `bundle.macOS.entitlements` = `src-tauri/Entitlements.plist` (audio-input,
  JIT, unsigned-executable-memory). `disable-library-validation` +
  `allow-dyld-environment-variables` are deliberately absent — together they
  allow dylib injection into a process holding the Keychain token.
- `bundle.createUpdaterArtifacts` is `false` in tauri.conf.json since
  2026-12-23 (a build from source has no updater key and ended in an error);
  release.sh turns it on with `--config`, which produces `.sig` files during
  `tauri build`; Windows installer is NSIS (`currentUser` mode).
