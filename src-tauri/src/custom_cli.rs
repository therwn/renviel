//! A CLI Renviel has no integration for, started in the side-panel terminal
//! (`term_start` with a `custom_cli` id): the person's own program, as typed
//! by hand, in the session's folder. No account isolation, no home
//! redirection, no environment stripping — the same environment as the plain
//! terminal shell, because Renviel knows nothing about this tool's login or
//! billing (the integrated CLIs get theirs through `term_cli`). The command
//! is a program and an ARGV, never a shell string: nothing is interpreted, so
//! `;`, `&&`, `$()` or quotes in an argument are plain characters. The
//! definition lives in settings (`Settings.custom_clis`), the webview only
//! names an id, and a definition that arrives from an imported file is OFF
//! until the person turns it on.

use crate::engine;
use crate::model::CustomCli;
use portable_pty::CommandBuilder;
use std::path::PathBuf;

/// entries, arguments per entry, and the longest name / command / argument
pub const MAX_CLIS: usize = 20;
pub const MAX_ARGS: usize = 30;
pub const MAX_TEXT: usize = 500;

fn plain(s: &str) -> bool {
    !s.chars().any(|c| c == '\0' || c == '\n' || c == '\r')
}

/// A command worth keeping: a program name or a full path. Not an option
/// (a leading `-`), one line, no NUL.
pub fn valid_command(command: &str) -> bool {
    !command.is_empty() && command.chars().count() <= MAX_TEXT && plain(command) && !command.starts_with('-')
}

/// What `update_settings` stores: names and commands trimmed, entries without
/// a usable command dropped, arguments kept as they are (spaces inside one
/// matter) but bounded, ids unique and never empty, the count capped.
pub fn clean(list: &mut Vec<CustomCli>) {
    let mut seen = std::collections::HashSet::new();
    list.retain_mut(|c| {
        c.name = c.name.trim().chars().take(80).collect();
        c.command = c.command.trim().to_string();
        c.id = c.id.trim().to_string();
        c.args.retain(|a| plain(a) && a.chars().count() <= MAX_TEXT);
        c.args.truncate(MAX_ARGS);
        valid_command(&c.command) && !c.id.is_empty() && seen.insert(c.id.clone())
    });
    list.truncate(MAX_CLIS);
}

/// The program to run: a path must be absolute and a file, a bare name is
/// looked up on PATH (Windows: .exe / .cmd / .bat / .com).
pub fn resolve(command: &str) -> Option<PathBuf> {
    if command.contains('/') || command.contains('\\') {
        let p = PathBuf::from(command);
        return (p.is_absolute() && p.is_file()).then_some(p);
    }
    engine::which(command)
}

/// The pty command for the entry `id` in `workdir`, or a stable code the UI
/// words (`api.ts termErrorText`): `custom-cli-unknown`, `custom-cli-off`,
/// `custom-cli-missing:<name>`.
pub fn command(list: &[CustomCli], id: &str, workdir: &str) -> Result<CommandBuilder, String> {
    let cli = list.iter().find(|c| c.id == id).ok_or("custom-cli-unknown")?;
    if !cli.enabled {
        return Err("custom-cli-off".into());
    }
    let bin = resolve(&cli.command).ok_or_else(|| format!("custom-cli-missing:{}", cli.command))?;
    // Windows npm / .cmd shims resolve to `node <script>` the way a turn runs them
    let base = engine::base_std_command(&bin);
    let mut cmd = CommandBuilder::new(base.get_program());
    cmd.args(base.get_args());
    for (k, v) in base.get_envs() {
        match v {
            Some(v) => cmd.env(k, v),
            None => cmd.env_remove(k),
        }
    }
    cmd.args(&cli.args);
    cmd.cwd(workdir);
    crate::apply_term_env(&mut cmd);
    Ok(cmd)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cli(id: &str, command: &str, args: &[&str], enabled: bool) -> CustomCli {
        CustomCli { id: id.into(), name: "Tool".into(), command: command.into(), args: args.iter().map(|a| a.to_string()).collect(), enabled }
    }

    #[test]
    fn a_command_is_a_program_not_an_option_or_several_lines() {
        for ok in ["mycli", "/usr/local/bin/mycli", "C:\\Tools\\mycli.exe", "my tool"] {
            assert!(valid_command(ok), "{ok}");
        }
        for bad in ["", "-rf", "a\nb", "a\0b", &"x".repeat(MAX_TEXT + 1)] {
            assert!(!valid_command(bad), "{bad:?}");
        }
    }

    #[test]
    fn saving_trims_drops_and_bounds() {
        let mut list = vec![
            cli("a", "  mycli  ", &["--yes", "two words", "bad\narg"], true),
            cli("a", "dup-id", &[], true),
            cli("", "no-id", &[], true),
            cli("b", "  ", &[], true),
            cli("c", "-flag", &[], true),
        ];
        list[0].name = "  My CLI  ".into();
        clean(&mut list);
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].name.as_str(), list[0].command.as_str()), ("My CLI", "mycli"));
        // an argument keeps its spaces; one with a newline is dropped
        assert_eq!(list[0].args, ["--yes", "two words"]);
        let mut many: Vec<CustomCli> = (0..MAX_CLIS + 5).map(|i| cli(&format!("i{i}"), "x", &[], true)).collect();
        many[0].args = (0..MAX_ARGS + 9).map(|i| i.to_string()).collect();
        clean(&mut many);
        assert_eq!((many.len(), many[0].args.len()), (MAX_CLIS, MAX_ARGS));
    }

    #[test]
    fn only_an_enabled_entry_with_a_program_starts() {
        let list = [cli("on", "definitely-not-installed-xyz", &[], true), cli("off", "ls", &[], false)];
        assert_eq!(command(&list, "nope", "/tmp").err().as_deref(), Some("custom-cli-unknown"));
        assert_eq!(command(&list, "off", "/tmp").err().as_deref(), Some("custom-cli-off"));
        assert_eq!(command(&list, "on", "/tmp").err().as_deref(), Some("custom-cli-missing:definitely-not-installed-xyz"));
        // a relative path is not a program
        let rel = [cli("r", "bin/tool", &[], true)];
        assert_eq!(command(&rel, "r", "/tmp").err().as_deref(), Some("custom-cli-missing:bin/tool"));
    }

    /// A real program on a pty: its arguments arrive as separate argv entries
    /// whatever characters they hold, in the session's folder, in the person's
    /// own environment (a variable the app has stays set).
    #[cfg(unix)]
    #[test]
    fn the_arguments_are_argv_not_a_shell_line() {
        use portable_pty::PtySize;
        use std::io::Read;
        use std::time::Duration;
        let dir = std::env::temp_dir().join(format!("renviel-custom-cli-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let sh = ["/bin/sh", "/usr/bin/sh"].into_iter().find(|p| std::path::Path::new(p).is_file()).unwrap();
        let evil = "a;touch pwned;$(touch pwned2)";
        let list = [cli("t", sh, &["-c", "printf '%s|%s|' \"$1\" \"$2\"; pwd", "sh", evil, "two words"], true)];
        let cmd = command(&list, "t", dir.to_str().unwrap()).unwrap();
        let pair = portable_pty::native_pty_system().openpty(PtySize { rows: 24, cols: 100, pixel_width: 0, pixel_height: 0 }).unwrap();
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut out = Vec::new();
            let _ = reader.read_to_end(&mut out);
            let _ = tx.send(out);
        });
        let out = String::from_utf8_lossy(&rx.recv_timeout(Duration::from_secs(20)).unwrap_or_default()).into_owned();
        let _ = child.wait();
        assert!(out.contains(&format!("{evil}|two words|")), "{out}");
        assert!(out.contains(dir.file_name().unwrap().to_str().unwrap()), "{out}");
        assert!(!dir.join("pwned").exists() && !dir.join("pwned2").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Runs `cmd` on a pty to its end and returns what it printed.
    #[cfg(unix)]
    fn run_on_pty(cmd: CommandBuilder) -> String {
        use portable_pty::PtySize;
        use std::io::Read;
        use std::time::Duration;
        let pair = portable_pty::native_pty_system()
            .openpty(PtySize { rows: 24, cols: 100, pixel_width: 0, pixel_height: 0 })
            .unwrap();
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut out = Vec::new();
            // the pty reports EIO once the child is gone; what came before stays
            let _ = reader.read_to_end(&mut out);
            let _ = tx.send(out);
        });
        let out = rx.recv_timeout(Duration::from_secs(30)).unwrap_or_default();
        let _ = child.kill();
        let _ = child.wait();
        String::from_utf8_lossy(&out).into_owned()
    }

    /// A real installed CLI through a custom entry (a bare name found on PATH,
    /// `--version` as the argument): skips whatever isn't installed.
    /// `cargo test custom_cli -- --ignored --nocapture`
    #[cfg(unix)]
    #[test]
    #[ignore]
    fn a_real_installed_cli_starts_through_a_custom_entry() {
        let dir = std::env::temp_dir();
        for name in ["claude", "codex", "opencode"] {
            if engine::which(name).is_none() {
                println!("{name}: not installed, skipped");
                continue;
            }
            let list = [cli("real", name, &["--version"], true)];
            let out = run_on_pty(command(&list, "real", dir.to_str().unwrap()).unwrap());
            println!("{name}: {:?}", out.trim());
            let dotted = out.split(|c: char| !(c.is_ascii_digit() || c == '.')).any(|w| {
                let parts: Vec<&str> = w.split('.').collect();
                parts.len() >= 2 && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
            });
            assert!(dotted, "{name} printed no version: {out:?}");
        }
    }
}
