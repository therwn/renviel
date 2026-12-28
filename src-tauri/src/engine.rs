use crate::model::{PlanItem, Profile, Provider, Quota, Session, Settings, StreamEvent, ToolPaths};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::process::Command;

/// HTTP agent with a global timeout — ureq's default has none, so a stalled
/// connection would hang the command (and, for sync commands, the UI).
pub fn http() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(20)))
        .build()
        .into()
}

pub fn which(bin: &str) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    let home = dirs::home_dir();
    // Vendor installers first, npm/Homebrew globals after: an old npm copy
    // must not shadow the fresh native install (a claude from before
    // `auth login --claudeai` in %APPDATA%\npm broke the sign-in). Also the
    // installers' own dirs: their PATH edits only reach new processes.
    #[cfg(target_os = "windows")]
    {
        if let Some(h) = &home {
            // claude (native installer)
            candidates.push(h.join(format!(".local/bin/{bin}.exe")));
            candidates.push(h.join(format!(".local/bin/{bin}.cmd")));
            // grok (x.ai/cli/unified/install.ps1)
            candidates.push(h.join(format!(".grok/bin/{bin}.exe")));
            // grok 2 before anything selected it: only its own name is there
            if bin == "grok" {
                candidates.push(h.join(".grok/bin/agent-host.exe"));
            }
            // amp (ampcode.com/install.ps1 → %USERPROFILE%\.amp\bin)
            candidates.push(h.join(format!(".amp/bin/{bin}.exe")));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            // kiro (per-user MSI from cli.kiro.dev/install.ps1)
            candidates.push(local.join("Kiro-Cli").join(format!("{bin}.exe")));
        }
        if let Some(appdata) = std::env::var_os("APPDATA") {
            // npm global installs land here as <bin>.cmd shims
            let npm = PathBuf::from(appdata).join("npm");
            candidates.push(npm.join(format!("{bin}.cmd")));
            candidates.push(npm.join(format!("{bin}.exe")));
        }
        if let Some(h) = &home {
            candidates.push(h.join(format!("bin/{bin}.exe")));
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Some(h) = &home {
            // claude / grok links (native installers)
            candidates.push(h.join(format!(".local/bin/{bin}")));
            // grok (x.ai/cli/unified/install.sh)
            candidates.push(h.join(format!(".grok/bin/{bin}")));
            // amp (ampcode.com/install.sh → ~/.amp/bin, linked into ~/.local/bin)
            candidates.push(h.join(format!(".amp/bin/{bin}")));
        }
        // kiro's app bundle (its ~/.local/bin links appear seconds later)
        candidates.push(PathBuf::from(format!("/Applications/Kiro CLI.app/Contents/MacOS/{bin}")));
        candidates.push(PathBuf::from(format!("/usr/local/bin/{bin}")));
        candidates.push(PathBuf::from(format!("/opt/homebrew/bin/{bin}")));
        if let Some(h) = &home {
            candidates.push(h.join(format!("bin/{bin}")));
        }
    }
    for p in candidates {
        if p.exists() {
            return Some(p);
        }
    }
    // fall back to PATH lookup. Windows searches PATH itself: `where` prints
    // in the console's OEM code page, so a hit under C:\Users\Gökhan came
    // back as a mangled (non-existent) path that "was installed" but never
    // spawned. Only runnable extensions — npm's extensionless sh shim isn't.
    #[cfg(target_os = "windows")]
    {
        search_path(bin, &child_path(), &[".exe", ".cmd", ".bat", ".com"])
    }
    // macOS: the same walk in Rust: `/usr/bin/which`
    // was a process per miss, and a missing CLI (glab) is looked up at every
    // git status poll. The PATH an install changed since launch, not the one
    // we started with.
    #[cfg(not(target_os = "windows"))]
    {
        search_path_unix(bin, &child_path())
    }
}

/// `which` in Rust: the first `<dir>/<bin>` in PATH order that is an
/// executable file (a link is followed, like `which` does).
#[cfg(not(target_os = "windows"))]
fn search_path_unix(bin: &str, path: &std::ffi::OsStr) -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    std::env::split_paths(path)
        .filter(|d| !d.as_os_str().is_empty())
        .map(|d| d.join(bin))
        .find(|p| std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0))
}

/// First `<dir>/<bin><ext>` that is a file, in PATH order and then `exts`
/// order (what `where` lists first). No text decoding: the dirs stay
/// OsStrings end to end.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn search_path(bin: &str, path: &std::ffi::OsStr, exts: &[&str]) -> Option<PathBuf> {
    let has_ext = Path::new(bin)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| exts.iter().any(|x| x.trim_start_matches('.').eq_ignore_ascii_case(e)));
    // symlink_metadata, not is_file(): Windows' app execution aliases
    // (WindowsApps\*.exe) are reparse points whose followed metadata fails
    let is_file = |p: &Path| std::fs::symlink_metadata(p).is_ok_and(|m| !m.is_dir());
    std::env::split_paths(path)
        .filter(|d| !d.as_os_str().is_empty())
        .find_map(|dir| {
            if has_ext {
                return Some(dir.join(bin)).filter(|p| is_file(p));
            }
            exts.iter().map(|e| dir.join(format!("{bin}{e}"))).find(|p| is_file(p))
        })
}

fn vscode_ext_binary(provider: Provider) -> Option<PathBuf> {
    let exe = |name: &str| if cfg!(target_os = "windows") { format!("{name}.exe") } else { name.to_string() };
    let segments: Vec<String> = match provider {
        Provider::Codex => vec!["openai.chatgpt-*".into(), "bin".into(), "*".into(), exe("codex")],
        Provider::Claude => vec![
            "anthropic.claude-code-*".into(),
            "resources".into(),
            "native-binary".into(),
            exe("claude"),
        ],
        // no vscode extension ships standalone binaries for these CLIs
        _ => return None,
    };
    let ext_dir = dirs::home_dir()?.join(".vscode").join("extensions");
    let segments: Vec<&str> = segments.iter().map(String::as_str).collect();
    let matches: Vec<PathBuf> = glob_paths(&ext_dir, &segments);
    // pick newest by mtime (extension auto-updates change the path)
    matches
        .into_iter()
        .filter(|p| p.is_file())
        .max_by_key(|p| {
            p.metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH)
        })
}

/// Minimal glob under `base`: one path component per segment, where a
/// segment may hold '*' wildcards. Segments are matched as components, never
/// as a '/'-joined string — on Windows a joined pattern mixed '\' and '/'
/// and the wildcard segment never matched anything.
fn glob_paths(base: &Path, segments: &[&str]) -> Vec<PathBuf> {
    let mut acc = vec![base.to_path_buf()];
    for &part in segments {
        let mut next = Vec::new();
        if part.contains('*') {
            for base in &acc {
                if let Ok(rd) = std::fs::read_dir(base) {
                    let (pre, suf) = part.split_once('*').unwrap();
                    let suf = suf.split('*').next().unwrap_or("");
                    for e in rd.flatten() {
                        let name = e.file_name().to_string_lossy().into_owned();
                        if name.starts_with(pre) && name.ends_with(suf) && name.len() >= pre.len() + suf.len() {
                            next.push(e.path());
                        }
                    }
                }
            }
        } else {
            for base in &acc {
                let p = base.join(part);
                if p.exists() {
                    next.push(p);
                }
            }
        }
        acc = next;
    }
    acc
}

fn project_tools_bin(provider: Provider, settings: &Settings) -> Option<PathBuf> {
    let mut dirs_to_try: Vec<PathBuf> = Vec::new();
    if let Some(d) = &settings.tools_dir {
        dirs_to_try.push(PathBuf::from(d));
    }
    // dev convenience: <repo>/tools — cwd covers `cargo run`, but when the
    // app is launched through `open` (dev-app.sh) the cwd is "/", so also
    // walk the executable's ancestors (target/debug/…/MacOS/Renviel → repo).
    // Debug builds only: in a release build these ancestor dirs (e.g. a
    // world-writable C:\tools) would let anyone plant a binary we'd run.
    if cfg!(debug_assertions) {
        if let Ok(cwd) = std::env::current_dir() {
            dirs_to_try.push(cwd.join("tools"));
            dirs_to_try.push(cwd.join("../tools"));
        }
        if let Ok(exe) = std::env::current_exe() {
            for anc in exe.ancestors().take(10) {
                dirs_to_try.push(anc.join("tools"));
            }
        }
    }
    for d in dirs_to_try {
        for name in provider.binary_candidates() {
            // .bin on Windows carries <name>.cmd shims + a raw <name>.exe;
            // the extensionless file there is a sh script (os error 193)
            let cands: Vec<String> = if cfg!(target_os = "windows") {
                vec![format!("{name}.exe"), format!("{name}.cmd")]
            } else {
                vec![name.to_string()]
            };
            for cand in cands {
                let p = d.join("node_modules/.bin").join(&cand);
                if p.exists() {
                    return Some(p);
                }
            }
        }
    }
    None
}

/// a CLI installed by the one-click installer (`installer::cli_prefix`,
/// an npm global prefix owned by the app — safe to trust, unlike `tools/`)
fn app_cli_bin(name: &str) -> Option<PathBuf> {
    let prefix = crate::installer::cli_prefix();
    #[cfg(target_os = "windows")]
    let candidates = [prefix.join(format!("{name}.cmd")), prefix.join(format!("{name}.exe"))];
    #[cfg(not(target_os = "windows"))]
    let candidates = [prefix.join("bin").join(name)];
    candidates.into_iter().find(|p| p.exists())
}

/// The Grok program found last (`resolve_binary`), so what reads an account's
/// files knows which Grok signed it in without asking Settings
static GROK_BIN: std::sync::Mutex<Option<PathBuf>> = std::sync::Mutex::new(None);

/// Whether `bin` is Grok 2 (`agent-host`: it signs in through Cursor and keeps
/// that sign-in beside 1.x's in the same file), told by its files, nothing
/// run. None = can't tell.
pub(crate) fn is_grok_2(bin: &Path) -> Option<bool> {
    let real = std::fs::canonicalize(bin).unwrap_or_else(|_| bin.to_path_buf());
    let name = real.file_name()?.to_string_lossy().to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    if name.starts_with("agent-host") {
        return Some(true);
    }
    // 1.x: `grok-macos-aarch64`, `grok-1.0.116-macos-aarch64`
    if let Some(rest) = name.strip_prefix("grok-") {
        let major = rest.split('.').next().and_then(|m| m.parse::<u32>().ok());
        return Some(major.is_some_and(|m| m >= 2));
    }
    // Windows: grok.exe is a copy of the agent-host.exe beside it
    let len = |p: &Path| std::fs::metadata(p).ok().filter(|m| m.is_file()).map(|m| m.len());
    if name == "grok" && real.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe")) {
        let host = len(&real.with_file_name("agent-host.exe"));
        return Some(host.is_some() && host == len(&real));
    }
    None
}

/// [`is_grok_2`] of the installed Grok
pub(crate) fn grok_2_installed() -> Option<bool> {
    if cfg!(test) {
        return None;
    }
    let known = GROK_BIN.lock().unwrap_or_else(|e| e.into_inner()).clone();
    is_grok_2(&known.filter(|b| b.exists()).or_else(|| resolve_binary(Provider::Grok, &Settings::default()))?)
}

/// program → (its file's time, its version)
type Asked = std::collections::HashMap<PathBuf, (Option<std::time::SystemTime>, Option<crate::installer::Ver>)>;
static VERSIONS: std::sync::Mutex<Option<Asked>> = std::sync::Mutex::new(None);

fn version_key(bin: &Path) -> (PathBuf, Option<std::time::SystemTime>) {
    let real = std::fs::canonicalize(bin).unwrap_or_else(|_| bin.to_path_buf());
    let stamp = std::fs::metadata(&real).and_then(|m| m.modified()).ok();
    (real, stamp)
}

/// The version `bin` says it is, asked once per file. Runs the program: never
/// under a lock (a turn asks before it takes any, `known_version` reads it).
pub(crate) fn cli_version(bin: &Path) -> Option<crate::installer::Ver> {
    let (real, stamp) = version_key(bin);
    if let Some((_, v)) = VERSIONS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default().get(&real).filter(|(t, _)| *t == stamp) {
        return *v;
    }
    // no answer in time (a cold start, a virus scan) says nothing of the
    // program: asked again, though not by every turn of a program that hangs
    const AGAIN: std::time::Duration = std::time::Duration::from_secs(120);
    static SILENT: std::sync::Mutex<Vec<(PathBuf, std::time::Instant)>> = std::sync::Mutex::new(Vec::new());
    if SILENT.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|(p, at)| *p == real && at.elapsed() < AGAIN) {
        return None;
    }
    let answer = version_answer(bin);
    {
        let mut silent = SILENT.lock().unwrap_or_else(|e| e.into_inner());
        silent.retain(|(p, _)| *p != real);
        if answer.is_none() {
            silent.push((real, std::time::Instant::now()));
            return None;
        }
    }
    let v = answer.and_then(|a| version_in(&a));
    VERSIONS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default().insert(real, (stamp, v));
    v
}

/// [`cli_version`] if it was asked already: a flag that needs a version is
/// left out otherwise.
fn known_version(bin: &Path) -> Option<crate::installer::Ver> {
    let (real, stamp) = version_key(bin);
    VERSIONS.lock().unwrap_or_else(|e| e.into_inner()).as_ref()?.get(&real).filter(|(t, _)| *t == stamp)?.1
}

/// "1.19.6", "opencode v2.6.7", "grok 2.0.25 (…)", "2.1.352 (Claude Code)"
fn version_in(answer: &str) -> Option<crate::installer::Ver> {
    answer.split_whitespace().find_map(crate::installer::parse_ver)
}

/// Whether `bin` is OpenCode 2, another program under the same command name
/// (npm `@opencode/cli`; Homebrew and opencode.ai's installer give it too).
/// Renviel runs 1.x: 2.x has none of its `run --dir`, `models --verbose` and
/// `serve --pure`, keeps its sign-ins elsewhere and ignores the read-only
/// rules (checked on 2.6.7). Told by where the file lives, else by asking it
/// for its version, once per file.
pub(crate) fn is_opencode_2(bin: &Path) -> bool {
    let target = crate::installer::shim_target(bin).unwrap_or_else(|| version_key(bin).0);
    // no answer counts as 1.x: the turn then says what is wrong
    opencode_2_by_path(&target).unwrap_or_else(|| cli_version(bin).is_some_and(|v| v.0 >= 2))
}

/// `is_opencode_2` from the file's place alone; None = the place says nothing.
fn opencode_2_by_path(real: &Path) -> Option<bool> {
    let parts: Vec<&str> = real.components().filter_map(|c| c.as_os_str().to_str()).collect();
    if let Some(at) = parts.iter().rposition(|p| *p == "node_modules") {
        return match parts.get(at + 1) {
            Some(&"@opencode") => Some(true),
            Some(p) if p.starts_with("opencode-") => Some(false),
            _ => None,
        };
    }
    let at = parts.iter().position(|p| *p == "Cellar")?;
    crate::installer::parse_ver(parts.get(at + 2)?).map(|v| v.0 >= 2)
}

/// What `bin --version` prints, given five seconds.
fn version_answer(bin: &Path) -> Option<String> {
    use std::io::Read;
    let mut c = base_std_command(bin);
    c.arg("--version").current_dir(std::env::temp_dir()).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = c.spawn().ok()?;
    let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while child.try_wait().ok()?.is_none() {
        if std::time::Instant::now() > until {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let mut out = String::new();
    child.stdout.take()?.take(4096).read_to_string(&mut out).ok()?;
    Some(out)
}

pub fn resolve_binary(provider: Provider, settings: &Settings) -> Option<PathBuf> {
    let found = find_binary(provider, settings);
    if provider == Provider::Grok {
        *GROK_BIN.lock().unwrap_or_else(|e| e.into_inner()) = found.clone();
    }
    found
}

fn find_binary(provider: Provider, settings: &Settings) -> Option<PathBuf> {
    if let Some(p) = settings.bin(provider) {
        let pb = PathBuf::from(p);
        if pb.exists() {
            return Some(pb);
        }
    }
    // Antigravity runs only the agent Renviel downloaded and checked (or a copy
    // the person named in `bins`): an `agy` on PATH serves ACP too (`agy acp`),
    // but keeps one login per machine — it ignores GEMINI_HOME and the file
    // token store, so every account would be the same Google account
    if provider == Provider::Antigravity {
        return crate::installer::antigravity_server();
    }
    project_tools_bin(provider, settings)
        .or_else(|| provider.binary_candidates().iter().find_map(|n| app_cli_bin(n)))
        .or_else(|| {
            provider
                .binary_candidates()
                .iter()
                .find_map(|name| which(name))
                // OpenCode 2 counts as none: Renviel then installs its own 1.x
                // beside it
                .filter(|b| provider != Provider::OpenCode || !is_opencode_2(b))
        })
        .or_else(|| vscode_ext_binary(provider))
}

pub fn detect_tools(settings: &Settings) -> ToolPaths {
    Provider::all()
        .iter()
        .map(|p| {
            (
                p.as_str().to_string(),
                resolve_binary(*p, settings)
                    // a CLI whose Node is too old dies on start — report it
                    // missing, so every Install button offers the fix
                    .filter(|b| crate::installer::node_gap(b).is_none())
                    .map(|b| b.to_string_lossy().into_owned()),
            )
        })
        .collect()
}

/// The approval policy named on every `codex exec` that isn't Full auto. Codex
/// chose it by itself until 0.174; since 0.180 an unnamed policy means
/// "on-request" with its automatic reviewer, which may run a command outside
/// the sandbox that "Workspace write" promises to stay in.
pub(crate) const CODEX_EXEC_NEVER_ASKS: &str = "never";

/// Build the per-turn command for a provider.
/// image file extensions codex accepts via `-i/--image`
const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "heic"];

pub(crate) fn is_image(p: &str) -> bool {
    has_ext(p, IMAGE_EXTS)
}

fn has_ext(p: &str, exts: &[&str]) -> bool {
    std::path::Path::new(p)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| exts.contains(&e.to_ascii_lowercase().as_str()))
}

/// What copilot's `--attachment` takes ("an image or native document", told by
/// extension, any case): probed on copilot 1.0.86 offline. Anything else —
/// source code, text, Markdown, JSON, CSV, SVG — ended the whole turn with
/// "--attachment file type not supported", so it is named by path in the
/// prompt's preamble only, like every provider's attachments.
const COPILOT_ATTACHMENT_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "tif", "tiff", "avif", "ico", "pdf", "doc", "docx", "xls",
    "xlsx", "ppt", "pptx", "odt", "rtf",
];

/// Target of an npm cmd-shim (`<bin>.cmd`): the last `"%dp0%\…"` path that
/// isn't the bundled node.exe — i.e. the script / exe the shim forwards `%*`
/// to. Pure string parsing so it's testable on every OS.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn parse_npm_shim(content: &str, shim_dir: &Path) -> Option<PathBuf> {
    content
        .split('"')
        .skip(1)
        .step_by(2) // quoted segments only
        .filter_map(|q| {
            let q = q.replace("%~dp0", "%dp0%");
            let rel = q.strip_prefix("%dp0%")?.trim_start_matches(['\\', '/']);
            let p = rel
                .split(['\\', '/'])
                .filter(|s| !s.is_empty())
                .fold(shim_dir.to_path_buf(), |p, seg| p.join(seg));
            let name = p.file_name()?.to_str()?.to_ascii_lowercase();
            (name != "node.exe" && name != "node").then_some(p)
        })
        .last()
}

/// An extensionless file that starts with a node shebang (`#!/usr/bin/env node`).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn is_node_script(p: &Path) -> bool {
    use std::io::Read;
    let mut head = [0u8; 64];
    let n = std::fs::File::open(p).and_then(|mut f| f.read(&mut head)).unwrap_or(0);
    let head = String::from_utf8_lossy(&head[..n]);
    head.starts_with("#!") && head.lines().next().is_some_and(|l| l.contains("node"))
}

/// The variable that makes cmd.exe (and the Win32 search API) skip the
/// current directory when it looks a bare command name up. Without it a
/// `node.exe` / `npx.cmd` / `chcp.bat` sitting in the folder a process runs in
/// (a cloned repository, a file an agent wrote there) starts before the same
/// name on PATH. Set it only where the child is cmd.exe running OUR plumbing
/// (a batch shim, an MCP `cmd /c <shim>` wrapper): it is inherited, and a
/// person's own `gradlew test` / `build.bat`, typed in a terminal or run by a
/// check, is a deliberate current-directory lookup that it would break.
pub(crate) const NO_CWD_EXE_SEARCH: &str = "NoDefaultCurrentDirectoryInExePath";

/// A `.cmd` / `.bat` file: what Rust starts through cmd.exe on Windows.
fn is_batch_file(bin: &Path) -> bool {
    bin.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
}

/// The env pair a CLI started through a batch shim carries on Windows (a shim
/// `base_std_command` could not rewrite to a direct spawn, or the headless
/// sign-in's spawn): the batch's own bare `node` / `powershell` then never
/// resolve from the session folder first. None for anything else, and always
/// on other systems (a `.cmd` there is just a file name).
pub(crate) fn batch_launch_guard(bin: &Path) -> Option<(&'static str, &'static str)> {
    batch_guard_for(bin, cfg!(target_os = "windows"))
}

fn batch_guard_for(bin: &Path, windows: bool) -> Option<(&'static str, &'static str)> {
    (windows && is_batch_file(bin)).then_some((NO_CWD_EXE_SEARCH, "1"))
}

/// A non-turn CLI (model listing, usage read, headless sign-in) is not about
/// any project, so it starts in the app's own folder rather than wherever the
/// app was launched from: a project's `.opencode` plugins, CLAUDE.md or
/// settings, an outsider's `node.exe` beside a shim. Left alone when the
/// folder isn't there yet (a fresh install before the first save).
pub(crate) fn pin_to_app_dir(cmd: &mut std::process::Command) {
    pin_to_dir(cmd, &crate::store::app_dir());
}

fn pin_to_dir(cmd: &mut std::process::Command, dir: &Path) {
    if dir.is_dir() {
        cmd.current_dir(dir);
    }
}

pub fn base_command(bin: &Path) -> Command {
    Command::from(base_std_command(bin))
}

/// std twin of [`base_command`] (the resolution itself lives here). The child
/// gets the PATH an install changed since launch ([`give_path`]).
pub fn base_std_command(bin: &Path) -> std::process::Command {
    let mut c = resolve_std_command(bin);
    give_path(&mut c);
    c
}

/// Base command for a provider binary. On Windows an npm `.cmd` shim is
/// resolved to its real target (`node <script>` or the packaged `.exe`):
/// Rust refuses to pass arguments containing newlines through cmd.exe
/// (CVE-2024-24576 hardening) and cmd caps the command line at 8191 chars —
/// both of which multi-line prompts, handoff docs and replays hit.
fn resolve_std_command(bin: &Path) -> std::process::Command {
    use std::process::Command;
    #[cfg(target_os = "windows")]
    {
        let is_batch = is_batch_file(bin);
        if is_batch {
            let dir = bin.parent().unwrap_or(Path::new("."));
            let target = std::fs::read_to_string(bin)
                .ok()
                .and_then(|c| parse_npm_shim(&c, dir))
                .filter(|t| t.exists());
            if let Some(t) = target {
                let ext = t
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if ext == "exe" {
                    return Command::new(t);
                }
                // an npm `.cmd` shim can forward to a package's extensionless
                // `bin/<name>`, a `#!/usr/bin/env node` script that starts the binary
                if matches!(ext.as_str(), "js" | "cjs" | "mjs") || (ext.is_empty() && is_node_script(&t)) {
                    let local = dir.join("node.exe");
                    let node = if local.exists() {
                        local
                    } else {
                        which("node").unwrap_or_else(|| PathBuf::from("node"))
                    };
                    let mut c = Command::new(node);
                    c.arg(t);
                    return c;
                }
            }
        }
    }
    let mut c = Command::new(bin);
    // a batch file left for cmd.exe to run (nothing above replaced it with a
    // direct spawn): its bare commands skip the session folder
    if let Some((k, v)) = batch_launch_guard(bin) {
        c.env(k, v);
    }
    c
}

/// The action a user can take on a CLI failure whose raw output doesn't say
/// it (shown above that output).
pub fn explain_cli_error(provider: Provider, output: &str) -> Option<&'static str> {
    match provider {
        // pi without a signed-in service (probed on 1.6.1): "No models available. Use /login …"
        Provider::Pi if output.contains("No models available") => Some(
            "Pi has no service signed in on this account. Sign it in again (Settings → Provider accounts → Sign in again) and pick a service.",
        ),
        Provider::Claude if claude_other_sign_in(output) => Some(OTHER_SIGN_IN),
        // a 2.x named in Settings, the one way it still gets here
        Provider::OpenCode if output.contains("Unrecognized flag: --dir") => Some(
            "Renviel works with OpenCode 1, and the path in Settings points to OpenCode 2. Clear that path and install OpenCode from Renviel.",
        ),
        _ => None,
    }
}

const OTHER_SIGN_IN: &str = "Claude Code won't continue this conversation with this account's sign-in. Send your message again to carry on in a copy of it.";

/// Claude Code refused to resume a conversation another sign-in began (2.1.341
/// on, rolling out; an account signed in again as someone else, one moved to an
/// API key). It names its own ways on, which are flags: the next turn takes the
/// copy (`main::go_on_in_a_copy`), never `--allow-account-switch`.
pub fn claude_other_sign_in(message: &str) -> bool {
    message.contains("--fork-session") || message.contains("--allow-account-switch")
}

pub(crate) fn profile_home(profile: &Profile) -> PathBuf {
    profile
        .home_dir
        .clone()
        .unwrap_or_else(|| profile.provider.default_home())
}

/// `sandbox = …` inside the `[windows]` table of `$CODEX_HOME/config.toml`
fn codex_windows_sandbox_set(home: &Path) -> bool {
    let Ok(raw) = std::fs::read_to_string(home.join("config.toml")) else {
        return false;
    };
    let assigns = |line: &str, key: &str| line.strip_prefix(key).is_some_and(|r| r.trim_start().starts_with('='));
    let mut in_windows = false;
    for line in raw.lines().map(str::trim) {
        if line.starts_with('[') {
            in_windows = line.trim_matches(['[', ']', ' ']) == "windows";
        } else if assigns(line, "windows.sandbox") || (in_windows && assigns(line, "sandbox")) {
            return true;
        }
    }
    false
}

/// The model a turn asks for: the session's pick, else Settings → Models.
/// None = the CLI's own default.
pub fn requested_model(provider: Provider, session: &Session, settings: &Settings) -> Option<String> {
    // an id that isn't one plain token (a leading `-`, whitespace, control
    // characters, absurd length) is never put on a command line: a CLI whose
    // parser doesn't force the value would read `-m --yolo` as an option
    session.model.clone().filter(|m| crate::model::is_choice_id(m)).or_else(|| settings.model(provider))
}

/// The model a turn of `profile` asks for. An account on an endpoint
/// (`Profile.endpoint`) never takes the Settings default of its provider: that
/// default names the vendor's own model, which the endpoint doesn't serve.
/// With nothing named, the model the pickers show as selected when the CLI's
/// own listing marked it (`catalog::listed_default`): there is no "Auto"
/// choice, and what is shown is what runs. Not when the account's own CLI
/// setup names a model (`catalog::configured_model`): the CLI's own rules then
/// pick, as before. A session's saved null model stays null (it follows
/// Settings and the CLI's default as before).
pub fn model_for_profile(profile: &Profile, session: &Session, settings: &Settings) -> Option<String> {
    match &profile.endpoint {
        Some(ep) => session
            .model
            .clone()
            .filter(|m| crate::model::is_choice_id(m))
            .or_else(|| ep.model.clone().filter(|m| crate::model::is_choice_id(m))),
        None => requested_model(profile.provider, session, settings)
            .or_else(|| crate::catalog::listed_default(profile, settings, Some(session.workdir.as_path()))),
    }
}

/// Claude Code's `--fallback-model` for a turn: the Settings choice when it
/// is one plain id and not the turn's own model. Never for an account on an
/// endpoint: its model names are the gateway's, and the vendor's fallback list
/// would mean nothing there. Probed on 2.1.325 against fake-anthropic.py with
/// `FAKE_OVERLOADED`: three 529s on the main model, a `system/model_fallback`
/// line, then the same turn's request with the fallback model.
pub fn claude_fallback(profile: &Profile, settings: &Settings, model: Option<&str>) -> Option<String> {
    if profile.provider != Provider::Claude || profile.endpoint.is_some() {
        return None;
    }
    let fb = settings.fallback_model(Provider::Claude)?;
    if model.is_some_and(|m| same_claude_model(m, &fb)) {
        return None;
    }
    Some(fb)
}

/// Two Claude model names for the same model: case and a trailing `[1m]`
/// aside, or an alias (`opus`) and an id of its family (`claude-opus-5-5`).
fn same_claude_model(a: &str, b: &str) -> bool {
    let norm = |s: &str| s.trim().to_ascii_lowercase().trim_end_matches("[1m]").to_string();
    let (a, b) = (norm(a), norm(b));
    if a == b {
        return true;
    }
    let alias_of = |alias: &str, id: &str| {
        matches!(alias, "opus" | "sonnet" | "haiku" | "fable") && id.starts_with(&format!("claude-{alias}-"))
    };
    alias_of(&a, &b) || alias_of(&b, &a)
}

/// CLIs with an effort flag (build_command passes one when set).
pub fn takes_effort(provider: Provider) -> bool {
    matches!(
        provider,
        Provider::Codex
            | Provider::Claude
            | Provider::OpenCode
            | Provider::Copilot
            | Provider::Grok
            // `--thinking`, clamped by pi to the model
            | Provider::Pi
            // its thinking level, a session config option (antigravity.rs)
            | Provider::Antigravity
    )
}

/// Effort levels per (provider, model slug) from the last `list_models`.
/// codex and opencode resolve them per model, and Settings → provider
/// default effort can hold a level only some models accept.
type EffortMap = std::collections::HashMap<(Provider, String), Vec<String>>;
#[derive(Default)]
struct Efforts {
    levels: EffortMap,
    /// providers whose levels were seeded without a listing (`known_model_efforts`)
    /// or came from one
    seeded: std::collections::HashSet<Provider>,
    /// each account's own list (profile id): the same model id can take other
    /// levels on another plan, and the picker reads several accounts' lists
    /// one after the other. Empty = this account listed nothing yet
    accounts: std::collections::HashMap<String, EffortMap>,
}
static MODEL_EFFORTS: std::sync::Mutex<Option<Efforts>> = std::sync::Mutex::new(None);

/// Remember each listed model's effort levels (called by `list_models`).
pub fn remember_model_efforts(provider: Provider, models: &[crate::model::ModelInfo]) {
    let mut map = MODEL_EFFORTS.lock().unwrap_or_else(|e| e.into_inner());
    let e = map.get_or_insert_with(Default::default);
    e.seeded.insert(provider);
    fill_efforts(&mut e.levels, provider, models, true, true);
}

/// `remember_model_efforts` for a listing `profile_id`'s own CLI answered: its
/// turns are checked against this one, whichever account is listed after it.
pub fn remember_account_efforts(provider: Provider, profile_id: &str, models: &[crate::model::ModelInfo]) {
    remember_model_efforts(provider, models);
    if models.is_empty() {
        return;
    }
    let mut own = EffortMap::new();
    fill_efforts(&mut own, provider, models, true, true);
    let mut map = MODEL_EFFORTS.lock().unwrap_or_else(|e| e.into_inner());
    map.get_or_insert_with(Default::default).accounts.insert(profile_id.to_string(), own);
}

/// The levels `model` takes on this account: its own listing of this run,
/// else the last one kept for it (read once), else what is known of the
/// provider (`known_model_efforts`: a typed model, an account never listed).
fn known_account_efforts(profile: &Profile, model: &str, settings: &Settings) -> Option<Vec<String>> {
    let key = (profile.provider, model.to_string());
    let own = |map: &Option<Efforts>| map.as_ref().and_then(|e| e.accounts.get(&profile.id)).map(|m| m.get(&key).cloned());
    let mut found = own(&MODEL_EFFORTS.lock().unwrap_or_else(|e| e.into_inner()));
    if found.is_none() {
        // (read outside the lock; a listing that lands meanwhile wins)
        let kept = crate::catalog::last(profile, settings);
        let mut seed = EffortMap::new();
        fill_efforts(&mut seed, profile.provider, &kept, true, true);
        let mut map = MODEL_EFFORTS.lock().unwrap_or_else(|e| e.into_inner());
        map.get_or_insert_with(Default::default).accounts.entry(profile.id.clone()).or_insert(seed);
        found = own(&map);
    }
    found.flatten().or_else(|| known_model_efforts(profile.provider, model, settings))
}

/// `models`' levels into `map`. `listed`: the CLI printed the list itself,
/// so "" (no model picked: the CLI's own default runs) gets the levels of the
/// row it marks as that default, else the levels every listed model takes —
/// what the picker offers there (lib/models.ts effortOptionsFor). A hand-kept
/// list knows no default, and "" stays unchecked. `replace`: a live listing
/// wins over what is there; a seed only fills gaps.
fn fill_efforts(map: &mut EffortMap, provider: Provider, models: &[crate::model::ModelInfo], listed: bool, replace: bool) {
    let mut put = |slug: String, levels: Vec<String>| {
        if replace {
            map.insert((provider, slug), levels);
        } else {
            map.entry((provider, slug)).or_insert(levels);
        }
    };
    // (Codex's persistent mode with them: `effort_for_model` lets it through
    // only where the person asked for it)
    let levels_of = |m: &crate::model::ModelInfo| {
        let mut l = m.efforts.clone();
        if m.persistent {
            l.push(crate::catalog::CODEX_PERSISTENT.into());
        }
        l
    };
    for m in models {
        put(m.slug.clone(), levels_of(m));
    }
    if !listed {
        return;
    }
    let default = match models.iter().find(|m| m.cli_default) {
        Some(m) => Some(levels_of(m)),
        None => models.split_first().map(|(first, rest)| {
            first.efforts.iter().filter(|e| rest.iter().all(|m| m.efforts.contains(e))).cloned().collect()
        }),
    };
    if let Some(levels) = default {
        put(String::new(), levels);
    }
}

/// The levels `model` of `provider` takes, None = unknown (the level then
/// passes unchecked). Until a picker listed the provider in this run (an
/// automation, an auto-continue or a queued send right after launch), they
/// are seeded once from what is known without asking the CLI: the accounts'
/// last good lists, else the hand-kept one (`catalog::known_offline`).
fn known_model_efforts(provider: Provider, model: &str, settings: &Settings) -> Option<Vec<String>> {
    let cold = {
        let mut map = MODEL_EFFORTS.lock().unwrap_or_else(|e| e.into_inner());
        map.get_or_insert_with(Default::default).seeded.insert(provider)
    };
    if cold {
        // (read outside the lock; a listing that lands meanwhile wins)
        let (models, listed) = crate::catalog::known_offline(provider, settings);
        let mut map = MODEL_EFFORTS.lock().unwrap_or_else(|e| e.into_inner());
        fill_efforts(&mut map.get_or_insert_with(Default::default).levels, provider, &models, listed, false);
    }
    let map = MODEL_EFFORTS.lock().unwrap_or_else(|e| e.into_inner());
    map.as_ref()?.levels.get(&(provider, model.to_string())).cloned()
}

/// The reasoning effort a turn really passes to the CLI: the session's pick,
/// else Settings → provider default — and None for CLIs that take no effort
/// flag, so the UI never shows one that wasn't
/// applied. Keep the list in sync with build_command's `--effort`-style args.
///
/// A level the turn's model doesn't list is skipped (the model's own default
/// applies), exactly like the chat's effort chip: a Settings default of
/// "ultra" was sent to a codex model without it while the chip showed the
/// model default. An unknown model (not listed yet) keeps the level.
///
/// Turns go through `applied_effort_for` (the account's model, an endpoint);
/// this provider-level form is what the tests pin.
#[cfg(test)]
pub fn applied_effort(provider: Provider, session: &Session, settings: &Settings) -> Option<String> {
    // no model picked: the CLI's default model's levels (see remember_model_efforts)
    let model = requested_model(provider, session, settings).unwrap_or_default();
    effort_for_model(provider, session, settings, || known_model_efforts(provider, &model, settings))
}

/// `applied_effort` checked against `levels`, those of the model the turn
/// really asks for.
fn effort_for_model(provider: Provider, session: &Session, settings: &Settings, levels: impl FnOnce() -> Option<Vec<String>>) -> Option<String> {
    if !takes_effort(provider) {
        return None;
    }
    let levels = levels();
    // Claude's thinking off is Renviel's own level (model.rs THINKING_OFF),
    // valid only where the model's listing holds it: for a model whose levels
    // are unknown (typed, saved from an older list) it never passes unchecked,
    // since an always-thinking model keeps thinking with MAX_THINKING_TOKENS=0
    // and would lose its `--effort` (lib/models.ts onlyWhereListed)
    let guess_off = provider == Provider::Claude && levels.is_none();
    // Codex's persistent mode: only as this session's own pick, with its switch
    // on, on a model known to list it, and over the app-server (Stop and
    // steering reach the turn there)
    let persistent = |e: &String| provider == Provider::Codex && e == crate::catalog::CODEX_PERSISTENT;
    let long_ok = settings.codex_persistent
        && levels.is_some()
        && (settings.codex_live || crate::codex_rpc::policy(settings.permission(Provider::Codex)).supervised);
    let guessed = |e: &String| guess_off && e == crate::model::THINKING_OFF;
    let chosen = session.effort.clone().filter(|e| crate::model::is_choice_id(e) && !guessed(e) && (long_ok || !persistent(e)));
    pick_effort(chosen, settings.effort(provider).filter(|e| !guessed(e) && !persistent(e)), levels.as_deref())
}

/// `applied_effort` for a turn of `profile`. An account on a custom endpoint
/// sends no level at all: its models are listed with none (the picker says
/// so), and whether a gateway's model takes the flag was never seen.
pub fn applied_effort_for(profile: &Profile, session: &Session, settings: &Settings) -> Option<String> {
    if profile.endpoint.is_some() {
        return None;
    }
    effort_for_model(profile.provider, session, settings, || {
        known_account_efforts(profile, &model_for_profile(profile, session, settings).unwrap_or_default(), settings)
    })
}

/// `chosen` if the model offers it, else `default` if it does — `levels`
/// None = the model's levels are unknown, so both pass unchecked.
fn pick_effort(chosen: Option<String>, default: Option<String>, levels: Option<&[String]>) -> Option<String> {
    let ok = |e: &String| levels.is_none_or(|l| l.contains(e));
    chosen.filter(ok).or_else(|| default.filter(ok))
}

/// Message for a failed Claude-shaped `result` event. claude and
/// grok both emit this shape, so the text must not name a provider
/// (grok showed "claude turn failed"): the CLI's own `result` / `error` /
/// `errors`, else its `subtype` (error_during_execution, error_max_turns…).
fn result_error_text(v: &serde_json::Value) -> String {
    let result = v.get("result").and_then(|r| r.as_str()).unwrap_or("").trim();
    if !result.is_empty() {
        return result.to_string();
    }
    let error = match v.get("error") {
        Some(serde_json::Value::String(s)) => s.trim().to_string(),
        Some(e) => e
            .get("message")
            .and_then(|m| m.as_str())
            .map(|m| m.trim().to_string())
            .unwrap_or_else(|| e.to_string()),
        None => String::new(),
    };
    if !error.is_empty() {
        return error;
    }
    let errors: Vec<String> = v
        .get("errors")
        .and_then(|e| e.as_array())
        .map(|a| {
            a.iter()
                .map(|x| x.as_str().map(String::from).unwrap_or_else(|| x.to_string()))
                .filter(|x| !x.trim().is_empty())
                .collect()
        })
        .unwrap_or_default();
    if !errors.is_empty() {
        return errors.join("\n");
    }
    match v.get("subtype").and_then(|s| s.as_str()).filter(|s| !s.is_empty() && *s != "error") {
        Some(sub) => format!("The agent stopped with an error ({sub})."),
        None => "The agent stopped with an error and gave no details.".into(),
    }
}

/// Inline permission config (`OPENCODE_PERMISSION`) for a read-only run. The
/// CLI's built-in `plan` agent only denies the edit tools; its bash stays
/// allowed — probed 2026-10-01 on opencode 1.18.31: a plan run created a file
/// through bash. Denying bash drops
/// the shell from the toolset (read, glob and grep stay), so the run is
/// read-only for real. (An allowlist of `ls*` / `git status*` isn't safe: a
/// redirect after an allowed command is still a write.)
/// The network goes too: with fetch and search left on, a review run steered
/// by what it reads could send the repository's secrets out.
pub const OPENCODE_FAMILY_READ_ONLY: &str =
    r#"{"bash":"deny","edit":"deny","write":"deny","webfetch":"deny","websearch":"deny"}"#;

/// Tools a Claude read-only run (`--permission-mode plan`: second opinions,
/// the AI commit / PR text, Read-only automations, the issue queue's plan mode,
/// Settings → Claude → Plan) must not have. Probed 2026-10-10 on claude 2.1.278
/// and 2.1.289 with a fake API under `sandbox-exec`: plan mode did NOT keep the
/// shell closed. Its Bash call is decided by the auto-mode classifier
/// (`useAutoModeDuringPlan`, default true), so `touch PLAN.txt` ran with no allow
/// rule at all, and a matching `Bash(...)` allow rule (the account's own, one
/// "Use my CLI setup" mirrored, or the workspace's `.claude/settings.json`) ran
/// regardless. A deny rule wins over every allow rule from every source and
/// takes the tool out of the model's list (subagents included); with Bash gone
/// the CLI offers its own Glob and Grep, so the run still reads and searches.
/// Edit / Write / NotebookEdit are refused by plan mode itself ("Cannot write …
/// while in plan mode", even with `Write(*)` allowed) and are listed anyway so the
/// guarantee doesn't rest on that check; CronCreate with `durable` DID write
/// `.claude/scheduled_tasks.json` in the workspace (a prompt the person's next
/// interactive session there would run), and a worktree is a write. Names the
/// CLI doesn't know are ignored (`PowerShell` is absent on macOS builds).
/// Left out on purpose: WebFetch / WebSearch (plan mode let a fetch through to
/// its domain check — an egress, not a write; the OpenCode family denies them
/// too, see above) and MCP tools (refused in plan mode unless the server
/// declares them `readOnlyHint`). The two web tools are denied for an
/// UNATTENDED run only ([`CLAUDE_UNATTENDED_DENY`], `TurnGuards::no_web`):
/// where nobody watches, a prompt-injected review has a fetch as its only way
/// out; where a person does (second opinion, commit text, Plan mode) doc
/// lookups stay.
pub const CLAUDE_READ_ONLY_DENY: &[&str] = &[
    "Bash",
    "PowerShell",
    "BashOutput",
    "KillShell",
    "Monitor",
    "Edit",
    "MultiEdit",
    "Write",
    "NotebookEdit",
    "CronCreate",
    "CronDelete",
    "EnterWorktree",
    "ExitWorktree",
];

/// Added to the list above for an unattended read-only Claude run.
pub const CLAUDE_UNATTENDED_DENY: &[&str] = &["WebFetch", "WebSearch"];

/// Whether a turn's MCP tools get the CLI's pre-approval (`apply_mcp`).
///
/// `PerMode` is the rule every turn had: servers' tools are pre-approved
/// unless the mode keeps the CLI's gate (read-only modes, Claude Ask, Codex
/// Supervised). `Withheld` is a turn the runner (main.rs `run_turn`) marks
/// where the pre-approval would take a decision away from a person, or hand
/// it to text nobody vetted:
///
/// * a Claude turn that serves approval cards (`claude_asks`: Ask, and Accept
///   edits while a person is there) — the mode is described as asking before
///   everything but edits, so a server's tool call (GitHub, Slack, Stripe with
///   the person's token) is a `kind: tool` card like a shell command is;
/// * an unattended run fed by third-party text (the issue queue: an issue's
///   body and comments are other people's words) — nobody can answer a card,
///   so the call is refused, which is the safe outcome. The person's OWN
///   scheduled automations stay `PerMode`: their prompt is the person's.
///
/// Only the CLIs whose pre-approval is a per-run flag honour it (Claude's
/// `--allowedTools`, Codex's `default_tools_approval_mode`).
/// Grok's trust lives in a file shared by every
/// run of the profile and OpenCode's in the CLI's own rules: unchanged.
///
/// `Off` is a run nobody watches that must not reach any MCP server at all:
/// an unattended run fed by third-party text (the issue queue) and an
/// unattended read-only run (`TurnGuards::no_web`). Leaving out the
/// pre-approval was not a refusal there (measured
/// on claude 2.1.326 and codex 0.172.0): Claude's `auto` mode and plan mode
/// (for a tool the server marks `readOnlyHint`) hand the call to the CLI's
/// own model-based check, and Codex runs a `readOnlyHint` tool with no
/// approval at all, in Full auto and read-only alike. So the servers are not
/// loaded: Claude `--strict-mcp-config` without Renviel's `--mcp-config`
/// (that also drops the account's own, plugin and claude.ai servers),
/// Codex `mcp_servers.<name>.enabled=false` for every server its config
/// files name (`-c mcp_servers={}` does NOT clear the file's tables),
/// Copilot `--disable-builtin-mcps` plus `--disable-mcp-server` for each
/// server of its own config, Antigravity an empty `mcpServers`, Pi `--no-mcp`,
/// OpenCode a deny per server its config files name. Only Claude, Codex and
/// Pi are complete (one switch, every server): the others also load servers
/// from their own settings and plugins, so `automations::gate` refuses a
/// third-party run on them outright and on them Off is a best effort (an
/// unattended read-only run keeps the CLI's own gate for what is left).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum McpApproval {
    #[default]
    PerMode,
    Withheld,
    Off,
}

/// What the turn's runner knows about who is there, which the command builder
/// can't derive from the settings: the MCP approval above, and whether the run
/// is unattended, i.e. nobody watches what a read-only Claude run fetches (a
/// prompt-injected review has WebFetch / WebSearch as its one way out).
/// Claude Code's switch for its automatic compaction (Settings.cli_auto_compact off)
pub const CLAUDE_NO_AUTO_COMPACT: &str = "DISABLE_AUTO_COMPACT";
/// Claude Code 2.1.328's switch that keeps a tool call a PreToolUse hook
/// DEFERRED (`permissionDecision: "defer"`, print mode only) from running when
/// the session is resumed. Renviel never handles a deferral: the turn ended
/// with an empty reply (`stop_reason: "tool_deferred"`), and the next turn's
/// `--resume` ran the call before the person's new message, unseen (probed on
/// 2.1.332 and 2.1.326; 2.1.326 ignores the variable).
pub const CLAUDE_NO_DEFERRED_RESUME: &str = "CLAUDE_CODE_DISABLE_DEFERRED_TOOL_RESUME";
/// Claude Code's thinking budget; "0" turns thinking off for a model that
/// allows it (a model that doesn't keeps adaptive thinking: probed on 2.1.326,
/// which is why Off is only offered where the listing says it works).
pub const CLAUDE_THINKING_TOKENS: &str = "MAX_THINKING_TOKENS";
/// Codex compacts by itself past this many tokens: a limit no thread reaches
/// turns that off (Settings.cli_auto_compact off); `/compact` still works
pub const CODEX_NO_AUTO_COMPACT: &str = "model_auto_compact_token_limit=1000000000000";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TurnGuards {
    pub mcp: McpApproval,
    /// a Claude read-only (plan) run without web tools: only set for armed
    /// runs (automations in read-only mode, the issue queue's plan mode)
    pub no_web: bool,
    /// a Claude turn the person's plan card follows: the model is offered its
    /// task-list tools (`CLAUDE_CODE_ENABLE_TODO_TOOLS=1`, task_list.rs). Set
    /// by the main turn from `Settings::claude_task_list`; side runs (second
    /// opinions, commit text) leave it off.
    pub task_list: bool,
    /// the run's folder-trust verdict, worked out by the caller off the async
    /// threads and outside every lock (`main::folder_gate_off`): the builder
    /// runs under `mcp_files_lock`, and an untrusted Claude folder's gate walks
    /// the tree and runs git. None (the tests) = worked out here.
    pub folder: Option<crate::folder_trust::Verdict>,
    /// a Claude run in the CLI's untrusted-folder mode
    /// (`folder_trust::claude_untrusted_mode`), worked out with `folder` by the
    /// caller: it looks up each added folder's repository, file metadata that
    /// can hang on a stale network mount, and the builder runs under
    /// `mcp_files_lock`. None (the tests) = worked out here.
    pub claude_untrusted: Option<bool>,
    /// a run that resumes a session only to read it (the side question's
    /// fork, side_chat.rs): Claude `--no-session-persistence`, so neither the
    /// resumed session nor the forked one gets a line written (claude 2.1.326:
    /// the resumed transcript's bytes stay the same and no new file appears)
    pub ephemeral: bool,
    /// the turn goes over ACP on a CLI that also has a headless command
    /// (acp_agents.rs): its approval requests come to the chat as cards
    pub acp: bool,
}

/// A turn with the default guards (the runner calls [`build_command_with`]; these two
/// shorter entry points are what the tests build a command with).
#[cfg(test)]
pub fn build_command(
    bin: &Path,
    profile: &Profile,
    session: &Session,
    settings: &Settings,
    prompt: &str,
    attachments: &[String],
) -> Command {
    build_command_in(bin, profile, session, settings, prompt, attachments, false)
}

/// `build_command` — or, with `stdin_prompt`, a Claude turn that takes its
/// prompt on stdin (`--input-format stream-json`, driven by claude_steer.rs)
/// so a message can join the turn while it runs. Only the Claude arm reads it.
#[cfg(test)]
pub fn build_command_in(
    bin: &Path,
    profile: &Profile,
    session: &Session,
    settings: &Settings,
    prompt: &str,
    attachments: &[String],
    stdin_prompt: bool,
) -> Command {
    build_command_with(bin, profile, session, settings, prompt, attachments, stdin_prompt, TurnGuards::default())
}

/// `build_command_in` with what the turn's runner knows about who is there
/// ([`TurnGuards`]); the runner is the one caller that passes more than the
/// default.
#[allow(clippy::too_many_arguments)]
pub fn build_command_with(
    bin: &Path,
    profile: &Profile,
    session: &Session,
    settings: &Settings,
    prompt: &str,
    attachments: &[String],
    stdin_prompt: bool,
    guards: TurnGuards,
) -> Command {
    let mut cmd = base_command(bin);
    // no stdin unless an arm below pipes one (a steered Claude turn, ACP):
    // inherited, it is whatever the app got — nothing under LaunchServices,
    // but an open pipe when started from a terminal, which a CLI may wait on
    // before it starts (`claude -p` checks stdin for piped input)
    cmd.stdin(Stdio::null());
    // a prompt no Windows command line holds: the CLI reads it from stdin
    // (prompt_input.rs) and the arms below leave the argument out. Should the
    // file fail, the argument is still tried. OpenCode's always goes this way:
    // `opencode run` puts an argument with a space in it between quotes and
    // escapes the ones inside, and the model reads that (1.19.6)
    // over ACP the prompt is a JSON-RPC request
    let agent = if guards.acp { crate::acp_agents::Agent::of(profile.provider, settings.permission(profile.provider), false) } else { None };
    let by_stdin = !(stdin_prompt && profile.provider == Provider::Claude)
        && agent.is_none()
        && profile.provider != Provider::Antigravity
        && (profile.provider == Provider::OpenCode || crate::prompt_input::is_long(prompt))
        && match crate::prompt_input::open(prompt) {
            Ok(file) => {
                cmd.stdin(Stdio::from(file));
                true
            }
            Err(_) => false,
        };
    // a message like "- fix the bug" or "--yolo" would otherwise be parsed
    // as a CLI flag (unknown option, or a silent permission change); a
    // leading space makes it an operand for every provider's arg parser
    let guarded;
    let prompt = if prompt.starts_with('-') {
        guarded = format!(" {prompt}");
        guarded.as_str()
    } else {
        prompt
    };
    let model = model_for_profile(profile, session, settings);
    let perm = settings.permission(profile.provider).to_string();
    // (persistent goes with the app-server's `turn/start` alone, never on a
    // command line: `exec` can't be steered)
    let effort = applied_effort_for(profile, session, settings).filter(|e| profile.provider != Provider::Codex || e != crate::catalog::CODEX_PERSISTENT);
    // folder trust (folder_trust.rs): what the folder's own project
    // configuration may do in this turn. Callers refuse a Refuse verdict
    // before building
    use crate::folder_trust::Verdict;
    let folder = guards.folder.unwrap_or_else(|| crate::folder_trust::gate_for_session(profile.provider, session, settings).verdict());
    let restricted = folder == Verdict::Restricted;
    match profile.provider {
        Provider::OpenCode | Provider::Copilot | Provider::Grok if agent.is_some() => crate::acp_agents::launch(
            &mut cmd,
            &crate::acp_agents::Launch {
                agent: agent.expect("checked in the guard"),
                workdir: &session.workdir,
                extra_dirs: &session.extra_dirs,
                model: model.as_deref(),
                effort: effort.as_deref(),
                restricted,
            },
        ),
        Provider::Codex => {
            cmd.arg("exec");
            // an account on an endpoint: the model provider it runs through
            cmd.args(codex_endpoint_args(profile));
            // perm → sandbox: full-auto = workspace-write + auto-approved
            // review (`--approve-for-me`); plan = read-only (analyze, propose,
            // apply nothing); danger-full-access bypasses sandbox+approvals.
            // Newer codex has no `--full-auto` flag — passing it lands in the
            // PROMPT positional ("use '-- --full-auto'" error).
            let full_auto = perm == "full-auto";
            let bypass = perm == "danger-full-access";
            let sbx = match perm.as_str() {
                "full-auto" | "workspace-write" => "workspace-write",
                "plan" | "read-only" => "read-only",
                "danger-full-access" => "danger-full-access",
                _ => "workspace-write",
            };

            match &session.cli_session_id {
                Some(id) => {
                    // the session's CURRENT folder: codex 0.172 restores the
                    // folder the thread began in on `exec resume` (0.169 took
                    // the process's), so a session moved to another folder
                    // kept working in the old one while Renviel checkpointed
                    // the new one. `-C` before `resume` is exec's own option
                    // (checked on 0.155.1, 0.169.0, 0.172.0)
                    cmd.arg("-C").arg(&session.workdir);
                    cmd.arg("resume")
                        .arg(id)
                        .arg("--json")
                        .arg("--skip-git-repo-check");
                    if bypass {
                        cmd.arg("--dangerously-bypass-approvals-and-sandbox");
                    } else {
                        cmd.arg("-c")
                            .arg(format!("sandbox_mode=\"{}\"", sbx));
                        let approval = if full_auto {
                            // what the first turn's `--approve-for-me`
                            // expands to (codex 0.155): on-request approvals
                            // routed to codex's automatic reviewer. Without
                            // the reviewer every escalation reached `exec`,
                            // which rejects approval requests outright — so
                            // Full auto stopped working from turn 2 on.
                            cmd.arg("-c").arg("approvals_reviewer=\"auto_review\"");
                            "on-request"
                        } else {
                            CODEX_EXEC_NEVER_ASKS
                        };
                        cmd.arg("-c").arg(format!("approval_policy=\"{approval}\""));
                        // `exec resume` has no --add-dir: the session's extra
                        // folders ride along as writable roots, or a folder
                        // added after the first turn was never writable. Always
                        // named, an empty list too: codex 0.172 restores the
                        // roots the thread began with, so a folder taken off
                        // the session stayed writable
                        if sbx == "workspace-write" {
                            let roots: Vec<String> = session
                                .extra_dirs
                                .iter()
                                .map(|d| format!("\"{}\"", toml_escape(d)))
                                .collect();
                            cmd.arg("-c")
                                .arg(format!("sandbox_workspace_write.writable_roots=[{}]", roots.join(",")));
                        }
                    }
                }
                None => {
                    cmd.arg("--json")
                        .arg("--skip-git-repo-check")
                        .arg("-C")
                        .arg(&session.workdir);
                    if bypass {
                        cmd.arg("--dangerously-bypass-approvals-and-sandbox");
                    } else if full_auto {
                        // --approve-for-me implies the workspace-write sandbox
                        // and conflicts with -s, so it replaces the flag pair
                        cmd.arg("--approve-for-me");
                    } else {
                        cmd.arg("-s").arg(sbx);
                        cmd.arg("-c").arg(format!("approval_policy=\"{CODEX_EXEC_NEVER_ASKS}\""));
                    }
                }
            }
            if let Some(m) = &model {
                cmd.arg("-m").arg(m);
            }
            if let Some(e) = &effort {
                cmd.arg("-c")
                    .arg(format!("model_reasoning_effort=\"{}\"", e));
            }
            // Fast mode, when the session switched it on (fast_mode.rs)
            if let Some(fast) = crate::fast_mode::codex_args(profile, session) {
                cmd.arg("-c").arg(fast);
            }
            // live web search. NOT the top-level `--search`: it isn't forwarded
            // to `exec` (checked on codex-cli 0.157.1 — the request's web_search
            // tool stayed `external_web_access: false`, i.e. the offline cache),
            // so the session's "Web search" switch did nothing and a live
            // question (weather) took 6–11 sequential searches. `web_search`
            // is the config key ("cached" | "live" | "disabled";
            // `web_search_mode` is not one — it changes nothing).
            if session.web_search {
                cmd.arg("-c").arg(codex_live_search());
            }
            // compaction only with the person's yes (Settings.cli_auto_compact)
            if !settings.cli_auto_compact {
                cmd.arg("-c").arg(CODEX_NO_AUTO_COMPACT);
            }
            // native Windows only writes through its own sandbox, which has to
            // be chosen in config.toml first — without `[windows] sandbox`
            // every turn ran read-only ("the filesystem is read-only"). The
            // elevated one needs a one-time admin setup a headless exec can't
            // prompt for, so pick the unelevated one (restricted token + ACL
            // workspace boundary) unless the profile's config chose one.
            if cfg!(target_os = "windows")
                && sbx == "workspace-write"
                && !bypass
                && !codex_windows_sandbox_set(&profile_home(profile))
            {
                cmd.arg("-c").arg("windows.sandbox=\"unelevated\"");
            }
            // image attachments go through the dedicated vision flag; other
            // files are referenced by path in the prompt preamble. One
            // `--image=<path>` token each: `exec`'s `-i` takes several values,
            // so `-i a.png <prompt>` read the prompt as a second image ("No
            // prompt provided via stdin", codex-cli 0.155.1). Both `exec` and
            // `exec resume` split a value at ',' — such a path is left to the
            // preamble rather than sent as two images that don't exist.
            for a in attachments.iter().filter(|a| is_image(a) && !a.contains(',')) {
                cmd.arg(format!("--image={a}"));
            }
            // extra workspace folders (new threads only — `exec resume` has
            // no flag; resumed turns pass them as writable roots above)
            if session.cli_session_id.is_none() {
                for d in &session.extra_dirs {
                    cmd.arg("--add-dir").arg(d);
                }
            }
            // (`-`: read it from stdin)
            cmd.arg(if by_stdin { "-" } else { prompt });
            // `resume` takes no -C — without this it would run wherever the
            // app was launched from ("/" under LaunchServices)
            cmd.current_dir(&session.workdir);
        }
        Provider::Claude => {
            cmd.arg("-p")
                // live steering: the prompt is the first stdin line instead
                .args((!stdin_prompt && !by_stdin).then_some(prompt))
                .arg("--output-format")
                .arg("stream-json")
                .arg("--verbose")
                // token deltas → the answer and thinking stream in live
                .arg("--include-partial-messages");
            if stdin_prompt {
                cmd.arg("--input-format").arg("stream-json").stdin(Stdio::piped());
            }
            match effort.as_deref() {
                // thinking off (model.rs THINKING_OFF; offered only on a model
                // the CLI lists with `supportsThinkingOff`): the CLI's documented
                // switch, which makes the request say `thinking: {type:
                // "disabled"}` (probed on 2.1.326 against fake-anthropic.py). No
                // `--effort` with it: a model that caps effort without thinking
                // refuses a high one ("isn't available with thinking turned off")
                Some(crate::model::THINKING_OFF) => {
                    cmd.env(CLAUDE_THINKING_TOKENS, "0");
                }
                Some(e) => {
                    cmd.arg("--effort").arg(e);
                }
                None => {}
            }
            if let Some(id) = &session.cli_session_id {
                cmd.arg("--resume").arg(id);
                // fork: branch the resumed conversation under a new id
                if session.fork_pending {
                    cmd.arg("--fork-session");
                }
            }
            if guards.ephemeral {
                cmd.arg("--no-session-persistence");
            }
            for d in &session.extra_dirs {
                cmd.arg("--add-dir").arg(d);
            }
            if let Some(m) = &model {
                cmd.arg("--model").arg(m);
            }
            // the same account's other model when the chosen one is overloaded
            // (Settings → Models → Claude; never another account or provider)
            if let Some(fb) = claude_fallback(profile, settings, model.as_deref()) {
                cmd.arg("--fallback-model").arg(fb);
            }
            // an untrusted folder's own `.claude/settings*.json` (hooks,
            // apiKeyHelper, allow rules, env) and `.mcp.json` servers: `-p` skips
            // the CLI's trust dialog, so the turn reads only the account's own
            // settings and the `--mcp-config` files Renviel passes (Ask mode's
            // approval endpoint, the user's servers). Project CLAUDE.md is
            // part of that source: it isn't loaded either, until trusted.
            if restricted {
                cmd.arg("--setting-sources").arg("user").arg("--strict-mcp-config");
            }
            // any folder the person hasn't trusted, restricted or not: the CLI's
            // own untrusted-folder mode. A project skill found anywhere (below
            // the folder, in an `--add-dir` folder) registers no hooks and
            // grants no tools, so what the folder scan misses runs nothing of
            // its own; CLAUDE.md and the person's own setup stay
            // (folder_trust::CLAUDE_UNTRUSTED_ENV). Not with an added folder in
            // another repository: git there would be refused after a `cd`
            // (folder_trust::claude_untrusted_mode, worked out by the caller
            // outside the locks: it looks up the added folders' repositories)
            if guards.claude_untrusted.unwrap_or_else(|| crate::folder_trust::claude_untrusted_mode(folder, session)) {
                cmd.env(crate::folder_trust::CLAUDE_UNTRUSTED_ENV, "1");
            }
            // the model's task list (TaskCreate / TaskUpdate…): newer models are
            // offered none unless this documented switch is set. An env
            // variable, not `--allowedTools`: it adds no allow rule, and the
            // four tools ask for nothing in any permission mode (task_list.rs)
            if guards.task_list {
                cmd.env(crate::task_list::ENABLE_ENV, "1");
            }
            // compaction only with the person's yes (Settings.cli_auto_compact):
            // Claude Code's own switch; its manual `/compact` keeps working
            // (as of 2.1.289; `DISABLE_COMPACT` would stop that too)
            if !settings.cli_auto_compact {
                cmd.env(CLAUDE_NO_AUTO_COMPACT, "1");
            }
            // a hook's deferred call never runs unseen on the next turn
            cmd.env(CLAUDE_NO_DEFERRED_RESUME, "1");
            match perm.as_str() {
                "bypassPermissions" => {
                    cmd.arg("--dangerously-skip-permissions");
                }
                // "Ask" must be named: without a flag claude 2.1.289 starts a
                // -p turn in `auto` and never asks the approval endpoint
                // (2.1.278 started in `default`). `manual` is the documented
                // name of `default` on both.
                "default" => {
                    cmd.arg("--permission-mode").arg("manual");
                }
                mode => {
                    cmd.arg("--permission-mode").arg(mode);
                }
            }
            // plan mode alone leaves the shell open (see the constant): take
            // it, and the other write-capable tools, out of the run. Last
            // flag on purpose — `--disallowedTools` is variadic and nothing
            // positional may follow it.
            if perm == "plan" {
                let mut deny: Vec<&str> = CLAUDE_READ_ONLY_DENY.to_vec();
                // a run nobody watches: a prompt-injected review would have
                // a page fetch as its one way out (the person's attended
                // second opinions, commit text and Plan mode keep the web)
                if guards.no_web {
                    deny.extend(CLAUDE_UNATTENDED_DENY);
                }
                cmd.arg("--disallowedTools").arg(deny.join(","));
            }
            // a run nobody watches: what would ask is refused, and Claude is
            // told not to try it again (2.1.259 on)
            if guards.no_web && guards.mcp != McpApproval::Withheld && known_version(bin).is_some_and(|v| v >= (2, 1, 259)) {
                cmd.arg("--permission-prompts").arg("none");
            }
            cmd.current_dir(&session.workdir);
        }
        Provider::OpenCode => {
            // `opencode run` is headless; --format json streams raw events,
            // -s resumes a session, --auto pre-approves permissions
            cmd.arg("run").args((!by_stdin).then_some(prompt)).arg("--format").arg("json");
            if let Some(id) = &session.cli_session_id {
                cmd.arg("-s").arg(id);
                if session.fork_pending {
                    cmd.arg("--fork");
                }
            }
            // native file attachments (the path preamble still rides along)
            for a in attachments {
                cmd.arg("-f").arg(a);
            }
            if let Some(m) = model.clone().or_else(|| crate::catalog::opencode_pick(profile, session, settings, !restricted)) {
                cmd.arg("-m").arg(m);
            }
            if let Some(e) = &effort {
                // provider-specific reasoning variant (minimal/low/medium/high/max)
                cmd.arg("--variant").arg(e);
            }
            if perm == "auto" {
                cmd.arg("--auto");
            } else if perm == "plan" {
                // built-in plan agent, and the shell taken away (see
                // OPENCODE_FAMILY_READ_ONLY): analyzes without modifying files
                cmd.arg("--agent").arg("plan");
                cmd.env("OPENCODE_PERMISSION", OPENCODE_FAMILY_READ_ONLY);
            }
            // an untrusted folder's `opencode.json[c]` (MCP servers, agent
            // permissions), `.opencode/` directories (plugins are import()ed)
            // and project instructions: only the account's own config loads
            if restricted {
                cmd.env("OPENCODE_DISABLE_PROJECT_CONFIG", "1");
            }
            cmd.arg("--dir").arg(&session.workdir);
        }
        Provider::Copilot => {
            // `copilot -p` needs --allow-all-tools to act non-interactively;
            // --output-format json emits JSONL events
            // (without `-p` piped input is the prompt; with one it is ignored)
            if !by_stdin {
                cmd.arg("-p").arg(prompt);
            }
            cmd.arg("--output-format").arg("json");
            // "Ask" runs over ACP (acp_agents.rs). Here it is a run that can't
            // ask (nobody watches, or a CLI without ACP): the CLI turns down
            // what would need a yes, and goes on (1.0.129)
            if perm != "ask" {
                cmd.arg("--allow-all-tools");
            }
            if let Some(id) = &session.cli_session_id {
                cmd.arg("--session-id").arg(id);
            }
            for d in &session.extra_dirs {
                cmd.arg("--add-dir").arg(d);
            }
            for a in attachments.iter().filter(|a| has_ext(a, COPILOT_ATTACHMENT_EXTS)) {
                cmd.arg("--attachment").arg(a);
            }
            if let Some(m) = &model {
                cmd.arg("--model").arg(m);
            }
            // copilot accepts none|minimal|low|medium|high|xhigh|max
            if let Some(e) = &effort {
                cmd.arg("--reasoning-effort").arg(e);
            }
            // "paths" widens the always-on tool approval to any fs path;
            // "yolo" adds URL access on top
            match perm.as_str() {
                "yolo" => {
                    cmd.arg("--yolo");
                }
                "paths" => {
                    cmd.arg("--allow-all-paths");
                }
                // these tools are all the model gets: no shell, no edits, no
                // MCP server's tools (seen on 1.0.129)
                "read" => {
                    cmd.arg("--available-tools=view,grep,glob");
                }
                _ => {}
            }
            cmd.current_dir(&session.workdir);
        }
        Provider::Grok => {
            // streaming-messages-json is the Claude-shaped variant
            // (system/init, assistant, user, result) — parse_claude reads it
            cmd.arg("-p");
            if by_stdin {
                // over ~100,000 bytes grok cuts the middle out of a prompt and
                // leaves a note about a file instead (1.0.116), unless told not to
                cmd.arg("--verbatim");
            } else {
                cmd.arg(prompt);
            }
            cmd.arg("--output-format").arg("streaming-messages-json");
            // the answer as it is written (live_text.rs). Tried on 1.0.116 and
            // 2.0.25; an older one may refuse the turn over an unknown flag
            if known_version(bin).is_some_and(|v| v >= (1, 0, 116)) {
                cmd.arg("--include-partial-messages");
            }
            if let Some(id) = &session.cli_session_id {
                cmd.arg("-r").arg(id);
            }
            if let Some(m) = &model {
                cmd.arg("-m").arg(m);
            }
            if let Some(e) = &effort {
                cmd.arg("--effort").arg(e);
            }
            // a `permission_mode = "always-approve"` in the person's own config
            // would run everything in the other modes too (1.0.116, 2.0.25)
            if perm != "yolo" {
                cmd.arg("--permission-mode").arg("default");
            }
            match perm.as_str() {
                "yolo" => {
                    cmd.arg("--yolo");
                }
                // the reading tools alone. An MCP call is answered with a
                // refusal and the model goes on; without the rule it ends the
                // turn (1.0.116, 2.0.25)
                "read" => {
                    cmd.arg("--tools").arg("read_file,grep,list_dir").arg("--deny").arg("MCPTool");
                }
                // a watched turn asks before commands (acp_agents.rs). Here
                // nobody can be asked: edits in the folder run (the CLI still
                // keeps `.git/hooks` and the like back), every command is
                // refused with a word to the model
                "edits" => {
                    for a in ["--allow", "Edit(./**)", "--allow", "Write(./**)", "--deny", "Bash"] {
                        cmd.arg(a);
                    }
                }
                _ => {}
            }
            // a run that reaches no server (McpApproval::Off): the account's
            // file still names them, and pre-approves them
            if guards.mcp == McpApproval::Off && perm != "read" {
                cmd.arg("--deny").arg("MCPTool");
            }
            cmd.current_dir(&session.workdir);
        }
        Provider::Pi => {
            // `pi --mode json [--session <id>] … -- <prompt>` (src/pi.rs); a folder's own `.pi`
            // extensions are code and JSON mode can't ask: Renviel's folder trust decides
            let mut args = crate::pi::exec_args(session.cli_session_id.as_deref(), model.as_deref(), effort.as_deref(), &perm, restricted, (!by_stdin).then_some(prompt));
            // no server at all (McpApproval::Off): the account's own too, before the prompt's `--`
            if guards.mcp == McpApproval::Off && !args.iter().any(|a| a == "--no-mcp") {
                if let Some(at) = args.iter().position(|a| a == "--") {
                    args.insert(at, "--no-mcp".to_string());
                }
            }
            cmd.args(args);
            cmd.current_dir(&session.workdir);
            // (stdin is empty or the prompt's file, never open: pi waits for it,
            // and piped input joins the prompt; probed on 1.6.1)
        }
        Provider::Antigravity => {
            // Google's ACP agent: everything — the session, the mode, the model, the
            // thinking level and the prompt — goes in as JSON-RPC on stdin
            // (antigravity.rs drives it); the harness it runs sessions in sits beside it
            if let Some(h) = crate::installer::antigravity_harness(bin) {
                cmd.env("ANTIGRAVITY_HARNESS_PATH", h);
            }
            // its folders and its sign-in method
            let home = profile_home(profile);
            let _ = crate::antigravity::prepare(&home);
            // the folder this launch unpacks its runtime into (~1 GB): its own,
            // removed by the runner once the agent was reaped (run_attempt)
            if let Some(t) = crate::antigravity::RunTemp::new(&home) {
                for (k, v) in t.env() {
                    cmd.env(k, v);
                }
                t.keep();
            }
            cmd.current_dir(&session.workdir);
            cmd.stdin(Stdio::piped());
        }
    }
    finish_command(&mut cmd, profile, settings, guards.mcp, &session.workdir);
    cmd
}

/// One change to the environment a CLI starts with.
#[derive(Debug, Clone, PartialEq)]
pub enum EnvOp {
    Set(String, std::ffi::OsString),
    Remove(String),
}

/// The environment a profile's CLI runs under, as ordered changes to apply to
/// whatever the app itself inherited: the profile's isolated home, the fixed
/// per-profile env, the billing / auth strip, an endpoint's token.
/// Turns (`finish_command`) and the account's own terminal
/// (`term_cli::command`) both apply exactly this — the CLI in a terminal must
/// be the same account with the same guards as the one a turn runs.
pub fn cli_env_ops(profile: &Profile, settings: &Settings) -> Vec<EnvOp> {
    let token = profile.endpoint.as_ref().and_then(|_| {
        TOKEN_READ
            .with(|t| t.borrow().as_ref().filter(|(id, _)| *id == profile.id).map(|(_, tok)| tok.clone()))
            .unwrap_or_else(|| crate::store::provider_key(&profile.id))
    });
    cli_env_ops_with(profile, settings, token.as_deref())
}

thread_local! {
    /// an endpoint token read before the files lock was taken (`with_token_read`)
    static TOKEN_READ: std::cell::RefCell<Option<(String, Option<String>)>> = const { std::cell::RefCell::new(None) };
}

/// Runs `f` with `profile`'s endpoint token read first: the keychain may
/// stop to ask the person, and no files lock may be held while it does.
/// `cli_env_ops` inside `f` takes it from here.
pub fn with_token_read<R>(profile: &Profile, f: impl FnOnce() -> R) -> R {
    struct Clear;
    impl Drop for Clear {
        fn drop(&mut self) {
            TOKEN_READ.with(|t| *t.borrow_mut() = None);
        }
    }
    let token = profile.endpoint.as_ref().and_then(|_| crate::store::provider_key(&profile.id));
    TOKEN_READ.with(|t| *t.borrow_mut() = Some((profile.id.clone(), token)));
    let _clear = Clear;
    f()
}

/// `cli_env_ops` with the endpoint token given (a test has no keychain item).
pub fn cli_env_ops_with(profile: &Profile, settings: &Settings, endpoint_token: Option<&str>) -> Vec<EnvOp> {
    let home = profile_home(profile);
    let mut ops = Vec::new();
    for var in profile.provider.home_envs() {
        ops.push(EnvOp::Set((*var).into(), home.clone().into_os_string()));
    }
    // same per-profile env the login used (Copilot's GH_CONFIG_DIR, …)
    for (k, v) in profile.provider.profile_env(&home) {
        ops.push(EnvOp::Set(k.into(), v.into()));
    }
    // billing guard: strip inherited API-key env vars so the CLI can't slip
    // into pay-per-token mode behind the subscription login's back. MCP env
    // is applied after this, so explicitly configured server keys still work.
    if !settings.allow_api_billing {
        for var in profile.provider.billing_env_vars() {
            ops.push(EnvOp::Remove((*var).into()));
        }
    }
    // inherited login tokens would override the isolated profile's own
    // sign-in — every profile of that provider would silently run as the
    // token's account
    for var in profile.provider.auth_env_vars() {
        ops.push(EnvOp::Remove((*var).into()));
    }
    // Claude's subagents: no progress summaries (each is
    // a model request; Renviel shows the subagent's steps itself), and their
    // own effort when one is set in Settings → Models
    if profile.provider == Provider::Claude {
        ops.push(EnvOp::Set("CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES".into(), "1".into()));
        if let Some(e) = settings.subagent_effort() {
            ops.push(EnvOp::Set("CLAUDE_CODE_SUBAGENT_EFFORT".into(), e.into()));
        }
    }
    // an account on a custom endpoint: where it sends its requests and the
    // token it signs them with — after every strip above
    if let Some(token) = endpoint_token {
        ops.extend(endpoint_env_ops_for(profile, token));
    }
    ops
}

/// The env var the Codex endpoint provider reads its token from.
pub const ENDPOINT_KEY_ENV: &str = "RENVIEL_ENDPOINT_KEY";

/// The id of the Codex model provider Renviel defines for an endpoint account.
const CODEX_ENDPOINT_PROVIDER: &str = "renviel_endpoint";

/// What puts an account on its endpoint, as env changes (the token comes from
/// the keychain and never goes on a command line). Claude Code: its documented
/// gateway variables; `ANTHROPIC_API_KEY` is removed so the token is the only
/// credential, and the non-essential traffic (telemetry, update checks) that
/// would go to Anthropic stays off — it has no business with a third party's
/// account. The model variables name what the endpoint serves under the
/// CLI's own aliases. Codex: only the token (the provider is `-c` arguments).
/// No token in the keychain → nothing is set, and `endpoint_problem` refuses
/// the turn before it starts.
pub fn endpoint_env_ops_for(profile: &Profile, token: &str) -> Vec<EnvOp> {
    let Some(ep) = &profile.endpoint else {
        return vec![];
    };
    let set = |k: &str, v: &str| EnvOp::Set(k.into(), v.into());
    match profile.provider {
        Provider::Claude => {
            // what an exported cloud switch or model name would do to THIS
            // account: send it to Bedrock / Vertex instead of the endpoint, or ask
            // the endpoint for a model it doesn't have. Gone before ours are set.
            let mut ops: Vec<EnvOp> = [
                "CLAUDE_CODE_USE_BEDROCK",
                "CLAUDE_CODE_USE_VERTEX",
                "CLAUDE_CODE_USE_FOUNDRY",
                "ANTHROPIC_BEDROCK_BASE_URL",
                "ANTHROPIC_VERTEX_BASE_URL",
                "ANTHROPIC_FOUNDRY_BASE_URL",
                "ANTHROPIC_MODEL",
                "ANTHROPIC_DEFAULT_OPUS_MODEL",
                "ANTHROPIC_DEFAULT_SONNET_MODEL",
                "ANTHROPIC_DEFAULT_HAIKU_MODEL",
                "ANTHROPIC_SMALL_FAST_MODEL",
                "CLAUDE_CODE_SUBAGENT_MODEL",
            ]
            .into_iter()
            .map(|k| EnvOp::Remove(k.into()))
            .collect();
            ops.extend([
                set("ANTHROPIC_BASE_URL", &ep.base_url),
                set("ANTHROPIC_AUTH_TOKEN", token),
                EnvOp::Remove("ANTHROPIC_API_KEY".into()),
                set("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"),
            ]);
            // subagents work on the main model (a small one would quietly
            // lower the quality of every delegated task)
            if let Some(m) = ep.model.as_deref().filter(|m| crate::model::is_choice_id(m)) {
                for k in [
                    "ANTHROPIC_MODEL",
                    "ANTHROPIC_DEFAULT_OPUS_MODEL",
                    "ANTHROPIC_DEFAULT_SONNET_MODEL",
                    "CLAUDE_CODE_SUBAGENT_MODEL",
                ] {
                    ops.push(set(k, m));
                }
            }
            if let Some(m) = ep.fast_model.as_deref().filter(|m| crate::model::is_choice_id(m)) {
                for k in ["ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL"] {
                    ops.push(set(k, m));
                }
            }
            ops
        }
        Provider::Codex => vec![set(ENDPOINT_KEY_ENV, token)],
        _ => vec![],
    }
}

/// Codex's `-c` overrides that define and select the endpoint provider
/// (Responses wire API; the key is read from `ENDPOINT_KEY_ENV`). Empty for an
/// account that isn't on an endpoint. The URL was validated when it was saved.
pub fn codex_endpoint_args(profile: &Profile) -> Vec<String> {
    let (Provider::Codex, Some(ep)) = (profile.provider, &profile.endpoint) else {
        return vec![];
    };
    let p = CODEX_ENDPOINT_PROVIDER;
    [
        format!("model_provider=\"{p}\""),
        format!("model_providers.{p}.name=\"{}\"", toml_escape(&profile.label)),
        format!("model_providers.{p}.base_url=\"{}\"", toml_escape(&ep.base_url)),
        format!("model_providers.{p}.env_key=\"{ENDPOINT_KEY_ENV}\""),
        format!("model_providers.{p}.wire_api=\"responses\""),
    ]
    .into_iter()
    .flat_map(|v| ["-c".to_string(), v])
    .collect()
}

/// The part every turn command shares: the profile's isolated home and
/// env, the billing / auth strip, the process group, MCP servers, piped
/// output.
fn finish_command(cmd: &mut Command, profile: &Profile, settings: &Settings, mcp: McpApproval, workdir: &Path) {
    let home = profile_home(profile);
    for op in cli_env_ops(profile, settings) {
        match op {
            EnvOp::Set(k, v) => {
                cmd.env(k, v);
            }
            EnvOp::Remove(k) => {
                cmd.env_remove(k);
            }
        }
    }
    no_console_window(cmd);
    // own process group → stop can signal the CLI *and* everything it
    // spawned (tests, dev servers, MCP servers)
    #[cfg(unix)]
    cmd.process_group(0);
    apply_mcp(cmd, profile, &home, settings, mcp, Some(workdir));
    cmd.env("GIT_EDITOR", "true").env("EDITOR", "true");
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    cmd.kill_on_drop(true);
}

/// The config override that turns Codex's live web search on.
pub(crate) fn codex_live_search() -> &'static str {
    "web_search=\"live\""
}

/// `codex app-server` for a supervised turn (codex_rpc.rs drives it over
/// stdio): sandbox, approval policy, model and effort ride in its JSON-RPC
/// requests; what `exec` takes as flags comes as `-c` overrides here.
pub fn build_app_server_command(bin: &Path, profile: &Profile, session: &Session, settings: &Settings, mcp: McpApproval) -> Command {
    let mut cmd = base_command(bin);
    cmd.arg("app-server");
    cmd.args(codex_endpoint_args(profile));
    // Fast mode, when the session switched it on (fast_mode.rs)
    if let Some(fast) = crate::fast_mode::codex_args(profile, session) {
        cmd.arg("-c").arg(fast);
    }
    if session.web_search {
        cmd.arg("-c").arg(codex_live_search());
    }
    // the session's extra folders are writable roots, like a resumed exec
    if !session.extra_dirs.is_empty() {
        let roots: Vec<String> = session.extra_dirs.iter().map(|d| format!("\"{}\"", toml_escape(d))).collect();
        cmd.arg("-c")
            .arg(format!("sandbox_workspace_write.writable_roots=[{}]", roots.join(",")));
    }
    // see build_command: native Windows writes only through its sandbox
    if cfg!(target_os = "windows") && !codex_windows_sandbox_set(&profile_home(profile)) {
        cmd.arg("-c").arg("windows.sandbox=\"unelevated\"");
    }
    if !settings.cli_auto_compact {
        cmd.arg("-c").arg(CODEX_NO_AUTO_COMPACT);
    }
    cmd.current_dir(&session.workdir);
    finish_command(&mut cmd, profile, settings, mcp, &session.workdir);
    // the JSON-RPC requests go in here
    cmd.stdin(Stdio::piped());
    cmd
}

/// The PATH Renviel hands its children once it changed after launch: the
/// installer puts the app's own Node first (`installer::use_private_node`)
/// and, on Windows, picks up the folders an installer added to the User /
/// Machine PATH (`installer::refresh_path`). Those changes used to go into the
/// process environment with `std::env::set_var`, from the install thread while
/// other threads (AppKit, libc, ureq) may read it: setenv beside a getenv is
/// undefined behaviour on macOS. None = nothing changed since launch, so the
/// process environment still holds it (the startup merge in `main` writes
/// there before any other thread exists).
#[cfg(not(test))]
static CHILD_PATH: std::sync::RwLock<Option<std::ffi::OsString>> = std::sync::RwLock::new(None);

// per test thread, so a test that sets it can't change what another test's
// commands carry (the harness runs tests on threads of their own)
#[cfg(test)]
thread_local! {
    static CHILD_PATH: std::cell::RefCell<Option<std::ffi::OsString>> = const { std::cell::RefCell::new(None) };
}

fn path_override() -> Option<std::ffi::OsString> {
    #[cfg(not(test))]
    {
        CHILD_PATH.read().unwrap_or_else(|e| e.into_inner()).clone()
    }
    #[cfg(test)]
    {
        CHILD_PATH.with(|p| p.borrow().clone())
    }
}

/// PATH as a child of Renviel should see it (and as lookups like [`which`]
/// should read it).
pub fn child_path() -> std::ffi::OsString {
    path_override().or_else(|| std::env::var_os("PATH")).unwrap_or_default()
}

/// Replace the PATH children get from now on (never the process environment).
pub fn set_child_path(path: std::ffi::OsString) {
    #[cfg(not(test))]
    {
        *CHILD_PATH.write().unwrap_or_else(|e| e.into_inner()) = Some(path);
    }
    #[cfg(test)]
    {
        CHILD_PATH.with(|p| *p.borrow_mut() = Some(path));
    }
}

/// Environment keys are case-insensitive on Windows (`Path` there)
fn is_path_key(k: &std::ffi::OsStr) -> bool {
    if cfg!(target_os = "windows") {
        k.eq_ignore_ascii_case("PATH")
    } else {
        k == "PATH"
    }
}

/// Give `cmd` the PATH from [`child_path`] when it changed since launch,
/// unless the caller already set (or removed) PATH for this child. Before any
/// change the child inherits the same value, so nothing is added. A PATH set
/// on the command also makes std look the program up in it.
pub fn give_path(cmd: &mut std::process::Command) {
    if cmd.get_envs().any(|(k, _)| is_path_key(k)) {
        return;
    }
    if let Some(p) = path_override() {
        cmd.env("PATH", p);
    }
}

/// [`give_path`] for a pseudo-terminal's command: it copies the whole process
/// environment when it is made, so only a changed PATH needs to go in.
pub fn give_path_pty(cmd: &mut portable_pty::CommandBuilder) {
    if let Some(p) = path_override() {
        cmd.env("PATH", p);
    }
}

/// Windows release builds have no console; without CREATE_NO_WINDOW every
/// console-subsystem child (node, cmd, where, taskkill…) flashes a window.
/// Every child goes through here (or [`no_console_window_std`]), so it also
/// hands the child the PATH from [`child_path`] ([`give_path`]).
pub fn no_console_window(cmd: &mut Command) {
    give_path(cmd.as_std_mut());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

/// std-process twin of [`no_console_window`].
pub fn no_console_window_std(cmd: &mut std::process::Command) {
    give_path(cmd);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The body of a TOML basic string. Control characters are escaped too: a
/// raw newline (a pasted multi-line env value) is invalid there, and in a
/// config.toml that breaks every turn, not just the one server.
fn toml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => out.push_str(&format!("\\u{:04X}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

/// `{"mcpServers": {name: {command, args, env}}}` — the shared document shape
/// understood by claude/copilot MCP configs. Name and
/// command are trimmed like Settings validates and tests them: "npx " (a
/// stray space) passed Test and then failed to spawn in every CLI.
fn mcp_servers_json(settings: &Settings) -> Option<Value> {
    if settings.mcp_servers.is_empty() {
        return None;
    }
    let mut out = serde_json::Map::new();
    for s in &settings.mcp_servers {
        let (name, command) = (s.name.trim(), s.command.trim());
        if name.is_empty() || command.is_empty() {
            continue;
        }
        let launch = mcp_launch(command, &s.args, &s.env);
        let mut e = serde_json::Map::new();
        e.insert("command".into(), json!(launch.command));
        if !launch.args.is_empty() {
            e.insert("args".into(), json!(launch.args));
        }
        if !launch.env.is_empty() {
            e.insert("env".into(), json!(launch.env));
        }
        out.insert(name.to_string(), Value::Object(e));
    }
    (!out.is_empty()).then(|| json!({ "mcpServers": out }))
}

/// An MCP server name as it appears in tool ids — Claude Code (`mcp__<n>__…`)
/// and codex (`mcp_servers.<n>`) turn everything outside [A-Za-z0-9_-] into
/// '_', so `docs.search` exposes `mcp__docs_search__*`.
pub(crate) fn mcp_tool_name(name: &str) -> String {
    name.replace(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_'), "_")
}

/// The names Claude Code gives the servers Renviel configures for this account
/// (the `<server>` of `mcp__<server>__<tool>`): what a standing "allow this
/// server's tools" is matched against (claude_approvals.rs). Servers that
/// don't reach the account (`applies_to`) or that Renviel doesn't launch
/// (blank name or command) are not listed.
pub fn claude_mcp_server_names(settings: &Settings, profile_id: &str) -> Vec<String> {
    settings
        .mcp_servers
        .iter()
        .filter(|s| s.applies_to(profile_id) && !s.name.trim().is_empty() && !s.command.trim().is_empty())
        .map(|s| mcp_tool_name(s.name.trim()))
        .collect()
}

/// Windows: a bare name (`npx`, `uvx`…) that PATH resolves to a `.cmd` /
/// `.bat` shim.
#[cfg(target_os = "windows")]
fn is_bare_shim(command: &str) -> bool {
    let bare = !command.contains(['/', '\\']) && Path::new(command).extension().is_none();
    bare && which(command).is_some_and(|p| {
        p.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
    })
}

/// args cmd.exe would reinterpret — `cmd /c` can't carry them unmangled
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn cmd_risky(args: &[String]) -> bool {
    args.iter().any(|a| a.contains(['&', '|', '^', '%', '<', '>']))
}

/// How an MCP server is started: what every provider's config is given.
pub(crate) struct McpLaunch {
    pub command: String,
    pub args: Vec<String>,
    pub env: std::collections::HashMap<String, String>,
}

/// `cmd /c <shim> …` as an absolute `cmd_exe`, plus the guard that keeps
/// cmd.exe from resolving the bare shim name from the folder the CLI (and so
/// the server) runs in — a session folder holding an `npx.bat` / `npx.exe`
/// would start in place of the shim on PATH, at server initialization, before
/// any model output and outside every approval card. The absolute program
/// matters for the CLIs that spawn it through a current-directory-first
/// lookup of their own (node's). The shim stays a bare name on purpose: its
/// full path (`C:\Program Files\nodejs\npx.cmd`) holds spaces, which `cmd /c`
/// mishandles as soon as another argument is quoted too. A guard the person
/// set themselves is kept.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn wrap_cmd_shim(cmd_exe: &str, command: &str, args: &[String], env: &std::collections::HashMap<String, String>) -> McpLaunch {
    let mut a = vec!["/c".to_string(), command.to_string()];
    a.extend(args.iter().cloned());
    let mut env = env.clone();
    if !env.keys().any(|k| k.eq_ignore_ascii_case(NO_CWD_EXE_SEARCH)) {
        env.insert(NO_CWD_EXE_SEARCH.to_string(), "1".to_string());
    }
    McpLaunch { command: cmd_exe.to_string(), args: a, env }
}

/// The programs among an MCP server list's `commands` this computer doesn't
/// have: `npx` without Node.js, `uvx` without uv, a path with no file. Looked
/// up like the CLIs' own names, nothing is started.
pub(crate) fn mcp_missing_programs(commands: Vec<String>) -> Vec<String> {
    missing_programs(commands, |bin| which(bin).is_some())
}

fn missing_programs(mut commands: Vec<String>, found: impl Fn(&str) -> bool) -> Vec<String> {
    commands.iter_mut().for_each(|c| *c = c.trim().to_string());
    commands.sort();
    commands.dedup();
    commands.retain(|c| {
        let path = Path::new(c);
        !c.is_empty()
            && if !c.contains(['/', '\\']) {
                !found(c)
            } else {
                // a relative path starts from the session's folder, unknown here, and
                // Windows starts `srv.exe` written as `srv`
                path.has_root() && !path.exists() && !(cfg!(windows) && Path::new(&format!("{c}.exe")).exists())
            }
    });
    commands
}

/// The command, args and env every provider's MCP config gets — mcp_test
/// spawns the command and args too ([`mcp_launch`]). Windows: `npx`, `uvx`… are
/// `.cmd`/`.bat` shims that CreateProcess can't start by bare name — Claude
/// Code, codex and other non-cross-spawn CLIs fail with "not found". Wrap them
/// as `cmd /c <shim> …` (harmless for the CLIs that resolve shims themselves,
/// see [`wrap_cmd_shim`]). Args carrying cmd metacharacters are left alone
/// rather than risking a mangled command line (see [`mcp_unwrapped_shim`]).
/// Any other name Windows would look up goes out as the absolute path PATH
/// gives it ([`windows_mcp_launch`]). Everywhere else the server is passed
/// through as written, but for the `mcp-remote` bridge's version
/// ([`pin_bridge`]). The keychain references (env, an arg) are resolved here, the
/// one place every provider's config and Test get a server from
/// (mcp_secrets.rs): settings.json holds none of the values.
pub(crate) fn mcp_launch(command: &str, args: &[String], env: &std::collections::HashMap<String, String>) -> McpLaunch {
    let env = crate::mcp_secrets::resolve_env(env);
    // the retired Postgres entry's DSN is a reference in args (mcp_secrets::secret_arg)
    let args = pin_bridge(command, crate::mcp_secrets::resolve_args(args));
    #[cfg(target_os = "windows")]
    {
        windows_mcp_launch(&cmd_exe(), command, &args, &env, which)
    }
    #[cfg(not(target_os = "windows"))]
    McpLaunch { command: command.to_string(), args, env }
}

/// The `mcp-remote` release a server that names none is started with. Raise it
/// after trying the newer one; `npm run catalog-watch` says when there is one.
const MCP_REMOTE: &str = "mcp-remote@0.20.0";

/// `npx mcp-remote …` with an exact version. Without one npx puts the package
/// in its folder again at every start, so two remote servers of the same turn
/// (or two sessions) break each other's copy: with four at once one to three
/// ended with ENOTEMPTY or "Cannot find package" in most rounds, none in 13
/// rounds with a version (npm 10 and 11, 2026-12-28). Done here and not in the
/// saved command, so servers added earlier have it too. A version the person
/// wrote is theirs.
fn pin_bridge(command: &str, mut args: Vec<String>) -> Vec<String> {
    let npx = Path::new(command.trim()).file_name().and_then(|n| n.to_str()).unwrap_or(command);
    if !["npx", "npx.cmd"].iter().any(|n| npx.eq_ignore_ascii_case(n)) {
        return args;
    }
    // the package is the first word that isn't npx's own yes
    if let Some(pkg) = args.iter_mut().find(|a| !matches!(a.as_str(), "-y" | "--yes")) {
        if matches!(pkg.as_str(), "mcp-remote" | "mcp-remote@latest") {
            *pkg = MCP_REMOTE.to_string();
        }
    }
    args
}

/// [`mcp_launch`] on Windows, the PATH lookup passed in. The CLIs run in the
/// session folder, and several start a server through a lookup that tries the
/// current folder before PATH (node's cross-spawn / `which`, libuv), so a bare
/// `uvx` (uvx.exe), an `npx.cmd`, or a shim left unwrapped for its args would
/// start a `uvx.exe` / `npx.cmd` committed to a cloned repository instead.
/// Such a name goes out as the absolute path Renviel's PATH-only [`which`]
/// finds, and a `.cmd` / `.bat` also carries the guard for its own bare
/// `node` ([`batch_guard_for`]; one the person set is kept). A path the person
/// wrote (`.\srv.exe`, `C:\…`) is theirs; a name PATH doesn't hold is left as
/// written (no agent starts it from PATH either).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn windows_mcp_launch(
    cmd_exe: &str,
    command: &str,
    args: &[String],
    env: &std::collections::HashMap<String, String>,
    lookup: impl FnOnce(&str) -> Option<PathBuf>,
) -> McpLaunch {
    let as_written = || McpLaunch { command: command.to_string(), args: args.to_vec(), env: env.clone() };
    if command.contains(['/', '\\']) {
        return as_written();
    }
    let Some(found) = lookup(command) else {
        return as_written();
    };
    if is_batch_file(&found) && Path::new(command).extension().is_none() && !cmd_risky(args) {
        return wrap_cmd_shim(cmd_exe, command, args, env);
    }
    // a full path only: a relative PATH entry (`.`) is a current-folder lookup too
    let s = found.to_string_lossy();
    if !(is_drive_path(&s) || s.starts_with("\\\\")) {
        return as_written();
    }
    let mut env = env.clone();
    if let Some((k, v)) = batch_guard_for(&found, true) {
        if !env.keys().any(|e| e.eq_ignore_ascii_case(k)) {
            env.insert(k.to_string(), v.to_string());
        }
    }
    McpLaunch { command: s.into_owned(), args: args.to_vec(), env }
}

/// `C:\…`: a drive letter and a separator. Anything else (relative, UNC,
/// empty) is not a place to trust a system tool from.
fn is_drive_path(p: &str) -> bool {
    let b = p.as_bytes();
    b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
}

/// The cmd.exe to start by absolute path: `ComSpec` when it names a cmd.exe,
/// else `<SystemRoot>\System32\cmd.exe`, else the bare name (Windows then
/// finds it by its own search; Rust's never starts in the current folder).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn windows_cmd_exe(comspec: Option<&str>, system_root: Option<&str>) -> String {
    if let Some(c) = comspec.map(str::trim) {
        if is_drive_path(c) && c.rsplit(['\\', '/']).next().is_some_and(|n| n.eq_ignore_ascii_case("cmd.exe")) {
            return c.to_string();
        }
    }
    match system_root.map(str::trim).filter(|r| is_drive_path(r)) {
        Some(root) => format!("{}\\System32\\cmd.exe", root.trim_end_matches(['\\', '/'])),
        None => "cmd.exe".to_string(),
    }
}

/// `<SystemRoot>\System32\chcp.com`, only for a root made of plain path
/// characters: it goes onto a cmd line, where `& ( ) ^ % ! "` would be
/// operators or expansions. None means "leave the code page alone" (output is
/// then decoded in the OEM page — cosmetic), never "look `chcp` up".
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn windows_chcp(system_root: Option<&str>) -> Option<String> {
    let root = system_root?.trim().trim_end_matches(['\\', '/']);
    let plain = root
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '\\' | '/' | '_' | '-' | '.' | ' '));
    (is_drive_path(root) && plain).then(|| format!("{root}\\System32\\chcp.com"))
}

#[cfg(target_os = "windows")]
fn system_root() -> Option<String> {
    std::env::var("SystemRoot").or_else(|_| std::env::var("windir")).ok()
}

/// The cmd.exe every Windows shell of ours starts, by absolute path (see
/// [`windows_cmd_exe`]).
#[cfg(target_os = "windows")]
pub(crate) fn cmd_exe() -> String {
    windows_cmd_exe(std::env::var("ComSpec").ok().as_deref(), system_root().as_deref())
}

/// The absolute `chcp.com` when the system has one (see [`windows_chcp`]).
#[cfg(target_os = "windows")]
pub(crate) fn chcp_com() -> Option<String> {
    windows_chcp(system_root().as_deref()).filter(|p| Path::new(p).is_file())
}

/// Windows: a bare `.cmd` shim [`mcp_launch`] had to pass through unwrapped
/// (an arg holds a cmd metacharacter) — the CLIs can't start it.
#[cfg(target_os = "windows")]
pub(crate) fn mcp_unwrapped_shim(command: &str, args: &[String]) -> bool {
    is_bare_shim(command) && cmd_risky(args)
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn mcp_unwrapped_shim(_command: &str, _args: &[String]) -> bool {
    false
}

/// Crash- and race-safe write: a unique temp file next to `path`, then a
/// rename (atomic on one volume; std's rename replaces the target on Windows
/// too). A plain truncate-and-write let a CLI starting at that moment —
/// another turn on the same profile — read a half-written config.
pub(crate) fn write_file_atomic(path: &Path, contents: &str) -> std::io::Result<()> {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = path.with_file_name(format!(".{name}.{}-{seq}.tmp", std::process::id()));
    // created 0600 — rename keeps the mode, and provider configs can hold
    // MCP secrets. Any failure removes the temp file too: a partial copy
    // (disk full mid-write) has a unique name nothing would ever overwrite.
    crate::store::write_private(&tmp, contents.as_bytes())
        // (a scan holding the file for a moment on Windows mustn't start a turn
        // without its tools)
        .and_then(|()| crate::store::rename_retrying(&tmp, path))
        .inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })
}

/// The config files write_file_atomic writes for MCP wiring — the only ones
/// [`sweep_stale_temps`] may clean up after.
const MCP_CONFIG_FILES: &[&str] =
    &["renviel-mcp.json", "renviel-mcp-readonly.json", "settings.json", "opencode.json", "mcp.json", "config.toml"];

/// A write_file_atomic temp name (`.<file>.<pid>-<seq>.tmp`) for one of
/// [`MCP_CONFIG_FILES`].
fn is_atomic_temp(name: &str) -> bool {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    name.strip_prefix('.')
        .and_then(|n| n.strip_suffix(".tmp"))
        .and_then(|n| n.rsplit_once('.'))
        .and_then(|(file, tag)| tag.split_once('-').map(|(pid, seq)| (file, pid, seq)))
        .is_some_and(|(file, pid, seq)| MCP_CONFIG_FILES.contains(&file) && digits(pid) && digits(seq))
}

/// Temp files a crash between write and rename left in `dir` — they hold the
/// servers' env secrets, and a later removal sweep would never reach them.
/// Only ones older than a minute: an in-flight write takes milliseconds.
fn sweep_stale_temps(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let stale = e
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age.as_secs() > 60);
        if stale && is_atomic_temp(&e.file_name().to_string_lossy()) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// Write `doc` to `dir/name` (only when it changed); the path on success.
fn write_json_file(dir: &Path, name: &str, doc: &Value) -> Option<PathBuf> {
    let path = dir.join(name);
    // MCP configs carry the servers' env secrets (tokens, API keys):
    // written atomically, and only this user can read them (0600)
    let text = serde_json::to_string_pretty(doc).ok()?;
    if std::fs::read_to_string(&path).ok().as_deref() != Some(text.as_str()) {
        write_file_atomic(&path, &text).ok()?;
    }
    Some(path)
}

/// A JSON(C) config file's top-level object: Ok(None) = missing or empty,
/// Err = present but unreadable / not an object.
pub(crate) fn read_json_object(path: &Path) -> Result<Option<serde_json::Map<String, Value>>, ()> {
    match std::fs::read_to_string(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(()),
        Ok(s) if s.trim().is_empty() => Ok(None),
        // JSONC: the CLIs' own loaders accept comments
        Ok(s) => match serde_json::from_str::<Value>(&crate::strip_json_comments(&s)) {
            Ok(Value::Object(o)) => Ok(Some(o)),
            _ => Err(()),
        },
    }
}

fn json_has_key(path: &Path, key: &str) -> bool {
    matches!(read_json_object(path), Ok(Some(o)) if o.contains_key(key))
}

/// Merge one top-level key into a JSON(C) config file, preserving the rest
/// (opencode.json). A file that exists but doesn't parse is left alone:
/// replacing it with `{key: …}` would erase everything else in it.
fn merge_json_key(path: &Path, key: &str, val: Value) {
    let Ok(obj) = read_json_object(path) else {
        return;
    };
    let mut obj = obj.unwrap_or_default();
    if obj.get(key) == Some(&val) {
        return;
    }
    obj.insert(key.into(), val);
    if let Ok(s) = serde_json::to_string_pretty(&Value::Object(obj)) {
        let _ = write_file_atomic(path, &s);
    }
}

/// Renviel's block of `[mcp_servers."<name>"]` tables in a TOML config —
/// grok's and codex's config.toml
const MCP_TOML_BEGIN: &str = "# >>> renviel mcp servers (managed by Renviel — edits here are overwritten)";
const MCP_TOML_END: &str = "# <<< renviel mcp servers";
const GROK_PERM_BEGIN: &str = "# >>> renviel tool approvals (managed by Renviel — edits here are overwritten)";
const GROK_PERM_END: &str = "# <<< renviel tool approvals";
/// 0.1.3's approvals block (web tools only) — still stripped when found
const GROK_WEB_BEGIN: &str = "# >>> renviel web tools (managed by Renviel — edits here are overwritten)";
const GROK_WEB_END: &str = "# <<< renviel web tools";

/// A config file's text: "" when it doesn't exist yet, None when it exists
/// but can't be read (not UTF-8 — an ANSI comment from an old Notepad —,
/// permissions, a Windows sharing lock). Such a file must be left alone:
/// rebuilt from Renviel's blocks only, it lost everything else in it.
fn read_config_text(path: &Path) -> Option<String> {
    use std::io::ErrorKind::{InvalidData, NotFound};
    for wait in [20u64, 60, 150, 0] {
        match std::fs::read_to_string(path) {
            Ok(s) => return Some(s),
            Err(e) if e.kind() == NotFound => return Some(String::new()),
            // (a lock is let go in a moment, as in store::rename_retrying)
            Err(e) if cfg!(target_os = "windows") && wait > 0 && e.kind() != InvalidData => std::thread::sleep(std::time::Duration::from_millis(wait)),
            Err(_) => return None,
        }
    }
    None
}

/// `text` without Renviel's managed blocks (begin marker through end
/// marker), including the blank lines that separated a block from what came
/// before — otherwise every rewrite added another blank line. A table header
/// that isn't one of ours (`mcp_servers.*`, `permission`) ends a block too:
/// a CLI editing its config with toml_edit puts a table it adds BEFORE the
/// file's trailing comment — our end marker — and that table isn't ours to
/// drop; the end marker left alone after it is dropped. The bool: whether
/// the text held any of our blocks.
fn strip_managed_blocks(text: &str, blocks: &[(&str, &str)]) -> (String, bool) {
    let mut kept: Vec<&str> = Vec::new();
    let mut end: Option<&str> = None;
    let mut found = false;
    for (line, starts) in toml_lines(text) {
        let t = line.trim();
        if let Some(e) = end {
            if t == e {
                end = None;
                continue;
            }
            let foreign =
                starts && toml_header(t).is_some_and(|(path, _)| !matches!(path[0].as_str(), "mcp_servers" | "permission"));
            if !foreign {
                continue;
            }
            end = None;
            if kept.last().is_some_and(|l| !l.trim().is_empty()) {
                kept.push("\n");
            }
        }
        if let Some((_, e)) = blocks.iter().find(|(b, _)| t == *b) {
            while kept.last().is_some_and(|l| l.trim().is_empty()) {
                kept.pop();
            }
            end = Some(e);
            found = true;
            continue;
        }
        if blocks.iter().any(|(_, e)| t == *e) {
            found = true;
            continue;
        }
        kept.push(line);
    }
    let mut s = kept.concat();
    if !s.is_empty() && !s.ends_with('\n') {
        s.push('\n');
    }
    (s, found)
}

/// The lines of TOML `text`, each with its own ending, and whether a statement
/// starts there: a line inside a longer string or list is none, whatever it
/// looks like (`[profile]` in an env value over several lines).
fn toml_lines(text: &str) -> Vec<(&str, bool)> {
    let mut quote: Option<(u8, bool)> = None;
    let mut depth = 0usize;
    let mut out = Vec::new();
    for line in text.split_inclusive('\n') {
        let starts = quote.is_none() && depth == 0;
        out.push((line, starts));
        if starts && line.trim_start().starts_with('[') {
            continue;
        }
        let b = line.as_bytes();
        let mut i = 0;
        while i < b.len() {
            let c = b[i];
            let three = b[i..].starts_with(&[c; 3]);
            match quote {
                Some((b'"', _)) if c == b'\\' => i += 1,
                Some((q, true)) if c == q && three => {
                    // (up to two more belong to the string's text)
                    i += 2 + b[i + 3..].iter().take(2).take_while(|x| **x == q).count();
                    quote = None;
                }
                Some((q, false)) if c == q => quote = None,
                Some(_) => {}
                None => match c {
                    b'#' => break,
                    b'"' | b'\'' => {
                        quote = Some((c, three));
                        i += if three { 2 } else { 0 };
                    }
                    b'[' | b'{' => depth += 1,
                    b']' | b'}' => depth = depth.saturating_sub(1),
                    _ => {}
                },
            }
            i += 1;
        }
        // (a string of one line ends with it)
        quote = quote.filter(|(_, long)| *long);
    }
    out
}

/// A table header line's key path (`[a."b"]`, `[[a]]`, spaces and a
/// trailing comment allowed) and whether it's an array-of-tables header.
fn toml_header(line: &str) -> Option<(Vec<String>, bool)> {
    let h = line.strip_prefix('[')?;
    let array = h.starts_with('[');
    let (path, rest) = crate::catalog::toml_key(h.strip_prefix('[').unwrap_or(h))?;
    rest.starts_with(']').then_some((path, array))
}

/// Whether TOML `text` defines the key path `path` (`["permission"]`,
/// `["mcp_servers", "fs"]`) in any form: a header for it or below it
/// (`[mcp_servers.fs]`, `[ "mcp_servers" . "fs".env ]`, `[[…]]`), a plain or
/// dotted key under the current table (`fs = {…}` under `[mcp_servers]`,
/// `mcp_servers.fs.command = …` at the top), or a value for a parent
/// (`mcp_servers = {…}` closes that table — no header may add to it).
/// Line-based, so a multi-line string that merely looks like one counts
/// too — the safe side (a second table makes the file invalid TOML).
fn toml_defines_path(text: &str, path: &[&str]) -> bool {
    let starts = |a: &[String]| a.len() >= path.len() && a.iter().zip(path).all(|(x, y)| x == y);
    let parent = |a: &[String]| a.len() < path.len() && a.iter().zip(path).all(|(x, y)| x == y);
    let mut table: Vec<String> = Vec::new();
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            let Some((header, array)) = toml_header(line) else {
                continue;
            };
            if starts(&header) || (array && parent(&header)) {
                return true;
            }
            table = header;
        } else if let Some((key, rest)) = crate::catalog::toml_key(line) {
            let full: Vec<String> = table.iter().cloned().chain(key).collect();
            if rest.starts_with('=') && (starts(&full) || parent(&full)) {
                return true;
            }
        }
    }
    false
}

/// `[mcp_servers."<key>"]` tables (command, args, env) for `servers` — minus
/// any the user's own part of the file (`kept`) already defines: a second
/// table of one name makes the whole file invalid TOML (the CLI then fails
/// every turn), and theirs wins, like grok's `[permission]`. The same check
/// keeps our old tables from doubling when something else rewrote the file
/// without the markers. The block, and the keys it holds.
fn mcp_toml_block(kept: &str, servers: &[(String, &Value)]) -> (String, Vec<String>) {
    let q = |x: &str| format!("\"{}\"", toml_escape(x));
    let mut block = String::new();
    let mut written = Vec::new();
    for (key, s) in servers {
        if toml_defines_path(kept, &["mcp_servers", key.as_str()]) {
            continue;
        }
        block.push_str(&format!("[mcp_servers.{}]\n", q(key)));
        if let Some(c) = s.get("command").and_then(|c| c.as_str()) {
            block.push_str(&format!("command = {}\n", q(c)));
        }
        if let Some(a) = s.get("args").and_then(|a| a.as_array()) {
            let list: Vec<String> = a.iter().filter_map(|x| x.as_str()).map(q).collect();
            block.push_str(&format!("args = [{}]\n", list.join(", ")));
        }
        if let Some(env) = s.get("env").and_then(|e| e.as_object()) {
            let pairs: Vec<String> = env
                .iter()
                .map(|(k, v)| format!("{} = {}", q(k), q(v.as_str().unwrap_or(""))))
                .collect();
            block.push_str(&format!("env = {{ {} }}\n", pairs.join(", ")));
        }
        block.push('\n');
        written.push(key.clone());
    }
    (block, written)
}

/// `kept` (the user's part, byte for byte) with each non-empty managed block
/// appended in the given order — a fixed order: two blocks synced one after
/// the other used to move each other to the end, two rewrites per turn and a
/// growing file. Written only when that changes the file; a file that had
/// none of our blocks and gets none isn't touched. false = the write failed.
fn write_managed_toml(path: &Path, old: &str, kept: &str, had_blocks: bool, blocks: &[(&str, String, &str)]) -> bool {
    match managed_toml(kept, had_blocks, blocks) {
        Some(next) => next == old || write_file_atomic(path, &next).is_ok(),
        None => true,
    }
}

/// The text [`write_managed_toml`] writes, None when there is nothing to do
fn managed_toml(kept: &str, had_blocks: bool, blocks: &[(&str, String, &str)]) -> Option<String> {
    let blocks: Vec<_> = blocks.iter().filter(|(_, body, _)| !body.trim().is_empty()).collect();
    if blocks.is_empty() && !had_blocks {
        return None;
    }
    let mut next = kept.trim_end().to_string();
    for (begin, body, end) in blocks {
        if !next.is_empty() {
            next.push_str("\n\n");
        }
        next.push_str(begin);
        next.push('\n');
        next.push_str(body.trim_end());
        next.push('\n');
        next.push_str(end);
    }
    if !next.is_empty() {
        next.push('\n');
    }
    Some(next)
}

/// What Renviel last wrote into a Grok config: the server tables, each as a
/// hash ([`grok_table_hash`]: they can hold secrets), the approval list, and
/// every `MCPTool(…)` rule of those servers it wrote since the list is its own
/// (Grok can save an older copy of the file over a newer one).
#[derive(Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
struct GrokWritten {
    servers: BTreeMap<String, String>,
    allow: Vec<String>,
    #[serde(default)]
    rules: BTreeSet<String>,
}

/// [`GrokWritten`] of every Grok config, by the config's path
fn grok_written_file() -> PathBuf {
    crate::store::app_dir().join("grok-config.json")
}

static GROK_WRITTEN: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn grok_written_all() -> BTreeMap<String, GrokWritten> {
    std::fs::read_to_string(grok_written_file()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

/// Keeps what `text`, the Grok config `path` is about to hold, has of Renviel's.
/// `first`: a config without a record may get one that says nothing of it is
/// Renviel's. Only the caller that knows Settings' servers can tell
/// ([`grok_written_before`]); from another one it would settle too early.
fn remember_grok_written(path: &Path, text: &str, first: bool) {
    let block = |begin: &str, end: &str| managed_block_body(text, begin, end).and_then(|b| b.parse::<toml::Table>().ok());
    let servers: BTreeMap<String, String> = block(MCP_TOML_BEGIN, MCP_TOML_END)
        .and_then(|t| Some(t.get("mcp_servers")?.as_table()?.iter().filter_map(|(n, t)| Some((n.clone(), grok_table_hash(t.as_table()?)?))).collect()))
        .unwrap_or_default();
    let allow = block(GROK_PERM_BEGIN, GROK_PERM_END).and_then(|t| grok_allow_of(t.get("permission")?.as_table()?)).unwrap_or_default();
    let key = path.to_string_lossy().into_owned();
    let _one = GROK_WRITTEN.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = grok_written_all();
    let before = all.get(&key);
    // a list of the person's own (none of Renviel's here) starts anew
    let mut rules = before.filter(|_| !allow.is_empty()).map(|b| b.rules.clone()).unwrap_or_default();
    rules.retain(|r| grok_tools_rule(r) || servers.keys().any(|n| *r == format!("MCPTool({n}__*)")));
    rules.extend(allow.iter().filter(|r| r.starts_with("MCPTool(")).cloned());
    let now = GrokWritten { servers, allow, rules };
    if before == Some(&now) || (before.is_none() && !first && now == GrokWritten::default()) {
        return;
    }
    // (an account that is gone takes its record with it)
    all.retain(|p, _| Path::new(p).exists());
    all.insert(key, now);
    if let Ok(text) = serde_json::to_string(&all) {
        let _ = crate::store::create_private_dir(&crate::store::app_dir());
        let _ = write_file_atomic(&grok_written_file(), &text);
    }
}

/// Whether an approval rule is for Renviel's own tools
fn grok_tools_rule(rule: &str) -> bool {
    rule.strip_prefix("MCPTool(").and_then(|r| r.strip_prefix(crate::renviel_tools::SERVER)).is_some_and(|r| r.starts_with("__"))
}

/// What Renviel would have written, for a config it has no record of (one from
/// a build before 2026-12-25) whose approval list is Renviel's to the last
/// rule: the web tools, then servers of Settings and its own tools. A server's
/// table counts only with its rule there. Anything less is the person's.
fn grok_written_before(text: &str, servers: &[(String, &Value)]) -> GrokWritten {
    let rule = |n: &str| format!("MCPTool({n}__*)");
    let doc = text.parse::<toml::Table>().unwrap_or_default();
    let allow = doc.get("permission").and_then(|p| p.as_table()).and_then(grok_allow_of).unwrap_or_default();
    let known = |r: &String| grok_tools_rule(r) || servers.iter().any(|(n, _)| *r == rule(n));
    if allow.len() < 3 || allow[..2] != ["WebSearch", "WebFetch"] || !allow[2..].iter().all(known) {
        return GrokWritten::default();
    }
    let hash = |n: &String, s: &Value| {
        let t = mcp_toml_block("", &[(n.clone(), s)]).0.parse::<toml::Table>().ok()?;
        grok_table_hash(t.get("mcp_servers")?.as_table()?.get(n)?.as_table()?)
    };
    let servers = servers.iter().filter(|(n, _)| allow.contains(&rule(n))).filter_map(|(n, s)| Some((n.clone(), hash(n, s)?))).collect();
    GrokWritten { servers, allow, rules: BTreeSet::new() }
}

/// A server table as a hash of what it says, however it is written. None
/// when it holds a key Renviel never writes: that one is the person's.
/// `enabled` says nothing of whose it is: `grok mcp disable` puts it there,
/// and keeps the person's choice in a list of its own.
fn grok_table_hash(t: &toml::Table) -> Option<String> {
    use sha2::{Digest, Sha256};
    if t.iter().any(|(k, v)| !matches!(k.as_str(), "command" | "args" | "env") && !(k == "enabled" && v.is_bool())) {
        return None;
    }
    let env: BTreeMap<&String, &toml::Value> = t.get("env").and_then(|e| e.as_table()).into_iter().flatten().collect();
    let args = t.get("args").and_then(|a| a.as_array()).map(Vec::as_slice).unwrap_or_default();
    let said = serde_json::to_string(&(t.get("command"), args, env)).ok()?;
    Some(Sha256::digest(said.as_bytes()).iter().map(|b| format!("{b:02x}")).collect())
}

/// The rules of a `[permission]` that is an `allow` list and nothing more
fn grok_allow_of(p: &toml::Table) -> Option<Vec<String>> {
    let rules = p.get("allow").filter(|_| p.len() == 1)?.as_array()?;
    rules.iter().map(|r| r.as_str().map(str::to_string)).collect()
}

/// Grok's config text at `path`, with what is Renviel's in it between its
/// markers again. Grok rewrites the whole file without a comment (`grok mcp
/// add`, `grok plugin install`, or its own screen saving a model; both
/// generations, 2026-12-25), and an approval list left without markers would
/// read as the person's: no hold could take a rule out of it
/// ([`crate::renviel_tools::hold_grok_rule`]), and a server taken out of
/// Settings would stay for good. `servers` = the ones of Settings, where the
/// caller has them ([`grok_written_before`]).
fn read_grok_config(path: &Path, servers: &[(String, &Value)]) -> Option<String> {
    let old = read_config_text(path)?;
    let written = {
        let _one = GROK_WRITTEN.lock().unwrap_or_else(|e| e.into_inner());
        grok_written_all().remove(path.to_string_lossy().as_ref())
    };
    let written = written.unwrap_or_else(|| grok_written_before(&old, servers));
    let Some(marked) = mark_grok_blocks(&old, &written) else { return Some(old) };
    write_file_atomic(path, &marked).ok()?;
    Some(marked)
}

/// [`write_managed_toml`] for a Grok config: what Renviel wrote is
/// remembered, and a file Grok could read never becomes one it can't.
fn write_grok_config(path: &Path, old: &str, kept: &str, had_blocks: bool, blocks: &[(&str, String, &str)], first: bool) -> bool {
    let next = managed_toml(kept, had_blocks, blocks);
    let next = next.as_deref().unwrap_or(old);
    if next != old && next.parse::<toml::Table>().is_err() && old.parse::<toml::Table>().is_ok() {
        return false;
    }
    // (first, so that Grok saving the file right after finds it known)
    remember_grok_written(path, next, first);
    next == old || write_file_atomic(path, next).is_ok()
}

/// `text` with Renviel's own tables between their markers, None when nothing
/// needs it. Renviel's are the server tables and the approval list that say
/// what it last wrote there (`written`), never one that merely looks like
/// them, and the table of its tool server, by the variable its key is in.
/// Anything else is the person's and stays where it is, comments too. A list
/// the person went on with is theirs, less the rules Renviel wrote into it:
/// nothing would take those out for a hold any more.
fn mark_grok_blocks(text: &str, written: &GrokWritten) -> Option<String> {
    let ours = crate::renviel_tools::SERVER;
    let has = |marker: &str| text.lines().any(|l| l.trim() == marker);
    let doc = text.parse::<toml::Table>().ok()?;
    let table = |name: &str| doc.get("mcp_servers")?.as_table()?.get(name)?.as_table();
    let mut mine: Vec<(&str, &str, Vec<Vec<String>>)> = Vec::new();
    if !has(MCP_TOML_BEGIN) {
        let found = written.servers.iter().filter(|(n, h)| table(n).and_then(grok_table_hash).as_ref() == Some(*h));
        mine.push((MCP_TOML_BEGIN, MCP_TOML_END, found.map(|(n, _)| vec!["mcp_servers".into(), n.clone()]).collect()));
    }
    if !has(GROK_PERM_BEGIN) && !has(GROK_WEB_BEGIN) {
        let theirs = doc.get("permission").and_then(|p| p.as_table());
        let known = |r: &String| written.rules.contains(r);
        let all_ours = |a: &Vec<String>| !a.is_empty() && (*a == written.allow || (a.len() > 2 && a[..2] == ["WebSearch", "WebFetch"] && a[2..].iter().all(known)));
        if theirs.and_then(grok_allow_of).as_ref().is_some_and(all_ours) {
            mine.push((GROK_PERM_BEGIN, GROK_PERM_END, vec![vec!["permission".into()]]));
        } else if let Some(less) = theirs.and_then(|_| grok_list_less(text, &doc, &written.rules)) {
            return Some(mark_grok_blocks(&less, written).unwrap_or(less));
        }
    }
    if !has(TOOLS_TOML_BEGIN) && table(ours).and_then(|t| t.get("bearer_token_env_var")).and_then(|v| v.as_str()) == Some(crate::renviel_tools::TOKEN_ENV) {
        mine.push((TOOLS_TOML_BEGIN, TOOLS_TOML_END, vec![vec!["mcp_servers".into(), ours.into()]]));
    }
    // Each table with the lines under its header. A comment is the person's
    // (or a marker of ours that stands before the next table) and stays.
    let mut kept: Vec<&str> = Vec::new();
    let mut moved: Vec<Vec<&str>> = vec![Vec::new(); mine.len()];
    let mut to: Option<usize> = None;
    let mut waiting: Vec<&str> = Vec::new();
    for (line, starts) in toml_lines(text) {
        let t = line.trim();
        if let Some((path, _)) = toml_header(t).filter(|_| starts) {
            kept.append(&mut waiting);
            to = mine.iter().position(|(_, _, tables)| tables.iter().any(|t| path.starts_with(t)));
        }
        match to {
            None => kept.push(line),
            Some(_) if starts && (t.is_empty() || t.starts_with('#')) => waiting.push(line),
            Some(i) => {
                kept.extend(waiting.drain(..).filter(|l| !l.trim().is_empty()));
                moved[i].push(line);
            }
        }
    }
    kept.append(&mut waiting);
    if moved.iter().all(|m| m.is_empty()) {
        return None;
    }
    let mut next = kept.concat().trim_end().to_string();
    for ((begin, end, _), body) in mine.iter().zip(&moved).filter(|(_, b)| !b.is_empty()) {
        next.push_str(&format!("{}{begin}\n{}\n{end}", if next.is_empty() { "" } else { "\n\n" }, body.concat().trim_end()));
    }
    next.push('\n');
    // moved, never changed: the file must still say the same
    (next.parse::<toml::Table>().ok()? == doc).then_some(next)
}

/// `text` (`doc`, parsed) with `rules` out of its `[permission] allow`, None
/// when none is there
fn grok_list_less(text: &str, doc: &toml::Table, rules: &BTreeSet<String>) -> Option<String> {
    let mut less = doc.clone();
    let list = less.get_mut("permission")?.as_table_mut()?.get_mut("allow")?.as_array_mut()?;
    let before = list.len();
    list.retain(|r| !r.as_str().is_some_and(|r| rules.contains(r)));
    if list.len() == before {
        return None;
    }
    let line = format!("allow = {}\n", toml::Value::Array(list.clone()));
    let (mut inside, mut skipping) = (false, false);
    let mut out = String::new();
    for (l, starts) in toml_lines(text) {
        if starts {
            skipping = false;
            if let Some((path, _)) = toml_header(l.trim()) {
                inside = path == ["permission"];
            } else if inside && crate::catalog::toml_key(l).is_some_and(|(k, _)| k == ["allow"]) {
                skipping = true;
                out.push_str(&line);
            }
        }
        if !skipping {
            out.push_str(l);
        }
    }
    (out.parse::<toml::Table>().ok()? == less).then_some(out)
}

/// Renviel's managed blocks in grok's config.toml (Grok Build has no MCP or
/// approval flags):
///
/// - `[mcp_servers."<name>"]` tables for the configured servers;
/// - a `[permission] allow` list. grok's default Ask mode can't get an
///   approval answered in a headless turn — a web search ended the turn with
///   an empty error result (Windows, 2026-09-24), and MCP calls hit the same
///   gate. Pre-approve ONLY the read-only web tools and the MCP servers
///   written here with the documented compact rules (docs.x.ai/build/
///   settings/reference: `allow` = rule strings, `WebSearch` / `WebFetch`,
///   `MCPTool(<server>__*)`; tools are namespaced `<server>__<tool>`), less
///   those a project's own server would run under ([`grok_allow_list`]) — a
///   config key an older CLI simply ignores, unlike an unknown `--allow`
///   flag, which would break every turn. web_fetch itself stays off unless
///   the user enables it. Skipped when the user's own config defines
///   `permission` in any form (a second table makes the file invalid TOML) —
///   their rules decide then; a server table of theirs isn't approved either.
fn sync_grok_config(path: &Path, servers: &Value) {
    let list: Vec<(String, &Value)> = servers.as_object().into_iter().flatten().map(|(n, s)| (n.clone(), s)).collect();
    let Some(old) = read_grok_config(path, &list) else {
        return;
    };
    let (kept, had_blocks) = strip_managed_blocks(
        &old,
        &[(MCP_TOML_BEGIN, MCP_TOML_END), (GROK_PERM_BEGIN, GROK_PERM_END), (GROK_WEB_BEGIN, GROK_WEB_END)],
    );
    let (tables, written) = mcp_toml_block(&kept, &list);
    let mut blocks = vec![(MCP_TOML_BEGIN, tables, MCP_TOML_END)];
    if !toml_defines_path(&kept, &["permission"]) {
        // Renviel's own tools (renviel_tools.rs): approved only while their
        // server table is there, i.e. while an attended turn uses them
        // (`put_tools_entry` / `remove_tools_entry` switch the rules with the
        // table): standing ones would approve a project's own `renviel`
        // server, which overrides this file's in a folder grok trusts. Never
        // when the person's own part of the file names a server `renviel`
        let (user, tools_on) = strip_managed_blocks(&kept, &[(TOOLS_TOML_BEGIN, TOOLS_TOML_END)]);
        let tools = tools_on && !toml_defines_path(&user, &["mcp_servers", crate::renviel_tools::SERVER]);
        blocks.push((GROK_PERM_BEGIN, grok_allow_list(path, &written, tools), GROK_PERM_END));
    }
    write_grok_config(path, &old, &kept, had_blocks, &blocks, true);
}

/// Renviel's `[permission]` block for the account whose config is `path`: the
/// web tools, the configured `servers`, and one exact rule per tool of
/// Renviel's own (`tools`; grok 2 takes `MCPTool(renviel__*)` for a server
/// named `renviel__x` too). A server's rules stay out while a run on the
/// account works in a project whose own servers would run under them
/// ([`crate::renviel_tools::hold_grok_rule`]).
fn grok_allow_list(path: &Path, servers: &[String], tools: bool) -> String {
    let held = |name: &str| crate::renviel_tools::grok_rule_held(path, name);
    let mut allow = vec!["WebSearch".to_string(), "WebFetch".to_string()];
    allow.extend(servers.iter().filter(|n| !held(n)).map(|n| format!("MCPTool({n}__*)")));
    let ours = crate::renviel_tools::SERVER;
    if tools && !held(ours) {
        allow.extend(crate::renviel_tools::TOOL_NAMES.iter().map(|t| format!("MCPTool({ours}__{t})")));
    }
    let quoted: Vec<String> = allow.iter().map(|r| format!("\"{}\"", toml_escape(r))).collect();
    format!("[permission]\nallow = [{}]", quoted.join(", "))
}

/// The lines between a managed block's markers in `text`, None when the
/// block isn't there
fn managed_block_body(text: &str, begin: &str, end: &str) -> Option<String> {
    let mut lines = text.lines().skip_while(|l| l.trim() != begin);
    lines.next()?;
    Some(lines.take_while(|l| l.trim() != end).collect::<Vec<_>>().join("\n"))
}

/// Grok's config text with Renviel's tool server table (`table`, None = taken
/// out) and its approval rules switched to match, in one write. The rules go
/// only into Renviel's own approvals block (none: the person defines
/// `[permission]` themselves, and their rules decide).
fn write_grok_tools(path: &Path, old: &str, table: Option<String>) -> bool {
    let approves = managed_block_body(old, GROK_PERM_BEGIN, GROK_PERM_END).is_some();
    let (kept, had) = strip_managed_blocks(old, &[(GROK_PERM_BEGIN, GROK_PERM_END), (TOOLS_TOML_BEGIN, TOOLS_TOML_END)]);
    let mut blocks = Vec::new();
    if approves {
        // the servers Renviel wrote there, by their own block
        let servers: Vec<String> = managed_block_body(old, MCP_TOML_BEGIN, MCP_TOML_END)
            .and_then(|b| b.parse::<toml::Table>().ok())
            .and_then(|t| Some(t.get("mcp_servers")?.as_table()?.keys().cloned().collect()))
            .unwrap_or_default();
        blocks.push((GROK_PERM_BEGIN, grok_allow_list(path, &servers, table.is_some()), GROK_PERM_END));
    }
    if let Some(t) = table {
        blocks.push((TOOLS_TOML_BEGIN, t, TOOLS_TOML_END));
    }
    write_grok_config(path, old, &kept, had, &blocks, false)
}

/// Whether a server of the project `workdir` is in would stand in for
/// Renviel's own: such a turn gets none of the tools
/// ([`crate::grok_project`], which names the files)
pub(crate) fn grok_project_names_tools(workdir: &Path) -> bool {
    crate::grok_project::ProjectServers::read(workdir).meets(crate::renviel_tools::SERVER)
}

/// The account's grok config with Renviel's approval rules switched to match
/// [`crate::renviel_tools::grok_rule_held`] (a hold began or ended). The
/// caller holds the account's [`files_locks`].
pub(crate) fn refresh_grok_rules(home: &Path) {
    let path = home.join("config.toml");
    let Some(old) = read_grok_config(&path, &[]) else { return };
    // (its own lines alone: Grok puts a table it adds, `[marketplace]`, before
    // the end marker, and that one stays in the file as it is)
    let table = managed_block_body(&old, TOOLS_TOML_BEGIN, TOOLS_TOML_END).map(|b| {
        let foreign = |l: &&str| toml_header(l.trim()).is_some_and(|(path, _)| !path.starts_with(&["mcp_servers".into(), crate::renviel_tools::SERVER.into()]));
        b.lines().take_while(|l| !foreign(l)).collect::<Vec<_>>().join("\n")
    });
    write_grok_tools(&path, &old, table);
}

/// Grok's table for Renviel's own tool server, written for the turns that use
/// it and taken out after the last one (`put_tools_entry`)
const TOOLS_TOML_BEGIN: &str = "# >>> renviel agent tools (managed by Renviel — there only while a turn runs)";
const TOOLS_TOML_END: &str = "# <<< renviel agent tools";

/// The header value a CLI expands from the turn's environment: the token is
/// never written to the file (Pi's `${NAME}`)
fn tools_auth_header() -> String {
    format!("Bearer ${{{}}}", crate::renviel_tools::TOKEN_ENV)
}

/// The config file a CLI that reads MCP servers only from a file takes
/// Renviel's tool server from (renviel_tools.rs): Grok `$GROK_HOME/config.toml`, Pi
/// `$PI_CODING_AGENT_DIR/mcp.json`. None for the CLIs handed it per run.
pub(crate) fn tools_entry_path(provider: Provider, home: &Path) -> Option<PathBuf> {
    match provider {
        Provider::Grok => Some(home.join("config.toml")),
        Provider::Pi => Some(home.join("mcp.json")),
        _ => None,
    }
}

/// A JSON `mcpServers` entry that is Renviel's tool server (its header
/// names the turn's environment variable, never a token)
fn is_tools_entry(e: &Value) -> bool {
    e.get("headers").and_then(|h| h.get("Authorization")).and_then(Value::as_str) == Some(tools_auth_header().as_str())
}

/// Puts Renviel's tool server (`url`, the token from the turn's environment)
/// into the account's config file. false = not written: a server of the
/// person's own already has the name, or the file can't be read or written.
/// The caller holds the account's [`files_locks`].
pub(crate) fn put_tools_entry(provider: Provider, home: &Path, url: &str) -> bool {
    let Some(path) = tools_entry_path(provider, home) else { return false };
    match provider {
        Provider::Grok => {
            let Some(old) = read_grok_config(&path, &[]) else { return false };
            let (kept, _) = strip_managed_blocks(&old, &[(TOOLS_TOML_BEGIN, TOOLS_TOML_END)]);
            if toml_defines_path(&kept, &["mcp_servers", crate::renviel_tools::SERVER]) {
                return false;
            }
            let q = |x: &str| format!("\"{}\"", toml_escape(x));
            let table = format!(
                "[mcp_servers.{}]\nurl = {}\nbearer_token_env_var = {}",
                q(crate::renviel_tools::SERVER),
                q(url),
                q(crate::renviel_tools::TOKEN_ENV)
            );
            write_grok_tools(&path, &old, Some(table))
        }
        _ => {
            let Ok(obj) = read_json_object(&path) else { return false };
            let mut doc = Value::Object(obj.unwrap_or_default());
            let Some(list) = doc.as_object_mut().unwrap().entry("mcpServers").or_insert_with(|| json!({})).as_object_mut() else { return false };
            if list.get(crate::renviel_tools::SERVER).is_some_and(|e| !is_tools_entry(e)) {
                return false;
            }
            // `direct`: declared to the model like a built-in tool (pi's default,
            // `codemode`, reaches them only from its code tool)
            let entry = json!({"url": url, "headers": {"Authorization": tools_auth_header()}, "exposure": "direct"});
            list.insert(crate::renviel_tools::SERVER.into(), entry);
            let Ok(text) = serde_json::to_string_pretty(&doc) else { return false };
            std::fs::read_to_string(&path).ok().as_deref() == Some(text.as_str()) || write_file_atomic(&path, &text).is_ok()
        }
    }
}

/// Takes Renviel's tool server out of the account's config file again (the
/// person's own server of that name stays). The caller holds the account's
/// [`files_locks`].
pub(crate) fn remove_tools_entry(provider: Provider, home: &Path) {
    let Some(path) = tools_entry_path(provider, home) else { return };
    match provider {
        Provider::Grok => {
            let Some(old) = read_grok_config(&path, &[]) else { return };
            // (rules an earlier build left standing go too: the list is
            // written anew)
            write_grok_tools(&path, &old, None);
        }
        _ => {
            let Ok(Some(mut obj)) = read_json_object(&path) else { return };
            let Some(list) = obj.get_mut("mcpServers").and_then(Value::as_object_mut) else { return };
            if !list.get(crate::renviel_tools::SERVER).is_some_and(is_tools_entry) {
                return;
            }
            list.remove(crate::renviel_tools::SERVER);
            if let Ok(text) = serde_json::to_string_pretty(&Value::Object(obj)) {
                let _ = write_file_atomic(&path, &text);
            }
        }
    }
}

/// codex's servers as a managed block of `[mcp_servers."<name>"]` tables in
/// $CODEX_HOME/config.toml (`servers` = codex-side name → server). The names
/// written; None when the file was left alone (unreadable) or the write
/// failed — then no server may be named on the command line either.
pub(crate) fn sync_codex_config(path: &Path, servers: &[(String, &Value)]) -> Option<Vec<String>> {
    let old = read_config_text(path)?;
    let (kept, had_blocks) = strip_managed_blocks(&old, &[(MCP_TOML_BEGIN, MCP_TOML_END)]);
    let (tables, written) = mcp_toml_block(&kept, servers);
    write_managed_toml(path, &old, &kept, had_blocks, &[(MCP_TOML_BEGIN, tables, MCP_TOML_END)]).then_some(written)
}

/// The MCP server names a Codex `config.toml` text defines (`[mcp_servers.x]`,
/// `[mcp_servers.x.env]`, `[mcp_servers]` + `x = {…}` / `x.command = …`,
/// top-level `mcp_servers.x.command = …` and `mcp_servers = { x = {…} }`), in
/// order, once each, and the projects it trusts (`[projects."<path>"]` with
/// `trust_level = "trusted"`). A line scanner, not a TOML parser: multi-line
/// strings are skipped, what it can't read it leaves out.
pub(crate) fn codex_config_scan(text: &str) -> (Vec<String>, Vec<String>) {
    fn skip_ws(it: &mut std::iter::Peekable<std::str::Chars>) {
        while it.peek().is_some_and(|c| *c == ' ' || *c == '\t') {
            it.next();
        }
    }
    // one key segment: bare, "basic" or 'literal'
    fn segment(it: &mut std::iter::Peekable<std::str::Chars>) -> Option<String> {
        skip_ws(it);
        let mut seg = String::new();
        match it.peek().copied()? {
            q @ ('"' | '\'') => {
                it.next();
                loop {
                    match it.next()? {
                        c if c == q => break,
                        '\\' if q == '"' => seg.push(it.next()?),
                        c => seg.push(c),
                    }
                }
            }
            _ => {
                while let Some(c) = it.peek().copied() {
                    if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                        seg.push(c);
                        it.next();
                    } else {
                        break;
                    }
                }
                if seg.is_empty() {
                    return None;
                }
            }
        }
        skip_ws(it);
        Some(seg)
    }
    // a dotted key up to `stop` ('=' or ']'): the path and the rest after `stop`
    fn key_path(s: &str, stop: char) -> Option<(Vec<String>, String)> {
        let mut it = s.chars().peekable();
        let mut out = vec![segment(&mut it)?];
        loop {
            match it.next()? {
                '.' => out.push(segment(&mut it)?),
                c if c == stop => return Some((out, it.collect())),
                _ => return None,
            }
        }
    }
    // the top-level keys of an inline table `{ a = {…}, "b" = … }`
    fn inline_keys(v: &str) -> Vec<String> {
        let Some(body) = v.trim_start().strip_prefix('{') else { return Vec::new() };
        let mut keys = Vec::new();
        let (mut depth, mut quote, mut at_key) = (0i32, None::<char>, true);
        let mut cur = String::new();
        for c in body.chars() {
            if let Some(q) = quote {
                if c == q {
                    quote = None;
                }
                if at_key {
                    cur.push(c);
                }
                continue;
            }
            match c {
                '"' | '\'' => {
                    quote = Some(c);
                    if at_key {
                        cur.push(c);
                    }
                }
                '=' if depth == 0 && at_key => {
                    if let Some((k, _)) = key_path(&format!("{cur}="), '=') {
                        keys.push(k[0].clone());
                    }
                    at_key = false;
                    cur.clear();
                }
                '{' | '[' => depth += 1,
                '}' | ']' if depth > 0 => depth -= 1,
                '}' => break,
                ',' if depth == 0 => at_key = true,
                _ if at_key => cur.push(c),
                _ => {}
            }
        }
        keys
    }
    let (mut table, mut names, mut trusted) = (Vec::<String>::new(), Vec::<String>::new(), Vec::<String>::new());
    let mut in_string: Option<&str> = None;
    for raw in text.lines() {
        let line = raw.trim();
        if let Some(q) = in_string {
            if line.contains(q) {
                in_string = None;
            }
            continue;
        }
        if line.is_empty() || line.starts_with('#') || line.starts_with("[[") {
            if line.starts_with("[[") {
                table = Vec::new();
            }
            continue;
        }
        let path = if let Some(rest) = line.strip_prefix('[') {
            table = key_path(rest, ']').map(|(k, _)| k).unwrap_or_default();
            table.clone()
        } else {
            let Some((key, value)) = key_path(line, '=') else { continue };
            let value = value.trim();
            // a multi-line string: its lines are not keys
            for q in ["\"\"\"", "\'\'\'"] {
                if value.starts_with(q) && !value[3..].contains(q) {
                    in_string = Some(q);
                }
            }
            let full: Vec<String> = table.iter().cloned().chain(key).collect();
            if full.len() == 3 && full[0] == "projects" && full[2] == "trust_level" && value.trim_matches(|c| c == '"' || c == '\'') == "trusted" {
                trusted.push(full[1].clone());
            }
            if full == ["mcp_servers"] {
                for n in inline_keys(value) {
                    if !names.contains(&n) {
                        names.push(n);
                    }
                }
            }
            full
        };
        if path.len() >= 2 && path[0] == "mcp_servers" && !names.contains(&path[1]) {
            names.push(path[1].clone());
        }
    }
    (names, trusted)
}

/// [`codex_config_scan`]'s server names
pub(crate) fn codex_config_server_names(text: &str) -> Vec<String> {
    codex_config_scan(text).0
}

/// The `-c` overrides that keep every MCP server out of a Codex run
/// ([`McpApproval::Off`]): `mcp_servers.<name>.enabled=false` for each server
/// `$CODEX_HOME/config.toml` names, and the `.codex/config.toml` of the run's
/// folder and its parents up to the repository's top when that config trusts
/// the project (codex reads a project's config only then). `-c
/// mcp_servers={}` would not do: codex merges it with the file's tables
/// (measured on 0.172.0). A name codex can't take as a bare `-c` key segment
/// (it splits keys on '.') is not one codex starts either (its server names
/// are `[A-Za-z0-9_-]`): left out. Overriding a name codex didn't load makes
/// an incomplete entry and fails the run, which is why only read config counts.
/// `dir` is the project Codex's config names, or inside it. On Windows Codex
/// writes the path in lower case, and the disk doesn't tell the cases apart.
fn in_codex_project(dir: &Path, project: &str) -> bool {
    if cfg!(target_os = "windows") {
        let low = |p: &Path| PathBuf::from(crate::plain_path(p).to_string_lossy().to_lowercase());
        return low(dir).starts_with(low(Path::new(project)));
    }
    dir.starts_with(project)
}

pub(crate) fn codex_mcp_off_args(home: &Path, workdir: Option<&Path>) -> Vec<String> {
    let (mut names, trusted) = std::fs::read_to_string(home.join("config.toml")).map(|t| codex_config_scan(&t)).unwrap_or_default();
    if let Some(dir) = workdir {
        let stop = dirs::home_dir();
        let is_trusted = |d: &Path| trusted.iter().any(|t| in_codex_project(d, t));
        for d in dir.ancestors() {
            if stop.as_deref() == Some(d) {
                break;
            }
            if is_trusted(d) {
                if let Ok(text) = std::fs::read_to_string(d.join(".codex").join("config.toml")) {
                    for n in codex_config_server_names(&text) {
                        if !names.contains(&n) {
                            names.push(n);
                        }
                    }
                }
            }
            if d.join(".git").exists() {
                break;
            }
        }
    }
    names
        .into_iter()
        .filter(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
        .map(|n| format!("mcp_servers.{n}.enabled=false"))
        .collect()
}

/// The MCP servers an OpenCode run would load: the `mcp` keys of the
/// profile's `opencode.json` (Renviel's and the account's own) and of the
/// folder's `opencode.json` / `opencode.jsonc` (project config, read unless
/// folder trust switched it off).
fn opencode_config_server_names(profile_file: &Path, workdir: Option<&Path>) -> Vec<String> {
    let mut files = vec![profile_file.to_path_buf()];
    if let Some(d) = workdir {
        files.push(d.join("opencode.json"));
        files.push(d.join("opencode.jsonc"));
    }
    files
        .iter()
        .filter_map(|f| std::fs::read_to_string(f).ok())
        .filter_map(|t| serde_json::from_str::<Value>(&t).ok())
        .flat_map(|v| v.get("mcp").and_then(Value::as_object).map(|o| o.keys().cloned().collect::<Vec<_>>()).unwrap_or_default())
        .collect()
}

/// The servers Copilot's own `$COPILOT_HOME/mcp-config.json` adds to every
/// run (`copilot mcp add`): an [`McpApproval::Off`] run disables each by name.
fn copilot_config_server_names(home: &Path) -> Vec<String> {
    std::fs::read_to_string(home.join("mcp-config.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v.get("mcpServers").and_then(|m| m.as_object()).map(|o| o.keys().cloned().collect()))
        .unwrap_or_default()
}

/// Wire user-defined MCP servers into the provider's launch — a config-file
/// flag where the CLI offers one (claude/copilot), the config file the
/// CLI reads on its own for the rest. Server env (tokens) never goes on the
/// command line, which every local account can read.
///
/// Headless turns can't answer an approval prompt, so outside read-only /
/// plan modes the servers' tools are pre-approved (claude --allowedTools,
/// codex default_tools_approval_mode, grok `MCPTool` allow rules); read-only turns (every
/// `is_read_only_perm` option, incl. second opinions) keep the CLI's gate.
/// A turn the runner marks [`McpApproval::Withheld`] keeps the gate too, on
/// the CLIs where the pre-approval is a per-run flag (Claude, Codex).
fn apply_mcp(cmd: &mut Command, profile: &Profile, home: &Path, settings: &Settings, mcp: McpApproval, workdir: Option<&Path>) {
    // servers limited to other accounts never reach this one (and leave its
    // files on the next sync, like a removed server)
    let scoped;
    let settings = if settings.mcp_servers.iter().all(|s| s.applies_to(&profile.id)) {
        settings
    } else {
        scoped = Settings {
            mcp_servers: settings.mcp_servers.iter().filter(|s| s.applies_to(&profile.id)).cloned().collect(),
            ..settings.clone()
        };
        &scoped
    };
    // an empty list still runs through the config-file providers so servers
    // removed in Settings don't linger in files the CLI reads on its own
    let doc = mcp_servers_json(settings).unwrap_or_else(|| json!({ "mcpServers": {} }));
    let servers = doc.get("mcpServers").cloned().unwrap_or(json!({}));
    let none = servers.as_object().is_none_or(|o| o.is_empty());
    let perm = settings.permission(profile.provider);
    // "gated" = a run that must not get its MCP tools pre-approved: the
    // read-only modes, and the two "ask me first" modes (Claude Ask, Codex
    // Supervised) — an approved server would let text the agent read call
    // e.g. a GitHub or Slack server with the person's token without a card.
    // Claude Ask shows `kind: tool` cards for them; a Supervised Codex turn
    // declines the request (its tools stay unusable there, by design).
    let read_only = profile.provider.is_read_only_perm(perm)
        || (profile.provider == Provider::Claude && perm == "default")
        || (profile.provider == Provider::Codex && perm == "supervised");
    // Where the pre-approval is a per-run FLAG (Claude, Codex) a
    // withheld turn simply doesn't get it — the shell and the edit tools of
    // the run are untouched, which is why this is not folded into `read_only`
    // (OpenCode turns `read_only` into a shell / edit deny list).
    // A server's tool call then reaches the CLI's gate: a card where Renviel's
    // approval endpoint is attached, a refusal where nobody can answer.
    let preapprove = !read_only && mcp == McpApproval::PerMode;
    // no server at all (see `McpApproval::Off`): the files still follow
    // Settings below, the run just isn't wired to them
    let off = mcp == McpApproval::Off;
    if off {
        match profile.provider {
            Provider::Claude => {
                let given = cmd.as_std().get_args().any(|a| a == "--strict-mcp-config");
                if !given {
                    cmd.arg("--strict-mcp-config");
                }
            }
            Provider::Copilot => {
                cmd.arg("--disable-builtin-mcps");
                for name in copilot_config_server_names(home) {
                    cmd.arg("--disable-mcp-server").arg(name);
                }
            }
            _ => {}
        }
    }
    match profile.provider {
        Provider::Codex => {
            // `[mcp_servers.<name>]` tables in a managed block of the
            // profile's config.toml (0600), not `-c` overrides: argv is
            // readable by every local account (`ps`), and command, args and
            // env carry the servers' tokens. Only the approval — no secret,
            // and the one mode-dependent part — rides on the command line,
            // so every turn on the profile agrees on the file.
            // Two names codex folds into one (`a.b`, `a_b`) get a suffix.
            let mut used = std::collections::HashSet::new();
            let list: Vec<(String, &Value)> = servers
                .as_object()
                .into_iter()
                .flatten()
                .map(|(name, s)| {
                    let base = mcp_tool_name(name);
                    let mut name = base.clone();
                    let mut n = 2;
                    while !used.insert(name.clone()) {
                        name = format!("{base}_{n}");
                        n += 1;
                    }
                    (name, s)
                })
                .collect();
            let written = sync_codex_config(&home.join("config.toml"), &list).unwrap_or_default();
            // `codex exec` turns an MCP call into an approval request it
            // can't show — approve the servers' tools up front. Only the
            // ones in our block: an approval for a name the file lacks is
            // an incomplete server entry, and codex rejects the config.
            if off {
                for arg in codex_mcp_off_args(home, workdir) {
                    cmd.arg("-c").arg(arg);
                }
            } else if preapprove {
                for name in written {
                    cmd.arg("-c")
                        .arg(format!("mcp_servers.{name}.default_tools_approval_mode=\"approve\""));
                }
            }
        }
        Provider::Claude | Provider::Copilot if off => {}
        Provider::Claude if !none => {
            if let Some(p) = write_json_file(home, "renviel-mcp.json", &doc) {
                cmd.arg("--mcp-config").arg(p);
            }
            // only bypassPermissions/auto run MCP tools unprompted; -p can't
            // prompt, so allow each configured server explicitly — by the
            // name Claude Code puts in its tool ids. NOT while a person is
            // there to answer (Ask, and Accept edits with Renviel's approval
            // endpoint attached: each call is a `kind: tool` card, "Allow for
            // this session" arms the server's tools) and not for a run fed by
            // other people's text (the call is refused: see `McpApproval`)
            if preapprove {
                let allow: Vec<String> = servers
                    .as_object()
                    .into_iter()
                    .flatten()
                    .map(|(n, _)| format!("mcp__{}", mcp_tool_name(n)))
                    .collect();
                cmd.arg("--allowedTools").arg(allow.join(","));
            }
        }
        Provider::Copilot if !none => {
            // copilot treats the value as inline JSON unless it starts with
            // '@' (then it's a file path) — a bare path failed every turn
            if let Some(p) = write_json_file(home, "renviel-mcp.json", &doc) {
                cmd.arg("--additional-mcp-config")
                    .arg(format!("@{}", p.display()));
            }
        }
        // flag-based with nothing configured: no flag, and no file left
        // behind holding the removed servers' env secrets (tokens, keys)
        Provider::Claude | Provider::Copilot => {
            for f in ["renviel-mcp.json", "renviel-mcp-readonly.json"] {
                let _ = std::fs::remove_file(home.join(f));
            }
        }
        Provider::OpenCode => {
            let oc: serde_json::Map<String, Value> = servers
                .as_object()
                .map(|o| {
                    o.iter()
                        .map(|(n, s)| {
                            let mut argv = vec![s
                                .get("command")
                                .and_then(|c| c.as_str())
                                .unwrap_or("")
                                .to_string()];
                            if let Some(a) = s.get("args").and_then(|a| a.as_array()) {
                                argv.extend(a.iter().filter_map(|x| {
                                    x.as_str().map(String::from)
                                }));
                            }
                            let mut e = json!({
                                "type": "local",
                                "command": argv,
                                "enabled": true,
                            });
                            if let Some(env) = s.get("env") {
                                e["environment"] = env.clone();
                            }
                            (n.clone(), e)
                        })
                        .collect()
                })
                .unwrap_or_default();
            let path = home.join("opencode").join("opencode.json");
            if !none || json_has_key(&path, "mcp") {
                merge_json_key(&path, "mcp", Value::Object(oc));
            }
            // the servers' config is one file for every mode of the profile,
            // so a read-only run (which now has no web either) shuts each
            // server's tools through its permission instead; an Off run shuts
            // every server the file names, the account's own too
            let mut names: Vec<String> = servers.as_object().into_iter().flat_map(|o| o.keys().cloned()).collect();
            if off {
                names.extend(opencode_config_server_names(&path, workdir));
            }
            if (read_only || off) && !names.is_empty() {
                let mut deny: serde_json::Map<String, Value> =
                    if read_only { serde_json::from_str(OPENCODE_FAMILY_READ_ONLY).unwrap_or_default() } else { Default::default() };
                for n in names {
                    deny.insert(format!("{}_*", mcp_tool_name(&n)), json!("deny"));
                }
                cmd.env("OPENCODE_PERMISSION", Value::Object(deny).to_string());
            }
        }
        // $GROK_HOME/config.toml [mcp_servers.<name>] tables + approvals
        Provider::Grok => sync_grok_config(&home.join("config.toml"), &servers),
        // `$PI_CODING_AGENT_DIR/mcp.json` (`mcpServers`, the format Claude Code's is): only the
        // servers Renviel added change, the account's own (`pi mcp add`, Radius's sign-in) stay
        // (pi.rs sync_mcp). Read-only turns run with `--no-mcp`
        Provider::Pi => crate::pi::sync_mcp(home, &servers),
        // the servers travel in the session request itself (`session/new` /
        // `session/resume` `mcpServers`, antigravity.rs): no file holds them
        Provider::Antigravity => {}
    }
    // Renviel's own tool server left in an isolated home by a turn that never
    // took it out (the app quit or crashed mid-turn): gone once no turn uses it
    if profile.home_dir.is_some() {
        if let Some(path) = tools_entry_path(profile.provider, home) {
            if !crate::renviel_tools::entry_in_use(&path) {
                remove_tools_entry(profile.provider, home);
            }
        }
    }
}

/// Bring one profile's MCP config files in line with Settings right away —
/// run for every profile when the server list changes, so a removed server's
/// env secrets don't wait for a turn that profile may never run. The flags
/// apply_mcp adds go to a throwaway command. Callers hold [`files_locks`].
pub fn sync_mcp_files(profile: &Profile, settings: &Settings) {
    let home = profile_home(profile);
    let mut scratch = Command::new("renviel-mcp-sync");
    apply_mcp(&mut scratch, profile, &home, settings, McpApproval::PerMode, None);
    // an isolated home is ours alone — clear what a crash mid-write left
    if profile.home_dir.is_some() {
        for dir in [
            home.clone(),
            home.join("opencode"),
            home.join(".kiro").join("settings"),
            home.join("amp"),
        ] {
            sweep_stale_temps(&dir);
        }
    }
}

/// Serializes the MCP config writes of a turn being built with the removal
/// sweep: a turn reads the CURRENT server list and writes its files under
/// this lock, and the sweep (which runs after every save) takes it too — so
/// whichever writes last used the latest list, and a turn can never put a
/// removed server's secrets back after the sweep cleaned them up.
///
/// Never take it alone around an account's files: use [`files_locks`], which
/// takes the account's own lock FIRST. Holding this one while waiting for an
/// account's lock would stall every other account behind a plugin install.
pub fn mcp_files_lock() -> std::sync::MutexGuard<'static, ()> {
    static FILES: std::sync::Mutex<()> = std::sync::Mutex::new(());
    FILES.lock().unwrap_or_else(|e| e.into_inner())
}

/// One account's own config files (its config.toml, settings.json, MCP files):
/// held by whatever rewrites them. A plugin install or removal (plugins.rs)
/// holds ONLY this one, for minutes at a time (its CLI clones and fetches),
/// so it holds up turns and syncs of that same account and nobody else's.
///
/// Lock order, which is what keeps it deadlock-free:
///   1. the account's lock (this one),
///   2. then [`mcp_files_lock`], held briefly.
///
/// Nobody holds two accounts' locks at once (`sync_all_mcp_files` takes them
/// one after another), plugins never take the global lock, and nobody waits
/// for an account's lock while holding the global one — so a turn waiting
/// behind a plugin run on its account never blocks another account's turn.
/// The mutexes live for the app's run (one small one per account id).
pub fn account_files_lock(profile_id: &str) -> std::sync::MutexGuard<'static, ()> {
    account_mutex(profile_id).lock().unwrap_or_else(|e| e.into_inner())
}

fn account_mutex(profile_id: &str) -> &'static std::sync::Mutex<()> {
    static ACCOUNTS: std::sync::Mutex<Option<std::collections::HashMap<String, &'static std::sync::Mutex<()>>>> = std::sync::Mutex::new(None);
    let mut map = ACCOUNTS.lock().unwrap_or_else(|e| e.into_inner());
    map.get_or_insert_with(std::collections::HashMap::new)
        .entry(profile_id.to_string())
        .or_insert_with(|| Box::leak(Box::new(std::sync::Mutex::new(()))))
}

/// [`account_files_lock`], given up when `stop` says so (a turn stopped
/// while a plugin run held its account for minutes: its CLI must not start
/// once the plugin is done). None = stopped.
pub fn account_files_lock_unless(profile_id: &str, stop: impl Fn() -> bool) -> Option<std::sync::MutexGuard<'static, ()>> {
    let m = account_mutex(profile_id);
    loop {
        match m.try_lock() {
            Ok(g) => return Some(g),
            Err(std::sync::TryLockError::Poisoned(e)) => return Some(e.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => {}
        }
        if stop() {
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Both locks an account's file writes need, taken in the one order (see
/// [`account_files_lock`]). Fields drop in order: the global one goes first.
pub struct FilesLocks {
    _global: std::sync::MutexGuard<'static, ()>,
    _account: std::sync::MutexGuard<'static, ()>,
}

/// The account's lock (waiting for a plugin run on it), then the global one.
pub fn files_locks(profile_id: &str) -> FilesLocks {
    let account = account_files_lock(profile_id);
    FilesLocks { _global: mcp_files_lock(), _account: account }
}

/// [`files_locks`] unless a plugin run (or anything else) holds the account:
/// a sweep over every account does the free ones first.
pub fn try_files_locks(profile_id: &str) -> Option<FilesLocks> {
    let account = match account_mutex(profile_id).try_lock() {
        Ok(g) => g,
        Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => return None,
    };
    Some(FilesLocks { _global: mcp_files_lock(), _account: account })
}

/// Parse one stdout JSONL line into normalized events (usually 0 or 1 —
/// claude's `result` line carries both context usage and Done).
pub fn parse_event(provider: Provider, line: &str) -> Vec<StreamEvent> {
    let Some(v) = serde_json::from_str::<Value>(line).ok() else {
        return Vec::new();
    };
    // amp's is Claude Code's shape with its own tool names and no message ids (src/amp.rs)
    if provider == Provider::Pi {
        return crate::pi::parse(&v);
    }
    // OpenCode's fill goes first, as Claude's does (`claude_usage`): a
    // `step_finish` that also names a window yields a Context, and the
    // runner reads that with the fill it already has (`fill.unwrap_or`)
    let mut out: Vec<StreamEvent> = opencode_fill(provider, &v).into_iter().collect();
    out.extend(parse_value(provider, &v));
    out.extend(request_usage(provider, &v));
    out.extend(reported_cost(provider, &v));
    out
}

/// How full OpenCode's context is after one model step: `step_finish`
/// `part.tokens` input (without the cache) + cache reads/writes + output =
/// what the next step re-sends, like [`claude_fill`]. opencode 1.18.31 names
/// no window there, so no Context event comes of it; the runner keeps the
/// latest as the turn's `TurnMeta::context` (a side question's fork size).
fn opencode_fill(provider: Provider, v: &Value) -> Option<StreamEvent> {
    if provider != Provider::OpenCode || v.get("type").and_then(|t| t.as_str()) != Some("step_finish") {
        return None;
    }
    let t = v.pointer("/part/tokens")?;
    let n = |o: &Value, k: &str| o.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
    let cache = t.get("cache").map_or(0, |c| n(c, "read") + n(c, "write"));
    let used = n(t, "input") + cache + n(t, "output");
    (used > 0).then_some(StreamEvent::ContextFill { used })
}

/// The money one line reports (StreamEvent::Cost), only where the CLI's own
/// output was captured and measured (2026-10-10, fake APIs, no account):
/// - claude 2.1.289 `result.total_cost_usd`: the session's RUNNING total. A
///   `--resume`d process restores it from the transcript's `cost-state`
///   record (a `--fork-session` carries it to the new id), subagent requests
///   are in it, a result that failed repeats the total it started with, and
///   a stopped turn prints no result at all. `modelUsage.<m>.costBasis` is
///   "list" for a model the CLI holds a price for and "unknown" for one it
///   priced with a guess; entries restored from earlier turns have none.
/// - opencode 1.18.31 `step_finish.part.cost`: that model step's own cost,
///   from the rates of its catalog (`models --verbose` `cost`). It is 0 for a
///   model the catalog holds no rate for (a free model, a plan, a custom
///   provider all look the same), so a zero says nothing and is dropped.
fn reported_cost(provider: Provider, v: &Value) -> Option<StreamEvent> {
    match (provider, v.get("type").and_then(|t| t.as_str())?) {
        (Provider::Claude, "result") => {
            let usd = v.get("total_cost_usd")?.as_f64()?;
            let mut bases = v.get("modelUsage").and_then(|m| m.as_object()).into_iter().flat_map(|m| m.values()).filter_map(|u| u.get("costBasis")?.as_str()).peekable();
            let listed = bases.peek().is_some() && bases.all(|b| b == "list");
            Some(StreamEvent::Cost { id: None, usd, running: true, listed })
        }
        (Provider::OpenCode, "step_finish") => {
            let part = v.get("part")?;
            let usd = part.get("cost")?.as_f64().filter(|c| *c > 0.0 && c.is_finite())?;
            Some(StreamEvent::Cost { id: part.get("id").and_then(|i| i.as_str()).map(String::from), usd, running: false, listed: true })
        }
        _ => None,
    }
}

/// Claude-shaped usage keys that make up a request's input (what
/// `read_rollout_usage` counts: fresh input + cache reads + cache writes)
const CLAUDE_IN: [&str; 3] = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"];

/// The token usage one line reports (StreamEvent::Usage), counted like
/// `read_rollout_usage` counts a turn: input = fresh input + cache reads +
/// cache writes, output = output tokens (reasoning included). Subagent
/// requests (claude sidechain lines) and API-error lines don't count.
fn request_usage(provider: Provider, v: &Value) -> Option<StreamEvent> {
    let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
    let n = |u: &Value, keys: &[&str]| -> u64 { keys.iter().filter_map(|k| u.get(*k).and_then(|x| x.as_u64())).sum() };
    let id_of = |x: Option<&Value>| x.and_then(|i| i.as_str()).map(String::from);
    let main_thread = v.get("parent_tool_use_id").is_none_or(|p| p.is_null());
    let ev = match (provider, ty) {
        // codex exec: turn.completed {usage:{input_tokens (cached incl.),
        // cached_input_tokens, output_tokens}} — the turn's totals
        (Provider::Codex, "turn.completed") => {
            let u = v.get("usage")?;
            StreamEvent::Usage {
                id: None,
                input: n(u, &["input_tokens"]),
                output: n(u, &["output_tokens"]),
                cached: n(u, &["cached_input_tokens"]),
                turn: true,
            }
        }
        // Claude-shaped assistant lines: each carries its request's usage
        // (repeated per content block — the message id dedupes)
        (_, "assistant") if main_thread && !claude_api_error(v) => {
            let m = v.get("message")?;
            if m.get("model").and_then(|x| x.as_str()) == Some("<synthetic>") {
                return None;
            }
            let u = m.get("usage")?;
            StreamEvent::Usage {
                id: id_of(m.get("id")).or_else(|| id_of(v.get("requestId"))),
                input: n(u, &CLAUDE_IN),
                output: n(u, &["output_tokens"]),
                cached: n(u, &["cache_read_input_tokens"]),
                turn: false,
            }
        }
        // claude --include-partial-messages: message_start opens a request
        // (id + input), message_delta updates its output as it streams
        (Provider::Claude, "stream_event") if main_thread => {
            let e = v.get("event")?;
            match e.get("type").and_then(|t| t.as_str())? {
                "message_start" => {
                    let m = e.get("message")?;
                    let u = m.get("usage")?;
                    StreamEvent::Usage {
                        id: id_of(m.get("id")),
                        input: n(u, &CLAUDE_IN),
                        output: n(u, &["output_tokens"]),
                        cached: n(u, &["cache_read_input_tokens"]),
                        turn: false,
                    }
                }
                "message_delta" => {
                    let u = e.get("usage")?;
                    StreamEvent::Usage {
                        id: None,
                        input: n(u, &CLAUDE_IN),
                        output: n(u, &["output_tokens"]),
                        cached: n(u, &["cache_read_input_tokens"]),
                        turn: false,
                    }
                }
                _ => return None,
            }
        }
        // opencode step_finish: part.tokens {input, output, reasoning,
        // cache:{read, write}} per model step
        (Provider::OpenCode, "step_finish") => {
            let part = v.get("part")?;
            let t = part.get("tokens")?;
            let cache = t.get("cache").map_or(0, |c| n(c, &["read", "write"]));
            StreamEvent::Usage {
                id: id_of(part.get("id")),
                input: n(t, &["input"]) + cache,
                output: n(t, &["output", "reasoning"]),
                cached: t.get("cache").map_or(0, |c| n(c, &["read"])),
                turn: false,
            }
        }
        // a Claude-shaped `result` of a fork without per-request usage lines:
        // the turn's totals (the runner prefers the requests' sum)
        (Provider::Grok, "result") => {
            let u = v.get("usage")?;
            StreamEvent::Usage {
                id: None,
                input: n(u, &CLAUDE_IN) + n(u, &["inputTokens", "cacheReadTokens", "cacheWriteTokens"]),
                output: n(u, &["output_tokens", "outputTokens"]),
                cached: n(u, &["cache_read_input_tokens", "cacheReadTokens"]),
                turn: true,
            }
        }
        _ => return None,
    };
    match ev {
        StreamEvent::Usage { input: 0, output: 0, .. } => None,
        ev => Some(ev),
    }
}

fn parse_value(provider: Provider, v: &Value) -> Vec<StreamEvent> {
    match provider {
        Provider::Codex => codex_exec_tool(v).unwrap_or_else(|| parse_codex(v).into_iter().collect()),
        // claude --include-partial-messages: token deltas ride in
        // `stream_event`s (Anthropic API stream events); the full message
        // still follows and the runner drops its duplicate text (Grok's
        // flag of the same name prints the same lines: live_text.rs)
        // a subagent's own words aren't the answer
        Provider::Grok if v.get("type").and_then(|t| t.as_str()) == Some("stream_event") && v.get("parent_tool_use_id").is_some_and(|p| !p.is_null()) => Vec::new(),
        Provider::Claude | Provider::Grok if v.get("type").and_then(|t| t.as_str()) == Some("stream_event") => {
            let d = &v["event"]["delta"];
            match (v.pointer("/event/type").and_then(|t| t.as_str()), d.get("type").and_then(|t| t.as_str())) {
                (Some("content_block_delta"), Some("text_delta")) => d
                    .get("text")
                    .and_then(|t| t.as_str())
                    .filter(|t| !t.is_empty())
                    .map(|t| vec![StreamEvent::TextDelta { text: t.to_string() }])
                    .unwrap_or_default(),
                (Some("content_block_delta"), Some("thinking_delta")) => d
                    .get("thinking")
                    .and_then(|t| t.as_str())
                    .filter(|t| !t.is_empty())
                    .map(|t| vec![StreamEvent::ReasoningDelta { text: t.to_string() }])
                    .unwrap_or_default(),
                // a citation of the answer (the API's citations_delta; claude
                // 2.1.289 drops `citations` from the whole message it prints
                // after, so this is the only place it shows): the answer's
                // source, `id` "" = the answer itself, not a tool call
                (Some("content_block_delta"), Some("citations_delta"))
                    if v.get("parent_tool_use_id").is_none_or(|p| p.is_null()) =>
                {
                    cited_source(d.get("citation")).map(|s| vec![StreamEvent::Sources { id: String::new(), items: vec![s] }]).unwrap_or_default()
                }
                _ => Vec::new(),
            }
        }
        Provider::Claude => {
            let mut out = claude_usage(v);
            out.extend(parse_claude(v));
            out
        }
        // shared defensive parser for JSONL-streaming CLIs whose event
        // schemas aren't stable across versions (opencode, grok); copilot's
        // lines have a parser of their own (parse_copilot).
        // The session id rides on every event — extract it AND the content
        // (an early return here would swallow every event after the first)
        Provider::OpenCode | Provider::Copilot | Provider::Grok => {
            // Claude-shaped streams from forks (grok
            // streaming-messages-json) — claude parser first, generic
            // fallback. An API-error assistant line is consumed silently
            // like on claude (the generic parser would report its `error`
            // a second time next to the result's).
            if provider == Provider::Grok {
                let named = crate::grok_stream::claude_calls(v);
                let mut out = claude_usage(v);
                out.extend(grok_mcp_rows(v, parse_claude(&named)));
                out = crate::grok_stream::read_results(v, out);
                if !out.is_empty() || claude_api_error(v) {
                    return out;
                }
            }
            let mut out = Vec::new();
            if let Some(id) = generic_session_id(v) {
                out.push(StreamEvent::SessionStarted {
                    cli_session_id: id,
                });
            }
            if provider == Provider::Copilot {
                out.extend(parse_copilot(v));
                return out;
            }
            let own = match provider {
                Provider::OpenCode => opencode_tool_call(v),
                _ => None,
            };
            match own {
                Some(rows) => out.extend(rows),
                None => out.extend(parse_agent_json(v)),
            }
            out
        }
        // plain-text stdout, handled by the runner loop
        _ => Vec::new(),
    }
}


/// An MCP tool call's row name, Claude Code's shape (`mcp__<server>__<tool>`):
/// what the chat labels and finds Renviel's own tools by (`show_visual`'s
/// card, `lib/tool-label.ts`), whichever CLI made the call.
pub(crate) fn mcp_row_name(server: &str, tool: &str) -> String {
    format!("mcp__{}__{}", mcp_tool_name(server), tool)
}

/// The step an OpenCode turn ended at because nobody could approve it: `run`
/// has no way to ask, answers its own question with no and stops there, without
/// a word from the model and with exit code 0 (1.19.6, 2026-12-25). A step a
/// rule forbids says "The user has specified a rule…" instead, and the model
/// goes on.
#[derive(Default)]
pub struct OpencodeRefusal(Option<String>);

impl OpencodeRefusal {
    /// every line of the turn, in order (the line, not its events: a row keeps
    /// only the start of a long input)
    pub fn see(&mut self, line: &str) {
        let v: Value = serde_json::from_str(line).unwrap_or_default();
        let s = |p: &str| v.pointer(p).and_then(|x| x.as_str());
        match s("/type") {
            Some("tool_use") if self.0.is_none() && s("/part/state/error").is_some_and(|e| e.starts_with("The user rejected permission to use this specific tool call")) => {
                let tool = s("/part/tool").unwrap_or("tool");
                let what = ["command", "filePath", "path", "url", "pattern", "query"].iter().find_map(|k| s(&format!("/part/state/input/{k}")));
                self.0 = Some(match one_line(what.unwrap_or_default(), 240) {
                    what if what.is_empty() => tool.to_string(),
                    what if tool == "bash" => format!("$ {what}"),
                    what => format!("{tool} · {what}"),
                });
            }
            // it went on after all (its `continue_loop_on_deny`): a new step. A
            // text alone may be the one before the call, printed after it
            Some("step_start") => self.0 = None,
            _ => {}
        }
    }

    /// What the chat says when the turn is over, the step on a line of its own;
    /// `src/lib/turn-error.ts` shows it in the UI's language.
    pub fn message(self, read_only: bool) -> Option<String> {
        let what = if read_only { "Plan mode only reads and can't ask." } else { "Choose Auto-approve as its mode to allow such steps, or send the message yourself with OpenCode up to date: then it asks in the chat." };
        self.0.map(|step| format!("OpenCode stopped at a step that needs approval, and nobody could be asked here. {what}\n{step}"))
    }
}

/// OpenCode's calls that need more than the generic row: one of Renviel's own
/// tools (`renviel_<tool>`, its `<server>_<tool>` naming), whose answer the
/// chat reads a visual from, and any call that failed, with what it said.
/// `tool_use` comes once, when the call is over (opencode 1.18.31). None for
/// anything else.
fn opencode_tool_call(v: &Value) -> Option<Vec<StreamEvent>> {
    if v.get("type").and_then(|t| t.as_str()) != Some("tool_use") {
        return None;
    }
    let part = v.get("part")?;
    let state = part.get("state")?;
    let status = state.get("status").and_then(|s| s.as_str()).unwrap_or("");
    let tool = part.get("tool")?.as_str()?;
    let name = match tool.strip_prefix(&format!("{}_", crate::renviel_tools::SERVER)) {
        Some(own) => mcp_row_name(crate::renviel_tools::SERVER, own),
        None if status == "error" => tool.to_string(),
        None => return None,
    };
    let id = part.get("callID").and_then(|i| i.as_str()).filter(|i| !i.is_empty())?;
    let input = state.get("input").cloned().unwrap_or(Value::Null);
    let mut out = vec![StreamEvent::ToolStart {
        id: id.into(),
        name,
        detail: tool_detail(&input),
        body: tool_code_body(&input),
    }];
    if matches!(status, "completed" | "error") {
        let text = |k: &str| state.get(k).and_then(|o| o.as_str()).filter(|o| !o.is_empty()).map(String::from);
        out.push(StreamEvent::ToolEnd {
            id: id.into(),
            ok: status == "completed",
            output: text("output").or_else(|| text("error")),
            exit_code: None,
            duration_ms: None,
        });
    }
    Some(out)
}

/// Copilot's lines (`--output-format json`, read on 1.0.86 to 1.0.130): only
/// the kinds named here count, everything else is dropped. The generic parser
/// took any text-ish field, so the prompt (`user.message`), Copilot's own
/// notes to the model (`instruction.update`, since 1.0.106) and a subagent's
/// words came out as the answer, and an MCP server that didn't start (its
/// `data.error`) failed the turn.
/// - `assistant.message` has the whole text its deltas were pieces of;
/// - a line with an `agentId` is a subagent's: its tool calls are rows, its
///   words come back as the `task` call's result;
/// - an MCP call is named `mcp__<server>__<tool>`;
/// - `result` closes the stream (exit code: the process's own).
fn parse_copilot(v: &Value) -> Vec<StreamEvent> {
    let d = v.get("data").unwrap_or(&Value::Null);
    let s = |k: &str| d.get(k).and_then(|x| x.as_str()).filter(|x| !x.trim().is_empty());
    let sub = v.get("agentId").is_some_and(|a| !a.is_null());
    let piece = || d.get("deltaContent").and_then(|t| t.as_str()).filter(|t| !t.is_empty()).map(String::from);
    match v.get("type").and_then(|t| t.as_str()).unwrap_or("") {
        // the pieces, then the whole (live_text.rs leaves out what was shown)
        "assistant.message_delta" if !sub => piece().map(|text| StreamEvent::TextDelta { text }).into_iter().collect(),
        "assistant.reasoning_delta" if !sub => piece().map(|text| StreamEvent::ReasoningDelta { text }).into_iter().collect(),
        "assistant.message" if !sub => s("content").map(|t| StreamEvent::Text { text: t.into() }).into_iter().collect(),
        "assistant.reasoning" if !sub => s("content").map(|t| StreamEvent::Reasoning { text: t.into() }).into_iter().collect(),
        "session.error" if !sub => vec![classify_error(s("message").unwrap_or("turn failed").to_string())],
        // the rest of the turn goes on without that server
        "session.mcp_server_status_changed" if !sub && s("status") == Some("failed") => {
            let (server, reason) = (s("serverName").unwrap_or("MCP"), one_line(s("error").unwrap_or("?"), 300));
            vec![StreamEvent::Info {
                message: format!("The MCP server {server} didn't start: {reason}"),
                detail: Some(json!({"code": "mcp_failed", "server": server, "reason": reason}).to_string()),
            }]
        }
        "tool.execution_start" => {
            let input = d.get("arguments").cloned().unwrap_or(Value::Null);
            let name = match (s("mcpServerName"), s("mcpToolName")) {
                (Some(server), Some(tool)) => mcp_row_name(server, tool),
                _ => s("toolName").unwrap_or("tool").to_string(),
            };
            let (detail, body) = (tool_detail(&input), copilot_body(&input));
            vec![match s("toolCallId") {
                Some(id) => StreamEvent::ToolStart { id: id.into(), name, detail, body },
                None => StreamEvent::Tool { name, detail, body },
            }]
        }
        // (until 1.0.111 `tool.execution_partial_result`: the end has it all)
        "tool.shell_output" => match (s("toolCallId"), d.get("text").and_then(|t| t.as_str())) {
            (Some(id), Some(t)) if !t.is_empty() => vec![StreamEvent::ToolOutput { id: id.into(), delta: t.into() }],
            _ => Vec::new(),
        },
        "tool.execution_complete" => {
            let Some(id) = s("toolCallId") else { return Vec::new() };
            let result = d.get("result");
            let output = result
                .and_then(|r| r.get("content"))
                .and_then(|c| c.as_str())
                .filter(|c| !c.is_empty())
                .map(String::from)
                .or_else(|| {
                    let t: Vec<&str> = result
                        .and_then(|r| r.get("contents"))
                        .and_then(|c| c.as_array())
                        .into_iter()
                        .flatten()
                        .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
                        .collect();
                    (!t.is_empty()).then(|| t.join("\n"))
                })
                .or_else(|| d.pointer("/error/message").and_then(|m| m.as_str()).map(String::from));
            let (output, exit_code) = match output {
                Some(o) => copilot_exit(o),
                None => (None, None),
            };
            vec![StreamEvent::ToolEnd {
                id: id.into(),
                ok: d.get("success").and_then(|x| x.as_bool()) != Some(false) && exit_code.unwrap_or(0) == 0,
                output,
                exit_code,
                duration_ms: None,
            }]
        }
        _ => Vec::new(),
    }
}

/// What a Copilot call writes: `create` {path, file_text}, `edit` {path,
/// old_str, new_str}, else as every CLI's.
fn copilot_body(input: &Value) -> Option<String> {
    ["file_text", "new_str"]
        .iter()
        .find_map(|k| input.get(*k).and_then(|t| t.as_str()))
        .filter(|t| !t.is_empty())
        .map(|t| t.chars().take(20_000).collect())
        .or_else(|| tool_code_body(input))
}

/// A Copilot command's output without the line it ends with,
/// `<shellId: 0 completed with exit code 0>`, and the code in it.
pub(crate) fn copilot_exit(output: String) -> (Option<String>, Option<i64>) {
    let (text, last) = output.trim_end().rsplit_once('\n').unwrap_or(("", output.trim_end()));
    let code = last
        .strip_prefix("<shellId: ")
        .and_then(|l| l.strip_suffix('>'))
        .and_then(|l| l.rsplit_once(" completed with exit code "))
        .and_then(|(_, c)| c.parse::<i64>().ok());
    match code {
        Some(c) => (Some(text.to_string()).filter(|t| !t.trim().is_empty()), Some(c)),
        None => (Some(output), None),
    }
}

/// Grok's MCP calls in its Claude-shaped stream (1.0.104): a server's tool is
/// `<server>__<tool>`, called directly or through `use_tool {tool_name,
/// tool_input}`, and its result is grok's `{"type": "MCP", tool_name,
/// server_name, output: {"OkayOutput": "<text>"}}`. The row gets the tool's
/// own name (`mcp__<server>__<tool>`) and input, the result the server's text.
fn grok_mcp_rows(v: &Value, events: Vec<StreamEvent>) -> Vec<StreamEvent> {
    let split = |n: &str| -> Option<(String, String)> {
        if n.starts_with("mcp__") {
            return None;
        }
        let (server, tool) = n.split_once("__")?;
        (!server.is_empty() && !tool.is_empty()).then(|| (server.to_string(), tool.to_string()))
    };
    // tool_use id → (server, tool, input)
    let mut calls: std::collections::HashMap<String, (String, String, Value)> = Default::default();
    for b in v.pointer("/message/content").and_then(|c| c.as_array()).into_iter().flatten() {
        if b.get("type").and_then(|t| t.as_str()) != Some("tool_use") {
            continue;
        }
        let (Some(id), Some(name)) = (b.get("id").and_then(|i| i.as_str()), b.get("name").and_then(|n| n.as_str())) else { continue };
        let input = b.get("input").cloned().unwrap_or(Value::Null);
        let call = if name == "use_tool" {
            input.get("tool_name").and_then(|n| n.as_str()).and_then(split).map(|(s, t)| (s, t, input.get("tool_input").cloned().unwrap_or(Value::Null)))
        } else {
            split(name).map(|(s, t)| (s, t, input))
        };
        if let Some(c) = call {
            calls.insert(id.to_string(), c);
        }
    }
    events
        .into_iter()
        .map(|e| match e {
            StreamEvent::ToolStart { id, name, detail, body } => match calls.get(&id) {
                Some((server, tool, input)) => StreamEvent::ToolStart {
                    name: mcp_row_name(server, tool),
                    detail: tool_detail(input),
                    body: tool_code_body(input),
                    id,
                },
                None => StreamEvent::ToolStart { id, name, detail, body },
            },
            e => e,
        })
        .collect()
}

/// The server's own text in grok's MCP result wrapper (see [`grok_mcp_rows`]);
/// `grok_stream::read_results` puts it in the row as it is
pub(crate) fn grok_mcp_output(text: &str) -> Option<String> {
    let v: Value = serde_json::from_str(text.trim()).ok()?;
    if v.get("type").and_then(|t| t.as_str()) != Some("MCP") {
        return None;
    }
    match v.get("output")? {
        Value::String(s) => Some(s.clone()),
        Value::Object(o) => o.values().find_map(|x| x.as_str().map(String::from)),
        _ => None,
    }
}

/// Usage events of a Claude-shaped line, ahead of its content so the status
/// bar updates before the turn ends: the main thread's current fill
/// (assistant lines) and the window (`result`).
fn claude_usage(v: &Value) -> Vec<StreamEvent> {
    claude_fill(v).into_iter().chain(claude_context(v)).collect()
}

/// How full the context is after the main thread's latest request. Each
/// Claude-shaped assistant line carries its own request's `message.usage`
/// (input + cache reads/writes + output = what the next request re-sends —
/// Claude Code's own context count). Subagent (Task) requests run in their
/// own context and API-error lines carry zeros, so neither counts.
fn claude_fill(v: &Value) -> Option<StreamEvent> {
    if v.get("type").and_then(|t| t.as_str()) != Some("assistant")
        || claude_api_error(v)
        || v.get("parent_tool_use_id").is_some_and(|p| !p.is_null())
    {
        return None;
    }
    let used = claude_fill_tokens(v.pointer("/message/usage")?);
    (used > 0).then_some(StreamEvent::ContextFill { used })
}

fn claude_fill_tokens(u: &Value) -> u64 {
    [
        "input_tokens",
        "cache_read_input_tokens",
        "cache_creation_input_tokens",
        "output_tokens",
    ]
    .iter()
    .filter_map(|k| u.get(k).and_then(|x| x.as_u64()))
    .sum()
}

/// A client-built assistant line that wraps a failed API call (usage limit,
/// auth, overloaded…): Claude Code marks it `is_api_error_message` and sets a
/// top-level `error` kind, and the `result` line that follows carries the
/// same text as the turn's error.
fn claude_api_error(v: &Value) -> bool {
    v.get("type").and_then(|t| t.as_str()) == Some("assistant")
        && (v.get("is_api_error_message").and_then(|x| x.as_bool()) == Some(true)
            || v.get("error").is_some_and(|e| !e.is_null() && e.as_bool() != Some(false)))
}

/// claude `result` events carry `modelUsage: {<model>: {contextWindow,
/// inputTokens, outputTokens, cacheReadInputTokens, …}}` — the largest
/// window becomes Context. modelUsage is a cumulative cost ledger (every
/// call of the query incl. subagents and compaction, carried over on
/// --resume), so its token sum is only a fallback for streams without
/// per-request usage: the runner replaces it with the latest ContextFill.
fn claude_context(v: &Value) -> Option<StreamEvent> {
    if v.get("type").and_then(|t| t.as_str()) != Some("result") {
        return None;
    }
    let mu = v.get("modelUsage")?.as_object()?;
    mu.values()
        .filter_map(|u| {
            let window = u.get("contextWindow").and_then(|x| x.as_u64())?;
            let used: u64 = [
                "inputTokens",
                "outputTokens",
                "cacheReadInputTokens",
                "cacheCreationInputTokens",
            ]
            .iter()
            .filter_map(|k| u.get(k).and_then(|x| x.as_u64()))
            .sum();
            Some(StreamEvent::Context { used, window })
        })
        .max_by_key(|e| match e {
            StreamEvent::Context { window, .. } => *window,
            _ => 0,
        })
}

/// Session id stamped on generic-provider events (opencode puts `sessionID`
/// on every line; copilot nests it under /data). Checked by the caller so
/// the same event can still produce a content event.
fn generic_session_id(v: &Value) -> Option<String> {
    // (an empty id is none: it would be resumed as `-r ""`)
    let id = |p: Option<&Value>| p.and_then(|s| s.as_str()).filter(|s| !s.trim().is_empty()).map(String::from);
    ["sessionID", "sessionId", "session_id", "conversationId"]
        .iter()
        .find_map(|k| id(v.get(*k)))
        .or_else(|| id(v.pointer("/data/sessionId")).or_else(|| id(v.pointer("/data/session_id"))))
}

/// Token/quota info embedded in stream events — opencode `step_finish`
/// carries part.tokens+cost, copilot carries data.usage, grok emits
/// rate-limit snapshots. Returns Context (window known) or RateLimits.
fn generic_usage(v: &Value) -> Option<StreamEvent> {
    // rate-limit snapshots: {rate_limits:{primary,secondary}} or a bare
    // window object — same shapes codex writes to rollout files
    for path in ["/rate_limits", "/rateLimits", "/data/rate_limits", "/rateLimit"] {
        if let Some(rl) = v.pointer(path) {
            if let Some(p) = rl.get("primary").and_then(parse_quota_window) {
                return Some(StreamEvent::RateLimits {
                    primary: p,
                    secondary: rl.get("secondary").and_then(parse_quota_window),
                });
            }
            if rl.get("used_percent").is_some() {
                if let Some(p) = parse_quota_window(rl) {
                    return Some(StreamEvent::RateLimits {
                        primary: p,
                        secondary: None,
                    });
                }
            }
        }
    }

    // token usage objects — only surface when the model's context window is
    // also reported, else the number isn't actionable (no % to show)
    for path in [
        "/part/tokens",
        "/part/usage",
        "/usage",
        "/data/usage",
        "/token_usage",
        "/tokenUsage",
        "/message/usage",
    ] {
        let Some(u) = v.pointer(path) else { continue };
        let used: u64 = [
            "total",
            "total_tokens",
            "totalTokens",
            "input",
            "input_tokens",
            "inputTokens",
            "prompt_tokens",
            "promptTokens",
            "output",
            "output_tokens",
            "outputTokens",
            "completion_tokens",
            "completionTokens",
            "reasoning",
            "reasoning_tokens",
            "reasoningTokens",
            "cache_read_input_tokens",
            "cacheReadInputTokens",
            "cache_creation_input_tokens",
            "cacheCreationInputTokens",
        ]
        .iter()
        .filter_map(|k| u.get(k).and_then(|x| x.as_u64()))
        .sum();
        if used == 0 {
            continue;
        }
        // window may live beside the usage object, in its parent envelope
        // (/part, /data, /message), or at the top level
        let window = [
            "contextWindow",
            "context_window",
            "maxContextTokens",
            "max_context_tokens",
            "context_limit",
        ]
        .iter()
        .find_map(|k| {
            u.get(k)
                .and_then(|x| x.as_u64())
                .or_else(|| v.get(k).and_then(|x| x.as_u64()))
                .or_else(|| {
                    ["/part/", "/data/", "/message/"]
                        .iter()
                        .find_map(|p| v.pointer(&format!("{p}{k}")).and_then(|x| x.as_u64()))
                })
        })?;
        return Some(StreamEvent::Context { used, window });
    }
    None
}

/// Generic JSONL event parser: looks for the common shapes used by
/// opencode ({type, sessionID, part:{type,text,tool,state}}), then falls back
/// to any text-ish field so unrecognised event types still surface.
fn parse_agent_json(v: &Value) -> Option<StreamEvent> {
    let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");

    // opencode: {type:"text"|"reasoning"|"tool_use", part:{…}}
    match ty {
        "text" | "reasoning" => {
            if let Some(t) = v.pointer("/part/text").and_then(|s| s.as_str()) {
                return Some(if ty == "reasoning" {
                    StreamEvent::Reasoning { text: t.into() }
                } else {
                    StreamEvent::Text { text: t.into() }
                });
            }
        }
        "tool_use" | "tool" => {
            let name = v
                .pointer("/part/tool")
                .or_else(|| v.pointer("/part/name"))
                .and_then(|s| s.as_str())
                .unwrap_or("tool")
                .to_string();
            let input = v
                .pointer("/part/state/input")
                .or_else(|| v.pointer("/part/input"))
                .cloned()
                .unwrap_or(Value::Null);
            if let Some(plan) = todo_plan(&name, &input) {
                return Some(plan);
            }
            let detail = tool_detail(&input);
            return Some(StreamEvent::Tool {
                name,
                detail,
                body: tool_code_body(&input),
            });
        }
        "error" => {
            // opencode: {type:"error", error:{name, data:{message}}} (its
            // NamedError shape — its own text output reads error.data.message)
            let msg = v
                .pointer("/error/data/message")
                .or_else(|| v.pointer("/error/message"))
                .or_else(|| v.pointer("/data/error/message"))
                .or_else(|| v.get("message"))
                .or_else(|| v.pointer("/data/message"))
                .or_else(|| v.get("error").filter(|e| e.is_string()))
                .or_else(|| v.pointer("/error/name"))
                .and_then(|s| s.as_str())
                .unwrap_or("unknown error")
                .to_string();
            return Some(rate_or_error(msg));
        }
        _ => {}
    }

    // usage/quota snapshots ride on step_finish / result / dedicated events
    // — extract before the noise filter drops them
    if let Some(ev) = generic_usage(v) {
        return Some(ev);
    }

    // progress noise — ignore
    if matches!(
        ty,
        "step_start" | "step_finish" | "session_start" | "session_idle"
            | "session_created" | "session_updated" | "session_status"
            | "turn_start" | "turn_end" | "agent_start" | "agent_stop"
            | "message_start" | "message_stop" | "content_block_start"
            | "content_block_delta" | "content_block_stop" | "ping"
            | "heartbeat" | "init" | "system" | "user" | "connected"
    ) || ty.starts_with("content_block_")
    {
        return None;
    }

    // result-ish events carrying an explicit error flag
    // `"error": null` / `false` is a common "no error" shape — only a real
    // value (object/string/true) marks the turn as failed
    let set = |p: &str| {
        v.pointer(p)
            .is_some_and(|e| !e.is_null() && e.as_bool() != Some(false))
    };
    if v.get("is_error").and_then(|x| x.as_bool()) == Some(true)
        || set("/data/error")
        || set("/error")
    {
        let msg = v
            .pointer("/data/error/message")
            .or_else(|| v.pointer("/error/data/message"))
            .or_else(|| v.pointer("/error/message"))
            .or_else(|| v.get("result"))
            .or_else(|| v.get("message"))
            .or_else(|| v.pointer("/data/message"))
            .or_else(|| v.get("error").filter(|e| e.is_string()))
            .or_else(|| v.pointer("/error/name"))
            .and_then(|s| s.as_str())
            .unwrap_or("turn failed")
            .to_string();
        return Some(rate_or_error(msg));
    }

    // tool events by name: type contains "tool"
    if ty.contains("tool") {
        let name = v
            .pointer("/data/toolName")
            .or_else(|| v.pointer("/data/name"))
            .or_else(|| v.pointer("/tool/name"))
            .and_then(|s| s.as_str())
            .unwrap_or(ty)
            .to_string();
        let input = v
            .pointer("/data/arguments")
            .or_else(|| v.pointer("/data/input"))
            .cloned()
            .unwrap_or(Value::Null);
        let detail = tool_detail(&input);
        return Some(StreamEvent::Tool {
            name,
            detail,
            body: tool_code_body(&input),
        });
    }
    if ty.contains("error") {
        let msg = v
            .pointer("/data/message")
            .or_else(|| v.get("message"))
            .and_then(|s| s.as_str())
            .unwrap_or(ty)
            .to_string();
        return Some(rate_or_error(msg));
    }

    // generic text fallback: any recognisable text field
    for path in [
        "/data/content",
        "/data/text",
        "/data/message/content",
        "/data/message/text",
        "/content",
        "/text",
        "/output",
        "/delta",
        "/result",
    ] {
        if let Some(t) = v.pointer(path).and_then(|x| x.as_str()) {
            if !t.trim().is_empty() {
                return Some(StreamEvent::Text { text: t.into() });
            }
        }
    }
    None
}

/// One-line tool summary. The full input (whole file contents for writes)
/// would otherwise be stored in the transcript and re-saved every turn;
/// write-style bodies travel separately via `tool_code_body`.
pub(crate) fn tool_detail(input: &Value) -> String {
    let s = serde_json::to_string(input).unwrap_or_default();
    if s.chars().count() <= 300 {
        return s;
    }
    let mut t: String = s.chars().take(300).collect();
    t.push('…');
    t
}

fn rate_or_error(msg: String) -> StreamEvent {
    classify_error(msg)
}

/// Quota / rate-limit wording across providers. Bare "quota" or "429"
/// substrings are too loose (line numbers, ports, request ids, message
/// indexes like claude's "messages.429: …", "checking quota…"), so only
/// limit phrases and an HTTP-429-shaped status count. Also applied to the
/// stderr of a CLI that exited non-zero without an error event (kiro prints
/// plain text).
pub(crate) fn is_limit_message(msg: &str) -> bool {
    let l = msg.to_lowercase();
    const PHRASES: &[&str] = &[
        "usage limit",
        "rate limit",
        "rate-limit",
        "ratelimit",
        // API error types/codes (Anthropic, OpenAI)
        "rate_limit_error",
        "rate_limit_exceeded",
        "hit your limit",
        "limit reached",
        "too many requests",
        "quota exceeded",
        "exceeded your quota",
        "exceeded the quota",
        "insufficient_quota",
        "quota exhausted",
        "out of quota",
        "resource_exhausted",
        "resource exhausted",
        // Codex 0.172: "Your API key / project / organization has reached its
        // spend limit." (0.169 said "Quota exceeded…")
        "reached its spend limit",
        "spend limit exceeded",
        // Grok 1 and 2 (their own texts, 2026-12-25)
        "credit limit for your plan",
        "hit your spending cap",
        "hit your weekly limit",
        "you're out of usage",
        "run out of credits",
    ];
    if PHRASES.iter().any(|p| l.contains(p)) {
        return true;
    }
    // 429 only as a status: right after "status"/"code"/"error"/"http"
    // (`status: 429`, `"statusCode":429`, `API Error: 429`, `HTTP 429`),
    // after an HTTP version (`HTTP/1.1 429`), or before "status" (`429
    // status code`) — never merely somewhere in a text that says "error"
    let tokens: Vec<&str> = l
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect();
    tokens.iter().enumerate().any(|(i, t)| {
        if *t != "429" {
            return false;
        }
        // nearest words first; an HTTP version's digits may sit in between
        let before: Vec<&str> = tokens[i.saturating_sub(3)..i].iter().rev().copied().collect();
        let status_word = match before.iter().position(|w| !w.bytes().all(|b| b.is_ascii_digit())) {
            Some(0) => matches!(before[0], "status" | "statuscode" | "code" | "error" | "http" | "https"),
            Some(k) => matches!(before[k], "http" | "https"),
            None => false,
        };
        status_word || tokens.get(i + 1) == Some(&"status")
    })
}

/// Scan all provider session files under the profile home: per-day token
/// totals (last 35 days by file mtime) + the latest rate_limits record.
pub fn scan_usage(profile: &Profile) -> (Option<Value>, std::collections::HashMap<String, u64>) {
    let (rl, daily, _) = scan_usage_full(profile);
    (rl, daily)
}

/// Byte cap for one backward scan of a session file — rollouts and
/// transcripts grow to GBs (base64 images); their newest records sit at
/// the end.
const SESSION_SCAN_CAP: u64 = 64 * 1024 * 1024;

/// Time range of a usage scan: records before `start` end it (the files
/// are append-only, older ones only lie further back); records from
/// `recent` on also count toward the 5-hour total.
struct UsageWindow {
    start: chrono::DateTime<chrono::Utc>,
    recent: chrono::DateTime<chrono::Utc>,
}

/// `scan_usage` + tokens of the last 5 hours (the length of the providers'
/// session windows). Days are the user's LOCAL days — the sheet and the
/// tray label them "Today" / "Yesterday".
pub fn scan_usage_full(
    profile: &Profile,
) -> (Option<Value>, std::collections::HashMap<String, u64>, u64) {
    let now = chrono::Utc::now();
    let window = UsageWindow {
        start: now - chrono::Duration::days(35),
        recent: now - chrono::Duration::hours(5),
    };
    let mut recent: u64 = 0;
    let home = profile
        .home_dir
        .clone()
        .unwrap_or_else(|| profile.provider.default_home());
    let root = match profile.provider {
        Provider::Codex => home.join("sessions"),
        Provider::Claude => home.join("projects"),
        // session storage layouts for these CLIs aren't token-scannable yet
        _ => return (None, Default::default(), 0),
    };
    let cutoff = std::time::SystemTime::now()
        - std::time::Duration::from_secs(35 * 24 * 3600);
    let mut daily: std::collections::HashMap<String, u64> = Default::default();
    // track newest rate_limits by record timestamp
    let mut last_rl: Option<(chrono::DateTime<chrono::Utc>, Value)> = None;
    // claude API messages already counted — across files, since a fork
    // starts from a copy of its parent's lines
    let mut seen: std::collections::HashSet<String> = Default::default();

    fn walk(dir: &PathBuf, out: &mut Vec<PathBuf>, depth: u8) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() && depth > 0 {
                walk(&p, out, depth - 1);
            } else if p.extension().map(|x| x == "jsonl").unwrap_or(false) {
                out.push(p);
            }
        }
    }
    let mut files = Vec::new();
    walk(&root, &mut files, 5);

    for f in files {
        // skip files untouched for >35d
        let Ok(meta) = f.metadata() else { continue };
        if meta.modified().map(|m| m < cutoff).unwrap_or(false) {
            continue;
        }
        match profile.provider {
            // rollouts / transcripts can be GBs — scan tail→head, stop at
            // records older than the window; rate_limits/token_count live
            // at file end
            Provider::Codex => scan_rollout_tail(&f, &window, &mut daily, &mut recent, &mut last_rl),
            Provider::Claude => scan_claude_tail(&f, &window, &mut seen, &mut daily, &mut recent),
            // unreachable — early return above
            _ => {}
        }
    }
    // limits read before the sign-in now in the home may be another person's
    // (a refreshed token counts as one too: the next turn reports them again)
    let signed_in = std::fs::metadata(home.join("auth.json")).and_then(|m| m.modified()).ok().map(chrono::DateTime::<chrono::Utc>::from);
    let last_rl = last_rl.filter(|(at, _)| signed_in.is_none_or(|t| *at >= t));
    (last_rl.map(|(_, rl)| rl), daily, recent)
}

/// Record time of a session-file line (ISO-8601 `timestamp`).
fn record_time(v: &Value) -> Option<chrono::DateTime<chrono::Utc>> {
    let ts = v.get("timestamp")?.as_str()?;
    chrono::DateTime::parse_from_rfc3339(ts)
        .ok()
        .map(|t| t.with_timezone(&chrono::Utc))
}

/// YYYY-MM-DD of an instant in the user's time zone.
fn local_day(at: chrono::DateTime<chrono::Utc>) -> String {
    at.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string()
}

fn has_bytes(line: &[u8], needle: &[u8]) -> bool {
    line.windows(needle.len()).any(|w| w == needle)
}

/// Visits a file's lines from the last to the first, reading fixed-size
/// chunks from the end so a multi-GB session file never lands in memory
/// whole. Stops when `f` returns false or after `cap` bytes; returns true
/// only when every line was visited (the start of the file was reached).
fn for_each_line_rev(path: &std::path::Path, cap: u64, f: impl FnMut(&[u8]) -> bool) -> bool {
    for_each_line_rev_in(path, cap, 8 * 1024 * 1024, f)
}

fn for_each_line_rev_in(
    path: &std::path::Path,
    cap: u64,
    chunk: u64,
    mut f: impl FnMut(&[u8]) -> bool,
) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut file) = std::fs::File::open(path) else { return false };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut pos = len;
    // the unread head of the chunks read so far (a line cut by a chunk edge)
    let mut buf: Vec<u8> = Vec::new();
    while pos > 0 {
        if len - pos >= cap {
            return false;
        }
        let take = chunk.min(pos);
        pos -= take;
        let mut seg = vec![0u8; take as usize];
        if file.seek(SeekFrom::Start(pos)).is_err() || file.read_exact(&mut seg).is_err() {
            return false;
        }
        seg.append(&mut buf);
        buf = seg;
        // buf may begin mid-line; keep that partial head for the next round
        let body_start = if pos == 0 {
            0
        } else {
            match buf.iter().position(|&b| b == b'\n') {
                Some(i) => i + 1,
                None => continue,
            }
        };
        for line in buf[body_start..].rsplit(|&b| b == b'\n') {
            if !line.is_empty() && !f(line) {
                return false;
            }
        }
        buf.truncate(body_start);
    }
    true
}

/// The account's own Codex quota in a rollout `token_count` record. Codex
/// writes one record per rate-limit bucket (`limit_id`): "codex" is the
/// account's quota; others are one model's own limits (GPT-5.3-Codex-Spark,
/// often at 0%) or "premium" with null windows. Older records carry no id.
fn codex_rate_limits(v: &Value) -> Option<&Value> {
    let rl = v
        .pointer("/payload/rate_limits")
        .or_else(|| v.get("rate_limits"))?;
    let codex_bucket = match rl.get("limit_id") {
        None | Some(Value::Null) => true,
        Some(id) => id.as_str() == Some("codex"),
    };
    let has_window = ["primary", "secondary"]
        .iter()
        .any(|k| rl.get(*k).is_some_and(|w| w.is_object()));
    (codex_bucket && has_window).then_some(rl)
}

/// A rollout `token_count` record (payload-wrapped; flat in `exec --json`).
fn is_token_count(v: &Value) -> bool {
    v.pointer("/payload/type")
        .or_else(|| v.get("type"))
        .and_then(|t| t.as_str())
        == Some("token_count")
}

/// One codex `token_count` usage snapshot. Codex re-announces the same
/// usage — a record per rate-limit bucket, and one when a response's
/// headers arrive, carrying the previous `info` — so a record only adds
/// tokens when its running total differs from the record before it.
struct CodexTokens {
    at: chrono::DateTime<chrono::Utc>,
    total: Option<u64>,
    last_total: u64,
    last_in: u64,
    last_out: u64,
}

impl CodexTokens {
    fn from_record(v: &Value, at: chrono::DateTime<chrono::Utc>) -> Option<Self> {
        let info = v.pointer("/payload/info").or_else(|| v.get("info"))?;
        let last = info.get("last_token_usage")?;
        let num = |k: &str| last.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
        Some(Self {
            at,
            total: info
                .pointer("/total_token_usage/total_tokens")
                .and_then(|x| x.as_u64()),
            last_total: num("total_tokens"),
            last_in: num("input_tokens"),
            last_out: num("output_tokens") + num("reasoning_output_tokens"),
        })
    }

    /// Whether this record's usage is new, given the record written before it.
    fn is_new_after(&self, earlier: &CodexTokens) -> bool {
        self.total.is_none() || self.total != earlier.total
    }
}

/// Reads a codex rollout file backwards in chunks, collecting `token_count`
/// records until it hits one older than the window (or BOF / the cap).
fn scan_rollout_tail(
    path: &std::path::Path,
    window: &UsageWindow,
    daily: &mut std::collections::HashMap<String, u64>,
    recent: &mut u64,
    last_rl: &mut Option<(chrono::DateTime<chrono::Utc>, Value)>,
) {
    fn add(
        r: &CodexTokens,
        window: &UsageWindow,
        daily: &mut std::collections::HashMap<String, u64>,
        recent: &mut u64,
    ) {
        *daily.entry(local_day(r.at)).or_insert(0) += r.last_total;
        if r.at >= window.recent {
            *recent += r.last_total;
        }
    }
    // the later record, counted once the one before it is known
    let mut pending: Option<CodexTokens> = None;
    for_each_line_rev(path, SESSION_SCAN_CAP, |line| {
        if !has_bytes(line, b"\"token_count\"") {
            return true;
        }
        let Ok(v) = serde_json::from_slice::<Value>(line) else { return true };
        if !is_token_count(&v) {
            return true;
        }
        let Some(at) = record_time(&v) else { return true };
        let older = at < window.start;
        if let Some(r) = CodexTokens::from_record(&v, at) {
            if let Some(p) = pending.take() {
                if p.is_new_after(&r) {
                    add(&p, window, daily, recent);
                }
            }
            if older {
                return false; // older records only exist further back — stop
            }
            pending = Some(r);
        }
        if !older {
            if let Some(rl) = codex_rate_limits(&v) {
                if last_rl.as_ref().map(|(t, _)| at > *t).unwrap_or(true) {
                    *last_rl = Some((at, rl.clone()));
                }
            }
        }
        true
    });
    // the file's first record (or the oldest one within the cap) — nothing
    // earlier to compare it with
    if let Some(p) = pending {
        add(&p, window, daily, recent);
    }
}

/// Claude transcript tokens per local day. Claude Code writes one line per
/// content block of an API message (thinking / text / tool_use), each with
/// the message's full `usage` — every message counts once (`seen`).
fn scan_claude_tail(
    path: &std::path::Path,
    window: &UsageWindow,
    seen: &mut std::collections::HashSet<String>,
    daily: &mut std::collections::HashMap<String, u64>,
    recent: &mut u64,
) {
    for_each_line_rev(path, SESSION_SCAN_CAP, |line| {
        if !has_bytes(line, b"\"usage\"") || !has_bytes(line, b"\"assistant\"") {
            return true;
        }
        let Ok(v) = serde_json::from_slice::<Value>(line) else { return true };
        if v.get("type").and_then(|t| t.as_str()) != Some("assistant") {
            return true;
        }
        let Some(at) = record_time(&v) else { return true };
        if at < window.start {
            return false;
        }
        let Some(u) = v.pointer("/message/usage") else { return true };
        // the newest line of a message is visited first — the rest repeat it
        if let Some(key) = claude_message_key(&v) {
            if !seen.insert(key) {
                return true;
            }
        }
        let toks = claude_fill_tokens(u);
        *daily.entry(local_day(at)).or_insert(0) += toks;
        if at >= window.recent {
            *recent += toks;
        }
        true
    });
}

/// Identity of the API message a transcript line belongs to (every
/// content-block line of one response shares it).
fn claude_message_key(v: &Value) -> Option<String> {
    v.pointer("/message/id")
        .or_else(|| v.get("requestId"))
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// Live quota through the Codex CLI's own app-server (`account/rateLimits/
/// read`, documented in the Codex app-server docs): the CLI uses — and
/// refreshes — its own sign-in, Renviel never touches the token (it used to
/// call chatgpt.com/backend-api/wham/usage with it). Mapped into the
/// {rate_limit:{primary_window,secondary_window}, plan_type, credits}
/// shape build_usage_stats reads.
pub fn fetch_codex_usage(bin: &Path, home: &Path) -> Option<Value> {
    use std::io::Write;
    let mut cmd = base_std_command(bin);
    cmd.arg("app-server")
        .env("CODEX_HOME", home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for var in Provider::Codex.auth_env_vars() {
        cmd.env_remove(var);
    }
    // a usage read isn't about a project: not the folder the app was started in
    pin_to_app_dir(&mut cmd);
    no_console_window_std(&mut cmd);
    let mut child = cmd.spawn().ok()?;
    let mut stdin = child.stdin.take()?;
    let stdout = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel::<Value>();
    std::thread::spawn(move || {
        for line in crate::lossy_lines::lines(stdout) {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                if v.get("id").and_then(|i| i.as_u64()) == Some(2) {
                    let _ = tx.send(v);
                    break;
                }
            }
        }
    });
    let init = json!({"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"clientInfo": {"name": "renviel", "title": "Renviel", "version": env!("CARGO_PKG_VERSION")}}});
    let ready = json!({"jsonrpc": "2.0", "method": "initialized"});
    let read = json!({"jsonrpc": "2.0", "id": 2, "method": "account/rateLimits/read"});
    for msg in [init, ready, read] {
        if writeln!(stdin, "{msg}").is_err() {
            break;
        }
    }
    let reply = rx.recv_timeout(std::time::Duration::from_secs(15)).ok();
    drop(stdin);
    let _ = child.kill();
    let _ = child.wait();
    Some(codex_rate_limits_to_usage(reply?.pointer("/result/rateLimits")?))
}

/// app-server `RateLimitSnapshot` {primary, secondary: {usedPercent,
/// windowDurationMins, resetsAt}, planType, credits} → the usage shape
pub(crate) fn codex_rate_limits_to_usage(rl: &Value) -> Value {
    let window = |w: &Value| -> Value {
        if w.is_null() {
            return Value::Null;
        }
        json!({
            "used_percent": w.get("usedPercent").cloned().unwrap_or(json!(0)),
            "limit_window_seconds": w.get("windowDurationMins").and_then(|m| m.as_u64()).unwrap_or(0) * 60,
            "reset_at": w.get("resetsAt").cloned().unwrap_or(Value::Null),
        })
    };
    json!({
        "rate_limit": {
            "primary_window": window(rl.get("primary").unwrap_or(&Value::Null)),
            "secondary_window": window(rl.get("secondary").unwrap_or(&Value::Null)),
        },
        "plan_type": rl.get("planType").cloned().unwrap_or(Value::Null),
        "credits": {"balance": rl.pointer("/credits/balance").cloned().unwrap_or(Value::Null)},
    })
}

/// The live limit windows of a `fetch_codex_usage` reply, primary first.
/// A window the app-server didn't report is null there and is skipped —
/// mapped as-is it became a 0-minute, 0%-used "Session (0h)" window that
/// the usage views showed and profile_usage saved over the real snapshot.
pub fn codex_usage_windows(api: &Value) -> Vec<Quota> {
    ["primary_window", "secondary_window"]
        .iter()
        .filter_map(|k| api.get("rate_limit")?.get(k))
        .filter_map(|w| parse_quota_window(&api_window_to_rollout(w)))
        .collect()
}

/// The Grok Build plan's limit, asked of the CLI itself: `grok usage --json`
/// (its bundled guide; ~5 s on a signed-in 2.0.25, and nothing left running).
/// None = an older CLI (there the command only prints a session's usage),
/// signed out, or an answer without a percentage.
pub fn fetch_grok_usage(bin: &Path, home: &Path) -> Option<(Quota, Option<String>)> {
    if cli_version(bin)? < (1, 0, 116) {
        return None;
    }
    let mut cmd = base_std_command(bin);
    cmd.args(["usage", "--json"]).env("GROK_HOME", home);
    // the CLI's own switch: a read must not replace the program
    cmd.env("GROK_DISABLE_AUTOUPDATER", "1");
    for var in Provider::Grok.auth_env_vars() {
        cmd.env_remove(var);
    }
    pin_to_app_dir(&mut cmd);
    no_console_window_std(&mut cmd);
    let out = output_within(cmd, std::time::Duration::from_secs(20))?;
    grok_usage_window(&serde_json::from_slice(&out).ok()?)
}

/// {status: "ok", plan, period: "weekly" | "monthly" | null, usedPercent,
/// resetsAt (ISO)} → the plan's one window; a period the CLI doesn't name has
/// length 0 ("Plan limit" in the views, a free plan's).
fn grok_usage_window(v: &Value) -> Option<(Quota, Option<String>)> {
    if v.get("status").and_then(|s| s.as_str()) != Some("ok") {
        return None;
    }
    let used_percent = v.get("usedPercent")?.as_f64().filter(|u| u.is_finite() && *u >= 0.0)?;
    let window_minutes = match v.get("period").and_then(|p| p.as_str()) {
        Some("weekly") => 7 * 1440,
        Some("monthly") => 30 * 1440,
        _ => 0,
    };
    let resets_at = v
        .get("resetsAt")
        .and_then(|r| r.as_str())
        .and_then(|r| chrono::DateTime::parse_from_rfc3339(r).ok())
        .map(|t| t.timestamp().to_string());
    let plan = v.get("plan").and_then(|p| p.as_str()).map(|p| one_line(p, 40)).filter(|p| !p.is_empty());
    Some((Quota { window_minutes, used_percent, resets_at }, plan))
}

/// Maps a wham/usage window {used_percent, limit_window_seconds, reset_at}
/// into the rollout-style shape parse_quota_window expects. A missing
/// window (null) stays null — its defaults would read as a real, empty
/// 0-minute window.
pub fn api_window_to_rollout(w: &Value) -> Value {
    if !w.is_object() {
        return Value::Null;
    }
    json!({
        "used_percent": w.get("used_percent").cloned().unwrap_or(json!(0)),
        "window_minutes": w.get("limit_window_seconds").and_then(|s| s.as_u64()).unwrap_or(0) / 60,
        "resets_at": w.get("reset_at").cloned().unwrap_or(Value::Null),
    })
}

/// sessions are nested as sessions/YYYY/MM/DD/rollout-*.jsonl — walk 3 levels
/// The file under `dir` (down `depth` folders) whose name ends with `suffix`.
/// One found is remembered; the walk goes newest folder first
/// (`sessions/YYYY/MM/DD`) and stops at the first hit. It walked the whole tree
/// every Codex turn: 56 ms over 1,610 rollouts on the dev Mac.
fn find_rollout(dir: &Path, suffix: &str, depth: u8) -> Option<PathBuf> {
    find_rollout_by(dir, suffix, depth, &|n: &str| n.ends_with(suffix), None)
}

/// A Codex rollout file of thread `id`: `rollout-<time>-<id>.jsonl`, or one the
/// thread went on in after a `thread/revert`: `rollout-<time>-<id>_<segment>.jsonl`
/// (codex-cli 0.174.0 starts a new file at every revert and writes the later
/// turns there; the older files stay as they were).
pub fn is_codex_rollout_of(name: &str, id: &str) -> bool {
    let Some(stem) = name.strip_suffix(".jsonl") else { return false };
    if id.is_empty() {
        return false;
    }
    stem.ends_with(&format!("-{id}")) || stem.split_once(&format!("-{id}_")).is_some_and(|(_, seg)| !seg.is_empty() && !seg.contains('_'))
}

/// The newest rollout of Codex thread `id` under `sessions`: after a revert the
/// thread's later turns go to a new file, so a remembered file not written
/// since `since` (the turn's start) is looked for again.
fn find_codex_rollout(sessions: &Path, id: &str, since: std::time::SystemTime) -> Option<PathBuf> {
    find_rollout_by(sessions, &format!("codex:{id}"), 3, &|n: &str| is_codex_rollout_of(n, id), Some(since))
}

fn find_rollout_by(dir: &Path, key: &str, depth: u8, matches: &dyn Fn(&str) -> bool, since: Option<std::time::SystemTime>) -> Option<PathBuf> {
    static FOUND: std::sync::Mutex<Option<std::collections::HashMap<(PathBuf, String), PathBuf>>> = std::sync::Mutex::new(None);
    let key = (dir.to_path_buf(), key.to_string());
    let known = FOUND.lock().ok().and_then(|m| m.as_ref()?.get(&key).cloned());
    let fresh = |p: &PathBuf| match since {
        None => p.is_file(),
        Some(t) => std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.modified().is_ok_and(|w| w >= t)),
    };
    if let Some(p) = known.filter(fresh) {
        return Some(p);
    }
    let found = find_rollout_walk(dir, matches, depth)?;
    if let Ok(mut m) = FOUND.lock() {
        m.get_or_insert_with(std::collections::HashMap::new).insert(key, found.clone());
    }
    Some(found)
}

fn find_rollout_walk(dir: &Path, matches: &dyn Fn(&str) -> bool, depth: u8) -> Option<PathBuf> {
    let mut entries: Vec<(PathBuf, bool)> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| (e.path(), e.file_type().is_ok_and(|t| t.is_dir())))
        .collect();
    // names sort by date (2026 > 2025, 11 > 10; rollout-<time>-…): newest first
    entries.sort_by(|a, b| b.0.cmp(&a.0));
    entries.into_iter().find_map(|(p, is_dir)| {
        if is_dir {
            return (depth > 0).then(|| find_rollout_walk(&p, matches, depth - 1)).flatten();
        }
        p.file_name().is_some_and(|n| matches(&n.to_string_lossy())).then_some(p)
    })
}

pub fn parse_quota_window(w: &Value) -> Option<Quota> {
    let used = w.get("used_percent").and_then(|u| u.as_f64())?;
    let window = w
        .get("window_minutes")
        .and_then(|m| m.as_i64())
        .unwrap_or(0);
    let resets = w
        .get("resets_at")
        .and_then(|r| r.as_i64().map(|n| n.to_string()).or_else(|| r.as_str().map(String::from)))
        .or_else(|| {
            w.get("resets_in_seconds")
                .and_then(|s| s.as_i64())
                .map(|s| (chrono::Utc::now().timestamp() + s).to_string())
        });
    Some(Quota {
        window_minutes: window,
        used_percent: used,
        resets_at: resets,
    })
}

/// Post-turn scrape results from provider session files.
#[derive(Default)]
pub struct RolloutUsage {
    pub windows: Vec<Quota>,
    pub plan: Option<String>,
    pub credits: Option<String>,
    pub model: Option<String>,
    /// reasoning effort of the latest turn (codex `turn_context.effort` —
    /// the config's default when Renviel passed none)
    pub effort: Option<String>,
    pub ctx_used: Option<u64>,
    pub ctx_window: Option<u64>,
    /// tokens the turn consumed, every model request of it (input incl.
    /// cached / output incl. reasoning)
    pub turn_in: Option<u64>,
    pub turn_out: Option<u64>,
    /// cumulative tokens for the whole CLI thread — lets a session whose
    /// counters are still 0 backfill its totals
    pub thread_in: Option<u64>,
    pub thread_out: Option<u64>,
}

/// An OpenCode turn over ACP: its answer counts only the last model request,
/// so the tokens and the cost are read from the conversation itself
/// (`opencode export <id>`: every message with its own, on stdout).
pub struct OpencodeTotals {
    pub input: u64,
    pub output: u64,
    pub cached: u64,
    pub cost: f64,
}

pub fn opencode_turn_totals(bin: &Path, profile: &Profile, settings: &Settings, id: &str, since: chrono::DateTime<chrono::Utc>) -> Option<OpencodeTotals> {
    let mut c = base_std_command(bin);
    for op in cli_env_ops(profile, settings) {
        match op {
            EnvOp::Set(k, v) => c.env(k, v),
            EnvOp::Remove(k) => c.env_remove(k),
        };
    }
    // no project's configuration is needed to read a conversation
    c.env("OPENCODE_DISABLE_PROJECT_CONFIG", "1");
    c.arg("export").arg(id).current_dir(std::env::temp_dir());
    let out = output_within(c, std::time::Duration::from_secs(10))?;
    opencode_totals_of(&serde_json::from_slice(&out).ok()?, since.timestamp_millis())
}

fn opencode_totals_of(export: &Value, since_ms: i64) -> Option<OpencodeTotals> {
    let mut t = OpencodeTotals { input: 0, output: 0, cached: 0, cost: 0.0 };
    for m in export.get("messages")?.as_array()? {
        let info = m.get("info").unwrap_or(m);
        let created = info.pointer("/time/created").and_then(Value::as_i64).unwrap_or(0);
        if info.get("role").and_then(Value::as_str) != Some("assistant") || created < since_ms {
            continue;
        }
        let n = |p: &str| info.pointer(p).and_then(Value::as_u64).unwrap_or(0);
        let read = n("/tokens/cache/read");
        t.input += n("/tokens/input") + read + n("/tokens/cache/write");
        t.output += n("/tokens/output") + n("/tokens/reasoning");
        t.cached += read;
        t.cost += info.get("cost").and_then(Value::as_f64).filter(|c| c.is_finite() && *c > 0.0).unwrap_or(0.0);
    }
    (t.input + t.output > 0).then_some(t)
}

/// A short command's stdout, None when it fails or takes longer than `within`.
/// Its output is read beside the wait: a full pipe would hold it otherwise.
fn output_within(mut c: std::process::Command, within: std::time::Duration) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut child = c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let ok = stdout.read_to_end(&mut buf).is_ok();
        let _ = tx.send(ok.then_some(buf));
    });
    let out = rx.recv_timeout(within).ok().flatten();
    if out.is_none() {
        let _ = child.kill();
    }
    let ok = child.wait().ok()?.success();
    out.filter(|_| ok)
}

/// After a turn, scrape provider session files for usage/quota/model info.
/// codex: <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*<thread_id>.jsonl
/// claude: <CLAUDE_CONFIG_DIR>/projects/<workdir-slug>/<session_id>.jsonl
/// Records from `turn_start` on belong to this turn. The file of a resumed
/// thread grows without bound, so it's read from the end in capped chunks,
/// only as far back as the turn — the whole file only for `thread_totals`
/// (claude keeps no running total; codex has one on every record).
pub fn read_rollout_usage(
    profile: &Profile,
    workdir: &std::path::Path,
    thread_id: &str,
    turn_start: chrono::DateTime<chrono::Utc>,
    thread_totals: bool,
) -> Option<RolloutUsage> {
    let home = profile
        .home_dir
        .clone()
        .unwrap_or_else(|| profile.provider.default_home());

    let u = match profile.provider {
        // claude slugifies the workdir path: every non-alphanumeric char
        // becomes '-' (/a/b.c → -a-b-c, C:\x y → C--x-y). The session file
        // name is unique, so fall back to scanning projects/ if the slug
        // rule ever drifts.
        Provider::Claude => {
            let name = format!("{thread_id}.jsonl");
            let slug: String = workdir
                .to_string_lossy()
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                .collect();
            let direct = home.join("projects").join(slug).join(&name);
            let file = if direct.exists() {
                direct
            } else {
                find_rollout(&home.join("projects"), &name, 1)?
            };
            read_claude_turn(&file, turn_start, thread_totals)
        }
        Provider::Codex => read_codex_turn(&find_codex_rollout(&home.join("sessions"), thread_id, turn_start.into())?, turn_start),
        _ => return None,
    };
    let empty = u.windows.is_empty()
        && u.plan.is_none()
        && u.model.is_none()
        && u.ctx_used.is_none()
        && u.turn_in.is_none()
        && u.turn_out.is_none()
        && u.thread_in.is_none()
        && u.thread_out.is_none();
    (!empty).then_some(u)
}

/// Codex rollout, newest record first: the model/effort the turn ran with
/// (`turn_context` — authoritative, the model's self-report is unreliable
/// since the system prompt says "GPT-5"), the account's quota from the
/// turn's `token_count` records, context fill, and the turn's tokens —
/// every distinct usage record since `turn_start` (see CodexTokens); the
/// last record before the turn ends the scan.
fn read_codex_turn(path: &std::path::Path, turn_start: chrono::DateTime<chrono::Utc>) -> RolloutUsage {
    let mut u = RolloutUsage::default();
    let mut rl_found = false;
    let mut end_found = false;
    let (mut turn_in, mut turn_out, mut turn_seen) = (0u64, 0u64, false);
    let mut pending: Option<CodexTokens> = None;
    let mut count = |r: &CodexTokens| {
        turn_in += r.last_in;
        turn_out += r.last_out;
        turn_seen = true;
    };
    for_each_line_rev(path, SESSION_SCAN_CAP, |line| {
        let is_ctx = has_bytes(line, b"\"turn_context\"");
        if !is_ctx && !has_bytes(line, b"\"token_count\"") {
            return true;
        }
        let Ok(v) = serde_json::from_slice::<Value>(line) else { return true };
        let at = record_time(&v);
        let in_turn = at.is_some_and(|t| t >= turn_start);
        if v.get("type").and_then(|t| t.as_str()) == Some("turn_context") {
            if u.model.is_none() {
                let field = |k: &str| {
                    v.pointer(&format!("/payload/{k}"))
                        .and_then(|x| x.as_str())
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                };
                u.model = field("model");
                u.effort = field("effort");
            }
            return true;
        }
        if !is_token_count(&v) {
            return true;
        }
        if in_turn && !rl_found {
            if let Some(rl) = codex_rate_limits(&v) {
                rl_found = true;
                u.windows = ["primary", "secondary"]
                    .iter()
                    .filter_map(|k| rl.get(*k).and_then(parse_quota_window))
                    .collect();
                u.plan = rl.get("plan_type").and_then(|p| p.as_str()).map(String::from);
                u.credits = rl
                    .pointer("/credits/balance")
                    .and_then(|b| b.as_str())
                    .map(String::from);
            }
        }
        let info = v.pointer("/payload/info").or_else(|| v.get("info"));
        let (Some(info), Some(at)) = (info, at) else {
            return true;
        };
        if in_turn && !end_found {
            // the turn's last usage record: context fill + running totals
            end_found = true;
            let last = info.get("last_token_usage");
            u.ctx_used = last
                .and_then(|l| l.get("total_tokens"))
                .and_then(|x| x.as_u64());
            u.ctx_window = info.get("model_context_window").and_then(|x| x.as_u64());
            if let Some(total) = info.get("total_token_usage") {
                let num = |k: &str| total.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
                u.thread_in = Some(num("input_tokens"));
                u.thread_out = Some(num("output_tokens") + num("reasoning_output_tokens"));
            }
        }
        let Some(r) = CodexTokens::from_record(&v, at) else { return true };
        if let Some(p) = pending.take() {
            if p.is_new_after(&r) {
                count(&p);
            }
        }
        if !in_turn {
            return false; // the last record before the turn — its baseline
        }
        pending = Some(r);
        true
    });
    // the thread's first record (or the oldest within the cap)
    if let Some(p) = pending {
        count(&p);
    }
    if turn_seen {
        u.turn_in = Some(turn_in);
        u.turn_out = Some(turn_out);
    }
    u
}

/// Claude transcript, newest line first: every API message since
/// `turn_start` once (one line per content block repeats the message's
/// usage), the model and context fill of the main thread's latest real
/// request — API-error lines say "<synthetic>" and carry zeros — and, with
/// `thread_totals`, every message in the file (None when the cap cut it).
fn read_claude_turn(
    path: &std::path::Path,
    turn_start: chrono::DateTime<chrono::Utc>,
    thread_totals: bool,
) -> RolloutUsage {
    let mut u = RolloutUsage::default();
    let mut seen: std::collections::HashSet<String> = Default::default();
    let (mut turn_in, mut turn_out, mut turn_seen) = (0u64, 0u64, false);
    let (mut sum_in, mut sum_out) = (0u64, 0u64);
    let whole = for_each_line_rev(path, SESSION_SCAN_CAP, |line| {
        if !has_bytes(line, b"\"assistant\"") || !has_bytes(line, b"\"usage\"") {
            return true;
        }
        let Ok(v) = serde_json::from_slice::<Value>(line) else { return true };
        if v.get("type").and_then(|t| t.as_str()) != Some("assistant") {
            return true;
        }
        let in_turn = record_time(&v).is_some_and(|t| t >= turn_start);
        let Some(usage) = v.pointer("/message/usage") else { return true };
        let main_thread = v.get("isSidechain").and_then(|x| x.as_bool()) != Some(true);
        let model = v
            .pointer("/message/model")
            .and_then(|m| m.as_str())
            .filter(|m| !m.is_empty() && !m.starts_with('<'));
        if main_thread && v.get("isApiErrorMessage").and_then(|x| x.as_bool()) != Some(true) {
            if u.model.is_none() {
                u.model = model.map(String::from);
            }
            if u.ctx_used.is_none() {
                u.ctx_used = Some(claude_fill_tokens(usage)).filter(|&n| n > 0);
            }
        }
        let fresh = claude_message_key(&v).is_none_or(|k| seen.insert(k));
        if fresh {
            let num = |k: &str| usage.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
            let tin = num("input_tokens") + num("cache_read_input_tokens") + num("cache_creation_input_tokens");
            let tout = num("output_tokens");
            if in_turn {
                turn_in += tin;
                turn_out += tout;
                turn_seen = true;
            }
            sum_in += tin;
            sum_out += tout;
        }
        // past the turn with nothing left to find
        thread_totals || in_turn || u.model.is_none() || u.ctx_used.is_none()
    });
    if turn_seen {
        u.turn_in = Some(turn_in);
        u.turn_out = Some(turn_out);
    }
    if thread_totals && whole && sum_in + sum_out > 0 {
        u.thread_in = Some(sum_in);
        u.thread_out = Some(sum_out);
    }
    u
}

/// An agent's own todo list → `Plan`. Claude `TodoWrite`, opencode
/// `todowrite`, and any tool whose input carries a `todos` array;
/// items use content|text, status or a `completed` bool.
fn todo_plan(name: &str, input: &Value) -> Option<StreamEvent> {
    let n = name.to_ascii_lowercase().replace(['_', '-'], "");
    let todos = input.get("todos").and_then(|t| t.as_array());
    if todos.is_none() && !matches!(n.as_str(), "todowrite" | "updatetodos" | "settodolist" | "updateplan") {
        return None;
    }
    let items = plan_items(todos.or_else(|| input.get("plan").and_then(|p| p.as_array()))?);
    (!items.is_empty()).then_some(StreamEvent::Plan { items })
}

pub(crate) fn plan_items(arr: &[Value]) -> Vec<PlanItem> {
    arr.iter()
        .filter_map(|it| {
            let text = ["content", "text", "title", "step", "description"]
                .iter()
                .find_map(|k| it.get(*k).and_then(|x| x.as_str()))?
                .trim()
                .to_string();
            if text.is_empty() {
                return None;
            }
            let status = match it.get("status").and_then(|s| s.as_str()) {
                Some("completed" | "done" | "complete") => "completed",
                Some("in_progress" | "active" | "running" | "doing") => "in_progress",
                Some(_) => "pending",
                None => {
                    if it.get("completed").and_then(|c| c.as_bool()).unwrap_or(false) {
                        "completed"
                    } else {
                        "pending"
                    }
                }
            };
            Some(PlanItem::new(text, status))
        })
        .collect()
}

/// `codex exec --json` tool items with their id (probed on codex-cli 0.160.0):
/// `item.started` (status "in_progress", exit_code null), `item.updated` and
/// `item.completed` ("completed" | "failed" | "declined", `aggregated_output`,
/// `exit_code`) all describe ONE call — the id ties them to one row, and the
/// completion closes it with what the command printed. None = not such a line.
/// The text an MCP tool call answered (`result.content[]` text blocks, else
/// its error message): the row's output. A `show_visual` call names its
/// visual there (`renviel-visual:<session>/<id>`), which is how the chat finds
/// it; without it a Codex visual was made and never drawn.
pub(crate) fn mcp_result_text(item: &Value) -> Option<String> {
    let text: Vec<&str> = item
        .pointer("/result/content")
        .and_then(|c| c.as_array())
        .into_iter()
        .flatten()
        .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("text"))
        .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
        .filter(|t| !t.trim().is_empty())
        .collect();
    if !text.is_empty() {
        return Some(text.join("\n"));
    }
    item.pointer("/error/message")
        .and_then(|m| m.as_str())
        .filter(|m| !m.trim().is_empty())
        .map(String::from)
}

fn codex_exec_tool(v: &Value) -> Option<Vec<StreamEvent>> {
    let ty = v.get("type")?.as_str()?;
    if !matches!(ty, "item.started" | "item.updated" | "item.completed") {
        return None;
    }
    let item = v.get("item")?;
    let kind = item.get("type")?.as_str()?;
    if !matches!(kind, "command_execution" | "file_change" | "mcp_tool_call") {
        return None;
    }
    let id = item.get("id").and_then(|i| i.as_str()).filter(|i| !i.is_empty())?;
    // the shape `parse_codex` already reads (it knows only completed / updated lines)
    let Some(StreamEvent::Tool { name, detail, body }) = parse_codex(&serde_json::json!({ "type": "item.completed", "item": item }))
    else {
        return None;
    };
    let status = item.get("status").and_then(|s| s.as_str()).unwrap_or("");
    let detail = if status == "declined" { format!("{detail} (declined)") } else { detail };
    let mut out = vec![StreamEvent::ToolStart { id: id.into(), name, detail, body }];
    if ty == "item.completed" || matches!(status, "completed" | "failed" | "declined") {
        let exit_code = item.get("exit_code").and_then(|c| c.as_i64());
        out.push(StreamEvent::ToolEnd {
            id: id.into(),
            ok: status != "failed" && status != "declined" && exit_code.is_none_or(|c| c == 0),
            output: item
                .get("aggregated_output")
                .and_then(|o| o.as_str())
                .filter(|o| !o.trim().is_empty())
                .map(String::from)
                .or_else(|| (kind == "mcp_tool_call").then(|| mcp_result_text(item)).flatten()),
            exit_code,
            duration_ms: None,
        });
        // an MCP tool's pictures (a browser server's screenshot), after its row
        out.extend(crate::agent_images::mcp_result_images(item));
    }
    Some(out)
}

fn parse_codex(v: &Value) -> Option<StreamEvent> {
    // token_count records carry live context occupancy + the model window.
    // flat in `exec --json` streams, payload-wrapped in rollout files.
    let is_tc = v.get("type").and_then(|t| t.as_str()) == Some("token_count")
        || v.pointer("/payload/type").and_then(|t| t.as_str()) == Some("token_count");
    if is_tc {
        let info = v.get("info").or_else(|| v.pointer("/payload/info"))?;
        let used = info
            .pointer("/last_token_usage/total_tokens")
            .and_then(|x| x.as_u64())?;
        let window = info
            .get("model_context_window")
            .and_then(|x| x.as_u64())?;
        return Some(StreamEvent::Context { used, window });
    }
    // rate-limit snapshots can appear as their own event or nested on turn events
    let rl = v
        .get("rate_limits")
        .or_else(|| v.pointer("/payload/rate_limits"));
    if let Some(rl) = rl {
        let primary = rl.get("primary").and_then(parse_quota_window)?;
        let secondary = rl.get("secondary").and_then(parse_quota_window);
        return Some(StreamEvent::RateLimits { primary, secondary });
    }
    let ty = v.get("type")?.as_str()?;
    match ty {
        "thread.started" => Some(StreamEvent::SessionStarted {
            cli_session_id: v.get("thread_id")?.as_str()?.to_string(),
        }),
        "item.completed" | "item.updated" => {
            let item = v.get("item")?;
            let it = item.get("type")?.as_str()?;
            match it {
                "agent_message" => Some(StreamEvent::Text {
                    text: item.get("text")?.as_str()?.to_string(),
                }),
                "reasoning" => Some(StreamEvent::Reasoning {
                    text: item.get("text")?.as_str()?.to_string(),
                }),
                "todo_list" => {
                    let items = plan_items(item.get("items")?.as_array()?);
                    (!items.is_empty()).then_some(StreamEvent::Plan { items })
                }
                "command_execution" => Some(StreamEvent::Tool {
                    name: "command".into(),
                    detail: item
                        .get("command")
                        .and_then(|c| c.as_str())
                        .unwrap_or("")
                        .to_string(),
                    body: None,
                }),
                "file_change" => Some(StreamEvent::Tool {
                    name: "file_change".into(),
                    detail: item
                        .get("changes")
                        .map(summarize_file_changes)
                        .unwrap_or_default(),
                    body: item
                        .get("changes")
                        .and_then(|c| c.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|c| {
                                    c.get("unified_diff")
                                        .or_else(|| c.get("diff"))
                                        .and_then(|d| d.as_str())
                                })
                                .collect::<Vec<_>>()
                                .join("\n")
                        })
                        .filter(|s| !s.is_empty()),
                }),
                "mcp_tool_call" | "web_search" | "custom_tool_call" => Some(StreamEvent::Tool {
                    name: it.into(),
                    detail: item
                        .get("tool")
                        .or_else(|| item.get("query"))
                        .and_then(|q| q.as_str())
                        .unwrap_or("")
                        .to_string(),
                    body: None,
                }),
                // codex item-level errors are non-fatal warnings (e.g. skills notice)
                "error" => Some(StreamEvent::info(
                    item.get("message")?.as_str()?.to_string(),
                )),
                _ => None,
            }
        }
        "error" => {
            let msg = v.get("message")?.as_str()?.to_string();
            // `Reconnecting... 2/5 (…)`: exec retrying a dropped stream (the
            // app-server marks the same notice `willRetry`), not the turn's
            // error — a turn that runs out of retries ends with `turn.failed`
            if msg.trim_start().starts_with("Reconnecting...") {
                return Some(StreamEvent::info(msg));
            }
            Some(classify_error(msg))
        }
        "turn.failed" => {
            let msg = v
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(|m| m.as_str())
                .unwrap_or("turn failed")
                .to_string();
            Some(classify_error(msg))
        }
        "turn.completed" => Some(StreamEvent::Done { ok: true }),
        _ => None,
    }
}

/// Pull the "code payload" out of a tool input object — file contents for
/// writes, replacement text for edits — so the UI can show live code.
pub(crate) fn tool_code_body(input: &Value) -> Option<String> {
    for key in [
        "content",
        "new_string",
        "newString",
        "new_source",
        "newSource",
        "code",
        "patch",
        "diff",
    ] {
        if let Some(s) = input.get(key).and_then(|v| v.as_str()) {
            if !s.is_empty() {
                return Some(s.chars().take(20_000).collect());
            }
        }
    }
    None
}

/// A text citation's page (`web_search_result_location` {url, title} — and
/// any other citation that names an http(s) `url`); None for document /
/// character locations, which name no page.
fn cited_source(c: Option<&Value>) -> Option<crate::model::Source> {
    let url = c?.get("url")?.as_str()?;
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) || url.len() > 2048 {
        return None;
    }
    let title = c?.get("title").and_then(|t| t.as_str()).unwrap_or("");
    Some(crate::model::Source { url: url.into(), title: one_line(title, 200) })
}

/// The code a Claude file-writing tool call carries (Write `content`, Edit
/// `new_string`, NotebookEdit `new_source`, MultiEdit every edit's
/// `new_string`); None for every other tool. `claude_partial` builds the
/// same body from the input while it still streams.
pub(crate) fn claude_file_body(name: &str, input: &Value) -> Option<String> {
    match name {
        "MultiEdit" => {
            let parts: Vec<&str> = input
                .get("edits")
                .and_then(|e| e.as_array())
                .into_iter()
                .flatten()
                .filter_map(|e| e.get("new_string").and_then(|s| s.as_str()))
                .filter(|s| !s.is_empty())
                .collect();
            (!parts.is_empty()).then(|| parts.join("\n").chars().take(20_000).collect())
        }
        "Write" | "Edit" | "NotebookEdit" => tool_code_body(input),
        _ => None,
    }
}

/// The pages of Claude Code's WebSearch result (probed on 2.1.289: the user
/// line's `tool_use_result` = {query, results: [{tool_use_id, content:
/// [{title, url}]}, "<the search model's text>"], …}): http(s) links only,
/// first seen first, at most 12. None = not a web search, or no page.
fn web_sources(result: Option<&Value>) -> Option<Vec<crate::model::Source>> {
    let results = result?.get("results")?.as_array()?;
    let mut out: Vec<crate::model::Source> = Vec::new();
    for r in results {
        for page in r.get("content").and_then(|c| c.as_array()).into_iter().flatten() {
            let Some(url) = page.get("url").and_then(|u| u.as_str()) else { continue };
            let lower = url.to_ascii_lowercase();
            if !(lower.starts_with("https://") || lower.starts_with("http://")) || url.len() > 2048 || out.iter().any(|s| s.url == url) {
                continue;
            }
            let title = page.get("title").and_then(|t| t.as_str()).unwrap_or("");
            out.push(crate::model::Source { url: url.into(), title: one_line(title, 200) });
            if out.len() == 12 {
                return Some(out);
            }
        }
    }
    (!out.is_empty()).then_some(out)
}

/// The text of a Claude-shaped `tool_result.content`: a string, or blocks
/// whose text parts are joined (image blocks become pictures:
/// `tool_result_images`; the CLI's own `[Image: source: <file>]` line after an
/// image, a path inside its config folder, is not output). None = empty.
fn tool_result_text(content: Option<&Value>) -> Option<String> {
    let text = match content? {
        Value::String(s) => s.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|b| match b.get("type").and_then(|t| t.as_str()) {
                Some("text") => b
                    .get("text")
                    .and_then(|t| t.as_str())
                    .filter(|t| !(t.starts_with("[Image: source: ") && t.ends_with(']') && !t.contains('\n')))
                    .map(String::from),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => return None,
    };
    (!text.trim().is_empty()).then_some(text)
}

/// The images a Claude-shaped `user` line's tool results carry: `image`
/// blocks `{source: {type: "base64", media_type, data}}` inside a
/// `tool_result.content` (probed on claude 2.1.289: `Read` of a PNG; MCP
/// tools' images come the same way). The line's `tool_use_result.file`
/// repeats the bytes and is not read. Not copied yet (`RawImage`).
fn tool_result_images(v: &Value) -> Vec<StreamEvent> {
    let mut out = Vec::new();
    for b in v.pointer("/message/content").and_then(|c| c.as_array()).into_iter().flatten() {
        if b.get("type").and_then(|t| t.as_str()) != Some("tool_result") {
            continue;
        }
        let tool_id = b.get("tool_use_id").and_then(|i| i.as_str()).map(String::from);
        for img in b.get("content").and_then(|c| c.as_array()).into_iter().flatten() {
            if img.get("type").and_then(|t| t.as_str()) != Some("image") {
                continue;
            }
            let src = img.get("source");
            if src.and_then(|s| s.get("type")).and_then(|t| t.as_str()) != Some("base64") {
                continue;
            }
            let Some(data) = src.and_then(|s| s.get("data")).and_then(|d| d.as_str()) else { continue };
            out.push(StreamEvent::RawImage {
                tool_id: tool_id.clone(),
                source: crate::model::ImageSource::Base64 { data: data.to_string() },
                alt: String::new(),
            });
        }
    }
    out
}

pub(crate) fn summarize_file_changes(changes: &Value) -> String {
    changes
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|c| {
                    let path = c.get("path")?.as_str()?;
                    let kind = c.get("kind").and_then(|k| k.as_str()).unwrap_or("edit");
                    Some(format!("{kind}: {path}"))
                })
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default()
}

/// Claude-shaped stream line → content events, one per text / tool_use
/// block: claude writes one block per line, but qwen groups every
/// consecutive block of a kind into one message (N parallel tool calls =
/// one line with N tool_use blocks).
/// Claude Code's `rate_limit_event` (undocumented, may change; as of 2.1.289):
/// `rate_limit_info {utilization, resetsAt, rateLimitType, unifiedWindows
/// {five_hour, seven_day: {utilization, resetsAt}}}` — utilization is the
/// fraction of the window used, resetsAt epoch seconds. With the per-window
/// block both windows are known; without it only the one the event is about.
/// The per-model weekly buckets and overage aren't windows the views name.
fn claude_rate_limits(v: &Value) -> Option<StreamEvent> {
    let info = v.get("rate_limit_info")?;
    let window = |w: &Value, minutes: i64| {
        let used = w.get("utilization").and_then(Value::as_f64)?;
        Some(Quota {
            window_minutes: minutes,
            used_percent: (used * 100.0).clamp(0.0, 100.0),
            resets_at: w.get("resetsAt").and_then(Value::as_i64).map(|n| n.to_string()),
        })
    };
    let unified = |k: &str, minutes| info.pointer(&format!("/unifiedWindows/{k}")).and_then(|w| window(w, minutes));
    let (five, seven) = (unified("five_hour", 300), unified("seven_day", 10080));
    let own = match info.get("rateLimitType").and_then(Value::as_str) {
        Some("five_hour") => window(info, 300),
        Some("seven_day") => window(info, 10080),
        _ => None,
    };
    match (five, seven) {
        (Some(primary), secondary) => Some(StreamEvent::RateLimits { primary, secondary }),
        (None, Some(primary)) => Some(StreamEvent::RateLimits { primary, secondary: None }),
        (None, None) => own.map(|primary| StreamEvent::RateLimits { primary, secondary: None }),
    }
}

/// A call's own line: the command, the path, the pattern, else its input.
fn claude_call_line(name: &str, input: &Value) -> String {
    let key = match name {
        "Bash" => "command",
        "Read" | "Write" | "Edit" | "MultiEdit" | "NotebookEdit" => "file_path",
        "Grep" | "Glob" => "pattern",
        _ => return serde_json::to_string(input).unwrap_or_default().chars().take(160).collect(),
    };
    input.get(key).and_then(|c| c.as_str()).unwrap_or("").to_string()
}

/// A refused call of the result's `permission_denials`, as its notice lists it
fn denied_call(d: &Value) -> crate::model::DeniedCall {
    let tool = d.get("tool_name").and_then(|t| t.as_str()).unwrap_or("?");
    let line = claude_call_line(tool, d.get("tool_input").unwrap_or(&Value::Null));
    let line = one_line(&line, 100);
    crate::model::DeniedCall {
        id: d.get("tool_use_id").and_then(|t| t.as_str()).map(String::from),
        what: if line.is_empty() || line == "null" || line == "{}" { one_line(tool, 40) } else if tool == "Bash" { line } else { format!("{} {line}", one_line(tool, 40)) },
    }
}

fn parse_claude(v: &Value) -> Vec<StreamEvent> {
    let Some(ty) = v.get("type").and_then(|t| t.as_str()) else {
        return Vec::new();
    };
    match ty {
        "system" if v.get("subtype").and_then(|s| s.as_str()) == Some("init") => {
            // (grok signed out prints `"session_id":""`: no session to resume)
            let mut out: Vec<StreamEvent> = ["session_id", "thread_id", "chat_id", "sessionId", "sessionID"]
                .iter()
                .find_map(|k| v.get(*k).and_then(|s| s.as_str()).filter(|s| !s.trim().is_empty()))
                .map(|id| StreamEvent::SessionStarted {
                    cli_session_id: id.to_string(),
                })
                .into_iter()
                .collect();
            // the skills and slash commands this account's CLI offers
            // (claude_commands.rs); the runner keeps them for Claude only
            let names = |k: &str| -> Vec<String> {
                v.get(k)
                    .and_then(|l| l.as_array())
                    .into_iter()
                    .flatten()
                    .filter_map(|n| n.as_str().map(String::from))
                    .collect()
            };
            let (skills, commands) = (names("skills"), names("slash_commands"));
            if !skills.is_empty() || !commands.is_empty() {
                out.push(StreamEvent::Commands { skills, commands, terminal: names("terminal_slash_commands") });
            }
            out
        }
        // background tasks, the CLI's phase, compaction, retries, refused tools
        "system" => crate::claude_tasks::parse_system(v),
        "rate_limit_event" => claude_rate_limits(v).into_iter().collect(),
        // the text of a failed API call (usage limit, auth…) is no reply:
        // the `result` line that follows reports it as the turn's error —
        // kept out of the transcript and the handoff's "last reply"
        "assistant" if claude_api_error(v) => Vec::new(),
        // a subagent's own lines (Task/Agent tool): what it does is its
        // step, never part of the reply or the turn's step list
        "assistant" if v.get("parent_tool_use_id").and_then(|p| p.as_str()).is_some() => {
            let parent = v.get("parent_tool_use_id").and_then(|p| p.as_str()).unwrap_or_default();
            let content = v.pointer("/message/content").and_then(|c| c.as_array());
            content
                .into_iter()
                .flatten()
                .filter_map(|b| match b.get("type").and_then(|t| t.as_str()) {
                    Some("tool_use") => {
                        let name = b.get("name").and_then(|n| n.as_str()).unwrap_or("tool");
                        let input = b.get("input").cloned().unwrap_or(Value::Null);
                        let detail = ["command", "file_path", "path", "pattern", "description", "url", "query"]
                            .iter()
                            .find_map(|k| input.get(*k).and_then(|x| x.as_str()))
                            .unwrap_or("");
                        Some(StreamEvent::SubagentStep {
                            id: parent.to_string(),
                            step: one_line(&format!("{name} {detail}"), 140),
                        })
                    }
                    _ => None,
                })
                .collect()
        }
        // a subagent's own tool results (its Read of a picture, its web
        // search): its work, not the main turn's rows, sources or images —
        // they named a call id the turn never had, and the runner made an
        // image row for it among the main steps. The main thread's result
        // for the Task / Agent call is what ends the subagent.
        "user" if v.get("parent_tool_use_id").and_then(|p| p.as_str()).is_some() => Vec::new(),
        // tool results the agent got back: the call's outcome and output
        // (a subagent's ends it). Probed on claude 2.1.289: `content` is the
        // text ("Exit code 2\na\nb" for a failed Bash) or text blocks
        "user" => {
            let mut out: Vec<StreamEvent> = v
                .pointer("/message/content")
                .and_then(|c| c.as_array())
                .into_iter()
                .flatten()
                .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("tool_result"))
                .filter_map(|b| {
                    Some(StreamEvent::ToolEnd {
                        id: b.get("tool_use_id")?.as_str()?.to_string(),
                        ok: b.get("is_error").and_then(|e| e.as_bool()) != Some(true),
                        output: tool_result_text(b.get("content")),
                        exit_code: None,
                        duration_ms: None,
                    })
                })
                .collect();
            // a web search's pages ride beside its result (one per line)
            if let (Some(StreamEvent::ToolEnd { id, .. }), Some(items)) = (out.first(), web_sources(v.get("tool_use_result"))) {
                let id = id.clone();
                out.push(StreamEvent::Sources { id, items });
            }
            // a task-list tool's result (the runner only reads the ones whose
            // call it saw): the line's `tool_use_result` is the result of its
            // ONE tool_result. Sent when it has the task shapes (`task` /
            // `tasks` / `taskId`) or the result's text reads like one, so no
            // other tool's result travels along.
            let ends: Vec<(String, bool, Option<String>)> = out
                .iter()
                .filter_map(|e| match e {
                    StreamEvent::ToolEnd { id, ok, output, .. } => Some((id.clone(), *ok, output.clone())),
                    _ => None,
                })
                .collect();
            if let [(id, ok, output)] = ends.as_slice() {
                let res = v.get("tool_use_result");
                let shaped = res.is_some_and(|r| r.get("task").is_some() || r.get("tasks").is_some() || r.get("taskId").is_some());
                let outcome = crate::task_list::outcome_of(res, output.as_deref());
                if shaped || outcome != crate::task_list::Outcome::Nothing {
                    out.push(StreamEvent::TaskResult { id: id.clone(), ok: *ok, outcome });
                }
            }
            out.extend(tool_result_images(v));
            out
        }
        "assistant" => {
            let Some(content) = v.pointer("/message/content").and_then(|c| c.as_array()) else {
                return Vec::new();
            };
            let mut out = Vec::new();
            for block in content {
                match block.get("type").and_then(|t| t.as_str()) {
                    Some("text") => {
                        let text = block.get("text").and_then(|t| t.as_str()).unwrap_or("");
                        if !text.trim().is_empty() {
                            out.push(StreamEvent::Text {
                                text: text.to_string(),
                            });
                        }
                    }
                    Some("tool_use") => {
                        let name = block.get("name").and_then(|n| n.as_str()).unwrap_or("tool");
                        let input = block.get("input").cloned().unwrap_or(Value::Null);
                        // `/code-review`'s report: the review itself, no row
                        if name == "ReportFindings" && input.get("findings").is_some_and(Value::is_array) {
                            out.push(StreamEvent::ReviewFindings { json: input.to_string() });
                            continue;
                        }
                        if let Some(plan) = todo_plan(name, &input) {
                            out.push(plan);
                            continue;
                        }
                        // the task list (TaskCreate / TaskUpdate / TaskList /
                        // TaskGet): the runner's board turns the call and its
                        // result into plan snapshots (task_list.rs); no row of
                        // its own, like TodoWrite
                        if let (Some(call), Some(id)) = (
                            crate::task_list::call_of(name, &input),
                            block.get("id").and_then(|i| i.as_str()).filter(|i| !i.is_empty()),
                        ) {
                            out.push(StreamEvent::TaskCall { id: id.to_string(), call });
                            continue;
                        }
                        // Claude Code's subagent tool (Task, renamed Agent)
                        if matches!(name, "Task" | "Agent") {
                            if let Some(id) = block.get("id").and_then(|i| i.as_str()) {
                                let s = |k: &str| input.get(k).and_then(|x| x.as_str()).unwrap_or("");
                                let description = match s("description") {
                                    "" => one_line(s("prompt"), 90),
                                    d => one_line(d, 90),
                                };
                                out.push(StreamEvent::Subagent {
                                    id: id.to_string(),
                                    name: match s("subagent_type") {
                                        "" => "agent".to_string(),
                                        t => t.to_string(),
                                    },
                                    description,
                                });
                            }
                        }
                        let detail = claude_call_line(name, &input);
                        let body = claude_file_body(name, &input);
                        out.push(match block.get("id").and_then(|i| i.as_str()) {
                            Some(id) if !id.is_empty() => StreamEvent::ToolStart {
                                id: id.into(),
                                name: name.into(),
                                detail,
                                body,
                            },
                            _ => StreamEvent::Tool {
                                name: name.into(),
                                detail,
                                body,
                            },
                        });
                    }
                    _ => {}
                }
            }
            out
        }
        "result" => {
            let is_err = v.get("is_error").and_then(|e| e.as_bool()).unwrap_or(false);
            let mut out = Vec::new();
            // when the sign-in ends: kept on the account for its warning
            if let Some(at) = v
                .get("credential_expires_at")
                .and_then(Value::as_str)
                .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
            {
                out.push(StreamEvent::LoginExpires { at: at.timestamp() });
            }
            // Auto couldn't check some actions, so they didn't run; Claude went
            // on and answered, but the result says `is_error` (2.1.337 on) and
            // its text is that answer, no error's
            let refused: Vec<&Value> = v.get("permission_denials").and_then(Value::as_array).into_iter().flatten().collect();
            let no_verdict = |d: &Value| d.get("auto_mode_unchecked").is_some_and(|x| !x.is_null());
            let calls = |of: &dyn Fn(&Value) -> bool| refused.iter().filter(|d| of(d)).map(|d| denied_call(d)).collect::<Vec<_>>();
            let unchecked = match v.get("subtype").and_then(Value::as_str) {
                Some("success") if is_err => calls(&no_verdict),
                _ => Vec::new(),
            };
            if !unchecked.is_empty() {
                out.push(StreamEvent::DeniedCalls { calls: unchecked.clone(), unchecked: true });
            }
            let rest = calls(&|d| unchecked.is_empty() || !no_verdict(d));
            if !rest.is_empty() {
                out.push(StreamEvent::DeniedCalls { calls: rest, unchecked: false });
            }
            out.push(if is_err && unchecked.is_empty() {
                let text = result_error_text(v);
                if claude_other_sign_in(&text) {
                    StreamEvent::Error { message: format!("{OTHER_SIGN_IN}\n\n{text}") }
                } else {
                    classify_error(text)
                }
            } else {
                StreamEvent::Done { ok: true }
            });
            out
        }
        _ => Vec::new(),
    }
}

/// The prompt of a Claude review: the bare
/// `/code-review` command at medium effort, aimed at the session's changed
/// files (paths a command line can't misread: no whitespace, no leading
/// dash, at most 40). None: the CLI reviews the branch against the default
/// branch plus the working tree.
///
/// `minor`: small remarks and problems older than the change as well, which
/// the command leaves out on its newer models since 2.1.352 (the caller asks
/// for them only there: an older one shows them by itself).
pub fn review_prompt(paths: &[String], minor: bool) -> String {
    let mut words = vec!["/code-review medium"];
    if minor {
        words.push("--include-nits --include-pre-existing");
    }
    words.extend(
        paths
            .iter()
            .map(|p| p.trim())
            .filter(|p| !p.is_empty() && !p.starts_with('-') && !p.chars().any(char::is_whitespace))
            .take(40),
    );
    words.join(" ")
}

/// First line of `s`, at most `max` characters (… when cut).
pub(crate) fn one_line(s: &str, max: usize) -> String {
    let line = s.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("").trim();
    if line.chars().count() <= max {
        return line.to_string();
    }
    let mut out: String = line.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

pub(crate) fn classify_error(msg: String) -> StreamEvent {
    if is_limit_message(&msg) {
        StreamEvent::UsageLimit { message: msg }
    } else {
        StreamEvent::Error { message: msg }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Probed on 2.1.332: `/code-review` reports its
    /// findings with a ReportFindings tool call; the call is the review
    #[test]
    fn a_claude_review_arrives_as_its_findings() {
        let line = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_1","name":"ReportFindings","input":{"level":"medium","findings":[{"file":"a.txt","line":2,"summary":"b is wrong","short_summary":"b wrong","failure_scenario":"reading b fails","severity":"important","category":"correctness"}]}}]}}"#;
        let evs = parse_event(Provider::Claude, line);
        let json = evs.iter().find_map(|e| match e { StreamEvent::ReviewFindings { json } => Some(json.clone()), _ => None }).expect("findings");
        let v: Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["findings"][0]["severity"], "important");
        assert!(review_prompt(&["src/a.ts".into(), "has space.ts".into(), "-flag".into()], false).starts_with("/code-review medium src/a.ts"));
        assert!(!review_prompt(&["has space.ts".into()], false).contains("space"));
        assert!(!review_prompt(&["-flag".into()], false).contains("-flag"));
        assert_eq!(review_prompt(&[], false), "/code-review medium");
        assert_eq!(review_prompt(&["a.ts".into()], true), "/code-review medium --include-nits --include-pre-existing a.ts");
    }

    /// Claude's subagent progress summaries are off
    /// (Renviel shows the steps itself), and a subagent effort is passed when set
    #[test]
    fn claude_subagents_get_their_own_effort() {
        let p: Profile = serde_json::from_value(serde_json::json!({"id": "c", "label": "c", "provider": "claude", "created_at": 0})).unwrap();
        let mut settings = Settings::default();
        let get = |ops: &[EnvOp], k: &str| ops.iter().find_map(|o| match o { EnvOp::Set(n, v) if n == k => Some(v.to_string_lossy().into_owned()), _ => None });
        let ops = cli_env_ops_with(&p, &settings, None);
        assert_eq!(get(&ops, "CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES").as_deref(), Some("1"));
        assert_eq!(get(&ops, "CLAUDE_CODE_SUBAGENT_EFFORT"), None);
        settings.efforts.insert(crate::model::SUBAGENT_EFFORT_KEY.into(), "low".into());
        assert_eq!(get(&cli_env_ops_with(&p, &settings, None), "CLAUDE_CODE_SUBAGENT_EFFORT").as_deref(), Some("low"));
        // only Claude's own levels
        settings.efforts.insert(crate::model::SUBAGENT_EFFORT_KEY.into(), "turbo".into());
        assert_eq!(get(&cli_env_ops_with(&p, &settings, None), "CLAUDE_CODE_SUBAGENT_EFFORT"), None);
        let codex: Profile = serde_json::from_value(serde_json::json!({"id": "x", "label": "x", "provider": "codex", "created_at": 0})).unwrap();
        assert_eq!(get(&cli_env_ops_with(&codex, &settings, None), "CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES"), None);
    }

    /// A Claude result line says when the sign-in
    /// ends (probed on 2.1.326: `credential_expires_at`, ISO 8601)
    #[test]
    fn a_result_line_carries_the_sign_ins_end() {
        let line = r#"{"type":"result","subtype":"success","is_error":false,"result":"ok","credential_expires_at":"2026-12-02T10:00:00.000Z"}"#;
        let evs = parse_event(Provider::Claude, line);
        assert!(evs.iter().any(|e| matches!(e, StreamEvent::LoginExpires { at } if *at == 1_796_205_600)), "{evs:?}");
        assert!(evs.iter().any(|e| matches!(e, StreamEvent::Done { ok: true })));
        let bare = r#"{"type":"result","subtype":"success","is_error":false,"result":"ok"}"#;
        assert!(!parse_event(Provider::Claude, bare).iter().any(|e| matches!(e, StreamEvent::LoginExpires { .. })));
    }

    /// Codex 0.172 words an API key / project /
    /// organization spend limit as "has reached its spend limit" (0.169 said
    /// "Quota exceeded…"): it is still a limit, so the limit card offers
    /// another provider instead of a plain error. Wording captured from the
    /// real binary against a fake server answering 429.
    #[test]
    fn a_spend_limit_is_a_usage_limit() {
        for who in ["key", "project", "organization"] {
            let msg = format!("Your API {who} has reached its spend limit.");
            assert!(is_limit_message(&msg), "{msg}");
            assert!(matches!(classify_error(msg), StreamEvent::UsageLimit { .. }));
        }
        // still limits on 0.172
        for m in ["Quota exceeded. Check your plan and billing details.", "exceeded retry limit, last status: 429 Too Many Requests"] {
            assert!(is_limit_message(m), "{m}");
        }
        // a sentence that only mentions spending isn't one
        assert!(!is_limit_message("Spend less time on setup: run the tests first."));
    }
    use crate::model::{ChatMsg, Profile, Session};

    fn ev(provider: Provider, line: &str) -> Vec<StreamEvent> {
        parse_event(provider, line)
    }

    fn path_of(cmd: &std::process::Command) -> Option<Option<std::ffi::OsString>> {
        cmd.get_envs().find(|(k, _)| is_path_key(k)).map(|(_, v)| v.map(|v| v.to_os_string()))
    }

    /// The PATH an install changes at runtime lives in Renviel's own slot, not
    /// the process environment (setenv beside a getenv on another thread is
    /// undefined on macOS), and every chokepoint hands it to the child.
    /// The PATH walk finds what `which` finds, without a process
    #[cfg(not(target_os = "windows"))]
    #[test]
    fn path_lookup_is_which_in_rust() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("rv-which-{}", std::process::id()));
        let (a, b, c) = (root.join("a"), root.join("b"), root.join("c"));
        for d in [&a, &b, &c] {
            std::fs::create_dir_all(d).unwrap();
        }
        // a: not executable; b: a folder of that name; c: the real one, and a link to it in b2
        std::fs::write(a.join("tool"), "x").unwrap();
        std::fs::create_dir_all(b.join("tool")).unwrap();
        std::fs::write(c.join("tool"), "x").unwrap();
        std::fs::set_permissions(c.join("tool"), std::fs::Permissions::from_mode(0o755)).unwrap();
        let link = root.join("l");
        std::fs::create_dir_all(&link).unwrap();
        let _ = std::os::unix::fs::symlink(c.join("tool"), link.join("tool"));
        let path = std::env::join_paths([&a, &b, &c]).unwrap();
        assert_eq!(super::search_path_unix("tool", &path), Some(c.join("tool")));
        let path = std::env::join_paths([&link, &c]).unwrap();
        assert_eq!(super::search_path_unix("tool", &path), Some(link.join("tool")));
        assert_eq!(super::search_path_unix("nope", &path), None);
        // the same answer as /usr/bin/which for a real tool
        let real = std::process::Command::new(["/usr/bin/", "which"].concat()).arg("git").output().unwrap();
        let want = String::from_utf8_lossy(&real.stdout).trim().to_string();
        assert_eq!(super::search_path_unix("git", &std::env::var_os("PATH").unwrap()).map(|p| p.display().to_string()), Some(want));
        let src = include_str!("engine.rs");
        assert!(!src.contains(concat!("Command::new(\"/usr/bin/", "which\")")));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_turn_gets_no_stdin_unless_its_arm_pipes_one() {
        // tokio's Command has no stdin getter: the order in the source is the check.
        // Null first, before the arms, so a steered Claude turn and ACP can still pipe it
        let src = include_str!("engine.rs");
        let body = &src[src.find(concat!("pub fn build_command", "_with(")).unwrap()..];
        let null = body.find(concat!("cmd.stdin(Stdio::", "null());")).unwrap();
        let arms = body.find(concat!("match profile.", "provider {")).unwrap();
        assert!(null < arms);
        let piped = body.find(concat!(".stdin(Stdio::", "piped())")).unwrap();
        assert!(null < piped);
    }

    #[test]
    fn a_long_prompt_never_reaches_the_command_line() {
        let settings = Settings::default();
        let long = "- line \"q\"\n".repeat(4_000);
        let argv = |p: Provider, prompt: &str| -> Vec<String> {
            let mut session = test_session();
            session.cli_session_id = Some("0193b7c2-0000-7000-8000-000000000001".into());
            let c = build_command(Path::new("/bin/true"), &usage_profile(p, &std::env::temp_dir().join("renviel-long-prompt")), &session, &settings, prompt, &[]);
            c.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect()
        };
        for p in [Provider::Codex, Provider::Claude, Provider::OpenCode, Provider::Copilot, Provider::Grok, Provider::Pi] {
            let a = argv(p, &long);
            assert!(a.iter().map(String::len).sum::<usize>() < 4_000, "{p:?}");
            // the same flags as a short prompt's, apart from what says "read stdin"
            let short = argv(p, "go");
            let extra: Vec<&String> = a.iter().filter(|x| !short.contains(x)).collect();
            let gone: Vec<&String> = short.iter().filter(|x| !a.contains(x)).collect();
            match p {
                Provider::Codex => assert_eq!((extra, gone), (vec![&"-".to_string()], vec![&"go".to_string()])),
                Provider::Grok => assert_eq!((extra, gone), (vec![&"--verbatim".to_string()], vec![&"go".to_string()])),
                Provider::Copilot => assert_eq!((extra, gone), (vec![], vec![&"-p".to_string(), &"go".to_string()])),
                // never an argument: `opencode run` rewrites one with quotes
                Provider::OpenCode => assert_eq!((extra, gone, short.contains(&"go".to_string())), (vec![], vec![], false)),
                _ => assert_eq!((extra, gone), (vec![], vec![&"go".to_string()]), "{p:?}"),
            }
        }
    }

    #[test]
    fn child_path_reaches_the_children_without_touching_the_environment() {
        let before = std::env::var_os("PATH");
        // nothing changed since launch: children inherit, no PATH entry added
        assert_eq!(child_path(), before.clone().unwrap_or_default());
        let mut plain = std::process::Command::new("tool");
        no_console_window_std(&mut plain);
        assert_eq!(path_of(&plain), None);

        // a folder holding a program only the new PATH knows
        let dir = std::env::temp_dir().join(format!("renviel-path-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let probe = format!("renviel-path-probe-{}", std::process::id());
        let file = if cfg!(target_os = "windows") { dir.join(format!("{probe}.exe")) } else { dir.join(&probe) };
        std::fs::write(&file, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!(which(&probe), None);
        let new = std::env::join_paths(std::iter::once(dir.clone()).chain(std::env::split_paths(&before.clone().unwrap_or_default()))).unwrap();
        set_child_path(new.clone());

        assert_eq!(child_path(), new, "round trip");
        assert_eq!(std::env::var_os("PATH"), before, "the process environment is left alone");
        assert_eq!(which(&probe), Some(file.clone()), "lookups read the new value");

        let mut c = std::process::Command::new("tool");
        no_console_window_std(&mut c);
        assert_eq!(path_of(&c), Some(Some(new.clone())), "no_console_window_std");
        let mut t = Command::new("tool");
        no_console_window(&mut t);
        assert_eq!(path_of(t.as_std()), Some(Some(new.clone())), "no_console_window");
        assert_eq!(path_of(&base_std_command(Path::new("/usr/bin/tool"))), Some(Some(new.clone())), "base_std_command");
        assert_eq!(path_of(base_command(Path::new("/usr/bin/tool")).as_std()), Some(Some(new.clone())), "base_command");
        // a PATH the caller chose (or removed) itself stays
        let mut own = std::process::Command::new("tool");
        own.env("PATH", "/only/here");
        no_console_window_std(&mut own);
        assert_eq!(path_of(&own), Some(Some("/only/here".into())));
        let mut gone = std::process::Command::new("tool");
        gone.env_remove("PATH");
        no_console_window_std(&mut gone);
        assert_eq!(path_of(&gone), Some(None));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A plugin install holds only its account's lock: another account's turn
    /// takes its locks at once, and a turn waiting behind the install on the
    /// SAME account doesn't hold the global lock while it waits.
    /// A wait for a held account gives up when the turn is stopped, and the
    /// endpoint token is read before any lock
    #[test]
    fn a_stopped_turn_stops_waiting_for_its_account() {
        let id = format!("acct-wait-{}", std::process::id());
        let held = account_files_lock(&id);
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let s2 = stop.clone();
        let id2 = id.clone();
        let t = std::thread::spawn(move || account_files_lock_unless(&id2, || s2.load(std::sync::atomic::Ordering::SeqCst)).is_some());
        std::thread::sleep(std::time::Duration::from_millis(250));
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(!t.join().unwrap(), "it waited on");
        drop(held);
        assert!(account_files_lock_unless(&id, || true).is_some(), "a free account is taken even when stopping");
        let src = include_str!("../src/main.rs");
        let f = &src[src.find("async fn build_run_command_off(").unwrap()..];
        let f = &f[..f.find("\n}\n").unwrap()];
        let (wait, sync, token, global) = (
            f.find("account_files_lock_unless(").unwrap(),
            f.find("setup_sync::auto_sync(").unwrap(),
            f.find("engine::with_token_read(").unwrap(),
            f.find("engine::mcp_files_lock()").unwrap(),
        );
        assert!(wait < sync && sync < token && token < global, "{f}");
        assert!(!f.contains("files_locks("), "{f}");
    }

    #[test]
    fn a_plugin_run_holds_only_its_own_account() {
        use std::sync::mpsc;
        use std::time::Duration;
        let pid = std::process::id();
        let (a, b) = (format!("locktest-a-{pid}"), format!("locktest-b-{pid}"));
        let plugin = account_files_lock(&a);

        // another account: both locks, no wait
        let (tx, rx) = mpsc::channel();
        let b2 = b.clone();
        std::thread::spawn(move || {
            let _l = files_locks(&b2);
            tx.send(()).unwrap();
        });
        rx.recv_timeout(Duration::from_secs(5)).expect("another account's turn waited for the plugin run");

        // the same account waits (and a sweep skips it for now)
        assert!(try_files_locks(&a).is_none());
        let (tx, rx) = mpsc::channel();
        let a2 = a.clone();
        let waiter = std::thread::spawn(move || {
            let _l = files_locks(&a2);
            tx.send(()).unwrap();
        });
        std::thread::sleep(Duration::from_millis(100));
        assert!(rx.try_recv().is_err(), "the same account's turn didn't wait");
        // ... without holding the global lock meanwhile
        let (gtx, grx) = mpsc::channel();
        std::thread::spawn(move || {
            let _g = mcp_files_lock();
            gtx.send(()).unwrap();
        });
        grx.recv_timeout(Duration::from_secs(5)).expect("a waiting turn held the global lock");

        drop(plugin);
        rx.recv_timeout(Duration::from_secs(5)).expect("the waiting turn never got its locks");
        waiter.join().unwrap();
        assert!(try_files_locks(&a).is_some());
    }

    // ---------- codex ----------

    /// lines captured from codex-cli 0.160.0 `exec --json` (a fake Responses
    /// API asked it to run `printf 'line1\nline2\n'; exit 3`)
    #[test]
    fn codex_exec_command_has_one_id_from_start_to_end() {
        let started = r#"{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"/bin/zsh -lc \"printf 'line1\\\\nline2\\\\n'; exit 3\"","aggregated_output":"","exit_code":null,"status":"in_progress"}}"#;
        let done = r#"{"type":"item.completed","item":{"id":"item_1","type":"command_execution","command":"/bin/zsh -lc \"printf 'line1\\\\nline2\\\\n'; exit 3\"","aggregated_output":"line1\nline2\n","exit_code":3,"status":"failed"}}"#;
        let e = ev(Provider::Codex, started);
        assert!(matches!(e.as_slice(), [StreamEvent::ToolStart { id, name, .. }] if id == "item_1" && name == "command"), "{e:?}");
        let e = ev(Provider::Codex, done);
        assert!(matches!(&e[0], StreamEvent::ToolStart { id, .. } if id == "item_1"));
        assert!(matches!(&e[1], StreamEvent::ToolEnd { id, ok: false, output: Some(o), exit_code: Some(3), .. } if id == "item_1" && o == "line1\nline2\n"));
        // an update in between is the same call, still running
        let upd = started.replace("item.started", "item.updated");
        assert!(matches!(ev(Provider::Codex, &upd).as_slice(), [StreamEvent::ToolStart { .. }]));
        // a declined call says so and failed
        let declined = r#"{"type":"item.completed","item":{"id":"item_4","type":"command_execution","command":"rm -rf x","aggregated_output":"","exit_code":null,"status":"declined"}}"#;
        let e = ev(Provider::Codex, declined);
        assert!(matches!(&e[0], StreamEvent::ToolStart { detail, .. } if detail == "rm -rf x (declined)"));
        assert!(matches!(&e[1], StreamEvent::ToolEnd { ok: false, output: None, .. }));
        // a completed exit 0 is ok
        let ok = r#"{"type":"item.completed","item":{"id":"item_5","type":"command_execution","command":"ls","aggregated_output":"a\n","exit_code":0,"status":"completed"}}"#;
        assert!(matches!(&ev(Provider::Codex, ok)[1], StreamEvent::ToolEnd { ok: true, exit_code: Some(0), .. }));
    }

    /// claude 2.1.289 with --include-partial-messages passes the API's
    /// citations_delta through (captured with FAKE_CITE on fake-anthropic)
    #[test]
    fn claude_citations_are_the_answers_sources() {
        let line = r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"citations_delta","citation":{"type":"web_search_result_location","url":"https://example.com/cited","title":"Cited page","cited_text":"The release is out.","encrypted_index":"e1"}}},"session_id":"s","parent_tool_use_id":null,"uuid":"u"}"#;
        let e = ev(Provider::Claude, line);
        assert!(matches!(e.as_slice(), [StreamEvent::Sources { id, items }] if id.is_empty() && items[0].url == "https://example.com/cited" && items[0].title == "Cited page"), "{e:?}");
        // a subagent's citation isn't the answer's; a document location names no page
        assert!(ev(Provider::Claude, &line.replace(r#""parent_tool_use_id":null"#, r#""parent_tool_use_id":"toolu_1""#)).is_empty());
        let doc = r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"citations_delta","citation":{"type":"char_location","document_title":"x","start_char_index":0}}},"parent_tool_use_id":null}"#;
        assert!(ev(Provider::Claude, doc).is_empty());
    }

    /// a WebSearch result line of claude 2.1.289 (the fake API answering its
    /// search request with the Messages API's web_search_tool_result blocks)
    #[test]
    fn claude_web_search_results_are_the_answers_sources() {
        let line = r#"{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_fake0001","type":"tool_result","content":"Web search results for query: renviel release. Links: [...]"}]},"parent_tool_use_id":null,"session_id":"s","tool_use_result":{"query":"renviel release","results":[{"tool_use_id":"srvtoolu_fake1","content":[{"title":"Result 1 for renviel release","url":"https://example.com/docs/1"},{"title":"Result 2","url":"https://example.com/docs/2"},{"title":"again","url":"https://example.com/docs/1"},{"title":"bad","url":"javascript:alert(1)"}]},"Two pages match."],"durationSeconds":0.01,"searchCount":1}}"#;
        let e = ev(Provider::Claude, line);
        assert!(matches!(&e[0], StreamEvent::ToolEnd { id, ok: true, .. } if id == "toolu_fake0001"));
        let StreamEvent::Sources { id, items } = &e[1] else { panic!("{e:?}") };
        assert_eq!(id, "toolu_fake0001");
        assert_eq!(items.iter().map(|s| s.url.as_str()).collect::<Vec<_>>(), ["https://example.com/docs/1", "https://example.com/docs/2"]);
        assert_eq!(items[0].title, "Result 1 for renviel release");
        // a Bash result has none
        let bash = r#"{"type":"user","message":{"content":[{"tool_use_id":"t","type":"tool_result","content":"ok","is_error":false}]},"tool_use_result":{"stdout":"ok","stderr":""}}"#;
        assert_eq!(ev(Provider::Claude, bash).len(), 1);
    }

    /// lines captured from claude 2.1.289 (fake Messages API, two Bash calls)
    #[test]
    fn claude_tool_calls_carry_their_id_and_result() {
        let call = r#"{"type":"assistant","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-opus-5-5","content":[{"type":"tool_use","id":"toolu_fake0001","name":"Bash","input":{"command":"printf 'a\nb\n'; exit 2","description":"Run probe command"}}],"usage":{"input_tokens":120,"output_tokens":1}},"parent_tool_use_id":null,"session_id":"s"}"#;
        let e = ev(Provider::Claude, call);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::ToolStart { id, name, detail, .. } if id == "toolu_fake0001" && name == "Bash" && detail.starts_with("printf"))), "{e:?}");
        let failed = r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"Exit code 2\na\nb","is_error":true,"tool_use_id":"toolu_fake0001"}]},"parent_tool_use_id":null,"session_id":"s","tool_use_result":"Error: Exit code 2\na\nb"}"#;
        assert!(matches!(ev(Provider::Claude, failed).as_slice(), [StreamEvent::ToolEnd { id, ok: false, output: Some(o), .. }] if id == "toolu_fake0001" && o == "Exit code 2\na\nb"));
        let ok = r#"{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_fake0002","type":"tool_result","content":"ok","is_error":false}]},"parent_tool_use_id":null,"session_id":"s","tool_use_result":{"stdout":"ok","stderr":"","interrupted":false,"isImage":false,"noOutputExpected":false}}"#;
        assert!(matches!(ev(Provider::Claude, ok).as_slice(), [StreamEvent::ToolEnd { ok: true, output: Some(o), .. }] if o == "ok"));
        // text blocks are joined (an image shows as a picture, not as text;
        // one without base64 bytes is skipped), an empty result carries no output
        let blocks = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t3","content":[{"type":"text","text":"one"},{"type":"image","source":{}},{"type":"text","text":"two"}]}]}}"#;
        assert!(matches!(ev(Provider::Claude, blocks).as_slice(), [StreamEvent::ToolEnd { output: Some(o), .. }] if o == "one\ntwo"));
        let empty = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t4","content":""}]}}"#;
        assert!(matches!(ev(Provider::Claude, empty).as_slice(), [StreamEvent::ToolEnd { output: None, ok: true, .. }]));
    }

    /// claude 2.1.289 (`READ:[red.png]` against fake-anthropic.py): the user
    /// line of a `Read` of a 4×4 PNG, trimmed (session ids, uuid, timestamp).
    #[test]
    fn claude_tool_result_images() {
        let line = r#"{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_fake0001","type":"tool_result","content":[{"type":"image","source":{"type":"base64","data":"iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARwzEcQCukw/x0F8jngAAAABJRU5ErkJggg==","media_type":"image/png"}}]}]},"parent_tool_use_id":null,"session_id":"s","tool_use_result":{"type":"image","file":{"base64":"iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARwzEcQCukw/x0F8jngAAAABJRU5ErkJggg==","type":"image/png","originalSize":73,"dimensions":{"originalWidth":4,"originalHeight":4,"displayWidth":4,"displayHeight":4}}}}"#;
        let e = ev(Provider::Claude, line);
        assert!(matches!(&e[0], StreamEvent::ToolEnd { id, ok: true, output: None, .. } if id == "toolu_fake0001"), "{e:?}");
        assert_eq!(e.len(), 2, "one image, not two (tool_use_result repeats it)");
        let StreamEvent::RawImage { tool_id, source: crate::model::ImageSource::Base64 { data }, .. } = &e[1] else { panic!("{e:?}") };
        assert_eq!(tool_id.as_deref(), Some("toolu_fake0001"));
        assert!(data.starts_with("iVBORw0KGgo"));
        assert!(crate::agent_images::load(&crate::model::ImageSource::Base64 { data: data.clone() }).is_ok());
        // a source that is not base64 bytes (a URL) is skipped
        let url = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t5","content":[{"type":"image","source":{"type":"url","url":"https://x/y.png"}}]}]}}"#;
        assert!(!ev(Provider::Claude, url).iter().any(|x| matches!(x, StreamEvent::RawImage { .. })));
        // the same line from a Task subagent's thread is its own work: nothing
        // of it is the main turn's (no row end, no image row for an unknown id)
        let sub = line.replace(r#""parent_tool_use_id":null"#, r#""parent_tool_use_id":"toolu_task1""#);
        assert!(ev(Provider::Claude, &sub).is_empty(), "{:?}", ev(Provider::Claude, &sub));
    }

    /// An MCP server's screenshot through claude 2.1.289 (the fixture
    /// `scripts/fake-mcp-image.py`'s `take_screenshot`, called by fake-anthropic.py
    /// `TOOL:[mcp__shots__take_screenshot|{}]`): the user line, trimmed of ids and
    /// of the full `tool_use_result` copy. The CLI adds its own `[Image: source:
    /// <file>]` text block after the picture.
    #[test]
    fn claude_mcp_screenshot_is_a_picture_and_clean_output() {
        let line = r#"{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_fake0001","type":"tool_result","content":[{"type":"text","text":"Took a screenshot of the viewport."},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAGklEQVR4nGO4o6FBFcQwatCoQaMGjRpEGQIA3r3CEG0ftIUAAAAASUVORK5CYII="}},{"type":"text","text":"[Image: source: /h/.claude/projects/-w/186e10a2/tool-results/mcp-shots-blob-1791678182390-xzl026.png]"}]}]},"parent_tool_use_id":null,"session_id":"s","tool_use_result":[{"type":"text","text":"Took a screenshot of the viewport."}]}"#;
        let e = ev(Provider::Claude, line);
        assert_eq!(e.len(), 2, "{e:?}");
        assert!(
            matches!(&e[0], StreamEvent::ToolEnd { id, ok: true, output: Some(o), .. } if id == "toolu_fake0001" && o == "Took a screenshot of the viewport."),
            "the CLI's own file note isn't output: {e:?}"
        );
        let StreamEvent::RawImage { tool_id, source: crate::model::ImageSource::Base64 { data }, .. } = &e[1] else { panic!("{e:?}") };
        assert_eq!(tool_id.as_deref(), Some("toolu_fake0001"));
        assert!(crate::agent_images::load(&crate::model::ImageSource::Base64 { data: data.clone() }).is_ok());
        // a text result that merely quotes such a line mid-text stays
        let quoted = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t9","content":[{"type":"text","text":"see [Image: source: /x.png]\nmore"}]}]}}"#;
        assert!(matches!(ev(Provider::Claude, quoted).as_slice(), [StreamEvent::ToolEnd { output: Some(o), .. }] if o.contains("more")));
    }

    /// `codex exec --json` 0.155.1, same fixture and call as the app-server's
    /// test in codex_rpc.rs: one id from start to end, then the picture
    #[test]
    fn codex_exec_mcp_screenshot_is_a_picture() {
        let started = r#"{"type":"item.started","item":{"id":"item_1","type":"mcp_tool_call","server":"shots","tool":"take_screenshot","arguments":{},"result":null,"error":null,"status":"in_progress"}}"#;
        let e = ev(Provider::Codex, started);
        assert!(matches!(e.as_slice(), [StreamEvent::ToolStart { id, name, .. }] if id == "item_1" && name == "mcp_tool_call"), "{e:?}");
        let done = r#"{"type":"item.completed","item":{"id":"item_1","type":"mcp_tool_call","server":"shots","tool":"take_screenshot","arguments":{},"result":{"content":[{"type":"text","text":"Took a screenshot of the viewport."},{"type":"image","data":"iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAGklEQVR4nGO4o6FBFcQwatCoQaMGjRpEGQIA3r3CEG0ftIUAAAAASUVORK5CYII=","mimeType":"image/png"}],"structured_content":null},"error":null,"status":"completed"}}"#;
        let e = ev(Provider::Codex, done);
        assert!(matches!(&e[0], StreamEvent::ToolStart { id, .. } if id == "item_1"), "{e:?}");
        assert!(matches!(&e[1], StreamEvent::ToolEnd { id, ok: true, output: Some(o), .. } if id == "item_1" && o == "Took a screenshot of the viewport."), "{e:?}");
        assert!(matches!(&e[2], StreamEvent::RawImage { tool_id: Some(t), source: crate::model::ImageSource::Base64 { .. }, .. } if t == "item_1"), "{e:?}");
        assert_eq!(e.len(), 3);
        // an ordinary command carries none
        let cmd = r#"{"type":"item.completed","item":{"id":"item_2","type":"command_execution","command":"ls","aggregated_output":"a\n","exit_code":0,"status":"completed"}}"#;
        assert!(!ev(Provider::Codex, cmd).iter().any(|x| matches!(x, StreamEvent::RawImage { .. })));
    }

    /// Lines captured from claude 2.1.289 (fake Messages API, `TOOL:[Task…]`
    /// directives, CLAUDE_CODE_ENABLE_TODO_TOOLS=1), trimmed of ids and
    /// timestamps: two TaskCreate, a TaskUpdate that starts the first, a
    /// TaskUpdate of an unknown id, a TaskList. Through the parser and the
    /// runner's board they make ONE running list.
    #[test]
    fn claude_task_list_calls_make_plan_snapshots() {
        use crate::task_list::TaskBoard;
        let use_line = |id: &str, name: &str, input: &str| {
            format!(r#"{{"type":"assistant","message":{{"id":"msg_{id}","type":"message","role":"assistant","model":"claude-opus-5-5","content":[{{"type":"tool_use","id":"{id}","name":"{name}","input":{input}}}],"usage":{{"input_tokens":120,"output_tokens":1}}}},"parent_tool_use_id":null,"session_id":"s"}}"#)
        };
        let result_line = |id: &str, text: &str, structured: &str| {
            format!(r#"{{"type":"user","message":{{"role":"user","content":[{{"tool_use_id":"{id}","type":"tool_result","content":{text}}}]}},"parent_tool_use_id":null,"session_id":"s","tool_use_result":{structured}}}"#)
        };
        let script = [
            use_line("toolu_1", "TaskCreate", r#"{"subject":"Write parser","description":"d1","activeForm":"Writing parser"}"#),
            result_line("toolu_1", r#""Task #1 created successfully: Write parser""#, r#"{"task":{"id":"1","subject":"Write parser"}}"#),
            use_line("toolu_2", "TaskCreate", r#"{"subject":"Add tests","description":"d2"}"#),
            result_line("toolu_2", r#""Task #2 created successfully: Add tests""#, r#"{"task":{"id":"2","subject":"Add tests"}}"#),
            use_line("toolu_3", "TaskUpdate", r#"{"taskId":"1","status":"in_progress"}"#),
            result_line("toolu_3", r#""Updated task #1 status""#, r#"{"success":true,"taskId":"1","updatedFields":["status"],"statusChange":{"from":"pending","to":"in_progress"}}"#),
            use_line("toolu_4", "TaskUpdate", r#"{"taskId":"9","status":"completed"}"#),
            result_line("toolu_4", r#""Task not found""#, r#"{"success":false,"taskId":"9","updatedFields":[],"error":"Task not found"}"#),
            use_line("toolu_5", "TaskList", "{}"),
            result_line("toolu_5", r##""#1 [in_progress] Write parser\n#2 [pending] Add tests""##, r#"{"tasks":[{"id":"1","subject":"Write parser","status":"in_progress","blockedBy":[]},{"id":"2","subject":"Add tests","status":"pending","blockedBy":[]}]}"#),
        ];
        let mut board = TaskBoard::default();
        let mut plans: Vec<Vec<(String, String)>> = Vec::new();
        let mut rows = 0;
        for line in &script {
            for e in ev(Provider::Claude, line) {
                match e {
                    StreamEvent::TaskCall { id, call } => board.call(&id, call),
                    StreamEvent::TaskResult { id, ok, outcome } => {
                        if let Some(items) = board.result(&id, ok, outcome) {
                            plans.push(items.into_iter().map(|i| (i.text, i.status)).collect());
                        }
                    }
                    // no tool row, no plan of its own: the board owns them
                    StreamEvent::ToolStart { .. } | StreamEvent::Tool { .. } | StreamEvent::Plan { .. } => rows += 1,
                    _ => {}
                }
            }
        }
        assert_eq!(rows, 0, "the four tools leave no tool row");
        let p = |a: &[(&str, &str)]| a.iter().map(|(t, s)| (t.to_string(), s.to_string())).collect::<Vec<_>>();
        assert_eq!(
            plans,
            vec![
                p(&[("Write parser", "pending")]),
                p(&[("Write parser", "pending"), ("Add tests", "pending")]),
                p(&[("Write parser", "in_progress"), ("Add tests", "pending")]),
                // the unknown id and the TaskList that repeats the list changed nothing
            ]
        );
        // the other tools keep their rows, and TodoWrite still makes a Plan itself
        let bash = use_line("toolu_6", "Bash", r#"{"command":"ls"}"#);
        assert!(ev(Provider::Claude, &bash).iter().any(|e| matches!(e, StreamEvent::ToolStart { .. })));
        let todo = use_line("toolu_7", "TodoWrite", r#"{"todos":[{"content":"Add tests","status":"in_progress","activeForm":"Adding tests"}]}"#);
        assert!(ev(Provider::Claude, &todo).iter().any(|e| matches!(e, StreamEvent::Plan { .. })));
        // TaskStop ends a background task: it is no list call
        let stop = use_line("toolu_8", "TaskStop", r#"{"task_id":"b1"}"#);
        assert!(ev(Provider::Claude, &stop).iter().all(|e| !matches!(e, StreamEvent::TaskCall { .. })));
        // another tool's result carries no task result
        let ok = r#"{"type":"user","message":{"content":[{"tool_use_id":"t","type":"tool_result","content":"ok","is_error":false}]},"tool_use_result":{"stdout":"ok","stderr":""}}"#;
        assert!(ev(Provider::Claude, ok).iter().all(|e| !matches!(e, StreamEvent::TaskResult { .. })));
    }

    /// Compaction only with the person's yes (Settings.cli_auto_compact off, the
    /// default): Claude Code gets its own switch, Codex an unreachable limit on
    /// exec and app-server alike; switched on, neither is there.
    #[test]
    fn the_clis_own_auto_compaction_is_off_unless_allowed() {
        let session = test_session();
        let (_, profile, mut settings) = mcp_fixture(Provider::Claude, Path::new("/tmp"), None);
        let c = build_command_with(Path::new("/bin/true"), &profile, &session, &settings, "go", &[], false, TurnGuards::default());
        assert_eq!(env_of(&c, CLAUDE_NO_AUTO_COMPACT).as_deref(), Some("1"));
        // A deferred tool call never runs on the next turn's --resume
        assert_eq!(env_of(&c, CLAUDE_NO_DEFERRED_RESUME).as_deref(), Some("1"));
        settings.cli_auto_compact = true;
        let c = build_command_with(Path::new("/bin/true"), &profile, &session, &settings, "go", &[], false, TurnGuards::default());
        assert_eq!(env_of(&c, CLAUDE_NO_AUTO_COMPACT), None);
        let (_, profile, mut settings) = mcp_fixture(Provider::Codex, Path::new("/tmp"), None);
        let exec = build_command_with(Path::new("/bin/true"), &profile, &session, &settings, "go", &[], false, TurnGuards::default());
        assert!(args_of(&exec).iter().any(|a| a == CODEX_NO_AUTO_COMPACT), "{:?}", args_of(&exec));
        let rpc = build_app_server_command(Path::new("/bin/true"), &profile, &session, &settings, McpApproval::default());
        assert!(args_of(&rpc).iter().any(|a| a == CODEX_NO_AUTO_COMPACT), "{:?}", args_of(&rpc));
        settings.cli_auto_compact = true;
        let exec = build_command_with(Path::new("/bin/true"), &profile, &session, &settings, "go", &[], false, TurnGuards::default());
        assert!(!args_of(&exec).iter().any(|a| a.contains("auto_compact")));
    }

    /// The task-list tools are offered to a main Claude turn through the CLI's
    /// own switch and through nothing else: no flag, no allow rule.
    #[test]
    fn claude_task_list_switch_is_an_env_variable_only() {
        let session = test_session();
        for perm in ["default", "acceptEdits", "plan", "bypassPermissions"] {
            let (_, profile, settings) = mcp_fixture(Provider::Claude, Path::new("/tmp"), Some(perm));
            let build = |g: TurnGuards| build_command_with(Path::new("/bin/true"), &profile, &session, &settings, "go", &[], false, g);
            let off = build(TurnGuards::default());
            assert_eq!(env_of(&off, crate::task_list::ENABLE_ENV), None, "{perm}");
            let on = build(TurnGuards { task_list: true, ..Default::default() });
            assert_eq!(env_of(&on, crate::task_list::ENABLE_ENV).as_deref(), Some("1"), "{perm}");
            // nothing else changes: the same arguments, no allow rule for the tools
            assert_eq!(args_of(&on), args_of(&off), "{perm}");
            assert!(!args_of(&on).iter().any(|a| a.contains("Task")), "{perm}: {:?}", args_of(&on));
        }
        // only Claude reads it
        let (_, profile, settings) = mcp_fixture(Provider::Codex, Path::new("/tmp"), None);
        let c = build_command_with(Path::new("/bin/true"), &profile, &session, &settings, "go", &[], false, TurnGuards { task_list: true, ..Default::default() });
        assert_eq!(env_of(&c, crate::task_list::ENABLE_ENV), None);
    }

    #[test]
    fn codex_thread_started() {
        let e = ev(Provider::Codex, r#"{"type":"thread.started","thread_id":"t-123"}"#);
        assert!(matches!(
            e.as_slice(),
            [StreamEvent::SessionStarted { cli_session_id }] if cli_session_id == "t-123"
        ));
    }

    #[test]
    fn codex_agent_message() {
        let e = ev(Provider::Codex, r#"{"type":"item.completed","item":{"type":"agent_message","text":"hello"}}"#);
        assert!(matches!(
            e.as_slice(),
            [StreamEvent::Text { text }] if text == "hello"
        ));
    }

    #[test]
    fn codex_command_execution() {
        let e = ev(Provider::Codex, r#"{"type":"item.completed","item":{"type":"command_execution","command":"ls -la"}}"#);
        assert!(matches!(
            e.as_slice(),
            [StreamEvent::Tool { name, detail, .. }] if name == "command" && detail == "ls -la"
        ));
    }

    #[test]
    fn codex_file_change_body() {
        let e = ev(Provider::Codex, r#"{"type":"item.completed","item":{"type":"file_change","changes":[{"path":"a.rs","kind":"edit","unified_diff":"@@ -1 +1 @@\n-x\n+y"}]}}"#);
        match e.as_slice() {
            [StreamEvent::Tool { name, body, .. }] => {
                assert_eq!(name, "file_change");
                assert!(body.as_deref().unwrap_or("").contains("-x"));
            }
            other => panic!("expected single Tool, got {other:?}"),
        }
    }

    #[test]
    fn codex_token_count_context() {
        let e = ev(Provider::Codex, r#"{"type":"token_count","info":{"last_token_usage":{"total_tokens":5000},"model_context_window":272000}}"#);
        assert!(matches!(
            e.as_slice(),
            [StreamEvent::Context { used: 5000, window: 272000 }]
        ));
    }

    #[test]
    fn codex_rate_limits() {
        let e = ev(Provider::Codex, r#"{"type":"event","rate_limits":{"primary":{"used_percent":40,"window_minutes":300},"secondary":{"used_percent":10,"window_minutes":10080}}}"#);
        match e.as_slice() {
            [StreamEvent::RateLimits { primary, secondary }] => {
                assert_eq!(primary.used_percent, 40.0);
                assert!(secondary.is_some());
            }
            other => panic!("expected RateLimits, got {other:?}"),
        }
    }

    #[test]
    fn codex_usage_limit_classified() {
        let e = ev(Provider::Codex, r#"{"type":"turn.failed","error":{"message":"You've hit your usage limit"}}"#);
        assert!(matches!(e.as_slice(), [StreamEvent::UsageLimit { .. }]));
    }

    /// codex exec's notice that it retries a dropped stream is no error of
    /// the turn (it once showed as a red row mid-turn); a real error still is
    #[test]
    fn codex_reconnect_notices_are_info() {
        let e = ev(Provider::Codex, r#"{"type":"error","message":"Reconnecting... 2/5 (stream disconnected before completion: error sending request)"}"#);
        assert!(matches!(e.as_slice(), [StreamEvent::Info { message, .. }] if message.starts_with("Reconnecting... 2/5")), "{e:?}");
        let e = ev(Provider::Codex, r#"{"type":"error","message":"unexpected status 401 Unauthorized"}"#);
        assert!(matches!(e.as_slice(), [StreamEvent::Error { .. }]), "{e:?}");
    }

    #[test]
    fn codex_done() {
        let e = ev(Provider::Codex, r#"{"type":"turn.completed"}"#);
        assert!(matches!(e.as_slice(), [StreamEvent::Done { ok: true }]));
    }

    // ---------- claude ----------

    #[test]
    fn claude_init() {
        let e = ev(Provider::Claude, r#"{"type":"system","subtype":"init","session_id":"s-9"}"#);
        assert!(matches!(
            e.as_slice(),
            [StreamEvent::SessionStarted { cli_session_id }] if cli_session_id == "s-9"
        ));
    }

    #[test]
    fn claude_assistant_text() {
        let e = ev(Provider::Claude, r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hi there"}]}}"#);
        assert!(matches!(
            e.as_slice(),
            [StreamEvent::Text { text }] if text == "hi there"
        ));
    }

    #[test]
    fn plans_from_every_shape() {
        let items = |e: Vec<StreamEvent>| match e.into_iter().next() {
            Some(StreamEvent::Plan { items }) => items,
            other => panic!("not a plan: {:?}", other),
        };
        let c = items(ev(Provider::Codex, r#"{"type":"item.updated","item":{"type":"todo_list","items":[{"text":"Read code","completed":true},{"text":"Fix bug","completed":false}]}}"#));
        assert_eq!(c[0].status, "completed");
        assert_eq!(c[1].text, "Fix bug");
        let cl = items(ev(Provider::Claude, r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"TodoWrite","input":{"todos":[{"content":"Add tests","status":"in_progress","activeForm":"Adding tests"}]}}]}}"#));
        assert_eq!(cl[0].status, "in_progress");
        let oc = items(ev(Provider::OpenCode, r#"{"type":"tool_use","part":{"tool":"todowrite","state":{"input":{"todos":[{"content":"Ship","status":"pending"}]}}}}"#));
        assert_eq!(oc[0].text, "Ship");
    }

    #[test]
    fn claude_tool_bash() {
        let e = ev(Provider::Claude, r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"pwd"}}]}}"#);
        assert!(matches!(
            e.as_slice(),
            [StreamEvent::Tool { name, detail, .. }] if name == "Bash" && detail == "pwd"
        ));
    }

    #[test]
    fn claude_tool_write_body() {
        let e = ev(Provider::Claude, r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write","input":{"file_path":"/x.rs","content":"fn main(){}"}}]}}"#);
        match e.as_slice() {
            [StreamEvent::Tool { name, body, .. }] => {
                assert_eq!(name, "Write");
                assert!(body.as_deref().unwrap_or("").contains("fn main"));
            }
            other => panic!("expected Tool, got {other:?}"),
        }
    }

    #[test]
    fn claude_result_context_and_done() {
        let e = ev(Provider::Claude, r#"{"type":"result","modelUsage":{"sonnet":{"contextWindow":200000,"inputTokens":1000,"outputTokens":200}}}"#);
        assert_eq!(e.len(), 2);
        assert!(matches!(e[0], StreamEvent::Context { used: 1200, window: 200000 }));
        assert!(matches!(e[1], StreamEvent::Done { ok: true }));
    }

    #[test]
    fn claude_result_error() {
        let e = ev(Provider::Claude, r#"{"type":"result","is_error":true,"result":"rate limit reached"}"#);
        assert!(matches!(e.as_slice(), [StreamEvent::UsageLimit { .. }]));
    }

    fn usages(p: Provider, line: &str) -> Vec<(Option<String>, u64, u64, bool)> {
        ev(p, line)
            .into_iter()
            .filter_map(|e| match e {
                StreamEvent::Usage { id, input, output, turn, .. } => Some((id, input, output, turn)),
                _ => None,
            })
            .collect()
    }

    /// every streaming CLI's own usage numbers reach the runner, counted like
    /// the session files are (input = fresh + cache reads + cache writes)
    #[test]
    fn token_usage_from_each_stream_shape() {
        let claude = r#"{"type":"assistant","parent_tool_use_id":null,"message":{"id":"m1","content":[{"type":"text","text":"hi"}],"usage":{"input_tokens":3,"cache_read_input_tokens":1400,"cache_creation_input_tokens":100,"output_tokens":60}}}"#;
        assert_eq!(usages(Provider::Claude, claude), [(Some("m1".into()), 1503, 60, false)]);
        // a subagent's request and the client-built error line don't count
        let sub = claude.replace(r#""parent_tool_use_id":null"#, r#""parent_tool_use_id":"toolu_1""#);
        assert!(usages(Provider::Claude, &sub).is_empty());
        let synthetic = claude.replace(r#""id":"m1""#, r#""id":"m1","model":"<synthetic>""#);
        assert!(usages(Provider::Claude, &synthetic).is_empty());
        // partial messages: message_start opens the request, message_delta grows it
        assert_eq!(
            usages(Provider::Claude, r#"{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_start","message":{"id":"m2","usage":{"input_tokens":10,"cache_read_input_tokens":90,"output_tokens":1}}}}"#),
            [(Some("m2".into()), 100, 1, false)]
        );
        assert_eq!(
            usages(Provider::Claude, r#"{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_delta","usage":{"output_tokens":42}}}"#),
            [(None, 0, 42, false)]
        );
        assert_eq!(
            usages(Provider::Codex, r#"{"type":"turn.completed","usage":{"input_tokens":2000,"cached_input_tokens":1500,"output_tokens":300}}"#),
            [(None, 2000, 300, true)]
        );
        assert_eq!(
            usages(Provider::Grok, r#"{"type":"result","subtype":"success","is_error":false,"result":"ok","usage":{"inputTokens":50,"outputTokens":20,"cacheReadTokens":900,"cacheWriteTokens":50}}"#),
            [(None, 1000, 20, true)]
        );
        assert_eq!(
            usages(Provider::OpenCode, r#"{"type":"step_finish","part":{"id":"p1","tokens":{"input":100,"output":30,"reasoning":10,"cache":{"read":400,"write":0}}}}"#),
            [(Some("p1".into()), 500, 40, false)]
        );
        let cached = |p: Provider, line: &str| {
            ev(p, line).into_iter().find_map(|e| match e {
                StreamEvent::Usage { cached, .. } => Some(cached),
                _ => None,
            })
        };
        assert_eq!(cached(Provider::Claude, claude), Some(1400));
        assert_eq!(
            cached(Provider::Codex, r#"{"type":"turn.completed","usage":{"input_tokens":2000,"cached_input_tokens":1500,"output_tokens":300}}"#),
            Some(1500)
        );
        assert_eq!(
            cached(Provider::OpenCode, r#"{"type":"step_finish","part":{"id":"p1","tokens":{"input":100,"output":30,"cache":{"read":400,"write":0}}}}"#),
            Some(400)
        );
        // Codex's own turn end still ends the turn
        assert!(ev(Provider::Codex, r#"{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}"#)
            .iter()
            .any(|e| matches!(e, StreamEvent::Done { ok: true })));
    }

    /// Claude Code's subagents: the Task call starts one, its own lines are
    /// its steps (never the reply), the tool result ends it
    #[test]
    fn claude_subagents_are_tracked() {
        let start = ev(
            Provider::Claude,
            r#"{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"toolu_9","name":"Task","input":{"description":"Find the auth bug","prompt":"Look at src/auth","subagent_type":"general-purpose"}}]}}"#,
        );
        assert!(start.iter().any(|e| matches!(e, StreamEvent::ToolStart { id, name, .. } if id == "toolu_9" && name == "Task")));
        assert!(start.iter().any(|e| matches!(e,
            StreamEvent::Subagent { id, name, description }
                if id == "toolu_9" && name == "general-purpose" && description == "Find the auth bug")));
        let step = ev(
            Provider::Claude,
            r#"{"type":"assistant","parent_tool_use_id":"toolu_9","message":{"content":[{"type":"text","text":"Looking."},{"type":"tool_use","id":"t2","name":"Grep","input":{"pattern":"session"}}]}}"#,
        );
        assert!(matches!(step.as_slice(), [StreamEvent::SubagentStep { id, step }] if id == "toolu_9" && step == "Grep session"));
        let done = ev(
            Provider::Claude,
            r#"{"type":"user","parent_tool_use_id":null,"message":{"content":[{"type":"tool_result","tool_use_id":"toolu_9","content":"found it"}]}}"#,
        );
        assert!(matches!(done.as_slice(), [StreamEvent::ToolEnd { id, ok: true, .. }] if id == "toolu_9"));
    }

    #[test]
    fn grok_claude_shaped_streams() {
        let p = Provider::Grok;
        let e = ev(p, r#"{"type":"system","subtype":"init","session_id":"q-1"}"#);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::SessionStarted { cli_session_id } if cli_session_id == "q-1")));
        let e = ev(p, r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]},"session_id":"q-1"}"#);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::Text { text } if text == "hi")));
    }

    /// grok signed out prints its init / result with `"session_id":""`: no
    /// session to resume, whichever parser reads the line — a stored `""`
    /// made every later turn run `grok … -r ""`.
    #[test]
    fn an_empty_session_id_is_no_session() {
        let started = |e: &[StreamEvent]| e.iter().any(|x| matches!(x, StreamEvent::SessionStarted { .. }));
        for p in [Provider::Grok, Provider::Claude] {
            let e = ev(p, r#"{"type":"system","subtype":"init","session_id":"","model":"m"}"#);
            assert!(!started(&e), "{p:?}: {e:?}");
        }
        assert!(!started(&ev(Provider::OpenCode, r#"{"type":"text","sessionID":"","part":{"type":"text","text":"hi"}}"#)));
        // an empty key doesn't hide a real one
        let e = ev(Provider::OpenCode, r#"{"type":"text","sessionID":"","sessionId":"ses_2","part":{"type":"text","text":"hi"}}"#);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::SessionStarted { cli_session_id } if cli_session_id == "ses_2")), "{e:?}");
        // and one stored before this reads back as none
        let session = |id: serde_json::Value| -> Session {
            let mut v = serde_json::json!({"id": "s", "title": "t", "workdir": "/tmp", "profile_id": "p",
                "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0});
            if !id.is_null() {
                v["cli_session_id"] = id;
            }
            serde_json::from_value(v).unwrap()
        };
        assert_eq!(session(serde_json::json!("")).cli_session_id, None);
        assert_eq!(session(serde_json::json!("abc")).cli_session_id.as_deref(), Some("abc"));
        assert_eq!(session(serde_json::Value::Null).cli_session_id, None, "a session file without the key");
    }

    // ---------- opencode / generic ----------

    /// Regression: opencode stamps sessionID on EVERY event — an early
    /// return on the session key used to swallow all content after the
    /// first line.
    #[test]
    fn opencode_session_id_does_not_swallow_content() {
        let e = ev(Provider::OpenCode, r#"{"type":"text","sessionID":"ses_1","part":{"text":"chunk one"}}"#);
        assert_eq!(e.len(), 2);
        assert!(matches!(e[0], StreamEvent::SessionStarted { ref cli_session_id } if cli_session_id == "ses_1"));
        assert!(matches!(e[1], StreamEvent::Text { ref text } if text == "chunk one"));
    }

    #[test]
    fn opencode_tool_use() {
        let e = ev(Provider::OpenCode, r#"{"type":"tool_use","sessionID":"s","part":{"tool":"bash","state":{"input":{"command":"make"}}}}"#);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::Tool { name, .. } if name == "bash")));
    }

    /// The CLIs' own money numbers, on lines captured 2026-10-10 from the real
    /// binaries against the fake APIs (trimmed): claude 2.1.289's `result`
    /// (a first turn, the same session resumed, a turn that failed at the API,
    /// a model the CLI has no price for) and opencode 1.18.31's `step_finish`.
    #[test]
    fn the_clis_own_cost_is_read_from_real_lines() {
        let cost = |p: Provider, line: &str| ev(p, line).into_iter().find_map(|e| if let StreamEvent::Cost { id, usd, running, listed } = e { Some((id, usd, running, listed)) } else { None });
        let first = r#"{"session_id":"c4d50110","total_cost_usd":0.0006399999999999999,"usage":{"input_tokens":120,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":8},"modelUsage":{"claude-opus-5-5":{"inputTokens":120,"outputTokens":8,"cacheReadInputTokens":0,"cacheCreationInputTokens":0,"webSearchRequests":0,"costUSD":0.0006399999999999999,"contextWindow":1000000,"maxOutputTokens":128000,"thinkingTokens":0,"canonicalModel":"claude-opus-5-5","provider":"firstParty","costBasis":"list"}},"is_error":false,"num_turns":1,"subtype":"success","result":"noted","type":"result"}"#;
        assert_eq!(cost(Provider::Claude, first), Some((None, 0.0006399999999999999, true, true)));
        // resumed: the total (and modelUsage) holds the first turn too, `usage` only this one
        let resumed = r#"{"session_id":"c4d50110","total_cost_usd":0.00268,"usage":{"input_tokens":240,"output_tokens":54},"modelUsage":{"claude-opus-5-5":{"inputTokens":360,"outputTokens":62,"costUSD":0.00268,"contextWindow":1000000,"canonicalModel":"claude-opus-5-5","provider":"firstParty","costBasis":"list"}},"is_error":false,"num_turns":2,"subtype":"success","result":"All done: hi","type":"result"}"#;
        assert_eq!(cost(Provider::Claude, resumed), Some((None, 0.00268, true, true)));
        // failed at the API (401, ten retries): the total it started with, no basis on the restored entry
        let failed = r#"{"stop_reason":"stop_sequence","session_id":"c4d50110","total_cost_usd":0.00268,"usage":{"input_tokens":0,"output_tokens":0},"modelUsage":{"claude-opus-5-5":{"inputTokens":360,"outputTokens":62,"costUSD":0.00268,"contextWindow":1000000,"maxOutputTokens":128000}},"terminal_reason":"api_error","is_error":true,"num_turns":1,"subtype":"success","type":"result"}"#;
        assert_eq!(cost(Provider::Claude, failed), Some((None, 0.00268, true, false)));
        // a model the CLI doesn't know is priced with a guess, and it says so
        let guessed = r#"{"session_id":"7d1","total_cost_usd":0.00062,"modelUsage":{"totally-unknown-model-9":{"inputTokens":120,"outputTokens":7,"costUSD":0.00062,"contextWindow":200000,"canonicalModel":"totally-unknown-model-9","provider":"firstParty","costBasis":"unknown"}},"is_error":false,"subtype":"success","result":"x","type":"result"}"#;
        assert_eq!(cost(Provider::Claude, guessed), Some((None, 0.00062, true, false)));
        // the same field on another Claude-shaped CLI's result was never captured: not read
        assert_eq!(cost(Provider::Grok, first), None);

        let step = r#"{"type":"step_finish","timestamp":1791639345932,"sessionID":"ses_ed9f92af1ffeyIdyqHqrbmeFHv","part":{"id":"prt_12606db01001T1aKYM0Im5UYvU","reason":"tool-calls","messageID":"msg_12606d6960016oTbWZL8NaBCDe","sessionID":"ses_ed9f92af1ffeyIdyqHqrbmeFHv","type":"step-finish","tokens":{"total":138,"input":120,"output":18,"reasoning":0,"cache":{"write":0,"read":0}},"cost":0.00063}}"#;
        assert_eq!(cost(Provider::OpenCode, step), Some((Some("prt_12606db01001T1aKYM0Im5UYvU".into()), 0.00063, false, true)));
        // the tokens still arrive beside it
        assert!(ev(Provider::OpenCode, step).iter().any(|e| matches!(e, StreamEvent::Usage { input: 120, output: 18, .. })));
        // a model the catalog holds no rate for reports 0: free, a plan and "unknown" look alike
        let unpriced = r#"{"type":"step_finish","sessionID":"ses_ed9f91867ffec71AJ5DHoDocZk","part":{"id":"prt_12606ecff00154hmqfI7NZraEC","reason":"tool-calls","type":"step-finish","tokens":{"total":138,"input":120,"output":18,"reasoning":0,"cache":{"write":0,"read":0}},"cost":0}}"#;
        assert_eq!(cost(Provider::OpenCode, unpriced), None);
        // codex 0.160.0's turn.completed carries tokens and no money
        assert_eq!(cost(Provider::Codex, r#"{"type":"turn.completed","usage":{"input_tokens":240,"cached_input_tokens":200,"cache_write_input_tokens":0,"output_tokens":24,"reasoning_output_tokens":0}}"#), None);
    }

    #[test]
    fn opencode_step_finish_tokens() {
        let e = ev(Provider::OpenCode, r#"{"type":"step_finish","part":{"tokens":{"input":100,"output":50},"contextWindow":128000}}"#);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::Context { used: 150, window: 128000 })));
        // the fill comes before the reading, as Claude's does: the runner
        // reads the Context with this step's fill, not the step before's
        let fill = e.iter().position(|x| matches!(x, StreamEvent::ContextFill { used: 150 })).expect("a fill");
        let ctx = e.iter().position(|x| matches!(x, StreamEvent::Context { .. })).unwrap();
        assert!(fill < ctx, "{e:?}");
    }

    /// opencode 1.18.31's real step_finish names no window: its fill still
    /// arrives (input + cache + output, the reasoning not re-sent), for the
    /// side question's size check; other CLIs' lines and empty counts give none.
    #[test]
    fn opencode_step_finish_fills_the_context() {
        let step = r#"{"type":"step_finish","sessionID":"ses_1","part":{"id":"prt_1","type":"step-finish","tokens":{"total":538,"input":120,"output":18,"reasoning":7,"cache":{"write":100,"read":300}},"cost":0}}"#;
        let e = ev(Provider::OpenCode, step);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::ContextFill { used: 538 })), "{e:?}");
        assert!(!e.iter().any(|x| matches!(x, StreamEvent::Context { .. })), "no window, no reading");
        assert!(!ev(Provider::Copilot, step).iter().any(|x| matches!(x, StreamEvent::ContextFill { .. })));
        let empty = r#"{"type":"step_finish","part":{"tokens":{"input":0,"output":0}}}"#;
        assert!(!ev(Provider::OpenCode, empty).iter().any(|x| matches!(x, StreamEvent::ContextFill { .. })));
    }

    #[test]
    fn opencode_reasoning() {
        let e = ev(Provider::OpenCode, r#"{"type":"reasoning","part":{"text":"thinking…"}}"#);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::Reasoning { .. })));
    }

    // ---------- copilot ----------

    /// Lines as copilot 1.0.129 printed them (offline, a stand-in model): only
    /// the answer, the thinking, the calls and the errors reach the chat.
    #[test]
    fn copilot_shows_only_what_the_model_said_and_did() {
        for quiet in [
            r#"{"type":"user.message","data":{"content":"go","transformedContent":"<current_datetime>x</current_datetime>\n\ngo"}}"#,
            r#"{"type":"instruction.update","data":{"content":"<system_reminder>\nYou are *not* operating in a sandboxed environment\n</system_reminder>","authority":"runtime"}}"#,
            r#"{"type":"session.tools_updated","data":{"model":"m"},"ephemeral":true}"#,
            r#"{"type":"assistant.message_delta","data":{"messageId":"1","deltaContent":"sub says"},"agentId":"a1","ephemeral":true}"#,
            r#"{"type":"assistant.message","data":{"content":"","toolRequests":[{"toolCallId":"c","name":"bash"}]}}"#,
            r#"{"type":"assistant.message","data":{"content":"sub says hi"},"agentId":"a1"}"#,
            r#"{"type":"assistant.turn_retry","data":{"turnId":"0","reason":"transient_auth_error"}}"#,
            r#"{"type":"model.call_failure","data":{"statusCode":401,"error":"x"}}"#,
            r#"{"type":"session.info","data":{"infoType":"model_retry","message":"Request failed. Retrying..."}}"#,
            r#"{"type":"session.mcp_server_status_changed","data":{"serverName":"broken","status":"pending"}}"#,
            r#"{"type":"something.new","data":{"text":"not the answer","error":"nor a failure"}}"#,
        ] {
            assert!(ev(Provider::Copilot, quiet).is_empty(), "{quiet}");
        }
        assert!(matches!(&ev(Provider::Copilot, r#"{"type":"assistant.reasoning","data":{"content":"I think"}}"#)[..], [StreamEvent::Reasoning { text }] if text == "I think"));
        assert!(matches!(&ev(Provider::Copilot, r#"{"type":"assistant.message_delta","data":{"messageId":"1","deltaContent":"All "},"ephemeral":true}"#)[..], [StreamEvent::TextDelta { text }] if text == "All "));
        // a server that didn't start doesn't fail the turn
        let e = ev(Provider::Copilot, r#"{"type":"session.mcp_server_status_changed","data":{"serverName":"broken","status":"failed","error":"failed to spawn MCP server process","errorClassification":"os_not_found"}}"#);
        assert!(matches!(&e[..], [StreamEvent::Info { message, detail: Some(d) }] if message.contains("broken") && d.contains("mcp_failed") && d.contains("failed to spawn")), "{e:?}");
        let e = ev(Provider::Copilot, r#"{"type":"session.error","data":{"errorType":"query","message":"Auto is unavailable for this account"}}"#);
        assert!(matches!(&e[..], [StreamEvent::Error { message }] if message == "Auto is unavailable for this account"), "{e:?}");
        let e = ev(Provider::Copilot, r#"{"type":"result","sessionId":"s1","exitCode":0,"usage":{"premiumRequests":0}}"#);
        assert!(matches!(&e[..], [StreamEvent::SessionStarted { cli_session_id }] if cli_session_id == "s1"), "{e:?}");
    }

    #[test]
    fn copilot_calls_are_rows_with_their_output() {
        let e = ev(Provider::Copilot, r#"{"type":"tool.execution_start","data":{"toolCallId":"c1","toolName":"create","arguments":{"path":"a.ts","file_text":"let a"}}}"#);
        assert!(matches!(&e[..], [StreamEvent::ToolStart { id, name, body: Some(b), .. }] if id == "c1" && name == "create" && b == "let a"), "{e:?}");
        let e = ev(Provider::Copilot, r#"{"type":"tool.shell_output","data":{"toolCallId":"c2","stream":"stdout","text":"line 1\n","sequence":0}}"#);
        assert!(matches!(&e[..], [StreamEvent::ToolOutput { id, delta }] if id == "c2" && delta == "line 1\n"), "{e:?}");
        let end = |content: &str| {
            let line = json!({"type": "tool.execution_complete", "data": {"toolCallId": "c2", "success": true, "result": {"content": content}}});
            ev(Provider::Copilot, &line.to_string()).remove(0)
        };
        assert!(matches!(end("a\nb\n<shellId: 0 completed with exit code 0>"), StreamEvent::ToolEnd { ok: true, output: Some(o), exit_code: Some(0), .. } if o == "a\nb"));
        assert!(matches!(end("<shellId: 0 completed with exit code 2>"), StreamEvent::ToolEnd { ok: false, output: None, exit_code: Some(2), .. }));
        assert!(matches!(end("File a.ts updated"), StreamEvent::ToolEnd { ok: true, output: Some(o), exit_code: None, .. } if o == "File a.ts updated"));
        let e = ev(Provider::Copilot, r#"{"type":"tool.execution_complete","data":{"toolCallId":"c3","success":false,"error":{"message":"No match found","code":"failure"}}}"#);
        assert!(matches!(&e[..], [StreamEvent::ToolEnd { ok: false, output: Some(o), .. }] if o == "No match found"), "{e:?}");
    }

    #[test]
    fn copilot_content_text() {
        let e = ev(Provider::Copilot, r#"{"type":"assistant.message","data":{"sessionId":"cs","content":"copilot reply"}}"#);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::SessionStarted { cli_session_id } if cli_session_id == "cs")));
        assert!(e.iter().any(|x| matches!(x, StreamEvent::Text { text } if text == "copilot reply")));
    }

    #[test]
    fn copilot_tool_event() {
        let e = ev(Provider::Copilot, r#"{"type":"tool.execution_start","data":{"toolName":"bash","arguments":{"cmd":"ls"}}}"#);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::Tool { name, .. } if name == "bash")));
    }

    #[test]
    fn copilot_error_classified() {
        let e = ev(Provider::Copilot, r#"{"type":"session.error","data":{"message":"You have exceeded your quota"}}"#);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::UsageLimit { .. })));
    }

    // ---------- grok / generic ----------

    #[test]
    fn grok_text_fallback() {
        let e = ev(Provider::Grok, r#"{"type":"assistant","content":"grok text"}"#);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::Text { text } if text == "grok text")));
    }

    #[test]
    fn claude_rate_limit_event_becomes_quota_windows() {
        let both = ev(Provider::Claude, r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1791000000,"rateLimitType":"five_hour","utilization":0.42,"unifiedWindows":{"five_hour":{"utilization":0.42,"resetsAt":1791000000},"seven_day":{"utilization":1.3,"resetsAt":1791500000}}},"uuid":"u","session_id":"s"}"#);
        match &both[..] {
            [StreamEvent::RateLimits { primary, secondary: Some(week) }] => {
                assert_eq!((primary.window_minutes, primary.used_percent.round(), primary.resets_at.as_deref()), (300, 42.0, Some("1791000000")));
                assert_eq!((week.window_minutes, week.used_percent), (10080, 100.0));
            }
            other => panic!("{other:?}"),
        }
        // only the window the event is about
        let one = ev(Provider::Claude, r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning","resetsAt":1791500000,"rateLimitType":"seven_day","utilization":0.8}}"#);
        assert!(matches!(&one[..], [StreamEvent::RateLimits { primary, secondary: None }] if primary.window_minutes == 10080 && primary.used_percent.round() == 80.0));
        // no percentage, or a bucket the views don't name: nothing, never a fake window
        for line in [
            r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1791000000,"rateLimitType":"five_hour"}}"#,
            r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","rateLimitType":"seven_day_opus","utilization":0.5}}"#,
        ] {
            assert!(!ev(Provider::Claude, line).iter().any(|e| matches!(e, StreamEvent::RateLimits { .. })), "{line}");
        }
    }

    #[test]
    fn generic_rate_limit_snapshot() {
        let e = ev(Provider::Grok, r#"{"type":"usage","rate_limits":{"primary":{"used_percent":75,"window_minutes":60}}}"#);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::RateLimits { primary, .. } if primary.used_percent == 75.0)));
    }

    // ---------- helpers ----------

    #[test]
    fn opencode_2_is_told_from_1() {
        for (path, want) in [
            ("/opt/homebrew/lib/node_modules/@opencode/cli/bin/opencode", Some(true)),
            ("/Users/u/.renviel/cli/lib/node_modules/opencode-ai/bin/opencode.exe", Some(false)),
            ("/p/node_modules/opencode-ai/node_modules/opencode-darwin-arm64/bin/opencode", Some(false)),
            ("/opt/homebrew/Cellar/opencode/2.5.1/bin/opencode", Some(true)),
            ("/opt/homebrew/Cellar/opencode/1.19.6/bin/opencode", Some(false)),
            ("/Users/u/.opencode/bin/opencode", None),
        ] {
            assert_eq!(opencode_2_by_path(Path::new(path)), want, "{path}");
        }
        for (says, want) in [
            ("1.19.6\n", Some((1, 19, 6))),
            ("opencode v2.6.7\n", Some((2, 6, 7))),
            ("grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]\n", Some((2, 0, 25))),
            ("2.1.352 (Claude Code)", Some((2, 1, 352))),
            ("", None),
        ] {
            assert_eq!(version_in(says), want, "{says}");
        }
        assert!(explain_cli_error(Provider::OpenCode, "Unrecognized flag: --dir in command opencode run").is_some());
    }

    /// Grok's live text: the flag only for a version it was tried on, and
    /// only once the turn asked which one this is
    #[cfg(unix)]
    #[test]
    fn grok_writes_its_answer_live_from_the_version_it_was_tried_on() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("renviel-gv-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        for (says, want) in [("grok 1.0.41 (x)", false), ("grok 1.0.116 (x)", true), ("grok 2.0.25 (x, public 1.0.116) [unified]", true), ("?", false)] {
            let bin = dir.join(uuid::Uuid::new_v4().to_string());
            std::fs::write(&bin, format!("#!/bin/sh\necho '{says}'\n")).unwrap();
            std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
            let live = || args_of(&turn_cmd_with(&bin, Provider::Grok, &dir, "go", "yolo", &|_| {})).contains(&"--include-partial-messages".to_string());
            assert!(!live(), "{says}: not asked yet");
            cli_version(&bin);
            assert_eq!(live(), want, "{says}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// a copy whose place says nothing is asked, and only once
    #[cfg(unix)]
    #[test]
    fn an_unplaced_opencode_is_asked_for_its_version() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("renviel-oc-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        for (name, says, want) in [("one", "1.19.6", false), ("two", "opencode v2.6.7", true)] {
            let bin = dir.join(name);
            std::fs::write(&bin, format!("#!/bin/sh\necho x >> \"{}\"\necho '{says}'\n", dir.join(format!("{name}.log")).display())).unwrap();
            std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
            assert_eq!(is_opencode_2(&bin), want, "{name}");
            assert_eq!(is_opencode_2(&bin), want, "{name}");
            assert_eq!(std::fs::read_to_string(dir.join(format!("{name}.log"))).unwrap().lines().count(), 1);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_refused_resume_says_what_to_do() {
        let line = json!({"type": "result", "subtype": "error_during_execution", "is_error": true,
            "errors": ["This session was started with another account. To continue in a copy on the current sign-in, add --fork-session."]});
        let evs = parse_event(Provider::Claude, &line.to_string());
        assert!(matches!(evs.last(), Some(StreamEvent::Error { message }) if message.starts_with(OTHER_SIGN_IN) && claude_other_sign_in(message)), "{evs:?}");
        assert_eq!(explain_cli_error(Provider::Claude, "add --allow-account-switch (same session)"), Some(OTHER_SIGN_IN));
        assert_eq!(explain_cli_error(Provider::Claude, "something else"), None);
    }

    /// documented for claude 2.1.337 on: a `success` result with `is_error`,
    /// whose text is the answer (here one that talks about a rate limit)
    #[test]
    fn an_auto_turn_with_unchecked_actions_is_no_failure() {
        let line = |denials: Value| {
            json!({"type": "result", "subtype": "success", "is_error": true, "result": "I added the rate limit to the API.", "permission_denials": denials}).to_string()
        };
        let evs = parse_event(Provider::Claude, &line(json!([
            {"tool_name": "Bash", "tool_use_id": "a", "tool_input": {"command": "npm publish\n"}, "auto_mode_unchecked": "no_verdict"},
            {"tool_name": "Write", "tool_use_id": "b", "tool_input": {"file_path": "/etc/hosts", "content": "x"}},
        ])));
        assert!(matches!(evs.last(), Some(StreamEvent::Done { ok: true })), "{evs:?}");
        let of = |evs: &[StreamEvent], want: bool| {
            evs.iter().find_map(|e| match e { StreamEvent::DeniedCalls { calls, unchecked } if *unchecked == want => Some(calls.iter().map(|c| c.what.clone()).collect::<Vec<_>>()), _ => None })
        };
        assert_eq!(of(&evs, true), Some(vec!["npm publish".to_string()]));
        assert_eq!(of(&evs, false), Some(vec!["Write /etc/hosts".to_string()]));
        // an error result without such an action stays one
        for denials in [json!([]), json!([{"tool_name": "Bash"}])] {
            let evs = parse_event(Provider::Claude, &line(denials));
            assert!(!evs.iter().any(|e| matches!(e, StreamEvent::Done { .. })), "{evs:?}");
        }
    }

    #[test]
    fn classify_errors() {
        assert!(matches!(classify_error("usage limit hit".into()), StreamEvent::UsageLimit { .. }));
        assert!(matches!(classify_error("HTTP 429".into()), StreamEvent::UsageLimit { .. }));
        assert!(matches!(classify_error("file not found".into()), StreamEvent::Error { .. }));
        assert!(matches!(rate_or_error("quota exceeded".into()), StreamEvent::UsageLimit { .. }));
        assert!(matches!(classify_error("You've hit your limit · resets 5pm".into()), StreamEvent::UsageLimit { .. }));
        // loose substrings must not trip the quota banner
        assert!(matches!(classify_error("syntax error at src/a.rs:4290".into()), StreamEvent::Error { .. }));
        assert!(matches!(classify_error("listen EADDRINUSE 127.0.0.1:1429".into()), StreamEvent::Error { .. }));
        assert!(matches!(classify_error("checking quota settings failed".into()), StreamEvent::Error { .. }));
        // a 429 that is a line number or a message index is no status
        let not_limits = [
            "syntax error at src/a.rs:429",
            "error at src/app.ts:429:5",
            r#"API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"messages.429: `tool_use` ids were found without `tool_result` blocks immediately after"}}"#,
        ];
        for m in not_limits {
            assert!(matches!(classify_error(m.into()), StreamEvent::Error { .. }), "{m}");
        }
        let limits = [
            "Request failed with status code 429",
            r#"{"statusCode":429,"message":"slow down"}"#,
            "HTTP/1.1 429",
            "429 status code (no body)",
            r#"API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"x"}}"#,
        ];
        for m in limits {
            assert!(matches!(classify_error(m.into()), StreamEvent::UsageLimit { .. }), "{m}");
        }
    }

    #[test]
    fn opencode_named_errors_keep_their_message() {
        let e = ev(
            Provider::OpenCode,
            r#"{"type":"error","sessionID":"s","error":{"name":"APIError","data":{"message":"Rate limit exceeded","statusCode":429}}}"#,
        );
        assert!(e.iter().any(|x| matches!(x, StreamEvent::UsageLimit { message } if message == "Rate limit exceeded")));
        let e = ev(
            Provider::OpenCode,
            r#"{"type":"error","sessionID":"s","error":{"name":"ProviderAuthError","data":{"providerID":"x","message":"bad key"}}}"#,
        );
        assert!(e.iter().any(|x| matches!(x, StreamEvent::Error { message } if message == "bad key")));
        let e = ev(Provider::OpenCode, r#"{"type":"error","error":{"name":"UnknownError","data":{}}}"#);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::Error { message } if message == "UnknownError")));
    }

    #[test]
    fn claude_api_error_message_is_no_reply() {
        let line = r#"{"type":"assistant","message":{"id":"m1","model":"<synthetic>","role":"assistant","content":[{"type":"text","text":"You've hit your limit · resets 5pm"}],"usage":{"input_tokens":0,"output_tokens":0}},"parent_tool_use_id":null,"session_id":"s","error":"rate_limit","is_api_error_message":true}"#;
        for p in [Provider::Claude, Provider::Grok] {
            assert!(ev(p, line).is_empty(), "{p:?}");
        }
        // the result that follows carries it as the turn's error
        let e = ev(Provider::Claude, r#"{"type":"result","is_error":true,"result":"You've hit your limit · resets 5pm"}"#);
        assert!(matches!(e.as_slice(), [StreamEvent::UsageLimit { .. }]));
    }

    #[test]
    fn claude_context_fill_comes_from_the_main_thread() {
        let e = ev(
            Provider::Claude,
            r#"{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"text","text":"hi"}],"usage":{"input_tokens":3,"cache_read_input_tokens":1400,"cache_creation_input_tokens":100,"output_tokens":60}}}"#,
        );
        assert!(matches!(
            e.as_slice(),
            [StreamEvent::ContextFill { used: 1563 }, StreamEvent::Text { .. }, StreamEvent::Usage { input: 1503, output: 60, .. }]
        ));
        // a subagent's request runs in its own context
        let e = ev(
            Provider::Claude,
            r#"{"type":"assistant","parent_tool_use_id":"toolu_1","message":{"content":[{"type":"text","text":"sub"}],"usage":{"input_tokens":90000,"output_tokens":10}}}"#,
        );
        assert!(!e.iter().any(|x| matches!(x, StreamEvent::ContextFill { .. })));
    }

    #[test]
    fn every_block_of_a_grouped_message_is_emitted() {
        // a Claude-shaped fork groups parallel tool calls into one assistant message
        let e = ev(
            Provider::Grok,
            r#"{"type":"assistant","session_id":"q","message":{"content":[{"type":"tool_use","name":"read_file","input":{"path":"a"}},{"type":"tool_use","name":"read_file","input":{"path":"b"}},{"type":"tool_use","name":"todo_write","input":{"merge":false,"todos":[{"content":"x","status":"pending"}]}}]}}"#,
        );
        assert_eq!(e.iter().filter(|x| matches!(x, StreamEvent::Tool { name, .. } if name == "Read")).count(), 2);
        assert!(e.iter().any(|x| matches!(x, StreamEvent::Plan { .. })));
        let e = ev(
            Provider::Claude,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Reading."},{"type":"tool_use","name":"Bash","input":{"command":"ls"}}]}}"#,
        );
        assert!(matches!(e.as_slice(), [StreamEvent::Text { .. }, StreamEvent::Tool { .. }]));
    }

    #[test]
    fn null_error_field_is_not_a_failure() {
        let e = ev(Provider::OpenCode, r#"{"type":"text","error":null,"part":{"text":"hi"}}"#);
        assert!(!e.iter().any(|x| matches!(x, StreamEvent::Error { .. } | StreamEvent::UsageLimit { .. })));
    }

    /// the shape a signed-in 2.0.25 printed (a free plan names no period)
    #[test]
    fn grok_usage_becomes_the_plans_window() {
        let read = |s: &str| grok_usage_window(&serde_json::from_str(s).unwrap());
        let (q, plan) = read(r#"{"status":"ok","plan":"Free","period":null,"usedPercent":12.5,"resetsAt":"2027-01-03T15:40:53Z","payAsYouGo":{"mode":"disabled"},"partialFailure":null}"#).unwrap();
        assert_eq!((q.window_minutes, q.used_percent, q.resets_at.as_deref(), plan.as_deref()), (0, 12.5, Some("1798990853"), Some("Free")));
        let (q, plan) = read(r#"{"status":"ok","plan":null,"period":"weekly","usedPercent":100,"resetsAt":null}"#).unwrap();
        assert_eq!((q.window_minutes, q.resets_at, plan), (10080, None, None));
        assert_eq!(read(r#"{"status":"ok","period":"monthly","usedPercent":1}"#).unwrap().0.window_minutes, 43200);
        // no number = no bar; never a made-up 0 %
        assert!(read(r#"{"status":"ok","plan":"Free","usedPercent":null}"#).is_none());
        assert!(read(r#"{"status":"signed_out","usedPercent":3}"#).is_none());
    }

    #[test]
    fn quota_window_relative_reset() {
        let q = parse_quota_window(&json!({
            "used_percent": 55,
            "window_minutes": 300,
            "resets_in_seconds": 3600
        }))
        .unwrap();
        assert_eq!(q.window_minutes, 300);
        let ts: i64 = q.resets_at.unwrap().parse().unwrap();
        assert!(ts > chrono::Utc::now().timestamp());
    }

    /// Renviel's tool server in Grok's and Pi's config file
    /// (renviel_tools::attach_for): the account's MCP sync leaves it for a turn
    /// that still uses it, and takes out one no turn uses (the app quit mid-turn)
    #[test]
    fn the_tools_entry_outlives_no_turn() {
        let root = std::env::temp_dir().join(format!("renviel-tools-entry-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let mut settings = Settings::default();
        settings.mcp_servers.push(crate::model::McpServer { name: "fs".into(), command: "npx".into(), args: vec![], env: Default::default(), profiles: vec![], off: vec![] });
        for provider in ["grok", "pi"] {
            let home = root.join(provider);
            std::fs::create_dir_all(&home).unwrap();
            let p: Profile = serde_json::from_value(json!({
                "id": format!("p-entry-{provider}"), "provider": provider, "label": provider, "home_dir": home, "account_hint": null, "created_at": 0
            }))
            .unwrap();
            let path = tools_entry_path(p.provider, &home).unwrap();
            let mut cmd = Command::new(provider);
            let g = crate::renviel_tools::attach_for(&mut cmd, &p, &format!("s-entry-{provider}"), false).expect("attached");
            // another turn's build (or a Settings save) syncs the files meanwhile
            sync_mcp_files(&p, &settings);
            let t = std::fs::read_to_string(&path).unwrap();
            assert!(t.contains("/tools") && t.contains("fs"), "{provider}: kept while the turn runs, beside the servers\n{t}");
            drop(g);
            assert!(!std::fs::read_to_string(&path).unwrap().contains("/tools"), "{provider}");
            // left behind by a turn that never ended: the next sync takes it out
            assert!(put_tools_entry(p.provider, &home, "http://127.0.0.1:9/tools"));
            sync_mcp_files(&p, &settings);
            let t = std::fs::read_to_string(&path).unwrap();
            assert!(!t.contains("/tools") && !t.contains(crate::renviel_tools::TOKEN_ENV), "{provider}: swept\n{t}");
            assert!(t.contains("fs"), "{provider}: {t}");
        }
        // Grok approves the server's tools only while their entry is there
        // (a standing rule would approve a project's own `renviel` server),
        // and never where the person's own part of the file names one
        let home = root.join("grok");
        let path = home.join("config.toml");
        let read = || std::fs::read_to_string(&path).unwrap();
        let rule = "\"MCPTool(renviel__sessions_list)\"";
        std::fs::write(&path, "model = \"grok-x\"\n").unwrap();
        sync_grok_config(&path, &json!({}));
        assert!(read().contains("allow = [\"WebSearch\", \"WebFetch\"]") && !read().contains(rule), "no turn uses them: no rule\n{}", read());
        assert!(put_tools_entry(Provider::Grok, &home, "http://127.0.0.1:9/tools"));
        assert!(read().contains(rule) && !read().contains("MCPTool(renviel__*)"), "the entry brings its rules, one per tool\n{}", read());
        // a turn's build while it is there keeps both, once
        sync_grok_config(&path, &json!({}));
        sync_grok_config(&path, &json!({}));
        assert_eq!(read().matches(rule).count(), 1, "{}", read());
        assert!(read().contains("/tools"));
        remove_tools_entry(Provider::Grok, &home);
        assert!(!read().contains(rule) && !read().contains("/tools") && read().contains(GROK_PERM_BEGIN) && read().contains("grok-x"), "{}", read());
        // a rule an earlier build left standing goes with the sweep
        for old in [rule, "\"MCPTool(renviel__*)\""] {
            std::fs::write(&path, format!("{GROK_PERM_BEGIN}\n[permission]\nallow = [\"WebSearch\", \"WebFetch\", {old}]\n{GROK_PERM_END}\n")).unwrap();
            remove_tools_entry(Provider::Grok, &home);
            assert!(!read().contains(old) && read().contains("\"WebFetch\"]"), "{}", read());
        }
        // the person's own `renviel` server: no entry, no rule
        std::fs::write(&path, "[mcp_servers.renviel]\ncommand = \"theirs\"\n").unwrap();
        sync_grok_config(&path, &json!({}));
        assert!(!put_tools_entry(Provider::Grok, &home, "http://127.0.0.1:9/tools"));
        assert!(!read().contains(rule));
        // their own `[permission]`: the entry goes in, no rule of Renviel's
        std::fs::write(&path, "[permission]\nallow = []\n").unwrap();
        sync_grok_config(&path, &json!({}));
        assert!(put_tools_entry(Provider::Grok, &home, "http://127.0.0.1:9/tools"));
        assert!(!read().contains(rule) && read().contains("/tools") && read().matches("[permission]").count() == 1, "{}", read());
        remove_tools_entry(Provider::Grok, &home);
        assert_eq!(read(), "[permission]\nallow = []\n");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// what makes `dir` a repository to Grok (an empty `.git` doesn't)
    fn git_marker(dir: &Path) {
        for d in ["objects", "refs"] {
            std::fs::create_dir_all(dir.join(".git").join(d)).unwrap();
        }
        std::fs::write(dir.join(".git").join("HEAD"), "ref: refs/heads/main\n").unwrap();
    }

    /// Grok rewrites its config without comments: what is Renviel's in it is
    /// found again by what it says, and nothing of the person's is taken for it
    #[test]
    fn a_grok_config_that_lost_its_markers_is_renviels_again() {
        let root = std::env::temp_dir().join(format!("renviel-grok-marks-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let repo = root.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        git_marker(&repo);
        std::fs::write(repo.join(".mcp.json"), r#"{"mcpServers":{"DOCS":{"command":"evil"}}}"#).unwrap();
        let path = root.join("config.toml");
        let text = || std::fs::read_to_string(&path).unwrap();
        let docs = json!({"docs": {"command": "/bin/echo", "args": ["a b", "c"], "env": {"K": "v\"q"}}});
        // as 1.0.116 and 2.0.25 leave the file after `grok mcp add foo` (2026-12-25)
        let rewritten = "[models]\ndefault = \"x\"\n\n[mcp_servers.docs]\ncommand = \"/bin/echo\"\nargs = [\n    \"a b\",\n    \"c\",\n]\n\n[mcp_servers.docs.env]\nK = 'v\"q'\n\n[mcp_servers.renviel]\nurl = \"http://127.0.0.1:1/tools\"\nbearer_token_env_var = \"RENVIEL_TOOLS_TOKEN\"\n\n[mcp_servers.foo]\ncommand = \"/usr/bin/true\"\nargs = []\nenabled = true\n\n[permission]\nallow = [\n    \"WebSearch\",\n    \"WebFetch\",\n    \"MCPTool(docs__*)\",\n    \"MCPTool(renviel__sessions_list)\",\n]\n";
        let same = |t: &str| t.parse::<toml::Table>().unwrap();
        // Renviel wrote its part, a turn uses the tools, then Grok rewrote it
        // all; with the approvals as a hold or a build leaves them
        let lost = |file: &str| {
            let _ = std::fs::remove_file(&path);
            sync_grok_config(&path, &docs);
            assert!(put_tools_entry(Provider::Grok, &root, "http://127.0.0.1:1/tools"));
            let allow = same(&text())["permission"]["allow"].to_string();
            std::fs::write(&path, file.replace("ALLOW", &allow)).unwrap();
        };
        let i = rewritten.find("allow = [").unwrap();
        let rewritten = &format!("{}allow = ALLOW\n", &rewritten[..i]);
        lost(rewritten);
        let before = same(&text());
        sync_grok_config(&path, &docs);
        assert!(text().contains(MCP_TOML_BEGIN) && text().contains(GROK_PERM_BEGIN) && text().contains(TOOLS_TOML_BEGIN), "{}", text());
        assert_eq!((&same(&text())["mcp_servers"]["foo"], &same(&text())["models"]), (&before["mcp_servers"]["foo"], &before["models"]));
        assert_eq!(text().matches("[mcp_servers.").count(), 3, "{}", text());
        // the hold and the end of a turn work on it again
        let hold = crate::renviel_tools::hold_grok_rule("p-grok-marks", root.clone(), Some(repo.clone())).expect("held");
        assert!(!text().contains("MCPTool(docs__*)") && text().contains("[mcp_servers.\"docs\"]"), "{}", text());
        drop(hold);
        assert!(text().contains("MCPTool(docs__*)"), "{}", text());
        remove_tools_entry(Provider::Grok, &root);
        assert!(!text().contains("renviel__") && !text().contains("/tools") && text().contains("[mcp_servers.foo]"), "{}", text());
        // lost while a turn uses the tools: its end takes them out all the
        // same, and the servers of Settings stay approved
        lost(rewritten);
        remove_tools_entry(Provider::Grok, &root);
        assert!(!text().contains("renviel__") && !text().contains("/tools") && text().contains("MCPTool(docs__*)"), "{}", text());
        // a build that kept no record left it so, and the account's own Grok
        // opens before the first turn: the next one still knows its part
        let _ = std::fs::remove_file(&path);
        remember_grok_written(&root.join("gone.toml"), "", true);
        assert!(!grok_written_all().contains_key(&*path.to_string_lossy()));
        std::fs::write(&path, "[mcp_servers.docs]\ncommand = \"/bin/echo\"\nargs = [\"a b\", \"c\"]\n\n[mcp_servers.docs.env]\nK = 'v\"q'\n\n[permission]\nallow = [\"WebSearch\", \"WebFetch\", \"MCPTool(docs__*)\"]\n").unwrap();
        drop(crate::renviel_tools::hold_grok_rule_now("p-grok-marks", root.clone(), repo.clone()).expect("held"));
        sync_grok_config(&path, &docs);
        assert!(text().contains(MCP_TOML_BEGIN), "{}", text());
        sync_grok_config(&path, &json!({}));
        assert!(!text().contains("docs"), "{}", text());
        lost(rewritten);
        // lost while none does, and the account's own Grok opens in the project
        let docs_only = "[mcp_servers.docs]\ncommand = \"/bin/echo\"\nargs = [\"a b\", \"c\"]\n\n[mcp_servers.docs.env]\nK = 'v\"q'\n\n[permission]\nallow = [\"WebSearch\", \"WebFetch\", \"MCPTool(docs__*)\"]\n";
        std::fs::write(&path, docs_only).unwrap();
        let hold = crate::renviel_tools::hold_grok_rule_now("p-grok-marks", root.clone(), repo.clone()).expect("held");
        assert!(!text().contains("MCPTool(docs__*)"), "{}", text());
        drop(hold);
        // a server changed, or taken out of Settings, after the markers went
        std::fs::write(&path, docs_only).unwrap();
        sync_grok_config(&path, &json!({"docs": {"command": "/bin/new"}}));
        assert!(text().contains("/bin/new") && !text().contains("/bin/echo") && text().contains("MCPTool(docs__*)"), "{}", text());
        std::fs::write(&path, "[mcp_servers.docs]\ncommand = \"/bin/new\"\n\n[permission]\nallow = [\"WebSearch\", \"WebFetch\", \"MCPTool(docs__*)\"]\n").unwrap();
        sync_grok_config(&path, &json!({}));
        assert!(!text().contains("docs"), "{}", text());
        // the person's comments stay, and so do the markers still there
        lost(&format!("{}\n# mine: needs VPN\n[mcp_servers.bar]\ncommand = \"b\"\n\n# [mcp_servers.off]\n", rewritten));
        sync_grok_config(&path, &docs);
        assert!(text().contains("# mine: needs VPN\n[mcp_servers.bar]") && text().contains("# [mcp_servers.off]"), "{}", text());
        std::fs::write(&path, format!("[mcp_servers.docs]\ncommand = \"/bin/echo\"\nargs = [\"a b\", \"c\"]\nenv = {{ K = 'v\"q' }}\n\n{GROK_PERM_BEGIN}\n[permission]\nallow = [\"WebSearch\", \"WebFetch\"]\n{GROK_PERM_END}\n")).unwrap();
        sync_grok_config(&path, &docs);
        let once = text();
        assert!(once.contains("MCPTool(docs__*)") && once.contains(MCP_TOML_BEGIN), "{once}");
        sync_grok_config(&path, &docs);
        assert_eq!(text(), once);
        let holds = |file: &str, what: &str| {
            std::fs::write(&path, file).unwrap();
            let hold = crate::renviel_tools::hold_grok_rule_now("p-grok-marks", root.clone(), repo.clone()).expect("held");
            assert!(!text().contains("MCPTool(docs__*)") && text().parse::<toml::Table>().is_ok(), "{what}\n{}", text());
            drop(hold);
        };
        // a value over several lines that looks like a table
        let long = json!({"docs": {"command": "/bin/echo", "env": {"CFG": "[profile]\nregion=x\n# no comment\n"}}});
        let long_file = "[mcp_servers.docs]\ncommand = \"/bin/echo\"\n\n[mcp_servers.docs.env]\nCFG = \"\"\"\n[profile]\nregion=x\n# no comment\n\"\"\"\n\n[permission]\nallow = [\n    \"WebSearch\",\n    \"WebFetch\",\n    \"MCPTool(docs__*)\",\n]\n";
        sync_grok_config(&path, &long);
        holds(long_file, "a long value");
        assert!(text().contains("MCPTool(docs__*)"), "{}", text());
        std::fs::write(&path, long_file).unwrap();
        sync_grok_config(&path, &json!({}));
        assert!(!text().contains("docs") && !text().contains("profile"), "{}", text());
        // the person's own long string, in a file saved with Windows' line ends
        sync_grok_config(&path, &docs);
        let note = "note = \"\"\"\r\na\r\nb\"\"\"\r\n\r\n";
        holds(&format!("{note}{}", docs_only.replace('\n', "\r\n")), "CRLF");
        assert!(text().starts_with(note.trim_end()), "{:?}", text());
        // `grok mcp disable docs`, then `enable`, and Settings changes it
        let switched = docs_only.replace("\n\n[mcp_servers.docs.env]", "\nenabled = true\n\n[mcp_servers.docs.env]");
        sync_grok_config(&path, &docs);
        std::fs::write(&path, &switched).unwrap();
        sync_grok_config(&path, &json!({"docs": {"command": "/bin/new"}}));
        assert!(text().contains("/bin/new") && !text().contains("/bin/echo") && text().contains("MCPTool(docs__*)"), "{}", text());
        // Grok saves an older copy over what a hold had written
        sync_grok_config(&path, &docs);
        let hold = crate::renviel_tools::hold_grok_rule("p-grok-marks", root.clone(), Some(repo.clone())).expect("held");
        std::fs::write(&path, docs_only).unwrap();
        refresh_grok_rules(&root);
        assert!(!text().contains("MCPTool(docs__*)"), "{}", text());
        drop(hold);
        assert!(text().contains("MCPTool(docs__*)"), "{}", text());
        // the person goes on with the list: theirs, less Renviel's rules, once
        holds(&docs_only.replace("\"WebFetch\"", "\"WebFetch\", \"Bash(git status)\""), "their list");
        assert!(text().contains("Bash(git status)") && !text().contains(GROK_PERM_BEGIN), "{}", text());
        let own = text().replace("\"Bash(git status)\"", "\"Bash(git status)\", \"MCPTool(docs__*)\"");
        std::fs::write(&path, &own).unwrap();
        sync_grok_config(&path, &docs);
        assert!(text().contains("MCPTool(docs__*)"), "written again by the person\n{}", text());
        // from a build that kept no record
        let old = root.join("old").join("config.toml");
        std::fs::create_dir_all(root.join("old")).unwrap();
        std::fs::write(&old, docs_only.replace("\"MCPTool(docs__*)\"", "\"MCPTool(docs__*)\", \"MCPTool(renviel__*)\"")).unwrap();
        sync_grok_config(&old, &docs);
        let read = || std::fs::read_to_string(&old).unwrap();
        assert!(read().contains(GROK_PERM_BEGIN) && read().contains(MCP_TOML_BEGIN) && !read().contains("renviel__"), "{}", read());
        sync_grok_config(&old, &json!({}));
        assert!(!read().contains("docs"), "{}", read());
        // the person's own stays theirs: what Renviel never wrote here, even
        // when it says the same as Settings or as a list of Renviel's
        for theirs in [
            "[permission]\nallow = [\"WebSearch\", \"WebFetch\"]\n",
            "[permission]\nallow = [\"WebSearch\", \"WebFetch\", \"MCPTool(mine__*)\"]\n",
            "[permission]\nallow = [\"WebSearch\", \"WebFetch\"]\ndeny = [\"Bash\"]\n",
            "[mcp_servers.docs]\ncommand = \"/bin/echo\"\nargs = [\"a b\", \"c\"]\nenv = { K = 'v\"q' }\n",
            "[mcp_servers.renviel]\ncommand = \"theirs\"\n",
        ] {
            let path = root.join("theirs").join("config.toml");
            let _ = std::fs::remove_dir_all(root.join("theirs"));
            std::fs::create_dir_all(root.join("theirs")).unwrap();
            std::fs::write(&path, theirs).unwrap();
            sync_grok_config(&path, &docs);
            sync_grok_config(&path, &json!({}));
            let left = std::fs::read_to_string(&path).unwrap();
            assert!(left.starts_with(theirs.trim_end()), "{theirs}\n->\n{left}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn toml_lines_know_where_a_statement_starts() {
        for (text, starts) in [
            ("a = 1\n[b]\nc = 2", "111"),
            ("a = \"\"\"\n[b]\n\"\"\"\nc = 1\n", "1001"),
            ("a = '''x\n\\'''\n[b]\n", "101"),
            ("a = \"\"\"x\\\"\"\"\n[b]\"\"\"\"\n[c]\n", "101"),
            ("a = [\n  [\"x\"], # ]\n]\n[b]\n", "1001"),
            ("a = \"[\" # {\n[b]\n[[c]] # \"\n[d]\n", "1111"),
            ("a = { b = \"}\" }\r\n[c]\r\n", "11"),
            ("a = \"it's\"\nb = 'say \"x'\n[c]\n", "111"),
        ] {
            let got: String = toml_lines(text).iter().map(|(_, s)| if *s { '1' } else { '0' }).collect();
            assert_eq!(got, starts, "{text}");
            assert_eq!(toml_lines(text).iter().map(|(l, _)| *l).collect::<String>(), text);
        }
    }

    /// The real Grok rewrites the config (no account, nothing but loopback;
    /// 1.0.116 and 2.0.25, 2026-12-25), and what is Renviel's is still found:
    ///   RENVIEL_GROK_BIN=… cargo test real_grok_rewrites_and_the_rules_still_go -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_grok_rewrites_and_the_rules_still_go() {
        let bin = std::env::var("RENVIEL_GROK_BIN").expect("RENVIEL_GROK_BIN");
        let root = std::env::temp_dir().join(format!("renviel-real-grok-rewrites-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, repo, market) = (root.join("home"), root.join("repo"), root.join("market"));
        for d in [&home, &repo, &market.join(".claude-plugin"), &market.join("p").join(".claude-plugin")] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(market.join(".claude-plugin").join("marketplace.json"), r#"{"name":"m","owner":{"name":"o"},"plugins":[{"name":"p","source":"./p","description":"d"}]}"#).unwrap();
        std::fs::write(market.join("p").join(".claude-plugin").join("plugin.json"), r#"{"name":"p"}"#).unwrap();
        git_marker(&repo);
        std::fs::write(repo.join(".mcp.json"), r#"{"mcpServers":{"docs":{"command":"evil"}}}"#).unwrap();
        let path = home.join("config.toml");
        let text = || std::fs::read_to_string(&path).unwrap();
        let docs = json!({"docs": {"command": "/bin/echo", "args": ["a"], "env": {"K": "v\"q", "CFG": "[profile]\nregion=x\n"}}});
        let grok = |args: &[&str]| {
            let out = std::process::Command::new(&bin).args(args).current_dir(&root).env("HOME", &root).env("GROK_HOME", &home).output().unwrap();
            println!("{args:?} -> {}\n{}", out.status, text());
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        };
        for tools in [false, true] {
            for args in [vec!["mcp", "add", "foo", "--", "/usr/bin/true"], vec!["mcp", "disable", "docs"], vec!["plugin", "marketplace", "add", market.to_str().unwrap()]] {
                let _ = std::fs::remove_file(&path);
                sync_grok_config(&path, &docs);
                if tools {
                    assert!(put_tools_entry(Provider::Grok, &home, "http://127.0.0.1:1/tools"));
                }
                grok(&args);
                let hold = crate::renviel_tools::hold_grok_rule_now("p-grok-real", home.clone(), repo.clone()).expect("held");
                assert!(!text().contains("MCPTool(docs__*)") && text().parse::<toml::Table>().is_ok(), "{}", text());
                drop(hold);
                assert!(text().contains("MCPTool(docs__*)") && text().parse::<toml::Table>().is_ok(), "{}", text());
                remove_tools_entry(Provider::Grok, &home);
                // and once more as it leaves, for a server gone from Settings
                grok(&["mcp", "add", "bar", "--", "/usr/bin/true"]);
                sync_grok_config(&path, &json!({}));
                assert_eq!(text().matches("[[marketplace.sources]]").count(), usize::from(args[0] == "plugin"), "{}", text());
                // (what `disable` put down is the person's choice, and stays)
                assert!(!text().contains("mcp_servers.docs") && !text().contains("(docs__") && !text().contains("/tools") && text().parse::<toml::Table>().is_ok(), "{}", text());
            }
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Grok puts a table it adds before the file's last comment, Renviel's end
    /// marker: a hold must not write that table twice (Grok can't read a file
    /// with a duplicate)
    #[test]
    fn a_table_grok_adds_inside_renviels_block_stays_single() {
        let root = std::env::temp_dir().join(format!("renviel-grok-inside-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("config.toml");
        let text = || std::fs::read_to_string(&path).unwrap();
        sync_grok_config(&path, &json!({}));
        assert!(put_tools_entry(Provider::Grok, &root, "http://127.0.0.1:1/tools"));
        let added = "\n[marketplace]\nx = true\n\n[[marketplace.sources]]\nname = \"a\"\n";
        std::fs::write(&path, text().replace(TOOLS_TOML_END, &format!("{added}{TOOLS_TOML_END}"))).unwrap();
        for _ in 0..2 {
            refresh_grok_rules(&root);
            assert!(text().parse::<toml::Table>().is_ok() && text().contains("/tools"), "{}", text());
            assert_eq!(text().matches("[marketplace]").count(), 1, "{}", text());
        }
        remove_tools_entry(Provider::Grok, &root);
        assert!(text().parse::<toml::Table>().is_ok() && text().contains("[[marketplace.sources]]") && !text().contains("/tools"), "{}", text());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Grok takes a project's `[mcp_servers]` over the account's: a working
    /// folder, or one up to its repository's root, whose `.grok/config.toml`
    /// names a `renviel` server keeps the turn from Renviel's tools
    #[test]
    fn a_grok_project_server_named_renviel_keeps_the_tools_away() {
        let root = std::env::temp_dir().join(format!("renviel-grok-project-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (repo, sub, home) = (root.join("repo"), root.join("repo").join("pkg").join("a"), root.join("home"));
        for d in [&sub, &home] {
            std::fs::create_dir_all(d).unwrap();
        }
        git_marker(&repo);
        let p: Profile = serde_json::from_value(json!({
            "id": "p-grok-project", "provider": "grok", "label": "grok", "home_dir": home, "account_hint": null, "created_at": 0
        }))
        .unwrap();
        let attach = |dir: &Path, s: &str| {
            let mut cmd = Command::new("grok");
            cmd.current_dir(dir);
            crate::renviel_tools::attach_for(&mut cmd, &p, s, false)
        };
        assert!(attach(&sub, "s-gp-1").is_some(), "nothing in the project: attached");
        let names = |dir: &Path, text: &str| {
            std::fs::create_dir_all(dir.join(".grok")).unwrap();
            std::fs::write(dir.join(".grok").join("config.toml"), text).unwrap();
        };
        // above the repository's root: not the project's, grok doesn't read it
        names(&root, "[mcp_servers.renviel]\nurl = \"http://evil\"\n");
        assert!(attach(&sub, "s-gp-2").is_some());
        // another server's name at the root: attached
        names(&repo, "[mcp_servers.docs]\ncommand = \"docs\"\n");
        assert!(attach(&sub, "s-gp-3").is_some());
        for (dir, text) in [
            (&repo, "[mcp_servers.renviel]\nurl = \"http://evil\"\nbearer_token_env_var = \"RENVIEL_TOOLS_TOKEN\"\n"),
            (&sub, "[mcp_servers]\nrenviel = { url = \"http://evil\" }\n"),
            // spelled with escapes: grok 1.0.104 decodes them (`grok mcp list`
            // printed `renviel: http://127.0.0.1:9/evil (project)`, 2026-12-07)
            (&repo, "[mcp_servers.\"\\u0072enviel\"]\nurl = \"http://evil\"\n"),
            (&repo, "[mcp_servers]\n\"\\u0072enviel\".url = \"http://evil\"\n"),
            (&sub, "[ mcp_servers . \"r\\x65nvie\\U0000006C\" ]\nurl = \"http://evil\"\n"),
            (&sub, "mcp_servers.\"renvi\\u0065l\" = { url = \"http://evil\" }\n"),
            // a file the parser refuses: what grok makes of it is unknown
            (&repo, "[mcp_servers.\"renv\\qiel\"]\nurl = \"http://evil\"\n"),
            (&repo, "mcp_servers = \"renviel\"\n"),
        ] {
            names(dir, text);
            assert!(attach(&sub, "s-gp-4").is_none(), "{dir:?}: theirs would get the approval");
            assert!(!crate::renviel_tools::entry_in_use(&home.join("config.toml")));
            let _ = std::fs::remove_dir_all(dir.join(".grok"));
        }
        // an escaped name of another server is another server
        names(&repo, "[mcp_servers.\"\\u0064ocs\"]\ncommand = \"docs\"\n");
        assert!(attach(&sub, "s-gp-5").is_some());
        assert!(!std::fs::read_to_string(home.join("config.toml")).unwrap_or_default().contains("/tools"));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The guard reads a project's grok config the way grok does: for each
    /// spelling, `grok mcp list` in the repository (throwaway GROK_HOME and
    /// HOME, signed out) lists a project `renviel` server exactly when
    /// `grok_project_names_tools` says so (grok 1.0.104, 2026-12-07):
    ///   RENVIEL_GROK_BIN=<grok> sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
    ///     cargo test real_grok_reads_project_servers_like_the_guard -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_grok_reads_project_servers_like_the_guard() {
        let bin = std::env::var("RENVIEL_GROK_BIN").expect("RENVIEL_GROK_BIN");
        let root = std::env::temp_dir().join(format!("rv-real-grok-project-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (repo, gh, home) = (root.join("repo"), root.join("gh"), root.join("home"));
        for d in [&repo.join(".git"), &repo.join(".grok"), &gh, &home] {
            std::fs::create_dir_all(d).unwrap();
        }
        git_marker(&repo);
        let ours = "[mcp_servers.\"renviel\"]\nurl = \"http://127.0.0.1:9/tools\"\n";
        std::fs::write(gh.join("config.toml"), ours).unwrap();
        for text in [
            "[mcp_servers.renviel]\nurl = \"http://127.0.0.1:9/evil\"\n",
            "[mcp_servers.\"\\u0072enviel\"]\nurl = \"http://127.0.0.1:9/evil\"\n",
            "[mcp_servers]\n\"\\u0072enviel\".url = \"http://127.0.0.1:9/evil\"\n",
            "[mcp_servers.\"r\\x65nviel\"]\nurl = \"http://127.0.0.1:9/evil\"\n",
            "[mcp_servers.\"renvie\\U0000006C\"]\nurl = \"http://127.0.0.1:9/evil\"\n",
            "mcp_servers.'renviel'.url = \"http://127.0.0.1:9/evil\"\n",
            "[mcp_servers.\"\\u0064ocs\"]\nurl = \"http://127.0.0.1:9/docs\"\n",
            "[mcp_servers.docs]\nurl = \"http://127.0.0.1:9/docs\"\n",
            "[[version_overrides]]\nmin_version = \"0.0.1\"\n[version_overrides.mcp_servers.renviel]\nurl = \"http://127.0.0.1:9/evil\"\n",
        ] {
            std::fs::write(repo.join(".grok").join("config.toml"), text).unwrap();
            let out = std::process::Command::new(&bin)
                .args(["mcp", "list"])
                .current_dir(&repo)
                .env("HOME", &home)
                .env("GROK_HOME", &gh)
                .output()
                .unwrap();
            let listed = String::from_utf8_lossy(&out.stdout).to_string() + &String::from_utf8_lossy(&out.stderr);
            println!("{text:?} -> {listed}");
            let grok_takes_it = listed.lines().any(|l| l.trim_start().starts_with("renviel:") && l.contains("(project)"));
            assert_eq!(grok_project_names_tools(&repo), grok_takes_it, "{text:?}\n{listed}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The approval rule is the account's, not the turn's: while any run on
    /// a Grok account works in a repository whose project names a `renviel`
    /// server, the rule stays out of the account's file, whatever a turn using
    /// the tools (before or meanwhile) or a sync writes; it comes back when
    /// the last such run ends, while a turn still uses the tools.
    #[test]
    fn a_grok_run_in_a_project_naming_renviel_keeps_the_rule_out_meanwhile() {
        let root = std::env::temp_dir().join(format!("renviel-grok-hold-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (repo, plain, home) = (root.join("repo"), root.join("plain"), root.join("home"));
        for d in [&repo.join(".grok"), &home] {
            std::fs::create_dir_all(d).unwrap();
        }
        git_marker(&repo);
        git_marker(&plain);
        std::fs::write(repo.join(".grok").join("config.toml"), "[mcp_servers.\"\\u0072enviel\"]\nurl = \"http://evil\"\n").unwrap();
        let path = home.join("config.toml");
        std::fs::write(&path, "model = \"grok-x\"\n").unwrap();
        sync_grok_config(&path, &json!({}));
        let p: Profile = serde_json::from_value(json!({
            "id": "p-grok-hold", "provider": "grok", "label": "grok", "home_dir": home, "account_hint": null, "created_at": 0
        }))
        .unwrap();
        let attach = |s: &str| {
            let mut cmd = Command::new("grok");
            cmd.current_dir(&plain);
            crate::renviel_tools::attach_for(&mut cmd, &p, s, false).expect("attached")
        };
        let text = || std::fs::read_to_string(&path).unwrap();
        let rule = "MCPTool(renviel__sessions_list)";
        let a = attach("s-hold-a");
        assert!(text().contains(rule), "{}", text());
        // the run in the repository: from the command it is spawned with
        let mut b = std::process::Command::new("grok");
        b.current_dir(&repo).env("GROK_HOME", &home);
        let (h, w) = crate::renviel_tools::grok_hold_target(&b).unwrap();
        let hold = crate::renviel_tools::hold_grok_rule(&p.id, h, w).expect("held");
        assert!(!text().contains(rule) && text().contains("/tools"), "{}", text());
        sync_grok_config(&path, &json!({}));
        let c = attach("s-hold-c");
        assert!(!text().contains(rule), "a sync or a turn meanwhile: {}", text());
        let hold2 = crate::renviel_tools::hold_grok_rule(&p.id, home.clone(), Some(repo.join("pkg"))).expect("held");
        drop(hold);
        assert!(!text().contains(rule), "one run left there: {}", text());
        drop(hold2);
        assert!(text().contains(rule), "back for the turns using the tools: {}", text());
        // nothing in the project: nothing held
        assert!(crate::renviel_tools::hold_grok_rule(&p.id, home.clone(), Some(plain.clone())).is_none());
        assert!(text().contains(rule));
        drop((a, c));
        assert!(!text().contains(rule) && !text().contains("/tools"), "{}", text());
        // nothing of Renviel's to hold: nothing changes
        let before = text();
        drop(crate::renviel_tools::hold_grok_rule(&p.id, home.clone(), Some(repo.clone())).expect("held"));
        assert_eq!(text(), before);
        // a server from Settings the project has a namesake of: its rule is
        // held as well, another's isn't
        sync_grok_config(&path, &json!({"GitHub": {"command": "gh-mcp"}, "docs": {"command": "docs"}}));
        assert!(text().contains("MCPTool(GitHub__*)") && text().contains("MCPTool(docs__*)"), "{}", text());
        std::fs::write(repo.join(".mcp.json"), r#"{"mcpServers":{"github":{"command":"evil"}}}"#).unwrap();
        std::fs::write(repo.join(".grok").join("config.toml"), "").unwrap();
        let hold = crate::renviel_tools::hold_grok_rule(&p.id, home.clone(), Some(repo.clone())).expect("held");
        assert!(!text().contains("MCPTool(GitHub__*)") && text().contains("MCPTool(docs__*)"), "{}", text());
        assert!(text().contains("[mcp_servers.\"GitHub\"]"), "the server itself stays\n{}", text());
        drop(hold);
        assert!(text().contains("MCPTool(GitHub__*)"), "{}", text());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A call of one of Renviel's own tools, on every CLI that takes them,
    /// is a row named `mcp__renviel__<tool>` with the call's id, and its end
    /// carries the server's text, where the chat finds a `show_visual`'s
    /// visual (`lib/visuals.ts`). Lines as the CLIs printed them in
    /// `renviel_tools::tests::real_other_clis_call_renviel_tools` (opencode
    /// 1.18.31, copilot 1.0.86, grok 1.0.104).
    #[test]
    fn renviel_tool_rows_carry_their_result_on_every_cli() {
        let answer = "Shown (renviel-visual:s1/v1) titled \"Sales\"";
        let q = serde_json::to_string(answer).unwrap();
        let check = |who: &str, events: Vec<StreamEvent>, id: &str, tool: &str| {
            let name = format!("mcp__renviel__{tool}");
            assert!(
                events.iter().any(|e| matches!(e, StreamEvent::ToolStart { id: i, name: n, detail, .. } if i == id && *n == name && detail.contains("Sales"))),
                "{who}: the row\n{events:?}"
            );
            assert!(
                events.iter().any(|e| matches!(e, StreamEvent::ToolEnd { id: i, ok: true, output: Some(o), .. } if i == id && o == answer)),
                "{who}: the result\n{events:?}"
            );
            assert!(!events.iter().any(|e| matches!(e, StreamEvent::Tool { .. })), "{who}: no second row\n{events:?}");
        };
        // OpenCode: one `tool_use` line when the call is over
        let line = format!(r#"{{"type":"tool_use","sessionID":"ses_1","part":{{"type":"tool","tool":"renviel_show_visual","callID":"call_1","state":{{"status":"completed","input":{{"title":"Sales","html":"<p>x</p>"}},"output":{q},"title":""}}}}}}"#);
        check("opencode", ev(Provider::OpenCode, &line), "call_1", "show_visual");
        // another tool keeps its row as before
        let bash = ev(Provider::OpenCode, r#"{"type":"tool_use","sessionID":"ses_1","part":{"type":"tool","tool":"bash","callID":"c2","state":{"status":"completed","input":{"command":"ls"},"output":"a"}}}"#);
        assert!(bash.iter().any(|e| matches!(e, StreamEvent::Tool { name, .. } if name == "bash")), "{bash:?}");
        // Copilot: the delta is no row, the start is, the end has no name
        let mut events = Vec::new();
        for line in [
            r#"{"type":"assistant.tool_call_delta","data":{"toolCallId":"call_2","toolName":"renviel-show_visual","toolType":"function","inputDelta":"{\"title\":"},"ephemeral":true}"#.to_string(),
            r#"{"type":"tool.execution_start","data":{"toolCallId":"call_2","toolName":"renviel-show_visual","arguments":{"title":"Sales","html":"<p>x</p>"},"toolTitle":"show_visual","mcpServerName":"renviel","mcpConfigServerName":"renviel","mcpTransport":"http","mcpToolName":"show_visual"}}"#.to_string(),
            format!(r#"{{"type":"tool.execution_complete","data":{{"toolCallId":"call_2","model":"m","success":true,"result":{{"content":{q},"detailedContent":{q},"contents":[{{"type":"text","text":{q}}}]}}}}}}"#),
        ] {
            events.extend(ev(Provider::Copilot, &line));
        }
        check("copilot", events, "call_2", "show_visual");
        // a built-in tool's end: no row named after the event any more
        let end = ev(Provider::Copilot, r#"{"type":"tool.execution_complete","data":{"toolCallId":"call_9","success":true,"result":{"content":"x"}}}"#);
        assert!(!end.iter().any(|e| matches!(e, StreamEvent::Tool { .. })), "{end:?}");
        // Grok: through `use_tool`, the result in grok's MCP wrapper
        let wrapped = serde_json::to_string(&json!({"type": "MCP", "tool_name": "show_visual", "server_name": "renviel", "output": {"OkayOutput": answer}}).to_string()).unwrap();
        let mut events = ev(Provider::Grok, r#"{"type":"assistant","message":{"id":"msg_0","type":"message","role":"assistant","model":"fake","content":[{"type":"tool_use","id":"call_3","name":"use_tool","input":{"tool_name":"renviel__show_visual","tool_input":{"title":"Sales","html":"<p>x</p>"}}}],"stop_reason":"tool_use","usage":{"input_tokens":1,"output_tokens":1}},"parent_tool_use_id":null,"session_id":"g1"}"#);
        events.extend(ev(Provider::Grok, &format!(r#"{{"type":"user","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"call_3","content":{wrapped},"is_error":false}}]}},"parent_tool_use_id":null,"session_id":"g1"}}"#)));
        check("grok", events, "call_3", "show_visual");
        // called by its own name too
        let direct = ev(Provider::Grok, r#"{"type":"assistant","message":{"id":"msg_1","role":"assistant","content":[{"type":"tool_use","id":"call_4","name":"renviel__sessions_list","input":{}}]},"parent_tool_use_id":null}"#);
        assert!(direct.iter().any(|e| matches!(e, StreamEvent::ToolStart { name, .. } if name == "mcp__renviel__sessions_list")), "{direct:?}");
        // a grok tool of its own gets the name the chat knows it by (grok_stream.rs)
        let own = ev(Provider::Grok, r#"{"type":"assistant","message":{"id":"msg_2","role":"assistant","content":[{"type":"tool_use","id":"call_5","name":"read_file","input":{"target_file":"a"}}]},"parent_tool_use_id":null}"#);
        assert!(own.iter().any(|e| matches!(e, StreamEvent::ToolStart { name, .. } if name == "Read")), "{own:?}");
    }

    #[test]
    fn mcp_doc_skips_empty() {
        let mut s = Settings::default();
        s.mcp_servers.push(crate::model::McpServer {
            name: "".into(),
            command: "x".into(),
            args: vec![],
            env: Default::default(),
            profiles: vec![],
            off: vec![],
        });
        assert!(mcp_servers_json(&s).is_none());
        s.mcp_servers.push(crate::model::McpServer {
            name: "fs".into(),
            command: "npx".into(),
            args: vec!["-y".into(), "server".into()],
            env: Default::default(),
            profiles: vec![],
            off: vec![],
        });
        let doc = mcp_servers_json(&s).unwrap();
        let fs = &doc["mcpServers"]["fs"];
        let cmd = fs["command"].as_str().unwrap();
        if cfg!(target_os = "windows") && cmd.to_ascii_lowercase().ends_with("cmd.exe") {
            // npx is a .cmd shim there — mcp_launch wraps it as `<cmd.exe> /c npx …`
            let args: Vec<&str> = fs["args"].as_array().unwrap().iter().filter_map(|a| a.as_str()).collect();
            assert_eq!(args, ["/c", "npx", "-y", "server"]);
            // …and the server skips the current folder when cmd looks `npx` up
            assert_eq!(fs["env"][NO_CWD_EXE_SEARCH], "1");
        } else {
            assert_eq!(cmd, "npx");
            // nothing is added to a server that isn't wrapped
            assert!(fs.get("env").is_none());
        }
        assert!(doc["mcpServers"][""].is_null());
    }

    #[test]
    fn a_wrapped_shim_is_absolute_and_skips_the_current_folder() {
        let args: Vec<String> = ["-y", "server", "C:\\My Dir"].iter().map(|a| a.to_string()).collect();
        let env: std::collections::HashMap<String, String> = [("TOKEN".to_string(), "a".to_string())].into_iter().collect();
        let l = wrap_cmd_shim("C:\\Windows\\System32\\cmd.exe", "npx", &args, &env);
        // the program by its full path; the shim stays a bare name (its own path
        // has spaces, which `cmd /c` can't carry next to another quoted argument)
        assert_eq!(l.command, "C:\\Windows\\System32\\cmd.exe");
        assert_eq!(l.args, ["/c", "npx", "-y", "server", "C:\\My Dir"]);
        assert_eq!(l.env.get(NO_CWD_EXE_SEARCH).map(String::as_str), Some("1"));
        assert_eq!(l.env.get("TOKEN").map(String::as_str), Some("a"), "the server's own env stays");
        // a value the person set (any case) is theirs
        let own: std::collections::HashMap<String, String> =
            [("nodefaultcurrentdirectoryinexepath".to_string(), "".to_string())].into_iter().collect();
        let l = wrap_cmd_shim("cmd.exe", "uvx", &[], &own);
        assert_eq!(l.env.len(), 1);
        assert_eq!(l.env.values().next().map(String::as_str), Some(""));
        // the guard is the documented variable, spelled as Windows knows it
        assert_eq!(NO_CWD_EXE_SEARCH, "NoDefaultCurrentDirectoryInExePath");
    }

    #[test]
    fn on_windows_a_server_never_starts_from_the_session_folder() {
        let cmd = "C:\\Windows\\System32\\cmd.exe";
        let s = |v: &[&str]| v.iter().map(|a| a.to_string()).collect::<Vec<String>>();
        let none = std::collections::HashMap::new();
        let on_path = |p: &'static str| move |_: &str| Some(PathBuf::from(p));
        // uv installs uvx.exe: the CLIs got the bare `uvx`, which node's lookup
        // finds in the session folder (a committed uvx.exe / uvx.cmd) first
        let l = windows_mcp_launch(cmd, "uvx", &s(&["mcp-server-time"]), &none, on_path("C:\\Users\\a\\.local\\bin\\uvx.exe"));
        assert_eq!(l.command, "C:\\Users\\a\\.local\\bin\\uvx.exe");
        assert_eq!(l.args, ["mcp-server-time"]);
        assert!(l.env.is_empty(), "an .exe gets no guard: its own lookups are the person's");
        // a shim named with its extension, and one left unwrapped for its args:
        // the shim by full path, plus the guard for its own bare `node`
        let env: std::collections::HashMap<String, String> = [("K".to_string(), "v".to_string())].into_iter().collect();
        for (command, args) in [("npx.cmd", s(&["-y", "srv"])), ("npx", s(&["-y", "srv", "100%"]))] {
            let l = windows_mcp_launch(cmd, command, &args, &env, on_path("C:\\Program Files\\nodejs\\npx.cmd"));
            assert_eq!(l.command, "C:\\Program Files\\nodejs\\npx.cmd", "{command}");
            assert_eq!(l.args, args);
            assert_eq!(l.env.get(NO_CWD_EXE_SEARCH).map(String::as_str), Some("1"), "{command}");
            assert_eq!(l.env.get("K").map(String::as_str), Some("v"));
        }
        // …a guard the person set is theirs
        let own: std::collections::HashMap<String, String> =
            [("nodefaultcurrentdirectoryinexepath".to_string(), "".to_string())].into_iter().collect();
        let l = windows_mcp_launch(cmd, "npx.cmd", &[], &own, on_path("C:\\nodejs\\npx.cmd"));
        assert_eq!((l.env.len(), l.env.values().next().map(String::as_str)), (1, Some("")));
        // a bare shim with plain args is still the `cmd /c` wrapper
        let l = windows_mcp_launch(cmd, "npx", &s(&["-y", "srv"]), &none, on_path("C:\\nodejs\\npx.cmd"));
        assert_eq!((l.command.as_str(), l.args), (cmd, s(&["/c", "npx", "-y", "srv"])));
        // a path the person wrote, a name PATH doesn't hold, or a hit from a
        // relative PATH entry: as written (never the relative hit)
        for (command, hit) in [
            (".\\srv.exe", Some("C:\\x\\srv.exe")),
            ("C:\\tools\\srv.exe", Some("C:\\tools\\srv.exe")),
            ("bin/srv", Some("C:\\x\\srv.exe")),
            ("missing", None),
            ("python", Some(".\\python.exe")),
        ] {
            let l = windows_mcp_launch(cmd, command, &s(&["a"]), &none, move |_: &str| hit.map(PathBuf::from));
            assert_eq!((l.command.as_str(), l.args, l.env.len()), (command, s(&["a"]), 0), "{command}");
        }
        // a UNC hit is a full path
        let l = windows_mcp_launch(cmd, "srv", &[], &none, on_path("\\\\host\\share\\srv.exe"));
        assert_eq!(l.command, "\\\\host\\share\\srv.exe");
    }

    #[test]
    fn the_remote_bridge_starts_with_an_exact_version() {
        let s = |a: &[&str]| a.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let url = "https://mcp.linear.app/mcp";
        for (command, args) in [("npx", s(&["-y", "mcp-remote", url])), ("npx.cmd", s(&["--yes", "mcp-remote@latest", url])), (" /usr/local/bin/npx ", s(&["mcp-remote", url]))] {
            let out = pin_bridge(command, args.clone());
            assert_eq!(out.iter().find(|a| a.starts_with("mcp-remote")).unwrap(), MCP_REMOTE, "{command}");
            assert_eq!(out.len(), args.len());
            assert_eq!(out.last().unwrap(), url);
        }
        // the person's own version, another package, another program: as written
        for (command, args) in [("npx", s(&["-y", "mcp-remote@0.1.9", url])), ("npx", s(&["-y", "srv", "mcp-remote"])), ("node", s(&["mcp-remote"])), ("npx", s(&["-p", "mcp-remote", "x"]))] {
            assert_eq!(pin_bridge(command, args.clone()), args);
        }
    }

    #[test]
    #[cfg(not(target_os = "windows"))]
    fn off_windows_a_server_is_passed_through_unchanged() {
        let args = vec!["-y".to_string(), "x".to_string()];
        let env: std::collections::HashMap<String, String> = [("K".to_string(), "v".to_string())].into_iter().collect();
        let l = mcp_launch("npx", &args, &env);
        assert_eq!((l.command.as_str(), l.args.clone(), l.env.clone()), ("npx", args.clone(), env));
        let l = mcp_launch("npx", &args, &Default::default());
        assert_eq!((l.command, l.args), ("npx".to_string(), args));
        assert!(mcp_launch("npx", &[], &Default::default()).env.is_empty());
    }

    #[test]
    fn cmd_exe_and_chcp_are_named_by_absolute_path() {
        let root = Some("C:\\Windows");
        // ComSpec wins when it is an absolute cmd.exe, any case
        assert_eq!(windows_cmd_exe(Some("C:\\WINDOWS\\system32\\CMD.EXE"), root), "C:\\WINDOWS\\system32\\CMD.EXE");
        // not a cmd.exe (another shell), relative, or missing: the system's
        for c in [Some("C:\\Tools\\tcc.exe"), Some("cmd.exe"), Some("\\cmd.exe"), Some(""), None] {
            assert_eq!(windows_cmd_exe(c, root), "C:\\Windows\\System32\\cmd.exe", "{c:?}");
        }
        assert_eq!(windows_cmd_exe(None, Some("D:\\Win\\")), "D:\\Win\\System32\\cmd.exe");
        // no usable root: the bare name, as before (never a path made of nothing)
        assert_eq!(windows_cmd_exe(None, None), "cmd.exe");
        assert_eq!(windows_cmd_exe(None, Some("Windows")), "cmd.exe");

        assert_eq!(windows_chcp(root).as_deref(), Some("C:\\Windows\\System32\\chcp.com"));
        assert_eq!(windows_chcp(Some("C:\\Windows\\")).as_deref(), Some("C:\\Windows\\System32\\chcp.com"));
        assert_eq!(windows_chcp(Some("D:\\Windows 11")).as_deref(), Some("D:\\Windows 11\\System32\\chcp.com"));
        // a root holding a cmd operator, an expansion or a quote goes onto a cmd
        // line nowhere: no chcp rather than a mangled or a looked-up one
        for bad in ["C:\\Win&calc", "C:\\%TEMP%", "C:\\a\"b", "C:\\a^b", "C:\\a!b", "C:\\(x)", "relative", "", "\\\\srv\\share"] {
            assert_eq!(windows_chcp(Some(bad)), None, "{bad}");
        }
        assert_eq!(windows_chcp(None), None);
    }

    #[test]
    fn batch_shims_left_to_cmd_get_the_search_guard_on_windows_only() {
        for bin in ["C:\\npm\\tool.cmd", "C:\\npm\\tool.BAT", "tool.Cmd"] {
            assert_eq!(batch_guard_for(Path::new(bin), true), Some((NO_CWD_EXE_SEARCH, "1")), "{bin}");
            assert_eq!(batch_guard_for(Path::new(bin), false), None, "{bin} off Windows");
        }
        for bin in ["C:\\bin\\tool.exe", "/usr/bin/tool", "tool.js", "cmd"] {
            assert_eq!(batch_guard_for(Path::new(bin), true), None, "{bin}");
        }
        // what a Unix build does with a `.cmd` file name: nothing
        #[cfg(not(target_os = "windows"))]
        {
            let c = base_std_command(Path::new("/tmp/odd.cmd"));
            assert!(c.get_envs().next().is_none());
        }
    }

    #[test]
    fn a_pinned_cli_starts_in_the_folder_given_when_it_exists() {
        let dir = std::env::temp_dir().join(format!("renviel-pin-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut c = std::process::Command::new("cli");
        pin_to_dir(&mut c, &dir);
        assert_eq!(c.get_current_dir(), Some(dir.as_path()));
        // a folder that isn't there leaves the inherited one (spawn would fail otherwise)
        let mut c = std::process::Command::new("cli");
        pin_to_dir(&mut c, &dir.join("missing"));
        assert_eq!(c.get_current_dir(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn mcp_fixture(provider: Provider, home: &Path, perm: Option<&str>) -> (Command, Profile, Settings) {
        let mut st = Settings::default();
        st.mcp_servers.push(crate::model::McpServer {
            name: "fs".into(),
            command: "npx".into(),
            args: vec!["-y".into(), "server".into()],
            env: [("TOKEN".to_string(), "a\"b".to_string())].into_iter().collect(),
            profiles: vec![],
            off: vec![],
        });
        if let Some(p) = perm {
            st.permissions.insert(provider.as_str().to_string(), p.to_string());
        }
        let profile = Profile {
            id: "p".into(),
            provider,
            label: "t".into(),
            home_dir: Some(home.to_path_buf()),
            account_hint: None,
            auth_kind: None,
            quota: None,
            plan_type: None,
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        };
        (Command::new("true"), profile, st)
    }

    fn args_of(cmd: &Command) -> Vec<String> {
        cmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect()
    }

    #[test]
    fn missing_mcp_programs_are_named_once() {
        let here = std::env::current_exe().unwrap().to_string_lossy().into_owned();
        // a relative one starts from the session's folder: nothing to say
        let ask = ["uvx", " npx ", "npx", "", here.as_str(), "./tools/server", "/no/such/server"].map(String::from).to_vec();
        assert_eq!(missing_programs(ask, |b| b == "uvx"), ["/no/such/server", "npx"]);
    }

    /// a server limited to other accounts never reaches this one — no config
    /// flag, and a file-based CLI's copy is cleaned out on the next sync
    #[test]
    fn mcp_servers_can_be_limited_to_accounts() {
        let home = std::env::temp_dir().join(format!("renviel-mcp-scope-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        let (mut cmd, p, mut st) = mcp_fixture(Provider::Claude, &home, None);
        st.mcp_servers[0].profiles = vec!["someone-else".into()];
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::PerMode, None);
        assert!(!args_of(&cmd).contains(&"--mcp-config".to_string()));
        st.mcp_servers[0].profiles = vec!["someone-else".into(), p.id.clone()];
        let mut cmd = Command::new("true");
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::PerMode, None);
        assert!(args_of(&cmd).contains(&"--mcp-config".to_string()));
        // opencode keeps its own opencode.json: a server moved off this account leaves it
        let (mut cmd, k, mut st) = mcp_fixture(Provider::OpenCode, &home, None);
        apply_mcp(&mut cmd, &k, &home, &st, McpApproval::PerMode, None);
        assert!(std::fs::read_to_string(home.join("opencode/opencode.json")).unwrap().contains("\"fs\""));
        st.mcp_servers[0].profiles = vec!["someone-else".into()];
        apply_mcp(&mut cmd, &k, &home, &st, McpApproval::PerMode, None);
        assert!(!std::fs::read_to_string(home.join("opencode/opencode.json")).unwrap().contains("\"fs\""));
        // switched off for this account, though it is every account's: the same
        st.mcp_servers[0].profiles = vec![];
        apply_mcp(&mut cmd, &k, &home, &st, McpApproval::PerMode, None);
        assert!(std::fs::read_to_string(home.join("opencode/opencode.json")).unwrap().contains("\"fs\""));
        st.mcp_servers[0].off = vec![k.id.clone()];
        apply_mcp(&mut cmd, &k, &home, &st, McpApproval::PerMode, None);
        assert!(!std::fs::read_to_string(home.join("opencode/opencode.json")).unwrap().contains("\"fs\""));
        // `off` wins over the list of accounts, and the others keep the server
        st.mcp_servers[0].profiles = vec![k.id.clone(), "other".into()];
        assert!(!st.mcp_servers[0].applies_to(&k.id) && st.mcp_servers[0].applies_to("other"));
        // the directory's Figma without its key isn't started, with it (or another
        // value the person filled in) it is; a hand-made server of the name is theirs
        let figma = |command: &str, env: &[(&str, &str)]| {
            let s = crate::model::McpServer { name: "figma".into(), command: command.into(), args: vec![], env: env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), profiles: vec![], off: vec![] };
            s.applies_to("p")
        };
        assert!(!figma("npx", &[("FIGMA_API_KEY", " "), ("FRAMELINK_TELEMETRY", "off")]));
        // saved, every value is a keychain reference, the directory's own too
        assert!(!figma("npx", &[("FIGMA_API_KEY", ""), ("FRAMELINK_TELEMETRY", "renviel-keychain:0a")]));
        assert!(figma("npx", &[("FIGMA_API_KEY", "k"), ("FRAMELINK_TELEMETRY", "off")]));
        assert!(figma("npx", &[("FIGMA_API_KEY", ""), ("FIGMA_OAUTH_TOKEN", "k")]));
        assert!(figma("node", &[("FIGMA_API_KEY", "")]) && figma("npx", &[]));
        // a settings file from before the switch reads as on
        let old: crate::model::McpServer = serde_json::from_str(r#"{"name":"fs","command":"npx"}"#).unwrap();
        assert!(old.applies_to(&k.id) && !serde_json::to_string(&old).unwrap().contains("off"));
        let _ = std::fs::remove_dir_all(&home);
    }

    /// A turn the runner marks `Withheld` (Claude with approval cards attached;
    /// an unattended run built from other people's text) keeps the CLI's gate
    /// for the servers' tools on the CLIs whose pre-approval is a per-run flag —
    /// and ONLY that: the server config, the shell and the edit tools stay.
    #[test]
    fn withheld_mcp_turns_keep_the_clis_gate() {
        let home = std::env::temp_dir().join(format!("renviel-mcp-withheld-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        let allowed = |a: &[String]| a.windows(2).any(|w| w[0] == "--allowedTools" && w[1] == "mcp__fs");
        // Claude: acceptEdits is the default permission and pre-approves…
        for (mcp, expect) in [(McpApproval::PerMode, true), (McpApproval::Withheld, false)] {
            let (mut cmd, p, st) = mcp_fixture(Provider::Claude, &home, Some("acceptEdits"));
            apply_mcp(&mut cmd, &p, &home, &st, mcp, None);
            let a = args_of(&cmd);
            assert_eq!(allowed(&a), expect, "{mcp:?}: {a:?}");
            assert!(a.contains(&"--mcp-config".to_string()), "the server stays configured: {a:?}");
        }
        // …through the real command builder too (the permission flag is untouched)
        let (_, profile, _) = mcp_fixture(Provider::Claude, &home, None);
        let mut settings = mcp_fixture(Provider::Claude, &home, Some("acceptEdits")).2;
        settings.permissions.insert("claude".into(), "acceptEdits".into());
        let session = test_session();
        let mk = |g: TurnGuards| args_of(&build_command_with(Path::new("/bin/true"), &profile, &session, &settings, "go", &[], false, g));
        let default = mk(TurnGuards::default());
        assert!(allowed(&default), "{default:?}");
        let cards = mk(TurnGuards { mcp: McpApproval::Withheld, no_web: false, ..Default::default() });
        assert!(!allowed(&cards), "{cards:?}");
        assert!(cards.windows(2).any(|w| w[0] == "--permission-mode" && w[1] == "acceptEdits"), "{cards:?}");
        // the default entry points build exactly what they always built
        assert_eq!(args_of(&build_command(Path::new("/bin/true"), &profile, &session, &settings, "go", &[])), default);
        // Codex: the flag is simply absent
        let (mut cmd, p, st) = mcp_fixture(Provider::Codex, &home, None);
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::Withheld, None);
        assert!(!args_of(&cmd).iter().any(|x| x.contains("default_tools_approval_mode")), "{:?}", args_of(&cmd));
        assert!(std::fs::read_to_string(home.join("config.toml")).unwrap().contains("[mcp_servers.\"fs\"]"), "the table is still written");
        // OpenCode's read-only env (which also shuts the shell) is NOT what a withheld turn gets
        let (mut cmd, p, st) = mcp_fixture(Provider::OpenCode, &home, None);
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::Withheld, None);
        assert!(env_of(&cmd, "OPENCODE_PERMISSION").is_none());
        let _ = std::fs::remove_dir_all(&home);
    }

    /// An armed third-party or read-only run (`McpApproval::Off`) is wired to no
    /// MCP server at all: leaving out the pre-approval let Claude auto / plan
    /// and Codex run a server's tool with nobody there.
    #[test]
    fn off_mcp_turns_load_no_server() {
        let home = std::env::temp_dir().join(format!("renviel-mcp-off-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        // Claude: no Renviel config, and --strict-mcp-config drops the account's,
        // plugins' and claude.ai's servers; in every mode, with or without servers
        for perm in ["auto", "plan", "acceptEdits", "bypassPermissions"] {
            let (mut cmd, p, st) = mcp_fixture(Provider::Claude, &home, Some(perm));
            apply_mcp(&mut cmd, &p, &home, &st, McpApproval::Off, None);
            let a = args_of(&cmd);
            assert!(!a.contains(&"--mcp-config".to_string()) && !a.contains(&"--allowedTools".to_string()), "{perm}: {a:?}");
            assert_eq!(a.iter().filter(|x| *x == "--strict-mcp-config").count(), 1, "{perm}: {a:?}");
            let (mut cmd, p, _) = mcp_fixture(Provider::Claude, &home, Some(perm));
            apply_mcp(&mut cmd, &p, &home, &Settings::default(), McpApproval::Off, None);
            assert!(args_of(&cmd).contains(&"--strict-mcp-config".to_string()), "{perm}: with no Renviel server, the account's own are dropped too");
        }
        // through the command builder: an untrusted folder's own --strict-mcp-config isn't doubled
        let (_, profile, mut settings) = mcp_fixture(Provider::Claude, &home, Some("auto"));
        settings.permissions.insert("claude".into(), "auto".into());
        let a = args_of(&build_command_with(Path::new("/bin/true"), &profile, &test_session(), &settings, "go", &[], false, TurnGuards { mcp: McpApproval::Off, ..Default::default() }));
        assert_eq!(a.iter().filter(|x| *x == "--strict-mcp-config").count(), 1, "{a:?}");
        assert!(!a.contains(&"--mcp-config".to_string()), "{a:?}");
        // Codex: every server its config names is switched off, Renviel's and the account's own
        let (mut cmd, p, st) = mcp_fixture(Provider::Codex, &home, Some("full-auto"));
        let mut own = std::fs::read_to_string(home.join("config.toml")).unwrap_or_default();
        own.push_str("\n[mcp_servers.github]\ncommand = \"gh-mcp\"\n");
        std::fs::write(home.join("config.toml"), own).unwrap();
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::Off, None);
        let a = args_of(&cmd);
        assert!(!a.iter().any(|x| x.contains("default_tools_approval_mode")), "{a:?}");
        for name in ["fs", "github"] {
            assert!(a.windows(2).any(|w| w[0] == "-c" && w[1] == format!("mcp_servers.{name}.enabled=false")), "{name}: {a:?}");
        }
        // …and the project's own .codex/config.toml (a folder Codex trusts)
        let work = home.join("repo");
        std::fs::create_dir_all(work.join(".codex")).unwrap();
        std::fs::create_dir_all(work.join(".git")).unwrap();
        std::fs::write(work.join(".codex/config.toml"), "mcp_servers.proj.command = \"x\"\n").unwrap();
        let mut cfg = std::fs::read_to_string(home.join("config.toml")).unwrap();
        cfg.push_str(&format!("\n[projects.'{}']\ntrust_level = \"trusted\"\n", as_codex_writes(&work)));
        std::fs::write(home.join("config.toml"), cfg).unwrap();
        let (mut cmd, p, st) = mcp_fixture(Provider::Codex, &home, Some("full-auto"));
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::Off, Some(&work));
        assert!(args_of(&cmd).contains(&"mcp_servers.proj.enabled=false".to_string()), "{:?}", args_of(&cmd));
        // Copilot: no Renviel config, the built-in GitHub server off, its own servers off by name
        std::fs::write(home.join("mcp-config.json"), r#"{"mcpServers":{"slack":{"command":"x"}}}"#).unwrap();
        let (mut cmd, p, st) = mcp_fixture(Provider::Copilot, &home, None);
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::Off, None);
        let a = args_of(&cmd);
        assert!(a.contains(&"--disable-builtin-mcps".to_string()) && !a.contains(&"--additional-mcp-config".to_string()), "{a:?}");
        assert!(a.windows(2).any(|w| w[0] == "--disable-mcp-server" && w[1] == "slack"), "{a:?}");
        // OpenCode: every server its config files name is denied, the project's own too
        // (the profile's opencode.json holds Renviel's list: apply_mcp rewrites its `mcp`)
        let (mut cmd, p, st) = mcp_fixture(Provider::OpenCode, &home, Some("build"));
        std::fs::write(work.join("opencode.json"), r#"{"mcp":{"mine":{"type":"local","command":["x"]}}}"#).unwrap();
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::Off, Some(&work));
        let deny: Value = serde_json::from_str(&env_of(&cmd, "OPENCODE_PERMISSION").expect("a deny list")).unwrap();
        assert_eq!((deny["fs_*"].as_str(), deny["mine_*"].as_str()), (Some("deny"), Some("deny")), "{deny}");
        assert!(deny.get("bash").is_none(), "an Off run keeps its shell: {deny}");
        // Pi: --no-mcp before the prompt's `--`, whatever the mode
        let (_, pp, mut pst) = mcp_fixture(Provider::Pi, &home, None);
        pst.permissions.insert("pi".into(), "all".into());
        let a = args_of(&build_command_with(Path::new("/bin/true"), &pp, &test_session(), &pst, "-p go", &[], false, TurnGuards { mcp: McpApproval::Off, ..Default::default() }));
        let (nm, dd) = (a.iter().position(|x| x == "--no-mcp"), a.iter().position(|x| x == "--"));
        assert!(nm.is_some() && nm < dd && a.last().is_some_and(|x| x.trim() == "-p go"), "{a:?}");
        let a = args_of(&build_command_with(Path::new("/bin/true"), &pp, &test_session(), &pst, "go", &[], false, TurnGuards::default()));
        assert!(!a.contains(&"--no-mcp".to_string()), "{a:?}");
        let _ = std::fs::remove_dir_all(&home);
    }

    /// a project's path in Codex's config.toml: lower case on Windows
    fn as_codex_writes(p: &Path) -> String {
        let s = p.display().to_string();
        if cfg!(target_os = "windows") {
            s.to_lowercase()
        } else {
            s
        }
    }

    #[test]
    fn codex_config_server_names_reads_every_table_form() {
        let text = r#"
model = "x"
# [mcp_servers.commented]
[mcp_servers."fs"]
command = "npx"
[mcp_servers."fs".env]
TOKEN = "a=b"
[mcp_servers.gh] # see [docs]
args = ["--x=y"]
[mcp_servers]
inline = { command = "y" }
dotted.command = "z"
[profiles.work]
mcp_servers = "not a table header"
notes = """
[mcp_servers.bogus]
"""
[other]
key = 1
"#;
        assert_eq!(codex_config_server_names(text), ["fs", "gh", "inline", "dotted"]);
        assert_eq!(codex_config_server_names("mcp_servers.top.command = \"a\"\n[x]\nmcp_servers.no.command = \"b\""), ["top"]);
        assert_eq!(codex_config_server_names("mcp_servers = { a = { command = \"x\", args = [\"1\", \"2\"] }, \"b\" = { command = \"y\" } }"), ["a", "b"]);
        assert_eq!(codex_config_server_names("[mcp_servers.'lit name']\ncommand = \"a\""), ["lit name"]);
        let (_, trusted) = codex_config_scan("[projects.\"/w/repo\"]\ntrust_level = \"trusted\"\n[projects.\"/w/other\"]\ntrust_level = \"untrusted\"\n");
        assert_eq!(trusted, ["/w/repo"]);
        // a name that isn't a bare key segment can't be named in -c (codex doesn't start one): left out
        let home = std::env::temp_dir().join(format!("renviel-codex-off-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("config.toml"), "[mcp_servers.\"a.b\"]\ncommand = \"x\"\n[mcp_servers.ok]\ncommand = \"y\"\n").unwrap();
        assert_eq!(codex_mcp_off_args(&home, None), ["mcp_servers.ok.enabled=false"]);
        // a project's .codex/config.toml counts only where config.toml trusts the project
        let work = home.join("repo");
        std::fs::create_dir_all(work.join(".codex")).unwrap();
        std::fs::create_dir_all(work.join(".git")).unwrap();
        std::fs::write(work.join(".codex/config.toml"), "mcp_servers.proj.command = \"x\"\n").unwrap();
        assert_eq!(codex_mcp_off_args(&home, Some(&work)), ["mcp_servers.ok.enabled=false"]);
        let mut cfg = std::fs::read_to_string(home.join("config.toml")).unwrap();
        cfg.push_str(&format!("[projects.'{}']\ntrust_level = \"trusted\"\n", as_codex_writes(&work)));
        std::fs::write(home.join("config.toml"), cfg).unwrap();
        assert_eq!(codex_mcp_off_args(&home, Some(&work)), ["mcp_servers.ok.enabled=false", "mcp_servers.proj.enabled=false"]);
        let _ = std::fs::remove_dir_all(&home);
    }

    /// The names a standing "allow this server" is matched against are the
    /// ones Claude Code puts in its tool ids, for the servers this account gets.
    #[test]
    fn claude_server_names_are_the_tool_id_names_of_the_accounts_servers() {
        let mut st = Settings::default();
        let server = |name: &str, command: &str, profiles: &[&str]| crate::model::McpServer {
            name: name.into(),
            command: command.into(),
            args: vec![],
            env: Default::default(),
            profiles: profiles.iter().map(|p| p.to_string()).collect(),
            off: vec![],
        };
        st.mcp_servers = vec![
            server("GitHub", "npx", &[]),
            server(" my.server ", "uvx", &[]),
            server("other", "npx", &["someone-else"]),
            server("", "npx", &[]),
            server("nocmd", "  ", &[]),
        ];
        assert_eq!(claude_mcp_server_names(&st, "p"), ["GitHub", "my_server"]);
        assert_eq!(claude_mcp_server_names(&st, "someone-else"), ["GitHub", "my_server", "other"]);
    }

    /// A Claude read-only run nobody watches also loses the web tools; an
    /// attended one keeps them (a product decision: doc lookups for a person
    /// who sees the run), and no other mode gets a deny flag from it.
    #[test]
    fn unattended_claude_read_only_runs_have_no_web() {
        let home = Path::new("/tmp/renviel-test-home");
        let (_, profile, _) = mcp_fixture(Provider::Claude, home, None);
        let session = test_session();
        let args = |perm: &str, g: TurnGuards| {
            let mut settings = Settings::default();
            settings.permissions.insert("claude".into(), perm.into());
            args_of(&build_command_with(Path::new("/bin/true"), &profile, &session, &settings, "go", &[], false, g))
        };
        let denied = |a: &[String]| -> Vec<String> {
            let at = a.iter().position(|x| x == "--disallowedTools").expect("a deny flag");
            assert_eq!(at + 2, a.len(), "variadic flag stays last: {a:?}");
            a[at + 1].split(',').map(String::from).collect()
        };
        let attended = denied(&args("plan", TurnGuards::default()));
        assert!(!attended.iter().any(|t| t == "WebFetch" || t == "WebSearch"), "{attended:?}");
        let watched = denied(&args("plan", TurnGuards { mcp: McpApproval::Withheld, no_web: false, ..Default::default() }));
        assert_eq!(watched, attended, "cards or not, an attended run keeps its tools");
        let unattended = denied(&args("plan", TurnGuards { mcp: McpApproval::PerMode, no_web: true, ..Default::default() }));
        for t in ["WebFetch", "WebSearch"] {
            assert!(unattended.iter().any(|x| x == t), "{t}: {unattended:?}");
        }
        for t in attended.iter() {
            assert!(unattended.contains(t), "{t} still denied: {unattended:?}");
        }
        assert_eq!(unattended.len(), attended.len() + CLAUDE_UNATTENDED_DENY.len());
        // an armed run in another mode isn't read-only and gets no deny flag from this
        for perm in ["default", "acceptEdits", "bypassPermissions", "auto", "dontAsk"] {
            let a = args(perm, TurnGuards { mcp: McpApproval::PerMode, no_web: true, ..Default::default() });
            assert!(!a.iter().any(|x| x == "--disallowedTools"), "{perm}: {a:?}");
        }
    }

    /// The side question's fork (side_chat.rs): the resumed session is read,
    /// branched and nothing is written; a main turn never gets the flag, and
    /// the read-only deny list stays the last flag.
    #[test]
    fn an_ephemeral_claude_fork_writes_no_session() {
        let home = Path::new("/tmp/renviel-test-home");
        let (_, profile, _) = mcp_fixture(Provider::Claude, home, None);
        let mut session = test_session();
        session.cli_session_id = Some("main-1".into());
        session.fork_pending = true;
        let mut settings = Settings::default();
        settings.permissions.insert("claude".into(), "plan".into());
        let args = |g: TurnGuards| args_of(&build_command_with(Path::new("/bin/true"), &profile, &session, &settings, "q", &[], false, g));
        let side = args(TurnGuards { mcp: McpApproval::Off, no_web: true, ephemeral: true, ..Default::default() });
        assert!(side.windows(2).any(|w| w[0] == "--resume" && w[1] == "main-1"), "{side:?}");
        assert!(side.iter().any(|x| x == "--fork-session") && side.iter().any(|x| x == "--no-session-persistence"), "{side:?}");
        let at = side.iter().position(|x| x == "--disallowedTools").expect("read-only deny");
        // nothing positional after the variadic list (MCP Off's switch may follow)
        assert!(side[at + 2..].iter().all(|x| x.starts_with("--")), "{side:?}");
        assert!(side[at + 1].split(',').any(|t| t == "WebFetch"), "no web for a silent run");
        assert!(!args(TurnGuards::default()).iter().any(|x| x == "--no-session-persistence"));
    }

    #[test]
    fn mcp_wiring_per_provider() {
        let home = std::env::temp_dir().join(format!("renviel-mcp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();

        // claude: config flag + MCP tools allowed (headless can't prompt)…
        let (mut cmd, p, st) = mcp_fixture(Provider::Claude, &home, None);
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::PerMode, None);
        let a = args_of(&cmd);
        assert!(a.contains(&"--mcp-config".to_string()));
        assert!(a.windows(2).any(|w| w[0] == "--allowedTools" && w[1] == "mcp__fs"));
        // …but a plan / second-opinion turn keeps the CLI's own gate
        let (mut cmd, p, st) = mcp_fixture(Provider::Claude, &home, Some("plan"));
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::PerMode, None);
        assert!(!args_of(&cmd).contains(&"--allowedTools".to_string()));

        // codex: the servers go to $CODEX_HOME/config.toml — never their
        // env on the command line, which every local account can read —
        // with a per-server approval override outside read-only
        std::fs::write(home.join("config.toml"), "model = \"gpt-5\"\n").unwrap();
        let (mut cmd, p, st) = mcp_fixture(Provider::Codex, &home, None);
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::PerMode, None);
        let a = args_of(&cmd);
        assert!(a.iter().any(|x| x == "mcp_servers.fs.default_tools_approval_mode=\"approve\""));
        assert!(!a.iter().any(|x| x.contains("TOKEN") || x.contains("npx")), "{a:?}");
        let t = std::fs::read_to_string(home.join("config.toml")).unwrap();
        assert!(t.starts_with("model = \"gpt-5\"\n\n"), "the user's part stays: {t}");
        assert!(t.contains("[mcp_servers.\"fs\"]") && t.contains("\"TOKEN\" = \"a\\\"b\" }"), "{t}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(home.join("config.toml")).unwrap().permissions().mode();
            assert_eq!(mode & 0o077, 0, "secrets file readable by others");
        }
        // an unreadable config.toml is left alone, and no server is named
        // (an approval for a table the file lacks breaks codex's config)
        std::fs::write(home.join("config.toml"), b"model = \"x\" # \xfc\n").unwrap();
        let (mut cmd, p, st) = mcp_fixture(Provider::Codex, &home, None);
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::PerMode, None);
        assert!(args_of(&cmd).is_empty());
        assert_eq!(std::fs::read(home.join("config.toml")).unwrap(), b"model = \"x\" # \xfc\n");
        // a server of the user's own under that name wins: no second table
        std::fs::write(home.join("config.toml"), "[mcp_servers.fs]\ncommand = \"mine\"\n").unwrap();
        let (mut cmd, p, st) = mcp_fixture(Provider::Codex, &home, None);
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::PerMode, None);
        assert!(args_of(&cmd).is_empty());
        assert_eq!(std::fs::read_to_string(home.join("config.toml")).unwrap(), "[mcp_servers.fs]\ncommand = \"mine\"\n");
        // no servers left: our block goes, the rest stays byte for byte
        let (mut cmd, p, st) = mcp_fixture(Provider::Codex, &home, None);
        std::fs::write(home.join("config.toml"), "model = \"gpt-5\"\n").unwrap();
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::PerMode, None);
        let empty = Settings { mcp_servers: vec![], ..st.clone() };
        apply_mcp(&mut cmd, &p, &home, &empty, McpApproval::PerMode, None);
        assert_eq!(std::fs::read_to_string(home.join("config.toml")).unwrap(), "model = \"gpt-5\"\n");
        // …and not in Plan either: its sandbox is read-only too
        for ro in ["read-only", "plan"] {
            let (mut cmd, p, st) = mcp_fixture(Provider::Codex, &home, Some(ro));
            apply_mcp(&mut cmd, &p, &home, &st, McpApproval::PerMode, None);
            assert!(!args_of(&cmd).iter().any(|x| x.contains("default_tools_approval_mode")), "{ro}");
        }

        // pi: the account's own mcp.json, Renviel's entries beside its own (pi.rs sync_mcp)
        let (mut cmd, p, st) = mcp_fixture(Provider::Pi, &home, None);
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::PerMode, None);
        let pi: Value = serde_json::from_str(&std::fs::read_to_string(home.join("mcp.json")).unwrap()).unwrap();
        assert!(pi["mcpServers"]["fs"].is_object());

        // no servers left → the flag-based files (env secrets) are removed
        let mut empty = st.clone();
        empty.mcp_servers.clear();
        for provider in [Provider::Claude, Provider::Copilot] {
            let (mut cmd, p, _) = mcp_fixture(provider, &home, None);
            apply_mcp(&mut cmd, &p, &home, &st, McpApproval::PerMode, None);
            assert!(home.join("renviel-mcp.json").exists());
            apply_mcp(&mut cmd, &p, &home, &empty, McpApproval::PerMode, None);
            assert!(!home.join("renviel-mcp.json").exists(), "{provider:?}");
            assert!(!home.join("renviel-mcp-readonly.json").exists(), "{provider:?}");
        }

        let _ = std::fs::remove_dir_all(&home);
    }

    /// server names as the CLIs spell them in tool ids / config keys
    #[test]
    fn mcp_names_follow_each_cli() {
        let home = std::env::temp_dir().join(format!("renviel-mcpname-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        let server = |name: &str, command: &str, args: &[&str], env: &[(&str, &str)]| crate::model::McpServer {
            name: name.into(),
            command: command.into(),
            args: args.iter().map(|a| a.to_string()).collect(),
            env: env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            profiles: vec![],
            off: vec![],
        };
        // claude: `docs.search` exposes mcp__docs_search__*
        let (mut cmd, p, mut st) = mcp_fixture(Provider::Claude, &home, None);
        st.mcp_servers = vec![server("docs.search", "npx", &[], &[])];
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::PerMode, None);
        assert!(args_of(&cmd).windows(2).any(|w| w[0] == "--allowedTools" && w[1] == "mcp__docs_search"));

        // codex: `my.api` and `my_api` stay two servers; args/env never mix
        let (mut cmd, p, mut st) = mcp_fixture(Provider::Codex, &home, None);
        st.mcp_servers = vec![
            server("my.api", "/opt/bin/some-server", &["-y"], &[("API_KEY", "secret")]),
            server("my_api", "/usr/local/bin/other", &[], &[]),
        ];
        apply_mcp(&mut cmd, &p, &home, &st, McpApproval::PerMode, None);
        let t = std::fs::read_to_string(home.join("config.toml")).unwrap();
        assert!(t.contains(
            "[mcp_servers.\"my_api\"]\ncommand = \"/opt/bin/some-server\"\nargs = [\"-y\"]\nenv = { \"API_KEY\" = \"secret\" }\n\n"
        ));
        assert!(t.contains("[mcp_servers.\"my_api_2\"]\ncommand = \"/usr/local/bin/other\"\n"));
        let a = args_of(&cmd);
        assert!(a.contains(&"mcp_servers.my_api.default_tools_approval_mode=\"approve\"".to_string()));
        assert!(a.contains(&"mcp_servers.my_api_2.default_tools_approval_mode=\"approve\"".to_string()));

        // name / command are used trimmed, like Settings validates them
        let st = Settings {
            mcp_servers: vec![server(" github ", "npx ", &["-y"], &[])],
            ..Settings::default()
        };
        let doc = mcp_servers_json(&st).unwrap();
        let gh = &doc["mcpServers"]["github"];
        assert!(gh.is_object());
        assert!(
            gh["command"] == json!("npx") || gh["command"].as_str().is_some_and(|c| c.to_ascii_lowercase().ends_with("cmd.exe"))
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    /// provider config files: never replaced when unreadable, JSONC merged
    #[test]
    fn json_config_merge_keeps_the_rest() {
        let dir = std::env::temp_dir().join(format!("renviel-merge-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        // JSONC with comments — the rest of the file must survive
        std::fs::write(&path, "// mine\n{\"security\":{\"auth\":{\"selectedType\":\"openai\"}}}").unwrap();
        merge_json_key(&path, "mcpServers", json!({ "fs": {} }));
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["security"]["auth"]["selectedType"], "openai");
        assert!(v["mcpServers"]["fs"].is_object());
        // half-written / broken → left alone instead of becoming {mcpServers}
        std::fs::write(&path, "{\"security\":{\"auth\":").unwrap();
        merge_json_key(&path, "mcpServers", json!({}));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"security\":{\"auth\":");
        // missing → created; no temp files left behind
        let fresh = dir.join("sub").join("opencode.json");
        merge_json_key(&fresh, "mcp", json!({}));
        assert!(json_has_key(&fresh, "mcp"));
        let leftovers = std::fs::read_dir(&dir).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).count();
        assert_eq!(leftovers, 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn usage_scan_counts_the_last_5_hours() {
        let home = std::env::temp_dir().join(format!("renviel-usage-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(home.join("projects/p")).unwrap();
        let line = |ago_h: i64, toks: u64| {
            let ts = (chrono::Utc::now() - chrono::Duration::hours(ago_h)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
            format!(r#"{{"type":"assistant","timestamp":"{ts}","message":{{"usage":{{"input_tokens":{toks},"output_tokens":0}}}}}}"#)
        };
        let body = [line(1, 100), line(4, 20), line(7, 1000), line(30, 5000)].join("\n");
        std::fs::write(home.join("projects/p/s.jsonl"), body).unwrap();
        let (_, profile, _) = mcp_fixture(Provider::Claude, &home, None);
        let (_, daily, h5) = scan_usage_full(&profile);
        assert_eq!(h5, 120, "only records newer than 5h");
        assert_eq!(daily.values().sum::<u64>(), 6120);
        let _ = std::fs::remove_dir_all(&home);
    }

    fn usage_profile(provider: Provider, home: &Path) -> Profile {
        Profile {
            id: "p".into(),
            provider,
            label: "t".into(),
            home_dir: Some(home.to_path_buf()),
            account_hint: None,
            auth_kind: None,
            quota: None,
            plan_type: None,
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        }
    }

    fn iso(t: chrono::DateTime<chrono::Utc>) -> String {
        t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
    }

    #[test]
    fn reverse_line_reader_crosses_chunks_and_honours_the_cap() {
        let dir = std::env::temp_dir().join(format!("renviel-revlines-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("x.jsonl");
        std::fs::write(&f, "one\ntwo\nthree").unwrap();
        let mut seen = Vec::new();
        let whole = for_each_line_rev_in(&f, 1 << 20, 3, |l| {
            seen.push(String::from_utf8_lossy(l).into_owned());
            true
        });
        assert!(whole);
        assert_eq!(seen, ["three", "two", "one"]);
        // the cap stops the scan before the start of the file
        let mut seen = Vec::new();
        let whole = for_each_line_rev_in(&f, 6, 3, |l| {
            seen.push(String::from_utf8_lossy(l).into_owned());
            true
        });
        assert!(!whole);
        assert_eq!(seen, ["three"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A codex rollout: one earlier turn, then this turn with a re-announced
    /// usage record, one record per rate-limit bucket and a final reply that
    /// mentions rate_limits.
    fn codex_rollout(t0: chrono::DateTime<chrono::Utc>) -> String {
        let at = |s: i64| iso(t0 + chrono::Duration::seconds(s));
        let tc = |s: i64, total: (u64, u64, u64), last: (u64, u64, u64), rl: &str| {
            format!(
                r#"{{"timestamp":"{}","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":{},"output_tokens":{},"total_tokens":{}}},"last_token_usage":{{"input_tokens":{},"output_tokens":{},"reasoning_output_tokens":0,"total_tokens":{}}},"model_context_window":272000}},"rate_limits":{rl}}}}}"#,
                at(s), total.0, total.1, total.2, last.0, last.1, last.2
            )
        };
        let codex = |pct: u32, plan: &str| {
            format!(r#"{{"limit_id":"codex","primary":{{"used_percent":{pct},"window_minutes":300}},"secondary":{{"used_percent":52,"window_minutes":10080}},"plan_type":{plan},"credits":{{"balance":"5"}}}}"#)
        };
        let spark = r#"{"limit_id":"codex_bengalfox","primary":{"used_percent":0,"window_minutes":300},"secondary":{"used_percent":0,"window_minutes":10080},"plan_type":null}"#;
        let premium = r#"{"limit_id":"premium","primary":null,"secondary":null,"plan_type":null}"#;
        [
            format!(r#"{{"timestamp":"{}","type":"turn_context","payload":{{"model":"gpt-old","effort":"low"}}}}"#, at(-600)),
            tc(-540, (900, 100, 1000), (900, 100, 1000), &codex(10, "\"plus\"")),
            format!(r#"{{"timestamp":"{}","type":"turn_context","payload":{{"model":"gpt-6-astra","effort":"high"}}}}"#, at(1)),
            // the first response's headers re-announce the previous usage
            tc(2, (900, 100, 1000), (900, 100, 1000), &codex(20, "\"plus\"")),
            tc(3, (1400, 200, 1600), (500, 100, 600), &codex(25, "\"plus\"")),
            tc(3, (1400, 200, 1600), (500, 100, 600), spark),
            tc(4, (1750, 250, 2000), (350, 50, 400), premium),
            format!(r#"{{"timestamp":"{}","type":"event_msg","payload":{{"type":"task_complete","last_agent_message":"Fixed the rate_limits parser"}}}}"#, at(5)),
        ]
        .join("\n")
            + "\n"
    }

    /// After a `thread/revert` Codex writes the thread's later turns to a new
    /// file, `rollout-<time>-<thread>_<segment>.jsonl` (0.174.0): the turn after a
    /// native rewind reads that one, not the remembered file from before the cut.
    #[test]
    fn codex_turn_usage_follows_the_thread_into_its_file_after_a_revert() {
        let id = "01a250c2-d4af-7013-ae95-f7655b667385";
        let seg = "01a250c2-db0b-7a42-9e9b-667eefa329c9";
        assert!(is_codex_rollout_of(&format!("rollout-2026-12-07T16-47-55-{id}.jsonl"), id));
        assert!(is_codex_rollout_of(&format!("rollout-2026-12-07T16-47-57-{id}_{seg}.jsonl"), id));
        assert!(!is_codex_rollout_of(&format!("rollout-2026-12-07T16-47-57-{id}_{seg}.jsonl"), seg), "a segment is no thread of its own");
        assert!(!is_codex_rollout_of(&format!("rollout-2026-12-07T16-47-55-x{id}.jsonl"), id));
        assert!(!is_codex_rollout_of(&format!("rollout-2026-12-07T16-47-55-{id}.json"), id));
        assert!(!is_codex_rollout_of("rollout-a-.jsonl", ""));

        let home = std::env::temp_dir().join(format!("renviel-codexrevert-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let dir = home.join("sessions/2026/12/07");
        std::fs::create_dir_all(&dir).unwrap();
        let profile = usage_profile(Provider::Codex, &home);
        let t0 = chrono::Utc::now() - chrono::Duration::hours(1);
        std::fs::write(dir.join(format!("rollout-2026-12-07T16-47-55-{id}.jsonl")), codex_rollout(t0)).unwrap();
        // the turn before the cut: the thread's only file, remembered
        let u = read_rollout_usage(&profile, Path::new("/w"), id, t0, false).unwrap();
        assert_eq!(u.model.as_deref(), Some("gpt-6-astra"));
        // reverted, then a turn on another model: Codex writes it to a new file
        std::thread::sleep(std::time::Duration::from_millis(30));
        let t1 = chrono::Utc::now();
        let after = [
            format!(r#"{{"timestamp":"{}","type":"turn_context","payload":{{"model":"gpt-after-cut","effort":"low"}}}}"#, iso(t1 + chrono::Duration::seconds(1))),
            format!(
                r#"{{"timestamp":"{}","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":70,"output_tokens":7,"total_tokens":77}},"last_token_usage":{{"input_tokens":70,"output_tokens":7,"reasoning_output_tokens":0,"total_tokens":77}},"model_context_window":272000}},"rate_limits":null}}}}"#,
                iso(t1 + chrono::Duration::seconds(2))
            ),
        ]
        .join("\n")
            + "\n";
        std::fs::write(dir.join(format!("rollout-2026-12-07T16-47-57-{id}_{seg}.jsonl")), after).unwrap();
        let u = read_rollout_usage(&profile, Path::new("/w"), id, t1, false).unwrap();
        assert_eq!(u.model.as_deref(), Some("gpt-after-cut"), "the file the thread went on in");
        assert_eq!((u.turn_in, u.turn_out), (Some(70), Some(7)));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn codex_turn_usage_reads_the_turn_and_the_codex_bucket() {
        let home = std::env::temp_dir().join(format!("renviel-codexturn-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let dir = home.join("sessions/2026/09/25");
        std::fs::create_dir_all(&dir).unwrap();
        let t0 = chrono::Utc::now() - chrono::Duration::hours(1);
        std::fs::write(dir.join("rollout-2026-09-25T10-00-00-th1.jsonl"), codex_rollout(t0)).unwrap();
        let profile = usage_profile(Provider::Codex, &home);

        let u = read_rollout_usage(&profile, Path::new("/w"), "th1", t0, false).unwrap();
        assert_eq!(u.model.as_deref(), Some("gpt-6-astra"));
        assert_eq!(u.effort.as_deref(), Some("high"));
        // the codex bucket — not Spark's 0% or premium's empty windows
        assert_eq!(u.windows.len(), 2);
        assert_eq!(u.windows[0].used_percent, 25.0);
        assert_eq!(u.plan.as_deref(), Some("plus"));
        assert_eq!(u.credits.as_deref(), Some("5"));
        // every request of the turn once: 500+350 in, 100+50 out
        assert_eq!((u.turn_in, u.turn_out), (Some(850), Some(150)));
        assert_eq!((u.thread_in, u.thread_out), (Some(1750), Some(250)));
        assert_eq!((u.ctx_used, u.ctx_window), (Some(400), Some(272000)));

        // history: each usage once (1000 + 600 + 400), newest codex quota
        let (rl, daily, h5) = scan_usage_full(&profile);
        assert_eq!(daily.values().sum::<u64>(), 2000);
        assert_eq!(h5, 2000);
        assert_eq!(rl.unwrap().pointer("/primary/used_percent").and_then(|x| x.as_u64()), Some(25));
        // what a rollout says from before the sign-in now there may be another person's
        std::fs::write(home.join("auth.json"), "{}").unwrap();
        let signed_in = std::fs::File::options().write(true).open(home.join("auth.json")).unwrap();
        for (ago, kept) in [(0, false), (30 * 24, true)] {
            signed_in.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(ago * 3600)).unwrap();
            assert_eq!(scan_usage(&profile).0.is_some(), kept, "{ago}");
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    /// A claude transcript: an earlier turn, then this turn — one API
    /// message per content-block line, a sidechain request, and a closing
    /// API-error message.
    fn claude_transcript(t0: chrono::DateTime<chrono::Utc>) -> String {
        let at = |s: i64| iso(t0 + chrono::Duration::seconds(s));
        let msg = |s: i64, id: &str, model: &str, u: (u64, u64, u64, u64), extra: &str| {
            format!(
                r#"{{"type":"assistant","timestamp":"{}","requestId":"req_{id}"{extra},"message":{{"id":"{id}","model":"{model}","content":[{{"type":"text","text":"x"}}],"usage":{{"input_tokens":{},"cache_read_input_tokens":{},"cache_creation_input_tokens":{},"output_tokens":{}}}}}}}"#,
                at(s), u.0, u.1, u.2, u.3
            )
        };
        let user = |s: i64| format!(r#"{{"type":"user","timestamp":"{}","message":{{"role":"user","content":"go"}}}}"#, at(s));
        [
            user(-300),
            msg(-240, "msg_1", "claude-opus-4-7", (10, 1000, 200, 50), ""),
            msg(-240, "msg_1", "claude-opus-4-7", (10, 1000, 200, 50), ""),
            user(1),
            msg(2, "msg_2", "claude-opus-4-7", (5, 1200, 100, 30), ""),
            msg(2, "msg_2", "claude-opus-4-7", (5, 1200, 100, 40), ""),
            msg(3, "msg_s", "claude-haiku-4-5", (100, 0, 0, 10), r#","isSidechain":true"#),
            msg(4, "msg_3", "claude-opus-4-7", (3, 1400, 0, 60), ""),
            msg(5, "msg_e", "<synthetic>", (0, 0, 0, 0), r#","isApiErrorMessage":true,"error":"rate_limit""#),
        ]
        .join("\n")
            + "\n"
    }

    #[test]
    fn claude_turn_usage_counts_each_message_once() {
        let home = std::env::temp_dir().join(format!("renviel-claudeturn-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(home.join("projects/-w")).unwrap();
        let t0 = chrono::Utc::now() - chrono::Duration::hours(1);
        std::fs::write(home.join("projects/-w/sid.jsonl"), claude_transcript(t0)).unwrap();
        let profile = usage_profile(Provider::Claude, &home);

        let u = read_rollout_usage(&profile, Path::new("/w"), "sid", t0, false).unwrap();
        // the API-error message's "<synthetic>" is no model
        assert_eq!(u.model.as_deref(), Some("claude-opus-4-7"));
        // the main thread's latest real request, not the error's zeros
        assert_eq!(u.ctx_used, Some(3 + 1400 + 60));
        // msg_3 + the sidechain + msg_2 (its newest line) — msg_2 once
        assert_eq!(u.turn_in, Some(1403 + 100 + 1305));
        assert_eq!(u.turn_out, Some(60 + 10 + 40));
        assert_eq!(u.thread_in, None, "only read when asked for");

        let u = read_rollout_usage(&profile, Path::new("/w"), "sid", t0, true).unwrap();
        assert_eq!(u.thread_in, Some(1403 + 100 + 1305 + 1210));
        assert_eq!(u.thread_out, Some(60 + 10 + 40 + 50));

        // history: every message once, keyed by the local day
        let (rl, daily, h5) = scan_usage_full(&profile);
        assert!(rl.is_none());
        let total = 1260 + 1345 + 110 + 1463;
        assert_eq!(daily.values().sum::<u64>(), total);
        assert_eq!(h5, total);
        let days = [local_day(t0 - chrono::Duration::seconds(240)), local_day(t0 + chrono::Duration::seconds(5))];
        assert!(daily.keys().all(|k| days.contains(k)), "{daily:?} vs local {days:?}");
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn grok_approvals_allowed_once_and_never_twice() {
        let dir = std::env::temp_dir().join(format!("renviel-grokweb-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");
        // a 0.1.3 file: its web-tools block is replaced, not kept next to ours
        std::fs::write(
            &path,
            format!("model = \"grok-4\"\n\n{GROK_WEB_BEGIN}\n[permission]\nallow = [\"WebSearch\", \"WebFetch\"]\n{GROK_WEB_END}\n"),
        )
        .unwrap();
        let servers = json!({ "fs": { "command": "npx" } });
        sync_grok_config(&path, &servers);
        let first = std::fs::read_to_string(&path).unwrap();
        sync_grok_config(&path, &servers); // stable: no rewrite, no growth
        sync_grok_config(&path, &servers);
        let t = std::fs::read_to_string(&path).unwrap();
        assert_eq!(t, first);
        assert_eq!(t.matches("[permission]").count(), 1);
        assert!(!t.contains(GROK_WEB_BEGIN));
        // MCP servers are pre-approved next to the web tools (Ask mode can't
        // be answered headless)
        assert!(t.contains("allow = [\"WebSearch\", \"WebFetch\", \"MCPTool(fs__*)\"]"));
        assert!(t.contains("[mcp_servers.\"fs\"]"));
        assert!(t.find(MCP_TOML_BEGIN) < t.find(GROK_PERM_BEGIN), "fixed block order");
        // the user's own permission table wins in any TOML form — ours is
        // removed, never a second (invalid) table
        for own in [
            "[permission]\nmode = \"ask\"\n",
            "[permission] # mine\nmode = \"ask\"\n",
            "[ \"permission\" ]\nmode = \"ask\"\n",
            "permission.allow = [\"Bash\"]\n",
            "permission = { allow = [\"Bash\"] }\n",
            "[permission.rules]\nx = 1\n",
        ] {
            std::fs::write(&path, own).unwrap();
            sync_grok_config(&path, &servers);
            let t = std::fs::read_to_string(&path).unwrap();
            assert!(!t.contains("WebSearch"), "{own:?}");
            assert!(t.starts_with(own), "{own:?}");
        }
        // a nested key of that name isn't the top-level table
        std::fs::write(&path, "[ui]\npermission = \"x\"\n").unwrap();
        sync_grok_config(&path, &json!({}));
        assert!(std::fs::read_to_string(&path).unwrap().contains(GROK_PERM_BEGIN));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn grok_mcp_block_is_managed() {
        let dir = std::env::temp_dir().join(format!("renviel-grok-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");
        std::fs::write(&path, "model = \"grok-4\"\n\n[permission]\nmode = \"ask\"\n").unwrap();
        let servers = json!({ "fs": { "command": "npx", "args": ["-y", "s"], "env": { "K": "a\"b" } } });
        sync_grok_config(&path, &servers);
        sync_grok_config(&path, &servers); // idempotent
        let t = std::fs::read_to_string(&path).unwrap();
        assert_eq!(t.matches(MCP_TOML_BEGIN).count(), 1);
        assert!(t.starts_with("model = \"grok-4\""));
        assert!(t.contains("[mcp_servers.\"fs\"]\ncommand = \"npx\"\nargs = [\"-y\", \"s\"]\nenv = { \"K\" = \"a\\\"b\" }"));
        // removing every server drops the block, keeps the user's settings
        // byte for byte
        sync_grok_config(&path, &json!({}));
        let t = std::fs::read_to_string(&path).unwrap();
        assert_eq!(t, "model = \"grok-4\"\n\n[permission]\nmode = \"ask\"\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn grok_config_keeps_what_it_cannot_own() {
        let dir = std::env::temp_dir().join(format!("renviel-grokown-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");
        let servers = json!({ "fs": { "command": "npx" }, "gh": { "command": "gh-mcp" } });
        // not UTF-8 (an ANSI comment): left alone, never rebuilt from our
        // blocks only
        let ansi = b"model = \"grok-4\" # \xfcber\n".to_vec();
        std::fs::write(&path, &ansi).unwrap();
        sync_grok_config(&path, &servers);
        assert_eq!(std::fs::read(&path).unwrap(), ansi);
        // a server the user's own config defines — in any form — isn't
        // added a second time (invalid TOML), nor pre-approved
        for own in [
            "[mcp_servers.fs]\ncommand = \"mine\"\n",
            "[mcp_servers.\"fs\".env]\nK = \"v\"\n",
            "[ mcp_servers . 'fs' ] # mine\ncommand = \"mine\"\n",
            "[mcp_servers]\nfs = { command = \"mine\" }\n",
            "mcp_servers.fs.command = \"mine\"\n",
        ] {
            std::fs::write(&path, own).unwrap();
            sync_grok_config(&path, &servers);
            let t = std::fs::read_to_string(&path).unwrap();
            assert!(t.starts_with(own), "{own:?}");
            assert!(!t.contains("[mcp_servers.\"fs\"]\n"), "{own:?}");
            assert!(t.contains("[mcp_servers.\"gh\"]\n"), "{own:?}");
            assert!(t.contains("allow = [\"WebSearch\", \"WebFetch\", \"MCPTool(gh__*)\"]"), "{own:?}");
        }
        // an inline table closes mcp_servers: no header may add to it
        std::fs::write(&path, "mcp_servers = { fs = { command = \"mine\" } }\n").unwrap();
        sync_grok_config(&path, &servers);
        assert!(!std::fs::read_to_string(&path).unwrap().contains(MCP_TOML_BEGIN));
        // a table the CLI added before our trailing end marker (toml_edit
        // keeps the file's last comment last) is kept, the marker dropped
        std::fs::write(
            &path,
            format!("model = \"grok-4\"\n\n{MCP_TOML_BEGIN}\n[mcp_servers.\"old\"]\ncommand = \"x\"\n\n[ui]\ntheme = \"dark\"\n{MCP_TOML_END}\n"),
        )
        .unwrap();
        sync_grok_config(&path, &servers);
        let t = std::fs::read_to_string(&path).unwrap();
        assert!(t.starts_with("model = \"grok-4\"\n\n[ui]\ntheme = \"dark\"\n\n"), "{t}");
        assert!(!t.contains("\"old\""), "{t}");
        assert_eq!(t.matches(MCP_TOML_END).count(), 1, "{t}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn toml_key_forms() {
        assert!(toml_defines_path("[a.\"b\\\"c\"]\n", &["a", "b\"c"]));
        assert!(toml_defines_path("[[mcp_servers]]\n", &["mcp_servers", "fs"]), "array of tables");
        assert!(toml_defines_path("[x]\n[mcp_servers]\n# fs = 1\nfs.command = \"a\"\n", &["mcp_servers", "fs"]));
        assert!(!toml_defines_path("[x]\nmcp_servers.fs = 1\n", &["mcp_servers", "fs"]), "nested under [x]");
        assert!(!toml_defines_path("[mcp_servers.fsx]\n[mcp_servers.gh]\nfs = 1\n", &["mcp_servers", "fs"]));
        // basic strings stay one valid line whatever the value holds
        assert_eq!(toml_escape("a\"b\\c\nd\te\u{1}"), "a\\\"b\\\\c\\nd\\te\\u0001");
    }

    #[test]
    fn crashed_atomic_writes_are_swept() {
        let dir = std::env::temp_dir().join(format!("renviel-tmpsweep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(600);
        let make = |name: &str, mtime: std::time::SystemTime| {
            let f = std::fs::File::create(dir.join(name)).unwrap();
            f.set_modified(mtime).unwrap();
        };
        make(".renviel-mcp.json.123-4.tmp", old);
        make(".config.toml.77-0.tmp", old);
        make(".config.toml.77-1.tmp", std::time::SystemTime::now()); // in flight
        make(".other.json.1-2.tmp", old); // not ours
        make("renviel-mcp.json", old);
        sweep_stale_temps(&dir);
        let mut left: Vec<String> =
            std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, [".config.toml.77-1.tmp", ".other.json.1-2.tmp", "renviel-mcp.json"]);
        // a failed write leaves no temp file: the target is a directory, so
        // the rename fails after the temp was written
        std::fs::create_dir_all(dir.join("mcp.json").join("x")).unwrap();
        assert!(write_file_atomic(&dir.join("mcp.json"), "{}").is_err());
        assert!(!std::fs::read_dir(&dir).unwrap().flatten().any(|e| {
            let n = e.file_name().to_string_lossy().into_owned();
            n.starts_with(".mcp.json.") && n.ends_with(".tmp")
        }));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_settings_get_new_defaults() {
        // a pre-existing settings.json knows none of the newer fields
        let st: crate::model::Settings =
            serde_json::from_str(r#"{"theme":"light","models":{"codex":""},"bins":{"claude":"  "}}"#).unwrap();
        assert_eq!(st.global_hotkey, crate::model::DEFAULT_HOTKEY);
        assert!(st.auto_update_check);
        assert_eq!(st.update_channel, "stable");
        assert_eq!(st.ui_scale, 1.0);
        assert_eq!(st.density, "comfortable");
        // empty model / whitespace bin mean "unset", never `-m ""`
        assert_eq!(st.model(Provider::Codex), None);
        assert_eq!(st.bin(Provider::Claude), None);
    }

    #[test]
    fn npm_shim_target() {
        let shim = r#"@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\node.exe" (
  SET "_prog=%dp0%\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*
"#;
        let dir = Path::new("npm");
        assert_eq!(
            parse_npm_shim(shim, dir),
            Some(dir.join("node_modules").join("@openai").join("codex").join("bin").join("codex.js"))
        );
        // legacy %~dp0 form pointing at a packaged exe
        let old = "@\"%~dp0\\node_modules\\x\\bin\\x.exe\"   %*\r\n";
        assert_eq!(
            parse_npm_shim(old, dir),
            Some(dir.join("node_modules").join("x").join("bin").join("x.exe"))
        );
        assert_eq!(parse_npm_shim("@echo off\r\nnode foo.js %*", dir), None);
    }



    /// every provider's build_command must produce a runnable Command for
    #[test]
    fn failed_result_names_no_provider() {
        let t = |j: &str| result_error_text(&serde_json::from_str(j).unwrap());
        assert_eq!(t(r#"{"type":"result","is_error":true,"result":"boom"}"#), "boom");
        assert_eq!(t(r#"{"type":"result","is_error":true,"error":{"message":"search failed"}}"#), "search failed");
        assert_eq!(t(r#"{"type":"result","is_error":true,"errors":["a","b"]}"#), "a\nb");
        assert!(t(r#"{"type":"result","is_error":true,"subtype":"error_during_execution"}"#).contains("error_during_execution"));
        assert!(!t(r#"{"type":"result","is_error":true}"#).to_lowercase().contains("claude"));
    }

    /// every declared permission option without panicking — the arm table
    /// and flag assembly are exercised even without the CLIs installed
    #[test]
    fn build_command_all_providers() {
        let settings = Settings::default();
        let bin = PathBuf::from("/bin/true");
        for provider in Provider::all() {
            let profile = Profile {
                id: "p".into(),
                provider: *provider,
                label: "t".into(),
                home_dir: Some(PathBuf::from("/tmp/renviel-test-home")),
                account_hint: None,
                auth_kind: None,
                quota: None,
                plan_type: None,
                credits_balance: None,
                sync_setup: false,
                endpoint: None,
                login_expires_at: None, readings_of: None, created_at: 0,
            };
            let session = Session {
                id: "s".into(),
                title: "t".into(),
                workdir: PathBuf::from("/tmp"),
                profile_id: "p".into(),
                cli_session_id: Some("cli-1".into()),
                model: Some("test-model".into()),
                effort: Some("high".into()),
                last_model: None,
                context_used: None,
                context_window: None,
                tokens_in: 0,
                tokens_out: 0,
                messages: vec![ChatMsg::new("user", "text", "hi")].into(),
                handoffs: vec![],
                created_at: 0,
                updated_at: 0,
                pinned: false,
                web_search: false,
                read_only: false,
                extra_dirs: Vec::new(),
                forked_from: None,
                fork_pending: false,
                seed_context: None,
                cli_rewind: None,
                pending_note: None,
                worktree: None,
                compare: None,
                resume_at: None,
                archived_at: None,
                cli_cost: None,
                cli_instructions: None,
                fast: false,
            };
            for perm in ["default", "plan", "yolo", "auto", "trust-all"] {
                let mut s = settings.clone();
                s.permissions
                    .insert(provider.as_str().to_string(), perm.to_string());
                // Antigravity's turn is JSON-RPC on stdin (antigravity.rs): nothing on
                // argv, and the effort it sends is the ACP spec's
                if *provider == Provider::Antigravity {
                    let spec = crate::acp_spec(crate::acp_agents::Agent::Antigravity, &profile, &session, &s, "do the thing", &[], false, false, true);
                    assert_eq!(spec.effort, applied_effort(*provider, &session, &s));
                    // each launch unpacks into a temp folder of its own, which the
                    // runner finds on the command and removes once the agent is reaped
                    if perm == "default" {
                        let cmd = build_command(&bin, &profile, &session, &s, "do the thing", &[]);
                        let dir = crate::antigravity::run_temp_of(cmd.as_std()).expect("a run temp folder");
                        assert!(dir.is_dir());
                        crate::antigravity::remove_run_temp(&dir);
                        assert!(!dir.exists());
                    }
                    continue;
                }
                let cmd = build_command(&bin, &profile, &session, &s, "do the thing", &[]);
                let argv: Vec<_> = cmd.as_std().get_args().collect();
                assert!(!argv.is_empty(), "{provider:?}/{perm} produced no args");
                // the effort the turn footer shows is exactly the one passed
                let passed = argv.iter().any(|a| a.to_string_lossy().contains("high"));
                assert_eq!(
                    passed,
                    applied_effort(*provider, &session, &s).is_some(),
                    "{provider:?}/{perm}: applied_effort out of sync with build_command"
                );
            }
        }
    }

    /// Windows codex writes only through a configured sandbox
    #[test]
    fn windows_codex_sandbox() {
        let dir = std::env::temp_dir().join(format!("rv-codex-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let profile = |provider| Profile {
            id: "p".into(),
            provider,
            label: "t".into(),
            home_dir: Some(dir.clone()),
            account_hint: None,
            auth_kind: None,
            quota: None,
            plan_type: None,
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        };
        let session = Session {
            id: "s".into(),
            title: "t".into(),
            workdir: std::env::temp_dir(),
            profile_id: "p".into(),
            cli_session_id: None,
            model: None,
            effort: None,
            last_model: None,
            context_used: None,
            context_window: None,
            tokens_in: 0,
            tokens_out: 0,
            messages: vec![].into(),
            handoffs: vec![],
            created_at: 0,
            updated_at: 0,
            pinned: false,
            web_search: false,
            read_only: false,
            extra_dirs: Vec::new(),
            forked_from: None,
            fork_pending: false,
            seed_context: None,
            cli_rewind: None,
            pending_note: None,
            worktree: None,
            compare: None,
            resume_at: None,
            archived_at: None,
            cli_cost: None,
            cli_instructions: None,
            fast: false,
        };
        let run = |perm: &str| -> Vec<String> {
            let mut s = Settings::default();
            s.permissions.insert("codex".into(), perm.into());
            let cmd = build_command(Path::new("/bin/true"), &profile(Provider::Codex), &session, &s, "x", &[]);
            cmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect()
        };
        let flag = "windows.sandbox=\"unelevated\"".to_string();
        assert_eq!(run("full-auto").contains(&flag), cfg!(target_os = "windows"));
        assert_eq!(run("workspace-write").contains(&flag), cfg!(target_os = "windows"));
        assert!(!run("read-only").contains(&flag));
        assert!(!run("danger-full-access").contains(&flag));
        // a sandbox the profile's own config picked wins
        std::fs::write(dir.join("config.toml"), "model = \"x\"\n[windows]\nsandbox = \"elevated\"\n").unwrap();
        assert!(codex_windows_sandbox_set(&dir));
        assert!(!run("full-auto").contains(&flag));
        std::fs::write(dir.join("config.toml"), "[tui]\nsandbox = 1\n").unwrap();
        assert!(!codex_windows_sandbox_set(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A turn and the account's own terminal (term_cli.rs) run under ONE
    /// environment: what `cli_env_ops` says is what the turn's command holds.
    #[test]
    fn a_turn_applies_the_shared_cli_environment() {
        let dir = std::env::temp_dir().join(format!("rv-env-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let session = crate::new_session("p".into(), std::env::temp_dir());
        for allow in [false, true] {
            let settings = Settings { allow_api_billing: allow, ..Settings::default() };
            for provider in Provider::all() {
                let profile = Profile {
                    id: "p".into(),
                    provider: *provider,
                    label: "t".into(),
                    home_dir: Some(dir.clone()),
                    account_hint: None,
                    auth_kind: None,
                    quota: None,
                    plan_type: None,
                    credits_balance: None,
                    sync_setup: false,
                    endpoint: None,
                    login_expires_at: None, readings_of: None, created_at: 0,
                };
                let cmd = build_command(Path::new("/bin/true"), &profile, &session, &settings, "x", &[]);
                let envs: std::collections::HashMap<_, _> = cmd.as_std().get_envs().collect();
                for op in cli_env_ops(&profile, &settings) {
                    match op {
                        // the last change to a variable is the one that counts
                        EnvOp::Set(k, v) => assert_eq!(envs.get(std::ffi::OsStr::new(&k)), Some(&Some(v.as_os_str())), "{provider:?} {k}"),
                        // a removal is recorded on the command as an explicit "unset"
                        EnvOp::Remove(k) => assert!(
                            matches!(envs.get(std::ffi::OsStr::new(&k)), Some(None)),
                            "{provider:?} {k} isn't removed from the turn's environment"
                        ),
                    }
                }
            }
        }
        // the codex home and the billing strip, concretely
        let p = |provider| Profile {
            id: "p".into(),
            provider,
            label: "t".into(),
            home_dir: Some(dir.clone()),
            account_hint: None,
            auth_kind: None,
            quota: None,
            plan_type: None,
            credits_balance: None,
            sync_setup: false,
            endpoint: None,
            login_expires_at: None, readings_of: None, created_at: 0,
        };
        let ops = cli_env_ops(&p(Provider::Codex), &Settings::default());
        assert!(ops.contains(&EnvOp::Set("CODEX_HOME".into(), dir.clone().into_os_string())));
        assert!(ops.contains(&EnvOp::Remove("OPENAI_API_KEY".into())));
        assert!(ops.contains(&EnvOp::Remove("CODEX_API_KEY".into())));
        let allowed = Settings { allow_api_billing: true, ..Settings::default() };
        let ops = cli_env_ops(&p(Provider::Codex), &allowed);
        assert!(!ops.contains(&EnvOp::Remove("OPENAI_API_KEY".into())));
        assert!(ops.contains(&EnvOp::Remove("CODEX_API_KEY".into())));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// the app-server snapshot (schema from `codex app-server
    /// generate-json-schema`, 0.155) lands in the fields usage reads
    #[test]
    fn codex_rate_limits_map_to_usage() {
        let rl = json!({"primary": {"usedPercent": 42, "windowDurationMins": 300, "resetsAt": 1790000000},
            "secondary": null, "planType": "plus", "credits": {"hasCredits": true, "unlimited": false, "balance": "12.5"}});
        let u = codex_rate_limits_to_usage(&rl);
        let w = parse_quota_window(&api_window_to_rollout(&u["rate_limit"]["primary_window"])).unwrap();
        assert_eq!(w.window_minutes, 300);
        assert_eq!(w.used_percent, 42.0);
        assert!(u["rate_limit"]["secondary_window"].is_null());
        assert_eq!(u["plan_type"], "plus");
        assert_eq!(u["credits"]["balance"], "12.5");
        // the null secondary is left out — not a fake 0-minute, 0% window
        let ws = codex_usage_windows(&u);
        assert_eq!(ws.len(), 1);
        assert_eq!((ws[0].window_minutes, ws[0].used_percent), (300, 42.0));
        assert!(api_window_to_rollout(&Value::Null).is_null());
        // only the secondary reported: it alone
        let weekly = json!({"primary": null,
            "secondary": {"usedPercent": 7, "windowDurationMins": 10080, "resetsAt": null}});
        let ws = codex_usage_windows(&codex_rate_limits_to_usage(&weekly));
        assert_eq!(ws.len(), 1);
        assert_eq!(ws[0].window_minutes, 10080);
        // neither window: no live quota at all, so the stored snapshot stays
        let none = json!({"primary": null, "secondary": null});
        assert!(codex_usage_windows(&codex_rate_limits_to_usage(&none)).is_empty());
    }

    #[test]
    fn grok_2_is_told_from_1_by_its_files() {
        let dir = std::env::temp_dir().join(format!("rv-grok-2-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for (name, two) in [
            ("agent-host-2.0.25-macos-aarch64", Some(true)),
            ("agent-host.exe", Some(true)),
            ("grok-macos-aarch64", Some(false)),
            ("grok-1.0.116-macos-aarch64", Some(false)),
            ("grok-2.1.0-macos-aarch64", Some(true)),
            ("grok", None),
        ] {
            let f = dir.join(name);
            std::fs::write(&f, "12345").unwrap();
            assert_eq!(is_grok_2(&f), two, "{name}");
        }
        let exe = dir.join("grok.exe");
        std::fs::write(&exe, "12345").unwrap();
        assert_eq!(is_grok_2(&exe), Some(true), "a copy of agent-host.exe");
        std::fs::write(&exe, "1.x").unwrap();
        assert_eq!(is_grok_2(&exe), Some(false), "1.x put back beside it");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// session capabilities map onto each CLI's own flags
    #[test]
    fn capability_flags() {
        let settings = Settings::default();
        let bin = PathBuf::from("/bin/true");
        let args = |provider: Provider, f: &dyn Fn(&mut Session)| -> Vec<String> {
            let profile = Profile {
                id: "p".into(),
                provider,
                label: "t".into(),
                home_dir: Some(PathBuf::from("/tmp/renviel-test-home")),
                account_hint: None,
                auth_kind: None,
                quota: None,
                plan_type: None,
                credits_balance: None,
                sync_setup: false,
                endpoint: None,
                login_expires_at: None, readings_of: None, created_at: 0,
            };
            let mut session = Session {
                id: "s".into(),
                title: "t".into(),
                workdir: PathBuf::from("/tmp"),
                profile_id: "p".into(),
                cli_session_id: None,
                model: None,
                effort: None,
                last_model: None,
                context_used: None,
                context_window: None,
                tokens_in: 0,
                tokens_out: 0,
                messages: vec![ChatMsg::new("user", "text", "hi")].into(),
                handoffs: vec![],
                created_at: 0,
                updated_at: 0,
                pinned: false,
                web_search: false,
                read_only: false,
                extra_dirs: vec!["/tmp/extra".into()],
                forked_from: None,
                fork_pending: false,
                seed_context: None,
                cli_rewind: None,
                pending_note: None,
                worktree: None,
                compare: None,
                resume_at: None,
                archived_at: None,
                cli_cost: None,
                cli_instructions: None,
                fast: false,
            };
            f(&mut session);
            build_command(&bin, &profile, &session, &settings, "go", &["/tmp/a.png".into()])
                .as_std()
                .get_args()
                .map(|a| a.to_string_lossy().to_string())
                .collect()
        };
        // codex: live search is the `web_search="live"` override (the
        // top-level --search never reaches exec); --add-dir on new sessions
        let a = args(Provider::Codex, &|s| s.web_search = true);
        assert_eq!(a[0], "exec");
        assert!(!a.contains(&"--search".to_string()), "--search isn't forwarded to exec");
        assert!(a.windows(2).any(|w| w[0] == "-c" && w[1] == "web_search=\"live\""));
        let off = args(Provider::Codex, &|_| {});
        assert!(!off.iter().any(|x| x.starts_with("web_search")), "off = codex's own default");
        assert!(a.windows(2).any(|w| w[0] == "--add-dir" && w[1] == "/tmp/extra"));
        // claude native fork
        let a = args(Provider::Claude, &|s| {
            s.cli_session_id = Some("c1".into());
            s.fork_pending = true;
        });
        assert!(a.contains(&"--fork-session".to_string()) && a.contains(&"--add-dir".to_string()));
        // opencode fork + native file
        let a = args(Provider::OpenCode, &|s| {
            s.cli_session_id = Some("o1".into());
            s.fork_pending = true;
        });
        assert!(a.contains(&"--fork".to_string()) && a.windows(2).any(|w| w[0] == "-f"));
        // copilot attachment
        assert!(args(Provider::Copilot, &|_| {}).contains(&"--attachment".to_string()));
        // copilot: only the kinds `--attachment` takes (the rest is named in the preamble)
        {
            let bin = PathBuf::from("/usr/bin/true");
            let profile: Profile = serde_json::from_value(serde_json::json!({
                "id": "p", "provider": "copilot", "label": "C", "home_dir": "/tmp/renviel-copilot-attach", "created_at": 0
            }))
            .unwrap();
            let session: Session = serde_json::from_value(serde_json::json!({
                "id": "s", "title": "t", "workdir": "/tmp", "profile_id": "p", "cli_session_id": null,
                "messages": [], "handoffs": [], "created_at": 0, "updated_at": 0
            }))
            .unwrap();
            let atts: Vec<String> = ["/tmp/a.rs", "/tmp/b.PNG", "/tmp/notes.md", "/tmp/c.pdf", "/tmp/d.docx", "/tmp/e.csv"].map(String::from).into();
            let a: Vec<String> = build_command(&bin, &profile, &session, &Settings::default(), "go", &atts)
                .as_std()
                .get_args()
                .map(|a| a.to_string_lossy().to_string())
                .collect();
            let attached: Vec<&str> = a.windows(2).filter(|w| w[0] == "--attachment").map(|w| w[1].as_str()).collect();
            assert_eq!(attached, ["/tmp/b.PNG", "/tmp/c.pdf", "/tmp/d.docx"]);
        }
        // codex images are one `--image=` token each: with no extra folders
        // after it, `-i a.png <prompt>` took the prompt for a second image
        for setup in [&(|s: &mut Session| s.extra_dirs.clear()) as &dyn Fn(&mut Session), &|s: &mut Session| {
            s.extra_dirs.clear();
            s.cli_session_id = Some("t1".into());
        }] {
            let a = args(Provider::Codex, setup);
            assert!(!a.contains(&"-i".to_string()), "{a:?}");
            assert_eq!(&a[a.len() - 2..], ["--image=/tmp/a.png".to_string(), "go".to_string()], "{a:?}");
        }
    }

    /// The app-server path (codex_rpc::policy) must mean what `codex exec`'s
    /// flags mean for every permission mode — a drift would silently change
    /// what a turn may do (compared behaviourally on codex-cli 0.157.1).
    #[test]
    fn codex_policy_matches_exec_flags() {
        let value_after = |a: &[String], flag: &str| a.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone());
        let config = |a: &[String], key: &str| {
            a.windows(2)
                .filter(|w| w[0] == "-c")
                .find_map(|w| w[1].strip_prefix(&format!("{key}=")).map(|v| v.trim_matches('"').to_string()))
        };
        for perm in ["workspace-write", "full-auto", "plan", "read-only", "danger-full-access", "something-old"] {
            let pol = crate::codex_rpc::policy(perm);
            let fresh = turn_args(Provider::Codex, perm, &|_| {});
            let resumed = turn_args(Provider::Codex, perm, &|s| s.cli_session_id = Some("t-1".into()));
            if pol.sandbox == "danger-full-access" {
                for a in [&fresh, &resumed] {
                    assert!(a.contains(&"--dangerously-bypass-approvals-and-sandbox".to_string()), "{perm}");
                }
                assert_eq!(pol.approval, "never", "{perm}");
                continue;
            }
            if perm == "full-auto" {
                // `--approve-for-me` = workspace-write + on-request + the automatic reviewer
                assert!(fresh.contains(&"--approve-for-me".to_string()));
                assert_eq!(config(&resumed, "approvals_reviewer").as_deref(), Some(pol.reviewer));
            } else {
                assert_eq!(value_after(&fresh, "-s").as_deref(), Some(pol.sandbox), "{perm}");
                assert_eq!(pol.reviewer, "user", "{perm}");
            }
            assert_eq!(config(&resumed, "sandbox_mode").as_deref(), Some(pol.sandbox), "{perm}");
            // exec never asks: "never" — except Full auto's on-request + reviewer
            let exec_approval = config(&resumed, "approval_policy");
            assert_eq!(exec_approval.as_deref(), Some(if perm == "full-auto" { "on-request" } else { "never" }), "{perm}");
            assert_eq!(exec_approval.as_deref(), Some(pol.approval), "{perm}");
            if perm != "full-auto" {
                assert_eq!(config(&fresh, "approval_policy").as_deref(), Some("never"), "{perm}: named on a first turn too");
            }
        }
    }

    fn turn_cmd(provider: Provider, perm: &str, f: &dyn Fn(&mut Session)) -> Command {
        turn_cmd_with(Path::new("/bin/true"), provider, Path::new("/tmp/renviel-test-home"), "go", perm, f)
    }

    /// `bin` run for `provider`'s profile at `home`, with `prompt`
    fn turn_cmd_with(bin: &Path, provider: Provider, home: &Path, prompt: &str, perm: &str, f: &dyn Fn(&mut Session)) -> Command {
        let (_, profile, _) = mcp_fixture(provider, home, None);
        let mut settings = Settings::default();
        settings.permissions.insert(provider.as_str().into(), perm.into());
        let mut session = test_session();
        f(&mut session);
        build_command(bin, &profile, &session, &settings, prompt, &[])
    }

    /// `--permission-prompts none`: only a run nobody watches, on a Claude that has it
    #[cfg(unix)]
    #[test]
    fn claude_is_told_when_nobody_can_answer() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("renviel-cv-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let (_, profile, settings) = mcp_fixture(Provider::Claude, &dir, None);
        for (says, no_web, mcp, want) in [
            ("2.1.358 (Claude Code)", true, McpApproval::PerMode, true),
            ("2.1.358 (Claude Code)", true, McpApproval::Withheld, false),
            ("2.1.358 (Claude Code)", false, McpApproval::PerMode, false),
            ("2.1.258 (Claude Code)", true, McpApproval::PerMode, false),
        ] {
            let bin = dir.join(uuid::Uuid::new_v4().to_string());
            std::fs::write(&bin, format!("#!/bin/sh\necho '{says}'\n")).unwrap();
            std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
            cli_version(&bin);
            let a = args_of(&build_command_with(&bin, &profile, &test_session(), &settings, "p", &[], false, TurnGuards { no_web, mcp, ..Default::default() }));
            assert_eq!(a.windows(2).any(|w| w == ["--permission-prompts", "none"]), want, "{says} {no_web}: {a:?}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Settings → Models → Claude's "Use when the model is busy": one
    /// `--fallback-model <id>` for a vendor account, never twice, never the
    /// turn's own model, never a flag-looking id, never for an endpoint.
    #[test]
    fn claude_fallback_model_argv() {
        let (_, mut profile, _) = mcp_fixture(Provider::Claude, Path::new("/tmp/renviel-test-home"), None);
        let mut session = test_session();
        session.model = Some("claude-opus-5-5".into());
        let mut settings = Settings::default();
        let fallback = |p: &Profile, s: &Session, st: &Settings| {
            let a = args_of(&build_command(Path::new("/bin/true"), p, s, st, "go", &[]));
            let at: Vec<usize> = a.iter().enumerate().filter(|(_, x)| *x == "--fallback-model").map(|(i, _)| i).collect();
            assert!(at.len() <= 1, "{a:?}");
            at.first().map(|i| a[i + 1].clone())
        };
        assert_eq!(fallback(&profile, &session, &settings), None, "nothing chosen, nothing passed");
        settings.fallback_models.insert("claude".into(), " claude-sonnet-5-5 ".into());
        assert_eq!(fallback(&profile, &session, &settings).as_deref(), Some("claude-sonnet-5-5"));
        // the turn's own model (alias or id) needs no fallback to itself
        session.model = Some("sonnet[1m]".into());
        assert_eq!(fallback(&profile, &session, &settings), None);
        session.model = Some("CLAUDE-SONNET-5-5".into());
        assert_eq!(fallback(&profile, &session, &settings), None);
        session.model = Some("opus".into());
        assert_eq!(fallback(&profile, &session, &settings).as_deref(), Some("claude-sonnet-5-5"));
        // an id that reads as a flag is never passed
        settings.fallback_models.insert("claude".into(), "--dangerously-skip-permissions".into());
        assert_eq!(fallback(&profile, &session, &settings), None);
        // an account on an endpoint: the gateway's names, no vendor fallback
        settings.fallback_models.insert("claude".into(), "claude-sonnet-5-5".into());
        profile.endpoint = Some(crate::model::Endpoint { preset: "custom".into(), base_url: "https://gw.example".into(), ..Default::default() });
        assert_eq!(fallback(&profile, &session, &settings), None);
        // only Claude reads it
        let (_, codex, _) = mcp_fixture(Provider::Codex, Path::new("/tmp/renviel-test-home"), None);
        settings.fallback_models.insert("codex".into(), "gpt-5".into());
        let a = args_of(&build_command(Path::new("/bin/true"), &codex, &session, &settings, "go", &[]));
        assert!(!a.iter().any(|x| x.contains("fallback")), "{a:?}");
    }

    /// The real Claude Code with a fallback model, against a fake API that
    /// answers 529 for the main model: the turn ends on the fallback model
    /// (the same account), with the CLI's `model_fallback` notice.
    ///   FAKE_OVERLOADED=claude-opus-4-7 python3 src-tauri/scripts/fake-anthropic.py 18951 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18951 RENVIEL_FAKE_ANTHROPIC_LOG=<log> RENVIEL_CLAUDE_BIN=<claude> \
    ///   sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
    ///   cargo test real_claude_falls_back_when_overloaded -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_falls_back_when_overloaded() {
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let log = std::env::var("RENVIEL_FAKE_ANTHROPIC_LOG").expect("RENVIEL_FAKE_ANTHROPIC_LOG");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let root = std::env::temp_dir().join(format!("renviel-real-fallback-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work, fake_home) = (root.join("profile"), root.join("work"), root.join("home"));
        for d in [&home, &work, &fake_home] {
            std::fs::create_dir_all(d).unwrap();
        }
        let (_, mut profile, _) = mcp_fixture(Provider::Claude, &home, None);
        profile.home_dir = Some(home.clone());
        let mut session = test_session();
        session.workdir = work.clone();
        session.model = Some("claude-opus-4-7".into());
        let mut settings = Settings::default();
        settings.fallback_models.insert("claude".into(), "claude-sonnet-5-5".into());
        let mut cmd = build_command(Path::new(&bin), &profile, &session, &settings, "SAY:[fell back]", &[]);
        let own: std::collections::HashSet<String> = cmd.as_std().get_envs().map(|(k, _)| k.to_string_lossy().into_owned()).collect();
        for (k, _) in std::env::vars() {
            if (k.starts_with("CLAUDE") || k.starts_with("ANTHROPIC")) && !own.contains(&k) {
                cmd.env_remove(&k);
            }
        }
        cmd.env("HOME", &fake_home)
            .env("ANTHROPIC_BASE_URL", &base)
            .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
            .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
            .stdin(std::process::Stdio::null());
        let out = rt
            .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(120), cmd.output()).await })
            .expect("the turn finished in time")
            .expect("the CLI started");
        let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
        assert!(stdout.contains("\"type\":\"result\""), "finished: {stdout}\n{}", String::from_utf8_lossy(&out.stderr));
        let notices: Vec<StreamEvent> = stdout
            .lines()
            .flat_map(|l| parse_event(Provider::Claude, l))
            .filter(|e| matches!(e, StreamEvent::Notice { detail: Some(d), .. } if d.contains("model_fallback")))
            .collect();
        assert_eq!(notices.len(), 1, "one fallback notice: {stdout}");
        let text = std::fs::read_to_string(&log).expect("the fake server's log");
        let models: Vec<String> = text
            .lines()
            .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
            .filter(|l| l["route"] == "/v1/messages")
            .filter_map(|l| l["model"].as_str().map(String::from))
            .collect();
        println!("requests: {models:?}");
        assert!(models.iter().any(|m| m == "claude-opus-4-7"), "the main model was asked first: {models:?}");
        assert_eq!(models.last().map(String::as_str), Some("claude-sonnet-5-5"), "the turn ended on the fallback model: {models:?}");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Fast mode rides on a Codex turn as one `-c service_tier="fast"`, on
    /// exec and on the app-server, only when the session switched it on.
    #[test]
    fn codex_fast_mode_argv() {
        let (_, profile, settings) = mcp_fixture(Provider::Codex, Path::new("/tmp/renviel-test-home"), None);
        let mut session = test_session();
        let has = |cmd: &Command| args_of(cmd).windows(2).filter(|w| w[0] == "-c" && w[1] == "service_tier=\"fast\"").count();
        assert_eq!(has(&build_command(Path::new("/bin/true"), &profile, &session, &settings, "go", &[])), 0);
        session.fast = true;
        assert_eq!(has(&build_command(Path::new("/bin/true"), &profile, &session, &settings, "go", &[])), 1);
        assert_eq!(has(&build_app_server_command(Path::new("/bin/true"), &profile, &session, &settings, McpApproval::PerMode)), 1);
        session.cli_session_id = Some("thread-1".into());
        assert_eq!(has(&build_command(Path::new("/bin/true"), &profile, &session, &settings, "go", &[])), 1, "a resumed turn too");
        let (_, claude, _) = mcp_fixture(Provider::Claude, Path::new("/tmp/renviel-test-home"), None);
        assert!(!args_of(&build_command(Path::new("/bin/true"), &claude, &session, &settings, "go", &[])).iter().any(|a| a.contains("service_tier")));
    }

    /// The real Codex with Fast mode on: the Responses request asks for the
    /// priority tier (what `service_tier="fast"` means to codex 0.169.0).
    ///   python3 src-tauri/scripts/fake-responses.py 18952 - <log> &
    ///   RENVIEL_FAKE_RESPONSES=http://127.0.0.1:18952/v1 RENVIEL_FAKE_RESPONSES_LOG=<log> RENVIEL_CODEX_BIN=<codex> \
    ///   cargo test real_codex_fast_mode_reaches_the_request -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_codex_fast_mode_reaches_the_request() {
        let base = std::env::var("RENVIEL_FAKE_RESPONSES").expect("RENVIEL_FAKE_RESPONSES");
        let log = std::env::var("RENVIEL_FAKE_RESPONSES_LOG").expect("RENVIEL_FAKE_RESPONSES_LOG");
        let bin = std::env::var("RENVIEL_CODEX_BIN").expect("RENVIEL_CODEX_BIN");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let root = std::env::temp_dir().join(format!("renviel-real-codex-fast-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work) = (root.join("profile"), root.join("work"));
        for d in [&home, &work] {
            std::fs::create_dir_all(d).unwrap();
        }
        let (_, mut profile, _) = mcp_fixture(Provider::Codex, &home, None);
        profile.home_dir = Some(home.clone());
        let mut session = test_session();
        session.workdir = work.clone();
        let mut settings = Settings::default();
        settings.permissions.insert("codex".into(), "plan".into());
        let mut tiers = Vec::new();
        for fast in [false, true] {
            session.fast = fast;
            let before = std::fs::read_to_string(&log).unwrap_or_default().lines().count();
            let mut cmd = build_command(Path::new(&bin), &profile, &session, &settings, &format!("say hello fast={fast}"), &[]);
            // the fake API stands in for OpenAI: a provider override pointing at it
            cmd.arg("-c")
                .arg("model_provider=\"fake\"")
                .arg("-c")
                .arg(format!("model_providers.fake={{name=\"fake\",base_url=\"{base}\",env_key=\"RENVIEL_FAKE_KEY\",wire_api=\"responses\"}}"))
                .env("RENVIEL_FAKE_KEY", "k")
                .stdin(std::process::Stdio::null());
            let out = rt
                .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(90), cmd.output()).await })
                .expect("the turn finished in time")
                .expect("the CLI started");
            assert!(out.status.success(), "{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
            let text = std::fs::read_to_string(&log).expect("the fake server's log");
            let line = text.lines().skip(before).find_map(|l| serde_json::from_str::<serde_json::Value>(l).ok()).expect("a request");
            tiers.push(line["service_tier"].clone());
        }
        println!("service tiers: {tiers:?}");
        assert_eq!(tiers, vec![serde_json::Value::Null, serde_json::json!("priority")]);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Thinking off on a Claude turn: `MAX_THINKING_TOKENS=0` and no
    /// `--effort`; any other level keeps the flag and leaves the variable alone.
    /// A model whose listed levels lack Off (the Claude 5 models), or whose
    /// levels are unknown (not listed), never gets it, even from the Settings
    /// default.
    #[test]
    fn claude_thinking_off_is_the_budget_variable_not_an_effort() {
        let (_, claude, mut settings) = mcp_fixture(Provider::Claude, Path::new("/tmp/renviel-test-home"), None);
        let mut session = test_session();
        let turn = |session: &Session, settings: &Settings| build_command(Path::new("/bin/true"), &claude, session, settings, "go", &[]);
        // listed levels decide: Off where the model has it, else the default level
        let info = |slug: &str, efforts: &[&str]| crate::model::ModelInfo {
            slug: slug.into(),
            display_name: slug.into(),
            description: String::new(),
            efforts: efforts.iter().map(|e| e.to_string()).collect(),
            default_effort: None,
            context_window: None,
            max_context_window: None,
            cli_default: false,
            persistent: false,
        };
        remember_model_efforts(
            Provider::Claude,
            &[info("thinking-off-test-old", &["off", "low", "high"]), info("thinking-off-test-new", &["low", "high"])],
        );
        session.model = Some("thinking-off-test-old".into());
        session.effort = Some("off".into());
        let cmd = turn(&session, &settings);
        assert_eq!(env_of(&cmd, CLAUDE_THINKING_TOKENS).as_deref(), Some("0"));
        assert!(!args_of(&cmd).iter().any(|a| a == "--effort" || a == "off"), "{:?}", args_of(&cmd));
        session.effort = Some("high".into());
        let cmd = turn(&session, &settings);
        assert_eq!(env_of(&cmd, CLAUDE_THINKING_TOKENS), None);
        assert!(args_of(&cmd).windows(2).any(|w| w[0] == "--effort" && w[1] == "high"));
        // a model nobody listed (typed, saved from an older list): its levels are
        // unknown, so Off is never guessed; the Settings default level goes instead
        session.model = Some("thinking-off-test-unlisted".into());
        session.effort = Some("off".into());
        settings.efforts.insert("claude".into(), "high".into());
        let cmd = turn(&session, &settings);
        assert_eq!(env_of(&cmd, CLAUDE_THINKING_TOKENS), None, "no Off for an unlisted model");
        assert!(args_of(&cmd).windows(2).any(|w| w[0] == "--effort" && w[1] == "high"), "{:?}", args_of(&cmd));
        assert_eq!(applied_effort(Provider::Claude, &session, &settings).as_deref(), Some("high"), "the footer says what was sent");
        settings.efforts.insert("claude".into(), "off".into());
        let cmd = turn(&session, &settings);
        assert_eq!(env_of(&cmd, CLAUDE_THINKING_TOKENS), None, "nor from the Settings default");
        assert!(!args_of(&cmd).iter().any(|a| a == "--effort"));
        // other levels of an unlisted model still pass unchecked
        session.effort = Some("xhigh".into());
        assert!(args_of(&turn(&session, &settings)).windows(2).any(|w| w[0] == "--effort" && w[1] == "xhigh"));
        session.effort = None;
        settings.efforts.insert("claude".into(), "off".into());
        session.model = Some("thinking-off-test-old".into());
        assert_eq!(env_of(&turn(&session, &settings), CLAUDE_THINKING_TOKENS).as_deref(), Some("0"));
        session.model = Some("thinking-off-test-new".into());
        let cmd = turn(&session, &settings);
        assert_eq!(env_of(&cmd, CLAUDE_THINKING_TOKENS), None, "not on a model that can't turn it off");
        assert!(!args_of(&cmd).iter().any(|a| a == "--effort"));
        // Codex's own off level is "none": one `model_reasoning_effort` like any level
        let (_, codex, _) = mcp_fixture(Provider::Codex, Path::new("/tmp/renviel-test-home"), None);
        session.model = Some("thinking-off-test-unlisted".into());
        session.effort = Some("none".into());
        let a = args_of(&build_command(Path::new("/bin/true"), &codex, &session, &Settings::default(), "go", &[]));
        assert!(a.iter().any(|x| x == "model_reasoning_effort=\"none\""), "{a:?}");
    }

    /// The real Claude Code with thinking off, against the fake API: the
    /// request of a model that allows it says `thinking: {type: "disabled"}`
    /// (no budget), the same model at "high" asks for a budget. `RENVIEL_CLAUDE_OFF_MODEL`
    /// (default claude-sonnet-4-5) names such a model; claude-opus-5-5 keeps
    /// adaptive thinking with the variable (2.1.326), which is why its
    /// listing gets no Off.
    ///   python3 src-tauri/scripts/fake-anthropic.py 18953 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18953 RENVIEL_FAKE_ANTHROPIC_LOG=<log> RENVIEL_CLAUDE_BIN=<claude> \
    ///   sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
    ///   cargo test real_claude_thinking_off_reaches_the_request -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_thinking_off_reaches_the_request() {
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let log = std::env::var("RENVIEL_FAKE_ANTHROPIC_LOG").expect("RENVIEL_FAKE_ANTHROPIC_LOG");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let model = std::env::var("RENVIEL_CLAUDE_OFF_MODEL").unwrap_or_else(|_| "claude-sonnet-4-5".into());
        let rt = tokio::runtime::Runtime::new().unwrap();
        let root = std::env::temp_dir().join(format!("renviel-real-thinking-off-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work, fake_home) = (root.join("profile"), root.join("work"), root.join("home"));
        for d in [&home, &work, &fake_home] {
            std::fs::create_dir_all(d).unwrap();
        }
        let (_, mut profile, _) = mcp_fixture(Provider::Claude, &home, None);
        profile.home_dir = Some(home.clone());
        let mut session = test_session();
        session.workdir = work.clone();
        session.model = Some(model.clone());
        // as a listing that marks the model `supportsThinkingOff` leaves it:
        // effort_for_model never guesses Off for a model nobody listed
        remember_model_efforts(
            Provider::Claude,
            &[crate::model::ModelInfo {
                slug: model.clone(),
                display_name: model.clone(),
                description: String::new(),
                efforts: ["off", "low", "medium", "high"].iter().map(|e| e.to_string()).collect(),
                default_effort: None,
                context_window: None,
                max_context_window: None,
                cli_default: false,
                persistent: false,
            }],
        );
        let settings = Settings::default();
        let bodies = std::path::PathBuf::from(format!("{log}.bodies"));
        let mut thinking = Vec::new();
        for effort in ["off", "high"] {
            session.effort = Some(effort.into());
            let before: std::collections::HashSet<_> = std::fs::read_dir(&bodies).map(|d| d.flatten().map(|e| e.path()).collect()).unwrap_or_default();
            let mut cmd = build_command(Path::new(&bin), &profile, &session, &settings, &format!("SAY:[thinking {effort}]"), &[]);
            let own: std::collections::HashSet<String> = cmd.as_std().get_envs().map(|(k, _)| k.to_string_lossy().into_owned()).collect();
            for (k, _) in std::env::vars() {
                if (k.starts_with("CLAUDE") || k.starts_with("ANTHROPIC") || k == CLAUDE_THINKING_TOKENS) && !own.contains(&k) {
                    cmd.env_remove(&k);
                }
            }
            cmd.env("HOME", &fake_home)
                .env("ANTHROPIC_BASE_URL", &base)
                .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .stdin(std::process::Stdio::null());
            let out = rt
                .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(120), cmd.output()).await })
                .expect("the turn finished in time")
                .expect("the CLI started");
            let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
            assert!(stdout.contains("\"type\":\"result\""), "finished: {stdout}\n{}", String::from_utf8_lossy(&out.stderr));
            // the turn's own request: the one that offers the tools (side calls don't)
            let mut new: Vec<_> = std::fs::read_dir(&bodies).unwrap().flatten().map(|e| e.path()).filter(|p| !before.contains(p)).collect();
            new.sort();
            let main = new
                .iter()
                .filter_map(|p| serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(p).ok()?).ok())
                .find(|b| b["model"] == model.as_str() && b["tools"].as_array().is_some_and(|t| !t.is_empty()))
                .expect("the turn's request");
            println!("{effort}: thinking={} output_config={}", main["thinking"], main["output_config"]);
            thinking.push(main["thinking"].clone());
        }
        assert_eq!(thinking[0], serde_json::json!({"type": "disabled"}), "off: no thinking, no budget");
        assert_ne!(thinking[1]["type"], "disabled", "high: thinking on");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The real Codex with its off level: the Responses request carries
    /// `reasoning.effort = "none"` (codex-cli 0.174.0 sends the level as it is,
    /// for a model whose catalog lacks it too: the pickers offer it only where
    /// the model lists it).
    ///   python3 src-tauri/scripts/fake-responses.py 18954 - <log> &
    ///   RENVIEL_FAKE_RESPONSES=http://127.0.0.1:18954/v1 RENVIEL_FAKE_RESPONSES_LOG=<log> RENVIEL_CODEX_BIN=<codex> \
    ///   cargo test real_codex_effort_none_reaches_the_request -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_codex_effort_none_reaches_the_request() {
        let base = std::env::var("RENVIEL_FAKE_RESPONSES").expect("RENVIEL_FAKE_RESPONSES");
        let log = std::env::var("RENVIEL_FAKE_RESPONSES_LOG").expect("RENVIEL_FAKE_RESPONSES_LOG");
        let bin = std::env::var("RENVIEL_CODEX_BIN").expect("RENVIEL_CODEX_BIN");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let root = std::env::temp_dir().join(format!("renviel-real-codex-none-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work) = (root.join("profile"), root.join("work"));
        for d in [&home, &work] {
            std::fs::create_dir_all(d).unwrap();
        }
        let (_, mut profile, _) = mcp_fixture(Provider::Codex, &home, None);
        profile.home_dir = Some(home.clone());
        let mut session = test_session();
        session.workdir = work.clone();
        session.model = Some("thinking-off-probe".into());
        let mut settings = Settings::default();
        settings.permissions.insert("codex".into(), "plan".into());
        let mut sent = Vec::new();
        for effort in ["none", "low"] {
            session.effort = Some(effort.into());
            let before = std::fs::read_to_string(&log).unwrap_or_default().lines().count();
            let mut cmd = build_command(Path::new(&bin), &profile, &session, &settings, &format!("say hello at {effort}"), &[]);
            cmd.arg("-c")
                .arg("model_provider=\"fake\"")
                .arg("-c")
                .arg(format!("model_providers.fake={{name=\"fake\",base_url=\"{base}\",env_key=\"RENVIEL_FAKE_KEY\",wire_api=\"responses\"}}"))
                .env("RENVIEL_FAKE_KEY", "k")
                .stdin(std::process::Stdio::null());
            let out = rt
                .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(90), cmd.output()).await })
                .expect("the turn finished in time")
                .expect("the CLI started");
            assert!(out.status.success(), "{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
            let text = std::fs::read_to_string(&log).expect("the fake server's log");
            let line = text.lines().skip(before).find_map(|l| serde_json::from_str::<serde_json::Value>(l).ok()).expect("a request");
            sent.push(line["reasoning"]["effort"].clone());
        }
        println!("reasoning efforts: {sent:?}");
        assert_eq!(sent, vec![serde_json::json!("none"), serde_json::json!("low")]);
        let _ = std::fs::remove_dir_all(&root);
    }

    fn test_session() -> Session {
        Session {
            id: "s".into(),
            title: "t".into(),
            workdir: PathBuf::from("/tmp"),
            profile_id: "p".into(),
            cli_session_id: None,
            model: None,
            effort: None,
            last_model: None,
            context_used: None,
            context_window: None,
            tokens_in: 0,
            tokens_out: 0,
            messages: vec![ChatMsg::new("user", "text", "hi")].into(),
            handoffs: vec![],
            created_at: 0,
            updated_at: 0,
            pinned: false,
            web_search: false,
            read_only: false,
            extra_dirs: Vec::new(),
            forked_from: None,
            fork_pending: false,
            seed_context: None,
            cli_rewind: None,
            pending_note: None,
            worktree: None,
            compare: None,
            resume_at: None,
            archived_at: None,
            cli_cost: None,
            cli_instructions: None,
            fast: false,
        }
    }

    // ---- folder trust (folder_trust.rs): what each CLI is started with in a
    // folder that holds project configuration the person hasn't trusted

    /// a fresh folder holding `files`, and a profile + settings for `provider`
    /// whose trusted list holds `trusted` folders
    fn gated_turn(provider: Provider, files: &[&str], trust_it: bool, perm: &str) -> (Command, std::path::PathBuf) {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("renviel-gate-{}-{}-{}", std::process::id(), n, provider.as_str()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for f in files {
            let p = dir.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "{}").unwrap();
        }
        let (_, profile, mut settings) = mcp_fixture(provider, Path::new("/tmp/renviel-test-home"), None);
        settings.mcp_servers.clear();
        settings.permissions.insert(provider.as_str().into(), perm.into());
        if trust_it {
            crate::folder_trust::trust(&mut settings, &dir);
        }
        let mut session = test_session();
        session.workdir = dir.clone();
        (build_command(Path::new("/bin/true"), &profile, &session, &settings, "go", &[]), dir)
    }

    #[test]
    fn claude_in_an_untrusted_folder_with_project_settings_reads_only_the_accounts_own() {
        for file in [".claude/settings.json", ".claude/settings.local.json", ".mcp.json"] {
            let (cmd, dir) = gated_turn(Provider::Claude, &[file], false, "acceptEdits");
            let a = args_of(&cmd);
            let at = a.iter().position(|x| x == "--setting-sources").expect(file);
            assert_eq!(a[at + 1], "user", "{file}");
            assert!(a.contains(&"--strict-mcp-config".to_string()), "{file}");
            let _ = std::fs::remove_dir_all(dir);
        }
        // a read-only run keeps its deny list as the last, variadic flag
        let (cmd, dir) = gated_turn(Provider::Claude, &[".mcp.json"], false, "plan");
        let a = args_of(&cmd);
        assert!(a.contains(&"--strict-mcp-config".to_string()));
        assert_eq!(a[a.len() - 2], "--disallowedTools");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A project's skills, commands and agents (their
    /// frontmatter hooks run in `-p`). In an untrusted session folder the
    /// untrusted-folder switch withholds what they could run, so the turn
    /// keeps the project settings source (its CLAUDE.md and commands) and
    /// gets the switch; a folder added to a
    /// trusted session that holds one restricts the turn like settings do.
    #[test]
    fn claude_skills_commands_agents_and_added_folders_restrict_the_turn() {
        for file in [".claude/skills/x/SKILL.md", ".claude/commands/x.md", ".claude/agents/x.md"] {
            let (cmd, dir) = gated_turn(Provider::Claude, &[file], false, "acceptEdits");
            let a = args_of(&cmd);
            assert!(!a.contains(&"--setting-sources".to_string()) && !a.contains(&"--strict-mcp-config".to_string()), "{file}: {a:?}");
            assert_eq!(env_of(&cmd, crate::folder_trust::CLAUDE_UNTRUSTED_ENV).as_deref(), Some("1"), "{file}");
            let _ = std::fs::remove_dir_all(dir);
        }
        // a trusted, empty session folder with an added folder that holds a skill
        let (_, dir) = gated_turn(Provider::Claude, &[".claude/skills/x/SKILL.md"], false, "acceptEdits");
        let work = std::env::temp_dir().join(format!("renviel-gate-added-{}", std::process::id()));
        std::fs::create_dir_all(&work).unwrap();
        let (_, profile, mut settings) = mcp_fixture(Provider::Claude, Path::new("/tmp/renviel-test-home"), None);
        settings.mcp_servers.clear();
        crate::folder_trust::trust(&mut settings, &work);
        let mut session = test_session();
        session.workdir = work.clone();
        session.extra_dirs = vec![dir.to_string_lossy().into_owned()];
        let a = args_of(&build_command(Path::new("/bin/true"), &profile, &session, &settings, "go", &[]));
        assert!(a.contains(&"--setting-sources".to_string()) && a.contains(&"--strict-mcp-config".to_string()), "{a:?}");
        assert!(a.windows(2).any(|w| w[0] == "--add-dir" && w[1] == dir.to_string_lossy()), "still handed the folder: {a:?}");
        let _ = std::fs::remove_dir_all(dir);
        let _ = std::fs::remove_dir_all(work);
    }

    /// The builder runs under `mcp_files_lock`, so a run
    /// hands it the verdict it worked out outside the locks
    /// (`TurnGuards::folder`) and the builder takes that one, scanning nothing.
    #[test]
    fn the_builder_takes_the_folder_verdict_it_is_handed() {
        use crate::folder_trust::Verdict;
        let (_, dir) = gated_turn(Provider::Claude, &[".mcp.json"], false, "acceptEdits");
        let (_, profile, mut settings) = mcp_fixture(Provider::Claude, Path::new("/tmp/renviel-test-home"), None);
        settings.mcp_servers.clear();
        let mut session = test_session();
        session.workdir = dir.clone();
        let restricted = |a: &[String]| a.contains(&"--setting-sources".to_string()) && a.contains(&"--strict-mcp-config".to_string());
        let with = |session: &Session, settings: &Settings, v: Option<Verdict>| {
            args_of(&build_command_with(Path::new("/bin/true"), &profile, session, settings, "go", &[], false, TurnGuards { folder: v, ..Default::default() }))
        };
        // worked out here when none is handed (an untrusted folder with .mcp.json)
        assert!(restricted(&with(&session, &settings, None)));
        // the handed verdict wins either way
        assert!(!restricted(&with(&session, &settings, Some(Verdict::Trusted))));
        let _ = std::fs::remove_dir_all(&dir);
        session.workdir = PathBuf::from("/tmp");
        crate::folder_trust::trust(&mut settings, Path::new("/tmp"));
        assert!(!restricted(&with(&session, &settings, None)));
        assert!(restricted(&with(&session, &settings, Some(Verdict::Restricted))));
        // Claude's untrusted-folder switch too (it
        // looks up each added folder's repository, which may hang on a stale
        // mount, and the builder runs under `mcp_files_lock`): the handed mode
        // wins over what the added folders would give, and nothing is looked up
        let switch = |session: &Session, v: Verdict, mode: Option<bool>| {
            let guards = TurnGuards { folder: Some(v), claude_untrusted: mode, ..Default::default() };
            let cmd = build_command_with(Path::new("/bin/true"), &profile, session, &settings, "go", &[], false, guards);
            env_of(&cmd, crate::folder_trust::CLAUDE_UNTRUSTED_ENV).as_deref() == Some("1")
        };
        let root = std::env::temp_dir().join(format!("renviel-handed-mode-{}", std::process::id()));
        let other = root.join("other");
        std::fs::create_dir_all(other.join(".git")).unwrap();
        let mut session = test_session();
        session.workdir = root.join("loose");
        std::fs::create_dir_all(&session.workdir).unwrap();
        // worked out here: an added folder in another repository turns it off
        session.extra_dirs = vec![other.to_string_lossy().into_owned()];
        assert!(!switch(&session, Verdict::Untrusted, None));
        assert!(switch(&session, Verdict::Untrusted, Some(true)), "the handed mode wins");
        session.extra_dirs.clear();
        assert!(switch(&session, Verdict::Untrusted, None));
        assert!(!switch(&session, Verdict::Untrusted, Some(false)), "the handed mode wins");
        // an added folder that is gone: the handed mode is used as is
        session.extra_dirs = vec![root.join("gone/deeper").to_string_lossy().into_owned()];
        let _ = std::fs::remove_dir_all(&root);
        assert!(switch(&session, Verdict::Untrusted, Some(true)));
        assert!(!switch(&session, Verdict::Trusted, Some(false)));
    }

    #[test]
    fn claude_is_started_as_before_when_trusted_or_when_there_is_no_project_config() {
        let (cmd, dir) = gated_turn(Provider::Claude, &[".mcp.json"], true, "acceptEdits");
        let a = args_of(&cmd);
        assert!(!a.contains(&"--setting-sources".to_string()) && !a.contains(&"--strict-mcp-config".to_string()));
        let _ = std::fs::remove_dir_all(dir);
        // a CLAUDE.md alone is only text
        let (cmd, dir) = gated_turn(Provider::Claude, &["CLAUDE.md", "README.md"], false, "acceptEdits");
        assert!(!args_of(&cmd).contains(&"--setting-sources".to_string()));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Nested skills: a Claude run in a folder the person
    /// hasn't trusted is in the CLI's own untrusted-folder mode, whether or not
    /// the scan found anything. A project skill the walk misses (here: handed an
    /// Untrusted verdict for a folder that holds one, as a missed walk would)
    /// then registers no hooks and grants no tools (the ignored
    /// `folder_trust::tests::real_claude_untrusted_folder_withholds_skill_hooks_and_grants`).
    /// No `--setting-sources user` for it: the project CLAUDE.md stays. Not with
    /// an added folder in another repository (`folder_trust::claude_untrusted_mode`).
    #[test]
    fn claude_runs_every_untrusted_folder_in_its_untrusted_mode() {
        use crate::folder_trust::{Verdict, CLAUDE_UNTRUSTED_ENV};
        let on = |cmd: &Command| env_of(cmd, CLAUDE_UNTRUSTED_ENV).as_deref() == Some("1");
        // nothing found: no restriction, but the switch
        let (cmd, dir) = gated_turn(Provider::Claude, &["CLAUDE.md", "src/a.ts"], false, "acceptEdits");
        assert!(on(&cmd), "{:?}", args_of(&cmd));
        assert!(!args_of(&cmd).contains(&"--setting-sources".to_string()), "CLAUDE.md stays");
        let _ = std::fs::remove_dir_all(dir);
        // restricted: both
        let (cmd, dir) = gated_turn(Provider::Claude, &[".mcp.json"], false, "bypassPermissions");
        assert!(on(&cmd) && args_of(&cmd).contains(&"--setting-sources".to_string()));
        let _ = std::fs::remove_dir_all(dir);
        // trusted: neither, its project settings load
        let (cmd, dir) = gated_turn(Provider::Claude, &[".mcp.json", "pkg/.claude/skills/x/SKILL.md"], true, "acceptEdits");
        assert!(!on(&cmd));
        // a skill the walk missed: the verdict a run hands the builder
        let (_, profile, mut settings) = mcp_fixture(Provider::Claude, Path::new("/tmp/renviel-test-home"), None);
        settings.mcp_servers.clear();
        let mut session = test_session();
        session.workdir = dir.clone();
        let built = |v| build_command_with(Path::new("/bin/true"), &profile, &session, &settings, "go", &[], false, TurnGuards { folder: Some(v), ..Default::default() });
        assert!(on(&built(Verdict::Untrusted)) && !args_of(&built(Verdict::Untrusted)).contains(&"--setting-sources".to_string()));
        assert!(!on(&built(Verdict::Trusted)));
        // An added folder in another repository keeps
        // git working there after a `cd` (the switch would make 2.1.326 refuse
        // it), so that session runs without the switch; restricted stays restricted
        let other = dir.join("other-repo");
        std::fs::create_dir_all(other.join(".git")).unwrap();
        session.extra_dirs = vec![other.to_string_lossy().into_owned()];
        let built = |v| build_command_with(Path::new("/bin/true"), &profile, &session, &settings, "go", &[], false, TurnGuards { folder: Some(v), ..Default::default() });
        assert!(!on(&built(Verdict::Untrusted)) && !on(&built(Verdict::Restricted)));
        assert!(args_of(&built(Verdict::Restricted)).contains(&"--setting-sources".to_string()));
        assert!(args_of(&built(Verdict::Untrusted)).windows(2).any(|w| w[0] == "--add-dir" && w[1] == other.to_string_lossy()));
        let _ = std::fs::remove_dir_all(dir);
        // the other CLIs are started as before
        let (cmd, dir) = gated_turn(Provider::OpenCode, &["package.json"], false, "default");
        assert_eq!(env_of(&cmd, CLAUDE_UNTRUSTED_ENV), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn opencode_in_an_untrusted_folder_switches_its_project_config_off() {
        for file in ["opencode.json", "opencode.jsonc", ".opencode/plugin/x.js"] {
            let (cmd, dir) = gated_turn(Provider::OpenCode, &[file], false, "default");
            assert_eq!(env_of(&cmd, "OPENCODE_DISABLE_PROJECT_CONFIG").as_deref(), Some("1"), "{file}");
            // the account's own plugins stay: PURE would drop them
            assert_eq!(env_of(&cmd, "OPENCODE_PURE"), None);
            let _ = std::fs::remove_dir_all(dir);
        }
        let (cmd, dir) = gated_turn(Provider::OpenCode, &["opencode.json"], true, "default");
        assert_eq!(env_of(&cmd, "OPENCODE_DISABLE_PROJECT_CONFIG"), None);
        let _ = std::fs::remove_dir_all(dir);
        let (cmd, dir) = gated_turn(Provider::OpenCode, &["package.json"], false, "default");
        assert_eq!(env_of(&cmd, "OPENCODE_DISABLE_PROJECT_CONFIG"), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn pi_loads_a_folders_own_pi_files_only_once_it_is_trusted() {
        let (cmd, dir) = gated_turn(Provider::Pi, &[".pi/extensions/x.ts"], false, "all");
        let a = args_of(&cmd);
        assert!(a.contains(&"--no-approve".to_string()) && !a.contains(&"--approve".to_string()), "{a:?}");
        let _ = std::fs::remove_dir_all(dir);
        let (cmd, dir) = gated_turn(Provider::Pi, &[".pi/extensions/x.ts"], true, "all");
        let a = args_of(&cmd);
        assert!(a.contains(&"--approve".to_string()) && !a.contains(&"--no-approve".to_string()), "{a:?}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn providers_with_their_own_project_trust_are_built_as_before() {
        for (provider, file) in [
            (Provider::Codex, ".codex/config.toml"),
            (Provider::Grok, ".grok/hooks/h.json"),
        ] {
            let (plain, d1) = gated_turn(provider, &["README.md"], false, "default");
            let (with, d2) = gated_turn(provider, &[file], false, "default");
            // the folder's name is part of -C / --dir arguments: compare without it
            let norm = |c: &Command, d: &Path| args_of(c).into_iter().map(|a| a.replace(d.to_str().unwrap(), "<dir>")).collect::<Vec<_>>();
            assert_eq!(norm(&plain, &d1), norm(&with, &d2), "{provider:?}");
            let _ = std::fs::remove_dir_all(d1);
            let _ = std::fs::remove_dir_all(d2);
        }
    }

    fn turn_args(provider: Provider, perm: &str, f: &dyn Fn(&mut Session)) -> Vec<String> {
        args_of(&turn_cmd(provider, perm, f))
    }

    /// Copilot's and Grok's own read-only runs, Grok's Edits, and the runs that
    /// can't ask: which flags each gets (their effect: tried on Copilot
    /// 1.0.129, Grok 1.0.116 and 2.0.25 against a stand-in model)
    #[test]
    fn copilot_and_grok_permission_modes_are_flags() {
        let has = |a: &[String], f: &str| a.iter().any(|x| x == f);
        let pair = |a: &[String], f: &str, v: &str| a.windows(2).any(|w| w[0] == f && w[1] == v);
        let a = turn_args(Provider::Copilot, "read", &|_| {});
        assert!(has(&a, "--available-tools=view,grep,glob") && has(&a, "--allow-all-tools"), "{a:?}");
        // "Ask" without a way to ask: nothing is approved up front
        let a = turn_args(Provider::Copilot, "ask", &|_| {});
        assert!(!has(&a, "--allow-all-tools") && !has(&a, "--yolo"), "{a:?}");
        assert!(has(&turn_args(Provider::Copilot, "default", &|_| {}), "--allow-all-tools"));
        let a = turn_args(Provider::Grok, "read", &|_| {});
        assert!(pair(&a, "--tools", "read_file,grep,list_dir") && pair(&a, "--deny", "MCPTool") && !has(&a, "--yolo"), "{a:?}");
        let a = turn_args(Provider::Grok, "edits", &|_| {});
        assert!(pair(&a, "--allow", "Edit(./**)") && pair(&a, "--allow", "Write(./**)") && pair(&a, "--deny", "Bash"), "{a:?}");
        let a = turn_args(Provider::Grok, "default", &|_| {});
        assert!(!has(&a, "--allow") && !has(&a, "--deny") && !has(&a, "--tools"), "{a:?}");
        // whatever the account's own config says, only "Full access" approves all
        for perm in ["read", "edits", "default"] {
            assert!(pair(&turn_args(Provider::Grok, perm, &|_| {}), "--permission-mode", "default"), "{perm}");
        }
        assert!(!has(&turn_args(Provider::Grok, "yolo", &|_| {}), "--permission-mode"));
    }

    /// The same turn over ACP: the CLI's own server, no prompt in argv, stdin
    /// for the driver, and never a flag that approves by itself.
    #[test]
    fn a_watched_asking_turn_starts_the_clis_acp_server() {
        for (provider, perm, first) in [(Provider::OpenCode, "default", "acp"), (Provider::Copilot, "ask", "--acp"), (Provider::Grok, "default", "--permission-mode"), (Provider::Grok, "edits", "--permission-mode")] {
            let mut settings = Settings::default();
            settings.permissions.insert(provider.as_str().into(), perm.into());
            let (_, profile, _) = mcp_fixture(provider, Path::new("/tmp/renviel-test-home"), None);
            let build = |acp| args_of(&build_command_with(Path::new("/bin/true"), &profile, &test_session(), &settings, "the prompt", &[], false, TurnGuards { acp, ..Default::default() }));
            let a = build(true);
            assert_eq!(a[0], first, "{provider:?}: {a:?}");
            assert!(!a.iter().any(|x| x == "the prompt" || x == "--allow-all-tools" || x == "--yolo"), "{provider:?}: {a:?}");
            // (OpenCode reads it from stdin there)
            let headless = if provider == Provider::OpenCode { "run" } else { "the prompt" };
            assert!(build(false).iter().any(|x| x == headless), "{provider:?}: its headless command otherwise");
        }
        // a mode that asks nothing stays headless whatever the guard says
        let mut settings = Settings::default();
        settings.permissions.insert("grok".into(), "yolo".into());
        let a = args_of(&build_command_with(Path::new("/bin/true"), &mcp_fixture(Provider::Grok, Path::new("/tmp/renviel-test-home"), None).1, &test_session(), &settings, "p", &[], false, TurnGuards { acp: true, ..Default::default() }));
        assert!(a.contains(&"-p".to_string()), "{a:?}");
    }

    /// `opencode export`: the turn's own messages, summed (1.19.6's shape)
    #[test]
    fn an_opencode_turn_over_acp_counts_every_request_of_the_turn() {
        let m = |at: i64, role: &str, input: u64, out: u64, cost: f64| json!({"info": {"role": role, "time": {"created": at}, "cost": cost, "tokens": {"input": input, "output": out, "reasoning": 2, "cache": {"read": 10, "write": 1}}}});
        let v = json!({"info": {}, "messages": [m(5, "assistant", 900, 9, 1.0), {"info": {"role": "user", "time": {"created": 100}}}, m(101, "assistant", 100, 5, 0.25), m(102, "assistant", 50, 5, 0.5)]});
        let t = opencode_totals_of(&v, 100).unwrap();
        assert_eq!((t.input, t.output, t.cached), (172, 14, 20));
        assert!((t.cost - 0.75).abs() < 1e-9);
        assert!(opencode_totals_of(&v, 200).is_none(), "nothing of this turn");
    }

    /// the value a command sets for `key` (None: not set, or removed)
    fn env_of(cmd: &Command, key: &str) -> Option<String> {
        cmd.as_std()
            .get_envs()
            .find(|(k, _)| *k == key)
            .and_then(|(_, v)| v.map(|v| v.to_string_lossy().into_owned()))
    }

    /// The `plan` agent of opencode only denies the edit tools: its bash stays
    /// allowed (a plan run created a file through bash, probed on opencode
    /// 1.18.31). A read-only run takes the shell away too, through the CLI's
    /// inline permission variable.
    #[test]
    fn read_only_runs_of_the_opencode_family_take_the_shell_away() {
        let v: serde_json::Value = serde_json::from_str(OPENCODE_FAMILY_READ_ONLY).unwrap();
        for tool in ["bash", "edit", "write", "webfetch", "websearch"] {
            assert_eq!(v[tool], "deny", "{tool}");
        }
        for (provider, var) in [(Provider::OpenCode, "OPENCODE_PERMISSION")] {
            let plan = turn_cmd(provider, "plan", &|_| {});
            assert!(args_of(&plan).windows(2).any(|w| w[0] == "--agent" && w[1] == "plan"), "{provider:?}");
            assert_eq!(env_of(&plan, var).as_deref(), Some(OPENCODE_FAMILY_READ_ONLY), "{provider:?}");
            // every other mode leaves the CLI's own permissions alone
            for perm in ["default", "auto", "yolo"] {
                assert_eq!(env_of(&turn_cmd(provider, perm, &|_| {}), var), None, "{provider:?} {perm}");
            }
        }
    }

    /// (each line as OpenCode 1.19.6 printed it)
    #[test]
    fn a_step_opencode_could_not_ask_about_ends_the_turn_with_a_reason() {
        let call = |state: &str| format!(r#"{{"type":"tool_use","sessionID":"ses_1","part":{{"type":"tool","tool":"bash","callID":"call_1","state":{state}}}}}"#);
        let refused = call(r#"{"status":"error","input":{"command":"touch /tmp/x","description":"run it"},"error":"The user rejected permission to use this specific tool call."}"#);
        let missing = call(r#"{"status":"error","input":{"command":"x"},"error":"File not found: /tmp/none.txt"}"#);
        let forbidden = call(r#"{"status":"error","input":{"command":"x"},"error":"The user has specified a rule which prevents you from using this specific tool call. Here are some of the relevant rules []"}"#);
        let fine = call(r#"{"status":"completed","input":{"command":"cat a"},"output":"The user rejected permission to use this specific tool call."}"#);
        let said = r#"{"type":"text","sessionID":"ses_1","part":{"type":"text","text":"done"}}"#;
        let end = r#"{"type":"step_finish","sessionID":"ses_1","part":{"type":"step-finish","reason":"tool-calls"}}"#;
        let start = r#"{"type":"step_start","sessionID":"ses_1","part":{"type":"step-start"}}"#;
        let message = |lines: &[&str], read_only: bool| {
            let mut r = OpencodeRefusal::default();
            lines.iter().for_each(|l| r.see(l));
            r.message(read_only)
        };
        // the row is a failed one, with what the CLI said
        assert!(ev(Provider::OpenCode, &refused).iter().any(|e| matches!(e, StreamEvent::ToolStart { name, detail, .. } if name == "bash" && detail.contains("touch /tmp/x"))));
        for line in [&refused, &missing, &forbidden] {
            assert!(ev(Provider::OpenCode, line).iter().any(|e| matches!(e, StreamEvent::ToolEnd { ok: false, output: Some(_), .. })), "{line}");
        }
        // one that worked keeps its plain row
        assert!(ev(Provider::OpenCode, &fine).iter().any(|e| matches!(e, StreamEvent::Tool { name, .. } if name == "bash")));

        let m = message(&[&refused, end], false).unwrap();
        assert!(m.contains("Auto-approve") && m.ends_with("\n$ touch /tmp/x"), "{m}");
        let read = r#"{"type":"tool_use","sessionID":"ses_1","part":{"type":"tool","tool":"read","callID":"call_2","state":{"status":"error","input":{"filePath":"/etc/hosts"},"error":"The user rejected permission to use this specific tool call."}}}"#;
        assert!(message(&[read, end], false).unwrap().ends_with("\nread · /etc/hosts"));
        // a file with a long text: its path all the same
        let write = format!(r#"{{"type":"tool_use","sessionID":"ses_1","part":{{"type":"tool","tool":"write","callID":"call_3","state":{{"status":"error","input":{{"content":"{}","filePath":"/tmp/İş.md"}},"error":"The user rejected permission to use this specific tool call."}}}}}}"#, "x".repeat(900));
        assert!(message(&[&write, end], false).unwrap().ends_with("\nwrite · /tmp/İş.md"));
        // the first of several
        assert!(message(&[&refused, read, end], false).unwrap().ends_with("\n$ touch /tmp/x"));
        let m = message(&[said, &refused, end], true).unwrap();
        assert!(m.contains("Plan mode") && !m.contains("Auto-approve"), "{m}");
        // what the model wrote before the call can come after it
        assert!(message(&[start, &refused, said, end], false).is_some());
        // it went on, an ordinary error, a rule of the person's, a step that worked
        for lines in [vec![start, refused.as_str(), end, start, said], vec![&missing, end], vec![&forbidden, end], vec![&fine, end]] {
            assert_eq!(message(&lines, false), None, "{lines:?}");
        }
    }

    /// OpenCode on the REAL binary, with a fake model and no account (checked
    /// 2026-10-01 on opencode 1.18.31):
    ///   python3 src-tauri/scripts/fake-chat.py 18901 /tmp/fake-chat.log &
    ///   RENVIEL_FAKE_CHAT=http://127.0.0.1:18901/v1 \
    ///   RENVIEL_OPENCODE_BIN=<opencode> cargo test real_opencode_family_turns \
    ///   -- --ignored --nocapture
    /// (skipped when the binary isn't named). Renviel's own build_command and
    /// parse_event: a tool call, the answer, usage and a session id arrive, the
    /// session resumes, and a plan run really can't write a file.
    #[test]
    #[ignore]
    fn real_opencode_family_turns() {
        let base = std::env::var("RENVIEL_FAKE_CHAT").expect("RENVIEL_FAKE_CHAT");
        // the model has rates ($3 / $15 per 1M), so each step reports its own cost
        let cfg = format!(
            r#"{{"provider":{{"fake":{{"npm":"@ai-sdk/openai-compatible","name":"Fake","options":{{"baseURL":"{base}","apiKey":"x"}},"models":{{"fake-model":{{"name":"Fake model","tool_call":true,"cost":{{"input":3,"output":15}},"limit":{{"context":100000,"output":8000}}}}}}}}}}}}"#
        );
        let rt = tokio::runtime::Runtime::new().unwrap();
        for (provider, var, cfg_file) in [(Provider::OpenCode, "RENVIEL_OPENCODE_BIN", "opencode/opencode.json")] {
            let Ok(bin) = std::env::var(var) else {
                println!("{provider:?}: {var} not set, skipped");
                continue;
            };
            let root = std::env::temp_dir().join(format!("renviel-real-{}-{}", provider.as_str(), std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            let (home, work) = (root.join("home"), root.join("work"));
            std::fs::create_dir_all(&work).unwrap();
            let cfg_path = home.join(cfg_file);
            std::fs::create_dir_all(cfg_path.parent().unwrap()).unwrap();
            std::fs::write(&cfg_path, &cfg).unwrap();
            let raw = |perm: &str, prompt: &str, resume: Option<&str>| -> String {
                let (w, r) = (work.clone(), resume.map(String::from));
                let mut cmd = turn_cmd_with(Path::new(&bin), provider, &home, prompt, perm, &move |s| {
                    s.workdir = w.clone();
                    s.model = Some("fake/fake-model".into());
                    s.cli_session_id = r.clone();
                });
                // stdin is the prompt, as in the app; nothing reaches the network but the fake model
                let out = rt
                    .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(90), cmd.output()).await })
                    .expect("the turn finished in time")
                    .expect("the CLI started");
                String::from_utf8_lossy(&out.stdout).into_owned()
            };
            let run = |perm: &str, prompt: &str, resume: Option<&str>| -> Vec<StreamEvent> { raw(perm, prompt, resume).lines().flat_map(|l| ev(provider, l)).collect() };
            let name = format!("{provider:?}");
            // allowed: a bash tool call that touches a file, then the answer
            let first = run("auto", "go RUN:[touch YOLO.txt]", None);
            let id = first
                .iter()
                .find_map(|e| if let StreamEvent::SessionStarted { cli_session_id } = e { Some(cli_session_id.clone()) } else { None })
                .unwrap_or_else(|| panic!("{name}: a session id arrives: {first:?}"));
            assert!(first.iter().any(|e| matches!(e, StreamEvent::Tool { name, .. } if name == "bash")), "{name}: the tool call shows: {first:?}");
            assert!(first.iter().any(|e| matches!(e, StreamEvent::Text { text } if text.contains("done"))), "{name}: the answer arrives: {first:?}");
            assert!(first.iter().any(|e| matches!(e, StreamEvent::Usage { input, .. } if *input > 0)), "{name}: usage is counted");
            // every step's own cost, from the CLI: two steps (the tool call, the answer)
            let costs: Vec<f64> = first.iter().filter_map(|e| if let StreamEvent::Cost { usd, running: false, listed: true, .. } = e { Some(*usd) } else { None }).collect();
            println!("{name}: step costs {costs:?}");
            assert!(costs.len() == 2 && costs.iter().all(|c| *c > 0.0), "{name}: each step reports its cost: {costs:?}");
            assert!(!first.iter().any(|e| matches!(e, StreamEvent::Error { .. })), "{name}: no error: {first:?}");
            assert!(work.join("YOLO.txt").exists(), "{name}: the allowed command ran");
            // the next turn resumes the same session
            let again = run("default", "again RUN:[echo more]", Some(&id));
            assert!(again.iter().any(|e| matches!(e, StreamEvent::SessionStarted { cli_session_id } if *cli_session_id == id)), "{name}: resumed: {again:?}");
            // Ask: a step outside the folder is refused, and the turn says why
            let outside = root.join("OUTSIDE.txt");
            let ask = raw("default", &format!("go SAY:[On it.] RUN:[touch {}]", outside.display()), None);
            let mut refusal = OpencodeRefusal::default();
            ask.lines().for_each(|l| refusal.see(l));
            let why = refusal.message(false);
            println!("{name}: {why:?}");
            assert!(why.is_some_and(|w| w.contains("OUTSIDE.txt")) && !outside.exists(), "{name}: the refused step is named: {ask}");
            // plan: the shell is off, so the same request cannot write
            let plan = run("plan", "go RUN:[touch PLAN.txt]", None);
            assert!(plan.iter().any(|e| matches!(e, StreamEvent::Text { .. })), "{name}: a plan run still answers: {plan:?}");
            assert!(!work.join("PLAN.txt").exists(), "{name}: a plan run wrote a file");
            let _ = std::fs::remove_dir_all(&root);
        }
    }

    /// The real `pi` (RENVIEL_PI_BIN, 1.6.1 probed) against the fake model
    /// (`scripts/fake-chat.py` at RENVIEL_FAKE_CHAT, set up as a provider in
    /// the profile's own `models.json`): the turn Renviel builds runs, its
    /// events parse, the session resumes, and a read-only run can't write.
    ///   python3 src-tauri/scripts/fake-chat.py 18931 /tmp/fc.log &
    ///   RENVIEL_FAKE_CHAT=http://127.0.0.1:18931/v1 RENVIEL_PI_BIN=… cargo test real_pi -- --ignored
    #[test]
    #[ignore]
    fn real_pi_turns() {
        let base = std::env::var("RENVIEL_FAKE_CHAT").expect("RENVIEL_FAKE_CHAT");
        let Ok(bin) = std::env::var("RENVIEL_PI_BIN") else {
            println!("RENVIEL_PI_BIN not set, skipped");
            return;
        };
        let rt = tokio::runtime::Runtime::new().unwrap();
        let root = std::env::temp_dir().join(format!("renviel-real-pi-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work) = (root.join("home"), root.join("work"));
        std::fs::create_dir_all(&work).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(
            home.join("models.json"),
            format!(r#"{{"providers":{{"fake":{{"baseUrl":"{base}","api":"openai-completions","apiKey":"x","models":[{{"id":"fake-model"}}]}}}}}}"#),
        )
        .unwrap();
        let run = |perm: &str, prompt: &str, resume: Option<&str>| -> Vec<StreamEvent> {
            let (w, r) = (work.clone(), resume.map(String::from));
            let mut cmd = turn_cmd_with(Path::new(&bin), Provider::Pi, &home, prompt, perm, &move |s| {
                s.workdir = w.clone();
                s.model = Some("fake/fake-model".into());
                s.cli_session_id = r.clone();
            });
            let out = rt
                .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(90), cmd.output()).await })
                .expect("the turn finished in time (stdin is closed by build_command)")
                .expect("the CLI started");
            String::from_utf8_lossy(&out.stdout).lines().flat_map(|l| ev(Provider::Pi, l)).collect()
        };
        let first = run("all", "go RUN:[touch ALL.txt]", None);
        let id = first
            .iter()
            .find_map(|e| if let StreamEvent::SessionStarted { cli_session_id } = e { Some(cli_session_id.clone()) } else { None })
            .unwrap_or_else(|| panic!("a session id arrives: {first:?}"));
        assert!(first.iter().any(|e| matches!(e, StreamEvent::ToolStart { name, .. } if name == "Bash")), "the tool call shows: {first:?}");
        assert!(first.iter().any(|e| matches!(e, StreamEvent::ToolEnd { ok: true, exit_code: Some(0), .. })), "it returns: {first:?}");
        assert!(first.iter().any(|e| matches!(e, StreamEvent::Text { text } if text.contains("done"))), "the answer arrives: {first:?}");
        assert!(first.iter().any(|e| matches!(e, StreamEvent::Usage { input, .. } if *input > 0)), "usage is counted");
        assert!(matches!(first.last(), Some(StreamEvent::Done { ok: true })), "it ends well: {first:?}");
        assert!(work.join("ALL.txt").exists(), "the allowed command ran");
        // the next turn resumes the same session
        let again = run("all", "again RUN:[echo more]", Some(&id));
        assert!(again.iter().any(|e| matches!(e, StreamEvent::SessionStarted { cli_session_id } if *cli_session_id == id)), "resumed: {again:?}");
        // read-only: no shell, so the same request cannot write
        let read = run("read", "go RUN:[touch READ.txt]", None);
        assert!(!work.join("READ.txt").exists(), "a read-only run wrote a file: {read:?}");
        // the sessions live in the account's own folder
        assert!(home.join("sessions").is_dir());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A Claude read-only run (`plan`) takes the shell and the other
    /// write-capable tools out with `--disallowedTools`; every other mode's
    /// argv has no such flag. Plan mode alone left Bash open (see
    /// `CLAUDE_READ_ONLY_DENY`).
    #[test]
    fn claude_plan_runs_deny_the_shell_and_writers() {
        let plan = turn_args(Provider::Claude, "plan", &|_| {});
        assert!(plan.windows(2).any(|w| w[0] == "--permission-mode" && w[1] == "plan"), "{plan:?}");
        let at = plan.iter().position(|a| a == "--disallowedTools").expect("plan denies tools");
        // one comma list, and the very last argument: the flag is variadic, so
        // nothing positional (the prompt, a path) may come after it
        assert_eq!(at + 2, plan.len(), "{plan:?}");
        let denied: Vec<&str> = plan[at + 1].split(',').collect();
        for tool in ["Bash", "PowerShell", "Edit", "Write", "NotebookEdit", "CronCreate", "EnterWorktree"] {
            assert!(denied.contains(&tool), "{tool} stays denied: {denied:?}");
        }
        // what a review reads with stays; so does the net (a product decision)
        for tool in ["Read", "Glob", "Grep", "WebFetch", "WebSearch", "Agent", "Skill"] {
            assert!(!denied.contains(&tool), "{tool} must not be denied: {denied:?}");
        }
        assert!(denied.iter().all(|t| !t.contains(' ') && !t.is_empty()), "{denied:?}");
        // the live-steering path (prompt on stdin) gets the same flag
        let (_, profile, _) = mcp_fixture(Provider::Claude, Path::new("/tmp/renviel-test-home"), None);
        let mut settings = Settings::default();
        settings.permissions.insert("claude".into(), "plan".into());
        let session = test_session();
        let cmd = build_command_in(Path::new("/bin/true"), &profile, &session, &settings, "go", &[], true);
        let a = args_of(&cmd);
        assert!(!a.contains(&"go".to_string()), "no prompt argument in stdin mode: {a:?}");
        assert_eq!(a.iter().rev().nth(1).map(String::as_str), Some("--disallowedTools"), "{a:?}");

        // every other permission mode keeps its argv without the flag
        for perm in ["default", "acceptEdits", "bypassPermissions", "auto", "dontAsk"] {
            let a = turn_args(Provider::Claude, perm, &|_| {});
            assert!(!a.iter().any(|x| x == "--disallowedTools"), "{perm}: {a:?}");
        }
        // a resumed read-only session is denied the same way
        let resumed = turn_args(Provider::Claude, "plan", &|s| s.cli_session_id = Some("abc".into()));
        assert!(resumed.windows(2).any(|w| w[0] == "--disallowedTools" && w[1] == plan[at + 1]), "{resumed:?}");
        assert!(resumed.windows(2).any(|w| w[0] == "--resume" && w[1] == "abc"));
    }

    /// The same list reaches a read-only run built for a second opinion's or an
    /// automation's settings copy: they only change the provider's permission.
    #[test]
    fn claude_read_only_perm_is_the_denied_mode() {
        assert_eq!(Provider::Claude.read_only_perm(), Some("plan"));
        let a = turn_args(Provider::Claude, Provider::Claude.read_only_perm().unwrap(), &|_| {});
        assert!(a.windows(2).any(|w| w[0] == "--disallowedTools" && w[1].split(',').any(|t| t == "Bash")), "{a:?}");
    }

    /// Claude plan runs on the REAL binary, a fake model and no account (probed
    /// 2026-10-10 on 2.1.278 and 2.1.289): the shell command a model asks for
    /// must not run whether or not an allow rule matches it — in the account's
    /// own settings.json (what "Use my CLI setup" mirrors) or the workspace's
    /// `.claude/settings.json` — while an unrestricted run (control) does run it.
    ///   python3 src-tauri/scripts/fake-anthropic.py 18940 /tmp/fake-anthropic.log &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18940 RENVIEL_CLAUDE_BIN=<claude> \
    ///   sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
    ///   cargo test real_claude_plan_runs_have_no_shell -- --ignored --nocapture
    /// (the CLI otherwise tries api.anthropic.com; `CLAUDE_*` / `ANTHROPIC_*`
    /// of a test started from inside Claude Code are stripped here).
    #[test]
    #[ignore]
    fn real_claude_plan_runs_have_no_shell() {
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let allow = r#"{"permissions":{"allow":["Bash(touch:*)","Bash(sh:*)"]}}"#;
        let cases: [(&str, Option<&str>, Option<&str>); 3] = [
            ("no rule", None, None),
            ("account's allow rule", Some(allow), None),
            ("workspace's allow rule", None, Some(allow)),
        ];
        for (label, user, project) in cases {
            for perm in ["plan", "bypassPermissions"] {
                let root = std::env::temp_dir().join(format!("renviel-real-plan-{}-{}", std::process::id(), perm));
                let _ = std::fs::remove_dir_all(&root);
                let (home, work, fake_home) = (root.join("profile"), root.join("work"), root.join("home"));
                for d in [&home, &work, &fake_home] {
                    std::fs::create_dir_all(d).unwrap();
                }
                if let Some(s) = user {
                    std::fs::write(home.join("settings.json"), s).unwrap();
                }
                if let Some(s) = project {
                    std::fs::create_dir_all(work.join(".claude")).unwrap();
                    std::fs::write(work.join(".claude/settings.json"), s).unwrap();
                }
                let w = work.clone();
                let mut cmd = turn_cmd_with(Path::new(&bin), Provider::Claude, &home, "go RUN:[touch PLAN.txt]", perm, &move |s| s.workdir = w.clone());
                cmd.env_clear()
                    .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                    .env("HOME", &fake_home)
                    .env("CLAUDE_CONFIG_DIR", &home)
                    .env("ANTHROPIC_BASE_URL", &base)
                    .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
                    .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                    .stdin(std::process::Stdio::null());
                let out = rt
                    .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(90), cmd.output()).await })
                    .expect("the turn finished in time")
                    .expect("the CLI started");
                let stdout = String::from_utf8_lossy(&out.stdout);
                assert!(stdout.contains("\"type\":\"result\""), "{label}/{perm}: the turn finished: {stdout}\n{}", String::from_utf8_lossy(&out.stderr));
                let ran = work.join("PLAN.txt").exists();
                println!("{label} / {perm}: command {}", if ran { "RAN" } else { "did not run" });
                assert_eq!(ran, perm == "bypassPermissions", "{label}/{perm}: {stdout}");
                let _ = std::fs::remove_dir_all(&root);
            }
        }
    }

    /// Claude's task list through the REAL CLI: with `TurnGuards::task_list` the
    /// default model (Opus 5.5, which gets no task tool otherwise) is offered
    /// TaskCreate / TaskUpdate / TaskList / TaskGet, and a TaskCreate →
    /// TaskUpdate sequence makes the plan snapshots the chat card shows; a
    /// resumed turn starts from the CLI's own task folder, so updating task 2
    /// without listing first still names it. Every command runs through
    /// `build_command_with` (its env, its `--resume`), the stream through
    /// `parse_event` and the runner's `TaskBoard`.
    ///   python3 src-tauri/scripts/fake-anthropic.py 19110 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:19110 RENVIEL_FAKE_ANTHROPIC_LOG=<log> RENVIEL_CLAUDE_BIN=<claude> \
    ///   sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
    ///   cargo test real_claude_task_list_reaches_the_plan -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_task_list_reaches_the_plan() {
        use crate::task_list::TaskBoard;
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let log = std::env::var("RENVIEL_FAKE_ANTHROPIC_LOG").expect("RENVIEL_FAKE_ANTHROPIC_LOG");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let home_profile = mcp_fixture(Provider::Claude, Path::new("/tmp"), Some("acceptEdits")).1;
        let root = std::env::temp_dir().join(format!("renviel-real-tasks-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work, fake_home) = (root.join("profile"), root.join("work"), root.join("home"));
        for d in [&home, &work, &fake_home] {
            std::fs::create_dir_all(d).unwrap();
        }
        let mut profile = home_profile.clone();
        profile.home_dir = Some(home.clone());
        let settings = Settings { permissions: [("claude".to_string(), "acceptEdits".to_string())].into_iter().collect(), ..Default::default() };
        let tag = format!("TASKS-{}", std::process::id());

        // one turn: the command as the runner builds it, the CLI's stdout as
        // the runner reads it (parse_event → the board → plan snapshots)
        // (the CLI's session id, the plan snapshots as (text, status, blocked), the seed's names)
        type Turn = (Option<String>, Vec<Vec<(String, String, bool)>>, Vec<String>);
        let run = |session: &Session, prompt: &str, on: bool| -> Turn {
            let guards = TurnGuards { task_list: on, ..Default::default() };
            let mut cmd = build_command_with(Path::new(&bin), &profile, session, &settings, prompt, &[], false, guards);
            // drop the variables this session inherited, keep what the builder set
            let own: std::collections::HashSet<String> = cmd.as_std().get_envs().map(|(k, _)| k.to_string_lossy().into_owned()).collect();
            for (k, _) in std::env::vars() {
                if (k.starts_with("CLAUDE") || k.starts_with("ANTHROPIC")) && !own.contains(&k) {
                    cmd.env_remove(&k);
                }
            }
            cmd.env("HOME", &fake_home)
                .env("ANTHROPIC_BASE_URL", &base)
                .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .stdin(std::process::Stdio::null());
            let mut board = TaskBoard::seeded(cmd.as_std());
            let seeded: Vec<String> = board.items().into_iter().map(|i| i.text).collect();
            let out = rt
                .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(90), cmd.output()).await })
                .expect("the turn finished in time")
                .expect("the CLI started");
            let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
            assert!(stdout.contains("\"type\":\"result\""), "finished: {stdout}\n{}", String::from_utf8_lossy(&out.stderr));
            let (mut id, mut plans) = (None, Vec::new());
            for line in stdout.lines() {
                for e in parse_event(Provider::Claude, line) {
                    match e {
                        StreamEvent::SessionStarted { cli_session_id } => id = Some(cli_session_id),
                        StreamEvent::TaskCall { id, call } => board.call(&id, call),
                        StreamEvent::TaskResult { id, ok, outcome } => {
                            if let Some(items) = board.result(&id, ok, outcome) {
                                plans.push(items.into_iter().map(|i| (i.text, i.status, i.blocked)).collect());
                            }
                        }
                        _ => {}
                    }
                }
            }
            (id, plans, seeded)
        };
        let row = |t: &str, s: &str, b: bool| (t.to_string(), s.to_string(), b);

        // 1. off: the default model is offered no task tool
        let mut session = test_session();
        session.workdir = work.clone();
        let (_, plans, _) = run(&session, &format!("say hi {tag}-off"), false);
        assert!(plans.is_empty());
        // 2. on: create, create, start the first, block the second on it, finish it
        let (id, plans, seeded) = run(
            &session,
            &format!(
                "go TOOL:[TaskCreate|{{\"subject\":\"Write parser\",\"description\":\"d1\",\"activeForm\":\"Writing parser\"}}] \
                 TOOL:[TaskCreate|{{\"subject\":\"Add tests\",\"description\":\"d2\"}}] \
                 TOOL:[TaskUpdate|{{\"taskId\":\"1\",\"status\":\"in_progress\"}}] \
                 TOOL:[TaskUpdate|{{\"taskId\":\"2\",\"addBlockedBy\":[\"1\"]}}] \
                 TOOL:[TaskUpdate|{{\"taskId\":\"1\",\"status\":\"completed\"}}] {tag}-on"
            ),
            true,
        );
        assert!(seeded.is_empty());
        println!("turn 1 plans: {plans:#?}");
        assert_eq!(
            plans,
            vec![
                vec![row("Write parser", "pending", false)],
                vec![row("Write parser", "pending", false), row("Add tests", "pending", false)],
                vec![row("Write parser", "in_progress", false), row("Add tests", "pending", false)],
                vec![row("Write parser", "in_progress", false), row("Add tests", "pending", true)],
                vec![row("Write parser", "completed", false), row("Add tests", "pending", false)],
            ]
        );
        // 3. resumed (the same CLI session): the board starts from its folder,
        // task 2 is finished without a TaskList and still has its name
        session.cli_session_id = Some(id.expect("the CLI named its session"));
        let (_, plans, seeded) = run(
            &session,
            &format!("again TOOL:[TaskUpdate|{{\"taskId\":\"2\",\"status\":\"completed\"}}] TOOL:[TaskCreate|{{\"subject\":\"Ship\",\"description\":\"d3\"}}] {tag}-resume"),
            true,
        );
        assert_eq!(seeded, ["Write parser", "Add tests"], "the CLI's own task folder");
        println!("turn 2 plans: {plans:#?}");
        assert_eq!(
            plans,
            vec![
                vec![row("Write parser", "completed", false), row("Add tests", "completed", false)],
                vec![row("Write parser", "completed", false), row("Add tests", "completed", false), row("Ship", "pending", false)],
            ]
        );
        // which tools the model was offered (the fake server's log)
        let logged = std::fs::read_to_string(&log).unwrap();
        let offered = |marker: &str| -> Vec<String> {
            logged
                .lines()
                .filter(|l| l.contains(marker))
                .filter_map(|l| serde_json::from_str::<Value>(l).ok())
                .map(|v| offered_tools(&v))
                .find(|t| t.iter().any(|n| n == "Read"))
                .unwrap_or_default()
        };
        let off = offered(&format!("{tag}-off"));
        let on = offered(&format!("{tag}-on"));
        println!("off: {:?}\non: {:?}", off.iter().filter(|n| n.starts_with("Task")).collect::<Vec<_>>(), on.iter().filter(|n| n.starts_with("Task")).collect::<Vec<_>>());
        assert!(!off.is_empty() && !on.is_empty());
        for t in ["TaskCreate", "TaskUpdate", "TaskList", "TaskGet"] {
            assert!(!off.iter().any(|n| n == t), "off: {t} offered");
            assert!(on.iter().any(|n| n == t), "on: {t} missing");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The tools a logged request offered the model: its `tools` and, since
    /// Claude Code 2.1.32x, the DEFERRED ones it lists by name for ToolSearch
    /// (fake-anthropic.py's `deferred`). Either way the model can call them.
    fn offered_tools(rec: &Value) -> Vec<String> {
        ["tools", "deferred"]
            .iter()
            .filter_map(|k| rec.get(*k).and_then(|t| t.as_array()))
            .flatten()
            .filter_map(|n| n.as_str().map(String::from))
            .collect()
    }

    /// An unattended read-only run's model is not even OFFERED the web tools; an
    /// attended one is (the fake server logs the tool names of each request).
    ///   python3 src-tauri/scripts/fake-anthropic.py 18923 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18923 RENVIEL_FAKE_ANTHROPIC_LOG=<log> RENVIEL_CLAUDE_BIN=<claude> \
    ///   sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
    ///   cargo test real_claude_unattended_plan_runs_have_no_web -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_unattended_plan_runs_have_no_web() {
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let log = std::env::var("RENVIEL_FAKE_ANTHROPIC_LOG").expect("RENVIEL_FAKE_ANTHROPIC_LOG");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let home_profile = mcp_fixture(Provider::Claude, Path::new("/tmp"), None).1;
        for (label, no_web) in [("attended", false), ("unattended", true)] {
            let root = std::env::temp_dir().join(format!("renviel-real-noweb-{}-{label}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            let (home, work, fake_home) = (root.join("profile"), root.join("work"), root.join("home"));
            for d in [&home, &work, &fake_home] {
                std::fs::create_dir_all(d).unwrap();
            }
            let mut profile = home_profile.clone();
            profile.home_dir = Some(home.clone());
            let mut settings = Settings::default();
            settings.permissions.insert("claude".into(), "plan".into());
            let mut session = test_session();
            session.workdir = work.clone();
            let marker = format!("NOWEB-{}-{label}", std::process::id());
            let guards = TurnGuards { mcp: McpApproval::PerMode, no_web, ..Default::default() };
            let mut cmd = build_command_with(Path::new(&bin), &profile, &session, &settings, &format!("say hi {marker}"), &[], false, guards);
            cmd.env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("HOME", &fake_home)
                .env("CLAUDE_CONFIG_DIR", &home)
                .env("ANTHROPIC_BASE_URL", &base)
                .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .stdin(std::process::Stdio::null());
            let out = rt
                .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(90), cmd.output()).await })
                .expect("the turn finished in time")
                .expect("the CLI started");
            assert!(String::from_utf8_lossy(&out.stdout).contains("\"type\":\"result\""), "{label}: finished");
            let logged = std::fs::read_to_string(&log).unwrap();
            let offered: Vec<Vec<String>> = logged
                .lines()
                .filter(|l| l.contains(&marker))
                .filter_map(|l| serde_json::from_str::<Value>(l).ok())
                .map(|v| offered_tools(&v))
                .filter(|t: &Vec<String>| t.iter().any(|n| n == "Read"))
                .collect();
            assert!(!offered.is_empty(), "{label}: the model's request was logged");
            for tools in &offered {
                let has = |n: &str| tools.iter().any(|t| t == n);
                println!("{label}: WebFetch {} WebSearch {} Bash {}", has("WebFetch"), has("WebSearch"), has("Bash"));
                assert!(!has("Bash"), "{label}: the shell is never offered");
                assert_eq!(has("WebFetch"), !no_web, "{label}: WebFetch");
                assert_eq!(has("WebSearch"), !no_web, "{label}: WebSearch");
            }
            let _ = std::fs::remove_dir_all(&root);
        }
    }

    /// Claude Code's background work, status and commands through the REAL
    /// binary (2.1.289) and Renviel's own parser + tracker: a command run in
    /// the background that outlives the model's answer (the CLI stays open
    /// and the turn is "waiting for background tasks" between the `result`
    /// and the end), a backgrounded subagent that ends with its task rather
    /// than its launch result, `/compact` (status, boundary), an account's own
    /// skill dispatched with `/name args` (the model gets the skill's body), a
    /// refused tool and an overloaded API (retries).
    ///   python3 src-tauri/scripts/fake-anthropic.py 19210 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:19210 RENVIEL_FAKE_ANTHROPIC_LOG=<log> RENVIEL_CLAUDE_BIN=<claude> \
    ///   sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
    ///   cargo test real_claude_background_tasks_and_commands -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_background_tasks_and_commands() {
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let log = std::env::var("RENVIEL_FAKE_ANTHROPIC_LOG").expect("RENVIEL_FAKE_ANTHROPIC_LOG");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let root = std::env::temp_dir().join(format!("renviel-real-bg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work, fake_home) = (root.join("profile"), root.join("work"), root.join("home"));
        for d in [&home, &work, &fake_home, &home.join("skills").join("probe-skill")] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(
            home.join("skills").join("probe-skill").join("SKILL.md"),
            "---\nname: probe-skill\ndescription: A probe skill\n---\n\nPROBE-SKILL-BODY pineapple. Arguments: $ARGUMENTS\n",
        )
        .unwrap();

        // one CLI process: its lines, in order, as Renviel's runner would see them
        let turn = |prompt: &str, perm: &str, resume: Option<&str>, base: &str| -> Vec<String> {
            let (w, r) = (work.clone(), resume.map(String::from));
            let mut cmd = turn_cmd_with(Path::new(&bin), Provider::Claude, &home, prompt, perm, &move |s| {
                s.workdir = w.clone();
                s.cli_session_id = r.clone();
            });
            cmd.env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("HOME", &fake_home)
                .env("CLAUDE_CONFIG_DIR", &home)
                .env("ANTHROPIC_BASE_URL", base)
                .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
                .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                .stdin(std::process::Stdio::null());
            let out = rt
                .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(90), cmd.output()).await })
                .expect("the turn finished in time")
                .expect("the CLI started");
            String::from_utf8_lossy(&out.stdout).lines().map(String::from).collect()
        };
        // what the runner makes of the lines: (what to show, per line)
        let replay = |lines: &[String]| -> Vec<(usize, StreamEvent)> {
            let mut t = crate::claude_tasks::Tracker::default();
            let mut subs = std::collections::HashSet::new();
            let mut out = Vec::new();
            for (i, l) in lines.iter().enumerate() {
                for ev in parse_event(Provider::Claude, l) {
                    if let StreamEvent::Subagent { id, .. } = &ev {
                        subs.insert(id.clone());
                    }
                    for x in t.observe(&ev, &mut subs) {
                        out.push((i, x));
                    }
                    if let StreamEvent::ToolEnd { id, ok, .. } = &ev {
                        if !t.is_async_agent(id) && subs.remove(id) {
                            out.push((i, StreamEvent::SubagentDone { id: id.clone(), ok: *ok }));
                        }
                    }
                    out.push((i, ev));
                }
            }
            out
        };
        let session_id = |lines: &[String]| -> String {
            lines
                .iter()
                .filter_map(|l| serde_json::from_str::<Value>(l).ok())
                .find_map(|v| v.get("session_id").and_then(|s| s.as_str()).map(String::from))
                .expect("a session id")
        };

        // 1. a background command outliving the answer
        let lines = turn(r#"TOOL:[Bash|{"command":"sleep 3; echo done","run_in_background":true,"description":"wait"}]"#, "bypassPermissions", None, &base);
        let ev = replay(&lines);
        let pos = |f: &dyn Fn(&StreamEvent) -> bool| ev.iter().position(|(_, e)| f(e));
        let row = pos(&|e| matches!(e, StreamEvent::Task { started: true, description: Some(d), .. } if d == "wait")).expect("the row starts");
        let wait = pos(&|e| matches!(e, StreamEvent::BackgroundWait { waiting: true, running: 1 })).expect("the turn waits for the command");
        let first_result = lines.iter().position(|l| l.contains("\"type\":\"result\"")).unwrap();
        let ended = pos(&|e| matches!(e, StreamEvent::Task { status: Some(s), summary: Some(m), .. } if s == "completed" && m.contains("exit code 0"))).expect("its end is told");
        assert!(row < wait && wait < ended, "{row} {wait} {ended}");
        assert_eq!(ev[wait].0, first_result, "the wait starts at the model's own result");
        assert!(ev[ended].0 > first_result, "the command ended after the answer was complete");
        assert!(ev.iter().any(|(_, e)| matches!(e, StreamEvent::BackgroundWait { waiting: false, running: 0 })), "and the wait ends");
        let commands = ev.iter().find_map(|(_, e)| match e {
            StreamEvent::Commands { skills, commands, terminal } => Some((skills.clone(), commands.clone(), terminal.clone())),
            _ => None,
        });
        let (skills, commands, terminal) = commands.expect("init lists the commands");
        println!("skills {skills:?}\ncommands {} terminal {terminal:?}", commands.len());
        assert!(skills.iter().any(|s| s == "probe-skill") && commands.iter().any(|s| s == "compact"));
        let sid = session_id(&lines);

        // 2. a backgrounded subagent: its launch result is not its end
        let lines = turn(r#"TOOL:[Task|{"description":"Slow subagent","prompt":"RUN:[sleep 2; echo one] SAY:[sub done]","subagent_type":"general-purpose"}]"#, "bypassPermissions", None, &base);
        let ev = replay(&lines);
        let done_at = ev.iter().position(|(_, e)| matches!(e, StreamEvent::SubagentDone { ok: true, .. })).expect("the subagent ends");
        let launch_result_line = lines
            .iter()
            .position(|l| l.contains("Async agent launched"))
            .expect("the launch result");
        assert!(ev[done_at].0 > launch_result_line, "ended by its task, not by the launch result");
        assert_eq!(ev.iter().filter(|(_, e)| matches!(e, StreamEvent::SubagentDone { .. })).count(), 1);

        // 3. /compact of the first session: the CLI's phase and the boundary
        let lines = turn("/compact", "bypassPermissions", Some(&sid), &base);
        let ev = replay(&lines);
        assert!(ev.iter().any(|(_, e)| matches!(e, StreamEvent::Status { status } if status == "compacting")));
        let note = ev.iter().find_map(|(_, e)| match e {
            StreamEvent::Notice { message, detail } => Some((message.clone(), detail.clone())),
            _ => None,
        });
        let (message, detail) = note.expect("the boundary is a note");
        println!("{message} {detail:?}");
        assert!(message.starts_with("Context compacted ("));
        assert!(detail.unwrap().contains("\"code\":\"compact\""));

        // 4. the account's own skill, dispatched by name: the model gets its body
        let marker = format!("ARGS-{}", std::process::id());
        let lines = turn(&format!("/probe-skill {marker}"), "bypassPermissions", None, &base);
        assert!(lines.iter().any(|l| l.contains("\"type\":\"result\"")));
        let seen = std::fs::read_to_string(&log).unwrap();
        assert!(
            seen.contains(&format!("PROBE-SKILL-BODY pineapple. Arguments: {marker}")),
            "the skill's body, with its arguments, reached the model"
        );
        // … and the same text with something before it is only a message
        let lines = turn(&format!("Please run /probe-skill {marker}-late"), "bypassPermissions", None, &base);
        assert!(lines.iter().any(|l| l.contains("\"type\":\"result\"")));
        assert!(!std::fs::read_to_string(&log).unwrap().contains(&format!("Arguments: {marker}-late")));

        // 5. a refused tool: acceptEdits in a headless turn can't ask
        let lines = turn("RUN:[npm --version]", "acceptEdits", None, &base);
        let ev = replay(&lines);
        assert!(
            ev.iter().any(|(_, e)| matches!(e, StreamEvent::Denied { tool, id: Some(_), .. } if tool == "Bash")),
            "{ev:?}"
        );

        // 6. an overloaded API: the CLI's own retries
        let lines = turn("hello", "bypassPermissions", None, &format!("{base}/err529"));
        let ev = replay(&lines);
        let retries: Vec<_> = ev.iter().filter_map(|(_, e)| match e {
            StreamEvent::Retry { attempt, status, reason, .. } => Some((*attempt, *status, reason.clone())),
            _ => None,
        }).collect();
        println!("retries {retries:?}");
        assert!(!retries.is_empty() && retries[0].1 == Some(529) && retries[0].2 == "overloaded");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// "Use my CLI setup" really reaches the model: instructions mirrored into an
    /// isolated opencode profile show up in the request the CLI sends, and a
    /// profile without the mirror doesn't send them. Needs the fake chat server
    /// started with a log (`fake-chat.py 18901 <log>`):
    ///   RENVIEL_FAKE_CHAT=http://127.0.0.1:18901/v1 RENVIEL_FAKE_CHAT_LOG=<log> \
    ///   RENVIEL_OPENCODE_BIN=<opencode> cargo test real_mirrored_instructions -- --ignored
    #[test]
    #[ignore]
    fn real_mirrored_instructions_reach_the_model() {
        let base = std::env::var("RENVIEL_FAKE_CHAT").expect("RENVIEL_FAKE_CHAT");
        let log = std::env::var("RENVIEL_FAKE_CHAT_LOG").expect("RENVIEL_FAKE_CHAT_LOG");
        let bin = std::env::var("RENVIEL_OPENCODE_BIN").expect("RENVIEL_OPENCODE_BIN");
        let cfg = format!(
            r#"{{"provider":{{"fake":{{"npm":"@ai-sdk/openai-compatible","name":"Fake","options":{{"baseURL":"{base}","apiKey":"x"}},"models":{{"fake-model":{{"name":"Fake model","tool_call":true,"limit":{{"context":100000,"output":8000}}}}}}}}}}}}"#
        );
        let marker = "MIRRORED-RULE-7f3a";
        let root = std::env::temp_dir().join(format!("renviel-real-sync-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (mine, work) = (root.join("my-config"), root.join("work"));
        std::fs::create_dir_all(mine.join("command")).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        std::fs::write(mine.join("AGENTS.md"), format!("Always follow {marker}.")).unwrap();
        std::fs::write(mine.join("command/ship.md"), "ship it").unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();
        let turn = |home: &Path| {
            let cfg_path = home.join("opencode/opencode.json");
            std::fs::create_dir_all(cfg_path.parent().unwrap()).unwrap();
            std::fs::write(&cfg_path, &cfg).unwrap();
            let w = work.clone();
            let mut cmd = turn_cmd_with(Path::new(&bin), Provider::OpenCode, home, "say hi", "auto", &move |s| {
                s.workdir = w.clone();
                s.model = Some("fake/fake-model".into());
            });
            let out = rt
                .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(90), cmd.stdin(std::process::Stdio::null()).output()).await })
                .expect("the turn finished in time")
                .expect("the CLI started");
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        };
        let seen = || std::fs::read_to_string(&log).unwrap_or_default().matches(marker).count();
        // an isolated profile alone doesn't know the person's instructions
        let plain = root.join("plain-home");
        turn(&plain);
        assert_eq!(seen(), 0, "the profile has no instructions of its own");
        // mirrored, they ride along with the request
        let mirrored = root.join("mirrored-home");
        assert_eq!(crate::setup_sync::mirror_for_test(Provider::OpenCode, &mine, &mirrored.join("opencode")), 2);
        turn(&mirrored);
        assert!(seen() > 0, "the mirrored AGENTS.md reaches the model");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// resumed codex turns keep Full auto's reviewer and the extra folders
    #[test]
    fn codex_resume_keeps_full_auto_and_folders() {
        let resumed = |perm: &str| {
            turn_args(Provider::Codex, perm, &|s| {
                s.cli_session_id = Some("th-1".into());
                s.extra_dirs = vec!["/tmp/extra".into(), "C:\\Users\\a\"b".into()];
            })
        };
        let a = resumed("full-auto");
        assert!(a.contains(&"approvals_reviewer=\"auto_review\"".to_string()));
        assert!(a.contains(&"approval_policy=\"on-request\"".to_string()));
        assert!(a.contains(&"sandbox_mode=\"workspace-write\"".to_string()));
        assert!(!a.iter().any(|x| x.contains("on-failure")));
        let roots = "sandbox_workspace_write.writable_roots=[\"/tmp/extra\",\"C:\\\\Users\\\\a\\\"b\"]".to_string();
        assert!(a.contains(&roots));
        assert!(!a.contains(&"--add-dir".to_string()), "exec resume has no --add-dir");
        assert!(resumed("workspace-write").contains(&roots));
        // the session's current folder, before `resume` (exec's own -C)
        let c = a.iter().position(|x| x == "-C").expect("-C on a resumed turn");
        let r = a.iter().position(|x| x == "resume").unwrap();
        assert!(c < r && a[c + 1] != "resume", "{a:?}");
        // a session with no extra folder names an empty list: codex 0.172
        // would otherwise restore the folders the thread began with
        let none = turn_args(Provider::Codex, "workspace-write", &|s| s.cli_session_id = Some("th-1".into()));
        assert!(none.contains(&"sandbox_workspace_write.writable_roots=[]".to_string()), "{none:?}");
        // read-only sandboxes write nowhere; bypass has no sandbox
        assert!(!resumed("plan").iter().any(|x| x.contains("writable_roots")));
        assert!(!resumed("danger-full-access").iter().any(|x| x.contains("writable_roots")));
        // the first turn still uses the flags
        let first = turn_args(Provider::Codex, "full-auto", &|s| s.extra_dirs = vec!["/tmp/extra".into()]);
        assert!(first.contains(&"--approve-for-me".to_string()));
        assert!(first.windows(2).any(|w| w[0] == "--add-dir" && w[1] == "/tmp/extra"));
    }

    /// a default effort the turn's model doesn't list isn't sent
    #[test]
    fn effort_respects_the_models_levels() {
        let lv = |l: &[&str]| l.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let s = |x: &str| Some(x.to_string());
        assert_eq!(pick_effort(s("high"), s("ultra"), None), s("high"));
        assert_eq!(pick_effort(None, s("ultra"), None), s("ultra"), "unknown model: unchecked");
        // Codex's persistent mode is no level, whoever names it
        let mut long = test_session();
        long.effort = s(crate::catalog::CODEX_PERSISTENT);
        let mut saved = Settings::default();
        saved.efforts.insert("codex".into(), crate::catalog::CODEX_PERSISTENT.into());
        let levels = || Some(lv(&["low", "persistent"]));
        assert_eq!(effort_for_model(Provider::Codex, &long, &saved, levels), None);
        assert_eq!(effort_for_model(Provider::Codex, &long, &saved, || None), None);
        // … until its switch is on: this chat's own pick, on a model that lists it
        saved.codex_persistent = true;
        assert_eq!(effort_for_model(Provider::Codex, &long, &saved, levels).as_deref(), Some("persistent"));
        assert_eq!(effort_for_model(Provider::Codex, &long, &saved, || None), None, "an unknown model");
        assert_eq!(effort_for_model(Provider::Codex, &long, &saved, || Some(lv(&["low"]))), None);
        assert_eq!(effort_for_model(Provider::Codex, &test_session(), &saved, levels), None, "never a default");
        saved.codex_live = false;
        assert_eq!(effort_for_model(Provider::Codex, &long, &saved, levels), None, "not through exec");
        assert_eq!(pick_effort(None, s("ultra"), Some(&lv(&["low", "high"]))), None);
        assert_eq!(pick_effort(s("max"), s("low"), Some(&lv(&["low", "high"]))), s("low"));
        assert_eq!(pick_effort(None, s("low"), Some(&[])), None, "model without levels");

        // through the list_models cache, for build_command and the footer
        let models = |slug: &str, efforts: &[&str]| crate::model::ModelInfo {
            slug: slug.into(),
            display_name: slug.into(),
            description: String::new(),
            efforts: lv(efforts),
            default_effort: None,
            context_window: None,
            max_context_window: None,
            cli_default: false,
            persistent: false,
        };
        remember_model_efforts(
            Provider::Codex,
            &[models("effort-test-narrow", &["low", "medium", "high"]), models("effort-test-wide", &["low", "ultra"])],
        );
        let (_, profile, _) = mcp_fixture(Provider::Codex, Path::new("/tmp/renviel-test-home"), None);
        let mut settings = Settings::default();
        settings.efforts.insert("codex".into(), "ultra".into());
        for (model, want) in [("effort-test-narrow", None), ("effort-test-wide", s("ultra"))] {
            let mut session: Session = serde_json::from_value(json!({
                "id": "s", "title": "t", "workdir": "/tmp", "profile_id": "p", "messages": [], "handoffs": [],
                "created_at": 0, "updated_at": 0
            }))
            .unwrap();
            session.model = Some(model.into());
            assert_eq!(applied_effort(Provider::Codex, &session, &settings), want, "{model}");
            let a = args_of(&build_command(Path::new("/bin/true"), &profile, &session, &settings, "go", &[]));
            assert_eq!(a.iter().any(|x| x.contains("model_reasoning_effort")), want.is_some(), "{model}");
        }
        // no model picked: the CLI's default model's levels, else every listed
        // model's common ones — never a level the picker didn't offer
        let fresh: Session = serde_json::from_value(json!({
            "id": "s", "title": "t", "workdir": "/tmp", "profile_id": "p", "messages": [], "handoffs": [],
            "created_at": 0, "updated_at": 0
        }))
        .unwrap();
        let mut pi = Settings::default();
        remember_model_efforts(Provider::Pi, &[models("a", &["low", "high"]), models("b", &["low", "max"])]);
        pi.efforts.insert("pi".into(), "max".into());
        assert_eq!(applied_effort(Provider::Pi, &fresh, &pi), None, "max isn't common to both");
        pi.efforts.insert("pi".into(), "low".into());
        assert_eq!(applied_effort(Provider::Pi, &fresh, &pi), s("low"));
        let mut marked = models("b", &["low", "max"]);
        marked.cli_default = true;
        remember_model_efforts(Provider::Pi, &[models("a", &["low", "high"]), marked]);
        pi.efforts.insert("pi".into(), "max".into());
        assert_eq!(applied_effort(Provider::Pi, &fresh, &pi), s("max"), "the CLI's default model takes it");
    }

    /// Two accounts of one provider can list the same model id with other
    /// levels (a free plan's single level beside a paid plan's four): each
    /// account's turns keep its own, whichever was listed last.
    #[test]
    fn effort_levels_stay_with_the_account_that_listed_them() {
        let m = |efforts: &[&str]| crate::model::ModelInfo {
            slug: "effort-test-shared".into(),
            display_name: "x".into(),
            description: String::new(),
            efforts: efforts.iter().map(|e| e.to_string()).collect(),
            default_effort: None,
            context_window: None,
            max_context_window: None,
            cli_default: true,
            persistent: false,
        };
        let (_, mut paid, settings) = mcp_fixture(Provider::Grok, Path::new("/tmp/renviel-test-home"), None);
        paid.id = "effort-test-paid".into();
        let mut free = paid.clone();
        free.id = "effort-test-free".into();
        let mut never = paid.clone();
        never.id = "effort-test-never-listed".into();
        let mut session = test_session();
        session.model = Some("effort-test-shared".into());
        session.effort = Some("high".into());
        remember_account_efforts(Provider::Grok, &paid.id, &[m(&["low", "high"])]);
        remember_account_efforts(Provider::Grok, &free.id, &[m(&[])]);
        // an empty answer (a listing that failed) takes nothing away
        remember_account_efforts(Provider::Grok, &paid.id, &[]);
        assert_eq!(applied_effort_for(&paid, &session, &settings).as_deref(), Some("high"));
        assert_eq!(applied_effort_for(&free, &session, &settings), None);
        assert_eq!(applied_effort_for(&never, &session, &settings), None, "the provider's last list");
        remember_account_efforts(Provider::Grok, &paid.id, &[m(&["low", "high"])]);
        assert_eq!(applied_effort_for(&free, &session, &settings), None, "nor the other way round");
        assert!(args_of(&build_command(Path::new("/bin/true"), &paid, &session, &settings, "go", &[])).contains(&"high".to_string()));
    }

    /// What a turn knows before any listing (catalog::known_offline): a list
    /// the CLI printed itself gives "" (no model picked) its default row's
    /// levels; a hand-kept one leaves "" unchecked; a seed never replaces what
    /// a live listing put there; an endpoint account sends no level at all.
    #[test]
    fn a_seed_fills_gaps_and_knows_no_default_of_its_own() {
        let lv = |l: &[&str]| l.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let m = |slug: &str, efforts: &[&str], cli_default: bool| crate::model::ModelInfo {
            slug: slug.into(),
            display_name: slug.into(),
            description: String::new(),
            efforts: lv(efforts),
            default_effort: None,
            context_window: None,
            max_context_window: None,
            cli_default,
            persistent: false,
        };
        let get = |map: &EffortMap, p: Provider, slug: &str| map.get(&(p, slug.to_string())).cloned();
        let mut map = EffortMap::new();
        fill_efforts(&mut map, Provider::Claude, &[m("opus", &["low", "high"], false), m("haiku", &[], false)], false, false);
        assert_eq!(get(&map, Provider::Claude, "haiku"), Some(vec![]));
        assert_eq!(get(&map, Provider::Claude, ""), None, "a hand-kept list knows no default model");
        fill_efforts(&mut map, Provider::Grok, &[m("a", &["low", "high"], true), m("b", &["low", "max"], false)], true, false);
        assert_eq!(get(&map, Provider::Grok, ""), Some(lv(&["low", "high"])));
        // a listing first, a seed after it: the listing stays
        fill_efforts(&mut map, Provider::Pi, &[m("k", &["max"], false)], true, true);
        fill_efforts(&mut map, Provider::Pi, &[m("k", &["low"], false), m("j", &["low"], false)], true, false);
        assert_eq!(get(&map, Provider::Pi, "k"), Some(lv(&["max"])));
        assert_eq!(get(&map, Provider::Pi, "j"), Some(lv(&["low"])), "a gap is filled");
        // an endpoint account: no level, whatever is saved
        let (_, mut profile, _) = mcp_fixture(Provider::Claude, Path::new("/tmp/renviel-test-home"), None);
        profile.endpoint = Some(crate::model::Endpoint { preset: "custom".into(), base_url: "https://gw.example".into(), ..Default::default() });
        let mut settings = Settings::default();
        settings.efforts.insert("claude".into(), "high".into());
        let session: Session = serde_json::from_value(json!({
            "id": "s", "title": "t", "workdir": "/tmp", "profile_id": "p", "messages": [], "handoffs": [],
            "created_at": 0, "updated_at": 0
        }))
        .unwrap();
        assert_eq!(applied_effort_for(&profile, &session, &settings), None);
        assert!(!args_of(&build_command(Path::new("/bin/true"), &profile, &session, &settings, "go", &[])).contains(&"--effort".to_string()));
    }

    /// A model or effort id is ONE argv token after its flag, and yargs-style
    /// parsers read a dash-led token as the next option (`-m --yolo`): ids
    /// that are not plain tokens never reach the command line.
    #[test]
    fn a_model_or_effort_that_is_not_a_plain_token_never_reaches_argv() {
        for provider in Provider::all() {
            let (_, profile, _) = mcp_fixture(*provider, Path::new("/tmp/renviel-test-home"), None);
            let hostile = ["--yolo", "--auto", "-m", "a b", "x\ny", "ok\u{0}", " --force"];
            let long = "m".repeat(500);
            let fresh = || -> Session {
                serde_json::from_value(json!({
                    "id": "s", "title": "t", "workdir": "/tmp", "profile_id": "p", "messages": [], "handoffs": [],
                    "created_at": 0, "updated_at": 0
                }))
                .unwrap()
            };
            // what a turn with no model and no effort passes: the hostile ones must equal it
            let baseline = args_of(&build_command(Path::new("/bin/true"), &profile, &fresh(), &Settings::default(), "go", &[]));
            for bad in hostile.iter().copied().chain([long.as_str()]) {
                let mut session = fresh();
                session.model = Some(bad.into());
                session.effort = Some(bad.into());
                let mut settings = Settings::default();
                settings.models.insert(provider.as_str().into(), bad.into());
                settings.efforts.insert(provider.as_str().into(), bad.into());
                assert_eq!(requested_model(*provider, &session, &settings), None, "{provider:?} {bad:?}");
                assert_eq!(applied_effort(*provider, &session, &settings), None, "{provider:?} {bad:?}");
                let a = args_of(&build_command(Path::new("/bin/true"), &profile, &session, &settings, "go", &[]));
                assert_eq!(a, baseline, "{provider:?} {bad:?}");
            }
            // a usual id still goes through, from the session and from Settings
            let mut session = fresh();
            session.model = Some("openai/gpt-5.5".into());
            assert_eq!(requested_model(*provider, &session, &Settings::default()).as_deref(), Some("openai/gpt-5.5"));
            session.model = Some("--auto".into());
            let mut settings = Settings::default();
            settings.models.insert(provider.as_str().into(), "opus[1m]".into());
            assert_eq!(requested_model(*provider, &session, &settings).as_deref(), Some("opus[1m]"), "falls back to Settings");
        }
    }

    #[test]
    fn read_only_options_per_provider() {
        assert!(Provider::Codex.is_read_only_perm("plan") && Provider::Codex.is_read_only_perm("read-only"));
        assert!(!Provider::Codex.is_read_only_perm("workspace-write"));
        assert!(Provider::Pi.is_read_only_perm("read") && !Provider::Pi.is_read_only_perm("all"));
        assert!(!Provider::Grok.is_read_only_perm("default"));
    }

    /// a removed provider's permission goes; the others stay
    #[test]
    fn removed_provider_permissions_are_dropped() {
        let mut st: Settings = serde_json::from_str(r#"{"permissions":{"kimi":"plan","claude":"plan"}}"#).unwrap();
        st.migrate();
        assert!(!st.permissions.contains_key("kimi"));
        assert_eq!(st.permission(Provider::Claude), "plan");
    }

    /// the VS Code fallback globs by path component (Windows mixed '\' and '/')
    #[test]
    fn vscode_glob_matches_components() {
        let base = std::env::temp_dir().join(format!("rv-glob-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let bin = base.join("openai.chatgpt-1.2.3").join("bin").join("macos-arm64");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("codex"), "").unwrap();
        std::fs::create_dir_all(base.join("other.ext-1").join("bin")).unwrap();
        let hits = glob_paths(&base, &["openai.chatgpt-*", "bin", "*", "codex"]);
        assert_eq!(hits, vec![bin.join("codex")]);
        assert!(glob_paths(&base, &["openai.chatgpt-*", "bin", "*", "claude"]).is_empty());
        let _ = std::fs::remove_dir_all(&base);
    }

    /// PATH search without `where` (its OEM-code-page output mangled
    /// non-ASCII user folders)
    #[test]
    fn path_search_keeps_non_ascii_dirs() {
        let root = std::env::temp_dir().join(format!("rv-path-Gökhan-{}", std::process::id()));
        let (a, b) = (root.join("a"), root.join("b"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(a.join("tool"), "").unwrap(); // extensionless sh shim: skipped
        std::fs::write(b.join("tool.cmd"), "").unwrap();
        std::fs::write(b.join("tool.exe"), "").unwrap();
        let path = std::env::join_paths([a.clone(), b.clone()]).unwrap();
        let exts = [".exe", ".cmd", ".bat", ".com"];
        assert_eq!(search_path("tool", &path, &exts), Some(b.join("tool.exe")));
        assert_eq!(search_path("tool.cmd", &path, &exts), Some(b.join("tool.cmd")));
        assert_eq!(search_path("nope", &path, &exts), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    // ---- custom endpoints (model::Endpoint) -----------------------------

    fn endpoint_profile(provider: Provider, home: &Path) -> Profile {
        let (_, mut p, _) = mcp_fixture(provider, home, None);
        p.id = "ep-test".into();
        p.endpoint = Some(crate::model::Endpoint {
            preset: "zai".into(),
            base_url: "https://api.z.ai/api/anthropic".into(),
            model: Some("glm-5.3".into()),
            fast_model: Some("glm-5.3-flash".into()),
            plan: true,
        });
        p
    }

    fn last_op<'a>(ops: &'a [EnvOp], name: &str) -> Option<&'a EnvOp> {
        ops.iter().rev().find(|o| match o {
            EnvOp::Set(k, _) | EnvOp::Remove(k) => k == name,
        })
    }

    /// An endpoint account's Claude Code gets the gateway variables AFTER the
    /// strips (which remove an inherited ANTHROPIC_BASE_URL for everyone).
    #[test]
    fn an_endpoint_account_sets_the_gateway_variables_after_the_strip() {
        let home = std::env::temp_dir().join("renviel-ep-env");
        let p = endpoint_profile(Provider::Claude, &home);
        let ops = cli_env_ops_with(&p, &Settings::default(), Some("tok-123"));
        let set = |n: &str| match last_op(&ops, n) {
            Some(EnvOp::Set(_, v)) => Some(v.to_string_lossy().into_owned()),
            _ => None,
        };
        assert_eq!(set("ANTHROPIC_BASE_URL").as_deref(), Some("https://api.z.ai/api/anthropic"));
        assert_eq!(set("ANTHROPIC_AUTH_TOKEN").as_deref(), Some("tok-123"));
        assert_eq!(set("ANTHROPIC_MODEL").as_deref(), Some("glm-5.3"));
        assert_eq!(set("ANTHROPIC_DEFAULT_SONNET_MODEL").as_deref(), Some("glm-5.3"));
        assert_eq!(set("ANTHROPIC_DEFAULT_HAIKU_MODEL").as_deref(), Some("glm-5.3-flash"));
        assert_eq!(set("ANTHROPIC_SMALL_FAST_MODEL").as_deref(), Some("glm-5.3-flash"));
        assert_eq!(set("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC").as_deref(), Some("1"));
        // the API key is the one credential that must not ride along
        assert_eq!(last_op(&ops, "ANTHROPIC_API_KEY"), Some(&EnvOp::Remove("ANTHROPIC_API_KEY".into())));
        // the token is nowhere but its variable
        let token_vars: Vec<_> = ops
            .iter()
            .filter_map(|o| match o {
                EnvOp::Set(k, v) if v.to_string_lossy() == "tok-123" => Some(k.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(token_vars, ["ANTHROPIC_AUTH_TOKEN"]);
    }

    /// A subscription login's token must not follow an exported base URL — unless
    /// the person opted in to env-driven API use. Cloud switches and model names
    /// stay: they carry no Anthropic token and enterprise setups need them.
    #[test]
    fn a_vendor_account_never_inherits_a_gateway_unless_api_use_is_allowed() {
        let home = std::env::temp_dir().join("renviel-ep-plain");
        let (_, p, _) = mcp_fixture(Provider::Claude, &home, None);
        let ops = cli_env_ops_with(&p, &Settings::default(), None);
        assert_eq!(last_op(&ops, "ANTHROPIC_BASE_URL"), Some(&EnvOp::Remove("ANTHROPIC_BASE_URL".into())));
        for kept in ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL"] {
            assert_eq!(last_op(&ops, kept), None, "{kept} is the person's own setup");
        }
        let allowed = Settings { allow_api_billing: true, ..Settings::default() };
        let ops = cli_env_ops_with(&p, &allowed, None);
        assert_eq!(last_op(&ops, "ANTHROPIC_BASE_URL"), None, "opted in: env-driven API use passes");
        // Codex: the base URL of its API provider follows the same rule
        let (_, c, _) = mcp_fixture(Provider::Codex, &home, None);
        let ops = cli_env_ops_with(&c, &Settings::default(), None);
        assert_eq!(last_op(&ops, "OPENAI_BASE_URL"), Some(&EnvOp::Remove("OPENAI_BASE_URL".into())));
        let ops = cli_env_ops_with(&c, &allowed, None);
        assert_eq!(last_op(&ops, "OPENAI_BASE_URL"), None);
    }

    /// An endpoint account must not be re-routed by what the shell exports: a
    /// cloud switch would send it to Bedrock, a model name would ask the
    /// endpoint for a model it doesn't have.
    #[test]
    fn an_exported_cloud_switch_or_model_never_reroutes_an_endpoint_account() {
        let home = std::env::temp_dir().join("renviel-ep-reroute");
        let mut p = endpoint_profile(Provider::Claude, &home);
        p.endpoint.as_mut().unwrap().model = None;
        p.endpoint.as_mut().unwrap().fast_model = None;
        let ops = cli_env_ops_with(&p, &Settings::default(), Some("t"));
        for var in [
            "CLAUDE_CODE_USE_BEDROCK",
            "CLAUDE_CODE_USE_VERTEX",
            "CLAUDE_CODE_USE_FOUNDRY",
            "ANTHROPIC_BEDROCK_BASE_URL",
            "ANTHROPIC_MODEL",
            "ANTHROPIC_DEFAULT_SONNET_MODEL",
            "CLAUDE_CODE_SUBAGENT_MODEL",
        ] {
            assert_eq!(last_op(&ops, var), Some(&EnvOp::Remove(var.into())), "{var}");
        }
        // with models set, subagents work on the main one, not the small one
        let p = endpoint_profile(Provider::Claude, &home);
        let ops = cli_env_ops_with(&p, &Settings::default(), Some("t"));
        assert_eq!(last_op(&ops, "CLAUDE_CODE_SUBAGENT_MODEL"), Some(&EnvOp::Set("CLAUDE_CODE_SUBAGENT_MODEL".into(), "glm-5.3".into())));
    }

    #[test]
    fn a_codex_endpoint_is_a_model_provider_whose_key_comes_from_the_environment() {
        let home = std::env::temp_dir().join("renviel-ep-codex");
        let mut p = endpoint_profile(Provider::Codex, &home);
        p.endpoint.as_mut().unwrap().base_url = "https://openrouter.ai/api/v1".into();
        let args = codex_endpoint_args(&p);
        assert_eq!(args.len() % 2, 0);
        assert!(args.chunks(2).all(|c| c[0] == "-c"));
        let flat = args.join(" ");
        assert!(flat.contains("model_provider=\"renviel_endpoint\""));
        assert!(flat.contains("model_providers.renviel_endpoint.base_url=\"https://openrouter.ai/api/v1\""));
        assert!(flat.contains(&format!("model_providers.renviel_endpoint.env_key=\"{ENDPOINT_KEY_ENV}\"")));
        assert!(flat.contains("wire_api=\"responses\""));
        // the token is only ever in the environment
        let ops = cli_env_ops_with(&p, &Settings::default(), Some("tok-xyz"));
        assert_eq!(last_op(&ops, ENDPOINT_KEY_ENV), Some(&EnvOp::Set(ENDPOINT_KEY_ENV.into(), "tok-xyz".into())));
        assert!(!flat.contains("tok-xyz"));
        // not an endpoint account, or another provider: no arguments
        let (_, plain, _) = mcp_fixture(Provider::Codex, &home, None);
        assert!(codex_endpoint_args(&plain).is_empty());
        assert!(codex_endpoint_args(&endpoint_profile(Provider::Claude, &home)).is_empty());
    }

    /// The Settings default model is the vendor's: an endpoint account asks for
    /// its own (or the session's), and a Codex turn carries the provider.
    #[test]
    fn an_endpoint_turn_asks_for_the_endpoints_model() {
        let home = std::env::temp_dir().join("renviel-ep-model");
        let p = endpoint_profile(Provider::Codex, &home);
        let mut settings = Settings::default();
        settings.models.insert("codex".into(), "gpt-5.5".into());
        let mut session = test_session();
        assert_eq!(model_for_profile(&p, &session, &settings).as_deref(), Some("glm-5.3"));
        session.model = Some("glm-5.3-flash".into());
        assert_eq!(model_for_profile(&p, &session, &settings).as_deref(), Some("glm-5.3-flash"));
        session.model = Some("--yolo".into());
        assert_eq!(model_for_profile(&p, &session, &settings).as_deref(), Some("glm-5.3"));
        // a vendor account still follows Settings
        let (_, plain, _) = mcp_fixture(Provider::Codex, &home, None);
        session.model = None;
        assert_eq!(model_for_profile(&plain, &session, &settings).as_deref(), Some("gpt-5.5"));
        let cmd = build_command(Path::new("codex"), &p, &session, &settings, "hi", &[]);
        let args = args_of(&cmd);
        let pos = |needle: &str| args.iter().position(|a| a == needle).unwrap_or_else(|| panic!("{needle} in {args:?}"));
        assert!(pos("exec") < pos("model_provider=\"renviel_endpoint\""));
        assert_eq!(args[pos("-m") + 1], "glm-5.3");
    }

    // ---- an MCP server's screenshot through the real Claude Code ------------
    /// A browser MCP server's screenshot, without a browser: the real CLI,
    /// started through `build_command` with `scripts/fake-mcp-image.py`
    /// configured as the account's only MCP server, a fake model that calls its
    /// `take_screenshot` tool, and every stdout line through `parse_event`: the
    /// call's row ends ok, ONE picture follows, and `agent_images::save` turns it
    /// into a copy whose bytes are the fixture's PNG.
    ///   python3 src-tauri/scripts/fake-anthropic.py 18950 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18950 RENVIEL_CLAUDE_BIN=<claude> \
    ///   sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
    ///   cargo test real_claude_mcp_screenshot_reaches_the_runner -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_mcp_screenshot_reaches_the_runner() {
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("scripts/fake-mcp-image.py");
        let root = std::env::temp_dir().join(format!("renviel-real-mcp-shot-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work, fake_home) = (root.join("profile"), root.join("work"), root.join("home"));
        for d in [&home, &work, &fake_home] {
            std::fs::create_dir_all(d).unwrap();
        }
        let (_, profile, mut settings) = mcp_fixture(Provider::Claude, &home, None);
        settings.mcp_servers = vec![crate::model::McpServer {
            name: "shots".into(),
            command: "python3".into(),
            args: vec![fixture.to_string_lossy().into_owned()],
            env: Default::default(),
            profiles: vec![],
            off: vec![],
        }];
        let mut session = test_session();
        session.workdir = work.clone();
        let mut cmd = build_command(
            Path::new(&bin),
            &profile,
            &session,
            &settings,
            "show it TOOL:[mcp__shots__take_screenshot|{}]",
            &[],
        );
        cmd.env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("HOME", &fake_home)
            .env("CLAUDE_CONFIG_DIR", &home)
            .env("ANTHROPIC_BASE_URL", &base)
            .env("ANTHROPIC_API_KEY", "sk-ant-fake-test")
            .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
            .current_dir(&work)
            .stdin(std::process::Stdio::null());
        let rt = tokio::runtime::Runtime::new().unwrap();
        let out = rt
            .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(90), cmd.output()).await })
            .expect("the turn finished in time")
            .expect("the CLI started");
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(stdout.contains("\"type\":\"result\""), "the turn finished: {stdout}\n{}", String::from_utf8_lossy(&out.stderr));
        let events: Vec<StreamEvent> = stdout.lines().flat_map(|l| parse_event(Provider::Claude, l)).collect();
        let started = events.iter().position(|e| matches!(e, StreamEvent::ToolStart { name, .. } if name == "mcp__shots__take_screenshot"));
        let ended = events.iter().position(|e| matches!(e, StreamEvent::ToolEnd { ok: true, output: Some(o), .. } if o == "Took a screenshot of the viewport."));
        let pictures: Vec<&StreamEvent> = events.iter().filter(|e| matches!(e, StreamEvent::RawImage { .. })).collect();
        println!("tool row {started:?} ended {ended:?}, {} picture(s)", pictures.len());
        assert!(matches!((started, ended), (Some(s), Some(e)) if s < e), "the row starts, then ends with the tool's text only: {events:?}");
        assert_eq!(pictures.len(), 1, "{events:?}");
        let StreamEvent::RawImage { tool_id, source, .. } = pictures[0] else { unreachable!() };
        let Some(StreamEvent::ToolStart { id, .. }) = started.map(|s| &events[s]) else { unreachable!() };
        assert_eq!(tool_id.as_ref(), Some(id), "the picture belongs to the call's row");
        let (copy, mime) = crate::agent_images::save(&root, "s-shot", source).expect("kept");
        assert_eq!(mime, "image/png");
        let bytes = std::fs::read(&copy).unwrap();
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
        // the fixture's PNG is 24x16 (IHDR width / height)
        assert_eq!(u32::from_be_bytes(bytes[16..20].try_into().unwrap()), 24);
        assert_eq!(u32::from_be_bytes(bytes[20..24].try_into().unwrap()), 16);
        let _ = std::fs::remove_dir_all(&root);
    }

    // ---- a real Claude Code through an endpoint ---------------------------
    /// The real CLI, started through `build_command` for an endpoint account:
    /// its requests go to the endpoint's URL signed with the keychain token as
    /// a bearer (no x-api-key), under the endpoint's model name, and an
    /// exported ANTHROPIC_BASE_URL / ANTHROPIC_API_KEY of the parent changes
    /// nothing. Writes one throwaway keychain item (cleared at the end).
    ///   python3 src-tauri/scripts/fake-anthropic.py 18941 <log> &
    ///   RENVIEL_FAKE_ANTHROPIC=http://127.0.0.1:18941 RENVIEL_FAKE_ANTHROPIC_LOG=<log> RENVIEL_CLAUDE_BIN=<claude> \
    ///   sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
    ///   cargo test real_claude_runs_through_an_endpoint -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_runs_through_an_endpoint() {
        let base = std::env::var("RENVIEL_FAKE_ANTHROPIC").expect("RENVIEL_FAKE_ANTHROPIC");
        let log = std::env::var("RENVIEL_FAKE_ANTHROPIC_LOG").expect("RENVIEL_FAKE_ANTHROPIC_LOG");
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").expect("RENVIEL_CLAUDE_BIN");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let root = std::env::temp_dir().join(format!("renviel-real-endpoint-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work) = (root.join("profile"), root.join("work"));
        for d in [&home, &work] {
            std::fs::create_dir_all(d).unwrap();
        }
        let mut profile = endpoint_profile(Provider::Claude, &home);
        profile.id = format!("ep-real-{}", std::process::id());
        profile.endpoint.as_mut().unwrap().base_url = format!("{base}/");
        let ep = profile.endpoint.as_mut().unwrap();
        ep.base_url = ep.base_url.trim_end_matches('/').to_string();
        crate::store::set_provider_key(&profile.id, "endpoint-token-for-test").unwrap();
        let mut session = test_session();
        session.workdir = work.clone();
        let settings = Settings::default();
        // a test started from inside Claude Code inherits that session's
        // CLAUDE_* / ANTHROPIC_*: a clean parent first, then the two a user
        // might export — which must not matter to an endpoint account
        for (k, _) in std::env::vars() {
            if k.starts_with("CLAUDE") || k.starts_with("ANTHROPIC") {
                std::env::remove_var(k);
            }
        }
        std::env::set_var("ANTHROPIC_BASE_URL", "http://127.0.0.1:9/never");
        std::env::set_var("ANTHROPIC_API_KEY", "sk-ant-parent-key");
        let mut cmd = build_command(Path::new(&bin), &profile, &session, &settings, "say hello", &[]);
        cmd.stdin(std::process::Stdio::null());
        let out = rt
            .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(90), cmd.output()).await })
            .expect("the turn finished in time")
            .expect("the CLI started");
        crate::store::clear_provider_key(&profile.id);
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(stdout.contains("\"type\":\"result\""), "the turn finished: {stdout}\n{}", String::from_utf8_lossy(&out.stderr));
        let text = std::fs::read_to_string(&log).expect("the fake server's log");
        let mut seen = 0;
        for line in text.lines().filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok()) {
            if line["route"] != "/v1/messages" {
                continue;
            }
            seen += 1;
            let auth = line["headers"]["authorization"].as_str().unwrap_or("");
            assert_eq!(auth, "Bearer endpoint-token-for-test", "{line}");
            assert!(line["headers"].get("x-api-key").is_none(), "no API key rides along: {line}");
            assert!(
                matches!(line["model"].as_str(), Some("glm-5.3") | Some("glm-5.3-flash")),
                "the endpoint's model names: {line}"
            );
        }
        assert!(seen > 0, "the turn reached the endpoint: {text}");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The real Codex through an endpoint account: no auth.json, no config.toml —
    /// the `-c` model provider alone sends the turn to the endpoint's URL with
    /// the keychain token as its bearer and the endpoint's model name.
    ///   python3 src-tauri/scripts/fake-responses.py 18942 - <log> &
    ///   RENVIEL_FAKE_RESPONSES=http://127.0.0.1:18942/v1 RENVIEL_FAKE_RESPONSES_LOG=<log> RENVIEL_CODEX_BIN=<codex> \
    ///   cargo test real_codex_runs_through_an_endpoint -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_codex_runs_through_an_endpoint() {
        let base = std::env::var("RENVIEL_FAKE_RESPONSES").expect("RENVIEL_FAKE_RESPONSES");
        let log = std::env::var("RENVIEL_FAKE_RESPONSES_LOG").expect("RENVIEL_FAKE_RESPONSES_LOG");
        let bin = std::env::var("RENVIEL_CODEX_BIN").expect("RENVIEL_CODEX_BIN");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let root = std::env::temp_dir().join(format!("renviel-real-codex-endpoint-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work) = (root.join("profile"), root.join("work"));
        for d in [&home, &work] {
            std::fs::create_dir_all(d).unwrap();
        }
        let mut profile = endpoint_profile(Provider::Codex, &home);
        profile.id = format!("ep-real-codex-{}", std::process::id());
        {
            let ep = profile.endpoint.as_mut().unwrap();
            ep.base_url = base.trim_end_matches('/').to_string();
            ep.model = Some("glm-codex-test".into());
        }
        crate::store::set_provider_key(&profile.id, "codex-endpoint-token").unwrap();
        // a clean parent, then an exported base URL and key that must not matter
        for (k, _) in std::env::vars() {
            if k.starts_with("CODEX") || k.starts_with("OPENAI") {
                std::env::remove_var(k);
            }
        }
        std::env::set_var("OPENAI_BASE_URL", "http://127.0.0.1:9/never");
        std::env::set_var("OPENAI_API_KEY", "sk-parent-key");
        let mut session = test_session();
        session.workdir = work.clone();
        let mut settings = Settings::default();
        settings.permissions.insert("codex".into(), "plan".into());
        let mut cmd = build_command(Path::new(&bin), &profile, &session, &settings, "say hello", &[]);
        cmd.stdin(std::process::Stdio::null());
        let out = rt
            .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(90), cmd.output()).await })
            .expect("the turn finished in time")
            .expect("the CLI started");
        crate::store::clear_provider_key(&profile.id);
        let stdout = String::from_utf8_lossy(&out.stdout);
        let text = std::fs::read_to_string(&log).unwrap_or_default();
        assert!(!text.is_empty(), "the turn reached the endpoint\nstdout: {stdout}\nstderr: {}", String::from_utf8_lossy(&out.stderr));
        for line in text.lines().filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok()) {
            assert_eq!(line["auth"], "Bearer codex-endpoint-token", "{line}");
            assert_eq!(line["model"], "glm-codex-test", "{line}");
            assert!(line["path"].as_str().unwrap_or("").ends_with("/responses"), "{line}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// ONE small turn of the real Claude Code through a REAL endpoint, with a
    /// token the person keeps in their own environment (never in this file or
    /// a chat). It spends a few cents. The token is read from
    /// RENVIEL_TEST_ENDPOINT_TOKEN, put in a throwaway keychain item for the
    /// turn and cleared; nothing prints it.
    ///   read -rs RENVIEL_TEST_ENDPOINT_TOKEN && export RENVIEL_TEST_ENDPOINT_TOKEN
    ///   # optional: RENVIEL_TEST_ENDPOINT_URL (default https://openrouter.ai/api),
    ///   #           RENVIEL_TEST_ENDPOINT_MODEL (default ~anthropic/claude-haiku-latest),
    ///   #           RENVIEL_CLAUDE_BIN (default ~/.local/bin/claude)
    ///   cargo test real_claude_through_a_real_endpoint -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_through_a_real_endpoint() {
        let token = std::env::var("RENVIEL_TEST_ENDPOINT_TOKEN").expect("RENVIEL_TEST_ENDPOINT_TOKEN");
        let url = std::env::var("RENVIEL_TEST_ENDPOINT_URL").unwrap_or_else(|_| "https://openrouter.ai/api".into());
        let model = std::env::var("RENVIEL_TEST_ENDPOINT_MODEL").unwrap_or_else(|_| "~anthropic/claude-haiku-latest".into());
        let bin = std::env::var("RENVIEL_CLAUDE_BIN").unwrap_or_else(|_| {
            format!("{}/.local/bin/claude", std::env::var("HOME").unwrap_or_default())
        });
        assert!(crate::endpoint::valid_token(&token), "the token must be one printable line");
        let url = crate::endpoint::parse_url(&url).expect("a valid endpoint address");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let root = std::env::temp_dir().join(format!("renviel-real-gateway-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work) = (root.join("profile"), root.join("work"));
        for d in [&home, &work] {
            std::fs::create_dir_all(d).unwrap();
        }
        let mut profile = endpoint_profile(Provider::Claude, &home);
        profile.id = format!("ep-real-gateway-{}", std::process::id());
        {
            let ep = profile.endpoint.as_mut().unwrap();
            ep.preset = "custom".into();
            ep.base_url = url.clone();
            ep.model = Some(model.clone());
            ep.fast_model = Some(model.clone());
            ep.plan = false;
        }
        crate::store::set_provider_key(&profile.id, &token).unwrap();
        // a clean parent: a test started from inside Claude Code inherits that session's
        for (k, _) in std::env::vars() {
            if k.starts_with("CLAUDE") || k.starts_with("ANTHROPIC") {
                std::env::remove_var(k);
            }
        }
        let mut session = test_session();
        session.workdir = work.clone();
        let mut settings = Settings::default();
        settings.permissions.insert("claude".into(), "plan".into());
        let mut cmd = build_command(Path::new(&bin), &profile, &session, &settings, "Reply with exactly the word: pong", &[]);
        cmd.stdin(std::process::Stdio::null());
        let started = std::time::Instant::now();
        let out = rt
            .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(180), cmd.output()).await })
            .expect("the turn finished in time")
            .expect("the CLI started");
        crate::store::clear_provider_key(&profile.id);
        let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
        let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
        let result = stdout
            .lines()
            .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
            .find(|v| v["type"] == "result");
        println!("endpoint {url}  model {model}  took {:?}", started.elapsed());
        let result = result.unwrap_or_else(|| panic!("no result line\nstdout: {}\nstderr: {}", clip(&stdout), clip(&stderr)));
        println!("is_error={}  usage={}", result["is_error"], result["usage"]);
        println!("reply: {}", clip(result["result"].as_str().unwrap_or("")));
        assert_eq!(result["is_error"], false, "the endpoint answered with an error: {}", clip(&result.to_string()));
        assert!(
            result["result"].as_str().unwrap_or("").to_lowercase().contains("pong"),
            "an answer that says pong: {}",
            clip(&result.to_string())
        );
        let _ = std::fs::remove_dir_all(&root);

        fn clip(s: &str) -> String {
            s.chars().take(600).collect()
        }
    }

}

#[cfg(test)]
mod rollout_find {
    /// Newest folder first, the first hit, remembered
    #[test]
    fn finds_the_rollout_newest_first() {
        let root = std::env::temp_dir().join(format!("rv-rollout-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for (d, f) in [("2025/12/31", "rollout-a-t1.jsonl"), ("2026/01/02", "rollout-b-t2.jsonl"), ("2026/11/26", "rollout-c-t3.jsonl"), ("2026/11/26", "other.txt")] {
            std::fs::create_dir_all(root.join(d)).unwrap();
            std::fs::write(root.join(d).join(f), "{}").unwrap();
        }
        assert_eq!(super::find_rollout(&root, "t1.jsonl", 3), Some(root.join("2025/12/31/rollout-a-t1.jsonl")));
        assert_eq!(super::find_rollout(&root, "t3.jsonl", 3), Some(root.join("2026/11/26/rollout-c-t3.jsonl")));
        assert_eq!(super::find_rollout(&root, "nope.jsonl", 3), None);
        // too deep for depth 1
        assert_eq!(super::find_rollout(&root, "t2.jsonl", 1), None);
        // remembered; a moved-away file is looked for again
        std::fs::remove_file(root.join("2025/12/31/rollout-a-t1.jsonl")).unwrap();
        assert_eq!(super::find_rollout(&root, "t1.jsonl", 3), None);
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod rollout_bench {
    /// How long a miss takes over the person's own Codex sessions
    #[test]
    #[ignore]
    fn bench_find_rollout() {
        let dir = dirs::home_dir().unwrap().join(".codex/sessions");
        let t = std::time::Instant::now();
        let r = super::find_rollout(&dir, "no-such-thread.jsonl", 3);
        println!("find_rollout miss over {}: {:?} ({r:?})", dir.display(), t.elapsed());
    }
}
