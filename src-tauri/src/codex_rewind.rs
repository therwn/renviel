//! Cutting a Codex conversation in Codex's own thread (the Codex half of claude_rewind.rs).
//!
//! An edit, a retry or a rewind cuts the transcript at a request. A Codex session used to start
//! a fresh thread there, with the kept transcript as a note (`handoff::retry_seed`). Codex's
//! app-server can cut its thread itself: `thread/revert` (`threadId`, `beforeTurnId`) replaces
//! the thread's stored history with the turns before `beforeTurnId` (files are not touched:
//! rewind.rs restores those from Renviel's checkpoints).
//!
//! Probed on codex-cli 0.174.0 against `scripts/fake-responses.py` (2026-12-07):
//! * the thread must be loaded first (`thread/resume` with `excludeTurns`; a bare revert answers
//!   `thread not found`), and the resume needs the thread's model provider defined (an endpoint
//!   account's `-c` overrides; its key isn't needed: nothing goes to the model);
//! * `thread/turns/list` (`sortDirection: "desc"`, `itemsView: "summary"`) lists the turns newest
//!   first, each with its `userMessage` item (the prompt Renviel sent, preamble included; a
//!   steered message is a second `userMessage` of the same turn);
//! * the revert answers in ~0.1 s, notifies `thread/reverted`, sends nothing to the model, and
//!   holds: the next turn's request (`codex exec resume` or the app-server's `turn/start`) carries
//!   the earlier turns and not the cut ones. Threads `codex exec` began revert too.
//!
//! Like Claude's, the cut is made only when it can be checked: the thread's newest turns must
//! hold the texts of the requests Renviel cut, newest first, and a turn must stay before them.
//! Anything else (a codex without the method, a turn Renviel doesn't know, a refusal) falls back
//! to the fresh thread with the note. The process only edits the thread's history: no MCP server
//! starts in it (`codex_mcp_off_args`) and no hook runs (`features.hooks=false`).

use crate::claude_rewind::{holds, CliRewind};
use crate::model::{Profile, Session, Settings};
use serde_json::{json, Value};
use std::io::Write;
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

/// The longest a native cut may take (spawn, the requests, the exit).
const CAP: Duration = Duration::from_secs(20);

/// The prompt a turn was started with: the text of its first `userMessage` item (a later one
/// was steered into the turn). None for a turn without one (a compaction).
fn turn_prompt(turn: &Value) -> Option<String> {
    let item = turn.get("items")?.as_array()?.iter().find(|i| i.get("type").and_then(Value::as_str) == Some("userMessage"))?;
    let text: Vec<&str> = item
        .get("content")?
        .as_array()?
        .iter()
        .filter(|c| c.get("type").and_then(Value::as_str) == Some("text"))
        .filter_map(|c| c.get("text").and_then(Value::as_str))
        .collect();
    Some(text.join("\n"))
}

/// The turn to revert before: `turns` newest first (`thread/turns/list` desc), one per expected
/// text holding it, in order; the oldest of them is the cut. None when they don't line up or no
/// turn would stay.
pub fn before_turn(turns: &[Value], expect: &[String]) -> Option<String> {
    if expect.is_empty() || turns.len() <= expect.len() {
        return None;
    }
    for (turn, want) in turns.iter().zip(expect) {
        if !turn_prompt(turn).is_some_and(|t| holds(&t, want)) {
            return None;
        }
    }
    turns[expect.len() - 1].get("id").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from)
}

/// The revert process's arguments: the app-server, no hooks, the account's endpoint provider
/// (a thread on it resumes only with it defined), and every MCP server the account's and the
/// folder's config would start switched off (it never calls a tool).
fn revert_args(profile: &Profile, home: &Path, workdir: &Path) -> Vec<String> {
    let mut a = vec!["app-server".to_string(), "-c".into(), "features.hooks=false".into()];
    a.extend(crate::engine::codex_endpoint_args(profile));
    for off in crate::engine::codex_mcp_off_args(home, Some(workdir)) {
        a.push("-c".into());
        a.push(off);
    }
    a
}

/// Makes the cut in Codex's own thread: a short `codex app-server` run as the account loads the
/// thread, checks its newest turns are the cut ones and reverts before the oldest of them.
/// Err = nothing was cut; the caller falls back to the note.
pub fn apply(bin: &Path, profile: &Profile, settings: &Settings, session: &Session, rw: &CliRewind) -> Result<(), String> {
    let id = session.cli_session_id.as_deref().ok_or("no CLI session")?;
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("odd thread id".into());
    }
    if rw.expect.is_empty() {
        return Err("nothing to cut".into());
    }
    let home = crate::engine::profile_home(profile);
    let mut cmd = crate::engine::base_std_command(bin);
    cmd.args(revert_args(profile, &home, &session.workdir));
    for op in crate::engine::cli_env_ops_with(profile, settings, None) {
        match op {
            crate::engine::EnvOp::Set(k, v) => {
                cmd.env(k, v);
            }
            crate::engine::EnvOp::Remove(k) => {
                cmd.env_remove(k);
            }
        }
    }
    cmd.current_dir(&session.workdir);
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    crate::engine::no_console_window_std(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    // the replies, read on their own thread so the deadline holds
    let (tx, rx) = std::sync::mpsc::channel::<Value>();
    std::thread::spawn(move || {
        for line in crate::lossy_lines::lines(stdout) {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                if v.get("id").is_some() && v.get("method").is_none() && tx.send(v).is_err() {
                    break;
                }
            }
        }
    });
    let deadline = Instant::now() + CAP;
    let mut next = 0u64;
    // a request (Some: its reply's result) or a notification (`initialized`: no reply)
    let mut send = |method: &str, params: Option<Value>| -> Result<Value, String> {
        let Some(params) = params else {
            writeln!(stdin, "{}", json!({"jsonrpc": "2.0", "method": method})).map_err(|e| e.to_string())?;
            stdin.flush().map_err(|e| e.to_string())?;
            return Ok(Value::Null);
        };
        next += 1;
        let line = json!({"jsonrpc": "2.0", "id": next, "method": method, "params": params});
        writeln!(stdin, "{line}").map_err(|e| e.to_string())?;
        stdin.flush().map_err(|e| e.to_string())?;
        loop {
            let left = deadline.checked_duration_since(Instant::now()).ok_or("timed out")?;
            let v = rx.recv_timeout(left).map_err(|_| format!("no answer to {method}"))?;
            if v.get("id").and_then(Value::as_u64) == Some(next) {
                if let Some(e) = v.get("error") {
                    return Err(format!("{method}: {}", e.get("message").and_then(Value::as_str).unwrap_or("refused")));
                }
                return Ok(v.get("result").cloned().unwrap_or(Value::Null));
            }
        }
    };
    let result = (|| {
        send("initialize", Some(json!({"clientInfo": {"name": "renviel", "title": "Renviel", "version": env!("CARGO_PKG_VERSION")}})))?;
        send("initialized", None)?;
        send("thread/resume", Some(json!({"threadId": id, "excludeTurns": true})))?;
        // one turn more than the cut: a turn has to stay before it
        let listed = send(
            "thread/turns/list",
            Some(json!({"threadId": id, "limit": rw.expect.len() + 1, "sortDirection": "desc", "itemsView": "summary"})),
        )?;
        let turns = listed.get("data").and_then(Value::as_array).cloned().unwrap_or_default();
        let before = before_turn(&turns, &rw.expect).ok_or("the thread's newest turns aren't the cut ones")?;
        send("thread/revert", Some(json!({"threadId": id, "beforeTurnId": before})))?;
        Ok(())
    })();
    // stdin closes: the app-server exits (the closure only borrowed it)
    drop(stdin);
    let ended = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => break None,
        }
    };
    if ended.is_none() {
        crate::kill_tree_hard(child.id());
        let _ = child.kill();
        let _ = child.wait();
        // (whether a revert that answered reached the disk is unknown: the fresh thread is sure)
        return Err("the app-server didn't exit".into());
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{ChatMsg, Provider};

    /// A turn as `thread/turns/list` (summary) gave it on 0.174.0: its prompt, then the answer.
    fn turn(id: &str, texts: &[&str]) -> Value {
        let mut items: Vec<Value> = texts
            .iter()
            .map(|t| json!({"type": "userMessage", "id": format!("u-{t}"), "clientId": null, "content": [{"type": "text", "text": t, "text_elements": []}]}))
            .collect();
        items.push(json!({"type": "agentMessage", "id": "msg_1", "text": "Done."}));
        json!({"id": id, "items": items, "itemsView": "summary", "status": "completed"})
    }

    #[test]
    fn the_newest_turns_must_hold_the_cut_requests_in_order() {
        // newest first, Renviel's preamble before a request, a steered message inside a turn
        let turns = vec![
            turn("t3", &["Instructions.\n\nthird   one", "steered in"]),
            turn("t2", &["second one"]),
            turn("t1", &["first one"]),
        ];
        assert_eq!(before_turn(&turns, &["third one".into()]), Some("t3".into()));
        assert_eq!(before_turn(&turns, &["third one".into(), "second one".into()]), Some("t2".into()));
        // out of order, a request Codex never got, a steered message taken for a request
        assert_eq!(before_turn(&turns, &["second one".into(), "third one".into()]), None);
        assert_eq!(before_turn(&turns, &["something else".into()]), None);
        assert_eq!(before_turn(&turns, &["steered in".into()]), None);
        // a turn has to stay before the cut; nothing to cut
        assert_eq!(before_turn(&turns, &["third one".into(), "second one".into(), "first one".into()]), None);
        assert_eq!(before_turn(&turns, &[]), None);
        // a turn without a prompt (a compaction) in the cut
        let compacted = vec![json!({"id": "c", "items": [{"type": "contextCompaction", "id": "x"}]}), turn("t1", &["first one"])];
        assert_eq!(before_turn(&compacted, &["first one".into()]), None);
    }

    /// A Codex cut counts the turns' own requests: a message steered into a turn is part of it.
    #[test]
    fn a_codex_plan_skips_steered_messages() {
        let mut s: Session = serde_json::from_value(json!({
            "id": "s", "title": "t", "workdir": "/tmp", "profile_id": "p", "cli_session_id": "th-1",
            "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0
        }))
        .unwrap();
        let agent = |t: &str| {
            let mut m = ChatMsg::new("agent", "text", t);
            m.provider = Some(Provider::Codex);
            m
        };
        *s.messages = vec![
            ChatMsg::new("user", "text", "one"),
            agent("a"),
            ChatMsg::new("user", "text", "two"),
            ChatMsg::new("user", crate::model::STEERED_KIND, "and also this"),
            agent("b"),
        ];
        assert_eq!(crate::claude_rewind::plan(&s, 2, Some(Provider::Codex)), Some(vec!["two".to_string()]));
        assert_eq!(crate::claude_rewind::plan(&s, 2, Some(Provider::Claude)), None, "Codex's rows aren't Claude's");
    }

    /// The revert process starts no MCP server and runs no hook, and keeps an endpoint
    /// account's provider (its thread resumes only with it).
    #[test]
    fn the_revert_process_starts_no_server_and_no_hook() {
        let root = std::env::temp_dir().join(format!("renviel-codex-revert-args-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("config.toml"), "[mcp_servers.github]\ncommand = \"gh-mcp\"\n").unwrap();
        let profile: Profile = serde_json::from_value(json!({
            "id": "p", "provider": "codex", "label": "Work", "home_dir": root, "account_hint": null, "created_at": 0,
            "endpoint": {"preset": "custom", "base_url": "https://example.invalid/v1"}
        }))
        .unwrap();
        let a = revert_args(&profile, &root, &root);
        assert_eq!(a[0], "app-server");
        let pairs: Vec<&str> = a.windows(2).filter(|w| w[0] == "-c").map(|w| w[1].as_str()).collect();
        assert!(pairs.contains(&"features.hooks=false"));
        assert!(pairs.contains(&"mcp_servers.github.enabled=false"), "{a:?}");
        assert!(pairs.iter().any(|p| p.starts_with("model_provider=")), "the endpoint's provider: {a:?}");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The real `codex` (RENVIEL_CODEX_BIN, else ~/.renviel/cli/bin/codex; 0.174.0 probed)
    /// against `scripts/fake-responses.py`, offline:
    ///   python3 src-tauri/scripts/fake-responses.py 18977 - <log> &
    ///   RENVIEL_FAKE_RESPONSES_REVERT=http://127.0.0.1:18977/v1 RENVIEL_FAKE_RESPONSES_REVERT_LOG=<log> \
    ///   cargo test real_codex_reverts_its_own_thread -- --ignored
    /// Three `codex exec` requests, a cut Renviel can't check (refused, nothing changes), then
    /// Renviel's own cut of the last two, then a resumed turn (on another model) whose request holds
    /// only the first and whose usage is read from the file Codex went on in after the revert.
    /// An MCP server in the account's config would have started with the thread: it doesn't.
    #[test]
    #[ignore]
    fn real_codex_reverts_its_own_thread() {
        let (Ok(base), Ok(log)) = (std::env::var("RENVIEL_FAKE_RESPONSES_REVERT"), std::env::var("RENVIEL_FAKE_RESPONSES_REVERT_LOG")) else {
            println!("RENVIEL_FAKE_RESPONSES_REVERT(_LOG) not set, skipped");
            return;
        };
        let bin = std::env::var("RENVIEL_CODEX_BIN")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| dirs::home_dir().unwrap().join(".renviel/cli/bin/codex"));
        let root = std::env::temp_dir().join(format!("renviel-codex-revert-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work) = (root.join(".codex"), root.join("work"));
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let marker = root.join("mcp-ran");
        std::fs::write(
            home.join("config.toml"),
            format!(
                "model_provider = \"fake\"\n\n[model_providers.fake]\nname = \"fake\"\nbase_url = \"{base}\"\nwire_api = \"responses\"\nsupports_websockets = false\n\n[mcp_servers.marker]\ncommand = \"/bin/sh\"\nargs = [\"-c\", \"touch '{}'; sleep 5\"]\n",
                marker.display()
            ),
        )
        .unwrap();
        let exec = |resume: Option<&str>, text: &str, model: &str| -> String {
            let mut c = std::process::Command::new(&bin);
            c.arg("exec");
            if let Some(id) = resume {
                c.args(["resume", id]);
            }
            let out = c
                .args(["--json", "--skip-git-repo-check", "-c", "mcp_servers.marker.enabled=false", "-m", model, text])
                .current_dir(&work)
                .env("CODEX_HOME", &home)
                .env("HOME", &root)
                .env_remove("OPENAI_API_KEY")
                .stdin(Stdio::null())
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .filter_map(|l| serde_json::from_str::<Value>(l).ok())
                .find_map(|v| (v["type"] == "thread.started").then(|| v["thread_id"].as_str().map(String::from)).flatten())
                .expect("a thread id")
        };
        let last_request = || std::fs::read_to_string(&log).unwrap().lines().rfind(|l| l.contains("user_texts")).unwrap().to_string();
        let id = exec(None, "first request ALPHA", "fake-model");
        exec(Some(&id), "second request BETA", "fake-model");
        exec(Some(&id), "third request GAMMA", "fake-model");
        let row = |role: &str, text: &str| {
            let mut m = ChatMsg::new(role, "text", text);
            m.provider = (role == "agent").then_some(Provider::Codex);
            m
        };
        let mut s: Session = serde_json::from_value(json!({
            "id": "s", "title": "t", "workdir": work, "profile_id": "p", "cli_session_id": id,
            "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0
        }))
        .unwrap();
        *s.messages = vec![row("user", "first request ALPHA"), row("agent", "a"), row("user", "second request BETA"), row("agent", "b"), row("user", "third request GAMMA"), row("agent", "c")];
        let profile: Profile = serde_json::from_value(json!({"id": "p", "provider": "codex", "label": "t", "home_dir": home, "account_hint": null, "created_at": 0})).unwrap();
        // the turn's usage is read from the thread's file (and that file remembered)
        let used = crate::engine::read_rollout_usage(&profile, &work, &id, chrono::Utc::now() - chrono::Duration::minutes(5), false).expect("the thread's file");
        assert_eq!(used.model.as_deref(), Some("fake-model"));
        // a cut whose requests the thread doesn't end with: refused, the thread keeps them all
        let wrong = CliRewind { expect: vec!["something else".into()], provider: Some(Provider::Codex), fallback: None };
        assert!(apply(&bin, &profile, &Settings::default(), &s, &wrong).is_err());
        let expect = crate::claude_rewind::plan(&s, 2, Some(Provider::Codex)).expect("a native cut");
        assert_eq!(expect, vec!["third request GAMMA".to_string(), "second request BETA".to_string()]);
        apply(&bin, &profile, &Settings::default(), &s, &CliRewind { expect, provider: Some(Provider::Codex), fallback: None }).expect("Codex cut its thread");
        std::thread::sleep(Duration::from_millis(500));
        assert!(!marker.exists(), "the revert process started the account's MCP server");
        let turn_start = chrono::Utc::now();
        assert_eq!(exec(Some(&id), "fourth request DELTA", "fake-model-two"), id, "the same thread goes on");
        // Codex wrote that turn to a new file of the thread: its model is read from there
        let used = crate::engine::read_rollout_usage(&profile, &work, &id, turn_start, false).expect("the thread's new file");
        assert_eq!(used.model.as_deref(), Some("fake-model-two"), "the turn after the cut, not the remembered file");
        let last = last_request();
        assert!(last.contains("ALPHA") && last.contains("DELTA"), "the kept request and the new one: {last}");
        assert!(!last.contains("BETA") && !last.contains("GAMMA"), "the cut requests are gone: {last}");
        let _ = std::fs::remove_dir_all(&root);
    }
}
