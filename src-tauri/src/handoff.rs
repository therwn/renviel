//! Handoff note for the next agent after a provider/account switch (and the
//! seed of a fork, an import, a retry or Renviel's own compaction).
//! Deterministic, no LLM call. It is sent INLINE, prepended to the user's
//! next message — the agent never has to read a file.
//!
//! Rules: only facts the next agent can act on, plain wording, and as little
//! lost as a budget allows (~6k chars ≈ 1.5k tokens, sent once per switch;
//! it was 1.8k until 2026-10-22, when a switch lost too much): the
//! task with its line breaks, every later request, what the agents answered
//! along the way, the files and how they changed, the commands and how they
//! ended, the last failure's output, what is left on the plan, the last
//! reply. The files themselves hold the work, so the note points at them
//! instead of replaying the transcript. Over budget the least important
//! section shrinks first; the end of the note never does.

use crate::model::{ChatMsg, PlanItem, Provider, Session};

const BUDGET: usize = 6000;
const TASK_CHARS: usize = 2000;
const REQUEST_CHARS: usize = 500;
const REPLY_CHARS: usize = 1500;
const EARLIER_REPLY_CHARS: usize = 300;
const STOP_CHARS: usize = 400;
const FAILURE_CHARS: usize = 800;
const MAX_FILES: usize = 40;
const MAX_COMMANDS: usize = 8;
const MAX_EARLIER_REPLIES: usize = 6;
const MAX_PLAN: usize = 12;

pub fn provider_name(p: Provider) -> &'static str {
    match p {
        Provider::Codex => "Codex",
        Provider::Claude => "Claude",
        Provider::OpenCode => "OpenCode",
        Provider::Copilot => "Copilot",
        Provider::Grok => "Grok Build",
        Provider::Pi => "Pi",
        Provider::Antigravity => "Antigravity",
    }
}

/// one line, whitespace collapsed, cut at a word boundary
pub(crate) fn clip(s: &str, n: usize) -> String {
    let flat = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= n {
        return flat;
    }
    let cut: String = flat.chars().take(n).collect();
    let cut = match cut.rfind(' ') {
        Some(i) if i > n / 2 => cut[..i].to_string(),
        _ => cut,
    };
    format!("{cut}…")
}

/// A block with its line breaks (a task's list of requirements, a reply's
/// paragraphs): control characters out, trailing spaces trimmed, runs of
/// blank lines folded to one, cut at a line or word boundary.
pub(crate) fn clip_block(s: &str, n: usize) -> String {
    let mut lines: Vec<String> = Vec::new();
    for raw in s.lines() {
        let line: String = raw.chars().map(|c| if c.is_control() && c != '\t' { ' ' } else { c }).collect();
        let line = line.trim_end();
        if line.trim().is_empty() {
            if lines.last().is_some_and(|l| !l.is_empty()) {
                lines.push(String::new());
            }
        } else {
            lines.push(line.to_string());
        }
    }
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    let text = lines.join("\n");
    if text.chars().count() <= n {
        return text;
    }
    let cut: String = text.chars().take(n).collect();
    let at = cut.rfind('\n').filter(|&i| i > n / 2).or_else(|| cut.rfind(' ').filter(|&i| i > n / 2));
    let cut = match at {
        Some(i) => cut[..i].trim_end().to_string(),
        None => cut,
    };
    format!("{cut}…")
}

/// The end of a command's output, from a line start: where a failure says
/// what went wrong. Colours and control characters out, fences defused (the
/// note puts it in one).
fn output_tail(s: &str, n: usize) -> String {
    let clean: String = crate::strip_ansi(s)
        .chars()
        .map(|c| if c.is_control() && c != '\n' && c != '\t' { ' ' } else { c })
        .collect::<String>()
        .replace("```", "'''");
    let clean = clean.trim();
    let len = clean.chars().count();
    if len <= n {
        return clean.to_string();
    }
    let end: String = clean.chars().skip(len - n).collect();
    let end = match end.find('\n') {
        Some(i) if i < end.len() / 2 => &end[i + 1..],
        _ => end.as_str(),
    };
    format!("…\n{end}")
}

/// One file's change folded into the list, the way the Changes panel folds
/// turns: added then edited stays new, added then deleted drops out (it never
/// existed before the session), deleted then added again is an edit.
fn fold_change(out: &mut Vec<(String, Option<&'static str>)>, path: &str, status: &str) {
    let path = path.trim();
    if path.is_empty() {
        return;
    }
    let now = match status {
        "A" => Some("new"),
        "D" => Some("deleted"),
        _ => None,
    };
    let Some(i) = out.iter().position(|(p, _)| p == path) else {
        out.push((path.to_string(), now));
        return;
    };
    match (out[i].1, now) {
        (Some("new"), Some("deleted")) => {
            out.remove(i);
        }
        (Some("new"), _) => {}
        (Some("deleted"), Some("new")) => out[i].1 = None,
        _ => out[i].1 = now,
    }
}

/// Files the session changed and how ("new", "deleted", else edited):
/// checkpoint diffs first (exact, provider independent), else paths named
/// by file-writing tool events, without how.
pub(crate) fn changed_files(msgs: &[ChatMsg]) -> Vec<(String, Option<&'static str>)> {
    let mut out: Vec<(String, Option<&'static str>)> = Vec::new();
    let mut any_meta = false;
    for m in msgs {
        if let Some(t) = &m.turn {
            // an extra folder left out of a turn's checkpoints (or the session
            // folder's own gap, recorded the same way) says nothing of the files
            if t.pre.is_some() || t.extra.iter().any(|e| e.skipped.is_none()) {
                any_meta = true;
            }
            if !t.reverted {
                for f in &t.files {
                    fold_change(&mut out, &f.path, &f.status);
                }
                // the session's extra folders: absolute, their names would
                // collide with the session folder's
                for e in t.extra.iter().filter(|e| !e.reverted) {
                    for f in &e.files {
                        fold_change(&mut out, &e.workdir.join(&f.path).to_string_lossy(), &f.status);
                    }
                }
            }
        }
    }
    if !any_meta {
        for m in msgs.iter().filter(|m| m.role == "tool") {
            let writes = matches!(
                m.kind.as_str(),
                "file_change" | "Write" | "Edit" | "MultiEdit" | "NotebookEdit" | "write" | "edit" | "patch"
            );
            // Grok's own rows: its input as JSON
            let grok = match m.kind.as_str() {
                "Delete" => Some(("path", "D")),
                "search_replace" => Some(("file_path", "M")),
                _ => None,
            };
            if let Some((key, status)) = grok {
                if let Some(path) = input_field(&m.text, key) {
                    fold_change(&mut out, &path, status);
                }
                continue;
            }
            if !writes {
                continue;
            }
            for frag in m.text.split(", ") {
                let path = frag.split_once(": ").map(|(_, p)| p).unwrap_or(frag).trim();
                if (path.contains('/') || path.contains('.')) && !out.iter().any(|(p, _)| p == path) {
                    out.push((path.to_string(), None));
                }
            }
        }
    }
    out
}

/// The script inside a shell wrapper, as the agent wrote it: Codex reports
/// `/bin/zsh -lc "printf 'x\\n' > a"`, whose wrapper and escaping used up the
/// command's room in the note. Anything else is returned unchanged.
fn unwrap_shell(cmd: &str) -> String {
    let t = cmd.trim();
    let mut parts = t.splitn(3, char::is_whitespace);
    let (Some(shell), Some(flag), Some(rest)) = (parts.next(), parts.next(), parts.next()) else {
        return t.to_string();
    };
    let name = shell.trim_matches('"').rsplit(['/', '\\']).next().unwrap_or_default();
    let is_shell = matches!(name, "sh" | "bash" | "zsh" | "dash" | "ksh" | "fish");
    let is_flag = flag.starts_with('-') && !flag.starts_with("--") && flag.contains('c');
    if !is_shell || !is_flag {
        return t.to_string();
    }
    let rest = rest.trim();
    let quoted = |q: char| rest.len() >= 2 && rest.starts_with(q) && rest.ends_with(q);
    if quoted('"') {
        // inside double quotes a backslash escapes only these
        let inner = &rest[1..rest.len() - 1];
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '\\' && matches!(chars.peek(), Some('"' | '\\' | '$' | '`')) {
                out.push(chars.next().unwrap());
            } else {
                out.push(c);
            }
        }
        out
    } else if quoted('\'') {
        rest[1..rest.len() - 1].replace("'\\''", "'")
    } else {
        rest.to_string()
    }
}

fn is_command(m: &ChatMsg) -> bool {
    m.role == "tool" && matches!(m.kind.as_str(), "command" | "Bash" | "bash" | "shell" | "run_shell_command" | "run_terminal_command")
}

/// A string field of a tool row whose text is the call's input as JSON, cut
/// short there or not (what came before the cut, then)
fn input_field(text: &str, key: &str) -> Option<String> {
    let at = text.find(&format!("\"{key}\":"))? + key.len() + 3;
    let rest = text[at..].trim_start().strip_prefix('"')?;
    let mut end = rest.len();
    let mut escaped = false;
    for (i, c) in rest.char_indices() {
        match c {
            '"' if !escaped => {
                end = i;
                break;
            }
            '\\' => escaped = !escaped,
            _ => escaped = false,
        }
    }
    let raw = &rest[..end];
    let value = serde_json::from_str::<String>(&format!("\"{raw}\"")).unwrap_or_else(|_| raw.to_string());
    (!value.trim().is_empty()).then_some(value)
}

/// one line, without its shell wrapper
fn command_text(m: &ChatMsg) -> String {
    // (a Grok row saved before 2026-12-25 holds the call's input)
    let text = (m.kind == "run_terminal_command").then_some(&m.text).and_then(|t| input_field(t, "command"));
    unwrap_shell(text.as_deref().unwrap_or(&m.text)).split_whitespace().collect::<Vec<_>>().join(" ")
}

/// How a command ended, when its CLI said: "exit 1", "failed".
fn command_failure(m: &ChatMsg) -> Option<String> {
    let t = m.tool.as_ref()?;
    match (t.ok, t.exit_code) {
        (_, Some(c)) if c != 0 => Some(format!("exit {c}")),
        (Some(false), _) => Some("failed".to_string()),
        _ => None,
    }
}

/// The last commands, oldest first, each once, with how it ended.
pub(crate) fn recent_commands(msgs: &[ChatMsg]) -> Vec<(String, Option<String>)> {
    let mut out: Vec<(String, Option<String>)> = Vec::new();
    for m in msgs.iter().rev().filter(|m| is_command(m)) {
        // clipped where the note is laid out
        let c = command_text(m);
        if !c.is_empty() && !out.iter().any(|(x, _)| x == &c) {
            out.push((c, command_failure(m)));
        }
        if out.len() == MAX_COMMANDS {
            break;
        }
    }
    out.reverse();
    out
}

/// What the latest failure printed, from the turn after the last request
/// (earlier ones were dealt with or are stale): the project check when it
/// failed, else the last failed command with output that no later run of
/// the same command fixed.
fn last_failure(msgs: &[ChatMsg]) -> Option<(String, String)> {
    // a steer sits inside the turn: what failed before it counts too
    let start = crate::model::last_request(msgs).map_or(0, |i| i + 1);
    let turn = &msgs[start..];
    if let Some(c) = turn.iter().rev().find_map(|m| m.turn.as_ref().and_then(|t| t.check.as_ref())) {
        if !c.ok && c.skipped.is_none() && !c.tail.trim().is_empty() {
            return Some((format!("the project check `{}`", clip(&c.command, 80)), c.tail.clone()));
        }
    }
    let mut fixed: Vec<String> = Vec::new();
    for m in turn.iter().rev().filter(|m| is_command(m)) {
        let c = command_text(m);
        match command_failure(m) {
            None => fixed.push(c),
            Some(how) => {
                if fixed.contains(&c) {
                    continue;
                }
                let out = m.tool.as_ref().and_then(|t| t.output.as_deref()).unwrap_or_default();
                if !out.trim().is_empty() {
                    return Some((format!("`{}` ({how})", clip(&c, 80)), out.to_string()));
                }
            }
        }
    }
    None
}

/// What the agents answered along the way: each request's last reply (the
/// one its turn ended with), oldest first, without `last` — the reply the
/// note quotes in full at its end.
pub(crate) fn earlier_replies(msgs: &[ChatMsg], last: Option<usize>) -> Vec<String> {
    let mut out = Vec::new();
    let mut current: Option<usize> = None;
    for (i, m) in msgs.iter().enumerate() {
        if m.role == "user" {
            if let Some(j) = current.take().filter(|&j| Some(j) != last) {
                out.push(msgs[j].text.clone());
            }
        } else if m.role == "agent" && m.kind == "text" {
            current = Some(i);
        }
    }
    if let Some(j) = current.filter(|&j| Some(j) != last) {
        out.push(msgs[j].text.clone());
    }
    out
}

fn open_plan(msgs: &[ChatMsg]) -> Vec<String> {
    let Some(plan) = msgs.iter().rev().find(|m| m.role == "plan") else {
        return Vec::new();
    };
    let items: Vec<PlanItem> = plan
        .detail
        .as_deref()
        .and_then(|d| serde_json::from_str(d).ok())
        .unwrap_or_default();
    items
        .into_iter()
        .filter(|i| i.status != "completed")
        .map(|i| i.text)
        .collect()
}

/// a path cut from the front — the file name is the part worth keeping
pub(crate) fn clip_path(p: &str, n: usize) -> String {
    // a file name is attacker-writable: a newline in it would start a line of
    // its own in the note, so control characters become spaces
    let p: String = p.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let p = p.as_str();
    let len = p.chars().count();
    if len <= n {
        return p.to_string();
    }
    format!("…{}", p.chars().skip(len + 1 - n).collect::<String>())
}

/// `- item` lines under a heading; empty when there are no items
pub(crate) fn bullets(heading: &str, items: &[String], count: usize, n: usize) -> String {
    if items.is_empty() || count == 0 {
        return String::new();
    }
    let skip = items.len().saturating_sub(count);
    let mut s = format!("{heading}:\n");
    if skip > 0 {
        s.push_str(&format!("- ({skip} earlier not shown)\n"));
    }
    for i in &items[skip..] {
        s.push_str(&format!("- {}\n", clip(i, n)));
    }
    s
}

/// The note itself. `from` names the previous agent, e.g. "Codex (account
/// "Work")". `latest_resent`: the session's latest user message is sent
/// again together with the note (usage-limit "switch and retry", second
/// opinions), so the note leaves it out. A manual switch or a fork prepends
/// the note to a NEW message — there the previous request must be in it.
pub fn render_handoff(session: &Session, from: &str, latest_resent: bool) -> String {
    render_handoff_for(session, from, latest_resent, false)
}

/// `render_handoff` for a turn that gets Renviel's own tools
/// (renviel_tools::reaches): when the note had to leave something out, it
/// says how to read the rest (`session_read` with this session's id).
pub fn render_handoff_for(session: &Session, from: &str, latest_resent: bool, tools: bool) -> String {
    let msgs = &session.messages;
    let users: Vec<&ChatMsg> = msgs.iter().filter(|m| m.role == "user").collect();
    let header = format!(
        "[Handoff] You are taking over this task from {from} in the same workspace.\n"
    );

    // The newest facts close the note and are budgeted FIRST: a long task
    // or file list must never push out the last reply, the reason it
    // stopped or the closing instruction (a plain cut at the budget did).
    let last_reply = msgs.iter().rposition(|m| m.role == "agent" && m.kind == "text");
    let mut tail = String::new();
    if let Some(i) = last_reply {
        tail.push_str(&format!("Previous agent's last reply: {}\n", clip_block(&msgs[i].text, REPLY_CHARS)));
    }
    if let Some(err) = msgs
        .iter()
        .rev()
        .take_while(|m| m.role != "user")
        .find(|m| m.role == "system" && (m.kind == "error" || m.kind == "usagelimit"))
    {
        tail.push_str(&format!("It stopped with: {}\n", clip_block(&err.text, STOP_CHARS)));
    }
    // where the rest is, when this note can't hold all of it (dropped below
    // when nothing was left out); budgeted with the tail
    let pointer = if tools && !session.id.is_empty() {
        format!(
            "Not every earlier row fits in this note: the renviel tool session_read with session_id=\"{}\" reads them (before= pages back, query= filters), session_search finds a text.\n",
            session.id
        )
    } else {
        String::new()
    };
    let at = tail.len();
    tail.push_str("\nThe workspace already contains this work — check the files before editing and don't redo finished steps.");
    let tail_without = tail.clone();
    tail.insert_str(at, &pointer);

    // Every other section in renderings from full to smallest; over budget,
    // the least important section at the largest remaining size shrinks one
    // step at a time.
    let first = users.first().map(|m| m.text.as_str()).unwrap_or_default();
    let task: Vec<String> = if users.is_empty() {
        vec![String::new()]
    } else if latest_resent && users.len() == 1 {
        // the only request IS the resent one: it follows the note, and
        // naming it here too would send it twice
        vec!["\nTask: the request that follows this note.\n".to_string()]
    } else {
        // the first request is the spec: its line breaks (a list of
        // requirements) stay while there is room
        let mut v: Vec<String> = [TASK_CHARS, 800].iter().map(|&n| format!("\nTask: {}\n", clip_block(first, n))).collect();
        v.extend([300, 120].iter().map(|&n| format!("\nTask: {}\n", clip(first, n))));
        v
    };
    let end = if latest_resent { users.len().saturating_sub(1) } else { users.len() };
    let later: Vec<String> = users
        .get(1..end.max(1))
        .unwrap_or_default()
        .iter()
        .map(|m| m.text.clone())
        .collect();
    // what even the fullest rendering leaves out (the pointer's reason)
    let mut lossy = first.chars().count() > TASK_CHARS
        || later.iter().any(|r| r.chars().count() > REQUEST_CHARS)
        || last_reply.is_some_and(|i| msgs[i].text.chars().count() > REPLY_CHARS);
    // every later request: corrections and decisions live there
    let later = vec![
        bullets("Later requests", &later, later.len(), REQUEST_CHARS),
        bullets("Later requests", &later, 8, 240),
        bullets("Later requests", &later, 4, 140),
        bullets("Later requests", &later, 1, 100),
        String::new(),
    ];
    let replies = earlier_replies(msgs, last_reply);
    lossy |= replies.len() > MAX_EARLIER_REPLIES || replies.iter().any(|r| r.chars().count() > EARLIER_REPLY_CHARS);
    let earlier = vec![
        bullets("Earlier replies", &replies, MAX_EARLIER_REPLIES, EARLIER_REPLY_CHARS),
        bullets("Earlier replies", &replies, 3, 160),
        bullets("Earlier replies", &replies, 1, 120),
        String::new(),
    ];
    let files = changed_files(msgs);
    let file_line = |count: usize, n: usize| {
        if files.is_empty() {
            return String::new();
        }
        let shown: Vec<String> = files
            .iter()
            .take(count)
            .map(|(f, how)| match how {
                Some(how) => format!("{} ({how})", clip_path(f, n)),
                None => clip_path(f, n),
            })
            .collect();
        let more = files.len() - shown.len();
        format!(
            "Files changed so far: {}{}\n",
            shown.join(", "),
            if more > 0 { format!(" (+{more} more)") } else { String::new() }
        )
    };
    let files = vec![
        file_line(MAX_FILES, 120),
        file_line(12, 80),
        file_line(4, 60),
        if files.is_empty() { String::new() } else { format!("Files changed so far: {} file(s)\n", files.len()) },
    ];
    let cmds = recent_commands(msgs);
    let cmd_line = |count: usize, n: usize| {
        if cmds.is_empty() || count == 0 {
            return String::new();
        }
        let skip = cmds.len().saturating_sub(count);
        let shown: Vec<String> = cmds[skip..]
            .iter()
            .map(|(c, how)| match how {
                Some(how) => format!("`{}` ({how})", clip(c, n)),
                None => format!("`{}`", clip(c, n)),
            })
            .collect();
        format!("Recent commands: {}\n", shown.join(", "))
    };
    let cmds = vec![cmd_line(MAX_COMMANDS, 120), cmd_line(4, 80), cmd_line(2, 60), String::new()];
    let failure = last_failure(msgs);
    let failure_block = |n: usize| match &failure {
        Some((what, out)) => format!("Last failure, {what}:\n```\n{}\n```\n", output_tail(out, n)),
        None => String::new(),
    };
    let failure = vec![failure_block(FAILURE_CHARS), failure_block(300), String::new()];
    let plan = open_plan(msgs);
    let plan_lines = |count: usize, n: usize| {
        let k = plan.len().min(count);
        let mut s = bullets("Open plan items", &plan[..k], k, n);
        if plan.len() > k && !s.is_empty() {
            s.push_str(&format!("- (+{} more)\n", plan.len() - k));
        }
        s
    };
    let plan = vec![plan_lines(MAX_PLAN, 160), plan_lines(6, 100), plan_lines(3, 60), String::new()];

    // display order; `PRIORITY` = most important first: what was asked, then
    // what is left to do and how it last failed, then what was said and done
    // (the working tree shows the files anyway)
    let sections = [task, later, earlier, files, cmds, failure, plan];
    const PRIORITY: [usize; 7] = [0, 1, 6, 5, 2, 3, 4];
    let mut pick = [0usize; 7];
    let fixed = header.chars().count() + tail.chars().count();
    let size = |pick: &[usize; 7]| {
        fixed + sections.iter().zip(pick).map(|(v, &i)| v[i].chars().count()).sum::<usize>()
    };
    while size(&pick) > BUDGET {
        // `min_by_key` keeps the first minimum — walking the priorities in
        // reverse makes that the least important section
        let Some(i) = PRIORITY
            .iter()
            .rev()
            .copied()
            .filter(|&i| pick[i] + 1 < sections[i].len())
            .min_by_key(|&i| pick[i])
        else {
            break;
        };
        pick[i] += 1;
    }
    // nothing left out: no pointer to the rest
    let tail = if lossy || pick.iter().any(|&i| i > 0) { tail } else { tail_without };
    let mut head = header;
    for (v, &i) in sections.iter().zip(&pick) {
        head.push_str(&v[i]);
    }
    // only an absurd `from` label gets here: cut the head, keep the tail
    let room = BUDGET.saturating_sub(tail.chars().count());
    if head.chars().count() > room {
        head = head.chars().take(room.saturating_sub(2)).collect::<String>() + "…\n";
    }
    head + &tail
}

/// How a note names an agent: `Codex (account "Work")`.
pub fn agent_label(provider: Option<Provider>, label: &str) -> String {
    match (provider, label.trim()) {
        (Some(p), "") => provider_name(p).to_string(),
        (Some(p), l) => format!("{} (account \"{l}\")", provider_name(p)),
        (None, _) => "another agent".to_string(),
    }
}

fn is_switch(m: &ChatMsg) -> bool {
    m.role == "system" && m.kind == "switch"
}

/// `from` / `to` of a `system/switch` divider as stored in its text
/// (provider, label, model at the time of the switch)
fn divider_side(m: &ChatMsg, key: &str) -> Option<serde_json::Value> {
    if !is_switch(m) {
        return None;
    }
    serde_json::from_str::<serde_json::Value>(&m.text).ok()?.get(key).cloned()
}

/// provider + label of a divider side — the provider is null when that
/// account was already gone at the switch
fn side_account(v: &serde_json::Value) -> (Option<Provider>, String) {
    let provider = v.get("provider").cloned().and_then(|p| serde_json::from_value(p).ok());
    let label = v.get("label").and_then(|l| l.as_str()).unwrap_or_default().to_string();
    (provider, label)
}

/// A divider's `from` side for an account that is gone (removed, or of a
/// provider this build no longer has): what its last message was stamped with.
/// The provider is an id the window can name, None when no message says.
pub fn gone_side(msgs: &[ChatMsg]) -> (Option<String>, String) {
    msgs.iter()
        .rev()
        .find_map(|m| {
            let id = m.provider.map(|p| p.as_str().to_string()).or_else(|| m.provider_id.clone())?;
            Some((Some(id), m.profile_label.clone().unwrap_or_default()))
        })
        .unwrap_or_default()
}

/// The account that handled the latest request, when the session has
/// switched away since without running anything (the send right after the
/// switch failed, so the session's own account never ran): the first switch
/// after that request came from it. None = no switch since — the session's
/// own account did the latest work.
pub fn previous_agent(msgs: &[ChatMsg]) -> Option<(Option<Provider>, String)> {
    previous_agent_side(msgs).map(|v| side_account(&v))
}

/// `previous_agent` as the divider's raw `from` side (for a new divider).
fn previous_agent_side(msgs: &[ChatMsg]) -> Option<serde_json::Value> {
    let start = msgs.iter().rposition(|m| m.role == "user").map_or(0, |i| i + 1);
    msgs[start..].iter().find_map(|m| divider_side(m, "from"))
}

/// Index of the switch divider whose message never went out (the send right
/// after the switch failed): it still ends the transcript — a second opinion
/// answered since sends nothing on the session's behalf. A fork's copied
/// divider isn't owed (`handoffs` is empty there; the fork's seed carries
/// the context). Mirrors the app's `owedHandoff`.
pub fn owed_switch(session: &Session) -> Option<usize> {
    if session.handoffs.is_empty() {
        return None;
    }
    let i = session.messages.iter().rposition(|m| !(m.role == "agent" && m.kind == "second"))?;
    let m = &session.messages[i];
    (is_switch(m) && m.detail.as_deref().is_some_and(|d| !d.trim().is_empty())).then_some(i)
}

/// An owed switch that is about to be replaced by another pick: the `from`
/// side (the account that did the work) and what the session looked like
/// before it (`undo`, Null for dividers older than it).
pub struct OwedSwitch {
    pub from: serde_json::Value,
    pub undo: serde_json::Value,
}

/// Removes the owed switch when it is the transcript's very last message
/// (nothing was sent or answered since), along with its handoff record —
/// `switch_provider` then records one switch from the same account instead
/// of stacking dividers.
pub fn replace_owed_switch(session: &mut Session) -> Option<OwedSwitch> {
    let i = owed_switch(session)?;
    if i + 1 != session.messages.len() {
        return None;
    }
    let from = divider_side(&session.messages[i], "from")?;
    let undo = serde_json::from_str::<serde_json::Value>(&session.messages[i].text)
        .ok()
        .and_then(|v| v.get("undo").cloned())
        .unwrap_or(serde_json::Value::Null);
    session.messages.pop();
    session.handoffs.pop();
    Some(OwedSwitch { from, undo })
}

/// The owed switch's note rendered again from the transcript as it is now
/// (an undo reverted files it listed) — the app sends the divider's note
/// with the next message. Returns it so the caller can keep a copy.
pub fn refresh_owed(session: &mut Session) -> Option<String> {
    let i = owed_switch(session)?;
    let from = previous_agent(&session.messages)
        .map(|(p, l)| agent_label(p, &l))
        .unwrap_or_else(|| "another agent".into());
    // whatever is sent next is a NEW message: every request stays in
    let note = render_handoff(session, &from, false);
    session.messages[i].detail = Some(note.clone());
    Some(note)
}

/// A fork's silent seed: its copied transcript as a handoff from "an
/// earlier <provider> session" (`own` = the session's account, used unless
/// a switch after the latest request names the account that did the work).
/// None when no request is left to carry.
pub fn fork_seed(session: &Session, own: Option<Provider>) -> Option<String> {
    seed_with(session, own, "This conversation is a fork of an earlier session.")
}

/// A terminal session brought into Renviel: its transcript as the seed of the
/// first new message, for an account that can't resume the CLI's own session
/// (another provider, or a transcript that couldn't be installed).
pub fn import_seed(session: &Session, own: Option<Provider>) -> Option<String> {
    seed_with(session, own, "This conversation was started in a terminal and imported into Renviel.")
}

/// Edit / retry in a session whose CLI resumes its own session: the cut
/// drops that session, and the fresh one would start blank — the edited
/// request used to reach an agent that knew nothing of the turns before it.
/// What stays rides along silently, like a fork's seed. None when no
/// request stays (retrying the first message needs no history).
pub fn retry_seed(session: &Session, own: Option<Provider>) -> Option<String> {
    seed_with(
        session,
        own,
        "The user edited or retried a later message of this conversation, so a fresh session starts here. What came before it:",
    )
}

/** Renviel's `/compact` for a CLI without its own (compact_session): the
 *  thread is let go and a fresh one starts from this note. */
pub fn compact_seed(session: &Session, own: Option<Provider>) -> Option<String> {
    seed_with(
        session,
        own,
        "The conversation was compacted to free up context, so a fresh session starts here. What came before it:",
    )
}

/// A turn whose CLI could no longer resume its session (Antigravity's agent
/// refused `session/resume`) and opened a new one: the conversation so far,
/// sent with this turn's request. The session already holds that request as
/// its latest message, and it follows the note, so the note leaves it out.
/// None when there is no earlier request.
pub fn resume_seed(session: &Session, own: Option<Provider>) -> Option<String> {
    if session.messages.iter().filter(|m| m.role == "user").count() < 2 {
        return None;
    }
    seed_from(
        session,
        own,
        "The earlier session of this conversation couldn't be continued, so a fresh session starts here. What came before it:",
        true,
    )
}

/// "Implement in a new session" (the plan card): the plan on message
/// `plan_at` as the silent seed of a fresh session's first turn, with the task
/// it was made for and the reply that came with it. The new session starts
/// with no transcript, so this is all the context it gets: the files hold the
/// rest. None when the plan has no item.
pub fn plan_seed(session: &Session, plan_at: usize, items: &[PlanItem], own: Option<Provider>) -> Option<String> {
    const MAX_ITEMS: usize = 40;
    const ITEM_CHARS: usize = 300;
    if items.is_empty() {
        return None;
    }
    let msgs = &session.messages[..=plan_at.min(session.messages.len().saturating_sub(1))];
    let users: Vec<&ChatMsg> = msgs.iter().filter(|m| m.role == "user").collect();
    // the turn the plan came from: its request and the last reply up to the
    // next request (steers sit inside the turn: its reply comes after them)
    let all = &session.messages;
    let turn_start = (0..plan_at.min(all.len())).rev().find(|&i| crate::model::is_request_at(all, i));
    let turn_end = (plan_at..all.len()).find(|&i| crate::model::is_request_at(all, i)).unwrap_or(all.len());
    let reply = session.messages[turn_start.unwrap_or(0)..turn_end]
        .iter()
        .rev()
        .find(|m| m.role == "agent" && m.kind == "text")
        .map(|m| m.text.as_str());
    let from = match previous_agent(msgs).map(|(p, _)| p).unwrap_or(own) {
        Some(p) => format!("an earlier {} session", provider_name(p)),
        None => "an earlier session".to_string(),
    };
    let mut out = format!("[Plan] This session starts from a plan made in {from} in the same workspace.\n");
    if let Some(first) = users.first() {
        out.push_str(&format!("\nTask: {}\n", clip_block(&first.text, TASK_CHARS)));
    }
    if let Some(latest) = users.last().filter(|_| users.len() > 1) {
        out.push_str(&format!("Latest request: {}\n", clip_block(&latest.text, REQUEST_CHARS)));
    }
    out.push_str("\nPlan:\n");
    for (i, it) in items.iter().take(MAX_ITEMS).enumerate() {
        let state = match it.status.as_str() {
            "completed" => " (done)",
            "in_progress" => " (in progress)",
            _ if it.blocked => " (blocked)",
            _ => "",
        };
        out.push_str(&format!("{}. {}{state}\n", i + 1, clip(&it.text, ITEM_CHARS)));
    }
    if items.len() > MAX_ITEMS {
        out.push_str(&format!("(+{} more)\n", items.len() - MAX_ITEMS));
    }
    if let Some(r) = reply {
        out.push_str(&format!("\nThe reply that came with the plan: {}\n", clip_block(r, REPLY_CHARS)));
    }
    out.push_str("\nWork through the plan from the first item that isn't done. Check the files before editing: finished items may already be in the workspace.");
    Some(out)
}

fn seed_with(session: &Session, own: Option<Provider>, intro: &str) -> Option<String> {
    if !session.messages.iter().any(|m| m.role == "user") {
        return None;
    }
    // the seed rides on the first NEW message — the last kept request
    // belongs in it
    seed_from(session, own, intro, false)
}

fn seed_from(session: &Session, own: Option<Provider>, intro: &str, latest_resent: bool) -> Option<String> {
    let provider = match previous_agent(&session.messages) {
        Some((p, _)) => p,
        None => own,
    };
    let from = match provider {
        Some(p) => format!("an earlier {} session", provider_name(p)),
        None => "an earlier session".to_string(),
    };
    let doc = render_handoff(session, &from, latest_resent);
    Some(format!("{intro}\n\n{doc}"))
}

/// A switch recorded again by `truncate`: its note plus the labels for the
/// session's handoff record.
pub struct Rehandoff {
    pub note: String,
    pub from_label: String,
    pub to_label: String,
}

/// Edit / retry: keep the first `keep` messages and start a fresh provider
/// session (resuming would replay what was cut). What stays must still
/// reach the next agent, and in ONE note:
/// - a switch divider in the cut means the session sits on an account that
///   never saw what stays (the cut request went out after the switch, or
///   the switch was still owed). The switch is recorded again at the cut —
///   from the account that did the kept work, with a note rendered from
///   what stays — and is owed until the resent request goes out;
/// - otherwise a fork's seed is rendered again: it listed the cut requests
///   (and the error of a cut turn), which the resent request would repeat.
///
/// `own` = the session's provider (for the seed's wording).
pub fn truncate(session: &mut Session, keep: usize, own: Option<Provider>) -> Option<Rehandoff> {
    let keep = keep.min(session.messages.len());
    let cut = &session.messages[keep..];
    // the last cut switch went to the account the session is on now
    let cut_from = cut.iter().find_map(|m| divider_side(m, "from"));
    let to = cut.iter().rev().find_map(|m| divider_side(m, "to"));
    // Claude and Codex can cut their own session (claude_rewind.rs; codex_rewind.rs): it
    // stays, and drops the cut requests before the next turn; the note waits as the fallback. A
    // cut still pending (two edits in a row, no turn between) is added on: the CLI still has
    // those requests too
    let native = crate::claude_rewind::plan(session, keep, own);
    session.messages.truncate(keep);
    // (a pending plan is the same CLI's: one stored before Codex could cut was Claude's)
    let same_cli = session.cli_rewind.as_ref().is_none_or(|b| Some(b.provider.unwrap_or(Provider::Claude)) == own);
    if let (Some(mut expect), true) = (native, same_cli) {
        if owed_switch(session).is_none() && session.seed_context.is_none() {
            // newest first: the pending cut's requests are newer than this one's
            if let Some(before) = session.cli_rewind.take() {
                expect.splice(0..0, before.expect);
            }
            session.cli_rewind = Some(crate::claude_rewind::CliRewind { expect, provider: own, fallback: retry_seed(session, own) });
            return None;
        }
    }
    session.cli_session_id = None;
    session.cli_rewind = None;
    let has_request = session.messages.iter().any(|m| m.role == "user");
    if let (Some(cut_from), Some(to), true) = (cut_from, to, has_request) {
        // the account that did the kept work: a switch the kept transcript
        // already ends in names it (same rule as previous_agent — the
        // account after that switch never ran a kept request), else the
        // first cut switch came from it
        let from = previous_agent_side(&session.messages).unwrap_or(cut_from);
        let (fp, fl) = side_account(&from);
        let (tp, tl) = side_account(&to);
        // A → B → A: the kept work is the current account's own
        if (fp, &fl) != (tp, &tl) {
            let note = render_handoff(session, &agent_label(fp, &fl), false);
            let mut div = ChatMsg::new(
                "system",
                "switch",
                serde_json::json!({ "from": from, "to": to }).to_string(),
            );
            div.provider = tp;
            div.profile_label = Some(tl.clone());
            div.detail = Some(note.clone());
            session.messages.push(div);
            // the note carries everything a fork's seed would — never both
            session.seed_context = None;
            return Some(Rehandoff { note, from_label: fl, to_label: tl });
        }
    }
    // retrying the first request after a switch keeps that switch as the
    // transcript's end: it is owed again, and its note (written at switch
    // time) must describe what stays now
    refresh_owed(session);
    if owed_switch(session).is_some() {
        // the owed note is prepended to the resent request — never both
        session.seed_context = None;
    } else if session.seed_context.is_some() {
        session.seed_context = fork_seed(session, own);
    } else if own.is_some() {
        // the kept transcript rides on the resent request (every CLI keeps its
        // own session, none replays it since Kiro went, 2026-11-26)
        session.seed_context = retry_seed(session, own);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{FileStat, TurnMeta};

    fn session(msgs: Vec<ChatMsg>) -> Session {
        let mut s: Session = serde_json::from_value(serde_json::json!({
            "id": "s", "title": "t", "workdir": "/tmp", "profile_id": "p",
            "cli_session_id": null, "messages": [], "handoffs": [],
            "created_at": 0, "updated_at": 0
        }))
        .unwrap();
        *s.messages = msgs;
        s
    }

    /// An account that is gone is still named on the divider: a removed
    /// provider's by its id, which the note's own reader takes as unknown
    #[test]
    fn a_gone_account_is_named_by_its_last_message() {
        let mut old: ChatMsg = serde_json::from_value(serde_json::json!({"role": "agent", "kind": "text", "text": "hi", "ts": 1, "provider": "cursor", "profile_label": "Work"})).unwrap();
        let mine = ChatMsg::new("user", "text", "next");
        let (id, label) = gone_side(&[old.clone(), mine.clone()]);
        assert_eq!((id.as_deref(), label.as_str()), (Some("cursor"), "Work"));
        assert_eq!(side_account(&serde_json::json!({"provider": id, "label": label})), (None, "Work".to_string()));
        old.provider_id = None;
        old.provider = Some(Provider::Codex);
        assert_eq!(gone_side(&[old]).0.as_deref(), Some("codex"));
        assert_eq!(gone_side(&[mine]), (None, String::new()));
    }

    /// Grok's own rows: a deletion, and the names and texts sessions saved
    /// before 2026-12-25 hold (the call's input, cut at 160 characters)
    #[test]
    fn grok_rows_name_their_files_and_commands() {
        let msgs = vec![
            ChatMsg::new("tool", "search_replace", r#"{"file_path":"/w/a \"b\".ts","old_string":"x"}"#),
            ChatMsg::new("tool", "Edit", "/w/gone.ts"),
            ChatMsg::new("tool", "Delete", r#"{"path":"/w/gone.ts"}"#),
            ChatMsg::new("tool", "run_terminal_command", r#"{"command":"npm test","description":"Run"}"#),
            ChatMsg::new("tool", "run_terminal_command", r#"{"command":"echo one two th…"#),
        ];
        assert_eq!(changed_files(&msgs), vec![("/w/a \"b\".ts".to_string(), None), ("/w/gone.ts".to_string(), Some("deleted"))]);
        let commands: Vec<String> = recent_commands(&msgs).into_iter().map(|(c, _)| c).collect();
        assert_eq!(commands, ["npm test", "echo one two th…"]);
    }

    /// A Claude session's cut keeps its CLI session and leaves the cut to Claude itself:
    /// the cut requests newest first, the kept transcript as the fallback note; a second cut
    /// before any turn adds on. A Codex session leaves it to Codex (codex_rewind.rs). Any other
    /// provider still starts fresh with the note.
    #[test]
    fn a_claude_cut_waits_for_claude_and_keeps_its_session() {
        let rows = || {
            vec![
                ChatMsg::new("user", "text", "one"),
                ChatMsg::new("agent", "text", "a"),
                ChatMsg::new("user", "text", "two"),
                ChatMsg::new("agent", "text", "b"),
                ChatMsg::new("user", "text", "three"),
                ChatMsg::new("agent", "text", "c"),
            ]
        };
        let mut s = session(rows());
        s.cli_session_id = Some("cli-1".into());
        assert!(truncate(&mut s, 4, Some(Provider::Claude)).is_none());
        assert_eq!(s.cli_session_id.as_deref(), Some("cli-1"), "the CLI session stays");
        assert_eq!(s.seed_context, None, "no note unless the cut fails");
        let rw = s.cli_rewind.clone().expect("a cut for Claude to make");
        assert_eq!(rw.expect, vec!["three".to_string()]);
        assert!(rw.fallback.as_deref().is_some_and(|n| n.contains("two")), "the fallback note holds what stays");
        // edited again before any turn: the CLI still holds both requests
        assert!(truncate(&mut s, 2, Some(Provider::Claude)).is_none());
        assert_eq!(s.cli_rewind.as_ref().unwrap().expect, vec!["three".to_string(), "two".to_string()], "newest first");
        assert_eq!(s.cli_rewind.as_ref().unwrap().provider, Some(Provider::Claude));
        // and the combined plan lines up with the CLI's own newest requests
        let live: Vec<(String, String)> = ["one", "two", "three"].iter().map(|t| (format!("u-{t}"), t.to_string())).collect();
        assert_eq!(crate::claude_rewind::targets(&live, &s.cli_rewind.as_ref().unwrap().expect), Some(vec!["u-three".to_string(), "u-two".to_string()]));
        // Codex cuts its own thread the same way (codex_rewind.rs)
        let mut x = session(rows());
        x.cli_session_id = Some("t-1".into());
        assert!(truncate(&mut x, 4, Some(Provider::Codex)).is_none());
        assert_eq!(x.cli_session_id.as_deref(), Some("t-1"), "the thread stays");
        assert_eq!(x.seed_context, None);
        let rw = x.cli_rewind.clone().expect("a cut for Codex to make");
        assert_eq!((rw.expect, rw.provider), (vec!["three".to_string()], Some(Provider::Codex)));
        // a second cut before any turn: the thread's newest turns are the combined plan
        assert!(truncate(&mut x, 2, Some(Provider::Codex)).is_none());
        let both = x.cli_rewind.clone().unwrap().expect;
        assert_eq!(both, vec!["three".to_string(), "two".to_string()]);
        let turn = |id: &str, t: &str| serde_json::json!({"id": id, "items": [{"type": "userMessage", "content": [{"type": "text", "text": t}]}]});
        let turns = [turn("t3", "three"), turn("t2", "two"), turn("t1", "one")];
        assert_eq!(crate::codex_rewind::before_turn(&turns, &both).as_deref(), Some("t2"));
        // a plan another CLI left pending isn't added on: the old way
        let mut mixed = session(rows());
        mixed.cli_session_id = Some("t-1".into());
        mixed.cli_rewind = Some(crate::claude_rewind::CliRewind { expect: vec!["four".into()], provider: None, fallback: None });
        truncate(&mut mixed, 4, Some(Provider::Codex));
        assert_eq!(mixed.cli_session_id, None);
        assert!(mixed.cli_rewind.is_none());
        // another CLI: the old way
        let mut c = session(rows());
        c.cli_session_id = Some("o-1".into());
        truncate(&mut c, 4, Some(Provider::OpenCode));
        assert_eq!(c.cli_session_id, None);
        assert!(c.cli_rewind.is_none());
        assert!(c.seed_context.is_some());
    }

    #[test]
    fn compact_and_factual() {
        let mut edit = ChatMsg::new("agent", "text", "Added PKCE checks. Tests pass.");
        edit.turn = Some(TurnMeta {
            pre: Some("a".into()),
            post: Some("b".into()),
            files: vec![FileStat { path: "src/auth.ts".into(), status: "M".into(), added: 3, removed: 1 }],
            ..Default::default()
        });
        let s = session(vec![
            ChatMsg::new("user", "text", "Refactor auth to use PKCE"),
            ChatMsg::new("tool", "command", "npm test"),
            edit,
            ChatMsg::new("user", "text", "now add rate limiting"),
        ]);
        // switch and retry: the latest request is resent with the note
        let note = render_handoff(&s, "Codex (account \"Work\")", true);
        assert!(note.contains("Task: Refactor auth to use PKCE"));
        assert!(note.contains("Files changed so far: src/auth.ts"));
        assert!(note.contains("`npm test`"));
        assert!(note.contains("Previous agent's last reply: Added PKCE checks."));
        assert!(!note.contains("now add rate limiting"));
        assert!(note.chars().count() <= BUDGET);

        // manual switch / fork: the note rides on a NEW message, so the
        // previous request must be in it
        let note = render_handoff(&s, "Codex (account \"Work\")", false);
        assert!(note.contains("Later requests:\n- now add rate limiting\n"));
        assert!(note.contains("Task: Refactor auth to use PKCE"));

        // the session's only request hit the limit and is resent: it
        // follows the note, so the note must not name it as the task too
        let s = session(vec![
            ChatMsg::new("user", "text", "Refactor auth to use PKCE"),
            ChatMsg::new("system", "usagelimit", "You've hit your usage limit."),
        ]);
        let note = render_handoff(&s, "Codex (account \"Work\")", true);
        assert!(!note.contains("PKCE"), "{note}");
        assert!(note.contains("Task: the request that follows this note."));
        assert!(note.contains("It stopped with: You've hit your usage limit."));
        assert!(!note.contains("Later requests"));
    }

    fn divider(from: (&str, &str), to: (&str, &str), note: &str) -> ChatMsg {
        let mut m = ChatMsg::new(
            "system",
            "switch",
            serde_json::json!({
                "from": { "provider": from.0, "label": from.1, "model": "gpt-5" },
                "to": { "provider": to.0, "label": to.1, "model": null },
            })
            .to_string(),
        );
        m.detail = Some(note.into());
        m
    }

    fn reply(provider: Provider, label: &str, text: &str) -> ChatMsg {
        let mut m = ChatMsg::new("agent", "text", text);
        m.provider = Some(provider);
        m.profile_label = Some(label.into());
        m
    }

    fn switched(msgs: Vec<ChatMsg>) -> Session {
        let mut s = session(msgs);
        s.handoffs = vec![crate::model::HandoffRecord {
            ts: 1,
            from_profile: "Work".into(),
            to_profile: "Home".into(),
            doc_path: "/x.md".into(),
        }];
        s
    }

    /// A switch whose send failed leaves the session on an account that
    /// never ran — the next note must name the one that did the work.
    #[test]
    fn previous_agent_skips_an_account_that_never_ran() {
        let msgs = vec![
            ChatMsg::new("user", "text", "fix the build"),
            reply(Provider::Codex, "Work", "Fixed."),
        ];
        // no switch since the latest request: the session's own account
        assert_eq!(previous_agent(&msgs), None);

        let mut owed = msgs.clone();
        owed.push(divider(("codex", "Work"), ("claude", "Home"), "[Handoff] …"));
        // and again to a third account, still without a message in between
        owed.push(divider(("claude", "Home"), ("kiro", "Key"), "[Handoff] …"));
        let (p, l) = previous_agent(&owed).unwrap();
        assert_eq!(agent_label(p, &l), "Codex (account \"Work\")");

        // once a request went out after the switch, its account worked on it
        let mut ran = msgs.clone();
        ran.push(divider(("codex", "Work"), ("claude", "Home"), "[Handoff] …"));
        ran.push(ChatMsg::new("user", "text", "now the tests"));
        assert_eq!(previous_agent(&ran), None);
        assert_eq!(agent_label(None, "x"), "another agent");
    }

    #[test]
    fn owed_switch_survives_a_second_opinion() {
        let mut s = switched(vec![
            ChatMsg::new("user", "text", "fix the build"),
            divider(("codex", "Work"), ("claude", "Home"), "[Handoff] note"),
        ]);
        assert_eq!(owed_switch(&s), Some(1));
        s.messages.push(ChatMsg::new("agent", "second", "I'd check the lockfile."));
        assert_eq!(owed_switch(&s), Some(1));
        s.messages.push(ChatMsg::new("user", "text", "go on"));
        assert_eq!(owed_switch(&s), None);
        // a fork's copied divider: the fork's seed carries the context
        let fork = session(vec![divider(("codex", "Work"), ("claude", "Home"), "[Handoff] note")]);
        assert_eq!(owed_switch(&fork), None);
    }

    #[test]
    fn a_second_pick_replaces_the_owed_switch() {
        let mut s = switched(vec![
            ChatMsg::new("user", "text", "fix the build"),
            divider(("codex", "Work"), ("claude", "Home"), "[Handoff] note"),
        ]);
        let handoffs = s.handoffs.len();
        let o = replace_owed_switch(&mut s).unwrap();
        assert_eq!(o.from["label"], "Work");
        assert_eq!(s.messages.len(), 1);
        assert_eq!(s.handoffs.len(), handoffs - 1);
        // answered since (a second opinion): the divider stays
        let mut s = switched(vec![
            divider(("codex", "Work"), ("claude", "Home"), "[Handoff] note"),
            ChatMsg::new("agent", "second", "I'd check the lockfile."),
        ]);
        assert!(replace_owed_switch(&mut s).is_none());
        assert_eq!(s.messages.len(), 2);
    }

    #[test]
    fn refreshed_owed_note_drops_reverted_files() {
        let mut edit = reply(Provider::Codex, "Work", "Added PKCE checks.");
        edit.turn = Some(TurnMeta {
            pre: Some("a".into()),
            post: Some("b".into()),
            files: vec![FileStat { path: "src/auth.ts".into(), status: "M".into(), added: 3, removed: 1 }],
            ..Default::default()
        });
        let mut s = switched(vec![
            ChatMsg::new("user", "text", "Refactor auth to use PKCE"),
            edit,
            divider(("codex", "Work"), ("claude", "Home"), "Files changed so far: src/auth.ts"),
        ]);
        s.messages[1].turn.as_mut().unwrap().reverted = true;
        let note = refresh_owed(&mut s).unwrap();
        assert!(note.starts_with("[Handoff] You are taking over this task from Codex (account \"Work\")"));
        assert!(!note.contains("src/auth.ts"), "{note}");
        assert_eq!(s.messages[2].detail.as_deref(), Some(note.as_str()));
        // nothing owed → nothing to refresh
        s.messages.push(ChatMsg::new("user", "text", "go on"));
        assert!(refresh_owed(&mut s).is_none());
    }

    /// Retrying the request a switch went out with (or one before an owed
    /// switch) cuts the divider: the session stays on the new account, which
    /// never saw what is kept — the handoff must come back, fresh.
    #[test]
    fn truncate_records_a_cut_switch_again() {
        let mut s = switched(vec![
            ChatMsg::new("user", "text", "Refactor auth to use PKCE"),
            reply(Provider::Codex, "Work", "Added PKCE checks."),
            ChatMsg::new("user", "text", "now add rate limiting"),
            ChatMsg::new("system", "error", "boom"),
            divider(("codex", "Work"), ("claude", "Home"), "stale note"),
        ]);
        s.cli_session_id = Some("x".into());
        s.seed_context = Some("fork seed".into());
        // retry "now add rate limiting"
        let re = truncate(&mut s, 2, Some(Provider::Claude)).unwrap();
        assert_eq!((re.from_label.as_str(), re.to_label.as_str()), ("Work", "Home"));
        assert_eq!(s.messages.len(), 3);
        assert!(s.cli_session_id.is_none());
        // one note, not the seed as well
        assert!(s.seed_context.is_none());
        let div = &s.messages[2];
        assert_eq!(div.detail.as_deref(), Some(re.note.as_str()));
        assert_eq!(div.provider, Some(Provider::Claude));
        // the resent request follows the note — the note mustn't repeat it,
        // nor the cut turn's error
        assert!(re.note.contains("from Codex (account \"Work\")"));
        assert!(re.note.contains("Previous agent's last reply: Added PKCE checks."));
        assert!(!re.note.contains("rate limiting"), "{}", re.note);
        assert!(!re.note.contains("boom"));
        assert_eq!(owed_switch(&s), Some(2));
        let info: serde_json::Value = serde_json::from_str(&div.text).unwrap();
        assert_eq!(info["from"]["model"], "gpt-5");
        assert_eq!(info["to"]["provider"], "claude");
    }

    #[test]
    fn truncate_without_a_switch_to_redo() {
        // A → B → A: the kept work is the current account's own
        let mut s = switched(vec![
            ChatMsg::new("user", "text", "one"),
            ChatMsg::new("user", "text", "two"),
            divider(("codex", "Work"), ("claude", "Home"), "n"),
            ChatMsg::new("user", "text", "three"),
            divider(("claude", "Home"), ("codex", "Work"), "n"),
        ]);
        assert!(truncate(&mut s, 1, Some(Provider::Codex)).is_none());
        assert_eq!(s.messages.len(), 1);

        // nothing left to hand over
        let mut s = switched(vec![
            ChatMsg::new("user", "text", "one"),
            divider(("codex", "Work"), ("claude", "Home"), "n"),
        ]);
        assert!(truncate(&mut s, 0, Some(Provider::Claude)).is_none());
        assert!(s.messages.is_empty());

        // no switch in the cut: the switch before it still holds (owed again)
        let mut s = switched(vec![
            ChatMsg::new("user", "text", "one"),
            divider(("codex", "Work"), ("claude", "Home"), "n"),
            ChatMsg::new("user", "text", "two"),
        ]);
        assert!(truncate(&mut s, 2, Some(Provider::Claude)).is_none());
        assert_eq!(owed_switch(&s), Some(1));
    }

    /// A fork that hasn't run yet: retrying its copied failed turn must not
    /// send a seed that lists the retried request and the old error.
    #[test]
    fn truncate_renders_a_fork_seed_again() {
        let mut s = session(vec![
            ChatMsg::new("user", "text", "Refactor auth to use PKCE"),
            reply(Provider::Codex, "Work", "Added PKCE checks."),
            ChatMsg::new("user", "text", "now add rate limiting"),
            ChatMsg::new("system", "error", "boom"),
        ]);
        s.seed_context = fork_seed(&s, Some(Provider::Codex));
        let seed = s.seed_context.clone().unwrap();
        assert!(seed.contains("an earlier Codex session") && seed.contains("rate limiting") && seed.contains("boom"));

        assert!(truncate(&mut s, 2, Some(Provider::Codex)).is_none());
        let seed = s.seed_context.clone().unwrap();
        assert!(seed.starts_with("This conversation is a fork of an earlier session."));
        assert!(seed.contains("Task: Refactor auth to use PKCE"));
        assert!(!seed.contains("rate limiting") && !seed.contains("boom"), "{seed}");

        // no request left → no seed
        assert!(truncate(&mut s, 0, Some(Provider::Codex)).is_none());
        assert!(s.seed_context.is_none());

    }

    /// Edit / retry in a copilot / grok… session: the fresh CLI
    /// session used to start blank — the edited request reached an agent
    /// that had never seen the turns before it. (Claude and Codex cut their own
    /// session instead: `a_claude_cut_waits_for_claude_and_keeps_its_session`.)
    #[test]
    fn truncate_seeds_a_fresh_resumed_session() {
        let turns = || {
            vec![
                ChatMsg::new("user", "text", "Refactor auth to use PKCE"),
                reply(Provider::Copilot, "Work", "Added PKCE checks."),
                ChatMsg::new("user", "text", "now add rate limiting"),
                reply(Provider::Copilot, "Work", "Added a limiter."),
            ]
        };
        let mut s = session(turns());
        s.cli_session_id = Some("x".into());
        // edit "now add rate limiting"
        assert!(truncate(&mut s, 2, Some(Provider::Copilot)).is_none());
        assert!(s.cli_session_id.is_none());
        let seed = s.seed_context.clone().unwrap();
        assert!(seed.starts_with("The user edited or retried a later message"), "{seed}");
        assert!(seed.contains("Task: Refactor auth to use PKCE"));
        assert!(seed.contains("Added PKCE checks."));
        // the cut turn is gone from it
        assert!(!seed.contains("rate limiting") && !seed.contains("limiter"), "{seed}");

        // the first message: nothing before it to carry
        let mut s = session(turns());
        truncate(&mut s, 0, Some(Provider::Copilot));
        assert!(s.seed_context.is_none());

        // an owed switch note already carries it — one note, not two
        let mut s = switched(vec![
            ChatMsg::new("user", "text", "one"),
            divider(("codex", "Work"), ("claude", "Home"), "n"),
            ChatMsg::new("user", "text", "two"),
        ]);
        truncate(&mut s, 2, Some(Provider::Claude));
        assert_eq!(owed_switch(&s), Some(1));
        assert!(s.seed_context.is_none());
    }

    /// A fork taken while a switch was still owed: the work was the
    /// previous account's, not the one the session had just switched to.
    #[test]
    fn fork_seed_names_the_account_that_did_the_work() {
        let s = session(vec![
            ChatMsg::new("user", "text", "fix the build"),
            reply(Provider::Codex, "Work", "Fixed."),
            divider(("codex", "Work"), ("claude", "Home"), "n"),
        ]);
        let seed = fork_seed(&s, Some(Provider::Claude)).unwrap();
        assert!(seed.contains("from an earlier Codex session"), "{seed}");
        assert!(fork_seed(&session(vec![]), Some(Provider::Claude)).is_none());
    }

    #[test]
    fn stays_within_budget() {
        let long = "x ".repeat(5000);
        let mut msgs = vec![ChatMsg::new("user", "text", &long)];
        for _ in 0..20 {
            msgs.push(ChatMsg::new("user", "text", &long));
            msgs.push(ChatMsg::new("agent", "text", &long));
        }
        let note = render_handoff(&session(msgs), "Claude", false);
        assert!(note.chars().count() <= BUDGET);
    }

    /// A long session used to be cut at the budget mid-plan — losing the
    /// last reply, the stop reason and the closing instruction.
    #[test]
    fn over_budget_notes_keep_their_ending() {
        let words = |n: usize, w: &str| vec![w; n].join(" ");
        let mut turn = ChatMsg::new("agent", "text", words(200, "reply"));
        turn.turn = Some(TurnMeta {
            pre: Some("a".into()),
            post: Some("b".into()),
            files: (0..30)
                .map(|i| FileStat {
                    path: format!("/Users/me/work/some/deeply/nested/project/src/module{i}/file{i}.ts"),
                    status: "M".into(),
                    added: 1,
                    removed: 0,
                })
                .collect(),
            ..Default::default()
        });
        let mut msgs = vec![ChatMsg::new("user", "text", words(120, "task"))];
        for i in 0..5 {
            msgs.push(ChatMsg::new("user", "text", format!("request{i} {}", words(40, "more"))));
            msgs.push(ChatMsg::new("tool", "command", format!("npm run step{i} {}", words(30, "--flag"))));
        }
        let mut plan = ChatMsg::new("plan", "plan", "");
        plan.detail = Some(
            serde_json::to_string(
                &(0..6)
                    .map(|i| PlanItem::new(format!("item{i} {}", words(30, "todo")), "pending"))
                    .collect::<Vec<_>>(),
            )
            .unwrap(),
        );
        msgs.push(plan);
        msgs.push(turn);
        msgs.push(ChatMsg::new("system", "usagelimit", "You've hit your usage limit."));

        let note = render_handoff(&session(msgs), "Codex (account \"Work\")", false);
        assert!(note.chars().count() <= BUDGET, "{} chars", note.chars().count());
        assert!(note.contains("Previous agent's last reply: reply reply"));
        assert!(note.contains("It stopped with: You've hit your usage limit."));
        assert!(note.ends_with("don't redo finished steps."));
        // shrunk, not dropped: the task and the latest request survive
        assert!(note.contains("Task: task task"));
        assert!(note.contains("request4"));
        assert!(note.contains("Open plan items:\n- item0"));
        assert!(note.contains("Files changed so far:"));
    }

    #[test]
    fn truncate_names_the_account_that_did_the_kept_work() {
        // Work (codex) → Home (claude) → Other (kiro); editing the first
        // request after the first switch keeps only Work's work
        let mut s = switched(vec![
            ChatMsg::new("user", "text", "Add PKCE"),
            reply(Provider::Codex, "Work", "Added PKCE checks."),
            divider(("codex", "Work"), ("claude", "Home"), "note 1"),
            ChatMsg::new("user", "text", "Now rate limiting"),
            reply(Provider::Claude, "Home", "Added a limiter."),
            divider(("claude", "Home"), ("pi", "Other"), "note 2"),
            ChatMsg::new("user", "text", "Docs please"),
        ]);
        let re = truncate(&mut s, 3, Some(Provider::Pi)).unwrap();
        assert_eq!((re.from_label.as_str(), re.to_label.as_str()), ("Work", "Other"));
        assert!(re.note.contains("from Codex (account \"Work\")"), "{}", re.note);
        assert!(!re.note.contains("limiter"), "{}", re.note);
        assert_eq!(owed_switch(&s), Some(3));
    }

    #[test]
    fn truncate_refreshes_a_switch_that_is_owed_again() {
        // retrying the first request after a switch: the switch stays the
        // transcript's end, so its note is sent again — rendered from now
        let mut s = switched(vec![
            ChatMsg::new("user", "text", "Add PKCE"),
            reply(Provider::Codex, "Work", "Added PKCE checks."),
            divider(("codex", "Work"), ("claude", "Home"), "OLD NOTE"),
            ChatMsg::new("user", "text", "Now rate limiting"),
            reply(Provider::Claude, "Home", "Added a limiter."),
        ]);
        assert!(truncate(&mut s, 3, Some(Provider::Claude)).is_none());
        let note = s.messages[2].detail.as_deref().unwrap();
        assert_ne!(note, "OLD NOTE");
        assert!(note.contains("Added PKCE checks."), "{note}");
        assert_eq!(owed_switch(&s), Some(2));
    }

    /// Codex reports a command inside its shell wrapper; the note gives the
    /// script itself, unescaped, so the command's own words fit its room.
    #[test]
    fn recent_commands_drop_the_shell_wrapper() {
        assert_eq!(unwrap_shell(r#"/bin/zsh -lc "printf 'x\n' > a && echo \"hi\"""#), r#"printf 'x\n' > a && echo "hi""#);
        assert_eq!(unwrap_shell("bash -c 'it'\\''s done'"), "it's done");
        assert_eq!(unwrap_shell("/usr/bin/sh -c ls -la"), "ls -la");
        // not a wrapper: left as it is
        for c in ["cargo test -c x", "zsh --config x", "git commit -m 'x'", "ls"] {
            assert_eq!(unwrap_shell(c), c);
        }
        let s = session(vec![
            ChatMsg::new("user", "text", "write the notes"),
            ChatMsg::new("tool", "command", r#"/bin/zsh -lc "printf 'TODO\n' > notes.md""#),
        ]);
        let note = render_handoff(&s, "Codex", false);
        assert!(note.contains(r#"Recent commands: `printf 'TODO\n' > notes.md`"#), "{note}");
    }

    fn turn_with(files: &[(&str, &str)]) -> TurnMeta {
        TurnMeta {
            pre: Some("a".into()),
            post: Some("b".into()),
            files: files
                .iter()
                .map(|(p, st)| FileStat { path: (*p).into(), status: (*st).into(), added: 1, removed: 0 })
                .collect(),
            ..Default::default()
        }
    }

    fn command(text: &str, exit: i64, output: &str) -> ChatMsg {
        let mut m = ChatMsg::new("tool", "command", text);
        m.tool = Some(crate::model::ToolMeta {
            id: format!("t-{text}-{exit}"),
            ok: Some(exit == 0),
            exit_code: Some(exit),
            output: Some(output.into()),
            ..Default::default()
        });
        m
    }

    /// 2026-10-22: a switch loses as little as it can. Every request reaches
    /// the next agent, the task keeps its list, and what the agents said
    /// along the way comes too.
    #[test]
    fn keeps_every_request_the_tasks_lines_and_the_replies_along_the_way() {
        let task = "Build the export:\n- CSV and JSON\n- keep the old endpoint\n\n\n- add tests";
        let mut msgs = vec![ChatMsg::new("user", "text", task), ChatMsg::new("agent", "text", "Export added for CSV.")];
        for i in 1..=5 {
            msgs.push(ChatMsg::new("user", "text", format!("change {i}: use semicolons")));
            msgs.push(ChatMsg::new("agent", "text", format!("Done with change {i}.")));
        }
        let note = render_handoff(&session(msgs), "Codex", false);
        // the list stays a list; three blank lines fold to one
        assert!(note.contains("Task: Build the export:\n- CSV and JSON\n- keep the old endpoint\n\n- add tests\n"), "{note}");
        for i in 1..=5 {
            assert!(note.contains(&format!("- change {i}: use semicolons\n")), "{note}");
        }
        // each request's reply, oldest first; the last one is quoted at the end instead
        let earlier = note.split("Earlier replies:\n").nth(1).expect(&note);
        assert!(earlier.starts_with("- Export added for CSV.\n- Done with change 1."), "{note}");
        assert!(!earlier.split("Previous agent's").next().unwrap().contains("Done with change 5."), "{note}");
        assert!(note.contains("Previous agent's last reply: Done with change 5."));
        assert!(!note.contains("earlier not shown"));
    }

    #[test]
    fn says_how_files_changed_folded_across_turns() {
        let mut a = ChatMsg::new("agent", "text", "first");
        a.turn = Some(turn_with(&[("src/new.ts", "A"), ("src/gone.ts", "D"), ("src/edit.ts", "M"), ("tmp/scratch.txt", "A")]));
        let mut b = ChatMsg::new("agent", "text", "second");
        // edited after it was added: still new; added and deleted again: never existed
        b.turn = Some(turn_with(&[("src/new.ts", "M"), ("tmp/scratch.txt", "D"), ("src/gone.ts", "A")]));
        let note = render_handoff(
            &session(vec![ChatMsg::new("user", "text", "go"), a, ChatMsg::new("user", "text", "more"), b]),
            "Codex",
            false,
        );
        assert!(note.contains("Files changed so far: src/new.ts (new), src/gone.ts, src/edit.ts\n"), "{note}");
        assert!(!note.contains("scratch"), "{note}");
    }

    #[test]
    fn commands_say_how_they_ended_and_the_last_failure_is_quoted() {
        let s = session(vec![
            ChatMsg::new("user", "text", "fix the tests"),
            command("npm run lint", 0, "ok"),
            command("npm test", 1, "\u{1b}[31mFAIL\u{1b}[0m test/a.test.ts\n  expected 2, got 3\n```nested```"),
            ChatMsg::new("system", "usagelimit", "You've hit your usage limit."),
        ]);
        let note = render_handoff(&s, "Codex", true);
        assert!(note.contains("Recent commands: `npm run lint`, `npm test` (exit 1)\n"), "{note}");
        // colours out, the fence in the output can't close the note's
        assert!(
            note.contains("Last failure, `npm test` (exit 1):\n```\nFAIL test/a.test.ts\n  expected 2, got 3\n'''nested'''\n```\n"),
            "{note}"
        );
        // a later run of the same command that passed: nothing left failing
        let s = session(vec![
            ChatMsg::new("user", "text", "fix the tests"),
            command("npm test", 1, "FAIL"),
            command("npm test", 0, "PASS"),
        ]);
        assert!(!render_handoff(&s, "Codex", false).contains("Last failure"));
        // an earlier request's failure is not this turn's
        let s = session(vec![
            ChatMsg::new("user", "text", "first"),
            command("npm test", 1, "FAIL old"),
            ChatMsg::new("user", "text", "now the docs"),
        ]);
        assert!(!render_handoff(&s, "Codex", false).contains("FAIL old"));
        // a message that joined the turn after the failure: still this turn's
        let s = session(vec![
            ChatMsg::new("user", "text", "fix the tests"),
            command("npm test", 1, "FAIL steered"),
            ChatMsg::new("user", crate::model::STEERED_KIND, "only the unit tests"),
            ChatMsg::new("system", "usagelimit", "You've hit your usage limit."),
        ]);
        assert!(render_handoff(&s, "Codex", false).contains("FAIL steered"));
    }

    #[test]
    fn a_failed_project_check_is_the_failure_it_quotes() {
        let mut a = ChatMsg::new("agent", "text", "Done.");
        a.turn = Some(TurnMeta {
            check: Some(crate::check::CheckResult {
                command: "cargo test".into(),
                ok: false,
                code: Some(101),
                tail: "test it_works ... FAILED".into(),
                ..Default::default()
            }),
            ..Default::default()
        });
        let note = render_handoff(&session(vec![ChatMsg::new("user", "text", "go"), a]), "Claude", false);
        assert!(note.contains("Last failure, the project check `cargo test`:\n```\ntest it_works ... FAILED\n```\n"), "{note}");
    }

    /// A long session: within the budget, the end whole, the task and the
    /// newest requests kept, and the note says what it had to leave out.
    #[test]
    fn a_long_session_stays_within_budget_and_says_what_it_left_out() {
        let mut msgs = vec![ChatMsg::new("user", "text", "spec ".repeat(600))];
        for i in 0..40 {
            msgs.push(ChatMsg::new("user", "text", format!("request{i} {}", "detail ".repeat(80))));
            let mut r = ChatMsg::new("agent", "text", format!("reply{i} {}", "words ".repeat(80)));
            r.turn = Some(turn_with(&[(&format!("src/file{i}.ts"), "M")]));
            msgs.push(r);
            msgs.push(command(&format!("npm test -- {i}"), 0, "ok"));
        }
        msgs.push(ChatMsg::new("system", "usagelimit", "You've hit your usage limit."));
        let note = render_handoff(&session(msgs), "Codex", false);
        assert!(note.chars().count() <= BUDGET, "{} chars", note.chars().count());
        assert!(note.contains("Task: spec spec"));
        assert!(note.contains("request39"), "{note}");
        assert!(note.contains("earlier not shown"), "{note}");
        assert!(note.contains("Previous agent's last reply: reply39"));
        assert!(note.ends_with("don't redo finished steps."));
        assert!(note.contains("It stopped with: You've hit your usage limit."));
    }

    #[test]
    fn a_plan_seeds_a_fresh_session() {
        let item = |text: &str, status: &str| PlanItem { text: text.into(), status: status.into(), blocked: false };
        let items = vec![item("Read the middleware", "completed"), item("Verify the\nchallenge", "in_progress"), item("Add tests", "pending")];
        let mut plan = ChatMsg::new("plan", "plan", "1/3");
        plan.detail = Some(serde_json::to_string(&items).unwrap());
        let s = session(vec![
            ChatMsg::new("user", "text", "Refactor auth to use PKCE\n- keep the API"),
            ChatMsg::new("agent", "text", "Done with the first pass."),
            ChatMsg::new("user", "text", "Now plan the tests"),
            plan,
            ChatMsg::new("agent", "text", "Here is the plan."),
            ChatMsg::new("user", "text", "a later request the plan never saw"),
            ChatMsg::new("agent", "text", "a later reply"),
        ]);
        let seed = plan_seed(&s, 3, &items, Some(Provider::Claude)).unwrap();
        assert!(seed.starts_with("[Plan] This session starts from a plan made in an earlier Claude session"), "{seed}");
        assert!(seed.contains("Task: Refactor auth to use PKCE\n- keep the API"));
        assert!(seed.contains("Latest request: Now plan the tests"));
        assert!(seed.contains("1. Read the middleware (done)\n2. Verify the challenge (in progress)\n3. Add tests\n"));
        assert!(seed.contains("The reply that came with the plan: Here is the plan."));
        assert!(!seed.contains("later"), "only what the plan was made from");
        assert!(plan_seed(&s, 3, &[], None).is_none());
        // a long plan stays bounded
        let many: Vec<PlanItem> = (0..100).map(|i| item(&format!("step {i} {}", "x".repeat(500)), "pending")).collect();
        let long = plan_seed(&s, 3, &many, None).unwrap();
        assert!(long.contains("(+60 more)") && long.chars().count() < 16_000);
    }

    /// A note that had to leave rows out says where they are, but only to an
    /// agent that has Renviel's tools, and only when something was left out.
    #[test]
    fn a_shortened_note_points_at_session_read_for_the_rest() {
        let pointer = "session_read with session_id=\"s\"";
        let mut long = vec![ChatMsg::new("user", "text", "spec ".repeat(600))];
        for i in 0..40 {
            long.push(ChatMsg::new("user", "text", format!("request{i} {}", "detail ".repeat(80))));
            long.push(ChatMsg::new("agent", "text", format!("reply{i} {}", "words ".repeat(80))));
        }
        let long = session(long);
        let note = render_handoff_for(&long, "Codex", false, true);
        assert!(note.contains(pointer), "{note}");
        assert!(note.chars().count() <= BUDGET, "{} chars", note.chars().count());
        assert!(note.ends_with("don't redo finished steps."));
        // no tools: no pointer
        assert!(!render_handoff_for(&long, "Codex", false, false).contains("session_read"));
        assert!(!render_handoff(&long, "Codex", false).contains("session_read"));
        // a short conversation fits whole: nothing to point at
        let short = session(vec![
            ChatMsg::new("user", "text", "fix the login bug"),
            ChatMsg::new("agent", "text", "Fixed in auth.ts"),
        ]);
        assert!(!render_handoff_for(&short, "Codex", false, true).contains("session_read"));
        // one long request is cut even in the fullest note
        let cut = session(vec![
            ChatMsg::new("user", "text", "fix it"),
            ChatMsg::new("user", "text", "x".repeat(REQUEST_CHARS + 10)),
        ]);
        assert!(render_handoff_for(&cut, "Codex", false, true).contains(pointer));
    }
}
