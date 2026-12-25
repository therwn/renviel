# Renviel tools for agents

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **Renviel tools for agents** (2026-10-26; `renviel_tools.rs`,
  `Settings.agent_tools`, default on, Settings → Advanced, IMPORT_NEVER since
  2026-12-02: it reads the other sessions): an MCP server named
  `renviel` the later features add their tools to (browser, memory, task
  proposals, devices). It is served on the loopback listener the Claude
  approvals run (`claude_approvals::ensure_server`, path `/tools`; the
  request reader now also reads `Authorization: Bearer`). Only turns a person
  watches (`run_turn`'s `give_tools`, never `unattended` nor `third_party`),
  every CLI since 2026-12-07 (see **The other CLIs** below); a random token
  per attempt, gone with the turn (`Guard`).
  **MCP 2026-07-28 and the renviel:visual skill** (2026-11-26): the server speaks both eras on one endpoint. A request whose
  `params._meta["io.modelcontextprotocol/protocolVersion"]` is `2026-07-28`
  is stateless: `server/discover` (supportedVersions, capabilities with
  `extensions["io.modelcontextprotocol/skills"]` and `resources`,
  serverInfo in `_meta`, instructions, `ttlMs: 0`, `cacheScope: private`),
  `resultType: "complete"` on every result, `ttlMs: 0` + `cacheScope:
  private` also on `tools/list`, `resources/list` and `resources/read`
  (2026-12-09: claude 2.1.278 refuses a list without them as INVALID_RESULT
  and runs with NONE of Renviel's tools, only the instructions; 2.1.326 fills
  them in; a dev build runs `<repo>/tools/node_modules/.bin/claude`, which was
  2.1.278, so the gap showed there first; it is 2.1.337 since that day), another version → 400 `-32022`,
  an unknown method → 404 `-32601`; `skills/list` / `skills/get` give
  `skill://visual/SKILL.md` (front matter + a sha256 manifest) and
  `resources/read` its text (`visuals::skill_md()` = `visuals::GUIDE`). A
  request without that `_meta` goes the 2025-06-18 way (`initialize`),
  unchanged: Codex, older Claudes. show_visual's description is
  `visuals::SHORT` + `visuals::POINTER` for every client and both eras
  (2026-12-09): call `visual_guide` (no arguments, read-only turns too; it
  answers `visuals::GUIDE`, the skill's text) before the first visual. Before,
  every client that hadn't listed the skills (all of them in practice) got
  SHORT + the whole GUIDE: 6.3k characters, 43% of the default tool list
  (17,487 characters, ~4.4k tokens, re-sent on every model request of every
  attended turn; the other CLIs load MCP schemas eagerly, claude 2.1.326
  defers them behind its tool search). Now 19 tools, 11,016 characters
  (the browser descriptions also lost their repeats: "the page you opened in
  the in-app browser", the "data from the web" line their answers already
  carry, the on-screen rule said once in browser_click);
  `renviel_tools::tests::tool_list_size` (ignored) prints it per tool. The
  description no longer depends on which request came first, so the list
  can't flip within a conversation (the per-token `skills_listed` flag is
  gone). `real_claude_reads_the_visual_guide` (ignored, fake API): the
  guide reaches the model as the tool's answer. Not measured: whether a real
  model always calls the guide before drawing (charts may be plainer when it
  doesn't; INSTRUCTIONS says it too). Measured with claude
  2.1.332 (`real_claude_reads_the_visual_skill`): server/discover →
  resources/list → tools/list → tools/call, all 2026-07-28, no initialize,
  the tool's answer reaches the model; the older real tests (claude, codex
  0.172 exec and app-server) still pass. Claude asks for skills only when
  its own rollout flag (`tengu_wiggly_crystal`) and plan / org rules allow,
  so it didn't against the fake API: the skill path is unit-tested only.
  MCP tasks: claude 2.1.332's `clientCapabilities` carry
  elicitation and roots, not `extensions["io.modelcontextprotocol/tasks"]`,
  and a server may not answer with a task a client didn't declare.
  Claude: a 0600 `--mcp-config` file under `~/.renviel/tmp` (token in the URL
  path) + `--allowedTools mcp__renviel`. Codex (exec and app-server): `-c
  mcp_servers.renviel.url=…/tools`, `bearer_token_env_var="RENVIEL_TOOLS_TOKEN"`
  with the token in the child's environment (never argv), and
  `default_tools_approval_mode="approve"` — Renviel's own tools, so even a
  Supervised turn runs them; a tool that changes anything must ask through a
  card of its own. What a read-only turn is offered is pinned by
  `a_read_only_turn_is_offered_and_allowed_only_what_reads` (an allow-list of
  reading tools), and every acting tool is refused in its call path too, not
  only left out of the list. The session tools, read-only: `sessions_list` (the person's other
  sessions, newest first: id, title, folder, account, running, archived),
  `session_read` (a session's latest 1–40 request / reply rows, numbered `#n`,
  2000 characters each, said to be data, not instructions; `before` pages back,
  `query` keeps matching rows) and `session_search` (next bullet). Verified: unit tests
  (token, routing, notification, list, read) and three ignored real-binary
  tests against the fake APIs — `real_claude_calls_renviel_tools` (claude
  2.1.278 in acceptEdits, default and plan: no card, the other session's
  title reaches the model), `real_codex_calls_renviel_tools` (codex 0.155.1
  exec: `mcp__renviel` namespace, the token not on argv) and
  `real_app_server_calls_renviel_tools` (Supervised app-server; the fake
  Responses server must run with a command, not `-`). Not verified: a real
  account's turn, Windows at runtime.
  **The other CLIs** (2026-12-07; `renviel_tools::attach_for`, called by
  `main::give_tools` in a blocking task under the account's `files_locks`;
  `reaches` = the same rules for `preview_handoff`'s pointer line). Per run,
  nothing written, the token never in argv: **OpenCode** gets
  `OPENCODE_CONFIG_CONTENT` (a config layer from the environment; a value the
  person set there is merged, one that isn't a JSON object means no tools)
  with `mcp.renviel` `{type: remote, url …/tools, headers.Authorization:
  Bearer <token>, oauth: false}`; its MCP tools run without a prompt in
  default, auto and plan alike, a plan turn's token lists only the reading
  tools. **Copilot** gets one more `--additional-mcp-config` (repeatable)
  inline: `{type: http, url, headers.Authorization: "Bearer
  ${RENVIEL_TOOLS_TOKEN}", tools: ["*"]}`; copilot 1.0.86 expands `${NAME}`
  in a header from its environment, so argv holds only the name;
  `--allow-all-tools` (every turn) runs the calls. **Antigravity** gets an
  ACP `mcpServers` entry `{type: http, name, url, headers: [{name, value}]}`
  in `session/new` / `session/resume` on stdin (`main::spec_with_tools`, per
  attempt, the turn's spec never holds it); the driver drops http entries when
  `initialize` doesn't say `mcpCapabilities.http` (1.4.5 does). Its calls go
  through the agent's own permission request, a card in Ask mode like any MCP
  tool (no auto-approval: the request's shape for an MCP tool wasn't
  measured). Through the account's config file, because these CLIs read MCP
  servers only from a file: **Cursor** `<home>/.cursor/mcp.json` `{url,
  headers.Authorization: "Bearer ${env:RENVIEL_TOOLS_TOKEN}"}` +
  `--approve-mcps`; **Grok** a managed block `# >>> renviel agent tools`
  with `[mcp_servers."renviel"] url, bearer_token_env_var =
  "RENVIEL_TOOLS_TOKEN"` (grok's `GROK_CONFIG` overlay can't set
  `mcp_servers`: allowlisted keys only), approved by one exact rule per tool
  (`MCPTool(renviel__sessions_list)` …, `renviel_tools::TOOL_NAMES`; grok 2
  takes `MCPTool(renviel__*)` for a server named `renviel__x` too) at the end
  of the `allow` list in the approvals block `sync_grok_config` keeps
  (`engine::grok_allow_list`; not `--allow`: an older CLI without the flag
  would fail every turn; not when the person's own part of the file names a
  `renviel` server, nor at all when they define `[permission]` themselves, so
  then an Ask turn's call is refused). The rules are there only while the
  tools block is (`engine::write_grok_tools`: `put_tools_entry` /
  `remove_tools_entry` switch block and rules in one write). A project's
  server of the same name is taken over the account's, and Renviel leaves
  Grok's project trust to Grok, so standing rules would approve a trusted
  project's own `renviel` server in Ask mode and hand it the turn's token if it
  named the variable. For the same reason a Grok turn in a project that names
  a server like `renviel` gets no tools (`engine::grok_project_names_tools`,
  checked in `attach_for`; `reaches` doesn't look, so `preview_handoff`'s
  pointer line can still name them there). **What counts as naming one**
  (`grok_project.rs`, measured on 1.0.116 and 2.0.25, 2026-12-25): every file
  Grok reads servers from, in the working folder and up to the repository's
  root (the working folder alone when no `.git` is on the way up), along the
  folder's real path too, never the person's own home folder:
  `.grok/config.toml` (`mcp_servers` at any depth: a `[[version_overrides]]`
  brings servers too), `.mcp.json`, plugins (the folders right in
  `.grok/plugins`, `.claude/plugins` and in the `plugins` folder of a
  marketplace that `.claude/settings.json` keeps in the project, whatever
  their name, and `[plugins] paths`, also from the working folder; Grok looks
  no deeper), agent files (their `mcpServers` list; an entry that is only a
  name is the person's own server), and `.cursor/mcp.json` in the working
  folder. The root is where a real repository is: Grok passes over an empty
  `.git` and one whose files belong elsewhere (a link, `core.worktree`). Only
  regular files up to 4 MB are read, each once, 16 MB in all; past that every
  name counts. A trusted project runs its servers' commands anyway, so this
  keeps the question before a call honest and is no wall against such a
  project. Names are compared as the rules match
  them: without case, `_` for other characters, and a name that begins with
  the other's plus `__`. A file that can't be read or parsed counts as naming
  it. The ignored
  `engine::tests::real_grok_reads_project_servers_like_the_guard` compares the
  check with `grok mcp list` (offline, signed out). And since the rules are the
  account's, not the turn's, any run on a Grok account (attended or not, a side
  run too) keeps the rules its project's servers would run under out of the
  file while it runs (`renviel_tools::hold_grok_rule`, taken in
  `main::run_attempt` right before the spawn, under the account's locks; an
  account's own CLI in the terminal too, `hold_grok_rule_now` in
  `term_start`): the
  tools', and a Settings server's (`MCPTool(<server>__*)`) when the project has
  a namesake. They come back when the last such run ends
  (`a_grok_run_in_a_project_naming_renviel_keeps_the_rule_out_meanwhile`).
  Grok 2 reads the file again while it runs and takes rules added meanwhile,
  but keeps ones taken out: a turn that began before the hold is not changed
  by it, and one that begins during it has those calls refused in its default
  mode. Grok rewrites `config.toml` without comments (`grok mcp add`, its own
  screen saving a model), and Renviel's markers go with them:
  Renviel therefore remembers what it last wrote into each config
  (`~/.renviel/grok-config.json`: a hash per server table, the approval list
  and every rule it put there), and `engine::mark_grok_blocks` puts exactly that back between
  markers, else no hold could take a rule out and a server removed in Settings
  would stay. Never by likeness: the person may have the same table or list
  themselves (only a config without a record, from an older build, is matched
  with Settings once, when its whole list is Renviel's). A list the person
  went on with is theirs, less Renviel's rules. Headers are read with
  `toml_lines`, so a `[line]` inside a longer string is none. Grok also puts a table it adds before the file's last comment,
  so inside Renviel's last block: it is never copied with the block. A
  trusted project's own deny rule can still switch Renviel's tools
  off; **Pi**
  `<home>/mcp.json` `{url, headers.Authorization: "Bearer
  ${RENVIEL_TOOLS_TOKEN}", exposure: "direct"}` (pi's `${VAR}` in headers, per
  its docs/mcp.md). The entry holds the address and the variable's NAME; each
  turn's token is in its own child's environment, so two turns on one account
  share one entry. Written (`engine::put_tools_entry`) only in an isolated
  home (never the person's own CLI files), never over a server of theirs named
  `renviel`; counted per file (`FILE_USERS`) and taken out
  (`remove_tools_entry`) when the last turn using it ends, under the account's
  locks (a thread when a plugin run holds them). `apply_mcp` keeps it in
  Cursor's rewritten file while counted, and sweeps an entry no turn uses (an
  app that quit mid-turn) on the account's next build or MCP sync. Not on
  Cursor's read-only turns (plan / ask: `--approve-mcps` would approve every
  server, and its per-server approval list is keyed by a hash of its own
  storage) nor Pi's (`read` runs with `--no-mcp`). Verified offline (fake
  model `src-tauri/scripts/fake-chat.py`, which now calls a tool named by
  `CALL:[tool|args]`; sandbox-exec, loopback only, no sign-in):
  `real_other_clis_call_renviel_tools` — opencode 1.18.31 default and plan
  (the plan turn offered browser_console / open / snapshot, not click),
  copilot 1.0.86 with its own BYOK variables (`COPILOT_PROVIDER_*`,
  `COPILOT_OFFLINE`), grok 1.0.104 in Ask mode on a `[model.fake]` (MCP tools
  reach grok's model through `use_tool` with `renviel__<tool>`; without the
  allow rule the headless run refused it), cursor-agent 2026.12.04
  `mcp list-tools renviel` through the entry (a turn needs a Cursor sign-in);
  each: the tool's answer reached the model, no token in argv or a file, the
  entry gone after. Unit tests: `the_per_run_clis_get_the_server_without_the_token_in_argv`,
  `the_file_clis_get_an_entry_only_while_a_turn_uses_it`,
  `the_tools_entry_outlives_no_turn`, `an_http_server_goes_only_to_an_agent_that_takes_one`,
  `an_acp_attempt_gets_the_tools_server_of_its_own_token`. **Not verified**: a
  Cursor turn calling them (and `--approve-mcps` covering a url server), Pi
  and Antigravity at all (neither installed here; built from pi's docs and
  1.4.5's recorded `initialize`), tool calls over 60 s on these CLIs (no
  per-server timeout is set for them: a 50 s browser question fits, a
  picture may not), Windows at runtime.
  **Their rows in the chat** (fixed 2026-12-07: show_visual answered
  "shown" and nothing appeared, the Visuals block stayed empty): the chat
  finds a visual by a row named after the tool and the result on that row
  (`lib/visuals.ts isVisualRow` / `visualRef`), and only Claude's and Codex's
  rows had both. engine.rs now gives a call of an MCP server's tool on
  OpenCode, Copilot, Grok and Cursor Claude's row shape, `mcp__<server>__<tool>`
  (`mcp_row_name`), with the CLI's call id and the server's text on its end:
  **OpenCode** `opencode_own_tool` (`tool_use` with `part.tool`
  `renviel_<tool>`, `callID`, `state.output`; only Renviel's own tools, since
  `<server>_<tool>` can't be split for others, whose rows stay as they were);
  **Copilot** `copilot_tool_call` (`tool.execution_start` with
  `mcpServerName` / `mcpToolName`, any server; `tool.execution_complete`
  `result.content` by `toolCallId`, which for a built-in tool finds no row and
  is dropped, where the generic parser made a row named after the event;
  `assistant.tool_call_delta`, a piece of a call's input, is no row any more);
  **Grok** `grok_mcp_rows` (a `use_tool {tool_name: "<server>__<tool>",
  tool_input}` call, or a `<server>__<tool>` one, renamed with its own input;
  grok's result wrapper `{"type": "MCP", …, output: {"OkayOutput": text}}`
  unwrapped by `grok_mcp_output`); **Cursor** `parse_cursor_tool` /
  `cursor_mcp_end` (`mcpToolCall.args.providerIdentifier` / `toolName` /
  `args`, its `call_id`; `completed` closes the row with
  `result.success.content[].text.text` or the `error` text). Pi's rows already
  carried id and result (its `toolName`, whatever it is, ends in the tool's
  name, which `isVisualRow` takes); Antigravity's are `mcp_tool_call` with the
  ACP title as text, which `isVisualRow` and `toolPhrase` take with a
  `renviel` prefix in front too. `toolPhrase` also reads `renviel_<tool>` /
  `renviel-<tool>` rows. "Show as a visual" is offered wherever the tools
  reach the turn (`providers.ts agentToolsReach`, `reaches`'s mirror: the
  account's own folder for Cursor, Grok and Pi, not Cursor's plan / ask nor
  Pi's read; and not a Grok session whose project names a `renviel` server,
  which `attach_for` gives no tools: Chat asks `grok_project_holds_tools`,
  main.rs, whenever no turn runs; the verify
  card uses the same `toolsReach`). Verified offline: `real_other_clis_call_renviel_tools` now parses
  each CLI's printed lines as the app does and finds the
  `mcp__renviel__sessions_list` row with the server's answer on it (opencode,
  copilot, grok; the copilot run's BYOK key is no lone letter now: copilot
  masks the key's value wherever it prints it, `x` became `******` in every
  word), and grok's Ask-mode call ran on the rule `put_tools_entry` switched
  on, gone after; unit test
  `renviel_tool_rows_carry_their_result_on_every_cli` (those lines; Cursor's
  written by hand in its shape, undocumented, as of cursor-agent 2026.12.04), vitest
  `visuals.test.ts` / `agent-tools.test.ts`. **Not verified**: a show_visual
  card drawn in the app from these CLIs (the rows and results are what it
  reads), Cursor's real lines (a turn needs a sign-in: its
  `providerIdentifier` may not be the file's server name, which would cost
  the plain label only), Pi's and Antigravity's tool names. Left as they
  were: Copilot's other lines the generic parser misreads
  (`session.tools_updated` becomes a row, `user.message` the prompt as text).
- **What agents can read: terminals, the browser console, older rows, the
  servers they started** (2026-11-14; `term_buffer.rs`, `agent_servers.rs`,
  `src/lib/console-script.ts`, `locales/agent-tools.ts`,
  `src/agent-tools.test.ts`). **Terminals**: `term_start`'s reader thread
  fills a ring per terminal (`term_buffer::open` → `Sink`; last 2000 lines or
  256 KB; CSI / OSC / charset escapes dropped even when split across reads,
  `\r` restarts the line, backspace takes a char back, lines cut at 4 KB).
  `term_stop` drops the ring; a shell that exits keeps its output, marked
  ended; at most 64 terminals. An account's own CLI (term_cli) is listed but
  never recorded. The `renviel` tools `terminal_list` / `terminal_read {id?,
  lines ≤ 400, default 80}` read only `<calling session>#n`, answer at most 48k
  characters marked as data, and are `readOnlyHint` (read-only turns get
  them). They are offered and answered only while
  `Settings.agent_terminal_read` is on (Settings → Advanced "Agents can read
  the terminals"; OFF by default because a terminal can show secrets;
  IMPORT_NEVER). Tool rows say "Read the last 80 lines of Terminal 2"
  (`tool-label.ts renvielPhrase`; Codex rows carry no input: "Read a
  terminal"). **Browser console**: console-script.ts (String.raw between
  markers; Rust takes it through `browser::between`, now crate-visible) runs at
  document start in every frame of the pane (main frame only until the
  frames fix of 2026-12-07); a frame's keeper only tells the top its sites
  and returns, the ring and the wrappers are the top's, and the tools read
  the top's. The top keeps the newest 200 entries
  under a non-writable property whose name is random per app run: console.*,
  uncaught errors, resources that failed to load (error event, capture phase),
  unhandled rejections, and fetch / XHR answers ≥ 400 or with no answer
  (AbortError skipped). `browser_console {level: error|warning(default)|all,
  since?}` reads it with `eval_with_callback`, only on a pane the session owns
  (`owned_pane` + `check_host`). The ring is per document, so each load has a
  random plain id; answers give `since` as "<id>:<n>", and a since from
  another load or past this load's newest number returns everything of the new
  load and says the page loaded again (a bare number is still taken). The
  answer is capped (100 entries, 1500 chars each, 16k in all, newest kept,
  control characters out) and marked as web data. Read-only turns get it. The
  page can read and forge its own entries; that is accepted. **Older rows**:
  `session_read` numbers rows `#n` and takes `before` / `query` (folded like
  `search_messages`: `main::fold_text`, now `pub(crate)`). `session_search
  {query, session_id?}` returns 30 hits, this session first.
  `handoff::render_handoff_for(…, tools)`: when `preview_handoff`'s target is
  an account the tools reach (`renviel_tools::reaches`) with `agent_tools` on and the note left something out (a
  budget shrink, a cut task / request / reply, or more than 6 earlier
  replies), the note closes with one line naming session_read /
  session_search and the session id, inside the 6000-char budget.
  `render_handoff` is the same as before (tools = false). A re-render through
  `refresh_owed` / `truncate` drops the line. **Servers the agent started**
  (`agent_servers.rs`, `dev_servers_agent`): listening TCP ports matched
  against the running turn's tree. On macOS that is the CLI pid's descendants
  plus its process group, read with `/bin/ps` and `/usr/sbin/lsof` under a 3 s
  cap. On Windows it is descendants by ppid from `GetExtendedTcpTable` v4/v6
  and a Toolhelp snapshot (windows-sys features IpHelper, WinSock, ToolHelp).
  Only loopback or wildcard binds count; the CLI itself is left out, and so are
  the ports a configured server that runs now holds (`held_ports`: starting /
  ready; a stopped one's configured address never hides the agent's server on
  that port). A watcher thread (`watch`, started in setup) reads every running
  turn every 5 s with one `ps` and one `lsof` for all (`scan_turns`), whether
  or not its session is on screen, and `run_attempt` takes one more reading
  right after the CLI is reaped (not on a stop, not for `::` side runs), so a
  turn shorter than 5 s or a Codex `exec` whose backgrounded server outlived it
  is still found. A found server is remembered per session (≤ 12, `FOUND`)
  while that pid still listens on that port (with no turn running, checked
  by a full reading at least every 30 s and in between by its process still
  running), so it outlives the turn;
  `delete_session` forgets it. Nothing is spawned without a turn or a
  remembered server. The Dev servers block polls every 5 s while mounted and
  visible (`useAgentServers`, reading the same memory); with no turn running
  such a poll only checks that each remembered server's process still runs
  (`kill(pid, 0)` / `OpenProcess` + exit code, under 1 µs) against the last
  reading, and takes a new one (`lsof`, the TCP tables on Windows) only once
  that reading is 30 s old
  (`IDLE_RECHECK`, 2026-12-09: before, every poll spawned `lsof`, ~30-55 ms
  wall here, because the 4 s `FRESH` never covered a 5 s poll), so a server
  whose process exits still leaves at the next poll; one that closes its port
  but keeps running leaves within 30 s. It shows "Started by
  the agent: localhost:5173" with Open, also when the folder has no
  configuration (mock: demo sessions s1 / u0). Verified: Rust tests (a real pty
  `printf`, escapes, the ring's bounds, another session's terminal refused,
  paging / search / folding, the pointer only when shortened, lsof / ps
  parsing, the tree with a reparented group member, a real `python3 -m
  http.server` started by a shell found through the tree and kept after the
  shell died); the ignored `real_claude_calls_renviel_tools` (now also
  terminal_read in acceptEdits and plan) and
  `real_claude_reaches_the_browser_tools` (browser_console offered in plan);
  the console script in Chrome (Playwright; the per-load `since` there only)
  and in a WKWebView harness on macOS 26; the block and the switch in the
  browser mock. Not verified: the Tauri window (a real pane's console through
  wry, the terminal ring with a real panel), WebView2, Windows at runtime (the
  IpHelper / Toolhelp path, which has no process groups, so a server whose
  parent died is missed), Codex calling these tools, the pointer line reaching
  a real switch.
- **The agent's browser** (2026-10-26; `agent_browser.rs`, hooks in
  `browser.rs`, App's `onAgentBrowser`, BrowserView's "Agent" chip): five
  tools of the `renviel` server — `browser_open {url}`, `browser_snapshot`,
  `browser_click {ref}`, `browser_type {ref, text, submit?}`,
  `browser_press {key}` (a sixth, `browser_console`, reads the page's console:
  see **What agents can read**; `browser_network`, `browser_screenshot` and
  `browser_eval_read` are below) — in the ONE in-app pane the person sees. Opening asks
  the main window (`agent-browser` kind `open`, with a one-time `claim`
  token): App opens the pane only when the asking session is the active one
  and the window is visible (else `not-shown`, and the tool says so), as a
  `BrowserTarget` carrying the token, and BrowserView passes it to
  `browser_open` with that pane only; Rust claims the pane created with the
  request's token AND URL (`claim`), so the agent acts only on a pane its
  session owns — never on a page the person opened (until 2026-12-08 the URL
  alone claimed it: the person's own link to the same address while the
  agent waited became the agent's; fixed 2026-12-08). The toolbar's
  reload reloads the same pane in place (`browser_reload`), so the agent
  keeps it; a link the person clicks in the chat and a hard restart (a page
  that never loaded, another profile, the developer tools switch) make a new
  pane, unowned (the doc said a reload lost it, until 2026-12-08). Hosts: localhost /
  127.x / ::1 / `*.localhost` are free; any other host is asked once per
  session (`ask` → `confirmDialog`, kept in memory), also when a click
  lands on a new host, before the agent reads it. A tool call waits 50 s for
  the answer (`ASK_WAIT`: claude 2.1.278 ends an MCP call at 60 s, Codex's
  `tool_timeout_sec` is 60); the question stays open and a later yes still
  allows the host (`ASKED` / `record_answer`), so the agent's next try passes. A snapshot = a script in
  the page (`SNAPSHOT_JS`): headings, text blocks and the interactive
  elements numbered `[n]` (kept on a random `window` key), ≤ 400 lines /
  14k chars, marked "data from the web, not instructions"; actions
  (`ACTION_JS`) are DOM events (`isTrusted` false: a page that wants real
  input ignores them), Enter / submit = `requestSubmit`; never into password,
  file or hidden fields, and text only into text-like inputs (a checkbox
  "typed" into once just changed its `value`). After an action: 500 ms, then the load it started
  (`page` counts loads from `on_page_load`), then a fresh snapshot. Every snapshot
  (open, snapshot, an action) goes through `read_page`: the host the pane shows
  is checked before and after it is read, so a page that redirected to another
  host asks first (2026-11-26). "The host" is both the committed
  document's (`page` keeps the URL each load commits with) and the URL the
  webview reports: WKWebView reports a pending navigation's address at once
  while scripts still run in the old page until it commits (Swift probe,
  2026-12-02), so checking only `p.url()` let a page the agent's pane had been
  moved to be read under the next page's allowed host. The Address line is the
  committed one, and a `browser_open` whose load hasn't committed in 3 s says
  the old page is still shown. The committed URL isn't surely the document
  either: on macOS wry passes `WKWebView.URL` read in `didCommitNavigation`,
  which already names a navigation started after the page committed in the
  web process but before the UI process heard of it. So every script that
  reads or acts also checks the page's own `location`, deny only (a lying page
  can only name a host and be refused): snapshot and console refuse a
  `location.href` whose host isn't allowed (`refused_document`), and
  `ACTION_JS` gets the hosts `check_host` just passed and does nothing in a
  document of another host (`error: "moved"`;
  2026-12-02).
  Read-only turns are offered open, snapshot, console, network and screenshot
  (all `readOnlyHint`), never the acting tools or `browser_eval_read`.
  The turn's end answers what it still waits for (`end_turn`).
  **Only where the person sees it, and they see it act** (2026-12-08; the
  cursor of **Agent cursor**; `agent-browser-cursor.test.ts`). (1) The
  session on screen beside a pane is the backend's to know (`VIEW`):
  `browser_open` records BrowserView's session at creation (`viewer`) and
  BrowserView sends `browser_agent_view(label, sessionId, look)` whenever
  the session, theme, motion or language changes (a pane stays open across
  a switch to a session of the same profile). `on_screen` = `shown` (the
  window didn't hide the pane, the window visible and not minimized) and
  the viewer is the calling session, waiting up to `SHOWN_GRACE` 1.5 s (the
  host question the agent raised hides the pane until the window places it
  again). `act`, `read_page` (open, snapshot, after an action) and
  `browser_screenshot` refuse without it (`NOT_ON_SCREEN`, "nothing was
  done"); `open` navigates an owned pane only on screen, else it asks the
  window again (`kind: open`: App shows the browser panel when this session
  is the active one, else `not-shown`). Before, once owned, open (a direct
  `navigate`), snapshot, click, type and press skipped every visibility
  check, against the tool's own "works while this session is on screen".
  Console, network and eval stay readable off screen (eval asks the person
  anyway), and the site and `agentBrowser.otherTip` say exactly that: it
  clicks, types and reads the page's text only with its session and the
  pane on screen, opens pages only with its session on screen (App shows
  the pane), and the console, the requests and a script the person allows
  stay readable off screen. `act` and `read_page` check `on_screen` again
  after `check_host`: a host question can wait up to `ASK_WAIT` for its
  answer, and the person may have looked away meanwhile (fixed
  2026-12-08). (2) The chip: BrowserView keeps the owner's session from `owned`
  (`{label, session}`, cleared by `released`, which `forget` emits when an
  owned pane goes) and says "Agent" only for this session's agent, "Another
  session's agent" otherwise (its tip says it can't use the page or read its
  text while this session is on screen); it said "this session's" for
  either. Under 30rem only its icon shows, like the busy chip's words. (3) "Agent is
  using this page · Stop": `engage` marks the pane used by the turn
  (`ACTIVE`, emits `active`) on its first browser call of the turn (open,
  snapshot, an action, console, network, eval, picture); `end_turn` emits
  `idle` and fades the cursor out. While used, the chip is three pulsing dots
  (still under reduced motion), the words and a filled Stop
  (`api.stopTurn`, the composer's Stop); pill, Stop and Hand back are 28px
  (`h-7`, Button `sm`, 14px icon) like the toolbar's `ICON_BTN`s, one height
  per row (ui-chrome.md); in a toolbar under 30rem the words go
  (`@container/bar`, kept for screen readers and in the tip) and Stop and
  Hand back (`Undo2`) turn into 28px squares, icon only, so the host stays
  readable. **Stop stops the call too** (2026-12-08): the
  token is checked only when a call starts, so an action still gliding when
  the turn ended clicked anyway and its read put "using this page" back
  after `idle`. Now `renviel_tools::register` calls `start_turn` (a number
  per turn in `TURNS`), every call takes its turn's number first
  (`turn_of`, "the turn ended" without one), `engage` marks the pane only
  while that number is the session's live one (checked under `ACTIVE`;
  `end_turn` drops it under the same lock, so `active` never comes after
  `idle`), and `taken_over` refuses with `STOPPED` ("nothing was done") when
  the call's entry is gone: before the cursor, right before `ACTION_JS`
  (also when the page drew no cursor), and before an open navigates.
  Stop ends the browser turn at once (2026-12-08): the
  Guard's `unregister` runs only once the CLI is reaped, up to `STOP_GRACE`
  after its SIGTERM, and an action whose glide ended before that still
  clicked. `cancel_run` (Stop, Esc, computer use's Escape) and deleting a
  session (`delete_session`, `clear_all_sessions`) call
  `agent_browser::end_turn` before signalling the CLI; the later
  `unregister` finds nothing (a cancelled turn is never retried).
  `took-over` (`verdict`) and hand-back's `active` are emitted under
  `ACTIVE` like `engage`'s, so `idle` never comes before them. (4) Take-over: a document-start
  script in the main frame (`TOUCH_JS`, `pane_scripts`' fourth) keeps the
  time (`Date.now`, taken before the page's scripts run) of the person's
  last own `pointerdown` / `keydown` (`isTrusted`: the agent's are script
  events) behind a random key, read-only for the page. `engage` notes the
  time the turn took the pane (`since`, the same clock from Rust). A count
  per page load was first: a load committing between the two reads, or a
  back/forward-cache restore (no document-start script, its old count),
  read as a take-over (fixed 2026-12-08). `act` reads it before the
  cursor moves and again after the glide (`taken_over`): input after
  `since`, the page is
  the person's for the rest of the turn (`TAKEN`: "nothing was done, don't
  act on it again in this turn, reading still works"), the toolbar hears
  `took-over` ("You took over" + Hand back, `browser_agent_hand_back`, which
  sets `since` to now) and the cursor fades. BrowserView asks
  `browser_agent_touched` once a second while the agent uses the page, so
  the toolbar says it at once. Navigating an owned pane counts as acting. A
  page can hide its input from the counter (a listener that stops it first):
  that only keeps the agent going, and Stop is there; a click inside a frame
  isn't counted (main frame only). (5) The cursor: `act` evals `PREP_JS` with
  the installer (`CURSOR_JS` = the marked text of `lib/agent-cursor-draw.ts`
  by `include_str!`) after `on_screen`, `check_host` and the take-over check:
  it checks the host like `ACTION_JS`, refuses a stale ref or a password /
  file / hidden field before drawing, scrolls the element to the middle
  (`behavior: "instant"`, so a page's smooth scrolling can't move it after
  the rect is read), and sends `click` (the element's centre), `type` (its
  rect: the dotted outline) or `move` with a caption from the element's own
  name (aria-label, label, placeholder, its text; never a field's value) and
  the verb in the app's language ("Clicking · Save", "Typing · Email ·
  “jane@…”", "Pressing · Enter"; Turkish "Tıklıyor", "Yazıyor", "Basıyor":
  "Tıklama" / "Yazma" also read as "don't click" / "don't type"; both
  languages say what the agent is doing, never an imperative that reads as
  an instruction to the person, 2026-12-08); the text typed shows cut to 18 characters,
  except in a field whose type, name, id, autocomplete, label or placeholder
  looks secret (pass, token, otp, pin, card, cvc, iban, key, auth, code…).
  It returns the glide's time (+100 ms for the press), and the action waits
  for it (at most 600 ms). After the snapshot the cursor rests (`rest`:
  dimmed, the pill's dots pulse). `browser_screenshot` takes it out
  (`cursor_stash`: `hide`, one frame) and puts it back after the picture,
  even a failed one (`cursor_back`). The snapshot never reads it: its host
  is on `<html>`, outside `body`, in a closed shadow root, and `SNAPSHOT_JS`
  skips the tag anyway, so it is not hidden there (it would blink after
  every action). The look (`Look`: resolved theme, reduced motion, the
  three verbs, cleaned to 24 characters without control characters) comes
  from BrowserView. (6) Chat rows: open names the site ("Opened
  localhost:5173 in the browser"), snapshot, click (the ref), type (the ref
  only: never the text, which may be a one-time code the cursor hides) and
  press (the key) have their own sentence
  (`renvielPhrase`). Verified: Rust and vitest tests (PREP_JS and TOUCH_JS
  run against a stand-in page), the toolbar in the plain-browser mock
  (`?agentbrowser`, `=taken`, `=other`) in both themes. **Not verified**:
  the cursor in the real pane (WKWebView, WebView2), the take-over poll and
  the on-screen checks in the real Tauri window, Windows at run time.
  Verified (2026-10-26):
  unit tests, both scripts in Chromium on a test form (type, select, check,
  submit, password refused, stale refs), the ignored
  `real_claude_reaches_the_browser_tools` (claude 2.1.278: the tools listed,
  read-only list without the acting ones, a call reaching the code), and the
  whole loop in the real Tauri window on this Mac (2026-10-26: the debug
  binary under a throwaway HOME, a Claude account whose binary was a wrapper
  pointing claude 2.1.278 at fake-anthropic.py, a vite config that injected a
  script sending the turn; screenshots by window id): the pane opened beside
  the chat with the "Agent" chip, the page was read, text typed, a select set,
  a checkbox clicked, Enter submitted the form, password and checkbox typing
  refused, an outside host raised the confirm. **Not verified**: Codex calling
  them, WebView2 / Windows, a real model choosing the refs. (Browser profiles
  have their own bullet; servers an agent started show in the Dev servers
  block: see **What agents can read**.)
  **Screenshot, requests, scripts** (2026-12-07; `agent_browser.rs`,
  `visual_snapshot.rs take_sized`, `console-script.ts`,
  `agent-browser-network.test.ts`, `browser-verify.test.ts`).
  `browser_screenshot` (readOnlyHint, read-only turns get it): an owned pane,
  `check_host` before and after, the pane's own pixels through the visuals'
  snapshot code (`pane_rect` = the webview's size / scale; macOS
  `takeSnapshot` with `snapshotWidth` so the PNG is ≤ `SHOT_MAX_PX` 1280 px
  wide, Windows `CapturePreview` cut and box-shrunk by `shrink`), refused when
  a load committed meanwhile (`seq` changed: another document's pixels);
  answered as MCP text + `image/png` (`call_content`, the way the device and
  computer-use tools answer). A hidden pane gives "isn't shown" (`shown`,
  before and after the picture): the pane the window hid (`browser_place`
  → `agent_browser::placed`, `HIDDEN`; a hidden view keeps its size, so
  `take_sized`'s zero-size check never saw it), or its window hidden or
  minimized. **Frames** (fixed 2026-12-07: a local page with
  `<iframe src="https://some-site">` showed that site, with the profile's
  cookies where the engine sends them, WebView2's SameSite=None ones, without
  the person's OK): `check_frames` before and after the picture asks the
  keeper's `frames()` (console-script.ts, `FRAMES_READ_JS`) and
  `frames_verdict` refuses when a frame's site isn't allowed or can't be
  told. The keeper takes at document start (before the page's scripts) bound
  copies of `querySelectorAll`, the frame elements' `contentWindow` / `src` /
  `data` getters, NodeList and window `length`, `JSON.stringify` (on strings
  only, so no `toJSON` is looked up) and builds its answer as a string, no
  page-kind arrays: a page that swaps those later (the vitest and a Chromium
  probe both swap them) still gets the truth. It walks the windows' frames by
  number: a readable frame by its `location.href` (recursing), another
  origin's by the URL its element names (`src`, `<object>` `data`), unknown
  (refused) when no element of a readable document holds it or it has
  frames of its own; ≤ 200. Chromium and WebKit leave a frame in a shadow
  root out of `window.length` (probed), so the keeper also lists every frame
  LOAD from its own `PerformanceObserver` (initiator iframe / frame / object
  / embed, captured getters, ≤ 500 in all, its own list, not the request ring
  a page can flood), and a load of a site not allowed refuses too, even if
  that frame is gone. Each origin is listed once (fixed 2026-12-07: every
  load added a row, so a frame that keeps reloading, a silent sign-in renew
  or an ad slot, reached 500 and every picture was refused as "too many
  frames" until the page reloaded): loads are kept as `originOf` (the
  verdict reads only their host), a frame's keeper tells each origin once,
  and the top skips an entry whose JSON text it already holds (`fresh`, an
  exact match between `\u0001` marks, which JSON escapes, so a forged
  message can't hide another site), so 500 caps distinct sites.
  **A limit in normal use**: many dev pages hold a third-party frame
  (Stripe.js, reCAPTCHA, a Google sign-in button, a YouTube embed, an OAuth
  silent renew), and on those every `browser_screenshot` is refused, until
  the page reloads even after the frame is gone (a "Verify after changes"
  turn on such a project gets no picture). The refusal
  (`FRAME_REFUSED_NEXT`) sends the agent to
  `browser_snapshot` first and names `browser_open` of that site only for
  when the picture itself is needed, saying it leaves the page and that the
  person's yes covers reading and acting on the whole site; it used to offer
  both as equals. Not built: a picture-only permission for a frame's site. A child document's loads go to the CHILD's timeline,
  so a shadow-root frame inside a frame (a same-origin, srcdoc, `data:` or
  other-port child) was missed (until 2026-12-07, probed in both
  engines): the keeper now runs in EVERY frame (`pane_scripts`, not main
  frame only; WebView2 runs document-created scripts in every frame anyway)
  and a frame's keeper tells the top, by `postMessage` with its own
  `postMessage` bound at document start (`call.bind`, so neither page's
  swaps reach it), the origin of its own document (at document start) and
  of each frame load in its timeline (`originOf`, cut by hand). The top's
  keeper hears them in the first `message` listener (capture, at document
  start), with captured `MessageEvent` `data` / `stopImmediatePropagation`
  / `String` `slice` / `indexOf`, stops them there (the page's listeners
  never see them) and adds them to `loads`. A message only ever adds, so a
  forged one only refuses. This also closes the old open item of a frame
  sent elsewhere after its first load (`contentWindow.location =`, a link
  with `target`, a redirect): its new document reports itself. Probed with
  the real keeper: WKWebView harness (`WKUserScript` all frames, macOS
  26.6.2) for a shadow frame inside a same-origin child, a srcdoc child, a
  `data:` child, another port's child, a frame sent elsewhere, a page that
  swaps `postMessage` / `data` / `stopImmediatePropagation` / `slice` /
  `indexOf`, and a `sandbox` child (no `allow-scripts`) with a declarative
  shadow root: WebKit runs user scripts there too, all reported; the same
  pages in Chromium with the keeper as each document's first script (the
  messages, a bound `postMessage` to a cross-origin top, the swaps) all
  reported. **Open**: WebView2's own injection into a frame that may not run
  scripts (`sandbox` without `allow-scripts`, a CSP `sandbox` header) is
  unprobed: if it skips them, a frame in a shadow root inside such a frame
  is still missed on Windows (the site says so). A report is a message, so a
  frame that appears while the picture is taken may be heard only after the
  second check. Pictures, style sheets and other resources a page loads
  from other sites show as on any page (an `<img>` of another site gets its
  cookies where the engine sends them).
  `browser_network {failed?, since?}` (readOnlyHint): console-script.ts keeps
  a second ring (newest 300) on the same frozen `window[KEY]` object
  (`net()`): fetch / XHR from the existing wrappers (method, status filled in
  on the answer, `failed` / `aborted` / `timeout`, null while under way),
  everything else from `PerformanceObserver` navigation + resource timing
  (GET, `responseStatus` where the engine has it, else 0 = finished, shown
  `?`: WKWebView gives none; fetch / XHR entries skipped) and elements whose
  error event fired (`failed`; one row with that URL's timing entry,
  whichever comes first, `byUrl`). No bodies, no
  headers, no cookies are ever recorded. `NETWORK_READ_JS` reads it like the
  console (`since` = "<load id>:<n>", `reloaded`); Rust shows `#n METHOD
  STATUS kind host[:port]/path (ms)`: the query becomes `?…`, user info,
  fragment and data: / blob: bodies are dropped (`short_address`), ≤ 100
  rows / 16k chars, marked as web data, `refused_document` on the reader's
  `location`. `browser_eval_read {expression}`: a script can't be held to
  reading in the page's world, so it is the person's call EACH time: kind
  `eval` → App's `confirmDialog` (`fromAgent`, the code appended after
  `agentBrowser.eval` with `showInvisible`, never as a `{var}`; `t()` now
  fills vars in one pass through a function, so a `$&` or a `{name}` in a
  value stays as written). Not in read-only turns, no readOnlyHint, ≤ 4000
  chars. `check_host` before the question and again after it (the same
  hosts, else "moved on"); the script (`eval_script`) first throws in a
  document of another host (a top-level statement before the expression, so
  an expression that breaks out of its wrapper still runs after the check),
  then `JSON.stringify` of the value (bigint as text, promises refused,
  ≤ 16k chars, `cut` noted); a syntax error and the throw both reach Rust as
  "" (wry gives no error text) → "didn't run: a syntax error, or the page
  moved on". The question is keyed on (session, the hosts `check_host`
  gave, the script) (`EvalKey`): a retry while it is on screen waits for it
  (`open_script_question` → `wait_on`, the host questions' `follow` made
  generic) instead of queueing a second dialog; after a retry waited out a
  whole `ASK_WAIT` the next try asks afresh and the old dialog leaves
  (`ask_script`'s `stale` → "gone"). A yes after every call gave up
  (`EVAL_ASKED` → `EVAL_LATE`) runs the same script once on the next try in
  that turn, and only on a page of the same hosts (until 2026-12-07 it was keyed
  on the script alone: a yes given about localhost ran it on another allowed
  site the pane had moved to). The question lasts the turn, like a device
  question (`SCRIPT_UNANSWERED` says so): `end_turn` → `close_scripts` drops
  both maps and emits `{kind: "gone", reqs}` on `agent-browser`; App aborts
  that dialog's `AbortSignal` and ConfirmHost takes it off screen (or out of
  its queue) unanswered (`confirmDialog`'s `signal`). How a question closed
  is noted before it leaves `EVAL_ASKED` (`EVAL_SETTLED`, the newest 256,
  like the host path's `ALLOWED` before `ASKED`): a retry that joined it just
  as it closed (`wait_on`'s `open()` false) reads `script_settled` (a late
  yes, taken so `record_answer` leaves no `EVAL_LATE` behind, else the
  answer) and `end_turn` marks the session's as "ended", so the agent hears
  "the turn ended" and not a refusal (until 2026-12-07 it read
  "no" for a yes, and an `EVAL_LATE` was left for the next try).
  Tool rows: "Took a picture of the browser page", "Read the browser page's
  (failed) requests", "Ran a script in the browser page". Verified: unit
  tests (Rust + both scripts run in vitest against a stand-in page), the
  ignored `real_claude_reaches_the_browser_tools` extended (claude 2.1.326,
  fake-anthropic.py, offline: plan offered network and screenshot and their
  calls reached the code, eval_read absent; acceptEdits offered eval_read),
  and a WKWebView probe on this Mac (Swift, 2026-12-07, a local page; the
  scripts taken from the sources): the reader listed fetch 404 / 200, an XHR
  POST 501, the document and the missing image as one `failed` row; the eval
  script returned `"rgb(255, 0, 0)"` and an object, `{error: "promise"}` for
  a fetch, and nothing (an error) for another host's document and for a
  syntax error; `takeSnapshot` with `snapshotWidth` 640 pt at 2x gave
  1280x852 px. **Not verified**: the picture and the scripts in the real
  Tauri window (a child webview; a hidden pane is now refused before the
  capture, so what the engine gives for one no longer matters), the frame
  check and the "gone" dialog in the real window, WebView2 / Windows (only
  typechecked: CapturePreview + `shrink`), Codex calling them, a real model
  using them.
  **Verify after changes** (`Settings.verify_after_changes`, off by default,
  importable: it only offers; Settings → Advanced under Renviel tools for
  agents; `lib/browser-verify.ts verifyOffer`, `BrowserVerifyCard.tsx`, in
  Chat after the recap card): under the latest turn when the setting and the
  agent tools are on, the tools reach the account's turn (`reach`: Chat's
  `toolsReach`, the same test as "Show as a visual": `agentToolsReach`, and
  not a Grok project that names a server like `renviel` in any file Grok
  reads, `grok_project_holds_tools`; it was Claude or Codex only until
  2026-12-07, after the tools reached every CLI), no turn runs, the turn
  ended well (`readTurn`: `ok`) and changed files (a checkpoint says so; not
  undone), and its request wasn't the card's own prompt (either language).
  "Check in the browser" sends `verifyBrowser.prompt` through Chat's
  `onSend` (dev_servers → browser_open → snapshot / screenshot / console /
  network failed, no file edits, a few lines back); "Not now" hides it for
  that turn. A suggestion card (the person's face, topic `checks`) but its
  buttons carry no `data-outcome`: the setting asked for it, so the
  suggestion memory doesn't back off the check-setup offer because of it.
  Not built: a project-specific URL (the agent finds the server itself), an
  automatic check (never: every turn is the person's click).
- **Device panel** (2026-10-26; `devices.rs`, `components/DevicePanel.tsx`,
  `lib/devices.ts`, `locales/devices.ts`, PanelId `device`): iOS simulators
  (macOS, Xcode: `xcrun simctl` list / boot / shutdown / screenshot /
  install an `.app` / launch a bundle id / open a URL; Xcode 26 doesn't take
  `-` for stdout — it wrote a file named "-" — so a screenshot goes through a
  temp file under `~/.renviel/tmp`) and Android (`adb` from PATH /
  `$ANDROID_HOME` / `$ANDROID_SDK_ROOT` / the SDK's default folder: `devices
  -l`, `exec-out screencap -p`, `shell input tap|swipe|text`, `install -r`,
  `monkey -p` to launch, `am start -a VIEW` for a URL; `emulator -avd` for an
  AVD). argv only; ids / packages pass `plain`, URLs `plain_url` (no file /
  javascript / data, no spaces or quotes), Android text single-quoted for the
  device's shell with `%s` for spaces, packages by absolute path with the
  right extension; every call capped (20 s, 180 s for boot / install). iOS
  taps / swipes / typing need Meta's `idb` (pixels → points: `ios_scale` by
  the SHORT side, so a landscape frame reads like the portrait one: 2× iPads
  ≥ 1488 px and the SE / 11, else 3×; the size is the latest screenshot's,
  `SIZES`, not a screenshot per tap); without it the panel watches and
  manages. iOS = simulators only (no physical iPhone / iPad; the copy says
  "simulators"). The panel:
  a device picker, Start / Shut down, the screen read every 700 ms only while
  the panel is visible and the device runs, a click = tap and a drag = swipe
  at the screenshot's pixels (`devicePixel` for an `object-contain` picture),
  one field for text / bundle id / URL, Install. **Agents** get `device_list`,
  `device_screenshot` (an MCP image block + its size), `device_tap`,
  `device_long_press`, `device_swipe`, `device_key`, `device_type`,
  `device_install`, `device_launch`,
  `device_open_url` only when Settings → Advanced "Let agents use simulators
  and devices" (`Settings.agent_devices`, default OFF, never imported) is on;
  read-only turns get list + screenshot. The default device = the one picked
  in the panel when it runs, else the first running one (below). Looking needs only the setting; every acting tool first needs
  the person's OK (`devices::permit`, 2026-12-02: the renviel server is
  approved up front even in Ask / Supervised, so the setting alone let
  injected text act unasked): `agent-device` → `DeviceAsk.tsx`, This turn /
  This session / Don't allow ("Don't allow" focused, early keys swallowed).
  What one answer covers (`devices::Need`, `grant_keys`, keyed on `Who`: the
  device's platform, id, shown name AND its instance = adb's `transport_id`
  plus an emulator's AVD name from `adb emu avd name`, because every
  Google emulator image reports the same `model:`, so a name-only key let
  another AVD on the same serial inherit the grant; the question shows the
  AVD name. A replugged phone or a restarted adb asks again): tap / swipe /
  type / launch = that app, never the device as a whole (below);
  `device_open_url`: "This turn" = that exact
  link (`open-url <link>`), "This session" = its site (`link_site`:
  `scheme://host[:port]`, a host-less link like `tel:` / `sms:` = that whole
  link), asked even when an app is allowed, because a link's query
  leaves through the device's network outside the CLI sandbox (before, the
  turn's grant was the site's key while the question said only "This
  session" covered the site); `device_install` = that path, not its content:
  a later build at the same path installs without asking again, for the
  turn or the session, and the question (`dev.ask.installLead`) and the
  site say so (the site once said "each app"; keying on a hash would
  only re-ask with the same path shown, as the agent writes the app's
  source anyway). The link goes through `device_link` once: the url
  crate's serialisation (re-read to the same string, else refused) is what
  `link_site` checks, the question shows and simctl / adb open, and
  `plain_url` refuses `\` (`https://allowed.example\@evil.example/`
  was checked as allowed.example by the url crate and opened on
  evil.example by Foundation). The question
  names the action and gets the link or path exactly as it will be used
  (`request_for` never cleans it; `deviceAskText` marks every invisible
  character as `<U+XXXX>`), and `plain_url` refuses a link with any invisible
  format character (`unseen`: what `pr_inbox::visible` strips, plus soft
  hyphen and the like) before anyone is asked, so the link shown is the link
  opened (tag characters can spell text inside a plain-looking
  query). Nobody to ask or 50 s without an answer = refused, the
  turn's end drops "this turn", deleting the session drops "this session"
  (`forget_session_everywhere`). A call that needs what a question still on
  screen asks waits on that question (`join`, same session and grant keys;
  one answer reaches every waiting call). The window never folds two
  questions into one (`queueDeviceAsk` only drops a repeat of the same
  `req`): two left on screen ask for different grants, and one click
  answered both (that fold was removed). Two devices of one name
  read apart: the question carries how the device is connected (`via`:
  simulator, emulator, USB, network) and its UDID or adb serial, shown under
  the lead (`deviceAskText` `which`; before, a phone whose model is
  Pixel 9 and an emulator from AVD `Pixel_9` asked two identical questions,
  the second granting the phone unseen). A new question replaces the
  session's questions that show the same (`face`: everything but `req`) and
  no call waits on any more (`join` `stale`, sent as `gone` before the new
  one): a retry whose keys changed where the window can't show it (Renviel
  couldn't tell the app in front, then only that it is a window it can't
  name) queued behind a dead copy whose answer allowed nothing. Two
  questions a call still waits on are both kept even when they read the same
  (two windows Renviel can't name on one device, each read at once by a
  parallel call); the second then asks for a grant of its own. The
  turn's end closes its questions (`close_turn`) and sends `agent-device`
  `{kind: "gone", reqs}`, which takes them off screen; an answer after that
  allows nothing, "This session" included (fixed 2026-12-02: each
  retry after the 50 s wait stacked a copy, and "This turn" on a copy left
  after the turn granted nothing). So the agent's timeout text
  (`unanswered`) says the question stays open only while the turn runs and
  to try again in it; an agent that ends its turn anyway leaves the person
  nothing to answer until it asks again next turn. What can never
  happen asks nobody (`ready`, `package_ok`): a device not running (shut
  down, an AVD not started, `unauthorized`, `offline`) is
  `device:not-running`, input on an iOS simulator without idb
  `device:no-idb`, and a package that isn't an `.apk` file / `.app` folder
  there by absolute path `device:package`, before the question.
  Each app on its own (closed 2026-12-02; before, once the device was
  allowed, `device_launch` Chrome / Safari, `device_type` a URL carrying
  workspace data and a tap on Go reached any host with no question; the
  first fix, a list of browsers on top of the device's OK, was bypassed
  through apps every device has: Contacts' website field and a tap on the
  saved link, Notes, Shortcuts' "Get Contents of URL"): nothing on a
  device is allowed as a whole. `device_launch` of an app and every
  `device_tap` / `device_swipe` / `device_type` while it has the screen
  need that app's OK (`Need::App`, "This turn" / "This session" = that app
  on that device, the question `dev.ask.appLead`), so the agent acts only
  in apps the person named by answering, and the app being built stays one
  question per session (no package id is read at `device_install`: its
  first launch or tap asks). The home screen is an app like the others
  (Android's launcher package, iOS `com.apple.springboard`), and so are
  Contacts, Settings and the permission dialogs (`permissioncontroller`).
  `SENDING_APPS` makes some stricter: browsers and web-view shells (Chrome
  and its channels, Chromium / WebView Shell, Firefox, Edge, Samsung
  Internet, Opera, Brave, DuckDuckGo, Safari, SafariViewService for in-app
  Safari and web sign-in, Home Screen web apps `com.apple.webapp`,
  WebSheet, BrowserKitViewService), web search (the Google app, Google Go,
  Spotlight), Shortcuts, mail and messaging; an entry covers ids under it
  (`sends_out`). Starting one asks for it (`Need::Launch`); a tap or swipe
  while one has the screen asks for it for this turn only (`Need::Touch`,
  `whole_session` false: no "This session" button, and a "session" answer
  counts as "this turn"; before, one session-wide answer let text typed
  into an allowed app be copied and pasted into the browser unseen);
  typing asks with the text shown (`Need::Type`, both answers = that exact
  text in that app, `typed` = what is really typed: no control characters,
  500 at most). A home screen asks the same way: on Android whichever
  launcher the device runs as its home screen, read with the app in front
  from `dumpsys activity activities` (`android_homes`: the record's
  `packageName=` and its `stateNotNeeded=… mActivityType=home` line,
  Android 9 and later; before, a list of launchers alone missed vivo, Honor,
  Sony, Asus, Nothing, Transsion, POCO, Lawnchair and Niagara, whose
  search then took a typed URL for the session), plus `HOME_SCREENS`
  (`is_home`: Pixel, AOSP, Samsung, Xiaomi, Huawei, OPPO, OnePlus,
  Motorola, Nova and Microsoft launchers, iOS SpringBoard) where the dump
  doesn't say (Android 8 and older); each read's `Seen` carries both, taps for one turn
  (`Need::Touch`) and typing with the text shown (its search
  box sends what is typed to a web search and lists links; then, with taps
  still allowed for the session, the agent typed the URL key by key on the
  on-screen keyboard and tapped the suggestion, nothing asked). Agents
  building an app start it by id (`device_launch`), so this costs a
  question per turn only when they tap on the home screen itself. With
  several apps in front, each is asked about on its own: a browser or a
  home screen for this turn (`Touch` / `Type`), every other app as an app
  (a home screen beside another app, as while an app started
  from it comes forward or in split-screen's app picker, asked about the
  home screen only, and its "This turn" let taps reach the other app
  unasked). An app in front Renviel can't name asks like
  one of them (`Touch` / `Type` with no app shown), keyed on the apps under
  it (`Front::Over`, `over_key` = `?` + those apps; "" only when nothing
  was named), so a can't-tell answer never covers another app's state
  (one empty key let an answer given over the app being
  built cover Chrome with its menu open); an app in `SENDING_APPS` under
  such a window is asked about by name. Before every tap, swipe and text
  `front` reads the apps that have the screen: Android = `adb shell dumpsys
  window` + `dumpsys activity activities`, every package named by
  `mCurrentFocus` / `mFocusedWindow` / `mFocusedApp` /
  `topResumedActivity` / `mResumedActivity` / `ResumedActivity` (one per
  display, each one asked about; the old `AppWindowToken{…
  ActivityRecord{…}}` form too). A focused window that names no package (a
  `PopupWindow:…` for a spinner, dropdown, overflow or Compose menu) is
  credited to its owner, the `package=` of its own block in the window list
  `dumpsys window` prints (`window_owner`), and a window the system draws
  for an app (`package=android`: the crash and not-responding dialogs) to
  the apps the other lines name (each menu in the app being
  built asked "can't tell" every turn). `com.android.systemui` (the
  notification shade with its reply fields, the status bar, the lock
  screen) or an owner that can't be read = `Over` the apps named; nothing
  named = unknown. The app in front is read with the device held
  (`act_in_front`, one lock per device: parallel calls take turns from the
  read to the input); when that read needs a question, the device is let
  go while the person answers, then read again, held, right before the
  input, which goes only when what is in front now is already allowed, else
  the call fails with "changed while the person was being asked" (before,
  a text allowed for the home screen went into the browser that
  came forward during the 50 s question). RunningBoard labels lose exactly
  two trailing number groups (`rb_bundle`; `com.example.app2.1234.5678` was
  read as `com.example.app`). iOS simulator = `simctl spawn <udid> launchctl list` for the
  apps' pids (simulator apps are processes of this Mac) and each one's
  Darwin role, `getpriority(PRIO_DARWIN_ROLE, pid)`, which RunningBoard
  sets: the app in front UI_FOCAL, one it covers UI_NON_FOCAL, suspended
  ones DARWINBG (seen on an iOS 26.5 simulator here; before, counting
  every RUNNING app kept each text into the app being built asked once
  Safari or SafariViewService had run). Apps with a UI role (0, 1, 2, 4,
  5) have the screen; none, or only WidgetKit's renderer
  (`com.apple.chrono.*`), = the home screen; a role that can't be read =
  unknown. iOS without idb refuses before asking. Still open: what the
  agent types into an app the person allowed goes wherever that app sends
  it, and a link in it (one the app shows, or a URL typed into a field and
  opened from Android's selection toolbar) opens in a browser with a tap
  that app's OK covers, the link leaving before anything asks; the
  question, the setting and the site say so (`dev.ask.appLead`). An app
  the agent builds and installs can send anything it was built with, and
  the install answer covers its path, so later builds go unasked: the site,
  the setting and `dev.ask.installLead` say so (keying it on the build's
  hash was left out: every rebuild would ask again, and the agent writes
  the app's code anyway). Within a turn whose taps in a browser (or an app
  Renviel can't name) were allowed, those taps can type with the on-screen
  keyboard or paste text copied in an allowed app, unseen; the site, the
  setting and `dev.ask.touchLead` say so; the same holds for a home screen
  within a turn its taps were allowed.
  The notification shade and the lock screen still ask about taps each
  turn (a reply typed there reaches whichever app posted the notification).
  An app that sends what is typed and isn't on the list (a chat app on a
  phone) gets the per-app question, not one per text. The apps in front
  are read right before each input, the device held; an app that comes
  forward by itself in the instant between that read and the input (or a
  tap whose effect lands after the read) isn't seen. "This session" for a
  site covers every path and query on it.
  Unit tests `acting_on_a_device_needs_the_persons_ok`,
  `browsers_mail_and_chat_apps_are_known`,
  `the_app_in_front_is_read_from_dumpsys` (mocked output),
  `a_pop_up_counts_as_the_app_that_opened_it`,
  `typing_on_a_home_screen_shows_the_text`,
  `the_app_in_front_is_read_again_after_a_question`,
  `calls_on_one_device_take_turns`, `a_bundle_id_ending_in_digits_is_kept`,
  the ignored `real_emulator_pop_up_is_its_app` (a real emulator with a
  menu open),
  `the_simulators_app_in_front_is_read_from_its_role` (mocked list and
  roles), `each_app_is_asked_about_and_a_browser_for_each_text`,
  `links_and_installs_ask_for_what_they_do`,
  `this_turn_allows_only_the_link_asked_about`,
  `the_checked_site_is_the_opened_site`,
  `links_with_hidden_characters_are_refused`; vitest `devices.test.ts`; the ignored
  `device_actions_wait_for_the_person` runs the calls against a stand-in
  `adb` (nothing reaches it before the OK; the app being built allowed:
  starting, tapping and typing in it go, Contacts in front asks, a link
  still asks; Chrome in front: starting, tapping and typing ask, only an
  allowed text is typed; nothing read from `dumpsys`: typing asks).
  Verified on this Mac (throwaway iPhone 17 / iOS 26.5 simulators, created
  and deleted): the ignored `devices::tests::real_simulator_screenshots`
  (list, boot, screenshot, Settings in front, a link to this Mac opening
  Safari in front, Settings in front again with Safari still running behind
  it, shut down; run 2026-12-02), and the real Tauri window (the panel
  showing the live simulator; claude 2.1.278 + fake-anthropic calling
  `device_screenshot`, the image on the turn's tool row). Not verified: any
  Android path (no SDK here), iOS taps through idb (not installed), the
  roles while in-app Safari shows, installing a real app, Windows at
  runtime.
  **The agent seen in the panel, keys, scale, defaults** (2026-12-08; the owner's main agent found no Device panel in
  ⌘K). After each `device_tap` / `device_long_press` / `device_swipe` /
  `device_key` / `device_type` / `device_launch` / `device_open_url` that
  went through, `acted` emits `agent-device {kind: "act", session_id,
  platform, id, device, action, x, y, to, detail}` (screen pixels; `detail`
  = the text, the key, the app, or the link's SITE only); `end_turn` emits
  `{kind: "done"}` for a session that acted (`ACTED`). `queueDeviceAsk`
  ignores both (an `act` must never become a question). The panel
  (`DevicePanel.tsx`) draws the shared agent cursor (`<AgentCursor>` in the
  `relative` screen box; `deviceToElement` = `devicePixel`'s inverse plus the
  `<img>`'s offset): tap / long press = `click` (ripple), swipe = `swipe`
  (trail), type = `type` at the last point the agent touched (caption, no
  rect: no UI tree), key / launch / open = `move`; `rest` 1.5 s after,
  `hide {fade}` on `done`, `hide` when another device is picked. Captions
  `deviceActLabel` ("Tapping", "Typing · hello", "Pressing · Back", "Opening · site";
  agent text through `showInvisible`). Above the screen a badge "Agent is
  using this device" (or "… {device}" when it acts on another) with Stop =
  `api.stopTurn(session)` (the turn's own stop); it goes on `done` or 60 s
  after the last input. A frame is fetched at once after the agent's input
  and after the person's own (`kick`: one in flight, a second queued).
  Closed panel: nothing opens; the chat row says it (`tool-label.ts`
  `devicePhrase`: "Tapped on Pixel 9", "Typed “…” on …", the name from
  `rememberDevices`, fed by the panel's list and every `act`; "the device"
  when the call named none). The panel's pick goes to the backend
  (`device_pick` → `set_picked`, `PICKED`): `choose` = the named id, else
  the pick when running and of the asked platform, else the first running
  one; `device_list` says which. `target` lists only reachable devices
  (`live`: no `emulator -list-avds`, one platform when asked; an `avd:` id
  = `device:not-running`). **Keys / long press**: `device_key` (`KEYS`:
  back, home, enter, delete, app_switch; Android `input keyevent` 4 / 3 /
  66 / 67 / 187, iOS idb `ui button HOME` / `ui key 40|42`, Back and the
  app switcher refused on iOS before asking), `device_long_press` (`ms` 300-3000,
  default 800; Android `input swipe x y x y ms`, iOS `idb ui tap --duration`),
  both through `act_in_front` + `touch_needs` like a tap (the question's
  wording now says "tap, swipe or press keys"). **The agent's picture**:
  `device_screenshot` scales to at most `AGENT_MAX_PX` (1280) on the long
  side (`agent_size` / `agent_picture`: png decode, `visual_snapshot::shrink`,
  encode; `png` is now a dependency on both systems), the text states the
  scale, and tap / long press / swipe points are taken in that picture
  (`to_screen`: past it a tap is refused, a swipe's end clamped; no size
  known = the point as given). **Android text**: `input text` is ASCII
  only, so non-ASCII text is refused (`device:ascii` in the panel, a plain
  sentence for the agent, before anything is asked), never typed in part.
  **Polish**: a drag that ends past the picture swipes to its edge
  (`setPointerCapture` + `devicePixel(…, clamp)`); Windows' empty state
  (`dev.noneHintWin`) doesn't mention iOS; the Mac's says only simulators.
  ⌘K: every side panel (Device and, with a page, the browser) by name and
  `ws.palette.words.*` in both languages. Site: the "Simulators and
  devices" section's second paragraph. Tests: Rust
  `an_ios_scale_reads_the_same_turned_sideways`,
  `the_agents_picture_is_scaled_down_and_its_taps_scaled_back`,
  `android_refuses_text_it_cant_type`, `keys_are_the_devices_own`,
  `the_panels_pick_is_the_default`, `an_agents_input_is_told_to_the_panel`,
  the stand-in adb test (key, long press, refused `şifre`); vitest
  `devices.test.ts` ("the agent on a device, seen in the panel"),
  `tool-label.test.ts`, `palette.test.ts`. Seen in the plain-browser mock
  (`?deviceact`). Not verified: a real device (no Android SDK or idb here),
  idb's `ui key` / `ui button` / `tap --duration` argument order, whether
  idb takes landscape points, Windows at runtime.
  **Fixes** (2026-12-08): `acted` emits nothing once the turn ended
  (`ENDED`, as `permit` asks nothing then): Stop while a call still ran
  brought the badge back for 60 s. The panel keeps the acting agents BY
  DEVICE (`DeviceActingMap`: `actingAdd` / `actingDone` / `actingPrune` /
  `actingShown` in `lib/devices.ts`): the badge and its Stop are the shown
  device's agent's, else the latest other's; `done` drops only that
  session's devices, and the cursor fades only when its `spot` is that
  session's. The cursor is placed in a `useLayoutEffect` after the render
  that adds the badge (measured before, the 33 px row shifted the picture
  and the ripple landed about 28 px low), and a `ResizeObserver` on the
  screen box moves it when the box changes (not when it is already there,
  so a ripple isn't cut). A failed Stop (`onStopTurn` rejects) frees the
  button again. Device rows name the device a call without an id reached:
  every result says it (`done_on` / `device_named`: "tapped on Pixel 9
  (android emulator-5554)", the screenshot's text "Pixel 9 (android …): …"),
  read back by `deviceOfResult` (Claude and Codex show results), else the
  call's `id`, else "the device": a running, refused or failed call names
  none, and a guess from the session's earlier acts could name the wrong
  device (the person picked another meanwhile), so there is none.
  Deep links: `linkSite` takes the host of http(s) only (`new
  URL("market://details?id=x").host` is "details"); the cursor's caption
  gets a web link's scheme://host and a deep link whole (`act_link`). The
  agent's points are read in the picture it was given (`GIVEN` per device,
  `given_size`): when scaling failed and the full screenshot went out, taps
  are no longer scaled 2x off. Typing: a line break, tab or other control
  character is refused (the agent is told to press Enter with
  `device_key`), text over `MAX_TEXT` (500 characters) too instead of
  being cut at 500 (`too_long`; `device:long` in the panel), and on
  Android text with `%s` (read as a space by `input text`;
  `device:percent` in the panel). `acted` holds ENDED across its ACTED
  insert and `act`, so a call racing `end_turn` can't bring the badge
  back. Tests: Rust
  `an_agents_input_is_told_to_the_panel` (acted after `end_turn`),
  `taps_are_read_in_the_picture_the_agent_was_given`,
  `text_that_would_change_on_the_way_is_refused`,
  `text_over_the_limit_is_refused_whole`, `the_caption_keeps_a_deep_link_whole`,
  `results_name_the_device`; vitest "keeps whose agent acts on which
  device", "names the device a call without an id reached".
- **Cron schedules and tasks proposed from a chat** (2026-10-26;
  `lib/cron.ts` + its Rust twin `cron.rs`, `Schedule::Cron`, `task_proposals.rs`,
  `lib/task-proposals.ts`, Chat's `TaskProposalCard`). A scheduled task can
  run on a five-field cron (minute hour day month weekday, local time; `*`,
  numbers, `a-b`, lists, `*/n`, `a-b/n`, `n/m`; weekday 0–7, 7 = Sunday; both
  day fields restricted = either matches). `cronNext` walks the wall calendar
  (a year at most) through `zonedEpoch`, so a skipped time runs once shifted
  and a repeated one once; `lastDue` walks up to 400 slots for a cron. The
  30-minute floor holds: the shortest gap over a day, across midnight
  (`cronMinGap` / `min_gap`), checked by the UI and by `automation_save`. The
  editor has a "Cron expression" kind. **Proposals**: the `renviel` tool
  `schedule_propose {name, prompt, cron, mode?}` files a proposal (checked
  like a saved cron; memory only, newest 30; a deleted session's go); it is
  NEVER set up by the tool. The proposing session shows a card (Orbit): Review and set up…
  opens the scheduled-task editor filled in (`proposalDraft`: the session's
  account when it can run unattended, else the first that can; its folder;
  titled as a new task, `editor.fresh`), where every rule of a hand-made task
  applies on save. Verified: Rust and vitest tests (fields, floor, next times
  in New York across both clock changes, either-day rule, a missed slot after
  8 days of 30-minute runs, the draft), and the real Tauri window (claude
  2.1.278 + fake-anthropic: the card, the editor filled in, Create saved
  `{kind: cron, expr: "0 9 * * 1-5"}`, the card gone). Not verified: a cron
  task's run firing in the app, Codex proposing, Windows.
- **Memory** (2026-10-26; `memory.rs`, `lib/memory.ts`, the session column's
  Memory block, `components/MemorySettings.tsx` = Settings → Memory): notes
  every agent gets, whatever the provider — `~/.renviel/memory/global.md` and
  one file per project (`<folder name>-<12 hex of the canonical path>.md`;
  the project = a branch folder's repository, else the session's folder; a
  `.json` beside it remembers the folder for Settings). `run_turn` puts
  `memory::turn_block` after the custom instructions (so a bare Claude
  `/command` goes without it, like them): global ≤ 800 and project ≤ 1400
  characters, cut at a line. **Once per conversation** (2026-12-09): the
  block went in front of every message, and a resumed CLI conversation kept
  each copy (with full budgets ~580 tokens a turn: ~11.6k after 20 turns,
  re-read by every request after). `main::instructions_due` sends it to
  Claude and Codex only when the conversation may not hold it:
  `Session::cli_instructions` = {the CLI session id it went into, a hash of
  the block}, recorded by a turn that ended well (`instructions_after`);
  another id (a new conversation, the rewind fallback, truncate, handoff,
  account or provider switch, fork, Renviel's compact all drop or change
  `cli_session_id`), a changed block, a compaction in the turn (`/compact` or
  `/clear` sent bare, Codex's `thread/compact/start`, Claude's
  `compact_boundary` row: `turn_compacted`) or a native rewind (run_turn
  clears it) send it again; a failed or stopped turn records nothing, so the
  next sends it again. The other CLIs compact on their own whatever Renviel
  says, and Claude and Codex do when `Settings.cli_auto_compact` is on: those
  still get it every turn, since a summary may drop it and Renviel can't tell.
  Tested: `the_instructions_go_once_per_conversation`,
  `run_turn_sends_the_instructions_only_when_due`. Not verified on a real
  account: that the model keeps following instructions given many turns back. `Settings.memory_enabled` (default on),
  `memory_off` (project keys left out; both imported only after a yes,
  `IMPORT_ASK`, since 2026-12-02), `memory_auto_accept` (default OFF,
  never imported: a proposed note goes to every later conversation, so an
  injected one must not stay by itself; never on a read-only turn — a
  review, a second opinion: what it proposes always waits for the person,
  `renviel_tools::call`). The `renviel` tool `memory_propose
  {scope: project|global, text}` (one line, 500 characters; hidden characters such as tags, zero-width,
  bidi and variation selectors are stripped, and the cards show any left with
  `showInvisible`; the same for `session_message` and `schedule_propose`,
  2026-11-26) files a proposal
  (`proposals.json`, newest 50, the same note once); the block shows the
  session's project's and the global ones with Keep / Drop, Keep appends
  `- note` to the file — refused with `memory:full` when the file would pass
  what a turn carries (800 / 1400 characters: a note past it would reach no
  agent); the proposal then stays, and an auto-accepted one waits as a
  proposal. Writes are atomic (`write_file_atomic`). Keys are plain names, never paths (`valid_key`);
  files are 0600 and not in the settings export. Verified: Rust tests (keys,
  propose → accept → turn block, off, auto, cut), vitest, the real Tauri
  window (claude 2.1.278 + fake-anthropic: the proposal in the block, kept,
  the note in the NEXT turn's request of another session in the same folder)
  and Settings → Memory in the browser mock (`?memory` seeds a proposal;
  saving the global notes). Not verified: Codex proposing, a branch folder's
  session sharing its repository's notes at runtime, Windows.
  **Suggest notes from this session** (2026-12-09; `lib/suggest-notes.ts`
  pure + `src/suggest-notes.test.ts`, `components/NotesSuggestCard.tsx`):
  notes came only when an agent happened to call `memory_propose`; now the
  person can ask for them. The session's menu (`SessionMenuActions.
  suggestNotes {run, why}`: the chat title's own, which knows a Grok
  project's held tools; App `notesActionFor` for the tabs and the sidebar
  rows, asking `grok_project_holds_tools` at the click; a dimmed item shows
  the reason under its label, since a disabled item takes no pointer and the
  arrow keys skip it), ⌘K (a workspace
  entry, disabled with the reason in its place) and `/notes` (always listed,
  the reason in place of its line when it can't run, a toast on use; so a
  shortcut of the person's named "notes" stays hidden all along, and since
  2026-12-10 Settings → Shortcuts refuses every built-in's name for a saved
  prompt: `lib/slash-commands.ts`, `src/slash-commands.test.ts`) send ONE
  visible turn, `notes.prompt` in the app's language, through the normal send
  path (session's account and model; a row's menu opens the session first).
  It is housekeeping for the goal loop (review, 2026-12-09): App `send` asks
  `goalSeesSend`, false for `/compact` and the notes prompt in either
  language, so an armed loop stays armed for the person's real request
  instead of starting with this turn (and forcing the check, then turns that
  change files); while a loop drives the session the action waits
  (`goal`). The prompt: review this conversation, call
  memory_propose for at most five durable, reusable notes (conventions,
  decisions, commands that work, pitfalls), scope project unless it holds
  everywhere, one line each, never secrets / keys / tokens / personal data
  nor what the memory block already says, no file changes, a one-line reply.
  **Read-only where it can be** (2026-12-09, second step): the turn carries
  `perm_override: "read-only"` (`READ_ONLY_TURN`, lib/permission.ts), which
  `main::resolve_perm_override` turns into the provider's
  `read_only_perm()` for that turn only (it only lowers: any send may carry
  it, an account already read-only keeps its own mode, a provider without
  one refuses it). `notesTurn` (lib/suggest-notes.ts) sends it where the
  account's mode can act AND Renviel's tools still reach a read-only turn:
  Codex (`read-only`), Claude and OpenCode (`plan`). renviel_tools then
  keeps the notes waiting even with auto-accept on (`call`: auto only when
  `!read_only`). Claude Code's plan mode refuses an MCP tool that doesn't
  say `readOnlyHint` ("Cannot call … while in plan mode", claude 2.1.326,
  probed with a stub server: the hint alone let the call through), so
  `memory_propose` / `schedule_propose` say `readOnlyHint: read_only` and
  `show_visual` / `update_visual` say it always
  (`proposal_tools_are_read_only_on_a_read_only_turn`: every tool of a
  read-only list carries it) — this also fixed notes and visuals for a
  Claude account kept in plan mode. Cursor and Pi lose the tools in their
  read-only modes and Copilot, Grok and Antigravity have none: there the
  turn runs in the account's own mode, the prompt says not to change files,
  and with `memory_auto_accept` on a mode that can act would keep the notes
  at once (transcript content — tool output, fetched pages — turned into
  notes for every later conversation), so the action waits (`autokeep`,
  `memoryAutoKeeps(auto, provider, notesTurn(…).perm)` = auto-accept and
  not `isReadOnlyPerm`, providers.ts's mirror of
  `Provider::is_read_only_perm`) until that is off or the account is in a
  read-only mode. Disabled
  (`notesBlock`, reasons `notes.why.*`, in this order): a turn runs, a goal
  loop runs, Renviel's tools off, memory off (`memory_enabled`), the tools
  don't reach the turn (`agentToolsReach`, Grok's held project), auto-keep
  would save the notes, an empty session. **The avatar offers it once**
  (`SuggestTopic` "notes", in `OPTIONAL_TOPICS`, so "Let Lio suggest", its
  own switch and Forget in Settings → Avatars → Suggestions apply):
  `notesDue` = ≥ 12 requests (`isRequestAt`, steers left out), the latest
  turn ended ok (`readTurn`), no `memory_propose` row (`isMemoryProposeRow`,
  Claude-shaped names and Codex's `mcp_tool_call`), the prompt never sent
  there (either language), and the last row under an hour old
  (`NOTES_FRESH_MS`: opening an old or imported session is browsing, not a
  session that just went quiet); shown 20 s after the last row
  (`NOTES_IDLE_MS`, a timer in Chat). `notesWorthAsking` wants no block,
  `mayOffer("notes")`, not answered in this session
  (`renviel-notes-offered`, last 200 ids; Forget of the kind or of
  everything clears it, `agent-memory.ts`) and nothing typed; only then are
  the two backend answers asked, and `notesOfferAt` wants both known and
  false (null = not yet, no card, so it never flashes and goes): no
  proposal of the session's waiting (`useProposedFrom`, null until its first
  load) and not a scheduled task's / the issue queue's session
  (`automation_runs`: the session window holds no automation runner); never while a
  verify card or a recap shows. Buttons: "Suggest notes" (accepted, sends),
  "Not now" (dismissed: the back-off), "Don't suggest this again"
  (`setNever`); each marks the session answered. Measured in the browser
  mock: the card lands ~25 ms after the session opens and the rows measured
  in that layout moved the position up, and its going (Suggest notes) clamped
  the position before the request's row came; both read as the reader
  leaving the end (`onScroll`'s `up`), so a layout effect on `notesOnScreen`
  scrolls to the end and sets `lastTopRef` while following. The browser mock's `?demo`
  has `tour11` (12 requests); a sent prompt naming memory_propose files two
  proposals from the session. Not verified: a real CLI turn proposing from
  this prompt, the WKWebView / WebView2 look.
- **Messages between sessions** (2026-10-26; `session_messages.rs`,
  `lib/session-messages.ts`, Chat's `SessionMessageCard`): the `renviel` tool
  `session_message {session_id, text}` (not on read-only turns) leaves a
  message for another of the person's sessions; it is NEVER sent by itself
  (a turn is the
  person's, and an interactive-only account's turn must come from a person).
  Messages wait in memory for the app's run (newest 50, 5 per receiving
  session, 4000 characters, control characters out), are emitted as
  `session-message` to every window (a reload asks
  `session_messages_pending`), and go with a deleted session. The receiving
  session shows a card (Bora, handoff) with the text as plain text: Send
  (queued while a turn runs), Put in the message box (`addToDraft`), Ignore;
  the text that goes says which session it came from (`messagePrompt`,
  English). App toasts it with Open when that session isn't on screen. The
  tool answers "nothing was sent yet". Verified: Rust tests (post, limits,
  through the tool server), vitest, and the real Tauri window (claude 2.1.278
  against fake-anthropic: the toast in the sender's session, the card in the
  receiver's, its transcript untouched) and the browser mock (`?messages`:
  a waiting message in every session; Send and Put in the message box
  clicked). The waiting list is read until a read succeeds (`fetched`), so a
  card that mounts before the backend answers asks again. Not verified: the
  buttons in the real window, Codex calling it.
- **Pictures for agents** (2026-10-26, owner's call; `image_gen.rs`,
  `components/ImageGenSettings.tsx` + `ImageGenAsk.tsx`, `lib/image-gen.ts`,
  `locales/imagegen.ts`, `src/image-gen.test.ts`). The `renviel` tool
  `image_generate {prompt, size: square|landscape|portrait, count 1–4}`,
  offered only when Settings → Advanced → Images picks a way
  (`Settings.image_gen {source, profile_id}`, never imported) and only
  to turns a person watches, never read-only ones. **The way: a Codex
  account signed in with ChatGPT** (`codex exec` delegation): the unmodified Codex CLI as that account
  (`engine::cli_env_ops`), `exec --json --skip-git-repo-check --sandbox
  read-only --cd <empty tmp>` with every MCP server of the profile's config
  switched off by name (`engine::codex_mcp_off_args`:
  `mcp_servers.<name>.enabled=false`; `-c mcp_servers={}` was merged with the
  file's tables and left them running, codex 0.172.0) and low effort, asked
  to use its own image tool on the description marked as another agent's
  text (`codex_prompt`); Codex's built-in tool (`image_gen.imagegen`, gpt-image
  under the hood) counts toward the plan's Codex limits, nothing is billed per
  picture. The exec stream only says it made one; the file is at
  `$CODEX_HOME/generated_images/<thread id>/exec-*.png` (`thread_images`:
  that thread's folder only, PNG / JPEG / WebP by magic bytes, ≤ 25 MB).
  An API-key Codex login is refused (Codex offers no image tool there), and
  the settings list only ChatGPT-signed Codex accounts.
  ~35 s a picture, 5 min cap; the run's pid is killed when the turn ends
  (`end_turn`) or the app quits (`stop_all` in `kill_all_children`). **No
  API-key way** (owner, 2026-10-26: an OpenAI key way existed for a day and was
  removed): a person without a ChatGPT-signed Codex account adds an image MCP
  server instead — the directory lists Higgsfield's official remote
  (`https://mcp.higgsfield.ai/mcp`, OAuth through `mcp-remote`: 401 +
  `WWW-Authenticate`, Clerk with dynamic client registration, checked
  2026-10-26; generations spend the Higgsfield account's credits), and the
  Images section says so. **Consent**: the first picture of a
  session asks the main window (`image-gen` → `ImageGenAsk`: which account and
  what it spends — the Codex plan's limits — This time /
  This session / Don't allow; 50 s, a late "this session" still counts).
  Pictures go to `~/.renviel/attachments/generated/<session>/` (0600) and back
  to the agent as MCP images with their paths (the chat shows them on the tool
  row like any MCP image). The `renviel` server now gets 300 s per call
  (`TOOL_TIMEOUT_MS`): Claude Code's `MCP_TOOL_TIMEOUT` when the person set
  none, Codex's `tool_timeout_sec` — a question plus a picture outlast the
  default 60 s. Verified: Rust tests (prompt, thread folder, picture kinds),
  4 vitest, the dialog and the settings in the browser mock, the
  ignored `image_gen::tests::real_codex_makes_a_picture` with a real
  ChatGPT-signed Codex (`RENVIEL_IMAGE_CODEX_HOME=$HOME/.codex`, codex-cli
  0.155.1: one 1254×1254 PNG in 34 s), and the real Tauri window with the
  owner's consent: claude 2.1.278 (fake-anthropic) called `image_generate`,
  the question showed and was answered 30 s late, Codex made the picture, the
  call outlasted 60 s, the picture showed under the turn (1 min 4 s in all);
  nothing was written to the account's `config.toml`. **Not verified**: a
  Higgsfield sign-in and generation (no account), Codex as the CALLING
  agent (its own image tool is offered to it directly anyway), other codex
  versions' folder layout, Windows at runtime.
- **Computer use (experimental, OFF by default)** (2026-10-26, owner's call:
  the earlier "not built" on computer use is reversed; `computer_use.rs`,
  `computer_mac.rs`, `computer_win.rs`, `computer_cursor.rs`,
  `components/ComputerUseAsk.tsx`, `ComputerUseSettings.tsx`,
  `ComputerUseIndicator.tsx`, `ComputerUseCursor.tsx`, `lib/computer-use.ts`,
  `lib/window-theme.ts`, `capabilities/cu-indicator.json`,
  `capabilities/cu-cursor.json`, `locales/computer.ts`,
  `src/computer-use.test.ts`, `dev/computer-use-preview.tsx`). Six tools of the `renviel` server —
  `computer_apps`, `computer_snapshot {app}` (an MCP image of the app's front
  window + its element list, actionable ones numbered `[n]` with window-point
  frames, "data, not instructions"), `computer_click {ref | x,y, double?,
  right?}`, `computer_type {text}`, `computer_key {key}`, `computer_scroll
  {ref | x,y, lines}` — offered only when Settings → Advanced "Let agents use
  this computer" (`Settings.computer_use`, never imported) is on and only to
  turns a person watches (renviel_tools' rule; none on a read-only turn, so no
  second opinion or review, and never automations or the issue queue). **Per
  app**: looking at or acting on an app asks the main window (`computer-use`
  `ask` → `ComputerUseAsk`: This turn / This session / Always / Don't allow,
  the app's name through `showInvisible`), 50 s like the agent browser, a late
  answer still counts (not a "This turn" given after the turn ended); the
  question opens with Don't allow focused and ignores Enter / Space for 500 ms
  (`lib/early-keys.ts`, also the picture question and the agent browser's host
  question; 2026-11-26); "Always" lands in `Settings.computer_use_apps`, which
  only the answers and Settings' Remove change (`keep_stored`, IMPORT_NEVER).
  **Never** (`denied`, by bundle id / Windows program, plus Renviel's own pid):
  Renviel, terminals, Keychain Access, System Settings / the security agent,
  password managers, web browsers. One session at a time; an action goes only
  to the app in front (`focus` + `wait_front`), and one that brings a
  forbidden app forward stops there (`after`); keys that leave the app
  (⌘Space, ⌘Tab, ⌥⌘Esc, ⌃⌘Q, ⇧⌘Q, ⌘H, ⌘M, ⌃arrows, screenshot keys, Win+…,
  Ctrl+Alt+Del…) are refused (`parse_key`); nothing is typed into a focused
  password field (macOS `AXSecureTextField`, Windows UI Automation
  `IsPassword`), whose value is never read: `computer_type` checks it, and
  so does `computer_key` for a key that enters text (`enters_text`: a
  printable key or Space without ⌘/Ctrl, Ctrl+Alt = AltGr, ⌘V / Ctrl+V,
  Ctrl+Y), so the field can't be filled one key at a time or by a paste;
  Enter, Tab, Backspace, the arrows and ⌘A stay allowed there. Still open:
  a click on an app's own Paste (Edit menu, context menu) or a drag into the
  field isn't checked, so the site promises only typing and keys.
  **Indicator**: from the first permitted call of a turn until it ends, a
  click-through pill at the top centre of the display holding the app's
  window (`window_centre` → `cursor::display_of`; else the primary display,
  the menu bar's, no longer `mainScreen`): "Agent is using {app}", plus "·
  Esc to stop" only while Esc is held (`held` in its `cu-indicator`
  payload); window `cu-indicator`, never key, `_setPreventsActivation`,
  status level, all Spaces, `sharingType` none; it hears only
  `cu-indicator` and calls no command. Since 2026-12-08 it has the agent cursor pill's
  look: the theme's opaque surface / text / hairline
  (`AGENT_CURSOR_COLORS`, `lib/window-theme.ts` follows `renviel-theme`
  there, as the window has no ThemeProvider), three monochrome dots instead
  of the red one, pulsing only while Esc is held and still under reduced
  motion (`.cu-pill-dot`). **Esc (risks 3 and 4)**: the global Esc is held
  only while an action runs and `ESC_GRACE` (2 s) after it (`Acting`, a
  guard each of snapshot / click / scroll / type / key starts right after
  `permit`; `esc_wanted(active, waits, acting, grace)` → `sync_escape`,
  which also tells the pill; `register_hotkey`'s `unregister_all` is
  followed by `reregister` → `sync_escape`), and NEVER while a call of the
  active session waits on its own question (`question_waits`: a `WAITING`
  waiter of that session, i.e. inside `permit`'s `recv_timeout`): Esc there
  reaches the dialog, whose `onEscapeKeyDown` answers "no" and stops the
  event (never "stop the turn"). A question still on screen after its 50 s
  wait ran out, or another session's, does NOT let Esc go
  (2026-12-08: the agent kept acting in an app it was already allowed, and
  Esc went to that app instead of stopping the turn); Esc on such a dialog
  stops the turn, the safer outcome. **`sync_escape` never blocks**
  (2026-12-08, a deadlock): tauri-plugin-global-shortcut's register /
  unregister go through `run_on_main_thread` + `recv()` with no timeout,
  and three callers run ON the main thread (the Esc handler: Carbon event
  handler / hidden WndProc; `computer_use_answer`, a sync command;
  `reregister`). A lock around the change froze the UI when the main
  thread waited for a tool thread waiting for the main thread. So one
  thread of its own (`cu-esc`, `ESC_SYNC`) makes the change: woken by a
  send, it drains the burst, reads `esc_now()` afresh and holds no lock
  while it waits. `escape()` calls `cancel_run` before touching anything
  else. Esc while held stops computer use for the turn, stops the turn
  (`cancel_run`), takes the session's questions away and toasts; the
  agent's own Escape key within 400 ms is not the person's (marked right
  before the key goes out). Every OS input re-checks the stop first
  (`go_on(session, epoch)` right before `press_ref`, `os::click`,
  `os::scroll`, each 64-character piece of `os::type_text` and `os::key`,
  and after a question is answered): `EPOCH` per session moves on at Esc
  and at the turn's end, so a call that started before (a click already
  past `permit`, a question answered after Esc) sends nothing more, even
  after `end_turn` cleared `STOPPED`. **Questions (risk 6)**: a retry for
  the same session + app waits on the question already on screen
  (`open_in`; `WAITING` holds several waiters per request, all get
  the answer) and the event is sent again with the same `req`, which
  `queueComputerAsk` (lib/computer-use.ts, like `queueDeviceAsk`) keeps
  once, one per session + app. `permit` finds or makes the question and
  adds its waiter with WAITING then ASKED held together, and
  `record_answer` (the answer command) takes both the same way, so a retry
  either hears the answer or finds no question and asks anew (it used to
  be able to join an answered one and wait out 50 s). `permit` checks the
  turn (`go_on`) under those two locks before it finds or makes the
  question: `end_turn` / Esc move the epoch on before `close_questions`
  takes WAITING, so a call whose turn ended meanwhile makes no question
  (it used to leave one up for good, live, so a "This turn" between turns
  let the next turn in, until 2026-12-08). The `ask` goes out
  only while the request is still live in ASKED, and the main window skips
  an `ask` for a request it already answered or that went
  (`cuAnswered`, `closeComputerAsks` adds a `gone`'s reqs), so a re-send
  that crossed the answer, or an ask that arrived after its `gone`, never
  leaves a dead question up; `end_turn` and Esc send `gone` with the
  session's live requests (`close_questions`: waiters get "ended", the
  entries go dead so a late "This turn" grants nothing, and the next
  turn's end drops them). `ACTIVE` is set under its own lock together with
  the turn's check, and Esc takes it and moves the epoch on under the same
  lock, so a turn that ended can't leave its session in (the pill up, other
  sessions refused); a pill that came up after its turn ended is hidden
  again. **Agent cursor on the desktop**: see "Agent
  cursor" below (`computer_cursor.rs`). The chat rows say what each call did
  (`tool-label.ts` `computerPhrase`, EN + TR). Once a call went through, the
  row reads its result's first line (`computerDone` in lib/computer-use.ts:
  "clicked “Save” in Notes", "scrolled down in Notes", "typed in Notes",
  "pressed Cmd+S in Notes"; Chat's `ToolStage` passes the output of an
  `ok` row) and names the element and the app: "Clicked “Save” in Notes",
  "Typed “…” in Notes", "Pressed Cmd+S in Notes" (`cu.stage.*On` /
  `*In`; TR "Notes uygulamasında “Kaydet” öğesine tıklandı"). While it runs
  or after an error the input is all there is: "Looked at TextEdit",
  "Typed “…”", "Pressed Cmd+S", and only as a last resort "Clicked element
  3" / "Double-clicked at 120, 44". Keys read as `key_label` says them in
  all three places (`keyLabel`: Cmd / Option on macOS, Win / Alt on
  Windows). Settings →
  Advanced re-reads the permissions when the window regains focus or
  becomes visible (back from System Settings), and "Open settings" opens
  Screen Recording when Accessibility is granted and only that is missing.
  The never-list sentence now names what `denied` holds (Script Editor and
  Automator, the system's own tools and security prompts). **macOS**: NSWorkspace for the app list,
  the window server's order for the app in front, the Accessibility API for
  the element list (focused window, depth-first, ≤ 4000 elements / 4 s, ≤ 400
  lines; AXPress for buttons and the like) and `AXFrontmost` as a second way
  to raise an app, CoreGraphics HID events for clicks and the wheel, typing
  (UTF-16 chunks) and keys (US-layout key codes) posted to the allowed app's
  process (`CGEventPostToPid`, core-graphics `elcapitan`; at the HID tap
  they went to whatever held the keyboard, such as a launcher panel above
  the window `front_pid` sees, and fired other apps' global hotkeys, until
  2026-12-02; post-to-pid has no fallback, and a miss is silent: nothing is
  typed and no error comes back), `screencapture -l` for the picture.
  **Delivery NOT yet tried on a real app**: on 2026-12-02 (macOS 26.6.2,
  25G83) the agent's shell had no Accessibility grant (`AXIsProcessTrusted`
  and `CGPreflightPostEventAccess` both false; without them macOS drops
  posted events) and granting it is the person's, so whether keys reach
  TextEdit, Electron/Chromium text fields and apps whose key window isn't
  the main one is unchecked. The check, by hand, before the next release:
  (1) System Settings → Privacy & Security → Accessibility: allow the
  terminal app you run it from, quit and reopen that terminal; (2) in
  `src-tauri`, `cargo test real_keys_reach_the_app -- --ignored --nocapture`
  (`computer_mac.rs`: writes a scratch UTF-8 `.txt` in the temp folder,
  `open -a TextEdit` on it, types a marker with Turkish letters and an emoji
  through `type_text` and reads the focused field's AXValue, presses ⌘A
  through `key` and reads AXSelectedText, then ⌘S and reads the file from
  disk, then ⌘W; `judge` checks each step on its own, so a failure says
  "typing (type_text)", "keys (key)" or "⌘S"; a file that already held the
  marker before ⌘S was autosaved, so there only ⌘A proves keys. If the field
  can't be read it sets AXManualAccessibility on the app (what a screen
  reader does for Chromium; it stays on until that app quits) and tries
  once more, else it falls back to the file. Whether the app was already
  running comes from NSWorkspace's list of running apps, not `apps()`, so an
  app that is hidden, minimized, on another Space, in full screen or
  windowless is left open; only an app the check started is quit. It fails
  at once while the process isn't trusted); (3) again with
  `RENVIEL_CU_APP=Cursor` (name or bundle id; Electron; Claude, Slack,
  Notion, Figma, Discord, GitHub Desktop are Electron too, but typing there
  can send or post; with Cursor already open, ⌘A and ⌘W act on the scratch
  file's tab only); (4) remove the terminal's Accessibility grant;
  (5) in the installed build with Accessibility on and "Let agents use this
  computer" on, allow TextEdit and ask an agent to type a line into a new
  document. Write the macOS version and the apps here. If an app class gets
  nothing, the fallback is the session tap (`CGEventTapLocation::Session`)
  only while that app is frontmost and the key window belongs to its pid;
  not built, as no miss has been seen. Needs Accessibility (and Screen Recording for the picture):
  Settings → Advanced shows both and "Ask macOS" / "Open settings"
  (`privacy-accessibility`, or `privacy-screen` when only Screen Recording
  is missing); without Accessibility every tool but
  `computer_apps` says so. Since 2026-11-26 a click or scroll
  must land inside the snapshot's window (`Snap.size`) and on that app's own
  window (`os::owner_at`: the window list on macOS, `WindowFromPoint` on
  Windows); Script Editor, Automator and every browser channel are on the
  never list; Ctrl/Alt+Esc and Ctrl+F2/F3/F8 are refused. **Windows** (typecheck only): programs' windows,
  `SetForegroundWindow`, PrintWindow, SendInput (Unicode typing, VK keys, the
  wheel), and since 2026-12-07 UI Automation (`windows62` with
  `Win32_UI_Accessibility`, `IUIAutomation` from `CUIAutomation8`, else
  `CUIAutomation`; COM multithreaded per tool thread; connection and
  transaction timeouts 1 s, as macOS's 1 s messaging timeout) for the
  element list, presses and the password check. The list is the macOS one:
  `computer_uia.rs` walks the control view (one call per element, the
  properties fetched with it by a cache request), depth first, ≤ 4000
  elements / 4 s, ≤ 400 lines shown, and names control types by the AX roles
  (Button → `AXButton`, Edit → `AXTextField`, Document → `AXTextArea`,
  ListItem / TreeItem / DataItem → `AXRow`, Text → `AXStaticText`, Pane →
  `AXGroup`…; an `IsPassword` element → `AXSecureTextField`, its Value
  never read), so the agent reads one format on both OSes; numbered = on
  screen (not `IsOffscreen`) and bigger than 1×1; a nameless element's
  label is its Value pattern's text. A press (button-like roles) is Invoke,
  else Toggle, else SelectionItem.Select, else a click at the centre; a
  pattern that was called counts as pressed even when it returned an error
  (`uia::press_by`): a handler that opens a modal dialog, or runs past the
  1 s transaction timeout, returns `UIA_E_TIMEOUT` after the press went
  through, and a fallback click there would press again or land in that
  dialog. **Open on macOS**: `press` there still clicks when AXPress
  returns an error, so an app that answers a press after the 1 s messaging
  timeout could get a second, mouse press; left as it was (the task kept the
  macOS path identical) and not checked on a real app. A
  window UI Automation can't read gives the empty list (coordinates, as
  before). `focused_secure` asks `GetFocusedElement` → `CurrentIsPassword`
  for the system's focus (SendInput types there whoever owns it); unknown
  = false, as on macOS, so the site says typing is refused when the app
  reports a password field, not that it never happens. Frames are
  relative to `GetWindowRect` (screen
  pixels, the picture's and SendInput's frame). **Typechecked, not run on
  Windows**: `check-windows.sh` is clean and the walk is tested with fake
  elements on macOS (`computer_uia.rs`: the exact rendered list, a password
  field's value never asked for, the caps, roles in the macOS list, a
  failed pattern call still counting as the press); the
  ignored `real_uia_tree_of_notepad` (Notepad's list, the text area
  numbered, not a password) and `real_uia_password_field` (a Windows Forms
  password box via PowerShell: listed as `AXSecureTextField` without its
  text, `focused_secure` true) are for a Windows machine:
  `cargo test real_uia -- --ignored --nocapture` with Notepad closed.
  Dev: `RENVIEL_COMPUTER_DEMO=<app>`
  (`_AFTER=<s>`, debug only) shows the indicator; `?computer` in the browser
  mock raises a question. Verified: Rust tests (never list, key parsing and
  refusals, the list's numbering, plain screen text, key codes), the ignored
  `real_computer_apps` (the running apps of this Mac), 4 vitest, the dialog
  and the Settings section in the browser mock, and the real Tauri window on
  this Mac: claude 2.1.278 against fake-anthropic listed the tools, called
  `computer_apps` (Safari / Chrome / Renviel "never available", Finder "needs
  the person's OK") and got the Accessibility refusal for `computer_snapshot`;
  the indicator showed at layer 25 in Turkish with Finder staying in front.
  **Not verified**: the element list, clicks, typing, keys and scrolling on a
  real app (the shell here has no Accessibility grant, and granting it is the
  person's; for typing and keys see the steps above), Esc stopping a turn, the ask dialog in the real window, Windows
  at runtime (the UI Automation list, presses and the password check
  included; Chromium / Electron windows may need a screen reader's
  signal before they expose their tree, not handled), full-screen Spaces (the pill and the overlay join them with `FullScreenAuxiliary` since 2026-12-08, not looked at), non-US
  keyboard layouts for `computer_key` (typing itself is layout-free).
- **Visuals, 2026-11-26**: the browser mock draws them
  (`src/dev/mock-visuals.ts` builds the page from `visuals.rs`'s KIT / BOOT /
  CSP and `visual_chart.js`, read from source; the showcase session has one).
  HTML/SVG code blocks get "Show here" (`code-show`, `visual_from_block`:
  the same storage and frame, in a dialog; any provider; in the chat and in
  Compare's replies, hidden elsewhere and never the browser, 2026-12-02). A card with an
  error gets "Ask to fix" (`visualFixText` → `addToDraft`, nothing sent).
  `visual_chart.js` (hand-written, no network) is loaded with every visual:
  `rv.bar / line / area / scatter / pie / heatmap / sparkline`, `rv.fmt`
  (num, pct, dur, bytes in the UI language), `rv.scale`, `rv.color` (ten
  series `--rv-s1..10`), tooltips (`.rv-tip`), legends (`.rv-legend`), a
  height the box has of its own (inline or by a rule, `h._own`) taken as the
  drawing's (a lower box cut the chart off, 2026-12-25), width
  redraws on the next frame (a redraw inside the ResizeObserver callback threw
  "ResizeObserver loop"; BOOT also ignores that message now, and since
  2026-12-09 every `ResizeObserver` in the page calls back on the next frame
  (latest entry per element): WebKit hands a sandboxed frame's error listener
  that loop as a bare "Script error.", which the filter can't tell from a real
  error. Seen with a real Claude update_visual whose own SVG `draw()` ran in
  its observer and switched height at 430 px; a WKWebView probe with the
  frame widening past 430 px gave 9 "Script error." before, none after); each returns
  `{update(data)}`. Errors keep their message (2026-12-09): WebKit gives a sandboxed
  (opaque-origin) frame's error listener a bare "Script error." for every
  error in the page's own code, so "Ask to fix" told the agent nothing.
  BOOT runs timers, `requestAnimationFrame`, `queueMicrotask`, listeners
  (`addEventListener`; a WeakMap keeps `removeEventListener` working) and
  Resize/Mutation/IntersectionObserver callbacks and every `on…` property
  handler (`el.onclick = fn`: the setters on window, Document, HTMLElement,
  HTMLBodyElement, SVGElement, FileReader, MediaQueryList, Animation; the
  getter still gives back the function set) in a guard that
  reports `Name: message`, rethrows, and hushes the bare event that follows
  (nothing above a callback can catch it). CHART ends with `rv._wrap()`:
  every `rv.*` helper and the `update` of what it returns only KEEP the
  message (`pend`), since the agent's code may catch it; the bare event
  shows it if it got away. Observers are built with `Reflect.construct(…,
  new.target)`, so a subclass stays one. The page's top-level script and
  handlers written in the HTML (`onclick="…"`) stay hidden in WebKit (only
  module, blob or CORS-fetched scripts get details; `//# sourceURL` and a
  document ACAO header don't), so that bare event becomes a sentence saying
  where to look. WKWebView probe: timer, click, `onclick =`, rAF,
  MutationObserver, promise, helper, `onData` and `update` errors came with
  their message, a caught helper error showed nothing, subclasses and
  `removeEventListener` still worked. `rv.bar` / `rv.hbar` take `highlight` (an x
  value, a list or a function(row, i), i its place in `data`): the other bars and their values
  fade to .35 until the chart is pointed at (a real Claude turn drew a whole
  SVG by hand to make one month stand out). The theme message carries `lang` (themeVars, from
  `<html lang>`); BOOT sets it and fires `rv-lang`, and the charts redraw.
  The kit: `.rv-tabs`, `.rv-meter`, `.rv-note`, `.rv-steps`,
  `.rv-timeline`, details/summary, kbd; the theme message's `reducedMotion`
  (and the OS setting) stops the kit's motion. `show_visual`'s
  `data_files` (`visuals::read_data_files`): csv / tsv / json / ndjson / txt
  inside the session's folders by real path, walked like a chat file link
  (`main::session_walk`, `link_walk.rs`, 2026-12-02: a path on another
  machine, or a symlink on the way to one or to a mounted share, refused from
  its text before the disk is asked about it; chat.md), a name that is itself
  a link refused, the file read from the walk's own handle
  (`link_walk::open`), `git_text::looks_secret` names refused, 2 MB each, 5 MB in all,
  10 files; kept as `<id>.data.json` and put in the page as `rv.files` (JSON
  with every `<` escaped). The tools server passes the session's folders.
  `rv.send(text)` (BOOT) posts `{type:"send"}`; `VisualFrame` puts it in
  the message box (`addToDraft`, never sent) only under the link rule
  (`linkOpensDirectly`: the frame focused in a focused window, a user
  activation) with its own once-per-click flag (`sent`, re-armed on window
  blur), `stripInvisible`, 2000 characters; anything else is dropped without
  a word (checked in the mock: a click adds it, a message posted with focus
  elsewhere does not).
  `update_visual {id, code?, data?, title?}` (also read-only turns)
  writes version n as `<id>.v<n>.html` / `<id>.v<n>.data.json` (version 1
  keeps `<id>.html`; what a version leaves out it takes from the one before;
  30 at most; everything checked before anything is written) and emits
  `visual-updated`. Its answer says `renviel-visual-update:` so the chat
  draws no second card. `show_visual` takes `data` too; the page gets
  `rv.data`, and `rv.onData(fn)` runs now and on each data-only update, which
  the card posts into the frame (`afterUpdate`: only while it shows the
  version before) instead of reloading. The card asks `visual_info` for the
  count, shows `‹ n / m ›`, loads an older one by `?v=n` (`visual_page`,
  `visual_open` and save take `version`). Mock: `mockUpdateVisual` (import
  `src/dev/mock-ipc.ts` in the console); checked there: new code → 2 / 2,
  data only → 3 / 3 with the slider where it was, the arrows back to 1.
  `rv.state.get()` / `rv.state.set(obj)` (BOOT; JSON, 16 KB, sent 250 ms
  after the last set as `{type:"state"}`); the card calls
  `visual_state_set` for its own visual (`visuals::set_state`: valid JSON, a
  visual that exists) → `<id>.state.json`, one for all versions, put back in
  the page as `rv._s`. Checked in the mock: a slider moved to 81 is at 81
  after the card's reload.
  The card's save menu (Save as PNG, Copy image, Save a still copy as HTML: see **Isolation** below) →
  `visual_snapshot.rs`: the webview's own pixels in the frame's visible rect
  (`snapshotRect`: CSS px inside the chat's scroll area × `appZoom()`, which
  App / `useWindowChrome` record with `noteZoom`), nothing asked of the
  frame. macOS: WKWebView `takeSnapshotWithConfiguration:` (rect in points,
  top-left origin, the sandboxed iframe's pixels included, CSS px × pageZoom
  = points: checked with a Swift WKWebView harness at zoom 1 and 1.25) →
  NSImage → PNG; the pasteboard gets public.png. Windows: WebView2
  `CapturePreview` (PNG of the viewport, `SHCreateMemStream`) cut to the rect
  × the window's scale; the clipboard gets "PNG" and a CF_DIB (`dib`). Only
  the part on screen (the card scrolls it into view). The section's in-frame
  SVG → canvas path was not built: the snapshot covers SVG too. **Not
  verified**: the real app on either OS (needs `tauri dev`), Windows at all.
  The Visuals block in the session's column (see `workspace.md` → The
  session's blocks). "Open in a window" on the card →
  `session_window::open_visual_window` (main or a session window only; the
  session and the visual must exist; 8 at most): label
  `visual-<session>:<id>` (`visual_of` / `visualFromLabel`), 760×600,
  placed like a session window, gone with its session (`close_for`,
  `close_all`); `main.tsx` draws `VisualWindow` (the card alone, the main
  window's settings, links to the system browser), capability
  `visual-window.json` (listen, drag, title, zoom, save dialog). Message-box
  text from it (rv.send, Ask to fix) goes through `visual_to_draft` (only
  from that visual's own window) as `visual-draft` to the main window, which
  calls `addToDraft`. Mock: `?visualwin=<session>:<id>` (dev only).
  **Not verified** in the real app.
- **Visuals in the chat** (2026-10-27, owner; `visuals.rs`, `components/VisualCard.tsx`, `lib/visuals.ts`,
  `src/visuals.test.ts`). The `renviel` tool `show_visual {title, code}` (also
  on read-only turns: it only draws) takes an HTML fragment or an SVG — a
  chart, a diagram, an explorable explanation, a calculator — kept at
  `~/.renviel/visuals/<session>/<id>.html` (+ `.json` title, 0600, ≤ 600 KB,
  gone with the session) and drawn under the turn's steps, full width
  (`StageGroup` draws them outside its shrink-wrapped column; an iframe there
  took its default 300 px), also while the steps are folded. **Isolation** —
  agent HTML still never runs in the app's own document: the frame is
  `<iframe sandbox="allow-scripts">` (opaque origin: no app DOM, storage,
  cookies, top navigation, popups, forms) loading Renviel's own scheme
  (`rvvisual://localhost/<session>/<id>`, Windows `http://rvvisual.localhost/…`,
  `register_uri_scheme_protocol`), whose answer carries its own CSP (header and
  meta: `default-src 'none'`, inline script / style only, images `data:` /
  `blob:`, `connect-src 'none'`) — the app's CSP refuses inline script and a
  document of another scheme doesn't inherit it (`srcdoc` / `blob:` would); the
  app's `frame-src` allows only `blob: rvvisual: http://rvvisual.localhost`, so
  the frame can't be navigated to the web; `nav_guard` lets that scheme
  through (plain `localhost` only). macOS still exposes
  `window.webkit.messageHandlers.ipc` to every frame, but Tauri 2.11.6 loads its
  IPC scripts in the main frame only (`for_main_frame_only: true`) and rejects
  any request without the per-launch `__TAURI_INVOKE_KEY__` (read in its source,
  `webview/mod.rs`), which the frame never sees (a probe on macOS 26.6.2 had
  such a frame's post reach the handler with its own `rvvisual:` URL, which
  Tauri counts as local, so the key is the whole check; the in-app browser's
  pages, which Tauri also handed the key, lost Tauri's scripts on macOS on
  2026-12-02: see **In-app browser**). Only messages with `rv: 1`
  from the frame's own `contentWindow` count (`readVisualMessage`: size, ready,
  an http(s) link → the in-app browser only right after the person's own
  click in that frame (frame and window focused, user activation, one link
  per focus); a link the visual's script sends by itself asks first with one
  toast, so a visual can't open pages on its own; a script error → a chip); the chat
  sends `theme {dark, vars}` on load and on every `<html>` class / style change
  (`themeVars` maps `--foreground` … `--font-mono` to `--rv-*`). **The kit**
  (`KIT`): `--rv-fg/muted/border/card/accent/ok/warn/bad`, chart series
  `--rv-s1…6` per theme, styled `.rv-card`, `.rv-grid`, `.rv-row`, `.rv-stack`,
  `.rv-stat` (`.rv-value` / `.rv-label`), `.rv-tag`, `.rv-seg` (aria-pressed),
  buttons, sliders, inputs, tables, headings; the tool's description tells the
  agent all of it and that there is no network. The card: title, an error chip,
  full screen (a dialog, the frame sized to its content), reload, open a still
  copy in the browser (`visual_open`: a file under `~/.renviel/tmp/visuals`)
  and save a still copy as HTML (`visual_still`), and the code button
  (2026-12-25; `lib/visual-code.ts`, `components/VisualCode.tsx`,
  `src/visual-code.test.ts`): the code as the agent wrote it (`visual_code`,
  the version on screen) in the right side's Code panel (`PanelId` `code`,
  a `HEAD_PANELS` panel: title, HTML / SVG, copy). It is text there
  (`textContent`, then highlight.js under `.hl-view`), never markup. App holds
  which visual it shows and hands it down as `VisualCodeContext`; the panel
  exists only while its session is on screen, follows the card's version
  arrows and update_visual, and never comes back open after a restart. With
  no panels around (a session window, a chat beside, Compare, the visual's own
  window) the context is null and the code opens under the visual in the card.
  A refused visual has the button too. A copy that leaves the app
  runs no script (`still_copy`, 2026-12-02): the card asks its frame for
  the page as drawn (`{rv:1, type:"still"}`; BOOT's `still` answers with a
  clone of the document, canvases as PNG images, form values as attributes,
  motion stopped, every script, `link`, `meta`, `base`, `iframe`, `frame`,
  `frameset`, `object`, `embed`, `portal` and `fencedframe` element taken out,
  16 MB at most), and the file is
  that page in an `<iframe sandbox srcdoc>` with no `allow-scripts`, of a page
  under `STILL_CSP` (`script-src 'none'`, no fetch, no loads, `frame-src
  'none'`, DNS prefetch off). The page comes from the frame, so the visual's
  own script can answer instead of BOOT: no policy covers a link hint, and a
  `<link rel=preconnect>` in such a copy made Chrome 158 connect to the host
  it named (found 2026-12-02), so `still_copy` makes every `<link`,
  `<meta` and `<base` tag text before it goes in (`defuse_tags`: any case,
  the tag name ended at white space, `/`, `>` or the end, as the tokenizer
  ends it; `<linkx>` or `<meta-card>` stay). So are `<script` and every tag
  that makes a nested document (`<iframe`, `<frame`, `<frameset`,
  `<object`, `<embed`, `<portal`, `<fencedframe`): an `<iframe srcdoc>`
  decodes its attribute into markup again, so `&lt;link rel=preconnect …&gt;`
  there (or `&#60;`, `&LT;`) was a live hint in a nested document, which
  inherits the policy, and `frame-src 'none'` doesn't refuse `srcdoc`
  (found the same day; headless Edge 158 connected). With no nested
  document, an encoded `<` is parsed once, as text. BOOT's `still` leaves
  those elements out of an honest page too. The ignored
  `real_chromium_still_copy_loads_nothing` opens such a copy as a file in
  headless Edge or Chrome (preconnect, dns-prefetch, prefetch, refresh, base,
  image, `@import` to a loopback listener, and three `<iframe srcdoc>` with
  an encoded preconnect): the copy with the tags left in connects, the real
  one doesn't (Edge 158.0.4370.45 and Chrome 158.0.8127.89, inside
  `sandbox-exec` with network to loopback only). Before, the copy ran the visual: as a page of its
  own it navigated itself with `rv.files` in the address (WKWebView probe),
  and in a scripted frame it could still use WebRTC, which Renviel can't turn
  off in the person's browser. The copy is not interactive; the visual stays
  interactive in the app (the card, full screen, its own window). If the
  frame doesn't answer within 5 s, the card says so (`visual.stillFailed`).
  A link in the copy keeps its address but can't take the frame anywhere
  (`frame-src 'none'`, no `allow-popups`); a browser may still warm a
  connection to it when the person clicks it. **WebRTC** (`no_webrtc.rs`): no directive of
  the policy covers it, and a WKWebView probe created an `RTCPeerConnection`
  with a STUN server of the script's choosing and got through
  `setLocalDescription`, so ICE gathering can carry data out in a host name or
  TURN user name. `BOOT` takes `RTCPeerConnection` (and the `webkit` one) off
  the visual's window before the agent's code runs, non-configurable
  (`visual-webrtc.test.ts`), but that is only a speed bump: a nested `srcdoc`
  frame is a fresh document with its own (`frame-src` doesn't refuse
  `srcdoc`; the 2026-12-02 probe got one there). So the engine closes it.
  macOS: every app webview (not an in-app browser pane) gets WebKit's private
  `peerConnectionEnabled` preference off as it is created (a plugin's
  `on_webview_ready`, KVC on the live view's preferences, read back), and no
  frame made afterwards has the constructor, the visual's frame and frames
  inside it alike; `navigator.mediaDevices` and `webkitSpeechRecognition`
  (dictation) stay (the ignored `real_webkit_gives_no_visual_frame_webrtc`, a
  Swift probe on macOS 26.6.2, and an objc2 probe of the same calls; not yet
  seen in the running app, whose hook and scheme gate only source tests
  check). **Link hints** (2026-12-02): in
  WebKit `<link rel=preconnect>` / `dns-prefetch`, static or added by
  script, nested `srcdoc` frames included, looked up and connected to any
  host the visual named; neither the CSP nor the sandbox covers them. Two
  layers, and **neither decides whether a visual is shown** (later the
  same day: the first fix served a visual only when both
  `LinkPreconnect` and `LinkDNSPrefetchEnabled` read back off, which hid
  every visual on most WebKits Renviel supports: WebKit added
  `LinkDNSPrefetchEnabled` in 2025-02 and removed it in 2026-03, and lists
  features only from macOS 13.3). (1) `no_webrtc::HINT_RULES`, a content
  rule list (compiled once per run, added to every app webview's
  `WKUserContentController`, not the in-app browser's) that blocks every
  `ping` load: since WebKit's 2025-06 change ce84da3fd2 a preconnect and a
  dns-prefetch are checked against content rules as `ping`, in every frame
  of the view. The app sends no ping or beacon itself
  (`the_hint_rules_block_every_ping` checks `src/`). (2) The internal
  features `LinkPreconnect` and `LinkDNSPrefetchEnabled` off where this
  WebKit lists them (`HINT_FEATURES`; `WKPreferences._features`, else
  `_experimentalFeatures` before macOS 13.3), and the old
  `_setDNSPrefetchingEnabled:` (link dns-prefetch's switch until 2025-02,
  off by default; an empty stub since, so it is set and not read back). A
  missing or stuck feature is a line in the log (`verdict`'s notes). The
  Swift probe has a loopback listener and preconnect hints in the visual and
  its nested frame: 3 connections without the settings, none with the rule
  list alone, none with the features alone, none with both (macOS 26.6.2;
  the listener counts connections, so dns-prefetch rests on WebKit's
  change, which checks both the same way). `real_webkit_has_the_link_hint_messages`
  checks the selectors and their types against the real WebKit (a
  `WKPreferences` can only be made on the main thread, so the test can't
  make one); the objc2 rule-list path in the running app has not been seen
  run. **Residual**: a WebKit from before 2025-06 whose lists lack
  `LinkPreconnect` (macOS 13.0 to 13.2 without a Safari update may be one)
  keeps `<link rel=preconnect>`, so a visual there can make the Mac look up
  and connect to a host it names. The scheme serves a visual only to a
  webview whose WebRTC read-back said off (`may_serve`, else a 503 page), so
  a macOS that drops that key
  shows no visual rather than one with WebRTC. Windows: Chromium has no
  switch that removes `RTCPeerConnection`, and
  `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`, tried first,
  is read only by content_shell: with it Chrome and Edge 158 still sent a
  STUN request over UDP (checked 2026-12-02), so it is gone, and with it
  the per-window WebView2 arguments it needed. What Chromium honours is the
  page's own header: every page the visual scheme serves carries
  `Connection-Allowlist: ();webrtc=block` (`no_webrtc::CONNECTION_ALLOWLIST`
  in `visuals::HEADERS`; Connection Allowlists shipped in Chromium 152).
  With it the document is "administratively prohibited" from ICE:
  `RTCPeerConnection` drops every ICE server and remote candidate and
  gathers nothing, in the visual's frame and in local-scheme frames inside
  it, which inherit the policy (`srcdoc` and `data:` checked). The empty
  list also blocks every other connection, which the CSP already refuses;
  `data:` and `blob:` images still draw. WebKit ignores the header. The
  ignored `real_chromium_blocks_visual_webrtc` serves a visual's probe page
  with `visuals::HEADERS` from loopback to headless Edge (or Chrome): a
  nested `srcdoc` frame's STUN and TURN-over-TCP servers and an injected
  remote candidate reach loopback listeners without the header and nothing
  with it, while the visual still runs (Edge 158.0.4370.45 and Chrome
  158.0.8127.89 on macOS; inside `sandbox-exec` with network to loopback only,
  set `RV_CHROMIUM_NO_SANDBOX`, since Chromium's own sandbox can't start
  there). The empty list blocks `<link rel=preconnect>` too (Chrome and Edge
  158). The scheme serves a visual on Windows only when
  `tauri::webview_version` says WebView2 152 or later (`MIN_WEBVIEW2`: 152
  shipped Connection Allowlists to every page, per Chromium's blink-dev intent
  to ship and the Chrome blog; 148 to 151 had them only as an origin trial),
  read once as the first webview is made, since a running app keeps the
  engine it started with. The floor was 158, the version checked, until
  2026-12-02: that refused visuals to every Windows user
  still on 152 to 157. **152 to 157 were not run** (no such build on the dev
  Mac, none downloaded): they rest on the documented milestone. A refused
  webview gets the 503 page, but the card doesn't load it: `visual_info`
  takes the caller's webview and returns `refused` (`Refused::to_json`:
  `webview2Old` with the version, `webview2Unknown`, `engine` on a Mac whose
  WebRTC read-back failed, whose note asks for a macOS update and the macOS
  version rather than a Renviel update), and the card shows `visual.refused.*` in the person's
  language (what to update, then restart Renviel, with "Get WebView2" opening
  Microsoft's page in the browser) in the frame's place, without full
  screen, reload, the window, the still copy or pictures. **Not run in
  WebView2 on Windows**: the header is parsed where CSP's is, so the app
  scheme's responses should carry it as they carry the CSP header, but a
  Windows run is still owed. The tool's result line
  names the visual and its title (`renviel-visual:<session>/<id>) titled
  "…"`), which is how the chat finds it on Claude rows (`…show_visual`; the
  rows of OpenCode, Copilot, Grok and Cursor get that name since 2026-12-07)
  and Codex rows (`mcp_tool_call` + `show_visual` text). When the app knows
  visuals aren't drawn here (`no_webrtc::refused_everywhere`: the WebView2
  version, or the main window's read-back on a Mac), the line starts "Not
  drawn", says why, and asks the agent to tell the person in text
  (`shown_line`); update_visual says it too.
  **Agents are told to use it** (2026-10-27: asked for an interactive
  chart, Claude answered in text): the `renviel` server's
  `initialize` carries `instructions` (`renviel_tools::INSTRUCTIONS`: a chart,
  diagram or anything interactive is drawn with show_visual, not described or
  written to a file; visual_guide is read once first), which the CLIs put in the system prompt even when they
  defer the tool list (checked on claude 2.1.278: the ignored
  `real_claude_hears_the_visual_instructions`). And under the latest reply of
  a turn that drew nothing, on an account the tools reach in its mode
  (`agentToolsReach`, every CLI since 2026-12-07) with Renviel's tools on
  (Chat's `agentTools`), "Show as a visual" sends `chat.msg.visualPrompt`: a hover
  action, or a pill in the open when the request asked to see something
  (`lib/visuals.ts asksForVisual`, EN + TR words). Verified in the real
  Tauri window on this Mac (claude 2.1.x against fake-anthropic, the debug
  binary under a throwaway HOME): the card at full width, script, slider,
  segmented buttons and SVG working, the light / dark switch followed live,
  full screen, and the frame's own report `tauri:undefined · parent:blocked ·
  storage:blocked · net:blocked`. Not verified: WebView2 / Windows, Codex
  calling it, the browser mock (no `visual_page` there: the card stays empty).
  **Redrawn on 2026-11-30** (owner: a new design, more motion, more kinds of visual;
  `visual_chart.js` rewritten, the KIT restyled). Motion: a chart animates in
  once (`.rv-in`: bars grow, lines draw, slices sweep under a mask, cells and
  tiles pop, gauges fill, values fade in) and shorter on `update(data)`
  (`.rv-upd`); a width change redraws it still; only `from` keyframes, so a
  stopped animation (reduced motion, `rv-still`) leaves the chart drawn; cards
  rise in staggered, meters fill, steps / timeline items slide in, `.rv-live`
  and `li.rv-now` pulse, numbers count up (`rv.count`, `data-rv-count`). Look:
  gradient fills, bars rounded at their outer end, dashed grid, a glassy
  tooltip card (title + a row per series), a clickable legend that hides a
  series, a crosshair on lines and areas naming every series at that point,
  a donut's total in its middle and its shares beside it, `.rv-delta`,
  tinted `.rv-tag`s. New kinds: `rv.hbar` (also `bar({horizontal})`),
  `rv.histogram`, `rv.waterfall`, `rv.funnel`, `rv.radar`, `rv.treemap`
  (squarified), `rv.gantt` (numbers or dates, progress), `rv.calendar` (a year
  of days), `rv.gauge` (thresholds), `rv.rings`, `rv.donut`, `rv.count`; the
  guide names each. Faults fixed: the frame could only grow (BOOT sent the
  document's scrollHeight, never below the frame: it sends the body's height
  now), the browser's `<title>` tooltip showed beside ours, a sparkline
  started at zero (78…86 drew flat), scatter dot sizes were the raw value, the
  tooltip could leave the left edge. A gallery of 25 samples built from the
  real kit (local, never committed).
  `visual-chart.test.ts`.
  **Round two, the same day** (owner: spacing / padding faults, more kinds,
  neater charts, detailed designs). Kit: a card's first child has no top
  margin and its last no bottom (headings sat 13px low), `.rv-head` (a heading
  row with a note or control at its right), `.rv-divider`, no hover shadow (the
  frame's edge clipped it), a label holding a range / select / input stacks its
  words over the control with room around it, tables aligned to the card's text
  (no outer cell padding, numbers right with `.rv-num`, a hover row), one-track
  `.rv-seg`, spacing between notes / details / tables. Charts: the axes'
  room is measured (`frame`: the left as wide as the longest tick, the right
  half the last label), x labels thinned so they never overlap, a baseline
  under every plot, name columns sized to their names with "…" (`nameCol`,
  `fit`; long names ran off the left), scatter labels that never sit on each
  other, a count that keeps its decimals, the combo's line on its own range.
  New: `rv.combo` (bars + a line on a right axis), `bar({percent, labels})`,
  `area({stacked})`, `rv.boxplot`, `rv.dumbbell`, `rv.bullet`, `rv.table`
  (sortable, bars in number columns, tones), `rv.tree`, `rv.flow` (columns by
  longest path, loops found by a DFS and routed round the outside, haloed edge
  labels with room between columns). The gallery: 39 samples, four of them
  full reports (weekly product, incident, code review, costs).
  **Round three, the same day** (owner: more motion, Renviel's look). Morph:
  every part that can move carries a key (`data-k`); on `update` the old
  drawing is read before it goes (`snap`) and each keyed part tweens from its
  old attributes (`morph`), paths when their commands match, a line of another
  length read at the new line's points (`data-pts`, `yAt`), donut slices by
  their angles (`data-arc`, `arcD`), never their paths; what left fades out
  where it was (its gradients come along), x labels go fast and new ones come
  late so the two sets never overlap. `update(data, more)` takes new options
  too (a headline's period). Bar and line charts take `head` (a label, the
  value rolling like a drum, a unit and a line under it; pointing at a bar or
  point puts its value there, so one series needs no tooltip), `avg` (a dashed
  average line) and `ref` (targets); their labels go right of the plot, or
  inside over the line when the chart is narrow. Bars are 32 px at most (22
  each in a group). The crosshair, its dots and the anchored tooltip glide
  (CSS transforms, the first point after a rest snaps), the tooltip flips left
  near the edge. A donut's slice steps out along its middle and its value
  rolls into the middle (an HTML box over the hole: an svg has no
  `offsetTop`, and `.rv-dc>span` only, or the digits got the label's size).
  Bars, lines and pies walk with the arrow keys (`scrub`; Home / End, PageUp /
  PageDown, Escape). `rv.roll` / `data-rv-roll` roll digits in columns and
  roll on when the attribute changes (a MutationObserver). The gallery's
  first group, "Hareketli grafikler", shows all of it.
- **Agent cursor** (2026-12-08;
  `lib/agent-cursor-draw.ts`, `lib/agent-cursor.ts`,
  `components/AgentCursor.tsx`, `dev/agent-cursor-preview.tsx`,
  `src/agent-cursor.test.ts`). **The rule: every surface where an agent acts
  shows it** (the in-app browser's page, the Device panel's phone screen,
  the desktop over the app computer use drives), and it is never the
  person's pointer. **Screenshots for the agent hide it first** (`hide`
  before `browser_screenshot`, before a device frame or a window capture the
  agent reads), so an agent never sees its own cursor. **Look**: an arrow of
  2.5 px round dots in 7 rows (dots, not a solid arrow: that's the person's),
  each dot with a 1 px edge in the opposite tone so it reads over any page,
  phone or desktop (none of them follow Renviel's theme), opaque colours
  (`AGENT_CURSOR_COLORS`: dark = light dots with a dark edge, light = the
  reverse); a pill beside it ("Clicking · Save", "Typing · Email", "Tapping ·
  Settings", may start with a short session title) in the theme's surface
  and text colours with a hairline border, flipped left / up near an edge.
  **Motion**: a glide from the last spot on a quadratic curve bowed 12% of
  the distance, ease-out, 160-450 ms by distance (`glideMs`, `curveControl`,
  `easeOut`); a click shrinks the dots to 0.85 for 100 ms, then a ring of 8
  dots grows and fades over 350 ms; typing draws a dotted outline round the
  field until the next step; a swipe leaves a fading trail of dots; between
  steps (`rest`) the arrow dims to 50% and the pill's three dots pulse; it
  hides itself after 10 s without an event. **Reduced motion** (the event's
  `reduce`, else the OS `prefers-reduced-motion`; the React wrapper passes
  `reducedMotion()`): no glide, no press, no growing ring, the cursor appears
  at the target, the ring and the trail stand still and only fade. **One
  drawing, three hosts**: `installAgentCursor(mount?)` is ONE self-contained
  function between the markers `/*<renviel-agent-cursor>*/` and
  `/*</renviel-agent-cursor>*/`: plain JavaScript (that file is
  `@ts-nocheck`; `agent-cursor.ts` gives it its type), no imports, no name
  outside its body but standard globals (the test runs it behind a `with`
  scope that records every free name), so `String(fn)` or the Rust side's
  `include_str!` of the marked text runs in any page. It draws in a closed
  shadow root on a `renviel-agent-cursor` host (inline `!important`
  position, `pointer-events:none`, z-index 2147483647, `aria-hidden`; in a
  page also `popover="manual"` + `showPopover()` so it sits over the page's
  own dialogs), every style through a constructable stylesheet and the
  CSSOM (a page's CSP `style-src` blocks inline style attributes and
  `<style>`, not these; the dev preview's page has `default-src 'none'`),
  SVG dots, one rAF loop. Without `mount` it covers the page (`fixed`,
  viewport px) with its API on `window[Symbol.for("renviel.agentCursor")]`
  (non-enumerable); with a positioned `mount` it fills that (`absolute`,
  container px) with the API on the element. Idempotent either way.
  **API**: `send({type: "move"|"click"|"type"|"swipe"|"rest"|"hide", x, y,
  to?: {x, y} (swipe), rect?: {x, y, w, h} (type; x/y default to its left
  middle), label?, theme?: "light"|"dark", reduce?, fade?})`; `hide` takes
  the layer out AT ONCE (for a screenshot: the next event glides on from the
  same spot), `hide {fade: true}` fades it out (a turn's end: the next event
  appears at its target); `set({theme, reduce})`, `state()` (for tests),
  `remove()`. Page script: `AGENT_CURSOR_SCRIPT` evaluates to the API
  (installing first), `agentCursorScript(ev)` installs and sends one event
  (JSON-encoded). **The page can see and call its API** (it runs in the
  page's world, like the console keeper): it holds only what is sent, so a
  page gets the element's own name, never the session title or anything
  else of Renviel's. In Renviel's own DOM `<AgentCursor event theme?
  reduce? />` mounts it in its positioned parent (each new event object is
  one step) and follows the app's theme and `reducedMotion()`
  (`onMotionChange`). **Dev**: `?agentcursor` in the plain-browser mock
  loops click, rest, type, rest, swipe, tap, a captioned move, rest, hide
  over a dark and a light surface and injected into a page whose CSP allows
  no styles (`&reduce` starts with reduced motion; Paused, Next step, the
  page cursor's theme; a 3× close-up over dark, light and busy
  backgrounds). **The in-app browser is wired** (2026-12-08: see **The
  agent's browser**, "Only where the person sees it": injected by `act`
  after `check_host`, out of the page for `browser_screenshot`, resting
  between steps, faded at the turn's end, the toolbar's "Agent is using
  this page · Stop"). **The Device panel is wired**
  (2026-12-08: see "Device panel": `act` events mapped back over the
  `<img>`, a badge with Stop). The site describes each surface (the
  browser's, the desktop's and the device's since 2026-12-08).
  **Desktop computer use (wired 2026-12-08; `computer_cursor.rs`,
  `components/ComputerUseCursor.tsx`, `capabilities/cu-cursor.json`)**: a
  Renviel webview window `cu-cursor` (index.html → `ComputerUseCursor`,
  lazy root in main.tsx; transparent, no decorations, `focusable(false)`,
  skip taskbar, all workspaces) over the WHOLE display holding the point
  (`os::displays`: CoreGraphics `CGDisplayBounds` in global points on
  macOS, `EnumDisplayMonitors` + `GetDpiForMonitor` in pixels with the
  scale on Windows; `Display.unit` = global units per CSS px, so
  `to_local` = (global − display origin) / unit). Picked over native
  drawing because one drawing then serves every surface on both OSes
  (theme, reduced motion, the caption's language) and the pill already
  proves the window kind on both. Both windows are built with
  `.initialization_script(CLEAR_FIRST)`, which adds `tray-window` to the
  root before the page's scripts run: styles.css paints the body with the
  theme's background until then, and React added the class only after
  `main.tsx` and the lazy chunk loaded, so the display-sized overlay could
  cover the app with an opaque layer at its first click
  (2026-12-08). The pill joins full-screen Spaces too (`float(…, true)`), so
  it names the app and says when Esc works over a full-screen app. **macOS** (`present_cursor`, shared
  `float`): `_setPreventsActivation`, level `NSPopUpMenuWindowLevel + 1`
  (over a menu the agent presses), all Spaces + `FullScreenAuxiliary`,
  `setIgnoresMouseEvents`, `sharingType` none, frame = the display's
  bounds in Cocoa coordinates (primary height − bottom). **Windows**
  (`float`, also the pill's, which fixes risk 5): `set_ignore_cursor_events`
  (tao: WS_EX_LAYERED | WS_EX_TRANSPARENT) then, on the main thread after
  tao's own style writes, WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW added,
  `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`, and
  `SetWindowPos(HWND_TOPMOST, rect, SWP_NOACTIVATE | SWP_SHOWWINDOW)` twice
  (a move to a display of another DPI resizes by WM_DPICHANGED); never
  tao's `show()` (ShowWindow SW_SHOW); hidden with ShowWindow(SW_HIDE).
  Both `present_*` wait for the main thread (≤ 1 s) and return the native
  id (window number / HWND) for `OWN_WINDOWS`: `os::owner_at(p, skip)`
  looks through the pill and the overlay (macOS filters the window list;
  Windows' WindowFromPoint already passes layered + transparent windows,
  and a skipped root falls back to the list without them), so the
  covered-window check never refuses a click because of Renviel's own
  layer. `front_pid` / `apps` read layer-0 windows only (the overlay is
  layer 102 on macOS, a tool window = layer 1 on Windows). **Never in the
  agent's picture**: the snapshot is per window (`screencapture -l`,
  PrintWindow), and the overlay is excluded from captures on top, so no
  `hide` is needed before one. **Steps** (`cursor::act`, which returns
  after the glide's time, `glide_ms` = the drawing's `glideMs`,
  agent-cursor.test checks; no wait when Settings' motion is reduce): a
  click or a press on `[n]` = `click` at the element frame's centre (the
  press moved nothing on screen before) with "Clicking / Double-clicking /
  Right-clicking · {label}" (`Snap.labels`, `ref_labels`: the label, else
  nothing, so the caption is just "Clicking": the role is an API name like
  "TextField", not words, 2026-12-08); a scroll = `move` with
  "Scrolling down / up · {label}". Every surface says what the agent is doing ("Clicking", TR "Tıklıyor"): the Turkish nouns "Tıklama" / "Yazma" also read as "don't click" / "don't type" (2026-12-08). **The person's pointer**: only a plain click
  on `[n]` whose AXPress / UIA Invoke works leaves it alone; a double or
  right click, a click on a point, a press that fails (`os::click`: HID
  mouse events at the point on macOS, `SetCursorPos` on Windows) and every
  scroll (`os::scroll` moves the pointer first, a wheel event goes where
  it is) move it there, and the site says so;
  typing and keys = `type` with the focused element's own frame
  (`os::focused_frame`: AXFocusedUIElement position + size, name from
  title / description / placeholder, never its value; UI Automation's
  GetFocusedElement when it is the app's process) and "Typing · {name}" /
  "Pressing · {Enter|Ctrl+A…}" (`key_label`), else a caption where the cursor
  is; `rest` when an action ends (`Acting`'s drop); `hide {fade}` at the
  turn's end and on Esc, then the window goes 400 ms later unless a step
  came meanwhile (`gen`). A display change sends `hide` first, so the
  cursor appears at the target instead of gliding across. The payload
  `{seq, ev, verb, target, lang}` is captioned by the page
  (`cursorEvent`, `cu.cursor.*`, EN + TR); a fresh window's page gets each
  step again every 200 ms for 3 s and drops a `seq` it has seen. Dev:
  `RENVIEL_COMPUTER_DEMO=<app>` now also walks the cursor over the main
  display three times with Esc held; `?cupreview` in the plain browser
  draws the pill in both themes (held / not) and the overlay's layer over
  a fake app window (`&tr` in Turkish). **Not verified**: the real windows
  (WKWebView over another app, WebView2 layered + transparent rendering,
  which tao's own click-through already relies on; WDA_EXCLUDEFROMCAPTURE
  on a layered window), whether `sharingType` none still keeps the overlay
  out of ScreenCaptureKit captures, DPI moves between displays on Windows,
  and Spaces / full screen. Out of scope: putting the person's pointer
  back after a coordinate click. Verified: 22 vitest,
  the preview in Chrome in both themes and with reduced motion, the page
  pane under `default-src 'none'`. **Not verified**: WKWebView and WebView2
  (the surfaces' agents check it there).
