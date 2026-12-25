//! Dev servers an AGENT started (the session's Dev servers block shows them
//! as "Started by the agent", with Open): a turn's CLI that runs `npm run dev`
//! or `python -m http.server` in the background leaves a server the person
//! didn't start and can't see in the block, which only lists the folder's own
//! configurations (dev_servers.rs).
//!
//! * Found by matching the processes that listen on a TCP port against the
//!   turn's process tree: the CLI's pid (`RunEntry.pid`), its descendants
//!   and, on macOS, anything still in its process group (a server started
//!   with `&` whose shell already exited is reparented to launchd but keeps
//!   the group). macOS reads `ps` and `lsof`; Windows `GetExtendedTcpTable`
//!   and a Toolhelp snapshot.
//! * Only servers reachable on this machine's loopback: bound to 127.x,
//!   ::1 or every address. One bound to another interface only is left out,
//!   and so is the CLI process itself (its own helper ports).
//! * A server found during a turn is remembered for the session (pid and
//!   port) for as long as that pid still listens on that port: it outlives
//!   the turn when the CLI let it run. With no turn running the port is read
//!   again at least every 30 s (`IDLE_RECHECK`) and in between only the
//!   process is checked, so one that closes its port but keeps running
//!   leaves within 30 s; one that exits, at the next poll.
//! * Read every 5 s while turns run (`watch`: one `ps` and one `lsof` for all
//!   of them, whether or not their sessions are on screen), once more right
//!   after a turn's CLI exited (`run_attempt`: a turn shorter than that), and
//!   while the session's block asks. Nothing runs when no turn runs and
//!   nothing is remembered; with no turn and a remembered server, the block's
//!   poll checks that its process still runs against the last reading, and
//!   takes a new one only once that is 30 s old (`IDLE_RECHECK`). A port a server of the folder's own
//!   configuration holds NOW is left out (`dev_servers::list`, running ones
//!   only: a configured server that is stopped doesn't hide the agent's
//!   server on its port).

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};

/// what a scan may take at most (a slow `lsof` must not hold the block)
#[cfg(not(target_os = "windows"))]
const SCAN_CAP: std::time::Duration = std::time::Duration::from_secs(3);
/// servers remembered per session at most
const MAX_PER_SESSION: usize = 12;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct AgentServer {
    pub pid: u32,
    pub port: u16,
    /// the address to open (always localhost)
    pub url: String,
    /// the program's name (`node`, `python3.12`)
    pub command: String,
}

/// One process listening on a TCP port.
#[derive(Clone, Debug, PartialEq)]
pub struct Listener {
    pub pid: u32,
    pub port: u16,
    pub command: String,
    /// reachable on loopback: bound to 127.x, ::1 or every address
    pub local: bool,
}

/// One process: pid, parent pid, process group (0 where there is none).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Proc {
    pub pid: u32,
    pub ppid: u32,
    pub pgid: u32,
}

static FOUND: LazyLock<Mutex<HashMap<String, Vec<AgentServer>>>> = LazyLock::new(Default::default);

/// `host:port` of a listening socket (lsof's `n` field: `127.0.0.1:5173`,
/// `*:3000`, `[::1]:8000`) → its port and whether it is reachable on
/// loopback.
// macOS reads these (Windows asks the system directly)
#[cfg_attr(target_os = "windows", allow(dead_code))]
pub fn parse_address(addr: &str) -> Option<(u16, bool)> {
    let (host, port) = addr.trim().rsplit_once(':')?;
    let port: u16 = port.parse().ok().filter(|p| *p > 0)?;
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let local = matches!(host, "*" | "0.0.0.0" | "::" | "::1" | "localhost") || host.parse::<std::net::Ipv4Addr>().is_ok_and(|ip| ip.is_loopback());
    Some((port, local))
}

/// `lsof -nP -iTCP -sTCP:LISTEN -F pcn` → its listeners.
// macOS reads these (Windows asks the system directly)
#[cfg_attr(target_os = "windows", allow(dead_code))]
pub fn parse_lsof(out: &str) -> Vec<Listener> {
    let mut list = Vec::new();
    let (mut pid, mut command) = (0u32, String::new());
    for line in out.lines() {
        // the first character, whatever its width: split_at(1) panicked on a
        // multi-byte first character
        let cut = line.char_indices().nth(1).map_or(line.len(), |(i, _)| i);
        let (tag, rest) = line.split_at(cut);
        match tag {
            "p" => {
                pid = rest.parse().unwrap_or(0);
                command.clear();
            }
            "c" => command = rest.to_string(),
            "n" => {
                // a connection names both ends: `a->b`; LISTEN rows have one
                if rest.contains("->") || pid == 0 {
                    continue;
                }
                if let Some((port, local)) = parse_address(rest) {
                    let l = Listener { pid, port, command: command.clone(), local };
                    if !list.contains(&l) {
                        list.push(l);
                    }
                }
            }
            _ => {}
        }
    }
    list
}

/// `ps -axo pid=,ppid=,pgid=` → its processes.
// macOS reads these (Windows asks the system directly)
#[cfg_attr(target_os = "windows", allow(dead_code))]
pub fn parse_ps(out: &str) -> Vec<Proc> {
    out.lines()
        .filter_map(|l| {
            let mut it = l.split_whitespace().map(|w| w.parse::<u32>().ok());
            Some(Proc { pid: it.next()??, ppid: it.next()??, pgid: it.next().flatten().unwrap_or(0) })
        })
        .collect()
}

/// The processes of a turn whose CLI is `root`: its descendants and what
/// still sits in its process group, the CLI itself left out.
pub fn turn_tree(procs: &[Proc], root: u32) -> HashSet<u32> {
    let mut kids: HashMap<u32, Vec<u32>> = HashMap::new();
    for p in procs {
        kids.entry(p.ppid).or_default().push(p.pid);
    }
    let mut out = HashSet::new();
    let mut todo = vec![root];
    while let Some(p) = todo.pop() {
        for &k in kids.get(&p).map(Vec::as_slice).unwrap_or(&[]) {
            if k != root && out.insert(k) {
                todo.push(k);
            }
        }
    }
    // the CLI runs in a group of its own (process_group(0)): its pid is the
    // group's id, so a server that outlived the shell that started it is
    // still found there
    for p in procs {
        if root != 0 && p.pgid == root && p.pid != root {
            out.insert(p.pid);
        }
    }
    out
}

/// What one scan decides: the session's remembered servers, given the
/// listeners now, the turn's processes (empty without a running turn) and
/// the ports the folder's own servers show.
pub fn merge(remembered: &[AgentServer], listeners: &[Listener], tree: &HashSet<u32>, known_ports: &[u16]) -> Vec<AgentServer> {
    let mut out: Vec<AgentServer> = remembered
        .iter()
        .filter(|s| listeners.iter().any(|l| l.pid == s.pid && l.port == s.port))
        .cloned()
        .collect();
    for l in listeners {
        if !l.local || !tree.contains(&l.pid) || known_ports.contains(&l.port) || out.iter().any(|s| s.port == l.port) {
            continue;
        }
        if out.len() >= MAX_PER_SESSION {
            break;
        }
        out.push(AgentServer { pid: l.pid, port: l.port, url: format!("http://localhost:{}/", l.port), command: l.command.clone() });
    }
    out.retain(|s| !known_ports.contains(&s.port));
    out.sort_by_key(|s| s.port);
    out
}

/// The ports the folder's own servers hold now: only those Renviel runs
/// (starting or ready). A stopped one shows its configured address too, and
/// counting it would hide the agent's live server on that very port.
pub fn held_ports(views: &[crate::dev_servers::View]) -> Vec<u16> {
    views
        .iter()
        .filter(|v| crate::dev_servers::live(&v.status))
        .filter_map(|v| v.url.as_deref().and_then(crate::dev_servers::local_url).map(|(_, p)| p))
        .collect()
}

/// The session's agent-started servers now. `root` = the pid of its running
/// turn's CLI, if any.
/// `known_ports` = the ports the folder's own RUNNING servers hold, read only
/// when there is something to look for.
pub fn scan(session: &str, root: Option<u32>, known_ports: impl FnOnce() -> Vec<u16>) -> Vec<AgentServer> {
    if root.is_none() {
        let kept = remembered(session);
        if kept.is_empty() {
            return Vec::new();
        }
        // no turn: nothing new can be found, only a remembered server lost
        let last = LISTENERS.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some(listeners) = idle_listeners(last.as_ref().map(|(at, v)| (*at, v.as_slice())), &kept, os::alive) {
            return record(session, None, &listeners, None, &known_ports());
        }
    }
    let known_ports = known_ports();
    let Some(listeners) = fresh_listeners() else {
        return remembered(session);
    };
    let procs = if root.is_some() { fresh_processes() } else { None };
    record(session, root, &listeners, procs.as_deref(), &known_ports)
}

fn remembered(session: &str) -> Vec<AgentServer> {
    FOUND.lock().unwrap_or_else(|e| e.into_inner()).get(session).cloned().unwrap_or_default()
}

/// Merges one reading into what the session remembers, under the lock, so a
/// scan of the block and one of the watcher can't drop each other's finds.
fn record(session: &str, root: Option<u32>, listeners: &[Listener], procs: Option<&[Proc]>, known_ports: &[u16]) -> Vec<AgentServer> {
    let tree = match (root, procs) {
        (Some(r), Some(p)) => turn_tree(p, r),
        _ => HashSet::new(),
    };
    let mut found = FOUND.lock().unwrap_or_else(|e| e.into_inner());
    let before = found.get(session).cloned().unwrap_or_default();
    let now = merge(&before, listeners, &tree, known_ports);
    if now.is_empty() {
        found.remove(session);
    } else {
        found.insert(session.to_string(), now.clone());
    }
    now
}

/// One running turn the watcher looks at: its session and its CLI's pid.
pub struct Turn {
    pub session: String,
    pub root: u32,
}

/// how often the watcher looks while turns run
const WATCH_EVERY: std::time::Duration = std::time::Duration::from_secs(5);

/// One reading for the given turns (one `ps` and one `lsof` for all of
/// them): what their agents started is remembered whether or not a session
/// is on screen. `known_ports(session)` = the ports its folder's own running
/// servers hold.
pub fn scan_turns(turns: &[Turn], known_ports: impl Fn(&str) -> Vec<u16>) {
    if turns.is_empty() {
        return;
    }
    let (Some(listeners), Some(procs)) = (fresh_listeners(), fresh_processes()) else {
        return;
    };
    for t in turns {
        record(&t.session, Some(t.root), &listeners, Some(&procs), &known_ports(&t.session));
    }
}

/// Starts the watcher: every 5 s, while turns run, one reading of them
/// (`turns` = the running turns with a CLI pid; with none, nothing runs).
pub fn watch(turns: impl Fn() -> Vec<Turn> + Send + 'static, known_ports: impl Fn(&str) -> Vec<u16> + Send + 'static) {
    let _ = std::thread::Builder::new().name("agent-servers".into()).spawn(move || loop {
        std::thread::sleep(WATCH_EVERY);
        scan_turns(&turns(), &known_ports);
    });
}

/// a reading younger than this is used again: the watcher and the session's
/// block each ran their own `lsof` + `ps` every 5 s
const FRESH: std::time::Duration = std::time::Duration::from_secs(4);

type Reading<T> = std::sync::Mutex<Option<(std::time::Instant, Vec<T>)>>;
static LISTENERS: Reading<Listener> = std::sync::Mutex::new(None);
static PROCESSES: Reading<Proc> = std::sync::Mutex::new(None);

/// `read()`'s answer, or the one kept from less than `FRESH` ago.
fn fresh<T: Clone>(kept: &Reading<T>, read: impl FnOnce() -> Option<Vec<T>>) -> Option<Vec<T>> {
    let mut k = kept.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, v)) = k.as_ref().filter(|(at, _)| at.elapsed() < FRESH) {
        return Some(v.clone());
    }
    let v = read()?;
    *k = Some((std::time::Instant::now(), v.clone()));
    Some(v)
}

/// With no turn running, a remembered server is checked against the last
/// full reading for this long, as long as its process still runs. The
/// session's block polls every 5 s and FRESH (4 s) never covered that, so
/// an on-screen session whose agent left a server running spawned `lsof`
/// every 5 s for as long as it was shown (2026-12-09: ~30-55 ms wall each
/// here); now once per 30 s, and a server that exits still leaves
/// the block at the next poll. While any turn runs the watcher keeps the
/// reading younger than 5 s.
const IDLE_RECHECK: std::time::Duration = std::time::Duration::from_secs(30);

/// The reading an idle scan (no turn) uses instead of a new `lsof`: `last`
/// (the newest full reading) when younger than `IDLE_RECHECK`, without the
/// listeners of a remembered server whose process is gone (`alive`). None =
/// take a new reading. A remembered server came from a reading at least as
/// old as `last`, and `lsof` lists every listener, so one still in `last`
/// whose process runs is what a new reading would most likely show too.
fn idle_listeners(last: Option<(std::time::Instant, &[Listener])>, kept: &[AgentServer], alive: impl Fn(u32) -> bool) -> Option<Vec<Listener>> {
    let (at, listeners) = last?;
    if at.elapsed() >= IDLE_RECHECK {
        return None;
    }
    let live: HashSet<u32> = kept.iter().map(|s| s.pid).filter(|p| alive(*p)).collect();
    Some(listeners.iter().filter(|l| live.contains(&l.pid)).cloned().collect())
}

fn fresh_listeners() -> Option<Vec<Listener>> {
    fresh(&LISTENERS, os::listeners)
}

fn fresh_processes() -> Option<Vec<Proc>> {
    fresh(&PROCESSES, os::processes)
}

/// The session is gone: nothing more to remember for it.
pub fn forget(session: &str) {
    FOUND.lock().unwrap_or_else(|e| e.into_inner()).remove(session);
}

/// Runs a system tool for its output, killed past `SCAN_CAP`.
#[cfg(not(target_os = "windows"))]
fn output(program: &str, args: &[&str]) -> Option<String> {
    use std::io::Read;
    let mut child = std::process::Command::new(program)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stdout.read_to_string(&mut s);
        s
    });
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() < SCAN_CAP => std::thread::sleep(std::time::Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    reader.join().ok()
}

#[cfg(not(target_os = "windows"))]
mod os {
    use super::*;

    pub fn listeners() -> Option<Vec<Listener>> {
        // lsof exits 1 when nothing matches: the output decides
        output("/usr/sbin/lsof", &["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]).map(|o| parse_lsof(&o))
    }

    pub fn processes() -> Option<Vec<Proc>> {
        output("/bin/ps", &["-axo", "pid=,ppid=,pgid="]).map(|o| parse_ps(&o))
    }

    /// The process runs (signal 0 only asks). Another user's process with
    /// that pid (EPERM) is not the agent's server any more.
    pub fn alive(pid: u32) -> bool {
        let Ok(pid) = libc::pid_t::try_from(pid) else { return false };
        // SAFETY: signal 0 sends nothing; a pid of 0 or below would mean a
        // group and is refused above or here
        pid > 0 && unsafe { libc::kill(pid, 0) } == 0
    }
}

#[cfg(target_os = "windows")]
mod os {
    use super::*;
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, MIB_TCP6TABLE_OWNER_PID, MIB_TCPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER};
    use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};

    /// GetExtendedTcpTable's answer for one address family, in a u32-aligned
    /// buffer (the table's rows are u32 fields).
    fn table(family: u16) -> Option<Vec<u32>> {
        let mut size: u32 = 0;
        // SAFETY: a null buffer asks for the size only
        unsafe { GetExtendedTcpTable(std::ptr::null_mut(), &mut size, 0, family as u32, TCP_TABLE_OWNER_PID_LISTENER, 0) };
        for _ in 0..3 {
            let mut buf = vec![0u32; (size as usize).div_ceil(4) + 16];
            let mut len = (buf.len() * 4) as u32;
            // SAFETY: `len` is the buffer's size in bytes
            let r = unsafe { GetExtendedTcpTable(buf.as_mut_ptr().cast(), &mut len, 0, family as u32, TCP_TABLE_OWNER_PID_LISTENER, 0) };
            if r == 0 {
                return Some(buf);
            }
            // the table grew between the calls: ask again with its new size
            size = len;
        }
        None
    }

    fn names() -> HashMap<u32, String> {
        processes_with_names().into_iter().map(|(p, n)| (p.pid, n)).collect()
    }

    pub fn listeners() -> Option<Vec<Listener>> {
        let names = names();
        let name = |pid: u32| names.get(&pid).cloned().unwrap_or_default();
        let mut out = Vec::new();
        let v4 = table(AF_INET)?;
        // SAFETY: the buffer holds a MIB_TCPTABLE_OWNER_PID whose
        // dwNumEntries rows follow it
        unsafe {
            let t = &*(v4.as_ptr() as *const MIB_TCPTABLE_OWNER_PID);
            let rows = std::slice::from_raw_parts(t.table.as_ptr(), t.dwNumEntries as usize);
            for r in rows {
                let first = (r.dwLocalAddr & 0xff) as u8;
                let port = u16::from_be((r.dwLocalPort & 0xffff) as u16);
                let local = first == 127 || r.dwLocalAddr == 0;
                out.push(Listener { pid: r.dwOwningPid, port, command: name(r.dwOwningPid), local });
            }
        }
        if let Some(v6) = table(AF_INET6) {
            // SAFETY: as above, for the IPv6 table
            unsafe {
                let t = &*(v6.as_ptr() as *const MIB_TCP6TABLE_OWNER_PID);
                let rows = std::slice::from_raw_parts(t.table.as_ptr(), t.dwNumEntries as usize);
                for r in rows {
                    let a = r.ucLocalAddr;
                    let loopback = a[..15].iter().all(|b| *b == 0) && (a[15] == 1 || a[15] == 0);
                    let port = u16::from_be((r.dwLocalPort & 0xffff) as u16);
                    let l = Listener { pid: r.dwOwningPid, port, command: name(r.dwOwningPid), local: loopback };
                    if !out.contains(&l) {
                        out.push(l);
                    }
                }
            }
        }
        Some(out)
    }

    fn processes_with_names() -> Vec<(Proc, String)> {
        let mut out = Vec::new();
        // SAFETY: a process snapshot, walked with an entry whose dwSize is
        // set, then closed
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap == INVALID_HANDLE_VALUE {
                return out;
            }
            let mut e: PROCESSENTRY32W = std::mem::zeroed();
            e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snap, &mut e) != 0 {
                loop {
                    let end = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
                    let name = String::from_utf16_lossy(&e.szExeFile[..end]);
                    out.push((Proc { pid: e.th32ProcessID, ppid: e.th32ParentProcessID, pgid: 0 }, name));
                    if Process32NextW(snap, &mut e) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
        }
        out
    }

    pub fn processes() -> Option<Vec<Proc>> {
        let p: Vec<Proc> = processes_with_names().into_iter().map(|(p, _)| p).collect();
        (!p.is_empty()).then_some(p)
    }

    /// The process runs: it opens and has no exit code yet.
    pub fn alive(pid: u32) -> bool {
        use windows_sys::Win32::Foundation::STILL_ACTIVE;
        use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        if pid == 0 {
            return false;
        }
        // SAFETY: a query-only handle, closed before returning
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return false;
            }
            let mut code: u32 = 0;
            let ok = GetExitCodeProcess(h, &mut code) != 0;
            CloseHandle(h);
            ok && code == STILL_ACTIVE as u32
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A line from lsof that starts with a multi-byte character is read,
    /// not a panic
    #[test]
    fn a_wide_first_character_is_no_panic() {
        let _ = parse_lsof("p12\ncnode\nn*:5173\név\n");
    }

    #[test]
    fn a_reading_is_shared_for_a_moment() {
        let kept: super::Reading<u32> = std::sync::Mutex::new(None);
        let mut runs = 0;
        let mut read = || {
            runs += 1;
            Some(vec![runs])
        };
        assert_eq!(super::fresh(&kept, &mut read), Some(vec![1]));
        assert_eq!(super::fresh(&kept, &mut read), Some(vec![1]), "the same reading, no second run");
        *kept.lock().unwrap() = Some((std::time::Instant::now() - super::FRESH, vec![9]));
        assert_eq!(super::fresh(&kept, &mut read), Some(vec![2]), "an old one is read again");
        assert_eq!(super::fresh(&kept, || None::<Vec<u32>>), Some(vec![2]));
        let src = include_str!("agent_servers.rs");
        let body = &src[..src.find("#[cfg(test)]").unwrap()];
        assert_eq!(body.matches("os::listeners()").count() + body.matches("os::processes()").count(), 0, "every scan reads through fresh()");
    }

    #[test]
    fn reads_lsof_and_ps() {
        let lsof = "p458\ncrapportd\nf7\nn*:60711\nf11\nn*:60711\np921\ncnode\nf28\nn127.0.0.1:5173\nf29\nn[::1]:5173\np930\ncpython3\nf3\nn192.168.1.5:8000\n";
        let l = parse_lsof(lsof);
        assert_eq!(
            l,
            [
                Listener { pid: 458, port: 60711, command: "rapportd".into(), local: true },
                Listener { pid: 921, port: 5173, command: "node".into(), local: true },
                Listener { pid: 930, port: 8000, command: "python3".into(), local: false },
            ]
        );
        let ps = parse_ps("    1     0     1\n  500   1  500\n  501  500  500\n  777  1  500\n junk\n");
        assert_eq!(ps.len(), 4);
        assert_eq!(ps[3], Proc { pid: 777, ppid: 1, pgid: 500 });
        for (a, want) in [("[::]:80", Some((80, true))), ("10.0.0.2:22", Some((22, false))), ("*:0", None), ("nope", None)] {
            assert_eq!(parse_address(a), want, "{a}");
        }
    }

    #[test]
    fn a_turns_tree_holds_its_descendants_and_its_group() {
        let procs = parse_ps("1 0 1\n500 1 500\n501 500 500\n502 501 500\n600 502 600\n777 1 500\n900 1 900\n");
        let t = turn_tree(&procs, 500);
        let mut v: Vec<u32> = t.into_iter().collect();
        v.sort();
        // 501, 502, 600 descend from the CLI; 777 was reparented but keeps the group
        assert_eq!(v, [501, 502, 600, 777]);
    }

    #[test]
    fn remembers_a_server_while_it_listens() {
        let l = |pid, port, local| Listener { pid, port, command: "node".into(), local };
        let tree: HashSet<u32> = [501, 777].into_iter().collect();
        // the CLI's own port and a stranger's are left out; so is a non-local bind
        let now = merge(&[], &[l(500, 4000, true), l(501, 5173, true), l(777, 9000, false), l(900, 8080, true)], &tree, &[]);
        assert_eq!(now.iter().map(|s| s.port).collect::<Vec<_>>(), [5173]);
        assert_eq!(now[0].url, "http://localhost:5173/");
        // the turn ended: still there while pid 501 listens on 5173
        assert_eq!(merge(&now, &[l(501, 5173, true)], &HashSet::new(), &[]), now);
        // gone, or the port taken by another process
        assert!(merge(&now, &[l(999, 5173, true)], &HashSet::new(), &[]).is_empty());
        // a port the folder's own server shows already
        assert!(merge(&[], &[l(501, 5173, true)], &tree, &[5173]).is_empty());
    }

    /// A configured server that isn't running shows its configured address,
    /// but holds no port: the agent's own server on that port stays listed.
    #[test]
    fn only_running_configured_servers_hide_a_port() {
        let view = |name: &str, status: &str, url: &str| crate::dev_servers::View {
            name: name.into(),
            command: "npm run dev".into(),
            source: "package",
            env: Vec::new(),
            script: None,
            cwd: None,
            fingerprint: String::new(),
            status: status.into(),
            url: Some(url.into()),
            code: None,
            error: None,
        };
        let views = [
            view("dev", "stopped", "http://localhost:5173/"),
            view("api", "ready", "http://127.0.0.1:8787/"),
            view("docs", "starting", "http://localhost:4000/"),
            view("old", "exited", "http://localhost:3000/"),
            view("bad", "failed", "http://localhost:3001/"),
        ];
        let mut held = held_ports(&views);
        held.sort();
        assert_eq!(held, [4000, 8787]);
        // the agent ran `npm run dev` itself, on the stopped config's port
        let l = |pid, port| Listener { pid, port, command: "node".into(), local: true };
        let tree: HashSet<u32> = [501, 502].into_iter().collect();
        let now = merge(&[], &[l(501, 5173), l(502, 8787)], &tree, &held);
        assert_eq!(now.iter().map(|s| s.port).collect::<Vec<_>>(), [5173]);
    }

    /// A turn shorter than the watcher's interval: the CLI starts a server in
    /// the background and exits at once (Codex `exec`). The reading taken
    /// after it exited still finds the server through the CLI's process group.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_server_outliving_a_short_turn_is_found_after_it() {
        use std::os::unix::process::CommandExt;
        let port = {
            let s = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            s.local_addr().unwrap().port()
        };
        let mut cli = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(format!("python3 -m http.server {port} --bind 127.0.0.1 >/dev/null 2>&1 &"))
            .process_group(0)
            .spawn()
            .unwrap();
        let root = cli.id();
        let _ = cli.wait();
        let session = "sess-agent-short";
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while std::time::Instant::now() < deadline && !remembered(session).iter().any(|s| s.port == port) {
            scan_turns(&[Turn { session: session.into(), root }], |_| Vec::new());
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        let found = remembered(session);
        let server = found.iter().find(|s| s.port == port).map(|s| s.pid);
        if let Some(pid) = server {
            unsafe { libc::kill(pid as i32, libc::SIGKILL) };
        } else {
            // leave nothing behind whatever happened
            unsafe { libc::killpg(root as i32, libc::SIGKILL) };
        }
        forget(session);
        assert!(server.is_some(), "{found:?}");
    }

    /// With no turn, a recent reading answers while the server's process
    /// runs; a gone process drops its server without a new reading; an old
    /// reading (or none) asks for a new one
    #[test]
    fn an_idle_poll_reuses_the_last_reading() {
        let now = std::time::Instant::now();
        let l = |pid, port| Listener { pid, port, command: "node".into(), local: true };
        let s = |pid, port| AgentServer { pid, port, url: format!("http://localhost:{port}/"), command: "node".into() };
        let reading = [l(10, 5173), l(11, 8000), l(99, 3000)];
        let kept = [s(10, 5173), s(11, 8000)];
        let all = |_| true;
        // only the remembered pids' listeners are kept: nothing new is found idle
        assert_eq!(idle_listeners(Some((now, &reading)), &kept, all), Some(vec![l(10, 5173), l(11, 8000)]));
        let got = idle_listeners(Some((now, &reading)), &kept, |p| p != 11).unwrap();
        assert_eq!(got, vec![l(10, 5173)]);
        assert_eq!(merge(&kept, &got, &HashSet::new(), &[]), vec![s(10, 5173)], "the gone server leaves");
        let old = now - IDLE_RECHECK;
        assert_eq!(idle_listeners(Some((old, &reading)), &kept, all), None);
        assert_eq!(idle_listeners(None, &kept, all), None);
        // the block polls every 5 s (src/components/DevServers.tsx): one
        // reading covers several polls
        assert!(IDLE_RECHECK >= std::time::Duration::from_secs(5) * 3);
    }

    #[test]
    fn this_process_is_alive_and_a_reaped_one_is_not() {
        assert!(os::alive(std::process::id()));
        assert!(!os::alive(0));
        #[cfg(not(target_os = "windows"))]
        let mut c = std::process::Command::new("/usr/bin/true").spawn().unwrap();
        #[cfg(target_os = "windows")]
        let mut c = std::process::Command::new("cmd").args(["/D", "/C", "exit"]).spawn().unwrap();
        let pid = c.id();
        c.wait().unwrap();
        assert!(!os::alive(pid));
    }

    /// What an idle poll of the block costs with a remembered server: a
    /// new `lsof` (before) against the process check (not a check: run it
    /// by hand).
    ///   cargo test idle_poll_timing -- --ignored --nocapture
    #[test]
    #[ignore]
    fn idle_poll_timing() {
        let time = |f: &dyn Fn()| {
            let mut v: Vec<f64> = (0..10)
                .map(|_| {
                    let t = std::time::Instant::now();
                    f();
                    t.elapsed().as_secs_f64() * 1000.0
                })
                .collect();
            v.sort_by(|a, b| a.total_cmp(b));
            (v[5], v[0], v[9])
        };
        let lsof = time(&|| drop(os::listeners()));
        let me = std::process::id();
        let check = time(&|| assert!(os::alive(me)));
        eprintln!("lsof reading: median {:.2} ms (min {:.2}, max {:.2}); process check: median {:.4} ms (min {:.4}, max {:.4})", lsof.0, lsof.1, lsof.2, check.0, check.1, check.2);
    }

    /// A real server started by a child of a "CLI" (a shell) is found
    /// through the process tree, and remembered once the shell is gone.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_real_http_server_is_found_through_the_tree() {
        use std::os::unix::process::CommandExt;
        let port = {
            let s = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            s.local_addr().unwrap().port()
        };
        // the "CLI": a shell in a group of its own that starts the server in
        // the background and waits
        let mut cli = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(format!("python3 -m http.server {port} --bind 127.0.0.1 >/dev/null 2>&1 & sleep 30"))
            .process_group(0)
            .spawn()
            .unwrap();
        let root = cli.id();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut found = Vec::new();
        while std::time::Instant::now() < deadline {
            found = scan("sess-agent-srv", Some(root), Vec::new);
            if found.iter().any(|s| s.port == port) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        assert!(found.iter().any(|s| s.port == port), "{found:?}");
        // a second session of the same turn, to see the server leave below
        assert!(scan("sess-agent-srv2", Some(root), Vec::new).iter().any(|s| s.port == port));
        // the "CLI" ends; the server goes on and is still listed
        let server = found.iter().find(|s| s.port == port).unwrap().pid;
        let _ = cli.kill();
        let _ = cli.wait();
        let later = scan("sess-agent-srv", None, Vec::new);
        assert!(later.iter().any(|s| s.port == port), "{later:?}");
        // the folder's own server shows that port: not twice
        assert!(scan("sess-agent-srv", None, || vec![port]).is_empty());
        unsafe { libc::kill(server as i32, libc::SIGKILL) };
        forget("sess-agent-srv");
        // no turn, the server stopped: gone at the next poll (its process
        // is checked; the last reading is younger than IDLE_RECHECK)
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut left = scan("sess-agent-srv2", None, Vec::new);
        while !left.is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(50));
            left = scan("sess-agent-srv2", None, Vec::new);
        }
        assert!(left.is_empty(), "{left:?}");
        // another session never sees it
        assert!(scan("sess-agent-other", None, || panic!("nothing to look for: no scan")).is_empty());
    }
}
