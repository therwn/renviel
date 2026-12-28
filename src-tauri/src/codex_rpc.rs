//! Codex turns over `codex app-server` — JSON-RPC over stdio (protocol
//! generated from codex-cli 0.157.1 with `codex app-server generate-ts`):
//! initialize → thread/start | thread/resume → turn/start. Notifications
//! become the StreamEvents a `codex exec --json` turn produces — plus what
//! exec can't give: the answer and the reasoning summary STREAM (exec only
//! prints a message once it is complete), and, in Supervised mode, approval
//! requests (a command to run, files to change) show up in the chat as
//! `Approval` events; the person's answer (`answer`, from the
//! `answer_approval` command) goes back as the response. Every other
//! permission mode declines what it is asked, as `exec` does (it can't
//! ask). A question the model asks (`item/tool/requestUserInput`) is a
//! question card on any turn a person watches (`answer_question`), and gets
//! no answers at once on an unattended one. The runner (main.rs
//! run_attempt) reads the lines and closes the server once the turn completed.
//!
//! What the server reports besides tool calls is kept in the chat's own
//! words: sub-agents (`collabAgentToolCall`, `subAgentActivity` and their
//! threads' own notifications) become the live agents card
//! (`Subagent` / `SubagentStep` / `SubagentDone`, keyed by thread id) and a
//! tool row per call; a compaction, review mode, goal changes, a model
//! reroute, an automatic approval review that denied something, hooks that
//! blocked, deprecation and guardian warnings become `Info` notices, which
//! the runner keeps as quiet `system/info` rows. Items and notifications this
//! file doesn't know are ignored: they never stall the stream or the turn's
//! `Done`.

use crate::engine;
use crate::model::{AgentOption, AgentQuestion, ImageSource, PlanItem, StreamEvent};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::time::Duration;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};

/// What a permission mode means to the app-server: the sandbox and approval
/// behaviour `codex exec`'s flags give — compared on codex-cli 0.157.1
/// (a write inside the folder passes, one outside it is refused in
/// workspace-write, read-only refuses both, full access allows both; see
/// the engine test `codex_policy_matches_exec_flags`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Policy {
    pub sandbox: &'static str,
    pub approval: &'static str,
    pub reviewer: &'static str,
    /// approval requests wait for the person; otherwise they are declined
    pub supervised: bool,
}

pub fn policy(perm: &str) -> Policy {
    let p = |sandbox, approval, reviewer, supervised| Policy { sandbox, approval, reviewer, supervised };
    match perm {
        // codex asks before anything but its trusted read-only commands, and
        // the person — not codex's automatic reviewer — answers
        "supervised" => p("workspace-write", "untrusted", "user", true),
        // `--approve-for-me`: escalations go to codex's automatic reviewer
        "full-auto" => p("workspace-write", "on-request", "auto_review", false),
        "plan" | "read-only" => p("read-only", "never", "user", false),
        "danger-full-access" => p("danger-full-access", "never", "user", false),
        _ => p("workspace-write", "never", "user", false),
    }
}

pub enum Outgoing {
    Line(String),
    /// ends the writer: stdin closes and the server shuts down
    Close,
}

/// What one turn asks for.
#[derive(Clone, Debug)]
pub struct TurnSpec {
    pub policy: Policy,
    /// the codex thread to continue (Session.cli_session_id)
    pub resume: Option<String>,
    pub cwd: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub prompt: String,
    /// image attachments (localImage inputs)
    pub images: Vec<String>,
    /// nobody watches this turn (an automation, the issue queue): a question
    /// Codex asks is answered at once with no answers, never left waiting
    pub unattended: bool,
    /// `/compact`: the resumed thread is compacted (`thread/compact/start`)
    /// instead of a turn being started; the turn ends with the compaction
    pub compact: bool,
    /// Codex's own reviewer (`review/start`, the CLI's `/review`) on a new
    /// thread instead of a turn: the review target (`{"type":
    /// "uncommittedChanges"}` / `{"type": "baseBranch", "branch"}`). The
    /// answer is the review Codex renders (`exitedReviewMode`). A codex that
    /// doesn't know the method refuses it in the handshake, and the caller
    /// falls back to an ordinary read-only turn.
    pub review: Option<Value>,
    /// the session's extra folders as the turn's writable roots (absolute),
    /// sent as `turn/start`'s `sandboxPolicy` on a workspace-write turn: a
    /// resumed thread otherwise keeps the roots it began with, and the
    /// server's own `-c` doesn't replace them (checked on 0.155.1 and
    /// 0.172.0). None = say nothing.
    pub writable_roots: Option<Vec<String>>,
}

/// What Codex's own reviewer looks at for a session's diff review (blocking:
/// one git call): a branch folder's changes against the branch it was cut
/// from (its commits and what isn't committed yet). Any other session's
/// changes are the span of its turns (lib/session-history.ts sessionFiles),
/// which neither the uncommitted changes (the person may have committed the
/// work, or have edits of their own) nor a commit of the folder's repository
/// (the checkpoints live in a shadow repository) can name, so the reviewer
/// gets those files and lines as custom instructions (`review_instructions`).
/// None = the folder isn't in a git repository (the review is then an
/// ordinary read-only turn with the review question).
pub fn review_target(workdir: &std::path::Path, branch_base: Option<&str>, asked: &str) -> Option<Value> {
    crate::gitops::repo_root(workdir)?;
    match branch_base.map(str::trim).filter(|b| !b.is_empty() && !b.starts_with('-') && !b.contains(char::is_whitespace)) {
        Some(base) => Some(json!({"type": "baseBranch", "branch": base})),
        None => Some(json!({"type": "custom", "instructions": review_instructions(asked)})),
    }
}

/// The diff review's question (lib/diff-review.ts reviewQuestion) without the
/// answer format it asks for: Codex's reviewer answers in a format of its own
/// (its findings, which `exitedReviewMode` renders), and a second one in the
/// same request would pull against it. The block runs from the line
/// `Answer with a one-line summary…` to `Use a file path from the list…`
/// (src/codex-review.test.ts keeps the two in step).
pub fn review_instructions(asked: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    let mut skipping = false;
    for line in asked.lines() {
        if line.starts_with("Answer with a one-line summary") {
            skipping = true;
            continue;
        }
        if skipping {
            if line.starts_with("Use a file path from the list") {
                skipping = false;
            }
            continue;
        }
        out.push(line);
    }
    out.join("\n").trim().to_string()
}

#[derive(Clone, Debug)]
struct Pending {
    rpc_id: Value,
    /// v1 `execCommandApproval` / `applyPatchApproval`: ReviewDecision answers
    legacy: bool,
    /// `item/tool/requestUserInput`: the questions asked (answered with
    /// `answer_question`; any `answer` = skipped)
    questions: Option<Vec<AgentQuestion>>,
    /// the `Approval` event the person was shown — a window that restarts
    /// mid-turn asks for it again (`pending_cards`)
    card: StreamEvent,
}

struct Live {
    tx: UnboundedSender<Outgoing>,
    pending: Arc<Mutex<HashMap<String, Pending>>>,
    /// (thread id, id of the turn that runs now) — what `turn/steer` names;
    /// None before the turn starts and once it completed
    turn: Arc<Mutex<Option<(String, String)>>>,
    /// `turn/steer` requests waiting for their answer, by request id
    steers: Arc<Mutex<HashMap<String, Steer>>>,
}

/// A steering message in flight: its text and who waits for the verdict.
struct Steer {
    text: String,
    tx: SyncSender<Result<(), String>>,
}

/// running supervised turns by session id — `answer` finds its turn here
static LIVE: LazyLock<Mutex<HashMap<String, Live>>> = LazyLock::new(Default::default);

/// Writes the driver's messages to the server's stdin, one per line, until
/// `Close` (or every sender is gone).
pub fn spawn_writer(mut stdin: tokio::process::ChildStdin, mut rx: UnboundedReceiver<Outgoing>) {
    tauri::async_runtime::spawn(async move {
        use tokio::io::AsyncWriteExt;
        while let Some(Outgoing::Line(s)) = rx.recv().await {
            if stdin.write_all(format!("{s}\n").as_bytes()).await.is_err() {
                break;
            }
            let _ = stdin.flush().await;
        }
    });
}

/// The person's answer to an approval request of the session's running
/// turn: "accept", "acceptForSession" or "decline".
pub fn answer(session: &str, approval: &str, decision: &str) -> Result<(), String> {
    let live = LIVE.lock().unwrap();
    let l = live.get(session).ok_or("this turn has already ended")?;
    let p = l.pending.lock().unwrap().remove(approval).ok_or("this request was already answered")?;
    // a question card is only answered through `answer_question`: anything
    // here (Skip, Esc) is "no answer" — what Codex itself makes of a refused
    // request too (probed on 0.160.0: an empty `answers` map and a JSON-RPC
    // error both reach the model as `{"answers":{}}`; the documented one is sent)
    if p.questions.is_some() {
        return l.tx
            .send(Outgoing::Line(no_answers(&p.rpc_id).to_string()))
            .map_err(|_| "this turn has already ended".to_string());
    }
    let decision = if p.legacy {
        match decision {
            "accept" => json!("approved"),
            "acceptForSession" => json!("approved_for_session"),
            _ => json!({"denied": {"rejection": "The user declined this."}}),
        }
    } else {
        json!(decision)
    };
    let msg = json!({"jsonrpc": "2.0", "id": p.rpc_id, "result": {"decision": decision}});
    l.tx.send(Outgoing::Line(msg.to_string()))
        .map_err(|_| "this turn has already ended".to_string())
}

/// The response to a `requestUserInput` the person didn't answer.
fn no_answers(rpc_id: &Value) -> Value {
    json!({"jsonrpc": "2.0", "id": rpc_id, "result": {"answers": {}}})
}

/// an answer longer than this is cut (it goes to the model as it is)
const MAX_ANSWER: usize = 2000;

/// The person's answers to a question card of the session's running Codex
/// turn, keyed by each question's id (or its text): a string, or a list of
/// strings (several picks). Sent as `ToolRequestUserInputResponse` =
/// `{answers: {<question id>: {answers: [..]}}}`; questions left empty are
/// left out. Nothing of it is logged: a secret answer goes only to Codex.
pub fn answer_question(session: &str, card: &str, answers: &serde_json::Map<String, Value>) -> Result<(), String> {
    let live = LIVE.lock().unwrap();
    let l = live.get(session).ok_or("this turn has already ended")?;
    let mut pending = l.pending.lock().unwrap();
    let asked = match pending.get(card) {
        None => return Err("this question was already answered".into()),
        Some(Pending { questions: None, .. }) => return Err("this card is not a question".into()),
        Some(Pending { questions: Some(q), .. }) => q.clone(),
    };
    let p = pending.remove(card).expect("checked above");
    drop(pending);
    let msg = json!({"jsonrpc": "2.0", "id": p.rpc_id, "result": {"answers": response_answers(&asked, answers)}});
    l.tx.send(Outgoing::Line(msg.to_string()))
        .map_err(|_| "this turn has already ended".to_string())
}

/// question id → `{answers: [..]}` for every question the person answered.
fn response_answers(asked: &[AgentQuestion], given: &serde_json::Map<String, Value>) -> serde_json::Map<String, Value> {
    let clip = |s: &str| -> String { s.trim().chars().take(MAX_ANSWER).collect() };
    asked
        .iter()
        .filter_map(|q| {
            let id = q.id.clone()?;
            let v = given.get(&id).or_else(|| given.get(&q.question))?;
            let list: Vec<String> = match v {
                Value::String(s) => vec![clip(s)],
                Value::Array(a) => a.iter().filter_map(Value::as_str).map(clip).collect(),
                _ => Vec::new(),
            };
            let list: Vec<String> = list.into_iter().filter(|s| !s.is_empty()).collect();
            (!list.is_empty()).then(|| (id, json!({"answers": list})))
        })
        .collect()
}

/// The questions of a `ToolRequestUserInputParams` (codex-cli 0.160.0,
/// `generate-ts`, experimental): `{id, header, question, isOther, isSecret,
/// options: {label, description}[] | null}`. The model is told not to list an
/// "Other" option — "the client will add a free-form Other option
/// automatically" — and Codex sets `isOther` on such questions (probed:
/// true), so `isOther` decides the free-text field; a question without
/// options can only be answered in words.
fn user_input_questions(p: &Value) -> Vec<AgentQuestion> {
    let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let cut = |t: String, n: usize| -> String { if t.chars().count() <= n { t } else { t.chars().take(n).chain(['…']).collect() } };
    // an id asked twice would share one answer: the first one counts
    let mut seen = HashSet::new();
    p.get("questions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|q| !s(q, "id").is_empty() && !s(q, "question").trim().is_empty())
        .filter(|q| seen.insert(s(q, "id")))
        .take(8)
        .map(|q| {
            let options: Vec<AgentOption> = q
                .get("options")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter(|o| !s(o, "label").is_empty())
                .take(8)
                .map(|o| AgentOption { label: cut(s(o, "label"), 200), description: cut(s(o, "description"), 400) })
                .collect();
            AgentQuestion {
                id: Some(s(q, "id")),
                question: cut(s(q, "question"), 2000),
                header: cut(s(q, "header"), 40),
                multi_select: false,
                allow_other: options.is_empty() || q.get("isOther").and_then(Value::as_bool).unwrap_or(false),
                secret: q.get("isSecret").and_then(Value::as_bool).unwrap_or(false),
                options,
            }
        })
        .collect()
}

/// The approval cards of the session's running turn that still wait for an
/// answer, oldest first — what a window that (re)started mid-turn has lost
/// (main.rs `resync_turns`). Request ids count up, so "oldest" is numeric
/// order, not the order of their text ("9" before "10").
pub fn pending_cards(session: &str) -> Vec<StreamEvent> {
    let live = LIVE.lock().unwrap();
    let Some(l) = live.get(session) else { return Vec::new() };
    let mut cards: Vec<(String, StreamEvent)> =
        l.pending.lock().unwrap().iter().map(|(k, p)| (k.clone(), p.card.clone())).collect();
    cards.sort_by(|a, b| (a.0.len(), &a.0).cmp(&(b.0.len(), &b.0)));
    cards.into_iter().map(|(_, c)| c).collect()
}

static STEER_SEQ: AtomicU64 = AtomicU64::new(1);

/// Steer the session's running turn: `text` is appended to it as a new user
/// message (`turn/steer`; the model reads it at its next step, the turn goes
/// on). Waits for Codex's verdict — it refuses when the turn can't be steered
/// (a review, a compaction) or has just ended.
pub fn steer(session: &str, text: &str) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("nothing to send".into());
    }
    let (tx, turn, steers) = {
        let live = LIVE.lock().unwrap();
        let l = live.get(session).ok_or("this turn can't be steered: it isn't running through Codex's app-server")?;
        (l.tx.clone(), l.turn.clone(), l.steers.clone())
    };
    let (thread, turn_id) = turn.lock().unwrap().clone().ok_or("the turn hasn't started yet")?;
    let id = format!("steer-{}", STEER_SEQ.fetch_add(1, Ordering::Relaxed));
    let (rtx, rrx) = sync_channel(1);
    steers.lock().unwrap().insert(id.clone(), Steer { text: text.to_string(), tx: rtx });
    let msg = json!({
        "jsonrpc": "2.0", "id": id, "method": "turn/steer",
        "params": {"threadId": thread, "expectedTurnId": turn_id, "input": [{"type": "text", "text": text, "text_elements": []}]},
    });
    if tx.send(Outgoing::Line(msg.to_string())).is_err() {
        steers.lock().unwrap().remove(&id);
        return Err("this turn has already ended".into());
    }
    match rrx.recv_timeout(Duration::from_secs(15)) {
        Ok(verdict) => verdict,
        Err(_) => {
            steers.lock().unwrap().remove(&id);
            Err("Codex didn't answer the steering request".into())
        }
    }
}

/// The turn is over: its unanswered requests can't be answered any more.
pub fn unregister(session: &str) {
    LIVE.lock().unwrap().remove(session);
}

/// A request id as the key the UI answers with (ids are numbers or strings).
fn request_key(id: &Value) -> String {
    match id {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(|x| x.as_str()).filter(|s| !s.is_empty())
}

/// v2 `FileUpdateChange`s {path, kind:{type}, diff} → the `codex exec`
/// shape {path, kind, unified_diff} engine's file helpers read.
fn exec_changes(changes: &Value) -> Value {
    Value::Array(
        changes
            .as_array()
            .into_iter()
            .flatten()
            .map(|c| {
                json!({
                    "path": c.get("path").cloned().unwrap_or(Value::Null),
                    "kind": c.pointer("/kind/type").and_then(|k| k.as_str()).unwrap_or("update"),
                    "unified_diff": c.get("diff").cloned().unwrap_or(Value::Null),
                })
            })
            .collect(),
    )
}

/// v1 `fileChanges` {path: {type, content | unified_diff}} → exec shape
fn exec_changes_v1(map: &Value) -> Value {
    Value::Array(
        map.as_object()
            .into_iter()
            .flatten()
            .map(|(path, c)| {
                let kind = c.get("type").and_then(|k| k.as_str()).unwrap_or("update");
                let diff = match kind {
                    "update" => c.get("unified_diff").and_then(|d| d.as_str()).unwrap_or("").to_string(),
                    _ => {
                        let sign = if kind == "add" { '+' } else { '-' };
                        let content = c.get("content").and_then(|d| d.as_str()).unwrap_or("");
                        content.lines().map(|l| format!("{sign}{l}")).collect::<Vec<_>>().join("\n")
                    }
                };
                json!({"path": path, "kind": kind, "unified_diff": diff})
            })
            .collect(),
    )
}

fn diffs(changes: &Value) -> Option<String> {
    let body = changes
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| c.get("unified_diff").and_then(|d| d.as_str()))
        .filter(|d| !d.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    (!body.is_empty()).then_some(body)
}

/// What a command does, without the shell codex wraps it in: the parsed
/// actions' own commands ("touch a.txt" for `/bin/zsh -lc 'touch a.txt'`),
/// else the command line itself.
fn friendly_command(p: &Value, full: &str) -> String {
    let parts: Vec<&str> = p
        .get("commandActions")
        .and_then(|a| a.as_array())
        .into_iter()
        .flatten()
        .filter_map(|a| a.get("command").and_then(|c| c.as_str()))
        .filter(|c| !c.trim().is_empty())
        .collect();
    if parts.is_empty() {
        full.to_string()
    } else {
        parts.join(" && ")
    }
}

fn paths(changes: &Value) -> String {
    changes
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| c.get("path").and_then(|p| p.as_str()))
        .collect::<Vec<_>>()
        .join(", ")
}

/// The row text for a compaction (the `contextCompaction` item and the
/// deprecated `thread/compacted` both say it).
pub(crate) const COMPACTED: &str = "Codex compacted the conversation to free up context.";

/// The compaction row, with the code the chat words in its language.
fn compacted() -> StreamEvent {
    StreamEvent::coded_info(COMPACTED, json!({"code": "compact"}))
}

/// Characters that draw nothing or reorder text (zero-width, bidi controls,
/// tags, variation selectors): text a model or a server wrote must not use
/// them to make a row read differently from what it says.
fn is_invisible(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}'
        | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e007f}')
}

/// `s` cut to `max` characters (… when cut).
fn cut(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

/// Text from the model, a hook or a server as one plain line for a row:
/// control and invisible characters out, whitespace folded, cut to `max`.
fn plain(s: &str, max: usize) -> String {
    let clean: String = s
        .chars()
        .filter(|c| !is_invisible(*c))
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    cut(&clean.split_whitespace().collect::<Vec<_>>().join(" "), max)
}

/// The last characters of a thread id — what tells agents apart when they
/// have no name.
fn short_id(id: &str) -> String {
    let n = id.chars().count();
    id.chars().skip(n.saturating_sub(6)).collect()
}

/// 5000 → "5,000".
fn group(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// A multi-agent call's tool row name: Codex's own tool names.
fn collab_tool_name(tool: &str) -> String {
    match tool {
        "spawnAgent" => "spawn_agent",
        "sendInput" => "send_input",
        "resumeAgent" => "resume_agent",
        "wait" => "wait_agent",
        "closeAgent" => "close_agent",
        "sendMessage" => "send_message",
        "followupTask" => "followup_task",
        "interruptAgent" => "interrupt_agent",
        "listAgents" => "list_agents",
        other => return plain(other, 40),
    }
    .to_string()
}

/// `/bin/zsh -lc 'touch a'` → `touch a`: a command without the shell codex
/// wraps it in (anything else as it is).
fn unwrap_shell(cmd: &str) -> &str {
    let t = cmd.trim();
    let mut parts = t.splitn(3, ' ');
    let (Some(sh), Some(flag), Some(rest)) = (parts.next(), parts.next(), parts.next()) else {
        return t;
    };
    let name = sh.rsplit(['/', '\\']).next().unwrap_or(sh).trim_end_matches(".exe").to_ascii_lowercase();
    if !matches!(name.as_str(), "sh" | "bash" | "zsh" | "fish" | "dash") || !matches!(flag, "-c" | "-lc" | "-ic" | "-cl") {
        return t;
    }
    let rest = rest.trim();
    for q in ['\'', '"'] {
        if rest.len() >= 2 && rest.starts_with(q) && rest.ends_with(q) {
            return &rest[1..rest.len() - 1];
        }
    }
    rest
}

/// What an automatic approval review looked at (`GuardianApprovalReviewAction`),
/// as a noun phrase for a sentence.
fn review_action(a: &Value) -> String {
    let t = reviewed_action(a);
    let s = |k: &str| str_of(&t, k).unwrap_or("").to_string();
    match str_of(&t, "kind") {
        Some("command") => format!("the command \"{}\"", s("text")),
        Some("stdin") => "input to a running command".to_string(),
        Some("patch") if s("files").is_empty() => "a file change".to_string(),
        Some("patch") => format!("a change to {}", s("files")),
        Some("network") => format!("network access to {}", s("target")),
        Some("mcp") => format!("the MCP tool {}/{}", s("server"), s("tool")),
        Some("permissions") => "a request for more permissions".to_string(),
        _ => "an action".to_string(),
    }
}

/// The same, as data: a `kind` plus the action's own words (a command line,
/// files, a host, a tool), which lib/notice.ts words in the UI's language.
fn reviewed_action(a: &Value) -> Value {
    let s = |k: &str| str_of(a, k).unwrap_or("");
    match str_of(a, "type") {
        Some("command") => json!({"kind": "command", "text": plain(unwrap_shell(s("command")), 140)}),
        Some("execve") => {
            let argv = a
                .get("argv")
                .and_then(|v| v.as_array())
                .map(|v| v.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(" "))
                .unwrap_or_default();
            let line = if argv.is_empty() { s("program").to_string() } else { argv };
            json!({"kind": "command", "text": plain(&line, 140)})
        }
        Some("writeStdin") => json!({"kind": "stdin"}),
        Some("applyPatch") => {
            let files: Vec<String> = a
                .get("files")
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten()
                .filter_map(|f| f.as_str())
                .take(3)
                .map(|f| plain(f, 80))
                .collect();
            json!({"kind": "patch", "files": files.join(", ")})
        }
        Some("networkAccess") => {
            let target = if s("target").is_empty() { s("host") } else { s("target") };
            json!({"kind": "network", "target": plain(target, 120)})
        }
        Some("mcpToolCall") => {
            let tool = if s("toolTitle").is_empty() { s("toolName") } else { s("toolTitle") };
            json!({"kind": "mcp", "server": plain(s("server"), 60), "tool": plain(tool, 60)})
        }
        Some("requestPermissions") => json!({"kind": "permissions"}),
        _ => json!({"kind": "other"}),
    }
}

/// One supervised turn's side of the conversation with the server.
pub struct Driver {
    key: String,
    spec: TurnSpec,
    tx: UnboundedSender<Outgoing>,
    pending: Arc<Mutex<HashMap<String, Pending>>>,
    /// see `Live`: shared so `steer` can name the running turn
    turn_ref: Arc<Mutex<Option<(String, String)>>>,
    steers: Arc<Mutex<HashMap<String, Steer>>>,
    next_id: u64,
    init_id: u64,
    thread_req: Option<u64>,
    turn_req: Option<u64>,
    thread_id: Option<String>,
    /// fileChange items seen starting, by (thread, item) — an approval
    /// request only names the item, and a sub-agent's thread asks too (its
    /// item ids can repeat the turn's own: they are the model's call ids)
    files: HashMap<(String, String), Value>,
    /// thread token totals already counted (one per model request)
    counted: HashSet<u64>,
    /// the last error reported — a failed turn repeats it in turn/completed
    last_error: Option<String>,
    /// items whose text already streamed (their final row would repeat it)
    streamed: HashSet<String>,
    /// a request of the handshake was refused (an unattended turn holds the
    /// error back: the runner starts the same turn with `exec` instead)
    pub handshake_error: Option<String>,
    /// the turn ended (or couldn't start): the runner closes the server
    pub finished: bool,
    /// sub-agents this turn knows of, by their thread id (see `AgentRow`)
    agents: HashMap<String, AgentRow>,
    /// one-off items already reported (compaction, review mode, hook prompts)
    noted: HashSet<String>,
    /// how many compactions arrived as an item / as the deprecated
    /// `thread/compacted` — one row per compaction whichever came first
    compact_items: u32,
    compact_legacy: u32,
    /// the goal as last reported (objective, status): its token counter moves
    /// on every request and isn't news
    goal: Option<(String, String)>,
    /// text already given as a row (an auto-review's reason: its warning
    /// repeats it)
    said: HashSet<String>,
    /// a `review/start` run: the review Codex rendered (`exitedReviewMode`),
    /// and whether an agent message already gave it as the answer
    review_text: Option<String>,
    review_said: bool,
}

/// A sub-agent as the chat's agents card shows it. Keyed by thread id: Codex's
/// own handle for an agent (spawn answers with it, wait / send / close name
/// it), unlike the model's call ids, which several threads can share.
#[derive(Clone, Debug)]
struct AgentRow {
    name: String,
    description: String,
    /// None = working, Some(ok) = it finished
    done: Option<bool>,
    /// the last step line sent (a repeat isn't sent again)
    step: String,
}

impl Driver {
    /// Registers the turn for `answer` and sends `initialize`.
    pub fn start(key: &str, spec: TurnSpec, tx: UnboundedSender<Outgoing>) -> Driver {
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let turn_ref = Arc::new(Mutex::new(None));
        let steers = Arc::new(Mutex::new(HashMap::new()));
        LIVE.lock().unwrap().insert(
            key.to_string(),
            Live {
                tx: tx.clone(),
                pending: pending.clone(),
                turn: turn_ref.clone(),
                steers: steers.clone(),
            },
        );
        let mut d = Driver {
            key: key.to_string(),
            spec,
            tx,
            pending,
            turn_ref,
            steers,
            next_id: 1,
            init_id: 0,
            thread_req: None,
            turn_req: None,
            thread_id: None,
            files: HashMap::new(),
            counted: HashSet::new(),
            last_error: None,
            streamed: HashSet::new(),
            handshake_error: None,
            finished: false,
            agents: HashMap::new(),
            noted: HashSet::new(),
            compact_items: 0,
            compact_legacy: 0,
            goal: None,
            said: HashSet::new(),
            review_text: None,
            review_said: false,
        };
        d.init_id = d.request(
            "initialize",
            json!({"clientInfo": {"name": "renviel", "title": "Renviel", "version": env!("CARGO_PKG_VERSION")}}),
        );
        d
    }

    fn send(&self, v: Value) {
        let _ = self.tx.send(Outgoing::Line(v.to_string()));
    }

    fn request(&mut self, method: &str, params: Value) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
        id
    }

    /// The person answers approval requests (Supervised), else they're declined.
    pub fn supervised(&self) -> bool {
        self.spec.policy.supervised
    }

    /// Stops the writer — stdin closes and the server exits.
    pub fn close(&mut self) {
        self.finished = true;
        let _ = self.tx.send(Outgoing::Close);
        unregister(&self.key);
    }

    /// One line from the server → what the chat shows.
    pub fn on_line(&mut self, line: &str) -> Vec<StreamEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        let params = v.get("params").unwrap_or(&Value::Null);
        match (v.get("method").and_then(|m| m.as_str()), v.get("id")) {
            (Some(m), Some(id)) => self.on_request(id.clone(), m, params),
            (Some(m), None) => self.on_notification(m, params),
            (None, Some(id)) => self.on_response(id, v.get("result"), v.get("error")),
            _ => Vec::new(),
        }
    }

    fn on_response(&mut self, id: &Value, result: Option<&Value>, error: Option<&Value>) -> Vec<StreamEvent> {
        // the answer to a `steer` call: its waiter gets the verdict, a steer
        // that went through shows as a user row in the turn
        if let Some(sid) = id.as_str().filter(|s| s.starts_with("steer-")) {
            let Some(waiting) = self.steers.lock().unwrap().remove(sid) else { return Vec::new() };
            return match error {
                Some(e) => {
                    let msg = e.get("message").and_then(|m| m.as_str()).unwrap_or("Codex refused to steer this turn");
                    let _ = waiting.tx.send(Err(msg.to_string()));
                    Vec::new()
                }
                None => {
                    let _ = waiting.tx.send(Ok(()));
                    vec![StreamEvent::Steered { text: waiting.text }]
                }
            };
        }
        let Some(id) = id.as_u64() else { return Vec::new() };
        let step = if id == self.init_id {
            "initialize"
        } else if Some(id) == self.thread_req {
            if self.spec.resume.is_some() {
                "thread/resume"
            } else {
                "thread/start"
            }
        } else if Some(id) == self.turn_req {
            if self.spec.review.is_some() {
                "review/start"
            } else {
                "turn/start"
            }
        } else {
            return Vec::new();
        };
        if let Some(e) = error {
            self.finished = true;
            let msg = e.get("message").and_then(|m| m.as_str()).unwrap_or("request failed");
            let text = format!("codex app-server {step}: {msg}");
            // Supervised can't run without the app-server, and neither can a
            // `/compact`: say why. Any other mode has `exec` to fall back on (an
            // older codex) — the runner does
            if self.spec.policy.supervised || self.spec.compact {
                return vec![engine::classify_error(text)];
            }
            self.handshake_error = Some(text);
            return Vec::new();
        }
        let result = result.unwrap_or(&Value::Null);
        match step {
            "initialize" => {
                self.send(json!({"jsonrpc": "2.0", "method": "initialized"}));
                let pol = self.spec.policy;
                let mut p = json!({
                    "cwd": self.spec.cwd,
                    "approvalPolicy": pol.approval,
                    "approvalsReviewer": pol.reviewer,
                    "sandbox": pol.sandbox,
                });
                if let Some(m) = &self.spec.model {
                    p["model"] = json!(m);
                }
                let method = match &self.spec.resume {
                    Some(t) => {
                        p["threadId"] = json!(t);
                        p["excludeTurns"] = json!(true);
                        "thread/resume"
                    }
                    None => "thread/start",
                };
                self.thread_req = Some(self.request(method, p));
                Vec::new()
            }
            "turn/start" | "review/start" => {
                if let (Some(thread), Some(turn)) = (self.thread_id.clone(), result.pointer("/turn/id").and_then(|t| t.as_str())) {
                    *self.turn_ref.lock().unwrap() = Some((thread, turn.to_string()));
                }
                Vec::new()
            }
            _ => {
                let tid = result
                    .pointer("/thread/id")
                    .and_then(|t| t.as_str())
                    .map(String::from)
                    .or_else(|| self.spec.resume.clone());
                let Some(tid) = tid else {
                    self.finished = true;
                    return vec![StreamEvent::Error {
                        message: format!("codex app-server {step}: no thread id in the reply"),
                    }];
                };
                self.thread_id = Some(tid.clone());
                // `/compact`: Codex summarises the thread itself (what its own
                // `/compact` does); the answer is empty, the compaction is
                // reported as an item / `thread/compacted`
                if self.spec.compact {
                    self.turn_req = Some(self.request("thread/compact/start", json!({ "threadId": tid })));
                    return vec![StreamEvent::SessionStarted { cli_session_id: tid }];
                }
                // Codex's own reviewer: inline on this (new) thread, under the
                // thread's read-only sandbox
                if let Some(target) = self.spec.review.clone() {
                    let p = json!({ "threadId": tid, "target": target, "delivery": "inline" });
                    self.turn_req = Some(self.request("review/start", p));
                    return vec![StreamEvent::SessionStarted { cli_session_id: tid }];
                }
                let mut input = vec![json!({"type": "text", "text": self.spec.prompt, "text_elements": []})];
                for img in &self.spec.images {
                    input.push(json!({"type": "localImage", "path": img}));
                }
                let mut p = json!({
                    "threadId": tid,
                    "input": input,
                    "cwd": self.spec.cwd,
                    "approvalPolicy": self.spec.policy.approval,
                    "approvalsReviewer": self.spec.policy.reviewer,
                });
                if let Some(m) = &self.spec.model {
                    p["model"] = json!(m);
                }
                if let Some(e) = &self.spec.effort {
                    p["effort"] = json!(e);
                }
                if let (Some(roots), "workspace-write") = (&self.spec.writable_roots, self.spec.policy.sandbox) {
                    p["sandboxPolicy"] = json!({
                        "type": "workspaceWrite",
                        "writableRoots": roots,
                        "networkAccess": false,
                        "excludeTmpdirEnvVar": false,
                        "excludeSlashTmp": false,
                    });
                }
                self.turn_req = Some(self.request("turn/start", p));
                vec![StreamEvent::SessionStarted { cli_session_id: tid }]
            }
        }
    }

    fn on_notification(&mut self, method: &str, p: &Value) -> Vec<StreamEvent> {
        // other threads' news (a sub-agent runs its own) isn't this turn's:
        // only what it tells about an agent the turn started is kept
        if let (Some(t), Some(mine)) = (str_of(p, "threadId"), self.thread_id.clone()) {
            if t != mine {
                return self.on_agent_thread(method, t, p);
            }
        }
        self.track_files(method, p);
        match method {
            // the running turn's id (turn/start's answer carries it too)
            "turn/started" => {
                if let (Some(thread), Some(turn)) = (self.thread_id.clone(), p.pointer("/turn/id").and_then(|t| t.as_str())) {
                    *self.turn_ref.lock().unwrap() = Some((thread, turn.to_string()));
                }
                Vec::new()
            }
            "thread/started" if self.thread_id.is_none() => p
                .pointer("/thread/id")
                .and_then(|t| t.as_str())
                .map(|t| StreamEvent::SessionStarted { cli_session_id: t.into() })
                .into_iter()
                .collect(),
            "item/agentMessage/delta" => str_of(p, "delta")
                .map(|d| StreamEvent::TextDelta { text: d.into() })
                .into_iter()
                .collect(),
            // the reasoning summary as it is written (exec prints it once it's whole)
            "item/reasoning/summaryTextDelta" => {
                if let Some(id) = str_of(p, "itemId") {
                    self.streamed.insert(id.to_string());
                }
                str_of(p, "delta")
                    .map(|d| StreamEvent::ReasoningDelta { text: d.into() })
                    .into_iter()
                    .collect()
            }
            // a further part of the summary starts a new paragraph
            "item/reasoning/summaryPartAdded" => {
                if p.get("summaryIndex").and_then(|i| i.as_u64()).unwrap_or(0) > 0 {
                    vec![StreamEvent::ReasoningDelta { text: "\n\n".into() }]
                } else {
                    Vec::new()
                }
            }
            // codex's own notices — what exec reports as a non-fatal item
            "warning" => str_of(p, "message")
                .map(StreamEvent::info)
                .into_iter()
                .collect(),
            // a command / edit / MCP call begins: its row shows now, not once it ended
            "item/started" => {
                let item = p.get("item").unwrap_or(&Value::Null);
                if item.get("type").and_then(|t| t.as_str()) == Some("collabAgentToolCall") {
                    return self.collab_item(item, false, true);
                }
                started_tool(item).map(|ev| with_id(item, ev, false)).unwrap_or_default()
            }
            // what a running command prints, as it prints it
            "item/commandExecution/outputDelta" => match (str_of(p, "itemId"), str_of(p, "delta")) {
                (Some(id), Some(d)) if !d.is_empty() => vec![StreamEvent::ToolOutput { id: id.into(), delta: d.into() }],
                _ => Vec::new(),
            },
            // an edit's patch as codex writes it: the row's diff grows
            "item/fileChange/patchUpdated" => {
                let (Some(id), Some(ch)) = (str_of(p, "itemId"), p.get("changes")) else {
                    return Vec::new();
                };
                let changes = exec_changes(ch);
                vec![StreamEvent::ToolStart {
                    id: id.into(),
                    name: "file_change".into(),
                    detail: engine::summarize_file_changes(&changes),
                    body: diffs(&changes),
                }]
            }
            "item/completed" => {
                let item = p.get("item").unwrap_or(&Value::Null);
                if let Some(evs) = self.special_item(item) {
                    return evs;
                }
                let mut out: Vec<StreamEvent> =
                    self.item_events(item).into_iter().flat_map(|ev| with_id(item, ev, true)).collect();
                // an MCP tool's pictures (a browser server's screenshot), after its row
                out.extend(crate::agent_images::mcp_result_images(item));
                out
            }
            // the conversation was compacted (the deprecated notification: the
            // `contextCompaction` item says the same)
            "thread/compacted" => {
                self.compact_legacy += 1;
                // a `/compact` run is over once the thread says it was compacted
                if self.spec.compact {
                    self.finished = true;
                }
                if self.compact_legacy > self.compact_items {
                    vec![compacted()]
                } else {
                    Vec::new()
                }
            }
            "thread/goal/updated" => self.goal_updated(p.get("goal").unwrap_or(&Value::Null)),
            "thread/goal/cleared" => {
                if self.goal.take().is_some() {
                    vec![StreamEvent::coded_info("Goal cleared.", json!({"code": "goal_cleared"}))]
                } else {
                    Vec::new()
                }
            }
            // the backend ran the turn on another model than the one asked for
            "model/rerouted" => {
                let from = plain(str_of(p, "fromModel").unwrap_or("?"), 80);
                let to = plain(str_of(p, "toModel").unwrap_or("?"), 80);
                // `why`: the one reason Renviel words itself, else the CLI's own word as given
                let (why, reason) = match str_of(p, "reason") {
                    Some("highRiskCyberActivity") => ("cyber", String::new()),
                    Some(other) => ("other", plain(other, 60)),
                    None => ("none", String::new()),
                };
                let said = match why {
                    "cyber" => "the request was flagged as high-risk cyber activity".to_string(),
                    "other" => format!("reason: {reason}"),
                    _ => "no reason given".to_string(),
                };
                vec![StreamEvent::coded_info(
                    format!("Codex changed the model for this turn: asked for {from}, ran on {to} — {said}."),
                    json!({"code": "model_rerouted", "from": from, "to": to, "why": why, "reason": reason}),
                )]
            }
            "model/verification" => {
                let names: Vec<String> = p
                    .get("verifications")
                    .and_then(|v| v.as_array())
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str())
                    .map(|v| match v {
                        "trustedAccessForCyber" => "Trusted Access for Cyber".to_string(),
                        other => plain(other, 60),
                    })
                    .collect();
                if names.is_empty() {
                    Vec::new()
                } else {
                    let names = names.join(", ");
                    vec![StreamEvent::coded_info(
                        format!("Codex says this account needs verification: {names}."),
                        json!({"code": "verification", "names": names}),
                    )]
                }
            }
            // a warning from the automatic approval reviewer
            "guardianWarning" => match str_of(p, "message") {
                Some(m) if self.said.insert(plain(m, 400)) => {
                    let said = plain(m, 400);
                    vec![StreamEvent::coded_info(
                        format!("Codex's approval review: {said}"),
                        json!({"code": "review_warning", "said": said}),
                    )]
                }
                _ => Vec::new(),
            },
            "deprecationNotice" => {
                let summary = plain(str_of(p, "summary").unwrap_or(""), 200);
                let details = plain(str_of(p, "details").unwrap_or(""), 240);
                let message = match (summary.is_empty(), details.is_empty()) {
                    (true, true) => return Vec::new(),
                    (false, true) => format!("Codex deprecation notice: {summary}"),
                    (true, false) => format!("Codex deprecation notice: {details}"),
                    (false, false) => format!("Codex deprecation notice: {summary} — {details}"),
                };
                vec![StreamEvent::coded_info(message, json!({"code": "deprecation", "summary": summary, "details": details}))]
            }
            "configWarning" => {
                let summary = plain(str_of(p, "summary").unwrap_or(""), 200);
                let details = plain(str_of(p, "details").unwrap_or(""), 240);
                let path = str_of(p, "path").map(|f| plain(f, 160)).unwrap_or_default();
                let at = if path.is_empty() { String::new() } else { format!(" ({path})") };
                let text = [summary.as_str(), details.as_str()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" — ");
                if text.is_empty() {
                    Vec::new()
                } else {
                    vec![StreamEvent::coded_info(
                        format!("Codex config warning: {text}{at}"),
                        json!({"code": "config_warning", "summary": summary, "details": details, "path": path}),
                    )]
                }
            }
            // the automatic approval reviewer (full-auto): only what it did NOT
            // wave through is news — a routine approval is the command running
            "item/autoApprovalReview/completed" => self.review_done(p),
            "autoApprovalReview/strictReviewRequired" => {
                vec![StreamEvent::coded_info(
                    "Codex's automatic approval review reported that a strict review is required.",
                    json!({"code": "review_strict"}),
                )]
            }
            // a hook that ran (preToolUse, stop …): only one that stopped something,
            // failed or said something is worth a row
            "hook/completed" => self.hook_done(p.get("run").unwrap_or(&Value::Null)),
            "turn/plan/updated" => {
                let items: Vec<PlanItem> = p
                    .get("plan")
                    .and_then(|x| x.as_array())
                    .into_iter()
                    .flatten()
                    .filter_map(|s| {
                        let text = str_of(s, "step")?.to_string();
                        let status = match s.get("status").and_then(|x| x.as_str()) {
                            Some("inProgress") => "in_progress",
                            Some("completed") => "completed",
                            _ => "pending",
                        };
                        Some(PlanItem::new(text, status))
                    })
                    .collect();
                if items.is_empty() {
                    Vec::new()
                } else {
                    vec![StreamEvent::Plan { items }]
                }
            }
            "thread/tokenUsage/updated" => {
                let u = p.get("tokenUsage").unwrap_or(&Value::Null);
                let n = |path: &str| u.pointer(path).and_then(|x| x.as_u64()).unwrap_or(0);
                let mut out = Vec::new();
                // one update per model request; a repeat names the same total
                let total = n("/total/totalTokens");
                if total > 0 && self.counted.insert(total) {
                    out.push(StreamEvent::Usage {
                        id: Some(format!("codex-total-{total}")),
                        input: n("/last/inputTokens"),
                        output: n("/last/outputTokens"),
                        cached: n("/last/cachedInputTokens"),
                        turn: false,
                    });
                }
                let window = n("/modelContextWindow");
                let used = n("/last/totalTokens");
                if window > 0 && used > 0 {
                    out.push(StreamEvent::Context { used, window });
                }
                out
            }
            "turn/completed" => {
                self.finished = true;
                *self.turn_ref.lock().unwrap() = None;
                let turn = p.get("turn").unwrap_or(&Value::Null);
                match turn.get("status").and_then(|s| s.as_str()) {
                    Some("failed") => {
                        let msg = turn
                            .pointer("/error/message")
                            .and_then(|m| m.as_str())
                            .unwrap_or("turn failed")
                            .to_string();
                        if self.last_error.as_deref() == Some(msg.as_str()) {
                            Vec::new()
                        } else {
                            vec![engine::classify_error(msg)]
                        }
                    }
                    // stopped: nothing to report
                    Some("interrupted") => Vec::new(),
                    _ => {
                        // a review's answer is the text Codex rendered; it repeats
                        // it as an agent message (0.155–0.169), and a version that
                        // doesn't still answers with it
                        let mut out: Vec<StreamEvent> = self
                            .review_text
                            .take()
                            .filter(|_| !self.review_said)
                            .map(|text| StreamEvent::Text { text })
                            .into_iter()
                            .collect();
                        out.push(StreamEvent::Done { ok: true });
                        out
                    }
                }
            }
            "error" => {
                let msg = p.pointer("/error/message").and_then(|m| m.as_str()).unwrap_or("error").to_string();
                if p.get("willRetry").and_then(|w| w.as_bool()).unwrap_or(false) {
                    vec![StreamEvent::info(msg)]
                } else {
                    self.last_error = Some(msg.clone());
                    // the kinds that are a limit whatever the text says (a
                    // gateway words its own): usage, spend and rate limits
                    // (codex 0.180.0's `codexErrorInfo`)
                    let limit = p.pointer("/error/codexErrorInfo").and_then(Value::as_str).is_some_and(|k| k.ends_with("LimitExceeded"));
                    vec![if limit { StreamEvent::UsageLimit { message: msg } } else { engine::classify_error(msg) }]
                }
            }
            // answered — here, or by codex itself (the turn moved on)
            "serverRequest/resolved" => {
                let key = request_key(p.get("requestId").unwrap_or(&Value::Null));
                match self.pending.lock().unwrap().remove(&key) {
                    Some(_) => vec![StreamEvent::ApprovalDone { id: key }],
                    None => Vec::new(),
                }
            }
            "account/rateLimits/updated" => {
                let usage = engine::codex_rate_limits_to_usage(p.get("rateLimits").unwrap_or(&Value::Null));
                let mut w = engine::codex_usage_windows(&usage).into_iter();
                match w.next() {
                    Some(primary) => vec![StreamEvent::RateLimits {
                        primary,
                        secondary: w.next(),
                    }],
                    None => Vec::new(),
                }
            }
            _ => Vec::new(),
        }
    }

    /// A finished item → the rows `codex exec` would have produced.
    fn item_events(&mut self, item: &Value) -> Vec<StreamEvent> {
        if let Some(evs) = image_item(item) {
            return evs;
        }
        let declined = item.get("status").and_then(|s| s.as_str()) == Some("declined");
        let mark = |d: String| if declined { format!("{d} (declined)") } else { d };
        let ev = match item.get("type").and_then(|t| t.as_str()).unwrap_or("") {
            "agentMessage" => str_of(item, "text").map(|t| {
                if self.review_text.as_deref().is_some_and(|r| r.trim() == t.trim()) {
                    self.review_said = true;
                }
                StreamEvent::Text { text: t.into() }
            }),
            "reasoning" if str_of(item, "id").is_some_and(|i| self.streamed.remove(i)) => None,
            "reasoning" => {
                let join = |k: &str| {
                    item.get(k)
                        .and_then(|x| x.as_array())
                        .map(|a| a.iter().filter_map(|s| s.as_str()).collect::<Vec<_>>().join("\n\n"))
                        .unwrap_or_default()
                };
                let text = Some(join("summary")).filter(|s| !s.trim().is_empty()).unwrap_or_else(|| join("content"));
                (!text.trim().is_empty()).then_some(StreamEvent::Reasoning { text })
            }
            "commandExecution" => Some(StreamEvent::Tool {
                name: "command".into(),
                detail: mark(str_of(item, "command").unwrap_or("").to_string()),
                body: None,
            }),
            "fileChange" => {
                let changes = exec_changes(item.get("changes").unwrap_or(&Value::Null));
                Some(StreamEvent::Tool {
                    name: "file_change".into(),
                    detail: mark(engine::summarize_file_changes(&changes)),
                    body: diffs(&changes),
                })
            }
            "mcpToolCall" => Some(StreamEvent::Tool {
                name: "mcp_tool_call".into(),
                detail: mark(str_of(item, "tool").unwrap_or("").to_string()),
                body: None,
            }),
            // a search, or — with live search — a page opened / searched in;
            // exec left those with an empty query
            "webSearch" => {
                let action = item.get("action").filter(|a| !a.is_null());
                let of = |k: &str| action.and_then(|a| str_of(a, k)).unwrap_or("");
                let (name, detail) = match action.and_then(|a| a.get("type")).and_then(|t| t.as_str()) {
                    Some("openPage") if !of("url").is_empty() => ("web_open", of("url").to_string()),
                    Some("findInPage") if !of("url").is_empty() || !of("pattern").is_empty() => {
                        ("web_find", format!("\"{}\" in {}", of("pattern"), of("url")))
                    }
                    _ => {
                        let queries = action
                            .and_then(|a| a.get("queries"))
                            .and_then(|q| q.as_array())
                            .map(|q| q.iter().filter_map(|s| s.as_str()).collect::<Vec<_>>().join(" · "))
                            .unwrap_or_default();
                        let q = str_of(item, "query").or_else(|| Some(of("query")).filter(|s| !s.is_empty()));
                        ("web_search", q.map(String::from).unwrap_or(queries))
                    }
                };
                Some(StreamEvent::Tool { name: name.into(), detail, body: None })
            }
            "sleep" => started_tool(item),
            _ => None,
        };
        ev.into_iter().collect()
    }

    /// A finished item that is no tool row of its own: a sub-agent call or
    /// activity, a compaction, review mode, a hook's prompt. None = not one
    /// of those (the usual mapping applies). Each is reported once per item id.
    fn special_item(&mut self, item: &Value) -> Option<Vec<StreamEvent>> {
        let kind = item.get("type").and_then(|t| t.as_str())?;
        let fresh = |me: &mut Self| str_of(item, "id").is_none_or(|i| me.noted.insert(format!("{kind}:{i}")));
        Some(match kind {
            "collabAgentToolCall" => self.collab_item(item, true, true),
            "subAgentActivity" => self.sub_agent_activity(item),
            "contextCompaction" => {
                if !fresh(self) {
                    return Some(Vec::new());
                }
                self.compact_items += 1;
                if self.spec.compact {
                    self.finished = true;
                }
                if self.compact_items > self.compact_legacy {
                    vec![compacted()]
                } else {
                    Vec::new()
                }
            }
            "enteredReviewMode" => {
                if !fresh(self) {
                    return Some(Vec::new());
                }
                let r = plain(str_of(item, "review").unwrap_or(""), 160);
                let message = if r.is_empty() { "Codex entered review mode.".to_string() } else { format!("Codex entered review mode: {r}") };
                vec![StreamEvent::coded_info(message, json!({"code": "review_mode", "entered": true, "review": r}))]
            }
            "exitedReviewMode" => {
                // the review's text follows as the answer
                if !fresh(self) {
                    return Some(Vec::new());
                }
                if self.spec.review.is_some() {
                    self.review_text = str_of(item, "review").map(str::to_string).filter(|t| !t.trim().is_empty());
                }
                vec![StreamEvent::coded_info("Codex left review mode.", json!({"code": "review_mode", "entered": false}))]
            }
            "hookPrompt" => {
                if !fresh(self) {
                    return Some(Vec::new());
                }
                let text = item
                    .get("fragments")
                    .and_then(|f| f.as_array())
                    .into_iter()
                    .flatten()
                    .filter_map(|f| str_of(f, "text"))
                    .map(|t| plain(t, 200))
                    .filter(|t| !t.is_empty())
                    .collect::<Vec<_>>()
                    .join(" · ");
                if text.is_empty() {
                    Vec::new()
                } else {
                    let said = cut(&text, 300);
                    vec![StreamEvent::coded_info(
                        format!("A Codex hook added to the conversation: {said}"),
                        json!({"code": "hook_prompt", "said": said}),
                    )]
                }
            }
            _ => return None,
        })
    }

    // ---- sub-agents (Codex's multi-agent tools) ----

    /// What the chat calls an agent: what it was asked, else a short id.
    fn agent_label(&self, thread: &str) -> String {
        match self.agents.get(thread) {
            Some(a) if !a.description.is_empty() => a.description.clone(),
            _ => format!("agent {}", short_id(thread)),
        }
    }

    /// An agent is (again) working: its row appears, or goes back to
    /// running when it had finished and was given more to do.
    fn agent_running(&mut self, thread: &str, name: &str, description: &str) -> Vec<StreamEvent> {
        match self.agents.get_mut(thread) {
            None => {
                let description =
                    if description.is_empty() { format!("agent {}", short_id(thread)) } else { description.to_string() };
                self.agents.insert(
                    thread.to_string(),
                    AgentRow { name: name.into(), description: description.clone(), done: None, step: String::new() },
                );
                vec![StreamEvent::Subagent { id: thread.into(), name: name.into(), description }]
            }
            Some(row) if row.done.is_some() => {
                row.done = None;
                row.step.clear();
                vec![StreamEvent::Subagent {
                    id: thread.into(),
                    name: row.name.clone(),
                    description: row.description.clone(),
                }]
            }
            Some(_) => Vec::new(),
        }
    }

    /// An agent finished (`ok`) or ended badly. Said once per outcome.
    fn agent_ended(&mut self, thread: &str, ok: bool) -> Vec<StreamEvent> {
        let mut out = Vec::new();
        if !self.agents.contains_key(thread) {
            out.extend(self.agent_running(thread, "agent", ""));
        }
        if let Some(row) = self.agents.get_mut(thread) {
            if row.done != Some(ok) {
                row.done = Some(ok);
                out.push(StreamEvent::SubagentDone { id: thread.into(), ok });
            }
        }
        out
    }

    /// What a working agent is doing now (a repeat isn't sent again).
    fn agent_step(&mut self, thread: &str, step: String) -> Vec<StreamEvent> {
        match self.agents.get_mut(thread) {
            Some(row) if row.done.is_none() && row.step != step && !step.is_empty() => {
                row.step = step.clone();
                vec![StreamEvent::SubagentStep { id: thread.into(), step }]
            }
            _ => Vec::new(),
        }
    }

    /// What a call tells about the agents it named, as their rows. `wait`
    /// and `list` answer with the agents' current states; `close` ends them;
    /// a message sent in (`sendInput`, `resumeAgent` …) puts a finished agent
    /// back to work — its `agentsStates` is the state BEFORE the message
    /// arrived (captured: a `sendInput` completes with the earlier
    /// "completed"), so it isn't read as the outcome.
    fn agent_states(&mut self, item: &Value, tool: &str, receivers: &[&str]) -> Vec<StreamEvent> {
        let mut out = Vec::new();
        let delivered = str_of(item, "status") != Some("failed");
        match tool {
            "sendInput" | "sendMessage" | "followupTask" | "resumeAgent" => {
                if delivered {
                    for t in receivers {
                        out.extend(self.agent_running(t, "agent", ""));
                    }
                }
            }
            "interruptAgent" => {}
            _ => {
                let Some(states) = item.get("agentsStates").and_then(|s| s.as_object()) else {
                    return out;
                };
                for (thread, st) in states {
                    match str_of(st, "status") {
                        Some("completed") | Some("shutdown") => out.extend(self.agent_ended(thread, true)),
                        Some("errored") | Some("interrupted") | Some("notFound") => out.extend(self.agent_ended(thread, false)),
                        // a closed agent has no more to do, whatever it was doing
                        Some("pendingInit") | Some("running") if tool == "closeAgent" => out.extend(self.agent_ended(thread, true)),
                        Some("pendingInit") | Some("running") => out.extend(self.agent_running(thread, "agent", "")),
                        _ => {}
                    }
                }
            }
        }
        out
    }

    /// A `collabAgentToolCall` (multi-agent v1: spawn, send input, wait, close
    /// … — captured on codex-cli 0.155.1): the call's own row (`rows`: the
    /// turn's own calls, not an agent's) and the agents it touched. The
    /// model's call id keys the row; the agents are keyed by thread id.
    fn collab_item(&mut self, item: &Value, done: bool, rows: bool) -> Vec<StreamEvent> {
        let tool = str_of(item, "tool").unwrap_or("");
        let status = str_of(item, "status").unwrap_or(if done { "completed" } else { "inProgress" });
        let receivers: Vec<&str> = item
            .get("receiverThreadIds")
            .and_then(|r| r.as_array())
            .into_iter()
            .flatten()
            .filter_map(|t| t.as_str())
            .collect();
        let mut out = Vec::new();
        // the agent a spawn made (an unfinished call has none yet)
        if tool == "spawnAgent" && done && status == "completed" {
            let name = [str_of(item, "model"), str_of(item, "reasoningEffort")]
                .into_iter()
                .flatten()
                .map(|s| plain(s, 40))
                .collect::<Vec<_>>()
                .join(" · ");
            let name = if name.is_empty() { "agent".to_string() } else { name };
            let description = plain(str_of(item, "prompt").unwrap_or(""), 90);
            for t in &receivers {
                out.extend(self.agent_running(t, &name, &description));
            }
        }
        out.extend(self.agent_states(item, tool, &receivers));
        let (true, Some(id)) = (rows, str_of(item, "id")) else {
            return out;
        };
        // what the call was about, with the agents named as the chat names them
        let who = receivers.iter().map(|t| self.agent_label(t)).collect::<Vec<_>>().join(", ");
        let prompt = plain(str_of(item, "prompt").unwrap_or(""), 100);
        let detail = match tool {
            "spawnAgent" => prompt,
            "sendInput" | "sendMessage" | "followupTask" => match (who.is_empty(), prompt.is_empty()) {
                (_, true) => who,
                (true, false) => prompt,
                (false, false) => format!("{who}: {prompt}"),
            },
            "wait" if who.is_empty() => "waiting for the agents".to_string(),
            "wait" => format!("waiting for {who}"),
            _ => who,
        };
        out.push(StreamEvent::ToolStart {
            id: id.into(),
            name: collab_tool_name(tool),
            detail,
            body: None,
        });
        if done || matches!(status, "completed" | "failed" | "interrupted") {
            // the agents' answers, one line each
            let lines: Vec<String> = item
                .get("agentsStates")
                .and_then(|s| s.as_object())
                .into_iter()
                .flatten()
                .map(|(t, st)| {
                    let word = match str_of(st, "status").unwrap_or("?") {
                        "pendingInit" => "starting",
                        "running" => "running",
                        "interrupted" => "interrupted",
                        "completed" => "finished",
                        "errored" => "failed",
                        "shutdown" => "closed",
                        "notFound" => "not found",
                        other => other,
                    };
                    match str_of(st, "message") {
                        Some(m) => format!("{}: {word} — {}", self.agent_label(t), plain(m, 300)),
                        None => format!("{}: {word}", self.agent_label(t)),
                    }
                })
                .collect();
            out.push(StreamEvent::ToolEnd {
                id: id.into(),
                ok: status == "completed",
                output: (!lines.is_empty()).then(|| lines.join("\n")),
                exit_code: None,
                duration_ms: None,
            });
        }
        out
    }

    /// A `subAgentActivity` item (multi-agent v2 reports an agent's life this
    /// way: started, interacted, interrupted, completed — captured on
    /// codex-cli 0.155.1 with `--enable multi_agent_v2`). Its path
    /// (`/root/worker`) names the agent.
    fn sub_agent_activity(&mut self, item: &Value) -> Vec<StreamEvent> {
        let Some(thread) = str_of(item, "agentThreadId") else {
            return Vec::new();
        };
        let label = plain(str_of(item, "agentPath").unwrap_or("").rsplit('/').find(|s| !s.is_empty()).unwrap_or(""), 60);
        let name = [str_of(item, "model"), str_of(item, "reasoningEffort")]
            .into_iter()
            .flatten()
            .map(|s| plain(s, 40))
            .collect::<Vec<_>>()
            .join(" · ");
        let name = if name.is_empty() { "agent".to_string() } else { name };
        match str_of(item, "kind") {
            Some("started") => self.agent_running(thread, &name, &label),
            Some("interacted") => {
                let mut out = self.agent_running(thread, &name, &label);
                out.extend(self.agent_step(thread, "received a message".into()));
                out
            }
            Some("interrupted") => self.agent_ended(thread, false),
            Some("completed") => self.agent_ended(thread, true),
            _ => Vec::new(),
        }
    }

    /// News of a thread that isn't this turn's: only a known sub-agent's —
    /// what it is doing (its tool calls as the agent's step line) and how it
    /// ended. Never the turn's own state (`turn/completed` of an agent must
    /// not finish this turn).
    fn on_agent_thread(&mut self, method: &str, thread: &str, p: &Value) -> Vec<StreamEvent> {
        // any thread's edits: its approval request may reach this turn's card
        self.track_files(method, p);
        if !self.agents.contains_key(thread) {
            return Vec::new();
        }
        let item = p.get("item").unwrap_or(&Value::Null);
        match method {
            "turn/started" => {
                let (name, description) = {
                    let a = &self.agents[thread];
                    (a.name.clone(), a.description.clone())
                };
                self.agent_running(thread, &name, &description)
            }
            "turn/completed" => {
                let turn = p.get("turn").unwrap_or(&Value::Null);
                match turn.get("status").and_then(|s| s.as_str()) {
                    Some("failed") => {
                        let mut out = Vec::new();
                        if let Some(m) = turn.pointer("/error/message").and_then(|m| m.as_str()) {
                            out.extend(self.agent_step(thread, format!("failed: {}", plain(m, 120))));
                        }
                        out.extend(self.agent_ended(thread, false));
                        out
                    }
                    Some("interrupted") => self.agent_ended(thread, false),
                    _ => self.agent_ended(thread, true),
                }
            }
            "item/started" => {
                let step = match item.get("type").and_then(|t| t.as_str()) {
                    Some("commandExecution") => {
                        let full = str_of(item, "command").unwrap_or("");
                        Some(format!("command {}", plain(&friendly_command(item, full), 120)))
                    }
                    Some("fileChange") => {
                        let changes = exec_changes(item.get("changes").unwrap_or(&Value::Null));
                        Some(format!("edit {}", plain(&paths(&changes), 120)))
                    }
                    Some("mcpToolCall") => {
                        let tool = str_of(item, "tool").unwrap_or("tool");
                        Some(match str_of(item, "server") {
                            Some(s) => format!("mcp_tool_call {}/{}", plain(s, 40), plain(tool, 60)),
                            None => format!("mcp_tool_call {}", plain(tool, 60)),
                        })
                    }
                    Some("webSearch") => Some("web_search".to_string()),
                    Some("collabAgentToolCall") => {
                        let name = collab_tool_name(str_of(item, "tool").unwrap_or(""));
                        Some(format!("{name} {}", plain(str_of(item, "prompt").unwrap_or(""), 100)).trim().to_string())
                    }
                    _ => None,
                };
                step.map(|s| self.agent_step(thread, cut(&s, 140))).unwrap_or_default()
            }
            // an agent's own spawns join the list (their calls aren't this turn's rows)
            "item/completed" => match item.get("type").and_then(|t| t.as_str()) {
                Some("collabAgentToolCall") => self.collab_item(item, true, false),
                Some("subAgentActivity") => self.sub_agent_activity(item),
                _ => Vec::new(),
            },
            _ => Vec::new(),
        }
    }

    // ---- notices ----

    /// `thread/goal/updated` fires with every request (its token count
    /// moves): only a new objective or a status change is reported.
    fn goal_updated(&mut self, goal: &Value) -> Vec<StreamEvent> {
        let (Some(objective), Some(status)) = (str_of(goal, "objective"), str_of(goal, "status")) else {
            return Vec::new();
        };
        let key = (objective.to_string(), status.to_string());
        if self.goal.as_ref() == Some(&key) {
            return Vec::new();
        }
        let same_goal = self.goal.as_ref().is_some_and(|(o, _)| o == objective);
        self.goal = Some(key);
        let objective = plain(objective, 160);
        let what = format!("\"{objective}\"");
        let budget = goal.get("tokenBudget").and_then(|b| b.as_u64());
        let used = goal.get("tokensUsed").and_then(|b| b.as_u64()).unwrap_or(0);
        // for lib/notice.ts: the objective, and a status this build doesn't know, stay as given
        let state = match (status, same_goal) {
            ("active", false) => "set",
            ("active", true) => "resumed",
            ("paused", _) => "paused",
            ("blocked", _) => "blocked",
            ("usageLimited", _) => "usage_limited",
            ("budgetLimited", _) => "budget_limited",
            ("complete", _) => "complete",
            _ => "other",
        };
        let detail = json!({
            "code": "goal", "state": state, "status": plain(status, 40), "goal": objective,
            "budget": budget, "used": used,
        });
        let text = match (status, same_goal) {
            ("active", false) => match budget {
                Some(b) => format!("Goal set: {what} (token budget {})", group(b)),
                None => format!("Goal set: {what}"),
            },
            ("active", true) => format!("Goal resumed: {what}"),
            ("paused", _) => format!("Goal paused: {what}"),
            ("blocked", _) => format!("Goal blocked: {what}"),
            ("usageLimited", _) => format!("Goal stopped at a usage limit: {what}"),
            ("budgetLimited", _) => match budget {
                Some(b) => format!("Goal stopped, its token budget is used up ({} of {}): {what}", group(used), group(b)),
                None => format!("Goal stopped, its token budget is used up: {what}"),
            },
            ("complete", _) => format!("Goal complete: {what}"),
            (other, _) => format!("Goal {}: {what}", plain(other, 40)),
        };
        vec![StreamEvent::coded_info(text, detail)]
    }

    /// An automatic approval review ended (`item/autoApprovalReview/completed`,
    /// captured on codex-cli 0.155.1 with the reviewer failing to answer: the
    /// command ends `declined`). Said: a denial, a timeout, an abort, and an
    /// approval of something risky.
    fn review_done(&mut self, p: &Value) -> Vec<StreamEvent> {
        let review = p.get("review").unwrap_or(&Value::Null);
        let risk = str_of(review, "riskLevel");
        let action = p.get("action").unwrap_or(&Value::Null);
        let what = review_action(action);
        let status = str_of(review, "status").unwrap_or("");
        let lead = match str_of(review, "status") {
            Some("denied") => format!("Codex's approval review denied {what}"),
            Some("timedOut") => format!("Codex's approval review timed out on {what}, so it was not approved"),
            Some("aborted") => format!("Codex's approval review was stopped before it decided on {what}"),
            Some("approved") if matches!(risk, Some("high") | Some("critical")) => {
                format!("Codex's approval review approved {what} at {} risk", risk.unwrap_or("high"))
            }
            _ => return Vec::new(),
        };
        // the reason, unless a warning just said it
        let reason = match str_of(review, "rationale").map(|r| plain(r, 300)) {
            Some(r) if !r.is_empty() && self.said.insert(cut(&r, 200)) => r.trim_end_matches('.').to_string(),
            _ => String::new(),
        };
        let tail = if reason.is_empty() { String::new() } else { format!(": {reason}") };
        vec![StreamEvent::coded_info(
            format!("{lead}{tail}."),
            json!({
                "code": "review_verdict", "status": status, "risk": risk.map(|r| plain(r, 20)),
                "action": reviewed_action(action), "reason": reason,
            }),
        )]
    }

    /// A hook that ended (`hook/completed`): one that blocked, stopped or
    /// failed, or printed a warning / feedback.
    fn hook_done(&mut self, run: &Value) -> Vec<StreamEvent> {
        let verb = match str_of(run, "status") {
            Some("failed") => Some("failed"),
            Some("blocked") => Some("blocked it"),
            Some("stopped") => Some("stopped the turn"),
            _ => None,
        };
        let said: Vec<String> = run
            .get("entries")
            .and_then(|e| e.as_array())
            .into_iter()
            .flatten()
            .filter(|e| matches!(str_of(e, "kind"), Some("warning") | Some("error") | Some("stop") | Some("feedback")))
            .filter_map(|e| str_of(e, "text"))
            .map(|t| plain(t, 200))
            .filter(|t| !t.is_empty())
            .collect();
        if verb.is_none() && said.is_empty() {
            return Vec::new();
        }
        // no event name: the detail carries "" and the UI says "A Codex hook …"
        let event = plain(str_of(run, "eventName").unwrap_or(""), 40);
        let detail = said.first().cloned().or_else(|| str_of(run, "statusMessage").map(|m| plain(m, 200)));
        let head = if event.is_empty() {
            format!("A Codex hook {}", verb.unwrap_or("reported"))
        } else {
            format!("Codex {event} hook {}", verb.unwrap_or("reported"))
        };
        let said = detail.filter(|d| !d.is_empty()).unwrap_or_default();
        // failed / blocked / stopped, else it only said something
        let state = if verb.is_some() { str_of(run, "status").unwrap_or("reported") } else { "reported" };
        vec![StreamEvent::coded_info(
            if said.is_empty() { format!("{head}.") } else { format!("{head}: {said}") },
            json!({"code": "hook", "event": event, "state": state, "said": said}),
        )]
    }

    /// The thread a message is about: the one it names, else this turn's.
    fn thread_of(&self, p: &Value) -> String {
        str_of(p, "threadId").map(String::from).or_else(|| self.thread_id.clone()).unwrap_or_default()
    }

    /// Keeps each thread's edits as they start and grow (`item/started`,
    /// `item/fileChange/patchUpdated`) until they end: an approval request
    /// names only the item, and its card shows these changes.
    fn track_files(&mut self, method: &str, p: &Value) {
        let item = p.get("item").unwrap_or(&Value::Null);
        let is_edit = item.get("type").and_then(|t| t.as_str()) == Some("fileChange");
        let (id, changes) = match method {
            "item/started" if is_edit => (str_of(item, "id"), item.get("changes")),
            "item/fileChange/patchUpdated" => (str_of(p, "itemId"), p.get("changes")),
            "item/completed" if is_edit => {
                if let Some(id) = str_of(item, "id") {
                    let key = (self.thread_of(p), id.to_string());
                    self.files.remove(&key);
                }
                return;
            }
            _ => return,
        };
        if let (Some(id), Some(ch)) = (id, changes) {
            let key = (self.thread_of(p), id.to_string());
            self.files.insert(key, ch.clone());
        }
    }

    /// What an approval request asks for (None: not an approval request).
    fn ask_of(&self, method: &str, p: &Value) -> Option<Ask> {
        let reason = str_of(p, "reason").map(String::from);
        match method {
            "item/commandExecution/requestApproval" | "execCommandApproval" => {
                let legacy = method == "execCommandApproval";
                let command = if legacy {
                    p.get("command")
                        .and_then(|c| c.as_array())
                        .map(|a| a.iter().filter_map(|s| s.as_str()).collect::<Vec<_>>().join(" "))
                        .unwrap_or_default()
                } else {
                    str_of(p, "command").unwrap_or("").to_string()
                };
                let stdin = p.get("kind").and_then(|k| k.as_str()) == Some("writeStdin");
                // the card leads with what it does; the exact line that
                // will run stays visible under it
                let title = friendly_command(p, &command);
                let body = (title != command && !command.is_empty()).then_some(command);
                Some(Ask {
                    legacy,
                    blind: false,
                    kind: if stdin { "stdin" } else { "command" },
                    title,
                    body,
                    cwd: str_of(p, "cwd").map(String::from),
                    reason,
                })
            }
            "item/fileChange/requestApproval" | "applyPatchApproval" => {
                let legacy = method == "applyPatchApproval";
                let changes = if legacy {
                    exec_changes_v1(p.get("fileChanges").unwrap_or(&Value::Null))
                } else {
                    str_of(p, "itemId")
                        .and_then(|i| self.files.get(&(self.thread_of(p), i.to_string())))
                        .map(exec_changes)
                        .unwrap_or(Value::Array(Vec::new()))
                };
                // nothing to show (an edit never seen, or an empty one): the
                // card would ask to allow changes it can't show
                let blind = changes.as_array().is_none_or(|a| a.is_empty());
                Some(Ask {
                    legacy,
                    blind,
                    kind: "file",
                    title: paths(&changes),
                    body: diffs(&changes),
                    cwd: str_of(p, "grantRoot").map(String::from),
                    reason,
                })
            }
            _ => None,
        }
    }

    fn on_request(&mut self, id: Value, method: &str, p: &Value) -> Vec<StreamEvent> {
        let key = request_key(&id);
        if let Some(a) = self.ask_of(method, p) {
            // Supervised waits for the person; any other mode declines at
            // once, like `exec` (which can't ask) — and says so. An edit whose
            // changes never arrived is declined in any mode: a card only asks
            // about what it shows (like antigravity.rs)
            if a.blind || !self.spec.policy.supervised {
                let decision = if a.legacy {
                    let why = if a.blind {
                        "Renviel couldn't show these changes — declined."
                    } else {
                        "This permission mode can't ask — declined."
                    };
                    json!({"denied": {"rejection": why}})
                } else {
                    json!("decline")
                };
                self.send(json!({"jsonrpc": "2.0", "id": id, "result": {"decision": decision}}));
                let what = if a.title.is_empty() { a.kind.to_string() } else { a.title.clone() };
                let why = if a.blind { "unseen" } else { "mode" };
                return vec![StreamEvent::coded_info(
                    if a.blind {
                        format!("codex asked for approval ({what}) — declined: Renviel never saw what it would change, so no card could show it.")
                    } else {
                        format!("codex asked for approval ({what}) — declined: this permission mode can't ask. Use Supervised to answer such requests.")
                    },
                    json!({"code": "approval_declined", "agent": "Codex", "what": what, "why": why}),
                )];
            }
            let card = StreamEvent::Approval {
                id: key.clone(),
                kind: a.kind.into(),
                title: a.title,
                body: a.body,
                cwd: a.cwd,
                reason: a.reason,
            };
            self.pending
                .lock()
                .unwrap()
                .insert(key, Pending { rpc_id: id, legacy: a.legacy, questions: None, card: card.clone() });
            return vec![card];
        }
        match method {
            // the model asks the person (its `request_user_input` tool). A
            // question isn't a permission: answering grants nothing, so any
            // turn a person watches shows the card, whatever its mode — only
            // approvals are Supervised-only (exec can't ask, and the other
            // modes promise not to). Codex has offered the tool in its default
            // mode too since 0.172.0; nobody watches an unattended turn, which
            // gets no answers at once instead of waiting forever.
            "item/tool/requestUserInput" => {
                let questions = user_input_questions(p);
                if self.spec.unattended || questions.is_empty() {
                    self.send(no_answers(&id));
                    return vec![if questions.is_empty() {
                        StreamEvent::coded_info(
                            "codex asked a question Renviel couldn't read — sent no answer",
                            json!({"code": "unreadable", "agent": "Codex", "what": ""}),
                        )
                    } else {
                        StreamEvent::coded_info(
                            "codex asked a question — nobody is watching this run, so it got no answer",
                            json!({"code": "question_unanswered", "agent": "Codex", "what": ""}),
                        )
                    }];
                }
                let card = StreamEvent::Approval {
                    id: key.clone(),
                    kind: "question".into(),
                    title: questions[0].question.clone(),
                    body: serde_json::to_string(&questions).ok(),
                    cwd: None,
                    reason: None,
                };
                self.pending
                    .lock()
                    .unwrap()
                    .insert(key, Pending { rpc_id: id, legacy: false, questions: Some(questions), card: card.clone() });
                vec![card]
            }
            // an MCP server asking for input: not something the chat can
            // answer yet — declined, so the tool call returns
            "mcpServer/elicitation/request" => {
                self.send(json!({"jsonrpc": "2.0", "id": id, "result": {"action": "decline", "content": null, "_meta": null}}));
                // the server's own words, plain (form, openai form and url modes
                // all carry a `message`; a url is never shown or opened)
                let named = plain(str_of(p, "serverName").unwrap_or(""), 60);
                let server = if named.is_empty() { "an MCP server".to_string() } else { named.clone() };
                let link = str_of(p, "mode") == Some("url");
                let asks = if link { "asked you to open a link" } else { "asked for input" };
                let words = plain(str_of(p, "message").unwrap_or(""), 160);
                let said = if words.is_empty() { String::new() } else { format!(": \"{words}\"") };
                vec![StreamEvent::coded_info(
                    format!("The MCP server {server} {asks}{said} — declined, Renviel can't answer these yet."),
                    json!({"code": "mcp_declined", "server": named, "link": link, "said": words}),
                )]
            }
            _ => {
                self.send(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": format!("Renviel can't answer {method}")}}));
                vec![StreamEvent::coded_info(
                    format!("codex asked for {method} — not supported, declined"),
                    json!({"code": "unsupported", "agent": "Codex", "method": method}),
                )]
            }
        }
    }
}

/// One approval request, parsed.
struct Ask {
    /// v1 `execCommandApproval` / `applyPatchApproval`
    legacy: bool,
    /// a file change whose changes Renviel never saw: declined, never asked
    blind: bool,
    kind: &'static str,
    title: String,
    body: Option<String>,
    cwd: Option<String>,
    reason: Option<String>,
}

/// The row a tool item opens with (`item/started`): a command, an edit (its
/// diff so far) or an MCP call. Other items (messages, reasoning, searches)
/// show once they complete.
fn started_tool(item: &Value) -> Option<StreamEvent> {
    match item.get("type").and_then(|t| t.as_str())? {
        "commandExecution" => Some(StreamEvent::Tool {
            name: "command".into(),
            detail: str_of(item, "command").unwrap_or("").to_string(),
            body: None,
        }),
        "fileChange" => {
            let changes = exec_changes(item.get("changes").unwrap_or(&Value::Null));
            Some(StreamEvent::Tool {
                name: "file_change".into(),
                detail: engine::summarize_file_changes(&changes),
                body: diffs(&changes),
            })
        }
        "mcpToolCall" => Some(StreamEvent::Tool {
            name: "mcp_tool_call".into(),
            detail: str_of(item, "tool").unwrap_or("").to_string(),
            body: None,
        }),
        // Codex waits on purpose (its `clock.sleep`): said, or it looks stuck
        "sleep" => Some(StreamEvent::Tool { name: "waiting".into(), detail: wait_time(item.get("durationMs").and_then(|d| d.as_u64()).unwrap_or(0)), body: None }),
        _ => None,
    }
}

/// "45 s", "12 min", "1 h 30 min"
fn wait_time(ms: u64) -> String {
    let s = ms.div_ceil(1000);
    match (s / 3600, s % 3600 / 60) {
        (0, 0) => format!("{s} s"),
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m} min"),
    }
}

/// A finished image item (ThreadItem, `generate-ts` 0.160.0) as a tool row
/// with its picture (`RawImage`, copied by the runner): `imageView {id, path}`
/// = an image the agent looked at (`view_image`; captured on the real
/// app-server with fake-responses.py `VIEW:`), `imageGeneration {id, status,
/// revisedPrompt, result, failure, savedPath?}` = one it made — `result` read
/// as base64 bytes (the Responses API's image_generation_call result) and
/// `savedPath` as the file codex wrote; both are offered, the copy is named by
/// its content, so the same picture is one file. Not seen live: the tool is
/// not offered with an API key / custom provider. None = not an image item.
fn image_item(item: &Value) -> Option<Vec<StreamEvent>> {
    let kind = item.get("type").and_then(|t| t.as_str())?;
    let id = str_of(item, "id").filter(|i| !i.is_empty())?.to_string();
    let (name, detail, ok, sources): (&str, String, bool, Vec<ImageSource>) = match kind {
        "imageView" => {
            let path = str_of(item, "path").unwrap_or("").to_string();
            let src = (!path.is_empty()).then(|| ImageSource::File { path: path.clone() });
            ("view_image", path, true, src.into_iter().collect())
        }
        "imageGeneration" => {
            let failed = item.get("failure").is_some_and(|f| !f.is_null()) || str_of(item, "status") == Some("failed");
            let mut src = Vec::new();
            if let Some(r) = str_of(item, "result").filter(|r| !r.trim().is_empty()) {
                src.push(ImageSource::Base64 { data: r.to_string() });
            }
            if let Some(p) = str_of(item, "savedPath").filter(|p| !p.is_empty()) {
                src.push(ImageSource::File { path: p.to_string() });
            }
            let prompt = str_of(item, "revisedPrompt").unwrap_or("").to_string();
            ("image_generation", prompt, !failed, src)
        }
        _ => return None,
    };
    let alt = if name == "view_image" {
        std::path::Path::new(&detail).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
    } else {
        engine::one_line(&detail, 200)
    };
    let mut out = vec![
        StreamEvent::ToolStart { id: id.clone(), name: name.into(), detail, body: None },
        StreamEvent::ToolEnd { id: id.clone(), ok, output: None, exit_code: None, duration_ms: None },
    ];
    if ok {
        for source in sources {
            out.push(StreamEvent::RawImage { tool_id: Some(id.clone()), source, alt: alt.clone() });
        }
    }
    Some(out)
}

/// A command / edit / MCP item's row with its id (ThreadItem in
/// `codex app-server generate-ts`, 0.160.0): `ToolStart` — the same id's later
/// rows update it — and, once it ended, `ToolEnd` with `aggregatedOutput`,
/// `exitCode`, `durationMs` (an MCP call: its error message). Anything else
/// passes through unchanged.
fn with_id(item: &Value, ev: StreamEvent, done: bool) -> Vec<StreamEvent> {
    let kind = item.get("type").and_then(|t| t.as_str()).unwrap_or("");
    let id = str_of(item, "id").filter(|i| !i.is_empty());
    let (Some(id), StreamEvent::Tool { name, detail, body }, true) =
        (id, &ev, matches!(kind, "commandExecution" | "fileChange" | "mcpToolCall" | "sleep"))
    else {
        return vec![ev];
    };
    let mut out = vec![StreamEvent::ToolStart { id: id.into(), name: name.clone(), detail: detail.clone(), body: body.clone() }];
    let status = str_of(item, "status").unwrap_or("");
    if done || matches!(status, "completed" | "failed" | "declined") {
        let exit_code = item.get("exitCode").and_then(|c| c.as_i64());
        let output = str_of(item, "aggregatedOutput")
            .filter(|o| !o.trim().is_empty())
            .map(String::from)
            // an MCP call: what it answered (a show_visual names its visual)
            .or_else(|| if kind == "mcpToolCall" { engine::mcp_result_text(item) } else { None })
            .or_else(|| item.pointer("/error/message").and_then(|m| m.as_str()).filter(|o| !o.trim().is_empty()).map(String::from));
        out.push(StreamEvent::ToolEnd {
            id: id.into(),
            ok: !matches!(status, "failed" | "declined") && exit_code.is_none_or(|c| c == 0),
            output,
            exit_code,
            duration_ms: item.get("durationMs").and_then(|d| d.as_u64()),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `key`: tests run in parallel, and every turn registers under its key
    fn driver(key: &str, resume: Option<&str>) -> (Driver, UnboundedReceiver<Outgoing>) {
        driver_in(key, resume, "supervised")
    }

    fn driver_in(key: &str, resume: Option<&str>, perm: &str) -> (Driver, UnboundedReceiver<Outgoing>) {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let spec = TurnSpec {
            writable_roots: None,
            policy: policy(perm),
            resume: resume.map(String::from),
            cwd: "/w".into(),
            model: Some("gpt-5.5".into()),
            effort: Some("high".into()),
            prompt: "fix it".into(),
            images: vec!["/w/shot.png".into()],
            unattended: false,
            compact: false,
            review: None,
        };
        (Driver::start(key, spec, tx), rx)
    }

    fn sent(rx: &mut UnboundedReceiver<Outgoing>) -> Vec<Value> {
        let mut out = Vec::new();
        while let Ok(m) = rx.try_recv() {
            if let Outgoing::Line(s) = m {
                out.push(serde_json::from_str(&s).unwrap());
            }
        }
        out
    }

    /// One supervised turn on the real `codex app-server` with a fake model
    /// (scripts/fake-responses.py: its first answer is a shell call), the
    /// person answering `decision`: the thread id and every event.
    #[allow(clippy::too_many_arguments)]
    async fn real_turn(
        base: &str,
        bin: &std::path::Path,
        root: &std::path::Path,
        resume: Option<String>,
        perm: &str,
        decision: &str,
        key: &str,
        // steer the turn with this text as soon as its answer starts streaming
        steer_text: Option<&str>,
    ) -> (String, Vec<StreamEvent>) {
        real_turn_with("create the file", base, bin, root, resume, perm, decision, key, steer_text).await
    }

    /// `real_turn` with the prompt the fake model reads its directives from
    /// (`RUN:`, `CALL: <tool> <json>` …).
    #[allow(clippy::too_many_arguments)]
    async fn real_turn_with(
        prompt: &str,
        base: &str,
        bin: &std::path::Path,
        root: &std::path::Path,
        resume: Option<String>,
        perm: &str,
        decision: &str,
        key: &str,
        steer_text: Option<&str>,
    ) -> (String, Vec<StreamEvent>) {
        real_turn_at(None, prompt, base, bin, root, resume, perm, decision, key, steer_text).await
    }

    /// `real_turn_with` at a reasoning effort (`TurnSpec.effort`).
    #[allow(clippy::too_many_arguments)]
    async fn real_turn_at(
        effort: Option<&str>,
        prompt: &str,
        base: &str,
        bin: &std::path::Path,
        root: &std::path::Path,
        resume: Option<String>,
        perm: &str,
        decision: &str,
        key: &str,
        steer_text: Option<&str>,
    ) -> (String, Vec<StreamEvent>) {
        use tokio::io::AsyncBufReadExt;
        let (home, work) = (root.join(".codex"), root.join("work"));
        let mut child = tokio::process::Command::new(bin)
            .arg("app-server")
            .arg("-c")
            .arg("model_provider=\"fake\"")
            .arg("-c")
            .arg(format!("model_providers.fake={{name=\"fake\",base_url=\"{base}\",wire_api=\"responses\",supports_websockets=false}}"))
            .env("CODEX_HOME", &home)
            .env("HOME", root)
            .env_remove("OPENAI_API_KEY")
            .current_dir(&work)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .expect("codex app-server");
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        spawn_writer(child.stdin.take().unwrap(), rx);
        let spec = TurnSpec {
            writable_roots: None,
            policy: policy(perm),
            resume,
            cwd: work.to_string_lossy().into_owned(),
            model: Some("fake-model".into()),
            effort: effort.map(String::from),
            prompt: prompt.into(),
            images: Vec::new(),
            unattended: false,
            compact: prompt == "/compact",
            // "/review": Codex's own reviewer over the folder's uncommitted changes;
            // "/review <text>": over what the text names (a session's own files)
            review: if prompt == "/review" {
                Some(json!({"type": "uncommittedChanges"}))
            } else {
                prompt.strip_prefix("/review ").map(|i| json!({"type": "custom", "instructions": i}))
            },
        };
        let mut d = Driver::start(key, spec, tx);
        let mut lines = tokio::io::BufReader::new(child.stdout.take().unwrap()).lines();
        let (mut thread, mut events) = (String::new(), Vec::new());
        let mut steering: Option<std::thread::JoinHandle<Result<(), String>>> = None;
        while !d.finished {
            let line = tokio::time::timeout(std::time::Duration::from_secs(60), lines.next_line())
                .await
                .expect("app-server went quiet")
                .unwrap()
                .expect("app-server exited mid-turn");
            for ev in d.on_line(&line) {
                match &ev {
                    StreamEvent::SessionStarted { cli_session_id } => thread = cli_session_id.clone(),
                    // the person types while the answer streams: `steer` waits for
                    // Codex's verdict on its own thread, this loop keeps reading
                    StreamEvent::TextDelta { .. } if steer_text.is_some() && steering.is_none() => {
                        let (k, text) = (key.to_string(), steer_text.unwrap().to_string());
                        steering = Some(std::thread::spawn(move || steer(&k, &text)));
                    }
                    StreamEvent::Approval { id, .. } => {
                        // a window that restarted now could still show this card
                        assert!(
                            pending_cards(key).iter().any(|c| matches!(c, StreamEvent::Approval { id: i, .. } if i == id)),
                            "the waiting card can be asked for"
                        );
                        answer(key, id, decision).unwrap()
                    }
                    _ => {}
                }
                events.push(ev);
            }
        }
        d.close();
        if let Some(h) = steering {
            h.join().unwrap().expect("Codex accepted the steering message");
        }
        let exited = tokio::time::timeout(std::time::Duration::from_secs(10), child.wait()).await;
        assert!(exited.is_ok(), "app-server exits once its stdin closes");
        (thread, events)
    }

    /// The whole loop with the installed codex and a fake model:
    /// `python3 src-tauri/scripts/fake-responses.py 18777 "touch approved.txt" &`
    /// then `RENVIEL_FAKE_RESPONSES=http://127.0.0.1:18777/v1 cargo test
    /// codex_rpc::tests::real_app_server -- --ignored` (codex from
    /// RENVIEL_CODEX_BIN, else ~/.renviel/cli/bin/codex). Turn 1 starts a
    /// thread and the command is allowed; turn 2 resumes that thread in a
    /// FRESH app-server (what every later turn of a session does) and the
    /// command is refused. Checked on codex-cli 0.157.1.
    #[test]
    #[ignore]
    fn real_app_server() {
        let base = std::env::var("RENVIEL_FAKE_RESPONSES").expect("RENVIEL_FAKE_RESPONSES");
        let bin = std::env::var("RENVIEL_CODEX_BIN")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| dirs::home_dir().unwrap().join(".renviel/cli/bin/codex"));
        let root = std::env::temp_dir().join(format!("renviel-codex-rpc-{}", std::process::id()));
        let work = root.join("work");
        std::fs::create_dir_all(root.join(".codex")).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let ran = |ev: &[StreamEvent], declined: bool| {
            ev.iter().any(|e| matches!(e, StreamEvent::Tool { name, detail, .. } | StreamEvent::ToolStart { name, detail, .. }
                if name == "command" && detail.contains("approved.txt") && detail.ends_with("(declined)") == declined))
        };
        // the command's row: started before it ended, one id, the outcome at the end
        let ended = |ev: &[StreamEvent], ok: bool| {
            let id = ev.iter().find_map(|e| match e {
                StreamEvent::ToolStart { id, name, .. } if name == "command" => Some(id.clone()),
                _ => None,
            });
            let start = ev.iter().position(|e| matches!(e, StreamEvent::ToolStart { name, .. } if name == "command"));
            let end = ev.iter().position(|e| matches!(e, StreamEvent::ToolEnd { id: i, ok: o, .. } if Some(i) == id.as_ref() && *o == ok));
            matches!((start, end), (Some(s), Some(e)) if s < e)
        };
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            // 1: a new thread, the command allowed
            let (thread, ev) = real_turn(&base, &bin, &root, None, "supervised", "accept", "t-real-1", None).await;
            assert!(!thread.is_empty());
            assert!(ev.iter().any(|e| matches!(e, StreamEvent::Approval { kind, title, .. }
                if kind == "command" && title.contains("touch approved.txt"))));
            assert!(ran(&ev, false), "the allowed command shows as a step");
            assert!(ended(&ev, true), "the command's row starts, then ends ok: {ev:?}");
            assert!(ev.iter().any(|e| matches!(e, StreamEvent::Text { .. })), "the reply arrives");
            assert!(ev.iter().any(|e| matches!(e, StreamEvent::Usage { .. })), "usage is reported");
            assert!(work.join("approved.txt").exists(), "the allowed command ran");

            // 2: the same thread resumed, the command refused
            std::fs::remove_file(work.join("approved.txt")).unwrap();
            let (again, ev) = real_turn(&base, &bin, &root, Some(thread.clone()), "supervised", "decline", "t-real-2", None).await;
            assert_eq!(again, thread, "the resumed turn continues the same thread");
            assert!(ev.iter().any(|e| matches!(e, StreamEvent::Approval { .. })), "the resumed turn asks too");
            assert!(ran(&ev, true), "the refused command is marked declined");
            assert!(ended(&ev, false), "a refused command ends as failed");
            assert!(!work.join("approved.txt").exists(), "a refused command doesn't run");
            assert!(ev.iter().any(|e| matches!(e, StreamEvent::Text { .. })), "and the turn still answers");
        });
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Codex's off level on the app-server (the way Codex turns run): the
    /// Responses request carries `reasoning.effort = "none"`.
    /// `python3 src-tauri/scripts/fake-responses.py 18816 - <log> &` then
    /// `RENVIEL_FAKE_RESPONSES=http://127.0.0.1:18816/v1 RENVIEL_FAKE_RESPONSES_LOG=<log>
    /// cargo test codex_rpc::tests::real_app_server_effort_none -- --ignored`.
    /// Checked on codex-cli 0.174.0.
    #[test]
    #[ignore]
    fn real_app_server_effort_none() {
        let base = std::env::var("RENVIEL_FAKE_RESPONSES").expect("RENVIEL_FAKE_RESPONSES");
        let log = std::env::var("RENVIEL_FAKE_RESPONSES_LOG").expect("RENVIEL_FAKE_RESPONSES_LOG");
        let bin = std::env::var("RENVIEL_CODEX_BIN")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| dirs::home_dir().unwrap().join(".renviel/cli/bin/codex"));
        let root = std::env::temp_dir().join(format!("renviel-codex-rpc-none-{}", std::process::id()));
        std::fs::create_dir_all(root.join(".codex")).unwrap();
        std::fs::create_dir_all(root.join("work")).unwrap();
        let before = std::fs::read_to_string(&log).unwrap_or_default().lines().count();
        let rt = tokio::runtime::Runtime::new().unwrap();
        let (_, ev) = rt.block_on(real_turn_at(Some("none"), "say hi", &base, &bin, &root, None, "read-only", "decline", "t-real-none", None));
        assert!(ev.iter().any(|e| matches!(e, StreamEvent::Done { ok: true })), "{ev:?}");
        let text = std::fs::read_to_string(&log).expect("the fake server's log");
        let line = text.lines().skip(before).find_map(|l| serde_json::from_str::<serde_json::Value>(l).ok()).expect("a request");
        println!("reasoning: {}", line["reasoning"]);
        assert_eq!(line["reasoning"]["effort"], "none");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// What the app-server adds over `exec`, on the real binary: with
    /// `FAKE_DELTAS=8 FAKE_DELTA_MS=40 FAKE_REASONING=1 python3
    /// src-tauri/scripts/fake-responses.py 18815 - &` and
    /// `RENVIEL_FAKE_RESPONSES_STREAM=http://127.0.0.1:18815/v1 cargo test
    /// codex_rpc::tests::real_app_server_streams -- --ignored`: a thread that
    /// `codex exec` began (an existing session) is resumed by an unattended
    /// (workspace-write) turn whose answer and reasoning summary arrive as
    /// deltas BEFORE the turn ends, then once whole (deduplicated by the runner).
    #[test]
    #[ignore]
    fn real_app_server_streams() {
        let base = std::env::var("RENVIEL_FAKE_RESPONSES_STREAM").expect("RENVIEL_FAKE_RESPONSES_STREAM");
        let bin = std::env::var("RENVIEL_CODEX_BIN")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| dirs::home_dir().unwrap().join(".renviel/cli/bin/codex"));
        let root = std::env::temp_dir().join(format!("renviel-codex-stream-{}", std::process::id()));
        let work = root.join("work");
        std::fs::create_dir_all(root.join(".codex")).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        // an existing session: a thread begun by `codex exec`
        let out = std::process::Command::new(&bin)
            .args(["exec", "--json", "--skip-git-repo-check", "-C"])
            .arg(&work)
            .args(["-c", "model_provider=\"fake\"", "-c"])
            .arg(format!("model_providers.fake={{name=\"fake\",base_url=\"{base}\",wire_api=\"responses\",supports_websockets=false}}"))
            .args(["-m", "fake-model", "hello"])
            .env("CODEX_HOME", root.join(".codex"))
            .env("HOME", &root)
            .env_remove("OPENAI_API_KEY")
            .current_dir(&work)
            .stdin(std::process::Stdio::null())
            .output()
            .expect("codex exec");
        let stdout = String::from_utf8_lossy(&out.stdout);
        let thread = stdout
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .find_map(|v| (v["type"] == "thread.started").then(|| v["thread_id"].as_str().map(String::from)).flatten())
            .expect("exec started a thread");
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let (again, ev) = real_turn(&base, &bin, &root, Some(thread.clone()), "workspace-write", "decline", "t-real-stream", None).await;
            assert_eq!(again, thread, "the exec thread continues");
            let deltas: Vec<&str> = ev.iter().filter_map(|e| if let StreamEvent::TextDelta { text } = e { Some(text.as_str()) } else { None }).collect();
            assert!(deltas.len() >= 4, "the answer streams in pieces: {deltas:?}");
            let whole = ev.iter().find_map(|e| if let StreamEvent::Text { text } = e { Some(text.clone()) } else { None }).expect("and arrives whole once");
            assert_eq!(whole.trim(), deltas.concat().trim(), "the whole text is what streamed (the runner drops the repeat)");
            // the first piece comes before the whole message
            let first_delta = ev.iter().position(|e| matches!(e, StreamEvent::TextDelta { .. })).unwrap();
            let text_at = ev.iter().position(|e| matches!(e, StreamEvent::Text { .. })).unwrap();
            assert!(first_delta < text_at);
            let thinking: String = ev.iter().filter_map(|e| if let StreamEvent::ReasoningDelta { text } = e { Some(text.as_str()) } else { None }).collect();
            assert!(thinking.contains("Thinking"), "the reasoning summary streams: {thinking:?}");
            assert!(!ev.iter().any(|e| matches!(e, StreamEvent::Reasoning { .. })), "and isn't repeated once whole");
            assert!(ev.iter().any(|e| matches!(e, StreamEvent::Usage { .. })), "usage is reported");
            assert!(!ev.iter().any(|e| matches!(e, StreamEvent::Approval { .. })), "an unattended turn never waits");
        });
        let _ = std::fs::remove_dir_all(&root);
    }

    /// `/compact` on the real app-server: a thread `codex exec` began is resumed and
    /// compacted with `thread/compact/start` (Codex asks the model for the summary),
    /// the compaction row arrives and the run ends by itself, the thread id stays.
    ///   python3 src-tauri/scripts/fake-responses.py 18961 - <log> &
    ///   RENVIEL_FAKE_RESPONSES_COMPACT=http://127.0.0.1:18961/v1 RENVIEL_CODEX_BIN=<codex> \
    ///   cargo test real_app_server_compacts -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_app_server_compacts() {
        let base = std::env::var("RENVIEL_FAKE_RESPONSES_COMPACT").expect("RENVIEL_FAKE_RESPONSES_COMPACT");
        let bin = std::env::var("RENVIEL_CODEX_BIN")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| dirs::home_dir().unwrap().join(".renviel/cli/bin/codex"));
        let root = std::env::temp_dir().join(format!("renviel-codex-compact-{}", std::process::id()));
        let work = root.join("work");
        std::fs::create_dir_all(root.join(".codex")).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let out = std::process::Command::new(&bin)
            .args(["exec", "--json", "--skip-git-repo-check", "-C"])
            .arg(&work)
            .args(["-c", "model_provider=\"fake\"", "-c"])
            .arg(format!("model_providers.fake={{name=\"fake\",base_url=\"{base}\",wire_api=\"responses\",supports_websockets=false}}"))
            .args(["-m", "fake-model", "hello"])
            .env("CODEX_HOME", root.join(".codex"))
            .env("HOME", &root)
            .env_remove("OPENAI_API_KEY")
            .current_dir(&work)
            .stdin(std::process::Stdio::null())
            .output()
            .expect("codex exec");
        let stdout = String::from_utf8_lossy(&out.stdout);
        let thread = stdout
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .find_map(|v| (v["type"] == "thread.started").then(|| v["thread_id"].as_str().map(String::from)).flatten())
            .expect("exec started a thread");
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let (again, ev) = real_turn_with("/compact", &base, &bin, &root, Some(thread.clone()), "workspace-write", "decline", "t-real-compact", None).await;
            eprintln!("{ev:#?}");
            assert_eq!(again, thread, "the same thread, compacted");
            assert!(
                ev.iter().any(|e| matches!(e, StreamEvent::Info { message, .. } if message == COMPACTED)),
                "the compaction is reported: {ev:?}"
            );
            assert!(!ev.iter().any(|e| matches!(e, StreamEvent::Error { .. })), "no error: {ev:?}");
        });
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Codex's own reviewer on the real app-server: a new read-only thread gets
    /// `review/start` over a git folder's uncommitted change, the fake model
    /// answers as Codex's reviewer (FAKE_REVIEW), and the run's answer is the
    /// review Codex rendered: the title with its priority, `<path>:<start>-<end>`,
    /// the body (what lib/diff-review.ts parseCodexReview reads).
    ///   FAKE_REVIEW='{"findings":[{"title":"[P1] Line two","body":"Never read.","confidence_score":0.8,"priority":1,"code_location":{"absolute_file_path":"/x/a.txt","line_range":{"start":2,"end":2}}}],"overall_correctness":"patch is incorrect","overall_explanation":"One problem.","overall_confidence_score":0.7}' \
    ///   python3 src-tauri/scripts/fake-responses.py 18962 - <log> &
    ///   RENVIEL_FAKE_RESPONSES_REVIEW=http://127.0.0.1:18962/v1 RENVIEL_CODEX_BIN=<codex> \
    ///   cargo test real_app_server_review -- --ignored --nocapture
    /// Then the custom target a session that isn't a branch folder gets (its
    /// files and lines as instructions, `review_instructions`).
    /// Checked 2026-11-14 on codex-cli 0.155.1 and 0.169.0.
    #[test]
    #[ignore]
    fn real_app_server_review() {
        let base = std::env::var("RENVIEL_FAKE_RESPONSES_REVIEW").expect("RENVIEL_FAKE_RESPONSES_REVIEW");
        let bin = std::env::var("RENVIEL_CODEX_BIN")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| dirs::home_dir().unwrap().join(".renviel/cli/bin/codex"));
        let root = std::env::temp_dir().join(format!("renviel-codex-review-{}", std::process::id()));
        let work = root.join("work");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join(".codex")).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let git = |args: &[&str]| {
            assert!(std::process::Command::new("git").args(args).current_dir(&work).output().unwrap().status.success(), "{args:?}");
        };
        git(&["init", "-q", "-b", "main"]);
        git(&["config", "user.email", "t@example.com"]);
        git(&["config", "user.name", "T"]);
        std::fs::write(work.join("a.txt"), "one\n").unwrap();
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", "first"]);
        std::fs::write(work.join("a.txt"), "one\ntwo\n").unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let (thread, ev) = real_turn_with("/review", &base, &bin, &root, None, "read-only", "decline", "t-real-review", None).await;
            eprintln!("{ev:#?}");
            assert!(!thread.is_empty(), "a thread was started");
            let texts: Vec<&String> = ev.iter().filter_map(|e| if let StreamEvent::Text { text } = e { Some(text) } else { None }).collect();
            assert_eq!(texts.len(), 1, "one answer: {texts:?}");
            assert!(texts[0].contains("Review comment") && texts[0].contains(" — ") && texts[0].contains("[P"), "{}", texts[0]);
            assert!(ev.iter().any(|e| matches!(e, StreamEvent::Done { ok: true })), "{ev:?}");
            assert!(!ev.iter().any(|e| matches!(e, StreamEvent::Error { .. })), "no error: {ev:?}");
            // a session's own files (not a branch folder): the custom target
            // with the review question's files, the same rendered review back
            let asked = "Review the changes made in this session.\n\nChanged files:\n- a.txt (modified, +1 -0): lines 2\n\nAnswer with a one-line summary, then a list.\nUse a file path from the list.";
            let instructions = review_instructions(asked);
            assert!(!instructions.contains("Answer with"), "{instructions}");
            let (thread, ev) = real_turn_with(&format!("/review {instructions}"), &base, &bin, &root, None, "read-only", "decline", "t-real-review-custom", None).await;
            assert!(!thread.is_empty(), "a thread was started");
            let texts: Vec<&String> = ev.iter().filter_map(|e| if let StreamEvent::Text { text } = e { Some(text) } else { None }).collect();
            assert_eq!(texts.len(), 1, "one answer: {ev:?}");
            assert!(texts[0].contains("Review comment") && texts[0].contains("[P"), "{}", texts[0]);
            assert!(ev.iter().any(|e| matches!(e, StreamEvent::Done { ok: true })), "{ev:?}");
        });
        // nothing was written by the review
        assert_eq!(std::fs::read_to_string(work.join("a.txt")).unwrap(), "one\ntwo\n");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A browser MCP server's screenshot through the real app-server, no browser:
    /// `scripts/fake-mcp-image.py` as the only MCP server (pre-approved with
    /// `default_tools_approval_mode`, the way `engine::apply_mcp` does for an
    /// unattended turn), a fake Responses model that calls its `take_screenshot`
    /// (`CALL: mcp__shots/take_screenshot {}`), every line through `Driver::on_line`:
    /// the call's row ends ok and ONE picture follows it. Checked on 0.155.1.
    ///   python3 src-tauri/scripts/fake-responses.py 18951 "touch x" <log> &
    ///   RENVIEL_FAKE_RESPONSES_MCP=http://127.0.0.1:18951/v1 RENVIEL_CODEX_BIN=<codex> \
    ///   cargo test real_app_server_mcp_screenshot -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_app_server_mcp_screenshot() {
        use tokio::io::AsyncBufReadExt;
        let base = std::env::var("RENVIEL_FAKE_RESPONSES_MCP").expect("RENVIEL_FAKE_RESPONSES_MCP");
        let bin = std::env::var("RENVIEL_CODEX_BIN")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| dirs::home_dir().unwrap().join(".renviel/cli/bin/codex"));
        let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("scripts/fake-mcp-image.py");
        let root = std::env::temp_dir().join(format!("renviel-codex-mcp-shot-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work) = (root.join(".codex"), root.join("work"));
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();
        let events = rt.block_on(async {
            let mut child = tokio::process::Command::new(&bin)
                .arg("app-server")
                .arg("-c")
                .arg("model_provider=\"fake\"")
                .arg("-c")
                .arg(format!("model_providers.fake={{name=\"fake\",base_url=\"{base}\",wire_api=\"responses\",supports_websockets=false}}"))
                .arg("-c")
                .arg("mcp_servers.shots.command=\"python3\"")
                .arg("-c")
                .arg(format!("mcp_servers.shots.args=[\"{}\"]", fixture.to_string_lossy()))
                .arg("-c")
                .arg("mcp_servers.shots.default_tools_approval_mode=\"approve\"")
                .env("CODEX_HOME", &home)
                .env("HOME", &root)
                .env_remove("OPENAI_API_KEY")
                .current_dir(&work)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::null())
                .kill_on_drop(true)
                .spawn()
                .expect("codex app-server");
            let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
            spawn_writer(child.stdin.take().unwrap(), rx);
            let spec = TurnSpec {
                writable_roots: None,
                policy: policy("workspace-write"),
                resume: None,
                cwd: work.to_string_lossy().into_owned(),
                model: Some("fake-model".into()),
                effort: None,
                prompt: "show it CALL: mcp__shots/take_screenshot {}".into(),
                images: Vec::new(),
                unattended: true,
                compact: false,
                review: None,
            };
            let mut d = Driver::start("t-real-mcp-shot", spec, tx);
            let mut lines = tokio::io::BufReader::new(child.stdout.take().unwrap()).lines();
            let mut events = Vec::new();
            while !d.finished {
                let line = tokio::time::timeout(std::time::Duration::from_secs(60), lines.next_line())
                    .await
                    .expect("app-server went quiet")
                    .unwrap()
                    .expect("app-server exited mid-turn");
                events.extend(d.on_line(&line));
            }
            d.close();
            events
        });
        let started = events.iter().position(|e| matches!(e, StreamEvent::ToolStart { name, detail, .. } if name == "mcp_tool_call" && detail == "take_screenshot"));
        let ended = events.iter().position(|e| matches!(e, StreamEvent::ToolEnd { ok: true, .. }));
        let pictures: Vec<usize> =
            events.iter().enumerate().filter(|(_, e)| matches!(e, StreamEvent::RawImage { .. })).map(|(i, _)| i).collect();
        println!("row {started:?} ended {ended:?} pictures at {pictures:?}");
        assert!(matches!((started, ended), (Some(s), Some(e)) if s < e), "{events:?}");
        assert_eq!(pictures.len(), 1, "{events:?}");
        assert!(pictures[0] > ended.unwrap(), "the picture follows its row");
        let StreamEvent::RawImage { tool_id, source, .. } = &events[pictures[0]] else { unreachable!() };
        let Some(StreamEvent::ToolStart { id, .. }) = started.map(|s| &events[s]) else { unreachable!() };
        assert_eq!(tool_id.as_ref(), Some(id));
        let bytes = crate::agent_images::load(source).expect("a real PNG");
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
        assert!(events.iter().any(|e| matches!(e, StreamEvent::Text { .. })), "the turn still answers");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// `turn/steer` on the real app-server (0.155 / 0.157): a message sent while
    /// the answer streams is accepted, comes back as `Steered`, the turn goes on
    /// without being interrupted and the model's NEXT request of the same turn
    /// carries the text. With the fake Responses server streaming slowly and
    /// logging:
    ///   FAKE_DELTAS=20 FAKE_DELTA_MS=150 python3 src-tauri/scripts/fake-responses.py 18932 - <log> &
    ///   RENVIEL_FAKE_RESPONSES_STREAM=http://127.0.0.1:18932/v1 RENVIEL_FAKE_RESPONSES_LOG=<log> \
    ///   RENVIEL_CODEX_BIN=<codex> cargo test real_app_server_steers -- --ignored
    #[test]
    #[ignore]
    fn real_app_server_steers() {
        let base = std::env::var("RENVIEL_FAKE_RESPONSES_STREAM").expect("RENVIEL_FAKE_RESPONSES_STREAM");
        let log = std::env::var("RENVIEL_FAKE_RESPONSES_LOG").expect("RENVIEL_FAKE_RESPONSES_LOG");
        let bin = std::env::var("RENVIEL_CODEX_BIN")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| dirs::home_dir().unwrap().join(".renviel/cli/bin/codex"));
        let root = std::env::temp_dir().join(format!("renviel-codex-steer-{}", std::process::id()));
        std::fs::create_dir_all(root.join(".codex")).unwrap();
        std::fs::create_dir_all(root.join("work")).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let marker = "make it shorter STEER-7";
            let (_, ev) = real_turn(&base, &bin, &root, None, "workspace-write", "decline", "t-real-steer", Some(marker)).await;
            let at = |f: &dyn Fn(&StreamEvent) -> bool| ev.iter().position(f);
            let steered = at(&|e| matches!(e, StreamEvent::Steered { text } if text == marker)).expect("Codex accepted it: a Steered event");
            // it didn't interrupt: the answer streamed on and the turn finished once
            let deltas = ev.iter().filter(|e| matches!(e, StreamEvent::TextDelta { .. })).count();
            assert!(deltas >= 10, "the stream wasn't cut short ({deltas} pieces)");
            assert_eq!(ev.iter().filter(|e| matches!(e, StreamEvent::Done { .. })).count(), 1);
            assert!(!ev.iter().any(|e| matches!(e, StreamEvent::Error { .. })), "{ev:?}");
            assert!(steered < ev.len(), "{steered}");
            // and the model got it: a request of the same turn lists the text among the user messages
            let logged = std::fs::read_to_string(&log).unwrap_or_default();
            assert!(logged.lines().any(|l| l.contains("user_texts") && l.contains("STEER-7")), "the model's next request carries the steering text: {logged}");
        });
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A sub-agent on the real app-server (multi-agent v1 is on by default in
    /// codex-cli 0.155.1): the fake model calls `spawn_agent`
    /// (fake-responses.py `CALL: multi_agent_v1/spawn_agent {…}`), the child
    /// thread runs its own turn on the same connection, and the driver turns
    /// it into the call's row and the agents card without taking the child's
    /// `turn/completed` for the turn's end:
    ///   python3 src-tauri/scripts/fake-responses.py 19302 "echo hi" <log> &
    ///   RENVIEL_FAKE_RESPONSES_AGENT=http://127.0.0.1:19302/v1 \
    ///   RENVIEL_CODEX_BIN=<codex> cargo test real_app_server_sub_agent -- --ignored
    /// Checked on codex-cli 0.155.1.
    #[test]
    #[ignore]
    fn real_app_server_sub_agent() {
        let base = std::env::var("RENVIEL_FAKE_RESPONSES_AGENT").expect("RENVIEL_FAKE_RESPONSES_AGENT");
        let bin = std::env::var("RENVIEL_CODEX_BIN")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| dirs::home_dir().unwrap().join(".renviel/cli/bin/codex"));
        let root = std::env::temp_dir().join(format!("renviel-codex-agent-{}", std::process::id()));
        std::fs::create_dir_all(root.join(".codex")).unwrap();
        std::fs::create_dir_all(root.join("work")).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();
        let (_, ev) = rt.block_on(real_turn_with(
            "go CALL: multi_agent_v1/spawn_agent {\"message\":\"say hi\"}",
            &base,
            &bin,
            &root,
            None,
            "workspace-write",
            "decline",
            "t-real-agent",
            None,
        ));
        let _ = std::fs::remove_dir_all(&root);
        // the call: a row that starts, then ends ok with the agent's state
        let start = ev.iter().position(|e| matches!(e, StreamEvent::ToolStart { name, detail, .. }
            if name == "spawn_agent" && detail == "say hi"));
        let end = ev.iter().position(|e| matches!(e, StreamEvent::ToolEnd { ok: true, output: Some(o), .. }
            if o.contains("say hi: ")));
        assert!(matches!((start, end), (Some(s), Some(e)) if s < e), "{ev:?}");
        // the agent is on the card, named by what it was asked and the model it runs on
        assert!(ev.iter().any(|e| matches!(e, StreamEvent::Subagent { id, name, description }
            if !id.is_empty() && name.contains("fake-model") && description == "say hi")), "{ev:?}");
        // the parent's answer arrived and the turn ended once
        assert!(ev.iter().any(|e| matches!(e, StreamEvent::Text { .. })), "{ev:?}");
        assert_eq!(ev.iter().filter(|e| matches!(e, StreamEvent::Done { .. })).count(), 1, "{ev:?}");
    }

    /// A question on the real app-server, through this driver: the fake model
    /// calls `request_user_input` (fake-responses.py `ASK:`), Codex sends
    /// `item/tool/requestUserInput`, the card's answer goes back with
    /// `answer_question` and reaches the model as the tool's output. Codex only
    /// offers the tool in Default mode behind its `default_mode_request_user_input`
    /// feature, which this TEST turns on (Renviel's turns don't):
    ///   python3 src-tauri/scripts/fake-responses.py 18944 true <log> &
    ///   RENVIEL_FAKE_RESPONSES_ASK=http://127.0.0.1:18944/v1 RENVIEL_FAKE_RESPONSES_LOG=<log> \
    ///   cargo test real_app_server_asks -- --ignored
    /// Checked on codex-cli 0.160.0.
    #[test]
    #[ignore]
    fn real_app_server_asks() {
        use tokio::io::AsyncBufReadExt;
        let base = std::env::var("RENVIEL_FAKE_RESPONSES_ASK").expect("RENVIEL_FAKE_RESPONSES_ASK");
        let log = std::env::var("RENVIEL_FAKE_RESPONSES_LOG").expect("RENVIEL_FAKE_RESPONSES_LOG");
        let bin = std::env::var("RENVIEL_CODEX_BIN")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| dirs::home_dir().unwrap().join(".renviel/cli/bin/codex"));
        let root = std::env::temp_dir().join(format!("renviel-codex-ask-{}", std::process::id()));
        let (home, work) = (root.join(".codex"), root.join("work"));
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let ask = r#"ASK: {"questions":[{"id":"color","header":"Color","question":"Which color?","options":[{"label":"Red (Recommended)","description":"warm"},{"label":"Blue","description":"cool"}]}]}"#;
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let mut child = tokio::process::Command::new(&bin)
                .args(["app-server", "--enable", "default_mode_request_user_input", "-c", "model_provider=\"fake\"", "-c"])
                .arg(format!("model_providers.fake={{name=\"fake\",base_url=\"{base}\",wire_api=\"responses\",supports_websockets=false}}"))
                .env("CODEX_HOME", &home)
                .env("HOME", &root)
                .env_remove("OPENAI_API_KEY")
                .current_dir(&work)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::null())
                .kill_on_drop(true)
                .spawn()
                .expect("codex app-server");
            let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
            spawn_writer(child.stdin.take().unwrap(), rx);
            let spec = TurnSpec {
                writable_roots: None,
                policy: policy("workspace-write"),
                resume: None,
                cwd: work.to_string_lossy().into_owned(),
                model: Some("fake-model".into()),
                effort: None,
                prompt: ask.into(),
                images: Vec::new(),
                unattended: false,
                compact: false,
                review: None,
            };
            let key = "t-real-ask";
            let mut d = Driver::start(key, spec, tx);
            let mut lines = tokio::io::BufReader::new(child.stdout.take().unwrap()).lines();
            let mut events = Vec::new();
            while !d.finished {
                let line = tokio::time::timeout(Duration::from_secs(60), lines.next_line())
                    .await
                    .expect("app-server went quiet")
                    .unwrap()
                    .expect("app-server exited mid-turn");
                for ev in d.on_line(&line) {
                    if let StreamEvent::Approval { id, kind, body, .. } = &ev {
                        assert_eq!(kind, "question");
                        let qs: Vec<AgentQuestion> = serde_json::from_str(body.as_deref().unwrap()).unwrap();
                        assert_eq!(qs[0].id.as_deref(), Some("color"));
                        assert!(qs[0].allow_other && !qs[0].secret, "{qs:?}");
                        assert_eq!(pending_cards(key).len(), 1);
                        answer_question(key, id, json!({"color": "Blue"}).as_object().unwrap()).unwrap();
                    }
                    events.push(ev);
                }
            }
            d.close();
            assert!(events.iter().any(|e| matches!(e, StreamEvent::Approval { kind, .. } if kind == "question")), "{events:?}");
            assert!(!events.iter().any(|e| matches!(e, StreamEvent::Error { .. })), "{events:?}");
            let logged = std::fs::read_to_string(&log).unwrap_or_default();
            let out = r#"{\"answers\":{\"color\":{\"answers\":[\"Blue\"]}}}"#;
            assert!(logged.lines().any(|l| l.contains("function_call_output") && l.contains(out)), "the model got the answer: {logged}");
            let _ = tokio::time::timeout(Duration::from_secs(10), child.wait()).await;
        });
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn handshake_starts_a_thread_then_the_turn() {
        let (mut d, mut rx) = driver("t-handshake", None);
        let init = sent(&mut rx);
        assert_eq!(init[0]["method"], "initialize");
        assert!(d.on_line(r#"{"id":1,"result":{"userAgent":"codex"}}"#).is_empty());
        let m = sent(&mut rx);
        assert_eq!(m[0]["method"], "initialized");
        assert_eq!(m[1]["method"], "thread/start");
        assert_eq!(m[1]["params"]["approvalPolicy"], "untrusted");
        assert_eq!(m[1]["params"]["approvalsReviewer"], "user");
        assert_eq!(m[1]["params"]["sandbox"], "workspace-write");
        assert_eq!(m[1]["params"]["model"], "gpt-5.5");
        let ev = d.on_line(r#"{"id":2,"result":{"thread":{"id":"th-1"}}}"#);
        assert!(matches!(&ev[0], StreamEvent::SessionStarted { cli_session_id } if cli_session_id == "th-1"));
        let t = sent(&mut rx);
        assert_eq!(t[0]["method"], "turn/start");
        assert_eq!(t[0]["params"]["threadId"], "th-1");
        assert_eq!(t[0]["params"]["effort"], "high");
        assert_eq!(t[0]["params"]["input"][0]["text"], "fix it");
        assert_eq!(t[0]["params"]["input"][1]["type"], "localImage");
        d.close();
    }

    /// A resumed thread keeps the writable roots it
    /// began with unless the turn names its own: a workspace-write turn sends
    /// the session's extra folders (an empty list too) as `sandboxPolicy`,
    /// a read-only one sends none.
    #[test]
    fn a_workspace_write_turn_names_its_writable_roots() {
        for (perm, roots, expect) in [
            ("workspace-write", Some(vec!["/x".to_string()]), Some(json!(["/x"]))),
            ("workspace-write", Some(vec![]), Some(json!([]))),
            ("read-only", Some(vec!["/x".to_string()]), None),
            ("workspace-write", None, None),
        ] {
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            let spec = TurnSpec {
                writable_roots: roots,
                policy: policy(perm),
                resume: Some("th-9".into()),
                cwd: "/w".into(),
                model: None,
                effort: None,
                prompt: "go".into(),
                images: vec![],
                unattended: false,
                compact: false,
                review: None,
            };
            let mut d = Driver::start(&format!("t-roots-{perm}-{expect:?}"), spec, tx);
            sent(&mut rx);
            d.on_line(r#"{"id":1,"result":{"userAgent":"codex"}}"#);
            sent(&mut rx);
            d.on_line(r#"{"id":2,"result":{"thread":{"id":"th-9"}}}"#);
            let t = sent(&mut rx);
            assert_eq!(t[0]["method"], "turn/start");
            let sp = &t[0]["params"]["sandboxPolicy"];
            match &expect {
                Some(r) => {
                    assert_eq!(sp["type"], "workspaceWrite", "{perm}");
                    assert_eq!(&sp["writableRoots"], r);
                    assert_eq!(sp["networkAccess"], false);
                }
                None => assert!(sp.is_null(), "{perm}: {sp}"),
            }
            d.close();
        }
    }

    /// until `rx` holds a request (the steer call runs on another thread)
    fn wait_sent(rx: &mut UnboundedReceiver<Outgoing>) -> Vec<Value> {
        for _ in 0..300 {
            let v = sent(rx);
            if !v.is_empty() {
                return v;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        panic!("nothing was sent");
    }

    #[test]
    fn steering_names_the_running_turn_and_the_verdict_comes_back() {
        let (mut d, mut rx) = driver_in("t-steer", None, "workspace-write");
        sent(&mut rx);
        d.on_line(r#"{"id":1,"result":{}}"#);
        sent(&mut rx);
        d.on_line(r#"{"id":2,"result":{"thread":{"id":"th-1"}}}"#);
        sent(&mut rx); // turn/start
        // the turn's id isn't known yet
        assert!(steer("t-steer", "go left").unwrap_err().contains("hasn't started"));
        assert!(steer("t-steer", "   ").is_err(), "nothing to send");
        assert!(steer("t-nobody", "go left").unwrap_err().contains("app-server"));
        d.on_line(r#"{"id":3,"result":{"turn":{"id":"tu-1"}}}"#);
        // accepted: Codex's answer releases the call, and the chat gets the row
        let h = std::thread::spawn(|| steer("t-steer", " make it shorter "));
        let req = wait_sent(&mut rx);
        assert_eq!(req[0]["method"], "turn/steer");
        assert_eq!(req[0]["params"]["threadId"], "th-1");
        assert_eq!(req[0]["params"]["expectedTurnId"], "tu-1");
        assert_eq!(req[0]["params"]["input"][0]["text"], "make it shorter");
        let id = req[0]["id"].as_str().unwrap().to_string();
        let ev = d.on_line(&format!(r#"{{"id":"{id}","result":{{"turnId":"tu-1"}}}}"#));
        assert!(matches!(ev.as_slice(), [StreamEvent::Steered { text }] if text == "make it shorter"));
        assert!(h.join().unwrap().is_ok());
        // refused (a review can't be steered): the reason reaches the caller, no row
        let h = std::thread::spawn(|| steer("t-steer", "again"));
        let id = wait_sent(&mut rx)[0]["id"].as_str().unwrap().to_string();
        let ev = d.on_line(&format!(r#"{{"id":"{id}","error":{{"code":-32600,"message":"cannot steer a review turn"}}}}"#));
        assert!(ev.is_empty());
        assert_eq!(h.join().unwrap().unwrap_err(), "cannot steer a review turn");
        // an answer nobody waits for any more changes nothing
        assert!(d.on_line(r#"{"id":"steer-999","result":{"turnId":"x"}}"#).is_empty());
        // once the turn completed it can't be steered
        d.on_line(r#"{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"tu-1","items":[],"status":"completed"}}}"#);
        assert!(steer("t-steer", "too late").unwrap_err().contains("hasn't started"));
        d.close();
    }

    #[test]
    fn a_turn_started_notification_also_names_the_turn() {
        let (mut d, mut rx) = driver_in("t-steer2", None, "workspace-write");
        sent(&mut rx);
        d.on_line(r#"{"id":1,"result":{}}"#);
        d.on_line(r#"{"id":2,"result":{"thread":{"id":"th-2"}}}"#);
        sent(&mut rx);
        d.on_line(r#"{"method":"turn/started","params":{"threadId":"th-2","turn":{"id":"tu-9","items":[],"status":"inProgress"}}}"#);
        let h = std::thread::spawn(|| steer("t-steer2", "hi"));
        let req = wait_sent(&mut rx);
        assert_eq!(req[0]["params"]["expectedTurnId"], "tu-9");
        let id = req[0]["id"].as_str().unwrap().to_string();
        d.on_line(&format!(r#"{{"id":"{id}","result":{{"turnId":"tu-9"}}}}"#));
        assert!(h.join().unwrap().is_ok());
        d.close();
    }

    #[test]
    fn resume_continues_the_thread_and_a_failed_resume_ends_the_turn() {
        let (mut d, mut rx) = driver("t-resume", Some("th-9"));
        sent(&mut rx);
        d.on_line(r#"{"id":1,"result":{}}"#);
        let m = sent(&mut rx);
        assert_eq!(m[1]["method"], "thread/resume");
        assert_eq!(m[1]["params"]["threadId"], "th-9");
        let ev = d.on_line(r#"{"id":2,"error":{"code":-32000,"message":"no rollout found"}}"#);
        assert!(d.finished);
        assert!(matches!(&ev[0], StreamEvent::Error { message } if message.contains("thread/resume") && message.contains("no rollout")));
        d.close();
    }

    /// `clock.sleep` in the shape of `generate-ts` 0.180.0 (not seen live)
    #[test]
    fn a_wait_codex_chose_is_a_row_while_it_lasts() {
        let (mut d, _rx) = driver("t-sleep", None);
        d.thread_id = Some("th-1".into());
        let line = |m: &str| json!({"method": m, "params": {"threadId": "th-1", "turnId": "t", "item": {"type": "sleep", "id": "s1", "durationMs": 720000}}}).to_string();
        let ev = d.on_line(&line("item/started"));
        assert!(matches!(&ev[..], [StreamEvent::ToolStart { id, name, detail, .. }] if id == "s1" && name == "waiting" && detail == "12 min"), "{ev:?}");
        let ev = d.on_line(&line("item/completed"));
        assert!(matches!(ev.last(), Some(StreamEvent::ToolEnd { id, ok: true, .. }) if id == "s1"), "{ev:?}");
        assert_eq!([wait_time(45_000), wait_time(5_400_000), wait_time(7_200_000)], ["45 s", "1 h 30 min", "2 h"]);
    }

    /// image items: `imageView` as captured from the real app-server 0.160.0
    /// (fake-responses.py `VIEW: red.png`; started and completed carry the
    /// same item, the started one draws nothing), `imageGeneration` in the
    /// shape of `generate-ts` 0.160.0 (not seen live)
    #[test]
    fn image_items_become_a_row_with_its_picture() {
        let (mut d, _rx) = driver("t-img", None);
        d.thread_id = Some("th-1".into());
        let started = r#"{"method":"item/started","params":{"item":{"type":"imageView","id":"call_1","path":"/w/red.png"},"threadId":"th-1","turnId":"t","startedAtMs":1},"emittedAtMs":1}"#;
        assert!(d.on_line(started).is_empty());
        let done = r#"{"method":"item/completed","params":{"item":{"type":"imageView","id":"call_1","path":"/w/red.png"},"threadId":"th-1","turnId":"t","completedAtMs":1},"emittedAtMs":2}"#;
        let ev = d.on_line(done);
        assert!(matches!(&ev[0], StreamEvent::ToolStart { id, name, detail, .. } if id == "call_1" && name == "view_image" && detail == "/w/red.png"), "{ev:?}");
        assert!(matches!(&ev[1], StreamEvent::ToolEnd { id, ok: true, .. } if id == "call_1"));
        assert!(matches!(&ev[2], StreamEvent::RawImage { tool_id: Some(t), source: ImageSource::File { path }, alt } if t == "call_1" && path == "/w/red.png" && alt == "red.png"));
        let gen = r#"{"method":"item/completed","params":{"threadId":"th-1","turnId":"t","item":{"type":"imageGeneration","id":"ig_1","status":"completed","revisedPrompt":"a red square","result":"iVBORw0KGgo=","failure":null,"savedPath":"/h/.codex/generated_images/ig_1.png"}}}"#;
        let ev = d.on_line(gen);
        assert!(matches!(&ev[0], StreamEvent::ToolStart { name, detail, .. } if name == "image_generation" && detail == "a red square"));
        assert!(matches!(&ev[2], StreamEvent::RawImage { source: ImageSource::Base64 { data }, alt, .. } if data == "iVBORw0KGgo=" && alt == "a red square"));
        assert!(matches!(&ev[3], StreamEvent::RawImage { source: ImageSource::File { path }, .. } if path.ends_with("ig_1.png")));
        let failed = r#"{"method":"item/completed","params":{"threadId":"th-1","turnId":"t","item":{"type":"imageGeneration","id":"ig_2","status":"failed","revisedPrompt":null,"result":"","failure":{"type":"usageLimitExceeded","limitId":"x","resetsAt":null}}}}"#;
        let ev = d.on_line(failed);
        assert_eq!(ev.len(), 2);
        assert!(matches!(&ev[1], StreamEvent::ToolEnd { ok: false, .. }));
        d.close();
    }

    /// an MCP tool's screenshot: the lines the real app-server 0.155.1 sent for
    /// a stdio server's `take_screenshot` (`scripts/fake-mcp-image.py`, the
    /// model's call from fake-responses.py `CALL: mcp__shots/take_screenshot {}`),
    /// trimmed of ids and times. The result's content blocks are MCP's own
    /// (`{type:"image", data, mimeType}`); started carries `result: null`.
    #[test]
    fn an_mcp_tool_result_picture_hangs_on_its_row() {
        let (mut d, _rx) = driver("t-mcp-img", None);
        d.thread_id = Some("th-1".into());
        let started = r#"{"method":"item/started","params":{"item":{"type":"mcpToolCall","id":"call_1","server":"shots","tool":"take_screenshot","status":"inProgress","arguments":{},"appContext":null,"pluginId":null,"readOnlyHint":true,"result":null,"error":null,"durationMs":null},"threadId":"th-1","turnId":"t","startedAtMs":1},"emittedAtMs":1}"#;
        let ev = d.on_line(started);
        assert!(matches!(ev.as_slice(), [StreamEvent::ToolStart { id, name, detail, .. }] if id == "call_1" && name == "mcp_tool_call" && detail == "take_screenshot"), "{ev:?}");
        let done = r#"{"method":"item/completed","params":{"item":{"type":"mcpToolCall","id":"call_1","server":"shots","tool":"take_screenshot","status":"completed","arguments":{},"appContext":null,"pluginId":null,"readOnlyHint":true,"result":{"content":[{"type":"text","text":"Took a screenshot of the viewport."},{"type":"image","data":"iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAGklEQVR4nGO4o6FBFcQwatCoQaMGjRpEGQIA3r3CEG0ftIUAAAAASUVORK5CYII=","mimeType":"image/png"}],"structuredContent":null,"_meta":null},"error":null,"durationMs":2},"threadId":"th-1","turnId":"t","completedAtMs":3},"emittedAtMs":3}"#;
        let ev = d.on_line(done);
        assert!(matches!(&ev[0], StreamEvent::ToolStart { id, .. } if id == "call_1"), "{ev:?}");
        // the call's text answer is the row's output (show_visual names its visual there)
        assert!(matches!(&ev[1], StreamEvent::ToolEnd { id, ok: true, output: Some(o), .. } if id == "call_1" && o == "Took a screenshot of the viewport."), "{ev:?}");
        assert_eq!(ev.len(), 3, "one picture: {ev:?}");
        let StreamEvent::RawImage { tool_id, source: ImageSource::Base64 { data }, alt } = &ev[2] else { panic!("{ev:?}") };
        assert_eq!(tool_id.as_deref(), Some("call_1"), "the row the picture belongs to");
        assert_eq!(alt, "take_screenshot");
        assert!(crate::agent_images::load(&ImageSource::Base64 { data: data.clone() }).is_ok(), "decodes to a real PNG");
        // a call the server failed gives no picture, only its row
        let failed = r#"{"method":"item/completed","params":{"threadId":"th-1","turnId":"t","item":{"type":"mcpToolCall","id":"call_2","server":"shots","tool":"take_screenshot","status":"failed","arguments":{},"result":null,"error":{"message":"no page"},"durationMs":1}}}"#;
        let ev = d.on_line(failed);
        assert!(!ev.iter().any(|e| matches!(e, StreamEvent::RawImage { .. })), "{ev:?}");
        d.close();
    }

    /// a command's row from start to end (ThreadItem of `generate-ts`, 0.160.0):
    /// one id, output as it is printed, the outcome with exit code and duration
    #[test]
    fn a_command_streams_its_output_and_ends_with_its_exit_code() {
        let (mut d, _rx) = driver("t-cmd-out", None);
        d.thread_id = Some("th-1".into());
        let ev = d.on_line(r#"{"method":"item/started","params":{"threadId":"th-1","turnId":"t","startedAtMs":1,"item":{"type":"commandExecution","id":"call_1","command":"/bin/zsh -lc 'npm test'","cwd":"/w","processId":null,"status":"inProgress","commandActions":[],"aggregatedOutput":null,"exitCode":null,"durationMs":null}}}"#);
        assert!(matches!(ev.as_slice(), [StreamEvent::ToolStart { id, name, .. }] if id == "call_1" && name == "command"));
        let ev = d.on_line(r#"{"method":"item/commandExecution/outputDelta","params":{"threadId":"th-1","turnId":"t","itemId":"call_1","delta":"PASS a\n"}}"#);
        assert!(matches!(ev.as_slice(), [StreamEvent::ToolOutput { id, delta }] if id == "call_1" && delta == "PASS a\n"));
        // an empty delta draws nothing
        assert!(d
            .on_line(r#"{"method":"item/commandExecution/outputDelta","params":{"threadId":"th-1","turnId":"t","itemId":"call_1","delta":""}}"#)
            .is_empty());
        let ev = d.on_line(r#"{"method":"item/completed","params":{"threadId":"th-1","turnId":"t","item":{"type":"commandExecution","id":"call_1","command":"/bin/zsh -lc 'npm test'","cwd":"/w","processId":null,"status":"failed","commandActions":[],"aggregatedOutput":"PASS a\nFAIL b\n","exitCode":1,"durationMs":840}}}"#);
        assert!(matches!(&ev[0], StreamEvent::ToolStart { id, .. } if id == "call_1"));
        assert!(matches!(&ev[1], StreamEvent::ToolEnd { id, ok: false, output: Some(o), exit_code: Some(1), duration_ms: Some(840) }
            if id == "call_1" && o == "PASS a\nFAIL b\n"));
        // an edit shows from its start, and its patch grows as codex writes it
        let ev = d.on_line(r#"{"method":"item/started","params":{"threadId":"th-1","turnId":"t","startedAtMs":1,"item":{"type":"fileChange","id":"f1","status":"inProgress","changes":[{"path":"a.ts","kind":{"type":"add"},"diff":"+one"}]}}}"#);
        assert!(matches!(&ev[0], StreamEvent::ToolStart { id, body, .. } if id == "f1" && body.as_deref() == Some("+one")));
        let ev = d.on_line(r#"{"method":"item/fileChange/patchUpdated","params":{"threadId":"th-1","turnId":"t","itemId":"f1","changes":[{"path":"a.ts","kind":{"type":"add"},"diff":"+one\n+two"}]}}"#);
        assert!(matches!(ev.as_slice(), [StreamEvent::ToolStart { id, name, body, .. }] if id == "f1" && name == "file_change" && body.as_deref() == Some("+one\n+two")));
        // a successful command with no exit code reported is still ok
        let ev = d.on_line(r#"{"method":"item/completed","params":{"threadId":"th-1","turnId":"t","item":{"type":"commandExecution","id":"c2","command":"ls","status":"completed","aggregatedOutput":"","exitCode":null,"durationMs":null}}}"#);
        assert!(matches!(&ev[1], StreamEvent::ToolEnd { ok: true, output: None, .. }));
    }

    #[test]
    fn items_become_exec_rows_and_the_turn_ends() {
        let (mut d, _rx) = driver("t-items", None);
        d.thread_id = Some("th-1".into());
        let ev = d.on_line(r#"{"method":"item/agentMessage/delta","params":{"threadId":"th-1","turnId":"t","itemId":"i","delta":"Hel"}}"#);
        assert!(matches!(&ev[0], StreamEvent::TextDelta { text } if text == "Hel"));
        // another thread (a sub-agent) is ignored
        assert!(d
            .on_line(r#"{"method":"item/agentMessage/delta","params":{"threadId":"other","turnId":"t","itemId":"i","delta":"x"}}"#)
            .is_empty());
        let ev = d.on_line(r#"{"method":"item/completed","params":{"threadId":"th-1","turnId":"t","item":{"type":"commandExecution","id":"c","command":"rm -rf dist","status":"declined"}}}"#);
        assert!(matches!(&ev[0], StreamEvent::ToolStart { id, name, detail, .. } if id == "c" && name == "command" && detail == "rm -rf dist (declined)"));
        assert!(matches!(&ev[1], StreamEvent::ToolEnd { id, ok: false, .. } if id == "c"));
        let ev = d.on_line(r#"{"method":"item/completed","params":{"threadId":"th-1","turnId":"t","item":{"type":"fileChange","id":"f","status":"completed","changes":[{"path":"a.ts","kind":{"type":"update","move_path":null},"diff":"@@ -1 +1 @@\n-x\n+y"}]}}}"#);
        assert!(matches!(&ev[0], StreamEvent::ToolStart { name, detail, body, .. } if name == "file_change" && detail == "update: a.ts" && body.as_deref() == Some("@@ -1 +1 @@\n-x\n+y")));
        assert!(matches!(&ev[1], StreamEvent::ToolEnd { ok: true, .. }));
        let ev = d.on_line(r#"{"method":"turn/plan/updated","params":{"threadId":"th-1","turnId":"t","explanation":null,"plan":[{"step":"Read","status":"completed"},{"step":"Fix","status":"inProgress"}]}}"#);
        assert!(matches!(&ev[0], StreamEvent::Plan { items } if items[1].status == "in_progress"));
        // one usage per request, even when the update repeats
        let upd = r#"{"method":"thread/tokenUsage/updated","params":{"threadId":"th-1","turnId":"t","tokenUsage":{"total":{"totalTokens":900,"inputTokens":800,"cachedInputTokens":600,"cacheWriteInputTokens":0,"outputTokens":100,"reasoningOutputTokens":20},"last":{"totalTokens":900,"inputTokens":800,"cachedInputTokens":600,"cacheWriteInputTokens":0,"outputTokens":100,"reasoningOutputTokens":20},"modelContextWindow":272000}}}"#;
        let ev = d.on_line(upd);
        assert!(matches!(&ev[0], StreamEvent::Usage { input: 800, output: 100, cached: 600, turn: false, .. }));
        assert!(matches!(&ev[1], StreamEvent::Context { used: 900, window: 272000 }));
        assert_eq!(d.on_line(upd).len(), 1); // only the context again
        let ev = d.on_line(r#"{"method":"error","params":{"threadId":"th-1","turnId":"t","willRetry":false,"error":{"message":"You've hit your usage limit."}}}"#);
        assert!(matches!(&ev[0], StreamEvent::UsageLimit { .. }));
        // a gateway's own words: the kind says it is a limit
        for (kind, want) in [("gatewaySpendLimitExceeded", true), ("modelNotFound", false)] {
            let line = json!({"method": "error", "params": {"threadId": "th-1", "turnId": "t", "willRetry": false,
                "error": {"message": "Ask your admin.", "codexErrorInfo": kind}}});
            assert_eq!(matches!(&d.on_line(&line.to_string())[0], StreamEvent::UsageLimit { .. }), want, "{kind}");
        }
        d.on_line(r#"{"method":"error","params":{"threadId":"th-1","turnId":"t","willRetry":false,"error":{"message":"You've hit your usage limit."}}}"#);
        // the failed turn repeats it: reported once
        let ev = d.on_line(r#"{"method":"turn/completed","params":{"threadId":"th-1","turn":{"id":"t","items":[],"status":"failed","error":{"message":"You've hit your usage limit."}}}}"#);
        assert!(d.finished);
        assert!(ev.is_empty());
        d.close();
    }

    #[test]
    fn each_mode_maps_to_exec_s_sandbox_and_approval() {
        let m = |perm| {
            let p = policy(perm);
            (p.sandbox, p.approval, p.reviewer, p.supervised)
        };
        assert_eq!(m("workspace-write"), ("workspace-write", "never", "user", false));
        assert_eq!(m("full-auto"), ("workspace-write", "on-request", "auto_review", false));
        assert_eq!(m("read-only"), ("read-only", "never", "user", false));
        assert_eq!(m("plan"), ("read-only", "never", "user", false));
        assert_eq!(m("danger-full-access"), ("danger-full-access", "never", "user", false));
        assert_eq!(m("supervised"), ("workspace-write", "untrusted", "user", true));
        // an unknown value is what exec makes of it: workspace-write
        assert_eq!(m("something-old"), m("workspace-write"));
    }

    #[test]
    fn the_thread_and_turn_carry_the_mode() {
        for (perm, sandbox, approval, reviewer) in [
            ("full-auto", "workspace-write", "on-request", "auto_review"),
            ("plan", "read-only", "never", "user"),
            ("danger-full-access", "danger-full-access", "never", "user"),
        ] {
            let (mut d, mut rx) = driver_in(&format!("t-mode-{perm}"), None, perm);
            sent(&mut rx);
            d.on_line(r#"{"id":1,"result":{}}"#);
            let m = sent(&mut rx);
            assert_eq!(m[1]["method"], "thread/start");
            assert_eq!(m[1]["params"]["sandbox"], sandbox, "{perm}");
            assert_eq!(m[1]["params"]["approvalPolicy"], approval, "{perm}");
            assert_eq!(m[1]["params"]["approvalsReviewer"], reviewer, "{perm}");
            d.on_line(r#"{"id":2,"result":{"thread":{"id":"th-1"}}}"#);
            let t = sent(&mut rx);
            assert_eq!(t[0]["params"]["approvalPolicy"], approval, "{perm}");
            d.close();
        }
    }

    #[test]
    fn an_unattended_turn_declines_what_it_cannot_ask() {
        let (mut d, mut rx) = driver_in("t-unattended", None, "workspace-write");
        sent(&mut rx);
        d.thread_id = Some("th-1".into());
        let ev = d.on_line(r#"{"id":5,"method":"item/commandExecution/requestApproval","params":{"kind":"command","threadId":"th-1","turnId":"t","itemId":"c","startedAtMs":1,"environmentId":null,"command":"/bin/zsh -lc 'npm publish'","commandActions":[{"type":"unknown","command":"npm publish"}]}}"#);
        assert!(matches!(&ev[0], StreamEvent::Info { message, .. } if message.contains("npm publish") && message.contains("declined")));
        // with the code the chat words in its language (lib/notice.ts)
        let StreamEvent::Info { detail: Some(detail), .. } = &ev[0] else { panic!("{ev:?}") };
        let detail: Value = serde_json::from_str(detail).unwrap();
        assert_eq!((detail["code"].as_str(), detail["agent"].as_str(), detail["why"].as_str()), (Some("approval_declined"), Some("Codex"), Some("mode")));
        assert!(detail["what"].as_str().is_some_and(|w| w.contains("npm publish")), "{detail}");
        let m = sent(&mut rx);
        assert_eq!((m[0]["id"].as_i64(), m[0]["result"]["decision"].as_str()), (Some(5), Some("decline")));
        // nothing waits for an answer, and no card was raised
        assert!(answer(&d.key, "5", "accept").is_err());
        // the v1 shapes are refused in their own words
        d.on_line(r#"{"id":6,"method":"applyPatchApproval","params":{"conversationId":"th-1","callId":"y","fileChanges":{"b.ts":{"type":"update","unified_diff":"-a\n+b","move_path":null}},"reason":null,"grantRoot":null}}"#);
        assert!(sent(&mut rx)[0]["result"]["decision"]["denied"]["rejection"].is_string());
        d.close();
    }

    #[test]
    fn reasoning_streams_and_is_not_repeated_when_whole() {
        let (mut d, _rx) = driver_in("t-reason", None, "workspace-write");
        d.thread_id = Some("th-1".into());
        let note = |m: &str, extra: &str| format!(r#"{{"method":"{m}","params":{{"threadId":"th-1","turnId":"t","itemId":"rs_1",{extra}}}}}"#);
        assert!(d.on_line(&note("item/reasoning/summaryPartAdded", r#""summaryIndex":0"#)).is_empty());
        let ev = d.on_line(&note("item/reasoning/summaryTextDelta", r#""delta":"Weighing ","summaryIndex":0"#));
        assert!(matches!(&ev[0], StreamEvent::ReasoningDelta { text } if text == "Weighing "));
        // the next part of the summary is a new paragraph
        let ev = d.on_line(&note("item/reasoning/summaryPartAdded", r#""summaryIndex":1"#));
        assert!(matches!(&ev[0], StreamEvent::ReasoningDelta { text } if text == "\n\n"));
        // whole → nothing more for that item…
        let done = |id: &str| format!(r#"{{"method":"item/completed","params":{{"threadId":"th-1","turnId":"t","item":{{"type":"reasoning","id":"{id}","summary":["Weighing options"],"content":[]}}}}}}"#);
        assert!(d.on_line(&done("rs_1")).is_empty());
        // …but a reasoning item that never streamed still shows
        let ev = d.on_line(&done("rs_2"));
        assert!(matches!(&ev[0], StreamEvent::Reasoning { text } if text == "Weighing options"));
        // codex's notices are shown like exec's non-fatal items
        let ev = d.on_line(r#"{"method":"warning","params":{"threadId":"th-1","message":"heads up"}}"#);
        assert!(matches!(&ev[0], StreamEvent::Info { message, .. } if message == "heads up"));
        d.close();
    }

    #[test]
    fn a_refused_handshake_is_held_back_for_exec_unless_supervised() {
        let refused = r#"{"id":1,"error":{"code":-32601,"message":"Method not found"}}"#;
        let (mut d, _rx) = driver_in("t-refused", None, "workspace-write");
        assert!(d.on_line(refused).is_empty(), "nothing is shown: the runner starts the turn with exec");
        assert!(d.finished && d.handshake_error.as_deref().is_some_and(|e| e.contains("initialize") && e.contains("Method not found")));
        d.close();
        // Supervised has no exec to fall back on: it says why
        let (mut s, _rx2) = driver_in("t-refused-sup", None, "supervised");
        let ev = s.on_line(refused);
        assert!(matches!(&ev[0], StreamEvent::Error { message } if message.contains("initialize")));
        assert!(s.handshake_error.is_none());
        s.close();
    }

    #[test]
    fn live_search_rows_say_what_was_searched_opened_or_looked_for() {
        let (mut d, _rx) = driver_in("t-web", None, "workspace-write");
        d.thread_id = Some("th-1".into());
        let row = |item: &str| {
            format!(r#"{{"method":"item/completed","params":{{"threadId":"th-1","turnId":"t","item":{item}}}}}"#)
        };
        let tool = |ev: Vec<StreamEvent>| match ev.into_iter().next() {
            Some(StreamEvent::Tool { name, detail, .. }) => (name, detail),
            other => panic!("not a step: {other:?}"),
        };
        let search = row(r#"{"type":"webSearch","id":"w1","query":"weather tomorrow","action":{"type":"search","query":"weather tomorrow","queries":null},"results":null}"#);
        assert_eq!(tool(d.on_line(&search)), ("web_search".into(), "weather tomorrow".into()));
        // live search opens pages — exec left these with an empty query
        let open = row(r#"{"type":"webSearch","id":"w2","query":"","action":{"type":"openPage","url":"https://www.example.com/x"},"results":null}"#);
        assert_eq!(tool(d.on_line(&open)), ("web_open".into(), "https://www.example.com/x".into()));
        let find = row(r#"{"type":"webSearch","id":"w3","query":"","action":{"type":"findInPage","url":"https://www.example.com/x","pattern":"Tuesday"},"results":null}"#);
        assert_eq!(tool(d.on_line(&find)), ("web_find".into(), "\"Tuesday\" in https://www.example.com/x".into()));
        // several queries, no top-level one
        let many = row(r#"{"type":"webSearch","id":"w4","query":"","action":{"type":"search","query":null,"queries":["a","b"]},"results":null}"#);
        assert_eq!(tool(d.on_line(&many)), ("web_search".into(), "a · b".into()));
        // no action at all: the plain query
        let bare = row(r#"{"type":"webSearch","id":"w5","query":"only text","action":null,"results":null}"#);
        assert_eq!(tool(d.on_line(&bare)), ("web_search".into(), "only text".into()));
        d.close();
    }

    #[test]
    fn a_window_that_restarts_can_ask_for_the_cards_still_waiting() {
        let (mut d, mut rx) = driver("t-cards", None);
        sent(&mut rx);
        d.thread_id = Some("th-1".into());
        assert!(pending_cards(&d.key).is_empty());
        // ids count up: "10" arrives first here on purpose, "9" must still sort before it
        let ten = d.on_line(r#"{"id":10,"method":"item/commandExecution/requestApproval","params":{"kind":"command","threadId":"th-1","turnId":"t","itemId":"c1","startedAtMs":1,"environmentId":null,"command":"ls"}}"#);
        d.on_line(r#"{"id":9,"method":"item/commandExecution/requestApproval","params":{"kind":"command","threadId":"th-1","turnId":"t","itemId":"c0","startedAtMs":1,"environmentId":null,"command":"pwd","reason":"look around"}}"#);
        let cards = pending_cards(&d.key);
        let ids: Vec<&str> = cards.iter().filter_map(|c| if let StreamEvent::Approval { id, .. } = c { Some(id.as_str()) } else { None }).collect();
        assert_eq!(ids, ["9", "10"]);
        // the card is what the turn showed: same fields, same title
        match (&ten[0], &cards[1]) {
            (StreamEvent::Approval { id: a, title: ta, kind: ka, .. }, StreamEvent::Approval { id: b, title: tb, kind: kb, .. }) => {
                assert_eq!((a, ta, ka), (b, tb, kb));
            }
            other => panic!("not cards: {other:?}"),
        }
        assert!(matches!(&cards[0], StreamEvent::Approval { reason, .. } if reason.as_deref() == Some("look around")));
        // answered here, or by codex itself: the card leaves
        answer(&d.key, "9", "accept").unwrap();
        assert_eq!(pending_cards(&d.key).len(), 1);
        d.on_line(r#"{"method":"serverRequest/resolved","params":{"threadId":"th-1","requestId":10}}"#);
        assert!(pending_cards(&d.key).is_empty());
        // another session's turn has none of these, and a finished one leaves nothing behind
        d.on_line(r#"{"id":11,"method":"item/commandExecution/requestApproval","params":{"kind":"command","threadId":"th-1","turnId":"t","itemId":"c2","startedAtMs":1,"environmentId":null,"command":"ls"}}"#);
        assert!(pending_cards("t-other").is_empty());
        d.close();
        assert!(pending_cards(&d.key).is_empty());
    }

    #[test]
    fn approvals_wait_for_the_person_and_go_back_as_responses() {
        let (mut d, mut rx) = driver("t-approvals", None);
        sent(&mut rx);
        d.thread_id = Some("th-1".into());
        d.on_line(r#"{"method":"item/started","params":{"threadId":"th-1","turnId":"t","startedAtMs":1,"item":{"type":"fileChange","id":"f1","status":"inProgress","changes":[{"path":"src/a.ts","kind":{"type":"add"},"diff":"+hi"}]}}}"#);
        let ev = d.on_line(r#"{"id":7,"method":"item/fileChange/requestApproval","params":{"threadId":"th-1","turnId":"t","itemId":"f1","startedAtMs":1,"reason":null}}"#);
        assert!(matches!(&ev[0], StreamEvent::Approval { id, kind, title, body, .. } if id == "7" && kind == "file" && title == "src/a.ts" && body.as_deref() == Some("+hi")));
        let ev = d.on_line(r#"{"id":"abc","method":"item/commandExecution/requestApproval","params":{"kind":"command","threadId":"th-1","turnId":"t","itemId":"c1","startedAtMs":1,"environmentId":null,"command":"/bin/zsh -lc 'npm install'","commandActions":[{"type":"unknown","command":"npm install"}],"cwd":"/w","reason":"needs network"}}"#);
        assert!(matches!(&ev[0], StreamEvent::Approval { id, kind, title, body, reason, .. }
            if id == "abc" && kind == "command" && title == "npm install"
                && body.as_deref() == Some("/bin/zsh -lc 'npm install'") && reason.as_deref() == Some("needs network")));
        // the answers
        answer(&d.key, "7", "accept").unwrap();
        answer(&d.key, "abc", "decline").unwrap();
        assert!(answer(&d.key, "7", "accept").is_err()); // once
        let m = sent(&mut rx);
        assert_eq!(m[0]["id"], 7);
        assert_eq!(m[0]["result"]["decision"], "accept");
        assert_eq!(m[1]["id"], "abc");
        assert_eq!(m[1]["result"]["decision"], "decline");
        // v1 requests answer with ReviewDecision
        d.on_line(r#"{"id":8,"method":"execCommandApproval","params":{"conversationId":"th-1","callId":"x","approvalId":null,"command":["git","push"],"cwd":"/w","reason":null,"parsedCmd":[]}}"#);
        answer(&d.key, "8", "acceptForSession").unwrap();
        d.on_line(r#"{"id":9,"method":"applyPatchApproval","params":{"conversationId":"th-1","callId":"y","fileChanges":{"b.ts":{"type":"update","unified_diff":"-a\n+b","move_path":null}},"reason":null,"grantRoot":null}}"#);
        answer(&d.key, "9", "decline").unwrap();
        let m = sent(&mut rx);
        assert_eq!(m[0]["result"]["decision"], "approved_for_session");
        assert_eq!(m[1]["result"]["decision"]["denied"]["rejection"], "The user declined this.");
        // a question with nothing readable in it gets no answers right away
        let ev = d.on_line(r#"{"id":10,"method":"item/tool/requestUserInput","params":{}}"#);
        assert!(matches!(&ev[0], StreamEvent::Info { .. }));
        assert_eq!(sent(&mut rx)[0], json!({"jsonrpc": "2.0", "id": 10, "result": {"answers": {}}}));
        // something the chat can't answer at all is declined right away
        let ev = d.on_line(r#"{"id":12,"method":"item/tool/call","params":{}}"#);
        assert!(matches!(&ev[0], StreamEvent::Info { .. }));
        assert_eq!(sent(&mut rx)[0]["error"]["code"], -32601);
        // resolved by codex itself: the card goes
        d.on_line(r#"{"id":11,"method":"item/commandExecution/requestApproval","params":{"kind":"command","threadId":"th-1","turnId":"t","itemId":"c2","startedAtMs":1,"environmentId":null,"command":"ls"}}"#);
        let ev = d.on_line(r#"{"method":"serverRequest/resolved","params":{"threadId":"th-1","requestId":11}}"#);
        assert!(matches!(&ev[0], StreamEvent::ApprovalDone { id } if id == "11"));
        d.close();
        // the turn is over: nothing left to answer
        assert!(answer(&d.key, "abc", "accept").is_err());
    }

    /// A file-change approval is only asked with the changes it would make on
    /// the card: a sub-agent's edit (another thread, whose item ids can repeat
    /// the turn's own) shows its own paths and diff, and one whose changes
    /// were never seen is declined, never a blank "(files)" card.
    #[test]
    fn a_file_change_card_always_shows_its_changes() {
        let (mut d, mut rx) = driver("t-file-unknown", None);
        sent(&mut rx);
        d.thread_id = Some("th-1".into());
        // an unknown thread's edit, then its approval request
        d.on_line(r#"{"method":"item/started","params":{"threadId":"th-sub","turnId":"t","item":{"type":"fileChange","id":"f9","status":"inProgress","changes":[{"path":"../outside.txt","kind":{"type":"add"},"diff":"+x"}]}}}"#);
        let ev = d.on_line(r#"{"id":12,"method":"item/fileChange/requestApproval","params":{"threadId":"th-sub","turnId":"t","itemId":"f9","startedAtMs":1,"reason":null}}"#);
        assert!(matches!(&ev[0], StreamEvent::Approval { kind, title, body, .. }
            if kind == "file" && title == "../outside.txt" && body.as_deref() == Some("+x")), "{ev:?}");
        // the same item id on the turn's own thread is another item
        d.on_line(r#"{"method":"item/started","params":{"threadId":"th-1","turnId":"t","item":{"type":"fileChange","id":"f9","status":"inProgress","changes":[{"path":"src/own.ts","kind":{"type":"add"},"diff":"+own"}]}}}"#);
        let ev = d.on_line(r#"{"id":13,"method":"item/fileChange/requestApproval","params":{"threadId":"th-1","turnId":"t","itemId":"f9","startedAtMs":1,"reason":null}}"#);
        assert!(matches!(&ev[0], StreamEvent::Approval { title, body, .. }
            if title == "src/own.ts" && body.as_deref() == Some("+own")), "{ev:?}");
        // a patch update on the other thread replaces what its card shows
        d.on_line(r#"{"method":"item/fileChange/patchUpdated","params":{"threadId":"th-sub","turnId":"t","itemId":"f10","changes":[{"path":"b.txt","kind":{"type":"add"},"diff":"+b"}]}}"#);
        let ev = d.on_line(r#"{"id":14,"method":"item/fileChange/requestApproval","params":{"threadId":"th-sub","turnId":"t","itemId":"f10","startedAtMs":1,"reason":null}}"#);
        assert!(matches!(&ev[0], StreamEvent::Approval { title, body, .. }
            if title == "b.txt" && body.as_deref() == Some("+b")), "{ev:?}");
        assert_eq!(pending_cards(&d.key).len(), 3);
        sent(&mut rx);
        // nothing seen for this item (or nothing in it): declined at once, said in a row
        for (id, line) in [
            (15, r#"{"id":15,"method":"item/fileChange/requestApproval","params":{"threadId":"th-sub","turnId":"t","itemId":"never","startedAtMs":1,"reason":null,"grantRoot":"/"}}"#),
            (16, r#"{"id":16,"method":"item/fileChange/requestApproval","params":{"threadId":"th-1","turnId":"t","itemId":"f1","startedAtMs":1,"reason":null}}"#),
        ] {
            let ev = d.on_line(line);
            assert!(matches!(ev.as_slice(), [StreamEvent::Info { message, .. }] if message.contains("declined")), "{ev:?}");
            assert_eq!(sent(&mut rx), vec![json!({"jsonrpc": "2.0", "id": id, "result": {"decision": "decline"}})]);
        }
        d.on_line(r#"{"method":"item/started","params":{"threadId":"th-1","turnId":"t","item":{"type":"fileChange","id":"f2","status":"inProgress","changes":[]}}}"#);
        let ev = d.on_line(r#"{"id":17,"method":"item/fileChange/requestApproval","params":{"threadId":"th-1","turnId":"t","itemId":"f2","startedAtMs":1,"reason":null}}"#);
        assert!(matches!(ev.as_slice(), [StreamEvent::Info { .. }]), "{ev:?}");
        assert_eq!(sent(&mut rx)[0]["result"]["decision"], "decline");
        // v1: a patch request with no files in it
        let ev = d.on_line(r#"{"id":18,"method":"applyPatchApproval","params":{"conversationId":"th-1","callId":"z","fileChanges":{},"reason":null,"grantRoot":"/"}}"#);
        assert!(matches!(ev.as_slice(), [StreamEvent::Info { .. }]), "{ev:?}");
        assert!(sent(&mut rx)[0]["result"]["decision"]["denied"]["rejection"].is_string());
        // an edit that ended is forgotten: a late request for it isn't asked
        d.on_line(r#"{"method":"item/completed","params":{"threadId":"th-sub","turnId":"t","item":{"type":"fileChange","id":"f9","status":"completed","changes":[]}}}"#);
        assert!(!d.files.contains_key(&("th-sub".to_string(), "f9".to_string())));
        assert!(d.files.contains_key(&("th-1".to_string(), "f9".to_string())));
        assert_eq!(pending_cards(&d.key).len(), 3);
        d.close();
    }

    /// `item/tool/requestUserInput` as codex-cli 0.160.0 sends it (captured
    /// with the `default_mode_request_user_input` feature and fake-responses.py
    /// `ASK:`), plus a secret question without options
    const ASK: &str = r#"{"method":"item/tool/requestUserInput","id":0,"params":{"threadId":"th-1","turnId":"t","itemId":"call_1","questions":[{"id":"color","header":"Color","question":"Which color?","isOther":true,"isSecret":false,"options":[{"label":"Red (Recommended)","description":"warm"},{"label":"Blue","description":"cool"}]},{"id":"token","header":"Token","question":"Paste the token","isOther":false,"isSecret":true,"options":null},{"id":"size","header":"","question":"Which size?","isOther":false,"isSecret":false,"options":[{"label":"S","description":""},{"label":"L","description":""}]},{"id":"color","header":"","question":"Again?","isOther":true,"isSecret":false,"options":null}],"isBlocking":false,"autoResolutionMs":null}}"#;

    #[test]
    fn a_question_becomes_a_question_card() {
        let (mut d, mut rx) = driver_in("t-ask-card", None, "workspace-write");
        sent(&mut rx);
        let ev = d.on_line(ASK);
        let StreamEvent::Approval { id, kind, title, body, .. } = &ev[0] else { panic!("{ev:?}") };
        assert_eq!((id.as_str(), kind.as_str(), title.as_str()), ("0", "question", "Which color?"));
        let qs: Vec<AgentQuestion> = serde_json::from_str(body.as_deref().unwrap()).unwrap();
        // the repeated id is dropped: one answer per id
        assert_eq!(qs.len(), 3);
        assert_eq!(qs[0].id.as_deref(), Some("color"));
        assert!(qs[0].allow_other && !qs[0].secret && !qs[0].multi_select);
        assert_eq!(qs[0].options[0].label, "Red (Recommended)");
        // no options: words only, whatever isOther says; a secret stays one
        assert!(qs[1].allow_other && qs[1].secret && qs[1].options.is_empty());
        // options and no isOther: only the options
        assert!(!qs[2].allow_other);
        // nothing is sent until the person answers, and a restarted window sees it
        assert!(sent(&mut rx).is_empty());
        assert_eq!(pending_cards(&d.key).len(), 1);
        // Claude's card body (no id, always "Other") still reads the same
        let claude: AgentQuestion = serde_json::from_str(r#"{"question":"Q","header":"","multi_select":true,"options":[]}"#).unwrap();
        assert!(claude.id.is_none() && claude.allow_other && !claude.secret);
        assert!(!serde_json::to_string(&claude).unwrap().contains("\"id\""));
        d.close();
    }

    #[test]
    fn answers_go_back_by_question_id() {
        let (mut d, mut rx) = driver_in("t-ask-answer", None, "workspace-write");
        sent(&mut rx);
        d.on_line(ASK);
        // an approval-only id, an unknown card: refused
        assert!(answer_question(&d.key, "9", &serde_json::Map::new()).is_err());
        let given = json!({
            "color": "Blue",
            "token": "  s3cret  ",
            // keyed by the text works too; empty answers are left out
            "Which size?": "",
            "unknown": "x",
        });
        answer_question(&d.key, "0", given.as_object().unwrap()).unwrap();
        let m = sent(&mut rx);
        assert_eq!(
            m[0],
            json!({"jsonrpc": "2.0", "id": 0, "result": {"answers": {"color": {"answers": ["Blue"]}, "token": {"answers": ["s3cret"]}}}})
        );
        // once
        assert!(answer_question(&d.key, "0", given.as_object().unwrap()).is_err());
        assert!(pending_cards(&d.key).is_empty());
        // several picks = several strings
        d.on_line(&ASK.replace(r#""id":0"#, r#""id":1"#));
        let given = json!({"color": ["Red (Recommended)", "my own words"], "Which size?": "L"});
        answer_question(&d.key, "1", given.as_object().unwrap()).unwrap();
        assert_eq!(
            sent(&mut rx)[0]["result"]["answers"],
            json!({"color": {"answers": ["Red (Recommended)", "my own words"]}, "size": {"answers": ["L"]}})
        );
        // an approval card is not a question
        d.on_line(r#"{"id":5,"method":"item/commandExecution/requestApproval","params":{"kind":"command","threadId":"th-1","turnId":"t","itemId":"c1","startedAtMs":1,"environmentId":null,"command":"ls"}}"#);
        assert!(answer_question(&d.key, "5", &serde_json::Map::new()).is_err());
        d.close();
        assert!(answer_question(&d.key, "5", &serde_json::Map::new()).is_err());
    }

    #[test]
    fn a_skipped_question_gets_no_answers() {
        let (mut d, mut rx) = driver("t-ask-skip", None);
        sent(&mut rx);
        d.on_line(ASK);
        // Skip / Esc = answer_approval(decline): the documented empty response
        answer(&d.key, "0", "decline").unwrap();
        assert_eq!(sent(&mut rx)[0], json!({"jsonrpc": "2.0", "id": 0, "result": {"answers": {}}}));
        assert!(answer(&d.key, "0", "decline").is_err());
        // resolved by codex itself (the turn moved on): the card goes
        d.on_line(&ASK.replace(r#""id":0"#, r#""id":"q2""#));
        let ev = d.on_line(r#"{"method":"serverRequest/resolved","params":{"threadId":"th-1","requestId":"q2"}}"#);
        assert!(matches!(&ev[0], StreamEvent::ApprovalDone { id } if id == "q2"));
        d.close();
    }

    #[test]
    fn an_unattended_turn_never_waits_on_a_question() {
        let (mut d, mut rx) = driver("t-ask-unattended", None);
        d.spec.unattended = true;
        sent(&mut rx);
        let ev = d.on_line(ASK);
        assert_eq!(ev.len(), 1);
        assert!(matches!(&ev[0], StreamEvent::Info { message, .. } if message.contains("nobody is watching")));
        assert_eq!(sent(&mut rx)[0], json!({"jsonrpc": "2.0", "id": 0, "result": {"answers": {}}}));
        assert!(pending_cards(&d.key).is_empty());
        d.close();
    }

    // ---- what the server reports besides tool calls (items / notifications
    // below are trimmed copies of captures on codex-cli 0.155.1 against the
    // fake Responses API, or written from the protocol types where noted) ----

    /// A driver already on thread `th-1`.
    fn on_thread(key: &str) -> (Driver, UnboundedReceiver<Outgoing>) {
        let (mut d, rx) = driver_in(key, None, "workspace-write");
        d.thread_id = Some("th-1".into());
        (d, rx)
    }

    fn note(method: &str, params: Value) -> String {
        json!({"method": method, "params": params}).to_string()
    }

    fn item_note(method: &str, thread: &str, item: Value) -> String {
        note(method, json!({"threadId": thread, "turnId": "tu-1", "item": item}))
    }

    fn infos(evs: &[StreamEvent]) -> Vec<String> {
        evs.iter()
            .filter_map(|e| match e {
                StreamEvent::Info { message, .. } => Some(message.clone()),
                _ => None,
            })
            .collect()
    }

    /// the `{code, …}` each info row carries for lib/notice.ts (Null: none)
    fn codes(evs: &[StreamEvent]) -> Vec<Value> {
        evs.iter()
            .filter_map(|e| match e {
                StreamEvent::Info { detail, .. } => {
                    Some(detail.as_deref().map(|d| serde_json::from_str(d).unwrap()).unwrap_or(Value::Null))
                }
                _ => None,
            })
            .collect()
    }

    fn collab(tool: &str, status: &str, receivers: &[&str], prompt: Value, model: Value, states: Value) -> Value {
        json!({"type": "collabAgentToolCall", "id": "call_1", "tool": tool, "status": status,
            "senderThreadId": "th-1", "receiverThreadIds": receivers, "prompt": prompt, "model": model,
            "reasoningEffort": if tool == "spawnAgent" { json!("medium") } else { Value::Null },
            "agentsStates": states})
    }

    #[test]
    fn a_v1_sub_agent_goes_through_spawn_wait_message_and_close() {
        let (mut d, _rx) = on_thread("t-collab-v1");
        // spawn begins: a row, no agent yet (no thread id before it exists)
        let ev = d.on_line(&item_note(
            "item/started",
            "th-1",
            collab("spawnAgent", "inProgress", &[], json!("say hi"), json!(""), json!({})),
        ));
        assert!(matches!(ev.as_slice(), [StreamEvent::ToolStart { id, name, detail, .. }]
            if id == "call_1" && name == "spawn_agent" && detail == "say hi"), "{ev:?}");
        // the agent's thread speaks before the spawn is reported: not known yet, ignored
        assert!(d.on_line(&note("turn/started", json!({"threadId": "th-c", "turn": {"id": "tu-c", "status": "inProgress"}}))).is_empty());
        // spawn done: the agent appears with the model it runs on, and the call's row ends
        let ev = d.on_line(&item_note(
            "item/completed",
            "th-1",
            collab("spawnAgent", "completed", &["th-c"], json!("say hi"), json!("gpt-5.5"),
                json!({"th-c": {"status": "pendingInit", "message": null}})),
        ));
        assert!(matches!(&ev[0], StreamEvent::Subagent { id, name, description }
            if id == "th-c" && name == "gpt-5.5 · medium" && description == "say hi"), "{ev:?}");
        assert!(ev.iter().any(|e| matches!(e, StreamEvent::ToolEnd { id, ok: true, output: Some(o), .. }
            if id == "call_1" && o.contains("say hi: starting"))), "{ev:?}");
        // the agent runs a command: its step line; the same step isn't repeated
        let cmd = json!({"type": "commandExecution", "id": "call_1", "command": "/bin/zsh -lc 'echo hi'",
            "commandActions": [{"type": "unknown", "command": "echo hi"}], "status": "inProgress"});
        let ev = d.on_line(&item_note("item/started", "th-c", cmd.clone()));
        assert!(matches!(ev.as_slice(), [StreamEvent::SubagentStep { id, step }]
            if id == "th-c" && step == "command echo hi"), "{ev:?}");
        assert!(d.on_line(&item_note("item/started", "th-c", cmd)).is_empty());
        // its command is not one of this turn's rows, its text isn't the answer
        assert!(d.on_line(&item_note("item/completed", "th-c", json!({"type": "agentMessage", "id": "m", "text": "hi"}))).is_empty());
        // the agent's own turn ending is not this turn ending
        let ev = d.on_line(&note("turn/completed", json!({"threadId": "th-c", "turn": {"id": "tu-c", "status": "completed", "error": null}})));
        assert!(matches!(ev.as_slice(), [StreamEvent::SubagentDone { id, ok: true }] if id == "th-c"), "{ev:?}");
        assert!(!d.finished, "an agent's turn/completed must not finish the parent turn");
        // wait: the agent's answer rides in the states; Done isn't said twice
        let ev = d.on_line(&item_note(
            "item/completed",
            "th-1",
            collab("wait", "completed", &["th-c"], Value::Null, Value::Null,
                json!({"th-c": {"status": "completed", "message": "Done — the command ran."}})),
        ));
        assert!(!ev.iter().any(|e| matches!(e, StreamEvent::SubagentDone { .. })), "{ev:?}");
        assert!(ev.iter().any(|e| matches!(e, StreamEvent::ToolStart { name, detail, .. }
            if name == "wait_agent" && detail == "waiting for say hi")), "{ev:?}");
        assert!(ev.iter().any(|e| matches!(e, StreamEvent::ToolEnd { output: Some(o), .. }
            if o == "say hi: finished — Done — the command ran.")), "{ev:?}");
        // a message sent in: the agent works again (the call's states are the OLD ones)
        let ev = d.on_line(&item_note(
            "item/completed",
            "th-1",
            collab("sendInput", "completed", &["th-c"], json!("and again"), Value::Null,
                json!({"th-c": {"status": "completed", "message": "Done — the command ran."}})),
        ));
        assert!(matches!(&ev[0], StreamEvent::Subagent { id, name, description }
            if id == "th-c" && name == "gpt-5.5 · medium" && description == "say hi"), "revived: {ev:?}");
        assert!(!ev.iter().any(|e| matches!(e, StreamEvent::SubagentDone { .. })), "{ev:?}");
        assert!(ev.iter().any(|e| matches!(e, StreamEvent::ToolStart { name, detail, .. }
            if name == "send_input" && detail == "say hi: and again")), "{ev:?}");
        // the agent's second turn, then close
        let ev = d.on_line(&note("turn/completed", json!({"threadId": "th-c", "turn": {"id": "tu-c2", "status": "completed"}})));
        assert!(matches!(ev.as_slice(), [StreamEvent::SubagentDone { ok: true, .. }]), "{ev:?}");
        let ev = d.on_line(&item_note(
            "item/completed",
            "th-1",
            collab("closeAgent", "completed", &["th-c"], Value::Null, Value::Null,
                json!({"th-c": {"status": "completed", "message": null}})),
        ));
        assert!(matches!(ev.as_slice(), [StreamEvent::ToolStart { name, .. }, StreamEvent::ToolEnd { ok: true, .. }]
            if name == "close_agent"), "{ev:?}");
        // the turn itself still ends normally
        let ev = d.on_line(&note("turn/completed", json!({"threadId": "th-1", "turn": {"id": "tu-1", "status": "completed"}})));
        assert!(matches!(ev.as_slice(), [StreamEvent::Done { ok: true }]));
        assert!(d.finished);
        d.close();
    }

    #[test]
    fn a_failed_spawn_makes_no_agent_and_a_failed_agent_turn_ends_it_badly() {
        let (mut d, _rx) = on_thread("t-collab-fail");
        let ev = d.on_line(&item_note(
            "item/completed",
            "th-1",
            collab("spawnAgent", "failed", &[], json!("do it"), Value::Null, json!({})),
        ));
        assert!(matches!(ev.as_slice(), [StreamEvent::ToolStart { .. }, StreamEvent::ToolEnd { ok: false, output: None, .. }]), "{ev:?}");
        // an agent whose own turn fails: a step with the reason, then a failed end
        d.on_line(&item_note(
            "item/completed",
            "th-1",
            collab("spawnAgent", "completed", &["th-c"], json!("do it"), Value::Null, json!({})),
        ));
        let ev = d.on_line(&note(
            "turn/completed",
            json!({"threadId": "th-c", "turn": {"id": "x", "status": "failed", "error": {"message": "boom\u{202e}x"}}}),
        ));
        assert!(matches!(&ev[0], StreamEvent::SubagentStep { step, .. } if step == "failed: boomx"), "{ev:?}");
        assert!(matches!(&ev[1], StreamEvent::SubagentDone { ok: false, .. }), "{ev:?}");
        assert!(!d.finished);
        d.close();
    }

    #[test]
    fn a_v2_agent_is_known_by_its_activity_items() {
        // multi_agent_v2 (`--enable multi_agent_v2`): no collab call for spawn
        // or send, only subAgentActivity items naming the agent's path
        let (mut d, _rx) = on_thread("t-collab-v2");
        let act = |kind: &str| json!({"type": "subAgentActivity", "id": "call_1", "kind": kind, "agentThreadId": "th-w", "agentPath": "/root/worker"});
        let ev = d.on_line(&item_note("item/completed", "th-1", act("started")));
        assert!(matches!(ev.as_slice(), [StreamEvent::Subagent { id, name, description }]
            if id == "th-w" && name == "agent" && description == "worker"), "{ev:?}");
        // the model and effort of newer protocols name the second line
        let mut with_model = act("started");
        with_model["id"] = json!("call_2");
        with_model["agentThreadId"] = json!("th-x");
        with_model["model"] = json!("gpt-5.5");
        with_model["reasoningEffort"] = json!("high");
        let ev = d.on_line(&item_note("item/completed", "th-1", with_model));
        assert!(matches!(&ev[0], StreamEvent::Subagent { name, .. } if name == "gpt-5.5 · high"), "{ev:?}");
        // the agent's own thread: a step, then its end
        d.on_line(&item_note("item/started", "th-w", json!({"type": "mcpToolCall", "id": "c", "server": "docs", "tool": "search"})));
        let ev = d.on_line(&note("turn/completed", json!({"threadId": "th-w", "turn": {"id": "x", "status": "completed"}})));
        assert!(matches!(ev.as_slice(), [StreamEvent::SubagentDone { ok: true, .. }]));
        // `completed` activity arrives again from the parent: not said twice
        assert!(d.on_line(&item_note("item/completed", "th-1", act("completed"))).is_empty());
        // interacted: working again, with a step line
        let ev = d.on_line(&item_note("item/completed", "th-1", act("interacted")));
        assert!(matches!(&ev[0], StreamEvent::Subagent { .. }), "{ev:?}");
        assert!(matches!(&ev[1], StreamEvent::SubagentStep { step, .. } if step == "received a message"), "{ev:?}");
        // interrupted: ended, not as a success
        let ev = d.on_line(&item_note("item/completed", "th-1", act("interrupted")));
        assert!(matches!(ev.as_slice(), [StreamEvent::SubagentDone { id, ok: false }] if id == "th-w"), "{ev:?}");
        // v2's wait names no agent: a row all the same
        let ev = d.on_line(&item_note("item/completed", "th-1", collab("wait", "completed", &[], Value::Null, Value::Null, json!({}))));
        assert!(matches!(&ev[0], StreamEvent::ToolStart { detail, .. } if detail == "waiting for the agents"), "{ev:?}");
        d.close();
    }

    #[test]
    fn unknown_items_and_notifications_never_stall_the_turn() {
        let (mut d, _rx) = on_thread("t-unknown");
        for line in [
            item_note("item/started", "th-1", json!({"type": "somethingFromTheFuture", "id": "z", "payload": [1, 2]})),
            item_note("item/completed", "th-1", json!({"type": "somethingFromTheFuture", "id": "z", "payload": [1, 2]})),
            item_note("item/completed", "th-1", json!({"type": "subAgentActivity", "id": "a", "kind": "levitated"})),
            item_note("item/completed", "th-1", json!({"type": "hookPrompt", "id": "h", "fragments": "not a list"})),
            note("brandNew/notification", json!({"threadId": "th-1", "x": 1})),
            note("thread/goal/updated", json!({"threadId": "th-1", "goal": "nope"})),
            note("model/rerouted", json!({"threadId": "th-1"})),
            note("hook/completed", json!({"threadId": "th-1", "run": null})),
            note("item/autoApprovalReview/completed", json!({"threadId": "th-1"})),
            note("item/started", json!({"threadId": "th-1"})),
            note("thread/status/changed", json!({"threadId": "th-other", "status": {"type": "idle"}})),
        ] {
            let ev = d.on_line(&line);
            assert!(
                !ev.iter().any(|e| matches!(e, StreamEvent::Error { .. } | StreamEvent::Done { .. })),
                "{line} -> {ev:?}"
            );
            assert!(!d.finished, "{line}");
        }
        // an unknown tool name still gets a row (and the agents card isn't touched)
        let ev = d.on_line(&item_note("item/completed", "th-1", json!({"type": "collabAgentToolCall", "id": "c9", "tool": "teleport", "status": "completed", "receiverThreadIds": [], "agentsStates": {}})));
        assert!(matches!(&ev[0], StreamEvent::ToolStart { name, .. } if name == "teleport"), "{ev:?}");
        let ev = d.on_line(&note("turn/completed", json!({"threadId": "th-1", "turn": {"id": "tu-1", "status": "completed"}})));
        assert!(matches!(ev.as_slice(), [StreamEvent::Done { ok: true }]));
        d.close();
    }

    /// A review run: the new thread gets `review/start` (no turn/start), its
    /// answer is the review Codex rendered once, and a codex without the
    /// method refuses it in the handshake (the caller falls back).
    #[test]
    fn a_review_run_starts_codexs_reviewer_and_answers_with_its_review() {
        let review_driver = |key: &str| {
            let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
            let spec = TurnSpec {
                writable_roots: None,
                policy: policy("read-only"),
                resume: None,
                cwd: "/w".into(),
                model: None,
                effort: None,
                prompt: "unused".into(),
                images: Vec::new(),
                unattended: false,
                compact: false,
                review: Some(json!({"type": "baseBranch", "branch": "main"})),
            };
            (Driver::start(key, spec, tx), rx)
        };
        let (mut d, mut rx) = review_driver("t-review");
        d.on_line(r#"{"id":1,"result":{}}"#);
        let ev = d.on_line(r#"{"id":2,"result":{"thread":{"id":"th-r"}}}"#);
        assert!(matches!(&ev[..], [StreamEvent::SessionStarted { cli_session_id }] if cli_session_id == "th-r"));
        let out = sent(&mut rx);
        let req = out.iter().find(|m| m["method"] == "review/start").expect("review/start sent");
        assert_eq!(req["params"], json!({"threadId": "th-r", "target": {"type": "baseBranch", "branch": "main"}, "delivery": "inline"}));
        assert!(!out.iter().any(|m| m["method"] == "turn/start"));
        let rid = req["id"].as_u64().unwrap();
        d.on_line(&json!({"id": rid, "result": {"turn": {"id": "tu-r"}, "reviewThreadId": "th-r"}}).to_string());
        let review = "One problem.\n\nReview comment:\n\n- [P1] Fix it — /w/a.rs:2-3\n  Why.";
        d.on_line(&item_note("item/completed", "th-r", json!({"type": "enteredReviewMode", "id": "e1", "review": "current changes"})));
        d.on_line(&item_note("item/completed", "th-r", json!({"type": "exitedReviewMode", "id": "x1", "review": review})));
        // Codex repeats it as an agent message: the answer once
        let ev = d.on_line(&item_note("item/completed", "th-r", json!({"type": "agentMessage", "id": "m1", "text": review})));
        assert!(matches!(&ev[..], [StreamEvent::Text { text }] if text == review), "{ev:?}");
        let ev = d.on_line(&note("turn/completed", json!({"threadId": "th-r", "turn": {"id": "tu-r", "status": "completed"}})));
        assert!(matches!(ev.as_slice(), [StreamEvent::Done { ok: true }]), "{ev:?}");
        d.close();

        // a version that doesn't repeat it: the turn's end gives it
        let (mut d, _rx) = review_driver("t-review2");
        d.thread_id = Some("th-r".into());
        d.on_line(&item_note("item/completed", "th-r", json!({"type": "exitedReviewMode", "id": "x1", "review": review})));
        let ev = d.on_line(&note("turn/completed", json!({"threadId": "th-r", "turn": {"id": "tu-r", "status": "completed"}})));
        assert!(matches!(ev.as_slice(), [StreamEvent::Text { text }, StreamEvent::Done { ok: true }] if text == review), "{ev:?}");
        d.close();

        // an older codex: the method is unknown, nothing is shown, the caller falls back
        let (mut d, mut rx) = review_driver("t-review3");
        d.on_line(r#"{"id":1,"result":{}}"#);
        d.on_line(r#"{"id":2,"result":{"thread":{"id":"th-r"}}}"#);
        let rid = sent(&mut rx).iter().find(|m| m["method"] == "review/start").unwrap()["id"].as_u64().unwrap();
        let ev = d.on_line(&json!({"id": rid, "error": {"code": -32600, "message": "Invalid request: unknown variant `review/start`"}}).to_string());
        assert!(ev.is_empty(), "{ev:?}");
        assert!(d.handshake_error.as_deref().is_some_and(|e| e.contains("review/start")), "{:?}", d.handshake_error);
        d.close();
    }

    #[test]
    fn a_review_targets_the_branch_base_or_the_sessions_own_changes() {
        if !crate::checkpoint::available() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("renviel-review-target-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        let asked = "Review the changes.\n\nChanged files:\n- a.txt (modified, +1 -0): lines 2\n\nAnswer with a one-line summary, then your findings as a JSON list in a ```json fenced block, in this shape:\n```json\n[{}]\n```\nUse a file path from the list and a line number in the current file.\nWrite the summary, the titles and the bodies in Turkish.";
        let custom = json!({"type": "custom", "instructions": "Review the changes.\n\nChanged files:\n- a.txt (modified, +1 -0): lines 2\n\nWrite the summary, the titles and the bodies in Turkish."});
        // not a repository: no native review
        assert_eq!(review_target(&dir, None, asked), None);
        assert!(std::process::Command::new("git").args(["init", "-q"]).current_dir(&dir).status().unwrap().success());
        // not a branch folder: the session's own files, never "uncommitted changes"
        assert_eq!(review_target(&dir.join("sub"), None, asked), Some(custom.clone()));
        assert_eq!(review_target(&dir, Some("origin/main"), asked), Some(json!({"type": "baseBranch", "branch": "origin/main"})));
        // a base that could read as an option or isn't one name: the session's files
        assert_eq!(review_target(&dir, Some("--exec=x"), asked), Some(custom.clone()));
        assert_eq!(review_target(&dir, Some(" "), asked), Some(custom));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_compaction_is_one_row_whichever_way_it_is_reported() {
        let (mut d, _rx) = on_thread("t-compact");
        let item = |id: &str| json!({"type": "contextCompaction", "id": id});
        // item/started says nothing; the item completing says it once
        assert!(d.on_line(&item_note("item/started", "th-1", item("c1"))).is_empty());
        let ev = d.on_line(&item_note("item/completed", "th-1", item("c1")));
        assert_eq!(infos(&ev), vec![COMPACTED.to_string()]);
        assert!(matches!(&ev[0], StreamEvent::Info { detail: Some(d), .. } if d == r#"{"code":"compact"}"#), "{ev:?}");
        // the same id again, and the deprecated notification for the same compaction
        assert!(d.on_line(&item_note("item/completed", "th-1", item("c1"))).is_empty());
        assert!(d.on_line(&note("thread/compacted", json!({"threadId": "th-1", "turnId": "tu-1"}))).is_empty());
        // a second compaction is a second row (notification first this time)
        assert_eq!(infos(&d.on_line(&note("thread/compacted", json!({"threadId": "th-1", "turnId": "tu-1"})))).len(), 1);
        assert!(d.on_line(&item_note("item/completed", "th-1", item("c2"))).is_empty());
        d.close();
    }

    #[test]
    fn review_mode_is_noted_on_the_way_in_and_out() {
        let (mut d, _rx) = on_thread("t-review");
        let ev = d.on_line(&item_note("item/completed", "th-1", json!({"type": "enteredReviewMode", "id": "r1", "review": "look at it"})));
        assert_eq!(infos(&ev), vec!["Codex entered review mode: look at it".to_string()]);
        assert_eq!(codes(&ev), vec![json!({"code": "review_mode", "entered": true, "review": "look at it"})]);
        let ev = d.on_line(&item_note("item/completed", "th-1", json!({"type": "exitedReviewMode", "id": "r2", "review": "Looks fine."})));
        assert_eq!(infos(&ev), vec!["Codex left review mode.".to_string()]);
        assert_eq!(codes(&ev), vec![json!({"code": "review_mode", "entered": false})]);
        // the same item twice is one row
        assert!(d.on_line(&item_note("item/completed", "th-1", json!({"type": "exitedReviewMode", "id": "r2", "review": "x"}))).is_empty());
        d.close();
    }

    #[test]
    fn goal_notices_follow_the_status_not_the_token_counter() {
        let (mut d, _rx) = on_thread("t-goal");
        let goal = |status: &str, used: u64| {
            note("thread/goal/updated", json!({"threadId": "th-1", "turnId": "tu-1", "goal": {
                "threadId": "th-1", "objective": "ship the feature", "status": status, "tokenBudget": 5000,
                "tokensUsed": used, "timeUsedSeconds": 0, "createdAt": 1, "updatedAt": 1}}))
        };
        let ev = d.on_line(&goal("active", 0));
        assert_eq!(infos(&ev), vec!["Goal set: \"ship the feature\" (token budget 5,000)".to_string()]);
        assert_eq!(
            codes(&ev),
            vec![json!({"code": "goal", "state": "set", "status": "active", "goal": "ship the feature", "budget": 5000, "used": 0})]
        );
        // the counter moves with every request: no rows
        for used in [32, 64, 96, 128] {
            assert!(d.on_line(&goal("active", used)).is_empty());
        }
        let ev = d.on_line(&goal("paused", 130));
        assert_eq!(infos(&ev), vec!["Goal paused: \"ship the feature\"".to_string()]);
        assert_eq!(codes(&ev)[0]["state"], "paused");
        let ev = d.on_line(&goal("active", 130));
        assert_eq!(infos(&ev), vec!["Goal resumed: \"ship the feature\"".to_string()]);
        assert_eq!(codes(&ev)[0]["state"], "resumed");
        let ev = d.on_line(&goal("budgetLimited", 5000));
        assert_eq!(
            infos(&ev),
            vec!["Goal stopped, its token budget is used up (5,000 of 5,000): \"ship the feature\"".to_string()]
        );
        assert_eq!((&codes(&ev)[0]["state"], &codes(&ev)[0]["used"]), (&json!("budget_limited"), &json!(5000)));
        let ev = d.on_line(&goal("complete", 5000));
        assert_eq!(infos(&ev), vec!["Goal complete: \"ship the feature\"".to_string()]);
        assert_eq!(codes(&ev)[0]["state"], "complete");
        // a status this build doesn't know is passed on as given
        let ev = d.on_line(&goal("somethingNew", 5000));
        assert_eq!((&codes(&ev)[0]["state"], &codes(&ev)[0]["status"]), (&json!("other"), &json!("somethingNew")));
        let ev = d.on_line(&note("thread/goal/cleared", json!({"threadId": "th-1"})));
        assert_eq!(infos(&ev), vec!["Goal cleared.".to_string()]);
        assert_eq!(codes(&ev), vec![json!({"code": "goal_cleared"})]);
        // cleared twice says nothing the second time
        assert!(d.on_line(&note("thread/goal/cleared", json!({"threadId": "th-1"}))).is_empty());
        d.close();
    }

    #[test]
    fn a_model_change_says_what_was_asked_and_what_ran() {
        let (mut d, _rx) = on_thread("t-reroute");
        let ev = d.on_line(&note("model/rerouted", json!({"threadId": "th-1", "turnId": "tu-1",
            "fromModel": "gpt-5.5-codex", "toModel": "gpt-5.2", "reason": "highRiskCyberActivity"})));
        assert_eq!(
            infos(&ev),
            vec!["Codex changed the model for this turn: asked for gpt-5.5-codex, ran on gpt-5.2 — the request was flagged as high-risk cyber activity.".to_string()]
        );
        assert_eq!(
            codes(&ev),
            vec![json!({"code": "model_rerouted", "from": "gpt-5.5-codex", "to": "gpt-5.2", "why": "cyber", "reason": ""})]
        );
        // a reason this build doesn't know is shown as given, not dropped
        let ev = d.on_line(&note("model/rerouted", json!({"threadId": "th-1", "turnId": "t", "fromModel": "a", "toModel": "b", "reason": "somethingNew"})));
        assert!(infos(&ev)[0].ends_with("— reason: somethingNew."), "{ev:?}");
        assert_eq!((&codes(&ev)[0]["why"], &codes(&ev)[0]["reason"]), (&json!("other"), &json!("somethingNew")));
        let ev = d.on_line(&note("model/rerouted", json!({"threadId": "th-1", "turnId": "t", "fromModel": "a", "toModel": "b"})));
        assert_eq!(codes(&ev)[0]["why"], "none");
        let ev = d.on_line(&note("model/verification", json!({"threadId": "th-1", "turnId": "t", "verifications": ["trustedAccessForCyber"]})));
        assert_eq!(infos(&ev), vec!["Codex says this account needs verification: Trusted Access for Cyber.".to_string()]);
        assert_eq!(codes(&ev), vec![json!({"code": "verification", "names": "Trusted Access for Cyber"})]);
        assert!(d.on_line(&note("model/verification", json!({"threadId": "th-1", "turnId": "t", "verifications": []}))).is_empty());
        d.close();
    }

    #[test]
    fn deprecation_and_config_warnings_are_notices() {
        let (mut d, _rx) = on_thread("t-deprecation");
        let ev = d.on_line(&note("deprecationNotice", json!({"summary": "`foo` is deprecated", "details": "Use `bar` instead."})));
        assert_eq!(infos(&ev), vec!["Codex deprecation notice: `foo` is deprecated — Use `bar` instead.".to_string()]);
        // the CLI's own words go along verbatim, for the chat to frame in its language
        assert_eq!(
            codes(&ev),
            vec![json!({"code": "deprecation", "summary": "`foo` is deprecated", "details": "Use `bar` instead."})]
        );
        let ev = d.on_line(&note("deprecationNotice", json!({"summary": "only a summary", "details": null})));
        assert_eq!(infos(&ev), vec!["Codex deprecation notice: only a summary".to_string()]);
        assert_eq!(codes(&ev), vec![json!({"code": "deprecation", "summary": "only a summary", "details": ""})]);
        let ev = d.on_line(&note("configWarning", json!({"summary": "Invalid key", "details": "unknown field", "path": "/h/config.toml"})));
        assert_eq!(infos(&ev), vec!["Codex config warning: Invalid key — unknown field (/h/config.toml)".to_string()]);
        assert_eq!(
            codes(&ev),
            vec![json!({"code": "config_warning", "summary": "Invalid key", "details": "unknown field", "path": "/h/config.toml"})]
        );
        let ev = d.on_line(&note("configWarning", json!({"summary": "", "details": "unknown field"})));
        assert_eq!(infos(&ev), vec!["Codex config warning: unknown field".to_string()]);
        assert!(d.on_line(&note("deprecationNotice", json!({"summary": "", "details": null}))).is_empty());
        d.close();
    }

    #[test]
    fn a_refused_approval_review_says_what_was_refused_and_why() {
        let (mut d, _rx) = on_thread("t-guardian");
        let action = json!({"type": "command", "source": "unifiedExec", "command": "/bin/zsh -lc 'touch /tmp/x.txt'", "cwd": "/w"});
        let review = |status: &str, risk: Value, why: Value| {
            note("item/autoApprovalReview/completed", json!({"threadId": "th-1", "turnId": "tu-1", "startedAtMs": 1,
                "completedAtMs": 2, "reviewId": "r", "targetItemId": "call_1", "decisionSource": "agent",
                "review": {"status": status, "riskLevel": risk, "userAuthorization": null, "rationale": why},
                "action": action.clone()}))
        };
        // started says nothing (captured)
        assert!(d.on_line(&note("item/autoApprovalReview/started", json!({"threadId": "th-1", "turnId": "tu-1", "startedAtMs": 1,
            "reviewId": "r", "targetItemId": "call_1", "review": {"status": "inProgress", "riskLevel": null,
            "userAuthorization": null, "rationale": null}, "action": action.clone()}))).is_empty());
        // captured: the reviewer's answer was no JSON; Codex warned first, then denied with the same text
        let reason = "Automatic approval review failed: guardian assessment was not valid JSON";
        let ev = d.on_line(&note("guardianWarning", json!({"threadId": "th-1", "message": reason})));
        assert_eq!(infos(&ev), vec![format!("Codex's approval review: {reason}")]);
        assert_eq!(codes(&ev), vec![json!({"code": "review_warning", "said": reason})]);
        let ev = d.on_line(&review("denied", Value::Null, json!(reason)));
        assert_eq!(
            infos(&ev),
            vec!["Codex's approval review denied the command \"touch /tmp/x.txt\".".to_string()],
            "the reason isn't told twice"
        );
        assert_eq!(
            codes(&ev),
            vec![json!({"code": "review_verdict", "status": "denied", "risk": null,
                "action": {"kind": "command", "text": "touch /tmp/x.txt"}, "reason": ""})]
        );
        // another denial with its own reason, and the warning after it is not repeated
        let ev = d.on_line(&review("denied", json!("high"), json!("It would delete the home folder.")));
        assert_eq!(
            infos(&ev),
            vec!["Codex's approval review denied the command \"touch /tmp/x.txt\": It would delete the home folder.".to_string()]
        );
        assert_eq!((&codes(&ev)[0]["risk"], &codes(&ev)[0]["reason"]), (&json!("high"), &json!("It would delete the home folder")));
        assert!(d.on_line(&note("guardianWarning", json!({"threadId": "th-1", "message": "It would delete the home folder."}))).is_empty());
        // a routine approval is the command running; a risky one is said
        assert!(d.on_line(&review("approved", json!("low"), json!("fine"))).is_empty());
        assert!(d.on_line(&review("inProgress", Value::Null, Value::Null)).is_empty());
        let ev = d.on_line(&review("approved", json!("critical"), json!("The user asked for it.")));
        assert!(infos(&ev)[0].starts_with("Codex's approval review approved the command \"touch /tmp/x.txt\" at critical risk"), "{ev:?}");
        assert_eq!((&codes(&ev)[0]["status"], &codes(&ev)[0]["risk"]), (&json!("approved"), &json!("critical")));
        let ev = d.on_line(&review("timedOut", Value::Null, Value::Null));
        assert_eq!(infos(&ev), vec!["Codex's approval review timed out on the command \"touch /tmp/x.txt\", so it was not approved.".to_string()]);
        assert_eq!(codes(&ev)[0]["status"], "timedOut");
        let ev = d.on_line(&note("autoApprovalReview/strictReviewRequired", json!({"threadId": "th-1"})));
        assert_eq!(codes(&ev), vec![json!({"code": "review_strict"})]);
        let ev = d.on_line(&review("aborted", Value::Null, Value::Null));
        assert!(infos(&ev)[0].contains("was stopped before it decided"), "{ev:?}");
        d.close();
    }

    #[test]
    fn review_actions_read_as_plain_phrases() {
        let said = |a: Value| review_action(&a);
        assert_eq!(said(json!({"type": "applyPatch", "cwd": "/w", "files": ["/w/a.rs", "/w/b.rs"]})), "a change to /w/a.rs, /w/b.rs");
        assert_eq!(said(json!({"type": "networkAccess", "target": "https://x.dev:443", "host": "x.dev", "protocol": "https", "port": 443})), "network access to https://x.dev:443");
        assert_eq!(said(json!({"type": "mcpToolCall", "server": "docs", "toolName": "search", "toolTitle": null})), "the MCP tool docs/search");
        assert_eq!(said(json!({"type": "execve", "source": "shell", "program": "/bin/rm", "argv": ["rm", "-rf", "x"], "cwd": "/w"})), "the command \"rm -rf x\"");
        assert_eq!(said(json!({"type": "writeStdin", "approvalId": "a", "processId": "1", "stdin": "y", "cwd": "/w"})), "input to a running command");
        assert_eq!(said(json!({"type": "requestPermissions", "reason": null, "permissions": {}})), "a request for more permissions");
        assert_eq!(said(json!({"type": "somethingNew"})), "an action");
        assert_eq!(said(json!({"type": "applyPatch", "files": []})), "a file change");
        // the same as data for lib/notice.ts, the action's own words verbatim
        assert_eq!(
            reviewed_action(&json!({"type": "execve", "program": "/bin/rm", "argv": ["rm", "-rf", "x"]})),
            json!({"kind": "command", "text": "rm -rf x"})
        );
        assert_eq!(
            reviewed_action(&json!({"type": "mcpToolCall", "server": "docs", "toolName": "search", "toolTitle": null})),
            json!({"kind": "mcp", "server": "docs", "tool": "search"})
        );
        assert_eq!(reviewed_action(&json!({"type": "networkAccess", "host": "x.dev"})), json!({"kind": "network", "target": "x.dev"}));
        assert_eq!(reviewed_action(&json!({"type": "writeStdin"})), json!({"kind": "stdin"}));
        assert_eq!(reviewed_action(&json!({"type": "somethingNew"})), json!({"kind": "other"}));
        // the shell wrapper is removed, other commands are left alone
        assert_eq!(unwrap_shell("/bin/zsh -lc 'git status'"), "git status");
        assert_eq!(unwrap_shell("bash -c \"ls -la\""), "ls -la");
        assert_eq!(unwrap_shell("python3 -c 'print(1)'"), "python3 -c 'print(1)'");
        assert_eq!(unwrap_shell("ls"), "ls");
    }

    #[test]
    fn hooks_are_noted_only_when_they_matter() {
        let (mut d, _rx) = on_thread("t-hooks");
        let run = |status: &str, entries: Value, message: Value| {
            note("hook/completed", json!({"threadId": "th-1", "turnId": "tu-1", "run": {
                "id": "h1", "eventName": "preToolUse", "handlerType": "command", "executionMode": "sync",
                "scope": "turn", "sourcePath": "/h/hooks.json", "source": "user", "displayOrder": 0,
                "status": status, "statusMessage": message, "startedAt": 1, "completedAt": 2, "durationMs": 1,
                "entries": entries}}))
        };
        assert!(d.on_line(&note("hook/started", json!({"threadId": "th-1", "turnId": "tu-1", "run": {"id": "h1"}}))).is_empty());
        assert!(d.on_line(&run("completed", json!([]), Value::Null)).is_empty());
        assert!(d.on_line(&run("completed", json!([{"kind": "context", "text": "extra context"}]), Value::Null)).is_empty());
        let ev = d.on_line(&run("blocked", json!([{"kind": "stop", "text": "rm -rf is not allowed"}]), Value::Null));
        assert_eq!(infos(&ev), vec!["Codex preToolUse hook blocked it: rm -rf is not allowed".to_string()]);
        assert_eq!(
            codes(&ev),
            vec![json!({"code": "hook", "event": "preToolUse", "state": "blocked", "said": "rm -rf is not allowed"})]
        );
        let ev = d.on_line(&run("failed", json!([]), json!("exit code 2")));
        assert_eq!(infos(&ev), vec!["Codex preToolUse hook failed: exit code 2".to_string()]);
        assert_eq!(codes(&ev)[0]["state"], "failed");
        let ev = d.on_line(&run("completed", json!([{"kind": "warning", "text": "slow hook"}]), Value::Null));
        assert_eq!(infos(&ev), vec!["Codex preToolUse hook reported: slow hook".to_string()]);
        assert_eq!((&codes(&ev)[0]["state"], &codes(&ev)[0]["said"]), (&json!("reported"), &json!("slow hook")));
        let ev = d.on_line(&run("stopped", json!([]), Value::Null));
        assert_eq!(infos(&ev), vec!["Codex preToolUse hook stopped the turn.".to_string()]);
        assert_eq!((&codes(&ev)[0]["state"], &codes(&ev)[0]["said"]), (&json!("stopped"), &json!("")));
        // a run without an event name: no English word goes into the detail
        let ev = d.on_line(&note("hook/completed", json!({"threadId": "th-1", "turnId": "tu-1", "run": {
            "id": "h2", "status": "failed", "statusMessage": "exit code 2", "entries": []}})));
        assert_eq!(infos(&ev), vec!["A Codex hook failed: exit code 2".to_string()]);
        assert_eq!(codes(&ev), vec![json!({"code": "hook", "event": "", "state": "failed", "said": "exit code 2"})]);
        // a prompt a hook added
        let ev = d.on_line(&item_note("item/completed", "th-1", json!({"type": "hookPrompt", "id": "hp", "fragments": [
            {"text": "Keep going until the tests pass.", "hookRunId": "h1"}]})));
        assert_eq!(infos(&ev), vec!["A Codex hook added to the conversation: Keep going until the tests pass.".to_string()]);
        assert_eq!(codes(&ev), vec![json!({"code": "hook_prompt", "said": "Keep going until the tests pass."})]);
        d.close();
    }

    #[test]
    fn an_mcp_elicitation_is_declined_and_said_so() {
        let (mut d, mut rx) = on_thread("t-elicit");
        sent(&mut rx);
        let ev = d.on_line(&json!({"id": 7, "method": "mcpServer/elicitation/request", "params": {
            "threadId": "th-1", "turnId": "tu-1", "serverName": "github", "mode": "form", "_meta": null,
            "message": "Which repository?\u{200b}", "requestedSchema": {"type": "object", "properties": {}}}}).to_string());
        assert_eq!(
            infos(&ev),
            vec!["The MCP server github asked for input: \"Which repository?\" — declined, Renviel can't answer these yet.".to_string()]
        );
        let out = sent(&mut rx);
        assert_eq!(out[0]["id"], 7);
        assert_eq!(out[0]["result"]["action"], "decline");
        // url mode: never shows or opens the link
        let ev = d.on_line(&json!({"id": 8, "method": "mcpServer/elicitation/request", "params": {
            "threadId": "th-1", "turnId": null, "serverName": "x", "mode": "url", "_meta": null,
            "message": "Sign in", "url": "https://evil.example/login", "elicitationId": "e"}}).to_string());
        let text = infos(&ev).remove(0);
        assert!(text.contains("asked you to open a link") && !text.contains("evil.example"), "{text}");
        assert_eq!(sent(&mut rx)[0]["result"]["action"], "decline");
        d.close();
    }

    #[test]
    fn row_text_is_plain() {
        // control and invisible characters out, whitespace folded, cut with an ellipsis
        assert_eq!(plain("a\u{202e}b\u{200b}c\n\td   e\u{7}f", 40), "abc d e f");
        assert_eq!(plain("  \u{feff} ", 10), "");
        assert_eq!(plain("abcdefghij", 5), "abcd…");
        assert_eq!(plain("héllo wörld", 5), "héll…");
        assert_eq!(group(5000), "5,000");
        assert_eq!(group(999), "999");
        assert_eq!(group(1234567), "1,234,567");
        assert_eq!(short_id("01a12859-b473-7c12-8ec1-1b8900d6dd72"), "d6dd72");
        assert_eq!(collab_tool_name("followupTask"), "followup_task");
        assert_eq!(collab_tool_name("wait"), "wait_agent");
    }
}
