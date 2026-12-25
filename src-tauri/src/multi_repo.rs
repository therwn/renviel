//! Source control for every repository a session works in.
//!
//! A session's extra folders (`Session.extra_dirs`, tracked per turn by
//! multi_folder.rs) are often repositories of their own: a server beside its
//! client, a shared library. The Changes panel's Source Control used to show
//! the session's own folder only, so the agent's edits in a second repository
//! had to be committed in a terminal. Now the panel shows one block per git
//! repository among the session's own folder and its extra folders (`repos`),
//! and each command the panel uses (status, commit, push, pull request, the
//! pull-request panel's reads and merge, the AI commit / PR text) takes an
//! optional `folder` naming the block (`resolve`). Without `folder` every
//! command acts on the session's own folder, exactly as before.
//!
//! The webview never names an arbitrary folder: `folder` must be the session's
//! own folder or one of its extra folders, compared as canonical paths the way
//! multi_folder.rs keys them, and anything else is refused. What runs is
//! unchanged per repository: gitops' consent before a commit or push
//! (`check_consent`, remembered per repository), the read-only status, and a
//! running turn of the session still refuses a commit or a merge in any of its
//! repositories (the agent may be writing in all of them).

use crate::gitops;
use crate::model::Worktree;
use crate::multi_folder::{canonical_dir, MAX_FOLDERS};
use crate::{AppState, SharedStore};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::State;

/// The words for a folder the session doesn't hold.
const NOT_ONE: &str = "that folder isn't one of this session's folders";

/// The folder a source-control command acts on.
#[derive(Debug)]
pub struct Target {
    pub dir: PathBuf,
    /// the session's own branch folder (its base is a pull request's target);
    /// None for an extra folder
    pub worktree: Option<Worktree>,
    /// one of the session's extra folders, not its own
    pub extra: bool,
}

impl Target {
    /// A checkout gh can't move to the base branch after a merge
    /// (github::merge deletes the branch itself there): the session on its
    /// own branch, or an extra folder that is a linked worktree.
    pub fn in_worktree(&self) -> bool {
        if self.extra {
            linked_worktree(&self.dir)
        } else {
            self.worktree.is_some()
        }
    }
}

/// What a source-control command of a session acts on: its own folder when
/// `folder` is left out (or names it), else one of its extra folders. A
/// relative path, a folder that is gone and any folder the session doesn't
/// list (a sub-folder of one included) are refused.
pub fn resolve(workdir: &Path, worktree: Option<Worktree>, extra_dirs: &[String], folder: Option<&str>) -> Result<Target, String> {
    let Some(raw) = folder.map(str::trim).filter(|f| !f.is_empty()) else {
        return Ok(Target { dir: workdir.to_path_buf(), worktree, extra: false });
    };
    // a relative path would be read from the app's own working folder
    let asked = Path::new(raw);
    if !asked.is_absolute() {
        return Err(NOT_ONE.into());
    }
    let asked = canonical_dir(asked).ok_or("that folder isn't there any more")?;
    if canonical_dir(workdir).is_some_and(|own| own == asked) {
        return Ok(Target { dir: workdir.to_path_buf(), worktree, extra: false });
    }
    // an extra folder means what it means to the CLI: a relative one is read
    // from the session's folder (multi_folder::plan)
    let listed = extra_dirs.iter().any(|d| canonical_dir(&workdir.join(d.trim())).is_some_and(|c| c == asked));
    if !listed {
        return Err(NOT_ONE.into());
    }
    Ok(Target { dir: asked, worktree: None, extra: true })
}

/// One repository the panel shows a block for.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct RepoBlock {
    /// the folder its commands name; None = the session's own folder (the
    /// commands then take no `folder`, as before)
    pub folder: Option<String>,
    /// the repository's top folder; None = the session's own folder isn't in one
    pub root: Option<String>,
    /// see [`Target::in_worktree`] (the merge dialog's wording follows it)
    pub worktree: bool,
}

/// `dir` is a linked worktree (`git worktree add`), not a repository's main
/// checkout: its own git folder isn't the common one.
fn linked_worktree(dir: &Path) -> bool {
    let Ok(o) = gitops::git(dir, &["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"], gitops::LOCAL) else {
        return false;
    };
    let mut lines = o.stdout.lines().map(str::trim);
    match (o.ok, lines.next(), lines.next()) {
        (true, Some(own), Some(common)) => !own.is_empty() && own != common,
        _ => false,
    }
}

/// A repository's top folder, spelled the same way for every folder in it.
fn top_of(dir: &Path) -> Option<PathBuf> {
    gitops::repo_root(dir).map(|r| canonical_dir(&r).unwrap_or(r))
}

/// The blocks: the session's own folder first (also when it isn't in a
/// repository: the panel says so, as before), then each extra folder inside a
/// git work tree in the session's order, one block per repository: a folder
/// in a repository already shown (the session's own, an earlier extra folder)
/// adds none, and neither does a folder outside any repository. At most
/// `MAX_FOLDERS` extra repositories, as many as a turn tracks.
pub fn repos(workdir: &Path, own_worktree: bool, extra_dirs: &[String]) -> Vec<RepoBlock> {
    let own_root = top_of(workdir);
    let text = |p: &Path| p.to_string_lossy().into_owned();
    let mut out = vec![RepoBlock { folder: None, root: own_root.as_deref().map(text), worktree: own_worktree }];
    let mut seen: Vec<PathBuf> = own_root.into_iter().collect();
    for raw in extra_dirs {
        if out.len() > MAX_FOLDERS {
            break;
        }
        let Some(dir) = canonical_dir(&workdir.join(raw.trim())) else { continue };
        // nothing to commit outside a repository: no block
        let Some(root) = top_of(&dir) else { continue };
        if seen.contains(&root) {
            continue;
        }
        out.push(RepoBlock { folder: Some(text(&dir)), root: Some(text(&root)), worktree: linked_worktree(&dir) });
        seen.push(root);
    }
    out
}

/// The session's own folder, its branch folder and its extra folders, copied
/// under the store lock (the filesystem is read after it is released).
fn folders(store: &SharedStore, session_id: &str) -> Result<(PathBuf, Option<Worktree>, Vec<String>), String> {
    let store = store.lock().unwrap();
    let s = store.sessions.get(session_id).ok_or("session not found")?;
    Ok((s.workdir.clone(), s.worktree.clone(), s.extra_dirs.clone()))
}

/// [`resolve`] for a stored session: what a panel command acts on.
pub(crate) fn session_target(store: &SharedStore, session_id: &str, folder: Option<&str>) -> Result<Target, String> {
    let (wd, wt, extra) = folders(store, session_id)?;
    resolve(&wd, wt, &extra, folder)
}

/// The repositories the Changes panel shows a block for ([`repos`]). Cheap: a
/// `rev-parse` per folder, no status walk (each block reads its own status).
#[tauri::command(async)]
pub(crate) fn git_repos(session_id: String, state: State<AppState>) -> Result<Vec<RepoBlock>, String> {
    let (wd, wt, extra) = folders(&state.store, &session_id)?;
    Ok(repos(&wd, wt.is_some(), &extra))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitops::{git, LOCAL};

    /// a scratch folder of its own per test (they run side by side)
    fn scratch(name: &str) -> PathBuf {
        let tmp = std::env::temp_dir().join(format!("renviel-multi-repo-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        canonical_dir(&tmp).unwrap()
    }

    fn g(dir: &Path, args: &[&str]) -> String {
        let o = git(dir, args, LOCAL).unwrap();
        assert!(o.ok, "git {args:?}: {}", o.stderr);
        o.stdout
    }

    /// a repository with one commit on `main`
    fn repo(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        g(dir, &["init", "-q", "-b", "main"]);
        g(dir, &["config", "user.email", "t@example.com"]);
        g(dir, &["config", "user.name", "T"]);
        std::fs::write(dir.join("README.md"), "hi\n").unwrap();
        g(dir, &["add", "-A"]);
        g(dir, &["commit", "-q", "-m", "first"]);
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn one_block_per_repository_the_sessions_own_first() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("blocks");
        let (own, api, plain, other) = (tmp.join("own"), tmp.join("api"), tmp.join("plain"), tmp.join("other"));
        repo(&own);
        repo(&api);
        repo(&other);
        std::fs::create_dir_all(own.join("docs")).unwrap();
        std::fs::create_dir_all(api.join("pkg")).unwrap();
        std::fs::create_dir_all(&plain).unwrap();
        // a branch folder of `other`: a repository of its own, which gh can't switch
        g(&other, &["worktree", "add", "-q", "-b", "side", &s(&tmp.join("other-wt"))]);
        let extra = vec![
            s(&own.join("docs")),       // inside the session's own repository
            s(&api),                    // a repository: a block
            format!("{}/", s(&api)),    // the same folder spelled again
            s(&api.join("pkg")),        // inside a repository already shown
            s(&plain),                  // no repository: no block
            s(&tmp.join("gone")),       // not there
            "../other-wt".to_string(),  // relative: from the session's folder
        ];
        let blocks = repos(&own, false, &extra);
        assert_eq!(
            blocks,
            vec![
                RepoBlock { folder: None, root: Some(s(&own)), worktree: false },
                RepoBlock { folder: Some(s(&api)), root: Some(s(&api)), worktree: false },
                RepoBlock { folder: Some(s(&tmp.join("other-wt"))), root: Some(s(&tmp.join("other-wt"))), worktree: true },
            ]
        );
        // only the session's own repository: one block, as before
        assert_eq!(repos(&own, true, &[s(&plain), s(&own.join("docs"))]).len(), 1);
        // the session's own folder outside a repository still comes first
        let blocks = repos(&plain, false, &[s(&api)]);
        assert_eq!(blocks[0], RepoBlock { folder: None, root: None, worktree: false });
        assert_eq!(blocks[1].root.as_deref(), Some(&*s(&api)));
        // a non-repository extra folder alone adds nothing
        assert_eq!(repos(&own, false, &[s(&plain)]), vec![RepoBlock { folder: None, root: Some(s(&own)), worktree: false }]);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn a_folder_outside_the_session_is_refused() {
        let tmp = scratch("refuse");
        let (own, api, other) = (tmp.join("own"), tmp.join("api"), tmp.join("other"));
        for d in [&own, &api.join("pkg"), &other] {
            std::fs::create_dir_all(d).unwrap();
        }
        let wt = Worktree { repo: own.clone(), branch: "renviel/x".into(), base: "main".into(), origin: None };
        let extra = vec![s(&api)];
        let at = |folder: Option<&str>| resolve(&own, Some(wt.clone()), &extra, folder);

        // the session's own folder, named or not, keeps its branch folder
        for f in [None, Some(""), Some(&*s(&own))] {
            let t = at(f).unwrap();
            assert!(!t.extra && t.dir == own && t.worktree.is_some(), "{f:?}");
            assert!(t.in_worktree());
        }
        // an extra folder: accepted, also spelled with a trailing slash
        for f in [s(&api), format!("{}/", s(&api))] {
            let t = at(Some(&f)).unwrap();
            assert!(t.extra && t.dir == api && t.worktree.is_none(), "{f}");
        }
        // anything else: another folder, a sub-folder of an extra one, a
        // relative path, a folder that is gone
        for f in [s(&other), s(&api.join("pkg")), "api".to_string(), s(&tmp.join("gone")), s(&tmp)] {
            assert!(at(Some(&f)).is_err(), "{f} was accepted");
        }
        #[cfg(unix)]
        {
            // a link to a listed folder is that folder; a link elsewhere is not
            std::os::unix::fs::symlink(&api, tmp.join("api-link")).unwrap();
            std::os::unix::fs::symlink(&other, tmp.join("other-link")).unwrap();
            assert!(at(Some(&s(&tmp.join("api-link")))).unwrap().extra);
            assert!(at(Some(&s(&tmp.join("other-link")))).is_err());
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A stored session's extra folder reads, commits and is refused in its
    /// own repository only: the session's own repository and a repository the
    /// session doesn't list stay untouched.
    #[test]
    fn an_extra_folder_commits_in_its_own_repository() {
        if !crate::checkpoint::available() {
            return;
        }
        let tmp = scratch("commit");
        let (own, api, other) = (tmp.join("own"), tmp.join("api"), tmp.join("other"));
        repo(&own);
        repo(&api);
        repo(&other);
        g(&api, &["checkout", "-q", "-b", "feat/challenge"]);
        std::fs::write(api.join("routes.ts"), "export {}\n").unwrap();
        std::fs::write(api.join("README.md"), "changed\n").unwrap();
        std::fs::write(other.join("README.md"), "not yours\n").unwrap();
        std::fs::write(own.join("README.md"), "own change\n").unwrap();

        let store: SharedStore = Default::default();
        let mut session = crate::new_session("p".into(), own.clone());
        session.extra_dirs = vec![s(&api)];
        let id = session.id.clone();
        store.lock().unwrap().sessions.insert(id.clone(), session);

        let t = session_target(&store, &id, Some(&s(&api))).unwrap();
        let info = gitops::info(&t.dir, t.worktree.as_ref()).unwrap();
        assert_eq!(info.branch.as_deref(), Some("feat/challenge"));
        assert_eq!(info.files_total, 2);
        assert_eq!(info.root.as_deref().map(Path::new).and_then(canonical_dir), Some(api.clone()));
        assert_eq!(info.base.as_deref(), Some("main"));
        assert!(!t.in_worktree());

        gitops::commit_all(&t.dir, "Add the challenge route", None).unwrap();
        assert_eq!(g(&api, &["log", "-1", "--format=%s"]).trim(), "Add the challenge route");
        assert!(g(&api, &["status", "--porcelain"]).trim().is_empty());
        // the session's own repository still has its change, uncommitted
        assert_eq!(g(&own, &["log", "-1", "--format=%s"]).trim(), "first");
        assert!(!g(&own, &["status", "--porcelain"]).trim().is_empty());

        // a repository the session doesn't list: refused before git runs
        assert!(session_target(&store, &id, Some(&s(&other))).is_err());
        assert!(!g(&other, &["status", "--porcelain"]).trim().is_empty());
        assert!(session_target(&store, "no-such-session", None).is_err());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Every command the panel calls with a `folder` checks it here first (a
    /// rewritten command that forgot would act on any folder the webview names).
    #[test]
    fn every_panel_command_checks_its_folder() {
        let main = include_str!("main.rs");
        for name in [
            "git_status",
            "git_commit",
            "git_push",
            "git_pr",
            "git_pr_panel",
            "git_pr_failing_logs",
            "git_pr_review_feedback",
            "git_pr_merge",
            "draft_git_text",
        ] {
            let at = main.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("no fn {name}"));
            let body = &main[at..];
            let body = &body[..body.find("\n}\n").unwrap_or(body.len())];
            assert!(body.contains("folder: Option<String>"), "{name} takes no folder");
            assert!(body.contains("multi_repo::session_target("), "{name} doesn't check its folder");
        }
        assert!(main.contains("multi_repo::git_repos,"), "git_repos isn't registered");
    }
}
