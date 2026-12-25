//! A session's transcript, held in memory only while it is in use.
//!
//! Every session file used to be parsed at launch and kept whole for the
//! app's life: a 159 MB history stayed ~250 MB resident (measured,
//! 2026-12-09). Now the launch parse keeps only a [`Digest`] of each
//! transcript (what the session list, the checkpoint and attachment cleanups
//! need), and the rows come back from disk the first time anything reads
//! them (`Deref`). `Store::rest_transcripts` lets the rows of a session
//! nobody used for a while go again, once they are safely on disk.
//!
//! Reading through `Deref` is transparent: `s.messages.iter()`, `len()`,
//! indexing, `&s.messages` as a `&[ChatMsg]` all load first. A load that
//! fails (the file gone or unreadable) leaves the rows empty and marks the
//! transcript broken: it is then never written back, so an empty transcript
//! can't replace the one on disk.

use crate::model::ChatMsg;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::borrow::Cow;
use std::collections::HashSet;
use std::ops::{Deref, DerefMut};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};

/// What is kept of a transcript while its rows are on disk only.
#[derive(Clone, Default, PartialEq, Debug)]
pub struct Digest {
    /// the newest row's time
    pub last_ts: i64,
    /// the providers that answered, first seen first
    pub providers: Vec<String>,
    pub count: usize,
    pub user_rows: usize,
    pub agent_text_rows: usize,
    pub tool_rows: usize,
    /// the session list's second line (`crate::reply_head`)
    pub last_reply: String,
    /// the folders its turns worked in (`checkpoint::folders_of`)
    pub folders: Vec<PathBuf>,
    /// the checkpoint commits its turns point at (`checkpoint::referenced_commits`)
    pub commits: Vec<String>,
    /// the files attached to its requests
    pub attachments: Vec<String>,
    /// the images its tool calls gave back
    pub images: Vec<String>,
}

impl Digest {
    pub fn of(rows: &[ChatMsg]) -> Self {
        let mut d = Digest { count: rows.len(), ..Digest::default() };
        let (mut folders, mut commits) = (HashSet::new(), HashSet::new());
        for m in rows {
            d.last_ts = d.last_ts.max(m.ts);
            match m.role.as_str() {
                "user" => d.user_rows += 1,
                "agent" if m.kind == "text" => d.agent_text_rows += 1,
                "tool" => d.tool_rows += 1,
                _ => {}
            }
            if m.role == "agent" || m.role == "system" {
                let p = m.provider.map(|p| p.as_str().to_string()).or_else(|| m.provider_id.clone());
                if let Some(p) = p.filter(|p| !d.providers.contains(p)) {
                    d.providers.push(p);
                }
            }
            if let Some(t) = &m.turn {
                for f in t.workdir.iter().chain(t.extra.iter().map(|f| &f.workdir)) {
                    if folders.insert(f.clone()) {
                        d.folders.push(f.clone());
                    }
                }
                let extra = t.extra.iter().flat_map(|f| f.pre.iter().chain(f.post.iter()));
                for c in t.pre.iter().chain(t.post.iter()).chain(extra) {
                    if commits.insert(c.clone()) {
                        d.commits.push(c.clone());
                    }
                }
            }
            d.attachments.extend(m.attachments.iter().cloned());
            if let Some(t) = &m.tool {
                d.images.extend(t.images.iter().map(|i| i.path.clone()));
            }
        }
        let last_text = |role: &str| rows.iter().rev().find(|m| m.role == role && m.kind == "text").map(|m| crate::reply_head(&m.text)).filter(|h| !h.is_empty());
        d.last_reply = last_text("agent").or_else(|| last_text("user")).unwrap_or_default();
        d
    }
}

/// a transcript whose rows are on disk only
struct Cold {
    path: PathBuf,
    digest: Digest,
}

pub struct Transcript {
    /// the rows, once loaded (or made here); never set by a failed load
    rows: OnceLock<Vec<ChatMsg>>,
    /// where the rows are while they aren't loaded, and what is known of them
    cold: Option<Arc<Cold>>,
    /// not known to be the file's copy: changed in place, made here, or read
    /// from a save still queued (which may yet fail to land)
    mutated: AtomicBool,
    /// the last load from disk failed (rows unset: reads see no rows, and a
    /// save of it fails instead of writing an empty transcript)
    broken: AtomicBool,
    /// when that load failed, in ms since the epoch: reads try again only
    /// after `RETRY_MS`, not on every row read
    failed_at: AtomicU64,
    /// when it was last read, in seconds since the epoch
    used: AtomicU64,
    /// rows added while the file couldn't be read (and couldn't be set
    /// aside): never saved on their own; put after the file's rows once a
    /// load succeeds
    pending: std::sync::Mutex<Vec<ChatMsg>>,
}

/// what a read sees while the rows can't be loaded
static NO_ROWS: Vec<ChatMsg> = Vec::new();

/// how long a failed load is believed before a read tries again
const RETRY_MS: u64 = 5_000;

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

impl Transcript {
    fn new(rows: Vec<ChatMsg>, mutated: bool) -> Self {
        Transcript {
            rows: OnceLock::from(rows),
            cold: None,
            mutated: AtomicBool::new(mutated),
            broken: AtomicBool::new(false),
            failed_at: AtomicU64::new(0),
            used: AtomicU64::new(now_secs()),
            pending: Default::default(),
        }
    }

    /// Reads the rows from the file once: a failure leaves them unset (the
    /// next try after `RETRY_MS`) and marks the transcript broken.
    fn try_load(&self, tries: u32) -> bool {
        self.try_load_why(tries).is_ok()
    }

    fn try_load_why(&self, tries: u32) -> Result<(), crate::store::LoadError> {
        let Some(cold) = &self.cold else {
            let _ = self.rows.set(Vec::new());
            return Ok(());
        };
        match crate::store::saved_transcript(&cold.path, tries) {
            Ok((mut rows, queued)) => {
                let pending = std::mem::take(&mut *self.pending.lock().unwrap_or_else(|e| e.into_inner()));
                if queued || !pending.is_empty() {
                    // a save that hasn't landed yet, or rows added meanwhile:
                    // not known to be on disk
                    self.mutated.store(true, Ordering::Relaxed);
                }
                rows.extend(pending);
                let _ = self.rows.set(rows);
                self.broken.store(false, Ordering::Relaxed);
                Ok(())
            }
            Err(e) => {
                if !self.broken.swap(true, Ordering::Relaxed) {
                    crate::store::log_error(&format!("couldn't read the transcript in {}: {e}", cold.path.display()));
                }
                self.failed_at.store(now_ms(), Ordering::Relaxed);
                Err(e)
            }
        }
    }

    fn loaded(&self) -> &Vec<ChatMsg> {
        self.used.store(now_secs(), Ordering::Relaxed);
        if let Some(rows) = self.rows.get() {
            return rows;
        }
        let waited = now_ms().saturating_sub(self.failed_at.load(Ordering::Relaxed));
        if (!self.is_broken() || waited >= RETRY_MS) && self.try_load(3) {
            return self.rows.get().expect("set by try_load");
        }
        &NO_ROWS
    }

    /// whether the rows are in memory
    pub fn is_loaded(&self) -> bool {
        self.rows.get().is_some()
    }

    /// the rows were read from disk and that failed
    pub fn is_broken(&self) -> bool {
        self.broken.load(Ordering::Relaxed)
    }

    /// not known to be the file's copy
    pub fn is_mutated(&self) -> bool {
        self.mutated.load(Ordering::Relaxed)
    }

    /// when the rows were last read (seconds since the epoch)
    pub fn last_used(&self) -> u64 {
        self.used.load(Ordering::Relaxed)
    }

    /// What is known of the rows, without loading them.
    pub fn digest(&self) -> Cow<'_, Digest> {
        match (self.rows.get(), &self.cold) {
            (Some(rows), _) => Cow::Owned(Digest::of(rows)),
            (None, Some(cold)) => Cow::Borrowed(&cold.digest),
            (None, None) => Cow::Owned(Digest::default()),
        }
    }

    /// Lets the rows go: they are read again from `path` when next needed.
    /// The caller makes sure what is in memory is what `path` holds.
    pub fn rest(&mut self, path: PathBuf) {
        // rows at rest elsewhere (a copy of another session's transcript):
        // read now, so this one rests in its own file
        if !self.is_loaded() && self.cold.as_ref().is_some_and(|c| c.path != path) {
            self.loaded();
        }
        let Some(rows) = self.rows.take() else { return };
        self.cold = Some(Arc::new(Cold { digest: Digest::of(&rows), path }));
        self.mutated.store(false, Ordering::Relaxed);
    }

    /// Takes over the rows `other` read from the same file (a copy made to
    /// read them outside the store lock), if these are still at rest.
    pub fn adopt(&mut self, other: &Transcript) {
        let same = matches!((&self.cold, &other.cold), (Some(a), Some(b)) if Arc::ptr_eq(a, b));
        let none_pending = self.pending.get_mut().map_or(true, |p| p.is_empty());
        if let (false, true, true, Some(rows)) = (self.is_loaded(), same, none_pending, other.rows.get()) {
            let _ = self.rows.set(rows.clone());
            self.mutated.store(other.is_mutated(), Ordering::Relaxed);
            self.broken.store(false, Ordering::Relaxed);
            self.used.store(now_secs(), Ordering::Relaxed);
        }
    }

    /// For a change: the rows, read again now if they couldn't be.
    /// - No file: the transcript starts empty.
    /// - A file that reads but isn't a transcript is given up on as the
    ///   launch did with one: set aside (`<id>.json.corrupt-<ts>`, the window
    ///   is told) and the transcript starts empty, so what follows is saved.
    /// - A file that can't be read at all (another program holds it), or
    ///   that couldn't be moved: the change goes to `pending`, kept apart and
    ///   never saved over the file; a later load puts it after the file's rows.
    fn for_change(&mut self) -> &mut Vec<ChatMsg> {
        self.used.store(now_secs(), Ordering::Relaxed);
        self.mutated.store(true, Ordering::Relaxed);
        if !self.is_loaded() {
            let start_over = match self.try_load_why(5) {
                Ok(()) => false,
                Err(crate::store::LoadError::Gone) => true,
                Err(crate::store::LoadError::Unreadable(_)) => self.cold.as_ref().is_some_and(|c| crate::store::set_aside(&c.path)),
                Err(crate::store::LoadError::Io(_)) => false,
            };
            if start_over {
                let pending = std::mem::take(self.pending.get_mut().unwrap_or_else(|e| e.into_inner()));
                let _ = self.rows.set(pending);
                self.broken.store(false, Ordering::Relaxed);
            }
        }
        match self.rows.get_mut() {
            Some(rows) => rows,
            None => self.pending.get_mut().unwrap_or_else(|e| e.into_inner()),
        }
    }

    /// The rows, by value.
    pub fn into_vec(mut self) -> Vec<ChatMsg> {
        self.loaded();
        self.rows.take().unwrap_or_default()
    }
}

impl Default for Transcript {
    fn default() -> Self {
        Transcript::new(Vec::new(), true)
    }
}

impl Clone for Transcript {
    fn clone(&self) -> Self {
        Transcript {
            rows: self.rows.clone(),
            cold: self.cold.clone(),
            mutated: AtomicBool::new(self.is_mutated()),
            broken: AtomicBool::new(self.is_broken()),
            failed_at: AtomicU64::new(self.failed_at.load(Ordering::Relaxed)),
            used: AtomicU64::new(self.last_used()),
            pending: std::sync::Mutex::new(self.pending.lock().map(|p| p.clone()).unwrap_or_default()),
        }
    }
}

impl From<Vec<ChatMsg>> for Transcript {
    fn from(rows: Vec<ChatMsg>) -> Self {
        Transcript::new(rows, true)
    }
}

impl FromIterator<ChatMsg> for Transcript {
    fn from_iter<I: IntoIterator<Item = ChatMsg>>(it: I) -> Self {
        Transcript::from(it.into_iter().collect::<Vec<_>>())
    }
}

impl Deref for Transcript {
    type Target = Vec<ChatMsg>;
    fn deref(&self) -> &Vec<ChatMsg> {
        self.loaded()
    }
}

impl DerefMut for Transcript {
    fn deref_mut(&mut self) -> &mut Vec<ChatMsg> {
        self.for_change()
    }
}

impl<'a> IntoIterator for &'a Transcript {
    type Item = &'a ChatMsg;
    type IntoIter = std::slice::Iter<'a, ChatMsg>;
    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

impl<'a> IntoIterator for &'a mut Transcript {
    type Item = &'a mut ChatMsg;
    type IntoIter = std::slice::IterMut<'a, ChatMsg>;
    fn into_iter(self) -> Self::IntoIter {
        self.iter_mut()
    }
}

impl IntoIterator for Transcript {
    type Item = ChatMsg;
    type IntoIter = std::vec::IntoIter<ChatMsg>;
    fn into_iter(self) -> Self::IntoIter {
        self.into_vec().into_iter()
    }
}

impl Serialize for Transcript {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let rows = self.loaded();
        if !self.is_loaded() {
            // never an empty transcript over the one on disk
            return Err(serde::ser::Error::custom("the transcript couldn't be read from disk"));
        }
        rows.serialize(s)
    }
}

impl<'de> Deserialize<'de> for Transcript {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Vec::<ChatMsg>::deserialize(d).map(Transcript::from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(role: &str, kind: &str, text: &str, ts: i64) -> ChatMsg {
        serde_json::from_value(serde_json::json!({
            "role": role, "kind": kind, "text": text, "ts": ts, "provider": "claude", "profile_label": null
        }))
        .unwrap()
    }

    fn dir() -> PathBuf {
        static N: AtomicU64 = AtomicU64::new(0);
        let d = std::env::temp_dir().join(format!("rv-transcript-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_rested_transcript_comes_back_from_disk() {
        let d = dir();
        let path = d.join("s.json");
        let rows = vec![msg("user", "text", "hi", 1), msg("agent", "text", "**Hello** there", 2)];
        std::fs::write(&path, serde_json::to_string(&serde_json::json!({ "id": "s", "messages": rows })).unwrap()).unwrap();
        let mut t = Transcript::from(rows.clone());
        let want = Digest::of(&rows);
        t.rest(path);
        assert!(!t.is_loaded());
        // the digest answers without loading
        assert_eq!(*t.digest(), want);
        assert_eq!(want.last_reply, "Hello there");
        assert_eq!((want.count, want.user_rows, want.agent_text_rows, want.last_ts), (2, 1, 1, 2));
        assert!(!t.is_loaded());
        // a read loads, once
        assert_eq!(t.len(), 2);
        assert!(t.is_loaded() && !t.is_mutated() && !t.is_broken());
        assert_eq!(t[1].text, "**Hello** there");
        assert_eq!(serde_json::to_value(&t).unwrap(), serde_json::to_value(&rows).unwrap());
        // a change marks it
        t.push(msg("user", "text", "more", 3));
        assert!(t.is_mutated());
        assert_eq!(t.digest().count, 3);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_transcript_that_cant_be_read_is_never_written() {
        let d = dir();
        let path = d.join("gone.json");
        let mut t = Transcript::from(vec![msg("user", "text", "hi", 1)]);
        t.rest(path.clone());
        // the file is gone (or unreadable): no rows to read, and no save
        assert_eq!(t.len(), 0);
        assert!(t.is_broken() && !t.is_loaded());
        assert!(serde_json::to_string(&t).is_err());
        // the digest of what it was stays for the list
        assert_eq!(t.digest().count, 1);
        // a copy can't be saved either
        assert!(serde_json::to_string(&t.clone()).is_err());
        // the file comes back: a read after the wait gets it
        std::fs::write(&path, serde_json::to_string(&serde_json::json!({ "messages": [msg("user", "text", "back", 5)] })).unwrap()).unwrap();
        t.failed_at.store(0, Ordering::Relaxed);
        assert_eq!(t.len(), 1);
        assert!(!t.is_broken() && t.is_loaded());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A change to rows that still can't be read: the file is set aside and
    /// the transcript starts over, so the change is saved, not lost.
    #[test]
    fn a_change_to_an_unreadable_transcript_sets_the_file_aside() {
        let d = dir();
        let path = d.join("bad.json");
        std::fs::write(&path, "{ not json").unwrap();
        let mut t = Transcript::from(vec![msg("user", "text", "hi", 1)]);
        t.rest(path.clone());
        assert_eq!(t.len(), 0);
        assert!(t.is_broken());
        t.push(msg("user", "text", "new", 2));
        assert!(!t.is_broken() && t.is_mutated());
        assert_eq!(t.len(), 1);
        assert!(serde_json::to_string(&t).is_ok());
        assert!(!path.exists(), "the unreadable file is kept aside");
        let aside = std::fs::read_dir(&d).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("bad.json.corrupt-"));
        assert!(aside);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A file that can't be read at all (held by another program; here a
    /// folder in its place) is never set aside or saved over: a change waits
    /// apart and goes after the file's rows once they can be read.
    #[test]
    fn a_change_waits_while_the_file_cant_be_read() {
        let d = dir();
        let path = d.join("held.json");
        std::fs::create_dir_all(&path).unwrap();
        let mut t = Transcript::from(vec![msg("user", "text", "hi", 1)]);
        t.rest(path.clone());
        t.push(msg("user", "text", "new", 2));
        assert!(path.is_dir(), "left where it is");
        assert!(!t.is_loaded());
        assert!(serde_json::to_string(&t).is_err(), "never saved over the file");
        assert_eq!(t.digest().count, 1);
        std::fs::remove_dir(&path).unwrap();
        std::fs::write(&path, serde_json::to_string(&serde_json::json!({ "messages": [msg("user", "text", "hi", 1)] })).unwrap()).unwrap();
        t.failed_at.store(0, Ordering::Relaxed);
        assert_eq!(t.iter().map(|m| m.text.as_str()).collect::<Vec<_>>(), ["hi", "new"]);
        assert!(t.is_mutated());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Rows read in a copy (outside the store lock) go to the stored one.
    #[test]
    fn a_copy_hands_its_rows_over() {
        let d = dir();
        let path = d.join("s.json");
        let rows = vec![msg("user", "text", "hi", 1)];
        std::fs::write(&path, serde_json::to_string(&serde_json::json!({ "messages": rows })).unwrap()).unwrap();
        let mut stored = Transcript::from(rows);
        stored.rest(path.clone());
        let copy = stored.clone();
        assert_eq!(copy.len(), 1);
        assert!(!stored.is_loaded());
        stored.used.store(0, Ordering::Relaxed);
        stored.adopt(&copy);
        assert!(stored.is_loaded() && !stored.is_mutated());
        assert!(stored.last_used() > 0, "opened just now");
        // not from another file
        let mut other = Transcript::from(vec![msg("user", "text", "x", 1)]);
        other.rest(d.join("other.json"));
        other.adopt(&copy);
        assert!(!other.is_loaded());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn it_reads_and_writes_as_the_plain_list() {
        let rows = vec![msg("user", "text", "a", 1)];
        let t: Transcript = serde_json::from_value(serde_json::to_value(&rows).unwrap()).unwrap();
        assert!(t.is_loaded() && t.is_mutated());
        assert_eq!(serde_json::to_value(&t).unwrap(), serde_json::to_value(&rows).unwrap());
        let n = (&t).into_iter().count();
        assert_eq!(n, 1);
        assert_eq!(t.into_vec().len(), 1);
    }
}
