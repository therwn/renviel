//! A subagent's own transcript, opened from the chat (its row in the live
//! agents card, the sidebar's subagent rows, a finished turn's subagent list):
//! what it was asked, what it answered and the tools it ran, read-only.
//!
//! Where the CLIs keep them (probed offline with the fake APIs):
//! * Claude Code 2.1.289 writes each subagent to
//!   `$CLAUDE_CONFIG_DIR/projects/<folder>/<session id>/subagents/agent-<agent id>.jsonl`
//!   (every line `isSidechain`) beside `agent-<agent id>.meta.json`, whose
//!   `toolUseId` is the Task / Agent call's id — the id Renviel knows it by.
//! * Codex: a subagent is a thread of its own, its rollout file named by the
//!   thread id (`$CODEX_HOME/sessions/**/rollout-…-<id>.jsonl`).
//!
//! The webview names a session and a subagent id only: the account and the
//! CLI session come from the stored turn (`TurnMeta.subagents`), else, for a
//! turn still running, from the session itself. Nothing is written.

use crate::import_sessions;
use crate::model::{ChatMsg, Provider, Session, SubagentRef};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct SubagentThread {
    pub provider: Provider,
    pub name: String,
    pub description: String,
    pub messages: Vec<ChatMsg>,
    /// rows left out at the start of a very long transcript
    pub dropped: usize,
}

/// a CLI's id: letters, digits, `-` and `_` only (it becomes part of a file name)
pub fn plain_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// The stored record of subagent `id`, newest turn first; for a turn still
/// running (nothing stored yet), one made from the session.
pub fn reference(session: &Session, id: &str) -> SubagentRef {
    session
        .messages
        .iter()
        .rev()
        .filter_map(|m| m.turn.as_ref())
        .flat_map(|t| t.subagents.iter())
        .find(|r| r.id == id)
        .cloned()
        .unwrap_or_else(|| SubagentRef {
            id: id.to_string(),
            profile_id: session.profile_id.clone(),
            cli_session: session.cli_session_id.clone(),
            ..Default::default()
        })
}

/// Claude: the transcript whose `.meta.json` names the call `tool_use_id`,
/// under the CLI session's folder (any project folder), else under any
/// session (an older turn whose session id wasn't kept; bounded).
pub fn find_claude(home: &Path, cli_session: Option<&str>, tool_use_id: &str) -> Option<PathBuf> {
    let projects = std::fs::read_dir(home.join("projects")).ok()?;
    let mut sessions: Vec<PathBuf> = Vec::new();
    for project in projects.flatten().take(2000) {
        match cli_session.filter(|s| plain_id(s)) {
            Some(s) => sessions.push(project.path().join(s)),
            None => {
                if let Ok(dirs) = std::fs::read_dir(project.path()) {
                    sessions.extend(dirs.flatten().map(|d| d.path()).filter(|p| p.is_dir()).take(5000));
                }
            }
        }
    }
    for dir in sessions {
        let Ok(files) = std::fs::read_dir(dir.join("subagents")) else { continue };
        for f in files.flatten() {
            let path = f.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
            let Some(stem) = name.strip_suffix(".meta.json") else { continue };
            let Ok(raw) = std::fs::read_to_string(&path) else { continue };
            let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else { continue };
            if v.get("toolUseId").and_then(|t| t.as_str()) == Some(tool_use_id) {
                let jsonl = path.with_file_name(format!("{stem}.jsonl"));
                // a regular file inside the folder, never a link out of it
                let meta = std::fs::symlink_metadata(&jsonl).ok()?;
                return meta.is_file().then_some(jsonl);
            }
        }
    }
    None
}

#[tauri::command(async)]
pub fn subagent_thread(session_id: String, id: String, state: tauri::State<crate::AppState>) -> Result<SubagentThread, String> {
    if !plain_id(&id) {
        return Err("subagent:bad-id".into());
    }
    let (r, profile) = {
        let st = state.store.lock().unwrap();
        let session = st.sessions.get(&session_id).ok_or("subagent:no-session")?;
        let r = reference(session, &id);
        let profile = st.profiles.iter().find(|p| p.id == r.profile_id).cloned().ok_or("subagent:no-account")?;
        (r, profile)
    };
    let home = profile.home_dir.clone().unwrap_or_else(|| profile.provider.default_home());
    let path = match profile.provider {
        Provider::Claude => find_claude(&home, r.cli_session.as_deref(), &id),
        Provider::Codex => import_sessions::codex_rollout(&home.join("sessions"), &id),
        _ => return Err("subagent:unsupported".into()),
    }
    .ok_or("subagent:not-found")?;
    let loaded = import_sessions::load_subagent(profile.provider, &path)?;
    let mut messages = loaded.messages;
    for m in &mut messages {
        if m.role == "agent" {
            m.profile_label = Some(if r.name.is_empty() { "Subagent".into() } else { r.name.clone() });
        }
    }
    Ok(SubagentThread { provider: profile.provider, name: r.name, description: r.description, messages, dropped: loaded.dropped })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_plain() {
        assert!(plain_id("toolu_01AbC"));
        assert!(plain_id("019a2b3c-d4e5-7f60-8a9b-0c1d2e3f4a5b"));
        assert!(!plain_id("../x"));
        assert!(!plain_id("a/b"));
        assert!(!plain_id(""));
    }

    #[test]
    fn finds_the_transcript_by_its_call_id() {
        let home = std::env::temp_dir().join(format!("rv-sub-{}", std::process::id()));
        let subs = home.join("projects").join("-tmp-work").join("sess-1").join("subagents");
        std::fs::create_dir_all(&subs).unwrap();
        std::fs::write(subs.join("agent-a1.meta.json"), r#"{"agentType":"general-purpose","toolUseId":"toolu_x"}"#).unwrap();
        std::fs::write(
            subs.join("agent-a1.jsonl"),
            concat!(
                r#"{"isSidechain":true,"agentId":"a1","type":"user","message":{"role":"user","content":"look around"},"timestamp":"2026-10-26T18:43:45.544Z","cwd":"/tmp/work"}"#,
                "\n",
                r#"{"isSidechain":true,"agentId":"a1","type":"assistant","message":{"id":"m1","role":"assistant","model":"claude-opus-5-5","content":[{"type":"tool_use","id":"toolu_y","name":"Bash","input":{"command":"ls"}}]},"timestamp":"2026-10-26T18:43:46.000Z"}"#,
                "\n",
                r#"{"isSidechain":true,"agentId":"a1","type":"assistant","message":{"id":"m2","role":"assistant","model":"claude-opus-5-5","content":[{"type":"text","text":"found two files"}]},"timestamp":"2026-10-26T18:43:47.000Z"}"#,
                "\n"
            ),
        )
        .unwrap();
        // by the CLI session, and without it
        let a = find_claude(&home, Some("sess-1"), "toolu_x").expect("found");
        assert_eq!(find_claude(&home, None, "toolu_x"), Some(a.clone()));
        assert_eq!(find_claude(&home, Some("other"), "toolu_x"), None);
        assert_eq!(find_claude(&home, Some("sess-1"), "toolu_nope"), None);
        let loaded = import_sessions::load_subagent(Provider::Claude, &a).unwrap();
        let rows: Vec<(String, String)> = loaded.messages.iter().map(|m| (m.role.clone(), m.text.clone())).collect();
        assert_eq!(rows[0], ("user".to_string(), "look around".to_string()));
        assert!(rows.iter().any(|(r, t)| r == "tool" && t.contains("ls")), "{rows:?}");
        assert!(rows.iter().any(|(r, t)| r == "agent" && t == "found two files"), "{rows:?}");
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_running_turn_falls_back_to_the_session() {
        let mut s: Session = serde_json::from_value(serde_json::json!({
            "id": "s", "title": "t", "workdir": "/tmp", "profile_id": "p1", "cli_session_id": "c1",
            "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0
        }))
        .expect("a minimal session");
        let r = reference(&s, "toolu_z");
        assert_eq!((r.profile_id.as_str(), r.cli_session.as_deref()), ("p1", Some("c1")));
        let mut m = ChatMsg::new("agent", "text", "done");
        m.turn = Some(crate::model::TurnMeta {
            subagents: vec![SubagentRef { id: "toolu_z".into(), name: "Explore".into(), profile_id: "p0".into(), cli_session: Some("c0".into()), ..Default::default() }],
            ..Default::default()
        });
        s.messages.push(m);
        let r = reference(&s, "toolu_z");
        assert_eq!((r.profile_id.as_str(), r.cli_session.as_deref(), r.name.as_str()), ("p0", Some("c0"), "Explore"));
    }

    /// The real claude against the fake Messages API, offline: a turn starts a
    /// subagent, its transcript is found by the Agent call's id and reads back
    /// with its prompt, its Bash call and its reply.
    /// `python3 scripts/fake-anthropic.py 18978 /tmp/fa.log &` then
    /// `RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18978 cargo test real_claude_subagent_thread -- --ignored --nocapture`
    /// (under `sandbox-exec` with outbound network denied except localhost;
    /// `RENVIEL_CLAUDE_BIN` picks the binary)
    #[test]
    #[ignore]
    fn real_claude_subagent_thread() {
        let url = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").unwrap_or_else(|_| "claude".into());
        let root = std::env::temp_dir().join(format!("rv-subreal-{}", std::process::id()));
        let (cfg, work) = (root.join("cfg"), root.join("work"));
        std::fs::create_dir_all(&cfg).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let mut cmd = std::process::Command::new(bin);
        cmd.env_clear()
            .env("PATH", std::env::var("PATH").unwrap_or_default())
            .env("HOME", &root)
            .env("CLAUDE_CONFIG_DIR", &cfg)
            .env("ANTHROPIC_BASE_URL", &url)
            .env("ANTHROPIC_API_KEY", "sk-fake")
            .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
            .current_dir(&work)
            .stdin(std::process::Stdio::null())
            .args(["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "bypassPermissions"])
            .arg(r#"TOOL:[Agent|{"description":"probe sub","prompt":"RUN:[echo sub-ran] SAY:[sub finished]","subagent_type":"general-purpose"}]"#);
        let out = cmd.output().expect("claude runs");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let stream = String::from_utf8_lossy(&out.stdout);
        let session = stream
            .lines()
            .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
            .find_map(|v| v.get("session_id").and_then(|s| s.as_str()).map(String::from))
            .expect("a session id");
        let call = stream
            .lines()
            .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
            .find_map(|v| {
                v.pointer("/message/content")?.as_array()?.iter().find_map(|b| {
                    (b.get("name")?.as_str()? == "Agent").then(|| b.get("id")?.as_str().map(String::from))?
                })
            })
            .expect("the Agent call");
        let path = find_claude(&cfg, Some(&session), &call).expect("the subagent's transcript");
        let loaded = import_sessions::load_subagent(Provider::Claude, &path).unwrap();
        let rows: Vec<(String, String)> = loaded.messages.iter().map(|m| (m.role.clone(), m.text.clone())).collect();
        eprintln!("{rows:#?}");
        assert!(rows.iter().any(|(r, t)| r == "user" && t.contains("RUN:[echo sub-ran]")), "the prompt");
        assert!(rows.iter().any(|(r, t)| r == "tool" && t.contains("echo sub-ran")), "the Bash call");
        assert!(rows.iter().any(|(r, _)| r == "agent"), "a reply");
        std::fs::remove_dir_all(&root).unwrap();
    }
}
