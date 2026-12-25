# Provider accounts, isolation and endpoints

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **An account's name** (2026-11-13): the UI never says
  "profile" for a provider account (code names keep `Profile`; browser
  profiles are another thing); Settings' pages are "Renviel account" /
  "Renviel hesabı" and "Provider accounts" / "Sağlayıcı hesapları" (the docs,
  the legal pages and Rust's messages say so too). Every place that shows a
  provider account names it through `lib/account-name.ts` (pure, no React;
  the transcript's list is `lib/accounts-context.ts`): `accountName` = a name
  the person gave as it is, an auto-named one ("Anthropic", "Anthropic 2") by
  its sign-in; `accountDetail` / `accountLine` / `accountCaption` /
  `providerAccountName` / `uniqueAccountName` take the list the account is
  shown among, so two auto-named accounts of one provider on one sign-in
  (personal + Team workspace) are told apart by their label (`hasTwin`).
  Stored messages keep their day's label; the chat, History and the switch
  divider resolve it with `stampedAccountName`. `src/account-name.test.ts`
  holds the rule. Mock: `?twins`.
- **Account groups in the sidebar start CLOSED** (owner 2026-11-13): the provider row and its account count show until the person opens
  one; folders start open; open / closed per group per viewer in localStorage
  `profileGroups` (`lib/sidebar-groups.ts`, a key stored only once toggled).
  Since 2026-11-26 the accounts are on the rail, not in groups: three
  marks in the providers' order, then "+N" (a menu of every account, each
  with its own menu, and Add account); a mark's menu names it, warns of a
  sign-in that ends soon (the mark gets an orange dot) and holds the row's
  old actions.
  No sidebar text under 11px (counts, "+N", `NAV_COUNT`; `sidebar-groups.test.ts`).
- **Profile** = provider + isolated home under `~/.renviel/profiles/<id>`.
  Providers with a dedicated config-home var use it (`CODEX_HOME`,
  `CLAUDE_CONFIG_DIR`, `COPILOT_HOME`, `GROK_HOME`, Pi's
  `PI_CODING_AGENT_DIR`, Antigravity's agent `GEMINI_HOME`; opencode uses
  `XDG_DATA_HOME`+`XDG_CONFIG_HOME`); everything else gets a full
  `HOME`+XDG redirect (`HOME_ISOLATION`). `home_dir: None` profiles are
  migrated away on startup — every profile is a logged-in isolated account.
  `account_hint` has one arm per provider (each reads its own login files;
  the old generic name-scan went with the last provider that needed it).
- **Use my CLI setup** (`setup_sync.rs`; Settings → Accounts, per account,
  OFF by default; `Profile.sync_setup`). An isolated home also hides what the
  person set up for the CLI in their real one — global instructions, skills,
  commands, subagents, permission rules, hooks — so a second Claude / Codex /
  OpenCode account used to start empty. With the switch on those are COPIED into the
  profile's home (a symlink needs a privilege on Windows, and a copy keeps
  working when the original moves) and followed: `build_run_command_off` calls
  `auto_sync` before every turn (throttled to 10 s per profile, under the
  account's own lock, a failure never stops the turn), "Sync now" forces it,
  switching off removes exactly what was copied. Mirrored: Claude
  `CLAUDE.md`, `rules/`, `commands/`, `agents/`, `skills/` + the settings.json keys
  `permissions.{allow,deny,ask,additionalDirectories}` and `hooks` (the
  allow rules make headless acceptEdits turns far more useful); Codex
  `AGENTS.md` + `AGENTS.override.md`, `skills/` (`prompts/` is not read by
  headless Codex, `$HOME/.agents/skills` is already shared); OpenCode `AGENTS.md`, `agent(s)/`,
  `command(s)/`, `skills/` (from `$XDG_CONFIG_HOME/opencode` into
  `<profile>/opencode`). NEVER: logins (`.claude.json`, `auth.json`),
  history, plugins (their records hold absolute paths), Codex `config.toml`
  (`forced_login_method` there DELETES auth.json on a login mismatch, a legacy
  `profile` key aborts every run, `model_provider(s)` redirect — probed) and
  `rules/` (Codex appends to it itself),
  and every settings key that can change authentication or billing: a copied
  `env` / `apiKeyHelper` would hand the account an API key behind
  `api_billing_guard`'s back (a test names the banned keys per provider).
  The copy's rules: tracked in `<home>/.renviel-sync.json` (a fingerprint of
  each original); Renviel only touches files it made, a file the profile
  already had is kept and reported; a missing source folder changes nothing
  (an unplugged network home must not wipe the copies); `permissions` arrays
  merge as original ∪ the account's own entries (`defaultMode` stays the
  account's), `hooks` is mirrored only when the account has none of its own;
  hidden folders (`.git`, Codex's bundled `.system` skills), `node_modules`,
  files over 2 MB and trees over 20 MB / 3000 files are skipped; symlinked
  skill folders ARE followed (`npx skills add` links them). Off by default on
  purpose: the pitch is isolation (a work account shouldn't silently get a
  personal CLAUDE.md). Cursor, Grok, Pi, Copilot and Antigravity aren't
  mirrored (their layouts weren't verified). Verified: unit tests for every rule, and
  `engine::tests::real_mirrored_instructions_reach_the_model` (ignored; the
  fake chat server with a log + the real opencode: a mirrored AGENTS.md is in
  the request, a plain profile's isn't).
- **Account depth** (2026-10-03; `lib/folder-account.ts`, `quota-warn.ts`,
  `quota-notify.ts`, `AccountQuota.tsx`,
  `FolderAccountDialog.tsx`). **Default account per folder**:
  `Settings.projects[<space key>].profile_id` (the space's own prefs entry;
  serialised only when set; Properties' save keeps it via `withProjectMeta`).
  A space's menu "Default account…" sets or clears it; the start view
  (StartView.tsx; the New session dialog before 2026-11-27) preselects it for the typed folder (`folderAccount`:
  exact key, else `dirKey` equality: separators, trailing slash, case for
  Windows paths); a space's "New session" / "own branch" items use it before
  the account last used there; with no folder account the Welcome card falls
  back to the most recently active session's account, else the only signed-in
  one (`welcomeAccount`). With nobody signed in it offers the signed-out
  accounts first (`welcomeSignedOut`: those with chats, the last used first,
  three at most, no custom endpoints). Preselection only: an explicit pick
  (`profilePicked`) wins, an account that is gone or has no `account_hint` is
  skipped silently, and the unticked "Use this account for new sessions in
  this folder" saves under `spaceOf(created session)` (worktrees file under
  their repo). Not wired: terminal-session import, issue → branch, Compare,
  the first-run tour (each has its own account logic). **Quota meters**: the
  account menu shows per account the tightest live window as a thin bar + "%
  left" (tooltip: every window, reset times, the snapshot note). The sidebar's
  account rows show NO meter and no provider mark (owner, 2026-10-10: the
  heading above them carries the logo, and a click opens Settings → Usage). Everything reads `Profile.quota` (snapshots, never a live call):
  `liveWindows` drops windows past `resets_at`, `tightestWindow` = the most
  used; an account with no data shows nothing, never a fake 100%. **80%
  warning**: `quotaWarning(profile, now)` (`QUOTA_WARN_AT = 0.8`) feeds
  a dot on the composer's Usage button (since 2026-10-25; the `QuotaChip`
  text "14% left · resets 17:40" beside the account button was removed) and
  `useQuotaWarnings` sends one `notify()`
  per `warnKey` (profile | window | reset minute) when `notify_limit` is on
  and the window is unfocused; the first look at launch only seeds the memory,
  so there is no notification for what is already over 80%. The wording states
  facts only: nothing suggests another account of the same provider as a way
  past a limit (a test greps the strings). A background session's `done` now
  calls `refreshProfiles()`. Verified in the browser mock (`?quota`,
  `?quota=climb`, `window.__mockSettings`) and unit tests. Not verified: real
  quota snapshots, real OS notifications, WKWebView/WebView2, Windows paths at
  runtime.
- **Env isolation**: besides `billing_env_vars` (stripped unless API
  billing is allowed), `auth_env_vars` (GH_TOKEN, CURSOR_API_KEY,
  CLAUDE_CODE_OAUTH_TOKEN, …) are always stripped so an inherited token
  can't override the profile's own login. Also always stripped (2026-10-22):
  `CURSOR_API_ENDPOINT` (it only sends the profile's own token elsewhere);
  Qwen's key, base-URL and model variables (`DASHSCOPE_API_KEY`,
  `BAILIAN_CODING_PLAN_API_KEY`, `OPENAI_*`…) were too until Qwen was
  removed, 2026-11-26. An endpoint account's
  token is read from the keychain BEFORE the store lock
  (`endpoint_token_present` / `token_read_for`; a locked keychain asked the
  person while every window's command waited on the lock). `api_billing_guard` (API-key
  accounts need Settings → Advanced "Allow API-key billing", a Pi account
  holding only API keys too) guards `send_message` AND `second_opinion`.
- **Custom endpoints** (2026-10-11; `endpoint.rs`, `model::Endpoint` /
  `Profile.endpoint`, `engine::endpoint_env_ops_for` / `codex_endpoint_args`,
  `EndpointDialog.tsx`, `providers.ts ENDPOINT_PRESETS`). A Claude Code or
  Codex ACCOUNT can run through another address (GLM, DeepSeek, MiniMax,
  OpenRouter, Bedrock…). The CLI is the vendor's own,
  unmodified; only where it sends its requests and what it signs them with
  change. **The record** is non-secret (`{preset, base_url, model, fast_model,
  plan}` in profiles.json); the TOKEN lives in the keychain
  (`provider-key:<profile id>`), never in a file, a log or the webview.
  **Claude Code**: `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN` (Bearer; the
  documented gateway pair), `ANTHROPIC_API_KEY` removed, the model variables
  (`ANTHROPIC_MODEL` / `…_OPUS_` / `…_SONNET_` from `model`, `…_HAIKU_` /
  `SMALL_FAST` / `SUBAGENT` from `fast_model`) and
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` (no telemetry or update ping to
  Anthropic for a third party's account). **Codex**: `-c model_provider=
  "renviel_endpoint"` + `model_providers.renviel_endpoint.{name, base_url,
  env_key="RENVIEL_ENDPOINT_KEY", wire_api="responses"}` on `exec` and
  `app-server` (arguments carry the URL only; the token is the env var), so the
  gateway must speak the Responses API. Both are in `cli_env_ops` — AFTER the
  strips, so the terminal and a turn can't drift apart. **Strips**: an exported
  `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` is stripped like the keys are
  (`billing_env_vars`, so unless "Allow API-key billing" is on): a subscription
  login's token must never follow it. Cloud switches (`CLAUDE_CODE_USE_BEDROCK`
  …) and model variables are NOT stripped for vendor accounts — they carry no
  Anthropic token and enterprise setups depend on them (a first version
  stripped them and would have broken those). An ENDPOINT account removes them
  (and the cloud base URLs) before setting its own, so a shell's Bedrock switch
  or `ANTHROPIC_MODEL` can't re-route it; its subagents use the main model.
  **Billing**: `auth_kind` = apikey, and `api_billing_guard` exempts an
  endpoint account for a PERSON's send (the form says it bills) but
  refuses when the token is gone from the keychain; a run nobody
  watches (automation, issue queue: `automations::gate` / `check`) needs
  "Allow API-key billing" too, since it spends a balance with no price shown.
  **A saved token follows only its own address**: `endpoint::token_decision` —
  re-pointing an account takes the token again (a compromised page calling
  `endpoint_configure` must not carry the stored one elsewhere). The token is
  in the CLI's ENVIRONMENT (as any key in env), so what the agent runs can read
  it: the form says to use a key with a spending limit. **Terms**: presets `zai` and
  `minimax` set `plan` (their keys are plan keys as often as pay-per-token and
  look the same): `interactive_only` / `interactiveOnly` — nothing on a timer,
  no workflows, compare or automations; OpenRouter, DeepSeek and Custom don't.
  Preset URLs were read from the vendors' own docs on 2026-10-11 (Z.ai
  `https://api.z.ai/api/anthropic`, DeepSeek `…/anthropic`, MiniMax
  `https://api.minimax.io/anthropic`, OpenRouter `https://openrouter.ai/api`);
  **Kimi's Claude Code address was not readable, so it goes in as Custom**; a
  test ties the preset list to the Rust one. **Validation** (`endpoint::
  parse_url`): https, or http for localhost / 127.0.0.1 / ::1 only; no
  userinfo, query, fragment, whitespace, `..`; plain host and port; ≤ 300; the
  token is one printable-ASCII header value ≤ 1000; models are one argv token.
  Saving sends nothing anywhere (no probe: the token is first used by a turn
  the person starts). **Elsewhere**: `list_models` answers the endpoint's own
  two names (the CLI's list is the vendor's); the Settings default model of the
  provider is never sent (`model_for_profile`); no CLI or list price is shown
  for its turns, only a price the person set (`TurnMeta.endpoint`,
  `turnCostInfo`); the account is named by its host;
  `endpoint_clear` removes record + token and the account is signed out. UI:
  Add account → "Use a custom endpoint instead…",
  the account row's menu and Settings → Accounts → "Edit endpoint". Verified:
  Rust unit tests (env order, strips, Codex arguments, model choice, URL
  forms), and two ignored real-binary tests against the fake servers —
  `engine::tests::real_claude_runs_through_an_endpoint` (claude 2.1.x: request
  at the endpoint's `/v1/messages`, `Authorization: Bearer <token>`, no
  `x-api-key`, the endpoint's model, a parent's exported base URL / key
  ignored) and `real_codex_runs_through_an_endpoint` (codex 0.155.1: no
  auth.json or config.toml, `-c` provider alone; fake-responses.py now logs
  `auth` and `model`). **Not verified**: a real gateway (OpenRouter, Z.ai,
  DeepSeek, MiniMax answered nothing here), Bedrock / Vertex / Foundry (not
  built: they need cloud credentials, not a bearer token), Codex through a
  gateway without the Responses API, whether a gateway's non-Anthropic models
  accept Claude Code's effort flag, the dialog in the real window, Windows at
  runtime.
- **Unattended runs, and who an account really is (2026-10-03)**:
  a session an automation or the issue queue made (any run record in
  `automation-runs.json` names it: `automations::is_run_session`) is NEVER sent
  again by "Continue automatically" (`dueResumes` `unattended`, the card row hides,
  `set_session_resume_at` refuses) and its armed turn never gets the project check
  (`check::after_turn(..., unattended)`: nobody asked for a command to run on a result
  the person never typed). A usage limit halts the issue queue whatever "stop on
  trouble" says (the box governs other failures). Settings imports arrive with every
  `checks[].auto` false, like automations arrive disabled.
  Automations "on their own branch" go through `allow("worktree")` in the editor, when
  enabled and on save; a branch run that finished with no files deletes its session
  (`deleteSession(sid, false)`: a commit or dirty folder keeps it). `truncate_session`,
  `switch_provider` and `set_session_workdir` refuse while a turn runs, like fork / undo;
  a second undo adds to `pending_note` (`add_pending_note`). `providers.ts vendorOf` = whose
  subscription an account spends: the account's own provider, except that Cursor and Grok
  Build are one (one company's products; owner, 2026-12-25). The usage-limit card, the
  question before a switch, the picker's warning, compare, workflows and diff review ask it;
  its value is only compared, never shown. Texts for the pair name both products
  (`app.switch.sameCompanyLimit`, `chat.accounts.sameCompanyLimit`, `chat.quota.whyNotOther`).
  An OpenCode or Pi account signed in to the same company's service is still its own provider.
- Adding an account: `login_profile` writes a script exported with the
  profile's home env and opens it in a real terminal (OAuth needs a TTY) —
  `.command` + Terminal.app on macOS, an ASCII-only `.cmd` on Windows
  (`windows_login_script` + `windows_login_launch`; home/bin/hint arrive
  via env, see Platforms). The script runs `binary` +
  `Provider::login_args()` and echoes `login_hint()`.
