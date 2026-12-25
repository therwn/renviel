//! Rewind a session to one of its requests (the History panel, a request's
//! menu, `/rewind`): the code, the conversation or both go back to how they
//! were before that request. Undo takes back the latest turn only; every turn
//! already keeps a `pre` and a `post` checkpoint, so several turns go back at
//! once from the first one's `pre`.
//!
//! The code part, per folder (the session's own and each extra folder):
//! the turns from the request on that weren't undone and ran in that folder,
//! the files each of them changed (its own `pre..post` diff, so a file the
//! person edited between turns and no agent touched stays as it is), restored
//! from the first such turn's `pre`. Every folder is verified and read before
//! any file is touched, like Undo; the extra folders go back first, the
//! session's own last. The conversation part is `truncate_session`'s cut
//! (`handoff::truncate`: a fresh CLI session seeded with what stays). The
//! request that was cut is returned for the person's draft; nothing is sent.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::checkpoint;
use crate::model::{Session, TurnMeta};
use crate::multi_folder::{self, Done, FolderPreview, Restore};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Both,
    Code,
    Conversation,
}

impl Mode {
    pub fn parse(s: &str) -> Result<Mode, String> {
        match s {
            "both" => Ok(Mode::Both),
            "code" => Ok(Mode::Code),
            "conversation" => Ok(Mode::Conversation),
            _ => Err(format!("unknown rewind mode: {s}")),
        }
    }
    fn code(self) -> bool {
        self != Mode::Conversation
    }
    fn conversation(self) -> bool {
        self != Mode::Code
    }
}

/// One turn's part in a folder: the message holding the turn, the extra
/// folder's index in it (None = the session's own folder) and its checkpoints.
struct Part {
    msg: usize,
    extra: Option<usize>,
    pre: String,
    post: String,
}

/// What a rewind to request `index` puts back, verified and read.
#[derive(Default)]
pub struct Plan {
    pub main: Option<Restore>,
    pub extra: Vec<Restore>,
    /// (message, extra folder) of every turn part the rewind takes back,
    /// also those whose files ended up unchanged
    marks: Vec<(usize, Option<usize>)>,
    /// later turns that ran in another folder than the session's current one:
    /// they stay as they are
    pub elsewhere: usize,
    /// later turns without checkpoints of the session's folder: their edits
    /// can't be told apart and stay
    pub untracked: usize,
    /// per folder (the restore's `dir`): files that changed between two of
    /// the rewound turns and go back to before the first one all the same
    between: Vec<(PathBuf, Vec<String>)>,
}

/// The turn summaries from message `index` on that weren't undone. Second
/// opinions are read-only and carry no checkpoints.
fn later_turns(sess: &Session, index: usize) -> Vec<(usize, &TurnMeta)> {
    sess.messages
        .iter()
        .enumerate()
        .skip(index)
        .filter(|(_, m)| !(m.role == "agent" && m.kind == "second"))
        .filter_map(|(i, m)| m.turn.as_ref().map(|t| (i, t)))
        .filter(|(_, t)| !t.reverted)
        .collect()
}

/// One folder's restore across several turns: every checkpoint verified, each
/// turn's own files read, then the span `first.pre..last.post` narrowed to
/// those files. None = nothing in the folder differs any more. With it come
/// the files among those that changed BETWEEN two of the turns (the person's
/// own edit, another session's agent in the same folder): the restore puts
/// them back to `first.pre` too, so the dialog names them.
fn folder_restore(dir: &Path, parts: &[Part]) -> Result<Option<(Restore, Vec<String>)>, String> {
    let (Some(first), Some(last)) = (parts.first(), parts.last()) else { return Ok(None) };
    let gone = || {
        format!(
            "the checkpoints of the later turns aren't in {} any more, so nothing was rewound",
            dir.display()
        )
    };
    let commits: Vec<&str> = parts.iter().flat_map(|p| [p.pre.as_str(), p.post.as_str()]).collect();
    checkpoint::verify(dir, &commits).map_err(|_| gone())?;
    // the restore writes `first.pre` back: into the folder it was taken of
    checkpoint::verify_restore(dir, &commits, &first.pre)?;
    let unread = || format!("couldn't read the later turns' changes in {}, so nothing was rewound", dir.display());
    let mut touched: HashSet<String> = HashSet::new();
    for p in parts {
        touched.extend(checkpoint::diff_files(dir, &p.pre, &p.post).ok_or_else(unread)?.into_iter().map(|f| f.path));
    }
    let files: Vec<_> = checkpoint::diff_files(dir, &first.pre, &last.post)
        .ok_or_else(unread)?
        .into_iter()
        .filter(|f| touched.contains(&f.path))
        .collect();
    if files.is_empty() {
        return Ok(None);
    }
    // the gaps: one turn's post to the next one's pre
    let mut gaps: HashSet<String> = HashSet::new();
    for w in parts.windows(2) {
        if w[0].post != w[1].pre {
            gaps.extend(checkpoint::diff_files(dir, &w[0].post, &w[1].pre).ok_or_else(unread)?.into_iter().map(|f| f.path));
        }
    }
    let mut between: Vec<String> = files.iter().filter(|f| gaps.contains(&f.path)).map(|f| f.path.clone()).collect();
    between.sort();
    Ok(Some((
        Restore { index: None, dir: dir.to_path_buf(), pre: first.pre.clone(), post: last.post.clone(), files },
        between,
    )))
}

/// Verifies and reads every folder the later turns changed — nothing is
/// touched. Any folder that refuses refuses the whole rewind, naming it.
pub fn plan(sess: &Session, index: usize) -> Result<Plan, String> {
    let mut plan = Plan::default();
    let mut main: Vec<Part> = Vec::new();
    // extra folders in the order a turn first touched them
    let mut extra: Vec<(PathBuf, Vec<Part>)> = Vec::new();
    for (i, t) in later_turns(sess, index) {
        match (&t.pre, &t.post) {
            (Some(pre), Some(post)) => {
                let here = t.workdir.as_ref().is_none_or(|w| crate::same_folder(w, &sess.workdir));
                if here {
                    main.push(Part { msg: i, extra: None, pre: pre.clone(), post: post.clone() });
                } else {
                    plan.elsewhere += 1;
                }
            }
            _ => plan.untracked += 1,
        }
        for (j, e) in t.extra.iter().enumerate() {
            let (Some(pre), Some(post)) = (&e.pre, &e.post) else { continue };
            if e.reverted || e.skipped.is_some() {
                continue;
            }
            let part = Part { msg: i, extra: Some(j), pre: pre.clone(), post: post.clone() };
            match extra.iter_mut().find(|(d, _)| d == &e.workdir) {
                Some((_, v)) => v.push(part),
                None => extra.push((e.workdir.clone(), vec![part])),
            }
        }
    }
    // the session's folder as the turns recorded it (a later spelling of it
    // keys the same shadow repo only when it is the same string)
    let main_dir = later_turns(sess, index)
        .into_iter()
        .find_map(|(_, t)| t.workdir.clone().filter(|w| crate::same_folder(w, &sess.workdir)))
        .unwrap_or_else(|| sess.workdir.clone());
    if let Some((r, between)) = folder_restore(&main_dir, &main)? {
        plan.between.push((r.dir.clone(), between));
        plan.main = Some(r);
    }
    plan.marks.extend(main.iter().map(|p| (p.msg, p.extra)));
    for (dir, parts) in &extra {
        if let Some((r, between)) = folder_restore(dir, parts)? {
            plan.between.push((r.dir.clone(), between));
            plan.extra.push(r);
        }
        plan.marks.extend(parts.iter().map(|p| (p.msg, p.extra)));
    }
    Ok(plan)
}

/// One folder of the dialog: Undo's preview of the span plus the files that
/// were edited between the rewound turns.
#[derive(Serialize)]
pub struct Folder {
    #[serde(flatten)]
    pub base: FolderPreview,
    /// changed between two of the rewound turns (outside any of them): the
    /// rewind takes that edit back too, and deletes such a file when it
    /// didn't exist before the first turn
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub between: Vec<String>,
}

/// The rewind dialog's list: each folder's files, the edits a rewind would
/// overwrite (after the last turn, between the turns), and what stays.
#[derive(Serialize)]
pub struct Preview {
    /// the session's own folder first, then each extra folder
    pub folders: Vec<Folder>,
    /// turns whose code goes back (in any folder)
    pub turns: usize,
    pub elsewhere: usize,
    pub untracked: usize,
}

pub fn preview(sess: &Session, index: usize) -> Result<Preview, String> {
    // a steer joined a running turn: going back to "before it" would cut that
    // turn in two (its own request and earlier steps kept, their edits reverted)
    if !crate::model::is_request_at(&sess.messages, index) {
        return Err("rewind:not-a-request".into());
    }
    let plan = plan(sess, index)?;
    let folders = plan
        .main
        .iter()
        .chain(plan.extra.iter())
        .map(|r| Folder {
            base: multi_folder::look(r),
            between: plan.between.iter().find(|(d, _)| d == &r.dir).map(|(_, b)| b.clone()).unwrap_or_default(),
        })
        .collect();
    let turns = plan.marks.iter().map(|(m, _)| *m).collect::<HashSet<_>>().len();
    Ok(Preview { folders, turns, elsewhere: plan.elsewhere, untracked: plan.untracked })
}

/// The request a conversation rewind cut: back into the person's draft.
#[derive(Serialize)]
pub struct CutRequest {
    pub text: String,
    pub attachments: Vec<String>,
}

#[derive(Serialize)]
pub struct Rewound {
    pub session: Session,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request: Option<CutRequest>,
}

const WHAT: &str = "the user rewound the code to before an earlier request, so the file changes of every turn since then were taken back";

fn mark(sess: &mut Session, marks: &[(usize, Option<usize>)], done_dirs: Option<&[PathBuf]>) {
    for &(i, part) in marks {
        let Some(t) = sess.messages.get_mut(i).and_then(|m| m.turn.as_mut()) else { continue };
        match part {
            None if done_dirs.is_none() => t.reverted = true,
            None => {}
            Some(j) => {
                if let Some(e) = t.extra.get_mut(j) {
                    if done_dirs.is_none_or(|d| d.contains(&e.workdir)) {
                        e.reverted = true;
                    }
                }
            }
        }
    }
}

/// Note, owed handoff note, save — the end of a code-only rewind and of one
/// that stopped half way (`done_dirs`: the extra folders already put back).
fn settle(sess: &mut Session, marks: &[(usize, Option<usize>)], done: &Done, done_dirs: Option<&[PathBuf]>) {
    mark(sess, marks, done_dirs);
    if !done.main.is_empty() || !done.extra.is_empty() {
        crate::add_pending_note(sess, multi_folder::note_with(done, WHAT));
    }
    if let Some(note) = crate::handoff::refresh_owed(sess) {
        if let (Ok(path), Some(rec)) = (crate::save_handoff_doc(&sess.id, &note), sess.handoffs.last_mut()) {
            rec.doc_path = path;
        }
    }
    sess.updated_at = crate::now();
}

/// The rewind itself; the caller holds the session (`claim_in`). `seen` = how
/// many messages the dialog showed: a session that moved on since is refused,
/// so what goes back is what the person looked at.
pub fn apply(store: &crate::SharedStore, session_id: &str, index: usize, mode: Mode, seen: usize) -> Result<Rewound, String> {
    let sess = store.lock().unwrap().sessions.get(session_id).cloned().ok_or("session not found")?;
    if sess.messages.len() != seen {
        return Err("rewind:changed".into());
    }
    if !crate::model::is_request_at(&sess.messages, index) {
        return Err("rewind:not-a-request".into());
    }
    let req = sess.messages[index].clone();
    let mut done = Done::default();
    let mut marks = Vec::new();
    if mode.code() {
        let plan = plan(&sess, index)?;
        marks = plan.marks.clone();
        for r in plan.extra.iter().chain(plan.main.iter()) {
            match checkpoint::revert(&r.dir, &r.pre, &r.files) {
                Ok(paths) if plan.main.as_ref().is_some_and(|m| std::ptr::eq(m, r)) => done.main = paths,
                Ok(paths) => done.extra.push((r.dir.clone(), paths)),
                Err(e) => {
                    // what already went back is real: flag it, tell the next turn
                    let dirs: Vec<PathBuf> = done.extra.iter().map(|(d, _)| d.clone()).collect();
                    let mut st = store.lock().unwrap();
                    if let Some(s) = st.sessions.get_mut(session_id) {
                        settle(s, &marks, &done, Some(&dirs));
                        let snap = s.clone();
                        st.save_session(&snap);
                    }
                    let left = if dirs.is_empty() {
                        String::new()
                    } else {
                        format!(
                            " Already rewound: {}.",
                            dirs.iter().map(|d| d.display().to_string()).collect::<Vec<_>>().join(", ")
                        )
                    };
                    return Err(format!("{}: {e}.{left} The conversation was not cut.", r.dir.display()));
                }
            }
        }
    }
    let mut st = store.lock().unwrap();
    if mode.conversation() {
        // the turns that went back are cut with the conversation: no note
        let session = crate::truncate_in(&mut st, session_id, index)?;
        return Ok(Rewound { session, request: Some(CutRequest { text: req.text, attachments: req.attachments }) });
    }
    let s = st.sessions.get_mut(session_id).ok_or("session not found")?;
    settle(s, &marks, &done, None);
    let session = s.clone();
    st.save_session(&session);
    Ok(Rewound { session, request: None })
}

#[tauri::command(async)]
pub fn rewind_preview(session_id: String, index: usize, state: State<crate::AppState>) -> Result<Preview, String> {
    let sess = state.store.lock().unwrap().sessions.get(&session_id).cloned().ok_or("session not found")?;
    preview(&sess, index)
}

#[tauri::command(async)]
pub fn rewind_session(
    session_id: String,
    index: usize,
    mode: String,
    seen: usize,
    state: State<crate::AppState>,
) -> Result<Rewound, String> {
    let mode = Mode::parse(&mode)?;
    // held for the whole restore, like undo_turn: a send arriving meanwhile is
    // refused, and a running turn refuses the rewind
    let _claim = crate::claim_in(&state.store, &state.running, &session_id)?;
    apply(&state.store, &session_id, index, mode, seen)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{ChatMsg, FolderTurn};

    struct Tree(PathBuf);
    impl Tree {
        fn new(name: &str) -> Tree {
            let base = std::env::temp_dir().join(format!("renviel-rw-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&base);
            std::fs::create_dir_all(&base).unwrap();
            Tree(crate::plain_path(&std::fs::canonicalize(&base).unwrap()))
        }
        fn dir(&self, name: &str) -> PathBuf {
            let d = self.0.join(name);
            std::fs::create_dir_all(&d).unwrap();
            d
        }
    }
    impl Drop for Tree {
        fn drop(&mut self) {
            if let Ok(rd) = std::fs::read_dir(&self.0) {
                for e in rd.flatten() {
                    let _ = std::fs::remove_dir_all(checkpoint::shadow_dir(&e.path()));
                }
            }
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn put(dir: &Path, rel: &str, text: &str) {
        let p = dir.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }
    fn read(dir: &Path, rel: &str) -> Option<String> {
        std::fs::read_to_string(dir.join(rel)).ok()
    }

    /// A turn the way run_turn takes it, in the session folder and `extra`.
    fn turn(wd: &Path, extra: &[String], edit: impl FnOnce()) -> TurnMeta {
        let pre = checkpoint::snapshot(wd);
        let b = multi_folder::before(wd, extra);
        edit();
        let parts = multi_folder::after(b);
        let post = checkpoint::snapshot(wd);
        let files = checkpoint::changed_files(wd, pre.as_deref().unwrap(), post.as_deref().unwrap());
        TurnMeta { workdir: Some(wd.to_path_buf()), pre, post, files, extra: parts, ..Default::default() }
    }

    /// request + reply per turn
    fn session(wd: &Path, extra: &[String], turns: Vec<TurnMeta>) -> (crate::SharedStore, String) {
        let mut s = crate::new_session("p".into(), wd.to_path_buf());
        s.extra_dirs = extra.to_vec();
        for (k, t) in turns.into_iter().enumerate() {
            let mut u = ChatMsg::new("user", "text", format!("request {k}"));
            if k == 1 {
                u.attachments = vec!["/tmp/a.png".into()];
            }
            s.messages.push(u);
            let mut r = ChatMsg::new("agent", "text", format!("reply {k}"));
            r.turn = Some(t);
            s.messages.push(r);
        }
        let id = s.id.clone();
        let store: crate::SharedStore = Default::default();
        store.lock().unwrap().sessions.insert(id.clone(), s);
        (store, id)
    }

    fn stored(store: &crate::SharedStore, id: &str) -> Session {
        store.lock().unwrap().sessions.get(id).cloned().unwrap()
    }

    /// three turns: a.txt edited in each, b.txt made in turn 2, c.txt deleted in turn 3
    fn three(t: &Tree) -> Option<(PathBuf, crate::SharedStore, String)> {
        if !checkpoint::available() {
            return None;
        }
        let wd = t.dir("app");
        put(&wd, "a.txt", "v0\n");
        put(&wd, "c.txt", "c\n");
        put(&wd, "mine.txt", "mine\n");
        let t1 = turn(&wd, &[], || put(&wd, "a.txt", "v1\n"));
        let t2 = turn(&wd, &[], || {
            put(&wd, "a.txt", "v2\n");
            put(&wd, "b.txt", "new\n");
        });
        // the person's own edit between turns, of a file no agent touched
        put(&wd, "mine.txt", "mine, edited by hand\n");
        let t3 = turn(&wd, &[], || {
            put(&wd, "a.txt", "v3\n");
            std::fs::remove_file(wd.join("c.txt")).unwrap();
        });
        let (store, id) = session(&wd, &[], vec![t1, t2, t3]);
        Some((wd, store, id))
    }

    /// A message that joined a running turn is no rewind point: going back to
    /// "before it" would revert the whole turn's edits while the cut kept the
    /// turn's own request and its first steps. Refused, with its own kind and
    /// as a plain user row of an older session.
    #[test]
    fn a_steer_is_no_rewind_point() {
        let t = Tree::new("steer");
        let wd = t.dir("app");
        for kind in [crate::model::STEERED_KIND, "text"] {
            let (store, id) = session(&wd, &[], vec![TurnMeta::default(), TurnMeta::default()]);
            {
                let mut st = store.lock().unwrap();
                let s = st.sessions.get_mut(&id).unwrap();
                // [request 0, reply 0, request 1, edit, steer, reply 1 + summary]
                s.messages.insert(3, ChatMsg::new("tool", "file_change", "a.txt"));
                s.messages.insert(4, ChatMsg::new("user", kind, "also edit b.txt"));
                // the 30-second turn began with its request; the steer came 10 s in
                for (i, ts) in [(2, 1000), (3, 1005), (4, 1010), (5, 1030)] {
                    s.messages[i].ts = ts;
                }
                s.messages[5].turn.as_mut().unwrap().duration_ms = 30_000;
            }
            let s = stored(&store, &id);
            assert_eq!(s.messages.len(), 6);
            let refused = |r: Result<Preview, String>| r.err().is_some_and(|e| e == "rewind:not-a-request");
            assert!(refused(preview(&s, 4)), "{kind}: the steer");
            assert!(!refused(preview(&s, 2)), "{kind}: its turn's request stays a point");
            let err = apply(&store, &id, 4, Mode::Both, s.messages.len()).err();
            assert_eq!(err.as_deref(), Some("rewind:not-a-request"), "{kind}");
            assert_eq!(stored(&store, &id).messages.len(), 6, "nothing cut");
        }
    }

    #[test]
    fn three_turns_rewound_to_the_second_request() {
        let t = Tree::new("three");
        let Some((wd, store, id)) = three(&t) else { return };
        let s = stored(&store, &id);
        // request 1 is message 2: turns 2 and 3 go back
        let p = preview(&s, 2).unwrap();
        assert_eq!(p.turns, 2);
        assert_eq!(p.folders.len(), 1);
        let mut names: Vec<&str> = p.folders[0].base.files.iter().map(|f| f.path.as_str()).collect();
        names.sort();
        assert_eq!(names, ["a.txt", "b.txt", "c.txt"], "the person's mine.txt is no turn's");
        assert!(p.folders[0].base.changed_since.is_empty());
        assert!(p.folders[0].between.is_empty(), "mine.txt changed between turns, but no turn touched it");

        let out = apply(&store, &id, 2, Mode::Code, s.messages.len()).unwrap();
        assert_eq!(read(&wd, "a.txt").as_deref(), Some("v1\n"));
        assert_eq!(read(&wd, "b.txt"), None, "made by a later turn");
        assert_eq!(read(&wd, "c.txt").as_deref(), Some("c\n"), "deleted by a later turn");
        assert_eq!(read(&wd, "mine.txt").as_deref(), Some("mine, edited by hand\n"));
        let s = out.session;
        assert!(out.request.is_none());
        assert_eq!(s.messages.len(), 6, "code only: the conversation stays");
        assert!(!s.messages[1].turn.as_ref().unwrap().reverted);
        assert!(s.messages[3].turn.as_ref().unwrap().reverted);
        assert!(s.messages[5].turn.as_ref().unwrap().reverted);
        let note = s.pending_note.unwrap();
        assert!(note.contains("rewound the code") && note.contains("a.txt"), "{note}");
        // nothing left to take back
        assert!(preview(&stored(&store, &id), 2).unwrap().folders.is_empty());
    }

    #[test]
    fn both_cuts_the_conversation_and_returns_the_request() {
        let t = Tree::new("both");
        let Some((wd, store, id)) = three(&t) else { return };
        let n = stored(&store, &id).messages.len();
        let out = apply(&store, &id, 2, Mode::Both, n).unwrap();
        assert_eq!(read(&wd, "a.txt").as_deref(), Some("v1\n"));
        assert_eq!(out.session.messages.len(), 2);
        let req = out.request.unwrap();
        assert_eq!(req.text, "request 1");
        assert_eq!(req.attachments, vec!["/tmp/a.png".to_string()]);
        assert!(out.session.pending_note.is_none(), "the cut turns need no note");
        assert!(out.session.cli_session_id.is_none());
    }

    #[test]
    fn conversation_only_leaves_the_files() {
        let t = Tree::new("conv");
        let Some((wd, store, id)) = three(&t) else { return };
        let n = stored(&store, &id).messages.len();
        let out = apply(&store, &id, 4, Mode::Conversation, n).unwrap();
        assert_eq!(read(&wd, "a.txt").as_deref(), Some("v3\n"));
        assert_eq!(out.session.messages.len(), 4);
        assert_eq!(out.request.unwrap().text, "request 2");
    }

    #[test]
    fn a_file_edited_since_is_named_and_a_moved_session_is_refused() {
        let t = Tree::new("since");
        let Some((wd, store, id)) = three(&t) else { return };
        put(&wd, "a.txt", "by hand after the last turn\n");
        let s = stored(&store, &id);
        let p = preview(&s, 2).unwrap();
        assert_eq!(p.folders[0].base.changed_since, vec!["a.txt".to_string()]);
        // the dialog showed fewer messages than there are now
        assert_eq!(apply(&store, &id, 2, Mode::Code, s.messages.len() - 1).err().unwrap(), "rewind:changed");
        // only a request is a rewind point
        assert_eq!(apply(&store, &id, 1, Mode::Code, s.messages.len()).err().unwrap(), "rewind:not-a-request");
        assert_eq!(read(&wd, "a.txt").as_deref(), Some("by hand after the last turn\n"));
    }

    #[test]
    fn edits_between_turns_to_files_a_turn_touched_are_named() {
        let t = Tree::new("gap");
        if !checkpoint::available() {
            return;
        }
        let wd = t.dir("app");
        put(&wd, "a.txt", "v0\n");
        put(&wd, "b.txt", "b0\n");
        let t1 = turn(&wd, &[], || put(&wd, "a.txt", "v1\n"));
        let t2 = turn(&wd, &[], || put(&wd, "a.txt", "v2\n"));
        // between turn 2 and turn 3: a hand edit of a.txt (turn 3 leaves it
        // alone), a new file of the person's, and b.txt edited by hand
        put(&wd, "a.txt", "v2, edited by hand\n");
        put(&wd, "notes.txt", "mine\n");
        put(&wd, "b.txt", "b by hand\n");
        let t3 = turn(&wd, &[], || {
            put(&wd, "notes.txt", "mine, then the agent's\n");
            put(&wd, "b.txt", "b3\n");
        });
        let (store, id) = session(&wd, &[], vec![t1, t2, t3]);
        let s = stored(&store, &id);
        // to request 1 (message 2): turns 2 and 3; a.txt's hand edit came
        // between them, notes.txt was made there, b.txt edited there
        let p = preview(&s, 2).unwrap();
        assert_eq!(p.folders[0].between, ["a.txt", "b.txt", "notes.txt"]);
        assert!(p.folders[0].base.changed_since.is_empty(), "nothing changed after the last turn");
        // to request 2 (message 4): turn 3 alone, no gap to speak of
        assert!(preview(&s, 4).unwrap().folders[0].between.is_empty());
        // the rewind does what the dialog said: back to before turn 2
        apply(&store, &id, 2, Mode::Code, s.messages.len()).unwrap();
        assert_eq!(read(&wd, "a.txt").as_deref(), Some("v1\n"));
        assert_eq!(read(&wd, "notes.txt"), None);
        assert_eq!(read(&wd, "b.txt").as_deref(), Some("b0\n"));
    }

    #[test]
    fn missing_checkpoints_refuse_before_any_file_is_touched() {
        let t = Tree::new("gone");
        let Some((wd, store, id)) = three(&t) else { return };
        {
            let mut st = store.lock().unwrap();
            let s = st.sessions.get_mut(&id).unwrap();
            s.messages[5].turn.as_mut().unwrap().post = Some("0".repeat(40));
        }
        let n = stored(&store, &id).messages.len();
        let err = apply(&store, &id, 2, Mode::Both, n).err().unwrap();
        assert!(err.contains("nothing was rewound"), "{err}");
        assert_eq!(read(&wd, "a.txt").as_deref(), Some("v3\n"));
        assert_eq!(stored(&store, &id).messages.len(), n, "the conversation stays too");
    }

    #[test]
    fn extra_folders_and_turns_elsewhere() {
        let t = Tree::new("extra");
        if !checkpoint::available() {
            return;
        }
        let (wd, api) = (t.dir("app"), t.dir("api"));
        put(&wd, "main.ts", "0\n");
        put(&api, "route.ts", "0\n");
        let extra = vec![api.to_string_lossy().into_owned()];
        let t1 = turn(&wd, &extra, || put(&api, "route.ts", "1\n"));
        let t2 = turn(&wd, &extra, || {
            put(&wd, "main.ts", "2\n");
            put(&api, "route.ts", "2\n");
            put(&api, "added.ts", "x\n");
        });
        // a turn of the session's earlier folder
        let mut t3 = TurnMeta { workdir: Some(t.dir("old")), pre: Some("a".into()), post: Some("b".into()), ..Default::default() };
        t3.extra.push(FolderTurn { workdir: t.dir("skipped"), skipped: Some("too-large".into()), ..Default::default() });
        let (store, id) = session(&wd, &extra, vec![t1, t2, t3]);
        let s = stored(&store, &id);
        let p = preview(&s, 0).unwrap();
        assert_eq!(p.elsewhere, 1);
        assert_eq!(p.folders.len(), 2, "the session's folder, then api");
        assert_eq!(p.folders[0].base.workdir, wd);
        assert_eq!(p.folders[1].base.workdir, api);
        assert_eq!(p.folders[1].base.files.len(), 2);

        let out = apply(&store, &id, 0, Mode::Code, s.messages.len()).unwrap();
        assert_eq!(read(&wd, "main.ts").as_deref(), Some("0\n"));
        assert_eq!(read(&api, "route.ts").as_deref(), Some("0\n"));
        assert_eq!(read(&api, "added.ts"), None);
        let ms = &out.session.messages;
        assert!(ms[1].turn.as_ref().unwrap().extra[0].reverted);
        assert!(ms[3].turn.as_ref().unwrap().reverted && ms[3].turn.as_ref().unwrap().extra[0].reverted);
        assert!(!ms[5].turn.as_ref().unwrap().reverted, "the other folder's turn stays");
        assert!(out.session.pending_note.unwrap().contains(&format!("in {}", api.display())));
    }

    #[test]
    fn a_running_turn_refuses_the_rewind() {
        let t = Tree::new("busy");
        let Some((_wd, store, id)) = three(&t) else { return };
        let running: crate::RunningMap = Default::default();
        let held = crate::claim_in(&store, &running, &id).unwrap();
        assert!(crate::claim_in(&store, &running, &id).is_err(), "a turn (or another rewind) holds it");
        drop(held);
        assert!(crate::claim_in(&store, &running, &id).is_ok());
        assert!(Mode::parse("all").is_err());
    }
}
