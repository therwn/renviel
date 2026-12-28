# Renviel

Unified desktop UI over headless coding CLIs with multi-account profiles
and context-preserving provider handoff. 7 providers behind
`model::Provider`: codex, claude, opencode, copilot, grok, pi (Pi,
added 2026-11-26: see **Pi**, which ends with the full checklist) and
antigravity (Google's ACP agent, added back 2026-11-10: see **Antigravity**).
Gemini CLI, Kimi Code, MiMo Code, Factory Droid, Goose and Cline were removed
on 2026-11-10, Qwen Code, Kiro and Amp on 2026-11-26, Cursor (merged into Grok Build) on
2026-12-25 (owner's calls; see
**Removed providers**).
Each variant needs arms in `Provider::binary_candidates` / `home_envs` /
`default_home` / `streams_json` / `default_perm` / `efforts` /
`static_models` / `login_args` / `login_hint` / `auth_markers` (model.rs),
`engine::build_command` / `parse_event`, and — for non-generic auth —
`main::account_hint`. Frontend provider metadata lives in
`src/providers.ts` (name, group, bin, perm options, effort/model flags);
add its mark in `ProviderLogo.tsx` (+ the site's `logos.ts`) — the
official mark, unmodified (see **Trademarks & licenses**); a monogram tile is
only a stopgap (`providers.test.ts` wants a `case` per provider, and
`site.test.ts` fails on a letter in a box).

## The site and the docs follow the app

renviel.com, docs.renviel.com and the sign-in worker live in a repository of
their own, which the maintainers check out at `backend/` (git ignores it here;
nothing in the app may import from it). When an app change makes anything on
them untrue (a feature added, renamed, removed or working differently; a
label, setting, shortcut or default), the site changes with it: maintainers do
both, a contributor says in the pull request which page is no longer right.
`backend/AGENTS.md` has the site's own rules. Deploying is still asked for,
like a push.

## License and brand

**Apache-2.0.** `LICENSE` is the unchanged text from apache.org (sha256
`cfc7749b…3d30`), `NOTICE` holds "Copyright 2026 Renviel", `TRADEMARKS.md` says
the name, logo and icon aren't licensed (Apache-2.0 §6), forks rename, and
third-party marks aren't covered either. `CONTRIBUTING.md` has the checks and
the rules (outside pull requests wait for the contributor agreement),
`SECURITY.md` the private reports to contact@renviel.com. `package.json`, the
lock's root and `src-tauri/Cargo.toml` say `Apache-2.0`; About shows one line
(`settings.about.ownLicense`).

- The publisher is "Renviel": no person's name, private address or country in
  the app, the docs or a commit (commits use a GitHub noreply address).
- Keep personal data and notes about other products out of the repository.

## Platforms

**macOS + Windows only — no Linux.** Rules for all new code:

- Never shell out to Unix-only tools in shared code (`open`, `kill`, `which`,
  `sh`/`bash`, `.command` scripts, Terminal.app, `/bin/*`, `/usr/local/bin`,
  `/opt/homebrew/bin`). Pick a per-OS branch at the call site:
  `#[cfg(target_os = "windows")]` / `#[cfg(not(target_os = "windows"))]`
  (or `cfg!(target_os = ...)` inside expressions).
- Prefer a Rust/cross-platform API over spawning a shell whenever one exists
  (`std::process::Child::kill`, `std::fs`, `dirs`, …).
- macOS-only deps go under `[target.'cfg(target_os = "macos")'.dependencies]`
  (objc2, objc2-app-kit, libc already do).
- Windows references: browser = `ShellExecuteW` (`open_in_browser` — never
  `cmd /C start`, `&` in a URL splits the command); visible console =
  `%COMSPEC% /D /C start <title> cmd /D /K .\<file>` run from the script's
  folder (`main::windows_login_launch`; `/D` skips a Command Processor
  AutoRun that could `cd` away first) — never a %USERPROFILE%-derived path on a
  cmd line (`C:\Users\R&D` splits; `cmd /K` drops quotes around
  `& ( ) @ ^ |`), and keep `start` (the new cmd owns its console, not the
  app's std handles); cmd decodes `.cmd` files in the OEM code page, so
  they stay ASCII and get paths/text via env (`RV_*`; caret-escape `>` as
  `^>` in echo); process kill = `taskkill /PID <pid> /T /F`; shell =
  `%COMSPEC%`/`cmd.exe` (side-panel terminal on ConPTY: args `/K`,
  `chcp 65001>nul` — portable-pty quotes the second, cmd strips the quotes
  again because of the `>`; old console programs print OEM otherwise);
  PATH lookup = pure-Rust
  `engine::search_path` over .exe/.cmd/.bat/.com (`where` prints OEM and
  mangled non-ASCII dirs); npm shims = `<bin>.cmd`.
- Verify with `cargo build` on macOS and `src-tauri/scripts/check-windows.sh`
  (clippy for x86_64-pc-windows-msvc, works on macOS) — cfg'd-out branches
  are still parsed but NOT typechecked on the other OS, so only a Windows
  typecheck proves the `windows` arm compiles (runtime still needs Windows).

## Release / CI

- **CI costs nothing and runs little**: `.github/workflows/ci.yml` runs the
  Windows tests, by hand only (`workflow_dispatch`), and nothing runs on macOS
  runners. macOS is verified on a Mac, and Windows code is typechecked before
  a push with `src-tauri/scripts/check-windows.sh` (clippy for
  x86_64-pc-windows-msvc; stand-in cl/lib/llvm-rc let ring's C and tauri's
  .rc "build" — `check` links nothing, so every `#[cfg(windows)]` arm is
  really checked).

More of Release / CI:

- `docs/agents/release.md`: .github/workflows/ci.yml · Releases are built on the dev Mac, for both OSes · Pre-release checks · Package manifests · Windows installer look · bundle.macOS.entitlements · bundle.createUpdaterArtifacts

## Gotchas (learned the hard way)

- **Radix DropdownMenu does not work inside `data-tauri-drag-region`** on macOS
  WKWebView: Tauri's mousedown→`performWindowDragWithEvent` intercepts the
  pointerdown chain Radix needs to open/select, so menu items never fire
  `onClick`. This is why the theme toggle is a plain `onClick` cycle button
  (dark → light → system), not a dropdown. Don't put Radix menus inside drag
  regions; verify any DropdownMenu/Popover inside a drag region manually in the
  Tauri window (headless Chrome will NOT reproduce the bug).
- **Never `get_webview_window("main")`**: the main window hosts the in-app
  browser's `browser-<n>` child webview, and while it exists that lookup
  returns None and a `tauri::WebviewWindow` command argument fails ("current
  webview is not a WebviewWindow"). Use `main::main_window`
  (`app.get_window("main")`) and take `tauri::Window` in main-window
  commands (like `traffic_lights`); a test forbids the old lookup.
- **Provider terms**: Renviel runs only the official, UNMODIFIED CLIs
  headless, as each integrated provider's terms allow: a product running
  Claude Code needs the developer to accept Anthropic's Commercial Terms;
  GitHub allows one free account per person; Pi's services' own terms apply
  (see **Pi**); Antigravity runs only through its supported interfaces, its
  tokens are never used elsewhere, one account per person (see
  **Antigravity**). Coding plans (OpenCode's, an
  endpoint marked as a plan) are for personal interactive use only: every
  turn must come from a person (Renviel never sends on its own). Several
  accounts are fine only as the user's own separate accounts (work/personal);
  switching to another account of the SAME provider to keep going after a
  limit is not allowed — Renviel never offers it. Never: modify a CLI, spoof
  its identity, handle its tokens, or defeat its protections with env tricks.

More gotchas:

- `docs/agents/ui-chrome.md`: Theme · macOS overlay titlebar · Window chrome — one top bar · Surfaces · Fonts · Icons need OPAQUE colors · The sidebar's bottom is the person · Readable on both themes, reachable by keyboard · The app draws its own controls · Never centre a box of text with a -50% translate · Tailwind v4 border colors
- `docs/agents/providers.md`: Usage reads must stay fast · `rate_limits`/`token_count`/`model` are not in `codex exec` stdout · Claude login on macOS lives in the Keychain · Login detection per provider · Sign-in flows · CLI updates · One-click CLI install · ChatGPT plans without the Codex CLI · Add account · Claude sign-in · DeepSeek, GLM and Xiaomi's MiMo models are OpenCode accounts · Removed providers · Pi · Antigravity · Codex on native Windows
- `docs/agents/trademarks.md`: Trademarks & licenses · Who is named

## Index: where the rest lives

The sections and topics below moved to `docs/agents/` on 2026-11-26. A source
comment citing `AGENTS.md "<name>"` or `AGENTS.md → <name>`
means the topic of that name in these lists. Read only the file you need.

- `docs/agents/dev.md`: Dev · Plain-browser dev · Tests · Frontend majors
- `docs/agents/account.md`: Renviel account (auth)
- `docs/agents/architecture.md`: Architecture
- `docs/agents/security.md`: Hardening by area · Folder trust · MCP tools and approvals · MCP and the issue queue

## Key concepts

- `docs/agents/accounts.md`: An account's name · Account groups in the sidebar start CLOSED · Profile · Use my CLI setup · Account depth · Env isolation · Custom endpoints · Unattended runs, and who an account really is · Adding an account
- `docs/agents/sessions.md`: Continue a terminal session · A project's terminal chats · Switching · Rewind, plan sessions, carrying a fork back · Auto title · Session windows · Fork / pin / capabilities · Edit/regenerate · Session export
- `docs/agents/turns.md`: Turns · Extra folders are tracked · Plan · Queue · Streaming body · Live stream · Where a turn's time goes · Process hygiene · Blocking commands · Persistence · Prompts · Windows npm shims · Token counts · Subagents · Tool calls with ids · Images from tools · Picture viewer · Attachments
- `docs/agents/composer.md`: Composer menus · MCP servers in the + menu · The picker is one short menu · No Auto, one picker for the account and the model · Model/effort picker · Composer and model choice · The composer's bottom row · Quotes and dashes stay as typed · Dictation on Windows · Dictation words and fillers · Quick actions · Context ring and model windows · What fills the context · Compact
- `docs/agents/chat.md`: Suggestion agents · Sources · Thinking, citation chips, deploy cards · Agent activity · Quoting an answer · The last turn's result · Quieter chat · One card system · Quiet cards · Agent cards and the message rail · Chat transcript · Motion
- `docs/agents/attention.md`: ⌘K order · Attention layer and queue cards · The avatar's balloon · Recap, next session, links · App shortcuts · Notifications per kind · Session board (removed) · Sound
- `docs/agents/workspace.md`: Workspace layout · The rail over the pages · Full pages, no Back of their own, hover panels · The start view · The session's blocks · UI fixes, 2026-11-27 · Small UI fixes, 2026-10-27 · UI fixes, 2026-11-13 · Fixes, 2026-11-15 · Agent ⇄ Editor · File viewers · Side by side · Subagent transcripts · Window snapshots · The window's text with its snapshot · Open in… · An account's own CLI in the terminal · Custom CLIs
- `docs/agents/git.md`: Source control per repository · Changes panel: files first, and "All diffs" · The Changes panel's next step · Staging and review scopes · Pull-request inbox · The user's own git · Branch options and branch folders · Branch folder cleanup · AI commit message and PR text · Pull request / CI panel · Watching a pull request · GitLab · GitHub issues → session · Linear issues → message · Compare · Diffs + review comments · Diff review: findings on the diff · Codex's own reviewer in the diff review · Issue queue
- `docs/agents/automation.md`: Keep awake, archive, no project · Second opinion · Tasks panel + workflows · Automations · Verification gate and goal loop
- `docs/agents/agent-tools.md`: Renviel tools for agents · What agents can read: terminals, the browser console, older rows, the servers they started · The agent's browser · Device panel · Cron schedules and tasks proposed from a chat · Memory · Messages between sessions · Pictures for agents · Computer use · Visuals in the chat · Agent cursor
- `docs/agents/browser.md`: Browser profiles · Browser developer tools · Dev servers · CSP · Agent markdown is untrusted · Navigation guard · `open_in_browser` · In-app browser · Pick an element
- `docs/agents/customize.md`: Customize: skills + MCP servers · Customize → Plugins · MCP wiring · MCP values in the keychain
- `docs/agents/usage.md`: Claude quota · Grok Build's plan limit · Usage limit · Continue automatically after the reset · Storage · Settings → Usage · Turn costs · Own prices and model names
- `docs/agents/tray-island.md`: Tray + global hotkey · Notch island
- `docs/agents/cli-integration.md`: Codex over `codex app-server` · Steering a Codex turn · Steering a Claude turn · Claude approvals — "Ask" · Asking over ACP: OpenCode, Copilot, Grok Build · Live text from Copilot and Grok Build · Codex's Persistent · Live web search for Codex · Question card · Agent features beyond tool calls · Provider CLI facts · macOS PATH
- `docs/agents/settings.md`: Onboarding · Beta report tab · Settings as a page · Settings modal · Settings extras · The New Year look · Appearance beyond light / dark · i18n · Rules in one line, the rest on the site's FAQ · Settings
- `docs/agents/updates.md`: Updater · Updates in the app · Public links
