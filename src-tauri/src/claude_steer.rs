//! Mid-turn steering for Claude Code turns — experimental, off by default
//! (Settings → Advanced → `claude_live_steer`).
//!
//! `claude -p <prompt>` runs ONE turn and reads nothing else, so a message typed
//! while it works had to wait for the turn to end. With `--input-format
//! stream-json` the CLI reads user messages from stdin instead (the Agent SDK's
//! streaming input), and a message written WHILE a turn runs is queued by the
//! CLI and delivered at the turn's next tool-result boundary, inside the same
//! turn: the model's next request carries it as a `system` message ("The user
//! sent a new message while you were working: …"). Renviel keeps stdin open for
//! the length of ONE turn, not as a warm process across turns: the prompt goes
//! in as the first line, `Steering::on_line` closes stdin at the turn's
//! `result`, and the CLI exits by itself.
//!
//! What the CLI does, probed on claude-code 2.1.278 against
//! `scripts/fake-anthropic.py` (offline, `scripts/probe-claude-steer.py`):
//! * a line is `{"type":"user","message":{"role":"user","content":[{"type":
//!   "text","text":…}]}}`; `parent_tool_use_id` / `session_id` are optional, a
//!   bogus `session_id` is ignored. A line that is not JSON, or has no
//!   `message.role` = "user", is FATAL (exit 1: the turn dies) — lines are only
//!   ever built with serde_json. Unknown `type`s and blank lines are ignored.
//!   Raw U+2028 / U+2029 / U+0085 inside a string don't split a line (only
//!   `\n` does); they are escaped anyway.
//! * the argv prompt is IGNORED in this mode (no turn starts): the prompt must
//!   be the first stdin line.
//! * stdin MUST be closed for the process to exit: after the `result` it waits
//!   for the next message. Closing it at once, or at the `result`, is safe: what
//!   was read is still processed (a message written in the same instant as the
//!   close still runs as a follow-up turn) and the CLI exits 0 ~35 ms after the
//!   last `result`. A background shell outlives the turn exactly as it does
//!   with the argv prompt (the exit waits for it, `result` doesn't).
//! * `result`s come per TURN, not per message: a steer folded into the running
//!   turn has none of its own (`num_turns` counts its model requests); a message
//!   that finds no turn running (or arrives after the last model request has
//!   begun, or is a `/command`, or has `priority: "later"`) starts a follow-up
//!   turn: a second `system/init` and a second `result`, even after stdin closed.
//! * with a client-supplied `uuid` on the line the CLI reports its fate on
//!   stdout as `{"type":"command_lifecycle","command_uuid":…,"state":…}`:
//!   `queued` (12–40 ms after the write: the acknowledgment), `started` (it was
//!   folded into the turn / began a turn), `completed` (BEFORE the `result` for
//!   a fold, AFTER it for a message that began a turn), `cancelled` /
//!   `refused` / `discarded`. They arrive without `--replay-user-messages`.
//! * `priority` on the line: unset and `"next"` fold at the next tool-result
//!   boundary (the default is a feature-flagged choice of the CLI, so it is
//!   always sent explicitly), `"later"` waits for the turn to end, `"now"`
//!   INTERRUPTS the running tool call (never used).
//! * `{"type":"control_request","request_id":…,"request":{"subtype":
//!   "cancel_async_message","message_uuid":…}}` withdraws a queued message:
//!   `control_response` `{"cancelled":true}`, or `false` when it left the queue.
//! * it works with `--resume`, `--include-partial-messages`, `--allowedTools`,
//!   `--mcp-config` (stdio and HTTP servers), `--permission-prompt-tool` (a
//!   steer written while an approval waits is delivered once the tool ran) and
//!   several steers in one turn (one `system` message, each in its own block).
//!   SIGTERM to the process group ends it (143) with stdin open; tool
//!   subprocesses don't inherit the steering pipe (`cat` got EOF).
//! * the CLI reads stdin at once, even while MCP servers connect (a server that
//!   needed 6 s: `queued` after 0.7 s): a steer written before the first turn
//!   began is folded into that turn.
//! * the steer is persisted in the CLI's transcript as an `attachment`
//!   (`queued_command`), so a later `--resume` shows it to the model.
//!
//! Documented by Anthropic (CLI reference, Agent SDK "streaming input"):
//! `--input-format stream-json`, the user-message shape, `--replay-user-messages`
//! (an echo at the moment the CLI takes a message in — too late to be an
//! acknowledgment during a long tool call) and queued messages "with ability to
//! interrupt". NOT documented, observed: the fold into the running turn at a
//! tool-result boundary, `priority`, and the `command_lifecycle` /
//! `cancel_async_message` frames (checked with 2.1.278). A
//! later version may change them: without `command_lifecycle` a steer is refused
//! with a message, never sent blind (so nothing runs twice), and
//! `scripts/probe-claude-steer.py` shows what moved.

use crate::model::{Provider, Settings, StreamEvent};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::mpsc::{sync_channel, RecvTimeoutError, SyncSender};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};

/// How long `steer` waits for the CLI to say it queued the message (it takes
/// ~12–40 ms; a CLI stuck in a long synchronous step is the only slow case).
const ACK_WAIT: Duration = Duration::from_secs(5);
/// …and for its answer when the message is taken back instead.
const CANCEL_WAIT: Duration = Duration::from_secs(3);
/// A CLI that has said nothing about the first prompt by now doesn't report
/// command lifecycle at all (an older one) or is stuck. Generous on purpose: it
/// reads stdin at once even while MCP servers connect (probed with a server that
/// needed 6 s: `queued` after 0.7 s), but a cold start of the 200 MB binary can
/// take seconds on a machine that scans it.
const NO_REPORTS_AFTER: Duration = Duration::from_secs(45);

const ENDED: &str = "this turn has already ended";
const NOT_LIVE: &str = "this turn can't be steered: it didn't start in live-steering mode (the setting in Settings → Advanced applies to the next turn)";

/// Whether a turn of `provider` runs in live-steering mode under `settings`.
pub fn enabled(provider: Provider, settings: &Settings) -> bool {
    provider == Provider::Claude && settings.claude_live_steer
}

/// One stream-json user line (no trailing newline). A steer asks for
/// `priority: "next"` explicitly: folded in at the next tool-result boundary.
fn user_line(text: &str, uuid: &str, steer: bool) -> String {
    let mut v = json!({
        "type": "user",
        "message": {"role": "user", "content": [{"type": "text", "text": text}]},
        "parent_tool_use_id": null,
        "session_id": "",
        "uuid": uuid,
    });
    if steer {
        v["priority"] = json!("next");
    }
    one_line(v.to_string())
}

/// A JSON line that stays one line for any reader: serde_json already escapes
/// `\n` / `\r` and every control character inside a string; the Unicode line
/// separators it leaves raw are escaped too.
fn one_line(json: String) -> String {
    json.replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029")
}

/// Takes back a queued message (the CLI answers `{"cancelled": bool}`).
fn cancel_line(request_id: &str, uuid: &str) -> String {
    json!({
        "type": "control_request",
        "request_id": request_id,
        "request": {"subtype": "cancel_async_message", "message_uuid": uuid},
    })
    .to_string()
}

enum Out {
    Line(String),
    /// ends the writer: stdin closes and the CLI finishes what it has and exits
    Close,
}

/// Writes lines to the CLI's stdin until `Close` (or every sender is gone,
/// or the pipe breaks — then the channel's receiver goes, so a later send fails).
fn spawn_writer(mut stdin: tokio::process::ChildStdin, mut rx: UnboundedReceiver<Out>) {
    tauri::async_runtime::spawn(async move {
        use tokio::io::AsyncWriteExt;
        while let Some(Out::Line(s)) = rx.recv().await {
            if stdin.write_all(format!("{s}\n").as_bytes()).await.is_err() {
                break;
            }
            let _ = stdin.flush().await;
        }
        // `stdin` drops here: EOF for the CLI
    });
}

/// A steer written and waiting for the CLI to say it queued it.
struct Waiting {
    text: String,
    verdict: SyncSender<Result<(), String>>,
}

/// A withdrawal asked for: the steer's text and who waits for the answer
/// (true = it was still queued and is gone, false = the CLI had already taken it).
struct Withdrawing {
    text: String,
    answer: SyncSender<Option<bool>>,
}

#[derive(Default)]
struct State {
    /// the CLI acknowledged the first prompt: it reports the fate of the
    /// messages it is given, so a steer can get a verdict
    reports: bool,
    /// the turn's `result` arrived and stdin is closed: nothing can join now
    closed: bool,
    /// steers written and waiting for their `queued` frame, by uuid
    waiting: HashMap<String, Waiting>,
    /// withdrawals asked for, by request id
    withdrawing: HashMap<String, Withdrawing>,
    seq: u64,
}

/// What a running turn and `steer` share.
struct Shared {
    tx: UnboundedSender<Out>,
    /// the first prompt's uuid: its `queued` frame proves the CLI reports
    first: String,
    since: Instant,
    state: Mutex<State>,
    ack_wait: Duration,
    cancel_wait: Duration,
}

/// session id -> its running live-steering turn
static LIVE: LazyLock<Mutex<HashMap<String, Arc<Shared>>>> = LazyLock::new(Default::default);

/// whether `session` runs a live-steering turn right now
pub fn has(session: &str) -> bool {
    LIVE.lock().unwrap().contains_key(session)
}

/// Add `text` to the session's running turn. Returns once the CLI has queued it
/// (it reads it after the current tool call), or says why it can't. The chat
/// shows the message through the `Steered` event `Steering::on_line` returns for
/// the CLI's acknowledgment.
pub fn steer(session: &str, text: &str) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("nothing to send".into());
    }
    // a slash command isn't a message: the CLI runs it when the turn is over
    if text.starts_with('/') {
        return Err("a message that starts with / is a command: Claude Code runs it after the turn, so it stays queued".into());
    }
    let shared = LIVE.lock().unwrap().get(session).cloned().ok_or(NOT_LIVE)?;
    shared.steer(text)
}

impl Shared {
    fn steer(&self, text: &str) -> Result<(), String> {
        let uuid = uuid::Uuid::new_v4().to_string();
        let (vtx, vrx) = sync_channel(1);
        {
            let mut st = self.state.lock().unwrap();
            if st.closed {
                return Err("this turn is finishing: the message stays queued".into());
            }
            if !st.reports {
                return Err(if self.since.elapsed() > NO_REPORTS_AFTER {
                    "Claude Code hasn't acknowledged this turn's first message, so it can't be steered (an older version may not report queued messages: update Claude Code)"
                } else {
                    "the turn hasn't started yet"
                }
                .into());
            }
            st.waiting.insert(uuid.clone(), Waiting { text: text.into(), verdict: vtx });
            // written under the lock: the close that follows a `result` can't
            // slip in between the check above and this line
            if self.tx.send(Out::Line(user_line(text, &uuid, true))).is_err() {
                st.waiting.remove(&uuid);
                return Err(ENDED.into());
            }
        }
        match vrx.recv_timeout(self.ack_wait) {
            Ok(verdict) => verdict,
            Err(RecvTimeoutError::Disconnected) => Err(ENDED.into()),
            Err(RecvTimeoutError::Timeout) => {
                // its verdict may have raced the timeout
                if self.state.lock().unwrap().waiting.remove(&uuid).is_none() {
                    return vrx.try_recv().unwrap_or_else(|_| Err(ENDED.into()));
                }
                self.withdraw(&uuid, text)
            }
        }
    }

    /// No word from the CLI: take the message back so that it can't run twice
    /// (the chat keeps it queued). If the CLI has already taken it, it is in.
    fn withdraw(&self, uuid: &str, text: &str) -> Result<(), String> {
        let (atx, arx) = sync_channel(1);
        let rid = {
            let mut st = self.state.lock().unwrap();
            st.seq += 1;
            let rid = format!("renviel-cancel-{}", st.seq);
            st.withdrawing.insert(rid.clone(), Withdrawing { text: text.into(), answer: atx });
            rid
        };
        if self.tx.send(Out::Line(cancel_line(&rid, uuid))).is_err() {
            self.state.lock().unwrap().withdrawing.remove(&rid);
            return Err(ENDED.into());
        }
        match arx.recv_timeout(self.cancel_wait) {
            Ok(Some(true)) => Err("Claude Code didn't take the message in time: it stays queued".into()),
            Ok(Some(false)) => Ok(()),
            Ok(None) | Err(RecvTimeoutError::Timeout) => {
                self.state.lock().unwrap().withdrawing.remove(&rid);
                Err("Claude Code didn't answer: the message stays queued".into())
            }
            Err(RecvTimeoutError::Disconnected) => Err(ENDED.into()),
        }
    }

    /// One stdout line of the CLI: the frames that concern steering. Everything
    /// else (the stream's own lines, by far the most) is skipped after a cheap
    /// substring test.
    fn on_line(&self, line: &str) -> Vec<StreamEvent> {
        if !(line.contains("command_lifecycle") || line.contains("control_response") || line.contains("\"result\"")) {
            return Vec::new();
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { return Vec::new() };
        match v.get("type").and_then(Value::as_str) {
            Some("command_lifecycle") => self.lifecycle(&v),
            Some("control_response") => self.control_response(&v),
            Some("result") => {
                self.finish();
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    fn lifecycle(&self, v: &Value) -> Vec<StreamEvent> {
        let (Some(uuid), Some(state)) = (v.get("command_uuid").and_then(Value::as_str), v.get("state").and_then(Value::as_str)) else {
            return Vec::new();
        };
        let mut st = self.state.lock().unwrap();
        if uuid == self.first {
            st.reports = true;
            return Vec::new();
        }
        let verdict = match state {
            "queued" => Ok(()),
            "refused" | "cancelled" | "discarded" => Err(format!("Claude Code didn't take the message ({state})")),
            // `started` / `completed` follow `queued`: nothing left to say
            _ => return Vec::new(),
        };
        let Some(w) = st.waiting.remove(uuid) else { return Vec::new() };
        let queued = verdict.is_ok();
        // the row appears only when someone is told it went in
        if w.verdict.try_send(verdict).is_ok() && queued {
            return vec![StreamEvent::Steered { text: w.text }];
        }
        Vec::new()
    }

    fn control_response(&self, v: &Value) -> Vec<StreamEvent> {
        let Some(r) = v.get("response") else { return Vec::new() };
        let Some(rid) = r.get("request_id").and_then(Value::as_str) else { return Vec::new() };
        let Some(w) = self.state.lock().unwrap().withdrawing.remove(rid) else { return Vec::new() };
        let cancelled = (r.get("subtype").and_then(Value::as_str) == Some("success"))
            .then(|| r.pointer("/response/cancelled").and_then(Value::as_bool))
            .flatten();
        // false: the message left the queue before the withdrawal — it went in
        if w.answer.try_send(cancelled).is_ok() && cancelled == Some(false) {
            return vec![StreamEvent::Steered { text: w.text }];
        }
        Vec::new()
    }

    /// The turn's `result`: no more messages can join, stdin closes and the CLI
    /// exits once it has run whatever it already read.
    fn finish(&self) {
        let mut st = self.state.lock().unwrap();
        if !st.closed {
            st.closed = true;
            let _ = self.tx.send(Out::Close);
        }
    }
}

/// The stdin side of one live-steering attempt, owned by `main::run_attempt`.
/// Dropping it ends the session's steering and closes stdin.
pub struct Steering {
    session: String,
    shared: Arc<Shared>,
}

impl Steering {
    /// Takes the CLI's stdin: `prompt` goes in as the first line.
    pub fn start(session: &str, stdin: tokio::process::ChildStdin, prompt: &str) -> Steering {
        let (tx, rx) = unbounded_channel();
        spawn_writer(stdin, rx);
        Steering::with_sender(session, tx, prompt, ACK_WAIT, CANCEL_WAIT)
    }

    fn with_sender(session: &str, tx: UnboundedSender<Out>, prompt: &str, ack_wait: Duration, cancel_wait: Duration) -> Steering {
        let first = uuid::Uuid::new_v4().to_string();
        let _ = tx.send(Out::Line(user_line(prompt, &first, false)));
        let shared = Arc::new(Shared {
            tx,
            first,
            since: Instant::now(),
            state: Mutex::new(State::default()),
            ack_wait,
            cancel_wait,
        });
        LIVE.lock().unwrap().insert(session.to_string(), shared.clone());
        Steering { session: session.to_string(), shared }
    }

    pub fn on_line(&self, line: &str) -> Vec<StreamEvent> {
        self.shared.on_line(line)
    }
}

impl Drop for Steering {
    fn drop(&mut self) {
        {
            let mut live = LIVE.lock().unwrap();
            if live.get(&self.session).is_some_and(|s| Arc::ptr_eq(s, &self.shared)) {
                live.remove(&self.session);
            }
        }
        {
            // whoever still waits for a verdict hears that the turn is over
            let mut st = self.shared.state.lock().unwrap();
            st.waiting.clear();
            st.withdrawing.clear();
            st.closed = true;
        }
        let _ = self.shared.tx.send(Out::Close);
    }
}

/// `run_attempt`'s hook: the events the steering side makes of one stdout line
/// (the acknowledgment of a steer), added to what the line parsed to.
pub fn with_steering(steering: Option<&Steering>, line: &str, mut evs: Vec<StreamEvent>) -> Vec<StreamEvent> {
    if let Some(s) = steering {
        evs.extend(s.on_line(line));
    }
    evs
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Profile, Session};
    use std::path::{Path, PathBuf};

    fn parse(line: &str) -> Value {
        serde_json::from_str(line).unwrap()
    }

    /// what the writer would have sent, in order (a `Close` shows as None)
    fn drain(rx: &mut UnboundedReceiver<Out>) -> Vec<Option<Value>> {
        let mut out = Vec::new();
        while let Ok(m) = rx.try_recv() {
            out.push(match m {
                Out::Line(s) => Some(parse(&s)),
                Out::Close => None,
            });
        }
        out
    }

    /// until the writer holds a line (`steer` runs on another thread)
    fn wait_line(rx: &mut UnboundedReceiver<Out>) -> Value {
        for _ in 0..300 {
            if let Ok(Out::Line(s)) = rx.try_recv() {
                return parse(&s);
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("nothing was written");
    }

    /// a live turn for `session` whose first prompt the CLI has not acknowledged yet
    fn start(session: &str, ack: u64) -> (Steering, UnboundedReceiver<Out>, String) {
        let (tx, mut rx) = unbounded_channel();
        let s = Steering::with_sender(session, tx, "fix the bug", Duration::from_millis(ack), Duration::from_secs(3));
        let first = drain(&mut rx).remove(0).unwrap();
        let uuid = first["uuid"].as_str().unwrap().to_string();
        (s, rx, uuid)
    }

    fn frame(kind: &str, uuid: &str, state: &str) -> String {
        json!({"type": kind, "command_uuid": uuid, "state": state}).to_string()
    }

    #[test]
    fn user_lines_are_one_valid_line_whatever_the_text() {
        for text in [
            "plain",
            "two\nlines\r\nand a tab\t",
            "quotes \" and backslash \\ and {\"json\": true}",
            "çay ☕ 日本語 and an emoji 🙂",
            "line\u{2028}separator\u{2029}paragraph\u{85}next-line",
            "-- starts like a flag",
        ] {
            for steer in [false, true] {
                let line = user_line(text, "u-1", steer);
                assert!(!line.contains(['\n', '\r', '\u{2028}', '\u{2029}']), "one line: {line:?}");
                let v = parse(&line);
                assert_eq!(v["type"], "user");
                assert_eq!(v["message"]["role"], "user", "a missing role kills the CLI");
                assert_eq!(v["message"]["content"][0]["type"], "text");
                assert_eq!(v["message"]["content"][0]["text"], text, "the text survives exactly");
                assert_eq!(v["uuid"], "u-1");
                assert_eq!(v.get("priority").and_then(Value::as_str), steer.then_some("next"));
            }
        }
        // the first prompt asks for nothing special; only a steer says `next`
        assert!(parse(&user_line("go", "u", false)).get("priority").is_none());
    }

    #[test]
    fn the_first_prompt_goes_in_first_and_a_steer_needs_the_cli_to_report() {
        let (s, mut rx, first) = start("cs-first", 200);
        let _ = drain(&mut rx);
        assert!(has("cs-first"));
        // nothing was acknowledged yet: no steer, nothing written
        assert!(steer("cs-first", "go left").unwrap_err().contains("hasn't started"));
        assert!(drain(&mut rx).is_empty());
        // the CLI queues the first prompt: it reports lifecycle, steering opens
        assert!(s.on_line(&frame("command_lifecycle", &first, "queued")).is_empty());
        let h = std::thread::spawn(|| steer("cs-first", "  make it shorter \n"));
        let sent = wait_line(&mut rx);
        assert_eq!(sent["message"]["content"][0]["text"], "make it shorter", "trimmed");
        assert_eq!(sent["priority"], "next");
        let uuid = sent["uuid"].as_str().unwrap().to_string();
        assert_ne!(uuid, first);
        // the CLI says it queued it: the call returns and the chat gets the row
        let ev = s.on_line(&frame("command_lifecycle", &uuid, "queued"));
        assert!(matches!(ev.as_slice(), [StreamEvent::Steered { text }] if text == "make it shorter"), "{ev:?}");
        h.join().unwrap().unwrap();
        // the rest of its life changes nothing
        assert!(s.on_line(&frame("command_lifecycle", &uuid, "started")).is_empty());
        assert!(s.on_line(&frame("command_lifecycle", &uuid, "completed")).is_empty());
        drop(s);
        assert!(!has("cs-first"), "the turn's end takes the session out");
        assert!(steer("cs-first", "late").unwrap_err().contains("didn't start in live-steering mode"));
    }

    #[test]
    fn what_cannot_be_steered_is_refused_before_anything_is_written() {
        let (s, mut rx, first) = start("cs-refuse", 200);
        s.on_line(&frame("command_lifecycle", &first, "queued"));
        let _ = drain(&mut rx);
        assert!(steer("cs-refuse", "   ").is_err(), "nothing to send");
        // the CLI would run it as a command after the turn: leave it queued
        assert!(steer("cs-refuse", "/compact").unwrap_err().contains("starts with /"));
        assert!(steer("cs-nobody", "go").unwrap_err().contains("didn't start in live-steering mode"));
        assert!(drain(&mut rx).is_empty());
        // a refusal by the CLI comes back as the reason, no row
        let h = std::thread::spawn(|| steer("cs-refuse", "again"));
        let uuid = wait_line(&mut rx)["uuid"].as_str().unwrap().to_string();
        let ev = s.on_line(&frame("command_lifecycle", &uuid, "refused"));
        assert!(ev.is_empty());
        assert!(h.join().unwrap().unwrap_err().contains("refused"));
    }

    #[test]
    fn the_result_closes_stdin_and_nothing_joins_after_it() {
        let (s, mut rx, first) = start("cs-result", 200);
        s.on_line(&frame("command_lifecycle", &first, "queued"));
        let _ = drain(&mut rx);
        // the stream's own lines don't count, a text that only mentions the words neither
        assert!(s.on_line(r#"{"type":"stream_event","event":{"type":"content_block_delta"}}"#).is_empty());
        assert!(s.on_line(r#"{"type":"assistant","message":{"content":[{"type":"text","text":"a command_lifecycle \"result\""}]}}"#).is_empty());
        assert!(drain(&mut rx).is_empty(), "still open");
        s.on_line(r#"{"type":"result","subtype":"success","is_error":false,"num_turns":2}"#);
        assert_eq!(drain(&mut rx), vec![None], "stdin is closed once");
        s.on_line(r#"{"type":"result","subtype":"success"}"#);
        assert!(drain(&mut rx).is_empty(), "a follow-up turn's result doesn't close it again");
        assert!(steer("cs-result", "too late").unwrap_err().contains("finishing"));
        assert!(drain(&mut rx).is_empty(), "nothing is written after the close");
    }

    #[test]
    fn a_turn_that_ends_answers_the_steers_that_wait() {
        let (s, mut rx, first) = start("cs-end", 5_000);
        s.on_line(&frame("command_lifecycle", &first, "queued"));
        let _ = drain(&mut rx);
        let h = std::thread::spawn(|| steer("cs-end", "are you there"));
        wait_line(&mut rx);
        drop(s);
        assert_eq!(h.join().unwrap().unwrap_err(), ENDED);
    }

    #[test]
    fn a_dead_pipe_is_an_ended_turn() {
        let (s, rx, first) = start("cs-dead", 200);
        s.on_line(&frame("command_lifecycle", &first, "queued"));
        drop(rx); // the writer gave up: the CLI is gone
        assert_eq!(steer("cs-dead", "hello?").unwrap_err(), ENDED);
        assert!(s.shared.state.lock().unwrap().waiting.is_empty(), "nothing is left waiting");
    }

    #[test]
    fn no_word_from_the_cli_takes_the_message_back() {
        let (s, mut rx, first) = start("cs-silent", 80);
        s.on_line(&frame("command_lifecycle", &first, "queued"));
        let _ = drain(&mut rx);
        let h = std::thread::spawn(|| steer("cs-silent", "hello"));
        let sent = wait_line(&mut rx);
        let uuid = sent["uuid"].as_str().unwrap().to_string();
        // no `queued` frame: the message is withdrawn by its uuid
        let cancel = wait_line(&mut rx);
        assert_eq!(cancel["type"], "control_request");
        assert_eq!(cancel["request"]["subtype"], "cancel_async_message");
        assert_eq!(cancel["request"]["message_uuid"], uuid.as_str());
        let rid = cancel["request_id"].as_str().unwrap();
        // still queued → gone; the chat keeps it
        let ev = s.on_line(&json!({"type":"control_response","response":{"subtype":"success","request_id":rid,"response":{"cancelled":true}}}).to_string());
        assert!(ev.is_empty());
        assert!(h.join().unwrap().unwrap_err().contains("stays queued"));
        // a `queued` frame of the withdrawn message (it can't come, but) makes no row
        assert!(s.on_line(&frame("command_lifecycle", &uuid, "queued")).is_empty());
    }

    #[test]
    fn a_message_the_cli_already_took_is_in_even_without_its_acknowledgment() {
        let (s, mut rx, first) = start("cs-taken", 80);
        s.on_line(&frame("command_lifecycle", &first, "queued"));
        let _ = drain(&mut rx);
        let h = std::thread::spawn(|| steer("cs-taken", "already read"));
        wait_line(&mut rx);
        let cancel = wait_line(&mut rx);
        let rid = cancel["request_id"].as_str().unwrap();
        // not in the queue any more: it was consumed → in, and the row shows
        let ev = s.on_line(&json!({"type":"control_response","response":{"subtype":"success","request_id":rid,"response":{"cancelled":false}}}).to_string());
        assert!(matches!(ev.as_slice(), [StreamEvent::Steered { text }] if text == "already read"), "{ev:?}");
        h.join().unwrap().unwrap();
        // an error answer or silence leaves it queued in the chat
        let h = std::thread::spawn(|| steer("cs-taken", "second"));
        wait_line(&mut rx);
        let cancel = wait_line(&mut rx);
        let rid = cancel["request_id"].as_str().unwrap();
        assert!(s.on_line(&json!({"type":"control_response","response":{"subtype":"error","request_id":rid,"error":"no"}}).to_string()).is_empty());
        assert!(h.join().unwrap().unwrap_err().contains("stays queued"));
    }

    #[test]
    fn a_cli_that_never_reports_is_told_so_after_a_while() {
        let (s, _rx, _first) = start("cs-old", 50);
        let shared = LIVE.lock().unwrap().get("cs-old").cloned().unwrap();
        assert!(shared.steer("x").unwrap_err().contains("hasn't started"));
        // pretend the process is old: a minute without a word about the first prompt
        let old = Shared {
            tx: shared.tx.clone(),
            first: shared.first.clone(),
            since: Instant::now() - Duration::from_secs(60),
            state: Mutex::new(State::default()),
            ack_wait: Duration::from_millis(50),
            cancel_wait: Duration::from_millis(50),
        };
        assert!(old.steer("x").unwrap_err().contains("hasn't acknowledged this turn's first message"));
        drop(s);
    }

    /// the argv of both paths; the default one must never change by itself
    #[test]
    fn claude_argv_is_pinned_for_both_paths_and_other_providers_ignore_the_mode() {
        let profile = |provider: &str| -> Profile {
            serde_json::from_value(json!({"id": "p", "provider": provider, "label": "t", "home_dir": "/tmp/renviel-steer-home", "account_hint": null, "created_at": 0})).unwrap()
        };
        // an empty folder of its own: an untrusted one holding a Claude skills
        // folder anywhere below (folder_trust.rs) changes the argv
        let work = std::env::temp_dir().join(format!("renviel-steer-argv-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&work);
        std::fs::create_dir_all(&work).unwrap();
        let session: Session = serde_json::from_value(json!({
            "id": "s", "title": "t", "workdir": work, "profile_id": "p", "cli_session_id": null,
            "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0,
        }))
        .unwrap();
        let mut resumed = session.clone();
        resumed.cli_session_id = Some("c-1".into());
        let args = |c: &tokio::process::Command| -> Vec<String> { c.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect() };
        let bin = Path::new("/bin/true");
        let settings = Settings::default();
        assert!(!settings.claude_live_steer, "off by default");
        let claude = profile("claude");

        // the default path: byte for byte what it was
        let default = args(&crate::engine::build_command(bin, &claude, &session, &settings, "fix the bug", &[]));
        assert_eq!(
            default,
            ["-p", "fix the bug", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", "acceptEdits"]
        );
        let default_resumed = args(&crate::engine::build_command(bin, &claude, &resumed, &settings, "go", &[]));
        assert_eq!(
            default_resumed,
            ["-p", "go", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--resume", "c-1", "--permission-mode", "acceptEdits"]
        );
        // the setting alone changes nothing: only the runner's explicit choice does
        let mut on = settings.clone();
        on.claude_live_steer = true;
        assert_eq!(args(&crate::engine::build_command(bin, &claude, &session, &on, "fix the bug", &[])), default);

        // the live path: no positional prompt anywhere, stdin carries it
        let live = args(&crate::engine::build_command_in(bin, &claude, &session, &settings, "fix the bug", &[], true));
        assert_eq!(
            live,
            ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--input-format", "stream-json", "--permission-mode", "acceptEdits"]
        );
        assert!(!live.iter().any(|a| a.contains("fix the bug")), "the prompt never rides argv in this mode");
        let live_resumed = args(&crate::engine::build_command_in(bin, &claude, &resumed, &settings, "-- looks like a flag", &[], true));
        assert_eq!(
            live_resumed,
            ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--input-format", "stream-json", "--resume", "c-1", "--permission-mode", "acceptEdits"]
        );
        // every other flag of the default path is still there on the live one
        let mut fancy = session.clone();
        fancy.extra_dirs = vec!["/tmp/extra".into()];
        fancy.model = Some("sonnet".into());
        fancy.cli_session_id = Some("c-2".into());
        fancy.fork_pending = true;
        let mut ask = settings.clone();
        ask.permissions.insert("claude".into(), "bypassPermissions".into());
        let d = args(&crate::engine::build_command(bin, &claude, &fancy, &ask, "go", &[]));
        let l = args(&crate::engine::build_command_in(bin, &claude, &fancy, &ask, "go", &[], true));
        let without: Vec<&String> = d.iter().filter(|a| a.as_str() != "go").collect();
        let live_rest: Vec<&String> = l.iter().filter(|a| !matches!(a.as_str(), "--input-format")).collect();
        for a in &without {
            assert!(live_rest.contains(a), "{a} is missing from the live argv {l:?}");
        }
        assert_eq!(l.iter().filter(|a| a.as_str() == "stream-json").count(), d.iter().filter(|a| a.as_str() == "stream-json").count() + 1);

        // no other provider reads the mode
        for p in ["codex", "opencode", "copilot", "grok", "pi"] {
            let prof = profile(p);
            let a = args(&crate::engine::build_command(bin, &prof, &session, &settings, "same prompt", &[]));
            let b = args(&crate::engine::build_command_in(bin, &prof, &session, &settings, "same prompt", &[], true));
            assert_eq!(a, b, "{p}");
            // (OpenCode always reads it from stdin)
            assert_eq!(a.iter().any(|x| x.contains("same prompt")), p != "opencode", "{p}: still on argv");
        }
        // and the pure decision
        assert!(!enabled(Provider::Claude, &settings));
        assert!(enabled(Provider::Claude, &on));
        assert!(!enabled(Provider::Codex, &on));
    }

    /// "Ask" names its mode on both paths: claude 2.1.289 starts a flagless -p
    /// turn in `auto`, which never reaches the approval endpoint (probed
    /// 2026-10-10 with probe-claude-steer.py; 2.1.278 started in `default`).
    #[test]
    fn claude_ask_names_its_permission_mode() {
        // an empty folder of its own: an untrusted one holding a Claude skills
        // folder anywhere below (folder_trust.rs) changes the argv
        let work = std::env::temp_dir().join(format!("renviel-steer-ask-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&work);
        std::fs::create_dir_all(&work).unwrap();
        let session: Session = serde_json::from_value(json!({
            "id": "s", "title": "t", "workdir": work, "profile_id": "p", "cli_session_id": null,
            "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0,
        }))
        .unwrap();
        let claude: Profile = serde_json::from_value(json!({"id": "p", "provider": "claude", "label": "t", "home_dir": "/tmp/h", "account_hint": null, "created_at": 0})).unwrap();
        let mut settings = Settings::default();
        settings.permissions.insert("claude".into(), "default".into());
        let bin = Path::new("/bin/true");
        for live in [false, true] {
            let a: Vec<String> = crate::engine::build_command_in(bin, &claude, &session, &settings, "go", &[], live)
                .as_std()
                .get_args()
                .map(|a| a.to_string_lossy().into_owned())
                .collect();
            let at = a.iter().position(|x| x == "--permission-mode").unwrap_or_else(|| panic!("no mode in {a:?}"));
            assert_eq!(a[at + 1], "manual", "{a:?}");
        }
    }

    /// What the real-binary tests share: the real CLI, the fake Anthropic server
    /// (scripts/fake-anthropic.py, which logs every request) and a throwaway home.
    struct Real {
        base: String,
        log: String,
        bin: PathBuf,
        root: PathBuf,
        cfg: PathBuf,
        work: PathBuf,
        profile: Profile,
        session: Session,
    }

    fn real(tag: &str) -> Real {
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let log = std::env::var("RENVIEL_FAKE_ANTHROPIC_LOG").expect("RENVIEL_FAKE_ANTHROPIC_LOG");
        let bin = PathBuf::from(std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN"));
        let root = std::env::temp_dir().join(format!("renviel-real-steer-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (cfg, work) = (root.join("config"), root.join("work"));
        std::fs::create_dir_all(&cfg).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let profile: Profile = serde_json::from_value(json!({"id": "p", "provider": "claude", "label": "t", "home_dir": cfg, "account_hint": null, "created_at": 0})).unwrap();
        let session: Session = serde_json::from_value(json!({
            "id": "s", "title": "t", "workdir": work, "profile_id": "p", "cli_session_id": null,
            "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0,
        }))
        .unwrap();
        Real { base, log, bin, root, cfg, work, profile, session }
    }

    impl Real {
        /// The engine's live-steering command, pointed at the fake server. `ask`:
        /// Renviel's own approval endpoint answers the CLI's permission prompts
        /// (claude_approvals.rs, "Ask") for that session; else Bash is allowed.
        fn command(&self, ask: Option<&str>) -> tokio::process::Command {
            let mut settings = Settings::default();
            if ask.is_some() {
                // "Ask": `--permission-mode manual`, the CLI's prompts go to the endpoint (acceptEdits would allow a `touch`)
                settings.permissions.insert("claude".into(), "default".into());
            }
            let mut cmd = crate::engine::build_command_in(&self.bin, &self.profile, &self.session, &settings, "", &[], true);
            // the engine already set the pipes, the process group and kill_on_drop
            cmd.env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("HOME", &self.root)
                .env("CLAUDE_CONFIG_DIR", &self.cfg)
                .env("ANTHROPIC_BASE_URL", &self.base)
                .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .current_dir(&self.work)
                .stderr(std::process::Stdio::null());
            match ask {
                Some(key) => crate::claude_approvals::attach_inner(None, key, &mut cmd, Vec::new()).expect("the approval endpoint attaches"),
                None => {
                    cmd.arg("--allowedTools").arg("Bash");
                }
            }
            cmd
        }

        /// the model got `text` as a mid-turn message in a request of its turn
        fn model_saw_steer(&self, text: &str) -> bool {
            let logged = std::fs::read_to_string(&self.log).unwrap_or_default();
            logged.lines().any(|l| l.contains("The user sent a new message while you were working") && l.contains(text))
        }
    }

    /// Reads the CLI's stdout to its end the way `run_attempt` does (parse, then
    /// the steering hook): the events and the number of `result` lines.
    async fn read_all(child: &mut tokio::process::Child, steering: &Steering, mut each: impl FnMut(&str)) -> (Vec<StreamEvent>, usize) {
        use tokio::io::AsyncBufReadExt;
        let mut lines = tokio::io::BufReader::new(child.stdout.take().unwrap()).lines();
        let (mut events, mut results) = (Vec::new(), 0);
        while let Some(line) = tokio::time::timeout(Duration::from_secs(60), lines.next_line()).await.expect("claude went quiet").unwrap() {
            if line.contains("\"type\":\"result\"") {
                results += 1;
            }
            each(&line);
            events.extend(with_steering(Some(steering), &line, crate::engine::parse_event(Provider::Claude, &line)));
        }
        (events, results)
    }

    /// `steer`, trying again while the turn hasn't started (what a person's second click does)
    fn steer_when_started(key: &str, text: &str) -> Result<(), String> {
        for _ in 0..200 {
            match steer(key, text) {
                Err(e) if e.contains("hasn't started") => std::thread::sleep(Duration::from_millis(50)),
                other => return other,
            }
        }
        Err("never started".into())
    }

    /// The real `claude -p --input-format stream-json` with the fake Anthropic
    /// server: a steer written while a tool call runs is acknowledged, shows as
    /// `Steered`, reaches the model's NEXT request of the same turn, the turn has
    /// one `result` and the process exits 0 once stdin closed; a cancelled run
    /// ends too. Offline (the fake server answers; run the test binary under
    /// `sandbox-exec` with `(deny network-outbound)` except localhost):
    ///   python3 src-tauri/scripts/fake-anthropic.py 18961 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18961 RENVIEL_FAKE_ANTHROPIC_LOG=<log> \
    ///   RENVIEL_CLAUDE_BIN=<claude> cargo test real_claude_takes -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_takes_a_steer_into_the_running_turn() {
        let real = real("fold");
        let marker = format!("STEER-REAL-{}", std::process::id());
        let text = format!("make it {marker}");
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            // a turn the model fills with a 3 s tool call
            let key = "t-real-steer";
            let mut child = real.command(None).spawn().expect("claude starts");
            let steering = Steering::start(key, child.stdin.take().unwrap(), "go RUN:[sleep 3]");
            let mut pending = None;
            let (events, results) = read_all(&mut child, &steering, |line| {
                // the person types while the tool call runs
                if pending.is_none() && line.contains("\"tool_use\"") {
                    let text = text.clone();
                    pending = Some(std::thread::spawn(move || steer_when_started(key, &text)));
                }
            })
            .await;
            assert!(pending.expect("a tool call to steer under").join().unwrap().is_ok(), "the CLI acknowledged the steer");
            assert!(events.iter().any(|e| matches!(e, StreamEvent::Steered { text: t } if *t == text)), "the chat gets the row: {events:?}");
            assert_eq!(results, 1, "the steer was folded into the running turn: one result");
            let status = tokio::time::timeout(Duration::from_secs(10), child.wait()).await.expect("exits once stdin closed").unwrap();
            assert!(status.success(), "{status:?}");
            assert!(events.iter().any(|e| matches!(e, StreamEvent::Text { text } if text.contains("All done"))), "{events:?}");
            assert!(real.model_saw_steer(&marker), "the model's next request of the same turn carries the steering text");
            drop(steering);
            assert!(!has(key));

            // a cancelled run: SIGTERM to the group ends it with stdin open
            let key = "t-real-cancel";
            let mut child = real.command(None).spawn().expect("claude starts");
            let steering = Steering::start(key, child.stdin.take().unwrap(), "go RUN:[sleep 30]");
            let mut lines = {
                use tokio::io::AsyncBufReadExt;
                tokio::io::BufReader::new(child.stdout.take().unwrap()).lines()
            };
            while let Some(line) = tokio::time::timeout(Duration::from_secs(60), lines.next_line()).await.expect("claude went quiet").unwrap() {
                steering.on_line(&line);
                if line.contains("\"tool_use\"") {
                    break;
                }
            }
            #[cfg(unix)]
            {
                let pid = child.id().unwrap();
                let _ = std::process::Command::new("kill").args(["-TERM", &format!("-{pid}")]).status();
            }
            #[cfg(not(unix))]
            child.start_kill().unwrap();
            let status = tokio::time::timeout(Duration::from_secs(10), child.wait()).await.expect("a cancelled run ends").unwrap();
            assert!(!status.success());
            drop(lines);
            drop(steering);
            assert!(steer(key, "after the cancel").is_err());
        });
        let _ = std::fs::remove_dir_all(&real.root);
    }

    /// A message that arrives once the model's last request has begun (its final
    /// answer is streaming) can't be folded in: the CLI runs it as a follow-up turn
    /// — even though stdin was closed at the first `result`. Two results, the
    /// message answered, the process still exits 0.
    #[test]
    #[ignore]
    fn real_claude_runs_a_late_steer_as_a_follow_up_turn() {
        let real = real("late");
        let marker = format!("STEER-LATE-{}", std::process::id());
        let text = format!("and also {marker}");
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let key = "t-real-late";
            let mut child = real.command(None).spawn().expect("claude starts");
            let prompt = "go PACE:[400] SAY:[this is a rather long answer that streams out slowly chunk by chunk so there is time to type]";
            let steering = Steering::start(key, child.stdin.take().unwrap(), prompt);
            let mut pending = None;
            let (events, results) = read_all(&mut child, &steering, |line| {
                // typed while the final answer streams
                if pending.is_none() && line.contains("\"text_delta\"") {
                    let text = text.clone();
                    pending = Some(std::thread::spawn(move || steer_when_started(key, &text)));
                }
            })
            .await;
            assert!(pending.expect("an answer to steer under").join().unwrap().is_ok(), "acknowledged all the same");
            assert!(events.iter().any(|e| matches!(e, StreamEvent::Steered { text: t } if *t == text)), "{events:?}");
            assert_eq!(results, 2, "the message got a turn of its own");
            assert!(tokio::time::timeout(Duration::from_secs(10), child.wait()).await.expect("exits").unwrap().success());
            let said = |needle: &str| events.iter().any(|e| matches!(e, StreamEvent::Text { text } if text.contains(needle)));
            assert!(said("rather long answer") && said(&format!("Fake model reply to: {text}")), "both turns answered: {events:?}");
            assert!(!real.model_saw_steer(&marker), "it was not a mid-turn note: a user message of a new turn");
            drop(steering);
        });
        let _ = std::fs::remove_dir_all(&real.root);
    }

    /// "Ask" and live steering together, with Renviel's own approval endpoint
    /// (claude_approvals.rs) answering the CLI's permission prompt: a steer
    /// written while the card WAITS is queued at once, and the model gets it
    /// after the approved command ran, in the same turn.
    #[test]
    #[ignore]
    fn real_claude_takes_a_steer_while_an_approval_card_waits() {
        let real = real("ask");
        let marker = format!("STEER-ASK-{}", std::process::id());
        let text = format!("make it {marker}");
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let key = "t-real-ask";
            let mut child = real.command(Some(key)).spawn().expect("claude starts");
            let steering = Steering::start(key, child.stdin.take().unwrap(), "go RUN:[touch asked-steer.txt]");
            // the person's side: the card shows up, they steer under it, then allow it
            let person = {
                let text = text.clone();
                std::thread::spawn(move || {
                    let mut card = None;
                    for _ in 0..400 {
                        if let Some(StreamEvent::Approval { id, kind, title, .. }) = crate::claude_approvals::pending_cards(key).first().cloned() {
                            card = Some((id, kind, title));
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    let (id, kind, title) = card.expect("the CLI asked through the endpoint");
                    assert_eq!((kind.as_str(), title.as_str()), ("command", "touch asked-steer.txt"));
                    let steered = steer_when_started(key, &text);
                    crate::claude_approvals::answer(key, &id, "accept").unwrap();
                    steered
                })
            };
            let (events, results) = read_all(&mut child, &steering, |_| {}).await;
            assert!(person.join().unwrap().is_ok(), "the steer was acknowledged while the card waited");
            assert!(events.iter().any(|e| matches!(e, StreamEvent::Steered { text: t } if *t == text)), "{events:?}");
            assert_eq!(results, 1, "one turn, one result");
            assert!(tokio::time::timeout(Duration::from_secs(10), child.wait()).await.expect("exits once stdin closed").unwrap().success());
            assert!(real.work.join("asked-steer.txt").exists(), "the allowed command ran");
            assert!(real.model_saw_steer(&marker), "the model got the steer after the command, in the same turn");
            drop(steering);
            crate::claude_approvals::unregister(key);
        });
        let _ = std::fs::remove_dir_all(&real.root);
    }
}
