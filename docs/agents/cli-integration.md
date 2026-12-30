# Codex and Claude integration details

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **A warm Codex app-server per account: not built** (measured
  2026-11-26 on codex-cli 0.172 against `fake-responses.py`, median of 8):
  spawn → `initialize` 47 ms, → thread ready 55 ms (resume 61), → `turn/start`
  accepted 57 ms (64), first text from an instant model 85 ms (89). A real
  model's first output takes seconds, and the median `first_ms` of this Mac's
  own Codex turns was 323 ms: the process's share is far below the third set
  as the bar, so per-turn processes stay.
- **Codex over `codex app-server`** (`src-tauri/src/codex_rpc.rs`): every
  Codex turn runs through it (JSON-RPC over stdio — the protocol came from
  `codex app-server generate-ts` on codex-cli 0.157.1) unless Settings →
  `settings.codex_live` (default on; its Settings → Advanced switch was
  removed 2026-10-18 — a saved `false` still applies) is off,
  and Supervised (perm `supervised`) always does. Why: `codex exec --json`
  prints an agent message only once it is COMPLETE, so nothing showed until
  the whole answer was written; the app-server streams it
  (`item/agentMessage/delta` → TextDelta, the reasoning summary
  `item/reasoning/summaryTextDelta` → ReasoningDelta, a further summary
  part = a paragraph) — measured 2026-09-29 with a fake model that writes
  for ~2s: first text 0.18s vs 2.3s, and the process ends 10ms after the
  turn vs 370ms (exec's shutdown). `main::rpc_spec` picks it;
  `engine::build_app_server_command` (same home / env / MCP as
  `build_command` via `finish_command`; extra dirs, live web search and the
  Windows sandbox as `-c`), stdin piped to `codex_rpc::spawn_writer`.
  `Driver`: initialize → initialized → thread/start | thread/resume
  (`cli_session_id` — also threads `exec` began: checked) → turn/start
  (text + localImage input, model, effort). **`codex_rpc::policy(perm)`**
  gives each permission mode the sandbox / approvalPolicy / reviewer that
  `exec`'s flags mean (workspace-write → workspace-write + never; full-auto
  → + on-request + `auto_review` = `--approve-for-me`; plan / read-only →
  read-only + never; danger-full-access → never; supervised → untrusted +
  user). `exec` is told `approval_policy="never"` in every mode but Full auto,
  first turns and pictures too: left unnamed, codex 0.180 takes on-request with
  its automatic reviewer, which can let a command out of the workspace. A
  `codexErrorInfo` that ends in `LimitExceeded` is a usage limit whatever its
  text says. Plan differs from Read only by the turn's text alone (2026-12-10:
  they were the same turn): `main::with_plan_note` puts `CODEX_PLAN_NOTE`
  (change nothing, answer with a plan) in front of each Plan turn, `exec`'s
  too, never a `/compact`. Codex's own Plan collaboration mode is an
  experimental `turn/start` field (experimental opt-in, a named model, and it
  sticks to the thread) and `developerInstructions` stick to the thread too,
  so neither is used. The engine test `codex_policy_matches_exec_flags` ties it to
  `build_command` and the sandbox behaviour was compared on the real binary
  (write inside the folder passes, outside is refused in workspace-write,
  read-only refuses both, full access allows both — same as exec). Only
  Supervised waits for approval requests; every other mode DECLINES them
  at once (exec can't ask) with an Info row saying so. A refused handshake
  (initialize / thread / turn start error, or a binary that doesn't know
  `app-server`) of an unattended turn is held back
  (`Driver.handshake_error` → `AttemptResult.rpc_failed`, no error shown)
  and `run_turn` runs the same turn with `exec`; Supervised reports it.
  Notifications map to the exec StreamEvents (commandExecution → `command`
  row, fileChange → `file_change` with its diff, "(declined)" marks a
  refused one, turn/plan/updated → Plan, tokenUsage → Usage once per
  request (deduped by the thread total) + Context, `warning` → Info, a
  failed turn/completed → classify_error once; `exec`'s transient
  `{"type":"error","message":"Reconnecting... 2/5 …"}` is an Info row, not an
  error, since a stopped turn kept it as its error). Rollout files are written
  as with exec (token_count / turn_context — the post-turn scrape reads
  them unchanged). The app-server doesn't exit after its turn: once
  `turn/completed` arrives the runner closes stdin (it exits 0) and kills it
  after `APP_SERVER_EXIT_GRACE` (5s). **Supervised**: server requests
  `item/commandExecution|fileChange/requestApproval` (and v1
  `execCommandApproval` / `applyPatchApproval`) → `StreamEvent::Approval`
  (command title = the parsed actions, `body` = the exact line incl. the
  wrapping shell; file = paths + the diff captured on `item/started` /
  `patchUpdated`, kept per (thread, item) for every thread: a sub-agent's
  edit asks with its own thread id, and its item ids repeat the parent's,
  seen on codex-cli 0.172.0; an edit whose changes never arrived, or an
  empty one, is DECLINED with an Info row, never a blank "(files)" card);
  `answer_approval(session, id, accept|acceptForSession|decline)` sends the
  response (v1: ReviewDecision), `serverRequest/resolved` → `ApprovalDone`.
  MCP elicitations are declined, other requests get a JSON-RPC error. MCP
  tools are NOT pre-approved on a Supervised run (`apply_mcp` treats it like a
  read-only turn: no `default_tools_approval_mode`), so Codex declines their
  calls there — by design, a pre-approved server would let text the agent read
  call it with the person's token without a card.
  Chat: `ApprovalCard` (Allow / Allow for this session / Deny, scrolled
  into view), WorkingLine says "Waiting for your approval"; App notifies
  (window unfocused), chimes with `notify_sound` and toasts with Open when
  the session isn't on screen. Verified 2026-09-29 without an account:
  `src-tauri/scripts/fake-responses.py` (a fake Responses API; codex
  0.157.1 offers `exec_command`; `-` = answer only, `FAKE_DELTAS` /
  `FAKE_DELTA_MS` stream it, `FAKE_REASONING=1` adds a reasoning summary,
  "RUN: <cmd>" in the prompt picks the shell command) + the ignored tests
  `codex_rpc::tests::real_app_server` (`RENVIEL_FAKE_RESPONSES=http://127.0.0.1:18777/v1`:
  turn 1 = new thread, the command waits and runs after accept; turn 2 =
  `thread/resume` in a FRESH app-server, refused → `declined`, doesn't
  run, the turn still answers) and `real_app_server_streams`
  (`RENVIEL_FAKE_RESPONSES_STREAM`, server `FAKE_DELTAS=8 FAKE_DELTA_MS=40
  FAKE_REASONING=1 … 18815 -`: an exec-made thread resumed by an
  unattended turn streams text and reasoning before the turn ends;
  `RENVIEL_CODEX_BIN` points both at another binary). Recheck after a codex
  update — done 2026-10-01 on 0.159.3 (npm latest): the generate-ts diff
  against 0.157.1 is a `promax` plan type, two new error kinds
  (`flexUnavailable`, `tooManyDenials`) and plugin / thread-items types,
  nothing the driver reads, and both tests pass. Not verified: a real
  account's turn (auth refresh, the auto reviewer) and Windows at runtime.
  **A restarted window re-attaches** (a reload, a crashed webview). It used
  to forget every running turn: nothing showed as running and a supervised
  turn's approval cards were gone, so the turn waited for an answer nobody
  could give. Now `Pending` keeps the card it showed
  (`codex_rpc::pending_cards`, numeric request order) and App asks
  `resync_turns` once its agent-event listener is registered: one
  `turns-resync` event `{turns: [{session_id, approvals}]}` (second opinions
  excluded) → `markRunning`, the cards merged with `lib/live.ts
  withApprovals` (never a card twice) and the avatar's balloon (or a toast,
  attention.md) for a session not on screen. The event goes out under the running lock, which `RunGuard::drop`
  takes before a turn's `done` is emitted, so a `done` always arrives after
  its turn's resync and can't leave a session "running" for good (lock
  order: only running — delete_session takes store → running). What
  streamed before the restart isn't replayed; it lands with the persisted
  reply. Checked in the browser mock (`?resume`) and on the real binary
  (`real_app_server` asserts the waiting card can be asked for).
- **Steering a Codex turn** (`codex_rpc::steer`, command `steer_turn`; the
  queue's "Steer" button beside "Stop and send now"): a message typed while
  Codex works joins the RUNNING turn through `turn/steer` (params `threadId`,
  `expectedTurnId`, `input` as turn/start's; answer `{turnId}`) instead of
  waiting for it to end. The driver keeps `(thread id, turn id)` from the
  `turn/start` answer and the `turn/started` notification (cleared at
  `turn/completed`), `steer` sends a request with a `steer-N` string id and
  BLOCKS (≤15 s) on Codex's verdict, so a refusal (a review or compaction turn
  can't be steered, the turn just ended, an older codex) reaches the person as
  a toast and the message stays queued; an accepted one comes back as
  `StreamEvent::Steered` — the runner puts it among the turn's rows as a
  `user` message of kind `steered` (`model::STEERED_KIND`; the persisted
  transcript groups a turn's steps before its reply, so it sits there,
  chronological among the steps) and the chat shows it live. A steered row
  belongs to its turn (`model::is_steered_at` / `lib/requests.ts`; older
  sessions' plain user rows count when they sit after a step of a turn that
  began at an earlier user row's time): no rewind point (the menu, `/rewind`
  and History leave it out, `rewind::preview` / `apply` refuse it with
  `rewind:not-a-request`), no History entry, and the turn's images, sources,
  deploys, plan, the status grouping's latest turn, the handoff note's last failure and
  a plan seed's reply reach past it to the turn's request. Search, export, the
  message rail, the handoff's later requests, replay and retry still read it
  as the person's message. Only app-server turns (Live answers on, or Supervised); the button
  hides for queued messages with attachments (text only). Probed on the real
  app-server (0.155.1 / 0.157.1): `expectedTurnId` is required, the answer
  `{turnId}` takes ~1 ms and string ids work, a refusal is code -32600 (`no
  active turn to steer`, ``expected active turn id `X` but found `Y` ``,
  `cannot steer a review turn` with `activeTurnNotSteerable`); a steer NEVER
  interrupts — the stream, a running command and a pending approval carry on;
  Codex then records the text and sends the next model request of the SAME turn
  after `item/started` + `item/completed` `userMessage` echoes (ignored by
  `item_events`, so no duplicate row). Race at the turn's end: a steer sent in
  the last milliseconds after the final answer (2–4 ms) may be accepted and
  echoed without a further request — Codex then reads it with the next turn
  (9/50 and 4/50 in a hammering probe; from ~5 ms it is rejected and the toast
  says so); a human click rarely lands there, so it isn't detected. Verified:
  `codex_rpc::tests::real_app_server_steers` (`FAKE_DELTAS=20 FAKE_DELTA_MS=150
  python3 src-tauri/scripts/fake-responses.py 18932 - <log>`: accepted,
  `Steered`, the stream goes on, one `Done`, the model's next request lists the
  text among the user messages). Other providers have no equivalent: Claude's
  stream-json input could queue messages but needs a warm process per session
  (not built).
- **Steering a Claude turn (experimental)** (`claude_steer.rs`; Settings →
  Advanced → Claude Code, `claude_live_steer`, default OFF, read when a turn
  starts; `src-tauri/scripts/probe-claude-steer.py` rechecks all of it offline
  after a Claude update). The Steer button's rule for BOTH Codex and Claude is
  one function, `lib/steer.ts canSteer({running, provider, settings})`. On:
  `run_turn` builds the command with `engine::build_command_in(…, true)`: `-p`
  with no positional prompt plus `--input-format stream-json` and piped stdin
  (`build_command` is a thin wrapper and a test pins the argv of both paths;
  the default path is untouched). `run_attempt` gives stdin to
  `claude_steer::Steering`: the prompt is the first stream-json line (with a
  `uuid`), stdin stays open for ONE turn and closes at the first `result`; the
  CLI then exits by itself, and what it already read still runs, as a
  follow-up turn if needed. `steer_turn` (any Claude session) refuses empty
  text, a `/command` (the CLI runs it after the turn, unfolded), a finishing
  turn and a first prompt that was never acknowledged; otherwise it writes a
  line with a fresh `uuid` and `priority:"next"` and waits ≤5 s for the
  `command_lifecycle` `queued` frame (12–40 ms) before returning Ok and
  emitting `Steered` (a user row among the turn's steps, like Codex). With no
  frame it withdraws the line by uuid (`cancel_async_message`:
  `cancelled:true` → error, stays queued; `false` → taken → Ok), so a message
  never runs twice; an older CLI without the frames is refused with an
  explanation, never sent blind. Lines are built only with serde_json (a
  malformed line or a missing role kills the CLI). Second opinions never use
  it. Probed on claude 2.1.278 (offline: fake API, throwaway HOME,
  `sandbox-exec`): the line shape
  `{"type":"user","message":{"role":"user","content":[{"type":"text",…}]}}`;
  in this mode the argv prompt is ignored; a line written mid-tool lands in
  the model's NEXT request of the same turn as a system message ("The user
  sent a new message while you were working: …") with ONE `result`; several
  steers arrive in one message; a fold has no `result` of its own; a message
  that finds no turn running, a late one (after the last model request began),
  a `/command` or `priority:"later"` starts a follow-up turn with its own
  `init` and `result`; `"now"` aborts the running tool (never used); stdin
  must be closed or the CLI waits forever; SIGTERM to the group → exit 143
  with no strays. It combines with `--resume`, `--include-partial-messages`,
  `--allowedTools`, stdio and HTTP `--mcp-config` and
  `--permission-prompt-tool` (a steer written during an approval wait runs
  after the tool). The fold, `priority`, lifecycle frames and
  `cancel_async_message` are undocumented and may change (checked with
  2.1.278). A fold waits for the current tool call or subagent; a late
  steer becomes a follow-up turn while its row still says "added to the
  running turn". The runner's text-block fix applies to Codex too: `Steered`
  no longer ends the text block, so the repeat check still drops the full
  message after its deltas. Windows: the prompt is no argument in this mode
  (no newline / 8191-char limit); shim resolution is unchanged. Imported
  terminal sessions skip `queued_command` attachments, so imported history
  lacks steers. `fake-anthropic.py` has `DELAY:[ms]` / `PACE:[ms]`. Verified:
  the probe (11 scenarios), unit tests, three ignored real-binary tests (a
  fold with one result, exit 0 and cancel; a late message becoming a
  follow-up; Ask mode through Renviel's own approval endpoint) and the UI in
  the browser mock. Not verified: a real account's turn, Windows at runtime,
  the Tauri window, auto-compaction mid-turn, other Claude versions.
- **Claude approvals — "Ask"** (`claude_approvals.rs`): `claude -p` can't ask,
  it denies whatever needs a go-ahead, so Claude's "Ask — confirm each action
  before it runs" was a promise it couldn't keep. The CLI hands its permission
  prompts to an MCP tool (`--permission-prompt-tool
  mcp__renviel-approve__approve`); Renviel serves that tool itself over MCP's
  streamable HTTP: ONE loopback listener per app run (std thread, 127.0.0.1,
  random port, loopback peers only; 64 connections at once, each request
  read within one 20 s deadline that every read, even inside a line, waits
  only the rest of, and past 64 the oldest connection that hasn't shown a
  known token yet is closed for the new one, so silent local peers can't keep
  the CLIs out), a random token per turn in the URL path
  (`/mcp/<token>`) of a 0600 config file under `~/.renviel/tmp` (never argv),
  appended to the turn's command as a second `--mcp-config` (the CLI merges
  both: checked with two stdio servers) by `run_attempt` when
  `main::claude_asks(perm, unattended)`: "Ask" always, and "Accept edits"
  while a person is there (since 2026-10-10: it approves file edits only, and
  `-p` silently refused the rest, so a web search ended as "not permitted" with
  no card; an automation / issue-queue run keeps the refusal, a card would
  hold it). On 2.1.289 "Accept edits" also lets plain file commands in the
  folder (`touch`, `mkdir`) through by itself; other commands, WebSearch and
  WebFetch ask (the ignored real-binary test covers both modes). On 2.1.326 and
  2.1.332 (probed 2026-11-26) it also lets `cp`, `mv`, `rm` and
  `rm -rf <dir>` inside the folder run with no card; a line that sets a
  variable (`FOO=1 ls`) asks; in "Ask" (`manual`) every one of them asks. MCP
  servers stay pre-approved there. By its changelog (not probed) every `mv`
  asks since 2.1.340, so an unattended "Accept edits" run is refused it, and
  since 2.1.347 a read-only command with shell syntax (`$`, brackets) asks too.
  "Ask" passes `--permission-mode manual` explicitly: claude 2.1.289 starts a
  flagless `-p` turn in `auto` and never calls the prompt tool (found
  2026-10-10 by `probe-claude-steer.py`; rerun it after a Claude Code update). "Auto" gets
  no prompt tool (`claude_asks` is false for it), so what Claude's check
  won't approve is refused, never asked: its description says so
  (`provider.permDesc.auto`, 2026-12-10; it promised that unusual actions
  still ask). **What was refused is named** (2026-12-28): the result line's
  `permission_denials` become one info row (`StreamEvent::DeniedCalls`,
  `main::denied_calls_notice`, at most 12), and an Auto turn Claude says it
  didn't check says so. A run nobody watches gets `--permission-prompts none`
  from 2.1.259 on (`known_version`): the model hears at once that nobody can
  allow it, instead of trying again. An account where Auto refuses or goes
  unchecked was not seen. A
  `tools/call` (arguments `{tool_name, input, tool_use_id}`) becomes an
  `Approval` card (Bash = command + the model's description; Edit / MultiEdit
  / Write / NotebookEdit = a diff; anything else = kind `tool`: name + input
  JSON) and the HTTP request waits for `answer_approval` — or for the end of
  the turn (`ApprovalsGuard` → `unregister` drops the senders → deny) —
  exactly like a supervised Codex card, `resync_turns` included
  (`pending_cards`). Answers: allow = `{"behavior":"allow","updatedInput":
  <the input>}`, deny = `{"behavior":"deny","message":…}` in one MCP text
  block with `isError:false` (probed on 2.1.278: any malformed answer, an
  empty one, a JSON-RPC error or `structuredContent` is denied; the call is
  given up after 300 s of no answer unless the server's own `"timeout"` says
  otherwise — `MCP_TOOL_TIMEOUT` does NOT lift it on 2.1.278 / 2.1.289, so the
  approval endpoint's config carries `"timeout"` = 24 h (`APPROVAL_TIMEOUT_MS`),
  and a card whose call the CLI dropped (connection closed, or a
  `notifications/cancelled`) is removed and can't be answered; `interrupt:true`
  would abort the run).
  "Allow for this session" is remembered in memory per session
  (`ALLOWED`, `session_rule`): edits inside the session's folder, every
  WebSearch, WebFetch of the same host, else the very same tool call;
  it ends with the session (`forget_session`). Not asked at all: what the
  user's own allow rules (`permissions.allow`, which "Use my CLI setup"
  mirrors) let through, and read-only Bash / Read inside the folder. User MCP
  servers are NOT pre-approved on an Ask run (no `--allowedTools` for them:
  `apply_mcp` gates Claude `default`), so each distinct MCP call shows a
  `kind: tool` card. A Bash command longer than 4000 characters
  (`MAX_SHOWN`, what a card shows) is refused outright — it could hide its
  harmful part after the cut — and the model is told to split it; so is any
  other non-file tool's input past 4000 characters as JSON (`too_long_to_show`;
  AskUserQuestion excepted), shorter inputs are shown whole. Lock order: the turn's
  lock is never held while touching the running map (`resync_turns` takes
  running → turn). Verified offline on the real claude 2.1.278 with
  `src-tauri/scripts/fake-anthropic.py` (a fake Messages API; directives
  `RUN:[cmd]`, `WRITE:[path|text]`, `EDIT:[…]`, `SAY:[…]`, `/err…/` prefixes)
  and the ignored test `claude_approvals::tests::real_claude_asks_through_the_http_endpoint`
  — run it under `sandbox-exec` with `(deny network-outbound)` except
  localhost, the CLI otherwise tries api.anthropic.com unless
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`: allow → the command runs,
  decline → it doesn't and the turn finishes, for-the-session → the same call
  isn't asked twice. Not verified: Windows at runtime, a real account's
  turn. The same channel could carry mid-turn steering one day
  (`--input-format stream-json` + `--permission-prompt-tool stdio` speaks the
  SDK's control protocol: `control_request` / `can_use_tool` on stdout, a
  `control_response` on stdin) — not built.
- **Asking over ACP: OpenCode, Copilot, Grok Build** (`acp_agents.rs` over
  Antigravity's driver, 2026-12-28). `opencode run`, `copilot -p` and `grok -p`
  can't ask: a step that needs a yes ends the turn, is turned down or
  cancelled. So a turn a person WATCHES in an asking mode (`Agent::of`:
  OpenCode `default`, Copilot `ask`, Grok `default` and `edits`) runs over the
  CLI's own ACP server (`opencode acp`, `copilot --acp --stdio`, `grok agent
  stdio`) and the question is the same `Approval` card; every other turn,
  unattended ones too, keeps the headless command. Both keep a conversation
  under one id, so it moves between them. "Allow for this session" is kept by
  Renviel, never written into the CLI. What asks is each CLI's own rule:
  OpenCode's default asks for `.env` reads and steps outside the folder only;
  on Grok the web and the MCP servers in the account's config stay
  pre-approved, and commands that only read, `mkdir` and `touch` never ask. The model and the effort of a resumed Grok session go through
  `session/set_model`; an effort it refuses is an info row, not an error.
  **Modes without asking**: Copilot `read` =
  `--available-tools=view,grep,glob`; Grok `read` = `--tools
  read_file,grep,list_dir --deny MCPTool`, `edits` unattended = writes inside
  the folder, no commands. Renviel's own tools don't reach a read-only turn of
  Copilot, Grok or Pi. An asking mode can't run an automation
  (`automations::asks_for_approval`) and holds back the automatic check
  (`check::confirms_commands`, Grok `edits` too). Tried offline on OpenCode
  1.19.6, Copilot 1.0.129, Grok 1.0.116 and 2.0.25 against a stand-in model,
  and with signed-in accounts on OpenCode, Copilot and Grok 2.0.25 (allow,
  decline, a resumed session). An account GitHub doesn't let use Copilot CLI
  gets a 403 (`COPILOT_NOT_ALLOWED`). On Windows with the stand-in model: the
  same three, a stop while a card waits and while a command runs.
  **What a question leaves out** (`acp_agents::questioned`, `plain`): OpenCode
  asks about a path outside the folder the same way for a read and a write, and
  may ask before it reports what the call is given. So the question is laid over
  the call's own report and waits for it (`too_early`, 2 s at most), and what is
  remembered for the session names the kind of call. Only a call reported as
  `execute` is drawn as a command: an MCP tool may have an input called
  `command`. "Allow for this session" covers a whole MCP server only where the
  tool's name says for certain which server it is (Grok's `server__tool`);
  Copilot's covers that very call.
  **OpenCode's subagents**: its ACP server drops a subagent's question and the
  turn hangs. `opencode_asks.rs` watches the process' own HTTP server (a port
  and a password of this turn's) while a `task` runs and declines those, as
  `opencode run` does; the chat gets a row.
  **Grok's own config**: `[ui] permission_mode = "always-approve"` ran every
  step without a question, headless turns too. Every mode but Full access now
  passes `--permission-mode default` (before `agent`; `session/set_mode` doesn't
  undo it). Checked offline on 1.0.116, 1.0.122, 2.0.25 and 2.0.31.
  **Grok's subagents** (2026-12-30): their words ran into the answer. Over ACP
  their updates carry a session id of their own: only their calls and questions
  are taken (`antigravity.rs on_update`). A headless turn doesn't mark them, but
  the model can't speak while a `spawn_subagent` call waits for its result, so
  what is said in between is dropped (`grok_stream::SubagentWords`). Not solved:
  one started in the background of a headless turn (1.x's default; 2.x when the
  model asks for it) still shows in the answer. Grok can even print both in one
  message, and guessing would cost real answers.
- **Live text from Copilot and Grok Build** (`live_text.rs`, 2026-12-28):
  Copilot's `assistant.message_delta` / `reasoning_delta` and Grok's
  `--include-partial-messages` (passed from 1.0.116 on, `known_version`) are
  shown as they come; the whole copy of the same block that follows is
  dropped, a subagent's pieces are ignored. `engine::cli_version` asks a CLI
  its version once per file; `known_version` only reads that, so building a
  command never waits.
- **Codex's Persistent** (2026-12-28; `Settings.codex_persistent`, off by
  default, Settings → Advanced → Codex): GPT-6.3 Astra lists `persistent`
  beside its levels, one turn that goes on past the request with a 24-hour
  budget. It is no level here (`ModelInfo.persistent`, never in `efforts`):
  with the switch on it is a row of its own under the levels
  (`AccountModelPicker`, `lib/models.ts persistentAllowed` / `runsPersistent`).
  `engine::effort_for_model` lets it through only as the session's own pick,
  on a model that lists it, over the app-server; never as a Settings default,
  through `exec`, in an unattended run, a side run or a fork, and an import
  can't turn it on. It doesn't follow the chat to another account or into a
  plan's new session, and "Continue automatically after the reset" clears it
  before it sends. Switched off, the next turn is back at the model's default
  (0.180.0, offline and with a Plus account). There a one-line request ended
  in 7 s like any other, and an interrupt ended a `sleep` at once; how long a
  large one runs was not tried. A wait Codex chooses (`sleep` item) is a row,
  "Codex is waiting 12 min".
- **Live web search for Codex**: `Session.web_search` → `-c
  web_search="live"` (exec: after `-m` / effort, so `exec resume` has it
  too; app-server: at start). NOT the top-level `--search` (`codex --search
  exec`): it isn't forwarded to `exec`, so the request's `web_search` tool
  stayed `external_web_access:false` — the offline cache — and the
  "Web search" switch did nothing (checked on codex-cli 0.157.1 with the
  fake Responses API, which logs the tool spec: `--search` false,
  `web_search="live"` true, `web_search_mode` false = not a key). Without
  live search a question that needs current data (weather) took 6–11
  SEQUENTIAL searches, 41–85s.
  Off = codex's own default (cached). Live search also OPENS pages: the
  app-server's `webSearch` item carries an `action` (search / openPage /
  findInPage), shown as `web_search` ("searched …"), `web_open` ("opened
  <url>") and `web_find` ("looked for "x" in <url>") — exec left those
  rows with an empty query.
- **Question card** (`claude_approvals.rs` AskUserQuestion,
  `QuestionCard.tsx`, `lib/questions.ts`, `answer_question`). Probed on
  claude 2.1.289: with an MCP permission tool the CLI offers
  AskUserQuestion (without one, plain `-p`, it doesn't); the call reaches
  the tool with `input.questions`, and an allow whose `updatedInput` adds
  `answers {question text: label}` reaches the model as "Your questions have
  been answered…". So only Claude **Ask** turns can ask. The card is an
  `Approval` of kind `"question"` with the questions as JSON in `body` (the
  resync, notifications, attention badge and session windows treat it like
  any card); answers: labels joined with ", " for a multiple choice, the
  person's own words win, unknown questions / empty answers dropped, 2000
  characters each; Skip / Esc = `answer_approval(decline)` → a deny the model
  can work with. **Codex** (`codex_rpc.rs`, wired 2026-10-10, nothing triggers
  it yet): the server request `item/tool/requestUserInput`
  (`ToolRequestUserInputParams`, experimental, codex-cli 0.160.0
  `generate-ts`) becomes the same card; `AgentQuestion` gained `id` (Codex's
  question id: answers go back under it; Claude has none and keys by text,
  as before), `allow_other` (Claude always; Codex `isOther` — the model is
  told not to list an "Other" option because "the client will add" one, and
  Codex sets `isOther: true` on its questions; a question without options is
  words only) and `secret` (`isSecret` → a password field, never logged or
  stored by Renviel; Codex's own rollout keeps the tool output). The answer =
  `{answers: {<id>: {answers: [..]}}}` (`codex_rpc::answer_question`, via
  `answer_question`, which emits `ApprovalDone`); Skip = `{answers: {}}` —
  the documented empty response; a JSON-RPC error reaches the model exactly
  the same (`{"answers":{}}`, probed). Every turn a person watches shows it,
  not only Supervised: a question grants nothing, unlike an approval; an
  unattended run (`TurnSpec.unattended`: automations, the issue queue) gets
  `{answers: {}}` at once + an Info row, never a wait. `pending_cards` /
  `resync_turns` / `serverRequest/resolved` treat it like an approval card.
  Probed 2026-11-26 on codex-cli 0.172.0: the app-server offers
  `request_user_input` to the model in the default mode without any feature
  flag (the request's tools: exec_command, write_stdin, request_user_input,
  view_image, multi_agent_v1, the goal tools, web_search), so the card is
  reachable whenever the model chooses to ask; `exec` never offers it
  ("not supported in exec mode"). `thread/sample` is in the app-server
  protocol only as experimental (`generate-ts --experimental`, 0.180.0): nothing to use for side questions.
  Before that (probed on 0.160.0 against fake-responses.py
  `ASK:`) it came only in its Plan collaboration mode (`turn/start`
  `collaborationMode: {mode: "plan", …}`, needs `experimentalApi`) or with
  `--enable default_mode_request_user_input` (a Codex feature flag); in both
  the request arrives, `isBlocking: false`, and the turn waits for the
  answer. Renviel turns on neither. Codex's
  MCP tool approvals do NOT come this way on the app-server: they are
  `mcpServer/elicitation/request` with `_meta.codex_approval_kind:
  "mcp_tool_call"` (probed with an MCP server and `CALL:
  mcp__probe/ping`), still declined. Mock: `ask me` (Claude), `ask codex`
  (ids, an options-only question, a secret one).
- **Agent features beyond tool calls** (2026-10-11; four parallel pieces, each
  verified against the REAL binaries offline with the fake servers — the ignored
  tests named below — and none against a real account).
  **Claude's task list** (`task_list.rs`): current Claude models (Opus 5.5 /
  Sonnet 5.5 on 2.1.289) are offered NO task tool, so the plan card — which only
  followed `TodoWrite` — stayed empty. The CLI's own gate: `Task*` need
  `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`, `--allowedTools`/`--tools` naming one, or an
  older model; `TodoWrite` only with `CLAUDE_CODE_ENABLE_TASKS=0`. Main Claude
  turns set that env var (`TurnGuards.task_list` / `Settings.claude_task_list`,
  default ON, Settings → Advanced; ~2k tokens of tool definitions per request;
  side runs don't). No flag or allow rule: the four tools raise no approval card
  in any permission mode. `parse_claude` makes `TaskCall` / `TaskResult` (no tool
  row); the per-attempt `TaskBoard` applies a result to its call (a task's id
  exists only in TaskCreate's result) and emits the usual `Plan` snapshot (create,
  update incl. `deleted`, blockedBy → `PlanItem.blocked`, list replaces, get
  upserts). The list belongs to the CLI session (`$CLAUDE_CONFIG_DIR/tasks/
  <session id>/`); a resumed turn's board is seeded read-only from it. Tests:
  `engine::tests::real_claude_task_list_reaches_the_plan`,
  `claude_approvals::tests::real_claude_task_list_tools_need_no_card`.
  **Claude background work, status and skills** (`claude_tasks.rs`,
  `claude_commands.rs`, `BackgroundTasks.tsx`, `lib/notice.ts`): in `-p` the CLI
  stays open after `result` while background work runs, so `system/task_*`,
  `background_tasks_changed`, `status`, `compact_boundary`, `api_retry`,
  `permission_denied` are read; `Tracker.observe` (runner, Claude only) folds
  them into a live `tasks` card and `background_wait` ("Waiting for background
  tasks (N)…" from the model's `result` to the end). A backgrounded `Task` /
  `Agent` call's tool result is only its launch: the subagent ends with its task
  notification (a bug fixed: the card said "done" while it ran). Compaction and
  refused tools persist as `system/info` rows whose `detail` JSON `{code,…}` is
  worded by `noticeText` (en/tr), suppressed for refusals in Ask turns (cards
  answer those). `init` skills/commands are kept per account
  (`~/.renviel/claude-commands.json`) and shown in the `/` menu minus
  `claude_commands::DENIED` (commands that change settings, permissions, loops,
  terminal-only). A message starting `/word` goes to the CLI bare
  (`build_turn_prompt`): a command expands only as the first words, so custom
  instructions, mention preambles, the seed and the pending note wait for the
  next ordinary turn. Test: `real_claude_background_tasks_and_commands`. Not
  verified: `Monitor` (not offered by this build), `is_backgrounded` patches,
  `tool_use_summary`.
  **Codex items** (`codex_rpc.rs`): `collabAgentToolCall` (v1) and
  `subAgentActivity` (v2, `--enable multi_agent_v2`) drive the live `agents`
  card keyed by the agent's THREAD id (model call ids repeat across threads); an
  agent's own thread notifications become `SubagentStep` / `SubagentDone` and never
  finish the parent turn; `agentsStates` of a send call is the state BEFORE
  delivery and isn't read as an outcome. Notices become `Info`: compaction (item
  or deprecated `thread/compacted`, one row), review mode, goal status changes
  (never the token counter), `model/rerouted` ("asked for X, ran on Y"), model
  verification, auto-review outcomes, hooks that blocked / failed / warned,
  deprecation / config / guardian warnings; MCP elicitations stay declined, with
  the server's message. Each of these carries a `{code, …}` detail (`goal`,
  `goal_cleared`, `review_mode`, `review_warning`, `review_strict`,
  `review_verdict` with the action as `{kind, …}`, `hook`, `hook_prompt`,
  `model_rerouted`, `verification`, `deprecation`, `config_warning`) that
  `lib/notice.ts` words in the UI's language; the objective, a hook's output,
  a warning's summary/details, model names stay verbatim as vars (a hook run
  without an event name sends `event: ""` and reads "A Codex hook …"), and an old row
  without a detail shows its stored English line. **`Info` events were never stored or drawn before**:
  `run_attempt` now keeps them as `system/info` rows (once per text, 40 a turn,
  shown after the turn) — which also surfaces codex exec error-item notes
  and codex `warning`s (and surfaced Amp's permission denials until Amp was
  removed, 2026-11-26) — and `turn_holder` keeps a notice
  from carrying the turn summary. An active Codex goal auto-continues turns
  server-side; Renviel closes the server at the first `turn/completed`, so it
  isn't supported (a product decision). Test: `real_app_server_sub_agent`.
  **Browser MCP and screenshots** (`mcp-catalog.ts group:"browser"`,
  `McpDirectory.tsx`, `agent_images::mcp_result_images`,
  `scripts/fake-mcp-image.py`): the directory's top section "Give the agent a
  browser" holds `playwright` and `chrome-devtools` under a one-line lead (its
  safety box was removed on the owner's call, 2026-10-22; what it said still
  holds: Claude Ask / Accept edits show a card per call, and unattended
  third-party runs (only Claude, Codex and Pi accounts take one) and
  read-only runs get `McpApproval::Off`, complete on those three and a best
  effort on the other CLIs, whose own settings and plugins load servers too). Both lines carry `--isolated` (no saved
  sign-ins; old lines are `legacy`, so an install without it is offered Update).
  Codex MCP images are wired: app-server `mcpToolCall` and exec `mcp_tool_call`
  carry `result.content[]` MCP blocks `{type:"image", data, mimeType}` (probed on
  0.155.1), read into a `RawImage` on the call's id (kind sniffed, ≤8 per call,
  SVG refused); Claude's `[Image: source: …]` note after a picture is no longer
  output. Tests: `real_claude_mcp_screenshot_reaches_the_runner`,
  `real_app_server_mcp_screenshot`. Not verified: the real Playwright / DevTools
  servers, other CLIs' MCP image shapes. **Not built (product decisions)**:
  starting a Codex goal or a Codex review from Renviel, Claude's Chrome
  extension (`--chrome`; headless support unverified), the CLIs' own computer
  use (Claude Code's only in its TUI; Codex's only outside its CLI — Renviel's own tools are under
  "Computer use"), agent teams, voice.
- **Provider CLI facts** (verified 2026-09 against --help / official docs):
  codex `--approve-for-me` exists only on `exec` (resume uses `-c`, no
  `--add-dir`): resumed Full auto turns pass what it expands to —
  `approvals_reviewer="auto_review"` + `approval_policy="on-request"` +
  `sandbox_mode="workspace-write"` (exec rejects approval requests) —
  and extra folders as `sandbox_workspace_write.writable_roots=[…]`, an empty
  list too, plus exec's own `-C <session folder>` before `resume`: codex 0.172
  restores the folder and roots a thread began with (0.169 didn't), so a
  session moved to another folder kept working in the old one and a removed
  extra folder stayed writable. The app-server gets the roots as `turn/start`'s
  `sandboxPolicy` (its `-c` doesn't replace a resumed thread's roots, on any
  version). Probed on 0.155.1, 0.169.0 and 0.172.0, 2026-11-26;
  claude `--permission-mode` ∈ acceptEdits|auto|bypassPermissions|
  manual|dontAsk|plan, `--effort` ∈ low…max; copilot `--additional-mcp-config` needs
  `@<path>` for files (bare = inline JSON);
  opencode `--variant` silently ignores an unknown name; qwen (removed
  2026-11-26): positional prompt is headless (-p deprecated), `-o
  stream-json` is Claude-shaped, resume `--resume <id>`, free Qwen OAuth
  ended 2026-04 (API key / Coding Plan);
  grok (official Grok Build) uses `GROK_HOME`, `grok login`, and
  `--output-format streaming-messages-json` (Claude-shaped; plain
  `streaming-json` has its own event set); kiro-cli (removed 2026-11-26)
  had no `--model` (settings chat.defaultModel), `--trust-tools` names
  read/grep/glob/… (no `ls`), login db =
  `<data dir>/kiro-cli/data.sqlite3`.
- **macOS PATH**: Finder/Dock launches get launchd's minimal PATH, so
  `main::inherit_login_path` merges the login-shell PATH (`$SHELL -lic`,
  3s cap) + common tool dirs (~/.local/bin, homebrew, volta, bun, pnpm,
  newest nvm) into the process env before anything spawns — otherwise
  npm CLIs aren't found and `#!/usr/bin/env node` shims can't find node.
  Settings → Models shows a missing CLI as a neutral "not installed" (with
  npm command / install guide) unless the provider has a signed-in account.
