//! MCP server secrets in the system keychain (macOS Keychain / Windows
//! Credential Manager), like the Linear key (linear.rs) and an endpoint's
//! token (store.rs `provider_key`).
//!
//! What counts as secret: every non-empty ENV VALUE of a server. That is
//! where a server takes its API key or token (the directory's setup fields
//! fill env, and an `mcp-remote` header is written as `${VAR}` in args and
//! filled from env), and a value can't be told apart from a key by its name
//! (`DATABASE_URL` holds a password). The env NAMES, the command, the args
//! and the server's name stay in settings.json as they are: they are shown
//! in the list, checked before an import and matched against the directory,
//! and they hold no secret unless typed there on purpose (Settings says to
//! put a key in an environment variable). The one exception Renviel wrote
//! itself, the retired Postgres entry's DSN in args, is kept like an env
//! value ([`secret_arg`]); a reference in args is resolved at launch too.
//!
//! settings.json (and the copy the webview gets) keeps a reference in the
//! value's place, `renviel-keychain:<id>`, one keychain item per value
//! (`mcp-secret:<id>`): an id of its own, not the server's or the variable's
//! name, so renaming either moves nothing, and a removed reference is deleted
//! from the keychain once the settings without it are saved
//! ([`removed_ids`]). One item per value, not one item for all: Credential
//! Manager takes at most 2560 bytes per item, and the keyring crate stores
//! a password there as UTF-16, so a value over 1280 UTF-16 units (a
//! service-account JSON, a long JWT) is split over numbered items on
//! Windows (`mcp-secret:<id>`, `mcp-secret:<id>.1`, …: [`Parted`]) and
//! joined again on read.
//!
//! The values are read when a CLI's MCP config is built (`engine::mcp_launch`
//! → [`resolve_env`]), each item once per launch of the app (then from
//! memory): a keychain read can wait on a macOS prompt, so the turn builder
//! reads them ([`warm`]) before it takes the lock every account's turn start
//! waits on. A value that can't be stored stays plain (nothing is lost) and
//! is moved on the next launch ([`stash`] runs on every load).

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use crate::model::McpServer;

/// what stands in a value's place in settings.json
pub const REF_PREFIX: &str = "renviel-keychain:";

/// the keychain item of one value
fn account(id: &str) -> String {
    format!("mcp-secret:{id}")
}

/// The id a reference names; None for a plain value. Only what Renviel
/// writes (32 lowercase hex digits) counts: anything else is a plain value
/// that happens to start alike.
pub fn ref_id(value: &str) -> Option<&str> {
    let id = value.strip_prefix(REF_PREFIX)?;
    (id.len() == 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))).then_some(id)
}

pub fn is_ref(value: &str) -> bool {
    ref_id(value).is_some()
}

fn new_ref() -> (String, String) {
    let id = uuid::Uuid::new_v4().simple().to_string();
    (format!("{REF_PREFIX}{id}"), id)
}

/// Where the values live: the system keychain, or a map in a test.
pub trait Vault {
    fn get(&self, id: &str) -> Option<String>;
    fn set(&self, id: &str, value: &str) -> Result<(), String>;
    fn delete(&self, id: &str);
}

/// Single keychain items by their account name.
pub trait Items {
    fn get(&self, name: &str) -> Option<String>;
    fn set(&self, name: &str, value: &str) -> Result<(), String>;
    /// true when there was an item to delete
    fn delete(&self, name: &str) -> bool;
}

/// The system keychain's items, service "com.renviel.app".
struct KeychainItems;

impl KeychainItems {
    fn entry(name: &str) -> Option<keyring::Entry> {
        keyring::Entry::new("com.renviel.app", name).ok()
    }
}

impl Items for KeychainItems {
    fn get(&self, name: &str) -> Option<String> {
        Self::entry(name)?.get_password().ok()
    }
    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        Self::entry(name)
            .ok_or("the system keychain isn't available")?
            .set_password(value)
            .map_err(|e| e.to_string())
    }
    fn delete(&self, name: &str) -> bool {
        Self::entry(name).is_some_and(|e| e.delete_credential().is_ok())
    }
}

/// UTF-16 units one item holds: Credential Manager's 2560-byte blob, which
/// keyring 3 fills with the password as UTF-16 (`windows.rs` refuses
/// `encode_utf16().count() * 2 > 2560`). macOS has no such limit: one item.
#[cfg(target_os = "windows")]
const PART_UNITS: usize = 1280;
#[cfg(not(target_os = "windows"))]
const PART_UNITS: usize = usize::MAX;

/// One value over numbered items, each at most `max` UTF-16 units: part 0
/// is `mcp-secret:<id>` (all a short value needs), part k `mcp-secret:<id>.k`.
/// Every part but the last is full (a cut falls at most one unit short, a
/// character outside the BMP being two), so a read goes on only past a full
/// part: a short value costs one read, as before.
pub struct Parted<I: Items> {
    items: I,
    max: usize,
}

impl<I: Items> Parted<I> {
    fn name(id: &str, k: usize) -> String {
        if k == 0 {
            account(id)
        } else {
            format!("{}.{k}", account(id))
        }
    }

    fn full(&self, part: &str) -> bool {
        part.encode_utf16().count() + 1 >= self.max
    }

    /// `value` cut at character boundaries, each part at most `max` units
    fn split<'a>(&self, value: &'a str) -> Vec<&'a str> {
        let mut parts = Vec::new();
        let (mut start, mut units) = (0, 0);
        for (i, c) in value.char_indices() {
            if units + c.len_utf16() > self.max {
                parts.push(&value[start..i]);
                (start, units) = (i, 0);
            }
            units += c.len_utf16();
        }
        parts.push(&value[start..]);
        parts
    }
}

impl<I: Items> Vault for Parted<I> {
    fn get(&self, id: &str) -> Option<String> {
        let mut out = self.items.get(&Self::name(id, 0))?;
        let mut k = 1;
        let mut last_full = self.full(&out);
        while last_full {
            let Some(p) = self.items.get(&Self::name(id, k)) else { break };
            last_full = self.full(&p);
            out.push_str(&p);
            k += 1;
        }
        Some(out).filter(|v| !v.is_empty())
    }
    fn set(&self, id: &str, value: &str) -> Result<(), String> {
        let parts = self.split(value);
        for (k, p) in parts.iter().enumerate() {
            if let Err(e) = self.items.set(&Self::name(id, k), p) {
                // nothing half-written stays behind
                (0..k).for_each(|j| {
                    self.items.delete(&Self::name(id, j));
                });
                return Err(e);
            }
        }
        // a read goes on past a full last part: a longer value written under
        // this id before must not lend it its tail
        if parts.last().is_some_and(|p| self.full(p)) {
            let mut k = parts.len();
            while self.items.delete(&Self::name(id, k)) {
                k += 1;
            }
        }
        Ok(())
    }
    fn delete(&self, id: &str) {
        let mut k = 0;
        while self.items.delete(&Self::name(id, k)) && self.max != usize::MAX {
            k += 1;
        }
    }
}

/// The system keychain, a long value over several items on Windows.
pub struct Keychain;

impl Keychain {
    fn parted() -> Parted<KeychainItems> {
        Parted { items: KeychainItems, max: PART_UNITS }
    }
}

impl Vault for Keychain {
    fn get(&self, id: &str) -> Option<String> {
        Self::parted().get(id)
    }
    fn set(&self, id: &str, value: &str) -> Result<(), String> {
        Self::parted().set(id, value)
    }
    fn delete(&self, id: &str) {
        Self::parted().delete(id)
    }
}

/// id → value, for the items read or written since launch
static CACHE: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

fn cached(id: &str) -> Option<String> {
    CACHE.lock().unwrap_or_else(|e| e.into_inner()).as_ref()?.get(id).cloned()
}

fn remember(id: &str, value: &str) {
    CACHE.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(id.to_string(), value.to_string());
}

fn forget(id: &str) {
    if let Some(m) = CACHE.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        m.remove(id);
    }
}

/// The value behind `id`: from memory, else one keychain read (outside the
/// cache's lock: it can wait on a prompt).
fn value_of(vault: &dyn Vault, id: &str) -> Option<String> {
    if let Some(v) = cached(id) {
        return Some(v);
    }
    let v = vault.get(id)?;
    remember(id, &v);
    Some(v)
}

/// The arg that holds a secret in a server written that way by Renviel
/// itself: the retired directory entry for Postgres (mcp-catalog.ts
/// `RETIRED`, `npx -y @modelcontextprotocol/server-postgres {dsn}`) put the
/// connection string, password included, in args, and the server reads it
/// only from there. Its install keeps the DSN in the keychain like an env
/// value, a reference in args. Mirrored by mcp-secrets.ts `mcpSecretArg`.
pub fn secret_arg(s: &McpServer) -> Option<usize> {
    let a = &s.args;
    (s.name.trim() == "postgres"
        && s.command.trim() == "npx"
        && a.len() >= 3
        && a[0] == "-y"
        && a[1] == "@modelcontextprotocol/server-postgres")
        .then_some(2)
}

/// Every id the servers' env values and args name.
pub fn ids(servers: &[McpServer]) -> HashSet<String> {
    servers.iter().flat_map(|s| s.env.values().chain(&s.args)).filter_map(|v| ref_id(v)).map(str::to_string).collect()
}

/// What a stash did: how many values it moved, and how many it couldn't
/// (left plain).
#[derive(Debug, Default, PartialEq)]
pub struct Stashed {
    pub moved: usize,
    pub failed: usize,
}

/// Where a value sits in a server.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Slot<'a> {
    Env(&'a str),
    Arg(usize),
}

struct Stash<'a> {
    vault: &'a dyn Vault,
    known: HashSet<String>,
    reuse: HashMap<String, String>,
    out: Stashed,
}

impl Stash<'_> {
    /// One value: a reference this computer holds stays, one it doesn't takes
    /// `own` (or is cleared), a plain one moves to the vault.
    fn value(&mut self, v: &mut String, own: Option<&str>) {
        if let Some(id) = ref_id(v) {
            if !self.known.contains(id) {
                *v = own.map(str::to_string).unwrap_or_default();
            }
            return;
        }
        if v.is_empty() {
            return;
        }
        if let Some(r) = self.reuse.get(v.as_str()) {
            *v = r.clone();
            return;
        }
        let (r, id) = new_ref();
        match self.vault.set(&id, v) {
            Ok(()) => {
                remember(&id, v);
                self.reuse.insert(v.clone(), r.clone());
                *v = r;
                self.out.moved += 1;
            }
            Err(_) => self.out.failed += 1,
        }
    }
}

/// Move the plain env values of `servers` (and a [`secret_arg`]) into the
/// vault, a reference in their place. `stored` = the servers saved now: a
/// plain value equal to one of theirs takes its reference again (the
/// webview keeps what it sent, so every later save sends a typed key back
/// in plain; it must not become a new item each time), and a reference none
/// of them holds (an export from before that value was replaced, or a file
/// from another computer: it names nothing here) takes the one the stored
/// server of the same name holds in the same place, or is cleared when
/// there is none. So importing an export never frees this computer's own
/// items. A value the vault refuses stays plain.
pub fn stash_in(vault: &dyn Vault, servers: &mut [McpServer], stored: &[McpServer]) -> Stashed {
    // (server name, place) → the reference this computer holds there
    let own: HashMap<(&str, Slot), &str> = stored
        .iter()
        .flat_map(|s| {
            let env = s.env.iter().map(|(k, v)| (Slot::Env(k.as_str()), v));
            let args = s.args.iter().enumerate().map(|(i, v)| (Slot::Arg(i), v));
            env.chain(args).filter(|(_, v)| is_ref(v)).map(move |(at, v)| ((s.name.as_str(), at), v.as_str()))
        })
        .collect();
    let mut st = Stash { vault, known: ids(stored), reuse: HashMap::new(), out: Stashed::default() };
    for id in &st.known {
        if let Some(v) = cached(id) {
            st.reuse.entry(v).or_insert_with(|| format!("{REF_PREFIX}{id}"));
        }
    }
    for s in servers.iter_mut() {
        // the same order every time (a HashMap's isn't)
        let mut keys: Vec<String> = s.env.keys().cloned().collect();
        keys.sort();
        for k in keys {
            let Some(v) = s.env.get_mut(&k) else { continue };
            st.value(v, own.get(&(s.name.as_str(), Slot::Env(&k))).copied());
        }
        // args stay plain, but for a reference and the retired Postgres DSN
        let secret = secret_arg(s);
        for (i, a) in s.args.iter_mut().enumerate() {
            if is_ref(a) || secret == Some(i) {
                st.value(a, own.get(&(s.name.as_str(), Slot::Arg(i))).copied());
            }
        }
    }
    st.out
}

/// [`stash_in`] the system keychain. A failure is logged (never the value).
pub fn stash(servers: &mut [McpServer], stored: &[McpServer]) -> Stashed {
    let r = stash_in(&Keychain, servers, stored);
    if r.failed > 0 {
        crate::store::log_error(&format!(
            "{} MCP server value(s) couldn't go into the system keychain and stay in settings.json for now",
            r.failed
        ));
    }
    r
}

/// The ids `before` names and `after` no longer does: their items go once
/// the settings without them are on disk.
pub fn removed_ids(before: &[McpServer], after: &[McpServer]) -> Vec<String> {
    let keep = ids(after);
    let mut gone: Vec<String> = ids(before).into_iter().filter(|id| !keep.contains(id)).collect();
    gone.sort();
    gone
}

pub fn delete_in(vault: &dyn Vault, ids: &[String]) {
    for id in ids {
        forget(id);
        vault.delete(id);
    }
}

/// [`delete_in`] the keychain, off the calling thread (a delete is a
/// keychain access too).
pub fn delete(ids: Vec<String>) {
    if ids.is_empty() {
        return;
    }
    for id in &ids {
        forget(id);
    }
    std::thread::spawn(move || delete_in(&Keychain, &ids));
}

/// `env` as the server gets it: references replaced by their values. A
/// value the vault doesn't have (a denied prompt, an item removed by hand)
/// leaves its variable out, so the server reports it missing instead of
/// getting a reference as its key.
pub fn resolve_env_in(vault: &dyn Vault, env: &HashMap<String, String>) -> HashMap<String, String> {
    env.iter()
        .filter_map(|(k, v)| match ref_id(v) {
            Some(id) => value_of(vault, id).map(|v| (k.clone(), v)),
            None => Some((k.clone(), v.clone())),
        })
        .collect()
}

/// `args` as the server gets them: a reference replaced by its value, or by
/// "" when the vault doesn't have it (an arg keeps its place).
pub fn resolve_args_in(vault: &dyn Vault, args: &[String]) -> Vec<String> {
    args.iter().map(|a| ref_id(a).map_or_else(|| a.clone(), |id| value_of(vault, id).unwrap_or_default())).collect()
}

pub fn resolve_args(args: &[String]) -> Vec<String> {
    if !args.iter().any(|a| is_ref(a)) {
        return args.to_vec();
    }
    resolve_args_in(&Keychain, args)
}

pub fn resolve_env(env: &HashMap<String, String>) -> HashMap<String, String> {
    if !env.values().any(|v| is_ref(v)) {
        return env.clone();
    }
    resolve_env_in(&Keychain, env)
}

/// The references among `refs` whose value can't be read here: settings.json
/// copied from another computer or restored from a backup, an item removed
/// by hand, a denied prompt. Settings → MCP shows those as missing (the
/// server would start without the variable). Anything else is skipped.
pub fn missing_in(vault: &dyn Vault, refs: &[String]) -> Vec<String> {
    let mut out: Vec<String> =
        refs.iter().filter(|r| ref_id(r).is_some_and(|id| value_of(vault, id).is_none())).cloned().collect();
    out.sort();
    out.dedup();
    out
}

pub fn missing(refs: &[String]) -> Vec<String> {
    missing_in(&Keychain, refs)
}

/// Read every value the servers name and memory doesn't hold yet: called
/// before a lock others wait on, so a keychain prompt never holds it.
pub fn warm(servers: &[McpServer]) {
    for id in ids(servers) {
        if cached(&id).is_none() {
            let _ = value_of(&Keychain, &id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[derive(Default)]
    struct Mem {
        items: RefCell<HashMap<String, String>>,
        refuse: bool,
    }
    impl Vault for Mem {
        fn get(&self, id: &str) -> Option<String> {
            self.items.borrow().get(id).cloned()
        }
        fn set(&self, id: &str, value: &str) -> Result<(), String> {
            if self.refuse {
                return Err("locked".into());
            }
            self.items.borrow_mut().insert(id.into(), value.into());
            Ok(())
        }
        fn delete(&self, id: &str) {
            self.items.borrow_mut().remove(id);
        }
    }

    fn server(name: &str, env: &[(&str, &str)]) -> McpServer {
        McpServer {
            name: name.into(),
            command: "npx".into(),
            args: vec!["-y".into(), "srv".into()],
            env: env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            profiles: vec![],
            off: vec![],
        }
    }

    #[test]
    fn only_what_renviel_writes_is_a_reference() {
        let (r, id) = new_ref();
        assert_eq!(ref_id(&r), Some(id.as_str()));
        assert!(!is_ref("renviel-keychain:"));
        assert!(!is_ref("renviel-keychain:XYZ"));
        assert!(!is_ref(&format!("{REF_PREFIX}{}", "A".repeat(32))));
        assert!(!is_ref(&format!(" {r}")));
        assert!(!is_ref("sk-live-123"));
    }

    #[test]
    fn plain_values_move_to_the_vault_and_only_a_reference_stays() {
        let vault = Mem::default();
        let mut servers = vec![server("gh", &[("GITHUB_TOKEN", "ghp_secret"), ("EMPTY", "")])];
        let r = stash_in(&vault, &mut servers, &[]);
        assert_eq!(r, Stashed { moved: 1, failed: 0 });
        let v = &servers[0].env["GITHUB_TOKEN"];
        let id = ref_id(v).expect("a reference");
        assert_eq!(vault.get(id).as_deref(), Some("ghp_secret"));
        // an empty value is nothing to keep
        assert_eq!(servers[0].env["EMPTY"], "");
        // what settings.json gets holds no value
        let json = serde_json::to_string(&servers).unwrap();
        assert!(!json.contains("ghp_secret"), "{json}");
        // the CLI gets the value back
        let env = resolve_env_in(&vault, &servers[0].env);
        assert_eq!(env["GITHUB_TOKEN"], "ghp_secret");
        assert_eq!(env["EMPTY"], "");
    }

    #[test]
    fn a_refused_write_keeps_the_plain_value() {
        let vault = Mem { refuse: true, ..Default::default() };
        let mut servers = vec![server("gh", &[("TOKEN", "keep-me")])];
        assert_eq!(stash_in(&vault, &mut servers, &[]), Stashed { moved: 0, failed: 1 });
        assert_eq!(servers[0].env["TOKEN"], "keep-me");
        // and the next try (the next launch) moves it
        let vault = Mem::default();
        let stored = servers.clone();
        assert_eq!(stash_in(&vault, &mut servers, &stored).moved, 1);
        assert!(is_ref(&servers[0].env["TOKEN"]));
    }

    #[test]
    fn a_value_sent_back_in_plain_keeps_its_item() {
        let vault = Mem::default();
        let typed = vec![server("gh", &[("TOKEN", "abc")])];
        let mut saved = typed.clone();
        stash_in(&vault, &mut saved, &[]);
        // the webview still holds what it sent: the next save sends "abc" again
        let mut again = typed.clone();
        assert_eq!(stash_in(&vault, &mut again, &saved).moved, 0);
        assert_eq!(again[0].env["TOKEN"], saved[0].env["TOKEN"]);
        assert_eq!(vault.items.borrow().len(), 1);
        assert!(removed_ids(&saved, &again).is_empty());
        // a renamed server or variable keeps it too
        let mut renamed = vec![server("github", &[("GH_TOKEN", "abc")])];
        stash_in(&vault, &mut renamed, &saved);
        assert_eq!(renamed[0].env["GH_TOKEN"], saved[0].env["TOKEN"]);
        // and a reference sent as it is stays
        let mut refs = saved.clone();
        stash_in(&vault, &mut refs, &saved);
        assert!(refs == saved);
    }

    #[test]
    fn a_reference_this_machine_does_not_hold_is_cleared() {
        let vault = Mem::default();
        let (foreign, _) = new_ref();
        let mut servers = vec![server("gh", &[("TOKEN", &foreign)])];
        stash_in(&vault, &mut servers, &[]);
        assert_eq!(servers[0].env["TOKEN"], "");
    }

    #[test]
    fn importing_an_export_keeps_this_machines_items() {
        let vault = Mem::default();
        let mut stored = vec![server("gh", &[("TOKEN", "abc")]), server("db", &[("URL", "pg://x")])];
        stash_in(&vault, &mut stored, &[]);
        // the export holds the references as they are (settingsForExport):
        // imported back here, every one stays and no item is freed
        let mut imported = stored.clone();
        stash_in(&vault, &mut imported, &stored);
        assert!(imported == stored);
        assert!(removed_ids(&stored, &imported).is_empty());
        // an export from before a value was replaced (its item freed since),
        // or one from another computer: the same server and variable keep
        // this computer's reference
        let (stale, _) = new_ref();
        let mut old = vec![server("gh", &[("TOKEN", &stale)]), server("new", &[("TOKEN", &stale)])];
        stash_in(&vault, &mut old, &stored);
        assert_eq!(old[0].env["TOKEN"], stored[0].env["TOKEN"]);
        // a server this computer doesn't have gets nothing
        assert_eq!(old[1].env["TOKEN"], "");
        let freed = removed_ids(&stored, &old);
        assert_eq!(freed, vec![ref_id(&stored[1].env["URL"]).unwrap().to_string()]);
    }

    #[test]
    fn a_removed_server_or_value_frees_its_item() {
        let vault = Mem::default();
        let mut before = vec![server("a", &[("K", "one")]), server("b", &[("K", "two"), ("L", "three")])];
        stash_in(&vault, &mut before, &[]);
        assert_eq!(vault.items.borrow().len(), 3);
        // b's L replaced, a removed
        let mut after = vec![server("b", &[("K", "two"), ("L", "four")])];
        stash_in(&vault, &mut after, &before);
        let gone = removed_ids(&before, &after);
        assert_eq!(gone.len(), 2);
        delete_in(&vault, &gone);
        let left: HashSet<String> = vault.items.borrow().values().cloned().collect();
        assert_eq!(left, ["two", "four"].iter().map(|s| s.to_string()).collect());
        // a value two servers share stays while one holds it
        let mut shared = vec![server("x", &[("K", "two")]), server("y", &[("K", "two")])];
        stash_in(&vault, &mut shared, &after);
        assert_eq!(shared[0].env["K"], shared[1].env["K"]);
        assert!(removed_ids(&shared, &shared[1..]).is_empty());
    }

    #[test]
    fn a_value_the_vault_lost_leaves_its_variable_out() {
        let vault = Mem::default();
        let (r, _) = new_ref();
        let env: HashMap<String, String> = [("TOKEN".to_string(), r), ("MODE".to_string(), "off".to_string())].into();
        let out = resolve_env_in(&vault, &env);
        assert_eq!(out.len(), 1);
        assert_eq!(out["MODE"], "off");
        // plain env passes through without a keychain access
        let plain: HashMap<String, String> = [("A".to_string(), "b".to_string())].into();
        assert_eq!(resolve_env(&plain), plain);
    }

    #[derive(Default)]
    struct MemItems {
        items: RefCell<HashMap<String, String>>,
        refuse_from: Option<usize>,
    }
    impl Items for MemItems {
        fn get(&self, name: &str) -> Option<String> {
            self.items.borrow().get(name).cloned()
        }
        fn set(&self, name: &str, value: &str) -> Result<(), String> {
            if self.refuse_from.is_some_and(|n| self.items.borrow().len() >= n) {
                return Err("full".into());
            }
            self.items.borrow_mut().insert(name.into(), value.into());
            Ok(())
        }
        fn delete(&self, name: &str) -> bool {
            self.items.borrow_mut().remove(name).is_some()
        }
    }

    #[test]
    fn a_long_value_goes_over_numbered_items_and_comes_back_whole() {
        let v = Parted { items: MemItems::default(), max: 4 };
        v.set("id", "abcdefghij").unwrap();
        let names: HashSet<String> = v.items.items.borrow().keys().cloned().collect();
        assert_eq!(names, ["mcp-secret:id", "mcp-secret:id.1", "mcp-secret:id.2"].iter().map(|s| s.to_string()).collect());
        assert_eq!(v.get("id").as_deref(), Some("abcdefghij"));
        // no item over the limit, in UTF-16 units like Credential Manager counts
        assert!(v.items.items.borrow().values().all(|p| p.encode_utf16().count() <= 4));
        // a short value is one item, read once
        v.set("short", "ab").unwrap();
        assert!(v.items.get("mcp-secret:short.1").is_none());
        assert_eq!(v.get("short").as_deref(), Some("ab"));
        // an exact multiple: the read looks once past its last full part
        v.set("even", "abcdefgh").unwrap();
        assert_eq!(v.get("even").as_deref(), Some("abcdefgh"));
        // a longer value written under the id before lends it no tail
        v.set("id", "wxyz1234").unwrap();
        assert_eq!(v.get("id").as_deref(), Some("wxyz1234"));
        assert!(v.items.get("mcp-secret:id.2").is_none());
        // characters outside the BMP are never cut in half
        v.set("emoji", "😀😀a😀").unwrap();
        assert_eq!(v.get("emoji").as_deref(), Some("😀😀a😀"));
        let v3 = Parted { items: MemItems::default(), max: 3 };
        v3.set("e", "😀😀😀").unwrap();
        assert_eq!(v3.get("e").as_deref(), Some("😀😀😀"));
        // delete takes every part
        v.delete("id");
        v.delete("emoji");
        assert!(v.items.items.borrow().keys().all(|k| !k.starts_with("mcp-secret:id") && !k.starts_with("mcp-secret:emoji")));
    }

    #[test]
    fn a_refused_part_leaves_nothing_behind() {
        let v = Parted { items: MemItems { refuse_from: Some(2), ..Default::default() }, max: 4 };
        assert!(v.set("id", "abcdefghij").is_err());
        assert!(v.items.items.borrow().is_empty());
        assert_eq!(v.get("id"), None);
    }

    #[test]
    fn one_item_where_the_keychain_has_no_limit() {
        let v = Parted { items: MemItems::default(), max: usize::MAX };
        let long = "x".repeat(5000);
        v.set("id", &long).unwrap();
        assert_eq!(v.items.items.borrow().len(), 1);
        assert_eq!(v.get("id"), Some(long));
        v.delete("id");
        assert!(v.items.items.borrow().is_empty());
    }

    #[test]
    fn a_reference_without_its_item_is_reported_missing() {
        let vault = Mem::default();
        let mut servers = vec![server("gh", &[("TOKEN", "abc")])];
        stash_in(&vault, &mut servers, &[]);
        let held = servers[0].env["TOKEN"].clone();
        let (gone, _) = new_ref();
        let refs = vec![held, gone.clone(), gone.clone(), "plain".to_string(), "renviel-keychain:nope".to_string()];
        assert_eq!(missing_in(&vault, &refs), vec![gone]);
        assert!(missing_in(&vault, &[]).is_empty());
    }

    #[test]
    fn the_retired_postgres_dsn_moves_to_the_vault_and_comes_back_at_launch() {
        let vault = Mem::default();
        let dsn = "postgresql://me:hunter2@db/app";
        let pg = |dsn: &str| McpServer {
            name: "postgres".into(),
            command: "npx".into(),
            args: vec!["-y".into(), "@modelcontextprotocol/server-postgres".into(), dsn.into()],
            env: HashMap::new(),
            profiles: vec![],
            off: vec![],
        };
        let mut servers = vec![pg(dsn)];
        assert_eq!(stash_in(&vault, &mut servers, &[]).moved, 1);
        assert!(is_ref(&servers[0].args[2]));
        assert!(!serde_json::to_string(&servers).unwrap().contains("hunter2"));
        assert_eq!(resolve_args_in(&vault, &servers[0].args)[2], dsn);
        // its reference counts like an env one: kept on a save, freed on removal
        let mut again = servers.clone();
        stash_in(&vault, &mut again, &servers);
        assert!(again == servers);
        assert!(removed_ids(&servers, &again).is_empty());
        assert_eq!(removed_ids(&servers, &[]).len(), 1);
        // an export from elsewhere keeps this computer's DSN
        let (foreign, _) = new_ref();
        let mut imported = vec![pg(&foreign)];
        stash_in(&vault, &mut imported, &servers);
        assert_eq!(imported[0].args[2], servers[0].args[2]);
        // a missing item leaves the arg empty, in its place
        let (gone, _) = new_ref();
        assert_eq!(resolve_args_in(&vault, &["-y".into(), gone]), ["-y", ""]);
        // any other server's args stay as written, a person's own postgres too
        let mut own = vec![server("db", &[]), McpServer { name: "postgres".into(), command: "uvx".into(), args: vec!["pg-mcp".into(), dsn.into()], ..pg(dsn) }];
        own[0].args.push(dsn.into());
        let before = own.clone();
        assert_eq!(stash_in(&vault, &mut own, &[]).moved, 0);
        assert!(own == before);
        // plain args pass through without a keychain access
        assert_eq!(resolve_args(&before[0].args), before[0].args);
    }

    /// The real OS keychain, with a throwaway id: set, read, overwrite,
    /// delete, read again. The guard deletes the item even when an assertion
    /// fails. `cargo test mcp_secrets -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn the_keychain_round_trips_a_value() {
        struct Cleanup(String);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                Keychain.delete(&self.0);
            }
        }
        let (_, id) = new_ref();
        let _cleanup = Cleanup(id.clone());
        assert_eq!(Keychain.get(&id), None);
        Keychain.set(&id, "first").unwrap();
        assert_eq!(Keychain.get(&id).as_deref(), Some("first"));
        Keychain.set(&id, "second").unwrap();
        assert_eq!(Keychain.get(&id).as_deref(), Some("second"));
        // a value over Credential Manager's 2560-byte item (split on Windows)
        let long = "j".repeat(3000);
        Keychain.set(&id, &long).unwrap();
        assert_eq!(Keychain.get(&id), Some(long));
        Keychain.delete(&id);
        assert_eq!(Keychain.get(&id), None);
    }
}
