//! Claude Code's `system` messages beyond `init` (read from claude 2.1.289
//! against `scripts/fake-anthropic.py`, the lines in the tests are trimmed
//! captures): background tasks, the CLI's phase, context compaction, API
//! retries and refused tool calls.
//!
//! In `claude -p` the process stays open after the `result` while background
//! work runs (a command started with `run_in_background`, a backgrounded
//! subagent, a watch): the model has answered, yet the turn looks stuck. The
//! messages here let the chat say what it waits for.
//!
//! * `task_started {task_id, tool_use_id, description, task_type, is_backgrounded,
//!   [owned_by_subagent]}`, `task_progress {task_id, description, last_tool_name,
//!   usage}`, `task_updated {task_id, patch {status, end_time}}`,
//!   `task_notification {task_id, status, summary, output_file}` and
//!   `background_tasks_changed {tasks: [{task_id, task_type, description}]}` (the
//!   whole list of what runs). A subagent's own Bash calls come as
//!   `task_started` with `owned_by_subagent: true` / `is_backgrounded: false`
//!   and end at once: the steps already list them, so they are not rows here.
//! * A `Task` / `Agent` call that runs in the background gets its tool result
//!   AT ONCE ("Async agent launched successfully"): the call is not done then.
//!   Its `task_started` carries the call's `tool_use_id`; the end is the
//!   `task_notification`. [`Tracker`] ties the two, so the agents card ends
//!   a subagent when it ends, not when it was launched.
//! * `status {status: "requesting" | "compacting" | null, [compact_result]}`,
//!   `compact_boundary {compact_metadata {trigger, pre_tokens, post_tokens…}}`,
//!   `api_retry {attempt, max_retries, retry_delay_ms, error_status, error}` and
//!   `permission_denied {tool_name, tool_use_id, message}`.

use crate::model::StreamEvent;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

/// "running" | "completed" | "failed" | "stopped" for the CLI's task status words
/// (completed / failed are what the CLI prints; killed / stopped / cancelled
/// are the ways a task is ended by hand).
pub fn normalise_status(s: &str) -> Option<&'static str> {
    match s.to_ascii_lowercase().as_str() {
        "running" | "pending" | "in_progress" | "started" => Some("running"),
        "completed" | "complete" | "done" | "success" | "succeeded" => Some("completed"),
        "failed" | "error" | "errored" => Some("failed"),
        "stopped" | "killed" | "cancelled" | "canceled" | "terminated" | "aborted" => Some("stopped"),
        _ => None,
    }
}

pub fn is_terminal(status: &str) -> bool {
    matches!(status, "completed" | "failed" | "stopped")
}

/// 1234 → "1.2k", 1_500_000 → "1.5M"
pub fn fmt_tokens(n: u64) -> String {
    let trim = |s: String| s.replace(".0", "");
    match n {
        0..=999 => n.to_string(),
        1_000..=999_999 => format!("{}k", trim(format!("{:.1}", n as f64 / 1000.0))),
        _ => format!("{}M", trim(format!("{:.1}", n as f64 / 1_000_000.0))),
    }
}

/// A `system` line other than `init` → events (none for subtypes not read here).
pub fn parse_system(v: &Value) -> Vec<StreamEvent> {
    let Some(sub) = text(v, "subtype") else { return Vec::new() };
    match sub {
        "task_started" => {
            // a subagent's own call, or a foreground one: a step, not a row
            if v.get("owned_by_subagent").and_then(Value::as_bool) == Some(true)
                || v.get("is_backgrounded").and_then(Value::as_bool) == Some(false)
            {
                return Vec::new();
            }
            let Some(id) = text(v, "task_id") else { return Vec::new() };
            vec![StreamEvent::Task {
                id: id.to_string(),
                tool_use_id: text(v, "tool_use_id").map(String::from),
                kind: text(v, "task_type").map(String::from),
                description: text(v, "description").map(|d| crate::engine::one_line(d, 140)),
                status: Some("running".into()),
                summary: None,
                output_file: None,
                step: None,
                started: true,
            }]
        }
        "task_progress" => {
            let Some(id) = text(v, "task_id") else { return Vec::new() };
            vec![StreamEvent::Task {
                id: id.to_string(),
                tool_use_id: text(v, "tool_use_id").map(String::from),
                kind: None,
                description: None,
                status: None,
                summary: text(v, "summary").map(|s| crate::engine::one_line(s, 160)),
                output_file: None,
                // "Running <what its last tool did>"
                step: text(v, "description").map(|d| crate::engine::one_line(d, 120)),
                started: false,
            }]
        }
        "task_updated" => {
            let Some(id) = text(v, "task_id") else { return Vec::new() };
            let patch = v.get("patch");
            let status = patch.and_then(|p| text(p, "status")).and_then(normalise_status);
            let description = patch.and_then(|p| text(p, "description")).map(|d| crate::engine::one_line(d, 140));
            if status.is_none() && description.is_none() {
                return Vec::new();
            }
            vec![StreamEvent::Task {
                id: id.to_string(),
                tool_use_id: None,
                kind: None,
                description,
                status: status.map(String::from),
                summary: None,
                output_file: None,
                step: None,
                started: false,
            }]
        }
        "task_notification" => {
            let Some(id) = text(v, "task_id") else { return Vec::new() };
            vec![StreamEvent::Task {
                id: id.to_string(),
                tool_use_id: text(v, "tool_use_id").map(String::from),
                kind: None,
                description: None,
                status: text(v, "status").and_then(normalise_status).map(String::from),
                summary: text(v, "summary").map(|s| crate::engine::one_line(s, 160)),
                output_file: text(v, "output_file").map(String::from),
                step: None,
                started: false,
            }]
        }
        "background_tasks_changed" => {
            let ids = v
                .get("tasks")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|t| text(t, "task_id").map(String::from))
                .collect();
            vec![StreamEvent::TasksChanged { ids }]
        }
        "status" => {
            // `null` = back from a phase; after a compaction `compact_result` says how it went
            let mut out = vec![StreamEvent::Status { status: text(v, "status").unwrap_or("").to_string() }];
            if let Some(r) = text(v, "compact_result").filter(|r| *r != "success") {
                let why = text(v, "compact_error").unwrap_or(r);
                out.push(StreamEvent::Notice {
                    message: format!("Compacting the context didn't work ({})", crate::engine::one_line(why, 120)),
                    detail: Some(json!({"code": "compact_failed", "reason": crate::engine::one_line(why, 120)}).to_string()),
                });
            }
            out
        }
        "compact_boundary" => {
            let meta = v.get("compact_metadata");
            let pre = meta.and_then(|m| m.get("pre_tokens")).and_then(Value::as_u64);
            let post = meta.and_then(|m| m.get("post_tokens")).and_then(Value::as_u64);
            let trigger = meta.and_then(|m| text(m, "trigger")).unwrap_or("manual");
            let message = match pre {
                Some(n) => format!("Context compacted ({} tokens before)", fmt_tokens(n)),
                None => "Context compacted".to_string(),
            };
            vec![StreamEvent::Notice {
                message,
                detail: Some(json!({"code": "compact", "pre_tokens": pre, "post_tokens": post, "trigger": trigger}).to_string()),
            }]
        }
        "api_retry" => {
            let n = |k: &str| v.get(k).and_then(Value::as_u64).unwrap_or(0);
            vec![StreamEvent::Retry {
                attempt: n("attempt") as u32,
                max: n("max_retries") as u32,
                delay_ms: n("retry_delay_ms"),
                status: v.get("error_status").and_then(Value::as_u64).and_then(|s| u16::try_from(s).ok()),
                reason: text(v, "error").unwrap_or("").to_string(),
            }]
        }
        // `--fallback-model` took over (the chosen model was overloaded):
        // `{trigger, original_model, fallback_model, content}`, seen on 2.1.325
        "model_fallback" => {
            let from = text(v, "original_model").unwrap_or("");
            let to = text(v, "fallback_model").unwrap_or("");
            let message = text(v, "content")
                .map(|c| crate::engine::one_line(c, 160))
                .unwrap_or_else(|| format!("Switched to {to} because {from} was busy"));
            vec![StreamEvent::Notice {
                message,
                detail: Some(json!({"code": "model_fallback", "from": crate::engine::one_line(from, 80), "to": crate::engine::one_line(to, 80)}).to_string()),
            }]
        }
        "permission_denied" => vec![StreamEvent::Denied {
            id: text(v, "tool_use_id").map(String::from),
            tool: text(v, "tool_name").unwrap_or("A tool").to_string(),
            reason: text(v, "message").or_else(|| text(v, "decision_reason")).unwrap_or("").to_string(),
        }],
        _ => Vec::new(),
    }
}

/// What the runner knows about a turn's background work. Fed with the task
/// events of one attempt; answers with what the chat should be told.
#[derive(Default)]
pub struct Tracker {
    /// the ids the CLI says are running (the last full list, plus starts)
    running: HashSet<String>,
    /// task id → the `tool_use_id` of the subagent call it runs (the agents
    /// card shows those, not this card)
    agents: HashMap<String, String>,
    /// the tool calls whose launch result came back at once while the agent runs on
    async_calls: HashSet<String>,
    /// task ids that have a row in the card
    shown: HashSet<String>,
    /// the model has given its `result` and has not started again
    idle: bool,
    /// what the chat was last told: waiting?, how many
    told: (bool, u32),
}

impl Tracker {
    /// Every event of a Claude attempt, in order, before the runner handles it:
    /// what to emit in addition. Task events are consumed here (their rows come
    /// back from it); the model's `result` starts the wait, anything it does
    /// itself ends it.
    pub fn observe(&mut self, ev: &StreamEvent, subagents: &mut HashSet<String>) -> Vec<StreamEvent> {
        match ev {
            StreamEvent::Task { .. } | StreamEvent::TasksChanged { .. } => {
                let mut out = self.on_task(ev, subagents);
                out.extend(self.sync());
                out
            }
            StreamEvent::Done { .. } => self.on_result().into_iter().collect(),
            StreamEvent::Status { status } if status == "requesting" || status == "compacting" => {
                self.on_resume().into_iter().collect()
            }
            StreamEvent::Text { .. }
            | StreamEvent::TextDelta { .. }
            | StreamEvent::Reasoning { .. }
            | StreamEvent::ReasoningDelta { .. }
            | StreamEvent::Tool { .. }
            | StreamEvent::ToolStart { .. } => self.on_resume().into_iter().collect(),
            _ => Vec::new(),
        }
    }

    /// A task event. `subagents` = the Task / Agent tool calls started this
    /// attempt (the runner's set): a backgrounded one is ended HERE, so its
    /// own tool result is not taken for its end ([`Self::is_async_agent`]).
    /// Returns the events to show now.
    fn on_task(&mut self, ev: &StreamEvent, subagents: &mut HashSet<String>) -> Vec<StreamEvent> {
        match ev {
            StreamEvent::TasksChanged { ids } => {
                self.running = ids.iter().cloned().collect();
                Vec::new()
            }
            StreamEvent::Task { id, tool_use_id, kind, status, step, started, .. } => {
                if *started {
                    self.running.insert(id.clone());
                    let is_agent = kind.as_deref() == Some("local_agent");
                    match tool_use_id {
                        Some(tu) if is_agent && subagents.contains(tu) => {
                            self.agents.insert(id.clone(), tu.clone());
                            self.async_calls.insert(tu.clone());
                            return Vec::new();
                        }
                        _ => {}
                    }
                    self.shown.insert(id.clone());
                    return vec![ev.clone()];
                }
                let terminal = status.as_deref().is_some_and(is_terminal);
                if let Some(tu) = self.agents.get(id).cloned() {
                    let mut out = Vec::new();
                    if let Some(step) = step {
                        out.push(StreamEvent::SubagentStep { id: tu.clone(), step: step.clone() });
                    }
                    if terminal {
                        self.agents.remove(id);
                        self.running.remove(id);
                        subagents.remove(&tu);
                        self.async_calls.remove(&tu);
                        out.push(StreamEvent::SubagentDone { id: tu, ok: status.as_deref() == Some("completed") });
                    }
                    return out;
                }
                if self.shown.contains(id) {
                    if terminal {
                        self.running.remove(id);
                    }
                    return vec![ev.clone()];
                }
                // a subagent's own call or a foreground one: no row, and not waited for
                if terminal {
                    self.running.remove(id);
                }
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    /// The tool call `id` launched a background agent: its result is the
    /// launch, not the end.
    pub fn is_async_agent(&self, id: &str) -> bool {
        self.async_calls.contains(id)
    }

    /// The CLI's `result`: the model is done for now.
    fn on_result(&mut self) -> Option<StreamEvent> {
        self.idle = true;
        self.sync()
    }

    /// The model asked, wrote or ran a step again.
    fn on_resume(&mut self) -> Option<StreamEvent> {
        if !self.idle {
            return None;
        }
        self.idle = false;
        self.sync()
    }

    /// `BackgroundWait` when what the chat should show changed.
    fn sync(&mut self) -> Option<StreamEvent> {
        let now = (self.idle && !self.running.is_empty(), self.running.len() as u32);
        let changed = if now.0 || self.told.0 { now != self.told } else { false };
        if !changed {
            return None;
        }
        self.told = now;
        Some(StreamEvent::BackgroundWait { waiting: now.0, running: now.1 })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(line: &str) -> Vec<StreamEvent> {
        parse_system(&serde_json::from_str::<Value>(line).unwrap())
    }

    // lines captured from claude 2.1.289 against fake-anthropic.py, trimmed
    // (uuid / session_id dropped): `Bash` with run_in_background (`sleep 3`)
    const BG_STARTED: &str = r#"{"type":"system","subtype":"task_started","task_id":"budbuhbh3","tool_use_id":"toolu_fake0001","description":"wait","is_backgrounded":true,"task_type":"local_bash"}"#;
    const BG_CHANGED: &str = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"budbuhbh3","task_type":"local_bash","description":"wait"}]}"#;
    const BG_NONE: &str = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[]}"#;
    const BG_UPDATED: &str = r#"{"type":"system","subtype":"task_updated","task_id":"budbuhbh3","patch":{"status":"completed","end_time":1791678081867}}"#;
    const BG_NOTIFIED: &str = r#"{"type":"system","subtype":"task_notification","task_id":"budbuhbh3","tool_use_id":"toolu_fake0001","status":"completed","output_file":"/tmp/x/tasks/budbuhbh3.output","summary":"Background command \"wait\" completed (exit code 0)"}"#;
    // the same with `exit 3`
    const BG_FAILED_NOTIFIED: &str = r#"{"type":"system","subtype":"task_notification","task_id":"bs4mnjp3q","tool_use_id":"toolu_fake0009","status":"failed","output_file":"/tmp/x/tasks/bs4mnjp3q.output","summary":"Background command \"fails\" failed with exit code 3"}"#;
    // a `Task` call (subagent) that is backgrounded
    const AG_STARTED: &str = r#"{"type":"system","subtype":"task_started","task_id":"ad8f26de060d2dfdc","tool_use_id":"toolu_fake0003","description":"Slow subagent","subagent_type":"general-purpose","is_backgrounded":true,"spawn_depth":1,"task_type":"local_agent","prompt":"RUN:[sleep 6; echo one]"}"#;
    const AG_PROGRESS: &str = r#"{"type":"system","subtype":"task_progress","task_id":"ad8f26de060d2dfdc","tool_use_id":"toolu_fake0003","description":"Running Run probe command","subagent_type":"general-purpose","usage":{"total_tokens":127,"tool_uses":1,"duration_ms":120},"last_tool_name":"Bash"}"#;
    const AG_UPDATED: &str = r#"{"type":"system","subtype":"task_updated","task_id":"ad8f26de060d2dfdc","patch":{"status":"completed","end_time":1791678177564}}"#;
    const AG_NOTIFIED: &str = r#"{"type":"system","subtype":"task_notification","task_id":"ad8f26de060d2dfdc","tool_use_id":"toolu_fake0003","status":"completed","output_file":"/tmp/x/tasks/ad8f26de060d2dfdc.output","summary":"All done: one || two","usage":{"total_tokens":132,"tool_uses":2,"duration_ms":12349}}"#;
    // a subagent's own Bash call: started and ended at once, no row
    const INNER_STARTED: &str = r#"{"type":"system","subtype":"task_started","task_id":"bqrrzfvfk","owned_by_subagent":true,"tool_use_id":"toolu_fake0004","description":"Run probe command","is_backgrounded":false,"task_type":"local_bash"}"#;
    const INNER_NOTIFIED: &str = r#"{"type":"system","subtype":"task_notification","task_id":"bqrrzfvfk","tool_use_id":"toolu_fake0004","status":"completed","output_file":"","summary":"Run probe command"}"#;

    #[test]
    fn a_background_command_starts_a_row_and_its_notification_ends_it() {
        let e = parse(BG_STARTED);
        let [StreamEvent::Task { id, tool_use_id, kind, description, status, started: true, .. }] = e.as_slice() else { panic!("{e:?}") };
        assert_eq!((id.as_str(), tool_use_id.as_deref(), kind.as_deref()), ("budbuhbh3", Some("toolu_fake0001"), Some("local_bash")));
        assert_eq!((description.as_deref(), status.as_deref()), (Some("wait"), Some("running")));
        let e = parse(BG_UPDATED);
        assert!(matches!(e.as_slice(), [StreamEvent::Task { status: Some(s), started: false, .. }] if s == "completed"), "{e:?}");
        let e = parse(BG_NOTIFIED);
        let [StreamEvent::Task { status, summary, output_file, .. }] = e.as_slice() else { panic!("{e:?}") };
        assert_eq!(status.as_deref(), Some("completed"));
        assert!(summary.as_deref().unwrap().contains("exit code 0"));
        assert_eq!(output_file.as_deref(), Some("/tmp/x/tasks/budbuhbh3.output"));
        let e = parse(BG_FAILED_NOTIFIED);
        assert!(matches!(e.as_slice(), [StreamEvent::Task { status: Some(s), summary: Some(m), .. }] if s == "failed" && m.contains("exit code 3")), "{e:?}");
    }

    #[test]
    fn a_subagents_own_calls_are_not_rows() {
        assert!(parse(INNER_STARTED).is_empty());
        // its end is told, but nobody knows the id: the tracker drops it
        let mut t = Tracker::default();
        let mut subs = HashSet::new();
        for ev in parse(INNER_NOTIFIED) {
            assert!(t.on_task(&ev, &mut subs).is_empty());
        }
    }

    #[test]
    fn the_cli_list_of_running_tasks() {
        let e = parse(BG_CHANGED);
        assert!(matches!(e.as_slice(), [StreamEvent::TasksChanged { ids }] if ids == &["budbuhbh3".to_string()]), "{e:?}");
        assert!(matches!(parse(BG_NONE).as_slice(), [StreamEvent::TasksChanged { ids }] if ids.is_empty()));
    }

    /// event order of the first capture: the command starts, the model's
    /// `result` arrives while it runs (the CLI stays open), then it ends and
    /// the model is woken for a second turn
    #[test]
    fn the_turn_waits_for_a_command_that_outlives_the_answer() {
        let mut t = Tracker::default();
        let mut subs = HashSet::new();
        for l in [BG_CHANGED, BG_STARTED] {
            for ev in parse(l) {
                t.on_task(&ev, &mut subs);
            }
        }
        // before the result nothing is waiting
        assert!(t.sync().is_none());
        let w = t.on_result().expect("waiting");
        assert!(matches!(w, StreamEvent::BackgroundWait { waiting: true, running: 1 }), "{w:?}");
        // the same state again says nothing
        assert!(t.sync().is_none());
        // the list empties, then the notification: no longer waiting for anything
        for ev in parse(BG_NONE) {
            t.on_task(&ev, &mut subs);
        }
        assert!(matches!(t.sync(), Some(StreamEvent::BackgroundWait { waiting: false, running: 0 })));
        let shown: Vec<_> = [BG_UPDATED, BG_NOTIFIED].iter().flat_map(|l| parse(l)).flat_map(|ev| t.on_task(&ev, &mut subs)).collect();
        assert_eq!(shown.len(), 2, "the row hears both its end messages");
        // the woken model: nothing new to say
        assert!(t.on_resume().is_none());
        assert!(t.on_result().is_none(), "no tasks, no wait");
    }

    #[test]
    fn the_model_taking_over_again_ends_the_wait() {
        let mut t = Tracker::default();
        let mut subs = HashSet::new();
        for ev in parse(BG_STARTED) {
            t.on_task(&ev, &mut subs);
        }
        assert!(matches!(t.on_result(), Some(StreamEvent::BackgroundWait { waiting: true, running: 1 })));
        assert!(matches!(t.on_resume(), Some(StreamEvent::BackgroundWait { waiting: false, running: 1 })));
        assert!(t.on_resume().is_none());
    }

    /// a backgrounded subagent: its tool result (the launch) is not its end;
    /// the notification is
    #[test]
    fn a_backgrounded_subagent_ends_with_its_notification() {
        let mut t = Tracker::default();
        let mut subs: HashSet<String> = ["toolu_fake0003".to_string()].into();
        // no row of its own: the agents card has it
        for ev in parse(AG_STARTED) {
            assert!(t.on_task(&ev, &mut subs).is_empty());
        }
        assert!(t.is_async_agent("toolu_fake0003"));
        assert!(subs.contains("toolu_fake0003"), "still running");
        let step: Vec<_> = parse(AG_PROGRESS).iter().flat_map(|ev| t.on_task(ev, &mut subs)).collect();
        assert!(matches!(step.as_slice(), [StreamEvent::SubagentStep { id, step }] if id == "toolu_fake0003" && step == "Running Run probe command"), "{step:?}");
        let done: Vec<_> = parse(AG_UPDATED).iter().flat_map(|ev| t.on_task(ev, &mut subs)).collect();
        assert!(matches!(done.as_slice(), [StreamEvent::SubagentDone { id, ok: true }] if id == "toolu_fake0003"), "{done:?}");
        assert!(!subs.contains("toolu_fake0003"));
        // the notification that follows adds nothing
        assert!(parse(AG_NOTIFIED).iter().all(|ev| t.on_task(ev, &mut subs).is_empty()));
        // and a running agent counts as something to wait for
        let mut t = Tracker::default();
        let mut subs: HashSet<String> = ["toolu_fake0003".to_string()].into();
        for ev in parse(AG_STARTED) {
            t.on_task(&ev, &mut subs);
        }
        assert!(matches!(t.on_result(), Some(StreamEvent::BackgroundWait { waiting: true, running: 1 })));
    }

    /// What the runner makes of a stream, in its order: each line parsed, the
    /// tracker told, the tool results of subagents handled as the runner's
    /// ToolEnd arm does. Returns one word per thing shown.
    fn replay(lines: &[&str]) -> Vec<String> {
        let mut t = Tracker::default();
        let mut subs: HashSet<String> = HashSet::new();
        let mut shown = Vec::new();
        let say = |x: &StreamEvent| -> Option<String> {
            Some(match x {
                StreamEvent::Task { id, status, started: true, .. } => format!("row:{id}:{}", status.clone().unwrap_or_default()),
                StreamEvent::Task { id, status, .. } => format!("task:{id}:{}", status.clone().unwrap_or_else(|| "-".into())),
                StreamEvent::BackgroundWait { waiting, running } => format!("wait:{waiting}:{running}"),
                StreamEvent::SubagentStep { id, step } => format!("step:{id}:{step}"),
                StreamEvent::SubagentDone { id, ok } => format!("agent-done:{id}:{ok}"),
                _ => return None,
            })
        };
        for l in lines {
            for ev in crate::engine::parse_event(crate::model::Provider::Claude, l) {
                if let StreamEvent::Subagent { id, .. } = &ev {
                    subs.insert(id.clone());
                }
                shown.extend(t.observe(&ev, &mut subs).iter().filter_map(say));
                if let StreamEvent::ToolEnd { id, ok, .. } = &ev {
                    if !t.is_async_agent(id) && subs.remove(id) {
                        shown.push(format!("agent-done:{id}:{ok}"));
                    }
                }
            }
        }
        shown
    }

    const INIT: &str = r#"{"type":"system","subtype":"init","session_id":"s1","skills":["simplify"],"slash_commands":["simplify","compact"],"terminal_slash_commands":[]}"#;
    const REQ: &str = r#"{"type":"system","subtype":"status","status":"requesting","session_id":"s1"}"#;
    const RESULT: &str = r#"{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"s1"}"#;

    /// the first capture, whole: the answer arrives while the command runs
    #[test]
    fn a_stream_with_a_command_that_outlives_the_answer() {
        let bash = r#"{"type":"assistant","message":{"id":"m1","role":"assistant","content":[{"type":"tool_use","id":"toolu_fake0001","name":"Bash","input":{"command":"sleep 3; echo done","description":"wait","run_in_background":true}}]},"parent_tool_use_id":null}"#;
        let launched = r#"{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_fake0001","type":"tool_result","content":"Command running in background with ID: budbuhbh3.","is_error":false}]},"parent_tool_use_id":null}"#;
        let said = r#"{"type":"assistant","message":{"id":"m2","role":"assistant","content":[{"type":"text","text":"Started it."}]},"parent_tool_use_id":null}"#;
        let shown = replay(&[INIT, REQ, bash, BG_CHANGED, BG_STARTED, launched, REQ, said, RESULT, BG_NONE, BG_UPDATED, BG_NOTIFIED, INIT, REQ, said, RESULT]);
        assert_eq!(
            shown,
            [
                "row:budbuhbh3:running",
                // the answer is complete, the command still runs
                "wait:true:1",
                // the list empties: nothing left to wait for (the model is woken next)
                "wait:false:0",
                "task:budbuhbh3:completed",
                "task:budbuhbh3:completed",
            ]
        );
    }

    /// the second capture: a backgrounded subagent whose launch result comes
    /// at once, its own Bash calls, and a `result` while it still runs
    #[test]
    fn a_stream_with_a_backgrounded_subagent() {
        let call = r#"{"type":"assistant","message":{"id":"m1","role":"assistant","content":[{"type":"tool_use","id":"toolu_fake0003","name":"Task","input":{"description":"Slow subagent","prompt":"RUN:[sleep 6]","subagent_type":"general-purpose"}}]},"parent_tool_use_id":null}"#;
        let launched = r#"{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_fake0003","type":"tool_result","content":[{"type":"text","text":"Async agent launched successfully."}]}]},"parent_tool_use_id":null}"#;
        let said = r#"{"type":"assistant","message":{"id":"m2","role":"assistant","content":[{"type":"text","text":"It runs."}]},"parent_tool_use_id":null}"#;
        let inner_result = r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"one","is_error":false,"tool_use_id":"toolu_fake0004"}]},"parent_tool_use_id":"toolu_fake0003"}"#;
        let shown = replay(&[
            INIT, REQ, call, r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"ad8f26de060d2dfdc","task_type":"local_agent","description":"Slow subagent"}]}"#,
            AG_STARTED, launched, REQ, said, RESULT, AG_PROGRESS, INNER_STARTED, INNER_NOTIFIED, inner_result, AG_UPDATED, BG_NONE, AG_NOTIFIED,
        ]);
        assert_eq!(
            shown,
            [
                // the launch result did not end the agent
                "wait:true:1",
                "step:toolu_fake0003:Running Run probe command",
                "agent-done:toolu_fake0003:true",
                "wait:false:0",
            ]
        );
    }

    /// a foreground subagent is ended by its result, as before
    #[test]
    fn a_foreground_subagent_ends_with_its_result() {
        let call = r#"{"type":"assistant","message":{"id":"m1","role":"assistant","content":[{"type":"tool_use","id":"toolu_fg","name":"Agent","input":{"description":"look","prompt":"p"}}]},"parent_tool_use_id":null}"#;
        let result = r#"{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_fg","type":"tool_result","content":"found it"}]},"parent_tool_use_id":null}"#;
        assert_eq!(replay(&[INIT, REQ, call, result, RESULT]), ["agent-done:toolu_fg:true"]);
    }

    #[test]
    fn init_carries_the_commands_the_cli_offers() {
        let e = crate::engine::parse_event(crate::model::Provider::Claude, INIT);
        assert!(matches!(&e[0], StreamEvent::SessionStarted { cli_session_id } if cli_session_id == "s1"));
        let StreamEvent::Commands { skills, commands, terminal } = &e[1] else { panic!("{e:?}") };
        assert_eq!((skills.as_slice(), commands.len(), terminal.len()), (&["simplify".to_string()][..], 2, 0));
        // an init without lists adds nothing
        let e = crate::engine::parse_event(crate::model::Provider::Claude, r#"{"type":"system","subtype":"init","session_id":"s2"}"#);
        assert_eq!(e.len(), 1);
    }

    #[test]
    fn status_and_compaction() {
        let e = parse(r#"{"type":"system","subtype":"status","status":"compacting"}"#);
        assert!(matches!(e.as_slice(), [StreamEvent::Status { status }] if status == "compacting"));
        // after it: null status and the result
        let e = parse(r#"{"type":"system","subtype":"status","status":null,"compact_result":"success"}"#);
        assert!(matches!(e.as_slice(), [StreamEvent::Status { status }] if status.is_empty()), "{e:?}");
        let e = parse(r#"{"type":"system","subtype":"status","status":"requesting"}"#);
        assert!(matches!(e.as_slice(), [StreamEvent::Status { status }] if status == "requesting"));
        let e = parse(r#"{"type":"system","subtype":"compact_boundary","compact_metadata":{"trigger":"manual","pre_tokens":129,"post_tokens":793,"cumulative_dropped_tokens":0,"duration_ms":56}}"#);
        let [StreamEvent::Notice { message, detail }] = e.as_slice() else { panic!("{e:?}") };
        assert_eq!(message, "Context compacted (129 tokens before)");
        let d: Value = serde_json::from_str(detail.as_deref().unwrap()).unwrap();
        assert_eq!((d["code"].as_str(), d["pre_tokens"].as_u64(), d["trigger"].as_str()), (Some("compact"), Some(129), Some("manual")));
        // an auto compaction of a big session
        let e = parse(r#"{"type":"system","subtype":"compact_boundary","compact_metadata":{"trigger":"auto","pre_tokens":184230}}"#);
        assert!(matches!(e.as_slice(), [StreamEvent::Notice { message, .. }] if message == "Context compacted (184.2k tokens before)"));
        // a compaction that did not work says so
        let e = parse(r#"{"type":"system","subtype":"status","status":null,"compact_result":"failed","compact_error":"Conversation too long"}"#);
        assert!(matches!(&e[1], StreamEvent::Notice { message, .. } if message.contains("Conversation too long")), "{e:?}");
    }

    #[test]
    fn api_retries_and_refused_tools() {
        let e = parse(r#"{"type":"system","subtype":"model_fallback","trigger":"overloaded","original_model":"claude-opus-4-7","fallback_model":"claude-sonnet-5-5","content":"Switched to Sonnet 5.5 due to high demand for Opus 4.7"}"#);
        match &e[..] {
            [StreamEvent::Notice { message, detail: Some(d) }] => {
                assert_eq!(message, "Switched to Sonnet 5.5 due to high demand for Opus 4.7");
                let d: Value = serde_json::from_str(d).unwrap();
                assert_eq!((d["code"].as_str(), d["from"].as_str(), d["to"].as_str()), (Some("model_fallback"), Some("claude-opus-4-7"), Some("claude-sonnet-5-5")));
            }
            other => panic!("{other:?}"),
        }
        let e = parse(r#"{"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":1124,"error_status":529,"error":"overloaded"}"#);
        assert!(
            matches!(e.as_slice(), [StreamEvent::Retry { attempt: 2, max: 10, delay_ms: 1124, status: Some(529), reason }] if reason == "overloaded"),
            "{e:?}"
        );
        // no HTTP answer at all
        let e = parse(r#"{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":500,"error_status":null,"error":"unknown"}"#);
        assert!(matches!(e.as_slice(), [StreamEvent::Retry { status: None, .. }]));
        let e = parse(r#"{"type":"system","subtype":"permission_denied","tool_name":"Bash","tool_use_id":"toolu_fake0008","decision_reason_type":"other","decision_reason":"This command requires approval","message":"This command requires approval"}"#);
        assert!(
            matches!(e.as_slice(), [StreamEvent::Denied { id: Some(i), tool, reason }] if i == "toolu_fake0008" && tool == "Bash" && reason == "This command requires approval"),
            "{e:?}"
        );
        // subtypes nobody reads here
        assert!(parse(r#"{"type":"system","subtype":"session_title_changed","title":"foo"}"#).is_empty());
        assert!(parse(r#"{"type":"system"}"#).is_empty());
    }

    #[test]
    fn status_words() {
        assert_eq!(normalise_status("completed"), Some("completed"));
        assert_eq!(normalise_status("Killed"), Some("stopped"));
        assert_eq!(normalise_status("failed"), Some("failed"));
        assert_eq!(normalise_status("pending"), Some("running"));
        assert_eq!(normalise_status("something else"), None);
        assert_eq!(fmt_tokens(950), "950");
        assert_eq!(fmt_tokens(1_000), "1k");
        assert_eq!(fmt_tokens(12_345), "12.3k");
        assert_eq!(fmt_tokens(2_000_000), "2M");
    }
}
