//! What an OpenCode subagent asks while the turn runs over ACP.
//!
//! OpenCode's ACP server hands on only the questions of the session it opened.
//! One from a subagent (a session of its own: a file outside the folder, a
//! `.env`, whatever the person's own rules ask about) goes nowhere, and the
//! turn waits for an answer nobody was asked for (read in 1.19.6). `opencode
//! run` turns such a question down, so the same is done here: while a subagent
//! works, the process' own HTTP server (it always runs one; here on a port and
//! behind a password of this turn's) is asked what waits, and a question of
//! any session but the turn's own is answered no, with a word to the model
//! that the main agent can ask instead.

use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::model::StreamEvent;

const PASSWORD_ENV: &str = "OPENCODE_SERVER_PASSWORD";
const EVERY: Duration = Duration::from_millis(700);
const SAID: &str = "Nobody can be asked from inside a subagent here. Go on without this step and say in your result what is missing: the main agent can ask for it.";

/// What the turn's driver and the watcher tell each other.
#[derive(Default)]
pub struct Shared {
    /// the session the turn runs in, once it is open
    session: Mutex<Option<String>>,
    /// a subagent is at work
    busy: AtomicBool,
    /// rows for the chat about what was turned down
    said: Mutex<Vec<StreamEvent>>,
}

impl Shared {
    pub fn subagents(&self, session: Option<&str>, busy: bool) {
        *self.session.lock().unwrap_or_else(|e| e.into_inner()) = session.map(String::from);
        self.busy.store(busy, Ordering::SeqCst);
    }

    #[cfg(test)]
    pub fn working(&self) -> bool {
        self.busy.load(Ordering::SeqCst) && self.session.lock().unwrap().is_some()
    }

    pub fn has_said(&self) -> bool {
        !self.said.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
    }

    pub fn take_said(&self) -> Vec<StreamEvent> {
        std::mem::take(&mut *self.said.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// The flags and the password of the server `opencode acp` runs beside the
/// conversation. Without them it listens for anyone on this computer.
pub fn serve_args(cmd: &mut tokio::process::Command) {
    let port = std::net::TcpListener::bind(("127.0.0.1", 0)).and_then(|l| l.local_addr()).map(|a| a.port());
    if let Ok(port) = port {
        cmd.arg("--port").arg(port.to_string()).arg("--hostname").arg("127.0.0.1");
    }
    cmd.env(PASSWORD_ENV, uuid::Uuid::new_v4().simple().to_string()).env_remove("OPENCODE_SERVER_USERNAME");
}

pub struct Target {
    port: u16,
    password: String,
    folder: String,
}

/// The server a built command runs; None = it isn't `opencode acp`.
pub fn target(cmd: &std::process::Command) -> Option<Target> {
    let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
    args.iter().find(|a| *a == "acp")?;
    let port = args.windows(2).find(|w| w[0] == "--port")?[1].parse().ok()?;
    let password = cmd.get_envs().find(|(k, _)| *k == PASSWORD_ENV)?.1?.to_str()?.to_string();
    Some(Target { port, password, folder: cmd.get_current_dir()?.to_string_lossy().into_owned() })
}

impl Target {
    fn call(&self, method: &str, path: &str, body: Option<Value>) -> Option<Value> {
        use base64::Engine as _;
        // the loopback, whatever proxy the machine has
        let agent: ureq::Agent = ureq::Agent::config_builder().proxy(None).http_status_as_error(true).timeout_global(Some(Duration::from_secs(5))).build().into();
        let auth = base64::engine::general_purpose::STANDARD.encode(format!("opencode:{}", self.password));
        let mut url = tauri::Url::parse(&format!("http://127.0.0.1:{}{path}", self.port)).ok()?;
        // (the server keeps its questions per folder, by the name the session was opened with)
        url.query_pairs_mut().append_pair("directory", &self.folder);
        let req = ureq::http::Request::builder()
            .method(method)
            .uri(url.as_str())
            .header("authorization", format!("Basic {auth}"))
            .header("content-type", "application/json")
            .body(body.map(|b| b.to_string()).unwrap_or_default())
            .ok()?;
        let text = agent.run(req).ok()?.into_body().into_with_config().limit(4 << 20).read_to_string().ok()?;
        serde_json::from_str(&text).ok()
    }
}

/// The waiting questions that aren't the turn's own: (id, what it is about).
fn of_subagents(waiting: &Value, own: &str) -> Vec<(String, String)> {
    let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    waiting
        .as_array()
        .into_iter()
        .flatten()
        .filter(|q| !s(q, "sessionID").is_empty() && s(q, "sessionID") != own)
        // (the id goes into an address)
        .filter(|q| !s(q, "id").is_empty() && s(q, "id").chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
        .map(|q| {
            let about = q.get("metadata").cloned().unwrap_or_default();
            let named = ["command", "filepath", "url", "query"].iter().map(|k| s(&about, k)).find(|t| !t.is_empty());
            let named = named.or_else(|| q.pointer("/patterns/0").and_then(Value::as_str).map(String::from)).unwrap_or_default();
            let what: String = format!("{} {named}", s(q, "permission")).trim().chars().take(120).collect();
            (s(q, "id"), what)
        })
        .collect()
}

/// Watches until the driver that holds `shared` is gone.
pub fn watch(target: Target, shared: &Arc<Shared>) {
    let shared = Arc::downgrade(shared);
    std::thread::spawn(move || loop {
        std::thread::sleep(EVERY);
        let Some(shared) = shared.upgrade() else { return };
        if !shared.busy.load(Ordering::SeqCst) {
            continue;
        }
        let Some(own) = shared.session.lock().unwrap_or_else(|e| e.into_inner()).clone() else { continue };
        let Some(waiting) = target.call("GET", "/permission", None) else { continue };
        for (id, what) in of_subagents(&waiting, &own) {
            if target.call("POST", &format!("/permission/{id}/reply"), Some(json!({"reply": "reject", "message": SAID}))).is_some() {
                shared.said.lock().unwrap_or_else(|e| e.into_inner()).push(StreamEvent::coded_info(
                    format!("OpenCode's subagent asked for approval ({what}) — declined: only the main agent can ask"),
                    json!({"code": "approval_declined", "agent": "OpenCode", "what": what, "why": "subagent"}),
                ));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_subagents_question_is_turned_down() {
        let waiting = json!([
            {"id": "per_1", "sessionID": "ses_own", "permission": "bash", "patterns": ["rm *"], "metadata": {"command": "rm a"}},
            {"id": "per_2", "sessionID": "ses_child", "permission": "external_directory", "patterns": ["/etc/*"], "metadata": {"filepath": "/etc/hosts", "parentDir": "/etc"}},
            {"id": "per_3", "sessionID": "ses_child", "permission": "read", "patterns": [".env"], "metadata": {}},
            {"id": "../x", "sessionID": "ses_child", "permission": "read"},
        ]);
        assert_eq!(of_subagents(&waiting, "ses_own"), [("per_2".to_string(), "external_directory /etc/hosts".to_string()), ("per_3".into(), "read .env".into())]);
        assert!(of_subagents(&json!({"error": "x"}), "ses_own").is_empty());
    }

    #[test]
    fn the_server_is_this_turns_own() {
        let mut cmd = tokio::process::Command::new("opencode");
        cmd.arg("acp").current_dir("/w");
        serve_args(&mut cmd);
        let t = target(cmd.as_std()).unwrap();
        assert!(t.port > 0 && t.password.len() == 32 && t.folder == "/w");
        let mut other = std::process::Command::new("opencode");
        other.args(["run", "--port", "1"]).env(PASSWORD_ENV, "x").current_dir("/w");
        assert!(target(&other).is_none());
    }
}
