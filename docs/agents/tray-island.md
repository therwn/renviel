# Tray, global hotkey and the notch island

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **Tray + global hotkey**: `tray-icon` feature → menu-bar/system-tray icon.
  Left click toggles the usage popover (`toggle_tray_popover`): a
  borderless 360×520 always-on-top window labelled `tray` on the same
  frontend — `main.tsx` renders `TrayUsage` for that label — placed under
  the icon (above it on Windows), clamped to the monitor, hidden on blur
  (`TRAY_HIDDEN_AT` stops the closing click from reopening it), and
  refreshed via the `tray-opened` event. macOS look: the window is
  `transparent` over `Effect::Popover` vibrancy with a 12px radius (needs
  tauri's `macos-private-api` feature + `app.macOSPrivateApi` — fine for
  direct distribution, not the App Store); `html.tray-window` keeps every
  layer transparent. AppKit draws a transparent window's shadow outline
  around its SQUARE frame (a hard rectangle around the rounded popover —
  `invalidateShadow` doesn't fix it), so the popover has `shadow(false)`
  and TrayUsage draws a rounded `ring-inset` hairline itself;
  `round_macos_window` clips the content view to the same 12px. The
  popover is only hidden between openings, so TrayUsage re-reads settings
  (language; theme — localStorage `renviel-theme` first, like App) on
  every `tray-opened`; its load is single-flight (an open or Refresh
  mid-load queues one more pass). Provider filter = a pop-up button in the
  header (DropdownMenu with counts + check, not a tab strip): All
  providers (token totals for 5 hours / today / week / month — pick one to
  split it by provider — from
  `profile_usage_periods`, one `engine::scan_usage_full` pass that also sums
  records newer than 5h by their ISO timestamp; only codex/claude CLIs keep
  history — then each account's tightest limit, closest first) and one tab
  per signed-in provider (all windows, plan, credits, the four periods,
  30-day chart). Limits:
  codex live via `profile_usage`, others from the quota the last turn
  recorded. Quotas are snapshots: a window past `resets_at` counts as reset
  (`usage-ui.tsx windowExpired/windowLeft`: 100% left, never tightest;
  `fmtQuota` drops it) and non-live snapshots show `quotaSourceNote`.
  The popover's "Running now" on top: `running_turns` (RunningMap entries —
  `RunEntry` keeps `started` + the latest tool `step`, second opinions
  excluded), polled every 2s while visible, live elapsed timer; a row calls
  `show_main_window(session_id)`, which emits `open-session` → App
  `selectSession`. Footer: Open Renviel (`show_main_window`) / Quit
  (`quit_app`). Capabilities: `default.json` = main window only (its one
  webview permission is set-webview-zoom), `tray.json` = `core:default`
  only — never re-add create-webview(-window). Right
  click keeps the Show / Quit menu. That menu and the macOS menu bar
  (Tauri's default one: Renviel / File / Edit / View / Window / Help, the
  predefined items keep their keys, so ⌘C/⌘V/⌘Z work in text fields; its own
  items since 2026-12-22, `on_app_menu`: Settings… under Renviel, drawn
  without a key since ⌘, is the window's and can be moved, and the docs and
  the report form under Help, which was empty) are built in `native_menus.rs` in the UI's language: the stored
  one at launch, then whatever App.tsx resolves (`set_menu_language`, rebuilt
  only when it changes). Windows has no menu bar, only the tray menu.
  The items AppKit adds itself (Writing Tools, Start Dictation, Emoji &
  Symbols, Minimize All, Fill, Quit and Keep Windows…) follow the bundle's
  language: Info.plist's `CFBundleLocalizations` lists en + tr, and
  `pin_appkit_language` writes the chosen language to the app's own
  `AppleLanguages` default (removed for "system"), read at the next launch.
  `tauri-plugin-global-shortcut` registers
  `CmdOrCtrl+Shift+Space` in `setup` to toggle the main window. Closing the
  main window only HIDES it (`CloseRequested` → `hide_main_window`; macOS
  leaves fullscreen first, or a black Space remains) — destroying it
  stranded the app (the popover is never destroyed; Tauri exits only when
  the last window closes). Every show path (tray, popover, hotkey, second
  launch, `RunEvent::Reopen`) goes through `reveal_main_window`; quitting
  is explicit (Quit, ⌘Q).
- **Notch island** (2026-10-18 on macOS, 2026-10-25 on Windows — see the end of this bullet; `island.rs`, `components/NotchIsland.tsx`,
  `lib/island.ts`, `hooks/useIslandFeed.ts`, `capabilities/island.json`, `locales/island.ts`):
  a notch-shaped window (label `island`) at the top centre of the screen
  that follows sessions while Renviel isn't in front. Settings → Notifications →
  "Notch island", `Settings.notch_island`, **default ON** (owner, 2026-10-18; it was
  OFF at first — an existing settings.json without the key now gets it on too; the
  row shows on macOS and, as "Session island", on Windows). The
  main window decides the states (its attention layer) and the island draws the
  sidebar's own marks (`AttentionBadge`'s `AttentionGlyph`: running = grey,
  needs-you = orange, error = red; no colours of its own) and sends them with `island_publish`
  (main webview only, a changed list only, 150 ms debounce; `clean` bounds it: 30
  rows, one-line text, plain ids, known reasons); island.rs shows the window while
  the setting is on AND the list holds something, hides it (`orderOut`) when it is
  empty, destroys it when the setting goes off (`update_settings` → `island::sync`,
  after dropping the store lock; on Windows on a thread of its own, since
  WebView2 can't be built inside a blocking command: the switch froze the app
  until 2026-12-23). A new window comes on screen only once its
  page has called `island_view` (`PAGE_UP`, both OSes; shown anyway after
  `PAGE_WAIT` = 2 s), and index.html's first script adds `tray-window` (+ `dark`)
  from Tauri's window label before any CSS (also for `cu-indicator`, `cu-cursor`
  and the macOS tray): until NotchIsland's effect ran the webview painted the
  app's dark ground, a 400 × 420 black box over the notch at every launch
  (owner, 2026-12-08). Collapsed = a black pill: over a notch it is the
  notch's width + 46 pt each side (dots left, a grey layers icon + the count right,
  the notch between),
  measured from `NSScreen` (`safeAreaInsets.top` = height, `auxiliaryTopLeftArea` /
  `RightArea` widths → notch width and centre; the screen WITH a notch wins, else
  the primary one); without a notch a 168×26 pill 6 pt under the menu bar's centre.
  Hovering expands it into a 360 pt panel (≤ 6 rows + "N more in Renviel"): title,
  account, the turn's elapsed time and step (`running_turns`, read every second
  only while open) or the attention reason; a row = `show_main_window(id)` →
  `open-session` → App's `openSessionRef` (2026-10-25: it went to `selectSession`,
  which made the session the active one BEHIND Customize or a comparison, so a
  row's click seemed to do nothing; the tray's rows take the same road), on the
  primary button's POINTERDOWN (`press`): right after Renviel stops being the
  active app WebKit delivers the first press on this window as a mousedown but
  makes no click of it (every other row click was lost with `onClick`).
  **Nothing running** (owner, 2026-10-18: a scenario per situation): the feed
  always carries `idle` (`lib/island.ts islandIdle`, island.rs `IslandIdle`, bounded
  by `clean`: 6 accounts, 3 sessions), so with the setting on the island is shown on
  a notch screen even when nothing runs — as the black notch itself (no wings, no
  dots, no shadow), wearing since 2026-10-21 a dim edge light round it (owner: noticed, never loud: `EdgeLight tone="notch"`, the edge light's conic in near-black greys, 7 s a turn, the island notch + 3 pt like `setup` so the line isn't behind the hardware; nothing under reduced motion), and the hover target is then only the
  notch (`pill_width`: the menu bar beside it stays the menu bar's). Pointing at the
  notch opens, by scenario: `setup` (no account with an `account_hint`: a first
  launch) = the app icon, a welcome line and "Connect an account" — and a first
  launch is NOT quiet (owner, 2026-10-18: a black notch draws nobody's eye):
  island.rs `PillMode::Setup` shows it as the notch with the app's own edge light
  running round it (`EdgeLight`, the Welcome card's conic light, on a span over
  the island; clipped at the top with `clip-path` so only the left, lower and right
  edges show — the top would peek out beside the notch at the screen's very top;
  a still violet hairline under reduced motion, where `EdgeLight` hides). On the
  wide, flat island the conic light moves slowest at the bottom centre; there a
  soft pink-violet glow under the island swells and fades as it passes
  (`PassGlow`, WAAPI, the same 4 s and 0.35 s delay as `holo-spin` — a test ties
  the numbers to styles.css; the pass is 32% into the spin, `BOTTOM_PASS`; seen in
  a burst of real-window screenshots). The light stays when the panel opens: one
  element across closed and open (never remounted, so the spin goes on), running
  round the open welcome panel's left, lower and right edges, the glow then under
  the panel's bottom centre (seen the same way). NO
  wings: the island is `SETUP_LINE` (3 pt) larger than the notch on those three
  sides so the light isn't behind the hardware (`setup_pill_w` = notch + 6 pt, the
  hover target too); on a screen without a notch it is the plain pill with the
  icon and the welcome
  line. Rejected the same day, don't bring back: wide wings with the icon and
  "Renviel" over a moving dot-matrix field (too much room), and a light line only
  along the lower edge (the owner wanted the stroke round the notch); `start`
  (accounts, no session yet) = the connected accounts as chips and "Start your first
  session"; `idle` (in use) = the 3 most recently active sessions
  (`lastActivity`, `shortAgo`; a row opens it), "New session" and "Usage". No
  limits or accounts in the open island since 2026-11-27 (owner: they showed
  account emails; Usage opens them in the app instead): Usage calls
  `show_main_window(page: "usage")`, main.rs emits `open-page` only for a name
  in `SHOWABLE_PAGES`, App opens Settings → Usage (`openUsageRef`). The feed
  still carries `accounts` (the `start` panel's chips). The other buttons only
  open the main window (`show_main_window()`), which shows the welcome /
  onboarding there. A screen
  without a notch has no idle island (`present` hides it; it comes back with the
  first followed session, and the poller looks again every ~3 s while wanted).
  Account names follow the sidebar (`lib/account-name.ts`: an auto-named account
  by its email, a given name as it is). Cut-off text (titles, account names, a turn's
  step) slides to its end and back inside its own box while the panel is open
  (`Marquee`: Web Animations, a pause at each end, ~30 px/s, edges faded; a resting
  text ends in "…"; still under reduced motion). `RENVIEL_ISLAND_DEMO=setup|start|idle`
  shows that scenario in a debug build; the browser preview has `&feed=setup|start|idle`.
  **Hit-testing**: the window is a fixed transparent 400×420 rectangle at
  `NSStatusWindowLevel` (above the menu bar), on all Spaces, over full-screen apps,
  out of ⌘` (`CanJoinAllSpaces | Stationary | IgnoresCycle | FullScreenAuxiliary`),
  `focusable(false)` (never key: it can't take the keyboard), shown with
  `orderFrontRegardless` (never tauri's `show`, which makes a window key). Two
  private AppKit answers, each checked on macOS 26.6 with a test window first:
  `_setPreventsActivation:YES` (`prevent_activation`) — without it a click on the
  panel made Renviel the active app and took the keyboard from the app in front,
  `focusable(false)` notwithstanding; and `-_isNonactivatingPanel` → YES
  (`show_on_fullscreen_spaces`, added to tauri's `TaoWindow` class and YES only for
  the island's object) — an NSWindow is left off a full-screen Space whatever its
  level and collection behaviour, one that answers like a non-activating NSPanel
  is shown. Switching the object's class to an NSPanel subclass (what
  tauri-nspanel does) did both too but AppKit threw when the island was destroyed
  (Settings → off: an abort, tao's window carries a KVO subclass), so never
  `object_setClass` (a test greps for it). The window
  IGNORES MOUSE EVENTS while collapsed, so it never takes a menu-bar click. A thread
  reads the cursor with CoreGraphics (`CGEventGetLocation`, any thread) every 60 ms
  while the island is shown (`hover_next`): on the pill → expanded (the window
  takes clicks, `island-expanded` to the webview); off the panel (its size reported
  by the webview, `island_panel`) for two reads → click-through again. Hover works
  with the app inactive; there is no click-to-expand (the collapsed pill takes no
  clicks on purpose). It re-places itself every ~3 s (displays change). Capability
  = `core:event:allow-listen` / `unlisten` only (a test pins it). The window code
  is `mod os`, one per OS (Windows below). Dev: `?island` is a preview
  on a fake menu bar with its own mock (`dev/island-preview.tsx`; `?island=plain`,
  `&feed=running|many|empty`, `&lang=tr`; hover there is the page's own pointer).
  Dev: `RENVIEL_ISLAND_DEMO=1` (debug builds only, `island::start_demo` in setup)
  shows a fixed three-row list and ignores the main window's, so the real window
  can be looked at without running turns; the setting still decides.
  Verified: 6 Rust tests (geometry with the numbers `NSScreen` gave on this 14"
  MacBook Pro: notch 185 pt, 32 pt tall, centre 755.5; the screen without a notch;
  the hover rule; cleaning; serde words; the capability), vitest (feed, counts,
  greps for the AppKit answers, the shared glyph, pointerdown), clippy, the Windows
  check, the browser preview. **The real window, on this Mac** (2026-10-18, the
  debug binary run directly with `RENVIEL_DEV_ACCOUNT=1 RENVIEL_ISLAND_DEMO=1`, an
  external display attached, real clicks and keys posted with CoreGraphics by a
  helper granted Accessibility, the front app read with `lsappinfo` — an in-process
  `NSWorkspace.frontmostApplication` goes stale without a run loop): layer 25,
  centred on the notch on the built-in screen; the pill draws over the menu bar;
  collapsed, `NSWindow.windowNumber(at:)` at the pill is the menu bar's window
  (click-through); hovering with Safari in front expands it and the island takes the
  hit; leaving collapses it and passes clicks through again; with Safari in front a
  click on the panel outside a row keeps Safari in front and a row click brings
  Renviel forward (4/4 in a row, after the two fixes above); with Renviel's main
  window full screen on the built-in screen the island shows on that Space and
  expands; Settings → Notifications → off removes it at once (no crash), back on
  shows a new one that works; the setting on with an empty list (idle sessions)
  and off with the demo list open none. In `tauri dev` the island stays invisible
  (and click-through: fully transparent) until the dev server has served the page,
  10–30 s after a fresh start; a release build loads its own assets. A switched-off
  island's NSWindow stays listed off screen by the window server until quit (the
  webview is destroyed; not chased). Also seen the same day: a throwaway other
  app's full-screen window on the built-in screen (the island shows on its Space,
  expands, a panel click leaves that app in front); ⌃← / ⌃→ between the desktop and
  that Space, three times each way (the island on screen and hoverable after every
  switch; CoreGraphics arrow-key events need the NumericPad + SecondaryFn flags or
  Mission Control ignores them); the external display unplugged and plugged back
  in (a watcher logged the screens and the island's frame every second: the island
  stayed centred on the notch, the app stayed up, hover / click-through / no
  activation all worked afterwards); and the REAL main-window feed (no demo list):
  two sessions on a Codex account whose binary was a stand-in script
  (`settings.bins.codex`; `exec` sleeps 20 s, then fails, with a usage-limit line
  when the prompt says LIMIT; no network, no account used): each showed as running
  with its elapsed time and "Thinking…", the limit one turned into needs-you
  (orange, its queued message held), the other into failed (red) after its retry,
  and opening it from the island dropped it from the list. A RELEASE build too
  (`npx tauri build --no-bundle`, unsigned, run with a throwaway HOME whose
  settings.json held only `usage_stats: false` — no ping, no account, so the real
  first-launch scenario, not the demo): the assets load at once (no dev-server
  wait), the edge light runs round the notch, the menu bar beside it doesn't open
  it, the notch does, the light carries on round the welcome panel, a click on the
  panel leaves Safari in front, "Connect an account" brings the main window
  forward; the release CSP let the inline styles and Web Animations through. A
  bare binary keeps its WebKit data in `~/Library/WebKit/Renviel`, apart from the
  installed app's `com.renviel.app`. **Not verified**: macOS 13–15 (the minimum is
  13; `safeAreaInsets` and the auxiliary areas are 12+; the two private answers are
  only used when AppKit has them, so an older AppKit just loses those two
  behaviours), a signed / notarized bundle, Windows (no island there; only the Windows
  typecheck).
  The idle scenarios (same day, real window, the default-on setting from a
  settings.json without the key): the
  closed island is notch-sized only; the menu bar beside the notch doesn't open it,
  the notch does; the `idle` panel listed the accounts by email ("no limit
  data yet": no snapshots on this machine) and the two sessions, a row opened that
  session in the main window; long emails slid inside their column. `start` was
  seen in the browser preview only; `setup` in the real window too
  (`RENVIEL_ISLAND_DEMO=setup`, retina screenshots a second apart: the edge light
  travelling the left, lower and right edges with the top clipped, the menu bar
  beside the notch not opening it, the notch opening the plain welcome panel,
  leaving closing it).
  **Windows** (2026-10-25, owner: the same island, a pill at the top centre;
  `island.rs` `mod os` for Windows + `win_geometry` / `win_rect` / `win_cursor`,
  pure and tested): no notch and no menu bar, so it is always the plain pill
  (168×26, 6 px under the PRIMARY monitor's top edge — `MonitorFromPoint` +
  `GetMonitorInfoW`, under a taskbar docked at the top — scaled by
  `GetDpiForMonitor`), shown only while sessions are followed or a first
  launch announces itself, like a Mac screen without a notch. The settings row
  is "Session island" / "Oturum adası" (`island.settingWin`); the feed is sent
  on both OSes (`useIslandFeed` `HAS_ISLAND`). Differences from macOS, on
  purpose: (1) NO click-through: tao's `set_ignore_cursor_events` makes the
  window layered (`WS_EX_LAYERED | WS_EX_TRANSPARENT`, no
  `SetLayeredWindowAttributes`), which can't be trusted to keep a WebView2
  painting, so the closed window is only the pill plus room for its shadow
  (16 px each side, 24 below) and grows to the 400×420 panel BEFORE the panel
  opens, shrinking back 240 ms after it closed (`CLOSE_MS`, the panel's
  `duration-200`); the cursor is still polled every 60 ms (`GetCursorPos`,
  physical pixels, per-monitor DPI aware) through the same `hover_next`. (2) No
  activation: `focusable(false)` = tao's `WS_EX_NOACTIVATE`, the window is
  created unfocused so tauri's ONE `show()` is `SW_SHOWNOACTIVATE`, every later
  show / move / resize is `SetWindowPos(HWND_TOPMOST, …, SWP_NOACTIVATE)` and a
  hide `ShowWindow(SW_HIDE)` — never a tauri setter after that, because tao
  rewrites the whole extended style on any flag change (`own_style` puts
  `WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE` back, out of Alt+Tab, on every
  re-placing). (3) Hidden while a full-screen program is in front
  (`SHQueryUserNotificationState` busy / Direct3D full screen / presentation;
  looked at again every ~3 s), where macOS shows it on full-screen Spaces.
  (4) Windows 11's own rounded corners are switched off
  (`DWMWA_WINDOW_CORNER_PREFERENCE`). `island.test.ts` pins (2) and (1).
  Verified: the geometry test (150% monitor, a taskbar at the top, a monitor
  left of the primary one, cursor reads), clippy + the Windows check, vitest.
  **Not verified (no Windows here)**: anything at runtime — that the transparent
  WebView2 window paints over other apps, that a click on the panel leaves the
  app in front where it was, that a row's click brings the main window forward
  past the foreground lock, the resize timing (a flash while the window grows),
  mixed-DPI monitors, the island on a monitor other than the primary one (not
  built: it stays on the primary), the shell's busy state for borderless
  full-screen windows.
