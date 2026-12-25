//! The skills and slash commands Claude Code offers an account (read from its
//! `system/init` line; claude 2.1.289):
//!
//! * `skills` — the user-invocable skills: bundled ones, the account's own
//!   (`$CLAUDE_CONFIG_DIR/skills`), the project's (`.claude/skills`), plugins';
//! * `slash_commands` — those plus the built-in commands and `.claude/commands`
//!   files that work without a terminal;
//! * `terminal_slash_commands` — built-ins that are listed but need a terminal.
//!
//! In `claude -p` a prompt that starts with `/<name>` runs it: a skill or a
//! command file expands (the model gets `<command-name>` and the file's body
//! with the arguments), a built-in runs its own code (`/compact`, `/context`,
//! `/usage`), and a name that matches nothing goes to the model as plain text
//! with a note. Probed with the real binary: the expansion needs the message to
//! START with the command, so `run_turn` leaves a command message bare
//! ([`starts_with_command`]).
//!
//! The composer's `/` menu lists them. Only the ones that do work are offered:
//! the CLI's list also holds commands that change the account's own settings
//! (`/model`, `/effort`, `/config`, `/output-style`: they would silently move
//! what Renviel's pickers show), reset or end the conversation, or need a
//! person at a terminal. The lists are kept per account in
//! `~/.renviel/claude-commands.json` — what the last turn saw; a stale list
//! only costs a missing or an extra row.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;

/// Names the menu never offers, though the CLI lists them (headless runs
/// them, or answers "isn't available in this environment", or they need a
/// terminal): settings of the account the pickers own (`model`, `effort`,
/// `fast`, `config`, `output-style`, `autocompact`, `color`, `focus`),
/// permissions and hooks (`permissions`, `update-config`,
/// `fewer-permission-prompts`, `auto-mode-setup`, `hooks`), the conversation's
/// own life (`clear`, `resume`, `rename`, `exit`), the account (`login`,
/// `logout`, `mcp`, `plugin`), loops that outlive the turn (`loop`,
/// `schedule`, `goal` — Renviel has its own `/goal`) and what only makes
/// sense in a terminal (`help`, `status`, `doctor`, `vim`, `theme`, `ide`…).
const DENIED: &[&str] = &[
    "add-dir", "agents", "auto-mode-setup", "autocompact", "bug", "clear", "color", "config", "doctor",
    "effort", "exit", "fast", "feedback", "fewer-permission-prompts", "focus", "goal", "heapdump",
    "help", "hooks", "ide", "install-github-app", "list-agents", "login", "logout", "loop", "mcp",
    "memory", "model", "output-style", "permissions", "plugin", "plugins", "quit", "reload-plugins",
    "reload-skills", "rename", "resume", "schedule", "status", "terminal-setup", "theme", "update-config",
    "upgrade", "vim",
];

/// A command name that can sit in a draft: plain words (`plugin:skill` too).
pub fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    name.len() <= 64
        && chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ':' | '.'))
        && !name.contains("__")
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
struct Entry {
    skills: Vec<String>,
    commands: Vec<String>,
    terminal: Vec<String>,
}

type File = BTreeMap<String, Entry>;

/// one reader-writer at a time (turns of several accounts end together)
static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn path() -> PathBuf {
    crate::store::app_dir().join("claude-commands.json")
}

fn load() -> File {
    crate::store::read_json(&path()).unwrap_or_default()
}

fn store(file: &File) {
    let _ = crate::store::create_private_dir(&crate::store::app_dir());
    if let Err(e) = crate::store::try_write_json(&path(), file) {
        crate::store::log_error(&e);
    }
}

/// Keeps what an account's CLI listed; written only when it changed (every
/// turn, and every wake-up of a turn, prints it).
pub fn remember(profile_id: &str, skills: &[String], commands: &[String], terminal: &[String]) {
    let clean = |l: &[String]| -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for n in l.iter().map(|s| s.trim()).filter(|n| valid_name(n)) {
            if out.len() < 300 && !out.iter().any(|o| o == n) {
                out.push(n.to_string());
            }
        }
        out
    };
    let entry = Entry { skills: clean(skills), commands: clean(commands), terminal: clean(terminal) };
    if entry.commands.is_empty() && entry.skills.is_empty() {
        return;
    }
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut file = load();
    if file.get(profile_id) == Some(&entry) {
        return;
    }
    file.insert(profile_id.to_string(), entry);
    store(&file);
}

/// A removed account's list goes with it.
pub fn forget(profile_id: &str) {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut file = load();
    if file.remove(profile_id).is_some() {
        store(&file);
    }
}

/// One row of the composer's `/` menu.
#[derive(Serialize, Clone, PartialEq, Debug)]
pub struct ClaudeCommand {
    pub name: String,
    /// a skill (bundled, the account's, the project's, a plugin's) rather than
    /// a built-in command or a command file
    pub skill: bool,
}

fn offered(e: &Entry) -> Vec<ClaudeCommand> {
    let mut out: Vec<ClaudeCommand> = Vec::new();
    // `slash_commands` is the whole surface; `skills` only says which are skills
    for name in e.commands.iter().chain(e.skills.iter()) {
        let bare = name.rsplit(':').next().unwrap_or(name);
        if !valid_name(name)
            || DENIED.contains(&bare)
            || e.terminal.iter().any(|t| t == name)
            || out.iter().any(|c| &c.name == name)
        {
            continue;
        }
        out.push(ClaudeCommand { name: name.clone(), skill: e.skills.contains(name) });
    }
    // skills first, each group in the CLI's own order
    out.sort_by_key(|c| !c.skill);
    out
}

/// What the account's CLI last offered that the menu lists (empty until a
/// turn of the account has run).
pub fn list(profile_id: &str) -> Vec<ClaudeCommand> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load().get(profile_id).map(offered).unwrap_or_default()
}

/// The message starts with a `/command` the CLI would run: a slash, a name of
/// plain words, then a space or the end. A path (`/usr/bin/env`, `/tmp/x`)
/// is not one.
pub fn starts_with_command(text: &str) -> bool {
    let t = text.trim_start();
    let Some(rest) = t.strip_prefix('/') else { return false };
    let name: String = rest.chars().take_while(|c| !c.is_whitespace()).collect();
    valid_name(&name) && rest[name.len()..].chars().next().is_none_or(char::is_whitespace)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(l: &[&str]) -> Vec<String> {
        l.iter().map(|x| x.to_string()).collect()
    }

    /// the lists of the capture (claude 2.1.289, an account with one own
    /// skill and the project's `ship-it` command file)
    fn capture() -> Entry {
        Entry {
            skills: s(&["probe-skill", "deep-research", "dataviz", "update-config", "verify", "debug", "code-review", "simplify", "batch", "fewer-permission-prompts", "doctor", "loop", "claude-api", "workflow-authoring", "run", "run-skill-generator", "plugin-authoring"]),
            commands: s(&["probe-skill", "ship-it", "deep-research", "dataviz", "update-config", "verify", "debug", "code-review", "simplify", "batch", "fewer-permission-prompts", "doctor", "loop", "claude-api", "workflow-authoring", "run", "run-skill-generator", "plugin-authoring", "agents", "auto-mode-setup", "autocompact", "clear", "color", "compact", "config", "output-style", "context", "effort", "fast", "focus", "heapdump", "init", "mcp", "model", "__remote-workflow", "workflow-launch-exec", "reload-plugins", "reload-skills", "rename", "security-review", "usage", "insights", "recap", "goal", "list-agents", "team-onboarding"]),
            terminal: s(&["doctor", "color", "focus", "reload-plugins"]),
        }
    }

    #[test]
    fn the_menu_lists_what_works_and_nothing_that_changes_the_account() {
        let names: Vec<String> = offered(&capture()).into_iter().map(|c| c.name).collect();
        for want in ["probe-skill", "code-review", "simplify", "ship-it", "compact", "context", "usage", "init", "security-review", "recap", "insights"] {
            assert!(names.iter().any(|n| n == want), "{want} is missing from {names:?}");
        }
        for banned in [
            "model", "effort", "fast", "config", "output-style", "mcp", "clear", "rename", "goal", "loop", "doctor", "color",
            "focus", "reload-plugins", "update-config", "fewer-permission-prompts", "auto-mode-setup", "agents",
            "__remote-workflow", "login", "help",
        ] {
            assert!(!names.iter().any(|n| n == banned), "{banned} must not be offered");
        }
        // skills first
        let c = offered(&capture());
        assert!(c[0].skill && c.iter().find(|c| c.name == "compact").is_some_and(|c| !c.skill));
        assert!(c.iter().find(|c| c.name == "ship-it").is_some_and(|c| !c.skill), "a command file is no skill");
        let first_non_skill = c.iter().position(|c| !c.skill).unwrap();
        assert!(c[first_non_skill..].iter().all(|c| !c.skill));
    }

    #[test]
    fn a_plugins_skill_is_judged_by_its_own_name() {
        let e = Entry { skills: s(&["acme:review", "acme:model"]), commands: s(&["acme:review", "acme:model"]), terminal: vec![] };
        let names: Vec<String> = offered(&e).into_iter().map(|c| c.name).collect();
        assert_eq!(names, ["acme:review"]);
    }

    #[test]
    fn names_are_plain_words() {
        assert!(valid_name("code-review") && valid_name("acme:review") && valid_name("v1.2"));
        assert!(!valid_name("") && !valid_name("-x") && !valid_name("a b") && !valid_name("a/b") && !valid_name("__x"));
        assert!(!valid_name(&"a".repeat(65)));
        assert!(!valid_name("x\ny"));
    }

    #[test]
    fn a_message_that_starts_with_a_command() {
        assert!(starts_with_command("/compact"));
        assert!(starts_with_command("  /code-review the diff"));
        assert!(starts_with_command("/acme:review\nmore"));
        assert!(!starts_with_command("/usr/bin/env python"));
        assert!(!starts_with_command("//comment"));
        assert!(!starts_with_command("hello /compact"));
        assert!(!starts_with_command("/"));
        assert!(!starts_with_command("/compact/x"));
    }

    #[test]
    fn the_lists_are_kept_per_account_and_forgotten() {
        let id = format!("test-{}", std::process::id());
        remember(&id, &s(&["a-skill", "bad name"]), &s(&["a-skill", "compact", "model"]), &s(&[]));
        let got = list(&id);
        assert_eq!(got, vec![ClaudeCommand { name: "a-skill".into(), skill: true }, ClaudeCommand { name: "compact".into(), skill: false }]);
        forget(&id);
        assert!(list(&id).is_empty());
        // an empty listing (a CLI that printed none) keeps nothing
        remember(&id, &[], &[], &[]);
        assert!(list(&id).is_empty());
    }
}
