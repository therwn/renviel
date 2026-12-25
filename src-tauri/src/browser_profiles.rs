//! Profiles of the in-app browser: where a pane keeps its cookies and site
//! data.
//!
//! * `default`: one persistent store of its own, apart from the app's (macOS
//!   14+: `WKWebsiteDataStore(forIdentifier:)` with a fixed id; macOS 13: the
//!   app's default store, which can't be cleared from here; Windows: a WebView2
//!   data folder of its own).
//! * `temp`: this session's only, gone when Renviel quits (macOS: a
//!   non-persistent store kept per session for the app's run; Windows: a data
//!   folder under `~/.renviel/tmp/browser-temp`, removed at the next launch).
//! * a named profile (`Settings.browser_profiles`, 32 hex digits): persistent,
//!   each apart (macOS 14+; Windows: its own data folder).
//!
//! The webview names a profile; Rust checks it against the settings. Cookies
//! are never imported from another browser (that would mean reading Chrome's
//! encrypted cookies and its keychain item).

use crate::model::{BrowserProfile, Settings};
use std::path::PathBuf;

/// at most this many named profiles
const MAX_PROFILES: usize = 20;

#[derive(Clone, Debug, PartialEq)]
pub enum Store {
    Default,
    /// a session's temporary store, by session id
    Temp(String),
    Named([u8; 16]),
}

/// The default profile's macOS data store id (never zero: WebKit throws).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const DEFAULT_ID: [u8; 16] = [0x72, 0x65, 0x6e, 0x76, 0x69, 0x65, 0x6c, 0x2d, 0x62, 0x72, 0x6f, 0x77, 0x73, 0x65, 0x72, 0x01];

fn plain_id(s: &str) -> bool {
    s.len() <= 100 && !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn id_bytes(id: &str) -> Option<[u8; 16]> {
    if id.len() != 32 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0u8; 16];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(&id[i * 2..i * 2 + 2], 16).ok()?;
    }
    (out != [0u8; 16]).then_some(out)
}

/// The store a pane opens with: `profile` as the webview names it, checked.
pub fn resolve(profile: Option<&str>, session: Option<&str>, settings: &Settings) -> Result<Store, String> {
    match profile.unwrap_or("default") {
        "default" => Ok(Store::Default),
        "temp" => {
            let s = session.filter(|s| plain_id(s)).ok_or("browser-profile:no-session")?;
            Ok(Store::Temp(s.to_string()))
        }
        id => {
            let known = settings.browser_profiles.iter().any(|p| p.id == id);
            id_bytes(id).filter(|_| known).map(Store::Named).ok_or_else(|| "browser-profile:unknown".into())
        }
    }
}

/// A new named profile (the name trimmed, one line, ≤ 60 characters).
pub fn add(settings: &mut Settings, name: &str) -> Result<BrowserProfile, String> {
    let name: String = name.trim().chars().filter(|c| !c.is_control()).take(60).collect();
    if name.is_empty() {
        return Err("browser-profile:name".into());
    }
    if settings.browser_profiles.len() >= MAX_PROFILES {
        return Err("browser-profile:too-many".into());
    }
    let p = BrowserProfile { id: uuid::Uuid::new_v4().simple().to_string(), name };
    settings.browser_profiles.push(p.clone());
    Ok(p)
}

/// Windows (and anything not macOS): the WebView2 data folder of a store.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn data_dir(store: &Store) -> PathBuf {
    let app = crate::store::app_dir();
    match store {
        Store::Default => app.join("browser-profiles").join("default"),
        Store::Temp(s) => temp_root().join(s),
        Store::Named(id) => app.join("browser-profiles").join(hex(id)),
    }
}

pub fn temp_root() -> PathBuf {
    crate::store::app_dir().join("tmp").join("browser-temp")
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn hex(id: &[u8; 16]) -> String {
    id.iter().map(|b| format!("{b:02x}")).collect()
}

/// Launch: the temporary profiles of the last run go (Windows folders; macOS
/// ones never reach the disk).
pub fn prune_temp() {
    let _ = std::fs::remove_dir_all(temp_root());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles_resolve_only_to_what_the_settings_hold() {
        let mut s = Settings::default();
        assert_eq!(resolve(None, None, &s), Ok(Store::Default));
        assert_eq!(resolve(Some("temp"), Some("s-1"), &s), Ok(Store::Temp("s-1".into())));
        assert!(resolve(Some("temp"), None, &s).is_err());
        assert!(resolve(Some("temp"), Some("../x"), &s).is_err());
        let p = add(&mut s, "  Work\naccount  ").unwrap();
        assert_eq!(p.name, "Workaccount");
        assert_eq!(p.id.len(), 32);
        assert_eq!(resolve(Some(&p.id), None, &s), Ok(Store::Named(id_bytes(&p.id).unwrap())));
        // an id the settings don't hold, or not an id at all
        assert!(resolve(Some(&"a".repeat(32)), None, &s).is_err());
        assert!(resolve(Some("../../x"), None, &s).is_err());
        assert!(add(&mut s, "   ").is_err());
    }

    #[test]
    fn ids_are_32_hex_digits_never_zero() {
        assert_eq!(id_bytes("0123456789abcdef0123456789ABCDEF").map(|b| hex(&b)), Some("0123456789abcdef0123456789abcdef".into()));
        assert!(id_bytes(&"0".repeat(32)).is_none());
        assert!(id_bytes("xyz").is_none());
        assert_ne!(DEFAULT_ID, [0u8; 16]);
    }

    #[test]
    fn each_store_has_its_own_folder() {
        let a = data_dir(&Store::Default);
        let b = data_dir(&Store::Temp("s1".into()));
        let c = data_dir(&Store::Named([7; 16]));
        assert!(a != b && b != c && a != c);
        assert!(b.starts_with(temp_root()));
    }

    #[test]
    fn the_list_is_kept_when_settings_are_saved() {
        let mut stored = Settings::default();
        add(&mut stored, "Work").unwrap();
        let mut incoming = Settings::default();
        crate::folder_trust::keep_stored(&mut incoming, &stored);
        assert_eq!(incoming.browser_profiles, stored.browser_profiles);
    }
}
