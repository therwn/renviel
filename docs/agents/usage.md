# Usage, limits, costs and prices

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **Claude quota** (2026-10-10; it was never read, so Claude accounts showed
  no limits): the stream's `rate_limit_event` → `engine::claude_rate_limits` →
  `RateLimits` (`rate_limit_info.unifiedWindows.five_hour / seven_day
  {utilization 0–1, resetsAt}`, else the top-level `utilization` of the
  `rateLimitType` window; per-model weekly buckets and overage are skipped).
  The runner merges a Claude event into the stored windows by length (an event
  may name one window only). A snapshot of the last turn, never a live read.
  The shape is undocumented and may change (`unifiedWindows` above all; as of
  Claude Code 2.1.289); NOT seen on a real account's stream: if a signed-in turn
  still shows nothing, capture a `rate_limit_event` line first.
- **Grok Build's plan limit** (2026-12-28; `engine::fetch_grok_usage`, in
  `profile_usage` like Codex's live read): `grok usage --json` (1.0.116 on, the
  CLI's own command and sign-in, 20 s cap, `GROK_DISABLE_AUTOUPDATER=1` so a
  read never replaces the program) → `{status, plan, period, usedPercent,
  resetsAt, payAsYouGo}`. Read once on a signed-in free account (2.0.25): 5 s,
  no background service left, `period` null, which is window length 0 = "Plan
  limit" (`windowLabel`; 28 days and more = "Monthly"). Weekly and monthly
  answers come from the CLI's guide, not seen. No API key, no own endpoint;
  pay-as-you-go isn't shown.
- **Usage limit** detection (`engine::is_limit_message`: limit phrases incl.
  `rate_limit_error`/`rate_limit_exceeded`, Codex 0.172's "Your API key /
  project / organization has reached its spend limit." (0.169 said "Quota
  exceeded…"; no reset time, so no auto-continue row), or a 429
  that reads as a status
  — after status/statusCode/code/error/HTTP or an HTTP version, or before
  "status"; never bare "quota"/"429" substrings like a line number or
  claude's `messages.429:` index) persists a
  `system/usagelimit` message. Chat shows the actionable banner while that
  is the last message and no turn is running (the live stream is cleared by
  `done`, so it can't drive the banner), offering other authenticated
  profiles of OTHER providers only (another account of the same provider to
  get past its limit breaks most providers' terms — see Provider terms
  below). **The person picks** (owner, 2026-10-22: a card recommending one
  provider read wrong): a list grouped by provider, each account with its
  tightest window's "% left", nothing chosen until they choose, then
  Continue (the list is a filled pill like the button: an outlined list
  beside a filled button read as a shorter control, though both are 32px —
  measured in Chromium and WKWebView). The footer holds only the "Continue
  automatically at HH:MM" chip and, when accounts of the same provider were
  left out, "Why not my other X accounts?" → the site's FAQ
  (`faq-accounts`), both at the LEFT of the footer (2026-10-25: the link sat
  at the right, alone). The transcript's one-line marker above it is plain
  warning-coloured text, no fill or stroke (same day: it read as a second
  card); so are the status lines over the composer (workflow, goal loop,
  switch, a gone account: `AgentCard.tsx STATUS_LINE`, the icon carries the
  tone), and so are the warnings inside dialogs (the CLI gate, Add account's
  "can't sign in here", an endpoint's plan note, the merge warnings, the
  sign-in error, a Settings page that failed): text in its tone plus an icon.
  `primitives.test.ts` refuses a rounded box with a coloured stroke AND a
  tinted fill (badges and chips keep their pill). Nothing else (owner, 2026-10-22: the card was too
  crowded): the "Or wait for the reset" line and the providers' extra-credit
  links (`EXTRA_USAGE`: Codex credits, Claude usage credits and others) were removed. Switching is never automatic. Right after a
  limit, the account menu marks other accounts of the SAME provider
  (`chat.accounts.sameProviderLimit`) and `requestSwitch` asks before
  moving to one (`app.switch.sameProviderLimit`) — allowed, but a knowing
  choice (main window and session windows by one rule, `session-window.ts
  sameProviderAfterLimit`).
  `onSwitchAndRetry` → `App::switchAndResend`: `preview_handoff(…, resend:
  true)` → `switch_provider(sid, profile, doc, keep = index of the last
  user message)` (drops the dead turn and pushes the divider in one step,
  so it sits right before the resent message) → `send_message` with the
  note silently prepended. If the resend fails, the divider keeps the note
  owed (`owedHandoff`) and the request goes back to the head of the held
  queue.
- **Continue automatically after the reset** (`lib/resume.ts` pure + tested,
  the `UsageLimitCard` row, `Session.resume_at`, App's scheduler,
  `set_session_resume_at`): the weaker twin of switching — waiting on the SAME
  account is allowed. When a reset time is known the card offers "Continue
  automatically at HH:MM"; armed it reads "Will continue at HH:MM · Cancel".
  **Where the time comes from**, in order: `parseResetAt(text, messageTime)` over
  the limit message, else the earliest FUTURE `resets_at` of a window that is
  used up (100 %) in the account's last quota snapshot (`quotaResetAt`; ≤ 8
  days). The forms are the real ones: Claude Code prints `· resets 5pm
  (Africa/Nairobi)` (a 12-hour clock in the machine's zone, the IANA name in
  parentheses; another day = `resets Oct 8, 10am`), Codex `Try again at 3:10
  PM.` / `Try again at Oct 6th, 2026 3:10 PM.` (read from both binaries'
  strings 2026-10-01), plus `try again in 2 hours 14 minutes`, `retry after 90
  seconds`, `retry in 34.5s`, `will reset after 1h25m30s`, `in 3h` and ISO
  timestamps. A wait counts from when the MESSAGE was printed (so a card shown
  after a restart isn't shifted); a bare clock time is its next occurrence;
  `(Zone/Name)` is honoured through `Intl`, daylight-time changes included,
  an unknown zone falls back to the machine's. Times in the past or beyond 8
  days are "no time". The armed time is the reset + 30 s (`RESUME_GRACE_MS`).
  **Persistence and safety**: `Session.resume_at` (ms, serde default, not
  written when unset) lives with the session, so a restart keeps it; the backend
  refuses to arm a session that doesn't end at a usage limit (second opinions'
  cards are looked past), a time further than 8 days or more than 12 h gone,
  and **an interactive-only account** (`interactive_only`: an endpoint
  plan, OpenCode with a coding-plan id except `opencode-go`; Qwen was one
  until its removal, 2026-11-26 — the Rust twin of
  `providers.ts interactiveOnly`; the card also hides the row, and
  `dueResumes` drops such an arming whenever it meets it). Any `send_message`
  clears it (a person's send, a retry, the scheduler's own); a fork never
  copies it (its `Session` literal sets `None`). **The scheduler** is App's: one
  20 s interval plus window focus / visibility, and once when sessions and
  accounts have loaded (never before: an unknown account would look gone).
  Only armed sessions whose time has come are read fresh (`getSession` — the
  list entry of a background session can be stale), then `dueResumes` decides:
  fire when due, idle (no running turn, no workflow), still ending at the limit
  marker and with a request to repeat; drop when the account is gone or
  interactive-only, more than 12 h late, or the session moved on. A fire clears
  `resume_at` FIRST (a send that fails must not return every 20 s), toasts, and
  goes through `sendTo(sid, lastUser.text, attachments, index)` — the same road
  as the message's Retry (the dead turn is cut off, a held queue is released).
  Nothing sends while Renviel is closed: it continues when the app next runs, up
  to 12 h late. Verified in the browser mock (`?limit=` sets the message; "hit
  the limit" in a prompt ends one turn at it): armed, waited, the scheduler cut
  the dead turn and resent the request, the reply came; the parser against the
  real wording in four time zones (`TZ=` America/Los_Angeles, Asia/Kolkata,
  Pacific/Auckland, the default). **Not verified**: a real limit on a real
  account (none was used up), the OS timer behaviour of a hidden / tray window
  (WebKit may coalesce the 20 s interval — the focus hook covers the return),
  and messages of providers whose limit wording wasn't looked at (cursor,
  copilot, grok; qwen and kiro too until their removal, 2026-11-26: they
  fall back to the duration / quota forms or to no time at all).
- **Storage** (owner, 2026-11-27; Settings → Usage group → Storage,
  `components/StoragePage.tsx`, `lib/storage.ts`, `main::disk_usage` over
  `disk_usage.rs`; `src/storage.test.ts` + its Rust tests): disk usage per
  provider, read-only (it shows and reveals folders, deletes nothing). The
  scan walks, without following symlinks, ~/.renviel minus `profiles/` and
  `cli/` (parts: sessions, attachments, checkpoints, handoffs, visuals,
  other), each account's CLI folder once (its own home, else the CLI's real
  one, OpenCode's `~/.local/share/opencode`; two accounts on one folder share
  one area, `shared` = Use my CLI setup, so the person's use outside Renviel
  is in it), split by `category` on the first path component that names one
  (conversations: projects, sessions, storage, history… / cache: cache, log*,
  tmp, shell snapshots, backups / extensions: plugins, skills, mcp… / other),
  and `~/.renviel/cli` per provider (`installer::npm_package`, platform
  packages included). The largest 12 sessions = their file + handoff notes +
  visuals + every CLI file whose name (or a folder in its path) carries the
  CLI session id. File lengths, not blocks on disk. One stacked bar per
  provider (`STORAGE_COLORS`), each account's parts in its shades, the CLIs in
  their own colours. A big shared folder (~/.codex at 23 GB here) takes a few
  seconds: the page shows a pulse until the scan returns, and "Scan again".
- **Settings → Usage** (`UsagePage.tsx` over `lib/usage-stats.ts` and
  `lib/usage-heatmap.ts`, pure + tested; simplified 2026-10-18 on the owner's
  call — the old page with range, stacked chart, provider filter and
  accounts / models / projects tabs read as cluttered). The ONLY usage view in
  the main window: the top bar's usage icon and a sidebar account row (click,
  or "Usage details" in its menu) open Settings on this page (`App.openUsage`;
  the old `UsageSheet` / `UsageOverview` side sheets are gone; the tray keeps
  its own popover). Everything covers the same span, the heatmap's 53 weeks.
  Top to bottom: (1) **Daily activity** (`UsageHeatmap.tsx`): a calendar heatmap,
  one square per local day ending today (weeks start Monday in Turkish,
  Sunday in English), counting messages / tokens / API cost (own toggle, cost
  only when something was priced); four shades at the quartiles of the
  active days (token counts are heavy-tailed); streaks (longest, current —
  today doesn't break it). Hover names the day in the line under the grid
  (no floating tooltip); the grid is one `role="img"` with the summary as its
  label, the squares aren't focusable. (2) **Providers**: each signed-in account's limit windows; a provider
  multi-select (`ProviderMultiSelect.tsx`:
  chips with × in a searchable field — two at most, the rest behind a "+N"
  chip that lists them in its own small popover —, a panel with ticks; Radix Popover + CSS
  `.ms-*`, no motion lib; nothing picked = all; it only narrows the cards:
  every account is still read) and an order: Limit (closest to running out first, the default),
  Usage (12-month tokens) or Name (`profile_usage` for
  all accounts on open + Refresh, a module cache so a revisit opens filled, a
  failed read keeps what was known, `quotaSourceNote` for snapshots, honest
  empty states — never "will show up after the next turn"), plus a line with
  what that account ran in the 12 months (`accountSlices` keyed
  `accountKey(provider, "p:<id>")`: tokens · sessions · ≈ cost). (3)
  **Biggest sessions**: the five with the most tokens, click opens the
  session. Activity is dated per message (never `session.updated_at`), in
  local days, skips a fork's copied prefix, and every event is attributed to
  the account that ran it (`accountAttribution`). Dates use the UI language's
  locale. Dev mock: `?usage` seeds ~2.5 months of history, Pi,
  OpenCode, Grok, Copilot and Antigravity accounts (seven providers in all)
  and live / snapshot limits. (2b, 2026-12-09) **Unattended work** after
  the providers: the daily token budget for unattended work (one field,
  saved on blur, "Today: X of Y tokens") and, over the last 7 or 30 days
  (a two-way switch), tokens, runs and ≈ cost per scheduled task (from the
  inbox rows and their sessions' turn records, merged with the tally:
  `taskUsageFromRuns` + `mergeUsage`) and per workflow (the per-day tally;
  `usageBy`; a deleted one keeps its last name with "deleted"). See automation.md "Token budgets for unattended
  work".
- **Turn costs** (`lib/pricing.ts`, `engine::reported_cost`, `main::turn_cost`;
  owner's rule 2026-10-10: the number comes from the PROVIDER, not from us, and
  where a price isn't clear none is shown). "≈ $x" (`CostLabel`, `fmtCost`; an
  estimate, i.e. not the CLI's own number, wears an info icon whose tooltip
  says so in one sentence, owner 2026-10-10) in
  TurnFooter, History, Compare and Settings → Usage. **Precedence**
  (`turnCostInfo` → `{usd, source}`): (1) `TurnMeta.cost_usd`, what the CLI
  itself reported (source `cli`, tooltip `ws.cost.tipCli`); (2) (a price the
  person set, until 2026-11-27: **Own prices and model names** below); (3)
  else the FALLBACK table, the turn's real tokens at the vendor's published list price
  (source `list`, tooltip `ws.cost.tip`; older turns and CLIs that report no
  money); (4) else nothing. A guessed token count (`tokens_est`) is never
  priced, a zero is never shown, and the Usage page adds both kinds up
  (`ws.cost.tipMixed`). Either way: roughly the bill on an API key, the
  API-equivalent value on a subscription (nothing is charged per turn).
  **What the CLIs report** (probed 2026-10-10 on this Mac against the fake
  APIs, no account): **Claude Code 2.1.289** `result.total_cost_usd` is the
  session's RUNNING total: a `--resume`d process restores it from the
  transcript's `cost-state` record, `--fork-session` carries it to the new id,
  subagent requests are in it, a turn that fails at the API repeats the total
  it began with, and a stopped turn prints no result. So a turn's cost = what
  the total grew by: `Session.cli_cost {id, total}` keeps the last total per
  CLI session (a fork copies it with the shared id), a new session starts at 0,
  and a resumed session with no total kept (an imported terminal session, a
  session from before this, the turn after a stopped one) gets NO cost for that
  turn and a baseline for the next. `modelUsage.<m>.costBasis` is `list` for a
  model the CLI holds a price for and `unknown` for one it priced with a guess
  (a made-up model id got a cost): only `list` is kept. Never counted twice: a
  retried attempt replaces the first, a second opinion is its own fresh CLI
  session and never touches the session's total, and the turns of a session add
  up to the CLI's own total (`real_claude_reports_its_cost`, ignored, the real
  binary under `sandbox-exec`). **OpenCode 1.18.31** `step_finish.part.cost` is
  that step's own cost from its catalog rates (`models --verbose` `cost {input,
  output, cache {read, write}}`); the runner sums the steps (an id once). A
  model without a rate reports 0 and the catalog prints explicit zeros for it,
  so a free model, a coding plan and "unknown" look the same: a zero is dropped
  and such turns show nothing (decision: never "$0.00"). The CLI already does
  the multiplication, so Renviel doesn't compute from the catalog rates itself.
  **Nothing found**: codex 0.160.0 (`turn.completed`, rollouts, `debug models`;
  `credits` is the account's balance), qwen (removed 2026-11-26).
  Copilot's `--usage-output-file` gives credits; not wired.
  **Leads NOT wired** because no real line was captured: `total_cost_usd` /
  `cost_is_partial` on grok (undocumented, as of 1.0.41). Claude's `list_models` "$in/$out per Mtok" text is only
  compared by model-watch, never used to compute. **The fallback table**: USD
  per 1M tokens for models read on the vendors' own pages (Anthropic, OpenAI
  Standard, Gemini paid, xAI; `PRICES_CHECKED` 2026-12-28); anything else
  (Copilot's credits, Kimi, Qwen, retired ids) has none. Claude ids
  parse to family + version; a dated price (Gemini 3.6 and 3.8 Flash until
  2026-12-31, Gemini 4 Carbon and Argon until 2026-11-30) is picked by the
  turn's own date. Not counted there: cache writes,
  long-context tiers, batch / fast / priority, data residency. No Haiku 5.5
  (priced by prompt length with a step at 100k tokens; model-watch's
  `PRICE_LEFT_OUT` names it, against Claude Code's price line and models.dev
  alike) and no Gemini 3.7 / 3.5 Flash (off Google's price
  page since 2026-10-10: removed, old turns included). Gemini 2.5 Pro / Flash
  (retired 2026-12-01, Google's deprecations page) answer with their
  replacements at the replacements' rates: 2.5 Pro turns from 2026-12-01 cost
  what 3.8 Flash does (dated rows), 2.5 Flash = 3.5 Flash-Lite's unchanged
  rate. 2026-11-26:
  Fable / Mythos 5.2, GPT-6.2 Sol / Astra, GPT-6.1 Terra, Gemini 4 Neon /
  Carbon / Argon / Hydrogen and Gemini 3.5 Flash-Lite added; `o4-mini` and
  `grok-build-0.1` removed (no longer on their price pages). 2026-12-22:
  Opus / Sonnet 5.6, GPT-6.3 Astra and Gemini Helium added, every other rate
  read again and unchanged; GPT-5 (mini, nano, pro) and o3 left OpenAI's price
  page but their own model pages still price them, and Gemini 4 Argon is
  answered by Carbon at Carbon's rates since 2026-12-15. models.dev already
  shows the 2027 price of Gemini 3.8 / 3.6 Flash (and so of 2.5 Pro): that
  drift is expected until 2027-01-01, our dated rows hold both. Google's page
  moved to aistudio.google.com/docs/pricing. `npm run model-watch` says when to re-check the pages (a rate that
  differs from models.dev or from Claude Code's own price line, a date older
  than 30 days) and lists whose costs come from the CLI
  (`costSourceFindings`: drift when `reported_cost` stops reading a field).
  Dev mock: Claude turns carry `cost_usd`. **Not verified**: a real account's
  numbers (whether a subscription login also says `costBasis: list`, cache-write
  and long-context pricing inside Claude's total), OpenCode subagent steps (the
  stream shows the main session only), a real `run_turn`
  in the app (the hook by compile and unit test), Windows at runtime.
- **Own prices and model names**: REMOVED 2026-11-27 (owner: the section
  went from Settings → Usage, and with it the setting, so no price nobody can
  see any more keeps changing the numbers; `model.rs` drops the two keys from
  an older settings file at its next save, the import ignores them;
  `src/ui-1127.test.ts`). What it was (2026-11-14; `lib/pricing.ts setPriceBook /
  ownPrice / aliasOf`, `lib/price-settings.ts`, `components/PriceSettings.tsx`,
  `Settings.price_overrides` + `model_aliases`, `model::PriceRate`). Settings →
  Usage → Prices (under the Usage page) sets USD per 1M tokens (input / cached
  / output) per model id, and model ids priced as another model. Keys are
  case-insensitive. App sets the book during render (useMemo); SessionWindow
  sets it from its settings copy. `turnCostInfo(t, when, book)` order: the
  CLI's own `cost_usd` (never replaced) → the person's price (by the id, else
  its alias's; source `own`, tooltip `arv.cost.tipOwn`) → the list price of
  the aliased id. An endpoint turn ignores `cost_usd` as before and gets no
  list price, but does show an own price. Imported (validated, ≤ 200
  entries). Display only. Verified: vitest, the browser mock. Not verified: the
  Usage page's totals with own prices in the real window.
