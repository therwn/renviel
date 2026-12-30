# Settings, appearance, i18n and onboarding

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **Onboarding**: `Onboarding.tsx` — 4-step first-run tour (welcome →
  connect an account: the tiles of Add account (`ServiceTile`), each opening
  `SignInDialog` at its service, which installs the CLI too (2026-12-24; the
  Welcome card has one button for the same window, below one per signed-out
  account with chats when nobody is signed in: `welcomeSignedOut`) →
  the person's projects → tips for ⌘K, /, @, switch, undo, second opinion).
  The first step also has one line on the anonymous usage counts with the
  privacy policy's link (only when `build_info().built > 0`).
  Shown when `!settings.onboarded && sessionsLoaded && sessions.length ===
  0` (the loaded flag stops a flash for existing users before
  `list_sessions` returns); finish/skip writes `onboarded` (+ the chosen
  `default_workdir` and the added projects) in ONE `saveSettings` and can
  open the first session, in the project used last. **The projects step**
  (2026-12-22, owner's pick from a draft; `ProjectsStep`, `lib/projects.ts`):
  the folders Claude Code and Codex worked in in the last 30 days
  (`terminal_projects`, read once the person leaves the first step), newest
  first, the five last worked in with three chats or more ticked
  (`PRESELECT_CHATS`, `PRESELECT_MAX`), and over five a count with Select all
  / Select none; one the person put in the session list before says so and
  can't be unticked there (one that merely has sessions can be added: that
  brings its chats); "Choose another folder" adds a row.
  "Add N projects" puts them in the session list (`listed`, see sessions.md
  "A project's terminal chats"), "Not now" adds nothing. No folder found: the default-folder step as before, and the folder chosen is
  put in the list too. The page under the tour is `inert` while it shows, and
  the way on has the keyboard at every step (the message box behind it kept
  it, and Tab walked through the hidden page).
  Mock: `?fresh` = no session, the tour on screen.
  Replay: Settings → About → "Show tour". The app stays visible behind
  it (`bg-background/45` + `backdrop-blur-md`); the card wears
  `EdgeLight` (components/EdgeLight.tsx — the Welcome card's spectral edge
  as a component: a 1px masked ring holding a square conic gradient that turns
  with `transform`, composited; the old `--holo-angle` repaint cost 2.8 s of
  WebKit CPU per 10 s, measured 2026-11-26, now 0.01 s, same pixels). Accounts step lists codex/claude/grok plus any
  provider that already has a profile; the rest sit behind "+N".
  `src/assets/app-icon.png` = the app icon cropped to its squircle
  (Settings → About).
- **Beta report tab**: removed 2026-10-27 (owner: the handle on the window's
  right edge read as a bug). "Report a bug" stays in the profile menu.
- **Settings as a page** (owner, 2026-11-27: it was a dialog;
  `src/settings-page.test.ts`): `SettingsModal` renders a `<section>` that App
  puts over the chat in the main card (`data-settings-host`, absolute,
  z-20), and the session list hides while it shows (`data-list-host`), so it
  fills the card; the rail and the window strip stay. Two columns, each under
  a card row (`TopBar`): "Settings" over the categories (w-56), the page's
  name and an X over the page, whose content is a readable `max-w-3xl`
  column; Esc closes it (unless a recorder / rename field or an open menu
  takes the key). It takes the keyboard while it shows and gives it back on
  closing (2026-12-22: opened with ⌘, from the message box, typing, Enter and
  Esc still went to the box under it). `showSettings` = on screen; `settingsMounted` = from its
  first opening until Save / Cancel / Close (every exit inside it sets both
  false). A session put on screen or another page (`closePages`) only hides
  it: its staged edits wait, its live preview is dropped while hidden and sent
  again when it shows (`visible`), and opening it at a page (`initialCat`)
  goes there. Settings saved elsewhere meanwhile (the composer's mode, a
  star, the transcript view, workflows, a check) rebase the staged copy
  (`lib/settings-rebase.ts`, `src/settings-rebase.test.ts`): only the fields
  changed on the page stay staged, every other one shows its latest value, so
  Save never puts those back. It is a back / forward place (`{ kind: "settings" }`). Opening a
  session closes the pages when the session arrives (`showSession`), not
  before the await, so no empty start view lands in the history between.
  The dock and the editor are off while it shows. Storage stages nothing.
- **Settings modal** (the dialog's notes before 2026-11-27, still true for
  the page inside): opens on the page asked for (`initialCat`), else the
  page this viewer had open last (localStorage `renviel-settings-cat`), else
  Appearance (`lib/settings-nav.ts openingCat`); the Renviel
  account page is last in the General group. Pages that stage nothing
  (Renviel account, provider accounts, usage, history: `NOTHING_STAGED`) show
  only Close unless a change waits on another page, then Save / Cancel
  (`footerMode`). The dialog is min(1040px, 90vw) × min(760px, 85vh), never
  smaller than 48rem × 620px and never past `--dialog-clear` (for now
  Usage and History stay in Settings); the nav column is w-48 and its labels
  never wrap. Edits are staged in local state; `dirty` (JSON diff
  vs. the opened settings) drives the footer indicator, Save enablement and
  a discard confirm on every exit path (Esc/outside/Cancel/Open directory/
  Open session). Account/Data actions apply immediately and say so. MCP
  servers are edited by `SettingsParts::McpServerEditor` (row state for
  args/env, masked values, `mcpErrors` validation blocks Save (a row just added, still empty, shows none
  and Save leaves it out: `blankMcpServer`), Test →
  `mcp_test` initialize handshake). Models shows `BinaryStatusLine`
  (`check_binary`: resolved path, custom/auto, `--version`, missing
  override warning). "CLI default" model/effort deletes the map key;
  `Settings::model()/bin()` also ignore empty strings. `update_settings`
  returns write errors. `onEscapeKeyDown` blocks the Radix dismiss while
  the hotkey recorder or account rename is active (Radix catches Esc on
  document in capture) — add new Esc-handling fields there. Import
  (`lib/settings-import.ts`) validates every key and drops unknown ones;
  `IMPORT_NEVER` keys are never taken, and the `IMPORT_ASK` ones (MCP
  servers with their env NAMES, quick actions, checks, automations,
  workflows, shortcuts, default folder, update checks and channel, folder
  settings, debug log, memory on/off and its off folders) only after a yes to the listed lines
  (`importedCommands`; control characters shown as ⏎ via `lib/one-line.ts`,
  ≤30 lines) — a no still imports the rest; a saved prompt named like a
  built-in slash command (`lib/slash-commands.ts`) is kept as `<name>-2`
  (`-3`… when taken: `unshadowShortcuts`, before the listed lines), and the
  "Imported" toast names each rename when the shortcuts were let in;
  `FIELDS: Record<keyof Settings, Check>` makes tsc demand a validator for
  a new Settings field.
- **Settings extras** (all in `Settings`, serde-defaulted so old files load):
  `global_hotkey` (tauri accelerator, "" = off; `apply_hotkey` re-registers
  on Save and rejects invalid/taken combos; `HOTKEY_ERROR` →
  `hotkey_status(retry)` shows an "isn't active" row with Try again (Save
  stays disabled while nothing changed), and `update_settings` retries an
  unchanged failed combo without rejecting the save; recorder in Shortcuts
  → Keyboard, which refuses, with the reason under the row, a combination
  one of the app's own shortcuts or `RESERVED` holds, since the system would
  take it first: `keybindings.ts hotkeyClash`, for the capture key too;
  App shortcuts refuses the other way round, `keys.hotkey`, both through
  `hotkeyPresses`), `default_workdir` (pre-fills Welcome + sidebar "new session"),
  `auto_update_check` + `update_channel` (stable = GitHub /latest; beta = a
  rolling release tagged `beta` — `update_check`/`update_install` use the
  Rust updater with per-channel endpoints, `src/lib/update.ts` shows notes +
  running-turn warning, progress via `update-progress`), `ui_scale` (native
  `webview.setZoom`, needs `core:webview:allow-set-webview-zoom`; CSS zoom
  breaks Radix popover positioning), `density` (`html[data-density]` +
  `.density-gap` in styles.css), `notify_sound`. Settings modal: live
  preview of theme/zoom/density via `onPreview` (App drops it on close,
  including the Sign in / Sign out exits),
  category search (`CAT_KEYWORDS`: every page's words in both languages, a
  phrase searched as one written as one; `settingsSearch`,
  `src/settings-search.test.ts`), ↑/↓ nav, Accounts page (rename /
  sign in again / remove / add → App's sign-in window, `SignInDialog`), Data (open folder, export/import JSON, reset via
  `default_settings`), About (version, updates). `reveal_dir("data"|"logs")`
  opens Finder/Explorer. Fields added 2026-11-14, each in its own bullet:
  `keybindings` (**App shortcuts**), `notify_approval` / `notify_question`
  (**Notifications per kind**), `follow_up`, `model_favorites`,
  `fallback_models`, `transcript_view` (**Composer and model choice**),
  `agent_terminal_read` (**What agents can read**), `worktree_cleanup`
  (**Branch folder cleanup**), `price_overrides` / `model_aliases` (**Own
  prices and model names**), `dictation_words` / `dictation_fillers`
  (**Dictation words and fillers**), `verify_after_changes` (2026-12-07,
  **The agent's browser**).
- **The New Year look** (owner, 2026-12-24; `lib/season.ts` pure,
  `hooks/useSnow.ts`, `lib/snow-paint.ts`, `SnowBackdrop.tsx`, `SnowCap.tsx`,
  `src/season.test.ts`). "First snow" in Settings → Appearance
  (`SeasonSection`), offered in December and January only, never on by itself:
  `Settings.appearance.season` "snow" + `season_until`, the first of February
  after it was turned on. It lies over the person's own background (`bg_*`
  untouched) and goes by itself on that day; one left on last winter doesn't
  come back. **Only the snow is realistic; the houses, the firs and the land
  are dots, flat, and stay far back** (the same day, after a version
  with dotted flakes, one with a painted land, and one whose dots were too
  bright: the snow comes first). All in code, no picture file:
  `SnowBackdrop` replaces `DotBackdrop` on the window's ground and in the main
  area, both parts of one scene the size of the window. The land
  (`lib/snow-land.ts`: `landDots` fills one 6px grid with a tone and a size per
  dot, `paintLand` draws it) has no shading and no perspective: houses from the
  front, firs of stacked triangles, hills. Painted once per window size and
  theme and shared by both canvases; while a window is being resized the old
  one stays, stretched, for `SETTLE_MS`. The flakes (`lib/snow-paint.ts`,
  `flakeAt`, a pure function of the time) fall in the main area only and are
  what costs: `SNOW_FPS` 24 on the start view, `SNOW_CHAT_FPS` 14 behind a
  chat, on a canvas of at most `AIR_DPR` pixels per px, with every fade in the
  pixels, no CSS mask over a moving canvas (measured on a Mac, 1280×840 at 2x,
  in front, start view: 20–24 % of a core for the whole app, 30–45 % before).
  With reduced motion they hang still. A restarted graphics process empties
  every canvas: `useCanvasRestored` paints land, flakes and settled snow again. The morning's sky is `.snow-sky`,
  overcast, so white flakes show against it. A short window gets smaller houses
  further down, clear of the starting points. `useDpr` repaints on a screen of
  another density. The start view keeps its middle quiet (`stepBack` the land,
  `inFront` the flakes), a chat shows it at `SNOW_CHAT`, the ground behind the
  rail's icons at 0.4. Settled snow is painted per pixel
  (`paintSettled`: lit from above, a soft edge, a shadow under it) on the
  message boxes and the balloon (`SnowCap`) and on the avatar's head over the
  greeting (`HeadSnow`, the face's `cap`). Renviel's own greys with lamplight
  as the one colour: no blue, no green (the test reads every tone). In the
  demo: `?snow`, `?theme=light|dark`.
- **Appearance beyond light / dark** (2026-10-21; `lib/appearance.ts`,
  `components/AppearanceSettings.tsx`, `appearance.rs`, `src/appearance.test.ts`):
  `Settings.appearance {palette, accent, motion, chat_width, chat_text,
  code_theme, code_font, code_ligatures}` (Rust stores it, serde default per
  field; `appearance::clean` keeps ids plain; the webview's
  `normalizeAppearance` is the real allow-list, imports go through it).
  **Palettes** (Renviel, High contrast, OLED black — dark only, Warm, Nord,
  Catppuccin, Solarized), **accents** (default = the palette's `--ring`, the
  OS's — `system_accent`: macOS `NSColor.controlAccentColor`, Windows DWM
  `AccentColor` (0xAABBGGRR), lifted by `fitAccent` to 3:1 — then 13 colours
  round the wheel, 15 in all) and **code themes** (auto = the palette's own,
  Renviel, GitHub, One, Solarized, Nord, Catppuccin; they also set the
  terminal's ANSI colours through `--term-*`) are DATA in appearance.ts, turned
  into inline custom properties on `<html>` (they beat styles.css's `:root` /
  `.dark`; the default sets none, so styles.css stays the source of the
  default — a test keeps `DEFAULT_PALETTE` equal to it). The test holds every
  palette to the surface rule (panel ≥ 8 from sidebar, ≥ 4 from background),
  opaque `*-foreground`, text 7:1 / muted 4.5:1 on every surface, accents 3:1
  on every background, code tokens 3:1 (comments 2.8). **Chat** width
  (`--chat-max`: 44 / 56 (default, the old max-w-4xl) / 72rem / none on
  `.chat-log` + `.chat-composer`) and text size (`--chat-scale`, applied only
  under `html[data-chat-scale]` so the default keeps each element's own size).
  **Code font**: installed fonts only (`installedCodeFonts`, canvas width
  probe; nothing bundled) → `--font-mono`, which the editor, code blocks and
  the terminal (re-fit on change) read; ligatures off =
  `html[data-ligatures=off]`. **Reduce motion**: every
  `@media (prefers-reduced-motion)` rule (styles.css, Welcome / DotMatrixLoader
  / LoginBackdrop inline CSS) became `:root[data-motion="reduce"] …`, and
  Tailwind's `motion-reduce:` / `motion-safe:` are custom variants on the same
  attribute; `data-motion` = the setting OR the OS query, so the OS setting
  always still counts. JS checks use `reducedMotion()` / `onMotionChange()`
  (a test fails on a media query left in styles.css). **Every window**:
  `applyAppearance(shown, saved)` (App, settings loaded) puts the shown look
  (Settings' staged one while it is open) on `<html>` and precomputes both
  theme sides of the SAVED one into localStorage `renviel-appearance`, written
  only when it changes; index.html's pre-paint reads it (keys `--[a-z0-9-]+`,
  values without `;{}<>`), `installAppearance` (main.tsx) follows the `.dark`
  class (re-applying the window's own shown look, `refreshAppearance`, so a
  preview lasts through a theme change), the OS motion query and `storage`
  events; a session window shows its settings' choice with `showAppearance`
  (writes nothing; it re-reads the stored OS accent each time, since only the
  main window reads the OS). **Preview** (owner, 2026-11-15: a click shows it,
  Save keeps it): every Appearance choice (theme, palette, accent incl.
  System, code theme / font / ligatures, chat width / text, reduce motion,
  zoom, density, language) shows at once in the main window, the chat behind
  the dialog, the sidebar, code, the terminal and the sign-in / Welcome
  backdrop (it watches `<html>`'s `style` too) included; nothing goes to disk,
  to the cache or to another window before Save, and Cancel / Esc / any other
  way out puts the saved look back (`src/appearance-preview.test.ts`; in the
  browser mock a second page stays unchanged during a preview). The OS accent is read when "System" is chosen and on every
  window focus. **UI** (owner, 2026-10-21): the palette is a dropdown (each
  item a small swatch window) and the accent a grid of swatches eight to a row,
  both in one "Colours" card, so either list can grow without crowding the
  page. Settings → Zoom is the webview's page zoom, which scales the Settings
  dialog too (measured in a WKWebView harness at pageZoom 1.25; WebKit counts
  it twice in the width of a text box's hint, which styles.css holds to the
  box, 2026-12-30); the browser
  mock has no page zoom, and a CSS-zoom stand-in was tried and dropped (its
  `100vh` doesn't shrink, so the dialog overflowed). **Chat text** (same day):
  code in prose (`` `like this` ``) and the chat's labels (tool rows, model
  chips, file names, the code header, slash / shortcut chips) use the app's
  font; only code blocks, diffs, terminal / CLI output and what an approval
  runs stay monospaced. Since 2026-10-27 (owner: no code font in the chat)
  tool requests and output, error lines, check output, approvals, the
  handoff note and card subtitles use the app's font too (a `<pre>` there
  needs `font-sans`: the browser gives it the code font by default); in the
  chat only fenced code blocks, a file's body (`EditorBody`) and diffs
  (`DiffView`) keep it. `src/chat-font.test.ts` holds that. The sidebar's ⌘K hint was removed. Verified: 17 vitest, 4 Rust tests (the macOS read on this Mac),
  clippy + the Windows check, the browser mock (palettes, accent, Menlo
  detected, full width + 120% at 16.2px, Nord code colours, reduce motion
  stopping the sidebar blink, Cancel restoring the saved choice, the pre-paint
  script in an iframe). **Not verified**: WKWebView / WebView2 (font detection
  there, the `storage` event between Tauri windows — session windows also get
  `settings-changed`), the Windows accent at runtime, the tray / island
  windows under a palette.
- **English only for now** (2026-12-25): `LANG_CHOICE` in `src/i18n.ts` (and
  the one of the same name in `native_menus.rs`) is off, so `resolveLang`
  answers "en" whatever is stored, no screen offers a language, the menus and
  the Windows installer are English. The Turkish texts stay complete and
  tested (the choice is on in the tests), so new texts
  still get both. `english-only.test.ts` names every place to turn on together.
- **i18n**: the texts are English + Turkish. Dictionaries live per area
  in `src/locales/{settings,chat,shell,app}.ts` (merged in `src/i18n.ts`;
  a test enforces en/tr key parity). Components use `useT()` (LangContext
  from App, so memoized views re-render on change); non-React code uses
  `tt()`. `resolveLang("system")` follows `navigator.language`. Numbers go
  through `lib/locale-number.ts` (`dec`, `percent`, `unit`, `clockText`,
  2026-12-22): Turkish has "2,0M", "%72" and "4sa 59dk", an hour never "s"
  (that read as seconds); dates and grouped numbers take `uiLocale()` (the
  system's locale only when it speaks the app's language); a count takes a singular noun ("7 oturum"), so no
  list label lowercased after a number. A caught error goes into a toast
  through `toastError(e)` (`lib/error-text.ts`): a backend code and the common
  system and network errors (`os error N`, read per OS) get a sentence with the
  original under it, anything else stays as it came. **No
  heading is in capitals** (owner, 2026-12-24): under `<html lang="tr">` CSS turns
  i into İ, wrong for an English term or the brand ("SKİLLS"), and small capitals
  read as an old interface. Badges stay (a plan, a provider's id, a severity;
  `lang="en"` where the word is English; `casing-and-footer.test.ts`). Language is
  picked in Settings → Appearance (live preview) when it is offered.
  Backend/CLI error texts stay as the tools print them. A notice line
  Renviel words itself (a compaction, a request it declined, the import
  note — Claude's, Codex's, Pi's, Antigravity's; Codex's goal, review-mode,
  approval-review, hook, model-reroute and warning lines too) carries a `{code, …}`
  `detail` (`StreamEvent::coded_info`, `push_notice`) that `lib/notice.ts`
  words in the UI's language; only a CLI's own words stay English. OS-aware display
  (`lib/platform.ts`): shortcut labels via `modKey` (⌘K / Ctrl+K; locale
  strings take `{key}`), every shown path via `baseName` (splits `/` and
  `\`), percentages via `chat.quota.percent` ("%{n}" in Turkish). Turkish
  speaks to the person as "siz" (2026-10-22: about 80 strings mixed "sen"
  forms in); short labels, buttons and menu items keep the imperative
  ("Tekrar dene", "Bu turu geri al"), and so do texts addressed to an agent
  (workflow templates, review / PR prompts, starters).
- **Rules in one line, the rest on the site's FAQ** (2026-10-22: long
  explanations in place tire the reader; the details are a click away).
  Terms, billing and safety notes in the app are one or two short sentences
  (49 texts were cut that day; the interactive-only refusals are one sentence
  everywhere) followed by `FaqLink` ("Details ↗" / "Ayrıntılar ↗",
  `components/FaqLink.tsx`), which opens `faqUrl(id)` = renviel.com
  `[?lang=tr]#faq-<id>` in the system browser. The answers it links to:
  `accounts` (the limit card, Copilot's note), `personal` (an
  endpoint's plan; Qwen's note went with Qwen, 2026-11-26), `billing` (Settings → Advanced, OpenCode's note),
  `unattended` (workflows, scheduled tasks, the issue queue), `plugins` (a
  plugin that runs programs), `trust` (the folder-trust card, Settings' trusted
  folders), `antigravity` (Add account's Antigravity warning). `FaqLink page=` opens a docs page
  instead (`docsUrl`, `DOC_PAGE_IDS`): Settings → Advanced's device switch
  links `agent-tools`, where the device rules are spelled out (2026-12-07:
  that section's texts were cut to one or two sentences each). Each site FAQ item has an `id` (`<details id="faq-…">`); the
  site's script opens the one in the address and jumps to it (a closed
  `<details>` stays closed when the browser scrolls to it).
  `src/faq-links.test.ts` keeps `FAQ_IDS` (`lib/links.ts`) and the site's ids
  in step in both languages. A new rule: one line in the app, the full answer
  as a FAQ item, a link between them. Keep the FAQ answers true of the app
  (they name what is refused and where the switch is).
- **Settings** use provider-keyed maps (`bins` / `permissions` / `models` in
  settings.json); the pre-migration named fields (`codex_bin`,
  `claude_permission`, …) are folded into the maps by `Settings::migrate()`.
  Global extras: `custom_instructions` (put in front of the prompt in
  `run_turn`, with the memory block: once per CLI conversation for Claude and
  Codex, every turn for the other CLIs; see `agent-tools.md` → Memory),
  `shortcuts` (`/name` composer expansion), `notify_done` /
  `notify_limit` (tauri-plugin-notification, fired only when the window is
  unfocused), `efforts` (provider→default reasoning effort;
  `session.effort` overrides), `language` (system|en|tr → `src/i18n.ts`
  `t()`; see **i18n** above),
  `debug_log` (appends timestamped turn diagnostics to
  `~/.renviel/logs/renviel-YYYYMMDD.log` via `dbg_log` — prompt contents are
  never logged, length only).
- **Dot pictures behind the app** (owner, 2026-11-30, approved draft;
  `lib/dot-pictures.ts` pure + tested,
  `DotBackdrop.tsx`, Settings → Appearance → Background `BackdropSection`,
  `Appearance.bg_*` in appearance.rs / appearance.ts, `src/dot-pictures.test.ts`).
  A picture is a function giving each dot of one grid a brightness, a hue and
  a saturation: mountains (snowy far range, mist, forest, a lake reflecting
  it), sunset (lit clouds, the sun on the horizon, an island, glitter on the
  sea), night (a swirling sky, the milky way, a crescent, village lights),
  waves, nebula, dunes, flow. Drawn in WINDOW coordinates (`drawPicture`'s box),
  so the ground's canvas and the main area's join into one full-screen scene.
  "The picture's colours" give every dot a third of the full size at least
  (a pointillist canvas); "text colour" keeps Welcome's quiet grid. Where:
  the start view (its middle faded by `.start-backdrop` so the greeting and
  the box read), around the window (the ground: behind the strip, the tabs and
  the rail) and, off by default, behind the chat at 30%. Drawn with WebGL,
  every dot in one draw (`lib/dot-gl.ts`, 2026-12-09: in WKWebView at
  1440×900, 2×, pitch 5, 20 fps the 2D fill per dot kept the page's and the
  graphics process at ~90 % of a core together, one path per colour ~75 %,
  WebGL ~17 %, nearly all of it working out the picture); `layoutDots` gives
  both drawers the same dots and colour keys (alpha in 8-bit steps, lightness
  in whole percents), `drawPicture` (one path per colour) stays for a canvas
  without WebGL and Settings' previews. The point sprite draws the 2D
  canvas's disc (coverage = r − d + ½ device px, premultiplied): within ~1 %
  of the old ink, except ~15 % fainter for sub-pixel dots at a pixel corner
  (Core Graphics over-inks those). WebGL is asked once on a throwaway canvas
  (`webglWorks`: a canvas that took a WebGL context can never take a 2D one);
  one that WebGL took and then couldn't use (a context lost as it came) is
  swapped for a fresh canvas drawn in 2D (`flat`). An unmounted canvas lets
  its context go (`dispose(!cv.isConnected)`): WebKit keeps 16 a page and
  drops the oldest, the window's ground. In the 2D path dots of one colour
  that overlap (jitter) union instead of stacking, a sliver lighter than
  WebGL there. ~20 fps while it
  moves (`BACKDROP_FPS`, `lib/frame-loop.ts`; fewer when a frame is slow to
  draw: a loop spends at most a fifth of the page's time, `BUDGET`), and only while the window is in
  front and the canvas on screen (2026-12-09: a frame of both canvases at
  1440×900 is ~20–50 ms of script, ~0.4–1 core at 20 fps, and it used to go on
  behind other windows); behind another window, minimised, hidden or off
  screen it keeps its last frame and asks for nothing (no timer, no animation
  frame). The motion runs on the time the window was in front
  (`frontSeconds`), so it goes on from where it stopped and the two canvases
  (and one mounted again) share one moment. A still picture is drawn once and
  again only on a resize, a theme or a setting; still with reduced motion.
  A resize or a theme draws in the next animation frame (`redraw(true)`, past
  the rate: no stretched bitmap). While it moves, the dots wholly under an
  opaque card (`[data-card]`, inset by its corner; `cardsOver`, `covered` in
  `drawPicture`) aren't worked out: on the window's ground at 1440×900 that is
  36,000 dots → ~5,500 (a test counts it), and the cards are watched so one
  that moves draws again; a still picture is drawn whole. The theme's colour
  is read on a theme change, not per frame; each dot's colour string is built
  from a head made once a frame (the same strings). Off ("none")
  until chosen; since 2026-12-08 (owner) "none" is the section's switch, not a
  tile: off = `bg_picture` "none", on = `backdropOn` (the tile picked last,
  `bg_last`, your picture only while one is kept, else the gradient); a tile
  turns it on too; the tiles (`BG_TILES`) start with your own picture. Its defaults (owner, 2026-11-30): one colour (`tint`, hue
  200), 1px dots 6px apart, 25 % strength, lively. Earlier rule for the sign-in backdrop (no motif, random dots)
  stays for that screen; these are pictures on purpose (owner).
  **Backgrounds** (2026-12-07: more than dot pictures, each with its
  own settings; all still drawn in dots): the section is
  "Backgrounds" / "Arka planlar" (was "Background" / "Dot picture"), still
  in Settings → Appearance; stored ids unchanged (`bg_picture` "mountains"
  … load as before). Four kinds before the scenes (`KIND_IDS`), each a
  factory taking its own settings (`pictureFor`): **gradient** (a halftone:
  dots grow along it; straight at `bg_grad_angle` or round from
  `bg_grad_x/y`; "Its own" colours = `bg_grad_from` → `bg_grad_to`; drifts
  a little when it moves), **lines** (`bg_lines_kind` lines / grid /
  contours, `bg_lines_gap` in DOTS so they stay one dot wide, angle; lines
  and grid move by a WHOLE grid point at a time (the one nearest across
  the lines: a line split between two dots went faint and soft, the grid
  pulsed, and a whole dot along a slant thickened and thinned 45° lines),
  so the pattern only translates; contours drift; contours = where
  `floor(fbm·levels)` changes between a dot and its right / lower
  neighbour, `levels = n / (gap · CONTOUR_SLOPE · 1.9)` so they are about
  `gap` dots apart on average, with their own description under the
  slider), **grain** (film: random specks, `bg_grain_density` of the dots,
  each dot holding, then fading between two LIT values on a phase of its
  own, so the window never dims or brightens as a whole;
  paper: fibres + flecks, still; dots jitter ≤0.35 pitch, the optional 4th
  and 5th values of a `Dot`), **your own picture** (`bg_image`). Patterns
  get the dot's integer cell on the WINDOW grid (`Cell`, from `drawPicture`)
  so both canvases agree. Your picture: the open dialog → appearance.rs
  `background_image_read` (PNG / JPEG / GIF / WebP by the BYTES, ≤ 20 MB,
  else "too-big" / "not-image" / "unreadable"; reads nothing past the
  limit; the "Your picture" tile with none chosen only opens the dialog,
  `bg_picture` becomes "image" together with the picture, so a cancel keeps
  the background; why a file was refused, or "making a small copy" while
  it shrinks (`IntakeNote`), shows in the picture's row and, for every
  other kind, under the picker, so a refusal from the tile is never silent;
  Remove goes back to none) → `lib/bg-image.ts` shrinks it
  to a JPEG ≤ 192 px a side and ≤
  96 KiB (`BG_IMAGE_MAX_CHARS` = appearance.rs `BG_IMAGE_STORED_MAX`) kept
  IN the settings: survives restarts, no path is ever loaded again, img-src
  `data:` already allowed, never sent. Both sides accept only a base64
  jpeg/png/webp data URL there. Samples (luma, hue, saturation) are made
  once per picture (`loadImageSample`), blended between pixels (`sampleAt`,
  a large window's grid is finer than 192), cover-fit (`coverUv`), contrast and
  "swap light and dark". Your picture and paper grain are still (`isStill`:
  no Motion row, never redrawn per frame). The picker's tiles draw each kind
  with the person's current settings for it. App, SessionWindow and
  VisualWindow serialise the appearance only when the stored object
  changes (`useMemo`), not per render: it can carry the picture. Plain-browser dev: the mock
  dialog picks a picture drawn by `mock-ipc.ts`.
