//! Automations: prompts that run by themselves on a schedule, each run one turn
//! in a session of its own, the result left in an inbox. The scheduler and the
//! runner are the UI's (`src/lib/automation-runner.ts`, like workflows and
//! "Continue automatically": they run only while the app does, closing the
//! window keeps it in the tray). This is the backend half:
//!
//! * the saved automations (`settings.automations`): normalised on every save,
//!   and `automation_save` refuses what must never run unattended;
//! * the inbox, `~/.renviel/automation-runs.json`: a small file of the newest
//!   200 run records (sessions stay in the normal session store);
//! * the unattended send: `automation_arm_turn` marks a session's NEXT
//!   `send_message` as one nobody typed. `send_message` consumes the mark
//!   (`take_armed`, `gate`, `scoped`, `prompt_for`): an account that must be
//!   driven by a person (`interactive_only`: Qwen, OpenCode coding
//!   plans) is refused there, a read-only run gets the provider's read-only
//!   permission for that turn only (never written to the settings), and the
//!   agent is told nobody is watching. Any later send in that session is the
//!   person's own and runs under their usual permission.
//!
//! Never any account switching and never a retry after a usage limit: the run
//! just ends as such. A run never pushes, merges or opens a pull request — the
//! runner has no way to, and the agent is told not to.

use crate::model::{Profile, Provider, Settings};
use crate::{store, AppState};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::State;

/// the shortest / longest interval (minutes); mirrors `lib/automations.ts`
pub const MIN_INTERVAL_MIN: u32 = 30;
pub const MAX_INTERVAL_MIN: u32 = 7 * 24 * 60;
pub const MAX_AUTOMATIONS: usize = 50;
pub const MAX_RUNS: usize = 200;
const MAX_NAME: usize = 80;
const MAX_PROMPT: usize = 8000;
const MAX_TEXT: usize = 2000;
/// a token cap's range (`lib/budgets.ts` MIN_CAP / MAX_CAP)
pub const MIN_TOKEN_CAP: u64 = 1_000;
pub const MAX_TOKEN_CAP: u64 = 1_000_000_000;

pub const INTERACTIVE_MSG: &str = "this account is for personal interactive use only: a person has to start each turn, \
     so it can't run on a schedule";
const ASKS_MSG: &str = "this account's permission asks before each action and nobody is there to answer. \
     Change it in the chat's permission menu, or use the read-only mode";

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/* -------------------------------------------------------------- the model */

/// When an automation is due, in the person's local time. A mirror of
/// `lib/automations.ts Schedule` (the UI computes the times).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Schedule {
    /// every N minutes, counted from the last run
    Every { minutes: u32 },
    Daily { time: String },
    Weekdays { time: String },
    /// 0 = Sunday … 6 = Saturday
    Weekly { days: Vec<u8>, time: String },
    /// five-field cron in local time (cron.rs; the UI computes the times)
    Cron { expr: String },
}

/// One saved automation (`settings.automations`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Automation {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub profile_id: String,
    /// a folder (`~/` allowed)
    pub workdir: String,
    pub schedule: Schedule,
    /// "readonly" | "branch"
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// ms: when its schedule last fired (a run started, was skipped or missed).
    /// Only runs move it, and only forward.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_run_at: Option<i64>,
    /// ms: its schedule counts from here (created, switched on, schedule changed)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub armed_at: Option<i64>,
    /// tokens one run may use; the UI stops the run past it (`lib/budgets.ts`).
    /// None = no cap, and an older file without it reads as none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_cap: Option<u64>,
    /// tokens this automation's runs may use per local day; its later slots
    /// that day are skipped once they have. None = no cap.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub day_token_cap: Option<u64>,
}

fn default_mode() -> String {
    "readonly".into()
}
fn default_true() -> bool {
    true
}

/// "9:05" / "09:05" → "09:05"; None when it isn't a 24-hour time.
fn clock(s: &str) -> Option<String> {
    let (h, m) = s.trim().split_once(':')?;
    if m.len() != 2 || h.is_empty() || h.len() > 2 {
        return None;
    }
    let (h, m): (u32, u32) = (h.parse().ok()?, m.parse().ok()?);
    (h <= 23 && m <= 59).then(|| format!("{h:02}:{m:02}"))
}

impl Schedule {
    /// The schedule in its canonical form, or why it can't be one.
    fn normalized(&self) -> Result<Schedule, &'static str> {
        const TIME: &str = "enter a time like 09:00";
        Ok(match self {
            Schedule::Every { minutes } => {
                if !(MIN_INTERVAL_MIN..=MAX_INTERVAL_MIN).contains(minutes) {
                    return Err("an interval is between 30 minutes and a week");
                }
                self.clone()
            }
            Schedule::Daily { time } => Schedule::Daily { time: clock(time).ok_or(TIME)? },
            Schedule::Weekdays { time } => Schedule::Weekdays { time: clock(time).ok_or(TIME)? },
            Schedule::Weekly { days, time } => {
                let mut d: Vec<u8> = days.iter().copied().filter(|d| *d <= 6).collect();
                d.sort_unstable();
                d.dedup();
                if d.is_empty() {
                    return Err("pick at least one day");
                }
                Schedule::Weekly { days: d, time: clock(time).ok_or(TIME)? }
            }
            Schedule::Cron { expr } => {
                let expr = crate::cron::normalize(expr).ok_or("a cron expression is five fields: minute hour day month weekday")?;
                if crate::cron::min_gap(&expr).unwrap_or(0) < MIN_INTERVAL_MIN {
                    return Err("a cron schedule runs at most every 30 minutes");
                }
                Schedule::Cron { expr }
            }
        })
    }
}

fn cut(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

/// A token cap as kept: none, or a whole number in range (0 = none).
fn token_cap(v: Option<u64>) -> Option<u64> {
    v.filter(|n| *n > 0).map(|n| n.clamp(MIN_TOKEN_CAP, MAX_TOKEN_CAP))
}

impl Automation {
    /// Trimmed, the schedule canonical, nothing empty; Err = not an automation.
    fn normalize(&mut self) -> Result<(), String> {
        self.id = self.id.trim().to_string();
        self.name = cut(self.name.trim(), MAX_NAME);
        self.prompt = cut(self.prompt.trim(), MAX_PROMPT);
        self.workdir = self.workdir.trim().to_string();
        self.profile_id = self.profile_id.trim().to_string();
        if self.id.is_empty() || self.name.is_empty() || self.prompt.is_empty() || self.workdir.is_empty() || self.profile_id.is_empty() {
            return Err("an automation needs a name, a prompt, a folder and an account".into());
        }
        if !matches!(self.mode.as_str(), "readonly" | "branch") {
            return Err("unknown mode".into());
        }
        self.schedule = self.schedule.normalized().map_err(String::from)?;
        self.token_cap = token_cap(self.token_cap);
        self.day_token_cap = token_cap(self.day_token_cap);
        Ok(())
    }
}

/// Settings were saved (Settings → Data → import, another save): every entry
/// normalised, the broken ones dropped, `last_run_at` never moved back by a
/// stale copy (the scheduler moves it behind the Settings window's back).
/// An automation this save brings that the backend never saw (a file that was
/// imported — new ones are made with `automation_save`) arrives switched off:
/// prompts that run by themselves are switched on by a person.
pub fn reconcile(list: &mut Vec<Automation>, stored: &[Automation]) {
    list.retain_mut(|a| a.normalize().is_ok());
    list.truncate(MAX_AUTOMATIONS);
    for a in list.iter_mut() {
        match stored.iter().find(|s| s.id == a.id) {
            Some(old) => {
                a.last_run_at = a.last_run_at.max(old.last_run_at);
                a.armed_at = a.armed_at.or(old.armed_at);
            }
            None => a.enabled = false,
        }
    }
}

/// Create or replace `a` (matched by id). A schedule that changed, an
/// automation switched on, or one never armed counts from `now`; only runs move
/// `last_run_at`.
fn upsert(list: &mut Vec<Automation>, mut a: Automation, now: i64) -> Result<(), String> {
    match list.iter_mut().find(|x| x.id == a.id) {
        Some(old) => {
            let rearm = a.schedule != old.schedule || (a.enabled && !old.enabled) || old.armed_at.is_none();
            a.last_run_at = old.last_run_at;
            a.armed_at = if rearm { Some(now) } else { old.armed_at };
            *old = a;
        }
        None => {
            if list.len() >= MAX_AUTOMATIONS {
                return Err(format!("at most {MAX_AUTOMATIONS} automations"));
            }
            a.last_run_at = None;
            a.armed_at = Some(now);
            list.push(a);
        }
    }
    Ok(())
}

/// The permission mode asks the person before each action (Claude "Ask",
/// Codex "Supervised"): a run nobody watches would wait for an answer that
/// never comes.
pub fn asks_for_approval(provider: Provider, perm: &str) -> bool {
    // (OpenCode's `default` follows OpenCode's own rules, which let commands and
    // edits in the folder run)
    // Antigravity's default and auto_edit modes ask before commands (its ACP agent
    // sends a permission request; an unattended run declines every one of them)
    matches!(
        (provider, perm),
        (Provider::Claude, "default") | (Provider::Codex, "supervised") | (Provider::Copilot, "ask") | (Provider::Grok, "default") | (Provider::Antigravity, "default" | "auto_edit")
    )
}

/// What must never be saved as running: an account a person has to drive, a
/// provider without a read-only mode asked to be read-only, an account whose
/// permission waits for answers in a branch run.
fn refuse(a: &Automation, profile: Option<&Profile>, signed_in: bool, settings: &Settings) -> Result<(), String> {
    let p = profile.ok_or("choose an account")?;
    if !signed_in {
        return Err("that account isn't signed in".into());
    }
    if crate::interactive_only(p) {
        return Err(INTERACTIVE_MSG.into());
    }
    if a.mode == "readonly" {
        if p.provider.read_only_perm().is_none() {
            return Err("this provider has no read-only mode: use \"on its own branch\" instead".into());
        }
    } else if asks_for_approval(p.provider, settings.permission(p.provider)) {
        return Err(ASKS_MSG.into());
    }
    Ok(())
}

/// Create or edit an automation. Refused for an account that must be driven
/// by a person, and for what can't work unattended (see `refuse`) — switching
/// one OFF is always allowed. Returns the saved list.
#[tauri::command(async)]
pub(crate) fn automation_save(mut automation: Automation, state: State<AppState>) -> Result<Vec<Automation>, String> {
    crate::store::settings_open()?;
    automation.normalize()?;
    // (reads the account's auth files: outside the store lock)
    let (profile, settings) = {
        let st = state.store.lock().unwrap();
        (st.profile(&automation.profile_id), st.settings.clone())
    };
    if automation.enabled {
        let signed_in = profile.as_ref().is_some_and(|p| crate::account_hint(p).is_some());
        refuse(&automation, profile.as_ref(), signed_in, &settings)?;
    }
    let mut st = state.store.lock().unwrap();
    upsert(&mut st.settings.automations, automation, now_ms())?;
    st.save_settings()?;
    Ok(st.settings.automations.clone())
}

/// Remove an automation. Its past results stay in the inbox.
#[tauri::command(async)]
pub(crate) fn automation_delete(id: String, state: State<AppState>) -> Result<Vec<Automation>, String> {
    crate::store::settings_open()?;
    let mut st = state.store.lock().unwrap();
    st.settings.automations.retain(|a| a.id != id);
    st.save_settings()?;
    Ok(st.settings.automations.clone())
}

/// Can the folder hold an automation: does it exist, is it a git repository
/// with a commit (a "branch" run needs one).
#[derive(Serialize, Debug, PartialEq)]
pub struct FolderCheck {
    pub exists: bool,
    pub repo: bool,
    pub has_commit: bool,
}

pub(crate) fn expand(workdir: &str) -> PathBuf {
    match workdir.trim().strip_prefix("~/") {
        Some(rest) => dirs::home_dir().unwrap_or_default().join(rest),
        None => PathBuf::from(workdir.trim()),
    }
}

#[tauri::command(async)]
pub(crate) fn automation_check_folder(workdir: String) -> FolderCheck {
    let dir = expand(&workdir);
    if workdir.trim().is_empty() || !dir.is_dir() {
        return FolderCheck { exists: false, repo: false, has_commit: false };
    }
    let b = crate::gitops::repo_brief(&dir);
    FolderCheck { exists: true, repo: b.repo, has_commit: b.has_commit }
}

/// Which of these folders aren't there any more (as they were given): the
/// start view leaves them out of the recent ones.
#[tauri::command(async)]
pub(crate) fn missing_folders(dirs: Vec<String>) -> Vec<String> {
    dirs.into_iter().filter(|d| !expand(d).is_dir()).collect()
}

/* ---------------------------------------------------------------- the inbox */

/// One row of the inbox: what a run left behind (`lib/automations.ts
/// AutomationRun`). The UI writes it as the run goes — created `running`, then
/// finished — and the backend only keeps it. `source` / `source_id` say who
/// asked ("automation" + its id; another source — an issue queue — has its
/// own), `meta` is room for what that source wants next to the row.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Run {
    pub id: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub source_id: String,
    #[serde(default)]
    pub name: String,
    /// "schedule" | "manual" | "queue"
    #[serde(default)]
    pub trigger: String,
    /// "running" | "finished" | "failed" | "limit" | "stopped" | "skipped" | "missed"
    pub status: String,
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub due_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default)]
    pub files: u32,
    /// tokens the run's turn used (`lib/budgets.ts`); older rows have none
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<u64>,
    /// USD at the app's prices, when it had one
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
    #[serde(default)]
    pub read: bool,
    #[serde(default, skip_serializing_if = "serde_json::Value::is_null")]
    pub meta: serde_json::Value,
}

/// The newest `MAX_RUNS` results; a run still going is always kept.
#[derive(Default)]
pub struct RunLog {
    runs: Vec<Run>,
}

impl RunLog {
    /// Read the file. A run still marked `running` belongs to an app that was
    /// closed (nothing is running at launch): it ended as "interrupted".
    pub fn load(path: &Path) -> Self {
        let mut runs: Vec<Run> = store::read_json(path).unwrap_or_default();
        let now = now_ms();
        for r in runs.iter_mut().filter(|r| r.status == "running") {
            r.status = "failed".into();
            r.reason = Some("interrupted".into());
            r.ended_at = Some(now);
            r.read = false;
        }
        let mut log = RunLog { runs };
        log.trim();
        log
    }

    fn save(&self, path: &Path) -> Result<(), String> {
        store::try_write_json(path, &self.runs)
    }

    fn trim(&mut self) {
        self.runs.sort_by_key(|r| std::cmp::Reverse(r.created_at));
        let mut kept = 0;
        self.runs.retain(|r| {
            if r.status == "running" {
                return true;
            }
            kept += 1;
            kept <= MAX_RUNS
        });
    }

    /// Insert or replace (by id), newest first.
    pub fn upsert(&mut self, mut run: Run) {
        run.name = cut(&run.name, MAX_NAME);
        run.summary = run.summary.map(|s| cut(&s, MAX_TEXT));
        run.reason = run.reason.map(|s| cut(&s, MAX_TEXT));
        match self.runs.iter_mut().find(|r| r.id == run.id) {
            Some(old) => *old = run,
            None => self.runs.push(run),
        }
        self.trim();
    }

    /// `ids` empty = every row.
    pub fn mark_read(&mut self, ids: &[String]) {
        for r in self.runs.iter_mut().filter(|r| ids.is_empty() || ids.contains(&r.id)) {
            r.read = true;
        }
    }

    /// Every result goes; a run still going stays.
    pub fn clear(&mut self) {
        self.runs.retain(|r| r.status == "running");
    }
}

fn runs_path() -> PathBuf {
    store::app_dir().join("automation-runs.json")
}

/// The one log (loaded on first use).
fn with_log<R>(f: impl FnOnce(&mut RunLog) -> R) -> R {
    static LOG: OnceLock<Mutex<RunLog>> = OnceLock::new();
    let mut g = LOG
        .get_or_init(|| Mutex::new(RunLog::load(&runs_path())))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    f(&mut g)
}

/// A change to the log, saved at once.
fn changed(f: impl FnOnce(&mut RunLog)) -> Result<(), String> {
    with_log(|log| {
        f(log);
        log.save(&runs_path())
    })
}

/// Whether an automation or the issue queue made this session (any source's run record names it):
/// nobody typed its request, so nothing may send it again on a timer.
pub fn is_run_session(session_id: &str) -> bool {
    with_log(|log| log.runs.iter().any(|r| r.session_id.as_deref() == Some(session_id)))
}

#[tauri::command(async)]
pub(crate) fn automation_runs() -> Vec<Run> {
    with_log(|log| log.runs.clone())
}

/// Save a run's record (the UI writes it when it starts and again when it
/// ends). A scheduled run's first record also moves its automation's
/// `last_run_at` forward — the schedule counts from there.
#[tauri::command(async)]
pub(crate) fn automation_run_save(run: Run, state: State<AppState>) -> Result<(), String> {
    if run.id.trim().is_empty() || run.id.len() > 100 {
        return Err("a run needs an id".into());
    }
    if run.source == "automation" && run.trigger == "schedule" {
        let mut st = state.store.lock().unwrap();
        if let Some(a) = st.settings.automations.iter_mut().find(|a| a.id == run.source_id) {
            if a.last_run_at.is_none_or(|t| t < run.created_at) {
                a.last_run_at = Some(run.created_at);
                st.save_settings()?;
            }
        }
    }
    changed(|log| log.upsert(run))
}

#[tauri::command(async)]
pub(crate) fn automation_runs_mark_read(ids: Vec<String>) -> Result<(), String> {
    changed(|log| log.mark_read(&ids))
}

#[tauri::command(async)]
pub(crate) fn automation_runs_clear() -> Result<(), String> {
    changed(|log| log.clear())
}

/* ----------------------------------------------------- the unattended send */

/// What a session's next send was declared to be: a run nobody typed.
#[derive(Clone, Debug, PartialEq)]
pub struct Armed {
    /// the permission this turn runs under instead of the account's usual one
    /// (a read-only run); None = the usual one
    pub perm: Option<&'static str>,
    pub name: String,
    /// the run's prompt is built from other people's text (the issue queue's
    /// issue bodies and comments), not typed by the person who owns the
    /// account: its MCP tools are not pre-approved (`engine::McpApproval`) and
    /// a read-only Claude run has no web tools (`TurnGuards::no_web` is for
    /// every armed run, this one is about MCP). Only a run the person's OWN
    /// automation started is `false`; the arm command sets it from who asked.
    pub third_party: bool,
}

fn armed_map() -> &'static Mutex<HashMap<String, (Armed, std::time::Instant)>> {
    static ARMED: OnceLock<Mutex<HashMap<String, (Armed, std::time::Instant)>>> = OnceLock::new();
    ARMED.get_or_init(|| Mutex::new(HashMap::new()))
}

/// A mark counts this long: the run's send follows it at once. One whose send
/// never came (it failed before `send_message`) must not make a message the
/// person types later count as unattended.
const ARMED_FOR: std::time::Duration = std::time::Duration::from_secs(60);
/// marks kept at most; past it the OLDEST goes, never another session's live one
const ARMED_MAX: usize = 64;

/// Records the mark for `session_id`: stale marks go first, then the oldest
/// past `ARMED_MAX` (before, every mark was cleared past 64, so another
/// session's run went as a person's turn: MCP pre-approved, the check run).
fn put_armed(map: &mut HashMap<String, (Armed, std::time::Instant)>, session_id: String, armed: Armed, now: std::time::Instant) {
    map.retain(|_, (_, at)| now.saturating_duration_since(*at) < ARMED_FOR);
    while map.len() >= ARMED_MAX {
        let Some(oldest) = map.iter().min_by_key(|(_, (_, at))| *at).map(|(k, _)| k.clone()) else { break };
        map.remove(&oldest);
    }
    map.insert(session_id, (armed, now));
}

/// Why this account can't take an unattended turn in `mode`, else what the
/// turn runs under. The same refusals as `refuse`, plus what a send would
/// refuse anyway (so the run's record says why, not just "couldn't send").
pub fn check(profile: &Profile, settings: &Settings, mode: &str, name: &str) -> Result<Armed, String> {
    if crate::interactive_only(profile) {
        return Err(INTERACTIVE_MSG.into());
    }
    crate::api_billing_guard(settings, profile)?;
    unattended_endpoint(profile, settings)?;
    let perm = match mode {
        "readonly" => Some(
            profile
                .provider
                .read_only_perm()
                .ok_or("this provider has no read-only mode: use \"on its own branch\" instead")?,
        ),
        "branch" => {
            if asks_for_approval(profile.provider, settings.permission(profile.provider)) {
                return Err(ASKS_MSG.into());
            }
            None
        }
        _ => return Err("unknown mode".into()),
    };
    Ok(Armed { perm, name: name.to_string(), third_party: false })
}

/// Whether a run's `source` is the person's own scheduled / "Run now" prompt.
/// Anything else (the issue queue, an unknown or missing source) is built from
/// text the person didn't write.
pub(crate) fn own_prompt(source: Option<&str>) -> bool {
    source == Some("automation")
}

/// Declare the NEXT `send_message` of this session an unattended run: refused
/// for an account a person must drive; a read-only run is given the
/// provider's read-only permission for that one turn. Nothing is stored in the
/// settings or the session — a later send is the person's own.
///
/// `source` is the run's `RunSpec.source`: only `"automation"` (the person's
/// own saved prompt) is trusted text; the issue queue's (or any other / no
/// source) is `third_party` and keeps its MCP tools un-pre-approved.
#[tauri::command(async)]
pub(crate) fn automation_arm_turn(
    session_id: String,
    mode: String,
    name: String,
    source: Option<String>,
    state: State<AppState>,
) -> Result<(), String> {
    let (profile, settings, bin) = {
        let st = state.store.lock().unwrap();
        let s = st.sessions.get(&session_id).ok_or("session not found")?;
        let profile = st.profile(&s.profile_id).ok_or("this session's account was removed")?;
        let bin = crate::engine::resolve_binary(profile.provider, &st.settings);
        (profile, st.settings.clone(), bin)
    };
    let mut armed = check(&profile, &settings, &mode, &name)?;
    armed.third_party = !own_prompt(source.as_deref());
    let bin = bin.ok_or_else(|| format!("{} binary not found: install it or set its path in Settings", profile.provider.binary_name()))?;
    if let Some((need, have)) = crate::installer::node_gap(&bin) {
        return Err(format!(
            "{} needs Node.js {need} or newer (found {have}). Open Settings → Models and click Install.",
            profile.provider.binary_name()
        ));
    }
    let mut map = armed_map().lock().unwrap_or_else(|e| e.into_inner());
    put_armed(&mut map, session_id, armed, std::time::Instant::now());
    Ok(())
}

/// `send_message` asks first thing: was this send declared unattended? One
/// shot — taken whether the send then goes through or not.
pub fn take_armed(session_id: &str) -> Option<Armed> {
    let (armed, at) = armed_map().lock().unwrap_or_else(|e| e.into_inner()).remove(session_id)?;
    (at.elapsed() < ARMED_FOR).then_some(armed)
}

/// The send's account may not be one a person must drive — checked again
/// here, where the turn really starts (the account can change in between).
pub fn gate(armed: Option<&Armed>, profile: &Profile, settings: &Settings) -> Result<(), String> {
    match armed {
        Some(_) if crate::interactive_only(profile) => Err(INTERACTIVE_MSG.into()),
        Some(a) if a.third_party && shares_mcp_trust(profile, settings) => Err(format!(
            "{} ({}) can't be started with every MCP server switched off, so text from an issue \
             could steer it into one with nobody there. Queued issues run on a Claude, Codex or \
             Pi account.",
            profile.label,
            profile.provider.as_str()
        )),
        Some(_) => unattended_endpoint(profile, settings),
        None => Ok(()),
    }
}

/// A run built from other people's text (the issue queue) runs only on a CLI
/// whose every MCP server one switch leaves out (`engine::McpApproval::Off`):
/// Claude (`--strict-mcp-config`: Renviel's, the account's own, plugins' and
/// claude.ai's; `real_claude_off_runs_reach_no_mcp_server`), Codex (each
/// server its config names `enabled=false`, measured on 0.172.0) and Pi
/// (`--no-mcp`). The other CLIs load servers from more places than Renviel
/// can switch off or even list: Grok's imported Claude plugins and managed
/// MCP configs; Copilot's built-in server, custom agents and workspace files;
/// OpenCode's project and parent configs; Antigravity's `mcp_config.json` in
/// its home's `config/` and the workspace's `.agents/`, the plugins in both and
/// custom agents' `mcpServers` (Google's docs, 2026-12-02), with no switch that
/// loads none for one run:
/// ACP `mcpServers` only adds, and the `_meta.antigravity` fields 1.4.5 reads
/// are tool filters, never measured on MCP tools. So their
/// accounts can't take a third-party run at all,
/// with or without servers in Settings → MCP. The issue queue's dialog asks
/// the same (lib/issue-queue.ts `sharesMcpTrust`).
pub fn shares_mcp_trust(profile: &Profile, _settings: &Settings) -> bool {
    use crate::model::Provider::*;
    !matches!(profile.provider, Claude | Codex | Pi)
}

/// An account on a custom endpoint spends its token's balance, and a run nobody
/// watches shows no price: it needs the same opt-in an API-key account does
/// ("Allow API-key billing"), which a person's own send doesn't.
fn unattended_endpoint(profile: &Profile, settings: &Settings) -> Result<(), String> {
    if profile.endpoint.is_some() && !settings.allow_api_billing {
        return Err(format!(
            "{} runs through a custom endpoint, which bills its token per use — a run nobody watches \
             needs \"Allow API-key billing\" in Settings first.",
            profile.label
        ));
    }
    Ok(())
}

/// The settings this turn runs with: a read-only run has the provider's
/// read-only permission, in this copy only.
pub fn scoped(mut settings: Settings, armed: Option<&Armed>, provider: Provider) -> Settings {
    if let Some(perm) = armed.and_then(|a| a.perm) {
        settings.permissions.insert(provider.as_str().to_string(), perm.to_string());
    }
    settings
}

/// What the agent is told in front of the prompt (the transcript keeps the
/// prompt as it was typed): nobody watches, nothing to ask, no push / merge /
/// pull request.
pub fn prompt_for(armed: Option<&Armed>, text: String) -> String {
    let Some(a) = armed else { return text };
    // (no quote that ends the label, no `@` that `mentioned_files` would read as a file mention)
    let name: String = a.name.chars().filter(|c| !c.is_control() && !matches!(c, '"' | '@')).take(MAX_NAME).collect();
    let mut note = format!(
        "[Automation \"{name}\"] This is a scheduled run and nobody is watching. Do not ask questions: \
         do the task below in this one turn and end with a short summary of what you found or changed. \
         Do not push, merge or open pull requests, and do not contact anyone."
    );
    if a.perm.is_some() {
        note.push_str(" You are in read-only mode: report what you find and change nothing.");
    }
    if a.third_party {
        // no MCP server is loaded (engine::McpApproval::Off); say so, so the run
        // doesn't spend its turn looking for one
        note.push_str(
            " No MCP server is connected in this run: \
             carry on without one and name what you couldn't do in your summary.",
        );
    }
    format!("{note}\n\n{text}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(provider: &str) -> Profile {
        serde_json::from_value(serde_json::json!({
            "id": format!("p-{provider}"), "provider": provider, "label": provider,
            "home_dir": null, "account_hint": "me@x.dev", "created_at": 0
        }))
        .unwrap()
    }

    /// an account running a flat-rate coding plan's key through an endpoint:
    /// personal interactive use only
    fn plan_account() -> Profile {
        let mut p = profile("claude");
        p.endpoint = Some(crate::model::Endpoint { preset: "custom".into(), base_url: "https://plan.example".into(), plan: true, ..Default::default() });
        p
    }

    fn auto(id: &str) -> Automation {
        Automation {
            id: id.into(),
            name: "Morning check".into(),
            prompt: "Check the dependencies.".into(),
            profile_id: "p-codex".into(),
            workdir: "/tmp/demo".into(),
            schedule: Schedule::Daily { time: "09:00".into() },
            mode: "readonly".into(),
            enabled: true,
            last_run_at: None,
            armed_at: None,
            token_cap: None,
            day_token_cap: None,
        }
    }

    fn run(id: &str, status: &str, created_at: i64) -> Run {
        Run { id: id.into(), status: status.into(), created_at, source: "automation".into(), source_id: "a1".into(), ..Default::default() }
    }

    #[test]
    fn times_are_read_the_way_the_ui_writes_them() {
        assert_eq!(clock("9:05").as_deref(), Some("09:05"));
        assert_eq!(clock(" 09:05 ").as_deref(), Some("09:05"));
        assert_eq!(clock("23:59").as_deref(), Some("23:59"));
        for bad in ["24:00", "12:60", "9", "9am", "", "ab:cd", "09:0", "009:00", ":30"] {
            assert!(clock(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn a_schedule_is_canonical_or_refused() {
        assert!(Schedule::Every { minutes: 29 }.normalized().is_err());
        assert!(Schedule::Every { minutes: 30 }.normalized().is_ok());
        assert!(Schedule::Every { minutes: MAX_INTERVAL_MIN + 1 }.normalized().is_err());
        assert_eq!(Schedule::Daily { time: "7:30".into() }.normalized(), Ok(Schedule::Daily { time: "07:30".into() }));
        assert!(Schedule::Weekdays { time: "x".into() }.normalized().is_err());
        assert_eq!(
            Schedule::Weekly { days: vec![3, 1, 3, 9], time: "08:00".into() }.normalized(),
            Ok(Schedule::Weekly { days: vec![1, 3], time: "08:00".into() })
        );
        assert!(Schedule::Weekly { days: vec![7], time: "08:00".into() }.normalized().is_err());
        assert_eq!(Schedule::Cron { expr: " 0  9 * * 1-5".into() }.normalized(), Ok(Schedule::Cron { expr: "0 9 * * 1-5".into() }));
        assert!(Schedule::Cron { expr: "*/15 * * * *".into() }.normalized().is_err(), "more often than 30 minutes");
        assert!(Schedule::Cron { expr: "nonsense".into() }.normalized().is_err());
    }

    #[test]
    fn the_schedule_travels_as_the_ui_writes_it() {
        let a: Automation = serde_json::from_value(serde_json::json!({
            "id": "a", "name": "n", "prompt": "p", "profile_id": "x", "workdir": "/w",
            "schedule": {"kind": "weekly", "days": [1, 5], "time": "09:00"}, "mode": "branch", "enabled": false
        }))
        .unwrap();
        assert_eq!(a.schedule, Schedule::Weekly { days: vec![1, 5], time: "09:00".into() });
        assert!(!a.enabled && a.last_run_at.is_none());
        // mode and enabled default; the schedule is written back tagged
        let b: Automation = serde_json::from_value(serde_json::json!({
            "id": "a", "name": "n", "prompt": "p", "profile_id": "x", "workdir": "/w",
            "schedule": {"kind": "every", "minutes": 60}
        }))
        .unwrap();
        assert!(b.enabled && b.mode == "readonly");
        let v = serde_json::to_value(&b).unwrap();
        assert_eq!(v["schedule"], serde_json::json!({"kind": "every", "minutes": 60}));
        assert!(v.get("last_run_at").is_none());
    }

    /// What `JSON.stringify` of the UI's run record looks like: unset optionals
    /// absent or null, numbers in ms, an unknown extra left alone.
    #[test]
    fn a_run_arrives_as_the_ui_writes_it() {
        let started: Run = serde_json::from_str(
            r#"{"id":"r1","source":"automation","source_id":"a1","name":"Morning check","trigger":"schedule",
                "status":"running","mode":"readonly","created_at":1790985620000,"due_at":1790985600000,
                "started_at":1790985620000,"profile_id":"p1","provider":"codex","account":"Work","read":false}"#,
        )
        .unwrap();
        assert_eq!((started.created_at, started.files, started.read), (1_790_985_620_000, 0, false));
        assert!(started.session_id.is_none() && started.meta.is_null());
        let ended: Run = serde_json::from_str(
            r#"{"id":"r1","source":"automation","source_id":"a1","name":"Morning check","trigger":"manual",
                "status":"finished","mode":"branch","created_at":1,"due_at":1,"started_at":1,"ended_at":9,
                "session_id":"s1","profile_id":"p1","provider":"codex","account":"Work","branch":"renviel/auto-x",
                "summary":"Two packages are old.","reason":null,"files":3,"read":true,"meta":{"issue":231}}"#,
        )
        .unwrap();
        assert_eq!((ended.files, ended.read, ended.reason.clone()), (3, true, None));
        assert_eq!(ended.meta, serde_json::json!({"issue": 231}));
        // written back the way the UI reads it: optionals that are unset are left out
        let v = serde_json::to_value(&started).unwrap();
        assert!(v.get("session_id").is_none() && v.get("meta").is_none() && v["files"] == 0);
    }

    #[test]
    fn a_save_normalises_and_drops_what_is_broken() {
        let mut ok = auto("a");
        ok.name = format!("  {}  ", "n".repeat(200));
        ok.schedule = Schedule::Daily { time: "9:00".into() };
        let mut empty_prompt = auto("b");
        empty_prompt.prompt = "   ".into();
        let mut bad_mode = auto("c");
        bad_mode.mode = "yolo".into();
        let mut bad_time = auto("d");
        bad_time.schedule = Schedule::Daily { time: "25:00".into() };
        let mut list = vec![ok, empty_prompt, bad_mode, bad_time, auto("e")];
        reconcile(&mut list, &[]);
        assert_eq!(list.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["a", "e"]);
        assert_eq!(list[0].name.chars().count(), MAX_NAME);
        assert_eq!(list[0].schedule, Schedule::Daily { time: "09:00".into() });
        // never more than the cap
        let mut many: Vec<Automation> = (0..MAX_AUTOMATIONS + 5).map(|i| auto(&format!("x{i}"))).collect();
        reconcile(&mut many, &[]);
        assert_eq!(many.len(), MAX_AUTOMATIONS);
    }

    #[test]
    fn an_automation_the_backend_never_saw_arrives_switched_off() {
        let mut list = vec![auto("known"), auto("from-a-file")];
        assert!(list.iter().all(|a| a.enabled));
        reconcile(&mut list, &[auto("known")]);
        assert!(list[0].enabled, "the person's own stays as it is");
        assert!(!list[1].enabled, "what a file brings waits for a person to switch it on");
    }

    #[test]
    fn a_stale_copy_never_moves_last_run_at_back() {
        let mut stored = auto("a");
        stored.last_run_at = Some(2_000);
        stored.armed_at = Some(500);
        let mut incoming = auto("a");
        incoming.last_run_at = Some(1_000);
        let mut newer = auto("b");
        newer.last_run_at = Some(9_000);
        let mut stored_b = auto("b");
        stored_b.last_run_at = Some(100);
        let mut list = vec![incoming, newer];
        reconcile(&mut list, &[stored, stored_b]);
        assert_eq!(list[0].last_run_at, Some(2_000));
        assert_eq!(list[0].armed_at, Some(500));
        assert_eq!(list[1].last_run_at, Some(9_000));
    }

    #[test]
    fn an_edit_rearms_only_when_the_schedule_or_the_switch_changed() {
        let mut list = vec![];
        upsert(&mut list, auto("a"), 100).unwrap();
        assert_eq!((list[0].armed_at, list[0].last_run_at), (Some(100), None));
        list[0].last_run_at = Some(150);
        // a rename: same schedule, still on — keeps both
        let mut renamed = auto("a");
        renamed.name = "Other".into();
        upsert(&mut list, renamed, 200).unwrap();
        assert_eq!((list[0].armed_at, list[0].last_run_at, list[0].name.as_str()), (Some(100), Some(150), "Other"));
        // a new schedule counts from now; the last run stays
        let mut moved = auto("a");
        moved.schedule = Schedule::Weekdays { time: "08:00".into() };
        upsert(&mut list, moved, 300).unwrap();
        assert_eq!((list[0].armed_at, list[0].last_run_at), (Some(300), Some(150)));
        // off, then on again: counts from the moment it was switched on, with no backlog
        let mut off = list[0].clone();
        off.enabled = false;
        upsert(&mut list, off.clone(), 400).unwrap();
        assert_eq!(list[0].armed_at, Some(300));
        off.enabled = true;
        upsert(&mut list, off, 500).unwrap();
        assert_eq!(list[0].armed_at, Some(500));
        // what the UI sends can't set last_run_at: only runs do
        let mut forged = auto("a");
        forged.last_run_at = Some(999_999);
        upsert(&mut list, forged, 600).unwrap();
        assert_eq!(list[0].last_run_at, Some(150));
        // the cap
        let mut many: Vec<Automation> = (0..MAX_AUTOMATIONS).map(|i| auto(&format!("x{i}"))).collect();
        assert!(upsert(&mut many, auto("one-too-many"), 1).is_err());
        assert!(upsert(&mut many, auto("x3"), 1).is_ok());
    }

    #[test]
    fn what_can_never_run_unattended_is_refused() {
        let st = Settings::default();
        let go = |provider: &str, mode: &str| {
            let mut a = auto("a");
            a.mode = mode.into();
            let p = profile(provider);
            refuse(&a, Some(&p), true, &st)
        };
        // a coding plan is for personal interactive use: a person starts every turn
        for mode in ["readonly", "branch"] {
            let mut a = auto("a");
            a.mode = mode.into();
            assert_eq!(refuse(&a, Some(&plan_account()), true, &st).unwrap_err(), INTERACTIVE_MSG);
        }
        assert!(go("codex", "readonly").is_ok() && go("claude", "branch").is_ok());
        // antigravity has no read-only mode
        assert!(go("antigravity", "readonly").is_err());
        assert!(go("copilot", "readonly").is_ok() && go("grok", "readonly").is_ok());
        assert!(go("copilot", "branch").is_ok());
        // not signed in / no account
        let a = auto("a");
        assert!(refuse(&a, Some(&profile("codex")), false, &st).is_err());
        assert!(refuse(&a, None, false, &st).is_err());
        // an account that asks before each action can't do a branch run, but can read
        let mut asking = Settings::default();
        asking.permissions.insert("claude".into(), "default".into());
        asking.permissions.insert("codex".into(), "supervised".into());
        assert!(asks_for_approval(Provider::Copilot, "ask") && !asks_for_approval(Provider::Copilot, "default"));
        let mut branch = auto("a");
        branch.mode = "branch".into();
        assert_eq!(refuse(&branch, Some(&profile("claude")), true, &asking).unwrap_err(), ASKS_MSG);
        assert_eq!(refuse(&branch, Some(&profile("codex")), true, &asking).unwrap_err(), ASKS_MSG);
        assert!(refuse(&auto("a"), Some(&profile("claude")), true, &asking).is_ok());
    }

    #[test]
    fn arming_gives_a_read_only_run_the_providers_own_permission() {
        let st = Settings::default();
        assert_eq!(check(&profile("codex"), &st, "readonly", "n").unwrap().perm, Some("read-only"));
        assert_eq!(check(&profile("claude"), &st, "readonly", "n").unwrap().perm, Some("plan"));
        assert_eq!(check(&profile("opencode"), &st, "readonly", "n").unwrap().perm, Some("plan"));
        assert_eq!(check(&profile("pi"), &st, "readonly", "n").unwrap().perm, Some("read"));
        assert_eq!(check(&profile("copilot"), &st, "readonly", "n").unwrap().perm, Some("read"));
        assert_eq!(check(&profile("grok"), &st, "readonly", "n").unwrap().perm, Some("read"));
        assert!(check(&profile("antigravity"), &st, "readonly", "n").is_err());
        // a branch run keeps the account's usual permission
        assert_eq!(check(&profile("claude"), &st, "branch", "n").unwrap().perm, None);
        assert!(check(&profile("claude"), &st, "weekly", "n").is_err());
        assert_eq!(check(&plan_account(), &st, "readonly", "n").unwrap_err(), INTERACTIVE_MSG);
        let mut asking = Settings::default();
        asking.permissions.insert("claude".into(), "default".into());
        assert_eq!(check(&profile("claude"), &asking, "branch", "n").unwrap_err(), ASKS_MSG);
        assert!(check(&profile("claude"), &asking, "readonly", "n").is_ok());
    }

    #[test]
    fn the_read_only_permission_is_for_that_turn_only() {
        let mut st = Settings::default();
        st.permissions.insert("claude".into(), "bypassPermissions".into());
        st.permissions.insert("codex".into(), "danger-full-access".into());
        let armed = Armed { perm: Some("plan"), name: "n".into(), third_party: false };
        let scoped_st = scoped(st.clone(), Some(&armed), Provider::Claude);
        assert_eq!(scoped_st.permission(Provider::Claude), "plan");
        // nothing else changes, and the settings themselves are untouched
        assert_eq!(scoped_st.permission(Provider::Codex), "danger-full-access");
        assert_eq!(st.permission(Provider::Claude), "bypassPermissions");
        // a branch run (no override) and an ordinary send leave the permission alone
        let branch = Armed { perm: None, name: "n".into(), third_party: false };
        assert_eq!(scoped(st.clone(), Some(&branch), Provider::Claude).permission(Provider::Claude), "bypassPermissions");
        assert_eq!(scoped(st.clone(), None, Provider::Claude).permission(Provider::Claude), "bypassPermissions");
    }

    /// The point of `scoped`: the command a read-only run starts really is the
    /// provider's read-only one, while the same account, sent by a person, keeps
    /// the permission it is set to.
    #[test]
    fn a_read_only_run_starts_the_providers_read_only_command() {
        let session = crate::new_session("p".into(), std::env::temp_dir());
        let args = |p: &Profile, st: &Settings| -> Vec<String> {
            crate::engine::build_command(Path::new("/bin/true"), p, &session, st, "go", &[])
                .as_std()
                .get_args()
                .map(|a| a.to_string_lossy().into_owned())
                .collect()
        };
        let mut usual = Settings::default();
        usual.permissions.insert("claude".into(), "bypassPermissions".into());
        usual.permissions.insert("codex".into(), "danger-full-access".into());
        for (name, flag, value) in [("claude", "--permission-mode", "plan"), ("codex", "-s", "read-only")] {
            let p = profile(name);
            let armed = check(&p, &usual, "readonly", "n").unwrap();
            let ro = args(&p, &scoped(usual.clone(), Some(&armed), p.provider));
            assert!(ro.windows(2).any(|w| w[0] == flag && w[1] == value), "{name}: {ro:?}");
            assert!(!ro.iter().any(|a| a.contains("dangerously")), "{name}: {ro:?}");
            // a person's own send in the same session: no mark, the usual permission
            let own = args(&p, &scoped(usual.clone(), None, p.provider));
            assert!(own.iter().any(|a| a.contains("dangerously")), "{name}: {own:?}");
        }
        // a branch run is the account's usual permission too
        let p = profile("claude");
        let branch = check(&p, &usual, "branch", "n").unwrap();
        assert!(args(&p, &scoped(usual.clone(), Some(&branch), p.provider)).iter().any(|a| a.contains("dangerously")));
    }

    /// Past 64 marks the oldest goes, not every one
    /// (another session's live run went as a person's turn); a mark whose
    /// send never came stops counting after a minute
    #[test]
    fn marks_age_out_one_at_a_time() {
        let a = |n: &str| Armed { perm: None, name: n.into(), third_party: false };
        let t0 = std::time::Instant::now();
        let mut map = HashMap::new();
        for i in 0..ARMED_MAX {
            put_armed(&mut map, format!("s{i}"), a("x"), t0 + std::time::Duration::from_millis(i as u64));
        }
        put_armed(&mut map, "live".into(), a("live"), t0 + std::time::Duration::from_millis(100));
        assert_eq!(map.len(), ARMED_MAX);
        assert!(!map.contains_key("s0"), "the oldest went");
        assert!(map.contains_key("s1") && map.contains_key("live"));
        // a minute on, the stale ones go before the new one is kept
        put_armed(&mut map, "later".into(), a("later"), t0 + ARMED_FOR + std::time::Duration::from_millis(200));
        assert_eq!(map.keys().collect::<Vec<_>>(), ["later"]);
        // a stale mark taken by a send counts for nothing
        armed_map().lock().unwrap().insert("s-stale".into(), (a("old"), std::time::Instant::now() - ARMED_FOR - std::time::Duration::from_secs(1)));
        assert_eq!(take_armed("s-stale"), None);
    }

    #[test]
    fn the_mark_is_one_shot_and_the_send_checks_the_account_again() {
        let armed = Armed { perm: Some("plan"), name: "n".into(), third_party: false };
        armed_map().lock().unwrap().insert("s-one-shot".into(), (armed.clone(), std::time::Instant::now()));
        assert_eq!(take_armed("s-one-shot"), Some(armed.clone()));
        assert_eq!(take_armed("s-one-shot"), None, "a later send is the person's own");
        assert_eq!(take_armed("never-armed"), None);
        // the account can change between the mark and the send
        let st = Settings::default();
        assert!(gate(Some(&armed), &profile("codex"), &st).is_ok());
        assert_eq!(gate(Some(&armed), &plan_account(), &st).unwrap_err(), INTERACTIVE_MSG);
        // an ordinary send is nobody's business here
        assert!(gate(None, &plan_account(), &st).is_ok());
    }

    /// A run from other people's text (the issue queue) can't take MCP servers a
    /// CLI trusts for every run of the account; the person's own automation can.
    #[test]
    fn a_third_party_run_refuses_shared_mcp_trust() {
        let theirs = Armed { perm: None, name: "n".into(), third_party: true };
        let mine = Armed { third_party: false, ..theirs.clone() };
        let server = |profiles: Vec<String>| -> crate::model::McpServer {
            serde_json::from_value(serde_json::json!({ "name": "gh", "command": "npx", "profiles": profiles })).unwrap()
        };
        let st = Settings { mcp_servers: vec![server(vec![])], ..Settings::default() };
        // the CLIs one switch starts with every MCP server off: a third-party run goes, servers or not
        for p in ["claude", "codex", "pi"] {
            assert!(gate(Some(&theirs), &profile(p), &st).is_ok(), "{p}");
            assert!(gate(Some(&theirs), &profile(p), &Settings::default()).is_ok(), "{p}");
        }
        // the others load servers from their own settings and plugins too: refused even with
        // none in Settings → MCP; the person's own run and a person's send aren't affected
        for p in ["copilot", "grok", "opencode", "antigravity"] {
            assert!(gate(Some(&theirs), &profile(p), &Settings::default()).unwrap_err().contains("Claude, Codex or Pi"), "{p}");
            assert!(gate(Some(&mine), &profile(p), &st).is_ok(), "{p}");
            assert!(gate(None, &profile(p), &st).is_ok(), "{p}");
        }
    }

    /// A run nobody watches on a custom endpoint spends a token's balance with no
    /// price shown: it takes the opt-in an API-key account takes. A person's own
    /// send doesn't.
    #[test]
    fn an_unwatched_run_on_an_endpoint_needs_the_api_billing_opt_in() {
        let armed = Armed { perm: Some("plan"), name: "n".into(), third_party: false };
        let mut p = profile("claude");
        p.endpoint = Some(crate::model::Endpoint {
            preset: "openrouter".into(),
            base_url: "https://openrouter.ai/api".into(),
            ..Default::default()
        });
        let closed = Settings::default();
        let open = Settings { allow_api_billing: true, ..Settings::default() };
        assert!(gate(Some(&armed), &p, &closed).unwrap_err().contains("Allow API-key billing"));
        assert!(gate(Some(&armed), &p, &open).is_ok());
        assert!(gate(None, &p, &closed).is_ok(), "the person's own send is theirs");
        assert!(check(&p, &closed, "branch", "n").is_err());
        // a plan key is interactive-only before any of that
        p.endpoint.as_mut().unwrap().plan = true;
        assert_eq!(gate(Some(&armed), &p, &open).unwrap_err(), INTERACTIVE_MSG);
    }

    #[test]
    fn the_agent_is_told_nobody_is_watching() {
        assert_eq!(prompt_for(None, "do it".into()), "do it");
        let p = prompt_for(Some(&Armed { perm: None, name: "Morning \"check\"\nnow @src/main.rs".into(), third_party: false }), "Check deps.".into());
        assert!(p.starts_with("[Automation \"Morning checknow src/main.rs\"] This is a scheduled run and nobody is watching."));
        assert!(p.contains("Do not push, merge or open pull requests"));
        assert!(!p.contains("read-only"));
        assert!(p.ends_with("\n\nCheck deps."));
        let ro = prompt_for(Some(&Armed { perm: Some("plan"), name: "n".into(), third_party: false }), "x".into());
        assert!(ro.contains("read-only mode"));
        // a run built from other people's text says its MCP tools may be refused; the person's own doesn't
        assert!(!p.contains("MCP"));
        let queued = prompt_for(Some(&Armed { perm: None, name: "Issue #4".into(), third_party: true }), "x".into());
        assert!(queued.contains("No MCP server is connected in this run") && queued.contains("MCP"), "{queued}");
    }

    /// Only the person's own automation (scheduled or "Run now") is their own
    /// text; the issue queue, any other source and no source at all are not.
    #[test]
    fn only_an_automation_is_the_persons_own_prompt() {
        assert!(own_prompt(Some("automation")));
        for other in [Some("issue"), Some("issue-queue"), Some(""), Some("Automation"), None] {
            assert!(!own_prompt(other), "{other:?}");
        }
    }

    #[test]
    fn the_inbox_keeps_the_newest_200_and_never_drops_a_run_that_is_going() {
        let mut log = RunLog::default();
        log.upsert(run("going", "running", 1));
        for i in 0..MAX_RUNS + 20 {
            log.upsert(run(&format!("r{i}"), "finished", 100 + i as i64));
        }
        assert_eq!(log.runs.len(), MAX_RUNS + 1);
        assert!(log.runs.iter().any(|r| r.id == "going"));
        assert!(!log.runs.iter().any(|r| r.id == "r0"), "the oldest results go");
        assert_eq!(log.runs[0].id, format!("r{}", MAX_RUNS + 19), "newest first");
        // a record is replaced by its id, not added again (and a finished one is as old as it is: it
        // is the oldest here, so it falls off the end when it stops running)
        let mut done = run("going", "finished", 10_000);
        done.summary = Some("x".repeat(MAX_TEXT + 100));
        log.upsert(done);
        assert_eq!(log.runs.iter().filter(|r| r.id == "going").count(), 1);
        assert_eq!(log.runs.iter().find(|r| r.id == "going").unwrap().summary.as_ref().unwrap().chars().count(), MAX_TEXT);
    }

    #[test]
    fn rows_are_marked_read_and_cleared() {
        let mut log = RunLog::default();
        log.upsert(run("a", "finished", 1));
        log.upsert(run("b", "failed", 2));
        log.upsert(run("c", "running", 3));
        log.mark_read(&["a".to_string()]);
        let read: Vec<_> = log.runs.iter().map(|r| (r.id.as_str(), r.read)).collect();
        assert_eq!(read, [("c", false), ("b", false), ("a", true)]);
        log.mark_read(&[]);
        assert!(log.runs.iter().all(|r| r.read));
        log.clear();
        assert_eq!(log.runs.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["c"]);
    }

    #[test]
    fn the_file_survives_a_restart_and_a_run_left_going_ends_as_interrupted() {
        let dir = std::env::temp_dir().join(format!("renviel-runs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("automation-runs.json");
        let mut log = RunLog::default();
        let mut done = run("done", "finished", 5);
        done.summary = Some("two packages".into());
        done.meta = serde_json::json!({"issue": 231});
        log.upsert(done.clone());
        log.upsert(run("going", "running", 9));
        log.save(&path).unwrap();
        // what the UI reads back is what it wrote; an unset optional isn't written
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"two packages\"") && !text.contains("session_id"));
        let back = RunLog::load(&path);
        assert_eq!(back.runs.iter().find(|r| r.id == "done"), Some(&done));
        let went = back.runs.iter().find(|r| r.id == "going").unwrap();
        assert_eq!((went.status.as_str(), went.reason.as_deref(), went.read), ("failed", Some("interrupted"), false));
        assert!(went.ended_at.is_some());
        // an unreadable file is moved aside, never overwritten by an empty log
        std::fs::write(&path, "{ not json").unwrap();
        assert!(RunLog::load(&path).runs.is_empty());
        assert!(!path.exists());
        assert!(std::fs::read_dir(&dir).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains("corrupt")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn token_caps_are_optional_and_an_older_file_reads_unchanged() {
        // a settings file from before the caps: none, and none written back
        let old = serde_json::json!({
            "id": "a", "name": "n", "prompt": "p", "profile_id": "x", "workdir": "/w",
            "schedule": {"kind": "daily", "time": "09:00"}, "mode": "readonly", "enabled": true, "armed_at": 5
        });
        let a: Automation = serde_json::from_value(old.clone()).unwrap();
        assert_eq!((a.token_cap, a.day_token_cap), (None, None));
        assert_eq!(serde_json::to_value(&a).unwrap(), old);
        // set: kept through a save; a zero is no cap, the rest is held in range
        let mut b = auto("b");
        b.token_cap = Some(200_000);
        b.day_token_cap = Some(0);
        b.normalize().unwrap();
        assert_eq!((b.token_cap, b.day_token_cap), (Some(200_000), None));
        b.token_cap = Some(5);
        b.day_token_cap = Some(u64::MAX);
        b.normalize().unwrap();
        assert_eq!((b.token_cap, b.day_token_cap), (Some(MIN_TOKEN_CAP), Some(MAX_TOKEN_CAP)));
        let v = serde_json::to_value(&b).unwrap();
        assert_eq!(v["token_cap"], 1000);
        let back: Automation = serde_json::from_value(v).unwrap();
        assert_eq!(back, b);
        // an edit keeps them (upsert replaces the entry, only the anchors are the backend's)
        let mut list = vec![auto("c")];
        let mut c = auto("c");
        c.token_cap = Some(50_000);
        upsert(&mut list, c, 10).unwrap();
        assert_eq!(list[0].token_cap, Some(50_000));
        // and a settings save that brings them back (reconcile) keeps them too
        let stored = list.clone();
        reconcile(&mut list, &stored);
        assert_eq!(list[0].token_cap, Some(50_000));
    }

    #[test]
    fn a_run_keeps_its_tokens_and_an_older_row_has_none() {
        let old: Run = serde_json::from_value(serde_json::json!({"id": "r", "status": "finished"})).unwrap();
        assert_eq!((old.tokens, old.cost_usd), (None, None));
        let v = serde_json::to_value(&old).unwrap();
        assert!(v.get("tokens").is_none() && v.get("cost_usd").is_none());
        let mut log = RunLog::default();
        log.upsert(Run { tokens: Some(48_200), cost_usd: Some(0.42), ..run("r1", "stopped", 1) });
        let back: Run = serde_json::from_value(serde_json::to_value(&log.runs[0]).unwrap()).unwrap();
        assert_eq!((back.tokens, back.cost_usd), (Some(48_200), Some(0.42)));
    }

    #[test]
    fn a_folder_is_checked_without_a_session() {
        let none = automation_check_folder("/definitely/not/a/folder".into());
        assert_eq!(none, FolderCheck { exists: false, repo: false, has_commit: false });
        assert!(!automation_check_folder("   ".into()).exists);
        let dir = std::env::temp_dir().join(format!("renviel-folder-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let plain = automation_check_folder(dir.to_string_lossy().into_owned());
        assert!(plain.exists && !plain.repo);
        let here = dir.to_string_lossy().into_owned();
        assert_eq!(missing_folders(vec![here, "/definitely/not/a/folder".into(), " ".into()]), ["/definitely/not/a/folder", " "]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
