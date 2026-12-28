# Customize: skills, plugins and MCP servers

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **Customize: skills + MCP servers** (2026-10-18; shown as "Customize" /
  "Özelleştir" since 2026-10-22, owner's call — "Automations" before that, and
  "Customize" on its first day; `components/CustomizePage.tsx`, `CustomHero.tsx`,
  `SkillTile.tsx`, `McpDirectory.tsx` (was McpDirectoryPage), `lib/skills.ts`, `skills.rs`,
  `scripts/skills-catalog.mjs` + `skills-curated.mjs`, `src/skills-catalog.json`,
  `src-tauri/skills-manifest.json`, `locales/customize.ts`). One page,
  in Renviel's look: tabs Skills / MCP servers / Plugins
  (the third since 2026-10-22, below), each with
  "Yours" / "Discover", a search, category chips, Nova's featured strip, cards
  with a "+" (the featured strip and the MCP page's browser section are plain
  cards: their dot grid went, owner 2026-10-22). **Heroes** (owner 2026-10-22:
  draw the eye, not too big): each tab opens with a small card
  (`CustomHero.tsx`): an eyebrow, a one-line promise, the lead, number chips
  (skills · sources · open licences; servers · one-click ones = no required
  setup field · OAuth or the person's own key) and, while "Yours" is open, a
  "Browse the directory" button to Discover; at its right, only while the page
  is at least 42rem wide (`@2xl/custom`), a picture that moves a little — the
  skill category tiles floating (`SkillTile.tsx Tile`, shared with the cards)
  or six server logos wired to the app icon by dashed lines that flow toward it
  (four passes when the tab opens, then still: an SVG dash flow repaints every
  frame, 2026-12-09)
  (`.custom-hero*` in styles.css; a neutral card, no dots, no spectral fill;
  reduced motion stills it). **MCP categories**: every directory entry has a
  `category` (`MCP_CATEGORIES`: code, browser, web, docs, work, data, ops,
  design, tools; a test keeps every chip non-empty and named in both
  languages) and Discover has the Skills tab's chip row (`ChipGroup`: one
  radiogroup, ←/→ move between chips); the browser section shows only under
  "All" with no search. The sidebar's top nav, ABOVE
  the accounts (owner 2026-10-18): "New session" first (2026-10-22, the same
  dialog as the sessions heading's +, `openNewSession`), then
  "Customize" (the Blocks icon, opens this page; the first MCP logos at its right) and
  "Scheduled tasks" (`AutomationsSidebarRow`, the inbox with its unread count; it
  opens the scheduled tasks page). The top nav's page rows (Customize,
  Scheduled tasks) show as selected (`isActive`, aria-current=page)
  while their page is on screen. No hover "+" on these rows (owner, 2026-10-25): a
  row with ui/sidebar's `SidebarMenuAction` keeps 32px free at its right even when
  not hovered (`group-has-data-[sidebar=menu-action]/menu-item:pr-8`), so their
  logos and count sat left of the others'; `sidebar-colors.test.ts` keeps the action out of
  the top nav. Settings → MCP's "browse" opens MCP → Discover. **The skill catalog** is curated, 95 skills
  from 20 sources pinned to a commit each (64 from 8 until 2026-10-22):
  anthropics/skills, openai/skills, obra/superpowers, vercel-labs/agent-skills,
  huggingface/skills, cloudflare/skills, supabase/agent-skills,
  trailofbits/skills, and since 2026-10-22 addyosmani/agent-skills,
  getsentry/skills, expo/skills, callstackincubator/agent-skills,
  google-gemini/gemini-skills, microsoft/playwright-cli, mcollina/skills,
  stripe/ai, firebase/agent-skills, neondatabase/agent-skills, prisma/skills and
  pulumi/agent-skills (left out then: MPL-2.0 or unlicensed repositories, a skill
  at a repository's root, which the generator can't express, and
  claude.ai-, Codex- or Notion-only skills). Only open
  licences (Apache-2.0, MIT, CC-BY-SA-4.0): Anthropic's docx / pdf / pptx / xlsx
  ("all rights reserved") and the Figma skills in openai/skills (Figma's terms)
  are out on purpose, and the generator refuses archives, native binaries,
  symlinks, submodules, > 200 files, a file > 2 MB or > 8 MB in all
  (openai's cloudflare-deploy: 312 files; web-artifacts-builder stays out too,
  it targets claude.ai artifacts). Re-read and moved to newer commits on
  2026-12-28. Out since: Trail of Bits' C and Rust reviews, which stop unless
  the whole plugin around them is installed (an install here is the skill's own
  folder). Kept at the older commit: `neon` (its newer text has the agent talk
  a person into a paid plan and back to reset the free limits). Hugging Face's
  LLM trainer and local models went too: upstream removed both as outdated. A skill taken out of the catalog stays
  in the accounts that have it: Yours lists it by its own name, still "From
  Discover" and with Remove (`installedRow`). Superpowers' Executing plans runs scripts of Subagent-driven
  development, and its description says to add both. Short en / tr descriptions are written by hand from each
  SKILL.md (`--describe` prints them). **Install** (`skill_install(profile, id)`):
  the webview names a catalog id only; `skills.rs` fetches exactly the
  manifest's files from `raw.githubusercontent.com/<repo>/<commit>/<path>/…`,
  checks size + SHA-256 of each (the generator also checked each against its
  git blob hash), writes a temp folder beside the target and renames it into
  place (a failed or tampered download leaves nothing), sets 755 on files git
  marks executable, and drops a `.renviel-skill.json` marker. Target =
  the account's own skills folder: Claude / Codex `<home>/skills`, OpenCode
  `<home>/opencode/skills` (the folders setup_sync mirrors to); other providers
  have none. A folder Renviel didn't make (the person's own, a "Use my CLI
  setup" copy) is never replaced (`skill:exists`) or removed (`skill:not-ours`).
  Nothing runs at install; a card says "Scripts" and the picker warns when a
  skill holds scripts the agent may run. "Yours" lists every skills folder per
  account (catalog title + localized text for ours, "Yours" badge for the rest),
  Update when the catalog's commit moved or a copy of ours has no
  `ATTRIBUTION.md` yet (`InstalledSkill.attributed`: installed before the
  licence travelled with it), Remove for ours, reveal the folder.
  No GitHub API call at install (no rate limit). Updating the catalog: bump a
  commit in `skills-curated.mjs`, `GITHUB_TOKEN=$(gh auth token) node
  scripts/skills-catalog.mjs --describe`, re-read, then run it without the flag
  (writes both JSON files; stars are that day's; a skill whose files are
  the same as before keeps its commit, or Yours would offer an Update that
  changes nothing). Verified: Rust tests
  (manifest shape, path rules, a wrong body refused with no leftovers, an own
  folder never replaced or removed), the ignored
  `skills::tests::real_install_from_github` (three skills from GitHub, every
  hash re-checked), 5 vitest, the page in the browser mock (`?skills=fail`
  refuses installs). Not verified: a CLI actually using an installed skill in a
  turn, Windows at runtime (no exec bits; paths). **Licences travel with each
  copy** (2026-10-21): most skill folders hold no licence file of their own
  (2026-12-28: 61 of the 95 get the source's root licence, 28 carry their own, 6
  — Vercel's — have none to copy), while MIT and Apache-2.0 ask for the licence text with every
  copy and CC-BY-SA for the author, the licence and a link. The manifest now
  carries `license` (SPDX) and, where the folder has none, `license_file` = the
  source's root licence at the pinned commit (sha256 + size, checked against git's
  blob hash by the generator), which the install writes into the folder; every
  install also gets `ATTRIBUTION.md` (source repository, commit, folder, licence +
  SPDX link, "unmodified copy", not affiliated). Vercel's repository has no licence
  file at all (its README and SKILL.md frontmatter say MIT): its attribution says
  so instead of inventing a copyright line. `every_skill_knows_its_license`, the
  install test and `real_install_from_github` (now with a Trail of Bits and a
  Vercel skill: licence hashes and the attribution on the real downloads) cover it.
- **Customize → Plugins** (2026-10-22; `plugins.rs`, `src/plugins-catalog.json`
  — one file both sides read, `include_str!` in Rust —, `lib/plugins.ts`,
  `components/PluginDirectory.tsx`, `CustomHero` kind `plugins`,
  `locales/customize.ts`). Claude Code and Codex plugins (commands, subagents,
  skills, hooks, MCP and language servers in one package) from the vendors' own
  marketplaces. **Renviel never writes a plugin**: every step is the account's own CLI
  with `--json` (`claude plugin marketplace add|list`, `plugin list
  [--available]`, `plugin install|uninstall --scope user`; `codex plugin list
  [--available]`, `plugin add|remove`), run as the account
  (`engine::cli_env_ops_with(.., None)`: no endpoint token, nothing here calls a
  model), in `~/.renviel`, in its own process group, capped (30 s to list, 240 s
  to add a marketplace or install, 60 s to remove), after `checkpoint::available`
  (git) and under the account's own `engine::account_files_lock` (never the
  global one, so other accounts' turns start meanwhile): Codex's `plugin add` rewrites the
  config.toml that holds Renviel's MCP block, Claude's the settings.json that
  "Use my CLI setup" merges into (`real_clis_install_list_and_remove` runs the
  real codex between two `sync_codex_config` writes: both survive). The webview
  names a catalog id (install) or an id the account's own list holds (remove,
  scope "user" only — "managed" is an organisation's; one another installed
  Claude plugin's manifest lists under `dependencies` is refused with
  `plugin:required-by:<names>` until the person says yes: Claude itself removes
  it with only a "required by" warning the JSON drops, probed on 2.1.332). `-y` / `--accept-command`
  are never passed, so a plugin that installs by running a command its
  marketplace declares stops and is reported (`plugin:command`). **Which id**:
  the account's `plugin list --available --json` decides (`find_available`: the
  entry's name in one of its marketplace's names). Claude's official
  marketplace is `anthropics/claude-plugins-official` (Apache-2.0, ~315
  plugins; Anthropic pins the external ones by sha), added unpinned the way the
  CLI's own `/plugin` adds it (`owner/repo#ref` would pin it; not used: the CLI
  keeps its official marketplace current itself); `plugin` commands and `-p`
  turns never add it by themselves. Codex's curated catalog is `openai/plugins`
  (no repository licence; most plugin manifests say MIT) under three names:
  `openai-curated-remote` on a ChatGPT sign-in (OpenAI's remote catalog, which
  `list --available` fetches; an install is recorded on the ChatGPT account and
  synced to its other Codex homes — read from the source, not observed), else
  `openai-curated` / `openai-api-curated` (API key or no sign-in). Those are
  RESERVED names (`marketplace add openai/plugins` is refused) that arrive only
  with Codex's own startup sync (a shallow git checkout into
  `$CODEX_HOME/.tmp/plugins`), which `plugin` commands never start: when the
  entry isn't listed and no remote catalog is, `warm_up` runs a bare `codex
  app-server` as the account (stdin held open, no request) until
  `.tmp/plugins.sha` is written anew (≤ 60 s; ~8–10 s here, ~94 MB), then looks
  again (`plugin:not-in-catalog` otherwise). **What turns load** (probed offline
  against the fake APIs): claude 2.1.289 `-p` lists the plugin and its skills,
  commands, agents and MCP server in `init`, and its SessionStart hook ran —
  every Renviel turn is a new process, so SessionStart hooks run every turn;
  `--strict-mcp-config` (untrusted folders) drops a plugin's MCP servers but not
  its skills or hooks; its MCP tools reach Renviel's approval cards like any MCP
  tool. codex 0.160.0 exec and app-server put the plugin's skills
  (`plugin:skill`) in the request and start its MCP servers, but plugin hooks
  don't run (the `plugin_hooks` feature is removed; hooks need trust) and a
  plugin's MCP calls need `[plugins."<id>".mcp_servers.<srv>]
  default_tools_approval_mode` in config.toml, which Renviel doesn't write — its
  Codex turns refuse them, so the Codex catalog holds skill-based plugins only.
  **Catalog** (hand-written en / tr lines, `checked` date): 25 for Claude
  (Anthropic's own plugins of the official repository, four language servers,
  Playwright, Context7, Serena) and 14 for Codex (Superpowers, Expo, Temporal,
  Remotion, OpenAI's build and test kits…), no proprietary-licence entry.
  `parts` drive the "Runs programs" badge and the warning before an install
  (hooks, MCP, language servers), `requires` names a program the computer needs
  (a language server, uv, Xcode, adb). **UI**: the third tab (Puzzle), a hero
  (a plugin's parts fanned out between the two CLIs' marks, links flowing
  outward), "Yours" per Claude Code / Codex account from its CLI's list
  (marketplace label, version, Off when the CLI has it disabled, its MCP
  servers, reveal, remove), Discover with a Claude Code / Codex switch beside
  Yours / Discover and category chips; the "+" offers the accounts of the
  entry's CLI. Discover carries no count on any tab (owner, 2026-10-25: the
  hero's chips say how many). The lists are read when the tab opens. Verified: 6 Rust tests,
  the ignored `real_clis_install_list_and_remove` (both CLIs, offline, a local
  marketplace), `real_claude_installs_from_the_official_marketplace` and
  `real_codex_installs_from_its_curated_catalog` (network, throwaway homes), 9
  vitest, the browser mock (`?plugins=fail` fails installs). Not verified: a
  ChatGPT-signed Codex account (the remote catalog's names and install), a
  signed-in Claude account, a language-server plugin in a turn, Windows at
  runtime. 2026-12-28: all 40 installed in throwaway homes (Claude Code 2.1.358,
  Codex 0.180.0); Security scan came out, its licence covers Anthropic's
  products only. That Claude Code lists its own parts as `…@builtin` in
  `plugin list`, which `parse_claude_list` leaves out: nobody installed them and
  Remove fails on them. Not built: Update (Claude refreshes its official marketplace
  itself), enable / disable, other marketplaces.
- **MCP wiring** (`engine::apply_mcp`, verified 2026-09 against the CLIs'
  source/--help). Server command/args/env never go on argv (`ps` is
  world-readable). codex: `[mcp_servers."<n>"]` tables in a managed
  `# >>> renviel mcp servers` block of `$CODEX_HOME/config.toml`; argv only
  gets `-c mcp_servers.<n>.default_tools_approval_mode="approve"`
  (non-read-only turns, tables actually written). Verified 2026-09-27 on
  codex-cli 0.157.1 with a probe server: without it exec fails "MCP tool
  call requires approval, but approval policy is never"; with it fresh
  (`-s workspace-write`), `resume` and `--approve-for-me` turns all run
  the tool. Recheck after a codex update:
  `src-tauri/scripts/probe-codex-mcp.sh <profile id>` (one real turn).
  claude `--mcp-config` file + `--allowedTools mcp__<n>` (Claude Code's
  normalised name: `[^A-Za-z0-9_-]` → `_`); copilot `--additional-mcp-config @file`; flag-based files are
  deleted when no server is left; opencode
  `$XDG_CONFIG_HOME/opencode/opencode.json` `mcp`; pi the account's own
  `mcp.json`, Renviel's entries merged beside the person's (only Renviel's
  own replaced, tracked in `renviel-mcp-names.json`; a read-only turn gets
  `--no-mcp`); grok `sync_grok_config`: the mcp-servers
  block + `# >>> renviel tool approvals` (`[permission] allow =
  ["WebSearch", "WebFetch", "MCPTool(<server>__*)"…]` — headless Ask mode
  can't get an answer; a config key older CLIs ignore; a server's rule stays
  out while a run works in a project with a server of that name, agent-tools.md),
  skipped when the
  user's config defines `permission` in any form. (qwen's
  `renviel-mcp.json`, amp's `--mcp-config` and kiro's macOS-only
  `~/.kiro/settings/mcp.json` went with them, 2026-11-26.) Managed
  TOML blocks (`strip_managed_blocks` / `mcp_toml_block` /
  `write_managed_toml`): an unreadable file is left alone, a server table
  the user already defines (`toml_defines_path`) is skipped and not
  pre-approved, a foreign table header ends our block, written only on
  change. Config writes = `write_file_atomic` (unique temp + rename, 0600;
  `sync_mcp_files` sweeps stale temps); JSON merges read JSONC and leave
  unparseable files alone (a user-commented JSONC file loses its comments
  when its key changes). Headless turns can't answer approval
  prompts, so tools are pre-approved (the flags / `trust` above) except on
  read-only turns (`Provider::is_read_only_perm` = read_only_perm + codex
  plan; incl. second opinions) and the two "ask me first" modes
  (Claude Ask, Codex Supervised), which keep the gate. Names that fold
  together get `_2`, `_3` for codex; Settings rejects such pairs
  (`settings.mcp.err.collision`). Turns write under
  the account's lock + `mcp_files_lock` (`build_run_command_off`); a changed server list
  makes `update_settings` (trims name/command) rewrite every isolated
  profile's files (`sync_all_mcp_files`, one account at a time under its locks) so removed secrets
  don't linger. `McpServer.profiles` limits a server to some accounts
  (empty = all; `applies_to`): `apply_mcp` scopes the list per profile,
  so a server moved off an account leaves its files on that sync — every
  request carries its servers' tool definitions, so an unneeded server
  costs tokens. `McpServer.off` (2026-12-28) is the accounts it is switched
  off for and wins over `profiles`; it exists because an empty `profiles`
  means every account, so the last one could not be taken away, and because an
  account added later should still get the server. Read and write both through
  `lib/mcp-access.ts` (`reaches`, `setReach`, `pickedAccounts`), never
  `profiles` alone. Settings → MCP picks the accounts (`McpAccounts`; none is a
  valid choice), the message box's + menu switches one account
  (composer.md **MCP servers in the + menu**); the
  directory's Update and the settings import keep both lists. Windows: `.cmd` shims (npx, uvx) become `cmd /c <shim> …`
  (`mcp_spawn`), skipped for args with `& | ^ % < >`; `mcp_test` spawns
  exactly `mcp_spawn`'s output and explains that case. Any other bare name
  PATH holds (uvx.exe, `npx.cmd`, that skipped shim) goes out by absolute path,
  never looked up in the session folder.
  Directory (`src/mcp-catalog.ts`): every entry was run through initialize
  + tools/list; archived `@modelcontextprotocol/server-*` packages are out
  (puppeteer/postgres removed, brave → `@brave/brave-search-mcp-server`,
  slack → korotovsky `slack-mcp-server`), Notion/Stripe use their OAuth
  remotes via mcp-remote, Figma Dev Mode is gone (Figma only admits
  catalog-listed clients). Re-checked 2026-10-22 (packages published and not
  deprecated, repositories not archived, handshakes re-run): Blender's PyPI
  package is now `mcp-for-blender` (old line in `legacy`, telemetry off by its
  README's switch), and 12 entries were added — DeepWiki, Microsoft Learn, AWS
  Documentation, Firecrawl, Azure DevOps (`{organization}`, the new
  `mcp.field.organization`) and the OAuth remotes of Atlassian, GitLab, Vercel,
  Cloudflare, Neon, PostHog and Hugging Face. An OAuth remote is listed only
  when it offers dynamic client registration, which `mcp-remote` needs to sign
  in (so not Slack's or Render's own servers); the remotes were checked to
  answer 401 + `WWW-Authenticate`, never signed in. Slack's community server
  checks its token with Slack at start. Re-checked 2026-12-28, every entry
  started: Atlassian moved to its v2 address (v1 in `legacy`; Update keeps the
  account lists and asks for one more sign-in). Exa is its own keyless remote
  (search and fetch at a free rate limit); the package with a key stays as it is
  and only an empty key gets Update (`McpSignature.blank`). **A directory server
  without its required key is never started** (`McpServer::lacks_key`,
  `mcpLacksKey`, one list in model.rs held to the directory by a test): it only
  ended with an error, and OpenCode waited 34 to 128 s for it on Windows. Any
  other value filled in, or another command, and it starts as before. `npm run catalog-watch`
  (release.md) repeats the check. **The bridge has an exact version**
  (`engine::pin_bridge`, `MCP_REMOTE`): a bare `npx -y mcp-remote` installs
  itself again at each start, so two remote servers of one turn broke each
  other's copy (ENOTEMPTY, "Cannot find package"; most rounds of four at once,
  none with a version). It is set where the server is started, not in the saved
  command, so older installs have it; a version the person wrote stays. Other
  npx servers have the same race only when two sessions start the same one in
  the same second, and stay unpinned so they get their updates. `mcpOutdated`/`mcpUpdated` offer "Update" only
  for a command line the directory itself wrote — a `McpEntry.legacy`
  signature (prefix match, `{key}` = wildcard) or today's line missing a
  later-added fixed env value — never for a hand-made server that shares
  the name; the update keeps non-blank env keys, `{key}` values and extra
  trailing args. When the catalog changes a command line, add the old one
  to `legacy`. `mcpRetired(server)` needs a name AND signature match.
- **MCP values in the keychain** (2026-12-10, `mcp_secrets.rs`,
  `src/lib/mcp-secrets.ts`). Secret = every non-empty `McpServer.env`
  VALUE (a key can't be told by its name: `DATABASE_URL` holds a password;
  an `mcp-remote` header is `${VAR}` in args, filled from env). Env names,
  command, args and the server's name stay plain: they are listed, checked
  on import and matched against the directory (Settings puts keys in env).
  One exception Renviel wrote itself: the retired Postgres entry
  (`RETIRED`, `npx -y @modelcontextprotocol/server-postgres {dsn}`) put the
  DSN, password included, in args, and that server reads it only there, so
  its args[2] is kept like an env value (`secret_arg` / `mcpSecretArg`):
  moved at the next launch, resolved by `mcp_launch` (`resolve_args`: a
  missing item gives "" in its place; Test checks the resolved args for
  cmd metacharacters), shown as saved in the editor and as dots in lists.
  settings.json and the webview hold `renviel-keychain:<32 hex>` in the
  value's place; one keychain item per value (service `com.renviel.app`,
  account `mcp-secret:<id>`; one item for all would pass Credential
  Manager's 2560-byte limit). keyring 3 writes a Windows password as
  UTF-16, so one item holds 1280 units: a longer value (a service-account
  JSON, a long JWT) goes over `mcp-secret:<id>.1`, `.2`… (`Parted`; every
  part but the last is full, so a read goes on only past a full part and a
  short value is one read). macOS keeps one item. The id is its own, not the server's or the
  variable's name, so a rename moves nothing; `update_settings` stashes
  (`stash`, outside the store lock), saves, then deletes the ids the new
  list no longer names (`removed_ids`, only after the save succeeded). The
  webview can hold what it sent for a moment, so a plain value equal to a stored one's
  takes that reference again (no new item per save); a reference the
  stored list doesn't hold (an old export, a file from another computer)
  takes the reference the stored server of the same name holds for the
  same variable, or is cleared when there is none, so an import never
  frees this computer's items. `Store::load` stashes too: plain values from before move once,
  and a value the keychain refuses stays plain (logged, never the value)
  and moves on a later launch. `engine::mcp_launch` resolves references
  (every provider's config, Antigravity's ACP list and Test go through
  it); a missing item leaves its variable out. Reads are cached per launch
  and warmed at launch, before `build_run_command_off`'s global MCP lock,
  before `sync_all_mcp_files`' locks and before Test's spawn (a read can
  wait on a macOS prompt). The CLI config files in each isolated account
  home still hold the values: the CLIs read them there. Settings → MCP shows
  a stored value as "Saved in the system keychain" (no show button);
  the window that saved it too: App's `saveSettings` reads the servers back
  when the list still held a typed value (`typedMcpValue`; until 2026-12-22 it
  kept the typed text, with its show button, until a restart);
  typing replaces it, clearing the field brings it back. A reference whose
  item this computer can't read (settings.json copied or restored, an item
  removed by hand, a denied prompt) shows as "Not in this computer's
  keychain" in the field and "not in the keychain: KEY" in Customize's
  installed list (`useMissingMcpSecrets` → `mcp_secrets_missing`, asked
  again only when the set of references changes). The export
  (`settingsForExport`) writes a stored value as its reference (an id,
  never the value) and a typed, unsaved one as "": imported on the same
  computer the references find their items again, on another they are
  cleared at Save. The import (`keepOwnMcpValues`) also keeps the stored
  reference where the file leaves a variable of a same-named server empty.
  (Writing "" for stored values too lost every key: `removed_ids` freed
  them all at Save.) Orphans (a crash between stash and save,
  a refused save) aren't swept: the keyring crate can't list items.
- **Icon tiles** (owner, 2026-12-01: the coloured category tiles — a hue
  per category on a glowing gradient — weren't Renviel's): one neutral
  `IconTile` (`SkillTile.tsx`, `.icon-tile`): the app's own tones, a hairline
  edge, a faint light along the top, the icon in the text colour; 8 px corner
  up to 32 px, 10 px above. Skill and plugin categories, the heroes' pictures
  and the fallbacks all use it; the only colour on the page is the logos'.
- **Discover, plainer** (owner, 2026-12-01): Discover has no hero (its
  one-line `compact` version went; the full hero shows on Yours only), no
  category chips (skills, servers or plugins: `ChipGroup` and the category
  state are gone; the catalogs keep their `category` for the tiles' icons and
  search) and no picks strip (Nova's "Worth a look" / "Start with these",
  both `Featured`). The MCP page's browser section still leads Discover when
  nothing is searched. What stays above the cards: Yours / Discover, the CLI
  chips on Plugins, the search.
- **The rail's counts** (owner, 2026-12-01: the badge read as big as its
  icon): 14 px on the icon's corner (`data-rail-count`), cut out by a ring in
  the rail's colour; the digit stays at the type scale's 11 px floor.
