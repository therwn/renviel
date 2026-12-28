//! Pi (pi.dev, Earendil Works; the `pi` CLI of `@earendil-works/pi-coding-agent`, MIT).
//!
//! What is known, and how. Probed 2026-11-26 on 1.6.1 (macOS arm64): the real binary against
//! `scripts/fake-chat.py`, a loopback OpenAI-compatible server set up as a provider in the
//! profile's `models.json` (never a real account); the rest is read from its docs
//! (packages/coding-agent/docs in github.com/earendil-works/pi).
//! * A turn is `pi --mode json [--session <id>] [--model <m>] [--thinking <t>] -- <prompt>` in the
//!   session's folder with stdin closed (or a long prompt's file): with stdin open pi waits for it (piped input is put in
//!   front of the first prompt). The first line is the session header (`{"type":"session","id"}`);
//!   `--session <id>` continues it (the probe's second turn carried the first one's messages).
//! * The stream is JSONL: `message_update` holds deltas (`text_delta`, `thinking_delta`,
//!   `toolcall_*`), `message_end` the authoritative message with its `usage` (`input` without the
//!   cache, `cacheRead`, `cacheWrite`, `output`, `cost.total` in dollars) and `stopReason`;
//!   `tool_execution_start|end` the tool calls with their ids, `agent_end` one low-level run
//!   (`willRetry`), `agent_settled` the end of everything.
//! * Errors don't change the exit status: a failed request ends with `stopReason: "error"` and
//!   `errorMessage`, pi retries it (`auto_retry_start`, 3 attempts) and the run that will not be
//!   retried has `willRetry: false` (probed with the server down). That one is the turn's error.
//! * No approvals: pi runs every tool it declares ("it does not ask for approval before every
//!   tool call"). Renviel's "read" = only `read,grep,find,ls` and no MCP servers.
//! * Logins live in `$PI_CODING_AGENT_DIR/auth.json` (keyed by pi's provider id), which pi writes
//!   as `{}` before anyone signs in, so its presence proves nothing (`account_hint`).
//! * Project trust: print/JSON mode can't ask, and skips a folder's `.pi` resources unless told;
//!   Renviel's folder trust tells it (`--no-approve` / `--approve`: a folder's extensions are code).

use crate::engine::{classify_error, one_line, tool_detail};
use crate::model::StreamEvent;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

/// `pi --thinking` levels, lowest to highest (pi clamps one a model can't do).
pub const THINKING: [&str; 7] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/// The tools a read-only turn declares: none of them writes or runs anything.
pub const READ_TOOLS: &str = "read,grep,find,ls";

/// A pi session id as its header prints it (a UUID); anything else starts a new session (it
/// ends up in an argument list, where a leading `-` would be a flag).
fn session_id(id: Option<&str>) -> Option<&str> {
    id.filter(|i| {
        !i.is_empty()
            && i.len() <= 100
            && i.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
            && i.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    })
}

/// A model as `--model` takes it (`provider/id`, an optional `:<thinking>`); nothing that could
/// read as a flag.
fn model_arg(m: Option<&str>) -> Option<&str> {
    m.map(str::trim).filter(|m| !m.is_empty() && !m.starts_with('-') && !m.chars().any(char::is_whitespace))
}

/// The arguments after the binary. `perm`: "all" or "read". `restricted`: the folder holds pi
/// project files and isn't trusted (folder_trust.rs): `--no-approve` drops them; otherwise
/// `--approve` loads them, as the person's own trust decision would.
pub fn exec_args(cli_session: Option<&str>, model: Option<&str>, effort: Option<&str>, perm: &str, restricted: bool, prompt: Option<&str>) -> Vec<String> {
    let trust = if restricted { "--no-approve" } else { "--approve" };
    let mut a: Vec<String> = ["--mode", "json", trust].map(String::from).to_vec();
    if let Some(id) = session_id(cli_session) {
        a.extend(["--session".to_string(), id.to_string()]);
    }
    if let Some(m) = model_arg(model) {
        a.extend(["--model".to_string(), m.to_string()]);
    }
    if let Some(t) = effort.map(str::to_ascii_lowercase).filter(|t| THINKING.contains(&t.as_str())) {
        a.extend(["--thinking".to_string(), t]);
    }
    if perm == "read" {
        a.extend(["--tools", READ_TOOLS, "--no-mcp"].map(String::from));
    }
    // the prompt may begin with `-`; none: it comes on stdin (prompt_input.rs)
    a.push("--".to_string());
    a.extend(prompt.map(str::to_string));
    a
}

/// A unique id per model request: pi's `responseId` repeats across requests on some providers
/// (the probe's server sent the same one twice), and the runner merges equal ids.
fn next_request_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    format!("pi-{}", SEQ.fetch_add(1, Ordering::Relaxed))
}

fn str_of<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

/// One JSONL line → events.
pub fn parse(v: &Value) -> Vec<StreamEvent> {
    match str_of(v, "type") {
        "session" => match session_id(v.get("id").and_then(Value::as_str)) {
            Some(id) => vec![StreamEvent::SessionStarted { cli_session_id: id.to_string() }],
            None => vec![],
        },
        "message_update" => {
            let e = v.get("assistantMessageEvent").unwrap_or(&Value::Null);
            let delta = str_of(e, "delta");
            match str_of(e, "type") {
                "text_delta" if !delta.is_empty() => vec![StreamEvent::TextDelta { text: delta.to_string() }],
                "thinking_delta" if !delta.is_empty() => vec![StreamEvent::ReasoningDelta { text: delta.to_string() }],
                _ => vec![],
            }
        }
        "message_end" => message_end(v.get("message").unwrap_or(&Value::Null)),
        "tool_execution_start" => {
            let id = str_of(v, "toolCallId");
            if id.is_empty() {
                return vec![];
            }
            let args = v.get("args").cloned().unwrap_or(Value::Null);
            let (name, detail, body) = tool_row(str_of(v, "toolName"), &args);
            vec![StreamEvent::ToolStart { id: id.to_string(), name, detail, body }]
        }
        "tool_execution_end" => {
            let id = str_of(v, "toolCallId");
            if id.is_empty() {
                return vec![];
            }
            let result = v.get("result").unwrap_or(&Value::Null);
            let text: String = result
                .get("content")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter(|b| str_of(b, "type") == "text")
                .map(|b| str_of(b, "text"))
                .collect();
            vec![StreamEvent::ToolEnd {
                id: id.to_string(),
                ok: v.get("isError").and_then(Value::as_bool) != Some(true),
                output: (!text.is_empty()).then_some(text),
                exit_code: result.pointer("/structuredContent/exit_code").and_then(Value::as_i64),
                duration_ms: v.get("durationMs").and_then(Value::as_u64),
            }]
        }
        "compaction_start" => vec![StreamEvent::coded_info("Pi is compacting the conversation to fit the model's context.", json!({"code": "compacting"}))],
        // the run that won't be retried: its last answer says how the turn ended
        "agent_end" if v.get("willRetry").and_then(Value::as_bool) != Some(true) => {
            let last = v
                .get("messages")
                .and_then(Value::as_array)
                .and_then(|m| m.iter().rev().find(|m| str_of(m, "role") == "assistant"));
            match last.map(|m| (str_of(m, "stopReason"), m)) {
                Some(("error", m)) => {
                    let msg = str_of(m, "errorMessage").trim();
                    vec![classify_error(if msg.is_empty() { "The model's request failed and Pi gave no details.".into() } else { msg.to_string() })]
                }
                // a person pressed Stop: the runner knows
                Some(("aborted", _)) => vec![],
                Some(("length", _)) => vec![
                    StreamEvent::coded_info("The answer reached the model's output limit and was cut off.", json!({"code": "cut_off"})),
                    StreamEvent::Done { ok: true },
                ],
                _ => vec![StreamEvent::Done { ok: true }],
            }
        }
        _ => vec![],
    }
}

/// A finished message: an assistant's answer text (the runner drops it after its deltas) and
/// the request's usage and cost.
fn message_end(m: &Value) -> Vec<StreamEvent> {
    if str_of(m, "role") != "assistant" {
        return vec![];
    }
    let mut out = Vec::new();
    let text: String = m
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|b| str_of(b, "type") == "text")
        .map(|b| str_of(b, "text"))
        .collect();
    if !text.trim().is_empty() {
        out.push(StreamEvent::Text { text });
    }
    if let Some(u) = m.get("usage") {
        let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
        let (input, output) = (n("input"), n("output"));
        // an error answer reports nothing used
        if input + output > 0 {
            let id = next_request_id();
            let cached = n("cacheRead");
            out.push(StreamEvent::Usage { id: Some(id.clone()), input: input + cached + n("cacheWrite"), output, cached, turn: false });
            if let Some(usd) = u.pointer("/cost/total").and_then(Value::as_f64).filter(|c| *c > 0.0) {
                out.push(StreamEvent::Cost { id: Some(id), usd, running: false, listed: true });
            }
        }
    }
    out
}

/// A tool call as the chat's rows know them (`Bash`, `Read`, `Write`, `Edit`, `Grep`, `Glob`).
fn tool_row(name: &str, args: &Value) -> (String, String, Option<String>) {
    let f = |k: &str| str_of(args, k).to_string();
    let clip = |s: &str| (!s.is_empty()).then(|| s.chars().take(20_000).collect::<String>());
    match name {
        "bash" | "powershell" => ("Bash".into(), f("command"), None),
        "read" => ("Read".into(), f("path"), None),
        "write" => ("Write".into(), f("path"), clip(str_of(args, "content"))),
        "edit" => {
            // `edits: [{oldText, newText}]`, or one pair at the top
            let pairs: Vec<(String, String)> = match args.get("edits").and_then(Value::as_array) {
                Some(list) => list.iter().map(|e| (str_of(e, "oldText").to_string(), str_of(e, "newText").to_string())).collect(),
                None => vec![(f("oldText"), f("newText"))],
            };
            let body: String = pairs
                .iter()
                .filter(|(o, n)| !o.is_empty() || !n.is_empty())
                .map(|(o, n)| {
                    let mut b = String::new();
                    for l in o.lines() {
                        b.push_str(&format!("-{l}\n"));
                    }
                    for l in n.lines() {
                        b.push_str(&format!("+{l}\n"));
                    }
                    b
                })
                .collect();
            ("Edit".into(), f("path"), clip(&body))
        }
        "grep" => ("Grep".into(), f("pattern"), None),
        "find" => ("Glob".into(), f("pattern"), None),
        "ls" => ("Read".into(), f("path"), None),
        _ => {
            let d = ["command", "path", "pattern", "query", "url"].iter().map(|k| str_of(args, k)).find(|s| !s.is_empty());
            (name.to_string(), one_line(&d.map(str::to_string).unwrap_or_else(|| tool_detail(args)), 160), None)
        }
    }
}

/// `pi --list-models` (probed on 1.6.1): a header line, then `provider  model  context  max-out
/// thinking  images` columns (`128K`, `1M`, `yes`/`no`). The slug is `provider/model`, what
/// `--model` takes; a model that thinks gets pi's levels. Nothing signed in: a warning, no rows.
pub fn parse_models(out: &str) -> Vec<crate::model::ModelInfo> {
    let size = |t: &str| -> Option<u64> {
        let t = t.trim().to_ascii_uppercase();
        let (n, mul) = match t.chars().last()? {
            'K' => (&t[..t.len() - 1], 1_000.0),
            'M' => (&t[..t.len() - 1], 1_000_000.0),
            _ => (t.as_str(), 1.0),
        };
        n.parse::<f64>().ok().map(|v| (v * mul).round() as u64).filter(|v| *v > 0)
    };
    let mut lines = out.lines().map(crate::strip_ansi).filter(|l| !l.trim().is_empty());
    let Some(head) = lines.next() else { return vec![] };
    let cols: Vec<String> = head.split_whitespace().map(str::to_ascii_lowercase).collect();
    if cols.first().map(String::as_str) != Some("provider") || cols.get(1).map(String::as_str) != Some("model") {
        return vec![];
    }
    let at = |name: &str| cols.iter().position(|c| c == name);
    let (ctx, think) = (at("context"), at("thinking"));
    lines
        .filter_map(|l| {
            let f: Vec<&str> = l.split_whitespace().collect();
            let (prov, model) = (*f.first()?, *f.get(1)?);
            let slug = format!("{prov}/{model}");
            model_arg(Some(&slug))?;
            let thinks = think.and_then(|i| f.get(i)).is_some_and(|v| v.eq_ignore_ascii_case("yes"));
            Some(crate::model::ModelInfo {
                slug,
                display_name: format!("{model} · {prov}"),
                description: String::new(),
                efforts: if thinks { THINKING.iter().map(|t| t.to_string()).collect() } else { vec![] },
                default_effort: None,
                context_window: ctx.and_then(|i| f.get(i)).and_then(|t| size(t)),
                max_context_window: None,
                cli_default: false,
                persistent: false,
            })
        })
        .collect()
}

/// The record of the MCP servers Renviel put in the account's `mcp.json` (their names), so the
/// next sync replaces only those.
const MCP_NAMES: &str = "renviel-mcp-names.json";

/// Puts Settings' MCP servers (`servers`: name → `{command, args, env}`) into
/// `<home>/mcp.json` next to the account's own: the names Renviel wrote last time are replaced,
/// every other entry stays as it is. Nothing configured and nothing written before: no file.
pub fn sync_mcp(home: &Path, servers: &Value) {
    let path = home.join("mcp.json");
    let names_path = home.join(MCP_NAMES);
    let before: Vec<String> = std::fs::read_to_string(&names_path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let ours = servers.as_object().cloned().unwrap_or_default();
    if ours.is_empty() && before.is_empty() {
        return;
    }
    let mut doc: Value = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| serde_json::json!({}));
    if !doc.is_object() {
        // not ours to repair: leave the file alone
        return;
    }
    let list = doc.as_object_mut().unwrap().entry("mcpServers").or_insert_with(|| serde_json::json!({}));
    let Some(list) = list.as_object_mut() else { return };
    for n in &before {
        list.remove(n);
    }
    for (n, s) in &ours {
        list.insert(n.clone(), s.clone());
    }
    let names: Vec<&String> = ours.keys().collect();
    let _ = std::fs::create_dir_all(home);
    // the env values can be secrets: the files are the account's alone
    if crate::store::write_private(&path, &serde_json::to_vec_pretty(&doc).unwrap_or_default()).is_ok() {
        if names.is_empty() {
            let _ = std::fs::remove_file(&names_path);
        } else {
            let _ = crate::store::write_private(&names_path, serde_json::to_string(&names).unwrap_or_default().as_bytes());
        }
    }
}

/// The services an account is signed in to, from `<home>/auth.json` (`{"<provider>": {"type":
/// "oauth"|"api_key", …}}`), as names a person knows; None while it holds none.
pub fn account_hint(home: &Path) -> Option<String> {
    let text = std::fs::read_to_string(home.join("auth.json")).ok()?;
    let v: Value = serde_json::from_str(&text).ok()?;
    let mut names: Vec<String> = v
        .as_object()?
        .iter()
        .filter(|(_, c)| c.is_object())
        .map(|(id, _)| service_name(id))
        .collect();
    names.sort();
    names.dedup();
    if names.is_empty() {
        return None;
    }
    Some(names.join(", "))
}

/// A flat-rate coding plan's key: for a person's own turns only (see
/// `main::interactive_only`; OpenCode Go's vendor allows more).
pub fn holds_coding_plan(home: &Path) -> bool {
    let v: Option<Value> = std::fs::read_to_string(home.join("auth.json")).ok().and_then(|t| serde_json::from_str(&t).ok());
    v.as_ref().and_then(Value::as_object).is_some_and(|m| m.keys().any(|id| id != "opencode-go" && coding_plan(id)))
}

/// Pi's own ids of flat-rate plans (its docs/subscriptions.md: `zai` is the
/// GLM Coding Plan here, not Z.ai's API as in OpenCode; `kimi-coding` a Kimi
/// Code membership)
pub fn coding_plan(id: &str) -> bool {
    crate::model::opencode_plan_id(id) || matches!(id, "zai" | "zai-coding-cn" | "kimi-coding")
}

/// "oauth" when the account holds a service signed in with an account (a subscription),
/// "apikey" when it holds only API keys (billed per token), None when it holds nothing.
pub fn auth_kind(home: &Path) -> Option<&'static str> {
    let text = std::fs::read_to_string(home.join("auth.json")).ok()?;
    let v: Value = serde_json::from_str(&text).ok()?;
    let kinds: Vec<&str> = v.as_object()?.values().filter_map(|c| c.get("type").and_then(Value::as_str)).collect();
    if kinds.contains(&"oauth") {
        Some("oauth")
    } else if !kinds.is_empty() {
        Some("apikey")
    } else {
        None
    }
}

/// pi's provider id → the service's name (pi's own list; others as they are).
fn service_name(id: &str) -> String {
    match id {
        "anthropic" => "Anthropic",
        "openai-codex" => "ChatGPT",
        "openai" => "OpenAI",
        "github-copilot" => "GitHub Copilot",
        "openrouter" => "OpenRouter",
        "xai" => "xAI",
        "google" => "Google Gemini",
        "google-vertex" => "Vertex AI",
        "kimi-coding" => "Kimi",
        "meta" => "Meta",
        "radius" => "Radius",
        "deepseek" => "DeepSeek",
        "mistral" => "Mistral",
        "zai" => "Z.ai",
        "zai-coding-cn" => "Z.AI Coding CN",
        "opencode" => "OpenCode Zen",
        "opencode-go" => "OpenCode Go",
        "amazon-bedrock" => "Amazon Bedrock",
        "azure" => "Azure OpenAI",
        other => return other.to_string(),
    }
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn events(fixture: &str) -> Vec<StreamEvent> {
        fixture.lines().filter(|l| !l.trim().is_empty()).flat_map(|l| parse(&serde_json::from_str(l).unwrap())).collect()
    }

    #[test]
    fn a_turn_with_a_tool_call_from_pi_1_6_1() {
        let ev = events(include_str!("../tests/pi/turn-ok.jsonl"));
        assert!(matches!(&ev[0], StreamEvent::SessionStarted { cli_session_id } if cli_session_id == "01a2191d-45b2-737c-92a4-c235efec2e1d"));
        let start = ev.iter().find_map(|e| match e {
            StreamEvent::ToolStart { id, name, detail, .. } => Some((id.clone(), name.clone(), detail.clone())),
            _ => None,
        });
        assert_eq!(start, Some(("call_1795717678569".into(), "Bash".into(), "echo hi-from-pi".into())));
        assert!(ev.iter().any(|e| matches!(e, StreamEvent::ToolEnd { id, ok: true, output: Some(o), exit_code: Some(0), duration_ms: Some(5) } if id == "call_1795717678569" && o == "hi-from-pi\n")));
        let streamed: String = ev.iter().filter_map(|e| if let StreamEvent::TextDelta { text } = e { Some(text.as_str()) } else { None }).collect();
        assert_eq!(streamed, "All done: the tool said hello.");
        assert!(ev.iter().any(|e| matches!(e, StreamEvent::Text { text } if text == "All done: the tool said hello.")));
        // two model requests, each its own usage line
        let usage: Vec<(u64, u64)> = ev.iter().filter_map(|e| if let StreamEvent::Usage { input, output, .. } = e { Some((*input, *output)) } else { None }).collect();
        assert_eq!(usage, vec![(120, 18), (160, 9)]);
        assert!(matches!(ev.last(), Some(StreamEvent::Done { ok: true })));
        assert!(!ev.iter().any(|e| matches!(e, StreamEvent::Error { .. })));
    }

    #[test]
    fn a_failed_turn_says_its_error_once_after_the_retries() {
        let ev = events(include_str!("../tests/pi/turn-error.jsonl"));
        let errors: Vec<&StreamEvent> = ev.iter().filter(|e| matches!(e, StreamEvent::Error { .. } | StreamEvent::UsageLimit { .. })).collect();
        assert_eq!(errors.len(), 1, "{ev:?}");
        assert!(matches!(errors[0], StreamEvent::Error { message } if message.contains("ECONNREFUSED")));
        assert!(!ev.iter().any(|e| matches!(e, StreamEvent::Done { .. })));
        assert!(!ev.iter().any(|e| matches!(e, StreamEvent::Usage { .. })), "a failed request used nothing");
    }

    #[test]
    fn the_arguments_of_a_turn() {
        let a = exec_args(None, Some("openai-codex/gpt-6"), Some("High"), "all", false, Some("-fix it"));
        assert_eq!(a, vec!["--mode", "json", "--approve", "--model", "openai-codex/gpt-6", "--thinking", "high", "--", "-fix it"]);
        let r = exec_args(Some("01a2191d-45b2-737c-92a4-c235efec2e1d"), None, Some("ultra"), "read", true, Some("look"));
        assert_eq!(r, vec!["--mode", "json", "--no-approve", "--session", "01a2191d-45b2-737c-92a4-c235efec2e1d", "--tools", "read,grep,find,ls", "--no-mcp", "--", "look"]);
        // nothing that reads as a flag reaches an option
        let bad = exec_args(Some("--fork"), Some("--model x"), None, "all", true, Some("p"));
        assert_eq!(bad, vec!["--mode", "json", "--no-approve", "--", "p"]);
    }

    #[test]
    fn edits_and_writes_show_what_they_change() {
        let (n, d, b) = tool_row("edit", &serde_json::json!({"path": "a.ts", "edits": [{"oldText": "x = 1", "newText": "x = 2"}]}));
        assert_eq!((n.as_str(), d.as_str(), b.as_deref()), ("Edit", "a.ts", Some("-x = 1\n+x = 2\n")));
        let (n, d, b) = tool_row("write", &serde_json::json!({"path": "b.md", "content": "hi"}));
        assert_eq!((n.as_str(), d.as_str(), b.as_deref()), ("Write", "b.md", Some("hi")));
        assert_eq!(tool_row("find", &serde_json::json!({"pattern": "*.rs"})).0, "Glob");
    }

    #[test]
    fn the_model_list_of_pi_1_6_1() {
        let out = "provider  model       context  max-out  thinking  images\nfake      fake-model  128K     16.4K    no        no\nopenai-codex  gpt-6  1M  128K  yes  yes\n";
        let m = parse_models(out);
        assert_eq!(m.iter().map(|x| x.slug.as_str()).collect::<Vec<_>>(), vec!["fake/fake-model", "openai-codex/gpt-6"]);
        assert_eq!(m[0].context_window, Some(128_000));
        assert!(m[0].efforts.is_empty());
        assert_eq!(m[1].context_window, Some(1_000_000));
        assert_eq!(m[1].efforts.len(), 7);
        // nothing signed in: pi's warning, no rows
        assert!(parse_models("Warning: No models available. Use /login to log into a provider via OAuth or API key. See:\n  docs/providers.md\n").is_empty());
    }

    #[test]
    fn renviel_replaces_only_the_mcp_servers_it_added() {
        let home = std::env::temp_dir().join(format!("rv-pi-mcp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        // nothing configured, nothing before: no file
        sync_mcp(&home, &serde_json::json!({}));
        assert!(!home.join("mcp.json").exists());
        std::fs::write(home.join("mcp.json"), r#"{"mcpServers":{"radius":{"url":"https://r"}},"autoEnableCodemode":false}"#).unwrap();
        sync_mcp(&home, &serde_json::json!({"gh": {"command": "gh-mcp", "env": {"T": "secret"}}}));
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(home.join("mcp.json")).unwrap()).unwrap();
        assert_eq!(doc["mcpServers"]["radius"]["url"], "https://r");
        assert_eq!(doc["mcpServers"]["gh"]["command"], "gh-mcp");
        assert_eq!(doc["autoEnableCodemode"], false);
        // the server removed in Settings goes, with its secret; the account's own stays
        sync_mcp(&home, &serde_json::json!({}));
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(home.join("mcp.json")).unwrap()).unwrap();
        assert!(doc["mcpServers"].get("gh").is_none());
        assert_eq!(doc["mcpServers"]["radius"]["url"], "https://r");
        assert!(!home.join(MCP_NAMES).exists());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn the_account_label_is_the_services_it_holds() {
        let home = std::env::temp_dir().join(format!("rv-pi-auth-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("auth.json"), "{}").unwrap();
        assert_eq!(account_hint(&home), None, "pi writes {{}} before any sign-in");
        std::fs::write(home.join("auth.json"), r#"{"openai-codex":{"type":"oauth"},"openrouter":{"type":"api_key","key":"x"}}"#).unwrap();
        assert_eq!(account_hint(&home).as_deref(), Some("ChatGPT, OpenRouter"));
        assert_eq!(auth_kind(&home), Some("oauth"));
        std::fs::write(home.join("auth.json"), r#"{"openrouter":{"type":"api_key","key":"x"}}"#).unwrap();
        assert_eq!(auth_kind(&home), Some("apikey"));
        let _ = std::fs::remove_dir_all(&home);
    }
}
