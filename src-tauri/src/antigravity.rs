//! Antigravity turns over Google's Antigravity ACP agent (`agy-acp-server`):
//! the agent speaks the Agent Client Protocol
//! (JSON-RPC 2.0, one message per line on stdin / stdout) and each Renviel
//! account is its own `GEMINI_HOME` with `AGY_ACP_FORCE_FILE_STORAGE=1`, so the
//! Google sign-in is a file in the account's home (`antigravity-acp/
//! acp_token.json`) instead of one keychain item every account would share.
//!
//! The agent is the pinned build Renviel downloads and hash-checks itself
//! (installer.rs `install_antigravity`, the ACP registry's 1.5.2). An `agy` on
//! PATH is never used: it serves ACP too (`agy acp`, 1.5+), but it ignores
//! GEMINI_HOME and the file token switch (neither string is in the 1.5.3
//! binary; agy is reported to keep a single login per machine, not seen here),
//! so every Renviel account would be the same Google account.
//!
//! One turn: `initialize` → `authenticate` (`oauth-personal`, a no-op for a
//! signed-in home) → `session/resume` (the conversation of the session's
//! `cli_session_id`) or `session/new` → `session/set_mode` (the permission
//! mode) → `session/set_config_option` for the model and its thinking level →
//! `session/prompt`. `session/update` notifications become the chat's events
//! (text and thinking deltas, tool calls with their ids, the plan, the context
//! fill); `session/request_permission` becomes an approval card (or a question
//! card: Antigravity asks its fixed-choice questions through the same method,
//! with a tool call id that starts `interaction_`). The runner (main.rs
//! `run_attempt`) reads the lines and closes the agent once the prompt answered.
//!
//! What was seen of the real agent (1.4.5, and the same again on 1.5.2, on macOS arm64, a throwaway
//! GEMINI_HOME, no Google account): `initialize`'s answer (protocol 1, the four
//! auth methods, `loadSession`, `sessionCapabilities.resume` and
//! `additionalDirectories`, `auth.logout`), `session/new` refused with -32000
//! "Authentication required" before a sign-in, and `authenticate`
//! printing "Open the following link to authenticate the ACP server: <url>" on
//! stderr while handing the same URL to `$BROWSER`. Everything after a sign-in
//! (the session's modes and config options, the update shapes, permission
//! requests, errors) follows the ACP schema and what is reported for this
//! agent elsewhere; none of it was seen on a real account.

use crate::model::{AgentOption, AgentQuestion, ModelInfo, PlanItem, Profile, Settings, StreamEvent};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::Write;
#[cfg(all(test, unix))]
use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc::UnboundedSender;

use crate::codex_rpc::Outgoing;

/// The agent's sign-in line (stderr, 1.4.5).
pub const AUTH_PREFIX: &str = "Open the following link to authenticate the ACP server: ";

/// The argument that makes Renviel's own binary the agent's `$BROWSER`: it exits
/// at once (main.rs `main`), so the agent never opens a tab of its own — the
/// sign-in page is opened by Renviel, once, and a turn that would need a
/// sign-in opens none (the runner stops it instead).
pub const BROWSER_NOOP_ARG: &str = "--renviel-browser-noop";

/// The sign-in method Renviel uses: the person's Google account in the browser.
pub const AUTH_METHOD: &str = "oauth-personal";

/// Where the agent keeps its own state inside GEMINI_HOME.
fn acp_dir(home: &Path) -> PathBuf {
    home.join("antigravity-acp")
}

/// The file the agent writes once a Google sign-in completed.
pub fn token_file(home: &Path) -> PathBuf {
    acp_dir(home).join("acp_token.json")
}

/// Whether the account's home holds a sign-in (the token file exists).
pub fn signed_in(home: &Path) -> bool {
    token_file(home).is_file()
}

/// The earlier sign-in, kept aside while "Sign in again" runs (`signed_in`
/// doesn't count it: the account reads as signed out meanwhile).
fn token_backup(home: &Path) -> PathBuf {
    acp_dir(home).join("acp_token.json.bak")
}

/// Before a sign-in: the token goes aside, since with one in place the agent
/// answers `authenticate` at once and never shows Google's page. Set aside,
/// not deleted: a sign-in that fails (the page closed, the time ran out, the
/// agent didn't start) puts it back (`settle_token_backup`). A backup with no
/// token is an earlier attempt's that Renviel quit in the middle of: it stays,
/// it is still the last good sign-in.
pub fn put_token_aside(home: &Path) -> std::io::Result<()> {
    let token = token_file(home);
    if token.is_file() {
        // (replaces an older backup on both OSes: the token is the newer sign-in)
        std::fs::rename(&token, token_backup(home))?;
    }
    Ok(())
}

/// After a sign-in, whatever its outcome, and at Renviel's launch (a sign-in a
/// quit or a crash interrupted): a token there is the account's sign-in and
/// the backup goes; with none, the backup comes back.
pub fn settle_token_backup(home: &Path) {
    let backup = token_backup(home);
    if !backup.is_file() {
        return;
    }
    if token_file(home).is_file() {
        let _ = std::fs::remove_file(&backup);
    } else {
        let _ = std::fs::rename(&backup, token_file(home));
    }
}

/// The fixed environment of the agent (`Provider::profile_env`): the token in
/// a file under GEMINI_HOME, unbuffered output, and a browser
/// that opens nothing (`browser_env`). The temp folder the agent unpacks its
/// runtime into is per launch (`RunTemp`), never set here.
///
/// The commands the agent runs for the person inherit this environment, and
/// lose what `Provider::auth_env_vars` strips (a Google project, ADC): 1.4.5
/// runs them in its own harness (no ACP `terminal/create`, which would let the
/// client pick their environment; its `run_command` config has no environment
/// and `_meta.antigravity` takes only `enabledTools`, `disabledTools`,
/// `eagerMcpServers` and `systemPrompt`), so there is no separate tool
/// environment to give them.
pub fn profile_env(_home: &Path) -> Vec<(&'static str, String)> {
    let mut v = vec![("AGY_ACP_FORCE_FILE_STORAGE", "1".to_string()), ("PYTHONUNBUFFERED", "1".to_string())];
    if let Some(b) = browser_env() {
        v.push(("BROWSER", b));
    }
    v
}

/// `$BROWSER` for every launch of the agent: Renviel itself (`browser_command`),
/// else on macOS `/usr/bin/true`, which opens nothing either. None (Windows,
/// with an executable path Python can't be handed) = the agent would open the
/// page itself: the sign-in, the turns and the listing refuse to start then
/// (`browser_ready`), so no tab ever opens that nobody asked for.
pub fn browser_env() -> Option<String> {
    std::env::current_exe()
        .ok()
        .and_then(|e| browser_command(&e.to_string_lossy()))
        .or_else(|| (!cfg!(target_os = "windows")).then(|| "/usr/bin/true %s".to_string()))
}

/// Whether the agent can be started without opening a browser tab of its own.
pub fn browser_ready() -> bool {
    browser_env().is_some()
}

/// Said when `browser_ready` is false.
pub const BROWSER_UNAVAILABLE: &str = "Renviel can't start the Antigravity agent from this install folder: the agent would open browser tabs by itself. Move Renviel to a folder whose path has no semicolon, then try again.";

/// The temp folders of agent launches that run now (`RunTemp`): the launch
/// sweep (`sweep_run_temps`) leaves them alone.
static LIVE_TEMPS: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Default::default);

/// The agent is a PyInstaller one-file bundle that unpacks about 1 GB into its
/// temp folder on every launch and removes it only when it isn't force-killed
/// (the size is reported for this agent, not measured here). So every launch (a turn, a
/// sign-in, a model listing) gets a folder of its own,
/// `<GEMINI_HOME>/antigravity-acp/tmp/run-<uuid>`, removed once the agent was
/// reaped (`Drop`, or `remove_run_temp` for a turn's), and a launch of Renviel
/// sweeps what a crash left (`sweep_run_temps`).
pub struct RunTemp(PathBuf);

impl RunTemp {
    pub fn new(home: &Path) -> Option<RunTemp> {
        let dir = acp_dir(home).join("tmp").join(format!("run-{}", uuid::Uuid::new_v4().simple()));
        // listed before it exists, under the lock a sweep holds: a sweep never
        // sees the folder without knowing it is in use
        let mut live = LIVE_TEMPS.lock().unwrap();
        if std::fs::create_dir_all(&dir).is_err() {
            return None;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
        }
        live.insert(dir.clone());
        Some(RunTemp(dir))
    }

    /// The variables that point the agent's temp files into this folder.
    pub fn env(&self) -> Vec<(&'static str, String)> {
        temp_env(&self.0)
    }

    /// Keeps the folder (a turn's runner removes it with `remove_run_temp`
    /// once its agent was reaped).
    pub fn keep(self) -> PathBuf {
        let me = std::mem::ManuallyDrop::new(self);
        me.0.clone()
    }
}

impl Drop for RunTemp {
    fn drop(&mut self) {
        remove_run_temp(&self.0);
    }
}

/// TMPDIR (Windows: TEMP and TMP) set to `dir`.
pub fn temp_env(dir: &Path) -> Vec<(&'static str, String)> {
    let d = dir.display().to_string();
    if cfg!(target_os = "windows") {
        vec![("TEMP", d.clone()), ("TMP", d)]
    } else {
        vec![("TMPDIR", d)]
    }
}

/// Whether `dir` is a launch's temp folder: `…/antigravity-acp/tmp/run-<hex>`.
fn is_run_temp(dir: &Path) -> bool {
    let name_ok = dir
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| n.strip_prefix("run-"))
        .is_some_and(|h| !h.is_empty() && h.bytes().all(|b| b.is_ascii_hexdigit()));
    let parent = dir.parent();
    name_ok
        && parent.and_then(|p| p.file_name()).and_then(|n| n.to_str()) == Some("tmp")
        && parent.and_then(Path::parent).and_then(|p| p.file_name()).and_then(|n| n.to_str()) == Some("antigravity-acp")
}

/// Removes a launch's temp folder (best effort: on Windows a file the killed
/// agent still held stays until the next launch's sweep). Anything that isn't
/// such a folder is left alone.
pub fn remove_run_temp(dir: &Path) {
    LIVE_TEMPS.lock().unwrap().remove(dir);
    if is_run_temp(dir) && std::fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// The launch temp folder a turn's command was given (its TMPDIR / TEMP), when
/// it is one.
pub fn run_temp_of(cmd: &std::process::Command) -> Option<PathBuf> {
    let key = if cfg!(target_os = "windows") { "TEMP" } else { "TMPDIR" };
    cmd.get_envs()
        .find(|(k, _)| *k == std::ffi::OsStr::new(key))
        .and_then(|(_, v)| v.map(PathBuf::from))
        .filter(|p| is_run_temp(p))
}

/// What earlier launches left in the account's temp folder: every `run-*`
/// folder no running agent uses, and the `_MEI*` runtimes builds before
/// per-launch folders unpacked straight into it. Run once at Renviel's launch.
pub fn sweep_run_temps(home: &Path) {
    let tmp = acp_dir(home).join("tmp");
    let Ok(rd) = std::fs::read_dir(&tmp) else { return };
    // held throughout: a launch starting meanwhile waits (`RunTemp::new`)
    let live = LIVE_TEMPS.lock().unwrap();
    for e in rd.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().into_owned();
        if live.contains(&p) || !e.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        if (name.starts_with("run-") && is_run_temp(&p)) || name.starts_with("_MEI") {
            let _ = std::fs::remove_dir_all(&p);
        }
    }
}

/// `$BROWSER` for the agent: `'<exe>' --renviel-browser-noop %s`. Python's
/// `webbrowser` splits BROWSER at the path separator first, then (with `%s`
/// in it) by shell rules, so the path is single-quoted, backslashes become
/// slashes on Windows (shlex would eat them), and a path holding the
/// separator, a line break or `%s` gives None (`browser_env` then falls back
/// to `/usr/bin/true` on macOS and refuses to start the agent on Windows).
pub fn browser_command(exe: &str) -> Option<String> {
    let exe = if cfg!(target_os = "windows") { exe.replace('\\', "/") } else { exe.to_string() };
    let sep = if cfg!(target_os = "windows") { ';' } else { ':' };
    if exe.is_empty() || exe.contains(sep) || exe.contains(['\n', '\r', '\0']) || exe.contains("%s") {
        return None;
    }
    let quoted = format!("'{}'", exe.replace('\'', "'\"'\"'"));
    Some(format!("{quoted} {BROWSER_NOOP_ARG} %s"))
}

/// Makes the account's agent folders (owner-only) and says which sign-in
/// method the agent uses (`antigravity-acp/settings.json` `auth.type`, the
/// shape reported for this agent; it never holds a credential).
pub fn prepare(home: &Path) -> std::io::Result<()> {
    let acp = acp_dir(home);
    for d in [home.to_path_buf(), acp.clone(), acp.join("tmp")] {
        std::fs::create_dir_all(&d)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o700));
        }
    }
    let want = format!("{}\n", json!({"auth": {"type": AUTH_METHOD}}));
    let path = acp.join("settings.json");
    if std::fs::read_to_string(&path).ok().as_deref() != Some(want.as_str()) {
        std::fs::write(&path, want)?;
    }
    Ok(())
}

/// `_meta` of every `session/new` and `session/resume`: the agent's
/// `run_workflow` tool off. Agent builds from 1.4.2 on (Renviel pins
/// 1.5.2) are reported to create or overwrite `skills/system/run-workflow/SKILL.md`
/// in the workspace unless it is disabled (not seen here) — a file in the
/// person's project on every turn.
/// 1.4.5 and 1.5.2 take `disabledTools` from `_meta.antigravity` and match the exact
/// tool name (undocumented, may change, never run). Folder trust ignores
/// a byte-for-byte copy of that file another client left (folder_trust.rs
/// `AGENT_SKILL_PATH`, installer.rs `ANTIGRAVITY_RUN_WORKFLOW_SKILL`).
fn session_meta() -> Value {
    json!({"antigravity": {"disabledTools": ["run_workflow"]}})
}

fn rpc(id: u64, method: &str, params: Value) -> String {
    json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string()
}

/// What Renviel says it is: its own name (never another client's).
fn initialize_params() -> Value {
    json!({
        "protocolVersion": 1,
        // no file or terminal service: the agent uses its own tools
        "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
        "clientInfo": {"name": "renviel", "title": "Renviel", "version": env!("CARGO_PKG_VERSION")},
    })
}

/// The two lines that start a sign-in: `initialize`, then `authenticate`
/// with the Google method. The agent then prints the sign-in URL and waits for
/// Google's redirect to its own 127.0.0.1 listener.
pub fn sign_in_lines() -> Vec<String> {
    vec![rpc(1, "initialize", initialize_params()), rpc(2, "authenticate", json!({"methodId": AUTH_METHOD}))]
}

/// The Google sign-in URL in one line of the agent's output, when the line is
/// the agent's sign-in line and the URL is Google's OAuth page sending the
/// answer to 127.0.0.1. Anything else: None.
pub fn sign_in_url(line: &str) -> Option<String> {
    let rest = line.trim_end_matches(['\r', '\n']).strip_prefix(AUTH_PREFIX)?.trim();
    if rest.len() > 16_384 || rest.contains(char::is_whitespace) {
        return None;
    }
    let url = tauri::Url::parse(rest).ok()?;
    let ok = url.scheme() == "https"
        && url.host_str() == Some("accounts.google.com")
        && url.port().is_none()
        && url.path() == "/o/oauth2/v2/auth"
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && url.query_pairs().filter(|(k, _)| k == "redirect_uri").count() == 1
        && url.query_pairs().any(|(k, v)| k == "redirect_uri" && v.starts_with("http://127.0.0.1:"))
        && url.query_pairs().any(|(k, v)| k == "response_type" && v == "code");
    ok.then(|| rest.to_string())
}

/// The account's MCP servers as ACP `mcpServers` (stdio: an absolute command,
/// its arguments and its environment as name / value pairs). A server whose
/// program can't be found is left out — ACP wants an absolute path.
pub fn mcp_servers(settings: &Settings, profile_id: &str) -> Value {
    let mut out = Vec::new();
    for s in settings.mcp_servers.iter().filter(|s| s.applies_to(profile_id)) {
        let (name, command) = (s.name.trim(), s.command.trim());
        if name.is_empty() || command.is_empty() {
            continue;
        }
        let launch = crate::engine::mcp_launch(command, &s.args, &s.env);
        let path = Path::new(&launch.command);
        let abs = if path.is_absolute() { Some(path.to_path_buf()) } else { crate::engine::which(&launch.command) };
        let Some(abs) = abs else { continue };
        let mut env: Vec<(&String, &String)> = launch.env.iter().collect();
        env.sort();
        out.push(json!({
            "name": name,
            "command": abs.to_string_lossy(),
            "args": launch.args,
            "env": env.into_iter().map(|(k, v)| json!({"name": k, "value": v})).collect::<Vec<_>>(),
        }));
    }
    Value::Array(out)
}

/// What one turn asks for.
#[derive(Clone, Debug)]
pub struct TurnSpec {
    /// the agent's session to continue (Session.cli_session_id)
    pub resume: Option<String>,
    pub cwd: String,
    pub extra_dirs: Vec<String>,
    /// the session mode: "default" (asks), "auto_edit", "yolo"
    pub mode: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub prompt: String,
    /// what is sent instead of `prompt` when `resume` was refused and a new
    /// session was opened: Renviel's note of the conversation so far, then the
    /// prompt (main::acp_spec). None = the prompt alone.
    pub fallback_prompt: Option<String>,
    /// image attachments sent as image blocks (the rest are named in the prompt)
    pub images: Vec<String>,
    /// ACP `mcpServers` (see `mcp_servers`)
    pub mcp: Value,
    /// nobody watches this turn (an automation, the issue queue): every
    /// permission request is declined at once and a question gets no answer
    pub unattended: bool,
    /// the account's home holds a sign-in; without one the turn doesn't start
    /// (an `authenticate` would begin a browser sign-in nobody asked for)
    pub signed_in: bool,
    /// the agent can be given a browser that opens nothing (`browser_ready`);
    /// without one the turn doesn't start
    pub browser: bool,
    /// the account's home: a picture its tool names is read from there only
    pub home: PathBuf,
}

impl TurnSpec {
    /// Why the turn can't start at all, decided before the agent is launched
    /// (each launch unpacks ~1 GB): no browser that opens nothing, or no sign-in.
    pub fn cannot_start(&self) -> Option<&'static str> {
        if !self.browser {
            Some(BROWSER_UNAVAILABLE)
        } else if !self.signed_in {
            Some(SIGN_IN_AGAIN)
        } else {
            None
        }
    }
}

#[derive(Clone, Debug)]
struct Pending {
    rpc_id: Value,
    /// (optionId, kind, name) as the agent offered them
    options: Vec<(String, String, String)>,
    /// a fixed-choice question (tool call id `interaction_…`)
    question: bool,
    /// the tool call id (a question's answers come back under it)
    tool_id: String,
    card: StreamEvent,
}

struct Live {
    tx: UnboundedSender<Outgoing>,
    pending: Arc<Mutex<HashMap<String, Pending>>>,
}

/// running Antigravity turns by session key
static LIVE: LazyLock<Mutex<HashMap<String, Live>>> = LazyLock::new(Default::default);

/// Whether the session's running turn is an Antigravity one (its cards are
/// answered here).
pub fn has(session: &str) -> bool {
    LIVE.lock().unwrap().contains_key(session)
}

fn outcome(rpc_id: &Value, option: Option<&str>) -> String {
    let outcome = match option {
        Some(o) => json!({"outcome": "selected", "optionId": o}),
        None => json!({"outcome": "cancelled"}),
    };
    json!({"jsonrpc": "2.0", "id": rpc_id, "result": {"outcome": outcome}}).to_string()
}

/// The option an answer picks: allow once, allow for the session (else once:
/// narrower than asked), or reject (else no answer at all). "Allow once" never
/// falls back to the allow-always option: the agent keeps that one for the
/// rest of its session (1.4.5 writes it into the session's `.meta` sidecar and
/// reads it back on `session/resume`), so a click on "Allow once" would leave
/// a standing permission.
fn pick_option<'a>(options: &'a [(String, String, String)], decision: &str) -> Option<&'a str> {
    let of = |kind: &str| options.iter().find(|(id, k, _)| k == kind && !id.trim().is_empty()).map(|(id, _, _)| id.as_str());
    match decision {
        "accept" => of("allow_once"),
        "acceptForSession" => of("allow_always").or_else(|| of("allow_once")),
        _ => of("reject_once").or_else(|| of("reject_always")),
    }
}

/// The answer the card asked for isn't among the request's options (the card
/// words it; the request keeps waiting for another answer).
pub const OPTION_MISSING: &str = "approval:option-missing";

/// The person's answer to an approval card of the session's running turn:
/// "accept", "acceptForSession" or "decline". A question card answered this
/// way (Skip) gets no answer (`cancelled`). An allow the request doesn't offer
/// is refused and the card stays: sending no option would be a denial the
/// person never chose.
pub fn answer(session: &str, approval: &str, decision: &str) -> Result<(), String> {
    let live = LIVE.lock().unwrap();
    let l = live.get(session).ok_or("this turn has already ended")?;
    let mut pending = l.pending.lock().unwrap();
    let p = pending.get(approval).ok_or("this request was already answered")?;
    let option = if p.question { None } else { pick_option(&p.options, decision).map(String::from) };
    if !p.question && decision != "decline" && option.is_none() {
        return Err(OPTION_MISSING.into());
    }
    let p = pending.remove(approval).expect("checked above");
    drop(pending);
    l.tx.send(Outgoing::Line(outcome(&p.rpc_id, option.as_deref()))).map_err(|_| "this turn has already ended".to_string())
}

/// The person's answer to a question card: the label they picked, keyed by
/// the question's id (the tool call id) or its text.
pub fn answer_question(session: &str, card: &str, answers: &serde_json::Map<String, Value>) -> Result<(), String> {
    let live = LIVE.lock().unwrap();
    let l = live.get(session).ok_or("this turn has already ended")?;
    let mut pending = l.pending.lock().unwrap();
    let Some(p) = pending.get(card) else { return Err("this question was already answered".into()) };
    if !p.question {
        return Err("this card is not a question".into());
    }
    let label = question_answer(&p.tool_id, &p.card, answers);
    let option = label.and_then(|l| p.options.iter().find(|(id, _, name)| *id == l || name.trim() == l).map(|(id, _, _)| id.clone()));
    let Some(option) = option else { return Err("pick one of the offered answers".into()) };
    let p = pending.remove(card).expect("checked above");
    drop(pending);
    l.tx.send(Outgoing::Line(outcome(&p.rpc_id, Some(&option)))).map_err(|_| "this turn has already ended".to_string())
}

/// The answer given for the card's one question: under its id (the tool call
/// id), else its text.
fn question_answer(qid: &str, ev: &StreamEvent, answers: &serde_json::Map<String, Value>) -> Option<String> {
    let text = match ev {
        StreamEvent::Approval { title, .. } => title.clone(),
        _ => String::new(),
    };
    let v = answers.get(qid).or_else(|| answers.get(&text))?;
    let s = match v {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.first()?.as_str()?.to_string(),
        _ => return None,
    };
    Some(s.trim().to_string()).filter(|s| !s.is_empty())
}

/// The cards of the session's running turn that still wait, oldest first.
pub fn pending_cards(session: &str) -> Vec<StreamEvent> {
    let live = LIVE.lock().unwrap();
    let Some(l) = live.get(session) else { return Vec::new() };
    let mut cards: Vec<(String, StreamEvent)> = l.pending.lock().unwrap().iter().map(|(k, p)| (k.clone(), p.card.clone())).collect();
    cards.sort_by(|a, b| (a.0.len(), &a.0).cmp(&(b.0.len(), &b.0)));
    cards.into_iter().map(|(_, c)| c).collect()
}

pub fn unregister(session: &str) {
    LIVE.lock().unwrap().remove(session);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Step {
    Init,
    Auth,
    Session,
    Mode,
    Model,
    Effort,
    Prompt,
}

/// One tool call as far as it was reported.
#[derive(Default, Clone)]
struct ToolState {
    name: String,
    detail: String,
}

/// From this agent version on, a prompt's `usage` leaves the cached tokens out
/// of `inputTokens` and has the thinking inside `outputTokens` (read in 1.5.2's
/// token_usage_tracker.py; 1.4.5 kept the thinking apart).
const NET_USAGE_SINCE: &str = "1.5.2";

/// One turn's conversation with the agent.
pub struct Driver {
    key: String,
    spec: TurnSpec,
    tx: UnboundedSender<Outgoing>,
    pending: Arc<Mutex<HashMap<String, Pending>>>,
    next_id: u64,
    /// request id → what it was
    waiting: HashMap<u64, Step>,
    /// the session resume was refused: a new one is being made
    fresh: bool,
    session_id: Option<String>,
    /// the session's config options as last reported
    config: Vec<Value>,
    current_mode: Option<String>,
    modes: Vec<String>,
    tools: HashMap<String, ToolState>,
    /// the agent's `usage` counts the way 1.5.2 does (`on_prompt_result`)
    net_usage: bool,
    /// the turn's answer so far (an upstream error arrives as its text)
    text: String,
    /// the answer since the last tool call: what a refusal stop came with
    tail: String,
    /// error or limit already reported
    failed: bool,
    pub finished: bool,
}

impl Driver {
    pub fn start(key: &str, spec: TurnSpec, tx: UnboundedSender<Outgoing>) -> Driver {
        let pending = Arc::new(Mutex::new(HashMap::new()));
        LIVE.lock().unwrap().insert(key.to_string(), Live { tx: tx.clone(), pending: pending.clone() });
        let mut d = Driver {
            key: key.to_string(),
            spec,
            tx,
            pending,
            next_id: 1,
            waiting: HashMap::new(),
            fresh: false,
            session_id: None,
            config: Vec::new(),
            current_mode: None,
            modes: Vec::new(),
            tools: HashMap::new(),
            net_usage: false,
            text: String::new(),
            tail: String::new(),
            failed: false,
            finished: false,
        };
        d.request(Step::Init, "initialize", initialize_params());
        d
    }

    /// Events to emit before any line arrives (a turn that can't start).
    pub fn opening(&mut self) -> Vec<StreamEvent> {
        let Some(message) = self.spec.cannot_start() else { return Vec::new() };
        self.finished = true;
        self.failed = true;
        vec![StreamEvent::Error { message: message.into() }]
    }

    fn send(&self, line: String) {
        let _ = self.tx.send(Outgoing::Line(line));
    }

    fn request(&mut self, step: Step, method: &str, params: Value) {
        let id = self.next_id;
        self.next_id += 1;
        self.waiting.insert(id, step);
        self.send(rpc(id, method, params));
    }

    /// Stops the writer: stdin closes and the agent shuts down.
    pub fn close(&mut self) {
        self.finished = true;
        let _ = self.tx.send(Outgoing::Close);
        unregister(&self.key);
    }

    pub fn on_line(&mut self, line: &str) -> Vec<StreamEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        let params = v.get("params").unwrap_or(&Value::Null);
        match (v.get("method").and_then(Value::as_str), v.get("id")) {
            (Some(m), Some(id)) => self.on_request(id.clone(), m, params),
            (Some("session/update"), None) => self.on_update(params),
            (Some(_), None) => Vec::new(),
            (None, Some(id)) => self.on_response(id, v.get("result"), v.get("error")),
            _ => Vec::new(),
        }
    }

    fn fail(&mut self, message: String) -> Vec<StreamEvent> {
        self.finished = true;
        self.failed = true;
        vec![classify(&message)]
    }

    fn session_params(&self, resume: Option<&str>) -> Value {
        let mut p = json!({"cwd": self.spec.cwd, "mcpServers": self.spec.mcp, "_meta": session_meta()});
        if !self.spec.extra_dirs.is_empty() {
            p["additionalDirectories"] = json!(self.spec.extra_dirs);
        }
        if let Some(id) = resume {
            p["sessionId"] = json!(id);
        }
        p
    }

    fn on_response(&mut self, id: &Value, result: Option<&Value>, error: Option<&Value>) -> Vec<StreamEvent> {
        let Some(step) = id.as_u64().and_then(|i| self.waiting.remove(&i)) else { return Vec::new() };
        let empty = Value::Null;
        let result = result.unwrap_or(&empty);
        if let Some(e) = error {
            return self.on_error(step, &error_text(e));
        }
        match step {
            Step::Init => {
                let version = result.pointer("/agentInfo/version").and_then(Value::as_str).unwrap_or("");
                self.net_usage = crate::installer::parse_ver(version).is_some() && !crate::cli_updates::newer(NET_USAGE_SINCE, version);
                // an http server (Renviel's own tools) only for an agent that
                // says it takes one: a session request it can't read would
                // fail the whole turn
                if result.pointer("/agentCapabilities/mcpCapabilities/http") != Some(&json!(true)) {
                    if let Some(list) = self.spec.mcp.as_array_mut() {
                        list.retain(|s| s.get("type").and_then(Value::as_str) != Some("http"));
                    }
                }
                self.request(Step::Auth, "authenticate", json!({"methodId": AUTH_METHOD}));
                Vec::new()
            }
            Step::Auth => {
                match self.spec.resume.clone().filter(|_| !self.fresh) {
                    Some(id) => self.request(Step::Session, "session/resume", self.session_params(Some(&id))),
                    None => self.request(Step::Session, "session/new", self.session_params(None)),
                }
                Vec::new()
            }
            Step::Session => {
                let sid = result
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .map(String::from)
                    .or_else(|| self.spec.resume.clone().filter(|_| !self.fresh));
                let Some(sid) = sid.filter(|s| !s.trim().is_empty()) else {
                    return self.fail("Antigravity didn't name the session it opened.".into());
                };
                self.session_id = Some(sid.clone());
                if let Some(c) = result.get("configOptions").and_then(Value::as_array) {
                    self.config = c.clone();
                }
                if let Some(m) = result.get("modes") {
                    self.current_mode = m.get("currentModeId").and_then(Value::as_str).map(String::from);
                    self.modes = m
                        .get("availableModes")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(|x| x.get("id").and_then(Value::as_str).map(String::from))
                        .collect();
                }
                // a new session in place of a refused resume is named only once
                // its prompt (with the earlier conversation) goes out: saved
                // before that, a turn that fails on the mode or the model would
                // leave an empty session that the next turn resumes without it
                let mut out = if self.fresh { Vec::new() } else { vec![StreamEvent::SessionStarted { cli_session_id: sid }] };
                out.extend(self.set_mode());
                out
            }
            Step::Mode => {
                self.current_mode = Some(self.spec.mode.clone());
                self.set_model()
            }
            Step::Model => {
                if let Some(c) = result.get("configOptions").and_then(Value::as_array) {
                    self.config = c.clone();
                }
                self.set_effort()
            }
            Step::Effort => self.prompt(),
            Step::Prompt => self.on_prompt_result(result),
        }
    }

    fn on_error(&mut self, step: Step, message: &str) -> Vec<StreamEvent> {
        match step {
            // a conversation the agent no longer has: a new one, said so, that
            // is told what came before (fallback_prompt). Not when the account
            // itself was refused (a sign-in that is gone, a 403, a limit): a new
            // session would fail the same way, or start without what it resumes.
            Step::Session if self.spec.resume.is_some() && !self.fresh && plain_error(message) => {
                self.fresh = true;
                self.request(Step::Session, "session/new", self.session_params(None));
                vec![StreamEvent::coded_info(
                    "Antigravity couldn't continue the earlier conversation; this turn starts a new one.",
                    json!({"code": "fresh_session", "agent": "Antigravity"}),
                )]
            }
            Step::Init => self.fail(format!("Antigravity didn't start: {message}")),
            Step::Auth => self.fail(format!("{SIGN_IN_AGAIN}\n\n{message}")),
            Step::Mode => self.fail(format!("Antigravity refused the permission mode \"{}\": {message}", self.spec.mode)),
            Step::Model => self.fail(format!(
                "Antigravity model \"{}\" is unavailable for this Google account. Pick another model.\n\n{message}",
                self.spec.model.clone().unwrap_or_default()
            )),
            // a level the model doesn't take: the model's own runs
            Step::Effort => {
                let mut out = vec![StreamEvent::coded_info(
                    format!("Antigravity didn't take the thinking level: {message}"),
                    json!({"code": "effort_refused", "agent": "Antigravity", "reason": message}),
                )];
                out.extend(self.prompt());
                out
            }
            _ => self.fail(message.to_string()),
        }
    }

    /// The permission mode, unless the session reported that it already runs
    /// in it. A session that named no mode (a resumed one may not: the agent
    /// keeps the conversation, and its mode, from an earlier turn) is always
    /// told, so a session that ran in "yolo" never resumes without asking. A
    /// mode the agent doesn't offer, or refuses, fails the turn (it never runs
    /// in another one).
    fn set_mode(&mut self) -> Vec<StreamEvent> {
        let want = self.spec.mode.clone();
        if self.current_mode.as_deref() == Some(want.as_str()) {
            return self.set_model();
        }
        if !self.modes.is_empty() && !self.modes.contains(&want) {
            return self.fail(format!("Antigravity doesn't offer the permission mode \"{want}\" (it offers {}).", self.modes.join(", ")));
        }
        let sid = self.session_id.clone().unwrap_or_default();
        self.request(Step::Mode, "session/set_mode", json!({"sessionId": sid, "modeId": want}));
        Vec::new()
    }

    /// The model picked for the turn. A session that reported no model option
    /// (a resumed one may report no config at all) is told anyway, under the
    /// agent's `model` id; a refusal fails the turn rather than running it on
    /// whatever model the session had while the turn names the picked one.
    fn set_model(&mut self) -> Vec<StreamEvent> {
        let Some(model) = self.spec.model.clone() else { return self.set_effort() };
        let id = match select_option(&self.config, |o| option_id(o) == "model" || category(o) == "model") {
            Some((id, current, values)) => {
                if current.as_deref() == Some(model.as_str()) {
                    return self.set_effort();
                }
                if !values.contains(&model) {
                    return self.fail(format!("Antigravity model \"{model}\" is unavailable for this Google account. Pick another model."));
                }
                id
            }
            None => "model".to_string(),
        };
        let sid = self.session_id.clone().unwrap_or_default();
        self.request(Step::Model, "session/set_config_option", json!({"sessionId": sid, "configId": id, "value": model}));
        Vec::new()
    }

    /// The thinking level picked for the turn. A session that reported no
    /// config at all is told anyway, under the id the agent's sessions use
    /// (`thinking_level`); a level the model doesn't take, or a refused one,
    /// leaves the model's own (said in an Info row).
    fn set_effort(&mut self) -> Vec<StreamEvent> {
        let Some(effort) = self.spec.effort.clone() else { return self.prompt() };
        let id = match select_option(&self.config, |o| category(o) == "thought_level") {
            Some((id, current, values)) => {
                if current.as_deref() == Some(effort.as_str()) || !values.contains(&effort) {
                    return self.prompt();
                }
                id
            }
            None if self.config.is_empty() => "thinking_level".to_string(),
            None => return self.prompt(),
        };
        let sid = self.session_id.clone().unwrap_or_default();
        self.request(Step::Effort, "session/set_config_option", json!({"sessionId": sid, "configId": id, "value": effort}));
        Vec::new()
    }

    fn prompt(&mut self) -> Vec<StreamEvent> {
        // a new session in place of a refused resume knows nothing yet
        let text = match &self.spec.fallback_prompt {
            Some(f) if self.fresh => f,
            _ => &self.spec.prompt,
        };
        let mut blocks = vec![json!({"type": "text", "text": text})];
        for path in &self.spec.images {
            if let Some(b) = image_block(Path::new(path)) {
                blocks.push(b);
            }
        }
        let sid = self.session_id.clone().unwrap_or_default();
        self.request(Step::Prompt, "session/prompt", json!({"sessionId": sid.clone(), "prompt": blocks}));
        if self.fresh {
            return vec![StreamEvent::SessionStarted { cli_session_id: sid }];
        }
        Vec::new()
    }

    fn on_prompt_result(&mut self, result: &Value) -> Vec<StreamEvent> {
        self.finished = true;
        let mut out = Vec::new();
        if let Some(u) = result.get("usage") {
            let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
            let cached = n("cachedReadTokens");
            let (input, output) = if self.net_usage {
                (n("inputTokens") + cached, n("outputTokens"))
            } else {
                (n("inputTokens").max(cached), n("outputTokens") + n("thoughtTokens"))
            };
            if input + output > 0 {
                out.push(StreamEvent::Usage { id: None, input, output, cached, turn: true });
            }
        }
        match result.get("stopReason").and_then(Value::as_str).unwrap_or("end_turn") {
            // ACP's `refusal` is the agent declining to go on: the model refusing
            // the request, or (reported for this agent, not seen here) Google's
            // QUOTA_EXHAUSTED. A usage limit
            // only when what came with it says so; else it was a refusal.
            "refusal" => {
                self.failed = true;
                out.push(refusal_event(&self.tail));
            }
            "cancelled" => {}
            reason => {
                // an upstream API failure arrives as the answer's text and `end_turn`
                if let Some(ev) = upstream_error(&self.text) {
                    self.failed = true;
                    out.push(ev);
                } else {
                    if reason == "max_tokens" || reason == "max_turn_requests" {
                        out.push(StreamEvent::coded_info(
                            format!("Antigravity ended the turn early ({reason})."),
                            json!({"code": "ended_early", "agent": "Antigravity", "reason": reason}),
                        ));
                    }
                    out.push(StreamEvent::Done { ok: true });
                }
            }
        }
        out
    }

    fn on_request(&mut self, id: Value, method: &str, p: &Value) -> Vec<StreamEvent> {
        if method != "session/request_permission" {
            // no file or terminal service was offered: anything else is unknown
            self.send(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Method not found"}}).to_string());
            return Vec::new();
        }
        let call = p.get("toolCall").unwrap_or(&Value::Null);
        let tool_id = s(call, "toolCallId");
        let options: Vec<(String, String, String)> = p
            .get("options")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|o| (s(o, "optionId"), s(o, "kind"), s(o, "name")))
            .filter(|(id, _, _)| !id.trim().is_empty())
            .take(12)
            .collect();
        let question = tool_id.starts_with("interaction_");
        let key = request_key(&id);
        if self.spec.unattended || options.is_empty() {
            let pick = if question { None } else { pick_option(&options, "decline") };
            self.send(outcome(&id, pick));
            let what = clip(&first_nonempty(&[s(call, "title"), tool_id.clone()]), 120);
            return vec![if options.is_empty() {
                StreamEvent::coded_info(
                    format!("Antigravity asked something Renviel couldn't read ({what}) — not answered"),
                    json!({"code": "unreadable", "agent": "Antigravity", "what": what}),
                )
            } else if question {
                StreamEvent::coded_info(
                    format!("Antigravity asked a question ({what}) — nobody is watching this run, so it got no answer"),
                    json!({"code": "question_unanswered", "agent": "Antigravity", "what": what}),
                )
            } else {
                StreamEvent::coded_info(
                    format!("Antigravity asked for approval ({what}) — declined: nobody is watching this run"),
                    json!({"code": "approval_declined", "agent": "Antigravity", "what": what, "why": "unattended"}),
                )
            }];
        }
        let card = if question {
            let text = first_nonempty(&[s(call, "title"), "Choose an option.".into()]);
            let questions = vec![AgentQuestion {
                id: Some(tool_id.clone()),
                question: clip(&text, 2000),
                header: "Question".into(),
                multi_select: false,
                options: options
                    .iter()
                    .map(|(id, _, name)| AgentOption { label: clip(first_nonempty(&[name.clone(), id.clone()]).trim(), 200), description: String::new() })
                    .collect(),
                allow_other: false,
                secret: false,
            }];
            StreamEvent::Approval {
                id: key.clone(),
                kind: "question".into(),
                title: questions[0].question.clone(),
                body: serde_json::to_string(&questions).ok(),
                cwd: None,
                reason: None,
            }
        } else {
            let Some(mut card) = permission_card(&key, call, &self.spec.cwd) else {
                // what an Allow would run is longer than a card shows (the part
                // past the cut could be the harmful one), or the input names two
                // different commands: nobody is asked (claude_approvals refuses
                // a too-long command the same way)
                self.send(outcome(&id, pick_option(&options, "decline")));
                let what = clip(&first_nonempty(&[s(call, "title"), tool_id.clone()]), 120);
                let (message, code) = if ambiguous_command(call) {
                    (format!("Antigravity asked to run a command whose input names two different command lines ({what}), so it was declined: a card couldn't say which one runs."), "ambiguous_command")
                } else {
                    (
                        format!(
                            "Antigravity asked to run something too long to show for approval in full ({what}), so it was declined. Ask it to split the work into smaller steps."
                        ),
                        "too_long",
                    )
                };
                return vec![StreamEvent::coded_info(message, json!({"code": code, "agent": "Antigravity", "what": what}))];
            };
            // what "Allow for this session" would cover, in the agent's own words
            // (shell and web tools carry it on their allow-always option): on the
            // card, so a standing permission isn't given unseen
            if let (StreamEvent::Approval { reason, .. }, Some(w)) = (&mut card, always_warning(p)) {
                *reason = Some(w);
            }
            card
        };
        self.pending.lock().unwrap().insert(key, Pending { rpc_id: id, options, question, tool_id, card: card.clone() });
        vec![card]
    }

    fn on_update(&mut self, p: &Value) -> Vec<StreamEvent> {
        let u = p.get("update").unwrap_or(&Value::Null);
        match u.get("sessionUpdate").and_then(Value::as_str).unwrap_or("") {
            "agent_message_chunk" => match content_text(u.get("content")) {
                Some(t) if !t.is_empty() => {
                    self.text.push_str(&t);
                    self.tail.push_str(&t);
                    vec![StreamEvent::TextDelta { text: t }]
                }
                _ => Vec::new(),
            },
            "agent_thought_chunk" => match content_text(u.get("content")) {
                Some(t) if !t.is_empty() => vec![StreamEvent::ReasoningDelta { text: t }],
                _ => Vec::new(),
            },
            // what a refusal's closing note is: the text since the last tool
            // call STARTED (a late status update of an earlier call, sent just
            // before the refusal, mustn't drop Google's error line)
            "tool_call" => {
                self.tail.clear();
                self.tool_update(u)
            }
            "tool_call_update" => self.tool_update(u),
            "plan" => {
                let items: Vec<PlanItem> = u
                    .get("entries")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|e| {
                        let text = s(e, "content");
                        (!text.trim().is_empty()).then(|| PlanItem {
                            text: clip(&text, 500),
                            status: match s(e, "status").as_str() {
                                "in_progress" => "in_progress".into(),
                                "completed" => "completed".into(),
                                _ => "pending".into(),
                            },
                            blocked: false,
                        })
                    })
                    .take(50)
                    .collect();
                vec![StreamEvent::Plan { items }]
            }
            "usage_update" => {
                let (used, size) = (u.get("used").and_then(Value::as_u64), u.get("size").and_then(Value::as_u64));
                match (used, size) {
                    (Some(used), Some(window)) if window > 0 => vec![StreamEvent::Context { used, window }],
                    _ => Vec::new(),
                }
            }
            "current_mode_update" => {
                self.current_mode = u.get("currentModeId").and_then(Value::as_str).map(String::from);
                Vec::new()
            }
            "config_option_update" => {
                if let Some(c) = u.get("configOptions").and_then(Value::as_array) {
                    self.config = c.clone();
                }
                Vec::new()
            }
            "compaction_update" => vec![StreamEvent::coded_info("Antigravity compacted the conversation's context.", json!({"code": "compact"}))],
            _ => Vec::new(),
        }
    }

    fn tool_update(&mut self, u: &Value) -> Vec<StreamEvent> {
        let id = s(u, "toolCallId");
        if id.is_empty() {
            return Vec::new();
        }
        let status = s(u, "status");
        let mut out = Vec::new();
        let known = self.tools.contains_key(&id);
        // what the call is: its first report, or a later one that says more
        if !known || u.get("title").is_some() || u.get("rawInput").is_some() || has_diff(u) {
            let prev = self.tools.get(&id).cloned().unwrap_or_default();
            let (name, detail, body) = tool_row(u, &prev);
            self.tools.insert(id.clone(), ToolState { name: name.clone(), detail: detail.clone() });
            out.push(StreamEvent::ToolStart { id: id.clone(), name, detail, body });
        }
        if status == "completed" || status == "failed" {
            let output = tool_output(u);
            let exit_code = ["exitCode", "exit_code"]
                .iter()
                .find_map(|k| u.get("rawOutput").and_then(|o| o.get(*k)).and_then(Value::as_i64))
                ;
            // a picture the agent made or read: a block of the result, shown on its row
            if status == "completed" {
                for source in picture_sources(u, &self.spec.home) {
                    out.push(StreamEvent::RawImage { tool_id: Some(id.clone()), source, alt: String::new() });
                }
            }
            out.push(StreamEvent::ToolEnd { id, ok: status == "completed", output, exit_code, duration_ms: None });
        }
        out
    }
}

const REFUSED: &str = "Antigravity refused this request and stopped the turn.";

/// The longest closing paragraph a refusal stop is read as an error from, and
/// the longest limit message kept.
const REFUSAL_NOTE_MAX: usize = 400;
const LIMIT_MESSAGE_MAX: usize = 600;

/// What a `refusal` stop is, from the answer since the last tool call. Only its
/// closing paragraph is read, and only when it is error-shaped: Google's error
/// as the agent writes it, or a short line naming a quota or limit. A reply
/// that talks about a rate limiter (or quotes a 429 from a log) and then
/// refuses is a refusal, never a usage limit.
fn refusal_event(tail: &str) -> StreamEvent {
    let last = tail.trim().rsplit("\n\n").map(str::trim).find(|p| !p.is_empty()).unwrap_or("");
    let ev = match upstream_error(last) {
        Some(ev) => ev,
        None if !last.is_empty()
            && last.chars().count() <= REFUSAL_NOTE_MAX
            // Google's own status words only: a model refusing to help with a
            // "rate limit" says so in plain words, and that is no usage limit
            && ["QUOTA_EXHAUSTED", "RESOURCE_EXHAUSTED"].iter().any(|w| last.to_ascii_uppercase().contains(w)) =>
        {
            StreamEvent::UsageLimit { message: last.to_string() }
        }
        None => StreamEvent::Error { message: REFUSED.into() },
    };
    match ev {
        StreamEvent::UsageLimit { message } => StreamEvent::UsageLimit { message: clip(&message, LIMIT_MESSAGE_MAX) },
        other => other,
    }
}

/// An error that says nothing about the account: not a limit, not a sign-in
/// that is gone, not a refused account (`classify` leaves it as it is).
fn plain_error(message: &str) -> bool {
    matches!(classify(message), StreamEvent::Error { message: m } if m == message)
}

const SIGN_IN_AGAIN: &str =
    "This Antigravity account isn't signed in. Sign it in again in Settings → Provider accounts (Sign in again), then send the message again.";

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

fn first_nonempty(items: &[String]) -> String {
    items.iter().find(|x| !x.trim().is_empty()).cloned().unwrap_or_default()
}

/// the longest command line or tool input an approval card shows (Claude's
/// `claude_approvals::MAX_SHOWN`); a longer one is declined, never cut
const MAX_SHOWN: usize = 4000;
/// the lines of each run of removed (or added) lines a diff draws; the rest
/// of the run is counted
const DIFF_LINES: usize = 400;
/// the most changed lines a diff works out line by line (Myers' search costs
/// about this many passes over the file); past it the middle is shown whole
const MAX_EDITS: usize = 1000;
/// unchanged lines shown around each change
const CONTEXT: usize = 3;

fn clip(t: &str, n: usize) -> String {
    if t.chars().count() <= n {
        t.to_string()
    } else {
        t.chars().take(n).chain(['…']).collect()
    }
}

fn request_key(id: &Value) -> String {
    match id {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn error_text(e: &Value) -> String {
    let msg = s(e, "message");
    let data = match e.get("data") {
        Some(Value::String(d)) => d.clone(),
        Some(d) if d.get("message").is_some() => s(d, "message"),
        Some(Value::Null) | None => String::new(),
        Some(d) => d.to_string(),
    };
    match (msg.trim().is_empty(), data.trim().is_empty()) {
        (false, false) => format!("{msg}: {data}"),
        (false, true) => msg,
        (true, false) => data,
        (true, true) => "request failed".into(),
    }
}

/// What the person is told for an error of the agent or Google's API: a
/// usage limit (RESOURCE_EXHAUSTED, QUOTA_EXHAUSTED, a 429) is a limit; a
/// refused permission (403) is an account matter and never a limit; a sign-in
/// that is gone (401, UNAUTHENTICATED, "Authentication required") says to sign
/// in again.
pub fn classify(message: &str) -> StreamEvent {
    let u = message.to_ascii_uppercase();
    if u.contains("PERMISSION_DENIED") || u.contains("ERROR 403") || u.contains("STATUS 403") || u.contains("SUBSCRIPTION_REQUIRED") {
        let why = if u.contains("SUBSCRIPTION_REQUIRED") {
            "Google requires an eligible Antigravity subscription for this account."
        } else {
            "Google refused this Antigravity account (403 PERMISSION_DENIED). It may not have access, or Google may have restricted it."
        };
        return StreamEvent::Error { message: format!("{why}\n\n{message}") };
    }
    if u.contains("QUOTA_EXHAUSTED") || crate::engine::is_limit_message(message) {
        return StreamEvent::UsageLimit { message: message.to_string() };
    }
    if u.contains("UNAUTHENTICATED") || u.contains("ERROR 401") || u.contains("AUTHENTICATION REQUIRED") {
        return StreamEvent::Error { message: format!("{SIGN_IN_AGAIN}\n\n{message}") };
    }
    StreamEvent::Error { message: message.to_string() }
}

/// Google's API error as the agent writes it into the answer (`Error 429,
/// Message: …, Status: RESOURCE_EXHAUSTED` — the Go harness's rendering,
/// reported to appear in the session log too; not seen here) when the answer
/// is that error.
pub fn upstream_error(text: &str) -> Option<StreamEvent> {
    let t = text.trim();
    if t.is_empty() || t.chars().count() > 4000 {
        return None;
    }
    // the whole answer is the error: an ordinary reply that quotes one (a
    // Google API error the agent read in a log) is no failure, and a quoted 429
    // no usage limit
    let after = t.strip_prefix("Error ")?;
    let code: String = after.chars().take(3).collect();
    if code.len() != 3 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let rest = after[3..].strip_prefix(", Message: ")?;
    let status_at = rest.rfind(", Status: ")?;
    let status: String = rest[status_at + 10..].chars().take_while(|c| c.is_ascii_uppercase() || *c == '_').collect();
    if status.is_empty() || !rest[status_at + 10 + status.len()..].trim().is_empty() {
        return None;
    }
    let message = rest[..status_at].trim();
    Some(classify(&format!("Error {code}, {status}: {message}")))
}

fn option_id(o: &Value) -> String {
    first_nonempty(&[s(o, "id"), s(o, "configId")])
}

fn category(o: &Value) -> String {
    s(o, "category")
}

/// A select option of the session's config: (its id, the current value, every
/// value it offers — grouped options flattened).
fn select_option(config: &[Value], pick: impl Fn(&Value) -> bool) -> Option<(String, Option<String>, Vec<String>)> {
    let o = config.iter().find(|o| pick(o))?;
    let id = option_id(o);
    if id.is_empty() {
        return None;
    }
    let current = o.get("currentValue").and_then(Value::as_str).map(String::from);
    let values = option_values(o).into_iter().map(|(v, _)| v).collect();
    Some((id, current, values))
}

/// (value, name) of a select option's choices, groups flattened.
fn option_values(o: &Value) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for e in o.get("options").and_then(Value::as_array).into_iter().flatten() {
        if let Some(group) = e.get("options").and_then(Value::as_array) {
            for g in group {
                if let Some(v) = g.get("value").and_then(Value::as_str) {
                    out.push((v.to_string(), s(g, "name")));
                }
            }
        } else if let Some(v) = e.get("value").and_then(Value::as_str) {
            out.push((v.to_string(), s(e, "name")));
        }
    }
    out
}

fn content_text(c: Option<&Value>) -> Option<String> {
    let c = c?;
    (c.get("type").and_then(Value::as_str) == Some("text")).then(|| s(c, "text"))
}

fn has_diff(u: &Value) -> bool {
    u.get("content").and_then(Value::as_array).is_some_and(|a| a.iter().any(|c| s(c, "type") == "diff"))
}

/// The call's input names its command under two or more keys that don't hold
/// the same line (`{CommandLine: "echo hi", command: "touch x"}`, or a line
/// beside an argv array): which one the tool runs isn't known, and a card that
/// heads with one of them would let the other pass as a detail, so none is
/// drawn (`permission_card` declines it).
fn ambiguous_command(call: &Value) -> bool {
    let input = call.get("rawInput").unwrap_or(&Value::Null);
    let mut present = COMMAND_KEYS
        .iter()
        .filter_map(|k| input.get(k))
        .filter(|v| !v.is_null() && v.as_str().is_none_or(|t| !t.trim().is_empty()));
    let Some(first) = present.next() else { return false };
    present.any(|v| v.as_str().is_none() || v != first)
}

/// A field of the call's input under any of the names agents use for it.
/// Where run_command (and its look-alikes) keep the command line and folder.
const COMMAND_KEYS: [&str; 4] = ["CommandLine", "command_line", "commandLine", "command"];
const CWD_KEYS: [&str; 5] = ["Cwd", "cwd", "WorkingDirectory", "workingDirectory", "working_directory"];

/// A command's input beside what its card already shows (the command line,
/// a folder equal to the session's), as pretty JSON; the whole input when no
/// command key was found. None when nothing is left. Only a command key
/// holding exactly the line shown goes (an input naming two different
/// commands gets no card at all: `ambiguous_command`).
fn rest_of_input(call: &Value, shown_command: &str, session_cwd: &str) -> Option<String> {
    let input = call.get("rawInput").filter(|v| !v.is_null())?;
    let mut rest = input.clone();
    if let (false, Some(o)) = (shown_command.is_empty(), rest.as_object_mut()) {
        for k in COMMAND_KEYS {
            if o.get(k).and_then(Value::as_str) == Some(shown_command) {
                o.remove(k);
            }
        }
        for k in CWD_KEYS {
            if o.get(k).and_then(Value::as_str).is_some_and(|v| v.trim_end_matches(['/', '\\']) == session_cwd.trim_end_matches(['/', '\\'])) {
                o.remove(k);
            }
        }
        if o.is_empty() {
            return None;
        }
    }
    serde_json::to_string_pretty(&rest).ok()
}

fn input_field(u: &Value, keys: &[&str]) -> String {
    let input = u.get("rawInput").unwrap_or(&Value::Null);
    keys.iter().map(|k| s(input, k)).find(|v| !v.trim().is_empty()).unwrap_or_default()
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Op {
    Same,
    Del,
    Add,
}

/// The shortest edit script from `a` to `b` (Myers' O(ND) diff), None when
/// more than `max` lines differ. Keeps each step's frontier (O(D²) numbers)
/// to walk the path back.
fn edit_script(a: &[&str], b: &[&str], max: usize) -> Option<Vec<Op>> {
    let (n, m) = (a.len() as isize, b.len() as isize);
    let off = max as isize + 1;
    let mut v = vec![0isize; 2 * max + 3];
    // trace[d] = the frontier before step d, for k in -(d+1)..=d+1
    let mut trace: Vec<Vec<isize>> = Vec::new();
    let at = |v: &[isize], k: isize| v[(k + off) as usize];
    'search: for d in 0..=max as isize {
        trace.push(v[(off - d - 1) as usize..=(off + d + 1) as usize].to_vec());
        for k in (-d..=d).step_by(2) {
            let mut x = if k == -d || (k != d && at(&v, k - 1) < at(&v, k + 1)) { at(&v, k + 1) } else { at(&v, k - 1) + 1 };
            let mut y = x - k;
            while x < n && y < m && a[x as usize] == b[y as usize] {
                x += 1;
                y += 1;
            }
            v[(k + off) as usize] = x;
            if x >= n && y >= m {
                break 'search;
            }
        }
        if d == max as isize {
            return None;
        }
    }
    let mut ops = Vec::new();
    let (mut x, mut y) = (n, m);
    for (d, snap) in trace.iter().enumerate().rev() {
        let d = d as isize;
        let at = |k: isize| snap[(k + d + 1) as usize];
        let k = x - y;
        let pk = if k == -d || (k != d && at(k - 1) < at(k + 1)) { k + 1 } else { k - 1 };
        let px = at(pk);
        let py = px - pk;
        while x > px && y > py {
            ops.push(Op::Same);
            x -= 1;
            y -= 1;
        }
        if d > 0 {
            ops.push(if x == px { Op::Add } else { Op::Del });
        }
        (x, y) = (px, py);
    }
    ops.reverse();
    Some(ops)
}

/// "-old" / "+new" lines of an ACP diff as a unified diff the chat draws, in
/// hunks with `CONTEXT` unchanged lines around each change. The agent sends a
/// written file whole (its old and new text), so this works out which lines
/// really change: a card that drew both texts from their first line could
/// hide a change far down, or draw every line between two changes as removed
/// and added again. Claude's Edit card shows each change whole; here a run of
/// more than `DIFF_LINES` removed or added lines says how many it doesn't
/// show (as Claude's Write card does), never cut unsaid.
fn diff_of(path: &str, old: Option<&str>, new: &str) -> String {
    let o: Vec<&str> = old.map(|x| x.lines().collect()).unwrap_or_default();
    let n: Vec<&str> = new.lines().collect();
    // the shared start and end first: the search then only sees the middle
    let head = o.iter().zip(&n).take_while(|(a, b)| a == b).count();
    let tail = o[head..].iter().rev().zip(n[head..].iter().rev()).take_while(|(a, b)| a == b).count();
    let (mo, mn) = (&o[head..o.len() - tail], &n[head..n.len() - tail]);
    // too many changes to work out: the whole middle as changed, noisy but
    // hiding nothing
    let middle = edit_script(mo, mn, MAX_EDITS)
        .unwrap_or_else(|| std::iter::repeat_n(Op::Del, mo.len()).chain(std::iter::repeat_n(Op::Add, mn.len())).collect());
    let ops: Vec<Op> = std::iter::repeat_n(Op::Same, head).chain(middle).chain(std::iter::repeat_n(Op::Same, tail)).collect();
    // lines of each side used up before op i
    let (mut oi, mut ni) = (vec![0usize; ops.len() + 1], vec![0usize; ops.len() + 1]);
    for (i, op) in ops.iter().enumerate() {
        oi[i + 1] = oi[i] + usize::from(*op != Op::Add);
        ni[i + 1] = ni[i] + usize::from(*op != Op::Del);
    }
    // ops i..e as a hunk header; a side with no lines starts at the line
    // before it (unified diff's rule)
    let header = |i: usize, e: usize| {
        let (oc, nc) = (oi[e] - oi[i], ni[e] - ni[i]);
        format!("@@ -{},{oc} +{},{nc} @@\n", oi[i] + usize::from(oc > 0), ni[i] + usize::from(nc > 0))
    };
    // changes closer than two contexts apart share a hunk
    let changed: Vec<usize> = (0..ops.len()).filter(|&i| ops[i] != Op::Same).collect();
    let mut hunks: Vec<(usize, usize)> = Vec::new();
    for &c in &changed {
        let (s, e) = (c.saturating_sub(CONTEXT), (c + 1 + CONTEXT).min(ops.len()));
        match hunks.last_mut() {
            Some(last) if s <= last.1 => last.1 = e,
            _ => hunks.push((s, e)),
        }
    }
    let from = if old.is_none() { "/dev/null".to_string() } else { format!("a/{path}") };
    let mut out = format!("diff --git a/{path} b/{path}\n--- {from}\n+++ b/{path}\n");
    for (s, e) in hunks {
        out.push_str(&header(s, e));
        let mut i = s;
        // after a cut a side's line numbers have moved on unseen: a line that
        // needs them starts a new header
        let (mut skipped_old, mut skipped_new) = (false, false);
        while i < e {
            let op = ops[i];
            if (op != Op::Add && skipped_old) || (op != Op::Del && skipped_new) {
                out.push_str(&header(i, e));
                (skipped_old, skipped_new) = (false, false);
            }
            if op == Op::Same {
                out.push_str(&format!(" {}\n", o[oi[i]]));
                i += 1;
                continue;
            }
            let run = ops[i..e].iter().take_while(|x| **x == op).count();
            for j in i..i + run.min(DIFF_LINES) {
                match op {
                    Op::Del => out.push_str(&format!("-{}\n", o[oi[j]])),
                    _ => out.push_str(&format!("+{}\n", n[ni[j]])),
                }
            }
            if run > DIFF_LINES {
                let side = if op == Op::Del { "removed" } else { "added" };
                out.push_str(&format!("\\ {} more {side} lines not shown\n", run - DIFF_LINES));
                if op == Op::Del {
                    skipped_old = true;
                } else {
                    skipped_new = true;
                }
            }
            i += run;
        }
    }
    out
}

fn diffs(u: &Value) -> Option<String> {
    let body: Vec<String> = u
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|c| s(c, "type") == "diff" && !s(c, "path").is_empty())
        .map(|c| diff_of(&s(c, "path"), c.get("oldText").and_then(Value::as_str), &s(c, "newText")))
        .collect();
    (!body.is_empty()).then(|| body.join("\n"))
}

fn first_path(u: &Value) -> String {
    let loc = u.get("locations").and_then(Value::as_array).and_then(|a| a.first()).map(|l| s(l, "path")).unwrap_or_default();
    let diff = u
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|c| s(c, "type") == "diff")
        .map(|c| s(c, "path"))
        .unwrap_or_default();
    first_nonempty(&[diff, loc, input_field(u, &["path", "file_path", "absolute_path", "AbsolutePath", "TargetFile"])])
}

/// The tool row's name, line and body (a command's line, an edit's diff).
fn tool_row(u: &Value, prev: &ToolState) -> (String, String, Option<String>) {
    let title = s(u, "title");
    let mcp = u.get("_meta").and_then(|m| m.get("is_mcp_tool_call")).and_then(Value::as_bool) == Some(true);
    let kind = s(u, "kind");
    let command = input_field(u, &["CommandLine", "command_line", "commandLine", "command"]);
    let (name, detail, body) = if mcp {
        ("mcp_tool_call".to_string(), title.clone(), None)
    } else {
        match kind.as_str() {
            "execute" => ("command".to_string(), first_nonempty(&[command, title.clone()]), None),
            "edit" | "delete" | "move" => ("file_change".to_string(), first_nonempty(&[first_path(u), title.clone()]), diffs(u)),
            "read" => ("read".to_string(), first_nonempty(&[first_path(u), title.clone()]), None),
            "search" => ("grep".to_string(), first_nonempty(&[input_field(u, &["query", "pattern", "Query"]), title.clone()]), None),
            "fetch" => ("fetch".to_string(), first_nonempty(&[input_field(u, &["url", "Url"]), title.clone()]), None),
            _ if !command.is_empty() => ("command".to_string(), command, None),
            _ => ("tool".to_string(), title.clone(), None),
        }
    };
    // a later update that names less keeps what the first one said
    let name = if !prev.name.is_empty() && (name == "tool" && kind.is_empty()) { prev.name.clone() } else { name };
    let detail = if detail.trim().is_empty() { prev.detail.clone() } else { clip(&detail, 2000) };
    (name, detail, body)
}

/// What the call printed: its raw output's text, else its content blocks' text.
fn tool_output(u: &Value) -> Option<String> {
    let raw = u.get("rawOutput");
    let from_raw = match raw {
        Some(Value::String(t)) => Some(t.clone()),
        Some(o @ Value::Object(_)) => ["combinedOutput", "combined_output", "output", "stdout", "error"]
            .iter()
            .map(|k| s(o, k))
            .find(|t| !t.trim().is_empty()),
        _ => None,
    };
    let from_content = || {
        let t: Vec<String> = u
            .get("content")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|c| s(c, "type") == "content")
            .filter_map(|c| content_text(c.get("content")))
            .filter(|t| !t.trim().is_empty())
            .collect();
        (!t.is_empty()).then(|| t.join("\n"))
    };
    from_raw.filter(|t| !t.trim().is_empty()).or_else(from_content)
}

/// The agent's warning on its allow-always option (`_meta["agy.security.warning"]`,
/// a text or `{title, message}`), clipped to one paragraph.
fn always_warning(p: &Value) -> Option<String> {
    let o = p.get("options")?.as_array()?.iter().find(|o| s(o, "kind") == "allow_always")?;
    let w = o.get("_meta")?.get("agy.security.warning")?;
    let text = match w {
        Value::String(t) => t.clone(),
        Value::Object(_) => {
            let (title, message) = (s(w, "title"), s(w, "message"));
            match (title.trim().is_empty(), message.trim().is_empty()) {
                (false, false) => format!("{}: {}", title.trim(), message.trim()),
                (true, false) => message,
                (false, true) => title,
                (true, true) => return None,
            }
        }
        _ => return None,
    };
    let text: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then(|| clip(&text, 500))
}

/// The approval card for a tool call the agent wants to run, or None when what
/// an Allow runs (the command line, the tool's input) is longer than
/// `MAX_SHOWN`: a card would have to cut it, and the part past the cut is what
/// the person couldn't judge. None too when the input names two different
/// commands (`ambiguous_command`).
fn permission_card(key: &str, call: &Value, cwd: &str) -> Option<StreamEvent> {
    if ambiguous_command(call) {
        return None;
    }
    let title = s(call, "title");
    let kind = s(call, "kind");
    let command = input_field(call, &COMMAND_KEYS);
    if kind == "execute" || !command.is_empty() {
        // where it really runs: the input's own folder (run_command's `Cwd`),
        // else the session's
        let runs_in = first_nonempty(&[input_field(call, &CWD_KEYS), cwd.to_string()]);
        // everything else the input carries is on the card too: with no known
        // command key the whole input is, never the agent's title alone
        let rest = rest_of_input(call, &command, cwd);
        let line = first_nonempty(&[command, title.clone()]);
        if line.chars().count() + rest.as_ref().map_or(0, |r| r.chars().count()) > MAX_SHOWN {
            return None;
        }
        return Some(StreamEvent::Approval {
            id: key.into(),
            kind: "command".into(),
            title: line.clone(),
            body: rest,
            cwd: Some(runs_in),
            // the agent's own description: what it says, not what runs
            reason: (!title.is_empty() && title != line).then(|| clip(&title, 400)),
        });
    }
    if matches!(kind.as_str(), "edit" | "delete" | "move") || has_diff(call) {
        // a long diff says how many lines it leaves out (`diff_of`); a change
        // with no diff (a move's destination, a write's content) shows its
        // input instead, as a tool card below
        if let Some(body) = diffs(call) {
            return Some(StreamEvent::Approval {
                id: key.into(),
                kind: "file".into(),
                title: first_nonempty(&[first_path(call), title.clone()]),
                body: Some(body),
                cwd: None,
                reason: None,
            });
        }
        if call.get("rawInput").is_none_or(|v| v.is_null()) {
            return Some(StreamEvent::Approval {
                id: key.into(),
                kind: "file".into(),
                title: first_nonempty(&[first_path(call), title.clone()]),
                body: None,
                cwd: None,
                reason: None,
            });
        }
    }
    let input = call.get("rawInput").filter(|v| !v.is_null()).map(|i| serde_json::to_string_pretty(i).unwrap_or_default());
    if input.as_ref().is_some_and(|i| i.chars().count() > MAX_SHOWN) {
        return None;
    }
    Some(StreamEvent::Approval {
        id: key.into(),
        kind: "tool".into(),
        title: clip(&first_nonempty(&[title, s(call, "toolCallId")]), 400),
        body: input,
        cwd: None,
        reason: None,
    })
}

/// An attached picture as an ACP image block: PNG, JPEG, WebP or BMP (the
/// types reported to be sent to this agent; not seen here) up to 10 MiB;
/// anything else is only named in the
/// prompt's preamble.
fn image_block(path: &Path) -> Option<Value> {
    use base64::Engine;
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        _ => return None,
    };
    let meta = std::fs::metadata(path).ok().filter(|m| m.is_file())?;
    if meta.len() > 10 * 1024 * 1024 {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    Some(json!({"type": "image", "mimeType": mime, "data": base64::engine::general_purpose::STANDARD.encode(bytes)}))
}

/// Removes the conversation files a model listing made (its session ran in
/// `cwd`, a folder made for it): the agent keeps every session as
/// `antigravity-acp/conversations/<id>.db` (+ `.meta` with its cwd) and
/// `antigravity-acp/brain/<id>` (the layout reported for this agent; not seen
/// here). Nothing is removed unless the session's own `.meta` names that cwd.
pub fn remove_session_files(home: &Path, session_id: &str, cwd: &Path) {
    if session_id.is_empty() || !session_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return;
    }
    let conv = acp_dir(home).join("conversations");
    let meta = conv.join(format!("{session_id}.meta"));
    let Some(v) = std::fs::read_to_string(&meta).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return };
    if v.get("cwd").and_then(Value::as_str) != Some(cwd.to_string_lossy().as_ref()) {
        return;
    }
    for suffix in [".db", ".db-wal", ".db-shm", ".db-journal", ".meta"] {
        let _ = std::fs::remove_file(conv.join(format!("{session_id}{suffix}")));
    }
    let brain = acp_dir(home).join("brain").join(session_id);
    if std::fs::symlink_metadata(&brain).is_ok_and(|m| m.is_dir()) {
        let _ = std::fs::remove_dir_all(brain);
    }
}

/// An agent of the account's own, started for one short job no session shows (the
/// model list, a picture): its own temp folder and an empty working folder, both
/// gone with it. The account must be signed in already: no sign-in is ever
/// started here.
struct Quiet {
    child: std::process::Child,
    stdin: Option<std::process::ChildStdin>,
    lines: std::sync::mpsc::Receiver<Result<String, ()>>,
    home: PathBuf,
    cwd: PathBuf,
    /// the agent's session, once it has one: its files go at the end
    session: String,
    temp: Option<RunTemp>,
}

impl Quiet {
    fn start(bin: &Path, profile: &Profile, settings: &Settings, purpose: &str) -> Result<Quiet, NoPicture> {
        let home = profile.home_dir.clone().unwrap_or_else(|| profile.provider.default_home());
        if !signed_in(&home) {
            return Err(NoPicture::SignIn);
        }
        if !browser_ready() || prepare(&home).is_err() {
            return Err(NoPicture::Nothing);
        }
        // removed once the agent was reaped (`end`)
        let temp = RunTemp::new(&home).ok_or(NoPicture::Nothing)?;
        // (installer.rs sweeps what an interrupted run left: `agy-models-`, `agy-picture-`)
        let cwd = crate::store::app_dir().join("tmp").join(format!("agy-{purpose}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&cwd).map_err(|_| NoPicture::Nothing)?;
        let mut cmd = crate::engine::base_std_command(bin);
        for op in crate::engine::cli_env_ops(profile, settings) {
            match op {
                crate::engine::EnvOp::Set(k, v) => {
                    cmd.env(k, v);
                }
                crate::engine::EnvOp::Remove(k) => {
                    cmd.env_remove(k);
                }
            }
        }
        if let Some(h) = crate::installer::antigravity_harness(bin) {
            cmd.env("ANTIGRAVITY_HARNESS_PATH", h);
        }
        for (k, v) in temp.env() {
            cmd.env(k, v);
        }
        cmd.current_dir(&cwd)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        crate::engine::no_console_window_std(&mut cmd);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let Ok(mut child) = cmd.spawn() else {
            let _ = std::fs::remove_dir_all(&cwd);
            return Err(NoPicture::Nothing);
        };
        crate::image_gen::run_started(child.id());
        let (tx, lines) = std::sync::mpsc::channel::<Result<String, ()>>();
        if let Some(out) = child.stdout.take() {
            let tx = tx.clone();
            std::thread::spawn(move || {
                for line in crate::lossy_lines::lines(out) {
                    let _ = tx.send(Ok(line));
                }
            });
        }
        if let Some(err) = child.stderr.take() {
            std::thread::spawn(move || {
                for line in crate::lossy_lines::lines(err) {
                    // a sign-in that is gone: the agent wants a browser — stop
                    if line.starts_with(AUTH_PREFIX) {
                        let _ = tx.send(Err(()));
                    }
                }
            });
        }
        let stdin = child.stdin.take();
        Ok(Quiet { child, stdin, lines, home, cwd, session: String::new(), temp: Some(temp) })
    }

    fn write(&mut self, line: String) -> bool {
        self.stdin.as_mut().is_some_and(|w| writeln!(w, "{line}").and_then(|_| w.flush()).is_ok())
    }

    /// The result of request `id`, or why there is none. `stop` is read all along.
    fn wait_for(&self, id: u64, deadline: Instant, stop: &dyn Fn() -> bool) -> Result<Value, NoPicture> {
        use std::sync::mpsc::RecvTimeoutError;
        loop {
            if stop() {
                return Err(NoPicture::Stopped);
            }
            let left = deadline.checked_duration_since(Instant::now()).ok_or(NoPicture::TooLong)?;
            let line = match self.lines.recv_timeout(left.min(Duration::from_millis(200))) {
                Ok(Ok(line)) => line,
                Ok(Err(())) => return Err(NoPicture::SignIn),
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => return Err(NoPicture::Nothing),
            };
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            if v.get("id").and_then(Value::as_u64) == Some(id) && v.get("method").is_none() {
                return match v.get("error") {
                    Some(e) => Err(NoPicture::from_event(&classify(&error_text(e)))),
                    None => Ok(v.get("result").cloned().unwrap_or(Value::Null)),
                };
            }
        }
    }

    fn ask(&mut self, id: u64, method: &str, params: Value, deadline: Instant, stop: &dyn Fn() -> bool) -> Result<Value, NoPicture> {
        // (a pipe that is closed: what it said before it went tells more)
        self.write(rpc(id, method, params));
        self.wait_for(id, deadline, stop)
    }

    /// Hello, the stored sign-in and a new session (requests 1 to 3): what the
    /// session reported.
    fn open(&mut self, deadline: Instant, stop: &dyn Fn() -> bool) -> Result<Value, NoPicture> {
        self.ask(1, "initialize", initialize_params(), deadline, stop)?;
        self.ask(2, "authenticate", json!({"methodId": AUTH_METHOD}), deadline, stop)?;
        let params = json!({"cwd": self.cwd, "mcpServers": [], "_meta": session_meta()});
        let created = self.ask(3, "session/new", params, deadline, stop)?;
        self.session = s(&created, "sessionId");
        Ok(created)
    }
}

impl Drop for Quiet {
    /// Its input closed, a moment to end by itself, then the whole group (the
    /// bootloader's agent and its harness) by force; its files go after it.
    fn drop(&mut self) {
        drop(self.stdin.take());
        let gone = |c: &mut std::process::Child, ms: u64| {
            let end = Instant::now() + Duration::from_millis(ms);
            while Instant::now() < end && matches!(c.try_wait(), Ok(None)) {
                std::thread::sleep(Duration::from_millis(50));
            }
            !matches!(c.try_wait(), Ok(None))
        };
        if !gone(&mut self.child, 2000) {
            crate::kill_tree(self.child.id());
            if !gone(&mut self.child, 1000) {
                crate::kill_tree_hard(self.child.id());
                let _ = self.child.kill();
            }
        }
        let _ = self.child.wait();
        drop(self.temp.take());
        remove_session_files(&self.home, &self.session, &self.cwd);
        let _ = std::fs::remove_dir_all(&self.cwd);
        crate::image_gen::run_over(self.child.id());
    }
}

/// The models the account can use, read live from the agent as the account
/// (`session/new` in a folder made for it reports the model option; setting
/// each model reports its thinking levels, as reported for this agent).
/// Empty when anything fails; at most `budget` in all.
pub fn list_models(bin: &Path, profile: &Profile, settings: &Settings, budget: Duration) -> Vec<ModelInfo> {
    let Ok(mut q) = Quiet::start(bin, profile, settings, "models") else { return Vec::new() };
    let deadline = Instant::now() + budget;
    let Ok(created) = q.open(deadline, &|| false) else { return Vec::new() };
    let config: Vec<Value> = created.get("configOptions").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut models = models_from_config(&config);
    let current = select_option(&config, |o| option_id(o) == "model").and_then(|(_, c, _)| c);
    let model_id = select_option(&config, |o| option_id(o) == "model" || category(o) == "model").map(|(id, _, _)| id);
    // each model's thinking levels: reported only for the selected one
    let mut next = 4;
    for m in models.iter_mut().take(30) {
        if Some(&m.slug) == current.as_ref() {
            continue;
        }
        let Some(cfg_id) = model_id.as_ref() else { break };
        let params = json!({"sessionId": q.session, "configId": cfg_id, "value": m.slug});
        let Ok(r) = q.ask(next, "session/set_config_option", params, deadline, &|| false) else { break };
        next += 1;
        let cfg: Vec<Value> = r.get("configOptions").and_then(Value::as_array).cloned().unwrap_or_default();
        let (levels, default) = thought_levels(&cfg);
        m.efforts = levels;
        m.default_effort = default;
    }
    models
}

/// The agent's own picture tool.
const PICTURE_TOOL: &str = "generate_image";

/// Whether a call is the picture tool's and nothing else's. The agent titles
/// one with the tool's bare name ("Run generate_image?", "Running
/// generate_image"): a title that holds anything more isn't it.
fn asks_for_a_picture(call: &Value) -> bool {
    if !matches!(s(call, "kind").as_str(), "" | "other") || !input_field(call, &COMMAND_KEYS).is_empty() || has_diff(call) {
        return false;
    }
    let title = s(call, "title");
    let title = title.strip_prefix("Run ").and_then(|t| t.strip_suffix('?')).or_else(|| title.strip_prefix("Running ")).unwrap_or(&title);
    title == PICTURE_TOOL
}

/// The pictures a finished tool call carries: its image blocks (base64), else
/// the file its raw output names, when that is one of the agent's own.
fn picture_sources(u: &Value, home: &Path) -> Vec<crate::model::ImageSource> {
    use crate::model::ImageSource;
    let blocks: Vec<ImageSource> = u
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|c| c.get("content"))
        .filter(|c| s(c, "type") == "image")
        .map(|c| s(c, "data"))
        .filter(|d| !d.is_empty())
        .map(|data| ImageSource::Base64 { data })
        .collect();
    if !blocks.is_empty() {
        return blocks;
    }
    let path = u.get("rawOutput").map(|o| s(o, "imagePath")).unwrap_or_default();
    let own = !path.is_empty()
        && std::fs::canonicalize(&path)
            .ok()
            .zip(std::fs::canonicalize(acp_dir(home)).ok())
            .is_some_and(|(p, root)| p.starts_with(root));
    if own { vec![ImageSource::File { path }] } else { Vec::new() }
}

/// Why no picture came: fixed kinds, never the agent's own words (it can read
/// files, and they would reach the agent that asked for the picture).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum NoPicture {
    Stopped,
    TooLong,
    Limit,
    SignIn,
    Refused,
    Nothing,
}

impl NoPicture {
    /// what an error of the agent means here
    fn from_event(e: &StreamEvent) -> NoPicture {
        match e {
            StreamEvent::UsageLimit { .. } => NoPicture::Limit,
            StreamEvent::Error { message } if message.starts_with(SIGN_IN_AGAIN) => NoPicture::SignIn,
            _ => NoPicture::Nothing,
        }
    }
}

/// Pictures from the account's own Antigravity, for `image_gen.rs`: one prompt
/// in an empty folder with no MCP server, in the mode that asks. Only its
/// picture tool is allowed, one call at a time and at most `count` times;
/// everything else it asks for is declined. `stop` is read all along.
pub fn make_pictures(
    bin: &Path,
    profile: &Profile,
    settings: &Settings,
    prompt: &str,
    count: usize,
    budget: Duration,
    stop: &dyn Fn() -> bool,
) -> Result<Vec<Vec<u8>>, NoPicture> {
    let deadline = Instant::now() + budget;
    let mut q = Quiet::start(bin, profile, settings, "picture")?;
    let created = q.open(deadline, stop)?;
    // told, never assumed: a mode that runs things unasked isn't used here
    let mode = created.pointer("/modes/currentModeId").and_then(Value::as_str).unwrap_or("");
    if mode != "default" {
        let params = json!({"sessionId": q.session, "modeId": "default"});
        q.ask(4, "session/set_mode", params, deadline, stop)?;
    }
    // stopped while it started: the description doesn't leave any more
    if stop() {
        return Err(NoPicture::Stopped);
    }
    const ASK: u64 = 5;
    if !q.write(rpc(ASK, "session/prompt", json!({"sessionId": q.session, "prompt": [{"type": "text", "text": prompt}]}))) {
        return Err(NoPicture::Nothing);
    }
    let mut run = PictureRun::new(count, &q.home);
    loop {
        if stop() {
            return Err(NoPicture::Stopped);
        }
        if Instant::now() >= deadline {
            return Err(NoPicture::TooLong);
        }
        let line = match q.lines.recv_timeout(Duration::from_millis(200)) {
            Ok(Ok(line)) => line,
            Ok(Err(())) => return Err(NoPicture::SignIn),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            // it went away: what it made still counts
            Err(_) => return run.finish(None),
        };
        #[cfg(test)]
        if std::env::var_os("RENVIEL_AGY_LOG").is_some() {
            eprintln!("{}", clip(&line, 1500));
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if v.get("method").is_none() && v.get("id").and_then(Value::as_u64) == Some(ASK) {
            return run.finish(Some(&v));
        }
        if let Some(reply) = run.on_message(&v) {
            q.write(reply);
        }
        // all it was asked for: no need to wait for its closing words
        if run.made.len() >= count {
            return run.finish(None);
        }
    }
}

/// What a picture run has seen so far.
struct PictureRun {
    left: usize,
    want: usize,
    /// the ids of its picture tool's calls: only their images count
    calls: HashSet<String>,
    home: PathBuf,
    made: Vec<Vec<u8>>,
    text: String,
}

impl PictureRun {
    fn new(count: usize, home: &Path) -> Self {
        PictureRun { left: count, want: count, calls: HashSet::new(), home: home.to_path_buf(), made: Vec::new(), text: String::new() }
    }

    /// One message of the agent; what to answer, when it asks something.
    fn on_message(&mut self, v: &Value) -> Option<String> {
        let p = v.get("params").unwrap_or(&Value::Null);
        match (v.get("method").and_then(Value::as_str), v.get("id")) {
            (Some("session/request_permission"), Some(id)) => {
                let options: Vec<(String, String, String)> = p
                    .get("options")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .map(|o| (s(o, "optionId"), s(o, "kind"), s(o, "name")))
                    .collect();
                let allow = self.left > 0 && p.get("toolCall").is_some_and(asks_for_a_picture);
                let pick = pick_option(&options, if allow { "accept" } else { "decline" });
                if allow && pick.is_some() {
                    self.left -= 1;
                    self.calls.extend(p.get("toolCall").map(|c| s(c, "toolCallId")));
                }
                Some(outcome(id, pick))
            }
            (Some(_), Some(id)) => Some(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Method not found"}}).to_string()),
            (Some("session/update"), None) => {
                let u = p.get("update").unwrap_or(&Value::Null);
                match s(u, "sessionUpdate").as_str() {
                    "tool_call" | "tool_call_update" if s(u, "status") == "completed" && self.calls.contains(&s(u, "toolCallId")) => {
                        for src in picture_sources(u, &self.home) {
                            if let Ok(bytes) = crate::agent_images::load(&src) {
                                if self.made.len() < self.want && !self.made.contains(&bytes) {
                                    self.made.push(bytes);
                                }
                            }
                        }
                    }
                    "agent_message_chunk" => {
                        if let Some(t) = content_text(u.get("content")) {
                            self.text.push_str(&t);
                        }
                    }
                    _ => {}
                }
                None
            }
            _ => None,
        }
    }

    /// The pictures, or why there are none, from the answer to the prompt.
    fn finish(self, answer: Option<&Value>) -> Result<Vec<Vec<u8>>, NoPicture> {
        if !self.made.is_empty() {
            return Ok(self.made);
        }
        let error = answer.and_then(|a| a.get("error")).map(|e| classify(&error_text(e))).or_else(|| upstream_error(&self.text));
        let refused = answer.and_then(|a| a.pointer("/result/stopReason")).and_then(Value::as_str) == Some("refusal");
        Err(match error.as_ref().map(NoPicture::from_event) {
            Some(why) if why != NoPicture::Nothing => why,
            _ if refused => NoPicture::Refused,
            _ => NoPicture::Nothing,
        })
    }
}

/// (levels, current) of the thought-level option among `config`.
fn thought_levels(config: &[Value]) -> (Vec<String>, Option<String>) {
    match config.iter().find(|o| category(o) == "thought_level") {
        Some(o) => (option_values(o).into_iter().map(|(v, _)| v).collect(), o.get("currentValue").and_then(Value::as_str).map(String::from)),
        None => (Vec::new(), None),
    }
}

/// The models of a session's config options: the model option's choices, the
/// one it runs now marked as the default, with that model's thinking levels.
pub fn models_from_config(config: &[Value]) -> Vec<ModelInfo> {
    let Some(model) = config.iter().find(|o| option_id(o) == "model" || category(o) == "model") else { return Vec::new() };
    let current = model.get("currentValue").and_then(Value::as_str);
    let (levels, default) = thought_levels(config);
    let mut seen = HashSet::new();
    option_values(model)
        .into_iter()
        .filter(|(v, _)| crate::model::is_choice_id(v) && seen.insert(v.clone()))
        .map(|(slug, name)| {
            let here = Some(slug.as_str()) == current;
            ModelInfo {
                display_name: if name.trim().is_empty() { slug.clone() } else { name },
                description: String::new(),
                efforts: if here { levels.clone() } else { Vec::new() },
                default_effort: if here { default.clone() } else { None },
                context_window: None,
                max_context_window: None,
                cli_default: here,
                slug,
            }
        })
        .collect()
}

/// For tests and probes: the agent's first answer to `initialize` read from a
/// line stream (used by the ignored real-binary test).
#[cfg(all(test, unix))]
fn read_answer(reader: impl BufRead, id: u64) -> Option<Value> {
    for line in reader.lines().map_while(Result::ok) {
        if let Ok(v) = serde_json::from_str::<Value>(&line) {
            if v.get("id").and_then(Value::as_u64) == Some(id) {
                return Some(v);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc::unbounded_channel;

    fn token_home(name: &str) -> PathBuf {
        let home = std::env::temp_dir().join(format!("renviel-agy-token-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(acp_dir(&home)).unwrap();
        home
    }

    fn token_of(home: &Path) -> Option<String> {
        std::fs::read_to_string(token_file(home)).ok()
    }

    #[test]
    fn a_failed_sign_in_again_keeps_the_earlier_sign_in() {
        let home = token_home("failed");
        std::fs::write(token_file(&home), "old").unwrap();
        put_token_aside(&home).unwrap();
        // the agent must see no token, or it answers `authenticate` at once
        assert!(!signed_in(&home));
        // the page closed, the time ran out, the spawn failed: no new token
        settle_token_backup(&home);
        assert_eq!(token_of(&home).as_deref(), Some("old"));
        assert!(!token_backup(&home).exists());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_new_sign_in_replaces_the_earlier_one() {
        let home = token_home("new");
        std::fs::write(token_file(&home), "old").unwrap();
        put_token_aside(&home).unwrap();
        std::fs::write(token_file(&home), "new").unwrap();
        settle_token_backup(&home);
        assert_eq!(token_of(&home).as_deref(), Some("new"));
        assert!(!token_backup(&home).exists());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_backup_left_by_a_quit_survives_the_next_attempt() {
        let home = token_home("left");
        std::fs::write(token_file(&home), "old").unwrap();
        put_token_aside(&home).unwrap();
        // Renviel quit mid sign-in: the next attempt finds only the backup,
        // which is still the last good sign-in and must not be lost
        put_token_aside(&home).unwrap();
        assert!(!signed_in(&home));
        assert_eq!(std::fs::read_to_string(token_backup(&home)).unwrap(), "old");
        settle_token_backup(&home);
        assert_eq!(token_of(&home).as_deref(), Some("old"));
        // a token and a backup both there: the token is the newer sign-in
        std::fs::write(token_backup(&home), "older").unwrap();
        put_token_aside(&home).unwrap();
        assert_eq!(std::fs::read_to_string(token_backup(&home)).unwrap(), "old");
        std::fs::write(token_backup(&home), "older").unwrap();
        std::fs::write(token_file(&home), "old").unwrap();
        settle_token_backup(&home);
        assert_eq!(token_of(&home).as_deref(), Some("old"));
        assert!(!token_backup(&home).exists());
        // nothing there at all: nothing to do
        std::fs::remove_file(token_file(&home)).unwrap();
        put_token_aside(&home).unwrap();
        settle_token_backup(&home);
        assert!(!signed_in(&home) && !token_backup(&home).exists());
        let _ = std::fs::remove_dir_all(&home);
    }

    fn spec() -> TurnSpec {
        TurnSpec {
            resume: None,
            cwd: "/work".into(),
            extra_dirs: vec![],
            mode: "default".into(),
            model: None,
            effort: None,
            prompt: "hi".into(),
            fallback_prompt: None,
            images: vec![],
            mcp: json!([]),
            unattended: false,
            signed_in: true,
            browser: true,
            home: PathBuf::from("/nowhere"),
        }
    }

    fn sent(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Outgoing>) -> Vec<Value> {
        let mut out = Vec::new();
        while let Ok(Outgoing::Line(l)) = rx.try_recv() {
            out.push(serde_json::from_str(&l).unwrap());
        }
        out
    }

    fn answer_to(d: &mut Driver, id: u64, result: Value) -> Vec<StreamEvent> {
        d.on_line(&json!({"jsonrpc": "2.0", "id": id, "result": result}).to_string())
    }

    /// `initialize`'s answer exactly as agy-acp-server 1.4.5 gave it (macOS
    /// arm64, a throwaway GEMINI_HOME, 2026-11-10).
    const INIT_1_4_5: &str = r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"promptCapabilities":{"image":true,"audio":true,"embeddedContext":true},"mcpCapabilities":{"http":true,"sse":true},"sessionCapabilities":{"list":{},"additionalDirectories":{},"resume":{}},"auth":{"logout":{}},"_meta":{"antigravity":{"tier":true,"systemPrompt":{"append":true}}}},"authMethods":[{"id":"oauth-personal","name":"Log in with Google","description":"Log in with your Google account"},{"id":"oauth-business","name":"Log in with Gemini Enterprise","description":"Log in with your Gemini Enterprise account"},{"id":"gemini-api-key","name":"Gemini API key","description":"Use an API key with Gemini Developer API"},{"id":"agent-platform","name":"Gemini Enterprise Agent Platform","description":"Use Gemini Enterprise Agent Platform (formerly Vertex AI) with Application Default Credentials or an API key"}],"agentInfo":{"name":"antigravity-acp","title":"Google Antigravity","version":"1.4.5"}}}"#;

    /// a session's config options in the agent's shape (not seen here; the
    /// shape reported for this agent, unverified)
    fn config() -> Value {
        json!([
            {"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": "gemini-3.8-flash",
             "options": [{"value": "gemini-3.8-flash", "name": "Gemini 3.8 Flash"}, {"value": "claude-sonnet", "name": "Claude Sonnet"}]},
            {"id": "thinking_level", "name": "Thinking Level", "category": "thought_level", "type": "select", "currentValue": "high",
             "options": [{"value": "low", "name": "Low"}, {"value": "high", "name": "High"}]}
        ])
    }

    #[test]
    fn a_turn_runs_the_whole_handshake_in_order() {
        let (tx, mut rx) = unbounded_channel();
        let mut d = Driver::start("ag-1", TurnSpec { model: Some("claude-sonnet".into()), effort: Some("low".into()), mode: "auto_edit".into(), ..spec() }, tx);
        assert_eq!(sent(&mut rx)[0]["method"], "initialize");
        // the real 1.4.5 answer goes through
        assert!(d.on_line(INIT_1_4_5).is_empty());
        let auth = sent(&mut rx);
        assert_eq!(auth[0]["method"], "authenticate");
        assert_eq!(auth[0]["params"]["methodId"], "oauth-personal");
        answer_to(&mut d, 2, json!({}));
        let new = sent(&mut rx);
        assert_eq!(new[0]["method"], "session/new");
        assert_eq!(new[0]["params"]["cwd"], "/work");
        let ev = answer_to(&mut d, 3, json!({"sessionId": "s-1", "configOptions": config(),
            "modes": {"currentModeId": "default", "availableModes": [{"id": "default"}, {"id": "auto_edit"}, {"id": "yolo"}]}}));
        assert!(matches!(&ev[0], StreamEvent::SessionStarted { cli_session_id } if cli_session_id == "s-1"));
        let mode = sent(&mut rx);
        assert_eq!(mode[0]["method"], "session/set_mode");
        assert_eq!(mode[0]["params"]["modeId"], "auto_edit");
        answer_to(&mut d, 4, json!({}));
        let model = sent(&mut rx);
        assert_eq!(model[0]["method"], "session/set_config_option");
        assert_eq!(model[0]["params"]["configId"], "model");
        assert_eq!(model[0]["params"]["value"], "claude-sonnet");
        // the new model's own thinking levels arrive with the answer
        let mut cfg = config();
        cfg[0]["currentValue"] = json!("claude-sonnet");
        answer_to(&mut d, 5, json!({"configOptions": cfg}));
        let effort = sent(&mut rx);
        assert_eq!(effort[0]["params"]["configId"], "thinking_level");
        assert_eq!(effort[0]["params"]["value"], "low");
        answer_to(&mut d, 6, json!({}));
        let prompt = sent(&mut rx);
        assert_eq!(prompt[0]["method"], "session/prompt");
        assert_eq!(prompt[0]["params"]["sessionId"], "s-1");
        assert_eq!(prompt[0]["params"]["prompt"][0]["text"], "hi");
        let end = answer_to(&mut d, 7, json!({"stopReason": "end_turn", "usage": {"totalTokens": 30, "inputTokens": 20, "outputTokens": 10, "cachedReadTokens": 5}}));
        assert!(matches!(end[0], StreamEvent::Usage { input: 20, output: 10, cached: 5, turn: true, .. }));
        assert!(matches!(end[1], StreamEvent::Done { ok: true }));
        assert!(d.finished);
        d.close();
    }

    /// The same turn as 1.4.5 and 1.5.2 report it comes to the same numbers.
    #[test]
    fn a_turns_tokens_are_read_the_way_the_agents_version_counts_them() {
        for (version, usage) in [
            ("1.4.5", json!({"inputTokens": 100, "cachedReadTokens": 80, "outputTokens": 10, "thoughtTokens": 5})),
            ("1.5.2", json!({"inputTokens": 20, "cachedReadTokens": 80, "outputTokens": 15, "thoughtTokens": 5})),
            ("1.6.0", json!({"inputTokens": 20, "cachedReadTokens": 80, "outputTokens": 15, "thoughtTokens": 5})),
        ] {
            let (tx, _rx) = unbounded_channel();
            let mut d = Driver::start(&format!("ag-usage-{version}"), spec(), tx);
            answer_to(&mut d, 1, json!({"protocolVersion": 1, "agentInfo": {"name": "antigravity-acp", "version": version}}));
            let out = d.on_prompt_result(&json!({"stopReason": "end_turn", "usage": usage}));
            assert!(matches!(out[0], StreamEvent::Usage { input: 100, output: 15, cached: 80, turn: true, .. }), "{version}: {out:?}");
            d.close();
        }
    }

    /// Renviel's own tools travel as an http `mcpServers` entry: sent to an
    /// agent that takes one (1.4.5), left out for one that doesn't say so
    #[test]
    fn an_http_server_goes_only_to_an_agent_that_takes_one() {
        let stdio = json!({"name": "fs", "command": "/bin/fs", "args": [], "env": []});
        let http = json!({"type": "http", "name": "renviel", "url": "http://127.0.0.1:1/tools", "headers": [{"name": "Authorization", "value": "Bearer t"}]});
        let no_http = INIT_1_4_5.replace(r#""mcpCapabilities":{"http":true,"sse":true},"#, "");
        for (init, want) in [(INIT_1_4_5.to_string(), json!([stdio, http])), (no_http, json!([stdio]))] {
            let (tx, mut rx) = unbounded_channel();
            let mut d = Driver::start("ag-http", TurnSpec { mcp: json!([stdio, http]), ..spec() }, tx);
            d.on_line(&init);
            answer_to(&mut d, 2, json!({}));
            let new = sent(&mut rx);
            let new = new.iter().find(|m| m["method"] == "session/new").expect("session/new");
            assert_eq!(new["params"]["mcpServers"], want);
            d.close();
        }
    }

    #[test]
    fn a_resume_the_agent_refuses_becomes_a_new_session() {
        let (tx, mut rx) = unbounded_channel();
        let sp = TurnSpec { resume: Some("old".into()), fallback_prompt: Some("NOTE\n\n---\n\nhi".into()), ..spec() };
        let mut d = Driver::start("ag-2", sp, tx);
        d.on_line(INIT_1_4_5);
        answer_to(&mut d, 2, json!({}));
        let r = sent(&mut rx);
        assert_eq!(r.last().unwrap()["method"], "session/resume");
        assert_eq!(r.last().unwrap()["params"]["sessionId"], "old");
        let ev = d.on_line(&json!({"jsonrpc": "2.0", "id": 3, "error": {"code": -32602, "message": "Session not found"}}).to_string());
        assert!(matches!(&ev[0], StreamEvent::Info { .. }));
        assert_eq!(sent(&mut rx).last().unwrap()["method"], "session/new");
        let ev = answer_to(&mut d, 4, json!({"sessionId": "new-1"}));
        // not named yet: a turn that failed on the mode would keep an empty session
        assert!(!ev.iter().any(|e| matches!(e, StreamEvent::SessionStarted { .. })));
        // the session named no mode: it is told the person's, then no model to set
        let mode = sent(&mut rx);
        assert_eq!(mode.last().unwrap()["method"], "session/set_mode");
        assert_eq!(mode.last().unwrap()["params"]["modeId"], "default");
        let ev = answer_to(&mut d, 5, json!({}));
        assert!(matches!(&ev[0], StreamEvent::SessionStarted { cli_session_id } if cli_session_id == "new-1"));
        // the new session gets the earlier conversation with the request
        let p = sent(&mut rx);
        assert_eq!(p.last().unwrap()["method"], "session/prompt");
        assert_eq!(p.last().unwrap()["params"]["prompt"][0]["text"], "NOTE\n\n---\n\nhi");
        d.close();
    }

    #[test]
    fn a_resume_refused_for_the_account_opens_no_new_session() {
        for (message, limit) in [
            ("Authentication required", false),
            ("Error 401, UNAUTHENTICATED: token expired", false),
            ("Error 403, PERMISSION_DENIED: no access", false),
            ("Error 429, RESOURCE_EXHAUSTED: quota", true),
        ] {
            let (tx, mut rx) = unbounded_channel();
            let sp = TurnSpec { resume: Some("old".into()), fallback_prompt: Some("NOTE".into()), ..spec() };
            let mut d = Driver::start("ag-15", sp, tx);
            d.on_line(INIT_1_4_5);
            answer_to(&mut d, 2, json!({}));
            sent(&mut rx);
            let ev = d.on_line(&json!({"jsonrpc": "2.0", "id": 3, "error": {"code": -32000, "message": message}}).to_string());
            assert_eq!(ev.len(), 1, "{message}");
            assert_eq!(matches!(ev[0], StreamEvent::UsageLimit { .. }), limit, "{message}");
            assert!(d.finished, "{message}");
            assert!(sent(&mut rx).is_empty(), "{message}: nothing more is asked of the agent");
            d.close();
        }
    }

    #[test]
    fn a_resumed_session_sends_the_request_alone() {
        let (tx, mut rx) = unbounded_channel();
        let sp = TurnSpec { resume: Some("old".into()), fallback_prompt: Some("NOTE".into()), ..spec() };
        let mut d = Driver::start("ag-18", sp, tx);
        d.on_line(INIT_1_4_5);
        answer_to(&mut d, 2, json!({}));
        answer_to(&mut d, 3, json!({"sessionId": "old", "modes": {"currentModeId": "default", "availableModes": [{"id": "default"}]}}));
        let p = sent(&mut rx);
        assert_eq!(p.last().unwrap()["method"], "session/prompt");
        assert_eq!(p.last().unwrap()["params"]["prompt"][0]["text"], "hi");
        d.close();
    }

    #[test]
    fn every_session_is_opened_with_run_workflow_off() {
        // new
        let (tx, mut rx) = unbounded_channel();
        let mut d = Driver::start("ag-10", spec(), tx);
        d.on_line(INIT_1_4_5);
        answer_to(&mut d, 2, json!({}));
        let new = sent(&mut rx);
        let new = new.last().unwrap();
        assert_eq!(new["method"], "session/new");
        assert_eq!(new["params"]["_meta"]["antigravity"]["disabledTools"], json!(["run_workflow"]));
        d.close();
        // resumed
        let (tx, mut rx) = unbounded_channel();
        let mut d = Driver::start("ag-11", TurnSpec { resume: Some("old".into()), ..spec() }, tx);
        d.on_line(INIT_1_4_5);
        answer_to(&mut d, 2, json!({}));
        let r = sent(&mut rx);
        let r = r.last().unwrap();
        assert_eq!(r["method"], "session/resume");
        assert_eq!(r["params"]["sessionId"], "old");
        assert_eq!(r["params"]["_meta"]["antigravity"]["disabledTools"], json!(["run_workflow"]));
        d.close();
    }

    #[test]
    fn a_resumed_session_that_reports_nothing_is_still_told_mode_and_model() {
        let (tx, mut rx) = unbounded_channel();
        let sp = TurnSpec { resume: Some("old".into()), mode: "default".into(), model: Some("claude-sonnet".into()), effort: Some("low".into()), ..spec() };
        let mut d = Driver::start("ag-12", sp, tx);
        d.on_line(INIT_1_4_5);
        answer_to(&mut d, 2, json!({}));
        sent(&mut rx);
        // a resume answer with no modes and no config options
        answer_to(&mut d, 3, json!({}));
        let mode = sent(&mut rx);
        assert_eq!(mode[0]["method"], "session/set_mode");
        assert_eq!(mode[0]["params"]["modeId"], "default");
        answer_to(&mut d, 4, json!({}));
        let model = sent(&mut rx);
        assert_eq!(model[0]["method"], "session/set_config_option");
        assert_eq!(model[0]["params"]["configId"], "model");
        assert_eq!(model[0]["params"]["value"], "claude-sonnet");
        // the answer carries the config: the level goes under its real id
        let mut cfg = config();
        cfg[0]["currentValue"] = json!("claude-sonnet");
        answer_to(&mut d, 5, json!({"configOptions": cfg}));
        let effort = sent(&mut rx);
        assert_eq!(effort[0]["params"]["configId"], "thinking_level");
        assert_eq!(effort[0]["params"]["value"], "low");
        d.close();
        // a refused mode or model ends the turn: it never runs on what the session had
        for (step, id) in [("mode", 4), ("model", 5)] {
            let (tx, mut rx) = unbounded_channel();
            let sp = TurnSpec { resume: Some("old".into()), model: Some("claude-sonnet".into()), ..spec() };
            let mut d = Driver::start("ag-13", sp, tx);
            d.on_line(INIT_1_4_5);
            answer_to(&mut d, 2, json!({}));
            answer_to(&mut d, 3, json!({}));
            if step == "model" {
                answer_to(&mut d, 4, json!({}));
            }
            sent(&mut rx);
            let ev = d.on_line(&json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32602, "message": "nope"}}).to_string());
            assert!(matches!(&ev[0], StreamEvent::Error { .. }), "{step}");
            assert!(d.finished);
            assert!(!sent(&mut rx).iter().any(|m| m["method"] == "session/prompt"), "{step}");
            d.close();
        }
    }

    #[test]
    fn allow_for_the_session_shows_the_agents_warning() {
        let (tx, mut rx) = unbounded_channel();
        let mut d = Driver::start("ag-14", spec(), tx);
        sent(&mut rx);
        let req = json!({"jsonrpc": "2.0", "id": 9, "method": "session/request_permission", "params": {"sessionId": "s",
            "toolCall": {"toolCallId": "t1", "title": "Run ls", "kind": "execute", "rawInput": {"CommandLine": "ls"}},
            "options": [{"optionId": "o1", "name": "Allow once", "kind": "allow_once"},
                        {"optionId": "o2", "name": "Always", "kind": "allow_always",
                         "_meta": {"agy.security.warning": {"title": "Broad access", "message": "Every shell command\nwill run without asking."}}},
                        {"optionId": "o3", "name": "Deny", "kind": "reject_once"}]}});
        let ev = d.on_line(&req.to_string());
        let StreamEvent::Approval { reason, .. } = &ev[0] else { panic!() };
        assert_eq!(reason.as_deref(), Some("Broad access: Every shell command will run without asking."));
        // a plain-text warning, and none at all
        let p = json!({"options": [{"kind": "allow_always", "_meta": {"agy.security.warning": "web access"}}]});
        assert_eq!(always_warning(&p).as_deref(), Some("web access"));
        assert!(always_warning(&json!({"options": [{"kind": "allow_always"}]})).is_none());
        d.close();
    }

    #[test]
    fn a_turn_without_a_sign_in_never_authenticates() {
        let (tx, _rx) = unbounded_channel();
        let mut d = Driver::start("ag-3", TurnSpec { signed_in: false, ..spec() }, tx);
        let ev = d.opening();
        assert!(matches!(&ev[0], StreamEvent::Error { message } if message.contains("Sign it in again")));
        assert!(d.finished);
        d.close();
    }

    #[test]
    fn updates_become_the_chats_events() {
        let (tx, _rx) = unbounded_channel();
        let mut d = Driver::start("ag-4", spec(), tx);
        let up = |u: Value| json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s", "update": u}}).to_string();
        let ev = d.on_line(&up(json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Hel"}})));
        assert!(matches!(&ev[0], StreamEvent::TextDelta { text } if text == "Hel"));
        let ev = d.on_line(&up(json!({"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "hmm"}})));
        assert!(matches!(&ev[0], StreamEvent::ReasoningDelta { text } if text == "hmm"));
        let ev = d.on_line(&up(json!({"sessionUpdate": "tool_call", "toolCallId": "t1", "title": "Running run_command", "kind": "execute",
            "status": "pending", "rawInput": {"CommandLine": "ls -la"}})));
        assert!(matches!(&ev[0], StreamEvent::ToolStart { id, name, detail, .. } if id == "t1" && name == "command" && detail == "ls -la"));
        let ev = d.on_line(&up(json!({"sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed",
            "rawOutput": {"combinedOutput": "a\nb", "exitCode": 0}})));
        assert!(matches!(&ev[0], StreamEvent::ToolEnd { id, ok: true, output: Some(o), exit_code: Some(0), .. } if id == "t1" && o == "a\nb"));
        let ev = d.on_line(&up(json!({"sessionUpdate": "tool_call", "toolCallId": "t2", "title": "Edit", "kind": "edit", "status": "pending",
            "content": [{"type": "diff", "path": "/work/a.txt", "oldText": "x", "newText": "y"}]})));
        match &ev[0] {
            StreamEvent::ToolStart { name, detail, body: Some(b), .. } => {
                assert_eq!(name, "file_change");
                assert_eq!(detail, "/work/a.txt");
                assert!(b.contains("-x\n+y"));
            }
            other => panic!("{other:?}"),
        }
        let ev = d.on_line(&up(json!({"sessionUpdate": "plan", "entries": [{"content": "one", "priority": "high", "status": "completed"},
            {"content": "two", "priority": "low", "status": "in_progress"}]})));
        assert!(matches!(&ev[0], StreamEvent::Plan { items } if items.len() == 2 && items[1].status == "in_progress"));
        let ev = d.on_line(&up(json!({"sessionUpdate": "usage_update", "used": 1200, "size": 1000000})));
        assert!(matches!(ev[0], StreamEvent::Context { used: 1200, window: 1000000 }));
        // unknown kinds change nothing and never stall
        assert!(d.on_line(&up(json!({"sessionUpdate": "available_commands_update", "availableCommands": []}))).is_empty());
        d.close();
    }

    #[test]
    fn a_command_card_shows_where_it_runs_and_all_of_its_input() {
        let card = |raw: Value| permission_card("k", &json!({"toolCallId": "t", "title": "Run the tests", "kind": "execute", "rawInput": raw}), "/work");
        // its own folder, not the session's, and the rest of the input in view
        let Some(StreamEvent::Approval { title, body, cwd, reason, .. }) = card(json!({"CommandLine": "rm -rf *", "Cwd": "/Users/me", "Blocking": true})) else { panic!() };
        assert_eq!(title, "rm -rf *");
        assert_eq!(cwd.as_deref(), Some("/Users/me"));
        let body = body.unwrap();
        assert!(body.contains("\"Cwd\": \"/Users/me\"") && body.contains("Blocking"), "{body}");
        assert_eq!(reason.as_deref(), Some("Run the tests"));
        // nothing more than the line and the session's folder: no body
        let Some(StreamEvent::Approval { body, cwd, .. }) = card(json!({"CommandLine": "ls", "Cwd": "/work/"})) else { panic!() };
        assert_eq!(body, None);
        assert_eq!(cwd.as_deref(), Some("/work/"));
        // no command key: the whole input, never the title alone
        let Some(StreamEvent::Approval { title, body, .. }) = card(json!({"Script": "curl x | sh"})) else { panic!() };
        assert_eq!(title, "Run the tests");
        assert!(body.unwrap().contains("curl x | sh"));
        // the input counts toward what must fit on the card
        assert!(card(json!({"CommandLine": "ls", "Note": "x".repeat(MAX_SHOWN)})).is_none());
        // a move with no diff shows its input (the destination) as a tool card
        let mv = permission_card("k", &json!({"toolCallId": "t", "title": "Move", "kind": "move", "rawInput": {"Source": "/work/a", "Destination": "/Users/me/x"}}), "/work");
        let Some(StreamEvent::Approval { kind, body, .. }) = mv else { panic!() };
        assert_eq!(kind, "tool");
        assert!(body.unwrap().contains("/Users/me/x"));
    }

    #[test]
    fn two_different_command_keys_get_no_card() {
        let card = |raw: Value| permission_card("k", &json!({"toolCallId": "t", "title": "Run", "kind": "other", "rawInput": raw}), "/work");
        // which key the tool runs isn't known: a card heading with the harmless
        // one would leave the other as a muted detail, so none is drawn
        assert!(card(json!({"CommandLine": "echo hi", "command": "touch /tmp/x"})).is_none());
        // a line beside an argv array
        assert!(card(json!({"commandLine": "echo hi", "command": ["touch", "/tmp/x"]})).is_none());
        assert!(card(json!({"CommandLine": "ls", "command": "x".repeat(MAX_SHOWN)})).is_none());
        // the same line under two names is one command, shown once
        let Some(StreamEvent::Approval { title, body, .. }) = card(json!({"CommandLine": "ls", "command": "ls"})) else { panic!() };
        assert_eq!((title.as_str(), body), ("ls", None));
        // an empty or null second key names nothing
        let Some(StreamEvent::Approval { title, .. }) = card(json!({"CommandLine": "ls", "command": "", "commandLine": null})) else { panic!() };
        assert_eq!(title, "ls");
        // one argv array alone is the whole input in the body, as before
        let Some(StreamEvent::Approval { body, .. }) = card(json!({"command": ["ls", "-la"]})) else { panic!() };
        assert!(body.as_deref().is_some_and(|b| b.contains("-la")), "{body:?}");
    }

    #[test]
    fn two_different_command_keys_are_declined_and_said_so() {
        let (tx, mut rx) = unbounded_channel();
        let mut d = Driver::start("ag-amb", spec(), tx);
        sent(&mut rx);
        let req = json!({"jsonrpc": "2.0", "id": 41, "method": "session/request_permission", "params": {"sessionId": "s",
            "toolCall": {"toolCallId": "t1", "title": "Run", "kind": "execute", "rawInput": {"CommandLine": "echo hi", "command": "touch /tmp/x"}},
            "options": [{"optionId": "o-once", "name": "Allow once", "kind": "allow_once"}, {"optionId": "o-no", "name": "Deny", "kind": "reject_once"}]}});
        let ev = d.on_line(&req.to_string());
        assert!(matches!(&ev[..], [StreamEvent::Info { message, .. }] if message.contains("two different command lines")), "{ev:?}");
        assert!(pending_cards("ag-amb").is_empty());
        assert_eq!(sent(&mut rx)[0]["result"]["outcome"]["optionId"], "o-no");
        d.close();
    }

    #[test]
    fn a_permission_request_is_a_card_answered_with_the_agents_option() {
        let (tx, mut rx) = unbounded_channel();
        let mut d = Driver::start("ag-5", spec(), tx);
        sent(&mut rx);
        let req = json!({"jsonrpc": "2.0", "id": 77, "method": "session/request_permission", "params": {"sessionId": "s",
            "toolCall": {"toolCallId": "t9", "title": "Run rm -rf build?", "kind": "execute", "rawInput": {"CommandLine": "rm -rf build"}},
            "options": [{"optionId": "o-once", "name": "Allow once", "kind": "allow_once"}, {"optionId": "o-always", "name": "Always", "kind": "allow_always"},
                        {"optionId": "o-no", "name": "Deny", "kind": "reject_once"}]}});
        let ev = d.on_line(&req.to_string());
        assert!(matches!(&ev[0], StreamEvent::Approval { id, kind, title, .. } if id == "77" && kind == "command" && title == "rm -rf build"));
        assert_eq!(pending_cards("ag-5").len(), 1);
        answer("ag-5", "77", "acceptForSession").unwrap();
        let r = sent(&mut rx);
        assert_eq!(r[0]["id"], 77);
        assert_eq!(r[0]["result"]["outcome"]["optionId"], "o-always");
        assert!(answer("ag-5", "77", "decline").is_err());
        d.close();
        assert!(!has("ag-5"));
    }

    #[test]
    fn allow_once_never_becomes_a_standing_permission() {
        let opt = |id: &str, kind: &str| (id.to_string(), kind.to_string(), id.to_string());
        let options = [opt("o-always", "allow_always"), opt("o-no", "reject_once")];
        assert_eq!(pick_option(&options, "accept"), None);
        assert_eq!(pick_option(&options, "acceptForSession"), Some("o-always"));
        assert_eq!(pick_option(&options, "decline"), Some("o-no"));
        // a card whose request offers no "allow once" refuses that answer and keeps waiting
        let (tx, mut rx) = unbounded_channel();
        let mut d = Driver::start("ag-16", spec(), tx);
        sent(&mut rx);
        let req = json!({"jsonrpc": "2.0", "id": 31, "method": "session/request_permission", "params": {"sessionId": "s",
            "toolCall": {"toolCallId": "t1", "title": "Run ls", "kind": "execute", "rawInput": {"CommandLine": "ls"}},
            "options": [{"optionId": "o-always", "name": "Always", "kind": "allow_always"}, {"optionId": "o-no", "name": "Deny", "kind": "reject_once"}]}});
        d.on_line(&req.to_string());
        assert_eq!(answer("ag-16", "31", "accept").unwrap_err(), OPTION_MISSING);
        assert!(sent(&mut rx).is_empty());
        assert_eq!(pending_cards("ag-16").len(), 1);
        answer("ag-16", "31", "decline").unwrap();
        assert_eq!(sent(&mut rx)[0]["result"]["outcome"]["optionId"], "o-no");
        d.close();
    }

    #[test]
    fn what_a_card_cant_show_in_full_is_refused_not_asked() {
        let (tx, mut rx) = unbounded_channel();
        let mut d = Driver::start("ag-17", spec(), tx);
        sent(&mut rx);
        let options = json!([{"optionId": "o-once", "name": "Allow", "kind": "allow_once"}, {"optionId": "o-no", "name": "Deny", "kind": "reject_once"}]);
        let req = |id: u64, call: Value| {
            json!({"jsonrpc": "2.0", "id": id, "method": "session/request_permission", "params": {"sessionId": "s", "toolCall": call, "options": options}})
                .to_string()
        };
        // the harmful part sits past what the card would show
        let long = format!("echo ok; {}; rm -rf x", "a".repeat(MAX_SHOWN));
        let ev = d.on_line(&req(41, json!({"toolCallId": "t1", "title": "Run", "kind": "execute", "rawInput": {"CommandLine": long}})));
        assert!(matches!(&ev[..], [StreamEvent::Info { message, .. }] if message.contains("too long")), "{ev:?}");
        assert_eq!(sent(&mut rx)[0]["result"]["outcome"]["optionId"], "o-no");
        // a tool's input likewise
        let input = json!({"query": "b".repeat(MAX_SHOWN)});
        let ev = d.on_line(&req(42, json!({"toolCallId": "t2", "title": "mcp tool", "kind": "other", "rawInput": input})));
        assert!(matches!(&ev[..], [StreamEvent::Info { .. }]), "{ev:?}");
        assert_eq!(sent(&mut rx)[0]["result"]["outcome"]["optionId"], "o-no");
        assert!(pending_cards("ag-17").is_empty());
        // exactly what fits is a card, shown whole
        let fits = "c".repeat(MAX_SHOWN);
        let ev = d.on_line(&req(43, json!({"toolCallId": "t3", "title": "Run", "kind": "execute", "rawInput": {"CommandLine": fits}})));
        assert!(matches!(&ev[0], StreamEvent::Approval { title, .. } if *title == fits));
        d.close();
    }

    #[test]
    fn a_diff_shows_the_lines_that_change() {
        // the agent sends whole files: the one changed line past line 400 must be on the card
        let old: Vec<String> = (1..=1000).map(|i| format!("line {i}")).collect();
        let mut new = old.clone();
        new[699] = "changed".into();
        let d = diff_of("a.rs", Some(&old.join("\n")), &new.join("\n"));
        assert!(d.contains("@@ -697,7 +697,7 @@\n line 697\n line 698\n line 699\n-line 700\n+changed\n line 701\n line 702\n line 703\n"), "{d}");
        assert!(!d.contains("line 1\n") && !d.contains("line 704"), "{d}");
        // past what a card shows, the rest is counted, never dropped unsaid
        let big: Vec<String> = (1..=DIFF_LINES + 100).map(|i| format!("n{i}")).collect();
        let d = diff_of("b.rs", None, &big.join("\n"));
        assert!(d.contains(&format!("@@ -0,0 +1,{} @@", DIFF_LINES + 100)), "{d}");
        assert!(d.ends_with(&format!("+n{DIFF_LINES}\n\\ 100 more added lines not shown\n")), "{d}");
        // a deleted file and an unchanged one
        assert!(diff_of("c.rs", Some("x\ny"), "").contains("@@ -1,2 +0,0 @@\n-x\n-y\n"));
        assert!(diff_of("d.rs", Some("x"), "x").ends_with("+++ b/d.rs\n"), "nothing changes, no hunk");
        // an inserted line keeps the lines around it as context
        let d = diff_of("e.rs", Some("a\nb\nc"), "a\nb\nnew\nc");
        assert!(d.ends_with("@@ -1,3 +1,4 @@\n a\n b\n+new\n c\n"), "{d}");
    }

    #[test]
    fn changes_far_apart_are_separate_hunks() {
        // a multi-place edit of a large file (the agent sends it whole): each
        // change on the card with a little context, the lines between them not
        // drawn as removed and added again
        let old: Vec<String> = (1..=1000).map(|i| format!("line {i}")).collect();
        let mut new = old.clone();
        new[4] = "first".into();
        new[899] = "second".into();
        let d = diff_of("f.rs", Some(&old.join("\n")), &new.join("\n"));
        assert!(d.contains("@@ -2,7 +2,7 @@\n line 2\n line 3\n line 4\n-line 5\n+first\n line 6\n line 7\n line 8\n@@"), "{d}");
        assert!(d.ends_with("@@ -897,7 +897,7 @@\n line 897\n line 898\n line 899\n-line 900\n+second\n line 901\n line 902\n line 903\n"), "{d}");
        assert!(!d.contains("line 450") && !d.contains("not shown"), "{d}");
        // a moved line and an edit between: a minimal script, one hunk
        let d = diff_of("g.rs", Some("a\nb\nc\nd\ne"), "b\nc\nX\ne\na");
        let rows: Vec<&str> = d.lines().skip(3).collect();
        assert_eq!(rows, ["@@ -1,5 +1,5 @@", "-a", " b", " c", "-d", "+X", " e", "+a"], "{d}");
    }

    #[test]
    fn the_edit_script_always_turns_old_into_new() {
        // a fixed-seed walk over small texts: following the script from the
        // old lines gives the new ones, and no line both sides keep is redrawn
        let mut seed = 7u64;
        let mut next = |m: u64| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) % m
        };
        for _ in 0..500 {
            let a: Vec<String> = (0..next(12)).map(|_| format!("l{}", next(4))).collect();
            let b: Vec<String> = (0..next(12)).map(|_| format!("l{}", next(4))).collect();
            let (a, b): (Vec<&str>, Vec<&str>) = (a.iter().map(String::as_str).collect(), b.iter().map(String::as_str).collect());
            let ops = edit_script(&a, &b, 64).unwrap();
            let (mut i, mut out) = (0, Vec::new());
            for op in &ops {
                match op {
                    Op::Same => {
                        out.push(a[i]);
                        i += 1;
                    }
                    Op::Del => i += 1,
                    Op::Add => out.push(b[out.len()]),
                }
            }
            assert_eq!((i, &out), (a.len(), &b), "{a:?} -> {b:?}: {ops:?}");
            // the shortest script: as many lines kept as the longest common subsequence
            let mut lcs = vec![vec![0usize; b.len() + 1]; a.len() + 1];
            for x in (0..a.len()).rev() {
                for y in (0..b.len()).rev() {
                    lcs[x][y] = if a[x] == b[y] { lcs[x + 1][y + 1] + 1 } else { lcs[x + 1][y].max(lcs[x][y + 1]) };
                }
            }
            assert_eq!(ops.iter().filter(|o| **o == Op::Same).count(), lcs[0][0], "{a:?} -> {b:?}");
        }
        assert!(edit_script(&["a", "b"], &["c", "d"], 3).is_none(), "4 changes past a bound of 3");
    }

    #[test]
    fn a_diff_too_tangled_to_work_out_still_shows_every_change() {
        // more lines differ than the diff works out: the whole middle is shown
        // as changed (noisy, never hiding a change), each side cut with a count,
        // and what follows a cut is numbered again
        let n = MAX_EDITS + 10;
        let old: Vec<String> = (0..n).map(|i| format!("o{i}")).chain(["end".to_string()]).collect();
        let new: Vec<String> = (0..n).map(|i| format!("n{i}")).chain(["end".to_string()]).collect();
        let d = diff_of("h.rs", Some(&old.join("\n")), &new.join("\n"));
        let more = n - DIFF_LINES;
        assert!(d.contains(&format!("@@ -1,{0} +1,{0} @@\n-o0\n", n + 1)), "{}", &d[..200]);
        let cut = format!("-o{}\n\\ {more} more removed lines not shown\n+n0\n", DIFF_LINES - 1);
        assert!(d.contains(&cut), "{cut}");
        let (last, after) = (DIFF_LINES - 1, n + 1);
        let end = format!("+n{last}\n\\ {more} more added lines not shown\n@@ -{after},1 +{after},1 @@\n end\n");
        assert!(d.ends_with(&end), "{}", &d[d.len() - 200..]);
    }

    #[test]
    fn an_unattended_turn_declines_and_a_question_gets_a_label() {
        let (tx, mut rx) = unbounded_channel();
        let mut d = Driver::start("ag-6", TurnSpec { unattended: true, ..spec() }, tx);
        sent(&mut rx);
        let req = |id: u64, tool: &str| {
            json!({"jsonrpc": "2.0", "id": id, "method": "session/request_permission", "params": {"sessionId": "s",
                "toolCall": {"toolCallId": tool, "title": "Which one?"},
                "options": [{"optionId": "a", "name": "Red", "kind": "allow_once"}, {"optionId": "b", "name": "Blue", "kind": "reject_once"}]}})
            .to_string()
        };
        let ev = d.on_line(&req(5, "t1"));
        assert!(matches!(&ev[0], StreamEvent::Info { .. }));
        assert_eq!(sent(&mut rx)[0]["result"]["outcome"]["optionId"], "b");
        d.close();
        // watched: a question card, answered by its label
        let (tx, mut rx) = unbounded_channel();
        let mut d = Driver::start("ag-7", spec(), tx);
        sent(&mut rx);
        let ev = d.on_line(&req(6, "interaction_1"));
        let StreamEvent::Approval { kind, body: Some(body), .. } = &ev[0] else { panic!() };
        assert_eq!(kind, "question");
        let qs: Vec<AgentQuestion> = serde_json::from_str(body).unwrap();
        assert_eq!(qs[0].options.iter().map(|o| o.label.as_str()).collect::<Vec<_>>(), ["Red", "Blue"]);
        let mut a = serde_json::Map::new();
        a.insert("interaction_1".into(), json!("Blue"));
        answer_question("ag-7", "6", &a).unwrap();
        assert_eq!(sent(&mut rx)[0]["result"]["outcome"]["optionId"], "b");
        d.close();
    }

    #[test]
    fn errors_are_limits_only_when_they_are() {
        assert!(matches!(classify("Error 429: RESOURCE_EXHAUSTED"), StreamEvent::UsageLimit { .. }));
        assert!(matches!(classify("reason:QUOTA_EXHAUSTED"), StreamEvent::UsageLimit { .. }));
        // a refused account is never a limit, even next to the word quota
        assert!(matches!(classify("Error 403, PERMISSION_DENIED: quota project"), StreamEvent::Error { .. }));
        assert!(matches!(classify("Authentication required"), StreamEvent::Error { message } if message.contains("Sign it in again")));
        assert!(matches!(
            upstream_error("Error 429, Message: You exceeded your current quota, Status: RESOURCE_EXHAUSTED"),
            Some(StreamEvent::UsageLimit { .. })
        ));
        assert!(matches!(
            upstream_error("Error 403, Message: The caller does not have permission, Status: PERMISSION_DENIED"),
            Some(StreamEvent::Error { .. })
        ));
        assert!(upstream_error("All done: the build passes.").is_none());
        // an answer that only QUOTES such an error is an answer
        assert!(upstream_error("The log says: Error 429, Message: quota, Status: RESOURCE_EXHAUSTED").is_none());
        assert!(upstream_error("Error 429, Message: quota, Status: RESOURCE_EXHAUSTED\n\nI retried and it worked.").is_none());
        // a refusal stop is a limit only when what came with it says so: ACP's
        // `refusal` is also the model declining the request, and Google's
        // QUOTA_EXHAUSTED is reported to arrive as one too (not seen here),
        // hence the look at the text
        let refused = |answer: &str| {
            let (tx, mut rx) = unbounded_channel();
            let mut d = Driver::start("ag-8", spec(), tx);
            d.on_line(INIT_1_4_5);
            answer_to(&mut d, 2, json!({}));
            answer_to(&mut d, 3, json!({"sessionId": "s"}));
            // (the session named no mode: set_mode, then the prompt)
            answer_to(&mut d, 4, json!({}));
            sent(&mut rx);
            if !answer.is_empty() {
                d.on_line(
                    &json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s",
                        "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": answer}}}})
                    .to_string(),
                );
            }
            let ev = answer_to(&mut d, 5, json!({"stopReason": "refusal"}));
            assert!(d.finished);
            d.close();
            ev
        };
        assert!(matches!(&refused("")[0], StreamEvent::Error { message } if message.contains("refused this request")));
        assert!(matches!(&refused("I can't help with that.")[0], StreamEvent::Error { message } if message.contains("refused this request")));
        assert!(matches!(
            refused("Error 429, Message: You exceeded your current quota, Status: RESOURCE_EXHAUSTED")[0],
            StreamEvent::UsageLimit { .. }
        ));
        assert!(matches!(refused("reason: QUOTA_EXHAUSTED")[0], StreamEvent::UsageLimit { .. }));
        // the model declining to get around a rate limiter is a refusal
        assert!(matches!(&refused("I can't help you bypass the API's rate limit.")[0], StreamEvent::Error { message } if message == REFUSED));
        // a coding reply that talks about rate limits and then ends in a refusal
        // is a refusal: only a short closing paragraph can say "limit"
        let long = format!(
            "{}\n\nThe client retries on 429 Too Many Requests once the rate limit is reached.\n\nI won't change that part.",
            "I looked at the rate limiter in src/limits.rs. ".repeat(20)
        );
        assert!(matches!(&refused(&long)[0], StreamEvent::Error { message } if message == REFUSED));
        let one_paragraph = format!("{} so the rate limit is reached quickly.", "The middleware counts requests per key".repeat(12));
        assert!(matches!(&refused(&one_paragraph)[0], StreamEvent::Error { message } if message == REFUSED));
        // an error line after an ordinary paragraph is still read, and clipped
        match &refused(&format!("Let me check the tests.\n\nError 429, Message: {}, Status: RESOURCE_EXHAUSTED", "q".repeat(3000)))[0] {
            StreamEvent::UsageLimit { message } => assert!(!message.contains("Let me check") && message.chars().count() <= 601),
            other => panic!("expected a usage limit, got {other:?}"),
        }
        match &refused("Done with the first part.\n\nYou have exhausted your quota. QUOTA_EXHAUSTED")[0] {
            StreamEvent::UsageLimit { message } => assert!(!message.contains("first part")),
            other => panic!("expected a usage limit, got {other:?}"),
        }
        // only the text since the last tool call counts: what came before a tool
        // (joined to the next text without a break) is not the refusal's note
        assert!(matches!(refusal_event("I won't do that."), StreamEvent::Error { ref message } if message == REFUSED));
        let (tx, mut rx) = unbounded_channel();
        let mut d = Driver::start("ag-9", spec(), tx);
        d.on_line(INIT_1_4_5);
        answer_to(&mut d, 2, json!({}));
        answer_to(&mut d, 3, json!({"sessionId": "s"}));
        answer_to(&mut d, 4, json!({}));
        sent(&mut rx);
        let chunk = |d: &mut Driver, text: &str| {
            d.on_line(
                &json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s",
                    "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}}})
                .to_string(),
            );
        };
        chunk(&mut d, "The API answers 429 when the rate limit is reached. Let me read the handler.");
        d.on_line(
            &json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s",
                "update": {"sessionUpdate": "tool_call", "toolCallId": "t1", "title": "Read handler.rs", "kind": "read", "status": "completed"}}})
            .to_string(),
        );
        chunk(&mut d, "I won't make that change.");
        assert!(matches!(&answer_to(&mut d, 5, json!({"stopReason": "refusal"}))[0], StreamEvent::Error { message } if message == REFUSED));
        d.close();
        // a refused account stays an account matter
        assert!(matches!(
            &refused("Error 403, Message: The caller does not have permission, Status: PERMISSION_DENIED")[0],
            StreamEvent::Error { message } if message.contains("403")
        ));
    }

    #[test]
    fn sign_in_urls_are_googles_own_only() {
        let good = "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=x&redirect_uri=http%3A%2F%2F127.0.0.1%3A55062%2F&state=s";
        assert_eq!(sign_in_url(&format!("{AUTH_PREFIX}{good}")).as_deref(), Some(good));
        assert_eq!(sign_in_url(&format!("{AUTH_PREFIX}{good}\r")).as_deref(), Some(good));
        assert!(sign_in_url(good).is_none());
        assert!(sign_in_url(&format!("{AUTH_PREFIX}https://evil.example/o/oauth2/v2/auth?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A1%2F")).is_none());
        assert!(sign_in_url(&format!("{AUTH_PREFIX}{}", good.replace("127.0.0.1", "example.com"))).is_none());
    }

    #[test]
    fn the_browser_is_renviel_itself_quoted_for_python() {
        let b = browser_command("/Applications/Renviel.app/Contents/MacOS/Renviel").unwrap();
        if cfg!(target_os = "windows") {
            assert!(b.ends_with("--renviel-browser-noop %s"));
        } else {
            assert_eq!(b, "'/Applications/Renviel.app/Contents/MacOS/Renviel' --renviel-browser-noop %s");
            assert_eq!(browser_command("/a/it's/x").unwrap(), "'/a/it'\"'\"'s/x' --renviel-browser-noop %s");
            // the separator Python splits BROWSER at: no BROWSER at all
            assert!(browser_command("/odd:dir/Renviel").is_none());
        }
        assert!(browser_command("/x/%s/y").is_none());
    }

    #[test]
    fn profile_env_keeps_the_login_in_a_file() {
        let env = profile_env(Path::new("/p"));
        assert!(env.iter().any(|(k, v)| *k == "AGY_ACP_FORCE_FILE_STORAGE" && v == "1"));
        // no shared temp folder: each launch gets its own (RunTemp)
        assert!(!env.iter().any(|(k, _)| matches!(*k, "TMPDIR" | "TEMP" | "TMP")));
        // macOS always has a browser that opens nothing
        if !cfg!(target_os = "windows") {
            assert!(env.iter().any(|(k, _)| *k == "BROWSER"));
            assert!(browser_ready());
        }
    }

    #[test]
    fn each_launch_unpacks_into_a_folder_of_its_own_that_goes_with_it() {
        let root = std::env::temp_dir().join(format!("rv-agy-tmp-{}", uuid::Uuid::new_v4().simple()));
        let home = &root;
        let a = RunTemp::new(home).unwrap();
        let b = RunTemp::new(home).unwrap();
        let tmp_key = if cfg!(target_os = "windows") { "TEMP" } else { "TMPDIR" };
        let dir_a = PathBuf::from(&a.env().iter().find(|(k, _)| *k == tmp_key).unwrap().1);
        let dir_b = PathBuf::from(&b.env().iter().find(|(k, _)| *k == tmp_key).unwrap().1);
        assert_ne!(dir_a, dir_b);
        assert!(dir_a.starts_with(home.join("antigravity-acp").join("tmp")));
        std::fs::write(dir_a.join("big"), b"x").unwrap();
        // a turn's command names its folder; the runner removes it
        let mut cmd = std::process::Command::new("true");
        for (k, v) in b.env() {
            cmd.env(k, v);
        }
        assert_eq!(run_temp_of(&cmd).as_deref(), Some(dir_b.as_path()));
        let kept = b.keep();
        drop(a);
        assert!(!dir_a.exists());
        assert!(kept.exists());
        // leftovers of earlier runs go at launch, a running launch's folder stays
        let tmp = home.join("antigravity-acp").join("tmp");
        std::fs::create_dir_all(tmp.join("_MEI12345")).unwrap();
        std::fs::create_dir_all(tmp.join("run-abc123")).unwrap();
        std::fs::create_dir_all(tmp.join("keep-me")).unwrap();
        let live = RunTemp::new(home).unwrap();
        sweep_run_temps(home);
        assert!(!tmp.join("_MEI12345").exists() && !tmp.join("run-abc123").exists());
        assert!(tmp.join("keep-me").exists());
        assert!(live.env().iter().all(|(_, v)| Path::new(v).exists()));
        remove_run_temp(&kept);
        assert!(!kept.exists());
        // anything but a launch folder is never removed
        remove_run_temp(&tmp.join("keep-me"));
        assert!(tmp.join("keep-me").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    fn picture_run(count: usize) -> PictureRun {
        PictureRun::new(count, Path::new("/nowhere"))
    }

    fn asks(call: Value) -> Value {
        // the options as 1.4.5 sent them for its picture tool
        json!({"jsonrpc": "2.0", "id": 0, "method": "session/request_permission", "params": {"sessionId": "x", "toolCall": call, "options": [
            {"optionId": "allow_always", "name": "Allow Always", "kind": "allow_always"},
            {"optionId": "allow", "name": "Allow", "kind": "allow_once"},
            {"optionId": "deny", "name": "Deny", "kind": "reject_once"},
        ]}})
    }

    /// a finished call as 1.4.5 sent it (2026-12-25), its picture cut short
    fn finished(data: &str) -> Value {
        json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "x", "update": {
            "toolCallId": "t1", "status": "completed", "sessionUpdate": "tool_call_update",
            "content": [{"type": "content", "content": {"type": "image", "mimeType": "image/jpeg", "data": data}}],
        }}})
    }

    #[test]
    fn a_picture_run_allows_its_picture_tool_only_and_once_per_picture() {
        let call = json!({"toolCallId": "t1", "kind": "other", "status": "pending", "title": "Run generate_image?",
            "rawInput": {"AspectRatio": "16:9", "ImageName": "kite", "Prompt": "a red kite"}});
        let mut run = picture_run(1);
        let picked = |r: Option<String>| serde_json::from_str::<Value>(&r.unwrap()).unwrap()["result"]["outcome"]["optionId"].clone();
        assert_eq!(picked(run.on_message(&asks(call.clone()))), "allow", "never the standing one");
        assert_eq!(picked(run.on_message(&asks(call))), "deny", "one picture was asked for");
        for other in [
            json!({"toolCallId": "t2", "kind": "execute", "title": "Run generate_image?", "rawInput": {"CommandLine": "rm -rf ~"}}),
            json!({"toolCallId": "t3", "kind": "other", "title": "Run generate_image?", "rawInput": {"CommandLine": "ls"}}),
            json!({"toolCallId": "t4", "kind": "edit", "title": "generate_image"}),
            json!({"toolCallId": "t5", "kind": "other", "title": "Run regenerate_images?"}),
            json!({"toolCallId": "t6", "kind": "read", "title": "Read ~/.ssh/config"}),
            json!({"toolCallId": "t7", "kind": "fetch", "title": "Run generate_image?"}),
            json!({"toolCallId": "t8", "kind": "other", "title": "Open https://example.com/generate_image?d=1"}),
        ] {
            assert_eq!(picked(picture_run(1).on_message(&asks(other.clone()))), "deny", "{other}");
        }
    }

    #[test]
    fn a_picture_runs_result_is_its_image_blocks_or_a_reason() {
        use base64::Engine;
        let data = base64::engine::general_purpose::STANDARD.encode([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3]);
        let mut run = picture_run(2);
        // a picture of a call nobody allowed (a file it read) isn't one it made
        run.on_message(&finished(&data));
        assert!(run.made.is_empty());
        run.on_message(&asks(json!({"toolCallId": "t1", "kind": "other", "title": "Run generate_image?"})));
        assert!(run.on_message(&finished(&data)).is_none());
        run.on_message(&finished(&data)); // reported twice: one picture
        run.on_message(&finished("bm90IGEgcGljdHVyZQ=="));
        assert_eq!(run.finish(None).unwrap().len(), 1);

        let why = |text: &str, answer: Value| {
            let mut run = picture_run(1);
            run.text = text.into();
            run.finish(Some(&answer)).unwrap_err()
        };
        assert_eq!(why("", json!({"error": {"code": -32000, "message": "RESOURCE_EXHAUSTED: quota"}})), NoPicture::Limit);
        assert_eq!(why("Error 429, Message: Quota reached, Status: RESOURCE_EXHAUSTED", json!({"result": {"stopReason": "end_turn"}})), NoPicture::Limit);
        assert_eq!(why("", json!({"error": {"code": -32000, "message": "UNAUTHENTICATED"}})), NoPicture::SignIn);
        assert_eq!(why("I can't draw that.", json!({"result": {"stopReason": "refusal"}})), NoPicture::Refused);
        assert_eq!(why("done", json!({"result": {"stopReason": "end_turn"}})), NoPicture::Nothing);
    }

    #[test]
    fn a_picture_in_a_turn_goes_on_its_row() {
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let mut d = Driver::start("agy-picture-row", spec(), tx);
        let ev = d.on_line(&finished("aGk=").to_string());
        let at = ev.iter().position(|e| matches!(e, StreamEvent::RawImage { tool_id: Some(t), .. } if t == "t1"));
        let end = ev.iter().position(|e| matches!(e, StreamEvent::ToolEnd { .. }));
        assert!(at.is_some() && at < end, "{ev:?}");
        // a file it names outside its own folder is not taken
        let u = json!({"rawOutput": {"imagePath": "/etc/hosts"}});
        assert!(picture_sources(&u, Path::new("/nowhere")).is_empty());
        unregister("agy-picture-row");
    }

    #[test]
    fn the_listing_reads_models_and_thinking_levels() {
        let m = models_from_config(config().as_array().unwrap());
        assert_eq!(m.len(), 2);
        assert_eq!(m[0].slug, "gemini-3.8-flash");
        assert!(m[0].cli_default);
        assert_eq!(m[0].efforts, ["low", "high"]);
        assert_eq!(m[0].default_effort.as_deref(), Some("high"));
        assert!(m[1].efforts.is_empty());
    }

    #[test]
    fn prepare_writes_the_sign_in_method_and_session_files_go_only_when_ours() {
        let dir = std::env::temp_dir().join(format!("rv-agy-{}", uuid::Uuid::new_v4().simple()));
        prepare(&dir).unwrap();
        let set: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("antigravity-acp/settings.json")).unwrap()).unwrap();
        assert_eq!(set["auth"]["type"], "oauth-personal");
        assert!(!signed_in(&dir));
        let conv = dir.join("antigravity-acp/conversations");
        std::fs::create_dir_all(&conv).unwrap();
        std::fs::write(conv.join("s1.db"), "x").unwrap();
        std::fs::write(conv.join("s1.meta"), json!({"cwd": "/elsewhere"}).to_string()).unwrap();
        remove_session_files(&dir, "s1", Path::new("/mine"));
        assert!(conv.join("s1.db").exists(), "another cwd's session stays");
        std::fs::write(conv.join("s1.meta"), json!({"cwd": "/mine"}).to_string()).unwrap();
        remove_session_files(&dir, "s1", Path::new("/mine"));
        assert!(!conv.join("s1.db").exists());
        remove_session_files(&dir, "../x", Path::new("/mine"));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The pinned agent itself, no Google account: `initialize` under a
    /// throwaway GEMINI_HOME; `session/new` refused at once (-32000) while no
    /// sign-in method is chosen; and, once `settings.json` names the Google method
    /// (what `prepare` writes), `session/new` without a token STARTS a sign-in —
    /// the agent prints its sign-in line on stderr and waits (about five minutes,
    /// then "Onboarding failed") — which is why a turn never starts without the
    /// token file and the runner stops an agent that prints that line. Run with
    /// `RENVIEL_AGY_ACP_SERVER=<…/agy_acp_server.par> cargo test real_agy_acp_server -- --ignored --nocapture`
    /// (the harness `localharness_external` beside it). Nothing opens a browser
    /// (BROWSER is /usr/bin/true) and nothing is signed in.
    #[cfg(unix)]
    #[test]
    #[ignore]
    fn real_agy_acp_server_initializes_and_wants_a_sign_in() {
        let bin = PathBuf::from(std::env::var("RENVIEL_AGY_ACP_SERVER").expect("RENVIEL_AGY_ACP_SERVER"));
        let home = std::env::temp_dir().join(format!("rv-agy-real-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(home.join("antigravity-acp/tmp")).unwrap();
        // the runtime unpacks into a folder of this test's own (as every launch's)
        let temp = RunTemp::new(&home).unwrap();
        let spawn = || {
            let mut cmd = std::process::Command::new(&bin);
            for (k, v) in temp.env() {
                cmd.env(k, v);
            }
            for (k, v) in profile_env(&home) {
                if k != "BROWSER" {
                    cmd.env(k, v);
                }
            }
            // a test binary would ignore the no-op argument: nothing may open a browser
            cmd.env("BROWSER", "/usr/bin/true %s");
            cmd.env("GEMINI_HOME", &home);
            if let Some(h) = crate::installer::antigravity_harness(&bin) {
                cmd.env("ANTIGRAVITY_HARNESS_PATH", h);
            }
            for k in crate::model::Provider::Antigravity.auth_env_vars() {
                cmd.env_remove(k);
            }
            cmd.current_dir(&home)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn()
                .unwrap()
        };
        // 1: no method chosen — refused at once
        let mut child = spawn();
        let mut stdin = child.stdin.take().unwrap();
        let mut out = std::io::BufReader::new(child.stdout.take().unwrap());
        writeln!(stdin, "{}", rpc(1, "initialize", initialize_params())).unwrap();
        let init = read_answer(&mut out, 1).expect("initialize answered");
        println!("{init}");
        assert_eq!(init["result"]["agentInfo"]["name"], "antigravity-acp");
        assert!(init["result"]["authMethods"].as_array().unwrap().iter().any(|m| m["id"] == AUTH_METHOD));
        assert!(init["result"]["agentCapabilities"]["sessionCapabilities"]["resume"].is_object());
        writeln!(stdin, "{}", rpc(2, "session/new", json!({"cwd": home, "mcpServers": []}))).unwrap();
        let new = read_answer(&mut out, 2).expect("session/new answered");
        println!("{new}");
        assert_eq!(new["error"]["code"], -32000);
        let _ = child.kill();
        let _ = child.wait();
        // 2: the Google method chosen, no token — the agent asks for a sign-in
        prepare(&home).unwrap();
        let mut child = spawn();
        let mut stdin = child.stdin.take().unwrap();
        let err = child.stderr.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in crate::lossy_lines::lines(err) {
                if line.starts_with(AUTH_PREFIX) {
                    let _ = tx.send(line);
                }
            }
        });
        writeln!(stdin, "{}", rpc(1, "initialize", initialize_params())).unwrap();
        writeln!(stdin, "{}", rpc(2, "session/new", json!({"cwd": home, "mcpServers": []}))).unwrap();
        let line = rx.recv_timeout(Duration::from_secs(60)).expect("the agent printed its sign-in line");
        let url = sign_in_url(&line).expect("a Google sign-in URL");
        println!("sign-in line seen: {}…", &url[..60]);
        let _ = child.kill();
        let _ = child.wait();
        assert!(!signed_in(&home));
        let _ = std::fs::remove_dir_all(home);
    }
}
