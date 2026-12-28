//! The plugin directory of the Customize page: Claude Code and Codex plugins
//! from the curated catalog (`src/plugins-catalog.json`), installed into one
//! account, listed and removed.
//!
//! Unlike a skill, a plugin is never written by Renviel: every step is the
//! account's own CLI — `claude plugin …` / `codex plugin …` with `--json` —
//! run AS that account (its home and env, the strips a turn gets:
//! `engine::cli_env_ops`), in Renviel's data folder (no project's own
//! settings or marketplaces), in its own process group, under a time cap. The
//! CLI fetches the marketplace, copies the plugin into its cache and records
//! it (Claude: `plugins/installed_plugins.json` + `enabledPlugins` in the
//! account's settings.json; Codex: `plugins/cache` + `[plugins."x@m"]` in its
//! config.toml), exactly as when the person types the command. The webview
//! names a catalog id (install) or an id the account's own list holds
//! (remove); it never passes a source, a path or a flag.
//!
//! A plugin is more than instructions: its hooks run commands by themselves at
//! session events and its MCP servers start programs, in every turn of the
//! account. The catalog says which entries carry either and the window says so
//! before the install. A marketplace-declared install command (a plugin that
//! installs by running something) is never accepted: `-y` / `--accept-command`
//! are never passed, so such an install stops and is reported.
//!
//! Which id an entry installs under is the account's own answer: the CLI's
//! list of what it can install (`plugin list --available --json`). Codex's
//! curated catalog goes by three names — `openai-curated-remote` on a ChatGPT
//! sign-in (fetched from OpenAI by that list), `openai-curated` /
//! `openai-api-curated` otherwise — and those two are reserved names Codex
//! keeps itself: they arrive with its own startup sync (a git checkout of
//! github.com/openai/plugins in `$CODEX_HOME/.tmp/plugins`), which `plugin`
//! commands never start. When an account has no such catalog yet, a bare
//! `codex app-server` started as the account runs that sync (`warm_up`).
//!
//! Every command that changes an account's plugins holds that account's
//! `engine::account_files_lock()`: Codex's own `plugin add` rewrites the
//! config.toml Renviel keeps its MCP block in, and Claude's rewrites the
//! settings.json "Use my CLI setup" merges into — both read-modify-write, so
//! they take turns with that account's turns and syncs. Only that account's:
//! an install can take minutes, and the global `mcp_files_lock` is never held
//! here, so turns on other accounts start meanwhile (lock order: engine.rs).

use crate::engine;
use crate::model::{Profile, Provider, Settings};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

const CATALOG: &str = include_str!("../../src/plugins-catalog.json");

/// Reading an account's list is local (no network).
const LIST_CAP: Duration = Duration::from_secs(30);
/// Adding a marketplace fetches it (an archive or a git clone).
const MARKET_CAP: Duration = Duration::from_secs(240);
/// Codex's own catalog sync (a ~90 MB shallow checkout; 8 s here).
const WARM_CAP: Duration = Duration::from_secs(60);
/// Installing may fetch the plugin's own repository.
const INSTALL_CAP: Duration = Duration::from_secs(240);
const REMOVE_CAP: Duration = Duration::from_secs(60);
/// What is kept of a CLI's output (its lists are small).
const OUT_CAP: u64 = 4 * 1024 * 1024;

#[derive(Deserialize)]
struct Catalog {
    markets: HashMap<String, Market>,
    plugins: Vec<Entry>,
}

#[derive(Deserialize, Clone, Debug)]
struct Market {
    /// the name the marketplace's own manifest declares: the CLI's key for it
    name: String,
    /// other names the CLI may list it under (Codex's curated catalog)
    #[serde(default)]
    aliases: Vec<String>,
    /// which CLI reads it: "claude" | "codex"
    cli: String,
    /// what `plugin marketplace add` takes; absent = the CLI keeps this
    /// marketplace by itself and it is never added
    #[serde(default)]
    add: Option<String>,
    /// Codex: the `--ref` it is added at (Claude takes `owner/repo#ref` in `add`)
    #[serde(default, rename = "ref")]
    git_ref: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
struct Entry {
    id: String,
    market: String,
    /// the plugin's name in its marketplace
    name: String,
}

impl Market {
    fn names(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.name.as_str()).chain(self.aliases.iter().map(String::as_str))
    }
}

fn catalog() -> &'static Catalog {
    static C: OnceLock<Catalog> = OnceLock::new();
    C.get_or_init(|| serde_json::from_str(CATALOG).expect("plugins-catalog.json"))
}

/// The CLIs with a plugin system Renviel drives.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Cli {
    Claude,
    Codex,
}

impl Cli {
    fn of(p: Provider) -> Option<Cli> {
        match p {
            Provider::Claude => Some(Cli::Claude),
            Provider::Codex => Some(Cli::Codex),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Cli::Claude => "claude",
            Cli::Codex => "codex",
        }
    }

    fn list_args(self) -> Vec<String> {
        argv(&["plugin", "list", "--json"])
    }

    fn available_args(self) -> Vec<String> {
        argv(&["plugin", "list", "--available", "--json"])
    }

    fn markets_args(self) -> Vec<String> {
        argv(&["plugin", "marketplace", "list", "--json"])
    }

    fn add_market_args(self, m: &Market) -> Option<Vec<String>> {
        let src = m.add.as_deref()?;
        let mut a = argv(&["plugin", "marketplace", "add", src, "--json"]);
        if let (Cli::Codex, Some(r)) = (self, m.git_ref.as_deref()) {
            a.extend(argv(&["--ref", r]));
        }
        Some(a)
    }

    fn install_args(self, id: &str) -> Vec<String> {
        match self {
            // `--scope user`: the account's own settings, never a project's
            Cli::Claude => argv(&["plugin", "install", id, "--scope", "user", "--json"]),
            Cli::Codex => argv(&["plugin", "add", id, "--json"]),
        }
    }

    fn remove_args(self, id: &str) -> Vec<String> {
        match self {
            Cli::Claude => argv(&["plugin", "uninstall", id, "--scope", "user", "--json"]),
            Cli::Codex => argv(&["plugin", "remove", id, "--json"]),
        }
    }
}

fn argv(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

/// One plugin an account's CLI lists.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct InstalledPlugin {
    /// `name@marketplace`, the CLI's own id
    pub id: String,
    pub name: String,
    pub marketplace: String,
    pub version: Option<String>,
    pub enabled: bool,
    /// Claude's scope ("user"; "managed" = set by an organisation, not ours
    /// to remove); Codex's are all "user"
    pub scope: String,
    /// the catalog entry it matches (same marketplace and name)
    pub catalog_id: Option<String>,
    /// the MCP servers it brings (Claude lists them)
    pub mcp: Vec<String>,
    /// the CLI's copy of it
    pub path: Option<String>,
}

/// A plugin or marketplace name as the CLIs write them: no flag, no path,
/// no whitespace — one plain argv token.
fn plain_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && s.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// `name@marketplace`, both plain.
fn plain_id(id: &str) -> bool {
    match id.rsplit_once('@') {
        Some((name, market)) => plain_name(name) && plain_name(market),
        None => false,
    }
}

fn catalog_id_of(cli: Cli, market: &str, name: &str) -> Option<String> {
    let c = catalog();
    c.plugins
        .iter()
        .find(|e| e.name == name && c.markets.get(&e.market).is_some_and(|m| m.cli == cli.as_str() && m.names().any(|n| n == market)))
        .map(|e| e.id.clone())
}

/// `claude plugin list --json`: an array of `{id, version, scope, enabled,
/// installPath, mcpServers?, …}` (2.1.289). Newer ones (2.1.358) list the
/// CLI's own parts too, as `cc-plugin-…@builtin`: nobody installed those and
/// `plugin uninstall` doesn't know them, so they aren't the account's plugins.
fn parse_claude_list(out: &str) -> Option<Vec<InstalledPlugin>> {
    let v: Value = serde_json::from_str(out.trim()).ok()?;
    let rows = v.as_array()?;
    Some(
        rows.iter()
            .filter_map(|r| {
                let id = r.get("id")?.as_str()?.to_string();
                let (name, market) = id.rsplit_once('@').filter(|(_, m)| *m != "builtin")?;
                let mut mcp: Vec<String> = r.get("mcpServers").and_then(Value::as_object).map(|o| o.keys().cloned().collect()).unwrap_or_default();
                mcp.sort();
                Some(InstalledPlugin {
                    name: name.to_string(),
                    marketplace: market.to_string(),
                    version: r.get("version").and_then(Value::as_str).map(str::to_string),
                    enabled: r.get("enabled").and_then(Value::as_bool).unwrap_or(true),
                    scope: r.get("scope").and_then(Value::as_str).unwrap_or("user").to_string(),
                    catalog_id: catalog_id_of(Cli::Claude, market, name),
                    mcp,
                    path: r.get("installPath").and_then(Value::as_str).map(str::to_string),
                    id,
                })
            })
            .collect(),
    )
}

/// `codex plugin list --json`: `{installed: [{pluginId, name, marketplaceName,
/// version, enabled, …}], available: […]}` (0.160.0). The copy lives in
/// `<CODEX_HOME>/plugins/cache/<marketplace>/<name>/<version>`.
fn parse_codex_list(out: &str, home: &Path) -> Option<Vec<InstalledPlugin>> {
    let v: Value = serde_json::from_str(out.trim()).ok()?;
    let rows = v.get("installed")?.as_array()?;
    Some(
        rows.iter()
            .filter(|r| r.get("installed").and_then(Value::as_bool).unwrap_or(true))
            .filter_map(|r| {
                let name = r.get("name")?.as_str()?.to_string();
                let market = r.get("marketplaceName")?.as_str()?.to_string();
                let id = r.get("pluginId").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| format!("{name}@{market}"));
                let version = r.get("version").and_then(Value::as_str).map(str::to_string);
                let path = version
                    .as_deref()
                    .filter(|v| plain_name(v) && plain_name(&name) && plain_name(&market))
                    .map(|v| home.join("plugins").join("cache").join(&market).join(&name).join(v))
                    .filter(|p| p.is_dir())
                    .map(|p| p.to_string_lossy().to_string());
                Some(InstalledPlugin {
                    catalog_id: catalog_id_of(Cli::Codex, &market, &name),
                    enabled: r.get("enabled").and_then(Value::as_bool).unwrap_or(true),
                    scope: "user".into(),
                    mcp: vec![],
                    path,
                    version,
                    id,
                    name,
                    marketplace: market,
                })
            })
            .collect(),
    )
}

/// The names in `plugin marketplace list --json`: Claude prints an array of
/// `{name, …}`, Codex `{marketplaces: [{name, …}]}`.
fn parse_markets(out: &str) -> Option<Vec<String>> {
    let v: Value = serde_json::from_str(out.trim()).ok()?;
    let rows = v.as_array().or_else(|| v.get("marketplaces").and_then(Value::as_array))?;
    Some(rows.iter().filter_map(|r| r.get("name").and_then(Value::as_str).map(str::to_string)).collect())
}

/// The id `plugin` installs under on this account: the first of the
/// marketplace's names that the account's `plugin list --available --json`
/// pairs with it (both CLIs print `{installed: […], available: [{pluginId,
/// name, marketplaceName}]}`; Claude's installed rows carry `id`).
fn find_available(out: &str, m: &Market, plugin: &str) -> Option<String> {
    let v: Value = serde_json::from_str(out.trim()).ok()?;
    let rows: Vec<&Value> = ["available", "installed"]
        .iter()
        .filter_map(|k| v.get(*k).and_then(Value::as_array))
        .flatten()
        .collect();
    let id_of = |r: &Value| r.get("pluginId").or_else(|| r.get("id")).and_then(Value::as_str).map(str::to_string);
    for name in m.names() {
        for r in &rows {
            let Some(id) = id_of(r) else { continue };
            let (n, mk) = id.rsplit_once('@').unwrap_or(("", ""));
            let row_name = r.get("name").and_then(Value::as_str).unwrap_or(n);
            let row_market = r.get("marketplaceName").and_then(Value::as_str).unwrap_or(mk);
            if row_name == plugin && row_market == name && plain_id(&id) {
                return Some(id);
            }
        }
    }
    None
}

/// Whether the account already sees Codex's remote catalog (a ChatGPT
/// sign-in): then the git sync never runs and warming up can't help.
fn sees_remote_catalog(out: &str) -> bool {
    out.contains("\"openai-curated-remote\"")
}

/// Codex fetches its curated catalog only in its own startup sync, which a
/// `codex app-server` started as the account runs in the background (no
/// request needed; stdin held open so it doesn't stop at once). Waits until
/// the sync writes `$CODEX_HOME/.tmp/plugins.sha` anew, within `WARM_CAP`,
/// then stops the server and its group. False when nothing new arrived.
fn warm_up(bin: &Path, home: &Path, profile: &Profile, settings: &Settings) -> bool {
    let sha = home.join(".tmp").join("plugins.sha");
    let stamp = |p: &Path| std::fs::metadata(p).and_then(|m| m.modified()).ok();
    let before = stamp(&sha);
    let mut cmd = command(bin, profile, settings, &argv(&["app-server"]));
    cmd.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
    let Ok(mut child) = cmd.spawn() else { return false };
    let _hold = child.stdin.take();
    let deadline = Instant::now() + WARM_CAP;
    let fresh = loop {
        let now = stamp(&sha);
        if now.is_some() && now != before {
            break true;
        }
        if Instant::now() >= deadline || matches!(child.try_wait(), Ok(Some(_))) {
            break false;
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    crate::kill_tree_hard(child.id());
    let _ = child.kill();
    let _ = child.wait();
    fresh
}

/// One line of a CLI's message, without colour codes or control characters,
/// cut at 300 characters.
fn one_line(s: &str) -> String {
    let flat: String = crate::strip_ansi(s.trim()).chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let flat = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > 300 {
        flat.chars().take(299).collect::<String>() + "…"
    } else {
        flat
    }
}

/// The verdict of a `--json` run. Claude prints one result line (the last JSON
/// line of stdout): `outcome` "ok" | "failed", a `message`, and for a plugin
/// that installs by running a command, that command to be confirmed — which
/// Renviel never does. Codex prints its result object on success and `Error:
/// …` on stderr with a non-zero exit.
fn verdict(cli: Cli, out: &Output) -> Result<(), String> {
    match cli {
        Cli::Claude => {
            let line = out.stdout.lines().rev().find(|l| l.trim_start().starts_with('{'));
            let v: Option<Value> = line.and_then(|l| serde_json::from_str(l).ok());
            match v {
                Some(v) => {
                    if v.get("shownCommand").is_some() {
                        return Err("plugin:command".into());
                    }
                    if v.get("outcome").and_then(Value::as_str) == Some("ok") && out.success {
                        return Ok(());
                    }
                    let msg = v.get("message").and_then(Value::as_str).map(one_line).unwrap_or_default();
                    Err(format!("plugin:failed:{}", if msg.is_empty() { fallback(out) } else { msg }))
                }
                None if out.success => Ok(()),
                None => Err(format!("plugin:failed:{}", fallback(out))),
            }
        }
        Cli::Codex => {
            if out.success {
                Ok(())
            } else {
                Err(format!("plugin:failed:{}", fallback(out)))
            }
        }
    }
}

/// The last thing a failed CLI said (stderr first), as one line.
fn fallback(out: &Output) -> String {
    let pick = |s: &str| s.lines().rev().map(str::trim).find(|l| !l.is_empty()).map(|l| one_line(l.trim_start_matches("Error:").trim_start_matches('✘')));
    pick(&out.stderr).or_else(|| pick(&out.stdout)).filter(|s| !s.is_empty()).unwrap_or_else(|| "the CLI stopped without saying why".into())
}

#[derive(Debug, Default)]
struct Output {
    success: bool,
    stdout: String,
    stderr: String,
}

/// The account's CLI set up like a turn's process: its home and env
/// (`engine::cli_env_ops`, no endpoint token — nothing here calls a model), in
/// Renviel's data folder, in its own process group, no console window.
fn command(bin: &Path, profile: &Profile, settings: &Settings, args: &[String]) -> std::process::Command {
    let mut cmd = engine::base_std_command(bin);
    cmd.args(args);
    for op in engine::cli_env_ops_with(profile, settings, None) {
        match op {
            engine::EnvOp::Set(k, v) => {
                cmd.env(k, v);
            }
            engine::EnvOp::Remove(k) => {
                cmd.env_remove(k);
            }
        }
    }
    if profile.provider == Provider::Claude {
        // an inherited override would point the CLI's keychain item elsewhere
        cmd.env_remove("CLAUDE_SECURESTORAGE_CONFIG_DIR");
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // not the folder the app was started from: its project settings and
    // marketplaces aren't the account's
    engine::pin_to_app_dir(&mut cmd);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    engine::no_console_window_std(&mut cmd);
    cmd
}

/// Runs `cmd` to its end within `cap` (the whole group is killed past it).
fn run(mut cmd: std::process::Command, cap: Duration) -> Result<Output, String> {
    let mut child = cmd.spawn().map_err(|e| format!("plugin:failed:{e}"))?;
    let reader = |r: Option<Box<dyn Read + Send>>| {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(r) = r {
                let _ = r.take(OUT_CAP).read_to_end(&mut buf);
            }
            let _ = tx.send(buf);
        });
        rx
    };
    let out_rx = reader(child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>));
    let err_rx = reader(child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>));
    let deadline = Instant::now() + cap;
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                crate::kill_tree_hard(child.id());
                let _ = child.kill();
                let _ = child.wait();
                return Err("plugin:timeout".into());
            }
        }
    };
    // something the CLI left running may hold a pipe: a short grace, never a wait
    let text = |rx: std::sync::mpsc::Receiver<Vec<u8>>| rx.recv_timeout(Duration::from_secs(2)).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    Ok(Output { success, stdout: text(out_rx), stderr: text(err_rx) })
}

/// What `profile`'s CLI needs before any plugin command: a CLI with plugins,
/// an isolated home of its own (never the person's real `~/.claude`), the
/// binary.
fn prepare(profile: &Profile, settings: &Settings) -> Result<(Cli, PathBuf, PathBuf, crate::installer::CliUse), String> {
    let cli = Cli::of(profile.provider).ok_or_else(|| format!("plugin:unsupported:{}", profile.provider.as_str()))?;
    let home = profile.home_dir.clone().ok_or_else(|| "plugin:no-home".to_string())?;
    let bin = engine::resolve_binary(profile.provider, settings).ok_or_else(|| format!("plugin:cli-missing:{}", profile.provider.as_str()))?;
    // counted while the plugin command runs: a CLI update waits for it
    let held = crate::installer::use_cli(profile.provider)?;
    Ok((cli, home, bin, held))
}

fn list_with(cli: Cli, bin: &Path, home: &Path, profile: &Profile, settings: &Settings) -> Result<Vec<InstalledPlugin>, String> {
    let out = run(command(bin, profile, settings, &cli.list_args()), LIST_CAP)?;
    if !out.success {
        return Err(format!("plugin:failed:{}", fallback(&out)));
    }
    let list = match cli {
        Cli::Claude => parse_claude_list(&out.stdout),
        Cli::Codex => parse_codex_list(&out.stdout, home),
    };
    let mut list = list.ok_or_else(|| "plugin:unreadable".to_string())?;
    list.sort_by(|a, b| a.name.cmp(&b.name).then(a.marketplace.cmp(&b.marketplace)));
    Ok(list)
}

/// What one account's CLI lists as installed.
pub fn list(profile: &Profile, settings: &Settings) -> Result<Vec<InstalledPlugin>, String> {
    let (cli, home, bin, _cli_use) = prepare(profile, settings)?;
    list_with(cli, &bin, &home, profile, settings)
}

/// Installs a catalog plugin (by id) into one account: its marketplace is
/// added first when the account doesn't know it yet, then the CLI installs.
pub fn install(profile: &Profile, settings: &Settings, id: &str) -> Result<Vec<InstalledPlugin>, String> {
    let c = catalog();
    let e = c.plugins.iter().find(|e| e.id == id).ok_or_else(|| format!("plugin:unknown:{id}"))?;
    let m = c.markets.get(&e.market).ok_or_else(|| format!("plugin:unknown:{id}"))?;
    install_entry(profile, settings, e, m)
}

fn install_entry(profile: &Profile, settings: &Settings, e: &Entry, m: &Market) -> Result<Vec<InstalledPlugin>, String> {
    let (cli, home, bin, _cli_use) = prepare(profile, settings)?;
    if m.cli != cli.as_str() {
        return Err(format!("plugin:wrong-cli:{}", profile.provider.as_str()));
    }
    if !plain_name(&e.name) || !plain_name(&m.name) {
        return Err("plugin:bad-id".into());
    }
    // fetching a marketplace or a plugin may run git: on a Mac without the
    // developer tools that is a system dialog, not a clone
    if !crate::checkpoint::available() {
        return Err("plugin:git".into());
    }
    let _files = engine::account_files_lock(&profile.id);
    let known = run(command(&bin, profile, settings, &cli.markets_args()), LIST_CAP)?;
    let names = if known.success { parse_markets(&known.stdout).unwrap_or_default() } else { vec![] };
    if !names.iter().any(|n| n == &m.name) {
        if let Some(args) = cli.add_market_args(m) {
            let out = run(command(&bin, profile, settings, &args), MARKET_CAP)?;
            verdict(cli, &out)?;
        }
    }
    let id = resolve_id(cli, &bin, &home, profile, settings, e, m)?;
    let out = run(command(&bin, profile, settings, &cli.install_args(&id)), INSTALL_CAP)?;
    verdict(cli, &out)?;
    list_with(cli, &bin, &home, profile, settings)
}

/// The account's id for `e` (`find_available`). Codex's curated catalog may
/// not have arrived yet on this account: one warm-up, then a second look.
/// Claude's marketplace is added just before, so a miss there is the CLI's
/// own "not found", which the install reports in its words.
fn resolve_id(cli: Cli, bin: &Path, home: &Path, profile: &Profile, settings: &Settings, e: &Entry, m: &Market) -> Result<String, String> {
    let look = || -> Result<(Option<String>, String), String> {
        let out = run(command(bin, profile, settings, &cli.available_args()), MARKET_CAP)?;
        Ok((if out.success { find_available(&out.stdout, m, &e.name) } else { None }, out.stdout))
    };
    let (found, out) = look()?;
    if let Some(id) = found {
        return Ok(id);
    }
    if cli == Cli::Claude || m.add.is_some() {
        return Ok(format!("{}@{}", e.name, m.name));
    }
    if !sees_remote_catalog(&out) && warm_up(bin, home, profile, settings) {
        if let (Some(id), _) = look()? {
            return Ok(id);
        }
    }
    Err(format!("plugin:not-in-catalog:{}", e.name))
}

/// The largest manifest read for its dependencies.
const MANIFEST_CAP: u64 = 256 * 1024;

/// The plugins a Claude plugin's manifest (`.claude-plugin/plugin.json` in its
/// copy) says it needs, as `name@marketplace` ids. Claude 2.1.33x takes `name`
/// (the dependent's own marketplace), `name@market`, either with a trailing
/// `@^range`, or `{name, marketplace?}` (undocumented, may change).
fn manifest_deps(dir: &Path, market: &str) -> Vec<String> {
    let file = dir.join(".claude-plugin").join("plugin.json");
    let Ok(f) = std::fs::File::open(&file) else { return vec![] };
    let mut text = String::new();
    if f.take(MANIFEST_CAP).read_to_string(&mut text).is_err() {
        return vec![];
    }
    let Ok(v) = serde_json::from_str::<Value>(&text) else { return vec![] };
    let Some(list) = v.get("dependencies").and_then(Value::as_array) else { return vec![] };
    list.iter()
        .filter_map(|d| {
            let (name, m) = match d {
                Value::String(s) => {
                    let s = match s.rfind("@^") {
                        Some(i) => &s[..i],
                        None => s.as_str(),
                    };
                    match s.split_once('@') {
                        Some((n, m)) => (n.to_string(), m.to_string()),
                        None => (s.to_string(), market.to_string()),
                    }
                }
                Value::Object(o) => (
                    o.get("name")?.as_str()?.to_string(),
                    o.get("marketplace").and_then(Value::as_str).unwrap_or(market).to_string(),
                ),
                _ => return None,
            };
            (plain_name(&name) && plain_name(&m)).then(|| format!("{name}@{m}"))
        })
        .collect()
}

/// The installed plugins that need `id` (their names). Claude removes a
/// needed plugin anyway and only warns ("required by …"), which the JSON
/// answer drops: the person is asked first.
fn dependents(list: &[InstalledPlugin], id: &str) -> Vec<String> {
    let mut out: Vec<String> = list
        .iter()
        .filter(|p| p.id != id)
        .filter(|p| p.path.as_deref().is_some_and(|d| manifest_deps(Path::new(d), &p.marketplace).iter().any(|x| x == id)))
        .map(|p| p.name.clone())
        .collect();
    out.sort();
    out.dedup();
    out
}

/// Removes a plugin the account's CLI lists (any of the account's own, not
/// one an organisation manages), through the CLI. One another installed
/// plugin needs is refused with `plugin:required-by:<names>` unless `force`
/// (the person said yes to removing it anyway).
pub fn remove(profile: &Profile, settings: &Settings, id: &str, force: bool) -> Result<Vec<InstalledPlugin>, String> {
    if !plain_id(id) {
        return Err("plugin:bad-id".into());
    }
    let (cli, home, bin, _cli_use) = prepare(profile, settings)?;
    let _files = engine::account_files_lock(&profile.id);
    let now = list_with(cli, &bin, &home, profile, settings)?;
    match now.iter().find(|p| p.id == id) {
        None => return Err(format!("plugin:not-listed:{id}")),
        Some(p) if p.scope != "user" => return Err(format!("plugin:managed:{id}")),
        Some(_) => {}
    }
    if cli == Cli::Claude && !force {
        let need = dependents(&now, id);
        if !need.is_empty() {
            return Err(format!("plugin:required-by:{}", need.join(", ")));
        }
    }
    let out = run(command(&bin, profile, settings, &cli.remove_args(id)), REMOVE_CAP)?;
    verdict(cli, &out)?;
    list_with(cli, &bin, &home, profile, settings)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn installed(id: &str, path: Option<&Path>) -> InstalledPlugin {
        let (name, market) = id.rsplit_once('@').unwrap();
        InstalledPlugin {
            id: id.into(),
            name: name.into(),
            marketplace: market.into(),
            version: None,
            enabled: true,
            scope: "user".into(),
            catalog_id: None,
            mcp: vec![],
            path: path.map(|p| p.to_string_lossy().into_owned()),
        }
    }

    #[test]
    fn a_needed_plugin_names_who_needs_it() {
        let root = std::env::temp_dir().join(format!("rv-plugin-deps-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let write = |name: &str, manifest: &str| {
            let d = root.join(name);
            std::fs::create_dir_all(d.join(".claude-plugin")).unwrap();
            std::fs::write(d.join(".claude-plugin/plugin.json"), manifest).unwrap();
            d
        };
        // the four shapes Claude 2.1.332 takes
        let kit = write("kit", r#"{"name":"kit","dependencies":["base"]}"#);
        let pro = write("pro", r#"{"name":"pro","dependencies":["base@m1@^1.2","other@m2"]}"#);
        let obj = write("obj", r#"{"name":"obj","dependencies":[{"name":"base","marketplace":"m1"},{"name":"x"}, 5, "--flag"]}"#);
        let elsewhere = write("far", r#"{"name":"far","dependencies":["base"]}"#);
        let bad = write("bad", "not json");
        let base = write("base", r#"{"name":"base"}"#);
        assert_eq!(manifest_deps(&kit, "m1"), vec!["base@m1"]);
        assert_eq!(manifest_deps(&pro, "m1"), vec!["base@m1", "other@m2"]);
        assert_eq!(manifest_deps(&obj, "m1"), vec!["base@m1", "x@m1"]);
        assert!(manifest_deps(&bad, "m1").is_empty());
        let list = vec![
            installed("base@m1", Some(&base)),
            installed("kit@m1", Some(&kit)),
            installed("pro@m1", Some(&pro)),
            installed("obj@m1", Some(&obj)),
            // "base" unqualified from another marketplace is that marketplace's base
            installed("far@m2", Some(&elsewhere)),
            installed("bad@m1", Some(&bad)),
            installed("nopath@m1", None),
        ];
        assert_eq!(dependents(&list, "base@m1"), vec!["kit", "obj", "pro"]);
        assert!(dependents(&list, "kit@m1").is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_catalog_is_well_formed() {
        let c = catalog();
        assert!(!c.plugins.is_empty());
        let mut ids = std::collections::HashSet::new();
        for e in &c.plugins {
            assert!(ids.insert(e.id.clone()), "{} twice", e.id);
            assert!(plain_name(&e.name), "{}: {}", e.id, e.name);
            let m = c.markets.get(&e.market).unwrap_or_else(|| panic!("{}: market {}", e.id, e.market));
            assert!(matches!(m.cli.as_str(), "claude" | "codex"), "{}", e.id);
            assert!(plain_id(&format!("{}@{}", e.name, m.name)), "{}", e.id);
            // one plugin of one marketplace is one catalog entry, so a listed
            // install maps back to exactly one entry
            assert_eq!(catalog_id_of(if m.cli == "claude" { Cli::Claude } else { Cli::Codex }, &m.name, &e.name).as_deref(), Some(e.id.as_str()));
        }
        for (k, m) in &c.markets {
            assert!(plain_name(&m.name), "{k}");
            if let Some(src) = &m.add {
                // a source is never read as an option, and carries no spaces
                assert!(!src.starts_with('-') && !src.chars().any(char::is_whitespace), "{k}: {src}");
            }
            if let Some(r) = &m.git_ref {
                assert!(m.cli == "codex" && !r.starts_with('-'), "{k}: --ref is Codex's");
            }
        }
    }

    #[test]
    fn ids_are_plain_tokens() {
        for ok in ["frontend-design@claude-plugins-official", "a@b", "x.y_z@m-1"] {
            assert!(plain_id(ok), "{ok}");
        }
        for bad in ["", "@m", "x@", "-x@m", "x@-m", "x y@m", "x@m/n", "../x@m", "x@m@", "--scope@user", "x;rm@m"] {
            assert!(!plain_id(bad), "{bad}");
        }
    }

    /// Captured from claude 2.1.289 (a throwaway config dir, a local marketplace).
    #[test]
    fn reads_claudes_list_and_verdicts() {
        let out = r#"[
  {
    "id": "hello@probe-market",
    "version": "1.0.0",
    "scope": "user",
    "enabled": true,
    "installPath": "/tmp/claude/plugins/cache/probe-market/hello/1.0.0",
    "readFromFolder": "/tmp/market/plugins/hello",
    "installedAt": "2026-10-21T23:01:50.927Z",
    "lastUpdated": "2026-10-21T23:01:50.927Z",
    "mcpServers": {"hello-mcp": {"command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/server.js"]}},
    "projectEnabled": false
  }
]"#;
        let list = parse_claude_list(out).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "hello@probe-market");
        assert_eq!((list[0].name.as_str(), list[0].marketplace.as_str()), ("hello", "probe-market"));
        assert_eq!(list[0].mcp, vec!["hello-mcp".to_string()]);
        assert!(list[0].enabled && list[0].scope == "user" && list[0].catalog_id.is_none());
        // captured from claude 2.1.358, a new account
        let own = r#"[{"id": "cc-plugin-verbs@builtin", "version": "unknown", "scope": "user", "enabled": true, "displayName": "Spinner verbs", "category": "interface", "defaultEnabled": true}]"#;
        assert_eq!(parse_claude_list(own).unwrap(), vec![], "the CLI's own parts aren't installed plugins");
        assert_eq!(parse_claude_list("[]").unwrap(), vec![]);
        assert!(parse_claude_list("not json").is_none());

        let ok = Output { success: true, stdout: r#"{"command":"install","outcome":"ok","plugin":"hello@probe-market","pluginId":"hello@probe-market","scope":"user","message":"Successfully installed plugin: hello@probe-market (scope: user)"}"#.into(), stderr: String::new() };
        assert!(verdict(Cli::Claude, &ok).is_ok());
        let failed = Output {
            success: false,
            stdout: r#"{"command":"install","outcome":"failed","plugin":"nope@probe-market","scope":"user","message":"Plugin \"nope\" not found in marketplace \"probe-market\".","failureCode":"not_found"}"#.into(),
            stderr: "✘ Failed to install plugin \"nope@probe-market\"".into(),
        };
        assert_eq!(verdict(Cli::Claude, &failed).unwrap_err(), "plugin:failed:Plugin \"nope\" not found in marketplace \"probe-market\".");
        // a plugin that installs by running a command is never accepted
        let cmd = Output { success: false, stdout: r#"{"command":"install","outcome":"failed","shownCommand":{"command":"npx x","sha256":"ab"}}"#.into(), stderr: String::new() };
        assert_eq!(verdict(Cli::Claude, &cmd).unwrap_err(), "plugin:command");
        // marketplace list: an array of objects
        assert_eq!(parse_markets(r#"[{"name":"probe-market","source":"directory"}]"#).unwrap(), vec!["probe-market".to_string()]);
    }

    /// Captured from codex-cli 0.160.0 (a throwaway CODEX_HOME, a local marketplace).
    #[test]
    fn reads_codexs_list_and_verdicts() {
        let home = std::env::temp_dir().join(format!("renviel-plugins-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(home.join("plugins/cache/probe-market/hello/1.0.0")).unwrap();
        let out = r#"{
  "installed": [
    {
      "pluginId": "hello@probe-market",
      "name": "hello",
      "marketplaceName": "probe-market",
      "version": "1.0.0",
      "installed": true,
      "enabled": true,
      "source": {"source": "local", "path": "/tmp/market/plugins/hello"},
      "marketplaceSource": {"sourceType": "local", "source": "/tmp/market"},
      "installPolicy": "AVAILABLE",
      "authPolicy": "ON_INSTALL"
    }
  ],
  "available": []
}"#;
        let list = parse_codex_list(out, &home).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "hello@probe-market");
        assert_eq!(list[0].path.as_deref(), Some(home.join("plugins").join("cache").join("probe-market").join("hello").join("1.0.0").to_string_lossy().as_ref()));
        assert_eq!(parse_codex_list(r#"{"installed": [], "available": []}"#, &home).unwrap(), vec![]);
        assert_eq!(parse_markets(r#"{"marketplaces": [{"name": "probe-market", "root": "/tmp/m"}]}"#).unwrap(), vec!["probe-market".to_string()]);
        let failed = Output { success: false, stdout: String::new(), stderr: "Error: plugin `nope` was not found in marketplace `probe-market`\n".into() };
        assert_eq!(verdict(Cli::Codex, &failed).unwrap_err(), "plugin:failed:plugin `nope` was not found in marketplace `probe-market`");
        let _ = std::fs::remove_dir_all(&home);
    }

    /// `plugin list --available --json` as both CLIs printed it (claude
    /// 2.1.289 with the official marketplace; codex-cli 0.160.0 after its
    /// curated sync on an account without a ChatGPT sign-in).
    #[test]
    fn finds_the_accounts_own_id_for_an_entry() {
        let codex = Market { name: "openai-curated".into(), aliases: vec!["openai-curated-remote".into(), "openai-api-curated".into()], cli: "codex".into(), add: None, git_ref: None };
        let out = r#"{"installed": [], "available": [
          {"pluginId": "game-studio@openai-api-curated", "name": "game-studio", "marketplaceName": "openai-api-curated", "version": null, "installed": false, "enabled": false},
          {"pluginId": "superpowers@openai-api-curated", "name": "superpowers", "marketplaceName": "openai-api-curated", "version": null, "installed": false, "enabled": false}
        ]}"#;
        assert_eq!(find_available(out, &codex, "superpowers").as_deref(), Some("superpowers@openai-api-curated"));
        assert_eq!(find_available(out, &codex, "expo"), None);
        assert!(!sees_remote_catalog(out));
        // a ChatGPT sign-in lists the remote catalog; its id wins over nothing
        let remote = r#"{"installed": [], "available": [{"pluginId": "superpowers@openai-curated-remote", "name": "superpowers", "marketplaceName": "openai-curated-remote"}]}"#;
        assert_eq!(find_available(remote, &codex, "superpowers").as_deref(), Some("superpowers@openai-curated-remote"));
        assert!(sees_remote_catalog(remote));
        // the same name in a marketplace that isn't the entry's is never taken
        let other = r#"{"installed": [], "available": [{"pluginId": "superpowers@someone-else", "name": "superpowers", "marketplaceName": "someone-else"}]}"#;
        assert_eq!(find_available(other, &codex, "superpowers"), None);
        let claude = Market { name: "claude-plugins-official".into(), aliases: vec![], cli: "claude".into(), add: Some("anthropics/claude-plugins-official".into()), git_ref: None };
        let out = r#"{"installed": [{"id": "code-review@claude-plugins-official", "version": "1.0.0", "scope": "user", "enabled": true}],
          "available": [{"pluginId": "frontend-design@claude-plugins-official", "name": "frontend-design", "description": "x", "marketplaceName": "claude-plugins-official", "version": "1.0.0", "source": "./plugins/frontend-design"}]}"#;
        assert_eq!(find_available(out, &claude, "frontend-design").as_deref(), Some("frontend-design@claude-plugins-official"));
        assert_eq!(find_available(out, &claude, "code-review").as_deref(), Some("code-review@claude-plugins-official"), "an installed one too");
        // a listed id that isn't a plain token is never passed on
        let odd = r#"{"available": [{"pluginId": "-x@claude-plugins-official", "name": "-x", "marketplaceName": "claude-plugins-official"}]}"#;
        assert_eq!(find_available(odd, &claude, "-x"), None);
    }

    #[test]
    fn the_commands_are_fixed_argv() {
        let m = Market { name: "m".into(), aliases: vec![], cli: "codex".into(), add: Some("openai/plugins".into()), git_ref: Some("abc".into()) };
        assert_eq!(Cli::Codex.add_market_args(&m).unwrap(), argv(&["plugin", "marketplace", "add", "openai/plugins", "--json", "--ref", "abc"]));
        let builtin = Market { add: None, ..m.clone() };
        assert!(Cli::Codex.add_market_args(&builtin).is_none(), "a marketplace the CLI keeps itself is never added");
        let cm = Market { name: "m".into(), aliases: vec![], cli: "claude".into(), add: Some("owner/repo#abc".into()), git_ref: None };
        assert_eq!(Cli::Claude.add_market_args(&cm).unwrap(), argv(&["plugin", "marketplace", "add", "owner/repo#abc", "--json"]));
        assert_eq!(Cli::Claude.install_args("x@m"), argv(&["plugin", "install", "x@m", "--scope", "user", "--json"]));
        assert_eq!(Cli::Codex.remove_args("x@m"), argv(&["plugin", "remove", "x@m", "--json"]));
        // never the switch that would accept a marketplace's install command
        for a in [Cli::Claude.install_args("x@m"), Cli::Claude.remove_args("x@m")] {
            assert!(!a.iter().any(|s| s == "-y" || s == "--yes" || s.starts_with("--accept-command")));
        }
    }

    fn profile(provider: Provider, home: &Path) -> Profile {
        Profile {
            id: "probe".into(),
            provider,
            label: "probe".into(),
            home_dir: Some(home.to_path_buf()),
            account_hint: None,
            auth_kind: None,
            quota: None,
            plan_type: None,
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        }
    }

    /// The real network and the real catalog: a throwaway Claude account adds
    /// Anthropic's official marketplace and installs a catalog entry through
    /// `install` (by id, as the window does), lists it, removes it. Needs
    /// `RENVIEL_CLAUDE_BIN`. `cargo test plugins -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_claude_installs_from_the_official_marketplace() {
        let Ok(bin) = std::env::var("RENVIEL_CLAUDE_BIN") else {
            eprintln!("RENVIEL_CLAUDE_BIN unset: skipped");
            return;
        };
        let home = std::env::temp_dir().join(format!("renviel-plugins-net-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&home).unwrap();
        let p = profile(Provider::Claude, &home);
        let mut settings = Settings::default();
        settings.bins.insert("claude".into(), bin);
        let after = install(&p, &settings, "claude-frontend-design").unwrap();
        let row = after.iter().find(|x| x.id == "frontend-design@claude-plugins-official").expect("listed");
        assert_eq!(row.catalog_id.as_deref(), Some("claude-frontend-design"));
        assert!(row.enabled && row.scope == "user");
        assert!(row.path.as_deref().is_some_and(|d| Path::new(d).join("skills").is_dir()), "{:?}", row.path);
        // a second entry of the same marketplace doesn't add it again
        let more = install(&p, &settings, "claude-commit-commands").unwrap();
        assert_eq!(more.len(), 2);
        assert_eq!(remove(&p, &settings, "frontend-design@claude-plugins-official", false).unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&home);
    }

    /// The real network and Codex's curated catalog on an account without a
    /// ChatGPT sign-in (`openai-api-curated`): the new account has no catalog,
    /// so `install` warms Codex up (its own startup sync), finds the account's
    /// id for the entry, installs it, lists it as the catalog entry and
    /// removes it. Needs `RENVIEL_CODEX_BIN`. Not covered: a ChatGPT account,
    /// whose list is OpenAI's remote catalog (`openai-curated-remote`).
    #[test]
    #[ignore]
    fn real_codex_installs_from_its_curated_catalog() {
        let Ok(bin) = std::env::var("RENVIEL_CODEX_BIN") else {
            eprintln!("RENVIEL_CODEX_BIN unset: skipped");
            return;
        };
        let home = std::env::temp_dir().join(format!("renviel-plugins-codex-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&home).unwrap();
        let p = profile(Provider::Codex, &home);
        let mut settings = Settings::default();
        settings.bins.insert("codex".into(), bin);
        let after = install(&p, &settings, "codex-superpowers").unwrap();
        assert!(home.join(".tmp/plugins.sha").is_file(), "the warm-up synced the catalog");
        let row = after.iter().find(|x| x.name == "superpowers").expect("listed");
        assert_eq!(row.marketplace, "openai-api-curated");
        assert_eq!(row.catalog_id.as_deref(), Some("codex-superpowers"));
        assert!(row.path.as_deref().is_some_and(|d| Path::new(d).join("skills/brainstorming/SKILL.md").is_file()), "{:?}", row.path);
        // the catalog is there now: a second entry needs no warm-up
        let t = Instant::now();
        let more = install(&p, &settings, "codex-temporal").unwrap();
        assert_eq!(more.len(), 2);
        assert!(t.elapsed() < Duration::from_secs(20), "{:?}", t.elapsed());
        assert_eq!(remove(&p, &settings, &row.id, false).unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&home);
    }

    /// The real CLIs, offline: a local marketplace with one plugin (a command,
    /// a skill, an agent, a hook, an MCP server) goes into a throwaway account
    /// through `install_entry`, shows in `list`, and `remove` takes it out.
    /// `RENVIEL_CLAUDE_BIN` / `RENVIEL_CODEX_BIN` name the binaries (both are
    /// skipped when unset). `cargo test plugins -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_clis_install_list_and_remove() {
        let root = std::env::temp_dir().join(format!("renviel-plugins-real-{}", uuid::Uuid::new_v4().simple()));
        let market = root.join("market");
        let plugin = market.join("plugins/hello");
        for d in [".claude-plugin", "commands", "skills/greet", "agents", "hooks"] {
            std::fs::create_dir_all(plugin.join(d)).unwrap();
        }
        std::fs::create_dir_all(market.join(".claude-plugin")).unwrap();
        std::fs::write(
            market.join(".claude-plugin/marketplace.json"),
            r#"{"name":"probe-market","owner":{"name":"Probe"},"plugins":[{"name":"hello","source":"./plugins/hello","description":"A probe plugin","version":"1.0.0"}]}"#,
        )
        .unwrap();
        std::fs::write(plugin.join(".claude-plugin/plugin.json"), r#"{"name":"hello","version":"1.0.0","description":"A probe plugin"}"#).unwrap();
        std::fs::write(plugin.join("commands/hi.md"), "---\ndescription: Say hello\n---\nSay hello\n").unwrap();
        std::fs::write(plugin.join("skills/greet/SKILL.md"), "---\nname: greet\ndescription: Greets\n---\n# Greet\n").unwrap();
        std::fs::write(plugin.join("agents/greeter.md"), "---\nname: greeter\ndescription: Greets\n---\nYou greet.\n").unwrap();
        std::fs::write(plugin.join("hooks/hooks.json"), r#"{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"echo hi"}]}]}}"#).unwrap();
        std::fs::write(plugin.join(".mcp.json"), r#"{"mcpServers":{"hello-mcp":{"command":"node","args":["server.js"]}}}"#).unwrap();

        for (provider, var) in [(Provider::Claude, "RENVIEL_CLAUDE_BIN"), (Provider::Codex, "RENVIEL_CODEX_BIN")] {
            let Ok(bin) = std::env::var(var) else {
                eprintln!("{var} unset: {provider:?} skipped");
                continue;
            };
            let home = root.join(provider.as_str());
            std::fs::create_dir_all(&home).unwrap();
            let p = profile(provider, &home);
            let mut settings = Settings::default();
            settings.bins.insert(provider.as_str().to_string(), bin);
            let m = Market { name: "probe-market".into(), aliases: vec![], cli: provider.as_str().into(), add: Some(market.to_string_lossy().to_string()), git_ref: None };
            let e = Entry { id: "probe".into(), market: "probe".into(), name: "hello".into() };
            assert_eq!(list(&p, &settings).unwrap(), vec![], "{provider:?}: a new account has none");
            // Codex keeps its plugins in the config.toml Renviel writes its MCP
            // block into: both must survive each other's writes
            let toml = home.join("config.toml");
            let server = serde_json::json!({"command": "node", "args": ["probe.js"]});
            if provider == Provider::Codex {
                engine::sync_codex_config(&toml, &[("probe-mcp".to_string(), &server)]).unwrap();
            }
            let after = install_entry(&p, &settings, &e, &m).unwrap();
            if provider == Provider::Codex {
                let text = std::fs::read_to_string(&toml).unwrap();
                assert!(text.contains("[mcp_servers.\"probe-mcp\"]") && text.contains("[plugins.\"hello@probe-market\"]"), "{text}");
                // Renviel's next write (another server list) keeps the CLI's tables
                engine::sync_codex_config(&toml, &[("probe-two".to_string(), &server)]).unwrap();
                let text = std::fs::read_to_string(&toml).unwrap();
                assert!(text.contains("[plugins.\"hello@probe-market\"]") && text.contains("[marketplaces.probe-market]"), "{text}");
                assert!(text.contains("probe-two") && !text.contains("probe-mcp"), "{text}");
                assert_eq!(list(&p, &settings).unwrap().len(), 1, "the CLI still reads the file");
            }
            assert_eq!(after.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), vec!["hello@probe-market"], "{provider:?}");
            assert!(after[0].enabled, "{provider:?}");
            assert!(after[0].path.as_deref().is_some_and(|d| Path::new(d).join("skills/greet/SKILL.md").is_file()), "{provider:?}: {:?}", after[0].path);
            if provider == Provider::Claude {
                assert_eq!(after[0].mcp, vec!["hello-mcp".to_string()]);
            }
            // installing again is no error
            install_entry(&p, &settings, &e, &m).unwrap();
            // an id the account doesn't hold is refused before the CLI runs
            assert!(remove(&p, &settings, "nope@probe-market", false).unwrap_err().starts_with("plugin:not-listed"));
            assert_eq!(remove(&p, &settings, "hello@probe-market", false).unwrap(), vec![], "{provider:?}");
            // a plugin the marketplace doesn't hold: the CLI's own words
            let missing = Entry { name: "nope".into(), ..e.clone() };
            let err = install_entry(&p, &settings, &missing, &m).unwrap_err();
            assert!(err.starts_with("plugin:failed:") && err.contains("nope"), "{provider:?}: {err}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
