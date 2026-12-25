//! Staging in the person's own repository, file by file and hunk by hunk:
//! Source Control's Staged and Changes groups (Stage, Unstage, Discard), the
//! hunk buttons on their diffs (Stage hunk, Revert hunk, Unstage hunk) and
//! Commit staged. Before this, Commit was `git add -A` and nothing else.
//!
//! What the webview may name is narrow on purpose. A file is a plain relative
//! path (no `..`, no absolute or drive path) that git's own status lists in
//! the group the action is for, so Discard can't reach a file git doesn't
//! report as changed. A hunk is never a patch from the webview: it names the
//! file, the hunk's number and the fingerprint of the diff it showed; the diff
//! is read again here ([`file_diff`], `git_read`: the repository's own
//! filters off, no external diff or textconv) and a different fingerprint is
//! refused with [`STALE`] (the file moved on since the person looked). The
//! one hunk is then cut out of that diff and given to `git apply --recount`
//! on stdin.
//!
//! Every write is a git call that can run the repository's own programs:
//! `add` and `apply` run its clean / smudge filters, and a `post-index-change`
//! hook runs whenever the index is written. So each one asks the same consent
//! as a commit (`gitops::check_consent` with `GitAction::Commit`, remembered
//! per repository), and each is refused while a turn of the session runs (the
//! agent may be writing those files). Everything runs at the repository's top
//! folder: status paths are relative to it, and `git apply` started in a
//! sub-folder silently skips files outside that sub-folder.

use crate::gitops::{self, GitAction, GitFile, GitInfo, LOCAL, SLOW};
use crate::multi_repo;
use crate::AppState;
use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use tauri::State;

/// The refusal for a hunk whose diff changed since the person saw it.
pub const STALE: &str = "git:stale";
/// The refusal for Revert hunk on a file only marked to be added.
pub const NEW_FILE_REVERT: &str = "git:new-file";
/// Discard's refusals, each followed by the path. Something else stands where
/// the file was: bringing it back would delete that without a word.
pub const IN_THE_WAY: &str = "git:in-the-way:";
/// The untracked folder is a repository of its own: `git clean` leaves it.
pub const OWN_REPO: &str = "git:own-repo:";
/// An untracked file under a linked folder: deleting it would reach outside.
pub const LINKED: &str = "git:linked:";
/// Windows: git couldn't replace or delete a file another program holds open.
pub const IN_USE: &str = "git:in-use:";
/// At most this many paths in one call (a group's "Stage all").
const MAX_PATHS: usize = 500;
/// An untracked file's synthesized diff stops being shown past this size.
const MAX_UNTRACKED: u64 = 1_000_000;

/// Options of every diff read here: no repository program (external diff,
/// textconv), no colour, fixed `a/` `b/` prefixes (a person's
/// `diff.noprefix` would break `git apply`'s -p1), no rename pairing (one
/// path at a time), three lines of context, and never into a submodule's
/// work tree: git would run the submodule's own filters there, and the
/// command line outranks a submodule's own `ignore` setting where
/// `git_read`'s `diff.ignoreSubmodules` doesn't.
const DIFF_ARGS: [&str; 8] = [
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "-U3",
    "--ignore-submodules=dirty",
];

/// A path the webview may name: relative, made of plain components only. A
/// line break may be in a name (macOS writes `Icon\r` files): paths go to git
/// as arguments of their own and come back from `-z` listings.
pub(crate) fn plain_path(p: &str) -> bool {
    if p.is_empty() || p.len() > 4096 || p.contains('\0') {
        return false;
    }
    let path = Path::new(p);
    // `C:x` (a drive-relative path) is a Prefix component on Windows, and a
    // backslash separates there too: both end up refused below
    !path.is_absolute() && path.components().next().is_some() && path.components().all(|c| matches!(c, Component::Normal(_)))
}

fn check_paths(paths: &[String]) -> Result<(), String> {
    if paths.is_empty() {
        return Err("no file named".into());
    }
    if paths.len() > MAX_PATHS {
        return Err(format!("at most {MAX_PATHS} files at once"));
    }
    if let Some(bad) = paths.iter().find(|p| !plain_path(p)) {
        return Err(format!("not a file of this repository: {bad}"));
    }
    Ok(())
}

/// The work tree's top folder (every call here runs there).
fn root_of(dir: &Path) -> Result<PathBuf, String> {
    gitops::repo_root_or_why(dir)
}

/// What status says now, read the way the panel reads it.
fn status(root: &Path) -> Result<GitInfo, String> {
    let o = gitops::git_read(root, &gitops::STATUS_ARGS, LOCAL)?;
    if !o.ok {
        return Err(o.error("git status"));
    }
    Ok(gitops::parse_status(&o.stdout))
}

/// The entries of `list` that `paths` name; any path not there is refused
/// (the webview can only act on what git reports in that group).
fn listed<'a>(list: &'a [GitFile], paths: &[String]) -> Result<Vec<&'a GitFile>, String> {
    paths
        .iter()
        .map(|p| list.iter().find(|f| &f.path == p).ok_or_else(|| format!("{p} isn't in this list any more")))
        .collect()
}

/// `listed` for Changes. Status names a new folder once (`new/`) while the
/// panel lists the files in it: such a file is in the list when git itself
/// says it is untracked and not ignored.
fn listed_changes(root: &Path, list: &[GitFile], paths: &[String]) -> Result<Vec<GitFile>, String> {
    let in_new_folder = |p: &str| list.iter().any(|f| f.status == "?" && f.path.ends_with('/') && p.starts_with(&f.path));
    let (deep, plain): (Vec<&String>, Vec<&String>) =
        paths.iter().partition(|p| !list.iter().any(|f| &&f.path == p) && in_new_folder(p));
    let plain: Vec<String> = plain.into_iter().cloned().collect();
    let mut out: Vec<GitFile> = listed(list, &plain)?.into_iter().cloned().collect();
    let deep: Vec<&str> = deep.into_iter().map(String::as_str).collect();
    for batch in batches(&deep) {
        let mut args = vec!["--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z", "--"];
        args.extend_from_slice(batch);
        let o = gitops::git_read(root, &args, LOCAL)?;
        if !o.ok {
            return Err(o.error("git ls-files"));
        }
        let there: std::collections::HashSet<&str> = o.stdout.split('\0').collect();
        for p in batch {
            if !there.contains(p) {
                return Err(format!("{p} isn't in this list any more"));
            }
            out.push(GitFile { path: p.to_string(), status: "?".into(), from: None });
        }
    }
    Ok(out)
}

fn run_ok(root: &Path, args: &[&str], what: &str) -> Result<(), String> {
    let o = gitops::git(root, args, LOCAL)?;
    if o.ok {
        Ok(())
    } else {
        Err(o.error(what))
    }
}

/// The characters of paths one git call gets: a Windows command line ends at
/// 32,767, and "Stage all" over a few hundred files went past it.
const BATCH: usize = 20_000;

/// `paths` in as many groups as fit a command line, in order, none empty.
fn batches<'a>(paths: &'a [&'a str]) -> Vec<&'a [&'a str]> {
    let (mut out, mut from, mut size) = (Vec::new(), 0, 0);
    for (i, p) in paths.iter().enumerate() {
        // (a space and two quotes around each)
        let n = p.encode_utf16().count() + 3;
        if i > from && size + n > BATCH {
            out.push(&paths[from..i]);
            (from, size) = (i, 0);
        }
        size += n;
    }
    if from < paths.len() {
        out.push(&paths[from..]);
    }
    out
}

/// `git <args> <paths>`, in batches. The first failure stops it: what went
/// before stays done, and the panel shows both after its reload.
fn run_paths(root: &Path, args: &[&str], paths: &[&str], what: &str) -> Result<(), String> {
    for batch in batches(paths) {
        let mut full = args.to_vec();
        full.extend_from_slice(batch);
        run_ok(root, &full, what)?;
    }
    Ok(())
}

/// `git add` of files git lists under Changes (untracked ones included; a
/// deleted file's deletion is staged).
pub fn stage(dir: &Path, paths: &[String], allow: Option<&str>) -> Result<(), String> {
    check_paths(paths)?;
    let root = root_of(dir)?;
    let st = status(&root)?;
    listed_changes(&root, &st.unstaged, paths)?;
    gitops::check_consent(&root, GitAction::Commit, allow)?;
    let paths: Vec<&str> = paths.iter().map(String::as_str).collect();
    run_paths(&root, &["--literal-pathspecs", "add", "--"], &paths, "git add")
}

/// Takes files out of the index (back to HEAD; a staged rename's old path
/// too). The work tree is never touched.
pub fn unstage(dir: &Path, paths: &[String], allow: Option<&str>) -> Result<(), String> {
    check_paths(paths)?;
    let root = root_of(dir)?;
    let st = status(&root)?;
    let files = listed(&st.staged, paths)?;
    let mut all: Vec<&str> = Vec::new();
    for f in &files {
        all.push(&f.path);
        if let Some(from) = f.from.as_deref().filter(|p| plain_path(p)) {
            all.push(from);
        }
    }
    gitops::check_consent(&root, GitAction::Commit, allow)?;
    let born = gitops::git(&root, &["rev-parse", "--verify", "--quiet", "HEAD"], LOCAL).is_ok_and(|o| o.ok);
    // no commit yet: there is no HEAD to restore from, the entry just goes
    let args: &[&str] =
        if born { &["--literal-pathspecs", "restore", "--staged", "--"] } else { &["--literal-pathspecs", "rm", "--cached", "-q", "-f", "--"] };
    run_paths(&root, args, &all, "git restore")
}

/// A Changes entry for a file only marked "to be added" (`git add -N`):
/// git keeps no content for it (the index holds an empty placeholder), so it
/// is a new file, not a change of a stored one. Status reports it as `.A`,
/// or as a work-tree rename `.R` (with the old path in `from`) when a tracked
/// file was moved there: status pairs a work-tree rename only with a marked
/// path. The work tree side of status is `A` or `R` for nothing else.
pub(crate) fn intent_to_add(f: &GitFile) -> bool {
    f.status == "A" || f.status == "R"
}

/// Does something git doesn't track stand where the deleted `path` was: at the
/// path itself, or a file or link in the place of a folder above it? Status
/// says only that `path` is gone, and `git restore` removes what is there,
/// ignored files too.
fn in_the_way(root: &Path, path: &str) -> bool {
    let there = |p: &Path| std::fs::symlink_metadata(root.join(p)).ok();
    let path = Path::new(path);
    there(path).is_some() || folders_above(path).any(|a| there(a).is_some_and(|m| !m.is_dir() && !junction(&root.join(a))))
}

/// The folders of the repository a path lies in, the nearest first.
fn folders_above(path: &Path) -> impl Iterator<Item = &Path> {
    path.ancestors().skip(1).filter(|a| !a.as_os_str().is_empty())
}

/// A Windows junction. Git for Windows walks into one as into a plain folder
/// (only a symlink is a link to it), while Rust calls both a link.
#[cfg(windows)]
fn junction(p: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::Storage::FileSystem::{FindClose, FindFirstFileW, FILE_ATTRIBUTE_REPARSE_POINT, WIN32_FIND_DATAW};
    const MOUNT_POINT: u32 = 0xA000_0003;
    let name: Vec<u16> = p.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: zeroed is a valid WIN32_FIND_DATAW; the name ends in a NUL
    let mut d: WIN32_FIND_DATAW = unsafe { std::mem::zeroed() };
    let h = unsafe { FindFirstFileW(name.as_ptr(), &mut d) };
    if h == INVALID_HANDLE_VALUE {
        return false;
    }
    // SAFETY: a search handle opened above
    unsafe { FindClose(h) };
    d.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 && d.dwReserved0 == MOUNT_POINT
}

#[cfg(not(windows))]
fn junction(_: &Path) -> bool {
    false
}

/// A tracked file replaced by a repository with commits: status calls that a
/// type change (`M` here), not a deletion, and `git restore` would remove the
/// whole repository. A submodule is a folder in the index too: not this.
fn folder_over_file(root: &Path, path: &str) -> Result<bool, String> {
    if !std::fs::symlink_metadata(root.join(path)).is_ok_and(|m| m.is_dir()) {
        return Ok(false);
    }
    let o = gitops::git_read(root, &["--literal-pathspecs", "ls-files", "--stage", "-z", "--", path], LOCAL)?;
    if !o.ok {
        return Err(o.error("git ls-files"));
    }
    Ok(!o.stdout.starts_with("160000 "))
}

/// `git clean` exits 0 for what it leaves in place (a repository inside a new
/// folder): what git still lists there is an error. A folder kept only for its
/// ignored files is none, those are never Discard's to delete.
fn check_cleaned(root: &Path, paths: &[&str]) -> Result<(), String> {
    let left = |p: &str| {
        let own = p.ends_with('/') && std::fs::symlink_metadata(root.join(p).join(".git")).is_ok();
        if own { format!("{OWN_REPO}{p}") } else { format!("git left {p} in place") }
    };
    let mut folders: Vec<&str> = Vec::new();
    for p in paths {
        match std::fs::symlink_metadata(root.join(p.trim_end_matches('/'))) {
            Ok(m) if m.is_dir() => folders.push(p),
            Ok(_) => return Err(left(p)),
            Err(_) => {}
        }
    }
    for batch in batches(&folders) {
        let mut args = vec!["--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z", "--"];
        args.extend_from_slice(batch);
        let o = gitops::git_read(root, &args, LOCAL)?;
        if !o.ok {
            return Err(o.error("git ls-files"));
        }
        if let Some(p) = o.stdout.split('\0').find(|p| !p.is_empty()) {
            return Err(left(p));
        }
    }
    Ok(())
}

/// The file git couldn't take the place of, from its own words (`LC_ALL=C`):
/// a file open in another program, a folder a program runs in.
fn held(error: &str) -> Option<&str> {
    error.lines().find_map(|l| {
        let l = l.trim().trim_start_matches("error: ").trim_start_matches("warning: ");
        if let Some(rest) = l.strip_prefix("unable to unlink old '") {
            return rest.rsplit_once("': ").map(|(p, _)| p);
        }
        l.strip_prefix("failed to remove ")?.rsplit_once(": ").map(|(p, _)| p)
    })
}

/// [`run_paths`] for what replaces or deletes files. On Windows an open file
/// can't be: that is said in words, not in git's.
fn write_paths(root: &Path, args: &[&str], paths: &[&str], what: &str) -> Result<(), String> {
    run_paths(root, args, paths, what).map_err(|e| match held(&e) {
        Some(p) if cfg!(windows) => format!("{IN_USE}{p}"),
        _ => e,
    })
}

/// Throws away what Changes lists for these files: a tracked file goes back
/// to what the index holds (staged work stays), an untracked one is deleted
/// with `git clean` (never an ignored file, never through a link), and a file
/// only marked to be added (`git add -N`) loses its mark and is deleted like
/// an untracked one: `git restore` would write the placeholder's empty
/// content over it. A moved file marked at its new path (`.R`) is that new
/// file plus the old path's deletion: the old path comes back from the index
/// first, then the new one goes. The window asks before calling this, naming
/// a new file's deletion. What git can't do, or would do by deleting something
/// the window never named, is refused before anything is written.
pub fn discard(dir: &Path, paths: &[String], allow: Option<&str>) -> Result<(), String> {
    check_paths(paths)?;
    let root = root_of(dir)?;
    let st = status(&root)?;
    let files = listed_changes(&root, &st.unstaged, paths)?;
    if let Some(f) = files.iter().find(|f| f.status == "U") {
        return Err(format!("{}{}", gitops::CONFLICT, f.path));
    }
    if let Some(f) = files.iter().find(|f| f.status == "?" && f.path.ends_with('/') && std::fs::symlink_metadata(root.join(&f.path).join(".git")).is_ok()) {
        return Err(format!("{OWN_REPO}{}", f.path));
    }
    // git on Windows lists the files behind a junction as the repository's own:
    // `git clean` would delete them in the folder it leads to
    let linked = |f: &GitFile| folders_above(Path::new(&f.path)).any(|a| std::fs::symlink_metadata(root.join(a)).is_ok_and(|m| m.file_type().is_symlink()));
    if let Some(f) = files.iter().find(|f| (f.status == "?" || intent_to_add(f)) && linked(f)) {
        return Err(format!("{LINKED}{}", f.path));
    }
    let (untracked, rest): (Vec<&GitFile>, Vec<&GitFile>) = files.iter().partition(|f| f.status == "?");
    let (marked, tracked): (Vec<&GitFile>, Vec<&GitFile>) = rest.into_iter().partition(|f| intent_to_add(f));
    // the old paths of moved files: what the index holds there comes back
    let mut moved_from: Vec<&str> = Vec::new();
    for f in marked.iter().filter(|f| f.status == "R") {
        match f.from.as_deref().filter(|p| plain_path(p)) {
            Some(from) => moved_from.push(from),
            None => return Err(format!("{} was moved from a path git didn't name: discard refused", f.path)),
        }
    }
    let deleted = tracked.iter().filter(|f| f.status == "D").map(|f| f.path.as_str());
    if let Some(p) = deleted.chain(moved_from.iter().copied()).find(|p| in_the_way(&root, p)) {
        return Err(format!("{IN_THE_WAY}{p}"));
    }
    for f in tracked.iter().filter(|f| f.status != "D") {
        if folder_over_file(&root, &f.path)? {
            return Err(format!("{IN_THE_WAY}{}", f.path));
        }
    }
    gitops::check_consent(&root, GitAction::Commit, allow)?;
    if !moved_from.is_empty() {
        // before anything is deleted: a failure here leaves every file as it was
        write_paths(&root, &["--literal-pathspecs", "restore", "--worktree", "--"], &moved_from, "git restore")?;
    }
    if !marked.is_empty() {
        let names: Vec<&str> = marked.iter().map(|f| f.path.as_str()).collect();
        run_paths(&root, &["--literal-pathspecs", "rm", "--cached", "-q", "-f", "--"], &names, "git rm")?;
        // the path was named: deleted even when an ignore rule covers it
        write_paths(&root, &["--literal-pathspecs", "clean", "-f", "-x", "-q", "--"], &names, "git clean")?;
        check_cleaned(&root, &names)?;
    }
    if !tracked.is_empty() {
        let names: Vec<&str> = tracked.iter().map(|f| f.path.as_str()).collect();
        write_paths(&root, &["--literal-pathspecs", "restore", "--worktree", "--"], &names, "git restore")?;
    }
    if !untracked.is_empty() {
        let names: Vec<&str> = untracked.iter().map(|f| f.path.as_str()).collect();
        // one -f: a second would delete repositories inside a new folder
        write_paths(&root, &["--literal-pathspecs", "clean", "-f", "-d", "-q", "--"], &names, "git clean")?;
        check_cleaned(&root, &names)?;
    }
    Ok(())
}

/// One file's diff as the panel shows it: `staged` = the index against HEAD,
/// else the work tree against the index.
pub(crate) fn file_diff(root: &Path, path: &str, staged: bool) -> Result<String, String> {
    let mut args = vec!["--literal-pathspecs", "diff"];
    if staged {
        args.push("--cached");
    }
    args.extend(DIFF_ARGS);
    args.extend(["--", path]);
    let o = gitops::git_read(root, &args, LOCAL)?;
    if !o.ok {
        return Err(o.error("git diff"));
    }
    Ok(o.stdout)
}

/// What a hunk action is checked against: the side and the diff text.
pub(crate) fn fingerprint(staged: bool, diff: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(if staged { "staged\0" } else { "unstaged\0" });
    h.update(diff.as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// One file's diff for Source Control.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct StageDiff {
    pub text: String,
    /// what a hunk action names ([`fingerprint`]); None = no hunk actions (an
    /// untracked file, whose text is made here, not by git, and a conflict)
    pub fingerprint: Option<String>,
}

/// An untracked file's bytes, when it is a regular file of at most
/// [`MAX_UNTRACKED`] bytes inside the work tree; None for anything else (a
/// folder, a link, a device or pipe, a file past the cap, one under a parent
/// folder that is a link out of the work tree). `git ls-files --others` lists
/// untracked links too, and a link to `/dev/zero` read whole never ends, so
/// the checks come before the open and the read itself stops at the cap.
pub(crate) fn read_untracked(root: &Path, path: &str) -> Option<Vec<u8>> {
    use std::io::Read;
    let full = root.join(path);
    let meta = std::fs::symlink_metadata(&full).ok()?;
    if !meta.is_file() || meta.len() > MAX_UNTRACKED {
        return None;
    }
    // a parent folder that is a link out of the work tree is not followed
    let inside = match (full.parent().and_then(|p| std::fs::canonicalize(p).ok()), std::fs::canonicalize(root)) {
        (Some(parent), Ok(top)) => parent.starts_with(top),
        _ => false,
    };
    if !inside {
        return None;
    }
    let mut opts = std::fs::OpenOptions::new();
    opts.read(true);
    // swapped for a link or a pipe after the check: never followed, never
    // waited on
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = opts.open(&full).ok()?;
    let m = file.metadata().ok()?;
    if !m.is_file() || m.len() > MAX_UNTRACKED {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_UNTRACKED + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_UNTRACKED {
        return None;
    }
    Some(bytes)
}

/// Bytes that look binary (git's own test: a NUL in the first 8000).
pub(crate) fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8000).any(|&b| b == 0)
}

/// An untracked file as a "new file" diff (git shows none for it). Empty for
/// whatever [`read_untracked`] won't read and for a binary file.
pub(crate) fn untracked_diff(root: &Path, path: &str) -> String {
    let Some(bytes) = read_untracked(root, path) else { return String::new() };
    if looks_binary(&bytes) {
        return String::new();
    }
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    // a line break in the name must not add lines to the header
    let path = path.replace('\r', "\\r").replace('\n', "\\n");
    let mut out = format!("diff --git a/{path} b/{path}\nnew file mode 100644\n--- /dev/null\n+++ b/{path}\n");
    if lines.is_empty() {
        return out;
    }
    out.push_str(&format!("@@ -0,0 +1,{} @@\n", lines.len()));
    for l in &lines {
        out.push('+');
        out.push_str(l);
    }
    if !text.ends_with('\n') {
        out.push_str("\n\\ No newline at end of file\n");
    }
    out
}

/// Source Control's diff of one listed file (`staged` picks the group).
pub fn diff(dir: &Path, path: &str, staged: bool) -> Result<StageDiff, String> {
    if !plain_path(path) {
        return Err(format!("not a file of this repository: {path}"));
    }
    let root = root_of(dir)?;
    let st = status(&root)?;
    let asked = [path.to_string()];
    let f = if staged { listed(&st.staged, &asked)?[0].clone() } else { listed_changes(&root, &st.unstaged, &asked)?.remove(0) };
    if f.status == "?" {
        return Ok(StageDiff { text: untracked_diff(&root, path), fingerprint: None });
    }
    if f.status == "U" {
        // git's combined diff of a conflict has no plain hunks: our side's
        // diff, as the panel's scope shows it, and no hunk buttons
        let text = crate::git_scope::diff(&root, None, crate::git_scope::Scope::Unstaged, path, None, false)?;
        return Ok(StageDiff { text, fingerprint: None });
    }
    let text = file_diff(&root, path, staged)?;
    Ok(StageDiff { fingerprint: Some(fingerprint(staged, &text)), text })
}

/// The patch of hunk `index` (0-based) of a one-file diff: the file's
/// header lines and that hunk. None when the diff has no such hunk (a binary
/// or mode-only change has none) or holds more than one file.
pub(crate) fn hunk_patch(diff: &str, index: usize) -> Option<String> {
    let lines: Vec<&str> = diff.split_inclusive('\n').collect();
    if lines.iter().filter(|l| l.starts_with("diff --git ")).count() != 1 {
        return None;
    }
    let first = lines.iter().position(|l| l.starts_with("@@"))?;
    let starts: Vec<usize> = (first..lines.len()).filter(|&i| lines[i].starts_with("@@")).collect();
    let start = *starts.get(index)?;
    let end = starts.get(index + 1).copied().unwrap_or(lines.len());
    let mut out: String = lines[..first].concat();
    out.push_str(&lines[start..end].concat());
    if !out.ends_with('\n') {
        out.push('\n');
    }
    Some(out)
}

/// What a hunk button does.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum HunkAction {
    /// a hunk of Changes into the index
    Stage,
    /// a hunk of Staged out of the index (the work tree keeps it)
    Unstage,
    /// a hunk of Changes thrown away in the work tree (the window asks first)
    Revert,
}

impl HunkAction {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "stage" => Ok(Self::Stage),
            "unstage" => Ok(Self::Unstage),
            "revert" => Ok(Self::Revert),
            _ => Err(format!("unknown hunk action {s}")),
        }
    }
    /// which diff the hunk was read from
    fn staged(self) -> bool {
        self == Self::Unstage
    }
    fn apply_args(self) -> &'static [&'static str] {
        match self {
            Self::Stage => &["apply", "--cached", "--recount", "--whitespace=nowarn", "-"],
            Self::Unstage => &["apply", "--cached", "-R", "--recount", "--whitespace=nowarn", "-"],
            Self::Revert => &["apply", "-R", "--recount", "--whitespace=nowarn", "-"],
        }
    }
}

/// One hunk of a listed file, checked against the diff the person saw.
pub fn apply_hunk(dir: &Path, path: &str, action: HunkAction, index: usize, seen: &str, allow: Option<&str>) -> Result<(), String> {
    if !plain_path(path) {
        return Err(format!("not a file of this repository: {path}"));
    }
    let root = root_of(dir)?;
    let st = status(&root)?;
    let staged = action.staged();
    let f = listed(if staged { &st.staged } else { &st.unstaged }, &[path.to_string()])?[0].clone();
    if f.status == "?" {
        return Err("an untracked file has no hunks: stage the whole file".into());
    }
    // reversing a new file's patch would empty a file git keeps no copy of
    if !staged && intent_to_add(&f) && action == HunkAction::Revert {
        return Err(NEW_FILE_REVERT.into());
    }
    let text = file_diff(&root, path, staged)?;
    if fingerprint(staged, &text) != seen {
        return Err(STALE.into());
    }
    let patch = hunk_patch(&text, index).ok_or("that hunk isn't in the diff any more")?;
    gitops::check_consent(&root, GitAction::Commit, allow)?;
    let o = gitops::git_input(&root, action.apply_args(), patch.as_bytes(), LOCAL)?;
    if o.ok {
        Ok(())
    } else {
        Err(o.error("git apply"))
    }
}

/// The refusal of a commit of everything when something is staged by now.
pub const STAGED_NOW: &str = "git:staged-now:";

/// Commit takes every file only while nothing is staged. The window chooses
/// between the two from the status it last read; a file staged since then (a
/// click a moment ago, a terminal) means a part was chosen.
pub(crate) fn nothing_staged(dir: &Path) -> Result<(), String> {
    if status(&root_of(dir)?)?.staged.is_empty() {
        return Ok(());
    }
    Err(STAGED_NOW.into())
}

/// Commits what the index holds, nothing else (Source Control's "Commit
/// staged"); the new commit's short id. Same consent as a commit of all.
pub fn commit_staged(dir: &Path, message: &str, allow: Option<&str>) -> Result<String, String> {
    let msg = message.trim();
    if msg.is_empty() {
        return Err("empty commit message".into());
    }
    let root = root_of(dir)?;
    if status(&root)?.staged.is_empty() {
        return Err("nothing is staged".into());
    }
    gitops::check_consent(&root, GitAction::Commit, allow)?;
    let c = gitops::git(dir, &["commit", "-m", msg], SLOW)?;
    if !c.ok {
        return Err(c.error("git commit"));
    }
    let o = gitops::git(dir, &["rev-parse", "--short", "HEAD"], LOCAL)?;
    Ok(o.stdout.trim().to_string())
}

/* ------------------------------------------------ commands */

/// The agent may still be writing the files: every write waits for its turn.
fn refuse_running(state: &State<AppState>, session_id: &str) -> Result<(), String> {
    if state.running.lock().unwrap().contains_key(session_id) {
        return Err("wait for the running turn to finish".into());
    }
    Ok(())
}

fn info_after(t: &multi_repo::Target) -> Result<GitInfo, String> {
    gitops::info(&t.dir, t.worktree.as_ref())
}

/// Source Control's Stage (a file or a group's "Stage all"). `folder` (here
/// and below) = one of the session's extra folders, as for `git_status`.
#[tauri::command(async)]
pub(crate) fn git_stage(
    session_id: String,
    paths: Vec<String>,
    allow: Option<String>,
    folder: Option<String>,
    state: State<AppState>,
) -> Result<GitInfo, String> {
    refuse_running(&state, &session_id)?;
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    stage(&t.dir, &paths, allow.as_deref())?;
    info_after(&t)
}

#[tauri::command(async)]
pub(crate) fn git_unstage(
    session_id: String,
    paths: Vec<String>,
    allow: Option<String>,
    folder: Option<String>,
    state: State<AppState>,
) -> Result<GitInfo, String> {
    refuse_running(&state, &session_id)?;
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    unstage(&t.dir, &paths, allow.as_deref())?;
    info_after(&t)
}

/// Discard (the window has asked: this throws work away).
#[tauri::command(async)]
pub(crate) fn git_discard(
    session_id: String,
    paths: Vec<String>,
    allow: Option<String>,
    folder: Option<String>,
    state: State<AppState>,
) -> Result<GitInfo, String> {
    refuse_running(&state, &session_id)?;
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    discard(&t.dir, &paths, allow.as_deref())?;
    info_after(&t)
}

/// A listed file's diff with the fingerprint its hunk buttons send back.
#[tauri::command(async)]
pub(crate) fn git_stage_diff(
    session_id: String,
    path: String,
    staged: bool,
    folder: Option<String>,
    state: State<AppState>,
) -> Result<StageDiff, String> {
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    diff(&t.dir, &path, staged)
}

/// A hunk's Stage / Unstage / Revert: `action` = stage | unstage | revert,
/// `hunk` = its number in the diff (0-based), `fingerprint` = the diff's as
/// [`git_stage_diff`] gave it. A file that changed since → [`STALE`].
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub(crate) fn git_apply_hunk(
    session_id: String,
    path: String,
    action: String,
    hunk: usize,
    fingerprint: String,
    allow: Option<String>,
    folder: Option<String>,
    state: State<AppState>,
) -> Result<GitInfo, String> {
    let action = HunkAction::parse(&action)?;
    refuse_running(&state, &session_id)?;
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    apply_hunk(&t.dir, &path, action, hunk, &fingerprint, allow.as_deref())?;
    info_after(&t)
}

/// Commit staged: only what the index holds. `branch`: as for `git_commit`.
#[tauri::command(async)]
pub(crate) fn git_commit_staged(
    session_id: String,
    message: String,
    allow: Option<String>,
    folder: Option<String>,
    branch: Option<String>,
    state: State<AppState>,
) -> Result<GitInfo, String> {
    // held for the whole commit, like git_commit
    let _claim = crate::claim_session(&state, &session_id)?;
    let t = multi_repo::session_target(&state.store, &session_id, folder.as_deref())?;
    gitops::on_branch(&t.dir, branch.as_deref())?;
    commit_staged(&t.dir, &message, allow.as_deref())?;
    info_after(&t)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitops::{git, LOCAL};

    fn scratch(name: &str) -> PathBuf {
        let tmp = std::env::temp_dir().join(format!("renviel-git-stage-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::canonicalize(&tmp).unwrap()
    }

    fn g(dir: &Path, args: &[&str]) -> String {
        let o = git(dir, args, LOCAL).unwrap();
        assert!(o.ok, "git {args:?}: {}", o.stderr);
        o.stdout
    }

    /// twenty numbered lines (two edits far apart make two hunks)
    fn lines(eol: &str) -> String {
        (1..=20).map(|i| format!("line {i}{eol}")).collect()
    }

    fn repo(dir: &Path, eol: &str) {
        std::fs::create_dir_all(dir).unwrap();
        g(dir, &["init", "-q", "-b", "main"]);
        g(dir, &["config", "user.email", "t@example.com"]);
        g(dir, &["config", "user.name", "T"]);
        g(dir, &["config", "core.autocrlf", "false"]);
        std::fs::write(dir.join("a.txt"), lines(eol)).unwrap();
        g(dir, &["add", "-A"]);
        g(dir, &["commit", "-q", "-m", "first"]);
    }

    fn two_edits(dir: &Path, eol: &str) {
        let text = lines(eol).replace(&format!("line 2{eol}"), &format!("line two{eol}")).replace(&format!("line 18{eol}"), &format!("line eighteen{eol}"));
        std::fs::write(dir.join("a.txt"), text).unwrap();
    }

    fn hunks(text: &str) -> usize {
        text.lines().filter(|l| l.starts_with("@@")).count()
    }

    #[test]
    fn paths_must_be_plain() {
        for ok in ["a.txt", "src/a b.ts", "newdir/", ":(glob)*", "-rf", "a\nb", "Icon\r"] {
            assert!(plain_path(ok), "{ok}");
        }
        for bad in ["", "../x", "a/../../b", "/etc/passwd", "./a", "a\0b", "a\n/../../b"] {
            assert!(!plain_path(bad), "{bad:?}");
        }
        #[cfg(windows)]
        for bad in ["C:x", "C:\\x", "\\\\server\\s", "a\\..\\..\\b"] {
            assert!(!plain_path(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_hunk_patch_is_the_header_and_one_hunk() {
        let d = "diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-a\n+b\n c\n@@ -9,2 +9,2 @@\n x\n-y\n+z\n";
        let p = hunk_patch(d, 1).unwrap();
        assert!(p.starts_with("diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -9,2"));
        assert!(!p.contains("+b"));
        assert!(hunk_patch(d, 2).is_none());
        assert!(hunk_patch("diff --git a/x b/x\nBinary files a/x and b/x differ\n", 0).is_none());
        // two files in one diff: refused
        assert!(hunk_patch(&format!("{d}{d}"), 0).is_none());
    }

    /// Stage one of two hunks, unstage it, revert the other; the work tree
    /// and index hold exactly what each step says.
    #[test]
    fn stage_unstage_and_revert_a_hunk() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("hunk");
        let r = tmp.join("r");
        repo(&r, "\n");
        two_edits(&r, "\n");
        let d = diff(&r, "a.txt", false).unwrap();
        assert_eq!(hunks(&d.text), 2);
        let fp = d.fingerprint.unwrap();
        apply_hunk(&r, "a.txt", HunkAction::Stage, 0, &fp, None).unwrap();
        let cached = g(&r, &["diff", "--cached"]);
        assert!(cached.contains("+line two") && !cached.contains("eighteen"), "{cached}");
        let left = g(&r, &["diff"]);
        assert!(left.contains("+line eighteen") && !left.contains("line two"), "{left}");

        // the old fingerprint no longer matches: refused, nothing changes
        assert_eq!(apply_hunk(&r, "a.txt", HunkAction::Stage, 0, &fp, None).unwrap_err(), STALE);

        // revert the remaining unstaged hunk: the work tree is the index again
        let d = diff(&r, "a.txt", false).unwrap();
        apply_hunk(&r, "a.txt", HunkAction::Revert, 0, &d.fingerprint.unwrap(), None).unwrap();
        assert!(g(&r, &["diff"]).trim().is_empty());
        assert!(std::fs::read_to_string(r.join("a.txt")).unwrap().contains("line two\n"));

        // unstage it: the index is HEAD again, the work tree keeps the edit
        let d = diff(&r, "a.txt", true).unwrap();
        apply_hunk(&r, "a.txt", HunkAction::Unstage, 0, &d.fingerprint.unwrap(), None).unwrap();
        assert!(g(&r, &["diff", "--cached"]).trim().is_empty());
        assert!(g(&r, &["diff"]).contains("+line two"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// "Stage all" over more paths than one Windows command line holds
    #[test]
    fn many_files_go_in_batches() {
        let names: Vec<String> = (0..MAX_PATHS).map(|i| format!("a file with a long enough name to matter here, {i:04}.txt")).collect();
        let refs: Vec<&str> = names.iter().map(String::as_str).collect();
        let groups = batches(&refs);
        assert!(groups.len() > 1);
        assert_eq!(groups.concat(), refs);
        assert!(groups.iter().all(|g| !g.is_empty() && g.iter().map(|p| p.len() + 3).sum::<usize>() <= BATCH));
        assert!(batches(&[]).is_empty());
        let huge = "x".repeat(BATCH * 2);
        assert_eq!(batches(&["a", &huge, "b"]).len(), 3);

        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("many");
        let r = tmp.join("r");
        repo(&r, "\n");
        names.iter().for_each(|n| std::fs::write(r.join(n), "x\n").unwrap());
        stage(&r, &names, None).unwrap();
        assert_eq!(g(&r, &["diff", "--cached", "--name-only"]).lines().count(), names.len());
        unstage(&r, &names, None).unwrap();
        assert!(g(&r, &["diff", "--cached", "--name-only"]).trim().is_empty());
        discard(&r, &names, None).unwrap();
        assert!(g(&r, &["status", "--porcelain"]).trim().is_empty());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A file whose diff changed after it was read is refused, and so is a
    /// path that escapes or isn't listed.
    #[test]
    fn stale_and_foreign_paths_are_refused() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("stale");
        let r = tmp.join("r");
        repo(&r, "\n");
        two_edits(&r, "\n");
        std::fs::write(tmp.join("outside.txt"), "x\n").unwrap();
        let d = diff(&r, "a.txt", false).unwrap();
        std::fs::write(r.join("a.txt"), lines("\n").replace("line 5\n", "line five\n")).unwrap();
        assert_eq!(apply_hunk(&r, "a.txt", HunkAction::Stage, 0, &d.fingerprint.unwrap(), None).unwrap_err(), STALE);
        assert!(g(&r, &["diff", "--cached"]).trim().is_empty());
        for bad in ["../outside.txt", "/etc/hosts", ""] {
            assert!(stage(&r, &[bad.to_string()], None).is_err(), "{bad}");
            assert!(discard(&r, &[bad.to_string()], None).is_err(), "{bad}");
            assert!(diff(&r, bad, false).is_err(), "{bad}");
        }
        // a real, unchanged file isn't in Changes: Discard can't reach it
        std::fs::write(r.join("kept.txt"), "keep\n").unwrap();
        g(&r, &["add", "kept.txt"]);
        g(&r, &["commit", "-q", "-m", "kept"]);
        assert!(discard(&r, &["kept.txt".to_string()], None).is_err());
        assert!(tmp.join("outside.txt").exists());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// An untracked file: listed as `?`, its diff made here (no hunk
    /// buttons), staged whole, unstaged back to untracked, discarded = gone.
    #[test]
    fn an_untracked_file() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("untracked");
        let r = tmp.join("r");
        repo(&r, "\n");
        std::fs::write(r.join("new.txt"), "one\ntwo").unwrap();
        let st = status(&r).unwrap();
        assert_eq!(st.unstaged, vec![GitFile { path: "new.txt".into(), status: "?".into(), from: None }]);
        let d = diff(&r, "new.txt", false).unwrap();
        assert!(d.fingerprint.is_none());
        assert!(d.text.contains("@@ -0,0 +1,2 @@\n+one\n+two\n\\ No newline at end of file"), "{}", d.text);
        assert!(apply_hunk(&r, "new.txt", HunkAction::Stage, 0, "x", None).is_err());

        stage(&r, &["new.txt".into()], None).unwrap();
        let st = status(&r).unwrap();
        assert_eq!(st.staged.len(), 1);
        assert_eq!(st.staged[0].status, "A");
        assert!(st.unstaged.is_empty());
        unstage(&r, &["new.txt".into()], None).unwrap();
        assert_eq!(status(&r).unwrap().unstaged[0].status, "?");
        discard(&r, &["new.txt".into()], None).unwrap();
        assert!(!r.join("new.txt").exists());
        // the tracked file was never touched
        assert_eq!(std::fs::read_to_string(r.join("a.txt")).unwrap(), lines("\n"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A file in a new folder, which status names once: staged, read and
    /// discarded by its own path, the files beside it left alone; an ignored
    /// one and one that isn't there stay out of reach.
    #[test]
    fn a_file_in_a_new_folder() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("newdir");
        let r = tmp.join("r");
        repo(&r, "\n");
        std::fs::create_dir_all(r.join("new/sub")).unwrap();
        for f in ["new/a.txt", "new/sub/b.txt", "new/c.log"] {
            std::fs::write(r.join(f), "x\n").unwrap();
        }
        std::fs::write(r.join(".git/info/exclude"), "*.log\n").unwrap();
        assert_eq!(status(&r).unwrap().unstaged, vec![GitFile { path: "new/".into(), status: "?".into(), from: None }]);
        assert!(diff(&r, "new/a.txt", false).unwrap().text.contains("+x"));
        for bad in ["new/c.log", "new/gone.txt", "new/sub"] {
            assert!(discard(&r, &[bad.to_string()], None).is_err(), "{bad}");
            assert!(stage(&r, &[bad.to_string()], None).is_err(), "{bad}");
        }
        discard(&r, &["new/a.txt".into()], None).unwrap();
        assert!(!r.join("new/a.txt").exists() && r.join("new/sub/b.txt").exists() && r.join("new/c.log").exists());
        stage(&r, &["new/sub/b.txt".into()], None).unwrap();
        assert_eq!(g(&r, &["diff", "--cached", "--name-only"]).trim(), "new/sub/b.txt");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A file only marked to be added (`git add -N`): git keeps no content
    /// for it. Revert hunk is refused and Discard deletes it as a new file
    /// (never writes the empty placeholder over it); its hunk still stages.
    #[test]
    fn an_intent_to_add_file_is_never_emptied() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("ita");
        let r = tmp.join("r");
        repo(&r, "\n");
        std::fs::write(r.join("n.txt"), "important\nwork\n").unwrap();
        g(&r, &["add", "-N", "n.txt"]);
        let st = status(&r).unwrap();
        let f = st.unstaged.iter().find(|f| f.path == "n.txt").unwrap();
        assert!(intent_to_add(f), "{f:?}");
        let d = diff(&r, "n.txt", false).unwrap();
        let fp = d.fingerprint.clone().unwrap();
        assert_eq!(apply_hunk(&r, "n.txt", HunkAction::Revert, 0, &fp, None).unwrap_err(), NEW_FILE_REVERT);
        assert_eq!(std::fs::read_to_string(r.join("n.txt")).unwrap(), "important\nwork\n");
        // staging its hunk works: the content goes into the index
        apply_hunk(&r, "n.txt", HunkAction::Stage, 0, &fp, None).unwrap();
        assert_eq!(g(&r, &["show", ":n.txt"]), "important\nwork\n");
        // marked again, then discarded: the file goes, nothing is left half
        g(&r, &["rm", "--cached", "-q", "n.txt"]);
        g(&r, &["add", "-N", "n.txt"]);
        // an ignore rule doesn't keep a named file
        std::fs::write(r.join(".git/info/exclude"), "n.txt\n").unwrap();
        discard(&r, &["n.txt".into()], None).unwrap();
        assert!(!r.join("n.txt").exists());
        let st = status(&r).unwrap();
        assert!(st.unstaged.iter().all(|f| f.path != "n.txt") && st.staged.iter().all(|f| f.path != "n.txt"), "{st:?}");
        assert_eq!(std::fs::read_to_string(r.join("a.txt")).unwrap(), lines("\n"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A file moved in the work tree and then marked to be added
    /// (`mv a.txt b.txt; git add -N b.txt`): status reports a work-tree rename
    /// (`.R`), and the new path is a file git keeps no copy of. Revert hunk is
    /// refused, and Discard deletes it as a new file and brings the old path
    /// back from the index: never the empty placeholder written over it.
    #[test]
    fn a_moved_file_marked_to_be_added_is_never_emptied() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("ita-moved");
        let r = tmp.join("r");
        repo(&r, "\n");
        let fifty: String = (1..=50).map(|i| format!("line {i}\n")).collect();
        std::fs::write(r.join("a.txt"), &fifty).unwrap();
        g(&r, &["commit", "-q", "-am", "fifty"]);
        std::fs::rename(r.join("a.txt"), r.join("b.txt")).unwrap();
        let mine = format!("{fifty}my own new line\n");
        std::fs::write(r.join("b.txt"), &mine).unwrap();
        g(&r, &["add", "-N", "b.txt"]);
        let st = status(&r).unwrap();
        assert!(st.staged.is_empty(), "{st:?}");
        let f = st.unstaged.iter().find(|f| f.path == "b.txt").unwrap();
        assert_eq!((f.status.as_str(), f.from.as_deref()), ("R", Some("a.txt")), "{f:?}");
        assert!(intent_to_add(f), "{f:?}");
        let d = diff(&r, "b.txt", false).unwrap();
        let fp = d.fingerprint.clone().unwrap();
        assert_eq!(apply_hunk(&r, "b.txt", HunkAction::Revert, 0, &fp, None).unwrap_err(), NEW_FILE_REVERT);
        assert_eq!(std::fs::read_to_string(r.join("b.txt")).unwrap(), mine);
        // Discard: the new path goes (the window said so), the old one is back
        discard(&r, &["b.txt".into()], None).unwrap();
        assert!(!r.join("b.txt").exists());
        assert_eq!(std::fs::read_to_string(r.join("a.txt")).unwrap(), fifty);
        let st = status(&r).unwrap();
        assert!(st.unstaged.is_empty() && st.staged.is_empty(), "{st:?}");
        // the same move with an edit staged in the old path first: Discard
        // brings back what the index holds, not HEAD's copy
        let staged = format!("{fifty}staged line\n");
        std::fs::write(r.join("a.txt"), &staged).unwrap();
        g(&r, &["add", "a.txt"]);
        std::fs::rename(r.join("a.txt"), r.join("c.txt")).unwrap();
        g(&r, &["add", "-N", "c.txt"]);
        let st = status(&r).unwrap();
        let f = st.unstaged.iter().find(|f| f.path == "c.txt").unwrap();
        assert_eq!((f.status.as_str(), f.from.as_deref()), ("R", Some("a.txt")), "{st:?}");
        discard(&r, &["c.txt".into()], None).unwrap();
        assert!(!r.join("c.txt").exists());
        assert_eq!(std::fs::read_to_string(r.join("a.txt")).unwrap(), staged);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A deleted file whose place was taken: git would remove what stands
    /// there (untracked or ignored, a whole repository too) to bring the file
    /// back, so Discard is refused and everything stays.
    #[test]
    fn discard_never_removes_what_took_a_files_place() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("in-the-way");
        let r = tmp.join("r");
        repo(&r, "\n");
        std::fs::create_dir_all(r.join("d/e")).unwrap();
        for f in ["x", "y", "z", "d/e/f", "gone"] {
            std::fs::write(r.join(f), format!("tracked {f}\n")).unwrap();
        }
        std::fs::write(r.join(".gitignore"), "*.log\n").unwrap();
        g(&r, &["add", "-A"]);
        g(&r, &["commit", "-q", "-m", "files"]);
        let refused = |p: &str| {
            let e = discard(&r, &[p.to_string()], Some("anything")).unwrap_err();
            assert_eq!(e, format!("{IN_THE_WAY}{p}"));
        };
        // file -> folder: a new file in it, then only an ignored one
        for (p, inner) in [("x", "x/notes.txt"), ("y", "y/a.log")] {
            std::fs::remove_file(r.join(p)).unwrap();
            std::fs::create_dir(r.join(p)).unwrap();
            std::fs::write(r.join(inner), "mine\n").unwrap();
            refused(p);
            assert_eq!(std::fs::read_to_string(r.join(inner)).unwrap(), "mine\n");
        }
        // file -> a repository with a commit, which status calls a change
        std::fs::remove_file(r.join("z")).unwrap();
        repo(&r.join("z"), "\n");
        assert_eq!(status(&r).unwrap().unstaged.iter().find(|f| f.path == "z").unwrap().status, "M");
        refused("z");
        assert!(r.join("z/.git").exists() && r.join("z/a.txt").exists());
        // folder -> file, higher up than the deleted file's own folder
        std::fs::remove_dir_all(r.join("d")).unwrap();
        std::fs::write(r.join("d"), "mine\n").unwrap();
        refused("d/e/f");
        assert_eq!(std::fs::read_to_string(r.join("d")).unwrap(), "mine\n");
        // folder -> link
        #[cfg(unix)]
        {
            let away = tmp.join("away");
            std::fs::create_dir_all(away.join("e")).unwrap();
            std::fs::write(away.join("e/f"), "elsewhere\n").unwrap();
            std::fs::remove_file(r.join("d")).unwrap();
            std::os::unix::fs::symlink(&away, r.join("d")).unwrap();
            refused("d/e/f");
            assert!(std::fs::symlink_metadata(r.join("d")).unwrap().file_type().is_symlink());
            assert_eq!(std::fs::read_to_string(away.join("e/f")).unwrap(), "elsewhere\n");
        }
        // one refused path keeps the others as they are; a plain deletion
        // still comes back
        std::fs::remove_file(r.join("gone")).unwrap();
        assert!(discard(&r, &["gone".into(), "x".into()], None).is_err());
        assert!(!r.join("gone").exists());
        discard(&r, &["gone".into()], None).unwrap();
        assert!(r.join("gone").exists());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// The old path of a moved, marked file is taken by something else.
    #[test]
    fn discard_of_a_move_never_removes_what_took_the_old_place() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("in-the-way-moved");
        let r = tmp.join("r");
        repo(&r, "\n");
        std::fs::rename(r.join("a.txt"), r.join("b.txt")).unwrap();
        g(&r, &["add", "-N", "b.txt"]);
        std::fs::create_dir(r.join("a.txt")).unwrap();
        std::fs::write(r.join("a.txt/notes.txt"), "mine\n").unwrap();
        let st = status(&r).unwrap();
        assert_eq!(st.unstaged.iter().find(|f| f.path == "b.txt").unwrap().from.as_deref(), Some("a.txt"), "{st:?}");
        assert_eq!(discard(&r, &["b.txt".into()], None).unwrap_err(), format!("{IN_THE_WAY}a.txt"));
        assert_eq!(std::fs::read_to_string(r.join("a.txt/notes.txt")).unwrap(), "mine\n");
        assert_eq!(std::fs::read_to_string(r.join("b.txt")).unwrap(), lines("\n"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A merge conflict: read as our side's diff with no hunk buttons, never
    /// discarded (git can't), resolved by staging.
    #[test]
    fn a_conflicted_file() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("conflict");
        let r = tmp.join("r");
        repo(&r, "\n");
        let edit = |word: &str| {
            std::fs::write(r.join("a.txt"), lines("\n").replace("line 5\n", &format!("{word}\n"))).unwrap();
            g(&r, &["commit", "-q", "-am", word]);
        };
        g(&r, &["checkout", "-q", "-b", "side"]);
        edit("theirs");
        g(&r, &["checkout", "-q", "main"]);
        edit("ours");
        assert!(!git(&r, &["merge", "-q", "side"], LOCAL).unwrap().ok, "no conflict");
        assert_eq!(status(&r).unwrap().unstaged, vec![GitFile { path: "a.txt".into(), status: "U".into(), from: None }]);
        let d = diff(&r, "a.txt", false).unwrap();
        assert!(d.fingerprint.is_none());
        assert!(d.text.contains("\n@@ -") && d.text.contains("\n+<<<<<<<") && d.text.contains("\n+theirs"), "{}", d.text);
        let before = std::fs::read(r.join("a.txt")).unwrap();
        assert_eq!(discard(&r, &["a.txt".into()], None).unwrap_err(), format!("{}a.txt", gitops::CONFLICT));
        assert_eq!(std::fs::read(r.join("a.txt")).unwrap(), before);
        stage(&r, &["a.txt".into()], None).unwrap();
        assert!(status(&r).unwrap().unstaged.is_empty());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A repository in the work tree is never deleted, and what `git clean`
    /// left is never passed off as done.
    #[test]
    fn discard_of_a_nested_repository_says_so() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("nested");
        let r = tmp.join("r");
        repo(&r, "\n");
        repo(&r.join("new/inner"), "\n");
        repo(&r.join("alone"), "\n");
        std::fs::write(r.join("new/note.txt"), "x\n").unwrap();
        for p in ["alone/", "new/inner/"] {
            assert_eq!(discard(&r, &[p.to_string()], None).unwrap_err(), format!("{OWN_REPO}{p}"));
        }
        // the folder around one: its files go, the repository is named
        let e = discard(&r, &["new/".into()], None).unwrap_err();
        assert_eq!(e, format!("{OWN_REPO}new/inner/"));
        assert!(r.join("new/inner/.git").exists() && r.join("new/inner/a.txt").exists() && r.join("alone/.git").exists());
        // a folder kept for an ignored file alone is done
        std::fs::write(r.join(".git/info/exclude"), "*.log\n").unwrap();
        std::fs::create_dir(r.join("logs")).unwrap();
        for f in ["logs/a.txt", "logs/b.log"] {
            std::fs::write(r.join(f), "x\n").unwrap();
        }
        discard(&r, &["logs/".into()], None).unwrap();
        assert!(!r.join("logs/a.txt").exists() && r.join("logs/b.log").exists());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// `status.showUntrackedFiles=no` hides nothing here: Commit would take
    /// the new file.
    #[test]
    fn a_new_file_shows_whatever_the_config_says() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("show-untracked");
        let r = tmp.join("r");
        repo(&r, "\n");
        g(&r, &["config", "status.showUntrackedFiles", "no"]);
        std::fs::write(r.join("new.txt"), "x\n").unwrap();
        let new = vec![GitFile { path: "new.txt".into(), status: "?".into(), from: None }];
        let i = gitops::info(&r, None).unwrap();
        assert_eq!((i.files_total, &i.unstaged), (1, &new));
        assert_eq!(status(&r).unwrap().unstaged, new);
        assert!(!gitops::status_is_clean(&r, false).unwrap());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// macOS names a folder's icon file `Icon\r`: "Stage all" takes it with
    /// the rest, and a line break in a name adds no line to the diff's header.
    #[cfg(unix)]
    #[test]
    fn a_name_with_a_line_break() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("icon");
        let r = tmp.join("r");
        repo(&r, "\n");
        let names = ["Icon\r".to_string(), "b.txt".into(), "c\n@@ -1 +1 @@".into()];
        names.iter().for_each(|n| std::fs::write(r.join(n), "x\n").unwrap());
        let d = diff(&r, &names[2], false).unwrap().text;
        assert_eq!(hunks(&d), 1, "{d}");
        assert!(d.contains("+++ b/c\\n@@ -1 +1 @@\n@@ -0,0 +1,1 @@\n+x\n"), "{d}");
        assert!(diff(&r, "Icon\r", false).unwrap().text.contains("+++ b/Icon\\r\n"));
        stage(&r, &names, None).unwrap();
        let st = status(&r).unwrap();
        assert!(st.unstaged.is_empty() && st.staged.len() == 3, "{st:?}");
        unstage(&r, &names, None).unwrap();
        discard(&r, &names, None).unwrap();
        assert!(names.iter().all(|n| !r.join(n).exists()));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Discard keeps staged work: the work tree goes back to the index.
    #[test]
    fn discard_goes_back_to_the_index_and_commit_takes_only_the_staged() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("discard");
        let r = tmp.join("r");
        repo(&r, "\n");
        two_edits(&r, "\n");
        let d = diff(&r, "a.txt", false).unwrap();
        apply_hunk(&r, "a.txt", HunkAction::Stage, 1, &d.fingerprint.unwrap(), None).unwrap();
        // a part is chosen: a commit of everything is refused, until it is in
        assert_eq!(nothing_staged(&r).unwrap_err(), STAGED_NOW);
        // commit staged takes only the eighteenth line
        commit_staged(&r, "Name line eighteen", None).unwrap();
        let shown = g(&r, &["show", "--format=", "HEAD"]);
        assert!(shown.contains("+line eighteen") && !shown.contains("line two"), "{shown}");
        assert!(commit_staged(&r, "again", None).is_err(), "nothing is staged");
        nothing_staged(&r).unwrap();
        // the second edit is still in the work tree; discard it
        discard(&r, &["a.txt".into()], None).unwrap();
        let now = std::fs::read_to_string(r.join("a.txt")).unwrap();
        assert!(now.contains("line eighteen\n") && now.contains("line 2\n"), "{now}");
        // a deletion is staged by Stage and brought back by Discard
        std::fs::remove_file(r.join("a.txt")).unwrap();
        discard(&r, &["a.txt".into()], None).unwrap();
        assert!(r.join("a.txt").exists());
        std::fs::remove_file(r.join("a.txt")).unwrap();
        stage(&r, &["a.txt".into()], None).unwrap();
        assert_eq!(status(&r).unwrap().staged[0].status, "D");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// CRLF lines keep their carriage returns through a staged hunk.
    #[test]
    fn crlf_files_stage_a_hunk() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("crlf");
        let r = tmp.join("r");
        repo(&r, "\r\n");
        two_edits(&r, "\r\n");
        let d = diff(&r, "a.txt", false).unwrap();
        assert_eq!(hunks(&d.text), 2);
        apply_hunk(&r, "a.txt", HunkAction::Stage, 0, &d.fingerprint.unwrap(), None).unwrap();
        let blob = g(&r, &["show", ":a.txt"]);
        assert!(blob.contains("line two\r\n") && blob.contains("line 18\r\n"), "{blob:?}");
        // the remaining hunk reverts cleanly too
        let d = diff(&r, "a.txt", false).unwrap();
        apply_hunk(&r, "a.txt", HunkAction::Revert, 0, &d.fingerprint.unwrap(), None).unwrap();
        assert_eq!(std::fs::read(r.join("a.txt")).unwrap(), blob.as_bytes());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A repository-scope clean filter: reading the diff never runs it, and
    /// staging asks the commit consent before `git apply` / `git add` would.
    #[cfg(unix)]
    #[test]
    fn a_repository_filter_asks_first_and_reads_never_run_it() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("filter");
        let r = tmp.join("r");
        repo(&r, "\n");
        let marker = tmp.join("ran");
        g(&r, &["config", "filter.probe.clean", &format!("touch {} && cat", marker.display())]);
        std::fs::write(r.join(".gitattributes"), "a.txt filter=probe\n").unwrap();
        two_edits(&r, "\n");
        // a fresh mtime so status would run the filter if it were on
        let _ = std::fs::remove_file(&marker);
        let d = diff(&r, "a.txt", false).unwrap();
        assert!(!marker.exists(), "a read ran the repository's filter");
        let fp = d.fingerprint.unwrap();
        let e = apply_hunk(&r, "a.txt", HunkAction::Stage, 0, &fp, None).unwrap_err();
        assert!(e.starts_with(gitops::CONSENT_ERR), "{e}");
        assert!(!marker.exists());
        assert!(stage(&r, &["a.txt".into()], None).unwrap_err().starts_with(gitops::CONSENT_ERR));
        // the person allows the exact set shown: the hunk goes in
        let c: serde_json::Value = serde_json::from_str(&e[gitops::CONSENT_ERR.len()..]).unwrap();
        let allow = c["fingerprint"].as_str().unwrap().to_string();
        apply_hunk(&r, "a.txt", HunkAction::Stage, 0, &fp, Some(&allow)).unwrap();
        assert!(g(&r, &["diff", "--cached"]).contains("+line two"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Run from a sub-folder (the session's folder inside a repository): the
    /// hunk of a file elsewhere in the repository still applies.
    #[test]
    fn a_session_in_a_sub_folder_reaches_the_whole_repository() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("sub");
        let r = tmp.join("r");
        repo(&r, "\n");
        std::fs::create_dir_all(r.join("web")).unwrap();
        two_edits(&r, "\n");
        let d = diff(&r.join("web"), "a.txt", false).unwrap();
        apply_hunk(&r.join("web"), "a.txt", HunkAction::Stage, 0, &d.fingerprint.unwrap(), None).unwrap();
        assert!(g(&r, &["diff", "--cached"]).contains("+line two"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Every command here checks its folder, and every write waits for a
    /// running turn.
    #[test]
    fn every_command_checks_its_folder_and_writes_wait_for_the_turn() {
        let src = include_str!("git_stage.rs");
        let main = include_str!("main.rs");
        for name in ["git_stage", "git_unstage", "git_discard", "git_stage_diff", "git_apply_hunk", "git_commit_staged"] {
            let at = src.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("no fn {name}"));
            let body = &src[at..];
            let body = &body[..body.find("\n}\n").unwrap_or(body.len())];
            assert!(body.contains("folder: Option<String>"), "{name} takes no folder");
            assert!(body.contains("multi_repo::session_target("), "{name} doesn't check its folder");
            if name != "git_stage_diff" {
                // a commit holds the session for its whole run, the rest refuse one
                assert!(
                    body.contains("refuse_running(&state") || body.contains("claim_session(&state, &session_id)?"),
                    "{name} doesn't wait for the turn"
                );
            }
            assert!(main.contains(&format!("git_stage::{name},")), "{name} isn't registered");
        }
    }

    #[test]
    fn a_held_file_is_read_from_gits_words() {
        assert_eq!(held("error: unable to unlink old 'a b/kilit.txt': Invalid argument"), Some("a b/kilit.txt"));
        assert_eq!(held("warning: failed to remove run/: Permission denied"), Some("run/"));
        assert_eq!(held("fatal: not a git repository"), None);
    }

    /// Windows: a file another program holds open says so, and keeps its text.
    #[cfg(windows)]
    #[test]
    fn discard_of_a_file_in_use_says_so() {
        use std::os::windows::fs::OpenOptionsExt;
        let tmp = scratch("in-use");
        let r = tmp.join("r");
        repo(&r, "\n");
        std::fs::write(r.join("a.txt"), "mine\n").unwrap();
        std::fs::write(r.join("new.txt"), "new\n").unwrap();
        for p in ["a.txt", "new.txt"] {
            // (0: nobody else may read, write or delete it)
            let open = std::fs::OpenOptions::new().read(true).share_mode(0).open(r.join(p)).unwrap();
            assert_eq!(discard(&r, &[p.to_string()], None).unwrap_err(), format!("{IN_USE}{p}"));
            drop(open);
            assert!(r.join(p).exists());
            discard(&r, &[p.to_string()], None).unwrap();
        }
        assert_eq!(std::fs::read_to_string(r.join("a.txt")).unwrap(), lines("\n"));
        assert!(!r.join("new.txt").exists());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Git for Windows walks into a junction: its files are listed, but what
    /// they really are lies outside the repository.
    #[cfg(windows)]
    #[test]
    fn discard_deletes_nothing_behind_a_junction() {
        let tmp = scratch("junction");
        let (r, out) = (tmp.join("r"), tmp.join("elsewhere"));
        std::fs::create_dir_all(out.join("sub")).unwrap();
        std::fs::write(out.join("logo.txt"), "logo\n").unwrap();
        std::fs::write(out.join("sub").join("a.txt"), "a\n").unwrap();
        repo(&r, "\n");
        let link = |name: &str| {
            let ok = std::process::Command::new("cmd").args(["/D", "/C", "mklink", "/J"]).arg(r.join(name)).arg(&out).output().unwrap().status.success();
            assert!(ok, "mklink {name}");
        };
        link("shared");
        for p in ["shared/logo.txt", "shared/sub/a.txt"] {
            let e = discard(&r, &[p.to_string()], None).unwrap_err();
            assert_eq!(e, format!("{LINKED}{p}"));
        }
        // the link itself goes, what it leads to stays
        discard(&r, &["shared/".to_string()], None).unwrap();
        assert!(std::fs::symlink_metadata(r.join("shared")).is_err());
        assert!(out.join("logo.txt").exists() && out.join("sub").join("a.txt").exists());
        // a tracked file behind one comes back as git would bring it back
        link("assets");
        for a in [["add", "assets/logo.txt"], ["commit", "-qmassets"]] {
            assert!(std::process::Command::new("git").arg("-C").arg(&r).args(["-c", "user.name=t", "-c", "user.email=t@example.com"]).args(a).output().unwrap().status.success());
        }
        std::fs::remove_file(out.join("logo.txt")).unwrap();
        discard(&r, &["assets/logo.txt".to_string()], None).unwrap();
        assert!(out.join("logo.txt").exists());
        let _ = std::fs::remove_dir(r.join("assets"));
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
