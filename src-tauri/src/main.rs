// release builds are GUI-subsystem on Windows — no stray console window
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod account_api;
mod appearance;
mod automations;
mod agent_images;
mod acp_agents;
mod antigravity;
mod browser;
mod catalog;
mod cli_updates;
mod check;
mod checkpoint;
mod claude_approvals;
mod claude_commands;
mod claude_partial;
mod claude_steer;
mod claude_tasks;
mod custom_cli;
mod codex_rpc;
mod delta_coalesce;
mod dock_badge;
mod endpoint;
mod engine;
mod folder_trust;
mod github;
#[cfg(test)]
mod handoff_e2e_tests;
mod git_text;
mod gitlab;
mod gitops;
mod grok_project;
mod grok_stream;
mod git_stage;
mod git_scope;
mod handoff;
mod import_sessions;
mod installer;
#[cfg(target_os = "macos")]
mod instance_gate;
mod island;
mod issue_queue;
mod renviel_tools;
mod agent_browser;
mod dev_servers;
mod disk_usage;
mod browser_profiles;
mod session_messages;
mod memory;
mod cron;
mod context_breakdown;
mod task_proposals;
mod devices;
mod pr_inbox;
mod prompt_input;
mod keep_awake;
mod linear;
mod link_walk;
mod live_text;
mod mcp_secrets;
mod lossy_lines;
mod model;
mod multi_folder;
mod multi_repo;
mod native_menus;
mod nav_guard;
mod no_webrtc;
mod nofollow;
mod open_in;
mod opencode_asks;
mod scratch;
mod fast_mode;
mod session_window;
mod service_login;
mod side_chat;
mod setup_sync;
mod pi;
mod claude_rewind;
mod codex_rewind;
mod plugins;
mod skills;
mod store;
mod transcript;
mod task_list;
mod term_buffer;
mod agent_servers;
mod term_cli;
mod update_guard;
mod subagent_thread;
mod usage_ping;
mod win_dictation;
mod window_capture;
mod window_text;
mod computer_use;
mod image_gen;
mod visual_snapshot;
mod visuals;
mod whats_new;
mod worktrees;
mod rewind;
mod merge_back;
mod deep_link;

use model::{Account, AccountInfo, AccountSession, ChatMsg, FileStat, HandoffPreview, HandoffRecord, ModelInfo, Profile, Provider, Session, Settings, StreamEvent, ToolMeta, ToolPaths, TurnMeta, UsageDay, UsageStats};
use model::cap_tool_output;
use serde::Serialize;
use serde_json::json;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use tauri::{
    tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Listener, Manager, State,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tokio::io::BufReader;

type SharedStore = Arc<Mutex<store::Store>>;

/// One in-flight turn. The entry exists from `send_message` until the turn
/// is persisted, so a second send on the same session is rejected.
#[derive(Default)]
struct RunEntry {
    /// pid of the current CLI attempt, from spawn until `run_attempt` has
    /// reaped it (None between attempts) — a CLI that closed its stdout but
    /// still runs (shutting down its MCP servers…) must stay stoppable
    pid: Option<u32>,
    /// set by `stop_turn` — suppresses the retry and the exit error
    cancelled: bool,
    /// a stop already asked this attempt to quit (SIGTERM) — the next one
    /// kills its group outright
    terminated: bool,
    /// epoch seconds the turn started (menu-bar "running now" timer)
    started: i64,
    /// latest tool step, one line — what the agent is doing right now
    step: Option<String>,
    /// profile whose CLI runs — a second opinion runs a different account
    /// than its session's, and that account's home must not be deleted
    /// under it
    profile_id: String,
    /// the turn's tokens so far (input, output, estimated) — the live
    /// counter of a session the UI comes back to, and the Tasks panel
    tokens: Option<(u64, u64, bool)>,
    /// how full the turn's context is after its latest request
    /// (`StreamEvent::ContextFill` / `Context`): a side question that forks
    /// a running Claude turn sizes the fork by it (`side_chat::plan`)
    fill: Option<u64>,
    /// the project's check running now (command, epoch seconds it started) —
    /// the Tasks panel shows it under the turn (check.rs)
    check: Option<(String, i64)>,
    /// not a turn — an undo holding the session (`claim_session`): it
    /// blocks sends, but no `done` follows it, so no view may show it as a
    /// running turn
    quiet: bool,
}

impl RunEntry {
    /// a turn of the session (not a second opinion, not a quiet claim)
    fn is_turn(&self, key: &str) -> bool {
        !self.quiet && !key.contains("::")
    }
    fn start(profile_id: &str) -> Self {
        RunEntry { started: now(), profile_id: profile_id.to_string(), ..Default::default() }
    }
}
/// session_id (or `<session_id>::second`) → in-flight turn
type RunningMap = Arc<Mutex<HashMap<String, RunEntry>>>;

fn turn_cancelled(running: &RunningMap, session_id: &str) -> bool {
    running
        .lock()
        .unwrap()
        .get(session_id)
        .is_some_and(|e| e.cancelled)
}

/// Keep the run's latest context fill on its entry (`RunEntry::fill`).
fn note_fill(running: &RunningMap, key: &str, used: u64) {
    if let Some(e) = running.lock().unwrap().get_mut(key) {
        e.fill = Some(used);
    }
}

/// Stop the run under `key`: the flag suppresses the retry and the exit
/// error, the kill ends the CLI. The entry stays until its runner persists
/// (or finds the session gone) and emits `done`. The turn's browser calls
/// stop at once, not when the CLI is gone (up to `STOP_GRACE` later): an
/// action whose cursor glide ends before then clicked anyway.
/// `renviel_tools::unregister` ending it again finds nothing.
fn cancel_run(running: &RunningMap, key: &str) {
    let order = request_stop(&mut running.lock().unwrap(), key);
    agent_browser::end_turn(key);
    send_stops(running, order.into_iter().collect());
}

/// A signal owed to a run's process tree — collected under the running
/// lock, sent after it is released (`taskkill` blocks).
struct StopOrder {
    key: String,
    pid: u32,
    /// an earlier stop's SIGTERM went unanswered → SIGKILL
    hard: bool,
}

/// Mark the run under `key` cancelled and say what to signal. The pid is
/// read, not taken: `run_attempt` clears it once the CLI is reaped, so a
/// repeated stop (or quitting) still reaches a CLI that ignored the first.
fn request_stop(running: &mut HashMap<String, RunEntry>, key: &str) -> Option<StopOrder> {
    let entry = running.get_mut(key)?;
    entry.cancelled = true;
    let pid = entry.pid?;
    let hard = std::mem::replace(&mut entry.terminated, true);
    Some(StopOrder { key: key.to_string(), pid, hard })
}

/// How long a stopped CLI gets to exit on SIGTERM (saving its session,
/// closing its MCP servers) before its group is killed outright.
const STOP_GRACE: std::time::Duration = std::time::Duration::from_secs(5);
/// The same when quitting — shorter, the app waits on it (`kill_all_children`).
#[cfg(not(target_os = "windows"))]
const QUIT_GRACE: std::time::Duration = std::time::Duration::from_millis(1500);
/// How long quitting waits in all for the turns it stopped (`kill_all_children`):
/// their CLIs get `QUIT_GRACE` of it, their runners the rest to save the record.
const EXIT_WAIT: std::time::Duration = std::time::Duration::from_secs(3);
/// When quitting stops waiting. Unset while the app isn't quitting.
static EXIT_DEADLINE: Mutex<Option<std::time::Instant>> = Mutex::new(None);

/// The deadline of the exit under way. The next path of the same exit (tray
/// Quit, then `RunEvent::Exit`) comes moments after it: it shares it and
/// nothing waits twice. One that passed longer ago belonged to an exit that
/// didn't happen (a relaunch after an update that failed): a new one starts.
fn exit_deadline(now: std::time::Instant) -> std::time::Instant {
    const SAME_EXIT: std::time::Duration = std::time::Duration::from_secs(1);
    let mut d = EXIT_DEADLINE.lock().unwrap_or_else(|e| e.into_inner());
    match *d {
        Some(t) if now < t + SAME_EXIT => t,
        _ => *d.insert(now + EXIT_WAIT),
    }
}

/// The time left before the process ends, while the app is quitting: a
/// stopped turn's wrap-up keeps to it so its record still lands (`run_turn`).
/// None once the deadline passed (the process is gone by then, or didn't go).
fn exit_time_left() -> Option<std::time::Duration> {
    let d = *EXIT_DEADLINE.lock().unwrap_or_else(|e| e.into_inner());
    d.and_then(|t| t.checked_duration_since(std::time::Instant::now()))
}

/// `fut`, or `fallback` when the app quits before it is done: a stopped
/// turn's after-state and usage read run only while they fit the time left,
/// keeping half a second to save what the turn did.
async fn unless_quitting<T>(fut: impl std::future::Future<Output = T>, fallback: T) -> T {
    const SAVE_MARGIN: std::time::Duration = std::time::Duration::from_millis(500);
    match exit_time_left() {
        Some(left) => tokio::time::timeout(left.saturating_sub(SAVE_MARGIN), fut).await.unwrap_or(fallback),
        None => fut.await,
    }
}

/// Send what `request_stop` collected. A SIGTERM is followed up: a CLI that
/// ignores it (or hangs in its handler) would run on with nothing left to
/// stop it — after a delete there is no Stop button, and a second Stop
/// shouldn't be needed to begin with.
fn send_stops(running: &RunningMap, orders: Vec<StopOrder>) {
    for o in orders {
        if o.hard {
            kill_tree_hard(o.pid);
            continue;
        }
        kill_tree(o.pid);
        let running = running.clone();
        std::thread::spawn(move || {
            std::thread::sleep(STOP_GRACE);
            // the same attempt still unreaped → the SIGTERM went unanswered
            let stuck = running
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&o.key)
                .is_some_and(|e| e.cancelled && e.pid == Some(o.pid));
            if stuck {
                kill_tree_hard(o.pid);
            }
        });
    }
}

/// Removes the session's `RunEntry` however `run_turn` exits.
pub(crate) struct RunGuard {
    running: RunningMap,
    session_id: String,
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        self.running.lock().unwrap().remove(&self.session_id);
    }
}

/// per-session shell for the side-panel terminal (session_id → handle): a
/// real pseudo-terminal (portable-pty: a pty on macOS, ConPTY on Windows)
/// so prompts, colours, vim / top / interactive installers work — the
/// earlier plain pipes ran line by line with TERM=dumb
struct TermHandle {
    /// bytes for the pty, written by the terminal's own writer thread
    /// (`term_writer`): a write blocks while the program in front doesn't
    /// read, and it must not block the caller or hold `terms`
    writer: std::sync::mpsc::Sender<Vec<u8>>,
    master: Box<dyn portable_pty::MasterPty + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    /// an account's own CLI (term_cli.rs), not a shell: a CLI update waits for it
    provider: Option<Provider>,
}

impl TermHandle {
    /// The shell's pid while it is still unreaped, so signalling it can
    /// only reach the shell. Once `try_wait` has reaped it (term_start's
    /// "already alive?" check, an earlier stop) the pid is free for the OS
    /// to hand to an unrelated process: None then, and nothing is signalled.
    /// An unknown state (try_wait failed) counts as reaped for the same
    /// reason.
    fn live_pid(&mut self) -> Option<u32> {
        live_pid(self.child.try_wait().map(|s| s.is_some()), self.child.process_id())
    }
    /// Signals the shell and what it started, unless it is already reaped:
    /// the child leads its own session (portable-pty setsid's it) / process
    /// tree, so the group goes too. `child.kill` is guarded as well —
    /// portable-pty's sends SIGHUP to the pid without checking.
    fn stop(&mut self) {
        if let Some(pid) = self.live_pid() {
            kill_tree(pid);
            let _ = self.child.kill();
        }
    }
    /// `stop`, then reap it.
    fn kill(mut self) {
        self.stop();
        let _ = self.child.wait();
    }
}

/// `TermHandle::live_pid`'s decision: a pid is signalled only while the
/// child is known to be running (`try_wait` said "not exited").
fn live_pid(exited: std::io::Result<bool>, pid: Option<u32>) -> Option<u32> {
    match exited {
        Ok(false) => pid,
        _ => None,
    }
}

fn pty_size(cols: Option<u16>, rows: Option<u16>) -> portable_pty::PtySize {
    portable_pty::PtySize {
        rows: rows.filter(|r| *r > 0).unwrap_or(24),
        cols: cols.filter(|c| *c > 0).unwrap_or(80),
        pixel_width: 0,
        pixel_height: 0,
    }
}

/// The side-panel shell's command: the user's login shell on macOS (so
/// their PATH and prompt), `%COMSPEC%` on Windows switched to UTF-8 (cmd
/// decodes old console programs' output in the OEM code page otherwise —
/// "Masa�st�"). `/K` + one argument: portable-pty quotes it, and cmd strips
/// the quotes again because the string holds a special char (`>`). The shell
/// starts in the session folder, so chcp (an external program: cmd would look
/// it up there first) is named by its absolute path, see [`term_shell_args`].
fn term_command(workdir: &str) -> portable_pty::CommandBuilder {
    #[cfg(target_os = "windows")]
    let mut cmd = {
        // the person's own COMSPEC (an absolute path) as before; a missing or
        // relative one falls back to the system's cmd.exe
        let program = std::env::var("COMSPEC")
            .ok()
            .filter(|c| std::path::Path::new(c).is_absolute())
            .unwrap_or_else(engine::cmd_exe);
        let mut c = portable_pty::CommandBuilder::new(program);
        c.args(term_shell_args(engine::chcp_com().as_deref()));
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = portable_pty::CommandBuilder::new(std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into()));
        c.arg("-l");
        c
    };
    cmd.cwd(workdir);
    apply_term_env(&mut cmd);
    cmd
}

/// The `cmd` arguments of the Windows side-panel shell: `/K` and, when the
/// system's chcp.com is known and its path has no space (the argument is not
/// quoted by us: portable-pty does that, and cmd then strips the quotes), the
/// switch to UTF-8. Without one the code page is left alone (cosmetic) rather
/// than having cmd look `chcp` up by name in the session folder.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn term_shell_args(chcp: Option<&str>) -> Vec<String> {
    let mut args = vec!["/K".to_string()];
    if let Some(p) = chcp.filter(|p| !p.contains(' ')) {
        args.push(format!("{p} 65001>nul"));
    }
    args
}

/// What a program on the side-panel terminal expects of its environment: the
/// terminal type and colours, and a UTF-8 locale when a Finder launch has
/// none (zsh then shows UTF-8 as escapes). The login shell and an account's
/// own CLI (`term_cli`) both get it, and the PATH an install changed since
/// launch (`engine::child_path`).
fn apply_term_env(cmd: &mut portable_pty::CommandBuilder) {
    engine::give_path_pty(cmd);
    #[cfg(not(target_os = "windows"))]
    if std::env::var_os("LANG").is_none() && std::env::var_os("LC_ALL").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
}

/// Complete UTF-8 from a reader's bytes: a char split across reads waits
/// in `pending` for its tail (invalid bytes pass through lossily).
fn take_utf8(pending: &mut Vec<u8>) -> Option<String> {
    let valid = match std::str::from_utf8(pending) {
        Ok(_) => pending.len(),
        // error_len None = a truncated sequence at the end
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        Err(_) => pending.len(),
    };
    if valid == 0 {
        return None;
    }
    let chunk: Vec<u8> = pending.drain(..valid).collect();
    Some(String::from_utf8_lossy(&chunk).into_owned())
}
type TermMap = Arc<Mutex<HashMap<String, TermHandle>>>;

/// In-flight OAuth sign-in: PKCE verifier + start time (unix secs). Only the
/// app instance holding the verifier can redeem the deep-linked code.
type PendingLogin = Arc<Mutex<Option<(String, i64)>>>;

/// workdir → (indexed at, relative file paths)
/// a folder's indexed files and their lowercased twins, shared, not copied
/// per @-mention keystroke
type FileList = Arc<(Vec<String>, Vec<String>)>;
type FileIndex = Arc<Mutex<HashMap<PathBuf, (std::time::Instant, FileList)>>>;

struct AppState {
    store: SharedStore,
    running: RunningMap,
    terms: TermMap,
    pending_login: PendingLogin,
    /// update found by `update_check`, installed by `update_install`
    pending_update: Arc<Mutex<Option<tauri_plugin_updater::Update>>>,
    /// workdir → (indexed at, relative file paths) for @-mentions
    file_index: FileIndex,
}

/// Auth worker base URL — Cloudflare Workers deployment. Debug builds may
/// override it with RENVIEL_AUTH_URL (a `wrangler dev` local worker); release
/// builds ignore the env var so the bearer token can't be redirected.
fn auth_base() -> String {
    #[cfg(debug_assertions)]
    if let Ok(u) = std::env::var("RENVIEL_AUTH_URL") {
        return u;
    }
    "https://auth.renviel.com".into()
}

/// Synthetic token written by `account_dev_login`. Only honored in debug
/// builds — a release build treats it as an invalid session.
const DEV_TOKEN: &str = "dev-bypass";

fn is_dev_token(token: &str) -> bool {
    cfg!(debug_assertions) && token == DEV_TOKEN
}

fn sha256_hex(input: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(input.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// A mention that is a plain relative path under the workdir by its TEXT: no
/// root, drive or UNC / device prefix, no `..`, no URL. The same on every OS —
/// a Windows spelling in a prompt written on a Mac is no more wanted.
fn plain_relative_mention(rel: &str) -> bool {
    use std::path::Component;
    let b = rel.as_bytes();
    if b.is_empty() || rel.contains("://") || rel.contains('\0') {
        return false;
    }
    // `/x`, `\x`, `\\host\share`, `//host/share`, `\\?\…`, `C:x`
    if matches!(b[0], b'/' | b'\\') || b.get(1) == Some(&b':') {
        return false;
    }
    if rel.split(['/', '\\']).any(|c| c == "..") {
        return false;
    }
    std::path::Path::new(rel).components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

/// `@some/file.ts` tokens that name an existing file inside `workdir`.
fn mentioned_files(prompt: &str, workdir: &std::path::Path) -> Vec<PathBuf> {
    let root = match workdir.canonicalize() {
        Ok(r) => r,
        Err(_) => return Vec::new(),
    };
    let mut out: Vec<PathBuf> = Vec::new();
    // the prompt holds text nobody typed (issue bodies, a previous reply):
    // bound how many words are even looked at, not only how many resolve
    for rel in mention_tokens(prompt).into_iter().take(200) {
        // lexical first: canonicalize touches the filesystem, and on Windows an
        // absolute / UNC / device token replaces the root in `join`, so the
        // OS would open a share chosen by whoever wrote the text before the
        // containment check below ever ran
        if !plain_relative_mention(rel) {
            continue;
        }
        let Ok(abs) = root.join(rel).canonicalize() else { continue };
        // stay inside the workspace (no ../ escapes, no symlinks out)
        if abs.starts_with(&root) && abs.is_file() && !out.contains(&abs) {
            out.push(abs);
        }
        if out.len() >= 20 {
            break;
        }
    }
    // the containment check needs canonical paths; the agent gets the
    // everyday spelling (Windows canonicalize yields `\\?\C:\…`)
    out.into_iter().map(|p| plain_path(&p)).collect()
}

/// The `@path` mentions of a prompt: an `@` that starts a word, up to the
/// next whitespace (trailing punctuation dropped), or `@"a path/with
/// spaces.md"` — the composer quotes picked files whose names contain
/// whitespace, which a whitespace split would cut in half.
fn mention_tokens(prompt: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut word_start = true;
    let mut rest = prompt;
    while let Some(c) = rest.chars().next() {
        if c == '@' && word_start {
            let after = &rest[1..];
            // quoted form: the closing quote must be on the same line
            if let Some(q) = after.strip_prefix('"') {
                if let Some(end) = q.split('\n').next().and_then(|line| line.find('"')) {
                    out.push(&q[..end]);
                    rest = &q[end + 1..];
                    word_start = false;
                    continue;
                }
            }
            let end = after.find(char::is_whitespace).unwrap_or(after.len());
            out.push(after[..end].trim_end_matches(|c: char| ",.;:!?)]}\"'`".contains(c)));
            rest = &after[end..];
            word_start = false;
            continue;
        }
        word_start = c.is_whitespace();
        rest = &rest[c.len_utf8()..];
    }
    out
}

/// A session folder as stored: one typed with a `..` (a free-text default
/// folder like `~/code/../proj`) is stored as the folder it leads to, since
/// the editor's reads refuse any path with a `..` in it (`file:dot-dot`) and
/// would open nothing in that session. Anything else is kept as typed.
fn settled_workdir(p: PathBuf) -> PathBuf {
    if !p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return p;
    }
    std::fs::canonicalize(&p).map(|c| plain_path(&c)).unwrap_or(p)
}

/// `std::fs::canonicalize` on Windows returns the verbatim form
/// (`\\?\C:\proj\a.ts`, `\\?\UNC\server\share\…`), which git, cmd and
/// cwd-containment checks against a plain `C:\proj` reject. Other OSes
/// pass through untouched.
fn plain_path(p: &std::path::Path) -> PathBuf {
    if !cfg!(target_os = "windows") {
        return p.to_path_buf();
    }
    match p.to_str().and_then(strip_verbatim) {
        Some(s) => PathBuf::from(s),
        None => p.to_path_buf(),
    }
}

/// `\\?\C:\x` → `C:\x`, `\\?\UNC\srv\share\x` → `\\srv\share\x`; None for
/// anything else (`\\?\Volume{…}` has no plain spelling).
fn strip_verbatim(s: &str) -> Option<String> {
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return Some(format!(r"\\{rest}"));
    }
    let rest = s.strip_prefix(r"\\?\")?;
    let b = rest.as_bytes();
    (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\').then(|| rest.to_string())
}

/// A short session title from the first message — no model call, no tokens.
/// Drops code blocks, markdown and polite lead-ins ("can you…", "lütfen…"),
/// keeps the first sentence and cuts at a word boundary.
fn auto_title(text: &str) -> String {
    const MAX: usize = 52;
    // drop fenced code blocks
    let mut clean = String::new();
    let mut in_code = false;
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            in_code = !in_code;
            continue;
        }
        if !in_code {
            clean.push_str(line);
            clean.push('\n');
        }
    }
    let line = clean
        .lines()
        .map(|l| l.trim().trim_start_matches(['#', '>', '-', '*', ' ']).trim())
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .to_string();
    let mut t = line.split_whitespace().collect::<Vec<_>>().join(" ");
    const LEAD_INS: &[&str] = &[
        "hey, ", "hi, ", "please ", "pls ", "can you please ", "can you ", "could you please ",
        "could you ", "would you ", "i want you to ", "i need you to ", "i'd like you to ",
        "help me ", "let's ", "lets ", "lütfen ", "rica etsem ", "bana ", "şimdi ", "hadi ",
        "şunu ", "bir de ",
    ];
    // a request phrased politely ("can you …?") is a command, not a question
    let mut polite = false;
    loop {
        let lower = t.to_lowercase();
        match LEAD_INS.iter().find(|p| lower.starts_with(**p)) {
            // cut by chars to stay on a UTF-8 boundary
            Some(p) => {
                t = t.chars().skip(p.chars().count()).collect();
                polite = true;
            }
            None => break,
        }
    }
    for tail in [" lütfen", " please", " yardım eder misin", " yapar mısın", " eder misin"] {
        let lower = t.to_lowercase();
        let trimmed = lower.trim_end_matches(['?', '.', '!']);
        if trimmed.ends_with(tail) {
            let keep = trimmed.chars().count() - tail.chars().count();
            t = t.chars().take(keep).collect();
            polite = true;
        }
    }
    // first sentence only
    for sep in [". ", "? ", "! ", "; "] {
        if let Some(i) = t.find(sep) {
            if i >= 12 {
                t.truncate(i);
            }
        }
    }
    let mut t = t.trim().trim_end_matches(['.', ',', ':', ';']).trim().to_string();
    if polite {
        t = t.trim_end_matches(['?', '!']).trim().to_string();
    }
    if t.chars().count() > MAX {
        let cut: String = t.chars().take(MAX).collect();
        t = match cut.rfind(' ') {
            Some(i) if i > MAX / 2 => format!("{}…", &cut[..i]),
            _ => format!("{cut}…"),
        };
    }
    // a name in code keeps its case: `hesap.py` isn't "Hesap.py"
    let first = t.split(' ').next().unwrap_or("");
    let code = first.trim_end_matches([':', ',', '.', '?', '!']).contains(['.', '/', '\\', '_', '(', '`', '@']) || first.chars().skip(1).any(char::is_uppercase);
    if code {
        return t;
    }
    // capitalise — Turkish text gets İ for i
    let turkish = t.chars().any(|c| "ğüşıöçĞÜŞİÖÇ".contains(c));
    let mut chars = t.chars();
    let title = match chars.next() {
        Some('i') if turkish => format!("İ{}", chars.as_str()),
        Some(c) => c.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    };
    if title.is_empty() { "New session".into() } else { title }
}

/// `std::process::Command` that never flashes a console window on Windows.
fn quiet_cmd(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    let mut c = std::process::Command::new(program);
    engine::no_console_window_std(&mut c);
    c
}

/// Terminate a process and everything it spawned. Unix: children run in
/// their own process group (`process_group(0)` at spawn), so signal the
/// group; Windows: `taskkill /T` walks the tree.
fn kill_tree(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let _ = quiet_cmd("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .status();
    }
    #[cfg(not(target_os = "windows"))]
    signal_group(pid, "-TERM");
}

/// `kill_tree` that can't be ignored or handled: SIGKILL to the group.
/// Windows' `taskkill /F` is forceful already.
fn kill_tree_hard(pid: u32) {
    #[cfg(target_os = "windows")]
    kill_tree(pid);
    #[cfg(not(target_os = "windows"))]
    signal_group(pid, "-KILL");
}

/// `kill <sig> -- -<pgid>`; true when some process of the group got it
/// (`-0` = only ask whether the group still exists)
#[cfg(not(target_os = "windows"))]
fn signal_group(pgid: u32, sig: &str) -> bool {
    std::process::Command::new("kill")
        .args([sig, "--", &format!("-{pgid}")])
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

/// Open an http(s) URL in the system browser. Anything else is refused —
/// `open` / ShellExecute would happily launch local files and apps.
/// Windows goes through ShellExecuteW directly: `cmd /C start` re-parses the
/// URL, so `&` in a query string splits it into a second command.
fn open_in_browser(url: &str) -> std::io::Result<()> {
    let Some(url) = browser_url(url) else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "only http(s) and mailto URLs can be opened",
        ));
    };
    shell_open(&url)
}

/// What [`open_in_browser`] hands the OS: an http(s) or mailto URL (mailto:
/// has no path/host to abuse — it only opens the mail app), parsed and
/// written back, with nothing left that a handler's command line could read
/// as its own syntax. Windows puts the string into the registered handler's
/// `"%1"` as it is, so a raw `"` (an agent's `<a href='mailto:a" /a "C:\…'>`,
/// read with getAttribute) closed that argument and added the handler's own
/// switches; the url crate encodes quotes and spaces in an http(s) path and
/// any query, but not in mailto's opaque path. Encoding them there changes
/// nothing the mail app reads (RFC 6068 addresses are percent-decoded).
fn browser_url(url: &str) -> Option<String> {
    let u = tauri::Url::parse(url).ok()?;
    if !matches!(u.scheme(), "http" | "https" | "mailto") {
        return None;
    }
    let mut out = String::with_capacity(u.as_str().len());
    for c in u.as_str().chars() {
        if c.is_control() || matches!(c, ' ' | '"' | '<' | '>' | '`' | '^' | '|' | '{' | '}' | '\\') {
            let mut b = [0; 4];
            for byte in c.encode_utf8(&mut b).bytes() {
                out.push_str(&format!("%{byte:02X}"));
            }
        } else {
            out.push(c);
        }
    }
    Some(out)
}

/// Hand a URL or file path to the OS default handler (ShellExecuteW on
/// Windows — never `cmd /C start`, `&` in a URL splits the command).
pub(crate) fn shell_open(url: &str) -> std::io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let wide = |s: &str| {
            std::ffi::OsStr::new(s)
                .encode_wide()
                .chain(Some(0))
                .collect::<Vec<u16>>()
        };
        let (verb, file) = (wide("open"), wide(url));
        let rc = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        // ShellExecute returns a value > 32 on success
        if rc as isize > 32 {
            Ok(())
        } else {
            Err(std::io::Error::other(format!("ShellExecuteW failed ({})", rc as isize)))
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        hand_over(std::process::Command::new("open").arg(url))
    }
}

/// Starts a system program that does its work by itself (`open`). Its end is
/// waited for on a thread: unwaited, each one stayed in the process table as a
/// zombie until Renviel quit.
#[cfg(not(target_os = "windows"))]
fn hand_over(cmd: &mut std::process::Command) -> std::io::Result<()> {
    let mut child = cmd.spawn()?;
    std::thread::spawn(move || child.wait());
    Ok(())
}

/// The system settings page for `pane`, from a fixed list: the webview names a
/// page ("dictation", "privacy-mic", "privacy-speech"), never a URL. Dictation's
/// toasts offer it (macOS refuses speech recognition while Siri and Dictation
/// are both off, even with both permissions granted).
fn settings_pane_url(pane: &str) -> Option<&'static str> {
    #[cfg(target_os = "macos")]
    let url = match pane {
        "dictation" => Some("x-apple.systempreferences:com.apple.Keyboard-Settings.extension"),
        "privacy-mic" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"),
        "privacy-speech" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition"),
        "privacy-screen" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"),
        "privacy-accessibility" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"),
        _ => None,
    };
    #[cfg(not(target_os = "macos"))]
    let url = match pane {
        "privacy-mic" => Some("ms-settings:privacy-microphone"),
        "privacy-speech" => Some("ms-settings:privacy-speech"),
        _ => None,
    };
    url
}

#[tauri::command]
fn open_system_settings(pane: String) -> Result<(), String> {
    let url = settings_pane_url(&pane).ok_or_else(|| format!("no settings page named {pane:?}"))?;
    shell_open(url).map_err(|e| e.to_string())
}

/// "Open in browser" on an html/svg code block the agent wrote: the code
/// goes to a file under ~/.renviel/tmp/previews and opens in the default
/// browser — never inside the app's webview (agent output is untrusted).
/// An HTML page the agent made, opened in the system's browser from a link in
/// its answer or the turn's file card. Only a regular `.html` / `.htm` file
/// inside the session's folder or one of its extra folders (real paths):
/// agent HTML never runs inside the app's webview, and the webview can't
/// name any other file this way.
fn session_html_target(path: &str, workdir: &std::path::Path, extra: &[PathBuf]) -> Result<PathBuf, String> {
    let real = session_file_target(path, workdir, extra)?;
    let ext = real.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if ext != "html" && ext != "htm" {
        return Err("file:not-html".into());
    }
    Ok(real)
}

/// `p` with `.` and `..` taken as the text says (`a/b/../c` = `a/c`; `..`
/// stops at the root), without asking the disk. For comparing folders and
/// for Windows, which folds `..` this way before any lookup
/// (`session_walk`); elsewhere the disk takes `..` after links, so this is
/// not always the file a lookup of `p` finds.
fn lexical_path(p: &std::path::Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => match out.components().next_back() {
                Some(Component::Normal(_)) => {
                    out.pop();
                }
                Some(Component::RootDir | Component::Prefix(_)) => {}
                _ => out.push(".."),
            },
            c => out.push(c),
        }
    }
    out
}

/// The session's folder and its extra folders (an extra folder may be
/// relative to the session's).
fn session_roots(workdir: &std::path::Path, extra: &[PathBuf]) -> Vec<PathBuf> {
    std::iter::once(workdir.to_path_buf()).chain(extra.iter().map(|d| workdir.join(d))).collect()
}

/// Walks the path an agent's link (or `show_visual`'s data file) names, from
/// the session's folder, without following any link before its target was
/// judged (`link_walk`). Refused as `file:remote`: the raw
/// text when it may reach another machine (`deep_link::off_machine`), and
/// each path the walk would look up next, the targets of links included,
/// when it is another machine's or lies in a mounted network or automounter
/// file system (`deep_link::Machine::networked`): a link to `/net/<host>`,
/// `/Volumes/<a mounted share>` or `\\host\share` is refused from its text,
/// before the disk is asked about it. A `..` is the parent of the real
/// folder reached so far, where the disk takes it (`lnk/../x`; macOS's own
/// `/System/Cryptexes/App/../../..` is `/System/Volumes`); Windows folds `..`
/// from the text before any lookup, so there it is folded first
/// (`lexical_path`). A session folder on a share is walked from itself,
/// never above it: a `..` out of it, or an absolute link (even one back to
/// the share's own path), is refused. That is a folder another machine's by
/// its text (`/net/fileserver/proj`), and one the person reached through a
/// link of their own (`~/proj` linked to `/Volumes/nas/proj`): when the walk
/// from `/` is refused, `walk_chosen` tries again from that real folder.
/// Missing on the way, a loop or too many links: `file:missing`.
fn session_walk<D: link_walk::Disk>(
    disk: &mut D,
    path: &str,
    workdir: &std::path::Path,
    extra: &[PathBuf],
    machine: &deep_link::Machine,
) -> Result<link_walk::Found<D::Dir>, String> {
    if deep_link::off_machine(path) {
        return Err("file:remote".into());
    }
    let p = std::path::Path::new(path);
    let full = if p.is_absolute() { p.to_path_buf() } else { workdir.join(p) };
    let full = if cfg!(target_os = "windows") { lexical_path(&full) } else { full };
    let off = |q: &std::path::Path| machine.off(&q.to_string_lossy());
    let start = session_roots(workdir, extra)
        .iter()
        .map(|r| lexical_path(r))
        .filter(|r| off(r) && full.starts_with(r))
        .max_by_key(|r| r.components().count());
    walk_chosen(disk, &full, start.as_deref(), &|| session_roots(workdir, extra), &off).map_err(|e| e.code())
}

/// Folders the person chose (a session's folder and its extra folders),
/// asked for only when a walk is refused.
type Chosen<'a> = &'a dyn Fn() -> Vec<PathBuf>;

/// `full` walked from `/` (or from `start`); when that is refused, walked
/// again from the real folder of one of the `chosen` folders it lies in, when
/// that real folder is off this machine (`off`): the person's own link to a
/// share (`~/proj` linked to `/Volumes/nas/proj` or `/net/fileserver/proj`,
/// `C:\proj` to `\\nas\share\proj`) is followed as the CLI's own start
/// in that folder follows it, and the path is walked from there, named
/// through the link or by the real path, never above it (a `..` out of it,
/// an absolute link, a link to another host: refused). A chosen folder off
/// this machine by its own text is the caller's (`start`). Nothing is asked
/// about a chosen folder unless the first walk was refused.
fn walk_chosen<D: link_walk::Disk>(
    disk: &mut D,
    full: &std::path::Path,
    start: Option<&std::path::Path>,
    chosen: Chosen,
    off: &dyn Fn(&std::path::Path) -> bool,
) -> Result<link_walk::Found<D::Dir>, link_walk::Stop> {
    match link_walk::walk(disk, full, start, off) {
        Err(link_walk::Stop::Remote) => {}
        other => return other,
    }
    let mut best: Option<(PathBuf, PathBuf)> = None;
    for root in chosen() {
        let lex = lexical_path(&root);
        if off(&lex) {
            continue;
        }
        let Ok(real) = disk.real_folder(&root) else { continue };
        if !off(&real) {
            continue;
        }
        let moved = match full.strip_prefix(&lex) {
            Ok(rest) => real.join(rest),
            Err(_) if full.starts_with(&real) => full.to_path_buf(),
            Err(_) => continue,
        };
        if best.as_ref().is_none_or(|(s, _)| real.components().count() > s.components().count()) {
            best = Some((real, moved));
        }
    }
    let Some((start, moved)) = best else { return Err(link_walk::Stop::Remote) };
    link_walk::walk(disk, &moved, Some(&start), off)
}

/// Every session's folder and extra folders, for the editor's walk
/// (`walk_chosen`).
fn chosen_folders(store: &SharedStore) -> Vec<PathBuf> {
    let st = store.lock().unwrap();
    st.sessions
        .values()
        .flat_map(|s| session_roots(std::path::Path::new(&s.workdir), &s.extra_dirs.iter().map(PathBuf::from).collect::<Vec<_>>()))
        .collect()
}

/// The path an agent's link names, every link on it resolved and no `..`
/// left (`session_walk`); it may not exist.
#[cfg(all(test, unix))]
fn session_file_path(path: &str, workdir: &std::path::Path, extra: &[PathBuf]) -> Result<PathBuf, String> {
    session_walk(&mut link_walk::Real, path, workdir, extra, &deep_link::Machine::networked()).map(|f| f.path)
}

/// The walk of an agent's link on the real disk (`session_walk`).
pub(crate) fn session_file_walk(
    path: &str,
    workdir: &std::path::Path,
    extra: &[PathBuf],
) -> Result<link_walk::Found<link_walk::RealDir>, String> {
    session_walk(&mut link_walk::Real, path, workdir, extra, &deep_link::Machine::networked())
}

/// What a walk found, as a real path, when it is a regular file inside the
/// session's folder or one of its extra folders (`file:outside` otherwise).
pub(crate) fn session_file_inside(
    found: &link_walk::Found<link_walk::RealDir>,
    workdir: &std::path::Path,
    extra: &[PathBuf],
) -> Result<PathBuf, String> {
    if found.kind != link_walk::Kind::File {
        return Err("file:missing".into());
    }
    let real = link_walk::real_path(found).map_err(|_| "file:missing".to_string())?;
    for root in session_roots(workdir, extra) {
        if let Ok(r) = link_walk::real_folder(&root) {
            if real.starts_with(&r) {
                return Ok(real);
            }
        }
    }
    Err("file:outside".into())
}

/// A file an agent's link names, as a real path inside the session's folder
/// or one of its extra folders (a link may not open `~/.ssh/id_rsa` in the
/// editor). A path on another machine or a device, or a link to one, is
/// refused from its text before the disk is asked about it
/// (links: 2026-12-02, `session_walk`).
pub(crate) fn session_file_target(path: &str, workdir: &std::path::Path, extra: &[PathBuf]) -> Result<PathBuf, String> {
    session_file_inside(&session_file_walk(path, workdir, extra)?, workdir, extra)
}

/// The real path of a file an agent's link names, when it is inside the
/// session's folders (`session_file_target`); the chat opens it in the editor.
#[tauri::command(async)]
fn session_file(session_id: String, path: String, state: State<AppState>) -> Result<String, String> {
    let (workdir, extra) = {
        let st = state.store.lock().unwrap();
        let s = st.sessions.get(&session_id).ok_or("session not found")?;
        (PathBuf::from(&s.workdir), s.extra_dirs.iter().map(PathBuf::from).collect::<Vec<_>>())
    };
    Ok(plain_path(&session_file_target(&path, &workdir, &extra)?).to_string_lossy().into_owned())
}

#[tauri::command(async)]
fn open_session_html(session_id: String, path: String, state: State<AppState>) -> Result<(), String> {
    let (workdir, extra) = {
        let st = state.store.lock().unwrap();
        let s = st.sessions.get(&session_id).ok_or("session not found")?;
        (PathBuf::from(&s.workdir), s.extra_dirs.iter().map(PathBuf::from).collect::<Vec<_>>())
    };
    let real = session_html_target(&path, &workdir, &extra)?;
    shell_open(&plain_path(&real).to_string_lossy()).map_err(|e| e.to_string())
}

/// An html / svg code block as a visual of the session:
/// kept like a `show_visual` and drawn in the same sandboxed, network-less
/// frame. The person's click starts it, so any provider's blocks can be shown.
#[tauri::command(async)]
fn visual_from_block(session_id: String, code: String, state: State<AppState>) -> Result<String, String> {
    if !state.store.lock().unwrap().sessions.contains_key(&session_id) {
        return Err("session not found".into());
    }
    visuals::put(&session_id, "Code block", &code)
}

#[tauri::command(async)]
fn preview_html(code: String) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    if code.len() > 2_000_000 {
        return Err("too large to preview".into());
    }
    let dir = store::app_dir().join("tmp").join("previews");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let hash: String = Sha256::digest(code.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect();
    let path = dir.join(format!("preview-{hash}.html"));
    std::fs::write(&path, code).map_err(|e| e.to_string())?;
    shell_open(&path.to_string_lossy()).map_err(|e| e.to_string())
}

// ---------- tools / profiles ----------

// async: spawns `which`/`where` per missing CLI — on the main thread that
// stalled the window (startup, Recheck, after every install)
#[tauri::command(async)]
fn detect_tools(state: State<AppState>) -> ToolPaths {
    let settings = state.store.lock().unwrap().settings.clone();
    engine::detect_tools(&settings)
}

/// WKWebView dictation triggers a TCC check on the *responsible* process. A bare
/// binary spawned by a terminal/IDE keeps the parent as responsible process, so
/// TCC reads *its* Info.plist and kills us for its missing usage description.
/// Only report dictation as available when we're self-responsible (i.e. bundled
/// and launched via LaunchServices) — or when we can't determine it.
#[cfg(target_os = "macos")]
#[tauri::command]
fn dictation_supported() -> bool {
    const PROC_PIDRESPONSIBLE: libc::c_int = 20;
    let pid = unsafe { libc::getpid() };
    let mut responsible: libc::pid_t = 0;
    let ret = unsafe {
        libc::proc_pidinfo(
            pid,
            PROC_PIDRESPONSIBLE,
            0,
            &mut responsible as *mut libc::pid_t as *mut libc::c_void,
            std::mem::size_of::<libc::pid_t>() as libc::c_int,
        )
    };
    ret <= 0 || responsible == pid
}

/// No TCC-style launch check elsewhere. WebView2 exposes
/// `webkitSpeechRecognition` either way, but whether a recognition service
/// answers depends on the runtime version (newer ones fail with `network`),
/// so Chat finds out on the first attempt: it explains the error and turns
/// the mic off for a missing service.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn dictation_supported() -> bool {
    true
}

// async: reads every profile's auth files (kiro: its whole sqlite db) and is
// polled every 2 s while a sign-in is pending
#[tauri::command(async)]
fn list_profiles(state: State<AppState>, app: AppHandle) -> Vec<Profile> {
    // the files are read with the store lock released: a copy of the list
    // under it, the reads, then the results put back under it again
    // (every command waited behind these reads). An account
    // added meanwhile gets its name on the next call.
    // (two statements: a guard taken in the reading one would live through it)
    let copy = state.store.lock().unwrap().profiles.clone();
    // which of its two sign-ins a Grok account's file must hold goes by the
    // Grok that runs: the one named in Settings, if any
    if copy.iter().any(|p| p.provider == Provider::Grok) {
        let settings = state.store.lock().unwrap().settings.clone();
        engine::resolve_binary(Provider::Grok, &settings);
    }
    let found = read_profile_facts(&copy);
    let mut store = state.store.lock().unwrap();
    let mut changed = false;
    for p in &mut store.profiles {
        let Some(f) = found.get(&p.id) else { continue };
        if let Some(who) = &f.identity {
            changed |= readings_are_of(p, who);
        }
        p.account_hint = f.hint.clone();
        p.auth_kind = f.kind.clone();
        if let Some(plan) = &f.plan {
            p.plan_type = Some(plan.clone());
        }
    }
    if changed {
        store.save_profiles();
    }
    // merge duplicate sign-ins: same provider + same account identity (see
    // account_identity). Profiles in use are never dropped: referenced by a
    // session, or running a CLI right now — a second opinion runs on an
    // account no session refers to. A snapshot is exact: runs are claimed
    // under the store lock, held here (and account_identity reads files —
    // not under the running lock every turn event needs)
    let busy: std::collections::HashSet<String> =
        state.running.lock().unwrap().values().map(|e| e.profile_id.clone()).collect();
    let identity = |p: &Profile| found.get(&p.id).and_then(|f| f.identity.clone());
    let dupes = duplicate_profiles_by(&store.profiles, identity, |id| {
        busy.contains(id) || store.sessions.values().any(|s| s.profile_id == id)
    });
    let mut merged: Vec<Profile> = Vec::new();
    if !dupes.is_empty() {
        for id in &dupes {
            if let Some(pos) = store.profiles.iter().position(|p| &p.id == id) {
                merged.push(store.profiles.remove(pos));
            }
            let _ = app.emit("profile-merged", json!({ "id": id }));
        }
        store.save_profiles();
    }
    let out = store.profiles.clone();
    if !merged.is_empty() {
        // a dropped duplicate leaves no trace: its CLI's own logout first (a
        // login kept outside the home, see cli_logout_command), then the home,
        // a token typed into Renviel and the model catalog. On a
        // thread: the logout may take seconds, and this list is polled — the
        // store lock is not held for it. The rows are already gone from the
        // store, so no turn can start on them meanwhile.
        let settings = store.settings.clone();
        drop(store);
        std::thread::spawn(move || {
            for p in merged {
                forget_cli_login(&p, &settings);
                if let Some(h) = &p.home_dir {
                    remove_profile_home(h);
                }
                store::clear_provider_key(&p.id);
                catalog::forget_profile(&p.id);
                claude_commands::forget(&p.id);
            }
        });
    }
    out
}

/// `who` (account_identity) is signed in: what was read about somebody else, or
/// before a sign-out nobody noted the name of, goes (limits, credits, plan, the
/// day the sign-in ends). Shown on, they were the next person's until a turn of
/// theirs reported its own. True = the account changed.
fn readings_are_of(p: &mut Profile, who: &str) -> bool {
    // (a workspace that couldn't be read just now isn't another one)
    let same = |of: &str| match (of.split_once('\n'), who.split_once('\n')) {
        (Some((a, x)), Some((b, y))) => a == b && (x == y || x.is_empty() || y.is_empty()),
        _ => of == who,
    };
    if let Some(of) = p.readings_of.as_deref().filter(|of| same(of)) {
        let fuller = of.len() < who.len();
        if fuller {
            p.readings_of = Some(who.to_string());
        }
        return fuller;
    }
    if p.readings_of.is_some() || p.account_hint.is_none() {
        p.quota = None;
        p.credits_balance = None;
        p.plan_type = None;
        p.login_expires_at = None;
    }
    p.readings_of = Some(who.to_string());
    true
}

/// Later sign-ins of an account listed before them (see account_identity)
/// that `in_use` doesn't hold on to — the ones list_profiles merges away.
#[cfg(test)]
fn duplicate_profiles(profiles: &[Profile], in_use: impl Fn(&str) -> bool) -> Vec<String> {
    duplicate_profiles_by(profiles, account_identity, in_use)
}

/// [`duplicate_profiles`] with the identities read beforehand.
fn duplicate_profiles_by(
    profiles: &[Profile],
    identity: impl Fn(&Profile) -> Option<String>,
    in_use: impl Fn(&str) -> bool,
) -> Vec<String> {
    let mut seen: std::collections::HashSet<(Provider, String)> = Default::default();
    profiles
        .iter()
        .filter(|p| identity(p).is_some_and(|identity| !seen.insert((p.provider, identity))) && !in_use(&p.id))
        .map(|p| p.id.clone())
        .collect()
}

/// What `list_profiles` reads from an account's files.
struct ProfileFacts {
    hint: Option<String>,
    kind: Option<String>,
    plan: Option<String>,
    identity: Option<String>,
}

/// Reads them for each account of `profiles` (no lock needed: a copy).
fn read_profile_facts(profiles: &[Profile]) -> HashMap<String, ProfileFacts> {
    profiles
        .iter()
        .map(|p| {
            // who it is goes by the name read now: by the stored one a second
            // sign-in of the same person was only noticed at the next listing
            let p = &Profile { account_hint: account_hint(p), ..p.clone() };
            let f = ProfileFacts { hint: p.account_hint.clone(), kind: auth_kind(p), plan: codex_plan(p), identity: account_identity(p) };
            (p.id.clone(), f)
        })
        .collect()
}

/// Wipe a profile's isolated home — only ever one of ours under
/// ~/.renviel/profiles, never a path that merely is recorded in
/// profiles.json (`..` would walk out of it while still "starting with" it).
fn remove_profile_home(home: &std::path::Path) {
    if owned_profile_home(home, &store::app_dir().join("profiles")) {
        let _ = std::fs::remove_dir_all(home);
    }
}

fn owned_profile_home(home: &std::path::Path, profiles_dir: &std::path::Path) -> bool {
    home.starts_with(profiles_dir)
        && home != profiles_dir
        && !home.components().any(|c| matches!(c, std::path::Component::ParentDir))
}

/// How long a CLI's own logout may run when an account is removed. Removal
/// never waits longer than this for it.
const CLI_LOGOUT_CAP: std::time::Duration = std::time::Duration::from_secs(5);

/// `<bin> auth logout` as `profile`, or None when this account keeps no login
/// outside its home. Claude Code on macOS only: it writes its OAuth token to a
/// Keychain item named after the config dir (`Claude Code-credentials-<first 8
/// hex of sha256(CLAUDE_CONFIG_DIR)>`, account = $USER) and removes it only in
/// its own logout, so wiping the home would leave a valid refresh token in the
/// person's keychain that no screen can reach again. Windows keeps the login
/// in `<home>/.credentials.json`, which goes with the home. Other CLIs'
/// keychain keying wasn't established (Copilot's may be shared by profiles),
/// so nothing is run for them.
///
/// The command gets the environment a turn gets (`engine::cli_env_ops`), so
/// the CLI derives the very item name it signed in under. Only ever a home of
/// ours: a profile with no `home_dir` resolves to the person's own `~/.claude`,
/// and logging THAT out is not what removing an account means.
fn cli_logout_command(bin: &std::path::Path, profile: &Profile, settings: &Settings) -> Option<std::process::Command> {
    if !cfg!(target_os = "macos") || profile.provider != Provider::Claude {
        return None;
    }
    let home = profile.home_dir.as_deref()?;
    if !owned_profile_home(home, &store::app_dir().join("profiles")) {
        return None;
    }
    let mut cmd = engine::base_std_command(bin);
    cmd.args(["auth", "logout"]);
    for op in engine::cli_env_ops(profile, settings) {
        match op {
            engine::EnvOp::Set(k, v) => {
                cmd.env(k, v);
            }
            engine::EnvOp::Remove(k) => {
                cmd.env_remove(k);
            }
        }
    }
    // an inherited override of the keychain item's name would point the
    // logout at whatever item it names — never one of this profile's
    cmd.env_remove("CLAUDE_SECURESTORAGE_CONFIG_DIR");
    cmd.env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // not the folder the app was started from (a project's own CLAUDE.md / settings)
    engine::pin_to_app_dir(&mut cmd);
    // own group: a timeout stops whatever the CLI spawned, too
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    engine::no_console_window_std(&mut cmd);
    Some(cmd)
}

/// Runs `cmd` to its end within `cap`; on the deadline the whole group is
/// killed. True only for exit 0 — callers treat everything else as "it
/// didn't", never as an error to show.
fn run_capped(mut cmd: std::process::Command, cap: std::time::Duration) -> bool {
    let Ok(mut child) = cmd.spawn() else {
        return false;
    };
    let deadline = std::time::Instant::now() + cap;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            _ => {
                kill_tree_hard(child.id());
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

/// Best effort, before an account's home is wiped: the CLI's own logout, so a
/// login it keeps outside the home goes too. Never fails and never waits past
/// `CLI_LOGOUT_CAP`; a missing CLI or a refusal changes nothing about the
/// removal that follows.
fn forget_cli_login(profile: &Profile, settings: &Settings) {
    if !cfg!(target_os = "macos") || profile.provider != Provider::Claude {
        return;
    }
    let Some(bin) = engine::resolve_binary(profile.provider, settings) else {
        return;
    };
    if let Some(cmd) = cli_logout_command(&bin, profile, settings) {
        run_capped(cmd, CLI_LOGOUT_CAP);
    }
}

#[cfg(test)]
mod cli_logout_tests {
    use super::*;

    fn claude_profile(home: Option<PathBuf>) -> Profile {
        Profile {
            id: "p-logout".into(),
            provider: Provider::Claude,
            label: "Work".into(),
            home_dir: home,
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

    fn owned_home(name: &str) -> PathBuf {
        let h = store::app_dir().join("profiles").join(format!("{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&h);
        std::fs::create_dir_all(&h).unwrap();
        h
    }

    fn env_of(cmd: &std::process::Command, key: &str) -> Option<Option<String>> {
        cmd.get_envs()
            .find(|(k, _)| *k == std::ffi::OsStr::new(key))
            .map(|(_, v)| v.map(|v| v.to_string_lossy().into_owned()))
    }

    /// The logout is Claude's, on macOS, for a home of ours — and gets the
    /// turn's environment (the profile's home as CLAUDE_CONFIG_DIR, the login
    /// token variable stripped) minus anything that could rename the item.
    #[test]
    fn the_logout_runs_as_the_profile_and_only_for_claude_homes_of_ours() {
        let home = owned_home("logout-cmd");
        let settings = Settings::default();
        let bin = std::path::Path::new("/nonexistent/claude");
        let cmd = cli_logout_command(bin, &claude_profile(Some(home.clone())), &settings);
        if !cfg!(target_os = "macos") {
            assert!(cmd.is_none(), "Windows keeps the login in the home, which is removed with it");
            return;
        }
        let cmd = cmd.expect("a Claude profile with a home of ours");
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), ["auth", "logout"]);
        assert_eq!(
            env_of(&cmd, "CLAUDE_CONFIG_DIR"),
            Some(Some(home.to_string_lossy().into_owned())),
            "the CLI derives its keychain item from this directory"
        );
        assert_eq!(env_of(&cmd, "CLAUDE_CODE_OAUTH_TOKEN"), Some(None), "an inherited token is stripped");
        assert_eq!(
            env_of(&cmd, "CLAUDE_SECURESTORAGE_CONFIG_DIR"),
            Some(None),
            "an inherited override would aim the logout at another item"
        );
        // nothing for: no home (it would resolve to the person's own ~/.claude),
        // a home outside ours, a path that walks out, another provider
        assert!(cli_logout_command(bin, &claude_profile(None), &settings).is_none());
        assert!(cli_logout_command(bin, &claude_profile(Some(PathBuf::from("/Users/me/.claude"))), &settings).is_none());
        let escaping = store::app_dir().join("profiles").join("..").join("elsewhere");
        assert!(cli_logout_command(bin, &claude_profile(Some(escaping)), &settings).is_none());
        let mut other = claude_profile(Some(home.clone()));
        other.provider = Provider::Copilot;
        assert!(cli_logout_command(bin, &other, &settings).is_none(), "Copilot's keychain keying isn't established");
        let _ = std::fs::remove_dir_all(&home);
    }

    /// A stand-in `claude`: the command runs, is given the profile's
    /// directory, and a missing / failing / hanging CLI is only "false".
    #[cfg(unix)]
    #[test]
    fn a_failing_missing_or_hanging_cli_never_blocks_removal() {
        use std::os::unix::fs::PermissionsExt;
        let home = owned_home("logout-run");
        let log = home.join("log.txt");
        let script = home.join("fake-claude");
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\nprintf '%s|%s' \"$*\" \"$CLAUDE_CONFIG_DIR\" > '{}'\n{}\n",
                log.display(),
                "case \"$FAKE_MODE\" in fail) exit 3;; hang) sleep 30 & echo $! > \"$CLAUDE_CONFIG_DIR/child.pid\"; wait;; esac"
            ),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let settings = Settings::default();
        let profile = claude_profile(Some(home.clone()));
        if cfg!(target_os = "macos") {
            let cmd = cli_logout_command(&script, &profile, &settings).unwrap();
            assert!(run_capped(cmd, std::time::Duration::from_secs(10)), "exit 0");
            assert_eq!(
                std::fs::read_to_string(&log).unwrap(),
                format!("auth logout|{}", home.display())
            );
            let mut cmd = cli_logout_command(&script, &profile, &settings).unwrap();
            cmd.env("FAKE_MODE", "fail");
            assert!(!run_capped(cmd, std::time::Duration::from_secs(10)), "a refusal is just false");
            // a hang: killed at the cap, with what it started
            let mut cmd = cli_logout_command(&script, &profile, &settings).unwrap();
            cmd.env("FAKE_MODE", "hang");
            let started = std::time::Instant::now();
            assert!(!run_capped(cmd, std::time::Duration::from_millis(400)));
            assert!(started.elapsed() < std::time::Duration::from_secs(5), "returned at the cap, not when sleep ended");
            let child: u32 = std::fs::read_to_string(home.join("child.pid")).unwrap().trim().parse().unwrap();
            let gone = (0..40).any(|_| {
                std::thread::sleep(std::time::Duration::from_millis(50));
                !std::process::Command::new("kill").args(["-0", &child.to_string()]).output().unwrap().status.success()
            });
            assert!(gone, "the process group was killed with it");
        }
        // a program that isn't there
        assert!(!run_capped(std::process::Command::new(home.join("no-such-cli")), std::time::Duration::from_secs(1)));
        let _ = std::fs::remove_dir_all(&home);
    }

    /// The real thing, against a THROWAWAY keychain item (the service name a
    /// throwaway profile home derives, never anyone's login): the installed
    /// Claude Code's own logout deletes it. Ignored: it writes to the login
    /// keychain and runs a real CLI. Run it with the network denied:
    ///
    ///   RENVIEL_CLAUDE_BIN=<claude> sandbox-exec -f <profile denying
    ///   network-outbound except localhost> <test binary> real_claude_logout --ignored
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn real_claude_logout_removes_the_keychain_item_of_its_config_dir() {
        let bin = PathBuf::from(std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN"));
        let user = std::env::var("USER").expect("USER");
        let home = owned_home("logout-real");
        let service = format!("Claude Code-credentials-{}", &sha256_hex(&home.to_string_lossy())[..8]);
        let present = || {
            std::process::Command::new("security")
                .args(["find-generic-password", "-a", &user, "-s", &service])
                .output()
                .unwrap()
                .status
                .success()
        };
        assert!(!present(), "the throwaway service name already exists: {service}");
        let added = std::process::Command::new("security")
            .args(["add-generic-password", "-a", &user, "-s", &service, "-w", "dummy-not-a-token"])
            .output()
            .unwrap();
        assert!(added.status.success(), "the throwaway item could not be created");
        assert!(present());
        let mut cmd = cli_logout_command(&bin, &claude_profile(Some(home.clone())), &Settings::default()).unwrap();
        // a run started from inside Claude Code inherits its session variables
        for (k, _) in std::env::vars() {
            if (k.starts_with("CLAUDE_") || k.starts_with("ANTHROPIC_")) && k != "CLAUDE_CONFIG_DIR" {
                cmd.env_remove(k);
            }
        }
        let exited_ok = run_capped(cmd, std::time::Duration::from_secs(20));
        let still_there = present();
        if still_there {
            let _ = std::process::Command::new("security")
                .args(["delete-generic-password", "-a", &user, "-s", &service])
                .output();
        }
        let _ = std::fs::remove_dir_all(&home);
        assert!(exited_ok, "claude auth logout exits 0");
        assert!(!still_there, "the CLI's logout removed the item ({service})");
    }
}

/// Who a sign-in is, for the duplicate merge in list_profiles. Only hints
/// with an email ('@') identify an account — "credentials present" can't
/// tell users apart. The email alone isn't enough either: one email can hold
/// a personal plan AND a work workspace / org (codex `chatgpt_account_id`,
/// claude `organizationUuid`) — separate accounts whose second sign-in the
/// merge used to delete, credentials included.
fn account_identity(p: &Profile) -> Option<String> {
    // a GitHub sign-in names its user, not an email; the same name on a
    // company's own GitHub is someone else
    if p.provider == Provider::Copilot && p.endpoint.is_none() {
        return copilot_user(&p.home_dir.clone().unwrap_or_else(|| p.provider.default_home())).map(|(host, login)| format!("{login}\n{host}"));
    }
    let hint = p.account_hint.as_deref().filter(|h| h.contains('@'))?;
    let home = p.home_dir.clone().unwrap_or_else(|| p.provider.default_home());
    let workspace = match p.provider {
        Provider::Codex => codex_claims(&home).and_then(|c| {
            c.get("https://api.openai.com/auth")?
                .get("chatgpt_account_id")?
                .as_str()
                .map(String::from)
        }),
        Provider::Claude => read_json(&home.join(".claude.json"))
            .and_then(|v| v.pointer("/oauthAccount/organizationUuid")?.as_str().map(String::from)),
        _ => None,
    };
    Some(format!("{hint}\n{}", workspace.unwrap_or_default()))
}

/// The ChatGPT plan a Codex sign-in carries (`chatgpt_plan_type` in the
/// id_token: "free", "go", "plus", …), read locally right after the sign-in so
/// the app can say a plan the Codex CLI isn't offered on (Free and Go). None
/// for an endpoint account or no sign-in.
fn codex_plan(p: &Profile) -> Option<String> {
    if p.provider != Provider::Codex || p.endpoint.is_some() {
        return None;
    }
    let home = p.home_dir.clone().unwrap_or_else(|| p.provider.default_home());
    let plan = codex_claims(&home)?
        .get("https://api.openai.com/auth")?
        .get("chatgpt_plan_type")?
        .as_str()?
        .trim()
        .to_ascii_lowercase();
    (!plan.is_empty() && plan.len() <= 64 && plan.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
        .then_some(plan)
}

/// The claims of codex's id_token (`$CODEX_HOME/auth.json`), decoded locally.
fn codex_claims(home: &std::path::Path) -> Option<serde_json::Value> {
    use base64::Engine;
    let v = read_json(&home.join("auth.json"))?;
    let payload = v.get("tokens")?.get("id_token")?.as_str()?.split('.').nth(1)?;
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(payload).ok()?;
    serde_json::from_slice(&raw).ok()
}

/// The signed-in Claude account (email) of a CLAUDE_CONFIG_DIR. On macOS
/// Claude Code keeps the OAuth token in the Keychain — `.credentials.json`
/// only exists on Windows/Linux — but every platform records the account in
/// `.claude.json` → `oauthAccount` once /login completes (and drops it on
/// /logout). The file exists before login too, so only that key counts.
fn claude_account(home: &std::path::Path) -> Option<String> {
    let raw = std::fs::read_to_string(home.join(".claude.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let acct = v.get("oauthAccount")?.as_object()?;
    let email = acct
        .get("emailAddress")
        .and_then(|e| e.as_str())
        .map(str::trim)
        .filter(|e| !e.is_empty());
    Some(email.map(String::from).unwrap_or_else(|| "logged in".into()))
}

fn read_json(path: &std::path::Path) -> Option<serde_json::Value> {
    serde_json::from_str(&strip_json_comments(&std::fs::read_to_string(path).ok()?)).ok()
}

/// JSONC → JSON: drop `//` and `/* */` comments outside strings (copilot's
/// config.json starts with `// This file is managed automatically.`)
fn strip_json_comments(src: &str) -> String {
    let mut out = String::with_capacity(src.len());
    let mut chars = src.chars().peekable();
    let (mut in_str, mut escaped) = (false, false);
    while let Some(c) = chars.next() {
        if in_str {
            out.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_str = false;
            }
            continue;
        }
        match (c, chars.peek()) {
            ('"', _) => {
                in_str = true;
                out.push(c);
            }
            ('/', Some('/')) => {
                for n in chars.by_ref() {
                    if n == '\n' {
                        out.push('\n');
                        break;
                    }
                }
            }
            ('/', Some('*')) => {
                chars.next();
                let mut prev = ' ';
                for n in chars.by_ref() {
                    if prev == '*' && n == '/' {
                        break;
                    }
                    prev = n;
                }
            }
            _ => out.push(c),
        }
    }
    out
}

/// Copilot CLI keeps the token in the OS keychain but records who signed in
/// in `$COPILOT_HOME/config.json` (JSONC — it opens with `//` comments, which
/// plain serde rejected, so no copilot login was ever detected):
/// lastLoggedInUser / loggedInUsers[].login, snake_case in old versions.
fn copilot_account(home: &std::path::Path) -> Option<String> {
    copilot_user(home).map(|(_, login)| login)
}

/// (host, login) of the GitHub user this Copilot home is signed in to
fn copilot_user(home: &std::path::Path) -> Option<(String, String)> {
    for file in ["config.json", "settings.json"] {
        let Some(v) = read_json(&home.join(file)) else { continue };
        let last = v.get("lastLoggedInUser").or_else(|| v.get("last_logged_in_user"));
        let users = v.get("loggedInUsers").or_else(|| v.get("logged_in_users"));
        let user = [last, users.and_then(|u| u.as_array()).and_then(|a| a.first())]
            .into_iter()
            .flatten()
            .find_map(|u| Some((u, u.get("login")?.as_str().filter(|l| !l.is_empty())?)));
        if let Some((u, login)) = user {
            let host = u.get("host").and_then(|h| h.as_str()).unwrap_or("https://github.com");
            return Some((host.trim_end_matches('/').to_ascii_lowercase(), login.to_string()));
        }
    }
    None
}

/// The entries of grok's `auth.json` (scope → credentials) the installed Grok
/// signs in with. Both generations keep theirs in that one file and neither
/// takes the other's: 2.x reads `cursor::session`, 1.x its own service's
/// address (never the SuperGrok link 2.x adds, `…::xai-subscription`). `two`
/// None = the version isn't known, and any entry counts.
fn grok_sign_in(auth: &serde_json::Value, two: Option<bool>) -> Option<serde_json::Value> {
    // a sign-in on Cursor's page, or by the account's own `auth_provider_command`
    const TWO: [&str; 2] = ["cursor::session", "auth_command::session"];
    let all = auth.as_object()?;
    let mine: serde_json::Map<String, serde_json::Value> = all
        .iter()
        .filter(|(scope, _)| match two {
            Some(true) => TWO.contains(&scope.as_str()),
            Some(false) => !TWO.contains(&scope.as_str()) && !scope.ends_with("::xai-subscription"),
            None => true,
        })
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    (!mine.is_empty()).then_some(serde_json::Value::Object(mine))
}

/// The email of the account `$GROK_HOME/auth.json` holds for the installed
/// Grok, from an `email` field or the id_token's claims (read locally, like
/// codex's). "logged in" when neither is there.
fn grok_account(home: &std::path::Path, two: Option<bool>) -> Option<String> {
    let v = grok_sign_in(&read_json(&home.join("auth.json"))?, two)?;
    fn find<'a>(v: &'a serde_json::Value, key: &str) -> Option<&'a str> {
        match v {
            serde_json::Value::Object(o) => o
                .get(key)
                .and_then(|x| x.as_str())
                .or_else(|| o.values().find_map(|x| find(x, key))),
            serde_json::Value::Array(a) => a.iter().find_map(|x| find(x, key)),
            _ => None,
        }
    }
    let from_jwt = || {
        use base64::Engine;
        let payload = find(&v, "id_token")?.split('.').nth(1)?;
        let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(payload).ok()?;
        let claims: serde_json::Value = serde_json::from_slice(&raw).ok()?;
        claims.get("email")?.as_str().map(String::from)
    };
    Some(
        find(&v, "email")
            .map(String::from)
            .or_else(from_jwt)
            .unwrap_or_else(|| "logged in".into()),
    )
}

fn account_hint(p: &Profile) -> Option<String> {
    // an account on a custom endpoint is named by where it goes (its host)
    if let Some(ep) = &p.endpoint {
        return Some(endpoint_host(&ep.base_url));
    }
    let home = p
        .home_dir
        .clone()
        .unwrap_or_else(|| p.provider.default_home());
    match p.provider {
        Provider::Codex => {
            let claims = codex_claims(&home)?;
            claims
                .get("email")
                .or_else(|| claims.get("preferred_username"))
                .and_then(|e| e.as_str())
                .map(|s| s.to_string())
                .or_else(|| Some("logged in".into()))
        }
        Provider::Claude => claude_account(&home).or_else(|| {
            home.join(".credentials.json")
                .exists()
                .then(|| "credentials present".to_string())
        }),
        Provider::OpenCode => opencode_auth_ids(&home.join("opencode/auth.json")),
        Provider::Copilot => copilot_account(&home),
        Provider::Grok => grok_account(&home, engine::grok_2_installed()),
        // the services its auth.json holds (pi writes `{}` before any sign-in); see pi.rs
        Provider::Pi => pi::account_hint(&home),
        // the agent's token file says a sign-in exists; it names no account
        // (Renviel never reads the token or asks Google who it belongs to)
        Provider::Antigravity => antigravity::signed_in(&home).then(|| "Google account".to_string()),
    }
}

/// The provider ids an OpenCode-style auth.json is signed in to
/// (`{"provider-id": {…}}`), as the account label.
fn opencode_auth_ids(auth: &std::path::Path) -> Option<String> {
    let raw = std::fs::read_to_string(auth).ok()?;
    let v = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    let ids: Vec<&str> = v.as_object()?.keys().map(|k| k.as_str()).collect();
    (!ids.is_empty()).then(|| ids.join(", "))
}

/// "oauth" | "apikey" | None for an OpenCode-style auth.json
/// (`{"provider-id": {"type": "oauth"|"api", …}}`). The key of a flat-rate
/// coding plan (`zai-coding-plan`, `xiaomi-token-plan-cn`…) is a subscription,
/// not per-token billing; a plan next to a pay-per-token key stays "apikey",
/// so the guard still covers it. A real sign-in wins, as it always did.
fn opencode_auth_kind(auth: &std::path::Path) -> Option<String> {
    let raw = std::fs::read_to_string(auth).ok()?;
    let v = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    let obj = v.as_object()?;
    let (mut any_oauth, mut any_api, mut any_plan) = (false, false, false);
    for (id, e) in obj {
        match e.get("type").and_then(|t| t.as_str()) {
            Some("oauth") => any_oauth = true,
            _ if model::opencode_plan_id(id) => any_plan = true,
            _ => any_api = true,
        }
    }
    if any_oauth || (any_plan && !any_api) {
        Some("oauth".into())
    } else if any_api {
        Some("apikey".into())
    } else {
        None
    }
}

/// Detect whether a profile's credentials are subscription OAuth or a
/// pay-per-token API key. Returns "oauth" | "apikey" | None(unknown).
/// Uses `p.account_hint` as it stands (list_profiles sets it first).
fn auth_kind(p: &Profile) -> Option<String> {
    // a token for somebody's API: it bills per token (or by the endpoint's plan)
    if p.endpoint.is_some() {
        return Some("apikey".into());
    }
    let home = p
        .home_dir
        .clone()
        .unwrap_or_else(|| p.provider.default_home());
    let env_set = |vars: &[&str]| vars.iter().any(|v| std::env::var_os(v).is_some());
    match p.provider {
        Provider::Codex => {
            // auth.json: auth_mode "chatgpt" → ChatGPT subscription OAuth;
            // anything else with a usable key → API billing
            if let Ok(raw) = std::fs::read_to_string(home.join("auth.json")) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                    return match v.get("auth_mode").and_then(|m| m.as_str()) {
                        Some("chatgpt") => Some("oauth".into()),
                        Some(_) => Some("apikey".into()),
                        None => {
                            if v.get("tokens").is_some() {
                                Some("oauth".into())
                            } else if v
                                .get("OPENAI_API_KEY")
                                .and_then(|k| k.as_str())
                                .map(|k| !k.is_empty())
                                .unwrap_or(false)
                            {
                                Some("apikey".into())
                            } else {
                                None
                            }
                        }
                    };
                }
            }
            if env_set(&["OPENAI_API_KEY"]) {
                Some("apikey".into())
            } else {
                None
            }
        }
        Provider::Claude => {
            if home.join(".credentials.json").exists() || claude_account(&home).is_some() {
                return Some("oauth".into());
            }
            // env keys bill per-token even when keychain OAuth exists —
            // flag them so the user knows what to unset
            if env_set(&["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) {
                Some("apikey".into())
            } else {
                None
            }
        }
        // a service signed in with an account is a subscription; only API keys bill per token
        Provider::Pi => pi::auth_kind(&home).map(String::from),
        Provider::Grok => {
            if grok_account(&home, engine::grok_2_installed()).is_some() {
                return Some("oauth".into());
            }
            if env_set(p.provider.billing_env_vars()) {
                Some("apikey".into())
            } else {
                None
            }
        }
        Provider::OpenCode => opencode_auth_kind(&home.join("opencode/auth.json")),
        _ => {
            // subscription-first providers (copilot, antigravity):
            // a detected login means account login, not API keys. The hint
            // list_profiles just computed — detecting it again read kiro's
            // a file a second time on every 2 s poll
            p.account_hint.as_ref().map(|_| "oauth".into())
        }
    }
}

#[tauri::command]
fn create_profile(provider: Provider, label: String, isolate: bool, state: State<AppState>) -> Profile {
    let id = uuid::Uuid::new_v4().to_string();
    let home_dir = if isolate {
        let dir = store::app_dir().join("profiles").join(&id);
        let _ = std::fs::create_dir_all(&dir);
        Some(dir)
    } else {
        None
    };
    let p = Profile {
        id,
        provider,
        label,
        home_dir,
        account_hint: None,
        auth_kind: None,
        quota: None,
        plan_type: None,
        credits_balance: None,
        sync_setup: false,
        endpoint: None,
        login_expires_at: None, readings_of: None, created_at: now(),
    };
    let mut store = state.store.lock().unwrap();
    store.profiles.push(p.clone());
    store.save_profiles();
    p
}

/// a turn or second opinion is running on `profile_id`'s CLI
fn profile_busy(running: &HashMap<String, RunEntry>, profile_id: &str) -> bool {
    running.values().any(|e| e.profile_id == profile_id)
}

/// login_profile's refusal while a run uses the account (the webview words
/// it: api.ts `signInBusy`).
const SIGN_IN_BUSY: &str = "sign-in-busy";

/// An Antigravity sign-in's start: refused while a run uses the account (its
/// agent reads the token this moves), else the token goes aside
/// (`antigravity::put_token_aside`) and comes back if the sign-in fails.
fn acp_sign_in_aside(running: &HashMap<String, RunEntry>, profile_id: &str, home: &std::path::Path) -> Result<(), String> {
    if profile_busy(running, profile_id) {
        return Err(SIGN_IN_BUSY.into());
    }
    antigravity::put_token_aside(home).map_err(|e| format!("couldn't set the earlier sign-in aside: {e}"))
}

// async + the home is wiped after the store lock is released: a well-used
// home holds thousands of files (Defender scans each on Windows), and the
// window — and every command needing the store — froze meanwhile
#[tauri::command(async)]
fn delete_profile(id: String, state: State<AppState>) -> Result<(), String> {
    let (removed, settings) = {
        let mut store = state.store.lock().unwrap();
        // deleting the home mid-turn pulls auth/session files out from under
        // the running CLI — by the profile each run really uses: a second
        // opinion runs under `<sid>::second` with another session's account
        if profile_busy(&state.running.lock().unwrap(), &id) {
            return Err("a turn is running on this account — stop it first".into());
        }
        let removed = store.profiles.iter().find(|p| p.id == id).cloned();
        store.profiles.retain(|p| p.id != id);
        store.save_profiles();
        (removed, store.settings.clone())
    };
    // the profile is gone from the store, so no new turn can start on it
    if let Some(p) = removed {
        stop_login(&p.id, Some(&p));
        // the CLI's own logout first, while its config dir is still there: a
        // login kept outside the home (Claude Code's keychain item) goes with
        // the account, as the Settings button promises. Best effort, ≤ 5 s
        forget_cli_login(&p, &settings);
        if let Some(h) = &p.home_dir {
            remove_profile_home(h);
        }
        // an API key typed into Renviel lives in the keychain, not the home
        store::clear_provider_key(&p.id);
        catalog::forget_profile(&p.id);
                claude_commands::forget(&p.id);
    }
    Ok(())
}

/// The providers of the stored accounts this build no longer has (one id per
/// account; `Store::removed_profiles`), for Settings → Data's row.
#[tauri::command]
fn removed_provider_data(state: State<AppState>) -> Vec<String> {
    let store = state.store.lock().unwrap();
    store
        .removed_profiles
        .iter()
        .filter(|v| store::removed_profile_of(v).is_some())
        .filter_map(|v| v.get("provider").and_then(|p| p.as_str()).map(String::from))
        .collect()
}

/// Removes what the accounts of removed providers left: each one's home under
/// `~/.renviel/profiles` (sign-ins, keys, settings the CLI kept there) and the
/// key Renviel kept for it in the keychain, then forgets the entries. Their
/// sessions stay (they show "switch account"). Returns how many went.
#[tauri::command(async)]
fn remove_removed_provider_data(state: State<AppState>) -> Result<usize, String> {
    let gone: Vec<(String, Option<std::path::PathBuf>)> = {
        let mut store = state.store.lock().unwrap();
        let entries = std::mem::take(&mut store.removed_profiles);
        store.save_profiles();
        entries.iter().filter_map(store::removed_profile_of).collect()
    };
    // after the lock: a well-used home holds thousands of files
    for (id, home) in &gone {
        if let Some(h) = home {
            remove_profile_home(h);
        }
        store::clear_provider_key(id);
        catalog::forget_profile(id);
    }
    Ok(gone.len())
}

/// `line` without ANSI/OSC escape sequences (colored or hyperlinked URLs:
/// codex --device-auth wraps its URL in `\x1b[94m…\x1b[0m`)
fn strip_ansi(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            out.push(c);
            continue;
        }
        match chars.next() {
            // CSI: ESC [ … final byte @-~
            Some('[') => {
                for n in chars.by_ref() {
                    if ('@'..='~').contains(&n) {
                        break;
                    }
                }
            }
            // OSC: ESC ] … BEL or ESC \
            Some(']') => {
                while let Some(n) = chars.next() {
                    if n == '\x07' || (n == '\x1b' && chars.peek() == Some(&'\\')) {
                        if n == '\x1b' {
                            chars.next();
                        }
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// First https:// URL printed on a line (codex style auth links).
fn extract_url(line: &str) -> Option<String> {
    let line = strip_ansi(line);
    let rest = &line[line.find("https://")?..];
    let end = rest
        .find(|c: char| c.is_whitespace() || c == '"' || c == '\'')
        .unwrap_or(rest.len());
    let url = rest[..end].trim_end_matches(['.', ',', ')', ']']);
    (!url.is_empty()).then(|| url.to_string())
}

/// Device-code-ish token on a line: `XXXX-XXXX` (uppercase/digits, e.g.
/// GitHub's `AB12-CD34`). Used by copilot/kiro device flows.
fn extract_device_code(line: &str) -> Option<String> {
    for tok in line.split_whitespace() {
        let t = tok.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-');
        if t.len() == 9
            && t.as_bytes()[4] == b'-'
            && t.chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '-')
        {
            return Some(t.to_string());
        }
    }
    // grok 2: "Make sure your browser shows this code: 500 603"
    let (_, code) = line.split_once("shows this code: ")?;
    let code = code.trim();
    (code.len() == 7 && code.char_indices().all(|(i, c)| if i == 3 { c == ' ' } else { c.is_ascii_digit() })).then(|| code.to_string())
}

/// Headless sign-ins in flight: profile id → (attempt, CLI pid).
type LoginMap = Mutex<Option<HashMap<String, (u64, u32)>>>;
static HEADLESS_LOGINS: LoginMap = Mutex::new(None);

fn headless_logins<R>(f: impl FnOnce(&mut HashMap<String, (u64, u32)>) -> R) -> R {
    let mut guard = HEADLESS_LOGINS.lock().unwrap_or_else(|e| e.into_inner());
    f(guard.get_or_insert_with(HashMap::new))
}

fn next_login_attempt() -> u64 {
    static ATTEMPTS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    ATTEMPTS.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

/// The newest thing asked of each account's sign-in, a start or a cancel. A
/// start takes its number first and its process counts only while that number
/// is still the newest: a cancel in between (finding the CLI and starting it
/// takes a moment) found no process to stop, and the browser opened anyway.
/// Only ever locked inside `headless_logins`.
static LOGIN_ASKED: std::sync::Mutex<Option<HashMap<String, u64>>> = std::sync::Mutex::new(None);

fn ask_login(id: &str) -> u64 {
    let n = next_login_attempt();
    LOGIN_ASKED.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(id.into(), n);
    n
}

fn login_wanted(id: &str, asked: u64) -> bool {
    LOGIN_ASKED.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(id)) == Some(&asked)
}

/// Registers a sign-in's process, stopping one still open for the account;
/// None (nothing registered) when it was cancelled or replaced meanwhile.
fn register_login(id: &str, asked: u64, pid: u32) -> Option<u64> {
    let attempt = next_login_attempt();
    let old = headless_logins(|m| login_wanted(id, asked).then(|| m.insert(id.into(), (attempt, pid))))?;
    if let Some((_, old)) = old {
        kill_tree(old);
    }
    Some(attempt)
}

/// Stops the sign-in waiting for this account, if there is one, and one that is
/// only starting. Its thread sees the attempt gone and says nothing: the person
/// closed it. (`p`: the account, unless it is gone from the store already.)
fn stop_login(id: &str, p: Option<&Profile>) {
    let stopped = headless_logins(|m| {
        ask_login(id);
        let old = m.remove(id);
        // the token set aside for the new sign-in goes back
        if let (Some(_), Some((Provider::Antigravity, Some(home)))) = (old, p.map(|p| (p.provider, &p.home_dir))) {
            antigravity::settle_token_backup(home);
        }
        old
    });
    if let Some((_, pid)) = stopped {
        kill_tree(pid);
    }
}

#[tauri::command(async)]
fn login_cancel(id: String, state: State<AppState>) {
    let profile = state.store.lock().unwrap().profile(&id);
    stop_login(&id, profile.as_ref());
}

/// A sign-in that ended well: the day the old one would have ended says nothing
/// any more (another person's readings go at the next listing).
fn signed_in_again(app: &AppHandle, id: &str) {
    let state = app.state::<AppState>();
    let mut store = state.store.lock().unwrap();
    if store.profiles.iter_mut().find(|p| p.id == id).is_some_and(|p| p.login_expires_at.take().is_some()) {
        store.save_profiles();
    }
}

/// The profile's sign-in as it stands: the detected account plus the
/// contents of the files that hold its credentials. None = not signed in.
/// A headless login counts as done when this changes — the mere presence of
/// credentials can be the old, expired sign-in the user is replacing.
fn login_fingerprint(p: &Profile) -> Option<u64> {
    use std::hash::{Hash, Hasher};
    let hint = account_hint(p)?;
    let home = p.home_dir.clone().unwrap_or_else(|| p.provider.default_home());
    let mut h = std::collections::hash_map::DefaultHasher::new();
    hint.hash(&mut h);
    // kiro's db is large and holds its conversations too (kiro never signs
    // in headless anyway)
    for m in p.provider.auth_markers().iter().filter(|m| !m.ends_with(".sqlite3")) {
        if let Ok(bytes) = std::fs::read(home.join(m)) {
            m.hash(&mut h);
            bytes.hash(&mut h);
        }
    }
    // the parts of files that change for other reasons too (claude rewrites
    // .claude.json on every start; copilot's config.json holds settings) —
    // only the account entries count
    let part = |file: &str, keys: &[&str]| {
        read_json(&home.join(file)).map(|v| keys.iter().map(|k| v.get(*k).cloned().unwrap_or_default().to_string()).collect::<Vec<_>>())
    };
    match p.provider {
        Provider::Claude => part(".claude.json", &["oauthAccount"]).hash(&mut h),
        Provider::Copilot => part("config.json", &["lastLoggedInUser", "loggedInUsers", "last_logged_in_user", "logged_in_users"]).hash(&mut h),
        _ => {}
    }
    Some(h.finish())
}

/// The Windows terminal sign-in script. Pure ASCII — the paths, the hint and
/// the profile env come from the environment of the console it runs in
/// (login_profile sets RV_HOME / RV_BIN / RV_HINT / RV_ENVS). `%VAR%` is
/// expanded before the line is parsed, so the quoted `"%RV_BIN%"` survives
/// spaces and `& ^` in a path; the echoed values use delayed expansion
/// (`!VAR!`, after parsing), where nothing in them is an operator.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn windows_login_script(login_args: &str) -> String {
    let args = login_args.replace("{home}", "\"%RV_HOME%\"");
    // `>` is caret-escaped or echo treats it as redirection. A wide console
    // first: TUI CLIs (claude) wrap their long OAuth URL at the window width
    // with real line breaks, and a link clicked or copied from an
    // 80/120-column window arrives cut → "invalid request"
    [
        "@echo off",
        "mode con: cols=240 lines=40 >nul 2>&1",
        "setlocal EnableDelayedExpansion",
        "echo ==^> !RV_ENVS! env: !RV_HOME!",
        "echo !RV_HINT!",
        "endlocal",
        // `call`: a CLI that is itself a .cmd would take the script over, and
        // the lines below never ran
        &format!("call \"%RV_BIN%\" {args}"),
        "echo.",
        "echo ==^> Done. You can close this window.",
        "pause",
        "",
    ]
    .join("\r\n")
}

/// The Windows terminal sign-in script's file name and the `cmd` arguments
/// that open it in a console of its own (`start` — a console the new cmd
/// owns, whatever std handles the app has). Only the bare name is on the
/// command line, run from the script's folder as working directory: the
/// full path (%USERPROFILE%\.renviel\tmp\…) split at the `&` of a profile
/// folder like C:\Users\R&D, and quoting can't fix that — `cmd /K` drops
/// the quotes around a string with & ( ) @ ^ |. The name keeps only
/// [A-Za-z0-9-] of the profile id, so nothing in it is a cmd operator.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn windows_login_launch(profile_id: &str) -> (String, [String; 8]) {
    let id: String = profile_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    let file = format!("login-{id}.cmd");
    // `.\` — cmd skips the current directory when
    // NoDefaultCurrentDirectoryInExePath is set, a relative path it never skips.
    // `/D` on both cmds: a Command Processor AutoRun (often `cd /d …`) would
    // move them out of the script's folder before `.\` is resolved
    let args = ["/D", "/C", "start", "Renviel login", "cmd", "/D", "/K", &format!(".\\{file}")].map(String::from);
    (file, args)
}

/// Signs the profile in. Browser/device-flow providers run headless: we spawn
/// the CLI hidden, auto-open the printed URL, surface device codes via
/// `login-code`, poll auth markers, and emit `login-status`. TUI providers
/// fall back to a Terminal.app window (OAuth needs a real TTY).
/// `force_terminal` lets the UI retry via Terminal when headless fails.
#[tauri::command(async)]
fn login_profile(
    app: AppHandle,
    id: String,
    force_terminal: Option<bool>,
    state: State<AppState>,
) -> Result<String, String> {
    let asked = headless_logins(|_| ask_login(&id));
    let (bin, profile) = {
        let store = state.store.lock().unwrap();
        let p = store.profile(&id).ok_or("profile not found")?;
        // stable code — the UI explains why (providers.ts SIGN_IN_UNAVAILABLE)
        if !p.provider.sign_in_supported() {
            return Err(format!("sign-in-unsupported:{}", p.provider.as_str()));
        }
        // stable code — the UI turns it into "<CLI> isn't installed" + the
        // install command (src/api.ts loginProfile)
        let b = engine::resolve_binary(p.provider, &store.settings)
            // a CLI whose Node is too old can't start either — the same
            // install flow sets up a newer Node for it
            .filter(|b| installer::node_gap(b).is_none())
            .ok_or_else(|| format!("cli-missing:{}", p.provider.as_str()))?;
        (b, p)
    };
    let home = profile
        .home_dir
        .clone()
        .unwrap_or_else(|| profile.provider.default_home());
    let _ = std::fs::create_dir_all(&home);

    let args = profile
        .provider
        .login_args()
        .replace("{home}", &home.display().to_string());

    // a provider signed in through a form of Renviel's own (none now)
    if profile.provider.login_in_app() && !force_terminal.unwrap_or(false) {
        return Ok("key".into());
    }

    // (Antigravity has no terminal sign-in: its agent is no TUI)
    if profile.provider.login_headless() && (!force_terminal.unwrap_or(false) || profile.provider == Provider::Antigravity) {
        let mut cmd = quiet_cmd(&bin);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0); // kill_tree signals the group
        }
        for a in args.split_whitespace() {
            cmd.arg(a);
        }
        for e in profile.provider.home_envs() {
            cmd.env(e, &home);
        }
        // the same env turns get — a login stored elsewhere (shared keychain,
        // an inherited token) wouldn't be the profile's own
        for (k, v) in profile.provider.profile_env(&home) {
            cmd.env(k, v);
        }
        for v in profile.provider.auth_env_vars() {
            cmd.env_remove(v);
        }
        // not whatever folder the app was started from, and on Windows an npm
        // `.cmd` shim (run through cmd.exe) mustn't resolve its bare `node`
        // from there first
        engine::pin_to_app_dir(&mut cmd);
        if let Some((k, v)) = engine::batch_launch_guard(&bin) {
            cmd.env(k, v);
        }
        let manual_url = profile.provider.login_manual_url();
        let opens_browser = profile.provider.login_opens_browser();
        // Antigravity signs in over ACP (antigravity.rs): its agent is given
        // `initialize` + `authenticate` on stdin and prints the Google page's URL
        let acp = profile.provider == Provider::Antigravity;
        // the agent's temp folder for this launch, removed when the sign-in's
        // thread ends (the agent reaped or killed by then)
        let mut acp_temp = None;
        // the agent's own token file, and whether its `authenticate` answered
        let token_file = acp.then(|| antigravity::token_file(&home));
        if acp {
            // a browser that opens nothing must be in place, or the agent opens
            // the page itself and the person gets two tabs
            if !antigravity::browser_ready() {
                return Err(antigravity::BROWSER_UNAVAILABLE.into());
            }
            antigravity::prepare(&home).map_err(|e| e.to_string())?;
            let t = antigravity::RunTemp::new(&home).ok_or("couldn't make the Antigravity agent's temp folder")?;
            for (k, v) in t.env() {
                cmd.env(k, v);
            }
            acp_temp = Some(t);
            if let Some(h) = installer::antigravity_harness(&bin) {
                cmd.env("ANTIGRAVITY_HARNESS_PATH", h);
            }
        }
        cmd.stdin(if acp { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped());
        // the sign-in as it stands before this attempt: "Sign in again" on a
        // signed-in profile (an expired token) must not take the existing
        // files for the new login — that killed the CLI before it opened the
        // browser and reported "Signed in" while the account stayed broken
        let before = login_fingerprint(&profile);
        // a CLI update waits for this sign-in (and none starts during one)
        let cli_use = installer::use_cli(profile.provider)?;
        // a retry replaces a sign-in still waiting for this profile: two
        // `codex login`s fight over one callback port, and the older one
        // would later report a failure over the new attempt.
        // Antigravity: "Sign in again" sets the token aside first
        // (`acp_sign_in_aside`), under the store lock (runs are claimed under
        // it: none starts on the account between the check and the move) and
        // the sign-ins' lock (an attempt this one replaces settles the token
        // under it, and only while it is still the current one).
        let replaced = {
            let _store = acp.then(|| state.store.lock().unwrap());
            let running = acp.then(|| state.running.lock().unwrap());
            headless_logins(|m| {
                // cancelled, or a newer one began: that one isn't touched
                if !login_wanted(&profile.id, asked) {
                    return Err("sign-in-cancelled".to_string());
                }
                if let Some(r) = &running {
                    acp_sign_in_aside(r, &profile.id, &home)?;
                }
                Ok::<_, String>(m.remove(&profile.id))
            })?
        };
        if let Some((_, pid)) = replaced {
            kill_tree(pid);
        }
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                // the earlier sign-in back, unless a newer attempt has begun
                if acp {
                    headless_logins(|m| {
                        if !m.contains_key(&profile.id) {
                            antigravity::settle_token_backup(&home);
                        }
                    });
                }
                return Err(e.to_string());
            }
        };
        let Some(attempt) = register_login(&profile.id, asked, child.id()) else {
            kill_tree(child.id());
            let _ = child.kill();
            let _ = child.wait();
            if acp {
                headless_logins(|m| {
                    if !m.contains_key(&profile.id) {
                        antigravity::settle_token_backup(&home);
                    }
                });
            }
            return Err("sign-in-cancelled".into());
        };
        // (held open until the sign-in ends: the agent stops when stdin closes)
        let acp_stdin = child.stdin.take().map(|mut w| {
            use std::io::Write;
            for line in antigravity::sign_in_lines() {
                let _ = writeln!(w, "{line}");
            }
            let _ = w.flush();
            w
        });

        // where an Antigravity sign-in's token backup lives (settled at the end)
        let acp_home = acp.then(|| home.clone());
        std::thread::spawn(move || {
            use std::time::{Duration, Instant};
            let _cli_use = cli_use;
            // (dropped last: the agent is gone by then)
            let _acp_temp = acp_temp;
            let mut acp_stdin = acp_stdin;
            // the agent's answer to `authenticate` (id 2): Some(true) = signed in,
            // Some(false) = refused
            let mut acp_answer: Option<bool> = None;
            // when the token file first appeared without an answer yet
            let mut acp_token_at: Option<Instant> = None;

            // the one exit that reports: a superseded attempt stays silent
            // (the attempt that replaced it reports instead)
            let finish = |child: &mut std::process::Child, kill: bool, ok: bool| {
                if kill {
                    kill_tree(child.id()); // shim → node: kill the tree
                    let _ = child.kill();
                }
                let _ = child.try_wait();
                let current = headless_logins(|m| {
                    let mine = m.get(&profile.id).is_some_and(|(a, _)| *a == attempt);
                    if mine {
                        m.remove(&profile.id);
                        // the new token kept, else the earlier sign-in back (a
                        // superseded attempt leaves it to the one that replaced it)
                        if let Some(h) = &acp_home {
                            antigravity::settle_token_backup(h);
                        }
                    }
                    mine
                });
                if current {
                    if ok {
                        signed_in_again(&app, &profile.id);
                    }
                    let _ = app.emit("login-status", json!({ "id": profile.id, "ok": ok }));
                }
            };

            let (tx, rx) = std::sync::mpsc::channel::<String>();
            let streams: Vec<Box<dyn std::io::Read + Send>> = [
                child
                    .stdout
                    .take()
                    .map(|s| Box::new(s) as Box<dyn std::io::Read + Send>),
                child
                    .stderr
                    .take()
                    .map(|s| Box::new(s) as Box<dyn std::io::Read + Send>),
            ]
            .into_iter()
            .flatten()
            .collect();
            for stream in streams {
                let tx = tx.clone();
                std::thread::spawn(move || {
                    // a line that isn't UTF-8 (a Windows console's code page)
                    // must not end the reading: the CLI would fail writing
                    for line in lossy_lines::lines(stream) {
                        let _ = tx.send(line);
                    }
                });
            }
            drop(tx);

            let mut opened = false;
            let mut code_sent = false;
            let deadline = Instant::now() + service_login::WAIT;
            loop {
                // cancelled, or superseded by a retry: its CLI is being stopped.
                // The whole tree here too: with only the shim killed first,
                // `taskkill /T` found no root any more and the CLI under it
                // went on waiting (Windows, 2026-12-24)
                if !headless_logins(|m| m.get(&profile.id).is_some_and(|(a, _)| *a == attempt)) {
                    kill_tree(child.id());
                    let _ = child.kill();
                    let _ = child.wait();
                    return;
                }
                while let Ok(line) = rx.try_recv() {
                    if acp && acp_answer.is_none() {
                        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
                            if v.get("id").and_then(serde_json::Value::as_u64) == Some(2) && v.get("method").is_none() {
                                acp_answer = Some(v.get("error").is_none() && v.get("result").is_some());
                            }
                        }
                    }
                    if !opened {
                        // the agent's own sign-in line only (it logs paths and more)
                        let url = if acp { antigravity::sign_in_url(&line) } else { extract_url(&line) };
                        if let Some(u) = url {
                            // one tab per sign-in: the CLI's own, else ours
                            if !opens_browser {
                                let _ = open_in_browser(&u);
                            }
                            opened = true;
                            let _ = app.emit(
                                "login-url",
                                json!({ "id": profile.id, "url": u, "manual": manual_url }),
                            );
                        }
                    }
                    if !code_sent {
                        if let Some(c) = extract_device_code(&line) {
                            code_sent = true;
                            let _ = app.emit(
                                "login-code",
                                json!({ "id": profile.id, "code": c }),
                            );
                        }
                    }
                }
                // Antigravity: done when the agent ANSWERED `authenticate` and its
                // token file is there — the file can appear before the agent has
                // finished writing it. Then stdin closes and the agent ends by
                // itself (a kill would leave its unpacked runtime behind); only
                // one that doesn't is stopped, after a grace.
                if let Some(token) = token_file.as_ref() {
                    let token_there = token.is_file();
                    if token_there {
                        acp_token_at.get_or_insert_with(Instant::now);
                    }
                    // no answer 20s after the token appeared: the token decides
                    let answered = acp_answer.or_else(|| {
                        acp_token_at.filter(|t| t.elapsed() > Duration::from_secs(20)).map(|_| true)
                    });
                    match answered {
                        Some(false) => {
                            finish(&mut child, true, false);
                            return;
                        }
                        Some(true) if token_there => {
                            drop(acp_stdin.take());
                            let ends = Instant::now() + Duration::from_secs(5);
                            while Instant::now() < ends && matches!(child.try_wait(), Ok(None)) {
                                std::thread::sleep(Duration::from_millis(200));
                            }
                            let running = matches!(child.try_wait(), Ok(None));
                            finish(&mut child, running, account_hint(&profile).is_some());
                            if !running {
                                let _ = child.wait();
                            }
                            return;
                        }
                        _ => {}
                    }
                }
                // new credentials landed (a fresh profile: any sign-in at all)
                let now = login_fingerprint(&profile);
                if !acp && now.is_some() && now != before {
                    // some CLIs write the token first and the account details
                    // a moment later from the same process: killing it at the
                    // token left the account as "logged in" for good. Give it
                    // up to 10s to name the account.
                    let named = Instant::now() + Duration::from_secs(10);
                    while account_hint(&profile).as_deref() == Some("logged in")
                        && Instant::now() < named
                        && matches!(child.try_wait(), Ok(None))
                    {
                        std::thread::sleep(Duration::from_millis(300));
                    }
                    // claude writes the account (.claude.json) BEFORE the token
                    // reaches the keychain: stopping it at the first change left
                    // an account that is named but not signed in ("Not logged in
                    // · Please run /login" on the first message). `auth login`
                    // ends by itself once the token is stored, so let it.
                    // grok 2 too: it asks whose the token is after storing it
                    if matches!(profile.provider, Provider::Claude | Provider::Grok) {
                        let ends = Instant::now() + Duration::from_secs(30);
                        while Instant::now() < ends && matches!(child.try_wait(), Ok(None)) {
                            std::thread::sleep(Duration::from_millis(300));
                        }
                    }
                    finish(&mut child, true, true);
                    return;
                }
                match child.try_wait() {
                    Ok(Some(status)) => {
                        // signing the same account in again can rewrite the
                        // very same files — then the CLI's own success counts
                        let ok = account_hint(&profile).is_some()
                            && (status.success() || login_fingerprint(&profile) != before);
                        finish(&mut child, false, ok);
                        return;
                    }
                    Ok(None) => {}
                    Err(_) => {
                        finish(&mut child, false, false);
                        return;
                    }
                }
                if Instant::now() > deadline {
                    finish(&mut child, true, false);
                    return;
                }
                std::thread::sleep(Duration::from_millis(500));
            }
        });
        return Ok("browser".into());
    }

    // the window was closed meanwhile: no terminal opens over what follows
    if !headless_logins(|_| login_wanted(&profile.id, asked)) {
        return Err("sign-in-cancelled".into());
    }
    // (a terminal never says how it ended: the next turn reads the day again)
    signed_in_again(&app, &id);
    let dir = store::app_dir().join("tmp");
    let _ = std::fs::create_dir_all(&dir);
    let envs = profile.provider.home_envs();
    let hint = profile.provider.login_hint();

    #[cfg(target_os = "windows")]
    {
        let (file, args) = windows_login_launch(&profile.id);
        std::fs::write(dir.join(&file), windows_login_script(profile.provider.login_args())).map_err(|e| e.to_string())?;
        let shell = std::env::var_os("COMSPEC").unwrap_or_else(|| "cmd.exe".into());
        let mut start = std::process::Command::new(shell);
        // the script's folder is the working directory (handed to
        // CreateProcess, never parsed by cmd; `start` passes it on)
        start.current_dir(&dir).args(args);
        // the PATH an install changed since launch (the CLI may be an npm shim)
        engine::give_path(&mut start);
        // Every path and text reaches the script through the environment of
        // the console we start (`start` hands it on), never as bytes in the
        // file: cmd.exe decodes a .cmd in the console's OEM code page (CP857
        // on Turkish Windows), so a UTF-8-written C:\Users\Çağrı\… became a
        // path that doesn't exist. Variables stay UTF-16 inside cmd.
        start
            .env("RV_HOME", &home)
            .env("RV_BIN", &bin)
            .env("RV_HINT", hint)
            .env("RV_ENVS", envs.join("/"));
        for e in envs {
            start.env(e, &home);
        }
        for (k, v) in profile.provider.profile_env(&home) {
            start.env(k, v);
        }
        for v in profile.provider.auth_env_vars() {
            start.env_remove(v);
        }
        start.spawn().map_err(|e| e.to_string())?;
        Ok("terminal".into())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let script = login_command_script(&LoginScript {
            // Terminal.app starts a fresh login shell — hand it our PATH (login
            // shell PATH + tool dirs + the app's own Node), or `#!/usr/bin/env
            // node` CLIs find no / an older Node there
            path: engine::child_path().to_string_lossy().into_owned(),
            envs,
            home: &home,
            profile_env: profile.provider.profile_env(&home),
            unset: profile.provider.auth_env_vars(),
            hint,
            bin: &bin,
            login_args: profile.provider.login_args(),
        });
        let path = dir.join(format!("login-{}.command", profile.id));
        std::fs::write(&path, script).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ =
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755));
        }
        hand_over(std::process::Command::new("open").arg("-a").arg("Terminal.app").arg(&path)).map_err(|e| e.to_string())?;
        Ok("terminal".into())
    }
}

// ---------- sessions ----------

#[tauri::command]
fn create_session(profile_id: String, workdir: String, state: State<AppState>) -> Result<Session, String> {
    let expanded = if let Some(rest) = workdir.strip_prefix("~/") {
        dirs::home_dir().ok_or("no home folder to expand ~ in")?.join(rest)
    } else {
        PathBuf::from(&workdir)
    };
    let wd = settled_workdir(expanded);
    if !wd.is_dir() {
        return Err("workdir does not exist".into());
    }
    let s = new_session(profile_id, wd);
    let mut store = state.store.lock().unwrap();
    store.sessions.insert(s.id.clone(), s.clone());
    store.save_session(&s);
    Ok(s)
}

/// A session that hasn't begun: no messages, no CLI thread.
fn new_session(profile_id: String, workdir: PathBuf) -> Session {
    Session {
        id: uuid::Uuid::new_v4().to_string(),
        title: "New session".into(),
        workdir,
        profile_id,
        cli_session_id: None,
        model: None,
        effort: None,
        last_model: None,
        context_used: None,
        context_window: None,
        tokens_in: 0,
        tokens_out: 0,
        messages: Vec::new().into(),
        handoffs: Vec::new(),
        created_at: now(),
        updated_at: now(),
        pinned: false,
        web_search: false,
        read_only: false,
        extra_dirs: Vec::new(),
        forked_from: None,
        fork_pending: false,
        seed_context: None,
        cli_rewind: None,
        pending_note: None,
        worktree: None,
        compare: None,
        resume_at: None,
        archived_at: None,
        cli_cost: None,
        fast: false,
        cli_instructions: None,
    }
}

/// The session list: every session without its transcript, newest first.
/// It carried every transcript, copied under the store lock, serialised and
/// parsed again in the window (159 MB data folder: 48 ms + 97 ms + 169 ms,
/// measured) at every refresh. What the list shows
/// from the transcript comes summed up (`summary`); a session's rows come
/// with `get_session`, the Usage page's with `list_sessions_full`.
#[tauri::command(async)]
fn list_sessions(state: State<AppState>) -> Vec<serde_json::Value> {
    let mut store = state.store.lock().unwrap();
    let mut v: Vec<&mut Session> = store.sessions.values_mut().collect();
    v.sort_by_key(|s| -s.updated_at);
    v.into_iter().map(summary).collect()
}

/// One session's entry in the list (`list_sessions`), after a change.
#[tauri::command(async)]
fn session_summary(id: String, state: State<AppState>) -> Option<serde_json::Value> {
    state.store.lock().unwrap().sessions.get_mut(&id).map(summary)
}

/// Every session with its transcript: the Usage page sums every turn (with
/// the window's own prices), only while it is open.
#[tauri::command(async)]
fn list_sessions_full(state: State<AppState>) -> Vec<Session> {
    let mut v: Vec<Session> = state.store.lock().unwrap().sessions.values().cloned().collect();
    // the copies of transcripts at rest read their files here, outside the
    // lock; one that can't be read goes without rows (its turns aren't
    // counted) instead of failing the whole page
    for s in &mut v {
        if s.messages.is_empty() && !s.messages.is_loaded() {
            s.messages = Default::default();
        }
    }
    v.sort_by_key(|s| -s.updated_at);
    v
}

/// The first line worth reading of a message, as plain text: blank lines and
/// code fences skipped, a heading's / list item's / quote's marker and
/// emphasis marks dropped, spaces folded, at most 160 chars. The session
/// list's second line (owner, 2026-11-27); `replyHead` in
/// src/lib/session-list.ts is its twin.
fn reply_head(text: &str) -> String {
    let mut fence = false;
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with("```") || t.starts_with("~~~") {
            fence = !fence;
            continue;
        }
        if fence || t.is_empty() {
            continue;
        }
        let mut t = t.trim_start_matches('#').trim_start();
        for m in ["- ", "* ", "+ ", "> "] {
            if let Some(r) = t.strip_prefix(m) {
                t = r.trim_start();
            }
        }
        let digits = t.chars().take_while(|c| c.is_ascii_digit()).count();
        if digits > 0 && t[digits..].starts_with(". ") {
            t = t[digits + 2..].trim_start();
        }
        let plain: String = t.replace("**", "").replace("__", "").replace('`', "");
        let folded = plain.split_whitespace().collect::<Vec<_>>().join(" ");
        if folded.is_empty() {
            continue;
        }
        return folded.chars().take(160).collect();
    }
    String::new()
}

/// `s` as JSON without `messages`, plus what the list reads from them (the
/// twins in src/lib/session-row.ts and the History page): the newest row's
/// time, the providers in the order they first answered, the row counts, and
/// the start of the last reply (else of the last request).
/// `&mut`: the transcript is set aside while the rest is serialised, so it
/// isn't copied (put back right after).
fn summary(s: &mut Session) -> serde_json::Value {
    let msgs = std::mem::take(&mut s.messages);
    let mut v = serde_json::to_value(&*s).unwrap_or_default();
    s.messages = msgs;
    // from the digest: listing never reads a transcript at rest
    let d = s.messages.digest();
    if let Some(o) = v.as_object_mut() {
        o.remove("messages");
        o.insert("last_ts".into(), d.last_ts.into());
        o.insert("providers".into(), d.providers.clone().into());
        o.insert("message_count".into(), d.count.into());
        o.insert("user_rows".into(), d.user_rows.into());
        o.insert("agent_text_rows".into(), d.agent_text_rows.into());
        o.insert("tool_rows".into(), d.tool_rows.into());
        o.insert("last_reply".into(), d.last_reply.clone().into());
    }
    v
}

#[derive(Serialize)]
struct SearchHit {
    session_id: String,
    title: String,
    role: String,
    snippet: String,
}

/// Case fold for message search, one char in → one char out, so a match
/// index in the folded text is a char index in the original. İ/I/ı/i all
/// fold to `i`: default lowercasing maps İ to "i̇" (two chars — the snippet
/// window drifted) and leaves ı alone ("ışık" never found "IŞIK").
/// `src/lib/search.ts` foldCase is the frontend twin — keep them in sync.
fn fold_char(c: char) -> char {
    match c {
        'İ' | 'I' | 'ı' => 'i',
        'ς' => 'σ',
        _ => {
            let mut l = c.to_lowercase();
            match (l.next(), l.next()) {
                (Some(x), None) => x,
                _ => c,
            }
        }
    }
}

pub(crate) fn fold_text(s: &str) -> String {
    s.chars().map(fold_char).collect()
}

/// Rows a message search may land on — what the transcript shows as a
/// message, i.e. exactly what ⌘F can find (`src/lib/search.ts`
/// isSearchable). Reasoning/plan rows are collapsed; a hit there opened ⌘F
/// on "No matches".
fn searchable(m: &ChatMsg) -> bool {
    match m.role.as_str() {
        "user" | "agent" => true,
        "system" => !matches!(m.kind.as_str(), "handoff" | "switch" | "turn" | "permission" | "foldertrust"),
        _ => false,
    }
}

/// The char index of the first match of `folded_q` (already folded) in
/// `text` folded by `fold_text`. ASCII text (most of it: code, logs, English
/// replies) is compared in place, without a folded copy per message;
/// ASCII folds to ASCII, so a query with anything else in
/// it can't be there. Other text is folded: fold_char is 1:1 per char, so
/// the char index in the folded text is the char index in the original.
pub(crate) fn find_folded(text: &str, folded_q: &str) -> Option<usize> {
    if text.is_ascii() {
        if !folded_q.is_ascii() {
            return None;
        }
        let (t, q) = (text.as_bytes(), folded_q.as_bytes());
        let Some(&first) = q.first() else { return Some(0) };
        if q.len() > t.len() {
            return None;
        }
        return (0..=t.len() - q.len())
            .find(|&i| t[i].to_ascii_lowercase() == first && t[i..i + q.len()].eq_ignore_ascii_case(q));
    }
    let folded = fold_text(text);
    let bi = folded.find(folded_q)?;
    Some(folded[..bi].chars().count())
}

/// Palette snippet around the first match of `folded_q` (already folded):
/// ±40 chars, "…" where cut.
fn match_snippet(text: &str, folded_q: &str) -> Option<String> {
    let ci = find_folded(text, folded_q)?;
    let chars: Vec<char> = text.chars().collect();
    let s0 = ci.saturating_sub(40);
    let s1 = (ci + folded_q.chars().count() + 40).min(chars.len());
    let body: String = chars[s0..s1].iter().collect();
    Some(format!(
        "{}{}{}",
        if s0 > 0 { "…" } else { "" },
        body.trim(),
        if s1 < chars.len() { "…" } else { "" }
    ))
}

/// Full-text search over persisted chat messages — newest sessions first.
/// async, and the store lock is held for one session at a time: it ran on
/// the main thread with the lock held for the whole scan, every keystroke.
#[tauri::command(async)]
fn search_messages(query: String, state: State<AppState>) -> Vec<SearchHit> {
    search_store(&state.store, &query)
}

/// the newest ⌘K search: an older one still reading files stops
static SEARCH_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// how long one ⌘K search may read: sessions at rest are read from their
/// files (159 MB with no hit: ~105 ms measured), so a slow disk is bounded
const PALETTE_SEARCH_BUDGET: std::time::Duration = std::time::Duration::from_millis(1500);

fn search_store(store: &Mutex<store::Store>, query: &str) -> Vec<SearchHit> {
    let gen = SEARCH_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let started = std::time::Instant::now();
    let q = fold_text(query.trim());
    if q.is_empty() {
        return vec![];
    }
    let order: Vec<String> = {
        let st = store.lock().unwrap_or_else(|e| e.into_inner());
        let mut v: Vec<(&String, i64)> = st.sessions.values().map(|s| (&s.id, s.updated_at)).collect();
        v.sort_by_key(|(_, at)| std::cmp::Reverse(*at));
        v.into_iter().map(|(id, _)| id.clone()).collect()
    };
    let mut out = Vec::new();
    for id in order {
        // a newer search came, or this one ran out of time
        if SEARCH_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen || started.elapsed() > PALETTE_SEARCH_BUDGET {
            break;
        }
        // deleted meanwhile; a transcript at rest is read from its file in a
        // copy, outside the lock, and not kept (`at_rest_copy`)
        let Some(s) = at_rest_copy(store, &id) else { continue };
        let st;
        let s: &Session = match &s {
            Some(copy) => copy,
            None => {
                st = store.lock().unwrap_or_else(|e| e.into_inner());
                let Some(s) = st.sessions.get(&id) else { continue };
                s
            }
        };
        // first match per session is enough for the palette row
        let hit = s
            .messages
            .iter()
            .filter(|m| searchable(m))
            .find_map(|m| Some((m, match_snippet(&m.text, &q)?)));
        if let Some((m, snippet)) = hit {
            out.push(SearchHit {
                session_id: s.id.clone(),
                title: s.title.clone(),
                role: m.role.clone(),
                snippet,
            });
        }
        if out.len() >= 8 {
            break;
        }
    }
    out
}

/// how often transcripts are looked at for resting, and how long one stays
/// in memory after it was last read
const REST_EVERY: std::time::Duration = std::time::Duration::from_secs(60);
const REST_AFTER_SECS: u64 = 600;

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Lets go of the transcripts nobody read for `REST_AFTER_SECS`, except
/// those of sessions with anything running (a turn, a second opinion, a
/// side chat, a commit message: `session_run_keys`). Returns how many went.
fn rest_idle_transcripts(store: &Mutex<store::Store>, running: &RunningMap, now: u64) -> usize {
    let busy: Vec<String> = running.lock().unwrap_or_else(|e| e.into_inner()).keys().cloned().collect();
    let keep = |id: &str| busy.iter().any(|k| session_run_keys(id).contains(k));
    store.lock().unwrap_or_else(|e| e.into_inner()).rest_transcripts(&keep, now, REST_AFTER_SECS)
}

#[cfg(test)]
pub(crate) fn search_store_for_tests(store: &Mutex<store::Store>, q: &str) -> usize {
    search_store(store, q).len()
}

/// For a reader that goes over many sessions' rows (search): `None` when the
/// session is gone, `Some(None)` when its rows are in memory (read them under
/// the lock), `Some(Some(copy))` when they are at rest — the copy reads them
/// from the file by itself, after the lock is let go, and drops them after,
/// so a search doesn't bring every transcript back into memory.
pub(crate) fn at_rest_copy(store: &Mutex<store::Store>, id: &str) -> Option<Option<Session>> {
    let st = store.lock().unwrap_or_else(|e| e.into_inner());
    let s = st.sessions.get(id)?;
    Some((!s.messages.is_loaded()).then(|| s.clone()))
}

#[tauri::command(async)]
fn get_session(id: String, state: State<AppState>) -> Option<Session> {
    // opened: its rows come back from the file (read in a copy, outside the
    // store lock) and stay in memory while it is in use
    let Some(copy) = at_rest_copy(&state.store, &id)? else {
        return state.store.lock().unwrap().sessions.get(&id).cloned();
    };
    let mut copy = copy;
    let _ = copy.messages.len();
    if !copy.messages.is_loaded() {
        // its file can't be read now: shown without rows (it would not
        // reach the window at all), the stored one left as it is
        copy.messages = Default::default();
        return Some(copy);
    }
    if let Some(s) = state.store.lock().unwrap().sessions.get_mut(&id) {
        s.messages.adopt(&copy.messages);
    }
    Some(copy)
}

/// The one-shot note the next turn's agent gets about an undo. A second undo before any turn
/// ran adds to the first one's note instead of replacing it: both undone sets must be told.
pub(crate) fn add_pending_note(sess: &mut Session, note: String) {
    sess.pending_note = Some(match sess.pending_note.take().filter(|n| !n.trim().is_empty()) {
        Some(old) => format!("{old}\n{note}"),
        None => note,
    });
}

/// A bare Claude `/command` started the CLI session a seed was waiting for: the
/// seed only rides on a turn without one (`build_turn_prompt`), so it would never
/// go out. It becomes the one-shot note of the next ordinary turn instead, ahead
/// of a note already waiting (the seed is the older context).
fn keep_seed_for_next_turn(sess: &mut Session) {
    let Some(seed) = sess.seed_context.take().filter(|s| !s.trim().is_empty()) else { return };
    sess.pending_note = Some(match sess.pending_note.take().filter(|n| !n.trim().is_empty()) {
        Some(old) => format!("{seed}\n\n{old}"),
        None => seed,
    });
}

/// `send_message`'s `text` is `display_text` with silent context in front of it
/// (a handoff note, from `sendTo`). In front of a Claude `/command` it would stop
/// the command from running — Claude Code runs one only as the message's first
/// words — so the command goes as typed and the context is returned to wait for
/// the next ordinary turn (the pending note).
fn split_silent_prefix(provider: Provider, text: &str, shown: Option<&str>) -> Option<(String, String)> {
    let shown = shown?;
    if provider != Provider::Claude || !claude_commands::starts_with_command(shown) {
        return None;
    }
    let prefix = text.strip_suffix(shown)?.trim();
    (!prefix.is_empty()).then(|| (shown.to_string(), prefix.to_string()))
}

/// A turn is still writing this session (its reply, its CLI session id): edits that cut or
/// re-point the transcript wait for it, like `fork_session` and `undo_turn`. Call it with
/// the store lock held (store → running): `send_message` checks and claims its run under
/// that lock, so no turn can start between this check and the edit.
fn refuse_while_running(state: &State<AppState>, session_id: &str) -> Result<(), String> {
    if state.running.lock().unwrap().contains_key(session_id) {
        return Err("wait for the running turn to finish".into());
    }
    Ok(())
}

/// Truncate the transcript to `keep` messages and drop the provider-side
/// session id — resuming a truncated thread would replay messages the user
/// no longer sees, so the next turn starts a fresh CLI session. A switch
/// the cut removed is recorded again (owed, with a fresh note) and a fork's
/// seed is rendered again — see `handoff::truncate`.
#[tauri::command(async)]
fn truncate_session(
    session_id: String,
    keep: usize,
    state: State<AppState>,
) -> Result<Session, String> {
    let mut st = state.store.lock().unwrap();
    refuse_while_running(&state, &session_id)?;
    truncate_in(&mut st, &session_id, keep)
}

/// `truncate_session`'s edit, for a caller that already holds the session
/// (rewind.rs holds its claim, so the running check would see itself).
fn truncate_in(st: &mut store::Store, session_id: &str, keep: usize) -> Result<Session, String> {
    let own = st
        .sessions
        .get(session_id)
        .and_then(|s| st.profile(&s.profile_id))
        .map(|p| p.provider);
    let sess = st
        .sessions
        .get_mut(session_id)
        .ok_or("session not found")?;
    if let Some(re) = handoff::truncate(sess, keep, own) {
        // like switch_provider: the record makes the divider's note owed
        // (the copy is secondary — the divider carries the note)
        sess.handoffs.push(HandoffRecord {
            ts: now(),
            from_profile: re.from_label,
            to_profile: re.to_label,
            doc_path: save_handoff_doc(&sess.id, &re.note).unwrap_or_default(),
        });
    }
    sess.updated_at = now();
    let snap = sess.clone();
    st.save_session(&snap);
    Ok(snap)
}

/// `/compact` for the CLIs without one of their own (Claude and Codex compact
/// themselves: Claude Code's `/compact`, Codex's `thread/compact/start` in
/// run_turn): the CLI's thread is let go and the next turn starts a fresh one
/// from Renviel's handoff note of the conversation (`handoff::compact_seed`,
/// deterministic, no model call) — the context it carries shrinks to the note.
/// A `system/info` row says so. Refused while a turn runs, for Claude / Codex,
/// and when there is no thread to compact yet (a replaying CLI has none: it
/// rebuilds the context itself).
#[tauri::command(async)]
fn compact_session(session_id: String, state: State<AppState>) -> Result<Session, String> {
    let mut st = state.store.lock().unwrap();
    refuse_while_running(&state, &session_id)?;
    let own = st.sessions.get(&session_id).and_then(|s| st.profile(&s.profile_id)).map(|p| p.provider);
    if matches!(own, Some(Provider::Claude | Provider::Codex)) {
        return Err("compact:native".into());
    }
    let sess = st.sessions.get_mut(&session_id).ok_or("session not found")?;
    if sess.cli_session_id.is_none() {
        return Err("compact:nothing".into());
    }
    let seed = handoff::compact_seed(sess, own).ok_or("compact:nothing")?;
    let before = sess.context_used;
    sess.cli_session_id = None;
    sess.fork_pending = false;
    sess.seed_context = Some(seed);
    sess.clear_context();
    let mut row = ChatMsg::new("system", "info", "Context compacted: the next turn starts a fresh session from a summary of this one.");
    row.detail = Some(json!({"code": "compact", "pre_tokens": before, "trigger": "renviel"}).to_string());
    sess.messages.push(row);
    sess.updated_at = now();
    let snap = sess.clone();
    st.save_session(&snap);
    Ok(snap)
}

/// Branch a new session from message `upto` (inclusive). When the fork point
/// is the latest message and the provider can branch natively (claude
/// `--fork-session`, opencode `--fork`), the provider session is reused and
/// forked on the next turn of the fork AND of the parent; otherwise the
/// copied transcript is carried over as a silent handoff seed (replay-based
/// providers rebuild it themselves). Refused while the parent runs a turn.
#[tauri::command(async)]
fn fork_session(session_id: String, upto: usize, state: State<AppState>) -> Result<Session, String> {
    let mut store = state.store.lock().unwrap();
    let src = store.sessions.get(&session_id).cloned().ok_or("session not found")?;
    if src.messages.is_empty() {
        return Err("nothing to fork yet".into());
    }
    // a running turn is still writing the provider session (and its reply
    // isn't in the transcript yet) — a fork now would inherit an answer its
    // own transcript never shows
    if state.running.lock().unwrap().contains_key(&session_id) {
        return Err("wait for the running turn to finish before forking".into());
    }
    let upto = upto.min(src.messages.len() - 1);
    let provider = store
        .profile(&src.profile_id)
        .map(|p| p.provider)
        .ok_or("this session's account was removed")?;
    let messages: Vec<ChatMsg> = src.messages[..=upto]
        .iter()
        .cloned()
        .map(|mut m| {
            m.pinned = false;
            m
        })
        .collect();
    let at_end = upto + 1 == src.messages.len();
    let native = at_end && src.cli_session_id.is_some() && provider.native_fork();
    let mut fork = Session {
        id: uuid::Uuid::new_v4().to_string(),
        title: format!("{} ⑂", src.title),
        workdir: src.workdir.clone(),
        profile_id: src.profile_id.clone(),
        cli_session_id: if native { src.cli_session_id.clone() } else { None },
        model: src.model.clone(),
        // (a copy doesn't start in Codex's persistent mode by itself)
        effort: src.effort.clone().filter(|e| e != catalog::CODEX_PERSISTENT),
        last_model: src.last_model.clone(),
        context_used: None,
        context_window: None,
        tokens_in: 0,
        tokens_out: 0,
        messages: messages.into(),
        handoffs: Vec::new(),
        created_at: now(),
        updated_at: now(),
        pinned: false,
        web_search: src.web_search,
        read_only: src.read_only,
        extra_dirs: src.extra_dirs.clone(),
        forked_from: Some(src.id.clone()),
        fork_pending: native,
        seed_context: None,
        cli_rewind: None,
        pending_note: None,
        worktree: src.worktree.clone(),
        compare: None,
        resume_at: None,
        archived_at: None,
        // the shared CLI session's running cost total comes along with its id
        cli_cost: if native { src.cli_cost.clone() } else { None },
        fast: src.fast,
        // the fork's first turn sends the instructions again
        cli_instructions: None,
    };
    if !native {
        fork.seed_context = handoff::fork_seed(&fork, Some(provider));
    }
    if native {
        // claude/opencode keep appending to a resumed session id, and the
        // fork only branches (`--fork-session` / `--fork`) on its first
        // turn — whatever the parent ran in between would land in the
        // fork's context. The parent branches off on ITS next turn too, so
        // the shared id stays frozen at the fork point for both.
        if let Some(parent) = store.sessions.get_mut(&session_id) {
            parent.fork_pending = true;
            let snap = parent.clone();
            store.save_session(&snap);
        }
    }
    store.sessions.insert(fork.id.clone(), fork.clone());
    store.save_session(&fork);
    Ok(fork)
}

#[tauri::command]
fn set_session_pinned(session_id: String, pinned: bool, state: State<AppState>) -> Result<Session, String> {
    let mut store = state.store.lock().unwrap();
    let s = store.sessions.get_mut(&session_id).ok_or("session not found")?;
    s.pinned = pinned;
    let snap = s.clone();
    store.save_session(&snap);
    Ok(snap)
}

/// The global notes and, for a session, its project's (memory.rs).
#[derive(Serialize)]
struct MemoryView {
    global: String,
    /// the session's project: its key, folder and notes
    project: Option<(String, String, String)>,
}

#[tauri::command(async)]
fn memory_get(session_id: Option<String>, state: State<AppState>) -> Result<MemoryView, String> {
    let folder = match &session_id {
        Some(id) => Some(memory::project_folder(state.store.lock().unwrap().sessions.get(id).ok_or("session not found")?)),
        None => None,
    };
    let project = folder.map(|f| {
        let key = memory::project_key(&f);
        let text = memory::read(&key);
        (key, f.to_string_lossy().into_owned(), text)
    });
    Ok(MemoryView { global: memory::read("global"), project })
}

/// Replaces a memory file (`key` = "global" or a project key; "" removes it).
/// `folder` names a project's folder the first time its notes are written.
#[tauri::command(async)]
fn memory_set(key: String, text: String, session_id: Option<String>, state: State<AppState>, app: AppHandle) -> Result<(), String> {
    // a project's folder is recorded from the session, never from the webview
    if key != "global" {
        if let Some(id) = &session_id {
            let f = memory::project_folder(state.store.lock().unwrap().sessions.get(id).ok_or("session not found")?);
            if memory::project_key(&f) == key {
                memory::remember(&key, &f);
            }
        }
    }
    memory::write(&key, &text)?;
    let _ = app.emit("memory-changed", ());
    Ok(())
}

/// Every project that has notes: (key, folder, notes).
#[tauri::command(async)]
fn memory_projects() -> Vec<(String, String, String)> {
    memory::projects().into_iter().map(|(i, t)| (i.key, i.folder, t)).collect()
}

#[tauri::command(async)]
fn memory_proposals() -> Vec<memory::Proposal> {
    memory::proposals()
}

/// The person accepts or rejects an agent's proposed note.
#[tauri::command(async)]
fn memory_resolve(id: String, accept: bool, app: AppHandle) -> Result<(), String> {
    memory::resolve(&id, accept)?;
    let _ = app.emit("memory-changed", ());
    Ok(())
}

/// The pull-request inbox (pr_inbox.rs): "review" | "mine" | "repo".
#[tauri::command(async)]
fn pr_inbox_list(session_id: String, which: String, state: State<AppState>) -> Result<Vec<pr_inbox::PrRow>, String> {
    let dir = session_folder(&state, &session_id)?;
    pr_inbox::list(&dir, &which).map_err(github::GhError::into_command_error)
}

#[tauri::command(async)]
fn pr_inbox_detail(session_id: String, repo: String, number: u64, state: State<AppState>) -> Result<pr_inbox::PrDetail, String> {
    let dir = session_folder(&state, &session_id)?;
    pr_inbox::detail(&dir, &repo, number).map_err(github::GhError::into_command_error)
}

/// Sends a review (approve / request changes / comment): the person's click,
/// after the confirm dialog.
#[tauri::command(async)]
fn pr_inbox_review(session_id: String, repo: String, number: u64, kind: String, body: String, head: String, state: State<AppState>) -> Result<(), String> {
    let dir = session_folder(&state, &session_id)?;
    pr_inbox::review(&dir, &repo, number, &kind, &body, &head)
}

/// The review threads of a pull request in the inbox, resolved ones too.
#[tauri::command(async)]
fn pr_inbox_threads(session_id: String, repo: String, number: u64, state: State<AppState>) -> Result<pr_inbox::PrThreads, String> {
    let dir = session_folder(&state, &session_id)?;
    pr_inbox::threads(&dir, &repo, number).map_err(github::GhError::into_command_error)
}

/// Replies to a review thread: the person's click, after the confirm dialog.
/// Answers the reply's address. Not an agent tool.
#[tauri::command(async)]
fn pr_inbox_reply(session_id: String, repo: String, number: u64, thread: String, body: String, state: State<AppState>) -> Result<String, String> {
    let dir = session_folder(&state, &session_id)?;
    pr_inbox::reply(&dir, &repo, number, &thread, &body)
}

/// Resolves a review thread (`resolve`) or opens it again: the person's
/// click, after the confirm dialog. Not an agent tool.
#[tauri::command(async)]
fn pr_inbox_resolve(session_id: String, repo: String, number: u64, thread: String, resolve: bool, state: State<AppState>) -> Result<(), String> {
    let dir = session_folder(&state, &session_id)?;
    pr_inbox::set_resolved(&dir, &repo, number, &thread, resolve)
}

/// "Work on this pull request": its head as `refs/remotes/origin/pr/<n>` in
/// the session's repository, and the commit GitHub named; the webview starts
/// a branch folder pinned to that commit.
#[tauri::command(async)]
fn pr_inbox_fetch(session_id: String, repo: String, number: u64, allow: Option<String>, state: State<AppState>) -> Result<pr_inbox::PrHead, String> {
    let dir = session_folder(&state, &session_id)?;
    pr_inbox::fetch_head(&dir, &repo, number, allow.as_deref())
}

/// The Device panel (devices.rs): simulators, emulators and devices.
#[tauri::command(async)]
fn device_list() -> Vec<devices::Device> {
    devices::list()
}

#[tauri::command(async)]
fn device_boot(platform: String, id: String) -> Result<(), String> {
    devices::boot(&platform, &id)
}

#[tauri::command(async)]
fn device_shutdown(platform: String, id: String) -> Result<(), String> {
    devices::shutdown(&platform, &id)
}

/// The screen as a `data:image/png;base64,…` URL.
#[tauri::command(async)]
fn device_screenshot(platform: String, id: String) -> Result<String, String> {
    use base64::Engine;
    let png = devices::screenshot(&platform, &id)?;
    Ok(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)))
}

#[tauri::command(async)]
fn device_tap(platform: String, id: String, x: f64, y: f64) -> Result<(), String> {
    devices::tap(&platform, &id, x, y)
}

#[tauri::command(async)]
fn device_swipe(platform: String, id: String, x1: f64, y1: f64, x2: f64, y2: f64) -> Result<(), String> {
    devices::swipe(&platform, &id, (x1, y1), (x2, y2), 300)
}

#[tauri::command(async)]
fn device_text(platform: String, id: String, text: String) -> Result<(), String> {
    devices::text(&platform, &id, &text)
}

/// Installs a package the person picked with the file dialog.
#[tauri::command(async)]
fn device_install(platform: String, id: String, path: String) -> Result<(), String> {
    devices::install(&platform, &id, std::path::Path::new(&path))
}

#[tauri::command(async)]
fn device_launch(platform: String, id: String, app: String) -> Result<(), String> {
    devices::launch(&platform, &id, &app)
}

#[tauri::command(async)]
fn device_open_url(platform: String, id: String, url: String) -> Result<(), String> {
    devices::open_url(&platform, &id, &url)
}

/// The device the person picked in the Device panel: the agent's default.
#[tauri::command]
fn device_pick(platform: String, id: String) {
    devices::set_picked(&platform, &id)
}

/// Scheduled tasks agents proposed, waiting for the person (task_proposals.rs).
#[tauri::command]
fn task_proposals_pending() -> Vec<task_proposals::TaskProposal> {
    task_proposals::pending()
}

#[tauri::command]
fn task_proposal_done(id: String) {
    task_proposals::done(&id);
}

/// Messages agents left for sessions, waiting for the person (session_messages.rs).
#[tauri::command]
fn session_messages_pending() -> Vec<session_messages::SessionMessage> {
    session_messages::pending()
}

/// The person dealt with a message (sent it, moved it to the message box, ignored it).
#[tauri::command]
fn session_message_done(id: String) {
    session_messages::done(&id);
}

/// The folder of a stored session.
fn session_folder(state: &State<AppState>, session_id: &str) -> Result<PathBuf, String> {
    let store = state.store.lock().unwrap();
    Ok(store.sessions.get(session_id).ok_or("session not found")?.workdir.clone())
}

/// The dev servers of a session's folder (dev_servers.rs).
#[tauri::command(async)]
fn dev_servers_list(session_id: String, state: State<AppState>) -> Result<Vec<dev_servers::View>, String> {
    Ok(dev_servers::list(&session_folder(&state, &session_id)?))
}

/// Starts one by its name: only a configuration of that folder's own files.
#[tauri::command(async)]
fn dev_server_start(session_id: String, name: String, fingerprint: String, state: State<AppState>) -> Result<dev_servers::View, String> {
    dev_servers::start(&session_folder(&state, &session_id)?, &name, &fingerprint)
}

#[tauri::command(async)]
fn dev_server_stop(session_id: String, name: String, state: State<AppState>) -> Result<(), String> {
    dev_servers::stop(&session_folder(&state, &session_id)?, &name)
}

/// Servers the session's agent started (agent_servers.rs): found through its
/// running turn's process tree, remembered while they listen.
#[tauri::command(async)]
fn dev_servers_agent(session_id: String, state: State<AppState>) -> Result<Vec<agent_servers::AgentServer>, String> {
    let dir = session_folder(&state, &session_id)?;
    let root = state.running.lock().unwrap().get(&session_id).and_then(|r| r.pid);
    // the folder's own running servers show their port already
    Ok(agent_servers::scan(&session_id, root, || agent_servers::held_ports(&dev_servers::list(&dir))))
}

/// The ports a session folder's own running dev servers hold (agent_servers).
fn agent_held_ports(store: &SharedStore, session_id: &str) -> Vec<u16> {
    let dir = store.lock().unwrap().sessions.get(session_id).map(|s| s.workdir.clone());
    dir.map(|d| agent_servers::held_ports(&dev_servers::list(&d))).unwrap_or_default()
}

/// The newest output lines of a server (at most 300).
#[tauri::command(async)]
fn dev_server_log(session_id: String, name: String, state: State<AppState>) -> Result<Vec<String>, String> {
    Ok(dev_servers::log(&session_folder(&state, &session_id)?, &name, 300))
}

/// A fresh folder for a session without a project (scratch.rs).
#[tauri::command(async)]
fn scratch_folder() -> Result<String, String> {
    scratch::make().map(|p| p.to_string_lossy().into_owned())
}

/// Archives a session (out of the sidebar's lists, into its Archive group) or
/// brings it back. Nothing is stopped or deleted: a running turn refuses it.
#[tauri::command]
fn set_session_archived(session_id: String, archived: bool, state: State<AppState>) -> Result<Session, String> {
    let mut store = state.store.lock().unwrap();
    if archived {
        refuse_while_running(&state, &session_id)?;
    }
    let s = store.sessions.get_mut(&session_id).ok_or("session not found")?;
    s.archived_at = archived.then(now);
    let snap = s.clone();
    store.save_session(&snap);
    Ok(snap)
}

#[tauri::command]
fn set_message_pinned(
    session_id: String,
    idx: usize,
    pinned: bool,
    state: State<AppState>,
) -> Result<Session, String> {
    let mut store = state.store.lock().unwrap();
    let s = store.sessions.get_mut(&session_id).ok_or("session not found")?;
    let m = s.messages.get_mut(idx).ok_or("message not found")?;
    m.pinned = pinned;
    let snap = s.clone();
    store.save_session(&snap);
    Ok(snap)
}

/// Per-session provider capabilities toggled from the composer (+ menu).
#[tauri::command]
fn set_session_options(
    session_id: String,
    web_search: bool,
    extra_dirs: Vec<String>,
    state: State<AppState>,
) -> Result<Session, String> {
    let mut store = state.store.lock().unwrap();
    let s = store.sessions.get_mut(&session_id).ok_or("session not found")?;
    s.web_search = web_search;
    let mut dirs: Vec<String> = Vec::new();
    for d in extra_dirs {
        let d = d.trim().to_string();
        if !d.is_empty() && std::path::Path::new(&d).is_dir() && !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    s.extra_dirs = dirs;
    let snap = s.clone();
    store.save_session(&snap);
    Ok(snap)
}

/// Copy a dropped / picked image into ~/.renviel/attachments so the chat can
/// show a thumbnail (the asset protocol is scoped to that folder) and the
/// attachment survives the original being moved. Non-images and files that
/// are already there are returned unchanged.
#[tauri::command(async)]
fn import_attachment(path: String) -> Result<String, String> {
    let src = std::path::Path::new(&path);
    let dir = store::app_dir().join("attachments");
    let is_image = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            matches!(
                e.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "heic"
            )
        })
        .unwrap_or(false);
    if !is_image || src.starts_with(&dir) {
        return Ok(path);
    }
    let meta = std::fs::metadata(src).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > 50 * 1024 * 1024 {
        return Ok(path);
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name: String = src
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("image")
        .chars()
        .map(|c| if "/\\:<>\"|?*".contains(c) || c.is_control() { '_' } else { c })
        .take(80)
        .collect();
    let tag = uuid::Uuid::new_v4().simple().to_string();
    let dest = dir.join(format!("{}-{}", &tag[..12], name));
    std::fs::copy(src, &dest).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().to_string())
}

/// Persist a pasted/dropped file (base64) under ~/.renviel/attachments and
/// return its absolute path so it can ride along as a message attachment.
#[tauri::command(async)]
fn save_attachment(name: String, data_base64: String) -> Result<String, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&data_base64)
        .map_err(|e| format!("bad base64: {e}"))?;
    if bytes.len() > 50 * 1024 * 1024 {
        return Err("attachment exceeds 50 MB".into());
    }
    let dir = dirs::home_dir()
        .unwrap_or_default()
        .join(".renviel")
        .join("attachments");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // strip path separators + chars Windows rejects in file names
    let safe = name
        .chars()
        .map(|c| if "/\\:<>\"|?*".contains(c) || c.is_control() { '_' } else { c })
        .take(80)
        .collect::<String>();
    // uuid prefix — two pastes of "image.png" in one second must not collide
    let tag = uuid::Uuid::new_v4().simple().to_string();
    let path = dir.join(format!("{}-{}", &tag[..12], safe));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

/// Every running-map key a session can hold: its turn, its second opinion and
/// its git-text side run.
fn session_run_keys(id: &str) -> [String; 4] {
    [
        id.to_string(),
        format!("{id}::second"),
        format!("{id}{}", git_text::KEY_SUFFIX),
        format!("{id}{}", side_chat::KEY_SUFFIX),
    ]
}

/// A side run with no view of its own: the commit text (git_text.rs) and a
/// side question (side_chat.rs) answer as the command's value.
fn is_silent_key(key: &str) -> bool {
    git_text::is_silent_key(key) || side_chat::is_key(key)
}

/// Deleting a session also stops its CLI: nothing in the UI could reach an
/// orphaned turn any more (no session, no tray row, no Stop), yet it kept
/// editing the folder. Its runner then finds the session gone and still
/// emits `done`, so the UI's running state clears.
/// The session leaves the store and its runs are marked cancelled under one
/// store lock: send_message / second_opinion check the session and claim
/// their run under that lock too, so nothing can start on it in between and
/// run on unseen. async: the kill waits for `taskkill` (Windows) / `kill`.
/// The shadow repos it alone used are only taken out of use under the lock:
/// removing their files (thousands, seconds in a big project) froze every
/// window's command meanwhile, and the stopped CLI waited for its signal.
/// Everything kept in memory for a session, dropped when it is deleted, alone
/// or with "Delete all" (which skipped the first three and none of them
/// reached the agent browser's hosts or a goal loop's forced check).
/// Every per-session memory goes in here, once.
fn forget_session_everywhere(id: &str) {
    session_messages::forget_session(id);
    task_proposals::forget_session(id);
    agent_servers::forget(id);
    claude_approvals::forget_session(id);
    computer_use::forget_session(id);
    image_gen::forget_session(id);
    devices::forget_session(id);
    visuals::forget_session(id);
    agent_browser::forget_session(id);
    check::forget_session(id);
}

#[tauri::command(async)]
fn delete_session(id: String, discard: Option<bool>, state: State<AppState>, app: AppHandle) {
    let (stops, worktree, detached) = {
        let mut store = state.store.lock().unwrap();
        let stops: Vec<StopOrder> = {
            let mut running = state.running.lock().unwrap();
            session_run_keys(&id)
                .iter()
                .filter_map(|key| request_stop(&mut running, key))
                .collect()
        };
        // only ids we actually hold — the id becomes a file name, so an
        // arbitrary string ("../account") would delete files outside sessions/
        let mut worktree = None;
        let mut detached = checkpoint::Detached::default();
        if let Some(gone) = store.sessions.remove(&id) {
            forget_session_everywhere(&id);
            detached = store.delete_session_data(&gone);
            worktree = leftover_worktree(&store, &gone);
        }
        (stops, worktree, detached)
    };
    // its browser calls stop now, not once the CLI is gone (`cancel_run`)
    agent_browser::end_turn(&id);
    send_stops(&state.running, stops);
    // its window goes with it (a turn it ran was stopped above)
    session_window::close_for(&app, &id);
    if let Some((wt, path)) = worktree {
        drop_worktree_later(wt, path, discard.unwrap_or(false), state.running.clone(), session_run_keys(&id).to_vec());
    }
    detached.remove();
}

/// The worktree a deleted session leaves behind — unless another session
/// (a fork) still works in that folder.
fn leftover_worktree(store: &store::Store, gone: &Session) -> Option<(model::Worktree, PathBuf)> {
    // a session that couldn't be read may be a fork working in it
    if store::sessions_unread() {
        return None;
    }
    let wt = gone.worktree.clone()?;
    let shared = store.sessions.values().any(|s| s.workdir == gone.workdir);
    (!shared).then(|| (wt, gone.workdir.clone()))
}

/// Removes a deleted session's worktree once its stopped CLI is gone. A
/// plain delete only removes a CLEAN worktree (nothing uncommitted is lost;
/// the branch and its commits stay — an untouched branch goes with it);
/// `discard` (a comparison run the user threw away) forces it and drops the
/// branch.
fn drop_worktree_later(wt: model::Worktree, path: PathBuf, discard: bool, running: RunningMap, keys: Vec<String>) {
    std::thread::spawn(move || {
        // until the stopped runs of the session are gone from the map (their
        // CLI reaped and the record saved): a CLI that ignores TERM is killed
        // only after STOP_GRACE, and a fixed 2 s removed the folder under it.
        // Capped, so a stuck run can't keep it forever.
        wait_runs_gone(&running, &keys, STOP_GRACE + std::time::Duration::from_secs(10));
        // the session's folder can be a sub-folder of its worktree
        let root = gitops::repo_root(&path).unwrap_or_else(|| path.clone());
        // a branch nothing happened on (no change, no commit) is only
        // clutter once its session is gone
        let untouched = !discard && gitops::worktree_untouched(&wt, &root).unwrap_or(false);
        match gitops::worktree_remove(&wt, &root, discard, discard || untouched) {
            Ok(()) => checkpoint::forget(&path),
            Err(e) => eprintln!("worktree kept at {}: {e}", path.display()),
        }
    });
}

/// Waits until none of `keys` is in the running map, at most `cap`.
fn wait_runs_gone(running: &RunningMap, keys: &[String], cap: std::time::Duration) {
    let until = std::time::Instant::now() + cap;
    while std::time::Instant::now() < until {
        if !keys.iter().any(|k| running.lock().unwrap_or_else(|e| e.into_inner()).contains_key(k)) {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Settings → Data → Delete all; same order as `delete_session`.
#[tauri::command(async)]
fn clear_all_sessions(state: State<AppState>, app: AppHandle) {
    let (stops, all, detached) = {
        let mut store = state.store.lock().unwrap();
        // every run (turn or second opinion) belongs to a session going now
        let stops: Vec<StopOrder> = {
            let mut running = state.running.lock().unwrap();
            let keys: Vec<String> = running.keys().cloned().collect();
            keys.iter().filter_map(|key| request_stop(&mut running, key)).collect()
        };
        let all: Vec<Session> = store.sessions.drain().map(|(_, s)| s).collect();
        for gone in &all {
            forget_session_everywhere(&gone.id);
        }
        let detached: Vec<checkpoint::Detached> = all.iter().map(|gone| store.delete_session_data(gone)).collect();
        store.delete_all_handoffs();
        (stops, all, detached)
    };
    for s in &all {
        agent_browser::end_turn(&s.id);
    }
    send_stops(&state.running, stops);
    session_window::close_all(&app);
    // clean worktrees go too (dirty ones keep their uncommitted work)
    // (all stay while a session couldn't be read: it may work in one)
    let mut seen = std::collections::HashSet::new();
    let unread = store::sessions_unread();
    for s in all {
        if let Some(wt) = s.worktree.filter(|_| !unread) {
            if seen.insert(s.workdir.clone()) {
                drop_worktree_later(wt, s.workdir, false, state.running.clone(), session_run_keys(&s.id).to_vec());
            }
        }
    }
    for d in detached {
        d.remove();
    }
}

#[tauri::command]
fn rename_session(session_id: String, title: String, state: State<AppState>) -> Result<Session, String> {
    let mut store = state.store.lock().unwrap();
    {
        let sess = store.sessions.get_mut(&session_id).ok_or("session not found")?;
        let t: String = title.trim().chars().take(80).collect();
        if t.is_empty() {
            return Err("empty title".into());
        }
        sess.title = t;
    }
    let out = store.sessions.get(&session_id).unwrap().clone();
    store.save_session(&out);
    Ok(out)
}

#[tauri::command(async)]
fn set_session_model(session_id: String, model: Option<String>, state: State<AppState>) -> Result<Session, String> {
    // one plain token (never a flag): see `model::is_choice_id`
    let model = model.map(|m| m.trim().to_string());
    if model.as_deref().is_some_and(|m| !m.is_empty() && !crate::model::is_choice_id(m)) {
        return Err("invalid model id".into());
    }
    let mut store = state.store.lock().unwrap();
    let settings = store.settings.clone();
    let profile = store.sessions.get(&session_id).and_then(|s| store.profile(&s.profile_id));
    {
        let sess = store.sessions.get_mut(&session_id).ok_or("session not found")?;
        sess.set_model_override(model.filter(|m| !m.trim().is_empty()));
        // a model picked right after a switch (the account + model picker
        // switches, then sets the model): the owed divider names the model
        // the next turn really runs, not the one the switch saw
        if let (Some(i), Some(p)) = (handoff::owed_switch(sess), profile) {
            let run = engine::model_for_profile(&p, sess, &settings);
            let m = &mut sess.messages[i];
            if let Ok(mut body) = serde_json::from_str::<serde_json::Value>(&m.text) {
                if body.get("to").is_some() {
                    body["to"]["model"] = json!(run);
                    m.text = body.to_string();
                }
            }
        }
    }
    let out = store.sessions.get(&session_id).unwrap().clone();
    store.save_session(&out);
    Ok(out)
}

#[tauri::command]
fn set_session_effort(session_id: String, effort: Option<String>, state: State<AppState>) -> Result<Session, String> {
    let effort = effort.map(|e| e.trim().to_string());
    if effort.as_deref().is_some_and(|e| !e.is_empty() && !crate::model::is_choice_id(e)) {
        return Err("invalid effort".into());
    }
    let mut store = state.store.lock().unwrap();
    {
        let sess = store.sessions.get_mut(&session_id).ok_or("session not found")?;
        sess.effort = effort.filter(|e| !e.trim().is_empty());
    }
    let out = store.sessions.get(&session_id).unwrap().clone();
    store.save_session(&out);
    Ok(out)
}

#[tauri::command]
fn set_session_workdir(session_id: String, workdir: String, state: State<AppState>) -> Result<Session, String> {
    let expanded = if let Some(rest) = workdir.strip_prefix("~/") {
        dirs::home_dir().unwrap_or_default().join(rest)
    } else {
        PathBuf::from(&workdir)
    };
    if !expanded.is_dir() {
        return Err("workdir does not exist".into());
    }
    let mut store = state.store.lock().unwrap();
    refuse_while_running(&state, &session_id)?;
    {
        let sess = store.sessions.get_mut(&session_id).ok_or("session not found")?;
        // the folder IS the worktree: moving away would leave `worktree`
        // pointing at a folder the session no longer works in
        if sess.worktree.is_some() {
            return Err("this session works on its own branch — its folder can't be changed".into());
        }
        sess.workdir = settled_workdir(expanded);
    }
    let out = store.sessions.get(&session_id).unwrap().clone();
    store.save_session(&out);
    Ok(out)
}

/// The CLI conversations the person started outside Renviel since `since`
/// (import_sessions.rs), newest first, the ones that are sessions here marked.
fn terminal_chats(state: &State<AppState>, since: i64) -> Vec<import_sessions::Importable> {
    let (live, cli_ids): (std::collections::HashSet<String>, std::collections::HashSet<String>) = {
        let store = state.store.lock().unwrap();
        (
            store.sessions.keys().cloned().collect(),
            store.sessions.values().filter_map(|s| s.cli_session_id.clone()).collect(),
        )
    };
    let mut all: Vec<import_sessions::Importable> =
        [Provider::Claude, Provider::Codex].into_iter().flat_map(|p| import_sessions::list(p, since)).collect();
    all.sort_by_key(|i| std::cmp::Reverse(i.updated_at));
    all.truncate(300);
    import_sessions::mark_imported(&mut all, &live, &cli_ids);
    all
}

/// "Continue a terminal session": all of them.
#[tauri::command(async)]
fn list_terminal_sessions(state: State<AppState>) -> Vec<import_sessions::Importable> {
    terminal_chats(&state, 0)
}

/// The folders the person worked in with Claude Code or Codex in the last 30
/// days, each with its chats that aren't sessions here yet: the tour offers
/// them, and the session list shows the chats under the ones it was given.
#[tauri::command(async)]
fn terminal_projects(state: State<AppState>) -> Vec<import_sessions::TerminalProject> {
    let mut rows = terminal_chats(&state, now() - 30 * 86_400);
    rows.retain(|r| r.imported_as.is_none());
    import_sessions::by_folder(rows, dirs::home_dir().as_deref())
}

/// Bring one terminal session in as a session of `profile_id`. The same
/// provider's account resumes the CLI's own transcript (a copy is installed in
/// its home; `native: false` asks for the note instead — a transcript's earlier
/// reasoning belongs to the account that wrote it); any other account carries
/// on from a handoff note.
#[tauri::command(async)]
fn import_terminal_session(provider: Provider, id: String, profile_id: String, native: Option<bool>, state: State<AppState>) -> Result<Session, String> {
    let (profile, default_dir) = {
        let store = state.store.lock().unwrap();
        let p = store.profiles.iter().find(|p| p.id == profile_id).cloned().ok_or("profile not found")?;
        (p, store.settings.default_workdir.clone())
    };
    // it is a session here already (a second click, another window): that one
    if let Some(s) = import_sessions::imported(provider, &id).and_then(|sid| state.store.lock().unwrap().sessions.get(&sid).cloned()) {
        return Ok(s);
    }
    let path = import_sessions::find(provider, &id).ok_or("that terminal session isn't there any more")?;
    let loaded = import_sessions::load(provider, &path)?;
    if !loaded.messages.iter().any(|m| m.role == "user") {
        return Err("nothing to import: there is no request in it".into());
    }
    let cwd = PathBuf::from(&loaded.cwd);
    let folder_ok = !loaded.cwd.is_empty() && cwd.is_dir();
    let workdir = if folder_ok {
        cwd
    } else {
        default_dir
            .as_deref()
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .or_else(dirs::home_dir)
            .ok_or("no folder to work in")?
    };
    let mut s = new_session(profile.id.clone(), workdir.clone());
    s.title = if loaded.title.trim().is_empty() { "Imported session".into() } else { loaded.title.clone() };
    s.last_model = loaded.model.clone();
    s.messages = loaded.messages.into();
    if loaded.dropped > 0 {
        let mut note = ChatMsg::new("system", "info", tt_import_dropped(loaded.dropped));
        note.detail = Some(serde_json::json!({"code": "import_dropped", "n": loaded.dropped}).to_string());
        note.ts = s.messages.first().map(|m| m.ts).unwrap_or_else(now);
        s.messages.insert(0, note);
    }
    s.created_at = s.messages.iter().map(|m| m.ts).filter(|t| *t > 0).min().unwrap_or_else(now);
    // the same provider resumes its own transcript, filed under the folder the
    // session will run in; everything else carries on from a handoff note
    // a session of this account that still resumes the installed copy keeps it
    let in_use = state.store.lock().unwrap().sessions.values().any(|o| o.profile_id == profile.id && o.cli_session_id.as_deref() == Some(id.as_str()));
    // a terminal chat of another sign-in: an API key can't resume it at all
    let refused = provider == Provider::Claude && bills_per_token(&profile);
    let native = native.unwrap_or(true)
        && profile.provider == provider
        && !refused
        && import_sessions::install_for_resume(&profile, provider, &path, &id, &workdir.to_string_lossy(), in_use);
    if native {
        s.cli_session_id = Some(id.clone());
        // Claude Code resumes another sign-in's conversation only as a copy
        // under a new id, and which one began this is not known
        s.fork_pending = provider == Provider::Claude;
    } else {
        s.seed_context = handoff::import_seed(&s, Some(provider));
    }
    let mut store = state.store.lock().unwrap();
    store.sessions.insert(s.id.clone(), s.clone());
    store.save_session(&s);
    import_sessions::remember_import(provider, &id, &s.id);
    Ok(s)
}

/// The account runs on an API key or an endpoint: Claude Code can't make its
/// copy of another sign-in's conversation there ("a copy needs a sign-in with a
/// known organization").
fn bills_per_token(profile: &Profile) -> bool {
    auth_kind(profile).as_deref() == Some("apikey")
}

/// After Claude Code refused to resume a conversation another sign-in began
/// (`engine::claude_other_sign_in`): the next turn takes the CLI's own way on,
/// a copy under a new id, or, where that can't be made (an API key, a copy
/// refused too), starts afresh from a handoff note. `began` = the session as
/// the refused turn found it.
fn go_on_in_a_copy(sess: &mut Session, began: &Session, no_copy: bool) {
    if no_copy || began.fork_pending {
        sess.seed_context = handoff::resume_seed(sess, Some(Provider::Claude));
        sess.cli_session_id = None;
        sess.cli_cost = None;
        sess.cli_instructions = None;
        sess.fork_pending = false;
    } else {
        sess.cli_session_id = began.cli_session_id.clone();
        sess.fork_pending = true;
    }
}

fn tt_import_dropped(n: usize) -> String {
    format!("The first {n} rows of this long terminal session were left out.")
}

#[tauri::command]
fn rename_profile(id: String, label: String, state: State<AppState>) -> Result<Profile, String> {
    let label = label.trim().to_string();
    if label.is_empty() {
        return Err("label empty".into());
    }
    let mut store = state.store.lock().unwrap();
    let p = store
        .profiles
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or("profile not found")?;
    p.label = label;
    let out = p.clone();
    store.save_profiles();
    Ok(out)
}

fn profile_by_id(state: &State<AppState>, id: &str) -> Result<Profile, String> {
    state
        .store
        .lock()
        .unwrap()
        .profiles
        .iter()
        .find(|p| p.id == id)
        .cloned()
        .ok_or_else(|| "profile not found".to_string())
}

/// "Use my CLI setup" (setup_sync.rs): what this account would mirror from
/// the person's own CLI config, and what it already did.
#[tauri::command(async)]
fn setup_sync_status(id: String, state: State<AppState>) -> Result<setup_sync::Status, String> {
    Ok(setup_sync::status(&profile_by_id(&state, &id)?))
}

/// Switch "Use my CLI setup" on (copies now) or off (removes the copies).
#[tauri::command(async)]
fn set_profile_sync_setup(id: String, on: bool, state: State<AppState>) -> Result<setup_sync::Status, String> {
    if !on && profile_busy(&state.running.lock().unwrap(), &id) {
        return Err("a turn is running on this account — stop it first".into());
    }
    let p = {
        let mut store = state.store.lock().unwrap();
        let p = store.profiles.iter_mut().find(|p| p.id == id).ok_or("profile not found")?;
        if !setup_sync::supported(p.provider) {
            return Err("this provider has no setup to mirror".into());
        }
        p.sync_setup = on;
        let out = p.clone();
        store.save_profiles();
        out
    };
    let _files = engine::files_locks(&p.id);
    setup_sync::forget_throttle(&p.id);
    Ok(if on { setup_sync::sync_now(&p) } else { setup_sync::remove(&p) })
}

/// "Sync now": mirror again without waiting for the next turn.
#[tauri::command(async)]
fn setup_sync_now(id: String, state: State<AppState>) -> Result<setup_sync::Status, String> {
    let p = profile_by_id(&state, &id)?;
    if !p.sync_setup {
        return Err("switch \"Use my CLI setup\" on first".into());
    }
    let _files = engine::files_locks(&p.id);
    setup_sync::forget_throttle(&p.id);
    Ok(setup_sync::sync_now(&p))
}

/// Customize page → Skills: what each account's skills folder holds.
#[tauri::command(async)]
fn skills_list(id: String, state: State<AppState>) -> Result<Vec<skills::InstalledSkill>, String> {
    Ok(skills::list(&profile_by_id(&state, &id)?))
}

/// Installs a catalog skill (by id only) into one account's skills folder.
#[tauri::command(async)]
fn skill_install(id: String, skill: String, state: State<AppState>) -> Result<skills::InstalledSkill, String> {
    // no lock: the download lands in a temporary folder and only a rename
    // puts it in place, which fails rather than merge into a folder that
    // "Use my CLI setup" made meanwhile
    skills::install(&profile_by_id(&state, &id)?, &skill)
}

/// Removes a skill Renviel installed (never the person's own folder).
#[tauri::command(async)]
fn skill_remove(id: String, name: String, state: State<AppState>) -> Result<(), String> {
    skills::remove(&profile_by_id(&state, &id)?, &name)
}

/// Customize page → Plugins: what one account's CLI lists as installed.
#[tauri::command(async)]
fn plugins_list(id: String, state: State<AppState>) -> Result<Vec<plugins::InstalledPlugin>, String> {
    let profile = profile_by_id(&state, &id)?;
    let settings = state.store.lock().unwrap().settings.clone();
    plugins::list(&profile, &settings)
}

/// Installs a catalog plugin (by id only) into one account, through its CLI.
#[tauri::command(async)]
fn plugin_install(id: String, plugin: String, state: State<AppState>) -> Result<Vec<plugins::InstalledPlugin>, String> {
    let profile = profile_by_id(&state, &id)?;
    let settings = state.store.lock().unwrap().settings.clone();
    plugins::install(&profile, &settings, &plugin)
}

/// Removes a plugin the account's CLI lists (by its `name@marketplace` id).
#[tauri::command(async)]
fn plugin_remove(id: String, plugin: String, force: Option<bool>, state: State<AppState>) -> Result<Vec<plugins::InstalledPlugin>, String> {
    let profile = profile_by_id(&state, &id)?;
    let settings = state.store.lock().unwrap().settings.clone();
    plugins::remove(&profile, &settings, &plugin, force.unwrap_or(false))
}

/// Aggregated usage for the profile detail sheet.
#[tauri::command]
async fn profile_usage(id: String, state: State<'_, AppState>) -> Result<UsageStats, String> {
    let (profile, settings) = {
        let store = state.store.lock().unwrap();
        let p = store
            .profiles
            .iter()
            .find(|p| p.id == id)
            .cloned()
            .ok_or("profile not found")?;
        (p, store.settings.clone())
    };
    let before = profile.clone();
    let mut stats = tauri::async_runtime::spawn_blocking(move || build_usage_stats(&profile, &settings))
        .await
        .map_err(|e| e.to_string())??;
    // keep the sidebar label fresh: persist the newest snapshot
    {
        let mut store = state.store.lock().unwrap();
        let changed = store
            .profiles
            .iter_mut()
            .find(|p| p.id == id)
            .is_some_and(|p| persist_usage_snapshot(p, &before, &mut stats));
        if changed {
            store.save_profiles();
        }
    }
    Ok(stats)
}

/// Writes what `build_usage_stats` found onto the stored profile — each
/// field only while it still holds the value the read started from. The
/// read can block for 15 s (codex app-server); a post-turn scrape or a
/// RateLimits event that stored a newer quota meanwhile must not be
/// replaced by the older copy a failed live read hands back — that newer
/// snapshot is what `stats` reports then. Returns whether the profile
/// changed.
fn persist_usage_snapshot(p: &mut Profile, before: &Profile, stats: &mut UsageStats) -> bool {
    fn set<T: Clone + PartialEq>(cur: &mut Option<T>, before: &Option<T>, new: &Option<T>) -> bool {
        if new.is_none() || cur != before || cur == new {
            return false;
        }
        cur.clone_from(new);
        true
    }
    let q = set(&mut p.quota, &before.quota, &stats.quota);
    let plan = set(&mut p.plan_type, &before.plan_type, &stats.plan_type);
    let credits = set(&mut p.credits_balance, &before.credits_balance, &stats.credits_balance);
    if !stats.quota_live && p.quota.is_some() {
        stats.quota.clone_from(&p.quota);
    }
    q || plan || credits
}

/// Instant part: quota/plan/credits via the ChatGPT backend API. The 30-day
/// token chart ships separately via profile_usage_daily.
fn build_usage_stats(profile: &Profile, settings: &Settings) -> Result<UsageStats, String> {
    // start from the stored snapshot — without a live read it is what the
    // UI shows, flagged `quota_live: false` so it isn't passed off as current
    let mut quota = profile.quota.clone();
    let mut quota_live = false;
    let mut plan = profile.plan_type.clone();
    let mut credits = profile.credits_balance.clone();

    // live quota from ChatGPT backend (instant) — file scan is the fallback
    if profile.provider == Provider::Codex {
        let home = profile
            .home_dir
            .clone()
            .unwrap_or_else(|| profile.provider.default_home());
        // not while the CLI is being replaced, and an update waits for it (cli_updates.rs)
        let cli_use = installer::use_cli(Provider::Codex).ok();
        let bin = engine::resolve_binary(Provider::Codex, settings).filter(|_| cli_use.is_some());
        if let Some(api) = bin.and_then(|b| engine::fetch_codex_usage(&b, &home)) {
            let w = engine::codex_usage_windows(&api);
            if !w.is_empty() {
                quota = Some(w);
                quota_live = true;
            }
            if let Some(p) = api.get("plan_type").and_then(|p| p.as_str()) {
                plan = Some(p.to_string());
            }
            if let Some(b) = api.pointer("/credits/balance").and_then(|b| b.as_str()) {
                credits = Some(b.to_string());
            }
        }
    }

    // Grok Build's plan (an API key or an own endpoint has none)
    if profile.provider == Provider::Grok && profile.endpoint.is_none() && profile.auth_kind.as_deref() != Some("apikey") {
        let home = profile.home_dir.clone().unwrap_or_else(|| profile.provider.default_home());
        let cli_use = installer::use_cli(Provider::Grok).ok();
        let bin = engine::resolve_binary(Provider::Grok, settings).filter(|_| cli_use.is_some());
        if let Some((window, name)) = bin.and_then(|b| engine::fetch_grok_usage(&b, &home)) {
            quota = Some(vec![window]);
            quota_live = true;
            plan = name.or(plan);
        }
    }

    // no live read and no stored snapshot yet: the newest rollout's tail (the
    // same data a turn's post-scrape stores, so a snapshot wins). Codex only
    // — no other CLI writes rate limits to its session files, and a claude
    // scan would read every transcript just to find none
    if quota.is_none() && profile.provider == Provider::Codex {
        let (rl, _) = engine::scan_usage(profile);
        if let Some(rl) = rl {
            let mut w = Vec::new();
            if let Some(p) = rl.get("primary").and_then(engine::parse_quota_window) {
                w.push(p);
            }
            if let Some(s) = rl.get("secondary").and_then(engine::parse_quota_window) {
                w.push(s);
            }
            if !w.is_empty() {
                quota = Some(w);
            }
            if plan.is_none() {
                plan = rl.get("plan_type").and_then(|p| p.as_str()).map(String::from);
            }
            if credits.is_none() {
                credits = rl
                    .get("credits")
                    .and_then(|c| c.get("balance"))
                    .and_then(|b| b.as_str())
                    .map(String::from);
            }
        }
    }

    let daily_map: HashMap<String, u64> = HashMap::new();

    let today = chrono::Local::now().date_naive();
    let mut daily = Vec::new();
    for i in (0..30).rev() {
        let d = today - chrono::Duration::days(i);
        let key = d.format("%Y-%m-%d").to_string();
        daily.push(UsageDay {
            tokens: daily_map.get(&key).copied().unwrap_or(0),
            date: key,
        });
    }
    let today_key = today.format("%Y-%m-%d").to_string();
    let ykey = (today - chrono::Duration::days(1)).format("%Y-%m-%d").to_string();
    Ok(UsageStats {
        quota,
        quota_live,
        plan_type: plan,
        credits_balance: credits,
        today_tokens: daily_map.get(&today_key).copied().unwrap_or(0),
        yesterday_tokens: daily_map.get(&ykey).copied().unwrap_or(0),
        month_tokens: daily.iter().map(|d| d.tokens).sum(),
        daily,
    })
}


/// Token totals for the menu-bar popover: last 5 hours, today, 7 and 30
/// days, plus the 30-day series — one file scan (codex/claude CLI history).
#[derive(Serialize, Clone)]
struct UsagePeriods {
    h5: u64,
    day: u64,
    week: u64,
    month: u64,
    daily: Vec<UsageDay>,
}

#[tauri::command]
async fn profile_usage_periods(id: String, state: State<'_, AppState>) -> Result<UsagePeriods, String> {
    let profile = {
        let store = state.store.lock().unwrap();
        store.profiles.iter().find(|p| p.id == id).cloned().ok_or("profile not found")?
    };
    tauri::async_runtime::spawn_blocking(move || {
        let (_, map, h5) = engine::scan_usage_full(&profile);
        let today = chrono::Local::now().date_naive();
        let daily: Vec<UsageDay> = (0..30)
            .rev()
            .map(|i| {
                let key = (today - chrono::Duration::days(i)).format("%Y-%m-%d").to_string();
                UsageDay { tokens: map.get(&key).copied().unwrap_or(0), date: key }
            })
            .collect();
        let last = |n: usize| daily.iter().rev().take(n).map(|d| d.tokens).sum::<u64>();
        Ok(UsagePeriods { h5, day: last(1), week: last(7), month: last(30), daily: daily.clone() })
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- side panel: file browser + terminal ----------

#[derive(Serialize, Clone)]
struct DirEntry {
    name: String,
    is_dir: bool,
    size: u64,
}

/// `hidden`: dotfiles too (the editor's explorer shows `.gitignore`,
/// `.github`…); `.git` and `.DS_Store` never.
#[tauri::command(async)]
fn list_dir(path: String, hidden: Option<bool>) -> Result<Vec<DirEntry>, String> {
    let rd = std::fs::read_dir(&path).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') && (hidden != Some(true) || name == ".git" || name == ".DS_Store") {
            continue;
        }
        let md = e.metadata().ok();
        out.push(DirEntry {
            name,
            is_dir: md.as_ref().map(|m| m.is_dir()).unwrap_or(false),
            size: md.map(|m| m.len()).unwrap_or(0),
        });
    }
    out.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

/// Explorer "New file / New folder": never replaces anything that exists.
#[tauri::command(async)]
fn create_entry(path: String, dir: bool) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if p.symlink_metadata().is_ok() {
        return Err("editor:exists".into());
    }
    let r = if dir {
        std::fs::create_dir(&p)
    } else {
        std::fs::OpenOptions::new().write(true).create_new(true).open(&p).map(|_| ())
    };
    r.map_err(|e| e.to_string())
}

/// Explorer "Rename": refuses to replace another entry (a case-only rename
/// on a case-insensitive disk is the same entry and goes through).
#[tauri::command(async)]
fn rename_entry(from: String, to: String) -> Result<(), String> {
    let (f, t) = (PathBuf::from(&from), PathBuf::from(&to));
    if f.symlink_metadata().is_err() {
        return Err("not found".into());
    }
    if t.symlink_metadata().is_ok() && !same_entry(&f, &t) {
        return Err("editor:exists".into());
    }
    std::fs::rename(&f, &t).map_err(|e| e.to_string())
}

/// `a` and `b` name the very same directory entry — what a case-only
/// rename meets on a case-insensitive disk. Compared by identity, never by
/// lowercased strings: on a case-sensitive volume `A.txt` beside `a.txt` is
/// another file, which the string test let the rename replace.
#[cfg(not(target_os = "windows"))]
fn same_entry(a: &std::path::Path, b: &std::path::Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (a.symlink_metadata(), b.symlink_metadata()) {
        (Ok(x), Ok(y)) => x.dev() == y.dev() && x.ino() == y.ino(),
        _ => false,
    }
}

/// Windows: the final paths agree (canonicalize asks the file system, which
/// answers with the stored spelling), under the same folder.
#[cfg(target_os = "windows")]
fn same_entry(a: &std::path::Path, b: &std::path::Path) -> bool {
    let parent = |p: &std::path::Path| p.parent().and_then(|d| std::fs::canonicalize(d).ok());
    parent(a).is_some()
        && parent(a) == parent(b)
        && a.file_name().map(|n| n.to_string_lossy().to_lowercase()) == b.file_name().map(|n| n.to_string_lossy().to_lowercase())
        && matches!((std::fs::canonicalize(a), std::fs::canonicalize(b)), (Ok(x), Ok(y)) if x == y)
}

/// Shows a file or folder in Finder / Explorer, selected.
#[tauri::command(async)]
fn reveal_path(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if p.symlink_metadata().is_err() {
        return Err("not found".into());
    }
    #[cfg(target_os = "windows")]
    let r = {
        use std::os::windows::process::CommandExt;
        // explorer parses its own command line: /select,"<path>" (a Windows
        // path can't contain a quote)
        quiet_cmd("explorer").raw_arg(format!("/select,\"{}\"", plain_path(&p).display())).spawn()
    };
    #[cfg(not(target_os = "windows"))]
    let r = hand_over(std::process::Command::new("open").arg("-R").arg(&p));
    r.map(|_| ()).map_err(|e| e.to_string())
}

/// A file as the editor panel edits it. A `<textarea>` hands back LF-only
/// text whatever it was given, so the text is LF here and `write_file` puts
/// the file's own line breaks back.
#[derive(Serialize, Debug)]
struct EditableFile {
    text: String,
    /// the file uses CRLF line breaks (the majority, for mixed files)
    crlf: bool,
    /// the bytes on disk this text came from — see `write_file`'s `expected`
    version: String,
    /// the file the path led to when it was read (canonical): `write_file`'s
    /// `real`. Empty when it could not be resolved.
    real: String,
}

/// The file `path` leads to now: its real path, or for a missing file
/// (deleted since it was opened) its real folder joined with its name. Found
/// by `editor_walk`, so a link to another machine on the way is None, never
/// followed.
fn editor_target_in(path: &std::path::Path, chosen: Chosen) -> Option<PathBuf> {
    let found = editor_walk(path, chosen).ok()?;
    Some(plain_path(&link_walk::real_path(&found).ok()?))
}

#[cfg(all(test, unix))]
fn editor_target(path: &std::path::Path) -> Option<PathBuf> {
    editor_target_in(path, &Vec::new)
}

/// The editor's and viewers' walk of `path` (`link_walk`): each path it would
/// look up, a link's target included, is judged first and refused as
/// `file:remote` when it is another machine's or lies in the automounter's
/// mounts (`deep_link::Machine::automounter`: a share the person mounted
/// stays readable, a project on a NAS opens). A session's folder that is a
/// link of the person's own into the automounter or to `\\host\share` is
/// walked from its real folder (`walk_chosen`; `chosen`: every session's
/// folders). Lookup errors as the OS words them.
fn editor_walk(path: &std::path::Path, chosen: Chosen) -> Result<link_walk::Found<link_walk::RealDir>, String> {
    let abs = if path.is_absolute() { path.to_path_buf() } else { std::env::current_dir().map_err(|e| e.to_string())?.join(path) };
    let machine = deep_link::Machine::automounter();
    walk_chosen(&mut link_walk::Real, &abs, None, chosen, &|q| machine.off(&q.to_string_lossy())).map_err(link_walk::Stop::message)
}

/// The regular file the editor or a viewer reads, opened by the walk's own
/// handle (`link_walk::open`, never through a link): refused from its text
/// first (`off_machine`, any `..`), then `editor_walk`; anything but a
/// regular file is `not_file`, checked on the walk's entry (a FIFO with no
/// writer would block `open`) and again on the opened handle.
fn open_for_editor(path: &str, not_file: &str, chosen: Chosen) -> Result<(std::fs::File, std::fs::Metadata), String> {
    // a lookup of another machine's path sends the person's credentials there
    if deep_link::off_machine(path) {
        return Err("file:remote".into());
    }
    refuse_dot_dot(path)?;
    let found = editor_walk(std::path::Path::new(path), chosen)?;
    match found.kind {
        link_walk::Kind::File => {}
        link_walk::Kind::Missing => return Err(std::io::Error::from_raw_os_error(2).to_string()),
        _ => return Err(not_file.into()),
    }
    let file = link_walk::open(&found).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err(not_file.into());
    }
    Ok((file, meta))
}

fn file_version(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().take(16).map(|b| format!("{b:02x}")).collect()
}

/// Errors are `editor:*` codes the panel translates. Non-UTF-8 text is
/// refused rather than decoded lossily: a Windows-1254 / Latin-1 file would
/// come back from Save with every ş/ğ/ı turned into U+FFFD for good.
fn editable_file(bytes: &[u8]) -> Result<EditableFile, String> {
    if bytes.len() as u64 > EDITOR_MAX {
        return Err("editor:too-large".into());
    }
    if bytes[..bytes.len().min(8192)].contains(&0) {
        return Err("editor:binary".into());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "editor:not-utf8".to_string())?;
    let crlf_breaks = text.matches("\r\n").count();
    let all_breaks = text.matches('\n').count();
    Ok(EditableFile {
        text: text.replace("\r\n", "\n"),
        crlf: crlf_breaks > 0 && crlf_breaks * 2 >= all_breaks,
        version: file_version(bytes),
        real: String::new(),
    })
}

/// Editor text (LF) back to the file's line-break style.
fn with_line_breaks(text: &str, crlf: bool) -> String {
    let lf = text.replace("\r\n", "\n");
    if crlf {
        lf.replace('\n', "\r\n")
    } else {
        lf
    }
}

/// The editor's size limit (bytes).
const EDITOR_MAX: u64 = 1_500_000;

/// A regular file's bytes, never more than `EDITOR_MAX + 1` of them: a link to
/// /dev/zero, a multi-GB log or a FIFO must come back as a refusal, not fill
/// the memory (or block a worker): `open_for_editor`. One byte past the limit
/// is what `editable_file` turns into `editor:too-large`.
fn read_regular_in(path: &str, chosen: Chosen) -> Result<Vec<u8>, String> {
    let (file, _) = open_for_editor(path, "editor:binary", chosen)?;
    let mut bytes = Vec::new();
    file.take(EDITOR_MAX + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}

#[cfg(test)]
fn read_regular(path: &str) -> Result<Vec<u8>, String> {
    read_regular_in(path, &Vec::new)
}

/// The editor's commands as a test calls them: no session's folders.
#[cfg(test)]
fn read_file_t(path: String) -> Result<EditableFile, String> {
    read_file_in(&path, &Vec::new)
}
#[cfg(test)]
fn read_file_bytes_t(path: String) -> Result<Vec<u8>, String> {
    file_bytes(&path, &Vec::new)
}
#[cfg(test)]
fn write_file_t(path: String, contents: String, crlf: Option<bool>, expected: Option<String>, private: Option<bool>, real: Option<String>) -> Result<String, String> {
    write_file_in(path, contents, crlf, expected, private, real, &Vec::new)
}

/// Where a `..` lands after a link the text can't tell
/// (`/System/Cryptexes/App/../../..` is `/System/Volumes`):
/// the editor's and viewers' reads refuse a path with `..`
/// (`file:dot-dot`) before `editor_walk`, which would take it after links.
/// The editor, the explorer and the chat's links hand real paths without one.
fn refuse_dot_dot(path: &str) -> Result<(), String> {
    if std::path::Path::new(path).components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err("file:dot-dot".into());
    }
    Ok(())
}

/// What a viewer shows at most (PDFs, pictures, audio, video, tables,
/// notebooks): larger files open in the system's own app.
const VIEW_MAX: u64 = 64 * 1024 * 1024;

/// A file's bytes for the editor's viewers (`components/FileViewer.tsx`), as
/// an ArrayBuffer (no base64 over IPC): a regular file only, at most
/// `VIEW_MAX` (`view:too-large` beyond). The webview makes a blob: URL of it,
/// so the asset protocol's scope stays as it is.
#[tauri::command(async)]
fn read_file_bytes(path: String, state: State<'_, AppState>) -> Result<tauri::ipc::Response, String> {
    file_bytes(&path, &|| chosen_folders(&state.store)).map(tauri::ipc::Response::new)
}

/// `read_file_bytes` without the IPC wrapper.
fn file_bytes(path: &str, chosen: Chosen) -> Result<Vec<u8>, String> {
    let (file, meta) = open_for_editor(path, "view:not-file", chosen)?;
    if meta.len() > VIEW_MAX {
        return Err("view:too-large".into());
    }
    let mut bytes = Vec::new();
    file.take(VIEW_MAX + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > VIEW_MAX {
        return Err("view:too-large".into());
    }
    Ok(bytes)
}

/// Full read for the editor panel (caps at ~1.5MB; refuses binary and
/// non-UTF-8 text).
#[tauri::command(async)]
fn read_file(path: String, state: State<'_, AppState>) -> Result<EditableFile, String> {
    read_file_in(&path, &|| chosen_folders(&state.store))
}

fn read_file_in(path: &str, chosen: Chosen) -> Result<EditableFile, String> {
    let bytes = read_regular_in(path, chosen)?;
    let mut file = editable_file(&bytes)?;
    file.real = editor_target_in(std::path::Path::new(path), chosen).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(file)
}

/// Writes `contents` and returns the new version. The editor passes `crlf`
/// (restore the file's CRLF breaks) and `expected` (the version it loaded):
/// when the file changed on disk since — the agent edited it during a turn
/// — the write is refused with `editor:changed` instead of silently
/// replacing the agent's work; the panel asks, then saves without it.
/// It also passes `real` (the file the path led to when it was read), with
/// or without `expected`: a path that leads somewhere else now (the entry
/// was swapped for a link, which a sandboxed agent can do though it cannot
/// write outside its folder) is refused with `editor:moved`, even after the
/// person said "overwrite", and the save itself resolves no link
/// (`nofollow::replace_in`). Exports (session Markdown, settings JSON) pass
/// none of them.
#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
fn write_file(
    path: String,
    contents: String,
    crlf: Option<bool>,
    expected: Option<String>,
    private: Option<bool>,
    real: Option<String>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    write_file_in(path, contents, crlf, expected, private, real, &|| chosen_folders(&state.store))
}

#[allow(clippy::too_many_arguments)]
fn write_file_in(
    path: String,
    contents: String,
    crlf: Option<bool>,
    expected: Option<String>,
    private: Option<bool>,
    real: Option<String>,
    chosen: Chosen,
) -> Result<String, String> {
    let real = real.filter(|r| !r.is_empty()).map(PathBuf::from);
    if let Some(real) = &real {
        if editor_target_in(std::path::Path::new(&path), chosen).as_ref() != Some(real) {
            return Err("editor:moved".into());
        }
    }
    if let Some(expected) = expected {
        // bounded like read_file: a file the editor could not have read is "changed"
        let current = read_regular_in(&path, chosen).ok().filter(|b| b.len() as u64 <= EDITOR_MAX).map(|b| file_version(&b));
        if current.as_deref() != Some(expected.as_str()) {
            return Err("editor:changed".into());
        }
    }
    let text = match crlf {
        Some(crlf) => with_line_breaks(&contents, crlf),
        None => contents,
    };
    // never truncate-then-write: a crash or a full disk mid-save left the
    // person's file empty (store::replace_file / engine::write_file_atomic)
    let path = std::path::Path::new(&path);
    if private == Some(true) {
        engine::write_file_atomic(path, &text).map_err(|e| e.to_string())?;
    } else if let Some(real) = &real {
        // the checked file itself, by its real folder: a link swapped in
        // after the check is refused, never followed
        let (Some(dir), Some(name)) = (real.parent(), real.file_name()) else {
            return Err("editor:moved".into());
        };
        nofollow::replace_in(dir, name, text.as_bytes()).map_err(|e| e.to_string())?;
    } else {
        store::replace_file(path, text.as_bytes()).map_err(|e| e.to_string())?;
    }
    Ok(file_version(text.as_bytes()))
}

/// Starts the session's shell in `workdir` on a pseudo-terminal of
/// `cols`×`rows`; output streams as `term-output`, the shell's end as
/// `term-exit`, both tagged with `run` — a restarted shell's view must not
/// take the old one's last bytes or its exit for its own. With a
/// `profile_id` the terminal runs that ACCOUNT's own CLI instead of the login
/// shell (term_cli.rs: same binary, home and guards as a turn; it ends when
/// the CLI exits); with a `custom_cli` id it runs that Settings entry's program
/// as typed by hand (custom_cli.rs). Stays a plain command, not async: the panel's `term_stop`
/// and the `term_start` after it must keep their IPC order — resolving a
/// binary is a few file checks.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
fn term_start(
    id: String,
    workdir: String,
    cols: Option<u16>,
    rows: Option<u16>,
    run: Option<u64>,
    profile_id: Option<String>,
    // a Settings → Custom CLIs entry (custom_cli.rs): its id, never a command
    custom_cli: Option<String>,
    app: AppHandle,
    state: State<AppState>,
) -> Result<(), String> {
    {
        let mut terms = state.terms.lock().unwrap();
        if let Some(h) = terms.get_mut(&id) {
            if h.child.try_wait().map(|s| s.is_none()).unwrap_or(false) {
                return Ok(()); // already alive
            }
        }
    }
    // the command first: a refused account must not leave a pty behind
    let mut cli_provider = None;
    // a Grok account's approval rules a project's own servers would run under
    // stay out of its file while this terminal lives, as while a turn does
    let mut grok_rule = None;
    // what the agents may read of it (term_buffer.rs): never an account's CLI
    let mut kind = term_buffer::Kind::Shell;
    let command = match profile_id.as_deref().filter(|p| !p.is_empty()) {
        Some(pid) => {
            let (profile, settings) = {
                let store = state.store.lock().unwrap();
                (store.profile(pid).ok_or("profile not found")?, store.settings.clone())
            };
            cli_provider = Some(profile.provider);
            kind = term_buffer::Kind::AccountCli;
            let command = term_cli::command(&profile, &settings, &workdir, &[])?;
            if profile.provider == Provider::Grok {
                grok_rule = renviel_tools::hold_grok_rule_now(&profile.id, engine::profile_home(&profile), PathBuf::from(&workdir));
            }
            command
        }
        None => match custom_cli.as_deref().filter(|c| !c.is_empty()) {
            Some(cid) => {
                let settings = state.store.lock().unwrap().settings.clone();
                let name = settings.custom_clis.iter().find(|c| c.id == cid).map(|c| c.name.clone()).unwrap_or_default();
                kind = term_buffer::Kind::Custom(name);
                custom_cli::command(&settings.custom_clis, cid, &workdir)?
            }
            None => term_command(&workdir),
        },
    };
    let pair = portable_pty::native_pty_system()
        .openpty(pty_size(cols, rows))
        .map_err(|e| e.to_string())?;
    let child = pair.slave.spawn_command(command).map_err(|e| e.to_string())?;
    // the parent's copy of the slave end must close, or the reader never
    // sees EOF when the shell exits
    drop(pair.slave);
    #[cfg(target_os = "windows")]
    let (watched_id, watched_pid) = (id.clone(), child.process_id());
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = term_writer(pair.master.take_writer().map_err(|e| e.to_string())?).0;
    let reader_id = id.clone();
    let reader_app = app.clone();
    let sink = term_buffer::open(&id, kind);
    // the reads go to a second thread that sends them on in batches: a fast
    // command is a flood of tiny reads (`seq 1 200000`: 128,970 reads of ~11
    // bytes in 162 ms, measured), each one was an event to the window
    let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    std::thread::spawn(move || {
        let mut pending: Vec<u8> = Vec::new();
        coalesce_reads(&rx, |bytes| {
            pending.extend_from_slice(&bytes);
            if let Some(data) = take_utf8(&mut pending) {
                sink.push(&data);
                let _ = reader_app.emit("term-output", json!({ "id": reader_id, "run": run, "data": data }));
            }
        });
        sink.ended();
        let _ = reader_app.emit("term-exit", json!({ "id": reader_id, "run": run }));
        // (nothing holds the pty any more: the CLI is gone)
        drop(grok_rule);
    });
    let old = state.terms.lock().unwrap().insert(
        id,
        TermHandle {
            writer,
            master: pair.master,
            child,
            provider: cli_provider,
        },
    );
    if let Some(old) = old {
        std::thread::spawn(move || old.kill());
    }
    #[cfg(target_os = "windows")]
    close_when_the_shell_ends(app.clone(), watched_id, watched_pid);
    Ok(())
}

/// Windows keeps a pseudo console's output open after its shell ended, until
/// the console is closed: `exit` left a terminal that looked alive and took no
/// key. The handle goes when the shell does, which ends the reader, and that
/// says `term-exit`. `pid` tells a restarted shell from this one.
#[cfg(target_os = "windows")]
fn close_when_the_shell_ends(app: AppHandle, id: String, pid: Option<u32>) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(250));
        let ended = {
            let state = app.state::<AppState>();
            let mut terms = state.terms.lock().unwrap();
            match terms.get_mut(&id) {
                Some(h) if h.child.process_id() == pid => match h.child.try_wait() {
                    Ok(None) => None,
                    _ => terms.remove(&id),
                },
                _ => return, // stopped or restarted
            }
        };
        if let Some(h) = ended {
            // outside the lock: closing the console waits for its last output
            drop(h);
            return;
        }
    });
}

/// The thread that writes a terminal's input to its pty, in the order it
/// came. A program in front that doesn't read its input (`npm run dev`,
/// `sleep`) makes a large paste block in `write_all`; that blocked this
/// command on the main thread while it held `terms`, so every other command
/// waited and `term_stop` couldn't run. The thread
/// ends when the handle (the sender) goes or the pty refuses a write.
fn term_writer(mut writer: Box<dyn Write + Send>) -> (std::sync::mpsc::Sender<Vec<u8>>, std::thread::JoinHandle<()>) {
    let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
    let t = std::thread::spawn(move || {
        while let Ok(bytes) = rx.recv() {
            if writer.write_all(&bytes).and_then(|_| writer.flush()).is_err() {
                break;
            }
        }
    });
    (tx, t)
}

/// Keystrokes / pasted text from the terminal view, as the pty expects them
/// (xterm.js already encodes Enter, arrows, ⌃C…). Handed to the terminal's
/// writer thread: this returns at once, in order, whatever the pty does.
#[tauri::command]
fn term_input(id: String, data: String, state: State<AppState>) -> Result<(), String> {
    let terms = state.terms.lock().unwrap();
    let h = terms.get(&id).ok_or("terminal not running")?;
    h.writer.send(data.into_bytes()).map_err(|_| "terminal not running".to_string())
}

/// The view's size in character cells — full-screen programs lay out to it.
#[tauri::command]
fn term_resize(id: String, cols: u16, rows: u16, state: State<AppState>) -> Result<(), String> {
    let terms = state.terms.lock().unwrap();
    let h = terms.get(&id).ok_or("terminal not running")?;
    h.master.resize(pty_size(Some(cols), Some(rows))).map_err(|e| e.to_string())
}

#[tauri::command]
fn term_stop(id: String, state: State<AppState>) {
    // unregister here, in IPC order — the panel's cleanup is followed by a
    // (sync) term_start for the same id, which must not find the old shell
    // alive — but kill on a thread: kill_tree (taskkill /T /F on Windows) +
    // wait() would block the main thread
    let h = state.terms.lock().unwrap().remove(&id);
    term_buffer::close(&id);
    if let Some(h) = h {
        std::thread::spawn(move || h.kill());
    }
}

/// when the popover last hid itself on blur — clicking the tray icon to
/// close it blurs it first, and that click must not reopen it
static TRAY_HIDDEN_AT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

const TRAY_W: f64 = 360.0;
const TRAY_H: f64 = 520.0;

/// Menu-bar usage popover (label "tray", same frontend — main.tsx renders
/// `TrayUsage` for that label). Created on first click, then shown/hidden;
/// placed under the icon on macOS, above it on Windows (taskbar at the
/// bottom), clamped to the monitor. Hides itself when it loses focus.
/// The popover's system material (macOS vibrancy) follows the WINDOW's
/// appearance, which is the system's unless set: a light Renviel under a dark
/// menu bar drew its light content over dark glass — a grey veil (and the
/// other way round). TrayUsage reports the theme it shows; only the tray
/// window may set its own.
#[tauri::command]
fn tray_appearance(window: tauri::Window, dark: bool) {
    if window.label() != "tray" {
        return;
    }
    let _ = window.set_theme(Some(if dark { tauri::Theme::Dark } else { tauri::Theme::Light }));
}

fn toggle_tray_popover(app: &AppHandle, rect: tauri::Rect) {
    if let Some(w) = app.get_webview_window("tray") {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
            return;
        }
        let just_hid = TRAY_HIDDEN_AT
            .lock()
            .unwrap()
            .is_some_and(|t| t.elapsed() < std::time::Duration::from_millis(300));
        if just_hid {
            return;
        }
    }
    let w = match app.get_webview_window("tray") {
        Some(w) => w,
        None => {
            let builder = tauri::WebviewWindowBuilder::new(app, "tray", tauri::WebviewUrl::App("index.html".into()))
                .title("Renviel")
                .inner_size(TRAY_W, TRAY_H)
                .resizable(false)
                .maximizable(false)
                .minimizable(false)
                .decorations(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .shadow(true)
                .focused(true)
                // no Ctrl+R, F5 or Ctrl+P of the web view's own (Windows)
                .browser_accelerator_keys(false)
                .visible(false);
            // macOS: a real menu-bar popover look — transparent webview over
            // the system popover material, rounded like NSPopover
            // (needs the macos-private-api feature, fine outside the App Store)
            // AppKit draws a transparent window's shadow outline around its
            // square frame — that hairline showed as a hard rectangle around
            // the rounded popover. No system shadow; the view draws a rounded
            // hairline itself (TrayUsage)
            #[cfg(target_os = "macos")]
            let builder = builder.shadow(false).transparent(true).effects(
                tauri::window::EffectsBuilder::new()
                    .effect(tauri::window::Effect::Popover)
                    .state(tauri::window::EffectState::Active)
                    .radius(12.0)
                    .build(),
            );
            let built = builder.build();
            let Ok(w) = built else { return };
            let wc = w.clone();
            w.on_window_event(move |e| {
                if let tauri::WindowEvent::Focused(false) = e {
                    *TRAY_HIDDEN_AT.lock().unwrap() = Some(std::time::Instant::now());
                    let _ = wc.hide();
                }
            });
            w
        }
    };
    let scale = w.scale_factor().unwrap_or(1.0);
    let pos = rect.position.to_physical::<f64>(scale);
    let size = rect.size.to_physical::<f64>(scale);
    let (pw, ph) = (TRAY_W * scale, TRAY_H * scale);
    let mut x = pos.x + size.width / 2.0 - pw / 2.0;
    let mut y = if cfg!(target_os = "windows") {
        pos.y - ph - 8.0 * scale
    } else {
        pos.y + size.height + 6.0 * scale
    };
    if let Ok(Some(m)) = app.monitor_from_point(pos.x, pos.y) {
        let (mx, my) = (m.position().x as f64, m.position().y as f64);
        let (mw, mh) = (m.size().width as f64, m.size().height as f64);
        x = x.clamp(mx + 8.0 * scale, (mx + mw - pw - 8.0 * scale).max(mx));
        y = y.clamp(my, (my + mh - ph).max(my));
    }
    let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    let _ = w.show();
    #[cfg(target_os = "macos")]
    round_macos_window(&w, 12.0);
    let _ = w.set_focus();
    // the popover re-reads usage whenever it opens
    let _ = w.emit("tray-opened", ());
}

/// Clip the popover's content view (vibrancy view + webview) to the same
/// radius as the effect, so no square web content pokes out of the corners.
#[cfg(target_os = "macos")]
fn round_macos_window(w: &tauri::WebviewWindow, radius: f64) {
    use objc2::msg_send;
    use objc2::runtime::{AnyObject, Bool};
    use objc2_app_kit::NSWindow;
    let Ok(raw) = w.ns_window() else { return };
    if raw.is_null() {
        return;
    }
    // tray events and show() run on the main thread, as AppKit requires
    let ns: &NSWindow = unsafe { &*(raw as *const NSWindow) };
    if let Some(view) = ns.contentView() {
        view.setWantsLayer(true);
        unsafe {
            let layer: *mut AnyObject = msg_send![&*view, layer];
            if !layer.is_null() {
                let _: () = msg_send![layer, setCornerRadius: radius];
                let _: () = msg_send![layer, setMasksToBounds: Bool::YES];
            }
        }
    }
}

/// One-click install of a provider CLI (see installer.rs); progress and the
/// result go out as `cli-install` events.
#[tauri::command(async)]
fn install_cli(app: AppHandle, provider: Provider) {
    // already installing: that run's events answer this call too
    let Some(res) = installer::install_once(&app, provider) else { return };
    let res = res.map_err(cli_updates::offline_coded);
    let _ = app.emit(
        "cli-install",
        json!({ "provider": provider.as_str(), "done": true, "ok": res.is_ok(), "error": res.err() }),
    );
}

/// whether a turn (or a second opinion, a side run) of an account on
/// `provider` is running. Takes the running map, then the store, never both
/// at once (delete_session holds store → running)
fn provider_running(state: &AppState, provider: Provider) -> bool {
    // a sign-in, listing, plugin command or picture run of that CLI
    if installer::in_use(provider) {
        return true;
    }
    // an account's own CLI open in the terminal panel (Windows can't replace
    // its files; a vendor script may stop it)
    if state
        .terms
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .values_mut()
        .any(|t| t.provider == Some(provider) && t.live_pid().is_some())
    {
        return true;
    }
    // the store first, then the running map (send_message's and
    // delete_session's order): a send that passed its busy check holds the
    // store until its run is in the map, so it is seen here, not missed
    let store = state.store.lock().unwrap_or_else(|e| e.into_inner());
    let running = state.running.lock().unwrap_or_else(|e| e.into_inner());
    let ids: Vec<&String> = running.values().map(|e| &e.profile_id).collect();
    !ids.is_empty() && store.profiles.iter().any(|p| p.provider == provider && ids.contains(&&p.id))
}

/// Settings → Models → CLI updates: every installed CLI's update state
/// (cli_updates.rs). `force` asks the npm registry again.
#[tauri::command(async)]
fn cli_updates(force: bool, state: State<AppState>) -> Vec<cli_updates::CliUpdate> {
    let settings = state.store.lock().unwrap_or_else(|e| e.into_inner()).settings.clone();
    let found: Vec<(Provider, PathBuf, bool)> = Provider::all()
        .iter()
        .filter_map(|p| engine::resolve_binary(*p, &settings).map(|b| { let own = cli_updates::overridden(*p, &settings, &b); (*p, b, own) }))
        .collect();
    // the registry answers in parallel: one slow package mustn't hold the list
    std::thread::scope(|s| {
        let handles: Vec<_> = found
            .iter()
            .map(|(p, b, o)| s.spawn(move || cli_updates::status(*p, Some(b), *o, force)))
            .collect();
        handles.into_iter().filter_map(|h| h.join().ok()).collect()
    })
}

/// Brings one CLI up to date: refused while a turn uses it, "manual" when it
/// isn't Renviel's to update. Progress and the end go out as `cli-install`
/// events with `update: true`. `new_line` = install the vendor's current line
/// over an earlier one (cli_updates.rs `new_line`).
#[tauri::command(async)]
fn update_cli(app: AppHandle, provider: Provider, new_line: Option<bool>, state: State<AppState>) -> Result<(), String> {
    let settings = state.store.lock().unwrap_or_else(|e| e.into_inner()).settings.clone();
    let bin = engine::resolve_binary(provider, &settings);
    let how = cli_updates::method(provider, bin.as_deref(), bin.as_deref().is_some_and(|b| cli_updates::overridden(provider, &settings, b)));
    if how == cli_updates::Method::None {
        return Err("manual".into());
    }
    let how = match new_line {
        Some(true) if cli_updates::new_line(provider, &how, bin.as_deref()) => cli_updates::Method::NewLine,
        // (there already, from a list read earlier: its own update, which says so)
        _ => how,
    };
    if provider_running(&state, provider) {
        return Err("cli-update:running".into());
    }
    // already being installed or updated: that run's events answer this call too
    let before = cli_before(&app, provider);
    let in_use = || provider_running(&app.state::<AppState>(), provider);
    let Some(res) = installer::update_once(&app, provider, &how, false, in_use) else { return Ok(()) };
    // the installer can end well and leave the command on the earlier line
    // (names another CLI's switch holds): that isn't done
    let stayed = || grok_line_now(&app, provider) == Some(false);
    let res = match res {
        Ok(()) if how == cli_updates::Method::NewLine && stayed() => Err("the command still runs the earlier version".to_string()),
        r => r,
    };
    finish_cli_update(&app, provider, before, res, false);
    Ok(())
}

/// the version of `provider`'s CLI as it resolves now (read from files)
fn cli_version_now(app: &AppHandle, provider: Provider) -> Option<String> {
    let settings = app.state::<AppState>().store.lock().unwrap_or_else(|e| e.into_inner()).settings.clone();
    let bin = engine::resolve_binary(provider, &settings)?;
    let real = std::fs::canonicalize(&bin).unwrap_or_else(|_| bin.clone());
    let now = cli_updates::method(provider, Some(&bin), cli_updates::overridden(provider, &settings, &bin));
    cli_updates::installed_of(&now, Some(&real))
}

/// A CLI before an update: its version, and for Grok which line it is
/// (`engine::is_grok_2`: a 1.x or a Windows copy names no version in its files).
struct CliBefore {
    version: Option<String>,
    grok_2: Option<bool>,
}

fn cli_before(app: &AppHandle, provider: Provider) -> CliBefore {
    let version = cli_version_now(app, provider);
    CliBefore { version, grok_2: grok_line_now(app, provider) }
}

fn grok_line_now(app: &AppHandle, provider: Provider) -> Option<bool> {
    if provider != Provider::Grok {
        return None;
    }
    let settings = app.state::<AppState>().store.lock().unwrap_or_else(|e| e.into_inner()).settings.clone();
    engine::is_grok_2(&engine::resolve_binary(provider, &settings)?)
}

/// `before` = the version before the run: the done event names a version only
/// when it changed (a run that found nothing new says "up to date", or, when
/// automatic, nothing)
fn finish_cli_update(app: &AppHandle, provider: Provider, before: CliBefore, res: Result<(), String>, auto: bool) {
    // no network (a Mac just awake): one code the webview words itself, and an
    // automatic run stays quiet and tries again soon
    let res = res.map_err(cli_updates::offline_coded);
    // read again: a Homebrew or vendor update runs from a new version folder
    let version = res.is_ok().then(|| cli_version_now(app, provider)).flatten().filter(|v| Some(v) != before.version.as_ref());
    // a new line of the CLI (the vendor's own updater may move there too): its
    // accounts sign in again, which the window says
    let sign_in = res.is_ok() && before.grok_2 == Some(false) && grok_line_now(app, provider) == Some(true);
    if let Err(e) = &res {
        dbg_log(&app.state::<AppState>().store, &format!("cli update {} failed: {}", provider.as_str(), e.lines().last().unwrap_or("")));
    }
    let _ = app.emit(
        "cli-install",
        json!({
            "provider": provider.as_str(), "done": true, "ok": res.is_ok(), "error": res.err(),
            "update": true, "auto": auto, "version": version, "sign_in": sign_in,
        }),
    );
}

/// Settings → Models → "Update CLIs automatically": two minutes after launch,
/// then every six hours of wall-clock time (checked every five minutes, so a
/// night asleep counts), each CLI that has a newer npm version in Renviel's
/// prefix, or an update command of its own (at most once a day), is updated
/// while no turn uses it. Vendor scripts never run by themselves. A pass
/// waits while the network is down (a Mac just awake: its first five-minute
/// tick came before the Wi-Fi, 2026-12-07), and one whose updates failed for
/// want of a network tries again after `OFFLINE_RETRY_SECS`, its own-command
/// CLIs not counted as tried.
fn start_cli_auto_updates(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(120));
        // when the next pass runs: a missed network moves it to soon
        let after = |offline: bool| {
            let now = std::time::SystemTime::now();
            if offline {
                let back = cli_updates::PASS_EVERY_SECS.saturating_sub(cli_updates::OFFLINE_RETRY_SECS);
                now.checked_sub(std::time::Duration::from_secs(back)).unwrap_or(now)
            } else {
                now
            }
        };
        let mut last = after(!cli_updates::online() || cli_auto_update_pass(&app));
        // wake every few minutes and compare the wall clock (cli_updates::
        // pass_due): a six-hour sleep stood still while the Mac slept
        loop {
            std::thread::sleep(std::time::Duration::from_secs(5 * 60));
            let now = std::time::SystemTime::now();
            // the network not back yet: the next tick looks again
            if cli_updates::pass_due(last, now) && cli_updates::online() {
                last = after(cli_auto_update_pass(&app));
            }
        }
    });
}

/// One automatic pass; true = an update failed for want of a network.
fn cli_auto_update_pass(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let settings = state.store.lock().unwrap_or_else(|e| e.into_inner()).settings.clone();
    if !settings.cli_auto_update {
        return false;
    }
    let mut offline = false;
    for p in Provider::all() {
        let Some(bin) = engine::resolve_binary(*p, &settings) else { continue };
        let how = cli_updates::method(*p, Some(&bin), cli_updates::overridden(*p, &settings, &bin));
        if provider_running(&state, *p) || installer::busy(*p) {
            continue;
        }
        // Renviel's and the vendor's copies only, on a fresh version answer
        // (cli_updates::auto_due); the person's own copies get a notice instead
        let real = std::fs::canonicalize(&bin).unwrap_or_else(|_| bin.clone());
        if !cli_updates::auto_due(*p, &how, Some(&real)) {
            continue;
        }
        let before = cli_before(app, *p);
        let in_use = || provider_running(&app.state::<AppState>(), *p);
        if let Some(res) = installer::update_once(app, *p, &how, true, in_use) {
            let no_network = res.as_ref().err().is_some_and(|e| cli_updates::offline_error(e));
            offline |= no_network;
            // a run that really started counts as this version's try (one that
            // found no network didn't: it tries again with the next pass)
            if matches!(how, cli_updates::Method::Own(..)) && res.as_ref().err().map(String::as_str) != Some("cli-update:running") && !no_network {
                cli_updates::own_ran(*p);
            }
            // (a refusal because a run started meanwhile still ends with a done
            // event, which the webview needs; updateToast keeps it silent)
            finish_cli_update(app, *p, before, res, true);
        }
    }
    offline
}

/// What an endpoint account is called: the endpoint's host.
fn endpoint_host(base_url: &str) -> String {
    endpoint::host_label(base_url)
}

/// What the endpoint form sends. `token` is None when the person is editing
/// an account and left the field empty (the stored one stays).
#[derive(serde::Deserialize)]
struct EndpointForm {
    preset: String,
    base_url: String,
    token: Option<String>,
    model: Option<String>,
    fast_model: Option<String>,
}

/// Put a Claude Code or Codex account on a custom model endpoint (or change
/// its endpoint): URL, token (OS keychain only) and the models it serves.
/// Nothing is sent anywhere here; the token is first used by a turn the
/// person starts. Errors are `endpoint:*` codes the form translates.
#[tauri::command(async)]
fn endpoint_configure(id: String, form: EndpointForm, state: State<AppState>) -> Result<Profile, String> {
    let ep = endpoint::build(&form.preset, &form.base_url, form.model.as_deref(), form.fast_model.as_deref())?;
    let token = form.token.as_deref().map(str::trim).filter(|t| !t.is_empty());
    if let Some(t) = token {
        if !endpoint::valid_token(t) {
            return Err("endpoint:token".into());
        }
    }
    let mut store = state.store.lock().unwrap();
    // the running CLI of this account keeps the environment it started with
    // and the token it was given: a change waits for the turn to end
    if profile_busy(&state.running.lock().unwrap(), &id) {
        return Err("endpoint:busy".into());
    }
    let p = store.profiles.iter_mut().find(|p| p.id == id).ok_or("profile not found")?;
    if !matches!(p.provider, Provider::Claude | Provider::Codex) {
        return Err("endpoint:provider".into());
    }
    endpoint::token_decision(
        p.endpoint.as_ref().map(|e| e.base_url.as_str()),
        &ep.base_url,
        token.is_some(),
        store::provider_key(&id).is_some(),
    )?;
    if let Some(t) = token {
        store::set_provider_key(&id, t)?;
    }
    p.endpoint = Some(ep);
    p.account_hint = account_hint(p);
    p.auth_kind = auth_kind(p);
    let out = p.clone();
    store.save_profiles();
    Ok(out)
}

/// Take an account off its endpoint: the token leaves the keychain and the
/// account is the vendor's own again (signed out until it signs in).
#[tauri::command(async)]
fn endpoint_clear(id: String, state: State<AppState>) -> Result<Profile, String> {
    let mut store = state.store.lock().unwrap();
    if profile_busy(&state.running.lock().unwrap(), &id) {
        return Err("endpoint:busy".into());
    }
    let p = store.profiles.iter_mut().find(|p| p.id == id).ok_or("profile not found")?;
    if p.endpoint.take().is_some() {
        store::clear_provider_key(&id);
    }
    p.account_hint = account_hint(p);
    p.auth_kind = auth_kind(p);
    let out = p.clone();
    store.save_profiles();
    Ok(out)
}

/// What the sign-in / install UI needs to know about a provider's CLI.
#[derive(Serialize)]
struct CliStatus {
    /// resolved binary (also when it can't start)
    path: Option<String>,
    /// installed and able to start
    ready: bool,
    /// the Node.js version the CLI needs / the one it would get, when that
    /// is what blocks it
    node_need: Option<String>,
    node_have: Option<String>,
    /// `install_cli` has an automatic method (else the UI links the guide)
    auto: bool,
}

#[tauri::command(async)]
fn cli_status(provider: Provider, state: State<AppState>) -> CliStatus {
    let settings = state.store.lock().unwrap().settings.clone();
    let bin = engine::resolve_binary(provider, &settings);
    let gap = bin.as_deref().and_then(installer::node_gap);
    CliStatus {
        path: bin.as_ref().map(|b| b.display().to_string()),
        ready: bin.is_some() && gap.is_none(),
        node_need: gap.as_ref().map(|g| g.0.clone()),
        node_have: gap.map(|g| g.1),
        auto: installer::can_install(provider),
    }
}

/// Tray popover → "Open Renviel": bring the main window forward, optionally
/// on a session (the main window reacts to `open-session`).
#[tauri::command]
fn show_main_window(app: AppHandle, session_id: Option<String>, page: Option<String>) {
    if let Some(t) = app.get_webview_window("tray") {
        let _ = t.hide();
    }
    reveal_main_window(&app);
    if let Some(id) = session_id {
        let _ = app.emit("open-session", id);
    }
    // a page of the app to open (the island's Usage button): only the names
    // the main window knows, never whatever a caller sends
    if let Some(page) = page.filter(|p| SHOWABLE_PAGES.contains(&p.as_str())) {
        let _ = app.emit("open-page", page);
    }
}

/// the pages `show_main_window` may open in the main window
const SHOWABLE_PAGES: &[&str] = &["usage"];

/// The macOS menu bar's own items (native_menus.rs): Settings… shows the main
/// window on Settings, a Help item opens its page in the browser.
#[cfg(target_os = "macos")]
fn on_app_menu(app: &AppHandle, id: &str) {
    if id == native_menus::SETTINGS_ID {
        reveal_main_window(app);
        let _ = app.emit("open-page", "settings");
    } else if let Some(url) = native_menus::help_url(id, &app.package_info().version.to_string()) {
        let _ = open_in_browser(&url);
    }
}

/// The main WINDOW, whatever webviews it holds. Never `get_webview_window`:
/// that only answers while every webview in the window shares its label, and
/// the in-app browser adds a `browser-<n>` child webview (browser.rs) — with
/// a page open it returned None, and the window could no longer be shown.
fn main_window(app: &AppHandle) -> Option<tauri::Window> {
    app.get_window("main")
}

/// the app, for the few places without one that must tell the window
static MAIN_APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

/// A file was set aside while running (`store::set_aside`): the main window
/// asks `moved_aside` again and says so.
pub(crate) fn tell_moved_aside() {
    if let Some(w) = MAIN_APP.get().and_then(main_window) {
        let _ = w.emit("moved-aside", ());
    }
}

/// What the main window keeps telling changed (`store::app_notices`): saves that
/// fail or work again, a turn without git. The window asks what there is.
pub(crate) fn tell_app_notices() {
    if let Some(w) = MAIN_APP.get().and_then(main_window) {
        let _ = w.emit("app-notices", ());
    }
}

/// Every "show Renviel" path (tray menu, popover, hotkey, Dock click, a
/// second launch) ends here. The main window is never destroyed — closing
/// it only hides it (`hide_main_window`) — so it is always there to show.
fn reveal_main_window(app: &AppHandle) {
    // any reveal counts as the first one: `main_ready` never shows it again
    // (the person may have closed it by then)
    MAIN_SHOWN.store(true, std::sync::atomic::Ordering::SeqCst);
    if let Some(w) = main_window(app) {
        let _ = w.unminimize();
        let _ = w.show();
        #[cfg(target_os = "windows")]
        hidden_maximize::restore_normal(&w);
        let _ = w.set_focus();
    }
}

/// Windows: tao maximizes a hidden window only when it is shown
/// (window_state.rs: "Skip this if the window is hidden"), so the page laid
/// out at 1280×840 and reflowed in front of the person as the window grew.
/// `prepare` gives the hidden window the maximized frame (the work area plus
/// the resize border that hangs off it, as Windows places a maximized
/// window), so the show changes nothing; `restore_normal` puts the
/// 1280×840 restore size back once it is shown maximized. macOS needs
/// neither: tao zooms the hidden window as it is created.
#[cfg(target_os = "windows")]
mod hidden_maximize {
    use std::sync::Mutex;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowPlacement, SetWindowPlacement, SetWindowPos, SM_CXPADDEDBORDER, SM_CXSIZEFRAME, SM_CYSIZEFRAME, SWP_NOACTIVATE, SWP_NOZORDER,
        SW_SHOWMAXIMIZED, WINDOWPLACEMENT,
    };

    /// the placement before `prepare` moved it (its restore rectangle)
    static NORMAL: Mutex<Option<WINDOWPLACEMENT>> = Mutex::new(None);

    fn hwnd(w: &tauri::Window) -> Option<HWND> {
        w.hwnd().ok().map(|h| h.0 as HWND)
    }

    pub fn prepare(w: &tauri::Window) {
        if w.is_visible().unwrap_or(true) {
            return;
        }
        let (Some(h), Ok(Some(m))) = (hwnd(w), w.current_monitor()) else {
            return;
        };
        let wa = *m.work_area();
        unsafe {
            let mut pl: WINDOWPLACEMENT = std::mem::zeroed();
            pl.length = std::mem::size_of::<WINDOWPLACEMENT>() as u32;
            if GetWindowPlacement(h, &mut pl) == 0 {
                return;
            }
            let dpi = GetDpiForWindow(h);
            let pad = GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
            let bx = GetSystemMetricsForDpi(SM_CXSIZEFRAME, dpi) + pad;
            let by = GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi) + pad;
            let (x, y) = (wa.position.x - bx, wa.position.y - by);
            let (cx, cy) = (wa.size.width as i32 + 2 * bx, wa.size.height as i32 + 2 * by);
            if SetWindowPos(h, std::ptr::null_mut(), x, y, cx, cy, SWP_NOACTIVATE | SWP_NOZORDER) != 0 {
                *NORMAL.lock().unwrap() = Some(pl);
            }
        }
    }

    pub fn restore_normal(w: &tauri::Window) {
        let Some(mut pl) = NORMAL.lock().unwrap().take() else {
            return;
        };
        let Some(h) = hwnd(w) else {
            return;
        };
        if !w.is_maximized().unwrap_or(false) {
            return;
        }
        // shown maximized already: this only sets what "restore" goes back to
        pl.showCmd = SW_SHOWMAXIMIZED as u32;
        unsafe {
            SetWindowPlacement(h, &pl);
        }
    }
}

/// The main window starts hidden (tauri.conf.json `visible: false`): shown
/// at once it drew the webview's own white (WebView2, a light Mac) or grey,
/// then the bare page, then the app in one frame, and on macOS it opened at
/// 1280×840 and zoomed to full size in front of the person. Hidden, it is
/// maximized before anyone sees it and comes up once App has painted its
/// first full frame (`main_ready`), or after `MAIN_SHOW_FALLBACK` if that
/// never comes (a broken chunk must not leave an app with no window).
static MAIN_SHOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
const MAIN_SHOW_FALLBACK: std::time::Duration = std::time::Duration::from_millis(3000);

fn first_show_main(app: &AppHandle) {
    if MAIN_SHOWN.load(std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    reveal_main_window(app);
}

/// App's first full frame is in (settings, accounts and sessions read, zoom
/// and the traffic-light geometry applied): show the main window. Only the
/// main window may ask, and only the first time.
#[tauri::command]
fn main_ready(window: tauri::Window) {
    if window.label() != "main" {
        return;
    }
    first_show_main(window.app_handle());
}

/// The colour the main window and its webview show wherever the page hasn't
/// painted (a frame while it is shown or resized): the app's ground for the
/// saved theme, never the webview's default white. "system" follows the OS.
pub(crate) fn theme_is_dark(app: &AppHandle, theme: &str) -> bool {
    match theme {
        "light" => false,
        "system" => main_window(app)
            .and_then(|w| w.theme().ok())
            .map(|t| t == tauri::Theme::Dark)
            .unwrap_or(true),
        _ => true,
    }
}

/// The saved theme (index.html's default too: dark)
pub(crate) fn saved_theme(app: &AppHandle) -> String {
    app.state::<AppState>().store.lock().unwrap().settings.theme.clone()
}

fn ground_color(app: &AppHandle, theme: &str) -> tauri::window::Color {
    // styles.css --ground: dark rgb(12 12 12), light rgb(248 248 248)
    if theme_is_dark(app, theme) {
        tauri::window::Color(12, 12, 12, 255)
    } else {
        tauri::window::Color(248, 248, 248, 255)
    }
}

/// The main window's ground and every session / visual window's page colour
/// (session_window::repaint) for `theme`: a new theme, or the OS's under "system".
fn paint_grounds(app: &AppHandle, theme: &str) {
    paint_main_ground(app, theme);
    session_window::repaint(app, theme);
}

/// Windows draws the title bar itself, in the system's theme unless told: a
/// dark Renviel on a light Windows sat under a white bar. The window attribute,
/// not tauri's `set_theme`: that one also changes what the pages in the in-app
/// browser take for the system's theme.
#[cfg(target_os = "windows")]
pub(crate) fn title_bar_theme(h: windows_sys::Win32::Foundation::HWND, dark: bool) {
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE};
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER};
    let on: i32 = dark.into();
    // SAFETY: a window of ours; the attribute is one BOOL, read during the call
    unsafe {
        DwmSetWindowAttribute(h, DWMWA_USE_IMMERSIVE_DARK_MODE as u32, (&raw const on).cast(), 4);
        // Windows 10 redraws the frame only when it is told it changed
        SetWindowPos(h, std::ptr::null_mut(), 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
    }
}

fn paint_main_ground(app: &AppHandle, theme: &str) {
    let c = ground_color(app, theme);
    if let Some(w) = main_window(app) {
        let _ = w.set_background_color(Some(c));
        #[cfg(target_os = "windows")]
        if let Ok(h) = w.hwnd() {
            title_bar_theme(h.0 as _, theme_is_dark(app, theme));
        }
    }
    // the webview too: WebView2's default background, WKWebView's drawsBackground
    if let Some(v) = app.get_webview("main") {
        let _ = v.set_background_color(Some(c));
    }
}

/// Close button / ⌘W / Alt+F4 on the main window. Destroying it stranded
/// the app once the (hidden, never destroyed) tray popover existed: Tauri
/// only exits when the LAST window closes, and nothing could recreate
/// "main". Hiding keeps turns running in the background, like the tray
/// suggests; quitting is explicit (tray Quit, ⌘Q).
fn hide_main_window(w: &tauri::Window) {
    // macOS: hiding a fullscreen window leaves its black Space behind —
    // leave fullscreen first and hide once the animation has run
    #[cfg(target_os = "macos")]
    if w.is_fullscreen().unwrap_or(false) {
        let _ = w.set_fullscreen(false);
        let w = w.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(800));
            let _ = w.hide();
        });
        return;
    }
    let _ = w.hide();
}

/// "command: npm test" / "Edit: src/a.ts" → one short line for the tray
/// The persisted row of the tool call `id` this turn (`ChatMsg.tool`).
fn tool_row<'a>(rows: &'a mut [ChatMsg], id: &str) -> Option<&'a mut ChatMsg> {
    rows.iter_mut().rev().find(|m| m.role == "tool" && m.tool.as_ref().is_some_and(|t| t.id == id))
}

/// Most notice rows (`system/info`) one turn keeps.
const INFO_ROWS_MAX: usize = 40;

/// A CLI notice as a `system/info` row among the turn's steps — never the
/// same text twice, and a turn can't flood its transcript. `detail`: the
/// `{code, …}` of a line Renviel words itself, which the chat says in its
/// language (lib/notice.ts). False = dropped.
fn push_info_row(rows: &mut Vec<ChatMsg>, message: &str, detail: Option<&str>) -> bool {
    let text = message.trim();
    if text.is_empty() {
        return false;
    }
    let is_info = |m: &ChatMsg| m.role == "system" && m.kind == "info";
    if rows.iter().filter(|m| is_info(m)).count() >= INFO_ROWS_MAX || rows.iter().any(|m| is_info(m) && m.text == text) {
        return false;
    }
    let mut m = ChatMsg::new("system", "info", text);
    m.detail = detail.map(String::from);
    rows.push(m);
    true
}

/// The row of a finished turn (those from `first_new` on) that carries its
/// summary: the last reply or error. A folder-trust note and a quiet notice
/// aren't the turn's reply — without anything else a bare `system/turn` row
/// carries it.
fn turn_holder(msgs: &[ChatMsg], first_new: usize) -> Option<usize> {
    (first_new..msgs.len()).rev().find(|&i| {
        matches!(msgs[i].role.as_str(), "agent" | "system") && !matches!(msgs[i].kind.as_str(), "foldertrust" | "info")
    })
}

/// Refused tool calls a turn tells about one by one; the rest are not repeated.
const MAX_DENIED_NOTICES: usize = 5;
/// … and the calls the note at the turn's end names (the rest are counted)
const MAX_DENIED_LISTED: usize = 12;

/// A `system/info` row among the turn's steps: `text` is the English line (what
/// search finds), `detail` the JSON `{code, …}` the chat words in its language.
fn push_notice(rows: &mut Vec<ChatMsg>, message: &str, detail: Option<&str>) {
    if rows.last().is_some_and(|m| m.role == "system" && m.kind == "info" && m.text == message) {
        return;
    }
    let mut m = ChatMsg::new("system", "info", message);
    m.detail = detail.map(String::from);
    rows.push(m);
}

/// The note for the calls a turn's result says were not allowed, without the
/// ones already told (`told`, by call id). None: nothing new.
fn denied_calls_notice(calls: &[crate::model::DeniedCall], unchecked: bool, told: &std::collections::HashSet<String>) -> Option<(String, String)> {
    let new: Vec<&str> = calls.iter().filter(|c| c.id.as_ref().is_none_or(|id| !told.contains(id))).map(|c| c.what.as_str()).collect();
    if new.is_empty() {
        return None;
    }
    let shown = &new[..new.len().min(MAX_DENIED_LISTED)];
    let lead = if unchecked { "Auto couldn't check some actions, so they didn't run" } else { "Not allowed, so not run" };
    let more = if new.len() > shown.len() { " · …" } else { "" };
    let message = format!("{lead} ({}): {}{more}", new.len(), shown.join(" · "));
    let code = if unchecked { "auto_unchecked" } else { "denied_calls" };
    Some((message, serde_json::json!({"code": code, "n": new.len(), "calls": shown}).to_string()))
}

/// The note for a tool call the permission mode refused: `tool` is the CLI's
/// tool name, `what` the call's own line (a command, a path; may be empty) and
/// `reason` the CLI's words ("This command requires approval").
fn denied_notice(tool: &str, what: &str, reason: &str) -> (String, String) {
    let tool = engine::one_line(tool, 40);
    // (what Claude is told in a run nobody watches: words for the model)
    let reason = if reason.starts_with("Permission for this tool use was denied") { "it needs a yes, and nobody was there" } else { reason };
    let reason = engine::one_line(reason, 120);
    let mut message = format!("{tool} was not run");
    if !what.is_empty() {
        message.push_str(&format!(": {what}"));
    }
    if !reason.is_empty() {
        message.push_str(&format!(" ({reason})"));
    }
    let detail = serde_json::json!({"code": "denied", "tool": tool, "what": what, "reason": reason}).to_string();
    (message, detail)
}

fn step_line(name: &str, detail: &str) -> String {
    let first = detail.lines().next().unwrap_or("").trim();
    let line = match name {
        "command" | "Bash" | "bash" | "shell" | "run_shell_command" => format!("$ {first}"),
        _ if first.is_empty() => name.to_string(),
        "waiting" => format!("Waiting {first}"),
        _ => format!("{name} · {first}"),
    };
    if line.chars().count() > 90 {
        line.chars().take(89).collect::<String>() + "…"
    } else {
        line
    }
}

#[derive(Serialize)]
struct RunningTurn {
    session_id: String,
    title: String,
    workdir: String,
    provider: Provider,
    label: String,
    started: i64,
    step: Option<String>,
    /// tokens so far (see RunEntry::tokens); 0/0 = nothing counted yet
    tokens_in: u64,
    tokens_out: u64,
    tokens_estimated: bool,
    /// the check running after the turn (check.rs)
    check: Option<RunningCheck>,
}

#[derive(Serialize)]
struct RunningCheck {
    command: String,
    /// epoch seconds
    started: i64,
}

/// Turns in flight right now (second opinions excluded) — the tray's
/// "running now" list.
// async, like the other commands that wait on the store lock or read and
// write files: a sync command runs on the main thread,
// and the window froze while it waited
#[tauri::command(async)]
fn running_turns(state: State<AppState>) -> Vec<RunningTurn> {
    #[allow(clippy::type_complexity)]
    let runs: Vec<(String, i64, Option<String>, Option<(u64, u64, bool)>, Option<(String, i64)>)> = state
        .running
        .lock()
        .unwrap()
        .iter()
        .filter(|(k, e)| e.is_turn(k))
        .map(|(k, e)| (k.clone(), e.started, e.step.clone(), e.tokens, e.check.clone()))
        .collect();
    let store = state.store.lock().unwrap();
    let mut out: Vec<RunningTurn> = runs
        .into_iter()
        .filter_map(|(id, started, step, tokens, check)| {
            let s = store.sessions.get(&id)?;
            let p = store.profiles.iter().find(|p| p.id == s.profile_id)?;
            Some(RunningTurn {
                session_id: id,
                title: s.title.clone(),
                workdir: s
                    .workdir
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                provider: p.provider,
                label: p.label.clone(),
                started,
                step,
                tokens_in: tokens.map_or(0, |t| t.0),
                tokens_out: tokens.map_or(0, |t| t.1),
                tokens_estimated: tokens.is_some_and(|t| t.2),
                check: check.map(|(command, started)| RunningCheck { command, started }),
            })
        })
        .collect();
    out.sort_by_key(|t| t.started);
    out
}

/// What a window that (re)started needs to know about the turns in flight:
/// which sessions run (second opinions aren't turns of the session, as in
/// `running_turns`), oldest first, and the approval cards each one waits on.
fn resync_payload(running: &HashMap<String, RunEntry>, cards: impl Fn(&str) -> Vec<StreamEvent>) -> serde_json::Value {
    let mut turns: Vec<(i64, &String)> =
        running.iter().filter(|(k, e)| e.is_turn(k)).map(|(k, e)| (e.started, k)).collect();
    turns.sort();
    serde_json::json!({
        "turns": turns
            .into_iter()
            .map(|(_, sid)| serde_json::json!({ "session_id": sid, "approvals": cards(sid) }))
            .collect::<Vec<_>>()
    })
}

/// The pictures Renviel's own tool made, on the row of the call that asked for
/// them, for every agent: only some of the CLIs' streams carry a tool's
/// pictures, so the ones its text names are read from this session's folder.
/// What the CLI hands back beside that is left out: Claude Code turns a large
/// picture into a smaller JPEG, which showed as a second one (2026-12-25).
fn with_made_pictures(session_id: &str, evs: Vec<StreamEvent>) -> Vec<StreamEvent> {
    let owner = session_id.split("::").next().unwrap_or(session_id);
    let ours = |ev: &StreamEvent| match ev {
        StreamEvent::ToolEnd { id, ok: true, output: Some(text), .. } => {
            let found: Vec<_> = image_gen::named_in(owner, text).into_iter().filter(|p| p.is_file()).collect();
            (!found.is_empty()).then(|| (id.clone(), found))
        }
        _ => None,
    };
    let made: HashMap<_, _> = evs.iter().filter_map(ours).collect();
    if made.is_empty() {
        return evs;
    }
    let mut out = Vec::with_capacity(evs.len());
    for ev in evs {
        if matches!(&ev, StreamEvent::RawImage { tool_id: Some(id), .. } if made.contains_key(id)) {
            continue;
        }
        if let StreamEvent::ToolEnd { id, .. } = &ev {
            for path in made.get(id).into_iter().flatten() {
                out.push(StreamEvent::RawImage {
                    tool_id: Some(id.clone()),
                    source: model::ImageSource::File { path: path.to_string_lossy().into_owned() },
                    alt: String::new(),
                });
            }
        }
        out.push(ev);
    }
    out
}

/// Every card this session's turn waits on, whichever CLI asked: the restarted
/// main window (`resync_turns`) and a session's own window (`turn_snapshot`)
/// show the same ones.
pub(crate) fn waiting_cards(session_id: &str) -> Vec<StreamEvent> {
    let mut cards = codex_rpc::pending_cards(session_id);
    cards.extend(claude_approvals::pending_cards(session_id));
    cards.extend(antigravity::pending_cards(session_id));
    cards.extend(image_gen::pending_cards(session_id));
    cards
}

/// A window that (re)starts mid-turn — a reload, a webview that crashed —
/// knows nothing of the turns in flight: no running state, no approval
/// cards, and a supervised turn waits for an answer nobody can give. This
/// tells it in one `turns-resync` event. The event goes out under the
/// running lock, which `RunGuard::drop` takes before a turn's `done` is
/// emitted, so the `done` of a turn listed here always arrives AFTER this
/// event and the window can't be left believing a finished turn still runs.
/// (Only the running lock: delete_session takes store → running.)
#[tauri::command]
fn resync_turns(app: AppHandle, state: State<AppState>) {
    let running = state.running.lock().unwrap();
    let payload = resync_payload(&running, waiting_cards);
    let _ = app.emit("turns-resync", payload);
}

/// Tray popover → "Quit": same as the tray menu's Quit.
#[tauri::command]
fn quit_app(app: AppHandle) {
    kill_all_children(&app);
    app.exit(0);
}

/// Every way out — tray Quit, ⌘Q (AppKit terminate → `RunEvent::Exit`),
/// relaunch after an update, the Windows updater's own `exit(0)` — ends the
/// process without running destructors, so `kill_on_drop` never fires, and
/// CLIs / terminal shells / headless sign-ins sit in their own process group,
/// so nothing signals them either. Stop them explicitly; overlapping exit
/// paths are harmless (a run already signalled gets SIGKILL, shells and
/// sign-ins are drained, the wait shares one deadline).
fn kill_all_children(app: &AppHandle) {
    use std::time::Instant;
    // pictures being made for a turn (image_gen.rs)
    image_gen::stop_all();
    let state = app.state::<AppState>();
    let deadline = exit_deadline(Instant::now());
    // runs inside the exit path: a lock poisoned by a panicked turn thread
    // must not turn quitting into an abort that skips the cleanup
    let orders: Vec<StopOrder> = {
        let mut running = state.running.lock().unwrap_or_else(|e| e.into_inner());
        let keys: Vec<String> = running.keys().cloned().collect();
        keys.iter().filter_map(|key| request_stop(&mut running, key)).collect()
    };
    for o in &orders {
        if o.hard {
            kill_tree_hard(o.pid);
        } else {
            kill_tree(o.pid);
        }
    }
    // a sign-in waiting on its browser callback would hold its port with no
    // window left to finish it (its thread sees the attempt gone and stops)
    let logins: Vec<u32> = headless_logins(|m| m.drain().map(|(_, (_, pid))| pid).collect());
    for &pid in &logins {
        kill_tree(pid);
    }
    dev_servers::stop_all();
    let terms: Vec<TermHandle> = state
        .terms
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .drain()
        .map(|(_, h)| h)
        .collect();
    for mut h in terms {
        h.stop();
    }
    // no follow-up thread outlives the app (see send_stops): give the
    // SIGTERM a moment here — CLIs save their session on it — then kill
    // what ignored it, or it would outlive Renviel. taskkill /F (Windows)
    // is final already.
    #[cfg(not(target_os = "windows"))]
    {
        let grace_end = (Instant::now() + QUIT_GRACE).min(deadline);
        let mut left: Vec<u32> = orders.iter().filter(|o| !o.hard).map(|o| o.pid).chain(logins).collect();
        while !left.is_empty() && Instant::now() < grace_end {
            std::thread::sleep(std::time::Duration::from_millis(50));
            left.retain(|&pgid| signal_group(pgid, "-0"));
        }
        for pgid in left {
            kill_tree_hard(pgid);
        }
    }
    // the process ends as soon as this returns: a stopped turn's runner must
    // first save what the turn did — its transcript, the CLI's session id, the
    // checkpoint taken before it — or all of it was lost (bounded: EXIT_WAIT)
    wait_for_runners(&state.running, deadline);
    // and what was saved must be on disk: saves are written by a thread of
    // their own (store::writer); a few seconds past the deadline at most
    store::writer::WRITER.flush(deadline.max(Instant::now()) + std::time::Duration::from_secs(3));
}

/// Waits until `running` holds nothing but quiet claims (an undo holding a
/// session) or `deadline` passes; true when every run had ended.
fn wait_for_runners(running: &Mutex<HashMap<String, RunEntry>>, deadline: std::time::Instant) -> bool {
    loop {
        if !running.lock().unwrap_or_else(|e| e.into_inner()).values().any(|e| !e.quiet) {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
}

/// Release builds abort on a panic (Cargo.toml `panic = "abort"`): no
/// `RunEvent::Exit`, so `kill_all_children` never ran and every CLI —
/// each in its own process group — kept editing the person's folder with no
/// window and no Stop. The hook stops them first, then lets the abort go on.
/// Debug builds unwind (a panicking thread doesn't end the app), so it is
/// installed only where a panic is the end.
fn install_panic_stop(app: &AppHandle) {
    static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
    static FIRED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if !cfg!(panic = "abort") || APP.set(app.clone()).is_err() {
        return;
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        previous(info);
        if !FIRED.swap(true, std::sync::atomic::Ordering::SeqCst) {
            if let Some(app) = APP.get() {
                stop_children_now(app);
            }
        }
    }));
}

/// `kill_all_children` for a dying process: the panicking thread may hold
/// any lock (an abort never releases it), so locks are only tried, and the
/// grace is short.
fn stop_children_now(app: &AppHandle) {
    let state = app.state::<AppState>();
    stop_children_in(&state.running, &state.terms, &HEADLESS_LOGINS);
    // saves still queued (store::writer): a moment, never a hang
    store::writer::WRITER.flush(std::time::Instant::now() + std::time::Duration::from_secs(1));
}

/// `stop_children_now` over the maps themselves (testable without an app):
/// a held lock is skipped, never waited on.
fn stop_children_in(running: &Mutex<HashMap<String, RunEntry>>, terms: &Mutex<HashMap<String, TermHandle>>, logins: &LoginMap) {
    use std::sync::TryLockError;
    fn take<T, R>(m: &std::sync::Mutex<T>, f: impl FnOnce(&mut T) -> R) -> Option<R> {
        match m.try_lock() {
            Ok(mut g) => Some(f(&mut g)),
            Err(TryLockError::Poisoned(p)) => Some(f(&mut p.into_inner())),
            Err(TryLockError::WouldBlock) => None,
        }
    }
    let mut pids: Vec<u32> = take(running, |r| r.values().filter_map(|e| e.pid).collect()).unwrap_or_default();
    // sign-ins waiting on their browser callback, in their own groups too
    pids.extend(take(logins, |m| m.as_mut().map(|m| m.drain().map(|(_, (_, pid))| pid).collect::<Vec<_>>())).flatten().unwrap_or_default());
    for &pid in &pids {
        kill_tree(pid);
    }
    let terms: Vec<TermHandle> = take(terms, |t| t.drain().map(|(_, h)| h).collect()).unwrap_or_default();
    for mut h in terms {
        h.stop();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(800);
        let mut left = pids;
        while !left.is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(50));
            left.retain(|&pgid| signal_group(pgid, "-0"));
        }
        for pgid in left {
            kill_tree_hard(pgid);
        }
    }
}

/// Claims a session in the running map for work that isn't a turn (undo):
/// refused while one runs, and `send_message` refuses while this is held.
/// Store → running, the usual lock order.
pub(crate) fn claim_session(state: &AppState, session_id: &str) -> Result<RunGuard, String> {
    claim_in(&state.store, &state.running, session_id)
}

/// `claim_session` over the two maps (rewind.rs and its tests).
fn claim_in(store: &SharedStore, running_map: &RunningMap, session_id: &str) -> Result<RunGuard, String> {
    let store = store.lock().unwrap();
    let profile = store.sessions.get(session_id).ok_or("session not found")?.profile_id.clone();
    let mut running = running_map.lock().unwrap();
    if running.contains_key(session_id) {
        return Err("wait for the running turn to finish".into());
    }
    running.insert(session_id.to_string(), RunEntry { quiet: true, ..RunEntry::start(&profile) });
    Ok(RunGuard { running: running_map.clone(), session_id: session_id.to_string() })
}

/// One shell word: single quotes, a `'` inside as `'\''` — nothing in it
/// is expanded (`$`, backticks, `"`, spaces).
#[cfg_attr(target_os = "windows", allow(dead_code))]
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

#[cfg_attr(target_os = "windows", allow(dead_code))]
struct LoginScript<'a> {
    path: String,
    envs: &'a [&'a str],
    home: &'a std::path::Path,
    profile_env: Vec<(&'static str, String)>,
    unset: &'a [&'a str],
    hint: &'a str,
    bin: &'a std::path::Path,
    /// `Provider::login_args` (`{home}` = the profile's home)
    login_args: &'a str,
}

/// The macOS `.command` a terminal sign-in runs. Every value from outside
/// (the home folder — a user name like `O'Connor` —, the CLI path, env
/// values, the hint) is one quoted word: in double quotes a `"` ended the
/// string and `$` / backticks were expanded, and a `'` in the echo broke
/// the whole script, so the sign-in never started.
#[cfg_attr(target_os = "windows", allow(dead_code))]
fn login_command_script(o: &LoginScript) -> String {
    let home = o.home.display().to_string();
    let mut out = String::from("#!/bin/bash\n");
    out.push_str(&format!("export PATH={}\n", sh_quote(&o.path)));
    for e in o.envs {
        out.push_str(&format!("export {e}={}\n", sh_quote(&home)));
    }
    for (k, v) in &o.profile_env {
        out.push_str(&format!("export {k}={}\n", sh_quote(v)));
    }
    for v in o.unset {
        out.push_str(&format!("unset {v}\n"));
    }
    out.push_str(&format!("echo {}\n", sh_quote(&format!("==> {} env: {home}", o.envs.join("/")))));
    let args = o.login_args.replace("{home}", &sh_quote(&home));
    out.push_str(&format!("echo {}; {} {args}\n", sh_quote(o.hint), sh_quote(&o.bin.display().to_string())));
    out.push_str("echo '==> Done. You can close this window.'\n");
    out
}

/// Model catalog as the account sees it (catalog.rs): codex → `codex debug
/// models`, claude → its `list_models` control request, opencode → `opencode
/// models`, pi → `--list-models`, grok → `grok models`, all run as the
/// profile (a failed read answers with the last list that CLI printed);
/// The skills and slash commands a Claude account's CLI offered the last time it
/// ran (claude_commands.rs): what the composer's `/` menu lists under "Claude
/// skills and commands". Empty until a turn of the account has run, and for any
/// other provider. Nothing here runs anything — the person picks one and sends.
#[tauri::command(async)]
fn claude_commands(profile_id: String, state: State<AppState>) -> Vec<claude_commands::ClaudeCommand> {
    let is_claude = state
        .store
        .lock()
        .unwrap()
        .profiles
        .iter()
        .any(|p| p.id == profile_id && p.provider == Provider::Claude);
    if is_claude {
        claude_commands::list(&profile_id)
    } else {
        Vec::new()
    }
}

/// qwen → the ids the profile's own config resolves; everyone else →
/// static list.
#[tauri::command(async)]
fn list_models(provider: Provider, profile_id: Option<String>, state: State<AppState>) -> Result<Vec<ModelInfo>, String> {
    // clone settings — the CLI calls below take seconds and must not hold
    // the store lock that every other command needs
    let (settings, profile) = {
        let store = state.store.lock().unwrap();
        // the account's own list: the given profile, else the first
        // signed-in one of this provider (Settings → Models has no session)
        let profile = profile_id
            .and_then(|id| store.profile(&id))
            .filter(|p| p.provider == provider)
            .or_else(|| {
                // Settings → Models has no session: the first signed-in account,
                // one on the vendor's own service before one on an endpoint
                let signed_in = |p: &&Profile| p.provider == provider && p.account_hint.is_some();
                store
                    .profiles
                    .iter()
                    .find(|p| signed_in(p) && p.endpoint.is_none())
                    .or_else(|| store.profiles.iter().find(|p| signed_in(p)))
                    .cloned()
            });
        (store.settings.clone(), profile)
    };
    // an account on an endpoint: the models the endpoint was set up with —
    // the CLI's own list is the vendor's, which the endpoint doesn't serve
    if let Some(ep) = profile.as_ref().and_then(|p| p.endpoint.as_ref()) {
        let mut seen = std::collections::HashSet::new();
        return Ok([ep.model.as_deref(), ep.fast_model.as_deref()]
            .into_iter()
            .flatten()
            .filter(|m| seen.insert(m.to_string()))
            .map(|m| ModelInfo {
                slug: m.to_string(),
                display_name: m.to_string(),
                description: endpoint_host(&ep.base_url),
                efforts: vec![],
                default_effort: None,
                context_window: None,
                max_context_window: None,
                cli_default: false,
                persistent: false,
            })
            .collect());
    }
    let models = catalog::list(provider, profile.as_ref(), &settings);
    // turns check a default effort against the model's own levels
    match &profile {
        Some(p) => engine::remember_account_efforts(provider, &p.id, &models),
        None => engine::remember_model_efforts(provider, &models),
    }
    Ok(models)
}

/// The list the account's CLI gave last (`catalog::last`): what the pickers
/// show, and name the model in use from, until `list_models` answers.
#[tauri::command(async)]
fn last_models(profile_id: String, state: State<AppState>) -> Vec<ModelInfo> {
    let (settings, profile) = {
        let store = state.store.lock().unwrap();
        (store.settings.clone(), store.profile(&profile_id))
    };
    match profile {
        // an endpoint's models are its own, and `list_models` has them at once
        Some(p) if p.endpoint.is_none() => catalog::last(&p, &settings),
        _ => vec![],
    }
}

/// The model the session's CLI setup names when Renviel sends none: the
/// account's and the session folder's own settings (`catalog::configured_model`
/// with the folder, what a turn reads). The pickers name it before the
/// listing's mark, so a project's `.claude/settings.json` or
/// `.codex/config.toml` model is what they show. `{model: null}` = something
/// picks that can't be named; None = the setup names nothing.
#[derive(serde::Serialize)]
struct ConfiguredModel {
    model: Option<String>,
}

#[tauri::command(async)]
fn session_configured_model(session_id: String, state: State<AppState>) -> Option<ConfiguredModel> {
    let (profile, settings, workdir) = {
        let st = state.store.lock().unwrap();
        let s = st.sessions.get(&session_id)?;
        (st.profile(&s.profile_id)?, st.settings.clone(), PathBuf::from(&s.workdir))
    };
    if profile.endpoint.is_some() {
        return None;
    }
    Some(match catalog::configured_model(&profile, &settings, Some(&workdir))? {
        catalog::Configured::Named(id) => ConfiguredModel { model: Some(id) },
        catalog::Configured::Unknown => ConfiguredModel { model: None },
    })
}

// ---------- turn runner ----------

/// Billing guard: API-key credentials bill per token — refuse a run unless
/// the user explicitly opted in via Settings. Every path that runs a
/// profile's CLI with its stored credentials goes through here (turns AND
/// second opinions — a read-only run bills the same).
/// qwen: an API key is the only sign-in now (typed into Renviel's own form,
/// which says it may bill) — not an accident.
fn api_billing_guard(settings: &Settings, profile: &Profile) -> Result<(), String> {
    billing_guard(settings, profile, endpoint_token_present(profile))
}

/// An account on a custom endpoint still has its token in the system
/// keychain (true for any other account: nothing to read). Read it OUTSIDE
/// the store lock: a locked keychain asks the person, and every window's
/// command waited on the lock until they answered.
fn endpoint_token_present(profile: &Profile) -> bool {
    profile.endpoint.is_none() || store::provider_key(&profile.id).is_some()
}

/// What the keychain said, read before the store lock, about the profile
/// found under it. One that changed in between (the session switched
/// accounts meanwhile) can't be read under the lock: refused, to try again.
fn token_read_for(profile: &Profile, before: &Option<(String, bool)>) -> Result<bool, String> {
    match before {
        Some((id, present)) if *id == profile.id => Ok(*present),
        _ if profile.endpoint.is_none() => Ok(true),
        _ => Err("this session's account changed while the run was starting: try again".into()),
    }
}

/// `api_billing_guard` with the keychain already read (`endpoint_token_present`).
fn billing_guard(settings: &Settings, profile: &Profile, token_present: bool) -> Result<(), String> {
    // an endpoint account: the token is its only sign-in and was typed into
    // Renviel's own form, which says it bills — but a token that can't be read
    // back from the keychain would send the turn out unsigned
    if profile.endpoint.is_some() {
        if !token_present {
            return Err(format!(
                "The token of \"{}\" is missing from the system keychain. Open Settings → Provider accounts \
                 and enter it again.",
                profile.label
            ));
        }
        return Ok(());
    }
    if !settings.allow_api_billing
        && auth_kind(profile).as_deref() == Some("apikey")
    {
        return Err(format!(
            "{} is signed in with an API key — messages would bill per token. \
             Enable 'Allow API-key billing' in Settings or sign in with your subscription.",
            profile.label
        ));
    }
    Ok(())
}

/// The one-turn permission override a send may carry, never stored:
/// "read-only", the provider's read-only mode (`Provider::read_only_perm`)
/// for this turn ("Suggest notes from this session": the agent only reads
/// and proposes memory notes, which then wait for the person even with
/// auto-accept on, renviel_tools.rs `memory_propose`). It only lowers, so any
/// send may carry it, an automation's too; an account already in a read-only
/// mode keeps its own, and a provider without one refuses it. Nothing a send
/// carries raises a permission.
///
/// The usage of the other guards stays as is.
///
/// `lowered` = the session only reads (`Session::only_reads`): its turns are
/// read-only without being asked to.
fn resolve_perm_override(
    profile: &Profile,
    requested: Option<&str>,
    settings: &Settings,
    lowered: bool,
) -> Result<Option<&'static str>, String> {
    let req = requested.map(str::trim).filter(|r| !r.is_empty());
    let req = match req {
        None if !lowered => return Ok(None),
        None => "read-only",
        Some(r) => r,
    };
    let provider = profile.provider;
    if req != "read-only" {
        return Err(format!("permission override '{req}' isn't available for {}", provider.as_str()));
    }
    let Some(ro) = provider.read_only_perm() else {
        return Err(format!("{} has no read-only mode", provider.as_str()));
    };
    let read_only_now = provider.is_read_only_perm(settings.permission(provider));
    Ok((!read_only_now).then_some(ro))
}

/// Keeps a session to its account's read-only mode (`on`), or gives it back
/// the account's own mode: the person chose one in it. Takes effect from the
/// next turn. Refused for an account without a read-only mode, so nobody is
/// told "only reads" of a session that can write.
#[tauri::command]
fn set_session_read_only(session_id: String, on: bool, state: State<AppState>) -> Result<Session, String> {
    let mut store = state.store.lock().unwrap();
    let profile_id = store.sessions.get(&session_id).ok_or("session not found")?.profile_id.clone();
    if on && store.profile(&profile_id).and_then(|p| p.provider.read_only_perm()).is_none() {
        return Err("this account has no read-only mode".into());
    }
    let sess = store.sessions.get_mut(&session_id).ok_or("session not found")?;
    sess.read_only = on;
    let out = sess.clone();
    store.save_session(&out);
    Ok(out)
}

#[tauri::command]
async fn send_message(
    session_id: String,
    mut text: String,
    display_text: Option<String>,
    attachments: Option<Vec<String>>,
    // this one turn's permission mode instead of the account's setting
    // ("read-only", `resolve_perm_override`); never stored
    perm_override: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    // an automation (automations.rs) declared this send unattended: taken here, whatever follows
    let armed = automations::take_armed(&session_id);
    // (the keychain reads stay outside the store lock)
    let (target, early_settings) = {
        let store = state.store.lock().unwrap();
        (store.sessions.get(&session_id).and_then(|s| store.profile(&s.profile_id)), store.settings.clone())
    };
    let token = target.as_ref().map(|p| (p.id.clone(), endpoint_token_present(p)));
    // so do the CLI's path (a `which` per miss on macOS) and its Node.js
    // check (`node --version`)
    let found = target.as_ref().map(|p| {
        let bin = engine::resolve_binary(p.provider, &early_settings);
        let gap = bin.as_deref().and_then(installer::node_gap);
        // which version it is, for the flags that need one (asked once per file)
        if let Some(bin) = bin.as_deref().filter(|_| p.provider == Provider::Grok || (p.provider == Provider::Claude && armed.is_some())) {
            engine::cli_version(bin);
        }
        (p.id.clone(), bin, gap)
    });
    let (profile, session, settings, bin) = {
        let mut store = state.store.lock().unwrap();
        if !store.sessions.contains_key(&session_id) {
            return Err("session not found".into());
        }
        // one turn per session — a second CLI on the same thread would race
        // the first one's persist and orphan its pid (unstoppable)
        if state.running.lock().unwrap().contains_key(&session_id) {
            return Err("a turn is already running in this session".into());
        }
        let profile_id = store.sessions[&session_id].profile_id.clone();
        let profile = store
            .profile(&profile_id)
            .ok_or("this session's account was removed — switch it to another account first")?;
        // (looked up above; again here only if the session changed account meanwhile)
        let (bin, gap) = match found.as_ref().filter(|(id, _, _)| *id == profile.id) {
            Some((_, bin, gap)) => (bin.clone(), gap.clone()),
            None => {
                let bin = engine::resolve_binary(profile.provider, &store.settings);
                let gap = bin.as_deref().and_then(installer::node_gap);
                (bin, gap)
            }
        };
        let bin = bin.ok_or_else(|| format!("{} binary not found — install it or set path in settings", profile.provider.binary_name()))?;
        // a CLI being replaced (Settings → Models → CLI updates): a turn now
        // would start a half-installed binary (Windows refuses to replace a running one)
        installer::refuse_if_busy(profile.provider)?;
        if let Some((need, have)) = gap {
            return Err(format!(
                "{} needs Node.js {need} or newer (found {have}). Open Settings → Models and click Install — \
                 Renviel sets up a newer Node.js for it.",
                profile.provider.binary_name()
            ));
        }
        billing_guard(&store.settings, &profile, token_read_for(&profile, &token)?)?;
        automations::gate(armed.as_ref(), &profile, &store.settings)?;
        let perm_override = resolve_perm_override(&profile, perm_override.as_deref(), &store.settings, store.sessions[&session_id].only_reads(profile.provider))?;

        {
            let sess = store.sessions.get_mut(&session_id).unwrap();
            if let Some((command, context)) = split_silent_prefix(profile.provider, &text, display_text.as_deref()) {
                add_pending_note(sess, context);
                text = command;
            }
            // record user msg — `display_text` lets the caller send extra
            // context to the CLI (e.g. a silent handoff prompt) without
            // dumping it into the visible chat log
            let shown = display_text.as_deref().unwrap_or(&text);
            let mut msg = ChatMsg::new("user", "text", shown);
            msg.attachments = attachments.clone().unwrap_or_default();
            sess.messages.push(msg);
            if sess.title == "New session" {
                sess.title = auto_title(shown);
            }
            sess.updated_at = now();
            // any send — a person's, a retry, the automatic one itself — ends
            // an armed "continue after the limit's reset" (usage limit card)
            sess.resume_at = None;
            // a session being worked on again comes out of the archive
            sess.archived_at = None;
        }
        let session = store.sessions.get(&session_id).unwrap().clone();
        store.save_session(&session);
        // claim the session while the store lock is still held
        state
            .running
            .lock()
            .unwrap()
            .insert(session_id.clone(), RunEntry::start(&profile.id));
        let mut settings = automations::scoped(store.settings.clone(), armed.as_ref(), profile.provider);
        if let Some(p) = perm_override {
            settings.permissions.insert(profile.provider.as_str().to_string(), p.to_string());
        }
        (profile, session, settings, bin)
    };
    // an unattended run is told nobody is watching (the transcript keeps the prompt as typed)
    let text = automations::prompt_for(armed.as_ref(), text);

    emit_event(&app, &session_id, StreamEvent::info("turn started"));

    let store_arc = state.store.clone();
    let running = state.running.clone();
    let app2 = app.clone();
    let atts = attachments.unwrap_or_default();
    let unattended = armed.is_some();
    let third_party = armed.as_ref().is_some_and(|a| a.third_party);
    tauri::async_runtime::spawn(async move {
        run_turn(
            app2, store_arc, running, session_id, profile, session, settings, bin, text, atts, unattended, third_party,
        )
        .await;
    });
    Ok(())
}

// async: kill_tree waits for `taskkill /T /F` (Windows) / `kill` — a sync
// command would block the main thread for it on every Stop / Esc
#[tauri::command(async)]
fn stop_turn(session_id: String, state: State<AppState>) {
    cancel_run(&state.running, &session_id);
}

/// Ends a Claude turn's approval endpoint however the attempt returns.
struct ApprovalsGuard(String);

impl Drop for ApprovalsGuard {
    fn drop(&mut self) {
        claude_approvals::unregister(&self.0);
    }
}

/// Everything one CLI attempt produced — the runner persists the result and
/// decides whether a second attempt is safe (nothing ran → retry once).
/// Default = no attempt ran (stopped before the CLI started).
#[derive(Default)]
struct AttemptResult {
    agent_text: String,
    tool_lines: Vec<ChatMsg>,
    saw_error: bool,
    /// (message, is_usage_limit)
    last_error: Option<(String, bool)>,
    cli_id: Option<String>,
    ctx_used: Option<u64>,
    ctx_window: Option<u64>,
    /// the latest request's context fill (`StreamEvent::ContextFill`), also
    /// without a window (OpenCode): `TurnMeta::context`
    ctx_fill: Option<u64>,
    /// any content event reached the UI — text/tool/reasoning/context.
    /// A turn that produced none never really started, so retrying is safe.
    produced_output: bool,
    /// the attempt's token usage (CLI-reported, else the text estimate)
    tally: TokenTally,
    /// spawn → the first content event (ms): CLI start-up + the model's
    /// first output; None when nothing was produced
    first_ms: Option<u64>,
    /// `codex app-server` refused before the turn began (an older codex):
    /// the runner runs the same turn again with `exec`
    rpc_failed: bool,
    /// pages the answer cites (`Sources` with no tool id), each URL once
    citations: Vec<model::Source>,
    /// the money the CLI itself reported (StreamEvent::Cost)
    cost: CostTally,
    /// the subagents the attempt started (id, name, description, outcome)
    subagents: Vec<model::SubagentRef>,
    /// Claude `/code-review`'s findings (ReportFindings input, JSON)
    review: Option<String>,
}

impl AttemptResult {
    /// An attempt whose CLI never ran: `message` is its error.
    fn not_started(message: String) -> AttemptResult {
        AttemptResult {
            agent_text: String::new(),
            tool_lines: Vec::new(),
            saw_error: true,
            last_error: Some((message, false)),
            cli_id: None,
            ctx_used: None,
            ctx_window: None,
            ctx_fill: None,
            produced_output: false,
            tally: TokenTally::default(),
            first_ms: None,
            rpc_failed: false,
            citations: Vec::new(),
            cost: CostTally::default(),
            subagents: Vec::new(),
            review: None,
        }
    }
}

/// What an attempt's stream said about money (StreamEvent::Cost).
#[derive(Default, Debug)]
struct CostTally {
    /// (step id, USD): each model step's own cost — a repeated id counts once
    steps: Vec<(Option<String>, f64)>,
    /// the CLI's running total for its session as its LAST result line gave
    /// it, and whether every model that ran was priced from the CLI's list
    running: Option<(f64, bool)>,
}

impl CostTally {
    fn add(&mut self, id: Option<String>, usd: f64, running: bool, listed: bool) {
        if running {
            self.running = Some((usd, listed));
        } else if let Some(s) = id.as_ref().and_then(|i| self.steps.iter_mut().find(|s| s.0.as_ref() == Some(i))) {
            s.1 = usd;
        } else {
            self.steps.push((id, usd));
        }
    }
}

/// What the turn cost by the CLI's OWN numbers, and the running total to keep
/// for the session's next turn. Never a price of ours.
/// - step costs (OpenCode) add up; a sum of zero is "no price known".
/// - a running total (Claude) covers the whole CLI session, so the turn is
///   what it grew by: from 0 for a new session, from the total kept for the
///   session this turn resumed (`known.id == resumed`; a fork resumes its
///   parent's id). A resumed session with no total kept (an imported terminal
///   session, a turn before this was tracked, a stopped turn that printed no
///   result) has no baseline, so that turn gets no cost; so does a total that
///   went DOWN, a guessed price (`listed` false) and a growth of zero (a turn
///   that failed before the model answered).
///
/// A second attempt of the turn replaces the first one, which produced nothing.
fn turn_cost(provider: Provider, resumed: Option<&str>, known: Option<&model::CliCost>, cost: &CostTally, cli_id: Option<&str>) -> (Option<f64>, Option<model::CliCost>) {
    let sane = |usd: f64| (usd.is_finite() && usd > 0.0).then_some(usd);
    match cost.running {
        Some((total, listed)) if provider == Provider::Claude => {
            let base = match resumed {
                None => Some(0.0),
                Some(r) => known.filter(|k| k.id == r).map(|k| k.total),
            };
            let grown = base.filter(|b| total + 1e-9 >= *b).map(|b| total - b);
            let next = cli_id.filter(|_| total.is_finite() && total >= 0.0).map(|id| model::CliCost { id: id.to_string(), total });
            (grown.filter(|_| listed).and_then(sane), next)
        }
        _ => (sane(cost.steps.iter().map(|s| s.1).sum()).filter(|_| !cost.steps.is_empty()), None),
    }
}

/// A turn's token usage as its stream reports it (StreamEvent::Usage): the
/// requests' own usage summed (a request repeated over several lines counts
/// once), else the CLI's turn totals — plus the characters streamed since,
/// for a live estimate until the next real number arrives.
#[derive(Default, Debug)]
struct TokenTally {
    /// (request id, input, output, cached input) — each field only grows
    requests: Vec<(Option<String>, u64, u64, u64)>,
    /// the request `id: None` updates apply to (the one being streamed)
    current: Option<usize>,
    /// (input, output, cached input) the CLI reported for the whole turn
    turn: Option<(u64, u64, u64)>,
    /// characters streamed since the last real number / in the whole turn
    since_real: usize,
    chars: usize,
}

impl TokenTally {
    fn usage(&mut self, id: Option<String>, input: u64, output: u64, cached: u64, turn: bool) {
        self.since_real = 0;
        if turn {
            self.turn = Some((input, output, cached));
            return;
        }
        let idx = match id {
            Some(id) => match self.requests.iter().position(|r| r.0.as_deref() == Some(id.as_str())) {
                Some(i) => i,
                None => {
                    self.requests.push((Some(id), 0, 0, 0));
                    self.requests.len() - 1
                }
            },
            None => match self.current {
                Some(i) => i,
                None => {
                    self.requests.push((None, 0, 0, 0));
                    self.requests.len() - 1
                }
            },
        };
        let r = &mut self.requests[idx];
        r.1 = r.1.max(input);
        r.2 = r.2.max(output);
        r.3 = r.3.max(cached);
        self.current = Some(idx);
    }

    fn streamed(&mut self, chars: usize) {
        self.since_real += chars;
        self.chars += chars;
    }

    /// what the CLI reported: the requests' sum, else its turn totals
    fn real(&self) -> Option<(u64, u64)> {
        if self.requests.is_empty() {
            return self.turn.map(|t| (t.0, t.1));
        }
        Some(self.requests.iter().fold((0, 0), |(i, o), r| (i + r.1, o + r.2)))
    }

    /// how much of the real input came from the prompt cache
    fn cached(&self) -> u64 {
        if self.requests.is_empty() {
            return self.turn.map_or(0, |t| t.2);
        }
        self.requests.iter().map(|r| r.3).sum()
    }

    /// output tokens guessed from the streamed text (~4 characters each)
    fn estimate(&self) -> u64 {
        (self.chars as u64).div_ceil(4)
    }

    /// (input, output, estimated) for the live counter
    fn live(&self) -> (u64, u64, bool) {
        match self.real() {
            Some((i, o)) => (i, o + (self.since_real as u64).div_ceil(4), false),
            None => (0, self.estimate(), true),
        }
    }
}

/// How often the live token counter may update while text streams.
const USAGE_EVERY: std::time::Duration = std::time::Duration::from_millis(250);

/// Forwards the tally to the UI (`TurnUsage`) and the run entry — at most
/// every USAGE_EVERY while only the estimate moves.
struct UsageFeed {
    tally: TokenTally,
    sent: Option<(u64, u64, bool, u64)>,
    at: Option<std::time::Instant>,
    real_changed: bool,
}

impl UsageFeed {
    fn new() -> Self {
        UsageFeed { tally: TokenTally::default(), sent: None, at: None, real_changed: false }
    }

    /// `live`: buffered text deltas go out first, so the numbers never
    /// overtake the text they count
    fn tick(
        &mut self,
        app: &AppHandle,
        running: &RunningMap,
        session_id: &str,
        live: &mut delta_coalesce::DeltaCoalescer,
        force: bool,
    ) {
        let (i, o, est) = self.tally.live();
        let v = (i, o, est, self.tally.cached());
        if self.sent == Some(v) || (i == 0 && o == 0) {
            return;
        }
        let due = self.at.is_none_or(|t| t.elapsed() >= USAGE_EVERY);
        if !(force || self.real_changed || due) {
            return;
        }
        self.sent = Some(v);
        self.at = Some(std::time::Instant::now());
        self.real_changed = false;
        if let Some(e) = running.lock().unwrap().get_mut(session_id) {
            e.tokens = Some((i, o, est));
        }
        emit_live(app, session_id, live, StreamEvent::TurnUsage { input: i, output: o, cached: v.3, estimated: est });
    }
}

/// A failed attempt may be re-run silently only when it provably never
/// started: no events, no cli session, no agent text. A turn that ran
/// halfway is not safe to repeat (its tools already edited files / ran
/// commands). Plain-text CLIs (kiro) print nothing while their tools run and
/// never report a session, so "nothing produced" proves nothing there — one
/// that ran `git commit` and then died on an API error
/// looks exactly like one that never started. A usage limit won't clear in
/// a second either.
fn retry_safe(provider: Provider, res: &AttemptResult) -> bool {
    provider.streams_json()
        && !res.produced_output
        && res.cli_id.is_none()
        && res.agent_text.trim().is_empty()
        && matches!(res.last_error, Some((_, false)))
}

/// A run's CLI command, its MCP config files written from the CURRENT
/// server list: `settings` was cloned when the message was sent, and the
/// checkpoint snapshot (up to 30s) or a retry pause ran since — a server
/// removed meanwhile was already swept out of the profile's files, and the
/// old list would put its env secrets back (and start it). Under the MCP
/// file lock the sweep takes too, so the last writer always had the latest
/// list. Only the server list is refreshed: the run's own permission (a
/// second opinion's read-only one) stays.
///
/// Built on a blocking thread: it may wait for the account's file lock while
/// a plugin install runs on it (minutes), and a std mutex waited on inside
/// async code would hold a runtime worker that long. There is no synchronous
/// variant on purpose, so no async caller can block on that lock.
#[allow(clippy::too_many_arguments)]
async fn build_run_command_off(
    store: &SharedStore,
    // the run this command is for: a Stop while it waits for the account ends the wait
    running: &RunningMap,
    key: &str,
    bin: &std::path::Path,
    profile: &Profile,
    session: &Session,
    settings: &Settings,
    prompt: &str,
    attachments: &[String],
    supervised: bool,
    // a live-steering Claude turn: the prompt goes in on stdin (claude_steer.rs)
    stdin_prompt: bool,
    // who is there to answer, who wrote the prompt (engine::TurnGuards)
    guards: engine::TurnGuards,
    // the run's folder-trust verdict and Claude's untrusted-folder switch,
    // worked out outside the locks below (`folder_gate_off`): the builder
    // doesn't scan the folder or look up a repository again
    folder: &FolderGate,
) -> tokio::process::Command {
    let guards = engine::TurnGuards { folder: Some(folder.gate.verdict()), claude_untrusted: Some(folder.claude_untrusted), ..guards };
    let (store, bin, profile, session, settings) = (store.clone(), bin.to_path_buf(), profile.clone(), session.clone(), settings.clone());
    let (prompt, attachments) = (prompt.to_string(), attachments.to_vec());
    let (running, key) = (running.clone(), key.to_string());
    tokio::task::spawn_blocking(move || {
        // the account's own lock first (a plugin install on it may hold it for
        // minutes: only this account's turns wait, and a Stop ends the wait)
        let Some(_account) = engine::account_files_lock_unless(&profile.id, || turn_cancelled(&running, &key)) else {
            // never started: run_attempt starts nothing for a stopped run
            return tokio::process::Command::new("renviel-stopped");
        };
        // "Use my CLI setup": the copies follow the originals (throttled, never
        // fatal). The account's own files: its lock is enough
        setup_sync::auto_sync(&profile);
        // the keychain read (it may ask the person) before the global lock,
        // which then covers only the MCP files; the MCP servers' keychain
        // values too (mcp_secrets.rs, read once per launch)
        let servers = store.lock().unwrap().settings.mcp_servers.clone();
        mcp_secrets::warm(&servers);
        engine::with_token_read(&profile, || {
            let _global = engine::mcp_files_lock();
            let mut settings = settings;
            settings.mcp_servers = store.lock().unwrap().settings.mcp_servers.clone();
            if supervised {
                return engine::build_app_server_command(&bin, &profile, &session, &settings, guards.mcp);
            }
            engine::build_command_with(&bin, &profile, &session, &settings, &prompt, &attachments, stdin_prompt, guards)
        })
    })
    .await
    .unwrap_or_else(|e| std::panic::resume_unwind(e.into_panic()))
}

/// A run's folder-trust gate and whether Claude runs in its untrusted-folder
/// mode (`folder_trust::claude_untrusted_mode`), worked out by `folder_gate_off`.
struct FolderGate {
    gate: folder_trust::Gate,
    claude_untrusted: bool,
    /// an untrusted run the switch covers: what its added folders would hold
    /// back once the folder is trusted (`folder_trust::added_gated_files`),
    /// for a git card's trust; empty otherwise
    added: Vec<String>,
}

/// A run's folder-trust gate, worked out once per run, off the async threads
/// and outside every lock: for an untrusted Claude folder without the switch it walks the tree (kept per folder when slow)
/// and runs git (`folder_trust::nested_claude_skills`, up to seconds in a
/// large repository), and Claude's untrusted-folder switch looks up the
/// repository of each added folder (an added folder on a stale network mount
/// can block in `stat` for long), neither of which may hold the store lock
/// or `engine::mcp_files_lock` that every account's turn start
/// waits on. The command builder takes both
/// (`build_run_command_off`).
async fn folder_gate_off(provider: Provider, session: &Session, settings: &Settings) -> FolderGate {
    let (session, settings) = (session.clone(), settings.clone());
    tokio::task::spawn_blocking(move || {
        let gate = folder_trust::gate_for_session(provider, &session, &settings);
        let claude_untrusted = provider == Provider::Claude && folder_trust::claude_untrusted_mode(gate.verdict(), &session);
        let added = if claude_untrusted && gate == folder_trust::Gate::Untrusted {
            folder_trust::added_gated_files(provider, &session, &settings)
        } else {
            Vec::new()
        };
        FolderGate { gate, claude_untrusted, added }
    })
    .await
    .unwrap_or_else(|e| std::panic::resume_unwind(e.into_panic()))
}

/// A side run's CLI path, looked up before the store lock is taken: a miss
/// is a `which` process on macOS. Keyed by account.
fn early_cli(state: &State<AppState>, target: Option<&Profile>) -> Option<(String, Option<PathBuf>)> {
    let p = target?;
    let settings = state.store.lock().unwrap().settings.clone();
    Some((p.id.clone(), engine::resolve_binary(p.provider, &settings)))
}

/// [`early_cli`]'s answer when it was for `profile`, else looked up now.
fn cli_for(early: Option<(String, Option<PathBuf>)>, profile: &Profile, settings: &Settings) -> Option<PathBuf> {
    match early {
        Some((id, bin)) if id == profile.id => bin,
        _ => engine::resolve_binary(profile.provider, settings),
    }
}

/// What the runner tells the command builder about who is there (see
/// `engine::TurnGuards`). `ask`: Renviel's approval cards are attached to this
/// turn, so its MCP tools reach a card instead of being pre-approved.
/// `third_party`: an unattended run built from other people's text. `unattended`
/// is any armed run (automations, the issue queue): a read-only Claude run of
/// one has no web tools. `read_only`: the turn's mode is the provider's
/// read-only one. An armed run that is third-party or read-only reaches no MCP
/// server at all (`McpApproval::Off`: leaving out the pre-approval was not a
/// refusal on Claude auto / plan or Codex).
fn turn_guards(ask: bool, unattended: bool, third_party: bool, read_only: bool) -> engine::TurnGuards {
    engine::TurnGuards {
        mcp: if unattended && (third_party || read_only) {
            engine::McpApproval::Off
        } else if ask {
            engine::McpApproval::Withheld
        } else {
            engine::McpApproval::PerMode
        },
        no_web: unattended,
        task_list: false,
        // set by build_run_command_off from the run's own gate
        folder: None,
        claude_untrusted: None,
        ephemeral: false,
        // set by run_turn once it knows the turn goes over ACP
        acp: false,
    }
}

/// The guards of a side run whose steps nobody sees (the commit / PR text,
/// the side question: their keys are silent, `is_silent_key`, so no tool
/// call reaches the window, only the answer): like an armed run, no web tools
/// (`no_web`) and no MCP server (`McpApproval::Off`). Their prompts carry text
/// other people wrote (commit subjects, a diff, a handoff note), and a
/// read-only Claude run read `.env` unasked and left a WebFetch to the CLI's
/// model-based check. A second opinion streams its steps
/// and keeps the default.
fn silent_side_guards() -> engine::TurnGuards {
    engine::TurnGuards { mcp: engine::McpApproval::Off, no_web: true, task_list: false, ..Default::default() }
}

/// A Codex turn runs through `codex app-server` (codex_rpc.rs) in Supervised
/// mode (it asks before commands and edits, and the person answers in the
/// chat) and — unless "Live answers" is switched off — in every other mode,
/// where it streams the answer and the reasoning as they are written
/// (`codex exec` prints a message only once it is complete). None = `exec`.
#[allow(clippy::too_many_arguments)]
fn rpc_spec(
    provider: Provider,
    session: &Session,
    settings: &Settings,
    model: Option<String>,
    effort: Option<String>,
    prompt: &str,
    attachments: &[String],
    unattended: bool,
    // `/compact`: only the app-server can compact a thread, whatever Live answers says
    compact: bool,
) -> Option<codex_rpc::TurnSpec> {
    if provider != Provider::Codex {
        return None;
    }
    let policy = codex_rpc::policy(settings.permission(provider));
    if !policy.supervised && !settings.codex_live && !compact {
        return None;
    }
    // the extra folders, absolute (a relative one is the session folder's)
    let writable_roots = Some(
        session
            .extra_dirs
            .iter()
            .map(|d| {
                let p = std::path::Path::new(d);
                if p.is_absolute() { p.to_path_buf() } else { session.workdir.join(p) }.to_string_lossy().into_owned()
            })
            .collect(),
    );
    Some(codex_rpc::TurnSpec {
        writable_roots,
        policy,
        resume: session.cli_session_id.clone(),
        cwd: session.workdir.to_string_lossy().into_owned(),
        model,
        effort,
        prompt: prompt.to_string(),
        images: attachments.iter().filter(|a| engine::is_image(a)).cloned().collect(),
        unattended,
        compact,
        review: None,
    })
}

/// The JSON-RPC conversation a turn holds with its CLI on stdin / stdout: Codex's
/// app-server, or an ACP agent (Antigravity's, or another CLI's own: acp_agents.rs).
#[derive(Clone)]
enum Rpc {
    Codex(codex_rpc::TurnSpec),
    Acp(antigravity::TurnSpec),
}

/// A turn over ACP (antigravity.rs): every Antigravity one, and on the CLIs in
/// acp_agents.rs a watched one in the mode that asks. `project` false: an
/// untrusted folder, whose configuration the CLI isn't given.
#[allow(clippy::too_many_arguments)]
fn acp_spec(agent: acp_agents::Agent, profile: &Profile, session: &Session, settings: &Settings, prompt: &str, attachments: &[String], unattended: bool, mcp_off: bool, project: bool) -> antigravity::TurnSpec {
    let own = agent == acp_agents::Agent::Antigravity;
    let home = profile.home_dir.clone().unwrap_or_else(|| profile.provider.default_home());
    // the agent may no longer have the conversation it is asked to resume (the
    // driver then opens a new session): that one is told what came before
    let fallback_prompt = session
        .cli_session_id
        .as_ref()
        .and_then(|_| handoff::resume_seed(session, Some(profile.provider)))
        .map(|seed| format!("{seed}\n\n---\n\n{prompt}"));
    let model = engine::model_for_profile(profile, session, settings);
    let model = if agent == acp_agents::Agent::OpenCode { model.or_else(|| catalog::opencode_pick(profile, session, settings, project)) } else { model };
    antigravity::TurnSpec {
        agent,
        resume: session.cli_session_id.clone(),
        fork: !own && session.fork_pending,
        cwd: session.workdir.to_string_lossy().into_owned(),
        extra_dirs: session.extra_dirs.clone(),
        mode: settings.permission(profile.provider).to_string(),
        model,
        effort: engine::applied_effort_for(profile, session, settings),
        prompt: prompt.to_string(),
        fallback_prompt,
        images: attachments.iter().filter(|a| engine::is_image(a)).cloned().collect(),
        // an armed third-party or read-only run: no server (engine::McpApproval::Off)
        // (the others' servers are in their files and flags: engine::apply_mcp)
        mcp: if mcp_off || !own { serde_json::json!([]) } else { antigravity::mcp_servers(settings, &profile.id) },
        unattended,
        signed_in: !own || antigravity::signed_in(&home),
        browser: !own || antigravity::browser_ready(),
        home,
    }
}

/// An Antigravity turn that can't start (no sign-in, no browser that opens
/// nothing): decided before the agent is launched, and never retried.
fn acp_cannot_start(rpc: &Option<Rpc>) -> Option<&'static str> {
    match rpc {
        Some(Rpc::Acp(spec)) => spec.cannot_start(),
        _ => None,
    }
}

/// The conversation a running attempt drives (one per attempt, so the size
/// difference between the two drivers doesn't matter).
#[allow(clippy::large_enum_variant)]
enum Driver {
    Codex(codex_rpc::Driver),
    Acp(antigravity::Driver),
}

impl Driver {
    fn finished(&self) -> bool {
        match self {
            Driver::Codex(d) => d.finished,
            Driver::Acp(d) => d.finished,
        }
    }
    fn close(&mut self) {
        match self {
            Driver::Codex(d) => d.close(),
            Driver::Acp(d) => d.close(),
        }
    }
    fn on_line(&mut self, line: &str) -> Vec<StreamEvent> {
        match self {
            Driver::Codex(d) => d.on_line(line),
            Driver::Acp(d) => d.on_line(line),
        }
    }
}

/// What a turn sends: the person's `prompt` with the custom instructions (when
/// `instructions_due`, else `instructions` is empty), the attached files, a
/// fork's seed, the mentioned files and the one-shot note around it. Second
/// value: the message was a Claude `/command`.
///
/// A Claude message that starts with `/command` (a skill, a command file,
/// `/compact`…) goes to the CLI as it was typed: Claude Code runs a command
/// only when it is the message's first words (claude_commands.rs), so nothing
/// may stand before it. The seed and the note are not used up then — they wait
/// for the next ordinary turn — and attached files follow the command as part
/// of what it is given.
fn build_turn_prompt(provider: Provider, prompt: String, instructions: &str, attachments: &[String], session: &Session) -> (String, bool) {
    let bare = provider == Provider::Claude && claude_commands::starts_with_command(&prompt);
    // the custom instructions and memory, when the conversation needs them
    let mut prompt = if bare || instructions.trim().is_empty() {
        prompt
    } else {
        format!("{}\n\n{}", instructions.trim(), prompt)
    };
    // file attachments are referenced by absolute path — every coding CLI can
    // open them with its own file tools (codex additionally gets -i for images)
    if !attachments.is_empty() {
        let list = attachments.iter().map(|a| format!("- {a}")).collect::<Vec<_>>().join("\n");
        let note = format!("The user attached these files (absolute paths — read them if relevant):\n{list}");
        prompt = if bare { format!("{prompt}\n\n{note}") } else { format!("{note}\n\n{prompt}") };
    }
    // fork seed: a forked session without a provider session carries its
    // earlier context silently into the first turn
    if session.cli_session_id.is_none() && !bare {
        if let Some(seed) = &session.seed_context {
            prompt = format!("{seed}\n\n---\n\n{prompt}");
        }
    }
    // `@path` mentions from the composer → absolute paths the CLI can open
    // (a command keeps them as typed: Claude Code reads `@path` itself)
    let mentioned = if bare { Vec::new() } else { mentioned_files(&prompt, &session.workdir) };
    if !mentioned.is_empty() {
        let list = mentioned.iter().map(|p| format!("- {}", p.display())).collect::<Vec<_>>().join("\n");
        prompt = format!("Files the user mentioned with @ (absolute paths):\n{list}\n\n{prompt}");
    }
    // one-shot note, e.g. "the user undid your last turn's changes"
    if let Some(note) = session.pending_note.as_ref().filter(|_| !bare) {
        prompt = format!("{note}\n\n{prompt}");
    }
    (prompt, bare)
}

/// What a Codex "Plan" turn is told on top of its read-only sandbox (which
/// alone made it the same turn as "Read only"). Codex's own Plan collaboration
/// mode is an experimental app-server field (it needs the client's
/// experimental opt-in and a named model, and sticks to the thread for the
/// turns after it), `codex exec` has none, and a thread's
/// `developerInstructions` stick too: this note rides on the one turn, on both
/// paths, so a later turn in another mode carries none.
const CODEX_PLAN_NOTE: &str = "[Plan mode] The user wants a plan, not changes: this turn's sandbox is read-only. \
Read what you need, change nothing, and answer with a concise step-by-step plan for the request below \
(which files to touch and what changes in each). The user will carry it out in another mode.";

/// The turn's prompt with the Codex Plan note in front (`CODEX_PLAN_NOTE`); a
/// Codex `/compact` (`codex_compact`) sends no text, so it gets none.
fn with_plan_note(provider: Provider, perm: &str, prompt: String, codex_compact: bool) -> String {
    if provider == Provider::Codex && perm == "plan" && !codex_compact {
        format!("{CODEX_PLAN_NOTE}\n\n{prompt}")
    } else {
        prompt
    }
}

/// The hash a sent instructions block is known by (`Session::cli_instructions`).
fn instructions_hash(block: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(block.trim().as_bytes()).iter().take(12).map(|b| format!("{b:02x}")).collect()
}

/// Whether a turn sends the custom instructions and memory block (hash
/// `hash`). Measured 2026-12-09: it went in front of every message, so a
/// resumed conversation held one copy per turn (with full memory budgets about
/// 580 tokens each: ~11.6k after 20 turns, read again by every later request).
/// Now Claude and Codex get it once per CLI conversation: again when the
/// conversation is another one (no `cli_session_id`, or not the one it went
/// into: a new conversation, the rewind fallback, a truncate, a handoff, an
/// account or provider switch, a fork, Renviel's compact) or the block
/// changed, and after their compaction or a native rewind (`run_turn` clears
/// the record). The CLIs that compact on their own whatever Renviel says
/// (OpenCode, Copilot, Grok, Pi, Antigravity), and Claude and Codex
/// when Settings.cli_auto_compact lets them, still get it every turn: a
/// summary may leave it out, and Renviel can't tell.
fn instructions_due(provider: Provider, cli_auto_compact: bool, session: &Session, hash: &str) -> bool {
    let once = matches!(provider, Provider::Claude | Provider::Codex) && !cli_auto_compact;
    let held = match (&session.cli_session_id, &session.cli_instructions) {
        (Some(id), Some(sent)) => sent.id == *id && sent.hash == hash,
        _ => false,
    };
    !(once && held)
}

/// What the CLI conversation holds of the instructions block after a turn
/// (`Session::cli_instructions`). `hash`: the turn's block (None = empty);
/// `in_it`: the conversation got it this turn or already held it; `fine`: the
/// turn ended without an error or a stop (else it is sent again, which only
/// costs a copy); `compacted`: the turn compacted the conversation.
fn instructions_after(cli_id: Option<&str>, hash: Option<&str>, in_it: bool, fine: bool, compacted: bool, before: Option<model::CliInstructions>) -> Option<model::CliInstructions> {
    if compacted || hash.is_none() {
        return None;
    }
    match (cli_id, hash) {
        (Some(id), Some(h)) if in_it && fine => Some(model::CliInstructions { id: id.to_string(), hash: h.to_string() }),
        _ => before,
    }
}

/// A Claude or Codex turn that compacted its conversation: `/compact` (or
/// `/clear`) sent as typed, or Claude's own compaction row in the turn.
fn turn_compacted(prompt: &str, bare: bool, codex_compact: bool, rows: &[ChatMsg]) -> bool {
    let first = prompt.split_whitespace().next().unwrap_or("");
    codex_compact
        || (bare && matches!(first, "/compact" | "/clear"))
        || rows.iter().any(|m| {
            m.role == "system"
                && (m.detail.as_deref().and_then(|d| serde_json::from_str::<serde_json::Value>(d).ok()).is_some_and(|d| d["code"] == "compact")
                    // Codex compacting on its own (contextCompaction, thread/compacted)
                    || (m.kind == "info" && m.text == codex_rpc::COMPACTED))
        })
}

#[allow(clippy::too_many_arguments)]
async fn run_turn(
    app: AppHandle,
    store: SharedStore,
    running: RunningMap,
    session_id: String,
    profile: Profile,
    mut session: Session,
    settings: Settings,
    bin: PathBuf,
    prompt: String,
    attachments: Vec<String>,
    // an automation's / the issue queue's armed send: its result gets no project check
    unattended: bool,
    // ... and its prompt is built from other people's text (the issue queue)
    third_party: bool,
) {
    // Renviel's own share of the turn starts here (TurnMeta.prep_ms: up to the
    // CLI's spawn; a native rewind below runs the CLI and is taken out again)
    let started = std::time::Instant::now();
    let mut rewind_took = std::time::Duration::ZERO;
    let guard = RunGuard {
        running: running.clone(),
        session_id: session_id.clone(),
    };
    let provider = profile.provider;
    // folder trust (folder_trust.rs): a folder holding project configuration the
    // person hasn't trusted. A CLI that can't be switched off for it is not
    // started (the card at the end of the chat says why and offers the trust);
    // one that can runs restricted — build_command_in adds its own switches.
    let folder_gate = folder_gate_off(provider, &session, &settings).await;
    if let folder_trust::Gate::Refuse(files) = &folder_gate.gate {
        refuse_for_folder_trust(&store, &session_id, provider, files);
        dbg_log(&store, &format!("turn refused (folder not trusted) provider={} session={}", provider.as_str(), session_id));
        drop(guard);
        emit_event(&app, &session_id, StreamEvent::Done { ok: false });
        return;
    }
    // an edit, retry or rewind cut a Claude or Codex conversation: the CLI's own session drops
    // the cut requests now (claude_rewind.rs; codex_rewind.rs, Codex's `thread/revert`),
    // else the turn starts a fresh one with the kept transcript as a note (the old way). Either
    // way the plan is used up
    if let Some(rw) = session.cli_rewind.take() {
        // (a plan stored before Codex could cut is Claude's)
        let planned_for = rw.provider.unwrap_or(Provider::Claude);
        let native = planned_for == provider && matches!(provider, Provider::Claude | Provider::Codex) && session.cli_session_id.is_some();
        let ok = native && {
            let (b, p, st, s, r) = (bin.clone(), profile.clone(), settings.clone(), session.clone(), rw.clone());
            let cut = move || match p.provider {
                Provider::Codex => codex_rewind::apply(&b, &p, &st, &s, &r),
                _ => claude_rewind::apply(&b, &p, &st, &s, &r),
            };
            let t = std::time::Instant::now();
            let cut = tauri::async_runtime::spawn_blocking(cut).await;
            rewind_took = t.elapsed();
            match cut {
                Ok(Ok(())) => true,
                Ok(Err(e)) => {
                    dbg_log(&store, &format!("native rewind fell back: {e}"));
                    false
                }
                Err(_) => false,
            }
        };
        // (not native any more — the account was switched meanwhile: its handoff note carries
        // the context, so the plan just goes)
        let fell_back = native && !ok;
        if fell_back {
            session.cli_session_id = None;
            session.seed_context = rw.fallback.clone();
        }
        // a cut may have taken the turn that carried the instructions
        session.cli_instructions = None;
        let mut st = store.lock().unwrap();
        if let Some(sess) = st.sessions.get_mut(&session_id) {
            sess.cli_rewind = None;
            sess.cli_instructions = None;
            if fell_back {
                sess.cli_session_id = None;
                sess.seed_context = rw.fallback;
            }
            let snap = sess.clone();
            st.save_session(&snap);
        }
    }
    // session-file records from here on are this turn's (read_rollout_usage)
    let turn_start = chrono::Utc::now();
    // the workspace checkpoint, taken before the CLI can touch anything: it
    // starts here, after the folder gate (a refused turn copies nothing) and
    // after a native rewind (which runs the CLI itself), runs beside the
    // memory block and the prompt (no files), and is awaited before the
    // command is built: the MCP config files and Renviel's tools are written
    // right before the spawn, never while a slow snapshot still runs.
    tauri::async_runtime::spawn_blocking(checkpoint::note_missing);
    // The session's extra folders get their own checkpoints (multi_folder.rs),
    // taken beside the session folder's — nothing starts when there are none
    let extra_before = (!session.extra_dirs.is_empty() && multi_folder::takes_extra_dirs(provider)).then(|| {
        let (wd, dirs) = (session.workdir.clone(), session.extra_dirs.clone());
        tauri::async_runtime::spawn_blocking(move || multi_folder::before(&wd, &dirs))
    });
    let pre = {
        let wd = session.workdir.clone();
        tauri::async_runtime::spawn_blocking(move || checkpoint::snapshot(&wd))
    };
    // the turn's prompt: custom instructions, attachments, fork seed, @ mentions
    // and the one-shot note around the message (all of it stays out of the
    // visible transcript — display_text is what gets stored as the user msg).
    // `bare_command`: a Claude message that starts with `/command`, sent as typed
    // `/compact` in a Codex session that has a thread: the app-server compacts
    // it (what Codex's own `/compact` does) instead of a turn reading the text
    let codex_compact = provider == Provider::Codex && prompt.trim() == "/compact" && session.cli_session_id.is_some();
    // Codex's persistent mode needs the person near the Stop button
    if unattended || codex_compact {
        session.effort = session.effort.take().filter(|e| e != catalog::CODEX_PERSISTENT);
    }
    // Renviel's memory goes with the custom instructions (memory.rs), once
    // per conversation where the CLI keeps it (`instructions_due`)
    let instructions = match memory::turn_block(&session, &settings) {
        Some(m) if settings.custom_instructions.trim().is_empty() => m,
        Some(m) => format!("{}\n\n{m}", settings.custom_instructions.trim()),
        None => settings.custom_instructions.clone(),
    };
    let instructions_hash = (!instructions.trim().is_empty()).then(|| instructions_hash(&instructions));
    let instructions_sent = instructions_hash.as_deref().is_some_and(|h| instructions_due(provider, settings.cli_auto_compact, &session, h));
    let typed = prompt.clone();
    let (prompt, bare_command) = build_turn_prompt(provider, prompt, if instructions_sent { &instructions } else { "" }, &attachments, &session);
    // Codex's Plan: the read-only sandbox, and this turn asks for a plan
    let prompt = with_plan_note(provider, settings.permission(provider), prompt, codex_compact);
    // the conversation has the block after this turn when it got it now or
    // already held it (a bare `/command` carries none)
    let instructions_in_it = instructions_hash.is_some() && (!instructions_sent || !bare_command);
    // the checkpoints are in before the command (its files) and the CLI (its
    // hooks, its MCP servers)
    let waited = std::time::Instant::now();
    let pre = pre.await.ok().flatten();
    let extra_before = match extra_before {
        Some(h) => h.await.ok(),
        None => None,
    };
    let waited = waited.elapsed();

    // up to two attempts — the second only when the first never really
    // started (see `retry_safe`); none when stopped while waiting
    // Claude's "Ask" mode: the CLI's prompts come to the chat as cards
    let ask = provider == Provider::Claude && claude_asks(settings.permission(provider), unattended);
    let read_only = provider.is_read_only_perm(settings.permission(provider));
    let mut guards = turn_guards(ask, unattended, third_party, read_only);
    let agent = acp_agents::Agent::of(provider, settings.permission(provider), unattended);
    guards.acp = agent.is_some();
    let mut spec = if let Some(agent) = agent {
        let project = folder_gate.gate.verdict() != folder_trust::Verdict::Restricted;
        Some(Rpc::Acp(acp_spec(agent, &profile, &session, &settings, &prompt, &attachments, unattended, guards.mcp == engine::McpApproval::Off, project)))
    } else {
        rpc_spec(
            provider,
            &session,
            &settings,
            engine::model_for_profile(&profile, &session, &settings),
            engine::applied_effort_for(&profile, &session, &settings),
            &prompt,
            &attachments,
            unattended,
            codex_compact,
        )
        .map(Rpc::Codex)
    };
    // Claude's task list reaches the plan card (task_list.rs); a second opinion
    // or commit text never asks for it
    guards.task_list = provider == Provider::Claude && settings.claude_task_list;
    // experimental: a Claude turn that a queued message can join (claude_steer.rs)
    let live = claude_steer::enabled(provider, &settings).then(|| prompt.clone());
    // Renviel's own tools for the agent (renviel_tools.rs): turns a person
    // watches, while Settings → Advanced keeps them on
    let tools_on = !unattended && !third_party && settings.agent_tools;
    // a read-only turn may read the browser, not act in it
    let read_only = provider.is_read_only_perm(settings.permission(provider));
    let mut tools: Option<renviel_tools::Guard> = None;
    let built = std::time::Instant::now();
    let cmd = build_run_command_off(&store, &running, &session_id, &bin, &profile, &session, &settings, &prompt, &attachments, matches!(spec, Some(Rpc::Codex(_))), live.is_some(), guards, &folder_gate).await;
    let cmd = give_tools(cmd, &mut tools, tools_on, &profile, &session_id, read_only).await;
    let built = built.elapsed();
    // Renviel's own share before the CLI starts (folder gate, checkpoint, command)
    let prep = started.elapsed().saturating_sub(rewind_took);
    dbg_log(
        &store,
        &format!(
            "turn start provider={} session={} bin={} prompt_len={} attachments={} prep_ms={} checkpoint_wait_ms={} command_ms={} rewind_ms={}",
            provider.as_str(),
            session_id,
            bin.display(),
            prompt.len(),
            attachments.len(),
            prep.as_millis(),
            waited.as_millis(),
            built.as_millis(),
            rewind_took.as_millis()
        ),
    );
    let cli_t0 = std::time::Instant::now();
    let mut res = run_attempt(&app, &store, &running, &session_id, &profile.id, provider, cmd, spec_with_tools(&spec, &tools), ask, live.clone()).await;
    // the app-server refused before the turn began (a codex too old for it):
    // the same turn on `exec`, silently — Supervised has no such fallback. An
    // older CLI without ACP goes on with its headless command the same way
    if res.rpc_failed && !turn_cancelled(&running, &session_id) {
        dbg_log(&store, &format!("{} refused the JSON-RPC turn — running it headless instead", provider.as_str()));
        spec = None;
        guards.acp = false;
        let cmd = build_run_command_off(&store, &running, &session_id, &bin, &profile, &session, &settings, &prompt, &attachments, false, false, guards, &folder_gate).await;
        let cmd = give_tools(cmd, &mut tools, tools_on, &profile, &session_id, read_only).await;
        res = run_attempt(&app, &store, &running, &session_id, &profile.id, provider, cmd, None, false, None).await;
    }
    // (an Antigravity turn refused before its agent started would be refused the same way again)
    if !turn_cancelled(&running, &session_id) && retry_safe(provider, &res) && acp_cannot_start(&spec).is_none() {
        let reason = res
            .last_error
            .as_ref()
            .map(|(m, _)| m.lines().next().unwrap_or("failed").to_string())
            .unwrap_or_else(|| "failed".into());
        dbg_log(&store, &format!("turn retryable ({reason}), retrying once"));
        emit_event(
            &app,
            &session_id,
            StreamEvent::info("turn didn't start — retrying…"),
        );
        tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
        if !turn_cancelled(&running, &session_id) {
            let cmd = build_run_command_off(&store, &running, &session_id, &bin, &profile, &session, &settings, &prompt, &attachments, matches!(spec, Some(Rpc::Codex(_))), live.is_some(), guards, &folder_gate).await;
            let cmd = give_tools(cmd, &mut tools, tools_on, &profile, &session_id, read_only).await;
            res = run_attempt(&app, &store, &running, &session_id, &profile.id, provider, cmd, spec_with_tools(&spec, &tools), ask, live.clone()).await;
        }
    }
    drop(tools);
    let cli_ms = cli_t0.elapsed().as_millis() as u64;
    // an OpenCode turn over ACP says only its last request's tokens
    if let (Provider::OpenCode, true, Some(id)) = (provider, guards.acp, res.cli_id.clone()) {
        let (bin, profile, settings) = (bin.clone(), profile.clone(), settings.clone());
        let read = tauri::async_runtime::spawn_blocking(move || engine::opencode_turn_totals(&bin, &profile, &settings, &id, turn_start));
        if let Some(t) = unless_quitting(async { read.await.ok().flatten() }, None).await {
            res.tally.usage(None, t.input, t.output, t.cached, true);
            res.cost.add(None, t.cost, false, true);
        }
    }
    let cancelled = turn_cancelled(&running, &session_id);
    // a stopped turn whose session was deleted meanwhile takes no after-state:
    // its folders' shadow repos went with the session, and a snapshot now
    // would make a new full copy of the project (untracked secrets included)
    // that nothing points at
    let session_gone = cancelled && !store.lock().unwrap().sessions.contains_key(&session_id);
    // the extra folders' after-state, taken beside the session folder's
    let extra_after = extra_before
        .filter(|_| !session_gone)
        .map(|b| tauri::async_runtime::spawn_blocking(move || multi_folder::after(b)));
    // after-state: the diff to `pre` is this turn's file changes (a stopped
    // turn may have changed files too — those stay undoable). While the app
    // quits it is taken only if it fits the time left (unless_quitting): the
    // transcript, the CLI's session id and `pre` must land first.
    let (post, mut files) = match &pre {
        Some(pre_id) if !session_gone => {
            let wd = session.workdir.clone();
            let pre_id = pre_id.clone();
            let after = tauri::async_runtime::spawn_blocking(move || {
                let post = checkpoint::snapshot(&wd);
                let files = post
                    .as_deref()
                    .map(|p| checkpoint::changed_files(&wd, &pre_id, p))
                    .unwrap_or_default();
                (post, files)
            });
            unless_quitting(async { after.await.unwrap_or((None, Vec::new())) }, (None, Vec::new())).await
        }
        _ => (None, Vec::new()),
    };
    // the footer lists a capped number of rows; undo re-reads the full diff
    let files_total = files.len();
    files.truncate(checkpoint::MAX_FILES);
    let mut extra = match extra_after {
        Some(h) => unless_quitting(async { h.await.unwrap_or_default() }, Vec::new()).await,
        None => Vec::new(),
    };
    for e in extra.iter().filter(|e| e.skipped.is_some()) {
        dbg_log(&store, &format!("extra folder {} left out of this turn's checkpoints: {}", e.workdir.display(), e.skipped.as_deref().unwrap_or_default()));
    }
    // the session's OWN folder with no checkpoints this turn (a snapshot timed
    // out, git failed): the footer would look like a turn that changed nothing.
    // It is recorded like an untracked extra folder, so the same "not tracked"
    // chip says it, with the reason on hover.
    if let Some(gap) = multi_folder::own_folder_gap(&session.workdir, pre.is_some(), post.is_some()) {
        dbg_log(
            &store,
            &format!("the session's folder has no checkpoints for this turn: {}", gap.skipped.as_deref().unwrap_or_default()),
        );
        extra.push(gap);
    }

    let AttemptResult {
        agent_text,
        tool_lines,
        saw_error,
        mut last_error,
        cli_id,
        mut ctx_used,
        mut ctx_window,
        ctx_fill,
        produced_output: _,
        tally,
        first_ms,
        rpc_failed: _,
        citations,
        cost,
        subagents: mut sub_refs,
        // a session's own turn never runs /code-review as a review
        review: _,
    } = res;

    // the verification gate (check.rs): the project's check runs after a turn that
    // ended fine, here — before the turn is saved and `done` goes out. The run entry
    // says "Running check" meanwhile and Stop ends the command; stopped = no result.
    let fine = !saw_error && last_error.is_none() && !cancelled;
    let check_result = check::after_turn(Some(&app), &store, &running, &session, provider, fine, unattended).await;
    let cancelled = cancelled || turn_cancelled(&running, &session_id);
    let check_ms = check_result.as_ref().map_or(0, |c| c.ms);

    // providers write rate_limits/model to session files, not stdout — scrape
    let mut real_model: Option<String> = None;
    let mut real_effort: Option<String> = None;
    let mut turn_in = 0u64;
    let mut turn_out = 0u64;
    let mut thread_totals: Option<(u64, u64)> = None;
    let scraped = match &cli_id {
        Some(tid) => {
            // the thread's totals only matter while the counters are
            // unset (see the backfill below) — claude has to read the
            // whole file for them
            let want_totals = session.tokens_in == 0 && session.tokens_out == 0;
            let (p, wd, tid) = (profile.clone(), session.workdir.clone(), tid.clone());
            let read = tauri::async_runtime::spawn_blocking(move || {
                engine::read_rollout_usage(&p, &wd, &tid, turn_start, want_totals)
            });
            // (a whole transcript can take seconds: not while the app quits)
            unless_quitting(async { read.await.ok().flatten() }, None).await
        }
        None => None,
    };
    // a compaction with no request after it: the last size known, and the sum in
    // Claude's result, are the conversation's from before it
    let compacted_last = provider == Provider::Claude && ctx_fill.is_none() && turn_compacted(&typed, bare_command, codex_compact, &tool_lines);
    let scraped_tokens = scraped.as_ref().is_some_and(|ru| ru.turn_in.is_some() || ru.turn_out.is_some());
    if let Some(ru) = scraped {
        real_model = ru.model;
        real_effort = ru.effort;
        turn_in = ru.turn_in.unwrap_or(0);
        turn_out = ru.turn_out.unwrap_or(0);
        if ru.thread_in.is_some() || ru.thread_out.is_some() {
            thread_totals = Some((
                ru.thread_in.unwrap_or(0),
                ru.thread_out.unwrap_or(0),
            ));
        }
        if ru.ctx_used.is_some() {
            ctx_used = ru.ctx_used;
        }
        if ru.ctx_window.is_some() {
            ctx_window = ru.ctx_window;
        }
        let mut st = store.lock().unwrap();
        if let Some(p) = st.profiles.iter_mut().find(|p| p.id == profile.id) {
            // a record without them (another bucket, a null
            // plan_type) says nothing about the account
            if !ru.windows.is_empty() {
                p.quota = Some(ru.windows);
            }
            if ru.plan.is_some() {
                p.plan_type = ru.plan;
            }
            if ru.credits.is_some() {
                p.credits_balance = ru.credits;
            }
            st.save_profiles();
        }
    }

    // CLIs without session files report usage in their stream (opencode,
    // grok, pi, codex's turn.completed); a CLI that reports none
    // gets an estimate from the reply's length, shown as such and kept out
    // of the usage totals
    if !scraped_tokens {
        if let Some((i, o)) = tally.real() {
            turn_in = i;
            turn_out = o;
        }
    }
    let tokens_est = if turn_in == 0 && turn_out == 0 { tally.estimate() } else { 0 };

    // the folder-trust note, read before the lock (`folder_trust_row_off`)
    let trust_row = folder_trust_row_off(&folder_gate, provider, &profile, &tool_lines).await;

    // persist: agent reply + tool lines + errors
    {
        let mut st = store.lock().unwrap();
        if !st.sessions.contains_key(&session_id) {
            // deleted mid-turn (delete_session stopped the CLI): nothing to
            // persist, but the UI still needs `done` to leave "running". A
            // repo a snapshot of this turn was using when the session went
            // was left (checkpoint::detach): it goes now, unless another
            // session uses the folder
            let detached = checkpoint::detach(&checkpoint::unused_folders(&session, st.sessions.values()));
            drop(st);
            drop(guard);
            emit_event(&app, &session_id, StreamEvent::Done { ok: false });
            detached.remove();
            return;
        }
        {
            let sess = match st.sessions.get_mut(&session_id) {
                Some(s) => s,
                None => return,
            };
            // the turn really ran → the seed / native fork has been consumed
            if cli_id.is_some() || !agent_text.trim().is_empty() {
                // (a bare `/command` carried neither the seed nor the note: they wait)
                if !bare_command {
                    sess.seed_context = None;
                    sess.pending_note = None;
                } else if cli_id.is_some() {
                    keep_seed_for_next_turn(sess);
                }
                sess.fork_pending = false;
            }
            let steps = tool_lines.iter().filter(|m| m.role == "tool").count() as u32;
            // the CLI's own cost for this turn (the baseline is the session as the turn began)
            let (cost_usd, cli_cost) = turn_cost(provider, session.cli_session_id.as_deref(), session.cli_cost.as_ref(), &cost, cli_id.as_deref());
            // the check has its own time on its chip; the turn's is the agent's
            let total_ms = (started.elapsed().saturating_sub(rewind_took).as_millis() as u64).saturating_sub(check_ms);
            let meta = TurnMeta {
                duration_ms: total_ms,
                prep_ms: Some(prep.as_millis() as u64),
                first_ms,
                wrap_ms: Some(total_ms.saturating_sub(prep.as_millis() as u64).saturating_sub(cli_ms)),
                steps,
                tokens_in: turn_in,
                tokens_out: turn_out,
                // what the CLI reported, else what we asked it for
                model: real_model
                    .clone()
                    .or_else(|| engine::model_for_profile(&profile, &session, &settings))
                    .or_else(|| sess.last_model.clone()),
                // what we passed, else what the CLI reports, else "default"
                // (the model's own level — the footer localizes it) for CLIs
                // that take an effort at all
                effort: engine::applied_effort_for(&profile, &session, &settings)
                    .or(real_effort)
                    .or_else(|| engine::takes_effort(provider).then(|| "default".to_string())),
                // the folder the checkpoints belong to — the session's
                // folder can change later, and undo must not follow it
                workdir: pre.as_ref().map(|_| session.workdir.clone()),
                pre: pre.clone(),
                post: post.clone(),
                files,
                files_total: if files_total > checkpoint::MAX_FILES { files_total } else { 0 },
                reverted: false,
                // (a turn that hit its usage limit ended there: its own row says so)
                stopped: cancelled && !last_error.as_ref().is_some_and(|(_, limit)| *limit),
                extra,
                check: check_result.map(check::for_storage),
                tokens_est,
                tokens_cached: tally.cached(),
                sources: citations,
                // an endpoint's price is its own: neither the CLI's number (its
                // table is the vendor's) nor a list price can be told
                cost_usd: if profile.endpoint.is_some() { None } else { cost_usd },
                endpoint: profile.endpoint.is_some(),
                subagents: {
                    // Claude files a subagent's transcript under the CLI session
                    let cli_session = cli_id.clone().or_else(|| session.cli_session_id.clone());
                    sub_refs.iter_mut().for_each(|r| r.cli_session = cli_session.clone());
                    std::mem::take(&mut sub_refs)
                },
                // the context's size after the turn, kept past a model change
                // (`side_chat::context_size`)
                context: ctx_fill.or(ctx_used).filter(|_| !compacted_last),
            };
            // Claude's running total: kept for the next turn, forgotten when this
            // turn printed none (the next one then has no baseline, so no cost)
            // (a turn whose CLI never reached its session changed nothing)
            if provider == Provider::Claude && (cli_id.is_some() || cli_cost.is_some()) {
                sess.cli_cost = cli_cost;
            }
            // an earlier turn's folder-trust note is superseded by this turn's
            // (the card draws only the last one)
            sess.messages.retain(|m| !(m.role == "system" && m.kind == "foldertrust"));
            let first_new = sess.messages.len();
            if let Some(id) = cli_id {
                sess.cli_session_id = Some(id);
            }
            // what the conversation now holds of the instructions block
            sess.cli_instructions = instructions_after(
                sess.cli_session_id.as_deref(),
                instructions_hash.as_deref(),
                instructions_in_it,
                fine && !cancelled,
                turn_compacted(&typed, bare_command, codex_compact, &tool_lines),
                sess.cli_instructions.take(),
            );
            if provider == Provider::Claude && last_error.as_ref().is_some_and(|(m, _)| engine::claude_other_sign_in(m)) {
                go_on_in_a_copy(sess, &session, bills_per_token(&profile));
            }
            if let Some(m) = real_model {
                sess.last_model = Some(m);
            }
            if compacted_last {
                sess.context_used = None;
            } else if let Some(u) = ctx_used {
                sess.context_used = Some(u);
            } else if provider == Provider::Grok && ctx_window.is_some() {
                // (the last turn's number is no longer true)
                sess.context_used = None;
            }
            if let Some(w) = ctx_window {
                sess.context_window = Some(w);
            }
            // counters start at 0 on sessions that predate token tracking —
            // the thread's cumulative totals backfill them once; afterwards
            // per-turn deltas accumulate (a provider switch resets the CLI
            // thread, so cumulative values can't simply overwrite)
            if let Some((ti, to)) = thread_totals {
                if sess.tokens_in == 0 && sess.tokens_out == 0 {
                    sess.tokens_in = ti;
                    sess.tokens_out = to;
                } else {
                    sess.tokens_in += turn_in;
                    sess.tokens_out += turn_out;
                }
            } else {
                sess.tokens_in += turn_in;
                sess.tokens_out += turn_out;
            }
            sess.messages.extend(tool_lines);
            if !agent_text.trim().is_empty() {
                let mut m = ChatMsg::new("agent", "text", agent_text.trim());
                m.provider = Some(provider);
                m.profile_label = Some(profile.label.clone());
                sess.messages.push(m);
            }
            // the note the card at the end of the chat draws (`folder_trust_row`),
            // before any error row so that stays last (a stopped turn leaves none)
            if let Some(row) = trust_row.filter(|_| !cancelled) {
                sess.messages.push(row);
            }
            if let Some((msg, is_limit)) = last_error.take() {
                // a user-stopped turn's exit status isn't an error
                if !cancelled || is_limit {
                    let kind = if is_limit { "usagelimit" } else { "error" };
                    sess.messages.push(ChatMsg::new("system", kind, msg));
                }
            }
            // the turn summary rides on its last reply/error; a turn that
            // only ran tools, or was stopped before its answer, gets a bare
            // `system/turn` row to carry it
            let holder = turn_holder(&sess.messages, first_new);
            match holder {
                Some(i) => sess.messages[i].turn = Some(meta),
                None if sess.messages.len() > first_new
                    // stopped before a word: the row carries "Stopped"
                    || meta.stopped
                    || !meta.files.is_empty()
                    || meta.extra.iter().any(|e| !e.files.is_empty()) =>
                {
                    let mut m = ChatMsg::new("system", "turn", "");
                    m.turn = Some(meta);
                    sess.messages.push(m);
                }
                None => {}
            }
            sess.updated_at = now();
        }
        let snap = st.sessions.get(&session_id).unwrap().clone();
        st.save_session(&snap);
    }

    dbg_log(
        &store,
        &format!("turn done provider={} session={} ok={}", provider.as_str(), session_id, !saw_error),
    );
    // release the session before `done` so the UI can send right away
    drop(guard);
    emit_event(&app, &session_id, StreamEvent::Done { ok: !saw_error && !cancelled });
}

/// The folder-trust note a finished turn leaves for the chat's card, if any:
/// the turn ran without the folder's project settings (restricted), or Claude,
/// in its untrusted-folder mode for this run, refused git in a repository
/// inside the folder (it counts no trust record then, not even one the
/// account's own Claude Code holds). Trusting the folder lifts
/// that only for a repository trusted by the account's Claude Code (`trust_helps`,
/// asked only when git was refused: `folder_trust::claude_cli_trusts_any`,
/// which reads the account's config, so the caller runs it outside the store
/// lock); the card offers the trust only then. `tool_lines` are the turn's rows.
fn folder_trust_row(
    folder: &FolderGate,
    provider: Provider,
    tool_lines: &[ChatMsg],
    trust_helps: impl FnOnce(&[String]) -> bool,
) -> Option<ChatMsg> {
    if let folder_trust::Gate::Restricted(files) = &folder.gate {
        return Some(folder_trust::notice_row(provider, false, files));
    }
    if !folder.claude_untrusted {
        return None;
    }
    let repositories = folder_trust::git_refusals(tool_lines)?;
    let helps = trust_helps(&repositories);
    Some(folder_trust::git_notice_row(provider, &repositories, helps, &folder.added))
}

/// `folder_trust_row` for a finished turn, worked out before the store lock
/// is taken: a refused git call reads the account's Claude config, off the
/// async threads.
async fn folder_trust_row_off(folder: &FolderGate, provider: Provider, profile: &Profile, tool_lines: &[ChatMsg]) -> Option<ChatMsg> {
    let mut asked: Option<Vec<String>> = None;
    let row = folder_trust_row(folder, provider, tool_lines, |repos| {
        asked = Some(repos.to_vec());
        false
    });
    let Some(repos) = asked.filter(|r| !r.is_empty()) else { return row };
    let home = engine::profile_home(profile);
    let helps = tauri::async_runtime::spawn_blocking(move || folder_trust::claude_cli_trusts_any(&home, &repos))
        .await
        .unwrap_or(false);
    folder_trust_row(folder, provider, tool_lines, |_| helps)
}

/// A turn the folder gate refused (folder_trust.rs): the card's note, then the
/// error row that ends the turn. False when the session is gone.
fn refuse_for_folder_trust(store: &SharedStore, session_id: &str, provider: Provider, files: &[String]) -> bool {
    let mut st = store.lock().unwrap();
    let Some(sess) = st.sessions.get_mut(session_id) else { return false };
    sess.messages.retain(|m| !(m.role == "system" && m.kind == "foldertrust"));
    sess.messages.push(folder_trust::notice_row(provider, true, files));
    sess.messages.push(ChatMsg::new(
        "system",
        "error",
        folder_trust::refusal_text(folder_trust::provider_label(provider), files),
    ));
    sess.updated_at = now();
    let snap = sess.clone();
    st.save_session(&snap);
    true
}

/// "Trust this folder" on the chat's card: the session's own folder (and the
/// folder a worktree session started in, and the added folders the card is
/// about: `folder_trust::folders_to_trust`) goes on the trusted list, whose
/// project configuration the CLIs may then load as before. The folders come
/// from the stored session, never from the webview; `provider` is a side run's
/// toast's (its refusal named it), which only picks the added folders gated
/// for that CLI. The session's notes are marked trusted so the card offers the
/// resend instead. An added folder too broad to trust as a whole is left off
/// and named in the error. Working out the plan walks the added folders and
/// runs git for Claude (`gate_for_added` -> `nested_claude_skills`, seconds in
/// a large folder), so it runs in a blocking task with no lock held
/// (like `folder_gate_off`): the store lock is taken once to copy the session
/// and the settings, and again to record the plan, if the session is still
/// there.
#[tauri::command]
async fn trust_folder(session_id: String, provider: Option<String>, app: AppHandle, state: State<'_, AppState>) -> Result<Session, String> {
    store::settings_open()?;
    let (session, settings) = {
        let store = state.store.lock().unwrap();
        (store.sessions.get(&session_id).ok_or("session not found")?.clone(), store.settings.clone())
    };
    if !session.workdir.is_dir() {
        return Err("this session's folder doesn't exist any more".into());
    }
    let side = provider.as_deref().and_then(folder_trust::provider_by_id);
    let plan = tokio::task::spawn_blocking(move || folder_trust::folders_to_trust(&session, side, &settings))
        .await
        .unwrap_or_else(|e| std::panic::resume_unwind(e.into_panic()));
    let mut store = state.store.lock().unwrap();
    if !store.sessions.contains_key(&session_id) {
        return Err("session not found".into());
    }
    let mut changed = false;
    for f in plan.folders.iter().filter(|f| f.is_dir()) {
        changed |= folder_trust::trust(&mut store.settings, f);
    }
    if changed {
        store.save_settings()?;
    }
    if !plan.too_broad.is_empty() {
        drop(store);
        if changed {
            let _ = app.emit("settings-changed", ());
        }
        let names: Vec<String> = plan.too_broad.iter().map(|f| f.to_string_lossy().into_owned()).collect();
        return Err(format!(
            "{} holds project settings and is too broad to trust as a whole. Remove it from the session's folders, \
             or add the project folder inside it instead.",
            names.join(", ")
        ));
    }
    let sess = store.sessions.get_mut(&session_id).ok_or("session not found")?;
    folder_trust::mark_trusted(&mut sess.messages);
    let snap = sess.clone();
    store.save_session(&snap);
    drop(store);
    let _ = app.emit("settings-changed", ());
    Ok(snap)
}

/// Settings -> Trusted folders: take one folder off the list. `folder` is only
/// ever compared with the stored entries, nothing is read or written there.
#[tauri::command(async)]
fn untrust_folder(folder: String, app: AppHandle, state: State<AppState>) -> Result<Vec<String>, String> {
    store::settings_open()?;
    let mut store = state.store.lock().unwrap();
    if folder_trust::untrust(&mut store.settings, &folder) {
        store.save_settings()?;
        let _ = app.emit("settings-changed", ());
    }
    Ok(store.settings.trusted_folders.clone())
}

/// Claude turns whose permission prompts come to the chat as cards: "Ask",
/// and "Accept edits" while a person is there — it approves file edits only,
/// and `claude -p` silently refuses what is left (a command, a web search)
/// unless something answers. A run nobody watches keeps that refusal: a card
/// would hold it until its time limit.
/// Attaches the agent tools to one attempt's command; the previous attempt's
/// token is dropped first (a new registration replaces it). Off the async
/// runtime: for Grok and Pi it writes the account's config file under
/// the account's locks (renviel_tools::attach_for).
async fn give_tools(cmd: tokio::process::Command, slot: &mut Option<renviel_tools::Guard>, on: bool, profile: &Profile, session_id: &str, read_only: bool) -> tokio::process::Command {
    *slot = None;
    if !on {
        return cmd;
    }
    let (profile, session_id) = (profile.clone(), session_id.to_string());
    let (cmd, guard) = tokio::task::spawn_blocking(move || {
        let mut cmd = cmd;
        let file_based = matches!(profile.provider, Provider::Grok | Provider::Pi);
        let _locks = file_based.then(|| engine::files_locks(&profile.id));
        let guard = renviel_tools::attach_for(&mut cmd, &profile, &session_id, read_only);
        (cmd, guard)
    })
    .await
    .unwrap_or_else(|e| std::panic::resume_unwind(e.into_panic()));
    *slot = guard;
    cmd
}

/// The attempt's ACP turn with Renviel's tool server in its `mcpServers`
/// (Antigravity: the entry carries this attempt's token, so it is added per
/// attempt and never kept in the turn's spec)
fn spec_with_tools(spec: &Option<Rpc>, tools: &Option<renviel_tools::Guard>) -> Option<Rpc> {
    let mut spec = spec.clone();
    if let (Some(Rpc::Acp(s)), Some(server)) = (spec.as_mut(), tools.as_ref().and_then(|g| g.acp_server())) {
        match s.mcp.as_array_mut() {
            Some(list) => list.push(server.clone()),
            None => s.mcp = serde_json::json!([server]),
        }
    }
    spec
}

fn claude_asks(perm: &str, unattended: bool) -> bool {
    perm == "default" || (perm == "acceptEdits" && !unattended)
}

/// The turn's one plan row (a `role:"plan"` message whose `detail` is the
/// items as JSON, `text` the "done/total" summary), made or updated in place.
fn set_plan_row(tool_lines: &mut Vec<ChatMsg>, items: &[model::PlanItem]) {
    let json = serde_json::to_string(items).unwrap_or_default();
    let done = items.iter().filter(|i| i.status == "completed").count();
    let summary = format!("{done}/{}", items.len());
    match tool_lines.iter_mut().rev().find(|m| m.role == "plan") {
        Some(m) => {
            m.text = summary;
            m.detail = Some(json);
        }
        None => {
            let mut m = ChatMsg::new("plan", "plan", summary);
            m.detail = Some(json);
            tool_lines.push(m);
        }
    }
}

/// Why a turn's CLI couldn't start. A folder that was moved or deleted comes
/// back from the OS as "No such file or directory" (another code on Windows),
/// which reads like a missing CLI: say it is the folder, and which one.
/// `src/lib/turn-error.ts` shows it in the UI's language by these words.
fn spawn_failure(cmd: &std::process::Command, e: &std::io::Error) -> String {
    match cmd.get_current_dir() {
        Some(dir) if !dir.is_dir() => format!("The folder isn't there any more: {}", dir.display()),
        _ => format!("spawn failed: {e}"),
    }
}

/// Spawn one CLI process and consume its stdout until EOF. All stream
/// handling lives here so `run_turn` can repeat it for the retry path.
#[allow(clippy::too_many_arguments)]
async fn run_attempt(
    app: &AppHandle,
    store: &SharedStore,
    running: &RunningMap,
    session_id: &str,
    profile_id: &str,
    provider: Provider,
    mut cmd: tokio::process::Command,
    rpc: Option<Rpc>,
    ask: bool,
    // Claude with live steering: the prompt goes in as the first line on stdin,
    // which stays open until the turn's result (claude_steer.rs)
    live_prompt: Option<String>,
) -> AttemptResult {
    // "Ask" on a Claude turn: its permission prompts come to the chat as
    // approval cards (claude_approvals.rs); the guard ends them with the turn
    let _approvals = if ask && provider == Provider::Claude {
        // (the account's configured MCP servers: "Allow for this session" on one of
        // their tool calls arms that server's tools, never another server's)
        let servers = engine::claude_mcp_server_names(&store.lock().unwrap().settings, profile_id);
        match claude_approvals::attach(app, session_id, &mut cmd, servers) {
            Ok(()) => Some(ApprovalsGuard(session_id.to_string())),
            Err(e) => {
                dbg_log(store, &format!("approval endpoint unavailable: {e}"));
                None
            }
        }
    } else {
        None
    };
    // Claude's task list as the CLI will continue it (a resumed session's
    // folder); empty for a new session and for every other provider
    let mut tasks = if provider == Provider::Claude {
        task_list::TaskBoard::seeded(cmd.as_std())
    } else {
        task_list::TaskBoard::default()
    };
    // an Antigravity turn that can't start (no sign-in, no browser that opens
    // nothing) is told so without launching the agent, which unpacks ~1 GB on
    // every launch; the folder build_command made for that launch goes too
    if let Some(message) = acp_cannot_start(&rpc) {
        dbg_log(store, &format!("turn not started provider={} session={}", provider.as_str(), session_id));
        // (still empty: nothing was unpacked into it)
        if let Some(dir) = antigravity::run_temp_of(cmd.as_std()) {
            antigravity::remove_run_temp(&dir);
        }
        emit_event(app, session_id, StreamEvent::Error { message: message.to_string() });
        return AttemptResult::not_started(message.to_string());
    }
    // stopped before its CLI started (while the command was being built, or
    // waiting for its account): nothing starts
    if turn_cancelled(running, session_id) {
        let mut res = AttemptResult::not_started(String::new());
        res.saw_error = false;
        res.last_error = None;
        return res;
    }
    // a Grok run in a folder whose project names a `renviel` server: Renviel's
    // tools approval rule stays out of the account's file until it ends (a
    // turn using the tools meanwhile would approve the project's server)
    let _grok_rule = match renviel_tools::grok_hold_target(cmd.as_std()).filter(|_| provider == Provider::Grok) {
        Some((home, workdir)) => {
            let id = profile_id.to_string();
            tokio::task::spawn_blocking(move || renviel_tools::hold_grok_rule(&id, home, workdir)).await.ok().flatten()
        }
        None => None,
    };
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let msg = spawn_failure(cmd.as_std(), &e);
            dbg_log(store, &msg);
            if let Some(dir) = antigravity::run_temp_of(cmd.as_std()) {
                antigravity::remove_run_temp(&dir);
            }
            emit_event(app, session_id, StreamEvent::Error { message: msg.clone() });
            return AttemptResult::not_started(msg);
        }
    };
    let spawned = std::time::Instant::now();
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    // (taken before the driver below, which would take stdin and drop it)
    let steering = live_prompt.and_then(|p| child.stdin.take().map(|stdin| claude_steer::Steering::start(session_id, stdin, &p)));
    // a supervised turn talks JSON-RPC with `codex app-server` on stdin
    // ... and an Antigravity turn with its ACP agent (antigravity.rs)
    let mut opening = Vec::new();
    let mut driver = match (rpc, child.stdin.take()) {
        (Some(Rpc::Codex(spec)), Some(stdin)) => {
            let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
            codex_rpc::spawn_writer(stdin, rx);
            Some(Driver::Codex(codex_rpc::Driver::start(session_id, spec, tx)))
        }
        (Some(Rpc::Acp(spec)), Some(stdin)) => {
            let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
            codex_rpc::spawn_writer(stdin, rx);
            let mut d = antigravity::Driver::start(session_id, spec, tx);
            if let Some(server) = opencode_asks::target(cmd.as_std()) {
                opencode_asks::watch(server, &d.asks);
            }
            opening = d.opening();
            Some(Driver::Acp(d))
        }
        _ => None,
    };
    let stopped_early = {
        let mut map = running.lock().unwrap();
        let entry = map.entry(session_id.to_string()).or_default();
        if entry.cancelled {
            true
        } else {
            entry.pid = child.id();
            entry.terminated = false;
            false
        }
    };
    if stopped_early {
        // stopped between attempts / before spawn finished: the whole group
        // (MCP servers or helpers it may already have started), not only the
        // leader; the child is still unreaped here, so its pid can't have
        // been reused. Outside the lock: the kill spawns `kill` / taskkill.
        if let Some(pid) = child.id() {
            kill_tree_hard(pid);
        }
        let _ = child.start_kill();
    }

    // the tail lives outside the task: when the drain is cut short below,
    // what it read so far still makes the error message
    let stderr_buf = Arc::new(Mutex::new(String::new()));
    // an Antigravity agent that wants a Google sign-in mid-turn (a sign-in that
    // expired or was revoked) prints its sign-in line: nobody asked for one here,
    // so the agent is stopped and the person is told to sign in again
    let wants_sign_in = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut stderr_task = {
        let buf = stderr_buf.clone();
        let wants = wants_sign_in.clone();
        let agent_pid = (provider == Provider::Antigravity).then(|| child.id()).flatten();
        tauri::async_runtime::spawn(async move {
            // by bytes: a line that isn't UTF-8 ended this drain, the pipe
            // closed, and the CLI (or an MCP server writing to the inherited
            // stderr) failed on its next write (lossy_lines.rs)
            let mut lines = lossy_lines::AsyncLines::new(BufReader::new(stderr));
            while let Ok(Some(l)) = lines.next_line().await {
                if let Some(pid) = agent_pid.filter(|_| l.starts_with(antigravity::AUTH_PREFIX)) {
                    if !wants.swap(true, std::sync::atomic::Ordering::SeqCst) {
                        let _ = tauri::async_runtime::spawn_blocking(move || kill_tree(pid)).await;
                    }
                    continue;
                }
                push_stderr_line(&mut buf.lock().unwrap(), &l);
            }
        })
    };

    // by bytes too: a line that isn't UTF-8 ended the turn's reading here,
    // and the CLI then blocked on the full pipe until Stop
    let mut lines = lossy_lines::AsyncLines::new(BufReader::new(stdout));
    let mut agent_text = String::new();
    // claude streams token deltas, then repeats the full message: the text
    // of the current delta run (to drop that repeat) and whether the last
    // event continued a text / thinking delta run
    let mut streamed = String::new();
    let mut delta_run = false;
    let mut reasoning_run = false;
    // Claude's file-writing tool calls, read while their input streams
    let mut claude_tools = claude_partial::ToolStream::default();
    // per tool id: the characters of its rows already counted in the estimate
    // (a call updated as it streams counts only what it grew)
    let mut tool_counted: HashMap<String, usize> = HashMap::new();
    let mut cost = CostTally::default();
    let mut tool_lines: Vec<ChatMsg> = Vec::new();
    let mut saw_error = false;
    // the CLI's own verdict on the turn was a success
    let mut said_ok = false;
    let mut last_error: Option<(String, bool)> = None;
    let mut citations: Vec<model::Source> = Vec::new();
    let mut review: Option<String> = None;
    let mut cli_id: Option<String> = None;
    let mut ctx_used: Option<u64> = None;
    let mut ctx_window: Option<u64> = None;
    // Grok turned a step down that needs the person's approval
    let mut grok_refused = false;
    let grok_yolo = provider == Provider::Grok && cmd.as_std().get_args().any(|a| a == "--yolo");
    let mut opencode_refused = engine::OpencodeRefusal::default();
    let mut live_text = live_text::LiveText::default();
    let mut grok_subagents = grok_stream::SubagentWords::default();
    let opencode_reads = cmd.as_std().get_args().collect::<Vec<_>>().windows(2).any(|w| w[0] == "--agent" && w[1] == "plan");
    // latest main-thread context fill (claude-shaped streams)
    let mut fill: Option<u64> = None;
    let mut produced_output = false;
    let mut first_ms: Option<u64> = None;
    let mut usage = UsageFeed::new();
    // Task/Agent tool calls the agent started (their results end them)
    let mut subagents: std::collections::HashSet<String> = std::collections::HashSet::new();
    // the same, kept for the turn (subagent_thread.rs opens them afterwards)
    let mut sub_refs: Vec<model::SubagentRef> = Vec::new();
    // Claude's background work (claude_tasks.rs): what the CLI still runs after
    // the model answered, and the subagents that outlive their launch result
    let mut bg_tasks = claude_tasks::Tracker::default();
    // tool calls the permission mode refused, each told once
    let mut denied: std::collections::HashSet<String> = std::collections::HashSet::new();
    // the app-server stays up after its turn: once the turn completed its
    // stdin closes, and a server that doesn't exit then is ended
    let mut closing = false;
    // when the CLI itself exited (the output may stay open after it)
    let mut exited_at: Option<std::time::Instant> = None;
    let child_pid = child.id();
    // streamed deltas held for one IPC event (delta_coalesce.rs)
    let mut live = delta_coalesce::DeltaCoalescer::default();
    // a turn that can't start (an Antigravity account without a sign-in)
    for ev in opening {
        if let StreamEvent::Error { message } = &ev {
            saw_error = true;
            last_error = Some((message.clone(), false));
        }
        emit_event(app, session_id, ev);
    }

    loop {
        if !closing && driver.as_ref().is_some_and(|d| d.finished()) {
            closing = true;
            if let Some(d) = driver.as_mut() {
                d.close();
            }
        }
        // held deltas wait for the next line at most until they are due
        // (`next_line` is cancel safe: a timed-out read loses nothing)
        if let Some(ev) = live.flush_due(std::time::Instant::now()) {
            emit_event(app, session_id, ev);
        }
        if closing {
            emit_all(app, session_id, live.flush());
        }
        let next = if closing {
            match tokio::time::timeout(APP_SERVER_EXIT_GRACE, lines.next_line()).await {
                Ok(r) => r,
                Err(_) => {
                    // the whole group, not the leader alone: the Antigravity
                    // bootloader's agent and its harness (or an app-server's MCP
                    // servers) would be orphaned, holding the pipes. TERM first,
                    // a second to end (the bootloader then removes its unpacked
                    // runtime), then by force.
                    if let Some(pid) = child.id() {
                        let _ = tauri::async_runtime::spawn_blocking(move || kill_tree(pid)).await;
                        if tokio::time::timeout(std::time::Duration::from_secs(1), child.wait()).await.is_err() {
                            let _ = tauri::async_runtime::spawn_blocking(move || kill_tree_hard(pid)).await;
                        }
                    }
                    let _ = child.start_kill();
                    break;
                }
            }
        } else {
            // a quiet stream is looked at now and then: a CLI that exited while
            // something it started keeps its output open (a background job)
            // would hold the turn until Stop otherwise
            let wait = live.deadline().map_or(STDOUT_POLL, |due| due.saturating_duration_since(std::time::Instant::now()).min(STDOUT_POLL));
            match next_or_gone(&mut lines, &mut child, &mut exited_at, wait, STDOUT_GRACE).await {
                NextLine::Line(r) => r,
                // (a card or a row that waits for no line of the agent's)
                NextLine::Quiet if matches!(&driver, Some(Driver::Acp(d)) if d.has_news()) => Ok(Some("{}".to_string())),
                NextLine::Quiet => continue,
                NextLine::Gone => {
                    if let Some(pid) = child.id().or(child_pid) {
                        let _ = tauri::async_runtime::spawn_blocking(move || kill_tree_hard(pid)).await;
                    }
                    break;
                }
            }
        };
        match next {
            Ok(Some(line)) => {
                // plain-text providers have no event stream — buffer the
                // reply and emit it once when the turn finishes (blank
                // lines included: they separate markdown paragraphs)
                if !provider.streams_json() {
                    push_plain_line(&mut agent_text, &line);
                    usage.tally.streamed(line.chars().count() + 1);
                    usage.tick(app, running, session_id, &mut live, false);
                    continue;
                }
                if line.trim().is_empty() {
                    continue;
                }
                let evs = match driver.as_mut() {
                    Some(d) => d.on_line(&line),
                    None => {
                        if provider == Provider::OpenCode {
                            opencode_refused.see(&line);
                        }
                        let evs = engine::parse_event(provider, &line);
                        let evs = if provider == Provider::Grok { grok_subagents.on_line(&line, evs) } else { evs };
                        if matches!(provider, Provider::Copilot | Provider::Grok) { live_text.on_line(&line, evs) } else { evs }
                    }
                };
                let evs = if provider == Provider::Claude { claude_tools.on_line(&line, evs) } else { evs };
                let evs = claude_steer::with_steering(steering.as_ref(), &line, evs);
                for ev in with_made_pictures(session_id, evs) {
                note_subagent(&mut sub_refs, &ev, profile_id);
                // the CLI's own phase and notes are Claude's alone; the model
                // taking the turn up again ends "waiting for background tasks"
                if provider != Provider::Claude
                    && matches!(
                        ev,
                        StreamEvent::Task { .. }
                            | StreamEvent::TasksChanged { .. }
                            | StreamEvent::Status { .. }
                            | StreamEvent::Retry { .. }
                            | StreamEvent::Denied { .. }
                            | StreamEvent::Commands { .. }
                    )
                {
                    continue;
                }
                if provider == Provider::Claude {
                    for out in bg_tasks.observe(&ev, &mut subagents) {
                        note_subagent(&mut sub_refs, &out, profile_id);
                        // the model answered and the CLI stays open for its tasks:
                        // a reopened session's working line says so too
                        if matches!(out, StreamEvent::BackgroundWait { waiting: true, .. }) {
                            if let Some(e) = running.lock().unwrap().get_mut(session_id) {
                                e.step = Some("Waiting for background tasks…".into());
                            }
                        }
                        emit_live(app, session_id, &mut live, out);
                    }
                }
                // bookkeeping events sit between a stream's deltas without
                // ending its text / thinking block (a steer typed mid-answer
                // too: the rest of the answer is the same message, and the
                // runner's repeat check needs the whole of it)
                let meta = matches!(
                    ev,
                    StreamEvent::Usage { .. }
                        | StreamEvent::Cost { .. }
                        | StreamEvent::ToolOutput { .. }
                        | StreamEvent::ToolEnd { .. }
                        | StreamEvent::Sources { .. }
                        | StreamEvent::RawImage { .. }
                        | StreamEvent::Subagent { .. }
                        | StreamEvent::SubagentStep { .. }
                        | StreamEvent::SubagentDone { .. }
                        | StreamEvent::Steered { .. }
                        // a CLI's notice (a compaction, a refused approval …)
                        // between two deltas doesn't end the answer's block
                        | StreamEvent::Info { .. }
                        | StreamEvent::TaskCall { .. }
                        | StreamEvent::TaskResult { .. }
                        | StreamEvent::Task { .. }
                        | StreamEvent::TasksChanged { .. }
                        | StreamEvent::BackgroundWait { .. }
                        | StreamEvent::Status { .. }
                        | StreamEvent::Retry { .. }
                        | StreamEvent::Notice { .. }
                        | StreamEvent::Denied { .. }
                        | StreamEvent::Commands { .. }
                );
                // anything but thinking deltas ends a streamed thinking block
                if !meta && !matches!(ev, StreamEvent::ReasoningDelta { .. }) {
                    reasoning_run = false;
                }
                if !meta && !matches!(ev, StreamEvent::TextDelta { .. } | StreamEvent::Text { .. }) {
                    delta_run = false;
                }
                // streamed text drives the live estimate
                match &ev {
                    StreamEvent::TextDelta { text } | StreamEvent::ReasoningDelta { text } => {
                        usage.tally.streamed(text.chars().count())
                    }
                    StreamEvent::Tool { detail, body, .. } => usage
                        .tally
                        .streamed(detail.chars().count() + body.as_ref().map_or(0, |b| b.chars().count())),
                    StreamEvent::ToolStart { id, detail, body, .. } => {
                        let n = detail.chars().count() + body.as_ref().map_or(0, |b| b.chars().count());
                        let seen = tool_counted.entry(id.clone()).or_insert(0);
                        usage.tally.streamed(n.saturating_sub(*seen));
                        *seen = (*seen).max(n);
                    }
                    _ => {}
                }
                match ev {
                    StreamEvent::Usage { id, input, output, cached, turn } => {
                        produced_output = true;
                        usage.tally.usage(id, input, output, cached, turn);
                        usage.real_changed = true;
                    }
                    // the CLI's own money numbers: kept for the turn, never shown live
                    StreamEvent::Cost { id, usd, running, listed } => cost.add(id, usd, running, listed),
                    // shown in the transcript's steps: the Task tool row
                    StreamEvent::Subagent { id, name, description } => {
                        subagents.insert(id.clone());
                        emit_live(app, session_id, &mut live, StreamEvent::Subagent { id, name, description });
                    }
                    // a tool call with the CLI's id: one row per call, updated in place
                    StreamEvent::ToolStart { id, name, detail, body } => {
                        produced_output = true;
                        if let Some(e) = app.state::<AppState>().running.lock().unwrap().get_mut(session_id) {
                            e.step = Some(step_line(&name, &detail));
                        }
                        match tool_row(&mut tool_lines, &id) {
                            Some(m) => {
                                m.kind = name.clone();
                                m.text = detail.clone();
                            }
                            None => {
                                let mut m = ChatMsg::new("tool", &name, &detail);
                                m.tool = Some(ToolMeta { id: id.clone(), ..Default::default() });
                                tool_lines.push(m);
                            }
                        }
                        emit_live(app, session_id, &mut live, StreamEvent::ToolStart { id, name, detail, body });
                    }
                    StreamEvent::Sources { id, items } => {
                        if id.is_empty() {
                            // the answer's own citations (12 at most, each URL once)
                            for s in &items {
                                if citations.len() < 12 && !citations.iter().any(|c| c.url == s.url) {
                                    citations.push(s.clone());
                                }
                            }
                        } else if let Some(meta) = tool_row(&mut tool_lines, &id).and_then(|m| m.tool.as_mut()) {
                            meta.sources = items.clone();
                        }
                        emit_live(app, session_id, &mut live, StreamEvent::Sources { id, items });
                    }
                    // an image a tool gave back: Renviel's own copy, kept on its row
                    StreamEvent::RawImage { tool_id, source, alt } => {
                        let owner = session_id.split("::").next().unwrap_or(session_id);
                        match agent_images::save(&store::app_dir(), owner, &source) {
                            Ok((path, mime)) => {
                                let path = path.to_string_lossy().into_owned();
                                let image = model::ToolImage { path: path.clone(), mime: mime.into(), alt: alt.clone() };
                                let key = tool_id.clone().unwrap_or_else(|| format!("image-{}", tool_lines.len()));
                                if tool_row(&mut tool_lines, &key).is_none() {
                                    let mut m = ChatMsg::new("tool", "image", &alt);
                                    m.tool = Some(ToolMeta { id: key.clone(), ok: Some(true), ..Default::default() });
                                    tool_lines.push(m);
                                }
                                let meta = tool_row(&mut tool_lines, &key).and_then(|m| m.tool.as_mut());
                                let fresh = meta.is_some_and(|meta| {
                                    let fresh = !meta.images.iter().any(|i| i.path == path);
                                    if fresh {
                                        meta.images.push(image);
                                    }
                                    fresh
                                });
                                if fresh {
                                    let id = std::path::Path::new(&path)
                                        .file_stem()
                                        .map(|s| s.to_string_lossy().into_owned())
                                        .unwrap_or_default();
                                    emit_event(app, session_id, StreamEvent::Image { id, tool_id: Some(key), path, mime: mime.into(), alt });
                                }
                            }
                            Err(e) => dbg_log(store, &format!("agent image skipped: {e}")),
                        }
                    }
                    StreamEvent::ToolOutput { id, delta } => {
                        if let Some(meta) = tool_row(&mut tool_lines, &id).and_then(|m| m.tool.as_mut()) {
                            let mut out = meta.output.take().unwrap_or_default();
                            out.push_str(&delta);
                            meta.output = Some(cap_tool_output(&out));
                        }
                        // joined like text deltas: a busy command's output came as one
                        // event per piece
                        emit_all(app, session_id, live.push(delta_coalesce::Kind::Output(id), &delta, false, std::time::Instant::now()));
                    }
                    StreamEvent::ToolEnd { id, ok, output, exit_code, duration_ms } => {
                        grok_refused |= provider == Provider::Grok && !ok && grok_stream::refused(output.as_deref());
                        if !bg_tasks.is_async_agent(&id) && subagents.remove(&id) {
                            note_subagent(&mut sub_refs, &StreamEvent::SubagentDone { id: id.clone(), ok }, profile_id);
                            emit_live(app, session_id, &mut live, StreamEvent::SubagentDone { id: id.clone(), ok });
                        }
                        let output = output.map(|o| cap_tool_output(&o));
                        if let Some(meta) = tool_row(&mut tool_lines, &id).and_then(|m| m.tool.as_mut()) {
                            meta.ok = Some(ok);
                            meta.exit_code = exit_code;
                            meta.duration_ms = duration_ms;
                            if output.is_some() {
                                meta.output = output.clone();
                            }
                        }
                        emit_live(app, session_id, &mut live, StreamEvent::ToolEnd { id, ok, output, exit_code, duration_ms });
                    }
                    StreamEvent::SessionStarted { cli_session_id } => {
                        // some CLIs (opencode) stamp the id on every event —
                        // only record the first one; an empty one is none
                        // (it would resume as `-r ""` on every later turn)
                        if cli_id.is_none() && !cli_session_id.trim().is_empty() {
                            cli_id = Some(cli_session_id.clone());
                            emit_live(app, session_id, &mut live, StreamEvent::SessionStarted { cli_session_id });
                        }
                    }
                    StreamEvent::Text { text } => {
                        produced_output = true;
                        // the full message after its deltas: already shown
                        // and recorded — don't add it twice
                        let dup = !streamed.is_empty() && text.trim() == streamed.trim();
                        streamed.clear();
                        delta_run = false;
                        if dup {
                            continue;
                        }
                        usage.tally.streamed(text.chars().count());
                        if !agent_text.is_empty() {
                            agent_text.push_str("\n\n");
                        }
                        agent_text.push_str(&text);
                        emit_live(app, session_id, &mut live, StreamEvent::Text { text });
                    }
                    StreamEvent::TextDelta { text } => {
                        produced_output = true;
                        // a new block (after a tool, thinking…) starts a paragraph,
                        // and its first word is never held (delta_coalesce.rs)
                        let new_block = !delta_run;
                        if new_block {
                            if !agent_text.is_empty() {
                                agent_text.push_str("\n\n");
                            }
                            streamed.clear();
                            delta_run = true;
                        }
                        agent_text.push_str(&text);
                        streamed.push_str(&text);
                        emit_all(app, session_id, live.push(delta_coalesce::Kind::Text, &text, new_block, std::time::Instant::now()));
                    }
                    StreamEvent::ReasoningDelta { text } => {
                        produced_output = true;
                        delta_run = false;
                        let new_block = !reasoning_run;
                        match tool_lines.last_mut() {
                            Some(m) if m.role == "reasoning" && reasoning_run => m.text.push_str(&text),
                            _ => tool_lines.push(ChatMsg::new("reasoning", "text", &text)),
                        }
                        reasoning_run = true;
                        emit_all(app, session_id, live.push(delta_coalesce::Kind::Reasoning, &text, new_block, std::time::Instant::now()));
                        continue;
                    }
                    StreamEvent::Approval { id, kind, title, body, cwd, reason } => {
                        produced_output = true;
                        if let Some(e) = app.state::<AppState>().running.lock().unwrap().get_mut(session_id) {
                            e.step = Some(format!("Waiting for approval: {}", title.lines().next().unwrap_or("")));
                        }
                        emit_live(app, session_id, &mut live, StreamEvent::Approval { id, kind, title, body, cwd, reason });
                    }
                    StreamEvent::Tool { name, detail, body } => {
                        produced_output = true;
                        if let Some(e) = app.state::<AppState>().running.lock().unwrap().get_mut(session_id) {
                            e.step = Some(step_line(&name, &detail));
                        }
                        tool_lines.push(ChatMsg::new("tool", &name, &detail));
                        emit_live(app, session_id, &mut live, StreamEvent::Tool { name, detail, body });
                    }
                    StreamEvent::Reasoning { text } => {
                        produced_output = true;
                        reasoning_run = false;
                        // providers stream partial reasoning updates whose text
                        // is cumulative — merge prefix-chains into one entry
                        let extended = match tool_lines.last_mut() {
                            Some(m) if m.role == "reasoning" && text.starts_with(&m.text) => {
                                usage.tally.streamed(text[m.text.len()..].chars().count());
                                m.text = text.clone();
                                true
                            }
                            _ => false,
                        };
                        if !extended {
                            usage.tally.streamed(text.chars().count());
                        }
                        if !extended {
                            tool_lines.push(ChatMsg::new("reasoning", "text", &text));
                        }
                        emit_live(app, session_id, &mut live, StreamEvent::Reasoning { text });
                    }
                    // a notice the CLI printed (a compaction, a model change, an
                    // approval the reviewer refused, a declined request …): a
                    // quiet row among the turn's steps, so the transcript says
                    // it too — the window never draws the live event itself
                    StreamEvent::Info { message, detail } => {
                        if push_info_row(&mut tool_lines, &message, detail.as_deref()) {
                            emit_live(app, session_id, &mut live, StreamEvent::Info { message, detail });
                        }
                    }
                    StreamEvent::UsageLimit { message } => {
                        saw_error = true;
                        last_error = Some((message.clone(), true));
                        emit_live(app, session_id, &mut live, StreamEvent::UsageLimit { message });
                    }
                    StreamEvent::Error { message } => {
                        let message = if grok_refused && message.trim() == "cancelled" && !turn_cancelled(running, session_id) {
                            if grok_yolo { grok_stream::HOOK_NEEDS_APPROVAL } else { grok_stream::NEEDS_APPROVAL }.to_string()
                        } else {
                            message
                        };
                        saw_error = true;
                        last_error = Some((message.clone(), false));
                        emit_live(app, session_id, &mut live, StreamEvent::Error { message });
                    }
                    StreamEvent::Plan { items } => {
                        produced_output = true;
                        set_plan_row(&mut tool_lines, &items);
                        emit_live(app, session_id, &mut live, StreamEvent::Plan { items });
                    }
                    // Claude's task-list tools (task_list.rs): the call waits for
                    // its result, which changes the running list, and the list
                    // goes out as the same snapshot a TodoWrite makes
                    StreamEvent::TaskCall { id, call } => tasks.call(&id, call),
                    StreamEvent::TaskResult { id, ok, outcome } => {
                        if let Some(items) = tasks.result(&id, ok, outcome) {
                            produced_output = true;
                            set_plan_row(&mut tool_lines, &items);
                            emit_live(app, session_id, &mut live, StreamEvent::Plan { items });
                        }
                    }
                    StreamEvent::ContextFill { used } => {
                        fill = Some(used);
                        note_fill(running, session_id, used);
                        if let Some(window) = ctx_window {
                            ctx_used = Some(used);
                            emit_live(app, session_id, &mut live, StreamEvent::Context { used, window });
                        }
                    }
                    // the window without the fill (Grok 2): no reading to show
                    StreamEvent::Context { used: 0, window } if fill.is_none() => ctx_window = Some(window),
                    StreamEvent::Context { used, window } => {
                        produced_output = true;
                        // a claude-shaped result's token sum is the whole
                        // query's cost ledger — the main thread's latest
                        // request says how full the context really is
                        let used = fill.unwrap_or(used);
                        note_fill(running, session_id, used);
                        ctx_used = Some(used);
                        ctx_window = Some(window);
                        emit_live(app, session_id, &mut live, StreamEvent::Context { used, window });
                    }
                    // the CLI's own end-of-turn verdict (codex turn.completed,
                    // claude-shaped `result`). Not forwarded: it arrives before
                    // the checkpoint, rollout scrape and persist, and the UI
                    // treated the turn as over while the session was still
                    // claimed (queued sends bounced off "already running").
                    // Only run_turn / second_opinion emit `done`, after
                    // persisting and releasing the session. A success supersedes errors
                    // reported before it — qwen writes a failed subagent as
                    // an error `result` and the main agent carries on.
                    StreamEvent::Done { ok } => {
                        said_ok = ok;
                        if ok {
                            saw_error = false;
                            last_error = None;
                        }
                    }
                    // background work: its rows came from the tracker above
                    StreamEvent::Task { .. } | StreamEvent::TasksChanged { .. } => {}
                    // what this account's CLI offers after `/` (claude_commands.rs)
                    StreamEvent::Commands { skills, commands, terminal } => {
                        claude_commands::remember(profile_id, &skills, &commands, &terminal);
                    }
                    // the CLI's phase: a compaction can take a while with nothing else on screen
                    StreamEvent::Status { status } => {
                        if status == "compacting" {
                            if let Some(e) = running.lock().unwrap().get_mut(session_id) {
                                e.step = Some("Compacting context…".into());
                            }
                        }
                        emit_live(app, session_id, &mut live, StreamEvent::Status { status });
                    }
                    // a line about the turn: shown now, kept in the transcript
                    StreamEvent::Notice { message, detail } => {
                        push_notice(&mut tool_lines, &message, detail.as_deref());
                        emit_live(app, session_id, &mut live, StreamEvent::Notice { message, detail });
                    }
                    // a tool the permission mode refused. Not in "Ask": the
                    // person answered those cards themselves
                    StreamEvent::Denied { id, tool, reason } => {
                        let key = id.clone().unwrap_or_else(|| format!("anonymous-{}", denied.len()));
                        if denied.len() < MAX_DENIED_NOTICES && denied.insert(key) && !ask {
                            let what = id
                                .as_deref()
                                .and_then(|i| tool_row(&mut tool_lines, i).map(|m| engine::one_line(&m.text, 100)))
                                .unwrap_or_default();
                            let (message, detail) = denied_notice(&tool, &what, &reason);
                            push_notice(&mut tool_lines, &message, Some(&detail));
                            emit_live(app, session_id, &mut live, StreamEvent::Notice { message, detail: Some(detail) });
                        }
                    }
                    // all of them, at the end: the ones not told yet. In "Ask" only
                    // what Auto's check left open is news to the person
                    StreamEvent::DeniedCalls { calls, unchecked } => {
                        if let Some((message, detail)) = denied_calls_notice(&calls, unchecked, &denied).filter(|_| !ask || unchecked) {
                            push_notice(&mut tool_lines, &message, Some(&detail));
                            emit_live(app, session_id, &mut live, StreamEvent::Notice { message, detail: Some(detail) });
                        }
                    }
                    // a Claude review's findings: kept for the second opinion
                    StreamEvent::ReviewFindings { json } => {
                        review = Some(json);
                    }
                    // when the sign-in ends: on the account, never a chat event
                    StreamEvent::LoginExpires { at } => {
                        let mut st = store.lock().unwrap();
                        if let Some(p) = st.profiles.iter_mut().find(|p| p.id == profile_id) {
                            if p.login_expires_at != Some(at) {
                                p.login_expires_at = Some(at);
                                st.save_profiles();
                            }
                        }
                    }
                    StreamEvent::RateLimits { primary, secondary } => {
                        // persist latest quota snapshot on the profile; not transcripted
                        let mut st = store.lock().unwrap();
                        if let Some(p) =
                            st.profiles.iter_mut().find(|p| p.id == profile_id)
                        {
                            let mut q = vec![primary];
                            if let Some(s) = secondary {
                                q.push(s);
                            }
                            // Claude may report only the window an event is
                            // about: the other one's last reading stays
                            if provider == Provider::Claude {
                                let kept: Vec<_> = p.quota.iter().flatten().filter(|o| q.iter().all(|n| n.window_minutes != o.window_minutes)).cloned().collect();
                                q.extend(kept);
                                q.sort_by_key(|w| w.window_minutes);
                            }
                            p.quota = Some(q);
                            st.save_profiles();
                        }
                    }
                    // the person steered the running turn: their message goes in
                    // among the steps (it was typed mid-turn), and the chat shows it now
                    StreamEvent::Steered { text } => {
                        produced_output = true;
                        // its own kind: it belongs to this turn, so it is no
                        // rewind point and doesn't start a turn (model::is_steered_at)
                        let mut row = ChatMsg::new("user", model::STEERED_KIND, &text);
                        row.ts = now();
                        tool_lines.push(row);
                        emit_live(app, session_id, &mut live, StreamEvent::Steered { text });
                    }
                    ev => emit_live(app, session_id, &mut live, ev),
                }
                }
                if first_ms.is_none() && produced_output {
                    first_ms = Some(spawned.elapsed().as_millis() as u64);
                }
                usage.tick(app, running, session_id, &mut live, false);
            }
            Ok(None) => break,
            Err(_) => break,
        }
    }

    // the stream ended (or was stopped): what is held goes out first
    emit_all(app, session_id, live.flush());
    // a request still open can't be answered any more
    if let Some(d) = driver.as_mut() {
        d.close();
    }
    // stdin closes (the CLI may still be running if it never said `result`)
    drop(steering);
    // flush the buffered plain-text reply as a single live event so the UI
    // updates without waiting for a reload
    if !provider.streams_json() && !agent_text.trim().is_empty() {
        produced_output = true;
        first_ms.get_or_insert_with(|| spawned.elapsed().as_millis() as u64);
        emit_live(
            app,
            session_id,
            &mut live,
            StreamEvent::Text {
                text: agent_text.clone(),
            },
        );
    }
    // the last numbers, before the runner persists and says `done`
    usage.tick(app, running, session_id, &mut live, true);
    let status = child.wait().await.ok();
    // reaped — only now may the pid go: a CLI can close its stdout and run
    // on (shutting down its MCP servers), and Stop / delete / quit must
    // still reach it until it has really exited
    let (pid, cancelled) = running
        .lock()
        .unwrap()
        .get_mut(session_id)
        .map(|e| (e.pid.take(), e.cancelled))
        .unwrap_or_default();
    // a stopped turn's group goes entirely: whatever ignored the SIGTERM
    // (a dev server, an MCP server) would outlive the CLI, holding its
    // stderr. On Windows `taskkill /T /F` already ended the whole tree.
    if cancelled && !cfg!(target_os = "windows") {
        if let Some(pid) = pid {
            let _ = tauri::async_runtime::spawn_blocking(move || kill_tree_hard(pid)).await;
        }
    }
    // a server the agent left running (a turn shorter than the watcher's
    // 5 s, a Codex `exec` whose backgrounded server outlived it): one reading
    // through the CLI's tree and group now, off the turn's path
    if let (Some(root), false, false) = (pid, cancelled, session_id.contains("::")) {
        let (store, session) = (store.clone(), session_id.to_string());
        tauri::async_runtime::spawn_blocking(move || {
            agent_servers::scan_turns(&[agent_servers::Turn { session, root }], |s| agent_held_ports(&store, s));
        });
    }
    // descendants that inherited stderr (MCP stdio servers do by default)
    // keep the pipe open after the CLI exited — the tail gets a short
    // grace, never an open-ended wait that would hold the turn, its
    // account and its `done` until they quit. A drain cut short keeps
    // reading in the background (bounded buffer): closing the pipe would
    // hit whoever holds it with EPIPE / SIGPIPE on its next write.
    let _ = tokio::time::timeout(STDERR_GRACE, &mut stderr_task).await;
    // the Antigravity agent's own temp folder of this launch (engine::build_command),
    // now that it was reaped: ~1 GB unpacked, which a force-killed bootloader
    // never removes itself
    if provider == Provider::Antigravity {
        if let Some(dir) = antigravity::run_temp_of(cmd.as_std()) {
            let _ = tauri::async_runtime::spawn_blocking(move || antigravity::remove_run_temp(&dir)).await;
        }
    }
    let stderr_tail = stderr_buf.lock().map(|b| b.clone()).unwrap_or_default();
    dbg_log(
        store,
        &format!(
            "attempt end provider={} session={} status={:?} stderr_tail={:?}",
            provider.as_str(),
            session_id,
            status.map(|s| s.code()),
            stderr_tail.lines().last().unwrap_or("")
        ),
    );

    // an unattended app-server turn that never got going — refused, or the
    // binary doesn't know `app-server` — is the runner's cue to use `exec`
    let rpc_failed = driver.as_ref().is_some_and(|d| match d {
        Driver::Codex(d) => app_server_never_started(
            d.supervised(),
            d.handshake_error.is_some(),
            produced_output,
            cli_id.is_some(),
            status.map(|s| s.success()),
            cancelled,
        ),
        // its own headless command takes over when the CLI has no ACP, or not
        // enough of it; one that said what is wrong was heard
        Driver::Acp(d) => !cancelled && (d.unsupported || (d.never_answered() && !produced_output && !saw_error)),
    });
    // the agent was stopped because it wanted a sign-in (see the stderr reader)
    if wants_sign_in.load(std::sync::atomic::Ordering::SeqCst) && !cancelled {
        let msg = "This Antigravity account's Google sign-in has expired or was revoked. Sign it in again in Settings → Provider accounts (Sign in again), then send the message again.".to_string();
        if !saw_error {
            emit_event(app, session_id, StreamEvent::Error { message: msg.clone() });
        }
        saw_error = true;
        last_error = Some((msg, false));
    }
    // OpenCode ends such a turn as if all went well: say why nothing followed
    if let Some(message) = opencode_refused.message(opencode_reads).filter(|_| !saw_error && !cancelled) {
        saw_error = true;
        last_error = Some((message.clone(), false));
        emit_event(app, session_id, StreamEvent::Error { message });
    }
    // Claude exits with 1 after a good answer when Auto left an action unchecked
    let said_ok = said_ok && provider == Provider::Claude;
    if let Some(st) = status {
        if !st.success() && !said_ok && !saw_error && !turn_cancelled(running, session_id) && !rpc_failed {
            let tail = stderr_summary(&stderr_tail);
            let msg = if tail.trim().is_empty() {
                format!("process exited with {}", st)
            } else {
                tail
            };
            // what to do about it first, the CLI's own words below
            let msg = match engine::explain_cli_error(provider, &stderr_tail) {
                Some(why) => format!("{why}\n\n{msg}"),
                None => msg,
            };
            // kiro (plain text) reports errors only
            // here — a quota error must still become a usage limit (banner
            // with switch, queue paused). The whole buffer is checked: the
            // limit line can sit above a stack trace.
            let is_limit = engine::is_limit_message(&stderr_tail);
            saw_error = true;
            last_error = Some((msg.clone(), is_limit));
            let ev = if is_limit {
                StreamEvent::UsageLimit { message: msg }
            } else {
                StreamEvent::Error { message: msg }
            };
            emit_event(app, session_id, ev);
        }
    }

    AttemptResult {
        agent_text,
        tool_lines,
        saw_error,
        last_error,
        cli_id,
        ctx_used,
        ctx_window,
        ctx_fill: fill,
        produced_output,
        tally: usage.tally,
        first_ms,
        rpc_failed,
        citations,
        cost,
        subagents: sub_refs,
        review,
    }
}

/// A subagent the stream started or ended, kept for the turn (≤ 50).
fn note_subagent(refs: &mut Vec<model::SubagentRef>, ev: &StreamEvent, profile_id: &str) {
    match ev {
        StreamEvent::Subagent { id, name, description } => {
            if refs.len() < 50 && !refs.iter().any(|r| &r.id == id) {
                refs.push(model::SubagentRef {
                    id: id.clone(),
                    name: name.clone(),
                    description: description.chars().take(300).collect(),
                    profile_id: profile_id.to_string(),
                    ..Default::default()
                });
            }
        }
        StreamEvent::SubagentDone { id, ok } => {
            if let Some(r) = refs.iter_mut().find(|r| &r.id == id) {
                r.ok = Some(*ok);
            }
        }
        _ => {}
    }
}

/// An unattended `codex app-server` turn that never got going: the
/// handshake was refused, or the binary died without starting a thread or
/// producing anything (an old codex doesn't know `app-server`). The
/// runner's cue to run the turn with `exec` instead; Supervised has no such
/// fallback, and a stopped turn is not a failure.
fn app_server_never_started(
    supervised: bool,
    refused: bool,
    produced: bool,
    thread_started: bool,
    exited_ok: Option<bool>,
    cancelled: bool,
) -> bool {
    !cancelled && !supervised && (refused || (!produced && !thread_started && exited_ok == Some(false)))
}

/// How long a finished attempt waits for the rest of its stderr.
const STDERR_GRACE: std::time::Duration = std::time::Duration::from_secs(2);
/// How often a quiet CLI stream is checked for an exited CLI, and how long its
/// output may stay open after the exit (see `next_or_gone`).
const STDOUT_POLL: std::time::Duration = std::time::Duration::from_millis(500);
const STDOUT_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

/// What the next look at a CLI's stdout gave.
enum NextLine {
    /// a line, the end of the stream, or a read error
    Line(std::io::Result<Option<String>>),
    /// nothing within `wait`: look again
    Quiet,
    /// the CLI exited `grace` ago and its output is still open: something it
    /// started holds it, and the turn ends without it
    Gone,
}

/// The next line of `lines`, waiting at most `wait`; on a quiet stream it
/// notes when `child` exited, and past `grace` after that says Gone. A stream
/// that ends on its own (EOF) is the usual case and stays a `Line(Ok(None))`.
async fn next_or_gone<R: tokio::io::AsyncBufRead + Unpin>(
    lines: &mut lossy_lines::AsyncLines<R>,
    child: &mut tokio::process::Child,
    exited_at: &mut Option<std::time::Instant>,
    wait: std::time::Duration,
    grace: std::time::Duration,
) -> NextLine {
    match tokio::time::timeout(wait, lines.next_line()).await {
        Ok(r) => NextLine::Line(r),
        Err(_) => {
            if exited_at.is_none() && matches!(child.try_wait(), Ok(Some(_))) {
                *exited_at = Some(std::time::Instant::now());
            }
            match exited_at {
                Some(t) if t.elapsed() >= grace => NextLine::Gone,
                _ => NextLine::Quiet,
            }
        }
    }
}

/// How long `codex app-server` gets to exit after its turn (stdin closed).
const APP_SERVER_EXIT_GRACE: std::time::Duration = std::time::Duration::from_secs(5);

/// Append one stderr line to the tail kept for the error card: the last
/// 4–8 KB, the start dropped as it grows.
fn push_stderr_line(buf: &mut String, line: &str) {
    buf.push_str(line);
    buf.push('\n');
    if buf.len() > 8000 {
        // cut on a char boundary — draining mid-codepoint panics (and
        // release builds abort on panic)
        let mut cut = 4000;
        while !buf.is_char_boundary(cut) {
            cut += 1;
        }
        buf.drain(..cut);
    }
}

/// Append one stdout line of a plain-text CLI to its buffered reply. Blank
/// lines are kept (they separate markdown paragraphs and belong to code
/// blocks); leading ones are dropped.
fn push_plain_line(buf: &mut String, line: &str) {
    if buf.is_empty() {
        if line.trim().is_empty() {
            return;
        }
    } else {
        buf.push('\n');
    }
    buf.push_str(line);
}

/// The last lines a failed CLI wrote to stderr, for the error card. JS stack
/// frames (`    at fn (file.js:1:2)`) are dropped first: a Node CLI can print
/// `error.stack` on a fatal API error, and its frames would push the
/// actual message out of the tail.
fn stderr_summary(stderr: &str) -> String {
    let lines: Vec<&str> = stderr
        .lines()
        .filter(|l| !(l.starts_with(char::is_whitespace) && l.trim_start().starts_with("at ")))
        .collect();
    lines[lines.len().saturating_sub(6)..].join("\n")
}

/// Opt-in debug log — appends timestamped lines to
/// ~/.renviel/logs/renviel-YYYYMMDD.log when settings.debug_log is on.
/// Prompt contents are never logged (length only), local-only diagnostics.
fn dbg_log(store: &SharedStore, msg: &str) {
    let enabled = store.lock().unwrap().settings.debug_log;
    if !enabled {
        return;
    }
    let dir = dirs::home_dir()
        .unwrap_or_default()
        .join(".renviel")
        .join("logs");
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let file = dir.join(format!(
        "renviel-{}.log",
        chrono::Local::now().format("%Y%m%d")
    ));
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&file) {
        let _ = writeln!(f, "[{}] {msg}", chrono::Local::now().format("%H:%M:%S%.3f"));
    }
}

// ---------- turn checkpoints: file changes, undo ----------

/// The turn summary on message `index`, with the session's current workdir.
fn turn_at(store: &store::Store, session_id: &str, index: usize) -> Result<(PathBuf, TurnMeta), String> {
    let sess = store.sessions.get(session_id).ok_or("session not found")?;
    let meta = sess
        .messages
        .get(index)
        .and_then(|m| m.turn.clone())
        .ok_or("this message has no turn summary")?;
    Ok((sess.workdir.clone(), meta))
}

/// The checkpoints a file's session-wide diff spans: the `pre` of the first
/// turn that changed it and the `post` of the last one — turns in the
/// session's current folder that weren't undone, with both checkpoints.
fn session_span(sess: &Session, path: &str) -> Option<(String, String)> {
    let wd = sess.workdir.to_string_lossy().to_string();
    let turns: Vec<&TurnMeta> = sess
        .messages
        .iter()
        .filter_map(|m| m.turn.as_ref())
        .filter(|t| {
            !t.reverted
                && t.pre.is_some()
                && t.post.is_some()
                && t.workdir.as_ref().is_none_or(|w| w.to_string_lossy() == wd)
                && t.files.iter().any(|f| f.path == path)
        })
        .collect();
    Some((turns.first()?.pre.clone()?, turns.last()?.post.clone()?))
}

/// The Changes panel: one file's diff across the whole session (every turn
/// that changed it, undone ones left out), from the shadow checkpoints.
#[tauri::command(async)]
fn session_diff(
    session_id: String,
    path: String,
    folder: Option<String>,
    whole: Option<bool>,
    state: State<AppState>,
) -> Result<String, String> {
    let (wd, span) = {
        let store = state.store.lock().unwrap();
        let sess = store.sessions.get(&session_id).ok_or("session not found")?;
        match &folder {
            // a file of one of the session's extra folders (multi_folder.rs)
            Some(f) => match multi_folder::folder_span(sess, f, &path) {
                Some((dir, pre, post)) => (dir, Some((pre, post))),
                None => (sess.workdir.clone(), None),
            },
            None => (sess.workdir.clone(), session_span(sess, &path)),
        }
    };
    let (pre, post) = span.ok_or("no checkpoint for this file")?;
    checkpoint::verify(&wd, &[pre.as_str(), post.as_str()])?;
    checkpoint_diff(&wd, &pre, &post, &path, whole)
}

/// One file's diff between two checkpoints. `whole` = with every unchanged
/// line of the file (the "All diffs" page folds them itself).
fn checkpoint_diff(wd: &std::path::Path, pre: &str, post: &str, path: &str, whole: Option<bool>) -> Result<String, String> {
    let text = if whole.unwrap_or(false) {
        checkpoint::whole_file_diff(wd, pre, post, path)
    } else {
        checkpoint::file_diff(wd, pre, post, path)
    };
    text.ok_or_else(|| "diff unavailable".into())
}

/// Steer the running Codex turn: `text` joins it as a new message (Codex
/// `turn/steer`). Errors say why it can't (not an app-server turn, a review or
/// compaction, the turn just ended). The chat shows the message through the
/// `Steered` event the driver emits once Codex accepted it. A live-steering
/// Claude turn (experimental, claude_steer.rs) takes the message on its stdin.
#[tauri::command(async)]
fn steer_turn(session_id: String, text: String, state: State<AppState>) -> Result<(), String> {
    // a Claude session answers for itself — also when its turn wasn't started
    // live (the setting was switched on after it began): not "Codex's app-server"
    let claude = {
        let store = state.store.lock().unwrap();
        store.sessions.get(&session_id).and_then(|s| store.profile(&s.profile_id)).is_some_and(|p| p.provider == Provider::Claude)
    };
    if claude || claude_steer::has(&session_id) {
        return claude_steer::steer(&session_id, &text);
    }
    codex_rpc::steer(&session_id, &text)
}

/// The person's answer to a supervised Codex turn's approval request
/// (codex_rpc.rs): "accept", "acceptForSession" or "decline".
#[tauri::command]
fn answer_approval(app: AppHandle, session_id: String, approval_id: String, decision: String) -> Result<(), String> {
    if !matches!(decision.as_str(), "accept" | "acceptForSession" | "decline") {
        return Err(format!("unknown decision {decision}"));
    }
    // Renviel's own question about a picture, whoever the agent is; an allow
    // names the account, so it comes through `image_gen_answer`
    if image_gen::is_card(&approval_id) {
        return if decision == "decline" { image_gen::answer(&session_id, &approval_id, None) } else { Err("pick an account for the picture".into()) };
    }
    // a Claude "Ask" turn clears its own card and step once its request wakes up
    if claude_approvals::has(&session_id) {
        return claude_approvals::answer(&session_id, &approval_id, &decision);
    }
    if antigravity::has(&session_id) {
        antigravity::answer(&session_id, &approval_id, &decision)?;
    } else {
        codex_rpc::answer(&session_id, &approval_id, &decision)?;
    }
    if let Some(e) = app.state::<AppState>().running.lock().unwrap().get_mut(&session_id) {
        e.step = None;
    }
    emit_event(&app, &session_id, StreamEvent::ApprovalDone { id: approval_id });
    Ok(())
}

/// The person's answers to an agent's question card: question key (Codex's
/// question id, else the text) → answer (a string; for Codex also a list of
/// strings). Claude "Ask" turns answer through their own endpoint, a Codex
/// app-server turn as the `requestUserInput` response. Skipping the card is
/// `answer_approval(…, "decline")`. The answers are never logged (one may be
/// a secret).
#[tauri::command]
fn answer_question(app: AppHandle, session_id: String, question_id: String, answers: serde_json::Map<String, serde_json::Value>) -> Result<(), String> {
    // a Claude "Ask" turn clears its own card and step once its request wakes up
    if claude_approvals::has(&session_id) {
        return claude_approvals::answer_question(&session_id, &question_id, answers);
    }
    if antigravity::has(&session_id) {
        antigravity::answer_question(&session_id, &question_id, &answers)?;
    } else {
        codex_rpc::answer_question(&session_id, &question_id, &answers)?;
    }
    if let Some(e) = app.state::<AppState>().running.lock().unwrap().get_mut(&session_id) {
        e.step = None;
    }
    emit_event(&app, &session_id, StreamEvent::ApprovalDone { id: question_id });
    Ok(())
}

/// Joins / leaves a comparison group (the Compare view's "Keep this one"
/// takes the winner out once the others are gone).
#[tauri::command]
fn set_session_compare(session_id: String, compare: Option<String>, state: State<AppState>) -> Result<Session, String> {
    let mut store = state.store.lock().unwrap();
    let s = store.sessions.get_mut(&session_id).ok_or("session not found")?;
    s.compare = compare.filter(|c| !c.trim().is_empty());
    let snap = s.clone();
    store.save_session(&snap);
    Ok(snap)
}

/// Accounts whose terms are personal INTERACTIVE use only — every Qwen
/// account, and an OpenCode account signed in to a flat-rate coding
/// plan (not OpenCode's own `opencode-go`: its vendor allows headless use) —
/// so a person must start every turn: nothing may send for them on a timer.
/// Mirror of `providers.ts interactiveOnly`; the account's own auth files
/// say which OpenCode plans it holds (`account_hint`).
fn interactive_only(p: &Profile) -> bool {
    // a key of a flat-rate coding plan, used through an endpoint
    if p.endpoint.as_ref().is_some_and(|e| e.plan) {
        return true;
    }
    match p.provider {
        Provider::OpenCode => account_hint(p).is_some_and(|h| {
            h.split(',').map(str::trim).any(|id| id != "opencode-go" && model::opencode_plan_id(id))
        }),
        // the same plans' keys in Pi
        Provider::Pi => pi::holds_coding_plan(&p.home_dir.clone().unwrap_or_else(|| p.provider.default_home())),
        _ => false,
    }
}

/// How far ahead an automatic continue may be armed (the UI trusts a reset
/// no further off: `lib/resume.ts RESUME_MAX_AHEAD_MS`) and how late an
/// arming may already be.
const RESUME_MAX_AHEAD_MS: i64 = 8 * 86_400_000;
const RESUME_MAX_LATE_MS: i64 = 12 * 3_600_000;

/// Whether "continue at `at`" can be armed on a session with these messages:
/// it must end at a usage limit (its last message, past a second opinion's
/// card, is the limit marker) and the time must be a plausible one.
fn resume_check(messages: &[ChatMsg], at: i64, now_ms: i64) -> Result<(), &'static str> {
    let last = messages.iter().rev().find(|m| !(m.role == "agent" && m.kind == "second"));
    if !last.is_some_and(|m| m.role == "system" && m.kind == "usagelimit") {
        return Err("this session didn't end at a usage limit");
    }
    if at > now_ms + RESUME_MAX_AHEAD_MS {
        return Err("that is further away than a usage limit lasts");
    }
    if at < now_ms - RESUME_MAX_LATE_MS {
        return Err("that time has already passed");
    }
    Ok(())
}

/// "Continue automatically at HH:MM" (the usage-limit card): arms the time
/// (ms since the epoch) at which the app sends the session's last request
/// again — waiting on the SAME account, which is allowed — or, with `None`,
/// cancels it. The scheduler is the UI's (App, `lib/resume.ts dueResumes`);
/// this only keeps the time with the session, so it survives a restart. Never
/// for an interactive-only account.
#[tauri::command(async)]
fn set_session_resume_at(session_id: String, resume_at: Option<i64>, state: State<AppState>) -> Result<Session, String> {
    if resume_at.is_some() {
        if automations::is_run_session(&session_id) {
            return Err("an automation's or an issue queue's run is never continued by itself".into());
        }
        // (reads the account's auth files: outside the store lock)
        let profile = {
            let store = state.store.lock().unwrap();
            let s = store.sessions.get(&session_id).ok_or("session not found")?;
            store.profile(&s.profile_id)
        };
        let profile = profile.ok_or("this session's account was removed")?;
        if interactive_only(&profile) {
            return Err("this account is for personal interactive use only — a person has to send each turn, it can't continue by itself".into());
        }
    }
    let mut store = state.store.lock().unwrap();
    let s = store.sessions.get_mut(&session_id).ok_or("session not found")?;
    if let Some(at) = resume_at {
        resume_check(&s.messages, at, chrono::Utc::now().timestamp_millis())?;
    }
    s.resume_at = resume_at;
    let snap = s.clone();
    store.save_session(&snap);
    Ok(snap)
}

/* ------------------------------------------------ the user's own git */

fn session_git(state: &State<AppState>, session_id: &str) -> Result<(PathBuf, Option<model::Worktree>), String> {
    let store = state.store.lock().unwrap();
    let s = store.sessions.get(session_id).ok_or("session not found")?;
    Ok((s.workdir.clone(), s.worktree.clone()))
}

/// The Changes panel's source control: branch, ahead/behind, uncommitted
/// files, where a pull request would go. `folder` (here and in the panel's
/// other commands) = one of the session's extra folders, for its own
/// repository's block (multi_repo.rs); left out = the session's own folder.
#[tauri::command(async)]
fn git_status(session_id: String, folder: Option<String>, state: State<AppState>) -> Result<gitops::GitInfo, String> {
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    gitops::info(&t.dir, t.worktree.as_ref())
}

/// Stages everything in the folder's repository and commits it. Refused
/// while a turn of the session runs (the agent is still writing the files,
/// in any of its folders). `branch` (here, in Commit staged, Push and the pull
/// request) = the branch the window showed, "" for a detached HEAD: with
/// another one checked out by now nothing is done (`gitops::on_branch`).
#[tauri::command(async)]
fn git_commit(
    session_id: String,
    message: String,
    allow: Option<String>,
    folder: Option<String>,
    branch: Option<String>,
    state: State<AppState>,
) -> Result<gitops::GitInfo, String> {
    // held for the whole commit (hooks may take minutes): a message sent
    // meanwhile would start a turn whose edits race `git add -A`
    let _claim = claim_session(&state, &session_id)?;
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    gitops::on_branch(&t.dir, branch.as_deref())?;
    git_stage::nothing_staged(&t.dir)?;
    gitops::commit_all(&t.dir, &message, allow.as_deref())?;
    gitops::info(&t.dir, t.worktree.as_ref())
}

#[tauri::command(async)]
fn git_push(
    session_id: String,
    allow: Option<String>,
    folder: Option<String>,
    branch: Option<String>,
    state: State<AppState>,
) -> Result<gitops::GitInfo, String> {
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    gitops::push_shown(&t.dir, allow.as_deref(), branch.as_deref())?;
    gitops::info(&t.dir, t.worktree.as_ref())
}

#[derive(Serialize)]
struct PrOutcome {
    url: String,
    /// true = `gh` opened it; false = the host's "new pull request" page
    /// to finish in the browser
    created: bool,
}

/// A pull request for the session's branch: pushed first; with `gh` it is
/// opened right away (or the existing one returned), otherwise the host's
/// compare page is returned for the browser.
#[tauri::command(async)]
fn git_pr(
    session_id: String,
    title: String,
    body: String,
    allow: Option<String>,
    folder: Option<String>,
    branch: Option<String>,
    state: State<AppState>,
) -> Result<PrOutcome, String> {
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    let wd = t.dir;
    let info = gitops::info(&wd, t.worktree.as_ref())?;
    gitops::same_branch(info.branch.as_deref(), branch.as_deref())?;
    let branch = info.branch.clone().ok_or("detached HEAD: check out a branch first")?;
    let base = info.base.clone().unwrap_or_else(|| "main".into());
    if branch == base {
        return Err(format!("you're on {base} itself — a pull request needs its own branch"));
    }
    // the branch just read, whatever is checked out by now
    gitops::push_shown(&wd, allow.as_deref(), Some(&branch))?;
    // GitLab: a merge request through glab (the existing open one, else a new one)
    if info.host.as_deref() == Some("gitlab") && info.glab {
        if let Ok(url) = gitlab::create(&wd, &base, &branch, &title, &body) {
            return Ok(PrOutcome { url, created: true });
        }
    }
    // (gh acts on the branch checked out: after a switch during the push it
    // would open the other one's, so the browser page is given instead)
    if info.gh && gitops::on_branch(&wd, Some(&branch)).is_ok() {
        if let Some(pr) = gitops::pr_status(&wd).filter(|p| p.state == "OPEN") {
            return Ok(PrOutcome { url: pr.url, created: true });
        }
        if let Ok(url) = gitops::gh_pr_create(&wd, &base, title.trim(), &body) {
            return Ok(PrOutcome { url, created: true });
        }
    }
    let (web, host) = (info.web.ok_or("no web address for the origin remote")?, info.host.unwrap_or_default());
    Ok(PrOutcome { url: gitops::compare_url(&web, &host, &base, &branch), created: false })
}

/// The branch's pull request with its checks, through `gh` (github.rs). Never
/// an error: a missing or signed-out `gh`, a folder without a GitHub remote
/// and a branch without a pull request are a `status` the panel puts in its
/// own words.
#[tauri::command(async)]
fn git_pr_panel(session_id: String, folder: Option<String>, state: State<AppState>) -> Result<github::PrPanel, String> {
    let wd = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?.dir;
    if on_gitlab(&wd) {
        return Ok(gitlab::panel(&wd));
    }
    Ok(github::panel(&wd, None, None))
}

/// The folder's `origin` is a GitLab project (gitlab.rs answers for it).
fn on_gitlab(dir: &std::path::Path) -> bool {
    gitops::info(dir, None).is_ok_and(|i| i.host.as_deref() == Some("gitlab"))
}

/// A gitlab.rs refusal as a command error: `glab:<code>` for the known cases
/// (the UI words them for GitLab), else glab's own words.
fn glab_error(e: github::GhError) -> String {
    match e {
        github::GhError::Failed(m) => m,
        other => format!("glab:{}", other.code()),
    }
}

/// The failing checks of the branch's pull request with the end of their
/// Actions logs — for the composer, where the person reviews and sends it.
#[tauri::command(async)]
fn git_pr_failing_logs(
    session_id: String,
    folder: Option<String>,
    state: State<AppState>,
) -> Result<Vec<github::FailedCheck>, String> {
    let wd = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?.dir;
    if on_gitlab(&wd) {
        return gitlab::failing(&wd).map_err(glab_error);
    }
    let pr = github::pr_detail(&wd, None, None).map_err(github::GhError::into_command_error)?;
    let checks = github::pr_checks(&wd, None, Some(pr.number)).map_err(github::GhError::into_command_error)?;
    Ok(github::failing_checks(&wd, None, &checks))
}

/// The open review threads and review texts of the branch's pull request.
#[tauri::command(async)]
fn git_pr_review_feedback(
    session_id: String,
    folder: Option<String>,
    state: State<AppState>,
) -> Result<github::ReviewFeedback, String> {
    let wd = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?.dir;
    if on_gitlab(&wd) {
        return gitlab::review_feedback(&wd).map_err(glab_error);
    }
    let pr = github::pr_detail(&wd, None, None).map_err(github::GhError::into_command_error)?;
    github::review_feedback(&wd, &pr).map_err(github::GhError::into_command_error)
}

/// Merges the branch's pull request (`gh pr merge`, never `--admin`).
/// Refused while a turn runs: the agent may still be writing the commits it
/// is about to be merged without. `head_oid` = the commit the dialog showed
/// (the merge is bound to it); `allow` = the push consent's fingerprint, asked
/// for when the branch is to be deleted (see `gitops::check_consent`).
#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
fn git_pr_merge(
    session_id: String,
    number: u64,
    method: String,
    delete_branch: bool,
    head_oid: String,
    allow: Option<String>,
    folder: Option<String>,
    state: State<AppState>,
) -> Result<github::MergeOutcome, String> {
    if state.running.lock().unwrap().contains_key(&session_id) {
        return Err("wait for the running turn to finish".into());
    }
    let method = github::MergeMethod::parse(&method).ok_or("unknown merge method")?;
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    if on_gitlab(&t.dir) {
        return gitlab::merge(&t.dir, number, method, delete_branch, &head_oid, allow.as_deref()).map_err(glab_error);
    }
    github::merge(&t.dir, number, method, delete_branch, t.in_worktree(), &head_oid, allow.as_deref())
        .map_err(github::GhError::into_command_error)
}

/// Open issues of the session's repository (`gh issue list`), optionally
/// searched / only the ones assigned to the signed-in user.
#[tauri::command(async)]
fn gh_issue_list(session_id: String, search: String, mine: bool, state: State<AppState>) -> Result<Vec<github::IssueRow>, String> {
    let (wd, _) = session_git(&state, &session_id)?;
    if on_gitlab(&wd) {
        return gitlab::list_issues(&wd, &search, mine).map_err(glab_error);
    }
    github::list_issues(&wd, None, &search, mine).map_err(github::GhError::into_command_error)
}

/// One issue with its body, labels and latest comments (`gh issue view`).
#[tauri::command(async)]
fn gh_issue_view(session_id: String, number: u64, state: State<AppState>) -> Result<github::IssueDetail, String> {
    let (wd, _) = session_git(&state, &session_id)?;
    if on_gitlab(&wd) {
        return gitlab::issue_detail(&wd, number).map_err(glab_error);
    }
    github::issue_detail(&wd, None, number).map_err(github::GhError::into_command_error)
}

/// A session in its own git worktree of the repository holding `workdir`
/// (a new branch renviel/<name> from the current HEAD, under
/// ~/.renviel/worktrees). `compare` groups sessions that got the same task.
/// `options` = what a person's own click picked (worktrees.rs: the base, their
/// own branch name, `.worktreeinclude`); unattended callers pass none and get
/// the folder they always got.
#[tauri::command(async)]
fn create_worktree_session(
    profile_id: String,
    workdir: String,
    name: String,
    compare: Option<String>,
    options: Option<worktrees::WorktreeOptions>,
    allow: Option<String>,
    state: State<AppState>,
) -> Result<worktrees::Branched, String> {
    let dir = if let Some(rest) = workdir.strip_prefix("~/") {
        dirs::home_dir().ok_or("no home folder to expand ~ in")?.join(rest)
    } else {
        PathBuf::from(&workdir)
    };
    if !dir.is_dir() {
        return Err("workdir does not exist".into());
    }
    let opts = options.unwrap_or_default();
    let (start, wt) = enter_worktree(&state.store, &dir, &name, allow.as_deref(), &opts)?;
    // the person's untracked files the new folder needs (`.env`…), before the
    // session (and its setup steps) can start in it
    let included = if opts.include { worktrees::include_into(&wt, &start) } else { None };
    let base = create_session(profile_id, start.to_string_lossy().into_owned(), state.clone())?;
    let mut store = state.store.lock().unwrap();
    let started = side_started(
        base.created_at,
        store.sessions.values().filter(|s| compare.is_some() && s.compare == compare).map(|s| s.created_at),
    );
    let s = store.sessions.get_mut(&base.id).ok_or("session not found")?;
    s.created_at = started;
    s.worktree = Some(wt);
    s.compare = compare;
    let snap = s.clone();
    store.save_session(&snap);
    Ok(worktrees::Branched { session: snap, included })
}

/// When a side of a comparison counts as started: after every side already in
/// its `group`. They are made within one second of each other, and the
/// comparison shows them in the order they were started (lib/compare.ts): with
/// equal times A and B changed places as soon as one of them moved on.
fn side_started(now: i64, group: impl Iterator<Item = i64>) -> i64 {
    group.map(|t| t + 1).max().map_or(now, |next| next.max(now))
}

/// A worktree for a session that starts in `dir`: the folder the session then
/// works in (the same sub-folder of the repository, when the worktree has it —
/// else the worktree's top) and the worktree, which remembers where it came
/// from. `opts.branch` (the person's own name) replaces the stem `name` and is
/// taken as it is or refused; `opts.base` is the branch it is cut from.
fn enter_worktree(
    store: &SharedStore,
    dir: &std::path::Path,
    name: &str,
    allow: Option<&str>,
    opts: &worktrees::WorktreeOptions,
) -> Result<(PathBuf, model::Worktree), String> {
    let own = opts.branch.as_deref().map(str::trim).filter(|b| !b.is_empty());
    let base = opts.base.as_deref().map(str::trim).filter(|b| !b.is_empty());
    let pin = opts.pin.as_deref().map(str::trim).filter(|p| !p.is_empty());
    let (root, mut wt) = gitops::worktree_add_at(dir, &worktrees::folder(), own.unwrap_or(name), allow, base, own.is_some(), pin)?;
    // a new branch folder may sit where an older one was: it never takes
    // that one's trust (a pull request's folder at a reused path)
    forget_branch_folder_trust(store, &root);
    let start = root.join(folder_inside(&wt.repo, dir));
    wt.origin = Some(dir.to_path_buf());
    Ok((if start.is_dir() { start } else { root }, wt))
}

/// Where `dir` is inside `repo` (empty: its top, or not inside it). Both by
/// their real paths: git names a repository `C:/x` on Windows and
/// `canonicalize` a folder `\\?\C:\x`, so a session in a sub-folder started
/// at the top of its new branch folder.
fn folder_inside(repo: &std::path::Path, dir: &std::path::Path) -> PathBuf {
    let real = |p: &std::path::Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    real(dir).strip_prefix(real(repo)).map(|r| r.to_path_buf()).unwrap_or_default()
}

/// Drops the trust entries for a branch folder Renviel just made, and for what
/// is inside it (`folder_trust::forget_new_folder`), saving when one went.
fn forget_branch_folder_trust(store: &SharedStore, root: &std::path::Path) {
    let mut st = store.lock().unwrap();
    if folder_trust::forget_new_folder(&mut st.settings, root) {
        let _ = st.save_settings();
    }
}

/// Moves a session that hasn't started onto its own branch (a git worktree
/// of its folder's repository) or back to the folder it came from — the
/// chat's branch chip. Only before the first message: a resumed CLI thread
/// belongs to the folder it began in (Claude keys its transcripts by it), and
/// a comparison side is placed by the comparison. Giving a branch back needs
/// it untouched (nothing changed, no commit) — the empty branch goes with it —
/// unless another session works in that folder (a plan's new session shares
/// its planner's): then this one only leaves it, and the folder stays.
#[tauri::command(async)]
fn set_session_worktree(
    session_id: String,
    on: bool,
    name: String,
    allow: Option<String>,
    state: State<AppState>,
) -> Result<worktrees::Branched, String> {
    let had = state.store.lock().unwrap().sessions.get(&session_id).map(|s| s.worktree.is_some());
    let session = move_session_worktree(&state.store, &state.running, &session_id, on, &name, allow.as_deref())?;
    // a branch folder this click made gets what `.worktreeinclude` names (the
    // chip is a person's click; no unattended caller moves a session)
    let included = match &session.worktree {
        Some(wt) if on && had == Some(false) => worktrees::include_into(wt, &session.workdir),
        _ => None,
    };
    Ok(worktrees::Branched { session, included })
}

/// True only when the session's own-branch worktree is PROVABLY empty: no
/// change, no untracked or ignored file (a build folder counts), no commit of
/// its own. Anything unknown (git missing, an error, not a worktree session)
/// is false, so a caller never throws work away on a guess. The automation
/// runner asks before it drops the checkout of a run that "changed nothing".
#[tauri::command(async)]
fn session_branch_untouched(session_id: String, state: State<AppState>) -> bool {
    let session = state.store.lock().unwrap().sessions.get(&session_id).cloned();
    let Some(session) = session else { return false };
    let Some(wt) = session.worktree.clone() else { return false };
    if !checkpoint::available() {
        return false;
    }
    let root = gitops::repo_root(&session.workdir).unwrap_or_else(|| session.workdir.clone());
    // read like the panel does: no filter of the repository runs, and a
    // checked-out submodule (not looked into) counts as work
    let clean = gitops::status_is_clean(&root, true).unwrap_or(false);
    clean && gitops::commits_beyond_base(&wt).map(|n| n == 0).unwrap_or(false)
}

/// Whether the installed Grok signs in on Cursor's page (Grok 2): what the
/// sign-in window says beforehand
#[tauri::command(async)]
fn grok_signs_in_through_cursor(state: State<AppState>) -> bool {
    let settings = state.store.lock().unwrap().settings.clone();
    engine::resolve_binary(Provider::Grok, &settings);
    engine::grok_2_installed() == Some(true)
}

/// Whether a Grok session's folder (or its repository) names a server like
/// `renviel` in a file Grok reads (grok_project.rs), so its turns get none of Renviel's
/// tools (`renviel_tools::attach_for`): Chat then offers neither "Show as a
/// visual" nor the verify card there (`providers.ts agentToolsReach`). An
/// unknown session or another provider's: false (nothing to take away).
#[tauri::command(async)]
fn grok_project_holds_tools(session_id: String, state: State<AppState>) -> bool {
    let workdir = {
        let store = state.store.lock().unwrap();
        store
            .sessions
            .get(&session_id)
            .filter(|s| store.profiles.iter().any(|p| p.id == s.profile_id && p.provider == Provider::Grok))
            .map(|s| s.workdir.clone())
    };
    workdir.is_some_and(|w| engine::grok_project_names_tools(&w))
}

/// Does a session other than `id` work in `root` or a folder inside it? A
/// session in a branch folder records the path `enter_worktree` made; another
/// spelling of it is looked up only for sessions on a branch (no file-system
/// call per session under the store lock).
fn others_in_folder(st: &store::Store, id: &str, root: &std::path::Path) -> bool {
    let canon = root.canonicalize().ok();
    st.sessions.values().any(|s| {
        s.id != id
            && (s.workdir.starts_with(root)
                || (s.worktree.is_some()
                    && canon.as_ref().is_some_and(|c| s.workdir.canonicalize().is_ok_and(|w| w.starts_with(c)))))
    })
}

/// The command's body without Tauri's `State`, so a test can drive it.
fn move_session_worktree(
    store: &SharedStore,
    running: &RunningMap,
    session_id: &str,
    on: bool,
    name: &str,
    allow: Option<&str>,
) -> Result<Session, String> {
    let fresh = |s: &Session| s.messages.is_empty() && s.cli_session_id.is_none() && s.compare.is_none();
    let session = store.lock().unwrap().sessions.get(session_id).cloned().ok_or("session not found")?;
    if running.lock().unwrap().contains_key(session_id) || !fresh(&session) {
        return Err("only a session that hasn't started can move to or from its own branch".into());
    }
    if on == session.worktree.is_some() {
        return Ok(session);
    }
    if on {
        let (start, wt) = enter_worktree(store, &session.workdir, name, allow, &worktrees::WorktreeOptions::default())?;
        let mut st = store.lock().unwrap();
        if !st.sessions.get(session_id).is_some_and(|s| fresh(s) && s.worktree.is_none()) {
            drop(st);
            // it began meanwhile: the new worktree isn't needed
            let root = gitops::repo_root(&start).unwrap_or(start);
            let _ = gitops::worktree_remove(&wt, &root, true, true);
            return Err("the session started while its branch was being made".into());
        }
        let s = st.sessions.get_mut(session_id).unwrap();
        s.workdir = start;
        s.worktree = Some(wt);
        s.updated_at = now();
        let out = s.clone();
        st.save_session(&out);
        return Ok(out);
    }
    let wt = session.worktree.clone().unwrap();
    // the worktree's top folder (the session may sit in a sub-folder of it)
    let root = gitops::repo_root(&session.workdir).unwrap_or_else(|| session.workdir.clone());
    let back = wt.origin.clone().filter(|p| p.is_dir()).unwrap_or_else(|| wt.repo.clone());
    let leave = |st: &mut store::Store| -> Result<Session, String> {
        let s = st.sessions.get_mut(session_id).ok_or("session not found")?;
        if !fresh(s) {
            return Err("the session started while its branch was being given back".into());
        }
        s.workdir = back.clone();
        s.worktree = None;
        s.updated_at = now();
        let out = s.clone();
        st.save_session(&out);
        Ok(out)
    };
    // another session works in this branch folder (a plan's new session, a
    // fork): this one leaves it, and the folder, its branch and its shadow
    // repo stay for the other one
    {
        let mut st = store.lock().unwrap();
        if others_in_folder(&st, session_id, &root) {
            return leave(&mut st);
        }
    }
    if !gitops::worktree_untouched(&wt, &root)? {
        return Err("this branch already has changes — commit or discard them first".into());
    }
    let (out, shared) = {
        let mut st = store.lock().unwrap();
        // one may have come since the check above
        let shared = others_in_folder(&st, session_id, &root);
        (leave(&mut st)?, shared)
    };
    if shared {
        return Ok(out);
    }
    // the session has left it — nothing to lose; the empty branch goes too
    match gitops::worktree_remove(&wt, &root, false, true) {
        Ok(()) => checkpoint::forget(&session.workdir),
        Err(e) => eprintln!("worktree kept at {}: {e}", root.display()),
    }
    Ok(out)
}

/// The chat's branch chip: can this session's folder branch (a repository
/// with a commit to cut it from)? Cheaper than `git_status`, which walks the
/// whole tree.
#[tauri::command(async)]
fn git_repo_brief(session_id: String, state: State<AppState>) -> Result<gitops::RepoBrief, String> {
    let (wd, _) = session_git(&state, &session_id)?;
    Ok(gitops::repo_brief(&wd))
}

/// the same folder, however it was spelled when picked
fn same_folder(a: &std::path::Path, b: &std::path::Path) -> bool {
    a == b || matches!((a.canonicalize(), b.canonicalize()), (Ok(x), Ok(y)) if x == y)
}

/// The folder an undo of this turn works on, with the turn's checkpoints
/// and its FULL file list (the footer keeps only the first rows). Refused
/// when the session moved to another folder after the turn ran: the turn's
/// file list replayed there deleted same-named files of another project.
/// Old turns don't record their folder — `checkpoint::verify_restore` checks
/// that the commits really are in this folder's shadow repo, and that the
/// path still leads to the folder `pre` was taken of.
fn undo_target(session_wd: &std::path::Path, meta: &TurnMeta) -> Result<(PathBuf, String, Vec<FileStat>), String> {
    if meta.reverted {
        return Err("already undone".into());
    }
    let (Some(pre), Some(post)) = (&meta.pre, &meta.post) else {
        return Err("no checkpoint for this turn".into());
    };
    let wd = match &meta.workdir {
        Some(ran_in) if same_folder(ran_in, session_wd) => ran_in.clone(),
        Some(ran_in) => {
            return Err(format!(
                "this turn ran in {}, but the session now works in {} — switch the session back to that folder to undo it",
                ran_in.display(),
                session_wd.display()
            ))
        }
        None => session_wd.to_path_buf(),
    };
    checkpoint::verify_restore(&wd, &[pre.as_str(), post.as_str()], pre)?;
    let files = checkpoint::diff_files(&wd, pre, post).ok_or("couldn't read this turn's changes")?;
    Ok((wd, pre.clone(), files))
}

/// Unified diff of one file changed by the turn on message `index` — read
/// from the folder the turn ran in (read-only, so a later folder change of
/// the session doesn't matter).
#[tauri::command(async)]
fn turn_diff(
    session_id: String,
    index: usize,
    path: String,
    folder: Option<String>,
    whole: Option<bool>,
    state: State<AppState>,
) -> Result<String, String> {
    let (wd, meta) = turn_at(&state.store.lock().unwrap(), &session_id, index)?;
    // a file of one of the turn's extra folders: its own checkpoints and shadow repo
    if let Some(f) = &folder {
        let part = multi_folder::turn_part(&meta, f).ok_or("folder not part of this turn")?;
        let (Some(pre), Some(post)) = (&part.pre, &part.post) else {
            return Err("no checkpoint for this folder".into());
        };
        if !part.files.iter().any(|x| x.path == path) {
            return Err("file not part of this turn".into());
        }
        checkpoint::verify(&part.workdir, &[pre.as_str(), post.as_str()])?;
        return checkpoint_diff(&part.workdir, pre, post, &path, whole);
    }
    let (Some(pre), Some(post)) = (meta.pre, meta.post) else {
        return Err("no checkpoint for this turn".into());
    };
    if !meta.files.iter().any(|f| f.path == path) {
        return Err("file not part of this turn".into());
    }
    let wd = meta.workdir.unwrap_or(wd);
    checkpoint::verify(&wd, &[pre.as_str(), post.as_str()])?;
    checkpoint_diff(&wd, &pre, &post, &path, whole)
}

#[derive(Serialize)]
struct UndoPreview {
    /// the first `checkpoint::MAX_FILES` files that go back
    files: Vec<FileStat>,
    /// how many files go back in all
    total: usize,
    /// files edited again after the turn — undo would overwrite that work
    changed_since: Vec<String>,
    /// the check couldn't be made (a snapshot of the folder failed): the
    /// list is empty because nothing is known — the confirmation says so
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    changed_since_unknown: bool,
    /// files the list shows as created by the turn that Undo leaves alone:
    /// they were there before it (checkpoint::predating)
    #[serde(skip_serializing_if = "Vec::is_empty")]
    kept: Vec<String>,
    /// the same for each extra folder the turn changed files in
    #[serde(skip_serializing_if = "Vec::is_empty")]
    extra: Vec<multi_folder::FolderPreview>,
    /// with `extra`: the session's own folder (named in the confirmation)
    #[serde(skip_serializing_if = "Option::is_none")]
    workdir: Option<PathBuf>,
}

#[tauri::command(async)]
fn undo_preview(session_id: String, index: usize, state: State<AppState>) -> Result<UndoPreview, String> {
    let (session_wd, meta) = turn_at(&state.store.lock().unwrap(), &session_id, index)?;
    // a turn that changed extra folders is checked and previewed as a whole
    if meta.extra.iter().any(|e| e.undoable()) {
        let p = multi_folder::preview(&session_wd, &meta)?;
        return Ok(UndoPreview {
            files: p.files,
            total: p.total,
            changed_since: p.changed_since,
            changed_since_unknown: p.changed_since_unknown,
            kept: p.kept,
            extra: p.extra,
            workdir: p.workdir,
        });
    }
    let (wd, pre, mut files) = undo_target(&session_wd, &meta)?;
    let post = meta.post.as_deref().unwrap_or_default();
    let kept = checkpoint::predating(&wd, &pre, &files);
    let later = checkpoint::changed_since(&wd, post, &files);
    let changed_since_unknown = later.is_none();
    let changed_since = later.unwrap_or_default();
    let total = files.len();
    files.truncate(checkpoint::MAX_FILES);
    Ok(UndoPreview { files, total, changed_since, changed_since_unknown, kept, extra: Vec::new(), workdir: None })
}

/// Put the turn's files back the way they were before it ran, mark the
/// turn reverted and tell the agent on its next turn.
#[tauri::command(async)]
fn undo_turn(session_id: String, index: usize, state: State<AppState>) -> Result<Session, String> {
    // held for the whole restore (seconds for a big turn): a send arriving
    // meanwhile is refused instead of starting a turn whose edits the
    // restore would overwrite and whose `pre` checkpoint it would cut
    let _claim = claim_session(&state, &session_id)?;
    let (session_wd, meta) = turn_at(&state.store.lock().unwrap(), &session_id, index)?;
    // a turn that changed extra folders goes back as a whole: every folder is
    // verified before any file is touched (multi_folder.rs)
    if meta.extra.iter().any(|e| e.undoable()) {
        return multi_folder::undo(&state.store, &session_id, index, &session_wd, &meta);
    }
    let (wd, pre, files) = undo_target(&session_wd, &meta)?;
    let restored = checkpoint::revert(&wd, &pre, &files)?;
    let mut store = state.store.lock().unwrap();
    let sess = store.sessions.get_mut(&session_id).ok_or("session not found")?;
    if let Some(t) = sess.messages.get_mut(index).and_then(|m| m.turn.as_mut()) {
        t.reverted = true;
    }
    // the same sentence the extra-folder undo writes, file names cleaned to one line each
    add_pending_note(sess, multi_folder::note(&multi_folder::Done { main: restored, extra: Vec::new() }));
    // a switch still waiting for its message: its note listed these files
    // as changed — the next agent gets it with the note above
    if let Some(note) = handoff::refresh_owed(sess) {
        if let (Ok(path), Some(rec)) = (save_handoff_doc(&sess.id, &note), sess.handoffs.last_mut()) {
            rec.doc_path = path;
        }
    }
    sess.updated_at = now();
    let out = sess.clone();
    store.save_session(&out);
    Ok(out)
}

// ---------- @mentions ----------

/// Files under `workdir` whose path matches `query` (for the composer's
/// @-mention popup). git-tracked + untracked-not-ignored when the folder is
/// a repo, else a bounded walk that skips heavy/hidden dirs. Cached 30s.
#[tauri::command(async)]
fn list_workspace_files(workdir: String, query: String, state: State<AppState>) -> Vec<String> {
    let root = PathBuf::from(&workdir);
    let fresh = {
        let cache = state.file_index.lock().unwrap();
        cache.get(&root).filter(|(at, _)| at.elapsed() < std::time::Duration::from_secs(30)).map(|(_, l)| l.clone())
    };
    // indexed with the lock released: one slow folder (a network mount, a
    // huge repo, a held git lock) used to stall every other @-mention popup
    let all = match fresh {
        Some(list) => list,
        None => {
            let files = index_files(&root);
            let lower = files.iter().map(|p| p.to_lowercase()).collect();
            let list: FileList = Arc::new((files, lower));
            let mut cache = state.file_index.lock().unwrap();
            cache.insert(root.clone(), (std::time::Instant::now(), list.clone()));
            // only the folders in use: drop the least recently indexed
            while cache.len() > FILE_INDEX_ROOTS {
                let Some(oldest) = cache.iter().min_by_key(|(_, (at, _))| *at).map(|(k, _)| k.clone()) else { break };
                cache.remove(&oldest);
            }
            list
        }
    };
    rank_files_in(&all.0, &all.1, &query, 30)
}

/// folders whose file list `list_workspace_files` keeps
const FILE_INDEX_ROOTS: usize = 8;

fn index_files(root: &std::path::Path) -> Vec<String> {
    const CAP: usize = 30_000;
    // -z: raw NUL-separated names — by default (core.quotePath) git prints
    // any non-ASCII path C-quoted with octal escapes (`"notlar/\303\266zet.md"`),
    // which could be neither found by its real name nor resolved as a mention.
    // gitops: no prompt, own process group, killed after 15 s (it had no cap)
    let args = ["-c", "core.quotepath=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard"];
    if let Ok(o) = gitops::git(root, &args, std::time::Duration::from_secs(15)) {
        if o.ok {
            return o
                .stdout
                .split('\0')
                .filter(|l| !l.is_empty())
                .take(CAP)
                .map(|l| l.to_string())
                .collect();
        }
    }
    const SKIP: &[&str] = &["node_modules", "target", "dist", "build", "out", "__pycache__", "venv", "Pods", "DerivedData"];
    let mut out = Vec::new();
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || SKIP.contains(&name.as_str()) {
                continue;
            }
            let p = e.path();
            if p.is_dir() {
                if depth < 10 {
                    stack.push((p, depth + 1));
                }
            } else if let Ok(rel) = p.strip_prefix(root) {
                out.push(rel.to_string_lossy().replace('\\', "/"));
                if out.len() >= CAP {
                    return out;
                }
            }
        }
    }
    out
}

/// basename prefix > basename contains > path contains > subsequence;
/// shorter file names, then shorter paths, first within a tier
#[cfg(test)]
fn rank_files(all: &[String], query: &str, limit: usize) -> Vec<String> {
    let lower: Vec<String> = all.iter().map(|p| p.to_lowercase()).collect();
    rank_files_in(all, &lower, query, limit)
}

/// `lower[i]` = `all[i].to_lowercase()`, made once with the index.
fn rank_files_in(all: &[String], lower: &[String], query: &str, limit: usize) -> Vec<String> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        let mut v: Vec<String> = all.iter().take(limit).cloned().collect();
        v.sort_by_key(|p| p.len());
        return v;
    }
    let subseq = |hay: &str| {
        let mut it = hay.chars();
        q.chars().all(|c| it.any(|h| h == c))
    };
    let mut scored: Vec<(u8, usize, usize, &String)> = all
        .iter()
        .zip(lower)
        .filter_map(|(p, lower)| {
            let base = lower.rsplit('/').next().unwrap_or(lower);
            let tier = if base.starts_with(&q) {
                0
            } else if base.contains(&q) {
                1
            } else if lower.contains(&q) {
                2
            } else if subseq(lower) {
                3
            } else {
                return None;
            };
            Some((tier, base.len(), p.len(), p))
        })
        .collect();
    scored.sort();
    scored.into_iter().take(limit).map(|(_, _, _, p)| p.clone()).collect()
}

// ---------- second opinion ----------

/// Ask another account/provider about the latest request WITHOUT touching
/// the session: read-only permission, fresh CLI thread, compact context.
/// Streams under `<session>::second`; the answer is stored as an
/// `agent/second` message. The main session keeps its account.
#[tauri::command]
async fn second_opinion(
    session_id: String,
    profile_id: String,
    // what to review (a workflow's review step) — else the latest request
    question: Option<String>,
    // a diff review by a Codex account: Codex's own reviewer (`review/start`)
    // when the folder is a git repository and the codex knows the method,
    // else the question as an ordinary read-only turn
    native_review: Option<bool>,
    // a Claude account's own reviewer: small remarks and older problems too
    minor: Option<bool>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let asked = question.map(|q| q.trim().to_string()).filter(|q| !q.is_empty());
    let native_review = native_review == Some(true) && asked.is_some();
    let key = format!("{session_id}::second");
    // (the keychain reads stay outside the store lock, like send_message)
    let target = state.store.lock().unwrap().profile(&profile_id);
    let token = target.as_ref().map(|p| (p.id.clone(), endpoint_token_present(p)));
    let early_bin = early_cli(&state, target.as_ref());
    // (asks the CLI its version: before the lock)
    let minor = minor == Some(true)
        && target.as_ref().is_some_and(|p| p.provider == Provider::Claude)
        && early_bin.as_ref().and_then(|(_, b)| b.as_deref()).and_then(engine::cli_version).is_some_and(|v| v >= (2, 1, 352));
    let (profile, mut session, mut settings, bin, question, from) = {
        let store = state.store.lock().unwrap();
        let session = store.sessions.get(&session_id).ok_or("session not found")?.clone();
        let profile = store.profile(&profile_id).ok_or("profile not found")?;
        let perm = profile
            .provider
            .read_only_perm()
            .ok_or("this provider has no read-only mode, so it can't give a second opinion")?;
        let bin = cli_for(early_bin, &profile, &store.settings)
            .ok_or_else(|| format!("{} binary not found", profile.provider.binary_name()))?;
        installer::refuse_if_busy(profile.provider)?;
        // a read-only run on an API-key account bills per token just the same
        billing_guard(&store.settings, &profile, token_read_for(&profile, &token)?)?;
        let question = session
            .messages
            .iter()
            .rev()
            .find(|m| m.role == "user")
            .map(|m| m.text.clone())
            .or_else(|| asked.clone())
            .ok_or("nothing to give a second opinion on yet")?;
        let from = handoff_from(&store, &session);
        let mut settings = store.settings.clone();
        settings.permissions.insert(profile.provider.as_str().to_string(), perm.to_string());
        // claimed under the store lock, like send_message: delete_profile
        // checks the running map for this profile under the same lock
        let mut running = state.running.lock().unwrap();
        if running.contains_key(&key) {
            return Err("a second opinion is already running".into());
        }
        running.insert(key.clone(), RunEntry::start(&profile.id));
        (profile, session, settings, bin, question, from)
    };
    let guard = RunGuard { running: state.running.clone(), session_id: key.clone() };
    // a folder with project settings the person hasn't trusted (folder_trust.rs),
    // worked out after the store lock (it may walk the tree and run git): no
    // row carries the card for a side run, so the window gets a typed error it
    // answers with "Trust this folder"; the guard drops the run's claim
    let folder = folder_gate_off(profile.provider, &session, &settings).await;
    if let folder_trust::Gate::Refuse(files) = &folder.gate {
        return Err(folder_trust::side_run_refusal(profile.provider, files));
    }
    // throwaway view of the session for the other CLI: no resume id, no
    // model/effort overrides from the main provider
    side_run_view(&mut session, &profile.id);
    settings.custom_instructions.clear();
    // the latest request follows the note as "Latest request:"
    let context = handoff::render_handoff(&session, &from, true);
    // Claude's own reviewer: the bare `/code-review` command (it must be
    // the message's first words) on the files this session changed
    let claude_review = native_review && profile.provider == Provider::Claude;
    let prompt = if claude_review {
        let mut paths: Vec<String> = Vec::new();
        for f in session.messages.iter().rev().filter_map(|m| m.turn.as_ref()).flat_map(|t| t.files.iter()) {
            if f.status != "D" && !paths.contains(&f.path) {
                paths.push(f.path.clone());
            }
        }
        engine::review_prompt(&paths, minor)
    } else { match &asked {
        Some(ask) => format!(
            "{context}\n\n---\nReview requested. Another agent is working on this task; \
             you only review. Do not modify files or run commands that change anything. \
             Look at the current state of the workspace and answer the review request \
             below: point out concrete problems, with file and line where you can. Be \
             brief.\n\nReview request: {ask}"
        ),
        None => format!(
            "{context}\n\n---\nSecond opinion requested. Another agent is working on this task; \
             you only review. Do not modify files or run commands that change anything. Answer \
             the latest request below in your own words: say what you would do, and point out \
             anything the other agent missed or got wrong. Be brief.\n\nLatest request: {question}"
        ),
    } };

    emit_event(&app, &key, StreamEvent::info("turn started"));
    let store_arc = state.store.clone();
    let running = state.running.clone();
    tauri::async_runtime::spawn(async move {
        let started = std::time::Instant::now();
        // Codex's own reviewer: the app-server under the read-only policy
        let review = if native_review && profile.provider == Provider::Codex {
            let (dir, base) = (session.workdir.clone(), session.worktree.as_ref().map(|w| w.base.clone()));
            let asked = asked.clone().unwrap_or_default();
            tokio::task::spawn_blocking(move || codex_rpc::review_target(&dir, base.as_deref(), &asked)).await.ok().flatten()
        } else {
            None
        };
        let spec = review.map(|target| {
            Rpc::Codex(codex_rpc::TurnSpec {
                writable_roots: None,
                policy: codex_rpc::policy(settings.permission(profile.provider)),
                resume: None,
                cwd: session.workdir.to_string_lossy().into_owned(),
                model: engine::model_for_profile(&profile, &session, &settings),
                effort: None,
                prompt: prompt.clone(),
                images: Vec::new(),
                unattended: false,
                compact: false,
                review: Some(target),
            })
        });
        // second opinions are read-only: never the supervised app-server
        let cmd = build_run_command_off(&store_arc, &running, &key, &bin, &profile, &session, &settings, &prompt, &[], spec.is_some(), false, engine::TurnGuards::default(), &folder).await;
        let mut res = run_attempt(&app, &store_arc, &running, &key, &profile.id, profile.provider, cmd, spec.clone(), false, None).await;
        let mut native = spec.is_some();
        // a codex without `review/start`: the review question on `exec`
        if native && res.rpc_failed && !turn_cancelled(&running, &key) {
            native = false;
            let cmd = build_run_command_off(&store_arc, &running, &key, &bin, &profile, &session, &settings, &prompt, &[], false, false, engine::TurnGuards::default(), &folder).await;
            res = run_attempt(&app, &store_arc, &running, &key, &profile.id, profile.provider, cmd, None, false, None).await;
        }
        {
            let mut st = store_arc.lock().unwrap();
            if let Some(sess) = st.sessions.get_mut(&session_id) {
                // a Claude review: its findings (ReportFindings), else its words
                let claude_findings = res.review.clone().filter(|_| claude_review);
                let text = if let Some(json) = &claude_findings {
                    json.clone()
                } else if res.agent_text.trim().is_empty() {
                    res.last_error.as_ref().map(|(m, _)| m.clone()).unwrap_or_default()
                } else {
                    res.agent_text.trim().to_string()
                };
                if !text.is_empty() {
                    let mut m = ChatMsg::new("agent", "second", text);
                    m.provider = Some(profile.provider);
                    m.profile_label = Some(profile.label.clone());
                    // the review Codex itself rendered (lib/diff-review.ts reads its format)
                    if native {
                        m.detail = Some("codex-review".into());
                    }
                    // Claude's reviewer: the findings as JSON (lib/diff-review.ts parseClaudeReview)
                    if claude_findings.is_some() {
                        m.detail = Some("claude-review".into());
                    }
                    let (tokens_in, tokens_out) = res.tally.real().unwrap_or((0, 0));
                    m.turn = Some(TurnMeta {
                        duration_ms: started.elapsed().as_millis() as u64,
                        steps: res.tool_lines.iter().filter(|m| m.role == "tool").count() as u32,
                        tokens_in,
                        tokens_out,
                        tokens_est: if tokens_in + tokens_out == 0 { res.tally.estimate() } else { 0 },
                        // a second opinion is its own fresh CLI session (and an
                        // endpoint's price isn't the CLI's own table's)
                        cost_usd: if profile.endpoint.is_some() {
                            None
                        } else {
                            turn_cost(profile.provider, None, None, &res.cost, res.cli_id.as_deref()).0
                        },
                        endpoint: profile.endpoint.is_some(),
                        ..Default::default()
                    });
                    sess.messages.push(m);
                    sess.updated_at = now();
                    let snap = sess.clone();
                    st.save_session(&snap);
                }
            }
        }
        // a review the person stopped is not a success: a workflow must not
        // take its partial text as the step's answer and carry on
        let stopped = turn_cancelled(&running, &key);
        drop(guard);
        emit_event(&app, &key, StreamEvent::Done { ok: !res.saw_error && !stopped });
    });
    Ok(())
}

// ---------- AI commit message / PR description ----------

/// A commit message or a pull request's title and description, written by
/// the session's own account (or another the person picked) on a read-only
/// side run — like a second opinion, but nothing is stored in the
/// transcript and nothing streams: the answer is the command's value and
/// only fills the Changes panel's boxes. It never commits, pushes or opens a
/// PR, and only the person's click starts it. The diff it reads is the
/// person's own, size-capped, with secret-looking files left out
/// (git_text.rs). `folder` = the extra folder whose repository it writes for
/// (multi_repo.rs); the side run itself still starts in the session's folder.
#[tauri::command]
async fn draft_git_text(
    session_id: String,
    // "commit" | "pr"
    kind: String,
    profile_id: Option<String>,
    folder: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<git_text::Draft, String> {
    let kind = git_text::Kind::parse(&kind).ok_or("unknown kind")?;
    // the repository whose changes it reads: checked before anything starts
    let repo = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    let key = format!("{session_id}{}", git_text::KEY_SUFFIX);
    let wanted = profile_id.clone();
    // (the keychain reads stay outside the store lock, like send_message)
    let target = {
        let store = state.store.lock().unwrap();
        let sid_profile = store.sessions.get(&session_id).map(|s| s.profile_id.clone());
        wanted.or(sid_profile).and_then(|id| store.profile(&id))
    };
    let token = target.as_ref().map(|p| (p.id.clone(), endpoint_token_present(p)));
    let early_bin = early_cli(&state, target.as_ref());
    let (profile, mut session, mut settings, bin) = {
        let store = state.store.lock().unwrap();
        let session = store.sessions.get(&session_id).ok_or("session not found")?.clone();
        let id = profile_id.as_deref().unwrap_or(&session.profile_id);
        let profile = store.profile(id).ok_or("profile not found")?;
        let perm = profile
            .provider
            .read_only_perm()
            .ok_or("this account has no read-only mode: pick another account for the text")?;
        let bin = cli_for(early_bin, &profile, &store.settings)
            .ok_or_else(|| format!("{} binary not found", profile.provider.binary_name()))?;
        installer::refuse_if_busy(profile.provider)?;
        billing_guard(&store.settings, &profile, token_read_for(&profile, &token)?)?;
        // the files are in flux while the agent works
        let mut running = state.running.lock().unwrap();
        if running.contains_key(&session_id) {
            return Err("wait for the running turn to finish".into());
        }
        if running.contains_key(&key) {
            return Err("a text is already being written".into());
        }
        running.insert(key.clone(), RunEntry::start(&profile.id));
        let mut settings = store.settings.clone();
        settings.permissions.insert(profile.provider.as_str().to_string(), perm.to_string());
        (profile, session, settings, bin)
    };
    let guard = RunGuard { running: state.running.clone(), session_id: key.clone() };
    // a folder with project settings the person hasn't trusted (folder_trust.rs),
    // worked out after the store lock (it may walk the tree and run git): no
    // row carries the card for a side run, so the window gets a typed error it
    // answers with "Trust this folder"; the guard drops the run's claim
    let folder = folder_gate_off(profile.provider, &session, &settings).await;
    if let folder_trust::Gate::Refuse(files) = &folder.gate {
        return Err(folder_trust::side_run_refusal(profile.provider, files));
    }
    // a throwaway view: no resume id, nothing of the main provider's overrides
    let (workdir, worktree) = (repo.dir, repo.worktree);
    side_run_view(&mut session, &profile.id);
    session.seed_context = None;
    session.pending_note = None;
    settings.custom_instructions.clear();
    let request = session.messages.iter().rev().find(|m| m.role == "user").map(|m| m.text.clone()).unwrap_or_default();
    // git reads + the prompt: off the async threads
    let prompt = tokio::task::spawn_blocking(move || {
        let info = gitops::info(&workdir, worktree.as_ref())?;
        if !info.repo {
            return Err("this folder isn't a git repository".to_string());
        }
        git_text::build_prompt(&workdir, kind, info.base.as_deref(), &request)
    })
    .await
    .map_err(|e| e.to_string())??;

    let store_arc = state.store.clone();
    let running = state.running.clone();
    let cmd = build_run_command_off(&store_arc, &running, &key, &bin, &profile, &session, &settings, &prompt, &[], false, false, silent_side_guards(), &folder).await;
    let res = run_attempt(&app, &store_arc, &running, &key, &profile.id, profile.provider, cmd, None, false, None).await;
    let cancelled = turn_cancelled(&running, &key);
    drop(guard);
    if cancelled {
        return Err("stopped".into());
    }
    let text = res.agent_text.trim().to_string();
    if text.is_empty() {
        return Err(res.last_error.map(|(m, _)| m).unwrap_or_else(|| "the account wrote nothing".into()));
    }
    git_text::parse_reply(&text).ok_or_else(|| "the account's reply was empty".to_string())
}

/// A side question (`/btw`): the session's own account answers read-only,
/// on a fork of the session's own CLI context where the CLI branches one
/// and the conversation is short (`side_chat::plan`), else with the handoff
/// note as context (also when the fork fails: `side_chat::answer`), plus the
/// earlier side exchanges. Renviel stores nothing of it; an OpenCode fork
/// stays in that account's own OpenCode session list (side_chat.rs).
/// Rejects with "stopped" when `stopTurn(<sid>::side)` ended it.
#[tauri::command(async)]
async fn side_chat(
    session_id: String,
    question: String,
    history: Vec<side_chat::Exchange>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<side_chat::Answer, String> {
    let question = question.trim().to_string();
    if question.is_empty() {
        return Err("ask a question first".into());
    }
    let key = format!("{session_id}{}", side_chat::KEY_SUFFIX);
    // (the keychain reads stay outside the store lock, like send_message)
    let target = {
        let store = state.store.lock().unwrap();
        store.sessions.get(&session_id).and_then(|s| store.profile(&s.profile_id))
    };
    let token = target.as_ref().map(|p| (p.id.clone(), endpoint_token_present(p)));
    let early_bin = early_cli(&state, target.as_ref());
    let (profile, mut session, mut settings, bin, from, main_running, live_fill) = {
        let store = state.store.lock().unwrap();
        let session = store.sessions.get(&session_id).ok_or("session not found")?.clone();
        let profile = store.profile(&session.profile_id).ok_or("profile not found")?;
        let perm = profile
            .provider
            .read_only_perm()
            .ok_or("this account has no read-only mode, so it can't answer a side question")?;
        let bin = cli_for(early_bin, &profile, &store.settings)
            .ok_or_else(|| format!("{} binary not found", profile.provider.binary_name()))?;
        installer::refuse_if_busy(profile.provider)?;
        billing_guard(&store.settings, &profile, token_read_for(&profile, &token)?)?;
        let from = handoff_from(&store, &session);
        let mut running = state.running.lock().unwrap();
        if running.contains_key(&key) {
            return Err("a side question is already being answered".into());
        }
        // the running main turn and how full its context is by now
        let main = running.get(&session_id);
        let (main_running, live_fill) = (main.is_some(), main.and_then(|e| e.fill));
        running.insert(key.clone(), RunEntry::start(&profile.id));
        let mut settings = store.settings.clone();
        settings.permissions.insert(profile.provider.as_str().to_string(), perm.to_string());
        (profile, session, settings, bin, from, main_running, live_fill)
    };
    let guard = RunGuard { running: state.running.clone(), session_id: key.clone() };
    // a folder with project settings the person hasn't trusted (folder_trust.rs),
    // worked out after the store lock (it may walk the tree and run git): no
    // row carries the card for a side run, so the window gets a typed error it
    // answers with "Trust this folder"; the guard drops the run's claim
    let folder = folder_gate_off(profile.provider, &session, &settings).await;
    if let folder_trust::Gate::Refuse(files) = &folder.gate {
        return Err(folder_trust::side_run_refusal(profile.provider, files));
    }
    // a fork of the session's own CLI context where the CLI branches one and
    // the conversation is short enough to read again (`side_chat::plan`:
    // Claude `--resume <id> --fork-session --no-session-persistence`, nothing
    // is written to the main session or anywhere else; OpenCode `-s <id>
    // --fork`, which OpenCode keeps in its own session list), else a
    // throwaway view (no resume id) with the note carrying the work. No
    // overrides either way. Fast mode is the main turns' switch: a side
    // question doesn't spend the plan faster unseen
    let plan = side_chat::plan(profile.provider, &session, main_running, live_fill);
    let pending = session.pending_note.take();
    session.cli_rewind = None;
    session.web_search = false;
    session.fast = false;
    session.seed_context = None;
    settings.custom_instructions.clear();

    let store_arc = state.store.clone();
    let running = state.running.clone();
    // both attempts run in this one `<sid>::side` claim (side_chat::answer);
    // each future borrows what it needs (copied references, no async closure)
    let (app, store_arc, running, key, bin, profile, settings, folder) = (&app, &store_arc, &running, &key, &bin, &profile, &settings, &folder);
    let (session, from, pending, history, question) = (&session, &from, &pending, &history, &question);
    let answer = side_chat::answer(
        plan,
        |attempt| async move {
            let res = match attempt {
                side_chat::Attempt::Fork => {
                    let mut fork = session.clone();
                    fork.fork_pending = true;
                    let prompt = side_chat::build_fork_prompt(pending.as_deref(), history, question);
                    // a fork only reads the session it branches: Claude writes no line of it
                    let guards = engine::TurnGuards { ephemeral: true, ..silent_side_guards() };
                    let cmd = build_run_command_off(store_arc, running, key, bin, profile, &fork, settings, &prompt, &[], false, false, guards, folder).await;
                    run_attempt(app, store_arc, running, key, &profile.id, profile.provider, cmd, None, false, None).await
                }
                side_chat::Attempt::Note => {
                    let mut view = session.clone();
                    view.cli_session_id = None;
                    view.fork_pending = false;
                    let context = handoff::render_handoff(&view, from, false);
                    let prompt = side_chat::build_prompt(&context, history, question);
                    let cmd = build_run_command_off(store_arc, running, key, bin, profile, &view, settings, &prompt, &[], false, false, silent_side_guards(), folder).await;
                    run_attempt(app, store_arc, running, key, &profile.id, profile.provider, cmd, None, false, None).await
                }
            };
            side_chat::Ran { text: res.agent_text, failed: res.saw_error, last_error: res.last_error }
        },
        || turn_cancelled(running, key),
    )
    .await;
    drop(guard);
    answer
}

/// What fills a Claude session's context, for the ring's panel
/// (context_breakdown.rs). None = there is nothing to show: another provider,
/// no conversation yet, one the CLI doesn't hold as shown (a pending rewind or
/// seed), a CLI that can't say it, a folder whose settings wait for trust.
#[tauri::command]
async fn context_breakdown_of(session_id: String, app: AppHandle, state: State<'_, AppState>) -> Result<Option<context_breakdown::Breakdown>, String> {
    let (profile, mut session, settings) = {
        let store = state.store.lock().unwrap();
        let session = store.sessions.get(&session_id).ok_or("session not found")?.clone();
        let profile = store.profile(&session.profile_id).ok_or("profile not found")?;
        (profile, session, store.settings.clone())
    };
    if profile.provider != Provider::Claude || session.cli_session_id.is_none() || session.cli_rewind.is_some() || session.seed_context.is_some() || installer::refuse_if_busy(Provider::Claude).is_err() {
        return Ok(None);
    }
    let (looked, set) = (app.clone(), settings.clone());
    let found = tauri::async_runtime::spawn_blocking(move || {
        let bin = engine::resolve_binary(Provider::Claude, &set)?;
        // no hook of the person's runs for a look at the numbers
        let quiet = store::app_dir().join("tmp").join("claude-no-hooks.json");
        std::fs::create_dir_all(quiet.parent()?).ok()?;
        store::write_private(&quiet, br#"{"disableAllHooks":true}"#).ok()?;
        Some((bin, quiet, cli_version_now(&looked, Provider::Claude)))
    })
    .await
    .ok()
    .flatten();
    let Some((bin, quiet, version)) = found else { return Ok(None) };
    // the files don't always say it (the Windows installer's copy, a path of
    // the person's own): then the CLI does
    let version = match version {
        Some(v) => Some(v),
        None => context_breakdown::printed_version(&bin).await,
    };
    if !context_breakdown::answers(version.as_deref()) {
        return Ok(None);
    }
    let folder = folder_gate_off(profile.provider, &session, &settings).await;
    if matches!(folder.gate, folder_trust::Gate::Refuse(_)) {
        return Ok(None);
    }
    // a fork that keeps nothing, and no message: the session isn't touched
    session.fork_pending = true;
    let guards = engine::TurnGuards { ephemeral: true, task_list: settings.claude_task_list, ..Default::default() };
    let key = format!("{session_id}::context");
    let mut cmd = build_run_command_off(&state.store, &state.running, &key, &bin, &profile, &session, &settings, "", &[], false, true, guards, &folder).await;
    cmd.arg("--settings").arg(&quiet).env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    Ok(context_breakdown::read(cmd).await)
}

// ---------- handoff / switching ----------

/// Who a handoff note names as the previous agent: the account that handled
/// the latest request. That is the session's own one unless a switch whose
/// message never went out came after it (`handoff::previous_agent`) — then
/// the session's account hasn't run anything yet.
fn handoff_from(store: &store::Store, session: &Session) -> String {
    match handoff::previous_agent(&session.messages) {
        Some((provider, label)) => handoff::agent_label(provider, &label),
        None => store
            .profile(&session.profile_id)
            .map(|p| handoff::agent_label(Some(p.provider), &p.label))
            .unwrap_or_else(|| "another agent".into()),
    }
}

/// A copy of a handoff note under ~/.renviel/handoffs/<session>/ — never in
/// the user's repo. It quotes the user's requests and the agent's last
/// reply, so only this user may read it. Millisecond names: a note
/// rendered again at send time must not overwrite the one picked a moment
/// earlier (or an older record's).
fn save_handoff_doc(session_id: &str, doc: &str) -> Result<PathBuf, String> {
    let dir = store::app_dir().join("handoffs").join(session_id);
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join(format!("{}.md", chrono::Utc::now().timestamp_millis()));
    store::write_private(&path, doc.as_bytes()).map_err(|e| e.to_string())?;
    Ok(path)
}

#[tauri::command(async)]
fn preview_handoff(
    session_id: String,
    target_profile_id: String,
    // true = the latest user message is resent with the note (usage-limit
    // switch and retry); else the note rides on a new message and must
    // name that request itself
    resend: Option<bool>,
    state: State<AppState>,
) -> Result<HandoffPreview, String> {
    let store = state.store.lock().unwrap();
    let session = store.sessions.get(&session_id).ok_or("session not found")?;
    let target = store.profile(&target_profile_id).ok_or("profile not found")?;
    // the next agent gets Renviel's tools (renviel_tools.rs): a shortened
    // note may point it at session_read for the rest
    let read_only = target.provider.is_read_only_perm(store.settings.permission(target.provider)) || session.only_reads(target.provider);
    let tools = store.settings.agent_tools && renviel_tools::reaches(&target, read_only);
    // a running turn's request, reply, files and error are only persisted
    // when it ends — a note rendered now would miss all of them. The app
    // renders it when the target is picked and, if the transcript changed
    // by then (edit, retry, undo), again right before the switch — both
    // only while the session is idle.
    if state.running.lock().unwrap().contains_key(&session_id) {
        return Err("wait for the running turn to finish".into());
    }

    let from = handoff_from(&store, session);
    // the note travels inline with the next message; the copy backs the
    // chat's switch divider (switch_provider reads it)
    let doc = handoff::render_handoff_for(session, &from, resend.unwrap_or(false), tools);
    let path = save_handoff_doc(&session.id, &doc)?;
    Ok(HandoffPreview { doc_path: path, doc: doc.clone(), prompt: doc })
}

/// The throwaway view a side run (second opinion, a workflow's review step,
/// the diff review, the commit / PR text) runs on: another account, no resume
/// id, none of the main turns' overrides. Fast mode included: the session's
/// switch is for its own turns, and the side run's account (maybe an API-key
/// one) would otherwise go at the priority tier with no switch shown for it.
fn side_run_view(session: &mut Session, profile_id: &str) {
    session.profile_id = profile_id.to_string();
    session.cli_session_id = None;
    session.model = None;
    session.effort = None;
    session.fork_pending = false;
    session.web_search = false;
    session.fast = false;
}

/// Switch the session to a different profile. Resets the provider-side
/// conversation (new cli session on next send) and records the handoff.
/// `keep` truncates the transcript to that many messages in the same step
/// (switch & retry drops the dead turn): truncating afterwards would also
/// drop the divider pushed here.
#[tauri::command(async)]
fn switch_provider(
    session_id: String,
    target_profile_id: String,
    handoff_doc_path: Option<String>,
    keep: Option<usize>,
    state: State<AppState>,
) -> Result<Session, String> {
    let mut store = state.store.lock().unwrap();
    refuse_while_running(&state, &session_id)?;
    let target = store.profile(&target_profile_id).ok_or("profile not found")?;
    if !store.sessions.contains_key(&session_id) {
        return Err("session not found".into());
    }
    let cur_id = store.sessions[&session_id].profile_id.clone();
    let from = store.profile(&cur_id);
    let from_provider = from.as_ref().map(|p| p.provider);
    let (from_id, from_label) = match &from {
        Some(p) => (Some(p.provider.as_str().to_string()), p.label.clone()),
        None => handoff::gone_side(&store.sessions[&session_id].messages),
    };
    let settings = store.settings.clone();
    {
        let sess = store.sessions.get_mut(&session_id).unwrap();
        if let Some(keep) = keep {
            sess.messages.truncate(keep);
        }
        // picking an account switches right away (the header, account menu
        // and model list follow at once); the note waits in the divider for
        // the next message. Picking again before anything was sent replaces
        // that divider — one switch from the account that did the work —
        // and going back to that account undoes the switch outright.
        // the context reading belongs to the previous account's last turn
        sess.clear_context();
        let owed = if keep.is_none() {
            handoff::replace_owed_switch(sess)
        } else {
            None
        };
        if let Some(prev) = &owed {
            if prev.undo.get("profile_id").and_then(|v| v.as_str()) == Some(target_profile_id.as_str()) {
                let s = |k: &str| prev.undo.get(k).and_then(|v| v.as_str()).map(String::from);
                sess.profile_id = target_profile_id.clone();
                sess.cli_session_id = s("cli_session_id");
                sess.model = s("model");
                sess.effort = s("effort");
                sess.last_model = s("last_model");
                sess.seed_context = s("seed_context");
                sess.fork_pending = prev.undo.get("fork_pending").and_then(|v| v.as_bool()).unwrap_or(false);
                sess.fast = prev.undo.get("fast").and_then(|v| v.as_bool()).unwrap_or(false);
                sess.updated_at = now();
                let out = sess.clone();
                store.save_session(&out);
                return Ok(out);
            }
        }
        let from_model = sess
            .last_model
            .clone()
            .or_else(|| sess.model.clone())
            .or_else(|| from_provider.and_then(|p| settings.model(p)));
        // what this switch replaced, so switching straight back restores it
        let undo = match &owed {
            Some(prev) => prev.undo.clone(),
            None if keep.is_none() => json!({
                "profile_id": cur_id,
                "cli_session_id": sess.cli_session_id,
                "model": sess.model,
                "effort": sess.effort,
                "last_model": sess.last_model,
                "seed_context": sess.seed_context,
                "fork_pending": sess.fork_pending,
                "fast": sess.fast,
            }),
            None => serde_json::Value::Null,
        };
        // a model/effort override belongs to its provider — another CLI would
        // reject e.g. `--model gpt-5-codex`
        if from_provider != Some(target.provider) {
            sess.model = None;
            sess.effort = None;
        }
        // Fast mode was switched on for the account it was on: another one
        // (maybe an API-key Codex, maybe a CLI with no such switch) starts off
        if cur_id != target_profile_id {
            sess.fast = false;
            // so was Codex's persistent mode: it can use up that account's plan
            sess.effort = sess.effort.take().filter(|e| e != catalog::CODEX_PERSISTENT);
            // what the old account's CLI ran says nothing of the new one's
            sess.last_model = None;
        }
        sess.profile_id = target_profile_id.clone();
        // the model the next turn runs on the new account, as the picker
        // names it (no "default model": there is no Auto)
        let to_model = engine::model_for_profile(&target, sess, &settings);
        sess.cli_session_id = None;
        // no provider session is left to branch natively
        sess.fork_pending = false;
        let note = handoff_doc_path
            .as_ref()
            .and_then(|p| std::fs::read_to_string(p).ok());
        // a fork that hasn't run yet: the note describes the same copied
        // transcript as its seed — run_turn would prepend both
        if note.is_some() {
            sess.seed_context = None;
        }
        if let Some(p) = handoff_doc_path {
            sess.handoffs.push(HandoffRecord {
                ts: now(),
                from_profile: owed
                    .as_ref()
                    .and_then(|o| o.from.get("label").and_then(|l| l.as_str()).map(String::from))
                    .unwrap_or_else(|| from_label.clone()),
                to_profile: target.label.clone(),
                doc_path: PathBuf::from(p),
            });
        }
        // visible divider: who handed over to whom, with models; the note
        // the new agent received rides along for "show handoff"
        let from_side = match owed {
            Some(o) => o.from,
            None => json!({ "provider": from_id, "label": from_label, "model": from_model }),
        };
        let mut body = json!({
            "from": from_side,
            "to": { "provider": target.provider, "label": target.label, "model": to_model },
        });
        if !undo.is_null() {
            body["undo"] = undo;
        }
        let mut div = ChatMsg::new("system", "switch", body.to_string());
        div.provider = Some(target.provider);
        div.profile_label = Some(target.label.clone());
        div.detail = note;
        sess.messages.push(div);
        sess.updated_at = now();
    }
    let out = store.sessions.get(&session_id).unwrap().clone();
    store.save_session(&out);
    Ok(out)
}

// ---------- settings ----------

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    // http(s) links (docs, ⌘-click in chat) and mailto — nothing that can
    // name a local file or app ([`browser_url`] decides, and re-encodes it)
    if browser_url(&url).is_none() {
        return Err("invalid url".into());
    }
    open_in_browser(&url).map_err(|e| e.to_string())
}

// Returns the actual traffic-light button frames (close/minimize/zoom) in
// window coordinates with a top-left origin — lets the frontend park chrome
// next to them regardless of how AppKit laid them out this run.
// A `Window`, not a `WebviewWindow`: that argument fails to resolve while the
// in-app browser's child webview is in the window (see `main_window`), and
// the insets went stale on every resize / full screen with a page open.
#[cfg(target_os = "macos")]
#[tauri::command]
fn traffic_lights(window: tauri::Window) -> Result<Vec<[f64; 4]>, String> {
    use objc2_app_kit::{NSWindow, NSWindowButton};
    let raw = window.ns_window().map_err(|e| e.to_string())?;
    if raw.is_null() {
        return Err("nil ns_window".into());
    }
    let ns: &NSWindow = unsafe { &*(raw as *const NSWindow) };
    let win_h = ns.frame().size.height;
    // full screen: the lights are hidden (they only slide in with the menu
    // bar), so they take no room: x and width 0 put the top bar's buttons at
    // the window's left edge, while the centre line (y, height) stays the same
    let full = ns.styleMask().contains(objc2_app_kit::NSWindowStyleMask::FullScreen);
    let mut out = Vec::with_capacity(3);
    for b in [
        NSWindowButton::CloseButton,
        NSWindowButton::MiniaturizeButton,
        NSWindowButton::ZoomButton,
    ] {
        let btn = ns.standardWindowButton(b).ok_or("missing window button")?;
        let r = btn.convertRect_toView(btn.bounds(), None);
        out.push([
            if full { 0.0 } else { r.origin.x },
            win_h - r.origin.y - r.size.height,
            if full { 0.0 } else { r.size.width },
            r.size.height,
        ]);
    }
    Ok(out)
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn traffic_lights(_window: tauri::Window) -> Result<Vec<[f64; 4]>, String> {
    Ok(Vec::new())
}

/// The main window's language ("en" | "tr", "system" already resolved): the
/// tray icon's menu and the macOS menu bar follow it (native_menus.rs).
#[tauri::command]
fn set_menu_language(app: AppHandle, language: String) -> Result<(), String> {
    // AppKit's own items follow the stored setting from the next launch
    #[cfg(target_os = "macos")]
    {
        let setting = app.state::<AppState>().store.lock().unwrap().settings.language.clone();
        native_menus::pin_appkit_language(&setting);
    }
    native_menus::apply(&app, &language).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_settings(state: State<AppState>) -> Settings {
    state.store.lock().unwrap().settings.clone()
}

#[tauri::command]
fn update_settings(mut settings: Settings, state: State<AppState>, app: AppHandle) -> Result<(), String> {
    store::settings_open()?;
    // store MCP name/command trimmed — the way Settings validates and tests
    // them (" npx" passed both, then no CLI could spawn it)
    settings.mcp_servers.iter_mut().for_each(|s| {
        s.name = s.name.trim().to_string();
        s.command = s.command.trim().to_string();
    });
    // a quick action without a command does nothing
    settings.quick_actions.iter_mut().for_each(|a| {
        a.name = a.name.trim().to_string();
        a.command = a.command.trim().to_string();
    });
    settings.quick_actions.retain(|a| !a.command.is_empty());
    custom_cli::clean(&mut settings.custom_clis);
    // a check without a command or a folder does nothing; one line per command
    check::clean(&mut settings.checks);
    appearance::clean(&mut settings.appearance);
    // an imported file may still carry legacy / retired values
    settings.migrate();
    // the servers' env values go into the system keychain, a reference in
    // their place (mcp_secrets.rs); written outside the store's lock (a
    // keychain access can wait on a prompt)
    let stored = state.store.lock().unwrap().settings.mcp_servers.clone();
    mcp_secrets::stash(&mut settings.mcp_servers, &stored);
    let mut store = state.store.lock().unwrap();
    automations::reconcile(&mut settings.automations, &store.settings.automations);
    // the trusted folders change only through `trust_folder` / `untrust_folder`:
    // a settings object from the webview (or an import) never carries them
    folder_trust::keep_stored(&mut settings, &store.settings);
    computer_use::keep_stored(&mut settings, &store.settings);
    // a model / effort id goes on a command line as one token: a changed one
    // that is a flag, has spaces or is absurdly long is refused (an imported
    // file's `--yolo` must not become an option of every turn)
    settings.models.values_mut().chain(settings.efforts.values_mut()).for_each(|v| *v = v.trim().to_string());
    settings.check_choice_ids(&store.settings)?;
    // re-register the global hotkey first — an invalid / taken accelerator
    // rejects the save instead of silently leaving no hotkey
    settings.capture_hotkey = settings.capture_hotkey.trim().to_string();
    if settings.global_hotkey != store.settings.global_hotkey || settings.capture_hotkey != store.settings.capture_hotkey {
        if let Err(e) = apply_hotkey(&app, &settings.global_hotkey, &settings.capture_hotkey) {
            let _ = apply_hotkey(&app, &store.settings.global_hotkey, &store.settings.capture_hotkey);
            return Err(e);
        }
    } else if hotkey_error().is_some() {
        // the same combo failed earlier (another app held it at launch) —
        // try again, but an unchanged combo must not block saving the rest
        let _ = apply_hotkey(&app, &settings.global_hotkey, &settings.capture_hotkey);
    }
    let mcp_changed = settings.mcp_servers != store.settings.mcp_servers;
    // the window's own colour follows a new theme (`paint_main_ground`)
    let theme_changed = (settings.theme != store.settings.theme).then(|| settings.theme.clone());
    let freed = mcp_secrets::removed_ids(&store.settings.mcp_servers, &settings.mcp_servers);
    store.settings = settings;
    store.save_settings()?;
    // a removed server's (or replaced value's) items, once no file names them
    mcp_secrets::delete(freed);
    if mcp_changed {
        sync_all_mcp_files(state.store.clone());
    }
    // (painting a window and island::sync may come back for the store lock)
    drop(store);
    if let Some(t) = theme_changed {
        paint_grounds(&app, &t);
    }
    // session windows follow the theme, language, zoom and density (they never write settings)
    let _ = app.emit("settings-changed", ());
    // the notch island follows its switch
    island::sync(&app);
    Ok(())
}

/// Rewrite every profile's MCP config files after the server list changed
/// (off the main thread): a removed server's env secrets must not wait in
/// profile homes for a turn that may never come. Sweeps run one at a time
/// and read the latest settings, so the last save always wins — under the
/// MCP file lock a turn takes while it writes its files (build_run_command_off).
fn sync_all_mcp_files(store: SharedStore) {
    std::thread::spawn(move || {
        // only isolated homes — never files in the user's own CLI homes
        let (ids, servers): (Vec<String>, _) = {
            let st = store.lock().unwrap();
            (st.profiles.iter().filter(|p| p.home_dir.is_some()).map(|p| p.id.clone()).collect(), st.settings.mcp_servers.clone())
        };
        // the servers' keychain values before the locks (a read can wait on a prompt)
        mcp_secrets::warm(&servers);
        // one account at a time, under its own lock then the global one
        // (engine::files_locks; never two accounts at once). An account a
        // plugin install holds waits until the others are done.
        let mut busy = Vec::new();
        for id in ids {
            match engine::try_files_locks(&id) {
                Some(_files) => sync_mcp_files_of(&store, &id),
                None => busy.push(id),
            }
        }
        for id in busy {
            let _files = engine::files_locks(&id);
            sync_mcp_files_of(&store, &id);
        }
    });
}

/// One account's MCP files from the latest settings, read under its locks so
/// the last writer always had the latest server list.
fn sync_mcp_files_of(store: &SharedStore, id: &str) {
    let (profile, settings) = {
        let st = store.lock().unwrap();
        (st.profiles.iter().find(|p| p.id == id && p.home_dir.is_some()).cloned(), st.settings.clone())
    };
    if let Some(p) = profile {
        engine::sync_mcp_files(&p, &settings);
    }
}

/// Why the saved global hotkey isn't registered right now (None = active or
/// turned off). Launch has no UI to report a failure, so Settings → Keyboard
/// reads it through `hotkey_status`.
static HOTKEY_ERROR: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

fn hotkey_error() -> Option<String> {
    HOTKEY_ERROR.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// The registered window-snapshot shortcut's id (0 = none): the shortcut
/// handler tells it from the window toggle by it.
static CAPTURE_SHORTCUT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// (Re)register the window-toggle and window-snapshot accelerators; "" turns
/// one off. The outcome is remembered for `hotkey_status`.
fn apply_hotkey(app: &AppHandle, accel: &str, capture: &str) -> Result<(), String> {
    let res = register_hotkey(app, accel, capture);
    *HOTKEY_ERROR.lock().unwrap_or_else(|e| e.into_inner()) = res.as_ref().err().cloned();
    res
}

fn parse_accel(accel: &str) -> Result<tauri_plugin_global_shortcut::Shortcut, String> {
    accel
        .parse::<tauri_plugin_global_shortcut::Shortcut>()
        .map_err(|e| format!("invalid shortcut “{accel}”: {e}"))
}

fn register_hotkey(app: &AppHandle, accel: &str, capture: &str) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    CAPTURE_SHORTCUT.store(0, Ordering::SeqCst);
    let (accel, capture) = (accel.trim(), capture.trim());
    let toggle = if accel.is_empty() { None } else { Some(parse_accel(accel)?) };
    let snap = if capture.is_empty() { None } else { Some(parse_accel(capture)?) };
    if let (Some(a), Some(b)) = (toggle, snap) {
        if a.id() == b.id() {
            return Err(format!("“{capture}” is already the shortcut that shows the window"));
        }
    }
    if let Some(sc) = toggle {
        gs.register(sc)
            .map_err(|e| format!("“{accel}” is unavailable (another app may use it): {e}"))?;
    }
    if let Some(sc) = snap {
        gs.register(sc)
            .map_err(|e| format!("“{capture}” is unavailable (another app may use it): {e}"))?;
        CAPTURE_SHORTCUT.store(sc.id(), Ordering::SeqCst);
    }
    // unregister_all above also took computer use's Esc
    computer_use::reregister(app);
    Ok(())
}

/// Settings → Keyboard: is the saved hotkey actually registered? `retry`
/// registers it again first (the app that held the combo may be gone) —
/// Save can't do that, it stays disabled while nothing changed.
#[tauri::command]
fn hotkey_status(retry: bool, app: AppHandle, state: State<AppState>) -> Option<String> {
    if retry {
        let (accel, capture) = {
            let st = state.store.lock().unwrap();
            (st.settings.global_hotkey.clone(), st.settings.capture_hotkey.clone())
        };
        let _ = apply_hotkey(&app, &accel, &capture);
    }
    hotkey_error()
}

/// Factory defaults — Settings → Data "Reset to defaults" stages these.
#[tauri::command]
fn default_settings() -> Settings {
    Settings::default()
}

/// Settings → Storage: what Renviel and each account's CLI keep on disk, per
/// provider, and the largest sessions (disk_usage.rs). The store is read under
/// its lock; the folders are walked after it is released.
#[tauri::command(async)]
fn disk_usage(state: State<AppState>) -> disk_usage::DiskUsage {
    let (profiles, sessions) = {
        let st = state.store.lock().unwrap();
        let sessions: Vec<disk_usage::SessionRef> = st
            .sessions
            .values()
            .map(|s| disk_usage::SessionRef {
                id: s.id.clone(),
                title: s.title.clone(),
                profile_id: s.profile_id.clone(),
                cli_session_id: s.cli_session_id.clone(),
            })
            .collect();
        (st.profiles.clone(), sessions)
    };
    disk_usage::scan(&store::app_dir(), &profiles, &sessions)
}

/// Settings → Data: reveal Renviel's data or log folder in Finder/Explorer.
#[tauri::command]
fn reveal_dir(kind: String) -> Result<(), String> {
    let dir = match kind.as_str() {
        "data" => store::app_dir(),
        "logs" => store::app_dir().join("logs"),
        _ => return Err("unknown folder".into()),
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    let r = quiet_cmd("explorer").arg(&dir).spawn();
    #[cfg(not(target_os = "windows"))]
    let r = hand_over(std::process::Command::new("open").arg(&dir));
    r.map(|_| ()).map_err(|e| e.to_string())
}

#[derive(Serialize)]
struct UpdateInfo {
    version: String,
    current_version: String,
    notes: Option<String>,
    /// when the offered build was made (feed pub_date, epoch seconds) — the
    /// dialog shows it when the version number is the same
    built: Option<i64>,
    /// the release asks to be installed (the feed's `required`, release.sh
    /// --required): the card offers no "Remind me later". The feed itself is
    /// unsigned, so this only hides a button; it never installs anything
    required: bool,
    /// macOS: this account can't install it (`update_takes_over_the_app`):
    /// the card says who can at once, and nothing installs by itself
    needs_owner: bool,
    /// macOS: this copy runs from its disk image or from the read-only place
    /// macOS put it in (`runs_from_read_only`): the card says to move it to
    /// Applications, and nothing installs by itself
    needs_move: bool,
}

/// When this build was made (release.sh's RENVIEL_BUILD_TS, epoch seconds;
/// 0 = a local build).
fn build_ts() -> i64 {
    env!("RENVIEL_BUILD_TS").parse().unwrap_or(0)
}

/// A build release.sh made. A copy built from source (a contributor's, a
/// fork's) isn't one: it never takes the official update, which would replace
/// it with another app at its next launch, and it isn't counted
/// (usage_ping.rs). RENVIEL_OFFICIAL=1 lets a local build try both.
pub(crate) fn official_build() -> bool {
    is_official(build_ts(), std::env::var("RENVIEL_OFFICIAL").ok().as_deref())
}

fn is_official(built: i64, asked: Option<&str>) -> bool {
    built > 0 || asked == Some("1")
}

/// The feed offers an update when its version is higher — or, while the
/// version stays at the same number through the beta, when it is the same
/// version built later (release.sh writes the build time as `pub_date`). A
/// local build (0) only takes a higher version.
fn update_is_newer<V: PartialOrd>(current: &V, remote: &V, remote_built: Option<i64>, built: i64) -> bool {
    if remote != current {
        return remote > current;
    }
    built > 0 && remote_built.is_some_and(|r| r > built)
}

#[derive(Serialize)]
struct BuildInfo {
    version: String,
    /// epoch seconds, 0 = a local build
    built: i64,
}

#[tauri::command]
fn build_info(app: AppHandle) -> BuildInfo {
    BuildInfo { version: app.package_info().version.to_string(), built: build_ts() }
}

/// Release feed per channel, in this repository's releases. Stable = the
/// GitHub "latest" release; beta = a rolling release tagged `beta` (GitHub's /latest skips prereleases).
fn update_endpoint(channel: &str) -> &'static str {
    match channel {
        "beta" => "https://github.com/therwn/renviel/releases/download/beta/latest.json",
        _ => "https://github.com/therwn/renviel/releases/latest/download/latest.json",
    }
}

#[tauri::command]
async fn update_check(
    channel: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<UpdateInfo>, String> {
    use tauri_plugin_updater::UpdaterExt;
    if !official_build() {
        return Ok(None);
    }
    let url = tauri::Url::parse(update_endpoint(&channel)).map_err(|e| e.to_string())?;
    let exiting = app.clone();
    let updater = app
        .updater_builder()
        // Windows: `download_and_install` starts the NSIS installer and calls
        // `std::process::exit(0)` itself, so `update_install` never gets to
        // its own `kill_all_children` — running turns and terminal shells
        // would outlive Renviel. This hook runs right before that exit; it
        // replaces the plugin's default one, hence `cleanup_before_exit` too
        .on_before_exit(move || {
            kill_all_children(&exiting);
            exiting.cleanup_before_exit();
        })
        .version_comparator(|current, remote| {
            update_is_newer(&current, &remote.version, remote.pub_date.map(|d| d.unix_timestamp()), build_ts())
        })
        .endpoints(vec![url])
        .and_then(|b| b.build())
        .map_err(|e| e.to_string())?;
    let found = updater.check().await.map_err(|e| e.to_string())?;
    // The feed's `pub_date` is unsigned, so on its own a replayed older (but
    // validly signed) build could pass the comparator above. The signature's
    // own timestamp decides what is OFFERED here; `update_install` checks
    // again once the plugin has verified the signature against the download.
    let signed = match found.as_ref().map(|u| update_guard::check(&u.signature, build_ts())) {
        Some(Err(why)) => {
            *state.pending_update.lock().unwrap() = None;
            return Err(why.to_string());
        }
        Some(Ok(s)) => Some(s),
        None => None,
    };
    let info = found.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        notes: u.body.clone(),
        // the signed time, not the feed's (a build date the dialog shows)
        built: signed.as_ref().map(|s| s.timestamp).or_else(|| u.date.map(|d| d.unix_timestamp())),
        required: feed_required(&u.raw_json),
        needs_owner: update_needs_owner(),
        needs_move: update_needs_move(),
    });
    *state.pending_update.lock().unwrap() = found;
    Ok(info)
}

/// The feed's `required: true` (release.sh --required); anything else is false.
fn feed_required(raw: &serde_json::Value) -> bool {
    raw.get("required").and_then(serde_json::Value::as_bool).unwrap_or(false)
}

/// The update `update_check` found, left in place for a retry.
fn pending_for_install<T: Clone>(pending: &Mutex<Option<T>>) -> Result<T, String> {
    pending.lock().unwrap_or_else(|e| e.into_inner()).clone().ok_or_else(|| "no update pending — check again".to_string())
}

/// Download + install the update found by `update_check`, emitting
/// `update-progress` {got, total}. The frontend relaunches afterwards on
/// macOS; on Windows the installer ends the app, announced by
/// `update-restarting` UPDATE_RELAUNCH_MS before it runs.
#[tauri::command]
async fn update_install(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    // a copy, not `take`: a failed download or install must leave the update
    // pending, or "Try again" / "Update now" could only say "check again"
    // (a successful install relaunches the app, so nothing needs clearing)
    let update = pending_for_install(&state.pending_update)?;
    // before the download: a copy nothing can be written over
    #[cfg(target_os = "macos")]
    if update_needs_move() {
        return Err(UPDATE_NEEDS_MOVE.into());
    }
    // and an install this account can't do without
    // handing it the app another account owns
    #[cfg(target_os = "macos")]
    if update_needs_owner() {
        return Err(UPDATE_NEEDS_OWNER.into());
    }
    let mut got: u64 = 0;
    let mut shown: Option<u64> = None;
    let mut sent: Option<u64> = None;
    #[cfg(target_os = "windows")]
    let started = std::time::Instant::now();
    let app2 = app.clone();
    // download and install apart (the plugin's one-step helper does both at once):
    // `download` verifies the signature against the bytes, so only now is its
    // signed timestamp authentic, and an older build is refused BEFORE the
    // installer runs
    let bytes = update
        .download(
            move |chunk, total| {
                got += chunk as u64;
                // one event per step, not per chunk: thousands of chunk events
                // reached the webview in a burst after a fast download, so the
                // button jumped from empty to full (owner, 2026-12-02)
                let step = progress_step(got, total);
                if sent != Some(step) {
                    sent = Some(step);
                    let _ = app2.emit("update-progress", json!({ "got": got, "total": total }));
                }
                // the taskbar button fills too (Windows), once per percent
                let pct = taskbar_percent(got, total);
                if pct != shown {
                    shown = pct;
                    taskbar_progress(&app2, pct);
                }
            },
            || {},
        )
        .await
        .map_err(|e| {
            taskbar_progress(&app, None);
            e.to_string()
        })?;
    if let Err(why) = update_guard::check(&update.signature, build_ts()) {
        // the signed build is refused: don't keep offering it
        *state.pending_update.lock().unwrap() = None;
        taskbar_progress(&app, None);
        return Err(why.to_string());
    }
    // Windows: the installer ends this process inside `install`, so the
    // frontend's wait for its eased fill (lib/update.ts MIN_FILL_MS) never
    // runs there; wait here instead, or a fast download closes the window
    // with the button half full
    #[cfg(target_os = "windows")]
    {
        if let Some(left) = std::time::Duration::from_millis(UPDATE_MIN_FILL_MS).checked_sub(started.elapsed()) {
            tokio::time::sleep(left).await;
        }
        // and the window goes quiet with the mark first (RelaunchCover, or the
        // launch install's gathered dots), as on macOS before its relaunch:
        // the installer ended the app mid-fill with nothing on screen.
        // A failed install after it still returns the
        // error, and the frontend lets the window back.
        let _ = app.emit("update-restarting", ());
        tokio::time::sleep(std::time::Duration::from_millis(UPDATE_RELAUNCH_MS)).await;
    }
    update.install(bytes).map_err(|e| {
        taskbar_progress(&app, None);
        e.to_string()
    })?;
    // macOS: the bundle was swapped in place and the frontend relaunches —
    // CLIs/terminals would be orphaned by that (Windows never gets here,
    // see the updater's `on_before_exit` in `update_check`)
    kill_all_children(&app);
    Ok(())
}

/// macOS: the update this account doesn't install (lib/update.ts
/// UPDATE_NEEDS_OWNER). The plugin stages the new app as this account and,
/// when it can't replace the installed one, asks for an administrator's
/// password and has root swap the staged copy in, owner and all: a standard
/// account updating the app an administrator installed would then own the
/// copy every account of the Mac launches, and could change it later
/// without that password. Whoever owns it, or an
/// administrator, updates it instead.
#[cfg(target_os = "macos")]
const UPDATE_NEEDS_OWNER: &str = "update-needs-owner";

/// This account can't install an update without taking over the app
/// another account owns (`update_takes_over_the_app`). Never on Windows.
#[cfg(target_os = "macos")]
fn update_needs_owner() -> bool {
    installed_bundle().is_some_and(|b| update_takes_over_the_app(&b))
}

#[cfg(not(target_os = "macos"))]
fn update_needs_owner() -> bool {
    false
}

/// macOS: this copy can't be replaced where it runs (lib/update.ts
/// UPDATE_NEEDS_MOVE).
#[cfg(target_os = "macos")]
const UPDATE_NEEDS_MOVE: &str = "update-needs-move";

#[cfg(target_os = "macos")]
fn update_needs_move() -> bool {
    installed_bundle().is_some_and(|b| runs_from_read_only(&b))
}

#[cfg(not(target_os = "macos"))]
fn update_needs_move() -> bool {
    false
}

/// An app opened from its disk image, or one macOS runs from a random read-only
/// mount because it was never moved after the download (app translocation,
/// `…/AppTranslocation/<uuid>/d/Renviel.app`): an update has nothing to replace.
#[cfg(target_os = "macos")]
fn runs_from_read_only(bundle: &std::path::Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    if bundle.components().any(|c| c.as_os_str() == "AppTranslocation") {
        return true;
    }
    let Ok(path) = std::ffi::CString::new(bundle.as_os_str().as_bytes()) else { return false };
    // SAFETY: statfs is plain data, and the path is NUL-terminated and outlives the call
    let mut fs: libc::statfs = unsafe { std::mem::zeroed() };
    unsafe { libc::statfs(path.as_ptr(), &mut fs) == 0 && fs.f_flags & libc::MNT_RDONLY as u32 != 0 }
}

/// The relaunch after an update. The process plugin's `relaunch` goes
/// through Tauri's `process::restart`, which on macOS runs `open -n -g`: a
/// background launch, and macOS 14+ then refuses the new window's later
/// `set_focus`, so Renviel came back behind the window in front even when
/// the person had just pressed Update in it, and its What's new played to
/// nobody (owner, 2026-12-08). This one opens the bundle the same way, and
/// without `-g` when a Renviel window has the focus, so it comes back where
/// the person is. With another app in front (an install that waited for the
/// turns to finish, the launch install, a person who went elsewhere during
/// the download) it stays in the background as before, and doesn't take the
/// keys from the app they are typing in; What's new
/// then waits for the window to come to the front. Running turns and shells
/// stop first, and `cleanup_before_exit` drops the instance gate's socket,
/// or the new version would hand its launch to this one. A sync command: it
/// runs on the main thread, as `cleanup_before_exit` wants (the tray).
/// Anything that fails falls back to Tauri's own restart (and `tauri dev`,
/// with no bundle, always does). Windows never calls it: its installer
/// relaunches.
#[tauri::command]
fn update_relaunch(app: AppHandle) {
    // read before anything closes: a Renviel window has the keys
    #[cfg(target_os = "macos")]
    let front = app.windows().values().any(|w| w.is_focused().unwrap_or(false));
    kill_all_children(&app);
    #[cfg(target_os = "macos")]
    if let Some(bundle) = installed_bundle() {
        app.cleanup_before_exit();
        let opened = std::process::Command::new("/usr/bin/open")
            .args(relaunch_open_flags(front))
            .arg(&bundle)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        if opened {
            std::process::exit(0);
        }
        eprintln!("update relaunch: open {} failed, restarting the usual way", bundle.display());
        tauri::process::restart(&app.env());
    }
    app.restart();
}

/// `open`'s flags for the relaunch: always a new instance (`-n`: this one is
/// still running), in the background (`-g`) unless Renviel was in front.
#[cfg(target_os = "macos")]
fn relaunch_open_flags(front: bool) -> &'static [&'static str] {
    if front {
        &["-n"]
    } else {
        &["-n", "-g"]
    }
}

/// The running .app (…/Renviel.app/Contents/MacOS/Renviel); None outside a
/// bundle (`tauri dev`).
#[cfg(target_os = "macos")]
fn installed_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let app = exe.parent()?.parent()?.parent()?;
    (app.extension().is_some_and(|e| e == "app")).then(|| app.to_path_buf())
}

#[cfg(target_os = "macos")]
fn update_takes_over_the_app(bundle: &std::path::Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::MetadataExt;
    let Ok(meta) = std::fs::symlink_metadata(bundle) else { return false };
    let writable = |p: &std::path::Path| {
        std::ffi::CString::new(p.as_os_str().as_bytes())
            // SAFETY: a NUL-terminated path that outlives the call
            .is_ok_and(|c| unsafe { libc::access(c.as_ptr(), libc::W_OK) } == 0)
    };
    // renaming the bundle out of its folder writes both
    let can_replace = writable(bundle) && bundle.parent().is_some_and(writable);
    // SAFETY: getuid has no preconditions
    let mine = meta.uid() == unsafe { libc::getuid() };
    takes_over(mine, can_replace, in_admin_group())
}

/// An update that needs someone else's administrator password to move a
/// copy this account owns over an app it doesn't own. Its own app, one it
/// can replace anyway, or an administrator (who could take it with sudo):
/// nothing changes hands that wasn't theirs.
#[cfg(target_os = "macos")]
fn takes_over(mine: bool, can_replace: bool, admin: bool) -> bool {
    !mine && !can_replace && !admin
}

/// This process's groups include `admin` (gid 80).
#[cfg(target_os = "macos")]
fn in_admin_group() -> bool {
    const ADMIN: libc::gid_t = 80;
    // SAFETY: a zero-length query, then a buffer of the size it reported
    let n = unsafe { libc::getgroups(0, std::ptr::null_mut()) };
    let mut groups = vec![0 as libc::gid_t; n.max(0) as usize];
    let got = unsafe { libc::getgroups(n, groups.as_mut_ptr()) };
    groups.truncate(got.max(0) as usize);
    // SAFETY: getegid has no preconditions
    groups.contains(&ADMIN) || unsafe { libc::getegid() } == ADMIN
}

/// lib/update.ts MIN_FILL_MS: the download's part of the button's fill takes
/// at least this long to show
#[cfg(target_os = "windows")]
const UPDATE_MIN_FILL_MS: u64 = 1800;

/// lib/update.ts RELAUNCH_MS: Windows' installer ends the app, so the wait for
/// the mark to draw itself (after `update-restarting`) happens here
#[cfg(target_os = "windows")]
const UPDATE_RELAUNCH_MS: u64 = 1400;

/// Which step of the download `got` is in, for `update-progress`: a thousandth
/// of it, or a quarter megabyte while its size is unknown.
fn progress_step(got: u64, total: Option<u64>) -> u64 {
    match total.filter(|t| *t > 0) {
        Some(t) => got.min(t) * 1000 / t,
        None => got / 262_144,
    }
}

/// The download's percent for the taskbar (90 at most: the install is the
/// rest), or None while its size is unknown.
fn taskbar_percent(got: u64, total: Option<u64>) -> Option<u64> {
    total.filter(|t| *t > 0).map(|t| (got.min(t) * 90 / t).min(90))
}

/// Windows: the update's progress on Renviel's taskbar button (None clears
/// it). macOS shows it only on the update card: the Dock icon and the notch
/// island stay as they are (owner, 2026-12-08).
fn taskbar_progress(app: &AppHandle, pct: Option<u64>) {
    #[cfg(target_os = "windows")]
    if let Some(w) = main_window(app) {
        use tauri::window::{ProgressBarState, ProgressBarStatus};
        let _ = w.set_progress_bar(ProgressBarState {
            status: Some(if pct.is_some() { ProgressBarStatus::Normal } else { ProgressBarStatus::None }),
            progress: pct,
        });
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (app, pct);
}

/// Settings → Models binary status: which executable a provider would run,
/// whether a typed override exists, and what `--version` prints.
#[derive(Serialize)]
struct BinaryStatus {
    /// resolved executable (override if it exists, else auto-detected)
    path: Option<String>,
    /// "override" | "auto" | "missing"
    source: &'static str,
    /// a non-empty override was given but doesn't exist on disk
    override_missing: bool,
    version: Option<String>,
    error: Option<String>,
}

#[tauri::command]
async fn check_binary(
    provider: Provider,
    path: Option<String>,
    state: State<'_, AppState>,
) -> Result<BinaryStatus, String> {
    let mut settings = state.store.lock().unwrap().settings.clone();
    // evaluate the value typed in the (unsaved) form, not the stored one
    let typed = path.map(|p| p.trim().to_string()).unwrap_or_default();
    let override_missing = !typed.is_empty() && !std::path::Path::new(&typed).exists();
    settings.bins.insert(provider.as_str().to_string(), typed.clone());
    let resolved = engine::resolve_binary(provider, &settings);
    let own = resolved.as_deref().is_some_and(|b| cli_updates::overridden(provider, &settings, b));
    let Some(bin) = resolved else {
        return Ok(BinaryStatus {
            path: None,
            source: "missing",
            override_missing,
            version: None,
            error: None,
        });
    };
    let source = if own { "override" } else { "auto" };
    let mut cmd = engine::base_command(&bin);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    engine::no_console_window(&mut cmd);
    let (version, error) =
        match tokio::time::timeout(std::time::Duration::from_secs(8), cmd.output()).await {
            Ok(Ok(out)) => {
                let text = String::from_utf8_lossy(if out.stdout.is_empty() { &out.stderr } else { &out.stdout })
                    .lines()
                    .map(str::trim)
                    .find(|l| !l.is_empty())
                    .map(|l| l.chars().take(120).collect::<String>());
                if out.status.success() {
                    (text, None)
                } else {
                    (None, Some(text.unwrap_or_else(|| format!("exited with {}", out.status))))
                }
            }
            Ok(Err(e)) => (None, Some(e.to_string())),
            Err(_) => (None, Some("timed out running --version".into())),
        };
    Ok(BinaryStatus {
        path: Some(bin.display().to_string()),
        source,
        override_missing,
        version,
        error,
    })
}

/// Settings → MCP: the keychain references among `refs` whose value this
/// computer doesn't hold (mcp_secrets.rs `missing`), read off the async
/// threads (a keychain read can wait on a prompt).
#[tauri::command]
async fn mcp_secrets_missing(refs: Vec<String>) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || mcp_secrets::missing(&refs)).await.unwrap_or_default()
}

/// The + menu's MCP servers: the programs among `commands` this computer
/// doesn't have, so a row can say what it needs before a turn fails on it.
#[tauri::command]
async fn mcp_missing_programs(commands: Vec<String>) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || engine::mcp_missing_programs(commands)).await.unwrap_or_default()
}

/// Settings → MCP "Test": spawn the stdio server exactly as providers would
/// and complete a JSON-RPC `initialize` handshake. Returns "name version".
#[tauri::command]
async fn mcp_test(server: model::McpServer) -> Result<String, String> {
    use tokio::io::AsyncWriteExt;
    let command = server.command.trim();
    if command.is_empty() {
        return Err("command is empty".into());
    }
    // what every provider's MCP config gets (on Windows a bare .cmd shim
    // becomes `cmd /c <shim> …`), started by a plain PATH lookup like the
    // CLIs do — resolving the shim here instead said "Connected" for
    // servers no agent could start
    // its keychain values read off the async threads (a read can wait on a
    // prompt), before the args are checked: a reference stands in for a DSN
    let servers = vec![server.clone()];
    let _ = tauri::async_runtime::spawn_blocking(move || mcp_secrets::warm(&servers)).await;
    if engine::mcp_unwrapped_shim(command, &mcp_secrets::resolve_args(&server.args)) {
        return Err(format!(
            "`{command}` is a .cmd shim and an argument contains one of & | ^ % < > — Windows can't pass \
             that through cmd.exe safely, so the agents can't start this server. Remove those characters \
             from the arguments (e.g. move them into an environment variable) or point the command at an .exe."
        ));
    }
    // exactly what every provider's config gets, search guard included
    let launch = engine::mcp_launch(command, &server.args, &server.env);
    let (program, args) = (launch.command, launch.args);
    let mut cmd = tokio::process::Command::new(&program);
    cmd.args(&args)
        .envs(&launch.env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    engine::no_console_window(&mut cmd);
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.spawn().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound if program.contains(['/', '\\']) => format!("`{program}` not found"),
        std::io::ErrorKind::NotFound => format!("`{program}` not found on PATH"),
        _ => format!("spawn failed: {e}"),
    })?;
    let pid = child.id();
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;
    let err_tail = tauri::async_runtime::spawn(async move {
        let mut lines = lossy_lines::AsyncLines::new(BufReader::new(stderr));
        let mut last = String::new();
        while let Ok(Some(l)) = lines.next_line().await {
            if !l.trim().is_empty() {
                last = l;
            }
        }
        last
    });
    let init = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "renviel", "version": env!("CARGO_PKG_VERSION") }
        }
    });
    let handshake = async {
        stdin
            .write_all(format!("{init}\n").as_bytes())
            .await
            .map_err(|e| format!("write failed: {e}"))?;
        stdin.flush().await.map_err(|e| e.to_string())?;
        let mut lines = lossy_lines::AsyncLines::new(BufReader::new(stdout));
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue; // servers may log banners on stdout
            };
            if v.get("id").and_then(|i| i.as_i64()) != Some(1) {
                continue;
            }
            if let Some(e) = v.get("error") {
                return Err(format!("server error: {e}"));
            }
            let info = v.pointer("/result/serverInfo");
            let name = info.and_then(|i| i.get("name")).and_then(|x| x.as_str()).unwrap_or("server");
            let ver = info.and_then(|i| i.get("version")).and_then(|x| x.as_str()).unwrap_or("");
            return Ok(format!("{name} {ver}").trim().to_string());
        }
        Err("server exited before answering initialize".to_string())
    };
    // generous: first `npx -y` run downloads the package
    let res = tokio::time::timeout(std::time::Duration::from_secs(45), handshake).await;
    if let Some(pid) = pid {
        kill_tree(pid);
    }
    let _ = child.kill().await;
    match res {
        Ok(Ok(v)) => Ok(v),
        Ok(Err(e)) => {
            let tail = err_tail.await.unwrap_or_default();
            Err(if tail.is_empty() { e } else { format!("{e} — {tail}") })
        }
        Err(_) => Err("no response within 45s".into()),
    }
}

/// Fetch user info from the auth worker for a bearer token, persist the
/// account and notify the frontend. Returns the public account view.
fn complete_login(app: &AppHandle, store: &SharedStore, token: &str) -> Result<AccountInfo, String> {
    let body = account_api::answer(
        engine::http()
            .get(format!("{}/me", auth_base()))
            .header("Authorization", &format!("Bearer {token}"))
            .config()
            .http_status_as_error(false)
            .build()
            .call(),
    )?;
    let u = body.get("user").ok_or(account_api::FAILED)?;
    let account = Account {
        id: u.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        provider: u
            .get("provider")
            .and_then(|x| x.as_str())
            .unwrap_or("oauth")
            .to_string(),
        email: u
            .get("email")
            .and_then(|x| x.as_str())
            .map(String::from),
        name: u.get("name").and_then(|x| x.as_str()).map(String::from),
        avatar_url: u
            .get("avatar_url")
            .and_then(|x| x.as_str())
            .map(String::from),
        plan: u
            .get("plan")
            .and_then(|x| x.as_str())
            .unwrap_or("free")
            .to_string(),
        token: token.to_string(),
    };
    let info = AccountInfo::from(&account);
    {
        let mut st = store.lock().unwrap();
        st.account = Some(account);
        st.save_account();
    }
    let _ = app.emit("account-changed", &info);
    Ok(info)
}

#[tauri::command]
fn get_account(state: State<AppState>) -> Option<AccountInfo> {
    // dev escape hatch — debug builds only, never compiled into releases
    #[cfg(debug_assertions)]
    if std::env::var("RENVIEL_DEV_ACCOUNT").is_ok() {
        return Some(AccountInfo {
            id: "dev".into(),
            provider: "dev".into(),
            email: Some("dev@local".into()),
            name: Some("Dev Account".into()),
            avatar_url: None,
            plan: "free".into(),
        });
    }
    state
        .store
        .lock()
        .unwrap()
        .account
        .as_ref()
        .map(AccountInfo::from)
}

/// The version of the legal texts a sign-in consents to (a date, the
/// frontend's `LEGAL_VERSION`) — the worker refuses a sign-in without one and
/// keeps it with the account. Checked here too so nothing else rides in the
/// URL.
fn consent_version(v: &str) -> Result<&str, String> {
    let ok = v.len() == 10
        && v.bytes().enumerate().all(|(i, b)| if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() });
    if ok {
        Ok(v)
    } else {
        Err("accept the terms to sign in".into())
    }
}

#[tauri::command]
fn account_login(provider: String, consent: String, state: State<AppState>) -> Result<(), String> {
    if provider != "github" && provider != "google" {
        return Err("unknown provider".into());
    }
    let consent = consent_version(&consent)?;
    // 64 hex chars of OS randomness (two v4 UUIDs = 244 random bits)
    let verifier = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let challenge = sha256_hex(&verifier);
    *state.pending_login.lock().unwrap() = Some((verifier, now()));
    open_in_browser(&format!(
        "{}/auth/{provider}/start?challenge={challenge}&consent={consent}",
        auth_base()
    ))
    .map_err(|e| e.to_string())
}

/// Email OTP step 1 — ask the worker to send a sign-in code. `lang`: the
/// app's language ("en" or "tr"), for the e-mail.
#[tauri::command(async)]
fn account_email_start(email: String, consent: String, lang: String) -> Result<(), String> {
    let consent = consent_version(&consent)?;
    account_api::answer(
        engine::http()
            .post(format!("{}/auth/email/start", auth_base()))
            .config()
            .http_status_as_error(false)
            .build()
            .send_json(serde_json::json!({ "email": email, "consent": consent, "lang": lang })),
    )
    .map(|_| ())
}

/// Email OTP step 2 — verify the code, get a session token, complete login.
#[tauri::command(async)]
fn account_email_verify(
    email: String,
    code: String,
    state: State<AppState>,
    app: AppHandle,
) -> Result<AccountInfo, String> {
    let body = account_api::answer(
        engine::http()
            .post(format!("{}/auth/email/verify", auth_base()))
            .config()
            .http_status_as_error(false)
            .build()
            .send_json(serde_json::json!({ "email": email, "code": code })),
    )?;
    let token = body
        .get("token")
        .and_then(|t| t.as_str())
        .ok_or_else(|| account_api::FAILED.to_string())?;
    complete_login(&app, &state.store, token)
}

/// Debug-build-only dev login — writes a synthetic local account so the
/// login gate opens without a real worker session. Never valid in release.
#[tauri::command]
fn account_dev_login(state: State<AppState>, app: AppHandle) -> Result<AccountInfo, String> {
    if !cfg!(debug_assertions) {
        return Err("dev login is only available in debug builds".into());
    }
    let account = Account {
        id: "dev".into(),
        provider: "dev".into(),
        email: Some("dev@renviel.local".into()),
        name: Some("Dev Account".into()),
        avatar_url: None,
        plan: "dev".into(),
        token: DEV_TOKEN.into(),
    };
    let info = AccountInfo::from(&account);
    let mut st = state.store.lock().unwrap();
    st.account = Some(account);
    st.save_account();
    let _ = app.emit("account-changed", &info);
    Ok(info)
}

/// The signed-in account's bearer; None = signed out. A token the launch could
/// not read (`account_token_missing`: a denied prompt, a locked keychain) is
/// looked for once more. That read can wait on a macOS prompt, so it is never
/// under the store's lock. Empty = the keychain still doesn't give it: there
/// is nothing to ask the server with, and its 401 would mean nothing.
fn account_token(store: &Mutex<store::Store>, read_keychain: impl FnOnce() -> Option<String>) -> Option<String> {
    let missing = store.lock().unwrap().account_token_missing();
    if missing {
        if let Some(t) = read_keychain() {
            store.lock().unwrap().adopt_account_token(t);
        }
    }
    store.lock().unwrap().account.as_ref().map(|a| a.token.clone())
}

/// The same for a call to the server: a token to send, or why there is none.
fn account_bearer(store: &Mutex<store::Store>, read_keychain: impl FnOnce() -> Option<String>) -> Result<String, String> {
    match account_token(store, read_keychain) {
        None => Err("not signed in".into()),
        Some(t) if t.is_empty() => Err(account_api::KEYCHAIN.into()),
        Some(t) => Ok(t),
    }
}

/// The server no longer knows `token`: signs its account out here. Only that
/// one: false (and nothing changes) when a sign-in put another in its place
/// during the call.
fn end_account(store: &Mutex<store::Store>, token: &str) -> bool {
    let mut st = store.lock().unwrap();
    if st.account.as_ref().is_none_or(|a| a.token != token) {
        return false;
    }
    st.account = None;
    st.save_account();
    true
}

/// An answer about the signed-in account. A 401 ends the sign-in here too, as
/// at launch, and stays the caller's error (`account_api::ENDED`).
fn account_answer(
    app: &AppHandle,
    store: &Mutex<store::Store>,
    token: &str,
    res: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
) -> Result<serde_json::Value, String> {
    let out = account_api::answer(res);
    if out.as_ref().is_err_and(|e| e == account_api::ENDED) && end_account(store, token) {
        let _ = app.emit("account-changed", serde_json::Value::Null);
    }
    out
}

/// Revalidate the stored token against /me — updates identity fields,
/// clears the account on 401 (expired/revoked). Called once at boot.
#[tauri::command(async)]
fn account_refresh(state: State<AppState>, app: AppHandle) -> Result<AccountInfo, String> {
    // no second keychain read here: this runs by itself at launch, and a prompt
    // the person just denied must not come straight back
    let token = account_bearer(&state.store, || None)?;
    if is_dev_token(&token) {
        // synthetic dev account — nothing to validate against
        return state
            .store
            .lock()
            .unwrap()
            .account
            .as_ref()
            .map(AccountInfo::from)
            .ok_or_else(|| "not signed in".to_string());
    }
    let res = engine::http()
        .get(format!("{}/me", auth_base()))
        .header("Authorization", &format!("Bearer {token}"))
        .config()
        .http_status_as_error(false)
        .build()
        .call();
    let body = account_answer(&app, &state.store, &token, res)?;
    let u = body.get("user").ok_or(account_api::FAILED)?;
    let mut st = state.store.lock().unwrap();
    // the answer is about `token`: a sign-in that landed during the
    // call (the boot-time /me is slow) must not get the old
    // account's name and email
    let acc = st.account.as_mut().filter(|a| a.token == token).ok_or("signed in again meanwhile")?;
    acc.email = u.get("email").and_then(|x| x.as_str()).map(String::from);
    acc.name = u.get("name").and_then(|x| x.as_str()).map(String::from);
    acc.avatar_url = u
        .get("avatar_url")
        .and_then(|x| x.as_str())
        .map(String::from);
    acc.plan = u
        .get("plan")
        .and_then(|x| x.as_str())
        .unwrap_or("free")
        .to_string();
    let info = AccountInfo::from(&*acc);
    st.save_account();
    let _ = app.emit("account-changed", &info);
    Ok(info)
}

#[tauri::command(async)]
fn account_sessions(state: State<AppState>, app: AppHandle) -> Result<Vec<AccountSession>, String> {
    let token = account_bearer(&state.store, store::keychain_token)?;
    let res = engine::http()
        .get(format!("{}/sessions", auth_base()))
        .header("Authorization", &format!("Bearer {token}"))
        .config()
        .http_status_as_error(false)
        .build()
        .call();
    let body = account_answer(&app, &state.store, &token, res)?;
    let list = body
        .get("sessions")
        .and_then(|s| s.as_array())
        .cloned()
        .unwrap_or_default();
    Ok(list
        .iter()
        .map(|s| AccountSession {
            id: s.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            created_at: s.get("created_at").and_then(|x| x.as_i64()).unwrap_or(0),
            expires_at: s.get("expires_at").and_then(|x| x.as_i64()).unwrap_or(0),
            user_agent: s
                .get("user_agent")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
                .map(String::from),
            current: s.get("current").and_then(|x| x.as_bool()).unwrap_or(false),
        })
        .collect())
}

#[tauri::command(async)]
fn account_revoke_others(state: State<AppState>, app: AppHandle) -> Result<(), String> {
    let token = account_bearer(&state.store, store::keychain_token)?;
    let res = engine::http()
        .post(format!("{}/logout/others", auth_base()))
        .header("Authorization", &format!("Bearer {token}"))
        .config()
        .http_status_as_error(false)
        .build()
        .send_empty();
    account_answer(&app, &state.store, &token, res).map(|_| ())
}

/// How `account_delete` ended. Both leave the app signed out; only the first
/// removed the account on the server.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum AccountDeleteOutcome {
    /// the server deleted the account, then it was signed out here
    Deleted,
    /// no bearer token was available (the launch could not read the keychain
    /// and the person declined again), so the server was not asked: signed
    /// out here only, the account still exists until they sign in and delete
    SignedOutOnly,
}

/// The delete, over its two outside calls: the keychain read and the server.
/// A token the launch could not read is looked for once more here (the prompt
/// that was denied then may be answered now); without one the server call is
/// skipped — it could only answer 401 — and the local sign-out, which the
/// person asked for anyway, still happens. A token the server no longer knows
/// (`account_api::ENDED`) deletes nothing there: it signs out here and stays
/// an error, so the person hears that they have to sign in to delete.
fn delete_account_with(
    store: &Mutex<store::Store>,
    read_keychain: impl FnOnce() -> Option<String>,
    delete_on_server: impl FnOnce(&str) -> Result<(), String>,
) -> Result<AccountDeleteOutcome, String> {
    let token = account_token(store, read_keychain).ok_or("not signed in")?;
    let outcome = if token.is_empty() {
        AccountDeleteOutcome::SignedOutOnly
    } else {
        if !is_dev_token(&token) {
            if let Err(e) = delete_on_server(&token) {
                if e == account_api::ENDED {
                    end_account(store, &token);
                }
                return Err(e);
            }
        }
        AccountDeleteOutcome::Deleted
    };
    // save_account clears the keychain item whatever this launch could read
    let mut st = store.lock().unwrap();
    st.account = None;
    st.save_account();
    Ok(outcome)
}

/// Permanently delete the Renviel account server-side, then sign out locally.
/// `signed-out-only` when there was no token to ask the server with.
#[tauri::command(async)]
fn account_delete(state: State<AppState>, app: AppHandle) -> Result<AccountDeleteOutcome, String> {
    let outcome = delete_account_with(&state.store, store::keychain_token, |token| {
        account_api::answer(
            engine::http()
                .delete(format!("{}/me", auth_base()))
                .header("Authorization", &format!("Bearer {token}"))
                .config()
                .http_status_as_error(false)
                .build()
                .call(),
        )
        .map(|_| ())
    });
    // signed out here either way: deleted, or a sign-in that had ended
    if state.store.lock().unwrap().account.is_none() {
        let _ = app.emit("account-changed", serde_json::Value::Null);
    }
    outcome
}

#[cfg(test)]
mod account_delete_tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    fn signed_in(token: &str) -> Mutex<store::Store> {
        let mut s = store::Store::default();
        s.account = Some(Account {
            id: "u1".into(),
            provider: "github".into(),
            email: Some("a@b.c".into()),
            name: None,
            avatar_url: None,
            plan: "free".into(),
            token: token.into(),
        });
        Mutex::new(s)
    }

    fn keychain_usable() -> bool {
        store::set_keychain_token("probe");
        let ok = store::keychain_token().as_deref() == Some("probe");
        store::clear_keychain_token();
        if !ok {
            eprintln!("no usable keychain here: nothing to check");
        }
        ok
    }

    /// The launch's read failed (empty token), but the item is there when
    /// asked again: the server call goes out with it, outside the store's lock.
    #[test]
    fn a_token_the_launch_could_not_read_is_looked_up_again() {
        let _keychain = store::KEYCHAIN_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if !keychain_usable() {
            return;
        }
        store::set_keychain_token("kc-token");
        let s = signed_in("");
        let asked = RefCell::new(None);
        let outcome = delete_account_with(
            &s,
            || {
                assert!(s.try_lock().is_ok(), "the keychain read must not hold the store's lock");
                store::keychain_token()
            },
            |t| {
                *asked.borrow_mut() = Some(t.to_string());
                Ok(())
            },
        );
        assert_eq!(outcome, Ok(AccountDeleteOutcome::Deleted));
        assert_eq!(asked.borrow().as_deref(), Some("kc-token"));
        assert!(s.lock().unwrap().account.is_none());
        assert_eq!(store::keychain_token(), None, "signing out removed the item");
    }

    /// Nothing to ask the server with: signed out here, a distinct outcome, no
    /// server call (it could only answer 401), and the keychain item gone.
    #[test]
    fn without_any_token_the_account_is_signed_out_and_the_server_is_not_asked() {
        let _keychain = store::KEYCHAIN_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        store::clear_keychain_token();
        let s = signed_in("");
        let server_calls = Cell::new(0);
        let reads = Cell::new(0);
        let outcome = delete_account_with(
            &s,
            || {
                reads.set(reads.get() + 1);
                None
            },
            |_| {
                server_calls.set(server_calls.get() + 1);
                Err("must not be called".into())
            },
        );
        assert_eq!(outcome, Ok(AccountDeleteOutcome::SignedOutOnly));
        assert_eq!(reads.get(), 1, "the keychain is read once");
        assert_eq!(server_calls.get(), 0);
        assert!(s.lock().unwrap().account.is_none(), "the local account is cleared");
        assert_eq!(store::keychain_token(), None);
        assert_eq!(serde_json::to_value(outcome.unwrap()).unwrap(), json!("signed-out-only"));
        assert_eq!(serde_json::to_value(AccountDeleteOutcome::Deleted).unwrap(), json!("deleted"));
    }

    /// With a token in memory nothing changes: it is used as it is (no keychain
    /// read), a server refusal is an error and keeps the account signed in.
    #[test]
    fn a_token_in_memory_goes_to_the_server_and_a_refusal_keeps_the_account() {
        let _keychain = store::KEYCHAIN_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let s = signed_in("mem-token");
        let refused = delete_account_with(
            &s,
            || panic!("the keychain is not read when a token is already there"),
            |t| {
                assert_eq!(t, "mem-token");
                Err("401".into())
            },
        );
        assert_eq!(refused, Err("401".to_string()));
        assert!(s.lock().unwrap().account.is_some(), "still signed in");
        let done = delete_account_with(&s, || None, |_| Ok(()));
        assert_eq!(done, Ok(AccountDeleteOutcome::Deleted));
        assert!(s.lock().unwrap().account.is_none());
    }

    #[test]
    fn deleting_while_signed_out_is_an_error_and_asks_nothing() {
        let _keychain = store::KEYCHAIN_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let s = Mutex::new(store::Store::default());
        let out = delete_account_with(
            &s,
            || panic!("no keychain read"),
            |_| panic!("no server call"),
        );
        assert_eq!(out, Err("not signed in".to_string()));
    }

    /// A sign-in the server no longer knows deletes nothing there: signed out
    /// here, and the error says to sign in again.
    #[test]
    fn deleting_with_an_ended_sign_in_signs_out_and_says_so() {
        let _keychain = store::KEYCHAIN_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let s = signed_in("old-token");
        let out = delete_account_with(&s, || None, |_| Err(account_api::ENDED.into()));
        assert_eq!(out, Err(account_api::ENDED.to_string()));
        assert!(s.lock().unwrap().account.is_none());
    }

    /// The launch couldn't read the keychain: asked once more, outside the
    /// lock; still nothing = no token to send, and the account stays.
    #[test]
    fn an_unreadable_token_is_retried_once_and_never_sent_empty() {
        let s = signed_in("");
        let read = account_bearer(&s, || {
            assert!(s.try_lock().is_ok(), "the keychain read must not hold the store's lock");
            None
        });
        assert_eq!(read, Err(account_api::KEYCHAIN.to_string()));
        assert!(s.lock().unwrap().account.is_some(), "still signed in");
        assert_eq!(account_bearer(&s, || Some("late".into())), Ok("late".into()));
        assert_eq!(account_bearer(&s, || panic!("read again")), Ok("late".into()), "kept for the next call");
        let out = Mutex::new(store::Store::default());
        assert_eq!(account_bearer(&out, || panic!("no keychain read")), Err("not signed in".into()));
    }

    #[test]
    fn a_refused_token_signs_out_only_its_own_account() {
        let _keychain = store::KEYCHAIN_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let s = signed_in("new-token");
        assert!(!end_account(&s, "old-token"), "a sign-in landed during the call");
        assert!(s.lock().unwrap().account.is_some());
        assert!(end_account(&s, "new-token"));
        assert!(s.lock().unwrap().account.is_none());
        assert!(!end_account(&s, "new-token"), "nothing left to sign out");
    }
}

#[tauri::command(async)]
fn account_logout(state: State<AppState>, app: AppHandle) -> Result<(), String> {
    // looked for before the item is cleared: without it the session would stay
    // open on the server
    let token = account_token(&state.store, store::keychain_token);
    {
        let mut st = state.store.lock().unwrap();
        st.account = None;
        st.save_account();
    }
    // best-effort server-side revocation — account is gone locally regardless
    if let Some(t) = token.filter(|t| !t.is_empty()) {
        let _ = engine::http().post(format!("{}/logout", auth_base()))
            .header("Authorization", &format!("Bearer {t}"))
            .send_empty();
    }
    let _ = app.emit("account-changed", serde_json::Value::Null);
    Ok(())
}

/// Emits `ev` after the deltas `live` holds, so nothing overtakes them.
fn emit_live(app: &AppHandle, session_id: &str, live: &mut delta_coalesce::DeltaCoalescer, ev: StreamEvent) {
    emit_all(app, session_id, live.flush());
    emit_event(app, session_id, ev);
}

fn emit_all(app: &AppHandle, session_id: &str, evs: impl IntoIterator<Item = StreamEvent>) {
    for ev in evs {
        emit_event(app, session_id, ev);
    }
}

fn emit_event(app: &AppHandle, session_id: &str, ev: StreamEvent) {
    // account facts, not chat events (whatever path carries them here)
    if matches!(ev, StreamEvent::LoginExpires { .. } | StreamEvent::ReviewFindings { .. }) {
        return;
    }
    // a git-text side run (git_text.rs) has no view: its answer comes back
    // as the command's value, and an unknown key would only confuse the
    // window's live buffers and notifications
    if is_silent_key(session_id) {
        return;
    }
    let _ = app.emit(
        "agent-event",
        serde_json::json!({ "session_id": session_id, "event": ev }),
    );
}

/// How long an OAuth sign-in started by `account_login` stays redeemable.
const LOGIN_PENDING_SECS: i64 = 15 * 60;

/// Value of `key` in a `renviel://auth?…` query string.
fn query_param<'a>(url: &'a str, key: &str) -> Option<&'a str> {
    let query = url.split_once('?')?.1;
    query
        .split('&')
        .find_map(|kv| kv.strip_prefix(key)?.strip_prefix('='))
}

/// renviel://auth?code=… — redeem the one-time code with the pending PKCE
/// verifier, then complete login. Links that arrive while no sign-in is in
/// progress (e.g. fired by a web page) are ignored, so a foreign link can't
/// swap the signed-in account.
fn handle_auth_url(app: &AppHandle, url: &str) {
    if !url.starts_with("renviel://auth") {
        return;
    }
    let code = query_param(url, "code")
        .filter(|c| c.len() == 64 && c.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(str::to_string);
    let Some(code) = code else {
        let _ = app.emit("account-error", account_api::LINK);
        return;
    };
    let state = app.state::<AppState>();
    // peeked, not taken: any web page can open a renviel://auth link, and a
    // forged one must not end the sign-in the person is in the middle of —
    // the verifier is dropped once an exchange really succeeds (or expires)
    let verifier = match state.pending_login.lock().unwrap().clone() {
        Some((v, started)) if now() - started <= LOGIN_PENDING_SECS => v,
        _ => {
            let _ = app.emit("account-error", account_api::NOT_STARTED);
            return;
        }
    };
    let store = state.store.clone();
    let pending = state.pending_login.clone();
    let app = app.clone();
    std::thread::spawn(move || {
        let res = exchange_auth_code(&code, &verifier).and_then(|token| {
            *pending.lock().unwrap() = None;
            complete_login(&app, &store, &token)
        });
        if let Err(e) = res {
            let _ = app.emit("account-error", e);
        }
    });
}

/// Every renviel:// link: sign-in links keep their own handling, the others
/// (deep_link.rs: a New session dialog to fill, a session to open) wait for
/// the main window, which is brought forward. Nothing is sent by a link.
fn handle_renviel_url(app: &AppHandle, url: &str) {
    if url.starts_with("renviel://auth") {
        return handle_auth_url(app, url);
    }
    // read on a thread of its own: a link's folder is asked about on disk
    // (deep_link::plain_folder, time-limited), which must hold neither the
    // callback's thread nor the store lock; the store is locked only to look a
    // session id up
    let seq = deep_link::arrived();
    let app = app.clone();
    let url = url.to_string();
    let _ = std::thread::Builder::new().name("deep-link".into()).spawn(move || {
        let store = app.state::<AppState>().store.clone();
        let link = deep_link::parse(&url, |id| store.lock().unwrap().sessions.contains_key(id));
        if let Some(link) = link {
            if deep_link::deliver(&app, seq, link) {
                reveal_main_window(&app);
            }
        }
    });
}

/// The renviel:// link waiting for the main window (deep_link.rs), taken once.
#[tauri::command]
fn deep_link_take(window: tauri::Window) -> Option<deep_link::DeepLink> {
    (window.label() == "main").then(deep_link::take).flatten()
}

/// POST /auth/exchange {code, verifier} → session token.
fn exchange_auth_code(code: &str, verifier: &str) -> Result<String, String> {
    let body = account_api::answer(
        engine::http()
            .post(format!("{}/auth/exchange", auth_base()))
            .config()
            .http_status_as_error(false)
            .build()
            .send_json(serde_json::json!({ "code": code, "verifier": verifier })),
    )
    // the code here is the link's own, not one the person typed
    .map_err(|e| if e == "account:code" { account_api::LINK.into() } else { e })?;
    body.get("token")
        .and_then(|t| t.as_str())
        .map(String::from)
        .ok_or_else(|| account_api::FAILED.to_string())
}

/// macOS GUI apps launched from Finder/Dock get launchd's minimal PATH
/// (/usr/bin:/bin:/usr/sbin:/sbin) — npm/homebrew/nvm/volta CLIs aren't
/// found, and `#!/usr/bin/env node` shims can't find node. Merge the user's
/// login-shell PATH plus common tool dirs into our own environment once at
/// startup, before any thread exists, so lookups and every spawned CLI see it.
#[cfg(target_os = "macos")]
fn inherit_login_path() {
    use std::io::Read as _;
    use std::time::{Duration, Instant};
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let mut login: Option<String> = None;
    if let Ok(mut child) = std::process::Command::new(&shell)
        .args(["-lic", "printf '__RENVIEL_PATH__%s' \"$PATH\""])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    {
        // an rc file that blocks (prompts, network) must not stall launch
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
                _ => {
                    let _ = child.kill();
                    break;
                }
            }
        }
        let mut out = String::new();
        if let Some(mut so) = child.stdout.take() {
            let _ = so.read_to_string(&mut out);
        }
        let _ = child.wait();
        login = out
            .rsplit_once("__RENVIEL_PATH__")
            .map(|(_, p)| p.trim().to_string())
            .filter(|p| !p.is_empty());
    }
    let home = dirs::home_dir().unwrap_or_default();
    let mut dirs: Vec<String> = Vec::new();
    let mut push = |d: String| {
        if !d.is_empty() && !dirs.contains(&d) {
            dirs.push(d);
        }
    };
    for d in std::env::var("PATH").unwrap_or_default().split(':') {
        push(d.to_string());
    }
    for d in login.as_deref().unwrap_or("").split(':') {
        push(d.to_string());
    }
    // common install locations even when the rc files don't export them
    for rel in [".local/bin", "bin", ".npm-global/bin", ".volta/bin", ".bun/bin", "Library/pnpm", ".cargo/bin"] {
        push(home.join(rel).display().to_string());
    }
    for d in ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"] {
        push(d.to_string());
    }
    // newest nvm node, if any
    if let Ok(rd) = std::fs::read_dir(home.join(".nvm/versions/node")) {
        let mut vers: Vec<PathBuf> = rd.flatten().map(|e| e.path().join("bin")).filter(|p| p.is_dir()).collect();
        vers.sort();
        if let Some(latest) = vers.pop() {
            push(latest.display().to_string());
        }
    }
    let merged = dirs.into_iter().filter(|d| std::path::Path::new(d).is_dir()).collect::<Vec<_>>().join(":");
    // SAFETY-equivalent: called first thing in main, no other threads yet
    std::env::set_var("PATH", merged);
}

/// Renviel launched again while it runs (e.g. with the window closed to the
/// tray): "show me the app", and a renviel:// URL in its argv is handled.
fn second_launch(app: &AppHandle, args: Vec<String>) {
    reveal_main_window(app);
    for arg in args {
        if arg.starts_with("renviel://") {
            handle_renviel_url(app, &arg);
        }
    }
}

/// Quotes and dashes stay as they are typed: macOS turns `"` into `“` and `--`
/// into `—` in a web view's fields too, and in a message that is a changed
/// command. The app's own fallback values (never stored, no system setting
/// touched), read by WebKit with its first field; text replacements and spelling
/// stay the person's choice.
#[cfg(target_os = "macos")]
fn keep_typed_punctuation() {
    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSDictionary, NSNumber, NSString, NSUserDefaults};
    let off = NSNumber::new_bool(false);
    let keys = PUNCTUATION_DEFAULTS.map(NSString::from_str);
    let values: [&AnyObject; 2] = [&off, &off];
    let dict = NSDictionary::from_slices(&[&*keys[0], &*keys[1]], &values);
    // SAFETY: NSNumbers are property-list values, what a default may hold
    unsafe { NSUserDefaults::standardUserDefaults().registerDefaults(&dict) };
}

/// WebKit's own names for the two (its TextChecker on macOS)
#[cfg(target_os = "macos")]
const PUNCTUATION_DEFAULTS: [&str; 2] = ["WebAutomaticQuoteSubstitutionEnabled", "WebAutomaticDashSubstitutionEnabled"];

fn main() {
    // Renviel as the Antigravity agent's $BROWSER (antigravity.rs): opens nothing,
    // before anything else starts (no window, no single-instance hand-off)
    if std::env::args().nth(1).as_deref() == Some(antigravity::BROWSER_NOOP_ARG) {
        std::process::exit(0);
    }
    // a launcher that started Renviel with Ctrl+C switched off (an IDE, a
    // script) hands that on to every terminal opened here: on again
    #[cfg(target_os = "windows")]
    unsafe {
        windows_sys::Win32::System::Console::SetConsoleCtrlHandler(None, 0);
    }
    // one Renviel per account (macOS: instance_gate.rs, its socket in the
    // account's own temp folder; Windows: the single-instance plugin below)
    #[cfg(target_os = "macos")]
    let gate = instance_gate::at_launch();
    #[cfg(target_os = "macos")]
    inherit_login_path();
    // the Node.js the installer set up (none / too old on the system) runs
    // every npm CLI and MCP server we start
    installer::use_private_node_at_launch();
    let store = store::Store::load();
    // AppKit's own menu items in the UI's language, before AppKit starts
    // (native_menus.rs)
    #[cfg(target_os = "macos")]
    native_menus::pin_appkit_language(&store.settings.language);
    #[cfg(target_os = "macos")]
    keep_typed_punctuation();
    // the MCP servers' keychain values, read once now, off the main thread,
    // so the first turn doesn't wait on them
    let servers = store.settings.mcp_servers.clone();
    std::thread::spawn(move || mcp_secrets::warm(&servers));
    let builder = tauri::Builder::default();
    // not on macOS: the plugin's socket there is a /tmp path every account
    // shares (instance_gate.rs)
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| second_launch(app, args)));
    builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, ev| {
                    if ev.state() != ShortcutState::Pressed {
                        return;
                    }
                    // Esc while an agent uses the computer stops it (computer_use.rs)
                    if computer_use::is_escape(shortcut.id()) {
                        computer_use::escape(app);
                        return;
                    }
                    if shortcut.id() == CAPTURE_SHORTCUT.load(std::sync::atomic::Ordering::SeqCst) {
                        window_capture::hotkey(app);
                        return;
                    }
                    if let Some(w) = main_window(app) {
                        if w.is_visible().unwrap_or(false)
                            && w.is_focused().unwrap_or(false)
                        {
                            // like the close button: a hidden fullscreen
                            // window must not leave its black Space behind
                            hide_main_window(&w);
                        } else {
                            reveal_main_window(app);
                        }
                    }
                })
                .build(),
        )
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // the tray popover hides itself; the main window is only
                // ever hidden too — see hide_main_window
                if window.label() == "main" {
                    api.prevent_close();
                    hide_main_window(window);
                }
            }
            // "system" follows the OS: the native ground follows it too
            // (`paint_grounds`), or a light page showed dark gaps and back
            if let tauri::WindowEvent::ThemeChanged(_) = event {
                if window.label() == "main" {
                    let app = window.app_handle();
                    let theme = saved_theme(app);
                    // (Windows: the system just gave the title bar its own theme)
                    if theme == "system" || cfg!(target_os = "windows") {
                        paint_grounds(app, &theme);
                    }
                }
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // the app UI never navigates away from the app (see nav_guard)
        .plugin(nav_guard::init())
        // WebRTC and link hints off in every app webview as it is created
        // (no_webrtc.rs, macOS); WebView2's version read as the first is (Windows)
        .plugin(no_webrtc::init())
        // agents' visuals (visuals.rs): their own scheme, their own no-network
        // policy and WebRTC block (`visuals::HEADERS`), loaded only into the
        // chat's sandboxed frames, and only in a webview whose engine keeps
        // WebRTC off (no_webrtc.rs)
        .register_uri_scheme_protocol(visuals::SCHEME, |ctx, req| {
            let (status, body) = if no_webrtc::may_serve(ctx.webview_label()) {
                visuals::respond(&req.uri().to_string())
            } else {
                (503, no_webrtc::REFUSED.to_string())
            };
            let mut res = tauri::http::Response::builder().status(status);
            for (name, value) in visuals::HEADERS {
                res = res.header(name, value);
            }
            res.body(body.into_bytes()).unwrap_or_default()
        })
        .manage(AppState {
            store: Arc::new(Mutex::new(store)),
            running: Arc::new(Mutex::new(HashMap::new())),
            terms: Arc::new(Mutex::new(HashMap::new())),
            pending_login: Arc::new(Mutex::new(None)),
            pending_update: Arc::new(Mutex::new(None)),
            file_index: Arc::new(Mutex::new(HashMap::new())),
        })
        .setup(move |app| {
            let _ = MAIN_APP.set(app.handle().clone());
            // the hidden main window (`MAIN_SHOWN`): its ground colour before
            // anything paints, and a show that never waits on the page longer
            // than MAIN_SHOW_FALLBACK
            {
                paint_main_ground(app.handle(), &saved_theme(app.handle()));
                #[cfg(target_os = "windows")]
                if let Some(w) = main_window(app.handle()) {
                    hidden_maximize::prepare(&w);
                }
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(MAIN_SHOW_FALLBACK);
                    first_show_main(&handle);
                });
            }
            #[cfg(target_os = "macos")]
            if let Some((listener, path)) = gate {
                let handle = app.handle().clone();
                instance_gate::serve(listener, move |args| second_launch(&handle, args));
                app.resources_table().add(instance_gate::SocketFile(path));
            }
            // transcripts nobody read for a while leave memory again
            // (`transcript.rs`, `Store::rest_transcripts`)
            {
                let (store, running) = {
                    let st = app.state::<AppState>();
                    (st.store.clone(), st.running.clone())
                };
                let _ = std::thread::Builder::new().name("renviel-rest".into()).spawn(move || loop {
                    std::thread::sleep(REST_EVERY);
                    rest_idle_transcripts(&store, &running, now_secs());
                });
            }
            // shadow repos no session uses any more (deleted before deletion
            // took them along), then the checkpoints no turn points at. Only
            // here, after the single-instance plugin had its say: a second
            // launch exits before this runs, so it can never sweep the repos
            // of a turn the first one is in the middle of. Off the launch path.
            {
                // what the sweeps need, not a copy of every transcript (it was
                // a deep copy under the store lock: 48 ms for 159 MB)
                let (workdirs, shadows, keep, agy_homes) = {
                    let st = app.state::<AppState>();
                    let st = st.store.lock().unwrap();
                    let homes: Vec<std::path::PathBuf> = st
                        .profiles
                        .iter()
                        .filter(|p| p.provider == Provider::Antigravity)
                        .filter_map(|p| p.home_dir.clone())
                        .collect();
                    let workdirs = scratch::kept_at_launch(&st.sessions, &st.settings.automations);
                    (workdirs, checkpoint::shadow_names(st.sessions.values()), checkpoint::referenced_commits(st.sessions.values()), homes)
                };
                // an Antigravity sign-in a quit or a crash interrupted left its
                // token aside: back now, before any sign-in can start
                for home in &agy_homes {
                    antigravity::settle_token_backup(home);
                }
                // no command has run yet (setup comes first), so no install of this launch
                let launched = std::time::SystemTime::now();
                std::thread::spawn(move || {
                    // npm caches, archives and staging folders an install that a
                    // quit, a crash or a force-kill cut short left behind
                    let n = installer::sweep_stale_install_temps(launched);
                    if n > 0 {
                        eprintln!("removed {n} interrupted install temp(s)");
                    }
                    // the Antigravity agent's unpacked runtimes (~1 GB each) that a
                    // force-killed launch of an earlier run left behind
                    for home in &agy_homes {
                        antigravity::sweep_run_temps(home);
                    }
                    // a session, the settings or the accounts couldn't be read:
                    // what looks unused may be theirs
                    if store::data_unread() {
                        return;
                    }
                    // empty scratch folders no session or automation uses (a "no project" pick never sent)
                    scratch::prune_empty_except(workdirs);
                    let n = checkpoint::prune_orphans_except(&shadows);
                    if n > 0 {
                        eprintln!("removed {n} unused checkpoint repo(s)");
                    }
                    // inside the repos still in use: checkpoints no turn points at
                    let n = checkpoint::prune_refs(&keep);
                    if n > 0 {
                        eprintln!("pruned {n} unreferenced checkpoint(s)");
                    }
                });
            }
            // the store tells session windows what it saves (session_window::saved)
            session_window::init(app.handle());
            // a panic (abort in release) must not leave the CLIs running
            install_panic_stop(app.handle());
            // deep-link events while the app is running (macOS AppleEvent path)
            let handle = app.handle().clone();
            app.listen("deep-link://new-url", move |ev| {
                if let Ok(urls) = serde_json::from_str::<Vec<String>>(ev.payload()) {
                    for u in urls {
                        if u.starts_with("renviel://") {
                            handle_renviel_url(&handle, &u);
                        }
                    }
                }
            });
            // cold-start: the app itself was launched by a renviel:// URL
            // (Windows argv / get_current covers the plugin's stored URL)
            for arg in std::env::args() {
                if arg.starts_with("renviel://") {
                    handle_renviel_url(app.handle(), &arg);
                }
            }

            // Renviel's own tools for the agent read the store and the running map
            renviel_tools::init(app.state::<AppState>().store.clone(), app.state::<AppState>().running.clone());
            agent_browser::init(app.handle().clone());
            computer_use::init(app.handle().clone());
            image_gen::init(app.handle().clone());
            devices::init(app.handle().clone());
            dev_servers::init(app.handle().clone());
            browser_profiles::prune_temp();
            session_messages::init(app.handle().clone());
            visuals::init(app.handle().clone());
            memory::init(app.handle().clone());
            task_proposals::init(app.handle().clone());

            // no idle sleep while an agent works (Settings → Notifications)
            {
                let running = app.state::<AppState>().running.clone();
                let store = app.state::<AppState>().store.clone();
                keep_awake::start(
                    move || running.lock().map(|m| m.values().filter(|e| !e.quiet).count()).unwrap_or(0),
                    move || store.lock().map(|s| s.settings.keep_awake).unwrap_or(true),
                );
            }

            // dev servers the turns' agents start, found while they run
            // (agent_servers.rs), whether or not their sessions are on screen
            {
                let running = app.state::<AppState>().running.clone();
                let store = app.state::<AppState>().store.clone();
                agent_servers::watch(
                    move || {
                        let map = running.lock().unwrap_or_else(|e| e.into_inner());
                        map.iter()
                            .filter(|(k, e)| e.is_turn(k))
                            .filter_map(|(k, e)| e.pid.map(|root| agent_servers::Turn { session: k.clone(), root }))
                            .collect()
                    },
                    move |s| agent_held_ports(&store, s),
                );
            }

            // the CLIs kept current when Settings → Models says so
            start_cli_auto_updates(app.handle().clone());
            // unused clean branch folders go when Settings → Data says so
            worktrees::start_cleanup(app.handle().clone());

            // anonymous usage counts (no setting; the privacy policy says what they hold)
            usage_ping::start(
                app.state::<AppState>().store.clone(),
                app.package_info().version.to_string(),
            );

            #[cfg(target_os = "macos")]
            app.on_menu_event(|app, ev| on_app_menu(app, ev.id().as_ref()));

            // menu-bar / system-tray icon — Show + Quit, in the stored
            // language until the window says which one it shows
            // (native_menus.rs, set_menu_language)
            let menu_lang = native_menus::lang_of(native_menus::offered(&app.state::<AppState>().store.lock().unwrap().settings.language));
            let menu = native_menus::tray_menu(app.handle(), menu_lang)?;
            // macOS: the mark alone as a template image (owner, 2026-11-27: the
            // app's tile drew small in the menu bar), which the menu bar tints
            // for its light / dark look; Windows: the app icon, whose small
            // sizes carry a larger mark (icons/icon.ico)
            #[cfg(target_os = "macos")]
            // (raw RGBA of icons/tray-template.png, 44×44: no PNG decoder needed)
            let tray_icon = tauri::image::Image::new(include_bytes!("../icons/tray-template.rgba"), 44, 44);
            #[cfg(not(target_os = "macos"))]
            let tray_icon = app.default_window_icon().unwrap().clone();
            // (a plain icon on Windows: only macOS has template images)
            TrayIconBuilder::with_id(native_menus::TRAY_ID)
                .icon_templated(tray_icon)
                // its name under the pointer, and in Windows' own list of tray icons
                .tooltip("Renviel")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, ev| match ev.id().as_ref() {
                    "quit" => {
                        kill_all_children(app);
                        app.exit(0)
                    }
                    "show" => reveal_main_window(app),
                    _ => {}
                })
                // left click = usage popover under the icon; the menu
                // (Show / Quit) stays on right click
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: tauri::tray::MouseButtonState::Up,
                        rect,
                        ..
                    } = ev
                    {
                        toggle_tray_popover(tray.app_handle(), rect);
                    }
                })
                .build(app)?;
            // macOS: the menu bar in the same language (Tauri's default one is English)
            if let Err(e) = native_menus::apply(app.handle(), menu_lang) {
                eprintln!("menus: {e}");
            }

            // global hotkey (Settings → Keyboard; default ⌘⇧Space) toggles
            // the window. Another app may already own the combo: that must
            // not abort startup, the hotkey is a convenience — the failure
            // is kept for Settings (hotkey_status), which offers a retry
            let (hotkey, capture) = {
                let st = app.state::<AppState>();
                let st = st.store.lock().unwrap();
                (st.settings.global_hotkey.clone(), st.settings.capture_hotkey.clone())
            };
            if let Err(e) = apply_hotkey(app.handle(), &hotkey, &capture) {
                eprintln!("global shortcut unavailable: {e}");
            }
            // debug builds: RENVIEL_ISLAND_DEMO shows the notch island with a fixed list
            island::start_demo(app.handle());
            // debug builds: RENVIEL_COMPUTER_DEMO shows computer use's indicator
            computer_use::start_demo(app.handle());

            Ok(())
        })
        .invoke_handler(browser::deny_panes(tauri::generate_handler![
            removed_provider_data,
            remove_removed_provider_data,
            show_main_window,
            win_dictation::win_dictation_start,
            win_dictation::win_dictation_stop,
            rewind::rewind_preview,
            rewind::rewind_session,
            merge_back::seed_session_from,
            merge_back::merge_back_note,
            window_capture::capture_permission,
            computer_use::computer_use_answer,
            image_gen::image_gen_answer,
            image_gen::image_gen_accounts,
            image_gen::image_gen_allow,
            context_breakdown_of,
            image_gen::image_gen_now,
            image_gen::image_gen_stop,
            devices::device_agent_answer,
            computer_use::computer_use_forget_app,
            computer_use::computer_use_access,
            computer_use::computer_use_request_access,
            window_capture::capture_windows,
            window_capture::capture_window,
            window_capture::capture_window_text,
            subagent_thread::subagent_thread,
            fast_mode::set_session_fast,
            set_session_read_only,
            session_window::open_session_window,
            session_window::open_visual_window,
            session_window::visual_to_draft,
            session_window::set_split_pane,
            session_window::session_windows,
            session_window::turn_snapshot,
            session_window::session_window_focused,
            build_info,
            create_entry,
            rename_entry,
            reveal_path,
            open_in::detect_open_targets,
            open_in::open_in_app,
            install_cli,
            cli_updates,
            update_cli,
            cli_status,
            endpoint_configure,
            endpoint_clear,
            preview_html,
            visual_from_block,
            tray_appearance,
            visuals::visual_page,
            visuals::visual_code,
            visuals::visual_info,
            visuals::visual_state_set,
            visual_snapshot::visual_snapshot,
            agent_images::agent_image_save,
            agent_images::agent_image_copy,
            whats_new::whats_new,
            visuals::visual_open,
            visuals::visual_still,
            open_session_html,
            session_file,
            store::moved_aside,
            store::app_notices,
            worktrees::worktree_include_lines,
            worktrees::worktree_include_now,
            running_turns,
            resync_turns,
            profile_usage_periods,
            quit_app,
            detect_tools,
            dictation_supported,
            open_system_settings,
            list_profiles,
            create_profile,
            delete_profile,
            login_profile,
            login_cancel,
            service_login::service_login_list,
            service_login::service_login_web,
            service_login::service_login_key,
            create_session,
            list_sessions,
            session_summary,
            list_sessions_full,
            get_session,
            search_messages,
            delete_session,
            truncate_session,
            fork_session,
            turn_diff,
            session_diff,
            git_status,
            multi_repo::git_repos,
            git_stage::git_stage,
            git_stage::git_unstage,
            git_stage::git_discard,
            git_stage::git_stage_diff,
            git_stage::git_apply_hunk,
            git_stage::git_commit_staged,
            git_scope::git_scope_files,
            git_scope::git_scope_diff,
            git_scope::git_scope_commits,
            git_commit,
            git_push,
            compact_session,
            git_pr,
            git_pr_panel,
            git_pr_failing_logs,
            git_pr_review_feedback,
            git_pr_merge,
            gh_issue_list,
            gh_issue_view,
            issue_queue::issue_queue_read,
            issue_queue::issue_queue_branches,
            create_worktree_session,
            set_session_compare,
            set_session_resume_at,
            trust_folder,
            untrust_folder,
            automations::automation_runs,
            automations::automation_run_save,
            automations::automation_runs_mark_read,
            automations::automation_runs_clear,
            automations::automation_save,
            automations::automation_delete,
            automations::automation_arm_turn,
            automations::automation_check_folder,
            automations::missing_folders,
            check::run_check_now,
            check::set_check_forced,
            check::clear_forced_checks,
            answer_approval,
            answer_question,
            steer_turn,
            dock_badge::set_attention_badge,
            island::island_publish,
            island::island_view,
            island::island_panel,
            set_session_worktree,
            session_branch_untouched,
            grok_project_holds_tools,
            grok_signs_in_through_cursor,
            git_repo_brief,
            worktrees::git_branch_choices,
            worktrees::list_worktrees,
            worktrees::worktree_disk_size,
            worktrees::remove_worktree,
            worktrees::remove_unused_worktrees,
            undo_preview,
            undo_turn,
            list_workspace_files,
            second_opinion,
            draft_git_text,
            linear::linear_status,
            linear::linear_connect,
            linear::linear_disconnect,
            linear::linear_issues,
            linear::linear_issue,
            set_session_pinned,
            set_session_archived,
            deep_link_take,
            scratch_folder,
            scratch::list_scratch_leftovers,
            scratch::scratch_disk_size,
            scratch::trash_scratch_folders,
            side_chat,
            set_message_pinned,
            set_session_options,
            save_attachment,
            import_attachment,
            clear_all_sessions,
            rename_session,
            set_session_model,
            set_session_effort,
            set_session_workdir,
            rename_profile,
            list_terminal_sessions,
            terminal_projects,
            import_terminal_session,
            setup_sync_status,
            set_profile_sync_setup,
            setup_sync_now,
            skills_list,
            skill_install,
            skill_remove,
            plugins_list,
            plugin_install,
            plugin_remove,
            profile_usage,
            list_models,
            last_models,
            session_configured_model,
            claude_commands,
            send_message,
            stop_turn,
            preview_handoff,
            switch_provider,
            open_url,
            traffic_lights,
            set_menu_language,
            main_ready,
            appearance::system_accent,
            appearance::background_image_read,
            get_settings,
            update_settings,
            check_binary,
            mcp_test,
            mcp_secrets_missing,
            mcp_missing_programs,
            default_settings,
            reveal_dir,
            disk_usage,
            update_check,
            update_install,
            update_relaunch,
            get_account,
            account_login,
            account_email_start,
            account_email_verify,
            account_dev_login,
            account_refresh,
            account_sessions,
            account_revoke_others,
            account_delete,
            account_logout,
            list_dir,
            read_file,
            write_file,
            term_start,
            term_input,
            term_resize,
            term_stop,
            hotkey_status,
            browser::browser_open,
            browser::browser_place,
            browser::browser_close,
            browser::browser_reload,
            browser::browser_url,
            browser::browser_probe,
            browser::browser_pick,
            browser::browser_devtools,
            agent_browser::browser_agent_answer,
            agent_browser::browser_agent_view,
            agent_browser::browser_agent_touched,
            agent_browser::browser_agent_hand_back,
            browser::browser_profile_add,
            session_messages_pending,
            task_proposals_pending,
            device_list,
            pr_inbox_list,
            read_file_bytes,
            pr_inbox_detail,
            pr_inbox_review,
            pr_inbox_threads,
            pr_inbox_reply,
            pr_inbox_resolve,
            pr_inbox_fetch,
            device_boot,
            device_shutdown,
            device_screenshot,
            device_tap,
            device_swipe,
            device_text,
            device_install,
            device_launch,
            device_open_url,
            device_pick,
            task_proposal_done,
            memory_get,
            memory_set,
            memory_projects,
            memory_proposals,
            memory_resolve,
            session_message_done,
            browser::browser_profile_clear,
            browser::browser_profile_remove,
            dev_servers_list,
            dev_server_start,
            dev_server_stop,
            dev_server_log,
            dev_servers_agent,
        ]))
        .build(tauri::generate_context!())
        .expect("error while running renviel")
        .run(|app, ev| match ev {
            // the one hook every exit passes through (⌘Q from the app menu
            // never reaches our quit paths — AppKit terminates directly)
            tauri::RunEvent::Exit => kill_all_children(app),
            // Dock icon clicked while the window is closed (hidden)
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => reveal_main_window(app),
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_comparisons_sides_keep_the_order_they_were_started_in() {
        let started = |now, group: &[i64]| super::side_started(now, group.iter().copied());
        assert_eq!(started(100, &[]), 100);
        // two and three made within the same second
        assert_eq!(started(100, &[100]), 101);
        assert_eq!(started(100, &[101, 100]), 102);
        assert_eq!(started(140, &[100, 101]), 140);
    }

    /// off as a fallback value: nothing is stored
    #[cfg(target_os = "macos")]
    #[test]
    fn typed_quotes_and_dashes_stay_as_typed() {
        use objc2_foundation::{NSString, NSUserDefaults};
        super::keep_typed_punctuation();
        let defaults = NSUserDefaults::standardUserDefaults();
        for key in super::PUNCTUATION_DEFAULTS.map(NSString::from_str) {
            assert!(defaults.objectForKey(&key).is_some() && !defaults.boolForKey(&key), "{key}");
        }
    }

    /// macOS: a standard account doesn't update an app another account owns
    /// (the privileged swap would hand it the copy everyone launches); its
    /// own app, one it can replace anyway, or an administrator still update
    #[cfg(target_os = "macos")]
    #[test]
    fn an_update_never_hands_another_accounts_app_to_this_one() {
        use super::takes_over;
        // (mine, can_replace, admin)
        assert!(takes_over(false, false, false), "standard account, admin-installed app");
        assert!(!takes_over(true, false, false), "its own copy: nothing changes hands");
        assert!(!takes_over(false, true, false), "it could replace the app without a password");
        assert!(!takes_over(false, false, true), "an administrator");
        // this test process: its own folder, so never refused
        let dir = std::env::temp_dir().join(format!("rv-upd-{}", std::process::id()));
        let app = dir.join("Renviel.app");
        std::fs::create_dir_all(&app).unwrap();
        assert!(!super::update_takes_over_the_app(&app));
        // a root-owned app in a folder only root writes, from an administrator: allowed
        assert_eq!(super::update_takes_over_the_app(std::path::Path::new("/System/Applications/Calculator.app")), !super::in_admin_group());
        let _ = std::fs::remove_dir_all(&dir);
        // checked before anything is downloaded
        let src = include_str!("main.rs");
        let at = src.find("async fn update_install(").unwrap();
        let guard = src[at..].find("if update_needs_owner() {").unwrap();
        assert!(guard < src[at..].find(".download(").unwrap());
        assert!(src.contains("installed_bundle().is_some_and(|b| update_takes_over_the_app(&b))"));
        // and the check already says so: no Update button that can't work,
        // no launch install that fails once per version
        let at = src.find("async fn update_check(").unwrap();
        assert!(src[at..at + 4000].contains("needs_owner: update_needs_owner(),"));
    }

    /// A made picture shows once: Renviel's own file, not the copy the CLI
    /// hands back (Claude Code re-encodes a large one). Every other tool keeps
    /// its pictures, and so does an answer naming a file that isn't there.
    #[test]
    fn a_made_picture_shows_once() {
        use super::{model, store, with_made_pictures, StreamEvent};
        let sid = "made-once";
        let dir = store::app_dir().join("attachments").join("generated").join(sid);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("image-0a1b2c3d4e.png"), b"x").unwrap();
        let end = |id: &str, name: &str| StreamEvent::ToolEnd { id: id.into(), ok: true, output: Some(format!("Made 1\n(renviel-image:{sid}/{name})")), exit_code: None, duration_ms: None };
        let raw = |id: &str| StreamEvent::RawImage { tool_id: Some(id.into()), source: model::ImageSource::Base64 { data: "eA==".into() }, alt: String::new() };
        let shown = |evs: Vec<StreamEvent>| {
            with_made_pictures(sid, evs)
                .into_iter()
                .filter_map(|e| match e {
                    StreamEvent::RawImage { tool_id, source, .. } => Some((tool_id.unwrap(), matches!(source, model::ImageSource::File { .. }))),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let here = "image-0a1b2c3d4e.png";
        assert_eq!(shown(vec![end("a", here), raw("a"), raw("b")]), [("a".to_string(), true), ("b".to_string(), false)]);
        assert_eq!(shown(vec![raw("a"), end("a", here)]), [("a".to_string(), true)]);
        assert_eq!(shown(vec![end("a", "image-gone.png"), raw("a")]), [("a".to_string(), false)]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A copy on a read-only volume (its disk image, a translocated app) is told
    /// to move, before anything is downloaded.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_copy_on_a_read_only_volume_is_told_to_move() {
        use std::path::Path;
        assert!(super::runs_from_read_only(Path::new("/private/var/folders/x/T/AppTranslocation/0A-1B/d/Renviel.app")));
        // the system volume is mounted read-only
        assert!(super::runs_from_read_only(Path::new("/System/Applications/Calculator.app")));
        assert!(!super::runs_from_read_only(&std::env::temp_dir()));
        assert!(!super::runs_from_read_only(Path::new("/Applications")));
        assert!(!super::runs_from_read_only(Path::new("/no/such/Renviel.app")));
        let src = include_str!("main.rs");
        let at = src.find("async fn update_install(").unwrap();
        assert!(src[at..].find("if update_needs_move() {").unwrap() < src[at..].find(".download(").unwrap());
        let at = src.find("async fn update_check(").unwrap();
        assert!(src[at..at + 4000].contains("needs_move: update_needs_move(),"));
    }

    /// The relaunch comes to the front only when Renviel was there: never
    /// over the app the person is typing in.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_relaunch_comes_forward_only_from_the_front() {
        assert_eq!(super::relaunch_open_flags(true), &["-n"]);
        assert_eq!(super::relaunch_open_flags(false), &["-n", "-g"]);
        let src = include_str!("main.rs");
        let at = src.find("fn update_relaunch(").unwrap();
        let body = &src[at..at + src[at..].find("\n}\n").unwrap()];
        // focus is read before the turns stop and the windows go
        assert!(body.find("is_focused()").unwrap() < body.find("kill_all_children(&app);").unwrap());
        assert!(body.find("app.cleanup_before_exit();").unwrap() < body.find("Command::new(\"/usr/bin/open\")").unwrap());
    }

    /// Installing reads a copy of the pending update: after a failed attempt
    /// it is still there, so "Try again" / "Update now" can run again.
    #[test]
    fn a_failed_install_keeps_the_update_for_a_retry() {
        let pending = std::sync::Mutex::new(Some(String::from("0.0.13")));
        assert_eq!(super::pending_for_install(&pending).unwrap(), "0.0.13");
        // first attempt failed: the second still finds it
        assert_eq!(super::pending_for_install(&pending).unwrap(), "0.0.13");
        assert!(pending.lock().unwrap().is_some());
        let none: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
        assert!(super::pending_for_install(&none).is_err());
    }

    /// A link the OS opens carries no raw quote or space: Windows puts it into
    /// the handler's `"%1"` as it is (an agent's mailto href, read raw).
    #[test]
    fn a_browser_url_holds_nothing_a_handler_command_line_would_split() {
        use super::browser_url;
        let hostile = "mailto:a@example.invalid\" /a \"C:\\dummy\\canary.txt";
        let out = browser_url(hostile).unwrap();
        assert_eq!(out, "mailto:a@example.invalid%22%20/a%20%22C:%5Cdummy%5Ccanary.txt");
        for raw in [
            hostile,
            "mailto:a@b.invalid?subject=hi \"x\" | y ^ z`<>{}",
            "https://example.invalid/p\"a th?q=\"v w\"#f\"g h",
            "http://example.invalid/a|b^c\\d",
            "mailto:a@b.invalid\tx\u{7f}y",
        ] {
            let out = browser_url(raw).unwrap();
            assert!(!out.contains(['"', ' ', '\t', '<', '>', '`', '^', '|', '{', '}', '\\', '\u{7f}']), "{raw} -> {out}");
            assert!(out.is_ascii(), "{out}");
        }
        // ordinary links come out as they went in (a query's & stays a separator)
        for ok in [
            "https://renviel.com/docs?a=1&b=2#x",
            "http://127.0.0.1:1420/",
            "mailto:contact@renviel.com?subject=Hello%20there&body=x",
        ] {
            assert_eq!(browser_url(ok).as_deref(), Some(ok));
        }
        assert_eq!(browser_url("HTTPS://Example.invalid/A").as_deref(), Some("https://example.invalid/A"));
        // nothing that names a file, an app or a script
        for bad in ["file:///C:/x.exe", "C:\\x.exe", "javascript:alert(1)", "ms-settings:privacy", "data:text/html,x", "", "https://"] {
            assert_eq!(browser_url(bad), None, "{bad}");
        }
    }

    /// The settings pages dictation can open are a fixed list: anything else,
    /// a URL included, opens nothing.
    #[test]
    fn settings_pages_are_a_fixed_list() {
        use super::settings_pane_url;
        for bad in ["", "x-apple.systempreferences:com.apple.preference.security", "https://example.com", "dictation "] {
            assert_eq!(settings_pane_url(bad), None, "{bad:?}");
        }
        assert!(settings_pane_url("privacy-mic").is_some());
        assert!(settings_pane_url("privacy-speech").is_some());
        #[cfg(target_os = "macos")]
        assert!(settings_pane_url("dictation").unwrap().starts_with("x-apple.systempreferences:"));
        #[cfg(not(target_os = "macos"))]
        assert_eq!(settings_pane_url("dictation"), None);
    }

    use super::{
        account_hint, account_identity, auto_title, codex_plan, claude_account, copilot_account, extract_url, fold_text,
        duplicate_profiles, login_fingerprint, match_snippet, mentioned_files,
        owned_profile_home, profile_busy, push_stderr_line, rank_files, request_stop,
        searchable, strip_json_comments, term_shell_args, undo_target, windows_login_launch, windows_login_script,
        acp_sign_in_aside, RunEntry, TokenTally, SIGN_IN_BUSY,
    };
    use crate::{antigravity, checkpoint};
    use std::collections::HashMap;
    use crate::model::{ChatMsg, Provider, StreamEvent, TurnMeta};

    /// A side run's view (second opinion, review step, diff review, commit /
    /// PR text) never carries the session's Fast switch to the account it runs
    /// on: no `service_tier` reaches that CLI's argv, exec or app-server.
    #[test]
    fn a_side_run_view_drops_fast_mode() {
        let other: crate::model::Profile = serde_json::from_value(serde_json::json!({
            "id": "other", "label": "Codex 2", "provider": "codex", "created_at": 0
        }))
        .unwrap();
        let mut s = super::new_session("p".into(), std::env::temp_dir());
        s.fast = true;
        s.model = Some("gpt-5-codex".into());
        let settings = crate::model::Settings::default();
        let tier = |cmd: &tokio::process::Command| cmd.as_std().get_args().any(|a| a.to_string_lossy().contains("service_tier"));
        // the main turn on its own Codex account carries it
        let mut own = other.clone();
        own.id = "p".into();
        assert!(tier(&crate::engine::build_command(std::path::Path::new("/bin/true"), &own, &s, &settings, "go", &[])));
        super::side_run_view(&mut s, &other.id);
        assert!(!s.fast && s.model.is_none() && s.profile_id == "other");
        assert!(!tier(&crate::engine::build_command(std::path::Path::new("/bin/true"), &other, &s, &settings, "go", &[])));
        assert!(!tier(&crate::engine::build_app_server_command(
            std::path::Path::new("/bin/true"),
            &other,
            &s,
            &settings,
            crate::engine::McpApproval::PerMode
        )));
        // the side question clears it too, and so does a switch to another account
        let src = include_str!("main.rs");
        let side_q = &src[src.find("a side question is already being answered").unwrap()..];
        let side_q = &side_q[..side_q.find("side_chat::build_prompt").unwrap()];
        assert!(side_q.contains("session.fast = false;"));
        let switch = &src[src.find("fn switch_provider(").unwrap()..];
        let switch = &switch[..switch.find("let to_model = engine::model_for_profile").unwrap()];
        assert!(switch.contains("if cur_id != target_profile_id {\n            sess.fast = false;"));
        // …with the model its last turn ran: another account may run another
        assert!(switch.contains("sess.last_model = None;"));
        assert!(switch.contains("\"fast\": sess.fast,"), "the undo keeps it");
        assert!(switch.contains("sess.fast = prev.undo.get(\"fast\")"), "and restores it");
    }

    /// `/compact` in a Codex session runs on the app-server even with Live
    /// answers off (only it can compact a thread), marked as a compaction.
    #[test]
    fn a_codex_compact_always_goes_through_the_app_server() {
        let mut s = super::new_session("p".into(), std::env::temp_dir());
        s.cli_session_id = Some("th-1".into());
        let settings = crate::model::Settings { codex_live: false, ..Default::default() };
        assert!(super::rpc_spec(Provider::Codex, &s, &settings, None, None, "hi", &[], false, false).is_none());
        let spec = super::rpc_spec(Provider::Codex, &s, &settings, None, None, "/compact", &[], false, true).expect("app-server");
        assert!(spec.compact && spec.resume.as_deref() == Some("th-1"));
        assert!(super::rpc_spec(Provider::Claude, &s, &settings, None, None, "/compact", &[], false, true).is_none());
    }

    /// Renviel's `/compact` note says what happened and carries the conversation.
    #[test]
    fn the_compact_seed_carries_the_conversation() {
        let mut s = super::new_session("p".into(), std::env::temp_dir());
        assert!(crate::handoff::compact_seed(&s, Some(Provider::OpenCode)).is_none(), "nothing to carry yet");
        s.messages.push(ChatMsg::new("user", "text", "Add a login page"));
        let seed = crate::handoff::compact_seed(&s, Some(Provider::OpenCode)).unwrap();
        assert!(seed.starts_with("The conversation was compacted"), "{seed}");
        assert!(seed.contains("Add a login page"), "{seed}");
    }

    /// An Antigravity resume carries what a new session would need if the agent
    /// no longer has the conversation: the earlier turns, then this request once.
    #[test]
    fn an_antigravity_resume_carries_the_conversation_for_a_new_session() {
        let home = std::env::temp_dir().join(format!("renviel-acp-spec-{}", std::process::id()));
        let profile = test_profile(Provider::Antigravity, &home);
        let settings = crate::model::Settings::default();
        let mut s = super::new_session("p1".into(), std::env::temp_dir());
        s.messages.push(ChatMsg::new("user", "text", "Add a login page"));
        s.messages.push(ChatMsg::new("agent", "text", "Done: login.tsx"));
        s.messages.push(ChatMsg::new("user", "text", "Now the logout button"));
        // a new session: the prompt alone (a seed would ride in it already)
        let spec = super::acp_spec(crate::acp_agents::Agent::Antigravity, &profile, &s, &settings, "Now the logout button", &[], false, false, true);
        assert!(spec.fallback_prompt.is_none());
        s.cli_session_id = Some("ag-old".into());
        let spec = super::acp_spec(crate::acp_agents::Agent::Antigravity, &profile, &s, &settings, "Now the logout button", &[], false, false, true);
        assert_eq!(spec.prompt, "Now the logout button");
        let fb = spec.fallback_prompt.clone().expect("a resume has a fallback");
        assert!(fb.starts_with("The earlier session of this conversation couldn't be continued"), "{fb}");
        assert!(fb.contains("Add a login page") && fb.contains("Done: login.tsx"), "{fb}");
        assert!(fb.ends_with("\n\n---\n\nNow the logout button"), "{fb}");
        assert_eq!(fb.matches("Now the logout button").count(), 1, "the request is sent once: {fb}");
        // the home holds no sign-in: refused before the agent is launched, never retried
        assert!(spec.cannot_start().is_some());
        assert!(super::acp_cannot_start(&Some(super::Rpc::Acp(spec))).is_some());
        assert!(super::acp_cannot_start(&None).is_none());
    }

    /// A Claude message that starts with `/command` is sent as typed — the CLI
    /// runs a command only as the message's first words (probed on 2.1.289) —
    /// and the one-shot notes wait; any other message gets its usual wrapping.
    #[test]
    fn a_claude_command_goes_out_bare_and_keeps_the_notes_waiting() {
        let mut s = super::new_session("p".into(), std::env::temp_dir());
        s.pending_note = Some("[the user undid your last turn]".into());
        s.seed_context = Some("[handoff]".into());
        let atts = vec!["/tmp/a.png".to_string()];
        // an ordinary message: everything stands before it
        let (p, bare) = super::build_turn_prompt(Provider::Claude, "fix the bug".into(), "Be brief.", &atts, &s);
        assert!(!bare);
        assert!(p.starts_with("[the user undid your last turn]\n\n"), "{p}");
        for part in ["[handoff]", "Be brief.", "- /tmp/a.png", "fix the bug"] {
            assert!(p.contains(part), "{part} in {p}");
        }
        // a command: first words, untouched; the files follow it; nothing else
        let (p, bare) = super::build_turn_prompt(Provider::Claude, "/code-review src/lib.rs".into(), "Be brief.", &atts, &s);
        assert!(bare);
        assert!(p.starts_with("/code-review src/lib.rs\n\nThe user attached these files"), "{p}");
        assert!(p.ends_with("- /tmp/a.png"), "{p}");
        assert!(!p.contains("handoff") && !p.contains("Be brief.") && !p.contains("undid"), "{p}");
        let (p, bare) = super::build_turn_prompt(Provider::Claude, "/compact".into(), "Be brief.", &[], &s);
        assert!((p.as_str(), bare) == ("/compact", true));
        // the same text for another CLI is just a message, wrapped as before
        let (p, bare) = super::build_turn_prompt(Provider::Codex, "/compact".into(), "Be brief.", &[], &s);
        assert!(!bare && p.starts_with("[the user undid") && p.contains("Be brief."), "{p}");
        // a path is not a command
        let (p, bare) = super::build_turn_prompt(Provider::Claude, "/usr/bin/env is where?".into(), "", &[], &s);
        assert!(!bare && p.ends_with("/usr/bin/env is where?") && p.starts_with("[the user undid"), "{p}");
    }

    /// Codex's Plan was its Read only turn and nothing asked for a plan: now the
    /// turn's own text asks, only in Codex's Plan, never on a `/compact`.
    #[test]
    fn a_codex_plan_turn_asks_for_a_plan() {
        let p = super::with_plan_note(Provider::Codex, "plan", "add a cache".into(), false);
        assert!(p.starts_with("[Plan mode]") && p.ends_with("\n\nadd a cache"), "{p}");
        assert!(p.contains("change nothing") && p.contains("plan"), "{p}");
        for (provider, perm, compact) in [
            (Provider::Codex, "read-only", false),
            (Provider::Codex, "workspace-write", false),
            (Provider::Codex, "plan", true),
            // the others have a plan mode of their own (claude --permission-mode plan, …)
            (Provider::Claude, "plan", false),
            (Provider::OpenCode, "plan", false),
        ] {
            assert_eq!(super::with_plan_note(provider, perm, "add a cache".into(), compact), "add a cache", "{provider:?} {perm}");
        }
        // run_turn adds it to the prompt it built, with the turn's own mode
        let src = include_str!("main.rs");
        let body = &src[src.find("async fn run_turn(").unwrap()..];
        let built = body.find("build_turn_prompt(provider, prompt,").unwrap();
        let noted = body.find("with_plan_note(provider, settings.permission(provider), prompt, codex_compact)").expect("run_turn notes a plan");
        let spec = body.find("let mut spec = ").unwrap();
        assert!(built < noted && noted < spec, "noted after it is built, before the app-server spec and the command take it");
    }

    /// One turn as run_turn does it for the instructions block: what is sent,
    /// then what the conversation holds once the CLI answered with `cli_id`.
    #[allow(clippy::too_many_arguments)]
    fn instructions_turn(provider: Provider, auto: bool, s: &mut crate::model::Session, block: &str, typed: &str, fine: bool, cli_id: &str, rows: &[ChatMsg]) -> String {
        let hash = (!block.trim().is_empty()).then(|| super::instructions_hash(block));
        let sent = hash.as_deref().is_some_and(|h| super::instructions_due(provider, auto, s, h));
        let (p, bare) = super::build_turn_prompt(provider, typed.into(), if sent { block } else { "" }, &[], s);
        let in_it = hash.is_some() && (!sent || !bare);
        let codex_compact = provider == Provider::Codex && typed.trim() == "/compact" && s.cli_session_id.is_some();
        s.cli_session_id = Some(cli_id.into());
        let before = s.cli_instructions.take();
        s.cli_instructions = super::instructions_after(s.cli_session_id.as_deref(), hash.as_deref(), in_it, fine, super::turn_compacted(typed, bare, codex_compact, rows), before);
        p
    }

    /// The custom instructions and memory go to Claude and Codex once per CLI
    /// conversation (2026-12-09; they used to pile up one copy per turn), and
    /// again whenever the conversation may not hold them.
    #[test]
    fn the_instructions_go_once_per_conversation() {
        let block = "Be brief.\n\nRenviel memory: run the tests with npm t";
        for provider in [Provider::Claude, Provider::Codex] {
            let mut s = super::new_session("p".into(), std::env::temp_dir());
            let turn = |s: &mut crate::model::Session, block: &str, typed: &str| instructions_turn(provider, false, s, block, typed, true, "c1", &[]);
            assert!(turn(&mut s, block, "one").starts_with("Be brief."), "a new conversation gets it");
            assert_eq!(s.cli_instructions.as_ref().map(|c| c.id.as_str()), Some("c1"));
            assert_eq!(turn(&mut s, block, "two"), "two", "{provider:?}: the conversation holds it");
            assert_eq!(turn(&mut s, block, "three"), "three");
            // a changed note: the new block goes once
            let changed = format!("{block}\n- a new note");
            assert!(turn(&mut s, &changed, "four").contains("a new note"));
            assert_eq!(turn(&mut s, &changed, "five"), "five");
            // the conversation went (truncate, handoff, account switch, Renviel's compact…)
            s.cli_session_id = None;
            assert!(turn(&mut s, &changed, "six").starts_with("Be brief."));
            // another conversation id than the one it went into
            s.cli_session_id = Some("c2".into());
            assert!(turn(&mut s, &changed, "seven").starts_with("Be brief."));
            assert_eq!(turn(&mut s, &changed, "eight"), "eight");
            // a failed or stopped turn records nothing new: sent again after it
            s.cli_instructions = None;
            instructions_turn(provider, false, &mut s, &changed, "nine", false, "c1", &[]);
            assert!(s.cli_instructions.is_none());
            assert!(turn(&mut s, &changed, "ten").starts_with("Be brief."));
            // no block: nothing sent, nothing kept
            assert_eq!(turn(&mut s, "", "eleven"), "eleven");
            assert!(s.cli_instructions.is_none());
            assert!(turn(&mut s, &changed, "twelve").starts_with("Be brief."), "set again: sent again");
        }
        // a compaction can summarise it away: the next turn sends it
        let mut s = super::new_session("p".into(), std::env::temp_dir());
        instructions_turn(Provider::Claude, false, &mut s, block, "one", true, "c1", &[]);
        assert_eq!(instructions_turn(Provider::Claude, false, &mut s, block, "/compact", true, "c1", &[]), "/compact", "a bare command carries nothing");
        assert!(s.cli_instructions.is_none());
        assert!(instructions_turn(Provider::Claude, false, &mut s, block, "two", true, "c1", &[]).starts_with("Be brief."));
        let mut row = ChatMsg::new("system", "info", "Context compacted (1.2k tokens before)");
        row.detail = Some(r#"{"code":"compact","pre_tokens":1200,"trigger":"auto"}"#.into());
        instructions_turn(Provider::Claude, false, &mut s, block, "three", true, "c1", &[row]);
        assert!(s.cli_instructions.is_none(), "Claude's own compaction row in the turn");
        // Codex compacting on its own leaves an info row, no code
        instructions_turn(Provider::Codex, false, &mut s, block, "three and a half", true, "c1", &[]);
        assert!(s.cli_instructions.is_some());
        let row = ChatMsg::new("system", "info", crate::codex_rpc::COMPACTED);
        instructions_turn(Provider::Codex, false, &mut s, block, "three and three quarters", true, "c1", &[row]);
        assert!(s.cli_instructions.is_none(), "Codex's own compaction row in the turn");
        instructions_turn(Provider::Codex, false, &mut s, block, "four", true, "c1", &[]);
        assert!(s.cli_instructions.is_some());
        assert_eq!(instructions_turn(Provider::Codex, false, &mut s, block, "/compact", true, "c1", &[]), "/compact");
        assert!(s.cli_instructions.is_none(), "Codex's thread/compact/start");
        // a bare command other than a compaction keeps what the conversation holds
        instructions_turn(Provider::Claude, false, &mut s, block, "five", true, "c1", &[]);
        assert_eq!(instructions_turn(Provider::Claude, false, &mut s, block, "/code-review", true, "c1", &[]), "/code-review");
        assert!(s.cli_instructions.is_some());
        // a command that came due while nothing was held carries none: still due
        s.cli_instructions = None;
        instructions_turn(Provider::Claude, false, &mut s, block, "/code-review", true, "c1", &[]);
        assert!(s.cli_instructions.is_none());
        // a resume that comes back with a new id (Claude's --fork-session) continues it
        instructions_turn(Provider::Claude, false, &mut s, block, "six", true, "c1", &[]);
        assert_eq!(instructions_turn(Provider::Claude, false, &mut s, block, "seven", true, "c3", &[]), "seven");
        assert_eq!(s.cli_instructions.as_ref().map(|c| c.id.as_str()), Some("c3"));
        // every turn where the CLI compacts on its own
        for (provider, auto) in [(Provider::Claude, true), (Provider::Codex, true), (Provider::OpenCode, false), (Provider::Copilot, false), (Provider::Grok, false), (Provider::Pi, false), (Provider::Antigravity, false)] {
            let mut s = super::new_session("p".into(), std::env::temp_dir());
            for typed in ["one", "two", "three"] {
                assert!(instructions_turn(provider, auto, &mut s, block, typed, true, "c1", &[]).starts_with("Be brief."), "{provider:?} auto={auto}: {typed}");
            }
        }
    }

    /// A native rewind may cut the turn that carried the instructions: run_turn
    /// forgets them there, and decides what to send before the prompt is built.
    #[test]
    fn run_turn_sends_the_instructions_only_when_due() {
        let src = include_str!("main.rs");
        let body = &src[src.find("async fn run_turn(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let at = |needle: &str| body.find(needle).unwrap_or_else(|| panic!("run_turn lost {needle:?}"));
        let rewind = at("session.cli_rewind.take()");
        let forgot = at("sess.cli_instructions = None;");
        let due = at("instructions_due(provider, settings.cli_auto_compact, &session, h)");
        let prompt = at("build_turn_prompt(provider, prompt, if instructions_sent { &instructions } else { \"\" },");
        let kept = at("sess.cli_instructions = instructions_after(");
        assert!(rewind < forgot && forgot < due && due < prompt && prompt < kept);
        assert!(body[rewind..forgot].contains("session.cli_instructions = None;"), "the turn's own copy too");
        assert!(body[kept..].contains("fine && !cancelled"), "only a turn that ended well records it");
    }

    /// Notes about a turn: stored once as a `system/info` row with the detail the
    /// chat words in its language; a refused tool says what and why.
    #[test]
    fn notices_become_info_rows_with_a_detail() {
        let mut rows: Vec<ChatMsg> = Vec::new();
        super::push_notice(&mut rows, "Context compacted (1.2k tokens before)", Some(r#"{"code":"compact","pre_tokens":1200}"#));
        super::push_notice(&mut rows, "Context compacted (1.2k tokens before)", Some(r#"{"code":"compact","pre_tokens":1200}"#));
        assert_eq!(rows.len(), 1, "the same note twice in a row is one row");
        assert_eq!((rows[0].role.as_str(), rows[0].kind.as_str()), ("system", "info"));
        assert!(rows[0].detail.as_deref().unwrap().contains("compact"));
        let (message, detail) = super::denied_notice("Bash", "npm publish", "This command requires approval");
        assert_eq!(message, "Bash was not run: npm publish (This command requires approval)");
        let d: serde_json::Value = serde_json::from_str(&detail).unwrap();
        assert_eq!((d["code"].as_str(), d["tool"].as_str(), d["what"].as_str()), (Some("denied"), Some("Bash"), Some("npm publish")));
        assert_eq!(super::denied_notice("WebFetch", "", "").0, "WebFetch was not run");
        let unwatched = super::denied_notice("Bash", "npm publish", "Permission for this tool use was denied. It requires approval, and this session has no approval surface").0;
        assert_eq!(unwatched, "Bash was not run: npm publish (it needs a yes, and nobody was there)");
        // the turn's end names what wasn't told yet
        let call = |id: &str, what: &str| crate::model::DeniedCall { id: Some(id.into()), what: what.into() };
        let calls = [call("a", "npm publish"), call("b", "git push")];
        let told = std::collections::HashSet::from(["a".to_string()]);
        let (message, detail) = super::denied_calls_notice(&calls, false, &told).unwrap();
        assert_eq!(message, "Not allowed, so not run (1): git push");
        assert!(detail.contains("denied_calls") && detail.contains("git push") && !detail.contains("npm"));
        let all = std::collections::HashSet::from(["a".to_string(), "b".to_string()]);
        assert!(super::denied_calls_notice(&calls, true, &all).is_none());
        let many: Vec<_> = (0..30).map(|i| call(&i.to_string(), "x")).collect();
        assert!(super::denied_calls_notice(&many, true, &told).unwrap().0.ends_with(" · …"));
    }

    /// A turn the folder gate refused ends on its error row, with the card's
    /// note just before it (and only the latest note stays).
    #[test]
    fn a_refused_turn_leaves_the_card_note_and_ends_on_the_error() {
        let store: super::SharedStore = std::sync::Arc::new(std::sync::Mutex::new(crate::store::Store::default()));
        let mut s = super::new_session("p".into(), std::env::temp_dir());
        s.id = format!("ft-refuse-{}", std::process::id());
        let id = s.id.clone();
        s.messages.push(ChatMsg::new("user", "text", "hi"));
        // an earlier note, from a turn that ran restricted
        s.messages.push(crate::folder_trust::notice_row(Provider::Claude, false, &[".mcp.json".into()]));
        store.lock().unwrap().sessions.insert(id.clone(), s);
        assert!(super::refuse_for_folder_trust(&store, &id, Provider::Copilot, &[".github/lsp.json".into()]));
        {
            let st = store.lock().unwrap();
            let msgs = &st.sessions[&id].messages;
            let kinds: Vec<(&str, &str)> = msgs.iter().map(|m| (m.role.as_str(), m.kind.as_str())).collect();
            assert_eq!(kinds, [("user", "text"), ("system", "foldertrust"), ("system", "error")]);
            assert!(msgs[2].text.contains("copilot") && msgs[2].text.contains(".github/lsp.json"));
            assert!(msgs[1].detail.as_deref().unwrap().contains("\"refused\""));
            st.delete_session_file(&id);
        }
        // a session that is gone is not an error
        assert!(!super::refuse_for_folder_trust(&store, "nope", Provider::Copilot, &[]));
    }

    /// A finished turn's folder-trust note: restricted, or
    /// a git call Claude refused in its untrusted-folder mode,
    /// which nothing offered to lift before. Not when the switch was off: then
    /// trusting the folder changes nothing for git.
    #[test]
    fn a_turn_whose_git_was_refused_in_untrusted_mode_leaves_the_trust_note() {
        use crate::folder_trust::{Gate, CLAUDE_GIT_REFUSAL, CLAUDE_GIT_REFUSAL_START};
        let mut refused = ChatMsg::new("tool", "Bash", "git status");
        let out = format!("{CLAUDE_GIT_REFUSAL_START} {CLAUDE_GIT_REFUSAL}. Its folder: \"/code/lib\"");
        refused.tool = Some(crate::model::ToolMeta { id: "t".into(), ok: Some(false), output: Some(out), ..Default::default() });
        let rows = [ChatMsg::new("agent", "text", "hi"), refused];
        let verdict = |m: Option<ChatMsg>| {
            m.and_then(|m| m.detail).map(|d| serde_json::from_str::<serde_json::Value>(&d).unwrap()["verdict"].as_str().unwrap().to_string())
        };
        let gate = |gate: Gate, claude_untrusted: bool| super::FolderGate { gate, claude_untrusted, added: Vec::new() };
        assert_eq!(verdict(super::folder_trust_row(&gate(Gate::Untrusted, true), Provider::Claude, &rows, |_| true)).as_deref(), Some("git"));
        assert_eq!(verdict(super::folder_trust_row(&gate(Gate::Untrusted, false), Provider::Claude, &rows, |_| true)), None);
        assert_eq!(verdict(super::folder_trust_row(&gate(Gate::Trusted, false), Provider::Claude, &rows, |_| true)), None);
        assert_eq!(verdict(super::folder_trust_row(&gate(Gate::Untrusted, true), Provider::Claude, &rows[..1], |_| true)), None);
        // restricted says so whatever git did (trusting lifts both)
        let restricted = gate(Gate::Restricted(vec![".mcp.json".into()]), true);
        assert_eq!(verdict(super::folder_trust_row(&restricted, Provider::Claude, &rows, |_| true)).as_deref(), Some("restricted"));
        // The card offers the trust only when it brings
        // git back (a repository trusted by the account's Claude Code), asked about
        // the refused repositories and only when git was refused
        let helps = |m: Option<ChatMsg>| {
            m.and_then(|m| m.detail).and_then(|d| serde_json::from_str::<serde_json::Value>(&d).unwrap()["trustHelps"].as_bool())
        };
        let untrusted = gate(Gate::Untrusted, true);
        let row = super::folder_trust_row(&untrusted, Provider::Claude, &rows, |r| {
            assert_eq!(r, ["/code/lib".to_string()]);
            false
        });
        assert_eq!(helps(row), Some(false));
        assert_eq!(helps(super::folder_trust_row(&untrusted, Provider::Claude, &rows, |_| true)), Some(true));
        assert!(super::folder_trust_row(&untrusted, Provider::Claude, &rows[..1], |_| panic!("asked without a refusal")).is_none());
        // the turn's own road: the account's config is read
        let home = std::env::temp_dir().join(format!("renviel-git-trust-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let mut profile = crate::model::Profile {
            id: "p".into(),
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
            login_expires_at: None, readings_of: None,
            created_at: 0,
        };
        let rt = tokio::runtime::Runtime::new().unwrap();
        assert_eq!(helps(rt.block_on(super::folder_trust_row_off(&untrusted, Provider::Claude, &profile, &rows))), Some(false));
        std::fs::write(home.join(".claude.json"), r#"{"projects":{"/code/lib":{"hasTrustDialogAccepted":true}}}"#).unwrap();
        assert_eq!(helps(rt.block_on(super::folder_trust_row_off(&untrusted, Provider::Claude, &profile, &rows))), Some(true));
        // another account's config holds no record
        profile.home_dir = Some(home.join("other"));
        assert_eq!(helps(rt.block_on(super::folder_trust_row_off(&untrusted, Provider::Claude, &profile, &rows))), Some(false));
        assert!(rt.block_on(super::folder_trust_row_off(&untrusted, Provider::Claude, &profile, &rows[..1])).is_none());
        let _ = std::fs::remove_dir_all(&home);
    }

    /// The panic hook's core: a CLI in its own process group (as turns
    /// spawn it) registered in the running map is gone within ~2 s.
    #[cfg(unix)]
    #[test]
    fn the_panic_stop_ends_a_running_cli_group() {
        use std::os::unix::process::CommandExt;
        use std::sync::Mutex;
        let mut child = std::process::Command::new("sleep").arg("60").process_group(0).spawn().unwrap();
        let running = Mutex::new(std::collections::HashMap::from([(
            "s".to_string(),
            RunEntry { pid: Some(child.id()), ..RunEntry::start("p") },
        )]));
        let terms = Mutex::new(std::collections::HashMap::new());
        super::stop_children_in(&running, &terms, &Mutex::new(None));
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            if child.try_wait().unwrap().is_some() {
                break;
            }
            if std::time::Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                panic!("the CLI survived the panic stop");
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    /// The panicking thread may hold the running lock: the stop skips it
    /// instead of waiting forever (an abort never releases it).
    #[test]
    fn the_panic_stop_skips_a_held_lock() {
        use std::sync::{mpsc, Arc, Mutex};
        let running = Arc::new(Mutex::new(std::collections::HashMap::from([("s".to_string(), RunEntry::start("p"))])));
        let terms = Mutex::new(std::collections::HashMap::new());
        let (held_tx, held_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel::<()>();
        let holder = {
            let running = running.clone();
            std::thread::spawn(move || {
                let _g = running.lock().unwrap();
                held_tx.send(()).unwrap();
                let _ = release_rx.recv();
            })
        };
        held_rx.recv().unwrap();
        let (done_tx, done_rx) = mpsc::channel();
        {
            let running = running.clone();
            std::thread::spawn(move || {
                super::stop_children_in(&running, &terms, &Mutex::new(None));
                let _ = done_tx.send(());
            });
        }
        let returned = done_rx.recv_timeout(std::time::Duration::from_secs(3)).is_ok();
        release_tx.send(()).unwrap();
        holder.join().unwrap();
        assert!(returned, "stop_children_in waited on a held lock");
    }

    /// A headless sign-in waits on its browser callback in its own process
    /// group: the panic stop ends it too (it used to outlive the app).
    #[cfg(unix)]
    #[test]
    fn the_panic_stop_ends_a_waiting_sign_in() {
        use std::os::unix::process::CommandExt;
        use std::sync::Mutex;
        let mut child = std::process::Command::new("sleep").arg("60").process_group(0).spawn().unwrap();
        let logins = Mutex::new(Some(std::collections::HashMap::from([("p".to_string(), (0u64, child.id()))])));
        super::stop_children_in(&Mutex::new(std::collections::HashMap::new()), &Mutex::new(std::collections::HashMap::new()), &logins);
        assert!(logins.lock().unwrap().as_ref().unwrap().is_empty(), "the sign-in is no longer in flight");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while child.try_wait().unwrap().is_none() {
            if std::time::Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                panic!("the sign-in CLI survived the panic stop");
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    /// The edits that cut or re-point a transcript check for a running turn
    /// while holding the store lock: checked before it, a send could claim the
    /// session in between and its turn would then persist into the edited one.
    #[test]
    fn running_turn_checks_hold_the_store_lock() {
        let src = include_str!("main.rs");
        for f in ["fn truncate_session(", "fn compact_session(", "fn set_session_workdir(", "fn switch_provider("] {
            let body = &src[src.find(f).unwrap_or_else(|| panic!("{f}"))..];
            let body = &body[..body.find("\n}\n").unwrap()];
            let (lock, check) = (body.find("state.store.lock()"), body.find("refuse_while_running(&state"));
            assert!(matches!((lock, check), (Some(l), Some(c)) if l < c), "{f} checks the running map before the store lock");
        }
    }

    /// A folder-trust gate may walk the tree and run git,
    /// so main.rs works it out in one place (`folder_gate_off`: a blocking
    /// task, no lock held), once per run, and the command builder (under
    /// `mcp_files_lock`) gets its verdict.
    #[test]
    fn the_folder_gate_is_worked_out_outside_the_locks() {
        let src = include_str!("main.rs");
        let tests = src.find("\nmod tests").unwrap_or(src.len());
        let code = &src[..tests];
        let calls: Vec<usize> = code.match_indices("folder_trust::gate_for_session(").map(|(i, _)| i).collect();
        assert_eq!(calls.len(), 1, "one call, in folder_gate_off");
        let helper = code.find("async fn folder_gate_off(").unwrap();
        assert!(calls[0] > helper && code[helper..calls[0]].contains("spawn_blocking("));
        let build = &code[code.find("async fn build_run_command_off(").unwrap()..];
        let build = &build[..build.find("\n}\n").unwrap()];
        assert!(build.contains("folder: &FolderGate,") && build.contains("folder: Some(folder.gate.verdict())"));
        // Claude's untrusted-folder switch looks up the added folders'
        // repositories: worked out there too, and handed in;
        // the builder only falls back to it when none is handed
        let modes: Vec<usize> = code.match_indices("folder_trust::claude_untrusted_mode(").map(|(i, _)| i).collect();
        assert_eq!(modes.len(), 1, "one call, in folder_gate_off");
        assert!(modes[0] > helper && code[helper..modes[0]].contains("spawn_blocking("));
        assert!(build.contains("claude_untrusted: Some(folder.claude_untrusted)"));
        let engine = include_str!("engine.rs");
        let engine = &engine[..engine.find("\nmod tests").unwrap_or(engine.len())];
        for (i, _) in engine.match_indices("claude_untrusted_mode(") {
            assert!(engine[..i].ends_with("guards.claude_untrusted.unwrap_or_else(|| crate::folder_trust::"), "engine.rs only falls back to it");
        }
        // each side run asks after its store-lock block, before anything starts
        for f in ["async fn second_opinion(", "async fn draft_git_text(", "async fn side_chat("] {
            let body = &code[code.find(f).unwrap_or_else(|| panic!("{f}"))..];
            let body = &body[..body.find("\n}\n").unwrap()];
            let gate = body.find("folder_gate_off(profile.provider, &session, &settings).await").unwrap_or_else(|| panic!("{f}"));
            let last_lock = body.rfind("state.store.lock()").unwrap();
            assert!(last_lock < gate, "{f}: the gate after the store lock is let go");
            assert!(gate < body.find("build_run_command_off(").unwrap(), "{f}");
        }
        // "Trust this folder" works its plan out the same way
        // (it walked and ran git under the store lock): one short
        // lock to copy, the plan in a blocking task, the lock again to record it
        let plans: Vec<usize> = code.match_indices("folder_trust::folders_to_trust(").map(|(i, _)| i).collect();
        assert_eq!(plans.len(), 1, "one call, in trust_folder");
        let body = &code[code.find("async fn trust_folder(").expect("trust_folder is async")..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let plan = body.find("spawn_blocking(move || folder_trust::folders_to_trust(").expect("the plan in a blocking task");
        let first = body.find("let store = state.store.lock().unwrap();\n").unwrap();
        let first_end = first + body[first..].find("\n    };\n").expect("the first lock in its own block");
        let again = body.find("let mut store = state.store.lock().unwrap();").unwrap();
        assert!(first_end < plan && plan < again, "copy under the lock, plan without it, then record");
        assert_eq!(body.matches("state.store.lock()").count(), 2);
        assert!(body[again..].starts_with("let mut store = state.store.lock().unwrap();\n    if !store.sessions.contains_key(&session_id) {"));
    }

    /// A pending Claude cut is made before the turn's prompt is built, used up either
    /// way, and falls back to the note only when it was Claude's to make and failed.
    #[test]
    fn a_pending_claude_cut_runs_before_the_prompt() {
        let src = include_str!("main.rs");
        let body = &src[src.find("async fn run_turn(").unwrap()..];
        let cut = body.find("session.cli_rewind.take()").expect("run_turn takes the plan");
        let prompt = body.find("build_turn_prompt(provider, prompt,").unwrap();
        assert!(cut < prompt, "the cut comes first: a fallback note must reach this turn's prompt");
        let part = &body[cut..prompt];
        assert!(part.contains("claude_rewind::apply("));
        assert!(part.contains("Provider::Codex => codex_rewind::apply("), "Codex cuts its own thread too");
        assert!(part.contains("planned_for == provider"), "a plan is made only by the CLI it was planned for");
        assert!(part.contains("let fell_back = native && !ok;"));
        assert!(part.contains("sess.cli_rewind = None;"));
    }

    /// The workspace checkpoint is in before the CLI or its files: started
    /// once the folder gate let the turn through and a native rewind (which
    /// runs the CLI itself) is done, beside the memory block and the prompt,
    /// and awaited, with the extra folders' ones, before the command's MCP
    /// files and Renviel's tools are written (a slow snapshot never widens
    /// the gap between those files and the spawn). Renviel's share leaves
    /// the rewind's CLI out.
    #[test]
    fn the_checkpoint_lands_before_the_command_and_the_spawn() {
        let src = include_str!("main.rs");
        let body = &src[src.find("async fn run_turn(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let at = |needle: &str| body.find(needle).unwrap_or_else(|| panic!("run_turn lost {needle:?}"));
        let gate = at("folder_trust::Gate::Refuse(files) = &folder_gate.gate");
        let rewind = at("session.cli_rewind.take()");
        let start = at("spawn_blocking(move || checkpoint::snapshot(&wd))");
        let extra = at("spawn_blocking(move || multi_folder::before(&wd, &dirs))");
        let memory = at("memory::turn_block(&session, &settings)");
        let prompt = at("build_turn_prompt(provider, prompt,");
        let wait = at("let pre = pre.await.ok().flatten();");
        let wait_extra = at("Some(h) => h.await.ok(),");
        let build = at("let cmd = build_run_command_off(");
        let tools = at("let cmd = give_tools(");
        let prep = at("let prep = started.elapsed().saturating_sub(rewind_took);");
        let spawn = at("let mut res = run_attempt(");
        assert!(gate < rewind && rewind < start && rewind < extra, "a refused turn copies nothing; a rewind's CLI runs before the copy");
        assert!(start < memory && extra < memory && prompt < wait, "memory and the prompt are built while it runs");
        assert!(wait < build && wait_extra < build && build < tools, "the command's files are written once it is in");
        assert!(tools < prep && prep < spawn, "the CLI starts after both checkpoints");
        assert_eq!(body[start..wait].matches(".await").count(), 0, "nothing else awaited while it runs");
        assert!(body[..start].contains("let started = std::time::Instant::now();"), "prep_ms counts from the turn's start");
        assert!(body[rewind..start].contains("rewind_took = t.elapsed();"), "the rewind's CLI time is measured");
        assert!(body.contains("(started.elapsed().saturating_sub(rewind_took).as_millis() as u64)"), "... and left out of the turn's time");
    }

    /// One exit's paths share a deadline; an exit that didn't happen (a failed
    /// relaunch) doesn't leave later turns believing the app is quitting.
    #[test]
    fn an_exit_has_one_deadline() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        let d = super::exit_deadline(t0);
        assert_eq!(d, t0 + super::EXIT_WAIT);
        assert_eq!(super::exit_deadline(t0 + Duration::from_millis(3500)), d, "the next path of the same exit");
        assert!(super::exit_time_left().is_some());
        let again = super::exit_deadline(t0 + Duration::from_secs(60));
        assert_eq!(again, t0 + Duration::from_secs(60) + super::EXIT_WAIT, "a later exit waits again");
        *super::EXIT_DEADLINE.lock().unwrap() = Some(Instant::now() - Duration::from_secs(5));
        assert_eq!(super::exit_time_left(), None, "past: the app runs as usual");
        *super::EXIT_DEADLINE.lock().unwrap() = None;
    }

    /// Quitting waits for a stopped turn's runner to save its record (the
    /// entry goes once it has), never for an undo's quiet claim, and never
    /// past its deadline.
    #[test]
    fn quitting_waits_for_stopped_turns_to_be_saved() {
        use std::sync::{Arc, Mutex};
        use std::time::{Duration, Instant};
        let running = Arc::new(Mutex::new(std::collections::HashMap::from([
            ("s".to_string(), RunEntry::start("p")),
            ("u".to_string(), RunEntry { quiet: true, ..RunEntry::start("p") }),
        ])));
        let saver = {
            let running = running.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(150));
                running.lock().unwrap().remove("s"); // RunGuard::drop after the persist
            })
        };
        let t0 = Instant::now();
        assert!(super::wait_for_runners(&running, t0 + Duration::from_secs(3)));
        let waited = t0.elapsed();
        saver.join().unwrap();
        assert!(waited >= Duration::from_millis(140) && waited < Duration::from_secs(2), "{waited:?}");
        // a runner that never ends: the deadline wins
        running.lock().unwrap().insert("t".to_string(), RunEntry::start("p"));
        let t0 = Instant::now();
        assert!(!super::wait_for_runners(&running, t0 + Duration::from_millis(200)));
        assert!(t0.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn a_terminal_pid_is_signalled_only_while_its_child_runs() {
        assert_eq!(super::live_pid(Ok(false), Some(42)), Some(42));
        assert_eq!(super::live_pid(Ok(true), Some(42)), None); // reaped: the pid may be reused
        assert_eq!(super::live_pid(Err(std::io::Error::other("x")), Some(42)), None);
        assert_eq!(super::live_pid(Ok(false), None), None);
    }

    /// A paste into a program that doesn't read its
    /// input returns at once (it blocked the main thread, holding `terms`),
    /// and stopping the program ends the writer thread.
    #[cfg(unix)]
    #[test]
    fn a_large_paste_never_blocks_the_caller() {
        let pair = portable_pty::native_pty_system().openpty(super::pty_size(None, None)).unwrap();
        let mut cmd = portable_pty::CommandBuilder::new("/bin/sleep");
        cmd.arg("60");
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let (tx, thread) = super::term_writer(pair.master.take_writer().unwrap());
        let started = std::time::Instant::now();
        // far more than a pty's buffer holds: a direct write_all would block
        for _ in 0..64 {
            tx.send(vec![b'x'; 4096]).unwrap();
        }
        assert!(started.elapsed() < std::time::Duration::from_millis(200), "the sends waited for the pty");
        // the program goes: the blocked write fails, the thread ends
        child.kill().unwrap();
        let _ = child.wait();
        drop(tx);
        drop(pair.master);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !thread.is_finished() {
            assert!(std::time::Instant::now() < deadline, "the writer thread outlived its terminal");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    /// A real pty child: once reaped, stopping its handle signals nothing
    /// (the pid is free for the OS to reuse); while it runs, it is stopped.
    #[cfg(unix)]
    #[test]
    fn a_reaped_terminal_shell_is_not_signalled_again() {
        fn handle(args: &[&str]) -> super::TermHandle {
            let pair = portable_pty::native_pty_system().openpty(super::pty_size(None, None)).unwrap();
            let mut cmd = portable_pty::CommandBuilder::new("/bin/sh");
            cmd.args(args);
            let child = pair.slave.spawn_command(cmd).unwrap();
            drop(pair.slave);
            let writer = super::term_writer(pair.master.take_writer().unwrap()).0;
            super::TermHandle { writer, master: pair.master, child, provider: None }
        }
        let wait_for = |h: &mut super::TermHandle| {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            while h.child.try_wait().unwrap().is_none() {
                assert!(std::time::Instant::now() < deadline, "child did not exit");
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        };
        // exited and reaped (as term_start's "already alive?" check does)
        let mut done = handle(&["-c", "exit 0"]);
        wait_for(&mut done);
        assert_eq!(done.live_pid(), None);
        done.kill(); // no signal, no hang
        // still running: it has a pid, and kill ends it
        let mut alive = handle(&["-c", "sleep 30"]);
        let pid = alive.live_pid().expect("a running child has a pid");
        assert!(pid > 0);
        alive.stop();
        wait_for(&mut alive);
        assert_eq!(alive.live_pid(), None);
    }

    /// Deleting a session must reach the side run whose events `emit_event`
    /// keeps silent: the two sides of the key can't drift apart.
    #[test]
    fn delete_session_reaches_the_silent_side_run() {
        let keys = super::session_run_keys("s1");
        assert_eq!(keys[0], "s1");
        assert!(keys.iter().any(|k| k == "s1::second"));
        let silent: Vec<&String> = keys.iter().filter(|k| super::is_silent_key(k)).collect();
        assert_eq!(silent, ["s1::draft", "s1::side"]);
    }

    /// A handoff note in front of a Claude `/command` would keep Claude Code
    /// from running it: the command goes as typed, the note waits.
    #[test]
    fn a_silent_prefix_waits_behind_a_claude_command() {
        let note = "[Handoff] You are taking over this task from Codex.";
        let (cmd, ctx) = super::split_silent_prefix(Provider::Claude, &format!("{note}\n\n/review src"), Some("/review src")).unwrap();
        assert_eq!((cmd.as_str(), ctx.as_str()), ("/review src", note));
        // an ordinary message, another CLI, no prefix: unchanged
        assert!(super::split_silent_prefix(Provider::Claude, &format!("{note}\n\nfix it"), Some("fix it")).is_none());
        assert!(super::split_silent_prefix(Provider::Codex, &format!("{note}\n\n/review"), Some("/review")).is_none());
        assert!(super::split_silent_prefix(Provider::Claude, "/review", Some("/review")).is_none());
        assert!(super::split_silent_prefix(Provider::Claude, "/review", None).is_none());
        // the deferred note rides on the next ordinary turn, not on the command
        let mut s = super::new_session("p".into(), std::path::PathBuf::from("/w"));
        super::add_pending_note(&mut s, ctx);
        let (p, bare) = super::build_turn_prompt(Provider::Claude, cmd, "", &[], &s);
        assert!(bare && p == "/review src", "{p}");
        s.cli_session_id = Some("c1".into());
        let (p, bare) = super::build_turn_prompt(Provider::Claude, "go on".into(), "", &[], &s);
        assert!(!bare && p.starts_with(note) && p.ends_with("go on"), "{p}");
    }

    /// A fork's seed rides only on a turn without a CLI session; a bare
    /// `/command` first turn starts one, so the seed moves to the pending note.
    #[test]
    fn a_seed_outlives_a_first_claude_command() {
        let mut s = super::new_session("p".into(), std::path::PathBuf::from("/w"));
        s.seed_context = Some("SEED".into());
        s.pending_note = Some("UNDO".into());
        super::keep_seed_for_next_turn(&mut s);
        assert_eq!(s.seed_context, None);
        assert_eq!(s.pending_note.as_deref(), Some("SEED\n\nUNDO"));
        s.cli_session_id = Some("c1".into());
        let (p, _) = super::build_turn_prompt(Provider::Claude, "go on".into(), "", &[], &s);
        assert!(p.starts_with("SEED") && p.contains("UNDO") && p.ends_with("go on"), "{p}");
        // nothing waiting: nothing changes
        let mut e = super::new_session("p".into(), std::path::PathBuf::from("/w"));
        super::keep_seed_for_next_turn(&mut e);
        assert_eq!((e.seed_context, e.pending_note), (None, None));
    }

    #[test]
    fn a_second_undo_adds_to_the_pending_note_instead_of_replacing_it() {
        let mut s = super::new_session("p".into(), std::path::PathBuf::from("/w"));
        super::add_pending_note(&mut s, "first".into());
        super::add_pending_note(&mut s, "second".into());
        assert_eq!(s.pending_note.as_deref(), Some("first\nsecond"));
    }

    #[test]
    fn only_a_release_build_takes_updates_and_is_counted() {
        use super::is_official;
        assert!(is_official(1_700_000_000, None));
        // built from source: a contributor's or a fork's copy
        assert!(!is_official(0, None));
        assert!(!is_official(0, Some("0")));
        assert!(is_official(0, Some("1")));
    }

    /// a higher version is an update; a rebuild of the same version (release.sh
    /// rerun over its tag) is one when built later, the same build or a local one isn't
    #[test]
    fn same_version_updates_by_build_time() {
        use super::update_is_newer;
        let (v1, v2) = ((1, 0, 0), (1, 0, 1));
        assert!(update_is_newer(&v1, &v2, None, 0));
        assert!(!update_is_newer(&v2, &v1, Some(9_999_999_999), 100));
        assert!(update_is_newer(&v1, &v1, Some(200), 100));
        assert!(!update_is_newer(&v1, &v1, Some(100), 100));
        assert!(!update_is_newer(&v1, &v1, None, 100));
        // a local build never "updates" to the same version
        assert!(!update_is_newer(&v1, &v1, Some(200), 0));
    }

    /// the taskbar's percent: the download is 90 of it, unknown sizes show nothing
    #[test]
    fn taskbar_percent_tops_at_ninety() {
        use super::taskbar_percent;
        assert_eq!(taskbar_percent(0, Some(100)), Some(0));
        assert_eq!(taskbar_percent(50, Some(100)), Some(45));
        assert_eq!(taskbar_percent(100, Some(100)), Some(90));
        assert_eq!(taskbar_percent(200, Some(100)), Some(90));
        assert_eq!(taskbar_percent(5, None), None);
        assert_eq!(taskbar_percent(5, Some(0)), None);
    }

    /// `update-progress` goes out once per thousandth (a quarter MB unsized),
    /// not once per chunk: a 40 MB download is ~1000 events, not ~10 000
    #[test]
    fn progress_steps_are_thousandths() {
        use super::progress_step;
        assert_eq!(progress_step(0, Some(40_000_000)), 0);
        assert_eq!(progress_step(39_999, Some(40_000_000)), 0);
        assert_eq!(progress_step(40_000, Some(40_000_000)), 1);
        assert_eq!(progress_step(40_000_000, Some(40_000_000)), 1000);
        assert_eq!(progress_step(50_000_000, Some(40_000_000)), 1000);
        assert_eq!(progress_step(262_143, None), 0);
        assert_eq!(progress_step(262_144, None), 1);
        assert_eq!(progress_step(5, Some(0)), 0);
    }

    /// only a literal `required: true` in the feed hides "Remind me later"
    #[test]
    fn feed_required_is_strict() {
        use super::feed_required;
        use serde_json::json;
        assert!(feed_required(&json!({ "version": "0.0.38", "required": true })));
        assert!(!feed_required(&json!({ "version": "0.0.38" })));
        assert!(!feed_required(&json!({ "required": "true" })));
        assert!(!feed_required(&json!({ "required": false })));
    }

    /// requests repeated over several lines count once, `id: None` grows
    /// the request being streamed, turn totals only stand in for missing
    /// request lines, and streamed text is estimated until real numbers come
    #[test]
    fn token_tally() {
        let mut t = TokenTally::default();
        t.streamed(400);
        assert_eq!(t.live(), (0, 100, true));
        assert_eq!(t.real(), None);
        t.usage(Some("m1".into()), 100, 1, 90, false);
        t.usage(None, 0, 40, 0, false);
        t.usage(Some("m1".into()), 100, 40, 90, false);
        t.usage(Some("m2".into()), 150, 10, 120, false);
        assert_eq!(t.real(), Some((250, 50)));
        assert_eq!(t.cached(), 210);
        t.streamed(8);
        assert_eq!(t.live(), (250, 52, false));
        // a turn total never replaces the requests' own sum
        t.usage(None, 9_999, 9_999, 9_999, true);
        assert_eq!(t.real(), Some((250, 50)));
        let mut codex = TokenTally::default();
        codex.usage(None, 2000, 300, 1500, true);
        assert_eq!(codex.real(), Some((2000, 300)));
        assert_eq!(codex.cached(), 1500);
        assert_eq!(codex.estimate(), 0);
    }

    /// The main window hosts the in-app browser's child webview, and while it
    /// exists a webview-window lookup of "main" is None — every "show
    /// Renviel" path silently did nothing and a closed (hidden) window never
    /// came back. It is looked up as a plain window (`main_window`).
    #[test]
    fn main_window_is_never_looked_up_as_a_webview_window() {
        let lookup = concat!("get_webview_", "window(\"main\")");
        for (name, src) in [
            ("main.rs", include_str!("main.rs")),
            ("browser.rs", include_str!("browser.rs")),
            ("nav_guard.rs", include_str!("nav_guard.rs")),
        ] {
            assert!(!src.contains(lookup), "{name} looks the main window up as a webview window");
        }
    }

    #[test]
    fn undo_stays_in_the_folder_the_turn_ran_in() {
        let base = std::env::temp_dir().join(format!("renviel-undo-move-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (x, y) = (base.join("scaffold"), base.join("real-project"));
        std::fs::create_dir_all(&x).unwrap();
        std::fs::create_dir_all(&y).unwrap();
        // the session moved to another folder after the turn: refused
        let meta = TurnMeta {
            workdir: Some(x.clone()),
            pre: Some("a".into()),
            post: Some("b".into()),
            ..Default::default()
        };
        let err = undo_target(&y, &meta).unwrap_err();
        assert!(err.contains("ran in") && err.contains("scaffold"), "{err}");
        let done = TurnMeta { reverted: true, ..meta.clone() };
        assert_eq!(undo_target(&x, &done).unwrap_err(), "already undone");

        if checkpoint::available() {
            let pre = checkpoint::snapshot(&x).unwrap();
            std::fs::write(x.join("package.json"), "{}").unwrap();
            let post = checkpoint::snapshot(&x).unwrap();
            std::fs::write(y.join("package.json"), "{\"mine\":true}").unwrap();
            // a turn from before TurnMeta recorded its folder: the commits
            // aren't in the new folder's shadow repo → refused, y untouched
            let old = TurnMeta { pre: Some(pre.clone()), post: Some(post.clone()), ..Default::default() };
            assert!(undo_target(&y, &old).is_err());
            let (wd, p, files) = undo_target(&x, &old).unwrap();
            assert_eq!((wd.as_path(), p.as_str()), (x.as_path(), pre.as_str()));
            assert_eq!(files.len(), 1);
            let recorded = TurnMeta { workdir: Some(x.clone()), ..old };
            assert!(undo_target(&x, &recorded).is_ok());
            assert!(y.join("package.json").exists());
            for d in [&x, &y] {
                let _ = std::fs::remove_dir_all(checkpoint::shadow_dir(d));
            }
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_second_opinion_keeps_its_account_busy() {
        let mut running = std::collections::HashMap::new();
        // session s belongs to account A; B answers a second opinion on it
        running.insert("s::second".to_string(), RunEntry::start("B"));
        assert!(profile_busy(&running, "B"));
        assert!(!profile_busy(&running, "A"));
        running.insert("s".to_string(), RunEntry::start("A"));
        assert!(profile_busy(&running, "A"));
    }

    #[test]
    fn a_repeated_stop_escalates_and_keeps_the_pid() {
        let mut running = std::collections::HashMap::new();
        // claimed, CLI not spawned yet: cancelled, nothing to signal
        running.insert("s".to_string(), RunEntry::start("A"));
        assert!(request_stop(&mut running, "s").is_none());
        assert!(running["s"].cancelled);
        assert!(request_stop(&mut running, "gone").is_none());

        running.get_mut("s").unwrap().pid = Some(4242);
        let first = request_stop(&mut running, "s").unwrap();
        assert_eq!((first.key.as_str(), first.pid, first.hard), ("s", 4242, false));
        // the pid stays until run_attempt reaps the CLI — a second stop
        // (or quitting) can still reach it, and kills it outright
        assert_eq!(running["s"].pid, Some(4242));
        let second = request_stop(&mut running, "s").unwrap();
        assert_eq!((second.pid, second.hard), (4242, true));
    }

    #[test]
    fn a_busy_duplicate_sign_in_is_not_merged_away() {
        let dir = std::env::temp_dir();
        let mut a = test_profile(Provider::Pi, &dir);
        let mut b = test_profile(Provider::Pi, &dir);
        let mut c = test_profile(Provider::OpenCode, &dir);
        (a.id, b.id, c.id) = ("A".into(), "B".into(), "C".into());
        for p in [&mut a, &mut b, &mut c] {
            p.account_hint = Some("me@example.com".into());
        }
        let profiles = [a, b, c];
        assert_eq!(duplicate_profiles(&profiles, |_| false), vec!["B".to_string()]);
        // B answers a second opinion (no session refers to it)
        let mut running = std::collections::HashMap::new();
        running.insert("s::second".to_string(), RunEntry::start("B"));
        assert!(duplicate_profiles(&profiles, |id| profile_busy(&running, id)).is_empty());
    }

    /// A home folder with a quote, `$`, a backtick or spaces is one word in
    /// the macOS sign-in script: it runs, and prints the path unchanged.
    #[cfg(unix)]
    #[test]
    fn the_login_script_quotes_every_outside_value() {
        use super::{login_command_script, LoginScript};
        let dir = std::env::temp_dir().join(format!("renviel-login-q-{}", std::process::id()));
        let home = dir.join("O'Connor \"x\" $HOME `id` ; touch pwned");
        std::fs::create_dir_all(&home).unwrap();
        let script = login_command_script(&LoginScript {
            path: "/usr/bin:/bin".into(),
            envs: &["CODEX_HOME"],
            home: &home,
            profile_env: vec![("SOME_VAR", "a'b $c".into())],
            unset: &["GH_TOKEN"],
            hint: "Sign in, then close this window",
            bin: std::path::Path::new("/bin/echo"),
            login_args: "login --dir {home}",
        });
        let f = dir.join("t.command");
        std::fs::write(&f, &script).unwrap();
        let o = std::process::Command::new("/bin/bash").arg(&f).current_dir(&dir).output().unwrap();
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        let out = String::from_utf8_lossy(&o.stdout);
        let h = home.display().to_string();
        assert!(out.contains(&format!("env: {h}")), "{out}");
        assert!(out.contains(&format!("login --dir {h}")), "{out}");
        assert!(!dir.join("pwned").exists() && !home.join("pwned").exists());
        let env = std::process::Command::new("/bin/bash")
            .arg("-c")
            .arg(format!("{}\necho \"$CODEX_HOME|$SOME_VAR\"", script.lines().filter(|l| l.starts_with("export")).collect::<Vec<_>>().join("\n")))
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&env.stdout).trim(), format!("{h}|a'b $c"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// the macOS login script echoes the hint inside single quotes: an
    /// apostrophe in one would end the string and break the script
    #[test]
    fn no_login_hint_breaks_the_echo_in_the_login_script() {
        for p in Provider::all() {
            let hint = p.login_hint();
            assert!(!hint.contains('\'') && !hint.contains('\n'), "{p:?}: {hint}");
        }
    }

    /// OpenCode's auth.json decides whether an account bills per token
    #[test]
    fn opencode_coding_plan_keys_are_subscriptions_and_per_token_keys_are_not() {
        use super::auth_kind;
        use crate::model::opencode_plan_id;
        let dir = std::env::temp_dir().join(format!("renviel-oc-kind-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("opencode")).unwrap();
        let kind = |auth: &str| {
            std::fs::write(dir.join("opencode/auth.json"), auth).unwrap();
            auth_kind(&test_profile(Provider::OpenCode, &dir))
        };
        let key = r#"{"type":"api","key":"k"}"#;
        // a flat-rate plan is a subscription (no "bills per token" block), whatever the vendor
        assert_eq!(kind(&format!(r#"{{"zai-coding-plan":{key}}}"#)).as_deref(), Some("oauth"));
        assert_eq!(kind(&format!(r#"{{"xiaomi-token-plan-cn":{key}}}"#)).as_deref(), Some("oauth"));
        assert_eq!(kind(&format!(r#"{{"opencode-go":{key}}}"#)).as_deref(), Some("oauth"));
        // the pay-per-token APIs of the same vendors still bill per token
        for id in ["deepseek", "zai", "zhipuai", "xiaomi", "opencode", "anthropic"] {
            assert_eq!(kind(&format!(r#"{{"{id}":{key}}}"#)).as_deref(), Some("apikey"), "{id}");
        }
        // a plan next to a pay-per-token key stays guarded; a real sign-in still wins, as before
        assert_eq!(kind(&format!(r#"{{"zai-coding-plan":{key},"deepseek":{key}}}"#)).as_deref(), Some("apikey"));
        assert_eq!(kind(&format!(r#"{{"openai":{{"type":"oauth"}},"deepseek":{key}}}"#)).as_deref(), Some("oauth"));
        assert_eq!(kind("{}"), None);
        assert_eq!(kind("not json"), None);
        // the ids OpenCode's catalog names plans by, and the ones it doesn't
        for id in ["zai-coding-plan", "zhipuai-coding-plan", "xiaomi-token-plan-ams", "xiaomi-token-plan-sgp", "alibaba-coding-plan-cn",
                   "alibaba-token-plan", "kimi-code-plan-global", "stepfun-ai-step-plan", "minimax-cn-coding-plan", "opencode-go"] {
            assert!(opencode_plan_id(id), "{id}");
        }
        for id in ["deepseek", "zai", "xiaomi", "opencode", "tencent-tokenhub", "tokengo", "openrouter", "moonshotai", "plan"] {
            assert!(!opencode_plan_id(id), "{id}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Who may be continued by a timer: the table of providers.test.ts, from the
    /// account's own auth files for OpenCode.
    #[test]
    fn accounts_a_person_must_drive_are_never_continued_by_themselves() {
        use super::interactive_only;
        let dir = std::env::temp_dir().join(format!("renviel-interactive-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("opencode")).unwrap();
        for p in [Provider::Codex, Provider::Claude, Provider::Copilot, Provider::Grok, Provider::Pi, Provider::Antigravity] {
            assert!(!interactive_only(&test_profile(p, &dir)), "{p:?}");
        }
        // OpenCode: the plans its auth.json holds decide
        let oc = |ids: &[&str]| {
            let body: Vec<String> = ids.iter().map(|i| format!(r#""{i}":{{"type":"api","key":"k"}}"#)).collect();
            std::fs::write(dir.join("opencode/auth.json"), format!("{{{}}}", body.join(","))).unwrap();
            interactive_only(&test_profile(Provider::OpenCode, &dir))
        };
        assert!(oc(&["zai-coding-plan"]));
        assert!(oc(&["xiaomi-token-plan-cn"]));
        assert!(oc(&["deepseek", "zai-coding-plan"]), "a plan next to a pay-per-token key still needs a person");
        // OpenCode's own subscription is not one (its vendor allows headless use), nor are pay-per-token keys
        assert!(!oc(&["opencode-go"]));
        assert!(!oc(&["openai", "opencode-go"]));
        assert!(!oc(&["deepseek", "zai", "xiaomi"]));
        assert!(!oc(&[]));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// "Continue automatically" is armed only on a session that ended at a usage
    /// limit, for a time that is plausible.
    #[test]
    fn an_automatic_continue_is_armed_only_after_a_usage_limit_at_a_plausible_time() {
        use super::{resume_check, RESUME_MAX_AHEAD_MS};
        let m = |role: &str, kind: &str| ChatMsg::new(role, kind, "x");
        let limited = vec![m("user", "text"), m("tool", "Bash"), m("system", "usagelimit")];
        let now = 1_790_000_000_000i64;
        assert_eq!(resume_check(&limited, now + 3_600_000, now), Ok(()));
        // a second opinion's card after the marker doesn't hide it
        let mut with_second = limited.clone();
        with_second.push(m("agent", "second"));
        assert!(resume_check(&with_second, now + 1000, now).is_ok());
        // a session that moved on, or never hit a limit, or an empty one
        let mut moved = limited.clone();
        moved.push(m("user", "text"));
        assert!(resume_check(&moved, now + 1000, now).is_err());
        assert!(resume_check(&[m("user", "text"), m("agent", "text")], now + 1000, now).is_err());
        assert!(resume_check(&[], now + 1000, now).is_err());
        // an error that isn't a usage limit is no reason to wait
        assert!(resume_check(&[m("user", "text"), m("system", "error")], now + 1000, now).is_err());
        // too far ahead, or long past (a minute late is fine)
        assert!(resume_check(&limited, now + RESUME_MAX_AHEAD_MS, now).is_ok());
        assert!(resume_check(&limited, now + RESUME_MAX_AHEAD_MS + 1, now).is_err());
        assert!(resume_check(&limited, now - 60_000, now).is_ok());
        assert!(resume_check(&limited, now - 13 * 3_600_000, now).is_err());
    }

    #[test]
    fn resume_at_is_optional_in_stored_sessions() {
        use crate::model::Session;
        let s = super::new_session("p".into(), std::path::PathBuf::from("/tmp"));
        assert_eq!(s.resume_at, None);
        let mut v = serde_json::to_value(&s).unwrap();
        // not written while unset, and an older file without the key loads
        assert!(v.get("resume_at").is_none());
        assert_eq!(serde_json::from_value::<Session>(v.clone()).unwrap().resume_at, None);
        v["resume_at"] = serde_json::json!(1_790_000_000_000i64);
        let armed: Session = serde_json::from_value(v).unwrap();
        assert_eq!(armed.resume_at, Some(1_790_000_000_000));
        assert_eq!(serde_json::to_value(&armed).unwrap()["resume_at"], 1_790_000_000_000i64);
    }

    #[test]
    fn only_homes_under_the_profiles_dir_are_wiped() {
        let root = std::path::Path::new("/Users/me/.renviel/profiles");
        assert!(owned_profile_home(&root.join("abc"), root));
        assert!(!owned_profile_home(root, root));
        assert!(!owned_profile_home(&root.join("../../Documents"), root));
        assert!(!owned_profile_home(std::path::Path::new("/Users/me/.codex"), root));
    }

    #[test]
    fn the_stderr_tail_stays_bounded() {
        let mut buf = String::new();
        for i in 0..2000 {
            push_stderr_line(&mut buf, &format!("ğüş line {i}"));
            assert!(buf.len() <= 8100);
        }
        assert!(buf.ends_with("ğüş line 1999\n"));
    }

    /// The Changes panel's diff spans the first to the last turn that
    /// changed the file; undone turns and another folder's turns don't count.
    #[test]
    fn session_diff_spans_the_turns_that_changed_a_file() {
        use crate::{session_span, Session};
        let turn = |pre: &str, post: &str, files: &[&str], extra: serde_json::Value| {
            let mut t = serde_json::json!({
                "duration_ms": 1, "steps": 0, "pre": pre, "post": post,
                "files": files.iter().map(|f| serde_json::json!({"path": f, "status": "M", "added": 1, "removed": 0})).collect::<Vec<_>>()
            });
            t.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            serde_json::json!({"role": "agent", "kind": "text", "text": "ok", "ts": 0, "turn": t})
        };
        let sess: Session = serde_json::from_value(serde_json::json!({
            "id": "s", "title": "t", "workdir": "/w", "profile_id": "p", "cli_session_id": null,
            "handoffs": [], "created_at": 0, "updated_at": 0,
            "messages": [
                turn("a0", "a1", &["src/x.ts"], serde_json::json!({})),
                turn("b0", "b1", &["src/y.ts"], serde_json::json!({})),
                turn("c0", "c1", &["src/x.ts"], serde_json::json!({})),
                turn("d0", "d1", &["src/x.ts"], serde_json::json!({"reverted": true})),
                turn("e0", "e1", &["src/x.ts"], serde_json::json!({"workdir": "/elsewhere"})),
            ]
        }))
        .unwrap();
        assert_eq!(session_span(&sess, "src/x.ts"), Some(("a0".into(), "c1".into())));
        assert_eq!(session_span(&sess, "src/y.ts"), Some(("b0".into(), "b1".into())));
        assert_eq!(session_span(&sess, "src/none.ts"), None);
    }

    #[test]
    fn terminal_output_keeps_split_characters_whole() {
        use crate::take_utf8;
        let mut pending = "ğü".as_bytes().to_vec();
        let tail = pending.split_off(3); // "ğ" + the first byte of "ü"
        assert_eq!(take_utf8(&mut pending).as_deref(), Some("ğ"));
        assert_eq!(pending.len(), 1);
        assert_eq!(take_utf8(&mut pending), None);
        pending.extend_from_slice(&tail);
        assert_eq!(take_utf8(&mut pending).as_deref(), Some("ü"));
        assert!(pending.is_empty());
    }

    /// A PATH an install changed after launch (engine::child_path) reaches the
    /// side-panel shell and every quiet child.
    #[test]
    fn an_install_s_path_reaches_terminals_and_quiet_children() {
        use crate::{quiet_cmd, term_command};
        let dir = std::env::temp_dir();
        let before = term_command(dir.to_str().unwrap());
        // Windows: portable-pty reads the PATH of the registry, the newest one
        if cfg!(not(target_os = "windows")) {
            assert_eq!(before.get_env("PATH"), std::env::var_os("PATH").as_deref());
        }
        let first = std::path::PathBuf::from("/renviel/node/bin");
        let rest = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect::<Vec<_>>();
        let new = std::env::join_paths(std::iter::once(first).chain(rest)).unwrap();
        crate::engine::set_child_path(new.clone());
        assert_eq!(term_command(dir.to_str().unwrap()).get_env("PATH"), Some(new.as_os_str()));
        let q = quiet_cmd("tool");
        let path = q.get_envs().find(|(k, _)| k.eq_ignore_ascii_case("PATH")).and_then(|(_, v)| v);
        assert_eq!(path, Some(new.as_os_str()));
    }

    /// The side-panel shell runs on a real terminal: `tty` answers, TERM
    /// asks for colours, typed input comes back — the old pipe shell failed
    /// all three, so vim / top / prompts didn't work.
    #[cfg(not(target_os = "windows"))]
    #[test]
    fn the_side_panel_shell_has_a_real_terminal() {
        use crate::{pty_size, term_command};
        use std::io::{Read, Write};
        let dir = std::env::temp_dir();
        let pair = portable_pty::native_pty_system().openpty(pty_size(Some(100), Some(30))).unwrap();
        let mut cmd = term_command(dir.to_str().unwrap());
        // the user's own login shell prints prompts / banners; sh keeps the
        // check about the terminal, not their dotfiles
        cmd.get_argv_mut().clear();
        cmd.get_argv_mut().push("/bin/sh".into());
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut all = Vec::new();
            let _ = reader.read_to_end(&mut all);
            let _ = tx.send(String::from_utf8_lossy(&all).into_owned());
        });
        writer
            .write_all(b"tty >/dev/null && echo IS-A-TTY; echo \"T=$TERM\"; stty size; exit\n")
            .unwrap();
        let out = rx.recv_timeout(std::time::Duration::from_secs(10)).expect("shell never exited");
        let _ = child.wait();
        assert!(out.contains("IS-A-TTY"), "{out}");
        assert!(out.contains("T=xterm-256color"), "{out}");
        assert!(out.contains("30 100"), "{out}");
    }

    /// a process group whose members ignore SIGTERM, like a CLI hanging in
    /// its handler
    #[cfg(not(target_os = "windows"))]
    fn term_ignoring_group() -> std::process::Child {
        use std::os::unix::process::CommandExt;
        std::process::Command::new("/bin/sh")
            .args(["-c", "trap '' TERM; exec sleep 30"])
            .process_group(0)
            .spawn()
            .unwrap()
    }

    #[cfg(not(target_os = "windows"))]
    fn exits_within(child: &mut std::process::Child, secs: u64) -> bool {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(secs);
        while std::time::Instant::now() < deadline {
            if child.try_wait().unwrap().is_some() {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        false
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn a_stop_that_is_ignored_ends_in_a_kill() {
        use super::{cancel_run, signal_group, RunningMap};
        let mut child = term_ignoring_group();
        let pid = child.id();
        // let the shell install its trap and exec
        std::thread::sleep(std::time::Duration::from_millis(300));
        let running: RunningMap = Default::default();
        let mut entry = RunEntry::start("A");
        entry.pid = Some(pid);
        running.lock().unwrap().insert("s".into(), entry);
        cancel_run(&running, "s");
        assert!(!exits_within(&mut child, 1), "SIGTERM is ignored");
        assert!(signal_group(pid, "-0"));
        // nothing reaped it (no run_attempt here): the follow-up kills it
        assert!(exits_within(&mut child, 10), "still running after the grace");
        use std::os::unix::process::ExitStatusExt;
        assert_eq!(child.wait().unwrap().signal(), Some(9));
        running.lock().unwrap().get_mut("s").unwrap().pid = None;
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn a_second_stop_kills_at_once() {
        use super::{cancel_run, RunningMap};
        let mut child = term_ignoring_group();
        std::thread::sleep(std::time::Duration::from_millis(300));
        let running: RunningMap = Default::default();
        let mut entry = RunEntry::start("A");
        entry.pid = Some(child.id());
        running.lock().unwrap().insert("s".into(), entry);
        cancel_run(&running, "s");
        assert!(!exits_within(&mut child, 1));
        cancel_run(&running, "s");
        assert!(exits_within(&mut child, 2));
        // what run_attempt does once it reaped the CLI — the first stop's
        // follow-up then finds nothing to kill
        running.lock().unwrap().get_mut("s").unwrap().pid = None;
    }

    #[test]
    fn a_restarted_window_is_told_what_runs_and_what_waits() {
        use super::{resync_payload, RunEntry};
        use std::collections::HashMap;
        let mut running: HashMap<String, RunEntry> = HashMap::new();
        for (key, started) in [("late", 9), ("early", 3), ("early::second", 1)] {
            let mut e = RunEntry::start("A");
            e.started = started;
            running.insert(key.into(), e);
        }
        let cards = |sid: &str| {
            if sid == "late" {
                vec![StreamEvent::Approval { id: "4".into(), kind: "command".into(), title: "ls".into(), body: None, cwd: None, reason: None }]
            } else {
                Vec::new()
            }
        };
        let p = resync_payload(&running, cards);
        // oldest turn first; a second opinion isn't a turn of the session
        let turns = p["turns"].as_array().unwrap();
        assert_eq!(turns.len(), 2);
        assert_eq!(turns[0]["session_id"], "early");
        assert_eq!(turns[0]["approvals"].as_array().unwrap().len(), 0);
        assert_eq!(turns[1]["session_id"], "late");
        // the card goes out as the live event did: type "approval", the same fields
        assert_eq!(turns[1]["approvals"][0]["type"], "approval");
        assert_eq!(turns[1]["approvals"][0]["id"], "4");
        assert_eq!(turns[1]["approvals"][0]["title"], "ls");
        // nothing running: an empty list, not a missing one
        assert_eq!(resync_payload(&HashMap::new(), |_| Vec::new())["turns"].as_array().unwrap().len(), 0);
        // an undo holding a session isn't a turn: no `done` would clear it
        running.insert("undoing".into(), RunEntry { quiet: true, ..RunEntry::start("A") });
        assert_eq!(resync_payload(&running, |_| Vec::new())["turns"].as_array().unwrap().len(), 2);
        assert!(!crate::session_window::snapshot_of(&running, "undoing", |_| Vec::new()).running);
        assert!(crate::session_window::snapshot_of(&running, "late", |_| Vec::new()).running);
    }

    #[test]
    fn message_search_folds_turkish_case() {
        let q = |s: &str| fold_text(s);
        // İ/I/ı/i are one letter for search, in both directions
        assert!(match_snippet("Merhaba İstanbul", &q("istanbul")).is_some());
        assert!(match_snippet("merhaba istanbul", &q("İSTANBUL")).is_some());
        assert!(match_snippet("IŞIK yandı", &q("ışık")).is_some());
        assert!(match_snippet("Işık yandı", &q("IŞIK")).is_some());
        assert!(match_snippet("İçin", &q("için")).is_some());
        assert!(match_snippet("hello", &q("world")).is_none());
        // one char in → one char out, so the snippet window doesn't drift
        let text = format!("{}{}", "İ".repeat(60), "target end");
        assert_eq!(fold_text(&text).chars().count(), text.chars().count());
        let snip = match_snippet(&text, &q("target")).unwrap();
        assert!(snip.starts_with('…'));
        assert!(snip.ends_with("target end"), "{snip}");
        assert_eq!(snip.chars().filter(|c| *c == 'İ').count(), 40);
    }

    /// A CLI's notices (compaction, a model change, a refused approval) are
    /// quiet rows among the turn's steps: each text once, a turn's flood capped.
    #[test]
    fn cli_notices_become_quiet_rows_once() {
        let mut rows: Vec<ChatMsg> = vec![ChatMsg::new("tool", "command", "ls")];
        assert!(super::push_info_row(&mut rows, "  Codex compacted the conversation.  ", Some(r#"{"code":"compact"}"#)));
        assert!(!super::push_info_row(&mut rows, "Codex compacted the conversation.", None), "the same text twice");
        assert!(!super::push_info_row(&mut rows, "   ", None), "nothing to say");
        assert_eq!((rows[1].role.as_str(), rows[1].kind.as_str(), rows[1].text.as_str()), ("system", "info", "Codex compacted the conversation."));
        // a line Renviel words itself keeps its code: the chat says it in its language
        assert_eq!(rows[1].detail.as_deref(), Some(r#"{"code":"compact"}"#));
        for i in 0..100 {
            super::push_info_row(&mut rows, &format!("notice {i}"), None);
        }
        assert_eq!(rows.iter().filter(|m| m.role == "system" && m.kind == "info").count(), super::INFO_ROWS_MAX);
        // drawn as a line of the conversation like any system row, so search finds it
        assert!(searchable(&rows[1]));
    }

    /// The turn's summary rides on its reply or error, never on a notice or the
    /// folder-trust note; a turn of tools and notices gets a bare `system/turn`.
    #[test]
    fn a_notice_never_carries_the_turn_summary() {
        let row = |role: &str, kind: &str| ChatMsg::new(role, kind, "x");
        let msgs = vec![
            row("user", "text"),
            row("tool", "command"),
            row("system", "info"),
            row("agent", "text"),
            row("system", "info"),
            row("system", "foldertrust"),
        ];
        assert_eq!(super::turn_holder(&msgs, 1), Some(3), "the reply, not the notice after it");
        let only_notices = vec![row("user", "text"), row("tool", "command"), row("system", "info")];
        assert_eq!(super::turn_holder(&only_notices, 1), None, "a bare turn row carries it");
        let failed = vec![row("user", "text"), row("system", "info"), row("system", "error")];
        assert_eq!(super::turn_holder(&failed, 1), Some(2));
    }

    #[test]
    fn message_search_skips_rows_find_cannot_show() {
        let m = |role: &str, kind: &str| ChatMsg::new(role, kind, "x");
        assert!(searchable(&m("user", "text")));
        assert!(searchable(&m("agent", "second")));
        assert!(searchable(&m("system", "error")));
        assert!(searchable(&m("system", "usagelimit")));
        for (role, kind) in [
            ("reasoning", "reasoning"),
            ("plan", "plan"),
            ("tool", "command"),
            ("system", "handoff"),
            ("system", "switch"),
            ("system", "turn"),
        ] {
            assert!(!searchable(&m(role, kind)), "{role}/{kind}");
        }
    }

    #[test]
    fn rank_prefers_basename_matches() {
        let all: Vec<String> = ["src/components/Chat.tsx", "docs/chat-notes.md", "src/app/checkout.ts", "README.md"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let r = rank_files(&all, "chat", 10);
        assert_eq!(r[0], "src/components/Chat.tsx");
        assert!(r.contains(&"docs/chat-notes.md".to_string()));
        assert!(!r.contains(&"README.md".to_string()));
        // subsequence
        assert_eq!(rank_files(&all, "chkt", 10), vec!["src/app/checkout.ts".to_string()]);
    }

    #[test]
    fn mentions_resolve_inside_workdir_only() {
        let dir = std::env::temp_dir().join(format!("renviel-mention-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/a.ts"), "x").unwrap();
        let found = mentioned_files("look at @src/a.ts, and @../etc/passwd and @missing.ts", &dir);
        assert_eq!(found.len(), 1);
        assert!(found[0].ends_with("src/a.ts"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_mention_is_checked_as_text_before_any_filesystem_call() {
        use super::plain_relative_mention as plain;
        for ok in ["src/a.ts", "a.ts", "./a.ts", "docs/Design Doc.md", "özet.md", "a..b/c.txt", ".github/workflows/ci.yml"] {
            assert!(plain(ok), "{ok}");
        }
        for bad in [
            "", "/etc/passwd", "\\\\host\\share\\x.png", "//host/share/x", "\\\\?\\UNC\\host\\share\\x", "\\\\.\\pipe\\x",
            "\\x", "C:\\x", "C:x", "d:/x", "../a", "src/../../a", "src\\..\\a", "..", "https://x/y", "a\0b",
        ] {
            assert!(!plain(bad), "{bad:?}");
        }
        // none of them reaches a canonicalize: a folder named like the token's
        // first part must not even be consulted (nothing to find either way)
        let dir = std::env::temp_dir().join(format!("renviel-mention-lex-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/a.ts"), "x").unwrap();
        let found = mentioned_files("@/etc/hosts @\\\\h\\s\\x @//h/s/x @\\\\?\\UNC\\h\\s\\x @C:\\Windows\\win.ini @src/../src/a.ts @src/a.ts", &dir);
        assert_eq!(found.len(), 1);
        assert!(found[0].ends_with("src/a.ts"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mentions_read_quoted_names_with_spaces() {
        use super::mention_tokens;
        assert_eq!(
            mention_tokens("see @src/a.ts, @\"docs/Design Doc.md\" and (@x) me@mail.test\n@b.rs"),
            ["src/a.ts", "docs/Design Doc.md", "b.rs"]
        );
        // an unclosed quote on its line is not a quoted mention
        assert_eq!(mention_tokens("@\"a b\nc\""), ["\"a"]);
        assert_eq!(mention_tokens("@özet.md!"), ["özet.md"]);

        let dir = std::env::temp_dir().join(format!("renviel-mention-q-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("docs")).unwrap();
        std::fs::write(dir.join("docs/Design Doc.md"), "x").unwrap();
        let found = mentioned_files("summarize @\"docs/Design Doc.md\"", &dir);
        assert_eq!(found.len(), 1);
        assert!(found[0].ends_with("docs/Design Doc.md"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn verbatim_windows_paths_get_their_plain_spelling() {
        use super::strip_verbatim;
        assert_eq!(strip_verbatim(r"\\?\C:\proj\src\a.ts").as_deref(), Some(r"C:\proj\src\a.ts"));
        assert_eq!(strip_verbatim(r"\\?\UNC\srv\share\a.ts").as_deref(), Some(r"\\srv\share\a.ts"));
        assert_eq!(strip_verbatim(r"\\?\Volume{1234}\a.ts"), None);
        assert_eq!(strip_verbatim(r"C:\proj\a.ts"), None);
        assert_eq!(strip_verbatim("/Users/me/a.ts"), None);
    }

    /// A CLI that exits while something it started
    /// keeps its stdout open. Reading to EOF waited for that job (here 30 s);
    /// `next_or_gone` gives the line it printed, then says Gone shortly after
    /// the exit.
    #[cfg(unix)]
    #[test]
    fn a_cli_whose_output_outlives_it_ends_the_read() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let mut c = tokio::process::Command::new("/bin/sh");
            c.args(["-c", "sleep 30 & echo '{\"type\":\"result\"}'"]).stdout(std::process::Stdio::piped()).process_group(0);
            let mut child = c.spawn().unwrap();
            let pid = child.id().unwrap();
            let mut lines = crate::lossy_lines::AsyncLines::new(tokio::io::BufReader::new(child.stdout.take().unwrap()));
            // the hazard: after the line, a plain read doesn't end
            assert_eq!(lines.next_line().await.unwrap().as_deref(), Some("{\"type\":\"result\"}"));
            assert!(tokio::time::timeout(std::time::Duration::from_millis(800), lines.next_line()).await.is_err(), "control: the read waits for the job");
            let started = std::time::Instant::now();
            let mut exited = None;
            let gone = loop {
                match super::next_or_gone(&mut lines, &mut child, &mut exited, std::time::Duration::from_millis(100), std::time::Duration::from_millis(300)).await {
                    super::NextLine::Line(r) => panic!("no more lines: {r:?}"),
                    super::NextLine::Quiet => assert!(started.elapsed() < std::time::Duration::from_secs(5), "never gone"),
                    super::NextLine::Gone => break true,
                }
            };
            assert!(gone && exited.is_some());
            super::kill_tree_hard(pid);
        });
    }

    /// Both delete paths forget a session through one
    /// function, and it reaches every per-session memory
    #[test]
    fn every_delete_forgets_a_session_everywhere() {
        // the first match of each name is the real function (the test's own
        // strings come later in the file)
        let code = include_str!("main.rs");
        let f = &code[code.find("fn forget_session_everywhere(").unwrap()..];
        let f = &f[..f.find("\n}\n").unwrap()];
        for m in ["session_messages::", "task_proposals::", "agent_servers::", "claude_approvals::", "computer_use::", "image_gen::", "devices::", "visuals::", "agent_browser::", "check::"] {
            assert!(f.contains(m), "{m} missing");
        }
        let del = &code[code.find("fn delete_session(").unwrap()..];
        assert!(del[..del.find("\n}\n").unwrap()].contains("forget_session_everywhere(&id)"));
        let all = &code[code.find("fn clear_all_sessions(").unwrap()..];
        assert!(all[..all.find("\n}\n").unwrap()].contains("forget_session_everywhere(&gone.id)"));
    }

    /// A commit holds the session the way an undo
    /// does, so a message sent meanwhile is refused instead of racing it
    #[test]
    fn a_commit_holds_its_session() {
        let code = include_str!("main.rs");
        let f = &code[code.find("fn git_commit(").unwrap()..];
        let f = &f[..f.find("\n}\n").unwrap()];
        let claim = f.find("claim_session(&state, &session_id)?").expect("git_commit claims the session");
        assert!(claim < f.find("commit_all(").unwrap());
        let staged = include_str!("git_stage.rs");
        let g = &staged[staged.find("fn git_commit_staged(").unwrap()..];
        assert!(g[..g.find("\n}\n").unwrap()].contains("claim_session(&state, &session_id)?"));
    }

    /// Commit, Push and the pull request act on the branch the window showed,
    /// checked before the call that asks consent or writes
    #[test]
    fn commit_push_and_pull_request_check_the_branch_first() {
        let main = include_str!("main.rs");
        let staged = include_str!("git_stage.rs");
        for (code, name, check, write) in [
            (main, "git_commit", "gitops::on_branch(&t.dir, branch.as_deref())?", "commit_all("),
            (staged, "git_commit_staged", "gitops::on_branch(&t.dir, branch.as_deref())?", "commit_staged(&t.dir"),
            (main, "git_push", "gitops::push_shown(&t.dir, allow.as_deref(), branch.as_deref())?", "gitops::info("),
            (main, "git_pr", "gitops::same_branch(info.branch.as_deref(), branch.as_deref())?", "gitops::push_shown(&wd, allow.as_deref(), Some(&branch))?"),
        ] {
            let f = &code[code.find(&format!("fn {name}(")).unwrap()..];
            let f = &f[..f.find("\n}\n").unwrap()];
            assert!(f.contains("branch: Option<String>"), "{name} takes no branch");
            let at = f.find(check).unwrap_or_else(|| panic!("{name} doesn't check the branch"));
            assert!(at < f.find(write).unwrap(), "{name} checks too late");
        }
    }

    /// A branch folder goes only once the session's stopped runs are gone
    #[test]
    fn a_branch_folder_waits_for_the_runs_to_end() {
        let running: super::RunningMap = Default::default();
        running.lock().unwrap().insert("s".into(), super::RunEntry::start("p"));
        let r = running.clone();
        let t = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            r.lock().unwrap().remove("s");
        });
        let started = std::time::Instant::now();
        super::wait_runs_gone(&running, &["s".to_string(), "s::second".to_string()], std::time::Duration::from_secs(5));
        let waited = started.elapsed();
        assert!(waited >= std::time::Duration::from_millis(250) && waited < std::time::Duration::from_secs(2), "{waited:?}");
        t.join().unwrap();
        // nothing running: at once; a stuck run: the cap
        let started = std::time::Instant::now();
        super::wait_runs_gone(&running, &["s".to_string()], std::time::Duration::from_secs(5));
        assert!(started.elapsed() < std::time::Duration::from_millis(100));
        running.lock().unwrap().insert("x".into(), super::RunEntry::start("p"));
        let started = std::time::Instant::now();
        super::wait_runs_gone(&running, &["x".to_string()], std::time::Duration::from_millis(300));
        assert!(started.elapsed() >= std::time::Duration::from_millis(300));
    }

    /// The list carries no transcript, and sums up what it shows from one
    #[test]
    fn the_session_list_is_a_summary() {
        let mut s = super::new_session("p".into(), "/w".into());
        let row = |role: &str, kind: &str, ts: i64, provider: Option<&str>, id: Option<&str>| {
            serde_json::from_value::<super::ChatMsg>(serde_json::json!({"role": role, "kind": kind, "text": "x", "ts": ts, "provider": provider, "provider_id": id})).unwrap()
        };
        *s.messages = vec![
            row("user", "text", 10, None, None),
            row("tool", "Bash", 11, Some("codex"), None),
            row("agent", "text", 12, Some("codex"), None),
            row("system", "switch", 13, None, None),
            row("agent", "text", 30, None, Some("gemini")),
            row("agent", "thinking", 20, Some("claude"), None),
            row("user", "text", 25, None, None),
        ];
        let v = super::summary(&mut s);
        assert_eq!(s.messages.len(), 7, "the transcript is put back");
        assert!(v.get("messages").is_none());
        assert_eq!(v["id"], serde_json::json!(s.id));
        assert_eq!(v["last_ts"], 30);
        assert_eq!(v["providers"], serde_json::json!(["codex", "gemini", "claude"]));
        assert_eq!((v["message_count"].as_u64(), v["user_rows"].as_u64(), v["agent_text_rows"].as_u64(), v["tool_rows"].as_u64()), (Some(7), Some(2), Some(2), Some(1)));
        let empty = super::summary(&mut super::new_session("p".into(), "/w".into()));
        assert_eq!((empty["last_ts"].as_i64(), empty["providers"].as_array().map(Vec::len)), (Some(0), Some(0)));
        assert_eq!(empty["last_reply"], "");
    }

    /// The macOS menu bar's template image is 44×44 RGBA (owner, 2026-11-27)
    #[test]
    fn the_menu_bar_template_is_44_square_rgba() {
        let b = include_bytes!("../icons/tray-template.rgba");
        assert_eq!(b.len(), 44 * 44 * 4);
        // black, the mark in its alpha only (a template image)
        assert!(b.chunks(4).all(|p| p[0] == 0 && p[1] == 0 && p[2] == 0));
        assert!(b.chunks(4).filter(|p| p[3] > 128).count() > 300);
    }

    /// The list's second line is the start of the last reply (owner, 2026-11-27)
    #[test]
    fn the_session_list_shows_the_last_reply() {
        use super::reply_head;
        assert_eq!(reply_head("\n\n## **Done.** The `auth` fix\nmore"), "Done. The auth fix");
        assert_eq!(reply_head("```rust\nfn x() {}\n```\n- 1. step one"), "step one");
        assert_eq!(reply_head("12. Twelfth   item\n"), "Twelfth item");
        assert_eq!(reply_head("> quoted"), "quoted");
        assert_eq!(reply_head("   \n```\nonly code\n```"), "");
        assert_eq!(reply_head(&"ş".repeat(300)).chars().count(), 160);
        let mut s = super::new_session("p".into(), "/w".into());
        let row = |role: &str, kind: &str, text: &str| {
            serde_json::from_value::<super::ChatMsg>(serde_json::json!({"role": role, "kind": kind, "text": text, "ts": 1})).unwrap()
        };
        *s.messages = vec![row("user", "text", "Fix the login loop")];
        assert_eq!(super::summary(&mut s)["last_reply"], "Fix the login loop", "no reply yet: the request");
        s.messages.push(row("agent", "text", "The problem is in refreshSession.\nDetails"));
        s.messages.push(row("tool", "Bash", "npm test"));
        s.messages.push(row("agent", "thinking", "hmm"));
        assert_eq!(super::summary(&mut s)["last_reply"], "The problem is in refreshSession.");
    }

    /// A code block becomes a visual only for a session that exists
    #[test]
    fn a_code_block_is_shown_as_a_visual() {
        let src = include_str!("main.rs");
        let f = &src[src.find(concat!("fn visual_", "from_block(")).unwrap()..];
        let f = &f[..f.find("\n}\n").unwrap()];
        assert!(f.contains("sessions.contains_key(&session_id)") && f.contains("visuals::put(&session_id"), "{f}");
        assert!(src.contains(concat!("            visual_", "from_block,")));
    }

    /// The ASCII path finds what folding finds, at the same char index
    #[test]
    fn find_folded_agrees_with_folding() {
        let cases = [
            ("Move BILLING to v2", "billing"),
            ("Move BILLING to v2", "v3"),
            ("", "a"),
            ("ab", "abc"),
            ("IŞIK yandı", "işik"),
            ("İstanbul'da", "istanbul"),
            ("plain ascii", "ı"),
            ("Kelvin \u{212A}", "k"),
            ("aaab", "aab"),
        ];
        for (text, query) in cases {
            let q = super::fold_text(query);
            let slow = super::fold_text(text).find(&q).map(|b| super::fold_text(text)[..b].chars().count());
            assert_eq!(super::find_folded(text, &q), slow, "{text:?} / {query:?}");
        }
        assert_eq!(super::find_folded("x", ""), Some(0));
    }

    /// The palette search holds the store for one session at a time
    #[test]
    fn the_palette_search_reads_one_session_at_a_time() {
        let src = include_str!("main.rs");
        let f = &src[src.find("fn search_store(").unwrap()..];
        let f = &f[..f.find("\n}\n").unwrap()];
        // per session: a copy for one at rest (read outside the lock), the
        // lock for one in memory, let go at the end of each pass
        assert!(f.contains("for id in order {\n") && f.contains("let Some(s) = at_rest_copy(store, &id) else { continue };") && f.contains("st = store.lock()"), "{f}");
        assert!(src.contains("#[tauri::command(async)]\nfn search_messages("));
        let store: super::SharedStore = Default::default();
        {
            let mut st = store.lock().unwrap();
            for (id, at, text) in [("old", 1, "the needle"), ("new", 2, "a NEEDLE here")] {
                let mut s = super::new_session("p".into(), "/w".into());
                s.id = id.into();
                s.updated_at = at;
                s.messages.push(serde_json::from_value(serde_json::json!({"role": "user", "kind": "text", "text": text, "ts": 0})).unwrap());
                st.sessions.insert(id.into(), s);
            }
        }
        let hits = super::search_store(&store, "Needle");
        assert_eq!(hits.iter().map(|h| h.session_id.as_str()).collect::<Vec<_>>(), ["new", "old"]);
        assert!(hits[0].snippet.contains("NEEDLE"));
        assert!(super::search_store(&store, "  ").is_empty());
        // at rest: found from the file, and not brought back into memory
        let ids = [format!("srch-old-{}", std::process::id()), format!("srch-new-{}", std::process::id())];
        {
            let mut st = store.lock().unwrap();
            st.sessions.clear();
            for (i, id) in ids.iter().enumerate() {
                let mut s = super::new_session("p".into(), "/w".into());
                s.id = id.clone();
                s.updated_at = i as i64;
                s.messages.push(serde_json::from_value(serde_json::json!({"role": "user", "kind": "text", "text": "the needle", "ts": 0})).unwrap());
                let _ = std::fs::create_dir_all(crate::store::session_path(id).parent().unwrap());
                st.save_session(&s);
                st.sessions.insert(id.clone(), s);
            }
            assert_eq!(st.rest_transcripts(&|_: &str| false, u64::MAX, 0), 2);
        }
        let hits = super::search_store(&store, "needle");
        assert_eq!(hits.iter().map(|h| h.session_id.clone()).collect::<Vec<_>>(), [ids[1].clone(), ids[0].clone()]);
        assert!(store.lock().unwrap().sessions.values().all(|s| !s.messages.is_loaded()));
        for id in &ids {
            let _ = std::fs::remove_file(crate::store::session_path(id));
        }
    }

    /// A running turn keeps its latest context fill on its entry, and a side
    /// question sizes a fork of it by that (`side_chat::plan`), from the
    /// main turn's entry, not its own.
    #[test]
    fn a_running_turn_keeps_its_fill_for_the_side_question() {
        let running: super::RunningMap = Default::default();
        running.lock().unwrap().insert("s1".into(), super::RunEntry::start("p"));
        super::note_fill(&running, "s1", 70_000);
        super::note_fill(&running, "gone", 5);
        assert_eq!(running.lock().unwrap()["s1"].fill, Some(70_000));
        assert!(!running.lock().unwrap().contains_key("gone"), "no entry made for a run that ended");
        let src = include_str!("main.rs");
        let body = &src[src.find("async fn side_chat(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(body.contains("let main = running.get(&session_id);") && body.contains("main.and_then(|e| e.fill)"));
        assert!(body.contains("side_chat::plan(profile.provider, &session, main_running, live_fill)"));
        let run = &src[src.find("StreamEvent::ContextFill { used } => {").unwrap()..];
        assert!(run[..200].contains("note_fill(running, session_id, used);"));
    }

    /// The side runs look their CLI up before the store lock too
    #[test]
    fn side_runs_find_their_cli_before_the_lock() {
        let src = include_str!("main.rs");
        for f in ["second_opinion", "draft_git_text", "side_chat"] {
            let body = &src[src.find(&format!("async fn {f}(")).unwrap()..];
            let body = &body[..body.find("\n}\n").unwrap()];
            assert!(body.contains("let early_bin = early_cli(&state, target.as_ref());"), "{f}");
            assert!(body.contains("cli_for(early_bin, &profile, &store.settings)") && !body.contains("engine::resolve_binary("), "{f}");
        }
        let p: super::Profile = serde_json::from_value(serde_json::json!({"id": "a", "label": "a", "provider": "codex", "created_at": 0})).unwrap();
        let there = Some(std::path::PathBuf::from("/x/codex"));
        assert_eq!(super::cli_for(Some(("a".into(), there.clone())), &p, &super::Settings::default()), there);
    }

    /// send_message looks the CLI up before it takes the store lock
    #[test]
    fn send_message_finds_its_cli_before_the_lock() {
        let src = include_str!("main.rs");
        let f = &src[src.find(concat!("async fn send_", "message(")).unwrap()..];
        let f = &f[..f.find("\n}\n").unwrap()];
        let early = f.find("let bin = engine::resolve_binary(p.provider, &early_settings);").expect("looked up early");
        let locked = f.find("let (profile, session, settings, bin) = {").unwrap();
        assert!(early < locked, "{f}");
        let inside = &f[locked..];
        assert!(inside.find("engine::resolve_binary(").unwrap() > inside.find("None => {").unwrap(), "only the fallback looks up under the lock");
    }

    /// a turn in a folder that was deleted names the folder, a missing CLI doesn't
    #[test]
    fn a_turn_in_a_deleted_folder_says_so() {
        let gone = std::env::temp_dir().join(format!("renviel-gone-{}", std::process::id()));
        let mut c = std::process::Command::new(std::env::current_exe().unwrap());
        c.current_dir(&gone);
        let e = c.spawn().expect_err("no such folder");
        let said = super::spawn_failure(&c, &e);
        assert_eq!(said, format!("The folder isn't there any more: {}", gone.display()));
        // the words the UI knows it by
        assert!(include_str!("../../src/lib/turn-error.ts").contains("\"The folder isn't there any more: \""));
        let mut c = std::process::Command::new("renviel-no-such-cli");
        c.current_dir(std::env::temp_dir());
        let e = c.spawn().expect_err("no such program");
        assert!(super::spawn_failure(&c, &e).starts_with("spawn failed: "));
    }

    /// Commands that wait on the store lock or do file work run off the main thread
    #[test]
    fn lock_and_file_commands_are_async() {
        let src = include_str!("main.rs");
        for n in ["running_turns", "get_session", "save_attachment", "switch_provider", "set_session_model", "preview_handoff", "truncate_session", "compact_session", "fork_session", "list_profiles", "list_sessions", "search_messages"] {
            let at = src.find(&format!("\nfn {n}(")).unwrap_or_else(|| panic!("{n}"));
            let before = &src[..at];
            let attr = &before[before.rfind("#[tauri::command").unwrap()..];
            assert!(attr.starts_with("#[tauri::command(async)]"), "{n} is not async");
        }
    }

    /// list_profiles reads the accounts' files with the store lock released
    #[test]
    fn a_github_user_added_twice_is_one_account() {
        let dir = std::env::temp_dir().join(format!("renviel-copilot-twin-{}", std::process::id()));
        let home = |n: &str, host: &str, login: &str| {
            let h = dir.join(n);
            std::fs::create_dir_all(&h).unwrap();
            std::fs::write(h.join("config.json"), serde_json::json!({"lastLoggedInUser": {"host": host, "login": login}}).to_string()).unwrap();
            let mut p = test_profile(Provider::Copilot, &h);
            (p.id, p.home_dir, p.account_hint) = (n.into(), Some(h), None);
            p
        };
        let all = [home("a", "https://github.com", "me"), home("b", "https://github.com/", "me"), home("c", "https://github.com", "you"), home("d", "https://ghe.corp.dev", "me")];
        // (known at the first listing: no name was stored yet)
        let facts = super::read_profile_facts(&all);
        let dupes = super::duplicate_profiles_by(&all, |p| facts[&p.id].identity.clone(), |_| false);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(dupes, ["b"]);
        assert_eq!(facts["d"].hint.as_deref(), Some("me"));
    }

    #[test]
    fn another_persons_limits_never_stay_on_the_account() {
        let read = |of: Option<&str>, hint: Option<&str>| {
            let mut p = test_profile(Provider::Claude, std::path::Path::new("/nowhere"));
            (p.readings_of, p.account_hint) = (of.map(String::from), hint.map(String::from));
            (p.plan_type, p.credits_balance, p.login_expires_at) = (Some("max".into()), Some("5".into()), Some(1));
            p
        };
        // (whose they were, the name stored, who is signed in now) → they stay
        for (of, hint, now, stay) in [
            (Some("a@x"), Some("a@x"), "a@x", true),
            (Some("a@x"), Some("a@x"), "b@x", false),
            // signed out in between: still known to be somebody else, or the same
            (Some("a@x"), None, "b@x", false),
            (Some("a@x"), None, "a@x", true),
            // from a build that didn't note it
            (None, Some("a@x"), "a@x", true),
            (None, None, "a@x", false),
            // one email, two workspaces; and one that couldn't be read
            (Some("a@x\nw1"), Some("a@x"), "a@x\nw2", false),
            (Some("a@x\nw1"), Some("a@x"), "a@x\n", true),
            (Some("a@x\n"), Some("a@x"), "a@x\nw1", true),
        ] {
            let mut p = read(of, hint);
            super::readings_are_of(&mut p, now);
            assert_eq!((p.plan_type.is_some(), p.login_expires_at.is_some()), (stay, stay), "{of:?} {hint:?} {now}");
            assert!(!super::readings_are_of(&mut p, now), "once");
        }
    }


    /// Grok 1 and 2 keep their sign-ins in one file, and neither takes the
    /// other's (1.0.116 and 2.0.25, 2026-12-25)
    #[test]
    fn a_grok_account_is_signed_in_for_the_grok_that_runs() {
        let dir = std::env::temp_dir().join(format!("rv-grok-scope-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let one = r#""https://auth.x.ai::b1a0":{"email":"one@x.dev"}"#;
        let two = r#""cursor::session":{"email":"two@x.dev"}"#;
        let link = r#""https://auth.x.ai::b1a0::xai-subscription":{"email":"link@x.dev"}"#;
        let who = |entries: &[&str], major: Option<bool>| {
            std::fs::write(dir.join("auth.json"), format!("{{{}}}", entries.join(","))).unwrap();
            super::grok_account(&dir, major)
        };
        let is = |s: &str| Some(s.to_string());
        assert_eq!((who(&[one], Some(false)), who(&[one], Some(true)), who(&[one], None)), (is("one@x.dev"), None, is("one@x.dev")));
        assert_eq!((who(&[two], Some(false)), who(&[two], Some(true)), who(&[two], None)), (None, is("two@x.dev"), is("two@x.dev")));
        assert_eq!((who(&[one, two], Some(false)), who(&[one, two], Some(true))), (is("one@x.dev"), is("two@x.dev")));
        assert_eq!((who(&[two, link], Some(false)), who(&[two, link], Some(true))), (None, is("two@x.dev")));
        assert_eq!((who(&[], Some(false)), who(&[], Some(true)), who(&[], None)), (None, None, None));
        assert_eq!(who(&[r#""cursor::session":{"token":"t"}"#], Some(true)), is("logged in"));
        // signed in by a command of the account's own config
        let own = r#""auth_command::session":{"auth_mode":"external","token":"t"}"#;
        assert_eq!((who(&[own], Some(false)), who(&[own], Some(true))), (None, is("logged in")));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(super::grok_account(&dir, None), None);
        // its sign-in may ask to compare a code
        assert_eq!(super::extract_device_code("Make sure your browser shows this code: 500 603").as_deref(), Some("500 603"));
        assert_eq!(super::extract_device_code("shows this code: 500603"), None);
        assert_eq!(super::extract_device_code("code: AB12-CD34").as_deref(), Some("AB12-CD34"));
    }

    #[test]
    fn list_profiles_reads_files_off_the_lock() {
        let src = include_str!("main.rs");
        let f = &src[src.find(concat!("fn list_", "profiles(state")).unwrap()..];
        let f = &f[..f.find("\n}\n").unwrap()];
        assert!(f.contains("let copy = state.store.lock().unwrap().profiles.clone();\n"), "{f}");
        let read = f.find("let found = read_profile_facts(&copy);").expect("facts read from a copy");
        let relock = f.find("let mut store = state.store.lock().unwrap();").unwrap();
        assert!(read < relock, "{f}");
        for direct in ["account_hint(p)", "auth_kind(p)", "codex_plan(p)", "account_identity("] {
            assert!(!f.contains(direct), "{direct} under the lock: {f}");
        }
    }

    #[test]
    fn workspace_index_keeps_non_ascii_names() {
        let dir = std::env::temp_dir().join(format!("renviel-index-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("notlar")).unwrap();
        std::fs::write(dir.join("notlar/özet.md"), "x").unwrap();
        std::fs::write(dir.join("Design Doc.md"), "x").unwrap();
        // a repo when git is around (the ls-files path), else the walk
        let _ = std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(&dir)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        let files = super::index_files(&dir);
        assert!(files.contains(&"notlar/özet.md".to_string()), "{files:?}");
        assert!(files.contains(&"Design Doc.md".to_string()), "{files:?}");
        assert_eq!(rank_files(&files, "öz", 5), vec!["notlar/özet.md".to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn workspace_index_ignores_a_repos_fsmonitor() {
        let dir = std::env::temp_dir().join(format!("renviel-index-fsm-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let marker = dir.join("marker");
        let g = |args: &[&str]| std::process::Command::new("git").args(args).current_dir(&dir).output().unwrap();
        g(&["init", "-q"]);
        g(&["config", "core.fsmonitor", &format!("touch {}; true", marker.display())]);
        g(&["ls-files", "--others"]);
        assert!(marker.exists(), "control: the hook should run without the fix");
        std::fs::remove_file(&marker).unwrap();
        let _ = super::index_files(&dir);
        assert!(!marker.exists(), "fsmonitor ran for the @ listing");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn plain_text_replies_keep_blank_lines() {
        let mut buf = String::new();
        for l in ["", "  ", "Para 1", "", "```py", "a = 1", "", "b = 2", "```", "Para 2"] {
            super::push_plain_line(&mut buf, l);
        }
        assert_eq!(buf, "Para 1\n\n```py\na = 1\n\nb = 2\n```\nPara 2");
    }

    #[test]
    fn failed_exit_summary_skips_stack_frames() {
        let stderr = "An unexpected critical error occurred:\n\
                      Error: [{\"error\":{\"code\":429,\"status\":\"RESOURCE_EXHAUSTED\"}}]\n\
                      \x20   at Ga.generateContent (file:///cli.js:1:2)\n\
                      \x20   at async run (file:///cli.js:3:4)\n";
        let s = super::stderr_summary(stderr);
        assert!(s.contains("RESOURCE_EXHAUSTED") && !s.contains(" at "), "{s}");
        assert!(crate::engine::is_limit_message(stderr));
        assert_eq!(super::stderr_summary("a\nb\nc\nd\ne\nf\ng"), "b\nc\nd\ne\nf\ng");
        assert_eq!(super::stderr_summary(""), "");
    }

    #[test]
    fn exec_takes_over_only_when_the_app_server_never_started() {
        use super::app_server_never_started as never;
        // (supervised, refused, produced, thread, exited_ok, cancelled)
        assert!(never(false, true, false, false, None, false), "a refused handshake");
        assert!(never(false, true, false, true, Some(true), false), "turn/start refused after the thread began");
        assert!(never(false, false, false, false, Some(false), false), "died at once: an old codex without app-server");
        assert!(!never(false, false, false, false, Some(true), false), "ended cleanly with nothing is not a failure");
        assert!(!never(false, false, false, true, Some(false), false), "a thread began: the failure is the turn's own");
        assert!(!never(false, false, true, false, Some(false), false), "it produced output");
        assert!(!never(true, true, false, false, None, false), "Supervised reports the error instead");
        assert!(!never(false, true, false, false, None, true), "a stopped turn stays stopped");
    }

    /// Claude Code won't resume another sign-in's conversation: the next turn
    /// asks for its copy, and where that can't be made goes on from a note.
    #[test]
    fn a_conversation_of_another_sign_in_goes_on_in_a_copy() {
        use super::go_on_in_a_copy;
        let mut s = super::new_session("p".into(), std::env::temp_dir());
        for (role, text) in [("user", "first request"), ("assistant", "first answer"), ("user", "second request")] {
            s.messages.push(crate::model::ChatMsg::new(role, "text", text));
        }
        s.cli_session_id = Some("theirs".into());
        let began = s.clone();
        go_on_in_a_copy(&mut s, &began, false);
        assert!(s.fork_pending && s.cli_session_id.as_deref() == Some("theirs") && s.seed_context.is_none());
        // the copy was refused as well
        let began = s.clone();
        go_on_in_a_copy(&mut s, &began, false);
        assert!(!s.fork_pending && s.cli_session_id.is_none());
        let note = s.seed_context.unwrap();
        assert!(note.contains("first request") && !note.contains("second request"), "{note}");
        // an API key has no copy to ask for
        let mut key = began.clone();
        key.fork_pending = false;
        let was = key.clone();
        go_on_in_a_copy(&mut key, &was, true);
        assert!(!key.fork_pending && key.cli_session_id.is_none() && key.seed_context.is_some());
    }

    /// A turn's cost is the CLI's own number and is counted once: Claude's
    /// running total becomes what it grew by (the totals are the ones the real
    /// 2.1.289 printed over a session: 0.00064, resumed 0.00268, forked 0.00332),
    /// OpenCode's step costs add up.
    #[test]
    fn a_turns_cost_is_the_clis_own_and_never_counted_twice() {
        use super::{turn_cost, CostTally};
        use crate::model::CliCost;
        let close = |a: Option<f64>, b: f64| a.is_some_and(|a| (a - b).abs() < 1e-12);
        let ran = |total: f64, listed: bool| {
            let mut c = CostTally::default();
            c.add(None, total, true, listed);
            c
        };
        let kept = |id: &str, total: f64| Some(CliCost { id: id.into(), total });
        // a new session: the total is the turn
        let (usd, next) = turn_cost(Provider::Claude, None, None, &ran(0.00064, true), Some("A"));
        assert!(close(usd, 0.00064));
        assert_eq!(next, kept("A", 0.00064));
        // resumed: only what the total grew by, and the session's turns add up to the CLI's total
        let (usd2, next2) = turn_cost(Provider::Claude, Some("A"), next.as_ref(), &ran(0.00268, true), Some("A"));
        assert!(close(usd2, 0.00204));
        assert!(close(Some(usd.unwrap() + usd2.unwrap()), 0.00268));
        // a fork resumes its parent's id and reports a new one: the parent's part isn't the fork's
        let (forked, next3) = turn_cost(Provider::Claude, Some("A"), next2.as_ref(), &ran(0.00332, true), Some("B"));
        assert!(close(forked, 0.00064));
        assert_eq!(next3, kept("B", 0.00332));
        // several results in one process (a steered follow-up turn): the last total wins
        let mut twice = ran(0.00434, true);
        twice.add(None, 0.00652, true, true);
        assert!(close(turn_cost(Provider::Claude, None, None, &twice, Some("C")).0, 0.00652));
        // resumed with no total kept (an imported terminal session, a session from
        // before this was tracked): its history isn't this turn's, so no cost, but the
        // total is kept and the NEXT turn has one
        let (none, base) = turn_cost(Provider::Claude, Some("T"), None, &ran(4.2, true), Some("T"));
        // (the same when the import's first turn makes the CLI's copy, under a new id)
        assert_eq!(turn_cost(Provider::Claude, Some("T"), None, &ran(4.2, true), Some("T2")), (None, kept("T2", 4.2)));
        assert_eq!(none, None);
        assert!(close(turn_cost(Provider::Claude, Some("T"), base.as_ref(), &ran(4.5, true), Some("T")).0, 0.3));
        // the total kept belongs to another CLI session
        assert_eq!(turn_cost(Provider::Claude, Some("T"), kept("A", 0.1).as_ref(), &ran(4.2, true), Some("T")).0, None);
        // a turn that failed before the model answered repeats the total: nothing
        let (failed, still) = turn_cost(Provider::Claude, Some("A"), kept("A", 0.00268).as_ref(), &ran(0.00268, false), Some("A"));
        assert_eq!(failed, None);
        assert_eq!(still, kept("A", 0.00268));
        // a price the CLI guessed is not kept as a cost (the total still is)
        let (guess, after) = turn_cost(Provider::Claude, None, None, &ran(0.00062, false), Some("G"));
        assert_eq!(guess, None);
        assert_eq!(after, kept("G", 0.00062));
        // a total that went down was not restored: unclear, so nothing
        assert_eq!(turn_cost(Provider::Claude, Some("A"), kept("A", 1.0).as_ref(), &ran(0.2, true), Some("A")).0, None);
        // a stopped turn printed no result: no cost, and nothing to resume from
        assert_eq!(turn_cost(Provider::Claude, Some("A"), kept("A", 1.0).as_ref(), &CostTally::default(), Some("A")), (None, None));
        // a running total from any other CLI was never measured: not used
        assert_eq!(turn_cost(Provider::Grok, None, None, &ran(0.5, true), Some("Q")), (None, None));

        // OpenCode: the steps' own costs add up, a repeated step counts once
        let mut steps = CostTally::default();
        steps.add(Some("prt_1".into()), 0.00063, false, true);
        steps.add(Some("prt_1".into()), 0.00063, false, true);
        steps.add(Some("prt_2".into()), 0.000615, false, true);
        assert!(close(turn_cost(Provider::OpenCode, Some("ses_1"), None, &steps, Some("ses_1")).0, 0.001245));
        assert!(close(turn_cost(Provider::OpenCode, None, None, &steps, None).0, 0.001245));
        // no priced step (the parser drops zeros): no cost, never "$0.00"
        assert_eq!(turn_cost(Provider::OpenCode, None, None, &CostTally::default(), Some("ses_1")).0, None);
    }

    /// The real claude (2.1.289), no account: a turn, the session resumed, then
    /// forked. Each turn's cost is what the CLI's own total grew by, and the
    /// three add up to the last total. Needs the fake Anthropic server and
    /// outbound network denied except localhost:
    ///   python3 src-tauri/scripts/fake-anthropic.py 18975 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18975 RENVIEL_CLAUDE_BIN=<claude> \
    ///   sandbox-exec -f /tmp/offline.sb cargo test real_claude_reports_its_cost -- --ignored
    #[test]
    #[ignore]
    fn real_claude_reports_its_cost() {
        use super::{turn_cost, CostTally};
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let root = std::env::temp_dir().join(format!("rv-real-claude-cost-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (cfg, work) = (root.join("cfg"), root.join("work"));
        std::fs::create_dir_all(&cfg).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        // one CLI process: (the session id it reported, what its stream said about money)
        let run = |args: &[&str]| -> (String, CostTally) {
            let out = std::process::Command::new(&bin)
                .args(args)
                .args(["--output-format", "stream-json", "--verbose", "--permission-mode", "bypassPermissions"])
                .current_dir(&work)
                .env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("HOME", &root)
                .env("CLAUDE_CONFIG_DIR", &cfg)
                .env("ANTHROPIC_BASE_URL", &base)
                .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .stdin(std::process::Stdio::null())
                .output()
                .expect("claude runs");
            let (mut id, mut cost) = (String::new(), CostTally::default());
            for ev in String::from_utf8_lossy(&out.stdout).lines().flat_map(|l| crate::engine::parse_event(Provider::Claude, l)) {
                match ev {
                    StreamEvent::SessionStarted { cli_session_id } => id = cli_session_id,
                    StreamEvent::Cost { id, usd, running, listed } => cost.add(id, usd, running, listed),
                    _ => {}
                }
            }
            assert!(cost.running.is_some_and(|(total, listed)| total > 0.0 && listed), "a result with a listed cost: {cost:?}");
            (id, cost)
        };
        let (a, c1) = run(&["-p", "SAY:[noted]"]);
        let (first, kept) = turn_cost(Provider::Claude, None, None, &c1, Some(&a));
        let (a2, c2) = run(&["-p", "RUN:[echo hi] SAY:[second]", "--resume", &a]);
        assert_eq!(a2, a);
        let (second, kept) = turn_cost(Provider::Claude, Some(&a), kept.as_ref(), &c2, Some(&a2));
        let (b, c3) = run(&["-p", "SAY:[forked]", "--resume", &a, "--fork-session"]);
        assert_ne!(b, a, "a fork reports its own session id");
        let (third, kept) = turn_cost(Provider::Claude, Some(&a), kept.as_ref(), &c3, Some(&b));
        let (first, second, third) = (first.expect("turn 1"), second.expect("turn 2"), third.expect("turn 3"));
        println!("turns {first} + {second} + {third}; the CLI's totals {:?} {:?} {:?}", c1.running, c2.running, c3.running);
        // the resumed process restored the first turn's total, the fork its parent's
        assert!(c2.running.unwrap().0 > c1.running.unwrap().0 && c3.running.unwrap().0 > c2.running.unwrap().0);
        assert!(second < c2.running.unwrap().0 && third < c3.running.unwrap().0, "a resumed turn is not the whole session");
        assert!((first + second + third - c3.running.unwrap().0).abs() < 1e-9, "the turns add up to the CLI's own total");
        assert_eq!(kept.map(|k| k.id), Some(b));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Old session files load without the new fields, and a turn without a
    /// reported cost writes none.
    #[test]
    fn cost_fields_are_optional_on_disk() {
        let t: crate::model::TurnMeta = serde_json::from_str(r#"{"duration_ms":1,"steps":0}"#).unwrap();
        assert_eq!(t.cost_usd, None);
        assert!(!serde_json::to_string(&t).unwrap().contains("cost_usd"));
        let paid = crate::model::TurnMeta { cost_usd: Some(0.42), ..Default::default() };
        assert!(serde_json::to_string(&paid).unwrap().contains(r#""cost_usd":0.42"#));
    }

    #[test]
    fn retry_only_turns_that_provably_never_started() {
        use super::{retry_safe, AttemptResult};
        let failed = |err: (&str, bool)| AttemptResult {
            agent_text: String::new(),
            tool_lines: Vec::new(),
            saw_error: true,
            last_error: Some((err.0.to_string(), err.1)),
            cli_id: None,
            ctx_used: None,
            ctx_window: None,
            ctx_fill: None,
            produced_output: false,
            tally: Default::default(),
            first_ms: None,
            rpc_failed: false,
            citations: Vec::new(),
            cost: Default::default(),
            subagents: Vec::new(),
            review: None,
        };
        assert!(retry_safe(Provider::Codex, &failed(("stream closed", false))));
        // a usage limit won't clear in a second
        assert!(!retry_safe(Provider::Codex, &failed(("usage limit", true))));
        let mut ran = failed(("died", false));
        ran.produced_output = true;
        assert!(!retry_safe(Provider::Claude, &ran));
        let mut started = failed(("died", false));
        started.cli_id = Some("t-1".into());
        assert!(!retry_safe(Provider::Claude, &started));
    }

    #[test]
    fn api_key_accounts_need_the_billing_opt_in() {
        use crate::model::{Profile, Settings};
        let dir = std::env::temp_dir().join(format!("renviel-billing-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("auth.json"), r#"{"auth_mode":"apikey","OPENAI_API_KEY":"sk-1"}"#).unwrap();
        let profile = Profile {
            id: "p1".into(),
            provider: Provider::Codex,
            label: "Work".into(),
            home_dir: Some(dir.clone()),
            account_hint: None,
            auth_kind: None,
            quota: None,
            plan_type: None,
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        };
        let mut settings = Settings::default();
        assert!(super::api_billing_guard(&settings, &profile).is_err());
        settings.allow_api_billing = true;
        assert!(super::api_billing_guard(&settings, &profile).is_ok());
        settings.allow_api_billing = false;
        std::fs::write(dir.join("auth.json"), r#"{"auth_mode":"chatgpt"}"#).unwrap();
        assert!(super::api_billing_guard(&settings, &profile).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The keychain is read before the store lock and its answer is passed
    /// in: an endpoint account without its token is refused, and one the
    /// session switched to in between can't use the other account's answer.
    #[test]
    fn the_endpoint_token_is_read_before_the_lock() {
        use crate::model::{Endpoint, Profile, Settings};
        let mut p: Profile = serde_json::from_value(serde_json::json!({
            "id": "e1", "provider": "claude", "label": "Gateway", "home_dir": null, "created_at": 0
        }))
        .unwrap();
        p.endpoint = Some(Endpoint { preset: "custom".into(), base_url: "https://gw.example".into(), ..Default::default() });
        let settings = Settings::default();
        let err = super::billing_guard(&settings, &p, false).unwrap_err();
        assert!(err.contains("missing from the system keychain"), "{err}");
        assert!(super::billing_guard(&settings, &p, true).is_ok());
        assert_eq!(super::token_read_for(&p, &Some(("e1".into(), false))), Ok(false));
        assert!(super::token_read_for(&p, &Some(("other".into(), true))).is_err(), "another profile's answer");
        assert!(super::token_read_for(&p, &None).is_err());
        p.endpoint = None;
        assert_eq!(super::token_read_for(&p, &Some(("other".into(), false))), Ok(true), "nothing to read for a vendor account");
    }

    #[test]
    fn stored_quota_is_not_reported_as_live() {
        // no live source for claude: the last turn's snapshot comes back,
        // flagged so the UI can say it may be out of date
        let snap = vec![crate::model::Quota {
            window_minutes: 300,
            used_percent: 100.0,
            resets_at: Some("1700000000".into()),
        }];
        let p = crate::model::Profile {
            id: "p".into(),
            provider: Provider::Claude,
            label: "t".into(),
            home_dir: None,
            account_hint: None,
            auth_kind: None,
            quota: Some(snap),
            plan_type: None,
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        };
        let s = super::build_usage_stats(&p, &crate::model::Settings::default()).unwrap();
        assert!(!s.quota_live);
        assert_eq!(s.quota.map(|q| q[0].used_percent), Some(100.0));
    }

    #[test]
    fn usage_read_never_overwrites_a_newer_snapshot() {
        let q = |used: f64| {
            Some(vec![crate::model::Quota {
                window_minutes: 300,
                used_percent: used,
                resets_at: None,
            }])
        };
        let profile = |quota: Option<Vec<crate::model::Quota>>, plan: Option<&str>| crate::model::Profile {
            id: "p".into(),
            provider: Provider::Codex,
            label: "t".into(),
            home_dir: None,
            account_hint: None,
            auth_kind: None,
            quota,
            plan_type: plan.map(String::from),
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        };
        let stats = |quota, live| super::UsageStats {
            quota,
            quota_live: live,
            plan_type: Some("plus".into()),
            credits_balance: None,
            today_tokens: 0,
            yesterday_tokens: 0,
            month_tokens: 0,
            daily: Vec::new(),
        };
        let before = profile(q(10.0), Some("plus"));

        // the live read failed and handed back the 10% it started from, but
        // a turn stored 60% meanwhile: the newer value stays, and is what
        // the sheet gets to show
        let mut p = profile(q(60.0), Some("plus"));
        let mut s = stats(q(10.0), false);
        assert!(!super::persist_usage_snapshot(&mut p, &before, &mut s));
        assert_eq!(p.quota, q(60.0));
        assert_eq!(s.quota, q(60.0));
        // a live read that raced such a turn doesn't replace it either (and
        // reports its own, current, values)
        let mut s = stats(q(20.0), true);
        assert!(!super::persist_usage_snapshot(&mut p, &before, &mut s));
        assert_eq!((p.quota, s.quota), (q(60.0), q(20.0)));

        // nothing changed meanwhile: the live value is stored
        let mut p = profile(q(10.0), Some("plus"));
        assert!(super::persist_usage_snapshot(&mut p, &before, &mut stats(q(20.0), true)));
        assert_eq!(p.quota, q(20.0));
        // handing back the same snapshot is no change (no profiles.json write)
        let mut p = profile(q(10.0), Some("plus"));
        assert!(!super::persist_usage_snapshot(&mut p, &before, &mut stats(q(10.0), false)));

        // no snapshot yet: the rollout-scan fallback fills it in
        let mut p = profile(None, None);
        assert!(super::persist_usage_snapshot(&mut p, &profile(None, None), &mut stats(q(5.0), false)));
        assert_eq!((p.quota, p.plan_type.as_deref()), (q(5.0), Some("plus")));
    }

    #[test]
    fn claude_login_is_read_from_claude_json() {
        let dir = std::env::temp_dir().join(format!("renviel-claude-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // before /login: the file exists but has no account
        std::fs::write(dir.join(".claude.json"), r#"{"numStartups":1}"#).unwrap();
        assert_eq!(claude_account(&dir), None);
        std::fs::write(
            dir.join(".claude.json"),
            r#"{"oauthAccount":{"emailAddress":"me@home.dev","accountUuid":"x"}}"#,
        )
        .unwrap();
        assert_eq!(claude_account(&dir).as_deref(), Some("me@home.dev"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn provider_logins_are_detected_from_their_real_files() {
        let dir = std::env::temp_dir().join(format!("renviel-logins-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // copilot: config.json is JSONC and exists before login — only the
        // user counts (a `//` inside a string must survive the stripping)
        std::fs::write(dir.join("config.json"), "// managed automatically\n{ \"firstLaunchAt\": \"x\" }").unwrap();
        assert_eq!(copilot_account(&dir), None);
        std::fs::write(
            dir.join("config.json"),
            "// User settings belong in settings.json.\n// This file is managed automatically.\n{\n  /* who */ \"lastLoggedInUser\": {\"host\": \"https://github.com\", \"login\": \"octo\"}\n}",
        )
        .unwrap();
        assert_eq!(copilot_account(&dir).as_deref(), Some("octo"));
        // pi: auth.json is `{}` before any sign-in; the services it holds name the account
        std::fs::write(dir.join("auth.json"), "{}").unwrap();
        assert_eq!(crate::pi::account_hint(&dir), None);
        std::fs::write(dir.join("auth.json"), r#"{"github-copilot":{"type":"oauth"}}"#).unwrap();
        assert_eq!(crate::pi::account_hint(&dir).as_deref(), Some("GitHub Copilot"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn test_profile(provider: Provider, home: &std::path::Path) -> crate::model::Profile {
        crate::model::Profile {
            id: "p1".into(),
            provider,
            label: "t".into(),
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

    #[test]
    fn claude_accept_edits_asks_only_while_someone_watches() {
        use super::claude_asks;
        assert!(claude_asks("default", false) && claude_asks("default", true));
        assert!(claude_asks("acceptEdits", false));
        assert!(!claude_asks("acceptEdits", true), "an unattended run must not wait on a card");
        for perm in ["plan", "auto", "bypassPermissions"] {
            assert!(!claude_asks(perm, false), "{perm}");
        }
    }

    /// Who gets their MCP tools pre-approved: a person's Claude turn with cards
    /// doesn't (a card per call), a run built from other people's text doesn't
    /// (nobody can answer, so the call is refused), the person's own scheduled
    /// automation and every other attended turn do, as before.
    /// A session folder typed with `..` is stored as where it leads (the
    /// editor refuses `..` in a path), anything else as typed.
    #[test]
    fn a_session_folder_typed_with_dot_dot_is_stored_as_where_it_leads() {
        let root = std::env::temp_dir().join(format!("renviel-settle-{}", std::process::id()));
        std::fs::create_dir_all(root.join("code")).unwrap();
        std::fs::create_dir_all(root.join("proj")).unwrap();
        let typed = root.join("code").join("..").join("proj");
        let got = super::settled_workdir(typed);
        assert!(!got.components().any(|c| matches!(c, std::path::Component::ParentDir)), "{got:?}");
        assert_eq!(std::fs::canonicalize(&got).unwrap(), std::fs::canonicalize(root.join("proj")).unwrap());
        // no `..`: untouched (a symlinked folder keeps the name the person chose)
        assert_eq!(super::settled_workdir(root.join("proj")), root.join("proj"));
        // a folder that doesn't exist keeps its text (the caller refuses it)
        let gone = root.join("x").join("..").join("nope");
        assert_eq!(super::settled_workdir(gone.clone()), gone);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The commit / PR text and the side question run silently (nobody sees
    /// their steps): no web, no MCP server, like a run nobody watches.
    #[test]
    fn silent_side_runs_get_no_web_and_no_mcp() {
        let g = super::silent_side_guards();
        assert!(g.no_web && g.mcp == crate::engine::McpApproval::Off && !g.task_list);
        let src = include_str!("main.rs");
        for f in ["async fn draft_git_text(", "async fn side_chat("] {
            let at = src.find(f).unwrap_or_else(|| panic!("{f}"));
            let body = &src[at..at + src[at..].find("\n}\n").unwrap()];
            assert!(body.contains("silent_side_guards()") && !body.contains("TurnGuards::default()"), "{f}");
        }
    }

    #[test]
    fn mcp_tools_are_pre_approved_only_where_nobody_is_asked_and_the_text_is_the_persons() {
        use super::{claude_asks, turn_guards};
        use crate::engine::McpApproval::{Off, PerMode, Withheld};
        let ask = |perm: &str, unattended: bool| claude_asks(perm, unattended);
        // an attended Accept edits / Ask turn: cards
        assert_eq!(turn_guards(ask("acceptEdits", false), false, false, false).mcp, Withheld);
        assert_eq!(turn_guards(ask("default", false), false, false, false).mcp, Withheld);
        // the person's own automation (unattended, own prompt): no card possible, pre-approved
        assert_eq!(turn_guards(ask("acceptEdits", true), true, false, false).mcp, PerMode);
        // the issue queue (unattended, other people's text): no server at all, whatever the provider or mode
        assert_eq!(turn_guards(ask("acceptEdits", true), true, true, false).mcp, Off);
        assert_eq!(turn_guards(ask("auto", true), true, true, false).mcp, Off);
        assert_eq!(turn_guards(false, true, true, false).mcp, Off);
        assert_eq!(turn_guards(false, true, true, true).mcp, Off);
        // any armed read-only run, the person's own too: no server (a readOnlyHint tool ran unasked)
        assert_eq!(turn_guards(false, true, false, true).mcp, Off);
        // an attended read-only turn keeps the CLI's gate as before
        assert_eq!(turn_guards(false, false, false, true).mcp, PerMode);
        // an attended turn of any other mode, or provider: the rule every turn had
        assert_eq!(turn_guards(ask("bypassPermissions", false), false, false, false).mcp, PerMode);
        assert_eq!(turn_guards(false, false, false, false).mcp, PerMode);
        // the web is off for every armed run's read-only Claude turn, never for an attended one
        assert!(turn_guards(false, true, false, false).no_web && turn_guards(false, true, true, false).no_web);
        assert!(!turn_guards(true, false, false, false).no_web && !turn_guards(false, false, false, false).no_web);
        // `third_party` only means something for an armed run (a person's send is never one)
        assert_eq!(turn_guards(false, false, true, false).mcp, PerMode);
    }

    /// An Antigravity attempt's session request carries Renviel's tool server
    /// with that attempt's token; the turn's spec (cloned for a retry) never does
    #[test]
    fn an_acp_attempt_gets_the_tools_server_of_its_own_token() {
        use super::{spec_with_tools, Rpc};
        let spec = Some(Rpc::Acp(crate::antigravity::TurnSpec {
            agent: crate::acp_agents::Agent::Antigravity,
            resume: None,
            fork: false,
            cwd: "/w".into(),
            extra_dirs: vec![],
            mode: "default".into(),
            model: None,
            effort: None,
            prompt: "hi".into(),
            fallback_prompt: None,
            images: vec![],
            mcp: serde_json::json!([{"name": "fs", "command": "/bin/fs"}]),
            unattended: false,
            signed_in: true,
            browser: true,
            home: "/nowhere".into(),
        }));
        let mcp_of = |s: &Option<Rpc>| match s {
            Some(Rpc::Acp(t)) => t.mcp.clone(),
            _ => panic!("acp"),
        };
        assert_eq!(mcp_of(&spec_with_tools(&spec, &None)), mcp_of(&spec));
        let mut cmd = tokio::process::Command::new("agy");
        let tools = crate::renviel_tools::attach(&mut cmd, Provider::Antigravity, "s-acp-spec", false);
        let with = mcp_of(&spec_with_tools(&spec, &tools));
        assert_eq!(with.as_array().unwrap().len(), 2);
        assert_eq!(with[1]["name"], "renviel");
        assert_eq!(mcp_of(&spec).as_array().unwrap().len(), 1, "the spec itself keeps no token");
        // a turn of another CLI is left as it is
        assert!(spec_with_tools(&None, &tools).is_none());
    }

    #[test]
    fn no_permission_override_raises_a_turn() {
        use super::resolve_perm_override;
        use crate::model::Settings;
        let home = std::path::Path::new("/tmp/x");
        let mut st = Settings::default();
        for p in Provider::all() {
            let prof = test_profile(*p, home);
            assert_eq!(resolve_perm_override(&prof, None, &st, false), Ok(None));
            assert_eq!(resolve_perm_override(&prof, Some(""), &st, false), Ok(None));
            // a mode that would let the turn do more, and unknown words
            for raise in ["force", "yolo", "bypassPermissions", "plan"] {
                assert!(resolve_perm_override(&prof, Some(raise), &st, false).is_err(), "{p:?} {raise}");
                assert!(resolve_perm_override(&prof, Some(raise), &st, true).is_err(), "{p:?} {raise}: a session that only reads");
            }
        }
        // the stored setting is never touched by the check
        st.permissions.insert("codex".into(), "plan".into());
        assert!(resolve_perm_override(&test_profile(Provider::Codex, home), Some("force"), &st, false).is_err());
        assert_eq!(st.permission(Provider::Codex), "plan");
        // a session that only reads: every turn, asked or not
        let st = Settings::default();
        let codex = test_profile(Provider::Codex, home);
        for asked in [None, Some(""), Some("read-only")] {
            assert_eq!(resolve_perm_override(&codex, asked, &st, true), Ok(Some("read-only")), "{asked:?}");
        }
        // moved to an account without such a mode: that account's own
        let mut sess = super::new_session("p".into(), home.into());
        assert!(!sess.only_reads(Provider::Codex));
        sess.read_only = true;
        assert!(sess.only_reads(Provider::Codex));
        assert!(!sess.only_reads(Provider::Antigravity));
    }

    #[test]
    fn the_read_only_override_lowers_and_never_raises() {
        use super::resolve_perm_override;
        use crate::model::Settings;
        let home = std::path::Path::new("/tmp/x");
        let mut st = Settings::default();
        // each provider's own read-only mode, for this turn
        for (p, ro) in [
            (Provider::Codex, "read-only"),
            (Provider::Claude, "plan"),
            (Provider::OpenCode, "plan"),
            (Provider::Pi, "read"),
            (Provider::Copilot, "read"),
            (Provider::Grok, "read"),
        ] {
            let prof = test_profile(p, home);
            assert!(!p.is_read_only_perm(st.permission(p)), "{p:?} starts in a mode that acts");
            assert_eq!(resolve_perm_override(&prof, Some("read-only"), &st, false), Ok(Some(ro)), "{p:?}");
        }
        // no read-only mode: refused, the turn isn't sent as if it were one
        assert!(resolve_perm_override(&test_profile(Provider::Antigravity, home), Some("read-only"), &st, false).is_err());
        // an account already read-only keeps its own mode (Codex "plan")
        st.permissions.insert("codex".into(), "plan".into());
        assert_eq!(resolve_perm_override(&test_profile(Provider::Codex, home), Some("read-only"), &st, false), Ok(None));
        assert_eq!(st.permission(Provider::Codex), "plan");
    }

    /// a codex auth.json whose id_token carries `claims`
    fn codex_auth(claims: serde_json::Value, access: &str) -> String {
        use base64::Engine;
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(claims.to_string());
        serde_json::json!({ "tokens": { "id_token": format!("h.{payload}.s"), "access_token": access } }).to_string()
    }

    #[test]
    fn a_new_sign_in_is_told_from_the_one_it_replaces() {
        let dir = std::env::temp_dir().join(format!("renviel-fp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let codex = test_profile(Provider::Codex, &dir);
        assert_eq!(login_fingerprint(&codex), None, "not signed in");
        let claims = serde_json::json!({ "email": "me@home.dev" });
        std::fs::write(dir.join("auth.json"), codex_auth(claims.clone(), "old")).unwrap();
        let before = login_fingerprint(&codex);
        assert!(before.is_some());
        // "Sign in again": the old credentials alone are no new sign-in…
        assert_eq!(login_fingerprint(&codex), before);
        // …fresh tokens are, even for the same account
        std::fs::write(dir.join("auth.json"), codex_auth(claims, "new")).unwrap();
        assert_ne!(login_fingerprint(&codex), before);

        // claude rewrites .claude.json on every start — only the account counts
        let claude = test_profile(Provider::Claude, &dir);
        std::fs::write(dir.join(".claude.json"), r#"{"numStartups":1,"oauthAccount":{"emailAddress":"me@home.dev"}}"#).unwrap();
        let before = login_fingerprint(&claude);
        std::fs::write(dir.join(".claude.json"), r#"{"numStartups":2,"oauthAccount":{"emailAddress":"me@home.dev"}}"#).unwrap();
        assert_eq!(login_fingerprint(&claude), before);
        std::fs::write(dir.join(".claude.json"), r#"{"numStartups":2,"oauthAccount":{"emailAddress":"me@work.dev"}}"#).unwrap();
        assert_ne!(login_fingerprint(&claude), before);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_codex_sign_in_says_its_plan() {
        let dir = std::env::temp_dir().join(format!("renviel-plan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut p = test_profile(Provider::Codex, &dir);
        assert_eq!(codex_plan(&p), None, "no sign-in");
        let claims = |plan: &str| serde_json::json!({ "email": "me@x.dev", "https://api.openai.com/auth": { "chatgpt_plan_type": plan } });
        std::fs::write(dir.join("auth.json"), codex_auth(claims("Go"), "t")).unwrap();
        assert_eq!(codex_plan(&p).as_deref(), Some("go"));
        std::fs::write(dir.join("auth.json"), codex_auth(claims("plus"), "t")).unwrap();
        assert_eq!(codex_plan(&p).as_deref(), Some("plus"));
        std::fs::write(dir.join("auth.json"), codex_auth(claims("free <b>"), "t")).unwrap();
        assert_eq!(codex_plan(&p), None, "only a plain id");
        p.provider = Provider::Claude;
        assert_eq!(codex_plan(&p), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn one_email_can_hold_separate_accounts() {
        let base = std::env::temp_dir().join(format!("renviel-ident-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (a, b) = (base.join("a"), base.join("b"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        let ws = |id: &str| serde_json::json!({ "email": "me@x.dev", "https://api.openai.com/auth": { "chatgpt_account_id": id } });
        std::fs::write(a.join("auth.json"), codex_auth(ws("personal"), "t")).unwrap();
        std::fs::write(b.join("auth.json"), codex_auth(ws("business"), "t")).unwrap();
        let mut pa = test_profile(Provider::Codex, &a);
        let mut pb = test_profile(Provider::Codex, &b);
        pa.account_hint = account_hint(&pa);
        pb.account_hint = account_hint(&pb);
        assert_eq!(pa.account_hint.as_deref(), Some("me@x.dev"));
        assert_eq!(pa.account_hint, pb.account_hint);
        assert_ne!(account_identity(&pa), account_identity(&pb), "a work workspace isn't a duplicate");
        std::fs::write(b.join("auth.json"), codex_auth(ws("personal"), "u")).unwrap();
        assert_eq!(account_identity(&pa), account_identity(&pb), "the same workspace is");
        // claude: the org decides
        let org = |o: &str| format!(r#"{{"oauthAccount":{{"emailAddress":"me@x.dev","organizationUuid":"{o}"}}}}"#);
        std::fs::write(a.join(".claude.json"), org("pro")).unwrap();
        std::fs::write(b.join(".claude.json"), org("team")).unwrap();
        let mut ca = test_profile(Provider::Claude, &a);
        let mut cb = test_profile(Provider::Claude, &b);
        ca.account_hint = account_hint(&ca);
        cb.account_hint = account_hint(&cb);
        assert_ne!(account_identity(&ca), account_identity(&cb));
        // hints without an email never identify anyone
        ca.account_hint = Some("logged in".into());
        assert_eq!(account_identity(&ca), None);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn two_antigravity_accounts_are_never_merged() {
        // both read "Google account" (the token is never read for an email):
        // a hint that names nobody must not make the second one a duplicate
        // whose home the merge would delete
        let base = std::env::temp_dir().join(format!("renviel-agy-ident-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let profiles: Vec<_> = ["a", "b"]
            .iter()
            .map(|n| {
                let home = base.join(n);
                std::fs::create_dir_all(home.join("antigravity-acp")).unwrap();
                std::fs::write(antigravity::token_file(&home), "{}").unwrap();
                let mut p = test_profile(Provider::Antigravity, &home);
                p.id = n.to_string();
                p.account_hint = account_hint(&p);
                p
            })
            .collect();
        assert_eq!(profiles[0].account_hint.as_deref(), Some("Google account"));
        assert_eq!(profiles[0].account_hint, profiles[1].account_hint);
        assert_eq!(account_identity(&profiles[0]), None);
        assert!(duplicate_profiles(&profiles, |_| false).is_empty());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn sign_in_again_is_refused_while_a_run_uses_the_account() {
        let home = std::env::temp_dir().join(format!("renviel-agy-busy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(home.join("antigravity-acp")).unwrap();
        let token = antigravity::token_file(&home);
        std::fs::write(&token, "old").unwrap();
        let mut running = HashMap::new();
        // a second opinion on another session counts too: by the run's profile
        running.insert("s::second".to_string(), RunEntry::start("agy"));
        assert_eq!(acp_sign_in_aside(&running, "agy", &home), Err(SIGN_IN_BUSY.to_string()));
        assert!(token.is_file(), "a refused sign-in leaves the token to the running agent");
        running.clear();
        running.insert("s".to_string(), RunEntry::start("other"));
        assert_eq!(acp_sign_in_aside(&running, "agy", &home), Ok(()));
        assert!(!antigravity::signed_in(&home), "the agent must find no token");
        antigravity::settle_token_backup(&home);
        assert_eq!(std::fs::read_to_string(&token).unwrap(), "old");
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_branch_folder_opens_at_the_same_sub_folder() {
        let tmp = std::env::temp_dir().join(format!("renviel-inside-{}", std::process::id()));
        std::fs::create_dir_all(tmp.join("sub/inner")).unwrap();
        // the way git writes it
        let repo = std::path::PathBuf::from(tmp.to_string_lossy().replace('\\', "/"));
        assert_eq!(super::folder_inside(&repo, &tmp.join("sub").join("inner")), std::path::Path::new("sub").join("inner"));
        assert_eq!(super::folder_inside(&repo, &tmp), std::path::PathBuf::new());
        assert_eq!(super::folder_inside(&tmp.join("sub"), &tmp), std::path::PathBuf::new());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn windows_login_script_carries_no_paths() {
        // cmd.exe reads a .cmd in the OEM code page: anything non-ASCII in
        // the file (C:\Users\Çağrı) would be mangled — paths come from env
        for p in Provider::all() {
            let s = windows_login_script(p.login_args());
            assert!(s.is_ascii(), "{s}");
            assert!(s.contains("\r\ncall \"%RV_BIN%\""));
            assert!(s.contains("!RV_HOME!") && s.contains("!RV_HINT!"));
            assert!(!s.contains(":\\"), "no literal path");
            assert!(s.ends_with("pause\r\n"));
        }
    }

    #[test]
    fn windows_login_launch_names_no_path() {
        // a profile folder like C:\Users\R&D split the old `cmd /C start …
        // <full path>` at the `&` — only the bare name is on the line now
        let (file, args) = windows_login_launch("3f2b9c1e-0d4a-4e8b-9a7f-1c2d3e4f5a6b");
        assert_eq!(file, "login-3f2b9c1e-0d4a-4e8b-9a7f-1c2d3e4f5a6b.cmd");
        assert_eq!(args, ["/D", "/C", "start", "Renviel login", "cmd", "/D", "/K", &format!(".\\{file}")]);
        // a hand-edited id can't smuggle a cmd operator in either
        let (file, args) = windows_login_launch("a&calc ^|\"x\\..\\y");
        assert_eq!(file, "login-acalcxy.cmd");
        for a in &args {
            assert!(!a.contains(['&', '|', '^', '<', '>', '(', ')', '@', '%', '!', '"']), "{a}");
        }
    }

    #[test]
    fn the_windows_shell_names_chcp_by_path_or_runs_none() {
        // the shell starts in the session folder: `chcp` by bare name would be
        // looked up there first (a chcp.bat in a cloned repository)
        assert_eq!(
            term_shell_args(Some("C:\\Windows\\System32\\chcp.com")),
            ["/K", "C:\\Windows\\System32\\chcp.com 65001>nul"]
        );
        // no chcp.com known, or a path with a space (portable-pty would put its
        // own quotes around the whole argument): the code page is left alone
        assert_eq!(term_shell_args(None), ["/K"]);
        assert_eq!(term_shell_args(Some("D:\\Windows 11\\System32\\chcp.com")), ["/K"]);
        for args in [term_shell_args(None), term_shell_args(Some("C:\\Windows\\System32\\chcp.com"))] {
            assert!(!args.iter().any(|a| a == "chcp 65001>nul" || a.starts_with("chcp ")), "{args:?}");
        }
    }

    #[test]
    fn login_urls_survive_terminal_escapes() {
        // codex --device-auth colors its URL even when piped
        assert_eq!(
            extract_url("  \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m").as_deref(),
            Some("https://auth.openai.com/codex/device")
        );
        // OSC-8 hyperlink wrapper
        assert_eq!(
            extract_url("visit: \x1b]8;;https://x.test/a\x1b\\https://x.test/a\x1b]8;;\x1b\\ now").as_deref(),
            Some("https://x.test/a")
        );
        assert_eq!(extract_url("Go to: https://example.com/login?a=1&b=2.").as_deref(), Some("https://example.com/login?a=1&b=2"));
        // JSONC: comments go, `//` inside strings stays
        let v: serde_json::Value =
            serde_json::from_str(&strip_json_comments("// c\n{\"u\": \"https://a/b\" /* x */, \"n\": 1} // end")).unwrap();
        assert_eq!(v["u"], "https://a/b");
    }

    #[test]
    fn auto_title_is_short_and_clean() {
        assert_eq!(auto_title("Can you please refactor the auth middleware to use PKCE?"), "Refactor the auth middleware to use PKCE");
        assert_eq!(auto_title("lütfen login ekranındaki hatayı düzelt"), "Login ekranındaki hatayı düzelt");
        assert_eq!(auto_title("bana bir README yazar mısın"), "Bir README yazar mısın");
        assert_eq!(auto_title("ilk önce testleri çalıştır. Sonra hataları düzelt."), "İlk önce testleri çalıştır");
        assert_eq!(auto_title("```\ncode\n```\n# Fix the flaky CI test"), "Fix the flaky CI test");
        let long = auto_title("Migrate every component in the dashboard package from the legacy styling system to tailwind");
        assert!(long.chars().count() <= 53 && long.ends_with('…'), "{long}");
        assert_eq!(auto_title("   "), "New session");
        // a file, a path or a name in code keeps its case; a sentence doesn't
        assert_eq!(auto_title("hesap.py içinde bir hata var"), "hesap.py içinde bir hata var");
        assert_eq!(auto_title("src/lib/a.ts is slow"), "src/lib/a.ts is slow");
        assert_eq!(auto_title("useAttention renders twice"), "useAttention renders twice");
        assert_eq!(auto_title("hello, what is this?"), "Hello, what is this?");
        assert_eq!(auto_title("test."), "Test");
    }

    #[test]
    fn editor_keeps_line_breaks_and_refuses_legacy_encodings() {
        use super::{editable_file, with_line_breaks};
        // CRLF comes in as LF (what the textarea edits) and goes back as CRLF
        let f = editable_file(b"a\r\nb\r\nc").unwrap();
        assert_eq!(f.text, "a\nb\nc");
        assert!(f.crlf);
        assert_eq!(with_line_breaks(&f.text, f.crlf), "a\r\nb\r\nc");
        let f = editable_file("ş\nğ\n".as_bytes()).unwrap();
        assert!(!f.crlf);
        assert_eq!(with_line_breaks(&f.text, f.crlf), "ş\nğ\n");
        // mixed files take the majority style; no \r\r\n from CRLF input
        assert!(editable_file(b"a\r\nb\r\nc\nd").unwrap().crlf);
        assert!(!editable_file(b"a\r\nb\nc\nd").unwrap().crlf);
        assert_eq!(with_line_breaks("x\r\ny", true), "x\r\ny");
        // Windows-1254 "şğı" is not UTF-8 — refused, never decoded lossily
        assert_eq!(editable_file(&[0xFE, 0xF0, 0xFD, b'\n']).unwrap_err(), "editor:not-utf8");
        assert_eq!(editable_file(b"\x00\x01").unwrap_err(), "editor:binary");
        assert_eq!(editable_file(&vec![b'a'; 1_500_001]).unwrap_err(), "editor:too-large");
        // same bytes, same version; any change, another one
        assert_eq!(editable_file(b"x").unwrap().version, editable_file(b"x").unwrap().version);
        assert_ne!(editable_file(b"x").unwrap().version, editable_file(b"x\n").unwrap().version);
    }

    #[test]
    fn the_editor_reads_only_a_bounded_regular_file() {
        use super::{editable_file, read_regular, EDITOR_MAX};
        let dir = std::env::temp_dir().join(format!("renviel-readreg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let p = |n: &str| dir.join(n).to_string_lossy().to_string();
        std::fs::write(p("ok.txt"), "hi\n").unwrap();
        assert_eq!(editable_file(&read_regular(&p("ok.txt")).unwrap()).unwrap().text, "hi\n");
        // exactly the limit passes, one byte more is "too large" — and only that
        // many bytes were ever read
        std::fs::write(p("max.txt"), vec![b'a'; EDITOR_MAX as usize]).unwrap();
        assert!(editable_file(&read_regular(&p("max.txt")).unwrap()).is_ok());
        std::fs::write(p("big.txt"), vec![b'a'; EDITOR_MAX as usize * 3]).unwrap();
        let read = read_regular(&p("big.txt")).unwrap();
        assert_eq!(read.len() as u64, EDITOR_MAX + 1);
        assert_eq!(editable_file(&read).unwrap_err(), "editor:too-large");
        assert!(read_regular(&p("missing.txt")).is_err());
        assert_eq!(read_regular(&dir.to_string_lossy()).unwrap_err(), "editor:binary");
        #[cfg(unix)]
        {
            // an endless device behind an ordinary name, and a FIFO nobody writes to
            std::os::unix::fs::symlink("/dev/zero", dir.join("notes.txt")).unwrap();
            assert_eq!(read_regular(&p("notes.txt")).unwrap_err(), "editor:binary");
            let ok = std::process::Command::new("mkfifo").arg(dir.join("pipe")).status().unwrap();
            assert!(ok.success());
            assert_eq!(read_regular(&p("pipe")).unwrap_err(), "editor:binary");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rename_never_replaces_another_entry() {
        use super::rename_entry;
        let dir = std::env::temp_dir().join(format!("renviel-rename-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let p = |n: &str| dir.join(n).to_string_lossy().to_string();
        std::fs::write(dir.join("b.txt"), "b").unwrap();
        std::fs::write(dir.join("c.txt"), "c").unwrap();
        assert_eq!(rename_entry(p("b.txt"), p("c.txt")).unwrap_err(), "editor:exists");
        assert_eq!(std::fs::read_to_string(dir.join("c.txt")).unwrap(), "c");
        // a case-only rename: the same entry on a case-insensitive disk, a
        // new name on a case-sensitive one — either way it goes through
        rename_entry(p("b.txt"), p("B.txt")).unwrap();
        let names: Vec<String> =
            std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert!(names.contains(&"B.txt".to_string()), "{names:?}");
        assert_eq!(rename_entry(p("missing"), p("x")).unwrap_err(), "not found");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn editor_save_refuses_a_file_changed_on_disk() {
        use super::{read_file_t, write_file_t};
        let dir = std::env::temp_dir().join(format!("renviel-editor-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.txt");
        let p = path.to_string_lossy().to_string();
        std::fs::write(&path, "one\r\ntwo\r\n").unwrap();
        let loaded = read_file_t(p.clone()).unwrap();
        // the agent rewrites the file while the buffer is open
        std::fs::write(&path, "agent\r\n").unwrap();
        let err = write_file_t(p.clone(), "mine\n".into(), Some(true), Some(loaded.version.clone()), None, None).unwrap_err();
        assert_eq!(err, "editor:changed");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "agent\r\n");
        // confirmed overwrite (no `expected`) keeps the file's CRLF breaks
        let v = write_file_t(p.clone(), "mine\nsecond\n".into(), Some(true), None, None, None).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "mine\r\nsecond\r\n");
        // the returned version lets the next save go through unasked
        assert!(write_file_t(p.clone(), "again\n".into(), Some(true), Some(v), None, None).is_ok());
        // exports pass neither flag: bytes are written as given
        write_file_t(p.clone(), "raw\n".into(), None, None, None, None).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "raw\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A sandboxed agent (Codex workspace-write) cannot write outside its
    /// folder but can swap a file there for a link to one outside it: the
    /// person's save, even a confirmed "overwrite", must not follow it.
    #[test]
    fn editor_save_never_follows_a_link_swapped_in_after_the_read() {
        use super::{read_file_t, write_file_t};
        let base = std::env::temp_dir().join(format!("renviel-editor-swap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (ws, outside) = (base.join("ws"), base.join("outside"));
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let path = ws.join("notes.md");
        let p = path.to_string_lossy().to_string();
        std::fs::write(&path, "notes\n").unwrap();
        std::fs::write(outside.join("canary.txt"), "CANARY\n").unwrap();
        let loaded = read_file_t(p.clone()).unwrap();
        assert!(!loaded.real.is_empty());
        let real = Some(loaded.real.clone());
        // a plain save of the file that was read goes through
        let v = write_file_t(p.clone(), "notes 2\n".into(), Some(false), Some(loaded.version.clone()), None, real.clone()).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "notes 2\n");
        // the agent swaps it for a link to a file outside the folder
        std::fs::rename(&path, ws.join(".notes.bak")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("canary.txt"), &path).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_file(outside.join("canary.txt"), &path).is_err() {
            return; // no symlink privilege on this machine
        }
        let err = write_file_t(p.clone(), "mine\n".into(), Some(false), Some(v), None, real.clone()).unwrap_err();
        assert_eq!(err, "editor:moved");
        // the confirmed overwrite (no `expected`) is refused just the same
        let err = write_file_t(p.clone(), "mine\n".into(), Some(false), None, None, real.clone()).unwrap_err();
        assert_eq!(err, "editor:moved");
        assert_eq!(std::fs::read_to_string(outside.join("canary.txt")).unwrap(), "CANARY\n");
        // a file the person opened through a link of their own keeps saving
        // into the link's target
        let opened = read_file_t(p.clone()).unwrap();
        write_file_t(p.clone(), "via link\n".into(), Some(false), None, None, Some(opened.real)).unwrap();
        assert_eq!(std::fs::read_to_string(outside.join("canary.txt")).unwrap(), "via link\n");
        assert!(std::fs::symlink_metadata(&path).unwrap().file_type().is_symlink());
        // deleted since it was opened: saving makes it again, in the same place
        let loaded = read_file_t(ws.join(".notes.bak").to_string_lossy().to_string()).unwrap();
        std::fs::remove_file(ws.join(".notes.bak")).unwrap();
        let bak = ws.join(".notes.bak").to_string_lossy().to_string();
        write_file_t(bak, "again\n".into(), Some(false), None, None, Some(loaded.real)).unwrap();
        assert_eq!(std::fs::read_to_string(ws.join(".notes.bak")).unwrap(), "again\n");
        let _ = std::fs::remove_dir_all(&base);
    }

    /// The chat's branch chip: a session that hasn't begun moves onto its own
    /// branch (into the same sub-folder of the repository) and back; one that
    /// began, runs, belongs to a comparison or sits outside a repository
    /// stays where it is, and a branch with work in it isn't given back.
    #[test]
    fn a_session_that_has_not_started_moves_onto_its_own_branch_and_back() {
        use super::{move_session_worktree, new_session, RunEntry, RunningMap, SharedStore};
        use crate::gitops::{git, LOCAL};
        if !checkpoint::available() {
            return;
        }
        let tmp = std::env::temp_dir().join(format!("renviel-chip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let (repo, plain) = (tmp.join("repo"), tmp.join("plain"));
        let sub = repo.join("packages/app");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::create_dir_all(&plain).unwrap();
        let g = |dir: &std::path::Path, args: &[&str]| {
            let o = git(dir, args, LOCAL).unwrap();
            assert!(o.ok, "git {args:?}: {}", o.stderr);
            o.stdout
        };
        g(&repo, &["init", "-q", "-b", "main"]);
        g(&repo, &["config", "user.email", "t@example.com"]);
        g(&repo, &["config", "user.name", "T"]);
        std::fs::write(sub.join("a.txt"), "one\n").unwrap();
        g(&repo, &["add", "-A"]);
        g(&repo, &["commit", "-q", "-m", "first"]);

        let store: SharedStore = Default::default();
        let running: RunningMap = Default::default();
        let add = |dir: &std::path::Path| {
            let s = new_session("p".into(), dir.to_path_buf());
            store.lock().unwrap().sessions.insert(s.id.clone(), s.clone());
            s.id
        };
        let get = |id: &str| store.lock().unwrap().sessions.get(id).cloned().unwrap();

        let id = add(&sub);
        // on: the same sub-folder, now inside the worktree; the start folder is remembered
        let on = move_session_worktree(&store, &running, &id, true, "chip", None).unwrap();
        let wt = on.worktree.clone().expect("moved onto a branch");
        assert_eq!(wt.branch, "renviel/chip");
        assert_eq!(wt.origin.as_deref(), Some(sub.as_path()));
        assert!(on.workdir.ends_with("packages/app") && on.workdir.join("a.txt").is_file(), "{:?}", on.workdir);
        assert!(!on.workdir.starts_with(&repo), "the session works in the worktree, not the original folder");
        assert_eq!(get(&id).workdir, on.workdir);
        // asking again changes nothing (no second branch)
        let again = move_session_worktree(&store, &running, &id, true, "chip", None).unwrap();
        assert_eq!(again.workdir, on.workdir);
        assert!(!g(&repo, &["branch", "--list"]).contains("chip-2"));

        // work in the branch: an untracked file blocks giving it back, the folder stays
        let wt_root = on.workdir.parent().and_then(|p| p.parent()).unwrap().to_path_buf();
        std::fs::write(wt_root.join("notes.txt"), "x").unwrap();
        let err = move_session_worktree(&store, &running, &id, false, "", None).err().unwrap();
        assert!(err.contains("already has changes"), "{err}");
        assert!(get(&id).worktree.is_some() && wt_root.is_dir());
        std::fs::remove_file(wt_root.join("notes.txt")).unwrap();

        // off: back in the folder it started in, the empty branch and its folder gone
        let off = move_session_worktree(&store, &running, &id, false, "", None).unwrap();
        assert!(off.worktree.is_none());
        assert_eq!(off.workdir, sub);
        assert!(!wt_root.exists());
        assert!(!g(&repo, &["branch", "--list"]).contains("chip"));
        // and off again is a no-op
        assert!(move_session_worktree(&store, &running, &id, false, "", None).unwrap().worktree.is_none());
        // a new branch folder at the old one's path never takes what was
        // said about the old one (trust is kept by path)
        std::fs::create_dir_all(&wt_root).unwrap();
        crate::folder_trust::trust(&mut store.lock().unwrap().settings, &wt_root);
        std::fs::remove_dir(&wt_root).unwrap();
        let back = move_session_worktree(&store, &running, &id, true, "chip", None).unwrap();
        let back_root = back.workdir.parent().and_then(|p| p.parent()).unwrap().to_path_buf();
        assert_eq!(crate::folder_trust::stored_form(&back_root), crate::folder_trust::stored_form(&wt_root), "the same path again");
        assert!(store.lock().unwrap().settings.trusted_folders.is_empty(), "{:?}", store.lock().unwrap().settings.trusted_folders);
        assert!(move_session_worktree(&store, &running, &id, false, "", None).unwrap().worktree.is_none());

        // a plan made on a branch opens a new session in that same branch
        // folder; that one, not begun, gives the branch back with the chip's
        // ✕: it leaves the folder, which stays for the session that planned
        // (untouched though it is: a plan changes no file)
        let planner = add(&sub);
        let on = move_session_worktree(&store, &running, &planner, true, "plan", None).unwrap();
        let plan_root = on.workdir.parent().and_then(|p| p.parent()).unwrap().to_path_buf();
        assert!(checkpoint::snapshot(&on.workdir).is_some());
        let shadow = checkpoint::shadow_dir(&on.workdir);
        assert!(shadow.is_dir());
        let seeded = {
            let mut st = store.lock().unwrap();
            let src = st.sessions.get_mut(&planner).unwrap();
            src.messages.push(ChatMsg::new("user", "text", "plan the work"));
            let mut row = ChatMsg::new("plan", "text", "");
            row.detail = Some(r#"[{"text":"Do it","status":"pending"}]"#.into());
            src.messages.push(row);
            let s = crate::merge_back::plan_session(&src.clone(), 1, None).unwrap();
            st.sessions.insert(s.id.clone(), s.clone());
            s
        };
        assert_eq!(seeded.workdir, on.workdir);
        assert!(seeded.worktree.is_some());
        let left = move_session_worktree(&store, &running, &seeded.id, false, "", None).unwrap();
        assert!(left.worktree.is_none());
        assert_eq!(left.workdir, sub);
        assert!(plan_root.is_dir(), "the planner's folder stays");
        assert!(g(&repo, &["branch", "--list"]).contains("renviel/plan"), "and so does its branch");
        assert!(shadow.is_dir(), "and its shadow repo");
        assert_eq!(get(&planner).workdir, on.workdir);

        // a running turn, a message, a CLI thread, a comparison side: not movable
        let busy = add(&sub);
        running.lock().unwrap().insert(busy.clone(), RunEntry::start("p"));
        assert!(move_session_worktree(&store, &running, &busy, true, "x", None).is_err());
        running.lock().unwrap().remove(&busy);
        for tweak in [
            |s: &mut super::Session| s.messages.push(ChatMsg::new("user", "text", "hi")),
            |s: &mut super::Session| s.cli_session_id = Some("thread".into()),
            |s: &mut super::Session| s.compare = Some("group".into()),
        ] {
            let sid = add(&sub);
            tweak(store.lock().unwrap().sessions.get_mut(&sid).unwrap());
            let err = move_session_worktree(&store, &running, &sid, true, "x", None).err().unwrap();
            assert!(err.contains("hasn't started"), "{err}");
            assert!(get(&sid).worktree.is_none());
        }
        // a folder outside any repository
        let outside = add(&plain);
        assert!(move_session_worktree(&store, &running, &outside, true, "x", None).is_err());
        assert!(get(&outside).worktree.is_none() && get(&outside).workdir == plain);
        // none of the refusals left a branch behind
        assert!(!g(&repo, &["branch", "--list"]).contains("renviel/x"));

        // a hook of the repository's own: the chip is refused (and the session
        // stays where it is) until the person's dialog hands back the
        // fingerprint the refusal named
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let hook = repo.join(".git/hooks/post-checkout");
            std::fs::write(&hook, "#!/bin/sh\nexit 0\n").unwrap();
            std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
            let hooked = add(&sub);
            let err = move_session_worktree(&store, &running, &hooked, true, "hooked", None).err().unwrap();
            assert!(err.contains(crate::gitops::CONSENT_ERR), "{err}");
            assert!(get(&hooked).worktree.is_none() && get(&hooked).workdir == sub);
            let fp = crate::gitops::consent(&repo, crate::gitops::GitAction::Worktree).fingerprint;
            let ok = move_session_worktree(&store, &running, &hooked, true, "hooked", Some(&fp)).unwrap();
            assert_eq!(ok.worktree.map(|w| w.branch).as_deref(), Some("renviel/hooked"));
        }

        let _ = std::fs::remove_dir_all(&tmp);
        let _ = std::fs::remove_dir_all(checkpoint::shadow_dir(&sub));
    }

    /// The consent a sign-in carries is the version of the legal texts — a
    /// date — and nothing that could ride along in the sign-in URL.
    #[test]
    fn a_sign_in_consent_is_a_date_and_nothing_else() {
        use super::consent_version;
        assert_eq!(consent_version("2026-09-30"), Ok("2026-09-30"));
        for bad in ["", "yes", "2026-9-30", "2026-09-30&x=1", "2026/09/30", "20260930", "2026-09-3a", "2026-09-30 "] {
            assert!(consent_version(bad).is_err(), "{bad:?}");
        }
    }
}

#[cfg(test)]
mod session_html_tests {
    #[cfg(unix)]
    use super::session_file_path;
    use super::{read_file_bytes_t, read_regular, session_file_target, session_html_target};

    /// An agent's link opens a file only inside the
    /// session's folders, and a path on another machine is refused from its
    /// text (no lookup: on Windows that alone sends NTLM credentials)
    #[test]
    fn an_agents_file_link_stays_in_the_sessions_folders() {
        let base = std::env::temp_dir().join(format!("rv-file-{}", std::process::id()));
        let work = base.join("proj");
        let outside = base.join("elsewhere");
        for d in [&work, &outside] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(work.join("chart.png"), "x").unwrap();
        std::fs::write(outside.join("id_rsa"), "secret").unwrap();
        assert!(session_file_target("chart.png", &work, &[]).is_ok());
        assert!(session_file_target(&work.join("chart.png").to_string_lossy(), &work, &[]).is_ok());
        assert_eq!(session_file_target(&outside.join("id_rsa").to_string_lossy(), &work, &[]).unwrap_err(), "file:outside");
        assert_eq!(session_file_target("../elsewhere/id_rsa", &work, &[]).unwrap_err(), "file:outside");
        for remote in [
            "\\\\evil.example\\s\\chart.png",
            "//evil.example/s/chart.png",
            "/net/evil.example/x.png",
            "\\\\?\\UNC\\h\\s\\x",
            "\\??\\UNC\\h\\s\\x",
            "/.nofollow/System/Volumes/Data/home/x/a.csv",
            "/.resolve/1/System/Volumes/Data/home/x/a.csv",
        ] {
            assert_eq!(session_file_target(remote, &work, &[]).unwrap_err(), "file:remote", "{remote}");
            assert_eq!(session_html_target(remote, &work, &[]).unwrap_err(), "file:remote", "{remote}");
        }
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// A relative link that climbs out with `..` to the automounter
    /// is refused from its text too, not looked up first and
    /// found outside afterwards.
    #[cfg(not(target_os = "windows"))] // `/net` and `/home` are plain folders there
    #[test]
    fn a_relative_link_cant_climb_to_another_machine() {
        let base = std::env::temp_dir().join(format!("rv-climb-{}", std::process::id()));
        let work = base.join("proj");
        std::fs::create_dir_all(work.join("sub")).unwrap();
        std::fs::write(work.join("chart.png"), "x").unwrap();
        let up = "../".repeat(40);
        for remote in [
            format!("{up}net/evil.example/x.txt"),
            format!("{up}home/someone/x.txt"),
            format!("sub/{up}System/Volumes/Data/net/evil.example/x.html"),
            format!("{}/{up}Network/Servers/evil.example/x", work.to_string_lossy()),
        ] {
            assert_eq!(session_file_target(&remote, &work, &[]).unwrap_err(), "file:remote", "{remote}");
            assert_eq!(session_html_target(&remote, &work, &[]).unwrap_err(), "file:remote", "{remote}");
        }
        // `..` that stays inside is still a file of the session
        assert!(session_file_target("sub/../chart.png", &work, &[]).is_ok());
        assert_eq!(session_file_target(&format!("{up}etc/hosts"), &work, &[]).unwrap_err(), "file:outside");
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// A link through a linked folder and back up with `..` is the file the
    /// disk finds there, as it was before the climb check: the check reads the text, the lookup is the link's.
    #[cfg(unix)]
    #[test]
    fn dot_dot_after_a_linked_folder_is_the_disks_walk() {
        let base = std::env::temp_dir().join(format!("rv-linkdot-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let work = base.join("proj");
        std::fs::create_dir_all(work.join("sub/deep")).unwrap();
        std::fs::write(work.join("x.txt"), "top").unwrap();
        std::fs::write(work.join("sub/x.txt"), "sub").unwrap();
        std::os::unix::fs::symlink(work.join("sub/deep"), work.join("lnk")).unwrap();
        let real = session_file_target("lnk/../x.txt", &work, &[]).unwrap();
        assert_eq!(real, std::fs::canonicalize(work.join("sub/x.txt")).unwrap());
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// The editor's reads look the raw text up, so a path that passes the
    /// automounter on its way (`/net/<host>/../..`) or lands there after a
    /// link (`/Volumes/Macintosh HD/..` is `/`) is refused before any lookup.
    #[test]
    fn editor_reads_refuse_dot_dot_through_the_automounter() {
        for bad in [
            "/net/evil.example/../../Users/me/x.png",
            "/home/someone/../../Users/me/x",
            "/Volumes/Macintosh HD/../net/evil.example/x",
            "\\??\\UNC\\h\\s\\x",
            "/.nofollow/System/Volumes/Data/home/x",
            "/.vol/16777231/2/home/x",
        ] {
            assert_eq!(read_regular(bad).unwrap_err(), "file:remote", "{bad}");
            assert_eq!(read_file_bytes_t(bad.to_string()).err().as_deref(), Some("file:remote"), "{bad}");
        }
        // where a `..` lands after a link the text can't tell (macOS's
        // `/System/Cryptexes/App/../../..` is `/System/Volumes`): any `..` is
        // refused before the lookup, and a plain path still reads
        let base = std::env::temp_dir().join(format!("rv-dotdot-{}", std::process::id()));
        std::fs::create_dir_all(base.join("sub")).unwrap();
        std::fs::write(base.join("x.txt"), "x").unwrap();
        let up = base.join("sub").join("..").join("x.txt").to_string_lossy().into_owned();
        let mut all = vec![up.as_str()];
        if cfg!(not(target_os = "windows")) {
            all.extend(["/System/Cryptexes/App/../../../Data/home/someone/x", "/System/Cryptexes/OS/../../../Data/net/evil.example/x"]);
        }
        for bad in all {
            assert_eq!(read_regular(bad).unwrap_err(), "file:dot-dot", "{bad}");
            assert_eq!(read_file_bytes_t(bad.to_string()).err().as_deref(), Some("file:dot-dot"), "{bad}");
        }
        let plain = base.join("x.txt").to_string_lossy().into_owned();
        assert_eq!(read_regular(&plain).unwrap(), b"x");
        assert!(read_file_bytes_t(plain).is_ok());
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// A `..` after one of macOS's own links lands where the text can't say:
    /// `/System/Cryptexes/App` is `../../System/Volumes/Preboot/Cryptexes/App`,
    /// so three `..` from it are `/System/Volumes` and `…/Data/home` is the
    /// automounter. An agent's link is resolved one `..`
    /// at a time and refused before that lookup.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_link_climbing_out_of_a_system_link_is_judged_where_it_lands() {
        let work = std::env::temp_dir();
        for remote in [
            "/System/Cryptexes/App/../../../Data/home/someone/x.csv",
            "/System/Cryptexes/OS/../../../Data/net/evil.example/x.csv",
            "/System/Volumes/Preboot/../Data/home/someone/x.csv",
        ] {
            if std::path::Path::new(remote.split("/..").next().unwrap()).exists() {
                assert_eq!(session_file_path(remote, &work, &[]).unwrap_err(), "file:remote", "{remote}");
                assert_eq!(session_file_target(remote, &work, &[]).unwrap_err(), "file:remote", "{remote}");
            }
        }
    }

    /// A session folder on a share is walked from itself: its files and a
    /// `..` that stays inside it are found, a link that leaves and comes back
    /// (`../../evil/../share/x`) or any `..` out of it is refused.
    /// An in-memory disk: nothing above the share is asked about.
    #[cfg(unix)]
    #[test]
    fn a_detour_out_of_a_remote_session_folder_is_refused() {
        use crate::link_walk::{Fake, Recording};
        let work = std::path::Path::new("/net/fileserver/proj");
        let machine = crate::deep_link::Machine::with(&[], &[]);
        let disk = || {
            Recording::new(
                Fake::default()
                    .dir("/net/fileserver/proj")
                    .dir("/net/fileserver/proj/sub")
                    .file("/net/fileserver/proj/x.txt")
                    .file("/net/fileserver/proj/sub/x.txt"),
            )
        };
        for (ok, want) in [("x.txt", "x.txt"), ("sub/x.txt", "sub/x.txt"), ("sub/../x.txt", "x.txt")] {
            let found = super::session_walk(&mut disk(), ok, work, &[], &machine).unwrap();
            assert_eq!(found.path, work.join(want), "{ok}");
        }
        for detour in ["../../attacker.example/../fileserver/proj/x.txt", "../proj/x.txt"] {
            let mut d = disk();
            assert_eq!(super::session_walk(&mut d, detour, work, &[], &machine).err().as_deref(), Some("file:remote"), "{detour}");
            assert!(d.seen.iter().all(|p| p.starts_with(work)), "{detour}: {:?}", d.seen);
        }
    }

    /// A session folder the person reached through a link of their own to a
    /// mounted share (`~/proj` linked to `/Volumes/nas/proj`) is walked from
    /// its real folder, like a session folder named on the share (before,
    /// every file there was `file:remote`, the walk
    /// from `/` met the share's mount). Its files open named either way, a
    /// `..` out of it, a link inside it to another host and a sibling folder
    /// on the share stay refused, and no path under `/net` is asked about.
    #[cfg(unix)]
    #[test]
    fn a_session_folder_linked_to_a_share_is_walked_from_its_real_folder() {
        use crate::link_walk::{Fake, Recording};
        let work = std::path::Path::new("/Users/me/proj");
        let machine = crate::deep_link::Machine::with(&["/Volumes/nas"], &["nas"]);
        let disk = || {
            Recording::new(
                Fake::default()
                    .dir("/Users")
                    .dir("/Users/me")
                    .dir("/Users/me/local")
                    .file("/Users/me/local/y.txt")
                    .link("/Users/me/proj", "/Volumes/nas/proj")
                    .link("/Users/me/data", "../me/local")
                    .dir("/Volumes")
                    .dir("/Volumes/nas")
                    .dir("/Volumes/nas/proj")
                    .dir("/Volumes/nas/proj/sub")
                    .dir("/Volumes/nas/other")
                    .file("/Volumes/nas/other/x.txt")
                    .file("/Volumes/nas/proj/x.txt")
                    .file("/Volumes/nas/proj/sub/x.txt")
                    .link("/Volumes/nas/proj/evil", "/net/evil.example/x")
                    .link("/Volumes/nas/proj/up", "../other/x.txt"),
            )
        };
        let share = std::path::Path::new("/Volumes/nas/proj");
        for (ok, want) in [
            ("x.txt", "x.txt"),
            ("sub/x.txt", "sub/x.txt"),
            ("sub/../x.txt", "x.txt"),
            ("/Users/me/proj/sub/x.txt", "sub/x.txt"),
            ("/Volumes/nas/proj/x.txt", "x.txt"),
        ] {
            let found = super::session_walk(&mut disk(), ok, work, &[], &machine).unwrap_or_else(|e| panic!("{ok}: {e}"));
            assert_eq!(found.path, share.join(want), "{ok}");
        }
        for bad in ["evil", "up", "../proj/x.txt", "/Volumes/nas/other/x.txt"] {
            let mut d = disk();
            assert_eq!(super::session_walk(&mut d, bad, work, &[], &machine).err().as_deref(), Some("file:remote"), "{bad}");
            assert!(!d.asked_under("/net") && !d.asked_under("/Volumes/nas/other"), "{bad}: {:?}", d.seen);
        }
        // an extra folder linked to the share: the same, from its own real folder
        let found = super::session_walk(&mut disk(), "/Users/me/proj/sub/x.txt", std::path::Path::new("/Users/me/local"), &[std::path::PathBuf::from("/Users/me/proj")], &machine).unwrap();
        assert_eq!(found.path, share.join("sub/x.txt"));
        // a session folder linked to a local folder is walked from `/` as before:
        // its real folder is never asked for
        let mut d = disk();
        let data = std::path::Path::new("/Users/me/data");
        assert_eq!(super::session_walk(&mut d, "y.txt", data, &[], &machine).unwrap().path, std::path::PathBuf::from("/Users/me/local/y.txt"));
        assert!(d.reals.is_empty(), "{:?}", d.reals);
    }

    /// The same on the real disk: a session folder that is a symlink to a
    /// folder the mount table lists as a network mount (a temp folder stands
    /// in for `/Volumes/nas`) opens its files, through the link and by the
    /// real path, and the file is inside the session (`session_file_inside`).
    #[cfg(unix)]
    #[test]
    fn a_real_session_folder_linked_to_a_mount_opens_its_files() {
        let base = std::env::temp_dir().join(format!("rv-linkedshare-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("share/proj/sub")).unwrap();
        std::fs::create_dir_all(base.join("home")).unwrap();
        std::fs::write(base.join("share/proj/sub/x.txt"), "x").unwrap();
        let mount = std::fs::canonicalize(base.join("share")).unwrap();
        let work = base.join("home/proj");
        std::os::unix::fs::symlink(mount.join("proj"), &work).unwrap();
        std::os::unix::fs::symlink("/net/evil.example/x", mount.join("proj/evil")).unwrap();
        let mount_s = mount.to_string_lossy().into_owned();
        let machine = crate::deep_link::Machine::with(&[mount_s.as_str()], &[]);
        let want = mount.join("proj/sub/x.txt");
        let by_real = want.to_string_lossy().into_owned();
        for path in ["sub/x.txt", "sub/../sub/x.txt", by_real.as_str()] {
            let found = super::session_walk(&mut crate::link_walk::Real, path, &work, &[], &machine).unwrap_or_else(|e| panic!("{path}: {e}"));
            assert_eq!(super::session_file_inside(&found, &work, &[]).unwrap(), want, "{path}");
        }
        let mut d = crate::link_walk::Recording::new(crate::link_walk::Real);
        assert_eq!(super::session_walk(&mut d, "evil", &work, &[], &machine).err().as_deref(), Some("file:remote"));
        assert!(!d.asked_under("/net"), "{:?}", d.seen);
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// The editor's walk takes the same second start (`walk_chosen`): a
    /// project folder of a session linked into the automounter
    /// (`/net/fileserver/proj`) opens its files, while a link in it to
    /// another host stays refused unasked, a path in no session's folder is
    /// refused as before, and the session's folders are never asked for
    /// when the first walk passes (they are not even listed).
    #[cfg(unix)]
    #[test]
    fn the_editor_walks_a_linked_session_folder_from_its_real_folder() {
        use crate::link_walk::{Fake, Recording, Stop};
        let machine = crate::deep_link::Machine::with(&[], &[]);
        let off = |q: &std::path::Path| machine.off(&q.to_string_lossy());
        let disk = || {
            Recording::new(
                Fake::default()
                    .dir("/Users")
                    .dir("/Users/me")
                    .link("/Users/me/proj", "/net/fileserver/proj")
                    .link("/Users/me/stray", "/net/fileserver/proj")
                    .dir("/net/fileserver/proj")
                    .file("/net/fileserver/proj/x.txt")
                    .link("/net/fileserver/proj/evil", "/net/evil.example/x"),
            )
        };
        let chosen = || vec![std::path::PathBuf::from("/Users/me/proj")];
        let p = std::path::Path::new;
        let found = super::walk_chosen(&mut disk(), p("/Users/me/proj/x.txt"), None, &chosen, &off).unwrap();
        assert_eq!(found.path, p("/net/fileserver/proj/x.txt"));
        let mut d = disk();
        assert!(matches!(super::walk_chosen(&mut d, p("/Users/me/proj/evil"), None, &chosen, &off), Err(Stop::Remote)));
        assert!(!d.asked_under("/net/evil.example"), "{:?}", d.seen);
        // not a session's folder: refused, its link never followed
        let mut d = disk();
        assert!(matches!(super::walk_chosen(&mut d, p("/Users/me/stray/x.txt"), None, &chosen, &off), Err(Stop::Remote)));
        assert!(!d.asked_under("/net") && !d.reals.iter().any(|r| r == p("/Users/me/stray")), "{:?}", d.seen);
        assert!(matches!(super::walk_chosen(&mut disk(), p("/Users/me/proj/x.txt"), None, &Vec::new, &off), Err(Stop::Remote)));
        // a plain read never lists the sessions' folders
        let base = std::env::temp_dir().join(format!("rv-chosenlazy-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        std::fs::write(base.join("x.txt"), "x").unwrap();
        let plain = base.join("x.txt").to_string_lossy().into_owned();
        let never = || -> Vec<std::path::PathBuf> { panic!("the sessions' folders were listed") };
        assert_eq!(super::file_bytes(&plain, &never).unwrap(), b"x");
        assert_eq!(super::read_file_in(&plain, &never).unwrap().text, "x");
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// Windows: `C:\proj` a symlink to `\\nas\share\proj` is walked from the
    /// share folder (typechecked on the Mac by `check-windows.sh`).
    #[cfg(target_os = "windows")]
    #[test]
    fn a_windows_session_folder_linked_to_a_share_is_walked_from_it() {
        use crate::link_walk::{Fake, Recording};
        let machine = crate::deep_link::Machine::with(&[], &[]);
        let disk = || {
            Recording::new(
                Fake::default()
                    .link(r"C:\proj", r"\\nas\share\proj")
                    .dir(r"\\nas\share\proj")
                    .file(r"\\nas\share\proj\x.txt")
                    .link(r"\\nas\share\proj\evil", r"\\evil.example\s\x"),
            )
        };
        let work = std::path::Path::new(r"C:\proj");
        let found = super::session_walk(&mut disk(), "x.txt", work, &[], &machine).unwrap();
        assert_eq!(found.path, std::path::PathBuf::from(r"\\nas\share\proj\x.txt"));
        let mut d = disk();
        assert_eq!(super::session_walk(&mut d, "evil", work, &[], &machine).err().as_deref(), Some("file:remote"));
        assert!(!d.seen.iter().any(|p| p.to_string_lossy().contains("evil.example")), "{:?}", d.seen);
    }

    /// `..` is taken where the disk takes it, from the real folder reached:
    /// the result has no `..` left, a missing part is `file:missing`, and
    /// many `..` cost no lookup of their own (no limit on them any more).
    #[cfg(unix)]
    #[test]
    fn an_agents_link_is_resolved_one_dot_dot_at_a_time() {
        let base = std::env::temp_dir().join(format!("rv-climbstep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let work = base.join("proj");
        std::fs::create_dir_all(work.join("sub")).unwrap();
        std::fs::write(work.join("x.txt"), "x").unwrap();
        let got = session_file_path("sub/../x.txt", &work, &[]).unwrap();
        assert!(!got.components().any(|c| matches!(c, std::path::Component::ParentDir)), "{got:?}");
        assert_eq!(std::fs::canonicalize(&got).unwrap(), std::fs::canonicalize(work.join("x.txt")).unwrap());
        assert_eq!(session_file_path("nope/../x.txt", &work, &[]).unwrap_err(), "file:missing");
        let many = format!("{}x.txt", "sub/../".repeat(65));
        assert_eq!(std::fs::canonicalize(session_file_path(&many, &work, &[]).unwrap()).unwrap(), std::fs::canonicalize(work.join("x.txt")).unwrap());
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// A symlink in the session's folder to another machine (the file
    /// itself, a folder on the way, a folder before a `..`, a relative link
    /// that climbs there, a mounted share) is refused as `file:remote` before
    /// that path is asked about: every lookup the walk
    /// makes is written down, and none is there. The editor's reads, a chat
    /// link and the real disk say the same (before: `canonicalize` /
    /// `metadata` followed the link first and answered "missing").
    #[cfg(unix)]
    #[test]
    fn a_symlink_to_another_machine_is_refused_before_it_is_followed() {
        use crate::link_walk::{Real, Recording};
        let base = std::env::temp_dir().join(format!("rv-symremote-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let work = base.join("proj");
        std::fs::create_dir_all(work.join("sub")).unwrap();
        std::fs::write(work.join("sub/x.csv"), "x").unwrap();
        let ln = |to: &str, at: &str| std::os::unix::fs::symlink(to, work.join(at)).unwrap();
        ln("/net/evil.example/x.csv", "data.csv");
        ln("/net/evil.example/share", "share");
        ln(&format!("{}net/evil.example", "../".repeat(30)), "climb");
        ln("/home/someone", "home");
        ln("/Volumes/nas/proj", "nas");
        let machine = crate::deep_link::Machine::with(&["/Volumes/nas"], &["nas"]);
        for (path, under) in [
            ("data.csv", "/net"),
            ("share/x.csv", "/net"),
            ("share/../sub/x.csv", "/net"),
            ("climb/x.csv", "/net"),
            ("home/x.csv", "/home"),
            ("nas/x.csv", "/Volumes/nas"),
        ] {
            let mut disk = Recording::new(Real);
            assert_eq!(super::session_walk(&mut disk, path, &work, &[], &machine).err().as_deref(), Some("file:remote"), "{path}");
            assert!(!disk.asked_under(under), "{path}: {:?}", disk.seen);
        }
        for path in ["data.csv", "share/x.csv", "share/../sub/x.csv", "climb/x.csv", "home/x.csv"] {
            assert_eq!(session_file_target(path, &work, &[]).unwrap_err(), "file:remote", "{path}");
            let abs = work.join(path).to_string_lossy().into_owned();
            if !path.contains("..") {
                assert_eq!(read_regular(&abs).unwrap_err(), "file:remote", "{path}");
                assert_eq!(read_file_bytes_t(abs.clone()).err().as_deref(), Some("file:remote"), "{path}");
                assert_eq!(super::editor_target(std::path::Path::new(&abs)), None, "{path}");
            }
        }
        // a link that stays here still reads, by its real path
        ln("sub/x.csv", "here.csv");
        let here = work.join("here.csv").to_string_lossy().into_owned();
        assert_eq!(read_regular(&here).unwrap(), b"x");
        assert_eq!(super::editor_target(std::path::Path::new(&here)), Some(std::fs::canonicalize(work.join("sub/x.csv")).unwrap()));
        assert_eq!(session_file_target("here.csv", &work, &[]).unwrap(), std::fs::canonicalize(work.join("sub/x.csv")).unwrap());
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// The real automounter (macOS `/home` is `auto_home`; `/net` when an
    /// admin turned `-hosts` on): a link to it is refused and the mount table
    /// gains nothing for that name. Run by hand:
    /// `cargo test real_automounter -- --ignored`.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn real_automounter_is_never_asked_about_a_linked_folder() {
        let name = format!("renviel-probe-{}", std::process::id());
        let base = std::env::temp_dir().join(format!("rv-automount-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        std::os::unix::fs::symlink(format!("/home/{name}"), base.join("home")).unwrap();
        std::os::unix::fs::symlink(format!("/net/{name}.invalid"), base.join("net")).unwrap();
        let started = std::time::Instant::now();
        for path in ["home/x.csv", "net/x.csv"] {
            assert_eq!(session_file_target(path, &base, &[]).unwrap_err(), "file:remote", "{path}");
            let abs = base.join(path).to_string_lossy().into_owned();
            assert_eq!(read_regular(&abs).unwrap_err(), "file:remote", "{path}");
            assert_eq!(crate::visuals::read_data_files(&[path.to_string()], &base, &[]).unwrap_err(), format!("{path}: file:remote"));
        }
        assert!(started.elapsed() < std::time::Duration::from_secs(2), "{:?}", started.elapsed());
        let table = std::process::Command::new("/sbin/mount").output().unwrap();
        assert!(!String::from_utf8_lossy(&table.stdout).contains(&name));
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn only_html_inside_the_sessions_folders_opens() {
        let base = std::env::temp_dir().join(format!("rv-html-{}", std::process::id()));
        let work = base.join("proj");
        let extra = base.join("other");
        let outside = base.join("elsewhere");
        for d in [&work, &extra, &outside] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(work.join("index.html"), "<p>").unwrap();
        std::fs::write(work.join("chart.svg"), "<svg/>").unwrap();
        std::fs::write(extra.join("page.htm"), "<p>").unwrap();
        std::fs::write(outside.join("x.html"), "<p>").unwrap();
        let ex = vec![extra.clone()];
        assert!(session_html_target("index.html", &work, &ex).is_ok());
        assert!(session_html_target(&extra.join("page.htm").to_string_lossy(), &work, &ex).is_ok());
        assert_eq!(session_html_target("chart.svg", &work, &ex).unwrap_err(), "file:not-html");
        assert_eq!(session_html_target("../elsewhere/x.html", &work, &ex).unwrap_err(), "file:outside");
        assert_eq!(session_html_target("nope.html", &work, &ex).unwrap_err(), "file:missing");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.join("x.html"), work.join("link.html")).unwrap();
            assert_eq!(session_html_target("link.html", &work, &ex).unwrap_err(), "file:outside");
        }
        std::fs::remove_dir_all(&base).unwrap();
    }
}

/// a batch goes out after this long with nothing new (a typed key's echo
/// waits no longer)…
const TERM_IDLE: std::time::Duration = std::time::Duration::from_millis(2);
/// …or this long after its first piece while output keeps coming, or at this size
const TERM_WINDOW: std::time::Duration = std::time::Duration::from_millis(8);
const TERM_BATCH: usize = 64 * 1024;

/// Hands `send` the pieces from `rx` joined into batches; returns when the
/// reading end is gone (everything read was sent).
fn coalesce_reads(rx: &std::sync::mpsc::Receiver<Vec<u8>>, mut send: impl FnMut(Vec<u8>)) {
    use std::sync::mpsc::RecvTimeoutError;
    while let Ok(mut batch) = rx.recv() {
        let until = std::time::Instant::now() + TERM_WINDOW;
        let mut gone = false;
        while batch.len() < TERM_BATCH {
            let left = until.saturating_duration_since(std::time::Instant::now());
            if left.is_zero() {
                break;
            }
            match rx.recv_timeout(left.min(TERM_IDLE)) {
                Ok(more) => batch.extend_from_slice(&more),
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => {
                    gone = true;
                    break;
                }
            }
        }
        send(batch);
        if gone {
            return;
        }
    }
}

#[cfg(test)]
mod term_batches {
    /// A flood of small reads goes out in few batches, nothing lost, and
    /// a lone piece without waiting for more
    #[test]
    fn terminal_reads_go_out_in_batches() {
        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        let feeder = std::thread::spawn(move || {
            for i in 0..20_000u32 {
                tx.send(format!("{i}\n").into_bytes()).unwrap();
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
            tx.send(b"$ ".to_vec()).unwrap();
        });
        let mut batches: Vec<(std::time::Instant, Vec<u8>)> = Vec::new();
        super::coalesce_reads(&rx, |b| batches.push((std::time::Instant::now(), b)));
        feeder.join().unwrap();
        let all: Vec<u8> = batches.iter().flat_map(|(_, b)| b.clone()).collect();
        let want: String = (0..20_000u32).map(|i| format!("{i}\n")).collect::<String>() + "$ ";
        assert_eq!(String::from_utf8(all).unwrap(), want, "every byte, in order");
        assert!(batches.len() < 200, "{} batches for 20,000 reads", batches.len());
        assert_eq!(batches.last().unwrap().1, b"$ ".to_vec(), "the prompt after a pause is its own batch");
    }
}

#[cfg(test)]
mod term_bench {
    /// How many reads (= `term-output` events) a fast command makes
    #[cfg(not(target_os = "windows"))]
    #[test]
    #[ignore]
    fn bench_pty_reads() {
        use std::io::Read;
        let pair = portable_pty::native_pty_system().openpty(super::pty_size(Some(120), Some(40))).unwrap();
        let mut cmd = portable_pty::CommandBuilder::new("seq");
        cmd.args(["1", "200000"]);
        let _child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut r = pair.master.try_clone_reader().unwrap();
        let mut buf = [0u8; 8192];
        let (mut reads, mut bytes) = (0, 0);
        let t = std::time::Instant::now();
        while let Ok(n) = r.read(&mut buf) {
            if n == 0 {
                break;
            }
            reads += 1;
            bytes += n;
        }
        println!("seq 1 200000 in a pty: {reads} reads, {bytes} bytes, {:?}", t.elapsed());
        // the same through the batching the terminal uses
        let pair = portable_pty::native_pty_system().openpty(super::pty_size(Some(120), Some(40))).unwrap();
        let mut cmd = portable_pty::CommandBuilder::new("seq");
        cmd.args(["1", "200000"]);
        let _child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut r = pair.master.try_clone_reader().unwrap();
        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            while let Ok(n) = r.read(&mut buf) {
                if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        let (mut events, mut total) = (0, 0);
        super::coalesce_reads(&rx, |b| {
            events += 1;
            total += b.len();
        });
        println!("batched: {events} events, {total} bytes");
    }
}

#[cfg(test)]
mod file_rank_bench {
    /// lows: one @-mention keystroke over a 30,000-file index
    #[test]
    #[ignore]
    fn bench_rank_files() {
        let all: Vec<String> = (0..30_000).map(|i| format!("src/Module{}/Sub{}/File_{i}.tsx", i % 97, i % 13)).collect();
        let t = std::time::Instant::now();
        let copy = all.clone();
        let clone = t.elapsed();
        let t = std::time::Instant::now();
        let r = super::rank_files(&copy, "fil12", 30);
        println!("30,000 paths: clone {clone:?}, rank {:?} ({} hits)", t.elapsed(), r.len());
        let lower: Vec<String> = all.iter().map(|p| p.to_lowercase()).collect();
        let t = std::time::Instant::now();
        let r2 = super::rank_files_in(&all, &lower, "fil12", 30);
        println!("now (shared, lowercased once): rank {:?}", t.elapsed());
        assert_eq!(r, r2);
    }
}
