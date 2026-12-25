//! Renviel's memory: notes the person keeps for every agent, whatever the
//! provider — `~/.renviel/memory/global.md` and one file per project
//! (`<name>-<hash>.md`, the project = a branch folder's repository, else the
//! session's folder). The start of each goes in front of every turn's prompt
//! like the custom instructions (`turn_block`: `GLOBAL_BUDGET` +
//! `PROJECT_BUDGET` characters, cut at a line), so what one agent was told
//! holds for the next one after a switch.
//!
//! Agents propose notes (`renviel` tool `memory_propose`); a proposal waits
//! (`proposals.json`, newest `MAX_PROPOSALS`) until the person accepts it,
//! which appends it as one line to the file. `Settings.memory_auto_accept`
//! (off by default) accepts at once. The files stay on this machine: they
//! are not in the settings export.

use crate::model::{Session, Settings};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// characters of the global notes a turn carries
pub const GLOBAL_BUDGET: usize = 800;
/// characters of the project's notes a turn carries
pub const PROJECT_BUDGET: usize = 1400;
/// characters a memory file may hold
pub const MAX_FILE: usize = 20_000;
/// characters of one proposed note
pub const MAX_NOTE: usize = 500;
const MAX_PROPOSALS: usize = 50;

static LOCK: Mutex<()> = Mutex::new(());
static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

pub fn init(app: tauri::AppHandle) {
    let _ = APP.set(app);
}

/// The windows read the notes and proposals again.
fn notify() {
    use tauri::Emitter;
    if let Some(app) = APP.get() {
        let _ = app.emit("memory-changed", ());
    }
}

pub fn dir() -> PathBuf {
    crate::store::app_dir().join("memory")
}

/// The folder whose notes a session gets: its branch folder's repository,
/// else its own folder.
pub fn project_folder(session: &Session) -> PathBuf {
    session.worktree.as_ref().map(|w| w.repo.clone()).unwrap_or_else(|| session.workdir.clone())
}

/// `<folder name>-<12 hex of the canonical path>`: a plain file name.
pub fn project_key(folder: &Path) -> String {
    let canon = std::fs::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf());
    let hash = Sha256::digest(canon.to_string_lossy().as_bytes());
    let hex: String = hash.iter().take(6).map(|b| format!("{b:02x}")).collect();
    let name: String = canon
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .take(40)
        .collect();
    format!("{}-{hex}", if name.is_empty() { "project" } else { &name })
}

/// a key Renviel made (the webview names keys; never a path)
pub fn valid_key(key: &str) -> bool {
    key == "global" || (key.len() <= 60 && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') && key.contains('-'))
}

fn file(key: &str) -> PathBuf {
    dir().join(format!("{key}.md"))
}

pub fn read(key: &str) -> String {
    if !valid_key(key) {
        return String::new();
    }
    std::fs::read_to_string(file(key)).unwrap_or_default()
}

/// Replaces a file's notes (an empty text removes the file).
pub fn write(key: &str, text: &str) -> Result<(), String> {
    if !valid_key(key) {
        return Err("memory:key".into());
    }
    let _g = LOCK.lock().unwrap();
    write_locked(key, text)
}

/// [`write`] with `LOCK` already held. The file is replaced through a temp
/// file and a rename, so a crash or a full disk never leaves it empty or cut.
fn write_locked(key: &str, text: &str) -> Result<(), String> {
    let text: String = text.chars().filter(|c| !c.is_control() || *c == '\n' || *c == '\t').take(MAX_FILE).collect();
    let path = file(key);
    if text.trim().is_empty() {
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(dir().join(format!("{key}.json")));
        return Ok(());
    }
    std::fs::create_dir_all(dir()).map_err(|e| e.to_string())?;
    crate::engine::write_file_atomic(&path, &text).map_err(|e| e.to_string())
}

/// Where a project's notes came from, for Settings' list.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ProjectInfo {
    pub key: String,
    pub folder: String,
}

pub fn remember(key: &str, folder: &Path) {
    let path = dir().join(format!("{key}.json"));
    if path.exists() {
        return;
    }
    let info = ProjectInfo { key: key.into(), folder: folder.to_string_lossy().into_owned() };
    let _ = crate::engine::write_file_atomic(&path, &serde_json::to_string(&info).unwrap_or_default());
}

/// The projects that have notes.
pub fn projects() -> Vec<(ProjectInfo, String)> {
    let Ok(rd) = std::fs::read_dir(dir()) else { return vec![] };
    let mut out: Vec<(ProjectInfo, String)> = rd
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let key = name.strip_suffix(".md")?.to_string();
            if key == "global" || !valid_key(&key) {
                return None;
            }
            let info = std::fs::read_to_string(dir().join(format!("{key}.json")))
                .ok()
                .and_then(|s| serde_json::from_str::<ProjectInfo>(&s).ok())
                .unwrap_or(ProjectInfo { key: key.clone(), folder: String::new() });
            Some((info, read(&key)))
        })
        .collect();
    out.sort_by(|a, b| a.0.key.cmp(&b.0.key));
    out
}

/// The characters of a file's notes a turn carries.
fn budget(key: &str) -> usize {
    if key == "global" {
        GLOBAL_BUDGET
    } else {
        PROJECT_BUDGET
    }
}

/// The start of a text, cut at a line, at most `max` characters.
fn head(text: &str, max: usize) -> String {
    let t = text.trim();
    if t.chars().count() <= max {
        return t.to_string();
    }
    let cut: String = t.chars().take(max).collect();
    match cut.rfind('\n') {
        Some(i) if i > max / 2 => format!("{}\n[…]", &cut[..i]),
        _ => format!("{cut}…"),
    }
}

/// What goes in front of a turn's prompt, or None.
pub fn turn_block(session: &Session, settings: &Settings) -> Option<String> {
    if !settings.memory_enabled {
        return None;
    }
    let global = head(&read("global"), GLOBAL_BUDGET);
    let key = project_key(&project_folder(session));
    let project = if settings.memory_off.iter().any(|k| k == &key) { String::new() } else { head(&read(&key), PROJECT_BUDGET) };
    if global.is_empty() && project.is_empty() {
        return None;
    }
    let mut out = String::from("Notes the person keeps for every agent in Renviel (memory). Follow them unless this request says otherwise:");
    if !global.is_empty() {
        out.push_str(&format!("\n{global}"));
    }
    if !project.is_empty() {
        out.push_str(&format!("\nFor this project:\n{project}"));
    }
    Some(out)
}

// ---- proposals -------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Proposal {
    pub id: String,
    /// "global" or a project key
    pub key: String,
    /// the project's folder (empty for global)
    pub folder: String,
    pub text: String,
    pub from_session: String,
    pub at: i64,
}

fn proposals_path() -> PathBuf {
    dir().join("proposals.json")
}

pub fn proposals() -> Vec<Proposal> {
    crate::store::read_json::<Vec<Proposal>>(&proposals_path()).unwrap_or_default()
}

fn save_proposals(list: &[Proposal]) -> Result<(), String> {
    if crate::store::is_unread(&proposals_path()) {
        return Err(crate::store::NOT_READ.into());
    }
    std::fs::create_dir_all(dir()).map_err(|e| e.to_string())?;
    crate::engine::write_file_atomic(&proposals_path(), &serde_json::to_string_pretty(list).unwrap_or_default()).map_err(|e| e.to_string())
}

/// One note, one line: control and hidden characters out (tag characters,
/// zero-width, bidi, variation selectors: the person must read what every
/// later prompt carries), trimmed, capped.
pub fn clean_note(text: &str) -> String {
    let one: String = crate::pr_inbox::visible(text).split_whitespace().collect::<Vec<_>>().join(" ");
    one.chars().take(MAX_NOTE).collect()
}

/// An agent proposes a note for `scope` ("project" | "global") of `session`.
/// Accepted at once when the settings say so; the result says which.
pub fn propose(session: &Session, scope: &str, text: &str, auto: bool) -> Result<(Proposal, bool), String> {
    let text = clean_note(text);
    if text.is_empty() {
        return Err("the note is empty".into());
    }
    let (key, folder) = match scope {
        "global" => ("global".to_string(), String::new()),
        "project" => {
            let f = project_folder(session);
            (project_key(&f), f.to_string_lossy().into_owned())
        }
        _ => return Err("scope is \"project\" or \"global\"".into()),
    };
    let p = Proposal {
        id: uuid::Uuid::new_v4().simple().to_string(),
        key,
        folder,
        text,
        from_session: session.id.clone(),
        at: chrono::Utc::now().timestamp_millis(),
    };
    if auto {
        match accept_note(&p) {
            Ok(()) => {
                notify();
                return Ok((p, true));
            }
            // no room in the part turns carry: it waits for the person instead
            Err(e) if e == FULL => {}
            Err(e) => return Err(e),
        }
    }
    let _g = LOCK.lock().unwrap();
    let mut list = proposals();
    if list.iter().any(|x| x.key == p.key && x.text == p.text) {
        return Err("the same note is already waiting for the person".into());
    }
    list.push(p.clone());
    let over = list.len().saturating_sub(MAX_PROPOSALS);
    list.drain(..over);
    save_proposals(&list)?;
    drop(_g);
    notify();
    Ok((p, false))
}

/// The error when a note would land past what turns carry (`budget`): kept
/// there, no agent would ever read it.
pub const FULL: &str = "memory:full";

/// Appends a note as one line. Refused with [`FULL`] when the file would
/// pass its budget: turns carry only the start, so a note at the end would
/// be kept and never seen.
fn accept_note(p: &Proposal) -> Result<(), String> {
    if !valid_key(&p.key) {
        return Err("memory:key".into());
    }
    // a proposal saved before notes were cleaned of hidden characters is
    // cleaned again on its way into the file
    let text = clean_note(&p.text);
    if text.is_empty() {
        return Err("the note is empty".into());
    }
    let _g = LOCK.lock().unwrap();
    let cur = read(&p.key);
    if cur.lines().any(|l| l.trim_start_matches("- ").trim() == text) {
        return Ok(());
    }
    let next = if cur.trim().is_empty() { format!("- {text}\n") } else { format!("{}\n- {text}\n", cur.trim_end()) };
    if next.trim().chars().count() > budget(&p.key) {
        return Err(FULL.into());
    }
    if !p.folder.is_empty() {
        remember(&p.key, Path::new(&p.folder));
    }
    write_locked(&p.key, &next)
}

/// The person accepts (`true`) or rejects a proposal. An accepted one leaves
/// the list only once it is in the file, so a refused one stays to be kept
/// after the notes were made shorter.
pub fn resolve(id: &str, accept: bool) -> Result<(), String> {
    let p = {
        let _g = LOCK.lock().unwrap();
        proposals().into_iter().find(|x| x.id == id).ok_or("memory:gone")?
    };
    if accept {
        accept_note(&p)?;
    }
    let _g = LOCK.lock().unwrap();
    let mut list = proposals();
    list.retain(|x| x.id != id);
    save_proposals(&list)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A proposed note keeps no hidden characters
    /// (tag characters, zero-width, bidi, variation selectors): what the
    /// person reads before Keep is what every later prompt carries.
    #[test]
    fn a_note_keeps_no_hidden_characters() {
        assert_eq!(clean_note("keep this\u{200B}\u{E0049}\u{E0067}\u{202E}\u{FE0F}\u{2069}\u{206F} tidy"), "keep this tidy");
    }
    use serde_json::json;

    fn session(dir: &Path) -> Session {
        serde_json::from_value(json!({
            "id": "s-mem", "title": "t", "workdir": dir, "profile_id": "p",
            "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0
        }))
        .unwrap()
    }

    #[test]
    fn keys_are_plain_names_never_paths() {
        let k = project_key(Path::new("/tmp/My App!"));
        assert!(k.starts_with("My-App--") && valid_key(&k), "{k}");
        assert!(valid_key("global"));
        for bad in ["../x", "a/b", "proposals", "", "x.md"] {
            assert!(!valid_key(bad), "{bad}");
        }
        assert_eq!(read("../../etc/passwd"), "");
        assert!(write("../x", "y").is_err());
    }

    #[test]
    fn a_proposal_waits_then_becomes_a_line_and_goes_into_turns() {
        let work = std::env::temp_dir().join(format!("renviel-mem-{}", std::process::id()));
        std::fs::create_dir_all(&work).unwrap();
        let s = session(&work);
        // Default has it on already; said here for the reader
        let mut settings = Settings { memory_enabled: true, ..Default::default() };
        let key = project_key(&work);
        assert_eq!(turn_block(&s, &settings), None);
        let (p, saved) = propose(&s, "project", "  Run tests with\n`npm test -- --run`  ", false).unwrap();
        assert!(!saved);
        assert_eq!(p.text, "Run tests with `npm test -- --run`");
        assert!(propose(&s, "project", "Run tests with `npm test -- --run`", false).is_err(), "no duplicate");
        assert_eq!(turn_block(&s, &settings), None, "nothing goes in before the person accepts");
        resolve(&p.id, true).unwrap();
        let block = turn_block(&s, &settings).unwrap();
        assert!(block.contains("For this project:\n- Run tests with `npm test -- --run`"), "{block}");
        assert!(projects().iter().any(|(i, _)| i.key == key && i.folder == work.to_string_lossy()));
        // off for this project, then memory off altogether
        settings.memory_off = vec![key.clone()];
        assert_eq!(turn_block(&s, &settings), None);
        settings.memory_off.clear();
        settings.memory_enabled = false;
        assert_eq!(turn_block(&s, &settings), None);
        // a rejected one leaves nothing; auto-accept writes at once
        settings.memory_enabled = true;
        let (q, _) = propose(&s, "project", "never mind", false).unwrap();
        resolve(&q.id, false).unwrap();
        assert!(!read(&key).contains("never mind"));
        let (_, saved) = propose(&s, "project", "use pnpm", true).unwrap();
        assert!(saved && read(&key).contains("- use pnpm"));
        write(&key, "").unwrap();
        assert!(read(&key).is_empty());
        std::fs::remove_dir_all(&work).ok();
    }

    #[test]
    fn a_note_past_what_turns_carry_is_refused_and_keeps_waiting() {
        let work = std::env::temp_dir().join(format!("renviel-mem-full-{}", std::process::id()));
        std::fs::create_dir_all(&work).unwrap();
        let s = session(&work);
        let key = project_key(&work);
        let notes: String = (0..73).map(|i| format!("- note number {i:04}\n")).collect();
        assert!(notes.trim().chars().count() > PROJECT_BUDGET - 20 && notes.trim().chars().count() <= PROJECT_BUDGET);
        write(&key, &notes).unwrap();
        // auto-accept: no room, so it waits as a proposal instead
        let (p, saved) = propose(&s, "project", "this one would never be read", true).unwrap();
        assert!(!saved);
        assert!(proposals().iter().any(|x| x.id == p.id));
        // the person keeps it: refused, the file untouched, the proposal still there
        assert_eq!(resolve(&p.id, true), Err(FULL.to_string()));
        assert_eq!(read(&key), notes);
        assert!(proposals().iter().any(|x| x.id == p.id));
        // room made: now it is kept and leaves the list
        write(&key, "- short\n").unwrap();
        resolve(&p.id, true).unwrap();
        assert!(read(&key).ends_with("- this one would never be read\n"));
        assert!(!proposals().iter().any(|x| x.id == p.id));
        assert_eq!(resolve(&p.id, true), Err("memory:gone".to_string()));
        write(&key, "").unwrap();
        std::fs::remove_dir_all(&work).ok();
    }

    #[test]
    fn notes_are_replaced_whole_through_a_temp_file() {
        let key = "atomic-0123456789ab";
        write(key, "- first\n").unwrap();
        write(key, "- second\n").unwrap();
        assert_eq!(read(key), "- second\n");
        let leftovers: Vec<String> = std::fs::read_dir(dir())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.contains("atomic-0123456789ab") && n.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(file(key)).unwrap().permissions().mode() & 0o777, 0o600);
        }
        write(key, "").unwrap();
        assert!(!file(key).exists());
    }

    #[test]
    fn a_turn_carries_only_the_start_of_long_notes() {
        let long: String = (0..400).map(|i| format!("- note {i}\n")).collect();
        let h = head(&long, PROJECT_BUDGET);
        assert!(h.chars().count() <= PROJECT_BUDGET + 4 && h.ends_with("[…]"), "{}", h.len());
    }
}
