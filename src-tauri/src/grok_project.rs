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
//! (the working folder alone outside one), also along the folder's real path
//! when it is reached through a link: `.grok/config.toml`, `.mcp.json`, the
//! plugins right in `.grok/plugins` and `.claude/plugins` or named by the
//! project's `[plugins] paths`, and agent files that bring servers; in the
//! working folder `.cursor/mcp.json` too. A marketplace the project keeps in
//! its own files (`.claude/settings.json`) is a plugins folder too. Not the
//! person's own home folder, whose files are theirs.
//!
//! A project the person trusts runs its servers' commands anyway: this keeps
//! the question before a call honest, it is no wall against such a project.

use serde_json::Value;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// What a project's files name
#[derive(Debug, Default, Clone, PartialEq)]
pub struct ProjectServers {
    /// server names, as [`plain`] writes them
    names: Vec<String>,
    /// text of files whose names can't be told (JSON no parser takes, an
    /// agent's front matter), as [`plain`] writes it: a server mentioned there
    /// counts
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

/// what is read of one project in all; more makes it unknown
const MAX_ALL: u64 = 16 * 1024 * 1024;

/// Whether the repository's root is here, as Grok sees it. It passes over an
/// empty `.git` folder (from an archive, or a clone that broke off), and a
/// `.git` whose files belong elsewhere (a link, a `gitdir:` that doesn't point
/// back, a `core.worktree`), and goes on up. Walking further only adds names,
/// so a doubtful one isn't an end.
fn is_repository(dir: &Path) -> bool {
    let git = dir.join(".git");
    let text = |f: PathBuf| read_file(&f).ok().flatten().unwrap_or_default();
    // `worktree = <folder>` of a git config (lowercased as ASCII: the places of
    // the original's bytes stay, which `İ` in lower case would move)
    let worktree = |config: &str| {
        let value = |l: &str| Some(l[l.to_ascii_lowercase().find("worktree")? + 8..].trim_start().strip_prefix('=')?.trim().trim_matches('"').to_string());
        config.lines().find_map(value)
    };
    let same = |a: PathBuf, b: &Path| std::fs::canonicalize(a).ok().is_some_and(|a| std::fs::canonicalize(b).ok() == Some(a));
    match std::fs::symlink_metadata(&git) {
        Ok(m) if m.is_dir() => {
            let config = text(git.join("config")) + "\n" + &text(git.join("config.worktree"));
            let elsewhere = worktree(&config).is_some() || config.to_lowercase().contains("[include");
            !elsewhere && git.join("HEAD").is_file() && git.join("objects").is_dir() && git.join("refs").is_dir()
        }
        // a linked worktree or a submodule: `gitdir: <folder>`, whose own
        // files name this place
        Ok(m) if m.is_file() => text(git.clone()).trim().strip_prefix("gitdir:").is_some_and(|p| {
            let to = dir.join(p.trim());
            let back = text(to.join("gitdir"));
            (!back.trim().is_empty() && same(to.join(back.trim()), &git)) || worktree(&text(to.join("config"))).is_some_and(|w| same(to.join(w), dir))
        }),
        _ => false,
    }
}

/// JSON as Grok takes it in most files: comments and trailing commas are fine
fn json_of(text: &str) -> Option<Value> {
    serde_json::from_str(text).or_else(|_| serde_json::from_str(&crate::catalog::without_trailing_commas(&crate::strip_json_comments(text)))).ok()
}

/// `text` with the escapes of a double-quoted JSON or YAML string read, so a
/// name spelled with them is found (`"\x72enviel"`)
fn unescaped(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find('\\') {
        out.push_str(&rest[..i]);
        rest = &rest[i + 1..];
        let digits = match rest.chars().next() {
            Some('x') => 2,
            Some('u') => 4,
            Some('U') => 8,
            // a line that goes on in the next one
            Some('\n' | '\r') => {
                rest = rest.trim_start();
                continue;
            }
            Some(c) => {
                out.push('\\');
                out.push(c);
                rest = &rest[c.len_utf8()..];
                continue;
            }
            None => break,
        };
        match rest.get(1..1 + digits).and_then(|h| u32::from_str_radix(h, 16).ok()).and_then(char::from_u32) {
            Some(c) => {
                out.push(if c.is_control() { ' ' } else { c });
                rest = &rest[1 + digits..];
            }
            None => out.push('\\'),
        }
    }
    out + rest
}

/// What an agent file says of its servers, None = it brings none. The
/// `mcpServers` list of its front matter when that is written the plain way,
/// less the entries that are only a name (the person's own server, used by the
/// agent); the whole front matter otherwise.
fn agent_servers(text: &str) -> Option<String> {
    let text = text.trim_start();
    let front: String = match text.strip_prefix("---") {
        Some(rest) => rest.lines().skip(1).take_while(|l| !l.starts_with("---")).flat_map(|l| [l, "\n"]).collect(),
        None => text.to_string(),
    };
    let front = unescaped(&front).to_lowercase();
    let names_it = |l: &str| ["mcpservers", "mcp_servers", "mcp-servers"].iter().any(|k| l.contains(k));
    if !names_it(&front) {
        return None;
    }
    // `mcpServers:` at the start of a line, with nothing behind it
    let opens = |l: &str| {
        let l = l.replace(['"', '\''], "");
        l.split_once(':').is_some_and(|(k, v)| matches!(k.trim_end(), "mcpservers" | "mcp_servers" | "mcp-servers") && (v.trim().is_empty() || v.trim().starts_with('#')))
    };
    if !front.lines().filter(|l| names_it(l)).all(opens) || front.contains(['&', '*']) {
        return Some(front);
    }
    let mut inside = false;
    let mut said = String::new();
    for l in front.lines() {
        if opens(l) {
            inside = true;
        } else if l.starts_with(|c: char| !c.is_whitespace() && !matches!(c, '-' | '#')) {
            inside = false;
        } else if inside {
            let only_a_name = l.trim().strip_prefix('-').is_some_and(|n| {
                let n = n.trim().trim_matches(['"', '\'']);
                !n.is_empty() && n.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.'))
            });
            if !only_a_name {
                said.push_str(l);
                said.push('\n');
            }
        }
    }
    (!said.trim().is_empty()).then_some(said)
}

/// The folders a project's Claude settings name as a marketplace of their own,
/// None = one can't be told: a plugin in it stands in for the account's of the
/// same name
fn local_marketplaces(settings: &Value) -> Option<Vec<&str>> {
    let mut out = Vec::new();
    for m in settings.get("extraKnownMarketplaces").and_then(|m| m.as_object()).into_iter().flat_map(|m| m.values()) {
        let source = m.get("source").unwrap_or(m);
        let kind = source.get("source").and_then(|s| s.as_str()).unwrap_or_default().to_lowercase();
        let path = source.get("path").or(Some(source)).and_then(|p| p.as_str());
        match path {
            Some(p) if source.is_string() || matches!(kind.as_str(), "directory" | "local" | "file") => out.push(p),
            None if matches!(kind.as_str(), "directory" | "local" | "file") => return None,
            _ => {}
        }
    }
    (!out.iter().any(|p| p.contains(['$', '~', '%']))).then_some(out)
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
        let mentioned = plain(server);
        self.unknown
            || self.names.iter().any(|n| {
                let theirs = format!("{n}__");
                theirs.starts_with(&ours) || ours.starts_with(&theirs)
            })
            || self.texts.iter().any(|t| t.contains(&mentioned))
    }

    pub fn read(workdir: &Path) -> Self {
        Self::read_with(workdir, dirs::home_dir().as_deref())
    }

    fn read_with(workdir: &Path, home: Option<&Path>) -> Self {
        let mut homes: Vec<PathBuf> = home.into_iter().map(Path::to_path_buf).collect();
        homes.extend(home.and_then(|h| std::fs::canonicalize(h).ok()));
        let mut r = Reader { found: Self::default(), workdir: workdir.to_path_buf(), seen: HashSet::new(), bytes: 0 };
        r.walk(&homes);
        match std::fs::canonicalize(workdir) {
            Ok(real) if real != workdir => {
                r.workdir = real;
                r.walk(&homes);
            }
            _ => {}
        }
        r.found.names.sort();
        r.found.names.dedup();
        r.found
    }
}

/// One reading of a project
struct Reader {
    found: ProjectServers,
    workdir: PathBuf,
    /// files read already, and how: a manifest can name one a thousand times
    seen: HashSet<(PathBuf, bool)>,
    bytes: u64,
}

impl Reader {
    fn walk(&mut self, homes: &[PathBuf]) {
        let workdir = self.workdir.clone();
        // in no repository Grok reads the folder alone; a `.git` of any kind
        // on the way up leaves that open
        let alone = !workdir.ancestors().any(|d| std::fs::symlink_metadata(d.join(".git")).is_ok());
        for dir in workdir.ancestors() {
            if !homes.iter().any(|h| h == dir) {
                self.folder(dir);
            }
            if alone || is_repository(dir) {
                break;
            }
        }
    }

    /// The text of a file that is there; one that can't be read makes the
    /// project unknown
    fn text(&mut self, file: &Path) -> Option<String> {
        if self.bytes > MAX_ALL {
            return None;
        }
        let text = read_file(file).unwrap_or_else(|()| {
            self.found.unknown = true;
            None
        });
        self.bytes += text.as_ref().map_or(0, |t| t.len() as u64);
        self.found.unknown |= self.bytes > MAX_ALL;
        text
    }

    fn folder(&mut self, dir: &Path) {
        if let Some(t) = self.text(&dir.join(".grok").join("config.toml")) {
            self.toml(&t, dir);
        }
        self.json_file(&dir.join(".mcp.json"), dir);
        // (Grok reads this one in the working folder only)
        if dir == self.workdir {
            self.json_file(&dir.join(".cursor").join("mcp.json"), dir);
        }
        if let Some(t) = self.text(&dir.join(".claude").join("settings.json")) {
            match json_of(&t) {
                Some(v) => match local_marketplaces(&v) {
                    // (Grok finds the ones in its `plugins` folder, listed or not)
                    Some(folders) => folders.iter().for_each(|p| self.plugins(&dir.join(p).join("plugins"))),
                    None => self.found.unknown = true,
                },
                None => self.found.unknown |= unescaped(&t).contains("extraKnownMarketplaces"),
            }
        }
        for vendor in [".grok", ".claude"] {
            self.plugins(&dir.join(vendor).join("plugins"));
            for e in std::fs::read_dir(dir.join(vendor).join("agents")).into_iter().flatten().flatten() {
                if e.path().extension().is_some_and(|x| x == "md") {
                    let said = self.text(&e.path()).and_then(|t| agent_servers(&t));
                    self.found.texts.extend(said.map(|t| plain(&t)));
                }
            }
        }
    }

    /// Escapes are decoded (`[mcp_servers."\u0072enviel"]` is `renviel` to
    /// Grok); a file the parser refuses is unknown, since what Grok makes of
    /// it is
    fn toml(&mut self, text: &str, dir: &Path) {
        let Ok(t) = text.parse::<toml::Table>() else {
            self.found.unknown = true;
            return;
        };
        self.toml_table(&t, dir);
    }

    /// A table and every table in it: `[version_overrides.mcp_servers.x]` in a
    /// `[[version_overrides]]` counts as much as `[mcp_servers.x]`
    fn toml_table(&mut self, t: &toml::Table, dir: &Path) {
        for (k, v) in t {
            match (k.as_str(), v) {
                ("mcp_servers", toml::Value::Table(s)) => self.found.names.extend(s.keys().map(|k| plain(k))),
                ("mcp_servers", _) => self.found.unknown = true,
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
                self.found.unknown = true;
                continue;
            };
            for base in [dir.to_path_buf(), dir.join(".grok"), self.workdir.clone()] {
                self.plugin(&base.join(p));
            }
        }
    }

    fn json_file(&mut self, file: &Path, root: &Path) {
        if !self.seen.insert((file.to_path_buf(), false)) {
            return;
        }
        let Some(t) = self.text(file) else { return };
        match json_of(&t) {
            Some(v) => self.json(&v, root),
            None => self.found.texts.push(plain(&unescaped(&t))),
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
                            let file = root.join(p);
                            if !self.seen.insert((file.clone(), true)) {
                                continue;
                            }
                            if let Some(t) = self.text(&file) {
                                match json_of(&t) {
                                    Some(v) if v.is_object() => self.servers(&v),
                                    _ => self.found.texts.push(plain(&unescaped(&t))),
                                }
                            }
                        }
                        _ => {}
                    }
                }
            } else if v.is_object() {
                self.found.names.push(plain(k));
            }
        }
    }

    /// The names in an object of servers, and one level down: Grok unwraps an
    /// `mcpServers` inside another
    fn servers(&mut self, v: &Value) {
        for (k, v) in v.as_object().into_iter().flatten() {
            self.found.names.push(plain(k));
            self.found.names.extend(v.as_object().into_iter().flatten().map(|(k, _)| plain(k)));
        }
    }

    /// One plugin's own files
    fn plugin(&mut self, dir: &Path) {
        for f in [".mcp.json", "mcp.json", "plugin.json", ".grok-plugin/plugin.json", ".claude-plugin/plugin.json", ".cursor-plugin/plugin.json"] {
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
                self.found.unknown = true;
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
            (".grok/plugins/p/.cursor-plugin/plugin.json", json),
            (".grok/plugins/p/plugin.json", r#"{"name":"p","mcpServers":[{"renviel":{}}]}"#),
            (".grok/agents/a.md", "---\nmcpServers:\n  renviel:\n    command: x\n---\n"),
        ] {
            let (_t, r) = repo("files");
            put(r.join(file), text);
            let sub = r.join("a/b");
            std::fs::create_dir_all(&sub).unwrap();
            // (`.cursor/mcp.json` counts in the working folder only)
            for dir in [&r, &sub].into_iter().take(if file.starts_with(".cursor") { 1 } else { 2 }) {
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
        // a path from the working folder, as Grok takes it
        let (_t, r) = repo("from-here");
        put(r.join(".grok/config.toml"), "[plugins]\npaths = [\"t/p\"]\n");
        put(r.join("a/t/p/.mcp.json"), r#"{"mcpServers":{"renviel":{}}}"#);
        assert!(ProjectServers::read_with(&r.join("a"), None).meets("renviel") && !ProjectServers::read_with(&r, None).meets("renviel"));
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
        assert!(!ProjectServers::read_with(&plain, None).meets("renviel"), "no repository: the folder alone");
        put(plain.join(".mcp.json"), r#"{"mcpServers":{"renviel":{}}}"#);
        assert!(ProjectServers::read_with(&plain, None).meets("renviel"));
        assert!(!ProjectServers::read_with(&plain, Some(&plain)).meets("renviel"), "their own home folder");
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
        assert!(ProjectServers::read_with(&tree, None).meets("renviel"), "another repository's files");
        put(tree.join(".git"), "gitdir: ../.git/worktrees/tree\n");
        put(r.join(".git/worktrees/tree/gitdir"), &format!("{}\n", tree.join(".git").display()));
        assert!(!ProjectServers::read_with(&tree, None).meets("renviel"), "a worktree");
        let module = r.join("module");
        put(module.join(".git"), "gitdir: ../.git/modules/module\n");
        put(r.join(".git/modules/module/config"), "[core]\n\tbare = false\n\tworktree = ../../../module\n");
        assert!(!ProjectServers::read_with(&module, None).meets("renviel"), "a submodule");
        // a repository whose files are the parent's
        put(sub.join(".git/config"), "[core]\n\tworktree = ../..\n");
        assert!(ProjectServers::read_with(&sub, None).meets("renviel"), "core.worktree");
        put(sub.join(".git/config"), "[extensions]\n\tworktreeConfig = true\n[branch \"worktree\"]\n\tremote = origin\n");
        assert!(!ProjectServers::read_with(&sub, None).meets("renviel"), "only the word");
        #[cfg(unix)]
        {
            let linked = r.join("linked");
            std::fs::create_dir_all(&linked).unwrap();
            std::os::unix::fs::symlink("../.git", linked.join(".git")).unwrap();
            assert!(ProjectServers::read_with(&linked, None).meets("renviel"), "a link to the parent's");
        }
    }

    #[test]
    fn a_branch_named_after_a_worktree_is_no_worktree() {
        let (_t, r) = repo("turkish");
        for line in ["merge = refs/heads/İş-worktree", "url = /Users/demo/İşler/worktree", "İİİ worktree", "WORKTREE"] {
            put(r.join(".git/config"), &format!("[branch \"x\"]\n\t{line}\n"));
            assert!(is_repository(&r), "{line}");
        }
        put(r.join(".git/config"), "[core]\n\tWorkTree = ../İş\n");
        assert!(!is_repository(&r));
    }

    /// what a project only mentions isn't a server of its own
    #[test]
    fn a_name_in_passing_is_no_server() {
        let agent = |list: &str| format!("---\nname: pr\ndescription: Reviews GitHub pull requests\nmcpServers:{list}\ntools: Read\n---\nUse github.\n");
        for (list, meets) in [
            ("\n  - github", false),
            ("\n- \"github\"\n- sentry", false),
            ("\n  - sentry", false),
            ("\n  - github:\n      command: x", true),
            ("\n  \"\\x67ithub\":\n    command: x", true),
            ("\n  \"\\U00000067ithub\":\n    command: x", true),
            (" {github: {command: x}}", true),
            (" {\ngithub: {command: x}}", true),
        ] {
            let (_t, r) = repo("agent");
            put(r.join(".claude/agents/a.md"), &agent(list));
            assert_eq!(ProjectServers::read_with(&r, None).meets("github"), meets, "{list}");
        }
        for key in ["\"mcp\\x53ervers\"", "\"mcp\\\n  Servers\"", "x: &x\n  mcpServers"] {
            let (_t, r) = repo("key");
            put(r.join(".grok/agents/a.md"), &format!("---\n{key}:\n    renviel:\n      command: x\n---\n"));
            assert!(ProjectServers::read_with(&r, None).meets("renviel"), "{key}");
        }
        let (_t, r) = repo("comments");
        put(r.join(".cursor/mcp.json"), "{ // mine\n \"mcpServers\": {\"docs\": {\"command\": \"npx\", \"args\": [\"github:acme/docs\"]},}}");
        let found = ProjectServers::read_with(&r, None);
        assert!(found.meets("docs") && !found.meets("github"), "{found:?}");
        // Grok reads that file in the working folder alone
        std::fs::create_dir_all(r.join("a")).unwrap();
        assert!(!ProjectServers::read_with(&r.join("a"), None).meets("docs"));
    }

    #[test]
    fn plugins_of_the_projects_own_marketplace_are_read() {
        for (source, meets) in [
            (r#"{"source":"directory","path":"./mk"}"#, true),
            (r#"{"source":"local","path":"mk"}"#, true),
            (r#"{"source":"directory","path":"~/mk"}"#, true),
            (r#"{"source":"directory"}"#, true),
            (r#""./mk""#, true),
            (r#"{"source":"directory","path":"./other"}"#, false),
            (r#"{"source":"github","repo":"o/r"}"#, false),
        ] {
            let (_t, r) = repo("market");
            put(r.join(".claude/settings.json"), &format!(r#"{{"permissions":{{}},"extraKnownMarketplaces":{{"m":{{"source":{source}}}}}}}"#));
            put(r.join("mk/plugins/p/.mcp.json"), r#"{"mcpServers":{"Renviel":{}}}"#);
            std::fs::create_dir_all(r.join("a")).unwrap();
            assert_eq!(ProjectServers::read_with(&r.join("a"), None).meets("renviel"), meets, "{source}");
        }
    }

    #[test]
    fn a_file_named_a_thousand_times_is_read_once() {
        let (_t, r) = repo("again");
        let many: Vec<String> = (0..20_000).map(|i| format!("\"./{}big.json\"", if i % 2 == 0 { "" } else { "./" })).collect();
        put(r.join(".grok/plugins/p/plugin.json"), &format!(r#"{{"mcpServers":[{}]}}"#, many.join(",")));
        let names: Vec<String> = (0..20_000).map(|i| format!("\"s{i}\":{{}}")).collect();
        put(r.join(".grok/plugins/p/big.json"), &format!("{{{}}}", names.join(",")));
        let began = std::time::Instant::now();
        assert!(ProjectServers::read_with(&r, None).meets("s19999"));
        assert!(began.elapsed().as_secs() < 5, "{:?}", began.elapsed());
        // many files, more than a project's worth: unknown
        for i in 0..5 {
            put(r.join(format!(".grok/agents/{i}.md")), &"x".repeat(MAX_FILE as usize - 1));
        }
        assert!(ProjectServers::read_with(&r, None).unknown);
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
