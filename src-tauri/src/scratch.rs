//! Sessions with no project: each gets a folder of its own under
//! `~/.renviel/scratch/<YYYY-MM-DD>-<6 hex>`, made when the person picks
//! "Start without a project". It is an ordinary session folder after that
//! (checkpoints, files, terminal); git controls hide because it is no
//! repository. Deleting the session keeps the folder (the files the agent
//! wrote stay); a launch only removes folders that are empty and that no
//! session or saved automation uses. Settings → Data lists the ones that
//! still hold files and that no live session uses (none at all, or only
//! archived ones) and moves them to the Trash when the person confirms
//! ([`leftovers_in`], [`trash_listed`]). A saved automation that runs in a folder counts like a
//! session: switched on it keeps the folder off the list, switched off it is
//! named in the row and the confirm (its runs would fail without the folder).

use crate::automations::Automation;
use crate::model::Session;
use crate::store::app_dir;
use crate::worktrees::{disk_size, DiskSize};
use crate::AppState;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use tauri::State;

pub fn root() -> PathBuf {
    app_dir().join("scratch")
}

/// A fresh, empty folder for a session without a project.
pub fn make() -> Result<PathBuf, String> {
    let root = root();
    let day = chrono::Local::now().format("%Y-%m-%d");
    for _ in 0..8 {
        let tag = &uuid::Uuid::new_v4().simple().to_string()[..6];
        let dir = root.join(format!("{day}-{tag}"));
        if dir.exists() {
            continue;
        }
        std::fs::create_dir_all(&dir).map_err(|e| format!("couldn't make the folder: {e}"))?;
        return Ok(dir);
    }
    Err("couldn't make the folder".into())
}

/// Removes the scratch folders that are empty and that no session uses.
/// Returns how many went.
/// `used`: the folders the sessions work in.
pub fn prune_empty_except(used: HashSet<PathBuf>) -> usize {
    prune_empty_in(&root(), used)
}

/// The folders a launch never removes even when empty: every session's
/// folder and every saved automation's (a task proposed from a chat that
/// wrote nothing yet runs there after that chat is deleted).
pub fn kept_at_launch(sessions: &HashMap<String, Session>, automations: &[Automation]) -> HashSet<PathBuf> {
    sessions
        .values()
        .map(|s| s.workdir.clone())
        .chain(automation_users(automations).into_iter().flat_map(|u| u.paths))
        .collect()
}

fn prune_empty_in(root: &Path, used: HashSet<PathBuf>) -> usize {
    let Ok(rd) = std::fs::read_dir(root) else { return 0 };
    let mut n = 0;
    for e in rd.flatten() {
        let path = e.path();
        // only plain folders directly under the root; links are left alone
        if !e.file_type().map(|t| t.is_dir()).unwrap_or(false) || used.contains(&path) {
            continue;
        }
        let empty = std::fs::read_dir(&path).map(|mut d| d.next().is_none()).unwrap_or(false);
        if empty && std::fs::remove_dir(&path).is_ok() {
            n += 1;
        }
    }
    n
}

// ---------- Settings → Data: leftover folders ----------

/// A session or a saved automation as far as the leftover list cares: the
/// folders it works in (a session's own and the ones added to it, an
/// automation's folder) and whether it is still live. An archived session is
/// not, unless something of it runs right now (a side question); a switched
/// off automation is not either.
#[derive(Clone, Debug)]
pub struct User {
    pub title: String,
    pub live: bool,
    pub paths: Vec<PathBuf>,
    pub automation: bool,
}

/// `running`: the keys of the running map (`<sid>` or `<sid>::<kind>`).
///
/// A branch session works in ~/.renviel/worktrees/…, but its repository (and
/// the folder it started in) is where the `.git` and the commits are, and the
/// worktree's `.git` file points there. Trashing that folder would break the
/// session even while it is archived (unarchived, it would find a dead link),
/// so those folders count as used by any branch session that still exists,
/// archived or not.
pub fn users_of(sessions: &HashMap<String, Session>, running: &HashSet<String>) -> Vec<User> {
    sessions
        .values()
        .flat_map(|s| {
            let busy = running
                .iter()
                .any(|k| k == &s.id || k.strip_prefix(s.id.as_str()).is_some_and(|r| r.starts_with("::")));
            let mut paths = vec![s.workdir.clone()];
            paths.extend(s.extra_dirs.iter().map(PathBuf::from));
            let own = User { title: s.title.clone(), live: s.archived_at.is_none() || busy, paths, automation: false };
            let repo = s.worktree.as_ref().map(|w| User {
                title: s.title.clone(),
                live: true,
                paths: std::iter::once(w.repo.clone()).chain(w.origin.clone()).collect(),
                automation: false,
            });
            std::iter::once(own).chain(repo)
        })
        .collect()
}

/// The saved automations (`settings.automations`): a scheduled run makes a
/// session in the automation's folder, so a switched-on one uses it as much
/// as a live session does. `~/` is expanded the way the runner's check does.
pub fn automation_users(automations: &[Automation]) -> Vec<User> {
    automations
        .iter()
        .filter(|a| !a.workdir.trim().is_empty())
        .map(|a| User {
            title: a.name.clone(),
            live: a.enabled,
            paths: vec![crate::automations::expand(&a.workdir)],
            automation: true,
        })
        .collect()
}

fn canon(p: &Path) -> PathBuf {
    p.canonicalize().unwrap_or_else(|_| p.to_path_buf())
}

/// `p` is `folder` or somewhere in it (as written or once links resolve)
fn inside(p: &Path, folder: &Path) -> bool {
    p.starts_with(folder) || canon(p).starts_with(canon(folder))
}

/// A scratch folder that still holds something and that no live session uses.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Leftover {
    pub path: String,
    pub name: String,
    /// the titles of the archived sessions that worked in it
    pub archived: Vec<String>,
    /// the names of the switched-off automations set to run in it (both
    /// empty: its sessions were deleted)
    pub automations: Vec<String>,
}

/// at most this many are listed (newest first)
const LIST_MAX: usize = 500;

/// The scratch folders under `root` that hold anything and that no live
/// session works in, newest first (the name starts with the day it was made).
/// Links directly under the root are left out; nothing is followed.
pub fn leftovers_in(root: &Path, users: &[User]) -> Vec<Leftover> {
    let Ok(rd) = std::fs::read_dir(root) else { return Vec::new() };
    let mut out: Vec<Leftover> = Vec::new();
    for e in rd.flatten() {
        // DirEntry::file_type doesn't follow a link
        if !e.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let path = e.path();
        let holds = std::fs::read_dir(&path).map(|mut d| d.next().is_some()).unwrap_or(false);
        if !holds {
            continue;
        }
        let mine: Vec<&User> = users.iter().filter(|u| u.paths.iter().any(|p| inside(p, &path))).collect();
        if mine.iter().any(|u| u.live) {
            continue;
        }
        let titles = |automation: bool| {
            let mut v: Vec<String> = mine.iter().filter(|u| u.automation == automation).map(|u| u.title.clone()).collect();
            v.sort();
            v.dedup();
            v
        };
        out.push(Leftover {
            name: e.file_name().to_string_lossy().into_owned(),
            path: path.to_string_lossy().into_owned(),
            archived: titles(false),
            automations: titles(true),
        });
    }
    out.sort_by(|a, b| b.name.cmp(&a.name));
    out.truncate(LIST_MAX);
    out
}

/// `path` as one of `root`'s own folders: absolute, no `.` or `..`, a real
/// folder (not a link) whose parent is `root` both as written and once links
/// resolve. Anything else (the root itself, a deeper folder, a path that
/// leaves the root through a link) is refused.
pub fn listed(root: &Path, path: &str) -> Result<PathBuf, String> {
    let bad = || "not a scratch folder".to_string();
    let p = PathBuf::from(path);
    if !p.is_absolute() || p.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return Err(bad());
    }
    if p.parent() != Some(root) || !std::fs::symlink_metadata(&p).is_ok_and(|m| m.is_dir()) {
        return Err(bad());
    }
    let real_root = root.canonicalize().map_err(|_| bad())?;
    let real = p.canonicalize().map_err(|_| bad())?;
    if real.parent() != Some(real_root.as_path()) {
        return Err(bad());
    }
    Ok(p)
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct Trashed {
    pub removed: Vec<String>,
    pub failed: usize,
    /// why the first one that stayed did
    pub error: Option<String>,
}

/// Moves each listed folder away with `remove` (the OS Trash: [`trash`]) after
/// checking it again: one of `root`'s own folders ([`listed`]) that no live
/// session or switched-on automation uses. A refused or failed one stays and
/// is counted.
pub fn trash_listed(root: &Path, paths: &[String], users: &[User], remove: impl Fn(&Path) -> Result<(), String>) -> Trashed {
    let mut out = Trashed::default();
    for path in paths {
        let res = listed(root, path).and_then(|p| {
            if let Some(u) = users.iter().find(|u| u.live && u.paths.iter().any(|x| inside(x, &p))) {
                return Err(if u.automation { "an automation runs in this folder" } else { "a session uses this folder" }.into());
            }
            remove(&p)
        });
        match res {
            Ok(()) => out.removed.push(path.clone()),
            Err(e) => {
                out.failed += 1;
                out.error.get_or_insert(e);
            }
        }
    }
    out
}

/// Moves `p` to the Trash (NSFileManager, which moves the item itself into
/// the Trash and never follows a link). Returns where it went. Nothing is
/// deleted for good here: on an error `p` stays as it was.
#[cfg(target_os = "macos")]
pub fn trash(p: &Path) -> Result<Option<PathBuf>, String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let url = NSURL::fileURLWithPath_isDirectory(&NSString::from_str(&p.to_string_lossy()), true);
    let mut went = None;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, Some(&mut went))
        .map_err(|e| e.localizedDescription().to_string())?;
    Ok(went.and_then(|u| u.path()).map(|s| PathBuf::from(s.to_string())))
}

/// Moves `p` to the Recycle Bin (the shell's delete with undo, no progress
/// or error window). When the item doesn't fit in the bin the shell asks
/// before it deletes it for good (`FOF_WANTNUKEWARNING`).
#[cfg(target_os = "windows")]
pub fn trash(p: &Path) -> Result<Option<PathBuf>, String> {
    use windows_sys::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING, FO_DELETE,
        SHFILEOPSTRUCTW,
    };
    // the shell's list of paths ends with two NULs
    let from: Vec<u16> = p.as_os_str().to_string_lossy().encode_utf16().chain([0, 0]).collect();
    let mut op = SHFILEOPSTRUCTW {
        hwnd: std::ptr::null_mut(),
        wFunc: FO_DELETE,
        pFrom: from.as_ptr(),
        pTo: std::ptr::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT | FOF_WANTNUKEWARNING) as u16,
        fAnyOperationsAborted: 0,
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: std::ptr::null(),
    };
    // SAFETY: `op` and the list it points at outlive the call
    let rc = unsafe { SHFileOperationW(&mut op) };
    if rc != 0 {
        return Err(format!("couldn't move it to the Recycle Bin (error {rc:#x})"));
    }
    if op.fAnyOperationsAborted != 0 || std::fs::symlink_metadata(p).is_ok() {
        return Err("the folder stayed".into());
    }
    Ok(None)
}

/// Settings → Data: the scratch folders that still hold files and that no
/// live session uses.
#[tauri::command(async)]
pub(crate) fn list_scratch_leftovers(state: State<AppState>) -> Vec<Leftover> {
    leftovers_in(&root(), &users_now(&state))
}

/// One listed scratch folder's size, counted off the UI thread and capped;
/// links are not followed.
#[tauri::command(async)]
pub(crate) fn scratch_disk_size(path: String) -> Result<DiskSize, String> {
    Ok(disk_size(&listed(&root(), &path)?))
}

/// Moves the given scratch folders to the Trash (the person confirmed in the
/// UI); each is checked again first ([`trash_listed`]).
#[tauri::command(async)]
pub(crate) fn trash_scratch_folders(paths: Vec<String>, state: State<AppState>) -> Trashed {
    // a session that couldn't be read may work in one of them
    if crate::store::sessions_unread() {
        return Trashed { failed: paths.len(), ..Default::default() };
    }
    let users = users_now(&state);
    trash_listed(&root(), &paths, &users, |p| trash(p).map(|_| ()))
}

/// the sessions and the saved automations now (store, then running: the
/// order `refuse_while_running` takes)
fn users_now(state: &State<AppState>) -> Vec<User> {
    let store = state.store.lock().unwrap();
    let running: HashSet<String> = state.running.lock().unwrap().keys().cloned().collect();
    let mut users = users_of(&store.sessions, &running);
    users.extend(automation_users(&store.settings.automations));
    users
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_a_fresh_folder_under_the_root() {
        let a = make().unwrap();
        let b = make().unwrap();
        assert_ne!(a, b);
        assert!(a.starts_with(root()) && a.is_dir() && b.is_dir());
        let name = a.file_name().unwrap().to_string_lossy().to_string();
        assert_eq!(name.len(), "2026-10-26-abcdef".len(), "{name}");
        std::fs::remove_dir(&a).ok();
        std::fs::remove_dir(&b).ok();
    }

    #[test]
    fn a_launch_removes_only_empty_unused_folders() {
        let root = std::env::temp_dir().join(format!("renviel-scratch-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let empty = root.join("2026-10-26-aaaaaa");
        let used = root.join("2026-10-26-bbbbbb");
        let full = root.join("2026-10-26-cccccc");
        for d in [&empty, &used, &full] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(full.join("notes.md"), "kept").unwrap();
        let n = prune_empty_in(&root, HashSet::from([used.clone()]));
        assert_eq!(n, 1);
        assert!(!empty.exists() && used.exists() && full.exists());
        // an automation's folder stays too, with no session left in it
        let auto = root.join("2026-10-26-dddddd");
        std::fs::create_dir_all(&auto).unwrap();
        let kept = kept_at_launch(&HashMap::new(), &[automation("Nightly", &auto.to_string_lossy(), false)]);
        assert_eq!(prune_empty_in(&root, kept), 1);
        assert!(auto.exists() && !used.exists());
        std::fs::remove_dir_all(&root).ok();
    }

    fn session(id: &str, title: &str, workdir: &Path, extra: &[&Path], archived: bool) -> (String, Session) {
        let s: Session = serde_json::from_value(serde_json::json!({
            "id": id, "title": title, "workdir": workdir, "profile_id": "p", "messages": [], "handoffs": [],
            "created_at": 0, "updated_at": 0,
            "extra_dirs": extra.iter().map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>(),
            "archived_at": if archived { Some(1) } else { None },
        }))
        .unwrap();
        (id.to_string(), s)
    }

    /// a fresh temp folder; the canonical path, so `/var` → `/private/var` on macOS
    /// doesn't make every path look like it leaves the root
    fn temp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("renviel-scratch-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }

    #[test]
    fn leftovers_are_folders_with_files_that_no_live_session_uses() {
        let base = temp("left");
        let root = base.join("scratch");
        let outside = base.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("keep.txt"), "not ours").unwrap();
        let [empty, live, extra, archived, orphan] =
            ["2026-10-01-aaaaaa", "2026-10-02-bbbbbb", "2026-10-03-cccccc", "2026-10-04-dddddd", "2026-10-05-eeeeee"].map(|n| root.join(n));
        for d in [&empty, &live, &extra, &archived, &orphan] {
            std::fs::create_dir_all(d).unwrap();
        }
        for d in [&live, &extra, &archived] {
            std::fs::write(d.join("notes.md"), "x").unwrap();
        }
        // only a folder inside counts as holding something
        std::fs::create_dir_all(orphan.join("src")).unwrap();
        std::fs::write(root.join("stray.txt"), "a file, not a folder").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, root.join("2026-10-06-ffffff")).unwrap();

        let sessions = HashMap::from([
            session("a", "Live one", &live, &[], false),
            session("b", "Elsewhere", &base, &[&extra.join("notes.md")], false),
            session("c", "Old plan", &archived, &[], true),
            session("d", "Another old one", &archived.join("sub"), &[], true),
        ]);
        let users = users_of(&sessions, &HashSet::new());
        let got = leftovers_in(&root, &users);
        let names: Vec<&str> = got.iter().map(|l| l.name.as_str()).collect();
        assert_eq!(names, ["2026-10-05-eeeeee", "2026-10-04-dddddd"], "{got:?}");
        assert!(got[0].archived.is_empty());
        assert_eq!(got[1].archived, ["Another old one", "Old plan"]);
        assert_eq!(got[1].path, archived.to_string_lossy());

        // a branch session works in its own worktree, but its repository (or
        // the folder it started in) is the scratch folder: that one stays,
        // archived or not (the worktree's link points into it)
        let branch = base.join("worktrees").join("wt");
        for archived in [false, true] {
            for (repo, origin) in [(&orphan, None), (&base, Some(&orphan))] {
                let mut with_branch = sessions.clone();
                let (id, mut s) = session("e", "On a branch", &branch, &[], archived);
                s.worktree = Some(crate::model::Worktree {
                    repo: repo.clone(),
                    branch: "renviel/x".into(),
                    base: "main".into(),
                    origin: origin.cloned(),
                });
                with_branch.insert(id, s);
                let got = leftovers_in(&root, &users_of(&with_branch, &HashSet::new()));
                let names: Vec<&str> = got.iter().map(|l| l.name.as_str()).collect();
                assert_eq!(names, ["2026-10-04-dddddd"], "archived {archived}: {got:?}");
            }
        }

        // an archived session whose side question runs right now is live
        let busy = users_of(&sessions, &HashSet::from(["c::side".to_string()]));
        assert_eq!(leftovers_in(&root, &busy).len(), 1);
        // a key that only starts with the id is another session's
        let other = users_of(&sessions, &HashSet::from(["cx".to_string()]));
        assert_eq!(leftovers_in(&root, &other).len(), 2);
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn only_the_roots_own_real_folders_can_be_removed() {
        let base = temp("listed");
        let root = base.join("scratch");
        let own = root.join("2026-10-01-aaaaaa");
        let deep = own.join("inner");
        std::fs::create_dir_all(&deep).unwrap();
        let outside = base.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        let s = |p: &Path| p.to_string_lossy().to_string();

        assert_eq!(listed(&root, &s(&own)), Ok(own.clone()));
        for bad in [
            s(&root),
            s(&deep),
            s(&outside),
            s(&base),
            format!("{}/../outside", s(&root)),
            "2026-10-01-aaaaaa".to_string(),
            s(&root.join("2026-10-09-missing")),
        ] {
            assert!(listed(&root, &bad).is_err(), "{bad}");
        }
        #[cfg(unix)]
        {
            // a link in the root, to a folder outside it, is never one
            let link = root.join("2026-10-02-bbbbbb");
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            assert!(listed(&root, &s(&link)).is_err());
            // nor is a folder reached through a link to the root
            let alias = base.join("alias");
            std::os::unix::fs::symlink(&root, &alias).unwrap();
            assert!(listed(&root, &s(&alias.join("2026-10-01-aaaaaa"))).is_err());
        }
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn trashing_checks_each_folder_again_and_counts_what_stayed() {
        let base = temp("trash");
        let root = base.join("scratch");
        let [gone, live, broken] = ["2026-10-01-aaaaaa", "2026-10-02-bbbbbb", "2026-10-03-cccccc"].map(|n| root.join(n));
        for d in [&gone, &live, &broken] {
            std::fs::create_dir_all(d).unwrap();
            std::fs::write(d.join("f.txt"), "x").unwrap();
        }
        let outside = base.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        let sessions = HashMap::from([session("a", "Live", &live, &[], false)]);
        let users = users_of(&sessions, &HashSet::new());
        let s = |p: &Path| p.to_string_lossy().to_string();
        let asked = std::cell::RefCell::new(Vec::new());
        let out = trash_listed(&root, &[s(&gone), s(&live), s(&outside), s(&broken)], &users, |p| {
            asked.borrow_mut().push(p.to_path_buf());
            if p == broken {
                return Err("the Trash said no".into());
            }
            std::fs::remove_dir_all(p).map_err(|e| e.to_string())
        });
        // the live one and the one outside never reach the remover
        assert_eq!(*asked.borrow(), [gone.clone(), broken.clone()]);
        assert_eq!(out.removed, [s(&gone)]);
        assert_eq!(out.failed, 3);
        assert_eq!(out.error.as_deref(), Some("a session uses this folder"));
        assert!(!gone.exists() && live.exists() && outside.exists() && broken.exists());
        std::fs::remove_dir_all(&base).ok();
    }

    fn automation(name: &str, workdir: &str, enabled: bool) -> Automation {
        serde_json::from_value(serde_json::json!({
            "id": name, "name": name, "prompt": "p", "profile_id": "p", "workdir": workdir,
            "schedule": { "kind": "daily", "time": "09:00" }, "enabled": enabled,
        }))
        .unwrap()
    }

    #[test]
    fn a_saved_automation_keeps_its_folder_or_is_named() {
        let base = temp("auto");
        let root = base.join("scratch");
        let [on, off, free] = ["2026-10-01-aaaaaa", "2026-10-02-bbbbbb", "2026-10-03-cccccc"].map(|n| root.join(n));
        for d in [&on, &off, &free] {
            std::fs::create_dir_all(d.join("src")).unwrap();
        }
        let s = |p: &Path| p.to_string_lossy().to_string();
        // a task proposed from a no-project chat: the session that made it is
        // gone, the automation still runs in its folder (here a folder inside)
        let mut users = automation_users(&[
            automation("Nightly report", &s(&on.join("src")), true),
            automation("Weekly digest", &s(&off), false),
            automation("Blank", "  ", true),
        ]);
        assert_eq!(users.len(), 2);
        users.extend(users_of(&HashMap::from([session("a", "Old plan", &off, &[], true)]), &HashSet::new()));
        let got = leftovers_in(&root, &users);
        let names: Vec<&str> = got.iter().map(|l| l.name.as_str()).collect();
        assert_eq!(names, ["2026-10-03-cccccc", "2026-10-02-bbbbbb"], "{got:?}");
        assert!(got[0].archived.is_empty() && got[0].automations.is_empty());
        assert_eq!(got[1].archived, ["Old plan"]);
        assert_eq!(got[1].automations, ["Weekly digest"]);

        // the move checks again: the switched-on one's folder never reaches the remover
        let asked = std::cell::RefCell::new(Vec::new());
        let out = trash_listed(&root, &[s(&on), s(&off)], &users, |p| {
            asked.borrow_mut().push(p.to_path_buf());
            Ok(())
        });
        assert_eq!(*asked.borrow(), std::slice::from_ref(&off));
        assert_eq!(out.failed, 1);
        assert_eq!(out.error.as_deref(), Some("an automation runs in this folder"));

        // `~/` means the home folder, as the runner reads it
        let home = automation_users(&[automation("Home", "~/.renviel/scratch/x", true)]);
        assert_eq!(home[0].paths, [dirs::home_dir().unwrap().join(".renviel/scratch/x")]);
        std::fs::remove_dir_all(&base).ok();
    }

    /// The real Trash: a folder holding a link to a file outside it goes, the
    /// file the link names stays. Puts one small folder in the Trash of the
    /// account that runs it and takes it out again. Run by hand:
    /// `cargo test scratch::tests::the_os_trash_takes_the_folder_not_what_links_name -- --ignored`
    #[test]
    #[ignore]
    #[cfg(target_os = "macos")]
    fn the_os_trash_takes_the_folder_not_what_links_name() {
        let base = temp("os-trash");
        let folder = base.join("2026-10-01-aaaaaa");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("own.txt"), "mine").unwrap();
        let target = base.join("target.txt");
        std::fs::write(&target, "not mine").unwrap();
        std::os::unix::fs::symlink(&target, folder.join("link")).unwrap();
        let went = trash(&folder).unwrap().expect("the Trash says where it went");
        assert!(!folder.exists());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "not mine");
        assert_eq!(std::fs::read_to_string(went.join("own.txt")).unwrap(), "mine");
        std::fs::remove_dir_all(&went).unwrap();
        std::fs::remove_dir_all(&base).ok();
    }
}
