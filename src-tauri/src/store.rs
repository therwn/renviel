use crate::model::{Account, Profile, Session, Settings};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

pub fn app_dir() -> PathBuf {
    // unit tests (checkpoints, cleanup) never touch the user's real data
    if cfg!(test) {
        return std::env::temp_dir().join(format!("renviel-test-data-{}", std::process::id()));
    }
    dirs::home_dir().unwrap_or_default().join(".renviel")
}

/// Owner-only permissions (macOS). Home folders there are world-listable
/// (drwxr-xr-x), so default-mode data under ~/.renviel let any other local
/// account read transcripts, MCP tokens in settings.json, a Qwen key in a
/// profile's settings.json and the checkpoint copies of private project
/// folders. Windows profile ACLs already keep other users out.
#[cfg(not(target_os = "windows"))]
fn restrict(path: &Path, mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
}

#[cfg(target_os = "windows")]
fn restrict(_path: &Path, _mode: u32) -> std::io::Result<()> {
    Ok(())
}

/// `create_dir_all` + 0700 — also tightens a folder an older version made.
pub fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    restrict(dir, 0o700)
}

/// Write a file only this user can read (0600) — for anything holding a
/// secret or a transcript.
pub fn write_private(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(not(target_os = "windows"))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path)?;
    // the mode only applies to a NEW file — tighten one written before (a
    // file we may write but not chmod still gets written)
    let _ = restrict(path, 0o600);
    f.write_all(contents)?;
    // on the disk before anything (a rename) relies on it: a power cut right
    // after the rename left a 0-byte settings.json / session file otherwise
    f.sync_all()
}

/// Saves a file the PERSON owns (the editor's buffers) without a moment
/// where it is empty or half written: a temp file in the same folder,
/// flushed to disk, given the original's permissions, then renamed over it.
/// A truncate-and-write left a 0-byte source file after a crash, a full disk
/// or an abort mid-write. A symlink is followed (the link stays a link and
/// its target gets the new text). Written in place instead, as before, where
/// a rename would change what the file is: a new file (nothing to lose), a
/// file with other hard links, a read-only file (the write is refused as
/// before), or a folder that doesn't let us create the
/// temp file / rename into it.
pub fn replace_file(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let target = match std::fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_symlink() => std::fs::canonicalize(path)?,
        Ok(_) => path.to_path_buf(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return std::fs::write(path, contents),
        Err(e) => return Err(e),
    };
    let meta = std::fs::metadata(&target)?;
    // a read-only file must keep refusing the save (a rename would replace it)
    if meta.permissions().readonly() {
        return std::fs::write(&target, contents);
    }
    #[cfg(not(target_os = "windows"))]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() > 1 {
            return std::fs::write(&target, contents);
        }
    }
    let name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = target.with_file_name(format!(".{name}.renviel-{}-{seq}.tmp", std::process::id()));
    let staged = (|| {
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(contents)?;
        f.sync_all()?;
        drop(f);
        std::fs::set_permissions(&tmp, meta.permissions())
    })();
    if staged.is_err() {
        let _ = std::fs::remove_file(&tmp);
        return std::fs::write(&target, contents);
    }
    match std::fs::rename(&tmp, &target) {
        Ok(()) => Ok(()),
        Err(_) => {
            let _ = std::fs::remove_file(&tmp);
            std::fs::write(&target, contents)
        }
    }
}

#[derive(Default)]
pub struct Store {
    pub settings: Settings,
    pub profiles: Vec<Profile>,
    /// every session; a transcript's rows are in memory only while it is in
    /// use (`transcript.rs`: read from its file when needed, let go again by
    /// `rest_transcripts`)
    pub sessions: HashMap<String, Session>,
    /// stored profiles of providers this build no longer has
    /// (`model::REMOVED_PROVIDERS`), exactly as profiles.json held them: written
    /// back with every profile save, so their homes (which can hold a
    /// plaintext key or token) and keychain items stay reachable for
    /// Settings → Data's "Remove data of removed providers"
    /// (`main::remove_removed_provider_data`)
    pub removed_profiles: Vec<serde_json::Value>,
    /// signed-in Renviel account (None = signed out)
    pub account: Option<Account>,
    /// token value last read from / written to the keychain — every keychain
    /// access can raise a macOS password prompt, so writes are skipped when
    /// nothing changed (account_refresh re-saves identity fields at each boot)
    keychain_mirror: std::cell::RefCell<Option<String>>,
}

fn profiles_path() -> PathBuf {
    app_dir().join("profiles.json")
}
fn settings_path() -> PathBuf {
    app_dir().join("settings.json")
}
fn account_path() -> PathBuf {
    app_dir().join("account.json")
}
#[cfg(test)]
pub(crate) fn now_for_tests() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs()
}

/// where a session is saved
pub(crate) fn session_path(id: &str) -> PathBuf {
    sessions_dir().join(format!("{id}.json"))
}

fn sessions_dir() -> PathBuf {
    app_dir().join("sessions")
}

/// Crash-safe write: temp file + rename (atomic on the same volume, and
/// std's rename replaces the target on Windows too). A plain `fs::write`
/// truncates first, so a crash mid-write left a half-written JSON file.
fn write_atomic(path: &Path, contents: &str) -> std::io::Result<()> {
    if is_unread(path) {
        return Err(std::io::Error::other(NOT_READ));
    }
    // a temp name of its own: two saves of one file at once each renamed the
    // other's `x.json.tmp` (or found it gone), and one failed;
    // `sync_mcp_files` sweeps stale `.tmp` leftovers
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.{}-{n}.tmp", std::process::id()));
    // 0600 — the rename keeps the temp file's mode; synced inside
    // (a full disk: what did fit must not stay and fill it further)
    write_private(&tmp, contents.as_bytes()).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    rename_retrying(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    // the rename itself on the disk too (the folder's entry), where the OS lets
    // a folder be synced
    #[cfg(unix)]
    if let Some(dir) = path.parent() {
        let _ = std::fs::File::open(dir).and_then(|d| d.sync_all());
    }
    Ok(())
}

/// A rename over a file another process holds open for a moment (Windows:
/// an antivirus scan, the search indexer, a backup tool) fails with "access
/// denied"; a few short retries ride that out instead of losing the save.
pub(crate) fn rename_retrying(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut last = None;
    for wait in [0u64, 20, 60, 150] {
        if wait > 0 {
            std::thread::sleep(std::time::Duration::from_millis(wait));
        }
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(e),
            Err(e) => last = Some(e),
        }
    }
    Err(last.unwrap_or_else(|| std::io::Error::other("rename failed")))
}

/// Session files and profiles.json are written by a thread of their own, in
/// the order they were saved; a file saved again before its turn came is
/// written once, with the newest content. A save
/// cost 7–9 ms (measured: mostly the sync to disk) and every caller made it
/// with the store lock held, so the window's commands waited behind it.
/// The way out waits for the queue (`flush`, from `kill_all_children`).
pub(crate) mod writer {
    use std::collections::{HashMap, HashSet, VecDeque};
    use std::path::{Path, PathBuf};
    use std::sync::{Condvar, Mutex, TryLockError};
    use std::time::{Duration, Instant};

    pub enum Job {
        Write(String),
        Remove,
    }

    #[derive(Default)]
    struct Queue {
        order: VecDeque<PathBuf>,
        jobs: HashMap<PathBuf, Job>,
        /// a job taken off the queue and not done yet
        busy: bool,
        /// the path of that job
        current: Option<PathBuf>,
        /// the hash (`super::text_hash`) of what each path last got written,
        /// once the write succeeded: what `on_disk` checks
        written: HashMap<PathBuf, u64>,
        /// writes that failed: their text stays in `jobs` (reads see it),
        /// out of `order` until the next try
        failed: HashSet<PathBuf>,
        /// paths whose last write failed, waiting or being tried again: the
        /// window's notice stays until every one is written
        stuck: HashSet<PathBuf>,
        /// why the last of them failed, for the window
        why: Option<&'static str>,
        /// when the failed ones were last tried
        tried: Option<Instant>,
        started: bool,
    }

    /// how long a failed write waits for its next try
    const RETRY_EVERY: Duration = Duration::from_millis(if cfg!(test) { 300 } else { 15_000 });

    /// what a job left behind
    enum Done {
        /// written: the text's hash
        Written(u64),
        /// removed, or a file that isn't written in this run (`super::is_unread`)
        Gone,
        /// not written: the text for the next try, and why
        Failed(String, &'static str),
    }

    #[derive(Default)]
    pub struct Writer {
        q: Mutex<Queue>,
        cv: Condvar,
    }

    pub static WRITER: std::sync::LazyLock<Writer> = std::sync::LazyLock::new(Writer::default);

    impl Writer {
        fn lock(&self) -> std::sync::MutexGuard<'_, Queue> {
            self.q.lock().unwrap_or_else(|e| e.into_inner())
        }

        /// Queues `job` for `path`, replacing one still waiting for it.
        pub fn put(&'static self, path: PathBuf, job: Job) {
            let mut q = self.lock();
            let waiting = q.jobs.insert(path.clone(), job).is_some();
            if q.failed.remove(&path) || !waiting {
                q.order.push_back(path);
            }
            if !q.started {
                q.started = std::thread::Builder::new().name("renviel-writer".into()).spawn(move || self.run()).is_ok();
            }
            if !q.started {
                // no thread: the save is done here, as before
                let jobs: Vec<(PathBuf, Job)> = {
                    let q = &mut *q;
                    q.order.drain(..).filter_map(|p| q.jobs.remove(&p).map(|j| (p, j))).collect()
                };
                drop(q);
                for (p, j) in jobs {
                    let done = run_job(&p, j);
                    self.lock().note(p, done);
                }
                self.tell();
                return;
            }
            self.cv.notify_all();
        }

        fn run(&self) {
            loop {
                self.step(true);
            }
        }

        /// Does the next job, waiting for one when `wait`; false when there
        /// was none.
        fn step(&self, wait: bool) -> bool {
            let (path, job) = {
                let mut q = self.lock();
                loop {
                    // by the clock, not by a quiet wait: other saves keep coming
                    if q.retry_in().is_some_and(|d| d.is_zero()) {
                        q.retry_failed();
                    }
                    if let Some(p) = q.order.pop_front() {
                        let Some(job) = q.jobs.remove(&p) else { continue };
                        q.busy = true;
                        q.current = Some(p.clone());
                        break (p, job);
                    }
                    if !wait {
                        return false;
                    }
                    q = match q.retry_in() {
                        None => self.cv.wait(q).unwrap_or_else(|e| e.into_inner()),
                        Some(d) => self.cv.wait_timeout(q, d).unwrap_or_else(|e| e.into_inner()).0,
                    };
                }
            };
            let done = run_job(&path, job);
            {
                let mut q = self.lock();
                q.busy = false;
                q.current = None;
                q.note(path, done);
            }
            self.cv.notify_all();
            self.tell();
            true
        }

        /// Why saves are waiting for another try: "full" | "denied" |
        /// "other"; None = everything asked for was written.
        pub fn trouble(&self) -> Option<&'static str> {
            let q = self.lock();
            q.why.filter(|_| !q.stuck.is_empty())
        }

        /// The window hears of a failed save, and of the one that ended it.
        /// Outside the queue's lock: the window's answer takes it.
        fn tell(&self) {
            static TOLD: Mutex<Option<&'static str>> = Mutex::new(None);
            if !std::ptr::eq(self, &*WRITER) {
                return; // a test's own writer
            }
            let now = self.trouble();
            let mut told = TOLD.lock().unwrap_or_else(|e| e.into_inner());
            if *told != now {
                *told = now;
                drop(told);
                crate::tell_app_notices();
            }
        }

        /// Whether `path` holds the text whose hash is `hash`: written by the
        /// queue (and the write succeeded), with nothing for it still queued
        /// or being written.
        pub fn on_disk(&self, path: &Path, hash: u64) -> bool {
            let q = self.lock();
            !q.jobs.contains_key(path) && q.current.as_deref() != Some(path) && q.written.get(path) == Some(&hash)
        }

        /// A write made outside the queue (tests write inline).
        pub fn note_written(&self, path: PathBuf, hash: u64) {
            self.lock().written.insert(path, hash);
        }

        /// What `path` will hold once the queue is done with it, as far as the
        /// queue knows: `Some(Some(text))` a write still waiting, `Some(None)`
        /// a removal still waiting, `None` nothing queued (the file is what
        /// it holds). Waits while `path` itself is being written.
        pub fn saved_text(&self, path: &Path) -> Option<Option<String>> {
            let mut q = self.lock();
            loop {
                match q.jobs.get(path) {
                    Some(Job::Write(text)) => return Some(Some(text.clone())),
                    Some(Job::Remove) => return Some(None),
                    None => {}
                }
                if q.current.as_deref() != Some(path) {
                    return None;
                }
                q = self.cv.wait(q).unwrap_or_else(|e| e.into_inner());
            }
        }

        /// Waits until everything saved so far is on disk, at most until
        /// `until`; true when it is. Writes that failed get one more try.
        /// Polls with `try_lock`: on the panic path a lock held by the thread
        /// that panicked must not hang the exit.
        pub fn flush(&self, until: Instant) -> bool {
            let mut retried = false;
            loop {
                let held = match self.q.try_lock() {
                    Ok(q) => Some(q),
                    Err(TryLockError::Poisoned(p)) => Some(p.into_inner()),
                    Err(TryLockError::WouldBlock) => None,
                };
                if let Some(mut q) = held {
                    if !retried {
                        retried = true;
                        q.retry_failed();
                        self.cv.notify_all();
                    }
                    if q.order.is_empty() && !q.busy {
                        return q.failed.is_empty();
                    }
                }
                if Instant::now() >= until {
                    return false;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    }

    impl Queue {
        /// What a finished job left on disk. A failed write keeps its text for
        /// the next try, unless something newer was queued for the file meanwhile.
        fn note(&mut self, path: PathBuf, done: Done) {
            match done {
                Done::Written(hash) => {
                    self.stuck.remove(&path);
                    self.written.insert(path, hash);
                }
                Done::Gone => {
                    self.stuck.remove(&path);
                    self.written.remove(&path);
                }
                Done::Failed(text, why) => {
                    self.written.remove(&path);
                    self.why = Some(why);
                    self.stuck.insert(path.clone());
                    if self.failed.is_empty() {
                        self.tried = Some(Instant::now());
                    }
                    if let std::collections::hash_map::Entry::Vacant(v) = self.jobs.entry(path.clone()) {
                        v.insert(Job::Write(text));
                        self.failed.insert(path);
                    }
                }
            }
        }

        fn retry_failed(&mut self) {
            self.tried = Some(Instant::now());
            self.order.extend(self.failed.drain());
        }

        /// How long until the failed writes are tried again; None = there are none.
        fn retry_in(&self) -> Option<Duration> {
            let since = self.tried.map_or(RETRY_EVERY, |t| t.elapsed());
            (!self.failed.is_empty()).then(|| RETRY_EVERY.saturating_sub(since))
        }
    }

    fn reason(e: &std::io::Error) -> &'static str {
        use std::io::ErrorKind::{PermissionDenied, QuotaExceeded, ReadOnlyFilesystem, StorageFull};
        match e.kind() {
            StorageFull | QuotaExceeded => "full",
            PermissionDenied | ReadOnlyFilesystem => "denied",
            _ => "other",
        }
    }

    fn run_job(path: &Path, job: Job) -> Done {
        match job {
            Job::Write(text) => match super::write_atomic(path, &text) {
                Ok(()) => Done::Written(super::text_hash(&text)),
                Err(e) => {
                    super::log_error(&format!("couldn't write {}: {e}", path.display()));
                    if super::is_unread(path) {
                        Done::Gone
                    } else {
                        Done::Failed(text, reason(&e))
                    }
                }
            },
            Job::Remove => {
                let _ = std::fs::remove_file(path);
                Done::Gone
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// a writer of its own (leaked: `put` needs 'static) over a temp folder
        fn writer() -> (&'static Writer, PathBuf) {
            static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
            let dir = std::env::temp_dir().join(format!("rv-writer-{}-{}", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::SeqCst)));
            std::fs::create_dir_all(&dir).unwrap();
            (Box::leak(Box::default()), dir)
        }

        #[test]
        fn writes_in_order_and_the_newest_wins() {
            let (w, dir) = writer();
            let a = dir.join("a.json");
            let b = dir.join("b.json");
            for i in 0..50 {
                w.put(a.clone(), Job::Write(format!("{{\"n\":{i}}}")));
            }
            w.put(b.clone(), Job::Write("{}".into()));
            assert!(w.flush(Instant::now() + Duration::from_secs(10)));
            assert_eq!(std::fs::read_to_string(&a).unwrap(), "{\"n\":49}");
            assert!(b.is_file());
            // a removal after a write: gone, and a write after it brings it back
            w.put(b.clone(), Job::Write("{\"x\":1}".into()));
            w.put(b.clone(), Job::Remove);
            assert!(w.flush(Instant::now() + Duration::from_secs(10)));
            assert!(!b.exists());
            w.put(b.clone(), Job::Remove);
            w.put(b.clone(), Job::Write("{\"x\":2}".into()));
            assert!(w.flush(Instant::now() + Duration::from_secs(10)));
            assert_eq!(std::fs::read_to_string(&b).unwrap(), "{\"x\":2}");
            // no temp file left beside them
            let left: Vec<String> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
            assert!(left.iter().all(|n| !n.ends_with(".tmp")), "{left:?}");
            let _ = std::fs::remove_dir_all(&dir);
        }

        /// a read of a session file sees what a queued save will write, and
        /// waits for one being written
        #[test]
        fn a_queued_save_is_read_through() {
            let w: &'static Writer = Box::leak(Box::default());
            let (a, b, c) = (PathBuf::from("/x/a.json"), PathBuf::from("/x/b.json"), PathBuf::from("/x/c.json"));
            {
                let mut q = w.lock();
                q.jobs.insert(a.clone(), Job::Write("new".into()));
                q.jobs.insert(b.clone(), Job::Remove);
                q.busy = true;
                q.current = Some(c.clone());
            }
            assert_eq!(w.saved_text(&a), Some(Some("new".into())));
            // written once before, but a newer save is still queued: not on disk
            w.lock().written.insert(a.clone(), 7);
            assert!(!w.on_disk(&a, 7));
            w.lock().jobs.remove(&a);
            assert!(w.on_disk(&a, 7) && !w.on_disk(&a, 8));
            w.lock().jobs.insert(a.clone(), Job::Write("new".into()));
            assert_eq!(w.saved_text(&b), Some(None));
            assert_eq!(w.saved_text(Path::new("/x/other.json")), None);
            let t = Instant::now();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(80));
                let mut q = w.lock();
                q.busy = false;
                q.current = None;
                drop(q);
                w.cv.notify_all();
            });
            assert_eq!(w.saved_text(&c), None);
            assert!(t.elapsed() >= Duration::from_millis(60));
        }

        /// A write that fails keeps its text: reads see it, a newer save
        /// replaces it, and it lands once the disk takes it again.
        #[test]
        fn a_failed_write_is_kept_and_tried_again() {
            let (w, dir) = writer();
            let later = || Instant::now() + Duration::from_secs(10);
            // no such folder yet: every write into it fails
            let a = dir.join("gone").join("a.json");
            w.put(a.clone(), Job::Write("1".into()));
            assert!(!w.flush(later()), "nothing was saved");
            assert_eq!(w.trouble(), Some("other"));
            assert_eq!(w.saved_text(&a), Some(Some("1".into())));
            assert!(!w.on_disk(&a, super::super::text_hash("1")));
            w.put(a.clone(), Job::Write("2".into()));
            assert!(!w.flush(later()));
            assert_eq!(w.saved_text(&a), Some(Some("2".into())));
            // possible again: the way out tries once more, with the newest text
            std::fs::create_dir_all(dir.join("gone")).unwrap();
            assert!(w.flush(later()));
            assert_eq!(std::fs::read_to_string(&a).unwrap(), "2");
            assert_eq!(w.trouble(), None);
            assert!(w.on_disk(&a, super::super::text_hash("2")));
            // a removal ends a failed write too
            let b = dir.join("none").join("b.json");
            w.put(b.clone(), Job::Write("1".into()));
            assert!(!w.flush(later()));
            w.put(b.clone(), Job::Remove);
            assert!(w.flush(later()));
            assert_eq!(w.trouble(), None);
            let _ = std::fs::remove_dir_all(&dir);
        }

        /// Other saves going well neither put its next try off nor end the notice.
        #[test]
        fn a_failed_write_is_tried_again_while_others_are_saved() {
            let (w, dir) = writer();
            let a = dir.join("gone").join("a.json");
            w.put(a.clone(), Job::Write("1".into()));
            let end = Instant::now() + Duration::from_secs(10);
            for i in 0.. {
                w.put(dir.join("b.json"), Job::Write(i.to_string()));
                std::thread::sleep(Duration::from_millis(40));
                if i < 12 {
                    assert_eq!(w.trouble(), Some("other"), "round {i}");
                } else if i == 12 {
                    std::fs::create_dir_all(dir.join("gone")).unwrap();
                } else if a.is_file() {
                    break;
                }
                assert!(Instant::now() < end, "never tried again");
            }
            assert!(w.flush(end));
            assert_eq!(w.trouble(), None);
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn the_reason_of_a_failed_write() {
            use std::io::{Error, ErrorKind};
            assert_eq!(reason(&Error::from(ErrorKind::StorageFull)), "full");
            assert_eq!(reason(&Error::from(ErrorKind::PermissionDenied)), "denied");
            assert_eq!(reason(&Error::from(ErrorKind::ReadOnlyFilesystem)), "denied");
            assert_eq!(reason(&Error::other("x")), "other");
        }

        #[test]
        fn flush_gives_up_at_its_deadline() {
            let (w, dir) = writer();
            // a held queue: flush must not wait on the lock past the deadline
            let held = w.lock();
            let t = Instant::now();
            assert!(!w.flush(Instant::now() + Duration::from_millis(100)));
            assert!(t.elapsed() < Duration::from_secs(2));
            drop(held);
            assert!(w.flush(Instant::now() + Duration::from_secs(1)));
            let _ = std::fs::remove_dir_all(&dir);
        }

        /// the store saves sessions and profiles through it, not inline under its lock
        #[test]
        fn the_store_saves_through_the_writer() {
            let src = include_str!("store.rs");
            let save = &src[src.find(concat!("    pub fn save_", "session(&self")).unwrap()..];
            let save = &save[..save.find("\n    }\n").unwrap()];
            assert!(save.contains("queue_json(") && !save.contains("write_json("), "{save}");
            let del = &src[src.find(concat!("    pub fn delete_", "session_file(&self")).unwrap()..];
            assert!(del[..del.find("\n    }\n").unwrap()].contains("Job::Remove"));
            let prof = &src[src.find(concat!("    pub fn save_", "profiles(&self")).unwrap()..];
            assert!(prof[..prof.find("\n    }\n").unwrap()].contains("queue_json("));
        }
    }
}

/// Serialises `value` now (under the caller's lock, so the copy is exact)
/// and queues the write (`writer`). Tests write at once: they read back.
/// Returns the hash of the text queued (`text_hash`), None when nothing was.
fn queue_json<T: serde::Serialize + ?Sized>(path: PathBuf, value: &T) -> Option<u64> {
    match serde_json::to_string_pretty(value) {
        Ok(text) => {
            let hash = text_hash(&text);
            if cfg!(test) {
                match write_atomic(&path, &text) {
                    Ok(()) => writer::WRITER.note_written(path, hash),
                    Err(e) => log_error(&format!("couldn't write {}: {e}", path.display())),
                }
            } else {
                writer::WRITER.put(path, writer::Job::Write(text));
            }
            Some(hash)
        }
        Err(e) => {
            log_error(&format!("couldn't write {}: {e}", path.display()));
            None
        }
    }
}

fn text_hash(text: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    h.finish()
}

/// A session file's transcript as saved: what the writer will put there if
/// a save is still queued, else the file. Only the rows are parsed; a file
/// that can't be read is left where it is (unlike `read_json_or_aside`).
/// Tried three times: on Windows a read can meet the writer's rename.
/// Why a transcript couldn't be read.
#[derive(Debug, PartialEq)]
pub(crate) enum LoadError {
    /// no file (or its removal is queued): nothing there to lose
    Gone,
    /// the file reads but isn't a transcript
    Unreadable(String),
    /// the file couldn't be read at all (held by another program, …)
    Io(String),
}

impl std::fmt::Display for LoadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            LoadError::Gone => f.write_str("no such file"),
            LoadError::Unreadable(e) | LoadError::Io(e) => f.write_str(e),
        }
    }
}

/// Also says whether the rows came from a save still queued (not on disk yet).
pub(crate) fn saved_transcript(path: &Path, tries: u32) -> Result<(Vec<crate::model::ChatMsg>, bool), LoadError> {
    #[derive(serde::Deserialize)]
    struct Rows {
        messages: Vec<crate::model::ChatMsg>,
    }
    let mut last = LoadError::Gone;
    for i in 0..tries.max(1) {
        if i > 0 {
            std::thread::sleep(std::time::Duration::from_millis(30 * u64::from(i)));
        }
        let (text, queued) = match writer::WRITER.saved_text(path) {
            Some(Some(text)) => (text, true),
            Some(None) => return Err(LoadError::Gone),
            None => match std::fs::read_to_string(path) {
                Ok(text) => (text, false),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    last = LoadError::Gone;
                    continue;
                }
                // not UTF-8: read, and not a transcript
                Err(e) if e.kind() == std::io::ErrorKind::InvalidData => {
                    last = LoadError::Unreadable(e.to_string());
                    continue;
                }
                Err(e) => {
                    last = LoadError::Io(e.to_string());
                    continue;
                }
            },
        };
        match serde_json::from_str::<Rows>(&text) {
            Ok(r) => return Ok((r.messages, queued)),
            Err(e) => last = LoadError::Unreadable(e.to_string()),
        }
    }
    Err(last)
}

/// Moves a file that can't be read aside (`<name>.corrupt-<ts>`), listed for
/// the main window like `read_json_or_aside`'s, which is told at once
/// (`moved-aside`). True when the file is out of the way.
pub(crate) fn set_aside(path: &Path) -> bool {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("data");
    let aside = path.with_file_name(format!("{name}.corrupt-{}", chrono::Utc::now().timestamp()));
    match std::fs::rename(path, &aside) {
        Ok(()) => {
            log_error(&format!("{} couldn't be read; moved to {}", path.display(), aside.display()));
            MOVED_ASIDE.lock().unwrap_or_else(|p| p.into_inner()).push(aside.to_string_lossy().into_owned());
            crate::tell_moved_aside();
            true
        }
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

/// Sessions, profiles and the account are saved by many callers that can't
/// do anything with an error — but it must not vanish: a lost save is a
/// lost transcript at the next launch. Written to stderr and to
/// `logs/errors.log` (paths and the OS error only, never contents).
fn write_json<T: serde::Serialize + ?Sized>(path: &Path, value: &T) {
    if let Err(e) = try_write_json(path, value) {
        log_error(&e);
    }
}

pub(crate) fn log_error(msg: &str) {
    use std::io::Write;
    eprintln!("renviel: {msg}");
    let dir = app_dir().join("logs");
    if create_private_dir(&dir).is_err() {
        return;
    }
    let line = format!("{} {msg}\n", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"));
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(not(target_os = "windows"))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    if let Ok(mut f) = opts.open(dir.join("errors.log")) {
        let _ = f.write_all(line.as_bytes());
    }
}

pub fn try_write_json<T: serde::Serialize + ?Sized>(path: &Path, value: &T) -> Result<(), String> {
    let s = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    write_atomic(path, &s).map_err(|e| format!("couldn't write {}: {e}", path.display()))
}

/// Read + parse a JSON file. Missing → None. Unparseable → the file is moved
/// aside to `<name>.corrupt-<unix>` before returning None, so the defaults
/// the caller falls back to can't silently overwrite (and lose) the data;
/// the main window tells the person (`moved_aside`). Not readable at all → it
/// stays, and nothing writes over it (`is_unread`).
pub fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    read_json_or_why(path, &READ_WAITS).unwrap_or(None)
}

/// Why [`read_json_or_why`] has nothing although the file is there.
#[derive(Debug, PartialEq)]
enum NoJson {
    /// read, but not the JSON it should be: moved aside
    Aside,
    /// held by another program, no permission…: left as it is, not written
    /// over in this run
    Unread,
}

/// The waits (ms) before each try of a read: a scanner or a backup tool holds
/// a file only for a moment.
const READ_WAITS: [u64; 4] = [0, 50, 150, 300];

/// [`read_json`] that also says why it has nothing. Only "not found" is a
/// missing file.
fn read_json_or_why<T: serde::de::DeserializeOwned>(path: &Path, waits: &[u64]) -> Result<Option<T>, NoJson> {
    let mut read = Err(std::io::Error::other("not read"));
    for &wait in waits {
        std::thread::sleep(std::time::Duration::from_millis(wait));
        read = std::fs::read(path);
        match &read {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {}
            _ => break,
        }
    }
    let parsed = match read {
        Ok(bytes) => serde_json::from_slice(&bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            set_unread(path, false);
            return Ok(None);
        }
        Err(e) => {
            log_error(&format!("couldn't read {}: {e}", path.display()));
            set_unread(path, true);
            return Err(NoJson::Unread);
        }
    };
    match parsed {
        Ok(v) => {
            set_unread(path, false);
            Ok(Some(v))
        }
        Err(e) => {
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("data");
            let aside = path.with_file_name(format!(
                "{name}.corrupt-{}",
                chrono::Utc::now().timestamp()
            ));
            if let Err(why) = std::fs::rename(path, &aside) {
                log_error(&format!("{} is unreadable ({e}) and couldn't be moved aside: {why}", path.display()));
                set_unread(path, true);
                return Err(NoJson::Unread);
            }
            eprintln!("{} is unreadable ({e}); moved to {}", path.display(), aside.display());
            MOVED_ASIDE.lock().unwrap_or_else(|p| p.into_inner()).push(aside.to_string_lossy().into_owned());
            Err(NoJson::Aside)
        }
    }
}

/// Files that are there but couldn't be read. Nothing here writes over one: the
/// defaults used in its place would replace what it holds. settings.json,
/// profiles.json, account.json and the session files are read once, at launch,
/// so for them that means until the next start; a file read at every use is
/// free again with its next good read.
static UNREAD: std::sync::Mutex<std::collections::BTreeSet<PathBuf>> = std::sync::Mutex::new(std::collections::BTreeSet::new());

/// a write refused because of `is_unread` (errors.log)
pub(crate) const NOT_READ: &str = "it couldn't be read, so it isn't written over";
/// the same, as the code the settings page gets (lib/backend-codes.ts)
pub const SETTINGS_UNREAD: &str = "store:unread";

/// Asked before a command changes a setting: one that can't be saved in this
/// run must not hold for the next turn while the window says it failed.
pub fn settings_open() -> Result<(), String> {
    if is_unread(&settings_path()) { Err(SETTINGS_UNREAD.into()) } else { Ok(()) }
}

fn set_unread(path: &Path, unread: bool) {
    let mut all = UNREAD.lock().unwrap_or_else(|p| p.into_inner());
    if unread {
        all.insert(path.to_path_buf());
    } else {
        all.remove(path);
    }
}

pub fn is_unread(path: &Path) -> bool {
    UNREAD.lock().unwrap_or_else(|p| p.into_inner()).contains(path)
}

/// The person's own files that couldn't be read at launch: settings, accounts,
/// the sign-in, sessions (or their whole folder).
fn unread_data() -> Vec<PathBuf> {
    let sessions = sessions_dir();
    let known = [settings_path(), profiles_path(), account_path(), sessions.clone()];
    let all = UNREAD.lock().unwrap_or_else(|p| p.into_inner());
    all.iter().filter(|p| known.contains(p) || p.parent() == Some(sessions.as_path())).cloned().collect()
}

/// Any of them (`unread_data`).
pub fn data_unread() -> bool {
    !unread_data().is_empty()
}

/// Some session couldn't be read, so "no session uses this" can't be said:
/// what clears unused checkpoints and folders leaves them for another launch.
pub fn sessions_unread() -> bool {
    let sessions = sessions_dir();
    unread_data().iter().any(|p| *p == sessions || p.parent() == Some(sessions.as_path()))
}

/// What the main window keeps telling (`app-notices`, lib/app-notices.ts).
#[derive(serde::Serialize)]
pub struct AppNotices {
    /// saves waiting for another try: "full" | "denied" | "other"
    save: Option<&'static str>,
    /// files that couldn't be read at launch
    unread: Vec<String>,
    /// a turn ran and there is no git here
    git_missing: bool,
}

#[tauri::command]
pub fn app_notices() -> AppNotices {
    AppNotices {
        save: writer::WRITER.trouble(),
        unread: unread_data().iter().map(|p| p.to_string_lossy().into_owned()).collect(),
        git_missing: crate::checkpoint::missed(),
    }
}

/// Files set aside as unreadable since launch, for the main window to tell the
/// person once (`moved_aside`): a lost settings file used to come back as the
/// defaults with nothing said.
static MOVED_ASIDE: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// The files set aside so far, handed over once.
#[tauri::command]
pub fn moved_aside() -> Vec<String> {
    std::mem::take(&mut *MOVED_ASIDE.lock().unwrap_or_else(|p| p.into_inner()))
}

/// settings.json, or the defaults. For a file that is there but unreadable
/// (set aside, or left where it is and not written in this run), they count the
/// folder-trust migration as done, so the folders of
/// every existing session are NOT trusted again behind the person's back (a
/// folder they had stopped trusting would come back). The usage counts stay off
/// too: whether they were turned off can't be read any more.
fn load_settings(path: &Path) -> Settings {
    let safe = || Settings { folders_trust_seeded: true, usage_stats: false, ..Settings::default() };
    match read_json_or_why::<Settings>(path, &READ_WAITS) {
        Ok(s) => s.unwrap_or_default(),
        Err(NoJson::Aside) => safe(),
        // the choices are still in the file: no CLI is updated by itself, and no
        // tour whose end couldn't be saved
        Err(NoJson::Unread) => Settings { cli_auto_update: false, onboarded: true, ..safe() },
    }
}

impl Store {
    pub fn load() -> Self {
        // 0700 on the root closes every subtree at once (profiles,
        // checkpoints, attachments, handoffs…), including existing installs
        let _ = create_private_dir(&app_dir());
        let _ = create_private_dir(&sessions_dir());
        // a save's temp file a crash left behind (`<name>.json.<pid>-<n>.tmp`):
        // nothing writes yet at launch (one instance at a time)
        for dir in [app_dir(), sessions_dir()] {
            for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
                let n = e.file_name().to_string_lossy().into_owned();
                if n.ends_with(".tmp") && n.contains(".json.") {
                    let _ = std::fs::remove_file(e.path());
                }
            }
        }
        let mut settings: Settings = load_settings(&settings_path());
        // fold pre-map named fields (codex_bin, claude_permission, …) into
        // the provider-keyed maps
        settings.migrate();
        // one entry at a time: a profile of a provider this build doesn't
        // know (`model::REMOVED_PROVIDERS`, removed 2026-11-10) must not make
        // the whole file "corrupt" and lose every account. Such a profile is
        // kept aside as it was (`removed_profiles`, written back on every save,
        // its home untouched until the person removes it); its sessions show
        // "switch account". Anything else unreadable is dropped, as before.
        let mut profiles: Vec<Profile> = Vec::new();
        let mut removed_profiles = Vec::new();
        for v in read_json::<Vec<serde_json::Value>>(&profiles_path()).unwrap_or_default() {
            match serde_json::from_value::<Profile>(v.clone()) {
                Ok(p) => profiles.push(p),
                Err(_) if removed_profile_of(&v).is_some() => removed_profiles.push(v),
                Err(_) => {}
            }
        }

        // default-login profiles (home_dir: None → shared ~/.codex / ~/.claude
        // auth) are gone — every profile must be an isolated, explicitly
        // logged-in account. Drop leftovers from older versions.
        let before = profiles.len();
        profiles.retain(|p| p.home_dir.is_some());
        if profiles.len() != before {
            write_json(&profiles_path(), &profiles_file(&profiles, &removed_profiles));
        }

        // an unreadable one is moved aside (`<id>.json.corrupt-<ts>`, like
        // settings) instead of skipped: skipped, it vanished from the list and
        // the next save under its id replaced it
        let listed = std::fs::read_dir(sessions_dir());
        if let Err(e) = &listed {
            log_error(&format!("couldn't list {}: {e}", sessions_dir().display()));
            set_unread(&sessions_dir(), e.kind() != std::io::ErrorKind::NotFound);
        }
        let files: Vec<PathBuf> = listed
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("json"))
            .collect();
        let sessions = load_sessions(&files);
        // folder trust (folder_trust.rs), once: the folders existing sessions work
        // in stay trusted, only new folders are gated. A fresh install seeds
        // nothing and marks it done.
        let trust_seeded = crate::folder_trust::seed(&mut settings, sessions.values());
        // automatic CLI updates on by default, once, also for an install whose
        // settings.json was saved by 0.0.13 with the then-default `false`
        let updates_seeded = crate::cli_updates::seed(&mut settings);
        // MCP server values still in plain text (saved before they went to
        // the keychain, or kept when the keychain refused one) move there now;
        // one the keychain refuses again stays as it is
        let stored = settings.mcp_servers.clone();
        let mcp_moved = crate::mcp_secrets::stash(&mut settings.mcp_servers, &stored).moved > 0;
        if trust_seeded || updates_seeded || mcp_moved {
            let _ = try_write_json(&settings_path(), &settings);
        }
        // The bearer token lives in the OS keychain, not in account.json.
        // Migrate plaintext leftovers from older versions on first load.
        let mut account: Option<Account> = read_json(&account_path());
        let mut migrated = false;
        let mut mirror = None;
        let mut gone = false;
        if let Some(acc) = &mut account {
            if !acc.token.is_empty() {
                set_keychain_token(&acc.token);
                acc.token.clear();
                migrated = true;
            }
            // one keychain read per launch; nothing to read when signed out
            let read = read_keychain_token();
            gone = read == Ok(None);
            acc.token = read.ok().flatten().unwrap_or_default();
            mirror = Some(acc.token.clone()).filter(|t| !t.is_empty());
        }
        // no item at all (removed by hand, or account.json came from another
        // computer): that sign-in can't be used again, so it is over. A read
        // that was refused keeps it (`account_token_missing`).
        if gone {
            account = None;
        }
        if migrated {
            if let Some(a) = &account {
                write_json(&account_path(), &StrippedAccount::from(a));
            }
        }
        Store {
            settings,
            profiles,
            removed_profiles,
            sessions,
            account,
            keychain_mirror: std::cell::RefCell::new(mirror),
        }
    }

    /// Lets the transcripts of sessions nobody read for `idle` seconds go
    /// from memory (`transcript.rs`), except those `keep` names (running) and
    /// those whose rows may not be on disk: changed in place (or read from a
    /// save still queued) and not written as they are now, a write that
    /// failed included (`writer::on_disk`). Returns how many went.
    pub fn rest_transcripts(&mut self, keep: &dyn Fn(&str) -> bool, now: u64, idle: u64) -> usize {
        let due: Vec<String> = self
            .sessions
            .values()
            .filter(|s| s.messages.is_loaded() && now.saturating_sub(s.messages.last_used()) >= idle && !keep(&s.id))
            .map(|s| s.id.clone())
            .collect();
        let mut n = 0;
        for id in due {
            let Some(s) = self.sessions.get_mut(&id) else { continue };
            let on_disk = !s.messages.is_mutated()
                || serde_json::to_string_pretty(&*s).is_ok_and(|text| writer::WRITER.on_disk(&session_path(&id), text_hash(&text)));
            if on_disk {
                s.messages.rest(session_path(&id));
                n += 1;
            }
        }
        n
    }

    /// Whether the signed-in account's bearer is still unknown here: the
    /// launch's one keychain read failed (a prompt the person denied, a locked
    /// keychain), so the account is shown but its token is empty.
    pub fn account_token_missing(&self) -> bool {
        self.account.as_ref().is_some_and(|a| a.token.is_empty())
    }

    /// Takes a token read from the keychain after launch (see
    /// `account_token_missing`). Only fills an empty slot of a still
    /// signed-in account; true when the account now has a token. The read
    /// itself (`keychain_token`) stays outside the store's lock — it can wait
    /// on a macOS prompt.
    pub fn adopt_account_token(&mut self, token: String) -> bool {
        let Some(acc) = self.account.as_mut() else {
            return false;
        };
        if acc.token.is_empty() && !token.is_empty() {
            *self.keychain_mirror.borrow_mut() = Some(token.clone());
            acc.token = token;
        }
        !acc.token.is_empty()
    }

    /// Persist account.json WITHOUT the token — the bearer lives in the
    /// OS keychain (macOS Keychain / Windows Credential Manager).
    pub fn save_account(&self) {
        match &self.account {
            Some(a) => {
                let mut mirror = self.keychain_mirror.borrow_mut();
                if !a.token.is_empty() && mirror.as_deref() != Some(a.token.as_str()) {
                    set_keychain_token(&a.token);
                    *mirror = Some(a.token.clone());
                }
                write_json(&account_path(), &StrippedAccount::from(a));
            }
            None => {
                let _ = std::fs::remove_file(account_path());
                // signing out clears the item whatever the mirror says: when the
                // launch's one read failed (a denied prompt, a locked keychain)
                // the mirror is empty although the token is still there. Only
                // sign-outs reach this branch, so it is not a keychain access
                // per save. Deleting an item that isn't there is harmless.
                *self.keychain_mirror.borrow_mut() = None;
                clear_keychain_token();
            }
        }
    }

    pub fn save_profiles(&self) {
        queue_json(profiles_path(), &profiles_file(&self.profiles, &self.removed_profiles));
    }

    /// settings are user-edited — surface write failures instead of
    /// letting the UI claim "saved"
    pub fn save_settings(&self) -> Result<(), String> {
        settings_open()?;
        try_write_json(&settings_path(), &self.settings)
    }

    pub fn save_session(&self, session: &Session) {
        queue_json(session_path(&session.id), session);
        // a window of its own for this session may hold an older copy
        crate::session_window::saved(&session.id);
    }

    pub fn delete_session_file(&self, id: &str) {
        // through the queue: a save of it still waiting must not bring it back
        let path = sessions_dir().join(format!("{id}.json"));
        if cfg!(test) {
            let _ = std::fs::remove_file(path);
        } else {
            writer::WRITER.put(path, writer::Job::Remove);
        }
    }

    /// Delete a session's file AND what it left elsewhere under ~/.renviel:
    /// its handoff notes (they quote its requests and the last reply) and
    /// the pasted/imported attachments no remaining session points at (a
    /// fork shares its parent's). Call after removing it from `sessions`.
    /// The shadow checkpoint repos are per folder: those of its folders no
    /// other session uses go too (a full project copy, untracked secrets
    /// included). They are only taken out of use here; the caller removes
    /// their files once it has released the store lock (`Detached::remove`).
    pub fn delete_session_data(&self, gone: &Session) -> crate::checkpoint::Detached {
        self.delete_session_file(&gone.id);
        let unread = sessions_unread();
        remove_session_leftovers(&app_dir(), gone, (!unread).then(|| self.sessions.values()));
        if unread {
            // one of them may work in the same folder: the next launch looks again
            return Default::default();
        }
        crate::checkpoint::detach(&crate::checkpoint::unused_folders(gone, self.sessions.values()))
    }

    /// "Delete all": also the notes of sessions deleted before notes went
    /// with their session — no session is left to need one.
    pub fn delete_all_handoffs(&self) {
        // a session that couldn't be read still needs its own
        if sessions_unread() {
            return;
        }
        let _ = std::fs::remove_dir_all(app_dir().join("handoffs"));
    }

    pub fn profile(&self, id: &str) -> Option<Profile> {
        self.profiles.iter().find(|p| p.id == id).cloned()
    }
}

/// The session files read and parsed on several threads, each taking the next
/// file: one after another it was 205 ms for 159 MB, measured,
/// and the window waits for it.
pub(crate) fn load_sessions(files: &[PathBuf]) -> HashMap<String, Session> {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    let next = AtomicUsize::new(0);
    // once one couldn't be read after its waits, the others get a single try:
    // a folder full of them must not hold the window back
    let gave_up = AtomicBool::new(false);
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(1, 8).min(files.len().max(1));
    std::thread::scope(|sc| {
        let parts: Vec<_> = (0..threads)
            .map(|_| {
                sc.spawn(|| {
                    let mut got = Vec::new();
                    while let Some(p) = files.get(next.fetch_add(1, Ordering::Relaxed)) {
                        // only what the list needs stays: the rows come back
                        // from the file when the session is opened
                        let waits = if gave_up.load(Ordering::Relaxed) { &READ_WAITS[..1] } else { &READ_WAITS[..] };
                        let read = read_json_or_why::<Session>(p, waits);
                        if matches!(read, Err(NoJson::Unread)) {
                            gave_up.store(true, Ordering::Relaxed);
                        }
                        got.extend(read.unwrap_or(None).map(|mut s| {
                            if p.file_name().is_some_and(|n| *n == *format!("{}.json", s.id)) {
                                s.messages.rest(p.clone());
                            }
                            s
                        }));
                    }
                    got
                })
            })
            .collect();
        parts.into_iter().flat_map(|h| h.join().unwrap_or_default()).map(|s| (s.id.clone(), s)).collect()
    })
}

/// A session id used as a directory name must be one plain name (uuid) —
/// a crafted session file with id ".." must not widen what gets deleted.
pub(crate) fn is_plain_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// `remaining`: the sessions that stay; None when not all of them are known (a
/// file that couldn't be read), and then every copy they might share stays.
fn remove_session_leftovers<'a>(
    root: &Path,
    gone: &Session,
    remaining: Option<impl Iterator<Item = &'a Session>>,
) {
    if is_plain_id(&gone.id) {
        let _ = std::fs::remove_dir_all(root.join("handoffs").join(&gone.id));
    }
    let Some(remaining) = remaining else { return };
    let att_dir = root.join("attachments");
    // from each transcript's digest: the rows of a session at rest stay on disk
    let remaining: Vec<_> = remaining.map(|s| s.messages.digest()).collect();
    let gone_rows = gone.messages.digest();
    let still_used: HashSet<&str> = remaining.iter().flat_map(|d| d.attachments.iter().map(String::as_str)).collect();
    for a in &gone_rows.attachments {
        let p = Path::new(a);
        // only Renviel's own copies (directly inside attachments/) — a file
        // the user attached from their project stays where it is
        if p.parent() == Some(att_dir.as_path()) && p.file_name().is_some() && !still_used.contains(a.as_str()) {
            let _ = std::fs::remove_file(p);
        }
    }
    // the images its tool calls gave back (a fork's rows point at its
    // parent's copies, so a copy goes only when no session shows it)
    let shown: HashSet<&str> = remaining.iter().flat_map(|d| d.images.iter().map(String::as_str)).collect();
    let mut dirs = HashSet::new();
    for path in gone_rows.images.iter().map(String::as_str) {
        let p = Path::new(path);
        if crate::agent_images::is_copy(root, p) && !shown.contains(path) {
            let _ = std::fs::remove_file(p);
            if let Some(d) = p.parent() {
                dirs.insert(d.to_path_buf());
            }
        }
    }
    if is_plain_id(&gone.id) {
        dirs.insert(crate::agent_images::session_dir(root, &gone.id));
    }
    // an emptied folder goes (remove_dir refuses one still holding a file)
    for d in dirs {
        let _ = std::fs::remove_dir(d);
    }
}

/// account.json shape — identical to Account minus the token
#[derive(serde::Serialize)]
struct StrippedAccount<'a> {
    id: &'a str,
    provider: &'a str,
    email: Option<&'a str>,
    name: Option<&'a str>,
    avatar_url: Option<&'a str>,
    plan: &'a str,
}

impl<'a> From<&'a Account> for StrippedAccount<'a> {
    fn from(a: &'a Account) -> Self {
        Self {
            id: &a.id,
            provider: &a.provider,
            email: a.email.as_deref(),
            name: a.name.as_deref(),
            avatar_url: a.avatar_url.as_deref(),
            plan: &a.plan,
        }
    }
}

fn keychain_entry() -> Option<keyring::Entry> {
    // unit tests use their own item, never the real sign-in's
    let account = if cfg!(test) { format!("renviel-account-test-{}", std::process::id()) } else { "renviel-account".to_string() };
    keyring::Entry::new("com.renviel.app", &account).ok()
}

/// The bearer in the keychain, if any. One read; on macOS it can raise a
/// password prompt, so callers keep it off hot paths and out of locks.
pub fn keychain_token() -> Option<String> {
    read_keychain_token().ok().flatten()
}

/// The same read, telling "there is no item" (`Ok(None)`) from "it couldn't be
/// read" (`Err`: a denied prompt, a locked keychain).
fn read_keychain_token() -> Result<Option<String>, ()> {
    match keychain_entry().ok_or(())?.get_password() {
        Ok(t) => Ok(Some(t).filter(|t| !t.is_empty())),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(()),
    }
}

pub fn set_keychain_token(token: &str) {
    let _ = keychain_entry().map(|e| e.set_password(token));
}

pub fn clear_keychain_token() {
    let _ = keychain_entry().map(|e| e.delete_credential());
}

/// A stored profile of a removed provider (`model::REMOVED_PROVIDERS`): its
/// id and home, when the entry names a removed provider and a plain id.
pub fn removed_profile_of(v: &serde_json::Value) -> Option<(String, Option<PathBuf>)> {
    let provider = v.get("provider")?.as_str()?;
    if !crate::model::REMOVED_PROVIDERS.contains(&provider) {
        return None;
    }
    let id = v.get("id")?.as_str()?;
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return None;
    }
    let home = v.get("home_dir").and_then(|h| h.as_str()).filter(|h| !h.is_empty()).map(PathBuf::from);
    Some((id.to_string(), home))
}

/// profiles.json's content: the profiles, then the removed providers' entries
/// as they were.
fn profiles_file(profiles: &[crate::model::Profile], removed: &[serde_json::Value]) -> Vec<serde_json::Value> {
    profiles.iter().filter_map(|p| serde_json::to_value(p).ok()).chain(removed.iter().cloned()).collect()
}

/// A secret the user typed into Renviel for one profile (a custom
/// endpoint's token) — kept in the OS keychain / Credential Manager, never
/// in a file.
fn provider_key_entry(profile_id: &str) -> Option<keyring::Entry> {
    keyring::Entry::new("com.renviel.app", &format!("provider-key:{profile_id}")).ok()
}

pub fn provider_key(profile_id: &str) -> Option<String> {
    provider_key_entry(profile_id)?.get_password().ok().filter(|k| !k.is_empty())
}

pub fn set_provider_key(profile_id: &str, key: &str) -> Result<(), String> {
    provider_key_entry(profile_id)
        .ok_or("the system keychain isn't available")?
        .set_password(key)
        .map_err(|e| e.to_string())
}

pub fn clear_provider_key(profile_id: &str) {
    let _ = provider_key_entry(profile_id).map(|e| e.delete_credential());
}

/// The test build's keychain item (`keychain_entry`, named after the test
/// process) is one for the whole binary: tests that write it take this lock,
/// or two of them race on the same item.
#[cfg(test)]
pub(crate) static KEYCHAIN_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;

    // Settings: notifications per kind and moved shortcuts
    #[test]
    fn older_settings_get_approval_and_question_notifications_on_and_no_moved_keys() {
        let s: crate::model::Settings = serde_json::from_value(serde_json::json!({})).unwrap();
        assert!(s.notify_approval && s.notify_question);
        assert!(s.keybindings.is_empty());
        let d = crate::model::Settings::default();
        assert!(d.notify_approval && d.notify_question);
        let s: crate::model::Settings =
            serde_json::from_value(serde_json::json!({"notify_question": false, "keybindings": {"palette": "Mod+Shift+L"}})).unwrap();
        assert!(s.notify_approval && !s.notify_question);
        assert_eq!(s.keybindings.get("palette").map(String::as_str), Some("Mod+Shift+L"));
    }

    /// Snooze was removed (2026-12-08): a session file still carrying
    /// `snoozed_until` loads, and saving it again drops the key.
    #[test]
    fn a_session_file_from_the_snooze_days_loads_and_loses_the_key() {
        let old = serde_json::json!({
            "id": "s1", "title": "t", "workdir": "/w", "profile_id": "p",
            "messages": [], "handoffs": [], "created_at": 1, "updated_at": 2,
            "snoozed_until": 1_800_000_000_000i64
        });
        let s: crate::model::Session = serde_json::from_value(old).unwrap();
        assert_eq!(s.id, "s1");
        assert!(serde_json::to_value(&s).unwrap().get("snoozed_until").is_none());
    }

    /// What loading and listing cost on a large data
    /// folder (`node scripts/big-store.mjs --home <dir>`). Prints, asserts
    /// nothing about speed:
    ///   RENVIEL_BIG_HOME=<dir> cargo test --release bench_big_store -- --ignored --nocapture
    #[test]
    #[ignore]
    fn bench_big_store() {
        let home = std::path::PathBuf::from(std::env::var("RENVIEL_BIG_HOME").expect("RENVIEL_BIG_HOME"));
        let dir = home.join(".renviel").join("sessions");
        let t = std::time::Instant::now();
        let mut bytes = 0usize;
        let mut sessions = HashMap::new();
        for e in std::fs::read_dir(&dir).unwrap().flatten() {
            let text = std::fs::read_to_string(e.path()).unwrap();
            bytes += text.len();
            let s: Session = serde_json::from_str(&text).unwrap();
            sessions.insert(s.id.clone(), s);
        }
        let load = t.elapsed();
        let files: Vec<std::path::PathBuf> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.path()).collect();
        let t = std::time::Instant::now();
        let par = load_sessions(&files);
        println!("load_sessions (threads) {:?} for {} sessions", t.elapsed(), par.len());
        assert_eq!(par.len(), sessions.len());
        // list_sessions today: a deep copy under the store lock, then JSON for the webview
        let t = std::time::Instant::now();
        let copy: Vec<Session> = sessions.values().cloned().collect();
        let clone = t.elapsed();
        let t = std::time::Instant::now();
        let json = serde_json::to_string(&copy).unwrap();
        let ser = t.elapsed();
        // one session saved the way every change saves it
        let big = sessions.values().max_by_key(|s| s.messages.len()).unwrap();
        let t = std::time::Instant::now();
        let one = serde_json::to_string_pretty(big).unwrap();
        let save_one = t.elapsed();
        // list_sessions now: summaries
        let mut all: Vec<Session> = sessions.values().cloned().collect();
        let t = std::time::Instant::now();
        let sums: Vec<serde_json::Value> = all.iter_mut().map(crate::summary).collect();
        let sum_t = t.elapsed();
        let sum_json = serde_json::to_string(&sums).unwrap();
        println!("list as summaries: {:?} + JSON {:?} ({:.1} KB)", sum_t, t.elapsed() - sum_t, sum_json.len() as f64 / 1024.0);
        // a ⌘K search for a word in no message: every row of every session
        let rows: Vec<&str> = sessions.values().flat_map(|s| s.messages.iter().map(|m| m.text.as_str())).collect();
        let q = crate::fold_text("zqxjv");
        let t = std::time::Instant::now();
        let old = rows.iter().filter(|r| crate::fold_text(r).contains(&q)).count();
        let search_old = t.elapsed();
        let t = std::time::Instant::now();
        let new = rows.iter().filter(|r| crate::find_folded(r, &q).is_some()).count();
        let search_new = t.elapsed();
        assert_eq!(old, new);
        // the same save written the way save_session writes it (temp, sync, rename, folder sync)
        let tmpdir = std::env::temp_dir().join(format!("rv-bench-{}", std::process::id()));
        std::fs::create_dir_all(&tmpdir).unwrap();
        let small = sessions.values().min_by_key(|s| s.messages.len()).unwrap();
        let small_json = serde_json::to_string_pretty(small).unwrap();
        let mut times = Vec::new();
        for (name, body) in [("big", &one), ("small", &small_json)] {
            let t = std::time::Instant::now();
            for i in 0..10 {
                write_atomic(&tmpdir.join(format!("{name}-{i}.json")), body).unwrap();
            }
            times.push(format!("{name} ({:.1} KB) {:?}", body.len() as f64 / 1024.0, t.elapsed() / 10));
        }
        let _ = std::fs::remove_dir_all(&tmpdir);
        println!("write_atomic per save: {}", times.join(", "));
        println!("search, no hit, {} rows: fold every row {:?} | find_folded {:?}", rows.len(), search_old, search_new);
        println!(
            "{} sessions, {:.1} MB on disk | load (read + parse) {:?} | list: clone {:?}, JSON {:?} ({:.1} MB) | save of the largest ({} rows, {:.1} MB) {:?}",
            sessions.len(),
            bytes as f64 / 1048576.0,
            load,
            clone,
            ser,
            json.len() as f64 / 1048576.0,
            big.messages.len(),
            one.len() as f64 / 1048576.0,
            save_one
        );
    }
    /// Every session file is read, also across threads; a broken one is moved aside
    #[test]
    fn sessions_load_side_by_side() {
        let dir = std::env::temp_dir().join(format!("rv-load-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut files = Vec::new();
        for i in 0..40 {
            let p = dir.join(format!("s{i}.json"));
            let v = serde_json::json!({"id": format!("s{i}"), "title": "t", "workdir": "/w", "profile_id": "p", "messages": [], "handoffs": [], "created_at": 0, "updated_at": i});
            std::fs::write(&p, v.to_string()).unwrap();
            files.push(p);
        }
        let bad = dir.join("bad.json");
        std::fs::write(&bad, "{ not json").unwrap();
        files.push(bad.clone());
        let got = load_sessions(&files);
        assert_eq!(got.len(), 40);
        assert_eq!(got["s39"].updated_at, 39);
        assert!(!bad.exists(), "the broken file is moved aside");
        assert!(load_sessions(&[]).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
    use crate::model::ChatMsg;

    /// A session from a build with the Cursor CLI loads whole: its account is
    /// gone (the chat shows "Switch account"), its messages keep who wrote them,
    /// and its permission card's row stays a row.
    #[test]
    fn a_removed_providers_session_loads() {
        let dir = std::env::temp_dir().join(format!("rv-load-removed-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("s-cursor.json");
        let v = serde_json::json!({
            "id": "s-cursor", "title": "t", "workdir": "/w", "profile_id": "p-3", "cli_session_id": "c1",
            "messages": [
                {"role": "user", "kind": "text", "text": "hi", "ts": 1},
                {"role": "agent", "kind": "text", "text": "hello", "ts": 2, "provider": "cursor", "profile_label": "C"},
                {"role": "system", "kind": "permission", "text": "ls -la", "detail": "shell", "ts": 3, "provider": "cursor"},
            ],
            "handoffs": [], "created_at": 0, "updated_at": 3
        });
        std::fs::write(&file, v.to_string()).unwrap();
        let got = load_sessions(std::slice::from_ref(&file));
        assert!(file.exists(), "not set aside as broken");
        assert_eq!((got.len(), got["s-cursor"].profile_id.as_str()), (1, "p-3"));
        let raw = std::fs::read_to_string(&file).unwrap();
        let whole: crate::model::Session = serde_json::from_str(&raw).unwrap();
        assert_eq!(whole.messages.len(), 3);
        assert_eq!((whole.messages[1].provider, whole.messages[1].provider_id.as_deref()), (None, Some("cursor")));
        assert_eq!((whole.messages[2].kind.as_str(), whole.messages[2].text.as_str()), ("permission", "ls -la"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A removed provider's account stays in profiles.json, as it was, until
    /// the person removes its data; nothing else unreadable is kept.
    #[test]
    fn removed_providers_accounts_are_kept_aside() {
        let gemini = serde_json::json!({"id": "p-1", "provider": "gemini", "label": "G", "home_dir": "/h/profiles/p-1", "created_at": 1});
        assert_eq!(removed_profile_of(&gemini), Some(("p-1".to_string(), Some(PathBuf::from("/h/profiles/p-1")))));
        assert!(removed_profile_of(&serde_json::json!({"id": "p-2", "provider": "codex"})).is_none());
        assert!(removed_profile_of(&serde_json::json!({"id": "../x", "provider": "kimi"})).is_none());
        assert!(removed_profile_of(&serde_json::json!({"provider": "kimi"})).is_none());
        let written = profiles_file(&[], std::slice::from_ref(&gemini));
        assert_eq!(written, vec![gemini]);
        // one a build with the Cursor CLI wrote, beside an account that loads
        let cursor = serde_json::json!({"id": "p-3", "provider": "cursor", "label": "C", "home_dir": "/h/profiles/p-3", "account_hint": "me", "created_at": 1});
        assert!(serde_json::from_value::<crate::model::Profile>(cursor.clone()).is_err());
        assert_eq!(removed_profile_of(&cursor), Some(("p-3".to_string(), Some(PathBuf::from("/h/profiles/p-3")))));
        let codex: crate::model::Profile = serde_json::from_value(serde_json::json!({"id": "p-4", "provider": "codex", "label": "W", "home_dir": "/h/profiles/p-4", "account_hint": null, "created_at": 1})).unwrap();
        let written = profiles_file(&[codex], std::slice::from_ref(&cursor));
        assert_eq!((written.len(), &written[1]), (2, &cursor));
    }

    fn test_account(token: &str) -> Account {
        Account {
            id: "u1".into(),
            provider: "github".into(),
            email: None,
            name: None,
            avatar_url: None,
            plan: "free".into(),
            token: token.into(),
        }
    }

    /// A token read after launch fills the empty slot of the signed-in
    /// account and nothing else: not a token already there, not a signed-out
    /// store, not an empty read.
    #[test]
    fn a_late_keychain_read_only_fills_an_empty_token() {
        let mut s = Store::default();
        assert!(!s.account_token_missing(), "signed out: nothing is missing");
        assert!(!s.adopt_account_token("late".into()), "no account to give it to");
        s.account = Some(test_account(""));
        assert!(s.account_token_missing());
        assert!(!s.adopt_account_token(String::new()), "an empty read adopts nothing");
        assert!(s.adopt_account_token("late".into()));
        assert_eq!(s.account.as_ref().unwrap().token, "late");
        assert!(!s.account_token_missing());
        assert!(s.adopt_account_token("other".into()), "still has a token");
        assert_eq!(s.account.as_ref().unwrap().token, "late", "a token already there is kept");
    }

    /// Signing out removes the keychain item even when this launch never read
    /// it (the read failed, so the in-memory mirror is empty). Uses the test
    /// build's own throwaway item (`keychain_entry`), never the real one.
    #[test]
    fn signing_out_clears_the_keychain_item_the_launch_could_not_read() {
        let _keychain = KEYCHAIN_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let store = Store::default(); // account None, mirror None: "the read at launch failed"
        set_keychain_token("stale-token");
        if keychain_token().as_deref() != Some("stale-token") {
            eprintln!("no usable keychain here: nothing to check");
            return;
        }
        assert_eq!(read_keychain_token(), Ok(Some("stale-token".into())));
        store.save_account();
        assert_eq!(read_keychain_token(), Ok(None), "the item is gone, which is not a refused read");
        // and signing out again, with nothing there, is harmless
        store.save_account();
        clear_keychain_token();
    }

    /// An unreadable settings.json is set aside and
    /// said; its defaults don't trust every session folder again
    #[test]
    fn an_unreadable_settings_file_trusts_nothing_again() {
        let dir = std::env::temp_dir().join(format!("renviel-s2-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("settings.json");
        std::fs::write(&f, "").unwrap(); // what a power cut after the rename left
        let s = load_settings(&f);
        assert!(s.folders_trust_seeded, "the migration must not run on the defaults");
        assert!(!s.usage_stats, "the choice can't be read, so nothing is sent");
        assert!(s.trusted_folders.is_empty());
        let session: Session = serde_json::from_value(serde_json::json!({
            "id": "s", "title": "t", "workdir": dir, "profile_id": "p",
            "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0
        }))
        .unwrap();
        let mut s2 = s.clone();
        assert!(!crate::folder_trust::seed(&mut s2, [&session]));
        assert!(s2.trusted_folders.is_empty());
        let aside = moved_aside();
        assert!(aside.iter().any(|p| p.contains("renviel-s2-") && p.contains("settings.json.corrupt-")), "{aside:?}");
        // a missing file is a fresh install: the migration runs
        assert!(!load_settings(&dir.join("none.json")).folders_trust_seeded);
        assert!(load_settings(&dir.join("none.json")).usage_stats);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Only "not found" is a missing file. One that can't be read (a folder in
    /// its place here: the read fails, whoever runs the test) stays, isn't
    /// written over, and its defaults trust, count and update nothing.
    #[test]
    fn a_file_that_cannot_be_read_is_not_a_missing_one() {
        let dir = std::env::temp_dir().join(format!("renviel-unread-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let f = dir.join("settings.json");
        std::fs::create_dir_all(&f).unwrap();
        let s = load_settings(&f);
        assert!(s.folders_trust_seeded && !s.usage_stats && !s.cli_auto_update);
        assert!(is_unread(&f) && f.is_dir(), "left where it is");
        assert!(try_write_json(&f, &s).unwrap_err().contains(NOT_READ));
        // the writer drops such a save: there is nothing to try again
        std::fs::remove_dir(&f).unwrap();
        std::fs::write(&f, "{\"theme\":\"light\"}").unwrap();
        let w: &'static writer::Writer = Box::leak(Box::default());
        w.put(f.clone(), writer::Job::Write("{}".into()));
        assert!(w.flush(std::time::Instant::now() + std::time::Duration::from_secs(10)));
        assert_eq!(w.trouble(), None);
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "{\"theme\":\"light\"}", "what it held is still there");
        // a file read at every use is free again with its next good read
        assert_eq!(load_settings(&f).theme, "light");
        assert!(!is_unread(&f));
        // a missing one is a fresh start, and may be written
        let none = dir.join("none.json");
        assert!(matches!(read_json_or_why::<Settings>(&none, &READ_WAITS), Ok(None)));
        assert!(!is_unread(&none));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A file another program holds for a moment is read a little later.
    #[test]
    fn a_read_is_tried_again() {
        let dir = std::env::temp_dir().join(format!("renviel-reread-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let f = dir.join("a.json");
        std::fs::create_dir_all(&f).unwrap();
        let g = f.clone();
        let t = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(100));
            let whole = g.with_extension("new");
            std::fs::write(&whole, "7").unwrap();
            std::fs::remove_dir(&g).unwrap();
            std::fs::rename(&whole, &g).unwrap();
        });
        // (the moment between the two calls above is "not found", which is final)
        let got = read_json_or_why::<u32>(&f, &[0, 1000]);
        t.join().unwrap();
        assert!(matches!(got, Ok(Some(7))));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Bytes that aren't UTF-8 are a broken file, not a missing one.
    #[test]
    fn a_file_that_is_not_utf8_is_set_aside() {
        let dir = std::env::temp_dir().join(format!("renviel-utf8-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("settings.json");
        std::fs::write(&f, b"{\"theme\":\"\xff\xfe\"}").unwrap();
        let s = load_settings(&f);
        assert!(!s.usage_stats && s.folders_trust_seeded);
        assert!(!f.exists() && !is_unread(&f), "moved aside: a new one may be written");
        assert!(moved_aside_has(&dir));
        std::fs::write(&f, b"{\"messages\":[\"\xff\"]}").unwrap();
        assert!(matches!(saved_transcript(&f, 1), Err(LoadError::Unreadable(_))));
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn moved_aside_has(dir: &Path) -> bool {
        std::fs::read_dir(dir).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains(".corrupt-"))
    }

    /// A session that can't be read is left out and kept; the others load.
    #[test]
    fn a_session_that_cannot_be_read_stays_and_the_others_load() {
        let dir = std::env::temp_dir().join(format!("rv-load-unread-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("held.json")).unwrap();
        let ok = dir.join("ok.json");
        std::fs::write(&ok, serde_json::json!({"id": "ok", "title": "t", "workdir": "/w", "profile_id": "p", "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0}).to_string()).unwrap();
        let got = load_sessions(&[dir.join("held.json"), ok]);
        assert_eq!(got.len(), 1);
        assert!(got.contains_key("ok") && dir.join("held.json").exists());
        assert!(write_atomic(&dir.join("held.json"), "{}").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A session file that doesn't parse is moved aside, not left to be
    /// overwritten by the next save under its id; a failed save is logged.
    #[test]
    fn an_unreadable_session_file_is_kept_aside() {
        let dir = std::env::temp_dir().join(format!("renviel-corrupt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("abc.json");
        std::fs::write(&f, "{ \"id\": \"abc\", half a file").unwrap();
        assert!(read_json::<Session>(&f).is_none());
        assert!(!f.exists());
        let aside: Vec<String> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(aside.len(), 1);
        assert!(aside[0].starts_with("abc.json.corrupt-"), "{aside:?}");
        // a save into a folder that isn't there fails — logged, not a panic
        write_json(&dir.join("missing").join("x.json"), &serde_json::json!({}));
        assert!(app_dir().join("logs").join("errors.log").exists());
        // the rename retry still renames
        std::fs::write(dir.join("a.tmp"), "1").unwrap();
        rename_retrying(&dir.join("a.tmp"), &dir.join("a.json")).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("a.json")).unwrap(), "1");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The editor's save: the text lands, the mode and a symlink survive,
    /// hard links and read-only files are written in place (or refused) as
    /// before, and no temp file is left behind.
    #[test]
    fn replace_file_keeps_what_the_file_is() {
        let dir = std::env::temp_dir().join(format!("renviel-replace-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let leftovers = || {
            std::fs::read_dir(&dir).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).count()
        };
        // a new file
        let new = dir.join("new.txt");
        replace_file(&new, b"fresh").unwrap();
        assert_eq!(std::fs::read(&new).unwrap(), b"fresh");
        // an existing file: replaced whole
        let f = dir.join("run.sh");
        std::fs::write(&f, "old old old").unwrap();
        #[cfg(not(target_os = "windows"))]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o751)).unwrap();
        }
        replace_file(&f, b"new").unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"new");
        #[cfg(not(target_os = "windows"))]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&f).unwrap().permissions().mode() & 0o7777, 0o751);
            // a symlink stays a link; its target gets the text
            let link = dir.join("link.sh");
            std::os::unix::fs::symlink(&f, &link).unwrap();
            replace_file(&link, b"via link").unwrap();
            assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
            assert_eq!(std::fs::read(&f).unwrap(), b"via link");
            // a hard link keeps sharing the data
            let hard = dir.join("hard.sh");
            std::fs::hard_link(&f, &hard).unwrap();
            replace_file(&f, b"shared").unwrap();
            assert_eq!(std::fs::read(&hard).unwrap(), b"shared");
        }
        // read-only: still refused
        let ro = dir.join("ro.txt");
        std::fs::write(&ro, "keep").unwrap();
        let mut perm = std::fs::metadata(&ro).unwrap().permissions();
        perm.set_readonly(true);
        std::fs::set_permissions(&ro, perm.clone()).unwrap();
        assert!(replace_file(&ro, b"nope").is_err());
        assert_eq!(std::fs::read(&ro).unwrap(), b"keep");
        #[allow(clippy::permissions_set_readonly_false)]
        perm.set_readonly(false);
        let _ = std::fs::set_permissions(&ro, perm);
        assert_eq!(leftovers(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn session(id: &str, attachments: &[&Path]) -> Session {
        let mut s: Session = serde_json::from_value(serde_json::json!({
            "id": id, "title": "t", "workdir": "/tmp", "profile_id": "p",
            "cli_session_id": null, "messages": [], "handoffs": [],
            "created_at": 0, "updated_at": 0
        }))
        .unwrap();
        let mut m = ChatMsg::new("user", "text", "hi");
        m.attachments = attachments.iter().map(|p| p.to_string_lossy().to_string()).collect();
        s.messages.push(m);
        s
    }

    /// a session id of its own per test (they share this process's data folder)
    fn fresh_id(tag: &str) -> String {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        format!("{tag}-{}", N.fetch_add(1, std::sync::atomic::Ordering::SeqCst))
    }

    /// A transcript leaves memory only when what is in memory is on disk,
    /// nothing runs in its session and nobody read it for a while; the list
    /// and the cleanups never bring it back.
    #[test]
    fn transcripts_rest_only_when_they_are_on_disk() {
        let _ = create_private_dir(&sessions_dir());
        let mut st = Store::default();
        let id = fresh_id("rest");
        let s = session(&id, &[]);
        st.save_session(&s);
        st.sessions.insert(id.clone(), s);
        let none = |_: &str| false;
        // read just now: stays
        assert_eq!(st.rest_transcripts(&none, super::now_for_tests(), 600), 0);
        // running: stays
        assert_eq!(st.rest_transcripts(&|k: &str| k == id, u64::MAX, 600), 0);
        // saved as it is: goes
        assert_eq!(st.rest_transcripts(&none, u64::MAX, 600), 1);
        assert!(!st.sessions[&id].messages.is_loaded());
        // the list reads its digest, not the file
        let sum = crate::summary(st.sessions.get_mut(&id).unwrap());
        assert_eq!(sum["message_count"], 1);
        assert_eq!(sum["last_reply"], "hi");
        assert!(sum.get("messages").is_none());
        assert!(!st.sessions[&id].messages.is_loaded());
        let folders = crate::checkpoint::folders_of(&st.sessions[&id]);
        assert_eq!(folders, vec![PathBuf::from("/tmp")]);
        assert!(!st.sessions[&id].messages.is_loaded());
        // a read brings it back as it was
        assert_eq!(st.sessions[&id].messages[0].text, "hi");
        assert!(st.sessions[&id].messages.is_loaded());
        // changed in place and not saved: stays
        st.sessions.get_mut(&id).unwrap().messages.push(ChatMsg::new("agent", "text", "later"));
        assert_eq!(st.rest_transcripts(&none, u64::MAX, 600), 0);
        assert!(st.sessions[&id].messages.is_loaded());
        // a write that didn't land isn't on disk: stays
        let copy = st.sessions[&id].clone();
        writer::WRITER.note_written(session_path(&id), 0);
        assert_eq!(st.rest_transcripts(&none, u64::MAX, 600), 0);
        // once the write lands, it is
        {
            let text = serde_json::to_string_pretty(&copy).unwrap();
            writer::WRITER.note_written(session_path(&id), text_hash(&text));
            assert!(writer::WRITER.on_disk(&session_path(&id), text_hash(&text)));
        }
        // saved through a copy: what is in memory is on disk, so it goes
        let copy = st.sessions[&id].clone();
        st.save_session(&copy);
        assert_eq!(st.rest_transcripts(&none, u64::MAX, 600), 1);
        assert_eq!(st.sessions[&id].messages.len(), 2);
        assert_eq!(st.sessions[&id].messages[1].text, "later");
        let _ = std::fs::remove_file(session_path(&id));
    }

    /// Deleting a session reads what the others still show from their
    /// digests: a session at rest keeps a shared attachment, unread.
    #[test]
    fn deleting_a_session_never_reads_a_transcript_at_rest() {
        let _ = create_private_dir(&sessions_dir());
        let root = std::env::temp_dir().join(format!("renviel-leftovers-rest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let att = root.join("attachments");
        std::fs::create_dir_all(&att).unwrap();
        let shared = att.join("ccc-shared.png");
        std::fs::write(&shared, "x").unwrap();
        let mut st = Store::default();
        let id = fresh_id("fork");
        let fork = session(&id, &[&shared]);
        st.save_session(&fork);
        st.sessions.insert(id.clone(), fork);
        assert_eq!(st.rest_transcripts(&|_: &str| false, u64::MAX, 0), 1);
        let gone = session("gone", &[&shared]);
        remove_session_leftovers(&root, &gone, Some(st.sessions.values()));
        assert!(shared.exists(), "the session at rest still shows it");
        assert!(!st.sessions[&id].messages.is_loaded());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_file(session_path(&id));
    }

    /// The launch keeps digests only: each transcript is read from its file
    /// when first needed.
    #[test]
    fn loading_keeps_only_digests() {
        let dir = std::env::temp_dir().join(format!("renviel-load-rest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let s = session("one", &[]);
        std::fs::write(dir.join("one.json"), serde_json::to_string(&s).unwrap()).unwrap();
        // a file whose name isn't its id stays loaded (its rows would be looked for elsewhere)
        std::fs::write(dir.join("copy.json"), serde_json::to_string(&session("other", &[])).unwrap()).unwrap();
        let all = load_sessions(&[dir.join("one.json"), dir.join("copy.json")]);
        assert!(!all["one"].messages.is_loaded());
        assert!(all["other"].messages.is_loaded());
        assert_eq!(all["one"].messages.digest().count, 1);
        assert_eq!(all["one"].messages[0].text, "hi");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn deleting_a_session_takes_its_notes_and_unshared_attachments() {
        let root = std::env::temp_dir().join(format!("renviel-leftovers-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let att = root.join("attachments");
        std::fs::create_dir_all(&att).unwrap();
        std::fs::create_dir_all(root.join("handoffs").join("s1")).unwrap();
        std::fs::write(root.join("handoffs").join("s1").join("1.md"), "note").unwrap();
        std::fs::create_dir_all(root.join("handoffs").join("s2")).unwrap();
        let (own, shared) = (att.join("aaa-own.png"), att.join("bbb-shared.png"));
        let outside = root.join("project.pdf");
        for f in [&own, &shared, &outside] {
            std::fs::write(f, "x").unwrap();
        }
        let gone = session("s1", &[&own, &shared, &outside, &att.join("..")]);
        let fork = session("s2", &[&shared]);
        // a session that couldn't be read may be its fork: the copies stay
        remove_session_leftovers(&root, &gone, None::<std::iter::Empty<&Session>>);
        assert!(!root.join("handoffs").join("s1").exists() && own.exists() && shared.exists());
        remove_session_leftovers(&root, &gone, Some([&fork].into_iter()));
        assert!(root.join("handoffs").join("s2").exists());
        assert!(!own.exists(), "its own attachment copy goes");
        assert!(shared.exists(), "a fork still shows it");
        assert!(outside.exists(), "a file attached from elsewhere stays");
        assert!(att.exists());

        // a crafted id never names a folder outside handoffs/<id>
        let evil = session("..", &[]);
        remove_session_leftovers(&root.join("handoffs").join("s2"), &evil, Some(std::iter::empty()));
        assert!(root.join("handoffs").join("s2").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn deleting_a_session_takes_the_agent_images_nobody_else_shows() {
        use crate::model::{ToolImage, ToolMeta};
        let root = std::env::temp_dir().join(format!("renviel-agent-img-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let dir = crate::agent_images::session_dir(&root, "s1");
        std::fs::create_dir_all(&dir).unwrap();
        let (own, shared) = (dir.join("aa.png"), dir.join("bb.png"));
        let outside = root.join("elsewhere.png");
        for f in [&own, &shared, &outside] {
            std::fs::write(f, "x").unwrap();
        }
        let with_images = |id: &str, paths: &[&Path]| {
            let mut s = session(id, &[]);
            let mut m = ChatMsg::new("tool", "Read", "a.png");
            m.tool = Some(ToolMeta {
                id: "t1".into(),
                images: paths.iter().map(|p| ToolImage { path: p.to_string_lossy().into(), mime: "image/png".into(), alt: String::new() }).collect(),
                ..Default::default()
            });
            s.messages.push(m);
            s
        };
        let gone = with_images("s1", &[&own, &shared, &outside]);
        let fork = with_images("s2", &[&shared]);
        remove_session_leftovers(&root, &gone, Some([&fork].into_iter()));
        assert!(!own.exists(), "its own copy goes");
        assert!(shared.exists(), "a fork still shows it");
        assert!(outside.exists(), "only Renviel's copies are touched");
        assert!(dir.exists(), "the folder stays while a copy is left");
        remove_session_leftovers(&root, &fork, Some(std::iter::empty()));
        assert!(!shared.exists() && !dir.exists(), "the last one takes the folder");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn data_is_private_to_the_user() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        let root = std::env::temp_dir().join(format!("renviel-perms-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        // an install from before: world-readable folder and file
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o755)).unwrap();
        create_private_dir(&root).unwrap();
        assert_eq!(mode(&root), 0o700);
        let old = root.join("settings.json");
        std::fs::write(&old, "{}").unwrap();
        std::fs::set_permissions(&old, std::fs::Permissions::from_mode(0o644)).unwrap();
        try_write_json(&old, &serde_json::json!({"mcp": "token"})).unwrap();
        assert_eq!(mode(&old), 0o600);
        let fresh = root.join("sub");
        create_private_dir(&fresh).unwrap();
        assert_eq!(mode(&fresh), 0o700);
        write_private(&fresh.join("k.json"), b"secret").unwrap();
        assert_eq!(mode(&fresh.join("k.json")), 0o600);
        assert_eq!(std::fs::read_to_string(fresh.join("k.json")).unwrap(), "secret");
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod rss_bench {
    /// resident memory of this process, in MB (`ps`; macOS and Linux CI only)
    pub(crate) fn rss_mb() -> f64 {
        let out = std::process::Command::new("ps").args(["-o", "rss=", "-p", &std::process::id().to_string()]).output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().parse::<f64>().unwrap_or(0.0) / 1024.0
    }

    /// What the loaded store keeps resident (`node scripts/big-store.mjs --home <dir>`):
    ///   RENVIEL_BIG_HOME=<dir> cargo test --release bench_store_memory -- --ignored --nocapture
    #[test]
    #[ignore]
    fn bench_store_memory() {
        let home = std::path::PathBuf::from(std::env::var("RENVIEL_BIG_HOME").expect("RENVIEL_BIG_HOME"));
        let files: Vec<std::path::PathBuf> = std::fs::read_dir(home.join(".renviel").join("sessions")).unwrap().flatten().map(|e| e.path()).collect();
        let before = rss_mb();
        let t = std::time::Instant::now();
        let sessions = super::load_sessions(&files);
        let took = t.elapsed();
        println!("load_sessions: {} sessions in {took:?}, resident +{:.0} MB", sessions.len(), rss_mb() - before);
        let t = std::time::Instant::now();
        let mut all: Vec<crate::model::Session> = sessions.values().cloned().collect();
        let n = all.iter_mut().map(crate::summary).count();
        println!("{n} summaries in {:?}", t.elapsed());
        drop(all);
        // opening the biggest session: its rows read from the file
        let big = sessions.values().max_by_key(|s| s.messages.digest().count).unwrap();
        let t = std::time::Instant::now();
        let rows = big.messages.len();
        println!("opening the biggest ({rows} rows): {:?}, resident +{:.0} MB in all", t.elapsed(), rss_mb() - before);
        // a ⌘K search that finds nothing: every transcript at rest read from its file
        let store = std::sync::Mutex::new(super::Store { sessions, ..Default::default() });
        let t = std::time::Instant::now();
        let hits = crate::search_store_for_tests(&store, "zqxjv");
        println!("a search with no hit over every session at rest: {:?} ({} hits), resident +{:.0} MB after", t.elapsed(), hits, rss_mb() - before);
    }
}
