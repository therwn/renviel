//! Claude Code's task list → the plan card.
//!
//! The CLI keeps the agent's task list in four tools (probed on claude 2.1.289
//! against fake-anthropic.py):
//!
//! * `TaskCreate {subject, description, activeForm?, metadata?}` → result
//!   `tool_use_result {task: {id, subject}}` ("Task #1 created successfully: …")
//! * `TaskUpdate {taskId, status?, subject?, description?, activeForm?, owner?,
//!   addBlocks?, addBlockedBy?, metadata?}` → `{success, taskId, updatedFields,
//!   statusChange?}`; `success: false` + `error` for an unknown id (with
//!   `is_error` unset!); `status: "deleted"` removes the task
//! * `TaskList {}` → `{tasks: [{id, subject, status, blockedBy}]}` (the whole
//!   list; `[]` = "No tasks found")
//! * `TaskGet {taskId}` → `{task: {id, subject, description, status, blocks,
//!   blockedBy}}`, `{task: null}` when unknown
//!
//! Unlike `TodoWrite` no call carries the whole list, and a task's id exists
//! only in the RESULT of its creating call. So the runner keeps a
//! [`TaskBoard`] per attempt: a `tool_use` becomes a [`Call`] (kept by its
//! tool_use id), its result an [`Outcome`], and applying the pair changes the
//! board; whenever the visible list changed it is emitted as the usual
//! `StreamEvent::Plan` snapshot (one `role:"plan"` row per turn).
//!
//! The list belongs to the CLI SESSION, not to the turn: it lives on disk in
//! `$CLAUDE_CONFIG_DIR/tasks/<session id>/<n>.json` (or the folder named by
//! `CLAUDE_CODE_TASK_LIST_ID`) and a `--resume`d turn continues it — probed:
//! same session id, ids go on (`.highwatermark`), finished tasks stay. So a
//! turn's board starts from that folder ([`TaskBoard::seeded`]) and a model
//! that updates task 4 without listing first still gets its real subject on the
//! card. Reading the folder only tells what the CLI itself would answer to a
//! `TaskList`; nothing is ever written to it.
//!
//! Which models are OFFERED these tools is the CLI's decision: older ones
//! (Haiku 4.5, Sonnet 4.x, Opus 4.x) by default, newer ones (Opus 5.5, Sonnet
//! 5.5) only with `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`, or when
//! `--allowedTools` / `--tools` names one of the four (undocumented, may
//! change; checked with 2.1.289). Renviel sets the variable ([`ENABLE_ENV`]) — it adds no
//! permission: probed in every `--permission-mode` the four tools run without
//! an approval while a Bash `touch` in `manual` needs one.

use crate::model::PlanItem;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;

/// The CLI's documented opt-in for the task-list tools on models that don't
/// get them by default.
pub const ENABLE_ENV: &str = "CLAUDE_CODE_ENABLE_TODO_TOOLS";

/// tasks the board keeps (a runaway list is cut here)
const MAX_TASKS: usize = 200;
/// calls waiting for their result
const MAX_PENDING: usize = 64;
/// longest subject the card shows
const SUBJECT_CAP: usize = 200;
/// the task files read when a turn starts
const MAX_SEED_FILES: usize = 400;
const MAX_SEED_BYTES: u64 = 64 * 1024;

/// A task-list tool call as the model made it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub enum Call {
    Create { subject: String },
    Update {
        task_id: String,
        subject: Option<String>,
        status: Option<String>,
        add_blocks: Vec<String>,
        add_blocked_by: Vec<String>,
    },
    List,
    Get { task_id: String },
}

/// What a result says about one task (fields it doesn't name are None).
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Snapshot {
    pub id: String,
    pub subject: Option<String>,
    pub status: Option<String>,
    pub blocked_by: Option<Vec<String>>,
    pub blocks: Option<Vec<String>>,
}

/// What a task-list call gave back.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub enum Outcome {
    /// a created or fetched task
    One(Snapshot),
    /// the whole list (`TaskList`)
    Many(Vec<Snapshot>),
    /// a `TaskUpdate` that was applied
    Updated(String),
    /// nothing usable: an error, `task: null`, a shape not known
    Nothing,
}

fn as_id(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn id_list(v: Option<&Value>) -> Vec<String> {
    v.and_then(|a| a.as_array()).into_iter().flatten().filter_map(as_id).collect()
}

fn str_field(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(|s| s.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

/// The call a `tool_use` of one of the four tools makes; None for any other
/// tool (and for a call whose input can't be read).
pub fn call_of(name: &str, input: &Value) -> Option<Call> {
    match name {
        "TaskCreate" => {
            let subject = str_field(input, "subject").or_else(|| str_field(input, "description")).unwrap_or_default();
            Some(Call::Create { subject })
        }
        "TaskUpdate" => Some(Call::Update {
            task_id: input.get("taskId").and_then(as_id)?,
            subject: str_field(input, "subject"),
            status: str_field(input, "status"),
            add_blocks: id_list(input.get("addBlocks")),
            add_blocked_by: id_list(input.get("addBlockedBy")),
        }),
        "TaskList" => Some(Call::List),
        "TaskGet" => Some(Call::Get { task_id: input.get("taskId").and_then(as_id)? }),
        _ => None,
    }
}

fn snapshot_of(t: &Value) -> Option<Snapshot> {
    let id = t.get("id").and_then(as_id)?;
    let ids = |k: &str| t.get(k).and_then(|a| a.as_array()).map(|_| id_list(t.get(k)));
    Some(Snapshot {
        id,
        subject: str_field(t, "subject"),
        status: str_field(t, "status"),
        blocked_by: ids("blockedBy"),
        blocks: ids("blocks"),
    })
}

/// A call's result. `structured` = the user line's `tool_use_result`, `text`
/// = the tool_result's text; the text is only read when the structured part
/// has none of the known shapes (an older CLI, a transcript).
pub fn outcome_of(structured: Option<&Value>, text: Option<&str>) -> Outcome {
    if let Some(r) = structured.filter(|r| r.is_object()) {
        // an unknown id: `{"success":false,"error":"Task not found",…}`
        if r.get("success").and_then(|s| s.as_bool()) == Some(false) {
            return Outcome::Nothing;
        }
        if let Some(list) = r.get("tasks").and_then(|t| t.as_array()) {
            return Outcome::Many(list.iter().filter_map(snapshot_of).collect());
        }
        if let Some(t) = r.get("task") {
            return t.as_object().and_then(|_| snapshot_of(t)).map_or(Outcome::Nothing, Outcome::One);
        }
        if let Some(id) = r.get("taskId").and_then(as_id) {
            return Outcome::Updated(id);
        }
    }
    text.map_or(Outcome::Nothing, outcome_of_text)
}

/// The tools' own texts: "Task #1 created successfully: Write parser",
/// "Updated task #1 status", "#1 [in_progress] Write parser" per line (a
/// blocked one ends in " [blocked by #1]"), "No tasks found" and TaskGet's
/// "Task #2: Add tests\nStatus: pending\n…".
fn outcome_of_text(text: &str) -> Outcome {
    let t = text.trim();
    if t == "No tasks found" {
        return Outcome::Many(Vec::new());
    }
    if let Some(rest) = t.strip_prefix("Task #") {
        if let Some((id, subject)) = rest.split_once(" created successfully:") {
            let id = id.trim();
            return if id.is_empty() {
                Outcome::Nothing
            } else {
                Outcome::One(Snapshot { id: id.into(), subject: Some(subject.trim().to_string()).filter(|s| !s.is_empty()), ..Default::default() })
            };
        }
        // TaskGet: "Task #2: Add tests\nStatus: pending\n…"
        if let Some((id, tail)) = rest.split_once(':') {
            let mut lines = tail.lines();
            let subject = lines.next().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
            let status = lines.find_map(|l| l.strip_prefix("Status:")).map(|s| s.trim().to_string());
            if !id.trim().is_empty() && !id.contains(char::is_whitespace) {
                return Outcome::One(Snapshot { id: id.trim().into(), subject, status, ..Default::default() });
            }
        }
    }
    if let Some(rest) = t.lines().next().and_then(|l| l.strip_prefix("Updated task #")) {
        let id = rest.split_whitespace().next().unwrap_or("");
        if !id.is_empty() {
            return Outcome::Updated(id.into());
        }
    }
    // TaskList lines
    let mut tasks = Vec::new();
    for line in t.lines() {
        let Some(rest) = line.strip_prefix('#') else { return Outcome::Nothing };
        let Some((id, rest)) = rest.split_once(" [") else { return Outcome::Nothing };
        let Some((status, subject)) = rest.split_once("] ") else { return Outcome::Nothing };
        let (subject, blocked_by) = match subject.rsplit_once(" [blocked by ") {
            Some((s, b)) => (s, Some(b.trim_end_matches(']').split(',').map(|x| x.trim().trim_start_matches('#').to_string()).filter(|x| !x.is_empty()).collect())),
            None => (subject, None),
        };
        tasks.push(Snapshot {
            id: id.trim().into(),
            subject: Some(subject.trim().to_string()).filter(|s| !s.is_empty()),
            status: Some(status.trim().into()),
            blocked_by,
            blocks: None,
        });
    }
    if tasks.is_empty() { Outcome::Nothing } else { Outcome::Many(tasks) }
}

/// As the CLI does it: what a task list id becomes as a folder / file name
fn sanitize(id: &str) -> String {
    id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '-' }).collect()
}

#[derive(Clone, Debug, PartialEq)]
struct Task {
    id: String,
    subject: String,
    status: String,
    blocked_by: Vec<String>,
}

/// The running list of one attempt.
#[derive(Default)]
pub struct TaskBoard {
    tasks: Vec<Task>,
    calls: HashMap<String, Call>,
    /// the list last handed out (or the seed): a change against it is news
    shown: Vec<PlanItem>,
}

fn clean_subject(s: &str) -> String {
    crate::engine::one_line(s, SUBJECT_CAP)
}

impl TaskBoard {
    /// The board a turn about to run `cmd` starts with: the CLI's own task
    /// folder for the session it resumes (or `CLAUDE_CODE_TASK_LIST_ID`). Empty
    /// for a new session. Read-only and never an error.
    pub fn seeded(cmd: &std::process::Command) -> Self {
        let env = |key: &str| -> Option<String> {
            match cmd.get_envs().find(|(k, _)| k.to_str() == Some(key)) {
                Some((_, v)) => v.map(|v| v.to_string_lossy().into_owned()),
                None => std::env::var(key).ok(),
            }
            .filter(|v| !v.is_empty())
        };
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        let resumed = args.iter().position(|a| a == "--resume").and_then(|i| args.get(i + 1)).cloned();
        let Some(list) = env("CLAUDE_CODE_TASK_LIST_ID").or(resumed) else { return Self::default() };
        let config = env("CLAUDE_CONFIG_DIR").map(PathBuf::from).or_else(|| dirs::home_dir().map(|h| h.join(".claude")));
        let Some(config) = config else { return Self::default() };
        Self::from_tasks(read_task_dir(&config.join("tasks").join(sanitize(&list))))
    }

    fn from_tasks(tasks: Vec<Task>) -> Self {
        let mut b = Self { tasks, ..Default::default() };
        b.shown = b.items();
        b
    }

    /// The tasks as the plan card lists them.
    pub fn items(&self) -> Vec<PlanItem> {
        self.tasks
            .iter()
            .map(|t| PlanItem {
                text: t.subject.clone(),
                status: t.status.clone(),
                blocked: t.status != "completed"
                    && t.blocked_by.iter().any(|b| self.tasks.iter().any(|o| o.id == *b && o.status != "completed")),
            })
            .collect()
    }

    /// A call was made; its result is applied when it arrives.
    pub fn call(&mut self, id: &str, call: Call) {
        if self.calls.len() >= MAX_PENDING {
            self.calls.clear();
        }
        self.calls.insert(id.to_string(), call);
    }

    /// The result of call `id`. Some(items) when the list the card shows
    /// changed (an emptied list too: nothing is left to do). Results of calls
    /// this board didn't see (a subagent's, an unknown id) change nothing.
    pub fn result(&mut self, id: &str, ok: bool, outcome: Outcome) -> Option<Vec<PlanItem>> {
        let call = self.calls.remove(id)?;
        if !ok {
            return None;
        }
        match (call, outcome) {
            (Call::Create { subject }, o) => {
                let snap = match o {
                    Outcome::One(s) => s,
                    // the call went through but its result had no id we could
                    // read: the next number the CLI would have given
                    _ => Snapshot { id: self.next_id(), ..Default::default() },
                };
                let subject = snap.subject.clone().filter(|s| !s.is_empty()).unwrap_or(subject);
                if subject.is_empty() {
                    return None;
                }
                self.upsert(snap, Some(subject), Some("pending".into()));
            }
            (Call::List, Outcome::Many(list)) => {
                self.tasks.clear();
                for s in list {
                    self.upsert(s, None, None);
                }
            }
            (Call::Get { .. }, Outcome::One(s)) => self.upsert(s, None, None),
            (Call::Update { task_id, subject, status, add_blocks, add_blocked_by }, o) => {
                if matches!(o, Outcome::Nothing | Outcome::Many(_)) {
                    return None;
                }
                if status.as_deref() == Some("deleted") {
                    self.tasks.retain(|t| t.id != task_id);
                    for t in &mut self.tasks {
                        t.blocked_by.retain(|b| *b != task_id);
                    }
                } else {
                    let known = self.tasks.iter().any(|t| t.id == task_id);
                    // an id the board never heard of and no name to show for
                    // it: left out until a TaskList / TaskGet names it
                    if known || subject.is_some() {
                        let status = status.filter(|s| matches!(s.as_str(), "pending" | "in_progress" | "completed"));
                        self.upsert(Snapshot { id: task_id.clone(), ..Default::default() }, subject, status);
                    }
                    if !add_blocked_by.is_empty() {
                        if let Some(t) = self.tasks.iter_mut().find(|t| t.id == task_id) {
                            for b in add_blocked_by {
                                if !t.blocked_by.contains(&b) {
                                    t.blocked_by.push(b);
                                }
                            }
                        }
                    }
                    for other in add_blocks {
                        if let Some(t) = self.tasks.iter_mut().find(|t| t.id == other) {
                            if !t.blocked_by.contains(&task_id) {
                                t.blocked_by.push(task_id.clone());
                            }
                        }
                    }
                }
            }
            _ => return None,
        }
        let now = self.items();
        if now == self.shown {
            return None;
        }
        self.shown = now.clone();
        Some(now)
    }

    fn next_id(&self) -> String {
        let max = self.tasks.iter().filter_map(|t| t.id.parse::<u64>().ok()).max().unwrap_or(0);
        (max + 1).to_string()
    }

    /// Add or change a task: fields given win, fields not given stay (a new
    /// task without a name is called "Task #id").
    fn upsert(&mut self, s: Snapshot, subject: Option<String>, status: Option<String>) {
        let subject = subject.or(s.subject).map(|x| clean_subject(&x)).filter(|x| !x.is_empty());
        let status = status.or(s.status).filter(|x| matches!(x.as_str(), "pending" | "in_progress" | "completed"));
        match self.tasks.iter_mut().find(|t| t.id == s.id) {
            Some(t) => {
                if let Some(x) = subject {
                    t.subject = x;
                }
                if let Some(x) = status {
                    t.status = x;
                }
                if let Some(b) = s.blocked_by {
                    t.blocked_by = b;
                }
            }
            None => {
                if self.tasks.len() >= MAX_TASKS {
                    return;
                }
                self.tasks.push(Task {
                    subject: subject.unwrap_or_else(|| format!("Task #{}", s.id)),
                    status: status.unwrap_or_else(|| "pending".into()),
                    blocked_by: s.blocked_by.unwrap_or_default(),
                    id: s.id.clone(),
                });
            }
        }
        // `blocks` (TaskGet): those tasks wait for this one
        for other in s.blocks.into_iter().flatten() {
            if let Some(t) = self.tasks.iter_mut().find(|t| t.id == other) {
                if !t.blocked_by.contains(&s.id) {
                    t.blocked_by.push(s.id.clone());
                }
            }
        }
    }
}

/// `<n>.json` files of one list folder, in id order: `{id, subject, status,
/// blockedBy}` (probed on 2.1.289; `metadata._internal` tasks are the CLI's own
/// and `TaskList` hides them too).
fn read_task_dir(dir: &std::path::Path) -> Vec<Task> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<Task> = Vec::new();
    for e in rd.flatten().take(MAX_SEED_FILES) {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || !name.ends_with(".json") {
            continue;
        }
        let Ok(meta) = e.metadata() else { continue };
        if !meta.is_file() || meta.len() > MAX_SEED_BYTES {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(e.path()) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
        if v.pointer("/metadata/_internal").and_then(|i| i.as_bool()) == Some(true) {
            continue;
        }
        let Some(id) = v.get("id").and_then(as_id) else { continue };
        let status = str_field(&v, "status").unwrap_or_else(|| "pending".into());
        if !matches!(status.as_str(), "pending" | "in_progress" | "completed") {
            continue;
        }
        let Some(subject) = str_field(&v, "subject").map(|s| clean_subject(&s)).filter(|s| !s.is_empty()) else { continue };
        out.push(Task { id, subject, status, blocked_by: id_list(v.get("blockedBy")) });
        if out.len() >= MAX_TASKS {
            break;
        }
    }
    out.sort_by(|a, b| match (a.id.parse::<u64>(), b.id.parse::<u64>()) {
        (Ok(x), Ok(y)) => x.cmp(&y),
        _ => a.id.cmp(&b.id),
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn items(b: &TaskBoard) -> Vec<(String, String, bool)> {
        b.items().into_iter().map(|i| (i.text, i.status, i.blocked)).collect()
    }

    fn created(b: &mut TaskBoard, call_id: &str, subject: &str, id: &str) -> Option<Vec<PlanItem>> {
        b.call(call_id, call_of("TaskCreate", &json!({"subject": subject, "description": "d"})).unwrap());
        let r = json!({"task": {"id": id, "subject": subject}});
        b.result(call_id, true, outcome_of(Some(&r), Some(&format!("Task #{id} created successfully: {subject}"))))
    }

    fn updated(b: &mut TaskBoard, call_id: &str, input: Value) -> Option<Vec<PlanItem>> {
        let id = input["taskId"].as_str().unwrap().to_string();
        b.call(call_id, call_of("TaskUpdate", &input).unwrap());
        let r = json!({"success": true, "taskId": id, "updatedFields": ["status"]});
        b.result(call_id, true, outcome_of(Some(&r), None))
    }

    /// The calls and results of claude 2.1.289 (fake-anthropic.py, TOOL:[…]
    /// directives): create, create, start, finish, rename + block, delete.
    #[test]
    fn a_create_update_sequence_builds_one_running_list() {
        let mut b = TaskBoard::default();
        let p = created(&mut b, "c1", "Write parser", "1").unwrap();
        assert_eq!(p, vec![PlanItem::new("Write parser", "pending")]);
        let p = created(&mut b, "c2", "Add tests", "2").unwrap();
        assert_eq!(p.len(), 2);
        let p = updated(&mut b, "u1", json!({"taskId": "1", "status": "in_progress"})).unwrap();
        assert_eq!(p[0].status, "in_progress");
        let p = updated(&mut b, "u2", json!({"taskId": "1", "status": "completed"})).unwrap();
        assert_eq!(p[0].status, "completed");
        // a rename plus a dependency: the second now waits for the first
        // (done already, so it isn't blocked), then the dependency is open
        updated(&mut b, "u3", json!({"taskId": "2", "subject": "Add more tests", "addBlockedBy": ["1"]}));
        assert_eq!(items(&b), vec![("Write parser".into(), "completed".into(), false), ("Add more tests".into(), "pending".into(), false)]);
        let p = created(&mut b, "c3", "Ship", "3").unwrap();
        assert_eq!(p.len(), 3);
        updated(&mut b, "u4", json!({"taskId": "3", "addBlockedBy": ["2"]}));
        assert!(items(&b)[2].2, "waits for an open task");
        updated(&mut b, "u5", json!({"taskId": "2", "status": "completed"}));
        assert!(!items(&b)[2].2, "its blocker is done");
        // a deletion removes the row
        let p = updated(&mut b, "u6", json!({"taskId": "2", "status": "deleted"})).unwrap();
        assert_eq!(p.iter().map(|i| i.text.as_str()).collect::<Vec<_>>(), ["Write parser", "Ship"]);
    }

    #[test]
    fn real_result_shapes_are_read() {
        // tool_use_result of each tool, as captured
        assert_eq!(
            outcome_of(Some(&json!({"task": {"id": "1", "subject": "Write parser"}})), None),
            Outcome::One(Snapshot { id: "1".into(), subject: Some("Write parser".into()), ..Default::default() })
        );
        assert_eq!(
            outcome_of(Some(&json!({"success": true, "taskId": "1", "updatedFields": ["status"], "statusChange": {"from": "pending", "to": "in_progress"}})), None),
            Outcome::Updated("1".into())
        );
        // an unknown id says success:false and is not an error line
        assert_eq!(outcome_of(Some(&json!({"success": false, "taskId": "9", "updatedFields": [], "error": "Task not found"})), Some("Task not found")), Outcome::Nothing);
        assert_eq!(outcome_of(Some(&json!({"task": null})), Some("Task not found")), Outcome::Nothing);
        assert_eq!(outcome_of(Some(&json!({"tasks": []})), Some("No tasks found")), Outcome::Many(vec![]));
        let list = json!({"tasks": [{"id": "1", "subject": "X", "status": "pending", "blockedBy": []}, {"id": "2", "subject": "Y", "status": "pending", "blockedBy": ["1"]}]});
        let Outcome::Many(l) = outcome_of(Some(&list), None) else { panic!() };
        assert_eq!(l[1].blocked_by.as_deref(), Some(&["1".to_string()][..]));
        let get = json!({"task": {"id": "2", "subject": "Y", "description": "dy", "status": "pending", "blocks": [], "blockedBy": ["1"]}});
        let Outcome::One(s) = outcome_of(Some(&get), None) else { panic!() };
        assert_eq!((s.id.as_str(), s.status.as_deref()), ("2", Some("pending")));
    }

    #[test]
    fn the_results_text_is_the_fallback() {
        assert_eq!(
            outcome_of(None, Some("Task #4 created successfully: Fix the build")),
            Outcome::One(Snapshot { id: "4".into(), subject: Some("Fix the build".into()), ..Default::default() })
        );
        assert_eq!(outcome_of(None, Some("Updated task #4 subject, blockedBy")), Outcome::Updated("4".into()));
        assert_eq!(outcome_of(None, Some("No tasks found")), Outcome::Many(vec![]));
        let Outcome::Many(l) = outcome_of(None, Some("#1 [completed] A\n#2 [pending] B [blocked by #1]")) else { panic!() };
        assert_eq!((l[0].id.as_str(), l[0].status.as_deref(), l[0].subject.as_deref()), ("1", Some("completed"), Some("A")));
        assert_eq!((l[1].subject.as_deref(), l[1].blocked_by.clone()), (Some("B"), Some(vec!["1".to_string()])));
        let Outcome::One(g) = outcome_of(None, Some("Task #2: Add tests\nStatus: pending\nDescription: d2")) else { panic!() };
        assert_eq!((g.id.as_str(), g.subject.as_deref(), g.status.as_deref()), ("2", Some("Add tests"), Some("pending")));
        assert_eq!(outcome_of(None, Some("something else entirely")), Outcome::Nothing);
        assert_eq!(outcome_of(None, None), Outcome::Nothing);
    }

    #[test]
    fn calls_are_read_from_the_real_inputs() {
        assert_eq!(
            call_of("TaskCreate", &json!({"subject": "Write parser", "description": "d1", "activeForm": "Writing parser"})),
            Some(Call::Create { subject: "Write parser".into() })
        );
        assert_eq!(
            call_of("TaskUpdate", &json!({"taskId": "2", "addBlockedBy": ["1"], "subject": "Add more tests", "owner": "me", "metadata": {"a": null}})),
            Some(Call::Update { task_id: "2".into(), subject: Some("Add more tests".into()), status: None, add_blocks: vec![], add_blocked_by: vec!["1".into()] })
        );
        assert_eq!(call_of("TaskList", &json!({})), Some(Call::List));
        assert_eq!(call_of("TaskGet", &json!({"taskId": "2"})), Some(Call::Get { task_id: "2".into() }));
        // not task-list tools; TaskStop ends a background task
        for n in ["TaskStop", "Task", "TodoWrite", "Bash"] {
            assert_eq!(call_of(n, &json!({"taskId": "1"})), None, "{n}");
        }
        // an update with no id can't be applied
        assert_eq!(call_of("TaskUpdate", &json!({"status": "completed"})), None);
    }

    #[test]
    fn failures_and_strangers_change_nothing() {
        let mut b = TaskBoard::default();
        created(&mut b, "c1", "One", "1");
        // a failed call (is_error, or success:false → Nothing) is dropped
        b.call("u", call_of("TaskUpdate", &json!({"taskId": "1", "status": "completed"})).unwrap());
        assert!(b.result("u", false, Outcome::Nothing).is_none());
        b.call("u2", call_of("TaskUpdate", &json!({"taskId": "1", "status": "completed"})).unwrap());
        assert!(b.result("u2", true, Outcome::Nothing).is_none());
        assert_eq!(items(&b)[0].1, "pending");
        // a result of a call that was never seen (a subagent's, another tool's)
        assert!(b.result("toolu_other", true, Outcome::Updated("1".into())).is_none());
        // an update that changes nothing is not news
        assert!(updated(&mut b, "u3", json!({"taskId": "1", "status": "pending"})).is_none());
        // an unknown id with no name to show leaves the list alone
        assert!(updated(&mut b, "u4", json!({"taskId": "42", "status": "completed"})).is_none());
        assert_eq!(b.items().len(), 1);
        // an invalid status is not applied
        assert!(updated(&mut b, "u5", json!({"taskId": "1", "status": "bogus"})).is_none());
    }

    #[test]
    fn a_list_replaces_the_board_and_names_unknown_tasks() {
        let mut b = TaskBoard::default();
        // TaskList as the first call of a resumed turn
        b.call("l", Call::List);
        let r = json!({"tasks": [{"id": "1", "subject": "First", "status": "completed", "blockedBy": []}, {"id": "2", "subject": "Second", "status": "pending", "blockedBy": ["3"]}, {"id": "3", "subject": "Third", "status": "in_progress", "blockedBy": []}]});
        let p = b.result("l", true, outcome_of(Some(&r), None)).unwrap();
        assert_eq!(p.len(), 3);
        assert!(p[1].blocked, "2 waits for 3, which is open");
        // TaskGet adds one it learned about
        b.call("g", Call::Get { task_id: "4".into() });
        let g = json!({"task": {"id": "4", "subject": "Fourth", "status": "pending", "blocks": ["1", "2"], "blockedBy": []}});
        let p = b.result("g", true, outcome_of(Some(&g), None)).unwrap();
        assert_eq!(p[3].text, "Fourth");
        // an emptied list is news too (the handoff must not list deleted work)
        b.call("l2", Call::List);
        let p = b.result("l2", true, outcome_of(Some(&json!({"tasks": []})), Some("No tasks found"))).unwrap();
        assert!(p.is_empty());
    }

    #[test]
    fn a_create_with_no_readable_result_takes_the_next_number() {
        let mut b = TaskBoard::default();
        created(&mut b, "c1", "One", "1");
        b.call("c2", Call::Create { subject: "Two".into() });
        let p = b.result("c2", true, Outcome::Nothing).unwrap();
        assert_eq!(p.len(), 2);
        // updating it by the number it would have
        let p = updated(&mut b, "u", json!({"taskId": "2", "status": "in_progress"})).unwrap();
        assert_eq!(p[1].status, "in_progress");
        // no subject anywhere: nothing to show
        b.call("c3", Call::Create { subject: String::new() });
        assert!(b.result("c3", true, Outcome::Nothing).is_none());
    }

    #[test]
    fn long_and_odd_subjects_are_one_short_line() {
        let mut b = TaskBoard::default();
        let long = format!("{} tail", "word ".repeat(100));
        let p = created(&mut b, "c", &format!("{long}\nsecond line"), "1").unwrap();
        assert!(p[0].text.chars().count() <= SUBJECT_CAP, "{}", p[0].text.len());
        assert!(!p[0].text.contains('\n'));
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("renviel-tasks-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// The files claude 2.1.289 wrote for a three-task session (task 2 was
    /// deleted, so there is a hole; `.lock` and `.highwatermark` are its own).
    #[test]
    fn a_resumed_turn_starts_from_the_clis_task_folder() {
        let root = temp_dir("seed");
        let dir = root.join("tasks").join("sess-1");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("1.json"), r#"{"id":"1","subject":"Write parser","description":"d1","activeForm":"Writing parser","status":"completed","blocks":[],"blockedBy":[]}"#).unwrap();
        std::fs::write(dir.join("10.json"), r#"{"id":"10","subject":"Tenth","description":"d","status":"pending","blocks":[],"blockedBy":["3"]}"#).unwrap();
        std::fs::write(dir.join("3.json"), r#"{"id":"3","subject":"Add tests","description":"d","status":"in_progress","blocks":[],"blockedBy":[]}"#).unwrap();
        std::fs::write(dir.join("4.json"), r#"{"id":"4","subject":"internal","status":"pending","metadata":{"_internal":true}}"#).unwrap();
        std::fs::write(dir.join("5.json"), "not json").unwrap();
        std::fs::write(dir.join(".highwatermark"), "10").unwrap();
        std::fs::write(dir.join(".lock"), "").unwrap();

        let mut cmd = std::process::Command::new("claude");
        cmd.arg("-p").arg("go").arg("--resume").arg("sess-1").env("CLAUDE_CONFIG_DIR", &root);
        let mut b = TaskBoard::seeded(&cmd);
        assert_eq!(
            items(&b),
            vec![
                ("Write parser".into(), "completed".into(), false),
                ("Add tests".into(), "in_progress".into(), false),
                ("Tenth".into(), "pending".into(), true),
            ]
        );
        // the seed alone is no news; a change against it is
        assert!(updated(&mut b, "u0", json!({"taskId": "3", "status": "in_progress"})).is_none());
        let p = updated(&mut b, "u1", json!({"taskId": "3", "status": "completed"})).unwrap();
        assert_eq!(p[1].status, "completed");
        assert!(!p[2].blocked);
        // a new session (no --resume) and no list id: empty
        let mut fresh = std::process::Command::new("claude");
        fresh.arg("-p").arg("go").env("CLAUDE_CONFIG_DIR", &root);
        assert!(TaskBoard::seeded(&fresh).items().is_empty());
        // CLAUDE_CODE_TASK_LIST_ID names the folder whatever the session id is
        let mut shared = std::process::Command::new("claude");
        shared.arg("-p").arg("go").arg("--resume").arg("other").env("CLAUDE_CONFIG_DIR", &root).env("CLAUDE_CODE_TASK_LIST_ID", "sess-1");
        assert_eq!(TaskBoard::seeded(&shared).items().len(), 3);
        // a list id is a folder name, never a path
        let mut evil = std::process::Command::new("claude");
        evil.arg("--resume").arg("../../etc").env("CLAUDE_CONFIG_DIR", &root);
        assert!(TaskBoard::seeded(&evil).items().is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }
}
