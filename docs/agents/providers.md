# Providers: sign-in, install, updates, per-provider notes

Moved verbatim from `AGENTS.md` (Gotchas (learned the hard way)) on 2026-11-26; the index is in `AGENTS.md`.

- **Usage reads must stay fast**: `profile_usage` asks the Codex CLI
  itself — `codex app-server` → `initialize` → `account/rateLimits/read`
  (documented; `engine::fetch_codex_usage`, 15s cap) — the CLI uses and
  refreshes its own sign-in. Renviel no longer reads the access token or
  calls chatgpt.com/backend-api/wham/usage (undocumented endpoint, token
  handling — dropped, 2026-09). A null app-server
  window is skipped (`codex_usage_windows`) — mapped, it became a fake
  0-minute "Session (0h)" window. `quota_live` is true only when that read
  returned windows this call (else the views show `quotaSourceNote`); the
  result is saved via `persist_usage_snapshot`, a compare-and-set against
  the profile as it was before the ≤15s read, so a turn's newer quota
  wins. Rollout scans (`profile_usage_periods`, the tray's totals; the old
  30-day `profile_usage_daily` went with the usage sheet on 2026-10-18) run off
  the UI thread (files in `~/.codex/sessions/` grow to GBs — NEVER scan them
  inline in a UI-blocking command): `engine::for_each_line_rev` reads backwards in
  8 MB chunks, capped at `SESSION_SCAN_CAP` (64 MB). Day buckets are local
  days (`chrono::Local`).
- **`rate_limits`/`token_count`/`model` are not in `codex exec` stdout** — they
  are only written to the rollout JSONL. Read them post-turn from
  `<CODEX_HOME>/sessions/**/rollout-*<thread_id>.jsonl` (search from file
  tail; `read_rollout_usage` runs in spawn_blocking and reads back only to
  the turn start). `token_count` records repeat the previous `info` —
  count one only when `total_token_usage.total_tokens` changed; quota =
  only `rate_limits` with `limit_id` "codex" (or none) and ≥1 window
  (Spark/premium buckets ignored). Claude transcripts repeat a message's
  usage per content block — count each API message once (message.id, else
  requestId); skip `<synthetic>`, sidechain and API-error lines. Context
  meter: `result.modelUsage` is a cumulative ledger (window only);
  occupancy = the main thread's latest assistant `message.usage`
  (internal `StreamEvent::ContextFill`).
- **Claude login on macOS lives in the Keychain**: Claude Code writes the
  OAuth token with `security add-generic-password`; `.credentials.json` only
  exists on Windows/Linux. Detect the login from
  `$CLAUDE_CONFIG_DIR/.claude.json` → `oauthAccount.emailAddress`
  (`main::claude_account`) — the file exists before login too, so only
  that key counts.
- **Login detection per provider** (checked 2026-09 against each CLI):
  codex `auth.json` (file store by default); claude `.claude.json`
  oauthAccount; opencode `opencode/auth.json`; grok `auth.json`; pi
  `auth.json` holding a service (pi writes `{}` first: `pi::account_hint`,
  label = the services' names; only API keys = `auth_kind` "apikey");
  antigravity `antigravity-acp/acp_token.json` (under
  GEMINI_HOME; the sign-in also waits for the agent's `authenticate` answer); copilot: the token is in the OS
  keychain, the login in `$COPILOT_HOME/config.json` — **JSONC** (it opens
  with `//` comments; plain serde failed, so no copilot login was ever
  detected — `read_json` strips comments via `strip_json_comments`)
  lastLoggedInUser/loggedInUsers `.login`, and `GH_CONFIG_DIR=<profile>/gh`
  stops a fallback to the global `gh` login. (Qwen's settings.json and
  Kiro's sqlite detection went with them, 2026-11-26.) Every login path
  (headless, .command, .cmd) applies `profile_env` and strips
  `auth_env_vars` exactly like turns do.
- **Sign-in flows**: headless (`login_headless`: codex, claude,
  copilot, grok, antigravity) spawn the CLI with piped output; `extract_url`
  (after `strip_ansi` — codex colors its device URL, some CLIs wrap OSC-8
  links) and `extract_device_code` feed `login-url` / `login-code`, shown by
  `SignInDialog.tsx` (below; for `login_manual_url` = claude there is no
  "open again", see Claude below). One tab per sign-in:
  `login_opens_browser` (all headless ones except antigravity, whose agent
  gets a no-op BROWSER, so Renviel opens the checked Google URL once; as
  of 2026-09) → we never open the URL too (that gave
  testers two tabs); opencode's
  `auth login` only prints "Go to: <url>". Headless success =
  `login_fingerprint` (hint + auth-marker contents + claude/copilot account
  fields) changed since the spawn, or exit 0 with a hint — old credentials
  alone don't count (so "Sign in again" works on an expired account);
  after the change the loop waits ≤10s while `account_hint` is still the
  bare "logged in" (a CLI may write who it is a moment after the token:
  killing it at the token left the account nameless); a
  **Claude is let finish** (found 2026-10-03 on a fresh install: the account
  showed in the sidebar, the first message said "Not logged in · Please run
  /login"): `claude auth login` writes the account to `.claude.json` BEFORE the
  token reaches the Keychain, so stopping it at the first fingerprint change
  left a named, signed-out account. After that change the loop now waits up to
  30s for the CLI to exit by itself (it ends once the token is stored). Not
  covered by a test (needs a real login); verify a fresh Claude account on macOS
  by `CLAUDE_CONFIG_DIR=<profile> claude auth status` right after Add account.
  A browser sign-in has
  15 minutes (`service_login::WAIT`), whichever CLI it is. When one ends well,
  its end-of-sign-in day goes; when `list_profiles` meets another person than
  the one the limits, credits and plan were read for (`Profile::readings_of`,
  kept while signed out), those go too (`readings_are_of`).
  retry kills the previous headless CLI of that profile
  (`headless_logins`). `login_in_app` (Renviel's own form, `login_profile`
  → "key") has no provider since Qwen's key form went (2026-11-26).
  Sign-in dialogs use `lib/layers.ts
  Z_SIGN_IN` (above the tour's `Z_TOUR`). A service picked for a new sign-in
  whose only account is signed out and has sessions signs THAT one in again
  (`providers.ts signedOutProfile`; its tile says "Signed out"): a second
  account beside it left its chats with one that can't send.
- **The sign-in window** (2026-12-24: signing in must not need a
  terminal; `SignInDialog.tsx`, steps and names in `lib/sign-in.ts`,
  `locales/sign-in.ts`, `SignInDots.tsx`, `DotCode.tsx`): one window for Add
  account, Sign in again, the install and the wait; App holds `signIn`
  (`{}` = pick a service, `{provider}` = picked in the tour, `{id}` = that
  account). Tiles by the account's name
  (ChatGPT, not Codex) → what to know → install if missing → the browser →
  done; it stays 624×418 with 32 px round every step, the tiles' marks sit on
  the dots' grid, and the dots run on unbroken behind everything, faint
  (owner: they were too strong and stopped at the logos). `Mark` sizes a logo
  by what is drawn of it. An account made there that never signed in goes when
  the window closes, one whose terminal was opened stays (it may still finish:
  App looks again on each return to the window for 15 min, `terminalMayEnd`);
  one whose name is in when the window closes is left to finish, and one a quit
  left empty goes at the next launch (`leftBehind`). "Use a custom endpoint"
  never turns a signed-out account with chats into an endpoint's. A sign-in
  that ends well makes the pickers read the account's models again
  (`lib/models.ts forgetModels`).
- **Grok's names** (checked 2026-12-25 on docs.grok.com, the sign-in page and
  the maker's announcement of 2026-11-30): the CLI is Grok Build (command
  `grok`), the company SpaceXSI, once xAI. The old names stay in
  `ProviderSpec.formerly`, so accounts an older build called "xAI" still
  count as auto-named. The Cursor
  app and its CLI were merged into Grok Build (their docs and prices lead
  there, a Cursor account signs in to it), so the account type "Cursor" went on
  2026-12-25 (**Removed providers**) and Grok Build is the only name in the app,
  the README and the site; the site's FAQ says what Cursor is called now. "xAI" stays where OpenCode
  and Pi list the service under that name. The maker's merged CLI is grok 2.x. In
  anything a person reads it is only "Grok Build" or "the new version", never
  "Grok Build 2" (2026-12-25). Its plans are Free, Plus, Premium, Super and Ultra now
  (grok.com/pricing; "SuperGrok" is on none of the maker's pages read, earlier plans go on as "legacy"), so the
  sign-in window says "Free or paid" and names no plan.
- **Grok 1 and Grok 2** (measured on 1.0.116 and 2.0.25, 2026-12-25; both
  work). Renviel installs 2.x since 2026-12-25 (`x.ai/cli/unified/install.sh` /
  `.ps1`; the address without `unified` still installs 1.x). `grok update` of a
  1.x without a channel stays on 1.x, so such a copy gets a button of its own (`cli_updates::new_line`,
  `Method::NewLine`: the same installer over it) in Settings → Models and one
  notice, never by itself, because every account signs in again; the end event's
  `sign_in` makes the window say so, also when the maker's own updater moved it.
  With automatic updates off the row keeps "Check and update" too (`cliStays`).
  On Windows the script fails with exit code 0 under `irm | iex`, so
  `installer::grok_installed` looks for `agent-host.exe` and gives its last lines. `engine::is_grok_2` tells them by the
  file the command leads to (`agent-host…` = 2; on Windows grok.exe the size of
  the `agent-host.exe` beside it), without running it.
  - Sign-in: both keep it in `$GROK_HOME/auth.json`, under different entries,
    and neither takes the other's (`main::grok_sign_in`), so after moving to 2
    the account reads as signed out until it signs in again. 2's page is
    Cursor's with "Continue with Grok" (`signIn.pre.grok2`), and it may show a
    code to compare (never to type). An account signed in by the config's own
    `auth_provider_command` counts too (`auth_command::session`). An exported `CURSOR_*` key, token or address is taken
    before the account's own sign-in, so they are stripped (`auth_env_vars`).
  - Stream (`grok_stream.rs`): tool names and results of its own, read into the
    rows the chat knows. 2 puts no numbers on its requests, so after a turn of
    several requests the context's fill is unknown: the ring goes and the side
    panel's Context names only the window.
  - An action that needs approval ends the turn with only the word
    `cancelled`; the chat says why and names YOLO (`NEEDS_APPROVAL`), or in
    YOLO the hook or rule that asked (`HOOK_NEEDS_APPROVAL`).
  - 2 ends the servers an agent left running when the turn ends (Dev servers
    in Renviel keep theirs), unpacks about 360 MB once into `~/.grok/runtime`,
    starts slower, and builds a plan it made without asking. Going back to 1
    loses the turns made with 2.
  - Checked with a real account on 2.0.25 (2026-12-25, macOS): sign-in, a
    reading turn, going on in the same session, the approval stop, YOLO with an
    edit, a command, Renviel's tools and a visual, stopping a running command.
    Not checked: a signed-in turn on Windows. Pictures didn't reach the model on
    a custom endpoint.
- **OpenCode and Pi without a terminal** (`service_login.rs`): they hold other
  services' accounts, so a searchable list comes first (`service_login_list`),
  web sign-ins above, API keys below. OpenCode = its own `opencode serve` on
  127.0.0.1 with a random password (`/provider`, `/provider/auth`, OAuth
  authorize + callback, `PUT /auth/<id>`); Pi = `pi auth login <service>
  [--api-key | --no-browser]` in a hidden PTY, success read from "Credentials
  saved to". A service with a short code shows the code first and opens the
  page on the click (Copilot, xAI); a page that wants a code pasted BACK isn't
  offered there, only in the terminal. Claude Pro / Max is never listed
  (Anthropic by key only). A key that needs it asks for "Allow API-key
  billing" in the same step (`switch`; in Pi every key does, a plan's too, and
  the words say which it is). A key and a browser sign-in of one service share
  an id in the CLI's file, so one replaces the other: `has` says what is there
  and the step warns. A key isn't tried against its service: the last step says
  it is saved, not connected. Any wait is an entry in `headless_logins`, so
  cancel, retry, removing the account and quitting stop it (`login_cancel`).
  Verified with OpenCode 1.19.6 and Pi 1.11.0 in empty homes
  (`the_real_clis`, ignored: `RENVIEL_OPENCODE_BIN`, `RENVIEL_PI_BIN`) and
  on Windows Server with the installed app (2026-12-24): every step, one page
  per sign-in, keys of 600 characters, nothing left running after Cancel; with
  real accounts on macOS (2026-12-24: all eight signed in, a message each, then
  every sign-in started and cancelled with nothing left behind). Two things that showed only there: a cancelled sign-in
  must stop the whole tree from both places that do it (`child.kill()` alone
  ended the npm shim first and the CLI under it went on), and a CLI may take
  over a minute to say its first word (`START`).
- **OpenCode is 1.x** (2026-12-28). OpenCode 2 is a rewrite with the same
  command name (npm `@opencode/cli`; Homebrew's `opencode` and opencode.ai's
  installer give it since September 2026), and Renviel can't run it: no `run
  --dir` / `--variant`, no `models --verbose`, no `serve --pure`, sign-ins in a
  database instead of auth.json, no `OPENCODE_PERMISSION` (a Plan run wrote a
  file), and a turn goes to the person's running background server, on that
  server's account. `engine::is_opencode_2` (by path, else `--version`) makes a
  2.x on PATH count as none, so Renviel installs its own 1.x beside it;
  `npm_spec` asks for `opencode-ai@1`; Homebrew's 2.x is never offered over a
  1.x (`cli_updates::same_line`). 1.x gets critical fixes only, no end date
  found. A 1.x can't open a data folder a 2.x began.
- **OpenCode can't ask** (measured offline on 1.19.6, 2026-12-25): without
  `--auto`, `opencode run` answers its own permission question with no and ends
  the turn there, exit code 0 and not a word from the model (a file outside the
  folder, a `.env`, an "ask" rule of the person's). The call comes as a
  `tool_use` with `status: "error"`; `engine::opencode_tool_call` makes a failed
  row of every such call, and `engine::OpencodeRefusal` has the runner end the
  turn with an error naming the step and Auto-approve (in Plan mode only that it
  reads). `src/lib/turn-error.ts` words it in the UI's language. An ordinary
  tool error, a step a rule forbids, or an answer after the refusal gets no such
  error. Copilot has no such gap (1.0.129): "Allow tools" approves files outside
  the folder, commands and web addresses too, and after a denied call the model
  goes on.
- **OpenCode on a ChatGPT sign-in** (found with a real account, 2026-12-24,
  1.19.6): with no model chosen it picks `openai/…-flex` itself, which a
  ChatGPT plan refuses ("Unsupported service_tier: flex"), so the first
  message failed. `catalog::opencode_pick` then sends its pick without the flex
  and fast versions as `-m`, and only where OpenCode would land on that sign-in:
  no key in the account (a key's service goes first), no config, agent file or
  recent model that chooses (`disabled_providers`, `default_agent` and the like
  are read for what they say: most name no model), and at the start of a session (it goes on with its
  own model, unless that was the refused one). Otherwise it is left alone. A
  `provider.openai.blacklist` in its config is no way: naming a service there
  makes OpenCode prefer it, so prompts for another service (or a local model)
  went to ChatGPT. The model list leaves `-flex` out.
- **Copilot on a GitHub account without it**: sign-in works, the first turn is
  refused by GitHub. The error card says so and links to the person's Copilot
  settings (`lib/turn-error.ts`).
- **Copilot signs in without a code** (its CLI on a desktop, 2026-12): the
  browser comes back by itself, and GitHub doesn't even ask when it has approved
  Copilot before. "Add account" then ends in seconds with the account that is
  there already; the toast says to switch accounts in the browser first.
- **"Signed in" is the account's name, so nothing else may write one**: Claude
  Code puts `CLAUDE_CODE_ACCOUNT_UUID` / `_USER_EMAIL` / `_ORGANIZATION_UUID`
  into a new home's `.claude.json` before any sign-in. Renviel opened from a
  terminal of Claude Code inherits them, and a cancelled sign-in stayed as an
  account that couldn't send; `auth_env_vars` strips them. Testing a build from
  such a terminal: open it with `env -i`. While a CLI stores a sign-in, Cancel
  waits ("one moment"); a second Cancel stops it.
- **CLI updates** (2026-11-10; `cli_updates.rs`, `installer::update_once`,
  `components/CliUpdates.tsx`, `lib/cli-updates.ts`, `locales/cli-updates.ts`;
  Settings → Models → CLI updates; updates should take no effort from
  the person). Why it is needed at all: Renviel runs the CLIs headless, and
  headless runs don't update themselves (Codex `exec` / app-server have no
  update check in their code; Claude `-p` made no version request in a
  probe), so a copy used only through Renviel stays old. Never silent on the
  person's own copy: a notice + one-click update there.
  `cli_updates::method` picks the channel from where the binary
  resolves (its real path, and for npm shims the JS file they run,
  `installer::node_script`):
  - **npm** — Renviel's prefix `~/.renviel/cli` → AUTOMATIC (reinstall).
  - **own** — the vendor installer's copy (`in_own_dir`: `~/.local` for claude,
    `~/.grok` — the link or its target) with an update command that
    asks nothing (`claude update`, `grok update`, read
    from their `--help` 2026-11-09) → AUTOMATIC (the vendors' own default):
    Claude only when npm's `@anthropic-ai/claude-code` (same numbers) has a
    newer version than the `versions/<v>` folder it runs from (since 2.1.355 on
    macOS an app bundle, `versions/bundles/<v>@<hash>/claude.app/…`:
    `version_from_path`), and not when the person turned its updater off
    (`vendor_opted_out`; the `autoUpdates: false` + `autoUpdatesProtectedForNative:
    true` pair is written by Claude's own installer and doesn't count, which
    kept every native copy out of the automatic updates until 2026-12-22);
    grok,
    whose newest can't be read, at most once a day (`own_due`).
  - **script** — a vendor-script copy without such a command → one click
    ("Install the newest"), never automatic (none left since Amp and Kiro
    went, 2026-11-26).
  - **npm-global** — the person's own `npm i -g` (`global_prefix`: `<prefix>/lib/
    node_modules/<pkg>`; Windows only when the shim sits in that prefix, not a
    project's node_modules) → a notice + one click (`npm install -g --prefix
    <prefix> <pkg>@latest` with that prefix's npm) when this user can write
    there (`can_write`), else the notice + the command to copy (a root-owned
    `/usr/local`).
  - **brew** — `…/Cellar|Caskroom/<name>/<version>/…` (`brew_of`, brew's own
    binary beside them) → a notice + one click (`brew upgrade [--cask] <name>`).
  - **none** — a Settings path override (`overridden`), an editor extension's
    copy (`~/.vscode|.cursor|.windsurf/extensions/…`), anything else → nothing.
  Versions are read from files, never by running the CLI (package.json, the
  vendor's version folder, the Cellar
  folder); the newest from the npm registry or Homebrew's API
  (`formulae.brew.sh/api/formula|cask/<name>.json`), cached 12 h in
  `~/.renviel/cli-versions.json` (`Source`, `CACHE_LOCK`; offline = the last
  answer, shown but never acted on alone: `auto_due` needs a fresh one).
  `TESTED` = the oldest version of each CLI the real-binary probes used; an
  older install is flagged (`below_tested`), never refused. **Automatic**:
  `Settings.cli_auto_update`, default ON — `cli_updates::seed` (once,
  `cli_updates_seeded`, kept by `folder_trust::keep_stored`) switched it on
  also over the `false` 0.0.13 saved; `IMPORT_NEVER`. `start_cli_auto_updates`:
  2 min after launch, then every 6 h of wall-clock time
  (`cli_updates::pass_due`, checked every 5 min, so a night asleep counts), `auto_due` channels only, each only while
  nothing uses that CLI. A pass waits while the network is down
  (`cli_updates::online`: `registry.npmjs.org` resolves; a Mac just awake ran
  its first tick before the Wi-Fi, and Grok's own updater
  failed with `getaddrinfo ENOTFOUND` / "Couldn't reach", 2026-12-07). An
  update whose error reads as no network (`cli_updates::offline_error`) ends
  with `cli_updates::OFFLINE` (`cli-update:offline` + the tool's text): an
  automatic one shows nothing, isn't counted as that version's try
  (`own_ran`) and the next pass comes after `OFFLINE_RETRY_SECS` (15 min);
  one the person started gets `cliup.err.offline` (EN+TR) instead of the raw
  output. **Notices** (App, `cliNotices`): 90 s after launch and
  every 6 h, once per (provider, newest version) — localStorage
  `renviel-cli-update-notices` — for a newer version the automatic updates
  won't install (the person's copies, or the switch off) and for a copy below
  `TESTED`: a 20 s toast with Update (runnable) or Copy command. Updates take
  `install_once`'s one-at-a-time line (`run_once`) and its `cli-install`
  events, marked `update` / `auto` (`UPDATING`); the done event carries the
  version read again (a brew / vendor update runs from a new folder).
  `update_cli` refuses while the CLI is in use (`provider_running`: a run of an
  account on that provider, or its CLI open in the terminal panel —
  `TermHandle.provider`), asked again once the update has its turn
  (`update_once`'s `in_use`) → `cli-update:running`. While a CLI is being
  replaced every path that starts it refuses (`installer::refuse_if_busy` →
  `cli-updating:<provider>`: turns, second opinions, the commit / PR text,
  side questions, the terminal's account CLI, plugin commands, image
  generation; model listings answer from the saved list, the Codex usage read
  is skipped); App words it and the composer keeps the text. Every install /
  update command runs in its own process group with a 30-minute cap
  (`RUN_CAP`; the tree is killed), and ends 1.5 s after the command itself
  exits even when a helper it started keeps the pipes open. An automatic
  own-command run that found nothing new is silent (the done event names a
  version only when it changed). Fixed the same day: only the run that
  holds the one-at-a-time line counts as `busy` (`ACTIVE`; one waiting behind
  another install blocks nothing); every other path that starts a CLI holds
  `installer::use_cli` while it runs (headless sign-ins, model listings,
  plugin commands, picture generation, the Codex usage read), which an update
  waits for (`in_use`, checked under the `ACTIVE` lock); `provider_running`
  takes the store before the running map, so a send that passed its check is
  seen; Claude's own opt-out (`DISABLE_AUTOUPDATER`, `autoUpdates: false` in
  `~/.claude/settings.json` / `~/.claude.json`: `vendor_opted_out`) makes its
  copy notice-only; an own command is started once per newest version
  (`own_tried`: a vendor channel behind npm's `latest` doesn't rerun every
  pass); an automatic npm update that would first need a newer private
  Node.js (shared by every npm CLI and MCP server) is left to a click
  (`update_needs_new_node`); a person's npm-global update checks the new
  version's `engines.node` against that prefix's Node and runs npm on it; the
  shown command names the prefix and `sudo` where this user can't write. Docs: the install page's "Updating the CLIs".
  Verified: Rust tests (channels from paths incl. nvm, a project's
  node_modules, an editor extension, Homebrew folders, version folders, the
  seed, the cache), the ignored `real_channels_on_this_machine` (2026-11-10:
  claude own 2.1.289 → 2.1.321 from npm, an npm-global CLI (then gemini, since
  removed) in a root-owned `/usr/local` = command only, grok own via
  its `~/.local/bin` link), 7 vitest, the browser mock (every channel's row, the
  Update, the copy command, the old-version warning). **Not verified**: a real
  npm / brew / vendor update run by Renviel, the notices in the Tauri window,
  Windows at runtime (npm-global shims, `.cmd` own commands, locked files), the
  6-hour loop in a long-running app, Homebrew casks whose binary isn't under
  Caskroom.
- **One-click CLI install** (`installer.rs`, `install_cli` → `cli-install`
  events; `install_once`: a provider already installing doesn't start
  twice, and installs run one at a time — they share the Node download and
  npm prefix): claude/grok run the vendor's documented one-liner
  (bash `set -o pipefail` on macOS; Windows PowerShell without the inherited
  `PSModulePath`, which PowerShell 7 fills with its own modules, and with `$ProgressPreference=
  'SilentlyContinue'` — PS 5.1's progress bar slows a large
  download to a crawl — then `refresh_path` appends the User/Machine PATH
  the installer edited). `engine::which` checks each installer's own dir and puts
  vendor-native locations BEFORE npm/Homebrew globals (an old npm claude in
  `%APPDATA%\npm` from before `auth login --claudeai` shadowed the fresh
  native one): Windows `~\.local\bin` (claude), `~\.grok\bin`,
  macOS `~/.local/bin`, `~/.grok/bin`. npm CLIs install with `npm i -g
  --prefix ~/.renviel/cli` (app-owned prefix → no admin / EACCES; found by
  `engine::app_cli_bin`; opencode gets `--allow-scripts=opencode-ai` — npm
  11.19 warns about, npm 12 skips, scripts outside allow-scripts, and its
  postinstall swaps in the real binary). **Node.js**: the package's
  `engines.node` (registry `/latest`) decides — the system Node if it
  fits, else the app's own: current LTS from nodejs.org/dist (index.json →
  SHASUMS256.txt-verified download → `tar -xf` (Windows' bsdtar reads zip;
  Expand-Archive fallback) → merged INTO the prefix, which has a Node
  distribution's layout, so npm shims find `%dp0%\node.exe`;
  `use_private_node_at_launch` puts it first on the process PATH at startup,
  `use_private_node` on `engine::child_path` after an install).
  No winget/Homebrew/admin. The system npm counts only when `path_node()`
  (the node that will RUN the shim, as node_gap checks) fits; on Windows
  it runs as `node …\npm\bin\npm-cli.js` (cmd mangled quoted paths).
  (A CLI whose `engines.node` asks for more once died on import under an
  older Node.) `installer::node_gap(bin)` (package.json
  `engines` of a CLI's JS entry vs the Node that would run it) makes
  `detect_tools` / `login_profile` treat a too-old Node as "not installed"
  and `run_turn` say how to fix it. **Sign-in gate**: `cli_status` (path,
  ready, node need/have, `auto` = automatic installer exists) → `useCliStatus`
  in the sign-in window: it says so before the sign-in, installs in the same
  window and goes on by itself. Installs started there are `quietInstalls`
  (App skips its toasts; a window closed mid-install hands them back);
  `lib/installs.ts useInstallsRunning` keeps other Install buttons waiting.
  `INSTALL` (providers.ts) = per-OS one-liners + guide URLs, each checked
  for a 200. **Progress** (2026-10-27, owner: a Codex install sat on "running
  the official installer" with an empty bar and read as stuck — it was npm,
  quiet until done, behind Claude's install): `cli-install` carries a `stage`
  (`waiting` + `after` while another provider's install holds the line,
  `start`, `script` = the vendor's one-liner, `node`, `package`) and
  `progress {done, total}` in bytes — the Node.js download, and npm run with
  `--cache <~/.renviel/tmp/npm-cache-<uuid>>` (removed after; one a quit or
  a crash cut short is swept at the next launch with the archives and staging
  folders, `installer::sweep_stale_install_temps`, 2026-12-09) whose size is
  read every 400 ms against `expected_download`: the latest tarball plus its
  optional dependencies for this os / cpu (`for_this_platform`; codex ≈ 140
  MB), sized by a one-byte range GET (`Content-Range …/<size>`: the registry's
  HEAD has no length). Plain dependencies aren't counted, so the cache can
  pass the total (registry documents too): the UI stops at 99% and says
  "finishing up". `lib/install-progress.ts` (pure, `src/install-progress.test.ts`)
  folds the events into %, "38 MB / 141 MB · about 7 s left" (rate since the
  stage's first reading, after 2 s) and an elapsed clock, shown by CliGate and
  App's toasts; a vendor script's own download can't be seen (bar
  indeterminate, its output line + the clock). Mock: `?install` (waiting →
  140 MB), `?install=nosize`. Verified: a real `npm install -g --cache` of
  codex 0.164.0 here (the cache grew to 162 MB against 141 expected), the
  ignored `installer::tests::expected_download_real`, the browser mock. Not
  verified: the Tauri window, Windows, a slow connection's estimate.
- **ChatGPT plans without the Codex CLI** (owner, 2026-11-04: only warn,
  never refuse): OpenAI's Codex pricing page lists Free and Go with the
  desktop app only, and such a sign-in fails its CLI turns. `main::codex_plan`
  reads `chatgpt_plan_type` from the id_token in `auth.json` (local, no
  network; not for endpoint accounts) into `Profile.plan_type` in
  `list_profiles`; `lib/codex-plan.ts codexPlanWithoutCli` names Free / Go;
  App toasts once per account (`renviel-codex-plan-warned`) and the composer
  shows a warning line (`data-codex-plan`). The send path never reads it
  (`codex-plan.test.ts`). Docs → Accounts says it without naming a provider.
  Mock: `?codexplan=go`. Not verified: a real Free / Go sign-in's claim value.
- **Add account** closes itself once the sign-in lands (`login-status`
  ok, or the polled profile gets an `account_hint`) — left open it fell back
  to an empty picker that read as a failed sign-in. `ui/dialog.tsx`
  `DialogContent` is a grid with `grid-cols-[minmax(0,1fr)]`, so long
  content (install progress lines, paths) can't widen a dialog past its
  max width (grid items default to `min-width:auto`).
- **Add account** picker: `providers.ts API_KEY_ONLY` (none since Qwen
  went, 2026-11-26) would sit under "API key only", the rest under "Sign in
  with your plan". Sidebar
  profile rows under a provider heading show the account (account_hint)
  instead of an auto label that repeats the provider ("Claude 2"); a custom
  label stays. Pending rows = `providers.ts unfinishedProfiles` (no
  account_hint AND no session uses it). The `list_profiles` duplicate merge keys on
  `account_identity` = email + workspace/org (codex `chatgpt_account_id`,
  claude `organizationUuid`) — same email elsewhere is another account.
- **Claude sign-in**: Claude Code needs a Pro/Max plan (free accounts are
  sent to an upsell). `claude auth login` (no TUI; no `--claudeai` —
  it's the default, and the flag only exists since 2.1.79). macOS: headless
  — the CLI `open`s its page with a `localhost:<port>/callback` redirect
  and finishes by itself. The URL it PRINTS is a different one (redirect
  `platform.claude.com/oauth/code/callback` → the page shows a code to
  paste) — probed 2026-09-24 with a fake `open`. Renviel never relays that
  code (Anthropic's terms bar developers from collecting, storing or
  intermediating Claude.ai credentials; sign-in completes through Anthropic's
  own flow), so there is no code field and no stdin pipe:
  `login_manual_url` makes the sign-in window offer the terminal
  (force_terminal), where the user pastes into `claude` itself. Windows:
  terminal from the start (`login_headless` is macOS-only for claude — a
  hidden spawn opened no tab there). The TUI `/login` in a
  Windows terminal lost the URL at its first `&` ("Missing client_id"). The Windows login
  `.cmd` starts with `mode con: cols=240` so TUI CLIs don't hard-wrap their
  long OAuth URL (a clicked/copied half URL → "invalid request"). The
  macOS `.command` exports our PATH (login-shell PATH + the app's Node) —
  Terminal.app starts a fresh login shell otherwise.
- **DeepSeek, GLM and Xiaomi's MiMo models are OpenCode accounts** (checked
  2026-10-01).
  DeepSeek has no official CLI (community ones only; its own docs point at
  OpenCode / Claude Code), so it isn't a provider here. Add account →
  OpenCode → the terminal login (`opencode auth login`) → "DeepSeek",
  "Z.AI" or "Z.AI Coding Plan", "Xiaomi" + the API key. In such a profile
  `opencode models --verbose` lists `deepseek/deepseek-v4-pro` (efforts high,
  max), `zai-coding-plan/glm-5.3` (low, high, max) and `xiaomi/mimo-v2.5-pro`
  (low, medium, high), and `catalog.rs` reads it unchanged; the account's
  `account_hint` is the provider ids of its auth.json. **Billing**:
  `auth_kind` reads each id — a real sign-in wins ("oauth", as before);
  else any pay-per-token key (`deepseek`, `zai`, `xiaomi`…) = "apikey", so
  `api_billing_guard` wants "Allow API-key billing" (kept ON PURPOSE for
  key-only vendors: owner 2026-10-01); else only
  coding-plan ids (`model::opencode_plan_id`: models.dev's `*-coding-plan`,
  `*-token-plan`, `*-step-plan`, `*-code-plan` and `opencode-go`) = "oauth", a
  subscription, so no false "bills per token" block. A plan next to a key
  stays "apikey". `billing_env_vars` for OpenCode also strips
  DEEPSEEK / ZHIPU / XIAOMI / MOONSHOT / MINIMAX / OPENROUTER / OPENCODE /
  DASHSCOPE keys: an exported key used to switch its provider on in EVERY
  profile (models appeared, turns billed) past the guard, which only reads
  auth.json. **Terms**: `providers.ts interactiveOnly(profile)` = the
  INTERACTIVE_ONLY providers (none now) or an OpenCode account whose hint
  holds a plan id (`opencodePlanId`; not `opencode-go`) — no workflow steps,
  reviews or compare sides (coding plans allow personal interactive use
  only; Z.ai's Coding Plan only within officially supported tools, with no
  account sharing; Xiaomi's Token Plan is for coding tools and bars automated
  scripts).
  OpenCode's free `opencode/*-free` models (`mimo-v2.5-free`…) need no key;
  per OpenCode Zen's docs the free period's data may be used to improve the
  model. The
  sign-in hint (`login_hint`) names the plan and key providers; Add account
  shows `addAccount.note.opencode`.
- **Removed providers (2026-11-10, owner's call)**: Gemini CLI (`gemini`),
  Kimi Code (`kimi`), MiMo Code (`mimo`), Factory Droid (`droid`), Goose
  (`goose`) and Cline (`cline`) are gone from `model::Provider`, the frontend,
  the installer, the site's marks and copy, and the docs (their modules
  `droid.rs`, `goose_cline.rs`, the Gemini key form and keychain marker, the
  Gemini MCP lease, `parse_kimi` / `kimi_alias` went with them; Amp's tests
  moved to `amp_tests.rs`). The site no longer names them (owner,
  2026-12-08: the "Not in Renviel" docs page was removed). **Migration** (nothing is
  deleted): `model::REMOVED_PROVIDERS` names them; profiles.json loads entry by
  entry, so their profiles are kept aside as they were
  (`Store::removed_profiles`, written back with every profile save) while the
  homes under `~/.renviel/profiles/<id>` stay on disk, keychain items
  included, until Settings → Data → "Data of removed providers" (shown only
  while there is some) removes the homes and their `provider-key:<id>` items
  (`remove_removed_provider_data`, asks first; homes can hold a plaintext key
  or token); sessions that used them show "Switch account"; a transcript
  message stamped with one keeps the id in `ChatMsg.provider_id` with no
  `provider` (`ChatMsgWire` → `From`; a hard error would set the whole session
  file aside as corrupt), which the frontend reads through
  `lib/msg-provider.ts` (Settings → Usage counts those turns under that
  provider, not the session's current account; the sidebar names it); `Settings::migrate` drops their keys
  from `bins` / `permissions` / `models` / `efforts` (old settings.json files
  load as before). CLIs Renviel once installed into `~/.renviel/cli` stay. The
  UI names an unknown provider id by itself (`providers.ts providerSpec`
  fallback, the grey monogram in `ProviderLogo`). **2026-11-26** (owner's call): Qwen Code (`qwen`), Kiro (`kiro`)
  and Amp (`amp`) went the same way (`REMOVED_PROVIDERS`; `amp.rs`,
  `amp_tests.rs`, `QwenKeyDialog` / `qwen_configure`, the Kiro sqlite and
  Windows checks, transcript replay `replay_prompt` went with them). **2026-12-25**:
  Cursor (`cursor`), merged by its maker into Grok Build (no end date was
  given for the old CLI, and `cursor.com/install` still served it), the same
  way. With it went its permission card and the message override behind it,
  `vendorOf` (the two counted as one company at a limit), its version folders
  and the keychain checks. What stays under that name is Grok Build's: it signs
  in on Cursor's page (`cursor::session`), its `CURSOR_*` variables are
  stripped, and it reads a project's `.cursor/` files; "Open in" still knows the
  Cursor editor.
- **Pi (`pi`, added 2026-11-26, owner's call).** pi.dev, Earendil Works, MIT;
  npm `@earendil-works/pi-coding-agent` (moved from `@mariozechner/…`, which
  points there; Node >= 22.19 from its `engines`). Probed on 1.6.1 (macOS) with
  the real binary against `src-tauri/scripts/fake-chat.py` set up as a provider in the
  profile's `models.json` (no account): `src-tauri/tests/pi/*.jsonl` are those
  runs. Turn = `pi --mode json --approve|--no-approve [--session <id>]
  [--model <provider/id>] [--thinking <level>] [--tools read,grep,find,ls
  --no-mcp] -- <prompt>` (`pi.rs exec_args`) with stdin CLOSED (open, pi
  waits for it: piped input joins the prompt). The first line is the session
  header (`id` → cli_session_id; `--session` resumed it with its messages).
  Stream: `message_update` deltas, `message_end` the message with `usage`
  (`input` excludes cache; `cost.total` $), `tool_execution_start|end` with
  ids (bash output, `structuredContent.exit_code`, `durationMs`). Exit 0 on a
  failed request: pi retries 3 times and the `agent_end` with `willRetry:
  false` carries the last answer's `stopReason`/`errorMessage` → one Error.
  No approvals in pi, so perms are `all` and `read` (reading tools only, no
  MCP): second opinions, reviews and Read-only automations work. Isolation =
  `PI_CODING_AGENT_DIR` = the profile home (auth.json, sessions, models,
  mcp.json); `PI_SKIP_VERSION_CHECK=1`; API-key env vars wait for the billing
  switch, `ANTHROPIC_OAUTH_TOKEN` / `COPILOT_GITHUB_TOKEN` /
  `PI_CODING_AGENT_SESSION_DIR` always go. Sign-in = the sign-in window's
  list of services (**OpenCode and Pi without a terminal**), or `pi` in a
  terminal, where the person types `/login`; the hint there says Claude Pro /
  Max are for Claude Code only. Models =
  `pi --list-models` (`pi::parse_models`: `provider/model`, pi's thinking
  levels for a model that thinks). MCP = Settings' servers merged into the
  account's `mcp.json`, only Renviel's names replaced (`renviel-mcp-names.json`,
  `pi::sync_mcp`). Folder trust = Restrict (`.pi/*` and `.agents/skills`;
  untrusted → `--no-approve`). Mark = pi.dev/favicon.svg's three paths, in the
  text colour. Not verified: a real account's turn, OAuth sign-in, Windows.
  **Adding a provider** (the checklist the earlier additions produced): Rust `model.rs` (enum, `all`, `as_str`, `binary_candidates` /
  name, `home_envs`, `default_home`, `read_only_perm`, `native_fork`,
  `streams_json`, `default_perm`, `efforts` / `static_models`, `auth_env_vars`
  / `profile_env`, `login_args` / hint / headless / opens_browser /
  manual_url, `auth_markers`); `handoff.rs`; `engine.rs` (`build_command`,
  `takes_effort`, the `parse_event` hook, `apply_mcp` + the `sync_mcp_files`
  dir, `explain_cli_error`, the `which` dirs); `catalog.rs`; `installer.rs`;
  `main.rs` (mod, `account_hint`; `auth_kind` / `interactive_only` /
  `account_identity` if needed); the `setup_sync` plan; multi-folder's
  `takes_extra_dirs`; automations' read-only / interactive-only gates. TS: the
  `api.ts` union; `providers.ts` (PROVIDERS, CAPS, READ_ONLY, INSTALL,
  INTERACTIVE_ONLY); `ProviderLogo.tsx` LOGO_SCALE + `case` +
  `provider-marks.ts`; the `usage-ui` hue; `lib/sign-in.ts` (`TILES`, `PAGE_OF`) and its `signIn.pre.*` text; a locale
  file + one `i18n.ts` line. Site:
  `logos.ts` + `landing.ts` (the Accounts tile's mark grid is 8 columns = 16
  marks in two rows; past 16 raise it again; `pi-site.test.ts` checks it).
  Tests per arm plus an ignored real-binary test. The UI's lists of
  interactive-only, read-only and API-key-only providers, and the site's FAQ
  that names them, follow too.
- **Antigravity** (`antigravity.rs`; added back 2026-11-10 on the owner's
  call; removed 2026-09-24 before that).
  **Terms** (checked 2026-12-02): running the unmodified Antigravity harness
  through its supported interfaces, behind a third-party UI over ACP or
  headless, is allowed; not allowed: using its entitlements or credentials
  (OAuth tokens) directly in third-party software, modifying the runtime or
  using the harness as a raw model proxy, sharing one account between people.
  A breach suspends Antigravity access only (with an appeal), not the Google
  account. Renviel runs the unmodified
  ACP agent and only checks that `acp_token.json` exists / moves it aside for
  a new sign-in, never reads or uses it. Add
  account's one line (`addAccount.note.antigravity`) says the terms allow it,
  with a FaqLink to the site's `faq-antigravity` (both languages). It is NOT
  `interactive_only` (owner's call). **How it runs**: Google's
  separate ACP agent `agy-acp-server` (not the `agy` CLI), its last build:
  1.5.2, `dl.google.com/agy-extensions/…` (the ACP registry listed it until
  2026-12-11 and names the CLI itself, `antigravity acp`, since),
  SHA-256 per archive in `installer::AG_ASSETS` (macOS arm64 / x64, Windows
  x64 / arm64), downloaded by Renviel's own installer (`install_antigravity`:
  size + SHA-256 checked while streaming, `save_checked` refuses and deletes on
  a mismatch; both programs' sizes checked after unpacking; staged beside and
  renamed into `~/.renviel/cli/antigravity-acp/1.5.2/`). `resolve_binary`
  takes only that copy (or a `bins` override), never an `agy` on PATH: `agy
  acp` (1.5+) ignores GEMINI_HOME and the file token switch (undocumented, as
  of 1.5.3; agy is reported to keep one login per machine, not
  seen here), so every account would be
  the same Google account. A new agent version = the pin and its four hashes
  bumped in a Renviel release, the version before it added to
  `installer::ANTIGRAVITY_EARLIER`: that copy keeps running until the CLI
  updates (`cli_updates::Method::Pinned`, automatic like Renviel's npm copies)
  have downloaded the pinned one and removed it. **Isolation**: each
  account = its own `GEMINI_HOME` (the profile home) with
  `AGY_ACP_FORCE_FILE_STORAGE=1`, `PYTHONUNBUFFERED=1` and Renviel itself as
  `BROWSER` (`'<exe>' --renviel-browser-noop %s`: `main()` exits 0 at once, so
  the agent never opens a tab of its own; a path Python can't take falls back
  to `/usr/bin/true %s` on macOS and refuses the sign-in, turns and the listing
  on Windows, `browser_ready` / `BROWSER_UNAVAILABLE`). **Temp**: the agent is
  a PyInstaller one-file bundle that unpacks ~1 GB on every launch and removes
  it only when not force-killed, so each launch (turn, sign-in, listing) gets
  `antigravity-acp/tmp/run-<uuid>` as TMPDIR / TEMP / TMP (`RunTemp`), removed
  once the agent was reaped (the turn's in `run_attempt`, read back from its
  command), and Renviel's launch sweeps `run-*` and older `_MEI*` folders no
  running agent uses (`sweep_run_temps`, setup thread). An agent that doesn't
  exit within `APP_SERVER_EXIT_GRACE` after stdin closes gets TERM to its
  group, a second, then KILL to the group (the bootloader's Python child and
  its harness were orphaned when only the leader was killed); the Google key / project / ADC /
  gateway variables are stripped (`auth_env_vars`). No SSH_CONNECTION trick.
  `antigravity-acp/settings.json` `{"auth":{"type":"oauth-personal"}}` is
  written by `prepare`. **A turn** = ACP over stdio, driven like Codex's
  app-server (`main::Rpc::Acp`, `main::Driver`): `initialize` (Renviel's own
  clientInfo, name `renviel` — 1.4.5 and 1.5.2 offer non-Gemini models
  only to allowlisted editor clientInfo names, read in their source; Renviel doesn't
  spoof a client, so such models
  may be missing: only `antigravity acp` offers them to every client) →
  `authenticate oauth-personal` → `session/resume` (the session's
  `cli_session_id`; refused with a plain error → `session/new` + an Info row,
  and that new session's prompt is `handoff::resume_seed` + the request
  (`TurnSpec.fallback_prompt`, built in `acp_spec`, sent only then; refused
  for the account — a sign-in that is gone, 403, a limit — the turn fails, no
  new session) or `session/new`
  (cwd, `additionalDirectories` = extra folders, `mcpServers` = the account's
  MCP servers as ACP stdio entries with an absolute command; nothing written
  to a file; both carry `_meta.antigravity.disabledTools: ["run_workflow"]`,
  because agent builds from 1.4.2 on are reported to write
  `skills/system/run-workflow/SKILL.md` into the workspace otherwise, not
  seen here) →
  `session/set_mode` (the permission: `default` = Ask, every command / edit is
  a card; `auto_edit`; `yolo`; sent unless the session REPORTED that mode, so a
  resumed session that names none can't keep an earlier "yolo"; a mode the
  agent doesn't offer or refuses refuses the turn) →
  `session/set_config_option` for the model (under `model` even when the
  session reported no config; refused = the turn fails), then its
  `thought_level` option (the effort; with no config at all under
  `thinking_level`, a refusal only an Info row) → `session/prompt` (text + PNG / JPEG /
  WebP / BMP image blocks ≤ 10 MiB, the formats reported for this agent). `session/update` → text / thinking deltas,
  tool rows by `toolCallId` (execute = command, edit = file_change with a
  diff, read, search, fetch, MCP), plan, `usage_update` = the context ring;
  the prompt's `usage` = tokens (from 1.5.2 on `inputTokens` leaves the cached
  ones out and `outputTokens` has the thinking inside: `NET_USAGE_SINCE`, by
  the version `initialize` names); `session/request_permission` = an approval
  card answered with the agent's own option ids (allow_once / allow_always /
  reject_once; the allow-always option's `_meta["agy.security.warning"]` is
  the card's description, so "Allow for this session" isn't given unseen;
  "Allow once" never sends allow_always — 1.4.5 keeps that for the ACP session
  in the conversation's `.meta` sidecar, restored on `session/resume` in the
  same workspace: shell tools by exact command line, other and MCP tools by
  name alone, file writes never — and an answer the request doesn't offer is
  refused, `approval:option-missing`, toasted, the card stays; a command line
  or tool input over 4000 characters is declined with an Info row instead of a
  card, so is an input naming two different commands (`CommandLine` and
  `command` with other lines, or a line beside an argv array:
  `ambiguous_command`, the card couldn't say which one runs), and a file card is a real diff: Myers, 3 lines of context, ≤ 1000
  changed lines worked out, runs over 400 lines counted), or a question card when the tool call id starts
  `interaction_`; an unattended turn declines them at once. Stop kills the
  process (no `session/cancel`). Errors: RESOURCE_EXHAUSTED / QUOTA_EXHAUSTED
  (reported for this agent, not seen here) / 429 = usage limit; stop reason `refusal` is a limit only when the answer's
  closing error line says so (`Error 429 … RESOURCE_EXHAUSTED`, or
  QUOTA_EXHAUSTED / RESOURCE_EXHAUSTED in a short closing note, never a
  model's own words about a "rate limit"), else an error saying the agent refused
  the request; 403 PERMISSION_DENIED /
  SUBSCRIPTION_REQUIRED = an account message, never a limit; 401 /
  UNAUTHENTICATED = sign in again; Google's error written into the answer
  (`Error 429, Message: …, Status: …`) is read too, only when the whole answer
  is that error (a reply that quotes one stays a reply). No read-only mode (its
  modes are default / auto_edit / yolo; planning is its `/plan`), so no second
  opinions, reviews, commit text or side questions; no native fork (seeds);
  automations / the issue queue refuse a branch run in default / auto_edit
  (`asks_for_approval`); no terminal of its own (`terminal-unsupported`);
  folder trust Refuse on non-empty `.gemini/skills`, `.agents/skills`,
  `.agent/skills`, `.agents/plugins`, `.agents/agents`, and on
  `.gemini/settings.json`, `.gemini/config`, `.agents/mcp_config.json`,
  `.agents/hooks.json` (the four `.agents/` entries from Google's docs,
  2026-12-02, not measured on 1.4.5: workspace MCP servers, plugins, custom
  agents whose front matter can carry `mcpServers`, and hooks, with no
  per-run switch to skip them; the same kinds in the person's own
  `~/.gemini/config/` are why the issue queue refuses Antigravity,
  security.md; `.agents/` itself holds the agent's own notes and
  doesn't count) (the agent itself
  makes EMPTY skills folders in every workspace; a skills folder whose only
  content is `system/run-workflow/SKILL.md` byte for byte as the pinned agent
  carries it doesn't count either: the agent's own `run_workflow` guide, which
  1.4.5 writes only when `disabledTools` is missing (undocumented, may change,
  not measured) — matched by SHA-256 with CRLF read as LF,
  `installer::ANTIGRAVITY_RUN_WORKFLOW_SKILL`, bump it with the pin, a test
  fails until you do). The agent's own commands inherit its environment
  (Renviel's `BROWSER`, the stripped Google project / ADC variables): 1.4.5
  never uses ACP `terminal/create` and takes no tool environment. **Sign-in** (Add account →
  Antigravity): the headless login runs the agent for that home with
  `initialize` + `authenticate` on stdin; the agent prints "Open the following
  link to authenticate the ACP server: <url>" on stderr, Renviel accepts only
  Google's OAuth page with a 127.0.0.1 redirect (`sign_in_url`), opens it ONCE
  and the sign-in window waits; done when the agent answered `authenticate`
  (id 2) without an error AND `antigravity-acp/acp_token.json` exists (the
  file alone counts only 20 s after it appeared with no answer); stdin then
  closes and the agent ends by itself, killed only after 5 s (Google
  redirects to the agent's own loopback listener; nothing is pasted or
  relayed). "Sign in again" sets the token aside
  (`antigravity-acp/acp_token.json.bak`, `put_token_aside`) instead of deleting
  it; `settle_token_backup` keeps a new token or puts the old one back on every
  end of the sign-in (the current attempt only; a replaced one leaves it to its
  successor), on a failed spawn and at Renviel's launch (a quit or crash mid
  sign-in); it is refused (`sign-in-busy`, `app.login.busy`) while a run uses
  the account. `account_hint` = "Google account" (the token is never
  read or sent to Google to learn the email). A turn on a home without that
  file, or without a browser that opens nothing, is refused before the agent
  is launched (`TurnSpec::cannot_start` / `main::acp_cannot_start`, the run
  folder removed, never retried); an agent that prints the sign-in line mid-turn (an
  expired sign-in) is killed and the person is told to sign in again. Models:
  `catalog` runs the agent as the account in a throwaway folder (`session/new`,
  then each model's `thought_level` choices), removes that session's files,
  and never starts a sign-in. No usage limits are read (that needs
  the stored token with cloudcode-pa — token handling, not done). Mark:
  `antigravity.google/favicon.svg` unmodified (an `<img>` data URL in the app;
  on the site the same data as its own file, `/assets/antigravity.svg`, in an
  `<img>`, because the site's CSP allows images from itself only;
  the site's tests keep them equal). An `antigravity` profile from September 2026 (the old
  `agy` CLI wiring) loads again but shows as not signed in. **Verified**
  (2026-11-10, no Google account): the pinned download's hash and sizes
  (`installer::tests::real_antigravity_download_matches_the_pin`, ignored);
  `antigravity::tests::real_agy_acp_server_initializes_and_wants_a_sign_in`
  (ignored; `RENVIEL_AGY_ACP_SERVER=<…/agy_acp_server.par>`): `initialize`'s
  real answer, `session/new` refused with -32000 without a method, and with
  `settings.json` naming the Google method a `session/new` without a token
  STARTS a sign-in (the stderr line, then ~5 min and "Onboarding failed") —
  why turns check the token file first; the handshake, update mapping,
  permission and question answers, unattended declines, error
  classification, the sign-in URL check and the BROWSER quoting in unit tests
  (shapes from the ACP schema, and as reported for this agent, not seen here); `--renviel-browser-noop`
  exits 0. **Not verified**: a real sign-in, any turn, the session config
  options / modes / update shapes of a signed-in account, permission requests,
  the model listing, MCP servers through ACP, Google's error texts, the
  sign-in in the Tauri window, Windows at runtime (the `.exe` agent, BROWSER
  handling, TEMP), Intel Macs, whether 1.5.2 honours `disabledTools` and the
  `agy.security.warning` shape (neither seen on a real run), the
  per-launch temp folders with the real agent.
- **Codex on native Windows** writes only through its own sandbox, which
  must be chosen in config.toml (`[windows] sandbox`); without it "Full
  auto" / workspace-write ran READ-ONLY. Turns add `-c
  windows.sandbox="unelevated"` (restricted token + ACL workspace boundary,
  no admin; "elevated" needs a one-time admin setup a headless exec can't
  prompt for) unless the profile's config.toml picked one.
