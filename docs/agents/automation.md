# Second opinions, workflows, scheduled tasks and checks

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **Keep awake, archive, no project** (2026-10-26). **Keep awake** (`keep_awake.rs`, `Settings.keep_awake`,
  default on, Settings → Notifications): a watcher thread holds one
  `IOPMAssertionCreateWithName(PreventUserIdleSystemSleep)` (macOS) /
  `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` (Windows, set and
  cleared on the same thread) while any non-quiet running-map entry exists; the
  display and a closed lid still sleep. Verified on this Mac by
  `the_assertion_is_taken_and_released` (`pmset -g assertions`); Windows by the
  typecheck only. **Archive** (`Session.archived_at`, `set_session_archived` —
  refused while a turn runs —, `lib/archive.ts`): out of the sidebar's lists
  (and, until 2026-11-26, the board), into a folded "Archive · N" group at the sidebar's end; any
  `send_message` clears it; a toast offers "Bring back". `Settings.auto_archive`
  (off by default, Settings → Data → Branch folders): every 10 minutes and on
  focus, branch sessions that aren't archived, running or compare sides get a
  `git_pr_panel` read and a MERGED / CLOSED pull request archives them.
  **No project** (`scratch.rs`, `lib/scratch.ts`, `scratch_folder`): "Start
  without a project" (the start view's folder menu, "No project") makes
  `~/.renviel/scratch/<YYYY-MM-DD>-<6 hex>`; the sidebar lists those sessions in
  its **Sessions** section (`isScratch`), never as spaces — grouped by project
  the list is two sections since 2026-12-01 (owner): **Projects** (the spaces;
  a project without an icon wears a folder in its colour, else the theme's
  accent `--ring`, `Sidebar` `ProjectMark`) and **Sessions**, each with a line
  when it is empty; deleting a session
  keeps its folder; a launch removes only empty scratch folders no session or
  automation uses.
  **Folders left behind** (2026-12-07; Settings → Data → Sessions without a
  project, `ScratchSettings.tsx`, `list_scratch_leftovers` /
  `scratch_disk_size` / `trash_scratch_folders`): nothing is read until the
  person presses Find. Listed = a plain folder directly under the root (no
  link) that holds anything and that no LIVE session works in (its workdir
  or an added folder; archived sessions are not live unless a key of theirs
  runs, e.g. `<sid>::side`) and that is no branch session's `worktree.repo`
  / `origin` (nor holds one), archived or not (2026-12-07: a scratch folder
  the agent `git init`ed can be the main repository of a worktree session
  whose workdir is under `~/.renviel/worktrees/`, and moving it would break
  that worktree's `.git` link even while the session is archived;
  `scratch::users_of` adds an always-live user for those two paths), newest
  first, at most 500, each with the
  archived titles or "Session deleted". A saved automation is a user too
  (`scratch::automation_users`, its `workdir` with `~/` expanded like the
  runner's): switched on it keeps the folder off the list and the move refuses
  it ("an automation runs in this folder"), so a task proposed from a
  no-project chat keeps running after that chat is deleted; switched off it is
  named in the row ("Automation off: …") and in the confirm. A launch's empty
  prune keeps automation folders too (`scratch::kept_at_launch`). Sizes one at a time
  (`worktrees::disk_size`, capped, links not followed). Per row: reveal, move
  to the Trash; "Move all" for 2+. The confirm names the size and the archived
  sessions (they can't go on until the folder is back: a send fails with
  "workdir does not exist") and the switched-off automations. The backend checks each path again
  (`scratch::listed`: absolute, no `..`, its parent the root as written and
  after canonicalising, not a link; then no live session) and only then calls
  `scratch::trash`: macOS `NSFileManager trashItemAtURL` (moves the item,
  never follows a link), Windows `SHFileOperationW` FO_DELETE with
  FOF_ALLOWUNDO + FOF_WANTNUKEWARNING (the shell asks before a folder too big
  for the Recycle Bin is deleted for good). A failure leaves the folder; there
  is no permanent-delete fallback. The check and the move are not under the
  store lock (a session un-archived or an automation switched on in that
  instant could lose its folder to the Trash). Verified: Rust tests with temp dirs (listing, `listed` refusing
  links/`..`/deeper/outside, the remover reached only for allowed folders,
  automations on/off/inside/`~/`, a live branch session's repo/origin), the
  `#[ignore]` real-Trash test on this Mac (a link inside: the target stays),
  vitest, the browser mock (`?noscratch` = empty list). Not verified: the
  Windows Recycle Bin path (typecheck only), the nuke warning, the click
  through in the Tauri window.
  **Side question** (`side_chat.rs`, `lib/side-chat.ts`, `SideChat.tsx`):
  `/btw <question>`, the `/btw` built-in or ⌘; / Ctrl+; opens a card above the
  composer; the session's OWN account answers read-only (`read_only_perm`; not
  offered without one: there ⌘; and a typed `/btw …` toast `side.unavailable`
  and the text stays in the box, never sent as a turn), with the earlier side exchanges (6, 4000 characters
  each) in the prompt. Asked about a selected part of an answer (2026-12-22,
  see chat.md "Quoting an answer") the question carries it as a quote
  (`SideExchange.quote`); closing the card lets an unasked one go. Since
  2026-12-07 it **forks the CLI's own context**
  where the CLI branches one (`side_chat::plan`: `Provider::native_fork`, a
  `cli_session_id`, no pending `cli_rewind` or `seed_context`): Claude
  `--resume <id> --fork-session --no-session-persistence`
  (`TurnGuards::ephemeral`: nothing is written, neither to the main transcript
  nor a fork file), OpenCode `-s <id> --fork`; a `pending_note` goes first in
  the prompt (`build_fork_prompt`). Mid-turn only Claude forks (its fork reads
  the running tool call as interrupted and leaves the turn alone); the other
  CLIs and a session without a CLI session get the handoff note on a
  throwaway view as before. A CLI that branches but can't now says why
  (`side_chat::cannot_fork`): an OpenCode turn running (`NoteWhy::Running`,
  `side.fromNoteRunning`), a pending `cli_rewind` or `seed_context`
  (`NoteWhy::Edited`, `side.fromNoteEdited`: the CLI session doesn't hold
  the conversation as shown until the next turn). **Cost cap**: a fork re-reads the whole
  conversation uncached (its tool list and system prompt differ from the main
  turn's, read-only + no web + MCP Off, so the prompt-cache prefix never
  matches: on claude 2.1.326 the main requests carry 12 tools, the fork's 11),
  so past `side_chat::FORK_MAX_CONTEXT` (64k tokens, `side_chat::context_size`)
  it answers from the note (`Plan::Note(Some(NoteWhy::Long))`). The size is
  `context_used`, else the newest turn's `TurnMeta::context` (the latest
  request's fill, kept when a model change or the undo branch of
  `switch_provider` clears the reading; OpenCode's only count, as its
  `step_finish` names no window: `engine::opencode_fill`, parsed before the
  line's other events like Claude's fill), else that turn's
  `tokens_in` (every request summed, at least the context: errs toward the
  note); `agent/second` turns don't count; with none of them the note
  answers (`NoteWhy::Unknown`, `side.fromNoteUnknown`). While a Claude turn
  runs, its live fill counts too, the larger of the two (`RunEntry::fill`,
  set by `run_attempt` on each `ContextFill` / `Context`: a long agentic turn
  can be far past the last finished turn's reading). Below the cap
  each forked question still costs about the conversation's size in uncached
  input, which the docs page and the card's line say (a fork reads it all
  again, like a turn). **Fallback**: a forked
  attempt that writes no text, or ends on an error after only interim text
  ("Let me check that file." then "Prompt is too long" or an API error:
  `Ran::failed` = `AttemptResult::saw_error`, which a later success clears),
  wasn't stopped and didn't hit a usage limit
  (`side_chat::falls_back`: the CLI lost the transcript under
  `cleanupPeriodDays`, "No conversation found with session ID", or the prompt
  grew past the window with auto-compact off) runs once more on the note in
  the same `<sid>::side` claim (`NoteWhy::ForkFailed`); a fork that hit a
  usage limit returns the limit, not its interim text. `side_chat::answer`
  runs the attempts (the command hands it a closure that builds and spawns
  each), so the order, Stop during either attempt or right after the fork,
  and the `forked` / `note` values are unit-tested. The guards stay `silent_side_guards()` (no web, MCP
  Off) plus read-only mode; the command returns `{text, forked, note}` and the
  card shows under each answer whether it saw the whole conversation and, for
  the note, why when a fork was possible (`side.forked` / `side.fromNote` /
  `side.fromNoteLong` / `side.fromNoteUnknown` / `side.fromNoteFailed` /
  `side.fromNoteRunning` / `side.fromNoteEdited`). Key `<sid>::side`, silent like the commit
  text (`main::is_silent_key`), in `session_run_keys`, may run while the main
  turn does; Renviel stores nothing (an OpenCode fork stays in that account's
  own OpenCode session list, see below), the thread lives in memory until the window
  closes or the session goes. Verified: Rust and vitest unit tests (forks
  decision and its reasons, the size after a model change, without a reading
  and with a running turn's fill, OpenCode's
  step fill and its order, fork prompt, engine flags, the attempts' order,
  fallback and Stop, the card's line), the browser mock, and
  the ignored `side_chat::tests::real_claude_side_fork_sees_the_session_and_writes_nothing`
  on claude 2.1.326 offline against fake-anthropic (the fork's request carries
  the earlier turns and a mid-tool-call turn, the main transcript keeps every
  byte, no new session file, the main's next turn never sees the question,
  WebFetch is withdrawn and refused in the fork; a fork of a session the CLI
  doesn't have ends with no text and an error the way `run_attempt` reads it,
  not a usage limit, so it falls back; rerun 2026-12-07). Not verified: the
  command's closure against a real CLI end to end (only `side_chat::answer`
  with fake attempts and the real CLI's failure), "Prompt is too long" on a real window, the
  64k cap's value against real plans (a judgment call, not measured), OpenCode's
  step fill on a real run (only its captured `step_finish` shape), OpenCode's fork
  (not installed on the dev Mac; its forks stay in OpenCode's session list, as
  it has no flag Renviel knows to skip saving, and deleting them was left out:
  no `opencode` here to confirm a delete command against; the docs page says
  some CLIs keep the copy), a real model's answer, Windows
  at runtime. **Packaging**: `release.sh` renders
  the cask and winget manifests into `packaging/out` after stapling; submitting
  stays the owner's.
- **Second opinion**: `second_opinion(session, profile)` runs another
  account read-only (`Provider::read_only_perm`: codex read-only,
  claude/opencode/cursor plan (opencode with the shell denied too,
  `engine::OPENCODE_FAMILY_READ_ONLY`), pi read (`--tools
  read,grep,find,ls --no-mcp`); copilot/grok/antigravity unsupported; qwen
  plan and kiro trust-read went with them, 2026-11-26) on a fresh session
  view with the handoff context; streams under `<sid>::second`, stored as
  `agent/second` (excluded from regenerate and the handoff's "last
  reply"). One per session: a second request toasts
  `chat.second.busy` instead of replacing the running card. `question`
  (a workflow's review step) replaces "the latest request" with a review
  request; the answer's TurnMeta carries its tokens. Since 2026-12-09 its
  stream is not App state: App keeps only who answers (`seconds`, set at
  the start, dropped at `done`), the events go to `lib/live-store.ts
  secondLive` and only `SecondOpinionLive` reads them, drawn through
  `StreamBody` like the running answer (each piece re-rendered the whole
  app and re-parsed the whole answer with `renderMarkdown`, flooding the
  markdown cache: ~6.7 ms per piece in Chat alone, WKWebView, 80 rows).
  `secondBusy`, the `done` waiters (diff review, workflow review steps)
  and the reload at `done` are unchanged.
- **Tasks panel + workflows** (`TasksPanel.tsx`, `lib/workflows.ts` pure,
  `lib/workflow-runner.ts` drives): Tasks = the running workflow (steps,
  status, elapsed, Retry / Skip / Stop), every running turn
  (`running_turns`, polled every 2s while shown: step, elapsed, tokens),
  the open session's plan (live, else the last one — its current item
  only spins while live), subagents (the live `agents` entry), the queue
  and saved workflows. A workflow = steps `run` (a turn; a step naming
  another account switches first — `switchSession`, the note rides along)
  or `review` (`second_opinion` with `question`); `{{task}}` = what the run
  started with, `{{previous}}` = the last answer; a review's findings are
  appended to the next run step even unasked (that CLI never saw them).
  Waiting = `waitDone(key)` resolved by the `done` event (registered BEFORE
  the send); the outcome is read from the transcript (`turnOutcome`:
  error / usage limit → the run PAUSES — never an automatic switch). The
  queue dispatcher skips a session whose workflow runs. Rules
  (`workflowProblem`): one account per provider (`vendorOf`: Cursor and Grok
  Build are one) in a workflow (two of one provider read as getting around limits), no OpenCode coding-plan or
  endpoint-plan steps (personal interactive use only — `providers.ts
  interactiveOnly`; `INTERACTIVE_ONLY` is empty since Qwen went, 2026-11-26),
  reviews need `READ_ONLY_PROVIDERS`. Saved in settings.json `workflows`
  (serde default; settings-import validates them); runs are in memory
  only. Templates are localized (`workflowTemplates`).
- **Automations (scheduled runs + inbox)** — shown to people as **"Scheduled
  tasks" / "Zamanlanmış görevler"** since 2026-10-18 (the skills + MCP page
  below was "Automations" from then until 2026-10-22, "Customize" now; code
  identifiers keep `automation`,
  run sessions are titled "Scheduled · name · date") (`lib/automations.ts` pure,
  `automation-runner.ts`, `use-automations.ts`, `automation-clock.ts`,
  `automations.rs`; 2026-10-03). A prompt that runs by itself, one turn in its
  own session, the result in an inbox; only while the app runs (a 20 s tick +
  window focus/visibility + once after launch, like auto-continue; closing the
  window keeps it running in the tray). `Settings.automations` changes only
  through `automation_save` / `automation_delete` (normalise; refuse an
  `interactive_only` account, read-only on a provider without
  `read_only_perm`, branch mode on asking permissions (Claude "Ask", Codex
  "Supervised": they would hang on approvals); OFF is always allowed);
  `update_settings` only `reconcile`s (never moves `last_run_at` back; an
  unknown id arrives OFF, and so does an imported one). `dueAutomations`: the
  latest slot in (anchor, now]; passed slots = one run; more than 12 h late =
  `missed`; the same source running = `skipped(overlap)`; an account that is
  gone, interactive-only or asks = `skipped(reason)`; cap 2 at once (the rest
  waits); disabled untouched. The anchor = max(`armed_at`, `last_run_at`, the
  newest scheduled inbox record), so a stale settings copy can't double-fire,
  a paused automation has no backlog, and Run now never moves it. `nextRunAt`
  is java.time-style: a skipped local time runs after the gap shifted (02:30 →
  03:30), a repeated one once. Schedules: every N minutes/hours (≥ 30 min),
  daily, weekdays, weekly on days, at HH:MM local time. A run = session
  "Automation · name · date" (mode "On its own branch" = a worktree
  `renviel/auto-<name>-<MMDD-HHMM>` with the account's usual permission;
  "Read-only" = the provider's read-only permission set in the turn's settings
  copy only) → `automation_arm_turn` → `sendTo` → `waitDone`; 30 min, Stop, 90
  s, give up (a second stop kills); the outcome is read from the transcript
  (finished / failed / usage limit / stopped / skipped / missed); never an
  account switch, a retry after a limit, a push, a merge or a PR.
  `send_message` takes the one-shot arm mark first (`take_armed`), `gate`
  refuses interactive-only, `scoped` sets `read_only_perm`, `prompt_for`
  prepends a note ("scheduled, nobody watching, no push/merge/PR") that the
  transcript doesn't show. The inbox is `~/.renviel/automation-runs.json` (the
  newest 200; a run still "running" at launch → failed/interrupted; a
  restarted window adopts or settles runs); UI = a Tasks panel section (runs +
  Stop, inbox rows with Open session / Mark read / Run now, the schedule list
  with next run + switch) and the same section on a page of the main area
  (`AutomationsPage`, App's `scheduledOpen`; owner 2026-11-13: it
  was a dialog): Back in the TopBar, docks off, the session behind it covered
  for attention; any session put on screen, Customize, a comparison or Open
  beside replaces it, and every door that puts
  the chat or another page on screen goes through App's `closePages`; doors:
  the sidebar's row (always the page), ⌘K's inbox entry, a started issue queue
  (`src/scheduled-page.test.ts` pins it), a sidebar group (Inbox + unread count), ⌘K entries, an editor dialog, a
  `notify_done` notification (`notify_limit` for limits), and the app's
  turn-finished notice skips run sessions (`isAutomationSession`). **Reusable
  door**: `AutomationRunner.start(RunSpec{source, source_id, name, prompt,
  profile_id, workdir, mode, budget_ms, branch, title, trigger, meta})`
  returns `{run, done}`; rows carry `source` / `meta` so another feature can
  add its own runs. Each run leaves a session; the sidebar folds a space's
  quiet run sessions (any session an inbox row names, not running, nothing
  wanting a look, not the open one) into one "Scheduled runs · N" node
  (`session-row.ts spaceEntries(list, isRun)`, App's `runSessions`; the
  node never goes behind the old sessions' line), so an
  hourly task doesn't push the person's sessions down; nothing is deleted.
  Settings → Reset keeps automations, workflows and project checks (and
  projects). Branch folders of one repository are made one at a time
  (`gitops::worktree_lock`), so two runs at once no longer pick the same name
  (`branch_folders_made_at_once_all_succeed` fails 3/3 without the lock).
  Known rough edge: Stop
  from the chat / Running list ends a run as "Finished" with the partial reply
  (only the inbox Stop and the time limit mark "Stopped"). Dev:
  `?automations` seeds an OpenCode coding-plan account and results;
  `window.__automationClock.offset += ms` plus a `focus` event moves time.
  Verified: logic under five `TZ` values, 18 Rust tests (real claude / codex
  commands built from the turn's settings copy carry `--permission-mode plan`
  / `-s read-only`, the mark is one-shot, interactive-only accounts refused at save, arm
  and send), 50 Playwright checks. Not verified: a real account's run,
  `send_message` hooks with a real CLI, hidden-window timer throttling (WebKit
  / App Nap; the focus/visibility tick covers the return), a real worktree run
  from the UI, Windows at runtime, OS notification delivery.
  **The page is cards since 2026-11-27** (the owner's approved draft,
  `ScheduledPage.tsx` + pure `lib/scheduled-cards.ts`; the Tasks panel keeps
  the compact `AutomationsSection`). Tabs: Tasks · Results (unread count) ·
  Ready-made. Tasks = a "Running now" card per running run (EdgeLight round
  it, the agent face working, the session's live step from
  `useRunningTurns`, Open session + Stop top right, a progress bar across the
  card: the time so far against the median of that task's finished runs, or
  the 30 min run limit with none, held under 95%, never a sweeping shimmer:
  a CLI gives no percentage), then the tasks grouped by folder (project name +
  path), each a card worn by a helper agent (`agentIndexFor(id)`, same face
  every time; working / error / idle), its schedule, account, mode, the last
  seven runs as bars (newest right), the next run with a 13px ring after the
  time, and one switch. Run now, Edit and Delete are in the card's context
  menu (owner: no play button beside the switch); a click on the card edits.
  No rules lines on the page (owner: "Yalnızca Renviel açıkken" is in the
  editor's terms and the site). Empty = a centred card (face, "Schedule your
  first task", one line, Add a new task + See ready-made tasks) with the
  ready-made cards below. While there is no task (and no result) the top bar has no
  New button and there is no Results tab (owner: the middle invites it). Ready-made = six templates (`TEMPLATES`, words in
  `auto.tpl.*`), only "Fix failing tests" on a branch; picking one opens the
  editor filled in (`openEditor(…, true)`), never saves by itself. Top bar:
  search + filter (show all / on / paused / can't run, account) on Tasks, and
  New task ▾ (set it up yourself / from a ready-made task). The issue queue's
  section sits above the tasks at page density (hidden when empty). Motion
  (`.sched-*` in styles.css: cards rise in, bars grow, hover lift, the empty
  face floats, the step slides in) stops under `data-motion="reduce"`.
  `?demo` seeds five tasks with past runs (dev/mock-automations.ts). Tests:
  `scheduled-cards.test.ts`.
- **Token budgets for unattended work** (2026-12-09; `lib/budgets.ts` pure
  + `budgets.test.ts`, `lib/budget-store.ts`, `components/BudgetUi.tsx`,
  words `bud.*` in `locales/budgets.ts`). All off by default; every field has
  a one-line hint and reads "200k", "1.5M", "1,5M", "250000" or "250.000"
  (`parseCap`; at least 1k, empty = none). (1) **A scheduled task**:
  `token_cap` (per run) and `day_token_cap` (per day) on `Automation`
  (automations.rs, `Option<u64>` serde default + skip, clamped like
  `normalizeCap`; an older file reads unchanged; settings-import keeps them).
  While a run has a cap or a daily budget is set, the runner polls
  `running_turns` every 5 s (`watchTokens`; no budget, no polling) and
  `enforce` checks too; past the cap the turn is stopped like the time limit
  (`stopOnTime(act, "tokens")`, same grace) and the row ends "stopped",
  reason `tokens`, also when it had to be given up on. A task whose runs
  today reach its day cap is skipped at its slot (`dueAutomations` reason
  `daybudget`). **Run now is a person's click and is never
  held by a budget.** (2) **The daily budget for all unattended work**
  (Settings → Usage, `renviel-budgets` in localStorage: Settings lives in
  model.rs): today's tally (`renviel-unattended-usage`, per local day, kind
  and id, 35 days kept) plus what running runs used so far. Scheduled runs,
  the issue queue's runs and workflow steps count and are held; goal-loop
  turns count (`GoalDeps.onTurnTokens`) but the loop keeps its own budget.
  Reached: slots are skipped (`daycap`, read), the queue ends with "token
  budget" (`QueueEnd "budget"`, start returns reason `budget`), a workflow
  step nobody clicked pauses (Retry step sends it); ONE unread inbox row a day
  (`source: "budget"`, `source_id` = the day) and a line over the tasks
  (Scheduled tasks page, Tasks panel) with **Lift for today**
  (`liftedDay`); the next local day starts from nothing. (3) **A workflow**:
  a cap per run in its editor (`workflows` map in the same prefs, keyed by
  id; Settings' `Workflow` is model.rs's). Each step's tokens
  (`stepUsage`: the turn records after its own request, a review's second
  opinion) add up on the run; past the cap the steps left are not sent, the
  run ends "stopped" with `endReason: "tokens"` (Tasks panel line + a
  toast), and a running step is stopped once its live count passes it. The
  tally is fed when a run or step ends, from its turn records
  (`usageOf`: in + out, else the reply-length estimate; cost = `turnCost`),
  so the tally has no history from before this version. `?demo` seeds caps, a
  month of tally and a workflow.
  **Review fixes, 2026-12-09.** (a) **Said once, outside the inbox**: what
  was already said today lives in the prefs (`noticed`: `"budget"` for the
  daily notice, `"daycap:<id>"` / `"daybudget:<id>"` per task; only today's
  entries kept; `RunnerBudget.told` / `tell`), never searched for in the
  inbox, so Clear and the 200-row trim can't bring the notice back. A task
  a budget skips leaves ONE row a day (the first slot; `daybudget` unread,
  `daycap` read); later slots that day only move `last_run_at` in memory
  (the backend moves it only with a run's record; after a reload the one
  slot that passed is decided again and is already told). (b) **A
  workflow's live count can't leak**: the watcher's cleanup clears
  `wf:<sid>`, and a step's tokens reach the day's tally even when its card
  was dismissed while the turn ended. Run steps are watched whenever the run
  has a cap OR a daily budget is set (`WorkflowBudget.daily`); a review
  step's second opinion isn't in `running_turns` (main.rs), so it counts
  when it ends. (c) **Settings → Usage** lists a scheduled task's use from
  disk: the inbox rows (`api.automationRuns`, which carry `tokens` /
  `cost_usd`) and their sessions' turn records between the run's start and
  end (`taskUsageFromRuns`), merged with the tally per task and day taking
  the larger of each (`mergeUsage`: the tally keeps what Clear took, the
  inbox knows runs from before the tally or from another window). Workflows,
  the queue and the goal loop come from the tally only. (d) **Settings →
  Data** carries the daily budget and the workflows' budgets: export writes
  `budgets: { daily_cap, workflows }` (`budgetsFile`), import stages it
  (`readBudgetsFile` / `importBudgets`), Reset stages "no daily budget"
  (`resetBudgets`; the workflows stay with their caps); written on Save.
  The site's data page says the budgets and the tally are kept in the app's
  own storage. Not verified: a real CLI turn stopped at its
  budget (tests + the browser mock only).
- **Verification gate and goal loop** (`check.rs`, `lib/check.ts`,
  `CheckUi.tsx`; `lib/goal-loop.ts`, `goal-loop-driver.ts`, `GoalLoopUi.tsx`;
  2026-10-03). The check is a command Renviel runs, never one the MODEL can
  fake. **Gate**: a per-project command (`Settings.checks`, key
  `worktree.origin ?? repo` else `workdir`, `norm_path` and its TS twin;
  `{command, auto}`; blank = no check; `check::clean` on save) that Renviel
  runs, never the model: the command is read from settings by session id and
  `run_check_now` never takes one from the webview. Non-Windows `/bin/sh -c`,
  Windows `cmd /D /S /C "chcp 65001>nul & …"` via `raw_arg`, in the session's
  folder, in its own process group, null stdin, stdout+stderr on ONE pipe
  (true interleaving), a 10-minute limit (group TERM, KILL after 2 s), ANSI
  and `\r` cleaned, the last ~20 KB kept cut at a line start with `[earlier
  output cut]` (2 KB on a passing check), leftovers still holding the pipe
  after 1.5 s killed. The pid sits in `RunEntry`, so Stop, a second Stop and
  quit reach it. With `auto`, `run_turn`'s wrap-up calls `check::after_turn`
  after the post checkpoint and before save and `done` (not for cancelled /
  limit / error turns, read-only mode or second opinions) and stores
  `TurnMeta.check`; the check's time is not in `duration_ms`, and an auto
  check delays `done` (the queue and the next turn wait). `run_check_now` is a
  pseudo-turn (claim, `Tool{check}` event, `Done`), refused while a turn runs.
  UI: a footer chip with the output, "Send to the agent" (composer only:
  nothing is sent by itself), "Run again" (latest turn), a Changes-panel row +
  dialog to set it up, a once-only "Set up a check…" offer, History badges, a
  Tasks sub-row, the working line "Running check · cmd". **Goal loop**: armed
  per session by the person (composer chip, `/goal`) and started by their own
  send; the check is forced on for the loop (`set_check_forced`, in memory,
  cleared at window start). `nextGoalStep` (pure) ends it on: a pass (wins
  over every bound), max turns (default 5, the first counts), the token budget
  (default 2M, `>=`), a stall (two turns without file changes; no checkpoint =
  unknown, not a stall), a usage limit or error (never retried, never an
  account switch), Stop, a message the person types, session delete, account
  change, no check result, or a follow-up that couldn't be sent.
  Interactive-only accounts never loop (`goalBlock`, the backend, and per
  step). Follow-ups go through `App.sendTo` with the wait registered BEFORE
  the send; an epoch stops a stale drive acting on a restarted loop; the queue
  dispatcher skips a session whose loop runs. State is in memory (a restart
  ends a loop). Kill switch `GOAL_LOOP_ENABLED` (`lib/features.ts`): Anthropic
  announced on 2026-05-13 that `claude -p` / Agent SDK use would move to
  separate API-priced credits and paused it on 2026-06-16 with advance notice
  promised, and loops would be the first thing to feel it. Not built: ⌘K
  entries, a Settings list of checks, the check in the handoff note. Verified:
  25 real-shell Rust tests (exit codes, stream order, cap, timeout kills a
  sleeping group, TERM-ignoring command, leftovers, stdin, Stop via the pid,
  wrap-up wiring), pure and engine tests with mutation probes, the browser
  mock (`dev/mock-check.ts`). Not verified: Windows at runtime (cmd quoting,
  chcp, taskkill), a real `run_turn` (event emission), real accounts.
