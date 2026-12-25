//! The skill directory of the Customize page: installs a skill from the
//! curated catalog (`src/skills-catalog.json`, built by
//! `scripts/skills-catalog.mjs`) into one account's own skills folder, lists
//! what that folder holds, and removes what Renviel installed.
//!
//! Safety rests on the manifest (`skills-manifest.json`, compiled in): every
//! entry is pinned to a commit and lists each file with its SHA-256 and size.
//! An install fetches exactly those files from raw.githubusercontent.com at
//! that commit, refuses any byte that doesn't match, writes into a temporary
//! folder beside the target and only then renames it into place — a failed or
//! tampered download leaves nothing behind. The webview names an entry by id;
//! it never passes a URL, a path or a file list. Nothing installed is run: a
//! skill is instructions (and sometimes scripts) the account's CLI reads when
//! the model decides to use it. A folder Renviel didn't make (the person's own
//! skill, a "Use my CLI setup" copy) is never replaced or removed: only a
//! folder holding our `.renviel-skill.json` marker is.

use crate::engine;
use crate::model::{Profile, Provider};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const MANIFEST: &str = include_str!("../skills-manifest.json");
pub const MARKER: &str = ".renviel-skill.json";
const RAW: &str = "https://raw.githubusercontent.com";
/// one listed file is never bigger than this (the generator's own cap)
const MAX_FILE: u64 = 2 * 1024 * 1024;
/// a SKILL.md read for the list: its frontmatter is at the top
const HEAD: u64 = 16 * 1024;

#[derive(Deserialize, Clone)]
struct Entry {
    repo: String,
    commit: String,
    path: String,
    name: String,
    /// [relative path, sha256 hex, size, executable 0|1]
    files: Vec<(String, String, u64, u8)>,
    /// the source's license, SPDX (the catalog shows it too)
    #[serde(default)]
    license: String,
    /// the source's own license text when the skill's folder holds none:
    /// [path in the repository, sha256 hex, size]
    #[serde(default)]
    license_file: Option<(String, String, u64)>,
}

/// The file every install gets: where the copy came from and under which license.
const ATTRIBUTION: &str = "ATTRIBUTION.md";

fn is_license_name(rel: &str) -> bool {
    let base = rel.rsplit('/').next().unwrap_or(rel).to_ascii_uppercase();
    let stem = base.split('.').next().unwrap_or("");
    matches!(stem, "LICENSE" | "LICENCE" | "COPYING")
}

/// ATTRIBUTION.md: the copy's source (repository, commit, folder), its license
/// and where the license text is, so the licenses' notice terms travel with the
/// copy (MIT and Apache-2.0 ask for the license text with every copy,
/// CC-BY-SA-4.0 for the author, the license and a link).
fn attribution(e: &Entry, license_text: Option<&str>) -> String {
    let url = format!("https://github.com/{}/tree/{}/{}", e.repo, e.commit, e.path);
    let license = if e.license.is_empty() { "see the source" } else { e.license.as_str() };
    let spdx = if e.license.is_empty() { String::new() } else { format!(" (https://spdx.org/licenses/{}.html)", e.license) };
    let text = match license_text {
        Some(f) => format!("The license text is in `{f}` in this folder."),
        None => "The source states this license for the skill but holds no license file of its own; the link above has the source's own words.".to_string(),
    };
    format!(
        "# {name}\n\nAn unmodified copy of `{path}` from {url}, downloaded by Renviel.\n\n\
         License: {license}{spdx}. {text}\n\n\
         The skill belongs to its authors (the repository above). Renviel is not affiliated with them.\n",
        name = e.name,
        path = e.path,
    )
}

fn manifest() -> &'static HashMap<String, Entry> {
    static M: OnceLock<HashMap<String, Entry>> = OnceLock::new();
    M.get_or_init(|| serde_json::from_str(MANIFEST).expect("skills-manifest.json"))
}

/// The folder an account's CLI reads its user skills from: Claude Code and
/// Codex `<config home>/skills` (CLAUDE_CONFIG_DIR / CODEX_HOME, probed in
/// setup_sync.rs), OpenCode `<XDG_CONFIG_HOME>/opencode/skills`, which for a
/// profile is its home. None for the providers that don't read skills there.
pub fn skills_dir(profile: &Profile) -> Option<PathBuf> {
    let home = profile.home_dir.clone()?;
    match profile.provider {
        Provider::Claude | Provider::Codex => Some(home.join("skills")),
        Provider::OpenCode => Some(home.join("opencode").join("skills")),
        _ => None,
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct Marker {
    id: String,
    commit: String,
    installed_at: i64,
}

#[derive(Serialize, Clone, Debug)]
pub struct InstalledSkill {
    /// the folder's name (what the CLI calls it)
    pub name: String,
    /// the frontmatter's description, cut short
    pub description: String,
    /// the catalog entry when Renviel installed it
    pub catalog_id: Option<String>,
    /// the commit it was installed from (the catalog may have moved on)
    pub commit: Option<String>,
    pub path: String,
    /// the folder holds `ATTRIBUTION.md`. A copy Renviel installed before the
    /// licence travelled with it (2026-10-21) has none — and no newer commit
    /// to offer as an update, so the window offers the update for this
    pub attributed: bool,
}

/// A skill folder name is one plain path component.
fn plain_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name != "."
        && name != ".."
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !name.starts_with('.')
}

/// A listed relative path: plain components only, no absolute path or `..`.
fn plain_rel(rel: &str) -> bool {
    !rel.is_empty()
        && !rel.starts_with('/')
        && !rel.contains('\\')
        && !rel.contains(':')
        && rel.split('/').all(|c| !c.is_empty() && c != "." && c != "..")
}

fn read_marker(dir: &Path) -> Option<Marker> {
    serde_json::from_str(&std::fs::read_to_string(dir.join(MARKER)).ok()?).ok()
}

/// `description:` of a SKILL.md's frontmatter, one line, ≤ 240 characters.
fn description(skill_md: &Path) -> String {
    let mut text = String::new();
    if let Ok(f) = std::fs::File::open(skill_md) {
        let _ = f.take(HEAD).read_to_string(&mut text);
    }
    let Some(rest) = text.strip_prefix("---") else { return String::new() };
    let front = rest.split("\n---").next().unwrap_or("");
    let mut out = String::new();
    let mut taking = false;
    for line in front.lines() {
        if let Some(v) = line.strip_prefix("description:") {
            out = v.trim().trim_start_matches(['|', '>', '-']).trim().trim_matches(['"', '\'']).to_string();
            taking = true;
        } else if taking && line.starts_with([' ', '\t']) {
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(line.trim());
        } else if taking {
            break;
        }
    }
    let one: String = out.chars().filter(|c| !c.is_control()).collect();
    if one.chars().count() > 240 {
        one.chars().take(239).collect::<String>() + "…"
    } else {
        one
    }
}

/// What an account's skills folder holds, by name.
pub fn list(profile: &Profile) -> Vec<InstalledSkill> {
    let Some(dir) = skills_dir(profile) else { return vec![] };
    list_in(&dir)
}

fn list_in(dir: &Path) -> Vec<InstalledSkill> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    let mut out: Vec<InstalledSkill> = rd
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            // a followed link counts (`npx skills add` links folders in)
            let path = e.path();
            if name.starts_with('.') || !path.is_dir() || !path.join("SKILL.md").is_file() {
                return None;
            }
            let marker = read_marker(&path);
            Some(InstalledSkill {
                description: description(&path.join("SKILL.md")),
                catalog_id: marker.as_ref().map(|m| m.id.clone()),
                commit: marker.map(|m| m.commit),
                attributed: path.join(ATTRIBUTION).is_file(),
                path: path.to_string_lossy().to_string(),
                name,
            })
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

fn sha256_hex(b: &[u8]) -> String {
    Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect()
}

/// Fetches one listed file and checks it is exactly the listed bytes.
type Fetch<'a> = dyn Fn(&str) -> Result<Vec<u8>, String> + 'a;

fn http_fetch(url: &str) -> Result<Vec<u8>, String> {
    let res = engine::http().get(url).call().map_err(|e| format!("skill:download:{e}"))?;
    res.into_body()
        .with_config()
        .limit(MAX_FILE + 1)
        .read_to_vec()
        .map_err(|e| format!("skill:download:{e}"))
}

/// Writes the entry's files into a temporary folder under `dir`, checking
/// every one, then puts it in place as `dir/<name>`. `fetch` is the network
/// (a stand-in in tests).
fn install_with(dir: &Path, id: &str, fetch: &Fetch) -> Result<PathBuf, String> {
    let e = manifest().get(id).ok_or_else(|| format!("skill:unknown:{id}"))?;
    install_entry(dir, id, e, fetch)
}

fn install_entry(dir: &Path, id: &str, e: &Entry, fetch: &Fetch) -> Result<PathBuf, String> {
    if !plain_name(&e.name) {
        return Err(format!("skill:bad-name:{}", e.name));
    }
    let target = dir.join(&e.name);
    if target.symlink_metadata().is_ok() {
        // only our own copy may be replaced (an update or a reinstall)
        let ours = target.is_dir() && !target.symlink_metadata().map(|m| m.file_type().is_symlink()).unwrap_or(true) && read_marker(&target).is_some();
        if !ours {
            return Err(format!("skill:exists:{}", e.name));
        }
    }
    std::fs::create_dir_all(dir).map_err(|err| format!("skill:write:{err}"))?;
    let tmp = dir.join(format!(".renviel-tmp-{}-{}", e.name, uuid::Uuid::new_v4().simple()));
    let result = (|| {
        for (rel, sha, size, exec) in &e.files {
            if !plain_rel(rel) || *size > MAX_FILE || rel == MARKER {
                return Err(format!("skill:bad-file:{rel}"));
            }
            let url = format!("{RAW}/{}/{}/{}/{}", e.repo, e.commit, e.path, encode_path(rel));
            let bytes = fetch(&url)?;
            if bytes.len() as u64 != *size || sha256_hex(&bytes) != *sha {
                return Err(format!("skill:mismatch:{rel}"));
            }
            let dest = tmp.join(rel);
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent).map_err(|err| format!("skill:write:{err}"))?;
            }
            std::fs::write(&dest, &bytes).map_err(|err| format!("skill:write:{err}"))?;
            #[cfg(unix)]
            if *exec == 1 {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755));
            }
            #[cfg(not(unix))]
            let _ = exec;
        }
        // the source's license text when the folder holds none of its own
        let mut license_text = e.files.iter().map(|f| f.0.as_str()).find(|rel| is_license_name(rel)).map(str::to_string);
        if license_text.is_none() {
            if let Some((rp, sha, size)) = &e.license_file {
                let base = rp.rsplit('/').next().unwrap_or(rp);
                if !plain_rel(rp) || !is_license_name(base) || *size > MAX_FILE {
                    return Err(format!("skill:bad-file:{rp}"));
                }
                let url = format!("{RAW}/{}/{}/{}", e.repo, e.commit, encode_path(rp));
                let bytes = fetch(&url)?;
                if bytes.len() as u64 != *size || sha256_hex(&bytes) != *sha {
                    return Err(format!("skill:mismatch:{rp}"));
                }
                std::fs::write(tmp.join(base), &bytes).map_err(|err| format!("skill:write:{err}"))?;
                license_text = Some(base.to_string());
            }
        }
        if !e.files.iter().any(|f| f.0 == ATTRIBUTION) {
            std::fs::write(tmp.join(ATTRIBUTION), attribution(e, license_text.as_deref())).map_err(|err| format!("skill:write:{err}"))?;
        }
        let marker = Marker { id: id.to_string(), commit: e.commit.clone(), installed_at: chrono::Utc::now().timestamp_millis() };
        std::fs::write(tmp.join(MARKER), serde_json::to_vec_pretty(&marker).unwrap_or_default()).map_err(|err| format!("skill:write:{err}"))?;
        if target.exists() {
            std::fs::remove_dir_all(&target).map_err(|err| format!("skill:write:{err}"))?;
        }
        std::fs::rename(&tmp, &target).map_err(|err| format!("skill:write:{err}"))
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&tmp);
    }
    result.map(|_| target)
}

/// Percent-encodes what a URL path can't carry as it is (spaces, `#`, `?`,
/// non-ASCII); `/` stays a separator.
fn encode_path(rel: &str) -> String {
    let mut out = String::new();
    for b in rel.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn install(profile: &Profile, id: &str) -> Result<InstalledSkill, String> {
    let dir = skills_dir(profile).ok_or_else(|| format!("skill:unsupported:{}", profile.provider.as_str()))?;
    let path = install_with(&dir, id, &http_fetch)?;
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    list(profile).into_iter().find(|s| s.name == name).ok_or_else(|| "skill:write:missing".to_string())
}

/// Removes a skill folder Renviel installed; anything else is refused.
pub fn remove(profile: &Profile, name: &str) -> Result<(), String> {
    let dir = skills_dir(profile).ok_or_else(|| format!("skill:unsupported:{}", profile.provider.as_str()))?;
    remove_in(&dir, name)
}

fn remove_in(dir: &Path, name: &str) -> Result<(), String> {
    if !plain_name(name) {
        return Err(format!("skill:bad-name:{name}"));
    }
    let target = dir.join(name);
    let meta = target.symlink_metadata().map_err(|_| format!("skill:missing:{name}"))?;
    if meta.file_type().is_symlink() || !meta.is_dir() || read_marker(&target).is_none() {
        return Err(format!("skill:not-ours:{name}"));
    }
    std::fs::remove_dir_all(&target).map_err(|e| format!("skill:write:{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("renviel-skills-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn the_manifest_is_well_formed() {
        assert!(manifest().len() >= 40);
        for (id, e) in manifest() {
            assert!(plain_name(&e.name), "{id}: {}", e.name);
            assert_eq!(e.commit.len(), 40, "{id} pinned to a full commit");
            assert!(e.files.iter().any(|f| f.0 == "SKILL.md"), "{id}");
            for (rel, sha, size, _) in &e.files {
                assert!(plain_rel(rel), "{id}: {rel}");
                assert_eq!(sha.len(), 64);
                assert!(*size <= MAX_FILE);
            }
        }
    }

    /// Every catalog skill carries its license: its own file, the source's
    /// root one, or (a source with none) the attribution says so.
    #[test]
    fn every_skill_knows_its_license() {
        for (id, e) in manifest() {
            assert!(!e.license.is_empty(), "{id}");
            let own = e.files.iter().any(|f| is_license_name(&f.0));
            if let Some((rp, sha, _)) = &e.license_file {
                assert!(!own, "{id}: has its own and the source's");
                assert!(plain_rel(rp) && is_license_name(rp) && sha.len() == 64, "{id}: {rp}");
            }
            let text = attribution(e, None);
            assert!(text.contains(&e.repo) && text.contains(&e.commit), "{id}");
        }
        // the license with the share-alike term is the one that needs it most
        assert!(manifest().values().filter(|e| e.license == "CC-BY-SA-4.0").all(|e| e.license_file.is_some()));
        assert!(is_license_name("LICENSE.txt") && is_license_name("x/COPYING") && !is_license_name("license-plate.md") && is_license_name("Licence"));
    }

    #[test]
    fn paths_and_names_stay_inside() {
        for bad in ["", ".", "..", ".hidden", "a/b", "a\\b", "../x"] {
            assert!(!plain_name(bad), "{bad}");
        }
        for bad in ["/etc/passwd", "../x", "a/../b", "a//b", "C:/x", "a\\b"] {
            assert!(!plain_rel(bad), "{bad}");
        }
        assert!(plain_rel("references/a b.md"));
        assert_eq!(encode_path("a b/#c?.md"), "a%20b/%23c%3F.md");
    }

    #[test]
    fn installs_checks_every_byte_and_removes_only_its_own() {
        // a one-file entry: superpowers' writing-plans
        let id = "superpowers-writing-plans";
        let e = manifest().get(id).unwrap();
        let dir = tmp();
        // the real bytes aren't here offline: a wrong body must be refused…
        let wrong = |_: &str| Ok(b"not the file".to_vec());
        let err = install_with(&dir, id, &wrong).unwrap_err();
        assert!(err.starts_with("skill:mismatch:"), "{err}");
        // …and leave nothing behind, not even the temporary folder
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);

        // a body with the listed hash is accepted (write the fixture so it hashes right)
        let body = b"---\nname: writing-plans\ndescription: Use when you have a spec\n---\n# x\n".to_vec();
        let fake_sha = sha256_hex(&body);
        let mut patched: Vec<(String, String, u64, u8)> = e.files.clone();
        patched[0].1 = fake_sha.clone();
        patched[0].2 = body.len() as u64;
        let license = b"MIT License\n\nCopyright (c) the authors\n".to_vec();
        let fake = Entry {
            repo: e.repo.clone(),
            commit: e.commit.clone(),
            path: e.path.clone(),
            name: e.name.clone(),
            files: patched,
            license: "MIT".into(),
            license_file: Some(("LICENSE".into(), sha256_hex(&license), license.len() as u64)),
        };
        let fetch = |url: &str| Ok(if url.ends_with("/LICENSE") { license.clone() } else { body.clone() });
        let target = install_entry(&dir, id, &fake, &fetch).unwrap();
        assert!(target.join("SKILL.md").is_file());
        // the source's license text and the attribution travel with the copy
        assert_eq!(std::fs::read(target.join("LICENSE")).unwrap(), license);
        let attr = std::fs::read_to_string(target.join(ATTRIBUTION)).unwrap();
        assert!(attr.contains(&format!("https://github.com/{}/tree/{}/{}", e.repo, e.commit, e.path)), "{attr}");
        assert!(attr.contains("License: MIT") && attr.contains("`LICENSE`"), "{attr}");
        assert_eq!(read_marker(&target).unwrap().commit, e.commit);
        assert_eq!(description(&target.join("SKILL.md")), "Use when you have a spec");
        // a copy from before the licence travelled with it reads as unattributed
        let listed = |name: &str| list_in(&dir).into_iter().find(|s| s.name == name).unwrap();
        assert!(listed(&e.name).attributed);
        std::fs::remove_file(target.join(ATTRIBUTION)).unwrap();
        let old = listed(&e.name);
        assert!(!old.attributed && old.catalog_id.as_deref() == Some(id), "the window offers the update for it");
        assert_eq!(serde_json::to_value(&old).unwrap()["attributed"], serde_json::json!(false));

        // a person's own skill of the same name is never replaced or removed
        let own = dir.join("mine");
        std::fs::create_dir_all(&own).unwrap();
        std::fs::write(own.join("SKILL.md"), "---\nname: mine\n---\n").unwrap();
        assert!(remove_in(&dir, "mine").unwrap_err().starts_with("skill:not-ours"));
        assert!(own.join("SKILL.md").exists());
        assert!(remove_in(&dir, "../mine").is_err());
        // ours goes
        remove_in(&dir, &e.name).unwrap();
        assert!(!target.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_existing_folder_that_isnt_ours_blocks_the_install() {
        let id = "superpowers-writing-plans";
        let name = &manifest().get(id).unwrap().name;
        let dir = tmp();
        std::fs::create_dir_all(dir.join(name)).unwrap();
        std::fs::write(dir.join(name).join("SKILL.md"), "mine").unwrap();
        let err = install_with(&dir, id, &|_| Ok(vec![])).unwrap_err();
        assert!(err.starts_with("skill:exists:"), "{err}");
        assert_eq!(std::fs::read_to_string(dir.join(name).join("SKILL.md")).unwrap(), "mine");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The real network: installs one small skill from GitHub into a temp
    /// folder. `cargo test skills -- --ignored`.
    #[test]
    #[ignore]
    fn real_install_from_github() {
        let dir = tmp();
        for id in ["superpowers-writing-plans", "anthropic-mcp-builder", "openai-gh-fix-ci", "tob-sharp-edges", "vercel-writing"] {
            let t = install_with(&dir, id, &http_fetch).unwrap();
            let e = manifest().get(id).unwrap();
            for (rel, sha, _, _) in &e.files {
                assert_eq!(&sha256_hex(&std::fs::read(t.join(rel)).unwrap()), sha);
            }
            if let Some((rp, sha, _)) = &e.license_file {
                assert_eq!(&sha256_hex(&std::fs::read(t.join(rp.rsplit('/').next().unwrap())).unwrap()), sha, "{id}");
            }
            assert!(t.join(ATTRIBUTION).is_file(), "{id}");
            assert!(read_marker(&t).is_some());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
