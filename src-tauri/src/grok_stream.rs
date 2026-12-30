//! What Grok prints, in the shape the chat reads.
//!
//! Its `streaming-messages-json` looks like Claude Code's, with tools and
//! results of its own: `run_terminal_command`, `search_replace`, … and every
//! result one JSON object in a string (`{"type":"Bash","output":[97,10],…}`).
//! Read from real turns of 1.0.116 and 2.0.25, 2026-12-25; the CLI's guide
//! describes the envelope, not the tool results, which may change: a shape not
//! listed here stays as Grok printed it.

use crate::model::StreamEvent;
use serde_json::{json, Value};

/// The line with its tool calls named and filled in as Claude Code's, which
/// is what the rows' words, icons, bodies and file lists go by.
/// MCP calls are left for `engine::grok_mcp_rows`.
pub fn claude_calls(v: &Value) -> Value {
    let mut v = v.clone();
    if v.get("type").and_then(Value::as_str) != Some("assistant") {
        return v;
    }
    let Some(blocks) = v.pointer_mut("/message/content").and_then(Value::as_array_mut) else { return v };
    // the whole list comes with every result: 2.x sends `todo_write` with an
    // empty input, and 1.x (unless `merge` is false) only what changed
    blocks.retain(|b| b["type"] != "tool_use" || b["name"] != "todo_write" || (b["input"]["todos"].is_array() && b["input"]["merge"] == false));
    for b in blocks {
        if b["type"] != "tool_use" {
            continue;
        }
        let Some(name) = b["name"].as_str().map(String::from) else { continue };
        let ours = match name.as_str() {
            "run_terminal_command" => "Bash",
            "read_file" => "Read",
            "write" => "Write",
            "search_replace" => "Edit",
            "grep" => "Grep",
            // a script that shows a visual is that visual's row: Grok 2 can call
            // a server's tools from one, and the card is found by the row's name
            "Execute" if b["input"]["code"].as_str().is_some_and(|c| c.contains("show_visual")) => "mcp__renviel__show_visual",
            n => n,
        }
        .to_string();
        if name == "read_file" {
            if let Some(f) = b["input"]["target_file"].as_str().or(b["input"]["path"].as_str()).map(String::from) {
                b["input"]["file_path"] = json!(f);
            }
        }
        // what it is for first: the row's text is cut short
        if name == "spawn_subagent" && b["input"]["description"].is_string() {
            b["input"] = json!({ "description": b["input"]["description"] });
        }
        b["name"] = json!(ours);
    }
    v
}

/// Results as the text they hold, the todo list as the plan, and the window
/// alone where the fill can't be told
pub fn read_results(v: &Value, events: Vec<StreamEvent>) -> Vec<StreamEvent> {
    // 2.x puts no numbers on its requests, and the turn's total counts the
    // conversation once per request: only a turn of one says how full it is
    let several = v.get("num_turns").and_then(Value::as_u64).is_some_and(|n| n > 1);
    let mut out = Vec::new();
    for e in events {
        match e {
            StreamEvent::Context { window, .. } if several => out.push(StreamEvent::Context { used: 0, window }),
            StreamEvent::ToolEnd { id, ok, output: Some(text), exit_code, duration_ms } => {
                // a server's answer is its own text, whatever it looks like
                if let Some(answer) = crate::engine::grok_mcp_output(&text) {
                    out.push(StreamEvent::ToolEnd { id, ok, output: Some(answer), exit_code, duration_ms });
                    continue;
                }
                let r = result(&text);
                out.extend(r.plan);
                out.push(StreamEvent::ToolEnd {
                    id,
                    ok: ok && r.exit_code.unwrap_or(0) == 0,
                    output: if r.known { r.text.filter(|t| !t.trim().is_empty()) } else { Some(text) },
                    exit_code: exit_code.or(r.exit_code),
                    duration_ms,
                });
            }
            e => out.push(e),
        }
    }
    out
}

/// Keeps a subagent's own words out of a headless turn's answer.
///
/// Grok prints them like the answer's: same session id, `parent_tool_use_id`
/// null (2.0.25 and 2.0.31, 2026-12-30). But the model can't go on before every
/// call of its message has its result, so what is said while a
/// `spawn_subagent` call is open is the subagent's. One started in the
/// background has its result at once, and its words can't be told apart.
#[derive(Default)]
pub struct SubagentWords {
    open: std::collections::HashSet<String>,
}

impl SubagentWords {
    /// `evs` = what `engine::parse_event` made of `line`
    pub fn on_line(&mut self, line: &str, mut evs: Vec<StreamEvent>) -> Vec<StreamEvent> {
        // (the message that makes the call may say something itself: it is
        // looked at before its call counts)
        if !self.open.is_empty() {
            evs.retain(|e| {
                !matches!(e, StreamEvent::TextDelta { .. } | StreamEvent::Text { .. } | StreamEvent::ReasoningDelta { .. } | StreamEvent::Reasoning { .. })
            });
        }
        if !line.contains("\"spawn_subagent\"") && (self.open.is_empty() || !line.contains("\"tool_result\"")) {
            return evs;
        }
        let v: Value = serde_json::from_str(line).unwrap_or_default();
        for b in v.pointer("/message/content").and_then(Value::as_array).into_iter().flatten() {
            match (v["type"].as_str(), b["type"].as_str()) {
                (Some("assistant"), Some("tool_use")) if b["name"] == "spawn_subagent" => {
                    self.open.extend(b["id"].as_str().map(String::from));
                }
                (Some("user"), Some("tool_result")) => {
                    self.open.remove(b["tool_use_id"].as_str().unwrap_or_default());
                }
                _ => {}
            }
        }
        evs
    }
}

#[derive(Default)]
struct Found {
    known: bool,
    text: Option<String>,
    exit_code: Option<i64>,
    plan: Option<StreamEvent>,
}

fn result(text: &str) -> Found {
    let known = |text: Option<String>| Found { known: true, text, ..Default::default() };
    let Ok(v) = serde_json::from_str::<Value>(text.trim()) else { return Found::default() };
    // `[{"type":"content","content":{"type":"text","text":…}}]`
    if let Some(parts) = v.as_array().filter(|p| !p.is_empty()) {
        let texts: Option<Vec<&str>> = parts.iter().map(|p| if p["type"] == "content" { p["content"]["text"].as_str() } else { None }).collect();
        return texts.map(|t| known(Some(t.join("\n")))).unwrap_or_default();
    }
    let Some(o) = v.as_object() else { return Found::default() };
    if o.len() == 1 {
        if let Some(e) = v["error"].as_str() {
            return known(Some(e.into()));
        }
        // 2.x's CreatePlan names the file it wrote
        if let Some(uri) = v["planUri"].as_str() {
            return known(plan_text(uri, dirs::home_dir().as_deref()));
        }
    }
    let s = |p: &str| v.pointer(p).and_then(Value::as_str).map(String::from);
    let found = match v["type"].as_str().unwrap_or_default() {
        "Bash" => {
            let code = v["exit_code"].as_i64();
            let out = s("/output_for_prompt").unwrap_or_default();
            // (1.x starts it with the code)
            let out = code.and_then(|c| out.strip_prefix(&format!("exit: {c}\n")).map(String::from)).unwrap_or(out);
            return Found { known: true, text: Some(out), exit_code: code, plan: None };
        }
        "Todo" => {
            let items = v.pointer("/TodosUpdated/todos").and_then(Value::as_array).map(|t| crate::engine::plan_items(t)).unwrap_or_default();
            let text = s("/TodosUpdated/summary_for_prompt");
            return Found { known: text.is_some(), text, exit_code: None, plan: (!items.is_empty()).then_some(StreamEvent::Plan { items }) };
        }
        // the picture itself rides beside it
        "ReadFile" if v.get("ImageContent").is_some() => return known(None),
        "ReadFile" => s("/FileContent/raw_output").or_else(|| s("/FileContent/content")).or_else(|| s("/FileNotFound")),
        "SearchReplace" => s("/EditsApplied/tool_output_for_prompt").or_else(|| s("/NoMatchesFound/message")),
        "ListDir" => s("/Content/content"),
        "SearchTool" => s("/content"),
        "GrepSearch" => Some(matches(&v)),
        "BackgroundTaskStarted" => s("/summary"),
        "SubagentCompleted" => s("/output"),
        "AskUserQuestion" => s("/UserAnswered/message"),
        "EnterPlanMode" => s("/Entered/message"),
        "ExitPlanMode" => s("/PlanReady/plan_content").or_else(|| s("/EmptyPlan/message")),
        _ => None,
    };
    if found.is_some() {
        known(found)
    } else {
        Found::default()
    }
}

/// `file:line:text` per match (2.x), or what 1.x printed (its bytes)
fn matches(v: &Value) -> String {
    let bytes: Vec<u8> = v["stdout"].as_array().into_iter().flatten().filter_map(|b| b.as_u64().and_then(|b| u8::try_from(b).ok())).collect();
    if !bytes.is_empty() {
        return String::from_utf8_lossy(&bytes).into_owned();
    }
    let mut out = String::new();
    for f in v["file_matches"].as_array().into_iter().flatten() {
        let path = f["path"].as_str().unwrap_or_default();
        let lines = f["matches"].as_array().map(Vec::as_slice).unwrap_or_default();
        if lines.is_empty() {
            out.push_str(&format!("{path}\n"));
        }
        for m in lines {
            out.push_str(&format!("{path}:{}:{}\n", m["line_number"], m["content"].as_str().unwrap_or_default()));
        }
    }
    out
}

/// The plan file Grok 2 says it wrote: read only where it keeps plans,
/// whatever the stream names
fn plan_text(uri: &str, home: Option<&std::path::Path>) -> Option<String> {
    use std::io::Read;
    let file = tauri::Url::parse(uri).ok().filter(|u| u.scheme() == "file")?.to_file_path().ok()?;
    let plans = std::fs::canonicalize(home?.join(".cursor").join("plans")).ok()?;
    let file = std::fs::canonicalize(file).ok()?;
    if !file.starts_with(&plans) || !file.is_file() || file.extension().is_none_or(|e| e != "md") {
        return None;
    }
    let mut text = Vec::new();
    std::fs::File::open(file).ok()?.take(200_000).read_to_end(&mut text).ok()?;
    Some(String::from_utf8_lossy(&text).into_owned())
}

/// Whether a failed tool result is Grok turning the action down because nobody
/// can approve it in a headless turn. The turn ends there, with only the word
/// `cancelled` as its error.
pub fn refused(output: Option<&str>) -> bool {
    output.is_some_and(|o| o.contains("No one can approve this action in a non-interactive session") || o.contains("User cancelled the execution for tool"))
}

/// Said instead of that word; `src/lib/turn-error.ts` shows it in the UI's
/// language by its first sentence.
pub const NEEDS_APPROVAL: &str = "Grok Build stopped at a step that needs approval, and nobody could be asked here. Choose YOLO as its mode to allow such steps, or send the message yourself with Grok Build up to date: then it asks in the chat.";

/// The same in YOLO, where only a hook or a rule of the person's asks
pub const HOOK_NEEDS_APPROVAL: &str = "Grok Build stopped: a hook or rule you set up asks for approval of a step, which it can't ask for in this mode. Change that hook or rule to go on.";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::parse_event;
    use crate::model::Provider;

    fn ev(line: &Value) -> Vec<StreamEvent> {
        parse_event(Provider::Grok, &line.to_string())
    }

    /// what a headless turn's lines leave in the answer
    fn said(lines: &[Value]) -> String {
        let (mut subs, mut live) = (SubagentWords::default(), crate::live_text::LiveText::default());
        let mut out = String::new();
        for l in lines.iter().map(Value::to_string) {
            for e in live.on_line(&l, subs.on_line(&l, parse_event(Provider::Grok, &l))) {
                match e {
                    StreamEvent::TextDelta { text } | StreamEvent::Text { text } | StreamEvent::ReasoningDelta { text } | StreamEvent::Reasoning { text } => out.push_str(&text),
                    StreamEvent::ToolStart { name, .. } => out.push_str(&format!("[{name}]")),
                    _ => {}
                }
            }
        }
        out
    }

    /// the lines of 2.0.31: nothing on them says whose words they are
    #[test]
    fn a_subagents_words_stay_out_of_the_answer() {
        let msg = |blocks: Value| json!({"type": "assistant", "message": {"id": "m", "role": "assistant", "content": blocks}, "parent_tool_use_id": null, "session_id": "s"});
        let piece = |t: &str| json!({"type": "stream_event", "event": {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": t}}, "parent_tool_use_id": null, "session_id": "s"});
        let opens = || json!({"type": "stream_event", "event": {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}, "parent_tool_use_id": null, "session_id": "s"});
        let text = |t: &str| json!({"type": "text", "text": t});
        let spawn = |id: &str| json!({"type": "tool_use", "id": id, "name": "spawn_subagent", "input": {"description": "look", "prompt": "p"}});
        let run = json!({"type": "tool_use", "id": "r", "name": "run_terminal_command", "input": {"command": "ls"}});
        let done = |id: &str| json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": id, "content": "{}"}]}, "parent_tool_use_id": null, "session_id": "s"});
        let both = [
            opens(),
            piece("I'll ask two."),
            msg(json!([text("I'll ask two."), spawn("a"), spawn("b")])),
            msg(json!([run])),
            done("r"),
            opens(),
            piece("first sub"),
            msg(json!([text("first sub")])),
            done("a"),
            // without the pieces, and its thinking
            msg(json!([{"type": "thinking", "thinking": "hm"}, text("second sub")])),
            done("b"),
            opens(),
            piece("Main is done."),
            msg(json!([text("Main is done.")])),
        ];
        assert_eq!(said(&both), "I'll ask two.[spawn_subagent][spawn_subagent][Bash]Main is done.");
        // in the background: its result comes at once, and nothing is held back
        assert_eq!(said(&[msg(json!([spawn("a")])), done("a"), msg(json!([text("The answer.")]))]), "[spawn_subagent]The answer.");
        // an answer that only names the tool opens nothing
        assert_eq!(said(&[msg(json!([text("\"spawn_subagent\"")])), msg(json!([text(" goes on")]))]), "\"spawn_subagent\" goes on");
    }

    /// REAL=<file of lines a Grok printed>
    #[test]
    #[ignore]
    fn probe_real_lines() {
        let f = std::fs::read_to_string(std::env::var("REAL").unwrap()).unwrap();
        println!("SAID {:?}", said(&f.lines().filter_map(|l| serde_json::from_str(l).ok()).collect::<Vec<_>>()));
    }

    fn call(name: &str, input: Value) -> Vec<StreamEvent> {
        ev(&json!({"type": "assistant", "message": {"id": "m", "role": "assistant", "content": [{"type": "tool_use", "id": "c1", "name": name, "input": input}]}, "parent_tool_use_id": null, "session_id": "s"}))
    }

    fn end(result: Value, is_error: bool) -> (bool, Option<String>, Option<i64>) {
        let e = ev(&json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "c1", "content": result.to_string(), "is_error": is_error}]}, "parent_tool_use_id": null, "session_id": "s"}));
        e.into_iter()
            .find_map(|e| match e {
                StreamEvent::ToolEnd { ok, output, exit_code, .. } => Some((ok, output, exit_code)),
                _ => None,
            })
            .expect("the call's end")
    }

    #[test]
    fn calls_become_the_rows_the_chat_knows() {
        let row = |name: &str, input: Value| {
            call(name, input)
                .into_iter()
                .find_map(|e| match e {
                    StreamEvent::ToolStart { name, detail, body, .. } => Some((name, detail, body)),
                    _ => None,
                })
                .expect("a row")
        };
        assert_eq!(row("run_terminal_command", json!({"command": "ls -la", "description": "List"})), ("Bash".into(), "ls -la".into(), None));
        assert_eq!(row("read_file", json!({"target_file": "/a/b.txt"})), ("Read".into(), "/a/b.txt".into(), None));
        assert_eq!(row("write", json!({"file_path": "/a/n.md", "content": "# Hi"})), ("Write".into(), "/a/n.md".into(), Some("# Hi".into())));
        assert_eq!(row("search_replace", json!({"file_path": "/a/n.md", "old_string": "x", "new_string": "y"})), ("Edit".into(), "/a/n.md".into(), Some("y".into())));
        assert_eq!(row("grep", json!({"pattern": "two"})).1, "two");
        assert_eq!(row("spawn_subagent", json!({"prompt": "p".repeat(500), "description": "Find the bug"})).1, r#"{"description":"Find the bug"}"#);
        assert_eq!(row("Delete", json!({"path": "/a/n.md"})).0, "Delete");
        assert_eq!(row("Execute", json!({"code": "1+1"})).0, "Execute");
        assert_eq!(row("Execute", json!({"code": "await CallMcpTool({server:'renviel',toolName:'show_visual'})"})).0, "mcp__renviel__show_visual");
        assert!(call("todo_write", json!({})).iter().all(|e| !matches!(e, StreamEvent::ToolStart { .. })), "its plan comes with the result");
        assert!(call("todo_write", json!({"merge": false, "todos": [{"content": "One", "status": "pending"}]})).iter().any(|e| matches!(e, StreamEvent::Plan { .. })));
        for part in [json!({"merge": true, "todos": [{"id": "1", "status": "completed"}]}), json!({"todos": [{"id": "1", "content": "One", "status": "completed"}]})] {
            assert!(call("todo_write", part).iter().all(|e| !matches!(e, StreamEvent::ToolStart { .. } | StreamEvent::Plan { .. })), "only a change: the result has the list");
        }
    }

    #[test]
    fn results_are_the_text_they_hold() {
        let text = |r: Value| end(r, false).1;
        let some = |s: &str| Some(s.to_string());
        // both generations' command, a failed one, one without output
        assert_eq!(end(json!({"type": "Bash", "output": [65, 10], "output_for_prompt": "exit: 0\nA\n", "exit_code": 0}), false), (true, some("A\n"), Some(0)));
        assert_eq!(end(json!({"type": "Bash", "output": [65, 10], "output_for_prompt": "A\n", "exit_code": 0}), false), (true, some("A\n"), Some(0)));
        assert_eq!(end(json!({"type": "Bash", "output": [], "output_for_prompt": "exit: 2\nno\n", "exit_code": 2}), false), (false, some("no\n"), Some(2)));
        assert_eq!(end(json!({"type": "Bash", "output": [], "output_for_prompt": "exit: 0\n", "exit_code": 0}), false), (true, None, Some(0)));
        assert_eq!(text(json!({"type": "ReadFile", "FileContent": {"content": "1→one\n", "raw_output": "one\n"}})), some("one\n"));
        assert_eq!(end(json!({"type": "ReadFile", "FileNotFound": "Error: x does not exist."}), true), (false, some("Error: x does not exist."), None));
        assert_eq!(text(json!({"type": "SearchReplace", "EditsApplied": {"tool_output_for_prompt": "Updated."}})), some("Updated."));
        assert_eq!(text(json!({"type": "SearchReplace", "NoMatchesFound": {"message": "Not found."}})), some("Not found."));
        assert_eq!(text(json!({"type": "ListDir", "Content": {"content": "a.txt"}})), some("a.txt"));
        assert_eq!(text(json!({"type": "GrepSearch", "stdout": [97, 10]})), some("a\n"));
        assert_eq!(text(json!({"type": "GrepSearch", "stdout": [], "file_matches": [{"path": "/a.txt", "matches": [{"line_number": 2, "content": "two"}]}]})), some("/a.txt:2:two\n"));
        assert_eq!(text(json!({"type": "SubagentCompleted", "output": "Done."})), some("Done."));
        assert_eq!(text(json!({"type": "BackgroundTaskStarted", "summary": "Started"})), some("Started"));
        assert_eq!(text(json!({"type": "ExitPlanMode", "PlanReady": {"message": "ok", "plan_content": "# Plan"}})), some("# Plan"));
        assert_eq!(text(json!([{"type": "content", "content": {"type": "text", "text": "Script completed"}}])), some("Script completed"));
        assert_eq!(end(json!({"error": "No."}), true), (false, some("No."), None));
        // a server's answer as before, its error too
        assert_eq!(text(json!({"type": "MCP", "tool_name": "t", "server_name": "s", "output": {"OkayOutput": "hi"}})), some("hi"));
        assert_eq!(end(json!({"type": "MCP", "tool_name": "t", "server_name": "s", "output": {"Error": "broke"}, "is_error": true}), true).1, some("broke"));
        // which may look like one of Grok's own results
        for theirs in [r#"{"type":"Bash","exit_code":1,"output_for_prompt":"log"}"#, r#"{"error":""}"#, r#"{"planUri":"x"}"#] {
            assert_eq!(end(json!({"type": "MCP", "tool_name": "t", "server_name": "s", "output": {"OkayOutput": theirs}}), false), (true, some(theirs), None));
        }
        // anything else as Grok printed it
        for odd in [json!({"type": "New", "a": 1}), json!({"error": "x", "b": 1}), json!([1, 2]), json!({"type": "ReadFile", "Else": 1})] {
            assert_eq!(text(odd.clone()), Some(odd.to_string()));
        }
    }

    #[test]
    fn a_todo_result_is_the_plan() {
        let r = json!({"type": "Todo", "TodosUpdated": {"summary_for_prompt": "- [pending] 1: One", "todos": [{"content": "One", "status": "in_progress"}, {"content": "Two", "status": "pending"}]}});
        let e = ev(&json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "c1", "content": r.to_string()}]}, "parent_tool_use_id": null}));
        let items = e.iter().find_map(|e| if let StreamEvent::Plan { items } = e { Some(items) } else { None }).expect("a plan");
        assert_eq!(items.len(), 2);
    }

    #[test]
    fn a_turn_of_several_requests_doesnt_say_how_full_it_is() {
        let ctx = |n: u64| {
            ev(&json!({"type": "result", "subtype": "success", "is_error": false, "num_turns": n, "result": "x", "modelUsage": {"m": {"inputTokens": 1300, "outputTokens": 40, "contextWindow": 200000}}}))
                .into_iter()
                .find_map(|e| if let StreamEvent::Context { used, window } = e { Some((used, window)) } else { None })
        };
        assert_eq!((ctx(1), ctx(3)), (Some((1340, 200_000)), Some((0, 200_000))));
    }

    #[test]
    fn a_refused_step_is_told_from_a_failed_one() {
        for t in [
            "No one can approve this action in a non-interactive session, so it was not run. Do not retry it.",
            "User rejected MCP: demo-say_hi - No one can approve this action in a non-interactive session, so it was not run. Do not retry it.",
            "User cancelled the execution for tool `search_replace`",
        ] {
            let (ok, out, _) = end(json!([{"type": "content", "content": {"type": "text", "text": t}}]), true);
            assert!(!ok && refused(out.as_deref()), "{t}");
        }
        assert!(!refused(Some("File not found")) && !refused(None));
        // the word it ends with, which the runner replaces
        let e = ev(&json!({"type": "result", "subtype": "error_during_execution", "is_error": true, "num_turns": 2, "stop_reason": "cancelled", "errors": ["cancelled"], "session_id": "s"}));
        assert!(e.iter().any(|e| matches!(e, StreamEvent::Error { message } if message.trim() == "cancelled")), "{e:?}");
    }

    #[test]
    fn a_plan_file_is_read_only_from_the_plans_folder() {
        let home = std::env::temp_dir().join(format!("rv-grok-plan-{}", std::process::id()));
        let plans = home.join(".cursor").join("plans");
        std::fs::create_dir_all(&plans).unwrap();
        std::fs::write(plans.join("my plan.plan.md"), "# Plan\n").unwrap();
        std::fs::write(plans.join("key.txt"), "k").unwrap();
        std::fs::write(home.join("secret.md"), "s").unwrap();
        let read = |p: std::path::PathBuf| plan_text(tauri::Url::from_file_path(p).unwrap().as_str(), Some(&home));
        assert_eq!(read(plans.join("my plan.plan.md")).as_deref(), Some("# Plan\n"));
        assert_eq!(read(plans.join("key.txt")), None);
        assert_eq!(read(home.join("secret.md")), None);
        assert_eq!(plan_text(&format!("file://{}/../../secret.md", plans.display()), Some(&home)), None);
        assert_eq!(plan_text("https://x.dev/a.md", Some(&home)), None);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(home.join("secret.md"), plans.join("link.md")).unwrap();
            assert_eq!(read(plans.join("link.md")), None);
        }
        let _ = std::fs::remove_dir_all(&home);
    }
}
