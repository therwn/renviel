//! What fills a Claude session's context window, for the panel the context ring
//! opens (components/ContextRing.tsx): Claude Code's own answer to the
//! `get_context_usage` control request, asked while the panel opens
//! (`main::context_breakdown`) and kept nowhere.
//!
//! The question goes to a process of its own, a fork of the session that keeps
//! nothing (`--resume <id> --fork-session --no-session-persistence`, no hooks)
//! and gets no message: a turn runs and ends as it always does. Measured on
//! claude 2.1.358 against a local fake API: 0 requests, no file changed, no hook
//! run, answered 70 ms after the start, and `totalTokens` equals the size the
//! API gave for the session's last request.
//! * `detail: "summary"` estimates the parts at once. `"full"`, and a request
//!   without `detail`, sends a `count_tokens` request per part. A CLI before
//!   the check of `detail` (2.1.98) ignores the word and counts through the
//!   API, on an endpoint without that route with real model requests: so
//!   nothing older than [`SUMMARY_SINCE`] is asked, nor one whose version isn't
//!   known.
//! * MCP servers connect meanwhile and their tools count only then:
//!   `mcp_status` says when none is `pending`.
//! * `messages` is what the last request's measured size leaves over once the
//!   other parts are taken off; `messageBreakdown` is an estimate of its own
//!   and can add up to more. Its `attachmentTokens` are mostly the CLI's own
//!   (a copy of the system prompt, the skill list), so they aren't named.

use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::time::Instant;

/// the oldest version seen to know `detail: "summary"`
const SUMMARY_SINCE: &str = "2.1.355";
/// the whole reading, a cold start included
const READ_WAIT: Duration = Duration::from_secs(15);
/// how long MCP servers may take to connect before the answer goes without them
const SERVERS_WAIT: Duration = Duration::from_secs(5);
const SERVERS_EVERY: Duration = Duration::from_millis(250);

/// Everything here comes from another program:
/// names are clipped, lists end, numbers have a ceiling.
const NAME_MAX: usize = 80;
const TITLE_MAX: usize = 300;
const PARTS_MAX: usize = 24;
const ITEMS_MAX: usize = 8;
const TOKENS_MAX: u64 = 1_000_000_000;

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Breakdown {
    /// the model it was read for, as the CLI names it
    pub model: String,
    /// the window the CLI counted against
    pub window: u64,
    /// what is in the window, largest first
    pub parts: Vec<Part>,
    /// held back for the CLI's own compaction; 0 while that is off
    pub buffer: u64,
    /// tools the CLI loads only when it needs them: not in the window
    pub deferred: u64,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Part {
    /// the CLI's id (`messages`, `mcp_tools` …); the panel names the ones it knows
    pub id: String,
    /// the CLI's own name, shown for an id the panel doesn't know
    pub name: String,
    pub tokens: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub items: Vec<Item>,
    /// items past the list's end, and what they take together
    pub more: u64,
    pub more_tokens: u64,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Item {
    pub name: String,
    pub tokens: u64,
    /// where it is (a memory file), the home folder as `~`
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

/// Whether this version answers without asking the API to count.
pub fn answers(version: Option<&str>) -> bool {
    version.is_some_and(|v| crate::installer::parse_ver(v).is_some() && !crate::cli_updates::newer(SUMMARY_SINCE, v))
}

/// "2.1.358 (Claude Code)", what `claude --version` prints: the number.
pub async fn printed_version(bin: &Path) -> Option<String> {
    let mut cmd = crate::engine::base_command(bin);
    cmd.arg("--version").stdin(std::process::Stdio::null()).kill_on_drop(true);
    crate::engine::no_console_window(&mut cmd);
    let out = tokio::time::timeout(Duration::from_secs(8), cmd.output()).await.ok()?.ok()?;
    Some(String::from_utf8_lossy(&out.stdout).split_whitespace().next()?.to_string())
}

/// Asks the prepared `claude` (its input `stream-json`) and ends it. None = no
/// answer. The process never outlives the call.
pub async fn read(mut cmd: tokio::process::Command) -> Option<Breakdown> {
    cmd.stdin(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
    let mut child = cmd.spawn().ok()?;
    let pid = child.id();
    let out = match (child.stdin.take(), child.stdout.take()) {
        (Some(stdin), Some(stdout)) => tokio::time::timeout(READ_WAIT, talk(stdin, stdout)).await.ok().flatten(),
        _ => None,
    };
    // stdin is closed: it exits by itself, and its MCP servers with it
    if tokio::time::timeout(Duration::from_secs(2), child.wait()).await.is_err() {
        if let Some(pid) = pid {
            crate::kill_tree_hard(pid);
        }
        let _ = child.wait().await;
    }
    out
}

async fn talk(mut stdin: impl tokio::io::AsyncWrite + Unpin, stdout: impl tokio::io::AsyncRead + Unpin) -> Option<Breakdown> {
    let mut lines = BufReader::new(stdout).split(b'\n');
    let give_up = Instant::now() + SERVERS_WAIT;
    for n in 0.. {
        let id = format!("renviel-servers-{n}");
        stdin.write_all(request_line(&id, json!({"subtype": "mcp_status"})).as_bytes()).await.ok()?;
        if !connecting(&answer_to(&mut lines, &id).await?) || Instant::now() >= give_up {
            break;
        }
        tokio::time::sleep(SERVERS_EVERY).await;
    }
    let id = "renviel-context";
    stdin.write_all(request_line(id, json!({"subtype": "get_context_usage", "detail": "summary"})).as_bytes()).await.ok()?;
    parse(&answer_to(&mut lines, id).await?)
}

/// The `response` of the request `id`; None = the CLI is gone.
async fn answer_to<R: tokio::io::AsyncBufRead + Unpin>(lines: &mut tokio::io::Split<R>, id: &str) -> Option<Value> {
    while let Some(line) = lines.next_segment().await.ok()? {
        let Ok(mut v) = serde_json::from_slice::<Value>(&line) else { continue };
        if v["type"] == "control_response" && v["response"]["request_id"] == id {
            return Some(v["response"].take());
        }
    }
    None
}

/// Whether an MCP server is still on its way (a refusal = nothing to wait for).
fn connecting(response: &Value) -> bool {
    response.pointer("/response/mcpServers").and_then(Value::as_array).is_some_and(|l| l.iter().any(|s| s["status"] == "pending"))
}

fn request_line(request_id: &str, request: Value) -> String {
    format!("{}\n", json!({"type": "control_request", "request_id": request_id, "request": request}))
}

/// The `response` object of the CLI's `control_response`; None for a refusal
/// or an answer without a single part.
fn parse(response: &Value) -> Option<Breakdown> {
    if response.get("subtype").and_then(Value::as_str) != Some("success") {
        return None;
    }
    parse_with_home(response.get("response")?, dirs::home_dir().as_deref())
}

fn parse_with_home(v: &Value, home: Option<&Path>) -> Option<Breakdown> {
    let mut out = Breakdown {
        model: clip(v.get("model").and_then(Value::as_str).unwrap_or(""), NAME_MAX),
        window: tokens(v.get("maxTokens")).or_else(|| tokens(v.get("rawMaxTokens"))).unwrap_or(0),
        ..Default::default()
    };
    let auto_compact = v.get("isAutoCompactEnabled").and_then(Value::as_bool) == Some(true);
    let mut mcp_deferred = false;
    for c in v.get("categories")?.as_array()? {
        let name = clip(c.get("name").and_then(Value::as_str).unwrap_or(""), NAME_MAX);
        let id = match c.get("id").and_then(Value::as_str).map(|s| clip(s, NAME_MAX)).filter(|s| !s.is_empty()) {
            Some(id) => id,
            None => slug(&name),
        };
        let (Some(n), false) = (tokens(c.get("tokens")).filter(|n| *n > 0), id.is_empty()) else { continue };
        match kind(c, &id) {
            Kind::Used => out.parts.push(Part { name: if name.is_empty() { id.clone() } else { name }, id, tokens: n, ..Default::default() }),
            Kind::Deferred => {
                mcp_deferred |= id.starts_with("mcp_tools");
                out.deferred = (out.deferred + n).min(TOKENS_MAX);
            }
            Kind::Buffer if auto_compact => out.buffer = (out.buffer + n).min(TOKENS_MAX),
            // (free space is what the rest leaves; another kind isn't known to be in the window)
            _ => {}
        }
    }
    out.parts.sort_by_key(|p| std::cmp::Reverse(p.tokens));
    if out.parts.len() > PARTS_MAX {
        let rest: u64 = out.parts.drain(PARTS_MAX - 1..).map(|p| p.tokens).sum();
        out.parts.push(Part { id: "other".into(), name: "Other".into(), tokens: rest.min(TOKENS_MAX), ..Default::default() });
    }
    for p in &mut out.parts {
        let list = items_of(v, &p.id, mcp_deferred, home);
        put_items(p, list);
    }
    (!out.parts.is_empty()).then_some(out)
}

enum Kind {
    Used,
    Deferred,
    Buffer,
    Free,
    Unknown,
}

/// The CLI's `kind`; an answer without it (an older shape) is read by what it has.
fn kind(c: &Value, id: &str) -> Kind {
    if c.get("isDeferred").and_then(Value::as_bool) == Some(true) {
        return Kind::Deferred;
    }
    match c.get("kind").and_then(Value::as_str) {
        Some("used") => Kind::Used,
        Some("deferred") => Kind::Deferred,
        Some("buffer") => Kind::Buffer,
        Some("free") => Kind::Free,
        Some(_) => Kind::Unknown,
        None if id == "free_space" => Kind::Free,
        None if id.ends_with("_buffer") => Kind::Buffer,
        None => Kind::Used,
    }
}

/// What a part is made of, where the answer says so.
fn items_of(v: &Value, id: &str, mcp_deferred: bool, home: Option<&Path>) -> Vec<Item> {
    let list = |k: &str| v.get(k).and_then(Value::as_array).into_iter().flatten();
    let row = |x: &Value, name: &str| {
        Some(Item {
            name: Some(clip(x.get(name)?.as_str()?, NAME_MAX)).filter(|n| !n.is_empty())?,
            tokens: tokens(x.get("tokens"))?,
            title: None,
        })
    };
    match id {
        // ids, not words: the panel says them in its own language
        "messages" => {
            let n = |k: &str| tokens(v.pointer(&format!("/messageBreakdown/{k}"))).unwrap_or(0);
            [
                ("tool_results", n("toolResultTokens")),
                ("tool_calls", n("toolCallTokens")),
                ("requests", n("userMessageTokens")),
                ("answers", n("assistantMessageTokens")),
            ]
            .into_iter()
            .map(|(name, tokens)| Item { name: name.into(), tokens, title: None })
            .collect()
        }
        // by server: a server's tools are switched together. While some of them
        // wait to be loaded, only the ones marked loaded are in the window (with
        // none waiting the CLI marks none and all of them are)
        "mcp_tools" => by_name(
            list("mcpTools")
                .filter(|t| !mcp_deferred || t.get("isLoaded").and_then(Value::as_bool) == Some(true))
                .filter_map(|t| row(t, "serverName")),
        ),
        "mcp_instructions" => by_name(list("mcpInstructions").filter_map(|t| row(t, "serverName"))),
        "custom_agents" => list("agents").filter_map(|a| row(a, "agentType")).collect(),
        "skills" => v.pointer("/skills/skillFrontmatter").and_then(Value::as_array).into_iter().flatten().filter_map(|s| row(s, "name")).collect(),
        "memory_files" => list("memoryFiles")
            .filter_map(|f| {
                let path = clip(f.get("path")?.as_str()?, 4096);
                // (either separator: the name is all a Windows path shows too)
                let name = path.rsplit(['/', '\\']).next().filter(|n| !n.is_empty())?;
                Some(Item { name: clip(name, NAME_MAX), tokens: tokens(f.get("tokens"))?, title: Some(clip_start(&tilde(&path, home), TITLE_MAX)) })
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// Rows of one name added up.
fn by_name(rows: impl Iterator<Item = Item>) -> Vec<Item> {
    let mut out: Vec<Item> = Vec::new();
    for r in rows {
        match out.iter_mut().find(|o| o.name == r.name) {
            Some(o) => o.tokens = (o.tokens + r.tokens).min(TOKENS_MAX),
            None => out.push(r),
        }
    }
    out
}

/// The largest items; the rest is counted.
fn put_items(p: &mut Part, mut items: Vec<Item>) {
    items.retain(|i| i.tokens > 0);
    items.sort_by_key(|i| std::cmp::Reverse(i.tokens));
    // (one row past the end is shown as itself, not as "1 more")
    if items.len() > ITEMS_MAX {
        let rest = items.split_off(ITEMS_MAX - 1);
        p.more = rest.len() as u64;
        p.more_tokens = rest.iter().map(|i| i.tokens).sum::<u64>().min(TOKENS_MAX);
    }
    p.items = items;
}

/// A whole, finite count that isn't negative.
fn tokens(v: Option<&Value>) -> Option<u64> {
    let v = v?;
    let n = v.as_u64().or_else(|| v.as_f64().filter(|f| f.is_finite() && *f >= 0.0).map(|f| f.round() as u64))?;
    (n <= TOKENS_MAX).then_some(n)
}

/// One line of at most `max` characters, without control or direction marks.
fn clip(s: &str, max: usize) -> String {
    let clean: String = s
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        .take(max + 1)
        .collect();
    let clean = clean.trim();
    if clean.chars().count() <= max {
        return clean.to_string();
    }
    clean.chars().take(max - 1).chain(['…']).collect()
}

/// A path's end says more than its start.
fn clip_start(s: &str, max: usize) -> String {
    let n = s.chars().count();
    if n <= max {
        return s.to_string();
    }
    ['…'].into_iter().chain(s.chars().skip(n - max + 1)).collect()
}

/// "MCP tools" → "mcp_tools", for an answer whose parts carry no id
fn slug(name: &str) -> String {
    name.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join("_")
}

/// `~` for the home folder, so no session file or panel spells it out
fn tilde(path: &str, home: Option<&Path>) -> String {
    let p = PathBuf::from(path);
    match home.filter(|h| h.parent().is_some()).and_then(|h| p.strip_prefix(h).ok()) {
        Some(rest) if rest.as_os_str().is_empty() => "~".into(),
        Some(rest) => format!("~{}{}", std::path::MAIN_SEPARATOR, rest.display()),
        None => path.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part<'a>(b: &'a Breakdown, id: &str) -> &'a Part {
        b.parts.iter().find(|p| p.id == id).unwrap_or_else(|| panic!("{id}: {b:?}"))
    }

    fn names(p: &Part) -> Vec<(&str, u64)> {
        p.items.iter().map(|i| (i.name.as_str(), i.tokens)).collect()
    }

    /// The shape 2.1.358 answers with, its lists filled.
    fn answer() -> Value {
        json!({
            "categories": [
                {"id": "system_prompt", "name": "System prompt", "tokens": 2389, "color": "promptBorder", "kind": "used"},
                {"id": "system_tools", "name": "System tools", "tokens": 11336, "color": "inactive", "kind": "used"},
                {"id": "mcp_tools", "name": "MCP tools", "tokens": 900, "color": "cyan", "kind": "used"},
                {"id": "mcp_instructions", "name": "MCP server instructions", "tokens": 120, "color": "green", "kind": "used"},
                {"id": "system_tools_deferred", "name": "System tools (deferred)", "tokens": 11123, "color": "inactive", "isDeferred": true, "kind": "deferred"},
                {"id": "skills", "name": "Skills", "tokens": 2154, "color": "warning", "kind": "used"},
                {"id": "memory_files", "name": "Memory files", "tokens": 700, "color": "x", "kind": "used"},
                {"id": "messages", "name": "Messages", "tokens": 43738, "color": "purple", "kind": "used"},
                {"id": "autocompact_buffer", "name": "Autocompact buffer", "tokens": 33000, "color": "inactive", "kind": "buffer"},
                {"id": "free_space", "name": "Free space", "tokens": 904000, "color": "promptBorder", "kind": "free"}
            ],
            "totalTokens": 61337, "maxTokens": 1000000, "rawMaxTokens": 1000000, "percentage": 6,
            "model": "claude-opus-5-6",
            "memoryFiles": [
                {"path": "/Users/ann/.claude/CLAUDE.md", "type": "User", "tokens": 300},
                {"path": "/work/app/CLAUDE.md", "type": "Project", "tokens": 400}
            ],
            "mcpTools": [
                {"name": "mcp__linear__a", "serverName": "linear", "tokens": 300, "isLoaded": false},
                {"name": "mcp__github__b", "serverName": "github", "tokens": 400, "isLoaded": false},
                {"name": "mcp__linear__c", "serverName": "linear", "tokens": 200, "isLoaded": false}
            ],
            "mcpInstructions": [{"serverName": "linear", "tokens": 120}],
            "agents": [],
            "skills": {"totalSkills": 2, "includedSkills": 2, "tokens": 2154, "skillFrontmatter": [
                {"name": "run", "source": "built-in", "tokens": 123},
                {"name": "dataviz", "source": "built-in", "tokens": 482}
            ]},
            "isAutoCompactEnabled": true,
            "messageBreakdown": {"toolCallTokens": 780, "toolResultTokens": 30320, "attachmentTokens": 50, "assistantMessageTokens": 2020,
                "userMessageTokens": 450, "redirectedContextTokens": 0, "unattributedTokens": 0, "toolCallsByType": [], "attachmentsByType": []},
            "apiUsage": null
        })
    }

    fn read(v: &Value) -> Option<Breakdown> {
        parse_with_home(v, Some(Path::new("/Users/ann")))
    }

    #[test]
    fn reads_the_parts_in_order_of_size_with_what_they_are_made_of() {
        let b = read(&answer()).unwrap();
        assert_eq!((b.model.as_str(), b.window), ("claude-opus-5-6", 1_000_000));
        assert_eq!(
            b.parts.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            ["messages", "system_tools", "system_prompt", "skills", "mcp_tools", "memory_files", "mcp_instructions"]
        );
        assert_eq!((b.buffer, b.deferred), (33_000, 11_123));
        assert_eq!(names(part(&b, "mcp_tools")), [("linear", 500), ("github", 400)]);
        assert_eq!(names(part(&b, "skills")), [("dataviz", 482), ("run", 123)]);
        assert_eq!(names(part(&b, "messages")), [("tool_results", 30_320), ("answers", 2_020), ("tool_calls", 780), ("requests", 450)]);
        assert!(part(&b, "system_tools").items.is_empty());
    }

    #[test]
    fn a_memory_file_never_spells_the_home_folder_out() {
        let b = read(&answer()).unwrap();
        let m = part(&b, "memory_files");
        assert_eq!(names(m), [("CLAUDE.md", 400), ("CLAUDE.md", 300)]);
        assert_eq!(m.items[0].title.as_deref(), Some("/work/app/CLAUDE.md"));
        assert_eq!(m.items[1].title.as_deref(), Some(format!("~{0}.claude/CLAUDE.md", std::path::MAIN_SEPARATOR).as_str()));
        assert!(!serde_json::to_string(&b).unwrap().contains("/Users/ann"));
    }

    #[test]
    fn the_buffer_counts_only_while_the_cli_compacts_by_itself() {
        let mut v = answer();
        v["isAutoCompactEnabled"] = json!(false);
        assert_eq!(read(&v).unwrap().buffer, 0);
        v.as_object_mut().unwrap().remove("isAutoCompactEnabled");
        assert_eq!(read(&v).unwrap().buffer, 0);
    }

    #[test]
    fn only_loaded_mcp_tools_are_listed_while_others_wait() {
        let mut v = answer();
        v["categories"].as_array_mut().unwrap().push(json!({"id": "mcp_tools_deferred", "name": "MCP tools (deferred)", "tokens": 600, "isDeferred": true, "kind": "deferred"}));
        assert!(part(&read(&v).unwrap(), "mcp_tools").items.is_empty(), "none is marked loaded");
        v["mcpTools"][1]["isLoaded"] = json!(true);
        assert_eq!(names(part(&read(&v).unwrap(), "mcp_tools")), [("github", 400)]);
    }

    #[test]
    fn an_unknown_part_keeps_its_name_and_an_unknown_kind_is_left_out() {
        let v = json!({"model": "m", "maxTokens": 100, "categories": [
            {"id": "wizardry", "name": "Wizardry", "tokens": 5, "kind": "used"},
            {"id": "limbo", "name": "Limbo", "tokens": 9, "kind": "reserved"}
        ]});
        let b = read(&v).unwrap();
        assert_eq!(b.parts.len(), 1);
        assert_eq!((b.parts[0].id.as_str(), b.parts[0].name.as_str()), ("wizardry", "Wizardry"));
        // an answer without ids and kinds
        let old = json!({"isAutoCompactEnabled": true, "categories": [
            {"name": "System prompt", "tokens": 3, "color": "a"},
            {"name": "MCP tools (deferred)", "tokens": 4, "color": "a", "isDeferred": true},
            {"name": "Autocompact buffer", "tokens": 5, "color": "a"},
            {"name": "Free space", "tokens": 6, "color": "a"}
        ]});
        let b = read(&old).unwrap();
        assert_eq!(b.parts.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["system_prompt"]);
        assert_eq!((b.buffer, b.deferred, b.window), (5, 4, 0));
    }

    #[test]
    fn names_lists_and_numbers_are_bounded() {
        let mut v = answer();
        v["model"] = json!("m".repeat(5000));
        v["skills"]["skillFrontmatter"] = (0..500).map(|i| json!({"name": format!("skill {i}\u{202e}\n{}", "x".repeat(500)), "tokens": i})).collect();
        let cats = v["categories"].as_array_mut().unwrap();
        cats.extend((0..200).map(|i| json!({"id": format!("extra_{i}"), "name": "e".repeat(900), "tokens": 1, "kind": "used"})));
        for bad in [json!(-5), json!("12"), json!(1e300), json!(null), json!(u64::MAX)] {
            cats.push(json!({"id": "bad", "name": "Bad", "tokens": bad, "kind": "used"}));
        }
        let b = read(&v).unwrap();
        assert_eq!(b.model.chars().count(), NAME_MAX);
        assert_eq!(b.parts.len(), PARTS_MAX);
        assert_eq!(b.parts.last().unwrap().id, "other");
        // nothing got lost on the way: seven known parts and the 200
        assert_eq!(b.parts.iter().map(|p| p.tokens).sum::<u64>(), 61_337 + 200);
        assert!(b.parts.iter().all(|p| p.id != "bad"));
        let s = part(&b, "skills");
        assert_eq!(s.items.len(), ITEMS_MAX - 1);
        assert_eq!(s.items[0].tokens, 499);
        // (the one of 0 tokens isn't counted)
        assert_eq!(s.more, 499 - (ITEMS_MAX as u64 - 1));
        assert_eq!(s.items.iter().map(|i| i.tokens).sum::<u64>() + s.more_tokens, (0..500).sum::<u64>());
        assert!(s.items.iter().all(|i| i.name.chars().count() <= NAME_MAX && !i.name.contains(['\n', '\u{202e}'])));
        assert!(serde_json::to_string(&b).unwrap().len() < 16_000);
    }

    #[test]
    fn a_refusal_or_an_empty_answer_is_none() {
        assert_eq!(parse(&json!({"subtype": "error", "request_id": "c", "error": "Unsupported control request subtype: get_context_usage"})), None);
        assert_eq!(parse(&json!({"subtype": "success"})), None);
        assert_eq!(parse(&json!({"subtype": "success", "response": {"categories": "no"}})), None);
        assert_eq!(parse(&json!({"subtype": "success", "response": {"categories": []}})), None);
        assert!(parse(&json!({"subtype": "success", "response": answer()})).is_some());
    }

    #[test]
    fn only_a_version_known_to_estimate_is_asked() {
        for v in ["2.1.355", "2.1.358", "2.2.0", "3.0.1"] {
            assert!(answers(Some(v)), "{v}");
        }
        for v in ["2.1.98", "2.1.354", "1.9.999", "latest", ""] {
            assert!(!answers(Some(v)), "{v}");
        }
        assert!(!answers(None));
    }

    /// A CLI that answers each line it reads with the next of `script`.
    async fn talk_to(script: Vec<Value>) -> (Option<Breakdown>, Vec<Value>) {
        let (ours, theirs) = tokio::io::duplex(1 << 16);
        let (out, back) = tokio::io::duplex(1 << 16);
        let cli = tokio::spawn(async move {
            let (mut asked, mut lines, mut back) = (Vec::new(), BufReader::new(theirs).lines(), back);
            for r in script {
                let Some(line) = lines.next_line().await.unwrap() else { break };
                let q: Value = serde_json::from_str(&line).unwrap();
                let mut r = r;
                r["request_id"] = q["request_id"].clone();
                asked.push(q["request"].clone());
                let noise = "not json\n{\"type\":\"system\"}\n{\"type\":\"control_response\",\"response\":{\"request_id\":\"other\"}}\n";
                back.write_all(format!("{noise}{}\n", json!({"type": "control_response", "response": r})).as_bytes()).await.unwrap();
            }
            asked
        });
        let got = talk(ours, out).await;
        (got, cli.await.unwrap())
    }

    fn servers(status: &str) -> Value {
        json!({"subtype": "success", "response": {"mcpServers": [{"name": "a", "status": "failed"}, {"name": "b", "status": status}]}})
    }

    #[test]
    fn it_waits_for_the_servers_and_never_asks_the_api_to_count() {
        let talk_to = |script| tauri::async_runtime::block_on(talk_to(script));
        let full = json!({"subtype": "success", "response": answer()});
        let (got, asked) = talk_to(vec![servers("pending"), servers("connected"), full.clone()]);
        assert_eq!(got.unwrap().parts.len(), 7);
        let status = json!({"subtype": "mcp_status"});
        let usage = json!({"subtype": "get_context_usage", "detail": "summary"});
        assert_eq!(asked, [status.clone(), status.clone(), usage.clone()]);
        // a CLI that doesn't know the first question is asked the second at once
        let (got, asked) = talk_to(vec![json!({"subtype": "error", "error": "Unsupported"}), full]);
        assert!(got.is_some());
        assert_eq!(asked, [status, usage]);
        // one that is gone, or refuses
        assert_eq!(talk_to(vec![]).0, None);
        assert_eq!(talk_to(vec![servers("connected"), json!({"subtype": "error", "error": "no"})]).0, None);
    }
}
