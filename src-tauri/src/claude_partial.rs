//! Progressive bodies for Claude's file-writing tool calls while they stream.
//!
//! With `--include-partial-messages` Claude Code forwards the API's stream
//! events: a `content_block_start` with a `tool_use` block (id, name), then
//! `content_block_delta` lines whose `input_json_delta.partial_json` pieces
//! concatenate to the tool's input JSON. The full `assistant` line with the
//! complete `tool_use` follows — probed on claude 2.1.289, it arrives BEFORE
//! that block's `content_block_stop` — and becomes the final `ToolStart`.
//!
//! [`ToolStream`] lives for one attempt (`run_attempt`, Claude only). For
//! Write / Edit / MultiEdit / NotebookEdit it adds `ToolStart` updates (same
//! id) whose body is read from the incomplete JSON, at most one per
//! [`EMIT_EVERY`] bytes of new input (plus one as soon as the file path is
//! complete). Once the assistant line carried a call, that call is done here,
//! so a later update can never replace the complete one.

use crate::model::StreamEvent;
use serde_json::Value;
use std::collections::HashMap;

/// new input bytes between two updates of one call
pub const EMIT_EVERY: usize = 400;
/// the same cap `engine::tool_code_body` applies
const BODY_CAP: usize = 20_000;
/// what is kept of one call's input (a huge Write stops growing here)
const JSON_CAP: usize = 400_000;

struct Block {
    id: String,
    name: String,
    json: String,
    /// `json.len()` at the last update
    emitted: usize,
    /// an update went out once the file path was complete
    path_seen: bool,
    /// the last update's body was already at BODY_CAP: later ones would be
    /// the same
    capped: bool,
}

#[derive(Default)]
pub struct ToolStream {
    /// per content-block index of the current message
    blocks: HashMap<u64, Block>,
}

fn file_tool(name: &str) -> bool {
    matches!(name, "Write" | "Edit" | "MultiEdit" | "NotebookEdit")
}

impl ToolStream {
    /// `evs` = what `engine::parse_event` made of `line`; updates are added
    /// after them.
    pub fn on_line(&mut self, line: &str, mut evs: Vec<StreamEvent>) -> Vec<StreamEvent> {
        // cheap filter: only stream events and assistant lines matter
        if !line.contains("\"stream_event\"") && !line.contains("\"assistant\"") {
            return evs;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { return evs };
        // a subagent's lines are its own (parse_claude gives them no rows)
        if v.get("parent_tool_use_id").and_then(|p| p.as_str()).is_some() {
            return evs;
        }
        match v.get("type").and_then(|t| t.as_str()) {
            Some("assistant") => {
                // the complete call: nothing more from the stream for it
                for b in v.pointer("/message/content").and_then(|c| c.as_array()).into_iter().flatten() {
                    if let Some(id) = b.get("id").and_then(|i| i.as_str()) {
                        self.blocks.retain(|_, blk| blk.id != id);
                    }
                }
            }
            Some("stream_event") => {
                if let Some(ev) = self.on_event(&v["event"]) {
                    evs.push(ev);
                }
            }
            _ => {}
        }
        evs
    }

    fn on_event(&mut self, e: &Value) -> Option<StreamEvent> {
        let index = e.get("index").and_then(|i| i.as_u64());
        match e.get("type").and_then(|t| t.as_str())? {
            "message_start" => {
                self.blocks.clear();
                None
            }
            "content_block_start" => {
                let b = e.get("content_block")?;
                if b.get("type").and_then(|t| t.as_str()) != Some("tool_use") {
                    return None;
                }
                let name = b.get("name").and_then(|n| n.as_str()).unwrap_or("");
                let id = b.get("id").and_then(|i| i.as_str()).unwrap_or("");
                if file_tool(name) && !id.is_empty() {
                    self.blocks.insert(
                        index?,
                        Block { id: id.into(), name: name.into(), json: String::new(), emitted: 0, path_seen: false, capped: false },
                    );
                }
                None
            }
            "content_block_delta" => {
                let d = e.get("delta")?;
                if d.get("type").and_then(|t| t.as_str()) != Some("input_json_delta") {
                    return None;
                }
                let blk = self.blocks.get_mut(&index?)?;
                let piece = d.get("partial_json").and_then(|p| p.as_str())?;
                if blk.json.len() >= JSON_CAP {
                    return None;
                }
                blk.json.push_str(piece);
                // read only when an update may go out: reading the whole input
                // at every piece was quadratic (a 100 KB Write: 228 ms of CPU)
                let due = blk.json.len() - blk.emitted >= EMIT_EVERY;
                if blk.capped || (blk.path_seen && !due) {
                    return None;
                }
                let fields = partial_fields(&blk.json);
                let path_now = !blk.path_seen && !detail(&fields).is_empty();
                if path_now || due {
                    blk.path_seen |= path_now;
                    blk.emitted = blk.json.len();
                    let ev = update(blk, &fields);
                    if let StreamEvent::ToolStart { body: Some(b), .. } = &ev {
                        blk.capped = b.chars().count() >= BODY_CAP;
                    }
                    return Some(ev);
                }
                None
            }
            // the assistant line normally came first (and removed the block);
            // if not, what is left goes out once
            "content_block_stop" => {
                let blk = self.blocks.remove(&index?)?;
                if blk.json.len() == blk.emitted {
                    return None;
                }
                let fields = partial_fields(&blk.json);
                Some(update(&blk, &fields))
            }
            _ => None,
        }
    }
}

fn update(b: &Block, fields: &[Field]) -> StreamEvent {
    StreamEvent::ToolStart { id: b.id.clone(), name: b.name.clone(), detail: detail(fields), body: body(&b.name, fields) }
}

fn detail(fields: &[Field]) -> String {
    fields
        .iter()
        .find(|f| f.complete && (f.key == "file_path" || f.key == "notebook_path"))
        .map(|f| f.value.clone())
        .unwrap_or_default()
}

fn body(name: &str, fields: &[Field]) -> Option<String> {
    let text = match name {
        "MultiEdit" => {
            let parts: Vec<&str> =
                fields.iter().filter(|f| f.key == "new_string" && !f.value.is_empty()).map(|f| f.value.as_str()).collect();
            parts.join("\n")
        }
        "Write" => first(fields, &["content"]),
        "Edit" => first(fields, &["new_string"]),
        "NotebookEdit" => first(fields, &["new_source"]),
        _ => String::new(),
    };
    (!text.is_empty()).then(|| text.chars().take(BODY_CAP).collect())
}

fn first(fields: &[Field], keys: &[&str]) -> String {
    fields.iter().find(|f| keys.contains(&f.key.as_str())).map(|f| f.value.clone()).unwrap_or_default()
}

/// A string value read from (possibly incomplete) JSON, with the key it
/// follows (at any depth).
#[derive(Debug, PartialEq)]
pub struct Field {
    pub key: String,
    pub value: String,
    /// the closing quote was read
    pub complete: bool,
}

/// Every `"key": "string"` pair of `json` read so far, values unescaped; an
/// unfinished last value is included with `complete: false` (a cut escape is
/// left out). Non-string values are skipped. Never fails: garbage gives
/// fewer fields.
pub fn partial_fields(json: &str) -> Vec<Field> {
    let mut out = Vec::new();
    let mut it = json.chars().peekable();
    // a key whose value hasn't been read yet
    let mut key: Option<String> = None;
    while let Some(c) = it.next() {
        if c != '"' {
            // a non-string value (number, object…) after a key: no field
            if !c.is_whitespace() && c != ':' {
                key = None;
            }
            continue;
        }
        let (s, complete) = read_string(&mut it);
        if let Some(k) = key.take() {
            out.push(Field { key: k, value: s, complete });
            if !complete {
                break;
            }
            continue;
        }
        if !complete {
            break;
        }
        while it.peek().is_some_and(|c| c.is_whitespace()) {
            it.next();
        }
        if it.peek() == Some(&':') {
            it.next();
            key = Some(s);
        }
    }
    out
}

/// After the opening quote: the string's text up to its closing quote (or the
/// end), unescaped, and whether the quote was found.
fn read_string(it: &mut std::iter::Peekable<std::str::Chars>) -> (String, bool) {
    let mut s = String::new();
    while let Some(c) = it.next() {
        match c {
            '"' => return (s, true),
            '\\' => {
                let Some(e) = it.next() else { return (s, false) };
                match e {
                    'n' => s.push('\n'),
                    't' => s.push('\t'),
                    'r' => s.push('\r'),
                    'b' => s.push('\u{8}'),
                    'f' => s.push('\u{c}'),
                    'u' => {
                        let Some(hi) = hex4(it) else { return (s, false) };
                        if (0xD800..0xDC00).contains(&hi) {
                            // a surrogate pair: `\uD83D\uDE00`
                            if it.peek().is_none() {
                                return (s, false);
                            }
                            if it.peek() == Some(&'\\') {
                                it.next();
                                match it.next() {
                                    None => return (s, false),
                                    Some('u') => {
                                        let Some(lo) = hex4(it) else { return (s, false) };
                                        let cp = 0x10000 + ((hi - 0xD800) << 10) + (lo.wrapping_sub(0xDC00) & 0x3FF);
                                        s.push(char::from_u32(cp).unwrap_or('\u{FFFD}'));
                                    }
                                    Some(other) => {
                                        s.push('\u{FFFD}');
                                        s.push(other);
                                    }
                                }
                            } else {
                                s.push('\u{FFFD}');
                            }
                        } else {
                            s.push(char::from_u32(hi).unwrap_or('\u{FFFD}'));
                        }
                    }
                    // `\"`, `\\`, `\/` and anything unknown: the character itself
                    other => s.push(other),
                }
            }
            c => s.push(c),
        }
    }
    (s, false)
}

/// Four hex digits; None when the input ends first (or isn't hex).
fn hex4(it: &mut std::iter::Peekable<std::str::Chars>) -> Option<u32> {
    let mut n = 0u32;
    for _ in 0..4 {
        n = n * 16 + it.next()?.to_digit(16)?;
    }
    Some(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(key: &str, value: &str, complete: bool) -> Field {
        Field { key: key.into(), value: value.into(), complete }
    }

    #[test]
    fn reads_partial_json() {
        assert_eq!(partial_fields(""), vec![]);
        assert_eq!(partial_fields("{\"file_pat"), vec![]);
        assert_eq!(partial_fields("{\"file_path\": \"/a/b"), vec![f("file_path", "/a/b", false)]);
        assert_eq!(
            partial_fields(r#"{"file_path": "/a.txt", "content": "line1\nl"#),
            vec![f("file_path", "/a.txt", true), f("content", "line1\nl", false)]
        );
        // non-string values are skipped, a key at any depth counts
        assert_eq!(
            partial_fields(r#"{"replace_all": false, "n": 3, "edits": [{"old_string": "a", "new_string": "b"}, {"new_string": "c"#),
            vec![f("old_string", "a", true), f("new_string", "b", true), f("new_string", "c", false)]
        );
        // strings inside arrays are no fields
        assert_eq!(partial_fields(r#"{"a": ["x", "y"], "b": "z"}"#), vec![f("b", "z", true)]);
    }

    #[test]
    fn unescapes_and_drops_cut_escapes() {
        assert_eq!(partial_fields(r#"{"content": "q\"x\\y\/\tz"}"#)[0].value, "q\"x\\y/\tz");
        // a trailing backslash or a cut \u is left out
        assert_eq!(partial_fields(r#"{"content": "ab\"#)[0], f("content", "ab", false));
        assert_eq!(partial_fields(r#"{"content": "ab\u00"#)[0], f("content", "ab", false));
        assert_eq!(partial_fields(r#"{"content": "\u00e9\u00fc"}"#)[0].value, "éü");
        // a surrogate pair, whole and cut in half
        assert_eq!(partial_fields(r#"{"content": "\ud83d\ude00!"}"#)[0].value, "😀!");
        assert_eq!(partial_fields(r#"{"content": "x\ud83d"#)[0], f("content", "x", false));
        assert_eq!(partial_fields(r#"{"content": "x\ud83d\u"#)[0], f("content", "x", false));
        // raw (unescaped) unicode as Claude streams it
        assert_eq!(partial_fields("{\"content\": \"é ünï 漢字"), vec![f("content", "é ünï 漢字", false)]);
    }

    #[test]
    fn garbage_never_panics() {
        for g in ["\\", "\"", "\":\"", "}}}{{", "\"a\":\"\\u", "\"a\":\"\\uZZZZ\"", "\"a\":\"\\ud800\\x\"", ":\"\"\"", "\u{0}\"k\":\"\\"] {
            let _ = partial_fields(g);
        }
        assert_eq!(partial_fields(r#""a":"\ud800\x""#)[0].value, "\u{FFFD}x");
    }

    /// Trimmed copies of what claude 2.1.289 printed against
    /// scripts/fake-anthropic.py (`FAKE_JSON_CHUNK=10`, prompt
    /// `WRITE:[a.txt|line1\nline2 "q" é ünï]`): the tool_use block start,
    /// its input_json_delta pieces, then the full assistant line BEFORE the
    /// block's content_block_stop.
    fn ev(e: &str) -> String {
        format!(r#"{{"type":"stream_event","event":{e},"session_id":"s","parent_tool_use_id":null,"uuid":"u"}}"#)
    }
    fn delta(i: u64, piece: &str) -> String {
        let p = serde_json::to_string(piece).unwrap();
        ev(&format!(r#"{{"type":"content_block_delta","index":{i},"delta":{{"type":"input_json_delta","partial_json":{p}}}}}"#))
    }
    fn start(i: u64, id: &str, name: &str) -> String {
        ev(&format!(r#"{{"type":"content_block_start","index":{i},"content_block":{{"type":"tool_use","id":"{id}","name":"{name}","input":{{}}}}}}"#))
    }

    fn run(ts: &mut ToolStream, lines: &[String]) -> Vec<StreamEvent> {
        lines.iter().flat_map(|l| ts.on_line(l, Vec::new())).collect()
    }

    fn bodies(evs: &[StreamEvent]) -> Vec<(String, String, Option<String>)> {
        evs.iter()
            .filter_map(|e| match e {
                StreamEvent::ToolStart { id, detail, body, .. } => Some((id.clone(), detail.clone(), body.clone())),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn real_write_stream_and_the_final_line_wins() {
        let mut ts = ToolStream::default();
        let mut lines = vec![
            ev(r#"{"type":"message_start","message":{"id":"msg_fake1","type":"message","role":"assistant","content":[],"usage":{"input_tokens":120,"output_tokens":1}}}"#),
            ev(r#"{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#),
            ev(r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Running 1 tool call(s)."}}"#),
            ev(r#"{"type":"content_block_stop","index":0}"#),
            start(1, "toolu_fake0001", "Write"),
        ];
        for p in ["{\"file_pat", "h\": \"/w/a", ".txt\", ", "\"content\":", " \"line1\\nl", "ine2 \\\"q\\\"", " é ünï\"}"] {
            lines.push(delta(1, p));
        }
        let evs = run(&mut ts, &lines);
        // one update once the path is whole; under 400 bytes nothing more
        assert_eq!(bodies(&evs), vec![("toolu_fake0001".into(), "/w/a.txt".into(), None)]);
        // the assistant line, then the block stop: no update after it
        let tail = run(
            &mut ts,
            &[
                r#"{"type":"assistant","message":{"id":"msg_fake1","content":[{"type":"tool_use","id":"toolu_fake0001","name":"Write","input":{"file_path":"/w/a.txt","content":"x"}}]},"parent_tool_use_id":null,"session_id":"s"}"#.to_string(),
                ev(r#"{"type":"content_block_stop","index":1}"#),
            ],
        );
        assert!(tail.is_empty(), "{tail:?}");
    }

    /// What run_attempt does: parse_event, then the stream's updates. The
    /// full call (from the assistant line) is the last ToolStart of its id.
    fn pipeline(lines: &[String]) -> Vec<StreamEvent> {
        let mut ts = ToolStream::default();
        lines
            .iter()
            .flat_map(|l| ts.on_line(l, crate::engine::parse_event(crate::model::Provider::Claude, l)))
            .collect()
    }

    #[test]
    fn the_full_call_is_last_through_parse_event() {
        let mut lines = vec![start(1, "toolu_1", "Write"), delta(1, r#"{"file_path": "/w/a.txt", "content": ""#)];
        for _ in 0..50 {
            lines.push(delta(1, "0123456789"));
        }
        lines.push(delta(1, "\"}"));
        let full = format!("{{\"file_path\":\"/w/a.txt\",\"content\":\"{}\"}}", "0123456789".repeat(50));
        lines.push(format!(
            r#"{{"type":"assistant","message":{{"id":"m","role":"assistant","content":[{{"type":"tool_use","id":"toolu_1","name":"Write","input":{full}}}]}},"parent_tool_use_id":null,"session_id":"s"}}"#
        ));
        lines.push(ev(r#"{"type":"content_block_stop","index":1}"#));
        let b = bodies(&pipeline(&lines));
        assert!(b.len() >= 3, "{b:?}");
        let last = b.last().unwrap();
        assert_eq!(last.2.as_ref().unwrap().len(), 500);
        assert_eq!(last.1, "/w/a.txt");
    }

    /// `RENVIEL_CLAUDE_STREAM=<a claude stream-json capture> cargo test
    /// real_claude_stream -- --ignored --nocapture`: prints every ToolStart
    /// the runner would get (capture: scripts/fake-anthropic.py with
    /// FAKE_JSON_CHUNK, `claude -p … --output-format stream-json --verbose
    /// --include-partial-messages`).
    #[test]
    #[ignore]
    fn real_claude_stream() {
        let path = std::env::var("RENVIEL_CLAUDE_STREAM").expect("RENVIEL_CLAUDE_STREAM");
        let lines: Vec<String> = std::fs::read_to_string(path).unwrap().lines().map(String::from).collect();
        let b = bodies(&pipeline(&lines));
        for (id, detail, body) in &b {
            println!("{id} {detail} body={:?}", body.as_ref().map(|s| (s.chars().count(), s.chars().rev().take(30).collect::<String>().chars().rev().collect::<String>())));
        }
        assert!(b.len() >= 2, "no streamed update before the full call");
    }

    #[test]
    fn throttles_and_flushes_on_stop() {
        let mut ts = ToolStream::default();
        let mut lines = vec![start(0, "t1", "Write"), delta(0, r#"{"file_path": "/a", "content": ""#)];
        for _ in 0..100 {
            lines.push(delta(0, "0123456789"));
        }
        let evs = run(&mut ts, &lines);
        let b = bodies(&evs);
        // path update + 1000 bytes / 400 = 2 more
        assert_eq!(b.len(), 3, "{b:?}");
        // the first piece's 32 bytes, then updates at 432 and 832 bytes
        assert_eq!(b[1].2.as_ref().unwrap().len(), 400);
        assert_eq!(b[2].2.as_ref().unwrap().len(), 800);
        assert!(b[2].2.as_ref().unwrap().starts_with("0123456789"));
        // no assistant line came: the stop sends what is left, once
        let tail = run(&mut ts, &[delta(0, "ab\"}"), ev(r#"{"type":"content_block_stop","index":0}"#)]);
        let tb = bodies(&tail);
        assert_eq!(tb.len(), 1);
        assert_eq!(tb[0].2.as_ref().unwrap().len(), 1002);
        assert!(run(&mut ts, &[ev(r#"{"type":"content_block_stop","index":0}"#)]).is_empty());
    }

    #[test]
    fn edit_multiedit_notebook_and_other_tools() {
        let mut ts = ToolStream::default();
        let evs = run(
            &mut ts,
            &[
                start(0, "e1", "Edit"),
                delta(0, r#"{"file_path":"/x.rs","old_string":"a","new_string":"fn main() {\n"#),
                start(1, "m1", "MultiEdit"),
                delta(1, r#"{"file_path":"/y","edits":[{"old_string":"o","new_string":"one"},{"old_string":"p","new_string":"tw"#),
                start(2, "n1", "NotebookEdit"),
                delta(2, r#"{"notebook_path":"/n.ipynb","new_source":"print(1)"#),
                start(3, "b1", "Bash"),
                delta(3, r#"{"command":"echo hi","description":"x"}"#),
                start(4, "", "Write"),
                delta(4, r#"{"file_path":"/z","content":"q"}"#),
            ],
        );
        assert_eq!(
            bodies(&evs),
            vec![
                ("e1".into(), "/x.rs".into(), Some("fn main() {\n".into())),
                ("m1".into(), "/y".into(), Some("one\ntw".into())),
                ("n1".into(), "/n.ipynb".into(), Some("print(1)".into())),
            ]
        );
    }

    #[test]
    fn messages_subagents_and_garbage() {
        let mut ts = ToolStream::default();
        // a new message restarts the indices
        run(&mut ts, &[start(0, "a", "Write")]);
        run(&mut ts, &[ev(r#"{"type":"message_start","message":{"id":"m2"}}"#)]);
        assert!(run(&mut ts, &[delta(0, r#"{"file_path":"/a","#)]).is_empty());
        // a subagent's stream is not the main thread's
        let sub = start(0, "s", "Write").replace("\"parent_tool_use_id\":null", "\"parent_tool_use_id\":\"toolu_p\"");
        let sub_d = delta(0, r#"{"file_path":"/s","#).replace("\"parent_tool_use_id\":null", "\"parent_tool_use_id\":\"toolu_p\"");
        assert!(run(&mut ts, &[sub, sub_d]).is_empty());
        // garbage lines and pieces
        assert!(run(&mut ts, &["{\"stream_event\"".to_string(), "not json \"assistant\"".to_string()]).is_empty());
        run(&mut ts, &[start(1, "g", "Write")]);
        let evs = run(&mut ts, &[delta(1, "\\\\\\\"}}{{[[\"file_path\":\"\\u"), delta(1, &"\\".repeat(500))]);
        assert!(evs.iter().all(|e| matches!(e, StreamEvent::ToolStart { id, .. } if id == "g")));
        // the events parse_event made are kept, first
        let kept = ts.on_line("{}", vec![StreamEvent::TextDelta { text: "x".into() }]);
        assert!(matches!(kept.as_slice(), [StreamEvent::TextDelta { .. }]));
    }
}

#[cfg(test)]
mod bench {
    use super::*;

    /// a 100 KB Write in 50-byte pieces: time and updates
    pub fn stream_write(kb: usize) -> (std::time::Duration, usize, usize) {
        let mut ts = ToolStream::default();
        let start = r#"{"type":"stream_event","event":{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"t1","name":"Write","input":{}}}}"#;
        ts.on_line(start, vec![]);
        let content: String = "let x = 1; // some code\\n".repeat(kb * 1024 / 25);
        let json = format!(r#"{{"file_path":"/w/a.ts","content":"{content}"}}"#);
        let t = std::time::Instant::now();
        let (mut updates, mut bytes) = (0, 0);
        let chars: Vec<char> = json.chars().collect();
        for piece in chars.chunks(50) {
            let p: String = piece.iter().collect();
            let line = serde_json::json!({"type": "stream_event", "event": {"type": "content_block_delta", "index": 1, "delta": {"type": "input_json_delta", "partial_json": p}}}).to_string();
            for ev in ts.on_line(&line, vec![]) {
                if let StreamEvent::ToolStart { body, .. } = ev {
                    updates += 1;
                    bytes += body.map_or(0, |b| b.len());
                }
            }
        }
        (t.elapsed(), updates, bytes)
    }

    /// One read per update, and none once the body is at its cap
    #[test]
    fn a_big_write_streams_in_few_updates() {
        let (t, n, b) = stream_write(100);
        // the path at once, then every EMIT_EVERY bytes until the body is capped
        assert!(n <= 2 + BODY_CAP / EMIT_EVERY + 2, "{n} updates");
        assert!(b < 1_200_000, "{b} bytes of bodies");
        assert!(t < std::time::Duration::from_secs(2), "{t:?}");
        let (_, small, _) = stream_write(2);
        assert!(small >= 3, "a small write still updates as it grows: {small}");
    }

    #[test]
    #[ignore]
    fn bench_partial_write() {
        let (t, n, b) = stream_write(100);
        println!("100 KB Write in 50-byte pieces: {t:?}, {n} updates, {:.1} MB of bodies", b as f64 / 1048576.0);
    }
}
