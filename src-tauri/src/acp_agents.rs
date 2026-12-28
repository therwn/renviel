//! The CLIs that can ask over the Agent Client Protocol, and what each of them
//! does its own way: OpenCode (`opencode acp`), GitHub Copilot
//! (`copilot --acp --stdio`), Grok Build (`grok agent stdio`), beside the
//! Antigravity agent the driver was written for (antigravity.rs, which holds
//! the conversation itself).
//!
//! Their headless commands can't ask: `opencode run` ends the turn at the first
//! step that needs a yes, `grok -p` cancels it, `copilot -p` turns the step
//! down. So a turn a person watches, in the mode that asks, runs over ACP and
//! the question becomes a card in the chat; every other turn stays on the
//! headless command. A conversation moves freely between the two: both keep it
//! under the same id (tried on OpenCode 1.19.6, Copilot 1.0.129, Grok Build
//! 1.0.116 and 2.0.25, offline against a stand-in model; no signed-in account).
//!
//! What differs, and is evened out here before a card or a row is made:
//! - OpenCode asks with a short input (`{}` for an MCP call or a read): the
//!   call's own earlier update has it;
//! - Copilot adds the command's words as `commands`, sends an edit as a ready
//!   diff, titles a page fetch with the model's own description, and replays
//!   the conversation on `session/load` (it has no `session/resume`);
//! - Grok Build tags each input with a `variant`, has the change of a write on
//!   the update before the question, and takes the model and the effort of a
//!   resumed session only through `session/set_model`.

use serde_json::{json, Value};
use std::path::Path;
use tokio::process::Command;

use crate::model::Provider;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Agent {
    Antigravity,
    OpenCode,
    Copilot,
    Grok,
}

impl Agent {
    /// The agent a turn runs through, None = the CLI's headless command. A run
    /// nobody watches never asks, so only Antigravity (which has no other way)
    /// is one there.
    pub fn of(provider: Provider, perm: &str, unattended: bool) -> Option<Agent> {
        match (provider, perm) {
            (Provider::Antigravity, _) => Some(Agent::Antigravity),
            _ if unattended => None,
            (Provider::OpenCode, "default") => Some(Agent::OpenCode),
            (Provider::Copilot, "ask") => Some(Agent::Copilot),
            (Provider::Grok, "default" | "edits") => Some(Agent::Grok),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Agent::Antigravity => "Antigravity",
            Agent::OpenCode => "OpenCode",
            Agent::Copilot => "GitHub Copilot",
            Agent::Grok => "Grok Build",
        }
    }

    /// The request that goes on with an earlier conversation.
    pub fn resume_method(self, fork: bool) -> &'static str {
        match self {
            Agent::OpenCode if fork => "session/fork",
            Agent::Copilot => "session/load",
            _ => "session/resume",
        }
    }
}

/// What the agent's command line holds; the conversation, the model and the
/// message go in as JSON-RPC. The caller added the program and adds the
/// account's environment (engine::build_command_with).
pub struct Launch<'a> {
    pub agent: Agent,
    pub workdir: &'a Path,
    pub extra_dirs: &'a [String],
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    /// an untrusted folder: its own configuration isn't loaded
    pub restricted: bool,
}

pub fn launch(cmd: &mut Command, l: &Launch) {
    match l.agent {
        Agent::Antigravity => {}
        Agent::OpenCode => {
            cmd.arg("acp");
            crate::opencode_asks::serve_args(cmd);
            if l.restricted {
                cmd.env("OPENCODE_DISABLE_PROJECT_CONFIG", "1");
            }
        }
        Agent::Copilot => {
            // both are the server's own flags: a loaded session follows them too
            cmd.arg("--acp").arg("--stdio");
            // Renviel's own tools don't ask (as on every other CLI): each one
            // that can do something asks through Renviel itself
            cmd.arg(format!("--allow-tool={}", crate::renviel_tools::SERVER));
            for d in l.extra_dirs {
                cmd.arg("--add-dir").arg(d);
            }
            if let Some(m) = l.model {
                cmd.arg("--model").arg(m);
            }
            if let Some(e) = l.effort {
                cmd.arg("--reasoning-effort").arg(e);
            }
        }
        // (`--no-leader`: this turn's own process, never one shared with a
        // terminal, which Stop couldn't end. The mode: a `permission_mode =
        // "always-approve"` in the person's own config runs everything without
        // a question otherwise, `session/set_mode` or not (1.0.116, 2.0.25))
        Agent::Grok => {
            cmd.args(["--permission-mode", "default", "agent", "--no-leader", "stdio"]);
        }
    }
    cmd.current_dir(l.workdir);
    cmd.stdin(std::process::Stdio::piped());
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

fn has_items(v: Option<&Value>) -> bool {
    match v {
        Some(Value::Object(o)) => !o.is_empty(),
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::Null) | None => false,
        Some(_) => true,
    }
}

/// What is known of a call so far, with a new report of it laid over: a report
/// that leaves something out (or sends it empty) takes nothing away.
pub fn merge(known: Option<&Value>, report: &Value) -> Value {
    let mut out = known.cloned().unwrap_or_else(|| json!({}));
    if let (Some(o), Some(r)) = (out.as_object_mut(), report.as_object()) {
        for (k, v) in r {
            let keep = match k.as_str() {
                "rawInput" | "locations" => !has_items(Some(v)) && o.contains_key(k),
                // a call's own output comes as content too: its diff stays
                "content" => !is_diff(v) && o.get(k).is_some_and(is_diff),
                _ => v.is_null(),
            };
            if !keep {
                o.insert(k.clone(), v.clone());
            }
        }
    }
    out
}

/// OpenCode may ask before it says what the call is given (its first report of
/// a write has no content yet, and an MCP call's no input): the question waits
/// for that, or the card would leave it out.
pub fn too_early(agent: Agent, known: Option<&Value>) -> bool {
    agent == Agent::OpenCode && known.is_none_or(|k| s(k, "status") == "pending")
}

/// The call a question is about, from what is known of it and the question.
/// OpenCode's says what its rule looks at, not what the call does: "a folder
/// outside" with a path alone, the same for a read and a write, or a command
/// without the folder it runs in. So there the question is laid over the
/// call's own input, and the call stays what it was reported as.
pub fn questioned(agent: Agent, known: Option<&Value>, question: &Value) -> Value {
    let mut out = merge(known, question);
    let Some(known) = known.filter(|_| agent == Agent::OpenCode) else { return out };
    if let (Some(i), Some(q)) = (known.get("rawInput").and_then(Value::as_object), question.get("rawInput").and_then(Value::as_object)) {
        let mut input = i.clone();
        input.extend(q.clone());
        out["rawInput"] = Value::Object(input);
    }
    if s(question, "kind") == "other" && !s(known, "kind").is_empty() {
        out["kind"] = known["kind"].clone();
    }
    out
}

fn is_diff(content: &Value) -> bool {
    content.as_array().is_some_and(|a| a.iter().any(|c| s(c, "type") == "diff"))
}

/// An MCP server's tool behind a call: (server, tool). OpenCode's own naming
/// (`<server>_<tool>`) can't be told apart from a tool of its own, so only
/// Renviel's server is known there.
pub fn mcp_tool(agent: Agent, call: &Value) -> Option<(String, String)> {
    let split = |name: &str, by: &str| {
        let (a, b) = name.split_once(by)?;
        (!a.is_empty() && !b.is_empty()).then(|| (a.to_string(), b.to_string()))
    };
    let input = call.get("rawInput").unwrap_or(&Value::Null);
    match agent {
        Agent::Grok => split(&s(input, "tool_name"), "__"),
        Agent::OpenCode => {
            let own = crate::renviel_tools::SERVER;
            s(call, "title").strip_prefix(&format!("{own}_")).map(|t| (own.to_string(), t.to_string()))
        }
        // `<server>-<tool>`; its own tools' titles are words or a command
        Agent::Copilot if s(call, "kind") == "other" => {
            let title = s(call, "title");
            if title.contains(char::is_whitespace) { None } else { split(&title, "-") }
        }
        _ => None,
    }
}

/// A call as the driver's cards and rows read it: the input is what the tool is
/// given, nothing the agent added for itself. Second value: the model's own
/// words for what the call is for, when it gave any.
pub fn plain(agent: Agent, call: &Value) -> (Value, Option<String>) {
    let mut call = call.clone();
    if agent == Agent::Antigravity {
        return (call, None);
    }
    let mcp = mcp_tool(agent, &call);
    let mut why = None;
    // OpenCode's question about a command that reaches outside the folder, when
    // the call itself wasn't reported before it
    if agent == Agent::OpenCode && s(&call, "kind") == "other" {
        let input = call.get("rawInput").cloned().unwrap_or_default();
        if !s(&input, "command").is_empty() && s(&input, "command") == s(&call, "title") && input.get("directories").is_some() {
            call["kind"] = json!("execute");
        }
    }
    let shell = mcp.is_none() && s(&call, "kind") == "execute";
    if let Some(input) = call.get_mut("rawInput").and_then(Value::as_object_mut) {
        match agent {
            Agent::Grok => {
                input.remove("variant");
                if input.get("is_background") == Some(&json!(false)) {
                    input.remove("is_background");
                }
                if shell {
                    why = input.remove("description").and_then(|d| d.as_str().map(String::from));
                }
                if mcp.is_some() {
                    let own = input.remove("tool_input").unwrap_or_else(|| json!({}));
                    call["rawInput"] = own;
                }
            }
            // (only of its own shell call: an MCP tool's input is shown as it is)
            Agent::Copilot => {
                if shell {
                    input.remove("commands");
                    why = input.remove("description").and_then(|d| d.as_str().map(String::from));
                }
            }
            Agent::OpenCode => {
                if shell {
                    why = input.remove("description").and_then(|d| d.as_str().map(String::from));
                    // (what the rule behind the question looks like, not the call)
                    input.remove("patterns");
                }
                // a file outside the folder: the title was only its folder
                if let (Some(path), true) = (input.get("filepath").and_then(Value::as_str).map(String::from), input.contains_key("parentDir")) {
                    input.remove("parentDir");
                    if input.contains_key("filePath") {
                        input.remove("filepath");
                    }
                    let kind = s(&call, "kind");
                    call["title"] = json!(if kind == "other" { path } else { format!("{kind} {path}") });
                }
            }
            Agent::Antigravity => {}
        }
    }
    // a page to fetch: the address, not what the model calls it
    let url = call.get("rawInput").map(|i| s(i, "url")).unwrap_or_default();
    if s(&call, "kind") == "fetch" && !url.is_empty() {
        why = why.or(Some(s(&call, "title"))).filter(|t| *t != url);
        call["title"] = json!(url);
    }
    if let Some((server, tool)) = mcp {
        call["title"] = json!(format!("{server}: {tool}"));
    }
    (call, why.filter(|w| !w.trim().is_empty()))
}

/// The MCP tool a standing "allow every tool of this server" can be given for:
/// only where the agent's name for the call says for certain which server it
/// is. Copilot joins the two with a dash, which either may hold.
pub fn sure_mcp_tool(agent: Agent, call: &Value) -> Option<(String, String)> {
    mcp_tool(agent, call).filter(|(_, tool)| agent != Agent::Copilot && !tool.contains("__") && !tool.starts_with('_'))
}

/// The change an edit's question shows, when the agent sent it ready-made
/// (Copilot's `rawInput.diff`; OpenCode's, beside the texts it is made from).
pub fn ready_diff(call: &Value) -> Option<String> {
    let d = call.get("rawInput").map(|i| s(i, "diff"))?;
    let d = d.trim_start_matches('\n');
    (d.starts_with("diff --git ") || d.starts_with("Index: ") || d.starts_with("--- ")).then(|| d.to_string())
}

/// What a session's memory of the person's answers knows a call as: Claude
/// Code's tool names, so "Allow for this session" means the same on every CLI
/// (claude_approvals.rs: the same command again, a normal edit in the folder,
/// the same site, the same call). One input per file an edit touches: a
/// standing permission covers the call only when it covers each of them. None
/// at all = a call that says too little about itself to be recognised again.
pub fn remembered_as(agent: Agent, call: &Value, cwd: &Path) -> (String, Vec<Value>) {
    let input = call.get("rawInput").cloned().unwrap_or(Value::Null);
    if s(call, "kind") == "execute" && !s(&input, "command").is_empty() {
        return ("Bash".into(), vec![input]);
    }
    let files = if s(call, "kind") == "edit" { edited_files(call, cwd) } else { Vec::new() };
    if !files.is_empty() {
        return ("Edit".into(), files.into_iter().map(|f| json!({"file_path": f})).collect());
    }
    if s(call, "kind") == "fetch" && !s(&input, "url").is_empty() {
        return ("WebFetch".into(), vec![json!({"url": s(&input, "url")})]);
    }
    // (OpenCode's question about a path alone doesn't say what is done to it)
    let bare_path = agent == Agent::OpenCode && s(call, "kind") == "other" && input.get("filepath").is_some();
    let known = has_items(Some(&input)) && !bare_path;
    (format!("{}: {}", agent.name(), s(call, "title")), known.then_some(input).into_iter().collect())
}

/// Every file an edit names, absolute; empty when that isn't certain (a
/// ready-made diff of several files names them without their folder).
fn edited_files(call: &Value, cwd: &Path) -> Vec<String> {
    let input = call.get("rawInput").unwrap_or(&Value::Null);
    if s(input, "diff").lines().filter(|l| l.starts_with("diff --git ") || l.starts_with("Index: ")).count() > 1 {
        return Vec::new();
    }
    let mut out: Vec<String> = Vec::new();
    let mut add = |p: &str| {
        let p = p.trim();
        if !p.is_empty() {
            let full = if Path::new(p).is_absolute() { p.to_string() } else { cwd.join(p).to_string_lossy().into_owned() };
            if !out.contains(&full) {
                out.push(full);
            }
        }
    };
    for list in ["content", "locations"] {
        for item in call.get(list).and_then(Value::as_array).into_iter().flatten() {
            add(&s(item, "path"));
        }
    }
    for k in ["path", "file_path", "filePath", "filepath", "fileName", "target_file"] {
        add(&s(input, k));
    }
    // the patch format of GPT models
    for k in ["patchText", "patch"] {
        for line in s(input, k).lines() {
            for head in ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "] {
                if let Some(p) = line.strip_prefix(head) {
                    add(p);
                }
            }
        }
    }
    out
}

/// A turn's tokens from its prompt's answer: (input with the cached part,
/// output, cached). None = the answer has none that count the whole turn:
/// OpenCode's are the last request's alone (`engine::opencode_turn_totals`
/// reads the session instead).
pub fn turn_tokens(agent: Agent, result: &Value) -> Option<(u64, u64, u64)> {
    let u = match agent {
        Agent::Grok => result.pointer("/_meta/usage")?,
        // (of the process, which runs one turn)
        Agent::Copilot => result.get("usage")?,
        Agent::OpenCode | Agent::Antigravity => return None,
    };
    let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
    let cached = n("cachedReadTokens");
    let (input, output) = (n("inputTokens").max(cached), n("outputTokens"));
    (input + output > 0).then_some((input, output, cached))
}

/// Grok Build's context after a turn: how much its last request held and the
/// model's window, from the session's model list.
pub fn grok_context(models: &Value, result: &Value) -> Option<(u64, u64)> {
    let used = result.pointer("/_meta/totalTokens").and_then(Value::as_u64).filter(|n| *n > 0)?;
    let id = result.pointer("/_meta/modelId").and_then(Value::as_str).or_else(|| models.get("currentModelId").and_then(Value::as_str))?;
    let list = models.get("availableModels")?.as_array()?;
    let window = |m: &Value| m.pointer("/_meta/totalContextTokens").and_then(Value::as_u64);
    let of = |id: &str| list.iter().find(|m| s(m, "modelId") == id).and_then(window);
    let window = of(id).or_else(|| of(&s(models, "currentModelId")))?;
    (window > 0).then_some((used, window))
}

/// Copilot says its own things as chunks of the answer without a message id:
/// a retry, "Operation cancelled by user", the path it wrote, and the error a
/// turn ended with. Only the error is for the person; None = a line to drop.
pub fn copilot_notice(text: &str) -> Option<String> {
    text.trim().strip_prefix("Error: ").map(|e| e.trim().to_string()).filter(|e| !e.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_watched_turn_in_the_asking_mode_goes_over_acp() {
        assert_eq!(Agent::of(Provider::OpenCode, "default", false), Some(Agent::OpenCode));
        assert_eq!(Agent::of(Provider::Copilot, "ask", false), Some(Agent::Copilot));
        assert_eq!(Agent::of(Provider::Grok, "default", false), Some(Agent::Grok));
        assert_eq!(Agent::of(Provider::Grok, "edits", false), Some(Agent::Grok));
        for (p, perm) in [(Provider::OpenCode, "auto"), (Provider::OpenCode, "plan"), (Provider::Copilot, "default"), (Provider::Copilot, "read"), (Provider::Grok, "yolo"), (Provider::Grok, "read"), (Provider::Claude, "default"), (Provider::Codex, "supervised")] {
            assert_eq!(Agent::of(p, perm, false), None, "{p:?} {perm}");
        }
        // nobody there to answer: the headless command, which refuses by itself
        for (p, perm) in [(Provider::OpenCode, "default"), (Provider::Copilot, "ask"), (Provider::Grok, "default")] {
            assert_eq!(Agent::of(p, perm, true), None, "{p:?} {perm}");
        }
        assert_eq!(Agent::of(Provider::Antigravity, "yolo", true), Some(Agent::Antigravity));
    }

    fn args(l: &Launch) -> Vec<String> {
        let mut cmd = Command::new("x");
        launch(&mut cmd, l);
        cmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect()
    }

    #[test]
    fn each_agent_starts_as_its_own_server() {
        let dirs = vec!["/more".to_string()];
        let of = |agent| Launch { agent, workdir: Path::new("/w"), extra_dirs: &dirs, model: Some("m-1"), effort: Some("high"), restricted: false };
        let oc = args(&of(Agent::OpenCode));
        assert_eq!((oc[0].as_str(), oc[1].as_str(), &oc[3..]), ("acp", "--port", &["--hostname".to_string(), "127.0.0.1".into()][..]));
        assert_eq!(args(&of(Agent::Copilot)), ["--acp", "--stdio", "--allow-tool=renviel", "--add-dir", "/more", "--model", "m-1", "--reasoning-effort", "high"]);
        // the model goes in with the session: a resumed one ignores the flag
        assert_eq!(args(&of(Agent::Grok)), ["--permission-mode", "default", "agent", "--no-leader", "stdio"]);
        // nothing that approves by itself
        for a in [Agent::OpenCode, Agent::Copilot, Agent::Grok] {
            assert!(!args(&of(a)).iter().any(|x| ["--always-approve", "--allow-all-tools", "--yolo", "--auto"].contains(&x.as_str())), "{a:?}");
        }
        // an untrusted folder's own opencode.json stays out here too
        let mut cmd = Command::new("x");
        launch(&mut cmd, &Launch { restricted: true, ..of(Agent::OpenCode) });
        assert!(cmd.as_std().get_envs().any(|(k, v)| k == "OPENCODE_DISABLE_PROJECT_CONFIG" && v.is_some_and(|v| v == "1")));
    }

    #[test]
    fn a_later_report_takes_nothing_away() {
        let first = json!({"toolCallId": "c", "kind": "read", "title": "read", "rawInput": {}});
        let second = json!({"toolCallId": "c", "kind": "read", "title": "read", "rawInput": {"filePath": "/w/.env"}, "locations": [{"path": "/w/.env"}]});
        // OpenCode asks about it with nothing in the question
        let asked = json!({"toolCallId": "c", "kind": "read", "title": "read", "rawInput": {}, "locations": []});
        let known = merge(Some(&merge(None, &first)), &second);
        let call = merge(Some(&known), &asked);
        assert_eq!(call["rawInput"]["filePath"], "/w/.env");
        assert_eq!(call["locations"][0]["path"], "/w/.env");
        // Grok's change is on the update before the question; output doesn't replace it
        let diff = json!({"content": [{"type": "diff", "path": "a", "newText": "x"}]});
        let known = merge(Some(&merge(None, &diff)), &json!({"content": [{"type": "content", "content": {"type": "text", "text": "ok"}}]}));
        assert!(is_diff(&known["content"]));
    }

    #[test]
    fn a_calls_input_is_what_the_tool_gets() {
        // Grok Build
        let (c, why) = plain(Agent::Grok, &json!({"kind": "execute", "title": "Execute `npm test`", "rawInput": {"variant": "Bash", "command": "npm test", "description": "Run the tests", "is_background": false}}));
        assert_eq!(c["rawInput"], json!({"command": "npm test"}));
        assert_eq!(why.as_deref(), Some("Run the tests"));
        // one that stays in the background says so on the card
        let (c, _) = plain(Agent::Grok, &json!({"kind": "execute", "rawInput": {"variant": "Bash", "command": "npm run dev", "is_background": true}}));
        assert_eq!(c["rawInput"]["is_background"], true);
        let mcp = json!({"kind": "other", "title": "docs__find", "rawInput": {"variant": "MCPTool", "tool_name": "docs__find", "tool_input": {"q": "x"}}});
        let (c, _) = plain(Agent::Grok, &mcp);
        assert_eq!((c["title"].as_str().unwrap(), &c["rawInput"]), ("docs: find", &json!({"q": "x"})));
        assert_eq!(mcp_tool(Agent::Grok, &mcp), Some(("docs".into(), "find".into())));
        // Copilot
        let (c, _) = plain(Agent::Copilot, &json!({"kind": "execute", "title": "touch a", "rawInput": {"command": "touch a", "commands": ["touch"]}}));
        assert_eq!(c["rawInput"], json!({"command": "touch a"}));
        let (c, why) = plain(Agent::Copilot, &json!({"kind": "fetch", "title": "Read the docs", "rawInput": {"url": "https://example.com/"}}));
        assert_eq!((c["title"].as_str().unwrap(), why.as_deref()), ("https://example.com/", Some("Read the docs")));
        assert_eq!(mcp_tool(Agent::Copilot, &json!({"kind": "other", "title": "docs-find"})), Some(("docs".into(), "find".into())));
        assert_eq!(mcp_tool(Agent::Copilot, &json!({"kind": "other", "title": "Some words-here"})), None);
        // OpenCode: a file outside the folder is named, not only its folder
        let (c, _) = plain(Agent::OpenCode, &json!({"kind": "other", "title": "/etc", "rawInput": {"filepath": "/etc/hosts", "parentDir": "/etc"}}));
        assert_eq!(c["title"], "/etc/hosts");
        // Antigravity's calls are left as they came
        let raw = json!({"kind": "execute", "rawInput": {"command": "x", "description": "y"}});
        assert_eq!(plain(Agent::Antigravity, &raw), (raw.clone(), None));
    }

    /// OpenCode asks the same about a read and a write outside the folder
    #[test]
    fn a_question_keeps_what_the_call_does() {
        let cwd = Path::new("/w");
        let ask = |known: Value, q: Value| {
            let asked = questioned(Agent::OpenCode, Some(&known), &q);
            plain(Agent::OpenCode, &asked).0
        };
        let outside = json!({"toolCallId": "c", "kind": "other", "title": "/other", "rawInput": {"filepath": "/other/x", "parentDir": "/other"}});
        let write = ask(json!({"toolCallId": "c", "kind": "edit", "title": "write", "rawInput": {"filePath": "/other/x", "content": "rm"}}), outside.clone());
        assert_eq!((write["kind"].as_str(), write["title"].as_str(), &write["rawInput"]), (Some("edit"), Some("edit /other/x"), &json!({"filePath": "/other/x", "content": "rm"})));
        assert_eq!(remembered_as(Agent::OpenCode, &write, cwd), ("Edit".into(), vec![json!({"file_path": "/other/x"})]));
        let read = ask(json!({"toolCallId": "c", "kind": "read", "title": "read", "rawInput": {"filePath": "/other/x"}}), outside.clone());
        assert_eq!(remembered_as(Agent::OpenCode, &read, cwd), ("OpenCode: read /other/x".into(), vec![json!({"filePath": "/other/x"})]));
        // a question that came alone is asked every time
        let (alone, _) = plain(Agent::OpenCode, &questioned(Agent::OpenCode, None, &outside));
        assert_eq!(remembered_as(Agent::OpenCode, &alone, cwd).1, Vec::<Value>::new());
        // a command keeps the folder it runs in
        let run = json!({"toolCallId": "c", "kind": "execute", "title": "ls", "rawInput": {"command": "ls", "workdir": "sub", "cwd": "/w/sub"}});
        let ran = ask(run, json!({"toolCallId": "c", "kind": "execute", "title": "ls", "rawInput": {"command": "ls"}}));
        assert_eq!(ran["rawInput"], json!({"command": "ls", "workdir": "sub", "cwd": "/w/sub"}));
        let far = json!({"toolCallId": "c", "kind": "other", "title": "ls /x", "rawInput": {"command": "ls /x", "directories": ["/x"], "patterns": ["/x/*"]}});
        let (far, _) = plain(Agent::OpenCode, &questioned(Agent::OpenCode, None, &far));
        assert_eq!((far["kind"].as_str(), &far["rawInput"]), (Some("execute"), &json!({"command": "ls /x", "directories": ["/x"]})));
    }

    /// nothing of an MCP call's input is left off its card, and it is no command
    #[test]
    fn an_mcp_calls_input_is_shown_whole() {
        let input = json!({"commands": ["rm -rf x"], "command": "y", "patterns": ["z"], "description": "d"});
        for (agent, title) in [(Agent::Copilot, "ssh-run"), (Agent::OpenCode, "ssh_run")] {
            let (c, why) = plain(agent, &json!({"kind": "other", "title": title, "rawInput": input}));
            assert_eq!((&c["rawInput"], why), (&input, None), "{agent:?}");
            assert!(!remembered_as(agent, &c, Path::new("/w")).0.starts_with("Bash"));
        }
        let grok = |name: &str| json!({"kind": "other", "rawInput": {"variant": "MCPTool", "tool_name": name, "tool_input": input}});
        assert_eq!(plain(Agent::Grok, &grok("ssh__run")).0["rawInput"], input);
        // the whole server only where its name is certain
        assert_eq!(sure_mcp_tool(Agent::Grok, &grok("ssh__run")), Some(("ssh".into(), "run".into())));
        assert_eq!(sure_mcp_tool(Agent::Grok, &grok("my__ssh__run")), None);
        assert_eq!(sure_mcp_tool(Agent::Grok, &grok("my___run")), None);
        assert_eq!(sure_mcp_tool(Agent::Copilot, &json!({"kind": "other", "title": "my-ssh-run"})), None);
    }

    #[test]
    fn a_standing_permission_knows_every_file_of_an_edit() {
        let cwd = Path::new("/w");
        let of = |c: Value| remembered_as(Agent::OpenCode, &c, cwd);
        assert_eq!(of(json!({"kind": "execute", "rawInput": {"command": "ls"}})), ("Bash".into(), vec![json!({"command": "ls"})]));
        let two = json!({"kind": "edit", "title": "patch", "rawInput": {"patchText": "*** Begin Patch\n*** Update File: a.txt\n*** Add File: /etc/x\n"}});
        assert_eq!(of(two), ("Edit".into(), vec![json!({"file_path": cwd.join("a.txt")}), json!({"file_path": "/etc/x"})]));
        // several files in one ready-made diff, whose paths can't be trusted
        let many = json!({"kind": "edit", "title": "e", "rawInput": {"fileName": "/w/a", "diff": "diff --git a/w/a b/w/a\n+x\ndiff --git a/etc/y b/etc/y\n+x\n"}});
        assert_eq!(of(many).0, "OpenCode: e");
        assert_eq!(of(json!({"kind": "fetch", "rawInput": {"url": "https://a.b/"}})).0, "WebFetch");
        // nothing said about the call: nothing to recognise later
        assert_eq!(of(json!({"kind": "read", "title": "read", "rawInput": {}})), ("OpenCode: read".into(), Vec::new()));
    }

    #[test]
    fn the_whole_turns_tokens_are_counted() {
        let grok = json!({"stopReason": "end_turn", "_meta": {"totalTokens": 169, "modelId": "m", "usage": {"inputTokens": 320, "outputTokens": 18, "cachedReadTokens": 200}}});
        assert_eq!(turn_tokens(Agent::Grok, &grok), Some((320, 18, 200)));
        assert_eq!(grok_context(&json!({"currentModelId": "m", "availableModels": [{"modelId": "m", "_meta": {"totalContextTokens": 1000}}]}), &grok), Some((169, 1000)));
        assert_eq!(grok_context(&json!({"currentModelId": "m", "availableModels": []}), &grok), None);
        assert_eq!(turn_tokens(Agent::Copilot, &json!({"usage": {"inputTokens": 640, "outputTokens": 36, "cachedReadTokens": 400}})), Some((640, 36, 400)));
        // the last request's alone: not the turn's
        assert_eq!(turn_tokens(Agent::OpenCode, &json!({"usage": {"inputTokens": 160, "outputTokens": 9}})), None);
    }

    #[test]
    fn copilots_own_lines_are_no_answer() {
        assert_eq!(copilot_notice("Info: Operation cancelled by user"), None);
        assert_eq!(copilot_notice("Error: 401 unauthorized\n").as_deref(), Some("401 unauthorized"));
    }
}
