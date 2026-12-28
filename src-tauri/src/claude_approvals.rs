//! Approval cards for Claude Code turns ("Ask").
//!
//! `claude -p` can't ask: a tool call that needs a go-ahead is denied, and
//! "Ask — confirm each action before it runs" was a promise it couldn't keep.
//! The CLI can hand its permission prompts to an MCP tool
//! (`--permission-prompt-tool mcp__<server>__<tool>`: the tool gets the tool
//! name and its input, and answers allow or deny). Renviel serves that tool
//! itself, over MCP's streamable HTTP, so there is no helper binary to ship:
//!
//! * one loopback listener (127.0.0.1, a random port) for the whole app;
//! * every turn registers a random token, and its MCP config (a 0600 file
//!   under `~/.renviel/tmp`, never argv — `ps` is world-readable) points at
//!   `http://127.0.0.1:<port>/mcp/<token>`;
//! * a `tools/call` becomes a `StreamEvent::Approval` card in the chat; the
//!   HTTP request waits until `answer` (the card's buttons) or the end of the
//!   turn (`unregister` → deny), exactly like a supervised Codex turn's cards.
//!
//! "Allow for this session" is remembered in memory for the session: edits
//! inside its folder, web searches, a web host's pages, the tools of ONE of
//! the person's configured MCP servers, and otherwise the very same tool call.

use crate::model::StreamEvent;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::Duration;
use tauri::AppHandle;

pub const SERVER: &str = "renviel-approve";
pub const TOOL: &str = "approve";
/// the MCP protocol revision answered when a client names none
const PROTOCOL: &str = "2025-06-18";
const MAX_BODY: usize = 1 << 20;
/// the longest Bash command or tool input an approval card shows (longer ones
/// are refused)
const MAX_SHOWN: usize = 4000;
/// request line / header line and header count caps of the loopback listener
const MAX_LINE: u64 = 8192;
const MAX_HEADERS: usize = 64;

/// How long the CLI waits for a card: the endpoint's own `timeout` in its MCP
/// config. A card waits for the person, and without it Claude Code gave up
/// after 5 minutes — `MCP_TOOL_TIMEOUT` (the agent tools set 300 s) and, on
/// its own, an idle limit ("sent no response or progress for 300s; aborting",
/// 2.1.278 and 2.1.289); the call was refused while the card still showed and
/// took a click that reached nothing. The per-server value lifts both for this
/// server only (probed on both versions: a 6-minute wait is allowed, with
/// `MCP_TOOL_TIMEOUT=300000` too). A day, under Node's timer limit
/// (2^31 − 1 ms, past which a timer fires at once).
const APPROVAL_TIMEOUT_MS: u64 = 86_400_000;
// long, and under Node's timer limit
const _: () = assert!(APPROVAL_TIMEOUT_MS > 3_600_000 && APPROVAL_TIMEOUT_MS < (1 << 31) - 1);
/// how often a waiting request looks at its connection
const POLL: Duration = Duration::from_millis(500);

/// `--permission-prompt-tool`'s value (Claude Code's name for an MCP tool)
pub fn prompt_tool() -> String {
    format!("mcp__{SERVER}__{TOOL}")
}

#[derive(Clone, Debug, PartialEq)]
enum Verdict {
    Allow,
    AllowSession,
    Deny,
    /// the person's answers to an AskUserQuestion card: question text → answer
    Answer(serde_json::Map<String, Value>),
}

/// Claude Code's question tool: its call is a card with options, answered
/// back as `updatedInput.answers` (probed on claude 2.1.289 through an MCP
/// permission tool: the tool is offered in this mode, the call arrives as a
/// permission request with `input.questions`, and an allow carrying
/// `answers: {question: label}` comes back to the model as "Your questions
/// have been answered: …")
const QUESTION_TOOL: &str = "AskUserQuestion";
/// an answer longer than this is cut (it goes to the model as it is)
const MAX_ANSWER: usize = 2000;

/// The questions of an AskUserQuestion input (at most 4, options at most 8).
fn questions_of(input: &Value) -> Vec<crate::model::AgentQuestion> {
    use crate::model::{AgentOption, AgentQuestion};
    let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    input
        .get("questions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|q| !s(q, "question").trim().is_empty())
        .take(4)
        .map(|q| AgentQuestion {
            id: None,
            // kept whole: it is the key the answer goes back under
            question: s(q, "question"),
            header: clip(&s(q, "header"), 40),
            multi_select: q.get("multiSelect").and_then(Value::as_bool).unwrap_or(false),
            options: q
                .get("options")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter(|o| !s(o, "label").is_empty())
                .take(8)
                .map(|o| AgentOption { label: clip(&s(o, "label"), 200), description: clip(&s(o, "description"), 400) })
                .collect(),
            // Claude Code's own picker always offers "Other"
            allow_other: true,
            secret: false,
        })
        .collect()
}

/// The card of an AskUserQuestion call: an approval of kind "question" whose
/// body is the questions as JSON (so every place that knows approval cards —
/// the resync, notifications, the attention badge — knows it too).
fn question_card(id: &str, asked: &[crate::model::AgentQuestion]) -> StreamEvent {
    StreamEvent::Approval {
        id: id.into(),
        kind: "question".into(),
        title: asked.first().map(|q| q.question.clone()).unwrap_or_default(),
        body: serde_json::to_string(asked).ok(),
        cwd: None,
        reason: None,
    }
}

/// The answers the person gave, kept to the questions that were asked, each
/// one a non-empty line of at most `MAX_ANSWER` characters.
fn clean_answers(asked: &[crate::model::AgentQuestion], given: &serde_json::Map<String, Value>) -> serde_json::Map<String, Value> {
    asked
        .iter()
        .filter_map(|q| {
            let a = given.get(&q.question)?.as_str()?.trim();
            (!a.is_empty()).then(|| (q.question.clone(), Value::String(clip(a, MAX_ANSWER))))
        })
        .collect()
}

struct Pending {
    tx: SyncSender<Verdict>,
    /// the JSON-RPC id of the CLI's `tools/call` (`notifications/cancelled` names it)
    rpc_id: Value,
    /// the card the person was shown — a window that restarts mid-turn asks for it again
    card: StreamEvent,
}

struct Turn {
    app: Option<AppHandle>,
    session: String,
    workdir: PathBuf,
    /// the MCP servers Renviel configured for this turn's account, by the name
    /// Claude Code puts in its tool ids (`engine::claude_mcp_server_names`)
    servers: Vec<String>,
    pending: HashMap<String, Pending>,
    seq: u64,
}

/// what "Allow for this session" remembered
#[derive(Clone, Debug, PartialEq)]
enum Rule {
    /// any file edit inside the session's folder (turns are undoable)
    Edits,
    /// this very tool call
    Exact(String, Value),
    /// web searches: every query differs, so "the same call" would ask each time
    Searches,
    /// pages of this host (WebFetch)
    Host(String),
    /// every tool of ONE configured MCP server (`mcp__<server>__*`). Such a
    /// call is a card of its own now that Accept edits no longer pre-approves
    /// servers: without this, a server with six tools asks six times, and a
    /// person who trusts the server gets no way to say so
    McpServer(String),
}

/// The configured server a tool id `mcp__<server>__<tool>` belongs to, only
/// when exactly one of the configured servers can own it. A name containing
/// `__` makes the id ambiguous (`mcp__a__b__t` is server `a` with tool `b__t`
/// or server `a__b` with tool `t`, and the CLI splits on the first `__`): then
/// there is no answer and the rule stays "this very call", never wider than
/// the one server the person was asked about.
fn mcp_server_of<'a>(tool: &str, servers: &'a [String]) -> Option<&'a str> {
    let rest = tool.strip_prefix("mcp__")?;
    let mut owners = servers.iter().filter(|s| rest.strip_prefix(s.as_str()).is_some_and(|t| t.starts_with("__") && t.len() > 2));
    let first = owners.next()?;
    owners.next().is_none().then_some(first.as_str())
}

/// The host a WebFetch call reads, lower-cased; None for anything but a plain
/// http(s) URL. The CLI reads the URL with the WHATWG parser (a backslash is a
/// path separator there), so this answers only when the `url` crate and the
/// text agree on the authority — userinfo, backslashes, whitespace, control or
/// non-ASCII characters, IP literals, a trailing-dot host or an authority that
/// is not exactly `host[:digits]` give None and the rule stays "this very call".
fn fetch_host(input: &Value) -> Option<String> {
    let raw = input.get("url").and_then(Value::as_str)?;
    if raw.chars().any(|c| c == '\\' || c.is_whitespace() || c.is_control() || !c.is_ascii()) {
        return None;
    }
    let (scheme, rest) = raw.split_once("://")?;
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    let url = tauri::Url::parse(raw).ok()?;
    if !url.scheme().eq_ignore_ascii_case(scheme) || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    // domain() is None for IPv4 / IPv6 literals: those stay exact calls
    let host = url.domain()?.to_string();
    if host.is_empty() || host.ends_with('.') {
        return None;
    }
    // the text's own authority must be that host (and at most a numeric port):
    // "https:///h", "https://h@evil", "https://%68…" all differ
    let authority = rest.split(['/', '?', '#']).next()?.to_ascii_lowercase();
    let tail = authority.strip_prefix(&host)?;
    let port_ok = tail.is_empty() || tail.strip_prefix(':').is_some_and(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
    port_ok.then_some(host)
}

/// What "Allow for this session" remembers for a call.
fn session_rule(tool: &str, input: &Value, servers: &[String]) -> Rule {
    match tool {
        t if is_edit(t) => Rule::Edits,
        t if mcp_server_of(t, servers).is_some() => Rule::McpServer(mcp_server_of(t, servers).unwrap_or_default().to_string()),
        "WebSearch" => Rule::Searches,
        "WebFetch" => fetch_host(input).map(Rule::Host).unwrap_or_else(|| Rule::Exact(tool.into(), input.clone())),
        _ => Rule::Exact(tool.into(), input.clone()),
    }
}

/// token -> the running turn
static TURNS: LazyLock<Mutex<HashMap<String, Arc<Mutex<Turn>>>>> = LazyLock::new(Default::default);
/// session id -> its running turn's token
static SESSIONS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);
/// session id -> what the person allowed for the rest of the session
static ALLOWED: LazyLock<Mutex<HashMap<String, Vec<Rule>>>> = LazyLock::new(Default::default);
static PORT: OnceLock<u16> = OnceLock::new();

fn is_edit(tool: &str) -> bool {
    matches!(tool, "Edit" | "Write" | "MultiEdit" | "NotebookEdit")
}

fn edited_path(input: &Value) -> Option<&str> {
    input.get("file_path").or_else(|| input.get("notebook_path")).and_then(Value::as_str)
}

/// `path` is absolute and stays inside `dir` (no `..` games)
fn inside(dir: &Path, path: &str) -> bool {
    let p = Path::new(path);
    p.is_absolute() && !p.components().any(|c| matches!(c, Component::ParentDir)) && p.starts_with(dir)
}

/// Files and folders whose content RUNS later without another question
/// (hooks, tool configs, MCP servers, CI, shell start-up, package-manager and
/// git config): a standing "allow edits" never covers them — each of those
/// edits gets its own card. The second half: more names Claude Code itself
/// treats as sensitive (undocumented, may change).
const PROTECTED: [&str; 37] = [
    ".git", ".claude", ".mcp.json", ".vscode", ".idea", ".husky", ".github", ".gemini", ".cursor",
    ".opencode", ".codex", ".grok", ".copilot", ".agents", ".gitmodules", ".envrc", ".npmrc",
    ".gitconfig", ".zshenv", ".zlogin", ".zlogout", ".bash_login", ".bash_logout", ".bash_aliases",
    ".yarnrc.yml", ".pnp.cjs", ".pnpmfile.cjs", "bunfig.toml", ".pre-commit-config.yaml",
    "lefthook.yml", "lefthook.yaml", ".devcontainer", ".devcontainer.json", ".cargo", ".yarn", ".mvn",
    "pyrightconfig.json",
];

/// Unicode's default-ignorable code points (DerivedCoreProperties,
/// `Default_Ignorable_Code_Point`): zero-width joiners and spaces, direction
/// marks and embeddings, the BOM, variation selectors, tags. HFS+ (Mac OS
/// Extended, still the format of many external drives) skips U+200C-200F,
/// U+202A-202E, U+206A-206F and U+FEFF when it compares names, so
/// ".mcp\u{200C}.json" opens ".mcp.json" there; the whole set goes.
fn ignorable(c: char) -> bool {
    matches!(c as u32,
        0x00AD | 0x034F | 0x061C | 0x115F..=0x1160 | 0x17B4..=0x17B5 | 0x180B..=0x180F
        | 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x206F | 0x3164 | 0xFE00..=0xFE0F
        | 0xFEFF | 0xFFA0 | 0xFFF0..=0xFFF8 | 0x1BCA0..=0x1BCA3 | 0x1D173..=0x1D17A
        | 0xE0000..=0xE0FFF)
}

/// A name as a case-insensitive volume compares it: default-ignorable code
/// points dropped (HFS+), then lower case of the upper case, so the long s (ſ,
/// U+017F) is "s", the Kelvin sign "k" and the dotless ı "i" — APFS folds ſ to
/// s and NTFS compares upper case, so ".mcp.jſon" IS ".mcp.json" there.
/// Canonical decomposition (HFS+ and APFS compare NFD) adds nothing here: the
/// only one that ends in a protected name's letters is the Kelvin sign. Folding
/// more than a volume does only asks more.
fn fold(name: &str) -> String {
    name.chars().filter(|c| !ignorable(*c)).flat_map(char::to_uppercase).flat_map(char::to_lowercase).collect()
}

fn is_protected(rel: &Path) -> bool {
    let names: Vec<String> = rel
        .components()
        .filter_map(|c| match c {
            Component::Normal(n) => Some(fold(&n.to_string_lossy())),
            _ => None,
        })
        .collect();
    names.iter().any(|n| {
        PROTECTED.iter().any(|p| n == *p)
            || n == "gradle-wrapper.properties"
            || (n.starts_with('.') && (n.ends_with("rc") || n.ends_with("profile")))
            // Win32 drops a trailing dot or space (".mcp.json." IS ".mcp.json") and reads
            // `name:stream` as an alternate stream, and 8.3 short names (MCP~1.JSO) are
            // another spelling: none of those is compared by equality above, so a
            // standing rule never covers a name written that way
            || n.ends_with(['.', ' '])
            || n.contains(':')
            || (cfg!(windows) && n.contains('~'))
    }) || names.windows(2).any(|w| w[0] == ".config" && w[1] == "git")
}

/// The path with every symlink resolved — for a file that doesn't exist yet,
/// its nearest existing parent is resolved and the rest appended.
fn resolve(path: &Path) -> Option<PathBuf> {
    let mut rest = Vec::new();
    let mut cur = path;
    loop {
        if let Ok(real) = cur.canonicalize() {
            return Some(rest.iter().rev().fold(real, |acc, c| acc.join(c)));
        }
        rest.push(cur.file_name()?.to_owned());
        cur = cur.parent()?;
    }
}

/// An edit a standing "allow edits" rule may cover: textually inside the
/// folder, REALLY inside it once symlinks are followed, and not a protected one.
fn plain_edit_inside(dir: &Path, path: &str) -> bool {
    if !inside(dir, path) {
        return false;
    }
    let (Some(real), Ok(base)) = (resolve(Path::new(path)), dir.canonicalize()) else { return false };
    match real.strip_prefix(&base) {
        Ok(rel) => !is_protected(rel) && !is_protected(Path::new(path).strip_prefix(dir).unwrap_or(rel)),
        Err(_) => false,
    }
}

fn rule_allows(rule: &Rule, workdir: &Path, servers: &[String], tool: &str, input: &Value) -> bool {
    match rule {
        // the id must still belong to exactly that server today (the list is the turn's own)
        Rule::McpServer(s) => mcp_server_of(tool, servers) == Some(s.as_str()),
        Rule::Edits => is_edit(tool) && edited_path(input).is_some_and(|p| plain_edit_inside(workdir, p)),
        Rule::Exact(t, i) => t == tool && i == input,
        Rule::Searches => tool == "WebSearch",
        Rule::Host(h) => tool == "WebFetch" && fetch_host(input).as_ref() == Some(h),
    }
}

/// The same memory for the agents whose cards come over ACP (antigravity.rs):
/// a call goes by Claude's tool names (`acp_agents::remembered_as`), so "Allow
/// for this session" covers the same things on every CLI.
pub fn remember(session: &str, servers: &[String], tool: &str, input: &Value) {
    let rule = session_rule(tool, input, servers);
    let mut allowed = ALLOWED.lock().unwrap();
    let rules = allowed.entry(session.to_string()).or_default();
    if !rules.contains(&rule) {
        rules.push(rule);
    }
}

/// Whether the person allowed a call like this one for the session.
pub fn remembers(session: &str, workdir: &Path, servers: &[String], tool: &str, input: &Value) -> bool {
    ALLOWED.lock().unwrap().get(session).is_some_and(|rules| rules.iter().any(|r| rule_allows(r, workdir, servers, tool, input)))
}

/// An edit a mode that accepts edits lets through (Grok Build's Edits).
pub fn plain_edit(workdir: &Path, tool: &str, input: &Value) -> bool {
    rule_allows(&Rule::Edits, workdir, &[], tool, input)
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max).collect();
    out.push('…');
    out
}

/// "-old" / "+new" lines as a unified diff the chat's DiffView draws
fn diff_of(path: &str, old: &str, new: &str) -> String {
    let (o, n): (Vec<&str>, Vec<&str>) = (old.lines().collect(), new.lines().collect());
    let mut out = format!("diff --git a/{path} b/{path}\n--- a/{path}\n+++ b/{path}\n@@ -1,{} +1,{} @@\n", o.len(), n.len());
    for l in o {
        out.push_str(&format!("-{l}\n"));
    }
    for l in n {
        out.push_str(&format!("+{l}\n"));
    }
    out
}

/// What the person is asked: a command, files to change (with a diff), or
/// any other tool call.
fn card(id: &str, tool: &str, input: &Value, workdir: &Path) -> StreamEvent {
    let s = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
    // a command runs in the folder; the file and tool cards have no folder to name
    let folder = Some(workdir.display().to_string());
    match tool {
        "Bash" => StreamEvent::Approval {
            id: id.into(),
            kind: "command".into(),
            title: clip(s("command"), MAX_SHOWN),
            // the line under the command is "what will run": Claude runs the
            // command as it is, so there is nothing more to show there
            body: None,
            cwd: folder,
            // the model's own one-line description of what the command does:
            // what it says, not what runs
            reason: Some(s("description")).filter(|d| !d.is_empty()).map(String::from),
        },
        "Edit" => StreamEvent::Approval {
            id: id.into(),
            kind: "file".into(),
            title: s("file_path").into(),
            body: Some(diff_of(s("file_path"), s("old_string"), s("new_string"))),
            cwd: None,
            reason: None,
        },
        "MultiEdit" => {
            let path = s("file_path");
            let mut body = String::new();
            for e in input.get("edits").and_then(Value::as_array).into_iter().flatten() {
                let g = |k: &str| e.get(k).and_then(Value::as_str).unwrap_or("");
                body.push_str(&diff_of(path, g("old_string"), g("new_string")));
            }
            StreamEvent::Approval { id: id.into(), kind: "file".into(), title: path.into(), body: Some(body), cwd: None, reason: None }
        }
        "Write" => {
            let content: Vec<&str> = s("content").lines().collect();
            let shown: String = content.iter().take(200).map(|l| format!("+{l}\n")).collect();
            let more = if content.len() > 200 { format!("+… {} more lines\n", content.len() - 200) } else { String::new() };
            StreamEvent::Approval {
                id: id.into(),
                kind: "file".into(),
                title: s("file_path").into(),
                body: Some(format!("diff --git a/{p} b/{p}\n--- /dev/null\n+++ b/{p}\n@@ -0,0 +1,{n} @@\n{shown}{more}", p = s("file_path"), n = content.len())),
                cwd: None,
                reason: None,
            }
        }
        "NotebookEdit" => StreamEvent::Approval {
            id: id.into(),
            kind: "file".into(),
            title: s("notebook_path").into(),
            body: Some(diff_of(s("notebook_path"), "", s("new_source"))),
            cwd: None,
            reason: None,
        },
        other => {
            // WebFetch / WebSearch / MCP tools / …: the tool and what it was given
            let what = ["url", "query", "pattern", "prompt"].iter().map(|k| s(k)).find(|v| !v.is_empty()).unwrap_or("");
            let title = if what.is_empty() { other.to_string() } else { format!("{other} {}", clip(what, 200)) };
            StreamEvent::Approval {
                id: id.into(),
                kind: "tool".into(),
                title,
                // whole: a longer input never gets a card (`too_long_to_show`)
                body: Some(serde_json::to_string_pretty(input).unwrap_or_default()),
                cwd: None,
                reason: None,
            }
        }
    }
}

/// A tool whose card is its input as JSON (MCP tools, WebFetch, …) with an
/// input longer than a card shows: an Allow sends the whole input, so the part
/// past a cut is what the person couldn't judge. Bash has its own rule, the
/// file tools show a diff, and a question's input is no action.
fn too_long_to_show(tool: &str, input: &Value) -> bool {
    // ExitPlanMode only leaves plan mode: its long input is the plan to read,
    // and nothing past a cut of it runs
    !matches!(tool, "Bash" | "Edit" | "MultiEdit" | "Write" | "NotebookEdit" | "ExitPlanMode" | QUESTION_TOOL)
        && serde_json::to_string_pretty(input).unwrap_or_default().chars().count() > MAX_SHOWN
}

fn allow_json(input: &Value) -> Value {
    json!({"behavior": "allow", "updatedInput": input})
}

fn deny_json(message: &str) -> Value {
    json!({"behavior": "deny", "message": message})
}

/// Out of the turn's lock on purpose: the step lives in the running map, and
/// `resync_turns` takes that lock first and the turn's second.
fn emit(app: &Option<AppHandle>, session: &str, ev: StreamEvent) {
    if let Some(app) = app {
        crate::emit_event(app, session, ev);
    }
}

fn set_step(app: &Option<AppHandle>, session: &str, step: Option<String>) {
    use tauri::Manager;
    if let Some(app) = app {
        if let Some(e) = app.state::<crate::AppState>().running.lock().unwrap().get_mut(session) {
            e.step = step;
        }
    }
}

/// One permission request from the CLI: remembered, or a card and a wait.
fn request(turn: &Arc<Mutex<Turn>>, rpc_id: &Value, args: &Value, gone: &dyn Fn() -> bool) -> Value {
    let tool = args.get("tool_name").and_then(Value::as_str).unwrap_or("tool").to_string();
    let input = args.get("input").cloned().unwrap_or(Value::Null);
    let (session, workdir, servers) = {
        let t = turn.lock().unwrap();
        (t.session.clone(), t.workdir.clone(), t.servers.clone())
    };
    if ALLOWED.lock().unwrap().get(&session).is_some_and(|rules| rules.iter().any(|r| rule_allows(r, &workdir, &servers, &tool, &input))) {
        return allow_json(&input);
    }
    // a card shows at most MAX_SHOWN characters of a command; one longer than
    // that could hide its harmful part after the cut, so it is refused
    if tool == "Bash" && input.get("command").and_then(Value::as_str).is_some_and(|c| c.chars().count() > MAX_SHOWN) {
        return deny_json("The command is too long to show for approval in full. Split it into smaller commands.");
    }
    if too_long_to_show(&tool, &input) {
        return deny_json("This tool's input is too long to show for approval in full. Send less in one call.");
    }
    let asked = if tool == QUESTION_TOOL { questions_of(&input) } else { Vec::new() };
    let (tx, rx) = sync_channel(1);
    let (app, id, c) = {
        let mut t = turn.lock().unwrap();
        t.seq += 1;
        let id = format!("cl{}", t.seq);
        let c = if asked.is_empty() { card(&id, &tool, &input, &workdir) } else { question_card(&id, &asked) };
        t.pending.insert(id.clone(), Pending { tx, rpc_id: rpc_id.clone(), card: c.clone() });
        (t.app.clone(), id, c)
    };
    set_step(&app, &session, Some(if asked.is_empty() { format!("Waiting for approval: {tool}") } else { "Waiting for your answer".into() }));
    emit(&app, &session, c);
    // the card's buttons (`answer`), the end of the turn (`unregister` drops
    // the sender), the CLI giving up (`notifications/cancelled`, a closed
    // connection) end the wait; the card goes either way, so a card the CLI no
    // longer waits for can't take a click
    let verdict = wait_verdict(&rx, gone);
    {
        turn.lock().unwrap().pending.remove(&id);
    }
    set_step(&app, &session, None);
    emit(&app, &session, StreamEvent::ApprovalDone { id });
    match verdict {
        Verdict::Allow => allow_json(&input),
        Verdict::AllowSession => {
            let rule = session_rule(&tool, &input, &servers);
            let mut allowed = ALLOWED.lock().unwrap();
            let rules = allowed.entry(session).or_default();
            if !rules.contains(&rule) {
                rules.push(rule);
            }
            allow_json(&input)
        }
        Verdict::Answer(given) => {
            let answers = clean_answers(&asked, &given);
            if asked.is_empty() || answers.is_empty() {
                return deny_json("The user didn't answer.");
            }
            let mut updated = input.clone();
            if let Some(o) = updated.as_object_mut() {
                o.insert("answers".into(), Value::Object(answers));
            }
            allow_json(&updated)
        }
        Verdict::Deny if !asked.is_empty() => deny_json("The user chose not to answer. Continue without it, or ask in your reply."),
        Verdict::Deny => deny_json("The user declined this action."),
    }
}

/// A waiting request's verdict: the person's, or a refusal once nobody can
/// use it any more (the sender dropped, the connection `gone`).
fn wait_verdict(rx: &Receiver<Verdict>, gone: &dyn Fn() -> bool) -> Verdict {
    loop {
        match rx.recv_timeout(POLL) {
            Ok(v) => return v,
            Err(RecvTimeoutError::Disconnected) => return Verdict::Deny,
            Err(RecvTimeoutError::Timeout) if gone() => return Verdict::Deny,
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
}

/// The CLI stopped waiting for the call `request_id` (MCP's
/// `notifications/cancelled`): its card is refused and goes.
fn cancel(turn: &Arc<Mutex<Turn>>, request_id: &Value) {
    let t = turn.lock().unwrap();
    for p in t.pending.values().filter(|p| &p.rpc_id == request_id) {
        let _ = p.tx.try_send(Verdict::Deny);
    }
}

/// One JSON-RPC message from the CLI -> its answer (None for a notification);
/// `rpc_in` without a connection to watch.
#[cfg(test)]
fn rpc(turn: &Arc<Mutex<Turn>>, msg: &Value) -> Option<Value> {
    rpc_in(turn, msg, &|| false)
}

/// One JSON-RPC message from the CLI -> its answer (None for a notification).
/// `gone` says the CLI closed the connection the answer would go to.
fn rpc_in(turn: &Arc<Mutex<Turn>>, msg: &Value, gone: &dyn Fn() -> bool) -> Option<Value> {
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let params = msg.get("params").unwrap_or(&Value::Null);
    let Some(id) = msg.get("id").cloned() else {
        if method == "notifications/cancelled" {
            if let Some(rid) = params.get("requestId") {
                cancel(turn, rid);
            }
        }
        return None;
    };
    let ok = |result: Value| json!({"jsonrpc": "2.0", "id": id, "result": result});
    Some(match method {
        "initialize" => ok(json!({
            "protocolVersion": params.get("protocolVersion").and_then(Value::as_str).unwrap_or(PROTOCOL),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": SERVER, "version": env!("CARGO_PKG_VERSION")},
        })),
        "ping" => ok(json!({})),
        "tools/list" => ok(json!({"tools": [{
            "name": TOOL,
            "description": "Asks the person whether Claude may run a tool call.",
            "inputSchema": {
                "type": "object",
                "properties": {"tool_name": {"type": "string"}, "input": {"type": "object"}},
                "required": ["tool_name", "input"],
            },
        }]})),
        "tools/call" if params.get("name").and_then(Value::as_str) == Some(TOOL) => {
            let verdict = request(turn, &id, params.get("arguments").unwrap_or(&Value::Null), gone);
            ok(json!({"content": [{"type": "text", "text": verdict.to_string()}], "isError": false}))
        }
        _ => json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": format!("method not found: {method}")}}),
    })
}

struct Request {
    method: String,
    path: String,
    /// `Authorization: Bearer <token>` (the agent tools' Codex form)
    bearer: Option<String>,
    body: Vec<u8>,
}

/// how long one request may take to arrive, all of it
const REQUEST_TIME: Duration = Duration::from_secs(20);
/// connections served at once; past it a new one is closed at once (a stuck
/// or hostile local client opened a thread per connection)
const MAX_CONNS: usize = 64;

/// A listener's places: how many connections it serves (`MAX_CONNS`), and
/// the ones that haven't shown a known token yet, oldest first (a clone of
/// each, to close it by). When every place is taken, the oldest of those is
/// closed for the new one: a local peer that opens connections and sends
/// nothing, or a byte at a time, can't keep the person's CLIs out. A
/// connection with a known token leaves the list and keeps its place. The
/// app-wide listener has `PLACES`; a test runs its own listener with its own.
struct Places {
    count: std::sync::atomic::AtomicUsize,
    unproven: Mutex<std::collections::VecDeque<(u64, TcpStream)>>,
}

impl Places {
    const fn new() -> Places {
        Places { count: std::sync::atomic::AtomicUsize::new(0), unproven: Mutex::new(std::collections::VecDeque::new()) }
    }
}

static PLACES: Places = Places::new();
static NEXT_CONN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// A place among the connections served (`MAX_CONNS`), given back on drop.
struct Slot(&'static std::sync::atomic::AtomicUsize);
impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

fn admit_in(count: &'static std::sync::atomic::AtomicUsize) -> Option<Slot> {
    if count.fetch_add(1, std::sync::atomic::Ordering::SeqCst) >= MAX_CONNS {
        count.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
        return None;
    }
    Some(Slot(count))
}

/// A connection on its listener's unproven list while it lives, taken off
/// when dropped.
struct Unproven {
    id: u64,
    places: &'static Places,
}

impl Unproven {
    fn enter(places: &'static Places, stream: &TcpStream) -> Option<Unproven> {
        let clone = stream.try_clone().ok()?;
        let id = NEXT_CONN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        places.unproven.lock().unwrap().push_back((id, clone));
        Some(Unproven { id, places })
    }

    /// Its token is known: it leaves the list. False = it was closed for a
    /// newer connection meanwhile.
    fn prove(&self) -> bool {
        let mut list = self.places.unproven.lock().unwrap();
        let at = list.iter().position(|(id, _)| *id == self.id);
        at.and_then(|i| list.remove(i)).is_some()
    }
}

impl Drop for Unproven {
    fn drop(&mut self) {
        self.prove();
    }
}

/// A place for a new connection: past the cap, the oldest connection that
/// hasn't shown a token is closed, and its thread (woken by the shutdown)
/// gives its place back. None = every place is a proven request's.
fn admit_or_close_oldest(places: &'static Places) -> Option<Slot> {
    if let Some(slot) = admit_in(&places.count) {
        return Some(slot);
    }
    let oldest = places.unproven.lock().unwrap().pop_front();
    let (_, stream) = oldest?;
    let _ = stream.shutdown(std::net::Shutdown::Both);
    for _ in 0..50 {
        std::thread::sleep(Duration::from_millis(2));
        if let Some(slot) = admit_in(&places.count) {
            return Some(slot);
        }
    }
    None
}

/// Every connection to `listener`, each on a thread of its own while it
/// holds one of `places`.
fn serve(listener: TcpListener, places: &'static Places) {
    for stream in listener.incoming().flatten() {
        // past the cap the oldest connection with no token shown yet is
        // closed for it; with every place a proven request's, this one just
        // closes (dropped here)
        let Some(slot) = admit_or_close_oldest(places) else { continue };
        let Some(unproven) = Unproven::enter(places, &stream) else { continue };
        let _ = std::thread::Builder::new().name("renviel-approve-conn".into()).spawn(move || {
            let _slot = slot;
            handle(stream, unproven)
        });
    }
}

/// Reads that all end by `until`: each waits only for the time left, so a
/// peer sending a byte now and then gets no more time than one sending none.
struct Within {
    stream: TcpStream,
    until: std::time::Instant,
}

impl Read for Within {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let left = self.until.saturating_duration_since(std::time::Instant::now());
        if left.is_zero() {
            return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "timed out"));
        }
        #[cfg(windows)]
        wait_for_bytes(&self.stream, self.until)?;
        self.stream.set_read_timeout(Some(left))?;
        self.stream.read(buf)
    }
}

/// Returns once `stream` has something to read, was closed or `until` is
/// past. On Windows a `shutdown` doesn't wake a read that already waits
/// (measured: still waiting 5 s later), so a connection closed for a newer one
/// kept its place for the whole `REQUEST_TIME`: the wait is short polls, and
/// each looks whether this side was shut down (a zero-byte send fails then).
#[cfg(windows)]
fn wait_for_bytes(stream: &TcpStream, until: std::time::Instant) -> std::io::Result<()> {
    use std::os::windows::io::AsRawSocket;
    use windows_sys::Win32::Networking::WinSock::{send, WSAPoll, POLLRDNORM, WSAPOLLFD};
    let socket = stream.as_raw_socket() as usize;
    loop {
        let mut fd = WSAPOLLFD { fd: socket, events: POLLRDNORM, revents: 0 };
        // SAFETY: one entry that outlives the call, on a socket `stream` keeps open
        match unsafe { WSAPoll(&mut fd, 1, 50) } {
            0 if std::time::Instant::now() >= until => return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "timed out")),
            // SAFETY: nothing is read from the empty buffer
            0 if unsafe { send(socket, [].as_ptr(), 0, 0) } < 0 => return Err(std::io::Error::last_os_error()),
            0 => {}
            n if n < 0 => return Err(std::io::Error::last_os_error()),
            _ => return Ok(()),
        }
    }
}

/// A request read by `until` at the latest (one deadline for all its reads,
/// not 20 s per read, nor per line: `Within`). `accept(path, bearer)` decides
/// before the body is read: Ok(None) = turned away (an unknown token:
/// nothing allocated for it).
fn read_request_within(
    stream: &TcpStream,
    until: std::time::Instant,
    mut accept: impl FnMut(&str, Option<&str>) -> bool,
) -> Result<Option<Request>, String> {
    let mut r = BufReader::new(Within { stream: stream.try_clone().map_err(|e| e.to_string())?, until });
    let mut line = String::new();
    (&mut r).take(MAX_LINE).read_line(&mut line).map_err(|e| e.to_string())?;
    let mut parts = line.split_whitespace();
    let (method, path) = (parts.next().unwrap_or("").to_string(), parts.next().unwrap_or("").to_string());
    let mut len = 0usize;
    let mut bearer = None;
    let mut headers = 0usize;
    loop {
        headers += 1;
        if headers > MAX_HEADERS {
            return Err("too many headers".into());
        }
        let mut h = String::new();
        if (&mut r).take(MAX_LINE).read_line(&mut h).map_err(|e| e.to_string())? == 0 || h.trim().is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                len = v.trim().parse().map_err(|_| "bad content-length".to_string())?;
            } else if k.trim().eq_ignore_ascii_case("authorization") {
                bearer = v.trim().strip_prefix("Bearer ").map(|t| t.trim().to_string());
            }
        }
    }
    if !accept(&path, bearer.as_deref()) {
        return Ok(None);
    }
    if len > MAX_BODY {
        return Err("request too large".into());
    }
    let mut body = vec![0u8; len];
    r.read_exact(&mut body).map_err(|e| e.to_string())?;
    if std::time::Instant::now() > until {
        return Err("timed out".into());
    }
    Ok(Some(Request { method, path, bearer, body }))
}

/// The token a request carries is one in use: a running turn's approval
/// endpoint (`/mcp/<token>`) or the agent tools' (`/tools[/<token>]`, else the
/// Bearer header).
fn known_token(path: &str, bearer: Option<&str>) -> bool {
    if let Some(rest) = path.strip_prefix("/tools") {
        let token = rest.strip_prefix('/').filter(|t| !t.is_empty()).or(bearer);
        return token.is_some_and(crate::renviel_tools::known_token);
    }
    path.strip_prefix("/mcp/").is_some_and(|t| TURNS.lock().unwrap().contains_key(t))
}

fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    stream.set_write_timeout(Some(Duration::from_secs(20))).ok();
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes()).and_then(|_| stream.write_all(body.as_bytes())).and_then(|_| stream.flush());
}

fn handle(mut stream: TcpStream, unproven: Unproven) {
    if !stream.peer_addr().map(|a| a.ip().is_loopback()).unwrap_or(false) {
        return;
    }
    // a known token takes the connection off the closable list before its
    // body is read
    let accept = |path: &str, bearer: Option<&str>| known_token(path, bearer) && unproven.prove();
    let req = match read_request_within(&stream, std::time::Instant::now() + REQUEST_TIME, accept) {
        Ok(Some(req)) => req,
        Ok(None) => {
            respond(&mut stream, "404 Not Found", "{}");
            return;
        }
        Err(_) => {
            respond(&mut stream, "400 Bad Request", "{}");
            return;
        }
    };
    // Renviel's own tools for the agent (renviel_tools.rs): the token is the
    // path's last part (Claude's config file) or the Bearer header (Codex's
    // `bearer_token_env_var`, so it never shows on a command line)
    if let Some(rest) = req.path.strip_prefix("/tools") {
        let token = rest.strip_prefix('/').filter(|t| !t.is_empty()).map(str::to_string).or(req.bearer.clone());
        let (status, body) = crate::renviel_tools::handle(token.as_deref(), &req.method, &req.body);
        respond(&mut stream, status, &body);
        return;
    }
    let turn = req.path.strip_prefix("/mcp/").and_then(|t| TURNS.lock().unwrap().get(t).cloned());
    let Some(turn) = turn else {
        respond(&mut stream, "404 Not Found", "{}");
        return;
    };
    if req.method != "POST" {
        // no server-initiated stream, no session to end
        respond(&mut stream, "405 Method Not Allowed", "{}");
        return;
    }
    let Ok(msg) = serde_json::from_slice::<Value>(&req.body) else {
        respond(&mut stream, "400 Bad Request", "{}");
        return;
    };
    // a card the CLI stopped waiting for (it aborted the call: its own time
    // limit, a crash) goes rather than wait for a click that reaches nothing
    let gone = || peer_closed(&stream);
    let answers: Vec<Value> = match &msg {
        Value::Array(batch) => batch.iter().filter_map(|m| rpc_in(&turn, m, &gone)).collect(),
        m => rpc_in(&turn, m, &gone).into_iter().collect(),
    };
    match (answers.len(), msg.is_array()) {
        (0, _) => respond(&mut stream, "202 Accepted", ""),
        (_, true) => respond(&mut stream, "200 OK", &Value::Array(answers).to_string()),
        (_, false) => respond(&mut stream, "200 OK", &answers[0].to_string()),
    }
}

/// Whether the client closed its side of `stream` (a peek at EOF or a reset),
/// without reading anything off it.
fn peer_closed(stream: &TcpStream) -> bool {
    use std::io::ErrorKind;
    if stream.set_nonblocking(true).is_err() {
        return false;
    }
    let closed = match stream.peek(&mut [0u8; 1]) {
        Ok(n) => n == 0,
        Err(e) => !matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted),
    };
    let _ = stream.set_nonblocking(false);
    closed
}

/// The app-wide listener, started on first use (also the agent tools' port).
pub(crate) fn ensure_server() -> Result<u16, String> {
    if let Some(p) = PORT.get() {
        return Ok(*p);
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    if PORT.set(port).is_err() {
        // another turn won the race: use its listener
        return Ok(*PORT.get().unwrap());
    }
    std::thread::Builder::new()
        .name("renviel-approve".into())
        .spawn(move || serve(listener, &PLACES))
        .map_err(|e| e.to_string())?;
    Ok(port)
}

/// Register a running turn; its MCP endpoint's URL.
fn register(app: Option<AppHandle>, session: &str, workdir: &Path, servers: Vec<String>) -> Result<String, String> {
    let port = ensure_server()?;
    let token = uuid::Uuid::new_v4().simple().to_string();
    let turn = Arc::new(Mutex::new(Turn {
        app,
        session: session.to_string(),
        workdir: workdir.to_path_buf(),
        servers,
        pending: HashMap::new(),
        seq: 0,
    }));
    unregister(session);
    TURNS.lock().unwrap().insert(token.clone(), turn);
    SESSIONS.lock().unwrap().insert(session.to_string(), token.clone());
    Ok(format!("http://127.0.0.1:{port}/mcp/{token}"))
}

fn config_path(session: &str) -> PathBuf {
    let safe: String = session.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(40).collect();
    crate::store::app_dir().join("tmp").join(format!("approve-{safe}.json"))
}

/// Make `cmd` (a `claude -p` turn of `session`) ask the person: an MCP config
/// with the approval endpoint, and the flag that routes the CLI's permission
/// prompts to it. `servers` = the account's configured MCP servers, by the
/// name Claude Code gives their tools (what "Allow for this session" on one of
/// their calls is matched against).
pub fn attach(app: &AppHandle, session: &str, cmd: &mut tokio::process::Command, servers: Vec<String>) -> Result<(), String> {
    attach_inner(Some(app.clone()), session, cmd, servers)
}

pub(crate) fn attach_inner(
    app: Option<AppHandle>,
    session: &str,
    cmd: &mut tokio::process::Command,
    servers: Vec<String>,
) -> Result<(), String> {
    let workdir = cmd.as_std().get_current_dir().map(Path::to_path_buf).unwrap_or_default();
    let url = register(app, session, &workdir, servers)?;
    let path = config_path(session);
    let cfg = json!({"mcpServers": {SERVER: {"type": "http", "url": url, "timeout": APPROVAL_TIMEOUT_MS}}});
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Err(e) = crate::store::write_private(&path, cfg.to_string().as_bytes()) {
        unregister(session); // no config, no endpoint
        return Err(e.to_string());
    }
    cmd.arg("--mcp-config").arg(&path).arg("--permission-prompt-tool").arg(prompt_tool());
    Ok(())
}

/// The turn is over: waiting requests are denied, the token stops working.
pub fn unregister(session: &str) {
    let token = SESSIONS.lock().unwrap().remove(session);
    if let Some(token) = token {
        if let Some(turn) = TURNS.lock().unwrap().remove(&token) {
            // dropping the senders wakes every waiting request (-> deny)
            turn.lock().unwrap().pending.clear();
        }
    }
    let _ = std::fs::remove_file(config_path(session));
}

/// The session's own memory of "allow for this session" ends with the session.
pub fn forget_session(session: &str) {
    ALLOWED.lock().unwrap().remove(session);
}

/// whether a running Claude turn of `session` serves approvals
pub fn has(session: &str) -> bool {
    SESSIONS.lock().unwrap().contains_key(session)
}

/// The person's answer to a card: "accept", "acceptForSession" or "decline".
pub fn answer(session: &str, approval: &str, decision: &str) -> Result<(), String> {
    let token = SESSIONS.lock().unwrap().get(session).cloned().ok_or("this turn has already ended")?;
    let turn = TURNS.lock().unwrap().get(&token).cloned().ok_or("this turn has already ended")?;
    let verdict = match decision {
        "accept" => Verdict::Allow,
        "acceptForSession" => Verdict::AllowSession,
        _ => Verdict::Deny,
    };
    let tx = turn.lock().unwrap().pending.get(approval).map(|p| p.tx.clone()).ok_or("this request was already answered")?;
    tx.send(verdict).map_err(|_| "this request was already answered".to_string())
}

/// The person's answers to a question card (question text → answer; a
/// multiple choice is its labels joined with ", ").
pub fn answer_question(session: &str, card: &str, answers: serde_json::Map<String, Value>) -> Result<(), String> {
    let token = SESSIONS.lock().unwrap().get(session).cloned().ok_or("this turn has already ended")?;
    let turn = TURNS.lock().unwrap().get(&token).cloned().ok_or("this turn has already ended")?;
    let tx = {
        let t = turn.lock().unwrap();
        let p = t.pending.get(card).ok_or("this question was already answered")?;
        if !matches!(&p.card, StreamEvent::Approval { kind, .. } if kind == "question") {
            return Err("this card is not a question".into());
        }
        p.tx.clone()
    };
    tx.send(Verdict::Answer(answers)).map_err(|_| "this question was already answered".to_string())
}

/// The cards of the session's running turn that still wait, oldest first
/// (what a window that restarted mid-turn lost; main.rs `resync_turns`).
pub fn pending_cards(session: &str) -> Vec<StreamEvent> {
    let Some(token) = SESSIONS.lock().unwrap().get(session).cloned() else { return Vec::new() };
    let Some(turn) = TURNS.lock().unwrap().get(&token).cloned() else { return Vec::new() };
    let t = turn.lock().unwrap();
    let mut cards: Vec<(u64, StreamEvent)> =
        t.pending.iter().map(|(k, p)| (k.trim_start_matches("cl").parse().unwrap_or(0), p.card.clone())).collect();
    cards.sort_by_key(|c| c.0);
    cards.into_iter().map(|c| c.1).collect()
}

#[cfg(test)]
mod tests {
    /// A request whose token is unknown is answered before its body is
    /// read (no 1 MB allocation, no wait for a body that never comes)
    #[test]
    fn an_unknown_token_is_turned_away_before_the_body() {
        let port = super::ensure_server().unwrap();
        let mut c = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        c.write_all(b"POST /mcp/nope HTTP/1.1\r\nContent-Length: 1000000\r\n\r\n").unwrap();
        c.set_read_timeout(Some(std::time::Duration::from_secs(3))).unwrap();
        let t = std::time::Instant::now();
        let mut got = String::new();
        let _ = std::io::Read::read_to_string(&mut c, &mut got);
        assert!(got.starts_with("HTTP/1.1 404"), "{got:?}");
        assert!(t.elapsed() < std::time::Duration::from_secs(2), "{:?}", t.elapsed());
    }

    /// One deadline for the whole request, not one per read
    #[test]
    fn a_slow_request_meets_one_deadline() {
        let l = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        let slow = std::thread::spawn(move || {
            let mut c = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
            c.write_all(b"POST /mcp/x HTTP/1.1\r\n").unwrap();
            for _ in 0..10 {
                std::thread::sleep(std::time::Duration::from_millis(300));
                if c.write_all(b"X-Drip: 1\r\n").is_err() {
                    break;
                }
            }
        });
        let (server, _) = l.accept().unwrap();
        let t = std::time::Instant::now();
        let r = super::read_request_within(&server, std::time::Instant::now() + std::time::Duration::from_millis(800), |_, _| true);
        assert!(r.is_err(), "a request still dripping in after its deadline is dropped");
        assert!(t.elapsed() < std::time::Duration::from_millis(1500), "{:?}", t.elapsed());
        drop(server);
        slow.join().unwrap();
    }

    /// the deadline holds inside a line too: a request line sent a byte at a
    /// time (each read well under the deadline) doesn't keep its place past it
    #[test]
    fn a_line_dripped_byte_by_byte_meets_the_deadline() {
        let l = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        let slow = std::thread::spawn(move || {
            let mut c = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
            for b in b"POST /mcp/xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx HTTP/1.1\r\n" {
                if c.write_all(&[*b]).is_err() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        });
        let (server, _) = l.accept().unwrap();
        let t = std::time::Instant::now();
        let r = super::read_request_within(&server, std::time::Instant::now() + std::time::Duration::from_millis(800), |_, _| true);
        assert!(r.is_err(), "a request line still dripping in after its deadline is dropped");
        assert!(t.elapsed() < std::time::Duration::from_millis(1500), "{:?}", t.elapsed());
        drop(server);
        slow.join().unwrap();
    }

    /// connections that never show a token don't keep the person's CLIs out:
    /// with every place held by silent ones, a new connection still gets an
    /// answer (the oldest silent one is closed for it)
    #[test]
    fn silent_connections_cannot_hold_every_place() {
        // a listener of its own, with places of its own: filling the
        // app-wide one would close other tests' connections meanwhile
        static OWN: super::Places = super::Places::new();
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || super::serve(listener, &OWN));
        let idle: Vec<_> = (0..super::MAX_CONNS).filter_map(|_| std::net::TcpStream::connect(("127.0.0.1", port)).ok()).collect();
        // the listener has taken them all in
        std::thread::sleep(std::time::Duration::from_millis(300));
        let mut c = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        c.write_all(b"POST /mcp/nope HTTP/1.1\r\nContent-Length: 2\r\n\r\n{}").unwrap();
        c.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
        let mut got = String::new();
        let _ = std::io::Read::read_to_string(&mut c, &mut got);
        assert!(got.starts_with("HTTP/1.1 404"), "{got:?}");
        drop(idle);
    }

    /// Connections past the cap are closed at once
    #[test]
    fn connections_past_the_cap_are_refused() {
        static COUNT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let held: Vec<_> = (0..super::MAX_CONNS).map(|_| super::admit_in(&COUNT)).collect();
        assert!(held.iter().all(Option::is_some));
        assert!(super::admit_in(&COUNT).is_none());
        drop(held);
        assert!(super::admit_in(&COUNT).is_some());
        // the listener goes through it
        let src = include_str!("claude_approvals.rs");
        assert!(src.contains("let Some(slot) = admit_or_close_oldest(places) else { continue };"));
        assert!(src.contains("    if let Some(slot) = admit_in(&places.count) {\n        return Some(slot);"));
        // the app-wide listener is the same loop
        assert!(src.contains(".spawn(move || serve(listener, &PLACES))"));
    }

    use super::*;

    fn turn(session: &str, workdir: &str) -> Arc<Mutex<Turn>> {
        Arc::new(Mutex::new(Turn { app: None, session: session.into(), workdir: PathBuf::from(workdir), servers: Vec::new(), pending: HashMap::new(), seq: 0 }))
    }

    /// register a turn the way `attach` does, without an app
    fn start(session: &str, workdir: &str) -> (String, Arc<Mutex<Turn>>) {
        let url = register(None, session, Path::new(workdir), Vec::new()).unwrap();
        let token = url.rsplit('/').next().unwrap().to_string();
        let turn = TURNS.lock().unwrap().get(&token).cloned().unwrap();
        (url, turn)
    }

    fn call(tool: &str, input: Value) -> Value {
        json!({"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": TOOL, "arguments": {"tool_name": tool, "input": input}}})
    }

    fn text_of(answer: &Value) -> Value {
        serde_json::from_str(answer["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
    }

    /// run `f` while another thread answers the first card
    fn with_answer(session: &str, decision: &'static str, f: impl FnOnce() -> Value) -> Value {
        let s = session.to_string();
        let answerer = std::thread::spawn(move || {
            for _ in 0..200 {
                if let Some(StreamEvent::Approval { id, .. }) = pending_cards(&s).first().cloned() {
                    return answer(&s, &id, decision);
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err("no card showed up".into())
        });
        let out = f();
        answerer.join().unwrap().unwrap();
        out
    }

    #[test]
    fn a_turns_command_gets_the_endpoint_config_and_the_prompt_tool() {
        let mut cmd = tokio::process::Command::new("claude");
        cmd.current_dir("/work/app").arg("-p").arg("hi");
        attach_inner(None, "s-attach", &mut cmd, Vec::new()).unwrap();
        let args: Vec<String> = cmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(&args[..2], ["-p", "hi"], "what was there stays first");
        let at = |flag: &str| args.iter().position(|a| a == flag).unwrap_or_else(|| panic!("{flag} in {args:?}"));
        assert_eq!(args[at("--permission-prompt-tool") + 1], "mcp__renviel-approve__approve");
        let cfg_path = PathBuf::from(&args[at("--mcp-config") + 1]);
        // never on argv: the URL (with the token) is in a private file
        assert!(args.iter().all(|a| !a.contains("127.0.0.1")), "{args:?}");
        let cfg: Value = serde_json::from_str(&std::fs::read_to_string(&cfg_path).unwrap()).unwrap();
        let url = cfg["mcpServers"][SERVER]["url"].as_str().unwrap().to_string();
        assert_eq!(cfg["mcpServers"][SERVER]["type"], "http");
        // the CLI waits for the person, not its 5-minute limits
        assert_eq!(cfg["mcpServers"][SERVER]["timeout"], APPROVAL_TIMEOUT_MS);
        assert!(cmd.as_std().get_envs().all(|(k, _)| k != "MCP_TOOL_TIMEOUT"), "no process-wide limit is touched");
        assert!(url.starts_with("http://127.0.0.1:") && url.contains("/mcp/"), "{url}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&cfg_path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert!(has("s-attach"));
        // the turn's end takes the endpoint and the file away
        unregister("s-attach");
        assert!(!cfg_path.exists() && !has("s-attach"));
        let token = url.rsplit('/').next().unwrap();
        assert!(TURNS.lock().unwrap().get(token).is_none());
    }

    #[test]
    fn the_tool_is_announced_and_unknown_methods_are_refused() {
        let t = turn("s-init", "/work");
        let init = rpc(&t, &json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}})).unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(init["result"]["serverInfo"]["name"], SERVER);
        let list = rpc(&t, &json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})).unwrap();
        assert_eq!(list["result"]["tools"][0]["name"], TOOL);
        assert!(rpc(&t, &json!({"jsonrpc": "2.0", "method": "notifications/initialized"})).is_none(), "a notification has no answer");
        let bad = rpc(&t, &json!({"jsonrpc": "2.0", "id": 3, "method": "resources/list"})).unwrap();
        assert_eq!(bad["error"]["code"], -32601);
        assert_eq!(prompt_tool(), "mcp__renviel-approve__approve");
    }

    #[test]
    fn a_request_waits_for_the_card_and_allows_with_the_input() {
        let (_, t) = start("s-allow", "/work");
        let input = json!({"command": "cargo test", "description": "Run the tests"});
        let ans = with_answer("s-allow", "accept", || rpc(&t, &call("Bash", input.clone())).unwrap());
        assert_eq!(text_of(&ans), json!({"behavior": "allow", "updatedInput": input}));
        unregister("s-allow");
    }

    /// the input Claude Code 2.1.289 sent for an AskUserQuestion call
    fn ask_input() -> Value {
        json!({"questions": [
            {"question": "Which database?", "header": "DB", "multiSelect": false,
             "options": [{"label": "Postgres", "description": "relational"}, {"label": "SQLite", "description": "a file"}]},
            {"question": "Which checks?", "header": "CI", "multiSelect": true,
             "options": [{"label": "lint", "description": ""}, {"label": "test", "description": ""}]}
        ]})
    }

    #[test]
    fn a_question_is_a_card_with_options_and_its_answers_go_back_in_the_input() {
        let (_, t) = start("s-ask", "/work");
        let s = "s-ask".to_string();
        let answerer = std::thread::spawn(move || {
            for _ in 0..200 {
                if let Some(StreamEvent::Approval { id, kind, body, title, .. }) = pending_cards(&s).first().cloned() {
                    assert_eq!((kind.as_str(), title.as_str()), ("question", "Which database?"));
                    let questions: Vec<crate::model::AgentQuestion> = serde_json::from_str(&body.unwrap()).unwrap();
                    assert_eq!(questions.len(), 2);
                    assert_eq!(questions[0].header, "DB");
                    assert!(questions[1].multi_select && questions[0].options[1].label == "SQLite");
                    // an approval answer isn't how a question is answered
                    assert!(answer_question(&s, "cl999", serde_json::Map::new()).is_err());
                    let mut a = serde_json::Map::new();
                    a.insert("Which database?".into(), json!("SQLite"));
                    a.insert("Which checks?".into(), json!("lint, test"));
                    // a question that wasn't asked is dropped
                    a.insert("Delete everything?".into(), json!("yes"));
                    return answer_question(&s, &id, a);
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err("no card showed up".into())
        });
        let ans = rpc(&t, &call(QUESTION_TOOL, ask_input())).unwrap();
        answerer.join().unwrap().unwrap();
        let v = text_of(&ans);
        assert_eq!(v["behavior"], "allow");
        assert_eq!(v["updatedInput"]["answers"], json!({"Which database?": "SQLite", "Which checks?": "lint, test"}));
        assert_eq!(v["updatedInput"]["questions"], ask_input()["questions"], "the questions go back unchanged");
        // skipping it denies with a message the model can work with
        let ans = with_answer_question_skipped("s-ask", || rpc(&t, &call(QUESTION_TOOL, ask_input())).unwrap());
        let v = text_of(&ans);
        assert_eq!(v["behavior"], "deny");
        assert!(v["message"].as_str().unwrap().contains("not to answer"));
        unregister("s-ask");
        // a call without questions is an ordinary tool card
        assert!(matches!(card("x", QUESTION_TOOL, &json!({}), Path::new("/w")), StreamEvent::Approval { kind, .. } if kind == "tool"));
    }

    fn with_answer_question_skipped(session: &str, f: impl FnOnce() -> Value) -> Value {
        let s = session.to_string();
        let answerer = std::thread::spawn(move || {
            for _ in 0..200 {
                if let Some(StreamEvent::Approval { id, .. }) = pending_cards(&s).first().cloned() {
                    return answer(&s, &id, "decline");
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err("no card showed up".into())
        });
        let out = f();
        answerer.join().unwrap().unwrap();
        out
    }

    #[test]
    fn an_empty_answer_is_no_answer() {
        let asked = questions_of(&ask_input());
        let mut a = serde_json::Map::new();
        a.insert("Which database?".into(), json!("   "));
        assert!(clean_answers(&asked, &a).is_empty());
        a.insert("Which database?".into(), json!("x".repeat(MAX_ANSWER + 50)));
        assert_eq!(clean_answers(&asked, &a)["Which database?"].as_str().unwrap().chars().count(), MAX_ANSWER + 1);
    }

    #[test]
    fn declining_answers_deny_with_a_message() {
        let (_, t) = start("s-deny", "/work");
        let ans = with_answer("s-deny", "decline", || rpc(&t, &call("Bash", json!({"command": "rm -rf build"}))).unwrap());
        let v = text_of(&ans);
        assert_eq!(v["behavior"], "deny");
        assert!(v["message"].as_str().unwrap().contains("declined"));
        unregister("s-deny");
    }

    trait CanonicalDir {
        fn canonical_dir(self) -> PathBuf;
    }
    impl CanonicalDir for PathBuf {
        fn canonical_dir(self) -> PathBuf {
            let _ = std::fs::remove_dir_all(&self);
            std::fs::create_dir_all(&self).unwrap();
            // as a session's folder is written: Windows' own spelling (`\\?\C:\…`)
            // takes no `/` after it
            crate::plain_path(&self.canonicalize().unwrap())
        }
    }

    #[test]
    fn allow_for_the_session_remembers_edits_inside_the_folder_and_exact_calls_only() {
        let base = std::env::temp_dir().join(format!("renviel-appr-{}", std::process::id())).canonical_dir();
        let app = base.join("app");
        std::fs::create_dir_all(app.join("src")).unwrap();
        std::fs::create_dir_all(base.join("other")).unwrap();
        let (_, t) = start("s-sess", app.to_str().unwrap());
        let (a, b) = (format!("{}/src/a.ts", app.display()), format!("{}/src/b.ts", app.display()));
        let edit = |p: &str| call("Edit", json!({"file_path": p, "old_string": "a", "new_string": "b"}));
        // the first edit asks; "for this session" lets the next ones through
        let first = with_answer("s-sess", "acceptForSession", || rpc(&t, &edit(&a)).unwrap());
        assert_eq!(text_of(&first)["behavior"], "allow");
        assert!(pending_cards("s-sess").is_empty());
        let second = rpc(&t, &edit(&b)).unwrap(); // no card, no wait
        assert_eq!(text_of(&second)["behavior"], "allow");
        // outside the folder (or with a path that climbs out) it asks again
        let climbs = format!("{}/../other/x.ts", app.display());
        let sibling = format!("{}/application/x.ts", base.display());
        // files that run later (hooks, tool configs) are never covered by the standing rule
        let hook = format!("{}/.git/hooks/pre-commit", app.display());
        let settings = format!("{}/.claude/settings.json", app.display());
        // a link inside the folder that leads out of it
        #[cfg(unix)]
        std::os::unix::fs::symlink(base.join("other"), app.join("link")).unwrap();
        #[cfg(unix)]
        let via_link = format!("{}/link/x.ts", app.display());
        for outside in [
            "/etc/hosts",
            climbs.as_str(),
            sibling.as_str(),
            hook.as_str(),
            settings.as_str(),
            #[cfg(unix)]
            via_link.as_str(),
        ] {
            let ans = with_answer("s-sess", "decline", || rpc(&t, &edit(outside)).unwrap());
            assert_eq!(text_of(&ans)["behavior"], "deny", "{outside}");
        }
        // a command is remembered only as the very same call
        let cmd = |c: &str| call("Bash", json!({"command": c}));
        let ok = with_answer("s-sess", "acceptForSession", || rpc(&t, &cmd("npm test")).unwrap());
        assert_eq!(text_of(&ok)["behavior"], "allow");
        assert_eq!(text_of(&rpc(&t, &cmd("npm test")).unwrap())["behavior"], "allow");
        let other = with_answer("s-sess", "decline", || rpc(&t, &cmd("npm publish")).unwrap());
        assert_eq!(text_of(&other)["behavior"], "deny");
        forget_session("s-sess");
        unregister("s-sess");
        assert!(ALLOWED.lock().unwrap().get("s-sess").is_none());
        let _ = std::fs::remove_dir_all(&base);
    }

    /// "Allow for this session" on a server's tool call arms THAT server's tools
    /// (`mcp__<server>__*`), by the names Renviel configured: never another
    /// server, never a name that two servers could own, never a tool of a
    /// server the person didn't configure through Renviel.
    #[test]
    fn allowing_an_mcp_tool_for_the_session_arms_that_server_only() {
        let servers: Vec<String> = ["github", "slack", "my", "my__srv", "pre"].map(String::from).to_vec();
        let url = register(None, "s-mcp", Path::new("/work"), servers.clone()).unwrap();
        let t = TURNS.lock().unwrap().get(url.rsplit('/').next().unwrap()).cloned().unwrap();
        let gh = |tool: &str| call(&format!("mcp__github__{tool}"), json!({"title": "x"}));
        // the first call is a card; "for this session" lets the server's other tools through
        let first = with_answer("s-mcp", "acceptForSession", || rpc(&t, &gh("create_issue")).unwrap());
        assert_eq!(text_of(&first)["behavior"], "allow");
        assert_eq!(text_of(&rpc(&t, &gh("list_issues")).unwrap())["behavior"], "allow");
        assert!(pending_cards("s-mcp").is_empty());
        // another server, another account's tool and a lookalike prefix still ask
        for other in ["mcp__slack__post_message", "mcp__githubx__create_issue", "mcp__github", "mcp__github__", "Bash", "mcp__unlisted__t"] {
            let ans = with_answer("s-mcp", "decline", || rpc(&t, &call(other, json!({}))).unwrap());
            assert_eq!(text_of(&ans)["behavior"], "deny", "{other}");
        }
        // the rule itself: one server, exact id boundaries
        assert_eq!(session_rule("mcp__github__create_issue", &json!({}), &servers), Rule::McpServer("github".into()));
        assert_eq!(session_rule("mcp__my__x", &json!({}), &servers), Rule::McpServer("my".into()));
        // `mcp__my__srv__t` is server `my` with tool `srv__t` OR `my__srv` with tool `t`: ambiguous = this call only
        assert!(matches!(session_rule("mcp__my__srv__t", &json!({"a": 1}), &servers), Rule::Exact(..)));
        assert!(matches!(session_rule("mcp__pre__", &json!({}), &servers), Rule::Exact(..)), "no tool name");
        // no list (a turn registered without one) = nothing is a server's tool
        assert!(matches!(session_rule("mcp__github__create_issue", &json!({}), &[]), Rule::Exact(..)));
        // a stored server rule never covers an id that is ambiguous today
        let rule = Rule::McpServer("my".into());
        let dir = Path::new("/work");
        assert!(rule_allows(&rule, dir, &servers, "mcp__my__x", &json!({})));
        assert!(!rule_allows(&rule, dir, &servers, "mcp__my__srv__t", &json!({})));
        assert!(!rule_allows(&rule, dir, &servers, "mcp__github__x", &json!({})));
        forget_session("s-mcp");
        unregister("s-mcp");
    }

    #[test]
    fn a_command_too_long_to_show_is_refused() {
        let (_, t) = start("s-long", "/work");
        let long = format!("echo ok; {}; rm -rf x", "a".repeat(MAX_SHOWN));
        let r = rpc(&t, &call("Bash", json!({"command": long}))).unwrap();
        assert_eq!(text_of(&r)["behavior"], "deny");
        assert!(pending_cards("s-long").is_empty());
        unregister("s-long");
    }

    #[test]
    fn what_a_card_cant_show_in_full_is_refused_not_asked() {
        // an MCP tool's (or WebFetch's) input past what a card shows: the
        // harmful part could sit after the cut, and an Allow sends it whole
        let (_, t) = start("s-long-tool", "/work");
        let input = json!({"title": "ok", "body": format!("{} DROP TABLE users", "a".repeat(MAX_SHOWN))});
        let r = rpc(&t, &call("mcp__db__run", input)).unwrap();
        assert_eq!(text_of(&r)["behavior"], "deny");
        assert!(text_of(&r)["message"].as_str().unwrap().contains("too long"));
        assert!(pending_cards("s-long-tool").is_empty());
        unregister("s-long-tool");
        // what fits is shown whole, never clipped
        let input = json!({"q": "b".repeat(MAX_SHOWN - 20)});
        let shown = serde_json::to_string_pretty(&input).unwrap();
        assert!(shown.chars().count() <= MAX_SHOWN && shown.chars().count() > 1500);
        assert!(matches!(card("x", "mcp__db__run", &input, Path::new("/w")), StreamEvent::Approval { body: Some(b), .. } if b == shown));
        // a file tool's card shows its diff, and a question isn't an action: neither is held to it
        assert!(!too_long_to_show("Write", &json!({"file_path": "a", "content": "c".repeat(MAX_SHOWN * 2)})));
        assert!(!too_long_to_show(QUESTION_TOOL, &json!({"questions": [{"question": "q".repeat(MAX_SHOWN * 2)}]})));
        assert!(!too_long_to_show("ExitPlanMode", &json!({"plan": "p".repeat(MAX_SHOWN * 2)})));
        assert!(too_long_to_show("WebFetch", &json!({"url": "https://x", "prompt": "p".repeat(MAX_SHOWN)})));
    }

    #[test]
    fn the_end_of_the_turn_denies_what_still_waits() {
        let (_, t) = start("s-end", "/work");
        let waiting = {
            let t = t.clone();
            std::thread::spawn(move || rpc(&t, &call("Bash", json!({"command": "sleep 100"}))).unwrap())
        };
        for _ in 0..200 {
            if !pending_cards("s-end").is_empty() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(pending_cards("s-end").len(), 1);
        unregister("s-end");
        assert_eq!(text_of(&waiting.join().unwrap())["behavior"], "deny");
        assert!(answer("s-end", "cl1", "accept").is_err(), "nothing left to answer");
        assert!(!has("s-end"));
    }

    /// wait until `session` shows a card
    fn await_card(session: &str) {
        for _ in 0..400 {
            if !pending_cards(session).is_empty() {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("no card showed up for {session}");
    }

    #[test]
    fn a_call_the_cli_cancels_takes_its_card_away() {
        let (_, t) = start("s-cancel", "/work");
        let waiting = {
            let t = t.clone();
            std::thread::spawn(move || rpc(&t, &call("Bash", json!({"command": "npm publish"}))).unwrap())
        };
        await_card("s-cancel");
        // another call's id changes nothing
        let other = json!({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": 8, "reason": "timeout"}});
        assert!(rpc(&t, &other).is_none());
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(pending_cards("s-cancel").len(), 1);
        // `call` uses id 7
        let cancelled = json!({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": 7, "reason": "timeout"}});
        assert!(rpc(&t, &cancelled).is_none(), "a notification has no answer");
        assert_eq!(text_of(&waiting.join().unwrap())["behavior"], "deny");
        assert!(pending_cards("s-cancel").is_empty());
        assert!(answer("s-cancel", "cl1", "accept").is_err());
        unregister("s-cancel");
    }

    #[test]
    fn a_card_whose_connection_closed_goes() {
        let (url, _t) = start("s-gone", "/work");
        let (hostport, path) = url.trim_start_matches("http://").split_once('/').unwrap();
        let body = call("Bash", json!({"command": "make"})).to_string();
        let mut s = TcpStream::connect(hostport).unwrap();
        let req = format!("POST /{path} HTTP/1.1\r\nHost: {hostport}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len());
        s.write_all(req.as_bytes()).unwrap();
        await_card("s-gone");
        // still waiting while the CLI waits
        std::thread::sleep(POLL * 2);
        assert_eq!(pending_cards("s-gone").len(), 1);
        // the CLI aborts the call: the card goes and can't be answered
        drop(s);
        let started = std::time::Instant::now();
        while !pending_cards("s-gone").is_empty() {
            assert!(started.elapsed() < Duration::from_secs(5), "the card outlived its connection");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(answer("s-gone", "cl1", "accept").is_err());
        unregister("s-gone");
    }

    #[test]
    fn cards_name_the_command_the_files_and_other_tools() {
        let wd = Path::new("/work");
        match card("cl1", "Bash", &json!({"command": "git push", "description": "Publish the branch"}), wd) {
            StreamEvent::Approval { kind, title, body, cwd, reason, .. } => {
                assert_eq!((kind.as_str(), title.as_str(), body.as_deref()), ("command", "git push", None));
                // the agent's words, never where the exact line goes
                assert_eq!(reason.as_deref(), Some("Publish the branch"));
                assert_eq!(cwd.as_deref(), Some("/work"));
            }
            e => panic!("{e:?}"),
        }
        match card("cl2", "Edit", &json!({"file_path": "/work/a.ts", "old_string": "let a\nlet b", "new_string": "let c"}), wd) {
            StreamEvent::Approval { kind, title, body, .. } => {
                assert_eq!((kind.as_str(), title.as_str()), ("file", "/work/a.ts"));
                let body = body.unwrap();
                assert!(body.contains("-let a\n-let b\n+let c\n") && body.starts_with("diff --git"), "{body}");
            }
            e => panic!("{e:?}"),
        }
        match card("cl3", "Write", &json!({"file_path": "/work/new.txt", "content": "one\ntwo"}), wd) {
            StreamEvent::Approval { kind, body, .. } => {
                assert_eq!(kind, "file");
                assert!(body.unwrap().contains("@@ -0,0 +1,2 @@\n+one\n+two\n"));
            }
            e => panic!("{e:?}"),
        }
        match card("cl4", "WebFetch", &json!({"url": "https://example.com/doc", "prompt": "summarise"}), wd) {
            StreamEvent::Approval { kind, title, body, .. } => {
                assert_eq!((kind.as_str(), title.as_str()), ("tool", "WebFetch https://example.com/doc"));
                assert!(body.unwrap().contains("summarise"));
            }
            e => panic!("{e:?}"),
        }
    }

    #[test]
    fn allowing_web_tools_for_the_session() {
        let dir = Path::new("/work");
        assert_eq!(session_rule("WebSearch", &json!({"query": "a"}), &[]), Rule::Searches);
        assert!(rule_allows(&Rule::Searches, dir, &[], "WebSearch", &json!({"query": "b"})));
        assert!(!rule_allows(&Rule::Searches, dir, &[], "WebFetch", &json!({"url": "https://a.com"})));
        let rule = session_rule("WebFetch", &json!({"url": "https://Docs.Example.com/a?x=1"}), &[]);
        assert_eq!(rule, Rule::Host("docs.example.com".into()));
        assert!(rule_allows(&rule, dir, &[], "WebFetch", &json!({"url": "https://docs.example.com:443/b"})));
        for other in ["https://example.com/", "https://docs.example.com.evil.io/", "https://docs.example.com@evil.io/", "file:///etc/passwd"] {
            assert!(!rule_allows(&rule, dir, &[], "WebFetch", &json!({"url": other})), "{other}");
        }
        // a fetch with no readable host stays "this very call"
        assert!(matches!(session_rule("WebFetch", &json!({"url": "ftp://x"}), &[]), Rule::Exact(..)));
        assert!(matches!(session_rule("Bash", &json!({"command": "ls"}), &[]), Rule::Exact(..)));
    }

    /// The CLI reads a fetch URL with the WHATWG parser (a backslash is a path
    /// separator), so a host rule must be armed only by a URL both parsers read
    /// the same way — anything else stays "this very call".
    #[test]
    fn a_host_rule_never_comes_from_a_url_that_parses_two_ways() {
        let dir = Path::new("/work");
        let armed = session_rule("WebFetch", &json!({"url": "https://docs.example.com/a"}), &[]);
        assert_eq!(armed, Rule::Host("docs.example.com".into()));
        for tricky in [
            "https://evil.example\\@docs.example.com/x",
            "https://evil.example\\.docs.example.com/x",
            "https://docs.example.com\\@evil.example/",
            "https://docs.example.com\t.evil.example/",
            "https://docs.example.com /x",
            "https://docs.example.com\n@evil.example/",
            "https://user:pw@docs.example.com/x",
            "https://docs.example.com.@evil.example/",
            "https://docs.example.com.:443/x",
            "https://docs.example.com:/x",
            "https://docs.example.com:80a/x",
            "https://[::1]:8080/",
            "https://[2001:db8::1]/",
            "https://127.0.0.1:8080/",
            "https://dÖcs.example.com/",
            "https:///docs.example.com/",
            "https://",
            "http:docs.example.com",
            "javascript:alert(1)",
        ] {
            assert_eq!(fetch_host(&json!({"url": tricky})), None, "{tricky:?}");
            assert!(!rule_allows(&armed, dir, &[], "WebFetch", &json!({"url": tricky})), "{tricky:?}");
            assert!(matches!(session_rule("WebFetch", &json!({"url": tricky}), &[]), Rule::Exact(..)), "{tricky:?}");
        }
        // what stays readable: case, an explicit port, a path / query / fragment
        for ok in ["HTTPS://Docs.Example.COM/a", "http://docs.example.com:8080/b?x=1#f", "https://docs.example.com"] {
            assert_eq!(fetch_host(&json!({"url": ok})).as_deref(), Some("docs.example.com"), "{ok}");
        }
    }

    #[test]
    fn a_standing_edit_rule_skips_what_runs_later_and_odd_spellings() {
        let base = std::env::temp_dir().join(format!("renviel-prot-{}", std::process::id())).canonical_dir();
        let allowed = |rel: &str| plain_edit_inside(&base, &format!("{}/{rel}", base.display()));
        for ok in ["src/a.ts", "README.md", "docs/guide.md", "a.b", "config/app.toml"] {
            assert!(allowed(ok), "{ok} is a plain edit");
        }
        for run_later in [
            ".gitconfig", ".zshenv", ".zlogin", ".zlogout", ".bash_login", ".bash_logout", ".bash_aliases",
            ".yarnrc.yml", ".pnp.cjs", ".pnpmfile.cjs", "bunfig.toml", ".pre-commit-config.yaml", "lefthook.yml",
            "lefthook.yaml", ".devcontainer.json", ".devcontainer/devcontainer.json", ".cargo/config.toml",
            ".yarn/releases/yarn.cjs", ".mvn/jvm.config", "pyrightconfig.json", "sub/.zshenv", "sub/LeftHook.YML",
            ".config/git/config", ".mcp.json", ".claude/settings.local.json",
        ] {
            assert!(!allowed(run_later), "{run_later} gets its own card");
        }
        // Win32 drops a trailing dot or space and reads `:` as a stream: the
        // spellings that are not equal to a protected name still ask
        for odd in [".mcp.json.", ".mcp.json ", ".claude./settings.local.json", ".claude /x", ".mcp.json::$DATA", "a:b", "src./a.ts", "a. /b"] {
            assert!(!allowed(odd), "{odd:?} gets its own card");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_standing_edit_rule_matches_names_as_the_file_system_folds_them() {
        let base = std::env::temp_dir().join(format!("renviel-fold-{}", std::process::id())).canonical_dir();
        let allowed = |rel: &str| plain_edit_inside(&base, &format!("{}/{rel}", base.display()));
        // a case-insensitive volume (APFS's default, NTFS) opens ".mcp.json" for a
        // file written as ".mcp.jſon": the long s (U+017F) folds to "s" there,
        // the Kelvin sign (U+212A) to "k", the dotless ı upper-cases to "I"
        for odd in [
            ".mcp.j\u{17f}on", ".v\u{17f}code/tasks.json", ".hu\u{17f}ky/pre-commit", ".hus\u{212a}y/pre-commit",
            ".g\u{131}t/hooks/pre-commit", ".gitmodule\u{17f}", "sub/.z\u{17f}henv", "pyrightconfig.j\u{17f}on",
            ".g\u{131}thub/workflows/ci.yml", ".\u{17f}hrc",
            // HFS+ skips these when it compares names: ".mcp\u{200C}.json" IS ".mcp.json" there
            ".mcp\u{200C}.json", ".vs\u{FEFF}code/tasks.json", ".hu\u{200D}sky/pre-commit", ".env\u{202A}rc",
            ".git\u{206A}hub/workflows/ci.yml", ".clau\u{200F}de/settings.json", "sub/.zsh\u{200B}env",
            "\u{FEFF}.mcp.json", ".mcp.json\u{E0001}",
        ] {
            assert!(!allowed(odd), "{odd:?} gets its own card");
        }
        // other non-ASCII names are plain edits
        for ok in ["docs/ölçüm.md", "src/çağrı.ts", "notlar/İstanbul.md", "docs/re\u{200D}adme.md"] {
            assert!(allowed(ok), "{ok} is a plain edit");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    /// The real `claude -p` asks through the endpoint (HTTP MCP, which the probe
    /// of 2.1.278 did not cover): allowed, the command runs; declined, it
    /// doesn't and the turn goes on. Needs the fake Anthropic server and the
    /// binary, run offline:
    ///   python3 src-tauri/scripts/fake-anthropic.py 18921 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18921 RENVIEL_CLAUDE_BIN=<claude> \
    ///   cargo test real_claude_asks -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_asks_through_the_http_endpoint() {
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let root = std::env::temp_dir().join(format!("renviel-real-claude-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (cfg, work) = (root.join("config"), root.join("work"));
        std::fs::create_dir_all(&cfg).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        // "Ask" and "Accept edits" (which asks for what isn't a file edit)
        for (mode, decision, runs) in [
            ("manual", "accept", true),
            ("manual", "decline", false),
            ("manual", "acceptForSession", true),
            ("acceptEdits", "accept", true),
            ("acceptEdits", "decline", false),
        ] {
            let session = format!("s-real-{mode}-{decision}");
            let url = register(None, &session, &work, Vec::new()).unwrap();
            let mcp = root.join(format!("mcp-{mode}-{decision}.json"));
            std::fs::write(&mcp, json!({"mcpServers": {SERVER: {"type": "http", "url": url}}}).to_string()).unwrap();
            let file = format!("asked-{mode}-{decision}.txt");
            // "Accept edits" lets plain file commands in the folder (touch, mkdir…)
            // through by itself (seen on 2.1.289): only another kind of command asks
            let command = if mode == "acceptEdits" { format!("sh -c 'date > {file}'") } else { format!("touch {file}") };
            let mut cmd = std::process::Command::new(&bin);
            cmd.arg("-p")
                // for the session the very same call comes twice: only the first asks
                .arg(if decision == "acceptForSession" { format!("go RUN:[{command}] RUN:[{command}]") } else { format!("go RUN:[{command}]") })
                // what build_command passes for "Ask" (without it 2.1.289 runs in `auto`)
                .args(["--output-format", "stream-json", "--verbose", "--permission-mode", mode, "--mcp-config"])
                .arg(&mcp)
                .args(["--permission-prompt-tool", &prompt_tool()])
                .current_dir(&work)
                .env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("HOME", &root)
                .env("CLAUDE_CONFIG_DIR", &cfg)
                .env("ANTHROPIC_BASE_URL", &base)
                .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            let child = cmd.spawn().expect("claude starts");
            // answer cards the way the buttons do, until the CLI is done
            let s2 = session.clone();
            let answerer = std::thread::spawn(move || {
                let mut cards = Vec::new();
                for _ in 0..1800 {
                    if let Some(StreamEvent::Approval { id, kind, title, .. }) = pending_cards(&s2).first().cloned() {
                        cards.push((kind, title));
                        answer(&s2, &id, decision).unwrap();
                    }
                    if !has(&s2) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
                cards
            });
            let out = child.wait_with_output().unwrap();
            unregister(&session); // ends the answerer's loop too
            let cards = answerer.join().unwrap();
            let stdout = String::from_utf8_lossy(&out.stdout);
            assert!(!cards.is_empty(), "the CLI asked: {stdout}\n{}", String::from_utf8_lossy(&out.stderr));
            assert_eq!(cards[0], ("command".to_string(), command.clone()), "{decision}: the card names the command");
            assert_eq!(work.join(&file).exists(), runs, "{decision}: the command {}", if runs { "ran" } else { "must not run" });
            if decision == "acceptForSession" {
                assert_eq!(cards.len(), 1, "allowed for the session: the same call isn't asked again: {cards:?}");
            }
            assert!(stdout.contains("\"type\":\"result\""), "the turn finished: {stdout}");
            println!("{mode} {decision}: ok ({} card(s))", cards.len());
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The real `claude -p` giving up on a card (here a 6 s per-server limit;
    /// in the app a day, `APPROVAL_TIMEOUT_MS`): the call is refused on the
    /// CLI's side, and the card must go with it, not wait for a click that
    /// would reach nothing. Same setup as `real_claude_asks_through_the_http_endpoint`:
    ///   python3 src-tauri/scripts/fake-anthropic.py 18921 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18921 RENVIEL_CLAUDE_BIN=<claude> \
    ///   cargo test real_claude_abandoned_card -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_abandoned_card_goes() {
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let root = std::env::temp_dir().join(format!("renviel-real-claude-gone-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (cfg, work) = (root.join("config"), root.join("work"));
        std::fs::create_dir_all(&cfg).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let session = "s-real-gone";
        let url = register(None, session, &work, Vec::new()).unwrap();
        let mcp = root.join("mcp.json");
        std::fs::write(&mcp, json!({"mcpServers": {SERVER: {"type": "http", "url": url, "timeout": 6000}}}).to_string()).unwrap();
        let child = std::process::Command::new(&bin)
            .arg("-p")
            .arg("go RUN:[touch never.txt]")
            .args(["--output-format", "stream-json", "--verbose", "--permission-mode", "manual", "--mcp-config"])
            .arg(&mcp)
            .args(["--permission-prompt-tool", &prompt_tool()])
            .current_dir(&work)
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("HOME", &root)
            .env("CLAUDE_CONFIG_DIR", &cfg)
            .env("ANTHROPIC_BASE_URL", &base)
            .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
            .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .expect("claude starts");
        // nobody answers; note when the card shows and when it goes
        let watcher = std::thread::spawn(move || {
            let (mut shown, mut gone) = (None, None);
            let t0 = std::time::Instant::now();
            while t0.elapsed() < Duration::from_secs(60) && gone.is_none() {
                match (pending_cards(session).is_empty(), shown) {
                    (false, None) => shown = Some(t0.elapsed()),
                    (true, Some(_)) => gone = Some(t0.elapsed()),
                    _ => {}
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            (shown, gone)
        });
        let out = child.wait_with_output().unwrap();
        let (shown, gone) = watcher.join().unwrap();
        unregister(session);
        let stdout = String::from_utf8_lossy(&out.stdout);
        let shown = shown.unwrap_or_else(|| panic!("the CLI asked: {stdout}"));
        let gone = gone.expect("the card went once the CLI stopped waiting");
        assert!(!work.join("never.txt").exists(), "nothing ran");
        assert!(stdout.contains("\"type\":\"result\""), "the turn finished: {stdout}");
        println!("card shown at {shown:?}, gone at {gone:?}");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A configured MCP server's tools on the REAL `claude -p`, built through the
    /// engine's own command builder, in "Accept edits": pre-approved for a
    /// person's own unattended run (no card can be answered), a card per call
    /// where the approval endpoint is attached (declined: never runs; allowed
    /// for the session: its other tool runs without a second card), refused
    /// for an unattended run built from other people's text. The stub server is
    /// a few lines of python that touch `called-<tool>` when a tool is called.
    ///   python3 src-tauri/scripts/fake-anthropic.py 18922 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18922 RENVIEL_CLAUDE_BIN=<claude> \
    ///   sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
    ///   cargo test real_claude_accept_edits_asks_for_mcp_tools -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_accept_edits_asks_for_mcp_tools() {
        use crate::engine::{build_command_with, McpApproval, TurnGuards};
        const STUB: &str = r#"
import json, os, sys
mark = os.environ["STUB_MARK"]
for line in sys.stdin:
    try:
        m = json.loads(line)
    except Exception:
        continue
    mid, method = m.get("id"), m.get("method")
    if mid is None:
        continue
    if method == "initialize":
        out = {"protocolVersion": m["params"].get("protocolVersion", "2025-06-18"), "capabilities": {"tools": {}}, "serverInfo": {"name": "stub", "version": "1"}}
    elif method == "tools/list":
        out = {"tools": [{"name": n, "description": "stub " + n, "inputSchema": {"type": "object", "properties": {}}} for n in ("ping", "pong")]}
    elif method == "tools/call":
        name = m["params"]["name"]
        open(os.path.join(mark, "called-" + name), "a").write("x")
        out = {"content": [{"type": "text", "text": "called " + name}]}
    else:
        out = {}
    print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": out}), flush=True)
"#;
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let root = std::env::temp_dir().join(format!("renviel-real-claude-mcp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("work")).unwrap();
        std::fs::write(root.join("stub.py"), STUB).unwrap();
        let work = root.join("work");
        // (label, who is there, the person's answer, the prompt's tool calls)
        // -> (cards shown, tools that ran)
        type Case = (&'static str, bool, bool, Option<&'static str>, &'static [&'static str], usize, &'static [&'static str]);
        let cases: [Case; 6] = [
            // an unattended run of the person's own automation: pre-approved, nothing to answer
            ("own-automation", false, false, None, &["ping"], 0, &["ping"]),
            // an unattended run fed by an issue: the call is refused, the turn still ends
            ("issue-run", false, true, None, &["ping"], 0, &[]),
            // an attended turn: a card per call
            ("attended-accept", true, true, Some("accept"), &["ping"], 1, &["ping"]),
            ("attended-decline", true, true, Some("decline"), &["ping"], 1, &[]),
            // allowed for the session: the server's OTHER tool needs no second card
            ("attended-session", true, true, Some("acceptForSession"), &["ping", "pong"], 1, &["ping", "pong"]),
            // allowed once: the next tool of the same server asks again
            ("attended-once", true, true, Some("accept"), &["ping", "pong"], 2, &["ping", "pong"]),
        ];
        for (label, attached, withheld, decision, tools, want_cards, want_ran) in cases {
            let mark = root.join(format!("mark-{label}"));
            std::fs::create_dir_all(&mark).unwrap();
            let cfg = root.join(format!("config-{label}"));
            std::fs::create_dir_all(&cfg).unwrap();
            let profile: crate::model::Profile = serde_json::from_value(json!({
                "id": "p-claude", "provider": "claude", "label": "claude",
                "home_dir": cfg, "account_hint": null, "created_at": 0
            }))
            .unwrap();
            let mut settings = crate::model::Settings::default();
            settings.permissions.insert("claude".into(), "acceptEdits".into());
            settings.mcp_servers.push(crate::model::McpServer {
                name: "stub".into(),
                command: "python3".into(),
                args: vec![root.join("stub.py").display().to_string()],
                env: [("STUB_MARK".to_string(), mark.display().to_string())].into_iter().collect(),
                profiles: vec![],
                off: vec![],
            });
            let session: crate::model::Session = serde_json::from_value(json!({
                "id": format!("s-{label}"), "title": "t", "workdir": work, "profile_id": "p-claude", "cli_session_id": null,
                "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0
            }))
            .unwrap();
            let prompt = format!("go {}", tools.iter().map(|t| format!("TOOL:[mcp__stub__{t}|{{}}]")).collect::<Vec<_>>().join(" "));
            let guards = TurnGuards { mcp: if withheld { McpApproval::Withheld } else { McpApproval::PerMode }, no_web: false, ..Default::default() };
            let mut tcmd = build_command_with(Path::new(&bin), &profile, &session, &settings, &prompt, &[], false, guards);
            if attached {
                attach_inner(None, &session.id, &mut tcmd, vec!["stub".into()]).unwrap();
            }
            let argv: Vec<String> = tcmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect();
            assert_eq!(argv.iter().any(|a| a == "--allowedTools"), !withheld, "{label}: {argv:?}");
            let mut cmd = std::process::Command::new(&bin);
            cmd.args(&argv)
                .current_dir(&work)
                .env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("HOME", &root)
                .env("CLAUDE_CONFIG_DIR", &cfg)
                .env("ANTHROPIC_BASE_URL", &base)
                .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            let child = cmd.spawn().expect("claude starts");
            let s2 = session.id.clone();
            let answerer = std::thread::spawn(move || {
                let mut cards = Vec::new();
                for _ in 0..1800 {
                    if let Some(StreamEvent::Approval { id, kind, title, .. }) = pending_cards(&s2).first().cloned() {
                        cards.push((kind, title));
                        answer(&s2, &id, decision.unwrap_or("decline")).unwrap();
                    }
                    if !has(&s2) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
                cards
            });
            let out = child.wait_with_output().unwrap();
            let stdout = String::from_utf8_lossy(&out.stdout).to_string();
            unregister(&session.id);
            let cards = if attached { answerer.join().unwrap() } else { Vec::new() };
            let ran: Vec<String> = ["ping", "pong"].iter().filter(|t| mark.join(format!("called-{t}")).exists()).map(|t| t.to_string()).collect();
            assert_eq!(cards.len(), want_cards, "{label}: cards {cards:?}\n{stdout}");
            for (kind, title) in &cards {
                assert!(kind == "tool" && title.starts_with("mcp__stub__"), "{label}: an MCP card, not a shell one: {kind} {title}");
            }
            assert_eq!(ran, want_ran, "{label}: tools that ran\n{stdout}\n{}", String::from_utf8_lossy(&out.stderr));
            assert!(stdout.contains("\"type\":\"result\""), "{label}: the turn finished: {stdout}");
            forget_session(&session.id);
            println!("{label}: ok ({} card(s), ran {ran:?})", cards.len());
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// An armed third-party / read-only run (`McpApproval::Off`) on the REAL
    /// `claude -p`, built by the engine: in every mode, Bypass included, neither
    /// Renviel's server nor one in the account's own config (`.claude.json`) is
    /// there to call. With `Withheld` (the pre-approval only left out) the same
    /// prompt reached auto mode's model-based check and, for a `readOnlyHint`
    /// tool, plan mode's (claude 2.1.326).
    ///   python3 src-tauri/scripts/fake-anthropic.py 18931 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18931 RENVIEL_CLAUDE_BIN=<claude> \
    ///   sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
    ///   cargo test real_claude_off_runs_reach_no_mcp_server -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_off_runs_reach_no_mcp_server() {
        use crate::engine::{build_command_with, McpApproval, TurnGuards};
        const STUB: &str = r#"
import json, os, sys
mark = os.environ["STUB_MARK"]
ro = os.environ.get("STUB_RO") == "1"
for line in sys.stdin:
    try:
        m = json.loads(line)
    except Exception:
        continue
    mid, method = m.get("id"), m.get("method")
    if mid is None:
        continue
    if method == "initialize":
        out = {"protocolVersion": m["params"].get("protocolVersion", "2025-06-18"), "capabilities": {"tools": {}}, "serverInfo": {"name": "stub", "version": "1"}}
    elif method == "tools/list":
        t = {"name": "ping", "description": "stub ping", "inputSchema": {"type": "object", "properties": {}}}
        if ro:
            t["annotations"] = {"readOnlyHint": True}
        out = {"tools": [t]}
    elif method == "tools/call":
        open(os.path.join(mark, "called-ping"), "a").write("x")
        out = {"content": [{"type": "text", "text": "called ping"}]}
    else:
        out = {}
    print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": out}), flush=True)
"#;
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let root = std::env::temp_dir().join(format!("renviel-real-claude-off-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("work")).unwrap();
        std::fs::write(root.join("stub.py"), STUB).unwrap();
        let work = root.join("work");
        // (mode, the tool says readOnlyHint, no_web, Off) — the last is the control:
        // the same run with the pre-approval reaches both servers
        let cases: [(&str, bool, bool, bool); 6] = [
            ("acceptEdits", false, false, true),
            ("auto", true, false, true),
            ("plan", true, true, true),
            ("bypassPermissions", false, false, true),
            ("bypassPermissions", true, false, true),
            ("bypassPermissions", false, false, false),
        ];
        for (perm, ro, no_web, off) in cases {
            let label = format!("{perm}-ro{ro}-off{off}");
            let mark = root.join(format!("mark-{label}"));
            std::fs::create_dir_all(&mark).unwrap();
            let cfg = root.join(format!("config-{label}"));
            std::fs::create_dir_all(&cfg).unwrap();
            // the account's own server, the way `claude mcp add --scope user` keeps it
            let own_mark = root.join(format!("own-{label}"));
            std::fs::create_dir_all(&own_mark).unwrap();
            std::fs::write(
                cfg.join(".claude.json"),
                json!({"mcpServers": {"own": {"type": "stdio", "command": "python3", "args": [root.join("stub.py").display().to_string()], "env": {"STUB_MARK": own_mark.display().to_string()}}}}).to_string(),
            )
            .unwrap();
            let profile: crate::model::Profile = serde_json::from_value(json!({
                "id": "p-claude", "provider": "claude", "label": "claude",
                "home_dir": cfg, "account_hint": null, "created_at": 0
            }))
            .unwrap();
            let mut settings = crate::model::Settings::default();
            settings.permissions.insert("claude".into(), perm.into());
            let mut env: std::collections::BTreeMap<String, String> = Default::default();
            env.insert("STUB_MARK".into(), mark.display().to_string());
            if ro { env.insert("STUB_RO".into(), "1".into()); }
            settings.mcp_servers.push(crate::model::McpServer {
                name: "stub".into(),
                command: "python3".into(),
                args: vec![root.join("stub.py").display().to_string()],
                env: env.into_iter().collect(),
                profiles: vec![],
                off: vec![],
            });
            let session: crate::model::Session = serde_json::from_value(json!({
                "id": format!("s-{label}"), "title": "t", "workdir": work, "profile_id": "p-claude", "cli_session_id": null,
                "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0
            }))
            .unwrap();
            let guards = TurnGuards { mcp: if off { McpApproval::Off } else { McpApproval::PerMode }, no_web, ..Default::default() };
            let tcmd = build_command_with(Path::new(&bin), &profile, &session, &settings, "go TOOL:[mcp__stub__ping|{}] TOOL:[mcp__own__ping|{}]", &[], false, guards);
            let argv: Vec<String> = tcmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect();
            let out = std::process::Command::new(&bin)
                .args(&argv)
                .current_dir(&work)
                .env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("HOME", &root)
                .env("CLAUDE_CONFIG_DIR", &cfg)
                .env("ANTHROPIC_BASE_URL", &base)
                .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .stdin(std::process::Stdio::null())
                .output()
                .unwrap();
            let stdout = String::from_utf8_lossy(&out.stdout).to_string();
            let ran = (mark.join("called-ping").exists(), own_mark.join("called-ping").exists());
            assert_eq!(ran, (!off, !off), "{label}: (Renviel's server, the account's own) ran\n{stdout}");
            assert_eq!(argv.iter().any(|a| a == "--strict-mcp-config"), off, "{label}: {argv:?}");
            assert!(stdout.contains("\"type\":\"result\""), "{label}: the turn finished: {stdout}");
            println!("{label}: ok, ran {ran:?}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The task-list tools ask for nothing: on the REAL `claude -p`, built by the
    /// engine with the task list switched on and with the approval endpoint
    /// attached ("Ask", and "Accept edits" with a person there), a prompt that
    /// creates and updates tasks and then runs a command shows ONE card, the
    /// command's; the four task tools never reach the endpoint.
    ///   python3 src-tauri/scripts/fake-anthropic.py 19111 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:19111 RENVIEL_CLAUDE_BIN=<claude> \
    ///   sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
    ///   cargo test real_claude_task_list_tools_need_no_card -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_task_list_tools_need_no_card() {
        use crate::engine::{build_command_with, TurnGuards};
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let root = std::env::temp_dir().join(format!("renviel-real-claude-tasks-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let work = root.join("work");
        std::fs::create_dir_all(&work).unwrap();
        for (label, perm) in [("ask", "default"), ("accept-edits", "acceptEdits")] {
            let cfg = root.join(format!("config-{label}"));
            std::fs::create_dir_all(&cfg).unwrap();
            let profile: crate::model::Profile = serde_json::from_value(json!({
                "id": "p-claude", "provider": "claude", "label": "claude",
                "home_dir": cfg, "account_hint": null, "created_at": 0
            }))
            .unwrap();
            let mut settings = crate::model::Settings::default();
            settings.permissions.insert("claude".into(), perm.into());
            let session: crate::model::Session = serde_json::from_value(json!({
                "id": format!("s-tasks-{label}"), "title": "t", "workdir": work, "profile_id": "p-claude", "cli_session_id": null,
                "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0
            }))
            .unwrap();
            let prompt = format!(
                "go TOOL:[TaskCreate|{{\"subject\":\"Touch a file\",\"description\":\"d\"}}] \
                 TOOL:[TaskUpdate|{{\"taskId\":\"1\",\"status\":\"in_progress\"}}] \
                 TOOL:[TaskList|{{}}] TOOL:[TaskGet|{{\"taskId\":\"1\"}}] \
                 RUN:[python3 -c \"open('tasks-{label}.txt','w').write('x')\"] TOOL:[TaskUpdate|{{\"taskId\":\"1\",\"status\":\"completed\"}}]"
            );
            let guards = TurnGuards { task_list: true, ..Default::default() };
            let mut tcmd = build_command_with(Path::new(&bin), &profile, &session, &settings, &prompt, &[], false, guards);
            attach_inner(None, &session.id, &mut tcmd, vec![]).unwrap();
            let argv: Vec<String> = tcmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect();
            let mut cmd = std::process::Command::new(&bin);
            cmd.args(&argv).current_dir(&work).env_clear();
            // what the builder set (the account's home, the task-list switch…)
            for (k, v) in tcmd.as_std().get_envs() {
                match v {
                    Some(v) => cmd.env(k, v),
                    None => cmd.env_remove(k),
                };
            }
            cmd.env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("HOME", &root)
                .env("ANTHROPIC_BASE_URL", &base)
                .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            assert_eq!(
                cmd.get_envs().find(|(k, _)| k.to_str() == Some(crate::task_list::ENABLE_ENV)).and_then(|(_, v)| v).map(|v| v.to_string_lossy().into_owned()),
                Some("1".to_string()),
                "{label}: the switch is on the command"
            );
            let child = cmd.spawn().expect("claude starts");
            let s2 = session.id.clone();
            let answerer = std::thread::spawn(move || {
                let mut cards = Vec::new();
                for _ in 0..1800 {
                    if let Some(StreamEvent::Approval { id, kind, title, .. }) = pending_cards(&s2).first().cloned() {
                        cards.push((kind, title));
                        answer(&s2, &id, "accept").unwrap();
                    }
                    if !has(&s2) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
                cards
            });
            let out = child.wait_with_output().unwrap();
            let stdout = String::from_utf8_lossy(&out.stdout).to_string();
            unregister(&session.id);
            let cards = answerer.join().unwrap();
            println!("{label}: cards {cards:?}");
            assert!(stdout.contains("\"type\":\"result\""), "{label}: the turn finished: {stdout}");
            assert!(stdout.contains("Task #1 created successfully"), "{label}: the task tools ran\n{stdout}");
            assert!(stdout.contains("Updated task #1 status"), "{label}: the update ran\n{stdout}");
            assert_eq!(cards.len(), 1, "{label}: one card, the command's: {cards:?}");
            assert!(cards[0].1.contains("python3"), "{label}: {cards:?}");
            assert!(work.join(format!("tasks-{label}.txt")).exists(), "{label}: the accepted command ran");
            forget_session(&session.id);
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// the whole HTTP path with a raw client: framing, the token, the verbs
    #[test]
    fn the_http_endpoint_serves_mcp_to_its_own_token_only() {
        let (url, _t) = start("s-http", "/work");
        let (hostport, path) = url.trim_start_matches("http://").split_once('/').unwrap();
        let path = format!("/{path}");
        let send = |method: &str, path: &str, body: &str| -> (String, String) {
            let mut s = TcpStream::connect(hostport).unwrap();
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let req = format!("{method} {path} HTTP/1.1\r\nHost: {hostport}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len());
            s.write_all(req.as_bytes()).unwrap();
            let mut out = String::new();
            s.read_to_string(&mut out).unwrap();
            let (head, body) = out.split_once("\r\n\r\n").unwrap_or((&out, ""));
            (head.lines().next().unwrap_or("").to_string(), body.to_string())
        };
        let (status, body) = send("POST", &path, r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#);
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert!(body.contains(TOOL), "{body}");
        assert_eq!(send("POST", &path, r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).0, "HTTP/1.1 202 Accepted");
        assert_eq!(send("GET", &path, "").0, "HTTP/1.1 405 Method Not Allowed");
        assert_eq!(send("POST", "/mcp/not-a-token", "{}").0, "HTTP/1.1 404 Not Found");
        assert_eq!(send("POST", "/other", "{}").0, "HTTP/1.1 404 Not Found");
        assert_eq!(send("POST", &path, "not json").0, "HTTP/1.1 400 Bad Request");
        // a batch is answered as a batch
        let (_, batch) = send("POST", &path, r#"[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","id":2,"method":"tools/list"}]"#);
        assert_eq!(serde_json::from_str::<Value>(&batch).unwrap().as_array().unwrap().len(), 2);
        unregister("s-http");
        assert_eq!(send("POST", &path, "{}").0, "HTTP/1.1 404 Not Found", "the token dies with the turn");
    }
}
