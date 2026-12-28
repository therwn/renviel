//! Keeping the provider CLIs current, without the person having to.
//!
//! Renviel runs the CLIs headless, and headless runs don't update themselves
//! (Codex's `exec` / app-server have no update check; Claude's `-p` made no
//! version request in a probe), so a copy only ever used through Renviel would
//! stay old. What happens depends on where the binary came from (`method`);
//! the person's own copy is never updated silently:
//!
//! | channel | who owns it | automatic (default on) | otherwise |
//! |---|---|---|---|
//! | **npm** — Renviel's prefix `~/.renviel/cli` | Renviel | yes | — |
//! | **own** — the vendor installer's copy (`~/.local`, `~/.grok`…) with an update command that asks nothing (`claude update`, `grok update`) | the vendor's updater | yes (the vendors' own default) | — |
//! | **script** — a vendor-script copy without such a command (amp, kiro on Windows) | the vendor | no (a full download) | one click |
//! | **npm-global** — the person's own `npm i -g` | the person | no | a notice + one click (or the command when npm can't write there) |
//! | **brew** — a Homebrew formula or cask | the person | no | a notice + one click |
//! | **none** — a Settings path override, an editor extension's copy, anything else | the person | no | nothing |
//!
//! A vendor's copy of an earlier line whose own command stays on that line
//! (`new_line`: Grok Build 1.x) keeps its updates, and the list and one notice
//! offer the current line with a button: the maker's installer runs over it.
//! Never by itself, because the accounts have to sign in again.
//!
//! Versions are read from files, never by running the CLI: a package.json
//! (npm), the version folder a vendor installer keeps (`…/claude/versions/2.1.289`),
//! the Cellar / Caskroom folder (brew). The newest comes from the npm registry
//! or Homebrew's API, cached 12 h in `~/.renviel/cli-versions.json`.
//! A version older than the one Renviel was last checked against
//! (`TESTED`) is flagged, so the person hears it before something breaks.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::installer;
use crate::model::{Provider, Settings};

/// how long a registry answer counts
pub const TTL_SECS: u64 = 12 * 3600;
/// how often an automatic run may start an own update command whose newest
/// version can't be read (grok)
pub const OWN_EVERY_SECS: u64 = 24 * 3600;
/// how often the automatic updates look again after the first pass, by the
/// wall clock (`pass_due`)
pub const PASS_EVERY_SECS: u64 = 6 * 3600;

/// The oldest version of each CLI Renviel's parsing was checked against
/// (AGENTS.md: the real-binary probes). Older = flagged, never refused.
pub const TESTED: &[(Provider, &str)] = &[
    (Provider::Claude, "2.1.278"),
    (Provider::Codex, "0.155.1"),
    (Provider::OpenCode, "1.18.31"),
    (Provider::Pi, "1.6.1"),
    (Provider::Copilot, "1.0.86"),
    (Provider::Grok, "1.0.41"),
];

/// How `p`'s CLI found at `bin` is brought up to date.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Method {
    /// the npm package in Renviel's prefix
    Npm(&'static str),
    /// the build this Renviel names, downloaded and checked by Renviel itself
    /// (Antigravity's agent): there is something newer only after an update of
    /// Renviel
    Pinned,
    /// the CLI's own update command (its binary, its arguments)
    Own(PathBuf, &'static [&'static str]),
    /// the vendor's install script again
    Script,
    /// the vendor's install script over a copy of its earlier line, on the
    /// person's click only (`new_line`; never what `method` answers)
    NewLine,
    /// the person's own global npm install: the package, the npm prefix, and
    /// whether this user can write there (else only the command is shown)
    NpmGlobal { pkg: &'static str, prefix: PathBuf, writable: bool },
    /// a Homebrew formula or cask: brew's own binary, the name, cask or not,
    /// and the version folder it runs from
    Brew { brew: PathBuf, name: String, cask: bool, version: String },
    /// not Renviel's to update
    None,
}

impl Method {
    pub fn word(&self) -> &'static str {
        match self {
            Method::Npm(_) => "npm",
            Method::Pinned => "pinned",
            Method::Own(..) => "own",
            Method::Script | Method::NewLine => "script",
            Method::NpmGlobal { .. } => "npm-global",
            Method::Brew { .. } => "brew",
            Method::None => "none",
        }
    }
    /// whether the automatic updates take this channel
    pub fn automatic(&self) -> bool {
        matches!(self, Method::Npm(_) | Method::Pinned | Method::Own(..))
    }
    /// whether "Update" can run it (else only the command is shown)
    pub fn runnable(&self) -> bool {
        match self {
            Method::NpmGlobal { writable, .. } => *writable,
            Method::None => false,
            _ => true,
        }
    }
}

/// update commands that check and install without asking (checked on this
/// Mac 2026-11-09 by their `--help`)
fn own_command(p: Provider) -> Option<&'static [&'static str]> {
    match p {
        Provider::Claude | Provider::Grok => Some(&["update"]),
        _ => None,
    }
}

/// the npm package each CLI is published as (for a copy of the person's own
/// global npm, and for the newest version of a vendor copy that has the same
/// numbers on npm). Renviel's own installs use `installer::npm_package`.
pub fn published_package(p: Provider) -> Option<&'static str> {
    installer::npm_package(p).or(match p {
        Provider::Claude => Some("@anthropic-ai/claude-code"),
        _ => None,
    })
}

/// whether `bin`, what `p` runs as (`engine::resolve_binary`), is the path
/// named in Settings
pub fn overridden(p: Provider, settings: &Settings, bin: &Path) -> bool {
    settings.bin(p).is_some_and(|b| Path::new(b) == bin)
}

/// `overridden` = the binary is the path named in Settings → Models: the
/// person's own choice, never touched
pub fn method(p: Provider, bin: Option<&Path>, overridden: bool) -> Method {
    if overridden {
        return Method::None;
    }
    let Some(bin) = bin else { return Method::None };
    let real = std::fs::canonicalize(bin).unwrap_or_else(|_| bin.to_path_buf());
    // what an npm shim or bin link runs (where the package lives): a JS file,
    // or on Windows the package's own .exe (Claude Code, OpenCode)
    let script = installer::node_script(bin).or_else(|| installer::shim_target(bin));
    method_in(p, bin, &real, script.as_deref(), &installer::cli_prefix(), dirs::home_dir().as_deref())
}

/// `method` with every input given (tests): `real` = the binary's resolved
/// path, `script` = the JS file an npm shim runs, if it is one
pub fn method_in(p: Provider, bin: &Path, real: &Path, script: Option<&Path>, prefix: &Path, home: Option<&Path>) -> Method {
    if let Some(pkg) = installer::npm_package(p) {
        if bin.starts_with(prefix) {
            return Method::Npm(pkg);
        }
    }
    if p == Provider::Antigravity {
        let ours = bin.starts_with(installer::antigravity_root(prefix));
        return if ours { Method::Pinned } else { Method::None };
    }
    // an editor extension's own copy belongs to the extension
    if real.components().any(|c| matches!(c, Component::Normal(s) if s == "extensions")) && !real.starts_with(prefix) {
        if let Some(h) = home {
            if [".vscode", ".cursor", ".windsurf", ".vscode-insiders"].iter().any(|d| real.starts_with(h.join(d))) {
                return Method::None;
            }
        }
    }
    if let Some(m) = brew_of(real) {
        return m;
    }
    if let Some(pkg) = published_package(p) {
        let entry = script.unwrap_or(real);
        if let Some(npm_prefix) = global_prefix(entry, pkg) {
            // Windows: an npm global prefix holds the package's own shim
            // (%APPDATA%\npm\<bin>.cmd); a project's node_modules does not
            let shim_here = cfg!(not(target_os = "windows")) || bin.parent() == Some(npm_prefix.as_path());
            if shim_here && !npm_prefix.starts_with(prefix) {
                let writable = can_write(&package_dir(&npm_prefix, pkg));
                return Method::NpmGlobal { pkg, prefix: npm_prefix, writable };
            }
        }
    }
    // only a copy the vendor's own installer put in place
    if let Some(args) = own_command(p) {
        // the link (`~/.local/bin/grok`) or what it points at (`~/.grok/…`)
        if in_own_dir(p, bin, home) || in_own_dir(p, real, home) {
            return Method::Own(bin.to_path_buf(), args);
        }
        return Method::None;
    }
    if installer::native_script(p).is_some() && in_script_dir(bin, home) {
        return Method::Script;
    }
    Method::None
}

/// Whether `bin` is the vendor's copy of an earlier line that its own update
/// command never leaves, so that going to the current one takes the person's
/// click: the accounts have to sign in again. Grok Build 1.x (`grok update`
/// stays on 1.x).
pub fn new_line(p: Provider, how: &Method, bin: Option<&Path>) -> bool {
    p == Provider::Grok && matches!(how, Method::Own(..)) && bin.and_then(crate::engine::is_grok_2) == Some(false)
}

/// where each vendor's native installer puts the CLI (installer.rs module doc)
fn in_own_dir(p: Provider, bin: &Path, home: Option<&Path>) -> bool {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(h) = home {
        match p {
            // claude.ai/install.sh: ~/.local/bin
            Provider::Claude => dirs.push(h.join(".local")),
            // x.ai/cli/unified/install.sh: ~/.grok/bin
            Provider::Grok => dirs.push(h.join(".grok")),
            _ => {}
        }
    }
    dirs.iter().any(|d| bin.starts_with(d))
}

/// the folders the vendor scripts install into (installer.rs's module doc)
fn in_script_dir(bin: &Path, home: Option<&Path>) -> bool {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(h) = home {
        dirs.extend([h.join(".local"), h.join(".amp"), h.join("bin")]);
    }
    #[cfg(target_os = "windows")]
    if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        dirs.push(local.join("Kiro-Cli"));
    }
    dirs.iter().any(|d| bin.starts_with(d))
}

/// `<brew prefix>/Cellar/<name>/<version>/…` or `…/Caskroom/<name>/<version>/…`
/// → brew's own binary beside them, the name, cask or not, the version
pub fn brew_of(real: &Path) -> Option<Method> {
    let parts: Vec<&std::ffi::OsStr> = real
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s),
            _ => None,
        })
        .collect();
    let at = parts.iter().position(|s| *s == "Cellar" || *s == "Caskroom")?;
    let cask = parts[at] == "Caskroom";
    let name = parts.get(at + 1)?.to_str()?.to_string();
    let version = parts.get(at + 2)?.to_str()?.to_string();
    if !plain_name(&name) || !plain_version(&version) {
        return None;
    }
    let root: PathBuf = real.ancestors().find(|a| a.file_name().is_some_and(|f| f == "Cellar" || f == "Caskroom"))?.parent()?.to_path_buf();
    let brew = root.join("bin").join("brew");
    brew.is_file().then_some(Method::Brew { brew, name, cask, version })
}

/// the npm prefix a global install of `pkg` lives in, from its entry file
/// (`<prefix>/lib/node_modules/<pkg>/…` on macOS, `<prefix>/node_modules/<pkg>/…`
/// on Windows)
pub fn global_prefix(entry: &Path, pkg: &str) -> Option<PathBuf> {
    let marker: PathBuf = Path::new("node_modules").join(pkg);
    let pkg_dir = entry.ancestors().find(|a| a.ends_with(&marker))?;
    let node_modules = pkg_dir.ancestors().nth(pkg.split('/').count())?;
    let parent = node_modules.parent()?;
    if cfg!(target_os = "windows") {
        Some(parent.to_path_buf())
    } else if parent.file_name().is_some_and(|f| f == "lib") {
        parent.parent().map(Path::to_path_buf)
    } else {
        // a local install (a project's node_modules), not a global one
        None
    }
}

fn package_dir(prefix: &Path, pkg: &str) -> PathBuf {
    let rel = if cfg!(target_os = "windows") { "node_modules" } else { "lib/node_modules" };
    prefix.join(rel).join(pkg)
}

/// whether this user can write into `dir`'s parent (where npm swaps the package)
fn can_write(dir: &Path) -> bool {
    let Some(parent) = dir.parent() else { return false };
    // a name of its own: the list probes every CLI at once, often in one prefix
    let probe = parent.join(format!(".renviel-write-test-{}", uuid::Uuid::new_v4().simple()));
    let ok = std::fs::create_dir(&probe).is_ok();
    let _ = std::fs::remove_dir(&probe);
    ok
}

fn plain_name(s: &str) -> bool {
    !s.is_empty() && s.len() <= 100 && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '@' | '+'))
}

// ---------------------------------------------------------------- versions

/// `version` of the package installed in `prefix` (npm's global layout)
pub fn installed_version(prefix: &Path, pkg: &str) -> Option<String> {
    let file = package_dir(prefix, pkg).join("package.json");
    let v: Value = serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()?;
    v.get("version")?.as_str().map(|s| s.trim().to_string()).filter(|s| plain_version(s))
}

/// the version folder a vendor installer runs its binary from:
/// `…/claude/versions/2.1.289`,
/// and on macOS, since Claude Code ships as an app bundle (seen 2026-12-22),
/// `…/claude/versions/bundles/2.1.355@<hash>/claude.app/Contents/MacOS/claude`
/// and Grok's own file, `…/.grok/downloads/agent-host-2.0.25-macos-aarch64`
/// (1.x: `grok-1.0.116-…` once it has updated itself, `grok-macos-…` before).
pub fn version_from_path(real: &Path) -> Option<String> {
    if let Some(v) = grok_version(real) {
        return Some(v);
    }
    let parts: Vec<&str> = real.components().filter_map(|c| c.as_os_str().to_str()).collect();
    let at = parts.iter().position(|s| *s == "versions")?;
    let at = if parts.get(at + 1) == Some(&"bundles") { at + 1 } else { at };
    let v = parts.get(at + 1)?;
    // claude's bundles carry a build hash after an @: keep the version part
    let v = v.split(['-', '@']).next().unwrap_or(v);
    (installer::parse_ver(v).is_some() && plain_version(v)).then(|| v.to_string())
}

fn grok_version(real: &Path) -> Option<String> {
    let name = real.file_name()?.to_str()?;
    let v = if name.eq_ignore_ascii_case("agent-host.exe") || (name.eq_ignore_ascii_case("grok.exe") && crate::engine::is_grok_2(real) == Some(true)) {
        // Windows: beside it
        std::fs::read_to_string(real.with_file_name("agent-host.version")).ok()?.trim().to_string()
    } else {
        name.strip_prefix("agent-host-").or_else(|| name.strip_prefix("grok-"))?.split('-').next()?.to_string()
    };
    (installer::parse_ver(&v).is_some() && plain_version(&v)).then_some(v)
}

/// a version string worth showing: digits, dots, a pre-release / build tag
fn plain_version(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.chars().next().is_some_and(|c| c.is_ascii_digit())
        && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+' | '_' | ','))
}

/// whether `latest` is newer than `installed` (pre-release tags: a release is
/// newer than its own pre-release, otherwise the numbers decide)
pub fn newer(latest: &str, installed: &str) -> bool {
    let clean = |s: &str| s.split([',', '_']).next().unwrap_or(s).to_string();
    let (latest, installed) = (clean(latest), clean(installed));
    let (Some(l), Some(i)) = (installer::parse_ver(&latest), installer::parse_ver(&installed)) else { return false };
    let pre = |s: &str| s.trim_start_matches(['v', 'V']).split('+').next().unwrap_or("").contains('-');
    l > i || (l == i && pre(&installed) && !pre(&latest))
}

/// the version Renviel was checked against when `installed` is older than it
pub fn below_tested(p: Provider, installed: &str) -> Option<&'static str> {
    let tested = TESTED.iter().find(|(x, _)| *x == p)?.1;
    newer(tested, installed).then_some(tested)
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Cache {
    /// source key (`npm:<pkg>`, `brew:<name>`, `cask:<name>`) → the newest
    /// version and when it was read (unix seconds)
    #[serde(default)]
    latest: HashMap<String, (String, u64)>,
    /// provider → when an automatic run last started its own update command
    #[serde(default)]
    own_ran: HashMap<String, u64>,
    /// provider → the newest version an automatic own-command run was started
    /// for: not started again for it (a vendor channel behind npm's `latest`,
    /// a pinned copy, a run that changed nothing)
    #[serde(default)]
    own_tried: HashMap<String, String>,
}

fn cache_path() -> PathBuf {
    crate::store::app_dir().join("cli-versions.json")
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// held across a read-change-write of the cache file: the list reads every
/// CLI's newest version at once, and two writers would drop each other's entry
static CACHE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn load() -> Cache {
    crate::store::read_json(&cache_path()).unwrap_or_default()
}

fn save(c: &Cache) {
    if let Ok(text) = serde_json::to_string_pretty(c) {
        let _ = crate::engine::write_file_atomic(&cache_path(), &text);
    }
}

/// where the newest version of a channel is asked
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Source {
    Npm(String),
    Brew { name: String, cask: bool },
}

impl Source {
    fn key(&self) -> String {
        match self {
            Source::Npm(p) => format!("npm:{p}"),
            Source::Brew { name, cask: false } => format!("brew:{name}"),
            Source::Brew { name, cask: true } => format!("cask:{name}"),
        }
    }
    fn fetch(&self) -> Option<String> {
        let (url, pointer) = match self {
            Source::Npm(p) => (format!("https://registry.npmjs.org/{}/latest", p.replace('/', "%2F")), "/version"),
            Source::Brew { name, cask: false } => (format!("https://formulae.brew.sh/api/formula/{name}.json"), "/versions/stable"),
            Source::Brew { name, cask: true } => (format!("https://formulae.brew.sh/api/cask/{name}.json"), "/version"),
        };
        crate::engine::http()
            .get(&url)
            .call()
            .ok()
            .and_then(|mut r| r.body_mut().read_json::<Value>().ok())
            .and_then(|v| v.pointer(pointer)?.as_str().map(|s| s.trim().to_string()))
            .filter(|s| plain_version(s))
    }
}

/// the newest version from `source` and whether the answer is fresh (inside
/// the TTL or read now); `force` asks again. Offline = the last one, not fresh.
pub fn latest(source: &Source, force: bool) -> Option<(String, bool)> {
    let t = now();
    let key = source.key();
    if !force {
        let _held = CACHE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((v, at)) = load().latest.get(&key) {
            if t.saturating_sub(*at) < TTL_SECS {
                return Some((v.clone(), true));
            }
        }
    }
    let fetched = source.fetch();
    let _held = CACHE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut cache = load();
    match fetched {
        Some(v) => {
            cache.latest.insert(key, (v.clone(), t));
            save(&cache);
            Some((v, true))
        }
        None => cache.latest.get(&key).map(|(v, _)| (v.clone(), false)),
    }
}

/// whether an automatic run may start `p`'s own update command now (and, when
/// it may, records that it did)
pub fn own_due(p: Provider) -> bool {
    let _held = CACHE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let last = load().own_ran.get(p.as_str()).copied().unwrap_or(0);
    now().saturating_sub(last) >= OWN_EVERY_SECS
}

/// records an automatic own-command run: when, and for which newest version
pub fn own_ran(p: Provider) {
    let src = source_of(p, &Method::Own(PathBuf::new(), &[]));
    let latest = src.and_then(|s| latest(&s, false)).map(|(v, _)| v);
    let _held = CACHE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut cache = load();
    cache.own_ran.insert(p.as_str().to_string(), now());
    if let Some(v) = latest {
        cache.own_tried.insert(p.as_str().to_string(), v);
    }
    save(&cache);
}

/// Claude Code's switches that keep its updater off
const UPDATES_OFF: [&str; 2] = ["DISABLE_AUTOUPDATER", "DISABLE_UPDATES"];

/// The person told the vendor's own updater to stay off: Claude Code's
/// `DISABLE_AUTOUPDATER` / `DISABLE_UPDATES` (in the environment or its
/// settings' `env`) or `autoUpdates: false` (`~/.claude/settings.json`,
/// `~/.claude.json`). Such a copy is only told about, never updated by itself.
/// Not a choice of the person's: the native installer itself writes
/// `autoUpdates: false` with `autoUpdatesProtectedForNative: true` into
/// `~/.claude.json` (it retires the old npm updater that way), and Claude Code
/// reads that pair as "updates on"; so does this.
pub fn vendor_opted_out(p: Provider) -> bool {
    if p != Provider::Claude {
        return false;
    }
    if UPDATES_OFF.iter().any(|k| std::env::var_os(k).is_some_and(|v| !v.is_empty() && v != "0")) {
        return true;
    }
    let Some(home) = dirs::home_dir() else { return false };
    let read = |f: PathBuf| -> Option<Value> { serde_json::from_str(&std::fs::read_to_string(f).ok()?).ok() };
    let settings = read(home.join(".claude").join("settings.json"));
    let state = read(home.join(".claude.json"));
    opted_out_in(settings.as_ref(), state.as_ref())
}

pub fn opted_out_in(settings: Option<&Value>, state: Option<&Value>) -> bool {
    let off = |v: Option<&Value>| v.and_then(|v| v.get("autoUpdates")).and_then(Value::as_bool) == Some(false);
    let env_off = UPDATES_OFF.iter().any(|k| {
        settings.and_then(|s| s.get("env")).and_then(|e| e.get(k)).is_some_and(|v| match v {
            Value::String(s) => !s.is_empty() && s != "0",
            Value::Bool(b) => *b,
            Value::Number(n) => n.as_i64() != Some(0),
            _ => false,
        })
    });
    let by_installer = state.is_some_and(|s| {
        s.get("installMethod").and_then(Value::as_str) == Some("native")
            && s.get("autoUpdatesProtectedForNative").and_then(Value::as_bool) == Some(true)
    });
    off(settings) || (off(state) && !by_installer) || env_off
}

/// The one-time switch to automatic updates (the setting's default). True =
/// the settings changed and need saving.
pub fn seed(settings: &mut Settings) -> bool {
    if settings.cli_updates_seeded {
        return false;
    }
    settings.cli_auto_update = true;
    settings.cli_updates_seeded = true;
    true
}

/// What is known about one CLI: its channel, versions and what to offer.
#[derive(Debug, Clone, Serialize)]
pub struct CliUpdate {
    pub provider: String,
    /// npm | pinned | own | script | npm-global | brew | none (see `Method`)
    pub method: &'static str,
    pub installed: Option<String>,
    /// the newest version (None = not known)
    pub latest: Option<String>,
    /// a newer version is known to exist, or (own / script without a known
    /// version) an update can be tried
    pub available: bool,
    /// the automatic updates take this channel (when the setting is on)
    pub automatic: bool,
    /// "Update" can run it; false = only `command` is shown
    pub runnable: bool,
    /// what to run by hand (npm-global, brew)
    pub command: Option<String>,
    /// the version Renviel was checked against, when `installed` is older
    pub below_tested: Option<&'static str>,
    /// the vendor's current line can be installed over this earlier one
    /// (`new_line`): a button of its own, never automatic
    pub new_line: bool,
    /// being installed or updated right now
    pub busy: bool,
}

/// the newest version's source for a channel
pub fn source_of(p: Provider, how: &Method) -> Option<Source> {
    match how {
        Method::Npm(pkg) | Method::NpmGlobal { pkg, .. } => Some(Source::Npm((*pkg).to_string())),
        Method::Brew { name, cask, .. } => Some(Source::Brew { name: name.clone(), cask: *cask }),
        // a vendor copy with the same version numbers as its npm package
        Method::Own(..) if p == Provider::Claude => published_package(p).map(|s| Source::Npm(s.to_string())),
        _ => None,
    }
}

pub fn installed_of(how: &Method, real: Option<&Path>) -> Option<String> {
    match how {
        Method::Npm(pkg) => installed_version(&installer::cli_prefix(), pkg),
        Method::NpmGlobal { pkg, prefix, .. } => installed_version(prefix, pkg),
        // its folder is named after the version
        Method::Pinned => Some(real?.parent()?.file_name()?.to_string_lossy().into_owned()).filter(|v| plain_version(v)),
        Method::Brew { version, .. } => Some(version.clone()),
        Method::Own(..) | Method::Script | Method::NewLine => real.and_then(version_from_path),
        Method::None => None,
    }
}

pub fn command_of(how: &Method) -> Option<String> {
    match how {
        // the prefix it lives in (another npm on PATH would install a second
        // copy elsewhere), and admin rights where this user can't write there
        Method::NpmGlobal { pkg, prefix, writable } => {
            let sudo = if !writable && cfg!(not(target_os = "windows")) { "sudo " } else { "" };
            Some(format!("{sudo}npm install -g --prefix \"{}\" {}", prefix.display(), installer::npm_spec(pkg)))
        }
        Method::Brew { name, cask: false, .. } => Some(format!("brew upgrade {name}")),
        Method::Brew { name, cask: true, .. } => Some(format!("brew upgrade --cask {name}")),
        _ => None,
    }
}

/// OpenCode 2 is no update of a 1.x copy (`engine::is_opencode_2`): with
/// Homebrew's newest a 2.x, the installed 1.x is the newest there is.
fn same_line(p: Provider, latest: String, installed: Option<&str>) -> String {
    match installed {
        Some(i) if p == Provider::OpenCode && installer::parse_ver(&latest).is_some_and(|v| v.0 >= 2) => i.to_string(),
        _ => latest,
    }
}

pub fn status(p: Provider, bin: Option<&Path>, overridden: bool, force: bool) -> CliUpdate {
    let how = method(p, bin, overridden);
    let real = bin.map(|b| std::fs::canonicalize(b).unwrap_or_else(|_| b.to_path_buf()));
    let installed = installed_of(&how, real.as_deref());
    let latest = match how {
        Method::Pinned => Some(installer::ANTIGRAVITY_VERSION.to_string()),
        _ => source_of(p, &how).and_then(|s| latest(&s, force)).map(|(v, _)| v).map(|v| same_line(p, v, installed.as_deref())),
    };
    let available = match (&how, &latest, &installed) {
        (Method::None, ..) => false,
        (_, Some(l), Some(i)) => newer(l, i),
        // a version can't be compared: own / script can still be tried
        (Method::Own(..) | Method::Script, ..) => true,
        _ => false,
    };
    CliUpdate {
        provider: p.as_str().to_string(),
        method: how.word(),
        below_tested: installed.as_deref().and_then(|i| below_tested(p, i)),
        installed,
        latest,
        available,
        automatic: how.automatic() && !vendor_opted_out(p),
        runnable: how.runnable(),
        command: command_of(&how),
        new_line: new_line(p, &how, bin),
        busy: installer::busy(p),
    }
}

/// whether the automatic updates should run `how` now: a known newer version
/// from a FRESH answer (offline, a remembered one would start a failing
/// download every pass); an own command whose newest can't be read, at most
/// once a day
pub fn auto_due(p: Provider, how: &Method, real: Option<&Path>) -> bool {
    if !how.automatic() || vendor_opted_out(p) {
        return false;
    }
    if *how == Method::Pinned {
        return installed_of(how, real).is_some_and(|i| newer(installer::ANTIGRAVITY_VERSION, &i));
    }
    if let Some(src) = source_of(p, how) {
        let Some((latest, true)) = latest(&src, false) else { return false };
        if !installed_of(how, real).is_some_and(|i| newer(&same_line(p, latest.clone(), Some(&i)), &i)) {
            return false;
        }
        // an own command already started for this newest version changes
        // nothing more (a vendor channel behind npm's, a pin)
        if matches!(how, Method::Own(..)) {
            let _held = CACHE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            if load().own_tried.get(p.as_str()) == Some(&latest) {
                return false;
            }
        }
        // a new private Node.js is shared by every npm CLI: that takes a click
        if let Method::Npm(pkg) = how {
            if installer::update_needs_new_node(pkg) {
                return false;
            }
        }
        return true;
    }
    matches!(how, Method::Own(..)) && own_due(p)
}

/// An automatic pass that found the network down tries again this soon
/// (instead of waiting the next `PASS_EVERY_SECS`).
pub const OFFLINE_RETRY_SECS: u64 = 15 * 60;

/// The error code of an install or update that failed because the network wasn't there:
/// the webview words it itself, an automatic run says nothing and tries again.
pub const OFFLINE: &str = "cli-update:offline";

/// An error as the webview gets it: the code first when the network wasn't there
pub fn offline_coded(e: String) -> String {
    if offline_error(&e) {
        format!("{OFFLINE}\n{e}")
    } else {
        e
    }
}

/// Whether an update's error says the network wasn't reachable (no DNS, no
/// route, a timeout), as a Mac just awake from sleep gives before its Wi-Fi is
/// back: Node's `getaddrinfo ENOTFOUND <host>`, Grok's "Couldn't
/// reach the Grok CLI update server", npm's `EAI_AGAIN`, curl's "Could not
/// resolve host".
pub fn offline_error(e: &str) -> bool {
    let e = e.to_ascii_lowercase();
    [
        "enotfound",
        "eai_again",
        "getaddrinfo",
        "enetunreach",
        "ehostunreach",
        "etimedout",
        "econnreset",
        "could not resolve host",
        "couldn't resolve host",
        "couldn't reach",
        "could not reach",
        "network is unreachable",
        "no route to host",
        "check your internet connection",
        "nodename nor servname",
        "temporary failure in name resolution",
        "failed to lookup address",
        "dns error",
        // Windows PowerShell (a maker's `irm … | iex`), and Grok Build's script
        // when neither of its addresses answers
        "remote name could not be resolved",
        "unable to connect to the remote server",
        "cannot read latest-windows from",
    ]
    .iter()
    .any(|k| e.contains(k))
}

/// The network looks reachable: a name an update needs resolves (npm's
/// registry, which every npm-based update reads first). No connection is made.
pub fn online() -> bool {
    use std::net::ToSocketAddrs;
    ("registry.npmjs.org", 443).to_socket_addrs().is_ok_and(|mut a| a.next().is_some())
}

/// Whether the next automatic pass is due: `PASS_EVERY_SECS` of WALL-clock
/// time since the last one. A plain six-hour sleep counts the monotonic clock,
/// which stands still while a Mac sleeps, so a laptop closed every night went
/// days between passes. A clock set back counts as due (it would otherwise
/// hold the updates off until it caught up again).
pub fn pass_due(last: SystemTime, now: SystemTime) -> bool {
    match now.duration_since(last) {
        Ok(d) => d.as_secs() >= PASS_EVERY_SECS,
        Err(_) => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Messages of 2026-12-07 (a Node CLI's updater and Grok's after a wake
    /// from sleep) and npm's are offline; an update's other failures aren't.
    #[test]
    fn opencode_2_is_never_offered_as_an_update() {
        let of = |p, latest: &str| same_line(p, latest.into(), Some("1.18.30"));
        assert_eq!(of(Provider::OpenCode, "2.5.1"), "1.18.30");
        assert_eq!(of(Provider::OpenCode, "1.19.6"), "1.19.6");
        assert_eq!(of(Provider::Codex, "2.5.1"), "2.5.1");
    }

    /// Antigravity's agent moves with Renviel's pin, without asking a registry;
    /// a copy the person named, or an `agy` from anywhere else, is theirs.
    #[test]
    fn the_antigravity_agent_is_brought_to_the_version_renviel_names() {
        let prefix = Path::new("/home/u/.renviel/cli");
        let exe = |v: &str| installer::antigravity_root(prefix).join(v).join("agy_acp_server.par");
        let of = |bin: &Path| method_in(Provider::Antigravity, bin, bin, None, prefix, None);
        assert_eq!(of(&exe("1.4.5")), Method::Pinned);
        assert_eq!(of(Path::new("/opt/homebrew/bin/agy")), Method::None);
        assert_eq!(installed_of(&Method::Pinned, Some(&exe("1.4.5"))).as_deref(), Some("1.4.5"));
        assert!(Method::Pinned.automatic() && Method::Pinned.runnable());
        assert!(auto_due(Provider::Antigravity, &Method::Pinned, Some(&exe("1.4.5"))));
        assert!(!auto_due(Provider::Antigravity, &Method::Pinned, Some(&exe(installer::ANTIGRAVITY_VERSION))));
    }

    #[test]
    fn offline_errors_are_told_apart() {
        for e in [
            "Error: Update failed: [unavailable] getaddrinfo ENOTFOUND updates.example.com",
            "Error: Couldn't reach the Grok CLI update server. Check your internet connection and try again.",
            "npm ERR! code EAI_AGAIN\nnpm ERR! request to https://registry.npmjs.org/x failed",
            "curl: (6) Could not resolve host: claude.ai",
            "connect ETIMEDOUT 104.16.9.34:443",
            "irm : The remote name could not be resolved: 'x.ai'",
            "irm : Unable to connect to the remote server",
            "install.ps1: cannot read latest-windows from https://x.ai/cli/unified or https://storage.googleapis.com/x",
        ] {
            assert!(offline_error(e), "{e}");
        }
        for e in ["manual", "cli-update:running", "EACCES: permission denied, rename", "npm ERR! code ENOSPC", "No space left on device"] {
            assert!(!offline_error(e), "{e}");
        }
    }

    /// only the path named in Settings is the person's own, for that CLI alone
    #[test]
    fn only_the_path_that_runs_is_the_persons_own() {
        let mut s = Settings::default();
        s.bins.insert("claude".into(), "/old/claude".into());
        assert!(overridden(Provider::Claude, &s, Path::new("/old/claude")));
        assert!(!overridden(Provider::Claude, &s, Path::new("/home/.local/bin/claude")));
        assert!(!overridden(Provider::Grok, &s, Path::new("/old/claude")));
    }

    #[test]
    fn a_pass_is_due_by_the_wall_clock() {
        let every = std::time::Duration::from_secs(PASS_EVERY_SECS);
        let last = UNIX_EPOCH + std::time::Duration::from_secs(1_800_000_000);
        // not yet
        assert!(!pass_due(last, last));
        assert!(!pass_due(last, last + every - std::time::Duration::from_secs(1)));
        // six hours on the wall clock, however long the computer slept between
        assert!(pass_due(last, last + every));
        assert!(pass_due(last, last + every * 3));
        // a clock set back can't hold the updates off until it catches up again
        assert!(pass_due(last, last - std::time::Duration::from_secs(3600)));
    }

    #[test]
    fn versions_compare_like_npm() {
        assert!(newer("0.167.0", "0.164.0"));
        assert!(newer("1.0.0", "0.99.9"));
        assert!(newer("2.1.321", "2.1.289"));
        assert!(!newer("0.164.0", "0.164.0"));
        assert!(!newer("0.163.0", "0.164.0"));
        // a release is newer than its own pre-release, not the other way round
        assert!(newer("1.2.0", "1.2.0-beta.3"));
        assert!(!newer("1.2.0-beta.3", "1.2.0"));
        // brew's build suffixes don't count
        assert!(!newer("2.1.311,abc", "2.1.311"));
        assert!(newer("0.67.0", "0.60.0_1"));
        // nonsense never offers an update
        assert!(!newer("latest", "0.1.0"));
        assert!(!newer("1.0.0", ""));
    }

    fn m(p: Provider, bin: &str, real: &str, script: Option<&str>) -> Method {
        method_in(p, Path::new(bin), Path::new(real), script.map(Path::new), Path::new("/u/.renviel/cli"), Some(Path::new("/u")))
    }

    #[test]
    fn the_channel_follows_where_the_cli_came_from() {
        // Renviel's own npm copy
        assert_eq!(m(Provider::Codex, "/u/.renviel/cli/bin/codex", "/u/.renviel/cli/lib/node_modules/@openai/codex/bin/codex.js", None), Method::Npm("@openai/codex"));
        // the vendor installer's copy
        assert_eq!(
            m(Provider::Claude, "/u/.local/bin/claude", "/u/.local/share/claude/versions/2.1.289", None),
            Method::Own(PathBuf::from("/u/.local/bin/claude"), &["update"])
        );
        assert!(matches!(m(Provider::Grok, "/u/.grok/bin/grok", "/u/.grok/downloads/grok", None), Method::Own(..)));
        #[cfg(not(target_os = "windows"))]
        {
            // the person's own global npm (here a prefix this test can't write to)
            let g = m(
                Provider::Pi,
                "/usr/local/bin/pi",
                "/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
                Some("/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"),
            );
            assert!(matches!(g, Method::NpmGlobal { pkg: "@earendil-works/pi-coding-agent", ref prefix, .. } if prefix == Path::new("/usr/local")), "{g:?}");
            // the same for Claude installed with npm: not the vendor's updater
            let c = m(
                Provider::Claude,
                "/u/.nvm/versions/node/v22/bin/claude",
                "/u/.nvm/versions/node/v22/lib/node_modules/@anthropic-ai/claude-code/cli.js",
                Some("/u/.nvm/versions/node/v22/lib/node_modules/@anthropic-ai/claude-code/cli.js"),
            );
            assert!(matches!(c, Method::NpmGlobal { pkg: "@anthropic-ai/claude-code", .. }), "{c:?}");
        }
        // Windows keeps the package beside its shim
        #[cfg(target_os = "windows")]
        for (p, bin, pkg, entry) in [
            (Provider::Pi, "pi", "@earendil-works/pi-coding-agent", "dist/bundle/cli.js"),
            (Provider::Claude, "claude", "@anthropic-ai/claude-code", "bin/claude.exe"),
        ] {
            let npm = "C:/u/AppData/Roaming/npm";
            let shim = format!("{npm}/{bin}.cmd");
            let got = m(p, &shim, &shim, Some(&format!("{npm}/node_modules/{pkg}/{entry}")));
            assert!(matches!(got, Method::NpmGlobal { pkg: k, ref prefix, .. } if k == pkg && prefix == Path::new(npm)), "{got:?}");
        }
        // an editor extension's copy is the extension's
        assert_eq!(
            m(Provider::Claude, "/u/.vscode/extensions/anthropic.claude-code-2/resources/native-binary/claude", "/u/.vscode/extensions/anthropic.claude-code-2/resources/native-binary/claude", None),
            Method::None
        );
        // a project's local node_modules is no global install
        assert_eq!(m(Provider::Codex, "/w/node_modules/.bin/codex", "/w/node_modules/@openai/codex/bin/codex.js", Some("/w/node_modules/@openai/codex/bin/codex.js")), Method::None);
        assert_eq!(m(Provider::Copilot, "/usr/local/bin/copilot", "/usr/local/bin/copilot", None), Method::None);
        // a Settings path override is never touched
        assert_eq!(method(Provider::Claude, Some(Path::new("/u/.local/bin/claude")), true), Method::None);
        assert_eq!(method(Provider::Codex, None, false), Method::None);
    }

    /// Grok Build 1.x by the vendor's installer is offered the current line; 2.x,
    /// a copy Renviel doesn't update and every other CLI aren't.
    #[test]
    fn only_an_earlier_line_of_the_vendors_copy_can_move() {
        let own = Method::Own(PathBuf::from("/u/.grok/bin/grok"), &["update"]);
        let one = Path::new("/u/.grok/downloads/grok-1.0.116-macos-aarch64");
        let two = Path::new("/u/.grok/downloads/agent-host-2.0.25-macos-aarch64");
        assert!(new_line(Provider::Grok, &own, Some(one)));
        assert!(!new_line(Provider::Grok, &own, Some(two)));
        assert!(!new_line(Provider::Grok, &Method::None, Some(one)));
        assert!(!new_line(Provider::Grok, &own, None));
        assert!(!new_line(Provider::Claude, &own, Some(one)));
        // never by itself: `method` doesn't answer it, and it isn't automatic
        assert!(!Method::NewLine.automatic() && Method::NewLine.runnable());
        assert!(!auto_due(Provider::Grok, &Method::NewLine, Some(one)));
    }

    #[test]
    fn homebrew_copies_are_read_from_their_folder() {
        let dir = std::env::temp_dir().join(format!("renviel-brew-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        std::fs::write(dir.join("bin/brew"), "").unwrap();
        let formula = dir.join("Cellar/opencode/0.24.2/libexec/bin/opencode");
        assert_eq!(
            brew_of(&formula),
            Some(Method::Brew { brew: dir.join("bin/brew"), name: "opencode".into(), cask: false, version: "0.24.2".into() })
        );
        let cask = dir.join("Caskroom/claude-code/2.1.311/claude");
        assert!(matches!(brew_of(&cask), Some(Method::Brew { cask: true, ref name, .. }) if name == "claude-code"));
        assert_eq!(command_of(&brew_of(&cask).unwrap()).as_deref(), Some("brew upgrade --cask claude-code"));
        // without brew beside it, not a Homebrew install
        assert_eq!(brew_of(Path::new("/nowhere/Cellar/x/1.0/bin/x")), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn versions_are_read_from_files() {
        let grok = |f: &str| version_from_path(&Path::new("/Users/me/.grok/downloads").join(f));
        assert_eq!(grok("agent-host-2.0.25-macos-aarch64").as_deref(), Some("2.0.25"));
        assert_eq!(grok("grok-1.0.116-macos-aarch64").as_deref(), Some("1.0.116"));
        assert_eq!(grok("grok-macos-aarch64"), None);
        assert_eq!(version_from_path(Path::new("/u/.local/share/claude/versions/2.1.289")).as_deref(), Some("2.1.289"));
        // Claude Code as a macOS app bundle
        assert_eq!(
            version_from_path(Path::new("/u/.local/share/claude/versions/bundles/2.1.355@ade3ec381d7f.8719bd49/claude.app/Contents/MacOS/claude")).as_deref(),
            Some("2.1.355")
        );
        assert_eq!(version_from_path(Path::new("/u/.local/share/claude/versions/bundles")), None);
        assert_eq!(version_from_path(Path::new("/u/.grok/downloads/grok")), None);
        let dir = std::env::temp_dir().join(format!("renviel-cli-ver-{}", uuid::Uuid::new_v4().simple()));
        let pkg = package_dir(&dir, "@openai/codex");
        std::fs::create_dir_all(&pkg).unwrap();
        std::fs::write(pkg.join("package.json"), r#"{"name":"@openai/codex","version":"0.164.0"}"#).unwrap();
        assert_eq!(installed_version(&dir, "@openai/codex").as_deref(), Some("0.164.0"));
        assert_eq!(installed_version(&dir, "opencode-ai"), None);
        std::fs::write(pkg.join("package.json"), r#"{"version":"<script>"}"#).unwrap();
        assert_eq!(installed_version(&dir, "@openai/codex"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_vendor_updater_turned_off_is_respected() {
        use serde_json::json;
        assert!(opted_out_in(Some(&json!({"autoUpdates": false})), None));
        assert!(opted_out_in(None, Some(&json!({"autoUpdates": false}))));
        assert!(opted_out_in(Some(&json!({"env": {"DISABLE_AUTOUPDATER": "1"}})), None));
        assert!(!opted_out_in(Some(&json!({"env": {"DISABLE_AUTOUPDATER": "0"}})), None));
        assert!(!opted_out_in(Some(&json!({"autoUpdates": true})), Some(&json!({}))));
        assert!(!opted_out_in(None, None));
        assert!(opted_out_in(Some(&json!({"env": {"DISABLE_UPDATES": "1"}})), None));
        // written by Claude's own native installer, not by the person
        let native = json!({"autoUpdates": false, "installMethod": "native", "autoUpdatesProtectedForNative": true});
        assert!(!opted_out_in(None, Some(&native)));
        assert!(opted_out_in(Some(&json!({"env": {"DISABLE_AUTOUPDATER": "1"}})), Some(&native)));
        assert!(opted_out_in(None, Some(&json!({"autoUpdates": false, "installMethod": "native"}))));
    }

    #[test]
    fn the_command_names_the_prefix_and_admin_rights() {
        let ro = Method::NpmGlobal { pkg: "opencode-ai", prefix: PathBuf::from("/usr/local"), writable: false };
        let cmd = command_of(&ro).unwrap();
        assert!(cmd.contains("--prefix \"/usr/local\" opencode-ai@1"), "{cmd}");
        #[cfg(not(target_os = "windows"))]
        assert!(cmd.starts_with("sudo "));
        let rw = Method::NpmGlobal { pkg: "x", prefix: PathBuf::from("/u/.nvm/versions/node/v22"), writable: true };
        assert!(!command_of(&rw).unwrap().starts_with("sudo"));
    }

    #[test]
    fn an_old_cli_is_flagged() {
        assert_eq!(below_tested(Provider::Codex, "0.150.0"), Some("0.155.1"));
        assert_eq!(below_tested(Provider::Codex, "0.164.0"), None);
        assert_eq!(below_tested(Provider::Pi, "1.5.0"), Some("1.6.1"));
        assert_eq!(below_tested(Provider::Antigravity, "1.0.0"), None);
    }

    #[test]
    fn automatic_takes_only_renviels_and_the_vendors_copies() {
        assert!(Method::Npm("x").automatic());
        assert!(Method::Own(PathBuf::from("/b"), &["update"]).automatic());
        assert!(!Method::Script.automatic());
        assert!(!Method::NpmGlobal { pkg: "x", prefix: PathBuf::from("/p"), writable: true }.automatic());
        assert!(!Method::Brew { brew: PathBuf::from("/b"), name: "x".into(), cask: false, version: "1".into() }.automatic());
        // a global prefix this user can't write to: the command only
        assert!(!Method::NpmGlobal { pkg: "x", prefix: PathBuf::from("/p"), writable: false }.runnable());
    }

    /// The channels of the CLIs installed on this machine, with the newest
    /// versions from the network: `cargo test real_channels -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_channels_on_this_machine() {
        // the places installers put them (a debug build would resolve the
        // repository's own tools/ copies first)
        let home = dirs::home_dir().unwrap();
        let mut found: Vec<(Provider, PathBuf)> = Vec::new();
        for p in Provider::all() {
            for name in p.binary_candidates() {
                for dir in [home.join(".renviel/cli/bin"), home.join(".local/bin"), home.join(".grok/bin"), "/usr/local/bin".into(), "/opt/homebrew/bin".into()] {
                    let b = dir.join(name);
                    if b.exists() && !found.iter().any(|(x, _)| x == p) {
                        found.push((*p, b));
                    }
                }
            }
        }
        for (p, bin) in found {
            println!("  bin {bin:?}");
            let s = status(p, Some(&bin), false, true);
            println!("{:<9} {:<10} installed {:<12} latest {:<12} available {} auto {} runnable {} cmd {:?} below {:?}",
                s.provider, s.method, s.installed.unwrap_or_default(), s.latest.unwrap_or_default(), s.available, s.automatic, s.runnable, s.command, s.below_tested);
        }
    }

    #[test]
    fn the_cache_and_the_seed() {
        let src = Source::Npm("renviel-test-pkg".into());
        let mut c = load();
        c.latest.insert(src.key(), ("9.9.9".into(), now()));
        save(&c);
        assert_eq!(latest(&src, false), Some(("9.9.9".into(), true)));
        let mut c = load();
        c.own_ran.remove("grok");
        save(&c);
        assert!(own_due(Provider::Grok));
        own_ran(Provider::Grok);
        assert!(!own_due(Provider::Grok));
        // the switch goes on once, also over a saved `false`
        let mut s = Settings { cli_auto_update: false, cli_updates_seeded: false, ..Settings::default() };
        assert!(seed(&mut s));
        assert!(s.cli_auto_update);
        s.cli_auto_update = false;
        assert!(!seed(&mut s));
        assert!(!s.cli_auto_update);
    }
}
