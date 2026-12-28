//! The verification gate: a command the person set up for a project (`npm
//! test`, `cargo test`, `pytest -q`) that RENVIEL runs after the agent's turn,
//! not the model. Its exit code decides, so "done" no longer rests on the
//! agent's word, and a loop can stop on something a machine checked
//! (src/lib/goal-loop.ts).
//!
//! The command text is never taken from the webview: it is read from
//! `Settings.checks` here, by session id (`config_for`), and every command
//! below takes only a session id. It runs in the session's folder through the
//! OS shell (`/bin/sh -c`, `%COMSPEC% /D /S /C`), in its own process group,
//! with a null stdin (a command that reads input ends instead of hanging),
//! stdout and stderr on ONE pipe (so they interleave as the command wrote
//! them), a ten-minute limit and only the last part of the output kept.
//! Stop reaches it like it reaches a CLI: the run entry holds its pid.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, State};

use crate::model::{ChatMsg, Provider, Session, Settings, StreamEvent};
use crate::{emit_event, now, AppState, RunEntry, RunGuard, RunningMap, SharedStore};

/// what a failed (or timed out) check keeps of its output: the last ~20 KB
pub const TAIL_BYTES: usize = 20_000;
/// a passing check keeps less on the turn — its numbers ("12 passed") are at
/// the end, and every turn of a long session carries one
pub const PASS_TAIL_BYTES: usize = 2_000;
/// longer than this and the command is stopped
pub const TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// raw output held while the command runs (trimmed at twice this): the
/// cleanup below (colours, progress bars) shrinks it, so more than `TAIL_BYTES`
const RAW_KEEP: usize = 256 * 1024;
/// how long the output may stay open after the command itself ended — a
/// server the test script left running holds it until it is stopped
const DRAIN_GRACE: Duration = Duration::from_millis(1500);
/// the line a tail starts with when earlier output was cut away
pub const CUT_NOTE: &str = "[earlier output cut]";

/// One project's check (Settings → `checks`, filed under `repo_key`).
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug, Default)]
pub struct ProjectCheck {
    pub command: String,
    /// run it after every turn of a session in this project (off by default:
    /// tests can be heavy and the person decides)
    #[serde(default)]
    pub auto: bool,
}

/// What one run of a check came to — kept on the turn it checked
/// (`TurnMeta.check`).
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug, Default)]
pub struct CheckResult {
    pub command: String,
    /// the exit code was 0 and it did not time out
    pub ok: bool,
    /// the exit code; None = it has none (ended by a signal, timed out,
    /// never started)
    #[serde(default)]
    pub code: Option<i32>,
    /// how long it ran (ms)
    #[serde(default)]
    pub ms: u64,
    /// the end of stdout + stderr, colours stripped; the first line says when
    /// earlier output was cut (`CUT_NOTE`)
    #[serde(default)]
    pub tail: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub timed_out: bool,
    /// it never started (no such folder, no shell): the OS's words
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Renviel did not run it by itself, and why: "asks" = the account's mode
    /// confirms each action (Claude "Ask", Codex "Supervised"), so the files
    /// the agent just wrote are not run without a person's click. `ok` is
    /// false and nothing ran; the manual "Run the check" is the way.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skipped: Option<String>,
}

/// `CheckResult.skipped` of a check an approval-gated mode held back
pub const SKIPPED_ASKS: &str = "asks";

/* ------------------------------------------------------------ the config */

/// The folder a session's check is filed under: its own `workdir`, or — for a
/// session on its own branch — the folder it was started in (`worktree.origin`,
/// else the repository), so a check set on the main checkout also serves its
/// branch sessions. Mirror of src/lib/check.ts `checkKey`.
pub fn repo_key(s: &Session) -> String {
    let p = match &s.worktree {
        Some(w) => w.origin.as_ref().unwrap_or(&w.repo),
        None => &s.workdir,
    };
    p.to_string_lossy().into_owned()
}

fn windows_like(p: &str) -> bool {
    let b = p.as_bytes();
    p.starts_with("\\\\") || (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':')
}

/// A path as it is compared: no trailing separators, and a Windows path
/// ignores case and the kind of slash. Mirror of src/lib/check.ts `normPath`.
pub fn norm_path(p: &str) -> String {
    let t = p.trim();
    let mut s = t.trim_end_matches(['/', '\\']);
    if s.is_empty() && !t.is_empty() {
        s = &t[..1];
    }
    if windows_like(s) {
        s.replace('/', "\\").to_lowercase()
    } else {
        s.to_string()
    }
}

/// The check filed under `key` — the same folder spelled another way counts.
pub fn find<'a>(checks: &'a HashMap<String, ProjectCheck>, key: &str) -> Option<&'a ProjectCheck> {
    checks.get(key).or_else(|| {
        let want = norm_path(key);
        checks.iter().find(|(k, _)| norm_path(k) == want).map(|(_, c)| c)
    })
}

/// The check of the session's project, if one is set. A blank command (a
/// hand-edited settings file) is no check: it would "pass" without running anything.
pub fn config_for(settings: &Settings, s: &Session) -> Option<ProjectCheck> {
    find(&settings.checks, &repo_key(s)).filter(|c| !c.command.trim().is_empty()).cloned()
}

/// Several lines are several commands, one after the other in one shell (a
/// failing one stops the rest — the same rule as the quick actions' setup).
fn one_line(cmd: &str) -> String {
    cmd.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" && ")
}

/// What `update_settings` keeps of the map: trimmed commands on one line, no
/// entry without a folder or a command, one entry per folder.
pub fn clean(checks: &mut HashMap<String, ProjectCheck>) {
    let mut all: Vec<(String, ProjectCheck)> = std::mem::take(checks).into_iter().collect();
    all.sort_by(|a, b| a.0.cmp(&b.0));
    let mut seen: HashMap<String, String> = HashMap::new();
    for (k, mut c) in all {
        c.command = one_line(&c.command);
        let k = k.trim().to_string();
        if k.is_empty() || c.command.is_empty() {
            continue;
        }
        if let Some(prev) = seen.insert(norm_path(&k), k.clone()) {
            checks.remove(&prev);
        }
        checks.insert(k, c);
    }
}

/// What follows a turn: its check runs, it is held back by the mode, or nothing.
#[derive(Debug, Clone, PartialEq)]
pub enum Due {
    Run(String),
    /// the check was wanted (`auto` / a loop) but the mode confirms each
    /// action: Renviel does not start it, the person's click does
    Held(String),
    No,
}

/// The person sees each command of this mode before it runs.
fn confirms_commands(provider: Provider, perm: &str) -> bool {
    crate::automations::asks_for_approval(provider, perm) || (provider == Provider::Grok && perm == "edits")
}

/// Whether a turn is followed by its check, and which command: the project's
/// check when it runs by itself (`auto`) or a goal loop forced it (`forced`),
/// and only for a session that can change files at all (a read-only mode
/// can't, so there is nothing to check).
///
/// `gated` = the account's mode confirms each action (`automations::
/// asks_for_approval`: Claude "Ask", Codex "Supervised"), or its commands
/// alone (Grok Build's Accept edits, [`confirms_commands`]). There the person
/// approved each edit card (or a standing "allow edits") but never the
/// COMMAND, and a check runs whatever the agent wrote this turn (package.json
/// scripts, test files, a Makefile, conftest.py), with Renviel's own shell and
/// no card. So Renviel does not start it there, however the box is ticked:
/// the manual "Run the check" stays. Claude's "Accept edits" and the unrestricted modes
/// keep the automatic run (the dialog says what the command runs over).
pub fn decide(cfg: Option<&ProjectCheck>, forced: bool, read_only: bool, gated: bool) -> Due {
    let Some(c) = cfg else { return Due::No };
    if read_only || c.command.trim().is_empty() || !(c.auto || forced) {
        return Due::No;
    }
    let command = c.command.trim().to_string();
    if gated {
        Due::Held(command)
    } else {
        Due::Run(command)
    }
}

/// The command a turn is followed by when nothing holds it back.
#[cfg(test)]
pub fn wanted(cfg: Option<&ProjectCheck>, forced: bool, read_only: bool) -> Option<String> {
    match decide(cfg, forced, read_only, false) {
        Due::Run(c) => Some(c),
        _ => None,
    }
}

/// What follows a turn of `session`, read from the settings as they are NOW
/// (a check set up while the turn ran still counts).
pub fn due(store: &SharedStore, session: &Session, provider: Provider) -> Due {
    let st = store.lock().unwrap();
    let perm = st.settings.permission(provider);
    let read_only = provider.is_read_only_perm(perm) || session.only_reads(provider);
    decide(
        config_for(&st.settings, session).as_ref(),
        is_forced(&session.id),
        read_only,
        confirms_commands(provider, perm),
    )
}

/* ---------------------------------------------------- loops force a check */

/// Sessions a goal loop wants checked after every turn, whatever `auto` says.
/// In memory only, like the loop itself: a restarted window clears it
/// (`clear_forced_checks`) at the same moment the loop's own state is gone.
static FORCED: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn forced_list() -> std::sync::MutexGuard<'static, Vec<String>> {
    FORCED.lock().unwrap_or_else(|e| e.into_inner())
}

/// The session is gone: its goal loop's forced check goes too.
pub fn forget_session(session_id: &str) {
    set_forced(session_id, false);
}

pub fn is_forced(session_id: &str) -> bool {
    forced_list().iter().any(|s| s == session_id)
}

fn set_forced(session_id: &str, on: bool) {
    let mut l = forced_list();
    l.retain(|s| s != session_id);
    if on {
        l.push(session_id.to_string());
    }
}

/// A goal loop starts (`on`) or ends for this session: its check runs after
/// every turn until it ends. Refused when the loop could not run on this
/// session: no check is set, the account is for a person's interactive use
/// only (every turn of a loop would be sent without one), the mode can't
/// change files, or it confirms each action (the check is never started there).
#[tauri::command(async)]
pub fn set_check_forced(session_id: String, on: bool, state: State<AppState>) -> Result<(), String> {
    if !on {
        set_forced(&session_id, false);
        return Ok(());
    }
    // (the account's auth files are read outside the store lock)
    let (profile, settings, session) = {
        let st = state.store.lock().unwrap();
        let s = st.sessions.get(&session_id).ok_or("session not found")?;
        let p = st.profile(&s.profile_id).ok_or("this session's account was removed")?;
        (p, st.settings.clone(), s.clone())
    };
    if config_for(&settings, &session).is_none() {
        return Err("check:none".into());
    }
    if crate::interactive_only(&profile) {
        return Err("check:interactive".into());
    }
    if profile.provider.is_read_only_perm(settings.permission(profile.provider)) || session.only_reads(profile.provider) {
        return Err("check:read-only".into());
    }
    // the check would never be started there (see `decide`): the loop would have nothing to stop on
    if confirms_commands(profile.provider, settings.permission(profile.provider)) {
        return Err("check:asks".into());
    }
    set_forced(&session_id, true);
    Ok(())
}

/// A window that (re)starts has no goal loop: nothing stays forced.
#[tauri::command]
pub fn clear_forced_checks() {
    forced_list().clear();
}

/* ------------------------------------------------------------- the output */

/// The newest output kept while the command runs.
#[derive(Default)]
struct Capture {
    buf: Vec<u8>,
    /// bytes already dropped from the front
    dropped: u64,
}

impl Capture {
    fn push(&mut self, chunk: &[u8]) {
        self.buf.extend_from_slice(chunk);
        if self.buf.len() > 2 * RAW_KEEP {
            let cut = self.buf.len() - RAW_KEEP;
            self.buf.drain(..cut);
            self.dropped += cut as u64;
        }
    }
}

/// Plain text out of what a terminal program printed: no colour / link
/// escapes, one `\n` per line, a progress bar that redraws one line with `\r`
/// reduced to its last state, no other control characters.
pub fn clean_output(text: &str) -> String {
    let text = crate::strip_ansi(text);
    let mut out = String::with_capacity(text.len());
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            out.push('\n');
        }
        let line = line.strip_suffix('\r').unwrap_or(line);
        let line = line.rsplit('\r').find(|seg| !seg.is_empty()).unwrap_or("");
        out.extend(line.chars().filter(|c| *c == '\t' || !c.is_control()));
    }
    out.trim_end().to_string()
}

/// The last `cap` bytes of `text`, starting at a line start, with `CUT_NOTE`
/// first when anything was cut (`earlier` = output already dropped before).
pub fn cut_tail(text: &str, cap: usize, earlier: bool) -> String {
    // text that was cut before keeps its note — once
    let (text, noted) = match text.strip_prefix(CUT_NOTE) {
        Some(rest) => (rest.trim_start_matches('\n'), true),
        None => (text, false),
    };
    let earlier = earlier || noted;
    if text.len() <= cap {
        return if earlier { format!("{CUT_NOTE}\n{text}") } else { text.to_string() };
    }
    let mut from = text.len() - cap;
    while !text.is_char_boundary(from) {
        from += 1;
    }
    // a line start: the cut isn't in the middle of a line (a single line longer
    // than the cap keeps its end instead)
    if from > 0 && text.as_bytes()[from - 1] != b'\n' {
        if let Some(i) = text[from..].find('\n') {
            from += i + 1;
        }
    }
    format!("{CUT_NOTE}\n{}", &text[from..])
}

/// The tail a result keeps: the captured bytes as clean text, cut to `cap`.
fn render_tail(raw: &[u8], dropped: u64, cap: usize) -> String {
    // the window may start inside a multi-byte character
    let mut start = 0;
    if dropped > 0 {
        while start < raw.len() && (raw[start] & 0xC0) == 0x80 {
            start += 1;
        }
    }
    let text = clean_output(&String::from_utf8_lossy(&raw[start..]));
    cut_tail(&text, cap, dropped > 0)
}

/// What the turn stores of a result: a passing check keeps only the end of
/// its output.
pub fn for_storage(mut r: CheckResult) -> CheckResult {
    if r.ok {
        r.tail = cut_tail(&r.tail, PASS_TAIL_BYTES, false);
    }
    r
}

/* ----------------------------------------------------------- running it */

/// The OS shell running `command`. Windows: `cmd /D /S /C ""<chcp.com>"
/// 65001>nul & …"` — /D skips an AutoRun, /S with the outer quotes makes cmd
/// take everything between them as typed (quotes inside stay), chcp makes
/// built-in commands print UTF-8 (the side-panel terminal does the same); the
/// command goes in with `raw_arg`, since Rust would otherwise escape its
/// quotes. chcp is an external program, and the shell runs in the project's
/// folder: by its absolute path, not by a name cmd looks up there first (a
/// `chcp.bat` in a cloned repository). The command itself resolves as the
/// person typed it, current folder first, like in any cmd window. No console
/// window flashes.
fn shell(command: &str) -> Command {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new(crate::engine::cmd_exe());
        c.raw_arg(windows_shell_arg(crate::engine::chcp_com().as_deref(), command));
        crate::engine::no_console_window_std(&mut c);
        c
    }
    #[cfg(not(target_os = "windows"))]
    {
        let mut c = Command::new("/bin/sh");
        c.arg("-c").arg(command);
        // the PATH an install changed since launch (`npm test` on the app's Node)
        crate::engine::give_path(&mut c);
        c
    }
}

/// The one `cmd` argument [`shell`] passes. `chcp` is the absolute chcp.com
/// (quoted, so a space in the path is fine under /S); without one the code page
/// is left alone: output is then decoded in the OEM page, which is cosmetic,
/// where looking `chcp` up by name would not be.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn windows_shell_arg(chcp: Option<&str>, command: &str) -> String {
    match chcp {
        Some(p) => format!("/D /S /C \"\"{p}\" 65001>nul & {command}\""),
        None => format!("/D /S /C \"{command}\""),
    }
}

/// Runs `command` in `dir` and waits for it. `on_spawn` gets the process
/// group's leader pid right after the start (the caller files it where Stop
/// finds it); `false` = the run was stopped before it began and the command is
/// ended at once. Blocking — call it from a blocking thread.
pub fn run(command: &str, dir: &Path, timeout: Duration, on_spawn: &dyn Fn(u32) -> bool) -> CheckResult {
    let started = Instant::now();
    let ms = || started.elapsed().as_millis() as u64;
    let failed = |error: String| CheckResult {
        command: command.to_string(),
        ok: false,
        code: None,
        ms: ms(),
        tail: String::new(),
        timed_out: false,
        error: Some(error),
        skipped: None,
    };
    // ONE pipe for both streams: the lines come out in the order the command
    // wrote them
    let (mut reader, writer) = match std::io::pipe() {
        Ok(p) => p,
        Err(e) => return failed(format!("couldn't open a pipe: {e}")),
    };
    let writer2 = match writer.try_clone() {
        Ok(w) => w,
        Err(e) => return failed(format!("couldn't open a pipe: {e}")),
    };
    let mut cmd = shell(command);
    cmd.current_dir(dir)
        .env("NO_COLOR", "1")
        // a hidden prompt would wait for ever (the same switches as gitops.rs)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GH_PROMPT_DISABLED", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::from(writer))
        .stderr(Stdio::from(writer2));
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return failed(format!("couldn't start in {}: {e}", dir.display())),
    };
    // this side's copies of the pipe's write end must go, or the reader never
    // sees the end of the output
    drop(cmd);
    let pid = child.id();

    let capture = Arc::new(Mutex::new(Capture::default()));
    let closed = Arc::new(AtomicBool::new(false));
    {
        let (capture, closed) = (capture.clone(), closed.clone());
        std::thread::spawn(move || {
            let mut chunk = [0u8; 8192];
            loop {
                match reader.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(n) => capture.lock().unwrap_or_else(|e| e.into_inner()).push(&chunk[..n]),
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
            closed.store(true, Ordering::SeqCst);
        });
    }

    if !on_spawn(pid) {
        crate::kill_tree_hard(pid);
    }
    let mut timed_out = false;
    let mut term_at: Option<Instant> = None;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) => {}
            Err(_) => break None,
        }
        if !timed_out && started.elapsed() >= timeout {
            timed_out = true;
            crate::kill_tree(pid);
            term_at = Some(Instant::now());
        }
        // a command that ignores the polite stop is killed
        if term_at.is_some_and(|t| t.elapsed() >= Duration::from_secs(2)) {
            crate::kill_tree_hard(pid);
            term_at = None;
        }
        std::thread::sleep(Duration::from_millis(15));
    };
    let elapsed = ms();

    // the command ended; what it started may hold the output open a moment
    // longer. Past that it is a leftover of the check (a dev server a test
    // script started): it is stopped, so it can't hold the output — or a port.
    let wait_closed = |limit: Duration| {
        let until = Instant::now() + limit;
        while !closed.load(Ordering::SeqCst) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
    };
    wait_closed(DRAIN_GRACE);
    if !closed.load(Ordering::SeqCst) {
        crate::kill_tree_hard(pid);
        wait_closed(Duration::from_millis(500));
    }

    let (raw, dropped) = {
        let c = capture.lock().unwrap_or_else(|e| e.into_inner());
        (c.buf.clone(), c.dropped)
    };
    CheckResult {
        command: command.to_string(),
        ok: !timed_out && status.is_some_and(|s| s.success()),
        code: if timed_out { None } else { status.and_then(|s| s.code()) },
        ms: elapsed,
        tail: render_tail(&raw, dropped, TAIL_BYTES),
        timed_out,
        error: None,
        skipped: None,
    }
}

/// Files the check's pid under the session's run entry, so Stop (and quitting)
/// reach it exactly like they reach a CLI: the first Stop asks it to end, a
/// second — or the grace running out — kills its group. `false` = the run was
/// stopped already.
fn register_pid(running: &RunningMap, key: &str, pid: u32) -> bool {
    let mut map = running.lock().unwrap_or_else(|e| e.into_inner());
    match map.get_mut(key) {
        Some(e) if !e.cancelled => {
            e.pid = Some(pid);
            e.terminated = false;
            true
        }
        _ => false,
    }
}

/// The check has ended and been reaped: the pid goes from the run entry, with
/// what the entry said about it. Whether Stop was pressed meanwhile.
fn release_pid(running: &RunningMap, key: &str) -> (Option<u32>, bool) {
    let mut map = running.lock().unwrap_or_else(|e| e.into_inner());
    match map.get_mut(key) {
        Some(e) => {
            e.step = None;
            e.check = None;
            (e.pid.take(), e.cancelled)
        }
        None => (None, false),
    }
}

/// Runs the session's check as part of its run (a turn's wrap-up or a manual
/// check): the run entry says "Running check" (the working line, the Tasks
/// panel), Stop kills it. None = it was stopped, so there is no result.
pub async fn run_registered(
    app: Option<&AppHandle>,
    running: &RunningMap,
    key: &str,
    command: &str,
    dir: &Path,
) -> Option<CheckResult> {
    {
        let mut map = running.lock().unwrap_or_else(|e| e.into_inner());
        let e = map.get_mut(key)?;
        if e.cancelled {
            return None;
        }
        e.step = Some(format!("Running check: {command}"));
        e.check = Some((command.to_string(), now()));
    }
    if let Some(app) = app {
        emit_event(app, key, StreamEvent::Tool { name: "check".into(), detail: command.to_string(), body: None });
    }
    let (cmd, dir, map, k) = (command.to_string(), dir.to_path_buf(), running.clone(), key.to_string());
    let result = tauri::async_runtime::spawn_blocking(move || run(&cmd, &dir, TIMEOUT, &|pid| register_pid(&map, &k, pid)))
        .await
        .ok();
    let (pid, cancelled) = release_pid(running, key);
    if cancelled {
        // a stopped check's group goes entirely (Windows: taskkill /T already did)
        if let (Some(pid), false) = (pid, cfg!(target_os = "windows")) {
            let _ = tauri::async_runtime::spawn_blocking(move || crate::kill_tree_hard(pid)).await;
        }
        return None;
    }
    result
}

/// Puts `r` on the session's latest turn (a second opinion's summary isn't a
/// turn of the session), replacing an older check there. False = there is no
/// turn yet.
pub fn attach_latest(messages: &mut [ChatMsg], r: CheckResult) -> bool {
    for m in messages.iter_mut().rev() {
        if m.role == "agent" && m.kind == "second" {
            continue;
        }
        if let Some(t) = m.turn.as_mut() {
            t.check = Some(r);
            return true;
        }
    }
    false
}

/// The wrap-up of a turn: the project's check, when one is due and the turn
/// ended fine (`fine`: not stopped, no error or usage limit). None = no check
/// ran, or it was stopped. An unattended run (an automation's or the issue
/// queue's armed send) never starts one: nobody asked for a command to run on
/// its result, and the person's `auto` box was meant for their own turns. In a
/// mode that confirms each action the check is not started either: the result
/// is a record that says so (`skipped`), not a run.
pub async fn after_turn(
    app: Option<&AppHandle>,
    store: &SharedStore,
    running: &RunningMap,
    session: &Session,
    provider: Provider,
    fine: bool,
    unattended: bool,
) -> Option<CheckResult> {
    if !fine || unattended {
        return None;
    }
    let command = match due(store, session, provider) {
        Due::No => return None,
        // the mode confirms each action: say that it was not run, and why
        Due::Held(command) => {
            crate::dbg_log(store, &format!("check held back session={} (the mode confirms each action)", session.id));
            return Some(CheckResult { command, skipped: Some(SKIPPED_ASKS.into()), ..Default::default() });
        }
        Due::Run(command) => command,
    };
    // (the command can hold a token someone typed into it: it never goes to the debug log)
    crate::dbg_log(store, &format!("check start session={} command_len={}", session.id, command.len()));
    let r = run_registered(app, running, &session.id, &command, &session.workdir).await;
    if let Some(c) = &r {
        crate::dbg_log(store, &format!("check done session={} ok={} code={:?} ms={}", session.id, c.ok, c.code, c.ms));
    }
    r
}

/// A manual run's beginning: checks that the session has a check, a turn to put
/// its result on and no run in flight, and claims the session (a send is then
/// refused and Stop works) under the store lock, like send_message does. The
/// errors are codes the UI turns into words: `check:none`, `check:no-turn`,
/// `check:busy`.
pub fn claim_manual(store: &SharedStore, running: &RunningMap, session_id: &str) -> Result<(String, PathBuf), String> {
    let st = store.lock().unwrap();
    let s = st.sessions.get(session_id).ok_or("session not found")?;
    let cfg = config_for(&st.settings, s).ok_or("check:none")?;
    if !s.messages.iter().any(|m| m.turn.is_some() && !(m.role == "agent" && m.kind == "second")) {
        return Err("check:no-turn".into());
    }
    let mut running = running.lock().unwrap();
    if running.contains_key(session_id) {
        return Err("check:busy".into());
    }
    running.insert(session_id.to_string(), RunEntry::start(&s.profile_id));
    Ok((cfg.command.trim().to_string(), s.workdir.clone()))
}

/// A manual run's end: the result goes on the latest turn (None = it was stopped,
/// nothing changes) and the session is saved. Err = it was deleted meanwhile.
pub fn finish_manual(store: &SharedStore, session_id: &str, result: Option<CheckResult>) -> Result<Session, String> {
    let mut st = store.lock().unwrap();
    let s = st.sessions.get_mut(session_id).ok_or("session not found")?;
    if let Some(r) = result {
        attach_latest(&mut s.messages, for_storage(r));
    }
    let snap = s.clone();
    st.save_session(&snap);
    Ok(snap)
}

/// Runs the session's check by hand ("Run again", the Changes panel): the
/// result goes on the latest turn. Refused while a turn runs (the files would
/// change under the command). While it runs the session counts as running —
/// a send is refused, Stop works — and, like a turn, it ends with `done`.
#[tauri::command(async)]
pub async fn run_check_now(session_id: String, app: AppHandle, state: State<'_, AppState>) -> Result<Session, String> {
    let (command, dir) = claim_manual(&state.store, &state.running, &session_id)?;
    let guard = RunGuard { running: state.running.clone(), session_id: session_id.clone() };
    let result = run_registered(Some(&app), &state.running, &session_id, &command, &dir).await;
    let ok = result.is_some();
    let out = finish_manual(&state.store, &session_id, result);
    drop(guard);
    emit_event(&app, &session_id, StreamEvent::Done { ok });
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{TurnMeta, Worktree};

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("renviel-check-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn session_in(workdir: &str) -> Session {
        serde_json::from_value(serde_json::json!({
            "id": "s1", "title": "t", "workdir": workdir, "profile_id": "p1", "cli_session_id": null,
            "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0
        }))
        .unwrap()
    }

    fn go(command: &str, dir: &Path) -> CheckResult {
        run(command, dir, Duration::from_secs(30), &|_| true)
    }

    #[test]
    fn the_windows_check_line_names_chcp_by_path_or_runs_none() {
        // /S drops the outer quotes only; the quoted chcp path stays quoted, so a
        // space in the system folder is fine, and the command goes in as typed
        assert_eq!(
            windows_shell_arg(Some("C:\\Windows\\System32\\chcp.com"), "npm test & echo \"x\""),
            "/D /S /C \"\"C:\\Windows\\System32\\chcp.com\" 65001>nul & npm test & echo \"x\"\""
        );
        assert_eq!(
            windows_shell_arg(Some("D:\\Windows 11\\System32\\chcp.com"), "dir"),
            "/D /S /C \"\"D:\\Windows 11\\System32\\chcp.com\" 65001>nul & dir\""
        );
        // nothing known: the command alone — never `chcp` by name, which cmd
        // would look for in the project's folder first
        assert_eq!(windows_shell_arg(None, "npm test"), "/D /S /C \"npm test\"");
        for arg in [windows_shell_arg(None, "x"), windows_shell_arg(Some("C:\\Windows\\System32\\chcp.com"), "x")] {
            assert!(!arg.contains("\"chcp ") && !arg.contains("& chcp") && !arg.contains("C \"chcp"), "{arg}");
        }
    }

    /* ---- the config */

    #[test]
    fn a_check_is_filed_under_the_repository_a_branch_session_started_in() {
        let mut s = session_in("/work/app");
        assert_eq!(repo_key(&s), "/work/app");
        // on its own branch: the folder it started in (inside the repository), else the repository
        s.workdir = PathBuf::from("/home/me/.renviel/worktrees/app-1a2b3c4d/renviel-0102-0304");
        s.worktree = Some(Worktree {
            repo: PathBuf::from("/work/app"),
            branch: "renviel/0102-0304".into(),
            base: "main".into(),
            origin: Some(PathBuf::from("/work/app/web")),
        });
        assert_eq!(repo_key(&s), "/work/app/web");
        s.worktree.as_mut().unwrap().origin = None;
        assert_eq!(repo_key(&s), "/work/app");

        // a check set on the main checkout serves its branch session
        let mut settings = Settings::default();
        settings.checks.insert("/work/app".into(), ProjectCheck { command: "npm test".into(), auto: true });
        assert_eq!(config_for(&settings, &s).unwrap().command, "npm test");
        assert!(config_for(&settings, &session_in("/work/other")).is_none());
        // a blank command (a hand-edited file) is no check: it would pass without running anything
        settings.checks.insert("/work/blank".into(), ProjectCheck { command: "  \n ".into(), auto: true });
        assert!(config_for(&settings, &session_in("/work/blank")).is_none());
    }

    #[test]
    fn the_same_folder_spelled_another_way_is_the_same_project() {
        assert_eq!(norm_path("/work/app/"), "/work/app");
        assert_eq!(norm_path("/work/app//"), "/work/app");
        assert_eq!(norm_path("/"), "/");
        // a Windows path: slashes and case don't matter; a Unix path keeps both
        assert_eq!(norm_path("C:\\Work\\App\\"), norm_path("c:/work/app"));
        assert_ne!(norm_path("/Work/App"), norm_path("/work/app"));
        let mut m = HashMap::new();
        m.insert("C:\\Work\\App".to_string(), ProjectCheck { command: "cargo test".into(), auto: false });
        assert!(find(&m, "c:/work/app/").is_some());
        assert!(find(&m, "c:/work/other").is_none());
    }

    #[test]
    fn saving_trims_the_commands_and_keeps_one_entry_per_folder() {
        let mut m = HashMap::new();
        m.insert("/a".to_string(), ProjectCheck { command: "  npm test \n\n npm run lint\n".into(), auto: true });
        m.insert("/b".to_string(), ProjectCheck { command: "   ".into(), auto: true });
        m.insert("  ".to_string(), ProjectCheck { command: "x".into(), auto: false });
        m.insert("/c/".to_string(), ProjectCheck { command: "one".into(), auto: false });
        m.insert("/c".to_string(), ProjectCheck { command: "two".into(), auto: false });
        clean(&mut m);
        // several lines → one shell, a failure stops the rest
        assert_eq!(m["/a"].command, "npm test && npm run lint");
        assert!(m["/a"].auto);
        assert!(!m.contains_key("/b"));
        assert!(!m.contains_key("  "));
        assert_eq!(m.keys().filter(|k| norm_path(k) == "/c").count(), 1);
    }

    #[test]
    fn a_check_follows_a_turn_only_when_it_runs_by_itself_or_a_loop_forced_it() {
        let auto = ProjectCheck { command: " cargo test ".into(), auto: true };
        let manual = ProjectCheck { command: "cargo test".into(), auto: false };
        assert_eq!(wanted(Some(&auto), false, false).as_deref(), Some("cargo test"));
        assert_eq!(wanted(Some(&manual), false, false), None);
        assert_eq!(wanted(Some(&manual), true, false).as_deref(), Some("cargo test"));
        assert_eq!(wanted(None, true, false), None);
        // a read-only mode changes nothing, so there is nothing to check
        assert_eq!(wanted(Some(&auto), true, true), None);
        assert_eq!(wanted(Some(&ProjectCheck { command: "  ".into(), auto: true }), true, false), None);
    }

    #[test]
    fn forcing_is_per_session_and_cleared_with_the_window() {
        set_forced("force-a", true);
        set_forced("force-a", true);
        set_forced("force-b", true);
        assert!(is_forced("force-a") && is_forced("force-b"));
        set_forced("force-a", false);
        assert!(!is_forced("force-a") && is_forced("force-b"));
        set_forced("force-b", false);
        assert!(!is_forced("force-b"));
    }

    /* ---- the old files */

    #[test]
    fn a_turn_from_an_older_file_has_no_check_and_a_new_one_round_trips() {
        let old = r#"{"duration_ms": 5, "steps": 2, "tokens_in": 10, "tokens_out": 3}"#;
        let m: TurnMeta = serde_json::from_str(old).unwrap();
        assert!(m.check.is_none());
        // no check = no key (old readers and the file stay as they were)
        assert!(!serde_json::to_string(&m).unwrap().contains("check"));

        let r = CheckResult {
            command: "npm test".into(),
            ok: false,
            code: Some(1),
            ms: 12_300,
            tail: "FAIL src/a.test.ts\n  1 failed".into(),
            timed_out: false,
            error: None,
            skipped: None,
        };
        let with = TurnMeta { check: Some(r.clone()), ..Default::default() };
        let back: TurnMeta = serde_json::from_str(&serde_json::to_string(&with).unwrap()).unwrap();
        assert_eq!(back.check, Some(r));
        // a result with only what a first version knew
        let r: CheckResult = serde_json::from_str(r#"{"command":"x","ok":true}"#).unwrap();
        assert!(r.ok && r.code.is_none() && r.tail.is_empty() && !r.timed_out && r.error.is_none());
    }

    /// what src/api.ts reads: the field names of a result, of the settings map and of the live
    /// "Running check" step
    #[test]
    fn the_json_the_ui_reads() {
        let r = CheckResult { command: "npm test".into(), ok: false, code: Some(1), ms: 1234, tail: "x".into(), timed_out: false, error: None, skipped: None };
        let v = serde_json::to_value(&r).unwrap();
        assert_eq!(v, serde_json::json!({ "command": "npm test", "ok": false, "code": 1, "ms": 1234, "tail": "x" }));
        let t = CheckResult { code: None, timed_out: true, error: Some("e".into()), ..r };
        let v = serde_json::to_value(&t).unwrap();
        assert_eq!((v["code"].is_null(), v["timed_out"].clone(), v["error"].clone()), (true, serde_json::json!(true), serde_json::json!("e")));
        let mut s = Settings::default();
        s.checks.insert("/work/app".into(), ProjectCheck { command: "make test".into(), auto: true });
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v["checks"], serde_json::json!({ "/work/app": { "command": "make test", "auto": true } }));
        let ev = serde_json::to_value(StreamEvent::Tool { name: "check".into(), detail: "npm test".into(), body: None }).unwrap();
        assert_eq!((ev["type"].as_str(), ev["name"].as_str(), ev["detail"].as_str()), (Some("tool"), Some("check"), Some("npm test")));
    }

    #[test]
    fn settings_from_an_older_file_have_no_checks() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert!(s.checks.is_empty());
        let s: Settings = serde_json::from_str(r#"{"checks": {"/a": {"command": "make test"}}}"#).unwrap();
        assert_eq!(s.checks["/a"], ProjectCheck { command: "make test".into(), auto: false });
    }

    #[test]
    fn the_result_goes_on_the_latest_turn_and_replaces_an_older_check() {
        let mut turn = ChatMsg::new("agent", "text", "done");
        turn.turn = Some(TurnMeta::default());
        let mut second = ChatMsg::new("agent", "second", "review");
        second.turn = Some(TurnMeta::default());
        let mut msgs = vec![ChatMsg::new("user", "text", "go"), turn, second, ChatMsg::new("user", "text", "more")];
        let r = |ok: bool| CheckResult { command: "t".into(), ok, ..Default::default() };
        assert!(attach_latest(&mut msgs, r(false)));
        assert_eq!(msgs[1].turn.as_ref().unwrap().check, Some(r(false)));
        assert!(msgs[2].turn.as_ref().unwrap().check.is_none(), "a second opinion isn't a turn");
        assert!(attach_latest(&mut msgs, r(true)));
        assert_eq!(msgs[1].turn.as_ref().unwrap().check, Some(r(true)));
        // nothing to attach to
        let mut none = vec![ChatMsg::new("user", "text", "go")];
        assert!(!attach_latest(&mut none, r(true)));
    }

    /* ---- the output */

    #[test]
    fn terminal_output_becomes_plain_lines() {
        assert_eq!(clean_output("\x1b[31mred\x1b[0m and \x1b]8;;http://x\x07link\x1b]8;;\x07"), "red and link");
        // windows line ends, and a progress bar that redraws one line
        assert_eq!(clean_output("a\r\nb\r\n"), "a\nb");
        assert_eq!(clean_output("10%\r50%\r100%\ndone"), "100%\ndone");
        assert_eq!(clean_output("tab\there\x07\x08"), "tab\there");
        assert_eq!(clean_output(""), "");
    }

    #[test]
    fn a_long_output_keeps_its_end_from_a_line_start_and_says_it_was_cut() {
        let short = "one\ntwo\nthree";
        assert_eq!(cut_tail(short, 100, false), short);
        assert_eq!(cut_tail(short, 100, true), format!("{CUT_NOTE}\n{short}"));
        let text: String = (1..=5000).map(|i| format!("line {i}\n")).collect();
        let t = cut_tail(text.trim_end(), 1000, false);
        assert!(t.starts_with(&format!("{CUT_NOTE}\nline ")), "{}", &t[..40]);
        assert!(t.len() <= 1000 + CUT_NOTE.len() + 1);
        assert!(t.ends_with("line 5000"));
        // whole lines: the first kept one is complete, and they run on without a gap
        let kept: Vec<&str> = t.lines().skip(1).collect();
        let first: u32 = kept[0].strip_prefix("line ").unwrap().parse().unwrap();
        assert!(kept.iter().enumerate().all(|(i, l)| *l == format!("line {}", first + i as u32)));
        // multi-byte text is cut on a character boundary
        let wide = "ğ".repeat(3000);
        let t = cut_tail(&wide, 1001, false);
        assert!(t.starts_with(CUT_NOTE) && t.chars().skip(CUT_NOTE.len() + 1).all(|c| c == 'ğ'));
        // one line longer than the cap keeps its end
        assert!(cut_tail(&"x".repeat(5000), 100, false).ends_with(&"x".repeat(100)));
    }

    #[test]
    fn a_passing_check_keeps_less_of_its_output() {
        let tail: String = (1..=2000).map(|i| format!("ok {i}\n")).collect();
        let pass = for_storage(CheckResult { ok: true, tail: tail.trim_end().into(), ..Default::default() });
        assert!(pass.tail.len() <= PASS_TAIL_BYTES + CUT_NOTE.len() + 1);
        assert!(pass.tail.starts_with(CUT_NOTE) && pass.tail.ends_with("ok 2000"));
        // a failure keeps what it has — the person needs all of it
        let fail = for_storage(CheckResult { ok: false, tail: tail.trim_end().into(), ..Default::default() });
        assert_eq!(fail.tail, tail.trim_end());
        // output that was cut before keeps its note, once
        let again = for_storage(CheckResult { ok: true, tail: format!("{CUT_NOTE}\nok 1\nok 2"), ..Default::default() });
        assert_eq!(again.tail, format!("{CUT_NOTE}\nok 1\nok 2"));
    }

    /* ---- a real shell (Windows: typechecked from macOS, not run — see AGENTS.md) */

    #[cfg(windows)]
    #[test]
    fn the_exit_code_decides_on_windows() {
        let dir = tmp("win-exit");
        let ok = go("exit /b 0", &dir);
        assert!(ok.ok && ok.code == Some(0) && ok.error.is_none(), "{ok:?}");
        let bad = go("echo boom& exit /b 3", &dir);
        assert!(!bad.ok && bad.code == Some(3) && bad.tail == "boom", "{bad:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /* ---- a real shell (Unix) */

    #[cfg(unix)]
    #[test]
    fn the_exit_code_decides() {
        let dir = tmp("exit");
        let ok = go("exit 0", &dir);
        assert!(ok.ok && ok.code == Some(0) && !ok.timed_out && ok.error.is_none(), "{ok:?}");
        let bad = go("echo boom; exit 3", &dir);
        assert!(!bad.ok && bad.code == Some(3) && bad.tail == "boom", "{bad:?}");
        let missing = go("renviel-no-such-program", &dir);
        assert!(!missing.ok && missing.code == Some(127), "{missing:?}");
        // a duration was measured
        assert!(go("sleep 0.3", &dir).ms >= 250);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn stdout_and_stderr_come_out_in_the_order_they_were_written() {
        let dir = tmp("merge");
        let r = go("echo one; echo two 1>&2; echo three; echo four 1>&2", &dir);
        assert_eq!(r.tail, "one\ntwo\nthree\nfour", "{r:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn it_runs_in_the_sessions_folder_through_a_real_shell() {
        let dir = tmp("shell");
        let r = go("pwd", &dir);
        assert_eq!(Path::new(&r.tail).canonicalize().unwrap(), dir.canonicalize().unwrap(), "{r:?}");
        // pipes, quotes, && — shell syntax, not an argv
        let r = go("echo \"a b\" | tr a-z A-Z && exit 2", &dir);
        assert_eq!((r.tail.as_str(), r.code), ("A B", Some(2)), "{r:?}");
        let r = go("echo $((6 * 7)) > out.txt; cat out.txt; test -f out.txt", &dir);
        assert!(r.ok && r.tail == "42", "{r:?}");
        // the inherited PATH finds ordinary tools; colours and prompts are switched off
        let r = go("ls . >/dev/null && echo \"$NO_COLOR $GIT_TERMINAL_PROMPT\"", &dir);
        assert_eq!(r.tail, "1 0", "{r:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_command_that_reads_input_ends_instead_of_hanging() {
        let dir = tmp("stdin");
        let t = Instant::now();
        // (a short limit: waiting for input would end in a timeout, not a hang)
        let r = run("cat; echo after; read line || echo eof", &dir, Duration::from_secs(8), &|_| true);
        assert!(t.elapsed() < Duration::from_secs(4), "waited for input: {r:?}");
        assert!(r.ok && r.tail == "after\neof", "{r:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_long_output_is_capped_and_the_cut_is_noted() {
        let dir = tmp("cap");
        let r = go("seq 1 30000", &dir);
        assert!(r.ok);
        assert!(r.tail.starts_with(&format!("{CUT_NOTE}\n")), "{}", &r.tail[..30]);
        assert!(r.tail.len() <= TAIL_BYTES + CUT_NOTE.len() + 1, "{} bytes", r.tail.len());
        assert!(r.tail.ends_with("\n30000"));
        // the first kept line is a whole line: a number that continues to the end
        let nums: Vec<u32> = r.tail.lines().skip(1).map(|l| l.parse().unwrap()).collect();
        assert!(nums.windows(2).all(|w| w[1] == w[0] + 1));
        // no cut note when it fits
        assert_eq!(go("seq 1 5", &dir).tail, "1\n2\n3\n4\n5");
        // a runaway output costs bounded memory and still ends: 60 MB
        let t = Instant::now();
        let r = go("yes 'a line of output that goes on' | head -c 60000000", &dir);
        assert!(r.ok && r.tail.len() <= TAIL_BYTES + CUT_NOTE.len() + 1, "{} bytes", r.tail.len());
        assert!(r.tail.starts_with(CUT_NOTE));
        assert!(t.elapsed() < Duration::from_secs(20), "{:?}", t.elapsed());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    fn gone(pid: i32) -> bool {
        let t = Instant::now();
        while t.elapsed() < Duration::from_secs(5) {
            if !std::process::Command::new("kill").args(["-0", &pid.to_string()]).stderr(Stdio::null()).status().unwrap().success() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    #[cfg(unix)]
    #[test]
    fn the_timeout_ends_the_whole_process_group() {
        let dir = tmp("timeout");
        let pidfile = dir.join("pid");
        // a child in the background and the shell waiting on another
        let cmd = format!("sleep 60 & echo $! > '{}'; sleep 60", pidfile.display());
        let t = Instant::now();
        let r = run(&cmd, &dir, Duration::from_secs(1), &|_| true);
        assert!(r.timed_out && !r.ok && r.code.is_none(), "{r:?}");
        // the whole group gets the stop at the limit: the output closes with it (a
        // child that was left behind would hold it for the drain grace, 1.5 s, first)
        let took = t.elapsed();
        assert!(took >= Duration::from_secs(1) && took < Duration::from_millis(2200), "{took:?}");
        let pid: i32 = std::fs::read_to_string(&pidfile).unwrap().trim().parse().unwrap();
        assert!(gone(pid), "the background sleep outlived the check");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_command_that_ignores_the_polite_stop_is_killed_after_the_grace() {
        let dir = tmp("ignore");
        let t = Instant::now();
        let r = run("trap '' TERM; while true; do sleep 1; done", &dir, Duration::from_secs(1), &|_| true);
        assert!(r.timed_out && !r.ok, "{r:?}");
        let took = t.elapsed();
        assert!(took >= Duration::from_secs(3) && took < Duration::from_secs(10), "{took:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn something_left_running_does_not_hold_the_check() {
        let dir = tmp("leftover");
        let pidfile = dir.join("pid");
        // the command ends at once; the sleep it started keeps the output open
        let cmd = format!("sleep 60 & echo $! > '{}'; echo started", pidfile.display());
        let t = Instant::now();
        let r = go(&cmd, &dir);
        assert!(r.ok && r.tail == "started", "{r:?}");
        assert!(t.elapsed() < Duration::from_secs(6), "{:?}", t.elapsed());
        let pid: i32 = std::fs::read_to_string(&pidfile).unwrap().trim().parse().unwrap();
        assert!(gone(pid), "the leftover was not stopped");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn stop_reaches_the_check_through_its_registered_pid() {
        let dir = tmp("stop");
        let running: RunningMap = Default::default();
        running.lock().unwrap().insert("s".into(), RunEntry::start("A"));
        let map = running.clone();
        let t = Instant::now();
        let h = std::thread::spawn({
            let dir = dir.clone();
            move || run("sleep 30", &dir, Duration::from_secs(60), &|pid| register_pid(&map, "s", pid))
        });
        // the pid shows up under the run entry, then Stop (the same call stop_turn makes)
        let deadline = Instant::now() + Duration::from_secs(5);
        while running.lock().unwrap().get("s").and_then(|e| e.pid).is_none() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(running.lock().unwrap().get("s").unwrap().pid.is_some());
        crate::cancel_run(&running, "s");
        let r = h.join().unwrap();
        assert!(!r.ok && r.code.is_none() && !r.timed_out, "{r:?}");
        assert!(t.elapsed() < Duration::from_secs(10), "{:?}", t.elapsed());
        let (pid, cancelled) = release_pid(&running, "s");
        assert!(pid.is_some() && cancelled);
        // released: nothing left for a later stop to signal
        assert_eq!(release_pid(&running, "s").0, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_stop_that_came_first_ends_the_command_at_once() {
        let dir = tmp("stopfirst");
        let running: RunningMap = Default::default();
        let mut e = RunEntry::start("A");
        e.cancelled = true;
        running.lock().unwrap().insert("s".into(), e);
        let map = running.clone();
        let t = Instant::now();
        let r = run("sleep 30", &dir, Duration::from_secs(60), &|pid| register_pid(&map, "s", pid));
        assert!(!r.ok && t.elapsed() < Duration::from_secs(5), "{r:?} {:?}", t.elapsed());
        // …and as a registered run it gives no result at all
        let none = tauri::async_runtime::block_on(run_registered(None, &running, "s", "sleep 30", &dir));
        assert!(none.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_registered_run_shows_what_it_is_doing_and_gives_its_result() {
        let dir = tmp("registered");
        let running: RunningMap = Default::default();
        running.lock().unwrap().insert("s".into(), RunEntry::start("A"));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let watcher = {
            let (running, seen) = (running.clone(), seen.clone());
            std::thread::spawn(move || {
                let until = Instant::now() + Duration::from_secs(5);
                while Instant::now() < until {
                    let e = running.lock().unwrap();
                    if let Some(entry) = e.get("s") {
                        if let (Some(step), Some((cmd, _))) = (entry.step.clone(), entry.check.clone()) {
                            seen.lock().unwrap().push((step, cmd));
                            return;
                        }
                    }
                    drop(e);
                    std::thread::sleep(Duration::from_millis(10));
                }
            })
        };
        let r = tauri::async_runtime::block_on(run_registered(None, &running, "s", "sleep 0.5; echo fine", &dir)).unwrap();
        watcher.join().unwrap();
        assert!(r.ok && r.tail == "fine", "{r:?}");
        assert_eq!(seen.lock().unwrap().as_slice(), [("Running check: sleep 0.5; echo fine".to_string(), "sleep 0.5; echo fine".to_string())]);
        // afterwards the entry is a plain turn's again
        let e = running.lock().unwrap();
        assert!(e["s"].step.is_none() && e["s"].check.is_none() && e["s"].pid.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_that_is_gone_is_a_check_that_could_not_start() {
        let r = go("true", Path::new("/definitely/not/a/folder"));
        assert!(!r.ok && r.code.is_none() && !r.timed_out, "{r:?}");
        assert!(r.error.as_deref().is_some_and(|e| e.contains("/definitely/not/a/folder")), "{r:?}");
    }

    /* ---- the wiring: a store, a session with a turn, the run entry */

    /// a store holding one session (a user message and a turn) in `dir`, with `check`
    /// set for its folder
    #[cfg(unix)]
    fn wired(dir: &Path, check: Option<(&str, bool)>) -> (SharedStore, RunningMap, Session) {
        let store: SharedStore = Default::default();
        let mut s = crate::new_session("p1".into(), dir.to_path_buf());
        s.messages.push(ChatMsg::new("user", "text", "do it"));
        let mut reply = ChatMsg::new("agent", "text", "done");
        reply.turn = Some(TurnMeta::default());
        s.messages.push(reply);
        {
            let mut st = store.lock().unwrap();
            if let Some((command, auto)) = check {
                st.settings.checks.insert(repo_key(&s), ProjectCheck { command: command.into(), auto });
            }
            st.sessions.insert(s.id.clone(), s.clone());
        }
        (store, Default::default(), s)
    }

    /// the wrap-up of a turn, with the run entry a real turn holds
    #[cfg(unix)]
    fn after(store: &SharedStore, running: &RunningMap, s: &Session, fine: bool) -> Option<CheckResult> {
        running.lock().unwrap().insert(s.id.clone(), RunEntry::start("p1"));
        let r = tauri::async_runtime::block_on(after_turn(None, store, running, s, Provider::Codex, fine, false));
        running.lock().unwrap().remove(&s.id);
        r
    }

    #[cfg(unix)]
    #[test]
    fn a_turn_gets_its_check_only_when_it_ended_fine_and_one_is_due() {
        let dir = tmp("wrapup");
        let marker = dir.join("ran");
        let cmd = format!("touch '{}'; echo fine", marker.display());

        // set to run by itself, the turn ended fine: it runs, in the session's folder
        let (store, running, s) = wired(&dir, Some((&cmd, true)));
        let r = after(&store, &running, &s, true).expect("a check");
        assert!(r.ok && r.tail == "fine" && marker.exists(), "{r:?}");
        std::fs::remove_file(&marker).unwrap();

        // …but not after a turn that failed, was stopped or hit a limit
        assert!(after(&store, &running, &s, false).is_none() && !marker.exists());

        // not set to run by itself: it waits for the person… or for a goal loop
        let (store, running, s) = wired(&dir, Some((&cmd, false)));
        assert!(after(&store, &running, &s, true).is_none() && !marker.exists());
        set_forced(&s.id, true);
        assert!(after(&store, &running, &s, true).is_some() && marker.exists());
        set_forced(&s.id, false);
        std::fs::remove_file(&marker).unwrap();

        // a read-only mode changes nothing: nothing to check
        {
            let mut st = store.lock().unwrap();
            st.settings.checks.values_mut().for_each(|c| c.auto = true);
            st.settings.permissions.insert("codex".into(), "read-only".into());
        }
        assert!(after(&store, &running, &s, true).is_none() && !marker.exists());

        // no check set in this project at all
        let (store, running, s) = wired(&dir, None);
        assert!(after(&store, &running, &s, true).is_none());

        // an unattended run (an automation's or the issue queue's) never gets the project check
        let (store, running, s) = wired(&dir, Some((&cmd, true)));
        assert!(tauri::async_runtime::block_on(after_turn(None, &store, &running, &s, Provider::Codex, true, true)).is_none());
        assert!(!marker.exists());

        // stopped before it began: no result, the command never ran
        let (store, running, s) = wired(&dir, Some((&cmd, true)));
        let mut e = RunEntry::start("p1");
        e.cancelled = true;
        running.lock().unwrap().insert(s.id.clone(), e);
        assert!(tauri::async_runtime::block_on(after_turn(None, &store, &running, &s, Provider::Codex, true, false)).is_none());
        assert!(!marker.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// In the modes whose label says "confirm each action" the check is never
    /// started by Renviel, however the box is ticked (or a loop forced it): the
    /// agent's edits were approved, the COMMAND over them never was. The result
    /// says it was not run and why; the manual run still works.
    #[test]
    fn an_approval_gated_mode_never_starts_the_check_by_itself() {
        let auto = ProjectCheck { command: " cargo test ".into(), auto: true };
        let manual = ProjectCheck { command: "cargo test".into(), auto: false };
        let held = Due::Held("cargo test".into());
        assert_eq!(decide(Some(&auto), false, false, true), held);
        assert_eq!(decide(Some(&manual), true, false, true), held, "a loop's forced check too");
        assert_eq!(decide(Some(&manual), false, false, true), Due::No, "nothing wanted, nothing to explain");
        assert_eq!(decide(Some(&auto), false, true, true), Due::No, "read-only changes no files");
        assert_eq!(decide(None, true, false, true), Due::No);
        assert_eq!(decide(Some(&auto), false, false, false), Due::Run("cargo test".into()));
        // exactly the modes the labels name
        use super::confirms_commands as asks;
        assert!(asks(Provider::Copilot, "ask") && asks(Provider::Grok, "default") && asks(Provider::Grok, "edits"));
        assert!(asks(Provider::Claude, "default") && asks(Provider::Codex, "supervised"));
        for (p, perm) in [
            (Provider::Claude, "acceptEdits"),
            (Provider::Claude, "bypassPermissions"),
            (Provider::Claude, "auto"),
            (Provider::Codex, "full-auto"),
            (Provider::Codex, "workspace-write"),
            (Provider::Codex, "danger-full-access"),
            (Provider::OpenCode, "default"),
            (Provider::Copilot, "default"),
            (Provider::Grok, "yolo"),
        ] {
            assert!(!asks(p, perm), "{p:?} {perm} keeps its automatic check");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_held_back_check_leaves_a_record_and_the_manual_run_still_works() {
        let dir = tmp("held");
        let marker = dir.join("ran");
        let cmd = format!("touch '{}'; echo fine", marker.display());
        let (store, running, s) = wired(&dir, Some((&cmd, true)));
        // Codex "Supervised" (the provider the helper runs as): held back, nothing ran
        store.lock().unwrap().settings.permissions.insert("codex".into(), "supervised".into());
        let r = after(&store, &running, &s, true).expect("a record that it was not run");
        assert_eq!(r.skipped.as_deref(), Some(SKIPPED_ASKS));
        assert!(!r.ok && r.code.is_none() && r.ms == 0 && r.tail.is_empty() && r.error.is_none() && !r.timed_out, "{r:?}");
        assert_eq!(r.command, cmd);
        assert!(!marker.exists(), "the agent's files were not run");
        // it is on the wire as a field the UI reads, and an older result has none
        assert_eq!(serde_json::to_value(&r).unwrap()["skipped"], "asks");
        assert!(serde_json::to_value(CheckResult { command: "x".into(), ..Default::default() }).unwrap().get("skipped").is_none());
        // a stopped / failed turn still gets nothing, held back or not
        assert!(after(&store, &running, &s, false).is_none());
        // the manual button is untouched by the mode
        let (command, workdir) = claim_manual(&store, &running, &s.id).unwrap();
        assert_eq!(command, cmd);
        let ran = run(&command, &workdir, Duration::from_secs(30), &|_| true);
        assert!(ran.ok && marker.exists(), "{ran:?}");
        running.lock().unwrap().remove(&s.id);
        // another mode of the same account: the automatic run is back
        std::fs::remove_file(&marker).unwrap();
        store.lock().unwrap().settings.permissions.insert("codex".into(), "full-auto".into());
        let r = after(&store, &running, &s, true).expect("a check");
        assert!(r.ok && r.skipped.is_none() && marker.exists(), "{r:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_check_run_by_hand_claims_the_session_and_replaces_the_result_on_the_latest_turn() {
        let dir = tmp("manual");
        let (store, running, s) = wired(&dir, None);
        // nothing set, then set but nothing to attach to, then a run already in flight
        assert_eq!(claim_manual(&store, &running, &s.id).unwrap_err(), "check:none");
        store.lock().unwrap().settings.checks.insert(repo_key(&s), ProjectCheck { command: " echo first ".into(), auto: false });
        store.lock().unwrap().sessions.get_mut(&s.id).unwrap().messages.clear();
        assert_eq!(claim_manual(&store, &running, &s.id).unwrap_err(), "check:no-turn");
        assert!(running.lock().unwrap().is_empty(), "a refusal claims nothing");
        {
            let mut st = store.lock().unwrap();
            let sess = st.sessions.get_mut(&s.id).unwrap();
            let mut reply = ChatMsg::new("agent", "text", "done");
            reply.turn = Some(TurnMeta::default());
            sess.messages.extend([ChatMsg::new("user", "text", "go"), reply]);
        }
        running.lock().unwrap().insert(s.id.clone(), RunEntry::start("p1"));
        assert_eq!(claim_manual(&store, &running, &s.id).unwrap_err(), "check:busy");
        running.lock().unwrap().clear();
        assert_eq!(claim_manual(&store, &running, "nope").unwrap_err(), "session not found");

        // the claim: the trimmed command and the folder; the session counts as running now (a send is refused)
        let (command, folder) = claim_manual(&store, &running, &s.id).unwrap();
        assert_eq!((command.as_str(), folder.as_path()), ("echo first", dir.as_path()));
        assert!(running.lock().unwrap().contains_key(&s.id));
        assert_eq!(claim_manual(&store, &running, &s.id).unwrap_err(), "check:busy");

        // run it as a registered run, put the result on the latest turn; a later run replaces it
        let first = tauri::async_runtime::block_on(run_registered(None, &running, &s.id, &command, &folder));
        let snap = finish_manual(&store, &s.id, first).unwrap();
        let check = |sess: &Session| sess.messages.last().and_then(|m| m.turn.as_ref()).and_then(|t| t.check.clone());
        assert_eq!(check(&snap).map(|c| (c.ok, c.tail)), Some((true, "first".to_string())));
        let second = tauri::async_runtime::block_on(run_registered(None, &running, &s.id, "echo second; exit 4", &folder));
        let snap = finish_manual(&store, &s.id, second).unwrap();
        assert_eq!(check(&snap).map(|c| (c.ok, c.code, c.tail)), Some((false, Some(4), "second".to_string())));
        // stopped: nothing changes
        assert_eq!(check(&finish_manual(&store, &s.id, None).unwrap()).map(|c| c.tail), Some("second".to_string()));
        // and the result is in the store the next load reads
        assert_eq!(check(&store.lock().unwrap().sessions[&s.id]).map(|c| c.code), Some(Some(4)));
        // deleted meanwhile
        store.lock().unwrap().sessions.remove(&s.id);
        assert!(finish_manual(&store, &s.id, None).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
