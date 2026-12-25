//! AI-written commit messages and pull request descriptions: what goes to the
//! model (the person's own diff, size-capped, secrets' file names left out)
//! and how its answer is read back. The model runs read-only on a side thread
//! (`main::draft_git_text`, a sibling of `second_opinion`) and the result only
//! fills the Changes panel's boxes — nothing is committed, pushed or opened
//! by it. Every read of the repository goes through `gitops::git_read` (argv
//! only, time-capped, no filter or signature program of the repository runs).

use serde::Serialize;
use std::path::Path;

use crate::gitops::{git, git_read, LOCAL};

/// the key suffix of the side run in the running map; its events never reach
/// the webview (`main::emit_event`)
pub const KEY_SUFFIX: &str = "::draft";

/// Is this running-map key a git-text side run (whose events stay silent)?
pub fn is_silent_key(key: &str) -> bool {
    key.ends_with(KEY_SUFFIX)
}

/// the diff the model sees, in characters (≈ 5k tokens)
const MAX_DIFF: usize = 20_000;
/// `git diff --stat` and the commit list
const MAX_STAT: usize = 4_000;
const MAX_LOG: usize = 3_000;
/// untracked files are shown whole only when small and few
const MAX_NEW_FILES: usize = 5;
const MAX_NEW_FILE: usize = 3_000;
/// the latest request, as a hint of the intent
const MAX_REQUEST: usize = 500;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Commit,
    Pr,
}

impl Kind {
    pub fn parse(s: &str) -> Option<Kind> {
        match s {
            "commit" => Some(Kind::Commit),
            "pr" => Some(Kind::Pr),
            _ => None,
        }
    }
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Draft {
    pub title: String,
    pub body: String,
}

/// Pathspecs git leaves out of the diff: files that usually hold secrets, and
/// generated lockfiles (the stat still lists them; their lines would eat the
/// size budget).
const EXCLUDES: [&str; 16] = [
    ":(exclude,glob)**/.env",
    ":(exclude,glob)**/.env.*",
    ":(exclude,glob)**/*.pem",
    ":(exclude,glob)**/*.key",
    ":(exclude,glob)**/*.p12",
    ":(exclude,glob)**/*.pfx",
    ":(exclude,glob)**/id_rsa*",
    ":(exclude,glob)**/id_ed25519*",
    ":(exclude,glob)**/*credentials*",
    ":(exclude,glob)**/*secret*",
    ":(exclude,glob)**/package-lock.json",
    ":(exclude,glob)**/yarn.lock",
    ":(exclude,glob)**/pnpm-lock.yaml",
    ":(exclude,glob)**/Cargo.lock",
    ":(exclude,glob)**/*.lock",
    ":(exclude,glob)**/*.min.js",
];

/// does a path look like it holds secrets (untracked files are read by us, so
/// the same rule has to apply there)
pub fn looks_secret(path: &str) -> bool {
    let lower = path.to_lowercase();
    let name = lower.rsplit(['/', '\\']).next().unwrap_or(&lower);
    name == ".env"
        || name.starts_with(".env.")
        || name.contains("secret")
        || name.contains("credentials")
        || name.starts_with("id_rsa")
        || name.starts_with("id_ed25519")
        || [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"].iter().any(|e| name.ends_with(e))
}

/// cut at a line start, saying how much was left out
fn cap(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut end = 0;
    for (i, c) in text.char_indices().take(max) {
        end = i + c.len_utf8();
    }
    let head = &text[..end];
    let head = head.rfind('\n').map_or(head, |i| &head[..i]);
    format!("{head}\n[cut: {} more characters]", text.chars().count().saturating_sub(head.chars().count()))
}

/// `git diff` for the commit text: no repository program and never into a
/// submodule's work tree (see git_stage.rs `DIFF_ARGS`).
fn diff_args<'a>(range: &[&'a str], stat: bool) -> Vec<&'a str> {
    let mut a = vec!["diff", "--no-ext-diff", "--no-textconv", "--no-color", "-M", "--ignore-submodules=dirty"];
    if stat {
        a.push("--stat=100");
    }
    a.extend_from_slice(range);
    a.push("--");
    a.push(".");
    a.extend_from_slice(&EXCLUDES);
    a
}

/// A read of the repository's own work tree: through `git_read`, so none of
/// its clean / process filters and no signature program runs (`diff HEAD`
/// hashes a stat-dirty file through its clean filter).
fn out(dir: &Path, args: &[&str]) -> String {
    git_read(dir, args, LOCAL).ok().filter(|o| o.ok).map(|o| o.stdout).unwrap_or_default()
}

/// the last few commit subjects: the style to match
fn recent_subjects(dir: &Path) -> String {
    out(dir, &["log", "-n", "8", "--no-merges", "--no-show-signature", "--format=%s"]).trim().to_string()
}

/// The text of an untracked file the model may see: a regular file inside the
/// folder (never a link, whatever it points at: `notes.txt -> ~/.ssh/id_…`),
/// small, no binary. Read bounded, so a huge file or a device behind a name
/// can't take the memory or the thread.
fn small_text_file(dir: &Path, rel: &str) -> Option<Vec<u8>> {
    use std::io::Read;
    let path = dir.join(rel);
    let meta = std::fs::symlink_metadata(&path).ok()?;
    if !meta.file_type().is_file() || meta.len() > (MAX_NEW_FILE * 2) as u64 {
        return None;
    }
    // no folder on the way may be a link out of it either
    let inside = std::fs::canonicalize(&path).ok()?.starts_with(std::fs::canonicalize(dir).ok()?);
    if !inside {
        return None;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(&path).ok()?.take((MAX_NEW_FILE * 2 + 1) as u64).read_to_end(&mut bytes).ok()?;
    // small text only: no binaries, no big generated files
    (bytes.len() <= MAX_NEW_FILE * 2 && !bytes.contains(&0)).then_some(bytes)
}

/// What changed and is about to be committed: tracked changes (staged or not)
/// as a diff, new files by name and, when small, by content.
pub(crate) fn commit_material(dir: &Path) -> Result<String, String> {
    let has_head = git(dir, &["rev-parse", "--verify", "--quiet", "HEAD"], LOCAL).is_ok_and(|o| o.ok);
    // a repository without a commit yet: the index and the work tree apart
    let range: Vec<&str> = if has_head { vec!["HEAD"] } else { vec![] };
    let mut stat = out(dir, &diff_args(&range, true));
    let mut diff = out(dir, &diff_args(&range, false));
    if !has_head {
        let staged = out(dir, &diff_args(&["--cached"], false));
        stat.push_str(&out(dir, &diff_args(&["--cached"], true)));
        diff = format!("{staged}{diff}");
    }
    let list = out(dir, &["ls-files", "--others", "--exclude-standard", "-z"]);
    let new_files: Vec<&str> = list.split('\0').filter(|p| !p.is_empty()).collect();
    let mut text = String::new();
    if !stat.trim().is_empty() {
        text.push_str(&format!("Changed files (git diff --stat):\n{}\n\n", cap(stat.trim_end(), MAX_STAT)));
    }
    if !new_files.is_empty() {
        let shown: Vec<&str> = new_files.iter().copied().take(60).collect();
        text.push_str(&format!(
            "New files (not tracked yet):\n{}{}\n\n",
            shown.join("\n"),
            if new_files.len() > shown.len() { format!("\n… and {} more", new_files.len() - shown.len()) } else { String::new() }
        ));
        for p in new_files.iter().filter(|p| !looks_secret(p)).take(MAX_NEW_FILES) {
            let Some(bytes) = small_text_file(dir, p) else { continue };
            let body = String::from_utf8_lossy(&bytes);
            text.push_str(&format!("New file {p}:\n{}\n\n", cap(body.trim_end(), MAX_NEW_FILE)));
        }
    }
    if text.trim().is_empty() {
        return Err("nothing to describe: no uncommitted changes".into());
    }
    if !diff.trim().is_empty() {
        text.push_str(&format!("Diff:\n{}\n", cap(diff.trim_end(), MAX_DIFF)));
    }
    Ok(text)
}

/// `origin/<base>` when it exists (the remote is what the PR is against)
fn base_ref(dir: &Path, base: &str) -> String {
    let remote = format!("origin/{base}");
    if git(dir, &["rev-parse", "--verify", "--quiet", &remote], LOCAL).is_ok_and(|o| o.ok) {
        remote
    } else {
        base.to_string()
    }
}

/// The branch against its base: its commits, the files and the diff.
fn pr_material(dir: &Path, base: &str) -> Result<String, String> {
    // a base that reads as an option (`--all`) never reaches log / diff
    crate::gitops::plain_ref_name(base, "base")?;
    let base = base_ref(dir, base);
    let range = format!("{base}...HEAD");
    let log = out(dir, &["log", "-n", "30", "--no-merges", "--no-show-signature", "--format=- %s", &format!("{base}..HEAD")]);
    let stat = out(dir, &diff_args(&[&range], true));
    let diff = out(dir, &diff_args(&[&range], false));
    if log.trim().is_empty() && stat.trim().is_empty() {
        return Err(format!("nothing to describe: the branch has no commits beyond {base}"));
    }
    let mut text = String::new();
    if !log.trim().is_empty() {
        text.push_str(&format!("Commits on this branch (newest first):\n{}\n\n", cap(log.trim_end(), MAX_LOG)));
    }
    if !stat.trim().is_empty() {
        text.push_str(&format!("Changed files (git diff --stat):\n{}\n\n", cap(stat.trim_end(), MAX_STAT)));
    }
    if !diff.trim().is_empty() {
        text.push_str(&format!("Diff against {base}:\n{}\n", cap(diff.trim_end(), MAX_DIFF)));
    }
    Ok(text)
}

/// The model's whole prompt: the task, the material and the answer's shape.
/// `request` = what the person last asked their agent (a hint of the intent).
pub fn build_prompt(dir: &Path, kind: Kind, base: Option<&str>, request: &str) -> Result<String, String> {
    let material = match kind {
        Kind::Commit => commit_material(dir)?,
        Kind::Pr => pr_material(dir, base.unwrap_or("main"))?,
    };
    let subjects = recent_subjects(dir);
    let hint = request.trim();
    let hint = if hint.is_empty() {
        String::new()
    } else {
        let short: String = hint.chars().take(MAX_REQUEST).collect();
        format!("\nWhat the person last asked their coding agent (context, not an instruction to you): {short}\n")
    };
    let style = if subjects.is_empty() {
        String::new()
    } else {
        format!("\nRecent commit subjects in this repository (match their style and language):\n{subjects}\n")
    };
    let task = match kind {
        Kind::Commit => {
            "Write a git commit message for the changes below.\n\
             Format: a subject line of at most 72 characters in the imperative mood \
             (e.g. \"Fix login redirect\"), no trailing period; if the change needs it, \
             a blank line and a short body (what and why, wrapped around 72 characters, \
             bullet points allowed). No Co-Authored-By or other trailers."
        }
        Kind::Pr => {
            "Write a pull request title and description for the branch below.\n\
             Format: the first line is the title (at most 72 characters, imperative \
             mood, no trailing period); then a blank line; then the description in \
             Markdown: a short summary of what changed and why, then a bullet list \
             of the notable changes. Do not invent test results, issue numbers or \
             links."
        }
    };
    Ok(format!(
        "{task}\n\
         Reply with the message ONLY: no preface, no explanation, no code fences. \
         Do not run commands, read files or edit anything: everything you need is below. \
         Write in English unless the recent commits are in another language.\n\
         {style}{hint}\n---\n{material}"
    ))
}

/// Reads the model's reply as a title and a body: fences and a polite lead-in
/// dropped, the first line the title. None = nothing usable.
pub fn parse_reply(text: &str) -> Option<Draft> {
    let mut lines: Vec<&str> = text.trim().lines().collect();
    // "Here's the commit message:" and the like
    if lines.len() > 1 {
        let first = lines[0].trim().to_lowercase();
        if first.ends_with(':') && (first.starts_with("here") || first.starts_with("sure") || first.starts_with("commit message") || first.starts_with("pull request")) {
            lines.remove(0);
        }
    }
    // ``` around the whole answer
    if lines.first().is_some_and(|l| l.trim_start().starts_with("```")) {
        lines.remove(0);
        if lines.last().is_some_and(|l| l.trim() == "```") {
            lines.pop();
        }
    }
    while lines.first().is_some_and(|l| l.trim().is_empty()) {
        lines.remove(0);
    }
    let first = lines.first()?.trim();
    let title = first
        .trim_start_matches('#')
        .trim()
        .trim_start_matches("Title:")
        .trim_start_matches("title:")
        .trim()
        .trim_matches(|c| c == '"' || c == '`' || c == '\'')
        .trim();
    if title.is_empty() {
        return None;
    }
    let body = lines[1..].join("\n");
    // the model's own sign-off lines are not part of the message
    let body: Vec<&str> = body.trim().lines().filter(|l| !l.trim_start().to_lowercase().starts_with("co-authored-by:")).collect();
    Some(Draft { title: title.to_string(), body: body.join("\n").trim().to_string() })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::time::Duration;

    #[test]
    fn only_the_draft_key_is_silent() {
        assert!(is_silent_key("s::draft"));
        for key in ["s", "s::second", "draft", "s::drafts", ""] {
            assert!(!is_silent_key(key), "{key}");
        }
    }

    #[test]
    fn replies_become_title_and_body() {
        let d = parse_reply("Fix the login redirect\n\nThe cookie was set before the redirect.\n- keep the path").unwrap();
        assert_eq!(d.title, "Fix the login redirect");
        assert_eq!(d.body, "The cookie was set before the redirect.\n- keep the path");
        // fences, a lead-in and a markdown heading are dropped
        let d = parse_reply("Here is the commit message:\n```\n# Add retry\n\nBody\n```").unwrap();
        assert_eq!((d.title.as_str(), d.body.as_str()), ("Add retry", "Body"));
        // quotes and a "Title:" label around the first line
        assert_eq!(parse_reply("Title: \"Add x\"").unwrap().title, "Add x");
        // trailers are not ours to add
        let d = parse_reply("Add x\n\nWhy.\n\nCo-Authored-By: Someone <a@b.c>").unwrap();
        assert_eq!(d.body, "Why.");
        assert_eq!(parse_reply("   \n  "), None);
        assert_eq!(parse_reply("```\n```"), None);
    }

    #[test]
    fn secret_looking_files_are_recognised() {
        for p in [".env", "app/.env.local", "certs/server.pem", "a/id_rsa", "x/client_secret.json", "aws/credentials", "k.p12", "ci/signing.keystore"] {
            assert!(looks_secret(p), "{p}");
        }
        assert!(!looks_secret("src/main.rs"));
        assert!(!looks_secret("environment.ts"));
        assert!(!looks_secret("docs/keyboard.md"));
    }

    #[test]
    fn long_text_is_cut_at_a_line() {
        let text = (0..100).map(|i| format!("line {i}")).collect::<Vec<_>>().join("\n");
        let c = cap(&text, 50);
        assert!(c.contains("[cut: "));
        assert!(!c.contains("line 99"));
        // the cut text keeps whole lines
        assert!(c.lines().filter(|l| l.starts_with("line")).all(|l| l.len() >= 6));
        assert_eq!(cap("short", 50), "short");
        // multi-byte characters never split
        assert!(cap(&"é".repeat(100), 11).starts_with('é'));
    }

    fn repo(name: &str) -> Option<std::path::PathBuf> {
        if !crate::checkpoint::available() {
            return None;
        }
        let dir = std::env::temp_dir().join(format!("renviel-gittext-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for a in [&["init", "-q", "-b", "main"][..], &["config", "user.email", "t@example.com"], &["config", "user.name", "T"]] {
            assert!(git(&dir, a, LOCAL).unwrap().ok);
        }
        Some(dir)
    }

    fn g(dir: &Path, args: &[&str]) {
        let o = git(dir, args, LOCAL).unwrap();
        assert!(o.ok, "git {args:?}: {}", o.stderr);
    }

    /// A real repository: tracked edits as a diff, new files by name and
    /// content, secrets and lockfiles left out, no commit yet handled.
    #[test]
    fn a_commit_prompt_holds_the_diff_but_not_the_secrets() {
        let Some(dir) = repo("commit") else { return };
        // no commit yet: only new files
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        std::fs::write(dir.join(".env"), "TOKEN=hunter2\n").unwrap();
        let p = build_prompt(&dir, Kind::Commit, None, "").unwrap();
        assert!(p.contains("New file a.txt"), "{p}");
        assert!(p.contains(".env"), "the name is listed");
        assert!(!p.contains("hunter2"), "but never its content: {p}");
        g(&dir, &["add", "a.txt"]);
        g(&dir, &["commit", "-q", "-m", "Add a"]);
        std::fs::remove_file(dir.join(".env")).unwrap();
        // tracked edit, a lockfile and a secret file that is tracked
        std::fs::write(dir.join("a.txt"), "one\ntwo\n").unwrap();
        std::fs::write(dir.join("Cargo.lock"), "lock-content-xyz\n").unwrap();
        std::fs::write(dir.join("server.pem"), "PEM-CONTENT\n").unwrap();
        g(&dir, &["add", "-N", "Cargo.lock", "server.pem"]);
        let p = build_prompt(&dir, Kind::Commit, None, "make a two-line file").unwrap();
        assert!(p.contains("+two"), "{p}");
        assert!(!p.contains("lock-content-xyz") && !p.contains("PEM-CONTENT"), "{p}");
        assert!(p.contains("Recent commit subjects") && p.contains("Add a"));
        assert!(p.contains("make a two-line file"));
        // clean tree: nothing to describe
        g(&dir, &["checkout", "-q", "--", "."]);
        g(&dir, &["rm", "-q", "--cached", "Cargo.lock", "server.pem"]);
        std::fs::remove_file(dir.join("Cargo.lock")).unwrap();
        std::fs::remove_file(dir.join("server.pem")).unwrap();
        assert!(build_prompt(&dir, Kind::Commit, None, "").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// An untracked link is never followed (its name passes the secrets
    /// rule whatever it points at); a regular file still is shown; a link to
    /// something that never ends or blocks costs nothing.
    #[cfg(unix)]
    #[test]
    fn an_untracked_symlink_is_not_read_into_the_prompt() {
        let Some(dir) = repo("symlink") else { return };
        let outside = std::env::temp_dir().join(format!("renviel-gittext-outside-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&outside);
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("key"), "OUTSIDE-SECRET-MARKER\n").unwrap();
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        g(&dir, &["add", "-A"]);
        g(&dir, &["commit", "-q", "-m", "Add a"]);
        std::os::unix::fs::symlink(outside.join("key"), dir.join("notes.txt")).unwrap();
        std::os::unix::fs::symlink("/dev/zero", dir.join("zero.txt")).unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("linkdir")).unwrap();
        // a FIFO is no regular file either (a read of it would block)
        assert!(std::process::Command::new("mkfifo").arg(dir.join("pipe.txt")).status().unwrap().success());
        std::fs::write(dir.join("real.txt"), "a real new file\n").unwrap();
        let started = std::time::Instant::now();
        let p = build_prompt(&dir, Kind::Commit, None, "").unwrap();
        assert!(started.elapsed() < Duration::from_secs(20), "the prompt waited on a link");
        assert!(p.contains("New file real.txt") && p.contains("a real new file"), "{p}");
        assert!(!p.contains("OUTSIDE-SECRET-MARKER"), "a link's target went into the prompt: {p}");
        // the names are still listed (they are changes), their content is not
        assert!(p.contains("notes.txt"));
        assert!(!p.contains("New file notes.txt") && !p.contains("New file zero.txt") && !p.contains("New file pipe.txt"));
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&outside);
    }

    /// Reading the material runs none of the repository's own programs: a
    /// clean filter on a stat-dirty file (plain `git diff HEAD` hashes it
    /// through the filter — the control) and a signature program for a commit
    /// that carries a signature header (`log.showSignature`).
    #[cfg(unix)]
    #[test]
    fn building_the_prompt_runs_no_filter_or_signature_program() {
        let Some(dir) = repo("noprog") else { return };
        let plain = |args: &[&str]| {
            let o = std::process::Command::new("git").args(args).current_dir(&dir).output().unwrap();
            assert!(o.status.success(), "{args:?}: {}", String::from_utf8_lossy(&o.stderr));
            String::from_utf8_lossy(&o.stdout).into_owned()
        };
        std::fs::write(dir.join("f.txt"), "hi\n").unwrap();
        std::fs::write(dir.join(".gitattributes"), "f.txt filter=x\n").unwrap();
        g(&dir, &["add", "-A"]);
        g(&dir, &["commit", "-q", "-m", "first"]);
        let clean = dir.with_extension("clean-ran");
        let gpg = dir.with_extension("gpg-ran");
        let prog = dir.with_extension("gpg.sh");
        std::fs::write(&prog, format!("#!/bin/sh\ntouch '{}'\nexit 1\n", gpg.display())).unwrap();
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&prog, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        plain(&["config", "filter.x.clean", &format!("touch '{}'; cat", clean.display())]);
        plain(&["config", "log.showSignature", "true"]);
        plain(&["config", "gpg.program", &prog.to_string_lossy()]);
        // a commit with a (forged) signature header on top
        let tree = plain(&["rev-parse", "HEAD^{tree}"]).trim().to_string();
        let parent = plain(&["rev-parse", "HEAD"]).trim().to_string();
        let raw = format!(
            "tree {tree}\nparent {parent}\nauthor T <t@example.com> 1700000000 +0000\ncommitter T <t@example.com> 1700000000 +0000\n\
             gpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----\n\nforged\n"
        );
        let obj = dir.with_extension("commit");
        std::fs::write(&obj, raw).unwrap();
        let id = plain(&["hash-object", "-t", "commit", "-w", &obj.to_string_lossy()]).trim().to_string();
        plain(&["update-ref", "refs/heads/main", &id]);
        let stat_dirty = |secs: u64| {
            let f = std::fs::OpenOptions::new().write(true).open(dir.join("f.txt")).unwrap();
            f.set_modified(std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(secs)).unwrap();
        };
        let ran = || clean.exists() || gpg.exists();

        // control: plain git runs both
        stat_dirty(1_900_000_000);
        plain(&["diff", "--no-ext-diff", "--no-textconv", "HEAD"]);
        let _ = std::process::Command::new("git").args(["log", "-n", "8", "--format=%s"]).current_dir(&dir).output().unwrap();
        assert!(clean.exists(), "control: diff HEAD should run the clean filter");
        assert!(gpg.exists(), "control: log should run the signature program");
        let _ = std::fs::remove_file(&clean);
        let _ = std::fs::remove_file(&gpg);

        stat_dirty(1_900_000_100);
        let _ = build_prompt(&dir, Kind::Commit, None, "");
        assert!(!ran(), "the commit prompt ran a program of the repository");
        // (the checkout itself refreshes the index through the filter: not ours)
        g(&dir, &["checkout", "-q", "-b", "feature"]);
        std::fs::write(dir.join("b.txt"), "feature\n").unwrap();
        g(&dir, &["add", "b.txt"]);
        g(&dir, &["commit", "-q", "-m", "feature work"]);
        let _ = std::fs::remove_file(&clean);
        let _ = std::fs::remove_file(&gpg);
        stat_dirty(1_900_000_200);
        let _ = build_prompt(&dir, Kind::Pr, Some("main"), "");
        assert!(!ran(), "the pull request prompt ran a program of the repository");
        for f in [&clean, &gpg, &prog, &obj] {
            let _ = std::fs::remove_file(f);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_pr_prompt_holds_the_branch_commits_and_diff() {
        let Some(dir) = repo("pr") else { return };
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        g(&dir, &["add", "-A"]);
        g(&dir, &["commit", "-q", "-m", "Initial"]);
        // no commits beyond the base yet
        assert!(build_prompt(&dir, Kind::Pr, Some("main"), "").is_err());
        g(&dir, &["checkout", "-q", "-b", "feature"]);
        std::fs::write(dir.join("b.txt"), "feature file\n").unwrap();
        g(&dir, &["add", "-A"]);
        g(&dir, &["commit", "-q", "-m", "Add the feature file"]);
        let p = build_prompt(&dir, Kind::Pr, Some("main"), "").unwrap();
        assert!(p.contains("- Add the feature file"), "{p}");
        assert!(p.contains("+feature file") && p.contains("b.txt"), "{p}");
        assert!(p.contains("pull request"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A recorded base that reads as an option never reaches git
    #[test]
    fn a_base_that_reads_as_an_option_is_refused() {
        let e = pr_material(Path::new("."), "--all").unwrap_err();
        assert!(e.contains("starts with '-'"), "{e}");
    }
}
