//! A path an agent named (a chat file link, a `show_visual` data file) or the
//! editor reads, walked one name at a time so that no link is followed before
//! its target's text was judged. A lookup of
//! `/net/<host>` starts the macOS automounter and one of `\\host\share` makes
//! Windows open an SMB connection with the person's NTLM credentials, so a
//! link to such a place must be refused before the disk is asked about the
//! place, not after `canonicalize` or `metadata` followed it.
//!
//! The walk starts at the root (or at a session folder on a share, which the
//! person chose, named there or reached through a link of their own:
//! `main::walk_chosen`) and takes each name in turn: the path so far plus that name
//! is judged by the caller (`refused`: `deep_link::Machine::off`, the text
//! and the mount table) before its entry is looked at, and the entry is
//! looked at without following it (`lstat`). A link's text is read
//! (`readlink`, which never looks the target up), joined to the link's folder
//! when relative, and walked the same way; at most `MAX_HOPS` links. A `..`
//! is the parent of the real folder reached so far, which is where the disk
//! takes it. On macOS every step is relative to the open handle of the
//! folder before it (`openat` with `O_NOFOLLOW`), so a folder swapped for a
//! link after it was judged is never passed; on Windows the walk goes by path
//! (`symlink_metadata`, which doesn't follow the last name, and `read_link`),
//! so a swap between two steps there is still a narrow race.

use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Component, Path, PathBuf};

/// the most links one walk passes through (macOS's `MAXSYMLINKS`)
pub(crate) const MAX_HOPS: usize = 32;
/// the most names one walk takes (the text's and every link's)
const MAX_STEPS: usize = 4096;

/// What stands at a name, never following it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    File,
    Dir,
    Link,
    Other,
    Missing,
}

/// The lookups a walk makes; `path` is always the full path of what is
/// asked, already judged.
pub(crate) trait Disk {
    type Dir;
    /// the folder a walk starts from (`/`, `C:\`, a session folder on a share)
    fn root(&mut self, path: &Path) -> io::Result<Self::Dir>;
    /// what `name` in `dir` is, not followed (`Missing` when nothing is there)
    fn kind(&mut self, dir: &Self::Dir, path: &Path, name: &OsStr) -> io::Result<Kind>;
    /// the text of the link `name` in `dir`
    fn read_link(&mut self, dir: &Self::Dir, path: &Path, name: &OsStr) -> io::Result<PathBuf>;
    /// the folder `name` in `dir`, never through a link
    fn sub(&mut self, dir: &Self::Dir, path: &Path, name: &OsStr) -> io::Result<Self::Dir>;
    /// where a folder the person chose (a session's folder) really is, its
    /// links followed: only ever asked about such a folder, never about a
    /// path an agent named
    fn real_folder(&mut self, path: &Path) -> io::Result<PathBuf>;
    /// whether a link whose text names a volume by its id (`names_a_volume`)
    /// is a volume mounted at that folder, passed by its own path: Windows,
    /// where the walk goes by path as the OS does
    fn mounts_volumes(&self) -> bool {
        cfg!(target_os = "windows")
    }
}

/// Why a walk stopped.
#[derive(Debug)]
pub(crate) enum Stop {
    /// the next path's text was refused: it was never looked up
    Remote,
    /// a lookup failed (missing, not a folder, too many links)
    Io(io::Error),
}

impl Stop {
    /// as an agent's link reports it (`chat.file.*`)
    pub(crate) fn code(&self) -> String {
        match self {
            Stop::Remote => "file:remote".into(),
            Stop::Io(_) => "file:missing".into(),
        }
    }

    /// as the editor reports it
    pub(crate) fn message(self) -> String {
        match self {
            Stop::Remote => "file:remote".into(),
            Stop::Io(e) => e.to_string(),
        }
    }
}

/// Where a walk ended.
pub(crate) struct Found<D> {
    /// every link resolved, no `.` or `..` (macOS reads by `dir` instead)
    #[cfg_attr(all(target_os = "macos", not(test)), allow(dead_code))]
    pub path: PathBuf,
    /// the folder holding it (the place itself when `name` is None: the walk
    /// ended on a folder, `/` or a `..`; Windows reads by `path` instead)
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub dir: D,
    pub name: Option<OsString>,
    pub kind: Kind,
    /// the last name was a link (followed)
    pub last_link: bool,
}

enum Step {
    Root(PathBuf),
    Up,
    Name(OsString),
}

/// a missing entry, as the OS words it ("No such file or directory")
fn gone() -> Stop {
    Stop::Io(io::Error::from_raw_os_error(2))
}

fn too_many() -> Stop {
    Stop::Io(io::Error::other("too many links on the way"))
}

/// `p`'s steps in order. A rooted path that isn't absolute (Windows `\x`,
/// `C:x`: relative to a drive's current folder) is refused.
fn steps(p: &Path) -> Result<Vec<Step>, Stop> {
    let p = plain(p);
    let mut out = Vec::new();
    let mut root = PathBuf::new();
    for c in p.components() {
        match c {
            Component::Prefix(_) | Component::RootDir => root.push(c.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => out.push(Step::Up),
            Component::Normal(n) => out.push(Step::Name(n.to_os_string())),
        }
    }
    if !root.as_os_str().is_empty() {
        if !p.is_absolute() {
            return Err(Stop::Remote);
        }
        out.insert(0, Step::Root(root));
    }
    Ok(out)
}

/// Windows writes a link's target as `\??\C:\x` (a junction) or `\\?\C:\x`:
/// that is the plain drive path `C:\x`. Any other `\\?\` / `\??\` form (a
/// share, a volume by its id) stays as it is and is refused by its text; a
/// volume by its id never gets here, the walk passes it as a folder
/// (`names_a_volume`).
#[cfg(target_os = "windows")]
fn plain(p: &Path) -> PathBuf {
    let owned;
    let mut p = p;
    if let Some(rest) = p.to_str().and_then(|s| s.strip_prefix(r"\??\")) {
        owned = PathBuf::from(format!(r"\\?\{rest}"));
        p = &owned;
    }
    let mut comps = p.components();
    if let Some(Component::Prefix(pre)) = comps.next() {
        if let std::path::Prefix::VerbatimDisk(d) = pre.kind() {
            let mut out = PathBuf::from(format!("{}:\\", d as char));
            for c in comps {
                if !matches!(c, Component::RootDir) {
                    out.push(c);
                }
            }
            return out;
        }
    }
    p.to_path_buf()
}
#[cfg(not(target_os = "windows"))]
fn plain(p: &Path) -> PathBuf {
    p.to_path_buf()
}

/// Whether a link's text names a volume of this machine by its id, as
/// Windows writes a volume mounted at a folder (Disk Management's "mount in
/// an empty NTFS folder", `mountvol`, a junction made to a volume):
/// `\??\Volume{guid}\`, read back as `\\?\Volume{guid}\`, the volume's root
/// and nothing after it. Such a link has the junction's tag, so Rust reports
/// it as a link; but a volume id names a disk of this machine (a share has
/// none), and Windows passes the mount by the folder's own path, so the walk
/// does too (`Disk::mounts_volumes`): a volume's root is never a link, and
/// every name below the mount folder is still walked one by one. A folder
/// inside the volume (`\??\Volume{guid}\a\b`) is not taken: the walk would
/// pass `a` and `b` unlooked-at while Windows follows any link among them
/// (one to a share included), and no root step can name a volume id to walk
/// them, so that text stays refused, as any other `\\?\` form. Mount points
/// made by Disk Management and `mountvol` always name the root. Plain text,
/// so it is tested on every OS.
pub(crate) fn names_a_volume(target: &Path) -> bool {
    let Some(s) = target.to_str() else { return false };
    let Some(rest) = s.strip_prefix(r"\\?\").or_else(|| s.strip_prefix(r"\??\")) else { return false };
    let Some(rest) = rest.get(..7).filter(|p| p.eq_ignore_ascii_case("volume{")).and_then(|_| rest.get(7..)) else {
        return false;
    };
    let Some((guid, tail)) = rest.split_once('}') else { return false };
    let parts: Vec<&str> = guid.split('-').collect();
    let guid_ok = parts.len() == 5
        && [8, 4, 4, 4, 12].iter().zip(&parts).all(|(n, p)| p.len() == *n && p.bytes().all(|b| b.is_ascii_hexdigit()));
    if !guid_ok {
        return false;
    }
    // the root only: a tail would be followed by Windows, not walked here
    tail.is_empty() || tail == "\\"
}

/// Walks the absolute `full`, or with `start` (a folder `full` begins with,
/// which the person chose: a session folder on a share) from there, its own
/// text trusted and nothing above it reached. `refused` judges each path
/// before it is looked up.
pub(crate) fn walk<D: Disk>(
    disk: &mut D,
    full: &Path,
    start: Option<&Path>,
    refused: &dyn Fn(&Path) -> bool,
) -> Result<Found<D::Dir>, Stop> {
    let allowed = |p: &Path| start.is_some_and(|s| p.starts_with(s)) || !refused(p);
    let mut stack: Vec<(PathBuf, D::Dir)> = Vec::new();
    // the bottom of the stack is `start`: a `..` there would leave it
    let mut floor_is_start = false;
    let mut pending = match start {
        Some(s) => {
            let rel = full.strip_prefix(s).map_err(|_| Stop::Remote)?;
            stack.push((s.to_path_buf(), disk.root(s).map_err(Stop::Io)?));
            floor_is_start = true;
            steps(rel)?
        }
        None if full.is_absolute() => steps(full)?,
        None => return Err(gone()),
    };
    pending.reverse();
    let (mut hops, mut taken, mut last_link) = (0usize, 0usize, false);
    while let Some(step) = pending.pop() {
        taken += 1;
        if taken > MAX_STEPS {
            return Err(too_many());
        }
        match step {
            Step::Root(r) => {
                if !allowed(&r) {
                    return Err(Stop::Remote);
                }
                let d = disk.root(&r).map_err(Stop::Io)?;
                stack.clear();
                stack.push((r, d));
                floor_is_start = false;
            }
            Step::Up => {
                if stack.len() > 1 {
                    stack.pop();
                } else if floor_is_start {
                    return Err(Stop::Remote);
                }
                // `/..` is `/`
            }
            Step::Name(n) => {
                let Some((cur, dir)) = stack.last() else { return Err(gone()) };
                let next = cur.join(&n);
                if !allowed(&next) {
                    return Err(Stop::Remote);
                }
                let last = pending.is_empty();
                let kind = match disk.kind(dir, &next, &n).map_err(Stop::Io)? {
                    Kind::Link => {
                        let target = disk.read_link(dir, &next, &n).map_err(Stop::Io)?;
                        if disk.mounts_volumes() && names_a_volume(&target) {
                            // a volume mounted here: a folder of this machine
                            Kind::Dir
                        } else {
                            hops += 1;
                            if hops > MAX_HOPS {
                                return Err(too_many());
                            }
                            last_link |= last;
                            if target.as_os_str().is_empty() {
                                return Err(gone());
                            }
                            let mut more = steps(&target)?;
                            more.reverse();
                            pending.extend(more);
                            continue;
                        }
                    }
                    kind => kind,
                };
                match kind {
                    Kind::Dir if !last => {
                        let d = disk.sub(dir, &next, &n).map_err(Stop::Io)?;
                        stack.push((next, d));
                    }
                    kind if last => {
                        let (_, dir) = stack.pop().ok_or_else(gone)?;
                        return Ok(Found { path: next, dir, name: Some(n), kind, last_link });
                    }
                    // a file, nothing, or a device with more names after it
                    _ => return Err(gone()),
                }
            }
        }
    }
    let (path, dir) = stack.pop().ok_or_else(gone)?;
    Ok(Found { path, dir, name: None, kind: Kind::Dir, last_link })
}

/// The handle a real walk holds for a folder: an open folder on macOS, the
/// path itself elsewhere.
#[cfg(target_os = "macos")]
pub(crate) type RealDir = crate::nofollow::imp::Dir;
#[cfg(not(target_os = "macos"))]
pub(crate) type RealDir = ();

/// The disk itself.
pub(crate) struct Real;

#[cfg(target_os = "macos")]
impl Disk for Real {
    type Dir = RealDir;
    fn root(&mut self, path: &Path) -> io::Result<RealDir> {
        RealDir::open_following(path)
    }
    fn kind(&mut self, dir: &RealDir, _: &Path, name: &OsStr) -> io::Result<Kind> {
        use crate::nofollow::Kind as K;
        match dir.lstat(name) {
            Ok(st) => Ok(match crate::nofollow::imp::kind(&st) {
                K::File => Kind::File,
                K::Dir => Kind::Dir,
                K::Link => Kind::Link,
                K::Other => Kind::Other,
            }),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Kind::Missing),
            Err(e) => Err(e),
        }
    }
    fn read_link(&mut self, dir: &RealDir, _: &Path, name: &OsStr) -> io::Result<PathBuf> {
        dir.read_link(name)
    }
    fn sub(&mut self, dir: &RealDir, _: &Path, name: &OsStr) -> io::Result<RealDir> {
        dir.sub(name)
    }
    fn real_folder(&mut self, path: &Path) -> io::Result<PathBuf> {
        real_folder(path)
    }
}

#[cfg(not(target_os = "macos"))]
impl Disk for Real {
    type Dir = RealDir;
    fn root(&mut self, _: &Path) -> io::Result<RealDir> {
        Ok(())
    }
    fn kind(&mut self, _: &RealDir, path: &Path, _: &OsStr) -> io::Result<Kind> {
        // a symlink, a junction and a volume mounted at a folder are all
        // links here (a name surrogate); the walk tells the mount by its
        // text (`names_a_volume`)
        match std::fs::symlink_metadata(path) {
            Ok(m) => {
                let t = m.file_type();
                Ok(if t.is_symlink() {
                    Kind::Link
                } else if t.is_dir() {
                    Kind::Dir
                } else if t.is_file() {
                    Kind::File
                } else {
                    Kind::Other
                })
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Kind::Missing),
            Err(e) => Err(e),
        }
    }
    fn read_link(&mut self, _: &RealDir, path: &Path, _: &OsStr) -> io::Result<PathBuf> {
        std::fs::read_link(path)
    }
    fn sub(&mut self, _: &RealDir, _: &Path, _: &OsStr) -> io::Result<RealDir> {
        Ok(())
    }
    /// `canonicalize`'s `\\?\C:\x` as the walk spells a drive path (`plain`;
    /// a share stays `\\?\UNC\…`, which is off this machine by its text)
    fn real_folder(&mut self, path: &Path) -> io::Result<PathBuf> {
        real_folder(path).map(|p| plain(&p))
    }
}

/// Opens the regular file a real walk found, never through a link: on macOS
/// by its folder's handle with `O_NOFOLLOW` (and `O_NONBLOCK`, so a FIFO
/// swapped in since can't block the open; the caller checks the handle is a
/// regular file), elsewhere by the path just walked.
pub(crate) fn open(found: &Found<RealDir>) -> io::Result<std::fs::File> {
    let Some(name) = found.name.as_deref() else { return Err(io::Error::from_raw_os_error(2)) };
    #[cfg(target_os = "macos")]
    {
        found.dir.open_file(name, libc::O_RDONLY | libc::O_NONBLOCK, 0)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = name;
        std::fs::File::open(&found.path)
    }
}

/// The real path of what a real walk found. macOS: its folder's path from
/// the handle (`F_GETPATH`, no lookup by name) and its name as the disk
/// stores it (`Dir::name_on_disk`, the case `realpath` gives); elsewhere
/// `canonicalize` of the path just walked (of its folder for a missing name).
pub(crate) fn real_path(found: &Found<RealDir>) -> io::Result<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let dir = found.dir.path()?;
        Ok(match &found.name {
            Some(n) if found.kind == Kind::Missing => dir.join(n),
            // the name as the disk stores it, as `realpath` gives it (an
            // agent's `src/app.ts` is the explorer's `src/App.ts`); the
            // name as asked when it went away since
            Some(n) => dir.join(found.dir.name_on_disk(n).unwrap_or_else(|_| n.clone())),
            None => dir,
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        match (&found.name, found.kind) {
            (Some(n), Kind::Missing) => {
                let parent = found.path.parent().ok_or_else(|| io::Error::from_raw_os_error(2))?;
                Ok(std::fs::canonicalize(parent)?.join(n))
            }
            _ => std::fs::canonicalize(&found.path),
        }
    }
}

/// A folder the person chose (a session's folder), as `real_path` spells
/// real paths: macOS from its open handle, elsewhere `canonicalize`.
pub(crate) fn real_folder(path: &Path) -> io::Result<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        RealDir::open_following(path)?.path()
    }
    #[cfg(not(target_os = "macos"))]
    {
        std::fs::canonicalize(path)
    }
}

/// A disk that writes down every path asked about, for tests that must show
/// a place was never looked up.
#[cfg(test)]
pub(crate) struct Recording<D> {
    pub inner: D,
    pub seen: Vec<PathBuf>,
    /// the folders whose real folder was asked for (in `seen` too)
    pub reals: Vec<PathBuf>,
}

#[cfg(test)]
impl<D: Disk> Recording<D> {
    pub(crate) fn new(inner: D) -> Self {
        Recording { inner, seen: Vec::new(), reals: Vec::new() }
    }
    /// whether any path asked about is `p` or inside it
    pub(crate) fn asked_under(&self, p: &str) -> bool {
        self.seen.iter().any(|s| s.starts_with(p))
    }
}

#[cfg(test)]
impl<D: Disk> Disk for Recording<D> {
    type Dir = D::Dir;
    fn root(&mut self, path: &Path) -> io::Result<D::Dir> {
        self.seen.push(path.to_path_buf());
        self.inner.root(path)
    }
    fn kind(&mut self, dir: &D::Dir, path: &Path, name: &OsStr) -> io::Result<Kind> {
        self.seen.push(path.to_path_buf());
        self.inner.kind(dir, path, name)
    }
    fn read_link(&mut self, dir: &D::Dir, path: &Path, name: &OsStr) -> io::Result<PathBuf> {
        self.seen.push(path.to_path_buf());
        self.inner.read_link(dir, path, name)
    }
    fn sub(&mut self, dir: &D::Dir, path: &Path, name: &OsStr) -> io::Result<D::Dir> {
        self.seen.push(path.to_path_buf());
        self.inner.sub(dir, path, name)
    }
    fn real_folder(&mut self, path: &Path) -> io::Result<PathBuf> {
        self.seen.push(path.to_path_buf());
        self.reals.push(path.to_path_buf());
        self.inner.real_folder(path)
    }
    fn mounts_volumes(&self) -> bool {
        self.inner.mounts_volumes()
    }
}

/// A disk in memory: folders, files and links by full path (`/` is there).
#[cfg(test)]
#[derive(Default)]
pub(crate) struct Fake {
    entries: std::collections::HashMap<PathBuf, FakeEntry>,
    /// a Windows disk: a link to `\\?\Volume{…}\` is a mounted volume
    windows: bool,
}

#[cfg(test)]
enum FakeEntry {
    Dir,
    File,
    Link(PathBuf),
}

#[cfg(test)]
impl Fake {
    pub(crate) fn dir(mut self, p: &str) -> Self {
        self.entries.insert(PathBuf::from(p), FakeEntry::Dir);
        self
    }
    pub(crate) fn file(mut self, p: &str) -> Self {
        self.entries.insert(PathBuf::from(p), FakeEntry::File);
        self
    }
    pub(crate) fn link(mut self, p: &str, to: &str) -> Self {
        self.entries.insert(PathBuf::from(p), FakeEntry::Link(PathBuf::from(to)));
        self
    }
    /// links to a volume by its id are mounts, as on Windows
    pub(crate) fn windows(mut self) -> Self {
        self.windows = true;
        self
    }
}

#[cfg(test)]
impl Disk for Fake {
    type Dir = PathBuf;
    fn root(&mut self, path: &Path) -> io::Result<PathBuf> {
        match self.entries.get(path) {
            Some(FakeEntry::Dir) => Ok(path.to_path_buf()),
            _ if path.parent().is_none() => Ok(path.to_path_buf()),
            _ => Err(io::Error::from_raw_os_error(2)),
        }
    }
    fn kind(&mut self, _: &PathBuf, path: &Path, _: &OsStr) -> io::Result<Kind> {
        Ok(match self.entries.get(path) {
            Some(FakeEntry::Dir) => Kind::Dir,
            Some(FakeEntry::File) => Kind::File,
            Some(FakeEntry::Link(_)) => Kind::Link,
            None => Kind::Missing,
        })
    }
    fn read_link(&mut self, _: &PathBuf, path: &Path, _: &OsStr) -> io::Result<PathBuf> {
        match self.entries.get(path) {
            Some(FakeEntry::Link(t)) => Ok(t.clone()),
            _ => Err(io::Error::from_raw_os_error(22)),
        }
    }
    fn sub(&mut self, _: &PathBuf, path: &Path, _: &OsStr) -> io::Result<PathBuf> {
        Ok(path.to_path_buf())
    }
    fn mounts_volumes(&self) -> bool {
        self.windows
    }
    /// every link on `path` replaced by its target, one name at a time (no
    /// `..` in the fake's targets)
    fn real_folder(&mut self, path: &Path) -> io::Result<PathBuf> {
        let mut out = PathBuf::new();
        for c in path.components() {
            out.push(c);
            let mut hops = 0;
            while let Some(FakeEntry::Link(t)) = self.entries.get(&out) {
                hops += 1;
                if hops > MAX_HOPS {
                    return Err(io::Error::other("too many links"));
                }
                let t = t.clone();
                out = if t.is_absolute() { t } else { out.parent().unwrap_or(Path::new("/")).join(t) };
            }
        }
        match self.entries.get(&out) {
            Some(FakeEntry::Dir) => Ok(out),
            _ => Err(io::Error::from_raw_os_error(2)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deep_link::Machine;

    #[cfg(unix)]
    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("rv-linkwalk-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[cfg(unix)]
    fn walk_rec(disk: &mut Recording<Real>, p: &Path, machine: &Machine) -> Result<Found<RealDir>, Stop> {
        walk(disk, p, None, &|q| machine.off(&q.to_string_lossy()))
    }

    /// A link to another machine, anywhere on the way (the file itself, a
    /// folder before it, a folder before a `..`, the end of a chain, a
    /// relative target that climbs there), is refused before that machine's
    /// path is asked about: every lookup the walk makes is written down and
    /// none is under `/net`, `/home` or a mounted share.
    #[cfg(unix)]
    #[test]
    fn a_link_to_another_machine_is_refused_before_its_target_is_looked_up() {
        let base = temp("remote");
        let w = base.join("w");
        std::fs::create_dir_all(w.join("sub")).unwrap();
        std::fs::write(w.join("sub/x.csv"), "x").unwrap();
        let ln = |to: &str, at: &str| std::os::unix::fs::symlink(to, w.join(at)).unwrap();
        ln("/net/evil.example/share/x.csv", "file.csv");
        ln("/net/evil.example/share", "share");
        ln("/System/Volumes/Data/net/evil.example/s", "long");
        ln("/home/someone", "home");
        ln("/Volumes/nas/proj", "nas");
        ln(&format!("{}net/evil.example", "../".repeat(30)), "climb");
        ln("hop2", "hop1");
        ln("/net/evil.example/x", "hop2");
        // a link to a folder on the share: refused as a whole
        let machine = Machine::with(&["/Volumes/nas", "/System/Volumes/Data/home"], &["nas"]);
        for (path, under) in [
            ("file.csv", "/net"),
            ("share/x.csv", "/net"),
            ("share/../sub/x.csv", "/net"),
            ("long/x.csv", "/System/Volumes/Data/net"),
            ("home/x.csv", "/home"),
            ("nas/x.csv", "/Volumes/nas"),
            ("climb/x.csv", "/net"),
            ("hop1", "/net"),
        ] {
            let mut disk = Recording::new(Real);
            let got = walk_rec(&mut disk, &w.join(path), &machine);
            assert!(matches!(got, Err(Stop::Remote)), "{path}");
            assert!(!disk.asked_under(under), "{path}: {:?}", disk.seen);
            // the link itself was read (its text), nothing past it
            assert!(disk.asked_under(&std::fs::canonicalize(&w).unwrap().to_string_lossy()), "{path}");
        }
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// Links that stay on this machine are resolved where the disk takes
    /// them: a relative one from its own folder, `..` after a link from the
    /// real folder, a chain, and the result matches `canonicalize`.
    #[cfg(unix)]
    #[test]
    fn local_links_resolve_as_the_disk_does() {
        let base = temp("local");
        let w = base.join("w");
        std::fs::create_dir_all(w.join("sub/deep")).unwrap();
        std::fs::write(w.join("x.txt"), "top").unwrap();
        std::fs::write(w.join("sub/x.txt"), "sub").unwrap();
        std::os::unix::fs::symlink(w.join("sub/deep"), w.join("abs")).unwrap();
        std::os::unix::fs::symlink("sub/deep", w.join("rel")).unwrap();
        std::os::unix::fs::symlink("rel", w.join("chain")).unwrap();
        std::os::unix::fs::symlink("x.txt", w.join("leaf")).unwrap();
        let machine = Machine::networked();
        for (path, want) in [
            ("abs/../x.txt", "sub/x.txt"),
            ("rel/../x.txt", "sub/x.txt"),
            ("chain/../x.txt", "sub/x.txt"),
            ("sub/../x.txt", "x.txt"),
            ("leaf", "x.txt"),
        ] {
            let mut disk = Recording::new(Real);
            let found = walk_rec(&mut disk, &w.join(path), &machine).unwrap_or_else(|e| panic!("{path}: {e:?}"));
            assert_eq!(found.kind, Kind::File, "{path}");
            assert_eq!(
                std::fs::canonicalize(&found.path).unwrap(),
                std::fs::canonicalize(w.join(want)).unwrap(),
                "{path}"
            );
            assert_eq!(real_path(&found).unwrap(), std::fs::canonicalize(w.join(want)).unwrap(), "{path}");
            assert_eq!(found.last_link, path == "leaf", "{path}");
            assert_eq!(std::io::read_to_string(open(&found).unwrap()).unwrap(), if want == "x.txt" { "top" } else { "sub" });
        }
        // a missing last name is found as missing, in its real folder
        let found = walk_rec(&mut Recording::new(Real), &w.join("rel/new.txt"), &machine).unwrap();
        assert_eq!(found.kind, Kind::Missing);
        assert_eq!(real_path(&found).unwrap(), std::fs::canonicalize(w.join("sub/deep")).unwrap().join("new.txt"));
        // a missing folder on the way, a link loop
        assert!(matches!(walk_rec(&mut Recording::new(Real), &w.join("nope/../x.txt"), &machine), Err(Stop::Io(_))));
        std::os::unix::fs::symlink("loop2", w.join("loop1")).unwrap();
        std::os::unix::fs::symlink("loop1", w.join("loop2")).unwrap();
        assert!(matches!(walk_rec(&mut Recording::new(Real), &w.join("loop1"), &machine), Err(Stop::Io(_))));
        assert_eq!(real_folder(&w).unwrap(), std::fs::canonicalize(&w).unwrap());
        // a name spelled in another case on a case-insensitive disk: the real
        // path has the disk's case, as `realpath` gives it (the explorer's
        // tab, not a second one), for a file, a folder on the way and a link
        if w.join("X.TXT").exists() {
            for path in ["X.TXT", "SUB/X.txt", "Sub/Deep/../x.TXT", "LEAF"] {
                let found = walk_rec(&mut Recording::new(Real), &w.join(path), &machine).unwrap_or_else(|e| panic!("{path}: {e:?}"));
                assert_eq!(real_path(&found).unwrap(), std::fs::canonicalize(w.join(path)).unwrap(), "{path}");
            }
            let found = walk_rec(&mut Recording::new(Real), &w.join("LEAF"), &machine).unwrap();
            assert!(found.last_link);
            assert!(real_path(&found).unwrap().ends_with("w/x.txt"));
        }
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// Windows' spelling of a volume mounted at a folder (`mountvol`, Disk
    /// Management) is told from every other link text: only a volume id
    /// naming the volume's root, nothing after it.
    #[test]
    fn a_volume_by_its_id_is_told_from_other_link_targets() {
        let g = "0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9";
        for yes in [
            format!(r"\\?\Volume{{{g}}}\"),
            format!(r"\??\Volume{{{g}}}\"),
            format!(r"\\?\Volume{{{g}}}"),
            format!(r"\\?\volume{{{}}}\", g.to_uppercase()),
        ] {
            assert!(names_a_volume(Path::new(&yes)), "{yes}");
        }
        for no in [
            r"\\?\C:\mnt".to_string(),
            r"\??\C:\mnt".into(),
            r"C:\mnt".into(),
            r"\\?\UNC\evil.example\share".into(),
            r"\??\UNC\evil.example\share".into(),
            r"\\evil.example\share".into(),
            r"\\.\Volume{0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9}\".into(),
            r"\\?\GLOBALROOT\Device\Mup\evil.example\s".into(),
            r"\\?\Volume{1}\".into(),
            r"\\?\Volume{evil.example}\".into(),
            format!(r"\\?\Volume{{{g}}}x"),
            // a folder inside the volume: Windows would follow a link in
            // `proj` or `sub` (to a share) that this walk never looks at
            format!(r"\??\Volume{{{g}}}\proj\sub\"),
            format!(r"\\?\Volume{{{g}}}\proj"),
            format!(r"\\?\Volume{{{g}}}\\"),
            format!(r"\\?\Volume{{{g}}}\..\..\UNC\evil.example\s"),
            format!(r"\\?\Volume{{{g}}}\a\.\b"),
            format!(r"\\?\Volume{{{g}}}\a\\b"),
            format!(r"\\?\Volume{{{g}}}\a:s"),
            "/net/evil.example".into(),
            "Volume".into(),
        ] {
            assert!(!names_a_volume(Path::new(&no)), "{no}");
        }
    }

    /// A volume mounted at a folder (Windows: a link to `\\?\Volume{…}\`) is
    /// a folder of this machine: the walk passes it by its own path, as
    /// Windows does, and finds what is under it (a file the editor, a viewer,
    /// a chat link or a visual's data opens). Before, its text was refused as
    /// another computer's. A `..` out of a volume is still a link, and a disk
    /// that isn't Windows' never takes the text as a mount. (Paths spelled
    /// from `/`; Windows' drive spelling is in the test below.)
    #[cfg(not(target_os = "windows"))]
    #[test]
    fn a_volume_mounted_at_a_folder_is_walked_through() {
        let g = r"\\?\Volume{0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9}\";
        let machine = Machine::with(&[], &[]);
        let refused = |q: &Path| machine.off(&q.to_string_lossy());
        let disk = || {
            Recording::new(
                Fake::default()
                    .windows()
                    .dir("/mnt")
                    .link("/mnt/data", g)
                    .dir("/mnt/data/proj")
                    .file("/mnt/data/proj/x.csv")
                    .link("/mnt/data/proj/back", "/mnt/data/proj/x.csv"),
            )
        };
        let found = walk(&mut disk(), Path::new("/mnt/data/proj/x.csv"), None, &refused).unwrap();
        assert_eq!((found.path, found.kind, found.last_link), (PathBuf::from("/mnt/data/proj/x.csv"), Kind::File, false));
        let found = walk(&mut disk(), Path::new("/mnt/data"), None, &refused).unwrap();
        assert_eq!((found.path, found.kind, found.last_link), (PathBuf::from("/mnt/data"), Kind::Dir, false));
        let found = walk(&mut disk(), Path::new("/mnt/data/proj/back"), None, &refused).unwrap();
        assert_eq!((found.path, found.kind, found.last_link), (PathBuf::from("/mnt/data/proj/x.csv"), Kind::File, true));
        // the same text on a disk that isn't Windows' is a name, not a mount
        let mut plain = Fake::default().dir("/mnt").link("/mnt/data", g).dir("/mnt/data/proj").file("/mnt/data/proj/x.csv");
        assert!(walk(&mut plain, Path::new("/mnt/data/proj/x.csv"), None, &refused).is_err());
        // a volume text with a `..` is a link like any other
        let bad = format!(r"{g}..\..\x");
        let mut d = Recording::new(Fake::default().windows().dir("/mnt").link("/mnt/data", &bad).file("/mnt/data/x.csv"));
        assert!(walk(&mut d, Path::new("/mnt/data/x.csv"), None, &refused).is_err());
        // a folder inside a volume (`\??\Volume{…}\Users\me\s`) is not a
        // mount: Windows would follow a link in the tail (`s` to a share)
        // that this walk never looks at, so nothing under it is asked for
        let tail = format!(r"{g}Users\me\s");
        let mut d = Recording::new(Fake::default().windows().dir("/mnt").link("/mnt/data", &tail).file("/mnt/data/x.csv"));
        assert!(walk(&mut d, Path::new("/mnt/data/x.csv"), None, &refused).is_err());
        assert!(!d.asked_under("/mnt/data/x.csv"), "{:?}", d.seen);
    }

    /// A walk from a session folder on a share asks nothing above it: a `..`
    /// out of it is refused, a link inside it to another host too.
    #[test]
    fn a_walk_from_a_share_never_climbs_out() {
        let machine = Machine::with(&[], &[]);
        let root = Path::new("/net/fileserver/proj");
        let disk = || {
            Recording::new(
                Fake::default()
                    .dir("/net/fileserver/proj")
                    .dir("/net/fileserver/proj/sub")
                    .file("/net/fileserver/proj/x.txt")
                    .link("/net/fileserver/proj/out", "/net/evil.example/x"),
            )
        };
        let refused = |q: &Path| machine.off(&q.to_string_lossy());
        for ok in ["x.txt", "sub/../x.txt"] {
            let mut d = disk();
            let found = walk(&mut d, &root.join(ok), Some(root), &refused).unwrap();
            assert_eq!(found.path, root.join("x.txt"), "{ok}");
        }
        for bad in ["../proj/x.txt", "../../attacker.example/../fileserver/proj/x.txt", "out"] {
            let mut d = disk();
            assert!(matches!(walk(&mut d, &root.join(bad), Some(root), &refused), Err(Stop::Remote)), "{bad}");
            assert!(!d.asked_under("/net/evil.example") && !d.asked_under("/net/attacker.example"), "{bad}: {:?}", d.seen);
            // the share folder, and `/` where an absolute link starts over
            assert!(d.seen.iter().all(|p| p.starts_with(root) || p == Path::new("/")), "{bad}: {:?}", d.seen);
        }
    }

    /// Windows' spellings of a link's target: a junction's `\??\C:\x` and a
    /// symlink's `\\?\C:\x` are the drive path, a share in any spelling is
    /// refused by its text.
    #[cfg(target_os = "windows")]
    #[test]
    fn windows_link_targets_are_judged_by_their_plain_spelling() {
        assert_eq!(plain(Path::new(r"\??\C:\Users\me")), PathBuf::from(r"C:\Users\me"));
        assert_eq!(plain(Path::new(r"\\?\C:\Users\me")), PathBuf::from(r"C:\Users\me"));
        let machine = Machine::with(&[], &[]);
        let refused = |q: &Path| machine.off(&q.to_string_lossy());
        for target in [r"\\evil.example\share\x", r"\\?\UNC\evil.example\share\x", r"\??\UNC\evil.example\s\x", r"\x"] {
            let mut d = Recording::new(Fake::default().dir(r"C:\w").link(r"C:\w\l", target));
            assert!(matches!(walk(&mut d, Path::new(r"C:\w\l\x.csv"), None, &refused), Err(Stop::Remote)), "{target}");
            assert!(!d.seen.iter().any(|p| p.to_string_lossy().contains("evil")), "{target}");
        }
        let mut d = Recording::new(Fake::default().dir(r"C:\w").dir(r"D:\real").file(r"D:\real\x.csv").link(r"C:\w\l", r"\??\D:\real"));
        assert_eq!(walk(&mut d, Path::new(r"C:\w\l\x.csv"), None, &refused).unwrap().path, PathBuf::from(r"D:\real\x.csv"));
        // a volume mounted at a folder: its own path, as Windows walks it
        for vol in [r"\\?\Volume{0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9}\", r"\??\Volume{0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9}\"] {
            let mut d = Recording::new(Fake::default().windows().dir(r"C:\mnt").link(r"C:\mnt\data", vol).file(r"C:\mnt\data\x.csv"));
            assert_eq!(walk(&mut d, Path::new(r"C:\mnt\data\x.csv"), None, &refused).unwrap().path, PathBuf::from(r"C:\mnt\data\x.csv"), "{vol}");
        }
        // a folder inside a volume: refused by its text, nothing under it asked
        let vol = r"\??\Volume{0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9}\Users\me\s";
        let mut d = Recording::new(Fake::default().windows().dir(r"C:\mnt").link(r"C:\mnt\data", vol).file(r"C:\mnt\data\x.csv"));
        assert!(matches!(walk(&mut d, Path::new(r"C:\mnt\data\x.csv"), None, &refused), Err(Stop::Remote)));
        assert!(!d.asked_under(r"C:\mnt\data\x.csv"), "{:?}", d.seen);
    }
}
