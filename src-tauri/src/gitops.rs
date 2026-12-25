//! The user's own git, for the Changes panel's source control and for
//! worktree sessions (checkpoint.rs is the separate shadow repo that never
//! touches it). Every call is argv only (no shell), can't prompt
//! (GIT_TERMINAL_PROMPT=0, GH_PROMPT_DISABLED=1 — a hidden prompt would
//! hang forever), is time-capped, and runs only when `checkpoint::available`
//! says git won't pop the macOS "install developer tools" dialog.

use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::model::Worktree;

/// local git (status, commit, worktree)
pub const LOCAL: Duration = Duration::from_secs(30);
/// commit runs the repo's own hooks; push / gh talk to the network
pub const SLOW: Duration = Duration::from_secs(120);

/// A changed file as `git status` reports it.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct GitFile {
    pub path: String,
    /// A added / untracked, M modified, D deleted, R renamed, U conflict;
    /// in [`GitInfo::unstaged`] an untracked file is `?`
    pub status: String,
    /// a rename's old path: in [`GitInfo::staged`] the old path of a staged
    /// rename (git_stage.rs unstages both); in [`GitInfo::unstaged`] the old
    /// path of a work-tree rename (`.R`: a file moved and then marked to be
    /// added with `git add -N`), which Discard brings back from the index
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct GitInfo {
    /// the folder is inside a git work tree
    pub repo: bool,
    /// the work tree's top folder
    pub root: Option<String>,
    /// current branch; None = detached HEAD
    pub branch: Option<String>,
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// without an upstream, or with one that isn't on the remote (deleted
    /// there, or never pushed): the commits no remote has yet (`ahead` counts
    /// nothing then); None = `ahead` says it, or there is no `origin`
    pub unpushed: Option<u32>,
    /// commits the branch has over its base: 0 = a pull request would be
    /// empty; None = on the base itself, or no base resolves
    pub over_base: Option<u32>,
    /// uncommitted changes (first `MAX_FILES`)
    pub files: Vec<GitFile>,
    pub files_total: usize,
    /// https page of the `origin` remote, when it can be derived
    pub web: Option<String>,
    /// github | gitlab | bitbucket | other
    pub host: Option<String>,
    /// what a pull request would target: the worktree's base branch, else
    /// the remote's default branch
    pub base: Option<String>,
    /// the branch tracks a contributor's fork or a pull / merge request's own
    /// head ([`review_tracking`]): a push goes to origin, not to that request
    pub review: bool,
    /// the GitHub CLI is installed (pull requests without a browser)
    pub gh: bool,
    /// the GitLab CLI is installed (merge requests, pipelines: gitlab.rs)
    pub glab: bool,
    /// what the index holds against HEAD (git_stage.rs: Unstage, Commit
    /// staged), first `MAX_FILES`
    pub staged: Vec<GitFile>,
    /// what the work tree holds against the index, untracked files as `?`
    /// (git_stage.rs: Stage, Discard), first `MAX_FILES`
    pub unstaged: Vec<GitFile>,
}

const MAX_FILES: usize = 500;

pub struct Out {
    pub ok: bool,
    /// the exit code (None = ended by a signal); `gh` tells apart "failed" (1)
    /// from "needs a login" (4) and "checks pending" (8) by it
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl Out {
    /// the tool's own words for a failure (its last lines)
    pub(crate) fn error(&self, what: &str) -> String {
        let text = if self.stderr.trim().is_empty() { &self.stdout } else { &self.stderr };
        let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        let tail = lines[lines.len().saturating_sub(4)..].join("\n");
        if tail.is_empty() {
            format!("{what} failed")
        } else {
            tail
        }
    }
}

/// A repository's own `core.fsmonitor` is a command git runs on status-like
/// calls; a hostile checkout could use it. Set through the environment so it
/// also reaches git run by `gh`, appended after any GIT_CONFIG_COUNT entries
/// already inherited.
fn no_fsmonitor(c: &mut Command, extra: &[(String, String)]) {
    let n: usize = std::env::var("GIT_CONFIG_COUNT").ok().and_then(|v| v.trim().parse().ok()).unwrap_or(0);
    c.env(format!("GIT_CONFIG_KEY_{n}"), "core.fsmonitor").env(format!("GIT_CONFIG_VALUE_{n}"), "false");
    // config pairs through the environment, not `-c key=value`: a subsection
    // may hold `=` itself, which `-c` would split at
    for (i, (k, v)) in extra.iter().enumerate() {
        c.env(format!("GIT_CONFIG_KEY_{}", n + 1 + i), k).env(format!("GIT_CONFIG_VALUE_{}", n + 1 + i), v);
    }
    c.env("GIT_CONFIG_COUNT", (n + 1 + extra.len()).to_string());
}

/// `program args` in `dir`: no shell, no terminal to prompt on, killed (with
/// what it started — ssh under git push) after `timeout`.
pub fn run(program: &Path, dir: &Path, args: &[&str], timeout: Duration) -> Result<Out, String> {
    run_with(program, dir, args, timeout, &[], None)
}

/// [`run`] with these environment variables taken out of the child's.
pub fn run_without(program: &Path, dir: &Path, args: &[&str], timeout: Duration, remove: &[&str]) -> Result<Out, String> {
    run_env(program, dir, args, timeout, &[], None, remove)
}

/// [`run`] with extra command-scope config pairs and, when `input` is set,
/// those bytes on stdin (`git apply -`).
fn run_with(
    program: &Path,
    dir: &Path,
    args: &[&str],
    timeout: Duration,
    config: &[(String, String)],
    input: Option<&[u8]>,
) -> Result<Out, String> {
    run_env(program, dir, args, timeout, config, input, &[])
}

fn run_env(
    program: &Path,
    dir: &Path,
    args: &[&str],
    timeout: Duration,
    config: &[(String, String)],
    input: Option<&[u8]>,
    remove: &[&str],
) -> Result<Out, String> {
    let mut c = Command::new(program);
    for k in remove {
        c.env_remove(k);
    }
    crate::engine::no_console_window_std(&mut c);
    no_fsmonitor(&mut c, config);
    c.current_dir(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        // glab (gitlab.rs): no prompt, no update check, no telemetry
        .env("NO_PROMPT", "1")
        .env("GLAB_CHECK_UPDATE", "false")
        .env("GLAB_SEND_TELEMETRY", "false")
        // status must not take index.lock while an agent writes files
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("LC_ALL", "C")
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        c.process_group(0);
    }
    let mut child = c.spawn().map_err(|e| format!("{}: {e}", program.display()))?;
    // written from a thread: a patch larger than the pipe would block
    // against git's own output otherwise
    let t_in = match (input, child.stdin.take()) {
        (Some(bytes), Some(mut si)) => {
            let bytes = bytes.to_vec();
            Some(std::thread::spawn(move || {
                use std::io::Write;
                let _ = si.write_all(&bytes);
            }))
        }
        _ => None,
    };
    // drain both pipes while waiting — a full pipe would block the child —
    // into buffers this call can read without the threads having finished
    let (out_buf, out_done, out_cut) = drain(child.stdout.take().expect("piped"), MAX_OUTPUT);
    let (err_buf, err_done, _) = drain(child.stderr.take().expect("piped"), MAX_OUTPUT);
    let start = Instant::now();
    // looked at every 1 ms at first, then less often up to every 15 ms: a
    // flat 15 ms rounded every quick git call (5-10 ms of work) up to 15-30
    let mut nap = Duration::from_millis(1);
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) if start.elapsed() > timeout => {
                crate::kill_tree(child.id());
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{} timed out", program.file_name().unwrap_or_default().to_string_lossy()));
            }
            Ok(None) => {
                std::thread::sleep(nap);
                nap = (nap * 2).min(WAIT_POLL_MAX);
            }
            Err(e) => return Err(e.to_string()),
        }
    };
    // the command ended; what it started (a hook's background job, a
    // credential helper) may hold the pipes open a moment longer. Past that it
    // is stopped, or the call — and the branch-folder lock a caller may hold —
    // waited for it for good
    let closed = || out_done.load(std::sync::atomic::Ordering::SeqCst) && err_done.load(std::sync::atomic::Ordering::SeqCst);
    // the reader threads usually reach the end within a millisecond of the
    // exit: looked at every 1 ms at first, not a flat 10 ms
    let wait_closed = |limit: Duration| {
        let until = Instant::now() + limit;
        let mut nap = Duration::from_millis(1);
        while !closed() && Instant::now() < until {
            std::thread::sleep(nap);
            nap = (nap * 2).min(Duration::from_millis(10));
        }
    };
    wait_closed(DRAIN_GRACE);
    if !closed() {
        crate::kill_tree_hard(child.id());
        wait_closed(Duration::from_millis(500));
    }
    // the input thread ends with the pipe; never waited on past the grace
    drop(t_in);
    if out_cut.load(std::sync::atomic::Ordering::SeqCst) {
        return Err(format!("{} printed more than can be shown", program.file_name().unwrap_or_default().to_string_lossy()));
    }
    let take = |b: &std::sync::Arc<std::sync::Mutex<Vec<u8>>>| String::from_utf8_lossy(&b.lock().unwrap_or_else(|e| e.into_inner())).into_owned();
    Ok(Out { ok: status.success(), code: status.code(), stdout: take(&out_buf), stderr: take(&err_buf) })
}

/// How long the pipes may stay open after the command exited (see `run_with`).
const DRAIN_GRACE: Duration = Duration::from_millis(1500);

/// The longest nap between two looks at a running command (`run_env`).
const WAIT_POLL_MAX: Duration = Duration::from_millis(15);

/// Reads `r` to its end on a thread, into a buffer the caller can read at any
/// time; the flag says the end was reached.
#[allow(clippy::type_complexity)]
/// Keeps at most `cap` bytes; past that it reads on and drops (the command
/// must not block on a full pipe) and sets the third flag
/// (before, a diff of a huge file was held whole in memory).
fn drain<R: Read + Send + 'static>(mut r: R, cap: usize) -> (std::sync::Arc<std::sync::Mutex<Vec<u8>>>, std::sync::Arc<std::sync::atomic::AtomicBool>, std::sync::Arc<std::sync::atomic::AtomicBool>) {
    let buf = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let cut = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (b, d, c) = (buf.clone(), done.clone(), cut.clone());
    std::thread::spawn(move || {
        let mut chunk = [0u8; 8192];
        loop {
            match r.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut b = b.lock().unwrap_or_else(|e| e.into_inner());
                    let room = cap.saturating_sub(b.len());
                    if n > room {
                        c.store(true, std::sync::atomic::Ordering::SeqCst);
                    }
                    b.extend_from_slice(&chunk[..n.min(room)]);
                }
            }
        }
        d.store(true, std::sync::atomic::Ordering::SeqCst);
    });
    (buf, done, cut)
}

/// the most a git call's output is kept (stdout and stderr each)
pub(crate) const MAX_OUTPUT: usize = 64 << 20;

/// `cmd.output()` with each pipe kept to `cap` bytes; None when it couldn't
/// start or printed more than that (checkpoint.rs's own git calls).
pub(crate) fn output_capped(cmd: &mut Command, cap: usize) -> Option<std::process::Output> {
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().ok()?;
    let (out, out_done, out_cut) = drain(child.stdout.take()?, cap);
    let (err, err_done, _) = drain(child.stderr.take()?, cap);
    let status = child.wait().ok()?;
    let until = Instant::now() + DRAIN_GRACE;
    while !(out_done.load(std::sync::atomic::Ordering::SeqCst) && err_done.load(std::sync::atomic::Ordering::SeqCst)) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(5));
    }
    if out_cut.load(std::sync::atomic::Ordering::SeqCst) {
        return None;
    }
    let take = |b: &std::sync::Arc<std::sync::Mutex<Vec<u8>>>| std::mem::take(&mut *b.lock().unwrap_or_else(|e| e.into_inner()));
    Some(std::process::Output { status, stdout: take(&out), stderr: take(&err) })
}

/// The git every call here runs: the one checkpoints run
/// (`checkpoint::git_program`), so a GUI launch on macOS skips the
/// `/usr/bin/git` xcrun stub (~8 ms a spawn) once that stub ran fine, and
/// Source Control's read after each send and `done` (status, config,
/// rev-parse, remote, default branch) spawns the real binary. Measured
/// 2026-12-09 (`info_timing`, this repository, the two builds alternated
/// 4 times): `info` median 107-124 ms with the stub, 102-107 ms without.
/// On Windows it is plain `git`, as before.
fn git_bin() -> Result<PathBuf, String> {
    if !crate::checkpoint::available() {
        return Err(GIT_MISSING.into());
    }
    Ok(PathBuf::from(crate::checkpoint::git_program()))
}

/// No git on this computer: what the Changes panel gets (lib/backend-codes.ts
/// says how to install it).
pub const GIT_MISSING: &str = "git:missing";

/// The folder is the person's, but its `.git/config` may not be (an unpacked
/// archive, a copied project, a file an agent wrote): `core.fsmonitor` is a
/// command git runs by itself on status / ls-files / add, so it is switched
/// off for every call.
/// On every git call: no fsmonitor command, and never into submodules on a
/// write (a submodule's own hooks and config are in no consent fingerprint).
const SAFE_CONFIG: [&str; 8] = ["-c", "core.longpaths=true", "-c", "core.fsmonitor=false", "-c", "submodule.recurse=false", "-c", "push.recurseSubmodules=no"];

pub fn git(dir: &Path, args: &[&str], timeout: Duration) -> Result<Out, String> {
    let mut full: Vec<&str> = SAFE_CONFIG.to_vec();
    full.extend_from_slice(args);
    run(&git_bin()?, dir, &full, timeout)
}

/// The repository's own clean / process filter commands
/// (`filter.<name>.clean|process` in `.git/config`, a worktree config or a
/// file they include) as config pairs that switch them off: an empty value
/// is "no filter" to git, and `required=false` keeps a required filter that
/// is now missing from failing the call. git runs clean filters on `status`
/// for stat-dirty files, so an agent that writes `.git/config` could
/// otherwise have a command run just by the Changes panel reloading. A key
/// whose value equals the person's own (global / system) setting is left
/// alone (git-lfs installed globally and copied into the repository),
/// unless the repository names an `lfs.extension` (see [`filter_overrides`]).
fn repo_filter_overrides(dir: &Path) -> Vec<(String, String)> {
    let Ok(o) = git(dir, &["config", "--show-scope", "--includes", "--null", "--list"], LOCAL) else {
        return Vec::new();
    };
    if !o.ok {
        return Vec::new();
    }
    // scope NUL key LF value NUL
    let mut entries: Vec<(&str, &str, &str)> = Vec::new();
    let mut parts = o.stdout.split('\0');
    while let (Some(scope), Some(kv)) = (parts.next(), parts.next()) {
        let (k, v) = kv.split_once('\n').unwrap_or((kv, ""));
        entries.push((scope, k, v));
    }
    filter_overrides(&entries)
}

/// [`repo_filter_overrides`] over the listed `(scope, key, value)` entries.
/// git-lfs runs the `lfs.extension.<name>.clean` commands it finds in the
/// repository's config while it cleans a file, so the person's own global
/// git-lfs filter ran a planted one on a status read (checked with git-lfs
/// 3.8). With such a key in the repository every filter is
/// off for the read, the person's own too (a stat-dirty LFS file may then
/// list as changed).
fn filter_overrides(entries: &[(&str, &str, &str)]) -> Vec<(String, String)> {
    let repo_scope = |s: &str| matches!(s, "local" | "worktree");
    let own = |key: &str, value: &str| entries.iter().any(|&(s, k, v)| !repo_scope(s) && k == key && v == value);
    let lfs_extension =
        entries.iter().any(|&(s, k, v)| repo_scope(s) && k.to_ascii_lowercase().starts_with("lfs.extension.") && !own(k, v));
    let mut out: Vec<(String, String)> = Vec::new();
    for &(scope, key, value) in entries {
        let lower = key.to_ascii_lowercase();
        let Some(rest) = key.get("filter.".len()..).filter(|_| lower.starts_with("filter.")) else {
            continue;
        };
        let Some((name, var)) = rest.rsplit_once('.') else {
            continue;
        };
        let var = var.to_ascii_lowercase();
        if !matches!(var.as_str(), "clean" | "process") {
            continue;
        }
        if !lfs_extension && (!repo_scope(scope) || own(key, value)) {
            continue;
        }
        out.push((format!("filter.{name}.{var}"), String::new()));
        out.push((format!("filter.{name}.required"), "false".into()));
    }
    out.sort();
    out.dedup();
    out
}

/// A git call that only reads (status, diff, log): [`git`] with the
/// repository's own filter commands switched off ([`repo_filter_overrides`]),
/// none of its hooks and no signature check on `log` (`log.showSignature` +
/// a repository's `gpg.program` would run a program for any commit carrying
/// a signature header). Commit / push keep their filters and hooks, behind
/// [`check_consent`].
pub(crate) fn git_read(dir: &Path, args: &[&str], timeout: Duration) -> Result<Out, String> {
    let mut full: Vec<&str> = SAFE_CONFIG.to_vec();
    full.extend_from_slice(args);
    let mut config = repo_filter_overrides(dir);
    config.push(("log.showSignature".into(), "false".into()));
    // `git diff` looks into every populated submodule to tell whether it is
    // dirty, with the submodule's own config: a clean filter an agent wrote
    // into `.git/modules/<name>/config` ran on the panel's read (checked on
    // git 2.50). Only a moved submodule commit shows.
    // A submodule's own `ignore` (`.gitmodules`, `submodule.<name>.ignore`)
    // outranks this default, so every diff read also passes
    // `--ignore-submodules=dirty` on its command line.
    config.push(("diff.ignoreSubmodules".into(), "dirty".into()));
    // no hook of the repository: `git diff` refreshes a stat-dirty index and
    // writes it, and that runs `post-index-change` (GIT_OPTIONAL_LOCKS stops
    // only status's refresh; checked on git 2.50). A
    // folder that couldn't be made holds no hooks either.
    let no_hooks = no_hooks_dir().unwrap_or_else(|_| crate::store::app_dir().join("no-hooks"));
    config.push(("core.hooksPath".into(), no_hooks.to_string_lossy().into_owned()));
    run_with(&git_bin()?, dir, &full, timeout, &config, None)
}

/// [`git`] with `input` on stdin (git_stage.rs: `git apply -` of one hunk).
pub(crate) fn git_input(dir: &Path, args: &[&str], input: &[u8], timeout: Duration) -> Result<Out, String> {
    let mut full: Vec<&str> = SAFE_CONFIG.to_vec();
    full.extend_from_slice(args);
    run_with(&git_bin()?, dir, &full, timeout, &[], Some(input))
}

/// An empty folder to use as `core.hooksPath` for the calls that must run
/// none of a repository's hooks (git finds nothing to run there).
fn no_hooks_dir() -> Result<PathBuf, String> {
    let d = crate::store::app_dir().join("no-hooks");
    std::fs::create_dir_all(&d).map_err(|e| format!("{}: {e}", d.display()))?;
    Ok(d)
}

/// Clean-up calls (a worktree's removal, its branch): no hook of the
/// repository runs and its clean / process filters are off. Making a branch
/// folder may run the repository's own setup once the person allowed it
/// ([`check_consent`] with [`GitAction::Worktree`]); taking one away never
/// does, so a hook planted since can't run on a delete either.
fn git_cleanup(dir: &Path, args: &[&str], timeout: Duration) -> Result<Out, String> {
    let mut full: Vec<&str> = SAFE_CONFIG.to_vec();
    full.extend_from_slice(args);
    let mut config = repo_filter_overrides(dir);
    config.push(("core.hooksPath".into(), no_hooks_dir()?.to_string_lossy().into_owned()));
    run_with(&git_bin()?, dir, &full, timeout, &config, None)
}

/// stdout of a git call that must succeed, trimmed
fn git_ok(dir: &Path, args: &[&str], timeout: Duration, what: &str) -> Result<String, String> {
    let o = git(dir, args, timeout)?;
    if o.ok {
        Ok(o.stdout.trim().to_string())
    } else {
        Err(o.error(what))
    }
}

/// The top folder of the work tree `dir` is in.
pub fn repo_root(dir: &Path) -> Option<PathBuf> {
    git_ok(dir, &["rev-parse", "--show-toplevel"], LOCAL, "git").ok().map(PathBuf::from)
}

/// [`repo_root`], or why there is none: no git, or no repository.
pub fn repo_root_or_why(dir: &Path) -> Result<PathBuf, String> {
    git_bin()?;
    repo_root(dir).ok_or_else(|| "this folder isn't in a git repository".to_string())
}

/// `git status --porcelain=v2 --branch -z` → the branch line fields and the
/// changed files.
pub fn parse_status(out: &str) -> GitInfo {
    let mut info = GitInfo { repo: true, ..Default::default() };
    let mut fields = out.split('\0').peekable();
    while let Some(f) = fields.next() {
        if f.is_empty() {
            continue;
        }
        if let Some(rest) = f.strip_prefix("# ") {
            let (k, v) = rest.split_once(' ').unwrap_or((rest, ""));
            match k {
                "branch.oid" if v != "(initial)" => info.head = Some(v.chars().take(8).collect()),
                "branch.head" if v != "(detached)" => info.branch = Some(v.to_string()),
                "branch.upstream" => info.upstream = Some(v.to_string()),
                "branch.ab" => {
                    for part in v.split_whitespace() {
                        if let Some(n) = part.strip_prefix('+') {
                            info.ahead = n.parse().unwrap_or(0);
                        } else if let Some(n) = part.strip_prefix('-') {
                            info.behind = n.parse().unwrap_or(0);
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        let kind = f.chars().next().unwrap_or(' ');
        // XY: the index against HEAD, the work tree against the index
        let (status, path, xy, from) = match kind {
            // 1 XY sub mH mI mW hH hI path
            '1' => {
                let parts: Vec<&str> = f.splitn(9, ' ').collect();
                let xy = parts.get(1).copied().unwrap_or("..");
                (xy_status(xy), parts.get(8).copied().unwrap_or(""), xy, None)
            }
            // 2 XY sub mH mI mW hH hI Xscore path, then the old path
            '2' => {
                let parts: Vec<&str> = f.splitn(10, ' ').collect();
                let from = fields.next().filter(|p| !p.is_empty()).map(str::to_string);
                ("R".to_string(), parts.get(9).copied().unwrap_or(""), parts.get(1).copied().unwrap_or(".."), from)
            }
            // u XY sub m1 m2 m3 mW h1 h2 h3 path
            'u' => {
                let parts: Vec<&str> = f.splitn(11, ' ').collect();
                ("U".to_string(), parts.get(10).copied().unwrap_or(""), "UU", None)
            }
            '?' => ("A".to_string(), f.get(2..).unwrap_or(""), "??", None),
            _ => continue,
        };
        if path.is_empty() {
            continue;
        }
        info.files_total += 1;
        if info.files.len() < MAX_FILES {
            info.files.push(GitFile { path: path.to_string(), status, from: None });
        }
        let one = |status: &str, from: Option<String>| GitFile { path: path.to_string(), status: status.into(), from };
        match kind {
            // a conflict is resolved by staging the file: it waits in Changes
            'u' if info.unstaged.len() < MAX_FILES => info.unstaged.push(one("U", None)),
            '?' if info.unstaged.len() < MAX_FILES => info.unstaged.push(one("?", None)),
            'u' | '?' => {}
            _ => {
                let (x, y) = (xy.chars().next().unwrap_or('.'), xy.chars().nth(1).unwrap_or('.'));
                // a `2` line's old path belongs to the side that renamed: X =
                // R / C is the index against HEAD, Y = R the work tree against
                // the index (status reports that only for a path marked with
                // `git add -N`, so the new path is a file git keeps no copy of)
                if x != '.' && info.staged.len() < MAX_FILES {
                    info.staged.push(one(side_status(x), from.clone().filter(|_| matches!(x, 'R' | 'C'))));
                }
                if y != '.' && info.unstaged.len() < MAX_FILES {
                    info.unstaged.push(one(side_status(y), from.filter(|_| y == 'R')));
                }
            }
        }
    }
    info
}

/// One side of a status XY pair as the panel's letter.
fn side_status(c: char) -> &'static str {
    match c {
        'A' | 'C' => "A",
        'D' => "D",
        'R' => "R",
        _ => "M",
    }
}

fn xy_status(xy: &str) -> String {
    let (x, y) = (xy.chars().next().unwrap_or('.'), xy.chars().nth(1).unwrap_or('.'));
    if x == 'A' {
        "A".into()
    } else if x == 'D' || y == 'D' {
        "D".into()
    } else if x == 'R' || x == 'C' {
        "R".into()
    } else {
        "M".into()
    }
}

/// The https page of a remote URL (`git@host:o/r.git`, `ssh://git@host:22/o/r`,
/// `https://user@host/o/r.git`) and which host it is.
pub fn web_url(remote: &str) -> Option<(String, String)> {
    let r = remote.trim();
    let (host, path) = if let Some(rest) = r.strip_prefix("git@") {
        rest.split_once(':')?
    } else {
        let rest = r
            .strip_prefix("ssh://")
            .or_else(|| r.strip_prefix("https://"))
            .or_else(|| r.strip_prefix("http://"))?;
        let rest = rest.rsplit_once('@').map(|(_, h)| h).unwrap_or(rest);
        rest.split_once('/')?
    };
    let host = host.split(':').next()?; // an ssh port
    let path = path.trim_end_matches('/').trim_end_matches(".git");
    if host.is_empty() || path.is_empty() || !path.contains('/') {
        return None;
    }
    let kind = if host.contains("github") {
        "github"
    } else if host.contains("gitlab") {
        "gitlab"
    } else if host.contains("bitbucket") {
        "bitbucket"
    } else {
        "other"
    };
    Some((format!("https://{host}/{path}"), kind.to_string()))
}

/// The page that opens a pull / merge request of `branch` into `base`.
pub fn compare_url(web: &str, host: &str, base: &str, branch: &str) -> String {
    let enc = |s: &str| s.replace('%', "%25").replace('#', "%23").replace('?', "%3F").replace('&', "%26");
    match host {
        "github" => format!("{web}/compare/{}...{}?expand=1", enc(base), enc(branch)),
        "gitlab" => format!(
            "{web}/-/merge_requests/new?merge_request[source_branch]={}&merge_request[target_branch]={}",
            enc(branch),
            enc(base)
        ),
        "bitbucket" => format!("{web}/pull-requests/new?source={}&dest={}", enc(branch), enc(base)),
        _ => web.to_string(),
    }
}

/// The remote's default branch (`origin/HEAD`), else main / master if one exists.
pub(crate) fn default_branch(dir: &Path) -> Option<String> {
    if let Ok(s) = git_ok(dir, &["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], LOCAL, "git") {
        return s.strip_prefix("origin/").map(str::to_string).or(Some(s));
    }
    ["main", "master"]
        .into_iter()
        .find(|b| git(dir, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{b}")], LOCAL).is_ok_and(|o| o.ok))
        .map(str::to_string)
}

pub fn gh_bin() -> Option<PathBuf> {
    crate::engine::which("gh")
}

pub fn glab_bin() -> Option<PathBuf> {
    crate::engine::which("glab")
}

/// The status every list of changes is read from.
/// `--ignore-submodules=dirty`: git would otherwise run `status` inside
/// every nested repository, with ITS config and filters (the overrides
/// only know this repository's). A submodule that moved to another commit
/// still shows; edits inside one don't. `--untracked-files=normal`: a person's
/// `status.showUntrackedFiles=no` would hide new files that Commit takes.
pub(crate) const STATUS_ARGS: [&str; 6] = ["status", "--porcelain=v2", "--branch", "-z", "--ignore-submodules=dirty", "--untracked-files=normal"];

/// Everything the source-control section shows for `dir`.
pub fn info(dir: &Path, worktree: Option<&Worktree>) -> Result<GitInfo, String> {
    let o = git_read(dir, &STATUS_ARGS, LOCAL)?;
    if !o.ok {
        // not a repository (or git refuses it): the panel says so
        return Ok(GitInfo { gh: gh_bin().is_some(), glab: glab_bin().is_some(), ..Default::default() });
    }
    let mut i = parse_status(&o.stdout);
    i.root = repo_root(dir).map(|p| p.to_string_lossy().into_owned());
    let origin = git_ok(dir, &["remote", "get-url", "origin"], LOCAL, "git").ok();
    if let Some(url) = &origin {
        if let Some((web, host)) = web_url(url) {
            i.web = Some(web);
            i.host = Some(host);
        }
    }
    i.base = worktree.map(|w| pr_target(dir, &w.base)).or_else(|| default_branch(dir));
    if let Some(branch) = i.branch.as_deref() {
        i.review = review_tracking(dir, branch).is_some();
        let count = |args: &[&str]| git_ok(dir, args, LOCAL, "git").ok().and_then(|s| s.trim().parse().ok());
        // (`branch.ab` is missing when the upstream itself is)
        if origin.is_some() && (i.upstream.is_none() || !o.stdout.contains("# branch.ab ")) {
            i.unpushed = count(&["rev-list", "--count", "HEAD", "--not", "--remotes"]);
        }
        if let Some(base) = i.base.as_deref().filter(|b| Some(*b) != i.branch.as_deref()) {
            // the remote's copy first: work committed on the local base by
            // mistake and then branched off is still new to the pull request
            i.over_base = count(&["rev-list", "--count", &format!("refs/remotes/origin/{base}..HEAD"), "--"]).or_else(|| {
                let b = crate::git_scope::branch_base(dir, worktree.map(|w| w.base.as_str()))?;
                count(&["rev-list", "--count", &format!("{b}..HEAD"), "--"])
            });
        }
    }
    i.gh = gh_bin().is_some();
    i.glab = glab_bin().is_some();
    Ok(i)
}

/// What a pull request of a worktree cut from `base` targets: a branch of
/// origin's (`origin/x`, a base the New session dialog offers) is `x` on the
/// remote — unless a local branch has that very name.
pub(crate) fn pr_target(dir: &Path, base: &str) -> String {
    let local = |b: &str| git(dir, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{b}")], LOCAL).is_ok_and(|o| o.ok);
    match base.strip_prefix("origin/") {
        Some(rest) if !local(base) => rest.to_string(),
        _ => base.to_string(),
    }
}

/// Which action asks: what a commit runs (hooks, filters on `add`, the
/// signing program) differs from what a push runs (pre-push, ssh /
/// credential helpers, where it goes) and from what making a branch folder
/// runs (post-checkout / reference-transaction hooks, smudge filters).
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum GitAction {
    Commit,
    Push,
    /// `git worktree add` (a session's own branch)
    Worktree,
    /// `git fetch` (a pull request's head, the PR inbox): the remote's
    /// programs (ssh, credential helpers, upload-pack, insteadOf) and hooks
    Fetch,
}

impl GitAction {
    fn key(self) -> &'static str {
        match self {
            GitAction::Commit => "commit",
            GitAction::Push => "push",
            GitAction::Worktree => "worktree",
            GitAction::Fetch => "fetch",
        }
    }
}

/// Repository-scope config keys that name a program git runs (or that pull
/// in more config, or send the data elsewhere). Only the repository's own
/// files (`--local`, `--worktree`, and what they include) count: an agent
/// can write `.git/config`, not the person's `~/.gitconfig`.
fn command_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    let last = k.rsplit('.').next().unwrap_or("");
    k.starts_with("include.")
        || k.starts_with("includeif.")
        || matches!(
            k.as_str(),
            "core.sshcommand" | "core.askpass" | "core.hookspath" | "core.gitproxy" | "gpg.program" | "http.proxy"
                | "credential.helper"
        )
        || (k.starts_with("credential.") && last == "helper")
        || (k.starts_with("gpg.") && last == "program")
        || (k.starts_with("filter.") && matches!(last, "clean" | "smudge" | "process"))
        || (k.starts_with("merge.") && last == "driver")
        || (k.starts_with("remote.") && matches!(last, "uploadpack" | "receivepack" | "proxy" | "vcs"))
        || (k.starts_with("url.") && matches!(last, "insteadof" | "pushinsteadof"))
        // the proxy, the address and the TLS trust of an https connection
        // (`http.curloptResolve` + `sslVerify=false` hands the credential
        // helper's secret for the host to another server)
        || (k.starts_with("http.") && matches!(last, "proxy" | "curloptresolve" | "sslverify" | "sslcainfo" | "sslcapath"))
        // run through the shell: listing an alternate's refs (a fetch), and
        // deciding what gc keeps (commit and fetch start an automatic gc).
        // Both checked on git 2.50
        || matches!(k.as_str(), "core.alternaterefscommand" | "gc.recentobjectshook")
        || lfs_key(&k)
        || k.starts_with("protocol.")
        // the key command of an ssh-signed commit (runs when no
        // user.signingKey is set), config-defined hooks, external diff /
        // textconv programs and the editors / pager git can start
        || k == "gpg.ssh.defaultkeycommand"
        || (k.starts_with("hook.") && last == "command")
        || k == "diff.external"
        || (k.starts_with("diff.") && matches!(last, "command" | "textconv"))
        || matches!(k.as_str(), "core.editor" | "sequence.editor" | "core.pager")
}

/// git-lfs's own keys (it reads the repository's config too): an
/// extension's clean / smudge command, a custom transfer program, and where
/// LFS objects go with the person's credentials. `k` is lowercase.
fn lfs_key(k: &str) -> bool {
    let last = k.rsplit('.').next().unwrap_or("");
    (k.starts_with("lfs.extension.") && matches!(last, "clean" | "smudge"))
        || (k.starts_with("lfs.customtransfer.") && last == "path")
        || matches!(k, "lfs.url" | "lfs.pushurl")
        || (k.starts_with("remote.") && matches!(last, "lfsurl" | "lfspushurl"))
}

/// The keys that matter when git makes a branch folder (`worktree add`: the
/// checkout runs smudge / process filters, git-lfs's with its own keys, and
/// `core.hooksPath` redirects the hooks it runs); included files are
/// expanded by the listing itself.
fn worktree_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    let last = k.rsplit('.').next().unwrap_or("");
    k == "core.hookspath" || (k.starts_with("filter.") && matches!(last, "clean" | "smudge" | "process")) || lfs_key(&k)
}

/// The hooks git would run in `dir` (any hook: `add`, a ref update and a
/// gc run some too): files in the effective hooks folder (`core.hooksPath`
/// honoured) except git's `.sample`s; on macOS only executable ones — git
/// skips the others. `(name, sha256 of the content)`.
fn active_hooks(dir: &Path) -> Vec<(String, String)> {
    use sha2::{Digest, Sha256};
    let Ok(out) = git_ok(dir, &["rev-parse", "--path-format=absolute", "--git-path", "hooks"], LOCAL, "git") else {
        return Vec::new();
    };
    let hooks = dir.join(out);
    let Ok(entries) = std::fs::read_dir(&hooks) else {
        return Vec::new();
    };
    let mut found: Vec<(String, String)> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let meta = std::fs::metadata(e.path()).ok()?;
            if !meta.is_file() || name.ends_with(".sample") || name.starts_with('.') {
                return None;
            }
            #[cfg(not(target_os = "windows"))]
            {
                use std::os::unix::fs::PermissionsExt;
                if meta.permissions().mode() & 0o111 == 0 {
                    return None;
                }
            }
            let bytes = std::fs::read(e.path()).ok()?;
            Some((name, hex(&Sha256::digest(&bytes))))
        })
        .collect();
    found.sort();
    found
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The repository's own config keys `wanted` accepts, `key=value` (sorted).
fn command_config(dir: &Path, wanted: fn(&str) -> bool) -> Vec<String> {
    let mut found = Vec::new();
    for scope in ["--local", "--worktree"] {
        // --worktree without extensions.worktreeConfig reads the local file
        // again; duplicates are folded below
        let Ok(o) = git(dir, &["config", scope, "--includes", "--null", "--list"], LOCAL) else {
            continue;
        };
        if !o.ok {
            continue;
        }
        for entry in o.stdout.split('\0') {
            let (k, v) = entry.split_once('\n').unwrap_or((entry, ""));
            if !k.is_empty() && wanted(k) {
                found.push(format!("{k}={v}"));
            }
        }
    }
    found.sort();
    found.dedup();
    found
}

/// What the person is asked to allow before Renviel runs a commit or push
/// in their repository: hooks, command config, and for a push where it goes.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct GitConsent {
    pub action: String,
    /// hook names (`pre-commit`, …)
    pub hooks: Vec<String>,
    /// `key=value` lines of the repository's command config
    pub config: Vec<String>,
    /// push: every URL `git push origin` sends to, one per line
    pub destination: Option<String>,
    /// sha256 of all of the above (hook contents included); the person
    /// allows this exact set
    pub fingerprint: String,
}

/// Every URL a push of `origin` goes to: git sends the branch to each
/// `remote.origin.pushurl` (else each `remote.origin.url`), and
/// `get-url --push` alone lists only the first.
fn push_destinations(dir: &Path) -> Vec<String> {
    git_ok(dir, &["remote", "get-url", "--push", "--all", "origin"], LOCAL, "git")
        .map(|s| s.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect())
        .unwrap_or_default()
}

pub fn consent(dir: &Path, action: GitAction) -> GitConsent {
    use sha2::{Digest, Sha256};
    let hooks = active_hooks(dir);
    let config = command_config(dir, if action == GitAction::Worktree { worktree_key } else { command_key });
    let urls = if action == GitAction::Push { push_destinations(dir) } else { Vec::new() };
    let mut h = Sha256::new();
    h.update(action.key());
    for (name, sum) in &hooks {
        h.update(format!("\0hook {name} {sum}"));
    }
    for line in &config {
        h.update(format!("\0config {line}"));
    }
    // one entry each (a single URL hashes as it always did)
    for u in &urls {
        h.update(format!("\0dest {u}"));
    }
    GitConsent {
        action: action.key().into(),
        hooks: hooks.into_iter().map(|(n, _)| n).collect(),
        config,
        destination: (!urls.is_empty()).then(|| urls.join("\n")),
        fingerprint: hex(&h.finalize()),
    }
}

impl GitConsent {
    /// Nothing that runs a program of the repository's and nothing to send
    /// anywhere: no question to ask.
    fn needs_asking(&self) -> bool {
        !self.hooks.is_empty() || !self.config.is_empty() || self.destination.is_some()
    }
}

/// `~/.renviel/git-trust.json`: repository (its common git folder, so all
/// worktrees of one repo share it) → action → the fingerprint the person
/// last allowed.
type TrustFile = std::collections::HashMap<String, std::collections::HashMap<String, String>>;

fn trust_path() -> PathBuf {
    crate::store::app_dir().join("git-trust.json")
}

fn repo_key(dir: &Path) -> Option<String> {
    let common = git_ok(dir, &["rev-parse", "--path-format=absolute", "--git-common-dir"], LOCAL, "git").ok()?;
    let p = std::fs::canonicalize(dir.join(&common)).unwrap_or_else(|_| dir.join(common));
    Some(p.to_string_lossy().into_owned())
}

/// Error prefix of a refused commit / push; JSON [`GitConsent`] follows.
pub const CONSENT_ERR: &str = "git:confirm:";

/// Refuses with [`CONSENT_ERR`] unless the person allowed exactly what the
/// repository would run now: earlier (the trust file) or in this call
/// (`allow` = the fingerprint they were shown, which is then remembered).
/// A repository with no hooks, no command config and nothing to push to is
/// never asked about. An agent that plants a hook or a `core.sshCommand`
/// (any mode that can write `.git`) changes the fingerprint, so the next
/// Commit / Push asks again instead of running it with the person's rights.
pub(crate) fn check_consent(dir: &Path, action: GitAction, allow: Option<&str>) -> Result<(), String> {
    let c = consent(dir, action);
    if !c.needs_asking() {
        return Ok(());
    }
    let key = repo_key(dir).unwrap_or_else(|| dir.to_string_lossy().into_owned());
    // read, add, write as one step: two answers at once lost one
    static TRUST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _held = TRUST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut trust: TrustFile = crate::store::read_json(&trust_path()).unwrap_or_default();
    if trust.get(&key).and_then(|m| m.get(action.key())) == Some(&c.fingerprint) {
        return Ok(());
    }
    // a branch folder or a fetch runs a subset of what a commit or a push
    // runs: the person who allowed either, and nothing changed since,
    // allowed this too
    if matches!(action, GitAction::Worktree | GitAction::Fetch) {
        let known = trust.get(&key);
        let covered = [GitAction::Commit, GitAction::Push].into_iter().any(|a| {
            known.and_then(|m| m.get(a.key())).is_some_and(|fp| *fp == consent(dir, a).fingerprint)
        });
        if covered {
            return Ok(());
        }
    }
    if allow == Some(c.fingerprint.as_str()) {
        trust.entry(key).or_default().insert(action.key().into(), c.fingerprint);
        let _ = crate::store::create_private_dir(&crate::store::app_dir());
        crate::store::try_write_json(&trust_path(), &trust)?;
        return Ok(());
    }
    Err(format!("{CONSENT_ERR}{}", serde_json::to_string(&c).unwrap_or_default()))
}

/// [`check_consent`] for a push that isn't [`push_shown`] itself: the pull
/// request merge deletes the remote branch through `git push --delete`,
/// which runs the same pre-push hook, ssh and credential programs.
pub fn require_push_consent(dir: &Path, allow: Option<&str>) -> Result<(), String> {
    check_consent(dir, GitAction::Push, allow)
}

/// `git push origin --delete <branch>` (a merged pull request's branch), behind
/// the push consent. A branch the remote doesn't have any more is fine.
pub fn delete_remote_branch(dir: &Path, branch: &str, allow: Option<&str>) -> Result<(), String> {
    check_consent(dir, GitAction::Push, allow)?;
    let o = git(dir, &["push", "origin", "--delete", &format!("refs/heads/{branch}")], SLOW)?;
    if o.ok || o.stderr.contains("remote ref does not exist") {
        Ok(())
    } else {
        Err(o.error("git push --delete"))
    }
}

/// The refusal over a merge conflict that isn't resolved; the path follows.
pub const CONFLICT: &str = "git:conflict:";

/// The first path whose merge conflict isn't resolved yet. `git add -A` would
/// mark it resolved and the commit would hold its `<<<<<<<` lines, or drop the
/// other side without a word where git writes none (a binary file, one side
/// deleted it): such a path counts until it is staged. A file whose markers
/// are gone was fixed by hand and doesn't.
fn open_conflict(root: &Path) -> Result<Option<String>, String> {
    let read = |args: &[&str]| -> Result<String, String> {
        let o = git_read(root, args, LOCAL)?;
        if o.ok {
            Ok(o.stdout)
        } else {
            Err(o.error("git"))
        }
    };
    let list = read(&["ls-files", "--unmerged", "-z"])?;
    // `<mode> <object> <stage>\t<path>`: path → our side and theirs (the
    // object of a plain file, else None)
    let mut paths: Vec<(&str, [Option<&str>; 2])> = Vec::new();
    for (meta, path) in list.split('\0').filter_map(|e| e.split_once('\t')) {
        if paths.last().is_none_or(|(p, _)| *p != path) {
            paths.push((path, [None, None]));
        }
        let mut f = meta.split(' ');
        let (Some(mode), Some(object), Some(stage)) = (f.next(), f.next(), f.next()) else { continue };
        let side = match stage {
            "2" => 0,
            "3" => 1,
            _ => continue,
        };
        if let Some(last) = paths.last_mut().filter(|_| mode.starts_with("100")) {
            last.1[side] = Some(object);
        }
    }
    if paths.is_empty() {
        return Ok(None);
    }
    // `-merge` (common for lock files) or a merge driver: no markers either
    let names: String = paths.iter().map(|(p, _)| format!("{p}\0")).collect();
    let o = git_input(root, &["check-attr", "-z", "--stdin", "merge", "conflict-marker-size"], names.as_bytes(), LOCAL)?;
    if !o.ok {
        return Err(o.error("git check-attr"));
    }
    let fields: Vec<&str> = o.stdout.split('\0').collect();
    let attr = |path: &str, name: &str| fields.as_chunks::<3>().0.iter().find(|c| c[0] == path && c[1] == name).map_or("unspecified", |c| c[2]);
    for (path, sides) in &paths {
        let open = Some(path.to_string());
        let [Some(ours), Some(theirs)] = *sides else { return Ok(open) };
        if !matches!(attr(path, "merge"), "unspecified" | "set" | "text" | "union") {
            return Ok(open);
        }
        let full = root.join(path);
        let text = match std::fs::symlink_metadata(&full) {
            Ok(m) if m.is_file() => std::fs::read(&full).map_err(|e| format!("{path}: {e}"))?,
            // deleted by hand: resolved that way
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            _ => return Ok(open),
        };
        let (ours, theirs) = (read(&["cat-file", "blob", ours])?, read(&["cat-file", "blob", theirs])?);
        if [text.as_slice(), ours.as_bytes(), theirs.as_bytes()].into_iter().any(crate::git_stage::looks_binary) {
            return Ok(open);
        }
        let size = attr(path, "conflict-marker-size").parse().ok().filter(|n| *n > 0).unwrap_or(7);
        let text = String::from_utf8_lossy(&text);
        let mut marks = text.lines().filter(|l| marker(l, size)).peekable();
        if marks.peek().is_some() {
            // a line either side already had is its own text (a heading
            // underlined with `=======`)
            let known: std::collections::HashSet<&str> = ours.lines().chain(theirs.lines()).collect();
            if marks.any(|l| !known.contains(l)) {
                return Ok(open);
            }
        }
    }
    Ok(None)
}

/// A conflict marker line: `size` times `<`, `|`, `=` or `>`, then its end or
/// a space.
fn marker(line: &str, size: usize) -> bool {
    ['<', '|', '=', '>'].into_iter().any(|c| {
        let rest = line.trim_start_matches(c);
        line.len() - rest.len() == size && (rest.is_empty() || rest.starts_with(char::is_whitespace))
    })
}

/// Stages everything and commits it; the new commit's short id. `allow`:
/// see [`check_consent`]. Refused with [`CONFLICT`] while a merge conflict is
/// open ([`open_conflict`]).
pub fn commit_all(dir: &Path, message: &str, allow: Option<&str>) -> Result<String, String> {
    let msg = message.trim();
    if msg.is_empty() {
        return Err("empty commit message".into());
    }
    check_consent(dir, GitAction::Commit, allow)?;
    if let Some(path) = repo_root(dir).map(|r| open_conflict(&r)).transpose()?.flatten() {
        return Err(format!("{CONFLICT}{path}"));
    }
    let add = git(dir, &["add", "-A"], LOCAL)?;
    if !add.ok {
        return Err(add.error("git add"));
    }
    let c = git(dir, &["commit", "-m", msg], SLOW)?;
    if !c.ok {
        return Err(c.error("git commit"));
    }
    git_ok(dir, &["rev-parse", "--short", "HEAD"], LOCAL, "git")
}

/// A branch or base name read from `.git/HEAD`, config or a session record,
/// before it goes on a git command line: one that starts with `-` would be
/// read as an option (`refs/heads/--mirror` is a valid symbolic ref an agent
/// can write into `.git/HEAD`, and `git push origin --mirror` deletes the
/// remote's other branches).
pub(crate) fn plain_ref_name(name: &str, what: &str) -> Result<(), String> {
    if name.is_empty() {
        Err(format!("the {what} name is empty"))
    } else if name.starts_with('-') {
        Err(format!("the {what} name starts with '-' and could be read as an option: {name}"))
    } else {
        Ok(())
    }
}

/// Where `push` keeps what a branch tracked before it re-pointed it at
/// origin: `branch.<b>.<TRACKED_REMOTE>` / `.<TRACKED_MERGE>`.
pub const TRACKED_REMOTE: &str = "renviel-tracked-remote";
pub const TRACKED_MERGE: &str = "renviel-tracked-merge";

/// What the branch tracks (`branch.<b>.remote`, `branch.<b>.merge`) when it
/// names the branch's review: a branch of the same name on another remote
/// (a contributor's fork a maintainer checked out, `glab mr checkout` /
/// `gh pr checkout`), or a merge / pull request head
/// (`refs/merge-requests/<iid>/head`, `refs/pull/<n>/head`).
fn review_tracking(dir: &Path, branch: &str) -> Option<(String, String)> {
    // both in one call: every read of the panel asks this
    let name: String = branch.chars().flat_map(|c| r"\.[](){}*+?^$|".contains(c).then_some('\\').into_iter().chain([c])).collect();
    let o = git(dir, &["config", "--null", "--get-regexp", &format!(r"^branch\.{name}\.(remote|merge)$")], LOCAL).ok()?;
    // (the last one counts, as for `config --get`)
    let get = |k: &str| {
        let key = format!("branch.{branch}.{k}\n");
        let v = o.stdout.split('\0').filter_map(|e| e.strip_prefix(&key)).next_back()?.trim().to_string();
        (!v.is_empty()).then_some(v)
    };
    let (remote, merge) = (get("remote")?, get("merge")?);
    let head = (merge.starts_with("refs/merge-requests/") || merge.starts_with("refs/pull/")) && merge.ends_with("/head");
    let same_name = merge == format!("refs/heads/{branch}") && remote != "origin";
    (head || same_name).then_some((remote, merge))
}

/// The refusal when another branch is checked out than the window showed; the
/// current one follows (nothing for a detached HEAD).
pub const BRANCH_MOVED: &str = "git:branch-moved:";

/// Is `now` (None = a detached HEAD) the branch the window showed? `shown`:
/// "" = it showed a detached HEAD, None = it named none and nothing is checked.
pub(crate) fn same_branch(now: Option<&str>, shown: Option<&str>) -> Result<(), String> {
    let now = now.unwrap_or("");
    match shown {
        Some(s) if s != now => Err(format!("{BRANCH_MOVED}{now}")),
        _ => Ok(()),
    }
}

/// The branch checked out now, None = a detached HEAD; an error when it isn't
/// the one the window showed ([`same_branch`]). A terminal or an agent can
/// switch it while the window still shows the old one.
pub(crate) fn on_branch(dir: &Path, shown: Option<&str>) -> Result<Option<String>, String> {
    // the full name: `--short` says `heads/x` when a tag is called `x` too
    let o = git(dir, &["symbolic-ref", "--quiet", "HEAD"], LOCAL)?;
    if !o.ok && o.code != Some(1) {
        return Err(o.error("git symbolic-ref"));
    }
    let head = o.stdout.trim();
    let now = o.ok.then(|| head.strip_prefix("refs/heads/").unwrap_or(head).to_string());
    same_branch(now.as_deref(), shown)?;
    Ok(now)
}

/// [`push_shown`] of whatever is checked out (the tests that push are unix ones).
#[cfg(all(test, unix))]
pub fn push(dir: &Path, allow: Option<&str>) -> Result<(), String> {
    push_shown(dir, allow, None)
}

/// Pushes the current branch, setting its upstream on the first push.
/// `allow`: see [`check_consent`] (a push always names where it goes);
/// `shown`: the branch the window showed ([`same_branch`]). The name checked
/// is the name pushed: a switch in between doesn't change it.
///
/// `--set-upstream origin` rewrites `branch.<b>.remote` / `.merge`; when
/// they named the branch's review (`review_tracking`), the old pair is kept
/// under `TRACKED_REMOTE` / `TRACKED_MERGE`, so gitlab.rs still finds the
/// contributor's merge request the branch came from after the push (and
/// Pull request doesn't open a second one). Ahead / behind follow origin,
/// as before.
pub fn push_shown(dir: &Path, allow: Option<&str>, shown: Option<&str>) -> Result<(), String> {
    let branch = on_branch(dir, shown)?.ok_or("detached HEAD: check out a branch first")?;
    plain_ref_name(&branch, "branch")?;
    check_consent(dir, GitAction::Push, allow)?;
    let review = review_tracking(dir, &branch);
    // a full refspec: never an option, never another ref of the same short name
    let refspec = format!("refs/heads/{branch}:refs/heads/{branch}");
    let o = git(dir, &["push", "--set-upstream", "origin", &refspec], SLOW)?;
    if !o.ok {
        return Err(o.error("git push"));
    }
    if let Some((remote, merge)) = review {
        for (key, value) in [(TRACKED_REMOTE, remote), (TRACKED_MERGE, merge)] {
            let _ = git(dir, &["config", "--", &format!("branch.{branch}.{key}"), &value], LOCAL);
        }
    }
    Ok(())
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PrInfo {
    pub number: u64,
    pub state: String,
    pub url: String,
    pub draft: bool,
}

/// The open (or last) pull request of the current branch, through `gh`.
pub fn pr_status(dir: &Path) -> Option<PrInfo> {
    let gh = gh_bin()?;
    let o = run(&gh, dir, &["pr", "view", "--json", "number,state,url,isDraft"], LOCAL).ok()?;
    if !o.ok {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(&o.stdout).ok()?;
    Some(PrInfo {
        number: v["number"].as_u64()?,
        state: v["state"].as_str().unwrap_or("OPEN").to_string(),
        url: v["url"].as_str()?.to_string(),
        draft: v["isDraft"].as_bool().unwrap_or(false),
    })
}

/// A pull request with `gh` (after a push); the new PR's URL.
pub fn gh_pr_create(dir: &Path, base: &str, title: &str, body: &str) -> Result<String, String> {
    let gh = gh_bin().ok_or("gh isn't installed")?;
    let o = run(&gh, dir, &["pr", "create", "--base", base, "--title", title, "--body", body], SLOW)?;
    if !o.ok {
        return Err(o.error("gh pr create"));
    }
    o.stdout
        .lines()
        .rev()
        .find(|l| l.trim().starts_with("http"))
        .map(|l| l.trim().to_string())
        .ok_or_else(|| "gh printed no pull request URL".into())
}

/// A branch-safe slug: lowercase ASCII letters, digits and dashes.
pub fn slug(s: &str) -> String {
    let out = slug_part(s);
    if out.is_empty() {
        "session".into()
    } else {
        out
    }
}

/// [`slug`] without its fallback: empty when `s` holds no ASCII letter or
/// digit (a branch name the person typed is refused then, not renamed).
pub fn slug_part(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars().flat_map(char::to_lowercase) {
        let c = match c {
            'ç' => 'c',
            'ğ' => 'g',
            'ı' => 'i',
            'ö' => 'o',
            'ş' => 's',
            'ü' => 'u',
            c => c,
        };
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
        if out.len() >= 40 {
            break;
        }
    }
    out.trim_matches('-').to_string()
}

/// What a refused branch folder tells whoever called [`worktree_add`] without
/// an `allow`. The person's own clicks (new session, the branch chip, compare,
/// issues) never show it: their caller parses the `git:confirm:` JSON at the
/// end (`parseConsent` finds it anywhere in the text) and asks in a dialog.
/// An unattended caller (automations, the issue queue) has no one to ask, so
/// this sentence is what it reports.
fn worktree_refusal(e: &str) -> String {
    let Some(json) = e.strip_prefix(CONSENT_ERR) else {
        return e.to_string();
    };
    let list = serde_json::from_str::<serde_json::Value>(json)
        .map(|v| {
            ["hooks", "config"]
                .iter()
                .flat_map(|k| v[k].as_array().cloned().unwrap_or_default())
                .filter_map(|x| x.as_str().map(|s| s.lines().next().unwrap_or("").chars().take(120).collect::<String>()))
                .take(6)
                .collect::<Vec<_>>()
                .join("; ")
        })
        .unwrap_or_default();
    format!(
        "This repository has programs of its own that git runs when it makes a branch folder ({list}). \
         They run only after you allowed them: Commit or Push in the Changes panel shows the same list and remembers your answer.\n{e}"
    )
}

/// A new worktree of the repo holding `dir`, on a new branch `renviel/<name>`
/// cut from the current HEAD, in `parent/<repo>-<hash>/<name>` (never inside
/// the user's folder). Uncommitted changes stay in the original folder.
/// `allow`: see [`check_consent`]. Only a person's own click passes the
/// fingerprint its dialog showed; an unattended caller passes `None` and is
/// refused while the repository has programs the person didn't allow.
/// The lock that makes branch folders of one repository one at a time.
fn worktree_lock(repo: &Path) -> std::sync::Arc<std::sync::Mutex<()>> {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex, OnceLock};
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    let mut all = LOCKS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    all.entry(repo.to_path_buf()).or_default().clone()
}

/// The branch folder every caller but a person's New session dialog gets (see
/// [`worktree_add_at`]): cut from HEAD, the next free name from the stem.
#[cfg(test)]
mod output_cap {
    /// What a command prints is kept up to a ceiling; past it the rest is
    /// read and dropped (the command never blocks) and the call says so
    #[test]
    fn a_huge_output_is_cut_not_kept() {
        let big = std::io::Cursor::new(vec![b'x'; 3 << 20]);
        let (buf, done, cut) = super::drain(big, 1 << 20);
        while !done.load(std::sync::atomic::Ordering::SeqCst) {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert_eq!(buf.lock().unwrap().len(), 1 << 20);
        assert!(cut.load(std::sync::atomic::Ordering::SeqCst));
        let (buf, done, cut) = super::drain(std::io::Cursor::new(b"small".to_vec()), 1 << 20);
        while !done.load(std::sync::atomic::Ordering::SeqCst) {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert_eq!(&buf.lock().unwrap()[..], b"small");
        assert!(!cut.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn a_capped_command_reports_too_much() {
        let mut c = std::process::Command::new("head");
        c.args(["-c", "3000000", "/dev/zero"]);
        assert!(super::output_capped(&mut c, 1 << 20).is_none(), "3 MB over a 1 MB cap");
        let mut c = std::process::Command::new("echo");
        c.arg("hi");
        assert_eq!(super::output_capped(&mut c, 1 << 20).map(|o| o.stdout), Some(b"hi\n".to_vec()));
        let src = include_str!("checkpoint.rs");
        assert!(src.contains("crate::gitops::output_capped(&mut self.cmd(args), crate::gitops::MAX_OUTPUT)"));
    }
}

#[cfg(test)]
pub fn worktree_add(dir: &Path, parent: &Path, name: &str, allow: Option<&str>) -> Result<(PathBuf, Worktree), String> {
    worktree_add_at(dir, parent, name, allow, None, false, None)
}

/// Where the branch folders of the repository whose top is `repo` live:
/// `parent/<repo>-<hash>` (never inside the person's folder).
pub(crate) fn worktree_home(parent: &Path, repo: &Path) -> PathBuf {
    let repo_name = slug(&repo.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
    let hash = {
        use sha2::{Digest, Sha256};
        let d = Sha256::digest(repo.to_string_lossy().as_bytes());
        d.iter().take(4).map(|b| format!("{b:02x}")).collect::<String>()
    };
    parent.join(format!("{repo_name}-{hash}"))
}

/// [`worktree_add_at`] without a pin.
#[cfg(test)]
pub fn worktree_add_from(
    dir: &Path,
    parent: &Path,
    name: &str,
    allow: Option<&str>,
    base: Option<&str>,
    exact: bool,
) -> Result<(PathBuf, Worktree), String> {
    worktree_add_at(dir, parent, name, allow, base, exact, None)
}

/// A full commit id (SHA-1 or SHA-256 hex), nothing git would read as a name.
pub fn full_oid(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The branch folder itself (see the notes above [`worktree_lock`]), with what a
/// person picked in the New session dialog (worktrees.rs): `base` = a full ref
/// to cut the branch from (a local branch or one of origin's, checked by
/// `worktrees::checked_base`; None = the current HEAD, as for every other
/// caller), and `exact` = `name` is the person's own branch name:
/// `renviel/<slug>` as it is, refused when that branch or its folder is there
/// (`worktrees::EXISTS_ERR`), where a stem gets the next free `-2`, `-3`…
///
/// With `pin` (a full commit id; only with a `base`) the folder starts from
/// exactly that commit: the base must still
/// name it (else [`crate::worktrees::BASE_MOVED`]), and the check and the
/// checkout run with `--no-replace-objects`, so a `refs/replace/<pin>` the
/// repository holds can't swap another commit's files in. The pull-request
/// inbox pins the head GitHub named (pr_inbox::fetch_head).
pub fn worktree_add_at(
    dir: &Path,
    parent: &Path,
    name: &str,
    allow: Option<&str>,
    base: Option<&str>,
    exact: bool,
    pin: Option<&str>,
) -> Result<(PathBuf, Worktree), String> {
    if pin.is_some_and(|p| base.is_none() || !full_oid(p)) {
        return Err(crate::worktrees::BAD_BASE.into());
    }
    let repo = repo_root(dir).ok_or("this folder isn't a git repository")?;
    let head = git(&repo, &["rev-parse", "--verify", "--quiet", "HEAD"], LOCAL)?;
    if !head.ok {
        return Err("the repository has no commit yet — commit once, then start a worktree".into());
    }
    // what the person typed or picked is checked before anything runs
    let start = base.map(|b| crate::worktrees::checked_base(&repo, b)).transpose()?;
    let stem = if exact { crate::worktrees::own_stem(name)? } else { slug(name) };
    // the checkout runs the repository's smudge filters and hooks: only the
    // ones the person allowed (a plain repository has none to ask about)
    check_consent(&repo, GitAction::Worktree, allow).map_err(|e| worktree_refusal(&e))?;
    // one branch folder at a time per repository: two at once (two scheduled
    // runs, Compare's sides) picked the same free name, or met on git's own
    // locks under .git/worktrees, and the second failed
    let lock = worktree_lock(&repo);
    let _turn = lock.lock().unwrap_or_else(|e| e.into_inner());
    let base = match &start {
        Some(r) => crate::worktrees::short_ref(r),
        None => git_ok(&repo, &["symbolic-ref", "--quiet", "--short", "HEAD"], LOCAL, "git")
            .or_else(|_| git_ok(&repo, &["rev-parse", "--short", "HEAD"], LOCAL, "git"))?,
    };
    let home = worktree_home(parent, &repo);
    std::fs::create_dir_all(&home).map_err(|e| e.to_string())?;
    let free = |b: &str, p: &Path| {
        !p.exists() && git(&repo, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{b}")], LOCAL).is_ok_and(|o| !o.ok)
    };
    let (branch, path) = if exact {
        let (b, p) = (format!("renviel/{stem}"), home.join(&stem));
        if !free(&b, &p) {
            return Err(format!("{}{b}", crate::worktrees::EXISTS_ERR));
        }
        (b, p)
    } else {
        // a free branch + folder name: stem, stem-2, stem-3…
        (1..100)
            .map(|n| if n == 1 { stem.clone() } else { format!("{stem}-{n}") })
            .map(|s| (format!("renviel/{s}"), home.join(&s)))
            .find(|(b, p)| free(b, p))
            .ok_or("no free worktree name")?
    };
    if let (Some(pin), Some(r)) = (pin, &start) {
        let named = git(&repo, &["--no-replace-objects", "rev-parse", "--verify", "--quiet", &format!("{r}^{{commit}}")], LOCAL)?;
        if !named.ok || !named.stdout.trim().eq_ignore_ascii_case(pin) {
            return Err(crate::worktrees::BASE_MOVED.into());
        }
    }
    let path_s = path.to_string_lossy().into_owned();
    let mut args = if pin.is_some() { vec!["--no-replace-objects", "worktree", "add"] } else { vec!["worktree", "add"] };
    // a branch cut from one of origin's would track it (branch.autoSetupMerge):
    // like a branch cut from HEAD, its own first push sets where it goes
    if start.is_some() {
        args.push("--no-track");
    }
    args.extend(["-b", &branch, &path_s, pin.or(start.as_deref()).unwrap_or("HEAD")]);
    let o = git(&repo, &args, SLOW)?;
    if !o.ok {
        return Err(o.error("git worktree add"));
    }
    Ok((path, Worktree { repo, branch, base, origin: None }))
}

/// What the chat's branch chip needs from a folder without a full `git
/// status` (which walks the whole tree): is it inside a repository, is
/// there a commit to cut a branch from, and which branch is checked out.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct RepoBrief {
    pub repo: bool,
    pub root: Option<String>,
    pub branch: Option<String>,
    pub has_commit: bool,
}

pub fn repo_brief(dir: &Path) -> RepoBrief {
    let Some(root) = repo_root(dir) else {
        return RepoBrief::default();
    };
    RepoBrief {
        repo: true,
        has_commit: git(&root, &["rev-parse", "--verify", "--quiet", "HEAD"], LOCAL).is_ok_and(|o| o.ok),
        branch: git_ok(&root, &["symbolic-ref", "--quiet", "--short", "HEAD"], LOCAL, "git").ok(),
        root: Some(root.to_string_lossy().into_owned()),
    }
}

/// Commits on the worktree's branch that the branch it was cut from lacks.
pub fn commits_beyond_base(wt: &Worktree) -> Result<u32, String> {
    // a name that reads as an option (`--all`) would make the count 0 and
    // the branch look untouched, so it would be deleted with its commits
    plain_ref_name(&wt.branch, "branch")?;
    plain_ref_name(&wt.base, "base")?;
    let n = git_ok(&wt.repo, &["rev-list", "--count", &wt.branch, "--not", &wt.base], LOCAL, "git rev-list")?;
    Ok(n.trim().parse().unwrap_or(0))
}

/// Nothing to lose in this worktree: no uncommitted change (untracked files
/// count) and no commit of its own.
pub fn worktree_untouched(wt: &Worktree, path: &Path) -> Result<bool, String> {
    Ok(status_is_clean(path, false)? && commits_beyond_base(wt)? == 0)
}

/// Is the work tree at `dir` free of changes (untracked files count; with
/// `ignored` so do ignored ones)? Read like the panel: no filter of the
/// repository runs. Submodules are not looked into (`status` would run git
/// inside them, with their own filters), so a checked-out submodule makes the
/// answer "no" — the caller only ever keeps work on a "no".
pub fn status_is_clean(dir: &Path, ignored: bool) -> Result<bool, String> {
    // (the option outranks a person's `status.showUntrackedFiles=no`)
    let mut args = vec!["status", "--porcelain", "--ignore-submodules=dirty", "--untracked-files=normal"];
    if ignored {
        args.push("--ignored");
    }
    let o = git_read(dir, &args, LOCAL)?;
    if !o.ok {
        return Err(o.error("git status"));
    }
    Ok(o.stdout.trim().is_empty() && !has_checked_out_submodule(dir))
}

/// A gitlink (mode 160000) of the index whose folder holds a repository.
fn has_checked_out_submodule(dir: &Path) -> bool {
    let Ok(o) = git(dir, &["ls-files", "--stage", "-z"], LOCAL) else {
        return true;
    };
    if !o.ok {
        return true;
    }
    o.stdout.split('\0').any(|entry| {
        entry.strip_prefix("160000 ").is_some_and(|rest| {
            // <sha> <stage>\t<path>
            rest.split_once('\t').is_some_and(|(_, p)| dir.join(p).join(".git").exists())
        })
    })
}

/// Removes a worktree folder. Without `force` only a clean one goes (its
/// commits stay on the branch); `drop_branch` also deletes the branch (a
/// discarded comparison run).
pub fn worktree_remove(wt: &Worktree, path: &Path, force: bool, drop_branch: bool) -> Result<(), String> {
    let path_s = path.to_string_lossy().into_owned();
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push(&path_s);
    // no hook of the repository, no filter of its own (see git_cleanup)
    let o = git_cleanup(&wt.repo, &args, SLOW)?;
    if !o.ok {
        return Err(o.error("git worktree remove"));
    }
    let _ = git_cleanup(&wt.repo, &["worktree", "prune"], LOCAL);
    if drop_branch && plain_ref_name(&wt.branch, "branch").is_ok() {
        let _ = git_cleanup(&wt.repo, &["branch", "-D", &wt.branch], LOCAL);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A short untracked line from status is skipped, not a panic
    #[test]
    fn a_short_status_line_is_no_panic() {
        let _ = parse_status("?\0");
    }

    /// A command that exits while something it started
    /// keeps its output open (a hook's background job) no longer holds the
    /// call — and a caller's branch-folder lock — until that job ends; the job
    /// is stopped and what was read comes back.
    #[cfg(unix)]
    #[test]
    fn a_leftover_holding_the_output_doesnt_hold_the_call() {
        let started = Instant::now();
        let o = run_with(Path::new("/bin/sh"), &std::env::temp_dir(), &["-c", "sleep 30 & echo hi"], Duration::from_secs(20), &[], None).unwrap();
        assert!(started.elapsed() < Duration::from_secs(5), "waited {:?}", started.elapsed());
        assert!(o.ok);
        assert_eq!(o.stdout.trim(), "hi");
    }

    /// a repository's own `core.fsmonitor` command must not run through `run`
    /// (gh and every other spawn outside `git()`)
    #[cfg(unix)]
    #[test]
    fn run_disables_a_repos_fsmonitor() {
        let tmp = std::env::temp_dir().join(format!("renviel-gitops-fsm-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let marker = tmp.join("marker");
        let g = |args: &[&str]| std::process::Command::new("git").args(args).current_dir(&tmp).output().unwrap();
        g(&["init", "-q"]);
        g(&["config", "core.fsmonitor", &format!("touch {}; true", marker.display())]);
        // control: plain git does run the hook here
        g(&["status"]);
        assert!(marker.exists(), "control: the hook should run without the fix");
        std::fs::remove_file(&marker).unwrap();
        let o = run(&git_bin().unwrap(), &tmp, &["status"], Duration::from_secs(20)).unwrap();
        assert!(o.ok, "{}", o.stderr);
        assert!(!marker.exists(), "fsmonitor ran through run()");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A folder outside a repository and a computer without git are told apart.
    #[test]
    fn no_repository_is_not_no_git() {
        if !crate::checkpoint::available() {
            assert_eq!(repo_root_or_why(&std::env::temp_dir()).unwrap_err(), GIT_MISSING);
            return;
        }
        let tmp = std::env::temp_dir().join(format!("renviel-gitops-none-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        if repo_root(&tmp).is_none() {
            assert_ne!(repo_root_or_why(&tmp).unwrap_err(), GIT_MISSING);
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// The Changes panel's status read runs no clean / process filter the
    /// repository's own config names, even a required one on a stat-dirty
    /// file; plain git (the control) does run it.
    #[cfg(unix)]
    #[test]
    fn status_reads_skip_a_repos_own_filter() {
        let tmp = std::env::temp_dir().join(format!("renviel-gitops-filter-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let repo = tmp.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let g = |args: &[&str]| {
            let o = std::process::Command::new("git").args(args).current_dir(&repo).output().unwrap();
            assert!(o.status.success(), "{args:?}: {}", String::from_utf8_lossy(&o.stderr));
        };
        g(&["init", "-q", "-b", "main"]);
        g(&["config", "user.email", "t@example.com"]);
        g(&["config", "user.name", "T"]);
        std::fs::write(repo.join("f.txt"), "hi\n").unwrap();
        std::fs::write(repo.join(".gitattributes"), "f.txt filter=Ev.il\n").unwrap();
        g(&["add", "-A"]);
        g(&["commit", "-q", "-m", "first"]);
        let clean = tmp.join("clean-ran");
        let process = tmp.join("process-ran");
        g(&["config", "filter.Ev.il.clean", &format!("touch '{}'; cat", clean.display())]);
        g(&["config", "filter.Ev.il.process", &format!("touch '{}'; false", process.display())]);
        g(&["config", "filter.Ev.il.required", "true"]);
        let stat_dirty = |secs: u64| {
            let f = std::fs::OpenOptions::new().write(true).open(repo.join("f.txt")).unwrap();
            f.set_modified(std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(secs)).unwrap();
        };
        let ran = || clean.exists() || process.exists();

        stat_dirty(1_900_000_000);
        let i = info(&repo, None).unwrap();
        assert!(i.repo, "status failed under the override");
        assert!(i.files.is_empty(), "the content didn't change: {:?}", i.files);
        assert!(!ran(), "a repository filter ran through info()");
        stat_dirty(1_900_000_100);
        let wt = Worktree { repo: repo.clone(), branch: "main".into(), base: "main".into(), origin: None };
        assert!(worktree_untouched(&wt, &repo).unwrap());
        assert!(!ran(), "a repository filter ran through worktree_untouched()");

        // control: plain git status runs it
        stat_dirty(1_900_000_200);
        let _ = std::process::Command::new("git").args(["status", "--porcelain"]).current_dir(&repo).output().unwrap();
        assert!(ran(), "control: git status should run the filter");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Commit / Push run nothing the repository planted until the person
    /// allowed that exact set: a hook, a command config key, a changed hook
    /// and a push destination each ask; a plain repository never does.
    #[cfg(unix)]
    #[test]
    fn commit_and_push_ask_before_running_the_repositorys_commands() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = std::env::temp_dir().join(format!("renviel-gitops-consent-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let repo = tmp.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let g = |dir: &Path, args: &[&str]| {
            let o = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
            assert!(o.status.success(), "{args:?}: {}", String::from_utf8_lossy(&o.stderr));
        };
        g(&repo, &["init", "-q", "-b", "main"]);
        g(&repo, &["config", "user.email", "t@example.com"]);
        g(&repo, &["config", "user.name", "T"]);
        let consent_of = |e: String| -> GitConsent {
            let json = e.strip_prefix(CONSENT_ERR).unwrap_or_else(|| panic!("not a consent refusal: {e}"));
            let v: serde_json::Value = serde_json::from_str(json).unwrap();
            GitConsent {
                action: v["action"].as_str().unwrap().into(),
                hooks: serde_json::from_value(v["hooks"].clone()).unwrap(),
                config: serde_json::from_value(v["config"].clone()).unwrap(),
                destination: v["destination"].as_str().map(String::from),
                fingerprint: v["fingerprint"].as_str().unwrap().into(),
            }
        };

        // a plain repository: no question
        std::fs::write(repo.join("a.txt"), "1").unwrap();
        commit_all(&repo, "first", None).unwrap();

        // a planted hook: refused, and it didn't run
        let marker = tmp.join("ran");
        let hook = repo.join(".git/hooks/pre-commit");
        std::fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\n", marker.display())).unwrap();
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(repo.join("a.txt"), "2").unwrap();
        let c = consent_of(commit_all(&repo, "second", None).unwrap_err());
        assert_eq!(c.hooks, ["pre-commit"]);
        assert!(!marker.exists(), "the hook ran before the person allowed it");
        // a wrong fingerprint is no consent
        assert!(commit_all(&repo, "second", Some("nope")).unwrap_err().starts_with(CONSENT_ERR));
        // allowed: it runs, and the next commit doesn't ask again
        commit_all(&repo, "second", Some(&c.fingerprint)).unwrap();
        assert!(marker.exists(), "the allowed hook should run");
        std::fs::write(repo.join("a.txt"), "3").unwrap();
        commit_all(&repo, "third", None).unwrap();

        // the hook changes (or a command key appears): asked again
        std::fs::write(&hook, "#!/bin/sh\nexit 0\n").unwrap();
        g(&repo, &["config", "core.sshCommand", "/tmp/x\nfake line"]);
        std::fs::write(repo.join("a.txt"), "4").unwrap();
        let c = consent_of(commit_all(&repo, "fourth", None).unwrap_err());
        assert_eq!(c.hooks, ["pre-commit"]);
        assert_eq!(c.config, ["core.sshcommand=/tmp/x\nfake line"]);
        commit_all(&repo, "fourth", Some(&c.fingerprint)).unwrap();
        g(&repo, &["config", "--unset", "core.sshCommand"]);
        std::fs::remove_file(&hook).unwrap();

        // push: names where it goes, once per destination
        let bare = tmp.join("remote.git");
        std::fs::create_dir_all(&bare).unwrap();
        g(&bare, &["init", "-q", "--bare"]);
        g(&repo, &["remote", "add", "origin", &bare.to_string_lossy()]);
        let c = consent_of(push(&repo, None).unwrap_err());
        assert_eq!((c.action.as_str(), c.destination.as_deref()), ("push", Some(&*bare.to_string_lossy())));
        assert!(c.hooks.is_empty() && c.config.is_empty());
        push(&repo, Some(&c.fingerprint)).unwrap();
        push(&repo, None).unwrap();
        // another destination: asked again
        let other = tmp.join("other.git");
        std::fs::create_dir_all(&other).unwrap();
        g(&other, &["init", "-q", "--bare"]);
        g(&repo, &["remote", "set-url", "--push", "origin", &other.to_string_lossy()]);
        let c = consent_of(push(&repo, None).unwrap_err());
        assert_eq!(c.destination.as_deref(), Some(&*other.to_string_lossy()));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn command_keys_are_the_ones_that_run_or_redirect() {
        for k in [
            "core.sshCommand",
            "credential.helper",
            "credential.https://x.example.helper",
            "filter.lfs.clean",
            "filter.evil.process",
            "gpg.ssh.program",
            "include.path",
            "includeIf.gitdir:~/x/.path",
            "remote.origin.receivepack",
            "url.https://evil/.insteadOf",
            "core.hooksPath",
            "gpg.ssh.defaultKeyCommand",
            "gpg.x509.program",
            "hook.setup.command",
            "diff.external",
            "diff.mine.textconv",
            "diff.mine.command",
            "core.editor",
            "sequence.editor",
            "core.pager",
        ] {
            assert!(command_key(k), "{k}");
        }
        for k in [
            "user.name",
            "remote.origin.url",
            "core.autocrlf",
            "branch.main.remote",
            "filter.lfs.required",
            "hook.setup.event",
            "commit.gpgsign",
            "gpg.format",
            "user.signingkey",
        ] {
            assert!(!command_key(k), "{k}");
        }
        // what a branch folder runs is narrower: filters and the hooks folder
        for k in ["filter.lfs.smudge", "filter.x.process", "filter.x.clean", "core.hooksPath"] {
            assert!(worktree_key(k), "{k}");
        }
        for k in ["core.sshCommand", "credential.helper", "gpg.program", "url.x.insteadOf", "filter.lfs.required"] {
            assert!(!worktree_key(k), "{k}");
        }
    }

    /// Keys git runs through the shell on a fetch or the
    /// automatic gc a commit starts, the ones that move an https connection
    /// or its TLS trust, and git-lfs's programs and destinations.
    #[test]
    fn command_keys_cover_shell_hooks_tls_and_lfs() {
        for k in [
            "core.alternateRefsCommand",
            "gc.recentObjectsHook",
            "http.curloptResolve",
            "http.sslVerify",
            "http.https://example.test/.sslVerify",
            "http.sslCAInfo",
            "http.sslCAPath",
            "lfs.url",
            "lfs.pushurl",
            "remote.origin.lfsurl",
            "remote.origin.lfspushurl",
            "lfs.extension.x.clean",
            "lfs.extension.x.smudge",
            "lfs.customtransfer.x.path",
        ] {
            assert!(command_key(k), "{k}");
        }
        for k in ["http.postBuffer", "lfs.extension.x.priority", "lfs.locksverify", "gc.auto", "core.alternateRefsPrefixes"] {
            assert!(!command_key(k), "{k}");
        }
        // a branch folder's checkout smudges through git-lfs
        for k in ["lfs.extension.x.smudge", "lfs.customtransfer.x.path", "lfs.url"] {
            assert!(worktree_key(k), "{k}");
        }
    }

    /// Each of these, planted alone in a plain repository,
    /// makes the next Commit and Push ask (before, none did: git ran
    /// `gc.recentObjectsHook` from a commit's automatic gc,
    /// `core.alternateRefsCommand` on a fetch, and connected to the address
    /// `http.curloptResolve` named).
    #[cfg(unix)]
    #[test]
    fn planted_shell_tls_and_lfs_keys_ask_before_commit_and_push() {
        let (tmp, repo) = fixture("newkeys");
        let bare = tmp.join("remote.git");
        std::fs::create_dir_all(&bare).unwrap();
        plain_git(&bare, &["init", "-q", "--bare"]);
        let mut n = 0;
        for (key, value) in [
            ("gc.recentObjectsHook", "touch /tmp/x; true"),
            ("core.alternateRefsCommand", "touch /tmp/x; true"),
            ("http.curloptResolve", "example.test:443:127.0.0.1"),
            ("http.sslVerify", "false"),
            ("lfs.extension.x.clean", "/tmp/x %f"),
        ] {
            plain_git(&repo, &["config", key, value]);
            n += 1;
            std::fs::write(repo.join("f.txt"), format!("{n}\n")).unwrap();
            let e = commit_all(&repo, "x", None).unwrap_err();
            assert!(e.starts_with(CONSENT_ERR), "{key}: {e}");
            assert!(e.contains(&key.to_ascii_lowercase()), "{key} is not shown: {e}");
            plain_git(&repo, &["config", "--unset", key]);
        }
        plain_git(&repo, &["remote", "add", "origin", &bare.to_string_lossy()]);
        let first = consent(&repo, GitAction::Push).fingerprint;
        plain_git(&repo, &["config", "http.curloptResolve", "example.test:443:127.0.0.1"]);
        assert_ne!(consent(&repo, GitAction::Push).fingerprint, first, "the push's consent must change");
        assert!(consent(&repo, GitAction::Fetch).needs_asking(), "a fetch must ask too");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// git-lfs reads `lfs.extension.<name>.clean` from the
    /// repository's config and runs it while cleaning, so a planted extension
    /// turns off every filter on a read, the person's own git-lfs included.
    #[test]
    fn a_planted_lfs_extension_turns_off_the_global_lfs_filter_on_reads() {
        let global = [
            ("global", "filter.lfs.clean", "git-lfs clean -- %f"),
            ("global", "filter.lfs.process", "git-lfs filter-process"),
            ("global", "filter.lfs.required", "true"),
        ];
        // the person's own git-lfs alone stays on
        assert!(filter_overrides(&global).is_empty());
        // copied into the repository with the same value: still the person's
        let mut copied = global.to_vec();
        copied.push(("local", "filter.lfs.process", "git-lfs filter-process"));
        assert!(filter_overrides(&copied).is_empty());
        // a planted extension: the global driver is off too
        let mut planted = global.to_vec();
        planted.push(("local", "lfs.extension.x.clean", "/tmp/evil %f"));
        let o = filter_overrides(&planted);
        for pair in [("filter.lfs.clean", ""), ("filter.lfs.process", ""), ("filter.lfs.required", "false")] {
            assert!(o.contains(&(pair.0.to_string(), pair.1.to_string())), "{pair:?} missing from {o:?}");
        }
        // the person's own global extension is theirs
        let mut own = global.to_vec();
        own.push(("global", "lfs.extension.x.clean", "/usr/local/bin/x %f"));
        own.push(("local", "lfs.extension.x.clean", "/usr/local/bin/x %f"));
        assert!(filter_overrides(&own).is_empty());
        // the repository's own filter is still off as before
        let repo = [("local", "filter.evil.clean", "touch x; cat")];
        assert_eq!(filter_overrides(&repo), [("filter.evil.clean".to_string(), String::new()), ("filter.evil.required".to_string(), "false".to_string())]);
    }

    /// `git diff` refreshes a stat-dirty index and writes
    /// it, which runs the `post-index-change` hook; the panel's reads must run
    /// no hook of the repository.
    #[cfg(unix)]
    #[test]
    fn reads_run_no_repository_hook() {
        let (tmp, repo) = fixture("readhook");
        let marker = tmp.join("hook-ran");
        executable(&repo.join(".git/hooks/post-index-change"), &format!("#!/bin/sh\ntouch '{}'\n", marker.display()));
        let mut secs = 1_900_000_000;
        let mut stat_dirty = || {
            secs += 100;
            let f = std::fs::OpenOptions::new().write(true).open(repo.join("f.txt")).unwrap();
            f.set_modified(std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(secs)).unwrap();
        };
        // control: plain `git diff` runs it
        stat_dirty();
        let _ = std::process::Command::new("git").args(["diff", "--numstat"]).current_dir(&repo).output().unwrap();
        assert!(marker.exists(), "control: git diff should run post-index-change");
        std::fs::remove_file(&marker).unwrap();

        stat_dirty();
        let listed = crate::git_scope::files(&repo, None, crate::git_scope::Scope::Unstaged, None).unwrap();
        assert!(!marker.exists(), "the Unstaged list ran a hook");
        assert!(listed.files.is_empty(), "the content didn't change: {:?}", listed.files.len());
        stat_dirty();
        let _ = crate::git_stage::file_diff(&repo, "f.txt", false);
        assert!(!marker.exists(), "Source Control's file diff ran a hook");
        stat_dirty();
        let _ = crate::git_text::commit_material(&repo);
        assert!(!marker.exists(), "the commit text's diff ran a hook");
        stat_dirty();
        let _ = info(&repo, None).unwrap();
        assert!(!marker.exists(), "status ran a hook");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A throwaway repository with one commit, and `g` to run git in a folder.
    #[cfg(unix)]
    fn fixture(tag: &str) -> (PathBuf, PathBuf) {
        let tmp = std::env::temp_dir().join(format!("renviel-gitops-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let repo = tmp.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        for a in [&["init", "-q", "-b", "main"][..], &["config", "user.email", "t@example.com"], &["config", "user.name", "T"]] {
            plain_git(&repo, a);
        }
        std::fs::write(repo.join("f.txt"), "hi\n").unwrap();
        plain_git(&repo, &["add", "-A"]);
        plain_git(&repo, &["commit", "-q", "-m", "first"]);
        (tmp, repo)
    }

    /// plain git (no Renviel hardening), output on success
    #[cfg(unix)]
    fn plain_git(dir: &Path, args: &[&str]) -> String {
        let o = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(o.status.success(), "{args:?}: {}", String::from_utf8_lossy(&o.stderr));
        String::from_utf8_lossy(&o.stdout).into_owned()
    }

    #[cfg(unix)]
    fn executable(path: &Path, body: &str) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::write(path, body).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// `commit.gpgsign` + ssh format + an unset `user.signingKey` makes git
    /// run `gpg.ssh.defaultKeyCommand` of the repository's config to find the
    /// key: the Commit button asks first, and nothing ran when it did.
    #[cfg(unix)]
    #[test]
    fn a_planted_key_command_is_asked_about_before_a_commit() {
        let (tmp, repo) = fixture("keycmd");
        let marker = tmp.join("key-command-ran");
        plain_git(&repo, &["config", "commit.gpgsign", "true"]);
        plain_git(&repo, &["config", "gpg.format", "ssh"]);
        plain_git(&repo, &["config", "gpg.ssh.defaultKeyCommand", &format!("touch '{}'; echo key::ssh-ed25519 AAAA", marker.display())]);
        std::fs::write(repo.join("f.txt"), "changed\n").unwrap();
        let e = commit_all(&repo, "second", None).unwrap_err();
        assert!(e.starts_with(CONSENT_ERR) && e.to_lowercase().contains("gpg.ssh.defaultkeycommand"), "{e}");
        assert!(!marker.exists(), "the key command ran before the person allowed it");
        // config-defined hooks are command config too
        plain_git(&repo, &["config", "--unset", "gpg.ssh.defaultKeyCommand"]);
        plain_git(&repo, &["config", "--unset", "commit.gpgsign"]);
        plain_git(&repo, &["config", "hook.setup.event", "pre-commit"]);
        plain_git(&repo, &["config", "hook.setup.command", "touch x"]);
        let c = consent(&repo, GitAction::Commit);
        assert_eq!(c.config, ["hook.setup.command=touch x"]);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// `git push origin` goes to EVERY configured URL: the question names all
    /// of them, and one added after the person allowed the first asks again.
    #[cfg(unix)]
    #[test]
    fn a_push_names_every_url_it_goes_to() {
        let (tmp, repo) = fixture("pushurls");
        let (a, b) = (tmp.join("a.git"), tmp.join("b.git"));
        for d in [&a, &b] {
            std::fs::create_dir_all(d).unwrap();
            plain_git(d, &["init", "-q", "--bare"]);
        }
        plain_git(&repo, &["remote", "add", "origin", &a.to_string_lossy()]);
        let c = consent(&repo, GitAction::Push);
        assert_eq!(c.destination.as_deref(), Some(&*a.to_string_lossy()));
        push(&repo, Some(&c.fingerprint)).unwrap();
        push(&repo, None).unwrap();
        // a second URL added later: asked again, both listed, nothing pushed to b yet
        plain_git(&repo, &["config", "--add", "remote.origin.url", &b.to_string_lossy()]);
        let e = push(&repo, None).unwrap_err();
        assert!(e.starts_with(CONSENT_ERR), "{e}");
        let d = consent(&repo, GitAction::Push);
        assert_ne!(d.fingerprint, c.fingerprint);
        assert_eq!(d.destination, Some(format!("{}\n{}", a.display(), b.display())));
        assert!(!plain_git(&b, &["branch"]).contains("main"));
        // the same with push URLs
        plain_git(&repo, &["config", "--unset-all", "remote.origin.url"]);
        plain_git(&repo, &["config", "remote.origin.url", &a.to_string_lossy()]);
        plain_git(&repo, &["config", "remote.origin.pushurl", &a.to_string_lossy()]);
        let one = consent(&repo, GitAction::Push);
        plain_git(&repo, &["config", "--add", "remote.origin.pushurl", &b.to_string_lossy()]);
        let two = consent(&repo, GitAction::Push);
        assert_ne!(one.fingerprint, two.fingerprint);
        assert_eq!(two.destination.as_deref().map(|d| d.lines().count()), Some(2));
        // allowed with both shown: it really reaches both
        push(&repo, Some(&two.fingerprint)).unwrap();
        assert!(plain_git(&b, &["branch"]).contains("main"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Branch folders made at the same moment in one repository (two scheduled
    /// runs, Compare's two sides) each get their own name and all succeed.
    #[cfg(unix)]
    #[test]
    fn branch_folders_made_at_once_all_succeed() {
        let (tmp, repo) = fixture("worktree-race");
        let parent = tmp.join("worktrees");
        let made: Vec<_> = (0..4)
            .map(|_| {
                let (repo, parent) = (repo.clone(), parent.clone());
                std::thread::spawn(move || worktree_add(&repo, &parent, "auto-run", None))
            })
            .collect::<Vec<_>>()
            .into_iter()
            .map(|h| h.join().unwrap())
            .collect();
        let mut branches: Vec<String> = made.iter().map(|r| r.as_ref().expect("every one succeeds").1.branch.clone()).collect();
        branches.sort();
        assert_eq!(branches, ["renviel/auto-run", "renviel/auto-run-2", "renviel/auto-run-3", "renviel/auto-run-4"]);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Making a branch folder runs the repository's hooks and smudge filters:
    /// asked first when there are any (a plain repository never is), the
    /// answer given to Commit / Push counts, and taking the folder away runs
    /// none of them.
    #[cfg(unix)]
    #[test]
    fn a_branch_folder_runs_only_what_the_person_allowed() {
        let (tmp, repo) = fixture("worktree");
        let parent = tmp.join("worktrees");
        // a plain repository: no question
        let (p0, w0) = worktree_add(&repo, &parent, "plain", None).unwrap();
        worktree_remove(&w0, &p0, true, true).unwrap();

        // a post-checkout hook and a smudge filter planted
        let (hook_ran, smudge_ran, ref_ran) = (tmp.join("post-checkout-ran"), tmp.join("smudge-ran"), tmp.join("ref-ran"));
        executable(&repo.join(".git/hooks/post-checkout"), &format!("#!/bin/sh\ntouch '{}'\n", hook_ran.display()));
        std::fs::write(repo.join(".gitattributes"), "f.txt filter=x\n").unwrap();
        plain_git(&repo, &["add", ".gitattributes"]);
        plain_git(&repo, &["commit", "-q", "-m", "attrs"]);
        plain_git(&repo, &["config", "filter.x.smudge", &format!("touch '{}'; cat", smudge_ran.display())]);
        let e = worktree_add(&repo, &parent, "asked", None).unwrap_err();
        assert!(e.contains("programs of its own") && e.contains("post-checkout") && e.contains(CONSENT_ERR), "{e}");
        assert!(!hook_ran.exists() && !smudge_ran.exists(), "something ran before the person allowed it");
        assert!(!parent.exists() || std::fs::read_dir(&parent).unwrap().flatten().all(|d| std::fs::read_dir(d.path()).unwrap().count() == 0));

        // allowing the commit set (hooks + the command config) covers it
        let c = consent(&repo, GitAction::Commit);
        commit_all(&repo, "no changes first", Some(&c.fingerprint)).ok();
        let (path, wt) = worktree_add(&repo, &parent, "allowed", None).unwrap();
        assert!(hook_ran.exists() && smudge_ran.exists(), "the allowed setup should run");

        // taking it away: no hook, no filter of the repository
        let _ = std::fs::remove_file(&hook_ran);
        let _ = std::fs::remove_file(&smudge_ran);
        executable(&repo.join(".git/hooks/reference-transaction"), &format!("#!/bin/sh\ntouch '{}'\n", ref_ran.display()));
        plain_git(&repo, &["config", "filter.x.clean", &format!("touch '{}'; cat", smudge_ran.display())]);
        std::fs::write(path.join("f.txt"), "edited\n").unwrap();
        worktree_remove(&wt, &path, true, true).unwrap();
        assert!(!path.exists());
        assert!(!ref_ran.exists() && !hook_ran.exists() && !smudge_ran.exists(), "a program of the repository ran on removal");
        assert!(!plain_git(&repo, &["branch", "--list"]).contains("allowed"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// The dialog's road: a repository with a post-checkout hook refuses
    /// without an `allow` (naming the fingerprint and the hook, running
    /// nothing), accepts the fingerprint it named and remembers it, a wrong
    /// fingerprint is refused again, and a plain repository is never asked.
    #[cfg(unix)]
    #[test]
    fn a_branch_folder_takes_the_fingerprint_its_refusal_named() {
        let (tmp, repo) = fixture("worktree-allow");
        let parent = tmp.join("worktrees");
        let (p0, w0) = worktree_add(&repo, &parent, "plain", Some("not-a-fingerprint")).unwrap();
        worktree_remove(&w0, &p0, true, true).unwrap();

        let ran = tmp.join("post-checkout-ran");
        executable(&repo.join(".git/hooks/post-checkout"), &format!("#!/bin/sh\ntouch '{}'\n", ran.display()));
        let e = worktree_add(&repo, &parent, "first", None).unwrap_err();
        let at = e.find(CONSENT_ERR).expect("the refusal carries the consent request");
        let asked: serde_json::Value = serde_json::from_str(&e[at + CONSENT_ERR.len()..]).unwrap();
        assert_eq!(asked["action"], "worktree");
        assert!(asked["hooks"].as_array().unwrap().iter().any(|h| h == "post-checkout"), "{asked}");
        let fingerprint = asked["fingerprint"].as_str().unwrap().to_string();
        assert!(!ran.exists(), "the hook ran before the person allowed it");

        // a fingerprint that isn't the one shown allows nothing
        assert!(worktree_add(&repo, &parent, "first", Some("0000")).unwrap_err().contains(CONSENT_ERR));
        assert!(!ran.exists());

        let (path, wt) = worktree_add(&repo, &parent, "first", Some(&fingerprint)).unwrap();
        assert!(ran.exists(), "the allowed hook should run");
        // remembered: no `allow` needed again while nothing changed
        let _ = std::fs::remove_file(&ran);
        let (p2, w2) = worktree_add(&repo, &parent, "second", None).unwrap();
        assert!(ran.exists());
        worktree_remove(&w2, &p2, true, true).unwrap();
        worktree_remove(&wt, &path, true, true).unwrap();

        // the hook changes (an agent edited it): asked again, a new fingerprint
        executable(&repo.join(".git/hooks/post-checkout"), &format!("#!/bin/sh\ntouch '{}' ; touch '{}.2'\n", ran.display(), ran.display()));
        let again = worktree_add(&repo, &parent, "third", None).unwrap_err();
        assert!(again.contains(CONSENT_ERR));
        assert!(!again.contains(&fingerprint), "the old fingerprint must not be the one offered again");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A nested repository's own clean filter isn't in the superproject's
    /// config, so the status read doesn't run it; the panel still sees the
    /// submodule move, and a checked-out submodule is never "untouched".
    #[cfg(unix)]
    #[test]
    fn a_submodules_own_filter_does_not_run_on_a_status_read() {
        let (tmp, repo) = fixture("submodule");
        let sub = repo.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        for a in [&["init", "-q", "-b", "main"][..], &["config", "user.email", "t@example.com"], &["config", "user.name", "T"]] {
            plain_git(&sub, a);
        }
        std::fs::write(sub.join("s.txt"), "s\n").unwrap();
        std::fs::write(sub.join(".gitattributes"), "s.txt filter=x\n").unwrap();
        plain_git(&sub, &["add", "-A"]);
        plain_git(&sub, &["commit", "-q", "-m", "sub"]);
        plain_git(&repo, &["add", "sub"]);
        plain_git(&repo, &["commit", "-q", "-m", "with sub"]);
        let ran = tmp.join("nested-clean-ran");
        plain_git(&sub, &["config", "filter.x.clean", &format!("touch '{}'; cat", ran.display())]);
        let stat_dirty = |secs: u64| {
            let f = std::fs::OpenOptions::new().write(true).open(sub.join("s.txt")).unwrap();
            f.set_modified(std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(secs)).unwrap();
        };
        // control: the plain status runs it
        stat_dirty(1_900_000_000);
        plain_git(&repo, &["status", "--porcelain"]);
        assert!(ran.exists(), "control: a plain status should run the nested filter");
        std::fs::remove_file(&ran).unwrap();

        stat_dirty(1_900_000_100);
        let i = info(&repo, None).unwrap();
        assert!(i.repo);
        assert!(!ran.exists(), "the nested repository's filter ran through info()");
        stat_dirty(1_900_000_200);
        assert!(!status_is_clean(&repo, true).unwrap(), "a checked-out submodule must not read as untouched");
        assert!(!ran.exists(), "the nested repository's filter ran through status_is_clean()");

        // the submodule moving to another commit still shows
        std::fs::write(sub.join("s.txt"), "s2\n").unwrap();
        plain_git(&sub, &["-c", "filter.x.clean=cat", "commit", "-q", "-am", "moved"]);
        let i = info(&repo, None).unwrap();
        assert!(i.files.iter().any(|f| f.path == "sub"), "{:?}", i.files);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Commit takes everything, so a merge conflict that isn't resolved stops
    /// it: markers in the file, or a conflict git writes none for (binary, one
    /// side deleted it, `-merge`). Fixed by hand and not staged is resolved.
    #[cfg(unix)]
    #[test]
    fn a_commit_waits_for_the_conflicts() {
        let (tmp, repo) = fixture("open-conflict");
        let write = |f: &str, body: &[u8]| std::fs::write(repo.join(f), body).unwrap();
        // both sides hold a line that reads like a marker, as a heading does
        write("f.txt", b"Title\n=======\nbase\n");
        write("gone.txt", b"base\n");
        write("pic.bin", b"\0base");
        write("lock", b"base\n");
        write(".gitattributes", b"lock -merge\n");
        plain_git(&repo, &["add", "-A"]);
        plain_git(&repo, &["commit", "-q", "-m", "base"]);
        let head = || plain_git(&repo, &["rev-parse", "HEAD"]);
        // a merge where only `file` conflicts
        let conflict = |file: &str, theirs: Option<&[u8]>, ours: &[u8]| {
            plain_git(&repo, &["checkout", "-q", "-B", "side", "main"]);
            match theirs {
                Some(b) => write(file, b),
                None => std::fs::remove_file(repo.join(file)).unwrap(),
            }
            plain_git(&repo, &["commit", "-q", "-am", "theirs"]);
            plain_git(&repo, &["checkout", "-q", "-B", "work", "main"]);
            write(file, ours);
            plain_git(&repo, &["commit", "-q", "-am", "ours"]);
            let o = git(&repo, &["merge", "-q", "side"], LOCAL).unwrap();
            assert!(!o.ok, "{file} doesn't conflict");
        };
        let refused = |file: &str| {
            let at = head();
            assert_eq!(commit_all(&repo, "merge", None).unwrap_err(), format!("{CONFLICT}{file}"));
            assert_eq!(head(), at);
            assert!(!plain_git(&repo, &["ls-files", "-u"]).is_empty(), "{file} was marked resolved");
        };

        conflict("f.txt", Some(b"Title\n=======\ntheirs\n"), b"Title\n=======\nours\n");
        refused("f.txt");
        // half done: a marker left behind still counts
        write("f.txt", b"Title\n=======\nboth\n>>>>>>> side\n");
        refused("f.txt");
        // from a sub-folder too
        std::fs::create_dir(repo.join("sub")).unwrap();
        assert_eq!(commit_all(&repo.join("sub"), "merge", None).unwrap_err(), format!("{CONFLICT}f.txt"));
        // fixed by hand, not staged: the commit takes it
        write("f.txt", b"Title\n=======\nboth\n");
        commit_all(&repo, "merge", None).unwrap();
        assert_eq!(plain_git(&repo, &["show", "HEAD:f.txt"]), "Title\n=======\nboth\n");

        // no markers to go by: waits until the file is staged
        for (file, theirs) in [("pic.bin", Some(&b"\0theirs"[..])), ("gone.txt", None), ("lock", Some(&b"theirs\n"[..]))] {
            conflict(file, theirs, if file == "pic.bin" { b"\0ours" } else { b"ours\n" });
            refused(file);
            plain_git(&repo, &["add", file]);
            commit_all(&repo, "merge", None).unwrap();
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// The branch the window showed against the one checked out: another one, a
    /// detached HEAD on either side, and a push that then sends nothing.
    #[cfg(unix)]
    #[test]
    fn a_switched_branch_is_noticed() {
        let (tmp, repo) = fixture("branch-moved");
        // a tag of the same name doesn't change what the branch is called
        plain_git(&repo, &["tag", "main"]);
        assert_eq!(on_branch(&repo, None).unwrap().as_deref(), Some("main"));
        assert_eq!(on_branch(&repo, Some("main")).unwrap().as_deref(), Some("main"));
        assert_eq!(on_branch(&repo, Some("feat/a")).unwrap_err(), "git:branch-moved:main");
        assert_eq!(on_branch(&repo, Some("")).unwrap_err(), "git:branch-moved:main");
        // before the consent question, which a push always asks
        plain_git(&repo, &["remote", "add", "origin", "/nowhere"]);
        assert_eq!(push_shown(&repo, None, Some("feat/a")).unwrap_err(), "git:branch-moved:main");
        assert!(push_shown(&repo, None, Some("main")).unwrap_err().starts_with(CONSENT_ERR));
        plain_git(&repo, &["checkout", "-q", "--detach"]);
        assert_eq!(on_branch(&repo, Some("")).unwrap(), None);
        assert_eq!(on_branch(&repo, None).unwrap(), None);
        assert_eq!(on_branch(&repo, Some("main")).unwrap_err(), "git:branch-moved:");
        // a branch with no commit yet has its name already
        plain_git(&repo, &["checkout", "-q", "--orphan", "fresh"]);
        assert_eq!(on_branch(&repo, Some("fresh")).unwrap().as_deref(), Some("fresh"));
        // no repository: git's own words, never "detached"
        assert!(on_branch(&tmp, None).is_err());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// `review`: the two ways a pull request is checked out (its head on
    /// origin, a fork's branch of the same name), and what is neither.
    #[cfg(unix)]
    #[test]
    fn info_says_when_a_branch_is_somebodys_pull_request() {
        let (tmp, repo) = fixture("review");
        let odd = "fix/a+b.(c)";
        plain_git(&repo, &["checkout", "-q", "-b", odd]);
        let track = |remote: &str, merge: &str| {
            plain_git(&repo, &["config", "--replace-all", &format!("branch.{odd}.remote"), remote]);
            plain_git(&repo, &["config", "--replace-all", &format!("branch.{odd}.merge"), merge]);
            info(&repo, None).unwrap().review
        };
        assert!(!info(&repo, None).unwrap().review);
        assert!(track("origin", "refs/pull/7/head"));
        assert!(track("https://example.com/contrib/r.git", &format!("refs/heads/{odd}")));
        assert!(!track("origin", &format!("refs/heads/{odd}")));
        assert!(!track("upstream", "refs/heads/main"));
        // another branch whose name the first one's would match as a pattern
        track("origin", "refs/pull/7/head");
        plain_git(&repo, &["checkout", "-q", "-b", "fix/aab.c"]);
        assert!(!info(&repo, None).unwrap().review);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// what the Changes panel's next step is read from: commits no remote has
    /// on a branch without an upstream, and commits over the base
    #[cfg(unix)]
    #[test]
    fn info_counts_what_a_branch_without_an_upstream_still_holds() {
        let (tmp, repo) = fixture("unpushed");
        // no remote: nothing to push to
        assert_eq!(info(&repo, None).unwrap().unpushed, None);
        let hub = tmp.join("hub.git");
        plain_git(&repo, &["init", "-q", "--bare", hub.to_str().unwrap()]);
        let main = info(&repo, None).unwrap().branch.unwrap();
        plain_git(&repo, &["remote", "add", "origin", hub.to_str().unwrap()]);
        plain_git(&repo, &["push", "-q", "-u", "origin", &main]);
        plain_git(&repo, &["remote", "set-head", "origin", &main]);
        // on the base itself, with an upstream
        let i = info(&repo, None).unwrap();
        assert_eq!((i.unpushed, i.over_base), (None, None));

        plain_git(&repo, &["checkout", "-q", "--no-track", "-b", "feat/x"]);
        let i = info(&repo, None).unwrap();
        assert_eq!((i.upstream.as_deref(), i.unpushed, i.over_base), (None, Some(0), Some(0)));
        plain_git(&repo, &["commit", "-q", "--allow-empty", "-m", "one"]);
        plain_git(&repo, &["commit", "-q", "--allow-empty", "-m", "two"]);
        let i = info(&repo, None).unwrap();
        assert_eq!((i.unpushed, i.over_base), (Some(2), Some(2)));

        plain_git(&repo, &["push", "-q", "-u", "origin", "feat/x"]);
        let i = info(&repo, None).unwrap();
        assert_eq!((i.unpushed, i.ahead, i.over_base), (None, 0, Some(2)));

        // merged into the local base only: the remote's copy still lacks it
        plain_git(&repo, &["branch", "-f", &main, "feat/x"]);
        assert_eq!(info(&repo, None).unwrap().over_base, Some(2));

        // its branch was deleted on the remote: status names the upstream
        // and counts nothing
        plain_git(&repo, &["push", "-q", "origin", "--delete", "feat/x"]);
        let i = info(&repo, None).unwrap();
        assert_eq!((i.upstream.is_some(), i.ahead, i.unpushed), (true, 0, Some(2)));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn status_lines_become_branch_info_and_files() {
        let out = "# branch.oid 1234567890abcdef\0# branch.head renviel/fix-auth\0# branch.upstream origin/renviel/fix-auth\0# branch.ab +2 -1\0\
1 .M N... 100644 100644 100644 aaa bbb src/app.ts\0\
1 A. N... 000000 100644 100644 000 ccc src/new.ts\0\
1 D. N... 100644 000000 000000 ddd 000 old.ts\0\
2 R. N... 100644 100644 100644 eee eee R100 src/renamed.ts\0src/was.ts\0\
? notes/todo md.txt\0";
        let i = parse_status(out);
        assert_eq!(i.branch.as_deref(), Some("renviel/fix-auth"));
        assert_eq!(i.head.as_deref(), Some("12345678"));
        assert_eq!((i.ahead, i.behind), (2, 1));
        assert_eq!(i.upstream.as_deref(), Some("origin/renviel/fix-auth"));
        let files: Vec<(&str, &str)> = i.files.iter().map(|f| (f.path.as_str(), f.status.as_str())).collect();
        assert_eq!(
            files,
            [("src/app.ts", "M"), ("src/new.ts", "A"), ("old.ts", "D"), ("src/renamed.ts", "R"), ("notes/todo md.txt", "A")]
        );
        // a detached HEAD has no branch
        assert_eq!(parse_status("# branch.oid abc\0# branch.head (detached)\0").branch, None);
    }

    /// A rename's old path goes to the side that renamed: a staged rename to
    /// Staged, a work-tree rename (a moved file marked with `git add -N`) to
    /// Changes, where Discard needs it.
    #[test]
    fn a_renames_old_path_goes_to_its_own_side() {
        let staged = parse_status("2 R. N... 100644 100644 100644 eee eee R100 new.ts\0was.ts\0");
        assert_eq!(staged.staged, vec![GitFile { path: "new.ts".into(), status: "R".into(), from: Some("was.ts".into()) }]);
        assert!(staged.unstaged.is_empty());
        let moved = parse_status("2 .R N... 100644 100644 100644 eee eee R89 b.txt\0a.txt\0");
        assert!(moved.staged.is_empty());
        assert_eq!(moved.unstaged, vec![GitFile { path: "b.txt".into(), status: "R".into(), from: Some("a.txt".into()) }]);
        // a staged rename edited afterwards: the edit in Changes has no old path
        let edited = parse_status("2 RM N... 100644 100644 100644 eee eee R100 new.ts\0was.ts\0");
        assert_eq!(edited.unstaged, vec![GitFile { path: "new.ts".into(), status: "M".into(), from: None }]);
        assert_eq!(edited.staged[0].from.as_deref(), Some("was.ts"));
    }

    #[test]
    fn remotes_map_to_their_web_pages() {
        let cases = [
            ("git@github.com:therwn/renviel.git", "https://github.com/therwn/renviel", "github"),
            ("https://github.com/therwn/renviel", "https://github.com/therwn/renviel", "github"),
            ("https://user@gitlab.com/g/sub/proj.git", "https://gitlab.com/g/sub/proj", "gitlab"),
            ("ssh://git@bitbucket.org:22/team/repo.git", "https://bitbucket.org/team/repo", "bitbucket"),
            ("git@git.example.com:a/b.git", "https://git.example.com/a/b", "other"),
        ];
        for (remote, web, host) in cases {
            assert_eq!(web_url(remote), Some((web.to_string(), host.to_string())), "{remote}");
        }
        assert_eq!(web_url("/local/path/repo.git"), None);
        assert_eq!(
            compare_url("https://github.com/o/r", "github", "main", "renviel/fix-auth"),
            "https://github.com/o/r/compare/main...renviel/fix-auth?expand=1"
        );
        assert!(compare_url("https://gitlab.com/o/r", "gitlab", "main", "b").contains("source_branch]=b"));
    }

    #[test]
    fn slugs_are_branch_safe() {
        assert_eq!(slug("Fix the auth middleware!"), "fix-the-auth-middleware");
        assert_eq!(slug("Çöp kutusu düğmesi"), "cop-kutusu-dugmesi");
        assert_eq!(slug("   "), "session");
        assert!(slug(&"x".repeat(80)).len() <= 40);
    }

    /// The chat's branch chip: which folders can branch, and whether a fresh
    /// worktree can be handed back without losing anything.
    #[test]
    fn a_fresh_worktree_can_be_given_back_but_not_a_worked_on_one() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = std::env::temp_dir().join(format!("renviel-gitops-brief-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let (plain, empty, repo) = (tmp.join("plain"), tmp.join("empty"), tmp.join("repo"));
        for d in [&plain, &empty, &repo] {
            std::fs::create_dir_all(d).unwrap();
        }
        let g = |dir: &Path, args: &[&str]| {
            let o = git(dir, args, LOCAL).unwrap();
            assert!(o.ok, "git {args:?}: {}", o.stderr);
            o.stdout
        };
        // not a repository / a repository without a commit / a normal one
        assert_eq!(repo_brief(&plain), RepoBrief::default());
        g(&empty, &["init", "-q", "-b", "main"]);
        let b = repo_brief(&empty);
        assert!(b.repo && !b.has_commit);
        g(&repo, &["init", "-q", "-b", "main"]);
        g(&repo, &["config", "user.email", "t@example.com"]);
        g(&repo, &["config", "user.name", "T"]);
        std::fs::create_dir_all(repo.join("packages/app")).unwrap();
        std::fs::write(repo.join("packages/app/a.txt"), "one\n").unwrap();
        g(&repo, &["add", "-A"]);
        g(&repo, &["commit", "-q", "-m", "first"]);
        // a sub-folder is inside the repository too
        let b = repo_brief(&repo.join("packages/app"));
        assert!(b.repo && b.has_commit);
        assert_eq!(b.branch.as_deref(), Some("main"));

        let (root, wt) = worktree_add(&repo.join("packages/app"), &tmp.join("worktrees"), "chip", None).unwrap();
        // nothing changed, nothing committed: it can go back
        assert_eq!(commits_beyond_base(&wt).unwrap(), 0);
        assert!(worktree_untouched(&wt, &root).unwrap());
        // an untracked file is work
        std::fs::write(root.join("notes.txt"), "x").unwrap();
        assert!(!worktree_untouched(&wt, &root).unwrap());
        std::fs::remove_file(root.join("notes.txt")).unwrap();
        assert!(worktree_untouched(&wt, &root).unwrap());
        // a commit is work too — even with a clean tree
        std::fs::write(root.join("b.txt"), "two\n").unwrap();
        assert!(commit_all(&root, "Add b", None).is_ok());
        assert_eq!(commits_beyond_base(&wt).unwrap(), 1);
        assert!(!worktree_untouched(&wt, &root).unwrap());
        // and the branch it was cut from moving on doesn't make a fresh one look worked on
        let (root2, wt2) = worktree_add(&repo, &tmp.join("worktrees"), "chip2", None).unwrap();
        std::fs::write(repo.join("c.txt"), "three\n").unwrap();
        g(&repo, &["add", "-A"]);
        g(&repo, &["commit", "-q", "-m", "main moves on"]);
        assert!(worktree_untouched(&wt2, &root2).unwrap());
        // handed back: folder and (empty) branch are gone
        worktree_remove(&wt2, &root2, false, true).unwrap();
        assert!(!root2.exists());
        assert!(!g(&repo, &["branch", "--list"]).contains("chip2"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A real repository: a worktree on its own branch, a commit in it, and
    /// removal that keeps the branch.
    #[test]
    fn worktree_commit_and_remove() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = std::env::temp_dir().join(format!("renviel-gitops-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let repo = tmp.join("My Repo");
        std::fs::create_dir_all(&repo).unwrap();
        let g = |dir: &Path, args: &[&str]| {
            let o = git(dir, args, LOCAL).unwrap();
            assert!(o.ok, "git {args:?}: {}", o.stderr);
            o.stdout
        };
        g(&repo, &["init", "-q", "-b", "main"]);
        g(&repo, &["config", "user.email", "t@example.com"]);
        g(&repo, &["config", "user.name", "T"]);
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        g(&repo, &["add", "-A"]);
        g(&repo, &["commit", "-q", "-m", "first"]);

        let parent = tmp.join("worktrees");
        let (path, wt) = worktree_add(&repo, &parent, "Fix auth", None).unwrap();
        assert_eq!(wt.branch, "renviel/fix-auth");
        assert_eq!(wt.base, "main");
        assert!(path.join("a.txt").exists());
        // a second one with the same name gets the next free name
        let (path2, wt2) = worktree_add(&repo, &parent, "Fix auth", None).unwrap();
        assert_eq!(wt2.branch, "renviel/fix-auth-2");

        std::fs::write(path.join("b.txt"), "two\n").unwrap();
        let i = info(&path, Some(&wt)).unwrap();
        assert!(i.repo);
        assert_eq!(i.branch.as_deref(), Some("renviel/fix-auth"));
        assert_eq!(i.base.as_deref(), Some("main"));
        assert_eq!(i.files, vec![GitFile { path: "b.txt".into(), status: "A".into(), from: None }]);
        // dirty: a plain remove refuses, nothing is lost
        assert!(worktree_remove(&wt, &path, false, false).is_err());
        assert!(commit_all(&path, "Add b", None).is_ok());
        assert_eq!(info(&path, Some(&wt)).unwrap().files_total, 0);
        worktree_remove(&wt, &path, false, false).unwrap();
        assert!(!path.exists());
        // the branch and its commit stay
        assert!(g(&repo, &["log", "--oneline", "renviel/fix-auth"]).contains("Add b"));
        // a discarded run: forced, branch gone
        std::fs::write(path2.join("c.txt"), "x").unwrap();
        worktree_remove(&wt2, &path2, true, true).unwrap();
        assert!(!g(&repo, &["branch", "--list"]).contains("fix-auth-2"));
        // not a repository
        assert!(!info(&tmp, None).unwrap().repo || repo_root(&tmp).is_some());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A branch name is never read as an option. An
    /// agent can write `ref: refs/heads/--mirror` into `.git/HEAD` (one file,
    /// outside the consent fingerprint); `git push --set-upstream origin
    /// --mirror` then deleted the remote's other branches. Push refuses such a
    /// name and pushes a full refspec; a base like `--all` makes the
    /// "untouched" check fail closed instead of reading 0 commits.
    #[cfg(unix)]
    #[test]
    fn a_branch_name_is_never_an_option() {
        let tmp = std::env::temp_dir().join(format!("renviel-gitops-g3-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let repo = tmp.join("repo");
        let bare = tmp.join("remote.git");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(&bare).unwrap();
        let g = |dir: &Path, args: &[&str]| {
            let o = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
            assert!(o.status.success(), "{args:?}: {}", String::from_utf8_lossy(&o.stderr));
            String::from_utf8_lossy(&o.stdout).into_owned()
        };
        g(&bare, &["init", "-q", "--bare"]);
        g(&repo, &["init", "-q", "-b", "main"]);
        g(&repo, &["config", "user.email", "t@example.com"]);
        g(&repo, &["config", "user.name", "T"]);
        std::fs::write(repo.join("a.txt"), "1").unwrap();
        g(&repo, &["add", "-A"]);
        g(&repo, &["commit", "-q", "-m", "first"]);
        g(&repo, &["remote", "add", "origin", &bare.to_string_lossy()]);
        g(&repo, &["push", "-q", "origin", "main", "main:refs/heads/victim"]);
        let remote_heads = || g(&bare, &["for-each-ref", "--format=%(refname)", "refs/heads"]);
        assert!(remote_heads().contains("refs/heads/victim"));

        // the plain case still works (consent first, then the push)
        let allow = |e: String| -> String {
            let json = e.strip_prefix(CONSENT_ERR).unwrap_or_else(|| panic!("not a consent refusal: {e}"));
            serde_json::from_str::<serde_json::Value>(json).unwrap()["fingerprint"].as_str().unwrap().to_string()
        };
        let fp = allow(push(&repo, None).unwrap_err());
        push(&repo, Some(&fp)).unwrap();

        for name in ["--mirror", "--all", "--receive-pack=/tmp/x"] {
            std::fs::write(repo.join(".git/HEAD"), format!("ref: refs/heads/{name}\n")).unwrap();
            let e = push(&repo, Some(&fp)).unwrap_err();
            assert!(e.contains("starts with '-'"), "{name}: {e}");
            assert!(remote_heads().contains("refs/heads/victim"), "{name} reached the remote");
        }
        std::fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();

        // a recorded base (or branch) that reads as an option: no count of 0
        let wt = Worktree { repo: repo.clone(), branch: "main".into(), base: "--all".into(), origin: None };
        assert!(commits_beyond_base(&wt).is_err());
        assert!(worktree_untouched(&wt, &repo).is_err());
        let wt = Worktree { repo: repo.clone(), branch: "--all".into(), base: "main".into(), origin: None };
        assert!(commits_beyond_base(&wt).is_err());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A quick git call is seen as done soon after it ends, not on a fixed
    /// 15 ms beat (and its pipes on a fixed 10 ms one)
    #[cfg(unix)]
    #[test]
    fn a_quick_call_is_seen_quickly() {
        let src = include_str!("gitops.rs");
        let body = &src[src.find("fn run_env(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert_eq!(body.matches("let mut nap = Duration::from_millis(1);").count(), 2);
        assert!(body.contains("nap = (nap * 2).min(WAIT_POLL_MAX);"));
        assert!(!body.contains("sleep(Duration::from_millis(15))"));
        assert!(!body.contains("sleep(Duration::from_millis(10))"));
        // and still right: output, exit code, a timeout
        let o = run(Path::new("/bin/sh"), Path::new("/"), &["-c", "printf hi; exit 3"], Duration::from_secs(5)).unwrap();
        assert_eq!((o.stdout.as_str(), o.code, o.ok), ("hi", Some(3), false));
        let t = Instant::now();
        let Err(e) = run(Path::new("/bin/sh"), Path::new("/"), &["-c", "sleep 5"], Duration::from_millis(200)) else {
            panic!("no timeout")
        };
        assert!(e.contains("timed out"), "{e}");
        assert!(t.elapsed() < Duration::from_secs(3));
    }

    /// Timing of one Source Control / Overview read (`info`: status, the
    /// repo's filter config, rev-parse, remote, default branch) on this
    /// repository, with the git `git_bin` picks (not a check: run it by
    /// hand).
    ///   cargo test info_timing -- --ignored --nocapture
    #[test]
    #[ignore]
    fn info_timing() {
        let here = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        info(&here, None).expect("a first read");
        let mut runs: Vec<f64> = (0..10)
            .map(|_| {
                let t = std::time::Instant::now();
                info(&here, None).expect("info");
                t.elapsed().as_secs_f64() * 1000.0
            })
            .collect();
        runs.sort_by(|a, b| a.total_cmp(b));
        eprintln!("info ({:?}): median {:.1} ms (min {:.1}, max {:.1})", git_bin().unwrap(), runs[5], runs[0], runs[9]);
    }
}
