# Workspace, docks, editor and side-by-side

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **Workspace layout** (`src/lib/layout.ts` pure, `components/Dock.tsx`
  draws it; stored per viewer in localStorage `renviel-layout`, sizes via
  react-resizable-panels, v4 since 2026-12-07, behind
  `components/ui/resizable.tsx`'s `autoSaveId`): the left sidebar is fixed; the tool
  panels Files / Terminal / Tasks / Changes / History / Browser / Code (a
  visual's, agent-tools.md) live in a
  slot — `right`,
  `right2` (the right column's lower half), `bottom` (under the main view)
  or `float` (an in-app window: title bar drags, corner resizes, dragged
  over a dock zone it docks there, "dock back" = `home`). Panels sharing a
  slot are tabs. A tab drags after 6px (`useDockDrag`, pointer events —
  never HTML5 DnD, which WebView2 breaks while Tauri's file drop is on):
  `dropTarget` = right edge's upper/lower half, the bottom strip, else a
  floating window. **Every drag is live** (2026-10-26: panels move during
  the drag, with no drop preview; the old `DropOverlay` zone is gone): along
  its own strip a tab trades places with the others as it passes their middle
  (`Layout.order`, the tabs' order, `orderTabs`; the strip's tabs slide by
  `useFlip`, which slides only a new order of the same tabs: a tab that opens
  or closes makes the others jump to their places on the same frame,
  `lib/live-sort.ts flipShifts`, owner 2026-11-15), and elsewhere the panel itself goes at once to the dock under the
  pointer or out as a floating window that follows it; the release only keeps
  it, Esc restores the layout from before the drag (`onRestore`) and a moved
  floating window's old place. The pointer isn't React state in App (that
  re-rendered the whole app per move — panels moved in jerks): moves are read
  once per animation frame, the layout changes only when the place changes,
  the dragged tab and a floating window move by their own style, and a
  window's rect is committed once, on release. While dragging,
  `body[data-dock-drag]` hides the in-app browser's native pane (it would
  sit over the zones — BrowserView `covered`). Header toggles = `toggleDock`
  (remembers what a dock showed, `last`; with nothing to bring back it
  opens the first CLOSED panel of its list — right: Files, Tasks,
  Terminal; bottom: Terminal, Files, Tasks — never one open in another
  dock or a window: Files dragged under the chat once jumped back right
  and vanished from the bottom) — ⌘J bottom, ⌥⌘B right (defaults, movable:
  **App shortcuts**); ⌘K
  toggles single panels. A panel moves only by dragging its tab or title
  (the ⋯ "Move to" menu was removed on request) or via pop-out / dock back.
  A docked slot is the card itself (`bg-background`, no card inside it; a
  hairline where two slots meet), with a header of `--topbar-h` on the
  centre line of the rows beside it: a title when the slot holds one panel,
  tab chips for several. A panel of `HEAD_PANELS` (Changes) that is alone in
  its slot puts its own words and buttons there (`PanelHead.tsx`, portals into
  the header), so it has one row on top instead of two; with tabs it draws that
  row under them. Floating windows wear the same header. Docks show only with a
  session open and
  never on the MCP page. The browser panel exists only while it has a page
  (`hidePanels`). Moving a panel remounts it, so state lives outside React:
  `lib/terminals.ts` keeps the shells (ids `<session>#<n>`; a session can
  run several — the panel's + opens one, the trash ends the one shown and
  what runs in it, number tabs switch; the first showing opens one, and
  after all are closed the panel stays empty with "New terminal"; a
  split (2026-10-18, `lib/term-split.ts` pure + tested, the toolbar's ⫼ button)
  shows two shells at once — side by side where the panel is ≥ 28rem wide,
  one above the other where it is narrow (`@container/term`) — `active` is the
  one the toolbar and keys act on (a thin accent bar; a click in a pane makes
  it active), a tab off screen replaces the active pane, "+" opens into the
  active pane, the button again closes the split (both shells keep running),
  and closing half of it closes the split; session
  delete = `stopSessionTerminals`), each with its xterm.js Terminal +
  host element — a mounted panel only borrows the host via
  `attachTerminal`; dead flag; stopped on session delete, Restart, or as
  the oldest past 8 live ones — closing the panel keeps it), FileTree
  keeps open folders per root. The shell runs on a real pseudo-terminal
  (`portable-pty`: pty / ConPTY; `term_start(id, workdir, run, cols,
  rows)`, `term_input` = xterm's encoded keys, `term_resize` from a
  ResizeObserver, `term-exit` when it ends; on Windows a watcher closes the
  pseudo console once the shell is gone, `close_when_the_shell_ends`, or its
  output never ends): the login shell with
  TERM=xterm-256color (LANG set when a Finder launch has none), so vim /
  top / prompts / colours work — the old pipe shell ran line by line with
  TERM=dumb. Events carry `run` (the term_start they belong to): a
  restarted view drops the old shell's last bytes and exit. xterm loads
  with the first shell (dynamic import). Keys typed in `[data-terminal]`
  with Ctrl belong to the shell — the global Ctrl+K/E/J/F/P shortcuts skip
  them (`lib/platform inTerminal`); ⌘ ones still work on macOS.
  `DockSlotView top` = the slot reaches the window's top (right, or right2
  alone): its tab row IS top bar (see Window chrome); `edge` = it ends at
  the window's right edge below the top (right2 under right, bottom
  without a right column) → `pr-7`, clear of the Beta handle. The Files
  panel and the explorer are one tree: dotfiles shown in both (the Files
  panel once hid them — a folder read "empty" there and full in the
  editor), `sessionChanges` letters, `useTreeRefresh` + `RefreshButton`
  (spins until the root listing lands, ≥1 turn, stops on a whole turn).
  **Changes / History** (`SessionPanels.tsx` over `lib/session-history.ts`,
  pure + tested): Changes = `sessionFiles` — every file the agent changed
  in the session (turns not undone, in the session's current folder),
  status folded across turns (`combineStatus`: A then M stays A, A then D
  drops the file, D then A = M), line counts summed; a row's diff is
  `session_diff` = the `pre` of the first such turn → the `post` of the
  last one (`session_span`), open in the editor. History = `sessionTurns`
  — one entry per user request, newest first: account, time, request,
  duration · tokens, the turn's files (per-turn `turn_diff`), outcome
  badges (error / usage limit / undone / no reply / running); actions
  show in the chat (`jumpRequest` → Chat `jumpTo`, switches to the agent
  view), fork from the turn's last message (`forkAt`, shared with the
  chat menu), undo only on the newest undoable turn (`undoableTurn`, the
  TurnFooter's `undoTurnFlow`). `FileChangeRow` takes `loadDiff`, and its
  folder part truncates before the file name.
- **The session list** (2026-11-26; `Sidebar.tsx SessionRow`,
  `lib/sidebar-list.ts`, `src/sidebar-list.test.ts`): beside the rail, in
  the main card. Its head (owner, 2026-11-27): "Renviel", New session, Search
  (⌘K), then a "Sessions" line with the grouping picker as an icon only
  (ListFilter, its name in the tooltip). The rail never carries New session
  and Search (owner, 2026-11-27: its icons stay the same, list open or
  closed); with the list closed ⌘K and Sessions reach them. The grouping picker (by project = the folder
  groups, foldable, with their menu, then "No project"; by status = the
  board's rule over the attention layer: waiting for you, running, failed,
  recent; by date = today, yesterday, this week, older), kept per viewer
  (`renviel-sidebar-grouping`). Pinned on top, Archived folded
  at the end, the update card under the list. Rows are flat (a worktree's
  branch is on the second line; a scheduled task's quiet runs stay folded in
  one line) with two lines: the providers (one, then +N), the title, the
  state dot or the time; then what waits or failed in the attention layer's
  words (orange / red), the running step (`useRunningTurns`), else the branch
  and the start of the last reply (owner, 2026-11-27: it was the account;
  `last_reply` in the summary, `main::reply_head` / `session-list.ts
  replyHead` twins: the first line worth reading, markdown marks dropped, the
  request's when there is no reply yet). Density "compact" = one line. `SessionRow` is `memo` and
  its menus are built when they open (`MenuOf`). The selected row
  is filled.
- **The rail over the pages** (2026-11-27: Settings showed no way
  back; `src/rail-home.test.ts`): Home heads the rail (`rail-home`,
  `p.onHome` = App's `closePages`), marked while no page shows; App tells the
  sidebar which page is on screen (`page`: settings > customize > scheduled >
  compare). Sessions over a page leaves it and opens the list (a toggle only
  with no page; it said "toggle the sidebar" in Settings and did nothing you
  could see). Settings / Customize / Scheduled are marked only while theirs
  is the page on screen; opening Customize (rail, MCP doors) replaces
  Settings. The window strip drops its list toggle over Settings, and ⌘B
  there leaves Settings for the list (`SidebarProvider onShortcut`). ⌘E,
  ⌘J, ⌥⌘B and ⌘K's editor and panel entries over Settings, Customize or the
  scheduled tasks leave the page first (App `leavePage`): the editor, or a
  dock or panel already open under it, comes back into view instead of
  toggling unseen. The chat's own window keys (⌘F, ⇧⌘M, ⌘;) stay quiet while
  Settings covers the chat (`data-page-over`, `layers.ts pageOver`). An
  account's Rename (its rail menu) opens a dialog (the list's inline field
  went with the account rows on 2026-11-26, so the item did nothing): the
  menu keeps the focus it would give back, the field takes it with the name
  selected. `ui/input` forwards its ref (React 18 dropped it: the emoji
  search's focus was null too).
- **Full pages, no Back of their own, hover panels** (owner, 2026-11-27,
  later the same day; `src/rail-home.test.ts`): Customize and the scheduled
  tasks fill the main card like Settings (`fullPage` in App: the list host
  hidden, the strip's list toggle gone, ⌘B leaves the page for the list).
  Customize, the scheduled tasks and a comparison lost their in-page Back:
  the strip's back arrow and Home do it. The rail's Sessions icon went (the
  strip's toggle and ⌘B show the list; Home carries the waiting dot). A rail
  icon's contents on hover (`RailFlyout.tsx`: 220ms rest to open, 180ms
  away from icon and panel to close, mouse only, no focus taken, the icon's
  click still its own; `RailButton flyout` drops the native tooltip): Home =
  the 12 latest sessions with New session / Search and "Show the session
  list" (disabled while the list shows them), Scheduled tasks = the latest
  results and the tasks with their next run (`scheduledPreview` in App,
  `nextRunFor`), Customize = Skills / MCP servers / Plugins, Usage = each
  signed-in account's `QuotaLine`, Settings = its main pages (none over the icon of
  the page on screen: `disabled`, 2026-12-22). The accounts
  keep their click menus.
  A menu's headings and rows start at one left edge (owner, 2026-11-27): the
  ui labels are px-2.5 like every row (the select's was px-2), a rail
  panel's head is pl-4 (= the list's p-1.5 + a row's px-2.5), and no
  component pads a heading or a row of its own (`src/ui-1127.test.ts`;
  measured in the browser: the sidebar's, the start view's, the picker's and
  the context menus all line up).
- **The start view** (owner, 2026-11-27, approved draft;
  `components/StartView.tsx`, `locales/start.ts`, `src/start-view.test.ts`):
  New session is no dialog any more. App shows StartView when no session is
  on screen and an account is signed in (Welcome only signs the first one
  in); every door goes through `openStartRef` (closes the pages, shows no
  session, an optional prefill with a nonce): the list's and the rail's New
  session, a folder's "New session" / "on its own branch" (Sidebar's
  `onNewSession`), ⌘⌥Enter in a chat, a renviel://new link. The view: a
  greeting by the hour; the box (Enter starts, ⌘Enter / Ctrl+Enter in the
  background, a first message needed for that, Shift+Enter a new line; the
  + menu: Attach files, Start in the background, Continue a terminal session;
  Start); the line under it, as in the chat (since 2026-12-22,
  `ComposerFrame.tsx`; the mic beside Send is the chat's own, `MicButton`): the provider's permission mode, saved to
  `settings.permissions` like the chat's chip; the composer's own
  `AccountModelPicker` over local state, its model / effort / Fast given to the
  session by `createSession` before the first message; the folder (its menu:
  recent folders
  with a tick, Choose a folder…, No project, "Use this account for this
  folder" when the account isn't the folder's default; On its own branch,
  whose base / branch fields show under the line; Tools: the account's MCP
  servers and Manage, which opens Customize → MCP); starting points that put
  a sentence in the box. Defaults: the last folder (`recentFolders`), its
  account (`folderAccount`), else the last used (`welcomeAccount`). Folders
  deleted or moved since are left out (`missing_folders`, asked once the view
  opens; a default it chose itself moves to the next one). A start
  that made nothing keeps what was typed. **Since 2026-12-22** the box stays
  where it is as text, files or a card under it grow, and since 2026-12-24
  (owner) it stands in the middle: the column's top margin is half the view's
  height less a constant, half of what the column shows with nothing typed
  (206px with the avatar's face over the greeting, 173px without; the view is a
  size container), so what grows under it never moves it. The greeting keeps a
  room of its own (`start-hello`, 138 / 72px, filled from its foot): the face
  (`HelloFace`, 52px, only while the avatar is shown), the greeting, and the
  brief's line (attention.md, **Daily brief**), which comes and goes there
  without moving the box; the constant is halfway between the two heights. It takes what the chat's box takes: files (the + menu, paste, a
  drop on the window), `/` (saved prompts, and a Claude account's commands) and
  `@` files, from the pieces both boxes share (`components/ComposerParts.tsx`;
  its `SuggestList` opens below the box here). The files go with the first
  message (`createSession` `attachments` → `sendFirst`) and stay with the draft
  when it is refused.
- **The session's blocks** (2026-10-25, owner;
  `components/OverviewPanel.tsx`, `locales/overview.ts`):
  Chat's `blocks` prop (App passes them; a session window has none) is drawn
  as a 288px column at the chat's RIGHT, inside the chat: the transcript and
  the composer share the left part, and under 48rem of chat width
  (`@3xl/chat`) the column and its header switch go. The header's switch and
  the + menu hide or show it (localStorage `renviel-blocks`). **While a panel is
  open at the window's right** (App's `rightPanel`; owner, 2026-12-22) the
  column is put away and comes back when that panel closes; the switch still
  shows both, for as long as the panel is open (`blocksBeside`, not saved). A click on a
  block's title folds it (one chevron, `renviel-overview-closed`); the panel
  icon beside it, shown on hover or focus, opens the side panel that holds the
  rest (Environment and New files → Files, Changes → Changes, where Source
  Control is, Running → Tasks, MCP servers → Settings → MCP). Blocks move
  (owner, 2026-10-26): drag one by its title — live, the others slide out of
  its way as it passes their middle (`hooks/useLiveSort.ts`: pointer events
  followed at document level from the press, 4px before it counts, middles
  measured as the drag began so a tall and a short block can't swap back and
  forth, FLIP slides, Esc puts the start order back, the release isn't a
  click; `lib/live-sort.ts` is the pure part, the dock's tabs use it too) — or
  Alt+↑/↓ (⌥↑/↓ on macOS, the hint says which: `platform.altKey`) on its title;
  the order is kept per viewer (`lib/overview-order.ts`, localStorage
  `renviel-overview-order`, new blocks join at their place in the first order).
  Each block is a `bg-block` card (owner, 2026-11-27: they didn't stand apart
  from the chat). Context and Environment always show; every other block only
  when it has something (`has` in OverviewPanel: no MCP server → no MCP block,
  no changes → no Changes, nothing running or queued → no Running;
  `src/overview.test.ts`).
  Environment = account, model · effort, permission mode, folder (a click
  reveals it), branch (a branch folder's own, else `git_status`); Context = the
  persisted `context_used / context_window`, `--warn` at 85%; MCP servers = the
  ones `settings.mcp_servers` gives the account; Changes = `sessionFiles`
  totals and "Commit…"; New files = A-status files (only when there are some);
  Running = `running_turns` every 2 s while running, the queue's count;
  Visuals (2026-11-26; only when there are some) = the session's
  `show_visual` results newest first (`sessionVisuals`, 8 at most); a click
  sends `renviel-show-visual` and Chat brings the card
  (`[data-visual-id]`) into view with a short ring, or shows the visual in
  its dialog when the card isn't drawn. It
  changes nothing itself. A first version (the same day) was a dock panel:
  wrong place, owner.
- **The right dock opens Changes, or a chooser** (owner, 2026-11-27: it used
  to bring Files back every time). `toggleDockSlot("right")` never restores
  the last panel: with changes in the session it opens Changes; otherwise
  `Dock.tsx DockChooser` fills the right card with the panels it can open,
  centred (Changes, Files, Terminal, Tasks, History, Device), and a pick moves
  that panel to the right and shows it.
- **UI fixes, 2026-11-27** (owner; `src/ui-1127.test.ts` keeps them): a
  chosen menu item (radio / checkbox, `ui/dropdown-menu.tsx`,
  `ui/context-menu.tsx`) has a tick on its RIGHT (`pr-8`, never a dot on the
  left); every dropdown, popover and select opens from its trigger's left
  edge, to the right (`align="start"` is the default and no component sets
  `end` or `center`: near the window's edge Radix shifts it inside); a
  settings section's title (`GroupTitle`) keeps its 2rem gap above it
  everywhere but at the very top of the page (`[data-settings-page]` rule in
  styles.css: Tailwind's `first:` also cleared it for the first section of a
  component further down, so Usage → Prices touched the usage list); a CLI's
  copyable update command has room under its line. Back / forward and the
  row's second line: see Window chrome (ui-chrome.md) and the session list.
  Second round, the same day: own prices and model names were removed (see
  usage.md); every input is on the UI font (no `font-mono` on an input, a
  typed command or model id included: it read as another app's font; ten
  fields still had it until the third round, the check had stopped at an
  onChange arrow's `=>`, and reads the whole tag now); the
  edge light (EdgeLight, the Welcome card, the site's demo frame, platform
  card and contact card) runs in the notch island's greys (`--edge-a` 38 38
  42 / `--edge-b` 72 72 80 in dark and on the site, mirrored light greys in
  the light theme) instead of the spectral sky / violet / pink / mint. The
  icon at small sizes: `icon.ico`'s 16–48px entries carry the mark at ~80% of
  the tile (64 / 256 keep the drawn 66%), and the macOS menu bar shows a
  template image (`icons/tray-template.png`, embedded as raw 44×44 RGBA
  `tray-template.rgba` so no PNG decoder is linked; `icon_templated`),
  tinted by the menu bar, instead of the padded 32px app icon.
- **Small UI fixes, 2026-10-27** (owner; `src/chrome-1027.test.ts` keeps
  them): an agent's face draws its round glow on a span (`AgentAvatar`:
  WebKit drew an `<svg>`'s box-shadow square); the profile row has one
  chevron and no gear (Settings is in its menu); What's new opens in the app
  (`WhatsNewDialog`, `whats_new.rs`: the public releases repo's notes for the
  0.x line, read from Rust, without release.sh's download / first-launch
  sections and its "What's new" headings); the right and bottom docks open
  and close AT ONCE (owner, 2026-11-15, reversing the slide of 2026-10-27:
  the terminal and the other panels, like the side-by-side pane, the
  session's blocks column and the left sidebar (no width transition in
  ui/sidebar.tsx since the same day), appear and go on the same frame; a dock is
  mounted only while it shows, its size kept per panel set by the groups'
  `autoSaveId` `renviel-dock-h2` / `-v2` (since react-resizable-panels 4
  one key per panel set, v3's layouts read once: dev.md, Frontend majors)
  — renamed because the sliding docks
  saved every closed layout at 0 — and its first size there is the one the
  person last gave it then, `lib/dock-size.ts` reading
  `renviel-dock-size:<id>`); the composer's account chip is the provider's mark, its name
  on hover, and the accounts menu says only "Accounts"; the model picker has
  no chip icons and no help icon, names every effort level under the slider
  (`effortName`; Claude Code's CLI takes five; "Ultracode", a level name
  used outside the CLI, isn't a `--effort` value), and the top level shows a warning that it uses
  much more of the plan's limits (`chat.effort.topWarn`); Claude's `/usage`
  answer is drawn as meters (`lib/claude-usage.ts`, `UsageReply.tsx`: one bar
  per window with its reset, the periods under them, the rest as text; only
  on a Claude reply). Not verified in the Tauri window: the docks opening at
  once (measured in the browser mock: the final size on the toggle's frame)
  and a real /usage.
- **UI fixes, 2026-11-13**:
  while the editor is on screen the Files dock tab steps aside (App
  `hidePanels` += `lib/editor-explorer.ts hiddenByView`; the saved layout is
  untouched) and the Files toggle toggles the editor's explorer; both headers
  keep the view switch centred while the title fits its half, else the title
  column borrows the right column's spare room (`lib/title-first.ts`, measured
  with a Range and rounded up), the chat's account badge hides under 36rem;
  approval / question toasts have id `approval:<session>` (`lib/toasts.ts`), and
  while a modal dialog is open the toaster moves to the top centre
  (`useModalOpen`, `toasterPlace`), and over Settings, a page since
  2026-11-27, the bottom ones stop above its Cancel and Save (`toasterLift`,
  2026-12-22); the New session dialog says under a disabled
  Start what is missing and lists up to five recent folders (`lib/new-session.ts`);
  Customize → Skills → Yours folds accounts with no skills into one line; message
  hover buttons, the dialog close button and the context ring take clicks over
  ≥ 24×24 through an empty ::after, and the message rail's ticks sit on a 24px
  pitch (`RAIL_PITCH`), each a 24×24 row; a turn's consecutive
  cards line up on the widest (`CARD_STACK`). Light `--muted-foreground` is
  rgb(106 107 111) (≥ 4.5:1 on the light sidebar and panel); appearance.test.ts
  checks every palette's light side against the sidebar too.
- **Fixes, 2026-11-15 (owner's screenshots)**: the Tasks panel's Scheduled
  tasks and Workflows sections start folded (`lib/panel-fold.ts`, localStorage
  `renviel-tasks-open`; the scheduled tasks page shows everything); in macOS
  full screen `traffic_lights` reports the lights with x and width 0 (they are
  hidden), so the top bar's buttons move to the window's left edge while the
  centre line stays; a Codex MCP call's row keeps what it answered
  (`engine::mcp_result_text`, exec and app-server) — without it a
  `show_visual` call's visual was saved but never drawn (rows stored before
  this have no answer, so their visuals stay hidden); an opened picture is
  drawn at its own size made to fit the window (`lib/agent-images.ts
  fitSize`, the dialog a flex box: its grid kept WebKit at the height from
  before the image loaded, a thin strip).
- **Agent ⇄ Editor** (`components/ViewSwitch.tsx`, centred in both
  headers — plain buttons, the header is a drag region; ⌘E): the main view
  is the chat or `EditorView` (lazy — CodeMirror 6 + `@codemirror/
  language-data` load on first use): explorer (`FileTree` with dotfiles
  except .git/.DS_Store — `list_dir(path, hidden)`; the session's agent
  changes marked A/M from TurnMeta files; context menu = new file / folder
  (`create_entry`, never overwrites), rename (`rename_entry`, refuses to
  replace; a case-only rename passes), copy path, reveal (`reveal_path`:
  `open -R` / `explorer /select,`)), tabs (dirty dot, middle-click
  close), breadcrumbs, status bar (Ln/Col, indent, UTF-8, LF/CRLF,
  language, wrap), ⌘P quick open (`list_workspace_files`; Enter opens the
  first hit when cmdk has none selected). Buffers: `lib/editor-store.ts`
  per session (`read_file` → `{text (LF), crlf, version (sha256), real}`;
  non-UTF-8, binary and >1.5MB refused with `editor:*` codes;
  `write_file(path, contents, crlf?, expected?, real?)` restores CRLF and
  refuses a file changed on disk → `editor:changed` asks; it saves through
  `store::replace_file` — temp file in the same folder, fsync, the
  original's mode, rename — so a crash or a full disk never leaves the file
  empty; a symlink's target is written, hard-linked / read-only / new files
  and a folder that refuses the temp file are written in place as before).
  `real` = the canonical file the path led to when the tab opened it; a
  re-read never replaces it. The editor sends it with every save, forced
  ones too, and a path that leads elsewhere now (the entry swapped for a
  link: Codex's workspace-write sandbox lets the agent make links pointing
  outside its folder) is refused with `editor:moved` (toast
  `panel.editor.moved`, no overwrite offered); the save then writes that
  real file through `nofollow::replace_in` (macOS: `openat` walk with
  `O_NOFOLLOW`, rename by the folder's handle; Windows: path re-check). A
  re-read that finds the path leading elsewhere, clean buffer or dirty,
  keeps the tab's text and sets `movedTo`: the breadcrumb row says "Now
  leads to <path>, not the file you opened" with "Open that file"
  (`adoptFile`, asks first when there are edits) — the only way a tab takes
  the new file; Reload (`discardEdits`) stays with the old one. A rename in
  the explorer re-reads to learn the new `real`, and a save waits for that
  read. Still open: a file that already is a link when opened is edited at
  its target without a word, and the read that learns `real` has the
  window any open has (2026-12-02);
  every `done` and opening
  the editor re-read open files (clean ones follow the disk, dirty ones
  get "Changed on disk" + Reload). `CodeEditor` keeps each file's
  EditorState (undo, selection, scroll) in a cache keyed session+path and
  caches a language only once it is APPLIED (the async load raced tab
  switches and StrictMode's double mount → no highlighting). Colors = the
  `--hl-*` tokens. ⌘S / ⌘F / ⌘D belong to CodeMirror. "Ask the agent"
  writes `@path (lines a–b)` into the session's SAVED draft
  (`lib/drafts.ts appendDraft`) before switching — Chat mounts fresh and
  loads it (a state update raced the draft load); the Files panel and the
  turn footer's file rows ("Open in the editor") open files there. Chat
  saves its draft on unmount too (an empty one never replaces a saved
  draft — React's dev double mount).
- **File viewers** (2026-10-26; `lib/file-viewers.ts` pure + tested in
  `src/file-viewers.test.ts`, `components/FileViewer.tsx`,
  `locales/viewers.ts`, `main::read_file_bytes`). The editor opens files the
  code editor doesn't show in a viewer of their own, chosen by extension
  (`viewerKind`): PDF (the engine's own viewer in an iframe), pictures (SVG
  in an `<img>`: no script runs), audio, video, CSV / TSV (a virtualised
  table, quoted fields with line breaks, 50,000 rows then "N more"),
  Mermaid `.mmd` / `.mermaid` (`lib/mermaid-safe.ts`:
  `securityLevel: "strict"`, a `%%{init}%%` directive can't change
  `themeCSS` / `themeVariables` / `htmlLabels` / fonts (`secure`), labels are
  SVG text, the SVG through DOMPurify's svg profile without `a`, `image`,
  `foreignObject`, and every `url()` but `url(#id)`, `image-set()`,
  `@import` / `@font-face` dropped per attribute value and `<style>` text by
  hooks inside the sanitizer (`cleanMermaidSvg`; CSS escapes read first):
  before 2026-11-26, opening a `.mmd` fetched remote URLs,
  checked in Chromium. Mermaid draws in a hidden src-less iframe of its own
  (`lib/mermaid-frame.ts`): its `about:blank` document gets
  `MERMAID_FRAME_CSP` (`img-src data:`, nothing remote) before
  `lib/mermaid-entry.ts` loads as a module script, a chunk the
  `scripts/mermaid-frame.ts` vite plugin emits into the app's own graph
  (third-party notices still list Mermaid; the build fails if that chunk
  would import the app's entry). 2026-12-02, checked in Chromium and
  WKWebView: drawn in the app's document, an image shape (`A@{ img: … }`),
  an `<img>` beside `$$…$$` in a sequence message, a participant's
  `properties` icon and an architecture icon text fetched while Mermaid drew,
  before any sanitizing; a remote image shape now ends in Mermaid's error.
  Not `srcdoc`: `about:srcdoc` is a navigation the macOS nav guard cancels.
  The old regex scrub over the serialized SVG could splice a gantt task's id
  into markup; re-drawn when the theme flips) and Jupyter notebooks (markdown through `renderMarkdown`, code
  highlighted, outputs = text and PNG / JPEG only: HTML, JavaScript and
  widget outputs are left out, `text/plain` shown instead). The text kinds
  (table, Mermaid, notebook) have a Preview / Source button
  (`viewer-toggle`) back to CodeMirror. Bytes come from `read_file_bytes`
  (a regular file, ≤ 64 MB, `view:not-file` / `view:too-large`) as an
  `ipc::Response` (an ArrayBuffer, no JSON array) and are shown through a
  `blob:` URL; the CSP gained `blob:` in `img-src`, `media-src`, `frame-src`
  and `object-src` (nothing else). Mock: `users.csv`, `flow.mmd`,
  `analysis.ipynb` (an HTML + script output that must not show) and
  `logo.svg` at the demo folder's root. Verified: 4 vitest, every viewer
  and the toggle in the browser mock (both themes), a blob PDF in an iframe
  under the app's CSP in a WKWebView harness on macOS 26.6. Not verified:
  the Tauri window, WebView2 (its PDF viewer in a blob frame), very large
  files' memory use, audio / video codecs per OS.
- **Side by side** (2026-10-26; `components/SplitPane.tsx`,
  `lib/split-panes.ts` (App's `panes`, was `split`; `openBeside` =
  `paneStore.open`), App's `withSplit`, `locales/split.ts`, `TopBar`'s `NoChromeClear`,
  `session_window::set_split_pane`). Sessions beside the one on screen (up
  to three since 2026-12-07, below), in the main window: the sidebar row's menu "Open beside" or an
  Alt-click on a row. The pane is a SESSION WINDOW'S HOST inside the main
  window (`useSessionWindow`, the same Chat with `windowing.kind ==
  "satellite"` + `split: {close}`), never a second App: it acts only when its
  person does, and the queue, workflows, goal loop, automations,
  notifications, the docks, the editor and Compare stay with App and the
  session on the left (the docks and the header's view switch follow the
  left one). Enter during a turn there says to show the session on the left
  to queue (`split.queueOnLeft`, with a "Show on the left" button; the
  placeholder `split.placeholderRunning`), never "the main window" it is in.
  What its chat reads from Settings is `lib/chat-settings-props.ts`, shared
  with session windows (transcript view, auto-keep for Suggest notes, the
  favourites…; `src/chat-settings-props.test.ts` holds App's reads against
  it). Its header has a close button; its menu's "Show on the left"
  puts it on the left and closes the pane; picking the pane's session on the
  left closes the pane too; a deleted session closes it. Closing it never
  stops a turn. `set_split_pane(true)` makes the backend send
  `session-saved` while the pane exists (it did so only while a session
  window existed). Two chats in one window: ⌘F / ⌘; and a dropped file go to
  the chat that holds focus, the left one when focus is in neither
  (`ownsWindowInput`, the pane is `[data-split-pane]`). Width kept by react-resizable-panels (`renviel-split`). **Doors**
  (2026-11-14, `components/SplitButton.tsx`, `hooks/useSplitDrag.ts`,
  `lib/split.ts` pure + `src/split.test.ts`): the chat header's two-column
  button (`ICON_BTN`; a popover of recent sessions = ⌘K's own rule via
  `besideCandidates`, search, arrows, Enter; pressed while split, a click
  closes it); ⌘K "Open a session beside…" / "Close the side-by-side view"; a
  session row dragged from the sidebar onto the main area's right half, or
  onto the open pane to replace it (pointer events after 6px, never HTML5
  DnD; a live dashed drop hint; Esc cancels); the sidebar row's "Open
  beside" and Alt-click; and **⌘D / Ctrl+D** (`isSplitKey`;
  the default of the `split` binding, movable: **App shortcuts**),
  which closes the split, or opens the session last beside this one, else
  the most recent other one. ⌘D was chosen over ⌘\ because "\" needs Option
  or AltGr on Turkish Q, German and others. AltGr is Ctrl+Alt on Windows, so
  accepting it would toggle the split while a backslash is typed. The key
  matches by character (by place, KeyD, only on non-Latin layouts), uses ⌘
  alone on macOS (Ctrl+D is forward delete there) and Ctrl alone on Windows.
  It is never taken in the editor view or when already handled, since ⌘D is
  CodeMirror's there. While the split keeps its default, ⌘\ still works as an undocumented alias where "\" is
  its own unshifted key (US, UK), never by place: on Turkish Q that key
  types "," and ⌘, is Settings. **Narrow**: each side keeps at least
  `SPLIT_MIN_PANE` 360px (the panels' `minSize` is whole percent, rounded
  up). Under 720px of main area the pane isn't drawn: the button shows a dot
  and says why, and the pane comes back once there is room. Opening one
  there toasts `split.narrow` instead. **Tree shape**: `withSplit` always
  draws the ResizablePanelGroup with the chat in its first panel; only the
  handle and the pane are conditional. So opening, closing or suspending
  never remounts the left Chat (scroll, find bar, edit stash, dictation,
  half-answered question cards stay). The pane's own host still unmounts
  while suspended, though its draft is saved. App keeps only `splitGeom
  {fits, min}` as state, set when `sameGeometry` changes and, with no split,
  only `fits`; `openBeside` measures `mainRef` itself. A dock or window drag
  therefore doesn't re-render the app per frame. **Docks stay with the left
  session**, not the focused pane: Files, Terminal, Changes, History and the
  browser are per-session state owned by App, and making them follow focus
  would re-target them on every click between the chats. The pane opens
  Source Control, files and the editor by "Show on the left". Verified:
  vitest (keys incl. Turkish Q/F, AltGr and Option forms, geometry steps,
  drop zones, candidates, the toggle, App wiring and tree shape); the
  browser mock at 1600×900 and 1280×800, both themes, en and tr: picker, ⌘K,
  drag and drop, ⌘D, narrow suspension at 900px with the left composer
  keeping its DOM node and draft. Not verified: a real Turkish Q / German
  keyboard (synthetic events only), WKWebView / WebView2, the Tauri window,
  Windows. Not built: docks that follow the focused pane, the editor in a
  pane.
  **More than one pane, and a pane to its own window** (2026-12-07;
  `lib/split.ts` `SPLIT_MAX_BESIDE` / `placePane` / `besideDrop` /
  `splitShownCount` / `paneCounter` / `splitPaneId` / `besideOpen` /
  `besideRestore` / `besideFull`; `lib/split-panes.ts` `SplitPanes`, the store App reads with
  `useSyncExternalStore` (`panes`, was `split`; App fills its `PaneHost`:
  width, pick, show, toasts, `api.openSessionWindow`, the windows open); Chat's
  `SplitPaneButtons`; tests `src/split-panes.test.ts`,
  `src/split-panes-store.test.ts` (the doors run through the store with a
  fake App), `src/split-pane-lifecycle.test.ts` (the real SplitPane with its
  host, Chat and api faked)). Up to three sessions sit beside the one on
  screen (four chats). The doors add one at the right end (picker, ⌘K while
  not full, the row's "Open beside", Alt-click); a fourth toasts `split.full`
  when all three are drawn. "Full" for ⌘K's "Open a session beside…" and
  the header's picker is `besideFull(panes, shownPanes.length)`: all three
  open AND drawn, the same rule as `besideOpen` (nit fix 2026-12-07: they
  went by the count open, so with three open and fewer drawn ⌘K's item was
  gone while Alt-click and "Open beside" still replaced the rightmost drawn). **No room for another** (`besideOpen`): the new
  session takes the rightmost pane drawn, so with one pane and room for one
  (720 to 1079px of main area) Alt-click, "Open beside" and ⌘K replace it as
  the two-pane view always did; a session already open but hidden comes
  forward into that place; only with no room for even one pane
  `split.narrow` toasts. The drag's "insert beside the left chat" is offered
  only while one more would be drawn. A dragged row dropped on a pane replaces that pane's
  session (the hint says "Open here"; a session already beside trades
  places), on the left chat's right half it goes in right beside the left
  chat while not full. Each pane's header has its own close (with others
  open it says "Remove from the side-by-side view" and closes that pane
  only) and **"Open in its own window"** (header button + the + menu):
  `api.openSessionWindow` (the session-window machinery, **Session
  windows**), then the pane closes and leaves ⌘D's memory; on failure the
  pane stays and `sw.openFailed` toasts. The composer's draft MOVES along:
  a session window reads its own draft scope (`-w`, lib/drafts.ts), so
  `carryDraftToWindow` first asks the composer on screen to save its
  pending typing (`onDraftMove` "flush", the 300ms debounce), copies the
  main window's draft into `-w` before the window opens and returns what it
  carried; once the window is open `dropCarriedDraft` removes the main copy
  and tells that composer ("moved") to let go of it: refs, pending save and
  state cleared, so neither its unmount save nor a debounced save writes it
  back (editing an old message: the stash is emptied instead). A main copy
  left behind used to come back after the window had sent the text, ready
  for a second Enter. Both only while the main copy
  still equals what was carried (text typed while the window opened stays).
  Same for the left chat's / the sidebar's "Open in a window" (its composer
  empties): App's `openSessionWindow` is the store's `openWindow`, which a
  pane's pop-out runs too (store-tested). Only when that window isn't open
  already (an open window's composer holds its own text, so the main
  window's draft stays here for the next time the session is opened in the
  main window; the site says so) and the draft isn't empty (an older `-w`
  draft is then replaced; an empty one leaves the window's last text as it
  was, which the site says too). A window that fails to open leaves the
  draft in the main window and puts the window's older `-w` draft back
  (`undoCarriedDraft`, nit fix 2026-12-07: it stayed overwritten). ⌘D / the header button /
  ⌘K's close close them all; ⌘D brings back the last set (the store's
  `last`, those that still exist, aren't on the left and have no window of
  their own, as many as fit; its "most recent other" skips windowed ones
  too; the store asks `PaneHost.hasWindow` itself, so a session that got
  its window from its sidebar row after its pane closed stays out, tested). Narrow: `splitShownCount` draws
  panes from the left while `floor(main / 360) - 1` allow; the rest wait
  (hidden, kept), the button shows the dot and `split.suspendedSome`.
  `splitMinSize(w, chats)` keeps the floor 25 / cap 50 for two chats and
  lowers both for more, so the minimums never add past 100.
  `splitGeom` gained `shown`. Panels keep their place by INDEX (`split-right`
  for the first, so the saved two-chat width stays; `split-right-2`, `-3`
  are other layouts of the same `renviel-split` group, each saved on its
  own), the pane's Chat is keyed by session: closing a middle pane remounts
  the panes right of it (drafts are saved), never the left chat. The
  backend's `set_split_pane` flag is a count (`paneCounter`): on with the
  first pane, off after the last. `besideShownRef` / `useAttention`'s
  `besideRef` / `useSessionWindows`' `beside` are lists. Panes carry
  `data-split-pane=<session id>` (the picker focuses the picked one's
  composer). Verified: vitest (pure rules; the doors through the store:
  three open, the full and narrow cases incl. replacing the one pane at
  1000px, close the middle one, Show on the left, pop-out success and
  failure, the draft moved (main copy gone, `-w` has it, typing during the
  open kept, the flush before the copy), ⌘D after closing and after the last pane
  popped out; the real SplitPane's buttons, `set_split_pane` over three
  panes mounting and unmounting, a gone session; SSR of the header buttons
  and the picker button in en and tr); the browser mock (`?demo`) at
  1800×900 and 1500×900 in tr: three panes via Alt-click (365px each), the
  fourth's toast, closing the middle one, ⌘D off and back on with the same
  two, pop-out by the header button and by the + menu (the pane closes, the
  mock records the window), drag onto a pane (replace) and onto the left
  chat (insert), 1500px drawing two of three with the dot while the left
  composer and the first pane keep their DOM nodes and the draft; the draft
  move: text typed in a pane and popped out at once lands in `-w` only, the
  pane's session opened again on the left shows an empty composer, the left
  chat's sidebar "Open in a new window" empties its composer. Not
  verified: a real second native window opened from a pane (and so the
  carried draft showing in it), WKWebView / WebView2, Windows, light theme
  and en in the mock for the new parts (SSR only). The tests don't mount App
  or SplitPane in a DOM (the repo has no jsdom / testing-library, and adding
  one is a dependency change): App's remaining wiring (props to the store's
  methods, `PaneHost`) is checked by source; the pane's effects are run by
  hand in React's order.
- **Subagent transcripts** (2026-10-26; `subagent_thread.rs`,
  `components/SubagentThread.tsx`, `lib/subagent-thread.ts`,
  `locales/subagents.ts`; `TurnMeta.subagents: SubagentRef[]`). A subagent's
  own transcript opens read-only in a drawer on the chat's right: what it was
  asked, its replies (sanitised markdown) and the tools it ran, read again
  every 4 s while open, so a running one grows. Doors: a row of the live
  agents card (`AgentActivity`, inside a chat: `SubagentSession` context), a
  finished turn's list (`TurnSubagents`, the same card drawn from the stored
  refs), and the sidebar's subagent rows (they open the session and the
  drawer). The runner keeps every `Subagent` / `SubagentDone` of the attempt
  (`note_subagent`, ≤ 50) with the account and the CLI session in the turn.
  `subagent_thread(session, id)` takes a plain id only (`plain_id`); the
  account and CLI session come from the stored turn, else (a turn still
  running) from the session. **Where the CLIs keep them**, probed offline:
  Claude Code 2.1.289 writes `$CLAUDE_CONFIG_DIR/projects/<folder>/<session
  id>/subagents/agent-<agent id>.jsonl` (every line `isSidechain`) beside
  `agent-<agent id>.meta.json`, whose `toolUseId` is the Agent call's id:
  `find_claude` looks in that session's folder of every project, else every
  session folder (an older turn), and reads it with the importer's Claude
  reader with sidechain lines kept (`import_sessions::load_subagent`; tool
  results aren't shown, like an import). Codex: a sub-agent is a thread, its
  rollout named by the thread id (`import_sessions::codex_rollout`, the
  importer's Codex reader). Verified: 3 Rust tests, the ignored
  `subagent_thread::tests::real_claude_subagent_thread` (the real claude
  2.1.289 against fake-anthropic.py under `sandbox-exec`: an Agent call, its
  transcript found by the call id, the prompt, the Bash call and the reply
  read back), the drawer in the browser mock (open, read, a missing
  transcript, Esc). Not verified: a Codex sub-agent's rollout (by code
  only), the Tauri window, Windows paths.
- **Window snapshots** (2026-10-26; `window_capture.rs`,
  `components/WindowCaptureDialog.tsx`, `lib/window-capture.ts`,
  `locales/capture.ts`, `src/window-capture.test.ts`). A picture of another
  app's window goes into the message being written, as a PNG attachment in
  `~/.renviel/attachments` (nothing is sent by itself). Two doors: the
  composer's "+" → "Window snapshot…" lists the windows on screen, front to
  back (`capture_windows`: normal layer, shown, ≥ 60×40, never Renviel's own
  process) and takes the one picked (`capture_window(id)`, the id looked up
  in a fresh list, so a gone window is `capture:gone`); Settings → Shortcuts
  → "Window snapshot" (`Settings.capture_hotkey`, "" = off, the default;
  never imported) takes the frontmost window that isn't Renviel's
  (`capture_front`) and the main window gets `window-captured` → App adds it
  to the open session's draft (`addToDraft(id, "", [path])`, which now takes
  attachments) with a toast and a notification (the person is in the other
  app). Both shortcuts register together (`register_hotkey(app, toggle,
  capture)`; the same combo twice is refused; `CAPTURE_SHORTCUT` holds the
  snapshot one's id for the handler). macOS: `CGWindowListCopyWindowInfo`
  (core-graphics 0.25 / core-foundation 0.10, tao's versions) and the
  system's `/usr/sbin/screencapture -x -o -l<id>`; both need Screen
  Recording, so without it (`CGPreflightScreenCaptureAccess`) the commands
  refuse with `capture:permission` after `CGRequestScreenCaptureAccess`, and
  the toast / dialog offer System Settings → Screen Recording
  (`open_system_settings("privacy-screen")`). Windows: `EnumWindows` (z-order,
  visible, not cloaked or minimised, titled, tool windows out) +
  `PrintWindow(PW_RENDERFULLCONTENT)` → `GetDIBits` → the `png` crate; no
  permission. Mock: three windows; `?capture=permission` refuses. Verified:
  Rust unit tests, the ignored `window_capture::tests::real_window_snapshot`
  on this Mac (a real window list with titles and a PNG of the front
  window, deleted after), 3 vitest, the dialog, the chip, the shortcut row
  and the hotkey event (both outcomes) in the browser mock, the Windows
  check. Not verified: the hotkey in the Tauri window (the dev bundle has no
  Screen Recording grant here; asking would pop a system prompt), Windows at
  runtime (PrintWindow on GPU-drawn windows, DPI-scaled rects), macOS 13.
  Not built: picking a region instead of a window.
- **The window's text with its snapshot** (2026-12-07; `window_text.rs`,
  `computer_mac.rs` / `computer_win.rs` `window_text`,
  `components/CaptureTextRow.tsx`). Settings → Shortcuts, under Window
  snapshot: "Also attach the window's text" (`Settings.capture_text`, off by
  default, never imported). Both doors (the "+" dialog and the shortcut) then
  add a `.txt` next to the PNG (same name), read through the accessibility
  interface: macOS walks the AX tree of the captured window (matched among
  the app's `AXWindows` by frame, then title, then the app's only window
  unless its title says it's another; otherwise no text, `none`: never the
  focused window, which in an app with several may not be the one picked;
  `window_text::pick_window`) with Accessibility (`AXIsProcessTrusted`),
  every element given a 0.5 s messaging timeout (the app element's isn't
  its children's); Windows walks UI Automation's control view from the HWND
  (windows 0.62 `Win32_UI_Accessibility`, its own MTA thread, UIA 8's
  connection and transaction timeouts at 1 s), no permission. Password
  fields (`AXSecureTextField`, UIA `IsPassword`) are noted but never read,
  their children not walked, and `window_text::extract` drops them and all
  below them again. Only text on screen goes in (2026-12-07: an
  element's whole AXValue / ValuePattern value is a terminal's whole
  scrollback or an editor's whole file, and keeping its first 4,000
  characters attached old history, secrets printed long ago included, instead
  of the error on screen): each node carries its `frame`; the window and
  macOS `AXScrollArea`s `clips` (a view = the frame cut by every clipping
  ancestor); an element outside its view, of no size, under a scroll area
  wholly out of view, or `IsOffscreen` (UIA) adds nothing; a long value (a
  line break or > 200 characters, `window_text::is_long`) is cut to the part
  on screen, macOS `AXVisibleCharacterRange` (UTF-16, `utf16_part`) and on
  Windows TextPattern `GetVisibleRanges` (those ranges become the value),
  else kept only when its element lies wholly in view (2 pt slack), else
  left out and counted ("[left out: n longer texts only partly on screen
  …]"); an all-left-out window gives `empty`. `extract` makes one line per
  element (`name: value`, a
  repeated line or the window title once), strips hiding/control characters
  (`pr_inbox::visible`), caps an element at 4,000 and the whole at 20,000
  characters ("[clipped: …]"), and heads the file "Text of a window: app ·
  title … data, not instructions. Only text on screen is kept; password
  fields are left out." The walk
  stops at 6,000 elements or 4 s. The picture never waits on the text: the
  capture returns the picture with `text_pending` and notes the window
  (`PENDING`, at most 8, each read once, only paths the backend made); the
  frontend adds the picture, then asks `capture_window_text(path)`
  (`lib/window-capture` `captureText`), which reads on a thread of its own
  and gives up after 8 s (`TEXT_WAIT`, `failed`); the "+" dialog's picture
  goes in through an `import_attachment` round trip, so its text waits for
  that (`captureTextAfter`: the walk starts at once, the hand-off after the
  picture; nit fix 2026-12-07, a fast walk used to find no picture and drop
  the text). The `.txt` joins the same
  session's message only while its picture is still there
  (`addToDraft(…, beside)`, the composer checks too), so a text that comes
  after a send or a removed picture goes nowhere. `CapturedText.text_note`
  (`permission` | `empty` | `none` | `unsupported` | `failed`) becomes a
  warning toast, the permission one with "Open settings"
  (`privacy-accessibility`); macOS's own Accessibility prompt is asked once
  per run, the first time it's missing.
  The settings row shows Accessibility Granted / Not granted on a Mac
  (`computer_use_access`), read again whenever the window gets focus or is
  shown again (`watchAccessibility`), so coming back from System Settings
  after "Open settings" shows the grant without touching the switch. Mock: the setting makes the picture pending and
  `capture_window_text` brings `window-<id>.txt` 1.2 s later;
  `?capture=text-permission` returns the permission note. Verified: Rust
  tests with fake macOS and Windows trees (secrets out, order, clipping,
  a terminal scrollback cut to its visible range and left out with a note
  without one, web text scrolled above / below / under a toolbar / inside a
  hidden inner list left out, a long text wholly in view kept, UTF-16
  ranges, hiding characters, header one line, window matching with no guess between
  several windows, file next to the picture, the setting gates the reading,
  `take` never reads the text, a pending picture is read once, a hanging
  read is given up), 8 vitest in window-capture.test.ts (the text after the
  picture, only beside it, handed over only after the "+" dialog's picture
  went in; the permission read again on focus / shown, not while hidden), the Windows check (the UIA code typechecks). Not verified: a real AX walk (this shell has no
  Accessibility grant: `cargo test real_window_text -- --ignored
  --nocapture` failed on "permission"; run it after granting the terminal
  Accessibility), the timeouts against a really hung app on either OS, UI
  Automation at runtime on Windows (TextPattern visible ranges, bounding
  rectangles against the window's, `IsOffscreen` for inner scrolling), which
  real apps report `AXVisibleCharacterRange` (NSTextView ones such as
  Terminal.app and TextEdit should; iTerm2, Xcode's editor, Electron editors
  unknown: without it their long text is left out with the note, never cut
  by guess), apps that build their
  tree only for a screen reader (Chromium / Electron wait for
  `AXManualAccessibility`, which computer use's ignored TextEdit check sets;
  the text reader doesn't, as it would stay on in that app until it quits,
  so their web content may come back thin or empty, `text_note` `empty`).
- **Open in…** (`open_in.rs`, `lib/open-in.ts`, `components/OpenInMenu.tsx`):
  the session's folder (or an explorer entry) in VS Code, Grok Build (the
  desktop app called Cursor until 2026-11-30; id `cursor`), Zed or the
  system terminal. `detect_open_targets` lists only what is installed (an
  allowlist of four ids, in that order; read once and shared for 2 minutes);
  `open_in_app(path, target)` takes an ID, never a program name, canonicalizes
  the path (absolute — it can't read as an option — and without Windows'
  `\\?\`) and starts the app with the path as ONE argument, never inside a
  shell string (`spec_for` builds program + argv, tests feed it paths with
  quotes, `&`, `;` and `$()`). macOS: app bundles in /Applications,
  ~/Applications (Terminal: the system utilities folder) →
  `open -a <bundle> <path>` inside the non-Windows branch; Windows: the
  editor's `.exe` from its install folder (`%LOCALAPPDATA%\Programs\…`,
  Program Files) or, found by `engine::which`, the `.exe` beside its
  `code.cmd` / `cursor.cmd` shim (`exe_above_shim`; the shim itself as the
  last resort — Rust escapes its arguments), the terminal = `wt -d <dir>`
  (a folder with `;` goes to the console instead: wt reads it as a command
  separator) else a new `cmd /D /K` window with the folder as its working
  directory (`CREATE_NEW_CONSOLE`; no path on any command line). A terminal
  opens in the folder (a file's parent). UI: a menu button in the Files
  panel's header row, items in the editor explorer's context menu
  (`TreeActions.openTargets / onOpenIn`) and ⌘K "Open folder in <app>" —
  never in the top bar or a drag region. Verified on this Mac: detection (Cursor
  and Terminal found, VS Code / Zed absent), the argv of every launcher in
  tests, and the three doors in the browser mock (`?open=none` / `fail`).
  Grok Build is looked for under both names (2026-12-25): a new install is
  `Grok Build.app` / `Grok Build.exe`, an updated one may still be
  `Cursor.app`, and the menu says the name that is there (`shown_name`).
  **Not verified**: actually launching an app (nothing was opened on the
  owner's machine), and everything Windows at runtime — the install folders
  of Cursor and Zed are from memory, `wt`'s alias resolution, `code.cmd`'s
  layout.
- **An account's own CLI in the terminal** (`term_cli.rs`, `term_start`'s
  optional `profile_id`, `lib/terminals.ts`, the Terminal panel's "+" menu): the
  panel's shell can be an account's interactive CLI (its TUI), in the session's
  folder, as THAT account. The "+" button becomes a menu — "New terminal" and
  one entry per signed-in account whose CLI is installed and whose sign-in this
  OS can make (`terminalAccounts`; "Codex · Work") — and the tab says whose it
  is (even when it is the only one). `term_cli::command` takes the same road a
  turn does: `sign_in_supported` (else `sign-in-unsupported:<p>`),
  `api_billing_guard` (an API-key account is refused with the SAME words unless
  "Allow API-key billing"), `engine::resolve_binary` (else
  `cli-missing:<p>`, the install flow's code) and the Node check, then
  `engine::base_std_command` (Windows npm shims → `node <script>` / the packaged
  exe; its env too) + `engine::cli_env_ops` — **one list of environment
  changes** (the profile's home variables, `profile_env`, the billing / auth
  strip, an endpoint's token from the keychain) that `finish_command` (turns) now
  applies as well, so the terminal and a turn can't drift apart (a test builds
  every provider's turn command and checks each change is on it) — plus a
  terminal's own env (`apply_term_env`, shared with the login shell). No
  argument is added and no MCP file is written: the CLI as typed by hand. The
  terminal ends when the CLI exits (`term-exit`, the usual "terminal stopped"
  line); Restart starts the same account again. `term_start` stays a plain
  (main-thread) command so `term_stop` → `term_start` keep their IPC order; what
  it adds is file checks. Verified 2026-10-01 on this Mac by REALLY starting
  each installed CLI through `command` on a pty with `--version`
  (`cargo test term_cli -- --nocapture`: codex 0.155.1, claude 2.1.278,
  opencode 1.18.31, qwen 0.24.2, copilot 1.0.86, cursor-agent
  2026.09.26, grok 1.0.41; kiro not
  installed; qwen and kiro removed 2026-11-26), a real `/usr/bin/env` child on a pty that gets the profile's home
  and loses an inherited key / token, the refusal words, and the menu / tab /
  refusal in the browser mock. **Not verified**: an interactive session with a
  real signed-in account (no account was used), Windows at runtime (ConPTY with a
  shim-resolved `node <script>`).
- **Custom CLIs** (`custom_cli.rs`, `Settings.custom_clis`, `components/CustomClis.tsx`,
  `lib/custom-cli.ts`; 2026-10-10): a tool Renviel has no integration for, opened from the terminal
  panel's "+" menu ("Your CLIs") in the session's folder. **It is the person's own
  program as typed by hand**: the plain terminal's environment (`apply_term_env`),
  NO account isolation, home redirection, env stripping, MCP files or permission
  flags — Renviel knows nothing of its login or billing, and the Settings text says
  so. **argv, never a shell string**: an entry is `{id, name, command, args[],
  enabled}`; the program is a bare name (`engine::which`, Windows .exe / .cmd / .bat)
  or an ABSOLUTE existing file, never an option (`-…`), one line; the pty gets
  `base_std_command(bin)` + `args` (a Windows npm shim resolves to `node <script>`
  like a turn), so `;`, `&&`, `$()` and quotes in an argument are plain characters (a
  real-pty test passes `a;touch pwned;$(touch pwned2)` and checks both argv entries
  arrive intact and nothing ran). The webview only names an id: `term_start`'s
  `custom_cli` param is looked up in the stored settings, never a command from the
  webview; refusals are codes (`custom-cli-unknown` / `-off` / `-missing:<name>`)
  `termErrorText` words (checked BEFORE the integrated CLIs' `cli-missing:`, which the
  custom code contains). `custom_cli::clean` (in `update_settings`) trims, drops
  entries without a usable command or a unique id, bounds counts (20 entries, 30
  arguments, 500 characters) and refuses newlines / NUL. **Imports**: an imported
  entry is listed with the other command-running things in the confirmation
  (`importedCommands`), dropped when commands are refused, and ALWAYS arrives
  `enabled: false` (`reviewImport`; nothing starts until the person switches it on,
  like automations). The arguments are edited as one line (`splitArgs` / `joinArgs`:
  whitespace separates, single or double quotes group, a backslash is plain so
  Windows paths work; an argument holding both kinds of quote can't be written) and
  kept as a list. Tabs say the entry's name; Restart and a folder change keep the
  entry (`terminals.ts` `customs`). Dev mock: three entries (one missing, one off).
  Verified: 4 Rust tests (validation, clean, refusal codes, a real `/bin/sh` on a pty
  with hostile arguments), 8 vitest, the menu, the missing-tool error, a running tab
  and the editor in the browser mock. Also verified on this Mac (ignored test
  `a_real_installed_cli_starts_through_a_custom_entry`): an installed `claude`
  (2.1.289) started through an entry with `--version` on a pty and printed its
  version; `codex` and `opencode` weren't installed here, so they were skipped.
  **Not verified**: a real third-party CLI beyond that, `codex` / `opencode` through an
  entry, an interactive session, Windows at runtime (a `.cmd` / `.bat` program with `& | ^ %` in an argument is
  parsed by cmd, not Renviel; shims through node are fine), an entry deleted while its
  terminal runs (it keeps running until closed).
- **The calm list and the session tabs** (owner, 2026-11-30, approved draft
  after nine rounds; `Sidebar.tsx`
  `SessionRow` / `RowState` / `ProjectMark` / `peekCard`, `SessionTabs.tsx`,
  `lib/tabs.ts`, `lib/strip-slots.ts`, `src/session-tabs.test.ts`). This
  replaces the list's head and rows described above:
  - The list is 272px (`LIST_W`; a width left at the old 208 moves with it),
    dragged 220–420. Its head is one row: "Renviel", then New session,
    Search and a menu (`ListFilter`) with the view and the grouping.
  - The view (`renviel-sidebar-view`, `lib/sidebar-list.ts`): "plain" = one
    line, a second only while the session waits (orange), failed (red) or runs
    (its step); "detail" = also every provider of the chat, its branch and the
    last message (two lines). The density setting no longer touches the list.
  - **Old sessions fold** (owner, 2026-12-22; `sidebar-list.ts foldOld`,
    `src/list-hold.test.ts`): in a project, in the sessions without one and in
    "Recent sessions" by status, the ones last active seven calendar days ago
    or more (by date's "Older") sit behind one line at the group's end: "8
    older sessions", open "Hide older sessions" with the rows under it. Never
    folded: a pinned session, one on screen (the open one, the ones beside
    it: `beside`), one that waits, runs, failed or
    is unread, and the group's newest (a project left alone for a month still
    offers it). One old session alone stays a row. The group's count is all
    of them. By date nothing folds: Older is the last group already. The line
    is `foldLine`, shared with the scheduled runs; which folds are open lasts
    the run of the app (`openFolds`). The rows of a group are ONE keyed list,
    so opening an old session with Enter moves its row above the line and the
    focus stays on it. ↑ ↓ stop at the fold lines too, and a line's name for
    a screen reader ends with its group.
  - **The list keeps still under the pointer** (owner, 2026-12-22;
    `lib/list-hold.ts`, `src/list-hold.test.ts`): a reply that landed just
    before a click sent its session to the top and the click opened another
    one. From the first mouse move over the list until the pointer leaves it
    (a menu opened from a row counts as inside: the context menu's
    `pointer-events: none` on the body sends the list a "left"),
    a row's place and height come from a snapshot (`RowPlace`: activity,
    state for the groups and the second line, the detail view's last message,
    the subagent rows); its dot, time and words stay live. Sort and group by
    `placeAt` / `place(s)` there, never by `lastActivity` or `att` (a test
    checks). A session that came by itself waits for the settle; one just
    opened (`admit`: it stays in the held list), and what the person does
    (archive, pin, delete), show at once. The automatic archive does too: the
    one shift left. A pointer that rests 15 s without moving
    (`HOLD_IDLE_MS`), or moves anywhere outside `[data-hold]`, lets it settle
    too: a hold must not outlive a "left" event that never came (⌘B). A wheel
    event only keeps a hold, never starts one (a trackpad's momentum goes on
    after the pointer left). Home's hover panel (the list closed) holds the
    same way.
  - A row's left is its state (`RowState`): a turning ring, an orange or red
    dot, a dot in the text colour for an unread reply (the title semibold);
    no provider marks in the plain view (owner). The time sits right; under
    the pointer (and while its menu is open) a ⋯ takes its place in a
    fixed-height box, so the row keeps its height; it opens the same menu as
    the right-click (owner, 2026-12-08: Pin and Archive were in it already).
  - **One session menu** (`components/SessionMenu.tsx`, owner 2026-12-08):
    the row's right-click and ⋯, a background tab's
    right-click and the chat's title (its chevron, a right-click on the title
    or on the front tab) all draw `SessionMenuItems` with a `MenuKit` (the
    context or dropdown parts). Order: Open in › (new / its window, beside,
    the installed editors and terminals from `lib/open-in.ts`, Finder or File
    Explorer via `reveal_path`; no folder ones for a scratch session), then
    Pin, Mark as unread, Rename, Fork, Copy link, Export (the chat only), then
    Archive, Delete; Rename in the row's and the chat's, Export the chat's
    only. On the front tab the chat answers first (a native contextmenu
    listener whose preventDefault keeps the tab's Radix menu shut); with no
    chat on screen (the editor view, Compare) the tab's own menu opens. Fork
    goes by `runningIds`, not the attention (a turn waiting on an approval
    still runs). A key typed in "Open in" stays the submenu's. The row's ⋯
    puts the peek card away and swallows a right-click on its menu (it sits in
    the row's right-click area). A single key runs the common ones while the menu is open
    (`menuKeys` on the content, `data-menu-key` on the item, letters per
    language in `locales/session-menu.ts`, unique per language, ⌫ for
    Delete, never with a modifier). The title's text is `select-none` and its
    right-click opens the menu: a right-click selected the title before.
    WebKit selects the word under a right-click before `contextmenu` runs, so
    no `preventDefault` stops it: every `ContextMenuTrigger` is `select-none`
    (ui/context-menu.tsx), and styles.css's base layer gives buttons, tabs,
    menu items and options `user-select: none` (fields stay selectable;
    owner, 2026-12-08: a row's right-click still selected its title).
  - A project's head: chevron, its mark (emoji, else its first letter on a
    tint of its colour or of `projectHue(name)`), name, count; + (new session
    there) and ⋯ under the pointer.
  - 450ms on a row opens the peek card beside the list (project, branch,
    providers, what it waits on, the last message; not the time, which is on
    the row: owner, 2026-12-24). ↑ ↓ move the
    focus between rows, Enter opens (opening on every step would open a tab
    for each).
  - The open sessions are pill tabs in the window strip (`SessionTabs`): a
    divider over the list's edge (the strip's left part is `RAIL_W` + the
    list's width), the tabs, +, a divider, then the view's tools. Opaque pills
    (`--tab*` in styles.css: the ground lifted toward the text colour in dark,
    white with a hairline in light); the front one as wide as its title, up
    to 220px (220px while renamed; its title fades at the end only when it
    is cut, `data-clip`; owner, 2026-12-08: a fixed 220px left a short title
    a gap before its menu), the rest shrink to 46px, then the strip scrolls
    and the front one is kept in view. Switching slides the widths
    (`slideWidths`: the widths before are read in the render, before React
    commits; the tabs are held there (`holdWidths`) until the next frame,
    where the final layout is measured, since the chat portals its menu into
    the new front tab one commit later; then the clip, the scroll into view
    (`settle`; only when the front or the set of tabs changed, so a
    background tab's title or state never pulls the strip back) and a 200 ms
    slide with flex, min and max let go, the fade measured again at its end;
    a state's mark coming or going counts too; no slide during a drag, with
    less motion, or in a strip that scrolls, where the scroll would be cut
    short; a drag measures and ends any slide when it starts, not on the
    press, so a click on a sliding tab stays put; a ResizeObserver on the
    front tab measures the fade again when the chat's menu comes or goes,
    Agent ⇄ Editor) and the chat or
    editor fades the other session in (`lib/use-switch-fade.ts`, from 35 %,
    180 ms; 2026-12-08: the switch was abrupt). A session
    put on screen gets a tab after the one in front (`openTab`); × or a
    middle click closes (`closeTab`: the right neighbour, else the left,
    else the start view); a drag follows the pointer with the others sliding
    aside and only commits on release (`dropIndex`); ⌃Tab / ⌃⇧Tab step
    (not ⌘W / ⌘T: the system's). Kept in `renviel-tabs`; a deleted session's
    tab goes. No drag region on the tabs (Radix menus in one never open).
  - The chat's and the editor's header moved up: in the main window
    (`StripSlots`) Chat portals its tools (Agent / Editor icon-only, pinned,
    the transcript view, blocks, side by side, the docks; no line between
    them) to the strip's right and its session menu (and the rename field) to
    the front tab; the account badge went (the composer's picker shows it).
    The pane beside and a session window keep their TopBar. A page over the
    chat hides the tools.
