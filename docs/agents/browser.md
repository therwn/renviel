# In-app browser, webview safety and dev servers

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **Browser profiles** (2026-10-26; `browser_profiles.rs`, `browser.rs`'s
  `native::data_store` / `clear` / `remove`, `lib/browser-profile.ts`, the
  profile menu in BrowserView's toolbar): where the in-app pane keeps cookies
  and site data. **Default** = one persistent store of its own, apart from the
  app webview's (macOS 14+ `WKWebsiteDataStore(forIdentifier:)` with the fixed
  `DEFAULT_ID`; macOS 13 = the app's default store, which "Clear" refuses:
  `browser-profile:shared`; Windows = a WebView2 data folder
  `~/.renviel/browser-profiles/default`). **This session only** (`temp`) = a
  non-persistent store kept per session for the app's run (macOS, a
  main-thread map) / `~/.renviel/tmp/browser-temp/<session>` removed at the
  next launch (Windows). **Named** profiles (`Settings.browser_profiles`
  `{id: 32 hex, name}`, ≤ 20; macOS 14+, else `browser-profile:macos14`;
  Windows a folder per id) are added and removed only by their commands
  (`browser_profile_add` / `_remove`; `folder_trust::keep_stored` keeps the
  list on every save, an import never carries it). The pane is built from
  Renviel's own `WKWebViewConfiguration`, so wry uses the configuration's
  store: `native::configuration(&store)` sets it. `browser_open` takes
  `profile` + `session_id` and resolves them against the settings (a webview
  can't name an arbitrary store). The choice is per session and viewer
  (localStorage `renviel-browser-profile:<sid>`); a change reopens the pane
  at its page. Switching to a session with another choice while the panel
  stays open closes the pane and opens nothing by itself (BrowserView
  re-reads it on `sessionId`: read only at mount, the next session's pages
  and its agent's pane opened on the last session's store, until
  2026-12-02): a card names the profile and offers "Open this page here"
  (`browser.profile.openHere`) for the last session's page, which may carry
  a token in its address, so it reaches the new store only on the person's
  click. A pane the last session's agent had claimed closes with it (its
  next read says no page of its own is open; it may `browser_open` again
  only while its session is on screen, as always). Clear = every data type since the distant past (macOS) / the
  folder removed after the pane closes (Windows); Remove = the store too.
  Cookies are never imported from another browser (Chrome's are encrypted
  under a keychain item: the menu says so). Verified in the real Tauri window
  on macOS 26 (the e2e setup of the agent browser bullet, a page that writes
  a 1-hour cookie, seven launches): temp's cookie didn't reach the default,
  the default's survived relaunches, temp started empty each launch, a named
  profile kept its own cookie apart from the default. Menu and naming dialog
  in the browser mock; Rust and vitest tests. Not verified: Clear / Remove in
  the real window, macOS 13, Windows at runtime (WebView2 folders).
- **Browser developer tools** (2026-12-07; `Settings.browser_devtools`,
  `browser.rs` `browser_devtools` / `native::developer_extras` /
  `native::inspectable` / `native::show_inspector` /
  `webview2::allow_devtools` / `webview2::open_devtools`,
  `lib/browser-devtools.ts`, `locales/browser-devtools.ts`): Settings →
  Advanced → In-app browser, a switch, **off by default**, never imported
  (`IMPORT_NEVER`). Read by `browser_open` from the stored settings when a
  pane is made; a pane keeps what it was made with, so BrowserView opens the
  pane again at its page when the switch flips. **Only the panes**: Tauri's
  `devtools` feature stays off (with it `tauri-runtime-wry` turns the
  inspector on for every webview of a release build, `unwrap_or(true)`, the
  main one included) and the pane builder says `.devtools(false)`, so wry's
  own path (on for every webview of a debug build) never touches a pane: the
  switch decides, the same way in debug and release. macOS: the pane's own
  configuration gets the private `developerExtrasEnabled` key on (after the
  capture keys went off; a refused key costs the inspector, never the pane),
  and once the view kept only its own scripts it is made `isInspectable`
  (public, 13.3+: Safari's Develop menu lists it). The toolbar's Developer
  tools button (only with the switch on, `CodeXml`) calls `browser_devtools`
  (`pane()` first: a `browser-*` pane of the main window, never `main`; then
  the setting), which opens WebKit's `_inspector` `show` (private, the call
  wry's `open_devtools` makes) in a window of its own. Never `detach`: right
  after `show` it docked the inspector INTO the window and moved the web view
  (Swift probe). Windows: `SetAreDevToolsEnabled(true)` in the task that
  built the pane, before the app-scheme filters go; the button calls
  `OpenDevToolsWindow` (F12 and the context menu's Inspect work too).
  Refusals are codes (`browser-devtools:off|reopen|safari|failed`): `reopen`
  (a pane made before the switch) makes the pane again; a pane made WITH the
  switch whose engine refused the key (logged at creation) answers `failed`
  instead, as a new pane would be refused the same way and each click would
  reload the page: `browser_open` remembers the labels it built with the
  switch (`remember_devtools`, forgotten on close, on the sweep of older
  panes and when the pane fails to build) and both engines answer a key
  that is off through `devtools_key_off`; `safari` (a macOS
  without `_inspector`) says to use Safari's Develop menu (Settings →
  Advanced → features for web developers there). A source test keeps every
  engine call in browser.rs and Tauri's feature out of Cargo.toml.
  Verified: Rust and vitest tests; a Swift WKWebView probe (`show` opens
  nothing without `developerExtrasEnabled`, `isInspectable` alone included;
  with it a separate `_WKInspectorWindow`, the view's frame untouched) and a
  main-thread Rust probe of the `native` functions themselves on macOS
  26.6.2 (a pane made with the switch: `isInspectable`, the key on, the
  capture keys still off, `show_inspector` opened the inspector window; one
  made without: `browser-devtools:reopen`, no window); the Windows code
  typechecks (`check-windows.sh`). Not verified: the real Tauri pane (the
  inline `with_webview` after `add_child`, the button) on macOS, Windows at
  run time (that `AreDevToolsEnabled` set after creation takes effect, F12),
  macOS before 13.3, an engine that refuses the key (none at hand does: the
  `failed` answer for it is covered by a unit test only). Known: the inspector's own dock button can still dock it
  into the window (WebKit then moves the pane's view until the next
  `browser_place`); undock it again. Console locations: the agent's console
  keeper (console-script.ts, `browser_console`) wraps the TOP document's
  `console.error/warn/log/info/debug`, so the inspector shows the top page's
  console lines as coming from the keeper, not the page's own line; the
  keeper is named `renviel-console.js` (`//# sourceURL`,
  `agent_browser::console_init_script`), so it can be told apart and
  ignore-listed (WebView2 DevTools: Ignore list, which then names the
  caller's line; Web Inspector's Blackbox: untested whether its console
  follows). The site doesn't go into it. A frame's keeper (2026-12-07) stops after
  telling the top its sites (`if (sub) return;`): a frame's console, fetch
  and XHR stay native, so its lines keep their own locations and a widget's
  frame (captcha, payment, sign-in) sees no wrapped functions.
- **Dev servers** (2026-10-26; `dev_servers.rs`, `components/DevServers.tsx`,
  `lib/launch-servers.ts`, the "Dev servers" block of the session's column):
  the configurations of the session folder's `.renviel/launch.json` and
  `.claude/launch.json` (one format: `configurations[] {name,
  runtimeExecutable, runtimeArgs, port, url, cwd, env}`; the first file wins a
  name), else its package.json `dev` / `start` / `serve` / `preview` scripts
  through the lockfile's package manager. **The person starts and stops them**
  (the block shows each command line before it runs, and the environment its
  launch.json sets: each NAME=value pair whole, one line each, unseen
  characters marked, `lib/launch-servers.ts devShown`; a package.json entry
  also shows its script's own text, and a launch.json `cwd` is shown;
  `View.fingerprint` = sha256 of program, args, cwd, env and script, which `dev_server_start` must name, and
  a file changed since the list was read is refused, `dev:changed`, the block
  reloads; env names `DYLD_*` / `LD_*` are refused, `dev:env:<name>`, a file's
  `BROWSER` is dropped and `BROWSER=none` set after the file's env); the agent only reads
  them (`renviel` tool `dev_servers`: state, address, last 20 output lines as
  data) and opens one with `browser_open`. argv only (a bare name on PATH, an
  absolute path, or a relative path that stays in the folder; never an
  option; `cwd` inside the folder), Windows shims through
  `engine::base_std_command` (a relative program is the `.cmd` / `.exe` beside
  it, the folder goes without its `\\?\`, and npm / npx start as node + script,
  `npm_entry`, or their scripts can't call the project's own .bat), own process group, `BROWSER=none`, output on
  one pipe with colours stripped (newest 300 lines). The address = the
  config's `url` / `port`, else the first local address the output names
  (0.0.0.0 shown as localhost); "ready" once that port takes a connection.
  Stop = the tree (TERM, KILL after 3 s); quitting stops all
  (`kill_all_children`). The block shows only when the folder has servers or
  an agent started one: start / stop, output (follows a running one), open in
  the browser panel.
  Verified: Rust tests incl. a real `python3 -m http.server` (address from
  its output, ready, stop frees the port), vitest, the browser mock (start,
  a failing server's output, open). Not verified: the Tauri window, Windows
  at runtime. A server started outside Renviel is found only when a turn's
  CLI tree started it (**What agents can read**); one the person started in
  their own terminal is not.
- **CSP**: `security.csp` (release) has NO `'unsafe-inline'` in script-src —
  Tauri hashes the inline `<script>`s of index.html at build time.
  `security.devCsp` adds `'unsafe-inline'` scripts (vite preamble) +
  `ws://localhost:*`/`http://localhost:*` (HMR, wrangler dev). `img-src
  https:` is for OAuth avatars; `connect-src` must keep `ipc:` +
  `http://ipc.localhost` + `https://auth.renviel.com`; style-src keeps
  `'unsafe-inline'` for React inline styles.
- **Agent markdown is untrusted** (prompt injection can steer it and the
  webview reaches every command, incl. `term_*`/`write_file`): always render
  through `src/lib/markdown.ts` `renderMarkdown` (marked → DOMPurify, only
  http/https/mailto links, images become links, no svg/style/forms/map/
  dialog/template/…). ALL of marked's output is sanitized with the
  `AGENT_ATTRS` allow-list only (no class/id/role/tabindex/style/data-*/
  aria-* — they allowed full-window overlays, fake code controls, a
  `role=dialog` hiding the in-app browser, drag regions); no element is
  exempt; the one DOMPurify hook (`uponSanitizeElement`) reads the clock
  (the render's deadline, below) and, for an element DOMPurify is about to
  remove keeping its content, moves 32 or more children out first exactly
  where DOMPurify would (`hoistContent`: its own loop is squared in WebKit;
  same result, checked against DOMPurify alone in WKWebView, never for
  what DOMPurify drops with its content). Fenced code leaves an inert placeholder
  (private-use chars + per-launch nonce + index) that `buildCodeBlock`
  replaces with DOM-built controls AFTER sanitizing — never emit app
  attributes from a marked renderer (an unclosed agent tag swallowed the
  renderer's start tag and its old secret mark). The chat click handler
  `preventDefault`s every anchor (code controls too — a block can sit
  inside an agent `<a>`) and only opens http(s). `renderMarkdown` never
  throws: `markdownRisk` (a linear scan, `MD_LIMITS`: 100k chars; 40
  containers opened per line, each `>` and each list marker `-` `+` `*` /
  `1.` `1)` before a space or tab at the line's start counted
  (`containerPrefix`; a `- - -` rule is not a list; git's `>>>>>>>` is 7, a
  pytest `--pdb` banner 34); since 2026-12-02 `nestWork`,
  what the block pass does at depth, checked on every line, code too,
  before any block pass: a line sits at most as deep as the markers it
  opens plus one per 2 columns of the space around them (a tab as 4: marked
  expands tabs again at each level), or as deep as the line above when no
  blank line comes between (a lazy line), `nestingOf`; it costs 150 + its
  length per level, plus its prefix × 30 per list marker and × 3 per `>`
  (each level reads it again), ~3 ns a unit in JavaScriptCore, 4e7 in all
  (~0.12 s; twice that with the guard's own block pass, which a fence in the
  message brings). Nesting built across lines by indentation is counted, so
  a tab stair (`\t` × 4k + `- ` × 8 on line k: 1.2 s in JavaScriptCore, a
  RangeError in Node, with a fence 1 s in the guard's block pass first) and
  lazy lines under a deep line (`>` × 40 + 49,000 of them: 0.48 s) go
  plain; a per-line depth of 8 (an earlier version) sent pytest banners in
  code blocks to plain and missed both. It overestimates: 100 KB of code
  indented ~12 tabs deep with no blank line uses ~2/3 of it;
  40 unclosed `](` / 3000 `*_~` / 2000 backticks per paragraph, 8000 `*_~`
  and 4000 `](` per message, fenced code skipped; `runWork`, a word's
  length × the tokens that start in it (each `!` `*` `_` `~` `` ` `` and
  lowercase `www.`) plus, for EVERY autolink start in a word (an unbalanced
  `(` cuts a link short and the next `www.` / `http://` in the same word
  starts again: `www.a(` × 16,500 took 3 s in JavaScriptCore), what is left
  of the word × one more than its trailing `?!.,:;*_'"~)`; plus `linkWork`
  per unit (paragraph, cell, heading; not per line, the link rule's `\s*`
  crosses lines): after each `](`, what is left of its href, the cube / 6 of
  the `\s` run right after it (every JS `\s`: newlines, NBSP, U+3000,
  U+2003, U+FEFF…; a run over `LINK_SPACE_RUN` = 32 sends the text to plain
  at once — 2,000 U+3000 or NBSP took 2.6 s in JavaScriptCore, 99,000 spaces
  13 s in Node), the square / 2 of the run after the href, for each place
  in the href what the `\s*` after it reads from there (× 2, × one more
  than the first run: the href takes NBSP and U+3000 and gives them back
  one at a time, `[a](b` + 99,000 NBSP took 5–9 s), and what each `(` `"`
  `'` the href can end before reads to its closer (or the paragraph's end)
  × one more than the first run, × 20 (~20 ns a character in
  JavaScriptCore: `[a](` + 6,300 `(` took 0.38 s): `[a](` + 99,000 `(` took
  9.5 s in Node; a `](` after any `![` in the unit counts twice (an image
  is tried at the `!` and again at the `[`); and `scanWork`, what openers that never close read to the end of
  their paragraph, in ns of the slower engine: a `~`/`~~` before a non-space
  that a later run in its paragraph could close (`lastDelCloser`, below)
  ~10 a character while under 20,000 characters are left and ~100 past that
  (JavaScriptCore's regex JIT gives up on that lazy scan at ~24,000 and its
  interpreter runs it), a `*`/`_` opener ~2.5 a character + ~120 per `*`/`_` after it,
  × 1.6 when a character past U+00FF makes the message a two-byte string,
  `<!`/`<?` ~1 a character, ~0.2 s in all) and any throw of marked /
  DOMPurify send the text to
  `plainHtml` (escaped, `.md-plain`) — marked 15 overflowed the stack on
  2.5 KB of `>` and took 27 s on 4 KB of `[a](` (`src/markdown-guard.test.ts`),
  9–14 s on `www.a` + 99,990 `!` or 99,990 `a` + `@`, 2–3 s on 100 KB of
  `www..`, 1.5 s (JavaScriptCore) on `[a](b)` × 3,900 + 70,000 `x`, 7–12 s
  on 20 KB nested 1,000 deep around `\!`, 24 s (JavaScriptCore) on 2,900
  `~a ` before 88 KB of words, 1 s (JavaScriptCore) on `- ` × 3,000 + `x`. A
  paragraph ends only at an empty or
  spaces-only line: a line of tabs or no-break spaces doesn't end one in
  marked (99 groups of 40 `[a](` split by `\t` lines: 19 s in
  JavaScriptCore), so it doesn't reset a counter. An opener is a `*`/`_`
  whose run is followed by a non-space, never a single `_` between two ASCII
  letters or digits (marked turns that down: the character before ends a
  text token). The whole message counted as one unit is only the quick
  pass: when it trips a limit, or a fence must be left out, marked's own
  block pass gives the units (each list item, cell, heading) and they
  decide, so a 95 KB list of `C:\…\mod_1\lib.rs` paths renders with or
  without a fence. Emphasis depth is capped where
  marked recurses, not modelled: the `emStrong` tokenizer runs marked's own
  rule and returns nothing past `EMPHASIS_DEPTH` (6) levels, so deeper
  delimiters stay text. A counting model of which runs pair (CommonMark
  flanking, the rule of 3) was bypassed by runs that both open and close
  (`**` between letters or next to a zero-width space). Nesting doesn't
  repeat the word scans (a word is tokenized at its innermost level only).
  **marked's masks are made in one pass** (since 2026-12-02;
  `nestWork`, which counted them, is gone): before each inline pass marked
  masks the text for emphasis (reference links, escapes, then code spans,
  links and tags) by rebuilding the whole string at every one, so a
  paragraph cost masks × length at every level (100 KB of `\!`: 0.2 s in
  Node, 1.1 s once one `见` made it two-byte; 6 deep: 1.3 s). Every lexer
  `inlineTokens` gets `maskText`'s mask (linear, and exactly marked's,
  including the loop's skip after an escaped astral character); marked's
  loops find nothing (`anyPunctuation` answers nothing while its loop runs,
  `blockSkip` and `reflinkSearch` never: marked uses them only there) and
  the `emStrong` tokenizer is handed the mask. Link definitions: marked
  ran `Object.keys` over all of them at every inline pass (3,000 of them
  and 25,000 paragraphs: 3.2–3.9 s; 4,000 and a 560-row table: 6 s), so
  the lexer's `tokens.links` is taken away while marked's masking loops
  run (it then skips its reference-link loop) and `blockSkip`'s loop, the
  last before any token, puts it back; `maskText` looks each label up
  (`Object.hasOwn`) and lists a message's definitions once. The test compares
  `maskText` with marked's loops on 5,000 random texts and our lexer's
  output with marked's on 3,000 more.
  The block pass is fixed in the lexer, not counted (since 2026-12-02),
  except container depth (above): each level of a `- - - x` line re-lexes
  the line and `hr` reads its rest, which no lexer fix removes:
  JavaScriptCore doesn't stop a `^…` rule at the first position, so every
  miss of `hr`, `html`, `lheading`, `table`… read the rest of the message
  (`a\n\n` × 32,000: 38 s, 99 KB of `[0]:x` definitions: 7 s); the
  tokenizer's `rules` setter gives every lexer sticky copies of marked's
  anchored block and inline rules (`AtStart`, same matches). The setext
  rule read on to the end of the paragraph at each line of a list item
  (`- a` + `  b` × 24,000: 159 s in JavaScriptCore, 2.1 s in Node):
  `setextReach` finds the first underline and where the rule's greedy run
  stops once per stretch (each running `blockTokens` is tracked) and runs
  marked's rule only where it matches, on those lines. A table turned down
  by its first two lines still took every line after them as rows
  (`\n-| a |\n-` × 6,000: 9.6 s): marked's own table rule is asked on
  those two lines first. Both rely on marked 15's rule shapes;
  `src/markdown-guard.test.ts` lexes 6,000 random texts both ways and
  checks what the two rules read.
  **Strikethrough** (2026-12-02): marked's `del` rule
  reads on lazily from a `~`/`~~` to a run that closes it, to the end of the
  paragraph when none does, so `~/p` paths and `~5ms` estimates cost
  openers × paragraph (`~/p ` × 2,000, 8 KB: 60 ms in WKWebView; a 17 KB
  paragraph of `~/…` lines 45 ms). The `del` tokenizer asks
  `lastDelCloser` first: where the last run of exactly that many tildes
  that could close one (the character before it not a space, `~` or `\`, or
  escaped; a superset of marked's rule) starts, once per inline pass; no
  such run after the opener and marked's rule isn't run (the text rule takes
  the tildes, as after its own miss). Those texts take 1–3 ms now, and
  `scanWork` counts only openers that have such a run after them. Tested
  against marked's rule on 4,000 random texts and against marked's lexer on
  3,000.
  **Backstops** (since 2026-12-02, tightened the
  same day): the cost model above kept being bypassed, so it
  is the fast pre-filter and these limits apply whatever it says; past any
  of them a RangeError and the message is plain (`renderSafe` catches it; in
  the guard's own block pass, `inlineUnits`, `markdownRisk` answers
  `"blocks"`, in its scans `"time"`). Depth: the blockquote
  and list tokenizers are marked's own, wrapped with one counter
  (`BLOCK_DEPTH` = 48); every call counts, also marked's re-lex from inside
  the blockquote tokenizer (`this.blockquote(newText)` when a lazy line
  follows a nested quote, `this.list` when they follow a list in a quote),
  so quotes and lists
  nest 48 deep and a 49th level throws (`">> a\nb\n"` × 14,000 recursed
  14,000 deep: 4.8 s and a stack overflow in Node, 60 s in JavaScriptCore;
  a 300-line indentation stair of lists that the guard let through now
  throws too). 48 stays (a pytest `--pdb` banner is 34 `>` deep): the
  depth itself is cheap to lay out once the chat stops indenting past six
  quotes and lists (`styles.css`, the 7-level `.msg-body :is(blockquote,
  ul, ol)` rule: no horizontal padding or border there). Before that each
  level took 20–33 px off the text's width and 40 nested lists left none, a
  character per line: 99 KB of `[见` took 6.7 s to lay out in headless Edge
  at 720 px; now ~0.27 s at 600 px, as long as the same text flat (0.25 s).
  `RV_WEBKIT=1` checks the width in WKWebView (600 px in a 720 px message
  for 40 quotes or lists; 260 px with the padding before, 0 for the lists).
  Time: a deadline of `renderBudget(length)` = `RENDER_BASE_MS` 30 +
  `RENDER_MS_PER_KB` 2 per 1,000 characters (≤ 230 ms, at
  `MD_LIMITS.chars`) from the start of a render (a fixed 70 ms the same
  day, 250 before), ONE deadline for all of
  `renderMarkdown`: the guard's scans (every 64th line), its block pass,
  marked's lexer (every `blockTokens` / `inlineTokens` call, every
  blockquote / list tokenizer call, every 16th anchored rule run,
  `AtStart`), marked's parser (every 16th paragraph, heading, quote, list
  item or cell it renders), DOMPurify (its `uponSanitizeElement` hook,
  every 16th node), the inline depth walk and every code block built
  (`withBudget`; `renderRaw` and `inlineUnits` start one when none runs).
  It grows with the length because an ordinary answer's cost does: 95 KB of
  a dense 3- or 5-column table or of a 4-deep list takes 60–85 ms in
  WKWebView and in Edge on the dev Mac (M3 Pro), most of it DOMPurify, which
  needs the DOM and so the UI thread (moving marked to a worker would save
  ~a third and make every caller async). The fixed 70 ms turned those plain
  on the fastest machine, and a re-render near it flipped between markdown
  and plain; the slope leaves them 2.4–3.4 times their cost there. What
  costs more than that for its length (only crafted texts did) ends at the
  deadline. Nothing is checked inside one tokenizer call, regex run or DOM
  call, so a render runs past the deadline by whatever one of those does
  (a table's row padding ran 8.5 s in one call before the cell cap below).
  Unchecked: DOMPurify's parse of marked's html (a check before it: not
  when the time is up already) and the serialization after, both linear in
  the html, which `HTML_MAX` and the raw HTML caps below keep to ~10 ms
  each. `"> >\nx\n"` × 16,000 has no depth (each quote's rule read the
  rest of the message for a 4-character token: 10 s in Node, 72 s in
  JavaScriptCore) and stops at the deadline. A text that reached its
  deadline is drawn again the next time it is asked for (a GC pause, a busy
  moment: `retryOnce`), then its plain result stays cached. A streaming
  answer (`StreamBody`) uses `renderMarkdownLive`, which returns null at
  the deadline and caches nothing: the markdown already shown stays (code
  blocks, selection, wrap / Show all), the text after it shows in a plain
  block, and markdown is tried again after 1, 2, 4… frames, at most 16
  (`LiveRetry`); before, one missed frame turned the whole answer plain
  and replaced every node, and on a slow machine a long answer stayed plain
  for the rest of the stream. The machine (2026-12-02): the ms above are
  the dev Mac's, where the densest 95 KB answers use a third of their
  budget; a Windows laptop on battery can be 3-5 times slower. So
  `renderBudget` is multiplied by the machine's scale: how much slower than
  the dev Mac it renders `calibrationText()` (~16 KB: a dense table, a
  4-deep list, sections; `CALIBRATION_MS` = 7 there, WKWebView, warm),
  clamped to 1-`MAX_SCALE` (4), `DEFAULT_SCALE` (2) until measured and in
  Node. `timeReference` repeats the render for 25 ms (WebKit's clock steps
  by 1 ms); it runs after the app's first render in three rounds (2 s, 30 s,
  2 min) of three runs ~300 ms apart, each blocking ~25 ms, and the best run
  ever counts (the first cold runs were 1.5x the warm ones). A crafted text
  still ends after the work the dev Mac does in its budget (up to ~0.9 s at
  100 KB on a machine 4+ times slower), and the densest ordinary answers
  keep their margin up to ~10 times slower. Not measured on a slow Windows
  machine yet: run `scripts/markdown-webview` there (or its page in Edge)
  before relying on the numbers.
  Sizes (tightened 2026-12-02):
  marked's table rule pads every row to the header's column count and lexes
  each cell in one call (`"|a"` × 5,000 header over 20,000 `a` lines, 60 KB:
  8.5 s in JavaScriptCore, out of memory in Node; 300 × 3,000, 7.2 KB: 9 MB
  of html, ~3 s in DOMPurify and insertion in Chrome). The table override
  calls marked's rule itself with a lexer whose `inline` counts cells per
  lexer (the guard's pass and the render each count their own); a cell past
  `TABLE_CELLS` = 20,000 (was 50,000) throws. A link definition is copied
  into every `[x]` that uses it (a 20 KB URL × 19,000 uses, 96 KB: 380 MB of
  html in ~0.2 s): the link and image renderers add their html to a running
  total and throw past `HTML_MAX` = 300,000 characters (was 2,000,000; an
  ordinary 60 KB table makes 170,000, 95 KB of URLs 214,000), and
  `renderRaw` throws when its whole output is over it. What the webview does
  with the html (measured in WKWebView and headless Edge, Chromium 158,
  WebView2's engine): DOMPurify costs ~0.7–1 µs a node for marked's own
  elements, but the agent's raw HTML cost far more: 8,000 `<!-- a -->`
  blocks 0.16–0.7 s, 11,000 `a<!---->` 1.8 s to parse and 3.6 s in
  DOMPurify, 33,000 unknown `<x>` (removed with their content kept, copied
  once per level) 1.4–2.8 s, 500 unclosed `<div>` over 13,500 paragraphs
  107 ms to parse in Edge (its parser checks the stack of open elements at
  each new one). So the html renderer passes the agent's raw HTML on while
  `RawNesting` (a model of the HTML standard's stack of open elements and
  its "in body" rules, fed the agent's raw tags and marked's own around them
  through `contained`: paragraphs, headings, quotes, lists and items, tables
  and cells, emphasis, links) keeps the depth within `RAW_HTML_DEPTH` = 16
  and what costs within its caps, counted per tag: `RAW_HTML_COSTLY` = 500
  comments, `<!…>` / `<?…>` and start tags of elements not in `KEPT_TAGS`
  (what DOMPurify keeps less `<ruby>` and the form-like ones: 4,000 rubies
  took 0.63 s to lay out) or carrying an attribute outside `AGENT_ATTRS`
  and width / height / alt / class / id / style (the parse sees attributes
  before DOMPurify drops them: 6,000 `<details name="a" open>` took 0.26 s
  there); `RAW_HTML_ITEMS` = 2,000 raw `<li>`, `RAW_HTML_RULES` = 500 raw
  `<hr>`, `RAW_HTML_TABLE` = 4,000 raw table parts. The elements DOMPurify
  keeps cost what marked's own do, so they pass uncounted: a cap of 500 `<`
  of any kind (the first version, 2026-12-02) turned a Dependabot pull
  request body (800 `<li><a>`), a 150-row table of `<kbd>` keys or a guide
  with `<kbd>` / `<details>` / `<br>` in each section into literal tags.
  Past a cap the part of the token before the tag that crosses it is still
  HTML and the rest, with every raw token after it, closing tags too, is
  text (in a paragraph for a block); the cut is only made between tags.
  Three costs come from one tag, so no count bounds them: a `dir` that may
  be `auto` (any value but `ltr` / `rtl`, entities included) or `<bdi>`
  makes the parse itself quadratic (one `<div dir="auto">` around 12,000
  paragraphs: 2.6 s to parse in WKWebView, before DOMPurify, 5 s in it), so
  the raw HTML is cut at such a tag, and wherever the tokenizer's state is
  lost in a message that has an attribute `dir=` (after whitespace, `/` or
  a quote, where an attribute's name can start, or at a link address's
  start, which marked writes right after `href="`) or a tag `<bdi` in it
  (marked's `"` can close the agent's open attribute, and a link address
  with a space can put a `dir=auto` in its tag). The first test, any `dir=`
  or `bdi`, also matched `subdirectory`, `subdivide` and `out_dir =` in a
  build script, so every streamed frame that ended inside a tag (or an
  inline comment still being written) showed it as text, and a finished
  reply with "subdirectory" and a raw `<svg>` showed the svg and every later
  tag as text (until 2026-12-02). The test runs only on the text
  marked writes into the html: once the message is lexed
  (`processAllTokens`), `withoutCode` leaves out its fenced and indented
  code blocks (in quotes and list items too), whose text is a placeholder
  built with DOM calls after sanitizing and never meets the HTML parser,
  so a variable named `dir` (`dir = Path("build")`, `local dir=$1`,
  `const dir = …`) in a code block turns nothing on (it cut 45 of 282
  streamed frames of a Python reply, and a finished one with a raw `<svg>`
  showed 14 tags as text). A code span's text is written into the html and
  still counts, so `` `x dir=1` `` in a sentence still turns it on, as
  plain `x dir=1` in prose does. A link reference definition is no block
  token (marked 15 keeps it only in `tokens.links` unless it follows a
  paragraph), but every `[text][ref]` writes its address and title, so
  `defsWritten` adds them back: without that, a code block anywhere in the
  message let `[r]: <https://x/ dir=auto y>` past and an open `<div
  title="` took 10.1 s at 24,000 paragraphs in WKWebView (2026-12-02;
  cut now: 136 ms). And marked drops a backslash before
  punctuation in text, link addresses, titles and alt text, so `dir\=auto`
  writes `dir=auto`: `strictIn` drops every such backslash before testing
  (an escaped backslash too: more matches, never fewer; this one was open
  before 2026-12-02 as well). What stays open: a reply with such a
  `dir=` outside its code blocks shows its raw tags as text from the point
  where the tokenizer's state is lost (a frame that ends inside a tag, a
  raw `<svg>`), which it didn't before 2026-12-02; an inline element left open around blocks
  makes their layout grow faster than they do (`<span>` before 32,000
  paragraphs: 1.06 s to insert; 4,000: 32 ms against 14 without it,
  8,000: 95 against 30), so `RawNesting.wrapCheck` counts each block,
  marked's or a raw one, whose parent is such an element: the nearest
  element that reaches the DOM, so not one DOMPurify removes keeping its
  content (an unknown or JSX tag, `<button>`, `<form>`: `PURIFY_KEPT` is
  DOMPurify's own list less `FORBID_TAGS`, checked against its source),
  not a tag-like text. A formatting element (`<b>`, `<a>`, `<i>`…) a
  block's end closed counts too: the parser opens it again at the next
  character, whitespace included, or non-block start tag, and marked
  writes a `\n` after every block's end, so every later block lands in it
  (`Use <b>bold here.` then 32,000 paragraphs: 1.0 s to insert, 0.12 s
  without the `<b>`; an `<a href>`, an `<i>` in a list item, a `<b>` in a
  heading the same; `<p><b>x</p>` then 19,000 raw `<p>a` lines 0.38 s).
  The first models skipped it, as if the browser opened it inside the next
  block, which it does only when that block's start tag comes right after
  the end, with no character between (`reopened`; raw HTML only, and the
  model then counts more than the browser nests, never fewer). So one
  stray `<b>` in a paragraph with more than 4,000 blocks after it makes
  an ordinary answer plain: kept on purpose, as the browser does nest them
  all (up to 4,000, 31 ms to insert with 1,500 items and 2,000
  paragraphs). A list's items or a
  quote's paragraphs have the list or the quote as parent, and cost what
  they cost anywhere (1,200 items in a `<span>` insert as fast as without
  it). Past `RAW_HTML_WRAPPED` = 4,000 a raw block is cut like the other
  caps and one of marked's makes the message plain. Once raw HTML is cut,
  each later raw block becomes a paragraph of escaped text, and that
  paragraph counts as one of marked's blocks: the count skipped it, so
  `<span>` + `<bdi>` (or 16 `<i>`) then 15,000 `<i>` blocks put 15,000
  paragraphs in the `<span>` or the cut `<i>`s (260-334 ms to insert, 56
  without the `<span>`). The first count (until
  2026-12-02) counted every block after any element left open, a
  list's items too, at 1,000: `<Provider store={store}>`, `Click the
  <button> element`, `<sub>` or `<a name="top">` before 1,200 list items
  made the message plain, and the live answer turned plain at the
  1,001st block; and it saw marked's blocks only, so `<span>` then
  `<p>a` lines in one html block (99 KB) passed, 428-433 ms to insert.
  An element DOMPurify removes around many blocks (`<form>` or `<x>`
  before 13,000 paragraphs: 1.5 s in DOMPurify) is handled by
  `hoistContent` (above).
  The model counts from above: every
  `<` + letter opens one, in an attribute too, but only a real
  tag (the standard's tokenizer states: tag, attribute names and quoted /
  unquoted values, comments, bogus comments, raw-text elements like
  `<textarea>`) closes anything, and one that isn't real is never found by
  name. A comment (or a bogus comment, `<!…>`, `<?…>`) counts once toward
  `RAW_HTML_COSTLY` and the tags in it open nothing: they are text to the
  browser, and an unclosed one holds the rest of the message, as marked's
  markup never has `-->` or `--!>` (only the agent's later raw HTML, counted
  as lost, can end it). The model before counted them as open for the rest
  of the message, so a README with its badge row commented out (17 `<a>`)
  or a pull-request template's commented examples cut the message at the
  comment, which showed as text with every later tag, and flashed as text
  while the comment streamed (until 2026-12-02); after a token that ends inside a tag or a comment, or `<script>`,
  `<plaintext>`, `<svg>`, `<math>`, nothing closes for the rest of the
  message. A closing tag acts as the standard says (the nearest of its
  name unless a special element is nearer; in scope / button scope / list
  item scope / table scope; `<p>`, `<li>`, `<dd>`, `<button>`, a block or
  `<hr>` closing what they close), a misnested formatting end only ends its
  own element, `<table>` closes no `<p>` (DOMPurify's document is in quirks
  mode). What the parser ignores in body opens nothing (`<html>`, `<head>`,
  `<body>`, and `<td>`, `<tr>`, `<tbody>`… outside a table), end tags read
  as "any other end tag" (`</td>` outside a table, `</option>`,
  `</noscript>`, which holds markup with scripting off as in DOMPurify's
  document) stop at the first special element, `</body>` / `</html>`
  close nothing, `</form>` takes the form out alone, and in a table a cell,
  row or section ends the open one and what the parser adds unasked is
  added (`<td>` right in a `<table>`: a `<tbody>` and a `<tr>` too, also
  around marked's cells in a table the agent left open in one of them),
  and a `<table>` in a table's own context (not in a cell) ends the open
  table first. A model that kept the outer one open after
  `<table><table></table>` read each later `<td>` as a cell and let its
  `</td>` pop the 12 quotes after it, where the browser ignores both (481
  deep after DOMPurify, 220-228 ms to insert, on every stream frame). The
  model before (2026-12-02) pushed a `<td>` outside a table
  and let its `</td>` pop everything above it: `<td>` + 15 `<blockquote>`
  + `</td>` was 0 deep there and 15 in the browser, 436 after 29 lines,
  420-455 ms to insert. The depth counts the agent's elements and marked's own past their
  end that are still open (an agent `<button>` keeps a paragraph's `</p>`
  from closing it); formatting elements stay counted past a block's end, as
  the browser opens them again. So `Option<T>` or `<Button />` in each of
  40 paragraphs, list items, headings, quotes or cells is 1 deep (marked's
  `</p>`, `</li>`… closes it: the first version counted every one to the end
  of the message, and past 16 every tag after it rendered as text, its
  closing tags still raw); an unclosed `<div>` per paragraph adds one each,
  and a `</span>` in a paragraph can't close a `<span>` opened outside it
  (a special `<p>` sits between). It may count more than the browser nests
  (an element a `<button>` or `</p>` reached that the model leaves open, a
  `<div>` the parser fosters out of a table), never fewer. Text inside deeply nested inline
  elements is slow to lay out
  (500 `<b>` around 95 KB: 1.2–2.2 s in WKWebView, 32: 15 ms), so after
  DOMPurify `inlineDepth` walks the elements once and more than
  `INLINE_DEPTH` = 32 inline ones (anything but the default block
  elements) around one throws. WebKit lays a list out in time that grows
  with the square of its items (8,000: 0.85 s, 24,000: 3.4 s, 19,000
  numbered: 6.4 s) and the
  message's rules the same (8,000 `---`: 0.9 s, 19,000: 5.6 s): a list past
  `LIST_ITEMS` = 2,000 items and a message past `RULES` = 500 rules throw.
  Each code block is built with its controls after sanitizing (12,400
  empty fences: 5.7 MB of html, 0.15 s): past `CODE_BLOCKS` = 2,000 it
  throws. A task list's box is not made (DOMPurify dropped every `<input>`;
  the output is the same). Measured 2026-12-02 on the dev Mac (M3 Pro,
  macOS 26.6.2), `renderMarkdown` whole and the insertion of its result:
  `RV_WEBKIT=1 npx vitest run src/markdown-webview.test.mjs`
  (`scripts/markdown-webview`: an offscreen WKWebView with the chat's
  `.msg-body` rules copied from `styles.css`; the page calibrates first, as
  the app does: scale 1 there) times 25 ordinary answers (all markdown, each
  under half its deadline: 30 / 60 / 95 KB docs 5–14 ms, 95 KB of a 4-deep
  list, a 3- or 5-column table 59–75 ms; the HTML-heavy ones with no tag
  left as text: Dependabot bodies of 21 and 80 KB 4 / 11 ms, a 150-row and
  a 95 KB `<kbd>` table 3 / 30 ms, a 60 KB guide with `<kbd>`, `<details>`,
  `<br>` 14–25 ms, a README with an HTML header and a contributors grid
  9 ms, an unclosed `<Provider>`, `<button>`, `<sub>` or `<a name>` before
  1,200 list items ~21 ms, ~24 ms to insert, a stray `<b>` before 1,500
  items and 2,000 paragraphs or before 3,999 paragraphs ~15 ms, ~30 ms to
  insert) and 59 costly shapes, which
  all end by their deadline + ~7 ms (the
  quote payloads at 223–233 ms, 100 KB; the rest earlier, by another cap);
  every result inserts in under ~150 ms (32,000 paragraphs, marked's own,
  ~120 ms, 4,000 of them in a `<span>` and 28,000 after it ~145 ms; a
  stray `<b>`, `<a href>` or `<i>` before 32,000 paragraphs, which took
  1.0 s before 2026-12-02, renders plain, ~5 ms;
  the table ones ~100 ms, the rest under ~80; the test fails past 170 ms
  times the scale), and the page checks that every `KEPT_TAGS` and
  `PURIFY_KEPT` element survives DOMPurify and that the app's hook
  gives what DOMPurify alone gives. It also lays out 99 KB of `[见` flat
  and in 6 / 40 quotes and 40 lists (600 px of 720 kept in each). The same
  page in headless Edge (Chromium 158, WebView2's engine), before the
  2026-12-02 fixes: ordinary 1–77 ms (95 KB list 77–92), costly ones
  by their deadline + ~2 ms. Before the item: up to 1.4 s for 33,000 `<x>`,
  0.35 s for 8-deep list lines, 0.25 s for the quote payloads at the old
  budget. Not bounded here: the insertion and layout of what passes beyond
  those shapes, plain text included (99 KB of `[见`: ~0.25 s to lay out in
  headless Edge, flat or nested, and now and then ~2 s there, flat text
  too), GC pauses, and the live answer, which `StreamBody` renders again
  every 70 ms (each render up to its deadline; past one it waits 1, 2, 4…
  frames, so a 100 KB answer that can't make it costs a deadline every
  ~1 s at worst, not every frame).
  The result cache holds 400 entries by count, not by size.
  The bounds overestimate, so a rare long paragraph renders plain (one 95 KB
  paragraph of `\` paths with real `*emphasis*` in it, a paragraph of more
  than 40 links split before their href). Time marked in JavaScriptCore too
  (`jsc`, from `JavaScriptCore.framework/Versions/Current/Helpers`) or in
  WKWebView (`scripts/markdown-webview`), not only Node, and in Node with a
  two-byte string (one character past U+00FF): its regex engine doesn't
  anchor marked's `^…|^…` url rule, so every miss scanned the rest of the
  paragraph (100 KB of `a! `: about 8 s there, 25 ms in V8);
  `urlStartsHere` answers a miss without running the rule.
  marked stays on 15 (checked 2026-10-10): 18.x fixes unclosed `[a](` but
  takes 9–28 s on `[a](` / `![a](` runs closed by one `)`, which 15 parses
  in ms — the per-message `](` cap must stay before any upgrade.
  Each chat row and the live answer sit in a `MessageBoundary` that shows
  the text plainly if the row fails, so one message can't blank the window
  (AppErrorBoundary) every time its session opens.
- **Navigation guard** (`src-tauri/src/nav_guard.rs`, plugin "nav-guard"):
  app-UI webviews (all but the in-app browser's `browser-*` panes — keep
  that prefix in sync with BrowserView) may only navigate to
  `tauri://localhost`, `http(s)://tauri.localhost`, the devUrl origin under
  `tauri::is_dev()` or about:blank; other http(s)/mailto go to
  `open_in_browser`. Closes WKWebView's context-menu "Open Link", which
  navigated the main webview without a click event. Never handed to the OS:
  `http(s)://rvvisual.localhost` (`opens_outside`, 2026-12-02): the
  guard can't tell a frame from the top document, and of the web the app's
  `frame-src` lets the visual's frame navigate itself only there (a WKWebView
  probe saw `https:` and `mailto:` refused before the guard), so a visual's
  script opened the system browser at `http://rvvisual.localhost/?<data>`
  with no click, on a timer.
  **An agent's visual is never the app** (2026-11-26): WKWebView
  asks the guard about every frame, so on macOS `rvvisual://localhost` (and an
  app-origin `blob:`, the PDF viewer's frame) pass; WebView2 asks only about the
  top document (wry hooks `NavigationStarting`, not the frame event), so on
  Windows `http://rvvisual.localhost` is refused there: a link to it would have
  made the main webview the agent's document, which Tauri counts as local and
  hands the IPC key. Behind that: `browser::deny_panes` refuses every command
  from a webview whose document isn't the app's own frontend
  (`nav_guard::may_invoke`: `tauri://localhost`, `http(s)://tauri.localhost`
  without a port, the devUrl; refusals go to stderr with the scheme only),
  panes can't open the visual scheme, agent markdown drops links to the app's
  `*.localhost` names (`SAFE_LINK`), one capture-phase guard per window stops a
  click on any link to the app's protocols (`lib/link-guard.ts`, installed in
  main.tsx), and the page the scheme serves stops at once when it is the top
  document (`visuals::framed_only`; the saved / opened copies don't). Verified:
  Rust and vitest tests, the debug binary's real window (commands answered, no
  refusal logged). Not verified: Windows at runtime, the PDF frame in the real
  window.
- **`open_in_browser`** only accepts http(s) and mailto; Windows uses `ShellExecuteW`
  (never `cmd /C start` — `&` in a URL becomes a second command). The URL is
  parsed and written back first (`main::browser_url`), and a quote, space,
  control or `^ | < > { } \` left over is percent-encoded: Windows puts it
  into the handler's `"%1"` as it is, and the url crate leaves mailto's path
  alone (2026-12-02).
- **In-app browser** (`BrowserView.tsx` + `src-tauri/src/browser.rs`): a
  child webview of the main window created by the app's own `browser_*`
  commands (main window only, http(s) only), never the JS webview plugin.
  Labels `browser-<n>` increase (`nextPaneLabel`); an open closes panes
  with a smaller n (StrictMode/HMR leftovers); `browser_place(label,
  rect|null)` sets bounds then shows in one command (serialized by
  `latestWins`); `browser_probe` = HEAD, any status = reachable.
  `on_page_load` → `browser-page` (the toolbar shows the committed page,
  not the link); `on_navigation` refuses app protocols (tauri/asset/ipc
  hosts, file: — they'd run with main's capability); `_blank` /
  `window.open` load in the same pane (`popup_target`, always Deny).
  **A page gets nothing of the app's** (2026-12-02): the pane answers
  camera / microphone / screen requests with Deny (`pane_permission`, both
  OSes; wry's macOS default without a handler is Grant), and on macOS its
  configuration also switches off `speechRecognitionEnabled` (a `srcdoc` /
  `javascript:` frame's `webkitSpeechRecognition` reached the capture
  delegate with only `mediaDevicesEnabled` off), answers the app's schemes
  (`APP_SCHEMES`: tauri, asset, ipc, rvvisual) with a failure before wry
  would give it Tauri's (the asset handler sets `Access-Control-Allow-Origin`
  to the pane's first origin: a probe page read an attachment by `fetch`
  over http and by a `crossOrigin` image + canvas over https), and right
  after wry built the view, in the same main-thread task, drops every user
  script and the `ipc` message handler and adds back only `pane_scripts()`
  (`native::own_scripts`): Tauri's bootstrap handed the per-launch invoke
  key to page-reachable `Headers.prototype.set`, and on macOS an agent's
  visual frame can post to the main webview's IPC handler with it. The
  take-back requires the script carrying the key (`AppHandle::invoke_key`)
  to be in the store first (`bootstrap_added`: a wry that added Tauri's
  scripts later would bring them back) and exactly the pane's own scripts
  after (`kept_only_own`); either failing closes the pane. On Windows the
  pane is built and stripped in one main-thread task too: `add_child`
  (with `use_https_scheme(false)`), then `with_webview` removes wry's
  `WebResourceRequested` filter `http://<scheme>.*` for each of
  `APP_SCHEMES` the way wry added it (`webview2::refuse_app_schemes`), so
  Tauri's handlers (the asset one with CORS for the pane's origin) never
  see a page's request; such a URL then goes to the network like any
  `*.localhost`. A failed removal, or a `with_webview` that didn't run
  inline, closes the pane. Windows still gets the bootstrap (WebView2 can't
  take scripts back; no app frame there can post with the key, and the
  pane has no `ipc` protocol any more). Window snapshots carry 12 random
  hex in their names (`window_capture::stamp`). Verified: Rust tests, a
  Swift WKWebView probe and a main-thread Rust probe running the `native`
  module itself on macOS 26.6.2; the Windows code typechecks
  (`check-windows.sh`). Not verified: the Tauri app's real pane on either
  system, and on Windows anything at run time (that removing the filters
  really stops the asset handler answering, that no request of the first
  page is matched before the removal lands). The WebKit side has no test in
  `cargo test`: libtest runs tests off the main thread, where WebKit can't
  be driven. A
  native child webview is visible as soon as it exists, so the pane is
  created only once its placeholder is on screen with a settled size
  (80ms-debounced ResizeObserver) — never with a made-up rect. Rect =
  holder CSS rect × `uiZoom(ui_scale)`, short of the Beta handle and 8px
  above the topmost toast (`lib/browser.ts clearAbove`). Modal dialogs
  hide it; menus, popovers, selects only while overlapping; tooltips and
  toasts never. WKWebView reports no failed first load: 1.5s without a
  commit → probe → "Couldn't load" card; 15s → `browser.noPage`.
  `App.browserUrl` = `BrowserTarget {url, n, claim?}` (new n per click, so the same
  link returns; `claim` = an agent's one-time token, only on the target its
  `open` request made, passed to `browser_open` for that pane only: see
  `agent-tools.md` → **The agent's browser**). `pane_scripts` has four
  document-start scripts: capture off, the picker's guard, the console keeper
  and the time of the person's last own click or key (main frame) that tells
  an agent's turn the person took the page over. The toolbar's reload
  reloads the pane in place, so an agent's pane stays its own. Full screen: toolbar = drag region with the chat header's
  clearance; Esc exits unless a dialog/menu/popover/select is open.
- **Pick an element** (2026-10-22; `lib/pick-script.ts`, `browser.rs
  browser_pick`, `lib/pick.ts`, `locales/pick.ts`, BrowserView's Pick toggle):
  the toolbar's toggle (`aria-pressed`, off until the pane committed a page)
  has `browser_pick(label, on)` (main window only, `pane`) evaluate the picker
  in the page with a fresh uuid token and wait ≤ 3 s for "armed" (else
  `pick:unavailable`). The script draws a hover outline (closed shadow root,
  CSSOM styles a page's CSP can't refuse, pointer-events none, a crosshair
  from a constructed sheet), swallows presses in the capture phase, picks on a
  TRUSTED click (a page's `el.click()` never picks), Esc cancels. The pane
  never calls an app command (`deny_panes`): the script navigates to
  `https://pick.renviel.invalid/#<json>`, `on_navigation` cancels every
  navigation to that host and reads one only while the pane is armed and with
  that arming's token, once (`take_armed`; a new document, Esc in the app, the
  toggle or a closed pane disarm). Payload: selector (unique id, else
  `tag:nth-of-type` steps, ≤ 5), tag, visible text ≤ 300, outerHTML-like
  markup ≤ 3000 built by hand (no clone, an img would load; depth 4, 30
  children; password / hidden values never copied), ten computed styles, box
  size; the URL is the pane's own (`url()`) without userinfo, query, fragment.
  The script runs in the page's world, so the page can read the token: the
  payload is the PAGE's text, capped in Rust, `stripInvisible` + capped again
  in `pickPrompt`, then only `addToDraft` of the open session (toast; editor →
  chat; full screen ends) and Rust focuses the main webview: the person writes
  a note and sends, nothing is sent by itself. A document-start guard (`PICK_GUARD_SCRIPT`,
  main frame) keeps a page's "Leave site?" off the pick's own navigation:
  Chromium / WebView2 runs beforeunload inside the `location.href` assignment,
  before the app is asked; WebKit asks the app first and then never runs it.
  Rust takes both scripts from pick-script.ts between markers at compile time
  (String.raw: no backtick, no dollar-brace). Verified: vitest, Rust tests, a
  Playwright probe in Chrome (43 checks: outline, payload, caps, secrets, Esc,
  stop, untrusted clicks, the guard vs a beforeunload page, strict CSP), a
  WKWebView harness on macOS 26.6.2 with real AppKit mouse / key events and a
  delegate that cancels like the app (23 checks, beforeunload never ran for a
  cancelled pick while a control navigation ran it), the browser mock
  (`browser_open` reports the page loaded, `?browser=fail` the old silent
  pane; an armed picker picks a sample button after 1.5 s). Not verified: the
  real Tauri pane (wry's delegates, `eval_with_callback`, the focus hand-back)
  on macOS or Windows, WebView2 at all; elements inside frames can't be picked
  (a click there goes to the frame). Not built: a screenshot of the element,
  several elements, drawing a box.
