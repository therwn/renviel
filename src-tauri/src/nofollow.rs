//! Deletes, mode changes and saves inside a folder an agent can write, that
//! resolve no link on the way. Codex's
//! workspace-write sandbox denies writes outside the folder, but lets the
//! agent create links there that point outside it and swap a folder on the
//! way for one (checked with codex 0.155.1's own `codex sandbox -P
//! :workspace`). Renviel runs unconfined, so a path it checked and then used
//! again by name could be redirected in between. So these walk from the top
//! of the real folder's path (`/`, `C:\`, `\\server\share\`) one folder at a
//! time by handle, never passing a link ([`Walk`]), and act on (or read when
//! it was made: [`made_under`]) the last entry relative to its parent's
//! handle. On Windows the walk starts at the real folder itself when the
//! handle opened on it proves its path (`Walk::root`), so a volume mounted at
//! a folder on that path is passed; below it such a mount is refused like a
//! junction (they share the reparse tag), and the files a turn made on it
//! stay after undo.
//!
//! - macOS: `openat` with `O_NOFOLLOW` per component, then `unlinkat` /
//!   `fchmodat(AT_SYMLINK_NOFOLLOW)` / `renameat` by the parent's handle;
//! - Windows (since 2026-12-02, typechecked, not run on Windows): `NtOpenFile`
//!   relative to the parent's handle with `FILE_OPEN_REPARSE_POINT` (and
//!   `OBJ_DONT_REPARSE` where the system takes it), a folder that is a link
//!   (a reparse point whose tag is a name surrogate: symlink, junction,
//!   volume mount point) is refused, and a file is deleted through its own handle
//!   (`FileDispositionInfoEx`), so the entry checked is the entry deleted.
//!   Editor saves (`replace_in`) still re-check the path there, which narrows
//!   the window but cannot close it.
//!
//! `link_walk` walks agent-named paths and the editor's reads with the same
//! macOS folder handles (`imp::Dir`: `read_link`, `path`, `open_following`
//! for a start folder).
//!
//! `root` is a canonical path (no link in it): the caller resolved and
//! checked it (`checkpoint::real_root`, `main::write_file`). The one
//! exception is a folder on a volume where canonicalize fails
//! (`checkpoint::pick_root`): no final path proves it, so the walk goes along
//! the path as it is from the top and still refuses any link on it. `rel`
//! holds plain components only.

use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};

/// What stands at a path (never following a link).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    File,
    Dir,
    Link,
    Other,
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, "not a plain relative path")
}

/// `rel` split into its parent's components and its own name.
fn split(rel: &Path) -> io::Result<(Vec<&OsStr>, &OsStr)> {
    use std::path::Component;
    let mut parts = Vec::new();
    for c in rel.components() {
        match c {
            Component::Normal(n) => parts.push(n),
            _ => return Err(invalid()),
        }
    }
    let name = parts.pop().ok_or_else(invalid)?;
    Ok((parts, name))
}

/// An absolute path split into where a walk starts (its prefix and root:
/// `/`, `C:\`, `\\server\share\`, `\\?\Volume{…}\`) and the folder names
/// below it. A relative path, a drive-relative `C:x`, `.` or `..` is refused.
fn top_split(abs: &Path) -> io::Result<(PathBuf, Vec<&OsStr>)> {
    use std::path::Component;
    let mut start = PathBuf::new();
    let mut names = Vec::new();
    let mut rooted = false;
    for c in abs.components() {
        match c {
            Component::Prefix(p) if !rooted && start.as_os_str().is_empty() => start.push(p.as_os_str()),
            Component::RootDir if !rooted => {
                start.push(c.as_os_str());
                rooted = true;
            }
            Component::Normal(n) if rooted => names.push(n),
            _ => return Err(invalid()),
        }
    }
    if rooted {
        Ok((start, names))
    } else {
        Err(invalid())
    }
}

/// `\` alone is the root of the current drive, whichever that is.
#[cfg(windows)]
fn has_drive(start: &Path) -> bool {
    matches!(start.components().next(), Some(std::path::Component::Prefix(_)))
}

/// What stands at an entry, read through its parent's handle: its kind and
/// when it was made, in Unix seconds (the inode change time on macOS, the
/// creation time on Windows; None when the file system keeps none).
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Stat {
    pub kind: Kind,
    pub made: Option<i64>,
}

/// Folders opened by handle, one name at a time. The OS's own
/// (`imp::Os`) and, in tests, a model one with swaps (`tests::Model`).
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
pub(crate) trait Walk {
    type Dir;
    /// The folder `root` itself, opened by its path and proven to be the
    /// folder that path names (Windows: the open handle's final path is
    /// `root`, so a volume mounted at a folder on `root`'s path is passed).
    /// None: the walk goes from the top of the path instead, passing no link.
    fn root(&self, _root: &Path) -> Option<Self::Dir> {
        None
    }
    /// The folder a walk starts from (`top_split`'s start).
    fn top(&self, start: &Path) -> io::Result<Self::Dir>;
    /// The folder `name` directly inside `d`; a link (or anything but a
    /// folder) there is an error, never followed.
    fn sub(&self, d: &Self::Dir, name: &OsStr) -> io::Result<Self::Dir>;
    /// Removes the entry `name` of `d` unless it is a folder (Ok(false), also
    /// when nothing is there); a link goes as the link itself.
    fn remove(&self, d: &Self::Dir, name: &OsStr) -> io::Result<bool>;
    /// What stands at `name` in `d` (a link is read as itself).
    fn stat(&self, d: &Self::Dir, name: &OsStr) -> io::Result<Stat>;
}

/// The folder holding `rel` under `root`, opened by `w` (from `root` itself
/// when `w` can prove it, else from the top of `root`'s path), and `rel`'s
/// name. Below `root` no link is ever passed.
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
fn parent_in<'a, W: Walk>(w: &W, root: &Path, rel: &'a Path) -> io::Result<(W::Dir, &'a OsStr)> {
    let (parents, name) = split(rel)?;
    let mut d = match w.root(root) {
        Some(d) => d,
        None => {
            let (start, names) = top_split(root)?;
            let mut d = w.top(&start)?;
            for n in names {
                d = w.sub(&d, n)?;
            }
            d
        }
    };
    for n in parents {
        d = w.sub(&d, n)?;
    }
    Ok((d, name))
}

/// `remove_under` with the walk `w`.
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
fn remove_in<W: Walk>(w: &W, root: &Path, rel: &Path) -> io::Result<bool> {
    let Ok((d, name)) = parent_in(w, root, rel) else { return Ok(false) };
    w.remove(&d, name)
}

/// `made_under` with the walk `w`.
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
fn made_in<W: Walk>(w: &W, root: &Path, rel: &Path) -> Option<i64> {
    let (d, name) = parent_in(w, root, rel).ok()?;
    let st = w.stat(&d, name).ok()?;
    if st.kind == Kind::Dir {
        None
    } else {
        st.made
    }
}

/// A Windows FILETIME (100 ns steps since 1601-01-01) in Unix seconds; None
/// for 0, which a file system without the time reports.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn filetime_secs(ft: u64) -> Option<i64> {
    const UNIX_EPOCH_AS_FILETIME_SECS: i64 = 11_644_473_600;
    (ft != 0).then(|| (ft / 10_000_000) as i64 - UNIX_EPOCH_AS_FILETIME_SECS)
}

/// The final path Windows gives an open folder (`\\?\C:\x`) names `root`
/// (`C:\x`, as `crate::plain_path` spells a canonical path). Exact: a
/// mismatch only sends the walk the long way, from the top.
#[cfg(any(windows, test))]
fn same_folder(final_path: &str, root: &Path) -> bool {
    let plain = crate::strip_verbatim(final_path).unwrap_or_else(|| final_path.to_string());
    root.to_str() == Some(plain.as_str())
}

#[cfg(target_os = "macos")]
pub(crate) mod imp {
    use super::Kind;
    use std::ffi::{CString, OsStr, OsString};
    use std::fs::File;
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::ffi::{OsStrExt, OsStringExt};
    use std::path::{Path, PathBuf};

    fn cstr(name: &OsStr) -> io::Result<CString> {
        CString::new(name.as_bytes()).map_err(|_| super::invalid())
    }

    fn check(r: libc::c_int) -> io::Result<libc::c_int> {
        if r < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(r)
        }
    }

    /// An open folder: every operation names an entry directly inside it.
    pub struct Dir(OwnedFd);

    impl Dir {
        fn at(fd: libc::c_int, name: &CString) -> io::Result<Dir> {
            let flags = libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
            // SAFETY: a valid fd (or AT_FDCWD) and a NUL-terminated name
            let r = unsafe { libc::openat(fd, name.as_ptr(), flags | libc::O_RDONLY) };
            // a folder one may pass through but not list
            let r = if r < 0 && io::Error::last_os_error().raw_os_error() == Some(libc::EACCES) {
                // SAFETY: as above
                unsafe { libc::openat(fd, name.as_ptr(), flags | libc::O_SEARCH) }
            } else {
                r
            };
            // SAFETY: a fresh descriptor this Dir now owns
            Ok(Dir(unsafe { OwnedFd::from_raw_fd(check(r)?) }))
        }

        /// The folder at `abs` as the caller named it, links followed: a
        /// starting point the person chose (`link_walk::Disk::root`), never
        /// text an agent wrote.
        pub fn open_following(abs: &Path) -> io::Result<Dir> {
            if !abs.is_absolute() {
                return Err(super::invalid());
            }
            let p = cstr(abs.as_os_str())?;
            let flags = libc::O_DIRECTORY | libc::O_CLOEXEC;
            // SAFETY: a NUL-terminated absolute path
            let r = unsafe { libc::open(p.as_ptr(), flags | libc::O_RDONLY) };
            let r = if r < 0 && io::Error::last_os_error().raw_os_error() == Some(libc::EACCES) {
                // SAFETY: as above
                unsafe { libc::open(p.as_ptr(), flags | libc::O_SEARCH) }
            } else {
                r
            };
            // SAFETY: a fresh descriptor this Dir now owns
            Ok(Dir(unsafe { OwnedFd::from_raw_fd(check(r)?) }))
        }

        /// The text of the link `name` in this folder (`readlinkat`: read,
        /// never looked up).
        pub fn read_link(&self, name: &OsStr) -> io::Result<PathBuf> {
            let n = cstr(name)?;
            let mut buf = vec![0u8; libc::PATH_MAX as usize + 1];
            // SAFETY: valid fd and name, a buffer of buf.len() bytes
            let len = unsafe { libc::readlinkat(self.0.as_raw_fd(), n.as_ptr(), buf.as_mut_ptr().cast(), buf.len()) };
            if len < 0 {
                return Err(io::Error::last_os_error());
            }
            buf.truncate(len as usize);
            Ok(PathBuf::from(OsString::from_vec(buf)))
        }

        /// This folder's real path, from its handle (`F_GETPATH`: no lookup
        /// by name, so nothing swapped in since can redirect it).
        pub fn path(&self) -> io::Result<PathBuf> {
            let mut buf = vec![0u8; libc::PATH_MAX as usize];
            // SAFETY: F_GETPATH writes at most PATH_MAX bytes, NUL-terminated
            check(unsafe { libc::fcntl(self.0.as_raw_fd(), libc::F_GETPATH, buf.as_mut_ptr()) })?;
            let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
            buf.truncate(end);
            Ok(PathBuf::from(OsString::from_vec(buf)))
        }

        /// The name of the entry `name` in this folder as the disk stores it
        /// (`getattrlistat` of `ATTR_CMN_NAME`, never following it): on a
        /// case-insensitive volume `readme.md` names `README.md`, and that
        /// is the name `realpath` gives. Nothing is opened, so a file one
        /// may not read and a device have theirs too.
        pub fn name_on_disk(&self, name: &OsStr) -> io::Result<OsString> {
            let n = cstr(name)?;
            // SAFETY: zeroed is a valid attrlist, filled in below
            let mut al: libc::attrlist = unsafe { std::mem::zeroed() };
            al.bitmapcount = libc::ATTR_BIT_MAP_COUNT;
            al.commonattr = libc::ATTR_CMN_NAME;
            // u32 length, attrreference_t, then the name (at most 255
            // characters, 3 bytes each in UTF-8) and its NUL
            let mut buf = vec![0u8; 4 + 8 + 1024];
            // SAFETY: valid fd and name, an attrlist and a buffer of buf.len() bytes
            check(unsafe {
                libc::getattrlistat(
                    self.0.as_raw_fd(),
                    n.as_ptr(),
                    (&mut al as *mut libc::attrlist).cast(),
                    buf.as_mut_ptr().cast(),
                    buf.len(),
                    libc::FSOPT_NOFOLLOW as libc::c_ulong,
                )
            })?;
            let int = |at: usize| buf.get(at..at + 4).map(|b| u32::from_ne_bytes([b[0], b[1], b[2], b[3]]));
            let (Some(off), Some(len)) = (int(4), int(8)) else { return Err(super::invalid()) };
            // the offset counts from the attrreference_t itself
            let start = usize::try_from(off as i32).ok().and_then(|o| o.checked_add(4)).ok_or_else(super::invalid)?;
            let got = buf.get(start..start.saturating_add(len as usize)).ok_or_else(super::invalid)?;
            let got = got.strip_suffix(&[0]).unwrap_or(got);
            if got.is_empty() || got.contains(&b'/') || got.contains(&0) {
                return Err(super::invalid());
            }
            Ok(OsString::from_vec(got.to_vec()))
        }

        pub fn sub(&self, name: &OsStr) -> io::Result<Dir> {
            Dir::at(self.0.as_raw_fd(), &cstr(name)?)
        }

        pub fn lstat(&self, name: &OsStr) -> io::Result<libc::stat> {
            let n = cstr(name)?;
            // SAFETY: zeroed is a valid `stat`, filled in by fstatat
            let mut st: libc::stat = unsafe { std::mem::zeroed() };
            // SAFETY: valid fd, NUL-terminated name, a stat to fill
            check(unsafe { libc::fstatat(self.0.as_raw_fd(), n.as_ptr(), &mut st, libc::AT_SYMLINK_NOFOLLOW) })?;
            Ok(st)
        }

        pub fn unlink(&self, name: &OsStr) -> io::Result<()> {
            let n = cstr(name)?;
            // SAFETY: valid fd and name; unlinkat never follows the entry
            check(unsafe { libc::unlinkat(self.0.as_raw_fd(), n.as_ptr(), 0) }).map(drop)
        }

        pub fn chmod(&self, name: &OsStr, mode: u32) -> io::Result<()> {
            let n = cstr(name)?;
            // SAFETY: valid fd and name; a link there gets the mode itself
            check(unsafe {
                libc::fchmodat(self.0.as_raw_fd(), n.as_ptr(), mode as libc::mode_t, libc::AT_SYMLINK_NOFOLLOW)
            })
            .map(drop)
        }

        /// `flags` on top of O_NOFOLLOW | O_CLOEXEC: never opens through a link.
        pub fn open_file(&self, name: &OsStr, flags: libc::c_int, mode: u32) -> io::Result<File> {
            let n = cstr(name)?;
            let flags = flags | libc::O_NOFOLLOW | libc::O_CLOEXEC;
            // SAFETY: valid fd and name; the mode is read only with O_CREAT
            let fd = check(unsafe { libc::openat(self.0.as_raw_fd(), n.as_ptr(), flags, mode as libc::c_uint) })?;
            // SAFETY: a fresh descriptor the File now owns
            Ok(File::from(unsafe { OwnedFd::from_raw_fd(fd) }))
        }

        /// Renames one entry of this folder over another (a link at `to` is
        /// replaced, not followed).
        pub fn rename(&self, from: &OsStr, to: &OsStr) -> io::Result<()> {
            let (f, t) = (cstr(from)?, cstr(to)?);
            let fd = self.0.as_raw_fd();
            // SAFETY: valid fd and names
            check(unsafe { libc::renameat(fd, f.as_ptr(), fd, t.as_ptr()) }).map(drop)
        }
    }

    pub fn kind(st: &libc::stat) -> Kind {
        match st.st_mode & libc::S_IFMT {
            libc::S_IFREG => Kind::File,
            libc::S_IFDIR => Kind::Dir,
            libc::S_IFLNK => Kind::Link,
            _ => Kind::Other,
        }
    }

    /// The system's folders: `openat` with `O_NOFOLLOW`, a link anywhere on
    /// the way fails (ELOOP / ENOTDIR).
    pub struct Os;

    impl super::Walk for Os {
        type Dir = Dir;
        fn top(&self, start: &Path) -> io::Result<Dir> {
            Dir::at(libc::AT_FDCWD, &cstr(start.as_os_str())?)
        }
        fn sub(&self, d: &Dir, name: &OsStr) -> io::Result<Dir> {
            d.sub(name)
        }
        fn remove(&self, d: &Dir, name: &OsStr) -> io::Result<bool> {
            match d.lstat(name).map(|st| kind(&st)) {
                Ok(Kind::Dir) | Err(_) => Ok(false),
                Ok(_) => d.unlink(name).map(|()| true),
            }
        }
        fn stat(&self, d: &Dir, name: &OsStr) -> io::Result<super::Stat> {
            d.lstat(name).map(|st| super::Stat { kind: kind(&st), made: Some(st.st_ctime) })
        }
    }

    /// The folder holding `rel` under `root`, and `rel`'s name.
    pub fn parent<'a>(root: &Path, rel: &'a Path) -> io::Result<(Dir, &'a OsStr)> {
        super::parent_in(&Os, root, rel)
    }
}

#[cfg(windows)]
mod imp {
    use super::Kind;
    use std::ffi::OsStr;
    use std::io;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::path::Path;
    use std::sync::atomic::{AtomicU32, Ordering};
    use windows_sys::Wdk::Foundation::OBJECT_ATTRIBUTES;
    use windows_sys::Wdk::Storage::FileSystem::{
        NtOpenFile, FILE_DIRECTORY_FILE, FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT,
    };
    use windows_sys::Win32::Foundation::{
        RtlNtStatusToDosError, ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_INVALID_FUNCTION,
        ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED, ERROR_PATH_NOT_FOUND, HANDLE, UNICODE_STRING,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        FileAttributeTagInfo, FileDispositionInfo, FileDispositionInfoEx, GetFileInformationByHandle,
        GetFinalPathNameByHandleW,
        GetFileInformationByHandleEx, SetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, DELETE,
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO,
        FILE_DISPOSITION_FLAG_DELETE, FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE,
        FILE_DISPOSITION_FLAG_POSIX_SEMANTICS, FILE_DISPOSITION_INFO, FILE_DISPOSITION_INFO_EX,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TRAVERSE, SYNCHRONIZE,
    };
    use windows_sys::Win32::System::Kernel::{OBJ_CASE_INSENSITIVE, OBJ_DONT_REPARSE};
    use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

    const SHARE: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
    /// Folder rights, the second for one that may be passed but not listed.
    const DIR_ACCESS: [u32; 2] = [
        SYNCHRONIZE | FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES,
        SYNCHRONIZE | FILE_TRAVERSE | FILE_READ_ATTRIBUTES,
    ];
    /// `OBJ_DONT_REPARSE` until the system refuses it (before Windows 10
    /// 1607): a reparse point met while opening then fails the open.
    static DONT_REPARSE: AtomicU32 = AtomicU32::new(OBJ_DONT_REPARSE as u32);

    fn err(code: u32) -> io::Error {
        io::Error::from_raw_os_error(code as i32)
    }

    fn raw(h: &OwnedHandle) -> HANDLE {
        h.as_raw_handle() as HANDLE
    }

    /// The entry `name` directly inside the folder `parent`, opened as itself
    /// (`FILE_OPEN_REPARSE_POINT`: a link is not followed). Win32 compares
    /// names without case, so this does too. A name holding a separator or a
    /// `:` (an NTFS stream) is refused.
    fn open_at(parent: &OwnedHandle, name: &OsStr, access: u32, options: u32) -> io::Result<OwnedHandle> {
        let wide: Vec<u16> = name.encode_wide().collect();
        if wide.is_empty() || wide.iter().any(|&c| c == 0 || c == u16::from(b'\\') || c == u16::from(b'/') || c == u16::from(b':')) {
            return Err(super::invalid());
        }
        let bytes = u16::try_from(wide.len() * 2).map_err(|_| super::invalid())?;
        let us = UNICODE_STRING { Length: bytes, MaximumLength: bytes, Buffer: wide.as_ptr() as *mut u16 };
        loop {
            let dont = DONT_REPARSE.load(Ordering::Relaxed);
            let attrs = OBJECT_ATTRIBUTES {
                Length: std::mem::size_of::<OBJECT_ATTRIBUTES>() as u32,
                RootDirectory: raw(parent),
                ObjectName: &us,
                Attributes: OBJ_CASE_INSENSITIVE as u32 | dont,
                SecurityDescriptor: std::ptr::null(),
                SecurityQualityOfService: std::ptr::null(),
            };
            let mut h: HANDLE = std::ptr::null_mut();
            // SAFETY: zeroed is a valid IO_STATUS_BLOCK, filled in by the call
            let mut iosb: IO_STATUS_BLOCK = unsafe { std::mem::zeroed() };
            // SAFETY: `attrs` names a live UNICODE_STRING over `wide` and the
            // parent's open handle; `h` and `iosb` are ours to fill
            let status = unsafe {
                NtOpenFile(
                    &mut h,
                    access | SYNCHRONIZE,
                    &attrs,
                    &mut iosb,
                    SHARE,
                    options | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
                )
            };
            if status >= 0 {
                // SAFETY: a fresh handle this OwnedHandle now owns
                return Ok(unsafe { OwnedHandle::from_raw_handle(h as _) });
            }
            // SAFETY: a plain conversion of a status code
            let code = unsafe { RtlNtStatusToDosError(status) };
            if code == ERROR_INVALID_PARAMETER && dont != 0 {
                DONT_REPARSE.store(0, Ordering::Relaxed);
                continue;
            }
            return Err(err(code));
        }
    }

    /// What the open handle `h` is: a reparse point whose tag is a name
    /// surrogate (symlink, junction, a volume mount point: one tag for the
    /// last two, telling them apart takes the mount manager) is a link, as
    /// Rust's own `is_symlink` reads it; other reparse points (cloud files
    /// such as OneDrive's, deduplicated files) are what they hold. With its
    /// creation time.
    fn stat_of(h: &OwnedHandle) -> io::Result<super::Stat> {
        // SAFETY: zeroed is a valid BY_HANDLE_FILE_INFORMATION
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        // SAFETY: an open handle and a struct to fill
        if unsafe { GetFileInformationByHandle(raw(h), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let ft = &info.ftCreationTime;
        let made = super::filetime_secs((u64::from(ft.dwHighDateTime) << 32) | u64::from(ft.dwLowDateTime));
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            let mut tag = FILE_ATTRIBUTE_TAG_INFO { FileAttributes: 0, ReparseTag: 0 };
            // SAFETY: an open handle and a struct of the class's size to fill
            let ok = unsafe {
                GetFileInformationByHandleEx(
                    raw(h),
                    FileAttributeTagInfo,
                    &mut tag as *mut _ as *mut std::ffi::c_void,
                    std::mem::size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
                )
            };
            // a reparse point whose tag can't be read counts as a link
            if ok == 0 || tag.ReparseTag & 0x2000_0000 != 0 {
                return Ok(super::Stat { kind: Kind::Link, made });
            }
        }
        let kind = if info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0 { Kind::Dir } else { Kind::File };
        Ok(super::Stat { kind, made })
    }

    fn kind_of(h: &OwnedHandle) -> io::Result<Kind> {
        stat_of(h).map(|st| st.kind)
    }

    /// The path Windows gives the open handle `h` (`GetFinalPathNameByHandleW`,
    /// normalized, with the drive letter or mount folder: what
    /// `std::fs::canonicalize` returns). None where the volume has no such
    /// path (some RAM / virtual / network drives).
    fn final_path(h: &OwnedHandle) -> Option<String> {
        let mut buf = vec![0u16; 512];
        loop {
            // SAFETY: an open handle and a buffer of `buf.len()` u16s
            let n = unsafe { GetFinalPathNameByHandleW(raw(h), buf.as_mut_ptr(), buf.len() as u32, 0) } as usize;
            if n == 0 {
                return None;
            }
            if n < buf.len() {
                return String::from_utf16(&buf[..n]).ok();
            }
            // too small: `n` is the size needed, with the NUL
            buf.resize(n, 0);
        }
    }

    /// Deletes the entry `h` is open on (its name goes when `h` closes):
    /// POSIX semantics where the file system has them, the read-only
    /// attribute ignored like `unlink` ignores a file's mode; FAT and older
    /// systems take the plain disposition.
    fn delete(h: &OwnedHandle) -> io::Result<()> {
        let ex = FILE_DISPOSITION_INFO_EX {
            Flags: FILE_DISPOSITION_FLAG_DELETE
                | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS
                | FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE,
        };
        // SAFETY: an open handle and a struct of the class's size
        let ok = unsafe {
            SetFileInformationByHandle(
                raw(h),
                FileDispositionInfoEx,
                &ex as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<FILE_DISPOSITION_INFO_EX>() as u32,
            )
        };
        if ok != 0 {
            return Ok(());
        }
        let e = io::Error::last_os_error();
        let unsupported = [ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED, ERROR_INVALID_FUNCTION];
        if !e.raw_os_error().is_some_and(|c| unsupported.contains(&(c as u32))) {
            return Err(e);
        }
        let plain = FILE_DISPOSITION_INFO { DeleteFile: 1 };
        // SAFETY: as above
        let ok = unsafe {
            SetFileInformationByHandle(
                raw(h),
                FileDispositionInfo,
                &plain as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
        };
        if ok != 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    fn not_found(e: &io::Error) -> bool {
        e.kind() == io::ErrorKind::InvalidInput
            || e.raw_os_error().is_some_and(|c| c as u32 == ERROR_FILE_NOT_FOUND || c as u32 == ERROR_PATH_NOT_FOUND)
    }

    /// A folder handle once it is one and not a link.
    fn folder(h: OwnedHandle) -> io::Result<OwnedHandle> {
        match kind_of(&h)? {
            Kind::Dir => Ok(h),
            _ => Err(io::Error::new(io::ErrorKind::NotFound, "a link or a file on the way")),
        }
    }

    /// The system's folders, by handle.
    pub struct Os;

    /// The folder at `path` opened by path: `flags` on top of
    /// `FILE_FLAG_BACKUP_SEMANTICS` (a folder), listing rights, or passing
    /// ones where listing is denied.
    fn open_dir(path: &Path, flags: u32) -> io::Result<OwnedHandle> {
        let open = |access: u32| {
            std::fs::OpenOptions::new()
                .access_mode(access)
                .share_mode(SHARE)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | flags)
                .open(path)
        };
        let f = match open(DIR_ACCESS[0]) {
            Err(e) if e.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => open(DIR_ACCESS[1])?,
            r => r?,
        };
        Ok(OwnedHandle::from(f))
    }

    impl super::Walk for Os {
        type Dir = OwnedHandle;
        /// `root` opened by path, following what is on it, then proven: the
        /// handle's final path is `root` (a canonical path: no link in it,
        /// but it may pass a volume mounted at a folder, which shares the
        /// junction's tag and so is refused by `sub`). A folder on the way
        /// swapped for a link since `root` was resolved gives another final
        /// path, and the walk goes from the top instead (and refuses it).
        fn root(&self, root: &Path) -> Option<OwnedHandle> {
            let h = open_dir(root, 0).ok()?;
            let real = final_path(&h)?;
            (super::same_folder(&real, root) && kind_of(&h).ok()? == Kind::Dir).then_some(h)
        }
        fn top(&self, start: &Path) -> io::Result<OwnedHandle> {
            if !super::has_drive(start) {
                return Err(super::invalid());
            }
            folder(open_dir(start, FILE_FLAG_OPEN_REPARSE_POINT)?)
        }
        fn sub(&self, d: &OwnedHandle, name: &OsStr) -> io::Result<OwnedHandle> {
            let h = match open_at(d, name, DIR_ACCESS[0], FILE_DIRECTORY_FILE) {
                Err(e) if e.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => {
                    open_at(d, name, DIR_ACCESS[1], FILE_DIRECTORY_FILE)?
                }
                r => r?,
            };
            folder(h)
        }
        fn remove(&self, d: &OwnedHandle, name: &OsStr) -> io::Result<bool> {
            let h = match open_at(d, name, DELETE | FILE_READ_ATTRIBUTES, 0) {
                Ok(h) => h,
                Err(e) if not_found(&e) => return Ok(false),
                Err(e) => return Err(e),
            };
            // the entry checked here is the entry deleted: the same handle
            match kind_of(&h) {
                Ok(Kind::Dir) | Err(_) => Ok(false),
                Ok(_) => delete(&h).map(|()| true),
            }
        }
        fn stat(&self, d: &OwnedHandle, name: &OsStr) -> io::Result<super::Stat> {
            stat_of(&open_at(d, name, FILE_READ_ATTRIBUTES, 0)?)
        }
    }
}

/// What stands at `rel` under `root` (None: nothing, or a link or a
/// non-folder on the way).
#[cfg(test)]
pub fn kind_under(root: &Path, rel: &Path) -> Option<Kind> {
    #[cfg(any(target_os = "macos", windows))]
    {
        let (d, name) = parent_in(&imp::Os, root, rel).ok()?;
        imp::Os.stat(&d, name).ok().map(|st| st.kind)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let p = checked(root, rel).ok()?;
        let m = std::fs::symlink_metadata(p).ok()?;
        let t = m.file_type();
        Some(if t.is_symlink() {
            Kind::Link
        } else if t.is_dir() {
            Kind::Dir
        } else if t.is_file() {
            Kind::File
        } else {
            Kind::Other
        })
    }
}

/// `root/rel` once its real parent is still inside `root` (a folder on the
/// way may have been swapped for a link). Only where no handle walk exists:
/// Windows editor saves (`replace_in`) and other systems.
#[cfg(not(target_os = "macos"))]
fn checked(root: &Path, rel: &Path) -> io::Result<std::path::PathBuf> {
    split(rel)?;
    let p = root.join(rel);
    let real = p.parent().map(std::fs::canonicalize).transpose()?;
    let base = std::fs::canonicalize(root)?;
    if real.is_some_and(|r| r.starts_with(&base)) {
        Ok(p)
    } else {
        Err(io::Error::new(io::ErrorKind::NotFound, "outside the folder"))
    }
}

/// Removes the file or link at `rel` under `root`, never a folder and never
/// through a link. Ok(false): nothing to remove there (gone, a folder, or a
/// link on the way).
pub fn remove_under(root: &Path, rel: &Path) -> io::Result<bool> {
    #[cfg(any(target_os = "macos", windows))]
    {
        remove_in(&imp::Os, root, rel)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let Ok(p) = checked(root, rel) else { return Ok(false) };
        let Ok(meta) = std::fs::symlink_metadata(&p) else { return Ok(false) };
        if meta.is_dir() {
            return Ok(false);
        }
        std::fs::remove_file(&p).map(|()| true)
    }
}

/// When the entry at `rel` under `root` was made, in Unix seconds (the inode
/// change time on macOS, the creation time on Windows), read through the
/// same walk as [`remove_under`], so it needs no path resolved by name. None
/// for a folder, nothing there, a link on the way, or no time kept. A link
/// at `rel` is read as itself.
pub fn made_under(root: &Path, rel: &Path) -> Option<i64> {
    #[cfg(any(target_os = "macos", windows))]
    {
        made_in(&imp::Os, root, rel)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        use std::os::unix::fs::MetadataExt;
        let m = std::fs::symlink_metadata(checked(root, rel).ok()?).ok()?;
        (!m.is_dir()).then(|| m.ctime())
    }
}

/// Permission bits of the regular file at `rel` under `root` (None for a
/// link, a folder, or a link on the way).
#[cfg(unix)]
pub fn mode_under(root: &Path, rel: &Path) -> Option<u32> {
    #[cfg(target_os = "macos")]
    {
        let (d, name) = imp::parent(root, rel).ok()?;
        let st = d.lstat(name).ok()?;
        (imp::kind(&st) == Kind::File).then_some(st.st_mode as u32 & 0o777)
    }
    #[cfg(not(target_os = "macos"))]
    {
        use std::os::unix::fs::PermissionsExt;
        let m = std::fs::symlink_metadata(checked(root, rel).ok()?).ok()?;
        m.file_type().is_file().then(|| m.permissions().mode() & 0o777)
    }
}

/// Sets the mode of the regular file at `rel` under `root`; a link there or
/// on the way is left alone.
#[cfg(unix)]
pub fn chmod_under(root: &Path, rel: &Path, mode: u32) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        let (d, name) = imp::parent(root, rel)?;
        if d.lstat(name).map(|st| imp::kind(&st))? != Kind::File {
            return Ok(());
        }
        // a link swapped in after the lstat gets the mode itself
        d.chmod(name, mode)
    }
    #[cfg(not(target_os = "macos"))]
    {
        use std::os::unix::fs::PermissionsExt;
        let p = checked(root, rel)?;
        if !std::fs::symlink_metadata(&p)?.file_type().is_file() {
            return Ok(());
        }
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(mode))
    }
}

/// The error a save gets when the file was replaced by a link (or a folder)
/// after its path was checked: the editor shows it as "now leads elsewhere".
pub fn moved() -> io::Error {
    io::Error::other("editor:moved")
}

/// `store::replace_file` for the file `name` in the real folder `dir`, with
/// no link followed: a temp file beside it, fsync, the original's mode,
/// rename; a hard-linked or read-only file is written in place (a read-only
/// one keeps refusing), a missing one is created. A link or anything but a
/// regular file at `name` is refused with [`moved`].
pub fn replace_in(dir: &Path, name: &OsStr, contents: &[u8]) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        use std::io::Write;
        use std::os::unix::ffi::OsStrExt;
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let rel = Path::new(name);
        let (d, name) = imp::parent(dir, rel)?;
        let in_place = |trunc: libc::c_int| -> io::Result<()> {
            let mut f = d.open_file(name, libc::O_WRONLY | trunc, 0)?;
            f.write_all(contents)
        };
        let st = match d.lstat(name) {
            Ok(st) => st,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                let mut f = d.open_file(name, libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL, 0o666)?;
                return f.write_all(contents);
            }
            Err(e) => return Err(e),
        };
        if imp::kind(&st) != Kind::File {
            return Err(moved());
        }
        let mode = st.st_mode as u32 & 0o7777;
        // read-only: the open refuses as before; hard links keep sharing
        if mode & 0o222 == 0 || st.st_nlink > 1 {
            return in_place(libc::O_TRUNC);
        }
        let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let mut tmp_name = b".".to_vec();
        tmp_name.extend_from_slice(name.as_bytes());
        tmp_name.extend_from_slice(format!(".renviel-{}-{seq}.tmp", std::process::id()).as_bytes());
        let tmp = OsStr::from_bytes(&tmp_name);
        let staged = (|| {
            let mut f = d.open_file(tmp, libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL, 0o600)?;
            f.write_all(contents)?;
            f.sync_all()?;
            // fchmod on the open handle
            use std::os::unix::fs::PermissionsExt;
            f.set_permissions(std::fs::Permissions::from_mode(mode))
        })();
        if staged.is_err() {
            let _ = d.unlink(tmp);
            return in_place(libc::O_TRUNC);
        }
        match d.rename(tmp, name) {
            Ok(()) => Ok(()),
            Err(_) => {
                let _ = d.unlink(tmp);
                in_place(libc::O_TRUNC)
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let p = checked(dir, Path::new(name))?;
        match std::fs::symlink_metadata(&p) {
            Ok(m) if !m.file_type().is_file() => Err(moved()),
            _ => crate::store::replace_file(&p, contents),
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn temp(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("renviel-nofollow-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        std::fs::canonicalize(&d).unwrap()
    }

    #[test]
    fn nofollow_never_leaves_the_folder_through_a_link() {
        let base = temp("leave");
        let (root, outside) = (base.join("root"), base.join("outside"));
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(root.join("sub/own.txt"), "own").unwrap();
        std::fs::write(outside.join("victim.txt"), "keep").unwrap();
        // plain files inside are removed, folders are not
        assert_eq!(kind_under(&root, Path::new("sub/own.txt")), Some(Kind::File));
        assert!(remove_under(&root, Path::new("sub/own.txt")).unwrap());
        assert!(!root.join("sub/own.txt").exists());
        assert!(!remove_under(&root, Path::new("sub")).unwrap());
        assert!(root.join("sub").is_dir());
        // a folder on the way swapped for a link to the outside
        std::fs::rename(root.join("sub"), root.join("sub.real")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, root.join("sub")).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_dir(&outside, root.join("sub")).is_err() {
            return; // no symlink privilege here
        }
        assert_eq!(kind_under(&root, Path::new("sub/victim.txt")), None);
        assert!(!remove_under(&root, Path::new("sub/victim.txt")).unwrap());
        assert_eq!(std::fs::read_to_string(outside.join("victim.txt")).unwrap(), "keep");
        // the link itself goes as a link
        assert_eq!(kind_under(&root, Path::new("sub")), Some(Kind::Link));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(outside.join("victim.txt"), std::fs::Permissions::from_mode(0o600)).unwrap();
            assert_eq!(mode_under(&root, Path::new("sub/victim.txt")), None);
            assert!(chmod_under(&root, Path::new("sub/victim.txt"), 0o666).is_err());
            assert_eq!(
                std::fs::metadata(outside.join("victim.txt")).unwrap().permissions().mode() & 0o777,
                0o600
            );
            // a link leaf: its target's mode stays
            std::os::unix::fs::symlink(outside.join("victim.txt"), root.join("leaf")).unwrap();
            assert_eq!(mode_under(&root, Path::new("leaf")), None);
            chmod_under(&root, Path::new("leaf"), 0o666).unwrap();
            assert_eq!(
                std::fs::metadata(outside.join("victim.txt")).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        // a link as the root itself is refused (macOS: the walk; Windows: the
        // caller's canonical-path check)
        #[cfg(target_os = "macos")]
        {
            std::os::unix::fs::symlink(&outside, base.join("rootlink")).unwrap();
            assert!(!remove_under(&base.join("rootlink"), Path::new("victim.txt")).unwrap());
            assert!(outside.join("victim.txt").exists());
        }
        assert!(remove_under(&root, Path::new("sub")).unwrap());
        assert!(outside.join("victim.txt").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn replace_in_writes_the_file_never_a_link() {
        let base = temp("replace");
        let (dir, outside) = (base.join("dir"), base.join("outside"));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let name = OsStr::new("notes.md");
        // new, then replaced whole with its mode kept
        replace_in(&dir, name, b"one").unwrap();
        assert_eq!(std::fs::read(dir.join("notes.md")).unwrap(), b"one");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dir.join("notes.md"), std::fs::Permissions::from_mode(0o640)).unwrap();
            replace_in(&dir, name, b"two").unwrap();
            assert_eq!(std::fs::metadata(dir.join("notes.md")).unwrap().permissions().mode() & 0o7777, 0o640);
            // hard link: written in place, both names see it
            std::fs::hard_link(dir.join("notes.md"), outside.join("hard")).unwrap();
            replace_in(&dir, name, b"three").unwrap();
            assert_eq!(std::fs::read(outside.join("hard")).unwrap(), b"three");
            std::fs::remove_file(outside.join("hard")).unwrap();
        }
        // swapped for a link to an outside file: refused, the outside file kept
        std::fs::write(outside.join("canary.txt"), "CANARY").unwrap();
        std::fs::remove_file(dir.join("notes.md")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("canary.txt"), dir.join("notes.md")).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_file(outside.join("canary.txt"), dir.join("notes.md")).is_err() {
            return;
        }
        assert_eq!(replace_in(&dir, name, b"mine").unwrap_err().to_string(), "editor:moved");
        assert_eq!(std::fs::read_to_string(outside.join("canary.txt")).unwrap(), "CANARY");
        // no temp file left behind
        let tmp = std::fs::read_dir(&dir).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).count();
        assert_eq!(tmp, 0);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn top_split_starts_at_the_root_and_refuses_relative_paths() {
        let names = |p: &str| {
            top_split(Path::new(p)).map(|(s, n)| (s, n.iter().map(|n| n.to_string_lossy().into_owned()).collect::<Vec<_>>()))
        };
        #[cfg(unix)]
        {
            assert_eq!(names("/a/b").unwrap(), (PathBuf::from("/"), vec!["a".to_string(), "b".to_string()]));
            assert_eq!(names("/").unwrap(), (PathBuf::from("/"), vec![]));
            assert!(names("a/b").is_err());
            assert!(names("").is_err());
            assert!(names("/a/../b").is_err());
        }
        #[cfg(windows)]
        {
            assert_eq!(names(r"C:\a\b").unwrap(), (PathBuf::from(r"C:\"), vec!["a".to_string(), "b".to_string()]));
            assert_eq!(names(r"\\?\C:\a").unwrap(), (PathBuf::from(r"\\?\C:\"), vec!["a".to_string()]));
            assert_eq!(names(r"\\srv\share\a").unwrap(), (PathBuf::from(r"\\srv\share\"), vec!["a".to_string()]));
            assert_eq!(names(r"\\?\Volume{0}\a").unwrap(), (PathBuf::from(r"\\?\Volume{0}\"), vec!["a".to_string()]));
            assert!(names(r"C:a").is_err(), "drive-relative");
            assert!(names(r"a\b").is_err());
            assert!(remove_under(Path::new(r"\a"), Path::new("b")).is_ok_and(|gone| !gone), "no drive: relative to the current one");
            assert!(!has_drive(Path::new(r"\")) && has_drive(Path::new(r"C:\")) && has_drive(Path::new(r"\\srv\share\")));
            assert!(names(r"C:\a\..\b").is_err());
        }
    }

    /// A model file system for the walk: handles are node ids, so a folder
    /// renamed after it was opened is still the one acted on, as with a real
    /// handle, and a swap can be made between two steps of a walk. A `Mount`
    /// is a volume mounted at a folder: `sub` refuses it like a link (it is
    /// one to Windows), `root` passes it when the model proves the root.
    mod model {
        use super::super::{Kind, Stat, Walk};
        use std::cell::{Cell, RefCell};
        use std::collections::BTreeMap;
        use std::ffi::{OsStr, OsString};
        use std::io;
        use std::path::Path;

        #[derive(Clone, Debug)]
        pub enum Node {
            Dir,
            File,
            /// a file made at this time
            FileMade(i64),
            Link,
            Mount,
        }

        enum Entry {
            Dir(BTreeMap<OsString, usize>),
            File(Option<i64>),
            Link,
            /// the mounted volume's root folder
            Mount(usize),
        }

        type Hook = Box<dyn FnOnce(&Model)>;

        pub struct Model {
            nodes: RefCell<Vec<Entry>>,
            subs: Cell<usize>,
            /// run once, right after the given number of `sub` calls
            hook: RefCell<Option<(usize, Hook)>>,
            /// `root` proves a root path the way Windows does (its final
            /// path): mounts on it are passed, a link is not
            pub proves_root: Cell<bool>,
        }

        impl Model {
            pub fn new() -> Model {
                Model {
                    nodes: RefCell::new(vec![Entry::Dir(BTreeMap::new())]),
                    subs: Cell::new(0),
                    hook: RefCell::new(None),
                    proves_root: Cell::new(false),
                }
            }

            /// A mount's volume root for a mount, the node itself otherwise.
            fn through(&self, id: usize) -> usize {
                match self.nodes.borrow()[id] {
                    Entry::Mount(t) => t,
                    _ => id,
                }
            }

            fn entries(&self, id: usize) -> Option<BTreeMap<OsString, usize>> {
                match &self.nodes.borrow()[id] {
                    Entry::Dir(e) => Some(e.clone()),
                    _ => None,
                }
            }

            /// The node at an absolute path, through mounts, following no link.
            pub fn at(&self, path: &str) -> Option<usize> {
                let mut id = 0;
                for part in path.split('/').filter(|p| !p.is_empty()) {
                    id = *self.entries(self.through(id))?.get(OsStr::new(part))?;
                }
                Some(id)
            }

            /// Puts `node` at `path`, making the folders on the way.
            pub fn put(&self, path: &str, node: Node) {
                let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
                let mut id = 0;
                for (i, part) in parts.iter().enumerate() {
                    let last = i + 1 == parts.len();
                    let found = self.entries(id).and_then(|e| e.get(OsStr::new(part)).copied());
                    id = match found {
                        Some(n) if !last => self.through(n),
                        _ => {
                            let mut nodes = self.nodes.borrow_mut();
                            let entry = match (last, &node) {
                                (true, Node::File) => Entry::File(None),
                                (true, Node::FileMade(t)) => Entry::File(Some(*t)),
                                (true, Node::Link) => Entry::Link,
                                (true, Node::Mount) => {
                                    nodes.push(Entry::Dir(BTreeMap::new()));
                                    Entry::Mount(nodes.len() - 1)
                                }
                                _ => Entry::Dir(BTreeMap::new()),
                            };
                            nodes.push(entry);
                            let n = nodes.len() - 1;
                            if let Entry::Dir(e) = &mut nodes[id] {
                                e.insert(OsString::from(part), n);
                            }
                            drop(nodes);
                            if last {
                                n
                            } else {
                                self.through(n)
                            }
                        }
                    };
                }
            }

            /// Renames the entry `from` of the folder `dir` to `to`.
            pub fn rename(&self, dir: &str, from: &str, to: &str) {
                let d = self.through(self.at(dir).unwrap());
                if let Entry::Dir(e) = &mut self.nodes.borrow_mut()[d] {
                    let n = e.remove(OsStr::new(from)).unwrap();
                    e.insert(OsString::from(to), n);
                }
            }

            pub fn after_subs(&self, n: usize, f: impl FnOnce(&Model) + 'static) {
                *self.hook.borrow_mut() = Some((n, Box::new(f)));
            }

            fn stat_of(&self, id: usize) -> Stat {
                match self.nodes.borrow()[id] {
                    Entry::Dir(_) => Stat { kind: Kind::Dir, made: None },
                    Entry::File(made) => Stat { kind: Kind::File, made },
                    Entry::Link | Entry::Mount(_) => Stat { kind: Kind::Link, made: Some(0) },
                }
            }

            fn entry(&self, d: usize, name: &OsStr) -> io::Result<usize> {
                self.entries(d).and_then(|e| e.get(name).copied()).ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))
            }
        }

        impl Walk for Model {
            type Dir = usize;
            fn root(&self, root: &Path) -> Option<usize> {
                if !self.proves_root.get() {
                    return None;
                }
                let mut id = 0;
                for part in root.to_str()?.split('/').filter(|p| !p.is_empty()) {
                    id = self.through(self.entry(id, OsStr::new(part)).ok()?);
                    if self.stat_of(id).kind != Kind::Dir {
                        return None; // a link: its final path is elsewhere
                    }
                }
                Some(id)
            }
            fn top(&self, start: &Path) -> io::Result<usize> {
                if start == Path::new("/") {
                    Ok(0)
                } else {
                    Err(io::Error::from(io::ErrorKind::NotFound))
                }
            }
            fn sub(&self, d: &usize, name: &OsStr) -> io::Result<usize> {
                let id = self.entry(*d, name)?;
                if self.stat_of(id).kind != Kind::Dir {
                    return Err(io::Error::other("a link or a file on the way"));
                }
                self.subs.set(self.subs.get() + 1);
                let due = matches!(&*self.hook.borrow(), Some((n, _)) if *n == self.subs.get());
                if due {
                    let (_, f) = self.hook.borrow_mut().take().unwrap();
                    f(self);
                }
                Ok(id)
            }
            fn remove(&self, d: &usize, name: &OsStr) -> io::Result<bool> {
                let Ok(id) = self.entry(*d, name) else { return Ok(false) };
                if self.stat_of(id).kind == Kind::Dir {
                    return Ok(false);
                }
                if let Entry::Dir(e) = &mut self.nodes.borrow_mut()[*d] {
                    e.remove(name);
                }
                Ok(true)
            }
            fn stat(&self, d: &usize, name: &OsStr) -> io::Result<Stat> {
                Ok(self.stat_of(self.entry(*d, name)?))
            }
        }
    }

    /// The walk both systems share, on the model: it removes files inside the
    /// folder, never a folder, and never passes a link, not even one swapped
    /// in while it runs (the folder it already holds is the one it acts on).
    #[test]
    fn the_walk_never_passes_a_link() {
        use model::{Model, Node};
        let rm = |m: &Model, rel: &str| remove_in(m, Path::new("/w"), Path::new(rel)).unwrap();

        let m = Model::new();
        m.put("/w/sub/own.txt", Node::File);
        m.put("/w/sub/deeper", Node::Dir);
        m.put("/outside/own.txt", Node::File);
        m.put("/w/to-outside", Node::Link);
        assert!(rm(&m, "sub/own.txt"));
        assert!(m.at("/w/sub/own.txt").is_none());
        assert!(!rm(&m, "sub/own.txt"), "gone already");
        assert!(!rm(&m, "sub/deeper"), "a folder stays");
        assert!(m.at("/w/sub/deeper").is_some());
        assert!(!rm(&m, "to-outside/own.txt"), "a link on the way");
        assert!(!rm(&m, "../outside/own.txt"), "not a plain path");
        assert!(m.at("/outside/own.txt").is_some());
        assert!(rm(&m, "to-outside"), "a link goes as itself");
        assert!(m.at("/outside/own.txt").is_some());
        // a link in the root's own path, a relative root
        m.put("/lnk", Node::Link);
        assert!(!remove_in(&m, Path::new("/lnk"), Path::new("own.txt")).unwrap());
        assert!(!remove_in(&m, Path::new("w"), Path::new("sub/deeper")).unwrap());
        let (d, name) = parent_in(&m, Path::new("/w"), Path::new("sub/x")).unwrap();
        assert_eq!((m.stat(&d, OsStr::new("deeper")).ok().map(|s| s.kind), name), (Some(Kind::Dir), OsStr::new("x")));

        // `sub` swapped for a link once the walk holds it: the real folder
        // (renamed aside) loses its file, the outside keeps its own
        let m = Model::new();
        m.put("/w/sub/f", Node::File);
        m.put("/outside/f", Node::File);
        m.after_subs(2, |m| {
            m.rename("/w", "sub", "sub.real");
            m.put("/w/sub", Node::Link);
        });
        assert!(rm(&m, "sub/f"));
        assert!(m.at("/w/sub.real/f").is_none());
        assert!(m.at("/outside/f").is_some());

        // swapped before the walk reaches it: refused, nothing removed
        let m = Model::new();
        m.put("/w/sub/f", Node::File);
        m.after_subs(1, |m| {
            m.rename("/w", "sub", "sub.real");
            m.put("/w/sub", Node::Link);
        });
        assert!(!rm(&m, "sub/f"));
        assert!(m.at("/w/sub.real/f").is_some());
    }

    /// A folder on a volume mounted at a folder (`C:\mnt\data\proj`): the
    /// mount shares the junction's tag, so a walk from the top stops there and
    /// undo left every file the turn made. Proven by its final path (Windows'
    /// `root`), the root is opened as it is and the walk below it still
    /// passes no link and no mount; a link on the root's own path is never
    /// proven, and the walk from the top refuses it.
    #[test]
    fn a_proven_root_passes_the_mount_on_its_own_path() {
        use model::{Model, Node};
        let root = Path::new("/mnt/data/proj");
        let m = Model::new();
        m.put("/mnt/data", Node::Mount);
        m.put("/mnt/data/proj/made.txt", Node::FileMade(7));
        m.put("/mnt/data/proj/inner", Node::Mount);
        m.put("/mnt/data/proj/inner/f", Node::File);
        // unproven: the walk from the top refuses the mount
        assert!(!remove_in(&m, root, Path::new("made.txt")).unwrap());
        assert_eq!(made_in(&m, root, Path::new("made.txt")), None);
        assert!(m.at("/mnt/data/proj/made.txt").is_some());
        // proven: the file the turn made goes, its time reads
        m.proves_root.set(true);
        assert_eq!(made_in(&m, root, Path::new("made.txt")), Some(7));
        assert!(remove_in(&m, root, Path::new("made.txt")).unwrap());
        assert!(m.at("/mnt/data/proj/made.txt").is_none());
        // a mount inside the folder is still never passed
        assert!(!remove_in(&m, root, Path::new("inner/f")).unwrap());
        assert!(m.at("/mnt/data/proj/inner/f").is_some());
        // a link on the root's own path: not proven, and refused from the top
        let m = Model::new();
        m.proves_root.set(true);
        m.put("/real/proj/f", Node::File);
        m.put("/via", Node::Link);
        assert!(!remove_in(&m, Path::new("/via/proj"), Path::new("f")).unwrap());
        assert!(remove_in(&m, Path::new("/real/proj"), Path::new("f")).unwrap());
    }

    /// When a file was made is read through the walk (`made_under`), never by
    /// a path resolved by name: a folder gives None, a link on the way None,
    /// a link at the end its own time.
    #[test]
    fn made_is_read_through_the_walk() {
        use model::{Model, Node};
        let m = Model::new();
        m.put("/w/a/f", Node::FileMade(41));
        m.put("/w/a/unknown", Node::File);
        m.put("/w/lnk", Node::Link);
        m.put("/outside/f", Node::FileMade(1));
        let made = |rel: &str| made_in(&m, Path::new("/w"), Path::new(rel));
        assert_eq!(made("a/f"), Some(41));
        assert_eq!(made("a"), None, "a folder");
        assert_eq!(made("a/none"), None);
        assert_eq!(made("a/unknown"), None, "no time kept");
        assert_eq!(made("lnk/f"), None, "a link on the way");
        assert_eq!(made("lnk"), Some(0), "the link itself");
        // the parent swapped for a link before the walk reaches it
        let m = Model::new();
        m.put("/w/a/f", Node::FileMade(41));
        m.after_subs(1, |m| {
            m.rename("/w", "a", "a.real");
            m.put("/w/a", Node::Link);
        });
        assert_eq!(made_in(&m, Path::new("/w"), Path::new("a/f")), None);
    }

    /// Windows' final path names the root as `crate::plain_path` spells it.
    #[test]
    fn same_folder_reads_the_final_path_as_plain() {
        assert!(same_folder(r"\\?\C:\mnt\data\proj", Path::new(r"C:\mnt\data\proj")));
        assert!(same_folder(r"\\?\UNC\srv\share\p", Path::new(r"\\srv\share\p")));
        assert!(same_folder(r"\\?\Volume{1}\p", Path::new(r"\\?\Volume{1}\p")));
        assert!(!same_folder(r"\\?\C:\elsewhere", Path::new(r"C:\mnt\data\proj")));
        assert!(!same_folder(r"\\?\C:\mnt\data\proj\x", Path::new(r"C:\mnt\data\proj")));
    }

    #[test]
    fn filetime_reads_as_unix_seconds() {
        // 2026-10-22T00:00:00Z = 1792627200 s after the Unix epoch
        let ft = (1_792_627_200u64 + 11_644_473_600) * 10_000_000 + 9_999_999;
        assert_eq!(filetime_secs(ft), Some(1_792_627_200));
        assert_eq!(filetime_secs(0), None);
    }

    /// macOS: a folder whose path is longer than the system resolves by name
    /// (PATH_MAX, 1024 bytes): canonicalize and `symlink_metadata` fail
    /// there, the walk does not, so when a file was made still reads (it used
    /// to read as unknown, and Undo deleted a file that was there before).
    #[cfg(target_os = "macos")]
    #[test]
    fn made_reads_where_the_path_is_too_long_to_resolve() {
        let base = temp("long");
        let (root, rel) = deep(&base, 12);
        assert!(root.as_os_str().len() > 1100);
        assert!(std::fs::canonicalize(&root).is_err(), "the premise: the path doesn't resolve");
        assert!(std::fs::symlink_metadata(root.join(&rel)).is_err());
        let t = made_under(&root, &rel).expect("read through the walk");
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
        assert!((now - t).abs() < 60);
        assert_eq!(made_under(&root, Path::new("none")), None);
        assert!(remove_under(&root, &rel).unwrap());
        assert_eq!(made_under(&root, &rel), None);
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// `depth` folders of 100 bytes' names under `base`, made by handle, and a
    /// file `own.txt` in the last: returns that folder's path and the file's
    /// name.
    #[cfg(target_os = "macos")]
    pub(crate) fn deep(base: &Path, depth: usize) -> (PathBuf, PathBuf) {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let name = CString::new("d".repeat(100)).unwrap();
        let open = |fd: libc::c_int, n: &CString, flags: libc::c_int| {
            // SAFETY: a valid fd (or AT_FDCWD) and a NUL-terminated name
            let r = unsafe { libc::openat(fd, n.as_ptr(), flags | libc::O_CLOEXEC, 0o644 as libc::c_uint) };
            assert!(r >= 0, "{}", io::Error::last_os_error());
            r
        };
        let mut fd = open(libc::AT_FDCWD, &CString::new(base.as_os_str().as_bytes()).unwrap(), libc::O_DIRECTORY);
        let mut root = base.to_path_buf();
        for _ in 0..depth {
            // SAFETY: valid fd and name
            assert_eq!(unsafe { libc::mkdirat(fd, name.as_ptr(), 0o755) }, 0);
            let next = open(fd, &name, libc::O_DIRECTORY);
            // SAFETY: an fd this function opened
            unsafe { libc::close(fd) };
            fd = next;
            root.push(OsStr::from_bytes(name.as_bytes()));
        }
        let file = open(fd, &CString::new("own.txt").unwrap(), libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL);
        // SAFETY: fds this function opened
        unsafe {
            libc::close(file);
            libc::close(fd);
        }
        (root, PathBuf::from("own.txt"))
    }

    /// Windows only, with a junction (no privilege needed, unlike a
    /// symlink): never passed, removed as itself; a read-only file a turn
    /// made goes like on macOS; names compare without case like Win32; an
    /// NTFS stream name is refused. Needs Windows and `cmd`'s `mklink /J`, so
    /// it is ignored by default and was not run on the Mac it was written on:
    /// `cargo test -- --ignored junction`.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn junction_is_never_passed_and_goes_as_itself() {
        let base = temp("junction");
        let (root, outside) = (base.join("root"), base.join("outside"));
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("victim.txt"), "keep").unwrap();
        let st = std::process::Command::new("cmd")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(root.join("j"))
            .arg(&outside)
            .status()
            .unwrap();
        assert!(st.success());
        assert_eq!(kind_under(&root, Path::new("j")), Some(Kind::Link));
        assert_eq!(kind_under(&root, Path::new("j/victim.txt")), None);
        assert_eq!(made_under(&root, Path::new("j/victim.txt")), None);
        assert!(made_under(&root, Path::new("j")).is_some(), "the junction's own time");
        assert!(!remove_under(&root, Path::new("j/victim.txt")).unwrap());
        assert!(outside.join("victim.txt").exists());
        // the junction itself goes, its target's files stay
        assert!(remove_under(&root, Path::new("j")).unwrap());
        assert!(!root.join("j").exists());
        assert!(outside.join("victim.txt").exists());
        // a read-only file
        std::fs::write(root.join("sub/ro.txt"), "x").unwrap();
        let mut perm = std::fs::metadata(root.join("sub/ro.txt")).unwrap().permissions();
        perm.set_readonly(true);
        std::fs::set_permissions(root.join("sub/ro.txt"), perm).unwrap();
        assert!(remove_under(&root, Path::new("sub/ro.txt")).unwrap());
        assert!(!root.join("sub/ro.txt").exists());
        // names without case, like Win32
        std::fs::write(root.join("sub/Case.txt"), "x").unwrap();
        assert!(remove_under(&root, Path::new("SUB/case.TXT")).unwrap());
        // an NTFS stream name is refused
        std::fs::write(root.join("sub/s.txt"), "x").unwrap();
        assert!(!remove_under(&root, Path::new("sub/s.txt:x")).unwrap());
        assert!(root.join("sub/s.txt").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Windows only, on a folder of a volume mounted at a folder with no
    /// drive letter (Disk Management: "Mount in the following empty NTFS
    /// folder", e.g. a VHD at `C:\mnt\data`), given as
    /// `RENVIEL_MOUNTED_FOLDER`: the walk starts at the proven root, so a
    /// file there is read and removed; a junction inside it is still never
    /// passed. Needs that setup, so it is ignored by default and was not run
    /// on the Mac it was written on: `cargo test -- --ignored mounted`.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn mounted_folder_root_is_walked_from_itself() {
        let Some(mounted) = std::env::var_os("RENVIEL_MOUNTED_FOLDER") else {
            panic!("set RENVIEL_MOUNTED_FOLDER to a folder on a volume mounted at a folder");
        };
        let root = crate::plain_path(&std::fs::canonicalize(&mounted).unwrap()).join(format!("renviel-{}", std::process::id()));
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("sub/made.txt"), "x").unwrap();
        assert!(made_under(&root, Path::new("sub/made.txt")).is_some());
        assert!(remove_under(&root, Path::new("sub/made.txt")).unwrap());
        assert!(!root.join("sub/made.txt").exists());
        let outside = temp("mounted-outside");
        std::fs::write(outside.join("victim.txt"), "keep").unwrap();
        let st = std::process::Command::new("cmd").args(["/D", "/C", "mklink", "/J"]).arg(root.join("j")).arg(&outside).status().unwrap();
        assert!(st.success());
        assert!(!remove_under(&root, Path::new("j/victim.txt")).unwrap());
        assert!(outside.join("victim.txt").exists());
        let _ = std::fs::remove_dir(root.join("j"));
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    /// Windows only, with `RENVIEL_MOUNTED_FOLDER` as above: the editor, the
    /// viewers and a chat link open a file under the mount (the walk from
    /// `C:\` passes the mount folder, whose link text is `\\?\Volume{…}\`,
    /// as a folder: `link_walk::names_a_volume`), where they said "another
    /// computer" before. Ignored by default and not run on the Mac it was
    /// written on: `cargo test -- --ignored mounted`.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn mounted_folder_files_open_in_the_editor_and_chat() {
        let Some(mounted) = std::env::var_os("RENVIEL_MOUNTED_FOLDER") else {
            panic!("set RENVIEL_MOUNTED_FOLDER to a folder on a volume mounted at a folder");
        };
        let root = crate::plain_path(&std::fs::canonicalize(&mounted).unwrap()).join(format!("renviel-open-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("x.ts");
        std::fs::write(&file, "x").unwrap();
        let path = file.to_string_lossy().to_string();
        let opened = crate::read_file_t(path.clone()).unwrap_or_else(|e| panic!("{path}: {e}"));
        assert_eq!(opened.text, "x");
        assert_eq!(opened.real, path);
        assert_eq!(crate::read_file_bytes_t(path.clone()).unwrap(), b"x");
        let found = crate::session_file_walk("x.ts", &root, &[]).unwrap();
        assert_eq!(crate::session_file_inside(&found, &root, &[]).unwrap(), std::fs::canonicalize(&file).unwrap());
        let _ = std::fs::remove_dir_all(&root);
    }
}
