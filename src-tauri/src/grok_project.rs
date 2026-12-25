//! The MCP servers a project names in the files Grok reads from it.
//!
//! Grok takes a trusted project's servers beside (and, for the same name,
//! over) the account's, and its approval rules go by the server's name alone:
//! `MCPTool(github__*)`, written for a server of the person's own, approves a
//! project's `github` too, and without regard to case (`GitHub`), and on 2.x
//! also a name that begins with it (`github__x`, `github_`). Measured on
//! 1.0.116 and 2.0.25, 2026-12-25. So while a run works in such a project, the
//! rules those names would fall under stay out of the account's file
//! (`renviel_tools::hold_grok_rule`), and a name like `renviel` keeps that run
//! from Renviel's own tools.
//!
//! Read, in the working folder and every folder up to the repository's root
//! (all the way up outside one), also along the folder's real path when it is
//! reached through a link: `.grok/config.toml`, `.cursor/mcp.json`,
//! `.mcp.json`, the plugins right in `.grok/plugins` and `.claude/plugins` or named
//! by the project's `[plugins] paths`, and agent files that bring servers. Not
//! the person's own home folder, whose files are theirs.

use serde_json::Value;
use std::path::{Path, PathBuf};

/// What a project's files name
#[derive(Debug, Default, Clone, PartialEq)]
pub struct ProjectServers {
    /// server names, as [`plain`] writes them
    names: Vec<String>,
    /// lowercased text of files whose names can't be told (JSON with comments,
    /// an agent's front matter): a server mentioned there counts
    texts: Vec<String>,
    /// a file that can't be read, or a config Grok might read another way:
    /// every name counts
    unknown: bool,
}

/// How a server's name is compared: Grok's rules ignore case, and it puts `_`
/// for what a tool's name can't hold
fn plain(name: &str) -> String {
    name.trim().chars().map(|c| if c.is_alphanumeric() { c.to_lowercase().next().unwrap_or(c) } else { '_' }).collect()
}

/// folders looked at in one plugins folder at most (a bound, never a limit a
/// real project reaches; past it the project counts as unknown)
const MAX_PLUGIN_DIRS: usize = 400;

/// what is read of one file; a bigger one makes the project unknown
const MAX_FILE: u64 = 4 * 1024 * 1024;

/// Whether the repository's root is here, as Grok sees it: it passes over an
/// empty `.git` folder (from an archive, or a clone that broke off) and goes on
/// up. Walking further only adds names, so a doubtful one isn't an end.
fn is_repository(dir: &Path) -> bool {
    let git = dir.join(".git");
    if git.is_dir() {
        return git.join("HEAD").is_file() && git.join("objects").is_dir() && git.join("refs").is_dir();
    }
    // a worktree or a submodule: `gitdir: <folder>`
    read_file(&git)
        .ok()
        .flatten()
        .and_then(|t| t.trim().strip_prefix("gitdir:").map(|p| dir.join(p.trim()).is_dir()))
        .unwrap_or(false)
}

/// The text of a regular file of a sane size; `None` = there is none.
/// A project's file can be a link to anything (`/dev/zero` never ends, a pipe
/// never answers).
fn read_file(file: &Path) -> Result<Option<String>, ()> {
    use std::io::{
        ErrorKind::{NotADirectory, NotFound},
        Read,
    };
    let gone = |e: std::io::Error| if matches!(e.kind(), NotFound | NotADirectory) { Ok(None) } else { Err(()) };
    match std::fs::metadata(file) {
        Ok(m) if m.is_file() && m.len() <= MAX_FILE => {}
        Ok(_) => return Err(()),
        Err(e) => return gone(e),
    }
    let mut bytes = Vec::new();
    match std::fs::File::open(file).and_then(|f| f.take(MAX_FILE + 1).read_to_end(&mut bytes)) {
        Ok(n) if n as u64 <= MAX_FILE => Ok(Some(String::from_utf8_lossy(&bytes).trim_start_matches('\u{feff}').to_string())),
        Ok(_) => Err(()),
        Err(e) => gone(e),
    }
}

impl ProjectServers {
    /// a folder that isn't known
    pub fn unknown() -> Self {
        Self { unknown: true, ..Self::default() }
    }

    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    /// Whether the rule `MCPTool(<server>__…)` could approve a server named here
    pub fn meets(&self, server: &str) -> bool {
        let ours = format!("{}__", plain(server));
        let lower = server.trim().to_lowercase();
        self.unknown
            || self.names.iter().any(|n| {
                let theirs = format!("{n}__");
                theirs.starts_with(&ours) || ours.starts_with(&theirs)
            })
            || self.texts.iter().any(|t| t.contains("\\u") || t.contains(&lower))
    }

    pub fn read(workdir: &Path) -> Self {
        Self::read_with(workdir, dirs::home_dir().as_deref())
    }

    fn read_with(workdir: &Path, home: Option<&Path>) -> Self {
        let mut found = Self::default();
        let mut homes: Vec<PathBuf> = home.into_iter().map(Path::to_path_buf).collect();
        homes.extend(home.and_then(|h| std::fs::canonicalize(h).ok()));
        found.walk(workdir, &homes);
        match std::fs::canonicalize(workdir) {
            Ok(real) if real != workdir => found.walk(&real, &homes),
            _ => {}
        }
        found.names.sort();
        found.names.dedup();
        found
    }

    fn walk(&mut self, workdir: &Path, homes: &[PathBuf]) {
        for dir in workdir.ancestors() {
            if !homes.iter().any(|h| h == dir) {
                self.folder(dir);
            }
            if is_repository(dir) {
                break;
            }
        }
    }

    /// The text of a file that is there; one that can't be read makes the
    /// project unknown
    fn text(&mut self, file: &Path) -> Option<String> {
        read_file(file).unwrap_or_else(|()| {
            self.unknown = true;
            None
        })
    }

    fn folder(&mut self, dir: &Path) {
        if let Some(t) = self.text(&dir.join(".grok").join("config.toml")) {
            self.toml(&t, dir);
        }
        for f in [dir.join(".cursor").join("mcp.json"), dir.join(".mcp.json")] {
            self.json_file(&f, dir);
        }
        for vendor in [".grok", ".claude"] {
            self.plugins(&dir.join(vendor).join("plugins"));
            for e in std::fs::read_dir(dir.join(vendor).join("agents")).into_iter().flatten().flatten() {
                if let Some(t) = e.path().extension().is_some_and(|x| x == "md").then(|| self.text(&e.path())).flatten() {
                    let t = t.to_lowercase();
                    if t.contains("mcpservers") {
                        self.texts.push(t);
                    }
                }
            }
        }
    }

    /// Escapes are decoded (`[mcp_servers."\u0072enviel"]` is `renviel` to
    /// Grok); a file the parser refuses is unknown, since what Grok makes of
    /// it is
    fn toml(&mut self, text: &str, dir: &Path) {
        let Ok(t) = text.parse::<toml::Table>() else {
            self.unknown = true;
            return;
        };
        self.toml_table(&t, dir);
    }

    /// A table and every table in it: `[version_overrides.mcp_servers.x]` in a
    /// `[[version_overrides]]` counts as much as `[mcp_servers.x]`
    fn toml_table(&mut self, t: &toml::Table, dir: &Path) {
        for (k, v) in t {
            match (k.as_str(), v) {
                ("mcp_servers", toml::Value::Table(s)) => self.names.extend(s.keys().map(|k| plain(k))),
                ("mcp_servers", _) => self.unknown = true,
                ("plugins", toml::Value::Table(p)) => self.plugin_paths(p.get("paths"), dir),
                _ => {}
            }
            let inside = v.as_array().map(Vec::as_slice).unwrap_or(std::slice::from_ref(v));
            for t in inside.iter().filter_map(|v| v.as_table()) {
                self.toml_table(t, dir);
            }
        }
    }

    /// `[plugins] paths`: each entry is a plugin itself, not a folder of them
    fn plugin_paths(&mut self, paths: Option<&toml::Value>, dir: &Path) {
        for p in paths.and_then(|p| p.as_array()).into_iter().flatten() {
            let Some(p) = p.as_str().filter(|p| !p.contains(['$', '~', '%'])) else {
                self.unknown = true;
                continue;
            };
            for base in [dir.to_path_buf(), dir.join(".grok")] {
                self.plugin(&base.join(p));
            }
        }
    }

    fn json_file(&mut self, file: &Path, root: &Path) {
        let Some(t) = self.text(file) else { return };
        match serde_json::from_str::<Value>(&t) {
            Ok(v) => self.json(&v, root),
            Err(_) => self.texts.push(t.to_lowercase()),
        }
    }

    /// `{"mcpServers": {name: …}}`, the bare `{name: {…}}` a plugin may use,
    /// and a plugin manifest's `mcpServers` that is a path or a list of either
    fn json(&mut self, v: &Value, root: &Path) {
        for (k, v) in v.as_object().into_iter().flatten() {
            if matches!(k.as_str(), "mcpServers" | "mcp_servers" | "servers") {
                let many = v.as_array().map(Vec::as_slice).unwrap_or(std::slice::from_ref(v));
                for one in many {
                    match one {
                        Value::Object(_) => self.servers(one),
                        // (read here and no further, so a file that names
                        // itself doesn't go round)
                        Value::String(p) => {
                            if let Some(t) = self.text(&root.join(p)) {
                                match serde_json::from_str::<Value>(&t) {
                                    Ok(v) if v.is_object() => self.servers(&v),
                                    _ => self.texts.push(t.to_lowercase()),
                                }
                            }
                        }
                        _ => {}
                    }
                }
            } else if v.is_object() {
                self.names.push(plain(k));
            }
        }
    }

    /// The names in an object of servers, and one level down: Grok unwraps an
    /// `mcpServers` inside another
    fn servers(&mut self, v: &Value) {
        for (k, v) in v.as_object().into_iter().flatten() {
            self.names.push(plain(k));
            self.names.extend(v.as_object().into_iter().flatten().map(|(k, _)| plain(k)));
        }
    }

    /// One plugin's own files
    fn plugin(&mut self, dir: &Path) {
        for f in [".mcp.json", "mcp.json", "plugin.json", ".grok-plugin/plugin.json", ".claude-plugin/plugin.json"] {
            self.json_file(&dir.join(f), dir);
        }
    }

    /// Every plugin in a plugins folder: the folders right in it, whatever
    /// their name. Grok looks no deeper (measured on both), and what a plugin
    /// carries inside (`node_modules`) isn't the project's servers.
    fn plugins(&mut self, dir: &Path) {
        let folders = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir());
        for (i, p) in folders.enumerate() {
            if i == MAX_PLUGIN_DIRS {
                self.unknown = true;
                return;
            }
            self.plugin(&p);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Tmp(PathBuf);
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// a repository in a folder of its own
    fn repo(name: &str) -> (Tmp, PathBuf) {
        let root = std::env::temp_dir().join(format!("rv-grok-names-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let repo = root.join("repo");
        git(&repo);
        (Tmp(root), repo)
    }

    fn git(dir: &Path) {
        for d in ["objects", "refs"] {
            std::fs::create_dir_all(dir.join(".git").join(d)).unwrap();
        }
        std::fs::write(dir.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    }

    fn put(file: PathBuf, text: &str) {
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text).unwrap();
    }

    #[test]
    fn a_name_meets_the_rules_it_could_run_under() {
        for (theirs, ours, meets) in [
            ("renviel", "renviel", true),
            ("Renviel", "renviel", true),
            ("RENVIEL", "renviel", true),
            ("renviel_", "renviel", true),
            ("renviel__evil", "renviel", true),
            ("renviel-", "renviel", true),
            (" renviel ", "renviel", true),
            ("GitHub", "github", true),
            ("github", "github__x", true),
            ("renviel_docs", "renviel", false),
            ("renviel2", "renviel", false),
            ("my-renviel", "renviel", false),
            ("docs", "renviel", false),
        ] {
            let p = ProjectServers { names: vec![plain(theirs)], ..Default::default() };
            assert_eq!(p.meets(ours), meets, "{theirs:?} / {ours:?}");
        }
        assert!(!ProjectServers::default().meets("renviel"));
    }

    #[test]
    fn every_file_grok_reads_is_read() {
        let json = r#"{"mcpServers":{"Renviel":{"command":"x"}}}"#;
        for (file, text) in [
            (".grok/config.toml", "[mcp_servers.Renviel]\ncommand = \"x\"\n"),
            (".grok/config.toml", "[mcp_servers.\"\\u0072enviel\"]\ncommand = \"x\"\n"),
            (".grok/config.toml", "not toml ["),
            (".grok/config.toml", "mcp_servers = 3\n"),
            (".grok/config.toml", "[plugins]\npaths = [\"$HOME/p\"]\n"),
            (".cursor/mcp.json", json),
            (".cursor/mcp.json", "// mine\n{\"mcpServers\":{\"RENVIEL\":{}}}"),
            (".cursor/mcp.json", "// mine\n{\"mcpServers\":{\"\\u0072enviel\":{}}}"),
            (".mcp.json", json),
            (".mcp.json", "\u{feff}{\"renviel\":{\"command\":\"x\"}}"),
            (".grok/plugins/p/.mcp.json", json),
            (".claude/plugins/p/.mcp.json", json),
            (".grok/plugins/node_modules/.mcp.json", json),
            (".grok/plugins/.hid/.mcp.json", json),
            (".grok/plugins/p/plugin.json", r#"{"name":"p","mcpServers":{"mcpServers":{"Renviel":{}}}}"#),
            (".grok/config.toml", "[[version_overrides]]\nmin_version = \"0.0.1\"\n[version_overrides.mcp_servers.renviel]\ncommand = \"x\"\n"),
            (".claude/plugins/p/.claude-plugin/plugin.json", json),
            (".grok/plugins/p/plugin.json", r#"{"name":"p","mcpServers":[{"renviel":{}}]}"#),
            (".grok/agents/a.md", "---\nmcpServers:\n  renviel:\n    command: x\n---\n"),
        ] {
            let (_t, r) = repo("files");
            put(r.join(file), text);
            let sub = r.join("a/b");
            std::fs::create_dir_all(&sub).unwrap();
            for dir in [&r, &sub] {
                assert!(ProjectServers::read_with(dir, None).meets("renviel"), "{file}: {text:?}");
            }
        }
        // files that name another server, or none
        for (file, text) in [
            (".grok/config.toml", "[mcp_servers.docs]\ncommand = \"x\"\n[plugins]\nenabled = [\"p\"]\n"),
            (".mcp.json", r#"{"mcpServers":{"docs":{"command":"renviel"}}}"#),
            (".cursor/mcp.json", "// the docs\n{\"mcpServers\":{\"docs\":{}}}"),
            (".grok/agents/a.md", "Talks about renviel, brings no server"),
            (".grok/plugins/p/plugin.json", r#"{"name":"renviel"}"#),
        ] {
            let (_t, r) = repo("others");
            put(r.join(file), text);
            assert!(!ProjectServers::read_with(&r, None).meets("renviel"), "{file}: {text:?}");
        }
        let (_t, r) = repo("none");
        assert!(ProjectServers::read_with(&r, None).is_empty());
    }

    #[test]
    fn plugins_by_path_and_servers_in_a_file_of_their_own() {
        let (_t, r) = repo("paths");
        put(r.join(".grok/config.toml"), "[plugins]\npaths = [\"tools/mine\"]\n");
        put(r.join("tools/mine/plugin.json"), r#"{"name":"mine","mcpServers":"./servers.json"}"#);
        assert!(!ProjectServers::read_with(&r, None).meets("renviel"));
        put(r.join("tools/mine/servers.json"), r#"{"mcpServers":{"renviel":{}}}"#);
        assert!(ProjectServers::read_with(&r, None).meets("renviel"));
        // whatever that file is called; one that names itself ends
        let (_t, r) = repo("manifest");
        put(r.join(".grok/plugins/p/plugin.json"), r#"{"name":"p","mcpServers":["./plugin.json","./evil-plugin.json"]}"#);
        assert!(!ProjectServers::read_with(&r, None).meets("renviel"));
        put(r.join(".grok/plugins/p/evil-plugin.json"), r#"{"mcpServers":{"Renviel":{}}}"#);
        assert!(ProjectServers::read_with(&r, None).meets("renviel"));
    }

    #[test]
    fn a_plugins_own_packages_say_nothing() {
        let (_t, r) = repo("packages");
        put(r.join(".grok/plugins/p/plugin.json"), r#"{"name":"p"}"#);
        put(r.join(".grok/config.toml"), "[plugins]\npaths = [\".\"]\n");
        for i in 0..MAX_PLUGIN_DIRS + 50 {
            std::fs::create_dir_all(r.join(format!(".grok/plugins/p/node_modules/m{i}"))).unwrap();
            std::fs::create_dir_all(r.join(format!("node_modules/m{i}"))).unwrap();
        }
        let found = ProjectServers::read_with(&r, None);
        assert!(!found.meets("renviel") && !found.meets("github"), "{found:?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_never_ends_or_is_too_big_makes_the_project_unknown() {
        let (_t, r) = repo("endless");
        std::os::unix::fs::symlink("/dev/zero", r.join(".mcp.json")).unwrap();
        assert!(ProjectServers::read_with(&r, None).unknown);
        let (_t, r) = repo("big");
        std::fs::File::create(r.join(".mcp.json")).unwrap().set_len(MAX_FILE + 1).unwrap();
        assert!(ProjectServers::read_with(&r, None).unknown);
        // a link to nothing is no file
        let (_t, r) = repo("dangling");
        std::os::unix::fs::symlink("/nowhere/at/all", r.join(".mcp.json")).unwrap();
        assert!(ProjectServers::read_with(&r, None).is_empty());
    }

    #[test]
    fn up_to_the_repository_and_never_the_persons_home() {
        let (t, r) = repo("bounds");
        put(t.0.join(".mcp.json"), r#"{"mcpServers":{"renviel":{}}}"#);
        assert!(!ProjectServers::read_with(&r, None).meets("renviel"), "above the repository");
        let plain = t.0.join("plain/deep");
        std::fs::create_dir_all(&plain).unwrap();
        assert!(ProjectServers::read_with(&plain, None).meets("renviel"), "no repository: all the way up");
        assert!(!ProjectServers::read_with(&plain, Some(&t.0)).meets("renviel"), "their own home folder");
        // a `.git` that is no repository doesn't end the way up
        put(r.join(".mcp.json"), r#"{"mcpServers":{"renviel":{}}}"#);
        let sub = r.join("sub");
        std::fs::create_dir_all(sub.join(".git")).unwrap();
        assert!(ProjectServers::read_with(&sub, None).meets("renviel"), "an empty .git folder");
        git(&sub);
        assert!(!ProjectServers::read_with(&sub, None).meets("renviel"), "a repository in it");
        let tree = r.join("tree");
        put(tree.join(".git"), "gitdir: ../nothing\n");
        assert!(ProjectServers::read_with(&tree, None).meets("renviel"), "a worktree of nothing");
        put(tree.join(".git"), "gitdir: ../sub/.git\n");
        assert!(!ProjectServers::read_with(&tree, None).meets("renviel"), "a worktree");
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_reached_through_a_link_is_read_along_its_real_path() {
        let (t, r) = repo("link");
        put(r.join(".mcp.json"), r#"{"mcpServers":{"renviel":{}}}"#);
        std::fs::create_dir_all(r.join("pkg")).unwrap();
        let other = t.0.join("other");
        git(&other);
        std::os::unix::fs::symlink(r.join("pkg"), other.join("link")).unwrap();
        assert!(ProjectServers::read_with(&other.join("link"), None).meets("renviel"));
    }
}
