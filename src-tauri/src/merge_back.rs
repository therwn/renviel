//! Work that moves between sessions without a model call: a plan goes to a
//! fresh session ("Implement in a new session", the plan card) and a fork's
//! work goes back to the session it came from ("Carry back to the original…",
//! the fork banner). Both end in text the person reads and sends: a seed that
//! rides on the new session's first message, a note in the source's draft.

use tauri::State;

use crate::handoff;
use crate::model::{ChatMsg, PlanItem, Provider, Session};

/// A new, empty session on `src`'s account and folder (model, effort, web
/// search, extra folders, branch folder kept) whose first turn carries `seed`.
fn seeded_from(src: &Session, title: String, seed: String) -> Session {
    let mut s = crate::new_session(src.profile_id.clone(), src.workdir.clone());
    s.title = title;
    s.model = src.model.clone();
    // (Codex's persistent mode is picked in the chat it runs in)
    s.effort = src.effort.clone().filter(|e| e != crate::catalog::CODEX_PERSISTENT);
    s.web_search = src.web_search;
    s.extra_dirs = src.extra_dirs.clone();
    s.worktree = src.worktree.clone();
    s.seed_context = Some(seed);
    s
}

/// The plan card's "Implement in a new session": the plan on message `index`
/// becomes the seed of a new session (`handoff::plan_seed`). Nothing is sent;
/// the app opens the session with a short message in its draft.
pub fn plan_session(src: &Session, index: usize, own: Option<Provider>) -> Result<Session, String> {
    let row = src.messages.get(index).filter(|m| m.role == "plan").ok_or("this message holds no plan")?;
    let items: Vec<PlanItem> = row.detail.as_deref().and_then(|d| serde_json::from_str(d).ok()).unwrap_or_default();
    let seed = handoff::plan_seed(src, index, &items, own).ok_or("this plan has no items")?;
    let title: String = format!("Plan: {}", src.title).chars().take(120).collect();
    Ok(seeded_from(src, title, seed))
}

/// `kind` = "plan" (the only kind so far): a new session from the plan on
/// message `index` of `session_id`.
#[tauri::command]
pub fn seed_session_from(session_id: String, kind: String, index: usize, state: State<crate::AppState>) -> Result<Session, String> {
    if kind != "plan" {
        return Err(format!("unknown seed kind: {kind}"));
    }
    let mut st = state.store.lock().unwrap();
    let src = st.sessions.get(&session_id).cloned().ok_or("session not found")?;
    let own = st.profile(&src.profile_id).map(|p| p.provider);
    let s = plan_session(&src, index, own)?;
    st.sessions.insert(s.id.clone(), s.clone());
    st.save_session(&s);
    Ok(s)
}

/// What "Carry back to the original…" puts in the source session's draft.
#[derive(serde::Serialize)]
pub struct MergeBack {
    pub parent: String,
    pub note: String,
}

const BUDGET: usize = 4000;

/// How many leading messages the fork still shares with its source: a fork
/// copies the source's transcript up to the fork point (pins cleared), so the
/// rest of it is what the fork did on its own. A source cut back since then
/// shares less, and the note carries what it no longer holds.
fn shared(fork: &[ChatMsg], parent: &[ChatMsg]) -> usize {
    fork.iter()
        .zip(parent)
        .take_while(|(a, b)| a.role == b.role && a.kind == b.kind && a.ts == b.ts && a.text == b.text)
        .count()
}

/// The fork's own work as one note for its source: its requests, the replies,
/// the files it changed, its commands and its last reply, within `BUDGET`
/// characters. Over budget the least important part shrinks a rendering at a
/// time (the handoff's rule); a line is never cut half way, whole lines go.
pub fn merge_note(fork: &Session, parent: &Session, own: Option<Provider>) -> Result<String, String> {
    let rest = &fork.messages[shared(&fork.messages, &parent.messages)..];
    let requests: Vec<String> = rest.iter().filter(|m| m.role == "user").map(|m| m.text.clone()).collect();
    if requests.is_empty() {
        return Err("merge:nothing".into());
    }
    let who = own.map(|p| format!(" on {}", handoff::provider_name(p))).unwrap_or_default();
    let title = handoff::clip(&fork.title, 80);
    let header = format!(
        "[From a fork] A fork of this conversation (\"{title}\"{who}) went on after it was forked. What it did, for you to take into account:\n"
    );
    let last = rest.iter().rposition(|m| m.role == "agent" && m.kind == "text");
    let same_folder = crate::same_folder(&fork.workdir, &parent.workdir);
    let mut tail = String::new();
    if let Some(i) = last {
        tail.push_str(&format!("The fork's last reply: {}\n", handoff::clip_block(&rest[i].text, 1200)));
    }
    tail.push_str(&if same_folder {
        "\nIts file changes are in this workspace already: check the files before relying on them.".to_string()
    } else {
        format!(
            "\nIt worked in {}: its file changes are there, not in this folder.",
            handoff::clip_path(&fork.workdir.display().to_string(), 160)
        )
    });

    let b = handoff::bullets;
    let reqs = vec![
        b("Requests in the fork", &requests, requests.len(), 500),
        b("Requests in the fork", &requests, 6, 200),
        b("Requests in the fork", &requests, 3, 100),
        b("Requests in the fork", &requests, 1, 80),
    ];
    let replies = handoff::earlier_replies(rest, last);
    let replies = vec![
        b("Replies in the fork", &replies, 6, 300),
        b("Replies in the fork", &replies, 3, 140),
        b("Replies in the fork", &replies, 1, 100),
        String::new(),
    ];
    let files = handoff::changed_files(rest);
    let file_line = |count: usize, n: usize| {
        if files.is_empty() {
            return String::new();
        }
        let shown: Vec<String> = files
            .iter()
            .take(count)
            .map(|(f, how)| match how {
                Some(how) => format!("{} ({how})", handoff::clip_path(f, n)),
                None => handoff::clip_path(f, n),
            })
            .collect();
        let more = files.len() - shown.len();
        let more = if more > 0 { format!(" (+{more} more)") } else { String::new() };
        format!("Files the fork changed: {}{more}\n", shown.join(", "))
    };
    let files = vec![file_line(40, 120), file_line(12, 80), file_line(4, 60), format!("Files the fork changed: {}\n", files.len())];
    let cmds = handoff::recent_commands(rest);
    let cmd_line = |count: usize, n: usize| {
        if cmds.is_empty() || count == 0 {
            return String::new();
        }
        let skip = cmds.len().saturating_sub(count);
        let shown: Vec<String> = cmds[skip..]
            .iter()
            .map(|(c, how)| match how {
                Some(how) => format!("`{}` ({how})", handoff::clip(c, n)),
                None => format!("`{}`", handoff::clip(c, n)),
            })
            .collect();
        format!("Commands the fork ran: {}\n", shown.join(", "))
    };
    let cmds = vec![cmd_line(8, 120), cmd_line(4, 80), cmd_line(2, 60), String::new()];

    // display order; PRIORITY = most important first
    let sections = [reqs, replies, files, cmds];
    const PRIORITY: [usize; 4] = [0, 2, 1, 3];
    let mut pick = [0usize; 4];
    let fixed = header.chars().count() + tail.chars().count();
    let size = |pick: &[usize; 4]| fixed + sections.iter().zip(pick).map(|(v, &i)| v[i].chars().count()).sum::<usize>();
    while size(&pick) > BUDGET {
        let Some(i) = PRIORITY.iter().rev().copied().filter(|&i| pick[i] + 1 < sections[i].len()).min_by_key(|&i| pick[i]) else {
            break;
        };
        pick[i] += 1;
    }
    let mut head = header;
    for (v, &i) in sections.iter().zip(&pick) {
        head.push_str(&v[i]);
    }
    let mut note = format!("{head}\n{tail}");
    // only an absurd title gets here: whole lines go from the end of the head
    while note.chars().count() > BUDGET {
        let Some(cut) = head.trim_end_matches('\n').rfind('\n') else { break };
        head.truncate(cut + 1);
        note = format!("{head}\n{tail}");
    }
    Ok(note)
}

/// "Carry back to the original…" on a fork: the note for its source's draft.
#[tauri::command]
pub fn merge_back_note(fork_id: String, state: State<crate::AppState>) -> Result<MergeBack, String> {
    let st = state.store.lock().unwrap();
    let fork = st.sessions.get(&fork_id).ok_or("session not found")?;
    let parent_id = fork.forked_from.clone().ok_or("merge:no-parent")?;
    let parent = st.sessions.get(&parent_id).ok_or("merge:no-parent")?;
    let own = st.profile(&fork.profile_id).map(|p| p.provider);
    Ok(MergeBack { note: merge_note(fork, parent, own)?, parent: parent_id })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{FileStat, ToolMeta, TurnMeta};

    fn at(role: &str, kind: &str, text: &str, ts: i64) -> ChatMsg {
        let mut m = ChatMsg::new(role, kind, text);
        m.ts = ts;
        m
    }

    /// Codex's persistent mode stays in the chat it was picked in
    #[test]
    fn a_seeded_session_takes_the_effort_but_not_persistent() {
        let mut src = crate::new_session("p".into(), "/work/app".into());
        for (picked, taken) in [("high", Some("high")), (crate::catalog::CODEX_PERSISTENT, None)] {
            src.effort = Some(picked.into());
            assert_eq!(seeded_from(&src, "t".into(), "seed".into()).effort.as_deref(), taken);
        }
    }

    /// a source of two turns and a fork of its first that went on twice
    fn pair() -> (Session, Session) {
        let mut parent = crate::new_session("p".into(), "/work/app".into());
        *parent.messages = vec![
            at("user", "text", "Add a settings page", 1),
            at("agent", "text", "Added it.", 2),
            at("user", "text", "parent's own later request", 3),
            at("agent", "text", "parent's own later reply", 4),
        ];
        let mut fork = parent.clone();
        fork.id = "fork".into();
        fork.title = "Settings ⑂".into();
        fork.forked_from = Some(parent.id.clone());
        fork.messages.truncate(2);
        fork.messages[0].pinned = false;
        fork.messages.push(at("user", "text", "Try a dropdown instead", 10));
        let mut cmd = at("tool", "command", "npm test", 11);
        cmd.tool = Some(ToolMeta { exit_code: Some(1), ..Default::default() });
        fork.messages.push(cmd);
        let mut r = at("agent", "text", "Switched to a dropdown; one test fails.", 12);
        r.turn = Some(TurnMeta {
            pre: Some("a".into()),
            post: Some("b".into()),
            files: vec![FileStat { path: "src/settings.tsx".into(), status: "M".into(), added: 3, removed: 1 }],
            ..Default::default()
        });
        fork.messages.push(r);
        fork.messages.push(at("user", "text", "Fix the failing test", 13));
        fork.messages.push(at("agent", "text", "Fixed. All tests pass.", 14));
        (fork, parent)
    }

    #[test]
    fn the_copied_prefix_is_skipped() {
        let (fork, parent) = pair();
        assert_eq!(shared(&fork.messages, &parent.messages), 2);
        let note = merge_note(&fork, &parent, Some(crate::model::Provider::Claude)).unwrap();
        assert!(note.starts_with("[From a fork] A fork of this conversation (\"Settings ⑂\" on Claude)"), "{note}");
        assert!(note.contains("- Try a dropdown instead\n- Fix the failing test\n"), "{note}");
        assert!(!note.contains("Add a settings page") && !note.contains("parent's own"), "{note}");
        assert!(note.contains("Replies in the fork:\n- Switched to a dropdown; one test fails."));
        assert!(note.contains("Files the fork changed: src/settings.tsx"));
        assert!(note.contains("Commands the fork ran: `npm test` (exit 1)"));
        assert!(note.contains("The fork's last reply: Fixed. All tests pass."));
        assert!(note.ends_with("check the files before relying on them."));
        // a fork in another folder says where its files are
        let mut away = fork.clone();
        away.workdir = "/work/other".into();
        assert!(merge_note(&away, &parent, None).unwrap().contains("It worked in /work/other"));
    }

    #[test]
    fn a_fork_with_nothing_new_says_so() {
        let (mut fork, parent) = pair();
        fork.messages.truncate(2);
        assert_eq!(merge_note(&fork, &parent, None).unwrap_err(), "merge:nothing");
    }

    #[test]
    fn the_budget_holds_and_no_line_is_cut() {
        let (mut fork, parent) = pair();
        for i in 0..60 {
            fork.messages.push(at("user", "text", &format!("request {i} {}", "word ".repeat(150)), 100 + i));
            fork.messages.push(at("tool", "command", &format!("cargo test case_{i} {}", "x".repeat(200)), 200 + i));
            fork.messages.push(at("agent", "text", &format!("reply {i} {}", "said ".repeat(150)), 300 + i));
        }
        let note = merge_note(&fork, &parent, None).unwrap();
        assert!(note.chars().count() <= BUDGET, "{}", note.chars().count());
        assert!(note.contains("earlier not shown"));
        assert!(note.ends_with("check the files before relying on them."));
        // every line is whole: a cut line would end without its closing mark
        for line in note.lines().filter(|l| l.starts_with("Commands")) {
            assert!(line.ends_with('`') || line.ends_with(')'), "{line}");
        }
        // an absurd title: whole lines go, never half of one
        fork.title = "t".repeat(10_000);
        let note = merge_note(&fork, &parent, None).unwrap();
        assert!(note.chars().count() <= BUDGET);
    }

    #[test]
    fn a_plan_opens_an_empty_session_on_the_same_account_and_folder() {
        let mut src = crate::new_session("p".into(), "/work/app".into());
        src.title = "Refactor auth".into();
        src.model = Some("opus".into());
        src.extra_dirs = vec!["/work/lib".into()];
        src.cli_session_id = Some("thread".into());
        let mut plan = ChatMsg::new("plan", "plan", "0/1");
        plan.detail = Some(r#"[{"text":"Add tests","status":"pending"}]"#.into());
        *src.messages = vec![ChatMsg::new("user", "text", "plan it"), plan, ChatMsg::new("agent", "text", "planned")];
        let s = plan_session(&src, 1, None).unwrap();
        assert_ne!(s.id, src.id);
        assert_eq!((s.profile_id.as_str(), s.workdir.to_str().unwrap()), ("p", "/work/app"));
        assert_eq!(s.model.as_deref(), Some("opus"));
        assert_eq!(s.extra_dirs, src.extra_dirs);
        assert!(s.messages.is_empty() && s.cli_session_id.is_none() && s.forked_from.is_none());
        assert_eq!(s.title, "Plan: Refactor auth");
        assert!(s.seed_context.unwrap().contains("1. Add tests"));
        assert!(plan_session(&src, 0, None).is_err(), "not a plan row");
        src.messages[1].detail = Some("[]".into());
        assert!(plan_session(&src, 1, None).is_err(), "an empty plan");
    }
}
