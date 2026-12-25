//! Scheduled tasks an agent proposes from a conversation (`renviel` tool
//! `schedule_propose`): "every weekday at 9, check the failing builds". A
//! proposal is a card in the session that proposed it; the person opens it in
//! the scheduled-task editor (account, folder, mode, schedule all editable)
//! and saves it there through `automation_save`, which applies every rule a
//! hand-made task gets (interactive-only accounts refused…). Nothing is set
//! up by the tool itself.
//!
//! Proposals wait in memory for the app's run (newest `MAX_PENDING`).

use serde::Serialize;
use std::sync::{LazyLock, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

const MAX_PENDING: usize = 30;
const MAX_NAME: usize = 80;
const MAX_PROMPT: usize = 4000;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct TaskProposal {
    pub id: String,
    pub session_id: String,
    pub name: String,
    pub prompt: String,
    /// five-field cron, local time
    pub cron: String,
    /// "readonly" | "branch"
    pub mode: String,
    pub at: i64,
}

static PENDING: LazyLock<Mutex<Vec<TaskProposal>>> = LazyLock::new(Default::default);
static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn init(app: AppHandle) {
    let _ = APP.set(app);
}

/// No control characters (line breaks and tabs only with `lines`), no hidden
/// ones, trimmed, capped.
fn clean(s: &str, max: usize, lines: bool) -> String {
    let t: String = crate::pr_inbox::visible(s).chars().filter(|c| !c.is_control() || (lines && (*c == '\n' || *c == '\t'))).collect();
    t.trim().chars().take(max).collect()
}

pub fn propose(session: &str, name: &str, prompt: &str, cron: &str, mode: Option<&str>) -> Result<TaskProposal, String> {
    let name = clean(name, MAX_NAME, false);
    let prompt = clean(prompt, MAX_PROMPT, true);
    if name.is_empty() || prompt.is_empty() {
        return Err("a task needs a name and a prompt".into());
    }
    let cron = crate::cron::normalize(cron).ok_or("cron is five fields: minute hour day month weekday, e.g. \"0 9 * * 1-5\"")?;
    if crate::cron::min_gap(&cron).unwrap_or(0) < crate::automations::MIN_INTERVAL_MIN {
        return Err("a scheduled task runs at most every 30 minutes".into());
    }
    let mode = match mode.unwrap_or("readonly") {
        "readonly" => "readonly",
        "branch" => "branch",
        _ => return Err("mode is \"readonly\" or \"branch\"".into()),
    };
    let p = TaskProposal {
        id: uuid::Uuid::new_v4().simple().to_string(),
        session_id: session.to_string(),
        name,
        prompt,
        cron,
        mode: mode.into(),
        at: chrono::Utc::now().timestamp_millis(),
    };
    {
        let mut list = PENDING.lock().unwrap();
        list.push(p.clone());
        let over = list.len().saturating_sub(MAX_PENDING);
        list.drain(..over);
    }
    if let Some(app) = APP.get() {
        let _ = app.emit("task-proposal", p.clone());
    }
    Ok(p)
}

pub fn pending() -> Vec<TaskProposal> {
    PENDING.lock().unwrap().clone()
}

pub fn done(id: &str) {
    PENDING.lock().unwrap().retain(|p| p.id != id);
}

pub fn forget_session(id: &str) {
    PENDING.lock().unwrap().retain(|p| p.session_id != id);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A proposed task's name and prompt keep no hidden characters
    #[test]
    fn a_proposal_keeps_no_hidden_characters() {
        assert_eq!(clean("keep this\u{200B}\u{E0049}\u{E0067}\u{202E}\u{FE0F}\u{2069}\u{206F} tidy", 100, false), "keep this tidy");
        assert_eq!(clean("line one\n\u{E0041}line two", 100, true), "line one\nline two");
    }

    #[test]
    fn a_proposal_is_checked_and_waits() {
        let p = propose("s-task", " Morning builds ", "Check the failing\nbuilds", " 0  9 * * 1-5", None).unwrap();
        assert_eq!((p.name.as_str(), p.cron.as_str(), p.mode.as_str()), ("Morning builds", "0 9 * * 1-5", "readonly"));
        assert_eq!(p.prompt, "Check the failing\nbuilds");
        assert!(pending().iter().any(|x| x.id == p.id));
        done(&p.id);
        assert!(!pending().iter().any(|x| x.id == p.id));
        assert!(propose("s-task", "x", "y", "*/5 * * * *", None).is_err(), "too often");
        assert!(propose("s-task", "x", "y", "tomorrow", None).is_err());
        assert!(propose("s-task", "", "y", "0 9 * * *", None).is_err());
        assert!(propose("s-task", "x", "y", "0 9 * * *", Some("yolo")).is_err());
    }
}
