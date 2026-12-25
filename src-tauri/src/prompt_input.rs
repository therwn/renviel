//! A long message goes to its CLI on standard input instead of as an argument.
//! Windows caps a whole command line at 32,767 UTF-16 units, so a turn with a
//! long paste, a handoff note or a big diff never started there ("os error
//! 206"). Every CLI below reads the prompt from stdin when no argument carries
//! it. The same limit applies on macOS, so both systems run the same path.
//!
//! The text is given as an open FILE, not a pipe: nothing has to feed it while
//! the CLI starts, and the CLI sees its end at once. The file is private and
//! its name is removed before the CLI starts; only the open handle is left.

use std::fs::File;
use std::io::{Seek, SeekFrom, Write};
use std::path::Path;

/// What a prompt may take of the command line; the rest is for flags and paths.
pub const MAX_ARG: usize = 24_000;

/// The room `prompt` takes on a Windows command line: UTF-16 units, plus one
/// for every quote and backslash that has to be escaped.
fn arg_units(prompt: &str) -> usize {
    prompt.encode_utf16().count() + prompt.bytes().filter(|b| matches!(b, b'"' | b'\\')).count()
}

/// Too long to be an argument?
pub fn is_long(prompt: &str) -> bool {
    // (bytes are never fewer than units: most prompts end here)
    prompt.len() * 2 > MAX_ARG && arg_units(prompt) > MAX_ARG
}

/// `prompt` as a file open for reading from its start, already without a name.
pub fn open(prompt: &str) -> std::io::Result<File> {
    open_in(&crate::store::app_dir().join("tmp"), prompt)
}

fn open_in(dir: &Path, prompt: &str) -> std::io::Result<File> {
    std::fs::create_dir_all(dir)?;
    let path = dir.join(format!("prompt-{}", uuid::Uuid::new_v4()));
    let mut opts = std::fs::OpenOptions::new();
    opts.read(true).write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&path)?;
    let written = file.write_all(prompt.as_bytes()).and_then(|()| file.seek(SeekFrom::Start(0)));
    // (std opens with FILE_SHARE_DELETE on Windows: the handle stays good)
    let _ = std::fs::remove_file(&path);
    written.map(|_| file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn only_a_prompt_that_would_not_fit_is_long() {
        assert!(!is_long("fix the bug"));
        assert!(!is_long(&"a".repeat(MAX_ARG)));
        assert!(is_long(&"a".repeat(MAX_ARG + 1)));
        // escaped quotes and backslashes take two places each
        assert!(is_long(&"\"".repeat(MAX_ARG / 2 + 1)));
        assert!(is_long(&"\\".repeat(MAX_ARG / 2 + 1)));
        // units, not bytes: a Turkish or Chinese text isn't long before it has to be
        assert!(!is_long(&"ş".repeat(MAX_ARG)));
        assert!(!is_long(&"字".repeat(MAX_ARG)));
        assert!(is_long(&"😀".repeat(MAX_ARG / 2 + 1)));
    }

    #[test]
    fn a_child_reads_the_whole_text_and_no_file_is_left() {
        let dir = std::env::temp_dir().join(format!("renviel-prompt-{}", uuid::Uuid::new_v4()));
        let text = format!("- first \"line\"\r\n{}son: ığüşöç 字 😀\n", "0123456789abcdef\\\n".repeat(8_000));
        let file = open_in(&dir, &text).unwrap();
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        let mut own = String::new();
        file.try_clone().unwrap().read_to_string(&mut own).unwrap();
        assert!(own == text);
        // as a process's stdin (`sort` and `cat` read it to its end)
        #[cfg(unix)]
        {
            let out = std::process::Command::new("cat").stdin(open_in(&dir, &text).unwrap()).output().unwrap();
            assert!(out.stdout == text.as_bytes());
        }
        #[cfg(windows)]
        {
            let out = std::process::Command::new("findstr").arg("son:").stdin(open_in(&dir, &text).unwrap()).output().unwrap();
            assert!(String::from_utf8_lossy(&out.stdout).starts_with("son: "));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
