# Development setup, browser mock and tests

Moved verbatim from `AGENTS.md` (Dev; Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

## Dev

```bash
npm i                      # frontend deps
npm i --prefix tools       # bundled codex/claude CLIs (dev convenience)
export PATH="$HOME/.cargo/bin:$PATH"
npx tauri dev              # run app
npm run build              # typecheck + vite build
cd src-tauri && cargo build
```

`tauri dev` launches via `src-tauri/.cargo/config.toml` →
`scripts/dev-app.sh` **(macOS-only, `cfg(target_os = "macos")` — Windows
`cargo run` execs the binary directly)**, which wraps `target/debug/Renviel`
in a minimal `Renviel.app` and opens it through LaunchServices. This is
required for macOS TCC: a bare binary spawned by a terminal/IDE inherits that
app's TCC responsibility, so mic/speech prompts check *the parent's*
Info.plist and TCC kills the app. As a bundle, Renviel answers with its own
usage descriptions. dev-app.sh signs the bundle with a stable identity
("Renviel Dev" self-signed cert if present, else the first "Apple
Development" identity) and a pinned identifier — adhoc signatures are
cdhash-based, so every relink looked like a new app and both TCC and the
Keychain ("Renviel wants to use com.renviel.app") re-prompted even after
"Always Allow". The script stops only this checkout's own dev app and refuses
to start while an installed Renviel runs (it holds the single-instance lock
and the same `~/.renviel`; until 2026-12-23 it was killed, turns included).
The Store also mirrors the keychain token and only writes
when it changes (one read per launch).

`vite.config.ts` uses the Tauri v2 env names: `TAURI_ENV_DEBUG` (only
`tauri build --debug` → unminified + sourcemaps; v1 `TAURI_DEBUG` is never
set); `envPrefix` = `VITE_` + `TAURI_ENV_` only, so `TAURI_CONFIG` /
`TAURI_SIGNING_PRIVATE_KEY` never reach `import.meta.env`.

Distribution is direct. macOS builds are signed with the Apple Developer
ID ("Developer ID Application") and the .dmg
is notarized + stapled, so macOS opens it with no prompt. Windows has no
code-signing cert: SmartScreen asks once (More info → Run anyway) — the
releases README and every release body say so; the website only says, in its
download section, that Windows may ask to confirm. macOS
release builds happen on the dev Mac (`src-tauri/scripts/release.sh`,
both OSes, see Release / CI — Actions' macOS minutes aren't free); without a
Developer ID identity tauri falls back to ad-hoc signing
(`bundle.macOS.signingIdentity: "-"`).

- **Plain-browser dev** (`vite` without Tauri): `src/dev/ipc-stub.js`,
  which `scripts/browser-stub.ts` puts into index.html on the dev server only, sets
  `__RENVIEL_STUB__`, and main.tsx then loads `src/dev/mock-ipc.ts`
  (`@tauri-apps/api/mocks` mockIPC + mockWindows, events mocked): demo
  profiles/session, an in-memory folder for the editor, a fake terminal,
  fake turns (tools, subagents, `turn_usage`, reply), reviews and switches —
  enough to click the whole workspace through ("hit the limit" in a message
  ends its turn at a usage limit, "fail to send" makes the send itself
  fail: the two ways a queue gets held; `?resume` starts the window with a
  supervised turn already waiting on an approval, whose card reaches it
  only through `resync_turns`). `?demo` turns on `usage`, `quota`,
  `attention` and `automations` together (main.tsx adds them to the address
  before the mock loads): a full app to look around in. With it comes a
  "test-turu" space (`tour1`…`tour10`, static transcripts, each opening with a
  "Test: …" row saying what to do): 1 the compact offer (OpenCode, 92%),
  2 Claude `/compact` (90%), 3 the check offer, 4 Cursor's permission card,
  5 the usage-limit card, 6 the error card, 7 the approval
  counter ("three approvals"), 8 subagent rows, 9 the terminal split, 10 the
  effort control's Max animation. `import.meta.env.DEV` only;
  release bundles never contain it.
- **Tests**: `npm test` = vitest (DOM-free smoke tests in `src/*.test.ts`,
  `.claude/**` excluded), plus the site's own (`backend/test/`) where its
  repository is checked out at `backend/`. Tests
  asserting localized text must call `setCurrentLanguage` ("system"
  follows `navigator.language`, which Node takes from `LANG`).
  **With the real CLIs**: the ignored `real_*` Rust tests run an installed CLI
  against the fake servers in `src-tauri/scripts` (`fake-anthropic.py`,
  `fake-responses.py`, `fake-chat.py`): no account, no key, throwaway homes.
  The comment above each test says how to start it (`RENVIEL_<CLI>_BIN` names
  the program; `sandbox-exec` keeps the network to localhost). Rerun a CLI's
  tests, and `probe-claude-steer.py` for Claude Code, after it updates: a
  silent change is what they are for (2.1.289 started a `-p` turn in `auto`,
  so "Ask" asked nothing). Last full run 2026-11-26: Claude Code 2.1.332 and
  2.1.326, Codex 0.172.0, Grok's model list 1.0.92, all passing after two
  tests learned that Claude defers most tools; OpenCode's last passed on
  1.18.31 (2026-10-10). They don't cover a real account (sign-in, real limit
  messages) or Windows, which is tried by hand with the installed app.
- **Frontend majors** (2026-12-07, the job left apart on
  2026-11-26): React 19 (+ react-dom, @types), Vite 8 (Rolldown; plugin-react 6),
  TypeScript 7 (the native `tsc`; `baseUrl` is gone from TS 7, `paths` alone
  maps `@/*`), react-resizable-panels 4. **marked stays on 15**: the
  markdown guard in `src/lib/markdown.ts` models its internals.
  `vite.config.ts` loads its plugins with `.ts` extensions and
  `import.meta.dirname` (Vite 8's native config loader refuses `__dirname`
  and extensionless imports), minifies JS with Oxc and CSS still with
  esbuild (`cssMinify: "esbuild"`, esbuild now a direct devDependency): Vite
  8's default Lightning CSS lowered the CSS for the es2021 target
  (`:-webkit-any()` copies, `.edge-light`'s `-webkit-mask-composite`
  rewritten); with esbuild the built CSS has Vite 6's rules, only the
  panel attributes below and Tailwind's banner comment differ. `scripts/build-preview.mjs`
  passes `rolldownOptions` / `codeSplitting: false`.
  react-resizable-panels 4 renamed everything (`Group` / `Panel` /
  `Separator`, `orientation`, no `order`, no `autoSaveId`) and reads a bare
  number as **pixels**. `components/ui/resizable.tsx` keeps the app's
  names and props: `direction`, `autoSaveId`, sizes in percent (turned
  into `"N%"`), and saves through `useDefaultLayout` with the ids of the
  panels the group renders (`lib/panel-layout.ts` `panelIdsOf`, fragments
  included), so each set of panels keeps its own layout under
  `react-resizable-panels:<autoSaveId>:<ids>` as v3 did. A set with
  nothing saved there starts from what v3 saved for it
  (`react-resizable-panels:<autoSaveId>`, keyed by the ids sorted; v4's own
  fallback joins them unsorted and missed `bottom,main`, `code,explorer`
  and `right-bottom,right-top`). Separator state is `data-separator`
  (`inactive` / `hover` / `active` / `focus`), orientation is
  `aria-orientation` (horizontal between the panels of a vertical group),
  a group is `[data-group]`, `[data-resizing]` while dragged. v4 puts a
  panel's `className` and `style` on an inner div it makes `overflow: auto`
  (the outer one `visible`); the wrapper sets `overflow: hidden` there, as
  v3's panel was, or at the 900x600 minimum window the chat column
  (`split-left`) scrolled as a whole, header and composer included, with
  scrollbars on WebView2. Checked:
  `src/panel-layout.test.tsx`, a Vite 6 and a Vite 8 dev server side by
  side in headless Chrome 158 on `?demo` (the same panel sizes from the
  same v3 layouts for the right and bottom docks and the editor, a drag
  and a reopen keep the size, palette / menus / Settings / editor with no
  console error), `vite build` (19.6 s → 1.9 s; the entry chunk +20 KB
  gzipped, React 19). **Not verified**: the Tauri app itself (WKWebView,
  WebView2), a release build, the side-by-side pane's drag.
