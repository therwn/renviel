//! Side questions (`/btw`, ⌘;): a question about the session's work, asked
//! of the session's own account without adding to the conversation. It runs
//! like the commit-text side run (git_text.rs): read-only, silent, the answer
//! returned as the command's value. Where the CLI can branch a session
//! ([`plan`]: Claude `--resume <id> --fork-session`, OpenCode `-s <id>
//! --fork`), the question goes to a fork of the session's own CLI context, so
//! the account sees the whole conversation; Claude's fork is also run with
//! `--no-session-persistence` (nothing is written, the main transcript stays
//! byte for byte). OpenCode's fork has no such flag Renviel knows of, so each
//! forked question leaves a copy of the conversation in that account's own
//! OpenCode session list (OpenCode's storage, not Renviel's; the main session
//! is not touched). Elsewhere it is a throwaway view with the handoff note as
//! context. Renviel stores nothing of it; the webview keeps the side thread
//! until the window closes and sends the earlier exchanges back with each
//! question. It may run while the main turn does (it only reads).
//! [`answer`] runs it: the fork, then the note once more when the fork fails.

use crate::model::{Provider, Session};
use serde::{Deserialize, Serialize};

/// running-map key suffix: `<session id>::side` (silent: `main::emit_event`)
pub const KEY_SUFFIX: &str = "::side";

pub fn is_key(key: &str) -> bool {
    key.ends_with(KEY_SUFFIX)
}

/// earlier exchanges sent back with a question (the newest kept)
const MAX_HISTORY: usize = 6;
/// characters of one question or answer the prompt carries
const MAX_TEXT: usize = 4000;

#[derive(Deserialize, Clone)]
pub struct Exchange {
    pub question: String,
    pub answer: String,
}

fn clip(s: &str) -> String {
    let s = s.trim();
    match s.char_indices().nth(MAX_TEXT) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_string(),
    }
}

/// Why the session can't fork its CLI context now, if it can't: None = it
/// can. `Some(None)`: no fork to speak of (a CLI that doesn't branch a
/// resumed session, a session without a CLI session yet). `Some(Some(why))`:
/// the CLI could branch it, but not now:
/// - an edit / retry / rewind the CLI still has to make (`cli_rewind`), or a
///   seed the next turn carries (`seed_context`): the CLI session doesn't
///   hold the conversation as the person sees it until then ([`NoteWhy::Edited`]);
/// - the main turn runs on a CLI other than Claude ([`NoteWhy::Running`]):
///   Claude's fork of a transcript mid-tool-call reads the call as
///   interrupted and leaves the running turn alone (claude 2.1.326,
///   offline); OpenCode's wasn't tried, so it gets the note then.
fn cannot_fork(provider: Provider, session: &Session, main_running: bool) -> Option<Option<NoteWhy>> {
    if !provider.native_fork() || session.cli_session_id.is_none() {
        return Some(None);
    }
    if session.cli_rewind.is_some() || session.seed_context.is_some() {
        return Some(Some(NoteWhy::Edited));
    }
    if main_running && provider != Provider::Claude {
        return Some(Some(NoteWhy::Running));
    }
    None
}

/// Whether the side question forks the session's own CLI context instead of
/// answering from the handoff note ([`cannot_fork`] says why not), before
/// the size check of [`plan`] (which the app goes by; this is the tests')
#[cfg(test)]
pub fn forks(provider: Provider, session: &Session, main_running: bool) -> bool {
    cannot_fork(provider, session, main_running).is_none()
}

/// Above this many tokens in the session's context ([`context_size`]) a
/// side question answers from the note even where it could fork: the fork's tool list and system prompt differ from the main turn's
/// (read-only, no web, MCP Off), so the CLI's prompt cache never matches and
/// every forked question reads the whole conversation again, uncached, from
/// the person's plan (claude 2.1.326 against fake-anthropic: 12 tools in the
/// main requests, 11 in the fork's). A note costs a few thousand tokens.
pub const FORK_MAX_CONTEXT: u64 = 64_000;

/// Why a side question answered from the note though its CLI can fork
#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum NoteWhy {
    /// the conversation is past [`FORK_MAX_CONTEXT`]
    Long,
    /// no turn said how long the conversation is ([`context_size`]), so it
    /// might be long: a fork could re-read any amount
    Unknown,
    /// the fork wrote nothing, or ended on an error that isn't a usage limit
    /// (the CLI lost the session, the prompt was too long for the window,
    /// ...): asked again on the note
    ForkFailed,
    /// a turn of a CLI other than Claude is running (see [`cannot_fork`])
    Running,
    /// an edit or rewind waits for the next turn (see [`cannot_fork`])
    Edited,
}

/// How a side question runs: on a fork of the session's own CLI context,
/// or on the note (with the reason when it could have forked).
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Plan {
    Fork,
    Note(Option<NoteWhy>),
}

/// `live_fill`: the running main turn's latest context fill
/// (`main::RunEntry::fill`), None when no turn runs or it hasn't said yet.
/// A Claude turn may be forked mid-turn, and a long agentic turn can be far
/// past the last finished turn's reading by then: the larger count wins.
pub fn plan(provider: Provider, session: &Session, main_running: bool, live_fill: Option<u64>) -> Plan {
    if let Some(why) = cannot_fork(provider, session, main_running) {
        return Plan::Note(why);
    }
    let live = live_fill.filter(|_| main_running);
    match context_size(session).max(live) {
        Some(n) if n <= FORK_MAX_CONTEXT => Plan::Fork,
        Some(_) => Plan::Note(Some(NoteWhy::Long)),
        None => Plan::Note(Some(NoteWhy::Unknown)),
    }
}

/// How many tokens the session's CLI context holds, as best known: the
/// reading after the last turn (`context_used`); without one the newest
/// turn that says: its own size (`TurnMeta::context`, kept when a model
/// change or an undone switch clears the reading, and the only count
/// OpenCode gives, as it names no window), else its input tokens (every
/// request of the turn summed, so at least the context: the cap errs toward
/// the note). A second opinion's answer is another account's run, not this
/// CLI session's. None: no turn said.
pub fn context_size(session: &Session) -> Option<u64> {
    session.context_used.or_else(|| {
        session
            .messages
            .iter()
            .rev()
            .filter(|m| m.kind != "second")
            .filter_map(|m| m.turn.as_ref())
            .find_map(|t| t.context.or((t.tokens_in > 0).then_some(t.tokens_in)))
    })
}

/// One attempt of a side question: on a fork of the session's own CLI
/// context, or on the handoff note.
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Attempt {
    Fork,
    Note,
}

/// What an attempt came back with (main.rs `AttemptResult`, in short).
#[derive(Debug, Default, Clone)]
pub struct Ran {
    /// the account's text, all of it (interim text included)
    pub text: String,
    /// the attempt ended on an error, one no later success cleared
    /// (`AttemptResult::saw_error`)
    pub failed: bool,
    /// (message, is_usage_limit) of the latest error
    pub last_error: Option<(String, bool)>,
}

impl Ran {
    fn limit(&self) -> bool {
        self.last_error.as_ref().is_some_and(|(_, limit)| *limit)
    }
}

/// After a forked attempt: ask again on the note? When the fork wrote
/// nothing, or ended on an error after only interim text ("Let me check that
/// file.", then "Prompt is too long" or an API error: that text answers
/// nothing), unless it was stopped or hit a usage limit (the note would hit
/// it too). A main turn fails in the same cases, but a side question is the
/// moment the person asks what is going on, and it answered on the note
/// before forks existed.
pub fn falls_back(ran: &Ran, cancelled: bool) -> bool {
    (ran.text.trim().is_empty() || ran.failed) && !cancelled && !ran.limit()
}

/// A side question from start to end: the planned attempt (`run` builds and
/// spawns the CLI), after a fork that fails ([`falls_back`]) the note once
/// more in the same `<sid>::side` claim, then the command's value.
/// `cancelled` reads the claim's Stop: a Stop during an attempt or right
/// after the fork ends it with "stopped" and starts nothing more. A fork
/// that ended on a usage limit returns the limit, not the interim text
/// before it.
/// (`run` returns a plain future rather than being an async closure: the
/// Tauri command's future must be `Send`, which an async closure's borrowing
/// future can't show the compiler for every lifetime.)
pub async fn answer<F: std::future::Future<Output = Ran>>(
    plan: Plan,
    mut run: impl FnMut(Attempt) -> F,
    cancelled: impl Fn() -> bool,
) -> Result<Answer, String> {
    let (mut forked, mut note) = match plan {
        Plan::Fork => (true, None),
        Plan::Note(why) => (false, why),
    };
    let mut ran = run(if forked { Attempt::Fork } else { Attempt::Note }).await;
    if forked && falls_back(&ran, cancelled()) {
        eprintln!("side question: the fork failed ({}), asking on the note", ran.last_error.as_ref().map_or("no text", |(m, _)| m.as_str()));
        (forked, note) = (false, Some(NoteWhy::ForkFailed));
        if cancelled() {
            return Err("stopped".into());
        }
        ran = run(Attempt::Note).await;
    }
    if cancelled() {
        return Err("stopped".into());
    }
    let text = ran.text.trim().to_string();
    if text.is_empty() || (forked && ran.failed) {
        return Err(ran.last_error.map(|(m, _)| m).unwrap_or_else(|| "the account wrote nothing".into()));
    }
    Ok(Answer { text, forked, note })
}

/// The command's value: the answer, whether it came from a fork of the
/// session's own context (`forked`) or from the handoff note, and why the
/// note when the CLI could have forked (`note`).
#[derive(Serialize, Debug, PartialEq)]
pub struct Answer {
    pub text: String,
    pub forked: bool,
    pub note: Option<NoteWhy>,
}

/// The side run's prompt: the session's handoff note, the earlier side
/// exchanges (newest `MAX_HISTORY`), then the question.
pub fn build_prompt(context: &str, history: &[Exchange], question: &str) -> String {
    let mut out = format!("{context}\n\n---\n{}", instructions(false));
    push_tail(&mut out, history, question);
    out
}

/// The prompt of a forked side run: the conversation is the CLI's own
/// context, so no note; a one-shot note the main turn hasn't carried yet
/// (`pending_note`, e.g. "the user undid your last turn") comes first.
pub fn build_fork_prompt(pending_note: Option<&str>, history: &[Exchange], question: &str) -> String {
    let mut out = String::new();
    if let Some(n) = pending_note.map(str::trim).filter(|n| !n.is_empty()) {
        out.push_str(&format!("{}\n\n", clip(n)));
    }
    out.push_str(instructions(true));
    push_tail(&mut out, history, question);
    out
}

fn instructions(forked: bool) -> &'static str {
    if forked {
        "Side question. The person asks you something about this conversation while the main \
         agent may still be working on it; a tool call shown as interrupted may still be running \
         there. This is a branch: your answer stays out of the main conversation. Do not modify \
         files or run commands that change anything; read what you need. Answer briefly and \
         directly."
    } else {
        "Side question. The person asks you something about this task while the main agent may \
         still be working on it. Your answer stays out of the main conversation. Do not modify \
         files or run commands that change anything; read what you need. Answer briefly and \
         directly."
    }
}

fn push_tail(out: &mut String, history: &[Exchange], question: &str) {
    let start = history.len().saturating_sub(MAX_HISTORY);
    if start < history.len() {
        out.push_str("\n\nEarlier side questions:");
        for e in &history[start..] {
            out.push_str(&format!("\n\nQ: {}\nA: {}", clip(&e.question), clip(&e.answer)));
        }
    }
    out.push_str(&format!("\n\nQuestion: {}", clip(question)));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_key_is_its_own() {
        assert!(is_key("s1::side"));
        assert!(!is_key("s1::second") && !is_key("s1"));
    }

    #[test]
    fn the_prompt_carries_the_note_the_last_exchanges_and_the_question() {
        let hist: Vec<Exchange> = (0..9)
            .map(|i| Exchange { question: format!("q{i}"), answer: format!("a{i}") })
            .collect();
        let p = build_prompt("[Handoff] note", &hist, "  why this file?  ");
        assert!(p.starts_with("[Handoff] note"));
        assert!(p.contains("Do not modify files"));
        // the newest six only, oldest of them first
        assert!(!p.contains("Q: q2\n") && p.contains("Q: q3\nA: a3") && p.contains("Q: q8\nA: a8"));
        assert!(p.ends_with("Question: why this file?"));
        let long = "x".repeat(MAX_TEXT + 50);
        assert!(build_prompt("", &[], &long).ends_with('…'));
    }

    #[test]
    fn a_fork_prompt_has_no_note_but_the_pending_one_the_exchanges_and_the_question() {
        let hist = vec![Exchange { question: "q0".into(), answer: "a0".into() }];
        let p = build_fork_prompt(None, &hist, " which test? ");
        assert!(p.starts_with("Side question.") && p.contains("This is a branch") && p.contains("Do not modify files"));
        assert!(p.contains("Q: q0\nA: a0") && p.ends_with("Question: which test?"));
        let p = build_fork_prompt(Some(" [the user undid your last turn] "), &[], "q");
        assert!(p.starts_with("[the user undid your last turn]\n\nSide question."));
        assert!(build_fork_prompt(Some("  "), &[], "q").starts_with("Side question."));
    }

    /// Only a CLI that branches a resumed session, with one that holds the
    /// whole conversation; mid-turn only Claude (the one tried).
    #[test]
    fn it_forks_only_the_cli_context_that_holds_the_conversation() {
        let mut s = crate::new_session("p".into(), std::env::temp_dir());
        assert!(!forks(Provider::Claude, &s, false), "no CLI session yet: the note");
        s.cli_session_id = Some("c1".into());
        assert!(forks(Provider::Claude, &s, false) && forks(Provider::Claude, &s, true));
        assert!(forks(Provider::OpenCode, &s, false) && !forks(Provider::OpenCode, &s, true));
        for p in [Provider::Codex, Provider::Cursor, Provider::Copilot, Provider::Grok, Provider::Pi, Provider::Antigravity] {
            assert!(!forks(p, &s, false), "{p:?}");
        }
        let mut seeded = s.clone();
        seeded.seed_context = Some("[Fork] note".into());
        assert!(!forks(Provider::Claude, &seeded, false));
        let mut rewound = s.clone();
        rewound.cli_rewind = Some(crate::claude_rewind::CliRewind { expect: vec!["two".into()], provider: Some(Provider::Claude), fallback: None });
        assert!(!forks(Provider::Claude, &rewound, false), "the CLI session still holds the dropped turns");
    }

    /// A long conversation answers from the note (a fork reads it all again,
    /// uncached); a session that can't fork says no reason.
    #[test]
    fn a_long_conversation_answers_from_the_note() {
        let mut s = crate::new_session("p".into(), std::env::temp_dir());
        assert_eq!(plan(Provider::Claude, &s, false, None), Plan::Note(None));
        s.cli_session_id = Some("c1".into());
        assert_eq!(plan(Provider::Claude, &s, false, None), Plan::Note(Some(NoteWhy::Unknown)), "no turn said how long");
        s.context_used = Some(FORK_MAX_CONTEXT);
        assert_eq!(plan(Provider::Claude, &s, true, None), Plan::Fork);
        s.context_used = Some(FORK_MAX_CONTEXT + 1);
        assert_eq!(plan(Provider::Claude, &s, false, None), Plan::Note(Some(NoteWhy::Long)));
        assert_eq!(plan(Provider::OpenCode, &s, false, None), Plan::Note(Some(NoteWhy::Long)));
        assert_eq!(plan(Provider::Codex, &s, false, None), Plan::Note(None), "no fork to skip");
        let a = Answer { text: "t".into(), forked: false, note: Some(NoteWhy::ForkFailed) };
        assert_eq!(serde_json::to_value(&a).unwrap(), serde_json::json!({"text": "t", "forked": false, "note": "fork_failed"}));
        assert_eq!(serde_json::to_value(NoteWhy::Long).unwrap(), "long");
        assert_eq!(serde_json::to_value(NoteWhy::Unknown).unwrap(), "unknown");
        assert_eq!(serde_json::to_value(NoteWhy::Running).unwrap(), "running");
        assert_eq!(serde_json::to_value(NoteWhy::Edited).unwrap(), "edited");
    }

    /// A CLI that could branch the session but not now says why: an edit or
    /// rewind still to make, a seed the next turn carries, or OpenCode's own
    /// turn running. These come before the size: the size doesn't matter then.
    #[test]
    fn a_fork_that_waits_says_why() {
        let mut s = crate::new_session("p".into(), std::env::temp_dir());
        s.cli_session_id = Some("c1".into());
        s.context_used = Some(9_000);
        assert_eq!(plan(Provider::OpenCode, &s, true, None), Plan::Note(Some(NoteWhy::Running)));
        assert_eq!(plan(Provider::Claude, &s, true, None), Plan::Fork, "Claude forks mid-turn");
        assert_eq!(plan(Provider::Codex, &s, true, None), Plan::Note(None), "no fork to wait for");
        let mut rewound = s.clone();
        rewound.cli_rewind = Some(crate::claude_rewind::CliRewind { expect: vec!["two".into()], provider: Some(Provider::Claude), fallback: None });
        assert_eq!(plan(Provider::Claude, &rewound, false, None), Plan::Note(Some(NoteWhy::Edited)));
        assert_eq!(plan(Provider::OpenCode, &rewound, true, None), Plan::Note(Some(NoteWhy::Edited)));
        let mut seeded = s.clone();
        seeded.seed_context = Some("[Fork] note".into());
        assert_eq!(plan(Provider::Claude, &seeded, false, None), Plan::Note(Some(NoteWhy::Edited)));
        let mut no_cli = seeded.clone();
        no_cli.cli_session_id = None;
        assert_eq!(plan(Provider::Claude, &no_cli, false, None), Plan::Note(None), "no CLI session: nothing to fork");
    }

    /// A Claude turn that runs while the question comes may be far past the
    /// last finished turn's reading: its live fill counts, the larger wins.
    /// A fill with no running turn (a stale entry) doesn't.
    #[test]
    fn a_running_turn_is_sized_by_its_live_fill() {
        let mut s = crate::new_session("p".into(), std::env::temp_dir());
        s.cli_session_id = Some("c1".into());
        s.context_used = Some(40_000);
        assert_eq!(plan(Provider::Claude, &s, true, None), Plan::Fork, "it hasn't said yet");
        assert_eq!(plan(Provider::Claude, &s, true, Some(50_000)), Plan::Fork);
        assert_eq!(plan(Provider::Claude, &s, true, Some(FORK_MAX_CONTEXT + 1)), Plan::Note(Some(NoteWhy::Long)));
        assert_eq!(plan(Provider::Claude, &s, false, Some(FORK_MAX_CONTEXT + 1)), Plan::Fork);
        // a compaction mid-turn: the bigger finished reading still counts
        s.context_used = Some(FORK_MAX_CONTEXT + 1);
        assert_eq!(plan(Provider::Claude, &s, true, Some(10_000)), Plan::Note(Some(NoteWhy::Long)));
        // no reading at all, but the running turn says
        let mut fresh = crate::new_session("p".into(), std::env::temp_dir());
        fresh.cli_session_id = Some("c1".into());
        assert_eq!(plan(Provider::Claude, &fresh, true, Some(20_000)), Plan::Fork);
    }

    fn turn(kind: &str, meta: crate::model::TurnMeta) -> crate::model::ChatMsg {
        let mut m = crate::model::ChatMsg::new("agent", kind, "done");
        m.turn = Some(meta);
        m
    }

    /// A model change clears the reading (`set_model_override`) but keeps
    /// the CLI session: the size comes from the last turn, so a long
    /// conversation still answers from the note, a short one still forks.
    #[test]
    fn a_model_change_keeps_the_size_of_the_conversation() {
        use crate::model::TurnMeta;
        let mut s = crate::new_session("p".into(), std::env::temp_dir());
        s.cli_session_id = Some("c1".into());
        s.messages.push(turn("text", TurnMeta { context: Some(200_000), tokens_in: 900_000, ..Default::default() }));
        s.context_used = Some(200_000);
        s.context_window = Some(1_000_000);
        s.set_model_override(Some("another-model".into()));
        assert_eq!(s.context_used, None, "the reading went with the model");
        assert_eq!(context_size(&s), Some(200_000));
        assert_eq!(plan(Provider::Claude, &s, false, None), Plan::Note(Some(NoteWhy::Long)));
        // a short one: forks
        s.messages.push(turn("text", TurnMeta { context: Some(9_000), ..Default::default() }));
        assert_eq!(plan(Provider::Claude, &s, false, None), Plan::Fork);
        // a fresh reading wins over the turn's
        s.context_used = Some(FORK_MAX_CONTEXT + 1);
        assert_eq!(plan(Provider::Claude, &s, false, None), Plan::Note(Some(NoteWhy::Long)));
    }

    /// No reading and no fill (a turn from before `TurnMeta::context`, a
    /// CLI that names no window): the turn's input tokens, the newest turn
    /// that has a count, never a second opinion's run; nothing at all = unknown.
    #[test]
    fn without_a_reading_the_last_turn_says_how_long() {
        use crate::model::TurnMeta;
        let mut s = crate::new_session("p".into(), std::env::temp_dir());
        s.cli_session_id = Some("ses_1".into());
        s.messages.push(turn("text", TurnMeta { tokens_in: 150_000, ..Default::default() }));
        assert_eq!(context_size(&s), Some(150_000));
        assert_eq!(plan(Provider::OpenCode, &s, false, None), Plan::Note(Some(NoteWhy::Long)));
        // a turn that counted nothing (stopped early) leaves the older count
        s.messages.push(turn("text", TurnMeta { tokens_est: 40, ..Default::default() }));
        assert_eq!(context_size(&s), Some(150_000));
        // OpenCode's own fill: short, so it forks
        s.messages.push(turn("text", TurnMeta { context: Some(12_000), tokens_in: 90_000, ..Default::default() }));
        assert_eq!(plan(Provider::OpenCode, &s, false, None), Plan::Fork);
        // a second opinion's answer is another account's run
        s.messages.push(turn("second", TurnMeta { context: Some(500_000), tokens_in: 500_000, ..Default::default() }));
        assert_eq!(context_size(&s), Some(12_000));
        let mut bare = crate::new_session("p".into(), std::env::temp_dir());
        bare.cli_session_id = Some("ses_1".into());
        bare.messages.push(turn("text", TurnMeta { tokens_est: 40, ..Default::default() }));
        assert_eq!(context_size(&bare), None);
        assert_eq!(plan(Provider::OpenCode, &bare, false, None), Plan::Note(Some(NoteWhy::Unknown)));
    }

    fn ran(text: &str, error: Option<(&str, bool)>) -> Ran {
        Ran { text: text.into(), failed: error.is_some(), last_error: error.map(|(m, l)| (m.to_string(), l)) }
    }

    /// A fork that wrote nothing, or only interim text before an error, is
    /// asked again on the note, unless it was stopped or hit a usage limit.
    #[test]
    fn a_failed_fork_falls_back_to_the_note() {
        let lost = Some(("No conversation found with session ID: x", false));
        assert!(falls_back(&ran("", lost), false));
        assert!(falls_back(&ran("  ", None), false));
        assert!(!falls_back(&ran("It is in api.ts.", None), false), "it answered");
        assert!(falls_back(&ran("Let me check that file.", Some(("Prompt is too long", false))), false), "a preamble is no answer");
        assert!(!falls_back(&ran("", lost), true), "stopped");
        assert!(!falls_back(&ran("", Some(("usage limit", true))), false), "the note would hit it too");
        assert!(!falls_back(&ran("Let me check.", Some(("usage limit", true))), false));
        // an error a later success cleared (`saw_error` false) is no failure
        let recovered = Ran { text: "It is in api.ts.".into(), failed: false, last_error: None };
        assert!(!falls_back(&recovered, false));
    }

    /// What `main::side_chat` runs, attempt by attempt, and what it answers:
    /// `script` is each attempt's outcome in turn, `stops` the Stop flag as
    /// each `cancelled()` call reads it (the last value holds).
    fn ask(plan: Plan, script: Vec<Ran>, stops: Vec<bool>) -> (Vec<Attempt>, Result<Answer, String>) {
        use std::cell::{Cell, RefCell};
        let tried = RefCell::new(Vec::new());
        let script = RefCell::new(script.into_iter());
        let reads = Cell::new(0usize);
        let res = tauri::async_runtime::block_on(answer(
            plan,
            |a| {
                tried.borrow_mut().push(a);
                let r = script.borrow_mut().next().expect("an attempt the test didn't expect");
                async move { r }
            },
            || {
                let i = reads.get();
                reads.set(i + 1);
                stops.get(i).or(stops.last()).copied().unwrap_or(false)
            },
        ));
        (tried.into_inner(), res)
    }

    /// The orchestration of `main::side_chat`: the planned attempt, the note
    /// once more in the same claim after a failed fork, Stop at each point,
    /// and the `forked` / `note` the card shows.
    #[test]
    fn a_side_question_runs_its_attempts_in_order() {
        use Attempt::{Fork, Note};
        let ok = |text: &str| ran(text, None);
        // a fork that answers: one run, the whole conversation
        let (tried, res) = ask(Plan::Fork, vec![ok("It is in api.ts.")], vec![]);
        assert_eq!(tried, [Fork]);
        assert_eq!(res.unwrap(), Answer { text: "It is in api.ts.".into(), forked: true, note: None });
        // the note when planned: one run, the plan's reason kept
        let (tried, res) = ask(Plan::Note(Some(NoteWhy::Running)), vec![ok("From the note.")], vec![]);
        assert_eq!(tried, [Note]);
        assert_eq!(res.unwrap(), Answer { text: "From the note.".into(), forked: false, note: Some(NoteWhy::Running) });
        // a lost session: the note answers, and the card says the fork failed
        let lost = ran("", Some(("No conversation found with session ID: x", false)));
        let (tried, res) = ask(Plan::Fork, vec![lost.clone(), ok("From the note.")], vec![]);
        assert_eq!(tried, [Fork, Note]);
        assert_eq!(res.unwrap(), Answer { text: "From the note.".into(), forked: false, note: Some(NoteWhy::ForkFailed) });
        // a preamble, then an error: the preamble is never the answer
        let cut = ran("Let me check that file.", Some(("Prompt is too long", false)));
        let (tried, res) = ask(Plan::Fork, vec![cut, ok("From the note.")], vec![]);
        assert_eq!(tried, [Fork, Note]);
        assert_eq!(res.unwrap().note, Some(NoteWhy::ForkFailed));
        // the note fails too: its error, not the fork's
        let (_, res) = ask(Plan::Fork, vec![lost.clone(), ran("", Some(("network down", false)))], vec![]);
        assert_eq!(res.unwrap_err(), "network down");
        // a usage limit: no second run, the limit is the answer, also after interim text
        let limit = ran("Let me check.", Some(("You've hit your limit", true)));
        let (tried, res) = ask(Plan::Fork, vec![limit], vec![]);
        assert_eq!((tried, res.unwrap_err()), (vec![Fork], "You've hit your limit".to_string()));
        let (tried, res) = ask(Plan::Fork, vec![ran("", Some(("You've hit your limit", true)))], vec![]);
        assert_eq!((tried, res.unwrap_err()), (vec![Fork], "You've hit your limit".to_string()));
        // Stop during the fork: nothing more starts
        let (tried, res) = ask(Plan::Fork, vec![ran("", None)], vec![true]);
        assert_eq!((tried, res.unwrap_err()), (vec![Fork], "stopped".to_string()));
        // Stop right after the fork failed, before the note started
        let (tried, res) = ask(Plan::Fork, vec![lost.clone()], vec![false, true]);
        assert_eq!((tried, res.unwrap_err()), (vec![Fork], "stopped".to_string()));
        // Stop during the note
        let (tried, res) = ask(Plan::Fork, vec![lost, ok("half an answer")], vec![false, false, true]);
        assert_eq!((tried, res.unwrap_err()), (vec![Fork, Note], "stopped".to_string()));
        // a note that wrote nothing: its error, else a plain one
        let (_, res) = ask(Plan::Note(None), vec![ran("", None)], vec![]);
        assert_eq!(res.unwrap_err(), "the account wrote nothing");
        // the note keeps what it wrote before an error, as before forks
        let (_, res) = ask(Plan::Note(None), vec![ran("Partly.", Some(("exit 1", false)))], vec![]);
        assert_eq!(res.unwrap().text, "Partly.");
    }

    /// The side question as main.rs builds it, on the REAL claude, offline
    /// against the fake Anthropic server: the fork's request carries the
    /// session's earlier turns (also while a main turn is mid-tool-call),
    /// the main session's transcript keeps every byte, no other session file
    /// appears, and the main session's next turn never sees the side question.
    ///   python3 src-tauri/scripts/fake-anthropic.py 18991 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18991 RENVIEL_FAKE_ANTHROPIC_LOG=<log> \
    ///   RENVIEL_CLAUDE_BIN=<claude> sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
    ///   cargo test real_claude_side_fork_sees_the_session_and_writes_nothing -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_side_fork_sees_the_session_and_writes_nothing() {
        use crate::engine::{build_command_with, parse_event, McpApproval, TurnGuards};
        use crate::model::StreamEvent;
        use serde_json::json;
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let log = std::env::var("RENVIEL_FAKE_ANTHROPIC_LOG").expect("RENVIEL_FAKE_ANTHROPIC_LOG");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let root = std::env::temp_dir().join(format!("rv-real-claude-side-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (cfg, work) = (root.join("cfg"), root.join("work"));
        std::fs::create_dir_all(&cfg).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let cmd = |argv: &[String], envs: &[(String, String)]| {
            let mut c = std::process::Command::new(&bin);
            c.args(argv).current_dir(&work).env_clear().env("PATH", std::env::var_os("PATH").unwrap_or_default());
            for (k, v) in envs {
                c.env(k, v);
            }
            c.env("HOME", &root)
                .env("CLAUDE_CONFIG_DIR", &cfg)
                .env("ANTHROPIC_BASE_URL", &base)
                .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .stdin(std::process::Stdio::null());
            c
        };
        let session_id_of = |stdout: &[u8]| -> String {
            let text = String::from_utf8_lossy(stdout);
            assert!(text.contains("\"type\":\"result\""), "the run finished: {text}");
            text.lines()
                .flat_map(|l| parse_event(Provider::Claude, l))
                .find_map(|e| match e {
                    StreamEvent::SessionStarted { cli_session_id } => Some(cli_session_id),
                    _ => None,
                })
                .expect("a session id")
        };
        let main_turn = |extra: &[&str]| -> std::process::Command {
            let mut a: Vec<String> = extra.iter().map(|s| s.to_string()).collect();
            a.extend(["--output-format", "stream-json", "--verbose", "--permission-mode", "bypassPermissions"].map(String::from));
            cmd(&a, &[])
        };
        let files = || -> Vec<std::path::PathBuf> {
            let mut out = Vec::new();
            for d in std::fs::read_dir(cfg.join("projects")).unwrap().flatten() {
                for f in std::fs::read_dir(d.path()).unwrap().flatten() {
                    if f.path().extension().is_some_and(|e| e == "jsonl") {
                        out.push(f.path());
                    }
                }
            }
            out.sort();
            out
        };
        // what the fake server got from one CLI session (its requests carry the id)
        let requests_of = |sid: &str| -> Vec<String> {
            std::fs::read_to_string(&log)
                .unwrap()
                .lines()
                .filter(|l| serde_json::from_str::<serde_json::Value>(l).is_ok_and(|v| v["headers"]["x-claude-code-session-id"] == sid))
                .map(String::from)
                .collect()
        };

        // two main turns: the session the person has
        let out = main_turn(&["-p", "Remember ZEBRA42. SAY:[noted]"]).output().unwrap();
        let main = session_id_of(&out.stdout);
        let out = main_turn(&["-p", "Also OTTER7. RUN:[echo hi] SAY:[second]", "--resume", &main]).output().unwrap();
        assert_eq!(session_id_of(&out.stdout), main);
        let before = files();
        assert_eq!(before.len(), 1, "{before:?}");
        let transcript = before[0].clone();
        let bytes = std::fs::read(&transcript).unwrap();

        // the side question, built the way main::side_chat builds it
        let profile: crate::model::Profile = serde_json::from_value(json!({
            "id": "p-claude", "provider": "claude", "label": "claude", "home_dir": cfg, "account_hint": null, "created_at": 0
        }))
        .unwrap();
        let mut settings = crate::model::Settings::default();
        settings.permissions.insert("claude".into(), Provider::Claude.read_only_perm().unwrap().into());
        let mut session = crate::new_session("p-claude".into(), work.clone());
        session.cli_session_id = Some(main.clone());
        let side = |session: &Session, question: &str| -> (String, String) {
            let mut session = session.clone();
            assert!(forks(Provider::Claude, &session, false));
            session.fork_pending = true;
            let prompt = build_fork_prompt(None, &[], question);
            let guards = TurnGuards { mcp: McpApproval::Off, no_web: true, ephemeral: true, ..Default::default() };
            let built = build_command_with(std::path::Path::new(&bin), &profile, &session, &settings, &prompt, &[], false, guards);
            let argv: Vec<String> = built.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect();
            for f in ["--fork-session", "--no-session-persistence", "--strict-mcp-config"] {
                assert!(argv.iter().any(|a| a == f), "{f}: {argv:?}");
            }
            let envs: Vec<(String, String)> = built
                .as_std()
                .get_envs()
                .filter_map(|(k, v)| Some((k.to_string_lossy().into_owned(), v?.to_string_lossy().into_owned())))
                .collect();
            let out = cmd(&argv, &envs).output().unwrap();
            let text = String::from_utf8_lossy(&out.stdout).into_owned();
            (session_id_of(&out.stdout), text)
        };
        let (fork, stdout) = side(&session, "Which words? SAY:[side one]");
        assert_ne!(fork, main, "a fork reports its own id");
        assert!(stdout.contains("side one"), "{stdout}");
        let seen = requests_of(&fork).join("\n");
        assert!(seen.contains("ZEBRA42") && seen.contains("OTTER7"), "the fork's request carries the earlier turns: {seen}");
        assert_eq!(std::fs::read(&transcript).unwrap(), bytes, "the main transcript keeps every byte");
        assert_eq!(files(), before, "no session file for the fork");
        // the main turns had the web tools (bypass): the fork's history lists
        // them, and the CLI tells the model they are gone in this run
        let gone = seen.find("no longer available in this session").expect("a withdrawal notice");
        let notice = &seen[gone..seen[gone..].find("ambient context").map_or(seen.len(), |e| gone + e)];
        assert!(notice.contains("WebFetch") && notice.contains("WebSearch"), "no web in the fork: {notice}");
        // and a call to one anyway doesn't run
        let (fork_web, stdout) = side(&session, r#"Fetch it. TOOL:[WebFetch|{"url":"http://127.0.0.1:9/x","prompt":"p"}]"#);
        let tried = requests_of(&fork_web).join("\n");
        assert!(tried.contains("No such tool available: WebFetch"), "the call was refused: {tried}\n{stdout}");
        assert_eq!(std::fs::read(&transcript).unwrap(), bytes);
        assert_eq!(files(), before);

        // while a main turn is mid-tool-call
        let running = main_turn(&["-p", "Now PELICAN3. RUN:[sleep 8] SAY:[main done]", "--resume", &main])
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let t0 = std::time::Instant::now();
        while !std::fs::read_to_string(&transcript).unwrap().contains("sleep 8") {
            assert!(t0.elapsed().as_secs() < 30, "the main turn reached its tool call");
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        let (fork2, stdout) = side(&session, "And now? SAY:[side two]");
        assert!(stdout.contains("side two"), "{stdout}");
        let seen = requests_of(&fork2).join("\n");
        assert!(seen.contains("PELICAN3") && seen.contains("ZEBRA42"), "the running turn so far: {seen}");
        let out = running.wait_with_output().unwrap();
        assert_eq!(session_id_of(&out.stdout), main);
        assert!(String::from_utf8_lossy(&out.stdout).contains("All done"), "the main turn finished its call");
        assert_eq!(files(), before, "still one session file");
        let main_text = std::fs::read_to_string(&transcript).unwrap();
        assert!(main_text.starts_with(std::str::from_utf8(&bytes).unwrap()), "the main transcript only grew by its own turn");
        for side_text in ["Which words?", "And now?", "side one", "side two", "Side question."] {
            assert!(!main_text.contains(side_text), "{side_text} stayed out of the main session");
        }
        // the main session's next turn doesn't see the side questions either
        let out = main_turn(&["-p", "Next. SAY:[third]", "--resume", &main]).output().unwrap();
        assert_eq!(session_id_of(&out.stdout), main);
        let main_reqs = requests_of(&main).join("\n");
        assert!(!main_reqs.contains("Which words?") && !main_reqs.contains("And now?"), "the main never saw a side question");
        // a session the CLI no longer has (cleanupPeriodDays): the fork
        // writes no text and ends on an error, so main::side_chat asks again
        // on the note (`falls_back`)
        let mut gone = session.clone();
        gone.cli_session_id = Some("00000000-0000-4000-8000-000000000000".into());
        let prompt = build_fork_prompt(None, &[], "Lost? SAY:[should not answer]");
        gone.fork_pending = true;
        let guards = TurnGuards { mcp: McpApproval::Off, no_web: true, ephemeral: true, ..Default::default() };
        let built = build_command_with(std::path::Path::new(&bin), &profile, &gone, &settings, &prompt, &[], false, guards);
        let argv: Vec<String> = built.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        let out = cmd(&argv, &[]).output().unwrap();
        let events: Vec<StreamEvent> = String::from_utf8_lossy(&out.stdout).lines().flat_map(|l| parse_event(Provider::Claude, l)).collect();
        let text: String = events
            .iter()
            .filter_map(|e| match e {
                StreamEvent::Text { text } | StreamEvent::TextDelta { text } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        // the error the way `run_attempt` derives it: the CLI's own error
        // events (its `result` with `is_error`), a success clearing them,
        // else the stderr of a process that failed
        let mut last_error: Option<(String, bool)> = None;
        for e in &events {
            match e {
                StreamEvent::Error { message } => last_error = Some((message.clone(), false)),
                StreamEvent::UsageLimit { message } => last_error = Some((message.clone(), true)),
                StreamEvent::Done { ok: true } => last_error = None,
                _ => {}
            }
        }
        if last_error.is_none() && !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
            last_error = Some((stderr.clone(), crate::engine::is_limit_message(&stderr)));
        }
        let (message, limit) = last_error.clone().unwrap_or_default();
        assert!(text.trim().is_empty() && last_error.is_some(), "a lost session fails without text: {:?}\n{}", out.status, String::from_utf8_lossy(&out.stderr));
        assert!(!limit, "a lost session is no usage limit: {message}");
        let lost = Ran { text, failed: true, last_error };
        assert!(falls_back(&lost, false), "{message}");
        assert_eq!(files(), before);
        println!("main {main}, forks {fork} {fork2}: ok");
        let _ = std::fs::remove_dir_all(&root);
    }
}
