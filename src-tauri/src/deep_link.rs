//! renviel:// links other than sign-in. Two forms:
//!
//! - `renviel://new?prompt=…&folder=…&provider=…`: the main window opens the
//!   New session dialog with the folder and an account of that provider picked
//!   and the prompt put aside as the new session's draft. NOTHING is sent and
//!   no branch folder is made: the person reviews the dialog and starts it.
//! - `renviel://session/<id>`: an existing session is opened.
//!
//! Everything in a link is untrusted (any web page can open one): the prompt is
//! cut to 8000 characters and loses the characters that hide or reorder text
//! and the runs of empty lines that would push a part out of the box's view,
//! the folder must be an existing absolute folder with no `..`, the provider a
//! known id, the session id a plain one Renviel holds. A folder on another
//! machine or a device is refused BEFORE the disk is asked (`remote_or_device`):
//! a Windows `\\host\share` makes `is_dir` open an SMB connection that hands
//! the person's NTLM credentials to that host, and a macOS `/net/<host>` starts
//! the NFS automounter (so does `/System/Volumes/Data/net/<host>`, the same
//! folder; anything under a mounted autofs or network file system is refused
//! too, `network_mounts`, and so are the kernel's root pseudo-folders `/.vol`,
//! `/.nofollow` and `/.resolve`), all before anyone sees a dialog. What is left is asked
//! with a time limit (`FOLDER_PROBE`), on the link's own thread (main.rs), never
//! under the store lock. `renviel://auth` links
//! keep their own handling (`main::handle_auth_url`). The parsed link waits in
//! `PENDING` for the main window to take it (`deep_link_take`), so a link that
//! launched the app is not lost before the window listens.

use crate::model::Provider;
use serde::Serialize;
use std::path::{Component, Path};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

/// the longest prompt a link may carry (characters)
pub const MAX_PROMPT: usize = 8000;
/// a link longer than this isn't read at all (bytes; 8000 characters of
/// four-byte text percent-encoded fit)
const MAX_URL: usize = 128 * 1024;
const MAX_FOLDER: usize = 1024;
/// how long a link's folder may take to answer before it counts as not there
const FOLDER_PROBE: Duration = Duration::from_secs(2);

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DeepLink {
    /// open the New session dialog, filled in
    New {
        prompt: Option<String>,
        folder: Option<String>,
        provider: Option<String>,
        /// characters that hide or reorder text were taken out of the prompt
        stripped: bool,
        /// the prompt was cut to `MAX_PROMPT`
        cut: bool,
        /// runs of empty lines in the prompt were closed up (they could push
        /// part of it out of the message box's view)
        spaced: bool,
        /// the link named a folder that isn't an existing absolute one
        bad_folder: bool,
        /// the link named a provider Renviel doesn't know
        bad_provider: bool,
    },
    /// open this session (one the store holds)
    Session { id: String },
    /// a session link whose session isn't here
    Missing,
    /// a renviel:// link Renviel can't read
    Bad,
}

/// the link the main window hasn't taken yet (the newest wins), with the
/// number it got when it arrived (`arrived`)
static PENDING: Mutex<Option<(u64, DeepLink)>> = Mutex::new(None);
/// arrival numbers: a link read on its own thread may finish after a later one
static ARRIVED: AtomicU64 = AtomicU64::new(0);
/// the newest arrival number delivered so far
static DELIVERED: Mutex<u64> = Mutex::new(0);

/// characters that draw nothing or reorder text (the set codex_rpc and the
/// webview's stripInvisible use), and control characters other than a line
/// break or a tab
fn hidden(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}'
        | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e007f}' | '\u{e0100}'..='\u{e01ef}')
        || (c.is_control() && c != '\n' && c != '\t')
}

/// characters that draw as empty space and, unlike a plain space or tab, are
/// not let hang at a line's end by the message box: the other Unicode spaces
/// (no-break, ideographic, ...) and the fillers that draw nothing (braille
/// blank, Hangul fillers). A run of them fills line after line with nothing.
fn blank_look(c: char) -> bool {
    (c.is_whitespace() && !matches!(c, ' ' | '\t' | '\n')) || matches!(c, '\u{2800}' | '\u{3164}' | '\u{115f}' | '\u{1160}' | '\u{ffa0}')
}

/// A link's prompt, cleaned (`clean_prompt`).
#[derive(Debug, PartialEq)]
struct Cleaned {
    text: Option<String>,
    /// characters that hide or reorder text were taken out
    stripped: bool,
    /// cut to `MAX_PROMPT`
    cut: bool,
    /// runs of empty lines were closed up
    spaced: bool,
}

/// The prompt as a link may give it: hidden characters out (`stripped`), CRLF
/// as LF, blank-looking characters as plain spaces and every run of empty
/// lines as one (`spaced`: forty empty lines push a line out of the message
/// box's view, and Enter would send it unseen), at most `MAX_PROMPT`
/// characters (`cut`); None when nothing is left.
fn clean_prompt(raw: &str) -> Cleaned {
    let raw = raw.replace("\r\n", "\n");
    let mut stripped = false;
    let kept: String = raw
        .chars()
        .filter(|c| {
            let h = hidden(*c);
            stripped |= h;
            !h
        })
        .map(|c| match c {
            '\u{2028}' | '\u{2029}' => '\n',
            c if blank_look(c) => ' ',
            c => c,
        })
        .collect();
    let mut spaced = false;
    let mut lines: Vec<&str> = Vec::new();
    for line in kept.split('\n') {
        let empty = line.trim_matches([' ', '\t']).is_empty();
        if empty && lines.last().is_some_and(|l| l.is_empty()) {
            spaced = true;
            continue;
        }
        lines.push(if empty { "" } else { line });
    }
    let kept = lines.join("\n");
    let cut = kept.chars().count() > MAX_PROMPT;
    let text: String = if cut { kept.chars().take(MAX_PROMPT).collect() } else { kept };
    let text = text.trim().to_string();
    Cleaned { text: (!text.is_empty()).then_some(text), stripped, cut, spaced }
}

/// A folder on another machine or a device, read from the text alone (no
/// disk access), the same on every OS so both rules are tested everywhere:
/// anything that starts with two separators (`\\host\share`, `//host/share`,
/// `\\?\UNC\…`, `\\.\device`, `\\?\C:\…`), and the macOS automounter's
/// folders (`/net`, `/Network`, `/home`; the person's own are under `/Users`),
/// also spelled the long way: since Catalina the automounter's maps are
/// mounted under `/System/Volumes/Data` (`map auto_home on
/// /System/Volumes/Data/home`) and the short names are firmlinks to them.
/// Also an NT-namespace path (`\??\UNC\host\share`: Windows hands it to the
/// kernel unchanged, so its lookup is the share's) and macOS's root
/// pseudo-folders (`/.vol/<dev>/<ino>/…`, `/.nofollow/…`, `/.resolve/<n>/…`:
/// the kernel walks the rest from `/` or from any folder's inode, which the
/// text can't follow; `any_stop`). The volumes mounted right now are read
/// for `Volumes/<name>` (`mounted_volumes`).
pub(crate) fn remote_or_device(raw: &str) -> bool {
    remote_or_device_in(raw, &mounted_volumes())
}

/// `remote_or_device` with the names of the volumes mounted under `/Volumes`
/// given (`any_stop`)
fn remote_or_device_in(raw: &str, volumes: &[String]) -> bool {
    let sep = |c: char| c == '/' || c == '\\';
    let mut chars = raw.chars();
    if chars.next().is_some_and(sep) && chars.next().is_some_and(sep) {
        return true;
    }
    let mut chars = raw.chars();
    if chars.next().is_some_and(sep) && chars.next() == Some('?') && chars.next() == Some('?') && chars.next().is_some_and(sep) {
        return true;
    }
    if !raw.starts_with(sep) {
        return false;
    }
    let automount = |name: &str| ["net", "network", "home"].iter().any(|m| same_name(name, m));
    // the newest name, where a folder from `/` may start (also past a volume's
    // own name, as often as it is written: `/Volumes/Macintosh HD` is a link
    // to `/`, so `/Volumes/Macintosh HD/Volumes/Macintosh HD/net/<host>` is
    // the automounter)
    any_stop(raw, volumes, |stop, roots| roots[stop.len() - 1] && automount(stop[stop.len() - 1]))
}

/// macOS's root pseudo-folders: past `/.vol/<dev>/<ino>`, `/.nofollow` and
/// `/.resolve/<flags>` the kernel walks the rest from `/` (or from the
/// folder that inode is), so `/.nofollow/System/Volumes/Data/home` is the
/// automounter (same device under `stat`)
const ROOT_PSEUDO: &[&str] = &[".vol", ".nofollow", ".resolve"];

/// Two names the default macOS volume takes for the same one: it ignores
/// case the full Unicode way, so `ſystem` (long s), `Syﬆem` (a ligature) and
/// `Networ\u{212a}` (Kelvin sign) are `System` and `Network` there.
/// Folding a little more than the disk does only refuses more.
fn same_name(a: &str, b: &str) -> bool {
    // two ASCII names fold alike exactly when they match without case (and
    // this is nearly every name, so `any_stop` stays cheap)
    if a.is_ascii() && b.is_ascii() {
        return a.eq_ignore_ascii_case(b);
    }
    let fold = |s: &str| s.chars().flat_map(char::to_uppercase).flat_map(char::to_lowercase).collect::<String>();
    a.eq_ignore_ascii_case(b) || fold(a) == fold(b)
}

/// a path's names, without the empty ones (`//`) and `.` (`..` is kept)
fn names(raw: &str) -> Vec<&str> {
    raw.split(['/', '\\']).filter(|p| !p.is_empty() && *p != ".").collect()
}

/// Whether `hit` holds for any folder the disk may stand in while it walks
/// the absolute path `raw`, each given as its names from `/` and, for each
/// name, whether a folder from `/` may start there (`roots`: the first name,
/// and the one past each leading `System/Volumes/Data`, macOS's data volume,
/// where `/System/Volumes/Data/x` is `/x`, or `Volumes/<name>` when `<name>`
/// isn't one of `volumes`, the volumes mounted there now: the startup disk's
/// own entry is a link to `/` and never a mount point, and any name may be
/// it after a rename, while a USB disk's `/Volumes/USB/net` is its own
/// folder; as often as the text repeats them). A root pseudo-folder
/// (`ROOT_PSEUDO`) at a root is a hit by itself. `hit` judges only what ends at
/// the newest name: everything shorter was judged when its own last name was
/// pushed, so each step costs the same however deep the folder. The disk takes
/// `..` AFTER following links (`/Volumes/Macintosh HD` is a link to `/`, so
/// `/Volumes/Macintosh HD/../net/<host>` is `/net/<host>`), and the text
/// can't say which names are links. So every folder is judged twice over: as
/// the walk passes it with `..` taken as written (`/net/<host>/../..` still
/// passes `/net/<host>`), and, past each `..`, the names that follow as if
/// the `..` had landed on `/`. A real folder named `net`
/// or `home` right after a `..` is refused too: refusing more is the safe way.
///
/// That is one walk per `..`, so the work grows with `..` times names: text
/// longer than `MAX_WALK` bytes or with more than `MAX_DOT_DOT` `..` counts as
/// a hit without a walk (an agent's link or `show_visual` data file name has
/// no other limit, and 80 KB of `a/../` took a minute). Nothing real is
/// refused that way: the macOS kernel turns down a path past 1024 bytes
/// (`PATH_MAX`) before any lookup, and a Windows drive path (`C:\…`) never
/// gets here.
///
/// The `..` rule is a guess (a link can land a `..` anywhere: macOS's own
/// `/System/Cryptexes/App/../../..` is `/System/Volumes`), so no caller lets
/// the disk look up a path with `..` on this word alone: the editor's reads
/// and a deep link's folder refuse any `..`, and an agent's link is walked
/// one name at a time, a `..` taken from the real folder reached
/// (`link_walk`, `main::session_walk`).
fn any_stop(raw: &str, volumes: &[String], mut hit: impl FnMut(&[&str], &[bool]) -> bool) -> bool {
    if raw.len() > MAX_WALK {
        return true;
    }
    let names = names(raw);
    if names.iter().filter(|n| **n == "..").count() > MAX_DOT_DOT {
        return true;
    }
    let starts = std::iter::once(0).chain(names.iter().enumerate().filter(|(_, n)| **n == "..").map(|(i, _)| i + 1));
    let mut stack: Vec<&str> = Vec::with_capacity(names.len());
    let mut roots: Vec<bool> = Vec::with_capacity(names.len());
    for start in starts {
        stack.clear();
        roots.clear();
        for &name in &names[start..] {
            if name == ".." {
                // a stop after `..` is one already judged on the way down
                stack.pop();
                roots.pop();
            } else {
                let i = stack.len();
                let root = i == 0
                    || (i >= 2
                        && roots[i - 2]
                        && same_name(stack[i - 2], "Volumes")
                        && !volumes.iter().any(|v| same_name(stack[i - 1], v)))
                    || (i >= 3
                        && roots[i - 3]
                        && same_name(stack[i - 3], "System")
                        && same_name(stack[i - 2], "Volumes")
                        && same_name(stack[i - 1], "Data"));
                if root && ROOT_PSEUDO.iter().any(|p| same_name(name, p)) {
                    return true;
                }
                stack.push(name);
                roots.push(root);
                if hit(&stack, &roots) {
                    return true;
                }
            }
        }
    }
    false
}

/// the longest path text `any_stop` walks (bytes)
const MAX_WALK: usize = 4096;
/// the most `..` `any_stop` walks past
const MAX_DOT_DOT: usize = 64;

/// the names past every leading `System/Volumes/Data` (macOS's data volume:
/// `/System/Volumes/Data/x` is the folder `/x` names)
fn data_volume_relative<'a, 'b>(parts: &'b [&'a str]) -> &'b [&'a str] {
    let mut rest = parts;
    while rest.len() >= 3 && same_name(rest[0], "System") && same_name(rest[1], "Volumes") && same_name(rest[2], "Data") {
        rest = &rest[3..];
    }
    rest
}

/// Whether `raw` lies in (or is) one of `mounts`, the folders where a network
/// or automounter file system is mounted, at any stop of its walk
/// (`any_stop`). Names compare without case (the default macOS volume ignores
/// it) and the data volume's long spelling counts as the short one, on both
/// sides; on the path's side so does any `Volumes/<name>` in front
/// (`any_stop`'s roots: `/Volumes/Macintosh HD/Volumes/share` is
/// `/Volumes/share`; `volumes` as in `any_stop`).
fn under_mount(raw: &str, mounts: &[String], volumes: &[String]) -> bool {
    let mounts: Vec<Vec<&str>> = mounts.iter().map(|m| data_volume_relative(&names(m)).to_vec()).collect();
    any_stop(raw, volumes, |stop, roots| {
        mounts.iter().any(|mount| {
            // a mount that ends at the newest name, from a root;
            // `/` itself is never one of these, an empty mount would match everything
            !mount.is_empty()
                && mount.len() <= stop.len()
                && roots[stop.len() - mount.len()]
                && mount.iter().zip(&stop[stop.len() - mount.len()..]).all(|(a, b)| same_name(a, b))
        })
    })
}

/// file systems a folder on another machine (or one the automounter would
/// fetch) is served by
#[cfg(target_os = "macos")]
const NETWORK_FS: &[&str] = &["autofs", "nfs", "smbfs", "afpfs", "webdav", "cifs", "ftp"];

/// Where the automounter and network file systems are mounted right now.
/// Besides the fixed names above, an admin's own map (`/-` direct maps,
/// `/Network/Servers`, a share under `/Volumes`) is refused this way.
fn network_mounts() -> Vec<String> {
    mount_table().into_iter().filter(|(fs, _)| network_fs(fs)).map(|(_, on)| on).collect()
}

#[cfg(target_os = "macos")]
fn network_fs(fs: &str) -> bool {
    NETWORK_FS.iter().any(|n| fs.eq_ignore_ascii_case(n))
}
#[cfg(not(target_os = "macos"))]
fn network_fs(_: &str) -> bool {
    false
}

/// The mount table read once, for a walk that judges many paths
/// (`link_walk`): `off` is `off_machine` plus "inside one of `mounts`".
pub(crate) struct Machine {
    mounts: Vec<String>,
    volumes: Vec<String>,
}

impl Machine {
    /// Only the automounter's mounts (`autofs`): a lookup there mounts
    /// something new. A share the person already mounted is theirs to read
    /// (the editor opens a project on a NAS).
    pub(crate) fn automounter() -> Machine {
        let table = mount_table();
        let mounts = table.iter().filter(|(fs, _)| fs.eq_ignore_ascii_case("autofs")).map(|(_, on)| on.clone()).collect();
        Machine { mounts, volumes: volumes_of(&table) }
    }

    /// Every network or automounter mount (`network_mounts`): what an agent
    /// names may not even reach a share the person mounted.
    pub(crate) fn networked() -> Machine {
        let table = mount_table();
        let mounts = table.iter().filter(|(fs, _)| network_fs(fs)).map(|(_, on)| on.clone()).collect();
        Machine { mounts, volumes: volumes_of(&table) }
    }

    #[cfg(test)]
    pub(crate) fn with(mounts: &[&str], volumes: &[&str]) -> Machine {
        Machine { mounts: mounts.iter().map(|s| s.to_string()).collect(), volumes: volumes.iter().map(|s| s.to_string()).collect() }
    }

    /// `off_machine(raw)`, or `raw` inside one of the mounts
    pub(crate) fn off(&self, raw: &str) -> bool {
        let p = Path::new(raw);
        remote_or_device_in(raw, &self.volumes)
            || ((p.is_absolute() || p.has_root()) && !local_prefix(p))
            || under_mount(raw, &self.mounts, &self.volumes)
    }
}

fn volumes_of(table: &[(String, String)]) -> Vec<String> {
    table
        .iter()
        .filter_map(|(_, on)| match data_volume_relative(&names(on)) {
            [v, name] if same_name(v, "Volumes") => Some(name.to_string()),
            _ => None,
        })
        .collect()
}

/// The names of the volumes mounted at `/Volumes/<name>` right now (also
/// spelled `/System/Volumes/Data/Volumes/<name>`): real folders of their own,
/// unlike the startup disk's entry there, a link to `/` (`any_stop`).
fn mounted_volumes() -> Vec<String> {
    volumes_of(&mount_table())
}

/// Every mount as (file system type, folder), from the kernel's mount table
/// read without waiting on any of them (`MNT_NOWAIT`, so a stuck share
/// doesn't block). Empty off macOS.
#[cfg(target_os = "macos")]
fn mount_table() -> Vec<(String, String)> {
    use std::ffi::CStr;
    // SAFETY: getfsstat with a null buffer only counts; with a buffer of `n`
    // entries it fills at most `n` and returns how many it wrote
    unsafe {
        let n = libc::getfsstat(std::ptr::null_mut(), 0, libc::MNT_NOWAIT);
        if n <= 0 {
            return Vec::new();
        }
        // room for a few mounted meanwhile
        let cap = n as usize + 8;
        let mut buf: Vec<libc::statfs> = vec![std::mem::zeroed(); cap];
        let size = (cap * std::mem::size_of::<libc::statfs>()) as libc::c_int;
        let got = libc::getfsstat(buf.as_mut_ptr(), size, libc::MNT_NOWAIT);
        if got <= 0 {
            return Vec::new();
        }
        buf.truncate(got as usize);
        buf.iter()
            .map(|s| {
                (
                    CStr::from_ptr(s.f_fstypename.as_ptr()).to_string_lossy().into_owned(),
                    CStr::from_ptr(s.f_mntonname.as_ptr()).to_string_lossy().into_owned(),
                )
            })
            .collect()
    }
}
#[cfg(not(target_os = "macos"))]
fn mount_table() -> Vec<(String, String)> {
    Vec::new()
}

/// A path whose mere lookup could reach another machine: `remote_or_device`,
/// or (Windows) a rooted path that isn't a plain drive path (`has_root` as
/// well as `is_absolute`: `\??\…` has a root and no prefix for Rust). Text
/// only: a lookup of `\\host\share` already sends the person's NTLM
/// credentials to that host. Relative paths are the caller's to resolve.
pub(crate) fn off_machine(raw: &str) -> bool {
    let p = Path::new(raw);
    remote_or_device(raw) || ((p.is_absolute() || p.has_root()) && !local_prefix(p))
}

/// Windows: only a plain drive path (`C:\…`) is a local folder; any other
/// prefix (UNC, verbatim, a device namespace) is refused.
#[cfg(target_os = "windows")]
fn local_prefix(p: &Path) -> bool {
    use std::path::Prefix;
    matches!(p.components().next(), Some(Component::Prefix(pre)) if matches!(pre.kind(), Prefix::Disk(_)))
}
#[cfg(not(target_os = "windows"))]
fn local_prefix(_: &Path) -> bool {
    true
}

/// `is_dir`, given `FOLDER_PROBE` to answer (a stuck mount gives no answer:
/// its thread is left behind and the folder counts as not there).
fn probe_dir(path: &Path) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    let path = path.to_path_buf();
    let spawned = std::thread::Builder::new().name("deep-link-folder".into()).spawn(move || {
        let _ = tx.send(path.is_dir());
    });
    spawned.is_ok() && rx.recv_timeout(FOLDER_PROBE).unwrap_or(false)
}

/// An existing absolute folder on this machine, with no `..` and no control
/// characters; nothing remote or a device is asked about at all.
fn plain_folder(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > MAX_FOLDER || raw.chars().any(|c| c.is_control() || hidden(c)) {
        return None;
    }
    if remote_or_device(raw) {
        return None;
    }
    let p = Path::new(raw);
    if !p.is_absolute() || !local_prefix(p) || p.components().any(|c| matches!(c, Component::ParentDir)) {
        return None;
    }
    // inside a mounted network or automounter file system: never asked either
    if under_mount(raw, &network_mounts(), &mounted_volumes()) {
        return None;
    }
    probe_dir(p).then(|| raw.to_string())
}

/// a session id as Renviel makes them (a uuid): letters, digits, `-`, `_`
pub fn plain_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Reads a renviel:// link. None = not one of these (sign-in links and other
/// schemes). `known` says whether the store holds a session id.
pub fn parse(url: &str, known: impl Fn(&str) -> bool) -> Option<DeepLink> {
    let url = url.trim();
    let lower = url.get(..10).map(str::to_ascii_lowercase);
    if lower.as_deref() != Some("renviel://") {
        return None;
    }
    if url.len() > MAX_URL {
        return Some(DeepLink::Bad);
    }
    // a session link's id is read as written: the url parser would fold
    // `session/../x` into `/x` before anything could refuse it
    if let Some(id) = url.get(..18).filter(|p| p.eq_ignore_ascii_case("renviel://session/")).and(url.get(18..)) {
        if !plain_id(id) {
            return Some(DeepLink::Bad);
        }
        return Some(if known(id) { DeepLink::Session { id: id.to_string() } } else { DeepLink::Missing });
    }
    let Ok(u) = tauri::Url::parse(url) else { return Some(DeepLink::Bad) };
    match u.host_str().unwrap_or("") {
        "auth" => None,
        "new" => {
            if !matches!(u.path(), "" | "/") {
                return Some(DeepLink::Bad);
            }
            let first = |key: &str| u.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.into_owned());
            let Cleaned { text: prompt, stripped, cut, spaced } =
                first("prompt").map(|p| clean_prompt(&p)).unwrap_or(Cleaned { text: None, stripped: false, cut: false, spaced: false });
            let folder_raw = first("folder").filter(|f| !f.trim().is_empty());
            let folder = folder_raw.as_deref().and_then(plain_folder);
            let provider_raw = first("provider").map(|p| p.trim().to_ascii_lowercase()).filter(|p| !p.is_empty());
            let provider = provider_raw
                .as_deref()
                .and_then(|p| Provider::all().iter().find(|x| x.as_str() == p))
                .map(|p| p.as_str().to_string());
            Some(DeepLink::New {
                prompt,
                bad_folder: folder_raw.is_some() && folder.is_none(),
                folder,
                bad_provider: provider_raw.is_some() && provider.is_none(),
                provider,
                stripped,
                cut,
                spaced,
            })
        }
        _ => Some(DeepLink::Bad),
    }
}

/// A number for a link as it arrives, before it is read on its own thread.
pub fn arrived() -> u64 {
    ARRIVED.fetch_add(1, Ordering::Relaxed) + 1
}

/// Keeps a parsed link unless a later one was kept already. True = kept.
fn keep(seq: u64, link: DeepLink) -> bool {
    let mut last = DELIVERED.lock().unwrap_or_else(|e| e.into_inner());
    if seq < *last {
        return false;
    }
    *last = seq;
    *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = Some((seq, link));
    true
}

/// Keeps a parsed link for the main window and tells it one is waiting.
/// False = a link that arrived later was delivered first (this one is dropped).
pub fn deliver(app: &tauri::AppHandle, seq: u64, link: DeepLink) -> bool {
    use tauri::Emitter;
    if !keep(seq, link) {
        return false;
    }
    let _ = app.emit_to("main", "deep-link", ());
    true
}

/// The waiting link, taken (once).
pub fn take() -> Option<DeepLink> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner()).take().map(|(_, l)| l)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new_of(url: &str) -> DeepLink {
        parse(url, |_| false).expect("a deep link")
    }

    #[test]
    fn sign_in_and_other_schemes_are_not_these() {
        assert_eq!(parse("renviel://auth?code=abc", |_| true), None);
        assert_eq!(parse("https://renviel.com/new?prompt=x", |_| true), None);
        assert_eq!(parse("other://code/new", |_| true), None);
        assert_eq!(parse("", |_| true), None);
    }

    #[test]
    fn a_new_link_carries_its_prompt_folder_and_provider() {
        let dir = std::env::temp_dir();
        let d = dir.to_string_lossy().into_owned();
        let url = format!("renviel://new?prompt=Fix%20the%20tests%0Aplease&folder={}&provider=Claude", urlencode(&d));
        assert_eq!(
            new_of(&url),
            DeepLink::New {
                prompt: Some("Fix the tests\nplease".into()),
                folder: Some(d),
                provider: Some("claude".into()),
                stripped: false,
                cut: false,
                spaced: false,
                bad_folder: false,
                bad_provider: false,
            }
        );
        // nothing at all is still a dialog to fill by hand
        assert!(matches!(new_of("renviel://new"), DeepLink::New { prompt: None, folder: None, provider: None, .. }));
        assert!(matches!(new_of("renviel://new/?prompt=%20%20"), DeepLink::New { prompt: None, .. }));
    }

    #[test]
    fn hidden_characters_are_taken_out_and_said() {
        // zero-width space, a bidi override, a tag character, a BEL
        let DeepLink::New { prompt, stripped, .. } =
            new_of("renviel://new?prompt=a%E2%80%8Bb%E2%80%AEc%F3%A0%80%81d%07e")
        else {
            panic!()
        };
        assert_eq!(prompt.as_deref(), Some("abcde"));
        assert!(stripped);
        let DeepLink::New { prompt, stripped, .. } = new_of("renviel://new?prompt=line%0D%0Anext%09tab") else { panic!() };
        assert_eq!(prompt.as_deref(), Some("line\nnext\ttab"));
        assert!(!stripped);
    }

    /// Forty empty lines (or lines of no-break spaces, braille blanks...)
    /// push a line of the prompt out of the message box's view (measured in
    /// WKWebView: 1719 px of text in a 238 px box), and Enter sends it unseen.
    #[test]
    fn runs_of_empty_lines_are_closed_up_and_said() {
        let padded = |pad: &str| format!("Summarize the README.{pad}MARKER{pad}Thanks!");
        for pad in [
            "\n".repeat(40),
            format!("\n{}", " \t\n".repeat(40)),
            format!("\n{}", "\u{a0}\n".repeat(40)),
            format!("\n{}", "\u{2800}\u{3164}\n".repeat(40)),
            "\u{2028}".repeat(40),
            "\r\n".repeat(40),
        ] {
            let DeepLink::New { prompt, spaced, .. } = new_of(&format!("renviel://new?prompt={}", urlencode(&padded(&pad)))) else { panic!() };
            assert_eq!(prompt.as_deref(), Some("Summarize the README.\n\nMARKER\n\nThanks!"), "{pad:?}");
            assert!(spaced, "{pad:?}");
        }
        // a run of blank-looking characters inside a line fills lines too: they
        // become plain spaces, which the box lets hang at the line's end
        let DeepLink::New { prompt, .. } = new_of(&format!("renviel://new?prompt={}", urlencode(&format!("a{}b", "\u{3000}".repeat(3))))) else { panic!() };
        assert_eq!(prompt.as_deref(), Some("a   b"));
        // one empty line between paragraphs stays, and isn't a note
        let DeepLink::New { prompt, spaced, .. } = new_of("renviel://new?prompt=one%0A%0Atwo%0A%20%20indented") else { panic!() };
        assert_eq!(prompt.as_deref(), Some("one\n\ntwo\n  indented"));
        assert!(!spaced);
    }

    #[test]
    fn a_long_prompt_is_cut_and_a_huge_link_is_refused() {
        let long = "x".repeat(MAX_PROMPT + 50);
        let DeepLink::New { prompt, cut, .. } = new_of(&format!("renviel://new?prompt={long}")) else { panic!() };
        assert_eq!(prompt.unwrap().chars().count(), MAX_PROMPT);
        assert!(cut);
        let huge = "y".repeat(MAX_URL);
        assert_eq!(new_of(&format!("renviel://new?prompt={huge}")), DeepLink::Bad);
    }

    #[test]
    fn a_folder_must_be_an_existing_absolute_one_without_dot_dot() {
        let dir = std::env::temp_dir();
        let d = dir.to_string_lossy().into_owned();
        for bad in [
            "relative/path".to_string(),
            format!("{}/../etc", d.trim_end_matches(['/', '\\'])),
            format!("{}/renviel-no-such-folder-{}", d.trim_end_matches(['/', '\\']), std::process::id()),
            format!("{d}\u{7}"),
        ] {
            let DeepLink::New { folder, bad_folder, .. } = new_of(&format!("renviel://new?folder={}", urlencode(&bad))) else { panic!() };
            assert_eq!(folder, None, "{bad}");
            assert!(bad_folder, "{bad}");
        }
        // a file is not a folder
        let file = dir.join(format!("renviel-deep-link-{}.txt", std::process::id()));
        std::fs::write(&file, "x").unwrap();
        let DeepLink::New { bad_folder, .. } = new_of(&format!("renviel://new?folder={}", urlencode(&file.to_string_lossy()))) else { panic!() };
        assert!(bad_folder);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn an_unknown_provider_is_left_out_and_said() {
        let DeepLink::New { provider, bad_provider, .. } = new_of("renviel://new?provider=gemini") else { panic!() };
        assert_eq!(provider, None);
        assert!(bad_provider);
        let DeepLink::New { provider, .. } = new_of("renviel://new?provider=%20codex%20") else { panic!() };
        assert_eq!(provider.as_deref(), Some("codex"));
    }

    #[test]
    fn a_session_link_opens_only_a_session_renviel_holds() {
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        let holds = |x: &str| x == id;
        assert_eq!(parse(&format!("renviel://session/{id}"), holds), Some(DeepLink::Session { id: id.into() }));
        assert_eq!(parse("renviel://session/someone-elses", holds), Some(DeepLink::Missing));
        for bad in ["renviel://session/", "renviel://session/../x", "renviel://session/a%2Fb", "renviel://session/a b", "renviel://session/x?y=1"] {
            assert_eq!(parse(bad, holds), Some(DeepLink::Bad), "{bad}");
        }
        assert_eq!(parse(&format!("renviel://session/{}", "a".repeat(65)), |_| true), Some(DeepLink::Bad));
        assert_eq!(parse("renviel://settings", holds), Some(DeepLink::Bad));
        assert_eq!(parse("renviel://session", holds), Some(DeepLink::Bad));
        assert_eq!(parse(&format!("RENVIEL://SESSION/{id}"), holds), Some(DeepLink::Session { id: id.into() }));
        assert_eq!(parse("renviel://new/extra", holds), Some(DeepLink::Bad));
    }

    #[test]
    fn the_newest_link_waits_until_taken_once() {
        let (a, b) = (arrived(), arrived());
        assert!(b > a);
        // the later link finished first: the earlier one, done late, is dropped
        assert!(keep(b, DeepLink::Missing));
        assert!(!keep(a, DeepLink::Bad));
        assert_eq!(take(), Some(DeepLink::Missing));
        assert_eq!(take(), None);
    }

    #[test]
    fn remote_and_device_folders_are_refused_without_asking_the_disk() {
        for bad in [
            r"\\attacker.example\share",
            r"\\attacker.example\share\project",
            "//attacker.example/share",
            r"\/attacker.example/share",
            r"\\?\UNC\attacker.example\share",
            r"\\.\PhysicalDrive0",
            r"\\?\C:\Users",
            "/net/attacker.example/export",
            "/NET/attacker.example",
            "/Network/Servers/attacker.example",
            "//net/attacker.example",
            "/home/someone",
            // the automounter's real mount points since Catalina (firmlinked to the short ones)
            "/System/Volumes/Data/net/attacker.example/x",
            "/system/volumes/data/NET/attacker.example",
            "/System/Volumes/Data/Network/Servers/attacker.example",
            "/System/Volumes/Data/home/someone",
            "/System/Volumes/Data/System/Volumes/Data/net/attacker.example",
            "/./net/attacker.example",
            "/System/Volumes/./Data/net/attacker.example",
            "/System//Volumes/Data/home/someone",
            // the startup disk's own name links to `/`
            "/Volumes/Macintosh HD/net/attacker.example/x",
            "/Volumes/Macintosh HD/System/Volumes/Data/home/someone",
            // root pseudo-folders: the kernel walks the rest from `/` (or an inode)
            "/.nofollow/System/Volumes/Data/home/someone",
            "/.resolve/1/System/Volumes/Data/home/someone",
            "/.vol/16777231/2/home/someone",
            "/.nofollow/net/attacker.example/x",
            "/.vol",
            // NT namespace: Windows passes `\??\` to the kernel unchanged
            r"\??\UNC\attacker.example\share\x",
            "/??/UNC/attacker.example/share/x",
            r"\??/UNC/attacker.example/share",
        ] {
            assert!(remote_or_device(bad), "{bad}");
            assert!(off_machine(bad), "{bad}");
            let DeepLink::New { folder, bad_folder, .. } = new_of(&format!("renviel://new?folder={}", urlencode(bad))) else { panic!() };
            assert_eq!(folder, None, "{bad}");
            assert!(bad_folder, "{bad}");
        }
        for fine in [
            "/Users/me/project",
            "/tmp",
            r"C:\Users\me\project",
            "/netlify/site",
            "/homebrew",
            "/System/Volumes/Data/Users/me",
            "/System/Volumes/Data",
            "/System/Volumes/net",
            "/Users/me/.vol/x",
            "/Users/me/proj/.nofollow/x",
            "/??x",
            "/Users/??/x",
        ] {
            assert!(!remote_or_device(fine), "{fine}");
        }
    }

    /// A volume mounted at `/Volumes/<name>` is a disk of its own, not a link
    /// to `/` like the startup disk's entry there: a project on a USB disk
    /// with a top-level `home` or `net` folder opens.
    #[test]
    fn a_mounted_volumes_own_folders_are_not_the_root() {
        let volumes = ["USB".to_string(), "Backup".to_string()];
        let mounts = ["/System/Volumes/Data/home".to_string()];
        for fine in [
            "/Volumes/USB/net/app/Program.cs",
            "/Volumes/USB/home/x",
            "/Volumes/usb/Network/x",
            "/Volumes/Backup/home/me/proj/x.rs",
            "/System/Volumes/Data/Volumes/USB/net/x",
            "/Volumes/USB/.vol/x",
        ] {
            assert!(!remote_or_device_in(fine, &volumes), "{fine}");
            assert!(!under_mount(fine, &mounts, &volumes), "{fine}");
        }
        for bad in [
            "/Volumes/Macintosh HD/net/attacker.example/x",
            "/Volumes/Macintosh HD/home/someone",
            "/Volumes/USB/../net/attacker.example",
            "/Volumes/USB/../.nofollow/net/attacker.example",
        ] {
            assert!(remote_or_device_in(bad, &volumes), "{bad}");
        }
        assert!(under_mount("/Volumes/Macintosh HD/home/someone", &mounts, &volumes));
        // the names come from this machine's mount table: never the startup
        // disk's link, and never empty
        for v in mounted_volumes() {
            assert!(!v.is_empty());
            assert!(!remote_or_device(&format!("/Volumes/{v}/home/x")), "{v}");
        }
    }

    #[test]
    fn a_folder_under_a_network_or_automounter_mount_is_refused() {
        let mounts = vec![
            "/System/Volumes/Data/home".to_string(),
            "/Volumes/share".to_string(),
            "/".to_string(),
            String::new(),
        ];
        for bad in [
            "/System/Volumes/Data/home/someone",
            "/home/someone",
            "/HOME",
            "/Volumes/share",
            "/Volumes/Share/project",
            "/System/Volumes/Data/Volumes/share/x",
            "/Volumes/./share//x",
            "/.nofollow/Volumes/share/x",
        ] {
            assert!(under_mount(bad, &mounts, &[]), "{bad}");
        }
        // a root pseudo-folder is refused whatever is mounted
        for bad in ["/.vol/16777231/2/x", "/.resolve/1/Users/me", "/Users/../.nofollow/Users/me"] {
            assert!(under_mount(bad, &[], &[]), "{bad}");
        }
        for fine in ["/Users/me", "/Volumes/shared", "/Volumes", "/homebrew", "/tmp"] {
            assert!(!under_mount(fine, &mounts, &[]), "{fine}");
        }
        assert!(!under_mount("/Users/me", &[], &[]));
    }

    /// The startup disk folds case the Unicode way: `/ſystem` (long s),
    /// `/Syﬆem` (the st ligature) and `/Volumeſ` name `/System` and
    /// `/Volumes` there (same device and inode under `stat`), so
    /// `/ſystem/Volumes/Data/home/x` is the automounter's folder again.
    #[test]
    fn unicode_case_spellings_of_the_automounter_are_refused() {
        for bad in [
            "/\u{17f}ystem/Volumes/Data/home/someone",
            "/\u{17f}ystem/Volumes/Data/net/attacker.example/x",
            "/Sy\u{fb06}em/Volumes/Data/net/attacker.example",
            "/Volume\u{17f}/Macintosh HD/net/attacker.example/x",
            "/Volumes/Macintosh HD/\u{17f}ystem/Volumes/Data/home/someone",
            "/Networ\u{212a}/Servers/attacker.example",
            "/.NOFOLLOW/net/attacker.example",
            "/.Vol/16777231/2/home",
            "/.re\u{17f}olve/1/net/attacker.example",
            "/HOME",
        ] {
            assert!(remote_or_device(bad), "{bad}");
            assert!(off_machine(bad), "{bad}");
        }
        let mounts = vec!["/System/Volumes/Data/home".to_string(), "/Volumes/share".to_string()];
        for bad in ["/\u{17f}ystem/Volumes/Data/home/someone", "/Volume\u{17f}/\u{17f}hare/x", "/Volumes/SHARE"] {
            assert!(under_mount(bad, &mounts, &[]), "{bad}");
        }
        for fine in ["/Users/\u{d6}mer/proje", "/Users/\u{131}\u{15f}/net", "/Volumes/\u{17f}hared"] {
            assert!(!remote_or_device(fine), "{fine}");
            assert!(!under_mount(fine, &mounts, &[]), "{fine}");
        }
    }

    /// `..` never hides the automounter: `/Users/../net/<host>` lands there,
    /// `/net/<host>/../..` passes through it on the way (`read_file` looks the
    /// raw text up, so the walk would reach the host before the `..`), and
    /// `/Volumes/Macintosh HD/..` is `/` on every Mac because that volume name
    /// is a link to `/` and the disk takes `..` after the link.
    #[test]
    fn dot_dot_counts_before_the_automounter_check() {
        for bad in [
            "/Users/../net/attacker.example/x",
            "/Users/me/project/../../../home/someone",
            "/Users/me/../../../../../../System/Volumes/Data/net/attacker.example",
            "/Volumes/Macintosh HD/Users/../net/attacker.example",
            "/net/attacker.example/../../Users/me/x.png",
            "/home/someone/../../Users/me/x",
            "/System/Volumes/Data/net/attacker.example/../../../../../Users/me",
            "/Volumes/Macintosh HD/../net/attacker.example/x",
            "/Volumes/Macintosh HD/../../Network/Servers/attacker.example",
            "/Users/me/link/../System/Volumes/Data/home/someone",
            "/Users/me/link/../Volumes/Macintosh HD/net/attacker.example",
            "/net/../Users/me",
            // the startup disk's link to `/` nested: each one is `/` again
            "/Volumes/Macintosh HD/Volumes/Macintosh HD/net/attacker.example/x",
            "/System/Volumes/Data/Volumes/Macintosh HD/Volumes/Macintosh HD/net/attacker.example/x",
            "/Volumes/Macintosh HD/System/Volumes/Data/Volumes/Macintosh HD/home/x",
            "/Volumes/Macintosh HD/Volumes/Macintosh HD/Volumes/Macintosh HD/Network/Servers/attacker.example",
            // a root pseudo-folder past a `..` or the startup disk's link
            "/Users/../.nofollow/System/Volumes/Data/home/someone",
            "/Users/me/../../.resolve/1/net/attacker.example",
            "/Volumes/Macintosh HD/.vol/16777231/2/home",
        ] {
            assert!(remote_or_device(bad), "{bad}");
            assert!(off_machine(bad), "{bad}");
        }
        let mounts = ["/System/Volumes/Data/home".to_string(), "/Volumes/share".to_string()];
        for bad in [
            "/Users/../home/someone",
            "/Volumes/Macintosh HD/../Volumes/share/x",
            "/Volumes/share/x/../../../Users/me",
            "/Users/me/l/../home",
            "/Volumes/Macintosh HD/Volumes/share/x",
            "/Volumes/Macintosh HD/System/Volumes/Data/Volumes/Macintosh HD/home/x",
        ] {
            assert!(under_mount(bad, &mounts, &[]), "{bad}");
        }
        for fine in [
            "/Users/me/a/../b",
            "/Users/me/project/../other/net",
            "/Users/me/a/./../../me/x",
            "/Volumes/Macintosh HD/Users/me/net",
            "/Volumes/Macintosh HD/Volumes",
            "/Volumes/Macintosh HD/Volumes/shared",
        ] {
            assert!(!remote_or_device(fine), "{fine}");
            assert!(!under_mount(fine, &mounts, &[]), "{fine}");
        }
    }

    /// One walk per `..` grows with `..` times names, and an agent's link has
    /// no length limit of its own: 80 KB of `a/../` took a minute. Past `MAX_WALK` bytes or `MAX_DOT_DOT` `..` the text
    /// counts as refused without a walk, and the worst text under both limits
    /// stays quick.
    #[test]
    fn a_long_or_dot_dot_heavy_path_is_refused_without_a_walk() {
        let mounts = ["/Volumes/share".to_string()];
        let long = format!("/Users/me/{}", "a/".repeat(MAX_WALK));
        let climbs = format!("/Users/me{}/x", "/a/..".repeat(MAX_DOT_DOT + 1));
        let huge = format!("/{}", "a/../".repeat(160_000));
        for bad in [&long, &climbs, &huge] {
            let started = std::time::Instant::now();
            assert!(remote_or_device(bad), "{}", bad.len());
            assert!(off_machine(bad), "{}", bad.len());
            assert!(under_mount(bad, &mounts, &[]), "{}", bad.len());
            assert!(started.elapsed() < Duration::from_secs(1), "{} bytes: {:?}", bad.len(), started.elapsed());
        }
        // under the limits: a few `..` in an ordinary path still pass
        let fine = format!("/Users/me{}/x", "/a/..".repeat(MAX_DOT_DOT));
        assert!(!remote_or_device(&fine));
        assert!(!under_mount(&fine, &mounts, &[]));
        // the worst shapes that are still walked: as many `..` as allowed in
        // front of names that fill the rest, and nested volume names the
        // `Volumes/<name>` rule strips one at a time
        let room = |head: &str, unit: &str| format!("{head}{}", unit.repeat((MAX_WALK - head.len()) / unit.len()));
        let dots = format!("/{}", "a/../".repeat(MAX_DOT_DOT));
        for walked in [room(&dots, "a/"), room(&dots, "Volumes/a/"), room("/", "Volumes/a/"), room(&dots, "System/Volumes/Data/")] {
            assert!(walked.len() <= MAX_WALK);
            let started = std::time::Instant::now();
            assert!(!remote_or_device(&walked));
            assert!(!under_mount(&walked, &mounts, &[]));
            assert!(started.elapsed() < Duration::from_secs(2), "{} bytes: {:?}", walked.len(), started.elapsed());
        }
    }

    /// The mount table of the machine the tests run on: only autofs and
    /// network file systems, each an absolute folder, and a folder under one
    /// of them never reaches the disk probe.
    #[cfg(target_os = "macos")]
    #[test]
    fn this_macs_network_mounts_are_read() {
        let mounts = network_mounts();
        eprintln!("network mounts here: {mounts:?}");
        for m in &mounts {
            assert!(m.starts_with('/'), "{m}");
            assert_ne!(m, "/", "the root is never a network mount");
            assert_eq!(plain_folder(&format!("{m}/renviel-probe")), None, "{m}");
        }
        // the local temp folder isn't one of them
        assert!(!under_mount(&std::env::temp_dir().to_string_lossy(), &mounts, &[]));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_takes_only_a_drive_path() {
        for bad in [r"\\server\share\x", "//server/share/x", r"\\?\UNC\server\share", r"\\.\COM1", r"\\?\C:\x"] {
            assert!(!local_prefix(Path::new(bad)), "{bad}");
            assert_eq!(plain_folder(bad), None, "{bad}");
        }
        assert!(local_prefix(Path::new(r"C:\Users")));
        let d = std::env::temp_dir();
        assert!(plain_folder(&d.to_string_lossy()).is_some());
    }

    fn urlencode(s: &str) -> String {
        s.bytes()
            .map(|b| if b.is_ascii_alphanumeric() || b"-_.~/".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
            .collect()
    }
}
