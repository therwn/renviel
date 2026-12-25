//! "Open in…": a folder or file in the editor or terminal the person uses —
//! VS Code, Grok Build (Cursor until 2026-11-30), Zed, the system terminal. The Files panel's menu, the
//! explorer's context menu and ⌘K offer the ones that are installed.
//!
//! Every launch is argv only: the path is ONE argument and never part of a
//! shell string (`open -a <bundle> <path>` on macOS, the editor's own executable
//! or `wt -d <dir>` on Windows). The targets are an allowlist — the command
//! takes an id, never a program name — and what runs is found on this machine
//! (an app bundle in /Applications or ~/Applications, an install folder or a
//! PATH entry), not taken from the caller.

use serde::Serialize;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// What the UI is offered: the allowlisted id and the name to show.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct OpenTarget {
    pub id: String,
    pub name: String,
}

/// The allowlist (id, name shown). `open_in_app` accepts nothing else.
const TARGETS: [(&str, &str); 4] =
    [("vscode", "Visual Studio Code"), ("cursor", GROK_BUILD), ("zed", "Zed"), ("terminal", "Terminal")];

/// Cursor's desktop app is called Grok Build now. A new install carries that
/// name, an updated one keeps the old file name: both are looked for, and the
/// menu says the one that is on this machine. The id stays.
const GROK_BUILD: &str = "Grok Build";

/// The name the menu shows for `id` started by `l`.
fn shown_name(id: &str, name: &'static str, l: &Launcher) -> &'static str {
    match l {
        // Windows has Windows Terminal or the plain console
        Launcher::Console => "Command Prompt",
        Launcher::MacApp(p) | Launcher::Exe(p)
            if id == "cursor" && p.file_stem().is_some_and(|s| s.eq_ignore_ascii_case("cursor")) =>
        {
            "Cursor"
        }
        _ => name,
    }
}

fn target_name(id: &str) -> Option<&'static str> {
    TARGETS.iter().find(|(i, _)| *i == id).map(|(_, n)| *n)
}

/// How an installed target is started. Each OS builds only its own.
#[derive(Debug, Clone, PartialEq)]
#[allow(dead_code)]
enum Launcher {
    /// macOS: an app bundle, started with `open -a <bundle> <path>`
    MacApp(PathBuf),
    /// an executable that takes the folder / file as its argument
    Exe(PathBuf),
    /// Windows Terminal (`wt -d <dir>`)
    WindowsTerminal(PathBuf),
    /// the console of Windows without Windows Terminal: a new `cmd` window
    /// whose working directory is the folder (no path on any command line)
    Console,
}

/// A program, its arguments and where it runs — what a launcher comes to.
#[derive(Debug, Clone, PartialEq)]
struct Spec {
    program: PathBuf,
    args: Vec<OsString>,
    cwd: Option<PathBuf>,
    /// a window of its own (the Windows console)
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    new_console: bool,
}

/// `p` itself when it is a folder, else its parent folder (a terminal opens
/// in a folder).
fn folder_of(p: &Path) -> PathBuf {
    if p.is_dir() {
        p.to_path_buf()
    } else {
        p.parent().map(Path::to_path_buf).unwrap_or_else(|| p.to_path_buf())
    }
}

/// Windows Terminal reads `;` in its command line as a separator between
/// its own commands, so a folder with one in its name can't be handed to it.
fn wt_can_take(dir: &Path) -> bool {
    !dir.to_string_lossy().contains(';')
}

fn spec_for(l: &Launcher, path: &Path) -> Spec {
    match l {
        Launcher::MacApp(app) => Spec {
            program: PathBuf::from("open"),
            // Terminal RUNS a script or executable it is handed (that is how
            // the login `.command` files work), so it only ever gets a folder
            args: vec![
                "-a".into(),
                app.clone().into_os_string(),
                if app.file_name().is_some_and(|n| n == "Terminal.app") {
                    folder_of(path).into_os_string()
                } else {
                    path.as_os_str().to_owned()
                },
            ],
            cwd: None,
            new_console: false,
        },
        Launcher::Exe(exe) => Spec { program: exe.clone(), args: vec![path.as_os_str().to_owned()], cwd: None, new_console: false },
        Launcher::WindowsTerminal(wt) => {
            let dir = folder_of(path);
            if wt_can_take(&dir) {
                Spec { program: wt.clone(), args: vec!["-d".into(), dir.into_os_string()], cwd: None, new_console: false }
            } else {
                spec_for(&Launcher::Console, path)
            }
        }
        Launcher::Console => Spec {
            program: PathBuf::from(std::env::var_os("COMSPEC").unwrap_or_else(|| "cmd.exe".into())),
            // /D: no AutoRun (it could `cd` away); /K: stay open
            args: vec!["/D".into(), "/K".into()],
            cwd: Some(folder_of(path)),
            new_console: true,
        },
    }
}

fn command_for(spec: &Spec) -> Command {
    let mut c = Command::new(&spec.program);
    c.args(&spec.args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // a terminal opened here sees the PATH an install changed since launch
    crate::engine::give_path(&mut c);
    if let Some(d) = &spec.cwd {
        c.current_dir(d);
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        if spec.new_console {
            c.creation_flags(CREATE_NEW_CONSOLE);
        } else {
            crate::engine::no_console_window_std(&mut c);
        }
    }
    c
}

/* ------------------------------------------------------------ macOS */

/// The first `<root>/<bundle>` that exists, by the order of the names first.
#[cfg_attr(target_os = "windows", allow(dead_code))]
fn find_app(roots: &[PathBuf], bundles: &[&str]) -> Option<PathBuf> {
    bundles.iter().flat_map(|b| roots.iter().map(move |r| r.join(b))).find(|p| p.is_dir())
}

#[cfg_attr(target_os = "windows", allow(dead_code))]
fn mac_bundles(id: &str) -> Option<&'static [&'static str]> {
    match id {
        "vscode" => Some(&["Visual Studio Code.app"]),
        "cursor" => Some(&["Grok Build.app", "Cursor.app"]),
        "zed" => Some(&["Zed.app"]),
        "terminal" => Some(&["Terminal.app"]),
        _ => None,
    }
}

#[cfg_attr(target_os = "windows", allow(dead_code))]
fn mac_roots() -> Vec<PathBuf> {
    let mut roots = vec![PathBuf::from("/Applications")];
    if let Some(h) = dirs::home_dir() {
        roots.push(h.join("Applications"));
    }
    // Terminal lives with the system's utilities
    roots.push(PathBuf::from("/System/Applications/Utilities"));
    roots.push(PathBuf::from("/Applications/Utilities"));
    roots
}

/* ---------------------------------------------------------- Windows */

/// An editor's executable from its command-line shim: `…\Microsoft VS
/// Code\bin\code.cmd` → `…\Microsoft VS Code\Code.exe`, Cursor's
/// `…\cursor\resources\app\bin\cursor.cmd` → `…\cursor\Cursor.exe`: the first
/// folder above the shim that holds `exe_name`. (Starting the .exe skips cmd
/// altogether.)
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn exe_above_shim(shim: &Path, exe_name: &str, exists: &dyn Fn(&Path) -> bool) -> Option<PathBuf> {
    shim.ancestors().skip(1).take(4).map(|d| d.join(exe_name)).find(|p| exists(p))
}

/// Where each editor installs on Windows (per user, per machine), as paths
/// under the environment's `LOCALAPPDATA`, `ProgramFiles` and
/// `ProgramFiles(x86)`.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn windows_install_candidates(id: &str, local: Option<&Path>, pf: Option<&Path>, pf86: Option<&Path>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut add = |base: Option<&Path>, rel: &str| {
        if let Some(b) = base {
            out.push(b.join(rel));
        }
    };
    match id {
        "vscode" => {
            add(local, r"Programs\Microsoft VS Code\Code.exe");
            add(pf, r"Microsoft VS Code\Code.exe");
            add(pf86, r"Microsoft VS Code\Code.exe");
        }
        "cursor" => {
            for exe in [r"Grok Build\Grok Build.exe", r"cursor\Grok Build.exe", r"cursor\Cursor.exe"] {
                add(local, &format!(r"Programs\{exe}"));
                add(pf, exe);
            }
        }
        "zed" => {
            add(local, r"Programs\Zed\Zed.exe");
            add(pf, r"Zed\Zed.exe");
        }
        _ => {}
    }
    out
}

/// The PATH names that find an editor on Windows (its shim or exe), and what
/// its executable may be called.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn windows_path_names(id: &str) -> Option<(&'static [&'static str], &'static [&'static str])> {
    match id {
        "vscode" => Some((&["code"], &["Code.exe"])),
        "cursor" => Some((&["grok-build", "cursor"], &["Grok Build.exe", "Cursor.exe"])),
        "zed" => Some((&["zed"], &["Zed.exe"])),
        _ => None,
    }
}

/* ----------------------------------------------------------- locate */

/// How `id` starts on this machine, None when it isn't installed.
fn locate(id: &str) -> Option<Launcher> {
    #[cfg(not(target_os = "windows"))]
    {
        find_app(&mac_roots(), mac_bundles(id)?).map(Launcher::MacApp)
    }
    #[cfg(target_os = "windows")]
    {
        if id == "terminal" {
            return Some(crate::engine::which("wt").map(Launcher::WindowsTerminal).unwrap_or(Launcher::Console));
        }
        let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
        let (local, pf, pf86) = (env("LOCALAPPDATA"), env("ProgramFiles"), env("ProgramFiles(x86)"));
        let cands = windows_install_candidates(id, local.as_deref(), pf.as_deref(), pf86.as_deref());
        if let Some(exe) = cands.into_iter().find(|p| p.is_file()) {
            return Some(Launcher::Exe(exe));
        }
        // on PATH: the shim (code.cmd …) → the .exe next to it, else the shim itself
        let (names, exes) = windows_path_names(id)?;
        let found = names.iter().find_map(|n| crate::engine::which(n))?;
        let is_shim = found.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
        if is_shim {
            let exe = exes.iter().find_map(|e| exe_above_shim(&found, e, &|p| p.is_file()));
            Some(Launcher::Exe(exe.unwrap_or(found)))
        } else {
            Some(Launcher::Exe(found))
        }
    }
}

/* --------------------------------------------------------- commands */

/// The targets that are installed here, in the allowlist's order.
#[tauri::command(async)]
pub fn detect_open_targets() -> Vec<OpenTarget> {
    TARGETS
        .iter()
        .filter_map(|(id, name)| {
            let launcher = locate(id)?;
            Some(OpenTarget { id: (*id).into(), name: shown_name(id, name, &launcher).into() })
        })
        .collect()
}

/// Opens `path` (a folder or a file) in the target — an id from the allowlist.
/// The terminal takes the folder (a file's parent).
#[tauri::command(async)]
pub fn open_in_app(path: String, target: String) -> Result<(), String> {
    let name = target_name(&target).ok_or_else(|| format!("unknown target: {target}"))?;
    let p = Path::new(&path);
    // absolute (never starts with `-`, so no program reads it as an option)
    // and without Windows' `\\?\` spelling, which editors and consoles refuse
    let abs = crate::plain_path(&p.canonicalize().map_err(|_| "not found".to_string())?);
    let launcher = locate(&target).ok_or_else(|| format!("{name} isn't installed"))?;
    let spec = spec_for(&launcher, &abs);
    let mut child = command_for(&spec).spawn().map_err(|e| format!("{}: {e}", spec.program.display()))?;
    // reap it (`open` ends at once): no zombie until the app quits
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("renviel-open-in-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn only_the_allowlisted_targets_are_known() {
        let ids: Vec<&str> = TARGETS.iter().map(|(i, _)| *i).collect();
        assert_eq!(ids, ["vscode", "cursor", "zed", "terminal"]);
        assert_eq!(target_name("cursor"), Some("Grok Build"));
        // a program name, a path, an option, nothing
        for bad in ["code", "/bin/sh", "-a", "", "VSCODE", "vscode ", "terminal; rm -rf /"] {
            assert_eq!(target_name(bad), None, "{bad:?}");
            assert!(open_in_app("/tmp".into(), bad.into()).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_path_that_isnt_there_is_refused_before_anything_starts() {
        let e = open_in_app("/definitely/not/here/renviel".into(), "vscode".into()).unwrap_err();
        assert_eq!(e, "not found");
    }

    #[test]
    fn mac_apps_are_found_in_the_search_folders() {
        let root = tmp("apps");
        let (a, b) = (root.join("A"), root.join("B"));
        std::fs::create_dir_all(a.join("Cursor.app")).unwrap();
        std::fs::create_dir_all(b.join("Visual Studio Code.app")).unwrap();
        // a file named like a bundle isn't one
        std::fs::write(a.join("Zed.app"), "x").unwrap();
        let roots = vec![a.clone(), b.clone()];
        assert_eq!(find_app(&roots, mac_bundles("cursor").unwrap()), Some(a.join("Cursor.app")));
        assert_eq!(find_app(&roots, &["Visual Studio Code.app"]), Some(b.join("Visual Studio Code.app")));
        assert_eq!(find_app(&roots, &["Zed.app"]), None);
        assert_eq!(mac_bundles("terminal"), Some(["Terminal.app"].as_slice()));
        assert_eq!(mac_bundles("rm"), None);
        // the new name wins, wherever it is, and the menu says what is there
        let said = |p: PathBuf| shown_name("cursor", GROK_BUILD, &Launcher::MacApp(p));
        assert_eq!(said(a.join("Cursor.app")), "Cursor");
        std::fs::create_dir_all(b.join("Grok Build.app")).unwrap();
        let found = find_app(&roots, mac_bundles("cursor").unwrap()).unwrap();
        assert_eq!(found, b.join("Grok Build.app"));
        assert_eq!(said(found), "Grok Build");
        assert_eq!(shown_name("zed", "Zed", &Launcher::MacApp("/Applications/Zed.app".into())), "Zed");
        assert_eq!(shown_name("terminal", "Terminal", &Launcher::Console), "Command Prompt");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The path is one argument, whatever it holds — no launcher builds a
    /// command line out of it.
    #[test]
    fn launches_are_argv_and_never_a_shell_string() {
        let nasty = Path::new(r#"/Users/o'neil/"Projects" & more/a b;c $(x).ts"#);
        let mac = spec_for(&Launcher::MacApp("/Applications/Cursor.app".into()), nasty);
        assert_eq!(mac.program, Path::new("open"));
        assert_eq!(mac.args, [OsString::from("-a"), "/Applications/Cursor.app".into(), nasty.as_os_str().to_owned()]);
        let exe = spec_for(&Launcher::Exe(r"C:\Users\R&D\Code.exe".into()), nasty);
        assert_eq!(exe.program, Path::new(r"C:\Users\R&D\Code.exe"));
        assert_eq!(exe.args, [nasty.as_os_str().to_owned()]);
        assert!(!exe.new_console && exe.cwd.is_none());
        // what std::process::Command will really run
        let c = command_for(&mac);
        assert_eq!(c.get_program(), "open");
        let argv: Vec<&std::ffi::OsStr> = c.get_args().collect();
        assert_eq!(argv.len(), 3);
        assert_eq!(argv[2], nasty.as_os_str());
    }

    #[test]
    fn a_terminal_opens_in_the_folder_even_for_a_file() {
        let dir = tmp("term");
        let file = dir.join("a b.txt");
        std::fs::write(&file, "x").unwrap();
        let wt = Launcher::WindowsTerminal(r"C:\Windows\wt.exe".into());
        for p in [&dir, &file] {
            let s = spec_for(&wt, p);
            assert_eq!(s.program, Path::new(r"C:\Windows\wt.exe"));
            assert_eq!(s.args, [OsString::from("-d"), dir.clone().into_os_string()]);
        }
        // the console: a window of its own, working directory = the folder, no path in the arguments
        let c = spec_for(&Launcher::Console, &file);
        assert!(c.new_console);
        assert_eq!(c.cwd.as_deref(), Some(dir.as_path()));
        assert_eq!(c.args, [OsString::from("/D"), "/K".into()]);
        // macOS: Terminal RUNS a file it is handed, so it gets the folder
        let mac = spec_for(&Launcher::MacApp("/System/Applications/Utilities/Terminal.app".into()), &dir);
        assert_eq!(mac.args[2], dir.as_os_str());
        let mac = spec_for(&Launcher::MacApp("/System/Applications/Utilities/Terminal.app".into()), &file);
        assert_eq!(mac.args[2], dir.as_os_str());
        // an editor does get the file itself
        let ed = spec_for(&Launcher::MacApp("/Applications/Cursor.app".into()), &file);
        assert_eq!(ed.args[2], file.as_os_str());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn windows_terminal_cant_take_a_semicolon_so_the_console_does() {
        let dir = tmp("semi").join("a;b");
        std::fs::create_dir_all(&dir).unwrap();
        let s = spec_for(&Launcher::WindowsTerminal(r"C:\wt.exe".into()), &dir);
        assert!(s.new_console, "{s:?}");
        assert_eq!(s.cwd.as_deref(), Some(dir.as_path()));
        assert!(!wt_can_take(&dir) && wt_can_take(Path::new(r"C:\Users\R&D\proj")));
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    #[test]
    fn an_editors_exe_is_found_next_to_its_shim() {
        // paths spelled with the host's separators, the way the real ones are
        let p = |parts: &[&str]| parts.iter().fold(PathBuf::from("C:"), |a, s| a.join(s));
        let code_exe = p(&["Users", "u", "AppData", "Local", "Programs", "Microsoft VS Code", "Code.exe"]);
        let cursor_exe = p(&["Users", "u", "AppData", "Local", "Programs", "cursor", "Cursor.exe"]);
        let present = [code_exe.clone(), cursor_exe.clone()];
        let exists = |x: &Path| present.iter().any(|y| y == x);
        // bin/code.cmd: one folder up
        let code = p(&["Users", "u", "AppData", "Local", "Programs", "Microsoft VS Code", "bin", "code.cmd"]);
        assert_eq!(exe_above_shim(&code, "Code.exe", &exists), Some(code_exe));
        // cursor's shim sits three folders deep (resources/app/bin/cursor.cmd)
        let cursor = p(&["Users", "u", "AppData", "Local", "Programs", "cursor", "resources", "app", "bin", "cursor.cmd"]);
        assert_eq!(exe_above_shim(&cursor, "Cursor.exe", &exists), Some(cursor_exe));
        // not there: the caller falls back to the shim itself
        assert_eq!(exe_above_shim(&code, "Zed.exe", &exists), None);
    }

    #[test]
    fn windows_install_folders_follow_the_environment() {
        let local = Path::new(r"C:\Users\u\AppData\Local");
        let pf = Path::new(r"C:\Program Files");
        let c = windows_install_candidates("vscode", Some(local), Some(pf), None);
        assert_eq!(
            c,
            [
                local.join(r"Programs\Microsoft VS Code\Code.exe"),
                pf.join(r"Microsoft VS Code\Code.exe"),
            ]
        );
        assert_eq!(
            windows_install_candidates("cursor", Some(local), None, None),
            [r"Grok Build\Grok Build.exe", r"cursor\Grok Build.exe", r"cursor\Cursor.exe"].map(|e| local.join(format!(r"Programs\{e}")))
        );
        assert_eq!(windows_install_candidates("zed", None, None, None), Vec::<PathBuf>::new());
        assert!(windows_install_candidates("terminal", Some(local), Some(pf), None).is_empty());
        assert_eq!(windows_path_names("vscode"), Some((["code"].as_slice(), ["Code.exe"].as_slice())));
        assert_eq!(windows_path_names("terminal"), None);
    }

    /// Reads this machine: only allowlisted ids come back, in the allowlist's
    /// order, and a Mac always has its Terminal.
    #[test]
    fn detection_reports_allowlisted_targets_only() {
        let found = detect_open_targets();
        println!("installed here: {found:?}");
        assert!(found.iter().all(|t| target_name(&t.id).is_some()), "{found:?}");
        if cfg!(target_os = "macos") {
            assert!(found.iter().any(|t| t.id == "terminal" && t.name == "Terminal"), "{found:?}");
        }
        let order: Vec<&str> = TARGETS.iter().map(|(i, _)| *i).collect();
        let at = |id: &str| order.iter().position(|x| *x == id);
        assert!(found.windows(2).all(|w| at(&w[0].id) < at(&w[1].id)), "{found:?}");
    }
}
