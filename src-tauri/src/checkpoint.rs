//! Per-turn workspace checkpoints in a SHADOW git repository — never the
//! user's own repo, index or refs. One shadow repo per workdir under
//! `~/.renviel/checkpoints/<hash>`; a snapshot = `add -A` into the shadow
//! index + `write-tree` + `commit-tree` (no hooks can run) + a ref so gc
//! keeps it. The turn runner takes one before and one after each turn:
//! their diff powers the file-change cards and "undo this turn".
//!
//! Works in folders that aren't git repos too. The workdir's own
//! .gitignore files are honoured (they're part of the work tree); heavy
//! build/dependency dirs are excluded by default. If a snapshot takes too
//! long the workdir is marked `disabled` and checkpoints stop for it rather
//! than slowing every turn down. No git on the machine = off, and the window
//! says so once per run (`missed`).

use crate::model::FileStat;
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(30);
/// file rows a turn summary keeps for the footer — undo never relies on
/// that list, it re-reads the full diff (`diff_files`)
pub const MAX_FILES: usize = 300;
pub(crate) const MAX_DIFF_BYTES: usize = 200_000;
/// `git diff`'s context option for a diff that holds the whole file.
pub(crate) const WHOLE_FILE: &str = "-U1000000";
/// the file in a shadow repo that holds NEW snapshots off after a timeout
const DISABLED_MARKER: &str = "disabled";
/// How long a timed-out snapshot keeps NEW snapshots of a folder off: a huge
/// tree must not cost every turn 30 s, but one slow run (a cold cache, a
/// scanner) is not for ever either. Recorded checkpoints stay readable and
/// undoable the whole time — the marker only gates creating snapshots.
const DISABLED_FOR: Duration = Duration::from_secs(30 * 60);
/// a running `git add` is looked at every millisecond this long (a warm
/// one takes a few ms), then less often, up to every `ADD_POLL_MAX`
const ADD_POLL_FAST: Duration = Duration::from_millis(30);
const ADD_POLL_MAX: Duration = Duration::from_millis(25);
/// git's lock on the shadow index (`GIT_INDEX_FILE` + `.lock`)
const INDEX_LOCK: &str = "renviel-index.lock";
/// An index lock older than this is a crash's leftover: a live `git add`
/// is killed after `SNAPSHOT_TIMEOUT`.
const STALE_INDEX_LOCK: Duration = Duration::from_secs(120);

/// The shadow repo's own `info/attributes`: no line-ending, `$Id$` or encoding
/// change of any file (`!`: an encoding set to false is an error to git).
const ATTRIBUTES: &str = "* -text -ident !working-tree-encoding\n";

pub(crate) const DEFAULT_EXCLUDES: &str = "\
.git
node_modules/
target/
dist/
build/
out/
.next/
.nuxt/
.turbo/
.cache/
.venv/
venv/
__pycache__/
.gradle/
Pods/
DerivedData/
.renviel/
*.log
.DS_Store
";

/// git is installed and runnable without side effects. On macOS the stub
/// `/usr/bin/git` opens an "install developer tools" dialog when the
/// Command Line Tools are missing — check for them first. Only "yes" is kept:
/// git installed while Renviel runs counts at the next question.
pub fn available() -> bool {
    static OK: AtomicBool = AtomicBool::new(false);
    once_true(&OK, || {
        #[cfg(target_os = "macos")]
        {
            let clt = Command::new("xcode-select")
                .arg("-p")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            if !clt {
                // plain `git` could be the stub, which asks to install the tools
                let Some(git) = ["/opt/homebrew/bin/git", "/usr/local/bin/git"].map(PathBuf::from).into_iter().find(|p| p.is_file()) else {
                    return false;
                };
                let _ = NO_TOOLS_GIT.set(git);
            }
        }
        let mut c = Command::new(git_program());
        crate::engine::no_console_window_std(&mut c);
        c.arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    })
}

/// `probe`'s answer, remembered once it is true.
fn once_true(known: &AtomicBool, probe: impl FnOnce() -> bool) -> bool {
    if known.load(Ordering::Relaxed) {
        return true;
    }
    let ok = probe();
    if ok {
        known.store(true, Ordering::Relaxed);
    }
    ok
}

/// A turn started without git (`note_missing`).
static MISSED: AtomicBool = AtomicBool::new(false);

/// At a turn's start: without git there is no undo and no list of changes, and
/// the main window says so, once per run.
pub fn note_missing() {
    if !available() && !MISSED.swap(true, Ordering::Relaxed) {
        crate::tell_app_notices();
    }
}

/// A turn ran without git, and there is still none.
pub fn missed() -> bool {
    MISSED.load(Ordering::Relaxed) && !available()
}

/// The git checkpoints run. On macOS `/usr/bin/git` is a stub that asks
/// `xcrun` for the developer tools' git on every call: about 8 ms a spawn on
/// the dev Mac (12 ms against 4 ms for the real binary), and a snapshot runs
/// five of them before a turn's CLI may start. When the `git` on PATH is
/// that stub (`pick_git`):
/// - the selected developer tools' own binary (`xcode-select -p`, what the
///   stub would run) runs instead, once the stub itself ran `--version` fine
///   at the first snapshot: its own checks (an Xcode licence not agreed to)
///   still decide, and it is asked only when the tools are there, so it opens
///   no install dialog. That path is used while it exists: an Xcode moved or
///   removed meanwhile is back to the stub;
/// - without working developer tools, the next git on PATH (Homebrew's: a
///   GUI launch puts `/usr/bin` first), never the stub that would ask to
///   install them;
/// - else plain `git`, as before.
///
/// Anything else (Homebrew's git first on PATH, Windows) runs as `git`.
pub(crate) fn git_program() -> &'static std::ffi::OsStr {
    static REAL: OnceLock<Option<PathBuf>> = OnceLock::new();
    #[cfg(target_os = "macos")]
    let real = REAL.get_or_init(|| {
        let on_path: Vec<PathBuf> = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .map(|d| d.join("git"))
            .filter(|p| p.is_file())
            .collect();
        pick_git(&on_path, || {
            let out = Command::new("xcode-select")
                .arg("-p")
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output()
                .ok()
                .filter(|o| o.status.success())?;
            let bin = developer_git(Path::new(String::from_utf8_lossy(&out.stdout).trim()))?;
            let stub_ok = Command::new(STUB_GIT)
                .arg("--version")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success());
            stub_ok.then_some(bin)
        })
    });
    #[cfg(not(target_os = "macos"))]
    let real = REAL.get_or_init(|| None);
    #[cfg(target_os = "macos")]
    let real = real.as_ref().filter(|p| p.is_file()).or(NO_TOOLS_GIT.get());
    match real {
        Some(p) if p.is_file() => p.as_os_str(),
        _ => std::ffi::OsStr::new("git"),
    }
}

/// The git found while there are no developer tools (`available`); it may have
/// been installed since launch, outside the PATH read then.
#[cfg(target_os = "macos")]
static NO_TOOLS_GIT: OnceLock<PathBuf> = OnceLock::new();

/// macOS's `xcrun` stub
const STUB_GIT: &str = "/usr/bin/git";

/// `git_program`'s choice from the gits on PATH, in order: None = plain `git`.
/// `tools` = the developer tools' git when the stub works (asked only when
/// the stub comes first).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn pick_git(on_path: &[PathBuf], tools: impl FnOnce() -> Option<PathBuf>) -> Option<PathBuf> {
    let stub = Path::new(STUB_GIT);
    if on_path.first()? != stub {
        return None;
    }
    tools().or_else(|| on_path.iter().find(|p| *p != stub).cloned())
}

/// The git of the developer tools in `dev` (`xcode-select -p`:
/// `…/Xcode.app/Contents/Developer` or `/Library/Developer/CommandLineTools`
/// → `<dev>/usr/bin/git`), only there and only when it is a file.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn developer_git(dev: &Path) -> Option<PathBuf> {
    let s = dev.to_string_lossy();
    let tools = s == "/Library/Developer/CommandLineTools" || (s.starts_with('/') && s.ends_with(".app/Contents/Developer"));
    if !tools {
        return None;
    }
    let bin = dev.join("usr").join("bin").join("git");
    bin.is_file().then_some(bin)
}

struct Shadow {
    dir: PathBuf,
    work: PathBuf,
}

/// Does the shadow repo in `dir` hold new snapshots off? The marker's age is
/// its file's modification time (older markers have no content to read); one
/// past `DISABLED_FOR` is removed and the folder is tried again.
fn disabled_in(dir: &Path) -> bool {
    let marker = dir.join(DISABLED_MARKER);
    let Ok(meta) = std::fs::metadata(&marker) else { return false };
    let age = meta.modified().ok().and_then(|t| t.elapsed().ok());
    if age.is_some_and(|a| a < DISABLED_FOR) {
        return true;
    }
    let _ = std::fs::remove_file(&marker);
    false
}

/// New checkpoints of `workdir` are switched off right now (a snapshot of it
/// timed out a little while ago).
pub fn is_disabled(workdir: &Path) -> bool {
    disabled_in(&shadow_dir(workdir))
}

/// The lock of one shadow repo: snapshots and restores of a folder share its
/// index (and a second `git add` into it fails on git's own lock), so they
/// take turns — two sessions in one folder, an automation, an undo preview
/// during a turn. Per repo, so different folders still run side by side.
fn repo_lock(dir: &Path) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    let mut all = LOCKS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    all.entry(dir.to_path_buf()).or_default().clone()
}

pub(crate) fn shadow_dir(workdir: &Path) -> PathBuf {
    use sha2::{Digest, Sha256};
    let h = Sha256::digest(workdir.to_string_lossy().as_bytes());
    let hex: String = h.iter().take(8).map(|b| format!("{b:02x}")).collect();
    crate::store::app_dir().join("checkpoints").join(hex)
}

/// Drops a folder's shadow repo once the folder itself is gone (a removed
/// worktree): nothing can be undone there any more.
pub fn forget(workdir: &Path) {
    let _ = std::fs::remove_dir_all(shadow_dir(workdir));
}

/// Every folder whose shadow repo a session can still use (undo, diffs,
/// Changes / History): its folder, each turn's folder and extra folders, and
/// the folders its `extra_dirs` name NOW — a turn takes the `pre` checkpoint
/// of each at its start, but records them in `TurnMeta.extra` only when it
/// ends (and only for a folder that changed), so a running turn's repo
/// would otherwise look unused.
pub fn folders_of(s: &crate::model::Session) -> Vec<PathBuf> {
    let mut out = vec![s.workdir.clone()];
    // the digest: a session at rest isn't read back from disk for this
    out.extend(s.messages.digest().folders.iter().cloned());
    for raw in s.extra_dirs.iter().filter(|r| !r.trim().is_empty()) {
        // a relative folder is resolved from the session's folder, like the
        // CLI does (multi_folder::plan); the repo is keyed by the canonical,
        // plain spelling — the joined one is kept too, in case it's gone
        let joined = s.workdir.join(raw.trim());
        if let Ok(real) = std::fs::canonicalize(&joined) {
            out.push(crate::plain_path(&real));
        }
        out.push(joined);
    }
    out.sort();
    out.dedup();
    out
}

/// After a session is deleted: those of its folders no remaining session
/// uses. Their shadow repos hold a full copy of the project — untracked
/// `.env` files and keys included — so "delete the conversation" must not
/// leave that copy behind (`detach`).
pub fn unused_folders<'a>(gone: &crate::model::Session, remaining: impl Iterator<Item = &'a crate::model::Session>) -> Vec<PathBuf> {
    let used: HashSet<PathBuf> = remaining.flat_map(folders_of).collect();
    folders_of(gone).into_iter().filter(|f| !used.contains(f)).collect()
}

/// Shadow repos taken out of use, still to be removed from disk (`remove`).
/// A repo holds one file per object — 40,000 took 5 s to remove — and the
/// delete holds the store lock, which every window's command waits on.
#[must_use]
#[derive(Default)]
pub struct Detached(Vec<PathBuf>);

impl Detached {
    /// The files themselves; call it once the store lock is released.
    pub fn remove(self) {
        for dir in self.0 {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

/// Takes the shadow repos of `folders` out of use at once — each is renamed
/// aside, so a snapshot that starts later makes a fresh repo and the slow
/// removal can wait for `Detached::remove`. A repo a snapshot or restore is
/// using right now (the deleted session's own stopped turn) is left alone:
/// that turn takes it with it when it ends (`run_turn`). A rename that fails
/// (a Windows file held open) removes the repo in place, as before.
pub fn detach(folders: &[PathBuf]) -> Detached {
    Detached(folders.iter().filter_map(|f| detach_dir(&shadow_dir(f))).collect())
}

fn detach_dir(dir: &Path) -> Option<PathBuf> {
    use std::sync::TryLockError;
    if std::fs::symlink_metadata(dir).is_err() {
        return None;
    }
    let lock = repo_lock(dir);
    let _held = match lock.try_lock() {
        Ok(g) => g,
        Err(TryLockError::Poisoned(p)) => p.into_inner(),
        Err(TryLockError::WouldBlock) => return None,
    };
    // beside it, under a name no folder hashes to: a launch's prune_orphans
    // takes one a quit left behind
    let name = dir.file_name()?.to_string_lossy().into_owned();
    let aside = dir.with_file_name(format!("{name}.gone-{}", uuid::Uuid::new_v4().simple()));
    match std::fs::rename(dir, &aside) {
        Ok(()) => Some(aside),
        Err(_) => {
            let _ = std::fs::remove_dir_all(dir);
            None
        }
    }
}

/// Removes every shadow repo under `checkpoints/` that none of `sessions`
/// uses — those of sessions deleted before deletion took them along, or of
/// a run that finished after its session went. Run once at launch, before
/// any turn; returns how many went.
/// Called with [`shadow_names`] (taken under the store lock: a few names
/// instead of a copy of every transcript).
pub fn prune_orphans_except(keep: &HashSet<std::ffi::OsString>) -> usize {
    prune_orphans_keeping(&crate::store::app_dir().join("checkpoints"), keep)
}

/// The shadow repo names `sessions` use.
pub fn shadow_names<'a>(sessions: impl Iterator<Item = &'a crate::model::Session>) -> HashSet<std::ffi::OsString> {
    sessions.flat_map(folders_of).filter_map(|f| shadow_dir(&f).file_name().map(|n| n.to_owned())).collect()
}

#[cfg(test)]
fn prune_orphans_in<'a>(root: &Path, sessions: impl Iterator<Item = &'a crate::model::Session>) -> usize {
    prune_orphans_keeping(root, &shadow_names(sessions))
}

fn prune_orphans_keeping(root: &Path, keep: &HashSet<std::ffi::OsString>) -> usize {
    let Ok(entries) = std::fs::read_dir(root) else {
        return 0;
    };
    // listed first: a repo a new session starts meanwhile isn't in the list
    let listed: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    let mut gone = 0;
    for p in listed {
        let used = p.file_name().is_some_and(|n| keep.contains(n));
        if p.is_dir() && !used && std::fs::remove_dir_all(&p).is_ok() {
            gone += 1;
        }
    }
    gone
}

/// Fewer refs than this and a repo isn't worth a gc pass.
pub const PRUNE_MIN_REFS: usize = 50;
/// An unreferenced checkpoint younger than this stays: a running turn's
/// `pre` (or an undo preview's probe) is in no saved TurnMeta yet.
pub const PRUNE_GRACE: Duration = Duration::from_secs(24 * 3600);
/// Loose objects younger than this survive gc: a snapshot running at the
/// same moment has written its blobs / tree / commit but not its ref yet.
const PRUNE_OBJECTS_EXPIRE: &str = "2.hours.ago";
/// A launch prunes at most this many repos, within this time.
const PRUNE_MAX_REPOS: usize = 64;
const PRUNE_BUDGET: Duration = Duration::from_secs(600);
const GC_TIMEOUT: Duration = Duration::from_secs(120);

/// Every checkpoint commit a session still points at (each turn's pre/post,
/// its extra folders' too). Commit ids are hashes, so one set serves every
/// repo — a forked session's copied turns share their ids with the original.
pub fn referenced_commits<'a>(sessions: impl Iterator<Item = &'a crate::model::Session>) -> HashSet<String> {
    let mut out = HashSet::new();
    for s in sessions {
        out.extend(s.messages.digest().commits.iter().cloned());
    }
    out
}

/// Launch-time pruning inside the shadow repos still in use (after
/// `prune_orphans`): refs no session references and older than
/// `PRUNE_GRACE` go, then gc drops what only they kept. Returns refs deleted.
pub fn prune_refs(keep: &HashSet<String>) -> usize {
    let Ok(entries) = std::fs::read_dir(crate::store::app_dir().join("checkpoints")) else {
        return 0;
    };
    if !available() {
        return 0;
    }
    let cutoff = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs().saturating_sub(PRUNE_GRACE.as_secs()))
        .unwrap_or(0);
    let started = Instant::now();
    let mut total = 0;
    for p in entries.flatten().map(|e| e.path()).take(PRUNE_MAX_REPOS) {
        if started.elapsed() > PRUNE_BUDGET {
            break;
        }
        // a failure (git busy, a lock held by a running snapshot) only
        // skips this repo until the next launch
        total += prune_refs_in(&p, keep, cutoff, PRUNE_MIN_REFS, PRUNE_OBJECTS_EXPIRE).unwrap_or(0);
    }
    total
}

/// git on a shadow repo alone — no work tree (`core.bare=true` for this
/// call, so nothing reads the cwd as one), no hooks, no user config.
fn repo_cmd(dir: &Path, args: &[&str]) -> Command {
    let mut c = Command::new(git_program());
    crate::engine::no_console_window_std(&mut c);
    c.args(["-c", "core.bare=true", "-c", "core.fsmonitor=false", "-c", "gc.autoDetach=false"])
        .args(args)
        .current_dir(dir)
        .env("GIT_DIR", dir)
        // the snapshot index's objects count as reachable to gc
        .env("GIT_INDEX_FILE", dir.join("renviel-index"))
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_CONFIG_PARAMETERS")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null());
    c
}

/// Runs `c` with output discarded and a hard time cap; true on success.
fn run_capped(mut c: Command, cap: Duration) -> bool {
    let Ok(mut child) = c.stdout(Stdio::null()).stderr(Stdio::null()).spawn() else {
        return false;
    };
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(s)) => return s.success(),
            Ok(None) if start.elapsed() > cap => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(25)),
            Err(_) => return false,
        }
    }
}

/// The core of `prune_refs` for one repo: deletes each `refs/renviel/*`
/// whose commit isn't in `keep` and was made before `cutoff` (unix secs),
/// then expires reflogs and gcs with `prune_expire`. Nothing happens below
/// `min_refs` refs. Only refs are ever deleted, so a commit any session
/// references stays reachable whatever else fails. None = git failed.
fn prune_refs_in(dir: &Path, keep: &HashSet<String>, cutoff: u64, min_refs: usize, prune_expire: &str) -> Option<usize> {
    // only a shadow repo of ours (`workdir` is written at init)
    if !dir.join("HEAD").is_file() || !dir.join("workdir").is_file() {
        return None;
    }
    let o = repo_cmd(dir, &["for-each-ref", "--format=%(refname) %(objectname) %(committerdate:unix)", "refs/renviel/"])
        .output()
        .ok()?;
    if !o.status.success() {
        return None;
    }
    let list = String::from_utf8_lossy(&o.stdout).into_owned();
    let refs: Vec<(&str, &str, u64)> = list
        .lines()
        .filter_map(|l| {
            let mut it = l.split(' ');
            let (name, oid, date) = (it.next()?, it.next()?, it.next()?);
            Some((name, oid, date.parse().ok()?))
        })
        .collect();
    if refs.len() < min_refs {
        return Some(0);
    }
    let gone: Vec<&(&str, &str, u64)> =
        refs.iter().filter(|(_, oid, date)| *date < cutoff && !keep.contains(*oid)).collect();
    if gone.is_empty() {
        return Some(0);
    }
    // one transaction; `delete <ref> <old>` refuses a ref that moved meanwhile
    let mut input = String::new();
    for (name, oid, _) in &gone {
        input.push_str(&format!("delete {name} {oid}\n"));
    }
    let mut child = repo_cmd(dir, &["update-ref", "--no-deref", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    {
        use std::io::Write;
        let mut stdin = child.stdin.take()?;
        if stdin.write_all(input.as_bytes()).is_err() {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
    }
    if !child.wait().ok()?.success() {
        return None;
    }
    if dir.join("logs").exists() {
        run_capped(repo_cmd(dir, &["reflog", "expire", "--expire=now", "--all"]), GC_TIMEOUT);
    }
    let expire = format!("--prune={prune_expire}");
    run_capped(repo_cmd(dir, &["gc", "--quiet", &expire]), GC_TIMEOUT);
    Some(gone.len())
}

impl Shadow {
    /// The folder's shadow repo, made on the first snapshot, set to keep files
    /// byte for byte (`exact`) or as checkpoints up to 0.0.64 did.
    fn open(workdir: &Path, exact: bool) -> Option<Shadow> {
        if !available() || !workdir.is_dir() {
            return None;
        }
        let dir = shadow_dir(workdir);
        let sh = Shadow { dir: dir.clone(), work: workdir.to_path_buf() };
        if disabled_in(&dir) {
            return None;
        }
        if !dir.join("HEAD").exists() {
            std::fs::create_dir_all(&dir).ok()?;
            // plain init: GIT_WORK_TREE is rejected together with --bare
            let mut init = Command::new(git_program());
            crate::engine::no_console_window_std(&mut init);
            init.args(["init", "--bare", "--quiet"])
                .arg(&dir)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .ok()
                .filter(|s| s.success())?;
            for (k, v) in [
                ("core.bare", "false"),
                ("core.autocrlf", "false"),
                ("core.quotepath", "false"),
                ("core.fsmonitor", "false"),
                ("gc.auto", "256"),
            ] {
                sh.git(&["config", k, v]);
            }
            let _ = std::fs::create_dir_all(dir.join("info"));
            let _ = std::fs::write(dir.join("info").join("exclude"), DEFAULT_EXCLUDES);
            let _ = std::fs::write(dir.join("workdir"), workdir.to_string_lossy().as_bytes());
        }
        // where it can't be written, snapshots go on as they were, unmarked
        sh.keep_bytes(exact);
        Some(sh)
    }

    /// Bytes in, bytes out (`exact`): with the project's `* text=auto` git
    /// stored a file with LF endings and an undo wrote the system's, so on
    /// Windows undoing a turn turned an LF file into CRLF (on macOS a CRLF one
    /// into LF). `info/attributes` outranks every .gitattributes. A checkpoint
    /// taken before that (no `BYTES_TAG`) holds what git had normalized: it is
    /// compared and restored without the file, so git turns it back. The index
    /// goes with every change of it: git doesn't read a file again whose size
    /// and time it knows. `repo_lock` held. False when it couldn't be changed.
    fn keep_bytes(&self, exact: bool) -> bool {
        let attributes = self.dir.join("info").join("attributes");
        if self.keeps_bytes() == exact {
            return true;
        }
        let changed = if exact {
            let _ = std::fs::create_dir_all(self.dir.join("info"));
            std::fs::write(&attributes, ATTRIBUTES).is_ok()
        } else {
            std::fs::remove_file(&attributes).is_ok()
        };
        if changed {
            let _ = std::fs::remove_file(self.dir.join("renviel-index"));
        }
        changed
    }

    fn keeps_bytes(&self) -> bool {
        std::fs::read(self.dir.join("info").join("attributes")).ok().as_deref() == Some(ATTRIBUTES.as_bytes())
    }

    /// Does checkpoint `id` hold the files' very bytes (`BYTES_TAG`)?
    fn is_exact(&self, id: &str) -> bool {
        self.message(id).is_some_and(|m| m.lines().any(|l| l == BYTES_TAG))
    }

    /// The shadow repo `workdir` already has — never creates one, so
    /// checking an old turn against a folder doesn't litter it.
    fn existing(workdir: &Path) -> Option<Shadow> {
        if !available() || !workdir.is_dir() {
            return None;
        }
        let dir = shadow_dir(workdir);
        dir.join("HEAD")
            .exists()
            .then(|| Shadow { dir, work: workdir.to_path_buf() })
    }

    fn cmd(&self, args: &[&str]) -> Command {
        let mut c = Command::new(git_program());
        crate::engine::no_console_window_std(&mut c);
        // A nested repo inside the work tree keeps its OWN config, which git
        // reads when it looks inside it: `core.fsmonitor` there is a command
        // that would run outside every agent sandbox. -c wins over it.
        // `core.createObject=rename`: git's default writes each new object
        // to a temp file, hard-links it and unlinks the temp, ~0.55 ms of
        // kernel time per object on APFS. Measured 2026-12-09
        // (`snapshot_timing`, 3 runs each): a cold snapshot of 3,000 small
        // files 1.85-2.2 s → 0.8-1.1 s, of this repository (976 files)
        // 0.9-0.97 s → 0.52-0.67 s. Overwriting an identical content-addressed
        // object in this private repo is harmless; as a -c it reaches the
        // shadow repos that already exist too.
        // `core.longpaths`: Windows paths past 260 characters
        c.args(["-c", "core.fsmonitor=false", "-c", "diff.ignoreSubmodules=all", "-c", "core.createObject=rename", "-c", "core.longpaths=true"])
            .args(args)
            .current_dir(&self.work)
            .env("GIT_DIR", &self.dir)
            .env("GIT_WORK_TREE", &self.work)
            .env("GIT_INDEX_FILE", self.dir.join("renviel-index"))
            // paths are file names, never globs: `checkout <pre> -- a[x].ts`
            // must not also restore `ax.ts`
            .env("GIT_LITERAL_PATHSPECS", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_AUTHOR_NAME", "Renviel")
            .env("GIT_AUTHOR_EMAIL", "checkpoint@renviel.local")
            .env("GIT_COMMITTER_NAME", "Renviel")
            .env("GIT_COMMITTER_EMAIL", "checkpoint@renviel.local")
            // never read the user's global excludes/attributes for our index
            .env_remove("GIT_CONFIG_PARAMETERS")
            .stdin(Stdio::null());
        c
    }

    fn git(&self, args: &[&str]) -> Option<std::process::Output> {
        // capped like gitops' calls: a diff of a huge file was read whole
        crate::gitops::output_capped(&mut self.cmd(args), crate::gitops::MAX_OUTPUT)
    }

    fn git_ok(&self, args: &[&str]) -> Option<String> {
        self.git_raw(args).map(|s| s.trim().to_string())
    }

    /// stdout of a successful run, untrimmed (`-z` output: a path may
    /// start or end with whitespace)
    fn git_raw(&self, args: &[&str]) -> Option<String> {
        let o = self.git(args)?;
        o.status
            .success()
            .then(|| String::from_utf8_lossy(&o.stdout).into_owned())
    }

    /// An embedded repository is indexed as a bare commit pointer (mode
    /// 160000); on the NEXT `add -A` git would open that repo to compare it.
    /// A folder an agent planted must never be opened, so no pointer stays.
    /// False when a pointer could not be taken out — the snapshot must not
    /// keep one.
    fn drop_gitlinks(&self) -> bool {
        let Some(list) = self.git_raw(&["ls-files", "-s", "-z"]) else { return false };
        let mut ok = true;
        for rec in list.split('\0') {
            if let Some(rest) = rec.strip_prefix("160000 ") {
                if let Some((_, path)) = rest.split_once('\t') {
                    ok &= self
                        .git(&["update-index", "--force-remove", "--", path])
                        .is_some_and(|o| o.status.success());
                }
            }
        }
        ok
    }

    fn has_commit(&self, id: &str) -> bool {
        self.git(&["cat-file", "-e", &format!("{id}^{{commit}}")])
            .is_some_and(|o| o.status.success())
    }

    /// The real folder a checkpoint was taken of (`ROOT_TAG` in its
    /// message): None when there is no such commit, Some(None) for one taken
    /// before checkpoints recorded it.
    fn commit_root(&self, id: &str) -> Option<Option<String>> {
        Some(self.message(id)?.lines().find_map(|l| l.strip_prefix(ROOT_TAG)).map(|s| s.trim().to_string()))
    }

    /// A checkpoint's message, None when there is no such commit.
    fn message(&self, id: &str) -> Option<String> {
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        let raw = self.git_raw(&["cat-file", "commit", id])?;
        Some(raw.split_once("\n\n").map(|(_, m)| m).unwrap_or("").to_string())
    }

    /// `git add -A` with a hard timeout — a huge unignored tree must not
    /// stall the turn; it switches new checkpoints off for this workdir for a
    /// while instead (`DISABLED_FOR`). True only when git really updated the
    /// index: exit 0, or 1 = `--ignore-errors` skipped some files it could not
    /// read (the rest is in). Anything else (128: the index lock is held, a
    /// killed child, no git) is a failure — the old code took every exit for
    /// success and went on to record the index as it was.
    fn add_all(&self, cap: Duration) -> bool {
        let mut child = match self
            .cmd(&["add", "-A", "--ignore-errors", "--", "."])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            Ok(c) => c,
            Err(_) => return false,
        };
        let start = Instant::now();
        // looked at every 1 ms while it is young, then less and less often
        // (at most every 25 ms): a fixed 25 ms sleep cost the turn's start up
        // to 25 ms after a 6 ms `add`
        let mut nap = Duration::from_millis(1);
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return add_succeeded(status.code()),
                Ok(None) if start.elapsed() > cap => {
                    let _ = child.kill();
                    let _ = child.wait();
                    // git died holding the index lock: nobody else is in this
                    // repo (the caller holds `repo_lock`), so it is ours to remove
                    let _ = std::fs::remove_file(self.dir.join(INDEX_LOCK));
                    let _ = std::fs::write(self.dir.join(DISABLED_MARKER), "snapshot timed out\n");
                    return false;
                }
                Ok(None) => {
                    std::thread::sleep(nap);
                    if start.elapsed() > ADD_POLL_FAST {
                        nap = (nap * 2).min(ADD_POLL_MAX);
                    }
                }
                Err(_) => return false,
            }
        }
    }

    /// A lock a crashed or killed git left behind would fail every later
    /// `add` and `write-tree` until somebody deleted it. Only called with
    /// `repo_lock` held, and only for one older than any live `add` can be.
    fn clear_stale_index_lock(&self) {
        let lock = self.dir.join(INDEX_LOCK);
        let old = std::fs::metadata(&lock)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > STALE_INDEX_LOCK);
        if old {
            let _ = std::fs::remove_file(lock);
        }
    }
}

/// `git add -A --ignore-errors` exit code → did it update the index.
fn add_succeeded(code: Option<i32>) -> bool {
    matches!(code, Some(0) | Some(1))
}

/// Snapshot the whole work tree; returns the checkpoint commit id.
/// Blocking — call from `spawn_blocking`.
pub fn snapshot(workdir: &Path) -> Option<String> {
    snapshot_within(workdir, SNAPSHOT_TIMEOUT, true)
}

fn snapshot_within(workdir: &Path, cap: Duration, exact: bool) -> Option<String> {
    if !available() || !workdir.is_dir() {
        return None;
    }
    // one snapshot (or restore) at a time per repo: they all share one index.
    // Taken before `open`, which creates a missing repo (two first snapshots
    // of a folder would both `git init` it) and reads the disabled marker —
    // one that timed out while this one waited counts.
    let lock = repo_lock(&shadow_dir(workdir));
    let _held = lock.lock().unwrap_or_else(|e| e.into_inner());
    let sh = Shadow::open(workdir, exact)?;
    sh.clear_stale_index_lock();
    if !sh.add_all(cap) {
        return None;
    }
    if !sh.drop_gitlinks() {
        return None;
    }
    let tree = sh.git_ok(&["write-tree"])?;
    // which real folder this is: a restore must land in the same one
    // (`real_root`), not wherever the path leads by then
    let mut msg = "renviel checkpoint\n".to_string();
    if let Some(id) = root_id(workdir) {
        msg.push_str(&format!("\n{ROOT_TAG}{id}"));
    }
    if sh.keeps_bytes() {
        msg.push_str(&format!("\n{BYTES_TAG}"));
    }
    let commit = sh.git_ok(&["commit-tree", &tree, "-m", &msg])?;
    // a ref per checkpoint so gc never prunes one a turn still points at
    sh.git(&["update-ref", &format!("refs/renviel/{commit}"), &commit]);
    Some(commit)
}

/// `git diff -z --name-status` + `-z --numstat` output → one row per file.
/// NUL-separated because the line format C-quotes any path holding `"`,
/// `\` or a control character even with core.quotepath=false — a quoted
/// name matched nothing on checkout, so undo failed or skipped the file.
fn parse_diff_z(status: &str, nums: &str) -> Vec<FileStat> {
    let mut out: Vec<FileStat> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    // --no-renames: every record is `<status>\0<path>\0`
    let mut it = status.split('\0');
    while let (Some(st), Some(path)) = (it.next(), it.next()) {
        if st.is_empty() || path.is_empty() {
            break;
        }
        at.insert(path.to_string(), out.len());
        out.push(FileStat {
            path: path.to_string(),
            status: st.chars().next().unwrap_or('M').to_string(),
            added: 0,
            removed: 0,
        });
    }
    // `<added>\t<removed>\t<path>\0`
    for rec in nums.split('\0') {
        let mut parts = rec.splitn(3, '\t');
        let (Some(a), Some(r), Some(path)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        if let Some(&i) = at.get(path) {
            // binary files report "-"
            out[i].added = a.parse().unwrap_or(0);
            out[i].removed = r.parse().unwrap_or(0);
        }
    }
    out
}

/// Every file that differs between two checkpoints — uncapped. None when
/// git couldn't produce the diff: undo must not take that for "nothing".
pub fn diff_files(workdir: &Path, pre: &str, post: &str) -> Option<Vec<FileStat>> {
    // a read of what is recorded: never the disabled marker's business
    let sh = Shadow::existing(workdir)?;
    if pre == post {
        return Some(Vec::new());
    }
    let status = sh.git_raw(&["diff", "-z", "--name-status", "--no-renames", pre, post])?;
    let nums = sh
        .git_raw(&["diff", "-z", "--numstat", "--no-renames", pre, post])
        .unwrap_or_default();
    Some(parse_diff_z(&status, &nums))
}

/// Files that differ between two checkpoints (all of them — the turn
/// summary keeps the first `MAX_FILES`).
pub fn changed_files(workdir: &Path, pre: &str, post: &str) -> Vec<FileStat> {
    diff_files(workdir, pre, post).unwrap_or_default()
}

/// Are `commits` this folder's checkpoints? The session's folder can change
/// after a turn ran (folder badge); its commits then live in the OLD
/// folder's shadow repo, and replaying its file list here would delete
/// same-named files of another project. Turns from before TurnMeta recorded
/// its folder have only this check. Enough for the read-only diff views
/// (`git diff pre post` inside the shadow repo touches no work tree); a
/// restore also needs `verify_restore`.
pub fn verify(workdir: &Path, commits: &[&str]) -> Result<(), String> {
    verified(workdir, commits).map(drop)
}

/// `verify`, then: a restore of checkpoint `pre` would write into the folder
/// it was taken of (`real_root`), not into wherever the path leads by now.
/// For the paths that write (undo, rewind, multi-folder undo); `revert`
/// checks it again under the repo lock.
pub fn verify_restore(workdir: &Path, commits: &[&str], pre: &str) -> Result<(), String> {
    real_root(&verified(workdir, commits)?, pre).map(drop)
}

fn verified(workdir: &Path, commits: &[&str]) -> Result<Shadow, String> {
    let missing = || {
        format!(
            "this turn's checkpoint isn't in {} (the session's folder may have changed since the turn ran)",
            workdir.display()
        )
    };
    let sh = Shadow::existing(workdir).ok_or_else(missing)?;
    // the repo is keyed by a hash of the path — make sure it is this folder's
    if let Ok(recorded) = std::fs::read_to_string(sh.dir.join("workdir")) {
        if recorded != workdir.to_string_lossy() {
            return Err(missing());
        }
    }
    if !commits.iter().all(|c| sh.has_commit(c)) {
        return Err(missing());
    }
    Ok(sh)
}

/// Marks the line of a checkpoint's message naming the real folder it was
/// taken of (`root_id`).
const ROOT_TAG: &str = "renviel-root: ";

/// The line of a checkpoint's message saying it holds the files byte for byte
/// (`Shadow::keep_bytes`). Those up to 0.0.64 don't have it.
const BYTES_TAG: &str = "renviel-bytes: 1";

/// A folder's identity: a hash of its canonical path (no link in it). The
/// shadow repo is keyed by the path as typed, and a folder an agent can
/// rename (its parent is writable to it) can be swapped for a link to
/// somewhere else between a turn and its undo.
fn root_id(workdir: &Path) -> Option<String> {
    Some(id_of(&crate::plain_path(&std::fs::canonicalize(workdir).ok()?)))
}

/// `root_id` of an already canonical (plain) path.
fn id_of(real: &Path) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(real.to_string_lossy().as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect()
}

/// The real folder a restore of checkpoint `commit` writes into: where the
/// shadow repo's path leads now, once that is the folder the checkpoint was
/// taken of (`ROOT_TAG`). A checkpoint from before 2026-12-02, or one taken
/// where the path could not be resolved, does not say; then the path itself
/// must not be a link (a folder swapped for one).
fn real_root(sh: &Shadow, commit: &str) -> Result<PathBuf, String> {
    let tag = sh
        .commit_root(commit)
        .ok_or_else(|| format!("this turn's checkpoint isn't in {}", sh.work.display()))?;
    let is_plain_dir = std::fs::symlink_metadata(&sh.work).is_ok_and(|m| m.is_dir());
    pick_root(&sh.work, tag.as_deref(), std::fs::canonicalize(&sh.work).map(|p| crate::plain_path(&p)), is_plain_dir)
}

/// `real_root`'s decision. `canonical` is where `work` leads now (resolved
/// once: git and the deletes then use it, not `work`), `is_plain_dir` that
/// `work` itself is a folder and not a link.
fn pick_root(work: &Path, tag: Option<&str>, canonical: std::io::Result<PathBuf>, is_plain_dir: bool) -> Result<PathBuf, String> {
    let moved = || {
        format!(
            "{} is not the folder this turn ran in any more (it was moved or replaced by a link)",
            work.display()
        )
    };
    match (tag, canonical) {
        (Some(id), Ok(real)) if id_of(&real) == id && real.is_dir() => Ok(real),
        (Some(_), Ok(_)) => Err(moved()),
        // it resolved when the checkpoint was taken: gone since, or unreadable
        (Some(_), Err(e)) => Err(format!("couldn't resolve {} ({e}), so nothing was restored", work.display())),
        (None, _) if !is_plain_dir => Err(moved()),
        (None, Ok(real)) => Ok(real),
        // a volume where canonicalize fails (some Windows RAM / virtual /
        // network drives): the path as it is, as before 2026-12-02. git
        // restores there; `nofollow` walks that path by handle from its top
        // and refuses a link anywhere on it, and reads when a created file
        // was made through that same walk (`made_before`), so a file that
        // was there before the turn is kept there as anywhere else (on
        // Windows until 2026-12-02 these deletes were skipped)
        (None, Err(_)) => Ok(work.to_path_buf()),
    }
}

/// Unified diff of one file between two checkpoints (capped).
pub fn file_diff(workdir: &Path, pre: &str, post: &str, path: &str) -> Option<String> {
    let mut s = raw_file_diff(workdir, pre, post, path, "-U3")?;
    if s.len() > MAX_DIFF_BYTES {
        let mut cut = MAX_DIFF_BYTES;
        while !s.is_char_boundary(cut) {
            cut -= 1;
        }
        s.truncate(cut);
        s.push_str("\n… (diff truncated)\n");
    }
    Some(s)
}

/// As [`file_diff`], with every unchanged line of the file around the changes:
/// the "All diffs" page folds them and opens a stretch on a click. A file too
/// long for one diff answers with the usual three lines around each change.
pub fn whole_file_diff(workdir: &Path, pre: &str, post: &str, path: &str) -> Option<String> {
    match raw_file_diff(workdir, pre, post, path, WHOLE_FILE) {
        Some(s) if s.len() <= MAX_DIFF_BYTES => Some(s),
        _ => file_diff(workdir, pre, post, path),
    }
}

fn raw_file_diff(workdir: &Path, pre: &str, post: &str, path: &str, context: &str) -> Option<String> {
    let sh = Shadow::existing(workdir)?;
    let o = sh.git(&["diff", "--no-color", "--no-renames", context, pre, post, "--", path])?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).to_string())
}

/// Of `files` (changed by the turn), those edited again since `post` —
/// undoing the turn would overwrite that later work. Uncapped: a capped
/// list hid later edits on big turns and undo overwrote them silently.
/// None = unknown: it takes a snapshot of the folder as it is now, and when
/// that fails (disabled, slow, git busy) an empty list would read as "nothing
/// was edited since" — the confirmation says it couldn't check instead.
pub fn changed_since(workdir: &Path, post: &str, files: &[FileStat]) -> Option<Vec<String>> {
    // stored the way `post` was, or every CRLF file would read as edited
    let exact = Shadow::existing(workdir)?.is_exact(post);
    let now = snapshot_within(workdir, SNAPSHOT_TIMEOUT, exact)?;
    let later: HashSet<String> = diff_files(workdir, post, &now)?
        .into_iter()
        .map(|f| f.path)
        .collect();
    Some(
        files
            .iter()
            .filter(|f| later.contains(&f.path))
            .map(|f| f.path.clone())
            .collect(),
    )
}

/// A git path that stays inside the workdir: plain components only. The
/// old substring test for ".." also refused names like `v1..2.txt`, which
/// undo then silently left behind.
fn is_inside(path: &str) -> bool {
    !path.is_empty() && Path::new(path).components().all(|c| matches!(c, Component::Normal(_)))
}

/// The modes the files of a restore have right now, before git rewrites them.
/// Regular files only, reached through no link (`nofollow`: a folder on the
/// way may be swapped for one while git runs).
#[cfg(unix)]
fn modes_before(root: &Path, paths: &[&str]) -> Vec<(PathBuf, u32)> {
    paths
        .iter()
        .filter(|p| is_inside(p))
        .filter_map(|p| crate::nofollow::mode_under(root, Path::new(p)).map(|m| (PathBuf::from(p), m)))
        .collect()
}

/// `git checkout` unlinks a file and creates it again with 0666 / 0777 minus
/// the umask — the index keeps only the executable bit — so a 0600 file came
/// back 0644. The mode the file had when the restore began goes back on it;
/// the executable bit stays as git just set it from the checkpoint (that IS
/// what is being restored), so a turn's `chmod +x` still goes.
#[cfg(unix)]
fn reapply_modes(root: &Path, modes: &[(PathBuf, u32)]) {
    for (p, before) in modes {
        let Some(now) = crate::nofollow::mode_under(root, p) else { continue };
        let mut want = before & !0o111;
        if now & 0o100 != 0 {
            // executable: x wherever there is r, as git writes it
            want |= (before & 0o444) >> 2;
        }
        if want != now {
            let _ = crate::nofollow::chmod_under(root, p, want);
        }
    }
}

/// Of the rows Undo would delete (status A: in `post`, not in `pre`), those
/// the turn did not create. A row only says "not in the `pre` snapshot", and
/// a snapshot leaves out what git could not or would not add — a file the
/// turn's edit of a `.gitignore` stopped ignoring, one unreadable at that
/// moment, one inside a repository whose `.git` went. Such a file was on disk
/// all along, so deleting it for "created by this turn" destroyed the person's
/// own work. A file the turn created was made after the checkpoint was taken;
/// one made before that second was there already and is left alone. Unix
/// reads the change time (inode: a new file, a rename, a link), Windows the
/// creation time (it has no change time; until 2026-10-22 every A row was
/// deleted there). Whole seconds on both sides, so a file made within the
/// checkpoint's own second still goes.
pub fn predating(workdir: &Path, pre: &str, files: &[FileStat]) -> Vec<String> {
    // a folder that is not the turn's any more: its undo refuses anyway
    let Some(sh) = Shadow::existing(workdir).and_then(|sh| {
        let root = real_root(&sh, pre).ok()?;
        Some(Shadow { dir: sh.dir, work: root })
    }) else {
        return Vec::new();
    };
    predating_in(&sh, pre, files)
}

/// `predating` in the shadow repo `sh`, whose `work` is the verified real
/// folder (`real_root`).
fn predating_in(sh: &Shadow, pre: &str, files: &[FileStat]) -> Vec<String> {
    let workdir = sh.work.as_path();
    let added: Vec<&FileStat> = files.iter().filter(|f| f.status == "A" && is_inside(&f.path)).collect();
    if added.is_empty() {
        return Vec::new();
    }
    // unknown time = nothing spared (the restore before this point would
    // have failed on a commit git can't read, so this isn't a real case)
    let Some(taken) = sh.git_ok(&["show", "-s", "--format=%ct", pre]).and_then(|t| t.parse::<i64>().ok()) else {
        return Vec::new();
    };
    let spared: Vec<String> = added
        .into_iter()
        .filter(|f| made_before(workdir, &f.path, taken))
        .map(|f| f.path.clone())
        .collect();
    // a rename keeps a file's creation time on Windows (on Unix it moves the
    // change time, so a move never reads as older there): one holding exactly
    // what a file the turn deleted held is the turn's own move, and goes (the
    // content comes back under its old name)
    let deleted: Vec<&str> = files.iter().filter(|f| f.status == "D" && is_inside(&f.path)).map(|f| f.path.as_str()).collect();
    if !cfg!(windows) || spared.is_empty() || deleted.is_empty() {
        return spared;
    }
    let moved = moved_by_turn(sh, pre, &deleted, &spared);
    spared.into_iter().filter(|p| !moved.contains(p)).collect()
}

/// Of `candidates` (files now on disk), those whose content is the `pre`
/// content of one of `deleted`: a move the turn made. An empty file is
/// nobody's move (any two are alike).
#[cfg_attr(not(windows), allow(dead_code))]
fn moved_by_turn(sh: &Shadow, pre: &str, deleted: &[&str], candidates: &[String]) -> HashSet<String> {
    const EMPTY_BLOB: &str = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
    let mut gone_blobs: HashSet<String> = HashSet::new();
    // `ls-tree -z` → "<mode> blob <id>\t<path>\0"; in batches (a command line has a limit)
    for chunk in deleted.chunks(100) {
        let mut args = vec!["ls-tree", "-z", pre, "--"];
        args.extend_from_slice(chunk);
        let Some(out) = sh.git_raw(&args) else { continue };
        for rec in out.split('\0') {
            let mut parts = rec.split_whitespace();
            if let (Some(_mode), Some("blob"), Some(id)) = (parts.next(), parts.next(), parts.next()) {
                if id != EMPTY_BLOB {
                    gone_blobs.insert(id.to_string());
                }
            }
        }
    }
    if gone_blobs.is_empty() {
        return HashSet::new();
    }
    // the id `add` would give the file now (the same attributes apply)
    candidates
        .iter()
        .filter(|p| sh.git_ok(&["hash-object", "--", p.as_str()]).is_some_and(|id| gone_blobs.contains(&id)))
        .cloned()
        .collect()
}

/// The entry at `rel` (not a folder) was made before `taken` (Unix
/// seconds): `predating`'s test. Read through the same handle walk as the
/// deletes (`nofollow::made_under`: the inode change time on Unix, the
/// creation time on Windows), so it never depends on resolving a path by
/// name (a volume where canonicalize fails, a folder on the way swapped for
/// a link: neither makes a file read as made by the turn by mistake any more
/// than the walk would delete it; a link on the way reads as unknown, and the
/// walk deletes nothing there either).
fn made_before(root: &Path, rel: &str, taken: i64) -> bool {
    crate::nofollow::made_under(root, Path::new(rel)).is_some_and(|t| t < taken)
}

/// Restore the turn's files to their `pre` state: modified/deleted files
/// come back from `pre`, files the turn created are removed. Only the
/// turn's own files are touched (and of those it created, only the ones it
/// really created: `predating`). Returns the paths it restored.
pub fn revert(workdir: &Path, pre: &str, files: &[FileStat]) -> Result<Vec<String>, String> {
    // restoring what is recorded works while new snapshots are switched off
    let sh = Shadow::existing(workdir).ok_or("checkpoints are unavailable for this folder")?;
    // `checkout` rewrites entries of the shared index: not alongside a snapshot
    let lock = repo_lock(&sh.dir);
    let _held = lock.lock().unwrap_or_else(|e| e.into_inner());
    // the folder the checkpoint was taken of, by its real path: git and every
    // delete below work there, not wherever `workdir` leads by now
    let root = real_root(&sh, pre)?;
    let sh = Shadow { dir: sh.dir, work: root };
    let root = sh.work.as_path();
    // written back the way `pre` stored them; the next snapshot sets it again
    if !sh.keep_bytes(sh.is_exact(pre)) {
        return Err(format!("couldn't write in {}, so nothing was restored", sh.dir.display()));
    }
    let mut done = Vec::new();
    let restore: Vec<&str> = files
        .iter()
        .filter(|f| f.status != "A")
        .map(|f| f.path.as_str())
        .collect();
    for chunk in restore.chunks(100) {
        #[cfg(unix)]
        let modes = modes_before(root, chunk);
        let mut args = vec!["checkout", pre, "--"];
        args.extend(chunk.iter().copied());
        let o = sh.git(&args).ok_or("git failed to run")?;
        #[cfg(unix)]
        reapply_modes(root, &modes);
        if !o.status.success() {
            return Err(String::from_utf8_lossy(&o.stderr).trim().to_string());
        }
        done.extend(chunk.iter().map(|s| s.to_string()));
    }
    // files that were there before the turn, only absent from `pre` (see
    // `predating`): not the turn's to delete
    let before_turn: HashSet<String> = predating_in(&sh, pre, files).into_iter().collect();
    for f in files.iter().filter(|f| f.status == "A") {
        // only paths inside the workdir — the path came from git, but be safe
        if !is_inside(&f.path) || before_turn.contains(&f.path) {
            continue;
        }
        // a folder on the way may have been swapped for a link since the
        // snapshot, or is swapped while this runs: `nofollow` walks from the
        // real folder by handle and never passes a link (a created symlink
        // goes as the link itself)
        if crate::nofollow::remove_under(root, Path::new(&f.path)).map_err(|e| format!("{}: {e}", f.path))? {
            done.push(f.path.clone());
        }
    }
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Git installed while Renviel runs counts at the next question; once found,
    /// it isn't looked for again.
    #[test]
    fn only_a_found_git_is_remembered() {
        let known = AtomicBool::new(false);
        assert!(!once_true(&known, || false));
        assert!(once_true(&known, || true), "asked again after a no");
        assert!(once_true(&known, || panic!("not asked again after a yes")));
    }

    /// "All diffs" folds the unchanged lines itself, so its diff holds them
    /// all; a file too long for one diff comes with three lines of context.
    #[test]
    fn a_whole_file_diff_holds_every_unchanged_line_unless_the_file_is_too_long() {
        if !available() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("renviel-ckpt-whole-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let text = |n: usize, changed: &str| (1..=n).map(|i| if i == 20 { format!("{changed}\n") } else { format!("line {i}\n") }).collect::<String>();
        std::fs::write(dir.join("a.txt"), text(40, "old")).unwrap();
        std::fs::write(dir.join("long.txt"), text(40_000, "old")).unwrap();
        let pre = snapshot(&dir).expect("pre snapshot");
        std::fs::write(dir.join("a.txt"), text(40, "new")).unwrap();
        std::fs::write(dir.join("long.txt"), text(40_000, "new")).unwrap();
        let post = snapshot(&dir).expect("post snapshot");

        let short = file_diff(&dir, &pre, &post, "a.txt").unwrap();
        assert!(short.contains("+new") && !short.contains(" line 1\n") && !short.contains(" line 40\n"));
        let whole = whole_file_diff(&dir, &pre, &post, "a.txt").unwrap();
        assert!(whole.contains("+new") && whole.contains(" line 1\n") && whole.contains(" line 40\n"));
        assert_eq!(whole.matches("\n@@ ").count(), 1);
        let long = whole_file_diff(&dir, &pre, &post, "long.txt").unwrap();
        assert!(long.len() < 1_000 && long.contains("+new"), "{}", long.len());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn snapshot_diff_and_revert_roundtrip() {
        if !available() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("renviel-ckpt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/a.txt"), "one\ntwo\n").unwrap();
        std::fs::write(dir.join("keep.txt"), "keep\n").unwrap();
        std::fs::create_dir_all(dir.join("node_modules/x")).unwrap();
        std::fs::write(dir.join("node_modules/x/big.js"), "ignored").unwrap();

        let pre = snapshot(&dir).expect("pre snapshot");
        std::fs::write(dir.join("src/a.txt"), "one\nTWO\nthree\n").unwrap();
        std::fs::write(dir.join("new.txt"), "fresh\n").unwrap();
        std::fs::remove_file(dir.join("keep.txt")).unwrap();
        let post = snapshot(&dir).expect("post snapshot");

        let files = changed_files(&dir, &pre, &post);
        let find = |p: &str| files.iter().find(|f| f.path == p).cloned();
        assert_eq!(find("src/a.txt").unwrap().status, "M");
        assert_eq!(find("src/a.txt").unwrap().added, 2);
        assert_eq!(find("new.txt").unwrap().status, "A");
        assert_eq!(find("keep.txt").unwrap().status, "D");
        assert!(files.iter().all(|f| !f.path.starts_with("node_modules")));
        assert!(file_diff(&dir, &pre, &post, "src/a.txt").unwrap().contains("+TWO"));

        revert(&dir, &pre, &files).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("src/a.txt")).unwrap(), "one\ntwo\n");
        assert!(dir.join("keep.txt").exists());
        assert!(!dir.join("new.txt").exists());

        // a bracketed name is a glob to git — reverting it alone must not
        // touch the file it would match
        std::fs::write(dir.join("k[x].txt"), "a\n").unwrap();
        std::fs::write(dir.join("kx.txt"), "a\n").unwrap();
        let pre2 = snapshot(&dir).expect("pre2");
        std::fs::write(dir.join("k[x].txt"), "b\n").unwrap();
        std::fs::write(dir.join("kx.txt"), "b\n").unwrap();
        let post2 = snapshot(&dir).expect("post2");
        let only: Vec<FileStat> = changed_files(&dir, &pre2, &post2)
            .into_iter()
            .filter(|f| f.path == "k[x].txt")
            .collect();
        assert_eq!(only.len(), 1);
        revert(&dir, &pre2, &only).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("k[x].txt")).unwrap(), "a\n");
        assert_eq!(std::fs::read_to_string(dir.join("kx.txt")).unwrap(), "b\n");

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(shadow_dir(&dir));
    }

    /// The project's `.gitattributes` never decides what an undo writes
    #[test]
    fn undo_writes_back_the_very_bytes() {
        if !available() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("renviel-ckpt-eol-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(".gitattributes"), "* text=auto\n*.bat text eol=crlf\n*.sh text eol=lf\n*.c ident\n*.u text working-tree-encoding=UTF-16LE\n").unwrap();
        let files: [(&str, &[u8]); 6] = [
            ("lf.txt", b"a\nb\n"),
            ("crlf.txt", b"a\r\nb\r\n"),
            ("lf.bat", b"a\nb\n"),
            ("crlf.sh", b"a\r\nb\n"),
            ("id.c", b"$Id$\n"),
            ("w.u", b"a\0\n\0"),
        ];
        let put = || files.iter().for_each(|(n, b)| std::fs::write(dir.join(n), b).unwrap());
        // a shadow repo from before the attributes file: its index knows the
        // files, normalized
        put();
        snapshot(&dir).expect("first");
        let attributes = shadow_dir(&dir).join("info").join("attributes");
        std::fs::remove_file(&attributes).unwrap();
        snapshot(&dir).expect("the file comes back");
        assert_eq!(std::fs::read_to_string(&attributes).unwrap(), ATTRIBUTES);

        let pre = snapshot(&dir).expect("pre");
        files.iter().for_each(|(n, _)| std::fs::write(dir.join(n), "changed").unwrap());
        let post = snapshot(&dir).expect("post");
        let changed = changed_files(&dir, &pre, &post);
        assert_eq!(changed.len(), files.len());
        revert(&dir, &pre, &changed).unwrap();
        for (n, b) in files {
            assert_eq!(std::fs::read(dir.join(n)).unwrap(), b, "{n}");
        }
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(shadow_dir(&dir));
    }

    /// A turn recorded up to 0.0.64 holds its files as git normalized them: it
    /// is compared and restored that way after the update too
    #[test]
    fn a_checkpoint_from_before_the_bytes_comes_back_as_it_was() {
        if !available() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("renviel-ckpt-old-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(".gitattributes"), "* text=auto\n*.bat text eol=crlf\n*.u text eol=lf working-tree-encoding=UTF-16LE\n").unwrap();
        let put = |bat: &[u8], u: &[u8]| {
            std::fs::write(dir.join("run.bat"), bat).unwrap();
            std::fs::write(dir.join("w.u"), u).unwrap();
        };
        let old = || snapshot_within(&dir, SNAPSHOT_TIMEOUT, false).expect("old");
        let sh = Shadow::existing(&dir);
        assert!(sh.is_none());
        put(b"a\r\nb\r\n", b"a\0\n\0");
        std::fs::write(dir.join("same.bat"), "x\r\n").unwrap();
        let pre = old();
        put(b"a\r\nc\r\n", b"c\0\n\0");
        let post = old();
        let sh = Shadow::existing(&dir).unwrap();
        assert!(!sh.is_exact(&pre) && !sh.is_exact(&post));

        // the update: the next turn's checkpoint keeps the bytes
        let new = snapshot(&dir).expect("new");
        assert!(sh.is_exact(&new) && sh.keeps_bytes());
        let files = changed_files(&dir, &pre, &post);
        assert_eq!(files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), ["run.bat", "w.u"]);
        assert_eq!(changed_since(&dir, &post, &files), Some(vec![]), "nobody touched them since");
        std::fs::write(dir.join("run.bat"), "later\r\n").unwrap();
        assert_eq!(changed_since(&dir, &post, &files), Some(vec!["run.bat".to_string()]));

        // a new checkpoint between the look and the undo, as a turn makes one
        let between = snapshot(&dir).expect("between");
        revert(&dir, &pre, &files).unwrap();
        assert_eq!(std::fs::read(dir.join("run.bat")).unwrap(), b"a\r\nb\r\n");
        assert_eq!(std::fs::read(dir.join("w.u")).unwrap(), b"a\0\n\0");

        // and one that keeps the bytes right after it, with no snapshot between
        revert(&dir, &between, &files).unwrap();
        assert_eq!(std::fs::read(dir.join("run.bat")).unwrap(), b"later\r\n");
        assert_eq!(std::fs::read(dir.join("w.u")).unwrap(), b"c\0\n\0");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(shadow_dir(&dir));
    }

    /// Deleting a session takes the shadow repos only it used; a launch
    /// sweeps the ones no session uses.
    #[test]
    fn shadow_repos_go_with_the_last_session_that_uses_them() {
        let sess = |id: &str, dir: &Path| -> crate::model::Session {
            serde_json::from_value(serde_json::json!({
                "id": id, "title": "t", "workdir": dir, "profile_id": "p",
                "cli_session_id": null, "messages": [], "handoffs": [],
                "created_at": 0, "updated_at": 0
            }))
            .unwrap()
        };
        let base = std::env::temp_dir().join(format!("renviel-prune-{}", std::process::id()));
        let (a, b) = (base.join("a"), base.join("b"));
        let mut extra_turn = sess("x", &a);
        let mut m = crate::model::ChatMsg::new("agent", "text", "done");
        m.turn = Some(serde_json::from_value(serde_json::json!({"duration_ms": 0, "steps": 0, "extra": [{"workdir": b}]})).unwrap());
        extra_turn.messages.push(m);
        assert_eq!(folders_of(&extra_turn), vec![a.clone(), b.clone()]);

        // a's repo goes, b's stays while another session uses b
        for d in [&a, &b] {
            std::fs::create_dir_all(shadow_dir(d)).unwrap();
        }
        let other = sess("o", &b);
        let unused = unused_folders(&extra_turn, [&other].into_iter());
        assert_eq!(unused, vec![a.clone()]);
        let detached = detach(&unused);
        // out of use at once (renamed aside), off the disk once removed
        assert!(!shadow_dir(&a).exists());
        let aside = detached.0.clone();
        assert!(aside.len() == 1 && aside[0].exists());
        detached.remove();
        assert!(!aside[0].exists());
        assert!(shadow_dir(&b).exists());
        let _ = std::fs::remove_dir_all(shadow_dir(&b));

        // the launch sweep, in a folder of its own (tests share app_dir)
        let root = base.join("checkpoints");
        let name = |d: &Path| shadow_dir(d).file_name().unwrap().to_owned();
        for n in [name(&a), name(&b), "deadbeefdeadbeef".into()] {
            std::fs::create_dir_all(root.join(n)).unwrap();
        }
        assert_eq!(prune_orphans_in(&root, [&other].into_iter()), 2);
        let left: Vec<_> = std::fs::read_dir(&root).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(left, vec![name(&b)]);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// A repo a snapshot is using right now (the deleted session's own stopped
    /// turn) stays: that turn takes it with it when it ends. A free one is out
    /// of use at once, before its files are removed.
    #[test]
    fn a_repo_in_use_is_not_detached() {
        let dir = std::env::temp_dir().join(format!("renviel-detach-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let shadow = shadow_dir(&dir);
        std::fs::create_dir_all(shadow.join("objects")).unwrap();
        {
            let lock = repo_lock(&shadow);
            let _snapshot_running = lock.lock().unwrap();
            assert!(detach(std::slice::from_ref(&dir)).0.is_empty());
            assert!(shadow.exists());
        }
        let detached = detach(std::slice::from_ref(&dir));
        assert_eq!(detached.0.len(), 1);
        assert!(!shadow.exists() && detached.0[0].join("objects").exists());
        detached.remove();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A running turn's `pre` checkpoint of an extra folder exists from the
    /// turn's start but reaches `TurnMeta.extra` only at its end: the folders
    /// `extra_dirs` names now are in use, so a launch sweep keeps them.
    #[test]
    fn extra_dirs_of_a_session_are_folders_in_use() {
        let base = std::env::temp_dir().join(format!("renviel-prune-extra-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (main, abs, rel) = (base.join("main"), base.join("abs"), base.join("main").join("rel"));
        for d in [&main, &abs, &rel] {
            std::fs::create_dir_all(d).unwrap();
        }
        let s: crate::model::Session = serde_json::from_value(serde_json::json!({
            "id": "s", "title": "t", "workdir": main, "profile_id": "p",
            "cli_session_id": null, "messages": [], "handoffs": [],
            "created_at": 0, "updated_at": 0,
            "extra_dirs": [abs, "rel", "  ", "gone"]
        }))
        .unwrap();
        let folders = folders_of(&s);
        assert!(folders.contains(&main), "the session's own folder, as it is");
        for d in [&abs, &rel] {
            let real = crate::plain_path(&std::fs::canonicalize(d).unwrap());
            assert!(folders.contains(&real), "{} is a folder in use", d.display());
        }

        // the sweep keeps the repo a running turn made for an unrecorded folder
        let root = base.join("checkpoints");
        let name = |d: &Path| shadow_dir(d).file_name().unwrap().to_owned();
        let real_abs = crate::plain_path(&std::fs::canonicalize(&abs).unwrap());
        for n in [name(&main), name(&real_abs), "deadbeefdeadbeef".into()] {
            std::fs::create_dir_all(root.join(n)).unwrap();
        }
        assert_eq!(prune_orphans_in(&root, [&s].into_iter()), 1);
        let mut left: Vec<_> = std::fs::read_dir(&root).unwrap().flatten().map(|e| e.file_name()).collect();
        left.sort();
        let mut want = vec![name(&main), name(&real_abs)];
        want.sort();
        assert_eq!(left, want);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn nul_separated_diff_keeps_names_verbatim() {
        let status = "M\0notes \"draft\".md\0A\0a\\b.txt\0D\0tab\there\0";
        let nums = ["3\t1\tnotes \"draft\".md", "-\t-\ta\\b.txt", "0\t2\ttab\there", ""].join("\0");
        let files = parse_diff_z(status, &nums);
        assert_eq!(files.len(), 3);
        assert_eq!(files[0].path, "notes \"draft\".md");
        assert_eq!((files[0].status.as_str(), files[0].added, files[0].removed), ("M", 3, 1));
        assert_eq!((files[1].path.as_str(), files[1].status.as_str()), ("a\\b.txt", "A"));
        assert_eq!((files[1].added, files[1].removed), (0, 0));
        assert_eq!((files[2].path.as_str(), files[2].removed), ("tab\there", 2));
        assert!(parse_diff_z("", "").is_empty());
        assert!(is_inside("v1..2.txt") && is_inside("src/a..b/c.txt"));
        assert!(!is_inside("../x") && !is_inside("a/../../x") && !is_inside("/etc/x") && !is_inside(""));
    }

    #[test]
    fn undo_covers_odd_names_and_big_turns() {
        if !available() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("renviel-ckpt-odd-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("gen")).unwrap();
        for i in 0..MAX_FILES + 20 {
            std::fs::write(dir.join(format!("gen/f{i}.txt")), "old\n").unwrap();
        }
        // names git would C-quote in its line output (not valid on Windows)
        let odd = ["notes \"draft\".md", "a\\b.txt"];
        if !cfg!(target_os = "windows") {
            for n in odd {
                std::fs::write(dir.join(n), "old\n").unwrap();
            }
        }
        let pre = snapshot(&dir).expect("pre");
        for i in 0..MAX_FILES + 20 {
            std::fs::write(dir.join(format!("gen/f{i}.txt")), "new\n").unwrap();
        }
        std::fs::write(dir.join("v1..2.txt"), "created\n").unwrap();
        if !cfg!(target_os = "windows") {
            for n in odd {
                std::fs::write(dir.join(n), "new\n").unwrap();
            }
            std::fs::write(dir.join("made \"here\".txt"), "created\n").unwrap();
        }
        let post = snapshot(&dir).expect("post");

        let files = diff_files(&dir, &pre, &post).expect("diff");
        assert!(files.len() > MAX_FILES, "the diff is not capped");
        if !cfg!(target_os = "windows") {
            for n in odd {
                assert!(files.iter().any(|f| f.path == n && f.status == "M"), "{n} unquoted");
            }
            assert!(file_diff(&dir, &pre, &post, odd[0]).unwrap().contains("+new"));
        }
        // every later edit is seen, even past the footer's cap
        std::fs::write(dir.join(format!("gen/f{}.txt", MAX_FILES + 10)), "later\n").unwrap();
        let since = changed_since(&dir, &post, &files);
        assert_eq!(since, Some(vec![format!("gen/f{}.txt", MAX_FILES + 10)]));

        revert(&dir, &pre, &files).unwrap();
        for i in 0..MAX_FILES + 20 {
            assert_eq!(std::fs::read_to_string(dir.join(format!("gen/f{i}.txt"))).unwrap(), "old\n");
        }
        assert!(!dir.join("v1..2.txt").exists());
        if !cfg!(target_os = "windows") {
            for n in odd {
                assert_eq!(std::fs::read_to_string(dir.join(n)).unwrap(), "old\n");
            }
            assert!(!dir.join("made \"here\".txt").exists());
        }

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(shadow_dir(&dir));
    }

    /// Refs a session's turns reference survive pruning and still diff and
    /// undo; old unreferenced ones go (and their objects with gc); fresh
    /// unreferenced ones stay inside the grace period.
    #[test]
    fn pruning_keeps_referenced_and_fresh_checkpoints() {
        if !available() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("renviel-ckpt-prune-refs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("secret.env"), "KEY=old\n").unwrap();
        let mut probes = Vec::new();
        for i in 0..6 {
            std::fs::write(dir.join("probe.txt"), format!("probe {i}\n")).unwrap();
            probes.push(snapshot(&dir).expect("probe"));
        }
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        let pre = snapshot(&dir).expect("pre");
        std::fs::write(dir.join("a.txt"), "two\n").unwrap();
        std::fs::write(dir.join("b.txt"), "new\n").unwrap();
        let post = snapshot(&dir).expect("post");
        let sh = shadow_dir(&dir);
        let refs = || -> Vec<String> {
            let o = repo_cmd(&sh, &["for-each-ref", "--format=%(objectname)", "refs/renviel/"]).output().unwrap();
            String::from_utf8_lossy(&o.stdout).lines().map(str::to_string).collect()
        };
        assert_eq!(refs().len(), 8);

        // the keep set comes from sessions' TurnMeta (an extra folder's too)
        let mut s: crate::model::Session = serde_json::from_value(serde_json::json!({
            "id": "s", "title": "t", "workdir": dir, "profile_id": "p",
            "cli_session_id": null, "messages": [], "handoffs": [],
            "created_at": 0, "updated_at": 0
        }))
        .unwrap();
        let mut m = crate::model::ChatMsg::new("agent", "text", "done");
        m.turn = Some(
            serde_json::from_value(serde_json::json!({
                "duration_ms": 0, "steps": 0, "pre": pre, "post": post,
                "extra": [{"workdir": dir, "pre": probes[0]}]
            }))
            .unwrap(),
        );
        s.messages.push(m);
        let keep = referenced_commits([&s].into_iter());
        assert_eq!(keep.len(), 3);

        // below the threshold nothing happens
        let future = u64::MAX;
        assert_eq!(prune_refs_in(&sh, &keep, future, 50, "now"), Some(0));
        assert_eq!(refs().len(), 8);
        // all inside the grace period (cutoff in the past): nothing goes
        assert_eq!(prune_refs_in(&sh, &keep, 1, 0, "now"), Some(0));
        assert_eq!(refs().len(), 8);
        // all old: the five unreferenced probes go, objects included
        assert_eq!(prune_refs_in(&sh, &keep, future, 0, "now"), Some(5));
        let left: HashSet<String> = refs().into_iter().collect();
        assert_eq!(left, keep);
        let sh2 = Shadow::existing(&dir).unwrap();
        assert!(!sh2.has_commit(&probes[3]), "gc dropped an unreferenced commit");
        assert!(verify(&dir, &[&pre, &post, &probes[0]]).is_ok());

        // the kept turn still diffs and undoes
        let files = diff_files(&dir, &pre, &post).unwrap();
        assert_eq!(files.len(), 2);
        assert!(file_diff(&dir, &pre, &post, "a.txt").unwrap().contains("+two"));
        revert(&dir, &pre, &files).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one\n");
        assert!(!dir.join("b.txt").exists());

        // a repo that isn't ours is never touched
        assert_eq!(prune_refs_in(&dir, &keep, future, 0, "now"), None);

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&sh);
    }

    /// A scratch work folder that takes its shadow repo with it.
    struct Work(PathBuf);

    impl Work {
        fn new(name: &str) -> Work {
            let dir = std::env::temp_dir().join(format!("renviel-ckpt-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            let _ = std::fs::remove_dir_all(shadow_dir(&dir));
            std::fs::create_dir_all(&dir).unwrap();
            Work(dir)
        }
        fn put(&self, rel: &str, text: &str) {
            let p = self.0.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }
        fn read(&self, rel: &str) -> String {
            std::fs::read_to_string(self.0.join(rel)).unwrap_or_default()
        }
    }

    impl Drop for Work {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
            let _ = std::fs::remove_dir_all(shadow_dir(&self.0));
        }
    }

    /// `git add` that could not update the index is not a snapshot: with the
    /// index lock held the old code went on and recorded the index as it was
    /// (the turn's edits missing from `post`), and `changed_since` turned the
    /// failure into "nothing edited since".
    #[test]
    fn a_failed_git_add_is_no_snapshot_and_changed_since_says_unknown() {
        if !available() {
            return;
        }
        let w = Work::new("lock");
        w.put("a.txt", "one\n");
        let pre = snapshot(&w.0).expect("pre");
        w.put("a.txt", "two\n");
        let post = snapshot(&w.0).expect("post");
        let files = diff_files(&w.0, &pre, &post).unwrap();
        assert_eq!(files.len(), 1);

        // somebody else holds the index (fresh, so not a leftover)
        let lock = shadow_dir(&w.0).join(INDEX_LOCK);
        std::fs::write(&lock, "").unwrap();
        w.put("a.txt", "three\n");
        assert_eq!(snapshot(&w.0), None, "a snapshot that couldn't update the index must not be recorded");
        assert_eq!(changed_since(&w.0, &post, &files), None, "unknown, not 'nothing changed'");
        // …and it lets go: everything works again, the later edit is seen
        std::fs::remove_file(&lock).unwrap();
        assert_eq!(changed_since(&w.0, &post, &files), Some(vec!["a.txt".to_string()]));
    }

    /// A lock a killed git left behind is cleared once nothing live can own
    /// it, so one crash doesn't end checkpoints for the folder.
    #[test]
    fn a_leftover_index_lock_is_cleared() {
        if !available() {
            return;
        }
        let w = Work::new("stale-lock");
        w.put("a.txt", "one\n");
        snapshot(&w.0).expect("first");
        let lock = shadow_dir(&w.0).join(INDEX_LOCK);
        std::fs::write(&lock, "").unwrap();
        let old = std::time::SystemTime::now() - STALE_INDEX_LOCK - Duration::from_secs(60);
        std::fs::File::options().write(true).open(&lock).unwrap().set_modified(old).unwrap();
        w.put("a.txt", "two\n");
        assert!(snapshot(&w.0).is_some());
        assert!(!lock.exists());
    }

    /// `--ignore-errors` exits 1 when it skipped files it couldn't read: the
    /// rest of the tree is in the index, so that is a snapshot.
    #[cfg(unix)]
    #[test]
    fn files_git_cannot_read_do_not_fail_a_snapshot() {
        use std::os::unix::fs::PermissionsExt;
        if !available() {
            return;
        }
        let w = Work::new("unreadable");
        w.put("ok.txt", "fine\n");
        w.put("secret.txt", "no\n");
        let secret = w.0.join("secret.txt");
        std::fs::set_permissions(&secret, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read(&secret).is_ok() {
            // running as root: nothing is unreadable
            return;
        }
        let pre = snapshot(&w.0);
        std::fs::set_permissions(&secret, std::fs::Permissions::from_mode(0o644)).unwrap();
        let pre = pre.expect("a file git skipped doesn't fail the snapshot");
        w.put("ok.txt", "changed\n");
        let post = snapshot(&w.0).unwrap();
        let files = diff_files(&w.0, &pre, &post).unwrap();
        // the file that was unreadable at `pre` appears as new in `post`
        let names: HashSet<&str> = files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(names, HashSet::from(["ok.txt", "secret.txt"]));
    }

    #[test]
    fn exit_codes_of_add() {
        assert!(add_succeeded(Some(0)) && add_succeeded(Some(1)));
        assert!(!add_succeeded(Some(128)) && !add_succeeded(Some(129)) && !add_succeeded(None));
    }

    /// Snapshots of one folder share the shadow index: run side by side they
    /// fought over git's index lock. They take turns now.
    #[test]
    fn snapshots_of_one_folder_take_turns() {
        if !available() {
            return;
        }
        let w = Work::new("turns");
        for i in 0..300 {
            w.put(&format!("src/f{i}.txt"), "x\n");
        }
        let dir = w.0.clone();
        let handles: Vec<_> = (0..6)
            .map(|_| {
                let d = dir.clone();
                std::thread::spawn(move || (0..3).all(|_| snapshot(&d).is_some()))
            })
            .collect();
        for h in handles {
            assert!(h.join().unwrap(), "every snapshot of a quiet folder succeeds");
        }
    }

    /// The marker stops NEW snapshots for a while; what is recorded stays
    /// readable and undoable, and the folder is tried again afterwards.
    #[test]
    fn a_timeout_only_holds_new_snapshots_off_for_a_while() {
        if !available() {
            return;
        }
        let w = Work::new("disabled");
        w.put("a.txt", "one\n");
        let pre = snapshot(&w.0).expect("pre");
        w.put("a.txt", "two\n");
        w.put("new.txt", "made\n");
        let post = snapshot(&w.0).expect("post");

        // a snapshot that cannot finish in its time: killed, marker written
        w.put("later.txt", "x\n");
        assert_eq!(snapshot_within(&w.0, Duration::ZERO, true), None);
        let sd = shadow_dir(&w.0);
        assert!(sd.join(DISABLED_MARKER).exists());
        assert!(!sd.join(INDEX_LOCK).exists(), "the killed git's lock doesn't stay");
        assert!(is_disabled(&w.0));
        assert_eq!(snapshot(&w.0), None, "new snapshots are off");

        // everything already recorded still works
        assert!(verify(&w.0, &[&pre, &post]).is_ok());
        let files = diff_files(&w.0, &pre, &post).expect("the diff of recorded checkpoints");
        assert_eq!(files.len(), 2);
        assert!(file_diff(&w.0, &pre, &post, "a.txt").unwrap().contains("+two"));
        // the undo's own "edited since" check needs a snapshot: unknown, not empty
        assert_eq!(changed_since(&w.0, &post, &files), None);
        revert(&w.0, &pre, &files).expect("undo works while snapshots are off");
        assert_eq!(w.read("a.txt"), "one\n");
        assert!(!w.0.join("new.txt").exists());

        // not for ever: a marker past its time is gone and the folder is tried again
        let old = std::time::SystemTime::now() - DISABLED_FOR - Duration::from_secs(60);
        std::fs::File::options().write(true).open(sd.join(DISABLED_MARKER)).unwrap().set_modified(old).unwrap();
        assert!(!is_disabled(&w.0));
        assert!(snapshot(&w.0).is_some());
        assert!(!sd.join(DISABLED_MARKER).exists());
    }

    /// `git checkout` re-creates a file with the default mode; Undo puts the
    /// mode the file had back (the executable bit is the checkpoint's).
    #[cfg(unix)]
    #[test]
    fn undo_keeps_the_permissions_files_had() {
        use std::os::unix::fs::PermissionsExt;
        if !available() {
            return;
        }
        let w = Work::new("modes");
        let mode = |rel: &str| std::fs::metadata(w.0.join(rel)).unwrap().permissions().mode() & 0o777;
        let chmod = |rel: &str, m: u32| {
            std::fs::set_permissions(w.0.join(rel), std::fs::Permissions::from_mode(m)).unwrap();
        };
        for f in ["secret.env.txt", "plain.txt", "run.sh", "made-exec.sh"] {
            w.put(f, "old\n");
        }
        chmod("secret.env.txt", 0o600);
        chmod("run.sh", 0o700);
        chmod("plain.txt", 0o640);
        chmod("made-exec.sh", 0o644);
        let pre = snapshot(&w.0).expect("pre");
        // the agent edits in place (the inode and its mode stay) …
        for f in ["secret.env.txt", "plain.txt", "run.sh", "made-exec.sh"] {
            w.put(f, "new\n");
        }
        // … and one of them also gets `chmod +x`
        chmod("made-exec.sh", 0o755);
        let post = snapshot(&w.0).expect("post");
        let files = diff_files(&w.0, &pre, &post).unwrap();
        assert_eq!(files.len(), 4);

        revert(&w.0, &pre, &files).unwrap();
        assert_eq!(w.read("secret.env.txt"), "old\n");
        assert_eq!(mode("secret.env.txt"), 0o600, "a private file stays private");
        assert_eq!(mode("plain.txt"), 0o640);
        assert_eq!(mode("run.sh"), 0o700, "an executable keeps its owner-only mode");
        assert_eq!(mode("made-exec.sh"), 0o644, "the turn's chmod +x goes with the rest of the turn");
    }

    /// "A" means "not in the pre snapshot". A file that was on disk but
    /// ignored then (the turn removed the ignore rule) is not one the turn
    /// created and Undo must not delete it; a file the turn made or only
    /// renamed still goes.
    #[cfg(unix)]
    #[test]
    fn undo_leaves_a_file_that_was_there_but_not_in_the_checkpoint() {
        if !available() {
            return;
        }
        let w = Work::new("predating");
        w.put(".gitignore", "data/\n");
        w.put("data/big.db", "precious\n");
        w.put("old-name.txt", "x\n");
        // the checkpoint's own second must come after these files' change times
        std::thread::sleep(Duration::from_millis(1100));
        let pre = snapshot(&w.0).expect("pre");
        // the turn: loosens the ignore rule, creates a file, renames one
        w.put(".gitignore", "");
        w.put("new.txt", "made\n");
        std::fs::rename(w.0.join("old-name.txt"), w.0.join("new-name.txt")).unwrap();
        let post = snapshot(&w.0).expect("post");
        let files = diff_files(&w.0, &pre, &post).unwrap();
        let status = |p: &str| files.iter().find(|f| f.path == p).map(|f| f.status.clone());
        assert_eq!(status("data/big.db").as_deref(), Some("A"), "the premise: it reads as created");
        assert_eq!(status("new.txt").as_deref(), Some("A"));
        assert_eq!(status("new-name.txt").as_deref(), Some("A"));
        assert_eq!(status("old-name.txt").as_deref(), Some("D"));

        assert_eq!(predating(&w.0, &pre, &files), vec!["data/big.db".to_string()]);
        revert(&w.0, &pre, &files).unwrap();
        assert_eq!(w.read("data/big.db"), "precious\n", "the person's file stays");
        assert_eq!(w.read(".gitignore"), "data/\n");
        assert!(!w.0.join("new.txt").exists(), "what the turn made goes");
        assert!(!w.0.join("new-name.txt").exists(), "a rename goes (the change time moves with it)");
        assert_eq!(w.read("old-name.txt"), "x\n");
    }

    /// Windows keeps a renamed file's creation time, so a move the turn made
    /// would read as a file that was there before: one holding exactly what a
    /// file the turn deleted held is the turn's own move (the content is
    /// restored under its old name). A file of other content is spared.
    #[test]
    fn a_file_the_turn_moved_is_its_own() {
        if !available() {
            return;
        }
        let w = Work::new("moved");
        w.put("old-name.txt", "moved content\n");
        w.put("keep.txt", "other\n");
        w.put("gone-empty", "");
        let pre = snapshot(&w.0).expect("pre");
        std::fs::rename(w.0.join("old-name.txt"), w.0.join("new-name.txt")).unwrap();
        w.put("theirs.txt", "the person's own\n");
        w.put("their-empty", "");
        let sh = Shadow::existing(&w.0).unwrap();
        let candidates = vec!["new-name.txt".to_string(), "theirs.txt".to_string(), "their-empty".to_string()];
        let moved = moved_by_turn(&sh, &pre, &["old-name.txt", "gone-empty"], &candidates);
        assert_eq!(moved, HashSet::from(["new-name.txt".to_string()]), "an empty file is nobody's move");
        assert!(moved_by_turn(&sh, &pre, &["keep.txt"], &candidates).is_empty());
    }

    /// The case found on 2026-12-02: on a volume where canonicalize fails
    /// (`pick_root` hands back the path as it is), the old path checks read
    /// no time at all, so a file that was there before the turn read as the
    /// turn's and was deleted. The read now goes through the walk. A path
    /// too long to resolve by name (macOS: over 1024 bytes) stands in for
    /// such a volume here.
    #[cfg(target_os = "macos")]
    #[test]
    fn predating_reads_where_the_path_does_not_resolve() {
        let base = std::env::temp_dir().join(format!("renviel-ckpt-long-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let base = std::fs::canonicalize(&base).unwrap();
        let (root, rel) = crate::nofollow::tests::deep(&base, 12);
        assert!(std::fs::canonicalize(&root).is_err(), "the premise");
        let rel = rel.to_str().unwrap();
        let later = now_secs() + 60;
        assert!(made_before(&root, rel, later), "there before the checkpoint: kept");
        assert!(!made_before(&root, rel, later - 3600), "made after it: the turn's");
        assert!(!made_before(&root, "none.txt", later));
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[cfg(target_os = "macos")]
    fn now_secs() -> i64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
    }

    #[test]
    fn verify_refuses_another_folders_turn() {
        if !available() {
            return;
        }
        let base = std::env::temp_dir().join(format!("renviel-ckpt-move-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (x, y, z) = (base.join("x"), base.join("y"), base.join("z"));
        for d in [&x, &y, &z] {
            std::fs::create_dir_all(d).unwrap();
        }
        let pre = snapshot(&x).expect("pre");
        std::fs::write(x.join("package.json"), "{}").unwrap();
        let post = snapshot(&x).expect("post");
        assert!(verify(&x, &[&pre, &post]).is_ok());
        // y has checkpoints of its own, z none at all
        std::fs::write(y.join("package.json"), "{\"real\":true}").unwrap();
        snapshot(&y).expect("y");
        assert!(verify(&y, &[&pre, &post]).is_err());
        assert!(verify(&z, &[&pre, &post]).is_err());
        assert!(!shadow_dir(&z).exists(), "checking must not create a shadow repo");
        assert!(y.join("package.json").exists());

        for d in [&x, &y, &z] {
            let _ = std::fs::remove_dir_all(shadow_dir(d));
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    fn link_dir(target: &Path, link: &Path) -> bool {
        std::os::unix::fs::symlink(target, link).is_ok()
    }
    #[cfg(windows)]
    fn link_dir(target: &Path, link: &Path) -> bool {
        std::os::windows::fs::symlink_dir(target, link).is_ok()
    }

    /// A writer of the folder's PARENT (another session's sandboxed agent,
    /// a folder under /tmp) renames it aside and puts a link to somewhere
    /// else in its place: undo must not restore into, or delete in, the link's
    /// target.
    #[test]
    fn undo_refuses_a_folder_swapped_for_a_link() {
        if !available() {
            return;
        }
        let base = std::env::temp_dir().join(format!("renviel-ckpt-swap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (sub, aside, target) = (base.join("p/sub"), base.join("p/sub.real"), base.join("t"));
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::create_dir_all(&target).unwrap();
        let _ = std::fs::remove_dir_all(shadow_dir(&sub));
        std::fs::write(sub.join("f.txt"), "A").unwrap();
        let pre = snapshot(&sub).expect("pre");
        std::fs::write(sub.join("f.txt"), "B").unwrap();
        std::fs::write(sub.join("new.txt"), "made by the turn").unwrap();
        let post = snapshot(&sub).expect("post");
        let files = changed_files(&sub, &pre, &post);
        assert_eq!(files.len(), 2);
        assert!(verify(&sub, &[&pre, &post]).is_ok());

        std::fs::rename(&sub, &aside).unwrap();
        std::fs::write(target.join("f.txt"), "theirs").unwrap();
        std::fs::write(target.join("new.txt"), "theirs").unwrap();
        if !link_dir(&target, &sub) {
            return; // no symlink privilege on this machine
        }
        // the diff views only read the shadow repo: they keep working
        assert!(verify(&sub, &[&pre, &post]).is_ok());
        assert!(file_diff(&sub, &pre, &post, "f.txt").is_some_and(|d| d.contains("+B")));
        assert!(verify_restore(&sub, &[&pre, &post], &pre).is_err());
        assert!(revert(&sub, &pre, &files).is_err());
        assert!(predating(&sub, &pre, &files).is_empty());
        assert_eq!(std::fs::read_to_string(target.join("f.txt")).unwrap(), "theirs");
        assert_eq!(std::fs::read_to_string(target.join("new.txt")).unwrap(), "theirs");
        assert_eq!(std::fs::read_to_string(aside.join("f.txt")).unwrap(), "B");

        // a checkpoint from before they named their folder: refused while
        // the folder itself is a link
        let sh = Shadow::existing(&sub).unwrap();
        let tree = sh.git_ok(&["rev-parse", &format!("{pre}^{{tree}}")]).unwrap();
        let legacy = sh.git_ok(&["commit-tree", &tree, "-m", "renviel checkpoint"]).unwrap();
        assert_eq!(sh.commit_root(&legacy), Some(None));
        assert!(verify(&sub, &[&legacy]).is_ok());
        assert!(verify_restore(&sub, &[&legacy], &legacy).is_err());
        assert!(revert(&sub, &legacy, &files).is_err());
        assert_eq!(std::fs::read_to_string(target.join("f.txt")).unwrap(), "theirs");

        // the folder back in place: undo works again
        let _ = std::fs::remove_file(&sub).or_else(|_| std::fs::remove_dir(&sub));
        std::fs::rename(&aside, &sub).unwrap();
        assert!(verify_restore(&sub, &[&pre, &post], &pre).is_ok());
        assert!(verify_restore(&sub, &[&legacy], &legacy).is_ok());
        revert(&sub, &pre, &files).unwrap();
        assert_eq!(std::fs::read_to_string(sub.join("f.txt")).unwrap(), "A");
        assert!(!sub.join("new.txt").exists());

        // a folder reached through a link from the start is that folder
        let via = base.join("via");
        assert!(link_dir(&sub, &via));
        let _ = std::fs::remove_dir_all(shadow_dir(&via));
        let pre = snapshot(&via).expect("pre via link");
        std::fs::write(via.join("f.txt"), "C").unwrap();
        let post = snapshot(&via).expect("post via link");
        let files = changed_files(&via, &pre, &post);
        assert!(verify_restore(&via, &[&pre, &post], &pre).is_ok());
        revert(&via, &pre, &files).unwrap();
        assert_eq!(std::fs::read_to_string(sub.join("f.txt")).unwrap(), "A");
        // ... but a turn from before checkpoints named their folder, in a
        // folder that is a link: its diff still shows, its undo is refused
        // (the link may be the swap)
        let sh = Shadow::existing(&via).unwrap();
        let tree = sh.git_ok(&["rev-parse", &format!("{pre}^{{tree}}")]).unwrap();
        let old_pre = sh.git_ok(&["commit-tree", &tree, "-m", "renviel checkpoint"]).unwrap();
        assert!(verify(&via, &[&old_pre, &post]).is_ok());
        assert!(file_diff(&via, &old_pre, &post, "f.txt").is_some_and(|d| d.contains("+C")));
        assert!(verify_restore(&via, &[&old_pre, &post], &old_pre).is_err());

        for d in [&sub, &via] {
            let _ = std::fs::remove_dir_all(shadow_dir(d));
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Where a restore writes: the tagged folder only; an untagged
    /// checkpoint on a volume where canonicalize fails (Windows RAM disks,
    /// some virtual or network drives) keeps working on the path as it is,
    /// as before checkpoints named their folder, and says "moved" only when
    /// it really is a link.
    #[test]
    fn restore_root_by_tag_and_on_unresolvable_volumes() {
        let dir = std::env::temp_dir();
        let real = crate::plain_path(&std::fs::canonicalize(&dir).unwrap());
        let id = id_of(&real);
        let work = Path::new("/w/s");
        let fail = || Err(std::io::Error::other("Incorrect function"));
        assert_eq!(pick_root(work, Some(&id), Ok(real.clone()), true).unwrap(), real);
        assert_eq!(pick_root(work, Some(&id), Ok(real.clone()), false).unwrap(), real, "a link of the person's own");
        assert!(pick_root(work, Some("0000"), Ok(real.clone()), true).unwrap_err().contains("moved"));
        let e = pick_root(work, Some(&id), fail(), true).unwrap_err();
        assert!(e.contains("couldn't resolve") && !e.contains("moved"), "{e}");
        assert_eq!(pick_root(work, None, Ok(real.clone()), true).unwrap(), real);
        assert_eq!(pick_root(work, None, fail(), true).unwrap(), work);
        assert!(pick_root(work, None, fail(), false).unwrap_err().contains("moved"));
        assert!(pick_root(work, None, Ok(real), false).unwrap_err().contains("moved"));
    }

    /// Restoring modes walks by handle too: a folder on the way swapped for
    /// a link is never chmod-ed through.
    #[cfg(unix)]
    #[test]
    fn undo_modes_never_reach_through_a_swapped_folder() {
        use std::os::unix::fs::PermissionsExt;
        let w = Work::new("modes-swap");
        let outside = w.0.with_extension("outside");
        let _ = std::fs::remove_dir_all(&outside);
        std::fs::create_dir_all(&outside).unwrap();
        w.put("sub/a.txt", "a");
        std::fs::set_permissions(w.0.join("sub/a.txt"), std::fs::Permissions::from_mode(0o600)).unwrap();
        // the real folder, as `revert` passes it (`real_root`)
        let root = std::fs::canonicalize(&w.0).unwrap();
        let modes = modes_before(&root, &["sub/a.txt"]);
        assert_eq!(modes, vec![(PathBuf::from("sub/a.txt"), 0o600)]);
        // the folder is swapped for a link to an outside folder while git runs
        std::fs::write(outside.join("a.txt"), "outside").unwrap();
        std::fs::set_permissions(outside.join("a.txt"), std::fs::Permissions::from_mode(0o644)).unwrap();
        std::fs::rename(w.0.join("sub"), w.0.join("sub.real")).unwrap();
        std::os::unix::fs::symlink(&outside, w.0.join("sub")).unwrap();
        reapply_modes(&root, &modes);
        assert_eq!(std::fs::metadata(outside.join("a.txt")).unwrap().permissions().mode() & 0o777, 0o644);
        let _ = std::fs::remove_dir_all(&outside);
    }

    /// The developer tools' git is found only in Xcode or the Command Line
    /// Tools that `xcode-select -p` names
    #[cfg(target_os = "macos")]
    #[test]
    fn the_developer_tools_git_is_found_in_the_selected_tools() {
        let root = std::env::temp_dir().join(format!("renviel-devgit-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let dev = root.join("Xcode-beta.app/Contents/Developer");
        std::fs::create_dir_all(dev.join("usr/bin")).unwrap();
        // no binary there: nothing
        assert_eq!(developer_git(&dev), None);
        std::fs::write(dev.join("usr/bin/git"), "").unwrap();
        assert_eq!(developer_git(&dev), Some(dev.join("usr/bin/git")));
        // any other folder (a DEVELOPER_DIR pointing elsewhere) runs plain `git`
        let other = root.join("tools");
        std::fs::create_dir_all(other.join("usr/bin")).unwrap();
        std::fs::write(other.join("usr/bin/git"), "").unwrap();
        assert_eq!(developer_git(&other), None);
        assert_eq!(developer_git(Path::new("Xcode.app/Contents/Developer")), None, "a relative path");
        let _ = std::fs::remove_dir_all(&root);
        // whatever was picked runs git
        if available() {
            let ok = Command::new(git_program()).arg("--version").stdout(Stdio::null()).status().is_ok_and(|s| s.success());
            assert!(ok, "{:?}", git_program());
        }
    }

    /// The stub is skipped only for a git that works without it: the
    /// developer tools' own (when the stub ran fine), else the next git on
    /// PATH; any other git first on PATH is left as it was
    #[test]
    fn the_stub_gives_way_only_to_a_git_that_works() {
        let (stub, brew, tools) = (PathBuf::from(STUB_GIT), PathBuf::from("/opt/homebrew/bin/git"), PathBuf::from("/Library/Developer/CommandLineTools/usr/bin/git"));
        let asked = std::cell::Cell::new(false);
        let ask = |r: Option<PathBuf>| {
            asked.set(true);
            r
        };
        // nothing on PATH, or another git first: plain `git`, the tools never asked
        assert_eq!(pick_git(&[], || ask(Some(tools.clone()))), None);
        assert_eq!(pick_git(&[brew.clone(), stub.clone()], || ask(Some(tools.clone()))), None);
        assert!(!asked.get());
        // the stub first: the tools' git when they work, else Homebrew's, else plain `git`
        assert_eq!(pick_git(&[stub.clone(), brew.clone()], || ask(Some(tools.clone()))), Some(tools.clone()));
        assert!(asked.get());
        assert_eq!(pick_git(&[stub.clone(), brew.clone()], || None), Some(brew.clone()));
        assert_eq!(pick_git(std::slice::from_ref(&stub), || None), None);
    }

    /// `add -A` is looked at soon after it starts, not on a fixed 25 ms beat
    #[test]
    fn a_quick_add_is_seen_quickly() {
        let src = include_str!("checkpoint.rs");
        let body = &src[src.find("fn add_all(").unwrap()..];
        let body = &body[..body.find("\n    }\n").unwrap()];
        assert!(body.contains("let mut nap = Duration::from_millis(1);"));
        assert!(body.contains("if start.elapsed() > ADD_POLL_FAST {\n                        nap = (nap * 2).min(ADD_POLL_MAX);"));
        assert!(!body.contains("sleep(Duration::from_millis(25))"));
    }

    /// Every git call on a folder's shadow repo writes new objects by
    /// rename, not git's default hard link (~3x slower cold snapshot)
    #[test]
    fn objects_are_written_by_rename() {
        let sh = Shadow { dir: PathBuf::from("/x/shadow"), work: PathBuf::from("/x/work") };
        let args: Vec<String> = sh.cmd(&["add", "-A"]).get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        let at = args.iter().position(|a| a == "core.createObject=rename").expect("the -c is passed");
        assert_eq!(args[at - 1], "-c");
        assert!(at < args.iter().position(|a| a == "add").unwrap(), "before the subcommand");
    }

    /// Timing of a turn's `pre` checkpoint, step by step (not a check: run it
    /// by hand). `RENVIEL_SNAPSHOT_BENCH=<folder>` times that folder (default:
    /// this repository); a small temp folder is timed too. The first snapshot
    /// is the cold one (a folder's first turn), the rest are what every later
    /// turn pays.
    ///   cargo test --release snapshot_timing -- --ignored --nocapture
    #[test]
    #[ignore]
    fn snapshot_timing() {
        if !available() {
            return;
        }
        let small = std::env::temp_dir().join(format!("renviel-ckpt-bench-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&small);
        std::fs::create_dir_all(small.join("src")).unwrap();
        for i in 0..20 {
            std::fs::write(small.join(format!("src/f{i}.txt")), format!("file {i}\n")).unwrap();
        }
        let here = std::env::var_os("RENVIEL_SNAPSHOT_BENCH")
            .map(PathBuf::from)
            .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf());
        let mut shadows = Vec::new();
        for dir in [small.clone(), here] {
            shadows.push(shadow_dir(&dir));
            let t = Instant::now();
            snapshot(&dir).expect("cold snapshot");
            let cold = t.elapsed();
            let mut whole = Vec::new();
            for _ in 0..11 {
                let t = Instant::now();
                snapshot(&dir).expect("warm snapshot");
                whole.push(t.elapsed().as_secs_f64() * 1000.0);
            }
            // the warm steps one by one
            let sh = Shadow::open(&dir, true).unwrap();
            let step = |f: &dyn Fn()| {
                let t = Instant::now();
                f();
                t.elapsed().as_secs_f64() * 1000.0
            };
            let add = step(&|| assert!(sh.add_all(SNAPSHOT_TIMEOUT)));
            let links = step(&|| assert!(sh.drop_gitlinks()));
            let tree = sh.git_ok(&["write-tree"]).unwrap();
            let write = step(&|| drop(sh.git_ok(&["write-tree"])));
            let root = step(&|| drop(root_id(&dir)));
            let commit = sh.git_ok(&["commit-tree", &tree, "-m", "bench"]).unwrap();
            let commit_t = step(&|| drop(sh.git_ok(&["commit-tree", &tree, "-m", "bench"])));
            let refs = step(&|| drop(sh.git(&["update-ref", &format!("refs/renviel/{commit}"), &commit])));
            let files = sh.git_raw(&["ls-files", "-z"]).map(|s| s.split('\0').count()).unwrap_or(0);
            whole.sort_by(|a, b| a.total_cmp(b));
            eprintln!(
                "{} ({files} files, git {:?}): cold {:.0} ms, warm median {:.1} ms (min {:.1}, max {:.1}); add -A {add:.1}, ls-files -s {links:.1}, write-tree {write:.1}, root_id {root:.2}, commit-tree {commit_t:.1}, update-ref {refs:.1}",
                dir.display(),
                git_program(),
                cold.as_secs_f64() * 1000.0,
                whole[whole.len() / 2],
                whole[0],
                whole[whole.len() - 1],
            );
        }
        let _ = std::fs::remove_dir_all(&small);
        // the shadow copies it made (this repository's untracked files too)
        for dir in shadows {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}
