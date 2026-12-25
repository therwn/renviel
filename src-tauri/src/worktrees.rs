//! Branch folders beyond one click from HEAD: the base and the branch name a
//! person picks in the New session dialog, `.worktreeinclude` (the untracked
//! files a new branch folder needs, `.env` and the like, copied from the
//! person's checkout), and Settings → Data's list of Renviel's branch folders
//! with their size and state. gitops.rs makes and removes the folders (argv
//! only, time-capped, the repository's own programs only after consent);
//! everything here only reads, through `gitops::git_read`.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::State;

use crate::gitops::{self, LOCAL};
use crate::model::{Session, Worktree};
use crate::AppState;

/// The person's branch name is taken (`worktree:exists:renviel/x`); the
/// dialog says so in its own words (lib/worktree-options.ts).
pub const EXISTS_ERR: &str = "worktree:exists:";
/// A branch name with no letter or digit in it.
pub const BAD_NAME: &str = "worktree:bad-name";
/// A base that isn't a listed branch or names no commit.
pub const BAD_BASE: &str = "worktree:bad-base";
/// A pinned base (`WorktreeOptions::pin`) that names another commit by now.
pub const BASE_MOVED: &str = "worktree:base-moved";

/// Renviel's branch folders: `<app dir>/worktrees/<repo>-<hash>/<name>`.
pub fn folder() -> PathBuf {
    crate::store::app_dir().join("worktrees")
}

/// What a person's own click asks of a new branch folder. The default (every
/// unattended caller: the automation runner, the issue queue) is the folder
/// they always got: cut from HEAD, a free name from the stem, nothing copied.
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct WorktreeOptions {
    /// a full ref [`branch_choices`] listed; None or empty = the current HEAD
    pub base: Option<String>,
    /// the person's own branch name (`renviel/<slug>`, refused when taken)
    pub branch: Option<String>,
    /// copy what `.worktreeinclude` names (only a person's click sets it)
    pub include: bool,
    /// the full commit id `base` must name: the folder starts from that
    /// commit, replace refs ignored (a pull request's head as GitHub named
    /// it; `gitops::worktree_add_at`)
    pub pin: Option<String>,
}

/// A session that just got its branch folder, and what `.worktreeinclude`
/// copied into it: said once by the window that asked, never stored.
#[derive(Serialize)]
pub struct Branched {
    #[serde(flatten)]
    pub session: Session,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub included: Option<Included>,
}

/// stdout of a read that must succeed, trimmed
fn read(dir: &Path, args: &[&str]) -> Option<String> {
    gitops::git_read(dir, args, LOCAL).ok().filter(|o| o.ok).map(|o| o.stdout.trim().to_string())
}

/* ------------------------------------------------------------------ bases */

/// refs listed for the dialog's base picker (newest first)
const MAX_REFS: usize = 200;

/// `refs/heads/<name>` or `refs/remotes/origin/<name>` where `<name>` is
/// plain: ASCII letters, digits and `- _ . + @`, in parts that don't start
/// with a dot or a dash or end in `.lock` / `.`, no `..` and no `@{` — nothing
/// git reads as revision syntax (`main~2`, `@{1}`) or as an option, never
/// origin's HEAD, never a tag or another remote (whose short names can shadow
/// a branch's).
pub fn plain_base(base: &str) -> bool {
    let Some(name) = base.strip_prefix("refs/heads/").or_else(|| base.strip_prefix("refs/remotes/origin/")) else {
        return false;
    };
    if base.starts_with("refs/remotes/") && name == "HEAD" {
        return false;
    }
    !name.is_empty()
        && name.len() <= 200
        && !name.contains("..")
        && !name.contains("@{")
        && name.split('/').all(|part| {
            !part.is_empty()
                && !part.starts_with('.')
                && !part.starts_with('-')
                && !part.ends_with('.')
                && !part.ends_with(".lock")
                && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '+' | '@'))
        })
}

/// A base the dialog passed back, as git will be given it: one of the refs
/// [`branch_choices`] lists (see [`plain_base`]) that names a commit.
pub fn checked_base(repo: &Path, base: &str) -> Result<String, String> {
    let base = base.trim();
    if base.starts_with('-') || !plain_base(base) {
        return Err(BAD_BASE.into());
    }
    let o = gitops::git(repo, &["rev-parse", "--verify", "--quiet", &format!("{base}^{{commit}}")], LOCAL)?;
    if !o.ok {
        return Err(format!("{BAD_BASE}:{base}"));
    }
    Ok(base.to_string())
}

/// `refs/heads/x` → `x`, `refs/remotes/origin/x` → `origin/x`: what a
/// worktree remembers as its base (the pull request's target, its "beyond
/// base" count).
pub fn short_ref(full: &str) -> String {
    full.strip_prefix("refs/heads/")
        .or_else(|| full.strip_prefix("refs/remotes/"))
        .unwrap_or(full)
        .to_string()
}

/// The person's own branch name as the stem of `renviel/<stem>`: a
/// `renviel/` typed in front is dropped and the rest slugged like every
/// branch name; nothing left (no letter or digit) is refused, not renamed.
pub fn own_stem(name: &str) -> Result<String, String> {
    let n = name.trim();
    let n = match n.get(..8) {
        Some(prefix) if prefix.eq_ignore_ascii_case("renviel/") => &n[8..],
        _ => n,
    };
    let s = gitops::slug_part(n);
    if s.is_empty() {
        Err(BAD_NAME.into())
    } else {
        Ok(s)
    }
}

/// A branch the dialog can cut a branch folder from.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct BranchRef {
    /// the full ref (`refs/heads/x`, `refs/remotes/origin/x`): what is passed
    /// back, unambiguous where a tag or a branch share a short name
    pub name: String,
    /// `x`, `origin/x`
    pub label: String,
    pub remote: bool,
    /// its newest commit (unix seconds)
    pub when: i64,
}

/// What the New session dialog shows for a folder once "Work on its own
/// branch" is ticked.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct BranchChoices {
    pub repo: bool,
    pub has_commit: bool,
    /// the checked-out branch (None = a detached HEAD)
    pub head: Option<String>,
    /// HEAD's short commit
    pub head_commit: Option<String>,
    /// local branches and origin's, newest first
    pub refs: Vec<BranchRef>,
    /// there were more than [`MAX_REFS`]
    pub more: bool,
    /// stems a branch (`renviel/<stem>`) or a branch folder already has,
    /// lowercase: the name field says "taken" before the backend has to
    pub taken: Vec<String>,
    /// the repository's top holds a `.worktreeinclude`
    pub include_file: bool,
}

fn parse_refs(out: &str, max: usize) -> (Vec<BranchRef>, bool) {
    let mut refs = Vec::new();
    for line in out.lines() {
        // %(refname) NUL %(committerdate:unix)
        let (name, when) = line.split_once('\0').unwrap_or((line, ""));
        // the dialog never offers what the backend would refuse
        if !plain_base(name) {
            continue;
        }
        if refs.len() == max {
            return (refs, true);
        }
        refs.push(BranchRef {
            name: name.to_string(),
            label: short_ref(name),
            remote: name.starts_with("refs/remotes/"),
            when: when.trim().parse().unwrap_or(0),
        });
    }
    (refs, false)
}

/// The base picker's list for the repository holding `dir`; branch folders
/// of it live under `parent`.
pub fn branch_choices(dir: &Path, parent: &Path) -> BranchChoices {
    let Some(repo) = gitops::repo_root(dir) else {
        return BranchChoices::default();
    };
    let mut c = BranchChoices {
        repo: true,
        include_file: is_plain_file(&repo.join(INCLUDE_FILE)),
        ..Default::default()
    };
    c.has_commit = read(&repo, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_some();
    if !c.has_commit {
        return c;
    }
    c.head = read(&repo, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
    c.head_commit = read(&repo, &["rev-parse", "--short", "HEAD"]);
    let count = format!("--count={}", MAX_REFS * 2);
    let listed = read(
        &repo,
        &["for-each-ref", "--sort=-committerdate", "--format=%(refname)%00%(committerdate:unix)", &count, "refs/heads", "refs/remotes/origin"],
    )
    .unwrap_or_default();
    let (refs, more) = parse_refs(&listed, MAX_REFS);
    c.more = more || listed.lines().count() >= MAX_REFS * 2;
    c.refs = refs;
    let mut taken: Vec<String> = read(&repo, &["for-each-ref", "--format=%(refname)", "refs/heads/renviel/"])
        .unwrap_or_default()
        .lines()
        // renviel/x/y blocks renviel/x too (a ref can't be a folder of refs)
        .filter_map(|r| r.strip_prefix("refs/heads/renviel/")?.split('/').next().map(str::to_ascii_lowercase))
        .collect();
    if let Ok(rd) = std::fs::read_dir(gitops::worktree_home(parent, &repo)) {
        taken.extend(rd.flatten().filter_map(|e| e.file_name().into_string().ok()).map(|n| n.to_ascii_lowercase()));
    }
    taken.sort();
    taken.dedup();
    taken.truncate(5000);
    c.taken = taken;
    c
}

/// The New session dialog's base picker for the folder it holds.
#[tauri::command(async)]
pub(crate) fn git_branch_choices(workdir: String) -> Result<BranchChoices, String> {
    let dir = crate::automations::expand(&workdir);
    if workdir.trim().is_empty() || !dir.is_dir() {
        return Err("workdir does not exist".into());
    }
    Ok(branch_choices(&dir, &folder()))
}

/* -------------------------------------------------------- .worktreeinclude */

pub const INCLUDE_FILE: &str = ".worktreeinclude";
/// the include file itself
const INCLUDE_MAX_BYTES: u64 = 64 * 1024;
const INCLUDE_MAX_LINES: usize = 200;
/// each file copied
const COPY_MAX_BYTES: u64 = 5 * 1024 * 1024;
const COPY_MAX_FILES: usize = 100;
/// matches looked at before git says which are tracked: a `*` at the top of
/// a big checkout must not walk all of it
const MATCH_MAX: usize = 1000;
/// folder entries read while matching
const WALK_MAX: usize = 20_000;
/// skipped files listed by name; the rest are only counted
const SKIPPED_MAX: usize = 50;

/// What `.worktreeinclude` brought into a new branch folder.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Included {
    /// relative paths (`/` between folders), in the order found
    pub copied: Vec<String>,
    /// what wasn't copied, and why
    pub skipped: Vec<Skipped>,
    /// skips past the [`SKIPPED_MAX`] listed
    pub more: usize,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Skipped {
    /// the file, or the line of `.worktreeinclude`
    pub path: String,
    /// "large" (over 5 MB) | "link" (a symbolic link on the way) | "exists"
    /// (the new folder has it already) | "limit" (past 100 files, or too much
    /// to look through) | "pattern" (a line that isn't a relative path) | "error"
    pub reason: &'static str,
}

impl Included {
    fn skip(&mut self, path: impl Into<String>, reason: &'static str) {
        if self.skipped.len() < SKIPPED_MAX {
            self.skipped.push(Skipped { path: path.into(), reason });
        } else {
            self.more += 1;
        }
    }
}

fn is_plain_file(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok_and(|m| m.is_file())
}

/// One line of `.worktreeinclude` as its path parts: a path relative to the
/// repository's top whose parts may hold `*` (any run of characters) and `?`
/// (one), never across a `/`. None for what isn't one: an absolute path, `~`,
/// a drive or `:`, `..`, `.git`, `**`, a `!` and a folder (a trailing `/`).
fn include_pattern(line: &str) -> Option<Vec<String>> {
    let l = line.trim().replace('\\', "/");
    if l.is_empty() || l.starts_with('/') || l.starts_with('~') || l.starts_with('!') || l.contains(':') || l.ends_with('/') {
        return None;
    }
    let parts: Vec<String> = l.split('/').filter(|p| !p.is_empty() && *p != ".").map(str::to_string).collect();
    let bad = |p: &String| p == ".." || p.eq_ignore_ascii_case(".git") || p.contains("**");
    if parts.is_empty() || parts.iter().any(bad) {
        return None;
    }
    Some(parts)
}

/// `*` = any run of characters (none too), `?` = exactly one; the rest as it is.
fn glob(pattern: &str, name: &str) -> bool {
    let (p, n): (Vec<char>, Vec<char>) = (pattern.chars().collect(), name.chars().collect());
    let (mut pi, mut ni) = (0, 0);
    let (mut star, mut mark) = (None, 0);
    while ni < n.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == n[ni]) {
            pi += 1;
            ni += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = ni;
            pi += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ni = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Walking the checkout for the files the patterns name.
struct Walk<'a> {
    entries: usize,
    found: Vec<String>,
    seen: HashSet<String>,
    full: bool,
    out: &'a mut Included,
}

impl Walk<'_> {
    /// `parts` matched against the entries of `dir` (`rel` = its path from the
    /// top): never through a symbolic link, into `.git` or into a nested
    /// repository (a folder holding its own `.git`)
    fn walk(&mut self, dir: &Path, rel: &str, parts: &[String]) {
        if self.full {
            return;
        }
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        let mut names: Vec<(String, std::fs::FileType)> = rd
            .flatten()
            .filter_map(|e| Some((e.file_name().into_string().ok()?, e.file_type().ok()?)))
            .collect();
        self.entries += names.len();
        if self.entries > WALK_MAX {
            self.full = true;
            return;
        }
        names.sort_by(|a, b| a.0.cmp(&b.0));
        let (part, rest) = (&parts[0], &parts[1..]);
        let literal = !part.contains(['*', '?']);
        for (name, ft) in names {
            if name.eq_ignore_ascii_case(".git") || !glob(part, &name) {
                continue;
            }
            let path = dir.join(&name);
            let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            if ft.is_symlink() {
                // said when the person named it (a `*` meets links they never meant)
                if literal || rest.is_empty() {
                    self.out.skip(r, "link");
                }
                continue;
            }
            if rest.is_empty() {
                if ft.is_file() && self.seen.insert(r.clone()) {
                    if self.found.len() == MATCH_MAX {
                        self.full = true;
                        return;
                    }
                    self.found.push(r);
                }
            } else if ft.is_dir() && std::fs::symlink_metadata(path.join(".git")).is_err() {
                self.walk(&path, &r, rest);
            }
        }
    }
}

/// The paths of `rels` git tracks in `repo` (pathspecs taken literally: a
/// file named `*.env` is that file, not a glob). None = git couldn't say.
fn tracked(repo: &Path, rels: &[String]) -> Option<HashSet<String>> {
    let mut out = HashSet::new();
    for chunk in rels.chunks(200) {
        let mut args = vec!["--literal-pathspecs", "ls-files", "-z", "--cached", "--"];
        args.extend(chunk.iter().map(String::as_str));
        let o = gitops::git_read(repo, &args, LOCAL).ok()?;
        if !o.ok {
            return None;
        }
        out.extend(o.stdout.split('\0').filter(|s| !s.is_empty()).map(str::to_string));
    }
    Some(out)
}

/// Copies one untracked file of the checkout at `src` into the branch folder
/// at `dst`: a regular file of at most 5 MB, written only where nothing is
/// (a tracked file of the new folder is never replaced), through folders
/// that are real folders there (a tracked link on the way would put it
/// outside the branch folder).
fn copy_one(src: &Path, dst: &Path, rel: &str) -> Result<(), &'static str> {
    let parts: Vec<&str> = rel.split('/').collect();
    let (file, folders) = parts.split_last().ok_or("error")?;
    // the walk went through real folders only; still so (none became a link
    // pointing out of the checkout since)
    let mut on_the_way = src.to_path_buf();
    for p in folders {
        on_the_way.push(p);
        if !std::fs::symlink_metadata(&on_the_way).is_ok_and(|m| m.is_dir()) {
            return Err("link");
        }
    }
    let from = src.join(rel);
    let meta = std::fs::symlink_metadata(&from).map_err(|_| "error")?;
    if meta.file_type().is_symlink() {
        return Err("link");
    }
    if !meta.is_file() {
        return Err("error");
    }
    if meta.len() > COPY_MAX_BYTES {
        return Err("large");
    }
    let mut dir = dst.to_path_buf();
    for p in folders {
        dir.push(p);
        match std::fs::symlink_metadata(&dir) {
            Ok(m) if m.file_type().is_symlink() => return Err("link"),
            Ok(m) if m.is_dir() => {}
            Ok(_) => return Err("exists"),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => std::fs::create_dir(&dir).map_err(|_| "error")?,
            Err(_) => return Err("error"),
        }
    }
    let mut f = std::fs::File::open(&from).map_err(|_| "error")?;
    // the file opened is the one looked at, not a link put there since
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let now = f.metadata().map_err(|_| "error")?;
        if now.ino() != meta.ino() || now.dev() != meta.dev() {
            return Err("link");
        }
    }
    let mut bytes = Vec::new();
    (&mut f).take(COPY_MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|_| "error")?;
    if bytes.len() as u64 > COPY_MAX_BYTES {
        return Err("large");
    }
    // create_new: never over what is there (a link included)
    let mut to = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dir.join(file))
        .map_err(|e| if e.kind() == std::io::ErrorKind::AlreadyExists { "exists" } else { "error" })?;
    to.write_all(&bytes).map_err(|_| "error")?;
    let _ = std::fs::set_permissions(dir.join(file), meta.permissions());
    Ok(())
}

/// What the `.worktreeinclude` at the top of the checkout `src` names, copied
/// into the new branch folder `dst`: only files git doesn't track there
/// (ignored or untracked: `.env`, `.env.local`), regular files of at most
/// 5 MB, at most 100. None = there is no such file (nothing is copied by
/// default); a link or a folder in its place is not followed.
pub fn copy_included(src: &Path, dst: &Path) -> Option<Included> {
    let file = src.join(INCLUDE_FILE);
    let meta = std::fs::symlink_metadata(&file).ok()?;
    if !meta.is_file() {
        return None;
    }
    let mut out = Included::default();
    if meta.len() > INCLUDE_MAX_BYTES {
        out.skip(INCLUDE_FILE, "limit");
        return Some(out);
    }
    let Ok(text) = std::fs::read_to_string(&file) else {
        out.skip(INCLUDE_FILE, "error");
        return Some(out);
    };
    let mut patterns = Vec::new();
    for line in text.lines().take(INCLUDE_MAX_LINES) {
        let l = line.trim();
        if l.is_empty() || l.starts_with('#') {
            continue;
        }
        match include_pattern(l) {
            Some(p) => patterns.push(p),
            None => out.skip(l.chars().take(120).collect::<String>(), "pattern"),
        }
    }
    let found = {
        let mut w = Walk { entries: 0, found: Vec::new(), seen: HashSet::new(), full: false, out: &mut out };
        for parts in &patterns {
            w.walk(src, "", parts);
        }
        if w.full {
            w.out.skip(INCLUDE_FILE, "limit");
        }
        w.found
    };
    if found.is_empty() {
        return Some(out);
    }
    let Some(tracked) = tracked(src, &found) else {
        out.skip(INCLUDE_FILE, "error");
        return Some(out);
    };
    for rel in found.into_iter().filter(|r| !tracked.contains(r)) {
        if out.copied.len() == COPY_MAX_FILES {
            out.skip(rel, "limit");
            continue;
        }
        match copy_one(src, dst, &rel) {
            Ok(()) => out.copied.push(rel),
            Err(reason) => out.skip(rel, reason),
        }
    }
    Some(out)
}

/// The lines of the checkout's `.worktreeinclude` (comments and blank
/// lines out, at most 20): what a fork's pull request folder was NOT given,
/// named in the notice that offers to copy them anyway.
pub fn include_lines(repo: &Path) -> Vec<String> {
    let file = repo.join(INCLUDE_FILE);
    let Ok(meta) = std::fs::symlink_metadata(&file) else { return Vec::new() };
    if !meta.is_file() || meta.len() > INCLUDE_MAX_BYTES {
        return Vec::new();
    }
    std::fs::read_to_string(&file)
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .take(20)
        .map(|l| crate::pr_inbox::visible(l).chars().take(120).collect())
        .collect()
}

/// `.worktreeinclude` lines of the session's own checkout, for a branch
/// folder that skipped them (a fork's pull request).
#[tauri::command(async)]
pub(crate) fn worktree_include_lines(session_id: String, state: State<AppState>) -> Vec<String> {
    let wt = state.store.lock().unwrap().sessions.get(&session_id).and_then(|s| s.worktree.clone());
    wt.map(|w| include_lines(&w.repo)).unwrap_or_default()
}

/// "Run anyway" on a fork's pull request folder: copy what the checkout's
/// `.worktreeinclude` names now, the person having seen the list.
#[tauri::command(async)]
pub(crate) fn worktree_include_now(session_id: String, state: State<AppState>) -> Result<Option<Included>, String> {
    let (wt, workdir) = {
        let st = state.store.lock().unwrap();
        let s = st.sessions.get(&session_id).ok_or("session not found")?;
        (s.worktree.clone().ok_or("not a branch folder")?, s.workdir.clone())
    };
    Ok(include_into(&wt, &workdir))
}

/// `.worktreeinclude` for a branch folder just made: from the checkout it
/// was cut from (`wt.repo`, the top of the person's folder) into the new
/// folder's top (the session may start in a sub-folder of it).
pub fn include_into(wt: &Worktree, start: &Path) -> Option<Included> {
    let top = gitops::repo_root(start)?;
    copy_included(&wt.repo, &top)
}

/* ------------------------------------------------- Settings → Data's list */

/// branch folders listed
const LIST_MAX: usize = 200;
/// counting a folder's size stops past any of these: "> N" is shown then
const SIZE_MAX_BYTES: u64 = 10 * 1024 * 1024 * 1024;
const SIZE_MAX_ENTRIES: usize = 500_000;
const SIZE_MAX_TIME: Duration = Duration::from_secs(5);

/// One of Renviel's branch folders.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct WorktreeRow {
    pub path: String,
    /// the person's repository it belongs to; None = git can't read the
    /// folder any more (its repository moved or is gone)
    pub repo: Option<String>,
    /// its branch; None = a detached HEAD (or unreadable)
    pub branch: Option<String>,
    /// "clean" (nothing to lose: no change, untracked files counted, and no
    /// commit only it holds) | "changes" | "unknown"
    pub state: &'static str,
    /// the sessions that work in it (none = unused)
    pub sessions: Vec<RowSession>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct RowSession {
    pub id: String,
    pub title: String,
}

/// A session and the folders it needs to stay: where it works, and for a
/// session on its own branch the checkout it came from and goes back to.
pub struct User {
    pub id: String,
    pub title: String,
    pub paths: Vec<PathBuf>,
}

fn users_of(sessions: &std::collections::HashMap<String, Session>) -> Vec<User> {
    sessions
        .values()
        .map(|s| {
            let mut paths = vec![s.workdir.clone()];
            if let Some(wt) = &s.worktree {
                paths.push(wt.repo.clone());
                paths.extend(wt.origin.clone());
            }
            User { id: s.id.clone(), title: s.title.clone(), paths }
        })
        .collect()
}

fn canon(p: &Path) -> PathBuf {
    p.canonicalize().unwrap_or_else(|_| p.to_path_buf())
}

fn inside(p: &Path, folder: &Path) -> bool {
    p.starts_with(folder) || canon(p).starts_with(canon(folder))
}

fn sessions_in(folder: &Path, users: &[User]) -> Vec<RowSession> {
    users
        .iter()
        .filter(|u| u.paths.iter().any(|p| inside(p, folder)))
        .map(|u| RowSession { id: u.id.clone(), title: u.title.clone() })
        .collect()
}

/// The folders under `parent/<group>/` (no links), sorted, at most
/// [`LIST_MAX`].
fn folders(parent: &Path) -> Vec<PathBuf> {
    let real_dirs = |d: &Path| -> Vec<PathBuf> {
        let Ok(rd) = std::fs::read_dir(d) else { return Vec::new() };
        let mut v: Vec<PathBuf> =
            rd.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).map(|e| e.path()).collect();
        v.sort();
        v
    };
    real_dirs(parent).iter().flat_map(|g| real_dirs(g.as_path())).take(LIST_MAX).collect()
}

/// A linked worktree's own top: `.git` is a file there (a folder that only
/// sits inside some other repository — a home folder kept in git — is not one).
fn linked_worktree(folder: &Path) -> bool {
    is_plain_file(&folder.join(".git")) && gitops::repo_root(folder).is_some_and(|top| canon(&top) == canon(folder))
}

/// Commits reachable from `rev` and from no branch (but `except`), remote
/// branch or tag: what would be lost with it. None = git couldn't say.
fn own_commits(repo: &Path, rev: &str, except: Option<&str>) -> Option<u32> {
    let mut args = vec!["rev-list", "--count", rev, "--not"];
    let ex = except.map(|b| format!("--exclude={b}"));
    if let Some(e) = &ex {
        args.push(e.as_str());
    }
    args.extend(["--branches", "--remotes", "--tags"]);
    read(repo, &args)?.parse().ok()
}

/// A branch folder's repository, branch and state (its sessions are filled
/// in by the caller).
fn inspect(folder: &Path) -> WorktreeRow {
    let mut row = WorktreeRow {
        path: folder.to_string_lossy().into_owned(),
        repo: None,
        branch: None,
        state: "unknown",
        sessions: Vec::new(),
    };
    if !linked_worktree(folder) {
        return row;
    }
    let Some(common) = read(folder, &["rev-parse", "--path-format=absolute", "--git-common-dir"]) else {
        return row;
    };
    let common = PathBuf::from(common);
    // `<repo>/.git` → `<repo>`; a bare repository is its own folder
    let repo = if common.file_name().is_some_and(|n| n == ".git") {
        common.parent().map(Path::to_path_buf).unwrap_or(common)
    } else {
        common
    };
    row.repo = Some(repo.to_string_lossy().into_owned());
    row.branch = read(folder, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
    row.state = match gitops::status_is_clean(folder, false) {
        // a detached HEAD's commits are on no branch: kept only by this folder
        Ok(true) if row.branch.is_some() || own_commits(folder, "HEAD", None) == Some(0) => "clean",
        Ok(_) => "changes",
        Err(_) => "unknown",
    };
    row
}

/// Every branch folder under `parent` with its state and the sessions in it.
pub fn list(parent: &Path, users: &[User]) -> Vec<WorktreeRow> {
    let all = folders(parent);
    let mut rows = Vec::with_capacity(all.len());
    // a few at a time: each is a handful of git calls
    for batch in all.chunks(8) {
        let got: Vec<WorktreeRow> = std::thread::scope(|sc| {
            let hs: Vec<_> = batch.iter().map(|f| sc.spawn(move || inspect(f))).collect();
            hs.into_iter()
                .zip(batch)
                .map(|(h, f)| {
                    h.join().unwrap_or_else(|_| WorktreeRow {
                        path: f.to_string_lossy().into_owned(),
                        repo: None,
                        branch: None,
                        state: "unknown",
                        sessions: Vec::new(),
                    })
                })
                .collect()
        });
        rows.extend(got);
    }
    for row in &mut rows {
        row.sessions = sessions_in(Path::new(&row.path), users);
    }
    rows
}

/// `path` as one of the folders [`list`] shows (`parent/<group>/<name>`, real
/// folders, real paths compared), never anything else the webview names.
fn listed_folder(parent: &Path, path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    let real = |d: &Path| std::fs::symlink_metadata(d).is_ok_and(|m| m.is_dir());
    let group = p.parent().ok_or("not a branch folder")?;
    let root = parent.canonicalize().map_err(|_| "not a branch folder".to_string())?;
    if !real(&p) || !real(group) || canon(&p).parent().and_then(Path::parent) != Some(root.as_path()) {
        return Err("not a branch folder".into());
    }
    Ok(p)
}

/// How much a branch folder holds (`bytes`); `capped` = counting stopped at a
/// limit, so it holds at least that much. Links are not followed.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct DiskSize {
    pub bytes: u64,
    pub capped: bool,
}

pub fn disk_size(folder: &Path) -> DiskSize {
    let start = Instant::now();
    let (mut bytes, mut seen) = (0u64, 0usize);
    let mut todo = vec![folder.to_path_buf()];
    while let Some(dir) = todo.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            seen += 1;
            if bytes > SIZE_MAX_BYTES || seen > SIZE_MAX_ENTRIES || (seen % 512 == 0 && start.elapsed() > SIZE_MAX_TIME) {
                return DiskSize { bytes, capped: true };
            }
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                todo.push(e.path());
            } else if ft.is_file() {
                bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    DiskSize { bytes, capped: false }
}

/// Removes a branch folder nobody needs: a clean one (see [`WorktreeRow::state`])
/// through gitops' removal (no hook or filter of the repository runs); its
/// branch goes too when nothing on it is anywhere else (a branch folder
/// nobody worked in), while a branch with commits of its own stays. The
/// caller checked that no session uses it.
pub fn remove_folder(folder: &Path) -> Result<(), String> {
    let row = inspect(folder);
    match row.state {
        "clean" => {}
        "changes" => return Err("worktree:dirty".into()),
        _ => return Err("worktree:unknown".into()),
    }
    let repo = PathBuf::from(row.repo.ok_or("worktree:unknown")?);
    let branch = row.branch.unwrap_or_default();
    let drop = branch.starts_with("renviel/")
        && own_commits(&repo, &format!("refs/heads/{branch}"), Some(&branch)) == Some(0);
    let wt = Worktree { repo, branch, base: String::new(), origin: None };
    gitops::worktree_remove(&wt, folder, false, drop)?;
    crate::checkpoint::forget(folder);
    // the repository's group folder goes once it is empty
    if let Some(group) = folder.parent() {
        let _ = std::fs::remove_dir(group);
    }
    Ok(())
}

/// Settings → Data: Renviel's branch folders.
#[tauri::command(async)]
pub(crate) fn list_worktrees(state: State<AppState>) -> Vec<WorktreeRow> {
    let users = users_of(&state.store.lock().unwrap().sessions);
    list(&folder(), &users)
}

/// One listed branch folder's size, counted off the UI thread and capped.
#[tauri::command(async)]
pub(crate) fn worktree_disk_size(path: String) -> Result<DiskSize, String> {
    Ok(disk_size(&listed_folder(&folder(), &path)?))
}

/// Removes one listed branch folder: refused when a session works in it
/// (`worktree:in-use`) or it holds changes (`worktree:dirty`).
#[tauri::command(async)]
pub(crate) fn remove_worktree(path: String, state: State<AppState>) -> Result<(), String> {
    let folder = listed_folder(&folder(), &path)?;
    let users = users_of(&state.store.lock().unwrap().sessions);
    // (one that couldn't be read may work in it)
    if crate::store::sessions_unread() || !sessions_in(&folder, &users).is_empty() {
        return Err("worktree:in-use".into());
    }
    remove_folder(&folder)
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Removed {
    pub removed: Vec<String>,
    /// clean, unused folders whose removal failed
    pub failed: usize,
}

/// "Remove unused clean ones": every clean branch folder no session uses.
#[tauri::command(async)]
pub(crate) fn remove_unused_worktrees(state: State<AppState>) -> Removed {
    let users = users_of(&state.store.lock().unwrap().sessions);
    let mut out = Removed { removed: Vec::new(), failed: 0 };
    for row in list(&folder(), &users) {
        if row.state != "clean" || !row.sessions.is_empty() {
            continue;
        }
        // a session that couldn't be read may work in it
        if crate::store::sessions_unread() {
            out.failed += 1;
            continue;
        }
        match remove_folder(Path::new(&row.path)) {
            Ok(()) => out.removed.push(row.path),
            Err(_) => out.failed += 1,
        }
    }
    out
}

// ---------- removing unused clean folders by themselves ----------

/// Settings → Data → Branch folders: remove the clean folders no session uses
/// by themselves (off by default). `after_days` = how long a folder has to be
/// unused first (0 = never by age; unused = no file in it changed, see
/// [`last_change`]), `on_merge` = also as soon as its commits are on another
/// branch or the remote (merged or pushed). A folder with changes, one git
/// can't read, or one whose ignored files hold more than rebuildable output
/// ([`ignored_to_lose`]) is never removed; see [`cleanup_due`].
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
pub struct WorktreeCleanup {
    #[serde(default)]
    pub after_days: u32,
    #[serde(default)]
    pub on_merge: bool,
}

/// longest wait the setting takes (a year)
pub const CLEANUP_MAX_DAYS: u32 = 365;
/// a folder younger than this is never removed, whatever the setting: one a
/// session is being made in right now isn't in any session yet
pub const CLEANUP_MIN_AGE: Duration = Duration::from_secs(60 * 60);
/// how often the cleanup looks (and once shortly after launch)
pub const CLEANUP_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

impl WorktreeCleanup {
    /// The setting as it may be stored: a wait of at most a year.
    pub fn clean(self) -> Self {
        Self { after_days: self.after_days.min(CLEANUP_MAX_DAYS), on_merge: self.on_merge }
    }
    pub fn on(&self) -> bool {
        self.after_days > 0 || self.on_merge
    }
}

/// Folders a build or a package manager makes again from the project's own
/// files: what an ignore rule hides in them is never anyone's only copy, so
/// the automatic cleanup may take a folder that holds them (and the "last
/// change" walk doesn't look inside them).
pub const REGENERABLE_DIRS: [&str; 18] = [
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".turbo",
    ".cache",
    ".parcel-cache",
    ".gradle",
    ".venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".tox",
    "coverage",
];

/// Files the operating system leaves in a folder it showed (no one's work).
const OS_LITTER: [&str; 3] = [".DS_Store", "Thumbs.db", "desktop.ini"];

/// An ignored path (relative, `/`-separated, a folder ending in `/`) that is
/// nothing to lose: inside or itself one of [`REGENERABLE_DIRS`], or OS litter.
pub fn regenerable(rel: &str) -> bool {
    let parts: Vec<&str> = rel.trim_end_matches('/').split('/').collect();
    let (name, dirs) = parts.split_last().map(|(n, d)| (*n, d)).unwrap_or(("", &[]));
    let folder = rel.ends_with('/');
    dirs.iter().any(|d| REGENERABLE_DIRS.contains(d))
        || (folder && REGENERABLE_DIRS.contains(&name))
        || (!folder && OS_LITTER.contains(&name))
}

/// The largest file [`same_as_checkout`] compares (what `.worktreeinclude`
/// copies at most).
const COPY_COMPARE_MAX: u64 = 5 * 1024 * 1024;

/// `rel` in the branch folder is a plain file whose bytes the checkout `repo`
/// holds at the same path (a `.worktreeinclude` copy nobody changed): taking
/// it loses nothing. Links are never followed on either side.
fn same_as_checkout(folder: &Path, repo: &Path, rel: &str) -> bool {
    let plain = !rel.is_empty() && Path::new(rel).components().all(|c| matches!(c, std::path::Component::Normal(_)));
    if !plain {
        return false;
    }
    let (a, b) = (folder.join(rel), repo.join(rel));
    let file = |p: &Path| std::fs::symlink_metadata(p).ok().filter(|m| m.is_file()).map(|m| m.len());
    match (file(&a), file(&b)) {
        (Some(x), Some(y)) if x == y && x <= COPY_COMPARE_MAX => {
            matches!((std::fs::read(&a), std::fs::read(&b)), (Ok(x), Ok(y)) if x == y)
        }
        _ => false,
    }
}

/// What the branch folder's ignored files hold that removing it would lose:
/// every ignored path git lists (`status --ignored=matching`, read with the
/// repository's filters off; an ignored folder is one entry, not looked
/// into) but those that are [`regenerable`] or an unchanged copy of the
/// checkout's file. None = git couldn't say (the caller keeps the folder).
pub fn ignored_to_lose(folder: &Path, repo: &Path) -> Option<Vec<String>> {
    let args = ["status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=all", "--ignore-submodules=dirty"];
    let o = gitops::git_read(folder, &args, LOCAL).ok().filter(|o| o.ok)?;
    Some(
        o.stdout
            .split('\0')
            .filter_map(|e| e.strip_prefix("!! "))
            .filter(|rel| !regenerable(rel) && (rel.ends_with('/') || !same_as_checkout(folder, repo, rel)))
            .map(str::to_string)
            .collect(),
    )
}

/// How far the "last change" walk looks before it gives up (and the folder
/// counts as of unknown age: the cleanup leaves it alone).
const WALK_MAX_ENTRIES: usize = 300_000;
const WALK_MAX_TIME: Duration = Duration::from_secs(5);

/// When a branch folder last changed: the newest modification time of the
/// folder and of everything in it, at any depth (a file edited, added or
/// removed anywhere; links not followed; `.git` and [`REGENERABLE_DIRS`]
/// not looked into), and of its worktree git files (`HEAD`, `index`,
/// `logs/HEAD`: a commit, a checkout, a reset, `git add`). None = nothing
/// could be read, or the folder is too big to look through in
/// [`WALK_MAX_TIME`].
pub fn last_change(folder: &Path) -> Option<std::time::SystemTime> {
    let mtime = |p: &Path| std::fs::symlink_metadata(p).and_then(|m| m.modified()).ok();
    let mut newest = mtime(folder);
    let mut keep = |t: Option<std::time::SystemTime>| {
        if t > newest {
            newest = t;
        }
    };
    // a linked worktree's `.git` file names its own git folder
    if let Ok(text) = std::fs::read_to_string(folder.join(".git")) {
        if let Some(dir) = text.lines().find_map(|l| l.strip_prefix("gitdir:")).map(|d| PathBuf::from(d.trim())) {
            let dir = if dir.is_absolute() { dir } else { folder.join(dir) };
            for f in ["HEAD", "index", "logs/HEAD"] {
                keep(mtime(&dir.join(f)));
            }
        }
    }
    let start = Instant::now();
    let mut seen = 0usize;
    let mut todo = vec![folder.to_path_buf()];
    while let Some(dir) = todo.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            seen += 1;
            if seen > WALK_MAX_ENTRIES || (seen.is_multiple_of(512) && start.elapsed() > WALK_MAX_TIME) {
                return None;
            }
            let Ok(meta) = e.metadata() else { continue };
            keep(meta.modified().ok());
            let name = e.file_name();
            let skip = name == ".git" || name.to_str().is_some_and(|n| REGENERABLE_DIRS.contains(&n));
            if meta.is_dir() && !skip {
                todo.push(e.path());
            }
        }
    }
    newest
}

/// Whether the cleanup takes this folder now: it is clean, no session uses
/// it, it is at least [`CLEANUP_MIN_AGE`] old, and either it has been unused
/// for `after_days` or (`on_merge`) its commits are elsewhere (`merged`).
pub fn cleanup_due(row: &WorktreeRow, age: Option<Duration>, merged: bool, cfg: WorktreeCleanup) -> bool {
    let Some(age) = age else { return false };
    if row.state != "clean" || !row.sessions.is_empty() || age < CLEANUP_MIN_AGE || !cfg.on() {
        return false;
    }
    let by_age = cfg.after_days > 0 && age >= Duration::from_secs(u64::from(cfg.after_days) * 24 * 60 * 60);
    by_age || (cfg.on_merge && merged)
}

/// What one cleanup pass removed.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct CleanupReport {
    pub removed: Vec<String>,
    /// what they held (counted before removal; capped counts add up as counted)
    pub bytes: u64,
    /// folders it meant to remove whose removal failed
    pub failed: usize,
}

/// One pass over `parent`'s branch folders. `in_use` is asked again right
/// before a folder goes (a session may have started using it meanwhile).
pub fn cleanup_pass(
    parent: &Path,
    users: &[User],
    cfg: WorktreeCleanup,
    now: std::time::SystemTime,
    in_use: &dyn Fn(&Path) -> bool,
) -> CleanupReport {
    let mut out = CleanupReport::default();
    if !cfg.on() {
        return out;
    }
    for row in list(parent, users) {
        if row.state != "clean" || !row.sessions.is_empty() {
            continue;
        }
        let folder = PathBuf::from(&row.path);
        let age = last_change(&folder).map(|t| now.duration_since(t).unwrap_or_default());
        // the commits are on another branch, a remote or a tag (or there are none of its own)
        let merged = cfg.on_merge && own_commits(&folder, "HEAD", row.branch.as_deref()) == Some(0);
        if !cleanup_due(&row, age, merged, cfg) {
            continue;
        }
        // "clean" leaves ignored files out, and removing the folder deletes
        // them: nobody is asked here, so one holding anything but rebuildable
        // output (a `.env.local`, a local database) is left alone
        let lose = row.repo.as_deref().and_then(|repo| ignored_to_lose(&folder, Path::new(repo)));
        if lose.is_none_or(|l| !l.is_empty()) || in_use(&folder) {
            continue;
        }
        let size = disk_size(&folder);
        match remove_folder(&folder) {
            Ok(()) => {
                out.bytes += size.bytes;
                out.removed.push(row.path);
            }
            Err(_) => out.failed += 1,
        }
    }
    out
}

/// At launch (after a short wait) and every [`CLEANUP_EVERY`] while the app
/// runs: the cleanup pass with the stored setting; what it removed is told
/// to the main window (`worktrees-cleaned`, App toasts it).
pub fn start_cleanup(app: tauri::AppHandle) {
    use tauri::{Emitter, Manager};
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(90));
        let mut last: Option<std::time::SystemTime> = None;
        loop {
            let now = std::time::SystemTime::now();
            // the wall clock (a sleeping Mac's six hours don't stand still)
            if last.is_none_or(|l| now.duration_since(l).unwrap_or_default() >= CLEANUP_EVERY) {
                last = Some(now);
                let state = app.state::<AppState>();
                let (cfg, users) = {
                    let store = state.store.lock().unwrap_or_else(|e| e.into_inner());
                    (store.settings.worktree_cleanup.clean(), users_of(&store.sessions))
                };
                // (a session that couldn't be read may work in one)
                if cfg.on() && !crate::store::sessions_unread() {
                    let in_use = |f: &Path| {
                        let store = state.store.lock().unwrap_or_else(|e| e.into_inner());
                        !sessions_in(f, &users_of(&store.sessions)).is_empty()
                    };
                    let report = cleanup_pass(&folder(), &users, cfg, now, &in_use);
                    if !report.removed.is_empty() {
                        let _ = app.emit_to("main", "worktrees-cleaned", &report);
                    }
                }
            }
            std::thread::sleep(Duration::from_secs(5 * 60));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The lines a fork's folder skipped, named in the notice
    #[test]
    fn the_include_lines_are_named_without_comments() {
        let d = std::env::temp_dir().join(format!("renviel-incl-lines-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        assert!(include_lines(&d).is_empty());
        std::fs::write(d.join(INCLUDE_FILE), "# secrets\n.env\n\n  .env.local  \nconfig/*.key\n").unwrap();
        assert_eq!(include_lines(&d), [".env", ".env.local", "config/*.key"]);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// plain git (no Renviel hardening), output on success
    fn g(dir: &Path, args: &[&str]) -> String {
        let o = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(o.status.success(), "{args:?}: {}", String::from_utf8_lossy(&o.stderr));
        String::from_utf8_lossy(&o.stdout).into_owned()
    }

    /// a throwaway repository with one commit on `main`
    fn fixture(tag: &str) -> (PathBuf, PathBuf) {
        let tmp = std::env::temp_dir().join(format!("renviel-wto-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let repo = tmp.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        g(&repo, &["init", "-q", "-b", "main"]);
        g(&repo, &["config", "user.email", "t@example.com"]);
        g(&repo, &["config", "user.name", "T"]);
        std::fs::write(repo.join("f.txt"), "hi\n").unwrap();
        g(&repo, &["add", "-A"]);
        g(&repo, &["commit", "-q", "-m", "first"]);
        (tmp, repo)
    }

    #[test]
    fn a_base_is_a_plain_local_or_origin_branch() {
        for ok in ["refs/heads/main", "refs/heads/feature/JIRA-12_fix", "refs/remotes/origin/release/1.2.3", "refs/heads/a+b@c"] {
            assert!(plain_base(ok), "{ok}");
        }
        for bad in [
            "main",
            "-main",
            "refs/heads/-x",
            "refs/heads/main~1",
            "refs/heads/main^",
            "refs/heads/a..b",
            "refs/heads/x@{1}",
            "refs/heads/x y",
            "refs/heads/.hidden",
            "refs/heads/x.lock",
            "refs/heads/x/",
            "refs/heads//x",
            "refs/heads/",
            "refs/heads/x;rm",
            "refs/tags/v1",
            "refs/remotes/upstream/main",
            "refs/remotes/origin/HEAD",
            "HEAD",
            "refs/heads/ü",
        ] {
            assert!(!plain_base(bad), "{bad}");
        }
        assert_eq!(short_ref("refs/heads/feature/x"), "feature/x");
        assert_eq!(short_ref("refs/remotes/origin/x"), "origin/x");
    }

    #[test]
    fn own_names_are_slugged_under_renviel() {
        assert_eq!(own_stem("Fix the auth!").unwrap(), "fix-the-auth");
        assert_eq!(own_stem("renviel/my-fix").unwrap(), "my-fix");
        assert_eq!(own_stem("Renviel/Çöp").unwrap(), "cop");
        assert_eq!(own_stem("feature/auth").unwrap(), "feature-auth");
        assert_eq!(own_stem("!!!").unwrap_err(), BAD_NAME);
        assert_eq!(own_stem("  ").unwrap_err(), BAD_NAME);
    }

    #[test]
    fn include_lines_are_relative_paths_with_simple_globs() {
        assert_eq!(include_pattern(".env").unwrap(), [".env"]);
        assert_eq!(include_pattern("./apps/*/.env.local").unwrap(), ["apps", "*", ".env.local"]);
        assert_eq!(include_pattern("config\\local.json").unwrap(), ["config", "local.json"]);
        for bad in ["/etc/passwd", "~/x", "../up", "a/../../b", "C:\\x", ".git/config", "a/.GIT/x", "**/.env", "!keep", "dir/", "  "] {
            assert!(include_pattern(bad).is_none(), "{bad}");
        }
        assert!(glob(".env*", ".env") && glob(".env*", ".env.local") && !glob(".env*", "x.env"));
        assert!(glob("f-??.txt", "f-01.txt") && !glob("f-??.txt", "f-1.txt"));
        assert!(glob("*", ".hidden") && glob("*.json", "a.json") && !glob("*.json", "a.json5"));
        assert!(glob("a*b*c", "aXXbYYc") && !glob("a*b*c", "aXXbYY"));
    }

    /// Branches newest first, local and origin's, never origin's HEAD; the
    /// names a branch folder can't take; the include file seen.
    #[test]
    fn the_base_picker_lists_local_and_origin_branches() {
        let (tmp, repo) = fixture("choices");
        let parent = tmp.join("worktrees");
        // nothing to choose from outside a repository / before the first commit
        assert_eq!(branch_choices(&tmp, &parent), BranchChoices::default());
        let empty = tmp.join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        g(&empty, &["init", "-q", "-b", "main"]);
        let c = branch_choices(&empty, &parent);
        assert!(c.repo && !c.has_commit && c.refs.is_empty());

        g(&repo, &["branch", "older"]);
        g(&repo, &["checkout", "-q", "-b", "feature/new"]);
        std::fs::write(repo.join("g.txt"), "x\n").unwrap();
        g(&repo, &["add", "-A"]);
        // a newer commit than main's
        let out = std::process::Command::new("git")
            .args(["commit", "-q", "-m", "newer"])
            .env("GIT_COMMITTER_DATE", "2099-01-01T00:00:00 +0000")
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        g(&repo, &["checkout", "-q", "main"]);
        let bare = tmp.join("origin.git");
        std::fs::create_dir_all(&bare).unwrap();
        g(&bare, &["init", "-q", "--bare"]);
        g(&repo, &["remote", "add", "origin", &bare.to_string_lossy()]);
        g(&repo, &["push", "-q", "origin", "main", "feature/new"]);
        g(&repo, &["fetch", "-q", "origin"]);
        g(&repo, &["remote", "set-head", "origin", "main"]);
        g(&repo, &["branch", "renviel/taken-one"]);
        std::fs::write(repo.join(INCLUDE_FILE), ".env\n").unwrap();
        std::fs::create_dir_all(gitops::worktree_home(&parent, &gitops::repo_root(&repo).unwrap()).join("Old-Folder")).unwrap();

        let c = branch_choices(&repo, &parent);
        assert!(c.repo && c.has_commit && c.include_file && !c.more);
        assert_eq!(c.head.as_deref(), Some("main"));
        assert!(c.head_commit.as_deref().is_some_and(|h| h.len() >= 7));
        let names: Vec<&str> = c.refs.iter().map(|r| r.name.as_str()).collect();
        // the newest commit first; origin's HEAD isn't a branch
        assert!(names[0].ends_with("feature/new"), "{names:?}");
        for want in ["refs/heads/main", "refs/heads/older", "refs/heads/feature/new", "refs/remotes/origin/main", "refs/remotes/origin/feature/new"] {
            assert!(names.contains(&want), "{want} missing from {names:?}");
        }
        assert!(!names.iter().any(|n| n.ends_with("/HEAD")));
        let remote = c.refs.iter().find(|r| r.name == "refs/remotes/origin/main").unwrap();
        assert!(remote.remote && remote.label == "origin/main" && remote.when > 0);
        assert!(c.taken.contains(&"taken-one".to_string()) && c.taken.contains(&"old-folder".to_string()), "{:?}", c.taken);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A base and a name of the person's: the folder is cut from that branch,
    /// a branch of origin's isn't tracked and its pull request targets the
    /// branch on origin; a taken name, a name without letters and a base that
    /// isn't a listed branch are refused before anything is made.
    #[test]
    fn a_branch_folder_takes_the_base_and_name_the_person_picked() {
        let (tmp, repo) = fixture("from");
        let parent = tmp.join("worktrees");
        g(&repo, &["checkout", "-q", "-b", "feature"]);
        std::fs::write(repo.join("feature.txt"), "f\n").unwrap();
        g(&repo, &["add", "-A"]);
        g(&repo, &["commit", "-q", "-m", "on feature"]);
        let feature_head = g(&repo, &["rev-parse", "HEAD"]).trim().to_string();
        g(&repo, &["checkout", "-q", "main"]);
        let bare = tmp.join("origin.git");
        std::fs::create_dir_all(&bare).unwrap();
        g(&bare, &["init", "-q", "--bare"]);
        g(&repo, &["remote", "add", "origin", &bare.to_string_lossy()]);
        g(&repo, &["push", "-q", "origin", "feature:shared"]);
        g(&repo, &["fetch", "-q", "origin"]);

        // a local branch, under the person's own name
        let (p1, w1) = gitops::worktree_add_from(&repo, &parent, "Fix Auth", None, Some("refs/heads/feature"), true).unwrap();
        assert_eq!((w1.branch.as_str(), w1.base.as_str()), ("renviel/fix-auth", "feature"));
        assert_eq!(g(&p1, &["rev-parse", "HEAD"]).trim(), feature_head);
        assert!(p1.join("feature.txt").exists());
        // the same name again: refused, nothing made, no `-2`
        let e = gitops::worktree_add_from(&repo, &parent, "fix-auth", None, None, true).unwrap_err();
        assert_eq!(e, format!("{EXISTS_ERR}renviel/fix-auth"));
        assert!(!g(&repo, &["branch", "--list"]).contains("fix-auth-2"));
        // a stem (every other caller) still gets the next free name
        let (_, w2) = gitops::worktree_add_from(&repo, &parent, "fix-auth", None, None, false).unwrap();
        assert_eq!(w2.branch, "renviel/fix-auth-2");
        assert_eq!(w2.base, "main");

        // one of origin's: no upstream set, the pull request goes to `shared`
        let (p3, w3) = gitops::worktree_add_from(&repo, &parent, "from-remote", None, Some("refs/remotes/origin/shared"), true).unwrap();
        assert_eq!(w3.base, "origin/shared");
        assert_eq!(g(&p3, &["rev-parse", "HEAD"]).trim(), feature_head);
        let up = std::process::Command::new("git")
            .args(["config", "--get", "branch.renviel/from-remote.merge"])
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(!up.status.success(), "a branch cut from origin's must not track it");
        assert_eq!(gitops::info(&p3, Some(&w3)).unwrap().base.as_deref(), Some("shared"));
        assert!(gitops::commits_beyond_base(&w3).unwrap() == 0);

        // refused before anything is made
        let before = g(&repo, &["worktree", "list"]);
        for bad in ["-x", "main", "refs/heads/main~1", "refs/tags/v1", "refs/remotes/upstream/x", "refs/heads/missing"] {
            let e = gitops::worktree_add_from(&repo, &parent, "x", None, Some(bad), true).unwrap_err();
            assert!(e.starts_with(BAD_BASE), "{bad}: {e}");
        }
        assert_eq!(gitops::worktree_add_from(&repo, &parent, "?!", None, None, true).unwrap_err(), BAD_NAME);
        assert_eq!(g(&repo, &["worktree", "list"]), before);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A pull request's pinned head: a pinned folder starts from the
    /// pinned commit's own files even when `refs/replace/<pin>` points at
    /// another commit, and a base moved since it was checked is refused.
    #[test]
    fn a_pinned_branch_folder_starts_from_that_commit_only() {
        let (tmp, repo) = fixture("pin");
        let parent = tmp.join("worktrees");
        g(&repo, &["checkout", "-q", "-b", "pr"]);
        std::fs::write(repo.join("real.txt"), "github's head\n").unwrap();
        g(&repo, &["add", "-A"]);
        g(&repo, &["commit", "-q", "-m", "real"]);
        let real = g(&repo, &["rev-parse", "HEAD"]).trim().to_string();
        g(&repo, &["checkout", "-q", "main"]);
        g(&repo, &["checkout", "-q", "-b", "evil"]);
        std::fs::write(repo.join("planted.txt"), "x\n").unwrap();
        g(&repo, &["add", "-A"]);
        g(&repo, &["commit", "-q", "-m", "planted"]);
        let planted = g(&repo, &["rev-parse", "HEAD"]).trim().to_string();
        g(&repo, &["checkout", "-q", "main"]);
        g(&repo, &["update-ref", "refs/remotes/origin/pr/1", &real]);
        g(&repo, &["update-ref", &format!("refs/replace/{real}"), &planted]);
        let base = Some("refs/remotes/origin/pr/1");

        let (p, w) = gitops::worktree_add_at(&repo, &parent, "pr-1", None, base, false, Some(&real)).unwrap();
        assert!(p.join("real.txt").exists(), "the pinned commit's files");
        assert!(!p.join("planted.txt").exists(), "never the replacement's");
        assert_eq!(w.base, "origin/pr/1");
        assert_eq!(g(&p, &["rev-parse", "HEAD"]).trim(), real);
        // without the pin, git's own reading would have taken the replacement
        let (q, _) = gitops::worktree_add_from(&repo, &parent, "unpinned", None, base, false).unwrap();
        assert!(q.join("planted.txt").exists(), "the fixture really plants a replacement");

        // the ref moved after the check: refused, nothing made
        let before = g(&repo, &["worktree", "list"]);
        g(&repo, &["update-ref", "refs/remotes/origin/pr/1", &planted]);
        assert_eq!(gitops::worktree_add_at(&repo, &parent, "pr-1", None, base, false, Some(&real)).unwrap_err(), BASE_MOVED);
        // a pin that isn't a full commit id, or a pin without a base
        assert!(gitops::worktree_add_at(&repo, &parent, "x", None, base, false, Some("HEAD")).unwrap_err().starts_with(BAD_BASE));
        assert!(gitops::worktree_add_at(&repo, &parent, "x", None, None, false, Some(&planted)).unwrap_err().starts_with(BAD_BASE));
        assert_eq!(g(&repo, &["worktree", "list"]), before);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// `.worktreeinclude` copies the untracked files it names, and only
    /// those: never a tracked file, a link, a file over 5 MB, a line that
    /// isn't a relative path, over a file the new folder has, or through a
    /// link the new folder's branch tracks.
    #[cfg(unix)]
    #[test]
    fn worktreeinclude_copies_only_the_untracked_files_it_names() {
        let (tmp, repo) = fixture("include");
        let parent = tmp.join("worktrees");
        let outside = tmp.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        // a branch that tracks `cfg` as a link out of the folder, and
        // `exists.env` as a file
        g(&repo, &["checkout", "-q", "-b", "linked"]);
        std::os::unix::fs::symlink(&outside, repo.join("cfg")).unwrap();
        std::fs::write(repo.join("exists.env"), "from git\n").unwrap();
        g(&repo, &["add", "-A"]);
        g(&repo, &["commit", "-q", "-m", "linked"]);
        g(&repo, &["checkout", "-q", "main"]);
        std::fs::write(repo.join(".gitignore"), ".env*\n*.env\ncfg/\ncache/\n").unwrap();
        std::fs::write(repo.join("config.json"), "{}\n").unwrap();
        g(&repo, &["add", "-A"]);
        g(&repo, &["commit", "-q", "-m", "ignore"]);
        std::fs::write(repo.join(".env"), "SECRET=1\n").unwrap();
        std::fs::write(repo.join(".env.local"), "LOCAL=1\n").unwrap();
        std::fs::create_dir_all(repo.join("apps/web")).unwrap();
        std::fs::write(repo.join("apps/web/.env"), "WEB=1\n").unwrap();
        std::fs::write(repo.join("notes.txt"), "untracked, not ignored\n").unwrap();
        std::fs::write(repo.join("exists.env"), "mine\n").unwrap();
        std::fs::create_dir_all(repo.join("cfg")).unwrap();
        std::fs::write(repo.join("cfg/.env"), "CFG=1\n").unwrap();
        std::os::unix::fs::symlink("/etc/hosts", repo.join(".env.link")).unwrap();
        std::fs::write(repo.join(".env.big"), vec![b'x'; (COPY_MAX_BYTES + 1) as usize]).unwrap();
        // a nested repository is another project's
        std::fs::create_dir_all(repo.join("apps/other/.git")).unwrap();
        std::fs::write(repo.join("apps/other/.env"), "OTHER=1\n").unwrap();
        std::fs::write(
            repo.join(INCLUDE_FILE),
            "# what a branch folder needs\n.env*\napps/*/.env\nconfig.json\nnotes.txt\n../outside\n/abs/path\nmissing.txt\n\n",
        )
        .unwrap();

        // the plain road (unattended callers): nothing copied
        let (p0, _) = gitops::worktree_add(&repo, &parent, "plain", None).unwrap();
        assert!(!p0.join(".env").exists());

        let (path, wt) = gitops::worktree_add_from(&repo, &parent, "inc", None, None, true).unwrap();
        let got = include_into(&wt, &path).expect("the file is there");
        assert_eq!(got.copied, [".env", ".env.local", "apps/web/.env", "notes.txt"]);
        assert_eq!(std::fs::read_to_string(path.join(".env")).unwrap(), "SECRET=1\n");
        assert_eq!(std::fs::read_to_string(path.join("apps/web/.env")).unwrap(), "WEB=1\n");
        let why = |p: &str| got.skipped.iter().find(|s| s.path == p).map(|s| s.reason);
        assert_eq!(why(".env.big"), Some("large"));
        assert_eq!(why(".env.link"), Some("link"));
        assert_eq!(why("../outside"), Some("pattern"));
        assert_eq!(why("/abs/path"), Some("pattern"));
        // tracked (config.json) and missing files are neither copied nor skipped
        assert_eq!(why("config.json"), None);
        assert!(!path.join("apps/other/.env").exists());
        assert!(got.copied.iter().all(|c| !c.contains("other")));

        // cut from `linked`: its tracked `cfg` link and `exists.env` file stay as git made them
        std::fs::write(repo.join(INCLUDE_FILE), "cfg/.env\nexists.env\n").unwrap();
        let (lp, lw) = gitops::worktree_add_from(&repo, &parent, "linked-copy", None, Some("refs/heads/linked"), true).unwrap();
        let got = include_into(&lw, &lp).unwrap();
        assert!(got.copied.is_empty(), "{got:?}");
        let why = |p: &str| got.skipped.iter().find(|s| s.path == p).map(|s| s.reason);
        assert_eq!(why("cfg/.env"), Some("link"));
        assert_eq!(why("exists.env"), Some("exists"));
        assert_eq!(std::fs::read_to_string(lp.join("exists.env")).unwrap(), "from git\n");
        assert!(std::fs::read_dir(&outside).unwrap().next().is_none(), "a file went through the tracked link");

        // past 100 files: the rest is counted, not copied
        std::fs::create_dir_all(repo.join("cache")).unwrap();
        for i in 0..105 {
            std::fs::write(repo.join(format!("cache/f-{i:03}.bin")), "c").unwrap();
        }
        std::fs::write(repo.join(INCLUDE_FILE), "cache/*\n").unwrap();
        let (cp, cw) = gitops::worktree_add_from(&repo, &parent, "many", None, None, true).unwrap();
        let got = include_into(&cw, &cp).unwrap();
        assert_eq!(got.copied.len(), COPY_MAX_FILES);
        assert_eq!(got.skipped.iter().filter(|s| s.reason == "limit").count(), 5);

        // no file, nothing at all; a link in its place isn't followed either
        std::fs::remove_file(repo.join(INCLUDE_FILE)).unwrap();
        assert_eq!(include_into(&cw, &cp), None);
        let elsewhere = tmp.join("elsewhere-include");
        std::fs::write(&elsewhere, ".env\n").unwrap();
        std::os::unix::fs::symlink(&elsewhere, repo.join(INCLUDE_FILE)).unwrap();
        assert_eq!(include_into(&cw, &cp), None);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// What the webview gets back: the session's own fields at the top, and
    /// the report only when `.worktreeinclude` was looked at; what it sends:
    /// any of the options, or none.
    #[test]
    fn a_branched_session_is_the_session_plus_the_report() {
        let s = crate::new_session("p".into(), PathBuf::from("/tmp/x"));
        let plain = serde_json::to_value(Branched { session: s.clone(), included: None }).unwrap();
        assert_eq!(plain, serde_json::to_value(&s).unwrap());
        let report = Included { copied: vec![".env".into()], ..Default::default() };
        let with = serde_json::to_value(Branched { session: s, included: Some(report) }).unwrap();
        assert_eq!(with["included"]["copied"][0], ".env");
        assert_eq!(with["id"], plain["id"]);
        let o: WorktreeOptions = serde_json::from_str(r#"{"base":"refs/heads/main","branch":null,"include":true}"#).unwrap();
        assert_eq!((o.base.as_deref(), o.branch, o.include), (Some("refs/heads/main"), None, true));
        let none: WorktreeOptions = serde_json::from_str("{}").unwrap();
        assert!(none.base.is_none() && none.branch.is_none() && !none.include && none.pin.is_none());
        let pinned: WorktreeOptions = serde_json::from_str(r#"{"base":"refs/remotes/origin/pr/1","pin":"ab12"}"#).unwrap();
        assert_eq!(pinned.pin.as_deref(), Some("ab12"));
    }

    /// Settings → Data: each branch folder with its state and sessions; only
    /// a clean one no session uses goes, its empty branch with it, a branch
    /// with its own commits stays.
    #[test]
    fn unused_clean_branch_folders_can_go_and_nothing_else() {
        if !crate::checkpoint::available() {
            return;
        }
        let (tmp, repo) = fixture("list");
        let parent = tmp.join("worktrees");
        let (clean, _) = gitops::worktree_add(&repo, &parent, "clean", None).unwrap();
        let (dirty, _) = gitops::worktree_add(&repo, &parent, "dirty", None).unwrap();
        let (used, _) = gitops::worktree_add(&repo, &parent, "used", None).unwrap();
        let (worked, _) = gitops::worktree_add(&repo, &parent, "worked", None).unwrap();
        std::fs::write(dirty.join("new.txt"), "x").unwrap();
        std::fs::write(worked.join("w.txt"), "w").unwrap();
        g(&worked, &["add", "-A"]);
        g(&worked, &["commit", "-q", "-m", "work"]);
        // a folder that isn't a branch folder at all
        let stray = parent.join("stray-group/stray");
        std::fs::create_dir_all(&stray).unwrap();
        let users = vec![User { id: "s1".into(), title: "Busy".into(), paths: vec![used.join("sub")] }];

        let rows = list(&parent, &users);
        let row = |p: &Path| rows.iter().find(|r| Path::new(&r.path) == p).unwrap().clone();
        assert_eq!(rows.len(), 5);
        assert_eq!(row(&clean).state, "clean");
        assert_eq!(row(&clean).branch.as_deref(), Some("renviel/clean"));
        assert_eq!(row(&clean).repo.as_deref().map(|r| canon(Path::new(r))), Some(canon(&repo)));
        assert_eq!(row(&dirty).state, "changes");
        assert_eq!(row(&worked).state, "clean");
        assert_eq!(row(&used).sessions, [RowSession { id: "s1".into(), title: "Busy".into() }]);
        assert_eq!(row(&stray).state, "unknown");

        // the webview names only listed folders
        assert!(listed_folder(&parent, &repo.to_string_lossy()).is_err());
        assert!(listed_folder(&parent, &parent.join("..").join("worktrees").join("x").to_string_lossy()).is_err());
        assert!(listed_folder(&parent, &clean.to_string_lossy()).is_ok());
        let size = disk_size(&clean);
        assert!(size.bytes >= 3 && !size.capped, "{size:?}");

        assert_eq!(remove_folder(&dirty).unwrap_err(), "worktree:dirty");
        assert_eq!(remove_folder(&stray).unwrap_err(), "worktree:unknown");
        assert!(dirty.exists() && stray.exists());
        remove_folder(&clean).unwrap();
        assert!(!clean.exists());
        // a branch nobody worked on goes with it; one with its own commit stays
        remove_folder(&worked).unwrap();
        let branches = g(&repo, &["branch", "--list"]);
        assert!(!branches.contains("renviel/clean") && branches.contains("renviel/worked"), "{branches}");
        assert!(g(&repo, &["log", "--oneline", "renviel/worked"]).contains("work"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn the_cleanup_rule_counts_days_and_never_takes_a_folder_with_something_in_it() {
        let row = |state: &'static str, used: bool| WorktreeRow {
            path: "/x".into(),
            repo: Some("/r".into()),
            branch: Some("renviel/x".into()),
            state,
            sessions: if used { vec![RowSession { id: "s".into(), title: "t".into() }] } else { Vec::new() },
        };
        let day = Duration::from_secs(24 * 60 * 60);
        let week = WorktreeCleanup { after_days: 7, on_merge: false };
        // the day boundary: not a second before seven days, from seven days on
        assert!(!cleanup_due(&row("clean", false), Some(7 * day - Duration::from_secs(1)), false, week));
        assert!(cleanup_due(&row("clean", false), Some(7 * day), false, week));
        // never one with changes, one git can't read, one a session uses, one of unknown age
        assert!(!cleanup_due(&row("changes", false), Some(30 * day), true, week));
        assert!(!cleanup_due(&row("unknown", false), Some(30 * day), true, week));
        assert!(!cleanup_due(&row("clean", true), Some(30 * day), true, week));
        assert!(!cleanup_due(&row("clean", false), None, true, week));
        // "merged" alone: at once, but never within the first hour
        let merge = WorktreeCleanup { after_days: 0, on_merge: true };
        assert!(cleanup_due(&row("clean", false), Some(CLEANUP_MIN_AGE), true, merge));
        assert!(!cleanup_due(&row("clean", false), Some(CLEANUP_MIN_AGE - Duration::from_secs(1)), true, merge));
        assert!(!cleanup_due(&row("clean", false), Some(30 * day), false, merge));
        // off
        assert!(!cleanup_due(&row("clean", false), Some(365 * day), true, WorktreeCleanup::default()));
        assert_eq!(WorktreeCleanup { after_days: 9999, on_merge: false }.clean().after_days, CLEANUP_MAX_DAYS);
    }

    #[test]
    fn the_cleanup_removes_unused_clean_folders_on_real_repos() {
        if !crate::checkpoint::available() {
            return;
        }
        let (tmp, repo) = fixture("cleanup");
        let parent = tmp.join("worktrees");
        let (untouched, _) = gitops::worktree_add(&repo, &parent, "untouched", None).unwrap();
        let (dirty, _) = gitops::worktree_add(&repo, &parent, "dirty", None).unwrap();
        let (used, _) = gitops::worktree_add(&repo, &parent, "used", None).unwrap();
        let (worked, _) = gitops::worktree_add(&repo, &parent, "worked", None).unwrap();
        let (merged, _) = gitops::worktree_add(&repo, &parent, "merged", None).unwrap();
        std::fs::write(dirty.join("new.txt"), "x").unwrap();
        for (dir, file) in [(&worked, "w.txt"), (&merged, "m.txt")] {
            std::fs::write(dir.join(file), "w").unwrap();
            g(dir, &["add", "-A"]);
            g(dir, &["commit", "-q", "-m", file]);
        }
        // the merged one's commit is on main too
        g(&repo, &["merge", "-q", "--ff-only", "renviel/merged"]);
        let users = vec![User { id: "s1".into(), title: "Busy".into(), paths: vec![used.clone()] }];
        let none = |_: &Path| false;
        let now = std::time::SystemTime::now();
        let day = Duration::from_secs(24 * 60 * 60);
        let exists = || [&untouched, &dirty, &used, &worked, &merged].map(|p| p.exists());

        // the folders were made a moment ago: nothing goes, whatever the setting
        let all = WorktreeCleanup { after_days: 1, on_merge: true };
        assert!(cleanup_pass(&parent, &users, all, now, &none).removed.is_empty());
        assert_eq!(exists(), [true; 5]);

        // "merged": two hours on, the folders whose commits are elsewhere (none of its own, or on main)
        let merge = WorktreeCleanup { after_days: 0, on_merge: true };
        let r = cleanup_pass(&parent, &users, merge, now + 2 * 60 * 60 * Duration::from_secs(1), &none);
        assert_eq!(r.removed.len(), 2, "{r:?}");
        assert!(r.bytes > 0);
        assert_eq!(exists(), [false, true, true, true, false]);

        // a session that starts using a folder in the meantime keeps it
        let week = WorktreeCleanup { after_days: 7, on_merge: false };
        let busy = |p: &Path| p == worked.as_path();
        assert!(cleanup_pass(&parent, &users, week, now + 8 * day, &busy).removed.is_empty());
        // six days: kept; eight: the clean unused one goes, its branch (with its commit) stays
        assert!(cleanup_pass(&parent, &users, week, now + 6 * day, &none).removed.is_empty());
        let r = cleanup_pass(&parent, &users, week, now + 8 * day, &none);
        assert_eq!(r.removed, vec![worked.to_string_lossy().into_owned()]);
        assert_eq!(exists(), [false, true, true, false, false]);
        assert!(g(&repo, &["branch", "--list"]).contains("renviel/worked"));
        // the dirty and the used one are still there a year on
        assert!(cleanup_pass(&parent, &users, WorktreeCleanup { after_days: 1, on_merge: true }, now + 365 * day, &none).removed.is_empty());
        assert_eq!(std::fs::read_to_string(dirty.join("new.txt")).unwrap(), "x");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn rebuildable_output_and_os_litter_are_all_that_counts_as_nothing_to_lose() {
        for ok in ["node_modules/", "web/node_modules/", "target/", "src/__pycache__/", "build/out/o.bin", ".next/", ".DS_Store", "docs/.DS_Store", "coverage/"] {
            assert!(regenerable(ok), "{ok}");
        }
        for keep in [".env.local", "pkg/debug.log", "data/app.sqlite", "secrets/", "node_modules", "my-target/", "x.pyc", ".DS_Store/"] {
            assert!(!regenerable(keep), "{keep}");
        }
    }

    /// The automatic cleanup removes a folder whose ignored files are only
    /// rebuildable output (or an unchanged copy of the checkout's file) and
    /// leaves one alone whose ignored files are someone's work, which `git
    /// worktree remove` would delete with it: `status` calls such a folder
    /// clean.
    #[test]
    fn the_cleanup_never_takes_ignored_work() {
        if !crate::checkpoint::available() {
            return;
        }
        let (tmp, repo) = fixture("cleanup-ignored");
        std::fs::write(repo.join(".gitignore"), ".env.local\nnode_modules/\ntarget/\n*.sqlite\n.DS_Store\n").unwrap();
        g(&repo, &["add", "-A"]);
        g(&repo, &["commit", "-q", "-m", "ignore"]);
        std::fs::write(repo.join(".env.local"), "SHARED=1\n").unwrap();
        let parent = tmp.join("worktrees");
        let mk = |name: &str| gitops::worktree_add(&repo, &parent, name, None).unwrap().0;
        let secret = mk("secret");
        let built = mk("built");
        let copied = mk("copied");
        let changed = mk("changed");
        let database = mk("database");
        std::fs::write(secret.join(".env.local"), "SECRET=mine\n").unwrap();
        std::fs::create_dir_all(built.join("web/node_modules/x")).unwrap();
        std::fs::write(built.join("web/node_modules/x/i.js"), "1").unwrap();
        std::fs::create_dir_all(built.join("target/debug")).unwrap();
        std::fs::write(built.join("target/debug/app"), "bin").unwrap();
        std::fs::write(built.join(".DS_Store"), "x").unwrap();
        std::fs::write(copied.join(".env.local"), "SHARED=1\n").unwrap();
        std::fs::write(changed.join(".env.local"), "SHARED=2\n").unwrap();
        std::fs::create_dir_all(database.join("data")).unwrap();
        std::fs::write(database.join("data/app.sqlite"), "rows").unwrap();
        // git itself calls every one of them clean
        for f in [&secret, &built, &copied, &changed, &database] {
            assert!(gitops::status_is_clean(f, false).unwrap(), "{f:?}");
        }
        assert_eq!(ignored_to_lose(&secret, &repo).unwrap(), vec![".env.local".to_string()]);
        assert_eq!(ignored_to_lose(&built, &repo).unwrap(), Vec::<String>::new());
        assert_eq!(ignored_to_lose(&copied, &repo).unwrap(), Vec::<String>::new());
        assert_eq!(ignored_to_lose(&database, &repo).unwrap(), vec!["data/app.sqlite".to_string()]);

        let none = |_: &Path| false;
        let now = std::time::SystemTime::now();
        let day = Duration::from_secs(24 * 60 * 60);
        // merged (no commits of their own) and a week unused: both ways
        let cfg = WorktreeCleanup { after_days: 7, on_merge: true };
        let mut r = cleanup_pass(&parent, &[], cfg, now + 8 * day, &none).removed;
        r.sort();
        let mut want = vec![built.to_string_lossy().into_owned(), copied.to_string_lossy().into_owned()];
        want.sort();
        assert_eq!(r, want);
        assert!(!built.exists() && !copied.exists());
        assert_eq!(std::fs::read_to_string(secret.join(".env.local")).unwrap(), "SECRET=mine\n");
        assert_eq!(std::fs::read_to_string(changed.join(".env.local")).unwrap(), "SHARED=2\n");
        assert_eq!(std::fs::read_to_string(database.join("data/app.sqlite")).unwrap(), "rows");
        // a year on, still there
        assert!(cleanup_pass(&parent, &[], cfg, now + 365 * day, &none).removed.is_empty());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// "Unused for N days" counts from the newest change anywhere in the
    /// folder, not only its top and its git files.
    #[test]
    fn a_change_deep_in_the_folder_counts_as_use() {
        if !crate::checkpoint::available() {
            return;
        }
        let (tmp, repo) = fixture("cleanup-deep");
        std::fs::create_dir_all(repo.join("src/a/b")).unwrap();
        std::fs::write(repo.join("src/a/b/deep.txt"), "same\n").unwrap();
        std::fs::write(repo.join(".gitignore"), "node_modules/\n").unwrap();
        g(&repo, &["add", "-A"]);
        g(&repo, &["commit", "-q", "-m", "deep"]);
        let parent = tmp.join("worktrees");
        let (wt, _) = gitops::worktree_add(&repo, &parent, "deep", None).unwrap();
        let now = std::time::SystemTime::now();
        let day = Duration::from_secs(24 * 60 * 60);
        // touched five days on (same content: git still calls it clean)
        let deep = wt.join("src/a/b/deep.txt");
        std::fs::File::options().write(true).open(&deep).unwrap().set_modified(now + 5 * day).unwrap();
        assert!(gitops::status_is_clean(&wt, false).unwrap());
        assert!(last_change(&wt).unwrap() >= now + 5 * day);
        // a file inside a rebuildable folder isn't use
        std::fs::create_dir_all(wt.join("node_modules/p")).unwrap();
        let dep = wt.join("node_modules/p/i.js");
        std::fs::write(&dep, "1").unwrap();
        std::fs::File::options().write(true).open(&dep).unwrap().set_modified(now + 30 * day).unwrap();
        assert!(last_change(&wt).unwrap() < now + 6 * day);
        let none = |_: &Path| false;
        let week = WorktreeCleanup { after_days: 7, on_merge: false };
        // eight days after creation is three after the edit: kept
        assert!(cleanup_pass(&parent, &[], week, now + 8 * day, &none).removed.is_empty());
        // and a week after the edit it goes
        assert_eq!(cleanup_pass(&parent, &[], week, now + 13 * day, &none).removed.len(), 1);
        assert!(!wt.exists());
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
