# Composer, models, effort, dictation and context

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **Composer menus**: `/` = built-ins (`undo`, `second` — hidden while one
  runs, `switch`, `fork` and `rewind` — hidden mid-turn, `rename`; also
  `compact`, `btw`, `compare`, `goal`, each in its own bullet; `notes`,
  2026-12-09, agent-tools.md **Memory**) + user shortcuts;
  `@frag` = `list_workspace_files` (`git -c core.quotepath=false ls-files
  -z` — default quoting octal-escapes non-ASCII — through `gitops::git`
  (15 s cap), or a capped walk; 30s cache of the last 8 folders, indexed
  with the lock released; `rank_files` basename-first) → `lib/mention.ts mentionToken`
  (`@path`, `@"docs/Design Doc.md"` with whitespace — `main::mention_tokens`
  reads both); `run_turn` resolves mentions inside the workdir (≤20,
  canonical containment) into an absolute-path preamble (`plain_path`
  strips Windows `\\?\`). `ProfilePicker` (switch / second opinion)
  handles Esc/↑/↓/Enter on window capture.
  The permission menu (`PermMenu.tsx`, the chat's and the start view's; owner,
  2026-12-24) has no heading: the chip wears the chosen level's own icon and
  name. Each level has a short line on what it allows (the
  `provider.permDesc.*` keys, one row: ≤ 66 characters, no dashes, also shown
  in Settings → Models), the chosen one a filled row and a tick. The level that
  runs everything (`PermOption.full`, one per provider) stands last, under a
  line, in `--warn`, on the chip, in Settings → Models and in the overview too.
  **The + menu** (owner, 2026-12-24, approved draft; it had 17 rows): what goes
  into the message (Attach file, Window snapshot, Add folder), then Web search
  (Codex), Goal loop (its second line only says what keeps it from starting)
  and four submenus: MCP servers (next bullet), Drafts (`DraftsMenu`), Panels (the overview, the side
  panels, the editor; none in a session window), More (send and new, Copy
  conversation, Insert folder path, the window items).
  **A menu's heading** stands over a group only when the menu has another
  group; one alone repeats the button that opened it
  (`casing-and-footer.test.ts`).
- **MCP servers in the + menu** (`McpMenu.tsx`, `lib/mcp-access.ts`; owner,
  2026-12-28, approved draft): one row in both composers (chat and start view,
  whose Tools chip it replaced). Its side menu has the person's servers with a
  switch each, up to six well-known ones ready to add (`READY_MCP`; one that is
  added stays in its place, now with a switch, until the menu closes), a search
  over the whole directory on top, and Manage MCP servers, which opens
  Customize. A switch is for the session's ACCOUNT, all its sessions, from the
  next message: a turn already running keeps the servers it started with.
  An entry with a required field opens its own card in Customize
  (`customize.entry`), the caret in the form. A server without its key,
  on or off, has "Add key" in place of a switch (→ Settings → MCP, that
  server's empty field) and the + menu's row counts the ones that are on in
  `--warn`; a value the directory calls optional is never missing
  (`mcpEmptyValues`); a program PATH lacks shows as
  "Needs uv" (`mcp_missing_programs`, asked when the menu opens).
  Switches are in the text colour, not the accent. A session window writes no
  settings (`mcpActions` absent): it lists the account's servers, and a click
  says where they are changed.
  The search field lives inside a Radix submenu: its keys don't reach the
  menu's typeahead (Esc, Tab, and ← on an empty field do), a letter typed on a
  row goes to the field, as Backspace and ↑ on the first row do, ↓ and Enter
  leave it for the first row. From the first press or letter on the list keeps
  the size it opened with, so no switch moves under the pointer.
  Settings may hold unsaved edits meanwhile: `rebaseSettings` merges
  `mcp_servers` server by server, so its Save doesn't undo a switch made here.
- **The picker is one short menu** (owner, 2026-12-25, approved draft; it
  replaces the picker in two layers with its slider, 2026-11-27, and the
  two-column panel before that). `AccountModelPicker` opens from the chip on a
  card with up to four models of the SESSION'S account (`quickModels`: starred
  first, the one in use, the last used over a list of six or more, then the
  CLI's order; drawn in the CLI's order so a pick moves no row), a tick on the
  one in use and keys 1 to 4, a line, then two rows that open a side menu:
  "Effort <level>" and "More models" (⌘⇧M opens there, in the search; on
  the start view too since 2026-12-30).
  Side menus open on hover after 120 ms or on click / ← →, to the left of the
  card; to its right, or in its place with a back row, where there is no room
  (`sidePlace`).
  **Effort**: one row per level with rising bars, the one in use ticked, its
  name and bars in its own colour, "Default" on the model's own level, the top
  level's warning always on its row, "Use default" when the session has a level of its own, and Fast for
  the accounts that have it. A model without levels keeps the Effort row,
  greyed: "Not adjustable", or its one level's name (with Fast it still
  opens).
  **More models** (`moreModels`): a search that also takes a typed id (each
  word is in the model's id or name, or starts a word of the account's
  heading: "grok build", "copilot opus"), then
  every account's models under "Provider · Account" and its `LimitRing`
  (`tightestWindow`), the session's account first and without what the card
  already shows (an API-key account keeps its heading: that is where it says
  so); four per account, then "Show n more" (fifty in a search); what a switch
  means stands under the account's name (API key, same-provider limit), a
  running turn once, above the first other account; a typed id has no heading,
  so the question says them. The highlight is kept by the row's key, so a list
  that arrives above it moves nothing; while lists are read, a search that has
  only the typed words highlights nothing (Enter would send them). `watchModelLists` shows the kept lists at once and then asks the CLIs
  one at a time, so opening it never starts one per account together. Claude
  lists "Opus" and "Opus 5.6" side by side, one name here: the one that stays
  on its version says "Fixed version" (`isFixedVersion`). A model's context is
  the one window the CLI runs it with (`windowAside`, never "up to …"). No
  usage, plan or credits line: the rings say what is left. A Grok Build account
  with one model says that the plan decides, and an earlier copy gets "Switch
  to the new version" there (`GrokPlanNote`).
  A model of ANOTHER account is asked first (`pending` → `picker-confirm`:
  "Switch to Claude · X?", the handoff line, the mode that provider runs in,
  since modes are per provider and aren't carried over (`permModes`, left out
  for a read-only session), Cancel / Switch; `pick(row, true)`), never switched
  by a click or an Enter alone. Not on the start view (`fresh`): no session is
  there to hand off, so the pick is taken at once; a typed id of an API-key
  account says so under its row. "Add account…" at the foot opens App's Add
  account dialog (`onAddAccount` from Chat and the start view → App's
  `signIn`). ⌘D stars the row in focus; the star shows on hover and keyboard
  focus (always on a starred row in More models). Esc steps back: the question, the search, the side menu, then closes.
  A press on the list's scrollbar keeps the drag and gives the keyboard back to
  the search (`onMorePress`: Chromium moves the focus off on such a press), and
  the list is no Tab stop. ⌘D and ⌘⇧M read the key by its place on a layout
  without Latin letters (`isLetterKey`), as the app's shortcuts do.
  `model-picker.test.ts`, `account-model-picker.test.ts`.
  **It holds still while it is used** (owner, 2026-12-22): the menu hangs from
  a virtual anchor at the chip's right edge (`align="end"`; the chip is
  `ml-auto`, so a longer level name moves its left edge only), a star given
  while it is open moves no row (`starsAtOpen`), "More models" keeps its height
  while it is searched (`heldHeight`), and it opens downward where the chip
  sits high and there is more room below.
- **No Auto, one picker for the account and the model** (owner, 2026-11-14:
  a model is always named;
  `components/AccountModelPicker.tsx`, `lib/account-model-picker.ts`,
  `src/account-model-picker.test.ts`). The composer has one chip: the
  provider's mark, the model and the effort by name. It opens the short
  menu above: `pickerGroups` (signed-in accounts plus the session's own, in
  PROVIDERS order) decides which accounts it lists.
  Picking another account's model = `onSwitch` (App.requestSwitch /
  host.switchTo now resolve to whether the session switched: mid-turn
  refusal, same-provider confirm and owed handoff note as before), then
  `setModel`, unless it is the model that account runs anyway (`pickPlan`).
  The button's
  model name = `modelInUse` (owner, 2026-12-24: never a level alone, and
  with the version: Claude's bare alias "Opus" reads "Opus 5.6", from its
  description); a list that couldn't be read names the last turn's model. The shown
  model = `lib/models.ts shownModel`: the session's, else `defaultModelFor`
  (Settings default / endpoint model), else the row the CLI's listing marks
  `cli_default` (see the next paragraph). The shown effort = `shownEffort`:
  session, else Settings, else the model's own `default_effort`, else the
  middle level. ⌘K's model list ticks the model in use and has no 'default
  model' entry. Settings → Models' default model has no 'CLI default'
  option. **What runs = what is shown**: `engine::model_for_profile` falls
  back to `catalog::listed_default` (the `cli_default` row of the account's
  saved list for the installed build) and `applied_effort_for` checks levels
  against that model, as this account lists it (`remember_account_efforts`,
  `known_account_efforts`: the same id can take other levels on another plan,
  and More models lists several accounts of one provider in a row; an account
  never listed takes the provider's last list). Only a CLI-marked row is sent: an unmarked first row
  (OpenCode, Copilot) is shown but the CLI picks, because sending it could
  choose another provider's or a free, data-training model. `runModel` is
  what the context ring's stale rule compares against. Marks: Claude
  (`default` entry), Grok `(default)`, Codex = lowest `priority` (rows now
  sorted by it; probed on codex-cli 0.155.1 with fake-responses.py: no -m
  ran the priority-1 model at its own level, though `debug models` printed
  another first), Antigravity the model
  option's currentValue. A session's saved null model stays null. Not verified:
  Codex's priority rule on a ChatGPT-signed account's remote catalog, the panel
  in WKWebView / WebView2. Claude Code's listing names no default effort:
  `catalog::claude_default_effort` has the one its docs give per model (medium
  for the 5.5 and 5.6 ones and Fable 5.2, xhigh for Opus 4.7, else high; an
  unknown model shows its middle level); a level in the account's own Claude
  settings still wins and isn't read.
  The model shown is the one the turn runs (lib/models.ts
  `shownModel(effective, list, session.last_model, configured)`): the session's pick, else
  the Settings default or an endpoint's model, else the row the account's
  listing marks (`cli_default`), else the model the CLI reported for the last
  turn (also for a setup that can't be named, where the levels stay those every
  listed model takes: `effortModel`; and while no list is read yet; a switch to
  another account forgets it), else 'Chosen by the CLI' (chat.model.cliChoice). A list's first row is
  never shown as selected.

  A turn sends the marked row (`catalog::listed_default`) only when the
  account's own CLI setup names no model. `catalog::configured_model` reads:
  Claude `ANTHROPIC_MODEL` in the child env or a settings file's env,
  settings.json `model` (account and project), Bedrock/Vertex/Foundry
  switches; Codex config.toml top-level `model` / `profile` (account and
  project .codex/config.toml); Grok config.toml model keys. When one of these
  is set, no flag is sent and `catalog::list` marks the ACCOUNT's model for
  the pickers, adding the row if the CLI's list lacks it, or marks none when
  it can't be named; a model the SESSION FOLDER's own settings name reaches
  the pickers through `session_configured_model` (`useConfiguredModel`, read
  per session, account and folder; `shownModel` / `runModel` take it before
  the listing's mark), since a listing knows no folder. The saved list keeps
  the CLI's own marks. A switch divider names the model the next turn runs
  (`engine::model_for_profile`), and a model picked right after a switch
  rewrites the owed divider's `to.model` (`set_session_model`). After a pick
  that switches provider the remounted chip takes focus back
  (`refocusChipFor`, a frame after it mounts: with a virtual anchor Radix
  builds its trigger a second time right after the first render, and a focus
  given before that is lost); the split picker gives focus to the new pane's message
  box, or to its button on Esc.

  Picking another account's model always sets the session's model after the
  switch (null = the target's default; `pickPlan`). `switch_provider` keeps
  model and effort between accounts of one provider and restores them when
  going back.

  Settings → Models shows the CLI's model as a placeholder until one is saved.

  The menu's cards are capped at Radix's available height, with a 12px gutter
  and `--dialog-clear` at the top; "More models" scrolls its list.
- **Model/effort picker**: `src/lib/models.ts loadModels` = shared per
  provider+account cache (5-min TTL, empty/failed listings not cached) for
  composer, ⌘K and Settings; a catalog is shown only for the account it
  was fetched for. `effortOptionsFor` = the model's own levels; an
  unset model → levels every listed model accepts; a SET model the list
  doesn't hold → the CLI's flag set (`providers.ts effortFallback`) plus
  every level a listed model takes, weakest first; empty list →
  `effortFallback` (codex low…xhigh, opencode minimal…max; for the CLIs with
  a fixed flag set it is `Provider::efforts`, a test compares the two).
  With no model picked, a row the CLI's listing marks as its default
  (`cli_default`: claude, grok) gives its levels instead — Claude's
  Haiku 4.5 has none, so the intersection left Auto without an effort.
  `ModelPicker` (keyed by provider) uses the effective model `session.model
  ?? settings.models[provider]` (what `requested_model` sends), and hides the model part for
  `model: false` (no provider now; kiro was, removed 2026-11-26). Its box searches AND takes a typed id at any time
  (`typedModelId`: a "Use “id”" row under the matches, Enter when nothing
  matches) — a CLI's list can lag behind what it accepts. An effective model
  the list doesn't hold (`unlistedModel`: saved from an older list, typed)
  stays selected, with its own row and "Not in this CLI's list. It is sent as
  it is." above the list. Nothing validates such an id:
  `engine::requested_model` passes it as one `--model <id>` argument
  (`opus[1m]` included) and the CLI's own error ends the turn if it refuses
  it; its effort isn't checked either (`applied_effort`: unknown model →
  the session / Settings level goes through), so for such a model the picker
  offers the CLI's whole flag set: what is sent can be seen and changed
  (it once offered only what every listed model takes, which for Claude is
  nothing because of Haiku: no control, while the saved level still went
  out). Composer, ⌘K, Settings → Models and `App.setModel`'s "drop an effort
  the new model doesn't accept" all read the one function. With NO model
  picked the backend checks the level against the `cli_default` row, else
  against what every listed model takes, and the composer offers
  the same. The backend's levels (`known_model_efforts`) are seeded once per
  provider when cold from the saved lists of the installed CLI build, else the
  hand-kept list (`catalog::known_offline`; no spawn, a live listing wins, a
  hand-kept list never sets the no-model entry), so an automation or a queued
  send right after launch is checked too, not only after a picker listed. Settings → Models' default effort keeps every
  listed level (it is also the default of sessions that pick a model) and
  says so under the row when the saved one isn't sent with the CLI default,
  or with the chosen default model (`effortNotWithDefault` / `…WithModel`).
  The model a turn runs when the session picks none is `defaultModelFor`
  (`lib/models.ts`, = `engine::model_for_profile`): an endpoint account's own
  model, never the provider's Settings default — the pickers, the palette, the
  context ring's stale rule and the compact offer read it (2026-10-22: a Z.ai
  account showed "opus · not in this CLI's list" and its ring stayed dimmed).
  `context-window.ts sameModel` ignores a trailing `[1m]` and treats a Claude
  alias (`opus`, `sonnet`, `haiku`, `fable`, `opusplan`) as the same model as
  an id of its family, so the ring isn't marked stale because the CLI reports
  `claude-opus-5-5` for a saved `opus`; `pricing.ts` gives an alias no price
  (the turn's price uses the id the CLI reports). The browser mock lists
  Claude's models (other providers: none, the typed-only state).
  `App.setModel(model, efforts)` (composer + ⌘K) drops a session effort
  the new model doesn't accept in the same step. The effort's
  look: the name of the TOP level of a list of three or more (ultra / max / xhigh;
  Codex's Persistent, on, looks like it: see cli-integration.md)
  shimmers violet-white with a glow in the menu and the composer chip
  (`.effort-ultra-text`; the chip only twice, see below); reduced motion
  stills it. Codex's `persistent` (GPT-6.3 Astra: a
  job of up to 24 hours) is no level here: `catalog::CODEX_PERSISTENT` is a row
  of its own, once turned on in Settings. One effective effort
  drives the chip, the Effort row and the tick — the session's if the model offers it,
  else Settings → provider default, else the model default. Message hover
  rows reveal on `group-hover` / `group-has-[:focus-visible]` (not `focus-within` — a mouse click left
  them stuck); the user message time sits at the far right, hover-only.
  Settings → History rows open the session on click (↗ icon always
  visible), the chevron toggles details. The Free plan isn't shown — the
  plan badge/section appear only for a paid `account.plan`.
  **Every effort level has an effect** (owner, 2026-11-27; only the top one
  had): `effortLook(idx, count)` gives each step below the top its own hue
  (teal 186 → indigo 236), glow and sheen speed (`--eh`, `--eg`,
  `--e-speed`), used by the level's name (`.effort-text`) and its bars
  (`.effort-bars`) while it is the one in use; the top one keeps
  `.effort-ultra-text` and the violet. **The rows themselves stay plain**
  (owner, 2026-12-25): the same neutral hover and focus as a model's row, no
  tint, ring or pixels; the tick and the name's colour say which is in use. `effortTier` (1–4)
  says which. Reduced motion stops the sheen. **The composer chip's sheen
  plays twice, then rests** (2026-12-09): `.effort-chip` (the chip's span,
  keyed on the level so a new level replays it) runs the sheen two passes
  when the chip appears or the level changes, then shows the level's colour
  still; the open picker keeps the endless sheen. Forever on the chip it was
  a per-frame repaint on every chat and start view (background-position:
  ~4 % of a core in WebContent plus ~5 % GPU, WKWebView harness, 4 labels
  4.1 % + 11 % before, 0.0 % + 0.0 % at rest). Each pass moves the gradient
  one whole tile from a frame that is almost all the level's colour
  (`effort-sheen`, `effort-sheen-top`), so it starts and stops without a
  jump. `ui-1127b.test.ts`.
  **Thinking off** (2026-12-07): one more level below the weakest, named
  "Off" / "Kapalı" (`lib/models.ts isThinkingOff` / `effortNameKey`: Pi's
  `off` and the `none` of Codex and Copilot read the same; Grok offers no Off,
  since it refuses `none` on a model with levels (1.0.116, 2.0.25); it used to
  say "None"; `effortLabel` names a level everywhere it is shown: the
  picker, Settings → Models → Default effort and Claude's subagent effort,
  Settings → History's model line), plain (no effort colour, `effortTier` skipped), first in
  `EFFORT_ORDER`; the unnamed default (`middleEffortIndex`) is the middle of
  the levels that think, so a leading Off moves nothing. The turn footer says
  "thinking off". Offered ONLY where the model's own list holds it, never
  from a guess: Claude Code 2.1.326's `list_models` answer carries
  `supportsThinkingOff` per model, and `catalog::parse_claude_models` puts
  `off` (model.rs `THINKING_OFF`) in front of a model's levels when it is
  true and the model has levels (a lone Off would leave no way to say "on").
  On 2.1.326 and 2.1.358 it is false for every model listed without a sign-in: their requests stay
  `thinking: {type: "adaptive"}` with the switch (probed against
  fake-anthropic.py), so today Off shows for Claude only on an older model a
  listing offers; Claude's fallback flag set has no Off. A Claude turn at
  `off` gets `MAX_THINKING_TOKENS=0` (`engine::CLAUDE_THINKING_TOKENS`, the
  CLI's documented switch; its hidden `--thinking disabled` does the same but
  is newer) and NO `--effort` (a model that caps effort without thinking
  refuses a high one). Codex: `model_reasoning_effort="none"` / turn/start
  `effort: "none"`, offered only when `debug models` lists `none` for the
  model (codex-cli 0.180.0's bundled catalog lists it for none; the CLI sends
  any level as it is, even one the model lacks). Copilot `none` and Pi `off`
  were already levels. Claude's `off` is Renviel's own, so it is never
  guessed: a model the listing doesn't hold (typed, saved from an older
  list) gets every listed level but Off (`lib/models.ts onlyWhereListed`),
  and `engine::effort_for_model` drops a session or Settings `off` when the
  model's levels are unknown (the Settings level, else the CLI's own, goes
  instead; the footer says what was sent). So a typed model that could turn
  thinking off can't from Renviel until a listing names it. Probes (`#[ignore]`, offline, sandbox-exec):
  `engine::real_claude_thinking_off_reaches_the_request` (claude-sonnet-4-5,
  registered first as a listing with Off would leave it, since an unlisted
  model never gets Off: off → `thinking: {"type":"disabled"}`, high →
  `budget_tokens: 31999`; rerun 2026-12-07 on 2.1.326),
  `engine::real_codex_effort_none_reaches_the_request` and
  `codex_rpc::real_app_server_effort_none` (`reasoning.effort: "none"`).
  Unit: `claude_thinking_off_only_where_the_model_allows_it`,
  `claude_thinking_off_is_the_budget_variable_not_an_effort`,
  `src/thinking-off.test.ts`. Not verified: a real model's answer with
  thinking off (only the request was seen), a signed-in Claude listing that
  marks any model `supportsThinkingOff`, a Codex remote catalog listing
  `none`, Copilot `none` on the wire, `MAX_THINKING_TOKENS` in an
  account's settings.json `env` (it would win over Renviel's), the picker in
  WKWebView / WebView2. The variable is process-wide, so the session's Claude
  subagents run without thinking too.
- **Composer and model choice** (2026-11-14; `lib/stash.ts`,
  `lib/transcript-view.ts`, `lib/steer.ts followUpAction`, `lib/models.ts`
  favourites, `lib/new-session.ts`, `components/ComposerMenu.tsx`,
  `ComposerSettings.tsx`, `fast_mode.rs`, `locales/composer.ts`,
  `src/composer.test.ts`). **Stash**: ⇧⌘S in the composer or the + menu's
  Drafts → "Stash draft" sets the draft aside in localStorage `renviel-stash` (per
  viewer, newest first, ≤ 20, the oldest dropped and said); the same submenu
  restores one into any session (text appended after a blank line,
  attachments merged); read-back keeps only plain absolute attachment paths
  (no `..`, no control chars). **Send and new**: ⌥⌘Enter (and a + menu item)
  sends, then App opens the start view (since 2026-11-27, `openStartRef`
  with a prefill; it was the sidebar's New session dialog) with the
  session's folder (a branch session's `worktree.origin ?? repo`) and
  account. The dialog has an optional first message: Start session opens and
  sends it, "Start in background" (`createSession({send, background})`) sends
  it without showSession. The dialog closes only once the session exists
  (`Sidebar startNew`): when `onCreate` returns null (an error toast, or the
  branch-folder consent answered no) it stays open with what was typed. The
  first message goes through `lib/new-session.ts sendFirst`: a send that
  send_message refuses becomes the new session's draft (`addToDraft`). Start
  in background toasts "… started · Open" only after the send went out, else
  `composer.bgDraft` with Open. **Follow-up**: `Settings.follow_up` ("queue"
  default | "steer", Settings → Personalization → Chat): Enter while a turn
  runs queues or adds to the turn, ⌘Enter the other; `followUpAction` steers
  only where `canSteer` (App passes `onSteerText` only then) and the message
  is text-only; a refused `steer_turn` is queued with a toast; the queue
  button always queues. **Favourites**: `Settings.model_favorites` [{provider,
  model}] (≤ 30 `FAVORITES_MAX`, deduped by `clean_composer_prefs`, a new one
  checked like a model id in `check_choice_ids`, never on argv); the
  picker's star (⌘D stars the row in focus, preventDefault keeps App's split
  key off) puts a model first in the short menu, or first under its account in
  More models, from the next time the menu opens; ⇧⌘M opens More models. The
  star is main window only: session windows and the split pane write no
  settings (a test greps); they show the starred models first
  (`lib/chat-settings-props.ts`), the star disabled.
  **Fallback model**: `Settings.fallback_models[provider]`, Settings → Models
  → Claude "Use when the model is busy"; `engine::claude_fallback` adds
  `--fallback-model <id>` to Claude turns of vendor accounts only (never an
  endpoint), a plain id that isn't the turn's own model (alias / [1m] / case
  aware); the CLI's `system/model_fallback` line is a notice row (`code:
  model_fallback`). Probed on claude 2.1.325 with fake-anthropic.py's
  `FAKE_OVERLOADED=<model,…>` (529s): three retries on the main model, then
  the fallback answers the same turn (ignored
  `real_claude_falls_back_when_overloaded`). **Fast mode**: Codex only, per
  session, off by default (`Session.fast`, `set_session_fast` refuses other /
  endpoint accounts): `-c service_tier="fast"` on exec (new and resumed) and
  app-server; codex 0.169.0 then sends `service_tier: "priority"`
  (fake-responses.py logs it; ignored
  `real_codex_fast_mode_reaches_the_request`). The picker's switch says it
  uses the plan's limits faster. Fast belongs
  to the session's own turns on its account: side runs (second opinions,
  workflow review steps, the diff review, commit / PR text, side questions)
  start from `main::side_run_view` with Fast off; `switch_provider` turns it
  off when the session moves to another profile, and the undo JSON keeps
  `fast`, so switching straight back restores it
  (`tests::a_side_run_view_drops_fast_mode`). Claude Code's fast mode is NOT
  offered: `--settings {"fastMode":true}` passes the SDK opt-in on 2.1.325,
  but availability needs an online check (`/api/claude_code_penguin_mode`)
  and the CLI says it "requires usage credits" on a subscription (extra
  billing: the owner's call). **Transcript views**: `Settings.transcript_view`
  (normal | thinking | verbose | answers) from the chat header's eye button (a
  popover on a plain button: the header is a drag region) or Settings →
  Personalization → Chat (the pane beside and session windows follow it,
  `lib/chat-settings-props.ts`; the eye button is the main window's, it
  writes Settings); Thinking opens thinking, Verbose also opens the
  steps, Answers only hides step runs but keeps the agent's visuals; cards,
  errors, plans and answers show in every mode; a row the person toggled keeps
  its state. Chat's draft / attachments state starts from `loadDraft` (React's
  dev double mount used to save "" over a draft a new session was given).
  Verified: Rust and vitest tests, the two ignored probes, the `?demo` mock
  (all four views on the showcase session in both themes). Not verified: the
  Tauri window, Windows, a real account's fallback or Fast turn.
- **The composer's bottom row** (owner, 2026-12-22, draft C with changes;
  `components/ComposerFrame.tsx`, `src/composer-frame.test.ts`; the chat and the
  start view share it): ONE frame (`COMPOSER_FRAME`; the grey tray round it is
  gone) with the text across it, starting at one line in the chat, and under it
  a row with only + (its cross under the text's first letter), the mic and
  Send. What the message goes with is on a quiet line under the frame
  (`COMPOSER_LINE`): mode, folder, branch, then the armed goal, web search and
  extra folders; at the right end the account · model chip and the context
  ring. That line stays one row (`LINE_LEFT`: a long branch is cut first); web
  search or extra folders may add a second. **Send and Stop are one button in
  two states** (`SendButton`: the same 28 px circle in the text's ink, never
  red; stopping = a spinner in it; the second click of a double click on Send
  doesn't stop the turn it started, one on Stop doesn't send what is in the box
  when the turn has just ended, and a held Enter counts once). The mic is always its own button beside it
  and has a red dot only while it listens; both boxes draw one `MicButton` over
  one hook (`hooks/useDictation.ts`, `src/mic-button.test.ts`). Queue, side question, review
  comments and status lines stand above the frame as they were; a status
  line's icon starts at the frame's text (`STATUS_LINE`). 184 px → 126 px with
  its margins. What the parts are (2026-10-25, owner): the mode menu lists only
  the account's CLI's modes (`providers.ts perm`, checked against each
  installed CLI's `--help` that day; how it looks: **Composer menus** above), and is
  not shown when there is one mode; then the account chip (no switch icon any more),
  the model · effort chip right after it (ONE `ModelPicker`: a split into two
  chips the same day was undone, they belong together), and one Usage button
  (Settings → Usage; a `--warn` dot while a window is 80% used) where the
  quota text ("14% left · resets 17:40", the deleted `QuotaChip`) was.
- **Quotes and dashes stay as typed** (2026-12-28, macOS;
  `main::keep_typed_punctuation`): WebKit follows the system's smart quotes and
  dashes in every field (`"` → `“`, `'` → `’`, `--` → `—`), which changes a
  command in a message. Two fallback defaults registered before the first web view
  turn that off in all of the app's web views, the in-app browser's too; nothing is
  stored and no system setting changes. Text replacements (`omw`) and spelling
  still follow the person's settings. Tried in the real window.
- **Dictation on Windows** (2026-10-26; `win_dictation.rs`,
  `lib/win-dictation.ts`, `src/win-dictation.test.ts`; the `windows` 0.61
  crate with `Media_SpeechRecognition`, the version tauri already uses).
  WebView2's `webkitSpeechRecognition` has no service behind it, so on
  Windows the composer's mic now drives the system's own recogniser:
  `WinSpeechRecognition` has the Web Speech API's shape (continuous, interim
  results, `onresult` / `onerror` / `onend`, start / stop / abort) and Chat
  picks it when `hasWinDictation()` (Tauri + a Windows user agent).
  `win_dictation_start(lang)` builds a `SpeechRecognizer` for the UI language
  (another region's where Windows has only that; none at all is
  `language-not-supported`, never the system's language instead), compiles the free-text dictation topic, starts a
  continuous session on a thread of its own that holds it until
  `win_dictation_stop(run)`, and reports `win-dictation` `{run, kind:
  hypothesis | result | end | error, text, error}` to the window that asked;
  one recogniser at a time. Errors in the Web Speech API's words:
  `0x80045509` (online speech recognition off) → `speech-privacy` (toast →
  Settings → Privacy → Speech), `E_ACCESSDENIED` → `not-allowed`
  (Microphone), a session ending on `TimeoutExceeded` → `no-speech`,
  `MicrophoneUnavailable` → `audio-capture`, `NetworkFailure` →
  `speech-network` (a plain network toast, the mic stays on — unlike
  WebView2's `network`), `TopicLanguageNotSupported` →
  `language-not-supported`. Nothing is downloaded (no whisper.cpp).
  Verified: the Windows typecheck (clippy for x86_64-pc-windows-msvc), a
  Rust test of the error words, 3 vitest (events → results, start refusals,
  a stop during start ends the recogniser). **Not verified: anything at
  runtime** (no Windows here): that the free-text topic works without a
  network, the HRESULTs as listed, threading of the WinRT handlers, the mic
  privacy prompt, a non-English language.
- **Dictation words and fillers** (2026-11-14; `lib/dictation-words.ts`,
  `components/DictationSettings.tsx` in Settings → Personalization,
  `Settings.dictation_words` / `dictation_fillers`). `cleanDictation` runs on
  each FINAL dictated piece in `useDictation`'s `onresult`. That covers WebKit and the
  Windows recogniser (`WinSpeechRecognition` uses the same handler). With
  `dictation_fillers` on (off by default) it removes filler sounds only (um, uh, uhm, erm, hmm, mmm, eee, ıı, ımm, ahh; never a
  word with meaning such as like / şey / yani; "mm", "hm" and "ee" count only
  with three letters, a match written in capitals — MM, EE, HM, UM — is never
  a filler, and Turkish "Ee," stays). It also replaces the person's words,
  whole-word and case-insensitive (heard → written; an empty "written" removes
  the word). Interim text shows as heard. A phrase split across two final
  pieces isn't matched. Imported (validated, ≤ 100 words). Verified: vitest,
  Settings in the browser mock. Not verified: a real recogniser on either OS.
- **Quick actions** (Settings → Shortcuts, `settings.quick_actions`
  `{name, command, on_worktree}`, `lib/quick-actions.ts` pure + tested,
  `QuickActions.tsx` editor; `update_settings` trims them and drops ones
  without a command): the terminal toolbar's ▶ menu, ⌘K "Run …" and
  ⌥⌘1…9 / Ctrl+Alt+1…9 (`actionForKey` on `e.code`; never AltGr —
  `getModifierState("AltGraph")` — which is Ctrl+Alt on Windows and types
  `{` on many layouts) → `terminals.ts runInNewTerminal`: a NEW shell in
  the session's folder, the command typed once the shell has been quiet
  250ms after its first output (typed ahead, the tty echoed it before the
  prompt; 3s fallback for a silent shell), and the Terminal panel shows.
  `on_worktree` steps run in one shell joined with `&&`
  (`worktreeSetup`) when a worktree session is made (`worktreeReadyRef`:
  New session on its own branch, the chat's branch chip, both Compare
  sides). "Edit quick
  actions…" opens Settings on Shortcuts (`SettingsModal initialCat`).
- **Context ring and model windows**: the ring is `session.context_used /
  context_window`, persisted by `run_turn` from the CLI's own numbers. A window
  belongs to ONE model, so `Session::clear_context` empties the pair when the
  model override really changes (`set_session_model`) and on every
  `switch_provider` (both branches, incl. the undo one). Chat's `ctx` also
  treats a persisted pair as STALE (`lib/context-window.ts isStaleContext`:
  `session.last_model` vs the effective model `session.model ??
  settings.models[provider]`, spelling-tolerant `sameModel`, never when either is
  unknown) — dimmed, tooltip "previous model's last reading"; a live `context`
  event always wins. `ModelInfo.context_window` (serde default, skipped when
  None) is filled ONLY from the CLI catalogs: codex `debug models`
  `context_window` (what Codex runs the model with: 500k for gpt-6.1-sol /
  -terra and gpt-6.2-sol, 272k for the rest, checked 2026-12-28; none has 1M),
  opencode `models --verbose` `limit.context` (checked on the installed
  opencode). `ModelInfo.max_context_window` (same serde rules) is codex's
  `max_context_window` (872k), kept only when larger than `context_window`; not
  shown (the picker's row has the window the CLI runs it with, `windowAside`)
  and never used for the ring. Claude, cursor, etc. have no catalog window: no
  table is invented. **The circle under the send button** (owner, 2026-11-15;
  `components/ContextRing.tsx`, `lib/context-ring.ts` pure + tested in
  `src/context-ring.test.ts`): always on the line under the message
  box, at its right end, its centre on Send's (the line's `pr-[11px]` + its own
  12 = the frame's 1 px stroke, 8 px gap and Send's 14), in every Chat (main, split pane,
  session window). Outer ring = the context (empty and dimmed until a reading,
  dimmed when stale; > 75% warn, > 90% destructive; the empty panel promises
  no reading, and for a CLI that never reports one says so:
  `reportsContext`; none now, Kiro was, removed 2026-11-26), a thinner inner arc = the
  account's tightest LIVE limit window as used (`liveWindows`, signed-in
  accounts only; no arc without one, never a made-up 100%; foreground, warn
  from 80% used, destructive when used up). Tooltip and aria-label say both
  (`ringLabel`). A click opens the context numbers + "Compact now", every live
  window with % left and its reset, plan / credits when known, the snapshot
  note, and "Usage details" → Settings → Usage (`onOpenUsage`; App and the
  split pane pass it, a session window has none). Verified in the browser mock
  (both themes). Not verified: a stale rule false positive for a CLI that
  reports a model id unrelated to the alias the person picked, and the UI in a
  real window.
- **What fills the context** (Claude only; `context_breakdown.rs`,
  `main::context_breakdown_of`, `lib/context-breakdown.ts` pure + tested in
  `src/context-breakdown.test.ts`, `components/ContextBreakdown.tsx`): the
  ring's panel lists the parts of a Claude session's context: a bar in pieces,
  one row per part by size, rows that are made of something open in place (one
  at a time; the panel then keeps its height and scrolls, so the row stays
  under the pointer), free space last, then the compact line, "Compact now"
  and the limits as before. Other providers keep the plain bar.
  - **Source**: Claude Code's `get_context_usage` control request, asked when
    the panel opens and once per turn (`useBreakdown`), never at a turn's end:
    a plain `claude -p` turn reads no stdin, so asking there would have changed
    how every turn runs. It goes to a process of its own, a fork that keeps
    nothing (`fork_pending` + `TurnGuards::ephemeral`, hooks off through a
    `--settings` file) with the turn's own command otherwise and no message.
    Measured on 2.1.358 against a local fake API: 0 requests, no file changed,
    no hook run, 70 ms plus the MCP servers' start (`mcp_status` until none is
    `pending`, 5 s at most), the total equal to the last request's size.
    Always `detail: "summary"`: without it, and on a CLI that ignores it
    (2.1.98), every part is counted through the account's API, so a version
    before `SUMMARY_SINCE` or an unknown one isn't asked.
  - **Nothing is stored.** A pending rewind or seed (the CLI's conversation
    isn't the one shown), a stale reading (another model's), a folder refused
    until it is trusted, an update running or no answer: the plain bar.
  - **Two numbers, one panel**: the ring's leads and the rows are fitted to
    it. What it has more goes to Messages (the last answer, a running turn;
    "Other" in the opened row), what it has less shrinks every part alike; the
    two further apart than double are two states of the conversation: the
    plain bar. After a `/compact` with no request behind it the ring has no
    number (`run_turn` `compacted_last`: Claude's result sums up the whole
    session, the transcript's last request is from before), and the panel goes
    by the parts' own sum.
  - Tools the CLI loads only when needed are outside the window: one quiet
    line, not in the bar. Renviel's own tools aren't registered for the
    reading (that would take them from a running turn); what they hold is in
    Messages. The compaction's reserve has a row only while the CLI compacts by
    itself (`cli_auto_compact`); where its window is smaller than the model's,
    all past the point it compacts at. Messages are blue and the rest greys:
    the colours name parts, they are no progress (which is never blue).
    "Manage MCP servers" / "Manage skills" open Customize (`onOpenCustomize`; a
    session window has none, then no link).
- **Compact** (2026-10-18; `lib/compact.ts` pure + tested, `main::compact_session`,
  `codex_rpc` `TurnSpec.compact`, the context ring's popover, the `/compact`
  built-in, the offer above the composer). **Nothing compacts without the
  person's yes** (owner's rule): past 85% of a fresh context reading, sending a
  message first shows "The context is N% full. Compact before sending?" —
  Compact and send / Send as it is / not now (the draft stays);
  `Settings.auto_compact` (default on) turns the offer off. The CLIs' own
  automatic compaction is OFF unless `Settings.cli_auto_compact` (Advanced →
  Context): Claude gets `DISABLE_AUTO_COMPACT=1` (`engine::CLAUDE_NO_AUTO_COMPACT`,
  as of 2.1.289; its manual `/compact` still works —
  `DISABLE_COMPACT` would stop that too), Codex `-c
  model_auto_compact_token_limit=1000000000000` on exec and app-server (accepted
  by 0.155.1). The cost, said in the setting: a very long turn may stop at the
  context limit. How each CLI compacts: Claude's `/compact` goes out bare as a
  turn (`compact_boundary` → the "Context compacted" notice); a Codex session
  with a thread runs `/compact` on the app-server even with Live answers off
  (`rpc_spec(…, compact)`): `thread/compact/start {threadId}` instead of
  `turn/start`, the run ends at the compaction item / `thread/compacted`, a
  refusal is an error (no `exec` fallback, which would send the text to the
  model) — verified on codex 0.155.1 against fake-responses.py
  (`codex_rpc::tests::real_app_server_compacts`, ignored). Every other CLI gets
  Renviel's: `compact_session` lets the CLI's thread go and the next turn starts
  a fresh one from `handoff::compact_seed` (deterministic note, no model call),
  clears the context reading and leaves a `system/info` "compact" row; refused
  mid-turn, for Claude / Codex (`compact:native`) and without a thread
  (`compact:nothing`). After a Claude / Codex "compact and send" the message
  waits in the queue behind the `/compact` turn. The ring under the send button
  opens: used / window, how this CLI compacts, whether Renviel asks, "Compact
  now" (and the account's limits, see Context ring above). Not
  verified: Claude's `/compact` and `DISABLE_AUTO_COMPACT` on a real account, a
  real model's Codex summary, Renviel's compaction on a real non-native CLI.
