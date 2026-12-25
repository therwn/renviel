//! Cutting a Claude conversation in Claude's own session.
//!
//! An edit, a retry or a rewind cuts the transcript at a request. Every CLI used to lose its own
//! session there: the next turn started a fresh one with the kept transcript as a note
//! (`handoff::retry_seed`), so the agent lost its own context and the prompt cache. Claude Code
//! can cut its session itself: the `rewind_conversation` control request of its stream-json
//! input (`target_message_uuid` = a user message; the message and everything after it go).
//!
//! Probed on 2.1.332 against `scripts/fake-anthropic.py` (2026-11-26):
//! * a `-p --resume <id> --input-format stream-json` process that sends only `initialize` and the
//!   rewind answers `{"rewound": true, …}` in ~0.2 s, sends nothing to the model, and the cut is
//!   kept: the next `--resume` turn's request holds the earlier messages and not the cut ones;
//! * only the LAST request of the live chain can be the target (an earlier one answers
//!   `{"rewound": false, "reason": "stale_target"}`), so a deeper cut rewinds the requests one by
//!   one, newest first — which works to any depth;
//! * the live chain is in the session file (`<CLAUDE_CONFIG_DIR>/projects/<folder>/<id>.jsonl`):
//!   rows linked by `parentUuid`, the leaf named by the newest `last-prompt` row's `leafUuid`
//!   (after a rewind-only process the file's last rows are the cut branch's).
//!
//! Renviel cuts natively only when it can check what it cuts: the newest requests of the live
//! chain must hold the texts of the requests Renviel cut, in order. Anything else (a `/command`, a
//! compaction, another account's turn in the cut, a file it can't read, a refused rewind) falls
//! back to the fresh session with the note.
//!
//! The plan (`plan`, `CliRewind`) is shared with Codex, whose app-server cuts its own thread
//! (`thread/revert`, codex_rewind.rs).

use crate::model::{ChatMsg, Profile, Provider, Session, Settings};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

/// A cut the CLI's own session still has to make before the next turn.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct CliRewind {
    /// the cut requests' texts, newest first: the CLI rewinds that many of its newest
    /// requests, each checked against its text
    pub expect: Vec<String>,
    /// the CLI whose session makes the cut: Claude, or Codex (codex_rewind.rs). A plan stored
    /// before Codex could cut has none and was Claude's
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<Provider>,
    /// what the next turn carries when the CLI's cut fails: the kept transcript as a note
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback: Option<String>,
}

/// The longest a native cut may take (spawn, the requests, the exit).
const CAP: Duration = Duration::from_secs(20);
/// How much of a request's text is compared (the CLI's copy carries Renviel's preamble).
const COMPARE: usize = 200;

/// The texts of the requests a cut at `keep` drops, newest first, when the CLI's own session
/// can make it: the session is a Claude or a Codex one (codex_rewind.rs) with a CLI session and
/// no fork waiting, the cut holds only this account's own turns (no switch, no compaction, no
/// system note that changed the CLI session), a request stays before it, and every cut request
/// is plain text the CLI received as such (not a `/command`). A Codex turn holds the messages
/// steered into it (`model::is_steered_at`), so only the turns' own requests count there;
/// Claude keeps a steered message as a request of its own in its session file.
pub fn plan(session: &Session, keep: usize, own: Option<Provider>) -> Option<Vec<String>> {
    let own = own.filter(|p| matches!(p, Provider::Claude | Provider::Codex))?;
    if session.cli_session_id.is_none() || session.fork_pending {
        return None;
    }
    let keep = keep.min(session.messages.len());
    let (kept, cut) = session.messages.split_at(keep);
    if !kept.iter().any(|m| m.role == "user") {
        return None;
    }
    if cut.iter().any(|m| m.role == "system" && matches!(m.kind.as_str(), "switch" | "compact" | "handoff")) {
        return None;
    }
    // another provider's row in the cut: not this CLI session's turn
    if cut.iter().any(|m| m.provider.is_some_and(|p| p != own)) {
        return None;
    }
    let requests: Vec<&ChatMsg> = cut
        .iter()
        .enumerate()
        .filter(|(i, m)| m.role == "user" && !(own == Provider::Codex && crate::model::is_steered_at(&session.messages, keep + i)))
        .map(|(_, m)| m)
        .collect();
    if requests.is_empty() || requests.iter().any(|m| m.text.trim().is_empty() || m.text.trim_start().starts_with('/')) {
        return None;
    }
    Some(requests.iter().rev().map(|m| m.text.clone()).collect())
}

/// Whitespace collapsed, for comparing a request with the CLI's copy of it.
fn flat(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The CLI's copy holds Renviel's request (it may carry instructions, a note or attachments
/// around it): the request's first `COMPARE` characters appear in it.
pub(crate) fn holds(cli: &str, request: &str) -> bool {
    let want: String = flat(request).chars().take(COMPARE).collect();
    !want.is_empty() && flat(cli).contains(&want)
}

/// A user row's text: a string, or the text blocks of a content list. None for a tool result.
fn user_text(row: &Value) -> Option<String> {
    let content = row.pointer("/message/content")?;
    match content {
        Value::String(s) => Some(s.clone()),
        Value::Array(blocks) => {
            if blocks.iter().any(|b| b.get("type").and_then(Value::as_str) == Some("tool_result")) {
                return None;
            }
            Some(blocks.iter().filter(|b| b.get("type").and_then(Value::as_str) == Some("text")).filter_map(|b| b.get("text").and_then(Value::as_str)).collect())
        }
        _ => None,
    }
}

/// The requests of the session file's live chain, oldest first: (uuid, text). The leaf is the
/// newest `last-prompt` row's `leafUuid` (else the newest row with a uuid); the chain runs back
/// through `parentUuid`. Meta rows and tool results are no requests.
pub fn live_requests(text: &str) -> Vec<(String, String)> {
    let mut rows: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    let mut leaf: Option<String> = None;
    let mut newest: Option<String> = None;
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v.get("type").and_then(Value::as_str) == Some("last-prompt") {
            if let Some(l) = v.get("leafUuid").and_then(Value::as_str) {
                leaf = Some(l.to_string());
            }
            continue;
        }
        if let Some(u) = v.get("uuid").and_then(Value::as_str) {
            newest = Some(u.to_string());
            rows.insert(u.to_string(), v);
        }
    }
    let mut at = leaf.filter(|l| rows.contains_key(l)).or(newest);
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    while let Some(u) = at {
        if !seen.insert(u.clone()) {
            break;
        }
        let Some(row) = rows.get(&u) else { break };
        if row.get("type").and_then(Value::as_str) == Some("user") && row.get("isMeta").and_then(Value::as_bool) != Some(true) {
            if let Some(t) = user_text(row) {
                out.push((u.clone(), t));
            }
        }
        at = row.get("parentUuid").and_then(Value::as_str).map(String::from);
    }
    out.reverse();
    out
}

/// The uuids to rewind, newest first: the live chain's newest requests, one per expected text,
/// each holding its text. None when they don't line up.
pub fn targets(requests: &[(String, String)], expect: &[String]) -> Option<Vec<String>> {
    if expect.is_empty() || requests.len() <= expect.len() {
        // a request has to stay before the cut
        return None;
    }
    requests.iter().rev().zip(expect).map(|((u, cli), want)| holds(cli, want).then(|| u.clone())).collect()
}

/// The session file of CLI session `id` under the account's Claude home (`projects/<folder>/`).
fn session_file(home: &Path, id: &str) -> Option<PathBuf> {
    let name = format!("{id}.jsonl");
    std::fs::read_dir(home.join("projects"))
        .ok()?
        .flatten()
        .map(|d| d.path().join(&name))
        .find(|p| p.is_file())
}

/// The rewind process's arguments. It only answers control requests, so it never needs the
/// folder's project configuration: `--setting-sources user --strict-mcp-config` always, whatever
/// the folder's trust (folder_trust.rs). Without them 2.1.326 ran the folder's SessionStart and
/// SessionEnd hooks in this process, an untrusted folder's too (probed 2026-12-02).
fn rewind_args(id: &str) -> [&str; 11] {
    [
        "-p",
        "--resume",
        id,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--setting-sources",
        "user",
        "--strict-mcp-config",
    ]
}

/// Makes the cut in the CLI's own session: reads its live chain, checks the newest requests are
/// the cut ones, then rewinds them one by one (newest first) in a short `--resume` process run
/// as the account. Err = nothing (or not all) was cut; the caller falls back to the note.
pub fn apply(bin: &Path, profile: &Profile, settings: &Settings, session: &Session, rw: &CliRewind) -> Result<(), String> {
    let id = session.cli_session_id.as_deref().ok_or("no CLI session")?;
    // (a flag-looking id never reaches the argument list)
    if id.starts_with('-') || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("odd session id".into());
    }
    let home = profile.home_dir.clone().unwrap_or_else(|| Provider::Claude.default_home());
    let file = session_file(&home, id).ok_or("no session file")?;
    let text = std::fs::read_to_string(&file).map_err(|e| e.to_string())?;
    let uuids = targets(&live_requests(&text), &rw.expect).ok_or("the session's newest requests aren't the cut ones")?;

    let mut cmd = crate::engine::base_std_command(bin);
    cmd.args(rewind_args(id));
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
    // Claude finds a session by its folder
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
    // the answers, read on their own thread so the deadline holds
    let (tx, rx) = std::sync::mpsc::channel::<Value>();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                if v.get("type").and_then(Value::as_str) == Some("control_response") && tx.send(v).is_err() {
                    break;
                }
            }
        }
    });
    let deadline = Instant::now() + CAP;
    let mut ask = |req_id: &str, request: Value| -> Result<Value, String> {
        let line = serde_json::json!({"type": "control_request", "request_id": req_id, "request": request});
        writeln!(stdin, "{line}").map_err(|e| e.to_string())?;
        stdin.flush().map_err(|e| e.to_string())?;
        loop {
            let left = deadline.checked_duration_since(Instant::now()).ok_or("timed out")?;
            let v = rx.recv_timeout(left).map_err(|_| "no answer".to_string())?;
            if v.pointer("/response/request_id").and_then(Value::as_str) == Some(req_id) {
                if v.pointer("/response/subtype").and_then(Value::as_str) != Some("success") {
                    return Err(v.pointer("/response/error").and_then(Value::as_str).unwrap_or("refused").to_string());
                }
                return Ok(v.pointer("/response/response").cloned().unwrap_or(Value::Null));
            }
        }
    };
    let result = (|| {
        ask("rv-init", serde_json::json!({"subtype": "initialize"}))?;
        for (n, uuid) in uuids.iter().enumerate() {
            let r = ask(&format!("rv-{n}"), serde_json::json!({"subtype": "rewind_conversation", "target_message_uuid": uuid}))?;
            if r.get("rewound").and_then(Value::as_bool) != Some(true) {
                return Err(format!("not rewound: {}", r.get("reason").and_then(Value::as_str).unwrap_or("no reason")));
            }
        }
        Ok(())
    })();
    // stdin closes: the CLI saves and exits (the closure only borrowed it)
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
        return Err("the CLI didn't exit".into());
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(rows: &[(&str, &str)]) -> Session {
        let messages: Vec<Value> = rows
            .iter()
            .map(|(role, text)| serde_json::json!({"role": role, "kind": "text", "text": text, "ts": 0, "provider": if *role == "agent" { serde_json::json!("claude") } else { Value::Null }}))
            .collect();
        serde_json::from_value(serde_json::json!({
            "id": "s", "title": "t", "workdir": "/tmp", "profile_id": "p", "cli_session_id": "a2fc71c2-3c30-4094-a506-abce78c12c51",
            "messages": messages, "handoffs": [], "created_at": 0, "updated_at": 0
        }))
        .unwrap()
    }

    /// The shape of a Claude 2.1.332 session file after rewinds (synthetic, from the probe's):
    /// a cut branch (GAMMA) stays in the file, the live leaf is the newest `last-prompt`'s.
    const FILE: &str = r#"{"type":"queue-operation","operation":"enqueue","sessionId":"s"}
{"type":"user","uuid":"u1","parentUuid":null,"message":{"role":"user","content":"first message ALPHA"}}
{"type":"attachment","uuid":"a1","parentUuid":"u1"}
{"type":"assistant","uuid":"r1","parentUuid":"a1","message":{"content":[{"type":"text","text":"reply"}]}}
{"type":"user","uuid":"m1","parentUuid":"r1","isMeta":true,"message":{"role":"user","content":"<system-reminder>x</system-reminder>"}}
{"type":"user","uuid":"u2","parentUuid":"m1","message":{"role":"user","content":[{"type":"text","text":"Instructions.\n\nsecond   message\nBETA"}]}}
{"type":"assistant","uuid":"r2","parentUuid":"u2","message":{"content":[{"type":"tool_use","id":"t1"}]}}
{"type":"user","uuid":"tr","parentUuid":"r2","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}
{"type":"assistant","uuid":"r2b","parentUuid":"tr","message":{"content":[{"type":"text","text":"done"}]}}
{"type":"last-prompt","leafUuid":"r2b","sessionId":"s"}
{"type":"user","uuid":"u3","parentUuid":"r2b","message":{"role":"user","content":"third message GAMMA"}}
{"type":"assistant","uuid":"r3","parentUuid":"u3","message":{"content":[{"type":"text","text":"reply"}]}}
{"type":"last-prompt","leafUuid":"r2b","explicit":true,"rewound":true,"cutUuid":"u3","sessionId":"s"}
"#;

    #[test]
    fn the_live_chain_follows_the_newest_leaf_past_a_cut_branch() {
        let live = live_requests(FILE);
        assert_eq!(live.iter().map(|(u, _)| u.as_str()).collect::<Vec<_>>(), vec!["u1", "u2"], "no meta row, no tool result, not the cut GAMMA");
        assert_eq!(live[1].1, "Instructions.\n\nsecond   message\nBETA");
    }

    #[test]
    fn the_newest_requests_must_hold_the_cut_texts_in_order() {
        let live = vec![("u1".to_string(), "first".to_string()), ("u2".to_string(), "Note.\n\nsecond one".to_string()), ("u3".to_string(), "third".to_string())];
        assert_eq!(targets(&live, &["third".into(), "second one".into()]), Some(vec!["u3".to_string(), "u2".to_string()]));
        // out of order, or a text the CLI never got: no native cut
        assert_eq!(targets(&live, &["second one".into(), "third".into()]), None);
        assert_eq!(targets(&live, &["something else".into()]), None);
        // a request must stay before the cut
        assert_eq!(targets(&live, &["third".into(), "second one".into(), "first".into()]), None);
        assert_eq!(targets(&live, &[]), None);
    }

    /// The real `claude` (RENVIEL_CLAUDE_BIN, 2.1.332 probed) against `scripts/fake-anthropic.py`
    /// (RENVIEL_FAKE_ANTHROPIC + its log at RENVIEL_FAKE_ANTHROPIC_LOG): three requests, then
    /// Renviel's own cut of the last two, then a resumed turn that holds only the first.
    #[test]
    #[ignore]
    fn real_claude_cuts_its_own_session() {
        let (Ok(bin), Ok(base), Ok(log)) = (std::env::var("RENVIEL_CLAUDE_BIN"), std::env::var("RENVIEL_FAKE_ANTHROPIC"), std::env::var("RENVIEL_FAKE_ANTHROPIC_LOG")) else {
            println!("RENVIEL_CLAUDE_BIN / RENVIEL_FAKE_ANTHROPIC(_LOG) not set, skipped");
            return;
        };
        let root = std::env::temp_dir().join(format!("renviel-claude-rewind-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work) = (root.join("home"), root.join("work"));
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let turn = |resume: Option<&str>, text: &str| -> String {
            let mut c = std::process::Command::new(&bin);
            c.args(["-p", "--output-format", "stream-json", "--verbose", "--model", "claude-sonnet-5-5"]);
            if let Some(id) = resume {
                c.args(["--resume", id]);
            }
            let out = c
                .arg(text)
                .current_dir(&work)
                .env("CLAUDE_CONFIG_DIR", &home)
                .env("ANTHROPIC_BASE_URL", &base)
                .env("ANTHROPIC_API_KEY", "sk-ant-fake")
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .find_map(|l| serde_json::from_str::<Value>(l).ok()?.get("session_id")?.as_str().map(String::from))
                .expect("a session id")
        };
        let id = turn(None, "first request ALPHA");
        turn(Some(&id), "second request BETA");
        turn(Some(&id), "third request GAMMA");
        let mut s = session(&[("user", "first request ALPHA"), ("agent", "a"), ("user", "second request BETA"), ("agent", "b"), ("user", "third request GAMMA"), ("agent", "c")]);
        s.cli_session_id = Some(id.clone());
        s.workdir = work.clone();
        let expect = plan(&s, 2, Some(Provider::Claude)).expect("a native cut");
        let profile: Profile = serde_json::from_value(serde_json::json!({"id": "p", "provider": "claude", "label": "t", "home_dir": home, "account_hint": null, "created_at": 0})).unwrap();
        // the folder now holds project hooks (an untrusted clone's, say): the rewind runs none
        let marker = root.join("hook-ran");
        let hook = serde_json::json!({"hooks": [{"type": "command", "command": format!("touch '{}'", marker.display())}]});
        std::fs::create_dir_all(work.join(".claude")).unwrap();
        std::fs::write(work.join(".claude/settings.json"), serde_json::json!({"hooks": {"SessionStart": [hook], "SessionEnd": [hook]}}).to_string()).unwrap();
        apply(Path::new(&bin), &profile, &Settings::default(), &s, &CliRewind { expect, provider: Some(Provider::Claude), fallback: None }).expect("the CLI cut its session");
        assert!(!marker.exists(), "the rewind process ran the folder's hooks");
        std::fs::remove_dir_all(work.join(".claude")).unwrap();
        turn(Some(&id), "fourth request DELTA");
        let last = std::fs::read_to_string(&log).unwrap().lines().rfind(|l| !l.trim().is_empty()).unwrap().to_string();
        assert!(last.contains("ALPHA") && last.contains("DELTA"), "the kept request and the new one");
        assert!(!last.contains("BETA") && !last.contains("GAMMA"), "the cut requests are gone");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The rewind process never loads the folder's project configuration
    /// (hooks, `.mcp.json`, skills): it only answers control requests.
    #[test]
    fn the_rewind_process_reads_only_the_accounts_own_settings() {
        let a = rewind_args("a2fc71c2-3c30-4094-a506-abce78c12c51");
        let at = a.iter().position(|x| *x == "--setting-sources").expect("--setting-sources");
        assert_eq!(a[at + 1], "user");
        assert!(a.contains(&"--strict-mcp-config"));
        assert_eq!(&a[..3], &["-p", "--resume", "a2fc71c2-3c30-4094-a506-abce78c12c51"]);
    }

    #[test]
    fn only_a_claude_cut_of_its_own_plain_requests_is_made_natively() {
        let s = session(&[("user", "one"), ("agent", "a"), ("user", "two"), ("agent", "b"), ("user", "three"), ("agent", "c")]);
        assert_eq!(plan(&s, 2, Some(Provider::Claude)), Some(vec!["three".to_string(), "two".to_string()]));
        // another provider, no CLI session, a fork waiting, nothing kept
        assert_eq!(plan(&s, 2, Some(Provider::OpenCode)), None);
        assert_eq!(plan(&s, 2, Some(Provider::Codex)), None, "Claude's rows aren't Codex's turns");
        let mut none = s.clone();
        none.cli_session_id = None;
        assert_eq!(plan(&none, 2, Some(Provider::Claude)), None);
        let mut fork = s.clone();
        fork.fork_pending = true;
        assert_eq!(plan(&fork, 2, Some(Provider::Claude)), None);
        assert_eq!(plan(&s, 0, Some(Provider::Claude)), None);
        // a /command in the cut, a switch, another account's reply
        let cmd = session(&[("user", "one"), ("agent", "a"), ("user", "/compact")]);
        assert_eq!(plan(&cmd, 2, Some(Provider::Claude)), None);
        let mut switched = s.clone();
        switched.messages.insert(3, ChatMsg::new("system", "switch", "{}"));
        assert_eq!(plan(&switched, 2, Some(Provider::Claude)), None);
        let mut other = s.clone();
        other.messages[3].provider = Some(Provider::Codex);
        assert_eq!(plan(&other, 2, Some(Provider::Claude)), None);
    }
}
