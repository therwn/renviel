use crate::automations::Automation;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Codex,
    Claude,
    OpenCode,
    Copilot,
    Grok,
    Pi,
    Antigravity,
}

/// Providers earlier builds had and this one doesn't: Gemini CLI, Kimi Code,
/// MiMo Code, Factory Droid, Goose and Cline (removed 2026-11-10), Qwen Code,
/// Kiro and Amp (removed 2026-11-26), and the Cursor CLI (removed 2026-12-25:
/// its maker merged it into Grok Build, which is `Grok` here). A stored profile
/// of one is kept aside when profiles.json loads
/// (`Store::removed_profiles`: written back untouched, its home and keychain
/// item removable from Settings → Data), a message stamped with one keeps the
/// id in `ChatMsg::provider_id` with no `provider`, and their keys in the
/// settings maps are dropped (`Settings::migrate`).
pub const REMOVED_PROVIDERS: &[&str] = &["gemini", "kimi", "mimo", "droid", "goose", "cline", "qwen", "kiro", "amp", "cursor"];

impl Provider {
    pub fn all() -> &'static [Provider] {
        &[
            Provider::Codex,
            Provider::Claude,
            Provider::OpenCode,
            Provider::Copilot,
            Provider::Grok,
            Provider::Pi,
            Provider::Antigravity,
        ]
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Provider::Codex => "codex",
            Provider::Claude => "claude",
            Provider::OpenCode => "opencode",
            Provider::Copilot => "copilot",
            Provider::Grok => "grok",
            Provider::Pi => "pi",
            Provider::Antigravity => "antigravity",
        }
    }

    /// CLI executable names, in preference order (first = canonical for
    /// error messages and the tools-dir lookup).
    pub fn binary_candidates(&self) -> &'static [&'static str] {
        match self {
            Provider::Codex => &["codex"],
            Provider::Claude => &["claude"],
            Provider::OpenCode => &["opencode"],
            Provider::Copilot => &["copilot"],
            // (not `agent` or `cursor-agent`, which its installer links too: the
            // Cursor CLI, a program of its own, answers to both)
            Provider::Grok => &["grok"],
            // Pi (pi.dev, `@earendil-works/pi-coding-agent`)
            Provider::Pi => &["pi"],
            // Google's Antigravity ACP agent, downloaded by Renviel itself
            // (installer::install_antigravity) — never an `agy` from PATH: per-account
            // isolation (GEMINI_HOME, file token storage) is the agent's, `agy acp`
            // ignores both and keeps one login per machine (antigravity.rs)
            Provider::Antigravity => &["agy_acp_server"],
        }
    }

    pub fn binary_name(&self) -> &'static str {
        match self {
            Provider::Codex => "codex",
            Provider::Claude => "claude",
            Provider::OpenCode => "opencode",
            Provider::Copilot => "copilot",
            Provider::Grok => "grok",
            Provider::Pi => "pi",
            Provider::Antigravity => "agy_acp_server",
        }
    }

    /// Env vars that isolate the provider's home (auth + session state): each
    /// CLI's own config-home variable, so HOME stays the person's.
    pub fn home_envs(&self) -> &'static [&'static str] {
        match self {
            Provider::Codex => &["CODEX_HOME"],
            Provider::Claude => &["CLAUDE_CONFIG_DIR"],
            Provider::OpenCode => &["XDG_DATA_HOME", "XDG_CONFIG_HOME"],
            Provider::Copilot => &["COPILOT_HOME"],
            // official Grok Build CLI honors GROK_HOME (default ~/.grok)
            Provider::Grok => &["GROK_HOME"],
            // Pi keeps its logins (auth.json), settings, model catalog, MCP servers and
            // sessions under PI_CODING_AGENT_DIR (default ~/.pi/agent; probed on 1.6.1:
            // `sessions/<cwd>/<time>_<id>.jsonl` landed there). HOME stays the user's:
            // git, ssh and npm run by the agent need it
            Provider::Pi => &["PI_CODING_AGENT_DIR"],
            // the ACP agent keeps its login (`antigravity-acp/acp_token.json`, with
            // AGY_ACP_FORCE_FILE_STORAGE), settings, conversations and MCP setup under
            // GEMINI_HOME (probed on 1.4.5: "Gemini home resolved to … (from
            // $GEMINI_HOME)"); HOME stays the user's
            Provider::Antigravity => &["GEMINI_HOME"],
        }
    }

    /// The provider's real home when running non-isolated (also used to
    /// locate auth files for default-login leftovers).
    pub fn default_home(&self) -> PathBuf {
        // no home folder (a stripped-down environment): relative paths that
        // lead nowhere rather than a panic
        let h = dirs::home_dir().unwrap_or_default();
        match self {
            Provider::Codex => h.join(".codex"),
            Provider::Claude => h.join(".claude"),
            Provider::OpenCode => h.join(".local/share"),
            Provider::Copilot => h.join(".copilot"),
            Provider::Grok => h.join(".grok"),
            Provider::Pi => h.join(".pi").join("agent"),
            Provider::Antigravity => h.join(".gemini"),
        }
    }

    /// Permission id that keeps the agent from changing anything — used for
    /// "second opinion" runs next to the real session. None = the CLI has no
    /// dependable read-only/plan mode, so it can't give a second opinion.
    pub fn read_only_perm(&self) -> Option<&'static str> {
        match self {
            Provider::Codex => Some("read-only"),
            Provider::Claude | Provider::OpenCode => Some("plan"),
            // pi: only the reading tools (`--tools read,grep,find,ls`) and no MCP servers
            // (pi.rs exec_args): nothing it can call writes or runs a command
            Provider::Pi => Some("read"),
            // copilot, grok: the same, by their own flags (engine::build_command_with)
            Provider::Copilot | Provider::Grok => Some("read"),
            // antigravity: its ACP agent's modes are default / auto_edit / yolo, none
            // read-only (planning is its own `/plan` command, as reported for this agent)
            Provider::Antigravity => None,
        }
    }

    /// Whether `perm` keeps the agent from changing anything — every such
    /// option, not only `read_only_perm` (codex has "plan" AND "read-only").
    /// These turns keep the CLI's own MCP approval gate instead of
    /// pre-approving the servers' tools.
    pub fn is_read_only_perm(&self, perm: &str) -> bool {
        self.read_only_perm() == Some(perm) || (*self == Provider::Codex && perm == "plan")
    }

    /// Providers that can branch a resumed session natively.
    pub fn native_fork(&self) -> bool {
        matches!(self, Provider::Claude | Provider::OpenCode)
    }

    /// Providers whose stdout is a JSON event stream we parse into
    /// StreamEvents; the rest emit plain text buffered by the runner.
    pub fn streams_json(&self) -> bool {
        matches!(
            self,
            Provider::Codex
                | Provider::Claude
                | Provider::OpenCode
                | Provider::Copilot
                | Provider::Grok
                | Provider::Pi
                | Provider::Antigravity
        )
    }

    /// Permission value used when settings has no entry for the provider.
    /// Defaults favor "the CLI actually does something headless" — e.g.
    /// crush auto-denies tools without --yolo, kiro needs --trust-*.
    pub fn default_perm(&self) -> &'static str {
        match self {
            Provider::Codex => "workspace-write",
            Provider::Claude => "acceptEdits",
            // pi asks nothing before a tool call (its docs: "it does not ask for approval
            // before every tool call"): all tools, or read-only
            Provider::Pi => "all",
            // the ACP agent's own default: it asks, and the person answers in the chat
            _ => "default",
        }
    }

    /// Reasoning-effort values offered in the UI (empty hides the slider).
    /// Codex resolves per-model efforts dynamically via `codex debug models`;
    /// opencode resolves per-model variants via `opencode models --verbose`.
    /// Sets here mirror what each provider's CLI flag actually accepts.
    pub fn efforts(&self) -> &'static [&'static str] {
        match self {
            // `claude --effort`: low|medium|high|xhigh|max
            Provider::Claude => &["low", "medium", "high", "xhigh", "max"],
            // `copilot --reasoning-effort`: none|minimal|low|medium|high|xhigh|max
            Provider::Copilot => {
                &["none", "minimal", "low", "medium", "high", "xhigh", "max"]
            }
            // `grok --effort`: per model, and a level the model doesn't list fails
            // the turn (catalog.rs `grok_efforts`): the three every one has had
            Provider::Grok => &["low", "medium", "high"],
            // `pi --thinking`: off|minimal|low|medium|high|xhigh|max, clamped by pi to
            // what the model can do (pi.rs THINKING)
            Provider::Pi => &crate::pi::THINKING,
            // the agent's thinking levels are per model (its `thought_level` option,
            // read live by catalog.rs); this is only the fallback set the pickers show
            // when no list was read (reported elsewhere for this agent: low / high,
            // or low / medium / high; not seen here)
            Provider::Antigravity => &["low", "medium", "high"],
            _ => &[],
        }
    }

    /// Static model catalog when the CLI can't enumerate its own.
    /// Empty = model selection is provider-config-driven: codex and
    /// opencode list live (see catalog.rs).
    /// Claude and Grok list live too (catalog.rs): their entries here are
    /// only what shows when that read fails and nothing was saved before.
    pub fn static_models(&self) -> &'static [&'static str] {
        match self {
            // the order of Claude's own picker (its "More models" part after
            // Haiku 4.5), then the aliases, which stay for saved selections
            Provider::Claude => &[
                "claude-opus-5-6",
                "claude-fable-5-2",
                "claude-sonnet-5-6",
                "claude-haiku-5-5",
                "claude-opus-5-5",
                "claude-sonnet-5-5",
                "claude-fable-5-1",
                "claude-haiku-4-5-20251001",
                "claude-sonnet-5",
                "claude-opus-5",
                "claude-fable-5",
                "claude-opus-4-8",
                "claude-opus-4-7",
                "claude-opus-4-6",
                "claude-sonnet-4-6",
                "sonnet",
                "opus",
                "fable",
                "haiku",
                "opusplan",
            ],
            // copilot has no list command either, but `copilot help config`
            // prints the ids its `model` setting takes: this is that list, in
            // its order (1.0.129, 2026-12-22; `npm run model-watch` compares
            // them). "auto" is the CLI's own word for letting Copilot pick.
            // Which of them an account can run depends on its plan. An id saved
            // from an older list is still sent as it is
            Provider::Copilot => &[
                "auto",
                "claude-sonnet-5.5",
                "claude-sonnet-5",
                "claude-fable-5.2",
                "claude-fable-5.1",
                "claude-opus-5.5",
                "claude-opus-4.8",
                "claude-sonnet-4.6",
                "claude-haiku-5.5",
                "claude-haiku-4.5",
                "gpt-6.3-astra",
                "gpt-6.2-sol",
                "gpt-6.2-astra",
                "gpt-6.1-sol",
                "gpt-6.1-terra",
                "gpt-6-sol",
                "gpt-6-luna",
                "gpt-6-astra",
                "gpt-5.6-sol",
                "gpt-5.6-luna",
                "gpt-5.3-codex",
                "mai-code-2",
                "mai-code-2-flash",
                "gemini-4-neon",
                "gemini-4-hydrogen",
                "gemini-4-carbon",
                "grok-4.7",
                "kimi-k3.1-pro",
                "claude-mythos-5",
                "claude-mythos-5.1",
                "claude-mythos-5.2",
            ],
            Provider::Grok => &["grok-4.7", "grok-4.6", "grok-4.5"],
            _ => &[],
        }
    }

    /// Env vars that would put this provider's CLI into pay-per-token API
    /// billing. Stripped from spawned processes unless the user explicitly
    /// allows API billing in settings.
    pub fn billing_env_vars(&self) -> &'static [&'static str] {
        match self {
            // OPENAI_BASE_URL / ANTHROPIC_BASE_URL: where the API provider sends its
            // requests. Env-driven API use is the opt-in this strip guards, and an
            // exported base URL would also take a subscription login's token to
            // whatever sits there. Cloud switches (Bedrock, Vertex) and the model
            // variables are left alone: they carry no Anthropic token, and
            // enterprise setups depend on them. An account that is meant to run
            // through an endpoint gets its own, after this strip
            // (`engine::endpoint_env_ops_for`).
            Provider::Codex => &["OPENAI_API_KEY", "OPENAI_BASE_URL"],
            Provider::Claude => &["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"],
            // pi reads a key from the environment before its own auth.json for every
            // provider it knows (its docs' table): an exported one would switch that
            // provider on in every Pi account and bill per token. The common ones
            Provider::Pi => &[
                "ANTHROPIC_API_KEY",
                "ANTHROPIC_AUTH_TOKEN",
                "OPENAI_API_KEY",
                "GEMINI_API_KEY",
                "XAI_API_KEY",
                "DEEPSEEK_API_KEY",
                "MISTRAL_API_KEY",
                "GROQ_API_KEY",
                "OPENROUTER_API_KEY",
                "AI_GATEWAY_API_KEY",
                "ZAI_API_KEY",
                "OPENCODE_API_KEY",
                "KIMI_API_KEY",
                "MOONSHOT_API_KEY",
                "MINIMAX_API_KEY",
                "XIAOMI_API_KEY",
                "FIREWORKS_API_KEY",
                "TOGETHER_API_KEY",
                "HF_TOKEN",
                "AZURE_OPENAI_API_KEY",
                "AWS_BEARER_TOKEN_BEDROCK",
            ],
            // the second is read exactly like the first (11-custom-models.md)
            Provider::Grok => &["XAI_API_KEY", "GROK_CODE_XAI_API_KEY"],
            // bring-your-own-key: Copilot sends its requests to that address,
            // billed on that key (as of 1.0.86); a file of such services, a
            // bearer token and a command that prints a key do the same (1.0.129)
            Provider::Copilot => &[
                "COPILOT_PROVIDER_BASE_URL",
                "COPILOT_PROVIDER_API_KEY",
                "COPILOT_PROVIDER_API_KEY_COMMAND",
                "COPILOT_PROVIDER_BEARER_TOKEN",
                "COPILOT_PROVIDERS_CONFIG",
            ],
            // an exported key switches its provider on in EVERY profile (the
            // models appear, the turn bills), past `api_billing_guard`, which
            // only reads auth.json. Names from OpenCode's own catalog
            // (models.dev `env`): DeepSeek, Z.AI / Zhipu (one key for the API
            // and the Coding Plan), Xiaomi, Moonshot, MiniMax, OpenRouter,
            // OpenCode Zen, Alibaba
            Provider::OpenCode => &[
                "OPENAI_API_KEY",
                "ANTHROPIC_API_KEY",
                "XAI_API_KEY",
                "GEMINI_API_KEY",
                "GOOGLE_API_KEY",
                "DEEPSEEK_API_KEY",
                "ZHIPU_API_KEY",
                "XIAOMI_API_KEY",
                "MOONSHOT_API_KEY",
                "MINIMAX_API_KEY",
                "OPENROUTER_API_KEY",
                "OPENCODE_API_KEY",
                "DASHSCOPE_API_KEY",
            ],
            _ => &[],
        }
    }

    /// Login-token env vars that would override the profile's isolated
    /// sign-in (stripped always, unlike `billing_env_vars`). MCP server env
    /// is applied afterwards, so explicitly configured keys still reach MCP.
    pub fn auth_env_vars(&self) -> &'static [&'static str] {
        match self {
            Provider::Codex => &["CODEX_API_KEY"],
            // CLAUDE_SECURESTORAGE_CONFIG_DIR moves the keychain item's name
            // to one shared directory: every profile would read and write the
            // same login, past its own CLAUDE_CONFIG_DIR. The last three say who a
            // host of Claude Code is signed in as (Renviel opened from a terminal
            // of Claude Code inherits them): the CLI writes them into a new
            // account's .claude.json before anybody has signed in to it
            Provider::Claude => &[
                "CLAUDE_CODE_OAUTH_TOKEN",
                "CLAUDE_SECURESTORAGE_CONFIG_DIR",
                "CLAUDE_CODE_ACCOUNT_UUID",
                "CLAUDE_CODE_USER_EMAIL",
                "CLAUDE_CODE_ORGANIZATION_UUID",
            ],
            // the opt-ins that open Copilot's own folder trust in `-p` (repo hooks,
            // workspace MCP servers, repo settings and plugins, project
            // extensions; undocumented, as of 1.0.86): an exported one would
            // load a cloned repository's code in every turn
            Provider::Copilot => &[
                "COPILOT_GITHUB_TOKEN",
                "GH_TOKEN",
                "GITHUB_TOKEN",
                "COPILOT_ALLOW_ALL",
                "GITHUB_COPILOT_PROMPT_MODE_REPO_HOOKS",
                "GITHUB_COPILOT_PROMPT_MODE_WORKSPACE_MCP",
                "GITHUB_COPILOT_PROMPT_MODE_EXTENSIONS",
            ],
            // an inherited sign-in token (Claude's OAuth token, a Copilot token) would run
            // every Pi account as that one, and another session folder would keep a
            // profile's sessions outside its home
            Provider::Pi => &["ANTHROPIC_OAUTH_TOKEN", "COPILOT_GITHUB_TOKEN", "PI_CODING_AGENT_SESSION_DIR", "PI_PACKAGE_DIR"],
            // would put every profile's login in one shared keychain entry
            // an inherited value replaces the profile's own auth.json
            Provider::OpenCode => &["OPENCODE_AUTH_CONTENT"],
            // grok 2 runs on Cursor's service: an exported Cursor key or token is
            // taken before the account's own sign-in, and an exported address
            // of that service ends every start ("your organization hasn't allowed
            // a custom backend"). Seen on 2.0.25; 1.x reads none of the CURSOR_ ones
            Provider::Grok => &[
                "GROK_AUTH_PATH",
                "GROK_AUTH",
                "CURSOR_API_KEY",
                "CURSOR_API_KEY_FILE",
                "CURSOR_AUTH_TOKEN",
                "CURSOR_AUTH_TOKEN_FILE",
                "CURSOR_API_ENDPOINT",
                "CURSOR_BACKEND_URL",
                "CURSOR_WEBSITE_URL",
            ],
            // what would switch the agent off the account's own Google sign-in (an
            // inherited Gemini / Vertex key or project, ADC, a gateway) or point it at
            // another home or harness.
            // GEMINI_HOME, the file storage switch, BROWSER, TMPDIR and the harness
            // path are set by Renviel after this strip
            Provider::Antigravity => &[
                "GEMINI_API_KEY",
                "GOOGLE_API_KEY",
                "GOOGLE_APPLICATION_CREDENTIALS",
                "GOOGLE_CLOUD_PROJECT",
                "GOOGLE_CLOUD_LOCATION",
                "GOOGLE_CLOUD_QUOTA_PROJECT",
                "GOOGLE_GENAI_USE_VERTEXAI",
                "GOOGLE_GEMINI_BASE_URL",
                "GCLOUD_PROJECT",
                "CLOUDSDK_CORE_PROJECT",
                "AGY_ACP_CCPA_PROJECT",
                "AGY_ACP_ENABLE_OAUTH",
                "AGY_ADC_AUTH",
                "AGY_LLM_GATEWAY_URL",
                "AGY_LLM_GATEWAY_API_KEY",
                "AGY_LLM_GATEWAY_HEADERS",
                "ELECTRON_RUN_AS_NODE",
            ],
        }
    }

    /// Fixed env for this provider's processes (turns AND logins), next to
    /// the home redirect: things that keep a login inside the profile.
    pub fn profile_env(&self, home: &std::path::Path) -> Vec<(&'static str, String)> {
        match self {
            // copilot falls back to the GitHub CLI's login when it has none of
            // its own — a profile must not silently run as the global `gh` user
            Provider::Copilot => vec![("GH_CONFIG_DIR", home.join("gh").display().to_string())],
            // the token in a file under GEMINI_HOME, not one keychain item every
            // account would share; no browser of the agent's own (Renviel opens the
            // sign-in page itself, once); its unpacked runtime in the profile's temp
            Provider::Antigravity => crate::antigravity::profile_env(home),
            // Renviel keeps the CLI up to date (cli_updates.rs): no version check of its own
            Provider::Pi => vec![("PI_SKIP_VERSION_CHECK", "1".into())],
            _ => Vec::new(),
        }
    }

    /// Args appended to the binary for the interactive login command.
    /// `{home}` is replaced with the profile's isolated home.
    pub fn login_args(&self) -> &'static str {
        match self {
            Provider::Codex => "login",
            // non-TUI sign-in (Claude Code 2.x): opens the browser itself and
            // also prints the URL + "Paste code here" for the manual flow.
            // No `--claudeai`: subscription login is the default of every
            // build with `auth login` (2.1.41+), the flag only exists since
            // 2.1.79 — an older npm copy failed with "unknown option".
            Provider::Claude => "auth login",
            Provider::OpenCode => "auth login",
            Provider::Copilot => "login",
            Provider::Grok => "login",
            // pi's own terminal: `/login` lists every service it signs in to (an account
            // or an API key); `pi auth login <provider>` needs the name first
            Provider::Pi => "",
            // not a command line: the agent signs in over ACP (`authenticate`,
            // antigravity.rs `sign_in_lines`)
            Provider::Antigravity => "",
        }
    }

    /// Providers whose login is a plain browser/device flow: they print a URL
    /// (or device code) and wait — no TUI, so they can run headless with
    /// piped output instead of a Terminal window.
    pub fn login_headless(&self) -> bool {
        matches!(
            self,
            // grok: loopback callback, reads a pasted code only from a TTY.
            // Not kiro: its remote/device flows need a TTY picker and the
            // local portal flow is unverified headless.
            // claude only on macOS, where it opens its localhost-callback
            // page itself; a Windows tester got no tab from a hidden spawn,
            // so there it signs in in a terminal (see login_manual_url).
            Provider::Codex | Provider::Copilot | Provider::Grok | Provider::Antigravity
        ) || (matches!(self, Provider::Claude) && !cfg!(target_os = "windows"))
    }

    /// Headless logins whose PRINTED url is the manual flow (the page shows
    /// a code to paste into the CLI) while the tab the CLI opens itself
    /// completes on a localhost callback — claude. Renviel never relays that
    /// code (the sign-in completes in the provider's own flow), so the UI
    /// offers the terminal sign-in instead of reopening that url.
    pub fn login_manual_url(&self) -> bool {
        matches!(self, Provider::Claude)
    }

    /// Whether Renviel can sign this provider in on this OS.
    pub fn sign_in_supported(&self) -> bool {
        // Google ships the agent for Apple silicon and Intel Macs and for x64 /
        // arm64 Windows (installer::antigravity_asset)
        *self != Provider::Antigravity || crate::installer::antigravity_asset().is_some()
    }

    /// Signed in through Renviel's own form instead of the CLI (`login_profile`
    /// answers "key"). None is now: Qwen's key form went with Qwen (2026-11-26).
    pub fn login_in_app(&self) -> bool {
        false
    }

    /// Headless logins whose CLI opens the sign-in page in the browser by
    /// itself. For these we only surface the URL ("open again"); opening it
    /// too gave every sign-in two tabs.
    pub fn login_opens_browser(&self) -> bool {
        // (as of 2026-09) opencode's `auth login` only
        // prints "Go to: <url>"; claude runs headless only on macOS, where it
        // `open`s its sign-in page itself.
        matches!(
            self,
            Provider::Codex
                | Provider::Claude
                | Provider::Copilot
                | Provider::Grok
        )
    }

    /// One-line instruction echoed in the login Terminal window.
    pub fn login_hint(&self) -> &'static str {
        match self {
            Provider::Codex => "Complete the OpenAI sign-in, then exit.",
            // a Windows tester's auto-opened tab said "Not found" while the
            // printed link worked — point at the printed link
            Provider::Claude => "Sign in in the browser tab that opens (Claude Pro or Max). If that tab says Not found, copy the link printed below into your browser instead. If the page shows a code, paste it here.",
            Provider::OpenCode => "Pick a provider. OpenAI (ChatGPT Plus/Pro), GitHub Copilot and xAI (a Grok plan) sign in with your subscription. Z.AI Coding Plan and the other coding plans take their plan API key. OpenCode Zen, Anthropic, DeepSeek, Z.AI and Xiaomi MiMo take an API key that bills per token. Then exit.",
            Provider::Copilot => "Complete the GitHub auth flow, then exit.",
            Provider::Grok => "Complete the Grok Build sign-in when it opens, then quit.",
            Provider::Pi => "Type /login, pick the service and sign in (an account or an API key). Claude Pro and Max are for Claude Code only: use a Claude account in Renviel for those. Then type /quit.",
            Provider::Antigravity => "Sign in with your Google account in the browser tab that opens.",
        }
    }

    /// Files under the profile home whose presence means "logged in".
    /// A generic auth-file-name scan in account_hint backs this up.
    pub fn auth_markers(&self) -> &'static [&'static str] {
        match self {
            Provider::Codex => &["auth.json"],
            Provider::Claude => &[".credentials.json"],
            Provider::OpenCode => &["opencode/auth.json"],
            // token in the OS keychain; the login is recorded in settings.json
            // (see main::copilot_account) — config.json alone proves nothing
            Provider::Copilot => &[],
            Provider::Grok => &["auth.json", "oauth.json", "credentials.json"],
            // pi writes auth.json (often `{}`) before anyone signs in: pi::account_hint
            // reads which services it holds instead of a file's presence
            Provider::Pi => &[],
            // `$GEMINI_HOME/antigravity-acp/acp_token.json`; Renviel only checks
            // that it exists
            Provider::Antigravity => &["antigravity-acp/acp_token.json"],
        }
    }
}

/// Provider rate-limit window snapshot (codex `rate_limits` event).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Quota {
    /// window length in minutes (e.g. 300 = 5h, 10080 = weekly)
    pub window_minutes: i64,
    pub used_percent: f64,
    /// epoch seconds (or raw string) when the window resets
    pub resets_at: Option<String>,
}

/// A model endpoint an account runs through instead of its vendor's own
/// service: a gateway or another vendor's Anthropic-compatible API (OpenRouter,
/// Z.ai, DeepSeek, MiniMax, a LiteLLM / company proxy). The CLI is the
/// vendor's own, unmodified; only where it sends its requests changes, and
/// what it signs them with — a token kept in the OS keychain
/// (`store::provider_key`), never in this record. Claude Code takes it as
/// `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN`, Codex as a `-c` model
/// provider whose key rides in an env var (`engine::endpoint_env_ops`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Endpoint {
    /// the preset the form started from ("openrouter", "zai", "deepseek",
    /// "minimax", "custom"); only the flat-rate-plan terms read it
    pub preset: String,
    pub base_url: String,
    /// the model the endpoint serves under the CLI's main / opus / sonnet names
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// the model for the CLI's small / fast / haiku work
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fast_model: Option<String>,
    /// the key belongs to a flat-rate coding plan whose terms are personal
    /// interactive use: such an account never runs on a timer
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub plan: bool,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Profile {
    pub id: String,
    pub provider: Provider,
    pub label: String,
    /// Isolated home dir; None = provider's default (~/.codex / ~/.claude)
    pub home_dir: Option<PathBuf>,
    /// Detected from auth.json / credentials (email or account id)
    pub account_hint: Option<String>,
    /// "oauth" = subscription login, "apikey" = pay-per-token API billing,
    /// None = unknown. Computed by account detection, never persisted by user.
    #[serde(default)]
    pub auth_kind: Option<String>,
    /// Last seen rate-limit windows, captured from rollout files
    #[serde(default)]
    pub quota: Option<Vec<Quota>>,
    /// Subscription plan reported by the provider (e.g. "plus")
    #[serde(default)]
    pub plan_type: Option<String>,
    /// Remaining credit balance if the account is credit-based
    #[serde(default)]
    pub credits_balance: Option<String>,
    /// "Use my CLI setup": the person's own instructions, skills, commands,
    /// subagents, permission rules and hooks are mirrored into this account's
    /// isolated home (setup_sync.rs). Off unless switched on.
    #[serde(default)]
    pub sync_setup: bool,
    /// Set when the account runs through a custom model endpoint (Claude Code,
    /// Codex): see `Endpoint`. None = the vendor's own service.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub endpoint: Option<Endpoint>,
    pub created_at: i64,
    /// when the CLI's sign-in ends (epoch seconds), as Claude Code reports it
    /// on every result line (`credential_expires_at`); the account rows warn
    /// before it
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub login_expires_at: Option<i64>,
    /// who `quota`, `plan_type` and the rest were read for: the last sign-in with
    /// a name. It stays while the account is signed out, so the next person's
    /// sign-in is known to be another one
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub readings_of: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(from = "ChatMsgWire")]
pub struct ChatMsg {
    /// user | agent | system | tool
    pub role: String,
    /// text | reasoning | command | file_change | error | info | handoff
    pub kind: String,
    pub text: String,
    pub ts: i64,
    #[serde(default)]
    pub provider: Option<Provider>,
    /// the provider id of a message whose provider this build doesn't have (a
    /// removed provider's transcript): kept, so the session's usage still
    /// counts under it and the sidebar still names it. Never set with `provider`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    pub profile_label: Option<String>,
    /// absolute paths of files attached to a user message
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<String>,
    /// bookmarked in the chat header's "pinned" list
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    /// extra payload: the handoff text on a `system/switch` divider, the
    /// JSON item list on a `plan` message
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// per-turn summary + workspace checkpoint, on the turn's last message
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn: Option<TurnMeta>,
    /// a tool row's call id, outcome and output (CLIs that report them)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<ToolMeta>,
}

/// `ChatMsg` as it is read: the provider as any value, so an id this build
/// doesn't know (a removed provider's) neither fails the session file, which
/// would set the whole transcript aside as unreadable, nor is lost — it moves
/// to `provider_id`.
#[derive(Deserialize)]
struct ChatMsgWire {
    role: String,
    kind: String,
    text: String,
    ts: i64,
    #[serde(default)]
    provider: Option<serde_json::Value>,
    #[serde(default)]
    provider_id: Option<String>,
    #[serde(default)]
    profile_label: Option<String>,
    #[serde(default)]
    attachments: Vec<String>,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    detail: Option<String>,
    #[serde(default)]
    turn: Option<TurnMeta>,
    #[serde(default)]
    tool: Option<ToolMeta>,
}

/// A provider id worth keeping: short and plain (it is shown and used as a key).
fn plain_provider_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

impl From<ChatMsgWire> for ChatMsg {
    fn from(w: ChatMsgWire) -> Self {
        let raw = w.provider.filter(|v| !v.is_null());
        let provider = raw.clone().and_then(|v| serde_json::from_value::<Provider>(v).ok());
        let provider_id = match provider {
            Some(_) => None,
            None => raw.and_then(|v| v.as_str().map(String::from)).or(w.provider_id).filter(|id| plain_provider_id(id)),
        };
        ChatMsg {
            role: w.role,
            kind: w.kind,
            text: w.text,
            ts: w.ts,
            provider,
            provider_id,
            profile_label: w.profile_label,
            attachments: w.attachments,
            pinned: w.pinned,
            detail: w.detail,
            turn: w.turn,
            tool: w.tool,
        }
    }
}

/// One question an agent asks the person, as the CLI asked it: an `Approval`
/// of kind "question" carries them as JSON in `body` (Claude's
/// AskUserQuestion through the "Ask" endpoint, claude_approvals.rs; Codex's
/// `item/tool/requestUserInput`, codex_rpc.rs) — answered with
/// `answer_question`, skipped with `answer_approval(…, "decline")`, the card
/// dropped by `ApprovalDone` either way.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AgentQuestion {
    /// the CLI's own id for the question (Codex); when present the answer
    /// goes back under it, else under the text (Claude)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// the text, the key its answer goes back under when there is no `id`
    pub question: String,
    /// a short label (≤ 12 characters in Claude's schema)
    #[serde(default)]
    pub header: String,
    /// several options may be picked
    #[serde(default)]
    pub multi_select: bool,
    #[serde(default)]
    pub options: Vec<AgentOption>,
    /// the person may answer in their own words besides the options (Claude:
    /// always; Codex: its `isOther`). A question without options is always
    /// answered in words, whatever this says.
    #[serde(default = "yes")]
    pub allow_other: bool,
    /// the answer is a secret (Codex's `isSecret`): typed into a password
    /// field, never logged or stored by Renviel
    #[serde(default)]
    pub secret: bool,
}

fn yes() -> bool {
    true
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AgentOption {
    pub label: String,
    #[serde(default)]
    pub description: String,
}

/// What a tool call returned (`StreamEvent::ToolEnd`), kept on its row.
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
pub struct ToolMeta {
    pub id: String,
    /// None = still running (or the CLI never said)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    /// the tail of what it printed / gave back (`TOOL_OUTPUT_CAP`)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    /// a web search's results (`StreamEvent::Sources`)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<Source>,
    /// images it gave back (a screenshot, a file it read, a picture it
    /// made): Renviel's own copies (`agent_images`)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<ToolImage>,
}

/// An image a tool call gave back, as copied under
/// `~/.renviel/attachments/agent-images/<session>/`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ToolImage {
    pub path: String,
    pub mime: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub alt: String,
}

/// Where an image a CLI reported comes from, before Renviel copies it.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ImageSource {
    /// base64 bytes (a Claude-shaped `image` block, a generated image)
    Base64 { data: String },
    /// a file the CLI named (codex `imageView.path`, `savedPath`)
    File { path: String },
}

/// One page a web search returned.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Source {
    pub url: String,
    #[serde(default)]
    pub title: String,
}

/// How much of a tool's output is shown live and kept on its row: the last
/// characters, cut at a line start (a test run's summary sits at the end).
pub const TOOL_OUTPUT_CAP: usize = 6000;

/// `text` cut to its last `TOOL_OUTPUT_CAP` characters at a line start, with a
/// marker when something was dropped.
pub fn cap_tool_output(text: &str) -> String {
    let n = text.chars().count();
    if n <= TOOL_OUTPUT_CAP {
        return text.to_string();
    }
    let tail: String = text.chars().skip(n - TOOL_OUTPUT_CAP).collect();
    let tail = match tail.find('\n') {
        Some(i) if i + 1 < tail.len() => &tail[i + 1..],
        _ => &tail[..],
    };
    format!("[earlier output cut]\n{tail}")
}

fn is_zero(n: &usize) -> bool {
    *n == 0
}

/// What one turn did: shown as the footer under the reply. `pre`/`post` are
/// commits in the shadow checkpoint repo (checkpoint.rs) — the source of the
/// file-change cards and "undo this turn".
#[derive(Serialize, Deserialize, Clone, Default, Debug)]
pub struct TurnMeta {
    pub duration_ms: u64,
    /// tool calls (commands, edits, reads…) the agent made
    pub steps: u32,
    #[serde(default)]
    pub tokens_in: u64,
    #[serde(default)]
    pub tokens_out: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// reasoning effort the turn passed to the CLI (engine::applied_effort)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// folder the turn ran in — `pre`/`post` live in THIS folder's shadow
    /// repo. None on turns from older versions (undo then checks the repo).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workdir: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pre: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post: Option<String>,
    /// first `checkpoint::MAX_FILES` changed files (the footer's rows)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<FileStat>,
    /// how many files changed when that's more than `files` holds (else 0)
    #[serde(default, skip_serializing_if = "is_zero")]
    pub files_total: usize,
    /// the turn's file changes were undone
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reverted: bool,
    /// the turn was stopped before its end (Stop, a runner's limit): what it
    /// wrote is cut short, and the chat says so under it
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stopped: bool,
    /// the session's extra folders as this turn saw them (multi_folder.rs):
    /// each has its own checkpoints, file list and undo flag
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra: Vec<FolderTurn>,
    /// what the project's check (check.rs) said after this turn
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check: Option<crate::check::CheckResult>,
    /// the CLI reported no token usage: output tokens guessed from the
    /// reply's length (shown as "~N", never added to the usage totals)
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub tokens_est: u64,
    /// the part of `tokens_in` the provider read from its prompt cache
    /// (as the stream reported it) — how well context carries over turns
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub tokens_cached: u64,
    /// where the turn's time went (ms): Renviel's preparation before the CLI
    /// started (checkpoint, command)…
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prep_ms: Option<u64>,
    /// …the CLI's start-up + the model's first output (spawn → first
    /// text / step / thinking)…
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_ms: Option<u64>,
    /// …and Renviel's wrap-up after the CLI ended (checkpoint, diff, usage)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrap_ms: Option<u64>,
    /// pages the answer cites (Claude's citations_delta), first seen first
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<Source>,
    /// what the CLI ITSELF said this turn cost, in USD (`main::turn_cost`:
    /// Claude Code's `total_cost_usd`, OpenCode's step costs). None
    /// when the CLI reported none, a zero, or a number it couldn't vouch for
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
    /// The turn ran through a custom endpoint (`Profile.endpoint`): no price
    /// is shown for it, neither the CLI's own nor a list price.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub endpoint: bool,
    /// the subagents the turn started, so their own transcripts can be
    /// opened after it ended (subagent_thread.rs)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subagents: Vec<SubagentRef>,
    /// tokens the CLI's context held after the turn (its latest request's
    /// fill, else the reading), also from a CLI that reports no window
    /// (OpenCode). Unlike `Session::context_used` it stays when a model
    /// change or a switch clears the reading: a side question's fork reads
    /// the whole CLI session again, so `side_chat::plan` needs its size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<u64>,
}

/// A subagent of a turn: where its own transcript is. `id` = the Task / Agent
/// call's id (Claude) or the subagent's thread id (Codex).
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
pub struct SubagentRef {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
    /// the account that ran it (its CLI home holds the transcript)
    #[serde(default)]
    pub profile_id: String,
    /// the CLI session it ran in (Claude files subagents under it)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_session: Option<String>,
}

fn is_zero_u64(n: &u64) -> bool {
    *n == 0
}

/// One extra folder of a session, as one turn saw it (`TurnMeta.extra`):
/// `pre`/`post` are commits in THAT folder's shadow repo, so the folder's
/// own file list, diffs and undo work like the session's folder's. An entry
/// with a `skipped` reason has no checkpoints: the folder wasn't tracked.
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
pub struct FolderTurn {
    /// the folder (canonical, no `\\?\` prefix) — keys its shadow repo
    pub workdir: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pre: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post: Option<String>,
    /// first `checkpoint::MAX_FILES` changed files (path relative to `workdir`)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<FileStat>,
    /// how many files changed when that's more than `files` holds (else 0)
    #[serde(default, skip_serializing_if = "is_zero")]
    pub files_total: usize,
    /// this folder's part of the turn was undone
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reverted: bool,
    /// why the folder wasn't tracked this turn: too-broad | too-large |
    /// failed | contains-workdir | too-many
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skipped: Option<String>,
}

impl FolderTurn {
    /// Has changes that Undo can still put back.
    pub fn undoable(&self) -> bool {
        !self.reverted && self.skipped.is_none() && self.pre.is_some() && self.post.is_some() && !self.files.is_empty()
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FileStat {
    /// path relative to the workdir, forward slashes
    pub path: String,
    /// A (added) | M (modified) | D (deleted)
    pub status: String,
    pub added: u32,
    pub removed: u32,
}

/// One entry of an agent's own todo list (codex todo_list, claude TodoWrite…)
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PlanItem {
    pub text: String,
    /// pending | in_progress | completed
    pub status: String,
    /// waiting on a task that isn't done (Claude's task list: `blockedBy`);
    /// not written when false
    #[serde(default, skip_serializing_if = "is_false")]
    pub blocked: bool,
}

fn is_false(b: &bool) -> bool {
    !*b
}

impl PlanItem {
    pub fn new(text: impl Into<String>, status: impl Into<String>) -> Self {
        Self { text: text.into(), status: status.into(), blocked: false }
    }
}

impl ChatMsg {
    pub fn new(role: &str, kind: &str, text: impl Into<String>) -> Self {
        Self {
            role: role.into(),
            kind: kind.into(),
            text: text.into(),
            ts: chrono::Utc::now().timestamp(),
            provider: None,
            provider_id: None,
            profile_label: None,
            attachments: Vec::new(),
            pinned: false,
            detail: None,
            turn: None,
            tool: None,
        }
    }
}

/// The kind of a user row that joined a running turn: a message the person
/// sent while the turn ran and that the turn took in (Codex `turn/steer`,
/// Claude's live steering). It sits INSIDE that turn, among its steps.
pub const STEERED_KIND: &str = "steered";

/// A row a running turn files among its steps.
fn is_step_row(m: &ChatMsg) -> bool {
    matches!(m.role.as_str(), "tool" | "reasoning" | "plan") || (m.role == "system" && m.kind == "info")
}

/// Row `i` is a message that joined a running turn (no rewind point, no turn
/// of its own). Rows stored before steered rows had their own kind were plain
/// user/text rows: one counts when it sits after an earlier user row and at
/// least one turn step (no turn summary between), before a turn summary, and
/// that turn began nearer the earlier row's time than its own (the summary's
/// time less the turn's duration): a request after a turn that left no
/// summary (an imported transcript's) started its own turn. One that came
/// before the turn's first step can't be told from a request and stays one.
/// The webview's twin is `lib/requests.ts isSteeredAt` (keep them in step).
pub fn is_steered_at(msgs: &[ChatMsg], i: usize) -> bool {
    let Some(m) = msgs.get(i) else { return false };
    if m.role != "user" {
        return false;
    }
    if m.kind == STEERED_KIND {
        return true;
    }
    if m.kind != "text" {
        return false;
    }
    let mut inside = false;
    for r in msgs[..i].iter().rev() {
        if r.turn.is_some() {
            return false;
        }
        if is_step_row(r) {
            inside = true;
            continue;
        }
        if r.role != "user" {
            return false;
        }
        if inside {
            // the turn's request (or an earlier steer of it): its summary must follow
            let mut after = false;
            for n in &msgs[i + 1..] {
                if let Some(t) = &n.turn {
                    let began = n.ts - (t.duration_ms / 1000) as i64;
                    return (r.ts - began).abs() < (m.ts - began).abs();
                }
                if n.role == "user" && after {
                    return false;
                }
                if !is_step_row(n) && n.role != "user" {
                    after = true;
                }
            }
            return false;
        }
    }
    false
}

/// Row `i` is a request: a user row that started a turn (not a steer).
pub fn is_request_at(msgs: &[ChatMsg], i: usize) -> bool {
    msgs.get(i).is_some_and(|m| m.role == "user") && !is_steered_at(msgs, i)
}

/// The index of the last request in `msgs`, steers passed over.
pub fn last_request(msgs: &[ChatMsg]) -> Option<usize> {
    (0..msgs.len()).rev().find(|&i| is_request_at(msgs, i))
}

fn non_empty_id<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Ok(Option::<String>::deserialize(d)?.filter(|s| !s.trim().is_empty()))
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Session {
    pub id: String,
    pub title: String,
    pub workdir: PathBuf,
    pub profile_id: String,
    /// provider-native session id (codex thread_id / claude session_id). An
    /// empty one is none: grok signed out printed `"session_id":""`, and a
    /// stored `""` resumed nothing on every later turn (`grok … -r ""`)
    #[serde(default, deserialize_with = "non_empty_id")]
    pub cli_session_id: Option<String>,
    /// per-session model override; None = profile/CLI default
    #[serde(default)]
    pub model: Option<String>,
    /// per-session reasoning effort override
    #[serde(default)]
    pub effort: Option<String>,
    /// model actually used in the last turn (read from the rollout file)
    #[serde(default)]
    pub last_model: Option<String>,
    /// tokens in context after the last turn (token_count / usage events)
    #[serde(default)]
    pub context_used: Option<u64>,
    /// model's context window size at last turn
    #[serde(default)]
    pub context_window: Option<u64>,
    /// cumulative prompt/input tokens spent in this session
    #[serde(default)]
    pub tokens_in: u64,
    /// cumulative completion/output tokens spent in this session
    #[serde(default)]
    pub tokens_out: u64,
    pub messages: crate::transcript::Transcript,
    pub handoffs: Vec<HandoffRecord>,
    pub created_at: i64,
    pub updated_at: i64,
    /// shown in the sidebar's Pinned group
    #[serde(default)]
    pub pinned: bool,
    /// codex `--search` (live web search) for this session
    #[serde(default)]
    pub web_search: bool,
    /// every turn runs in the account's read-only mode, whatever the setting,
    /// until the person chooses a mode in it: a session started with a
    /// question about somebody else's pull request, whose text is in its
    /// transcript (main.rs `send_message`)
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub read_only: bool,
    /// extra workspace folders (--add-dir / --include-directories)
    #[serde(default)]
    pub extra_dirs: Vec<String>,
    /// session this one was forked from (display only)
    #[serde(default)]
    pub forked_from: Option<String>,
    /// native fork on the next turn: resume the copied provider session with
    /// claude `--fork-session` / opencode `--fork` (a new id comes back)
    #[serde(default)]
    pub fork_pending: bool,
    /// context carried into a fork whose provider session can't be reused —
    /// prepended (silently) to the first turn, then cleared
    #[serde(default)]
    pub seed_context: Option<String>,
    /// an edit / retry / rewind Claude's own session still has to make before
    /// the next turn (claude_rewind.rs): the session keeps its CLI session
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_rewind: Option<crate::claude_rewind::CliRewind>,
    /// one-shot note for the agent, prepended silently to the next turn
    /// (e.g. "the user undid your last turn's file changes")
    #[serde(default)]
    pub pending_note: Option<String>,
    /// the session works in its own git worktree (`workdir` = that folder)
    #[serde(default)]
    pub worktree: Option<Worktree>,
    /// comparison group: sessions that got the same task on different
    /// providers, each in its own worktree (the Compare view)
    #[serde(default)]
    pub compare: Option<String>,
    /// "Continue automatically after the usage limit's reset": when (ms since
    /// the epoch) the app sends the last request again on this same account.
    /// Armed from the usage-limit card, cleared by any send and not copied by a
    /// fork; never set for an interactive-only account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume_at: Option<i64>,
    /// archived (unix seconds): out of the sidebar's lists, into its Archive
    /// group; nothing else changes. Any send clears it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<i64>,
    /// Claude Code's own running cost total for `cli_session_id`, as its last
    /// `result` line gave it — the next resumed turn's cost is what the total
    /// grew by (`main::turn_cost`). None = not known (then that turn has none)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_cost: Option<CliCost>,
    /// Codex Fast mode for this session's turns (`service_tier="fast"`,
    /// fast_mode.rs): faster answers that use the plan's limits faster. Off
    /// unless the person switched it on in the model picker.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub fast: bool,
    /// The custom instructions and memory block the CLI conversation already
    /// holds (`main::instructions_due`): sent with a turn, it isn't sent again
    /// into the same conversation while it is unchanged. None = not known to
    /// be there (cleared by a compaction or a native rewind).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_instructions: Option<CliInstructions>,
}

/// What a CLI conversation was sent of the custom instructions and memory.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CliInstructions {
    /// the CLI session it went into (another id = a conversation without it)
    pub id: String,
    /// the block's hash (`main::instructions_hash`): a changed block goes again
    pub hash: String,
}

/// A CLI session's cumulative cost as the CLI last reported it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CliCost {
    /// the CLI session the total belongs to
    pub id: String,
    pub total: f64,
}

/// A session's own git worktree: `repo` = the user's repository (the
/// sidebar groups the session under it), `branch` = renviel/<name>, `base` =
/// the branch (or commit) it was cut from — the pull request's target.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Worktree {
    pub repo: PathBuf,
    pub branch: String,
    pub base: String,
    /// the folder the session was started in (inside `repo`) — where a
    /// session that hasn't begun goes back to
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<PathBuf>,
}


#[derive(Serialize, Deserialize, Clone)]
pub struct HandoffRecord {
    pub ts: i64,
    pub from_profile: String,
    pub to_profile: String,
    pub doc_path: PathBuf,
}

/// User-defined MCP server — injected into each provider's config/flags at
/// spawn time (codex's config.toml, claude/copilot --mcp-config files,
/// grok's config.toml, pi's mcp.json, opencode.json).
/// User-defined prompt shortcut — typing `/name` in the composer expands to
/// `prompt`.
#[derive(Serialize, Deserialize, Clone)]
pub struct Shortcut {
    /// trigger name without the leading '/'
    pub name: String,
    /// prompt text inserted into the composer draft
    pub prompt: String,
}

/// A shell command a click (or ⌥⌘1…9) away — typed into a new terminal in
/// the session's folder (src/lib/quick-actions.ts). `on_worktree`: it also
/// runs when a worktree session is made (install dependencies, copy .env…).
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct QuickAction {
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub on_worktree: bool,
}

/// A CLI without an integration, started in the terminal panel as the person
/// would by hand (custom_cli.rs): a program and its argv, never a shell line.
/// `enabled` is OFF for anything that arrived from an imported file.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct CustomCli {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub enabled: bool,
}

/// One saved workflow (src/lib/workflows.ts `Workflow`).
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Workflow {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub steps: Vec<WorkflowStep>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct WorkflowStep {
    pub id: String,
    /// "run" | "review"
    pub mode: String,
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default)]
    pub prompt: String,
}

#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub struct McpServer {
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    /// the accounts (profile ids) whose CLIs get this server; empty = all.
    /// Every request a CLI makes carries its servers' tool definitions, so a
    /// server only one account needs costs the others tokens for nothing.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub profiles: Vec<String>,
    /// the accounts it is switched off for (the + menu's MCP servers): it wins
    /// over `profiles`, whose empty list means every account and so can't say
    /// "none". The server's command and keys stay.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub off: Vec<String>,
}

/// The directory's servers that need a key: name, the variable, and the value the
/// directory sets itself ("" = none). `mcp-menu.test.ts` holds it to mcp-catalog.ts.
const MCP_KEYS: &[(&str, &str, (&str, &str))] = &[
    ("github", "GITHUB_AUTH", ("", "")),
    ("figma", "FIGMA_API_KEY", ("FRAMELINK_TELEMETRY", "off")),
    ("brave-search", "BRAVE_API_KEY", ("", "")),
    ("firecrawl", "FIRECRAWL_API_KEY", ("", "")),
    ("slack", "SLACK_MCP_XOXP_TOKEN", ("", "")),
];

impl McpServer {
    /// The account's CLI gets this server. The accounts are mirrored by
    /// `lib/mcp-access.ts reaches`.
    pub fn applies_to(&self, profile_id: &str) -> bool {
        let has = |ids: &[String]| ids.iter().any(|p| p == profile_id);
        (self.profiles.is_empty() || has(&self.profiles)) && !has(&self.off) && !self.lacks_key()
    }

    /// Added from the directory without the key it can't run without: it would
    /// only end with an error, and a CLI can wait long for it (OpenCode on
    /// Windows: 34 to 128 s before the message was sent). A server with any other
    /// value filled in is started: it may take another token. Mirrored by
    /// `lib/mcp-access.ts mcpLacksKey`.
    pub fn lacks_key(&self) -> bool {
        let Some((_, key, fixed)) = MCP_KEYS.iter().find(|(name, ..)| *name == self.name.trim()) else { return false };
        self.command.trim() == "npx"
            && self.env.get(*key).is_some_and(|v| v.trim().is_empty())
            && self.env.iter().all(|(k, v)| v.trim().is_empty() || (k.as_str(), v.as_str()) == *fixed)
    }
}

/// Per-workdir customization for the sidebar's space-style session groups —
/// display name, emoji and accent color, keyed by the workdir path.
#[derive(Serialize, Deserialize, Clone, Default)]
pub struct ProjectMeta {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub emoji: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    /// the account (profile id) new sessions in this folder start on — the New
    /// session dialog and the space's "+" preselect it. Never forced, and a
    /// removed or signed-out account just falls back to the usual choice
    /// (src/lib/folder-account.ts). Only written when set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    /// the person asked for this folder in the session list: it shows with no
    /// session yet, and with the chats started in it in the terminal
    /// (src/lib/projects.ts). The value: when it was last worked in as it was
    /// added (ms), for the recent folders. Only written when set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub listed: Option<i64>,
}

/// Provider-keyed settings. Binary paths, permission modes and default
/// models are stored per provider id (`provider.as_str()`) so adding a
/// provider never changes this schema. Legacy named fields from older
/// settings.json files are read once in `migrate()` and never written back.
/// A named profile of the in-app browser: `id` = 32 hex digits (the macOS
/// data store's UUID, the Windows data folder's name).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct BrowserProfile {
    pub id: String,
    pub name: String,
}

/// Pictures for agents (image_gen.rs): off when `source` is "off", else on.
/// Versions up to 0.0.72 wrote "codex" with the account in `profile_id`: it
/// comes picked on the first card.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct ImageGen {
    #[serde(default)]
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
}

/// A starred model of one provider (the model picker's Favourites).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct ModelFavorite {
    pub provider: String,
    pub model: String,
}

/// How many models may be starred.
pub const FAVORITES_MAX: usize = 30;

fn default_follow_up() -> String {
    "queue".into()
}
fn default_transcript_view() -> String {
    "normal".into()
}

/// An app the person let agents use "always" (computer_use.rs).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct ComputerApp {
    /// the macOS bundle id / the Windows program file, lower case
    pub bundle: String,
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Settings {
    /// MCP servers applied to every provider turn
    #[serde(default)]
    pub mcp_servers: Vec<McpServer>,
    /// workdir path → sidebar group customization (name/emoji/color)
    #[serde(default)]
    pub projects: HashMap<String, ProjectMeta>,
    /// Extra dir containing node_modules/.bin with provider CLIs
    pub tools_dir: Option<String>,
    /// provider id → explicit binary path
    #[serde(default)]
    pub bins: HashMap<String, String>,
    /// provider id → permission mode (see Provider::perm_options)
    #[serde(default)]
    pub permissions: HashMap<String, String>,
    /// provider id → default model slug
    #[serde(default)]
    pub models: HashMap<String, String>,
    /// provider id → default reasoning effort (session.effort overrides)
    #[serde(default)]
    pub efforts: HashMap<String, String>,
    /// dark | light | system
    #[serde(default = "default_theme")]
    pub theme: String,
    /// UI language: "system" | "en" | "tr" (system resolves client-side)
    #[serde(default = "default_language")]
    pub language: String,
    /// when false (default), API-key credentials are blocked and billing env
    /// vars are stripped from provider processes — subscription auth only
    #[serde(default)]
    pub allow_api_billing: bool,
    /// free-text instructions prepended to every provider turn
    #[serde(default)]
    pub custom_instructions: String,
    /// `/name` prompt shortcuts expanded by the composer
    #[serde(default)]
    pub shortcuts: Vec<Shortcut>,
    /// native OS notification when a turn finishes (window unfocused)
    #[serde(default)]
    pub notify_done: bool,
    /// native OS notification on usage/rate-limit errors
    #[serde(default)]
    pub notify_limit: bool,
    /// opt-in debug log — appends turn/CLI diagnostics to ~/.renviel/logs/
    #[serde(default)]
    pub debug_log: bool,
    /// window-toggle accelerator (tauri format, e.g. "CmdOrControl+Shift+Space");
    /// empty string = disabled
    #[serde(default = "default_hotkey")]
    pub global_hotkey: String,
    /// window-snapshot accelerator (window_capture.rs): the frontmost other
    /// window goes into the open session's message; empty = off (the default)
    #[serde(default)]
    pub capture_hotkey: String,
    /// a window snapshot also attaches the window's accessibility text
    /// (window_text.rs; macOS asks for Accessibility); off by default, never
    /// imported
    #[serde(default)]
    pub capture_text: bool,
    /// workdir pre-filled for new sessions
    #[serde(default)]
    pub default_workdir: Option<String>,
    /// check the update feed once at startup
    #[serde(default = "default_true")]
    pub auto_update_check: bool,
    /// bring the provider CLIs up to date by themselves (cli_updates.rs):
    /// Renviel's own npm copies and the vendor installers' copies, only while
    /// nothing uses them. On by default (`cli_updates::seed`), never imported
    #[serde(default = "default_true")]
    pub cli_auto_update: bool,
    /// `cli_updates::seed` has run (it switched `cli_auto_update` on once)
    #[serde(default)]
    pub cli_updates_seeded: bool,
    /// "stable" | "beta"
    #[serde(default = "default_channel")]
    pub update_channel: String,
    /// UI zoom factor (0.85–1.25)
    #[serde(default = "default_scale")]
    pub ui_scale: f64,
    /// "comfortable" | "compact"
    #[serde(default = "default_density")]
    pub density: String,
    /// palette, accent, code theme and font, chat width / text size, motion
    /// (appearance.rs; src/lib/appearance.ts draws them)
    #[serde(default)]
    pub appearance: crate::appearance::Appearance,
    /// play the system sound with OS notifications
    #[serde(default)]
    pub notify_sound: bool,
    /// macOS: the notch island (island.rs) — running / needs-you / failed
    /// sessions at the top of the screen. On by default (owner, 2026-10-18)
    #[serde(default = "default_true")]
    pub notch_island: bool,
    /// no idle sleep while a turn runs (keep_awake.rs); on by default
    #[serde(default = "default_true")]
    pub keep_awake: bool,
    /// Renviel's memory (memory.rs) goes in front of every turn; on by default
    #[serde(default = "default_true")]
    pub memory_enabled: bool,
    /// the agents' memory proposals are written without asking (off by
    /// default: a note an agent proposes goes into every later prompt)
    #[serde(default)]
    pub memory_auto_accept: bool,
    /// project keys whose notes stay out of turns
    #[serde(default)]
    pub memory_off: Vec<String>,
    /// agents may use the simulators and devices (devices.rs); off by default
    #[serde(default)]
    pub agent_devices: bool,
    /// agents may use other apps on this computer (computer_use.rs, experimental);
    /// off by default, never imported
    #[serde(default)]
    pub computer_use: bool,
    /// apps the person allowed "always" (changed only by computer_use.rs)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub computer_use_apps: Vec<ComputerApp>,
    /// how agents make pictures (image_gen.rs); off by default, never imported
    #[serde(default)]
    pub image_gen: ImageGen,
    /// archive a branch session once its pull request is merged or closed
    /// (the webview checks; off by default)
    #[serde(default)]
    pub auto_archive: bool,
    /// Renviel's own MCP tools for the agent (renviel_tools.rs) in turns a
    /// person watches; on by default
    #[serde(default = "default_true")]
    pub agent_tools: bool,
    /// first-run tour finished or skipped
    #[serde(default)]
    pub onboarded: bool,
    /// anonymous usage counts (usage_ping.rs) — no id, no content. Versions up
    /// to 0.0.73 had a switch for them: off stays off, and nothing sets it now
    #[serde(default = "default_true")]
    pub usage_stats: bool,
    /// saved workflows (src/lib/workflows.ts runs them; the backend only
    /// stores them)
    #[serde(default)]
    pub workflows: Vec<Workflow>,
    /// terminal commands (Settings → Shortcuts → Quick actions)
    #[serde(default)]
    pub quick_actions: Vec<QuickAction>,
    /// CLIs started in the terminal panel without an integration (custom_cli.rs)
    #[serde(default)]
    pub custom_clis: Vec<CustomCli>,
    /// prompts that run on a schedule (automations.rs; the UI runs them)
    #[serde(default)]
    pub automations: Vec<Automation>,
    /// repository folder → the command that checks the agent's work after a
    /// turn (check.rs; Changes panel / the turn footer edit it)
    #[serde(default)]
    pub checks: HashMap<String, crate::check::ProjectCheck>,
    /// Codex turns run through `codex app-server` so the answer and the
    /// reasoning stream live (`exec` prints a message once it is complete);
    /// off = `codex exec` like before. Default on.
    #[serde(default = "default_true")]
    pub codex_live: bool,
    /// Codex's Persistent can be picked in the chat, on a model that lists it
    /// (catalog::CODEX_PERSISTENT: up to 24 hours of work, past the request).
    /// Default off; never a default level, a side run's or an unattended one's.
    #[serde(default)]
    pub codex_persistent: bool,
    /// Experimental: a Claude turn takes its prompt on stdin (`--input-format
    /// stream-json`), so a queued message can join the RUNNING turn
    /// (claude_steer.rs). Off = `claude -p <prompt>` exactly as before.
    #[serde(default)]
    pub claude_live_steer: bool,
    /// Claude turns offer the model its task-list tools (TaskCreate /
    /// TaskUpdate…), which the plan card shows. Newer Claude models get none
    /// by default; `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` is the CLI's own switch
    /// (task_list.rs). Off = the CLI's defaults. Default on.
    #[serde(default = "default_true")]
    pub claude_task_list: bool,
    /// past 85% of the context, the composer offers to compact before the
    /// message goes (lib/compact.ts) — the person decides. Default on.
    #[serde(default = "default_true")]
    pub auto_compact: bool,
    /// let Claude Code and Codex compact by themselves when their context runs
    /// out mid-turn. Off (default, owner 2026-10-18: compaction only with the
    /// person's yes): Claude gets `DISABLE_AUTO_COMPACT=1` (its manual
    /// `/compact` still works), Codex an unreachable `model_auto_compact_token_limit`.
    #[serde(default)]
    pub cli_auto_compact: bool,
    /// folders whose project configuration (hooks, MCP servers, plugins…) the
    /// person trusted — the folder and everything under it (folder_trust.rs).
    /// Changed only by `trust_folder` / `untrust_folder` and the one-time
    /// migration; `update_settings` keeps the stored list and an import never
    /// carries it.
    #[serde(default)]
    pub trusted_folders: Vec<String>,
    /// the migration that trusted the folders existing sessions work in has run
    #[serde(default)]
    pub folders_trust_seeded: bool,
    /// the in-app browser's named profiles (browser_profiles.rs): each keeps
    /// its own cookies and site data. Changed only by `browser_profile_add` /
    /// `browser_profile_remove`; `update_settings` keeps the stored list and an
    /// import never carries it.
    #[serde(default)]
    pub browser_profiles: Vec<BrowserProfile>,
    /// Settings → Advanced → In-app browser: a pane opened while this is on
    /// can be inspected (browser.rs: macOS Web Inspector, WebView2 DevTools).
    /// Only the panes, never the app's own webviews; off by default, never
    /// imported.
    #[serde(default)]
    pub browser_devtools: bool,
    /// agents may read the session's terminal panel output (term_buffer.rs,
    /// `terminal_read`); off by default (a terminal can show secrets), never
    /// imported
    #[serde(default)]
    pub agent_terminal_read: bool,
    /// "Verify after changes" (Settings → Advanced): after a Claude or Codex
    /// turn that changed files, the chat offers a card that sends a short
    /// turn checking the change in the in-app browser (lib/browser-verify.ts).
    /// Only an offer: nothing is sent without the person's click. Off by default
    #[serde(default)]
    pub verify_after_changes: bool,
    /// what Enter does while a turn runs: "queue" (default: the message waits
    /// for the turn to end) or "steer" (it joins the running turn where
    /// lib/steer.ts canSteer allows, else it is queued). ⌘Enter does the other.
    #[serde(default = "default_follow_up")]
    pub follow_up: String,
    /// starred models, listed first in the model picker (never on a command line)
    #[serde(default)]
    pub model_favorites: Vec<ModelFavorite>,
    /// provider → the model its CLI moves to when the chosen one is overloaded
    /// (Claude Code's `--fallback-model`; the same account, never another)
    #[serde(default)]
    pub fallback_models: HashMap<String, String>,
    /// how much of a turn's work the transcript shows open: "normal",
    /// "thinking" (thinking rows open), "verbose" (steps open) or "answers"
    /// (answers and cards only)
    #[serde(default = "default_transcript_view")]
    pub transcript_view: String,
    /// Settings → Data → Branch folders: remove unused clean ones by themselves
    /// (worktrees.rs `start_cleanup`); off by default, never imported
    #[serde(default)]
    pub worktree_cleanup: crate::worktrees::WorktreeCleanup,
    /// Settings → Personalization → Dictation: what the recogniser hears →
    /// what is written (lib/dictation-words.ts; the webview applies it)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dictation_words: Vec<DictationWord>,
    /// take filler sounds ("um", "ıı") out of dictated text; off by default
    #[serde(default)]
    pub dictation_fillers: bool,

    // ---- legacy named fields (pre-migration settings.json) ----
    #[serde(default, skip_serializing)]
    pub codex_bin: Option<String>,
    #[serde(default, skip_serializing)]
    pub claude_bin: Option<String>,
    #[serde(default, skip_serializing)]
    pub opencode_bin: Option<String>,
    #[serde(default, skip_serializing)]
    pub qwen_bin: Option<String>,
    #[serde(default, skip_serializing)]
    pub copilot_bin: Option<String>,
    #[serde(default, skip_serializing)]
    pub codex_sandbox: Option<String>,
    #[serde(default, skip_serializing)]
    pub claude_permission: Option<String>,
    #[serde(default, skip_serializing)]
    pub opencode_permission: Option<String>,
    #[serde(default, skip_serializing)]
    pub qwen_permission: Option<String>,
    #[serde(default, skip_serializing)]
    pub copilot_permission: Option<String>,
    #[serde(default, skip_serializing)]
    pub codex_model: Option<String>,
    #[serde(default, skip_serializing)]
    pub claude_model: Option<String>,
    #[serde(default, skip_serializing)]
    pub opencode_model: Option<String>,
    #[serde(default, skip_serializing)]
    pub qwen_model: Option<String>,
    #[serde(default, skip_serializing)]
    pub copilot_model: Option<String>,
    /// a notification when a turn waits for an approval (on by default)
    #[serde(default = "default_true")]
    pub notify_approval: bool,
    /// a notification when an agent asks a question (on by default)
    #[serde(default = "default_true")]
    pub notify_question: bool,
    /// the app's own shortcuts the person moved (src/lib/keybindings.ts):
    /// id → "Mod+Alt+K", "" = off; absent = the default. Only the webview
    /// reads them.
    #[serde(default)]
    pub keybindings: std::collections::BTreeMap<String, String>,
}

/// One dictation word of the person's own: what is heard → what is written.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct DictationWord {
    #[serde(default)]
    pub heard: String,
    #[serde(default)]
    pub written: String,
}

fn default_theme() -> String {
    "dark".into()
}

fn default_language() -> String {
    "system".into()
}

pub const DEFAULT_HOTKEY: &str = "CmdOrControl+Shift+Space";

fn default_hotkey() -> String {
    DEFAULT_HOTKEY.into()
}
fn default_true() -> bool {
    true
}
fn default_channel() -> String {
    "stable".into()
}
fn default_scale() -> f64 {
    1.0
}
fn default_density() -> String {
    "comfortable".into()
}

impl Settings {
    /// Move legacy named fields into the provider-keyed maps (idempotent —
    /// only fills keys that are still missing).
    pub fn migrate(&mut self) {
        macro_rules! mig {
            ($field:ident, $key:literal, $map:ident) => {
                if let Some(v) = self.$field.take() {
                    if !v.trim().is_empty() {
                        self.$map.entry($key.to_string()).or_insert(v);
                    }
                }
            };
        }
        mig!(codex_bin, "codex", bins);
        mig!(claude_bin, "claude", bins);
        mig!(opencode_bin, "opencode", bins);
        mig!(qwen_bin, "qwen", bins);
        mig!(copilot_bin, "copilot", bins);
        mig!(codex_sandbox, "codex", permissions);
        mig!(claude_permission, "claude", permissions);
        mig!(opencode_permission, "opencode", permissions);
        mig!(qwen_permission, "qwen", permissions);
        mig!(copilot_permission, "copilot", permissions);
        mig!(codex_model, "codex", models);
        mig!(claude_model, "claude", models);
        mig!(opencode_model, "opencode", models);
        mig!(qwen_model, "qwen", models);
        mig!(copilot_model, "copilot", models);
        // providers this build no longer has: their binary / mode / model /
        // effort entries would only sit in settings.json unused
        for id in REMOVED_PROVIDERS {
            self.bins.remove(*id);
            self.permissions.remove(*id);
            self.models.remove(*id);
            self.efforts.remove(*id);
            self.fallback_models.remove(*id);
        }
        self.model_favorites.retain(|f| !REMOVED_PROVIDERS.contains(&f.provider.as_str()));
        self.clean_composer_prefs();
    }

    /// The composer's choices to known values: an unknown follow-up or view
    /// falls back to the default, favourites are trimmed, one each, bounded,
    /// blank fallback entries go.
    pub fn clean_composer_prefs(&mut self) {
        if !matches!(self.follow_up.as_str(), "queue" | "steer") {
            self.follow_up = default_follow_up();
        }
        if !matches!(self.transcript_view.as_str(), "normal" | "thinking" | "verbose" | "answers") {
            self.transcript_view = default_transcript_view();
        }
        let mut seen = std::collections::HashSet::new();
        self.model_favorites.retain_mut(|f| {
            f.provider = f.provider.trim().to_string();
            f.model = f.model.trim().to_string();
            !f.provider.is_empty() && !f.model.is_empty() && seen.insert((f.provider.clone(), f.model.clone()))
        });
        self.model_favorites.truncate(FAVORITES_MAX);
        self.fallback_models.values_mut().for_each(|v| *v = v.trim().to_string());
        self.fallback_models.retain(|_, v| !v.is_empty());
    }

    /// The model Claude Code moves to when the turn's own is overloaded
    /// (`--fallback-model`): Settings → Models, when it is one plain id.
    pub fn fallback_model(&self, p: Provider) -> Option<String> {
        self.fallback_models
            .get(p.as_str())
            .map(|m| m.trim())
            .filter(|m| !m.is_empty() && is_choice_id(m))
            .map(str::to_string)
    }

    /// binary override (empty/whitespace = unset → auto-detect)
    pub fn bin(&self, p: Provider) -> Option<&str> {
        self.bins
            .get(p.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
    }
    /// default model (empty string = "CLI default" — never pass `-m ""`; an
    /// id that isn't one plain token is not one either, see `is_choice_id`)
    pub fn model(&self, p: Provider) -> Option<String> {
        self.models
            .get(p.as_str())
            .filter(|m| !m.trim().is_empty() && is_choice_id(m))
            .cloned()
    }
    /// The model / effort entries that differ from `before` must be ids that
    /// can travel as one argv token — an imported or typed `--yolo` is refused
    /// with words. An unchanged entry never blocks saving the rest (it is
    /// ignored where it would be used).
    pub fn check_choice_ids(&self, before: &Settings) -> Result<(), String> {
        for (what, now, was) in [
            ("model", &self.models, &before.models),
            ("effort", &self.efforts, &before.efforts),
            ("fallback model", &self.fallback_models, &before.fallback_models),
        ] {
            for (provider, id) in now {
                if !id.trim().is_empty() && was.get(provider) != Some(id) && !is_choice_id(id) {
                    return Err(format!(
                        "invalid {what} for {provider}: an id is one word without spaces, up to {CHOICE_ID_MAX} characters, and does not start with \"-\""
                    ));
                }
            }
        }
        // a starred model is never sent, but it is picked from the list as
        // one: the same rule, for the ones this save adds
        for f in &self.model_favorites {
            if !before.model_favorites.contains(f) && !is_choice_id(&f.model) {
                return Err(format!("invalid favourite model for {}", f.provider));
            }
        }
        Ok(())
    }
    pub fn permission(&self, p: Provider) -> &str {
        self.permissions
            .get(p.as_str())
            .map(|s| s.as_str())
            .unwrap_or_else(|| p.default_perm())
    }
    /// default reasoning effort for a provider (empty string = unset)
    /// Claude's subagent effort (Settings → Models), one of Claude's levels
    pub fn subagent_effort(&self) -> Option<String> {
        self.efforts.get(SUBAGENT_EFFORT_KEY).filter(|e| Provider::Claude.efforts().contains(&e.as_str())).cloned()
    }

    pub fn effort(&self, p: Provider) -> Option<String> {
        self.efforts
            .get(p.as_str())
            .filter(|e| !e.trim().is_empty() && is_choice_id(e))
            .cloned()
    }
}

/// `Settings.efforts` key of Claude's subagent effort (`CLAUDE_CODE_SUBAGENT_EFFORT`)
pub const SUBAGENT_EFFORT_KEY: &str = "claude:subagent";

/// The effort level that turns a Claude model's thinking off (AGENTS.md →
/// Model/effort picker). Claude Code has no such `--effort` level: catalog.rs adds
/// it to a model its listing marks `supportsThinkingOff`, and the turn sends
/// `MAX_THINKING_TOKENS=0` instead of `--effort` (engine::build_command). Pi
/// takes the same word as a `--thinking` level; Codex, Copilot and Grok call
/// their off level "none".
pub const THINKING_OFF: &str = "off";

/// Longest model / effort id Renviel passes to a CLI.
pub const CHOICE_ID_MAX: usize = 200;

/// A model or reasoning-effort id as ONE command-line token: not empty, at
/// most `CHOICE_ID_MAX` characters, no whitespace or control characters and no
/// leading `-`. The flag and its value are separate argv entries, and a
/// yargs-style parser reads `-m --yolo` as two options, so an id that looks
/// like a flag could switch a permission mode on behind Settings' back.
pub fn is_choice_id(id: &str) -> bool {
    !id.is_empty()
        && id.chars().count() <= CHOICE_ID_MAX
        && !id.starts_with('-')
        && !id.chars().any(|c| c.is_whitespace() || c.is_control())
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            tools_dir: None,
            bins: Default::default(),
            permissions: Default::default(),
            models: Default::default(),
            mcp_servers: Default::default(),
            projects: Default::default(),
            theme: default_theme(),
            language: default_language(),
            allow_api_billing: false,
            custom_instructions: String::new(),
            shortcuts: Vec::new(),
            notify_done: false,
            notify_limit: false,
            debug_log: false,
            global_hotkey: default_hotkey(),
            capture_hotkey: String::new(),
            capture_text: false,
            default_workdir: None,
            auto_update_check: true,
            update_channel: default_channel(),
            ui_scale: 1.0,
            density: default_density(),
            appearance: Default::default(),
            onboarded: false,
            usage_stats: true,
            workflows: Vec::new(),
            quick_actions: Vec::new(),
            custom_clis: Vec::new(),
            automations: Vec::new(),
            checks: HashMap::new(),
            codex_live: true,
            codex_persistent: false,
            claude_live_steer: false,
            claude_task_list: true,
            auto_compact: true,
            cli_auto_compact: false,
            trusted_folders: Vec::new(),
            folders_trust_seeded: false,
            browser_profiles: Vec::new(),
            browser_devtools: false,
            agent_terminal_read: false,
            verify_after_changes: false,
            follow_up: default_follow_up(),
            model_favorites: Vec::new(),
            fallback_models: HashMap::new(),
            transcript_view: default_transcript_view(),
            worktree_cleanup: Default::default(),
            dictation_words: Vec::new(),
            dictation_fillers: false,
            notify_sound: false,
            notch_island: true,
            keep_awake: true,
            memory_enabled: true,
            memory_auto_accept: false,
            cli_auto_update: true,
            cli_updates_seeded: true,
            memory_off: Vec::new(),
            agent_devices: false,
            computer_use: false,
            computer_use_apps: Vec::new(),
            image_gen: ImageGen::default(),
            auto_archive: false,
            agent_tools: true,
            efforts: Default::default(),
            codex_bin: None,
            claude_bin: None,
            opencode_bin: None,
            qwen_bin: None,
            copilot_bin: None,
            codex_sandbox: None,
            claude_permission: None,
            opencode_permission: None,
            qwen_permission: None,
            copilot_permission: None,
            codex_model: None,
            claude_model: None,
            opencode_model: None,
            qwen_model: None,
            copilot_model: None,
            notify_approval: true,
            notify_question: true,
            keybindings: Default::default(),
        }
    }
}

/// OpenCode (models.dev) provider ids that are flat-rate coding plans, not
/// pay-per-token APIs: `zai-coding-plan`, `zhipuai-coding-plan`,
/// `xiaomi-token-plan-cn`, `alibaba-coding-plan`, `kimi-code-plan-global`,
/// `stepfun-ai-step-plan`… (the catalog names them "*-coding-plan",
/// "*-token-plan", "*-step-plan", "*-code-plan"), and OpenCode's own
/// subscription `opencode-go`. A key for one is a subscription; the
/// pay-per-token APIs of the same vendors (`zai`, `xiaomi`, `deepseek`) are not.
pub fn opencode_plan_id(id: &str) -> bool {
    id == "opencode-go"
        || id
            .split('-')
            .collect::<Vec<_>>()
            .windows(2)
            .any(|w| w[1] == "plan" && matches!(w[0], "coding" | "token" | "step" | "code"))
}

/// Normalized event streamed to the frontend.
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StreamEvent {
    SessionStarted { cli_session_id: String },
    Text { text: String },
    /// a piece of the answer as it's generated (claude partial messages);
    /// appended to the current text, the full message that follows is
    /// dropped as a duplicate by the runner
    TextDelta { text: String },
    Reasoning { text: String },
    /// a piece of the thinking as it's generated
    ReasoningDelta { text: String },
    /// `body` carries the actual payload when the tool event contains code —
    /// file contents for writes, the new text for edits, a unified diff for
    /// patches — so the UI can show what is being written live.
    Tool {
        name: String,
        detail: String,
        #[serde(default)]
        body: Option<String>,
    },
    /// a quiet line among the turn's steps (a compaction, a request Renviel
    /// declined …), kept as a `system/info` row but never drawn live.
    /// `detail`: for the lines Renviel words itself, the JSON `{code, …}` the
    /// UI words in its own language (lib/notice.ts; `message` is the English
    /// fallback and the search text); none for a CLI's own words.
    Info {
        message: String,
        #[serde(default)]
        detail: Option<String>,
    },
    /// the person steered the running turn: this message went in (Codex `turn/steer`)
    Steered { text: String },
    Error { message: String },
    UsageLimit { message: String },
    /// the sign-in's end (epoch seconds), from a Claude result line: kept on the
    /// account, never sent to the window as an event
    LoginExpires { at: i64 },
    /// Claude's `/code-review` findings (its ReportFindings call's input, JSON):
    /// the second opinion keeps them, never a chat event
    ReviewFindings { json: String },
    RateLimits { primary: Quota, secondary: Option<Quota> },
    /// context occupancy after/during a turn (used tokens / model window)
    Context { used: u64, window: u64 },
    /// tokens the main thread's latest request occupies (Claude-shaped
    /// assistant lines carry no window) — the runner pairs it with the
    /// window of the next Context and never forwards it to the UI
    ContextFill { used: u64 },
    /// the agent's current todo list (replaces the previous one)
    Plan { items: Vec<PlanItem> },
    /// internal (Claude's task-list tools, task_list.rs): a TaskCreate /
    /// TaskUpdate / TaskList / TaskGet call `id` was made. The runner keeps the
    /// call until its result arrives and never forwards it.
    TaskCall { id: String, call: crate::task_list::Call },
    /// internal: the result of task-list call `id`. The runner's `TaskBoard`
    /// applies it and emits the list as a `Plan`.
    TaskResult { id: String, ok: bool, outcome: crate::task_list::Outcome },
    /// token usage one line reports — one model request's (`turn: false`;
    /// lines repeating a request share its `id`, `id: None` updates the
    /// request being streamed) or the whole turn's (`turn: true`). Internal:
    /// the runner tallies them and forwards `TurnUsage`.
    Usage {
        id: Option<String>,
        input: u64,
        output: u64,
        /// the part of `input` read from the provider's prompt cache
        #[serde(default)]
        cached: u64,
        turn: bool,
    },
    /// money the CLI itself reports. Internal: the runner keeps it for the
    /// turn's `cost_usd` and never forwards it. `running: false` = one model
    /// step's own cost (opencode `step_finish`; lines repeating a step share
    /// its `id`), `running: true` = the CLI's running total for its session,
    /// earlier turns included (Claude's `result`). `listed: false` = the CLI
    /// priced a model it doesn't know with a guess, so the number isn't kept.
    Cost {
        id: Option<String>,
        usd: f64,
        running: bool,
        listed: bool,
    },
    /// the running turn's tokens so far — input incl. cache reads/writes,
    /// output incl. reasoning (what the footer's total counts). `estimated`:
    /// the CLI reported nothing yet, the output is guessed from the streamed
    /// text (~4 characters a token)
    TurnUsage {
        input: u64,
        output: u64,
        /// the part of `input` read from the prompt cache
        #[serde(default)]
        cached: u64,
        estimated: bool,
    },
    /// a subagent the agent started (Claude-shaped Task/Agent tool call);
    /// `id` = that tool call's id, which the subagent's own lines point to
    Subagent { id: String, name: String, description: String },
    /// what a running subagent is doing now (one line)
    SubagentStep { id: String, step: String },
    /// a subagent's tool call returned
    SubagentDone { id: String, ok: bool },
    /// a tool call that carries the CLI's own id (Claude `tool_use.id`, Codex
    /// item id): a later `ToolStart` with the same id is the same call updated
    /// (codex sends one when it starts, while it changes and when it ends),
    /// `ToolOutput` adds to what it printed, `ToolEnd` closes it. CLIs without
    /// ids keep sending `Tool`.
    ToolStart {
        id: String,
        name: String,
        detail: String,
        #[serde(default)]
        body: Option<String>,
    },
    /// what a running tool printed so far (Codex app-server
    /// `item/commandExecution/outputDelta`)
    ToolOutput { id: String, delta: String },
    /// a tool call with an id returned: `output` = what it gave back (the CLI's
    /// own text, the runner keeps its last `TOOL_OUTPUT_CAP` characters), exit
    /// code and duration only when the CLI reports them
    ToolEnd {
        id: String,
        ok: bool,
        #[serde(default)]
        output: Option<String>,
        #[serde(default)]
        exit_code: Option<i64>,
        #[serde(default)]
        duration_ms: Option<u64>,
    },
    /// (`kind` "image" is Renviel's own question about a picture,
    /// image_gen.rs, whoever the agent is: answered with `image_gen_answer`)
    ///
    /// supervised Codex (codex_rpc.rs): the agent waits for the person's
    /// go-ahead — a command to run (`kind` "command", or "stdin" for input
    /// to a running one) or files to change ("file": `title` = the paths,
    /// `body` = their diff, `cwd` = a folder it asks to write to). Answered
    /// with `answer_approval(session, id, decision)`.
    Approval {
        id: String,
        kind: String,
        title: String,
        #[serde(default)]
        body: Option<String>,
        #[serde(default)]
        cwd: Option<String>,
        #[serde(default)]
        reason: Option<String>,
    },
    /// that request was answered (here, or by codex itself)
    ApprovalDone { id: String },
    /// the pages a web search of tool call `id` returned (Claude's WebSearch
    /// `tool_use_result`): kept on its row, shown as the answer's sources
    Sources { id: String, items: Vec<Source> },
    /// internal (the parsers): an image tool call `tool_id` gave back, not yet
    /// copied — the runner turns it into `Image` (never sent as is)
    RawImage { tool_id: Option<String>, source: ImageSource, alt: String },
    /// an image the agent produced or a tool returned, copied under
    /// `attachments/agent-images` (`path`); kept on tool row `tool_id`
    Image { id: String, tool_id: Option<String>, path: String, mime: String, alt: String },

    /// Claude Code's background work (`system/task_started`, `task_updated`,
    /// `task_progress`, `task_notification`; claude_tasks.rs): a command run in
    /// the background, a subagent, a watch. `started` = the row is new (it
    /// carries kind and description), else a patch of the row `id`. `status` is
    /// normalised: running | completed | failed | stopped. Live only.
    Task {
        id: String,
        #[serde(default)]
        tool_use_id: Option<String>,
        #[serde(default)]
        kind: Option<String>,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        status: Option<String>,
        #[serde(default)]
        summary: Option<String>,
        #[serde(default)]
        output_file: Option<String>,
        /// what a running subagent is doing now (task_progress)
        #[serde(default)]
        step: Option<String>,
        #[serde(default)]
        started: bool,
    },
    /// internal: the ids of the background tasks the CLI says are running
    /// (`background_tasks_changed` is a full list). The runner keeps it and
    /// never forwards it.
    TasksChanged { ids: Vec<String> },
    /// live only: the model's answer is complete (`result`) but `running`
    /// background tasks keep the CLI open — to the person the turn looks stuck.
    /// `waiting: false` = the model took the turn up again.
    BackgroundWait { waiting: bool, running: u32 },
    /// live only: the CLI's phase between model requests ("compacting",
    /// "requesting"; "" = none) — Claude Code `system/status`
    Status { status: String },
    /// live only: an API call failed and the CLI retries it (`system/api_retry`)
    Retry {
        attempt: u32,
        max: u32,
        delay_ms: u64,
        #[serde(default)]
        status: Option<u16>,
        reason: String,
    },
    /// one line about the turn the person should see (context compacted, a tool
    /// the permission mode refused): live, and kept as a `system/info` row
    /// whose `detail` is `detail` — a JSON object `{code, …}` the UI words in
    /// its own language (`message` is the English fallback and the search text).
    Notice {
        message: String,
        #[serde(default)]
        detail: Option<String>,
    },
    /// internal: the skills and slash commands the CLI offers (Claude `init`,
    /// with the ones that need a terminal). The runner keeps them per account
    /// (claude_commands.rs) and never forwards them.
    Commands {
        skills: Vec<String>,
        commands: Vec<String>,
        terminal: Vec<String>,
    },
    /// internal: a tool call the permission mode refused (`permission_denied`);
    /// the runner words it as a `Notice`
    Denied {
        id: Option<String>,
        tool: String,
        reason: String,
    },
    /// internal: every call the turn's result says wasn't allowed. `unchecked`:
    /// Auto got no answer about these; the runner words both as a `Notice`
    DeniedCalls {
        calls: Vec<DeniedCall>,
        unchecked: bool,
    },

    Done { ok: bool },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DeniedCall {
    pub id: Option<String>,
    /// the command, or the tool and what it was for, on one line
    pub what: String,
}

impl StreamEvent {
    /// an `Info` line in the CLI's own words
    pub fn info(message: impl Into<String>) -> Self {
        StreamEvent::Info { message: message.into(), detail: None }
    }

    /// an `Info` line Renviel words itself: `detail` = `{code, …}` (see `Info`)
    pub fn coded_info(message: impl Into<String>, detail: serde_json::Value) -> Self {
        StreamEvent::Info { message: message.into(), detail: Some(detail.to_string()) }
    }
}

/// provider id → resolved binary path (null = not found)
pub type ToolPaths = HashMap<String, Option<String>>;

#[derive(Serialize)]
pub struct HandoffPreview {
    pub doc_path: PathBuf,
    pub doc: String,
    pub prompt: String,
}

#[derive(Serialize, Clone)]
pub struct UsageDay {
    /// YYYY-MM-DD
    pub date: String,
    pub tokens: u64,
}

/// Per-profile usage breakdown for the usage sheet.
#[derive(Serialize, Clone)]
pub struct UsageStats {
    pub quota: Option<Vec<Quota>>,
    /// `quota` was read from the provider just now (codex app-server);
    /// false = the snapshot stored by the last turn / last live read, which
    /// the UI labels as such
    pub quota_live: bool,
    pub plan_type: Option<String>,
    pub credits_balance: Option<String>,
    pub today_tokens: u64,
    pub yesterday_tokens: u64,
    pub month_tokens: u64,
    /// last 30 days, ascending
    pub daily: Vec<UsageDay>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ModelInfo {
    pub slug: String,
    pub display_name: String,
    pub description: String,
    pub efforts: Vec<String>,
    pub default_effort: Option<String>,
    /// Context window in tokens, only where the CLI's own catalog reports it
    /// (codex `context_window`, opencode `limit.context`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    /// The largest window the model can run with, where the catalog says it
    /// is larger than `context_window` (codex `max_context_window`: 500k
    /// runs, up to 872k). Shown beside the window, never used for the ring.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_context_window: Option<u64>,
    /// The model the CLI runs when none is picked, where its own listing
    /// says so (claude's "default" entry, grok's `(default)`): the
    /// pickers' "Auto" row takes this model's effort levels.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cli_default: bool,
    /// The model also lists Codex's `persistent`, a mode of work kept out of
    /// `efforts` (catalog::CODEX_PERSISTENT)
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub persistent: bool,
}

/// Renviel account — stored in ~/.renviel/account.json. `token` is the
/// bearer for the auth worker; it never leaves the machine except as an
/// Authorization header to the auth endpoint itself.
#[derive(Serialize, Deserialize, Clone)]
pub struct Account {
    pub id: String,
    /// "github" | "google"
    pub provider: String,
    pub email: Option<String>,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
    /// the plan the server reports; nothing in the app depends on it
    pub plan: String,
    /// bearer for the auth worker — persisted in the OS keychain, never in
    /// account.json (StrippedAccount); empty after load until hydrated
    #[serde(default)]
    pub token: String,
}

/// What the frontend sees — the bearer token stays in the backend.
#[derive(Serialize, Clone)]
pub struct AccountInfo {
    pub id: String,
    pub provider: String,
    pub email: Option<String>,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
    pub plan: String,
}

/// One live session row from GET /sessions — id is only the hash prefix.
#[derive(Serialize, Clone)]
pub struct AccountSession {
    pub id: String,
    pub created_at: i64,
    pub expires_at: i64,
    pub user_agent: Option<String>,
    pub current: bool,
}

impl From<&Account> for AccountInfo {
    fn from(a: &Account) -> Self {
        Self {
            id: a.id.clone(),
            provider: a.provider.clone(),
            email: a.email.clone(),
            name: a.name.clone(),
            avatar_url: a.avatar_url.clone(),
            plan: a.plan.clone(),
        }
    }
}

impl Session {
    /// This session is kept to reading on an account of `provider`; one
    /// without a read-only mode (the person moved it there) runs in its own.
    pub fn only_reads(&self, provider: Provider) -> bool {
        self.read_only && provider.read_only_perm().is_some()
    }

    /// Forget the context reading: its window belongs to the model / account
    /// that was measured.
    pub fn clear_context(&mut self) {
        self.context_used = None;
        self.context_window = None;
    }

    /// Set the per-session model; a real change clears the old model's reading.
    pub fn set_model_override(&mut self, new: Option<String>) {
        if self.model != new {
            self.clear_context();
        }
        self.model = new;
    }
}

#[cfg(test)]
mod tool_output_tests {
    use super::*;

    #[test]
    fn tool_output_keeps_its_tail_from_a_line_start() {
        assert_eq!(cap_tool_output("short"), "short");
        let big: String = (0..3000).map(|i| format!("line {i}\n")).collect();
        let cut = cap_tool_output(&big);
        assert!(cut.starts_with("[earlier output cut]\nline "));
        assert!(cut.ends_with("line 2999\n"));
        assert!(cut.chars().count() <= TOOL_OUTPUT_CAP + 30);
        // multi-byte text is cut on a character boundary
        let wide = "ç".repeat(TOOL_OUTPUT_CAP + 10);
        assert!(cap_tool_output(&wide).ends_with('ç'));
        // a tool row without meta writes no `tool` key
        let row = ChatMsg::new("tool", "Bash", "ls");
        assert!(!serde_json::to_string(&row).unwrap().contains("\"tool\":"));
    }
}

#[cfg(test)]
mod context_reset_tests {
    use super::*;

    fn session() -> Session {
        serde_json::from_str(
            r#"{"id":"s","title":"t","workdir":"/w","profile_id":"p","cli_session_id":null,
                "messages":[],"handoffs":[],"created_at":0,"updated_at":0,
                "model":"gpt-a","context_used":1000,"context_window":272000}"#,
        )
        .unwrap()
    }

    #[test]
    fn a_model_change_or_switch_clears_the_reading_but_the_same_model_keeps_it() {
        let mut s = session();
        s.set_model_override(Some("gpt-a".into()));
        assert_eq!((s.context_used, s.context_window), (Some(1000), Some(272000)));
        s.set_model_override(Some("gpt-b".into()));
        assert_eq!((s.context_used, s.context_window), (None, None));
        s.context_used = Some(5);
        s.context_window = Some(9);
        s.clear_context();
        assert_eq!((s.context_used, s.context_window), (None, None));
        // an old session file without the pair loads
        let old: Session = serde_json::from_str(
            r#"{"id":"s","title":"t","workdir":"/w","profile_id":"p","cli_session_id":null,"messages":[],"handoffs":[],"created_at":0,"updated_at":0}"#,
        )
        .unwrap();
        assert!(old.context_window.is_none());
    }
}

#[cfg(test)]
mod choice_id_tests {
    use super::*;

    #[test]
    fn a_model_or_effort_id_is_one_plain_token() {
        for ok in ["gpt-5.5", "opus[1m]", "openai/gpt-5.5", "kimi-code/k3", "custom:GLM-4.6-[Z.AI]-0", "xhigh", "a-b-c", &"m".repeat(CHOICE_ID_MAX)] {
            assert!(is_choice_id(ok), "{ok}");
        }
        for bad in ["", "-", "--yolo", "-m", "a b", " a", "a ", "a\tb", "a\nb", "a\u{0}", "a\u{7f}", "\u{a0}x", &"m".repeat(CHOICE_ID_MAX + 1)] {
            assert!(!is_choice_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn only_a_changed_entry_is_refused_and_an_old_one_is_just_ignored() {
        let before: Settings = serde_json::from_str(r#"{"models":{"opencode":"--auto"},"efforts":{}}"#).unwrap();
        // the entry that was already there doesn't block saving the rest, and is not used
        let mut now = before.clone();
        now.models.insert("claude".into(), "opus".into());
        assert!(now.check_choice_ids(&before).is_ok());
        assert_eq!(now.model(Provider::OpenCode), None);
        assert_eq!(now.model(Provider::Claude).as_deref(), Some("opus"));
        // a new or changed one is refused, with the provider named
        let mut bad = before.clone();
        bad.models.insert("qwen".into(), "--yolo".into());
        assert!(bad.check_choice_ids(&before).unwrap_err().contains("qwen"));
        let mut changed = before.clone();
        changed.models.insert("opencode".into(), "--auto --force".into());
        assert!(changed.check_choice_ids(&before).is_err());
        let mut effort = before.clone();
        effort.efforts.insert("opencode".into(), "-x".into());
        assert!(effort.check_choice_ids(&before).unwrap_err().contains("effort"));
        // "CLI default" (empty) and a usual id pass
        let mut fine = before.clone();
        fine.models.insert("codex".into(), "".into());
        fine.efforts.insert("codex".into(), "high".into());
        assert!(fine.check_choice_ids(&before).is_ok());
        assert_eq!(fine.effort(Provider::Codex).as_deref(), Some("high"));
    }

    /// The composer group's settings: defaults for an old file, a changed
    /// fallback model or a new favourite checked like a model id, unknown
    /// values back to the default, favourites one each and bounded.
    #[test]
    fn composer_prefs_load_check_and_clean() {
        let old: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!((old.follow_up.as_str(), old.transcript_view.as_str()), ("queue", "normal"));
        assert!(old.model_favorites.is_empty() && old.fallback_models.is_empty());
        let mut bad = old.clone();
        bad.fallback_models.insert("claude".into(), "--dangerously-skip-permissions".into());
        assert!(bad.check_choice_ids(&old).unwrap_err().contains("fallback model"));
        assert_eq!(bad.fallback_model(Provider::Claude), None, "never used either");
        let mut fav = old.clone();
        fav.model_favorites.push(ModelFavorite { provider: "claude".into(), model: "-x".into() });
        assert!(fav.check_choice_ids(&old).is_err());
        let mut s = old.clone();
        s.follow_up = "now".into();
        s.transcript_view = "loud".into();
        s.fallback_models.insert("claude".into(), " sonnet ".into());
        s.fallback_models.insert("codex".into(), "  ".into());
        for i in 0..FAVORITES_MAX + 3 {
            s.model_favorites.push(ModelFavorite { provider: "claude".into(), model: format!("m{}", i % (FAVORITES_MAX + 1)) });
        }
        s.model_favorites.push(ModelFavorite { provider: " ".into(), model: "x".into() });
        s.migrate();
        assert_eq!((s.follow_up.as_str(), s.transcript_view.as_str()), ("queue", "normal"));
        assert_eq!(s.fallback_model(Provider::Claude).as_deref(), Some("sonnet"));
        assert!(!s.fallback_models.contains_key("codex"));
        assert_eq!(s.model_favorites.len(), FAVORITES_MAX);
        let steer: Settings = serde_json::from_str(r#"{"follow_up":"steer","transcript_view":"answers"}"#).unwrap();
        let mut kept = steer.clone();
        kept.migrate();
        assert_eq!((kept.follow_up.as_str(), kept.transcript_view.as_str()), ("steer", "answers"));
    }
}

#[cfg(test)]
mod folder_account_tests {
    use super::*;

    #[test]
    fn a_folders_default_account_is_optional_and_only_written_when_set() {
        // settings written before the field existed still load, with no default
        let old: Settings = serde_json::from_str(
            r##"{"projects":{"/w":{"name":"Web","emoji":null,"color":"#4ade80"}}}"##,
        )
        .unwrap();
        let w = &old.projects["/w"];
        assert_eq!(w.name.as_deref(), Some("Web"));
        assert!(w.profile_id.is_none());
        // ...and are written back without it
        let back = serde_json::to_value(w).unwrap();
        assert!(back.get("profile_id").is_none(), "{back}");

        // a default account survives a round trip
        let set: Settings =
            serde_json::from_str(r#"{"projects":{"/w":{"profile_id":"p-work"}}}"#).unwrap();
        assert_eq!(set.projects["/w"].profile_id.as_deref(), Some("p-work"));
        let again: Settings = serde_json::from_value(serde_json::to_value(&set).unwrap()).unwrap();
        assert_eq!(again.projects["/w"].profile_id.as_deref(), Some("p-work"));
        // an entry that only carries the account is still an entry
        assert!(again.projects["/w"].name.is_none());
    }
}

#[cfg(test)]
mod claude_auth_env_tests {
    use super::*;

    #[test]
    fn claude_never_inherits_a_shared_secure_storage_directory() {
        // an exported value would put every profile's login in one keychain item
        let vars = Provider::Claude.auth_env_vars();
        assert!(vars.contains(&"CLAUDE_SECURESTORAGE_CONFIG_DIR"));
        assert!(vars.contains(&"CLAUDE_CODE_OAUTH_TOKEN"));
        // nor who the Claude Code that opened Renviel is signed in as
        assert!(["CLAUDE_CODE_ACCOUNT_UUID", "CLAUDE_CODE_USER_EMAIL", "CLAUDE_CODE_ORGANIZATION_UUID"].iter().all(|v| vars.contains(v)));
    }

    /// A Pi account is its own auth.json: an exported sign-in token or session
    /// folder never reaches it, and an exported API key waits for the billing switch
    /// (it would switch that service on in every Pi account and bill per token).
    #[test]
    fn pi_never_inherits_another_login_and_keys_wait_for_billing() {
        let always = Provider::Pi.auth_env_vars();
        for v in ["ANTHROPIC_OAUTH_TOKEN", "COPILOT_GITHUB_TOKEN", "PI_CODING_AGENT_SESSION_DIR"] {
            assert!(always.contains(&v), "{v}");
        }
        let billing = Provider::Pi.billing_env_vars();
        for v in ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "XAI_API_KEY"] {
            assert!(billing.contains(&v), "{v}");
        }
        assert_eq!(Provider::Pi.home_envs(), &["PI_CODING_AGENT_DIR"]);
        assert_eq!(Provider::Pi.read_only_perm(), Some("read"));
    }

    /// Variables that move where a CLI sends the account's own credentials
    /// always go: Grok signs in on Cursor's service, and an exported address
    /// or token of it would be taken before the account's own.
    #[test]
    fn endpoint_overrides_are_stripped() {
        for v in ["CURSOR_API_ENDPOINT", "CURSOR_BACKEND_URL", "CURSOR_AUTH_TOKEN"] {
            assert!(Provider::Grok.auth_env_vars().contains(&v), "{v}");
        }
    }

    /// A transcript or a settings file from a build that still had a removed
    /// provider loads: the message keeps its text with no provider, and the
    /// provider's settings keys go.
    #[test]
    fn removed_providers_leave_loadable_files() {
        for id in REMOVED_PROVIDERS {
            let m: ChatMsg = serde_json::from_value(serde_json::json!({
                "role": "agent", "kind": "text", "text": "hi", "ts": 1, "provider": id, "profile_label": null
            }))
            .unwrap();
            assert_eq!(m.provider, None, "{id}");
            // the id is kept (usage, the sidebar) and written back as it was
            assert_eq!(m.provider_id.as_deref(), Some(*id));
            let back = serde_json::to_value(&m).unwrap();
            assert_eq!(back["provider"], serde_json::Value::Null);
            let again: ChatMsg = serde_json::from_value(back).unwrap();
            assert_eq!(again.provider_id.as_deref(), Some(*id));
            assert_eq!(m.text, "hi");
            assert!(serde_json::from_value::<Provider>(serde_json::json!(id)).is_err(), "{id} is gone");
        }
        let m: ChatMsg = serde_json::from_value(serde_json::json!({
            "role": "agent", "kind": "text", "text": "hi", "ts": 1, "provider": "codex", "profile_label": null
        }))
        .unwrap();
        assert_eq!(m.provider, Some(Provider::Codex));
        assert_eq!(m.provider_id, None);
        let mut s: Settings = serde_json::from_value(serde_json::json!({
            "bins": {"gemini": "/x/gemini", "cursor": "/x/cursor-agent", "codex": "/x/codex"},
            "permissions": {"kimi": "default", "droid": "medium", "cursor": "force"},
            "models": {"mimo": "mimo/auto", "cursor": "auto"},
            "efforts": {"cline": "high"},
            "fallback_models": {"cursor": "auto"},
            "model_favorites": [{"provider": "cursor", "model": "auto"}, {"provider": "codex", "model": "gpt-6"}],
            "gemini_bin": "/old/gemini",
        }))
        .unwrap();
        s.migrate();
        assert_eq!(s.bins.len(), 1);
        assert!(s.permissions.is_empty() && s.models.is_empty() && s.efforts.is_empty() && s.fallback_models.is_empty());
        assert_eq!(s.model_favorites.iter().map(|f| f.provider.as_str()).collect::<Vec<_>>(), ["codex"]);
    }
}

#[cfg(test)]
mod own_price_tests {
    use super::*;

    /// Data → Branch folders and the dictation words survive a save, and an
    /// older file without them loads with none. Own prices and model names
    /// were removed (owner, 2026-11-27): a file that still has them loads,
    /// and the next save drops them (serde ignores a key the struct doesn't know).
    #[test]
    fn own_prices_aliases_and_the_cleanup_round_trip() {
        let raw = r#"{"price_overrides":{"my-sonnet":{"in":3,"cached":0.3,"out":15}},"model_aliases":{"proxy-x":"claude-sonnet-5-5"},"worktree_cleanup":{"after_days":14,"on_merge":true},"dictation_words":[{"heard":"renvil","written":"Renviel"}],"dictation_fillers":true}"#;
        let s: Settings = serde_json::from_str(raw).unwrap();
        assert_eq!(s.dictation_words, vec![DictationWord { heard: "renvil".into(), written: "Renviel".into() }]);
        assert!(s.dictation_fillers);
        assert_eq!(s.worktree_cleanup, crate::worktrees::WorktreeCleanup { after_days: 14, on_merge: true });
        let back = serde_json::to_value(&s).unwrap();
        assert!(back.get("price_overrides").is_none() && back.get("model_aliases").is_none());
        let old: Settings = serde_json::from_str("{}").unwrap();
        assert!(!old.worktree_cleanup.on());
    }
}

#[cfg(test)]
mod steered_tests {
    use super::*;

    /// a row at `ts` (seconds)
    fn row(role: &str, kind: &str, ts: i64) -> ChatMsg {
        let mut m = ChatMsg::new(role, kind, "x");
        m.ts = ts;
        m
    }
    /// a turn's summary holder at `ts`, the turn `secs` long
    fn holder(role: &str, kind: &str, ts: i64, secs: u64) -> ChatMsg {
        let mut m = row(role, kind, ts);
        m.turn = Some(TurnMeta { duration_ms: secs * 1000, ..Default::default() });
        m
    }

    /// A steer is part of its turn: never a request, whether it was stored
    /// with its own kind or (older sessions) as a plain user row among the
    /// turn's steps.
    #[test]
    fn steers_are_told_from_requests() {
        // request, a step, a steer (own kind), more steps, the reply with the summary
        let new = vec![
            row("user", "text", 100),
            row("tool", "command", 105),
            row("user", STEERED_KIND, 110),
            row("tool", "file_change", 115),
            holder("agent", "text", 130, 30),
            row("user", "text", 200),
            holder("agent", "text", 210, 10),
        ];
        assert!(is_request_at(&new, 0));
        assert!(is_steered_at(&new, 2) && !is_request_at(&new, 2));
        assert!(is_request_at(&new, 5));
        assert_eq!(last_request(&new), Some(5));
        assert_eq!(last_request(&new[..5]), Some(0), "a steered last turn ends on its request");

        // the same turn from before steers had a kind: two steers, then an error holder
        let old = vec![
            holder("agent", "text", 50, 5),
            row("user", "text", 100),
            row("reasoning", "text", 102),
            row("user", "text", 110),
            row("plan", "plan", 112),
            row("system", "info", 113),
            row("user", "text", 120),
            row("agent", "text", 140),
            holder("system", "error", 140, 40),
        ];
        assert!(is_request_at(&old, 1));
        assert!(is_steered_at(&old, 3), "after a step, before the summary");
        assert!(is_steered_at(&old, 6), "a second steer of the same turn");
        assert_eq!(last_request(&old), Some(1));

        // a steer that came before the turn's first step looks like a request
        let early = vec![row("user", "text", 100), row("user", "text", 101), row("tool", "command", 105), holder("agent", "text", 120, 20)];
        assert!(is_request_at(&early, 1));

        // a request after a turn that left nothing, or a summary-less one, is a request
        let plain = vec![holder("agent", "text", 50, 5), row("user", "text", 100), row("user", "text", 200), holder("agent", "text", 210, 10)];
        assert!(is_request_at(&plain, 2));
        let replied = vec![row("user", "text", 1), row("tool", "command", 2), row("agent", "text", 3), row("user", "text", 100), row("agent", "text", 110)];
        assert!(is_request_at(&replied, 3), "a reply between them: the next request");
        let open = vec![row("user", "text", 1), row("tool", "command", 2), row("user", "text", 100), row("agent", "text", 110)];
        assert!(is_request_at(&open, 2), "no summary follows (an imported transcript)");
        // an imported transcript that ends on a step, then the first turn run here
        let imported = vec![row("user", "text", 1), row("tool", "command", 2), row("user", "text", 1000), holder("agent", "text", 1030, 30)];
        assert!(is_request_at(&imported, 2), "its turn began at its own time");
        assert!(!is_request_at(&new, 1) && !is_steered_at(&new, 1), "not a user row");
    }
}
