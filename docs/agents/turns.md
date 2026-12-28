# Turns, streams, tools and processes

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **Turns** carry `ChatMsg.turn: TurnMeta` (duration, steps, tokens = the
  whole turn's requests, model = CLI-reported else `engine::requested_model`
  else last_model, `effort` = `engine::applied_effort` (skips a level the
  model doesn't list per the last `list_models`; unknown models pass),
  else the CLI-reported one (codex rollout `turn_context.effort`), else
  "default" (the model's own level, localized) for `engine::takes_effort`
  CLIs; None for CLIs without an effort flag — a test keeps applied_effort
  in sync with build_command — shown as a chip in TurnFooter, `workdir`
  (its pre/post live in THAT folder's shadow repo), pre/post checkpoint,
  `files: FileStat[]` (first `checkpoint::MAX_FILES` = 300, `files_total`
  beyond), `reverted`) on the turn's last agent/system message (else a
  hidden `system/turn` holder). `TurnFooter` shows the summary,
  file-change cards (`turn_diff` → DiffView) and Undo (`undo_preview`
  lists files edited since → confirm → `undo_turn` restores non-added
  files from `pre`, deletes added ones, sets `reverted` and a one-shot
  `Session.pending_note` so the next turn's agent knows). Undo never trusts
  the stored list: `undo_target` refuses when the session's folder isn't
  the turn's, `checkpoint::verify_restore` runs first, and the full pre..post diff
  is re-read. `/undo` only targets the latest turn (`/rewind` goes further
  back: next bullet). `undo_turn` holds the
  session for the whole restore (`claim_session`: a `quiet` RunEntry that
  blocks `send_message` but that `running_turns`, `resync_turns` and the
  session window's snapshot don't count as a turn — no `done` follows it).
- **Extra folders are tracked** (`multi_folder.rs`, `TurnMeta.extra:
  Vec<FolderTurn>`; `lib/folders.ts`, `FolderGroups.tsx`; 2026-10-03).
  Sessions already took extra folders (`Session.extra_dirs` → `--add-dir` /
  `--include-directories`) but only the session's own folder was checkpointed,
  so an agent's edits in a second repo were invisible to the footer, Changes
  and History and could not be undone (proved on the real claude 2.1.278 with
  the fake API: the extra folder was edited, the session folder's checkpoint
  listed only its own file). Now every eligible extra folder gets pre/post
  checkpoints in ITS OWN shadow repo beside the session folder's (`run_turn`:
  `before` / `after` in `spawn_blocking`, folders in parallel), only for
  providers that are given extra folders (`takes_extra_dirs`; a test ties it
  to every CLI's real `build_command`). `plan` canonicalizes (plain path),
  folds duplicates and nesting (the outer folder wins), and refuses a root or
  drive, the home folder and its parents, `~/Desktop|Documents|…`, Renviel's
  data folder, top-level system folders, a folder that holds the session
  folder, more than 8 folders, and anything that fails a first-time size probe
  (40,000 files / 2 GiB / 3 s, skipping default excludes and the plain names
  of the folder's top `.gitignore`; verdict cached 10 min; the 30 s `disabled`
  marker stays the backstop). A skipped folder is recorded
  (`FolderTurn.skipped`; reason on hover in an amber "N folders not tracked"
  chip) and logged, and never fails a turn. **Undo** (`undo_preview` /
  `undo_turn`): `plan_undo` verifies EVERY folder (`checkpoint::verify_restore`, the
  full pre..post diff re-read, "edited since" warnings per folder) before
  touching any; one refusal refuses the whole undo naming the folder; then the
  extra folders one by one (each flagged `reverted` as it finishes), the
  session folder last; a failing write leaves finished folders flagged and a
  second Undo does the rest. A single-folder turn takes the old code path
  unchanged. `turn_diff` / `session_diff` take an optional `folder`; the
  footer groups files by folder (the session's first, `baseName` labels),
  Changes and History count every folder, the Undo confirm (and `/undo`) lists
  each folder, the editor opens a file of an extra folder. Out of scope:
  commit/push/PR for extra folders (Source Control stays per workdir),
  worktrees for them, a multi-root explorer. Verified: 20 Rust tests on real
  temp repos and folders, an ignored real-claude test
  (`real_claude_edits_an_extra_folder`: `RENVIEL_FAKE_ANTHROPIC` +
  `RENVIEL_CLAUDE_BIN` under `sandbox-exec`), 21 vitest, the browser mock
  (`?folders[=dialog,fail]`, `dev/mock-folders.ts`). Not verified: a full app
  turn through `run_turn` (the hooks by compile and the same sequence in
  tests), other providers' real edits in extra folders, Windows at runtime,
  two sessions snapshotting one folder at once (shared shadow index;
  pre-existing for one workdir).
- **Plan**: `StreamEvent::Plan` from codex `todo_list`, claude `TodoWrite`,
  opencode `todowrite`, any tool input with `todos` → one
  `role:"plan"` message per turn (`detail` = JSON items) → `PlanCard`
  (a stored plan offers "Implement in a new session" and "Save plan…": see
  **Rewind, plan sessions, carrying a fork back**).
- **Queue**: Enter while a turn runs queues (App `queues`, per session; with
  `Settings.follow_up` = "steer" Enter steers and ⌘Enter queues: see
  **Composer and model choice**);
  the dispatcher sends the head through `sendTo` when the session goes
  idle; "Send now" = move to front + unpause + stop a running turn. A
  `usage_limit` event holds that session's queue (`pausedQueues`, a Map
  session → "limit" | "failed", `lib/queue.ts withHold`) until a manual
  send, a successful switch & retry or Send now; a failed queued send (or
  failed switch & retry resend) goes back to the head and holds it as
  "failed". The queue's label says which (`holdLabelKey`: the usage limit
  or "the last send failed"). Deleting a session (or all) drops its queue
  BEFORE the call — the stopped turn's `done` can arrive first. A card's
  Steer and Send now take one click each (2026-10-22): a message already on
  its way into the turn (`steeringRef`, the backend waits ≤ 15 s for the
  CLI) isn't steered twice, and a second Send now doesn't stop the turn
  again (`sendNowStopRef`, cleared when the turn ends: a second stop kills
  hard).
- **Streaming body** (`StreamBody.tsx`, `lib/stream-body.ts`): the running
  answer is rendered at most every 70ms (`throttleWait`, unchanged in
  behaviour and pinned by `stream-body.test.ts`: the bubble mounts with the
  answer's first words and draws them in that commit, words after a quiet
  70ms draw at once, only the rest of a stream waits for the tick — the
  cadence never delays the first word) and written into the DOM part by
  part (`firstChanged`): finished paragraphs and code blocks keep their
  nodes, so selection, wrap / Show all and highlighting stay while the tail
  grows; the block still being written stays unhighlighted until its fence
  closes; long blocks don't collapse mid-stream (`.msg-streaming` CSS);
  superseded intermediates leave the markdown cache (`dropMarkdownCache`);
  the transcript-wide `highlightIn` no longer runs per token. A streaming
  second opinion (or diff review) uses the same body since 2026-12-09. At `done` the
  main window reads the session FIRST and drops the live rows together
  with showing it (`liveSeq` keeps a queued send's next turn), like the
  session window's host. Mock: `stream code`. Before IPC, `run_attempt`
  joins consecutive text (or thinking) deltas into one `agent-event`
  (`delta_coalesce.rs`): flushed after 50ms (a `timeout_at` on the next-line
  read), past 4 KB, before ANY other event it emits (`emit_live`, also the
  `turn_usage` tick) and at the stream's end; the runner's own bookkeeping
  still sees every delta. Since 2026-12-09 the FIRST piece of a text or
  thinking block goes out the moment it is read: the runner says where a
  block starts (`push(…, new_block)` = `!delta_run` / `!reasoning_run`, read
  before it sets them, so any other event — a tool call, its end, the
  thinking — starts one however soon the next word comes). An empty piece
  (an app-server's empty delta) never takes that place, the block's first
  real word does; a piece 50ms or more after the last of its kind also goes
  out at once. Command output pieces are always held. The browser mock
  bypasses it.
- **Live stream**: buffered per session (`liveRef[sid]`, `lib/live.ts
  mergeLive`); `live` state is `{sid, events}`, rendered only when `sid ===
  active.id`. Text / thinking deltas grow the last DRAWN entry:
  `turn_usage` (the runner's token estimate, every 250ms WHILE an answer
  streams) and `context` are numbers-only (`NUMBERS_ONLY`) — they keep one
  place each in the list and never end a stream's block (they once moved to
  the end on every tick, so each tick started a new reply block: a streamed
  answer showed as "İ" / "stanbul için de…" / "bakıyorum." — the bug behind
  Codex's live answers looking chopped; Claude had it latently). Navigation = `showSession` (sets `activeRef` synchronously,
  restores that session's buffer); async replies (incl. Chat's
  `onSessionUpdated`) use `showIfActive`, never a raw `setActive` — a late
  reply must not flip the view back.
  **One live answer** (2026-10-04): providers that send WHOLE messages ("Looking it up.", then "Narrowing it down.") used to draw one bubble per piece, each with its own header, and the finished turn then merged them into one message. `lib/live.ts liveAnswer` joins every live `text` entry (blank line between, deltas whole) and Chat draws ONE bubble at the first piece's place. Checked by a unit test only, not in the running app.
- **Where a turn's time goes** (`TurnMeta.prep_ms / first_ms / wrap_ms`,
  the tooltip on a turn footer's duration): `prep_ms` = Renviel before the
  CLI starts (from `run_turn`'s start: folder gate, pre-checkpoint, lease,
  command; a native rewind's own CLI run is measured and left out of it and
  of the turn's duration), `first_ms` = spawn → first
  text / step / thinking (CLI start-up + the model's first output), `wrap_ms`
  = after the CLI ended (post-checkpoint, diff, usage scrape). The
  pre-checkpoint (and the extra folders') starts once the folder gate let the
  turn through and a native rewind ran, runs beside the memory block and the
  prompt, and is awaited BEFORE the command is built: the MCP config files
  and Renviel's tools are written right before the spawn (a slow snapshot
  never widens that gap: a server removed meanwhile, a plugin install), and
  the CLI, its hooks and MCP servers start only after the folder is
  captured. Building the command costs ~0.1–0.4ms warm (Pi ~7ms, a first
  Claude build up to ~28ms; folder gate ~0.6ms on a trusted folder), so
  running the snapshot beside it would gain nothing. The debug log's
  `turn start` line carries `prep_ms`, `checkpoint_wait_ms`, `command_ms`,
  `rewind_ms` for a real turn. Measured on this Mac (2026-12-09,
  `checkpoint::tests::snapshot_timing`, `--ignored`): a warm snapshot = ~31ms
  median (5 git spawns of ~5ms: `add -A`, `ls-files -s`, `write-tree`,
  `commit-tree`, `update-ref`), ~0.6s cold on this repo (976 files; it was
  ~0.93s while git wrote each new object with a hard link: `Shadow::cmd`
  passes `-c core.createObject=rename`, so a cold 3,000-file folder takes
  0.8-1.1s instead of 1.85-2.2s); the warm one was ~89ms
  before, because `/usr/bin/git` is an xcrun stub costing ~8ms a spawn
  (`checkpoint::git_program` runs the developer tools' git directly when the
  stub is the PATH's git and ran `--version` fine once, so its Xcode-licence
  check still decides; without working tools it takes the next git on PATH,
  e.g. Homebrew's, instead of a stub that would ask to install them; since
  2026-12-09 `gitops::git_bin` runs that same git for Source Control, so a
  hook its commit runs no longer gets the stub's `SDKROOT` / `CPATH` /
  `LIBRARY_PATH`, as with Homebrew's git) and
  `add_all` looked at `git add` every 25ms (now
  every 1ms for the first 30ms). The rest is the CLI + model + tool loop
  (real Codex turns: 20–85s with 2–11 steps at effort high).
- **Turns**: `RunningMap` holds a `RunEntry {pid, cancelled, terminated,
  started, step, profile_id}` from `send_message` until `run_turn` persists
  (`RunGuard`); a second send on a busy session is rejected. The pid stays
  until `run_attempt` has reaped the CLI, so Stop/delete/quit reach a CLI
  that closed its stdout. `stop_turn` → `cancel_run` → `request_stop` +
  `send_stops`: first stop = SIGTERM, then SIGKILL of the group if the
  same pid is unreaped after `STOP_GRACE` (5s); a second stop kills hard at
  once; a cancelled attempt's leftover group is SIGKILLed after exit
  (Unix). `cancelled` → no retry, no exit error. `delete_session` /
  `clear_all_sessions` remove the session(s) and cancel their runs (incl.
  `::second`) under one store lock (store → running), killing after
  release; the shadow repos only they used are just renamed aside under the
  lock (`checkpoint::detach`) and removed after it and after the stop signal
  (`Detached::remove`: thousands of files took seconds and froze every
  window; a repo a snapshot holds is skipped, a leftover goes at the next
  launch's `prune_orphans`). A stopped turn whose session is gone takes no
  after-snapshot (it made a new orphan copy of the project). Edits that cut
  or re-point the transcript (truncate, compact, folder, switch) call
  `refuse_while_running` under the store lock, like `fork_session`. Frontend tracks `runningIds` per session and clears on `done`;
  `WorkingLine` reads `running_turns` on mount (real elapsed time/step).
- **Process hygiene**: CLIs, the side-panel shell and headless logins
  spawn in their own process group (`process_group(0)`); `kill_tree` signals
  the group (`kill -TERM -- -pgid`) / `taskkill /T /F` on Windows;
  `kill_tree_hard` = `-KILL`. `kill_all_children` runs from
  `RunEvent::Exit` (⌘Q via AppKit, `app.exit`, restart — no destructors
  run, so `kill_on_drop` never fires): TERM (turns, headless sign-ins,
  terminals), poll up to `QUIT_GRACE` (1.5s), then KILL, then
  `wait_for_runners` until the stopped turns' runners have saved their record
  (transcript, CLI session id, the `pre` checkpoint — all of it was lost on a
  ⌘Q mid-turn): `EXIT_WAIT` 3 s in all, one `exit_deadline` shared by the
  paths of one exit, and while quitting `run_turn` keeps its after-snapshot,
  extra folders and rollout scrape to the time left (`unless_quitting`, 0.5 s
  kept for the save); idempotent, poison-tolerant. Release builds are
  `panic = "abort"` (no Exit event), so `install_panic_stop` (setup; only
  when `cfg!(panic = "abort")`) hooks the panic: `stop_children_now` TRIES
  the running / terminal / sign-in locks (the panicking thread may hold one),
  TERM, ≤0.8 s, KILL (no wait for runners). Its core, `stop_children_in` (the two maps, no AppHandle),
  is tested on Unix: a real `sleep 60` in its own group is gone within 2 s,
  and a running lock held by another thread is skipped, not waited on; the
  hook itself firing in a release-build panic is not tested. A side-panel
  shell is signalled only while unreaped (`TermHandle::stop` / `live_pid`:
  once `try_wait` reaped it the pid may belong to another process, and
  portable-pty's `child.kill` SIGHUPs the pid unchecked). The Windows updater
  `exit(0)`s inside `download_and_install`, so `update_check` sets
  `.on_before_exit(kill_all_children + cleanup_before_exit)`. `term_stop`
  stays sync (unregisters in IPC order before the next sync `term_start`)
  and kills on a thread. Every
  spawn goes through `quiet_cmd` / `engine::no_console_window` — release
  builds are `windows_subsystem = "windows"`, so a missing
  `CREATE_NO_WINDOW` flashes a console. Those (and `engine::base_std_command`,
  `apply_term_env`) also hand the child `engine::child_path()`: a PATH an
  install changed after launch (the app's own Node, Windows' refreshed User /
  Machine PATH) lives in that slot, never in the process environment —
  `std::env::set_var` while other threads may read the environment is
  undefined on macOS. Only `main` writes the environment, first thing, before
  any thread (`inherit_login_path`, `installer::use_private_node_at_launch`).
  Read PATH through `engine::child_path`, never `std::env::var("PATH")`.
- **Blocking commands** (ureq, fs, CLI spawns) are `#[tauri::command(async)]`
  — plain sync commands run on the main thread and freeze the UI. HTTP goes
  through `engine::http()` (20s global timeout; ureq's default is none).
- **Persistence**: `store::write_json` = temp file + rename (retried a few
  times: a Windows antivirus / indexer holding the target fails it), and a
  failed save is logged (stderr + `~/.renviel/logs/errors.log`, path and OS
  error only); `read_json` moves an unparseable file aside to
  `<name>.corrupt-<ts>` instead of letting defaults overwrite it — session
  files too (`Store::load` used to skip them, and the next save under the id
  replaced them). Since 2026-11-26 the temp file is synced before
  the rename and the folder after it; every file set aside is listed for the
  main window, which says so once (`moved_aside`, a warning toast with the
  path), and an unreadable settings.json comes back as defaults that count
  the folder-trust migration as done (`load_settings`: every session's folder
  was trusted again before). Only "not found" is a missing file: one that
  still can't be read after `READ_WAITS`, or couldn't be moved aside, stays and
  `write_atomic` refuses to write over it (`is_unread`; settings, accounts and
  sessions are read once, so until the next start). Settings are then defaults
  with the usage counts and automatic CLI updates off, saving them answers
  `store:unread`, and nothing unused is swept (`data_unread`,
  `sessions_unread`). A write the queue couldn't do keeps its text in `jobs`
  (reads see it) and is tried again every 15 s, at the next save and once in
  `flush`. The window says all of this from `store::app_notices`
  (`app-notices`, `lib/app-notices.ts`). The terminal's input goes through a writer
  thread per terminal (`term_writer`): a paste into a program that doesn't
  read its input blocked the main thread while it held `terms`. Session
  files and profiles.json are written by `store::writer`: the
  store serialises under its lock and one thread writes in save order (a file
  saved again before its turn: once, newest content; a deletion goes through
  the same queue); `kill_all_children` and the panic stop wait for it
  (`WRITER.flush`, bounded). Tests write inline. The session list is
  summaries (`main::summary`): no `messages`, plus `last_ts`,
  `providers`, row counts (`SessionSummary` in api.ts, `summarize` its TS
  twin); rows come with `get_session`, the Usage page's with
  `list_sessions_full`. Transcripts are in memory only while in use
  (2026-12-09, `transcript.rs`: a 159 MB history kept ~250 MB resident,
  now ~35 MB; the launch parse unchanged, ~30 ms): `Session.messages` is a
  `Transcript`; the launch parse keeps a `Digest` per session (the
  summary's fields, the turns' folders and checkpoint commits,
  attachments, tool images) and lets the rows go; reading them (`Deref`)
  loads them from the file, through `writer::saved_text` so a queued save
  is what is read (rows read that way count as not on disk yet). A failed
  load sets no rows (`broken`: reads see none and retry after 5 s, a save
  fails rather than write an empty transcript). A change to rows that still
  can't be read (`for_change`): no file → starts empty; a file that isn't
  JSON → set aside (`store::set_aside`, the window told at once by
  `moved-aside`, "app.movedAsideSession") and starts empty; a file that
  can't be read at all (held by another program) or couldn't be moved →
  the change waits in `pending`, never saved over the file, and goes after
  the file's rows once they load. `get_session` sends one it can't read
  without rows.
  `Store::rest_transcripts` (thread `renviel-rest`, every 60 s) lets go of
  rows nobody read for 10 minutes in sessions with nothing running, only
  when they are on disk: unchanged since read from the file, or identical
  to what the writer last wrote there with nothing newer queued
  (`writer::on_disk`: a write that failed doesn't count). The list, the
  checkpoint and attachment cleanups read digests; ⌘K (1.5 s budget, a
  newer query stops an older one) and `session_search` read a session at
  rest in a copy outside the lock (`at_rest_copy`, not kept: a search with
  no hit over 159 MB ~105 ms); `get_session` reads in a copy outside the
  lock and hands the rows to the stored session (`adopt`);
  `list_sessions_full` sends a session it can't read without rows. A
  struct literal takes `vec![…].into()`, an assignment `*s.messages = …`.
  macOS: `~/.renviel` + `sessions/` are 0700
  (`Store::load` tightens old installs) and anything holding a secret or
  transcript is written 0600 (`store::write_private`); Windows relies on
  profile ACLs. Under `cfg(test)` `store::app_dir()` is a temp dir.
  `delete_session` only accepts ids it holds (the id is a file name); it
  and Delete all also remove `~/.renviel/handoffs/<id>` and attachment
  copies no remaining session references. `delete_profile` refuses while
  ANY run uses the profile (`RunEntry.profile_id`, incl. `<sid>::second`);
  it and the `list_profiles` duplicate merge (never drops a profile a
  session or running CLI uses) wipe homes only via `remove_profile_home`
  (under `~/.renviel/profiles`, never that dir itself, no `..`).
- **Prompts**: a prompt starting with `-` gets a leading space so no CLI
  parses it as a flag. A long one (over 24,000 units, `prompt_input.rs`) is
  not an argument at all: a Windows command line ends at 32,767, so it goes in
  on stdin as an open file whose name is already gone. Codex gets `-` for it,
  Copilot no `-p` (it ignores stdin beside one), Grok `--verbatim` (without it
  a prompt over ~100,000 bytes loses its middle); the others just no prompt
  (observed end to end, 2026-12-23). No provider replays the transcript now: qwen and
  kiro did (`<user>/<agent>` tags neutralized), removed 2026-11-26 with
  `replay_prompt` / `neutralize_tags`.
- **An undo writes the very bytes back**: the shadow repo's `info/attributes`
  (`checkpoint::ATTRIBUTES`) switches off the project's own `text=auto`, `$Id$`
  and encodings. With them an undo on Windows turned LF files into CRLF.
  Each checkpoint made so says `renviel-bytes: 1` in its message. One without
  it (up to 0.0.64) holds what git had normalized, so it is compared and
  restored with the attributes file taken away (`Shadow::keep_bytes`).
- **Windows npm shims**: `engine::base_command` resolves `<bin>.cmd` to
  `node <script>` / the packaged exe — Rust refuses newline args through
  cmd.exe and cmd caps lines at 8191 chars. OpenCode's prompt always goes in
  on stdin, on both systems: `opencode run` puts an argument with a space
  between quotes and escapes the ones inside (1.19.6).
- **Token counts**: every streaming line's own usage becomes an internal
  `StreamEvent::Usage` (`engine::request_usage`: claude-shaped assistant
  lines per request, deduped by message id — sidechain / `<synthetic>` /
  API-error lines excluded, like the transcript scrape; claude
  `stream_event` message_start/message_delta; codex `turn.completed`
  usage = turn totals; opencode `step_finish`
  part.tokens; grok `result.usage` only without request lines).
  The runner's `TokenTally` sums requests (else the turn total), adds a
  ~4-chars-a-token estimate of text streamed since the last real number,
  and `UsageFeed` forwards `TurnUsage {input, output, estimated}` (≤ every
  250ms while only the estimate moves) + `RunEntry.tokens`
  (`running_turns`). WorkingLine shows "↑ in ↓ out" (or "~N tokens");
  TurnMeta tokens = the session-file scrape, else the stream's real
  numbers (now counted into the session totals too), else `tokens_est`
  (display only, "~N", never in any total). Input = fresh + cache reads +
  cache writes, output incl. reasoning. `cached` (claude
  cache_read_input_tokens, codex cached_input_tokens, grok
  cacheReadTokens, opencode cache.read) rides along → TurnMeta
  `tokens_cached` (from the stream even when the totals came from the
  session-file scrape) → the footer's "87% cached" and the tooltips: how
  well context carries over turns (each turn is a fresh CLI process).
- **Subagents** (Claude-shaped Task/Agent tool): the main-thread tool_use
  also emits `Subagent {id, name, description}`; lines with
  `parent_tool_use_id` are that subagent's `SubagentStep` (never reply text
  or turn steps any more — they used to leak into the reply; a parent-tagged
  `user` line, the subagent's own tool result, gives nothing: its picture
  showed among the main turn's steps); a main-thread
  `user` tool_result → `ToolEnd` →
  `SubagentDone` for known ids.
  `lib/live.ts` folds them into one `agents` entry (Tasks panel, and the
  chat's `AgentActivity` card where the first one started; live only).
- **Tool calls with ids** (2026-10-10; `ToolStart` / `ToolOutput` /
  `ToolEnd`, `ChatMsg.tool: ToolMeta`, `lib/tool-result.ts`,
  `ToolResult.tsx`). Only where the CLI reports them, each shape captured
  from the real binary against the fake APIs: claude 2.1.289 `tool_use.id` +
  the user line's `tool_result` (`content` text or blocks, `is_error`);
  codex exec 0.160.0 items keep one id from `item.started` to
  `item.completed` (`aggregated_output`, `exit_code`, `status` completed |
  failed | declined); codex app-server 0.160.0 `item/started`,
  `item/commandExecution/outputDelta`, `item/fileChange/patchUpdated` (the
  diff grows — EditorBody fades new rows in), `item/completed`
  (`aggregatedOutput`, `exitCode`, `durationMs`). Every other CLI keeps
  `Tool` (and live.ts still merges its identical consecutive copies; calls
  with ids are never merged). The runner keeps ONE row per id (codex sends
  a call 2–3 times) and its outcome + the output's last 6000 characters
  from a line start (`model::cap_tool_output`); live output is capped at
  16 000. The row shows a badge (spinner / tick / cross + exit code,
  duration) and a terminal-style output: open while it runs, closed once it
  succeeded, open when it failed, unless the person toggled it. Mock:
  `tool output`. Claude's Write / Edit / MultiEdit / NotebookEdit bodies
  grow while the input streams (`claude_partial.rs`, per attempt in
  `run_attempt`): `content_block_start` tool_use + `input_json_delta`
  pieces are read with a tolerant partial-JSON scan into `ToolStart`
  updates (once the path is whole, then every 400 bytes); on claude 2.1.289
  the full `assistant` line comes BEFORE the block's `content_block_stop`,
  so a call is dropped from the stream once that line names it and the
  complete call always wins (`FAKE_JSON_CHUNK=<n>` in fake-anthropic.py
  streams small pieces; `real_claude_stream` replays a capture).
- **Images from tools** (2026-10-10; `agent_images.rs`, `RawImage` →
  `Image`, `ToolMeta.images`, `lib/agent-images.ts`, `AgentImages.tsx`).
  Parsers emit an internal `RawImage {tool_id, source: Base64 | File}`; the
  runner copies it to `~/.renviel/attachments/agent-images/<session>/
  <sha256>.<ext>` (0600, `store::write_private`; the asset scope already
  covers it) — only PNG / JPEG / GIF / WebP by magic bytes (never SVG), ≤ 10
  MB, a reported file only when it is an absolute plain path to a regular file
  (no symlink, no `..`) — and keeps it on the call's tool row (no new
  message role), then emits `Image`. Shapes, captured from the real binaries
  against the fake APIs: claude 2.1.289 `Read` of a PNG → the user line's
  `tool_result.content[] {type:"image", source:{type:"base64", media_type,
  data}}` (`tool_use_result.file.base64` repeats it and is not read; MCP
  images come the same way; image blocks no longer add "[image]" text);
  codex app-server 0.160.0 `view_image` → `item/started` + `item/completed`
  `{type:"imageView", id, path}` (absolute; fake-responses.py `VIEW:`; `codex
  exec --json` emits nothing for it). `imageGeneration` (`result` read as
  base64, `savedPath` as a file, both offered, the hash dedupes) follows the
  generate-ts type only: the tool isn't offered with an API key, so it was
  never seen live. Codex MCP results' images are NOT wired (the item's
  `result.content` is untyped JSON, unprobed). The chat: thumbnails in fixed
  128×96 boxes under the answer (`TurnImages`, the steps are folded) and live
  under the running steps, also inside an opened tool row; a click opens the
  chat's picture viewer (see **Picture viewer**). Only paths matching the copy pattern are
  shown; agent markdown images stay links. Deleting a session removes its
  copies no other session's rows show (a fork points at its parent's), then
  the emptied folder. Mock: `show image`.
- **Picture viewer** (2026-12-25; `PictureViewer.tsx`, `lib/picture-view.ts`,
  `src/picture-view.test.ts`). A thumbnail opens its strip's pictures in a
  Radix dialog over the whole window: the picture on a dot ground, the other
  pictures centred under it, and one centred bar of icons (− % + | copy, save,
  show in folder | ask for a change), each named by its tooltip and
  `aria-label`. One picture: no arrows, no row. Wheel, pinch (WKWebView's
  `gesturechange`; WebView2 sends ctrl + wheel), + − 0 and a double click zoom
  around the pointer, a drag moves a zoomed picture, the arrow keys change it
  (zoomed in, they move it), Esc closes. It sits at `Z_PICTURE`, above the
  stock dialogs, so the app's shortcuts rest (`highLayerOpen`): what they
  open would be unseen behind it. One viewer per chat (`PictureViewerHost`), not per strip: a
  running turn's live strip unmounts when the turn ends and closed the open
  picture. The top strip is a drag region of `--topbar-h` with the close
  button, clear of the macOS lights.
  - *Copy* draws the picture into a canvas and hands Rust the PNG
    (`agent_image_copy` → `visual_snapshot::copy_png`): no decoder for JPEG /
    WebP on our side, and the PNG is always RGBA. The canvas needs its own
    `crossOrigin` request; the asset protocol answers with the app's origin.
    An animated GIF or WebP copies as its first frame.
  - *Save* asks for the place and writes the file's own bytes
    (`agent_image_save`): only one of Renviel's copies, only under its own
    kind's ending. The name comes from the description (`saveName`).
  - *Ask for a change* puts the picture into the message box and the cursor
    after it. Nothing is sent, and it is a new request: the image tool takes a
    description, not a picture to edit.
- **Attachments**: `send_message.attachments` — chips in the composer (file
  picker, image paste via `save_attachment` → `~/.renviel/attachments/`, OS
  drag-drop via `getCurrentWebview().onDragDropEvent`). codex gets
  `--image=<path>` per image; every provider also gets an "attached files (absolute paths)"
  preamble prepended to the prompt. Paths are stored on the user `ChatMsg`.
