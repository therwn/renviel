# Attention, navigation, shortcuts and notifications

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **⌘K order** (`CommandPalette.tsx` over `lib/palette.ts`):
  cmdk runs with shouldFilter off and selects the first item on every query
  change, so the order is what Enter does. Empty: "Recent sessions", the 8
  most recently active, not the one on screen, archived ones or quiet run
  sessions (App's `runSessions` / `isAutomationSession` that want no look);
  typed: every other session, newest first, folder searchable. "Search in this
  conversation" is first only with an empty query or when nothing else matches
  (`findInChatPlacement`; message hits don't count, they arrive debounced;
  until they answer for what is typed the empty list says "Searching messages…",
  not "No results.", 2026-12-22).
  When they arrive the list grows to its content (`PALETTE_LIST`: plain
  auto height, at most 300px; never cmdk's `--cmdk-list-height`, which is
  written in a requestAnimationFrame a background window doesn't run) and
  the selected row is scrolled back into view. `CommandDialog` is a flex
  column with an `h-auto` command: as shadcn's grid with an `h-full` child,
  WebKit sized the row once at open and never grew it (Chrome did, so only a
  WKWebView check shows it: a Swift harness loading the dev server).
  Rows show the folder and `shortAgo` beside the account, labels ≥ 11px. Theme
  choices read Light, Dark, System in Settings and ⌘K.
- **Attention layer and queue cards** (`lib/attention.ts`,
  `hooks/useAttention.ts`, `AttentionBadge.tsx`, `dock_badge.rs`;
  `QueueCards.tsx`, `lib/queue.ts`,
  `lib/steer.ts`; 2026-10-03). **Attention**: a session row had no running /
  unread indicator and approvals lived only in the non-reactive `liveRef`. Now
  one badge per row (owner 2026-10-18: every state a blinking dot — grey and
  slow = working, orange = needs you (yellow until the owner's call the same
  day; the notch island draws the same `AttentionGlyph`), red and fast = failed — and NOTHING for
  finished unseen, except a session the person marked unread (a still
  foreground dot, below) — `wantsLook` / `look` / the chip and
  pill count only needs-you + error now; `.attn-*` in styles.css; tooltip +
  aria-label say why). **Sub-agents** (`hooks/useSubagents.ts`, live only,
  `lib/live.ts subagentsAfter` shared with the chat's card): a running turn's
  subagents are rows under its session (`SubagentRows`, tree line, what each
  was asked, the same marks via `SubagentMark`: grey dot / red dot / nothing when
  done); the chat's `AgentActivity` and the Tasks panel use the same marks;
  the rows go at `done`. A collapsed space's pill (the count, in `NAV_COUNT`), the
  count on the sidebar toggle when the sidebar is closed (the footer chip "N
  sessions waiting" was removed 2026-10-25, owner's call: the sidebar's bottom
  is the profile row now; `lib/attention.ts nextAttention` now drives "Next
  session", below), and the
  Dock badge (macOS `set_badge_count`) / taskbar overlay (Windows, a red disc
  drawn in Rust). An approval waiting (the hook's own `agent-event` /
  `turns-resync` listeners; a resync is a full snapshot), a paused workflow,
  or a held queue WITH messages = needs-you; a running turn or workflow =
  running; otherwise how the latest turn ended while nobody looked (`Unseen`
  ok | limit | error set on `done`; failed turns read the stored last row via
  `endOfTurn`; a stop leaves none) = done-unread / needs-you (a limit, unless
  `resume_at` is armed) / error; cleared when the session is on screen in a
  focused window (localStorage `renviel-unseen`, pruned). No "Needs you"
  section: with nine sessions the sidebar already scrolls.
  `set_attention_badge(n)` = the needs-you count, 0 while focused. **Phone
  push (ntfy) was removed on 2026-10-18** (owner's call): `push.rs`, its
  Settings section, `Settings.push` and the `push_notify` / `push_test`
  commands are gone; an older settings.json or export that still carries
  `push` loads fine (serde / the import drop unknown keys). Don't bring it
  back without asking. **Queue cards**: a queued message
  is a card: edit in place (Enter saves, Esc cancels), move up / down, remove,
  Send now, and Steer where `canSteer` says so (text-only messages,
  `canSteerItem`); a card open for editing holds the dispatcher
  (`queueReady`), and it closes when the session is left; the dispatcher takes
  a message out BY ID (`removeQueued`) and `putBack`s it at most once when the
  send fails (that also fixed a transient duplicate-key in the old `slice(1)`
  / re-add). Verified in the browser mock (`?attention`, "keep
  running", "fail the turn"; row heights identical before / after a state
  change at 46.84px; focus emulated by overriding `document.hasFocus`), 4
  overlay tests. Not verified: a real Dock / taskbar badge,
  Windows at runtime; `document.hasFocus()` is false while the in-app browser
  pane has focus (the existing `notify` shares this).
- **Recap, next session, links** (2026-11-14; `lib/recap.ts`,
  `components/RecapCard.tsx`, `deep_link.rs` + `lib/deep-link.ts`,
  `locales/attention-nav.ts`). **While you were away**: `useAttention` keeps
  `renviel-seen-at` (ms the person last left each session: another session,
  blur / hidden, a page covering it; pruned with the sessions) and, when a
  session whose unseen kind is ok / limit / error comes on screen in a focused
  window, hands Chat `recap {since, pending}` (since = last seen, else just
  before the latest request); `recap()` counts from the transcript: turns
  (TurnMeta rows, second opinions out), files (`sessionFiles` over those rows),
  failed / timed-out / unstartable checks, a usage limit, errors, waiting
  cards. One AgentSays card (Echo, reminders) at the transcript's end, Show
  (jumps to the first row since) / Dismiss; main window only, nothing sent.
  **Next session**: ⌥⌘A / Ctrl+Alt+A (never AltGr; movable, see **App
  shortcuts**) and ⌘K call `nextAttention` (needs-you, failed, then sessions
  marked unread; archived out). **Mark as unread** (a row's menu): Unseen kind
  `marked` → done-unread / reason `marked`, the only done-unread state with a
  mark (a still foreground dot); cleared like any unseen. The Sidebar's
  minute tick (the rows' "5m ago") reads `lib/automation-clock` (the mock
  moves it). **renviel:// links**:
  `handle_renviel_url` sends `renviel://auth` to `handle_auth_url` as before
  and reads everything else on a thread of its own through
  `deep_link::parse`, locking the store only to look a session id up:
  `new?prompt&folder&provider` = prompt with hidden / control characters
  stripped and cut to 8000 (both flagged), blank-looking characters
  (no-break / ideographic spaces, braille blank, Hangul fillers, U+2028/9)
  made plain and every run of empty lines closed up to one (`spaced`, note
  `dl.spaced`; 2026-12-02: forty empty lines kept a line out of the
  start view's 240 px box in WKWebView, and Enter sent it unseen), and a
  prompt longer than the box gets `dl.long` (`lib/deep-link.ts
  longerThanBox`: over 8 lines at 60 characters), folder only an existing absolute
  directory without `..`, provider only a known id, URL ≤ 128 KB;
  `session/<id>` read from the raw text (plain id, the store must hold it). A
  link's folder is refused from its text before the disk is asked
  (`deep_link::remote_or_device`): any path starting with two separators (UNC,
  `//host`, `\\?\`, `\\.\`), an NT-namespace `\??\…` (Windows passes it to
  the kernel unchanged), macOS's root pseudo-folders `/.vol`, `/.nofollow`
  and `/.resolve` (the kernel walks the rest from `/` or an inode;
  2026-12-02) and the macOS automounter roots `/net`, `/Network`
  and `/home`, also spelled `/System/Volumes/Data/…` (where autofs really
  mounts them since Catalina; `.` and `//` don't hide them, nor does `..`:
  `deep_link::any_stop` judges every folder the walk passes with `..` as
  written (`/net/<host>/../..` still passes `/net/<host>`) and, past each
  `..`, the names that follow as if from `/`, because the disk takes `..`
  after links and `/Volumes/Macintosh HD` is a link to `/`, so a real folder
  named `net` or `home` right after a `..` is refused too; that `..` rule is
  a guess, not a model (a link can land a `..` anywhere, macOS's own
  `/System/Cryptexes/App/../../..` is `/System/Volumes`), so no caller lets
  the disk look up a `..` on its word: a link's folder refuses any `..`, the
  editor's reads too (`file:dot-dot`), and an agent's link is walked one name
  at a time, links resolved by their text and judged before they are
  followed (chat.md, `link_walk.rs`, `main::session_walk`); any leading
  `Volumes/<name>` with no volume mounted at that name (the startup disk's
  entry is a link to `/`, never a mount point; `mounted_volumes`, so a USB
  disk's `/Volumes/USB/net` is its own folder) or `System/Volumes/Data`
  counts as `/` as often as it is
  repeated, `/Volumes/Macintosh HD/Volumes/Macintosh HD/net/<host>` included;
  that is one walk per `..`, so text over 4096 bytes (`MAX_WALK`; the macOS
  kernel refuses a path past 1024 before any lookup) or with more than 64
  `..` (`MAX_DOT_DOT`) is refused without a walk, and each step of a walk
  costs the same however deep it is (before 2026-12-02, 80 KB of `a/../`
  took a minute); names compare with full Unicode case folding like the
  APFS startup disk, `same_name`: `/ſystem`, `/Syﬆem` and `/Volumeſ` are
  `/System` and `/Volumes` there), plus anything
  under a mounted autofs or network file system (`network_mounts`: the
  kernel's mount table, `getfsstat` with `MNT_NOWAIT`, macOS); on Windows
  only a `Prefix::Disk` path is taken (`local_prefix`). Otherwise `is_dir` on `\\host\share` opens SMB and sends
  the person's NTLM credentials to that host, and `/net/<host>` starts NFS,
  both before any dialog. The remaining disk probe has a 2 s limit
  (`FOLDER_PROBE`). The parsed link waits in `PENDING` (newest wins; an
  arrival number, `deep_link::arrived` / `deliver(seq)`, keeps a slower
  earlier link from replacing a later one), the main window is revealed and
  told (`deep-link`), `deep_link_take` (main window only) hands it over once;
  App takes it after the lists load, and not while the sign-in layer, a
  `confirmDialog` question (`openConfirms`) or the first-run tour is up (the
  start view would sit under them and still take the focus and the
  pointer): it waits in the backend, or in App when it was taken just as one
  opened, and is taken once the layer closes. A new link opens the start view
  (StartView.tsx, since 2026-11-27; it was the Sidebar's dialog) prefilled
  through `openStartRef` (folder, first signed-in account of that provider,
  branch toggle unticked) with a notice and the notes above the box; the
  prompt goes into the box, sent only by the person's Enter / Start. Nothing is sent and no branch folder is made by a
  link. Sign-in links are unchanged. Row menu "Copy link". Mock:
  `window.__mockDeepLink(url)`. Verified: Rust parser and serde tests, vitest,
  Playwright on the mock. Not verified: a real OS-delivered link (macOS
  AppleEvent at cold start, Windows argv), the Tauri window.
- **App shortcuts** (2026-11-14; `lib/keybindings.ts`,
  `components/AppShortcuts.tsx`): App's window keys dispatch through one
  registry (palette ⌘K, Settings ⌘,, editor ⌘E, bottom dock ⌘J, right dock
  ⌥⌘B, split ⌘D strict + ⌘\ while it keeps its default, next session ⌥⌘A).
  `comboFromEvent` reads the character without Alt / Shift, the key's place
  with them or on a non-Latin layout, never AltGr. On macOS every shortcut is
  ⌘ alone, never Ctrl (2026-11-26: Ctrl+E / K / F / J / B / P / D are
  a text field's own keys there, and WKWebView hands them to the page too:
  probed, Ctrl+E in a textarea moved the caret AND fired keydown with
  ctrlKey). `platform::isMod` is the rule for hand-written handlers (find,
  ⌘⇧M, ⌘;, the stash, ⌘P, ⌘Enter, ⌘B). On Windows the split stays strict
  (Ctrl alone), the rest take Ctrl or ⊞.
  `Settings.keybindings` holds only moved ones (id → "Mod+Alt+K", "" = off);
  Settings → Shortcuts records them (the recorder, like the global hotkeys'
  `HotkeyField`, calls `focus()` on its click: WebKit gives a clicked button no
  focus, so on macOS no key ever reached it, 2026-12-22), refusing a combination another shortcut
  uses or one in `RESERVED` (editing keys, find, quick open, save, side
  question, window keys, ⌥⌘1…9, `APP_KEYS` = the app's keys outside the
  registry: sidebar ⌘B, find ⌘F with Shift / Alt, the picker ⌘⇧M, stash ⌘⇧S,
  ⌘Enter / ⌘⌥Enter, and `EDITOR_KEYS` = CodeMirror's own, checked against its
  keymaps by a test), and ⌘\ while the split keeps its default (the alias
  answers only after every exact match), and (2026-12-10) one a global
  hotkey on the page holds (show / hide, window snapshot: `bindingProblem`'s
  `hotkeys`, `{ kind: "hotkey" }`, `keys.hotkey`; `hotkeyPresses` is the one
  rule `hotkeyClash` uses the other way, ⌘\ included, and the ↺ default
  button is checked the same); imports go through `cleanBindings`, then
  `unclashBindings` against the hotkeys on the page (a file never sets them):
  one on their keys goes back to its default, or off, named in the toast.
  App's handler ignores a key already `defaultPrevented` (the composer, the
  model picker's ⌘D, CodeMirror, a recorder), so one press never does two
  things. `lib/split.ts isSplitKey` is now the registry's default. Hints that
  name a movable shortcut (the chrome's search, the view switch, the dock
  toggles, the split button, the editor's empty page, the profile menu's
  Settings, the palette) read it through `lib/binding-hints.ts` (App and a
  session window hand in the map) and leave it out when it is off.
- **Notifications per kind**: `Settings.notify_approval` / `notify_question`
  (default on, Settings → Notifications) gate the OS notification and chime
  for approval and question cards; what the app itself says for a session not
  on screen (the avatar's balloon below, else a toast) stays. The daily brief's notification (below) is a switch on the
  same page, kept in localStorage (`renviel-brief-notify`), not in settings.json.
- **The avatar's balloon** (owner, 2026-12-24, approved draft;
  `lib/lio-notice.ts` pure, `hooks/useLioNotice.ts`, `LioBalloon.tsx`, drawn by
  `MyAvatarRail`; `src/lio-notice.test.ts`). An approval or a question from a
  session that isn't on screen is said beside the avatar's face in the rail:
  the session's name, what it asks (one line, hidden characters written out),
  Open and Later, and the brief's other lines behind "N more" (`briefBeside`:
  without the session it is about). It opens and folds, it never answers. Only
  the TOAST is replaced: the event goes on to the session's live rows, or the
  card would be missing when it is opened. One request per session is kept,
  the newest speaks; the older ones wait folded and come up as the count when
  it is answered. A session's next card changes the words, not the balloon
  (the keyboard's place in it stays); the older card's come back if the
  newer one is answered first. It shows once the session is seen
  waiting on a card (`useAttention().approvals`) and goes when it no longer
  does or comes on screen (behind Settings, Compare or
  another page over the chat it isn't: `chatHidden`);
  after 12 s of the window in front with neither the pointer nor the keyboard
  in it, or on Later, it folds into the face, which carries a neutral count
  (`RailCount`, the sessions that wait) until its list is opened. A click on
  the face opens the session it speaks of first. On the start view the brief's
  line says it instead (`greeted`). Where the face can't show (avatar hidden,
  a modal dialog, the in-app browser in full, no rail: `faceOnScreen`) the
  request is the toast it
  always was (`approvalToastId`). The browser's native pane counts the balloon
  like a popover: hidden only while they overlap (`BrowserView covered`, by
  the balloon's laid-out box: on screen it is still growing then).
- **Daily brief** (2026-12-09; `lib/brief.ts` pure, `lib/pr-seen.ts`,
  `hooks/useBrief.ts`, `BriefPill.tsx` + `brief-ui.tsx`, `locales/brief.ts`,
  `src/brief.test.ts`). One answer to "what needs me", from what the app
  already holds, by no model, nothing sent. `buildBrief` gives one line per
  kind, the most urgent first (`BRIEF_ORDER`): sessions waiting on the person
  (attention `needs-you`), sessions that failed unseen (`error`), scheduled
  runs that didn't finish or didn't run and aren't read (`runFailed`: failed /
  limit / missed / skipped, or stopped by a timeout; one the person stopped is
  neither a failure nor a result), runs the runner stopped at their token
  budget (`runBudget`, status stopped + reason `tokens`: their own line,
  "stopped at its token budget", since 2026-12-10), pull
  requests with failing checks, pull requests waiting for the person's review,
  sessions finished unread (`done-unread`, archived ones out), unread scheduled
  results, then usage: a signed-in account's window that was ≥ 80 % used and
  reset in the last 12 h (`RESET_FRESH_MS`), or resets within the hour. A run's
  own session (`runSessions`) is told through its run, not twice. Each line
  counts, names the first ("“Fix login” is waiting for you" / "3 sessions…")
  and opens it: the session, the scheduled tasks page, the session's Changes
  panel (where its pull request is), the pull-request inbox over that session,
  Settings → Usage. **Pull requests come only from reads the app made
  anyway**: a watched pull request's latest read (`pr-watch.ts` snapshots),
  the Changes panel's last read of the session's own repository
  (`notePanel`, SourceControl's `reloadPr`) and the inbox's last "review" list
  (`noteReviews`, drafts out), each kept 24 h (`PR_SEEN_FRESH_MS`) in
  `renviel-pr-seen`; nothing polls or calls gh for the brief. **Where**: on the
  start view under the greeting (owner, 2026-12-24; a card under the starting
  points before), one line under the avatar's face, "5 notifications · …" with
  the most urgent one, that opens the list (`BriefPill`, a popover) while the brief holds a key not yet seen
  (`hasNew`) and `mayOffer("brief")` (the global switch, its own switch and
  Forget in Settings → Avatars → Suggestions, the "not now" back-off: "Not
  now" is `dismissed`, a line `accepted`, "Got it" neither, since reading the
  brief is not turning it down). "Got it" and "Not now" save the brief's keys
  (`renviel-brief-seen`: a session's key carries its newest row, a run its id,
  a pull request its link and failing count as a level, `ci:<link>@<n>`, so
  only more failing checks are new; `hasNew`), so the line comes back only
  when something new arrives. A pull request read by two sessions (a fork on
  one branch) counts once, by its link (`BriefPr.id`). A review sent from the
  inbox (approve, request changes) drops that row from the kept list
  (`noteReviewed`); the panel's kept reads older than 24 h go at the next save. The avatar's flyout (MyAvatar.tsx) shows the same lines under
  "Today", except a session line whose sessions all have a row in its list
  (`todayItems`; the list draws `FLYOUT_ROWS`, 8); it ignores the suggestion switches (the person pointed at
  it). **The notification** (off by default; Settings → Notifications "Daily
  brief when you come back", `BriefNoticeRow`): one OS notification with the
  counts ("Lio: what needs you", "2 waiting · 1 scheduled result"; the short
  words have `.one` / `.many` like the lines) when the window comes back after
  ≥ 2 h hidden or behind (`AWAY_MS`, `comesBack`), or at the first launch of a
  new day (4 s after the lists load), if the brief says anything. "Behind" is
  `lib/window-front.ts`'s (the in-app browser's webview or a visual's iframe
  taking the focus is not leaving), and time in a session window is not time
  away: just after leaving and every minute while behind (only with the switch
  on) `useBriefNotice` asks `api.sessionWindowFocused()` and, if so, moves the
  leaving to now (`awayStep`, the pure state machine: launch / leave / inApp /
  back). It is the one notification sent while the window is in
  front (the page's description says so). Verified: vitest, the `?demo`
  browser mock in headless Chrome (both themes, 900×600). Not verified: the OS notification itself,
  the Tauri window, a real gh read feeding the pull-request lines.
- **Session board**: removed 2026-11-26 (owner's call; it was added
  2026-10-22). Its rule for which state a session is in (needs you, running,
  failed, has changes, done; the quiet two reach back 14 days) moved unchanged
  to `lib/session-status.ts` (`groupByStatus`, `src/session-status.test.ts`) for
  the sidebar's planned "by status" grouping; `latestTurnMeta` /
  `latestChanges` moved to `lib/session-history.ts`. No count replaces its top
  nav row: the rows' dots, the closed sidebar's corner mark and ⌥⌘A (next
  session) say what needs the person.
- **Snooze**: removed 2026-12-08 (owner's call; it was added 2026-11-14). A
  session file that still carries `snoozed_until` loads and loses the key on
  its next save (`store.rs` test); a snoozed session is simply back in the
  lists. The update card's "Remind me later" (`lib/update.ts`) is another
  feature and stays.
- **Sound**: `notify_sound` plays an in-app WebAudio chime (`src/lib/chime.ts`)
  on turn done / usage limit — independent of window focus; OS notification
  sound names aren't portable, so notifications themselves are silent.
