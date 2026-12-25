//! "Use my CLI setup": mirrors the person's own CLI configuration into a
//! profile's isolated home.
//!
//! Every profile runs its CLI with a home of its own (`CLAUDE_CONFIG_DIR`,
//! `CODEX_HOME`, …). That keeps work and personal accounts apart, and it also
//! hides everything the person set up for that CLI in their real home: global
//! instructions, skills, slash commands, subagents, permission rules, hooks.
//! With the switch on, those are COPIED into the profile's home and kept
//! current (at every turn, at most every few seconds, and on "Sync now").
//!
//! What is never copied: logins, API keys, history, plugins, and every
//! `settings.json` key that can change authentication or billing (`env`,
//! `apiKeyHelper`, `forceLoginMethod`, …) — a copied `env` block would hand
//! the profile an API key behind `api_billing_guard`'s back. Only the keys
//! listed in [`plan`] are merged.
//!
//! Rules of the copy: Renviel only ever touches files it created (tracked in
//! `<home>/.renviel-sync.json`); a file the profile already has of its own is
//! kept and reported; a copy follows its original (changed, deleted); turning
//! the switch off removes exactly what was copied. Copies, not symlinks: a
//! symlink needs a privilege on Windows, and the profile must keep working
//! when the original moves.

use crate::model::{Profile, Provider};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MANIFEST: &str = ".renviel-sync.json";
/// one file (a skill's bundled model weights or a log never belongs here)
const MAX_FILE: u64 = 2 * 1024 * 1024;
const MAX_TOTAL: u64 = 20 * 1024 * 1024;
const MAX_FILES: usize = 3000;
const MAX_DEPTH: usize = 10;
/// a turn re-checks the originals at most this often
const AUTO_EVERY: Duration = Duration::from_secs(10);

/// What one provider lets us mirror, relative to its config root.
struct Plan {
    /// single files
    files: &'static [&'static str],
    /// directories, copied recursively
    dirs: &'static [&'static str],
    /// the JSON settings file whose listed keys are merged ("" = none)
    settings_file: &'static str,
    settings: &'static [SettingKey],
}

/// One merged key of the settings file. `sub` empty = the whole value is
/// mirrored; else only these array members of the key's object (the rest of
/// the object — `permissions.defaultMode` — stays the profile's own).
struct SettingKey {
    key: &'static str,
    sub: &'static [&'static str],
}

fn plan(p: Provider) -> Option<Plan> {
    match p {
        // user-level memory (CLAUDE.md and rules/*.md), slash commands,
        // subagents and skills live in the config dir (probed on 2.1.278: all
        // honoured from CLAUDE_CONFIG_DIR, none from $HOME/.claude); permission
        // rules and hooks in settings.json. Plugins
        // are left out: their records hold absolute paths into the original
        Provider::Claude => Some(Plan {
            files: &["CLAUDE.md"],
            dirs: &["rules", "commands", "agents", "skills"],
            settings_file: "settings.json",
            settings: &[
                SettingKey { key: "permissions", sub: &["allow", "deny", "ask", "additionalDirectories"] },
                SettingKey { key: "hooks", sub: &[] },
            ],
        }),
        // Probed on 0.155.1 / 0.157.1: AGENTS.md (and AGENTS.override.md, which
        // replaces it) and skills/ are honoured from CODEX_HOME; prompts/ is NOT
        // in headless runs (not listed, `/prompts:x` goes to the model verbatim).
        // config.toml stays the profile's: `forced_login_method` there DELETES
        // auth.json when the login doesn't match, a legacy `profile` key aborts
        // every run, `model_provider(s)` / `openai_base_url` redirect the
        // traffic. rules/ is appended to by Codex itself when an approval is
        // remembered. ($HOME/.agents/skills is already shared: only
        // CODEX_HOME is redirected, HOME stays the person's.)
        Provider::Codex => Some(Plan { files: &["AGENTS.md", "AGENTS.override.md"], dirs: &["skills"], settings_file: "", settings: &[] }),
        Provider::OpenCode => Some(Plan {
            files: &["AGENTS.md"],
            dirs: &["agent", "agents", "command", "commands", "skills"],
            settings_file: "",
            settings: &[],
        }),
        _ => None,
    }
}

pub fn supported(p: Provider) -> bool {
    plan(p).is_some()
}

fn xdg_config_home() -> PathBuf {
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| dirs::home_dir().map(|h| h.join(".config")))
        .unwrap_or_default()
}

/// (the person's own config root, the profile's) — None for a provider we
/// don't mirror and for a profile that isn't isolated (it already IS the
/// person's setup).
fn roots(profile: &Profile) -> Option<(PathBuf, PathBuf)> {
    let home = profile.home_dir.clone()?;
    plan(profile.provider)?;
    match profile.provider {
        // opencode keeps config and data under <XDG>/opencode, and a profile's
        // XDG dirs are its home
        Provider::OpenCode => Some((xdg_config_home().join("opencode"), home.join("opencode"))),
        p => Some((p.default_home(), home)),
    }
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// What the last sync did, persisted next to the copies.
#[derive(Serialize, Deserialize, Default, Clone, PartialEq)]
struct Manifest {
    #[serde(default)]
    source: String,
    #[serde(default)]
    synced_at: i64,
    /// the copied files: forward-slash path -> "size:mtime:exec" of the original
    #[serde(default)]
    files: BTreeMap<String, String>,
    /// the settings fragment merged last time (so the next merge can tell the
    /// profile's own entries from ours)
    #[serde(default)]
    settings: Value,
    /// files the profile already had of its own, left alone
    #[serde(default)]
    kept: Vec<String>,
}

fn read_manifest(dst: &Path) -> Manifest {
    std::fs::read_to_string(dst.join(MANIFEST))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_manifest(dst: &Path, m: &Manifest) {
    if let Ok(text) = serde_json::to_string_pretty(m) {
        if std::fs::read_to_string(dst.join(MANIFEST)).ok().as_deref() != Some(text.as_str()) {
            let _ = crate::engine::write_file_atomic(&dst.join(MANIFEST), &text);
        }
    }
}

/// One original file to mirror.
struct Found {
    /// forward slashes, relative to the root
    rel: String,
    src: PathBuf,
    size: u64,
    mtime: i64,
    exec: bool,
}

impl Found {
    fn fingerprint(&self) -> String {
        format!("{}:{}:{}", self.size, self.mtime, self.exec as u8)
    }
}

#[derive(Default)]
struct Scan {
    files: Vec<Found>,
    /// the allowed keys of the original settings file that exist
    settings: Map<String, Value>,
    truncated: bool,
    /// not copied (too big, unreadable, odd name)
    skipped: Vec<String>,
}

/// Names that never belong in a copy: other tools' bookkeeping, build output,
/// hidden directories (`.git`, Codex's bundled `.system` skills).
fn skip_name(name: &str, is_dir: bool) -> bool {
    matches!(name, ".DS_Store" | "Thumbs.db" | "desktop.ini" | "node_modules" | "__pycache__")
        || (is_dir && name.starts_with('.'))
        || name.ends_with('~')
        || name.ends_with(".swp")
}

/// `root` + a forward-slash relative path, refusing anything that could leave
/// the root (`..`, absolute parts, a drive or stream colon, backslashes).
fn join_rel(root: &Path, rel: &str) -> Option<PathBuf> {
    let mut out = root.to_path_buf();
    for c in rel.split('/') {
        if c.is_empty() || c == "." || c == ".." || c.contains('\\') || c.contains(':') {
            return None;
        }
        out.push(c);
    }
    Some(out)
}

fn is_exec(meta: &std::fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        false
    }
}

fn found_from(rel: String, src: PathBuf, meta: &std::fs::Metadata) -> Found {
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    Found { rel, src, size: meta.len(), mtime, exec: is_exec(meta) }
}

/// Read the original root: the listed files and directories (symlinks are
/// followed — `npx skills add` and dotfile managers link skill folders in —
/// with a cycle guard and the size / count caps) and the allowed settings keys.
fn scan(src: &Path, plan: &Plan) -> Scan {
    let mut out = Scan::default();
    let mut total = 0u64;
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let take = |out: &mut Scan, total: &mut u64, rel: String, path: PathBuf, meta: &std::fs::Metadata| {
        if meta.len() > MAX_FILE {
            out.skipped.push(rel);
            return;
        }
        if out.files.len() >= MAX_FILES || *total + meta.len() > MAX_TOTAL {
            out.truncated = true;
            return;
        }
        *total += meta.len();
        out.files.push(found_from(rel, path, meta));
    };
    for f in plan.files {
        let path = src.join(f);
        if let Ok(meta) = std::fs::metadata(&path) {
            if meta.is_file() {
                take(&mut out, &mut total, (*f).to_string(), path, &meta);
            }
        }
    }
    for d in plan.dirs {
        let root = src.join(d);
        if !std::fs::metadata(&root).map(|m| m.is_dir()).unwrap_or(false) {
            continue;
        }
        let mut stack: Vec<(PathBuf, String, usize)> = vec![(root, (*d).to_string(), 0)];
        while let Some((dir, rel, depth)) = stack.pop() {
            if let Ok(canon) = std::fs::canonicalize(&dir) {
                if !seen.insert(canon) {
                    continue; // a cycle, or the same folder linked twice
                }
            }
            let Ok(read) = std::fs::read_dir(&dir) else { continue };
            let mut children: Vec<_> = read.flatten().collect();
            children.sort_by_key(|e| e.file_name());
            for e in children {
                let name = e.file_name().to_string_lossy().into_owned();
                let path = e.path();
                let Ok(meta) = std::fs::metadata(&path) else { continue }; // dangling link
                if skip_name(&name, meta.is_dir()) {
                    continue;
                }
                let child_rel = format!("{rel}/{name}");
                if meta.is_dir() {
                    if depth + 1 < MAX_DEPTH {
                        stack.push((path, child_rel, depth + 1));
                    }
                } else if meta.is_file() {
                    take(&mut out, &mut total, child_rel, path, &meta);
                }
            }
        }
    }
    if !plan.settings_file.is_empty() {
        if let Ok(Some(obj)) = crate::engine::read_json_object(&src.join(plan.settings_file)) {
            for k in plan.settings {
                let Some(v) = obj.get(k.key) else { continue };
                if k.sub.is_empty() {
                    out.settings.insert(k.key.into(), v.clone());
                } else if let Some(o) = v.as_object() {
                    let picked: Map<String, Value> =
                        k.sub.iter().filter_map(|s| o.get(*s).map(|v| ((*s).to_string(), v.clone()))).collect();
                    if !picked.is_empty() {
                        out.settings.insert(k.key.into(), Value::Object(picked));
                    }
                }
            }
        }
    }
    out.files.sort_by(|a, b| a.rel.cmp(&b.rel));
    out
}

#[cfg(unix)]
fn make_writable(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = std::fs::metadata(path) {
        let mut perms = meta.permissions();
        perms.set_mode(perms.mode() | 0o600);
        let _ = std::fs::set_permissions(path, perms);
    }
}

// not compiled on Unix, where this lint's "world writable" worry applies:
// here it only clears the read-only attribute
#[cfg(not(unix))]
#[allow(clippy::permissions_set_readonly_false)]
fn make_writable(path: &Path) {
    if let Ok(meta) = std::fs::metadata(path) {
        let mut perms = meta.permissions();
        perms.set_readonly(false);
        let _ = std::fs::set_permissions(path, perms);
    }
}

/// Remove `file`, then every directory it leaves empty up to (not including) `root`.
fn remove_and_prune(root: &Path, file: &Path) {
    let _ = std::fs::remove_file(file);
    let mut dir = file.parent();
    while let Some(d) = dir {
        if d == root || !d.starts_with(root) || std::fs::remove_dir(d).is_err() {
            break;
        }
        dir = d.parent();
    }
}

/// Merge the allowed keys into the profile's settings file (see [`SettingKey`]);
/// `want` empty removes what the last merge put there. Returns the fragment now
/// in place. The profile's own entries are never dropped: for the array members
/// the result is `original ∪ (profile's own)`, for a whole value (`hooks`) the
/// profile's different value wins and is reported.
fn merge_settings(dst: &Path, plan: &Plan, want: &Map<String, Value>, was: &Value, kept: &mut Vec<String>) -> Result<Value, String> {
    if plan.settings.is_empty() {
        return Ok(Value::Null);
    }
    let path = dst.join(plan.settings_file);
    let before = match crate::engine::read_json_object(&path) {
        Ok(o) => o.unwrap_or_default(),
        Err(()) => return Err(format!("{} is not readable JSON, left alone", plan.settings_file)),
    };
    let mut obj = before.clone();
    let mut applied = Map::new();
    for k in plan.settings {
        let want_v = want.get(k.key);
        let was_v = was.get(k.key);
        if k.sub.is_empty() {
            match (want_v, obj.get(k.key)) {
                (Some(w), None) => {
                    obj.insert(k.key.into(), w.clone());
                    applied.insert(k.key.into(), w.clone());
                }
                (Some(w), Some(cur)) if cur == w || Some(cur) == was_v => {
                    obj.insert(k.key.into(), w.clone());
                    applied.insert(k.key.into(), w.clone());
                }
                (Some(_), Some(_)) => kept.push(format!("{}:{}", plan.settings_file, k.key)),
                (None, Some(cur)) if Some(cur) == was_v => {
                    obj.remove(k.key);
                }
                _ => {}
            }
            continue;
        }
        let cur_obj = obj.get(k.key).and_then(Value::as_object).cloned().unwrap_or_default();
        let mut new_obj = cur_obj.clone();
        let mut applied_obj = Map::new();
        for sub in k.sub {
            let arr = |v: Option<&Value>, key: &str| -> Vec<Value> {
                v.and_then(Value::as_object).and_then(|o| o.get(key)).and_then(Value::as_array).cloned().unwrap_or_default()
            };
            let want_arr = arr(want_v, sub);
            let was_arr = arr(was_v, sub);
            let own: Vec<Value> = arr(obj.get(k.key), sub).into_iter().filter(|v| !was_arr.contains(v)).collect();
            let mut merged = want_arr.clone();
            for v in own {
                if !merged.contains(&v) {
                    merged.push(v);
                }
            }
            if merged.is_empty() {
                new_obj.remove(*sub);
            } else {
                new_obj.insert((*sub).to_string(), Value::Array(merged));
            }
            if !want_arr.is_empty() {
                applied_obj.insert((*sub).to_string(), Value::Array(want_arr));
            }
        }
        if new_obj.is_empty() {
            obj.remove(k.key);
        } else {
            obj.insert(k.key.into(), Value::Object(new_obj));
        }
        if !applied_obj.is_empty() {
            applied.insert(k.key.into(), Value::Object(applied_obj));
        }
    }
    if obj != before {
        let text = serde_json::to_string_pretty(&Value::Object(obj)).map_err(|e| e.to_string())?;
        crate::engine::write_file_atomic(&path, &text).map_err(|e| e.to_string())?;
    }
    Ok(if applied.is_empty() { Value::Null } else { Value::Object(applied) })
}

/// What a sync did.
#[derive(Default)]
struct Outcome {
    copied: usize,
    removed: usize,
    error: Option<String>,
}

/// Bring `dst` in line with `src`. `src` missing is an error and changes
/// nothing (an unplugged network home must not wipe the copies).
fn run_sync(plan: &Plan, src: &Path, dst: &Path) -> (Manifest, Outcome) {
    let old = read_manifest(dst);
    let mut out = Outcome::default();
    if !src.is_dir() {
        out.error = Some(format!("{} doesn't exist", src.display()));
        return (old, out);
    }
    let scan = scan(src, plan);
    let mut new = Manifest { source: src.display().to_string(), synced_at: old.synced_at, ..Default::default() };
    let mut kept: Vec<String> = Vec::new();
    for f in &scan.files {
        let Some(target) = join_rel(dst, &f.rel) else {
            continue;
        };
        let fp = f.fingerprint();
        let managed = old.files.contains_key(&f.rel);
        if managed && old.files.get(&f.rel) == Some(&fp) && target.is_file() {
            new.files.insert(f.rel.clone(), fp);
            continue;
        }
        if (target.exists() || target.symlink_metadata().is_ok()) && !managed {
            kept.push(f.rel.clone());
            continue;
        }
        if let Some(dir) = target.parent() {
            if std::fs::create_dir_all(dir).is_err() {
                continue;
            }
        }
        if target.exists() {
            let _ = std::fs::remove_file(&target); // a read-only copy blocks the overwrite
        }
        match std::fs::copy(&f.src, &target) {
            Ok(_) => {
                make_writable(&target);
                new.files.insert(f.rel.clone(), fp);
                out.copied += 1;
            }
            Err(_) => {
                if let Some(prev) = old.files.get(&f.rel) {
                    new.files.insert(f.rel.clone(), prev.clone()); // retried next time
                }
            }
        }
    }
    let present: HashSet<&str> = scan.files.iter().map(|f| f.rel.as_str()).collect();
    for rel in old.files.keys() {
        if present.contains(rel.as_str()) {
            continue;
        }
        if let Some(target) = join_rel(dst, rel) {
            if target.exists() {
                remove_and_prune(dst, &target);
                out.removed += 1;
            }
        }
    }
    match merge_settings(dst, plan, &scan.settings, &old.settings, &mut kept) {
        Ok(applied) => new.settings = applied,
        Err(e) => {
            new.settings = old.settings.clone();
            out.error = Some(e);
        }
    }
    kept.sort();
    kept.dedup();
    new.kept = kept;
    new.synced_at = if out.copied + out.removed > 0 || old.synced_at == 0 || new.files != old.files { now_ms() } else { old.synced_at };
    if new != old {
        write_manifest(dst, &new);
    }
    (new, out)
}

/// Remove exactly what [`run_sync`] put in `dst`.
fn run_remove(plan: &Plan, dst: &Path) -> Manifest {
    let old = read_manifest(dst);
    for rel in old.files.keys() {
        if let Some(target) = join_rel(dst, rel) {
            remove_and_prune(dst, &target);
        }
    }
    let _ = merge_settings(dst, plan, &Map::new(), &old.settings, &mut Vec::new());
    let _ = std::fs::remove_file(dst.join(MANIFEST));
    Manifest::default()
}

/// One line of the "what is mirrored" list.
#[derive(Serialize, Clone, PartialEq, Debug)]
pub struct Item {
    pub name: String,
    pub files: usize,
}

/// What the UI shows for one account.
#[derive(Serialize, Default, Clone, Debug)]
pub struct Status {
    pub supported: bool,
    pub enabled: bool,
    /// the folder the copies come from
    pub source: String,
    pub source_exists: bool,
    pub items: Vec<Item>,
    pub synced_files: usize,
    pub synced_at: Option<i64>,
    /// files the profile already had of its own (not overwritten)
    pub kept: Vec<String>,
    pub truncated: bool,
    pub error: Option<String>,
}

fn items_of(plan: &Plan, scan: &Scan) -> Vec<Item> {
    let mut items = Vec::new();
    for f in plan.files {
        let n = scan.files.iter().filter(|x| x.rel == *f).count();
        if n > 0 {
            items.push(Item { name: (*f).into(), files: n });
        }
    }
    for d in plan.dirs {
        let prefix = format!("{d}/");
        let n = scan.files.iter().filter(|x| x.rel.starts_with(&prefix)).count();
        if n > 0 {
            items.push(Item { name: (*d).into(), files: n });
        }
    }
    for k in plan.settings {
        if scan.settings.contains_key(k.key) {
            items.push(Item { name: k.key.into(), files: 1 });
        }
    }
    items
}

/// `~` for the person's home in a path the UI shows
fn tilde(p: &Path) -> String {
    let Some(rest) = dirs::home_dir().and_then(|h| p.strip_prefix(h).ok().map(Path::to_path_buf)) else {
        return p.display().to_string();
    };
    if rest.as_os_str().is_empty() {
        "~".into()
    } else {
        format!("~{}{}", std::path::MAIN_SEPARATOR, rest.display())
    }
}

fn status_of(profile: &Profile, plan: &Plan, src: &Path, dst: &Path, error: Option<String>) -> Status {
    let manifest = read_manifest(dst);
    let scan = scan(src, plan);
    Status {
        supported: true,
        enabled: profile.sync_setup,
        source: tilde(src),
        source_exists: src.is_dir(),
        items: items_of(plan, &scan),
        synced_files: manifest.files.len(),
        synced_at: (manifest.synced_at > 0).then_some(manifest.synced_at),
        kept: manifest.kept,
        truncated: scan.truncated,
        error,
    }
}

/// The caller holds `engine::files_locks(profile id)` (the account's lock,
/// then the global one: config writes are serialised there) for every
/// function below that writes.
pub fn status(profile: &Profile) -> Status {
    match (plan(profile.provider), roots(profile)) {
        (Some(plan), Some((src, dst))) => status_of(profile, &plan, &src, &dst, None),
        _ => Status { supported: false, ..Default::default() },
    }
}

/// Mirror now, whatever the switch says (the person pressed "Sync now" or just
/// turned it on).
pub fn sync_now(profile: &Profile) -> Status {
    let (Some(plan), Some((src, dst))) = (plan(profile.provider), roots(profile)) else {
        return Status { supported: false, ..Default::default() };
    };
    let (_, out) = run_sync(&plan, &src, &dst);
    status_of(profile, &plan, &src, &dst, out.error)
}

/// Switch off: remove the copies.
pub fn remove(profile: &Profile) -> Status {
    let (Some(plan), Some((src, dst))) = (plan(profile.provider), roots(profile)) else {
        return Status { supported: false, ..Default::default() };
    };
    run_remove(&plan, &dst);
    status_of(profile, &plan, &src, &dst, None)
}

/// Mirror `src` into `dst` as `provider`'s plan says (tests that run a real CLI).
#[cfg(test)]
pub(crate) fn mirror_for_test(provider: Provider, src: &Path, dst: &Path) -> usize {
    run_sync(&plan(provider).unwrap(), src, dst).1.copied
}

static LAST_AUTO: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());

/// A turn is about to start on `profile`: bring its copies up to date when the
/// switch is on (throttled; a failure never stops the turn).
pub fn auto_sync(profile: &Profile) {
    if !profile.sync_setup || !supported(profile.provider) {
        return;
    }
    {
        let mut last = LAST_AUTO.lock().unwrap_or_else(|e| e.into_inner());
        if last.get(&profile.id).is_some_and(|t| t.elapsed() < AUTO_EVERY) {
            return;
        }
        last.insert(profile.id.clone(), Instant::now());
    }
    let _ = sync_now(profile);
}

/// "Sync now" must not wait for the throttle of the next turn.
pub fn forget_throttle(profile_id: &str) {
    LAST_AUTO.lock().unwrap_or_else(|e| e.into_inner()).remove(profile_id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("renviel-sync-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn claude_plan() -> Plan {
        plan(Provider::Claude).unwrap()
    }

    fn sync(src: &Path, dst: &Path) -> Outcome {
        run_sync(&claude_plan(), src, dst).1
    }

    #[test]
    fn instructions_skills_commands_and_agents_are_copied_and_tracked() {
        let (src, dst) = (temp("copy-src"), temp("copy-dst"));
        write(&src.join("CLAUDE.md"), "be brief");
        write(&src.join("commands/review.md"), "review it");
        write(&src.join("agents/helper.md"), "helper");
        write(&src.join("skills/pdf/SKILL.md"), "skill");
        write(&src.join("skills/pdf/scripts/run.sh"), "#!/bin/sh\necho hi\n");
        // not in the plan: never copied
        write(&src.join(".claude.json"), "{\"oauthAccount\":{}}");
        write(&src.join("projects/x/session.jsonl"), "{}");
        let out = sync(&src, &dst);
        assert_eq!(out.copied, 5);
        assert_eq!(std::fs::read_to_string(dst.join("CLAUDE.md")).unwrap(), "be brief");
        assert_eq!(std::fs::read_to_string(dst.join("skills/pdf/scripts/run.sh")).unwrap(), "#!/bin/sh\necho hi\n");
        assert!(!dst.join(".claude.json").exists() && !dst.join("projects").exists());
        let m = read_manifest(&dst);
        assert_eq!(m.files.len(), 5);
        assert!(m.files.contains_key("skills/pdf/SKILL.md"));
        // a second pass changes nothing
        let again = sync(&src, &dst);
        assert_eq!((again.copied, again.removed), (0, 0));
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
    }

    #[cfg(unix)]
    #[test]
    fn a_script_stays_executable_and_a_read_only_original_can_be_updated() {
        use std::os::unix::fs::PermissionsExt;
        let (src, dst) = (temp("exec-src"), temp("exec-dst"));
        let script = src.join("skills/s/run.sh");
        write(&script, "echo 1");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o555)).unwrap();
        sync(&src, &dst);
        let copy = dst.join("skills/s/run.sh");
        assert!(std::fs::metadata(&copy).unwrap().permissions().mode() & 0o111 != 0, "exec bit kept");
        assert!(std::fs::metadata(&copy).unwrap().permissions().mode() & 0o200 != 0, "and writable for the next sync");
        // the original changes: the read-only copy is replaced
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(&script, "echo 22 22").unwrap();
        let out = sync(&src, &dst);
        assert_eq!(out.copied, 1);
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), "echo 22 22");
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
    }

    #[test]
    fn a_changed_original_is_copied_and_a_deleted_one_is_removed() {
        let (src, dst) = (temp("follow-src"), temp("follow-dst"));
        write(&src.join("CLAUDE.md"), "v1");
        write(&src.join("skills/a/SKILL.md"), "a");
        write(&src.join("skills/b/SKILL.md"), "b");
        sync(&src, &dst);
        write(&src.join("CLAUDE.md"), "version two");
        std::fs::remove_dir_all(src.join("skills/b")).unwrap();
        let out = sync(&src, &dst);
        assert_eq!((out.copied, out.removed), (1, 1));
        assert_eq!(std::fs::read_to_string(dst.join("CLAUDE.md")).unwrap(), "version two");
        assert!(!dst.join("skills/b").exists(), "the emptied folder goes too");
        assert!(dst.join("skills/a/SKILL.md").exists());
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
    }

    #[test]
    fn a_file_the_profile_has_of_its_own_is_kept_and_reported() {
        let (src, dst) = (temp("own-src"), temp("own-dst"));
        write(&src.join("CLAUDE.md"), "mine from the real home");
        write(&dst.join("CLAUDE.md"), "written in this account");
        sync(&src, &dst);
        assert_eq!(std::fs::read_to_string(dst.join("CLAUDE.md")).unwrap(), "written in this account");
        assert_eq!(read_manifest(&dst).kept, vec!["CLAUDE.md".to_string()]);
        assert!(read_manifest(&dst).files.is_empty());
        // switching off never touches it either
        run_remove(&claude_plan(), &dst);
        assert_eq!(std::fs::read_to_string(dst.join("CLAUDE.md")).unwrap(), "written in this account");
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
    }

    #[test]
    fn only_permission_rules_and_hooks_are_taken_from_settings() {
        let (src, dst) = (temp("set-src"), temp("set-dst"));
        write(
            &src.join("settings.json"),
            r#"// mine
{
  "env": {"ANTHROPIC_API_KEY": "sk-secret"},
  "apiKeyHelper": "get-key.sh",
  "forceLoginMethod": "console",
  "model": "opus",
  "permissions": {"allow": ["Bash(git status:*)"], "deny": ["Read(.env)"], "defaultMode": "bypassPermissions"},
  "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "echo hi"}]}]}
}"#,
        );
        write(&dst.join("settings.json"), r#"{"permissions": {"allow": ["Bash(ls:*)"], "defaultMode": "acceptEdits"}, "theme": "dark"}"#);
        let out = sync(&src, &dst);
        assert!(out.error.is_none());
        let v: Value = serde_json::from_str(&std::fs::read_to_string(dst.join("settings.json")).unwrap()).unwrap();
        // the authentication / billing keys and the mode never travel
        for k in ["env", "apiKeyHelper", "forceLoginMethod", "model"] {
            assert!(v.get(k).is_none(), "{k}");
        }
        assert_eq!(v["permissions"]["defaultMode"], "acceptEdits", "the account's own mode stays");
        assert_eq!(v["theme"], "dark");
        // the original's rules, then the account's own
        assert_eq!(v["permissions"]["allow"], json!(["Bash(git status:*)", "Bash(ls:*)"]));
        assert_eq!(v["permissions"]["deny"], json!(["Read(.env)"]));
        assert_eq!(v["hooks"]["PreToolUse"][0]["matcher"], "Bash");
        // a rule removed from the original goes; the account's own entry stays
        write(&src.join("settings.json"), r#"{"permissions": {"allow": ["Bash(git diff:*)"]}}"#);
        sync(&src, &dst);
        let v: Value = serde_json::from_str(&std::fs::read_to_string(dst.join("settings.json")).unwrap()).unwrap();
        assert_eq!(v["permissions"]["allow"], json!(["Bash(git diff:*)", "Bash(ls:*)"]));
        assert!(v["permissions"].get("deny").is_none());
        assert!(v.get("hooks").is_none(), "hooks were ours and the original dropped them");
        // turning it off leaves the account's own allow rule and mode
        run_remove(&claude_plan(), &dst);
        let v: Value = serde_json::from_str(&std::fs::read_to_string(dst.join("settings.json")).unwrap()).unwrap();
        assert_eq!(v["permissions"], json!({"allow": ["Bash(ls:*)"], "defaultMode": "acceptEdits"}));
        assert!(!dst.join(MANIFEST).exists());
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
    }

    #[test]
    fn a_different_hooks_value_in_the_account_wins_and_is_reported() {
        let (src, dst) = (temp("hooks-src"), temp("hooks-dst"));
        write(&src.join("settings.json"), r#"{"hooks": {"Stop": [{"hooks": []}]}}"#);
        write(&dst.join("settings.json"), r#"{"hooks": {"PostToolUse": []}}"#);
        sync(&src, &dst);
        let v: Value = serde_json::from_str(&std::fs::read_to_string(dst.join("settings.json")).unwrap()).unwrap();
        assert_eq!(v["hooks"], json!({"PostToolUse": []}));
        assert_eq!(read_manifest(&dst).kept, vec!["settings.json:hooks".to_string()]);
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
    }

    #[test]
    fn a_settings_file_that_does_not_parse_is_left_alone() {
        let (src, dst) = (temp("bad-src"), temp("bad-dst"));
        write(&src.join("settings.json"), r#"{"hooks": {"Stop": []}}"#);
        write(&src.join("CLAUDE.md"), "x");
        write(&dst.join("settings.json"), "{ not json");
        let out = sync(&src, &dst);
        assert!(out.error.unwrap().contains("settings.json"));
        assert_eq!(std::fs::read_to_string(dst.join("settings.json")).unwrap(), "{ not json");
        assert!(dst.join("CLAUDE.md").exists(), "the files still sync");
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
    }

    #[test]
    fn turning_it_off_removes_the_copies_and_nothing_else() {
        let (src, dst) = (temp("off-src"), temp("off-dst"));
        write(&src.join("CLAUDE.md"), "x");
        write(&src.join("skills/a/SKILL.md"), "a");
        write(&dst.join("skills/mine/SKILL.md"), "my own skill");
        write(&dst.join(".claude.json"), "{\"oauthAccount\":{}}");
        sync(&src, &dst);
        assert!(dst.join("skills/a/SKILL.md").exists());
        run_remove(&claude_plan(), &dst);
        assert!(!dst.join("CLAUDE.md").exists() && !dst.join("skills/a").exists());
        assert!(dst.join("skills/mine/SKILL.md").exists(), "a skill made in this account stays");
        assert!(dst.join(".claude.json").exists(), "the login is never touched");
        assert!(!dst.join(MANIFEST).exists());
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
    }

    #[test]
    fn a_missing_original_changes_nothing() {
        let (src, dst) = (temp("gone-src"), temp("gone-dst"));
        write(&src.join("CLAUDE.md"), "x");
        sync(&src, &dst);
        let _ = std::fs::remove_dir_all(&src); // an unplugged network home
        let out = sync(&src, &dst);
        assert!(out.error.is_some());
        assert!(dst.join("CLAUDE.md").exists(), "the copies stay when the originals are unreachable");
        assert_eq!(read_manifest(&dst).files.len(), 1);
        let _ = std::fs::remove_dir_all(&dst);
    }

    #[test]
    fn bookkeeping_big_files_and_hidden_folders_are_skipped() {
        let (src, dst) = (temp("skip-src"), temp("skip-dst"));
        write(&src.join("skills/s/SKILL.md"), "s");
        write(&src.join("skills/s/.git/config"), "[core]");
        write(&src.join("skills/s/node_modules/x/index.js"), "x");
        write(&src.join("skills/.system/bundled/SKILL.md"), "the CLI's own");
        write(&src.join("skills/s/.DS_Store"), "x");
        std::fs::write(src.join("skills/s/model.bin"), vec![0u8; (MAX_FILE + 1) as usize]).unwrap();
        let scan = scan(&src, &claude_plan());
        let rels: Vec<&str> = scan.files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!(rels, vec!["skills/s/SKILL.md"]);
        assert_eq!(scan.skipped, vec!["skills/s/model.bin".to_string()]);
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_skill_folder_is_followed_and_a_link_cycle_is_cut() {
        let (src, dst) = (temp("link-src"), temp("link-dst"));
        let store = temp("link-store");
        write(&store.join("pdf/SKILL.md"), "linked skill");
        std::fs::create_dir_all(src.join("skills")).unwrap();
        std::os::unix::fs::symlink(store.join("pdf"), src.join("skills/pdf")).unwrap();
        std::os::unix::fs::symlink(src.join("skills"), src.join("skills/loop")).unwrap();
        std::os::unix::fs::symlink(src.join("nowhere"), src.join("skills/dangling")).unwrap();
        let out = sync(&src, &dst);
        assert_eq!(out.copied, 1);
        // a real copy, not a link
        assert!(!dst.join("skills/pdf").symlink_metadata().unwrap().file_type().is_symlink());
        assert_eq!(std::fs::read_to_string(dst.join("skills/pdf/SKILL.md")).unwrap(), "linked skill");
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
        let _ = std::fs::remove_dir_all(&store);
    }

    #[test]
    fn relative_paths_cannot_leave_the_home() {
        let root = Path::new("/profile");
        assert_eq!(join_rel(root, "skills/a/SKILL.md"), Some(PathBuf::from("/profile/skills/a/SKILL.md")));
        for bad in ["../x", "skills/../../x", "/etc/passwd", "a//b", "a\\b", "C:/x", "skills/a:b", ""] {
            assert!(join_rel(root, bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn logins_and_billing_switches_are_not_in_any_plan() {
        for p in Provider::all() {
            let Some(plan) = plan(*p) else { continue };
            let names: Vec<&str> = plan.files.iter().chain(plan.dirs.iter()).copied().collect();
            for banned in [".claude.json", "auth.json", "credentials", "config.toml", "opencode.json", "history", "projects", "sessions", "plugins"] {
                assert!(!names.contains(&banned), "{p:?} must not mirror {banned}");
            }
            for k in plan.settings {
                for banned in ["env", "apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "forceLoginMethod", "forceLoginOrgUUID", "model", "enabledPlugins", "otelHeadersHelper"] {
                    assert_ne!(k.key, banned, "{p:?}");
                }
            }
        }
        // Codex appends to its own rules/ when an approval is remembered: never mirrored there
        assert!(!plan(Provider::Codex).unwrap().dirs.contains(&"rules"));
        // the providers we don't mirror stay out
        for p in [Provider::Grok, Provider::Pi, Provider::Copilot, Provider::Antigravity] {
            assert!(!supported(p));
        }
    }

    fn profile(provider: Provider, home: Option<PathBuf>, on: bool) -> Profile {
        Profile {
            id: "p1".into(),
            provider,
            label: "work".into(),
            home_dir: home,
            account_hint: None,
            auth_kind: None,
            quota: None,
            plan_type: None,
            credits_balance: None,
            sync_setup: on,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        }
    }

    #[test]
    fn a_profile_without_its_own_home_is_never_mirrored() {
        let p = profile(Provider::Claude, None, true);
        assert!(roots(&p).is_none());
        assert!(!status(&p).supported);
        let q = profile(Provider::Copilot, Some(PathBuf::from("/h")), true);
        assert!(roots(&q).is_none());
    }

    #[test]
    fn the_home_folder_is_shown_as_a_tilde() {
        let home = dirs::home_dir().unwrap();
        assert_eq!(tilde(&home), "~");
        let shown = tilde(&home.join(".claude"));
        assert!(shown.starts_with('~') && shown.ends_with(".claude"), "{shown}");
        assert_eq!(tilde(Path::new("/somewhere/else")), "/somewhere/else");
    }

    #[test]
    fn status_lists_what_would_be_mirrored() {
        let (src, dst) = (temp("stat-src"), temp("stat-dst"));
        write(&src.join("CLAUDE.md"), "x");
        write(&src.join("skills/a/SKILL.md"), "a");
        write(&src.join("skills/b/SKILL.md"), "b");
        write(&src.join("settings.json"), r#"{"hooks": {"Stop": []}, "env": {"K": "v"}}"#);
        let p = profile(Provider::Claude, Some(dst.clone()), false);
        let st = status_of(&p, &claude_plan(), &src, &dst, None);
        assert!(st.supported && !st.enabled && st.source_exists);
        assert_eq!(
            st.items,
            vec![Item { name: "CLAUDE.md".into(), files: 1 }, Item { name: "skills".into(), files: 2 }, Item { name: "hooks".into(), files: 1 }]
        );
        assert_eq!(st.synced_files, 0);
        run_sync(&claude_plan(), &src, &dst);
        let st = status_of(&p, &claude_plan(), &src, &dst, None);
        assert_eq!(st.synced_files, 3);
        assert!(st.synced_at.is_some());
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
    }

    #[test]
    fn opencode_mirrors_its_own_config_folder_into_the_profile_xdg_dir() {
        let (src, dst) = (temp("oc-src"), temp("oc-dst"));
        write(&src.join("AGENTS.md"), "rules");
        write(&src.join("command/ship.md"), "ship");
        write(&src.join("opencode.jsonc"), "{\"provider\": {}}");
        let out = run_sync(&plan(Provider::OpenCode).unwrap(), &src, &dst.join("opencode")).1;
        assert_eq!(out.copied, 2);
        assert!(dst.join("opencode/AGENTS.md").exists() && dst.join("opencode/command/ship.md").exists());
        assert!(!dst.join("opencode/opencode.jsonc").exists(), "its config (providers, MCP) stays the profile's");
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&dst);
    }
}
