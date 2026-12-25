//! Messages between sessions: an agent leaves a message for another session
//! (`renviel` tool `session_message`), and the person decides in that
//! session what happens to it (send it, put it in the message box, ignore
//! it). Nothing starts a turn by itself — a turn is the person's, and an
//! interactive-only account's turn must come from a person anyway.
//!
//! Messages wait in memory for this run of the app (a window that reloads
//! asks for them again: `session_messages_pending`); the newest
//! `MAX_PENDING` are kept, `MAX_PER_TARGET` per receiving session.

use serde::Serialize;
use std::sync::{LazyLock, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

const MAX_PENDING: usize = 50;
const MAX_PER_TARGET: usize = 5;
/// characters of one message
pub const MAX_TEXT: usize = 4000;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct SessionMessage {
    pub id: String,
    /// the sending session and its title when it sent
    pub from: String,
    pub from_title: String,
    /// the receiving session
    pub to: String,
    pub text: String,
    pub at: i64,
}

static PENDING: LazyLock<Mutex<Vec<SessionMessage>>> = LazyLock::new(Default::default);
static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn init(app: AppHandle) {
    let _ = APP.set(app);
}

/// The text as it may travel: no control characters but line breaks and
/// tabs, no hidden ones, trimmed, at most `MAX_TEXT`
/// characters.
pub fn clean(text: &str) -> String {
    let t: String = crate::pr_inbox::visible(text).chars().filter(|c| !c.is_control() || *c == '\n' || *c == '\t').collect();
    let t = t.trim();
    match t.char_indices().nth(MAX_TEXT) {
        Some((i, _)) => format!("{}…", &t[..i]),
        None => t.to_string(),
    }
}

/// Leaves a message; the windows hear of it (`session-message`).
pub fn post(from: &str, from_title: &str, to: &str, text: &str) -> Result<SessionMessage, String> {
    if from == to {
        return Err("a session can't leave a message for itself".into());
    }
    let text = clean(text);
    if text.is_empty() {
        return Err("the message is empty".into());
    }
    let m = SessionMessage {
        id: uuid::Uuid::new_v4().simple().to_string(),
        from: from.to_string(),
        from_title: from_title.chars().take(120).collect(),
        to: to.to_string(),
        text,
        at: chrono::Utc::now().timestamp_millis(),
    };
    {
        let mut p = PENDING.lock().unwrap();
        if p.iter().filter(|x| x.to == to).count() >= MAX_PER_TARGET {
            return Err(format!("that session already has {MAX_PER_TARGET} messages waiting for the person; wait until they have read them"));
        }
        p.push(m.clone());
        let over = p.len().saturating_sub(MAX_PENDING);
        p.drain(..over);
    }
    if let Some(app) = APP.get() {
        let _ = app.emit("session-message", m.clone());
    }
    Ok(m)
}

pub fn pending() -> Vec<SessionMessage> {
    PENDING.lock().unwrap().clone()
}

/// The person dealt with it (sent, moved to the message box, ignored).
pub fn done(id: &str) {
    PENDING.lock().unwrap().retain(|m| m.id != id);
}

/// A deleted session's messages, sent or received, go with it.
pub fn forget_session(id: &str) {
    PENDING.lock().unwrap().retain(|m| m.to != id && m.from != id);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A message between sessions keeps no hidden characters
    #[test]
    fn a_message_keeps_no_hidden_characters() {
        assert_eq!(clean("keep this\u{200B}\u{E0049}\u{E0067}\u{202E}\u{FE0F}\u{2069}\u{206F} tidy"), "keep this tidy");
        assert_eq!(clean("a\nb\tc"), "a\nb\tc");
    }

    #[test]
    fn messages_wait_until_the_person_deals_with_them() {
        let m = post("a-1", "Billing", "b-1", "  the API moved to /v2\u{7}  ").unwrap();
        assert_eq!(m.text, "the API moved to /v2");
        assert!(pending().iter().any(|x| x.id == m.id));
        done(&m.id);
        assert!(!pending().iter().any(|x| x.id == m.id));
        assert!(post("a-1", "x", "a-1", "hi").is_err(), "not to itself");
        assert!(post("a-1", "x", "b-1", " \n ").is_err(), "not empty");
    }

    #[test]
    fn a_session_gets_at_most_five_waiting() {
        for i in 0..MAX_PER_TARGET {
            post("a-2", "x", "c-2", &format!("m{i}")).unwrap();
        }
        assert!(post("a-2", "x", "c-2", "one more").is_err());
        forget_session("c-2");
        assert!(post("a-2", "x", "c-2", "now fine").is_ok());
        forget_session("c-2");
    }

    #[test]
    fn long_text_is_cut() {
        let long = "x".repeat(MAX_TEXT + 10);
        assert!(clean(&long).ends_with('…'));
        assert_eq!(clean("a\r\nb\tc"), "a\nb\tc");
    }
}
