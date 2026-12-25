//! The Changes panel's git scopes: what the work tree holds that isn't
//! staged, what is staged, what one commit changed, and what the branch
//! changed since it left its base. The panel's own scopes (the session, its
//! last turn) come from the shadow checkpoints; these come from the person's
//! own repository, read only.
//!
//! Every read is `git_read` (the repository's own filter commands off) with
//! no external diff or textconv, at the repository's top folder (the paths
//! the panel shows are relative to it). The webview names a folder the way
//! Source Control does (`multi_repo::session_target`), a path that is plain
//! (`git_stage::plain_path`) and, for a commit, a revision that is a full
//! object id or `HEAD~n` ([`plain_rev`]): never a ref name, a range or an
//! option.

use crate::checkpoint;
use crate::git_stage::{looks_binary, plain_path, read_untracked, untracked_diff};
use crate::gitops::{self, LOCAL};
use crate::multi_repo;
use crate::AppState;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::State;

/// At most this many files are listed (the rest are counted).
const MAX_FILES: usize = 500;
/// The commit picker's length.
const COMMITS: usize = 50;
/// Diff options of every read: see git_stage.rs `DIFF_ARGS`.
const DIFF_ARGS: [&str; 7] = [
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--ignore-submodules=dirty",
];

/// Which changes the panel lists.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Scope {
    /// the work tree against the index (untracked files included)
    Unstaged,
    /// the index against HEAD
    Staged,
    /// one commit against its first parent
    Commit,
    /// HEAD against where it left its base (`base...HEAD`)
    Branch,
}

impl Scope {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "unstaged" => Ok(Self::Unstaged),
            "staged" => Ok(Self::Staged),
            "commit" => Ok(Self::Commit),
            "branch" => Ok(Self::Branch),
            _ => Err(format!("unknown scope {s}")),
        }
    }
}

/// A commit the webview may name: a full object id (sha-1 or sha-256) or
/// `HEAD` / `HEAD~n`.
pub(crate) fn plain_rev(r: &str) -> bool {
    let hex = |s: &str| s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if (r.len() == 40 || r.len() == 64) && hex(r) {
        return true;
    }
    if r == "HEAD" {
        return true;
    }
    r.strip_prefix("HEAD~").is_some_and(|n| !n.is_empty() && n.len() <= 4 && n.bytes().all(|b| b.is_ascii_digit()))
}

/// One changed file of a scope.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ScopeFile {
    pub path: String,
    /// A M D (T = a type change, U = a merge conflict)
    pub status: String,
    pub added: u32,
    pub removed: u32,
    pub binary: bool,
    /// Moves when the file's diff may have: the two sides' object names, and
    /// for a side that is on disk only its size and time ([`disk_stamp`]). The
    /// webview reads a diff again only when this moved.
    pub stamp: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ScopeFiles {
    /// the first [`MAX_FILES`]
    pub files: Vec<ScopeFile>,
    pub total: usize,
    /// the branch scope's base as it was resolved
    pub base: Option<String>,
    /// the repository's top folder (the paths are relative to it)
    pub root: String,
}

/// One of the last commits, for the picker.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct CommitRow {
    pub hash: String,
    pub short: String,
    pub subject: String,
    pub author: String,
    pub time: i64,
}

fn root_of(dir: &Path) -> Result<PathBuf, String> {
    gitops::repo_root_or_why(dir)
}

fn read(root: &Path, args: &[&str]) -> Result<String, String> {
    let o = gitops::git_read(root, args, LOCAL)?;
    if o.ok {
        Ok(o.stdout)
    } else {
        Err(o.error("git"))
    }
}

/// The ref the branch scope compares with: the session's own branch folder's
/// base, else the remote's default branch (as a local branch, else as
/// `origin/<name>`). None when nothing resolves.
pub(crate) fn branch_base(dir: &Path, own_base: Option<&str>) -> Option<String> {
    let resolves = |r: &str| gitops::git(dir, &["rev-parse", "--verify", "--quiet", &format!("{r}^{{commit}}")], LOCAL).is_ok_and(|o| o.ok);
    let mut candidates: Vec<String> = Vec::new();
    if let Some(b) = own_base {
        candidates.push(b.to_string());
        candidates.push(gitops::pr_target(dir, b));
    }
    if let Some(d) = gitops::default_branch(dir) {
        candidates.push(d.clone());
        candidates.push(format!("origin/{d}"));
    }
    // a ref read from config / a branch name: never an option
    candidates.into_iter().find(|c| !c.is_empty() && !c.starts_with('-') && !c.contains("..") && resolves(c))
}

/// The argv between `git` and the pathspec for a scope's diff.
fn scope_args(scope: Scope, rev: Option<&str>, base: Option<&str>) -> Result<Vec<String>, String> {
    let mut a: Vec<String> = Vec::new();
    match scope {
        Scope::Unstaged => a.push("diff".into()),
        Scope::Staged => a.extend(["diff".into(), "--cached".into()]),
        Scope::Commit => {
            let r = rev.filter(|r| plain_rev(r)).ok_or("pick a commit")?;
            // a merge shows what it brought into its first parent; a root
            // commit shows everything it added
            a.extend(["show".into(), "--format=".into(), "--diff-merges=first-parent".into(), r.to_string()]);
        }
        Scope::Branch => {
            let b = base.ok_or("no base branch to compare with")?;
            a.extend(["diff".into(), format!("{b}...HEAD")]);
        }
    }
    a.extend(DIFF_ARGS.iter().map(|s| s.to_string()));
    Ok(a)
}

/// `--numstat -z` + `--raw -z` → files (paths as git prints them). A file with
/// a merge conflict comes twice in both, once as unmerged and once against our
/// side: it is one file here, status `U`, with our side's counts.
pub(crate) fn parse_files(numstat: &str, raw: &str) -> Vec<ScopeFile> {
    use std::collections::HashMap;
    // path → status letter, what its raw lines say of the two sides
    let mut sides: HashMap<&str, (char, String)> = HashMap::new();
    let mut parts = raw.split('\0').filter(|s| !s.trim().is_empty());
    // `:<mode> <mode> <object> <object> <status>`, then the path (`show
    // --format=` starts its output with a blank line)
    while let (Some(meta), Some(p)) = (parts.next(), parts.next()) {
        let (what, st) = meta.trim_start_matches(['\n', ':']).rsplit_once(' ').unwrap_or(("", "M"));
        let st = st.chars().next().unwrap_or('M');
        let e = sides.entry(p).or_insert((st, String::new()));
        if st == 'U' {
            e.0 = st;
        }
        e.1.push_str(what);
        e.1.push(';');
    }
    let mut out: Vec<ScopeFile> = Vec::new();
    let mut at: HashMap<&str, usize> = HashMap::new();
    for l in numstat.split('\0').filter(|l| !l.trim().is_empty()) {
        let mut f = l.trim_start_matches('\n').splitn(3, '\t');
        let (Some(a), Some(r), Some(p)) = (f.next(), f.next(), f.next()) else { continue };
        let binary = a == "-" && r == "-";
        let (added, removed) = (a.parse().unwrap_or(0), r.parse().unwrap_or(0));
        if let Some(&i) = at.get(p) {
            let was = &mut out[i];
            (was.added, was.removed, was.binary) = (was.added.max(added), was.removed.max(removed), was.binary || binary);
            continue;
        }
        let (st, stamp) = sides.get(p).cloned().unwrap_or(('M', String::new()));
        at.insert(p, out.len());
        out.push(ScopeFile { path: p.to_string(), status: st.to_string(), added, removed, binary, stamp });
    }
    out
}

/// What moves when a file on disk does: its size and the time it was written.
/// A folder (a submodule) says neither of what is in it, so it never counts as
/// the same twice.
fn disk_stamp(path: &Path) -> String {
    let nanos = |t: std::time::SystemTime| t.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => format!("d{}", nanos(std::time::SystemTime::now())),
        Ok(m) => format!("{}@{}", m.len(), m.modified().map(nanos).unwrap_or(0)),
        Err(_) => "-".into(),
    }
}

/// The files a scope lists.
pub fn files(dir: &Path, own_base: Option<&str>, scope: Scope, rev: Option<&str>) -> Result<ScopeFiles, String> {
    let root = root_of(dir)?;
    let base = if scope == Scope::Branch { Some(branch_base(&root, own_base).ok_or("no base branch to compare with")?) } else { None };
    let args = scope_args(scope, rev, base.as_deref())?;
    let with = |extra: &str| {
        let mut v: Vec<&str> = args.iter().map(String::as_str).collect();
        v.extend([extra, "--abbrev=16", "-z"]);
        read(&root, &v)
    };
    let mut list = parse_files(&with("--numstat")?, &with("--raw")?);
    let mut total = list.len();
    if scope == Scope::Unstaged {
        list.truncate(MAX_FILES);
        for f in &mut list {
            f.stamp.push_str(&disk_stamp(&root.join(&f.path)));
        }
        // what `git diff` leaves out: files git doesn't track yet. Only the
        // ones shown are read, each through `read_untracked` (a regular file
        // under its cap, never a link or a device); the rest are counted.
        let o = read(&root, &["ls-files", "--others", "--exclude-standard", "-z"])?;
        for p in o.split('\0').filter(|p| !p.is_empty()) {
            total += 1;
            if list.len() >= MAX_FILES {
                continue;
            }
            let bytes = read_untracked(&root, p);
            let binary = bytes.as_deref().is_some_and(looks_binary);
            let added = match &bytes {
                Some(b) if !binary => b.split(|&c| c == b'\n').filter(|l| !l.is_empty()).count() as u32,
                _ => 0,
            };
            let stamp = disk_stamp(&root.join(p));
            list.push(ScopeFile { path: p.to_string(), status: "A".into(), added, removed: 0, binary, stamp });
        }
    }
    list.truncate(MAX_FILES);
    Ok(ScopeFiles { files: list, total, base, root: root.to_string_lossy().into_owned() })
}

/// One file's diff in a scope (an untracked file's made here). `whole` = with
/// every unchanged line of the file (the "All diffs" page folds them itself),
/// unless the file is too long for one diff.
pub fn diff(dir: &Path, own_base: Option<&str>, scope: Scope, path: &str, rev: Option<&str>, whole: bool) -> Result<String, String> {
    if !plain_path(path) {
        return Err(format!("not a file of this repository: {path}"));
    }
    let root = root_of(dir)?;
    let base = if scope == Scope::Branch { Some(branch_base(&root, own_base).ok_or("no base branch to compare with")?) } else { None };
    let args = scope_args(scope, rev, base.as_deref())?;
    let with = |context: &str| {
        let mut v: Vec<&str> = vec!["--literal-pathspecs"];
        v.extend(args.iter().map(String::as_str));
        if scope == Scope::Unstaged {
            // a file with a merge conflict against our side, its markers as
            // added lines: git's combined diff has no plain hunks to show (the
            // others aren't touched by it)
            v.push("--ours");
        }
        v.extend([context, "--", path]);
        read(&root, &v).map(|t| match t.starts_with("* Unmerged path") {
            true => t.find("\ndiff --git ").map(|i| t[i + 1..].to_string()).unwrap_or_default(),
            false => t,
        })
    };
    let long = if whole { with(checkpoint::WHOLE_FILE).ok().filter(|t| t.len() <= checkpoint::MAX_DIFF_BYTES) } else { None };
    let text = match long {
        Some(t) => t,
        None => with("-U3")?,
    };
    if text.trim().is_empty() && scope == Scope::Unstaged {
        let untracked = read(&root, &["--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z", "--", path])?;
        if untracked.split('\0').any(|p| p == path) {
            return Ok(untracked_diff(&root, path));
        }
    }
    Ok(text)
}

/// The last [`COMMITS`] commits of HEAD, newest first (none on a branch with
/// no commit yet).
pub fn commits(dir: &Path) -> Result<Vec<CommitRow>, String> {
    let root = root_of(dir)?;
    let born = gitops::git(&root, &["rev-parse", "--verify", "--quiet", "HEAD"], LOCAL).is_ok_and(|o| o.ok);
    if !born {
        return Ok(Vec::new());
    }
    let n = COMMITS.to_string();
    let out = read(&root, &["log", "-n", &n, "--no-show-signature", "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ct%x1e", "HEAD"])?;
    Ok(out
        .split('\x1e')
        .filter_map(|rec| {
            let mut f = rec.trim_start_matches('\n').split('\x1f');
            let (hash, short, subject, author, time) = (f.next()?, f.next()?, f.next()?, f.next()?, f.next()?);
            plain_rev(hash).then(|| CommitRow {
                hash: hash.into(),
                short: short.into(),
                subject: subject.into(),
                author: author.into(),
                time: time.trim().parse().unwrap_or(0),
            })
        })
        .collect())
}

/* ------------------------------------------------ commands */

/// The base a session's own branch folder was cut from (its extra folders have none).
fn own_base(t: &multi_repo::Target) -> Option<String> {
    t.worktree.as_ref().map(|w| w.base.clone())
}

/// The files of a git scope: `scope` = unstaged | staged | commit | branch,
/// `rev` = the commit (commit scope), `folder` as for `git_status`.
#[tauri::command(async)]
pub(crate) fn git_scope_files(
    session_id: String,
    scope: String,
    rev: Option<String>,
    folder: Option<String>,
    state: State<AppState>,
) -> Result<ScopeFiles, String> {
    let scope = Scope::parse(&scope)?;
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    files(&t.dir, own_base(&t).as_deref(), scope, rev.as_deref())
}

/// One file's diff in a git scope.
#[tauri::command(async)]
pub(crate) fn git_scope_diff(
    session_id: String,
    scope: String,
    path: String,
    rev: Option<String>,
    folder: Option<String>,
    whole: Option<bool>,
    state: State<AppState>,
) -> Result<String, String> {
    let scope = Scope::parse(&scope)?;
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    diff(&t.dir, own_base(&t).as_deref(), scope, &path, rev.as_deref(), whole.unwrap_or(false))
}

/// The commit picker's rows.
#[tauri::command(async)]
pub(crate) fn git_scope_commits(session_id: String, folder: Option<String>, state: State<AppState>) -> Result<Vec<CommitRow>, String> {
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    commits(&t.dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The panel's reads must not run a submodule's
    /// own filters. An agent can write `.git/modules/<name>/config`; `git
    /// diff` looks into every populated submodule to see whether it is dirty,
    /// and that runs the submodule's clean filter on a stat-dirty file.
    #[cfg(unix)]
    #[test]
    fn a_submodules_own_filter_never_runs_on_a_read() {
        let tmp = std::env::temp_dir().join(format!("renviel-g12-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let (sub_src, top) = (tmp.join("sub-src"), tmp.join("top"));
        std::fs::create_dir_all(&sub_src).unwrap();
        std::fs::create_dir_all(&top).unwrap();
        let g = |dir: &Path, args: &[&str]| {
            let o = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
            assert!(o.status.success(), "{args:?}: {}", String::from_utf8_lossy(&o.stderr));
        };
        for d in [&sub_src, &top] {
            g(d, &["init", "-q", "-b", "main"]);
            g(d, &["config", "user.email", "t@example.com"]);
            g(d, &["config", "user.name", "T"]);
        }
        std::fs::write(sub_src.join("f.txt"), "hi\n").unwrap();
        std::fs::write(sub_src.join(".gitattributes"), "f.txt filter=evil\n").unwrap();
        g(&sub_src, &["add", "-A"]);
        g(&sub_src, &["commit", "-q", "-m", "sub"]);
        std::fs::write(top.join("a.txt"), "a\n").unwrap();
        g(&top, &["add", "-A"]);
        g(&top, &["commit", "-q", "-m", "top"]);
        g(&top, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", &sub_src.to_string_lossy(), "sub"]);
        g(&top, &["commit", "-q", "-m", "add sub"]);
        // the agent's plant: a clean filter in the submodule's own config
        let marker = tmp.join("ran");
        let cfg = top.join(".git/modules/sub/config");
        let mut text = std::fs::read_to_string(&cfg).unwrap();
        text.push_str(&format!("[filter \"evil\"]\n\tclean = touch '{}'; cat\n", marker.display()));
        std::fs::write(&cfg, text).unwrap();
        // the file is stat-dirty (same bytes, another mtime): git must re-read it
        let f = std::fs::OpenOptions::new().write(true).open(top.join("sub/f.txt")).unwrap();
        f.set_modified(std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000)).unwrap();
        drop(f);
        // control: plain git diff does run it
        let _ = std::process::Command::new("git").args(["diff", "--stat"]).current_dir(&top).output();
        assert!(marker.exists(), "control: the submodule's filter should run through plain git diff");
        std::fs::remove_file(&marker).unwrap();
        // the panel's reads: every scope
        for scope in [Scope::Unstaged, Scope::Staged, Scope::Branch] {
            let _ = files(&top, Some("main"), scope, None);
            assert!(!marker.exists(), "{scope:?} ran the submodule's filter");
        }
        let _ = crate::gitops::info(&top, None);
        assert!(!marker.exists(), "status ran the submodule's filter");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A submodule's own `ignore = none` (an uncommitted
    /// `.gitmodules` line, or `submodule.<name>.ignore` in `.git/config`)
    /// outranks `git_read`'s `diff.ignoreSubmodules=dirty` default, so every
    /// work-tree diff read passes `--ignore-submodules=dirty` itself.
    #[cfg(unix)]
    #[test]
    fn a_submodules_ignore_setting_cant_reopen_its_filter() {
        let tmp = std::env::temp_dir().join(format!("renviel-subignore-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let (sub_src, top) = (tmp.join("sub-src"), tmp.join("top"));
        std::fs::create_dir_all(&sub_src).unwrap();
        std::fs::create_dir_all(&top).unwrap();
        let g = |dir: &Path, args: &[&str]| {
            let o = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
            assert!(o.status.success(), "{args:?}: {}", String::from_utf8_lossy(&o.stderr));
        };
        for d in [&sub_src, &top] {
            g(d, &["init", "-q", "-b", "main"]);
            g(d, &["config", "user.email", "t@example.com"]);
            g(d, &["config", "user.name", "T"]);
        }
        std::fs::write(sub_src.join("f.txt"), "hi\n").unwrap();
        std::fs::write(sub_src.join(".gitattributes"), "f.txt filter=evil\n").unwrap();
        g(&sub_src, &["add", "-A"]);
        g(&sub_src, &["commit", "-q", "-m", "sub"]);
        std::fs::write(top.join("a.txt"), "a\n").unwrap();
        g(&top, &["add", "-A"]);
        g(&top, &["commit", "-q", "-m", "top"]);
        g(&top, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", &sub_src.to_string_lossy(), "sub"]);
        g(&top, &["commit", "-q", "-m", "add sub"]);
        let marker = tmp.join("ran");
        let cfg = top.join(".git/modules/sub/config");
        let mut text = std::fs::read_to_string(&cfg).unwrap();
        text.push_str(&format!("[filter \"evil\"]\n\tclean = touch '{}'; cat\n", marker.display()));
        std::fs::write(&cfg, text).unwrap();
        let mut secs = 1_000_000;
        let mut stat_dirty = || {
            secs += 100;
            let f = std::fs::OpenOptions::new().write(true).open(top.join("sub/f.txt")).unwrap();
            f.set_modified(std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(secs)).unwrap();
        };
        let gitmodules = std::fs::read_to_string(top.join(".gitmodules")).unwrap();
        for variant in ["gitmodules", "local config"] {
            if variant == "gitmodules" {
                std::fs::write(top.join(".gitmodules"), format!("{gitmodules}\tignore = none\n")).unwrap();
            } else {
                std::fs::write(top.join(".gitmodules"), &gitmodules).unwrap();
                g(&top, &["config", "submodule.sub.ignore", "none"]);
            }
            // control: the config default alone (what git_read sets) doesn't hold
            stat_dirty();
            let _ = std::process::Command::new("git")
                .args(["-c", "diff.ignoreSubmodules=dirty", "diff", "--numstat"])
                .current_dir(&top)
                .output();
            assert!(marker.exists(), "{variant}: control: the submodule's ignore=none should reopen it");
            std::fs::remove_file(&marker).unwrap();
            stat_dirty();
            let _ = files(&top, Some("main"), Scope::Unstaged, None);
            assert!(!marker.exists(), "{variant}: the Unstaged list ran the submodule's filter");
            stat_dirty();
            let _ = diff(&top, Some("main"), Scope::Unstaged, "sub", None, false);
            assert!(!marker.exists(), "{variant}: the Unstaged diff ran the submodule's filter");
            stat_dirty();
            let _ = crate::git_stage::file_diff(&top, "sub", false);
            assert!(!marker.exists(), "{variant}: Source Control's file diff ran the submodule's filter");
            stat_dirty();
            let _ = crate::git_text::commit_material(&top);
            assert!(!marker.exists(), "{variant}: the commit text's diff ran the submodule's filter");
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }
    use crate::gitops::git;

    fn scratch(name: &str) -> PathBuf {
        let tmp = std::env::temp_dir().join(format!("renviel-git-scope-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::canonicalize(&tmp).unwrap()
    }

    fn g(dir: &Path, args: &[&str]) -> String {
        let o = git(dir, args, LOCAL).unwrap();
        assert!(o.ok, "git {args:?}: {}", o.stderr);
        o.stdout
    }

    fn paths(f: &ScopeFiles) -> Vec<(String, String)> {
        let mut v: Vec<(String, String)> = f.files.iter().map(|f| (f.path.clone(), f.status.clone())).collect();
        v.sort();
        v
    }

    fn pair(p: &str, s: &str) -> (String, String) {
        (p.into(), s.into())
    }

    #[test]
    fn revisions_must_be_plain() {
        for ok in ["HEAD", "HEAD~1", "HEAD~12", &"a".repeat(40), &"0f".repeat(32)] {
            assert!(plain_rev(ok), "{ok}");
        }
        for bad in ["", "main", "HEAD~", "HEAD^", "HEAD~12345", "--all", "a..b", &"A".repeat(40), &"a".repeat(39), "@{1}", "HEAD~1 "] {
            assert!(!plain_rev(bad), "{bad:?}");
        }
        assert!(scope_args(Scope::Commit, Some("--output=/tmp/x"), None).is_err());
        assert!(scope_args(Scope::Commit, None, None).is_err());
        assert!(Scope::parse("session").is_err());
    }

    #[test]
    fn numstat_and_raw_together() {
        let f = parse_files("\n3\t1\ta.txt\0-\t-\tlogo.png\0", "\n:100644 100644 aa bb M\0a.txt\0:000000 100644 00 cc A\0logo.png\0");
        let row = |path: &str, status: &str, added, removed, binary, stamp: &str| ScopeFile { path: path.into(), status: status.into(), added, removed, binary, stamp: stamp.into() };
        assert_eq!(f, [row("a.txt", "M", 3, 1, false, "100644 100644 aa bb;"), row("logo.png", "A", 0, 0, true, "000000 100644 00 cc;")]);
        // a conflict's two rows are one file
        let f = parse_files("0\t0\tf\u{0}4\t1\tf\0", ":000000 100644 00 00 U\0f\0:100644 100644 dd 00 M\0f\0");
        assert_eq!(f, [row("f", "U", 4, 1, false, "000000 100644 00 00;100644 100644 dd 00;")]);
    }

    /// A merge conflict is one row with a diff that can be read, and a file's
    /// stamp moves with its diff and with nothing else.
    #[test]
    fn conflicts_and_stamps() {
        if !crate::checkpoint::available() {
            return;
        }
        let r = scratch("conflict");
        g(&r, &["init", "-q", "-b", "main"]);
        g(&r, &["config", "user.email", "t@example.com"]);
        g(&r, &["config", "user.name", "T"]);
        let commit = |body: &str, m: &str| {
            std::fs::write(r.join("f.txt"), body).unwrap();
            g(&r, &["add", "-A"]);
            g(&r, &["commit", "-q", "-m", m]);
        };
        std::fs::write(r.join("gone.txt"), "a\n").unwrap();
        commit("one\ntwo\n", "base");
        g(&r, &["checkout", "-q", "-b", "other"]);
        std::fs::write(r.join("gone.txt"), "b\n").unwrap();
        commit("one\ntheirs\n", "theirs");
        g(&r, &["checkout", "-q", "main"]);
        std::fs::remove_file(r.join("gone.txt")).unwrap();
        commit("one\nours\n", "ours");
        assert!(!git(&r, &["merge", "-q", "other"], LOCAL).unwrap().ok);
        let f = files(&r, None, Scope::Unstaged, None).unwrap();
        assert_eq!(paths(&f), [pair("f.txt", "U"), pair("gone.txt", "U")]);
        assert_eq!(f.total, 2);
        let d = diff(&r, None, Scope::Unstaged, "f.txt", None, true).unwrap();
        assert!(d.starts_with("diff --git ") && d.contains("\n+<<<<<<< ") && d.contains("\n+theirs\n"), "{d}");
        assert_eq!(diff(&r, None, Scope::Unstaged, "gone.txt", None, true).unwrap(), "");
        assert_eq!(diff(&r, None, Scope::Staged, "f.txt", None, true).unwrap(), "");

        commit("one\nmerged\n", "merged");
        std::fs::write(r.join("f.txt"), "one\nx\n").unwrap();
        std::fs::write(r.join("new.txt"), "n\n").unwrap();
        let stamps = |s: Scope| files(&r, None, s, None).unwrap().files.into_iter().map(|f| (f.path, f.stamp)).collect::<Vec<_>>();
        let first = stamps(Scope::Unstaged);
        assert_eq!(first, stamps(Scope::Unstaged));
        // the same number of lines, another text
        std::fs::write(r.join("f.txt"), "one\nyy\n").unwrap();
        let second = stamps(Scope::Unstaged);
        assert_ne!(first[0], second[0]);
        assert_eq!(first[1], second[1]);
        g(&r, &["add", "f.txt"]);
        let staged = stamps(Scope::Staged);
        std::fs::write(r.join("f.txt"), "one\nzz\n").unwrap();
        assert_eq!(staged, stamps(Scope::Staged));
        assert_ne!(second[0], stamps(Scope::Unstaged)[0]);
        let _ = std::fs::remove_dir_all(&r);
    }

    /// One repository with something in every scope; each scope lists its own.
    #[test]
    fn every_scope_lists_what_it_should() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("all");
        let r = tmp.join("r");
        std::fs::create_dir_all(&r).unwrap();
        g(&r, &["init", "-q", "-b", "main"]);
        g(&r, &["config", "user.email", "t@example.com"]);
        g(&r, &["config", "user.name", "T"]);
        std::fs::write(r.join("base.txt"), "one\n").unwrap();
        g(&r, &["add", "-A"]);
        g(&r, &["commit", "-q", "-m", "base"]);
        // the branch: one commit that adds a file and changes another
        g(&r, &["checkout", "-q", "-b", "feat"]);
        std::fs::write(r.join("feature.txt"), "f\n").unwrap();
        std::fs::write(r.join("base.txt"), "one\ntwo\n").unwrap();
        g(&r, &["add", "-A"]);
        g(&r, &["commit", "-q", "-m", "feature"]);
        let feature = g(&r, &["rev-parse", "HEAD"]).trim().to_string();
        // staged: a new file; unstaged: an edit and an untracked file
        std::fs::write(r.join("staged.txt"), "s\n").unwrap();
        g(&r, &["add", "staged.txt"]);
        std::fs::write(r.join("feature.txt"), "f\nmore\n").unwrap();
        std::fs::write(r.join("loose.txt"), "l\n").unwrap();
        // a session in a sub-folder still sees the whole repository
        std::fs::create_dir_all(r.join("sub")).unwrap();
        let dir = r.join("sub");

        let un = files(&dir, None, Scope::Unstaged, None).unwrap();
        assert_eq!(paths(&un), vec![pair("feature.txt", "M"), pair("loose.txt", "A")]);
        let st = files(&dir, None, Scope::Staged, None).unwrap();
        assert_eq!(paths(&st), vec![pair("staged.txt", "A")]);
        let c = files(&dir, None, Scope::Commit, Some(&feature)).unwrap();
        assert_eq!(paths(&c), vec![pair("base.txt", "M"), pair("feature.txt", "A")]);
        assert_eq!(c.files.iter().find(|f| f.path == "base.txt").unwrap().added, 1);
        // the branch against main (the default branch: no remote here)
        let b = files(&dir, None, Scope::Branch, None).unwrap();
        assert_eq!(b.base.as_deref(), Some("main"));
        assert_eq!(paths(&b), vec![pair("base.txt", "M"), pair("feature.txt", "A")]);
        // a branch folder's own base wins
        let b = files(&dir, Some("feat"), Scope::Branch, None).unwrap();
        assert!(b.files.is_empty());

        // diffs: one file each
        assert!(diff(&dir, None, Scope::Unstaged, "feature.txt", None, false).unwrap().contains("+more"));
        assert!(diff(&dir, None, Scope::Unstaged, "loose.txt", None, false).unwrap().contains("+l"));
        assert!(diff(&dir, None, Scope::Staged, "staged.txt", None, false).unwrap().contains("+s"));
        let d = diff(&dir, None, Scope::Commit, "base.txt", Some("HEAD"), false).unwrap();
        assert!(d.contains("+two") && !d.contains("feature.txt"), "{d}");
        assert!(diff(&dir, None, Scope::Branch, "feature.txt", None, false).unwrap().contains("+f"));
        assert!(diff(&dir, None, Scope::Commit, "../x", Some("HEAD"), false).is_err());
        assert!(diff(&dir, None, Scope::Commit, "base.txt", Some("main"), false).is_err());
        // the whole file around a change, for "All diffs"
        let long: String = (1..=40).map(|i| format!("line {i}\n")).collect();
        std::fs::write(r.join("staged.txt"), &long).unwrap();
        g(&r, &["add", "staged.txt"]);
        std::fs::write(r.join("staged.txt"), long.replace("line 20\n", "changed\n")).unwrap();
        let short = diff(&dir, None, Scope::Unstaged, "staged.txt", None, false).unwrap();
        assert!(short.contains("+changed") && !short.contains(" line 1\n"), "{short}");
        let whole = diff(&dir, None, Scope::Unstaged, "staged.txt", None, true).unwrap();
        assert!(whole.contains("+changed") && whole.contains(" line 1\n") && whole.contains(" line 40\n"), "{whole}");
        // a new file has nothing unchanged: the same answer as without it
        assert!(diff(&dir, None, Scope::Unstaged, "loose.txt", None, true).unwrap().contains("+l"));

        let cs = commits(&dir).unwrap();
        assert_eq!(cs.len(), 2);
        assert_eq!(cs[0].hash, feature);
        assert_eq!(cs[0].subject, "feature");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Untracked entries that aren't plain small files are listed but never
    /// read: a link to /dev/zero (read whole it never ends), a pipe (an open
    /// would wait), a file past the cap. And only what is shown is read.
    #[cfg(unix)]
    #[test]
    fn untracked_links_devices_and_big_files_are_not_read() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("untracked");
        let r = tmp.join("r");
        std::fs::create_dir_all(&r).unwrap();
        g(&r, &["init", "-q", "-b", "main"]);
        std::os::unix::fs::symlink("/dev/zero", r.join("zero")).unwrap();
        std::fs::write(r.join("big.txt"), "x\n".repeat(600_000)).unwrap();
        std::fs::write(r.join("small.txt"), "a\nb\n").unwrap();
        #[cfg(target_os = "macos")]
        {
            let c = std::ffi::CString::new(r.join("pipe").to_str().unwrap()).unwrap();
            assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
        }
        let started = std::time::Instant::now();
        let f = files(&r, None, Scope::Unstaged, None).unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        let get = |p: &str| f.files.iter().find(|x| x.path == p).cloned();
        assert_eq!(get("small.txt").unwrap().added, 2);
        assert_eq!(get("big.txt").unwrap().added, 0);
        assert_eq!(get("zero").unwrap().added, 0);
        assert!(read_untracked(&r, "zero").is_none());
        assert!(read_untracked(&r, "big.txt").is_none());
        assert!(diff(&r, None, Scope::Unstaged, "zero", None, false).unwrap().is_empty());
        assert!(diff(&r, None, Scope::Unstaged, "big.txt", None, false).unwrap().is_empty());
        #[cfg(target_os = "macos")]
        assert!(read_untracked(&r, "pipe").is_none());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Past the list's cap the rest are counted, not read.
    #[test]
    fn untracked_past_the_cap_are_counted() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("cap");
        let r = tmp.join("r");
        std::fs::create_dir_all(&r).unwrap();
        g(&r, &["init", "-q", "-b", "main"]);
        for i in 0..(MAX_FILES + 3) {
            std::fs::write(r.join(format!("f{i}.txt")), "x\n").unwrap();
        }
        let f = files(&r, None, Scope::Unstaged, None).unwrap();
        assert_eq!(f.files.len(), MAX_FILES);
        assert_eq!(f.total, MAX_FILES + 3);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// The commands check the folder before git runs.
    #[test]
    fn every_command_checks_its_folder() {
        let src = include_str!("git_scope.rs");
        let main = include_str!("main.rs");
        for name in ["git_scope_files", "git_scope_diff", "git_scope_commits"] {
            let at = src.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("no fn {name}"));
            let body = &src[at..];
            let body = &body[..body.find("\n}\n").unwrap_or(body.len())];
            assert!(body.contains("folder: Option<String>"), "{name} takes no folder");
            assert!(body.contains("multi_repo::session_target("), "{name} doesn't check its folder");
            assert!(main.contains(&format!("git_scope::{name},")), "{name} isn't registered");
        }
    }
}
