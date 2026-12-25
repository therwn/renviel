//! Settings → Storage (owner, 2026-11-27): where sessions take space on this
//! computer, per provider. Three kinds of area:
//! - `app`: Renviel's own data folder (~/.renviel) without the two below:
//!   session files, attachments, checkpoints, handoff notes, visuals, the rest;
//! - `account`: each account's CLI folder (its own under ~/.renviel/profiles,
//!   or the CLI's real one for "Use my CLI setup"), split into conversations,
//!   logs & cache, plugins & skills, the rest — by the name of the first
//!   folder or file that says which (`category`);
//! - `cli`: the CLIs Renviel installed (~/.renviel/cli), per provider.
//!
//! Plus the largest sessions: a session's own file, its handoff notes and
//! visuals, and every CLI file whose name carries its CLI session id.
//! Read-only: nothing is deleted or moved. Sizes are file lengths (what
//! Finder / Explorer call "size"), symlinks are not followed, and a folder two
//! accounts share is counted once.

use crate::model::{Profile, Provider};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Part {
    pub key: String,
    pub bytes: u64,
}

#[derive(Serialize, Debug, Clone)]
pub struct Area {
    /// "app" | "account" | "cli"
    pub kind: &'static str,
    /// the profile id(s) for an account area, else the kind
    pub ids: Vec<String>,
    pub provider: Option<Provider>,
    pub path: String,
    /// the CLI's own folder (Use my CLI setup): the person's other use of the
    /// CLI is in it too
    pub shared: bool,
    pub bytes: u64,
    pub parts: Vec<Part>,
}

#[derive(Serialize, Debug, Clone)]
pub struct SessionSize {
    pub id: String,
    pub title: String,
    pub provider: Option<Provider>,
    pub bytes: u64,
}

#[derive(Serialize, Debug, Clone)]
pub struct DiskUsage {
    pub areas: Vec<Area>,
    /// the largest sessions, largest first
    pub sessions: Vec<SessionSize>,
    pub total: u64,
}

/// What the scan needs of a session.
pub struct SessionRef {
    pub id: String,
    pub title: String,
    pub profile_id: String,
    pub cli_session_id: Option<String>,
}

/// How many sessions the list shows.
pub const TOP_SESSIONS: usize = 12;

/// Every regular file under `dir` with its length; symlinks are not followed.
fn walk(dir: &Path, depth: u32, f: &mut dyn FnMut(&Path, u64)) {
    if depth > 48 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        // DirEntry::file_type doesn't follow a symlink
        let Ok(ft) = e.file_type() else { continue };
        let p = e.path();
        if ft.is_dir() {
            walk(&p, depth + 1, f);
        } else if ft.is_file() {
            if let Ok(md) = e.metadata() {
                f(&p, md.len());
            }
        }
    }
}

/// Which part of an account's CLI folder a file belongs to, by the first
/// component of its path (under `home`) that names one; "other" otherwise.
pub fn category(rel: &Path) -> &'static str {
    const CONVERSATIONS: &[&str] = &[
        "projects", "sessions", "archived_sessions", "storage", "history", "thread_history", "conversations", "chats", "todos",
        "file-history", "transcripts", "generated_images", "snapshot",
    ];
    const CACHE: &[&str] = &["cache", "log", "tmp", "shell_snapshots", "shell-snapshots", "statsig", "telemetry", "debug", "backups", "models_cache"];
    const EXTENSIONS: &[&str] = &["plugins", "skills", "extensions", "mcp", "commands", "agents"];
    for c in rel.components() {
        let Component::Normal(name) = c else { continue };
        let n = name.to_string_lossy().trim_start_matches('.').to_lowercase();
        let has = |list: &[&str]| list.iter().any(|k| n.starts_with(k));
        if has(CONVERSATIONS) {
            return "conversations";
        }
        if has(CACHE) {
            return "cache";
        }
        if has(EXTENSIONS) {
            return "extensions";
        }
    }
    "other"
}

/// The CLI folder an account's files are in: its own home, else the CLI's
/// real one (OpenCode's is the `opencode` folder of ~/.local/share, not all of it).
pub fn account_dir(p: &Profile) -> (PathBuf, bool) {
    match &p.home_dir {
        Some(h) => (h.clone(), false),
        None => {
            let d = p.provider.default_home();
            (if p.provider == Provider::OpenCode { d.join("opencode") } else { d }, true)
        }
    }
}

/// The provider an installed package belongs to (`@openai/codex-darwin-arm64` → Codex).
fn package_provider(pkg: &str) -> Option<Provider> {
    Provider::all().iter().copied().find(|p| {
        crate::installer::npm_package(*p).is_some_and(|name| pkg == name || pkg.starts_with(&format!("{name}-")))
            || (*p == Provider::OpenCode && pkg.starts_with("opencode-"))
    })
}

fn add(parts: &mut Vec<Part>, key: &str, bytes: u64) {
    match parts.iter_mut().find(|p| p.key == key) {
        Some(p) => p.bytes += bytes,
        None => parts.push(Part { key: key.into(), bytes }),
    }
}

fn finish(parts: &mut Vec<Part>) -> u64 {
    parts.retain(|p| p.bytes > 0);
    parts.sort_by(|a, b| b.bytes.cmp(&a.bytes).then(a.key.cmp(&b.key)));
    parts.iter().map(|p| p.bytes).sum()
}

/// The CLI session id a file name carries: the whole stem, or the UUID it
/// ends with (Codex's `rollout-<time>-<uuid>.jsonl`); also a folder named so
/// (Claude's `<id>/subagents/…`).
fn ids_in<'a>(rel: &'a Path) -> impl Iterator<Item = String> + 'a {
    rel.components().filter_map(|c| match c {
        Component::Normal(n) => Some(n.to_string_lossy().to_string()),
        _ => None,
    }).flat_map(|name| {
        let stem = name.split('.').next().unwrap_or("").to_string();
        let tail = (stem.len() > 36).then(|| stem[stem.len() - 36..].to_string());
        std::iter::once(stem).chain(tail)
    })
}

pub fn scan(app: &Path, profiles: &[Profile], sessions: &[SessionRef]) -> DiskUsage {
    let provider_of: HashMap<&str, Provider> = profiles.iter().map(|p| (p.id.as_str(), p.provider)).collect();
    let by_cli: HashMap<&str, &str> = sessions
        .iter()
        .filter_map(|s| s.cli_session_id.as_deref().filter(|c| c.len() >= 8).map(|c| (c, s.id.as_str())))
        .collect();
    let mut per_session: HashMap<String, u64> = HashMap::new();
    let mut areas = Vec::new();

    // Renviel's own folder, without the accounts' homes and the installed CLIs
    let profiles_dir = app.join("profiles");
    let cli_dir = app.join("cli");
    let mut parts = Vec::new();
    let own: HashSet<&str> = sessions.iter().map(|s| s.id.as_str()).collect();
    walk(app, 0, &mut |p, len| {
        if p.starts_with(&profiles_dir) || p.starts_with(&cli_dir) {
            return;
        }
        let rel = p.strip_prefix(app).unwrap_or(p);
        let mut comps = rel.components().filter_map(|c| match c {
            Component::Normal(n) => Some(n.to_string_lossy().to_string()),
            _ => None,
        });
        let first = comps.next().unwrap_or_default();
        let key = match first.as_str() {
            "sessions" | "attachments" | "checkpoints" | "handoffs" | "visuals" => first.clone(),
            _ => "other".into(),
        };
        add(&mut parts, &key, len);
        // a session's own file, its handoff notes and visuals
        let sid = match first.as_str() {
            "sessions" => rel.file_stem().map(|s| s.to_string_lossy().to_string()),
            "handoffs" | "visuals" => comps.next(),
            _ => None,
        };
        if let Some(sid) = sid.filter(|s| own.contains(s.as_str())) {
            *per_session.entry(sid).or_default() += len;
        }
    });
    let bytes = finish(&mut parts);
    areas.push(Area { kind: "app", ids: vec!["app".into()], provider: None, path: app.display().to_string(), shared: false, bytes, parts });

    // each account's CLI folder, once per folder
    let mut seen: HashMap<PathBuf, usize> = HashMap::new();
    for prof in profiles {
        let (dir, shared) = account_dir(prof);
        if let Some(&i) = seen.get(&dir) {
            areas[i].ids.push(prof.id.clone());
            continue;
        }
        let mut parts = Vec::new();
        walk(&dir, 0, &mut |p, len| {
            let rel = p.strip_prefix(&dir).unwrap_or(p);
            add(&mut parts, category(rel), len);
            if let Some(sid) = ids_in(rel).find_map(|id| by_cli.get(id.as_str()).copied()) {
                *per_session.entry(sid.to_string()).or_default() += len;
            }
        });
        let bytes = finish(&mut parts);
        seen.insert(dir.clone(), areas.len());
        areas.push(Area {
            kind: "account",
            ids: vec![prof.id.clone()],
            provider: Some(prof.provider),
            path: dir.display().to_string(),
            shared,
            bytes,
            parts,
        });
    }

    // the CLIs Renviel installed, per provider
    let mut parts = Vec::new();
    let modules = cli_dir.join("lib").join("node_modules");
    walk(&cli_dir, 0, &mut |p, len| {
        let key = p
            .strip_prefix(&modules)
            .ok()
            .and_then(|rel| {
                let mut c = rel.components().filter_map(|c| match c {
                    Component::Normal(n) => Some(n.to_string_lossy().to_string()),
                    _ => None,
                });
                let a = c.next()?;
                let pkg = if a.starts_with('@') { format!("{a}/{}", c.next()?) } else { a };
                package_provider(&pkg)
            })
            .map(|p| p.as_str().to_string())
            .unwrap_or_else(|| "other".into());
        add(&mut parts, &key, len);
    });
    let bytes = finish(&mut parts);
    if bytes > 0 {
        areas.push(Area { kind: "cli", ids: vec!["cli".into()], provider: None, path: cli_dir.display().to_string(), shared: false, bytes, parts });
    }

    let mut top: Vec<SessionSize> = sessions
        .iter()
        .filter_map(|s| {
            let bytes = *per_session.get(&s.id)?;
            Some(SessionSize { id: s.id.clone(), title: s.title.clone(), provider: provider_of.get(s.profile_id.as_str()).copied(), bytes })
        })
        .collect();
    top.sort_by(|a, b| b.bytes.cmp(&a.bytes).then(a.id.cmp(&b.id)));
    top.truncate(TOP_SESSIONS);
    let total = areas.iter().map(|a| a.bytes).sum();
    DiskUsage { areas, sessions: top, total }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(p: &Path, n: usize) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, vec![b'x'; n]).unwrap();
    }

    #[test]
    fn files_fall_into_the_part_their_folder_names() {
        assert_eq!(category(Path::new("projects/-Users-x/abc.jsonl")), "conversations");
        assert_eq!(category(Path::new("sessions/2026/11/rollout-1-abc.jsonl")), "conversations");
        assert_eq!(category(Path::new("opencode/storage/session/x.json")), "conversations");
        assert_eq!(category(Path::new("logs_2.sqlite")), "cache");
        assert_eq!(category(Path::new("shell_snapshots/a.sh")), "cache");
        assert_eq!(category(Path::new("plugins/store/a/plugin.json")), "extensions");
        assert_eq!(category(Path::new(".claude.json")), "other");
        assert_eq!(category(Path::new("state_5.sqlite")), "other");
    }

    #[test]
    fn a_scan_splits_the_folders_and_finds_each_sessions_files() {
        let root = std::env::temp_dir().join(format!("renviel-disk-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let app = root.join(".renviel");
        let home_a = app.join("profiles").join("pa");
        let sid = "s1";
        let cli = "0f8fad5b-d9cb-469f-a165-70867728950e";
        write(&app.join("sessions").join(format!("{sid}.json")), 100);
        write(&app.join("handoffs").join(sid).join("note.md"), 10);
        write(&app.join("attachments").join("ab").join("img.png"), 1000);
        write(&app.join("settings.json"), 5);
        write(&home_a.join("projects").join("-w").join(format!("{cli}.jsonl")), 4000);
        write(&home_a.join("projects").join("-w").join(cli).join("subagents").join("a.jsonl"), 600);
        write(&home_a.join("cache").join("c.bin"), 50);
        write(&home_a.join("plugins").join("p.json"), 7);
        write(&app.join("cli").join("lib").join("node_modules").join("@openai").join("codex").join("x.js"), 300);
        write(&app.join("cli").join("lib").join("node_modules").join("@openai").join("codex-darwin-arm64").join("codex"), 900);
        write(&app.join("cli").join("bin").join("codex"), 1);
        let prof = |id: &str, provider: Provider, home: Option<PathBuf>| -> Profile {
            let mut p: Profile = serde_json::from_value(serde_json::json!({"id": id, "provider": provider, "label": id, "created_at": 0})).unwrap();
            p.home_dir = home;
            p
        };
        let profiles = vec![prof("pa", Provider::Claude, Some(home_a.clone())), prof("pb", Provider::Claude, Some(home_a.clone()))];
        let sessions = vec![SessionRef { id: sid.into(), title: "Fix it".into(), profile_id: "pa".into(), cli_session_id: Some(cli.into()) }];
        let u = scan(&app, &profiles, &sessions);
        let app_area = &u.areas[0];
        assert_eq!(app_area.kind, "app");
        assert_eq!(app_area.bytes, 1115, "the accounts' homes and the CLIs aren't in it");
        assert_eq!(app_area.parts[0], Part { key: "attachments".into(), bytes: 1000 });
        let acct: Vec<_> = u.areas.iter().filter(|a| a.kind == "account").collect();
        assert_eq!(acct.len(), 1, "a folder two accounts share is counted once");
        assert_eq!(acct[0].ids, vec!["pa".to_string(), "pb".to_string()]);
        assert_eq!(acct[0].parts.iter().map(|p| (p.key.as_str(), p.bytes)).collect::<Vec<_>>(), vec![("conversations", 4600), ("cache", 50), ("extensions", 7)]);
        let cli_area = u.areas.iter().find(|a| a.kind == "cli").unwrap();
        assert_eq!(cli_area.parts, vec![Part { key: "codex".into(), bytes: 1200 }, Part { key: "other".into(), bytes: 1 }]);
        assert_eq!(u.total, 1115 + 4657 + 1201);
        assert_eq!(u.sessions.len(), 1);
        assert_eq!((u.sessions[0].bytes, u.sessions[0].provider), (100 + 10 + 4000 + 600, Some(Provider::Claude)));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn opencode_on_the_persons_own_setup_is_only_its_own_folder() {
        let p: Profile = serde_json::from_value(serde_json::json!({"id": "o", "provider": "opencode", "label": "o", "created_at": 0})).unwrap();
        let (dir, shared) = account_dir(&p);
        assert!(shared);
        assert!(dir.ends_with(Path::new(".local/share/opencode")));
    }
}
