//! Import terminal sessions: the conversations the person started with the
//! CLIs outside Renviel (Claude Code, Codex) become Renviel sessions.
//!
//! The CLIs keep every conversation as a JSONL transcript in their own home
//! (`~/.claude/projects/<folder>/<id>.jsonl`, `~/.codex/sessions/Y/M/D/
//! rollout-…-<id>.jsonl`). Renviel's accounts run in isolated homes, so none
//! of those are visible to them; this module lists the transcripts of the
//! person's real homes (read only), turns one into chat messages and, when the
//! target account is of the same provider, installs a copy of the transcript
//! in that account's home so the CLI can resume it natively.

use crate::model::{ChatMsg, Provider};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::io::{BufRead, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::UNIX_EPOCH;

/// a transcript's start holds the first request, the title and the folder
const HEAD_BYTES: u64 = 256 * 1024;
/// the CLI re-writes its generated title near the end
const TAIL_BYTES: u64 = 48 * 1024;
/// the list shows the newest sessions only
const LIST_MAX: usize = 300;
/// a transcript with more rows keeps the newest (the older ones are noted)
const MSG_MAX: usize = 1500;
/// the longest text kept for one row: a pasted log doesn't belong in the chat
const TEXT_MAX: usize = 20_000;
/// a transcript line over this (a screenshot, a whole file read by a tool) is
/// skipped unread: nothing the person typed is that long, and a 600 MB
/// transcript must not become 600 MB of memory
const LINE_MAX: usize = 4 * 1024 * 1024;

pub fn supported(p: Provider) -> bool {
    matches!(p, Provider::Claude | Provider::Codex)
}

/// One transcript the person has outside Renviel.
#[derive(Serialize, Clone, Debug)]
pub struct Importable {
    pub provider: Provider,
    pub id: String,
    pub title: String,
    pub cwd: String,
    /// seconds since epoch (the file's last write)
    pub updated_at: i64,
    pub size: u64,
    /// the Renviel session it was imported as (set by the caller)
    pub imported_as: Option<String>,
}

/// A folder the person worked in with a CLI in the terminal, and the
/// conversations started there, newest first.
#[derive(Serialize, Clone, Debug)]
pub struct TerminalProject {
    pub dir: String,
    pub chats: Vec<Importable>,
}

/// What a transcript said when it was last read, by its time and size: the
/// session list asks again whenever the window comes back, and the unchanged
/// files (nearly all) aren't opened a second time.
type Seen = std::collections::HashMap<PathBuf, (i64, u64, Option<Importable>)>;
static SEEN: LazyLock<Mutex<Seen>> = LazyLock::new(Default::default);

fn described(path: PathBuf, at: i64, size: u64, read: impl FnOnce(&Path) -> Option<Importable>) -> Option<Importable> {
    if let Some((a, s, row)) = SEEN.lock().unwrap().get(&path) {
        if (*a, *s) == (at, size) {
            return row.clone();
        }
    }
    let row = read(&path);
    let mut seen = SEEN.lock().unwrap();
    if seen.len() > 4 * LIST_MAX {
        seen.clear();
    }
    seen.insert(path, (at, size, row.clone()));
    row
}

/// A transcript read into chat messages.
#[derive(Default)]
pub struct Loaded {
    pub title: String,
    pub cwd: String,
    pub model: Option<String>,
    pub messages: Vec<ChatMsg>,
    /// rows dropped from the start of a very long transcript
    pub dropped: usize,
}

fn root(provider: Provider) -> Option<PathBuf> {
    supported(provider).then(|| provider.default_home())
}

fn one_line(s: &str, max: usize) -> String {
    let line = s.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("").trim();
    if line.chars().count() <= max {
        return line.to_string();
    }
    let mut out: String = line.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn clip(s: &str) -> String {
    if s.chars().count() <= TEXT_MAX {
        return s.to_string();
    }
    let mut out: String = s.chars().take(TEXT_MAX).collect();
    out.push_str("\n…");
    out
}

fn mtime_secs(meta: &std::fs::Metadata) -> i64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// "2026-09-12T10:21:03.123Z" -> seconds; 0 when it isn't a timestamp
fn ts_secs(v: &Value) -> i64 {
    v.get("timestamp")
        .and_then(Value::as_str)
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.timestamp())
        .unwrap_or(0)
}

/// The first `n` bytes of a file as text, cut at the last whole line.
fn read_head(path: &Path, n: u64) -> String {
    let Ok(f) = std::fs::File::open(path) else { return String::new() };
    let mut buf = Vec::new();
    let _ = f.take(n).read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf).into_owned();
    match text.rfind('\n') {
        Some(i) if buf.len() as u64 >= n => text[..i].to_string(),
        _ => text,
    }
}

/// The last `n` bytes of a file as text, starting at the first whole line.
fn read_tail(path: &Path, n: u64) -> String {
    let Ok(mut f) = std::fs::File::open(path) else { return String::new() };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    if len <= n {
        let mut s = String::new();
        let _ = f.read_to_string(&mut s);
        return s;
    }
    let _ = f.seek(SeekFrom::Start(len - n));
    let mut buf = Vec::new();
    let _ = f.take(n).read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf).into_owned();
    match text.find('\n') {
        Some(i) => text[i + 1..].to_string(),
        None => text,
    }
}

/// The transcript's lines, one at a time (`LINE_MAX` and longer ones skipped).
fn for_each_line(path: &Path, mut f: impl FnMut(&str)) -> Result<(), String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut r = std::io::BufReader::with_capacity(1 << 20, file);
    let mut buf: Vec<u8> = Vec::new();
    loop {
        buf.clear();
        let n = (&mut r).take(LINE_MAX as u64 + 1).read_until(b'\n', &mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            return Ok(());
        }
        if buf.last() != Some(&b'\n') && buf.len() > LINE_MAX {
            // too long: drop the rest of the line without keeping it
            loop {
                let mut skip = Vec::new();
                let m = (&mut r).take(1 << 20).read_until(b'\n', &mut skip).map_err(|e| e.to_string())?;
                if m == 0 || skip.last() == Some(&b'\n') {
                    break;
                }
            }
            continue;
        }
        f(&String::from_utf8_lossy(&buf));
    }
}

fn parse_line(line: &str) -> Option<Value> {
    let line = line.trim();
    if line.is_empty() || !line.starts_with('{') {
        return None;
    }
    serde_json::from_str(line).ok()
}

// ---------- Claude Code ----------

/// A prompt the person typed, from a Claude transcript `user` line: None for
/// tool results, the CLI's own meta lines, subagent traffic and local-command
/// output; a slash command shows as it was typed.
fn claude_user_text(v: &Value, sidechain_ok: bool) -> Option<String> {
    let flag = |k: &str| v.get(k).and_then(Value::as_bool) == Some(true);
    if (flag("isSidechain") && !sidechain_ok) || flag("isMeta") || flag("isCompactSummary") {
        return None;
    }
    let text = match v.pointer("/message/content")? {
        Value::String(s) => s.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|b| b.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => return None,
    };
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    if text.starts_with("<local-command-") || text.starts_with("[Request interrupted") {
        return None;
    }
    if let Some(name) = tag_text(text, "command-name") {
        let args = tag_text(text, "command-args").unwrap_or_default();
        return Some(format!("{name} {args}").trim().to_string());
    }
    Some(text.to_string())
}

fn tag_text(text: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let a = text.find(&open)? + open.len();
    let b = text[a..].find(&close)? + a;
    Some(text[a..b].trim().to_string())
}

fn list_claude(root: &Path, since: i64) -> Vec<Importable> {
    let mut files: Vec<(PathBuf, i64, u64)> = Vec::new();
    let Ok(projects) = std::fs::read_dir(root.join("projects")) else { return Vec::new() };
    for p in projects.flatten() {
        let Ok(inner) = std::fs::read_dir(p.path()) else { continue };
        for f in inner.flatten() {
            let path = f.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Ok(meta) = f.metadata() else { continue };
            if meta.is_file() && meta.len() > 200 && mtime_secs(&meta) >= since {
                files.push((path, mtime_secs(&meta), meta.len()));
            }
        }
    }
    files.sort_by_key(|f| std::cmp::Reverse(f.1));
    files.truncate(LIST_MAX);
    files
        .into_iter()
        .filter_map(|(path, updated_at, size)| described(path, updated_at, size, |path| {
            let id = path.file_stem()?.to_string_lossy().into_owned();
            let (mut title, mut first, mut cwd) = (String::new(), String::new(), String::new());
            for line in read_head(path, HEAD_BYTES).lines() {
                let Some(v) = parse_line(line) else { continue };
                if cwd.is_empty() {
                    cwd = v.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
                }
                if title.is_empty() && v.get("type").and_then(Value::as_str) == Some("ai-title") {
                    title = v.get("aiTitle").and_then(Value::as_str).unwrap_or("").to_string();
                }
                if first.is_empty() && v.get("type").and_then(Value::as_str) == Some("user") {
                    first = claude_user_text(&v, false).unwrap_or_default();
                }
            }
            if title.is_empty() {
                // the CLI re-writes its title near the end of a long session
                for line in read_tail(path, TAIL_BYTES).lines().rev() {
                    if let Some(v) = parse_line(line) {
                        if v.get("type").and_then(Value::as_str) == Some("ai-title") {
                            title = v.get("aiTitle").and_then(Value::as_str).unwrap_or("").to_string();
                            break;
                        }
                    }
                }
            }
            if first.is_empty() && title.is_empty() {
                return None; // nothing the person said
            }
            let title = if title.is_empty() { one_line(&first, 90) } else { one_line(&title, 90) };
            Some(Importable { provider: Provider::Claude, id, title, cwd, updated_at, size, imported_as: None })
        }))
        .collect()
}

fn load_claude(path: &Path) -> Result<Loaded, String> {
    load_claude_lines(path, false)
}

/// A subagent's own transcript (`<session>/subagents/agent-<id>.jsonl`, every
/// line `isSidechain`): its prompt, its replies and its tool calls, read like
/// a session's (subagent_thread.rs).
pub fn load_subagent(provider: Provider, path: &Path) -> Result<Loaded, String> {
    match provider {
        Provider::Claude => load_claude_lines(path, true),
        Provider::Codex => load_codex(path),
        _ => Err("this provider's subagents can't be read".into()),
    }
}

/// Codex rollouts under `sessions` (any depth): the file of thread `id`.
pub fn codex_rollout(sessions: &Path, id: &str) -> Option<PathBuf> {
    let mut files = Vec::new();
    collect_rollouts(sessions, 0, &mut files);
    files.into_iter().map(|f| f.0).find(|p| codex_name(p).is_some_and(|(t, segment)| t == id && !segment))
}

fn load_claude_lines(path: &Path, sidechain_ok: bool) -> Result<Loaded, String> {
    let mut out = Loaded::default();
    let mut title = String::new();
    let mut last_ts = 0;
    for_each_line(path, |line| {
        // a tool's big result (a file, a screenshot) is never a request or a reply
        if line.len() > 8192 && line.contains("\"type\":\"tool_result\"") {
            return;
        }
        let Some(v) = parse_line(line) else { return };
        let ts = ts_secs(&v);
        if ts > 0 {
            last_ts = ts;
        }
        let kind = v.get("type").and_then(Value::as_str).unwrap_or("");
        let sidechain = v.get("isSidechain").and_then(Value::as_bool) == Some(true);
        if out.cwd.is_empty() {
            out.cwd = v.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
        }
        match kind {
            "ai-title" => {
                if let Some(t) = v.get("aiTitle").and_then(Value::as_str) {
                    title = t.to_string();
                }
            }
            "user" => {
                if let Some(text) = claude_user_text(&v, sidechain_ok) {
                    let mut m = ChatMsg::new("user", "text", clip(&text));
                    m.ts = ts.max(last_ts);
                    out.messages.push(m);
                }
            }
            "assistant" if !sidechain || sidechain_ok => {
                if let Some(m) = v.pointer("/message/model").and_then(Value::as_str) {
                    if m != "<synthetic>" {
                        out.model = Some(m.to_string());
                    }
                }
                // the live stream's lines have this very shape
                for ev in crate::engine::parse_event(Provider::Claude, line) {
                    let row = match ev {
                        crate::model::StreamEvent::Text { text } => ChatMsg::new("agent", "text", clip(&text)),
                        crate::model::StreamEvent::Tool { name, detail, .. }
                        | crate::model::StreamEvent::ToolStart { name, detail, .. } => ChatMsg::new("tool", &name, detail),
                        _ => continue,
                    };
                    let mut row = row;
                    row.ts = ts.max(last_ts);
                    out.messages.push(row);
                }
            }
            _ => {}
        }
    })?;
    out.title = title;
    finish(&mut out, Provider::Claude);
    Ok(out)
}

// ---------- Codex ----------

/// Pseudo user messages Codex writes into the conversation: the environment,
/// the AGENTS.md text, plugin / skill lists — never something the person typed.
fn codex_pseudo(text: &str) -> bool {
    let t = text.trim_start();
    t.starts_with("# AGENTS.md instructions")
        || [
            "<environment_context>",
            "<user_instructions>",
            "<recommended_plugins>",
            "<skills_instructions>",
            "<permissions",
            "<collaboration_mode>",
            "<turn_aborted>",
            "<user_shell_command>",
            "<INSTRUCTIONS>",
            "<skill>",
        ]
        .iter()
        .any(|p| t.starts_with(p))
}

fn codex_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter(|b| matches!(b.get("type").and_then(Value::as_str), Some("input_text" | "output_text" | "text")))
            .filter_map(|b| b.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// A shell command of a function call: `{"command": ["bash","-lc","ls"]}`,
/// `{"cmd": "ls"}` or the like — the shell wrapper is dropped.
fn codex_command(args: &Value) -> Option<String> {
    let cmd = args.get("command").or_else(|| args.get("cmd"))?;
    let line = match cmd {
        Value::String(s) => s.clone(),
        Value::Array(parts) => {
            let parts: Vec<&str> = parts.iter().filter_map(Value::as_str).collect();
            match parts.as_slice() {
                [shell, flag, script] if shell.ends_with("sh") && flag.starts_with('-') && flag.contains('c') => (*script).to_string(),
                _ => parts.join(" "),
            }
        }
        _ => return None,
    };
    let line = line.trim().to_string();
    (!line.is_empty()).then_some(line)
}

/// "*** Update File: src/a.rs" lines of an apply_patch input
fn patch_files(patch: &str) -> Vec<String> {
    patch
        .lines()
        .filter_map(|l| {
            ["*** Add File: ", "*** Update File: ", "*** Delete File: "].iter().find_map(|p| l.strip_prefix(p)).map(|f| f.trim().to_string())
        })
        .collect()
}

fn codex_rows(v: &Value, ts: i64) -> Vec<ChatMsg> {
    let mut rows = Vec::new();
    let mut push = |role: &str, kind: &str, text: String| {
        let mut m = ChatMsg::new(role, kind, text);
        m.ts = ts;
        rows.push(m);
    };
    if v.get("type").and_then(Value::as_str) != Some("response_item") {
        return rows;
    }
    let Some(p) = v.get("payload") else { return rows };
    match p.get("type").and_then(Value::as_str) {
        Some("message") => {
            let content = p.get("content").unwrap_or(&Value::Null);
            let role = p.get("role").and_then(Value::as_str);
            // newer rollouts tag each block (probed on 0.155 / 0.157): what the
            // person typed is "user.text", the rest (AGENTS.md text, the
            // environment, plugin and skill lists) is the CLI's own. Older ones
            // are told apart by what they open with.
            let kinds = p.get("kinds").and_then(Value::as_array);
            let text = match (role, kinds, content.as_array()) {
                (Some("user"), Some(kinds), Some(blocks)) if kinds.len() == blocks.len() => blocks
                    .iter()
                    .zip(kinds)
                    .filter(|(_, k)| k.as_str() == Some("user.text"))
                    .filter_map(|(b, _)| b.get("text").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join("\n"),
                (Some("user"), _, _) => {
                    let t = codex_text(content);
                    if codex_pseudo(&t) {
                        String::new()
                    } else {
                        t
                    }
                }
                _ => codex_text(content),
            };
            let text = text.trim();
            match role {
                Some("user") if !text.is_empty() && !codex_pseudo(text) => push("user", "text", clip(text)),
                Some("assistant") if !text.is_empty() => push("agent", "text", clip(text)),
                _ => {}
            }
        }
        Some("function_call") => {
            let name = p.get("name").and_then(Value::as_str).unwrap_or("tool");
            let args: Value = p.get("arguments").and_then(Value::as_str).and_then(|a| serde_json::from_str(a).ok()).unwrap_or(Value::Null);
            match codex_command(&args) {
                Some(cmd) => push("tool", "command", cmd),
                None => push("tool", name, one_line(&args.to_string(), 160)),
            }
        }
        Some("local_shell_call") => {
            if let Some(cmd) = p.get("action").and_then(codex_command) {
                push("tool", "command", cmd);
            }
        }
        Some("custom_tool_call") => {
            let name = p.get("name").and_then(Value::as_str).unwrap_or("tool");
            let input = p.get("input").and_then(Value::as_str).unwrap_or("");
            if name == "apply_patch" {
                let files = patch_files(input);
                push("tool", "file_change", if files.is_empty() { "apply_patch".to_string() } else { files.join(", ") });
            } else {
                push("tool", name, one_line(input, 160));
            }
        }
        _ => {}
    }
    rows
}

fn codex_id(path: &Path) -> Option<String> {
    codex_name(path).map(|(id, _)| id)
}

/// A rollout's thread id, and whether the file is a segment: after a
/// `thread/revert` Codex (0.174.0) goes on in a new file,
/// `rollout-<time>-<thread>_<segment>.jsonl`, and keeps the cut in its own
/// database. A segment is no thread of its own.
fn codex_name(path: &Path) -> Option<(String, bool)> {
    // rollout-2026-09-21T03-50-58-01a0c171-d7ba-7911-9661-440aa4b05013
    let stem = path.file_stem()?.to_string_lossy().into_owned();
    let id = stem.strip_prefix("rollout-").unwrap_or(&stem);
    // the name is outside input: take the tail by bytes only through `get`
    // (a multi-byte character across the cut is no id, not a panic — an abort
    // in a release build) and only when it is a UUID's characters
    let uuid = |s: &str| -> Option<String> {
        let tail = s.get(s.len().checked_sub(36)?..)?;
        tail.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-').then(|| tail.to_string())
    };
    match id.rsplit_once('_') {
        Some((thread, segment)) => {
            uuid(segment).filter(|_| segment.len() == 36)?;
            Some((uuid(thread)?, true))
        }
        None => Some((uuid(id)?, false)),
    }
}

fn collect_rollouts(dir: &Path, depth: usize, out: &mut Vec<(PathBuf, i64, u64)>) {
    let Ok(read) = std::fs::read_dir(dir) else { return };
    for e in read.flatten() {
        let path = e.path();
        let Ok(meta) = e.metadata() else { continue };
        if meta.is_dir() && depth < 4 {
            collect_rollouts(&path, depth + 1, out);
        } else if meta.is_file()
            && meta.len() > 200
            && path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("rollout-") && n.ends_with(".jsonl"))
        {
            out.push((path, mtime_secs(&meta), meta.len()));
        }
    }
}

fn list_codex(root: &Path, since: i64) -> Vec<Importable> {
    let mut files = Vec::new();
    collect_rollouts(&root.join("sessions"), 0, &mut files);
    // a reverted thread is listed once, by its first file, as new as its
    // newest segment
    let mut newest: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    for (path, at, _) in &files {
        if let Some((id, _)) = codex_name(path) {
            let e = newest.entry(id).or_insert(*at);
            *e = (*e).max(*at);
        }
    }
    files.retain(|f| codex_name(&f.0).is_some_and(|(_, segment)| !segment));
    for f in files.iter_mut() {
        if let Some(at) = codex_id(&f.0).and_then(|id| newest.get(&id)) {
            f.1 = *at;
        }
    }
    files.retain(|f| f.1 >= since);
    files.sort_by_key(|f| std::cmp::Reverse(f.1));
    files.truncate(LIST_MAX);
    files
        .into_iter()
        .filter_map(|(path, updated_at, size)| described(path, updated_at, size, |path| {
            let id = codex_id(path)?;
            let (mut cwd, mut first) = (String::new(), String::new());
            for line in read_head(path, HEAD_BYTES).lines() {
                let Some(v) = parse_line(line) else { continue };
                if v.get("type").and_then(Value::as_str) == Some("session_meta") && cwd.is_empty() {
                    cwd = v.pointer("/payload/cwd").and_then(Value::as_str).unwrap_or("").to_string();
                }
                if first.is_empty() {
                    if let Some(m) = codex_rows(&v, 0).into_iter().find(|m| m.role == "user") {
                        first = m.text;
                    }
                }
                if !first.is_empty() && !cwd.is_empty() {
                    break;
                }
            }
            if first.is_empty() {
                return None;
            }
            Some(Importable { provider: Provider::Codex, id, title: one_line(&first, 90), cwd, updated_at, size, imported_as: None })
        }))
        .collect()
}

fn load_codex(path: &Path) -> Result<Loaded, String> {
    let mut out = Loaded::default();
    let mut last_ts = 0;
    for_each_line(path, |line| {
        if line.len() > 65_536 && (line.contains("\"function_call_output\"") || line.contains("\"world_state\"")) {
            return;
        }
        let Some(v) = parse_line(line) else { return };
        let ts = ts_secs(&v);
        if ts > 0 {
            last_ts = ts;
        }
        match v.get("type").and_then(Value::as_str) {
            Some("session_meta") if out.cwd.is_empty() => {
                out.cwd = v.pointer("/payload/cwd").and_then(Value::as_str).unwrap_or("").to_string();
            }
            Some("turn_context") => {
                if let Some(m) = v.pointer("/payload/model").and_then(Value::as_str) {
                    out.model = Some(m.to_string());
                }
            }
            _ => out.messages.extend(codex_rows(&v, ts.max(last_ts))),
        }
    })?;
    finish(&mut out, Provider::Codex);
    Ok(out)
}

// ---------- shared ----------

/// Title, row cap and the provider label of the imported agent rows.
fn finish(out: &mut Loaded, provider: Provider) {
    if out.messages.len() > MSG_MAX {
        // keep the newest rows, and start on a request
        let cut = out.messages.len() - MSG_MAX;
        let start = out.messages[cut..].iter().position(|m| m.role == "user").map(|i| cut + i).unwrap_or(cut);
        out.dropped = start;
        out.messages.drain(..start);
    }
    if out.title.trim().is_empty() {
        out.title = out.messages.iter().find(|m| m.role == "user").map(|m| one_line(&m.text, 52)).unwrap_or_default();
    }
    for m in &mut out.messages {
        if m.role == "agent" {
            m.provider = Some(provider);
            m.profile_label = Some("Terminal".into());
        }
    }
}

pub fn list(provider: Provider, since: i64) -> Vec<Importable> {
    let Some(root) = root(provider) else { return Vec::new() };
    match provider {
        Provider::Claude => list_claude(&root, since),
        Provider::Codex => list_codex(&root, since),
        _ => Vec::new(),
    }
}

/// Where a CLI, a system or Renviel itself keeps its own folders: never a
/// project of the person's.
fn is_project(dir: &Path, home: Option<&Path>) -> bool {
    let temp = std::env::temp_dir();
    let own = |c: std::path::Component| matches!(c.as_os_str().to_str(), Some(".renviel" | ".claude" | ".codex"));
    dir.is_absolute()
        && dir.parent().is_some()
        && home != Some(dir)
        && !dir.components().any(own)
        && ![temp.as_path(), Path::new("/tmp"), Path::new("/private/tmp"), Path::new("/var/folders"), Path::new("/private/var/folders")]
            .iter()
            .any(|t| dir.starts_with(t))
        && dir.is_dir()
}

/// The folders `rows` were started in, the most recently used first. Only
/// folders that are still there, and only their names are looked at: nothing
/// in them is opened (macOS would ask about Desktop or Documents).
pub fn by_folder(rows: Vec<Importable>, home: Option<&Path>) -> Vec<TerminalProject> {
    let mut out: Vec<TerminalProject> = Vec::new();
    let mut at: std::collections::HashMap<String, Option<usize>> = std::collections::HashMap::new();
    let mut rows = rows;
    rows.sort_by_key(|r| std::cmp::Reverse(r.updated_at));
    for r in rows {
        let dir = if r.cwd.len() > 1 { r.cwd.trim_end_matches(['/', '\\']) } else { r.cwd.as_str() };
        // Windows writes one folder as c:\x and C:\X
        let key = if cfg!(target_os = "windows") { dir.to_lowercase().replace('/', "\\") } else { dir.to_string() };
        let slot = *at.entry(key).or_insert_with(|| {
            is_project(Path::new(dir), home).then(|| {
                out.push(TerminalProject { dir: dir.to_string(), chats: Vec::new() });
                out.len() - 1
            })
        });
        if let Some(i) = slot {
            out[i].chats.push(r);
        }
    }
    out
}

/// The transcript of session `id`, looked up in the person's real home (never
/// a path the caller names).
pub fn find(provider: Provider, id: &str) -> Option<PathBuf> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return None;
    }
    let root = root(provider)?;
    match provider {
        Provider::Claude => std::fs::read_dir(root.join("projects"))
            .ok()?
            .flatten()
            .map(|p| p.path().join(format!("{id}.jsonl")))
            .find(|p| p.is_file()),
        Provider::Codex => {
            let mut files = Vec::new();
            collect_rollouts(&root.join("sessions"), 0, &mut files);
            files.into_iter().map(|f| f.0).find(|p| codex_name(p).is_some_and(|(t, segment)| t == id && !segment))
        }
        _ => None,
    }
}

pub fn load(provider: Provider, path: &Path) -> Result<Loaded, String> {
    match provider {
        Provider::Claude => load_claude(path),
        Provider::Codex => load_codex(path),
        _ => Err("this provider's sessions can't be imported".into()),
    }
}

/// The folder name Claude Code files a project's transcripts under (probed on
/// 2.1.278): the real path with every character that isn't an ASCII letter or
/// digit replaced by `-` (per UTF-16 unit); past 200 characters it is cut
/// there and `-` + the base-36 absolute value of the path's Java-style 31-hash
/// is appended. (The CLI also NFC-normalises the path; a transcript filed
/// under a slightly different name is still found by its id — it scans every
/// project folder when the computed one doesn't have it.)
fn claude_project_dir(cwd: &str) -> String {
    let real = std::fs::canonicalize(cwd).map(|p| p.display().to_string()).unwrap_or_else(|_| cwd.to_string());
    // Windows' canonical form starts with the \\?\ prefix, which the CLI never sees
    let real = real.strip_prefix(r"\\?\").unwrap_or(&real).to_string();
    let slug: String = real.encode_utf16().map(|u| if matches!(u, 0x30..=0x39 | 0x41..=0x5a | 0x61..=0x7a) { u as u8 as char } else { '-' }).collect();
    if slug.len() <= 200 {
        return slug;
    }
    let mut h: i32 = 0;
    for u in real.encode_utf16() {
        h = h.wrapping_mul(31).wrapping_add(u as i32);
    }
    let mut n = h.unsigned_abs();
    let mut digits = Vec::new();
    while n > 0 {
        digits.push(std::char::from_digit(n % 36, 36).unwrap());
        n /= 36;
    }
    if digits.is_empty() {
        digits.push('0');
    }
    format!("{}-{}", &slug[..200], digits.iter().rev().collect::<String>())
}

/// Put a copy of the transcript where `profile`'s CLI looks for its sessions,
/// so it can resume session `id` itself. False when it can't (then the import
/// carries on from a handoff note). The original is never touched.
///
/// A copy left by an earlier import that no longer matches the original (the
/// conversation went on in the terminal, or a deleted Renviel session added
/// turns to it) is replaced, so the CLI resumes what was just imported —
/// unless `in_use`: a Renviel session of this account still resumes that copy,
/// and it isn't overwritten (false: the import carries on from a note).
pub fn install_for_resume(profile: &crate::model::Profile, provider: Provider, path: &Path, id: &str, cwd: &str, in_use: bool) -> bool {
    let Some(home) = profile.home_dir.clone() else { return false };
    if profile.provider != provider {
        return false;
    }
    let target = match provider {
        Provider::Claude => home.join("projects").join(claude_project_dir(cwd)).join(format!("{id}.jsonl")),
        Provider::Codex => {
            // keep the Y/M/D folders of the original's `sessions` directory
            let Some(sessions) = path.ancestors().find(|a| a.file_name().is_some_and(|n| n == "sessions")) else { return false };
            let Ok(rel) = path.strip_prefix(sessions) else { return false };
            // a thread Codex reverted keeps the cut in its own database and its later
            // turns in segments: a copy of the first file would resume something else
            let mut all = Vec::new();
            collect_rollouts(sessions, 0, &mut all);
            if all.iter().any(|f| codex_name(&f.0).is_some_and(|(t, segment)| t == id && segment)) {
                return false;
            }
            home.join("sessions").join(rel)
        }
        _ => return false,
    };
    let Some(dir) = target.parent() else { return false };
    if target.exists() {
        if same_contents(path, &target) {
            return true; // imported before: the CLI already has it
        }
        if in_use {
            return false;
        }
        // a copy beside it, then renamed over the old one: never half a file
        let tmp = dir.join(format!("{id}.jsonl.renviel-tmp-{}", uuid::Uuid::new_v4().simple()));
        if std::fs::copy(path, &tmp).is_err() {
            let _ = std::fs::remove_file(&tmp);
            return false;
        }
        if std::fs::rename(&tmp, &target).is_err() {
            let _ = std::fs::remove_file(&tmp);
            return false;
        }
        return true;
    }
    std::fs::create_dir_all(dir).is_ok() && std::fs::copy(path, &target).is_ok()
}

/// Whether two files hold the same bytes (read in pieces: transcripts can be
/// hundreds of MB).
fn same_contents(a: &Path, b: &Path) -> bool {
    use std::io::Read;
    let (Ok(ma), Ok(mb)) = (std::fs::metadata(a), std::fs::metadata(b)) else { return false };
    if ma.len() != mb.len() {
        return false;
    }
    let (Ok(mut fa), Ok(mut fb)) = (std::fs::File::open(a), std::fs::File::open(b)) else { return false };
    let (mut ba, mut bb) = (vec![0u8; 1 << 16], vec![0u8; 1 << 16]);
    loop {
        let Ok(n) = fa.read(&mut ba) else { return false };
        if n == 0 {
            // `b` has the same length, so it ends here too
            return true;
        }
        if fb.read_exact(&mut bb[..n]).is_err() || ba[..n] != bb[..n] {
            return false;
        }
    }
}

/// Renviel session ids by `"<provider>:<cli id>"`, remembered in
/// `~/.renviel/imports.json` so a transcript isn't offered twice.
pub fn imports_path() -> PathBuf {
    crate::store::app_dir().join("imports.json")
}

pub fn read_imports() -> BTreeMap<String, String> {
    std::fs::read_to_string(imports_path()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn remember_import(provider: Provider, id: &str, session_id: &str) {
    // read, add, write as one step
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _held = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut m = read_imports();
    m.insert(format!("{}:{id}", provider.as_str()), session_id.to_string());
    if let Ok(text) = serde_json::to_string_pretty(&m) {
        let _ = crate::store::write_private(&imports_path(), text.as_bytes());
    }
}

/// Mark the listed transcripts that already are Renviel sessions: through the
/// remembered imports, or a session whose own CLI thread this is.
/// The session a transcript was brought in as, if it ever was (it may be gone).
pub fn imported(provider: Provider, id: &str) -> Option<String> {
    read_imports().remove(&format!("{}:{id}", provider.as_str()))
}

pub fn mark_imported(list: &mut [Importable], live_sessions: &HashSet<String>, cli_ids: &HashSet<String>) {
    let imports = read_imports();
    for i in list {
        let key = format!("{}:{}", i.provider.as_str(), i.id);
        i.imported_as = imports.get(&key).filter(|s| live_sessions.contains(*s)).cloned();
        if i.imported_as.is_none() && cli_ids.contains(&i.id) {
            i.imported_as = Some(String::new());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("renviel-import-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    const CLAUDE: &str = r##"{"type":"queue-operation","operation":"enqueue","sessionId":"abc","timestamp":"2026-09-12T10:00:00.000Z"}
{"type":"user","message":{"role":"user","content":"Add rate limiting to the token endpoint"},"cwd":"/work/api","sessionId":"abc","timestamp":"2026-09-12T10:00:01.000Z","uuid":"u1"}
{"type":"ai-title","aiTitle":"Rate limiting for the token endpoint","sessionId":"abc"}
{"type":"assistant","message":{"id":"m1","role":"assistant","model":"claude-opus-4-7","content":[{"type":"thinking","thinking":"hmm"}]},"timestamp":"2026-09-12T10:00:02.000Z","cwd":"/work/api"}
{"type":"assistant","message":{"id":"m1","role":"assistant","model":"claude-opus-4-7","content":[{"type":"text","text":"I'll look at the endpoint first."}]},"timestamp":"2026-09-12T10:00:03.000Z","cwd":"/work/api"}
{"type":"assistant","message":{"id":"m1","role":"assistant","model":"claude-opus-4-7","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls src"}}]},"timestamp":"2026-09-12T10:00:04.000Z","cwd":"/work/api"}
{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"a.ts"}]},"timestamp":"2026-09-12T10:00:05.000Z"}
{"type":"assistant","isSidechain":true,"message":{"id":"m9","role":"assistant","content":[{"type":"text","text":"a subagent talking"}]},"timestamp":"2026-09-12T10:00:05.500Z"}
{"type":"assistant","message":{"id":"m2","role":"assistant","model":"claude-opus-4-7","content":[{"type":"tool_use","id":"t2","name":"Edit","input":{"file_path":"/work/api/src/a.ts","old_string":"a","new_string":"b"}}]},"timestamp":"2026-09-12T10:00:06.000Z"}
{"type":"user","isMeta":true,"message":{"role":"user","content":"Caveat: the messages below were generated by the user"},"timestamp":"2026-09-12T10:00:07.000Z"}
{"type":"user","message":{"role":"user","content":"<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args>keep the plan</command-args>"},"timestamp":"2026-09-12T10:00:08.000Z"}
{"type":"user","message":{"role":"user","content":"<local-command-stdout>Compacted</local-command-stdout>"},"timestamp":"2026-09-12T10:00:09.000Z"}
{"type":"assistant","message":{"id":"m3","role":"assistant","model":"claude-opus-4-7","content":[{"type":"text","text":"Done: the endpoint now limits to 10/min."}]},"timestamp":"2026-09-12T10:00:10.000Z"}
"##;

    #[test]
    fn chats_are_gathered_by_the_folder_they_ran_in() {
        // a checkout in a temp folder: nothing under it counts as a project
        let here = Path::new(env!("CARGO_MANIFEST_DIR"));
        let temps = [std::env::temp_dir(), "/tmp".into(), "/private/tmp".into(), "/var/folders".into(), "/private/var/folders".into()];
        // (nor is a worktree inside `.claude`, where this checkout may be)
        let agents = |c: std::path::Component| matches!(c.as_os_str().to_str(), Some(".renviel" | ".claude" | ".codex"));
        if temps.iter().any(|t| here.starts_with(t)) || here.components().any(agents) {
            return;
        }
        // not under the temp dir, which is never a project: beside the build
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("import-folders-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        for d in ["api", "web", ".claude/worktrees/x", ".renviel/scratch/y"] {
            std::fs::create_dir_all(base.join(d)).unwrap();
        }
        let row = |id: &str, dir: &Path, at: i64| Importable {
            provider: Provider::Claude,
            id: id.into(),
            title: id.into(),
            cwd: dir.to_string_lossy().into_owned(),
            updated_at: at,
            size: 1,
            imported_as: None,
        };
        let temp = std::env::temp_dir();
        let rows = vec![
            row("a", &base.join("api"), 10),
            row("b", &base.join("web"), 30),
            row("c", &base.join("api"), 20),
            row("gone", &base.join("gone"), 40),
            row("home", &base, 50),
            row("tool", &base.join(".claude/worktrees/x"), 60),
            row("own", &base.join(".renviel/scratch/y"), 60),
            row("temp", &temp, 60),
            row("none", Path::new(""), 60),
            row("root", Path::new("/"), 60),
        ];
        let got = by_folder(rows, Some(&base));
        let ids: Vec<(String, Vec<&str>)> = got.iter().map(|p| (Path::new(&p.dir).file_name().unwrap().to_string_lossy().into_owned(), p.chats.iter().map(|c| c.id.as_str()).collect())).collect();
        assert_eq!(ids, vec![("web".to_string(), vec!["b"]), ("api".to_string(), vec!["c", "a"])]);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// This computer's own chats: counts and times only, no name is printed.
    #[test]
    #[ignore]
    fn real_projects_of_the_last_month() {
        let since = std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs() as i64 - 30 * 86_400;
        for round in ["first", "again"] {
            let at = std::time::Instant::now();
            let rows: Vec<Importable> = [Provider::Claude, Provider::Codex].into_iter().flat_map(|p| list(p, since)).collect();
            let n = rows.len();
            let got = by_folder(rows, dirs::home_dir().as_deref());
            println!("{round}: {n} chats, folders with {:?} chats, {:?}", got.iter().map(|p| p.chats.len()).collect::<Vec<_>>(), at.elapsed());
        }
    }

    #[test]
    fn a_list_since_a_day_leaves_older_files_unread_and_reads_a_file_once() {
        let home = temp("since");
        let path = home.join("projects/-work-api/abc.jsonl");
        write(&path, CLAUDE);
        let at = mtime_secs(&std::fs::metadata(&path).unwrap());
        assert_eq!(list_claude(&home, at).len(), 1);
        assert!(list_claude(&home, at + 1).is_empty());
        let mut reads = 0;
        for size in [1, 1, 2] {
            described(home.join("x.jsonl"), 5, size, |_| {
                reads += 1;
                None
            });
        }
        assert_eq!(reads, 2, "the same time and size is the same file");
    }

    #[test]
    fn a_claude_transcript_becomes_user_agent_and_tool_rows() {
        let dir = temp("claude-load");
        let path = dir.join("abc.jsonl");
        write(&path, CLAUDE);
        let l = load_claude(&path).unwrap();
        assert_eq!(l.title, "Rate limiting for the token endpoint");
        assert_eq!(l.cwd, "/work/api");
        assert_eq!(l.model.as_deref(), Some("claude-opus-4-7"));
        let rows: Vec<(&str, &str, &str)> = l.messages.iter().map(|m| (m.role.as_str(), m.kind.as_str(), m.text.as_str())).collect();
        assert_eq!(
            rows,
            vec![
                ("user", "text", "Add rate limiting to the token endpoint"),
                ("agent", "text", "I'll look at the endpoint first."),
                ("tool", "Bash", "ls src"),
                ("tool", "Edit", "/work/api/src/a.ts"),
                ("user", "text", "/compact keep the plan"),
                ("agent", "text", "Done: the endpoint now limits to 10/min."),
            ]
        );
        // the agent rows say which CLI wrote them; times follow the lines
        assert_eq!(l.messages[1].provider, Some(Provider::Claude));
        assert_eq!(l.messages[1].profile_label.as_deref(), Some("Terminal"));
        assert!(l.messages[0].ts > 0 && l.messages[5].ts > l.messages[0].ts);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn claude_sessions_are_listed_newest_first_with_a_title_and_a_folder() {
        let home = temp("claude-list");
        write(&home.join("projects/-work-api/abc.jsonl"), CLAUDE);
        // no title line: the first request names it
        write(
            &home.join("projects/-work-web/def.jsonl"),
            r#"{"type":"user","message":{"role":"user","content":"Fix the flaky login test\nit fails on CI"},"cwd":"/work/web","timestamp":"2026-09-13T10:00:00.000Z"}
{"type":"assistant","message":{"id":"m","role":"assistant","content":[{"type":"text","text":"ok"}]},"timestamp":"2026-09-13T10:00:01.000Z"}
"#,
        );
        // only the CLI's own bookkeeping: not offered
        write(&home.join("projects/-work-x/ghi.jsonl"), &format!("{}\n{}", r#"{"type":"queue-operation","operation":"enqueue","sessionId":"ghi"}"#, " ".repeat(300)));
        let list = list_claude(&home, 0);
        assert_eq!(list.len(), 2);
        let titles: Vec<&str> = list.iter().map(|i| i.title.as_str()).collect();
        assert!(titles.contains(&"Rate limiting for the token endpoint") && titles.contains(&"Fix the flaky login test"));
        let web = list.iter().find(|i| i.id == "def").unwrap();
        assert_eq!((web.cwd.as_str(), web.provider), ("/work/web", Provider::Claude));
        assert!(web.updated_at > 0);
        let _ = std::fs::remove_dir_all(&home);
    }

    const CODEX: &str = r##"{"timestamp":"2026-09-21T03:50:58.000Z","type":"session_meta","payload":{"id":"01a0c171-d7ba-7911-9661-440aa4b05013","cwd":"/work/api","base_instructions":{"text":"long"}}}
{"timestamp":"2026-09-21T03:50:59.000Z","type":"response_item","payload":{"type":"message","role":"developer","content":[{"type":"input_text","text":"<permissions instructions>..."}]}}
{"timestamp":"2026-09-21T03:50:59.100Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"# AGENTS.md instructions for /work/api\n\n<INSTRUCTIONS>be brief</INSTRUCTIONS>"},{"type":"input_text","text":"<environment_context>cwd</environment_context>"}]}}
{"timestamp":"2026-09-21T03:51:00.000Z","type":"turn_context","payload":{"model":"gpt-5.5","cwd":"/work/api","effort":"high"}}
{"timestamp":"2026-09-21T03:51:01.000Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Rename the helper and update callers"}]}}
{"timestamp":"2026-09-21T03:51:02.000Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","content":"Rename the helper and update callers"}}}
{"timestamp":"2026-09-21T03:51:03.000Z","type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{\"command\":[\"bash\",\"-lc\",\"rg helper src\"]}","call_id":"c1"}}
{"timestamp":"2026-09-21T03:51:04.000Z","type":"response_item","payload":{"type":"function_call_output","call_id":"c1","output":"src/a.ts:1"}}
{"timestamp":"2026-09-21T03:51:05.000Z","type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","input":"*** Begin Patch\n*** Update File: src/a.ts\n@@\n-a\n+b\n*** Add File: src/b.ts\n+x\n*** End Patch","call_id":"c2"}}
{"timestamp":"2026-09-21T03:51:06.000Z","type":"response_item","payload":{"type":"function_call","name":"exec_command","arguments":"{\"cmd\":\"cargo test\",\"workdir\":\"/work/api\"}","call_id":"c3"}}
{"timestamp":"2026-09-21T03:51:07.000Z","type":"response_item","payload":{"type":"reasoning","summary":[]}}
{"timestamp":"2026-09-21T03:51:08.000Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Renamed it in 3 files."}]}}
{"timestamp":"2026-09-21T03:51:09.000Z","type":"event_msg","payload":{"type":"agent_message","message":"Renamed it in 3 files."}}
"##;

    #[test]
    fn a_codex_rollout_becomes_rows_without_the_pseudo_messages() {
        let dir = temp("codex-load");
        let path = dir.join("rollout-2026-09-21T03-50-58-01a0c171-d7ba-7911-9661-440aa4b05013.jsonl");
        write(&path, CODEX);
        let l = load_codex(&path).unwrap();
        assert_eq!(l.cwd, "/work/api");
        assert_eq!(l.model.as_deref(), Some("gpt-5.5"));
        assert_eq!(l.title, "Rename the helper and update callers");
        let rows: Vec<(&str, &str, &str)> = l.messages.iter().map(|m| (m.role.as_str(), m.kind.as_str(), m.text.as_str())).collect();
        assert_eq!(
            rows,
            vec![
                ("user", "text", "Rename the helper and update callers"),
                ("tool", "command", "rg helper src"),
                ("tool", "file_change", "src/a.ts, src/b.ts"),
                ("tool", "command", "cargo test"),
                ("agent", "text", "Renamed it in 3 files."),
            ]
        );
        assert_eq!(codex_id(&path).as_deref(), Some("01a0c171-d7ba-7911-9661-440aa4b05013"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A name is outside input: a multi-byte character across the 36-byte
    /// cut used to panic (an abort in a release build) when the dialog listed
    /// the rollouts.
    #[test]
    fn a_rollout_name_that_is_not_ascii_has_no_id_and_no_panic() {
        let uuid = "01a0c171-d7ba-7911-9661-440aa4b05013";
        let name = |n: &str| codex_id(Path::new(n));
        assert_eq!(name(&format!("rollout-2026-09-21T03-50-58-{uuid}.jsonl")).as_deref(), Some(uuid));
        // the cut lands inside the second é
        assert_eq!(name(&format!("rollout-{}a.jsonl", "\u{e9}".repeat(19))), None);
        assert_eq!(name(&format!("rollout-{}.jsonl", "\u{e9}".repeat(40))), None);
        // an id of the right length that is not a UUID's characters
        assert_eq!(name(&format!("rollout-{}.jsonl", "\u{e9}".repeat(18))), None);
        assert_eq!(name(&format!("rollout-2026-{}..{}.jsonl", "a".repeat(20), "b".repeat(14))), None);
        assert_eq!(name("rollout-short.jsonl"), None);
        // lossy decoding of a non-UTF-8 name adds U+FFFD, three bytes each
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            let mut raw = b"rollout-2026-09-21T03-50-58-01a0c171-d7ba-7911-9661-440aa4b050".to_vec();
            raw.extend_from_slice(&[0xFF, 0xFE]);
            raw.extend_from_slice(b".jsonl");
            assert_eq!(codex_id(Path::new(std::ffi::OsStr::from_bytes(&raw))), None);
        }
    }

    #[test]
    fn newer_codex_rollouts_tag_what_the_person_typed() {
        let line = |role: &str, blocks: &str, kinds: &str| {
            format!(r#"{{"timestamp":"2026-10-01T10:00:00.000Z","type":"response_item","payload":{{"type":"message","role":"{role}","content":[{blocks}],"kinds":[{kinds}]}}}}"#)
        };
        let text = |t: &str| format!(r#"{{"type":"input_text","text":"{t}"}}"#);
        // the CLI's own blocks, then the person's request, then a block that merely LOOKS like a tag
        let raw = [
            line("user", &format!("{},{}", text("# AGENTS.md instructions\\nbe brief"), text("<environment_context>cwd</environment_context>")), r#""agents_md.instructions","environments.environment_context""#),
            line("user", &text("Fix the flaky test"), r#""user.text""#),
            line("user", &format!("{},{}", text("<plugin_list>x</plugin_list>"), text("then add a test")), r#""plugins.list","user.text""#),
        ]
        .join("\n");
        let dir = temp("codex-kinds");
        let path = dir.join("rollout-2026-10-01T10-00-00-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl");
        write(&path, &raw);
        let l = load_codex(&path).unwrap();
        let rows: Vec<&str> = l.messages.iter().map(|m| m.text.as_str()).collect();
        assert_eq!(rows, vec!["Fix the flaky test", "then add a test"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// After a `thread/revert` Codex goes on in `rollout-<time>-<thread>_<segment>.jsonl`
    /// (0.174.0): the thread is listed once, under its own id, as new as its newest
    /// segment; it is found by its first file and not resumed from a copy of it (the
    /// cut lives in Codex's database).
    #[test]
    fn a_reverted_codex_thread_is_listed_once_under_its_own_id() {
        let id = "01a0c171-d7ba-7911-9661-440aa4b05013";
        let seg = "01a250c2-db0b-7a42-9e9b-667eefa329c9";
        assert_eq!(codex_name(Path::new(&format!("rollout-2026-09-21T03-50-58-{id}_{seg}.jsonl"))), Some((id.to_string(), true)));
        assert_eq!(codex_name(Path::new(&format!("rollout-2026-09-21T03-50-58-{id}_short.jsonl"))), None);
        let home = temp("codex-list-reverted");
        let base = home.join(format!("sessions/2026/09/21/rollout-2026-09-21T03-50-58-{id}.jsonl"));
        write(&base, CODEX);
        let segment = CODEX.replace("Rename the helper and update callers", "after the cut");
        write(&home.join(format!("sessions/2026/09/23/rollout-2026-09-23T10-00-00-{id}_{seg}.jsonl")), &segment);
        let list = list_codex(&home, 0);
        assert_eq!(list.len(), 1, "{:?}", list.iter().map(|i| &i.id).collect::<Vec<_>>());
        assert_eq!(list[0].id, id);
        assert_eq!(list[0].title, "Rename the helper and update callers");
        assert_eq!(codex_rollout(&home.join("sessions"), id), Some(base.clone()));
        assert_eq!(codex_rollout(&home.join("sessions"), seg), None);
        let dst = temp("codex-list-reverted-dst");
        let p: crate::model::Profile = serde_json::from_value(serde_json::json!({"id": "p", "provider": "codex", "label": "t", "home_dir": dst, "account_hint": null, "created_at": 0})).unwrap();
        assert!(!install_for_resume(&p, Provider::Codex, &base, id, "/w", false), "a copy of the first file isn't the thread");
        let _ = std::fs::remove_dir_all(&home);
        let _ = std::fs::remove_dir_all(&dst);
    }

    #[test]
    fn codex_rollouts_are_listed_by_the_first_real_request() {
        let home = temp("codex-list");
        write(&home.join("sessions/2026/09/21/rollout-2026-09-21T03-50-58-01a0c171-d7ba-7911-9661-440aa4b05013.jsonl"), CODEX);
        write(&home.join("sessions/2026/09/22/notes.txt"), "not a rollout");
        let list = list_codex(&home, 0);
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].id.as_str(), list[0].cwd.as_str()), ("01a0c171-d7ba-7911-9661-440aa4b05013", "/work/api"));
        assert_eq!(list[0].title, "Rename the helper and update callers");
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_very_long_transcript_keeps_the_newest_rows_starting_on_a_request() {
        let mut l = Loaded::default();
        for i in 0..(MSG_MAX + 40) {
            let (role, kind) = if i % 2 == 0 { ("user", "text") } else { ("agent", "text") };
            l.messages.push(ChatMsg::new(role, kind, format!("row {i}")));
        }
        finish(&mut l, Provider::Claude);
        assert!(l.messages.len() <= MSG_MAX && l.messages.len() > MSG_MAX - 3);
        assert_eq!(l.messages[0].role, "user");
        assert_eq!(l.dropped, MSG_MAX + 40 - l.messages.len());
        assert_eq!(l.title, one_line(&l.messages[0].text, 52));
    }

    #[test]
    fn claude_files_a_project_under_its_path_with_every_other_character_a_dash() {
        assert_eq!(claude_project_dir("/Users/me/Desktop/demo"), "-Users-me-Desktop-demo");
        assert_eq!(claude_project_dir("/work/app/.claude/worktrees/x"), "-work-app--claude-worktrees-x");
        assert_eq!(claude_project_dir("C:\\Users\\Jo Smith\\proj_1"), "C--Users-Jo-Smith-proj-1");
        assert_eq!(claude_project_dir("/café/ü"), "-caf---");
        assert_eq!(claude_project_dir("/a/😀"), "-a---", "a character outside the BMP is two UTF-16 units");
        // a long path is cut at 200 and ends in the base-36 hash of the path
        let long = format!("/{}", "x".repeat(229));
        let slug = claude_project_dir(&long);
        assert_eq!(slug.len(), 200 + 1 + slug.rsplit('-').next().unwrap().len());
        assert!(slug.starts_with(&format!("-{}", "x".repeat(199))));
        assert_eq!(claude_project_dir(&long), slug, "stable");
        assert_ne!(claude_project_dir(&format!("{long}y")), slug);
    }

    #[test]
    fn a_symlinked_folder_is_filed_under_its_real_path() {
        let dir = temp("slug-real");
        let real = dir.join("real");
        std::fs::create_dir_all(&real).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&real, dir.join("link")).unwrap();
            assert_eq!(claude_project_dir(&dir.join("link").display().to_string()), claude_project_dir(&real.display().to_string()));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn profile(provider: Provider, home: PathBuf) -> crate::model::Profile {
        crate::model::Profile {
            id: "p".into(),
            provider,
            label: "work".into(),
            home_dir: Some(home),
            account_hint: None,
            auth_kind: None,
            quota: None,
            plan_type: None,
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        }
    }

    #[test]
    fn a_claude_transcript_is_installed_in_the_accounts_project_folder() {
        let (src, dst) = (temp("res-src"), temp("res-dst"));
        let path = src.join("projects/-work-api/abc.jsonl");
        write(&path, CLAUDE);
        let p = profile(Provider::Claude, dst.clone());
        assert!(install_for_resume(&p, Provider::Claude, &path, "abc", "/work/api", false));
        assert_eq!(std::fs::read_to_string(dst.join("projects/-work-api/abc.jsonl")).unwrap(), CLAUDE);
        assert!(path.exists(), "the original stays");
        // again: nothing to do, still fine
        assert!(install_for_resume(&p, Provider::Claude, &path, "abc", "/work/api", false));
        // the conversation went on in the terminal: a new import replaces the old copy
        let longer = format!("{CLAUDE}{CLAUDE}");
        write(&path, &longer);
        let copy = dst.join("projects/-work-api/abc.jsonl");
        // ...but not while a Renviel session still resumes that copy
        assert!(!install_for_resume(&p, Provider::Claude, &path, "abc", "/work/api", true));
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), CLAUDE);
        assert!(install_for_resume(&p, Provider::Claude, &path, "abc", "/work/api", false));
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), longer);
        assert_eq!(std::fs::read_dir(copy.parent().unwrap()).unwrap().count(), 1, "no temp file left");
        // the same bytes in use: still resumable
        assert!(install_for_resume(&p, Provider::Claude, &path, "abc", "/work/api", true));
        // another provider's account can't resume it
        assert!(!install_for_resume(&profile(Provider::Codex, dst.clone()), Provider::Claude, &path, "abc", "/work/api", false));
        // a profile without a home of its own has nowhere to install it
        let mut shared = profile(Provider::Claude, dst.clone());
        shared.home_dir = None;
        assert!(!install_for_resume(&shared, Provider::Claude, &path, "abc", "/work/api", false));
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
    }

    /// A transcript installed by `install_for_resume` really resumes on the
    /// real claude (2.1.278): a turn in one config dir, its .jsonl copied into
    /// another account's home, `--resume` there — the earlier conversation is in
    /// the request. Needs the fake Anthropic server started with a log:
    ///   python3 src-tauri/scripts/fake-anthropic.py 18923 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18923 RENVIEL_FAKE_ANTHROPIC_LOG=<log> \
    ///   RENVIEL_CLAUDE_BIN=<claude> cargo test real_claude_resumes -- --ignored
    #[test]
    #[ignore]
    fn real_claude_resumes_an_installed_transcript() {
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let log = std::env::var("RENVIEL_FAKE_ANTHROPIC_LOG").expect("RENVIEL_FAKE_ANTHROPIC_LOG");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let root = temp("real-resume");
        let (a, b, work) = (root.join("account-a"), root.join("account-b"), root.join("work dir"));
        for d in [&a, &b, &work] {
            std::fs::create_dir_all(d).unwrap();
        }
        let run = |cfg: &Path, args: &[&str]| -> String {
            let out = std::process::Command::new(&bin)
                .args(args)
                .args(["--output-format", "stream-json", "--verbose"])
                .current_dir(&work)
                .env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("HOME", &root)
                .env("CLAUDE_CONFIG_DIR", cfg)
                .env("ANTHROPIC_BASE_URL", &base)
                .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .stdin(std::process::Stdio::null())
                .output()
                .expect("claude runs");
            String::from_utf8_lossy(&out.stdout).into_owned()
        };
        // a "terminal session" in account A
        let first = run(&a, &["-p", "My code word is ZEBRA-7. SAY:[noted]"]);
        let id = first
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .find_map(|v| v.get("session_id").and_then(Value::as_str).map(String::from))
            .expect("a session id");
        let transcript = std::fs::read_dir(a.join("projects")).unwrap().flatten().map(|d| d.path().join(format!("{id}.jsonl"))).find(|p| p.is_file()).expect("its transcript");
        // the importer sees it (listing + parsing) …
        let listed = list_claude(&a, 0);
        assert!(listed.iter().any(|i| i.id == id && i.title.contains("ZEBRA-7")), "{listed:?}");
        let loaded = load_claude(&transcript).unwrap();
        assert!(loaded.messages.iter().any(|m| m.role == "user" && m.text.contains("ZEBRA-7")));
        // … and account B resumes it after the install
        let p = profile(Provider::Claude, b.clone());
        assert!(install_for_resume(&p, Provider::Claude, &transcript, &id, &work.display().to_string(), false));
        assert!(b.join("projects").join(claude_project_dir(&work.display().to_string())).join(format!("{id}.jsonl")).is_file());
        let marks = || std::fs::read_to_string(&log).unwrap_or_default().matches("ZEBRA-7").count();
        let before = marks();
        let again = run(&b, &["-p", "What is my code word? SAY:[ZEBRA-7]", "--resume", &id]);
        assert!(again.contains("\"type\":\"result\""), "{again}");
        assert!(marks() > before + 1, "the resumed request carries the earlier conversation ({before} -> {})", marks());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_codex_rollout_is_installed_under_the_same_dated_folders() {
        let (src, dst) = (temp("cx-src"), temp("cx-dst"));
        let path = src.join("sessions/2026/09/21/rollout-2026-09-21T03-50-58-01a0c171-d7ba-7911-9661-440aa4b05013.jsonl");
        write(&path, CODEX);
        let p = profile(Provider::Codex, dst.clone());
        assert!(install_for_resume(&p, Provider::Codex, &path, "01a0c171-d7ba-7911-9661-440aa4b05013", "/work/api", false));
        let copy = dst.join("sessions/2026/09/21/rollout-2026-09-21T03-50-58-01a0c171-d7ba-7911-9661-440aa4b05013.jsonl");
        assert_eq!(std::fs::read_to_string(copy).unwrap(), CODEX);
        // a file that isn't under a `sessions` folder isn't a Codex transcript
        assert!(!install_for_resume(&p, Provider::Codex, &src.join("elsewhere.jsonl"), "x", "/w", false));
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
    }

    /// The same on the real Codex (0.155 / 0.157): a thread begun by `codex exec`
    /// in one CODEX_HOME, its rollout installed in another account's home,
    /// `exec resume` there — the earlier conversation is in the request. Needs
    /// the fake Responses server with its log (text answers only):
    ///   python3 src-tauri/scripts/fake-responses.py 18931 - <log> &
    ///   RENVIEL_FAKE_RESPONSES=http://127.0.0.1:18931/v1 RENVIEL_FAKE_RESPONSES_LOG=<log> \
    ///   RENVIEL_CODEX_BIN=<codex> cargo test real_codex_resumes -- --ignored
    #[test]
    #[ignore]
    fn real_codex_resumes_an_installed_rollout() {
        let base = std::env::var("RENVIEL_FAKE_RESPONSES").expect("RENVIEL_FAKE_RESPONSES");
        let log = std::env::var("RENVIEL_FAKE_RESPONSES_LOG").expect("RENVIEL_FAKE_RESPONSES_LOG");
        let bin = std::env::var("RENVIEL_CODEX_BIN").expect("RENVIEL_CODEX_BIN");
        let root = temp("real-codex");
        let (a, b, work) = (root.join("account-a"), root.join("account-b"), root.join("work dir"));
        for d in [&a, &b, &work] {
            std::fs::create_dir_all(d).unwrap();
        }
        let run = |home: &Path, resume: Option<&str>, prompt: &str| -> String {
            let mut cmd = std::process::Command::new(&bin);
            cmd.args(["exec", "--json", "--skip-git-repo-check"]);
            if resume.is_none() {
                cmd.arg("-C").arg(&work);
            }
            cmd.args(["-c", "model_provider=\"fake\"", "-c"])
                .arg(format!("model_providers.fake={{name=\"fake\",base_url=\"{base}\",wire_api=\"responses\",supports_websockets=false}}"))
                .args(["-m", "fake-model"]);
            if let Some(id) = resume {
                cmd.args(["resume", id]);
            }
            let out = cmd
                .arg(prompt)
                .env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("HOME", &root)
                .env("CODEX_HOME", home)
                .current_dir(&work)
                .stdin(std::process::Stdio::null())
                .output()
                .expect("codex runs");
            String::from_utf8_lossy(&out.stdout).into_owned()
        };
        // a "terminal session" in account A
        let first = run(&a, None, "My code word is ZEBRA-7.");
        let id = first
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .find_map(|v| (v["type"] == "thread.started").then(|| v["thread_id"].as_str().map(String::from)).flatten())
            .expect("exec started a thread");
        // the importer finds, lists and reads it …
        let mut files = Vec::new();
        collect_rollouts(&a.join("sessions"), 0, &mut files);
        let path = files.iter().map(|f| f.0.clone()).find(|p| codex_id(p).as_deref() == Some(id.as_str())).expect("its rollout");
        let listed = list_codex(&a, 0);
        assert!(listed.iter().any(|i| i.id == id && i.title.contains("ZEBRA-7")), "{listed:?}");
        let loaded = load_codex(&path).unwrap();
        assert!(loaded.messages.iter().any(|m| m.role == "user" && m.text.contains("ZEBRA-7")), "{:?}", loaded.messages.iter().map(|m| &m.text).collect::<Vec<_>>());
        // … and account B resumes it after the install
        let p = profile(Provider::Codex, b.clone());
        assert!(install_for_resume(&p, Provider::Codex, &path, &id, &work.display().to_string(), false));
        let seen = || std::fs::read_to_string(&log).unwrap_or_default().matches("ZEBRA-7").count();
        let before = seen();
        let again = run(&b, Some(&id), "What is my code word?");
        assert!(again.contains("thread.started") || again.contains("turn.completed"), "{again}");
        assert!(seen() > before, "the resumed request carries the earlier conversation ({before} -> {})", seen());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn only_ids_are_looked_up_never_paths() {
        for bad in ["", "../x", "a/b", "a\\b", "id with space", "..", "a.jsonl"] {
            assert!(find(Provider::Claude, bad).is_none(), "{bad}");
            assert!(find(Provider::Codex, bad).is_none(), "{bad}");
        }
        assert!(find(Provider::OpenCode, "abc").is_none());
    }

    #[test]
    fn a_text_is_clipped_and_command_lines_lose_their_shell() {
        assert!(clip(&"x".repeat(TEXT_MAX + 50)).chars().count() <= TEXT_MAX + 2);
        let v: Value = serde_json::from_str(r#"{"command":["zsh","-lc","git status && ls"]}"#).unwrap();
        assert_eq!(codex_command(&v).as_deref(), Some("git status && ls"));
        let v: Value = serde_json::from_str(r#"{"command":["git","log","-1"]}"#).unwrap();
        assert_eq!(codex_command(&v).as_deref(), Some("git log -1"));
    }

    #[test]
    fn the_head_and_tail_readers_cut_at_whole_lines() {
        let dir = temp("readers");
        let path = dir.join("f.jsonl");
        let lines: Vec<String> = (0..50).map(|i| format!("{{\"n\":{i}}}")).collect();
        write(&path, &lines.join("\n"));
        let head = read_head(&path, 100);
        assert!(head.lines().all(|l| parse_line(l).is_some()), "{head}");
        let tail = read_tail(&path, 100);
        assert!(tail.lines().all(|l| parse_line(l).is_some()), "{tail}");
        assert!(tail.lines().last().unwrap().contains("49"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
