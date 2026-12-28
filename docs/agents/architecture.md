# Architecture

Moved verbatim from `AGENTS.md` (Architecture) on 2026-11-26; the index is in `AGENTS.md`.

## Architecture

- `src-tauri/src/main.rs` — Tauri commands + per-turn process runner. Each user
  message spawns the profile's CLI in headless mode (e.g. `codex exec --json`,
  `claude -p --output-format stream-json`,
  `pi --mode json`). Providers with `streams_json()` (all of them now)
  emit NDJSON parsed into normalized `StreamEvent`s (`agent-event`); the
  plain-text path (one buffered agent message) served kiro, and
  `replay_prompt` (the recent transcript inline, no resume flag) kiro and
  qwen: both removed 2026-11-26, the buffering code is unused.
  A failed Claude-shaped `result` goes through `result_error_text` (the
  CLI's result / error / errors / subtype — never a provider name: grok once
  showed "claude turn failed"); assistant API-error lines
  (`is_api_error_message` / top-level `error`, the `<synthetic>` message)
  are skipped on every Claude-shaped CLI — the `result` carries the error.
  The others go through the defensive `parse_agent_json` (opencode/copilot/grok
  shapes). Generic-provider events may carry the session id on EVERY line
  (opencode `sessionID`) — `parse_event` extracts it via `generic_session_id`
  AND still parses content; never early-return on the id key.
  `parse_agent_json` also surfaces embedded usage (`generic_usage` →
  Context/RateLimits from part.tokens / data.usage / rate_limits shapes).
  Resume: codex `resume`, claude `--resume`, opencode `-s`,
  copilot `--session-id`, grok `-r`, pi `--session`,
  antigravity ACP `session/resume`; none replays the transcript now.
  `run_turn` = orchestrator (prompt build, post-scrape, persist; one
  silent retry only when `retry_safe` — JSON-streaming provider, nothing
  produced, no cli session/agent text, not a usage limit; a plain-text CLI,
  whose tools run silently, never retried: kiro was the last, removed
  2026-11-26). `run_attempt` (spawn + consume)
  drops the CLI's own `Done` (a successful one only clears the attempt's
  earlier errors); only `run_turn` / `second_opinion` emit
  `done`, after persisting and dropping the RunGuard (an early done let
  queued sends hit a still-claimed session). A non-zero exit without an
  error event runs the whole stderr through `is_limit_message`
  (kiro, removed 2026-11-26, reported only there); stderr gets `STDERR_GRACE`
  (2s) after exit, and so does stdout since 2026-11-26 (`next_or_gone`,
  `STDOUT_GRACE`: a CLI that exited while a job it started kept its output
  open held the turn until Stop). stdout and stderr are read BY BYTES (`lossy_lines.rs`,
  also sign-ins, `mcp_test`, the installer, listings): a line that isn't
  UTF-8 comes through lossily, where `lines()` ended the reading — the turn
  then hung on a full pipe until Stop, or a limit printed on stderr went
  unseen (2026-10-22). An empty CLI session id is none (`non_empty_id`, the
  runner, `parse_claude`): grok signed out prints `""`, and every later turn
  ran `-r ""`. Commands come from `build_run_command_off` (on a blocking
  thread; the account's own lock first (`account_files_lock_unless`: a Stop
  ends the wait, and `run_attempt` starts no CLI for a stopped run), the
  keychain read (`with_token_read`), then fresh `mcp_servers` under the global
  `mcp_files_lock`, briefly — a plugin install on one account no longer holds
  every other account's turns).
- `src-tauri/src/engine.rs` — binary resolution (`settings.bins[provider]`
  override → `<tools_dir>/node_modules/.bin/<candidates>` incl. `.cmd`/`.exe`
  shims → PATH (`which`; Windows `search_path`) → VS Code extension dirs)
  and provider-specific CLI args + event parsing.
- `src-tauri/src/catalog.rs` — model catalogs behind `list_models`. codex
  `debug models`, opencode `models --verbose` run AS
  the profile (home_envs + profile_env, billing/auth env stripped like
  `build_command`, own process group, 20s cap, output used only after exit
  0) — never list with the global login.
  pi `--list-models` as the account (the services in its auth.json:
  provider/model slugs, thinking levels for models that think).
  **Claude and Grok list live too (2026-10-10)**; `Provider::static_models`
  is only their fallback (Copilot still uses it). Claude:
  `claude -p --input-format stream-json --output-format stream-json --verbose
  --strict-mcp-config`, cwd `~/.renviel`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`,
  one control request line on stdin (`{"type":"control_request","request_id",
  "request":{"subtype":"list_models"}}`, then `initialize` in the same process
  if that one is refused: "Unsupported control request subtype"), the
  `control_response`'s `response.response.models[]` read, stdin closed (the
  CLI exits by itself in ~20 ms; killed with its group after 1 s; 10 s cap).
  Both subtypes answer on 2.1.278 and 2.1.289 in ~0.3 s with no login and no
  model call. `parse_claude_models`: `value` = the slug (`opus`, `sonnet[1m]`,
  a full id), `displayName` / `description` as they are, `supportedEffortLevels`
  (Haiku has none); the "default" entry is NOT a row (the pickers have Auto) —
  it marks the row with the same `resolvedModel` as `ModelInfo.cli_default`;
  after the CLI's rows comes each alias's `resolvedModel` as a row of its own
  ("Opus 5.5" = `claude-opus-5-5`, named by `claude_id_name` from the id, with
  the alias's levels), so an id saved from the old list stays a listed model.
  A placeholder row is no model (2026-12-10, `placeholder_model`): 2.1.326
  listed `cc-update-required-1` "Opus 5.5 (disabled)" ("Update to 2.1.280+
  to use Opus 5.5") and the picker offered it; a slug starting
  `cc-update-required` or a name ending "(disabled)" is left out when parsed
  and when a saved list is read (`saved::get` / `saved::all`).
  Grok: `grok models` (exit 0), the `* id (default)` / `- id` lines after
  "Available models:"; each model's levels from `catalog::GROK_MODEL_EFFORTS`
  (2026-10-21: grok 1.0.41's own catalog, undocumented, gives grok-4.6
  low…xhigh and grok-4.5 low…high, while every model used to get the flag's
  none…max set, three or four levels the model ignores; `npm run model-watch`
  compares the table with the installed CLI), an unknown id low / medium / high
  (a level the model doesn't list fails the turn). Grok 2's `default` is its
  Auto: alone it means the list couldn't be read, and is no list.
  Names and levels then come from the CLI's own copy of the account's list
  (`catalog::grok_details`, 2026-12-25: `$GROK_HOME/agent-host/models_cache.json`
  in 2.x, `models_cache.json` in 1.x; undocumented, another shape changes
  nothing), because they depend on the plan: a free account's 2.0.25 lists only
  Grok 4.7, with one level, and ignores `--effort`, so its effort isn't adjustable. 2.x
  lists other makers' models on plans that include them; not checked with such
  an account, nor its `[fast=true]` ids (a typed id is sent as it is).
  **No effort that does nothing** (2026-10-21, probed against the fake APIs):
  Claude Code 2.1.289 lists Haiku with no levels, and its `--effort` leaves
  Haiku's request byte-for-byte the same (a fixed thinking budget), so the
  picker says "this model has no effort setting" instead of hiding the section;
  the Claude fallback list gives Haiku none too. Codex sends `reasoning.effort`
  for every level it lists (`ultra` = xhigh / max plus automatic delegation,
  per its own catalog). Copilot refuses an effort on `auto` (its own error):
  `auto` takes none. With no model picked, `applied_effort` checks the level
  against the CLI's default model (or every listed model's common levels), as
  the picker does, so a Settings default no listed model takes isn't sent.
  Not verified: which non-auto Copilot models take an effort (only the signed-in
  account's model list says, and a level a model refuses fails the turn).
  **Hand-kept lists and `npm run model-watch`** (`scripts/model-watch.mjs`,
  2026-10-10): Copilot has no list command, so its `static_models` are kept
  by hand from the CLI's own package: the ids
  `copilot help config` prints under its `model` setting (+ `auto`; 1.0.129's
  32 since 2026-12-22, Mythos among them: the plan decides what an account can
  run). That help lags behind: `kimi-k3` and `mai-code-1.1-flash`, retired
  2026-12-18, are still in it and left out here (GitHub's changelog and its
  supported-models page say what is gone), so model-watch names those two. An
  id saved from an older list is still sent as it is. The
  script reports when they, the Claude / Grok fallbacks, the effort flag sets
  or `pricing.ts` no longer match: see Pre-release checks. It edits nothing.
  **Last good list** (`catalog::saved`, `~/.renviel/model-catalogs.json`, key
  `<profile id | ->:<provider>`): every non-empty list a spawned CLI printed
  (codex, claude, grok, opencode, pi) is saved with
  `cli_version_key` = the resolved binary's real path + size + mtime (no
  spawn); a read that fails or is empty answers with it when the key still
  matches, else Claude / Grok fall back to the static list and the others to
  nothing. Live always wins (no background refresh); until it has answered a
  view shows the kept list (`last_models` → `catalog::last`, no spawn;
  `lib/models.ts watchModels`, not after a new sign-in in this run), so the
  composer's button names its model from the first moment; `delete_profile` and the
  duplicate merge drop a profile's entries. Verified: parser tests on the
  captured answers of both Claude versions and Grok 1.0.41, and the ignored
  `catalog::tests::real_claude_lists_its_models` / `real_grok_lists_its_models`
  under `sandbox-exec` with outbound network denied (headers hold the
  commands): a throwaway signed-out profile, both subtypes, exit 0 after
  stdin closes, no `oauthAccount` written. The listing is NOT silent on the
  network: the CLI sends its own `HEAD /api/hello` reachability check to the
  API host (no credentials, seen on a local listener; it answers the list
  with the network denied). A test started from inside Claude Code inherits
  `CLAUDE_CODE_*` / `ANTHROPIC_*` (the first probes wrote that session's
  account into the empty home): the test strips them. **Not verified**: a
  signed-in account's list (plan-dependent rows such as 1M context) and what
  the CLI sends then, `grok models` signed in (more rows, another format) or
  whether it calls the network, Windows at runtime (stdin pipe through the
  shim-resolved `node`, `taskkill`; an npm `.cmd` shim's mtime as the version
  key).
- `src-tauri/src/store.rs` — JSON persistence under `~/.renviel/`
  (profiles.json, settings.json, account.json, sessions/<id>.json).
- `src-tauri/src/handoff.rs` — deterministic handoff note (no LLM call):
  `render_handoff(session, from, latest_resent)` → `[Handoff]` line naming
  the previous agent + account, Task (the first request, up to 2000 chars
  with its line breaks), Later requests (EVERY later request, ≤500 each),
  Earlier replies (each request's last reply, oldest first, ≤300 each, the
  one quoted at the end left out), Files changed so far (up to 40, folded
  across turns like the Changes panel: "(new)", "(deleted)", added then
  deleted drops out; else file-writing tool rows), Recent commands (8, with
  "(exit 1)" / "(failed)" from the CLI's own outcome), Last failure (the
  latest turn's failed project check, else its last failed command that no
  later run of the same command fixed: the output's last 800 chars in a
  fence, colours out), Open plan items (12), the previous agent's last reply
  (1500, line breaks kept), "It stopped with" (400). Owner, 2026-10-22:
  minimum loss at the switch; the budget went from 1800 to 6000 chars
  (≈1.5k tokens, once per switch). The latest request is left out only when
  it is resent with the note (switch & retry, second opinions); a manual
  switch or fork seed rides on a NEW message, so it stays in. The tail
  (last reply, stop reason, closing line) is reserved first; the rest
  shrinks one rendering at a time by priority (task > later requests >
  plan > last failure > earlier replies > files > commands), never
  mid-line, and a shortened list says how many it left out. No filler, no
  transcript replay (the files hold the work). Second opinions get the
  same note as their context.
  Recent commands lose their shell wrapper (`unwrap_shell`: Codex's
  `/bin/zsh -lc "…"`). A Claude `/command` sent right after a switch goes
  as typed — Claude Code runs a command only as the message's first words —
  and the note becomes the pending note of the next ordinary turn
  (`main::split_silent_prefix` in `send_message`); a seed a bare first
  `/command` would strand moves there too (`keep_seed_for_next_turn`).
  End to end on the real binaries: the ignored
  `handoff_e2e_tests::real_handoff_codex_claude_codex` (Codex → Claude →
  Codex against fake-responses.py + fake-anthropic.py; header holds the
  commands).
  Previous agent = `previous_agent` (the `from` of the first switch
  divider after the latest request, else the session's profile). Copies in
  `~/.renviel/handoffs/<session>/<unix millis>.md` (never in the user's
  repo).
- `src-tauri/src/checkpoint.rs` — shadow-git snapshots per workdir in
  `~/.renviel/checkpoints/<sha256(workdir)[..8]>` (`GIT_DIR` + `GIT_WORK_TREE`
  + own index, `commit-tree` → `refs/renviel/<id>`, no hooks, default
  excludes, 30s timeout → `disabled` marker; `available()` avoids the macOS
  CLT stub dialog and remembers only a yes; without git the first turn of a run
  tells the main window once, `note_missing`, and git calls answer `git:missing`,
  which the Changes panel's foot words with the install step). Never touches the user's own `.git`. Diffs use
  `git diff -z` (the line format C-quotes paths with `"`, `\`, control
  chars). `verify(workdir, commits)` checks an EXISTING shadow repo (its
  recorded `workdir` + `cat-file -e` of pre/post; never creates one) before
  any undo or diff view; `verify_restore(workdir, commits, pre)` adds, for
  undo / rewind only, that the path still leads to the folder `pre` was
  taken of (`real_root`, 2026-12-02); added files are removed only for plain-component paths
  (`is_inside`), symlinks as links. The shadow repos hold a full copy of
  the folder (untracked `.env` / keys included), so they go with the last
  session that uses them: `delete_session_data` → `forget_unused`
  (`folders_of` = the session's folder, each turn's folder and extra
  folders), and every launch removes the ones no session uses
  (`prune_orphans`, on a thread). The same launch thread then prunes inside
  the repos still in use (`prune_refs`, core `prune_refs_in(dir, keep,
  cutoff, min_refs, prune_expire)`): `keep` = `referenced_commits` (every
  TurnMeta `pre`/`post` and `extra[].pre/post` of every saved session — one
  global set of hashes, forks share ids), and a `refs/renviel/*` goes only
  when its commit is in no session AND its committer date is older than
  `PRUNE_GRACE` (24 h — a running turn's `pre` or an undo preview's probe
  isn't saved yet; at launch nothing runs, so anything newer is younger than
  that). Repos with < `PRUNE_MIN_REFS` (50) refs are skipped; ≤ 64 repos and
  10 min per launch. Deleted in one `update-ref --stdin` transaction
  (`delete <ref> <old oid>`), then `reflog expire --expire=now --all` (if
  `logs/` exists) and `gc --quiet --prune=2.hours.ago` (120 s cap) with
  `GIT_DIR` = the shadow repo, `core.bare=true`, its own index (its objects
  count as reachable) — never the user's `.git`, only dirs holding our
  `workdir` marker. There is no snapshot lock: safety rests on only ever
  deleting unreferenced refs (gc never drops reachable objects) and the 2 h
  loose-object expiry, which protects a snapshot running meanwhile whose
  blobs/tree/commit exist before its ref; any git failure just skips that
  repo until the next launch. Space of a pruned commit's unique objects is
  reclaimed once they are older than 2 h (the next launch at the latest).
  Tested on a real temp repo (`pruning_keeps_referenced_and_fresh_checkpoints`).
  Not verified: Windows at runtime, gc racing a real concurrent turn.
- `src/` — React UI: Sidebar (profiles + sessions), Chat (messages, live
  stream, switch bar), EditorView (the code editor), Dock (the
  movable tool panels), TasksPanel (running work + workflows),
  SettingsModal.
