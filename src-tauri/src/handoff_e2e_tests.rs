//! The handoff end to end, on the real CLIs against the fake APIs (no account):
//! a Codex turn edits the folder and runs a command, the session switches to
//! Claude the way the app does (fresh CLI session, the note prepended to the
//! next message as `sendTo` does), then back to Codex. Checks that the note
//! reaches each model whole, names the earlier work, and that the new agent
//! finds that work in the folder.
//!   python3 src-tauri/scripts/fake-responses.py 18961 true <rlog> &
//!   python3 src-tauri/scripts/fake-anthropic.py 18962 <alog> &
//!   RENVIEL_FAKE_RESPONSES=http://127.0.0.1:18961/v1 RENVIEL_FAKE_RESPONSES_LOG=<rlog> \
//!   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18962 RENVIEL_FAKE_ANTHROPIC_LOG=<alog> \
//!   RENVIEL_CODEX_BIN=<codex> RENVIEL_CLAUDE_BIN=<claude> \
//!   cargo test real_handoff_codex_claude_codex -- --ignored --nocapture

use crate::model::{ChatMsg, FileStat, Provider, Session, StreamEvent, TurnMeta};
use crate::{checkpoint, engine, handoff};
use serde_json::Value;
use std::path::{Path, PathBuf};

fn env(k: &str) -> String {
    std::env::var(k).unwrap_or_else(|_| panic!("{k}"))
}

fn session(work: &Path) -> Session {
    let mut s: Session = serde_json::from_value(serde_json::json!({
        "id": "e2e", "title": "t", "workdir": work, "profile_id": "codex-a",
        "cli_session_id": null, "messages": [], "handoffs": [],
        "created_at": 0, "updated_at": 0
    }))
    .unwrap();
    s.messages.clear();
    s
}

/// what run_turn keeps of a turn: the tool rows, the reply, the files the
/// checkpoints saw (the runner's bookkeeping, reduced to what the note reads)
fn record(sess: &mut Session, provider: Provider, stdout: &str, pre: Option<String>, post: Option<String>) -> Option<String> {
    let mut cli_id = None;
    let mut reply = String::new();
    for line in stdout.lines() {
        for ev in engine::parse_event(provider, line) {
            match ev {
                StreamEvent::SessionStarted { cli_session_id } => cli_id = Some(cli_session_id),
                StreamEvent::Tool { name, detail, .. } | StreamEvent::ToolStart { name, detail, .. } => {
                    if !sess.messages.iter().any(|m| m.role == "tool" && m.text == detail) {
                        sess.messages.push(ChatMsg::new("tool", &name, &detail));
                    }
                }
                StreamEvent::Text { text } => reply = text,
                StreamEvent::TextDelta { text } => reply.push_str(&text),
                _ => {}
            }
        }
    }
    let files: Vec<FileStat> = match (&pre, &post) {
        (Some(a), Some(b)) => checkpoint::diff_files(&sess.workdir, a, b).unwrap_or_default(),
        _ => Vec::new(),
    };
    let mut m = ChatMsg::new("agent", "text", reply.trim());
    m.turn = Some(TurnMeta { pre, post, files, ..Default::default() });
    sess.messages.push(m);
    cli_id
}

/// the switch as switch_provider + sendTo do it: a divider, a fresh CLI
/// session, the note in front of the typed text (the transcript keeps the text)
fn switch(sess: &mut Session, from: &str, to: Provider) -> String {
    let note = handoff::render_handoff(sess, from, false);
    let mut div = ChatMsg::new("system", "switch", serde_json::json!({"from": {"label": from}, "to": {"provider": to}}).to_string());
    div.detail = Some(note.clone());
    sess.messages.push(div);
    sess.cli_session_id = None;
    note
}

// danger-full-access: codex's own seatbelt can't nest inside the sandbox-exec the test runs under
fn codex(bin: &str, base: &str, home: &Path, work: &Path, prompt: &str) -> String {
    let out = std::process::Command::new(bin)
        .args(["exec", "--json", "--skip-git-repo-check", "-s", "danger-full-access"])
        .arg("-C")
        .arg(work)
        .args(["-c", "model_provider=\"fake\"", "-c"])
        .arg(format!("model_providers.fake={{name=\"fake\",base_url=\"{base}\",wire_api=\"responses\",supports_websockets=false}}"))
        .args(["-m", "fake-model"])
        .arg(prompt)
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("HOME", home.parent().unwrap())
        .env("CODEX_HOME", home)
        .current_dir(work)
        .stdin(std::process::Stdio::null())
        .output()
        .expect("codex runs");
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn claude(bin: &str, base: &str, home: &Path, work: &Path, prompt: &str) -> String {
    let mut cmd = std::process::Command::new(bin);
    // the prompt right after -p: --allowedTools takes every argument after it
    cmd.arg("-p")
        .arg(prompt)
        .args(["--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits", "--allowedTools", "Bash,Read"])
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("HOME", home.parent().unwrap())
        .env("CLAUDE_CONFIG_DIR", home)
        .env("ANTHROPIC_BASE_URL", base)
        .env("ANTHROPIC_API_KEY", "sk-ant-fake")
        .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
        .current_dir(work)
        .stdin(std::process::Stdio::null());
    let out = cmd.output().expect("claude runs");
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// the text of every user message Claude sent the fake (full request bodies)
fn claude_user_texts(log: &str) -> Vec<String> {
    let dir = PathBuf::from(format!("{log}.bodies"));
    let mut files: Vec<PathBuf> = std::fs::read_dir(&dir).map(|d| d.flatten().map(|e| e.path()).collect()).unwrap_or_default();
    files.sort();
    let mut out = Vec::new();
    for f in files {
        let Ok(v) = serde_json::from_str::<Value>(&std::fs::read_to_string(&f).unwrap_or_default()) else { continue };
        for m in v["messages"].as_array().into_iter().flatten().filter(|m| m["role"] == "user") {
            match &m["content"] {
                Value::String(s) => out.push(s.clone()),
                Value::Array(parts) => out.extend(parts.iter().filter_map(|p| p["text"].as_str().map(String::from))),
                _ => {}
            }
        }
    }
    out
}

#[test]
#[ignore]
fn real_handoff_codex_claude_codex() {
    let (rbase, rlog) = (env("RENVIEL_FAKE_RESPONSES"), env("RENVIEL_FAKE_RESPONSES_LOG"));
    let (abase, alog) = (env("RENVIEL_FAKE_ANTHROPIC"), env("RENVIEL_FAKE_ANTHROPIC_LOG"));
    let (cbin, kbin) = (env("RENVIEL_CODEX_BIN"), env("RENVIEL_CLAUDE_BIN"));
    let root = std::env::temp_dir().join(format!("renviel-handoff-e2e-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let (chome, khome, work) = (root.join("codex-home"), root.join("claude-home"), root.join("work"));
    for d in [&chome, &khome, &work] {
        std::fs::create_dir_all(d).unwrap();
    }
    std::fs::write(work.join("app.py"), "print('v1')\n").unwrap();
    let mut sess = session(&work);

    // 1) Codex does the first piece of work
    let ask1 = "RUN: printf 'TODO: wire the login form\\n' > notes.md && sed -i.bak s/v1/v2/ app.py && rm app.py.bak";
    sess.messages.push(ChatMsg::new("user", "text", ask1));
    let pre = checkpoint::snapshot(&work);
    let out1 = codex(&cbin, &rbase, &chome, &work, ask1);
    let post = checkpoint::snapshot(&work);
    let cid = record(&mut sess, Provider::Codex, &out1, pre, post);
    assert!(cid.is_some(), "codex started a thread: {out1}");
    assert_eq!(std::fs::read_to_string(work.join("app.py")).unwrap(), "print('v2')\n");
    sess.cli_session_id = cid;

    // 2) switch to Claude; its first message asks it to read what Codex wrote
    let note1 = switch(&mut sess, "Codex (account \"Work\")", Provider::Claude);
    println!("----- note Codex → Claude ({} chars)\n{note1}\n-----", note1.chars().count());
    for want in ["[Handoff]", "Codex (account \"Work\")", "Task: RUN: printf", "notes.md", "app.py", "Recent commands:", "Previous agent's last reply:"] {
        assert!(note1.contains(want), "the note names {want:?}:\n{note1}");
    }
    let ask2 = "READ:[notes.md] What is left to do?";
    sess.messages.push(ChatMsg::new("user", "text", ask2));
    let pre = checkpoint::snapshot(&work);
    let out2 = claude(&kbin, &abase, &khome, &work, &format!("{note1}\n\n{ask2}"));
    let post = checkpoint::snapshot(&work);
    assert!(out2.contains("\"type\":\"result\""), "the Claude turn finished: {out2}");
    let texts = claude_user_texts(&alog);
    let first = texts.iter().find(|t| t.contains("[Handoff]")).expect("the note reached Claude");
    assert!(first.contains(&note1), "the note reached Claude whole");
    assert!(first.trim_end().ends_with(ask2), "the typed message follows the note");
    // Claude found Codex's work in the folder (the Read tool result came back)
    assert!(texts.iter().any(|t| t.contains("TODO: wire the login form")) || out2.contains("TODO: wire the login form"),
        "Claude read the file Codex wrote: {out2}");
    let kid = record(&mut sess, Provider::Claude, &out2, pre, post);
    sess.cli_session_id = kid;

    // 2b) a Claude `/command` right after a switch: behind the note (what was
    // sent before split_silent_prefix) Claude Code doesn't run it; split, it does
    std::fs::create_dir_all(khome.join("commands")).unwrap();
    std::fs::write(khome.join("commands").join("notes-left.md"), "SAY:[EXPANDED-COMMAND-7]\n").unwrap();
    let joined = format!("{note1}\n\n/notes-left");
    let behind = claude(&kbin, &abase, &khome, &work, &joined);
    assert!(behind.contains("\"type\":\"result\"") && !behind.contains("EXPANDED-COMMAND-7"), "a note in front stops the command: {behind}");
    let (typed, waits) = crate::split_silent_prefix(Provider::Claude, &joined, Some("/notes-left")).expect("split");
    assert_eq!(waits, note1.trim());
    let ran = claude(&kbin, &abase, &khome, &work, &typed);
    assert!(ran.contains("EXPANDED-COMMAND-7"), "the command as typed runs: {ran}");

    // 3) back to Codex: the note names Claude now and still carries the task
    let note2 = switch(&mut sess, "Claude (account \"Personal\")", Provider::Codex);
    println!("----- note Claude → Codex ({} chars)\n{note2}\n-----", note2.chars().count());
    for want in ["Claude (account \"Personal\")", "Task: RUN: printf", "Later requests:", "READ:[notes.md]", "notes.md", "app.py"] {
        assert!(note2.contains(want), "the second note names {want:?}:\n{note2}");
    }
    let before = std::fs::read_to_string(&rlog).unwrap_or_default().len();
    let ask3 = "RUN: cat notes.md";
    // another Codex account: a home of its own, nothing of the first thread
    std::fs::create_dir_all(root.join("codex-home-2")).unwrap();
    let out3 = codex(&cbin, &rbase, &root.join("codex-home-2"), &work, &format!("{note2}\n\n{ask3}"));
    assert!(out3.contains("turn.completed"), "the second Codex turn finished: {out3}");
    let log = std::fs::read_to_string(&rlog).unwrap_or_default();
    assert!(log[before..].contains("[Handoff] You are taking over this task from Claude"), "the note reached Codex: {}", &log[before..]);
    let _ = std::fs::remove_dir_all(&root);
}
