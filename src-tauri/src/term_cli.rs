//! An account's own CLI in the side-panel terminal (`term_start` with a
//! `profile_id`): its interactive UI (the TUI) in the session's folder, on the
//! same pseudo-terminal the login shell uses — as the SAME account a turn runs
//! as. Same binary (`engine::resolve_binary`, Windows shims through
//! `base_std_command`), same environment (`engine::cli_env_ops`: the profile's
//! home, its fixed env, the billing / auth strip), same refusals as a turn
//! (an API-key account without "Allow API-key billing", a sign-in this OS
//! can't make, a missing CLI or key). The terminal ends when the CLI exits.
//!
//! No MCP files are written and no argument is added: this is the CLI as the
//! person would start it by hand, only as that account.

use crate::engine::{self, EnvOp};
use crate::model::{Profile, Settings};
use portable_pty::CommandBuilder;
use std::path::Path;

/// `ops` on the builder, in order — what the process inherited first, then
/// the profile's changes (a `Remove` wins over what the app was started with).
pub fn apply_env(cmd: &mut CommandBuilder, ops: Vec<EnvOp>) {
    for op in ops {
        match op {
            EnvOp::Set(k, v) => cmd.env(k, v),
            EnvOp::Remove(k) => cmd.env_remove(k),
        }
    }
}

/// The pty command for `bin` as `profile`: its argv (the Windows `.cmd` shim
/// resolved to `node <script>` / the packaged exe, the way a turn runs it)
/// then `args`, in `workdir`, with the profile's environment and a terminal's
/// (`TERM`, colours, a UTF-8 locale).
pub fn build(profile: &Profile, settings: &Settings, bin: &Path, workdir: &str, args: &[&str]) -> CommandBuilder {
    let base = engine::base_std_command(bin);
    let mut cmd = CommandBuilder::new(base.get_program());
    cmd.args(base.get_args());
    // what the resolution itself sets (PATH, `NO_CWD_EXE_SEARCH` for a batch shim)
    for (k, v) in base.get_envs() {
        match v {
            Some(v) => cmd.env(k, v),
            None => cmd.env_remove(k),
        }
    }
    cmd.args(args);
    cmd.cwd(workdir);
    apply_env(&mut cmd, engine::cli_env_ops(profile, settings));
    crate::apply_term_env(&mut cmd);
    cmd
}

/// The terminal command for `profile`, or why it can't run. Errors are the
/// words a turn gives, or stable codes the UI words (`api.ts termErrorText`):
/// `sign-in-unsupported:<provider>`, `cli-missing:<provider>`.
pub fn command(profile: &Profile, settings: &Settings, workdir: &str, args: &[&str]) -> Result<CommandBuilder, String> {
    // Antigravity's agent speaks ACP on stdin; it has no terminal interface
    if profile.provider == crate::model::Provider::Antigravity {
        return Err("terminal-unsupported:antigravity".into());
    }
    // kiro on Windows keeps its login outside the profile: it can't be this account
    if !profile.provider.sign_in_supported() {
        return Err(format!("sign-in-unsupported:{}", profile.provider.as_str()));
    }
    // an API-key account bills per token: the same refusal (and words) as a turn
    crate::api_billing_guard(settings, profile)?;
    let bin = engine::resolve_binary(profile.provider, settings)
        .ok_or_else(|| format!("cli-missing:{}", profile.provider.as_str()))?;
    // not while Settings → Models is replacing it (cli_updates.rs)
    crate::installer::refuse_if_busy(profile.provider)?;
    if let Some((need, have)) = crate::installer::node_gap(&bin) {
        return Err(format!(
            "{} needs Node.js {need} or newer (found {have}). Open Settings → Models and click Install — \
             Renviel sets up a newer Node.js for it.",
            profile.provider.binary_name()
        ));
    }
    Ok(build(profile, settings, &bin, workdir, args))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Provider;
    use std::ffi::OsString;
    use std::path::PathBuf;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("renviel-term-cli-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn profile(provider: Provider, home: &Path) -> Profile {
        Profile {
            id: format!("p-{}", provider.as_str()),
            provider,
            label: "Work".into(),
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

    /// For every provider, what a turn would change in the environment is what
    /// the terminal's builder holds — set, or removed from what the app
    /// inherited — with and without API billing.
    #[test]
    fn the_terminal_gets_the_environment_a_turn_gets() {
        let home = tmp("env");
        for allow in [false, true] {
            let settings = Settings { allow_api_billing: allow, ..Settings::default() };
            for provider in Provider::all() {
                let p = profile(*provider, &home);
                let mut cmd = CommandBuilder::new("/bin/true");
                // what the app inherited: every variable that matters is there
                for v in provider.billing_env_vars().iter().chain(provider.auth_env_vars()) {
                    cmd.env(v, "inherited");
                }
                let ops = engine::cli_env_ops(&p, &settings);
                apply_env(&mut cmd, ops.clone());
                for op in &ops {
                    match op {
                        EnvOp::Set(k, v) => assert_eq!(cmd.get_env(k), Some(v.as_os_str()), "{provider:?} {k}"),
                        // (a Set after a Remove brings it back: an endpoint's own variables)
                        EnvOp::Remove(k) => {
                            let set_again = ops.iter().any(|o| matches!(o, EnvOp::Set(s, _) if s == k));
                            assert!(set_again || cmd.get_env(k).is_none(), "{provider:?} still has {k}");
                        }
                    }
                }
                // the profile's own home is always among them
                for var in provider.home_envs() {
                    assert_eq!(cmd.get_env(var), Some(home.as_os_str()), "{provider:?} {var}");
                }
                // login tokens never ride along; API keys only when billing is allowed
                for v in provider.auth_env_vars() {
                    assert!(cmd.get_env(v).is_none(), "{provider:?} keeps {v}");
                }
                for v in provider.billing_env_vars() {
                    assert_eq!(cmd.get_env(v).is_some(), allow, "{provider:?} {v} (allow billing = {allow})");
                }
            }
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn the_cli_runs_in_the_session_folder_as_a_terminal_program() {
        let home = tmp("argv");
        let work = tmp("argv-work");
        let p = profile(Provider::Codex, &home);
        let cmd = build(&p, &Settings::default(), Path::new("/usr/local/bin/codex"), work.to_str().unwrap(), &["--version"]);
        let argv: Vec<OsString> = cmd.get_argv().clone();
        // (on Windows an npm shim becomes `node <script>`; elsewhere the binary itself)
        assert_eq!(argv.last(), Some(&OsString::from("--version")));
        if !cfg!(target_os = "windows") {
            assert_eq!(argv, [OsString::from("/usr/local/bin/codex"), "--version".into()]);
        }
        assert_eq!(cmd.get_cwd().map(|c| c.as_os_str()), Some(work.as_os_str()));
        assert_eq!(cmd.get_env("TERM"), Some(std::ffi::OsStr::new("xterm-256color")));
        assert_eq!(cmd.get_env("COLORTERM"), Some(std::ffi::OsStr::new("truecolor")));
        assert_eq!(cmd.get_env("CODEX_HOME"), Some(home.as_os_str()));
        // no argument is added: the interactive UI, as typed by hand
        let bare = build(&p, &Settings::default(), Path::new("/usr/local/bin/codex"), "/tmp", &[]);
        if !cfg!(target_os = "windows") {
            assert_eq!(bare.get_argv(), &vec![OsString::from("/usr/local/bin/codex")]);
        }
        let _ = std::fs::remove_dir_all(&home);
        let _ = std::fs::remove_dir_all(&work);
    }

    #[test]
    fn an_api_key_account_is_refused_with_the_words_a_turn_uses() {
        let home = tmp("apikey");
        std::fs::write(home.join("auth.json"), r#"{"OPENAI_API_KEY":"sk-test"}"#).unwrap();
        let p = profile(Provider::Codex, &home);
        let err = command(&p, &Settings::default(), "/tmp", &[]).expect_err("refused");
        assert!(err.contains("signed in with an API key") && err.contains("Allow API-key billing"), "{err}");
        assert_eq!(err, crate::api_billing_guard(&Settings::default(), &p).unwrap_err());
        // allowed in Settings: it gets as far as looking for the binary
        let allowed = Settings { allow_api_billing: true, ..Settings::default() };
        match command(&p, &allowed, "/tmp", &[]) {
            Ok(_) => {}
            Err(e) => assert!(e.starts_with("cli-missing:codex") || e.contains("Node.js"), "{e}"),
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_missing_cli_is_refused_by_code() {
        let home = tmp("pi");
        let p = profile(Provider::Pi, &home);
        let mut st = Settings::default();
        st.bins.insert("pi".into(), "/nonexistent/pi".into());
        if let Err(e) = command(&p, &st, "/tmp", &[]) {
            // the code the UI turns into the install offer
            assert!(e == "cli-missing:pi" || e.starts_with("sign-in-unsupported:"), "{e}");
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    /// The environment a REAL pty child receives, through the same builder
    /// `term_start` spawns: the profile's home is there, an inherited key and
    /// token are gone (macOS / Unix: `env` prints it).
    #[cfg(unix)]
    #[test]
    fn a_real_pty_child_sees_the_profiles_environment() {
        let home = tmp("pty-env");
        let p = profile(Provider::Codex, &home);
        let mut cmd = build(&p, &Settings::default(), Path::new("/usr/bin/env"), home.to_str().unwrap(), &[]);
        // as if the app had been started with them (the builder starts from its own environment)
        cmd.env("OPENAI_API_KEY", "leak-key");
        cmd.env("CODEX_API_KEY", "leak-token");
        apply_env(&mut cmd, engine::cli_env_ops(&p, &Settings::default()));
        let out = run_on_pty(cmd);
        assert!(out.contains(&format!("CODEX_HOME={}", home.display())), "{out}");
        assert!(out.contains("TERM=xterm-256color"), "{out}");
        assert!(!out.contains("OPENAI_API_KEY") && !out.contains("CODEX_API_KEY") && !out.contains("leak-"), "{out}");
        let _ = std::fs::remove_dir_all(&home);
    }

    /// digits, a dot, digits
    #[cfg(unix)]
    fn has_version(line: &str) -> bool {
        let b = line.as_bytes();
        b.windows(3).any(|w| w[0].is_ascii_digit() && w[1] == b'.' && w[2].is_ascii_digit())
    }

    /// Really starts each provider's installed CLI through `command` — the path
    /// `term_start` takes — as a throw-away profile, with `--version` (a CLI
    /// that isn't installed here is skipped). Prints what each said.
    #[cfg(unix)]
    #[test]
    fn real_clis_start_through_the_terminal_path() {
        let settings = Settings { allow_api_billing: true, ..Settings::default() };
        let mut ran = 0;
        for provider in Provider::all() {
            let home = tmp(&format!("real-{}", provider.as_str()));
            let p = profile(*provider, &home);
            let cmd = match command(&p, &settings, home.to_str().unwrap(), &["--version"]) {
                Ok(c) => c,
                Err(e) => {
                    println!("{:>8}: skipped ({e})", provider.as_str());
                    let _ = std::fs::remove_dir_all(&home);
                    continue;
                }
            };
            let out = run_on_pty(cmd);
            // a line with a version number in it (some CLIs print a notice first)
            let line = out.lines().map(str::trim).find(|l| has_version(l)).map(str::to_string);
            println!("{:>8}: {}", provider.as_str(), line.as_deref().unwrap_or("(none)"));
            assert!(line.is_some(), "{}: no version in {out:?}", provider.as_str());
            ran += 1;
            let _ = std::fs::remove_dir_all(&home);
        }
        println!("{ran} CLIs answered --version through term_cli::command");
    }
}
