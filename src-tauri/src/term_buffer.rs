//! What the terminal panel's shells printed, kept for the agents
//! (`terminal_list` / `terminal_read`, renviel_tools.rs).
//!
//! * One ring per terminal (`<session>#<n>`, lib/terminals.ts): the last
//!   `MAX_LINES` lines or `MAX_BYTES`, whichever is reached first, filled by
//!   `term_start`'s reader thread with the pty's output as plain text: escape
//!   sequences (colours, cursor moves, titles) dropped, a carriage return
//!   starting the line again (progress bars keep their last state),
//!   backspace taking a character back.
//! * An account's own CLI (term_cli.rs) is listed but its output is never
//!   kept: it is that account's conversation, not the session's terminal.
//! * `close` (the person closed the tab, or a restart replaced it) drops the
//!   ring; a shell that exits by itself keeps its output, marked ended.
//! * Only Settings → Advanced "Agents can read the terminals" lets an agent
//!   read them (off by default: a terminal can show secrets).

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

/// lines a ring keeps at most
pub const MAX_LINES: usize = 2000;
/// characters a ring keeps at most (its lines plus the one being written)
pub const MAX_BYTES: usize = 256 * 1024;
/// a line longer than this is cut into pieces (a minified bundle, a progress
/// bar redrawn without `\r`)
const MAX_LINE: usize = 4096;
/// terminals listed at most; past it ended ones go first, oldest first
const MAX_TERMS: usize = 64;

#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    /// the login shell
    Shell,
    /// a Settings → Custom CLIs entry, by its name
    Custom(String),
    /// an account's own CLI: listed, never read
    AccountCli,
}

#[derive(Default)]
enum Esc {
    #[default]
    None,
    /// after ESC
    Start,
    /// ESC [ … final byte
    Csi,
    /// ESC ] / P / _ / ^ / X … BEL or ESC \
    Str,
    /// ESC inside a string: `\` ends it
    StrEnd,
    /// ESC ( X and the like: one more character
    One,
}

/// The kept output of one terminal.
#[derive(Default)]
pub struct Ring {
    lines: VecDeque<String>,
    /// characters held by `lines`
    bytes: usize,
    /// the line being written
    cur: String,
    /// a `\r` came: the next printable character starts the line again
    cr: bool,
    esc: Esc,
    /// lines that left the ring at its front
    dropped: u64,
}

impl Ring {
    /// Feeds output as the pty printed it (already UTF-8).
    pub fn push(&mut self, data: &str) {
        for c in data.chars() {
            match self.esc {
                Esc::Start => {
                    self.esc = match c {
                        '[' => Esc::Csi,
                        ']' | 'P' | '_' | '^' | 'X' => Esc::Str,
                        '(' | ')' | '*' | '+' | '-' | '.' | '/' | '#' | '%' => Esc::One,
                        _ => Esc::None,
                    };
                    continue;
                }
                Esc::Csi => {
                    if ('\u{40}'..='\u{7e}').contains(&c) {
                        self.esc = Esc::None;
                    }
                    continue;
                }
                Esc::Str => {
                    match c {
                        '\u{7}' => self.esc = Esc::None,
                        '\u{1b}' => self.esc = Esc::StrEnd,
                        _ => {}
                    }
                    continue;
                }
                Esc::StrEnd => {
                    self.esc = if c == '\\' { Esc::None } else { Esc::Str };
                    continue;
                }
                Esc::One => {
                    self.esc = Esc::None;
                    continue;
                }
                Esc::None => {}
            }
            match c {
                '\u{1b}' => self.esc = Esc::Start,
                // the 8-bit CSI some programs send
                '\u{9b}' => self.esc = Esc::Csi,
                '\n' => {
                    self.cr = false;
                    self.end_line();
                }
                '\r' => self.cr = true,
                '\u{8}' => {
                    self.cur.pop();
                }
                '\t' => self.put('\t'),
                c if c.is_control() => {}
                c => self.put(c),
            }
        }
        self.trim();
    }

    fn put(&mut self, c: char) {
        if self.cr {
            self.cur.clear();
            self.cr = false;
        }
        self.cur.push(c);
        if self.cur.len() >= MAX_LINE {
            self.end_line();
        }
    }

    fn end_line(&mut self) {
        let line = std::mem::take(&mut self.cur);
        let line = line.trim_end().to_string();
        self.bytes += line.len();
        self.lines.push_back(line);
    }

    fn trim(&mut self) {
        while self.lines.len() > MAX_LINES || (self.bytes + self.cur.len() > MAX_BYTES && !self.lines.is_empty()) {
            if let Some(l) = self.lines.pop_front() {
                self.bytes -= l.len();
                self.dropped += 1;
            }
        }
    }

    /// Lines kept, the one being written included when it holds something.
    pub fn len(&self) -> usize {
        self.lines.len() + usize::from(!self.cur.trim().is_empty())
    }

    /// The last `n` lines (the one being written last, when it holds something).
    pub fn tail(&self, n: usize) -> Vec<String> {
        let mut all: Vec<String> = self.lines.iter().cloned().collect();
        if !self.cur.trim().is_empty() {
            all.push(self.cur.trim_end().to_string());
        }
        let from = all.len().saturating_sub(n);
        all.split_off(from)
    }

    pub fn dropped(&self) -> u64 {
        self.dropped
    }
}

struct Entry {
    kind: Kind,
    ring: Arc<Mutex<Ring>>,
    alive: Arc<AtomicBool>,
    /// when it started (ms), for ordering
    started: i64,
}

static TERMS: LazyLock<Mutex<HashMap<String, Entry>>> = LazyLock::new(Default::default);

/// What the reader thread of one `term_start` writes to. A restart's old
/// reader keeps its own ring and flag, so its last bytes and its end never
/// reach the new terminal's.
pub struct Sink {
    ring: Option<Arc<Mutex<Ring>>>,
    alive: Arc<AtomicBool>,
}

impl Sink {
    pub fn push(&self, data: &str) {
        if let Some(r) = &self.ring {
            if let Ok(mut r) = r.lock() {
                r.push(data);
            }
        }
    }

    /// The program in the terminal ended (the reader saw EOF).
    pub fn ended(&self) {
        self.alive.store(false, Ordering::Relaxed);
    }
}

/// A terminal started: its ring replaces an earlier one under the same id.
pub fn open(id: &str, kind: Kind) -> Sink {
    let ring = Arc::new(Mutex::new(Ring::default()));
    let alive = Arc::new(AtomicBool::new(true));
    let keep = kind != Kind::AccountCli;
    let mut terms = TERMS.lock().unwrap_or_else(|e| e.into_inner());
    terms.insert(
        id.to_string(),
        Entry { kind, ring: ring.clone(), alive: alive.clone(), started: chrono::Utc::now().timestamp_millis() },
    );
    while terms.len() > MAX_TERMS {
        // ended first, then the oldest
        let Some(old) = terms
            .iter()
            .filter(|(k, _)| k.as_str() != id)
            .min_by_key(|(_, e)| (e.alive.load(Ordering::Relaxed), e.started))
            .map(|(k, _)| k.clone())
        else {
            break;
        };
        terms.remove(&old);
    }
    Sink { ring: keep.then_some(ring), alive }
}

/// The person closed the terminal (or it was restarted): its output goes.
pub fn close(id: &str) {
    TERMS.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
}

/// One terminal of a session, as the agent sees it.
#[derive(Debug, Clone, PartialEq)]
pub struct Info {
    pub id: String,
    /// its number in the session ("2" for `<session>#2`)
    pub number: String,
    pub kind: Kind,
    pub alive: bool,
    pub lines: usize,
}

/// The number of `id` when it is one of `session`'s terminals.
fn number_in(session: &str, id: &str) -> Option<String> {
    let n = id.strip_prefix(session)?.strip_prefix('#')?;
    (!n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())).then(|| n.to_string())
}

/// `session`'s terminals, in their order.
pub fn list(session: &str) -> Vec<Info> {
    let terms = TERMS.lock().unwrap_or_else(|e| e.into_inner());
    let mut out: Vec<Info> = terms
        .iter()
        .filter_map(|(id, e)| {
            let number = number_in(session, id)?;
            let lines = if e.kind == Kind::AccountCli { 0 } else { e.ring.lock().map(|r| r.len()).unwrap_or(0) };
            Some(Info { id: id.clone(), number, kind: e.kind.clone(), alive: e.alive.load(Ordering::Relaxed), lines })
        })
        .collect();
    out.sort_by_key(|i| i.number.parse::<u64>().unwrap_or(u64::MAX));
    out
}

/// What `terminal_read` answers.
#[derive(Debug)]
pub struct Read {
    pub info: Info,
    pub lines: Vec<String>,
    /// lines kept in all (to say "the last 80 of 230")
    pub kept: usize,
    /// lines that left the ring before
    pub dropped: u64,
}

/// The last `n` lines of one of `session`'s terminals. `which` = its number
/// ("2"), its full id, or None for the newest one still running (else the
/// newest). Another session's terminal is never found.
pub fn read(session: &str, which: Option<&str>, n: usize) -> Result<Read, String> {
    let list = list(session);
    let info = match which.map(str::trim).filter(|w| !w.is_empty()) {
        Some(w) => list
            .iter()
            .find(|i| i.number == w || i.id == w || i.number == w.trim_start_matches('#'))
            .cloned()
            .ok_or_else(|| "this session has no terminal with that number (see terminal_list)".to_string())?,
        None => list
            .iter()
            .rev()
            .find(|i| i.alive && i.kind != Kind::AccountCli)
            .or_else(|| list.iter().rev().find(|i| i.kind != Kind::AccountCli))
            .cloned()
            .ok_or_else(|| "this session has no terminal open in Renviel".to_string())?,
    };
    if info.kind == Kind::AccountCli {
        return Err("that terminal runs an account's own CLI: its output isn't shared with agents".into());
    }
    let terms = TERMS.lock().unwrap_or_else(|e| e.into_inner());
    let e = terms.get(&info.id).ok_or("that terminal was closed")?;
    let ring = e.ring.lock().map_err(|_| "that terminal was closed")?;
    Ok(Read { lines: ring.tail(n), kept: ring.len(), dropped: ring.dropped(), info: info.clone() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ring(s: &str) -> Vec<String> {
        let mut r = Ring::default();
        r.push(s);
        r.tail(100)
    }

    #[test]
    fn escape_sequences_and_carriage_returns_are_cleaned() {
        assert_eq!(ring("\x1b[1;32mok\x1b[0m done\r\n"), ["ok done"]);
        // a title (OSC … BEL), a hyperlink (OSC … ST), cursor moves
        assert_eq!(ring("\x1b]0;my title\x07a\x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\\x1b[2K\x1b[1Gb\n"), ["alinkb"]);
        // a progress bar keeps its last state
        assert_eq!(ring("10%\r50%\r100%\n"), ["100%"]);
        // backspace takes a character back; a charset switch says nothing
        assert_eq!(ring("abc\x08d\x1b(Bx\n"), ["abdx"]);
        // the line being written counts
        assert_eq!(ring("$ npm test\n> PASS\nprompt$ "), ["$ npm test", "> PASS", "prompt$"]);
    }

    #[test]
    fn a_sequence_split_across_reads_is_still_dropped() {
        let mut r = Ring::default();
        r.push("red: \x1b[3");
        r.push("1mERR\x1b[");
        r.push("0m\n");
        assert_eq!(r.tail(5), ["red: ERR"]);
    }

    #[test]
    fn the_ring_is_bounded_by_lines_and_bytes() {
        let mut r = Ring::default();
        for i in 0..(MAX_LINES + 50) {
            r.push(&format!("line {i}\n"));
        }
        assert_eq!(r.len(), MAX_LINES);
        assert_eq!(r.dropped(), 50);
        assert_eq!(r.tail(1), [format!("line {}", MAX_LINES + 49)]);
        let mut r = Ring::default();
        let big = "x".repeat(1000);
        for _ in 0..1000 {
            r.push(&format!("{big}\n"));
        }
        assert!(r.bytes <= MAX_BYTES, "{}", r.bytes);
        assert!(r.len() < 300);
        // a line with no break is cut, never grows past the ring
        let mut r = Ring::default();
        r.push(&"y".repeat(MAX_LINE * 3 + 5));
        assert_eq!(r.len(), 4);
    }

    #[test]
    fn only_the_sessions_own_terminals_are_read() {
        let a = open("sess-tb-a#1", Kind::Shell);
        a.push("secret of a\n");
        let b = open("sess-tb-b#1", Kind::Shell);
        b.push("hello b\n");
        let cli = open("sess-tb-b#2", Kind::AccountCli);
        cli.push("the account's conversation\n");
        // a prefix of another id is not a session's own
        let _c = open("sess-tb-bb#1", Kind::Shell);
        assert_eq!(list("sess-tb-b").iter().map(|i| i.number.as_str()).collect::<Vec<_>>(), ["1", "2"]);
        let got = read("sess-tb-b", Some("1"), 10).unwrap();
        assert_eq!(got.lines, ["hello b"]);
        assert!(read("sess-tb-b", Some("sess-tb-a#1"), 10).is_err(), "another session's terminal");
        let err = read("sess-tb-b", Some("2"), 10).unwrap_err();
        assert!(err.contains("isn't shared"), "{err}");
        // with no number: the newest shell, never the account's CLI
        assert_eq!(read("sess-tb-b", None, 10).unwrap().info.number, "1");
        b.ended();
        assert!(!list("sess-tb-b")[0].alive);
        close("sess-tb-b#1");
        assert!(read("sess-tb-b", Some("1"), 10).is_err());
        for id in ["sess-tb-a#1", "sess-tb-b#2", "sess-tb-bb#1"] {
            close(id);
        }
    }

    /// A real pty: what `printf` prints in colour comes back as plain lines.
    #[cfg(unix)]
    #[test]
    fn a_real_pty_fills_the_ring() {
        use portable_pty::{native_pty_system, CommandBuilder, PtySize};
        use std::io::Read as _;
        let pair = native_pty_system().openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 }).unwrap();
        let mut cmd = CommandBuilder::new("/usr/bin/printf");
        cmd.arg("\\033[31mred\\033[0m line\\r\\nsecond\\r\\n50%%\\r100%%\\r\\n");
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let sink = open("sess-tb-pty#1", Kind::Shell);
        let mut buf = [0u8; 4096];
        let mut pending = Vec::new();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while std::time::Instant::now() < deadline {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    sink.push(&String::from_utf8_lossy(&pending));
                    pending.clear();
                }
            }
        }
        let _ = child.wait();
        sink.ended();
        let got = read("sess-tb-pty", Some("1"), 10).unwrap();
        assert_eq!(got.lines, ["red line", "second", "100%"]);
        assert!(!got.info.alive);
        close("sess-tb-pty#1");
    }
}
