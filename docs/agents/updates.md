# Updater and public links

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **Updater**: `tauri-plugin-updater` (the process plugin is gone since
  2026-12-08: `main::update_relaunch` restarts) —
  `plugins.updater.pubkey` in tauri.conf.json pairs with the minisign
  private key at `~/.tauri/renviel.key` (never
  committed). Feeds live in this repository's releases, `therwn/renviel`:
  stable = `/releases/latest/download/latest.json`, beta =
  `/releases/download/beta/latest.json` (`main::update_endpoint`).
  **Versions: 0.0.x, one more per release, and the app is a beta** (owner,
  2026-10-25; until then every build had one and the same number). The
  first of the new line is 0.0.1; bump `tauri.conf.json`, `src-tauri/Cargo.toml`
  (+ Cargo.lock), `package.json` (+ package-lock.json) together before each
  release, then 0.0.2 and on (the usage worker takes 0.x.y with y ≤ 99: go to
  0.1.0 before that). The versions are plain (no `-beta.N`: release.sh would
  publish those as GitHub prereleases, which `releases/latest`, the stable
  feed and the site's downloads skip); "Beta" is said by the app (About:
  "Version 0.0.1 · Beta", the Beta report tab) and the site's badge ("Renviel
  v0.0.1 beta is out"). The builds from before 0.0.1 carried a number the app
  hasn't reached: their release is gone, and the usage worker counts such a copy
  as unknown (`backend/src/usage.ts` `EARLY`). **Before a real 1.0.0** take that
  out, and the 0.x-only filters in `whats_new.rs pick` and the site's
  `pickReleases`. release.sh still stamps every build with one
  `RENVIEL_BUILD_TS` (build.rs → `env!`, local builds = 0) as the feed's
  `pub_date`; the updater's `version_comparator` (`update_is_newer`) takes a
  higher version, or the SAME version built later (a rerun over a tag). A
  local build (0) never "updates" to its own version, and since 2026-12-23
  takes no update at all (`official_build`: a copy built from source would be
  replaced by the official app at its next launch; `RENVIEL_OFFICIAL=1` tries
  it); About says to pull and build again in place of Check now. About shows the build
  date (`build_info`). Since 0.0.78 each release has a tag here, on the commit it
  was built from; no code reads them.
- **Updates in the app** (owner, 2026-12-01, replacing the 2026-10-27 card +
  stage dialog; `lib/update.ts` store, `components/UpdateCard.tsx`,
  `LaunchUpdate.tsx`, `RenvielMark.tsx` (+ `RelaunchCover`),
  `WhatsNewTour.tsx`, `lib/whats-new-tour.ts`; `src/update-flow.test.ts`,
  `src/whats-new-tour.test.ts`). **The card** sits at the bottom of the session list
  (Sidebar's `updateCard` slot, `px-1 pb-1`: 4 px from the main card's edge, so
  its 10 px corners are concentric in the 14 px card; with no connected account
  there is no sidebar, and it floats at the bottom left) and, in Settings → About
  the update is the "Check for updates" row itself (owner, 2026-12-01: the
  card dropped between the rows read oddly): the card's title and line, and
  the card's own button (`UpdateButton`, the fill and the percent) in place of
  Check now (`showUpdate`). **When it shows** (same day: a release an hour
  after launch waited 6 hours): the launch check, then one every 30 minutes
  (`UPDATE_EVERY_MS`) and one when the window comes back after 15 minutes or
  more (`UPDATE_ON_RETURN_MS`, focus / visibilitychange). While the card is off
  screen (the list closed with ⌘B, or a full page over it) the rail's Settings
  wears a dot and its label says the version is ready; a click opens About. Top to bottom: a picture
  (dotted hills drawn on a canvas, ≤ 20 fps on `lib/frame-loop.ts`, only
  while the window is in front and the card on screen — it can wait there for
  days, and in front it still plays; one still frame under reduced motion; the
  dots' colour read on a theme change, not per frame; one path and one fill
  per alpha, `lib/dot-batch.ts`, not one per dot: 2026-12-09 in WKWebView
  ~8 % → ~5 % of a core, the ink within 1 %; the card's edge light also
  holds while another window is in front, styles.css `data-window`) with the version in plain type in its middle —
  the changed tail turns over from the old number (`versionRoll`, whole numbers
  at a time) — then a title and a two-line line about the update (`cardWords`:
  the states take their place), then **Update** and, unless the feed says
  `required`, **Remind me later**. The app's EdgeLight runs round it as it
  rises in. **Installing happens in the card**: Update fills the button from
  the left (`updateProgress`: download 0–0.9, install 0.94, then full), its
  words inverted under the fill, the percent rolling (`RollingNumber`, ≤ every
  140 ms); "Remind me later" folds away; a tick, then `RelaunchCover` (the whole
  window, Renviel's mark drawing itself, `RELAUNCH_MS` = 1.4 s) and
  `api.updateRelaunch()` (`main::update_relaunch`: running turns stop,
  `cleanup_before_exit` drops the instance gate's socket, then macOS runs
  `open -n <bundle>` and exits. **Not the process plugin's `relaunch()`**:
  Tauri's `process::restart` runs `open -n -g`, a background launch, and
  macOS 14+ then refuses the hidden window's later `set_focus`, so the new
  version came up behind the window in front (owner, 2026-12-08). `-g` stays
  only when no Renviel window had the focus (`relaunch_open_flags`: an
  install that waited for the turns, the launch install, a person who went
  to another app meanwhile), so it never takes the keys from the app they
  type in; What's new waits for the front then. A failed
  `open`, or `tauri dev` with no bundle, falls back to Tauri's restart;
  Windows never calls it, its installer relaunches). `RelaunchCover` stays off the launch install (`u.auto`: its
  dots have gathered into the big mark, which stays till the window goes);
  an install that ends `installed` hands it to the card (`auto: false`), so
  Restart now gets the cover. A relaunch that doesn't happen lets the window
  back with a fade (`upd-cover-out`). Running turns are asked about first (phase `ask`, in the title
  and line): **Update anyway** stops them, **Install when they finish** (phase
  `waiting`, `updateBusy()` true) looks at `running_turns` every 3 s and starts
  once nothing runs. A failed install says so (phase `failed`, the error in the
  line's tooltip) and the button says **Try again** (the download starts over:
  the plugin doesn't resume). macOS: an app another account owns that this
  one can't replace, run by a standard account, isn't updated
  (`main::update_takes_over_the_app`, before the download; the plugin would
  ask for an administrator's password and root would swap in the copy this
  account staged, leaving it the owner of the app every account launches:
  2026-12-02); `update_check` already says so (`UpdateInfo.needs_owner`,
  `update_needs_owner`): the card's line says who updates it
  (`update.card.needsOwner`: that account, or an administrator, since a
  pkg / MDM install is root's), its button is disabled, and nothing installs
  by itself at launch (`autoInstallDue`); `update_install` still refuses
  with the error `update-needs-owner` (the same line). A copy opened from the
  disk image or translocated (`runs_from_read_only`) is the same with
  `needs_move` / `update-needs-move`: the line says to move Renviel to
  Applications (`lib/update.ts updateBlocked` covers both). The main webview has
  no `updater:*` permission (`capabilities/default.json`): the plugin's own
  JS commands would install with neither this check nor `update_guard`; the
  app updates only through `update_check` / `update_install`. A turn that starts while the update downloads
  (one nobody agreed to stop) keeps the restart for a click: phase `installed`,
  **Restart now**. **Remind me later** (`renviel-update-snoozed` {version,
  until}) hides the card for 24 h or until a newer version (the card sinks
  and fades first, `upd-leave`, and is snoozed on its own animationend or
  after `LEAVE_FALLBACK_MS`; until 2026-12-08 it went in one frame); the update still
  installs at the next launch. **Required**: release.sh `--required` writes
  `required: true` into latest.json (`main::feed_required`, strictly a JSON
  `true`; the feed is unsigned, so it only hides a button). **Next launch**:
  `renviel-update-seen` (localStorage) records an update a run saw; the NEXT
  run's launch check installs it without asking (`autoInstallDue`), only once
  `running_turns` answers that nothing runs, over the whole window
  (`LaunchUpdate`: a dot field a wave fills with the download — ≤ 30 fps,
  `FIELD_FPS`, its fill eased by time (`easeShown`, as 60 Hz frames did);
  behind another window a frame only when the download moves on, the
  gathering played until a gathered frame is drawn (`gatherAt`, clamped: under
  reduced motion the one frame shows the whole mark); the dots' colour is read
  on a theme change, not per frame; the plain dots on either side of the wave
  are runs of two pattern tiles (`fieldTiles`, drawn the way a lone dot was,
  only when the 12 px pitch is whole bitmap px) and the rest one fill per
  alpha (`lib/dot-batch.ts`): 2026-12-09 in WKWebView at 1500×950, 2×, a fill
  per dot was ~32 % of a core, now ~11 % — a large
  rolling percent, the dots gathering into the mark at the end); a failure
  there offers Try again and Continue (the card takes over at once, the cover
  fading away over what it showed, `upd-cover-out`), and that version
  (`renviel-update-auto-failed`) waits for a click next time. Only the run's
  first launch check decides (sessionStorage `renviel-update-launched` keeps a
  reloaded webview from counting as a launch); checks during a session never
  install by themselves. **After the update** `startInstall` leaves
  `renviel-updated` {from, to}, and adds `notes` (the version's release notes
  in the app's language, `keepNotes`: `whats_new` read while it downloads,
  never in the install's way) when they come before the restart; the new
  version's launch reads it once (`justUpdated`) and opens `WhatsNewTour` by
  itself in the middle of the window (2026-12-02: a centred
  dialog with pictures — the line at the
  bottom of the session list, `WhatsNewLine`, is gone; `dropOldLine` removes
  its stored `renviel-whats-new-line`), **at once**: `build_info` is read
  beside the launch's first reads and the tour opens on the frame after the
  settings land (the app's language set right there, `setCurrentLanguage`),
  before the account check (2026-12-07: no wait after
  an update; it used to wait 900 ms, then up to 1.5 s for
  GitHub, then 2 s because the composer has focus at launch). `restart`
  rewrites the record and keeps the notes `keepNotes` added (on macOS the
  install returns first, so a plain rewrite dropped them). **Late or refused
  notes** (2026-12-23): GitHub's API allows 60 requests an hour per address,
  so on a shared one `whats_new` falls back to the update feed's own notes
  (`latest.json`, the newest release only), and notes that come after the
  1.5 s wait, or while the window is still behind another, fill the open tour
  (`fill`) instead of being dropped. The tour (it fades and zooms in and out with its own
  `tour-dlg` / `tour-dim` (written while ui/dialog.tsx's `animate-in` /
  `fade-*` / `zoom-*` drew nothing; they do since 2026-12-08, styles.css, and
  the tour's own unlayered rules win over them); closing keeps what it
  shows (`open` apart from `shown`) until the way out ends; All notes drops
  its dimmer in the frame the notes dialog's comes in, `tour-dim-cut`, and
  opens the notes with `openWhatsNew({ dimAtOnce: true })`, whose dimmer is
  there at once (`dim-at-once`); a new
  part's picture and words fade in, `tour-in` / `tour-in-up`, heights fixed): a looping picture per
  item (`scene`, CSS in styles.css `tour-*`), a row of parts under it, apart
  from each other (owner, 2026-12-07: the 1 px seams of the old flush bar were
  hard to see; `gap-1.5`, 4 px rounded bars in a 12 px row whose buttons
  reach 24 px with an `after:` box, `i/n` at the end when there is more than
  one; a roving tab stop, the arrows moving the focus with the part) (one per item, ≤ 5, filling over 5.2 s; the running part's own
  `animationend` moves on, so nothing runs while its fill is held; the pointer
  on the card holds it — pointerenter, a window-level pointermove that sets it
  from the real target (so any wrong guess ends at the first move), and for a
  card that opened under a still pointer `:hover`, the last pointermove, or
  right after a relaunch Tauri's `cursorPosition` against the window's inner
  position (macOS: the cursor in the main display's scale, the window in its
  own; both divided by the app's zoom; the rect widened 3 % for the open
  animation) — and leaving it lets go; any key but Escape stops the parts
  too (a switch mustn't go away under Space); any click / arrow
  key / part takes over), title, line, three points, the item's setting when it
  has one (0.0.38's launch item: automatic checks), All notes (the release
  notes dialog) and Next / Done. A version without items in
  `lib/whats-new-tour.ts` shows its release notes' points instead
  (`notesParts`: `- **Title.** line`, ≤ `MAX_PARTS`, the last naming the rest
  over the version's picture, since it stands for several topics),
  **each over the picture of its topic** (2026-12-07: the animation on top
  shows what the item is about;
  before, every part sat on the same picture of the version). **The scene
  library** (`WhatsNewScenes.tsx`, CSS `.tour-lib` / `tl-*` / `bgx-*` in
  styles.css): browser, terminal, git, review, chat, hub (tools across the
  CLIs / sessions), split, tabs, files, notify, security, speed, keys,
  settings, backgrounds, account, schedule, rewind, and topics (What's new's
  own card with browser, terminal, git and settings at half size in its
  picture slot, a quarter of the part each, `.tl-mini` `--t` 1.3 s, the
  scaled box itself centred at 50 %/50 % (a scale keeps the full layout box,
  so a grid would start it at the top and clip it); drawn text-free, the
  terminal's command and count as bars (`Terminal mini`), since half size
  would put text under 11px; still, the first one finished with its quarter
  of the bar full; only 0.0.46's item names it, no note's words pick it), plus 0.0.38's card,
  launch, progress and tour (drawn in `WhatsNewTour` `Scene`); `SCENES` in
  `lib/whats-new-tour.ts` is the closed list. Glyphs stay on the type scale:
  a command is `text-caption`, a diff's marks and a gutter's line numbers
  are drawn (bars, dots), no font size under 11px of the scenes' own. Each is a small mockup in the
  brand's look (monochrome, hairlines, dots in the text colour, theme tokens
  only, both themes) that builds up over one part (`--t` 5.2 s = `DUR`),
  holds and clears to loop; backgrounds' kinds are all drawn in dots, as the
  feature draws them (lines are rows of dots, the grid a lattice); an element's own style is its finished look, so
  reduced motion (`.tour-lib *` animation none) shows the whole scene still.
  Steps in turn are `tl-in tl-k` / `tl-grow tl-k` (k 0–5); a faint dot field
  frames each, clear in the middle. **The matcher** (`scenesFor`, pure):
  `topicScores` reads a point's title (×2) and line (×1) for each topic's
  words in English AND Turkish (`TOPICS`; matched at a word's start after
  `topicText` drops case and Turkish marks, so "tarayıcıda" finds
  "tarayici", and turns "Windows" the OS into `msw` so it isn't a window);
  among each point's three best fits it keeps the best total, never the same
  scene for two parts in a row (the version's picture instead when only that
  one fits), a scene already shown counting 1.5 less; ties go to `TOPICS`'
  order (speed before the update, the CLI before its updates); weighed part
  by part keeping the 1024 best ways (every way for `MAX_PARTS` parts, so
  O(n) for a whole release's points); nothing fits → the version's picture (`DotHills`, shared with `UpdateCard`). So **each
  release's notes points get pictures by themselves**; write titles that
  name their topic. With no notes (offline), one part saying it updated,
  over the version. **A release may also bring items of its own** (TOURS:
  title, line, three points, a scene from the library or 0.0.38's, words as
  i18n keys in both languages, `whats-new-tour.test.ts` checks them;
  0.0.46's: backgrounds, the pictures, tabs); they replace the notes' points.
  **Words narrow enough** (2026-12-07, checked on 0.0.20–0.0.45's
  real notes): a word with another common sense isn't a topic's ("steps",
  a bare "off", "at once", "lighter", "update" as a verb or "updated", the
  keyboard's "keys" after "API", a bare "when it opens": launch takes
  "renviel opens", "maximized", "fills the screen"); Turkish stems list their softened form
  too (`hesa(p|b)`, `ren(k|g)`, `aboneli(k|g)`, `centi(k|g)`,
  `secene(k|g)`, `izn(i|e)`), so a point gets the same picture in both
  languages. Tests: `whats-new-scenes.test.ts` (0.0.44's and 0.0.45's real
  notes in both languages, older real points, EN/TR pairs). Mock: `?updated=0.0.44` / `?updated=0.0.45` (their real
  notes), `?updated=0.0.46` (its items).
  **Progress elsewhere**: `update_install` sets the Windows taskbar button's
  progress (`taskbar_progress`, ≤ 90 %, cleared on a failure; macOS leaves the
  Dock alone). The notch island shows nothing of an update (owner,
  2026-12-08: its `UpdatePill` widened the quiet notch while the card said the
  same; the island is left as it is). Mock: `?update` (the card), `?update=required`, `?update=fail`,
  `?update=auto` (the launch install, once per tab), `?update=fast` (the
  download done at once, its events in one burst), `?updated` (0.0.38's
  What's new opens), `?updated=0.0.7` (a version without items: its notes).
  **The fill climbs, it doesn't jump** (owner, 2026-12-02): a fast download
  sent thousands of chunk events that reached the webview in a burst, so the
  button went from empty to full. Rust now emits `update-progress` once per
  thousandth (`progress_step`; a quarter MB while the size is unknown), the
  button and the launch screen draw `useEasedFill` (up at `FILL_PER_S` at
  most, down at once; `.upd-fill` has no CSS transition), and `startInstall`
  waits `MIN_FILL_MS` from the download's start before "installing", so the
  fill gets there first. `useEasedFill` runs ONE rAF loop that reads the
  latest target from a ref (restarting it per event reset its clock and the
  fill crawled). **Windows** ends the process inside `update_install`
  (the NSIS installer, `on_before_exit`), so nothing after
  `await api.updateInstall()` runs there: `startInstall` writes
  `renviel-updated` BEFORE the install (cleared on a failure; `justUpdated`
  drops a stale one), and Rust waits `UPDATE_MIN_FILL_MS` from the download's
  start before `install` (Windows only), then emits `update-restarting` and
  waits `UPDATE_RELAUNCH_MS` (= `RELAUNCH_MS`, 1.4 s) before the installer
  runs: `startInstall` listens (`onUpdateRestarting`, let go with the
  progress) and runs the restart's part before the window goes
  (`markRestarting`, shared with `restart`: phase `restarting`, the records),
  so the card's tick and `RelaunchCover` (or the launch install's gathered
  mark) show there too instead of the window vanishing mid-fill
  (2026-12-08). An installer that fails after it still ends in `failed`
  (`renviel-update-seen` written back), and the cover fades. Mock:
  `?update=windows`, `?update=windows-fail`. What's new opened by itself
  (`openTour(v, true, notes)`) shows the kept notes at once; without them it
  waits at most `NOTES_WAIT_MS` (1.5 s) for the notes from GitHub, then shows
  "Renviel is now X"; it waits for the window to be in front (focused and
  visible; owner, 2026-12-08: a relaunch left the window behind and the parts
  ran through unseen). The window's own word (Tauri's `isFocused` /
  `onFocusChanged`, booleans only: the browser mock answers null) decides once
  there is one, the page's focus until then: the page's blur also comes when
  the focus goes into a visual's iframe or the in-app browser, with the window
  still in front. Then it waits only while the person
  is typing (a key in the last `TYPING_REST_MS`, 2 s, with a text field
  focused: focus alone no longer holds it); the parts also stop while the
  window isn't in front (`held = paused || !inFront`); each part gets a whole `DUR` (its fill's `animationend`). Mock:
  `?updated=0.0.9&kept` (notes kept by the previous run, no read). Not verified: the
  real updater in the Tauri window (download, macOS bundle swap, the
  relaunch coming to the front), Windows (the installer exiting the app after `update-restarting`,
  and What's new opening by itself at the next launch), the taskbar progress
  on real hardware.
- **Release notes in several languages** (owner, 2026-12-01): the notes file
  is English first; another language follows after a line
  `<!-- lang: tr -->` (an HTML comment: GitHub's release page shows no
  marker). The app's release notes (`whats_new.rs` `in_lang`, the command
  takes the UI language) and the site's changelog (`docs.ts` `notesIn`) show
  the reader's block, else the English; latest.json carries the English part
  (`release-feed.mjs` `englishNotes`). On the release page the other languages
  are folded in a `<details>` (`pageNotes`); its lines sit in
  `<!-- lang: x-fold -->` blocks, which the app and the site show to nobody. A language added to the app later needs
  only its block in the notes, and its strings in the locale files (i18n.ts
  falls back to English key by key).
- **Public links** (`src/lib/links.ts`): website / privacy / terms on
  renviel.com, the docs, the source and its releases. The site and the docs
  ignore Accept-Language: open them through `websiteUrl` / `legalUrl` /
  `docsUrl` / `faqUrl`, which add `?lang=tr`. `reportIssueUrl` opens
  renviel.com/contact prefilled with version + OS only (+ the UI language).
  Login screen links Terms + Privacy; Settings → About
  lists all of them.
