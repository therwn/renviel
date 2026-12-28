# Sessions: switching, handoff, rewind, forks, windows

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **Continue a terminal session** (`import_sessions.rs`; the New session
  dialog's "Or continue a terminal session…" link and ⌘K → "Continue a
  terminal session…" open `ImportSessionsDialog`; commands
  `list_terminal_sessions` / `import_terminal_session`). The CLIs keep every
  conversation as a JSONL transcript in THEIR home, and an isolated profile
  sees none of the person's own: Claude `~/.claude/projects/<folder>/<id>.jsonl`,
  Codex `~/.codex/sessions/Y/M/D/rollout-…-<id>.jsonl`. The importer lists the
  newest 300 of the real homes (read only: only the first 256 KB and the last
  48 KB of a file are read for the title and folder, `ai-title` or the first
  real request; the real homes of the person hold transcripts of 400–650 MB, so
  a load STREAMS line by line, skips lines over 4 MB and tool-result lines over
  8 KB unparsed, keeps the newest 1500 rows and says how many were dropped) and
  turns one into a Renviel session: the person's requests, the agent's replies
  and the tool rows (Claude lines have the very shape of stream-json, so
  `engine::parse_event` reads them; Codex `response_item` messages,
  `function_call` / `local_shell_call` / `custom_tool_call` rows — its
  environment / AGENTS.md / plugin pseudo user messages are skipped), agent rows
  labelled "Terminal". Which account continues it: the same provider's (default)
  resumes the CLI's OWN session — a copy of the transcript is installed in that
  account's home (`install_for_resume`; the original is never touched) and
  `cli_session_id` is set — any other account carries on from a handoff note
  (`handoff::import_seed` as `seed_context`, exactly like a fork), so a
  terminal session can move to ANY provider. Claude, probed on 2.1.278 with a
  fake server: copying only the `.jsonl` to `$CLAUDE_CONFIG_DIR/projects/<slug>/`
  is enough for `--resume <id>` (the request carries the whole earlier
  conversation; nothing else is needed, `.claude.json` is created on the
  fly). `<slug>` = the real path with every non-ASCII-alphanumeric UTF-16 unit
  replaced by `-` (cut at 200 characters + `-` + the base-36 absolute value of
  the Java-style 31-hash when longer; the CLI also NFC-normalises — which
  doesn't matter: when the computed folder doesn't hold the id it scans every
  project folder for a unique `<id>.jsonl`, and a different cwd just works
  too, with an "Environment update" note to the model). Codex, probed on
  0.155.1 / 0.157.1: ONE file in the account's CODEX_HOME is enough —
  `sessions/<any depth>/rollout-<valid YYYY-MM-DDThh-mm-ss>-<thread uuid>.jsonl`
  (the install keeps the original's dated folders; an invalid name, or one
  outside `sessions/`, gives `no rollout found`); `exec resume <id>` and
  app-server `thread/resume` both send the whole earlier history, another cwd
  works, no state DB / auth / config is needed. A rollout's `session_meta` and
  `response_item` lines are what is read back; newer ones tag each message
  block (`kinds`: `user.text` = what the person typed, `agents_md.*`,
  `environments.*`, `plugins.*`, `skills.*` = the CLI's own, skipped; older
  ones are told apart by their first words). Caveat: a transcript's earlier
  reasoning (Codex: encrypted) belongs to the account that wrote it, and whether
  a real backend accepts it for ANOTHER account was not established, so the
  dialog has "Resume the CLI's own session when the account is of the same
  provider" (off = a handoff note instead). Claude Code refuses to resume
  another sign-in's conversation (2.1.341 on, rolling out), so an imported one
  is resumed as the CLI's own copy (`fork_pending` → `--fork-session`), and an
  API-key or endpoint account gets the note. A session refused later (the
  account signed in again as someone else) goes on the same way with the next
  message (`engine::claude_other_sign_in`, `main::go_on_in_a_copy`); never
  `--allow-account-switch` or an env switch. Not seen with real accounts.
  Verified offline on the real
  binaries: `import_sessions::tests::real_claude_resumes_an_installed_transcript`
  (fake-anthropic.py) and `real_codex_resumes_an_installed_rollout`
  (`python3 src-tauri/scripts/fake-responses.py 18931 - <log>`, which now logs
  each thread's user messages) — both: a turn in one home, the transcript
  installed in another account's home, `--resume` / `exec resume` there, the
  earlier conversation is in the request. Already imported
  transcripts are remembered in `~/.renviel/imports.json` (and any session
  whose own CLI thread it is) and shown as Open / Imported; ids only are
  looked up, never a caller's path. Not imported: OpenCode
  history (other storage), a session's subagent (sidechain) traffic, tool
  results, thinking, images.
- **A project's terminal chats** (2026-12-22, with the tour's projects step;
  `lib/projects.ts`, `lib/use-terminal-chats.ts`, `TerminalRows.tsx`,
  `src/projects.test.ts`). `settings.projects[dir].listed` (ms: when the
  folder was last worked in as it was added) puts a folder in the session
  list on the person's word: it shows under Projects with no session yet, is
  offered by the start view (`recentFolders`), and its chats from the
  terminal are listed under its sessions: the newest three of the last week,
  the rest behind one line (`terminalRows`). Set by the tour and by the
  project's menu ("Show terminal chats" / "Hide terminal chats"; "Remove from
  the list" when it has no session, with Undo in the toast).
  `withFolderAccount` / `withProjectMeta` keep it. **Backend**
  `terminal_projects` = the transcripts of the last 30 days (`list(provider,
  since)`) that aren't sessions here, gathered by the folder they ran in
  (`import_sessions::by_folder`): only folders that are still there, never
  the home folder, a temp folder or one under `.claude`, `.codex` or
  `.renviel`; the folder is only looked up by name, nothing in it is opened,
  so macOS doesn't ask about Desktop or Documents. A transcript is read again
  only when its time or size changed (`described`): 28 chats take 0.2 s, then
  9 ms. The webview asks only while a folder is listed: at first, when the
  number of sessions changes, and when the window comes back (once a minute
  at most). Listing copies nothing. A click = App `openTerminalChat`:
  `import_terminal_session` with `chatAccount`: the folder's default account
  when it is of the chat's own provider (its CLI resumes it), else the first
  signed-in one that is, else the folder's default or the first account, from
  a note; the row's tooltip names it, and with none the Add account dialog
  opens. One chat comes in once: its row goes at the click and stays away
  while the rows are held under the pointer (`chatRows`, `stillTaken`), and
  the command answers with the session it already is. By status and by date
  they don't show. "Show terminal chats" on a folder without any says so and
  lists nothing. A folder is ONE project however its path is written
  (`byFolder` over `dirKey`: Windows' `c:\x` and `C:\X`), by the spelling its
  settings entry has. Of the projects with no session, all but the five last
  worked in wait behind one line at the end (`quietProjects`).
- **Switching** resets `cli_session_id` and routes the next message through the
  new profile, any time. Picking a target (account menu, `/switch`, ⌘K;
  profiles with an `account_hint` only) = `App.requestSwitch`: refused
  mid-turn (`app.switch.busy` — the note comes from persisted state),
  renders the note and runs `switch_provider` AT ONCE (header, account
  menu, model list follow immediately — a deferred switch left the old
  account and its models on screen until the next send). Picking again
  before anything was sent replaces the owed divider
  (`handoff::replace_owed_switch`: one A→C divider, its `from` kept);
  picking the account it came from restores that account's session from
  the divider's `undo` JSON (profile, cli_session_id, model, effort,
  last_model, seed_context, fork_pending) — the owed banner's Cancel does
  exactly that (`owedHandoff().undoTo`). Every send path (composer,
  edit/retry, queue incl. background sessions) goes through `App.sendTo`,
  which prepends the owed note silently (`send_message`'s `display_text`
  keeps it out of the transcript); a `PendingSwitch` in memory (re-rendered
  when `transcriptStamp` changed) is still honoured there. After the switch the owed
  note lives in the transcript, not in memory: `owedHandoff` /
  `handoff::owed_switch` = a `system/switch` divider with the note in
  `detail` ending the transcript (trailing `agent/second` ignored) with
  non-empty `session.handoffs` (not a fork's copy) — survives failed sends,
  restarts, profile removal. `truncate_session` (`handoff::truncate`)
  re-records a cut switch at the cut (owed, fresh note) or re-renders a
  fork's `seed_context`; `undo_turn` → `refresh_owed`.
  `switch_provider(…, keep?)` clears `model`/`effort`/`last_model` on a
  provider change (a codex model id must not reach claude), `fork_pending`,
  and `seed_context` when it records a note, and pushes the divider (JSON
  from/to provider+label+model, `detail` = note) → `SwitchDivider` with a
  "show handoff note" toggle.
- **Rewind, plan sessions, carrying a fork back** (2026-11-14; `rewind.rs`,
  `merge_back.rs`, `handoff::plan_seed`, `components/RewindDialog.tsx`,
  `lib/rewind.ts`, `locales/rewind.ts`, `dev/mock-rewind.ts`,
  `src/rewind.test.ts`). **Rewind** (a request's menu "Rewind to here…",
  History's row action, `/rewind`) goes back to before a request (a user
  message that started a turn; a steered one is none: see Steering a Codex
  turn), with "Code and conversation", "Code only" or "Conversation only".
  Code, per folder (the session's own, then each extra folder): the later
  turns that weren't undone and ran there. Each turn's own `pre..post` diff
  names the files it touched, and the span `first.pre..last.post` is narrowed
  to those files, so a file only the person edited between turns stays. Every
  folder is verified (`checkpoint::verify_restore` on the first `pre`, plus reading each diff) before any
  file is touched. The dialog warns per folder about files edited after the
  last turn (`changed_since(last post)`) AND about files a rewound turn
  touched that also changed BETWEEN two rewound turns (`rewind::Folder.between`:
  each gap's `diff_files(part.post, next.pre)`, e.g. a hand edit or another
  session's agent in the same folder): the restore still puts them back to the
  first turn's `pre` (a person-made file a later turn changed is deleted), and
  the dialog says so; a file no turn touched stays. Extra folders are restored
  first and the session's own last (`checkpoint::revert`). Turns that ran in
  another folder, or that have no checkpoint, are counted and left alone.
  Code-only marks the turns (and their extra parts) `reverted`, adds
  `multi_folder::note_with` through `add_pending_note` and refreshes an owed
  handoff note. Conversation = `main::truncate_in` (`truncate_session`'s body:
  `handoff::truncate`, `retry_seed`). **A Claude session keeps its own CLI
  session** (2026-11-26, `claude_rewind.rs`): the cut sets
  `Session.cli_rewind` (the cut requests' texts newest first + `retry_seed` as
  the fallback) instead of dropping `cli_session_id`; `run_turn` first runs
  `claude -p --resume <id> --input-format stream-json` (with
  `--setting-sources user --strict-mcp-config`: no project hooks or MCP
  servers in that process, 2026-12-02) with `initialize` and
  one `rewind_conversation` per cut request, newest first (Claude rewinds only
  the live chain's LAST request: an earlier target is `stale_target`), after
  checking those requests in the session file's live chain (`last-prompt`
  `leafUuid` → `parentUuid`) hold the cut texts. Any doubt (a `/command`, a
  switch or compaction in the cut, another provider's row, an unread file, a
  refused rewind) = the old fresh session with the note. ~0.2 s, no model
  request (probed on 2.1.332; `claude_rewind::tests::real_claude_cuts_its_own_session`).
  **A Codex session keeps its own thread** (2026-12-07, `codex_rewind.rs`):
  the same plan (`claude_rewind::plan` takes Codex too; `CliRewind.provider`
  names the CLI, none = Claude, and `run_turn` makes a plan only on the CLI it
  was made for; a message steered into a turn is part of that turn, not a
  request). `run_turn` runs a short `codex app-server` as the account
  (`-c features.hooks=false`, the endpoint's `-c` provider, every configured
  MCP server `enabled=false` via `codex_mcp_off_args`: a resume starts them
  otherwise, probed) with `initialize`, `thread/resume` (`excludeTurns`; a
  revert on an unloaded thread answers `thread not found`),
  `thread/turns/list` (desc, summary, cut + 1), checks the newest turns'
  first `userMessage` hold the cut texts newest first with a turn left
  before them (`codex_rewind::before_turn`), then ONE `thread/revert`
  `{threadId, beforeTurnId: the oldest cut turn}`. ~0.1 s, no model request,
  works on threads `codex exec` began too; any error (a codex without the
  method, a mismatch, no exit within 20 s) = the fresh thread with the note.
  Verified on codex-cli 0.174.0 offline:
  `codex_rewind::tests::real_codex_reverts_its_own_thread` (fake-responses.py:
  after the revert the next request carries ALPHA + DELTA, not BETA/GAMMA; a
  wrong cut is refused; the account's MCP server never started). **A revert
  moves the rollout file**: Codex keeps the cut in its own database
  (`thread_history_*.sqlite`) and writes every later turn of the thread to a
  NEW file, `rollout-<time>-<thread>_<segment>.jsonl` (one per revert; the old
  files stay as they were). So `engine::read_rollout_usage` finds a Codex
  thread's file by `is_codex_rollout_of` (`-<id>.jsonl` or `-<id>_<seg>.jsonl`,
  newest name first) and looks again when the remembered file wasn't written
  since the turn began (`find_codex_rollout`); the real test also reads the
  post-revert turn's model from the new file. The importer lists a reverted
  thread once under its own id (`import_sessions::codex_name`; a segment is no
  thread, its newest segment dates the entry) from its first file, so the
  imported transcript is the history BEFORE the revert, and it never
  installs a copy of that file to resume natively (the copy would resume the
  uncut thread without its later turns): it carries on from the note. Two
  cuts before a turn add on newest first (`before.expect` then the new cut;
  `handoff::truncate`, both CLIs). Not
  verified: the Tauri window, a real account, Windows at runtime, whether a
  user-level Codex hook would run on resume (none fired in the probe, with or
  without the switch). The cut request and its attachments come
  back and the dialog `addToDraft`s them. Nothing is sent. `rewind_session`
  holds `main::claim_in` (`claim_session` over the two maps) the whole time, so
  it is refused mid-turn. `seen` = the message count the dialog showed: a
  session that moved on is refused (`rewind:changed`). A half-failed code
  rewind flags what went back and doesn't cut the conversation. Every other
  provider (and Claude / Codex when their cut fails) continues from
  `retry_seed` in a fresh CLI session. **Implement in a new
  session** (the plan card, stored plans only): `seed_session_from(session,
  "plan", index)` builds a `new_session` on the same account and folder
  (model, effort, web search, extra dirs and worktree kept), titled "Plan:
  <title>", with `handoff::plan_seed` as `seed_context`. That seed holds the
  task, the latest request before the plan, the numbered items with their
  state (40 × 300 chars) and the reply of the plan's turn. Chat saves the draft
  "Implement the plan above." before App's `onSeedSession` shows the session.
  "Save plan…" writes a Markdown checklist (`planMarkdown`) through
  `pickSavePath` + `writeFile`. **Carry back to the original…** (a fork's
  banner): `merge_back_note(fork)` skips the prefix the fork still shares with
  its source (role, kind, ts, text) and renders the rest: requests, replies,
  files, commands and the last reply, plus where its files are. The budget is
  4000 chars, shrinking by priority like the handoff note, and whole lines go,
  never half of one. The note goes into the source's draft (`addToDraft`),
  then the source opens. Shown only in the main window and its side-by-side
  pane: a session window keeps drafts under `renviel-draft-w:`, which the main
  window never reads (`canCarryBack` in Chat.tsx, pinned by rewind.test.ts).
  Verified: rewind tests on real temp repos (incl.
  `edits_between_turns_to_files_a_turn_touched_are_named`), 4 merge_back
  tests, a plan_seed test, vitest, the browser mock (`?demo`'s "Settings page
  with a theme switch" and its fork; `?rewind=since`). Not verified: the Tauri
  window, a real CLI continuing after a rewind, Windows at runtime.
- **Auto title**: `main::auto_title` names a "New session" from the first
  message (strips code/markdown/polite lead-ins in EN+TR, first sentence,
  52-char word cut; a leading file, path or name in code keeps its case).
  "New session" / "Imported session" stay the stored
  English placeholders (the backend's "name me" sentinel); every place that
  shows a title goes through `lib/session-title.ts` `sessionTitle`, which
  says them (and an empty title) in the UI's language, and a rename that
  only repeats those shown words isn't saved.
- **Session windows** (`session_window.rs`, `components/SessionWindow.tsx`, `lib/session-window-host.ts` + `session-window.ts`, `capabilities/session-window.json`): a session in a window of its own (label `session-<id>`, second screen). main.tsx renders `SessionWindow`, NOT `App`: App is the one host of everything that sends or notifies by itself (queue, auto-continue, workflows, goal loop, automations, notifications, updates) and agent events go to every window, so a second App would double each. The window's host acts only when its person does (send, stop, switch, undo, model, folder, title); `session-window.test.ts` checks its import graph holds no singleton module, the only backend calls are the host's, no timer sends, one send per Enter. Invariants: one sender per session (a turn another window sent is learned from the "turn started" info `send_message` emits; both the host and App mark it running, so the queue can't send into it), closing a window never stops a turn (only the main window hides on close), deletion closes the window. The windows learn through `session-windows`, `session-saved` (only while a window exists) and `settings-changed`; `turn_snapshot` returns running + waiting approval cards as a plain value (`resync_turns` would toast them again). At `done` the host reads the transcript and drops the live rows in ONE step (latest read wins; events that came meanwhile keep the next turn's view). Capability = listen/unlisten, drag, own title, zoom, three dialogs; no emit, no window/webview creation (a test pins the list). Dev: `?satellite=<id>&proxy` is a second page proxied to the main mock over a BroadcastChannel (`dev/mock-windows.ts`). Verified: vitest, clippy, cargo test, Windows clippy. Not verified: a real second native window (overlay lights, cascade, monitor clamp, focus detection for the push), Windows at runtime.
- **Fork / pin / capabilities**: `fork_session(id, upto)` copies messages
  ..=upto into a new session (`forked_from`); refused mid-turn. The sidebar's
  row, its hover card and the tabs mark a fork with an icon BEFORE the title
  (`ForkMark`; in the state's place while there is none) and drop the "⑂" it
  was named with (`forkTitle`), which a narrow row cut off. Forking the
  latest message of a claude/opencode session reuses the provider session
  and sets `fork_pending` on BOTH fork and parent → each one's next turn
  adds `--fork-session` / `--fork` (the shared id stays frozen); otherwise
  `seed_context` (handoff doc) is prepended silently to the first turn
  (every provider now: the replay providers that skipped it, kiro and
  qwen, were removed 2026-11-26); both clear once a turn really ran. `Session.pinned` → sidebar
  Pinned group (excluded from workdir groups); `ChatMsg.pinned` → header
  "N pinned" list with jump. `Session.web_search` → codex
  `-c web_search="live"` (see Live web search for Codex); `Session.fast` →
  codex `-c service_tier="fast"` (see Composer and model choice); a fork's
  banner can carry its work back to its source (see Rewind, plan sessions,
  carrying a fork back); `extra_dirs` → `--add-dir` (codex new
  sessions, claude, copilot). Native attachments: codex `--image=<path>` (one token per image:
  `-i` takes several values and swallowed the prompt on a new thread; a path
  with a comma goes in the preamble only), copilot `--attachment` only for
  what copilot 1.0.86 accepts (`COPILOT_ATTACHMENT_EXTS`: images, pdf, office
  documents; it refused .md / .ts / .json and failed the turn), opencode `-f`. `src/providers.ts PROVIDER_CAPS` mirrors this for the UI.
- **Edit/regenerate**: `truncate_session(id, keep)` drops messages and clears
  `cli_session_id` (resuming a truncated thread would replay dropped
  messages; Claude and Codex keep it and cut their own session instead, see
  Rewind) and runs `handoff::truncate` (see Switching); the frontend then
  re-sends via `sendTo` (`truncateIdx`). User-message hover exposes edit
  (fills composer) and retry (immediate truncate+resend). In a
  resume-based session (codex/claude/opencode/copilot/grok) the
  fresh CLI session would start blank, so `handoff::truncate` sets
  `seed_context = retry_seed` (the kept transcript as a handoff note,
  prepended silently to the resent request, cleared once a turn ran) —
  unless a switch note is owed (one note, never both); a fork's seed is re-rendered instead.
- **Session export** is frontend-only: `pickSavePath` (dialog `save`) +
  `writeFile` of `src/lib/export.ts sessionMarkdown` (localized; handoff/
  turn/reasoning rows skipped); `exportFileName` keeps any script's
  letters (`\w` is ASCII-only even with /u).
