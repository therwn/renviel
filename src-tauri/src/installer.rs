//! One-click CLI install ("Install" wherever a provider CLI is missing).
//!
//! Each provider's documented install method, run without a terminal:
//! - claude, grok: the vendor's native installer script (bash
//!   on macOS, PowerShell on Windows; no Node). They land in their own dirs
//!   (~/.local/bin, ~/.grok/bin), which
//!   `engine::which` checks directly — the PATH edits they make only reach
//!   new processes (Windows: `refresh_path` re-reads it after an install into
//!   the PATH children get, `engine::child_path`).
//! - npm-distributed CLIs: `npm install -g --prefix ~/.renviel/cli <pkg>` —
//!   an app-owned prefix, so no admin rights / EACCES on a system Node, and
//!   `engine::app_cli_bin` finds the result.
//! - antigravity: one pinned version, downloaded and checked against its hash.
//!
//! Node.js: the system's is used when it satisfies the package's
//! `engines.node`. Otherwise (none, or too old) the official LTS build from nodejs.org is
//! downloaded, checked against SHASUMS256.txt and extracted INTO the prefix:
//! an npm global prefix has the same layout as a Node distribution, so npm's
//! Windows shims pick it up as `%dp0%\node.exe`, and `use_private_node` puts
//! it first on PATH for `#!/usr/bin/env node` scripts (at launch the process
//! environment, afterwards `engine::child_path`). No winget / Homebrew /
//! admin prompt involved.
//!
//! Progress streams to the UI as `cli-install` events: a `stage` (`waiting`
//! behind another provider's install, with `after` = its provider; `start` =
//! preparing; `script` = the vendor's
//! installer, `node`, `package`), the output's `line`s, and `progress {done,
//! total}` in bytes where it can be measured: the Node.js download, and the
//! npm package's download (npm runs with a cache folder of its own, whose size
//! is read every 400 ms against the tarballs' sizes from the registry; `total`
//! 0 = not known). A vendor script's own download can't be seen.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::engine;
use crate::model::Provider;

/// the app-owned npm prefix
pub fn cli_prefix() -> PathBuf {
    crate::store::app_dir().join("cli")
}

pub fn npm_package(p: Provider) -> Option<&'static str> {
    match p {
        Provider::Codex => Some("@openai/codex"),
        Provider::OpenCode => Some("opencode-ai"),
        // Pi (pi.dev): the package moved from @mariozechner/pi-coding-agent, which now
        // points here ("please use @earendil-works/pi-coding-agent")
        Provider::Pi => Some("@earendil-works/pi-coding-agent"),
        Provider::Copilot => Some("@github/copilot"),
        _ => None,
    }
}

/// What npm is asked for: the newest version, for OpenCode the newest 1.x
/// (2.x is another package today; this keeps it so for Renviel's copies).
pub fn npm_spec(pkg: &str) -> String {
    format!("{pkg}@{}", if pkg == "opencode-ai" { "1" } else { "latest" })
}

/// Own install scripts a package can't work without. npm 11.19 only warns
/// about scripts outside `allow-scripts`, npm 12 skips them: opencode-ai's
/// postinstall puts the platform binary in place of a stub that just says
/// "postinstall was not run". Older npm ignores the unknown option with a warning.
fn allow_scripts(p: Provider) -> Option<&'static str> {
    match p {
        Provider::OpenCode => Some("--allow-scripts=opencode-ai"),
        _ => None,
    }
}

/// vendor installer one-liner (as each vendor documents it) — per OS. Grok
/// Build's is the one of its current line, 2.x (since 2026-12-25; the address
/// without `unified` still installs 1.x).
pub fn native_script(p: Provider) -> Option<&'static str> {
    #[cfg(target_os = "windows")]
    {
        match p {
            Provider::Claude => Some("irm https://claude.ai/install.ps1 | iex"),
            Provider::Grok => Some("irm https://x.ai/cli/unified/install.ps1 | iex"),
            _ => None,
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        match p {
            Provider::Claude => Some("curl -fsSL https://claude.ai/install.sh | bash"),
            Provider::Grok => Some("curl -fsSL https://x.ai/cli/unified/install.sh | bash"),
            _ => None,
        }
    }
}

/// whether `install` has an automatic method for `p` (else the UI links the
/// install guide)
pub fn can_install(p: Provider) -> bool {
    native_script(p).is_some() || npm_package(p).is_some() || (p == Provider::Antigravity && antigravity_asset().is_some())
}

/// One build of Google's Antigravity ACP agent (`agy-acp-server`) for this
/// computer: the archive the ACP registry lists for it (registry
/// `antigravity-acp/agent.json`, its version and hashes) and the two programs
/// inside it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AgAsset {
    pub version: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub archive_bytes: u64,
    pub exe: &'static str,
    pub exe_bytes: u64,
    pub harness: &'static str,
    pub harness_bytes: u64,
}

/// The pinned agent version: a new one comes with a Renviel release (the pin
/// and the four hashes change together, read from the registry's agent.json).
pub const ANTIGRAVITY_VERSION: &str = "1.5.2";

/// Versions earlier releases pinned, newest first. A copy of one keeps running
/// after an update of Renviel until the pinned one is downloaded
/// (`cli_updates::Method::Pinned`), which removes it.
const ANTIGRAVITY_EARLIER: &[&str] = &["1.4.5"];

/// The `run-workflow` skill the pinned agent can write into a workspace
/// (`skills/system/run-workflow/SKILL.md`), as (agent version, SHA-256 of the
/// file with LF line ends). Folder trust ignores exactly that file and nothing
/// else (folder_trust.rs `is_agent_skill`). 10,315 bytes, the same in 1.4.5
/// and 1.5.2 (2026-12-28); undocumented, may change. Bump it with the pin: a
/// test fails while the version here isn't `ANTIGRAVITY_VERSION`.
pub const ANTIGRAVITY_RUN_WORKFLOW_SKILL: (&str, &str) =
    ("1.5.2", "4a524107cb6173d75a54c2a7de3addeb413d7bdb868c8279682ded74672beb1e");

const AG_ASSETS: &[(&str, &str, AgAsset)] = &[
    (
        "macos",
        "aarch64",
        AgAsset {
            version: ANTIGRAVITY_VERSION,
            url: "https://dl.google.com/agy-extensions/releases/macos/agy-acp-server-1.5.2-darwin-arm64.zip",
            sha256: "123a16d5c40a8ac99e20f01a62b68dd860fd96b1c528dfb8eaa37ca8733d4845",
            archive_bytes: 100_309_778,
            exe: "agy_acp_server.par",
            exe_bytes: 179_921_328,
            harness: "localharness_external",
            harness_bytes: 129_208_672,
        },
    ),
    (
        "macos",
        "x86_64",
        AgAsset {
            version: ANTIGRAVITY_VERSION,
            url: "https://dl.google.com/agy-extensions/releases/macos/agy-acp-server-1.5.2-darwin-x86_64.zip",
            sha256: "92addb5580577b5356d35484d72d1a113d9c5312ad766bcb304983aa8e3fbb06",
            archive_bytes: 106_351_992,
            exe: "agy_acp_server.par",
            exe_bytes: 184_312_784,
            harness: "localharness_external",
            harness_bytes: 134_350_320,
        },
    ),
    (
        "windows",
        "x86_64",
        AgAsset {
            version: ANTIGRAVITY_VERSION,
            url: "https://dl.google.com/agy-extensions/releases/windows/agy-acp-server-1.5.2-windows-x86_64.zip",
            sha256: "5cbadd4f4df698572473d8890fc26ec2dc1724501f06e3a963941daec2bd21d6",
            archive_bytes: 105_407_645,
            exe: "agy_acp_server.exe",
            exe_bytes: 58_368_800,
            harness: "localharness_external.exe",
            harness_bytes: 155_357_336,
        },
    ),
    (
        "windows",
        "aarch64",
        AgAsset {
            version: ANTIGRAVITY_VERSION,
            url: "https://dl.google.com/agy-extensions/releases/windows/agy-acp-server-1.5.2-windows-arm64.zip",
            sha256: "8a4b2ea8df2ffefae33309348752e9119d21a6d36090c0eb48631c2e8f5781ab",
            archive_bytes: 108_049_351,
            exe: "agy_acp_server.exe",
            exe_bytes: 65_130_848,
            harness: "localharness_external.exe",
            harness_bytes: 146_707_096,
        },
    ),
];

/// The agent build for (os, arch), as `std::env::consts` name them.
pub fn antigravity_asset_for(os: &str, arch: &str) -> Option<&'static AgAsset> {
    AG_ASSETS.iter().find(|(o, a, _)| *o == os && *a == arch).map(|(_, _, x)| x)
}

/// The agent build for this computer (None: Google ships none for it).
pub fn antigravity_asset() -> Option<&'static AgAsset> {
    antigravity_asset_for(std::env::consts::OS, std::env::consts::ARCH)
}

/// Where the agent's versions live, one folder each.
pub fn antigravity_root(prefix: &Path) -> PathBuf {
    prefix.join("antigravity-acp")
}

/// Where the pinned agent lives: `~/.renviel/cli/antigravity-acp/<version>`.
pub fn antigravity_dir() -> PathBuf {
    antigravity_root(&cli_prefix()).join(ANTIGRAVITY_VERSION)
}

/// The installed agent, when both of its programs are there: the pinned
/// version, else one an earlier Renviel installed.
pub fn antigravity_server() -> Option<PathBuf> {
    antigravity_server_in(&antigravity_root(&cli_prefix()), antigravity_asset()?)
}

fn antigravity_server_in(root: &Path, a: &AgAsset) -> Option<PathBuf> {
    std::iter::once(&ANTIGRAVITY_VERSION).chain(ANTIGRAVITY_EARLIER).find_map(|v| {
        let dir = root.join(v);
        let exe = dir.join(a.exe);
        (exe.is_file() && dir.join(a.harness).is_file()).then_some(exe)
    })
}

/// The harness the agent runs its sessions in, beside `exe` (a person's own
/// `bins` entry pointing at another copy brings its own).
pub fn antigravity_harness(exe: &Path) -> Option<PathBuf> {
    let name = if cfg!(target_os = "windows") { "localharness_external.exe" } else { "localharness_external" };
    let h = exe.parent()?.join(name);
    h.is_file().then_some(h)
}

/// Copies `reader` into `out`, checking its SHA-256 and length on the way.
/// A mismatch removes what was written and refuses: nothing that isn't the
/// pinned archive is ever unpacked.
pub fn save_checked(reader: &mut dyn Read, out: &Path, want_sha256: &str, want_len: u64, progress: &dyn Fn(u64, u64)) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    let res = (|| {
        let mut file = std::fs::File::create(out).map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        let mut buf = vec![0u8; 64 * 1024];
        let mut done = 0u64;
        let mut shown = Instant::now();
        progress(0, want_len);
        loop {
            let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            done += n as u64;
            // a server sending more than the pinned size is not this archive
            if done > want_len {
                return Err("the download is larger than the pinned archive".to_string());
            }
            hasher.update(&buf[..n]);
            file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            if shown.elapsed() >= Duration::from_millis(250) {
                shown = Instant::now();
                progress(done, want_len);
            }
        }
        progress(done, want_len);
        file.sync_all().map_err(|e| e.to_string())?;
        let got: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if done != want_len || got != want_sha256.to_ascii_lowercase() {
            return Err("checksum mismatch: the download is not the pinned archive".to_string());
        }
        Ok(())
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(out);
    }
    res
}

/// Downloads the pinned agent from dl.google.com, checks it against the pinned
/// SHA-256 (and size), unpacks it beside the file in a staging folder, checks
/// both programs' sizes and moves the folder into place. Refuses on any
/// mismatch; nothing half-done is left behind.
fn install_antigravity(app: &AppHandle) -> Result<(), String> {
    let a = antigravity_asset().ok_or("manual")?;
    let p = Provider::Antigravity;
    emit(app, p, json!({ "stage": "package", "package": format!("agy-acp-server {}", a.version) }));
    let tmp = crate::store::app_dir().join("tmp");
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let run = uuid::Uuid::new_v4().simple().to_string();
    let archive = tmp.join(format!("{run}-agy-acp-server.zip"));
    let staging = cli_prefix().join("antigravity-acp").join(format!("staging-{run}"));
    struct Cleanup<'a>(&'a Path, &'a Path);
    impl Drop for Cleanup<'_> {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(self.0);
            let _ = std::fs::remove_dir_all(self.1);
        }
    }
    let _cleanup = Cleanup(&archive, &staging);
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_global(Some(Duration::from_secs(1800)))
        .build()
        .into();
    let resp = agent.get(a.url).call().map_err(|e| e.to_string())?;
    let mut reader = resp.into_body().into_reader();
    save_checked(&mut reader, &archive, a.sha256, a.archive_bytes, &|done, total| emit_progress(app, p, done, total))?;
    std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
    extract(&archive, &staging)?;
    for (name, bytes) in [(a.exe, a.exe_bytes), (a.harness, a.harness_bytes)] {
        let f = staging.join(name);
        let len = std::fs::symlink_metadata(&f).ok().filter(|m| m.is_file()).map(|m| m.len());
        if len != Some(bytes) {
            return Err(format!("{name} in the archive is not the pinned file"));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
        }
    }
    let dir = antigravity_dir();
    // (staging sits beside it: the rename stays on one volume)
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    std::fs::create_dir_all(dir.parent().ok_or("no parent")?).map_err(|e| e.to_string())?;
    std::fs::rename(&staging, &dir).map_err(|e| e.to_string())?;
    if antigravity_server().is_none_or(|exe| !exe.starts_with(&dir)) {
        return Err("the Antigravity agent was not installed".into());
    }
    // the earlier versions, about 300 MB each (nothing runs them now: an
    // update waits for that)
    for v in ANTIGRAVITY_EARLIER {
        let _ = std::fs::remove_dir_all(antigravity_root(&cli_prefix()).join(v));
    }
    Ok(())
}

/// Windows PowerShell 5.1, with its own modules. A Renviel started from
/// PowerShell 7 inherits that one's `PSModulePath`: 5.1 then finds the wrong
/// `Microsoft.PowerShell.Utility`, has no `Get-FileHash`, and Claude Code's
/// installer (which checks its download with it) failed. Without the variable
/// 5.1 works out its own.
#[cfg(target_os = "windows")]
fn windows_powershell() -> Command {
    let mut c = Command::new("powershell");
    c.env_remove("PSModulePath");
    c
}

/// Windows installers add their dir to the User PATH in the registry; this
/// process captured PATH at launch — append what's new to the PATH children
/// get (`engine::child_path`; never the process environment: see there)
#[cfg(target_os = "windows")]
fn refresh_path() {
    let mut c = windows_powershell();
    c.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Environment]::GetEnvironmentVariable('Path','User'); [Environment]::GetEnvironmentVariable('Path','Machine')",
    ]);
    engine::no_console_window_std(&mut c);
    let Ok(out) = c.output() else { return };
    let cur = engine::child_path();
    let mut dirs: Vec<PathBuf> = std::env::split_paths(&cur).collect();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        for d in line.split(';').map(str::trim).filter(|d| !d.is_empty()) {
            let d = PathBuf::from(d);
            if !dirs.iter().any(|x| x.as_os_str().eq_ignore_ascii_case(d.as_os_str())) {
                dirs.push(d);
            }
        }
    }
    if let Ok(joined) = std::env::join_paths(dirs) {
        engine::set_child_path(joined);
    }
}

fn emit(app: &AppHandle, p: Provider, v: serde_json::Value) {
    let mut v = v;
    v["provider"] = json!(p.as_str());
    if let Some((_, auto)) = UPDATING.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(x, _)| *x == p) {
        v["update"] = json!(true);
        v["auto"] = json!(*auto);
    }
    let _ = app.emit("cli-install", v);
}

/// bytes downloaded so far against the expected size (0 = not known)
fn emit_progress(app: &AppHandle, p: Provider, done: u64, total: u64) {
    emit(app, p, json!({ "progress": { "done": done, "total": total } }));
}

/// the bytes of every regular file under `dir` (links are not followed)
fn dir_bytes(dir: &Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
    rd.flatten()
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => dir_bytes(&e.path()),
            Ok(t) if t.is_file() => e.metadata().map(|m| m.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

/// the os / cpu words npm's platform packages carry in their names
fn platform_words() -> (&'static str, &'static str) {
    let os = if cfg!(target_os = "windows") { "win32" } else { "darwin" };
    let arch = if std::env::consts::ARCH == "aarch64" { "arm64" } else { "x64" };
    (os, arch)
}

/// an optional dependency built for this machine: its name carries the os and
/// the cpu as separate words, and no variant word (`opencode-darwin-x64` yes,
/// `…-x64-baseline`, `…-linux-x64-musl` no)
pub fn for_this_platform(name: &str, os: &str, arch: &str) -> bool {
    let words: Vec<&str> = name.rsplit('/').next().unwrap_or(name).split(['-', '_', '.']).collect();
    let os_hit = words.iter().any(|w| *w == os || (os == "win32" && *w == "windows"));
    os_hit && words.contains(&arch) && !words.iter().any(|w| matches!(*w, "baseline" | "musl" | "profile"))
}

/// `npm:@openai/codex@0.164.0-darwin-arm64` → (`@openai/codex`, `0.164.0-darwin-arm64`);
/// a plain spec keeps the dependency's own name
pub fn dep_target(name: &str, spec: &str) -> (String, String) {
    if let Some(alias) = spec.strip_prefix("npm:") {
        if let Some((n, v)) = alias.rsplit_once('@').filter(|(n, _)| !n.is_empty()) {
            return (n.to_string(), v.to_string());
        }
        return (alias.to_string(), "latest".into());
    }
    (name.to_string(), spec.to_string())
}

fn registry_doc(name: &str, version: &str) -> Option<Value> {
    let url = format!("https://registry.npmjs.org/{}/{}", name.replace('/', "%2F"), version);
    engine::http().get(&url).call().ok()?.body_mut().read_json().ok()
}

/// What installing `pkg` downloads: the latest tarball plus those of its
/// optional dependencies built for this machine (where the CLIs keep their
/// native binary — codex's is ~100 MB). Plain dependencies are left out, so
/// the sum can be short; 0 when the registry doesn't answer.
fn expected_download(pkg: &str) -> u64 {
    let Some(doc) = registry_doc(pkg, "latest") else { return 0 };
    let (os, arch) = platform_words();
    let mut tarballs: Vec<String> = doc.pointer("/dist/tarball").and_then(Value::as_str).map(String::from).into_iter().collect();
    if let Some(opt) = doc.get("optionalDependencies").and_then(Value::as_object) {
        for (name, spec) in opt {
            let Some(spec) = spec.as_str() else { continue };
            if !for_this_platform(name, os, arch) && !for_this_platform(spec, os, arch) {
                continue;
            }
            let (n, v) = dep_target(name, spec);
            if let Some(t) = registry_doc(&n, &v).and_then(|d| d.pointer("/dist/tarball").and_then(Value::as_str).map(String::from)) {
                tarballs.push(t);
            }
        }
    }
    // the registry's HEAD answers carry no length: a one-byte range does, in
    // `Content-Range: bytes 0-0/<size>`
    tarballs
        .iter()
        .filter_map(|t| {
            let r = engine::http().get(t).header("Range", "bytes=0-0").call().ok()?;
            range_total(r.headers().get("content-range")?.to_str().ok()?)
        })
        .sum()
}

/// `bytes 0-0/140709294` → 140709294
pub fn range_total(v: &str) -> Option<u64> {
    v.rsplit_once('/')?.1.trim().parse().ok()
}

/// Reports the download npm makes into `cache` until `stop` is set.
fn watch_download(app: AppHandle, p: Provider, pkg: &'static str, cache: PathBuf, stop: Arc<AtomicBool>) -> std::thread::JoinHandle<()> {
    // the size is asked of the registry beside the polling: a slow answer
    // mustn't hold the first readings back
    let total = Arc::new(std::sync::atomic::AtomicU64::new(0));
    {
        let total = total.clone();
        std::thread::spawn(move || total.store(expected_download(pkg), Ordering::Relaxed));
    }
    std::thread::spawn(move || {
        let mut last = (u64::MAX, u64::MAX);
        while !stop.load(Ordering::Relaxed) {
            let now = (dir_bytes(&cache), total.load(Ordering::Relaxed));
            if now != last {
                emit_progress(&app, p, now.0, now.1);
                last = now;
            }
            std::thread::sleep(Duration::from_millis(400));
        }
    })
}

/// how long one install or update command may run (a CLI's download can be large)
const RUN_CAP: Duration = Duration::from_secs(30 * 60);

/// Run `cmd`, streaming each output line to the UI. Err carries the tail.
fn run_streamed(app: &AppHandle, p: Provider, cmd: Command) -> Result<(), String> {
    run_streamed_tail(app, p, cmd).map(|_| ())
}

/// Whether a line is Windows PowerShell saying where an error happened, under
/// the line that says what it was (`At line:1 char:41`, the command quoted, a
/// row of `~`, `+ CategoryInfo …` and its wrapped end): kept, those five push
/// the reason out of the few lines shown. `above` = the last line kept.
fn powershell_position(line: &str, above: Option<&str>) -> bool {
    let place = line.strip_prefix("At line:").is_some_and(|r| r.contains(" char:"));
    let marks = line.chars().filter(|c| *c == '~').count() > 3 && line.chars().all(|c| matches!(c, '~' | '+' | ' '));
    // (`+ …` alone could be an installer's own list: npm's "+ package@1.2.3")
    let under = above.is_some() && line.starts_with("+ ") && ["CategoryInfo ", "FullyQualifiedErrorId ", "... ", "$ProgressPreference"].iter().any(|k| line[2..].starts_with(k));
    place || marks || under
}

/// `run_streamed`, handing back the last lines of a run that ended well too
fn run_streamed_tail(app: &AppHandle, p: Provider, mut cmd: Command) -> Result<String, String> {
    engine::no_console_window_std(&mut cmd);
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // its own process group, so a timeout reaches what it started too (the
    // inner bash and curl of `curl … | bash`, npm's workers), not only itself
    #[cfg(not(target_os = "windows"))]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    for s in [
        child.stdout.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>),
        child.stderr.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>),
    ]
    .into_iter()
    .flatten()
    {
        let tx = tx.clone();
        std::thread::spawn(move || {
            // an installer printing in a Windows code page must not end the
            // reading: it would fail on its next write (lossy_lines.rs)
            for line in crate::lossy_lines::lines(s) {
                let _ = tx.send(line);
            }
        });
    }
    drop(tx);
    let mut tail: Vec<String> = Vec::new();
    // an installer or update command that never ends (a prompt nobody sees, a
    // stalled download) mustn't hold the one-at-a-time line forever
    let deadline = Instant::now() + RUN_CAP;
    // once the command itself has exited, its output gets a short grace; a
    // helper it left running with the pipes open (a daemon) mustn't hold the
    // provider busy until the cap
    let mut exited: Option<(std::process::ExitStatus, Instant)> = None;
    loop {
        if exited.is_none() {
            if let Ok(Some(st)) = child.try_wait() {
                exited = Some((st, Instant::now() + Duration::from_millis(1500)));
            }
        }
        let until = match exited {
            Some((_, grace)) => grace.min(deadline),
            None => deadline.min(Instant::now() + Duration::from_millis(250)),
        };
        let line = match rx.recv_timeout(until.saturating_duration_since(Instant::now())) {
            Ok(line) => line,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if let Some((st, grace)) = exited {
                    if Instant::now() >= grace {
                        // the leftovers go with the group (the command is reaped)
                        #[cfg(not(target_os = "windows"))]
                        crate::kill_tree_hard(child.id());
                        return if st.success() { Ok(tail.join("\n")) } else { Err(tail.join("\n")) };
                    }
                    continue;
                }
                if Instant::now() < deadline {
                    continue;
                }
                crate::kill_tree_hard(child.id());
                let _ = child.kill();
                let _ = child.wait();
                tail.push("timed out".into());
                return Err(tail.join("\n"));
            }
        };
        let l = line.trim().to_string();
        if l.is_empty() {
            continue;
        }
        emit(app, p, json!({ "line": l }));
        if powershell_position(&l, tail.last().map(String::as_str)) {
            continue;
        }
        tail.push(l);
        if tail.len() > 6 {
            tail.remove(0);
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if status.success() {
        Ok(tail.join("\n"))
    } else {
        Err(tail.join("\n"))
    }
}

// ---------- Node.js versions ----------

pub type Ver = (u64, u64, u64);

/// "v22.14.0" / "22.19" / "22" → (22, 14, 0)
pub fn parse_ver(s: &str) -> Option<Ver> {
    let s = s.trim().trim_start_matches(['v', 'V']);
    let mut it = s.split(['.', '-', '+']).map(|n| n.parse::<u64>());
    let major = it.next()?.ok()?;
    let minor = it.next().and_then(Result::ok).unwrap_or(0);
    let patch = it.next().and_then(Result::ok).unwrap_or(0);
    Some((major, minor, patch))
}

/// Lowest Node version an `engines.node` range admits: the first version in
/// each `||` alternative (`>=22.19.0`, `^20.17 || >=22.9`, `>=20`). Upper
/// bounds are ignored — CLIs don't cap Node. None = unparseable (don't block).
fn min_node(range: &str) -> Option<Ver> {
    range
        .split("||")
        .filter_map(|alt| {
            alt.split_whitespace()
                .find(|t| t.chars().any(|c| c.is_ascii_digit()))
                .and_then(|t| parse_ver(t.trim_start_matches(['>', '<', '=', '^', '~'])))
        })
        .min()
}

pub fn fmt_ver(v: Ver) -> String {
    format!("{}.{}.{}", v.0, v.1, v.2)
}

/// `node --version`, cached per binary (path + mtime)
#[allow(clippy::type_complexity)]
fn node_version(node: &Path) -> Option<Ver> {
    // a failed read is remembered too (per binary and mtime): it ran again on
    // every check, under the store lock for some callers
    static CACHE: Mutex<Option<HashMap<PathBuf, (std::time::SystemTime, Option<Ver>)>>> = Mutex::new(None);
    let mtime = std::fs::metadata(node).and_then(|m| m.modified()).ok()?;
    if let Some((t, v)) = CACHE.lock().unwrap().get_or_insert_with(HashMap::new).get(node) {
        if *t == mtime {
            return *v;
        }
    }
    let v = run_node_version(node);
    CACHE.lock().unwrap().get_or_insert_with(HashMap::new).insert(node.to_path_buf(), (mtime, v));
    v
}

/// `node --version`, given 5 s: a node that hangs (a broken shim, a prompt)
/// waited with no end before.
fn run_node_version(node: &Path) -> Option<Ver> {
    let mut c = Command::new(node);
    c.arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    engine::no_console_window_std(&mut c);
    let mut child = c.spawn().ok()?;
    let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(st)) if st.success() => break,
            Ok(Some(_)) | Err(_) => return None,
            Ok(None) if std::time::Instant::now() >= until => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(20)),
        }
    }
    let mut out = String::new();
    child.stdout.take()?.read_to_string(&mut out).ok()?;
    parse_ver(out.trim())
}

/// the first `node` on the PATH children get — what `#!/usr/bin/env node` and
/// npm's shims (without a node.exe next to them) end up running
fn path_node() -> Option<PathBuf> {
    let exe = if cfg!(target_os = "windows") { "node.exe" } else { "node" };
    std::env::split_paths(&engine::child_path())
        .map(|d| d.join(exe))
        .find(|p| p.is_file())
}

/// Node.js the app installed itself into the prefix (see the module doc)
pub fn private_node() -> Option<PathBuf> {
    let p = if cfg!(target_os = "windows") {
        cli_prefix().join("node.exe")
    } else {
        cli_prefix().join("bin").join("node")
    };
    p.is_file().then_some(p)
}

fn private_node_dir() -> PathBuf {
    if cfg!(target_os = "windows") {
        cli_prefix()
    } else {
        cli_prefix().join("bin")
    }
}

fn private_npm_cli() -> PathBuf {
    let rel = if cfg!(target_os = "windows") { "node_modules" } else { "lib/node_modules" };
    cli_prefix().join(rel).join("npm").join("bin").join("npm-cli.js")
}

/// Startup, first thing in `main` (no other thread exists yet, so changing
/// the process environment is safe only here): the app's own Node goes first
/// on PATH, so every CLI / MCP server / login script we start runs on it.
pub fn use_private_node_at_launch() {
    if private_node().is_some() {
        if let Some(path) = with_first(&engine::child_path(), &private_node_dir()) {
            std::env::set_var("PATH", path);
        }
    }
}

/// Right after installing it: the app's own Node goes first on the PATH
/// children get from now on (`engine::child_path`, never the process
/// environment: other threads may read it meanwhile).
pub fn use_private_node() {
    if private_node().is_some() {
        if let Some(path) = with_first(&engine::child_path(), &private_node_dir()) {
            engine::set_child_path(path);
        }
    }
}

/// `path` with `dir` moved (or added) to the front
fn with_first(path: &std::ffi::OsStr, dir: &Path) -> Option<OsString> {
    let mut dirs: Vec<PathBuf> = std::env::split_paths(path).filter(|p| p != dir).collect();
    dirs.insert(0, dir.to_path_buf());
    std::env::join_paths(dirs).ok()
}

/// The file a Windows npm `.cmd` shim runs, a script or an .exe; None for
/// anything that isn't one (always on macOS).
pub fn shim_target(bin: &Path) -> Option<PathBuf> {
    let ext = bin.extension()?.to_str()?.to_ascii_lowercase();
    if !matches!(ext.as_str(), "cmd" | "bat") {
        return None;
    }
    engine::parse_npm_shim(&std::fs::read_to_string(bin).ok()?, bin.parent()?)
}

/// The JS entry an npm-installed CLI binary runs: the target of a Windows
/// `.cmd` shim, or the file a macOS bin symlink points at when it's a script
/// with a node shebang. None = a native binary (claude, codex's exe…).
pub fn node_script(bin: &Path) -> Option<PathBuf> {
    let is_js = |p: &Path| {
        p.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "js" | "mjs" | "cjs"))
    };
    #[cfg(target_os = "windows")]
    {
        shim_target(bin).filter(|t| is_js(t))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let real = std::fs::canonicalize(bin).ok()?;
        if is_js(&real) {
            return Some(real);
        }
        let mut head = [0u8; 128];
        let n = std::fs::File::open(&real).and_then(|mut f| f.read(&mut head)).ok()?;
        let head = String::from_utf8_lossy(&head[..n]);
        let first = head.lines().next().unwrap_or("");
        (first.starts_with("#!") && first.contains("node")).then_some(real)
    }
}

/// The Node that would run `script`'s shim: `node.exe` next to a Windows
/// shim wins (npm's cmd-shim checks `%dp0%\node.exe` first), else PATH's.
fn node_for(bin: &Path) -> Option<PathBuf> {
    if cfg!(target_os = "windows") {
        if let Some(local) = bin.parent().map(|d| d.join("node.exe")).filter(|p| p.is_file()) {
            return Some(local);
        }
    }
    path_node()
}

/// `(needed, found)` when the Node that would run `bin` is older than its
/// package's `engines.node` (or there is no Node at all). None = fine, or
/// not a Node CLI.
pub fn node_gap(bin: &Path) -> Option<(String, String)> {
    let script = node_script(bin)?;
    let need = script
        .ancestors()
        .skip(1)
        .take(6)
        .map(|d| d.join("package.json"))
        .find(|p| p.is_file())
        .and_then(|p| serde_json::from_str::<Value>(&std::fs::read_to_string(p).ok()?).ok())
        .and_then(|v| min_node(v.pointer("/engines/node")?.as_str()?));
    let have = node_for(bin).and_then(|n| node_version(&n));
    match (need, have) {
        (_, None) => Some((need.map(fmt_ver).unwrap_or_else(|| "any".into()), "none".into())),
        (Some(n), Some(h)) if h < n => Some((fmt_ver(n), fmt_ver(h))),
        _ => None,
    }
}

/// whether installing `pkg`'s newest version would first set up a newer
/// private Node.js — which every other npm CLI and MCP server shares, so the
/// automatic updates leave that to a click
pub fn update_needs_new_node(pkg: &str) -> bool {
    let Some(need) = registry_min_node(pkg) else { return false };
    let node = private_node().or_else(path_node);
    !node.as_deref().and_then(node_version).is_some_and(|v| v >= need)
}

/// `engines.node` of the latest published `pkg` (None when offline / unset)
fn registry_min_node(pkg: &str) -> Option<Ver> {
    let url = format!("https://registry.npmjs.org/{}/latest", pkg.replace('/', "%2F"));
    let v: Value = engine::http().get(&url).call().ok()?.body_mut().read_json().ok()?;
    min_node(v.pointer("/engines/node")?.as_str()?)
}

/// npm on this machine: PATH, then the usual install locations (Finder/
/// Explorer launches may miss a freshly installed Node on PATH)
fn find_npm() -> Option<PathBuf> {
    if let Some(p) = engine::which("npm") {
        return Some(p);
    }
    #[cfg(target_os = "windows")]
    let known: Vec<PathBuf> = ["ProgramFiles", "ProgramW6432"]
        .iter()
        .filter_map(std::env::var_os)
        .map(|d| PathBuf::from(d).join("nodejs").join("npm.cmd"))
        .collect();
    #[cfg(not(target_os = "windows"))]
    let known: Vec<PathBuf> = ["/opt/homebrew/bin/npm", "/usr/local/bin/npm"]
        .iter()
        .map(PathBuf::from)
        .collect();
    known.into_iter().find(|p| p.exists())
}

/// which npm installs the package
enum Npm {
    /// the system's npm (the Node that will run the installed CLI satisfies
    /// the package)
    System(PathBuf),
    /// the app's own Node + npm in the prefix
    Private,
}

fn ensure_node(app: &AppHandle, p: Provider, need: Option<Ver>) -> Result<Npm, String> {
    let fits = |node: &Path| need.is_none_or(|n| node_version(node).is_some_and(|v| v >= n));
    if let Some(node) = private_node() {
        if fits(&node) && private_npm_cli().is_file() {
            return Ok(Npm::Private);
        }
    } else if let Some(npm) = find_npm() {
        // Judge the Node that will RUN the CLI, not the one next to npm: the
        // installed shim starts on the first node on PATH (`#!/usr/bin/env
        // node`; npm's cmd-shim without a node.exe beside it) — what
        // node_gap checks at every launch. A Homebrew node 24 next to npm
        // while nvm's 20 came first on PATH gave a CLI that worked until the
        // next restart, then showed "not installed" forever (Install took
        // the same system npm again). Windows: pick up a Node installed
        // since launch (the User/Machine PATH) first, as the next launch will.
        #[cfg(target_os = "windows")]
        refresh_path();
        if path_node().as_deref().is_some_and(fits) {
            return Ok(Npm::System(npm));
        }
    }
    emit(app, p, json!({ "stage": "node" }));
    install_private_node(&|done, total| emit_progress(app, p, done, total)).map_err(|e| {
        emit(app, p, json!({ "line": e }));
        "node-missing".to_string()
    })?;
    use_private_node();
    Ok(Npm::Private)
}

/// Download the current Node.js LTS from nodejs.org, verify it against the
/// release's SHASUMS256.txt and merge it into the prefix.
fn install_private_node(progress: &dyn Fn(u64, u64)) -> Result<(), String> {
    use sha2::{Digest, Sha256};

    let index: Value = engine::http()
        .get("https://nodejs.org/dist/index.json")
        .call()
        .map_err(|e| e.to_string())?
        .body_mut()
        .read_json()
        .map_err(|e| e.to_string())?;
    // newest first; `lts` is false or the release codename
    let ver = index
        .as_array()
        .and_then(|a| a.iter().find(|r| r["lts"].is_string()))
        .and_then(|r| r["version"].as_str())
        .ok_or("no Node.js LTS release found")?
        .to_string();
    let arch = if std::env::consts::ARCH == "aarch64" { "arm64" } else { "x64" };
    let file = if cfg!(target_os = "windows") {
        format!("node-{ver}-win-{arch}.zip")
    } else {
        format!("node-{ver}-darwin-{arch}.tar.gz")
    };
    let base = format!("https://nodejs.org/dist/{ver}");
    let sums = engine::http()
        .get(format!("{base}/SHASUMS256.txt"))
        .call()
        .map_err(|e| e.to_string())?
        .body_mut()
        .read_to_string()
        .map_err(|e| e.to_string())?;
    let want = sums
        .lines()
        .find_map(|l| {
            let (hash, name) = l.split_once(char::is_whitespace)?;
            (name.trim() == file).then(|| hash.trim().to_ascii_lowercase())
        })
        .ok_or_else(|| format!("{file} is not in SHASUMS256.txt"))?;

    let tmp = crate::store::app_dir().join("tmp");
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    // own names per run: nothing else may truncate or wipe them mid-way;
    // removed on every way out (a failed download included)
    let run = uuid::Uuid::new_v4().simple().to_string();
    let archive = tmp.join(format!("{run}-{file}"));
    let staging = tmp.join(format!("node-{ver}-{run}"));
    struct Cleanup<'a>(&'a Path, &'a Path);
    impl Drop for Cleanup<'_> {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(self.0);
            let _ = std::fs::remove_dir_all(self.1);
        }
    }
    let _cleanup = Cleanup(&archive, &staging);
    // a ~30-50 MB download: engine::http()'s 20s budget is for API calls
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_connect(Some(std::time::Duration::from_secs(20)))
        .timeout_global(Some(std::time::Duration::from_secs(900)))
        .build()
        .into();
    let resp = agent.get(format!("{base}/{file}")).call().map_err(|e| e.to_string())?;
    let total = resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let mut reader = resp.into_body().into_reader();
    let mut out = std::fs::File::create(&archive).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut done = 0u64;
    let mut shown = Instant::now();
    progress(0, total);
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as u64;
        if shown.elapsed() >= Duration::from_millis(250) {
            shown = Instant::now();
            progress(done, total);
        }
    }
    progress(done, total);
    drop(out);
    let got: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if got != want {
        return Err(format!("{file}: checksum mismatch"));
    }

    std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
    extract(&archive, &staging)?;
    let root = std::fs::read_dir(&staging)
        .map_err(|e| e.to_string())?
        .flatten()
        .map(|e| e.path())
        .find(|p| p.is_dir())
        .ok_or("the Node.js archive was empty")?;
    std::fs::create_dir_all(cli_prefix()).map_err(|e| e.to_string())?;
    merge_move(&root, &cli_prefix()).map_err(|e| format!("installing Node.js: {e}"))?;
    private_node().map(|_| ()).ok_or_else(|| "node was not installed".into())
}

/// unpack a .zip (Windows' bundled bsdtar reads zip) / .tar.gz into `dest`
fn extract(archive: &Path, dest: &Path) -> Result<(), String> {
    let tar = if cfg!(target_os = "windows") { "tar" } else { "/usr/bin/tar" };
    let mut c = Command::new(tar);
    c.arg("-xf").arg(archive).arg("-C").arg(dest);
    engine::no_console_window_std(&mut c);
    let ok = c.status().map(|s| s.success()).unwrap_or(false);
    #[cfg(target_os = "windows")]
    if !ok {
        // Windows builds older than 1803 have no tar.exe
        let mut c = windows_powershell();
        c.args(["-NoProfile", "-NonInteractive", "-Command", "Expand-Archive -LiteralPath $env:RV_ARCHIVE -DestinationPath $env:RV_DEST -Force"])
            .env("RV_ARCHIVE", archive)
            .env("RV_DEST", dest);
        engine::no_console_window_std(&mut c);
        if c.status().map(|s| s.success()).unwrap_or(false) {
            return Ok(());
        }
    }
    if ok {
        Ok(())
    } else {
        Err("could not unpack the archive".into())
    }
}

/// move `src`'s entries into `dst`, merging directories that already exist
/// (the prefix's lib/node_modules holds installed CLIs next to npm)
fn merge_move(src: &Path, dst: &Path) -> std::io::Result<()> {
    for e in std::fs::read_dir(src)?.flatten() {
        let from = e.path();
        let to = dst.join(e.file_name());
        let is_dir = e.file_type()?.is_dir();
        if is_dir && to.is_dir() {
            merge_move(&from, &to)?;
            continue;
        }
        if to.is_dir() {
            std::fs::remove_dir_all(&to)?;
        } else if std::fs::symlink_metadata(&to).is_ok() {
            std::fs::remove_file(&to)?;
        }
        std::fs::rename(&from, &to)?;
    }
    Ok(())
}

/// Install `p`'s CLI unless an install of it is already running — then
/// None: that install's `cli-install` events reach every caller (a double
/// click, the tour and Settings at once). Installs also run one at a time:
/// npm-provider installs share the private Node download and the npm prefix,
/// and two at once truncated each other's Node archive / wiped its staging
/// dir ("Node.js could not be set up").
pub fn install_once(app: &AppHandle, p: Provider) -> Option<Result<(), String>> {
    run_once(app, p, None, || install(app, p))
}

/// Bring `p`'s CLI up to date (`how` from `cli_updates::method`), under the
/// same one-at-a-time rule as an install, with the same `cli-install` events.
/// None = this provider's CLI is already being installed or updated.
/// `auto` = started by the automatic updates (its events say so: no toasts).
/// `in_use` is asked again once this run has its turn in the one-at-a-time
/// line (it may have waited behind another install meanwhile): true = a run
/// or a terminal now uses the CLI, and the update is refused.
pub fn update_once(
    app: &AppHandle,
    p: Provider,
    how: &crate::cli_updates::Method,
    auto: bool,
    in_use: impl Fn() -> bool,
) -> Option<Result<(), String>> {
    use crate::cli_updates::Method;
    run_once(app, p, Some(auto), || match how {
        _ if in_use() => Err("cli-update:running".into()),
        // the package again: npm installs its newest version over the old one
        Method::Npm(_) | Method::Pinned | Method::Script | Method::NewLine => install(app, p),
        Method::Own(bin, args) => {
            emit(app, p, json!({ "stage": "update" }));
            // a Windows npm shim runs as the node script it wraps, as for a turn
            let mut c = engine::base_std_command(bin);
            c.args(*args).current_dir(crate::store::app_dir());
            let res = run_streamed(app, p, c);
            #[cfg(target_os = "windows")]
            if res.is_ok() {
                refresh_path();
            }
            res
        }
        // the person's own global npm, on their click only: npm next to that prefix
        Method::NpmGlobal { pkg, prefix, writable } => {
            if !*writable {
                return Err("manual".into());
            }
            let npm = global_npm(prefix).ok_or("manual")?;
            // the new version must run on the Node that prefix's CLIs get
            let node = npm.parent().map(|d| d.join(if cfg!(target_os = "windows") { "node.exe" } else { "node" })).filter(|n| n.is_file()).or_else(path_node);
            if let (Some(need), Some(have)) = (registry_min_node(pkg), node.as_deref().and_then(node_version)) {
                if have < need {
                    return Err(format!("{pkg} now needs Node.js {} or newer, and this npm runs on {}. Update Node.js first.", fmt_ver(need), fmt_ver(have)));
                }
            }
            emit(app, p, json!({ "stage": "update" }));
            let argv: Vec<OsString> = ["install", "-g", "--no-fund", "--no-audit", "--prefix"]
                .map(OsString::from)
                .into_iter()
                .chain([prefix.clone().into_os_string(), OsString::from(npm_spec(pkg))])
                .collect();
            let mut c = system_npm(&npm, &argv);
            c.current_dir(crate::store::app_dir());
            // npm on the Node beside it, not Renviel's own (first on this process's PATH)
            if let Some(d) = npm.parent() {
                let cur = engine::child_path();
                let dirs = std::iter::once(d.to_path_buf()).chain(std::env::split_paths(&cur));
                if let Ok(path) = std::env::join_paths(dirs) {
                    c.env("PATH", path);
                }
            }
            run_streamed(app, p, c)
        }
        // a Homebrew formula or cask, on the person's click only
        Method::Brew { brew, name, cask, .. } => {
            emit(app, p, json!({ "stage": "update" }));
            let mut c = Command::new(brew);
            c.arg("upgrade");
            if *cask {
                c.arg("--cask");
            }
            c.arg(name)
                .current_dir(crate::store::app_dir())
                .env("HOMEBREW_NO_ENV_HINTS", "1")
                .env("NONINTERACTIVE", "1");
            run_streamed(app, p, c)
        }
        Method::None => Err("manual".into()),
    })
}

/// the npm that owns a global prefix: `<prefix>/bin/npm` (macOS layouts:
/// nvm, Homebrew, nodejs.org), else the first npm found
fn global_npm(prefix: &Path) -> Option<PathBuf> {
    #[cfg(not(target_os = "windows"))]
    {
        let own = prefix.join("bin").join("npm");
        if own.is_file() {
            return Some(own);
        }
    }
    let _ = prefix;
    find_npm()
}

/// installs / updates asked for (a second ask for the same provider joins the first)
static RUNNING: Mutex<Vec<Provider>> = Mutex::new(Vec::new());
/// the one of RUNNING that holds the one-at-a-time line, i.e. is changing
/// files now: only this one counts as `busy` (a run waiting behind another
/// provider's install mustn't block that CLI's turns meanwhile)
static ACTIVE: Mutex<Vec<Provider>> = Mutex::new(Vec::new());
/// the runs of RUNNING that are updates, and whether each is automatic
static UPDATING: Mutex<Vec<(Provider, bool)>> = Mutex::new(Vec::new());
/// provider → how many of its CLI's processes Renviel's other paths run right
/// now outside the running map (image generation, plugin commands, sign-ins,
/// model listings, usage reads): an update waits for them (`in_use`)
static USES: Mutex<Vec<Provider>> = Mutex::new(Vec::new());

/// Holds one use of `p`'s CLI while it lives (`use_cli`).
pub struct CliUse(Provider);
impl Drop for CliUse {
    fn drop(&mut self) {
        let mut uses = USES.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(i) = uses.iter().position(|x| *x == self.0) {
            uses.remove(i);
        }
    }
}

/// A path about to start `p`'s CLI outside a turn: refused while it is being
/// replaced, else counted until the guard drops, so an update waits for it.
pub fn use_cli(p: Provider) -> Result<CliUse, String> {
    // under the ACTIVE lock: an update can't start between the check and the count
    let active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
    if active.contains(&p) {
        return Err(format!("cli-updating:{}", p.as_str()));
    }
    USES.lock().unwrap_or_else(|e| e.into_inner()).push(p);
    drop(active);
    Ok(CliUse(p))
}

/// whether a counted use of `p`'s CLI (`use_cli`) is running
pub fn in_use(p: Provider) -> bool {
    USES.lock().unwrap_or_else(|e| e.into_inner()).contains(&p)
}

/// whether `p`'s CLI is being installed or updated right now (a turn started
/// then would run a half-replaced binary; Windows refuses to replace a running one)
pub fn busy(p: Provider) -> bool {
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).contains(&p)
}

/// The refusal every path that starts `p`'s CLI gives while it is being
/// replaced (turns, second opinions, side runs, the terminal, listings…);
/// the webview words `cli-updating:<provider>` (lib/cli-updates.ts).
pub fn refuse_if_busy(p: Provider) -> Result<(), String> {
    if busy(p) {
        Err(format!("cli-updating:{}", p.as_str()))
    } else {
        Ok(())
    }
}

fn run_once(app: &AppHandle, p: Provider, update: Option<bool>, work: impl FnOnce() -> Result<(), String>) -> Option<Result<(), String>> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    struct Running(Provider);
    impl Drop for Running {
        fn drop(&mut self) {
            ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).retain(|x| *x != self.0);
            RUNNING.lock().unwrap_or_else(|e| e.into_inner()).retain(|x| *x != self.0);
            UPDATING.lock().unwrap_or_else(|e| e.into_inner()).retain(|(x, _)| *x != self.0);
        }
    }
    {
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        if running.contains(&p) {
            return None;
        }
        running.push(p);
        if let Some(auto) = update {
            UPDATING.lock().unwrap_or_else(|e| e.into_inner()).push((p, auto));
        }
    }
    let _running = Running(p);
    // another provider's install holds the line: say so (a Codex install
    // waiting behind Claude's read as "stuck" with no word of why)
    let _one = match ONE_AT_A_TIME.try_lock() {
        Ok(g) => g,
        Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => {
            let ahead = RUNNING.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|x| **x != p).map(|x| x.as_str());
            emit(app, p, json!({ "stage": "waiting", "after": ahead }));
            ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner())
        }
    };
    // now this run changes files: turns and other uses of the CLI are refused
    // (`busy`), and an update waits for no counted use to be running
    {
        let mut active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
        if update.is_some() && in_use(p) {
            return Some(Err("cli-update:running".into()));
        }
        active.push(p);
    }
    emit(app, p, json!({ "stage": "start" }));
    Some(work())
}

/// Install `p`'s CLI. Ok = installed (the caller re-detects the binary);
/// Err("manual") = no automatic method, Err("node-missing") = Node.js could
/// not be set up, anything else = the installer's error output.
fn install(app: &AppHandle, p: Provider) -> Result<(), String> {
    // Google's ACP agent: a pinned, hash-checked download (no script, no npm)
    if p == Provider::Antigravity {
        return install_antigravity(app);
    }
    if let Some(script) = native_script(p) {
        emit(app, p, json!({ "stage": "script" }));
        #[cfg(target_os = "windows")]
        let cmd = {
            // Windows PowerShell 5.1's progress bar slows Invoke-WebRequest
            // (a large download) to a crawl
            let script = format!("$ProgressPreference='SilentlyContinue'; {script}");
            let mut c = windows_powershell();
            c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script]);
            c
        };
        #[cfg(not(target_os = "windows"))]
        let cmd = {
            let mut c = Command::new("/bin/bash");
            c.arg("-c").arg(unix_install_line(script));
            c
        };
        let res = run_streamed_tail(app, p, cmd).and_then(|tail| match p {
            Provider::Grok if cfg!(target_os = "windows") => grok_installed(grok_home().as_deref(), tail),
            _ => Ok(()),
        });
        #[cfg(target_os = "windows")]
        if res.is_ok() {
            refresh_path();
        }
        return res;
    }
    let pkg = npm_package(p).ok_or("manual")?;
    let npm = ensure_node(app, p, registry_min_node(pkg))?;
    let prefix = cli_prefix();
    std::fs::create_dir_all(&prefix).map_err(|e| e.to_string())?;
    emit(app, p, json!({ "stage": "package", "package": pkg }));
    let mut argv: Vec<OsString> = ["install", "-g", "--no-fund", "--no-audit"].map(OsString::from).into();
    argv.extend(allow_scripts(p).map(OsString::from));
    // a cache of its own for this run: its growth is the download's progress
    // (and nothing half-written is left in the person's own npm cache)
    let cache = crate::store::app_dir().join("tmp").join(format!("npm-cache-{}", uuid::Uuid::new_v4().simple()));
    argv.extend([OsString::from("--cache"), cache.clone().into_os_string()]);
    argv.extend([OsString::from("--prefix"), prefix.into_os_string(), OsString::from(npm_spec(pkg))]);
    let cmd = match npm {
        Npm::Private => {
            let mut c = Command::new(private_node().ok_or("node-missing")?);
            c.arg(private_npm_cli()).args(&argv);
            c
        }
        Npm::System(npm) => {
            let mut c = system_npm(&npm, &argv);
            // npm itself runs on the node next to it — for this child only:
            // prepending it to the app's PATH hid, until the next launch,
            // that the installed CLI would get another node
            if let Some(d) = npm.parent() {
                let cur = engine::child_path();
                let dirs = std::iter::once(d.to_path_buf()).chain(std::env::split_paths(&cur));
                if let Ok(path) = std::env::join_paths(dirs) {
                    c.env("PATH", path);
                }
            }
            c
        }
    };
    let stop = Arc::new(AtomicBool::new(false));
    let watcher = watch_download(app.clone(), p, pkg, cache.clone(), stop.clone());
    let res = run_streamed(app, p, cmd);
    stop.store(true, Ordering::Relaxed);
    let _ = watcher.join();
    let _ = std::fs::remove_dir_all(&cache);
    res
}

/// where the Grok Build installer puts its files
fn grok_home() -> Option<PathBuf> {
    std::env::var_os("GROK_HOME").filter(|v| !v.is_empty()).map(PathBuf::from).or_else(|| Some(dirs::home_dir()?.join(".grok")))
}

/// Grok Build's Windows script prints why it failed and still ends with 0 when
/// it runs through `irm | iex` (it fails the process only when run as a file,
/// which a company's script policy can forbid): the program it should have
/// left decides, and what it printed last is the reason.
fn grok_installed(home: Option<&Path>, tail: String) -> Result<(), String> {
    match home {
        Some(h) if !h.join("bin").join("agent-host.exe").is_file() => Err(tail),
        _ => Ok(()),
    }
}

/// A vendor's `curl … | bash` one-liner, failing when the download does:
/// without pipefail the pipeline's status is bash's, and bash reading an
/// empty script (offline, a proxy, an HTTP error under `curl -f`) exits 0 —
/// "installed" while nothing was.
#[cfg_attr(target_os = "windows", allow(dead_code))]
fn unix_install_line(script: &str) -> String {
    format!("set -o pipefail; {script}")
}

/// The command that runs the system's npm with `argv`. Windows: npm is a
/// `.cmd` shim, and `cmd /c "C:\Program Files\nodejs\npm.cmd" … --prefix
/// "C:\Users\John Smith\…"` failed — with more than two quotes on the line
/// cmd strips the first and the last and runs `C:\Program`. So npm's own
/// entry script runs on the node next to it (nodejs.org layout,
/// %APPDATA%\npm) without cmd.
fn system_npm(npm: &Path, argv: &[OsString]) -> Command {
    #[cfg(target_os = "windows")]
    {
        let dir = npm.parent().unwrap_or(Path::new("."));
        let cli = dir.join("node_modules").join("npm").join("bin").join("npm-cli.js");
        let node = Some(dir.join("node.exe")).filter(|n| n.is_file()).or_else(path_node);
        if let (true, Some(node)) = (cli.is_file(), node) {
            let mut c = Command::new(node);
            c.arg(cli).args(argv);
            return c;
        }
        // an unknown layout: through cmd after all
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("cmd");
        c.args(["/d", "/s", "/c"]).raw_arg(cmd_line(npm.as_os_str(), argv));
        c
    }
    #[cfg(not(target_os = "windows"))]
    {
        let mut c = Command::new(npm);
        c.args(argv);
        c
    }
}

/// `cmd /s /c` input: every part quoted, the whole line in one more pair
/// that `/s` strips (and nothing else) — so quoted paths with spaces survive.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn cmd_line(program: &std::ffi::OsStr, argv: &[OsString]) -> String {
    let parts: Vec<String> = std::iter::once(program)
        .chain(argv.iter().map(|a| a.as_os_str()))
        .map(|a| format!("\"{}\"", a.to_string_lossy()))
        .collect();
    format!("\"{}\"", parts.join(" "))
}

/// What an install leaves behind when the app quits, crashes or is killed in
/// the middle of it: the npm cache of its own (`remove_dir_all` after npm never
/// runs), the Node.js and Antigravity archives and their staging folders (Drop
/// guards don't run when the process ends), and Antigravity's model-list
/// folder (antigravity.rs). Each run names them with its own id. Swept at
/// launch on main.rs's cleanup thread, after the instance gate (no other
/// Renviel of this account is installing), and only what is older than
/// `launched` by an hour, so an install started since is never touched, and
/// neither is one the last run left going (npm outlives a quit app and may
/// still be writing its cache: a leftover of that is swept at a later
/// launch). Errors are ignored: a file Windows still holds locked waits for
/// the next launch. Returns how many entries went.
pub fn sweep_stale_install_temps(launched: std::time::SystemTime) -> usize {
    let before = launched.checked_sub(ORPHAN_GRACE).unwrap_or(std::time::UNIX_EPOCH);
    sweep_install_temps_in(&crate::store::app_dir().join("tmp"), &cli_prefix().join("antigravity-acp"), before)
}

/// how long an install's leftovers are kept after a launch: the last run's
/// install may still be going on its own
const ORPHAN_GRACE: Duration = Duration::from_secs(3600);

/// a run's id: `uuid::Uuid::simple()`, 32 lowercase hex digits
fn is_run_id(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The names installs give their temps in `~/.renviel/tmp`; nothing else
/// there (previews, visuals, browser-temp, login scripts) matches.
fn is_install_temp(name: &str) -> bool {
    if let Some(id) = name.strip_prefix("npm-cache-").or_else(|| name.strip_prefix("agy-models-")).or_else(|| name.strip_prefix("agy-picture-")) {
        return is_run_id(id);
    }
    // `<run>-agy-acp-server.zip`, `<run>-node-<ver>-<os>-<arch>.tar.gz|.zip`
    if let Some((id, rest)) = name.split_once('-') {
        if is_run_id(id) && (rest == "agy-acp-server.zip" || rest.starts_with("node-")) {
            return true;
        }
    }
    // `node-<ver>-<run>`, the unpacked Node.js before it moves into place
    name.strip_prefix("node-").and_then(|r| r.rsplit_once('-')).is_some_and(|(_, id)| is_run_id(id))
}

fn sweep_install_temps_in(tmp: &Path, agy: &Path, launched: std::time::SystemTime) -> usize {
    let staging = |n: &str| n.strip_prefix("staging-").is_some_and(is_run_id);
    let mut n = 0;
    for (dir, ours) in [(tmp, &is_install_temp as &dyn Fn(&str) -> bool), (agy, &staging)] {
        let Ok(entries) = std::fs::read_dir(dir) else { continue };
        for e in entries.flatten() {
            let name = e.file_name();
            if !name.to_str().is_some_and(ours) {
                continue;
            }
            // the link itself, never what it points at
            let Ok(meta) = std::fs::symlink_metadata(e.path()) else { continue };
            if !meta.modified().is_ok_and(|t| t < launched) {
                continue;
            }
            let gone = if meta.is_dir() { std::fs::remove_dir_all(e.path()) } else { std::fs::remove_file(e.path()) };
            n += usize::from(gone.is_ok());
        }
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The app's Node goes to the front once, never twice
    /// Grok Build's Windows script ends with 0 when it failed: without the
    /// program it should have left, its last lines are the error.
    /// What Windows PowerShell 5.1 prints for `irm … | iex` without internet
    #[test]
    fn a_powershell_error_keeps_its_reason() {
        let printed = [
            "irm : Unable to connect to the remote server",
            "At line:1 char:41",
            "+ ... ce='SilentlyContinue'; irm https://x.ai/cli/unified/install.ps1 | iex",
            "+                            ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~",
            "+ CategoryInfo          : InvalidOperation: (System.Net.HttpWebRequest:HttpWebRequest) [Invoke-RestMethod], WebExc",
            "+ FullyQualifiedErrorId : WebCmdletWebResponseException,Microsoft.PowerShell.Commands.InvokeRestMethodCommand",
        ];
        let mut kept: Vec<&str> = Vec::new();
        for l in printed {
            if !super::powershell_position(l, kept.last().copied()) {
                kept.push(l);
            }
        }
        assert_eq!(kept, ["irm : Unable to connect to the remote server"]);
        assert!(crate::cli_updates::offline_error(&kept.join("\n")));
        for own in ["+ opencode-ai@1.2.3", "added 3 packages in 2s", "At least Node 20 is needed", "~/.grok/bin"] {
            assert!(!super::powershell_position(own, Some("x")), "{own}");
        }
    }

    #[test]
    fn a_grok_install_that_left_nothing_is_a_failure() {
        let home = std::env::temp_dir().join(format!("renviel-grok-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(home.join("bin")).unwrap();
        assert_eq!(grok_installed(Some(&home), "could not download x".into()), Err("could not download x".into()));
        std::fs::write(home.join("bin").join("agent-host.exe"), "x").unwrap();
        assert_eq!(grok_installed(Some(&home), "done".into()), Ok(()));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_folder_moves_to_the_front_of_a_path() {
        let a = PathBuf::from(if cfg!(target_os = "windows") { "C:\\a" } else { "/a" });
        let b = PathBuf::from(if cfg!(target_os = "windows") { "C:\\b" } else { "/b" });
        let path = std::env::join_paths([&a, &b]).unwrap();
        let out = with_first(&path, &b).unwrap();
        assert_eq!(std::env::split_paths(&out).collect::<Vec<_>>(), vec![b.clone(), a.clone()]);
        let out = with_first(&out, &b).unwrap();
        assert_eq!(std::env::split_paths(&out).collect::<Vec<_>>(), vec![b, a]);
    }

    /// After an install the PATH children get changes, not the process
    /// environment (setenv beside another thread's getenv is undefined on
    /// macOS), and the next install judges the node on the new PATH.
    #[test]
    fn an_install_changes_the_children_s_path_not_the_environment() {
        let before = std::env::var_os("PATH");
        let dir = std::env::temp_dir().join(format!("rv-path-node-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = if cfg!(target_os = "windows") { "node.exe" } else { "node" };
        std::fs::write(dir.join(exe), "").unwrap();
        engine::set_child_path(with_first(&engine::child_path(), &dir).unwrap());
        assert_eq!(std::env::var_os("PATH"), before);
        assert_eq!(path_node(), Some(dir.join(exe)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_antigravity_download_is_kept_only_when_it_is_the_pinned_archive() {
        use sha2::{Digest, Sha256};
        let dir = std::env::temp_dir().join(format!("rv-agy-dl-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let body = b"pinned archive bytes".to_vec();
        let sha: String = Sha256::digest(&body).iter().map(|b| format!("{b:02x}")).collect();
        let out = dir.join("a.zip");
        let mut ok = std::io::Cursor::new(body.clone());
        save_checked(&mut ok, &out, &sha, body.len() as u64, &|_, _| {}).unwrap();
        assert_eq!(std::fs::read(&out).unwrap(), body);
        // one byte different: refused and nothing left behind
        let mut bad = body.clone();
        bad[0] ^= 1;
        let err = save_checked(&mut std::io::Cursor::new(bad), &out, &sha, body.len() as u64, &|_, _| {}).unwrap_err();
        assert!(err.contains("checksum"), "{err}");
        assert!(!out.exists());
        // a longer body (even with a matching prefix) is refused as it streams
        let mut long = body.clone();
        long.extend_from_slice(b"more");
        assert!(save_checked(&mut std::io::Cursor::new(long), &out, &sha, body.len() as u64, &|_, _| {}).is_err());
        assert!(!out.exists());
        // a shorter one too
        assert!(save_checked(&mut std::io::Cursor::new(body[..4].to_vec()), &out, &sha, body.len() as u64, &|_, _| {}).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_antigravity_agent_is_pinned_for_every_desktop_target() {
        for (os, arch) in [("macos", "aarch64"), ("macos", "x86_64"), ("windows", "x86_64"), ("windows", "aarch64")] {
            let a = antigravity_asset_for(os, arch).unwrap_or_else(|| panic!("{os} {arch}"));
            assert_eq!(a.version, ANTIGRAVITY_VERSION);
            assert!(a.url.starts_with("https://dl.google.com/agy-extensions/releases/"), "{}", a.url);
            assert!(a.url.contains(&format!("agy-acp-server-{ANTIGRAVITY_VERSION}-")));
            assert_eq!(a.sha256.len(), 64);
            assert!(a.sha256.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()));
            assert_eq!(a.exe.ends_with(".exe"), os == "windows");
        }
        assert!(antigravity_asset_for("linux", "x86_64").is_none(), "Renviel ships for macOS and Windows only");
    }

    /// Downloads the pinned agent for this computer from dl.google.com and checks
    /// it the way an install does (hash, size, both programs inside). Network;
    /// nothing is installed: `cargo test real_antigravity_download -- --ignored`.
    /// The version an earlier Renviel installed runs until the pinned one is
    /// there, and half an install counts as none.
    #[test]
    fn an_earlier_antigravity_agent_runs_until_the_pinned_one_is_there() {
        let root = std::env::temp_dir().join(format!("renviel-agy-{}", uuid::Uuid::new_v4()));
        let a = antigravity_asset_for("macos", "aarch64").unwrap();
        let put = |v: &str, name: &str| {
            std::fs::create_dir_all(root.join(v)).unwrap();
            std::fs::write(root.join(v).join(name), "x").unwrap();
        };
        assert!(!ANTIGRAVITY_EARLIER.contains(&ANTIGRAVITY_VERSION));
        assert_eq!(antigravity_server_in(&root, a), None);
        put("0.9.0", a.exe);
        put("0.9.0", a.harness);
        assert_eq!(antigravity_server_in(&root, a), None, "never a version Renviel didn't pin");
        let old = ANTIGRAVITY_EARLIER[0];
        put(old, a.exe);
        assert_eq!(antigravity_server_in(&root, a), None);
        put(old, a.harness);
        assert_eq!(antigravity_server_in(&root, a), Some(root.join(old).join(a.exe)));
        put(ANTIGRAVITY_VERSION, a.exe);
        assert_eq!(antigravity_server_in(&root, a), Some(root.join(old).join(a.exe)));
        put(ANTIGRAVITY_VERSION, a.harness);
        assert_eq!(antigravity_server_in(&root, a), Some(root.join(ANTIGRAVITY_VERSION).join(a.exe)));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    #[ignore]
    fn real_antigravity_download_matches_the_pin() {
        let a = antigravity_asset().expect("an agent build for this computer");
        let dir = std::env::temp_dir().join(format!("rv-agy-real-dl-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let zip = dir.join("a.zip");
        let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(1800))).build().into();
        let resp = agent.get(a.url).call().unwrap();
        save_checked(&mut resp.into_body().into_reader(), &zip, a.sha256, a.archive_bytes, &|_, _| {}).unwrap();
        let x = dir.join("x");
        std::fs::create_dir_all(&x).unwrap();
        extract(&zip, &x).unwrap();
        assert_eq!(std::fs::metadata(x.join(a.exe)).unwrap().len(), a.exe_bytes);
        assert_eq!(std::fs::metadata(x.join(a.harness)).unwrap().len(), a.harness_bytes);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn platform_packages_are_picked_by_their_words() {
        for n in ["@openai/codex-darwin-arm64", "opencode-darwin-arm64", "@anthropic-ai/claude-code-darwin-arm64"] {
            assert!(for_this_platform(n, "darwin", "arm64"), "{n}");
        }
        assert!(for_this_platform("npm:@openai/codex@0.164.0-darwin-arm64", "darwin", "arm64"));
        assert!(for_this_platform("@openai/codex-win32-x64", "win32", "x64"));
        assert!(for_this_platform("opencode-windows-x64", "win32", "x64"));
        for n in ["@openai/codex-darwin-x64", "@openai/codex-linux-arm64", "opencode-darwin-arm64-baseline", "x-linux-arm64-musl"] {
            assert!(!for_this_platform(n, "darwin", "arm64"), "{n}");
        }
        assert_eq!(dep_target("@openai/codex-darwin-arm64", "npm:@openai/codex@0.164.0-darwin-arm64"), ("@openai/codex".into(), "0.164.0-darwin-arm64".into()));
        assert_eq!(range_total("bytes 0-0/140709294"), Some(140709294));
        assert_eq!(range_total("bytes */*"), None);
        assert_eq!(dep_target("opencode-darwin-arm64", "1.18.31"), ("opencode-darwin-arm64".into(), "1.18.31".into()));
    }

    #[test]
    fn dir_bytes_counts_nested_files() {
        let d = std::env::temp_dir().join(format!("rv-dirbytes-{}", std::process::id()));
        std::fs::create_dir_all(d.join("a/b")).unwrap();
        std::fs::write(d.join("x"), [0u8; 10]).unwrap();
        std::fs::write(d.join("a/b/y"), [0u8; 32]).unwrap();
        assert_eq!(dir_bytes(&d), 42);
        assert_eq!(dir_bytes(&d.join("missing")), 0);
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// The registry's answer for codex: its own tarball plus this machine's
    /// native package (network). `cargo test expected_download_real -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn expected_download_real() {
        let n = expected_download("@openai/codex");
        eprintln!("codex download ≈ {} MB", n / 1_000_000);
        assert!(n > 10_000_000);
    }

    #[test]
    fn engines_ranges_give_the_lowest_node() {
        assert_eq!(min_node(">=22.19.0"), Some((22, 19, 0)));
        assert_eq!(min_node(">=20"), Some((20, 0, 0)));
        assert_eq!(min_node("^20.17.0 || >=22.9.0"), Some((20, 17, 0)));
        assert_eq!(min_node(">= 18.0.0 < 25"), Some((18, 0, 0)));
        assert_eq!(min_node("*"), None);
        assert_eq!(parse_ver("v22.14.0"), Some((22, 14, 0)));
        assert!(parse_ver("v22.14.0") < min_node(">=22.19.0"));
    }

    /// network + ~50 MB: `HOME=<tmp> <test binary> --ignored private_node`
    /// (a throwaway HOME — it installs into $HOME/.renviel/cli)
    #[test]
    #[ignore]
    fn private_node_installs_and_runs_npm_clis() {
        assert!(std::env::var("HOME").unwrap().contains("tmp"), "run with a throwaway HOME");
        install_private_node(&|done, total| eprintln!("{done}/{total}")).unwrap();
        let node = private_node().expect("node in the prefix");
        assert!(node_version(&node).unwrap() >= (22, 19, 0));
        use_private_node();
        let mut c = Command::new(&node);
        c.arg(private_npm_cli())
            .args(["install", "-g", "--no-fund", "--no-audit", "--prefix"])
            .arg(cli_prefix())
            .arg("@openai/codex");
        assert!(c.status().unwrap().success());
        let bin = if cfg!(target_os = "windows") {
            cli_prefix().join("codex.cmd")
        } else {
            cli_prefix().join("bin").join("codex")
        };
        assert!(node_script(&bin).is_some(), "codex's npm launcher is a node script");
        assert_eq!(node_gap(&bin), None);
        let mut v = Command::new(&bin);
        v.arg("--version");
        assert!(v.status().unwrap().success());
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn a_failed_download_fails_the_install() {
        // loopback port 1 refuses at once — no network involved
        let run = |line: &str| {
            Command::new("/bin/bash")
                .arg("-c")
                .arg(line)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .unwrap()
                .success()
        };
        let one_liner = "curl -fsSL http://127.0.0.1:1/install.sh | bash";
        assert!(run(one_liner), "bash on an empty script exits 0 — the old false 'installed'");
        assert!(!run(&unix_install_line(one_liner)));
        assert!(run(&unix_install_line("printf 'exit 0' | bash")));
    }

    #[test]
    fn cmd_line_keeps_quoted_paths_with_spaces() {
        let line = cmd_line(
            std::ffi::OsStr::new(r"C:\Program Files\nodejs\npm.cmd"),
            &[OsString::from("--prefix"), OsString::from(r"C:\Users\John Smith\.renviel\cli")],
        );
        // `cmd /s /c` strips only the outermost pair
        assert_eq!(line, r#"""C:\Program Files\nodejs\npm.cmd" "--prefix" "C:\Users\John Smith\.renviel\cli"""#);
    }

    #[test]
    fn merge_move_keeps_existing_packages() {
        let base = std::env::temp_dir().join(format!("rv-merge-{}", std::process::id()));
        let (src, dst) = (base.join("src"), base.join("dst"));
        std::fs::create_dir_all(src.join("lib/node_modules/npm")).unwrap();
        std::fs::write(src.join("lib/node_modules/npm/package.json"), "{}").unwrap();
        std::fs::create_dir_all(src.join("bin")).unwrap();
        std::fs::write(src.join("bin/node"), "new").unwrap();
        std::fs::create_dir_all(dst.join("lib/node_modules/opencode-ai")).unwrap();
        std::fs::create_dir_all(dst.join("bin")).unwrap();
        std::fs::write(dst.join("bin/node"), "old").unwrap();
        merge_move(&src, &dst).unwrap();
        assert!(dst.join("lib/node_modules/opencode-ai").is_dir());
        assert!(dst.join("lib/node_modules/npm/package.json").is_file());
        assert_eq!(std::fs::read_to_string(dst.join("bin/node")).unwrap(), "new");
        let _ = std::fs::remove_dir_all(&base);
    }

    /// An install a quit cut short leaves its temps; the next launch sweeps
    /// them, and leaves alone what isn't an install's and what a run started
    /// since this launch made.
    #[test]
    fn a_launch_sweeps_what_an_interrupted_install_left() {
        let base = std::env::temp_dir().join(format!("rv-sweep-{}", uuid::Uuid::new_v4().simple()));
        let (tmp, agy) = (base.join("tmp"), base.join("cli").join("antigravity-acp"));
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::create_dir_all(&agy).unwrap();
        let run = uuid::Uuid::new_v4().simple().to_string();
        let left = [
            format!("npm-cache-{run}"),
            format!("agy-models-{run}"),
            format!("agy-picture-{run}"),
            format!("node-v22.11.0-{run}"),
        ];
        for d in &left {
            std::fs::create_dir_all(tmp.join(d).join("_cacache")).unwrap();
            std::fs::write(tmp.join(d).join("_cacache").join("blob"), "x").unwrap();
        }
        let files = [format!("{run}-agy-acp-server.zip"), format!("{run}-node-v22.11.0-darwin-arm64.tar.gz")];
        for f in &files {
            std::fs::write(tmp.join(f), "zip").unwrap();
        }
        std::fs::create_dir_all(agy.join(format!("staging-{run}"))).unwrap();
        // not an install's: other features' temps, the installed agent, odd names
        let keep = ["previews", "visuals", "browser-temp", "login-codex.command", "npm-cache-mine", "node-v22.11.0", "approve-x.json"];
        for k in keep {
            std::fs::create_dir_all(tmp.join(k)).unwrap();
        }
        std::fs::create_dir_all(agy.join(ANTIGRAVITY_VERSION)).unwrap();

        // everything above predates "this launch" (wide gaps: NTFS stamps
        // new entries from a ~15.6 ms system tick)
        std::thread::sleep(Duration::from_millis(150));
        let launched = std::time::SystemTime::now();
        std::thread::sleep(Duration::from_millis(150));
        // an install that started after the launch keeps its cache
        let running = format!("npm-cache-{}", uuid::Uuid::new_v4().simple());
        std::fs::create_dir_all(tmp.join(&running)).unwrap();

        assert_eq!(sweep_install_temps_in(&tmp, &agy, launched), left.len() + files.len() + 1);
        for gone in left.iter().chain(&files) {
            assert!(!tmp.join(gone).exists(), "{gone}");
        }
        assert!(!agy.join(format!("staging-{run}")).exists());
        for k in keep {
            assert!(tmp.join(k).exists(), "{k}");
        }
        assert!(agy.join(ANTIGRAVITY_VERSION).exists());
        assert!(tmp.join(&running).exists());
        // the launch sweep leaves an hour for an install the last run left going
        assert!(ORPHAN_GRACE >= Duration::from_secs(3600));
        // nothing there at all: no error, nothing swept
        assert_eq!(sweep_install_temps_in(&base.join("none"), &base.join("none2"), launched), 0);
        let _ = std::fs::remove_dir_all(&base);
    }
}
