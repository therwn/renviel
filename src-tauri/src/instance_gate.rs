//! One Renviel per account on macOS: a second launch hands its arguments to
//! the running one and exits. tauri-plugin-single-instance (still the gate on
//! Windows: a session-local named mutex) keeps its macOS socket at a fixed
//! `/tmp/com_renviel_app_si.sock` that every account of the Mac shares, hands
//! the launch's folder and arguments to whatever listens there and exits:
//! another account holding that path kept Renviel from opening at all, and
//! one whose socket it couldn't write left it running with no gate.
//! Here the socket lives in the account's own temp folder
//! (`_CS_DARWIN_USER_TEMP_DIR`, 0700, not `$TMPDIR`, which a shell can
//! change), and both ends check the other is this account.

use std::ffi::OsString;
use std::io::{ErrorKind, Read, Write};
use std::os::unix::ffi::OsStringExt;
use std::os::unix::fs::{FileTypeExt, MetadataExt};
use std::os::unix::io::AsRawFd;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

const NAME: &str = "com.renviel.app.si.sock";
/// what a second launch may send (its folder and arguments)
const MAX_MESSAGE: u64 = 64 * 1024;

/// The account's own temp folder (`/var/folders/…/T/`).
fn user_temp_dir() -> Option<PathBuf> {
    let mut buf = vec![0u8; 1024];
    // SAFETY: the buffer is valid for its length; confstr writes at most that
    let n = unsafe { libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, buf.as_mut_ptr().cast(), buf.len()) };
    if n == 0 || n > buf.len() {
        return None;
    }
    buf.truncate(n - 1); // n counts the NUL
    let dir = PathBuf::from(OsString::from_vec(buf));
    dir.is_absolute().then_some(dir)
}

pub fn socket_path() -> Option<PathBuf> {
    user_temp_dir().map(|d| d.join(NAME))
}

fn me() -> libc::uid_t {
    // SAFETY: getuid has no preconditions and cannot fail
    unsafe { libc::getuid() }
}

/// The uid of the process at the other end of `s`.
fn peer_uid(s: &UnixStream) -> Option<libc::uid_t> {
    let (mut uid, mut gid) = (0, 0);
    // SAFETY: a live socket's descriptor and two valid out-pointers
    (unsafe { libc::getpeereid(s.as_raw_fd(), &mut uid, &mut gid) } == 0).then_some(uid)
}

/// Who the socket file and the process behind it must be: this account
/// (`Owners::me`). Tests ask for another uid to see each check refuse.
#[derive(Clone, Copy)]
struct Owners {
    file: libc::uid_t,
    peer: libc::uid_t,
}

impl Owners {
    fn me() -> Owners {
        Owners { file: me(), peer: me() }
    }
}

/// Hand `cwd` and `args` to the Renviel listening at `path`, only when the
/// socket and the process behind it are this account's. NotFound /
/// ConnectionRefused = none runs.
fn hand_off(path: &Path, cwd: &str, args: &[String]) -> std::io::Result<()> {
    hand_off_to(path, cwd, args, Owners::me())
}

fn hand_off_to(path: &Path, cwd: &str, args: &[String], owners: Owners) -> std::io::Result<()> {
    let meta = std::fs::symlink_metadata(path)?;
    if !meta.file_type().is_socket() || meta.uid() != owners.file {
        return Err(ErrorKind::PermissionDenied.into());
    }
    let mut s = UnixStream::connect(path)?;
    if peer_uid(&s) != Some(owners.peer) {
        return Err(ErrorKind::PermissionDenied.into());
    }
    s.set_write_timeout(Some(Duration::from_secs(5)))?;
    s.write_all(format!("{cwd}\0\0{}", args.join("\0")).as_bytes())?;
    s.flush()
}

pub enum Gate {
    /// this launch is the one: it listens at the path
    Listening(UnixListener, PathBuf),
    /// a running Renviel of this account has the arguments: exit
    HandedOff,
    /// neither (an unusable path): run without the gate, like the plugin did
    Open,
}

pub fn claim(path: &Path, cwd: &str, args: &[String]) -> Gate {
    for _ in 0..2 {
        match hand_off(path, cwd, args) {
            Ok(()) => return Gate::HandedOff,
            Err(e) if e.kind() == ErrorKind::ConnectionRefused => {
                // ours (checked above), left by a Renviel that didn't exit cleanly
                let _ = std::fs::remove_file(path);
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(_) => return Gate::Open,
        }
        match UnixListener::bind(path) {
            Ok(l) => return Gate::Listening(l, path.to_path_buf()),
            // another launch bound it a moment ago: hand off to it
            Err(e) if e.kind() == ErrorKind::AddrInUse => continue,
            Err(_) => return Gate::Open,
        }
    }
    Gate::Open
}

/// At launch, before anything else starts: exits when a Renviel of this
/// account runs (it gets this launch's arguments).
pub fn at_launch() -> Option<(UnixListener, PathBuf)> {
    let path = socket_path()?;
    let cwd = std::env::current_dir().unwrap_or_default().to_string_lossy().into_owned();
    let args: Vec<String> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
    match claim(&path, &cwd, &args) {
        Gate::HandedOff => std::process::exit(0),
        Gate::Listening(l, p) => Some((l, p)),
        Gate::Open => None,
    }
}

/// Each later launch's arguments (argv\[0\] first), from this account only.
pub fn serve(listener: UnixListener, on_launch: impl Fn(Vec<String>) + Send + 'static) {
    serve_from(listener, me(), on_launch)
}

/// `serve`, taking launches from `uid` only (tests ask for another one).
fn serve_from(listener: UnixListener, uid: libc::uid_t, on_launch: impl Fn(Vec<String>) + Send + 'static) {
    let _ = std::thread::Builder::new().name("renviel-instance".into()).spawn(move || {
        for s in listener.incoming().flatten() {
            if peer_uid(&s) != Some(uid) {
                continue;
            }
            let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
            let mut buf = Vec::new();
            if (&s).take(MAX_MESSAGE).read_to_end(&mut buf).is_err() {
                continue;
            }
            let text = String::from_utf8_lossy(&buf);
            // a launch always sends its folder first: a connection that
            // closed with nothing (a launch that refused this listener) is
            // no launch, and doesn't bring the window forward
            let Some((_cwd, args)) = text.split_once("\0\0") else { continue };
            on_launch(args.split('\0').map(String::from).collect());
        }
    });
}

/// The socket file, removed when the app exits or restarts (Tauri clears the
/// resources table in `cleanup_before_exit`, before an update's relaunch
/// starts the new version, which would otherwise hand off to this one).
pub struct SocketFile(pub PathBuf);

impl tauri::Resource for SocketFile {}

impl Drop for SocketFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        // short: a socket path must fit in 104 bytes
        let dir = user_temp_dir().unwrap().join(format!("rvig-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// the socket is the account's own, not one every account shares in /tmp
    #[test]
    fn the_socket_lives_in_the_accounts_own_temp_folder() {
        let p = socket_path().unwrap();
        assert!(!p.starts_with("/tmp") && !p.starts_with("/private/tmp"), "{p:?}");
        let dir = p.parent().unwrap();
        let meta = std::fs::metadata(dir).unwrap();
        assert_eq!(meta.uid(), me());
        assert_eq!(meta.mode() & 0o077, 0, "only the account can enter {dir:?}");
        assert!(p.as_os_str().len() < 104, "{p:?}");
        // and main.rs no longer installs the plugin's /tmp socket on macOS
        let main = include_str!("main.rs");
        assert_eq!(main.matches("tauri_plugin_single_instance::init").count(), 1);
        assert!(
            main.contains("#[cfg(not(target_os = \"macos\"))]\n    let builder = builder.plugin(tauri_plugin_single_instance::init("),
            "the plugin is for Windows only"
        );
    }

    /// the first launch listens; the second hands it its arguments
    #[test]
    fn a_second_launch_hands_off_to_the_first() {
        let path = scratch("a").join("s.sock");
        let Gate::Listening(l, _) = claim(&path, "/x", &["renviel".into()]) else { panic!("the first launch listens") };
        let (tx, rx) = std::sync::mpsc::channel();
        serve(l, move |args| tx.send(args).unwrap());
        assert!(matches!(claim(&path, "/y", &["renviel".into(), "renviel://auth?x".into()]), Gate::HandedOff));
        let got = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(got, vec!["renviel".to_string(), "renviel://auth?x".into()]);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    /// a socket left by a crash is taken over, not handed to
    #[test]
    fn a_stale_socket_is_replaced() {
        let path = scratch("b").join("s.sock");
        // made by a process that has exited: a listener bound here and dropped
        // could live on in a child another test spawns in the moment between
        // socket() and its close-on-exec flag (macOS has no SOCK_CLOEXEC), and
        // that child would then accept the hand-off
        let made = std::process::Command::new("python3")
            .args(["-c", "import socket,sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])"])
            .arg(&path)
            .status()
            .unwrap();
        assert!(made.success() && path.exists());
        assert!(matches!(claim(&path, "/x", &[]), Gate::Listening(..)));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    /// a file at the path that isn't a socket gets nothing sent to it
    /// (root-owned /etc/hosts: never connected to; a plain file of ours)
    #[test]
    fn nothing_is_handed_to_a_file_that_isnt_a_socket() {
        let e = hand_off(Path::new("/etc/hosts"), "/secret/folder", &["renviel".into()]).unwrap_err();
        assert_eq!(e.kind(), ErrorKind::PermissionDenied);
        let f = scratch("c").join("plain");
        std::fs::write(&f, b"").unwrap();
        assert_eq!(hand_off(&f, "/x", &[]).unwrap_err().kind(), ErrorKind::PermissionDenied);
        assert!(matches!(claim(&f, "/x", &[]), Gate::Open));
        let _ = std::fs::remove_dir_all(f.parent().unwrap());
    }

    /// A live socket that isn't this account's, or one whose listener runs as
    /// another account, gets nothing: each check alone refuses. A real
    /// socket of another account needs a second account (or root), so the
    /// test asks for another uid instead: to the checks that is the same.
    #[test]
    fn nothing_is_handed_to_a_socket_of_another_account() {
        let path = scratch("d").join("s.sock");
        let Gate::Listening(l, _) = claim(&path, "/x", &[]) else { panic!("listens") };
        let (tx, rx) = std::sync::mpsc::channel();
        serve(l, move |args| tx.send(args).unwrap());
        let other = me().wrapping_add(1);
        // the socket file belongs to someone else
        let e = hand_off_to(&path, "/secret", &["renviel".into()], Owners { file: other, peer: me() }).unwrap_err();
        assert_eq!(e.kind(), ErrorKind::PermissionDenied);
        // the file is ours, but the process listening isn't
        let e = hand_off_to(&path, "/secret", &["renviel".into()], Owners { file: me(), peer: other }).unwrap_err();
        assert_eq!(e.kind(), ErrorKind::PermissionDenied);
        // neither reached the listener
        assert!(rx.recv_timeout(Duration::from_millis(500)).is_err(), "nothing was sent");
        // and this account's own still goes through
        hand_off(&path, "/x", &["renviel".into()]).unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), vec!["renviel".to_string()]);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    /// the running Renviel takes launches from this account only
    #[test]
    fn a_launch_from_another_account_is_ignored() {
        let path = scratch("e").join("s.sock");
        let l = UnixListener::bind(&path).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        // as if this process were another account's
        serve_from(l, me().wrapping_add(1), move |args| tx.send(args).unwrap());
        // the listener hangs up on it (the write may fail or not, by timing)
        let _ = hand_off(&path, "/x", &["renviel".into(), "renviel://auth?x".into()]);
        assert!(rx.recv_timeout(Duration::from_millis(800)).is_err(), "a launch of another account is dropped");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
