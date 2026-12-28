//! Model catalogs for the composer, ⌘K and Settings → Models pickers.
//!
//! What a CLI accepts for `--model` depends on the ACCOUNT that runs the
//! turn — its login (codex plan, opencode's connected providers,
//! pi's signed-in services) — so every list is read as the session's profile: its home redirect and
//! profile env, with the same inherited keys stripped as a turn. Reading the
//! user's global login instead offered models the profile can't run.

use crate::engine;
use crate::model::{ModelInfo, Profile, Provider, Settings};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

/// Listing CLIs may hit the network (opencode's models.dev,
/// codex's remote catalog); a hung one must not keep the picker loading.
const LIST_TIMEOUT: Duration = Duration::from_secs(20);

/// `claude` answers a control request within a second (no model call); a
/// CLI that never does must not keep the picker loading for long.
const CONTROL_TIMEOUT: Duration = Duration::from_secs(10);

/// The catalog for `provider` as `profile` sees it (None: no signed-in
/// profile of that provider — the CLI's own defaults, env still stripped).
///
/// A list the CLI itself printed is saved per account (`saved`), and a later
/// read that fails or comes back empty (offline, a hung CLI, a broken
/// update) answers with that last good list instead of nothing; only when
/// there is none do Claude and Grok show their hand-kept fallback.
pub fn list(provider: Provider, profile: Option<&Profile>, settings: &Settings) -> Vec<ModelInfo> {
    let mut models = listed(provider, profile, settings);
    if let Some(p) = profile {
        if !models.is_empty() {
            honour_configured(&mut models, p, settings);
        }
    }
    models
}

/// `list` before the account's own CLI setup is applied to its marks.
fn listed(provider: Provider, profile: Option<&Profile>, settings: &Settings) -> Vec<ModelInfo> {
    // the CLI is being replaced (cli_updates.rs): no listing run now, the
    // saved list for this build answers below
    let models = match crate::installer::use_cli(provider) {
        Ok(_held) => live(provider, profile, settings),
        Err(_) => Vec::new(),
    };
    if !spawns_cli(provider) {
        return models;
    }
    let version = cli_version_key(provider, settings);
    let id = profile.map(|p| p.id.as_str());
    if !models.is_empty() {
        if let Some(v) = &version {
            saved::put(id, provider, v, &models);
        }
        return models;
    }
    if let Some(list) = version.as_deref().and_then(|v| saved::get(id, provider, v)) {
        return list;
    }
    match provider {
        Provider::Claude | Provider::Grok => static_models(provider, None),
        _ => vec![],
    }
}

/// The list `profile`'s CLI gave last, for the build installed now, with the
/// account's own setup applied: what a picker shows while `list` reads it
/// again. No CLI is started, nothing goes on the network.
pub fn last(profile: &Profile, settings: &Settings) -> Vec<ModelInfo> {
    if !spawns_cli(profile.provider) {
        return vec![];
    }
    let kept = cli_version_key(profile.provider, settings).and_then(|v| saved::get(Some(&profile.id), profile.provider, &v));
    let mut models = kept.unwrap_or_default();
    if !models.is_empty() {
        honour_configured(&mut models, profile, settings);
    }
    models
}

/// The saved list of a removed account goes with it.
pub fn forget_profile(profile_id: &str) {
    saved::forget(profile_id);
}

/// The models a turn can check an effort level against before any picker
/// listed `provider` in this run (`engine::applied_effort`): every account's
/// last good list the installed CLI printed (`saved`, the CLI's own rows),
/// else the hand-kept list. No CLI is started, nothing goes on the network.
/// True when the list is the CLI's own (its default-model rules apply).
pub(crate) fn known_offline(provider: Provider, settings: &Settings) -> (Vec<ModelInfo>, bool) {
    if spawns_cli(provider) {
        if let Some(v) = cli_version_key(provider, settings) {
            let saved = saved::all(provider, &v);
            if !saved.is_empty() {
                return (saved, true);
            }
        }
        return match provider {
            Provider::Claude | Provider::Grok => (static_models(provider, None), false),
            _ => (vec![], false),
        };
    }
    (static_models(provider, None), false)
}

/// The model a turn of `profile` asks for when neither its session nor
/// Settings (nor an endpoint) names one: the row the account's last listing
/// marks as the CLI's own default (`cli_default`), read from the saved list of
/// the installed build. The pickers show that row as the selected model
/// (lib/models.ts `shownModel`; there is no "Auto" choice), so the turn sends
/// it and what is shown is what runs. Only a row the CLI itself marked: a
/// list's first row is shown when nothing is marked, but sending it would pick
/// a model the CLI wouldn't (OpenCode's first connected provider, a free model
/// whose data trains the vendor's). None = no CLI-printed list for this build,
/// nothing marked, or a CLI that lists nothing itself: the CLI picks.
///
/// Never when the account's own CLI setup names a model (`configured_model`:
/// `ANTHROPIC_MODEL`, a settings.json / config.toml `model`, a cloud switch):
/// the listing's mark is the CLI's built-in default, and a flag would beat what
/// the person set up there. The CLI then picks, by its own rules.
pub(crate) fn listed_default(profile: &Profile, settings: &Settings, workdir: Option<&Path>) -> Option<String> {
    let provider = profile.provider;
    if !spawns_cli(provider) || configured_model(profile, settings, workdir).is_some() {
        return None;
    }
    let version = cli_version_key(provider, settings)?;
    let models = saved::get(Some(profile.id.as_str()), provider, &version)?;
    marked_default(&models)
}

/// The row a CLI's own listing marks as its default, when it is one plain
/// argv token.
pub(crate) fn marked_default(models: &[ModelInfo]) -> Option<String> {
    models
        .iter()
        .find(|m| m.cli_default)
        .map(|m| m.slug.clone())
        .filter(|s| crate::model::is_choice_id(s))
}

/// A model the account's own CLI setup names, outside Renviel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Configured {
    /// the id the CLI runs when no flag names one
    Named(String),
    /// something picks the model that Renviel can't name (a Codex `profile`, a
    /// cloud provider's switch, Grok's own model key)
    Unknown,
}

/// What the account's CLI runs without a model flag when its own setup names
/// one: Claude Code's `ANTHROPIC_MODEL` (in the environment a turn gets, or the
/// `env` of a settings file), its settings.json `model` (written by `/model` in
/// the account's own terminal), a Bedrock / Vertex / Foundry switch; Codex's
/// config.toml `model` (the TUI's `/model`) or `profile`; Grok's config.toml
/// model keys. `workdir` adds the project's own settings (`.claude/settings*.json`,
/// `.codex/config.toml`): a turn knows its folder, a listing doesn't.
/// The rest list nothing marked.
pub(crate) fn configured_model(profile: &Profile, settings: &Settings, workdir: Option<&Path>) -> Option<Configured> {
    let home = profile_home(profile);
    match profile.provider {
        Provider::Claude => {
            let env = |name: &str| child_env(profile, settings, name);
            if CLAUDE_CLOUD_SWITCHES.iter().any(|v| env(v).as_deref().is_some_and(switch_on)) {
                return Some(Configured::Unknown);
            }
            if let Some(m) = env("ANTHROPIC_MODEL").filter(|m| !m.trim().is_empty()) {
                return Some(Configured::Named(m.trim().to_string()));
            }
            let mut files = Vec::new();
            if let Some(dir) = workdir {
                files.push(dir.join(".claude").join("settings.local.json"));
                files.push(dir.join(".claude").join("settings.json"));
            }
            files.push(home.join("settings.json"));
            files.iter().find_map(|f| crate::read_json(f).and_then(|v| claude_settings_model(&v)))
        }
        Provider::Codex => {
            let mut files = Vec::new();
            if let Some(dir) = workdir {
                files.push(dir.join(".codex").join("config.toml"));
            }
            files.push(home.join("config.toml"));
            files.iter().find_map(|f| {
                let text = std::fs::read_to_string(f).ok()?;
                if toml_top_value(&text, "profile").is_some() {
                    return Some(Configured::Unknown);
                }
                toml_top_value(&text, "model").map(|v| v.map_or(Configured::Unknown, Configured::Named))
            })
        }
        Provider::Grok => {
            let text = std::fs::read_to_string(home.join("config.toml")).ok()?;
            toml_names_a_model(&text).then_some(Configured::Unknown)
        }
        _ => None,
    }
}

/// Claude Code's switches to a cloud provider's own model ids.
const CLAUDE_CLOUD_SWITCHES: &[&str] = &["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];

fn switch_on(v: &str) -> bool {
    let v = v.trim();
    !v.is_empty() && v != "0" && !v.eq_ignore_ascii_case("false")
}

/// A Claude settings file's say on the model: its `env` first (that is the
/// environment the CLI runs with), then `model`.
fn claude_settings_model(v: &Value) -> Option<Configured> {
    let env = v.get("env");
    let env_str = |k: &str| env.and_then(|e| e.get(k)).and_then(Value::as_str).map(str::trim);
    if CLAUDE_CLOUD_SWITCHES.iter().any(|k| env_str(k).is_some_and(switch_on)) {
        return Some(Configured::Unknown);
    }
    let named = env_str("ANTHROPIC_MODEL")
        .filter(|m| !m.is_empty())
        .or_else(|| v.get("model").and_then(Value::as_str).map(str::trim).filter(|m| !m.is_empty()));
    named.map(|m| Configured::Named(m.to_string()))
}

/// The value `name` has in the environment a turn of `profile` gets: the
/// app's own, changed the way `engine::cli_env_ops` changes it.
fn child_env(profile: &Profile, settings: &Settings, name: &str) -> Option<String> {
    let mut v = std::env::var_os(name);
    for op in engine::cli_env_ops_with(profile, settings, None) {
        match op {
            engine::EnvOp::Set(k, val) if k == name => v = Some(val),
            engine::EnvOp::Remove(k) if k == name => v = None,
            _ => {}
        }
    }
    v.map(|x| x.to_string_lossy().into_owned())
}

/// A top-level key of a TOML file (before its first table): Some(Some(text))
/// for a plain string, Some(None) when it holds anything else, None when
/// it isn't there.
fn toml_top_value(text: &str, name: &str) -> Option<Option<String>> {
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            break;
        }
        let Some((key, rest)) = toml_key(line) else { continue };
        if key.len() != 1 || key[0] != name {
            continue;
        }
        let Some(value) = rest.strip_prefix('=') else { continue };
        let plain = toml_quoted(value.trim_start())
            .filter(|(_, after)| {
                let after = after.trim_start();
                after.is_empty() || after.starts_with('#')
            })
            .map(|(v, _)| v.trim().to_string())
            .filter(|v| !v.is_empty());
        return Some(plain);
    }
    None
}

/// Whether a config.toml names a model anywhere: a key or a table whose name
/// holds "model" (Grok Build's file format isn't documented: the safe side).
fn toml_names_a_model(text: &str) -> bool {
    text.lines().map(str::trim).filter(|l| !l.starts_with('#')).any(|line| {
        let head = line.trim_start_matches('[');
        toml_key(head).is_some_and(|(key, rest)| {
            let rest = rest.trim_start();
            (rest.starts_with('=') || rest.starts_with(']')) && key.iter().any(|k| k.to_ascii_lowercase().contains("model"))
        })
    })
}

/// The listing as the account's own setup has it: the model its CLI setup
/// names becomes the marked row (added when the CLI's list doesn't hold it),
/// and a setup Renviel can't read leaves no row marked. The saved list keeps
/// the CLI's own marks; this is applied to what the pickers get.
fn honour_configured(models: &mut Vec<ModelInfo>, profile: &Profile, settings: &Settings) {
    let Some(configured) = configured_model(profile, settings, None) else {
        return;
    };
    for m in models.iter_mut() {
        m.cli_default = false;
    }
    if let Configured::Named(id) = configured {
        match models.iter_mut().find(|m| m.slug == id) {
            Some(m) => m.cli_default = true,
            None if crate::model::is_choice_id(&id) => {
                let efforts = profile.provider.efforts().iter().map(|e| e.to_string()).collect();
                let mut row = info(&id, None, efforts);
                row.cli_default = true;
                models.insert(0, row);
            }
            None => {}
        }
    }
}

/// Providers whose list is printed by a spawned CLI — the reads that can
/// fail or hang. The rest are constants: nothing to keep for them.
fn spawns_cli(provider: Provider) -> bool {
    matches!(
        provider,
        Provider::Codex
            | Provider::OpenCode
            | Provider::Claude
            | Provider::Grok
            | Provider::Pi
            | Provider::Antigravity
    )
}

/// What tells one installed CLI build from another without running it: the
/// resolved binary (symlinks followed — `~/.local/bin/claude` points into
/// `versions/<v>`), its size and its modification time. A saved list is only
/// used for the build that printed it. None = no CLI found.
fn cli_version_key(provider: Provider, settings: &Settings) -> Option<String> {
    let bin = engine::resolve_binary(provider, settings)?;
    let real = std::fs::canonicalize(&bin).unwrap_or(bin);
    let meta = std::fs::metadata(&real).ok()?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Some(format!("{}|{}|{mtime}", real.display(), meta.len()))
}

/// What the CLI (or the profile's config) says right now; empty = it
/// couldn't be read.
fn live(provider: Provider, profile: Option<&Profile>, settings: &Settings) -> Vec<ModelInfo> {
    match provider {
        Provider::Codex => codex_models(profile, settings),
        Provider::Claude => claude_models(profile, settings),
        Provider::Grok => grok_models(profile, settings),
        Provider::OpenCode => opencode_models(provider, profile, settings),
        // the agent's own model option, read as the account (antigravity.rs);
        // without a sign-in there is none
        Provider::Antigravity => match (profile, engine::resolve_binary(Provider::Antigravity, settings)) {
            (Some(p), Some(bin)) => crate::antigravity::list_models(&bin, p, settings, std::time::Duration::from_secs(60)),
            _ => Vec::new(),
        },
        // `pi --list-models` as the account: the services it is signed in to
        Provider::Pi => profile.map(|p| pi_models(p, settings)).unwrap_or_default(),
        _ => static_models(provider, None),
    }
}

fn profile_home(p: &Profile) -> PathBuf {
    p.home_dir.clone().unwrap_or_else(|| p.provider.default_home())
}

fn info(slug: &str, name: Option<&str>, efforts: Vec<String>) -> ModelInfo {
    ModelInfo {
        slug: slug.to_string(),
        display_name: name.filter(|n| !n.trim().is_empty()).unwrap_or(slug).to_string(),
        description: String::new(),
        efforts,
        default_effort: None,
        context_window: None,
        max_context_window: None,
        cli_default: false,
        persistent: false,
    }
}

/// `Provider::static_models`, each carrying the provider's effort flag set;
/// `current` (the id the profile's config already selects) goes first.
fn static_models(provider: Provider, current: Option<String>) -> Vec<ModelInfo> {
    let efforts: Vec<String> = provider.efforts().iter().map(|e| e.to_string()).collect();
    let mut slugs: Vec<String> = current.into_iter().collect();
    for s in provider.static_models() {
        if !slugs.iter().any(|x| x == s) {
            slugs.push(s.to_string());
        }
    }
    slugs
        .iter()
        .map(|s| {
            let name = if provider == Provider::Grok { grok_name(s) } else { claude_name(provider, s) };
            let mut i = info(s, name.as_deref(), efforts.clone());
            match provider {
                // the levels the CLIs' own lists give, so the fallback offers
                // nothing a model ignores: Claude Code lists Haiku 4.5 without
                // any (its `--effort` changes nothing in that model's request,
                // probed on 2.1.289; Haiku 5.5 has them all, 2.1.358), Grok per
                // model
                Provider::Claude if s.contains("haiku-4") => i.efforts.clear(),
                Provider::Claude => i.default_effort = claude_default_effort(s),
                // "Reasoning effort is not supported when using the "auto"
                // model" (copilot 1.0.86's own error)
                Provider::Copilot if s == "auto" => i.efforts.clear(),
                Provider::Grok => (i.efforts, i.default_effort) = grok_efforts(s),
                _ => {}
            }
            i
        })
        .collect()
}

/// The level Claude Code runs a model at when none is named: its list doesn't
/// say, its docs do (code.claude.com/docs/en/model-config, 2026-12-28). By the
/// full id; None = not known (an alias, a model newer than that page).
fn claude_default_effort(id: &str) -> Option<String> {
    let mut parts = id.split('[').next()?.strip_prefix("claude-")?.split('-');
    let family = parts.next()?;
    let mut number = || parts.next().filter(|p| p.len() <= 2).and_then(|p| p.parse::<u32>().ok());
    let version = (number()?, number().unwrap_or(0));
    let level = match (family, version) {
        ("opus" | "sonnet", v) if v >= (5, 5) => "medium",
        ("haiku", (5, 5)) | ("fable", (5, 2)) => "medium",
        ("opus", (4, 7)) => "xhigh",
        ("opus" | "sonnet", v) if v >= (4, 6) => "high",
        ("fable", (5, 0 | 1)) => "high",
        _ => return None,
    };
    Some(level.to_string())
}

/// The names Claude's own picker shows for its model ids ("Opus 5.5"),
/// for the fallback list; an unknown id keeps its slug.
fn claude_name(provider: Provider, slug: &str) -> Option<String> {
    if provider != Provider::Claude {
        return None;
    }
    Some(
        match slug {
            "sonnet" => "Sonnet (latest)",
            "opus" => "Opus (latest)",
            "fable" => "Fable (latest)",
            "haiku" => "Haiku (latest)",
            "opusplan" => "Opus plan",
            _ => return claude_id_name(slug),
        }
        .to_string(),
    )
}

/// A full Claude model id read as family + version, the way Claude names
/// it: `claude-opus-5-5` → "Opus 5.5", `claude-haiku-4-5-20251001` →
/// "Haiku 4.5", `claude-opus-5[1m]` → "Opus 5 (1M context)". None for
/// anything that isn't shaped like one (an alias, another vendor's id).
fn claude_id_name(id: &str) -> Option<String> {
    let (base, long) = match id.strip_suffix("[1m]") {
        Some(b) => (b, true),
        None => (id, false),
    };
    let mut parts = base.strip_prefix("claude-")?.split('-');
    let family = parts.next().filter(|f| !f.is_empty() && f.chars().all(|c| c.is_ascii_lowercase()))?;
    // one or two short numbers; a release date (20251001) is not a version
    let version: Vec<&str> = parts
        .take_while(|p| !p.is_empty() && p.len() <= 2 && p.chars().all(|c| c.is_ascii_digit()))
        .take(2)
        .collect();
    if version.is_empty() {
        return None;
    }
    let mut name = family[..1].to_ascii_uppercase() + &family[1..] + " " + &version.join(".");
    if long {
        name.push_str(" (1M context)");
    }
    Some(name)
}

/// `bin` set up like a turn's process (engine::build_command): the
/// profile's home redirect and fixed env, inherited billing keys stripped
/// unless API billing is allowed, login-token vars always stripped.
fn listing_command(bin: &Path, provider: Provider, profile: Option<&Profile>, settings: &Settings) -> std::process::Command {
    let mut cmd = engine::base_std_command(bin);
    if let Some(p) = profile {
        let home = profile_home(p);
        for var in provider.home_envs() {
            cmd.env(var, &home);
        }
        for (k, v) in provider.profile_env(&home) {
            cmd.env(k, v);
        }
    }
    if !settings.allow_api_billing {
        for var in provider.billing_env_vars() {
            cmd.env_remove(var);
        }
    }
    for var in provider.auth_env_vars() {
        cmd.env_remove(var);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    // a listing isn't about a project: not whatever folder the app was started
    // from (its CLAUDE.md, settings, `.opencode` plugins; on Windows the
    // folder a shim's bare `node` would be looked up in first)
    engine::pin_to_app_dir(&mut cmd);
    // own group → a timeout can stop whatever the CLI spawned, too
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    engine::no_console_window_std(&mut cmd);
    cmd
}

/// stdout of a listing CLI that exited successfully within LIST_TIMEOUT.
/// A failed run prints an error, not a catalog — never parse it as one.
fn run_listing(mut cmd: std::process::Command) -> Option<String> {
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    // read concurrently: `codex debug models` prints more than a pipe holds
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.read_to_end(&mut out);
        let _ = tx.send(out);
    });
    let deadline = Instant::now() + LIST_TIMEOUT;
    let ok = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                crate::kill_tree(child.id());
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    // something the CLI left running may still hold stdout open — a short
    // grace for the tail, never a wait on it
    let out = rx.recv_timeout(Duration::from_secs(2)).ok()?;
    ok.then(|| String::from_utf8_lossy(&out).into_owned())
}

/// Claude Code lists its models itself: `claude -p` in stream-json mode
/// answers a control request on stdin (the Agent SDK's channel) before any
/// prompt is sent, so no model is called and no login is needed. `list_models`
/// is asked first and `initialize` (whose answer carries the same `models`)
/// when a CLI doesn't know it — both answer on 2.1.278 and 2.1.289. The list
/// follows the account (plan, 1M-context access) and the CLI build, which is
/// why it runs as the profile.
fn claude_models(profile: Option<&Profile>, settings: &Settings) -> Vec<ModelInfo> {
    let Some(bin) = engine::resolve_binary(Provider::Claude, settings) else {
        return vec![];
    };
    let mut cmd = listing_command(&bin, Provider::Claude, profile, settings);
    claude_listing_args(&mut cmd);
    claude_control(cmd).map(|models| parse_claude_models(&models)).unwrap_or_default()
}

/// The control subtypes whose answer holds `models`, in the order asked.
const CLAUDE_LIST_SUBTYPES: [&str; 2] = ["list_models", "initialize"];

fn claude_listing_args(cmd: &mut std::process::Command) {
    cmd.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]);
    // only the list is wanted: none of the account's own MCP servers started
    cmd.arg("--strict-mcp-config");
    // the CLI's documented switch for telemetry / update checks
    cmd.env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    // (the working directory is the app's own folder: `listing_command` pins it)
    cmd.stdin(Stdio::piped());
}

/// Runs the prepared `claude` and returns the `models` array of its answer.
/// The process never outlives the call: stdin is closed (the CLI then exits
/// by itself) and whatever is left after a moment is killed with its group.
fn claude_control(mut cmd: std::process::Command) -> Option<Value> {
    let mut child = cmd.spawn().ok()?;
    let mut stdin = child.stdin.take();
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    if let Some(stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            for line in crate::lossy_lines::lines(stdout) {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
    }
    let deadline = Instant::now() + CONTROL_TIMEOUT;
    let mut found = None;
    'ask: for (i, subtype) in CLAUDE_LIST_SUBTYPES.iter().enumerate() {
        let id = format!("renviel-models-{i}");
        let line = claude_control_request(&id, subtype);
        let sent = stdin.as_mut().is_some_and(|s| writeln!(s, "{line}").and_then(|_| s.flush()).is_ok());
        if !sent {
            break;
        }
        loop {
            // a timeout, or stdout closed: the CLI is gone or will never answer
            let Ok(reply) = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) else {
                break 'ask;
            };
            match claude_control_reply(&reply, &id) {
                Some(Some(models)) => {
                    found = Some(models);
                    break 'ask;
                }
                // answered, without a list ("Unsupported control request subtype")
                Some(None) => break,
                None => {}
            }
        }
    }
    drop(stdin);
    let gone = Instant::now() + Duration::from_secs(1);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < gone => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                crate::kill_tree(child.id());
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
        }
    }
    found
}

/// One line of the SDK control protocol (serde_json: a hand-built line with
/// a bad escape ends the CLI).
fn claude_control_request(id: &str, subtype: &str) -> String {
    serde_json::json!({"type": "control_request", "request_id": id, "request": {"subtype": subtype}}).to_string()
}

/// None = not the answer to `id` (another line of the stream); Some(None) =
/// the answer, without models; Some(Some(models)) = the non-empty array.
fn claude_control_reply(line: &str, id: &str) -> Option<Option<Value>> {
    let v: Value = serde_json::from_str(line).ok()?;
    if v.get("type").and_then(Value::as_str) != Some("control_response") {
        return None;
    }
    let r = v.get("response")?;
    if r.get("request_id").and_then(Value::as_str) != Some(id) {
        return None;
    }
    Some(
        r.pointer("/response/models")
            .filter(|_| r.get("subtype").and_then(Value::as_str) == Some("success"))
            .filter(|m| m.as_array().is_some_and(|a| !a.is_empty()))
            .cloned(),
    )
}

/// A row Claude Code lists that no turn can run: a model the CLI's own build
/// is too old for comes as `{"value":"cc-update-required-1","displayName":
/// "Opus 5.5 (disabled)","description":"Update to 2.1.280+ to use Opus 5.5"}`
/// (seen on 2.1.326, which is newer than it asks for). It is never offered,
/// and a list saved with one drops it when read.
fn placeholder_model(slug: &str, name: &str) -> bool {
    slug.starts_with("cc-update-required") || name.trim_end().ends_with("(disabled)")
}

/// `models[]` of the control answer: `{value, resolvedModel, displayName,
/// description, supportedEffortLevels[], supportsThinkingOff}` (Haiku 4.5 has
/// no levels).
/// - `value` is what `--model` takes (`opus`, `sonnet[1m]`, a full id) and
///   `displayName` / `description` are Claude's own picker texts.
/// - the "default" entry is not a row: the pickers already have "Auto" (no
///   `--model`), so it only marks the row it resolves to as the CLI default.
/// - each alias is followed, after the CLI's own rows, by the full id it
///   resolves to today ("Opus 5.5" = `claude-opus-5-5`): a way to pin a
///   version, and what keeps an id saved from the old hand-kept list a
///   listed model with its effort levels.
/// - a placeholder row (`placeholder_model`) is left out.
fn parse_claude_models(models: &Value) -> Vec<ModelInfo> {
    let text = |m: &Value, k: &str| m.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let mut default_id = None;
    let mut out: Vec<ModelInfo> = Vec::new();
    let mut pinned: Vec<ModelInfo> = Vec::new();
    // per row of `out`: the full id it runs today
    let mut resolves_to: Vec<Option<String>> = Vec::new();
    for m in models.as_array().into_iter().flatten() {
        let Some(value) = text(m, "value") else { continue };
        let resolved = text(m, "resolvedModel");
        if value == "default" {
            default_id = resolved;
            continue;
        }
        if placeholder_model(&value, text(m, "displayName").as_deref().unwrap_or_default()) {
            continue;
        }
        if out.iter().any(|x| x.slug == value) {
            continue;
        }
        let mut efforts: Vec<String> = m
            .get("supportedEffortLevels")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|e| e.as_str().map(String::from)).collect())
            .unwrap_or_default();
        // thinking off, below the weakest level, only where the CLI says the
        // model can do without (`supportsThinkingOff`, 2.1.326: false for the
        // Claude 5 models, whose requests stay adaptive with it). An older CLI
        // without the field offers no Off; a model without levels neither
        // (one "Off" alone would leave no way to name thinking on)
        if m.get("supportsThinkingOff").and_then(Value::as_bool) == Some(true) && !efforts.is_empty() {
            efforts.insert(0, crate::model::THINKING_OFF.to_string());
        }
        let mut i = info(&value, text(m, "displayName").as_deref(), efforts.clone());
        i.description = text(m, "description").unwrap_or_default();
        let default_effort = claude_default_effort(resolved.as_deref().unwrap_or(&value)).filter(|e| efforts.contains(e));
        i.default_effort = default_effort.clone();
        out.push(i);
        if let Some(id) = resolved.as_deref().filter(|id| *id != value) {
            if let Some(name) = claude_id_name(id).filter(|_| !pinned.iter().any(|x| x.slug == id)) {
                let mut p = info(id, Some(&name), efforts);
                p.description = id.to_string();
                p.default_effort = default_effort;
                pinned.push(p);
            }
        }
        resolves_to.push(resolved);
    }
    // the first row that runs the same model as "default"
    if let Some(i) = default_id.as_ref().and_then(|d| resolves_to.iter().position(|r| r.as_ref() == Some(d))) {
        out[i].cli_default = true;
    }
    pinned.retain(|p| !out.iter().any(|x| x.slug == p.slug));
    out.extend(pinned);
    out
}

/// `grok models` prints its list and exits (grok 1.0.41, no login needed):
///
/// ```text
/// You are not authenticated.
///
/// Default model: grok-4.6
///
/// Available models:
///   * grok-4.6 (default)
///   - grok-4.5
/// ```
fn grok_models(profile: Option<&Profile>, settings: &Settings) -> Vec<ModelInfo> {
    let Some(bin) = engine::resolve_binary(Provider::Grok, settings) else {
        return vec![];
    };
    let mut cmd = listing_command(&bin, Provider::Grok, profile, settings);
    cmd.arg("models");
    let mut models = run_listing(cmd).map(|out| parse_grok_models(&out)).unwrap_or_default();
    let home = profile.map(profile_home).unwrap_or_else(|| Provider::Grok.default_home());
    // the list the CLI just fetched for this account, as it keeps it
    let kept = if engine::is_grok_2(&bin) == Some(true) { home.join("agent-host/models_cache.json") } else { home.join("models_cache.json") };
    if let Some(v) = std::fs::read_to_string(kept).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()) {
        grok_details(&mut models, &v);
    }
    models
}

/// The name and the levels of the listed models, from the CLI's own copy of
/// the account's list (`models_cache.json`; undocumented, so a file of another
/// shape changes nothing). `grok models` prints ids only, and what a model
/// takes depends on the account: on a free plan 2.0.25 lists Grok 4.7 with one
/// level and ignores `--effort` ("Grok 4.7 has no effort levels", 2026-12-25),
/// while 1.0.116 gives the same account low…xhigh. Rows are never added: which
/// models there are is what `grok models` prints.
fn grok_details(models: &mut [ModelInfo], cache: &serde_json::Value) {
    const LADDER: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
    let text = |v: &serde_json::Value, k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_string);
    let Some(entries) = cache.get("models").and_then(|m| m.as_object()) else { return };
    for m in models.iter_mut().filter(|m| m.slug != "default") {
        // 2.x: rows by number, the id in `name`; 1.x: rows by id, all in `info`
        let two = entries.values().find(|e| text(e, "name").as_deref() == Some(m.slug.as_str()));
        let one = entries.get(&m.slug).and_then(|e| e.get("info"));
        let (name, levels, default): (_, Option<Vec<String>>, _) = if let Some(e) = two {
            let levels = e.get("parameterDefinitions").and_then(|d| d.as_array()).map(|defs| {
                defs.iter()
                    .filter(|d| matches!(text(d, "id").as_deref(), Some("reasoning_effort" | "effort")))
                    .filter_map(|d| d.pointer("/parameterType/enumParameter/values")?.as_array())
                    .flatten()
                    .filter_map(|v| text(v, "value"))
                    .collect()
            });
            (text(e, "clientDisplayName"), levels, None)
        } else if let Some(i) = one {
            let levels = i.get("reasoning_efforts").and_then(|l| l.as_array());
            let on = i.get("supports_reasoning_effort").and_then(|b| b.as_bool()) != Some(false);
            (
                text(i, "name"),
                levels.map(|l| l.iter().filter(|_| on).filter_map(|v| text(v, "value")).collect()),
                text(i, "reasoning_effort"),
            )
        } else {
            continue;
        };
        if let Some(n) = name.filter(|n| !n.trim().is_empty()) {
            m.display_name = n;
        }
        if let Some(levels) = levels {
            m.efforts = LADDER.iter().filter(|l| levels.iter().any(|x| x == *l)).map(|l| l.to_string()).collect();
            // one level is no choice, and the CLI calls it none
            if m.efforts.len() < 2 {
                m.efforts.clear();
            }
            let default = default.or_else(|| m.default_effort.take());
            m.default_effort = default.filter(|d| m.efforts.contains(d));
        }
    }
}

/// "grok-4.7" → "Grok 4.7", until the CLI's own name is read
fn grok_name(slug: &str) -> Option<String> {
    let v = slug.strip_prefix("grok-")?;
    (v.starts_with(|c: char| c.is_ascii_digit()) && v.chars().all(|c| c.is_ascii_digit() || c == '.')).then(|| format!("Grok {v}"))
}

/// The levels each Grok model takes, as grok 1.0.41's own catalog has them
/// (`"reasoning_efforts"` per model, 2026-10-21; undocumented, may change; the
/// CLI refuses a turn with a level its model doesn't advertise); 4.7's from
/// docs.grok.com (2026-12-28). Weakest
/// first; the model's default second. `npm run model-watch` compares this with the installed CLI.
pub(crate) const GROK_MODEL_EFFORTS: &[(&str, &[&str], &str)] = &[
    ("grok-4.7", &["low", "medium", "high", "xhigh"], "high"),
    ("grok-4.6", &["low", "medium", "high", "xhigh"], "high"),
    ("grok-4.5", &["low", "medium", "high"], "high"),
];

/// A Grok model's own levels and default. For a model this table doesn't know
/// yet, the three every Grok model had so far: a level the model doesn't list
/// fails the whole turn ("unknown effort level 'xhigh'; use one of: low,
/// medium, high", 1.0.116 and 2.0.25).
fn grok_efforts(slug: &str) -> (Vec<String>, Option<String>) {
    match GROK_MODEL_EFFORTS.iter().find(|(id, _, _)| *id == slug) {
        Some((_, levels, default)) => (levels.iter().map(|e| e.to_string()).collect(), Some(default.to_string())),
        None => (Provider::Grok.efforts().iter().map(|e| e.to_string()).collect(), None),
    }
}

/// The bulleted ids after "Available models:"; the marked one is the CLI's
/// default. Grok 2's `default` is its Auto: alone, it stands for a list that
/// couldn't be read (signed out) and is no list; among others it is a choice
/// without levels, never one sent for the person (`-m default` fails on an
/// account of its own endpoint, where no `-m` works). `grok models` prints no levels: each model takes its own from
/// `GROK_MODEL_EFFORTS`.
fn parse_grok_models(out: &str) -> Vec<ModelInfo> {
    let mut models: Vec<ModelInfo> = Vec::new();
    let mut listing = false;
    for line in out.lines() {
        let line = crate::strip_ansi(line);
        let l = line.trim();
        if l.to_ascii_lowercase().starts_with("available models") {
            listing = true;
            continue;
        }
        let Some(rest) = l.strip_prefix("* ").or_else(|| l.strip_prefix("- ")).or_else(|| l.strip_prefix("• ")) else {
            continue;
        };
        let Some(slug) = rest.split_whitespace().next() else { continue };
        let id_like = slug.chars().all(|c| c.is_ascii_alphanumeric() || "-_./:".contains(c));
        if !listing || !id_like || models.iter().any(|m| m.slug == slug) {
            continue;
        }
        if slug == "default" {
            models.push(info(slug, Some("Auto"), vec![]));
            continue;
        }
        let (efforts, default) = grok_efforts(slug);
        let mut i = info(slug, grok_name(slug).as_deref(), efforts);
        i.default_effort = default;
        i.cli_default = rest.contains("(default)") && !models.iter().any(|m| m.cli_default);
        models.push(i);
    }
    if models.iter().all(|m| m.slug == "default") {
        return vec![];
    }
    models
}

/// The last list each account's CLI printed, in
/// `~/.renviel/model-catalogs.json`: `"<profile id>:<provider>"` → the CLI
/// build it came from and the models. Model ids and names only, nothing of
/// the account.
mod saved {
    use super::*;

    #[derive(Serialize, Deserialize)]
    struct Entry {
        /// `cli_version_key` of the CLI that printed the list
        version: String,
        models: Vec<ModelInfo>,
    }

    type File = BTreeMap<String, Entry>;

    /// one reader-writer at a time: listings of several pickers overlap
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn path() -> PathBuf {
        crate::store::app_dir().join("model-catalogs.json")
    }

    /// "-" = the CLI's own (global) setup, no profile
    fn key(profile_id: Option<&str>, provider: Provider) -> String {
        format!("{}:{}", profile_id.unwrap_or("-"), provider.as_str())
    }

    fn load() -> File {
        crate::store::read_json(&path()).unwrap_or_default()
    }

    fn store(file: &File) {
        let _ = crate::store::create_private_dir(&crate::store::app_dir());
        if let Err(e) = crate::store::try_write_json(&path(), file) {
            crate::store::log_error(&e);
        }
    }

    /// The saved list, only for the CLI build that printed it.
    pub fn get(profile_id: Option<&str>, provider: Provider, version: &str) -> Option<Vec<ModelInfo>> {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let e = load().remove(&key(profile_id, provider))?;
        let models = runnable(e.models);
        (e.version == version && !models.is_empty()).then_some(models)
    }

    /// Written only when something changed (a picker opens often).
    pub fn put(profile_id: Option<&str>, provider: Provider, version: &str, models: &[ModelInfo]) {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut file = load();
        let k = key(profile_id, provider);
        let same = |e: &Entry| e.version == version && serde_json::to_value(&e.models).ok() == serde_json::to_value(models).ok();
        if file.get(&k).is_some_and(same) {
            return;
        }
        file.insert(k, Entry { version: version.to_string(), models: models.to_vec() });
        store(&file);
    }

    /// Every account's saved list of `provider` for this CLI build, in one
    /// (a model listed by two accounts once).
    pub fn all(provider: Provider, version: &str) -> Vec<ModelInfo> {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let suffix = format!(":{}", provider.as_str());
        let mut out: Vec<ModelInfo> = Vec::new();
        for (k, e) in load() {
            if k.ends_with(&suffix) && e.version == version {
                for m in runnable(e.models) {
                    if !out.iter().any(|o| o.slug == m.slug) {
                        out.push(m);
                    }
                }
            }
        }
        out
    }

    /// a list saved before `placeholder_model` rows were left out drops them,
    /// and one saved while `CODEX_PERSISTENT` was among the levels moves it out
    pub(super) fn runnable(models: Vec<ModelInfo>) -> Vec<ModelInfo> {
        let mut models: Vec<ModelInfo> = models.into_iter().filter(|m| !placeholder_model(&m.slug, &m.display_name)).collect();
        for m in &mut models {
            let all = m.efforts.len();
            m.efforts.retain(|e| e != CODEX_PERSISTENT);
            m.persistent |= m.efforts.len() < all;
            m.default_effort = m.default_effort.take().filter(|e| e != CODEX_PERSISTENT);
        }
        models
    }

    pub fn forget(profile_id: &str) {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut file = load();
        let before = file.len();
        let prefix = format!("{profile_id}:");
        file.retain(|k, _| !k.starts_with(&prefix));
        if file.len() != before {
            store(&file);
        }
    }
}

/// `codex debug models` (JSON) — visible models with their own reasoning
/// levels; the catalog follows the account's plan and CODEX_HOME config.
fn codex_models(profile: Option<&Profile>, settings: &Settings) -> Vec<ModelInfo> {
    let Some(bin) = engine::resolve_binary(Provider::Codex, settings) else {
        return vec![];
    };
    let mut cmd = listing_command(&bin, Provider::Codex, profile, settings);
    cmd.args(["debug", "models"]);
    run_listing(cmd).map(|out| parse_codex_models(&out)).unwrap_or_default()
}

/// GPT-6.3 Astra lists this after "ultra" (codex 0.177.3 on), but it is a mode
/// of work: a job of up to 24 hours that goes on past the request and can use
/// up a plan. Never one of the levels: the chat offers it on its own, once
/// the person turned it on in Settings (`Settings::codex_persistent`).
pub(crate) const CODEX_PERSISTENT: &str = "persistent";

fn parse_codex_models(out: &str) -> Vec<ModelInfo> {
    let Ok(v) = serde_json::from_str::<Value>(out) else {
        return vec![];
    };
    let Some(arr) = v.get("models").and_then(|m| m.as_array()) else {
        return vec![];
    };
    // Codex orders its models by `priority` (lowest first) and runs the first
    // when nothing names one (codex-cli 0.155.1 against fake-responses.py with
    // no -m: the request asked for the priority-1 model at its own default
    // level, though `debug models` printed another first)
    let mut arr: Vec<&Value> = arr.iter().collect();
    arr.sort_by_key(|m| m.get("priority").and_then(Value::as_i64).unwrap_or(i64::MAX));
    let mut out: Vec<ModelInfo> = arr
        .into_iter()
        .filter_map(|m| {
            let slug = m.get("slug")?.as_str()?;
            let visible = m.get("visibility").and_then(|x| x.as_str()).is_none_or(|x| x == "list");
            if !visible {
                return None;
            }
            let efforts = m
                .get("supported_reasoning_levels")
                .and_then(|e| e.as_array())
                .map(|a| a.iter().filter_map(|e| e.get("effort")?.as_str()).map(String::from).collect::<Vec<_>>())
                .unwrap_or_default();
            let (long, efforts): (Vec<String>, Vec<String>) = efforts.into_iter().partition(|e| e == CODEX_PERSISTENT);
            let mut i = info(slug, m.get("display_name").and_then(|x| x.as_str()), efforts);
            i.persistent = !long.is_empty();
            i.description = m.get("description").and_then(|x| x.as_str()).unwrap_or("").to_string();
            i.default_effort = m.get("default_reasoning_level").and_then(|x| x.as_str()).filter(|e| *e != CODEX_PERSISTENT).map(String::from);
            i.context_window = m.get("context_window").and_then(|x| x.as_u64()).filter(|w| *w > 0);
            // what the model could take at most: only when it says more than the
            // window Codex runs it with (gpt-6.1-sol: 500k, up to 872k)
            i.max_context_window = m
                .get("max_context_window")
                .and_then(|x| x.as_u64())
                .filter(|w| i.context_window.is_some_and(|c| *w > c));
            Some(i)
        })
        .collect();
    if let Some(first) = out.first_mut() {
        first.cli_default = true;
    }
    out
}

/// `opencode models --verbose`: only the providers connected in the
/// profile's own auth.json (plus env keys a turn would keep) — the global
/// ~/.local/share/opencode login listed models this account can't use.
fn opencode_models(provider: Provider, profile: Option<&Profile>, settings: &Settings) -> Vec<ModelInfo> {
    let Some(bin) = engine::resolve_binary(provider, settings) else {
        return vec![];
    };
    let mut cmd = listing_command(&bin, provider, profile, settings);
    cmd.args(["models", "--verbose"]);
    let mut models = run_listing(cmd).map(|out| parse_opencode_models(&out)).unwrap_or_default();
    if profile.is_some_and(|p| chatgpt_in_opencode(&profile_home(p))) {
        models.retain(|m| !(m.slug.starts_with("openai/") && m.slug.ends_with("-flex")));
    }
    models
}

/// The OpenAI models of this OpenCode account run on a ChatGPT sign-in, not a key.
fn chatgpt_in_opencode(home: &Path) -> bool {
    crate::read_json(&home.join("opencode/auth.json")).is_some_and(|v| v["openai"]["type"] == "oauth")
}

/// The model a turn of this OpenCode account names when nobody chose one, or
/// None: OpenCode picks, by its own rules.
///
/// OpenCode lists each OpenAI model in a "flex" version too, which a ChatGPT
/// sign-in is refused ("Unsupported service_tier: flex"), and left to itself it
/// takes one of those: the last by name of the GPT-5 family (1.19.6,
/// 2026-12-24), so the first message of a new account failed. Here is its own
/// pick without the flex, fast and pro versions (the last two spend the plan
/// faster, which nobody asked for).
///
/// Only where it would land on that sign-in: it takes a key's service before
/// any sign-in, ChatGPT before the other sign-ins (read from its own
/// `/config/providers`), and what a config, an agent or a session names before
/// all of them. Its config can't say this instead: naming the service there
/// (a `blacklist`) makes it the one OpenCode prefers.
///
/// `project` false: an untrusted folder, whose config OpenCode isn't given.
pub(crate) fn opencode_pick(profile: &Profile, session: &crate::model::Session, settings: &Settings, project: bool) -> Option<String> {
    let home = profile_home(profile);
    let auth = crate::read_json(&home.join("opencode/auth.json"))?;
    let auth = auth.as_object()?;
    if auth.get("openai")?["type"] != "oauth" || auth.values().any(|c| c["type"] != "oauth") {
        return None;
    }
    let listed = cli_version_key(Provider::OpenCode, settings)
        .and_then(|v| saved::get(Some(profile.id.as_str()), Provider::OpenCode, &v))
        .unwrap_or_default();
    // a session goes on with the model it has, whatever that is; one that was
    // refused would go on with the refused one
    if session.cli_session_id.is_some() {
        let refused = session.messages.iter().any(|m| m.kind == "error" && m.text.contains("service_tier: flex"));
        return refused.then(|| plain_gpt(&listed));
    }
    let env = |v: &str| child_env(profile, settings, v).is_some_and(|x| !x.trim().is_empty());
    if ["OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT", "OPENCODE_CONFIG_DIR"].iter().any(|v| env(v)) {
        return None;
    }
    let plan = settings.permission(Provider::OpenCode) == "plan";
    let own_services = opencode_config_services(&home.join("opencode"), project.then_some(session.workdir.as_path()), plan)?;
    // a service nobody signed in to here: a key in the environment, which goes
    // first (one a config defines comes after the sign-in, unless it has such a
    // key too: only when keys may reach the CLI)
    let named = |id: &str| !settings.allow_api_billing && own_services.contains(id);
    let known = |m: &ModelInfo| m.slug.split('/').next().is_some_and(|id| id == "opencode" || auth.contains_key(id) || named(id));
    if !listed.iter().all(known) {
        return None;
    }
    // the models last used in OpenCode itself come before its rule: the first
    // that is there (named here only when it is this sign-in's, or when it
    // comes after a flex one OpenCode would have taken)
    let state = std::env::var_os("XDG_STATE_HOME").map(PathBuf::from).or_else(|| dirs::home_dir().map(|h| h.join(".local/state")));
    let recent = state.and_then(|d| crate::read_json(&d.join("opencode/model.json"))).map(|v| v["recent"].clone()).unwrap_or_default();
    recent_pick(&listed, &recent).unwrap_or_else(|| Some(plain_gpt(&listed)))
}

/// Some(None) = OpenCode takes a recent model that is fine as it is.
fn recent_pick(listed: &[ModelInfo], recent: &Value) -> Option<Option<String>> {
    let mut flex = false;
    for r in recent.as_array().into_iter().flatten() {
        let slug = format!("{}/{}", r["providerID"].as_str().unwrap_or(""), r["modelID"].as_str().unwrap_or(""));
        if slug.starts_with("openai/") && slug.ends_with("-flex") {
            flex = true;
        } else if listed.iter().any(|m| m.slug == slug) {
            return Some((flex || slug.starts_with("openai/")).then_some(slug));
        }
    }
    None
}

/// OpenCode's rule (its `Provider.sort`: the GPT-5 family, then the last by
/// name) over the plain models. Without a list yet, what it comes to in 1.19.6.
fn plain_gpt(listed: &[ModelInfo]) -> String {
    let variant = |id: &str| ["-flex", "-fast", "-ultrafast", "-pro"].iter().any(|e| id.ends_with(e));
    listed
        .iter()
        .map(|m| m.slug.as_str())
        .filter(|s| s.starts_with("openai/") && !variant(s))
        .max_by_key(|s| (s.contains("gpt-5"), *s))
        .unwrap_or("openai/gpt-5.6-terra")
        .to_string()
}

/// The services the person's config names (the account's, and with `project`
/// the folder's up to its repository's root), or None when it says which model
/// or service runs: a `model`, one for the agent the turn runs as, or services
/// without OpenAI among them (OpenCode keeps to those it names). One that
/// can't be read counts as a choice.
fn opencode_config_services(own: &Path, project: Option<&Path>, plan: bool) -> Option<std::collections::HashSet<String>> {
    // the outermost first: a nearer one's word wins
    let mut dirs = vec![own.to_path_buf()];
    let mut nearer = Vec::new();
    for d in project.into_iter().flat_map(Path::ancestors) {
        nearer.extend([d.join(".opencode"), d.to_path_buf()]);
        if d.join(".git").exists() {
            break;
        }
    }
    dirs.extend(nearer.into_iter().rev());
    dirs.extend(dirs::home_dir().map(|h| h.join(".opencode")));
    let mut configs = Vec::new();
    for d in &dirs {
        // (config.json is OpenCode's only in its own folder)
        let files: &[&str] = if d == own { &["config.json", "opencode.json", "opencode.jsonc"] } else { &["opencode.json", "opencode.jsonc"] };
        for f in files.iter().map(|f| d.join(f)).filter(|f| f.is_file()) {
            let text = std::fs::read_to_string(&f).ok()?;
            configs.push(serde_json::from_str::<Value>(&without_trailing_commas(&crate::strip_json_comments(&text))).ok()?);
        }
    }
    let default = configs.iter().rev().find_map(|v| v["default_agent"].as_str()).unwrap_or("build");
    let agent = if plan { "plan" } else { default };
    let mut services = std::collections::HashSet::new();
    for v in &configs {
        let has = |list: &Value, what: &dyn Fn(&str) -> bool| list.as_array().is_some_and(|l| l.iter().filter_map(Value::as_str).any(what));
        let openai = |id: &str| id == "openai";
        if !v["model"].is_null()
            || ["agent", "mode"].iter().any(|k| !v[*k][agent]["model"].is_null())
            || has(&v["disabled_providers"], &openai)
            || (v["enabled_providers"].is_array() && !has(&v["enabled_providers"], &openai))
            || !v["provider"]["openai"]["whitelist"].is_null()
            || has(&v["provider"]["openai"]["blacklist"], &|m| m.ends_with("-flex"))
        {
            return None;
        }
        services.extend(v["provider"].as_object().into_iter().flat_map(|p| p.keys().cloned()));
    }
    let says = |f: PathBuf| std::fs::read_to_string(f).is_ok_and(|t| t.lines().any(|l| l.trim_start().starts_with("model:")));
    if dirs.iter().any(|d| ["agent", "agents", "mode", "modes"].iter().any(|k| says(d.join(k).join(format!("{agent}.md"))))) {
        return None;
    }
    (services.is_empty() || services.contains("openai")).then_some(services)
}

/// JSON with the commas before a `}` or `]` gone, which OpenCode allows.
pub(crate) fn without_trailing_commas(src: &str) -> String {
    let mut out = String::with_capacity(src.len());
    let (mut in_str, mut escaped) = (false, false);
    for (i, c) in src.char_indices() {
        if in_str {
            in_str = escaped || c != '"';
            escaped = !escaped && c == '\\';
        } else if c == '"' {
            in_str = true;
        } else if c == ',' && src[i + 1..].trim_start().starts_with(['}', ']']) {
            continue;
        }
        out.push(c);
    }
    out
}

/// Object keys in document order. serde_json's Map is a BTreeMap in this
/// build (no `preserve_order`), which sorted opencode's variants
/// alphabetically — the effort slider read high, low, medium, minimal.
struct OrderedKeys(Vec<String>);

impl<'de> Deserialize<'de> for OrderedKeys {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Keys;
        impl<'de> serde::de::Visitor<'de> for Keys {
            type Value = OrderedKeys;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("an object")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<OrderedKeys, A::Error> {
                let mut keys = Vec::new();
                while let Some((k, _)) = map.next_entry::<String, serde::de::IgnoredAny>()? {
                    keys.push(k);
                }
                Ok(OrderedKeys(keys))
            }
        }
        d.deserialize_map(Keys)
    }
}

#[derive(Deserialize)]
struct OpencodeModel {
    #[serde(default)]
    id: String,
    #[serde(default, rename = "providerID", alias = "providerId")]
    provider_id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    limit: Option<OpencodeLimit>,
}

#[derive(Deserialize)]
struct OpencodeLimit {
    #[serde(default)]
    context: Option<u64>,
}

/// Read apart from the rest, so an odd `variants` value only drops the
/// efforts, not the model.
#[derive(Deserialize)]
struct OpencodeVariants {
    /// keys = exactly what `--variant` accepts, in opencode's own order
    /// (built from ordered arrays such as none … xhigh)
    #[serde(default)]
    variants: Option<OrderedKeys>,
}

/// `provider/model` lines, each followed by a pretty-printed JSON metadata
/// block (`{` … `}` at column 0).
fn parse_opencode_models(text: &str) -> Vec<ModelInfo> {
    let mut models = Vec::new();
    let mut block = String::new();
    let mut in_block = false;
    for line in text.lines() {
        if !in_block && line == "{" {
            in_block = true;
            block.clear();
        }
        if !in_block {
            continue;
        }
        block.push_str(line);
        block.push('\n');
        if line != "}" {
            continue;
        }
        in_block = false;
        let Ok(m) = serde_json::from_str::<OpencodeModel>(&block) else { continue };
        if m.id.is_empty() || m.provider_id.is_empty() {
            continue;
        }
        let efforts = serde_json::from_str::<OpencodeVariants>(&block)
            .ok()
            .and_then(|v| v.variants)
            .map(|v| v.0)
            .unwrap_or_default();
        let mut i = info(&format!("{}/{}", m.provider_id, m.id), Some(m.name.as_deref().unwrap_or(&m.id)), efforts);
        i.context_window = m.limit.and_then(|l| l.context).filter(|w| *w > 0);
        models.push(i);
    }
    models
}

fn pi_models(profile: &Profile, settings: &Settings) -> Vec<ModelInfo> {
    let Some(bin) = engine::resolve_binary(Provider::Pi, settings) else {
        return vec![];
    };
    let mut cmd = listing_command(&bin, Provider::Pi, Some(profile), settings);
    cmd.arg("--list-models");
    run_listing(cmd).map(|out| crate::pi::parse_models(&out)).unwrap_or_default()
}

/// A TOML "basic" or 'literal' string at the start of `s` → (text, rest).
fn toml_quoted(s: &str) -> Option<(String, &str)> {
    if let Some(r) = s.strip_prefix('\'') {
        let end = r.find('\'')?;
        return Some((r[..end].to_string(), &r[end + 1..]));
    }
    let r = s.strip_prefix('"')?;
    let mut out = String::new();
    let mut chars = r.char_indices();
    while let Some((i, c)) = chars.next() {
        match c {
            '"' => return Some((out, &r[i + 1..])),
            // every TOML escape (1.1's \e and \xHH too): a key spelled
            // `"r\u0065nviel"` is the key `renviel` to the CLI that reads it.
            // An escape TOML doesn't have makes the string invalid: None
            '\\' => {
                let e = chars.next()?.1;
                let hex = |n: usize, chars: &mut std::str::CharIndices| -> Option<char> {
                    let digits: String = (0..n).map(|_| chars.next().map(|(_, c)| c)).collect::<Option<_>>()?;
                    if !digits.chars().all(|c| c.is_ascii_hexdigit()) {
                        return None;
                    }
                    char::from_u32(u32::from_str_radix(&digits, 16).ok()?)
                };
                out.push(match e {
                    'b' => '\u{8}',
                    't' => '\t',
                    'n' => '\n',
                    'f' => '\u{c}',
                    'r' => '\r',
                    'e' => '\u{1b}',
                    '"' | '\\' => e,
                    'x' => hex(2, &mut chars)?,
                    'u' => hex(4, &mut chars)?,
                    'U' => hex(8, &mut chars)?,
                    _ => return None,
                });
            }
            c => out.push(c),
        }
    }
    None
}

/// A dotted TOML key at the start of `s` (bare, "basic" or 'literal'
/// parts) → (parts, the rest after it).
pub(crate) fn toml_key(s: &str) -> Option<(Vec<String>, &str)> {
    let mut parts = Vec::new();
    let mut rest = s.trim_start();
    loop {
        let (part, after) = match toml_quoted(rest) {
            Some(q) => q,
            None => {
                let end = rest
                    .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
                    .unwrap_or(rest.len());
                if end == 0 {
                    return None;
                }
                (rest[..end].to_string(), &rest[end..])
            }
        };
        parts.push(part);
        let after = after.trim_start();
        match after.strip_prefix('.') {
            Some(r) => rest = r.trim_start(),
            None => return Some((parts, after)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slugs(m: &[ModelInfo]) -> Vec<&str> {
        m.iter().map(|x| x.slug.as_str()).collect()
    }

    /// What a turn checks an effort against before any picker listed the
    /// provider: every account's saved list of the installed CLI build (one
    /// row per model), never another build's; with none, the hand-kept list,
    /// which is not the CLI's own.
    /// a list an earlier version saved had it among the levels
    #[test]
    fn a_saved_list_keeps_persistent_out_of_the_levels() {
        let raw = serde_json::json!({"slug": "gpt-6.3-astra", "display_name": "GPT-6.3 Astra", "description": "", "efforts": ["low", CODEX_PERSISTENT], "default_effort": CODEX_PERSISTENT});
        let m: ModelInfo = serde_json::from_value(raw).unwrap();
        let m = saved::runnable(vec![m]).remove(0);
        assert_eq!((m.efforts, m.default_effort, m.persistent), (vec!["low".to_string()], None, true));
    }

    #[test]
    fn known_offline_reads_the_saved_lists_of_this_cli_build() {
        let dir = std::env::temp_dir().join(format!("renviel-known-offline-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut settings = Settings::default();
        for (name, provider) in [("codex", Provider::Codex), ("claude", Provider::Claude)] {
            let bin = dir.join(name);
            std::fs::write(&bin, "a stand-in: its path, size and time are the saved list's key").unwrap();
            settings.bins.insert(provider.as_str().into(), bin.display().to_string());
        }
        let v = cli_version_key(Provider::Codex, &settings).unwrap();
        let m = |slug: &str| info(slug, None, vec!["low".into()]);
        saved::put(Some("seed-a"), Provider::Codex, &v, &[m("a")]);
        saved::put(Some("seed-b"), Provider::Codex, &v, &[m("a"), m("b")]);
        saved::put(Some("seed-c"), Provider::Codex, "another build", &[m("z")]);
        let (models, listed) = known_offline(Provider::Codex, &settings);
        assert!(listed);
        assert_eq!(slugs(&models), ["a", "b"]);
        let (models, listed) = known_offline(Provider::Claude, &settings);
        assert!(!listed, "the hand-kept list knows no default model");
        assert!(models.iter().any(|x| x.slug.contains("haiku") && x.efforts.is_empty()));
        for p in ["seed-a", "seed-b", "seed-c"] {
            saved::forget(p);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// No "Auto" in the pickers: with nothing named, a turn asks for the row
    /// the account's own listing marked (what the picker shows as selected);
    /// an unmarked list, another build's list, a named model, Settings and an
    /// endpoint's own model keep their say.
    #[test]
    fn a_turn_sends_the_model_the_picker_shows() {
        let dir = std::env::temp_dir().join(format!("renviel-listed-default-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let bin = dir.join("codex");
        std::fs::write(&bin, "a stand-in: its path, size and time are the saved list's key").unwrap();
        let mut settings = Settings::default();
        settings.bins.insert("codex".into(), bin.display().to_string());
        let v = cli_version_key(Provider::Codex, &settings).unwrap();
        let mut profile = Profile {
            id: "listed-default".into(),
            provider: Provider::Codex,
            label: "Codex".into(),
            home_dir: Some(dir.clone()),
            account_hint: Some("me".into()),
            auth_kind: None,
            quota: None,
            plan_type: None,
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        };
        let session: crate::model::Session = serde_json::from_value(serde_json::json!({
            "id": "s", "title": "t", "workdir": "/tmp", "profile_id": "listed-default",
            "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0
        }))
        .unwrap();
        let ask = |p: &Profile, s: &crate::model::Session, st: &Settings| engine::model_for_profile(p, s, st);
        assert_eq!(ask(&profile, &session, &settings), None, "nothing listed yet: the CLI picks");
        let unmarked = [info("a", None, vec![]), info("b", None, vec![])];
        saved::put(Some("listed-default"), Provider::Codex, &v, &unmarked);
        assert_eq!(ask(&profile, &session, &settings), None, "a first row the CLI didn't mark is never sent");
        let listed = parse_codex_models(r#"{"models":[{"slug":"b","priority":2},{"slug":"a","priority":1}]}"#);
        saved::put(Some("listed-default"), Provider::Codex, &v, &listed);
        assert_eq!(ask(&profile, &session, &settings).as_deref(), Some("a"));
        // another build's list says nothing about this one
        saved::put(Some("listed-default"), Provider::Codex, "another build", &listed);
        assert_eq!(ask(&profile, &session, &settings), None);
        saved::put(Some("listed-default"), Provider::Codex, &v, &listed);
        let mut named = session.clone();
        named.model = Some("b".into());
        assert_eq!(ask(&profile, &named, &settings).as_deref(), Some("b"));
        // the account's own Codex setup names a model (the TUI's /model, a
        // profile): no flag beats it, and the pickers show that one
        std::fs::write(dir.join("config.toml"), "model = \"mine\" # set by /model\n[mcp_servers.x]\nmodel = \"no\"\n").unwrap();
        assert_eq!(ask(&profile, &session, &settings), None, "the CLI's own config.toml model runs");
        let mut shown = listed.clone();
        honour_configured(&mut shown, &profile, &settings);
        assert_eq!(slugs(&shown), ["mine", "a", "b"]);
        assert_eq!(marked_default(&shown).as_deref(), Some("mine"));
        std::fs::write(dir.join("config.toml"), "profile = \"work\"\n").unwrap();
        assert_eq!(ask(&profile, &session, &settings), None);
        let mut shown = listed.clone();
        honour_configured(&mut shown, &profile, &settings);
        assert!(shown.iter().all(|m| !m.cli_default), "a setup Renviel can't read marks nothing");
        std::fs::write(dir.join("config.toml"), "[mcp_servers.x]\nmodel = \"no\"\n").unwrap();
        assert_eq!(ask(&profile, &session, &settings).as_deref(), Some("a"), "a table's key isn't the CLI's model");
        // a project's own .codex/config.toml (a turn knows its folder)
        let project = dir.join("project");
        std::fs::create_dir_all(project.join(".codex")).unwrap();
        std::fs::write(project.join(".codex").join("config.toml"), "model = 'proj'\n").unwrap();
        let mut in_project = session.clone();
        in_project.workdir = project.clone();
        assert_eq!(ask(&profile, &in_project, &settings), None);
        assert_eq!(
            configured_model(&profile, &settings, Some(&project)),
            Some(Configured::Named("proj".into()))
        );
        let mut with_default = settings.clone();
        with_default.models.insert("codex".into(), "c".into());
        assert_eq!(ask(&profile, &session, &with_default).as_deref(), Some("c"));
        profile.endpoint = Some(crate::model::Endpoint { model: Some("gw-model".into()), ..Default::default() });
        assert_eq!(ask(&profile, &session, &settings).as_deref(), Some("gw-model"));
        saved::forget("listed-default");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_claude_setup_names_its_model() {
        let v = |j: &str| claude_settings_model(&serde_json::from_str(j).unwrap());
        assert_eq!(v(r#"{"model":"opus"}"#), Some(Configured::Named("opus".into())));
        // the file's env is what the CLI runs with: it wins over `model`
        assert_eq!(
            v(r#"{"model":"opus","env":{"ANTHROPIC_MODEL":"claude-sonnet-x"}}"#),
            Some(Configured::Named("claude-sonnet-x".into()))
        );
        assert_eq!(v(r#"{"env":{"CLAUDE_CODE_USE_BEDROCK":"1"},"model":"opus"}"#), Some(Configured::Unknown));
        assert_eq!(v(r#"{"env":{"CLAUDE_CODE_USE_VERTEX":"0"}}"#), None);
        assert_eq!(v(r#"{"model":"  ","permissions":{}}"#), None);
    }

    #[test]
    fn toml_model_keys_are_read_at_the_top_only() {
        assert_eq!(toml_top_value("model = \"a\"\n", "model"), Some(Some("a".into())));
        assert_eq!(toml_top_value("model = 'a' # c\n", "model"), Some(Some("a".into())));
        assert_eq!(toml_top_value("model = 3\n", "model"), Some(None));
        assert_eq!(toml_top_value("model_provider = \"x\"\n", "model"), None);
        assert_eq!(toml_top_value("[t]\nmodel = \"a\"\n", "model"), None);
        assert!(toml_names_a_model("default_model = \"grok-4.6\"\n"));
        assert!(toml_names_a_model("[model]\nname = \"x\"\n"));
        assert!(!toml_names_a_model("# model = \"x\"\n[permission]\nallow = []\n"));
    }

    #[test]
    fn opencode_variants_keep_their_order() {
        let out = "openai/gpt-5\n{\n  \"id\": \"gpt-5\",\n  \"providerID\": \"openai\",\n  \"name\": \"GPT-5\",\n  \"variants\": {\n    \"none\": {},\n    \"minimal\": {\"reasoningEffort\": \"minimal\"},\n    \"low\": {},\n    \"medium\": {},\n    \"high\": {},\n    \"xhigh\": {}\n  }\n}\ngoogle/gemini-3-pro\n{\n  \"id\": \"gemini-3-pro\",\n  \"providerId\": \"google\",\n  \"variants\": {\"low\": {}, \"high\": {}}\n}\nbroken/x\n{\n  \"id\": \"\"\n}\nodd/y\n{\n  \"id\": \"y\",\n  \"providerID\": \"odd\",\n  \"variants\": [\"a\"]\n}\n";
        let m = parse_opencode_models(out);
        assert_eq!(slugs(&m), ["openai/gpt-5", "google/gemini-3-pro", "odd/y"]);
        assert!(m[2].efforts.is_empty(), "an odd variants value drops only the efforts");
        assert_eq!(m[0].display_name, "GPT-5");
        assert_eq!(m[0].efforts, ["none", "minimal", "low", "medium", "high", "xhigh"]);
        assert_eq!(m[1].efforts, ["low", "high"], "not alphabetical (high, low)");
        assert_eq!(m[1].display_name, "gemini-3-pro");
    }

    #[test]
    fn codex_models_skip_hidden_ones() {
        let out = r#"{"models":[
            {"slug":"gpt-6-codex","display_name":"GPT-6 Codex","default_reasoning_level":"medium",
             "supported_reasoning_levels":[{"effort":"low"},{"effort":"medium"},{"effort":"high"}],"visibility":"list"},
            {"slug":"internal","visibility":"hide"},
            {"slug":"plain"}]}"#;
        let m = parse_codex_models(out);
        assert_eq!(slugs(&m), ["gpt-6-codex", "plain"]);
        assert_eq!(m[0].efforts, ["low", "medium", "high"]);
        assert_eq!(m[0].default_effort.as_deref(), Some("medium"));
        // GPT-6.3 Astra's day-long mode is not one of its levels
        let astra = parse_codex_models(r#"{"models":[{"slug":"gpt-6.3-astra","default_reasoning_level":"medium","supported_reasoning_levels":[{"effort":"medium"},{"effort":"ultra"},{"effort":"persistent"}]}]}"#);
        assert_eq!(astra[0].efforts, ["medium", "ultra"]);
        assert!(astra[0].persistent && !m[0].persistent);
        assert!(parse_codex_models("error: unknown command").is_empty());
    }

    #[test]
    fn codex_models_follow_priority_and_mark_the_first() {
        // what codex-cli 0.155.1 printed: not in priority order, and a turn
        // without -m ran the priority-1 model
        let out = r#"{"models":[
            {"slug":"gpt-6-astra","priority":2,"visibility":"list"},
            {"slug":"hidden","priority":0,"visibility":"hide"},
            {"slug":"gpt-6.1-sol","priority":1,"visibility":"list"},
            {"slug":"no-priority","visibility":"list"},
            {"slug":"gpt-6-sol","priority":3,"visibility":"list"}]}"#;
        let m = parse_codex_models(out);
        assert_eq!(slugs(&m), ["gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "no-priority"]);
        assert_eq!(marked_default(&m).as_deref(), Some("gpt-6.1-sol"));
        assert_eq!(m.iter().filter(|x| x.cli_default).count(), 1);
    }

    #[test]
    fn catalog_windows_come_from_the_cli_fields() {
        let out = r#"{"models":[{"slug":"a","context_window":500000,"max_context_window":872000},{"slug":"b"},
            {"slug":"c","context_window":272000,"max_context_window":272000},{"slug":"d","max_context_window":872000}]}"#;
        let m = parse_codex_models(out);
        assert_eq!((m[0].context_window, m[1].context_window), (Some(500000), None));
        // the max only when it is larger than the window Codex runs
        let maxes: Vec<_> = m.iter().map(|x| x.max_context_window).collect();
        assert_eq!(maxes, [Some(872000), None, None, None]);
        let oc = "p/m — window 262K\n{\n  \"id\": \"m\",\n  \"providerID\": \"p\",\n  \"limit\": {\n    \"context\": 262144,\n    \"output\": 32768\n  }\n}\np/n\n{\n  \"id\": \"n\",\n  \"providerID\": \"p\"\n}\n";
        let m = parse_opencode_models(oc);
        assert_eq!((m[0].context_window, m[1].context_window), (Some(262144), None));
        // an old cached ModelInfo without the field loads, and None is not written
        let old: ModelInfo = serde_json::from_str(r#"{"slug":"x","display_name":"X","description":"","efforts":[],"default_effort":null}"#).unwrap();
        assert_eq!(old.context_window, None);
        assert_eq!(old.max_context_window, None);
        assert!(!serde_json::to_string(&old).unwrap().contains("context_window"));
    }


    #[test]
    fn listings_run_as_the_profile() {
        let home = std::env::temp_dir().join("rv-catalog-profile");
        let profile = |provider| Profile {
            id: "p".into(),
            provider,
            label: "t".into(),
            home_dir: Some(home.clone()),
            account_hint: Some("me".into()),
            auth_kind: None,
            quota: None,
            plan_type: None,
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        };
        let env = |provider, allow_api_billing| {
            let settings = Settings { allow_api_billing, ..Settings::default() };
            let cmd = listing_command(Path::new("cli"), provider, Some(&profile(provider)), &settings);
            cmd.get_envs()
                .map(|(k, v)| (k.to_string_lossy().into_owned(), v.map(|v| v.to_string_lossy().into_owned())))
                .collect::<Vec<_>>()
        };
        let home_s = Some(home.display().to_string());
        let has = |e: &[(String, Option<String>)], k: &str, v: &Option<String>| e.iter().any(|(ek, ev)| ek == k && ev == v);
        // the profile's own login + config, not ~/.codex / ~/.local/share
        let codex = env(Provider::Codex, false);
        assert!(has(&codex, "CODEX_HOME", &home_s));
        assert!(has(&codex, "OPENAI_API_KEY", &None), "billing key stripped like a turn");
        assert!(has(&codex, "CODEX_API_KEY", &None), "login token always stripped");
        let oc = env(Provider::OpenCode, false);
        assert!(has(&oc, "XDG_DATA_HOME", &home_s) && has(&oc, "XDG_CONFIG_HOME", &home_s));
        assert!(has(&oc, "ANTHROPIC_API_KEY", &None) && has(&oc, "OPENCODE_AUTH_CONTENT", &None));
        // an exported DeepSeek / Z.AI / Xiaomi key must not switch its provider on in a profile
        for k in ["DEEPSEEK_API_KEY", "ZHIPU_API_KEY", "XIAOMI_API_KEY", "OPENROUTER_API_KEY", "MOONSHOT_API_KEY"] {
            assert!(has(&oc, k, &None), "{k} stripped like a turn");
        }
        // API billing allowed: env keys stay, as they do for turns
        assert!(!env(Provider::OpenCode, true).iter().any(|(k, _)| k == "ANTHROPIC_API_KEY" || k == "DEEPSEEK_API_KEY"));
        let copilot = env(Provider::Copilot, false);
        assert!(has(&copilot, "GH_CONFIG_DIR", &Some(home.join("gh").display().to_string())), "the account's own env, as in a turn");
    }

    /// A listing isn't about a project: it runs in the app's own folder, not
    /// wherever the app happened to be launched from (OpenCode loads a cwd's
    /// `.opencode` plugins; a Windows shim looks its bare `node` up there).
    #[test]
    fn listings_start_in_the_apps_folder() {
        let dir = crate::store::app_dir();
        std::fs::create_dir_all(&dir).unwrap();
        let settings = Settings::default();
        for provider in [Provider::Codex, Provider::OpenCode, Provider::Grok, Provider::Pi] {
            let cmd = listing_command(Path::new("cli"), provider, None, &settings);
            assert_eq!(cmd.get_current_dir(), Some(dir.as_path()), "{provider:?}");
        }
        // the Claude listing keeps it through its own arguments
        let mut cmd = listing_command(Path::new("cli"), Provider::Claude, None, &settings);
        claude_listing_args(&mut cmd);
        assert_eq!(cmd.get_current_dir(), Some(dir.as_path()));
    }

    #[test]
    fn toml_keys_parse() {
        assert_eq!(toml_key("a.\"b.c\" . 'd' = 1"), Some((vec!["a".into(), "b.c".into(), "d".into()], "= 1")));
        assert_eq!(toml_key("= 1"), None);
        assert_eq!(toml_quoted(r#""x \"y\"" # c"#).map(|(s, _)| s).as_deref(), Some("x \"y\""));
        // escapes decode the way a TOML parser reads them: a key spelled with
        // one is the same key (a project's `"r\u0065nviel"` server is `renviel`)
        for spelled in [r#""\u0072enviel""#, r#""\U00000072enviel""#, r#""r\x65nviel""#, r#""renvie\u006C""#] {
            assert_eq!(toml_quoted(spelled).map(|(s, _)| s).as_deref(), Some("renviel"), "{spelled}");
        }
        assert_eq!(toml_key(r#"mcp_servers."\u0072enviel".url = 1"#).map(|(k, _)| k), Some(vec!["mcp_servers".into(), "renviel".into(), "url".into()]));
        assert_eq!(toml_quoted(r#""a\tb\\c""#).map(|(s, _)| s).as_deref(), Some("a\tb\\c"));
        // not TOML: no key at all
        for bad in [r#""\q""#, r#""\u00""#, r#""\uZZZZ""#, r#""\uD800""#] {
            assert_eq!(toml_quoted(bad), None, "{bad}");
        }
    }

    /// `list_models` answers captured 2026-10-10 from the real binaries (empty
    /// CLAUDE_CONFIG_DIR, no login, network denied), fields the parser never
    /// reads trimmed (supportsEffort, supportsAdaptiveThinking, supportsFastMode,
    /// supportsAutoMode)
    const CLAUDE_289: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"renviel-models-0","response":{"models":[{"value":"default","resolvedModel":"claude-opus-5-5","displayName":"Default (recommended)","description":"Use the default model (currently Opus 5.5) · $4/$20 per Mtok","supportedEffortLevels":["low","medium","high","xhigh","max"]},{"value":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus","description":"Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok","supportedEffortLevels":["low","medium","high","xhigh","max"]},{"value":"fable","resolvedModel":"claude-fable-5-1","displayName":"Fable","description":"Fable 5.1 · Most capable for your hardest and longest-running tasks · $10/$50 per Mtok","supportedEffortLevels":["low","medium","high","xhigh","max"]},{"value":"sonnet","resolvedModel":"claude-sonnet-5-5","displayName":"Sonnet","description":"Sonnet 5.5 · Efficient for routine tasks · $2/$10 per Mtok","supportedEffortLevels":["low","medium","high","xhigh","max"]},{"value":"haiku","resolvedModel":"claude-haiku-4-5-20251001","displayName":"Haiku","description":"Haiku 4.5 · Fastest for quick answers · $1/$5 per Mtok"}]}}}"#;
    const CLAUDE_278: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"renviel-models-0","response":{"models":[{"value":"default","resolvedModel":"claude-opus-5[1m]","displayName":"Default (recommended)","description":"Use the default model (currently Opus 5 (1M context)) · $5/$25 per Mtok","supportedEffortLevels":["low","medium","high","xhigh","max"]},{"value":"opus[1m]","resolvedModel":"claude-opus-5[1m]","displayName":"Opus (1M context)","description":"Opus 5 with 1M context · Best for everyday, complex tasks · $5/$25 per Mtok","supportedEffortLevels":["low","medium","high","xhigh","max"]},{"value":"claude-fable-5-1","resolvedModel":"claude-fable-5-1","displayName":"Fable","description":"Fable 5.1 · Most capable for your hardest and longest-running tasks · $10/$50 per Mtok","supportedEffortLevels":["low","medium","high","xhigh","max"]},{"value":"sonnet","resolvedModel":"claude-sonnet-5","displayName":"Sonnet","description":"Sonnet 5 · Efficient for routine tasks · $2/$10 per Mtok","supportedEffortLevels":["low","medium","high","xhigh","max"]},{"value":"sonnet[1m]","resolvedModel":"claude-sonnet-5[1m]","displayName":"Sonnet 5 (1M context)","description":"Sonnet 5 for long sessions · $2/$10 per Mtok","supportedEffortLevels":["low","medium","high","xhigh","max"]},{"value":"haiku","resolvedModel":"claude-haiku-4-5-20251001","displayName":"Haiku","description":"Haiku 4.5 · Fastest for quick answers · $1/$5 per Mtok"}]}}}"#;

    fn claude_fixture(line: &str) -> Vec<ModelInfo> {
        parse_claude_models(&claude_control_reply(line, "renviel-models-0").unwrap().unwrap())
    }

    #[test]
    fn claude_models_come_from_the_control_answer() {
        let m = claude_fixture(CLAUDE_289);
        // the CLI's rows (without "default": the pickers have Auto), then the ids they run today
        assert_eq!(
            slugs(&m),
            ["opus", "fable", "sonnet", "haiku", "claude-opus-5-5", "claude-fable-5-1", "claude-sonnet-5-5", "claude-haiku-4-5-20251001"]
        );
        let names: Vec<&str> = m.iter().map(|x| x.display_name.as_str()).collect();
        assert_eq!(names, ["Opus", "Fable", "Sonnet", "Haiku", "Opus 5.5", "Fable 5.1", "Sonnet 5.5", "Haiku 4.5"]);
        assert_eq!(m[0].description, "Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok");
        assert_eq!(m[0].efforts, ["low", "medium", "high", "xhigh", "max"]);
        assert!(m[3].efforts.is_empty() && m[7].efforts.is_empty(), "Haiku takes no effort, by alias or id");
        assert_eq!(m[4].efforts, m[0].efforts, "a pinned id has its alias's levels");
        // "default" resolves to what `opus` runs: that row is the CLI default
        let defaults: Vec<&str> = m.iter().filter(|x| x.cli_default).map(|x| x.slug.as_str()).collect();
        assert_eq!(defaults, ["opus"]);
        // every id saved from the old hand-kept list for these models is a listed row
        for saved in ["claude-opus-5-5", "sonnet", "opus", "haiku"] {
            assert!(m.iter().any(|x| x.slug == saved), "{saved}");
        }

        // 2.1.278: bracketed aliases, a full id as a value, one model under two rows
        let m = claude_fixture(CLAUDE_278);
        assert_eq!(
            slugs(&m),
            ["opus[1m]", "claude-fable-5-1", "sonnet", "sonnet[1m]", "haiku", "claude-opus-5[1m]", "claude-sonnet-5", "claude-sonnet-5[1m]", "claude-haiku-4-5-20251001"]
        );
        assert_eq!(m[0].display_name, "Opus (1M context)");
        assert_eq!(m[5].display_name, "Opus 5 (1M context)");
        assert!(m[0].cli_default && m.iter().filter(|x| x.cli_default).count() == 1);
    }

    /// Thinking off is a level only where the listing says the model allows it:
    /// 2.1.326 answers `supportsThinkingOff: false` for every Claude 5 model
    /// (the opus row, trimmed from a real answer); the sonnet-4-5 row is the
    /// shape an older model takes (its request then says `thinking: disabled`,
    /// see engine::real_claude_thinking_off_reaches_the_request).
    #[test]
    fn claude_thinking_off_only_where_the_model_allows_it() {
        const CLAUDE_326: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"renviel-models-0","response":{"models":[{"value":"default","resolvedModel":"claude-opus-5-5","displayName":"Default (recommended)","supportsEffort":true,"supportedEffortLevels":["low","medium","high","xhigh","max"],"supportsAdaptiveThinking":true,"supportsThinkingOff":false},{"value":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus","supportsEffort":true,"supportedEffortLevels":["low","medium","high","xhigh","max"],"supportsAdaptiveThinking":true,"supportsThinkingOff":false},{"value":"claude-sonnet-4-5","resolvedModel":"claude-sonnet-4-5","displayName":"Sonnet 4.5","supportsEffort":true,"supportedEffortLevels":["low","medium","high"],"supportsThinkingOff":true},{"value":"claude-haiku-4-5","resolvedModel":"claude-haiku-4-5","displayName":"Haiku 4.5","supportsThinkingOff":true}]}}}"#;
        let m = claude_fixture(CLAUDE_326);
        let levels = |slug: &str| m.iter().find(|x| x.slug == slug).map(|x| x.efforts.clone()).unwrap();
        assert_eq!(levels("opus"), ["low", "medium", "high", "xhigh", "max"], "no Off where the CLI keeps thinking on");
        assert_eq!(levels("claude-opus-5-5"), levels("opus"), "the pinned id as its alias");
        assert_eq!(levels("claude-sonnet-4-5"), ["off", "low", "medium", "high"], "Off below the weakest level");
        assert!(levels("claude-haiku-4-5").is_empty(), "no lone Off on a model without levels");
        // an older CLI's answer has no such field: no Off anywhere
        assert!(claude_fixture(CLAUDE_289).iter().all(|x| !x.efforts.iter().any(|e| e == "off")));
    }

    #[test]
    fn claude_control_lines_are_told_apart() {
        let id = "renviel-models-0";
        // other lines of the stream, and another request's answer
        assert!(claude_control_reply(r#"{"type":"system","subtype":"init"}"#, id).is_none());
        assert!(claude_control_reply("not json", id).is_none());
        assert!(claude_control_reply(&CLAUDE_289.replace(id, "renviel-models-1"), id).is_none());
        // the real refusal of an unknown subtype: answered, no list → ask the next one
        let refused = r#"{"type":"control_response","response":{"subtype":"error","request_id":"renviel-models-0","error":"Unsupported control request subtype: list_models"}}"#;
        assert_eq!(claude_control_reply(refused, id), Some(None));
        let empty = r#"{"type":"control_response","response":{"subtype":"success","request_id":"renviel-models-0","response":{"models":[]}}}"#;
        assert_eq!(claude_control_reply(empty, id), Some(None));
        assert!(claude_control_reply(CLAUDE_289, id).unwrap().is_some());
        // the request is one JSON line
        let req: Value = serde_json::from_str(&claude_control_request("r\"1", "list_models")).unwrap();
        assert_eq!(req["request_id"], "r\"1");
        assert_eq!(req["request"]["subtype"], "list_models");
        assert_eq!(req["type"], "control_request");
        // a junk list never panics
        assert!(parse_claude_models(&serde_json::json!([{"value": ""}, 3, {"displayName": "x"}])).is_empty());
        assert!(parse_claude_models(&Value::Null).is_empty());
    }

    /// Claude Code 2.1.326 listed `cc-update-required-1` ("Opus 5.5
    /// (disabled)") and the picker offered it as a model: it isn't one
    #[test]
    fn a_disabled_claude_placeholder_is_no_model() {
        let placeholder = serde_json::json!({"value": "cc-update-required-1", "displayName": "Opus 5.5 (disabled)", "description": "Update to 2.1.280+ to use Opus 5.5", "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"], "supportsThinkingOff": true});
        let mut v: Value = serde_json::from_str(CLAUDE_289).unwrap();
        let rows = v.pointer_mut("/response/response/models").unwrap().as_array_mut().unwrap();
        rows.insert(2, placeholder.clone());
        // a disabled row under another id goes too
        rows.push(serde_json::json!({"value": "claude-opus-9", "displayName": "Opus 9 (disabled)"}));
        let m = parse_claude_models(&v["response"]["response"]["models"]);
        assert_eq!(slugs(&m), slugs(&claude_fixture(CLAUDE_289)));
        assert!(m.iter().all(|x| !x.display_name.contains("(disabled)")));
        // a list saved before the fix drops it when read, for the picker and the turn's checks
        let mut kept = claude_fixture(CLAUDE_289);
        kept.insert(1, info("cc-update-required-1", Some("Opus 5.5 (disabled)"), vec!["off".into(), "low".into()]));
        saved::put(Some("acct-placeholder"), Provider::Claude, "bin|9|9", &kept);
        let got = saved::get(Some("acct-placeholder"), Provider::Claude, "bin|9|9").unwrap();
        assert_eq!(slugs(&got), slugs(&claude_fixture(CLAUDE_289)));
        assert!(!slugs(&saved::all(Provider::Claude, "bin|9|9")).contains(&"cc-update-required-1"));
        // a saved list of nothing but placeholders is no list
        saved::put(Some("acct-placeholder"), Provider::Claude, "bin|9|9", &kept[1..2]);
        assert!(saved::get(Some("acct-placeholder"), Provider::Claude, "bin|9|9").is_none());
        saved::forget("acct-placeholder");
        // ordinary names stay
        assert!(!placeholder_model("opus", "Opus") && !placeholder_model("sonnet[1m]", "Sonnet 5 (1M context)"));
    }

    /// The picker said High while Opus 5.6 ran at medium: the CLI's list names
    /// no default, so it comes from Claude's docs, by the model a row runs.
    #[test]
    fn a_claude_row_names_the_level_its_model_starts_at() {
        for (id, want) in [
            ("claude-opus-5-6", Some("medium")),
            ("claude-sonnet-5-5[1m]", Some("medium")),
            ("claude-haiku-5-5", Some("medium")),
            ("claude-fable-5-2", Some("medium")),
            ("claude-fable-5", Some("high")),
            ("claude-opus-5", Some("high")),
            ("claude-opus-4-7", Some("xhigh")),
            ("claude-sonnet-4-6", Some("high")),
            ("claude-haiku-4-5-20251001", None),
            ("claude-fable-7", None),
            ("opus", None),
            ("somebody/claude-opus-5-6", None),
        ] {
            assert_eq!(claude_default_effort(id).as_deref(), want, "{id}");
        }
        let all = ["low", "medium", "high", "xhigh", "max"];
        let m = parse_claude_models(&serde_json::json!([
            {"value": "opus", "resolvedModel": "claude-opus-5-6", "displayName": "Opus", "supportedEffortLevels": all},
            {"value": "claude-opus-4-7", "displayName": "Opus 4.7", "supportedEffortLevels": ["low", "high"]},
            {"value": "haiku", "resolvedModel": "claude-haiku-4-5-20251001", "displayName": "Haiku"},
        ]));
        let level = |slug: &str| m.iter().find(|x| x.slug == slug).unwrap().default_effort.clone();
        assert_eq!(level("opus").as_deref(), Some("medium"));
        assert_eq!(level("claude-opus-5-6").as_deref(), Some("medium"), "the pinned row too");
        assert_eq!(level("claude-opus-4-7"), None, "never a level the row doesn't take");
        assert_eq!(level("haiku"), None);
        // the hand-kept list, when the CLI's can't be read
        let kept = static_models(Provider::Claude, None);
        let of = |slug: &str| kept.iter().find(|x| x.slug == slug).unwrap();
        assert_eq!(of("claude-opus-5-6").default_effort.as_deref(), Some("medium"));
        assert!(of("claude-haiku-5-5").efforts.contains(&"max".to_string()));
        assert!(of("claude-haiku-4-5-20251001").efforts.is_empty());
    }

    #[test]
    fn claude_ids_read_as_family_and_version() {
        for (id, name) in [
            ("claude-opus-5-5", Some("Opus 5.5")),
            ("claude-haiku-4-5-20251001", Some("Haiku 4.5")),
            ("claude-sonnet-5", Some("Sonnet 5")),
            ("claude-opus-5[1m]", Some("Opus 5 (1M context)")),
            ("claude-sonnet-4-6", Some("Sonnet 4.6")),
            ("opus", None),
            ("claude-opus", None),
            ("claude-3-5-sonnet", None),
            ("gpt-6", None),
        ] {
            assert_eq!(claude_id_name(id).as_deref(), name, "{id}");
        }
    }

    /// The shapes 1.0.116 and 2.0.25 keep for a free account (2026-12-25), and
    /// 2.x's with several levels.
    #[test]
    fn grok_models_take_name_and_levels_from_the_accounts_own_list() {
        use serde_json::json;
        let listed = || parse_grok_models("Available models:\n  * grok-4.7 (default)\n");
        assert_eq!(listed()[0].display_name, "Grok 4.7");
        let two = |values: &[&str]| {
            let values: Vec<_> = values.iter().map(|v| json!({"value": v})).collect();
            json!({"models": {"0000": {"name": "grok-4.7", "clientDisplayName": "Grok 4.7 X", "parameterDefinitions": [
                {"id": "context", "parameterType": {"enumParameter": {"values": [{"value": "256k"}]}}},
                {"id": "reasoning_effort", "parameterType": {"enumParameter": {"values": values}}},
                {"id": "fast", "parameterType": {"booleanParameter": {"values": [{"value": "false"}]}}}]},
                "0001": {"name": "another-model", "clientDisplayName": "Not printed"}}})
        };
        let mut m = listed();
        grok_details(&mut m, &two(&["medium"]));
        assert_eq!((m.len(), m[0].display_name.as_str(), m[0].efforts.len(), &m[0].default_effort), (1, "Grok 4.7 X", 0, &None));
        let mut m = listed();
        grok_details(&mut m, &two(&["high", "low", "xhigh", "medium"]));
        assert_eq!(m[0].efforts, ["low", "medium", "high", "xhigh"]);
        let one = json!({"models": {"grok-4.7": {"info": {"name": "Grok 4.7", "reasoning_effort": "high", "supports_reasoning_effort": true,
            "reasoning_efforts": [{"value": "xhigh"}, {"value": "high"}, {"value": "medium"}, {"value": "low"}]}}}});
        let mut m = listed();
        grok_details(&mut m, &one);
        assert_eq!((m[0].efforts.len(), m[0].default_effort.as_deref()), (4, Some("high")));
        // another shape changes nothing
        for other in [json!({}), json!({"models": []}), json!({"models": {"grok-4.7": 1}}), json!(null)] {
            let mut m = listed();
            grok_details(&mut m, &other);
            assert_eq!(m[0].efforts, listed()[0].efforts);
        }
    }

    /// `grok models` of grok 1.0.41 (4220f3b224a6) with an empty GROK_HOME,
    /// captured 2026-10-10 under a no-network sandbox, whole
    #[test]
    fn grok_models_are_the_bulleted_ids() {
        let out = "You are not authenticated.\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n";
        let m = parse_grok_models(out);
        assert_eq!(slugs(&m), ["grok-4.6", "grok-4.5"]);
        assert!(m[0].cli_default && !m[1].cli_default);
        // each model its own levels (the CLI's catalog), its default marked
        assert_eq!(m[0].efforts, ["low", "medium", "high", "xhigh"]);
        assert_eq!(m[1].efforts, ["low", "medium", "high"]);
        assert_eq!(m[0].default_effort.as_deref(), Some("high"));
        // a model the table doesn't know keeps the flag's whole set
        assert_eq!(parse_grok_models("Available models:\n - grok-9\n")[0].efforts, ["low", "medium", "high"]);
        // coloured, repeated or stray bullets; nothing before the heading counts
        let out = "- note: something\n\x1b[1mAvailable models:\x1b[0m\n  \x1b[32m*\x1b[0m grok-5 (default)\n  - grok-5\n  - grok-code-fast-1 (128k)\n  - (none)\n";
        assert_eq!(slugs(&parse_grok_models(out)), ["grok-5", "grok-code-fast-1"]);
        // grok 2.0.25, signed out, and with models of the person's own
        assert!(parse_grok_models("You are not authenticated.\n\nDefault model: default\n\nAvailable models:\n  * default (default)\n").is_empty());
        let m = parse_grok_models("Available models:\n  * default (default)\n  - grok-4.6\n");
        assert_eq!(slugs(&m), ["default", "grok-4.6"]);
        assert_eq!((m[0].display_name.as_str(), m[0].efforts.len(), m[0].cli_default), ("Auto", 0, false));
        assert!(!m[1].cli_default);
        assert!(parse_grok_models("error: unrecognized subcommand 'models'").is_empty());
    }

    #[test]
    fn a_printed_list_is_kept_per_account_and_cli_build() {
        let m = claude_fixture(CLAUDE_289);
        saved::put(Some("acct-1"), Provider::Claude, "bin|1|1", &m);
        saved::put(Some("acct-1"), Provider::Grok, "grok|1|1", &parse_grok_models("Available models:\n - grok-4.5\n"));
        saved::put(Some("acct-10"), Provider::Claude, "bin|1|1", &m[..1]);
        saved::put(None, Provider::Claude, "bin|1|1", &m[..2]);
        let got = saved::get(Some("acct-1"), Provider::Claude, "bin|1|1").unwrap();
        assert_eq!(slugs(&got), slugs(&m));
        assert!(got[0].cli_default, "the default mark survives the file");
        assert_eq!(saved::get(None, Provider::Claude, "bin|1|1").unwrap().len(), 2);
        // another CLI build, provider or account: nothing
        assert!(saved::get(Some("acct-1"), Provider::Claude, "bin|2|9").is_none());
        assert!(saved::get(Some("acct-1"), Provider::Codex, "bin|1|1").is_none());
        assert!(saved::get(Some("acct-2"), Provider::Claude, "bin|1|1").is_none());
        // a newer list replaces the old one
        saved::put(Some("acct-1"), Provider::Claude, "bin|2|9", &m[..3]);
        assert!(saved::get(Some("acct-1"), Provider::Claude, "bin|1|1").is_none());
        assert_eq!(saved::get(Some("acct-1"), Provider::Claude, "bin|2|9").unwrap().len(), 3);
        // a removed account takes its lists, and only its own (acct-10 is another account)
        saved::forget("acct-1");
        assert!(saved::get(Some("acct-1"), Provider::Claude, "bin|2|9").is_none());
        assert!(saved::get(Some("acct-1"), Provider::Grok, "grok|1|1").is_none());
        assert_eq!(saved::get(Some("acct-10"), Provider::Claude, "bin|1|1").unwrap().len(), 1);
        assert_eq!(saved::get(None, Provider::Claude, "bin|1|1").unwrap().len(), 2);
        saved::forget("acct-10");
    }

    #[test]
    fn a_failed_read_answers_with_the_last_list_then_the_fallback() {
        // a "CLI" that prints nothing: the settings override resolves to it
        let dir = std::env::temp_dir().join(format!("rv-catalog-fallback-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let bin = dir.join("not-a-cli");
        std::fs::write(&bin, "x").unwrap();
        let mut settings = Settings::default();
        settings.bins.insert("grok".into(), bin.display().to_string());
        let version = cli_version_key(Provider::Grok, &settings).expect("the file is the CLI");
        // nothing saved: the hand-kept list
        let m = list(Provider::Grok, None, &settings);
        assert_eq!(slugs(&m), Provider::Grok.static_models());
        // a list this build printed before wins over it
        saved::put(None, Provider::Grok, &version, &parse_grok_models("Available models:\n * grok-9 (default)\n"));
        assert_eq!(slugs(&list(Provider::Grok, None, &settings)), ["grok-9"]);
        // what a picker shows while the list is read: the account's own kept one
        let account = Profile {
            id: "acct-last".into(),
            provider: Provider::Grok,
            label: "Codex".into(),
            home_dir: Some(dir.clone()),
            account_hint: Some("me".into()),
            auth_kind: None,
            quota: None,
            plan_type: None,
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        };
        assert!(last(&account, &settings).is_empty());
        saved::put(Some("acct-last"), Provider::Grok, &version, &parse_grok_models("Available models:\n * grok-8 (default)\n"));
        assert_eq!(slugs(&last(&account, &settings)), ["grok-8"]);
        // the CLI changed (another size): the saved list is another build's
        std::fs::write(&bin, "xx").unwrap();
        assert_ne!(cli_version_key(Provider::Grok, &settings).unwrap(), version);
        assert!(last(&account, &settings).is_empty());
        assert_eq!(slugs(&list(Provider::Grok, None, &settings)), Provider::Grok.static_models());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The real binary, without an account and offline. `claude` is run as a
    /// throwaway profile with the API pointed at a local listener that records
    /// what arrives; run it with outbound network denied:
    ///   printf '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))' > /tmp/offline.sb
    ///   RENVIEL_CLAUDE_BIN=<claude> sandbox-exec -f /tmp/offline.sb \
    ///     cargo test real_claude_lists_its_models -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_lists_its_models() {
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let home = std::env::temp_dir().join(format!("rv-real-claude-models-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        // whatever reaches the "API": request lines, and whether credentials came along
        let api = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", api.local_addr().unwrap());
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for mut c in api.incoming().flatten() {
                let mut buf = [0u8; 4096];
                let n = c.read(&mut buf).unwrap_or(0);
                log.lock().unwrap().push(String::from_utf8_lossy(&buf[..n]).into_owned());
                let _ = c.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            }
        });
        let profile = Profile {
            id: "real-claude-models".into(),
            provider: Provider::Claude,
            label: "t".into(),
            home_dir: Some(home.clone()),
            account_hint: None,
            auth_kind: None,
            quota: None,
            plan_type: None,
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        };
        let command = || {
            let mut cmd = listing_command(Path::new(&bin), Provider::Claude, Some(&profile), &Settings::default());
            claude_listing_args(&mut cmd);
            // a test started from inside Claude Code inherits its session's env
            // (account, base URL): the CLI under test must see none of it
            let set: Vec<std::ffi::OsString> = cmd.get_envs().map(|(k, _)| k.to_os_string()).collect();
            for (k, _) in std::env::vars_os() {
                let name = k.to_string_lossy().to_string();
                if (name.starts_with("CLAUDE") || name.starts_with("ANTHROPIC")) && !set.contains(&k) {
                    cmd.env_remove(&k);
                }
            }
            cmd.env("ANTHROPIC_BASE_URL", &base);
            cmd
        };
        let started = Instant::now();
        let models = claude_control(command()).expect("the CLI answered with its models");
        let took = started.elapsed();
        let m = parse_claude_models(&models);
        println!("{} models in {took:?}:", m.len());
        for x in &m {
            println!("  {} | {} | {:?} | default {}", x.slug, x.display_name, x.efforts, x.cli_default);
        }
        assert!(m.len() >= 3 && m.iter().any(|x| x.slug.contains("sonnet")) && m.iter().any(|x| x.slug.contains("opus")));
        assert!(m.iter().any(|x| !x.efforts.is_empty()));
        assert!(!m.iter().any(|x| x.slug == "default"));
        assert_eq!(m.iter().filter(|x| x.cli_default).count(), 1);
        assert!(took < CONTROL_TIMEOUT, "it answered, it didn't time out");
        // both subtypes hold the list (the second is the fallback for a CLI without the first)
        for subtype in CLAUDE_LIST_SUBTYPES {
            let mut cmd = command();
            let mut child = cmd.spawn().unwrap();
            let mut stdin = child.stdin.take().unwrap();
            writeln!(stdin, "{}", claude_control_request("renviel-models-0", subtype)).unwrap();
            let mut line = String::new();
            std::io::BufRead::read_line(&mut std::io::BufReader::new(child.stdout.take().unwrap()), &mut line).unwrap();
            drop(stdin);
            let status = child.wait().unwrap();
            println!("{subtype}: answered {} bytes, then exited {status} once stdin closed", line.len());
            assert!(claude_control_reply(&line, "renviel-models-0").unwrap().is_some(), "{subtype}");
            assert!(status.success());
        }
        // no model request, nothing with credentials: at most the CLI's own reachability check
        std::thread::sleep(Duration::from_millis(500));
        let seen = seen.lock().unwrap();
        println!("requests to the API host: {:?}", seen.iter().map(|r| r.lines().next().unwrap_or("").to_string()).collect::<Vec<_>>());
        for r in seen.iter() {
            let lower = r.to_ascii_lowercase();
            assert!(!lower.starts_with("post "), "a model request was made: {r}");
            assert!(!lower.contains("authorization:") && !lower.contains("x-api-key:"), "credentials were sent: {r}");
        }
        // the listing doesn't make a signed-out profile look signed in
        let state = crate::read_json(&home.join(".claude.json"));
        assert!(state.as_ref().and_then(|v| v.get("oauthAccount")).is_none(), "{state:?}");
        let _ = std::fs::remove_dir_all(&home);
    }

    /// `grok models` of the installed CLI as a throwaway (signed-out) profile:
    ///   RENVIEL_GROK_BIN=<grok> sandbox-exec -f /tmp/offline.sb \
    ///     cargo test real_grok_lists_its_models -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_grok_lists_its_models() {
        let bin = std::env::var("RENVIEL_GROK_BIN").expect("RENVIEL_GROK_BIN");
        let home = std::env::temp_dir().join(format!("rv-real-grok-models-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        let profile = Profile {
            id: "real-grok-models".into(),
            provider: Provider::Grok,
            label: "t".into(),
            home_dir: Some(home.clone()),
            account_hint: None,
            auth_kind: None,
            quota: None,
            plan_type: None,
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        };
        let mut cmd = listing_command(Path::new(&bin), Provider::Grok, Some(&profile), &Settings::default());
        cmd.arg("models");
        let out = run_listing(cmd).expect("grok models exited 0");
        println!("{out}");
        let m = parse_grok_models(&out);
        // (grok 2 signed out names only its `default`: no list)
        assert!((out.contains("* default") && m.is_empty()) || (!m.is_empty() && m.iter().all(|x| x.slug.starts_with("grok"))), "{:?}\n{out}", slugs(&m));
        if !m.is_empty() {
            assert_eq!(m.iter().filter(|x| x.cli_default).count(), 1);
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn claude_models_use_the_names_of_claudes_own_picker() {
        let list = static_models(Provider::Claude, None);
        let names: Vec<&str> = list.iter().take(4).map(|m| m.display_name.as_str()).collect();
        // Claude Code 2.1.355's own picker (opus, fable, sonnet, haiku)
        assert_eq!(names, ["Opus 5.6", "Fable 5.2", "Sonnet 5.6", "Haiku 5.5"]);
        assert!(list.iter().any(|m| m.slug == "sonnet"), "aliases stay for saved selections");
        // another provider's ids are not renamed
        assert!(static_models(Provider::Copilot, None).iter().all(|m| m.display_name == m.slug));
    }

    #[test]
    fn a_chatgpt_sign_in_never_gets_opencodes_flex_models() {
        let l = |ids: &[&str]| -> Vec<ModelInfo> { ids.iter().map(|s| info(s, None, vec![])).collect() };
        assert_eq!(plain_gpt(&l(&["opencode/big-pickle", "openai/gpt-5.4-mini", "openai/gpt-5.6-terra", "openai/gpt-5.6-terra-fast", "openai/gpt-6.3-astra"])), "openai/gpt-5.6-terra");
        assert_eq!(plain_gpt(&l(&["openai/gpt-6-luna", "openai/gpt-6.3-astra", "openai/gpt-6.3-astra-ultrafast"])), "openai/gpt-6.3-astra");
        assert_eq!(plain_gpt(&[]), "openai/gpt-5.6-terra");
    }

    #[test]
    fn a_model_used_in_opencode_itself_comes_first() {
        let l: Vec<ModelInfo> = ["openai/gpt-6-sol", "opencode/big-pickle"].iter().map(|s| info(s, None, vec![])).collect();
        let recent = |ids: &[&str]| recent_pick(&l, &Value::Array(ids.iter().map(|s| s.split_once('/').unwrap()).map(|(p, m)| serde_json::json!({ "providerID": p, "modelID": m })).collect()));
        assert_eq!(recent(&[]), None);
        assert_eq!(recent(&["gone/x", "openai/gpt-6-sol"]), Some(Some("openai/gpt-6-sol".into())));
        assert_eq!(recent(&["opencode/big-pickle"]), Some(None));
        assert_eq!(recent(&["openai/gpt-6-sol-flex", "opencode/big-pickle"]), Some(Some("opencode/big-pickle".into())));
        assert_eq!(recent(&["openai/gpt-6-sol-flex"]), None);
    }

    #[test]
    fn opencodes_own_choice_is_left_alone_unless_it_is_the_chatgpt_sign_in() {
        let root = std::env::temp_dir().join(format!("renviel-oc-pick-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work) = (root.join("home"), root.join("work/sub"));
        std::fs::create_dir_all(home.join("opencode")).unwrap();
        std::fs::create_dir_all(work.join("../.opencode/agent")).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let mut p: Profile = serde_json::from_value(serde_json::json!({ "id": "oc-pick-nobody", "provider": "opencode", "label": "x", "created_at": 0 })).unwrap();
        p.home_dir = Some(home.clone());
        let mut session = crate::new_session(p.id.clone(), work.clone());
        let auth = |v: Value| std::fs::write(home.join("opencode/auth.json"), v.to_string()).unwrap();
        let o = || serde_json::json!({ "type": "oauth" });
        let picks = |s: &crate::model::Session| opencode_pick(&p, s, &Settings::default(), true).is_some();
        // another sign-in comes after ChatGPT, a key before it; a key for OpenAI itself pays for flex
        for (v, yes) in [
            (serde_json::json!({ "openai": o() }), true),
            (serde_json::json!({ "github-copilot": o(), "openai": o() }), true),
            (serde_json::json!({ "deepseek": { "type": "api" }, "openai": o() }), false),
            (serde_json::json!({ "openai": { "type": "api" } }), false),
            (serde_json::json!({ "xai": o() }), false),
            (serde_json::json!({ "openai": o() }), true),
        ] {
            auth(v.clone());
            assert_eq!(picks(&session), yes, "{v}");
        }
        // a session goes on with its model, unless that is the one refused
        session.cli_session_id = Some("ses_1".into());
        assert!(!picks(&session));
        session.messages.push(crate::model::ChatMsg::new("system", "error", "Bad Request: Unsupported service_tier: flex"));
        assert!(picks(&session));
        session.cli_session_id = None;
        // what in a config is a choice, and what isn't
        let (own, folder, deep) = (home.join("opencode/opencode.json"), root.join("work/opencode.jsonc"), root.join("work/.opencode/opencode.json"));
        for (text, yes) in [
            (r#"{"theme":"x"}"#, true),
            (r#"{"agent":{"build":{"permission":{}},"plan":{"model":"a/b"}}}"#, true),
            (r#"{"provider":{"openai":{"options":{}}}}"#, true),
            ("{ // mine\n\"model\":\"a/b\"}", false),
            (r#"{"agent":{"build":{"model":"a/b"}}}"#, false),
            (r#"{"provider":{"ollama":{}}}"#, false),
            (r#"{"provider":{"openai":{"whitelist":["x"]}}}"#, false),
            (r#"{"provider":{"openai":{"blacklist":["gpt-6-sol-flex"]}}}"#, false),
            (r#"{"provider":{"openai":{"blacklist":["gpt-4"]}}}"#, true),
            // these say nothing about the model
            (r#"{"disabled_providers":["anthropic"]}"#, true),
            (r#"{"enabled_providers":["openai"]}"#, true),
            (r#"{"disabled_providers":["openai"]}"#, false),
            (r#"{"enabled_providers":["ollama"]}"#, false),
            (r#"{"default_agent":"mine","agent":{"build":{"model":"a/b"}}}"#, true),
            (r#"{"default_agent":"mine","agent":{"mine":{"model":"a/b"}}}"#, false),
            ("{\"theme\":\"a,}\", /* x */ }", true),
            ("{ broken", false),
        ] {
            for f in [&own, &folder, &deep] {
                std::fs::write(f, text).unwrap();
                assert_eq!(picks(&session), yes, "{f:?} {text}");
                // an untrusted folder's isn't read by OpenCode either
                assert_eq!(opencode_pick(&p, &session, &Settings::default(), false).is_some(), yes || f != &own, "{f:?} {text}");
                std::fs::remove_file(f).unwrap();
            }
        }
        let build = root.join("work/.opencode/agent/build.md");
        std::fs::write(&build, "---\ndescription: x\n---").unwrap();
        assert!(picks(&session));
        std::fs::write(&build, "---\nmodel: x/y\n---").unwrap();
        assert!(!picks(&session));
        // nothing above the repository's root counts
        std::fs::create_dir_all(work.join(".git")).unwrap();
        assert!(picks(&session));
        let _ = std::fs::remove_dir_all(&root);
    }
}
