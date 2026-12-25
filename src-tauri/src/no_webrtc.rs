//! WebRTC off in the app's own webviews (agent visuals).
//!
//! An agent's visual runs in a sandboxed frame under a policy with no fetch
//! and no loads (visuals.rs), but no directive of a Content-Security-Policy
//! covers WebRTC: an `RTCPeerConnection`'s ICE gathering reaches a STUN/TURN
//! host the script names, which can carry data in the host name or the TURN
//! user name. `BOOT` taking the constructor off the visual's window wasn't a
//! wall: a nested `srcdoc` frame is a fresh document with its own
//! `RTCPeerConnection` (a WKWebView probe created one there and got through
//! `setLocalDescription`), and `frame-src` doesn't refuse `srcdoc`. The same
//! goes for `<link rel=preconnect>` / `<link rel=dns-prefetch>`: no CSP
//! directive covers them, and a host name the page names is looked up (and
//! connected to) whatever the policy says.
//!
//! - **macOS**: every app webview (not an in-app browser pane, which shows
//!   the web) gets WebKit's private `peerConnectionEnabled` preference off
//!   the moment it exists (`init`'s `on_webview_ready`), through KVC like
//!   browser.rs's `mediaDevicesEnabled`, read back. WebKit then gives no frame
//!   created afterwards `RTCPeerConnection` (nor the `webkit` one): the
//!   visual's frame and any frame inside it alike (Swift probe on macOS
//!   26.6.2, `real_webkit_gives_no_visual_frame_webrtc`). The app's scheme
//!   serves a visual only to a webview where that read-back said off
//!   (`may_serve`), so a macOS that drops the key shows no visual rather than
//!   one with WebRTC. Capture and speech (`navigator.mediaDevices`,
//!   `webkitSpeechRecognition`, which dictation uses) are other settings and
//!   stay on.
//!   Link hints get two layers, and neither decides whether a visual is shown
//!   (requiring both switches hid every visual on a
//!   WebKit without one of them, which is most WebKits Renviel runs on):
//!   (1) `HINT_RULES`, a content rule list on every app webview that blocks
//!   `ping` loads, which is what WebKit checks a preconnect and a
//!   dns-prefetch as (since its 2025-06 change ce84da3fd2, in every frame);
//!   (2) WebKit's internal features `LinkPreconnect` and
//!   `LinkDNSPrefetchEnabled` off where this WebKit lists them
//!   (`HINT_FEATURES`, through `WKPreferences._features`, macOS 13.3 on, else
//!   its experimental feature list), and the older
//!   `_setDNSPrefetchingEnabled:` (WebKit's switch for link dns-prefetch until
//!   2025-02, off by default; an empty stub since, so it is set and not read
//!   back). `LinkDNSPrefetchEnabled` (2025-02, on by default) was removed in
//!   2026-03, making `<link rel=dns-prefetch>` unconditional: there the rule
//!   list is what covers it. A WebKit from before the rule change whose
//!   lists lack `LinkPreconnect` (macOS 13.0 to 13.2 without a Safari update
//!   may be one) keeps `<link rel=preconnect>`: a visual there can make the
//!   Mac look up and connect to a host it names.
//! - **Windows**: Chromium has no switch that removes `RTCPeerConnection`,
//!   and `--force-webrtc-ip-handling-policy` (tried first) is read only by
//!   content_shell: Chrome and Edge 158 rebuild the policy from the profile
//!   and still sent STUN with it. What Chromium does
//!   honour is the page's own `Connection-Allowlist` header (Connection
//!   Allowlists: an origin trial in Chromium 148 to 151, on for every page
//!   from 152, per its blink-dev intent to ship and the Chrome blog; WebRTC,
//!   preconnect and DNS prefetch were covered during the trial): with
//!   `webrtc=block` the document is "administratively prohibited" from ICE,
//!   so `RTCPeerConnection` drops every ICE server and every remote
//!   candidate and gathers nothing.
//!   Frames of a local scheme inherit the policy (`srcdoc` and `data:`
//!   checked), so a frame inside the visual can't get out of it. Every page
//!   the scheme serves carries `CONNECTION_ALLOWLIST` (`visuals::HEADERS`);
//!   the empty list `()` also blocks every other connection, preconnect
//!   included, which the visual's policy refuses anyway (`data:` and `blob:`
//!   images still draw). Chromium parses it where it parses CSP
//!   (`PopulateParsedHeaders`), so the app scheme's responses should carry it
//!   as they carry the CSP header. Checked with
//!   `real_chromium_blocks_visual_webrtc` in Edge 158 on macOS (WebView2's
//!   engine; not run in WebView2 on Windows, nor in 152 to 157, which this
//!   Mac doesn't have). A WebView2 older than `MIN_WEBVIEW2` doesn't apply
//!   the header, so there the scheme serves no visual (`may_serve`, from
//!   `tauri::webview_version`, read once as the first webview is made: the
//!   engine a running app uses is the one it started with), and the card says
//!   what to update (`Refused`).

use serde_json::{json, Value};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::Runtime;

/// WebKit's private `WKPreferences` key for WebRTC (`_setPeerConnectionEnabled:`).
#[cfg(any(target_os = "macos", test))]
pub const PEER_CONNECTION_KEY: &str = "peerConnectionEnabled";

/// WebKit's internal features (`WKPreferences._features` keys) for the link
/// hints no CSP covers: `<link rel=preconnect>` and `<link rel=dns-prefetch>`.
/// Turned off where this WebKit has them; their absence hides no visual.
#[cfg(any(target_os = "macos", test))]
pub const HINT_FEATURES: [&str; 2] = ["LinkPreconnect", "LinkDNSPrefetchEnabled"];

/// The content rule list of every app webview: WebKit checks a preconnect
/// and a dns-prefetch against content rules as a `ping` load (since its
/// change ce84da3fd2, 2025-06), in every frame of the view. The app itself
/// sends no ping or beacon.
#[cfg(any(target_os = "macos", test))]
pub const HINT_RULES: &str = r#"[{"trigger":{"url-filter":".*","resource-type":["ping"]},"action":{"type":"block"}}]"#;

/// The rule list's name in WebKit's store.
#[cfg(target_os = "macos")]
const HINT_RULES_ID: &str = "renviel-no-link-hints";

/// The `Connection-Allowlist` of every page the visual scheme serves: no
/// connection at all, and no WebRTC (Chromium; WebKit ignores the header).
pub const CONNECTION_ALLOWLIST: &str = "();webrtc=block";

/// The first WebView2 that applies `Connection-Allowlist` to every page:
/// Chromium 152 shipped Connection Allowlists (148 to 151 had them only as
/// an origin trial, for pages with a token).
pub const MIN_WEBVIEW2: u32 = 152;

/// Why the app's scheme serves no visual to a webview; the card says it in
/// the person's language and the agent's tool result says it too.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    /// a WebView2 older than `MIN_WEBVIEW2` (its version)
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    OldWebview2(String),
    /// WebView2's version couldn't be read
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    UnknownWebview2,
    /// this macOS's web view didn't take the WebRTC setting (or not yet)
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Engine,
}

impl Refused {
    /// What `visual_info` hands the card.
    pub fn to_json(&self) -> Value {
        match self {
            Refused::OldWebview2(v) => json!({"kind": "webview2Old", "version": v, "min": MIN_WEBVIEW2}),
            Refused::UnknownWebview2 => json!({"kind": "webview2Unknown", "min": MIN_WEBVIEW2}),
            Refused::Engine => json!({"kind": "engine"}),
        }
    }

    /// What the agent's tool result says.
    pub fn for_agent(&self) -> String {
        match self {
            Refused::OldWebview2(v) => format!("this PC's WebView2 is version {v}, and visuals need WebView2 {MIN_WEBVIEW2} or later"),
            Refused::UnknownWebview2 => format!("Renviel couldn't read this PC's WebView2 version, and visuals need WebView2 {MIN_WEBVIEW2} or later"),
            Refused::Engine => "this Mac's web view didn't take the setting that turns WebRTC off in visuals".into(),
        }
    }
}

/// Is a WebView2 of this version (`152.0.3500.12`, maybe with a channel
/// after it) one that applies `CONNECTION_ALLOWLIST`? `Err` = unreadable.
#[cfg(any(not(target_os = "macos"), test))]
fn webview2_refusal(version: Result<&str, ()>) -> Option<Refused> {
    let Ok(version) = version else { return Some(Refused::UnknownWebview2) };
    let v = version.trim();
    let major = v.split('.').next().unwrap_or("");
    if major.is_empty() || !major.bytes().all(|b| b.is_ascii_digit()) {
        return Some(Refused::UnknownWebview2);
    }
    match major.parse::<u32>() {
        Ok(m) if m >= MIN_WEBVIEW2 => None,
        Ok(_) => Some(Refused::OldWebview2(v.chars().filter(|c| !c.is_control()).take(40).collect())),
        Err(_) => Some(Refused::UnknownWebview2),
    }
}

/// The WebView2 this app runs on, asked once (the first webview is made
/// with it, and a runtime updated while the app runs is used after a restart).
#[cfg(not(target_os = "macos"))]
fn engine() -> &'static Option<Refused> {
    static ENGINE: std::sync::OnceLock<Option<Refused>> = std::sync::OnceLock::new();
    ENGINE.get_or_init(|| {
        let v = tauri::webview_version();
        let verdict = webview2_refusal(v.as_deref().map_err(|_| ()));
        if let Some(why) = &verdict {
            eprintln!("[no-webrtc] {} ({v:?}): visuals stay hidden", why.for_agent());
        }
        verdict
    })
}

/// Turns WebRTC and link hints off in each app webview as it is created
/// (macOS); reads WebView2's version as the first one is (Windows).
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("no-webrtc")
        .on_webview_ready(|webview| {
            if crate::browser::is_pane_label(webview.label()) {
                return;
            }
            #[cfg(target_os = "macos")]
            mac::switch_off(webview);
            #[cfg(not(target_os = "macos"))]
            {
                let _ = webview;
                let _ = engine();
            }
        })
        .build()
}

/// Why the app's scheme won't serve a visual to this webview, if it won't:
/// on macOS until its WebRTC is confirmed off; elsewhere on
/// a WebView2 that doesn't apply `CONNECTION_ALLOWLIST`.
pub fn refused(label: &str) -> Option<Refused> {
    #[cfg(target_os = "macos")]
    return (!mac::is_off(label)).then_some(Refused::Engine);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = label;
        engine().clone()
    }
}

/// May the app's scheme serve a visual to this webview?
pub fn may_serve(label: &str) -> bool {
    refused(label).is_none()
}

/// A refusal known for the whole app now (the main window's webview on
/// macOS, the engine on Windows), for the agent's tool result. None when it
/// isn't known yet: the card still says it.
pub fn refused_everywhere() -> Option<Refused> {
    #[cfg(target_os = "macos")]
    return mac::failed("main").then_some(Refused::Engine);
    #[cfg(not(target_os = "macos"))]
    engine().clone()
}

/// What the scheme answers a webview that may not have a visual (the card
/// says it in the person's language instead of loading the frame).
pub const REFUSED: &str = "<!doctype html><meta charset=\"utf-8\"><p style=\"font:13px system-ui;color:#888\">This visual can't be shown here: this system's web view can't keep it off the network.</p>";

/// What a webview's switches read back: WebRTC (`PEER_CONNECTION_KEY`) and
/// `HINT_FEATURES` (in order; None = not in this WebKit or no answer). Only
/// WebRTC decides: a plain "off" or `Err`, and no visual. A link hint feature
/// this WebKit lacks or keeps on is a note for the log (`Ok`), never a reason
/// to hide visuals: WebKit adds, renames and drops these from version to
/// version, and `HINT_RULES` covers the hints where the features are gone.
#[cfg(any(target_os = "macos", test))]
pub fn verdict(webrtc: Option<bool>, features: &[Option<bool>]) -> Result<Vec<String>, String> {
    match webrtc {
        Some(false) => {}
        Some(true) => return Err(format!("the engine kept {PEER_CONNECTION_KEY} on")),
        None => return Err(format!("the engine didn't answer for {PEER_CONNECTION_KEY}")),
    }
    Ok(HINT_FEATURES
        .iter()
        .enumerate()
        .filter_map(|(i, key)| match features.get(i).copied().flatten() {
            Some(false) => None,
            Some(true) => Some(format!("the engine kept {key} on")),
            None => Some(format!("this WebKit has no {key} feature")),
        })
        .collect())
}

#[cfg(target_os = "macos")]
mod mac {
    use block2::RcBlock;
    use objc2::exception::catch;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{msg_send, sel, ClassType, MainThreadMarker};
    use objc2_foundation::{NSError, NSNumber, NSObjectNSKeyValueCoding, NSString};
    use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore, WKPreferences, WKUserContentController, WKWebView};
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::panic::AssertUnwindSafe;
    use std::sync::Mutex;
    use tauri::{Runtime, Webview, WindowEvent};

    /// app webviews by label: true = everything off, false = the engine
    /// refused; absent = not asked yet
    static STATE: Mutex<Option<HashMap<String, bool>>> = Mutex::new(None);

    fn get(label: &str) -> Option<bool> {
        STATE.lock().unwrap().as_ref().and_then(|s| s.get(label).copied())
    }

    pub(super) fn is_off(label: &str) -> bool {
        get(label) == Some(true)
    }

    pub(super) fn failed(label: &str) -> bool {
        get(label) == Some(false)
    }

    fn set(label: &str, state: Option<bool>) {
        let mut all = STATE.lock().unwrap();
        let s = all.get_or_insert_with(HashMap::new);
        match state {
            Some(off) => s.insert(label.to_string(), off),
            None => s.remove(label),
        };
    }

    /// Runs on the main thread (the hook does), where `with_webview` runs inline.
    pub(super) fn switch_off<R: Runtime>(webview: Webview<R>) {
        let label = webview.label().to_string();
        // a label comes back with a new window (a visual's): never the old answer
        set(&label, None);
        let gone = label.clone();
        webview.window().on_window_event(move |e| {
            if matches!(e, WindowEvent::Destroyed) {
                set(&gone, None);
            }
        });
        let _ = webview.with_webview(move |pw| {
            // Safety: `inner` is the live WKWebView of this webview, used on
            // the main thread where tauri runs this closure
            let config = unsafe { (*(pw.inner() as *const WKWebView)).configuration() };
            let res = unsafe { prefs_off(&config.preferences()) };
            match res {
                Ok(notes) => {
                    set(&label, Some(true));
                    if !notes.is_empty() {
                        eprintln!("[no-webrtc] {label}: {}; the link hint rules still apply where this WebKit has them", notes.join(", "));
                    }
                }
                Err(why) => {
                    eprintln!("[no-webrtc] {label}: {why}; its visuals stay hidden");
                    set(&label, Some(false));
                }
            }
            // Safety: the main thread, the view's live controller
            unsafe { add_rules(config.userContentController()) };
        });
    }

    /// `HINT_RULES` compiled once per run, added to every app webview.
    enum Rules {
        Compiling(Vec<Retained<WKUserContentController>>),
        Ready(Retained<WKContentRuleList>),
        Failed,
    }

    thread_local! {
        /// main thread only (the hook, WebKit's completion handler)
        static RULES: RefCell<Option<Rules>> = const { RefCell::new(None) };
    }

    /// Adds `HINT_RULES` to a view's controller, now or once compiled.
    ///
    /// # Safety
    /// On the main thread.
    unsafe fn add_rules(ucc: Retained<WKUserContentController>) {
        let first = RULES.with(|r| {
            let mut r = r.borrow_mut();
            match &mut *r {
                Some(Rules::Ready(list)) => {
                    ucc.addContentRuleList(list);
                    false
                }
                Some(Rules::Compiling(waiting)) => {
                    waiting.push(ucc);
                    false
                }
                Some(Rules::Failed) => false,
                None => {
                    *r = Some(Rules::Compiling(vec![ucc]));
                    true
                }
            }
        });
        if first {
            compile_rules();
        }
    }

    /// Compiles `HINT_RULES` (WebKit answers on the main thread).
    unsafe fn compile_rules() {
        let failed = |why: String| {
            eprintln!("[no-webrtc] the link hint rules: {why}");
            RULES.with(|r| *r.borrow_mut() = Some(Rules::Failed));
        };
        let Some(mtm) = MainThreadMarker::new() else { return failed("not on the main thread".into()) };
        let Some(store) = WKContentRuleListStore::defaultStore(mtm) else { return failed("no rule list store".into()) };
        let done = RcBlock::new(|list: *mut WKContentRuleList, err: *mut NSError| {
            // Safety: WebKit hands a live list (or null) to this handler
            let Some(list) = (unsafe { Retained::retain(list) }) else {
                let why = unsafe { err.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_else(|| "no list".into());
                eprintln!("[no-webrtc] the link hint rules didn't compile: {why}");
                RULES.with(|r| *r.borrow_mut() = Some(Rules::Failed));
                return;
            };
            let waiting = RULES.with(|r| match r.borrow_mut().replace(Rules::Ready(list.clone())) {
                Some(Rules::Compiling(waiting)) => waiting,
                _ => Vec::new(),
            });
            for ucc in waiting {
                ucc.addContentRuleList(&list);
            }
        });
        store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
            Some(&NSString::from_str(super::HINT_RULES_ID)),
            Some(&NSString::from_str(super::HINT_RULES)),
            Some(&done),
        );
    }

    /// A web view's preferences (shared with its configuration's copies):
    /// WebRTC set off and read back, which decides (`super::verdict`), and
    /// the link hint switches this WebKit has (notes in the answer).
    /// Frames made from then on have no `RTCPeerConnection`.
    ///
    /// # Safety
    /// On the main thread, with live preferences.
    pub(super) unsafe fn prefs_off(prefs: &WKPreferences) -> Result<Vec<String>, String> {
        let name = NSString::from_str(super::PEER_CONNECTION_KEY);
        catch(AssertUnwindSafe(|| prefs.setValue_forKey(Some(&NSNumber::numberWithBool(false)), &name)))
            .map_err(|_| format!("this macOS doesn't take the {} setting", super::PEER_CONNECTION_KEY))?;
        let read = catch(AssertUnwindSafe(|| {
            prefs.valueForKey(&name).and_then(|v| v.downcast_ref::<NSNumber>().map(|n| n.as_bool()))
        }))
        .unwrap_or(None);
        let features = hints_off(prefs);
        // the switch for link dns-prefetch before WebKit's 2025 change; an
        // empty stub after it, so its read-back would prove nothing
        if WKPreferences::class().responds_to(sel!(_setDNSPrefetchingEnabled:)) {
            let _ = catch(AssertUnwindSafe(|| {
                let _: () = msg_send![prefs, _setDNSPrefetchingEnabled: Bool::NO];
            }));
        }
        super::verdict(read, &features)
    }

    /// `HINT_FEATURES` set off and read back (None: not in this WebKit's
    /// list). `+_features` exists from macOS 13.3; before it, WebKit listed
    /// its experimental features only (`+_experimentalFeatures`, with their
    /// own setters), where a hint feature may or may not be.
    unsafe fn hints_off(prefs: &WKPreferences) -> Vec<Option<bool>> {
        let mut out = vec![None; super::HINT_FEATURES.len()];
        let cls = WKPreferences::class();
        let modern = cls.metaclass().responds_to(sel!(_features)) && cls.responds_to(sel!(_setEnabled:forFeature:)) && cls.responds_to(sel!(_isEnabledForFeature:));
        let older = cls.metaclass().responds_to(sel!(_experimentalFeatures))
            && cls.responds_to(sel!(_setEnabled:forExperimentalFeature:))
            && cls.responds_to(sel!(_isEnabledForExperimentalFeature:));
        if !modern && !older {
            return out;
        }
        let _ = catch(AssertUnwindSafe(|| {
            let list: Option<Retained<AnyObject>> = if modern { msg_send![cls, _features] } else { msg_send![cls, _experimentalFeatures] };
            let Some(list) = list else { return };
            let n: usize = msg_send![&*list, count];
            for i in 0..n {
                let f: Option<Retained<AnyObject>> = msg_send![&*list, objectAtIndex: i];
                let Some(f) = f else { continue };
                if !f.class().responds_to(sel!(key)) {
                    continue;
                }
                let key: Option<Retained<NSString>> = msg_send![&*f, key];
                let Some(key) = key.map(|k| k.to_string()) else { continue };
                let Some(at) = super::HINT_FEATURES.iter().position(|k| *k == key) else { continue };
                let on: Bool = if modern {
                    let _: () = msg_send![prefs, _setEnabled: Bool::NO, forFeature: &*f];
                    msg_send![prefs, _isEnabledForFeature: &*f]
                } else {
                    let _: () = msg_send![prefs, _setEnabled: Bool::NO, forExperimentalFeature: &*f];
                    msg_send![prefs, _isEnabledForExperimentalFeature: &*f]
                };
                out[at] = Some(on.as_bool());
            }
        }));
        out
    }

    /// For the ignored real-WebKit test: every message `prefs_off` and
    /// `hints_off` send exists in this macOS's WebKit with the argument and
    /// return types they are sent with (objc2's own debug check). A
    /// `WKPreferences` can only be made on the main thread (WebKit traps
    /// elsewhere), which a test doesn't run on: the Swift probe sets the same
    /// keys on a live view.
    #[cfg(test)]
    pub(super) fn check_messages() -> Result<(), String> {
        use objc2::runtime::AnyClass;
        let cls = WKPreferences::class();
        let e = |what: &'static str| move |err: objc2::runtime::VerificationError| format!("{what}: {err}");
        cls.verify_sel::<(Bool, &AnyObject), ()>(sel!(_setEnabled:forFeature:)).map_err(e("_setEnabled:forFeature:"))?;
        cls.verify_sel::<(&AnyObject,), Bool>(sel!(_isEnabledForFeature:)).map_err(e("_isEnabledForFeature:"))?;
        if cls.responds_to(sel!(_setDNSPrefetchingEnabled:)) {
            cls.verify_sel::<(Bool,), ()>(sel!(_setDNSPrefetchingEnabled:)).map_err(e("_setDNSPrefetchingEnabled:"))?;
        }
        cls.metaclass().verify_sel::<(), *mut AnyObject>(sel!(_features)).map_err(e("+_features"))?;
        // the path for a WebKit without `+_features`
        cls.verify_sel::<(Bool, &AnyObject), ()>(sel!(_setEnabled:forExperimentalFeature:)).map_err(e("_setEnabled:forExperimentalFeature:"))?;
        cls.verify_sel::<(&AnyObject,), Bool>(sel!(_isEnabledForExperimentalFeature:)).map_err(e("_isEnabledForExperimentalFeature:"))?;
        cls.metaclass().verify_sel::<(), *mut AnyObject>(sel!(_experimentalFeatures)).map_err(e("+_experimentalFeatures"))?;
        let feature = AnyClass::get(c"_WKFeature").ok_or("no _WKFeature class")?;
        feature.verify_sel::<(), *mut NSString>(sel!(key)).map_err(e("key"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_plain_off_counts() {
        let all_off = [Some(false), Some(false)];
        assert_eq!(verdict(Some(false), &all_off), Ok(vec![]));
        assert!(verdict(Some(true), &all_off).unwrap_err().contains(PEER_CONNECTION_KEY));
        assert!(verdict(None, &all_off).is_err(), "no answer is not off");
    }

    /// Windows: the engine switch that was here,
    /// `--force-webrtc-ip-handling-policy`, is read only by content_shell and
    /// didn't stop STUN in Chrome or Edge 158, so it is gone, with the
    /// per-window arguments it needed. The block is the page's own header.
    #[test]
    fn webview2_gets_the_block_from_the_page_not_a_switch() {
        assert_eq!(CONNECTION_ALLOWLIST, "();webrtc=block");
        assert!(crate::visuals::HEADERS.contains(&("Connection-Allowlist", CONNECTION_ALLOWLIST)));
        assert!(crate::visuals::HEADERS.contains(&("Content-Security-Policy", crate::visuals::CSP)));
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        for w in conf["app"]["windows"].as_array().unwrap() {
            assert!(w.get("additionalBrowserArgs").is_none(), "{w}");
        }
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("rs") || path.ends_with("no_webrtc.rs") {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            assert!(!text.contains("webrtc-ip-handling"), "{}", path.display());
        }
        // the scheme sends exactly these headers, on a visual and on a refusal
        let main = include_str!("main.rs");
        let at = main.find(".register_uri_scheme_protocol(visuals::SCHEME").unwrap();
        let handler = &main[at..at + 700];
        assert!(handler.contains("for (name, value) in visuals::HEADERS {"), "{handler}");
        assert!(!handler.contains(".header(\""), "{handler}");
    }

    /// Only a WebView2 from `MIN_WEBVIEW2` on is trusted with a visual: the
    /// first Chromium that applies Connection Allowlists to every page (152;
    /// The floor was 158, the version checked, which
    /// refused every Windows user still on 152 to 157).
    #[test]
    fn a_webview2_from_152_shows_visuals() {
        assert_eq!(MIN_WEBVIEW2, 152);
        let r = |v: &str| webview2_refusal(Ok(v));
        assert_eq!(r("152.0.3500.12"), None);
        assert_eq!(r("157.0.4300.99"), None);
        assert_eq!(r("158.0.4370.45"), None);
        assert_eq!(r("161.0.4500.2 beta"), None);
        assert_eq!(r(" 200.1 "), None);
        assert_eq!(r("151.0.3400.80"), Some(Refused::OldWebview2("151.0.3400.80".into())));
        assert_eq!(r("99.0.1150.30"), Some(Refused::OldWebview2("99.0.1150.30".into())));
        assert_eq!(r(""), Some(Refused::UnknownWebview2));
        assert_eq!(r("+158.0"), Some(Refused::UnknownWebview2));
        assert_eq!(r("unknown"), Some(Refused::UnknownWebview2));
        assert_eq!(r("99999999999.0"), Some(Refused::UnknownWebview2), "no overflow into yes");
        assert_eq!(webview2_refusal(Err(())), Some(Refused::UnknownWebview2), "unreadable stays closed");
    }

    /// What the card and the agent are told when a visual isn't drawn.
    #[test]
    fn a_refusal_says_what_to_update() {
        assert_eq!(Refused::OldWebview2("150.1".into()).to_json(), json!({"kind": "webview2Old", "version": "150.1", "min": 152}));
        assert_eq!(Refused::UnknownWebview2.to_json(), json!({"kind": "webview2Unknown", "min": 152}));
        assert_eq!(Refused::Engine.to_json(), json!({"kind": "engine"}));
        assert!(Refused::OldWebview2("150.1".into()).for_agent().contains("150.1"));
        assert!(Refused::OldWebview2("150.1".into()).for_agent().contains("152 or later"));
        assert!(Refused::UnknownWebview2.for_agent().contains("152 or later"));
        // the version string is the engine's, kept short and printable
        let long = format!("151.{}\u{7}", "9".repeat(80));
        let Some(Refused::OldWebview2(v)) = webview2_refusal(Ok(&long)) else { panic!() };
        assert!(v.len() <= 40 && !v.contains('\u{7}'), "{v}");
    }

    /// Requiring `LinkPreconnect` and
    /// `LinkDNSPrefetchEnabled` to read back off hid every visual on a WebKit
    /// without one of them (WebKit dropped `LinkDNSPrefetchEnabled` in 2026,
    /// added it in 2025, and lists features from macOS 13.3 on). Only WebRTC
    /// decides; a missing or stuck hint feature is a note.
    #[test]
    fn a_missing_link_hint_switch_never_hides_visuals() {
        assert_eq!(HINT_FEATURES, ["LinkPreconnect", "LinkDNSPrefetchEnabled"]);
        assert_eq!(verdict(Some(false), &[Some(false), None]), Ok(vec!["this WebKit has no LinkDNSPrefetchEnabled feature".to_string()]));
        assert_eq!(verdict(Some(false), &[None, None]).map(|n| n.len()), Ok(2), "macOS 13.0 to 13.2: no feature list");
        assert_eq!(verdict(Some(false), &[]).map(|n| n.len()), Ok(2));
        assert!(verdict(Some(false), &[Some(true), Some(false)]).unwrap()[0].contains("kept LinkPreconnect on"));
        // the hook: WebRTC's read-back and the features go to one verdict, the
        // vacuous `_dnsPrefetchingEnabled` read-back is gone, and every app
        // webview gets the rule list whatever the verdict
        let src = include_str!("no_webrtc.rs");
        let body = &src[src.find("pub(super) unsafe fn prefs_off").unwrap()..src.find("unsafe fn hints_off").unwrap()];
        assert!(body.contains("        super::verdict(read, &features)\n    }\n"), "its last word: {body}");
        assert!(!src.contains(&["msg_send![prefs, _dns", "PrefetchingEnabled]"].concat()), "a read-back that proves nothing");
        let hook = &src[src.find("pub(super) fn switch_off").unwrap()..src.find("enum Rules").unwrap()];
        let rules = hook.find("unsafe { add_rules(config.userContentController()) };").unwrap();
        assert!(rules > hook.find("match res {").unwrap(), "{hook}");
    }

    /// `HINT_RULES`: WebKit checks a preconnect and a dns-prefetch as a
    /// `ping` load; the list blocks every one, whatever the address.
    #[test]
    fn the_hint_rules_block_every_ping() {
        let rules: Value = serde_json::from_str(HINT_RULES).unwrap();
        assert_eq!(rules, json!([{"trigger": {"url-filter": ".*", "resource-type": ["ping"]}, "action": {"type": "block"}}]));
        // the app's own pages send no ping or beacon the rules would stop
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src");
        let mut stack = vec![dir];
        while let Some(d) = stack.pop() {
            for entry in std::fs::read_dir(&d).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    stack.push(path);
                } else if path.extension().is_some_and(|e| e == "ts" || e == "tsx") && !path.to_string_lossy().contains(".test.") {
                    let text = std::fs::read_to_string(&path).unwrap();
                    assert!(!text.contains("sendBeacon") && !text.contains(" ping="), "{}", path.display());
                }
            }
        }
    }

    /// The scheme serves a visual only where WebRTC is confirmed off.
    #[test]
    fn the_scheme_asks_before_serving() {
        let main = include_str!("main.rs");
        let at = main.find(".register_uri_scheme_protocol(visuals::SCHEME").unwrap();
        let handler = &main[at..at + 600];
        assert!(handler.contains("no_webrtc::may_serve(ctx.webview_label())"), "{handler}");
        #[cfg(target_os = "macos")]
        {
            assert!(!may_serve("main"), "nothing is off before the hook ran");
            assert_eq!(refused("main"), Some(Refused::Engine));
            assert_eq!(refused_everywhere(), None, "not known to have failed: the card says it");
        }
    }

    /// The real WebKit (macOS): the messages the hook sends exist with the
    /// types it sends them with (`mac::check_messages`).
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn real_webkit_has_the_link_hint_messages() {
        assert_eq!(mac::check_messages(), Ok(()));
    }

    /// The real engine (Chromium, WebView2's): Edge (else Chrome, or the
    /// browser `RV_CHROMIUM` names) loads, headless, a page holding a
    /// visual's sandboxed frame from a loopback server that sends
    /// `visuals::HEADERS`. The visual's nested `srcdoc` frame makes an
    /// `RTCPeerConnection` with a STUN and a TURN-over-TCP server at loopback
    /// listeners, and a pair given a remote candidate at the STUN port.
    /// Without `Connection-Allowlist` the listeners hear them; with it,
    /// nothing, while the visual's own script still runs (it reports its
    /// size). Checked on Edge 158.0.4370.45 and Chrome 158.0.8127.89 (macOS).
    #[test]
    #[ignore]
    fn real_chromium_blocks_visual_webrtc() {
        let browser = chromium().expect("Microsoft Edge or Google Chrome, or RV_CHROMIUM");
        let control = probe(&browser, false);
        eprintln!("without the header: {control:?}");
        assert!(control.udp > 0 && control.tcp > 0, "the probe must reach the listeners without the header: {control:?}");
        let real = probe(&browser, true);
        eprintln!("with the header: {real:?}");
        assert_eq!((real.udp, real.tcp), (0, 0), "{real:?}");
        assert!(real.messages.iter().any(|m| m == "nested:sld"), "{real:?}");
        assert!(real.messages.iter().any(|m| m == "remote:set"), "{real:?}");
        assert!(real.messages.iter().any(|m| m.contains(r#""type":"size""#)), "the visual still runs: {real:?}");
    }

    /// The real engine (Chromium) on a still copy (visuals.rs `still_copy`),
    /// opened as a file like "Open a still copy in the browser" does: the
    /// page holds link hints (in any case), a refresh, a base, an image and a
    /// CSS `@import` to a loopback listener. With the tags made text nothing
    /// reaches it; the same copy with them left as tags (the control) does.
    /// The same for `<iframe srcdoc>` frames holding an encoded link hint.
    /// Checked on Edge 158.0.4370.45 (macOS).
    #[test]
    #[ignore]
    fn real_chromium_still_copy_loads_nothing() {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        use std::sync::Arc;
        let browser = chromium().expect("Microsoft Edge or Google Chrome, or RV_CHROMIUM");
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let p = listener.local_addr().unwrap().port();
        let html = format!(
            "<!doctype html><html><head><LINK\nrel=preconnect href=\"http://127.0.0.1:{p}/a\"><link rel=dns-prefetch href=\"http://127.0.0.1:{p}/\"><link rel=prefetch href=\"http://127.0.0.1:{p}/pf\"><meta http-equiv=refresh content=\"0;url=http://127.0.0.1:{p}/r\"><base href=\"http://127.0.0.1:{p}/b/\"><style>@import url(http://127.0.0.1:{p}/i.css);</style></head><body><p>still</p><img src=\"http://127.0.0.1:{p}/img.png\"><img src=\"rel.png\"></body></html>"
        );
        let copy = crate::visuals::still_copy("probe", &html).unwrap();
        // the same copy, with the tags left as they came
        let control = copy.replace("&amp;lt;", "&lt;");
        assert_ne!(copy, control);
        // A link hint encoded in a nested `srcdoc`
        // (named, numeric and upper-case `<`), which the frame decodes into a
        // live tag
        let nested = format!(
            "<!doctype html><body><p>still</p><iframe srcdoc=\"&lt;link rel=preconnect href=&quot;http://127.0.0.1:{p}/n1&quot;&gt;\"></iframe><iframe srcdoc=\"&#60;link rel=preconnect href=http://127.0.0.1:{p}/n2&#62;\"></iframe><iframe srcdoc=\"&LT;link rel=preconnect href=http://127.0.0.1:{p}/n3&GT;\"></iframe></body>"
        );
        let nested_copy = crate::visuals::still_copy("probe", &nested).unwrap();
        let nested_control = nested_copy.replace("&amp;lt;iframe", "&lt;iframe");
        assert_ne!(nested_copy, nested_control);
        let heard = Arc::new(AtomicUsize::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let t = {
            let (heard, stop) = (heard.clone(), stop.clone());
            std::thread::spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok(_) => {
                            heard.fetch_add(1, Ordering::SeqCst);
                        }
                        Err(_) => std::thread::sleep(std::time::Duration::from_millis(10)),
                    }
                }
            })
        };
        let dir = std::env::temp_dir().join(format!("rv-still-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let run = |name: &str, page: &str| {
            heard.store(0, Ordering::SeqCst);
            let file = dir.join(format!("{name}.html"));
            std::fs::write(&file, page).unwrap();
            let profile = dir.join(format!("profile-{name}"));
            let mut child = std::process::Command::new(&browser)
                .arg("--headless=new")
                .args(no_own_sandbox())
                .arg("--no-first-run")
                .arg("--no-default-browser-check")
                .arg(format!("--user-data-dir={}", profile.display()))
                .arg(tauri::Url::from_file_path(&file).unwrap().as_str())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .unwrap();
            std::thread::sleep(std::time::Duration::from_secs(7));
            let _ = child.kill();
            let _ = child.wait();
            heard.load(Ordering::SeqCst)
        };
        let control_heard = run("control", &control);
        let still_heard = run("still", &copy);
        let nested_control_heard = run("nested-control", &nested_control);
        let nested_heard = run("nested", &nested_copy);
        stop.store(true, Ordering::SeqCst);
        t.join().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        eprintln!("control: {control_heard} connections, still copy: {still_heard}; nested control: {nested_control_heard}, nested: {nested_heard}");
        assert!(control_heard > 0, "the probe must reach the listener with the tags left in");
        assert_eq!(still_heard, 0, "the still copy loaded something");
        assert!(nested_control_heard > 0, "the probe must reach the listener with the frames left in");
        assert_eq!(nested_heard, 0, "the still copy's nested frames loaded something");
    }

    /// `RV_CHROMIUM_NO_SANDBOX` set: the probe runs inside an outer
    /// `sandbox-exec` (network to loopback only), where Chromium's own
    /// sandbox can't start, so the browser runs without it. The page's
    /// policies are the same either way.
    fn no_own_sandbox() -> Vec<&'static str> {
        if std::env::var_os("RV_CHROMIUM_NO_SANDBOX").is_some() {
            vec!["--no-sandbox"]
        } else {
            vec![]
        }
    }

    fn chromium() -> Option<std::path::PathBuf> {
        let named = std::env::var_os("RV_CHROMIUM").map(std::path::PathBuf::from);
        let known = [
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        ];
        named.into_iter().chain(known.iter().map(std::path::PathBuf::from)).find(|p| p.is_file())
    }

    #[derive(Debug, Default)]
    struct Heard {
        udp: usize,
        tcp: usize,
        messages: Vec<String>,
    }

    /// One run of the browser against the probe; what the listeners heard.
    fn probe(browser: &std::path::Path, block: bool) -> Heard {
        use std::io::{Read, Write};
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::{Arc, Mutex};
        use std::time::Duration;
        let heard = Arc::new(Mutex::new(Heard::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let udp = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        udp.set_read_timeout(Some(Duration::from_millis(200))).unwrap();
        let turn = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        turn.set_nonblocking(true).unwrap();
        let web = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        web.set_nonblocking(true).unwrap();
        let web_port = web.local_addr().unwrap().port();
        let page = crate::visuals::chromium_probe_page(udp.local_addr().unwrap().port(), turn.local_addr().unwrap().port());
        let outer = "<!doctype html><body><script>addEventListener('message',function(e){var m=typeof e.data==='string'?e.data:JSON.stringify(e.data);fetch('/log?m='+encodeURIComponent(m))});var f=document.createElement('iframe');f.setAttribute('sandbox','allow-scripts');f.src='/visual';document.body.appendChild(f);</script>";
        let mut threads = Vec::new();
        {
            let (heard, stop) = (heard.clone(), stop.clone());
            threads.push(std::thread::spawn(move || {
                let mut buf = [0u8; 2048];
                while !stop.load(Ordering::SeqCst) {
                    if udp.recv_from(&mut buf).is_ok() {
                        heard.lock().unwrap().udp += 1;
                    }
                }
            }));
        }
        {
            let (heard, stop) = (heard.clone(), stop.clone());
            threads.push(std::thread::spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    match turn.accept() {
                        Ok(_) => heard.lock().unwrap().tcp += 1,
                        Err(_) => std::thread::sleep(Duration::from_millis(20)),
                    }
                }
            }));
        }
        {
            let (heard, stop) = (heard.clone(), stop.clone());
            threads.push(std::thread::spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    let Ok((mut c, _)) = web.accept() else {
                        std::thread::sleep(Duration::from_millis(20));
                        continue;
                    };
                    let _ = c.set_nonblocking(false);
                    let _ = c.set_read_timeout(Some(Duration::from_secs(2)));
                    let mut req = Vec::new();
                    let mut buf = [0u8; 4096];
                    while !req.windows(4).any(|w| w == b"\r\n\r\n") {
                        match c.read(&mut buf) {
                            Ok(n) if n > 0 => req.extend_from_slice(&buf[..n]),
                            _ => break,
                        }
                    }
                    let req = String::from_utf8_lossy(&req).to_string();
                    let path = req.split(' ').nth(1).unwrap_or("/").to_string();
                    let (status, headers, body): (&str, Vec<(&str, &str)>, String) = if path == "/" {
                        ("200 OK", vec![("Content-Type", "text/html")], outer.to_string())
                    } else if path == "/visual" {
                        let headers = crate::visuals::HEADERS.iter().copied().filter(|(n, _)| block || *n != "Connection-Allowlist").collect();
                        ("200 OK", headers, page.clone())
                    } else if path.starts_with("/log?") {
                        let url = tauri::Url::parse(&format!("http://x{path}")).unwrap();
                        if let Some((_, m)) = url.query_pairs().find(|(k, _)| k == "m") {
                            heard.lock().unwrap().messages.push(m.to_string());
                        }
                        ("204 No Content", vec![], String::new())
                    } else {
                        ("404 Not Found", vec![], String::new())
                    };
                    let mut head = format!("HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
                    for (n, v) in headers {
                        head.push_str(&format!("{n}: {v}\r\n"));
                    }
                    let _ = c.write_all(format!("{head}\r\n{body}").as_bytes());
                }
            }));
        }
        let profile = std::env::temp_dir().join(format!("rv-chromium-{}-{block}", std::process::id()));
        let _ = std::fs::remove_dir_all(&profile);
        let mut child = std::process::Command::new(browser)
            .arg("--headless=new")
            .args(no_own_sandbox())
            .arg("--no-first-run")
            .arg("--no-default-browser-check")
            .arg(format!("--user-data-dir={}", profile.display()))
            .arg(format!("http://127.0.0.1:{web_port}/"))
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        std::thread::sleep(Duration::from_secs(9));
        let _ = child.kill();
        let _ = child.wait();
        stop.store(true, Ordering::SeqCst);
        for t in threads {
            t.join().unwrap();
        }
        let _ = std::fs::remove_dir_all(&profile);
        let mut out = heard.lock().unwrap();
        std::mem::take(&mut *out)
    }

    /// The real engine (macOS): a probe page in WKWebView hosts a visual's
    /// sandboxed frame with `BOOT`, which nests a `srcdoc` frame that makes
    /// an `RTCPeerConnection` and gets through `setLocalDescription`. The
    /// visual and the nested frame also hold `<link rel=preconnect>` and
    /// `<link rel=dns-prefetch>` hints to a loopback listener, static and
    /// added by script. Without the settings the nested frame has WebRTC and
    /// the listener hears a connection; with the rule list alone, or the hint
    /// features alone, it hears nothing; with all of them set, as
    /// `mac::switch_off` does (the same keys and rules), no frame has
    /// the constructor, the listener hears nothing, `navigator.mediaDevices`
    /// and speech recognition stay, and the card's still copy comes back
    /// without a script or a link hint. Needs swiftc (Xcode's command line
    /// tools).
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn real_webkit_gives_no_visual_frame_webrtc() {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        use std::sync::Arc;
        let dir = std::env::temp_dir().join(format!("rv-webrtc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let page = crate::visuals::probe_page(port);
        std::fs::write(dir.join("frame.html"), &page).unwrap();
        let features = HINT_FEATURES.iter().map(|k| format!("\"{k}\"")).collect::<Vec<_>>().join(", ");
        std::fs::write(dir.join("probe.swift"), PROBE.replace("__KEY__", PEER_CONNECTION_KEY).replace("__FEATURES__", &features).replace("__RULES__", HINT_RULES)).unwrap();
        std::fs::create_dir_all(dir.join("rules")).unwrap();
        let built = std::process::Command::new("swiftc").arg("-O").arg(dir.join("probe.swift")).arg("-o").arg(dir.join("probe")).output().unwrap();
        assert!(built.status.success(), "{}", String::from_utf8_lossy(&built.stderr));
        let heard = Arc::new(AtomicUsize::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let t = {
            let (heard, stop) = (heard.clone(), stop.clone());
            std::thread::spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok(_) => {
                            heard.fetch_add(1, Ordering::SeqCst);
                        }
                        Err(_) => std::thread::sleep(std::time::Duration::from_millis(10)),
                    }
                }
            })
        };
        let run = |mode: &str| {
            heard.store(0, Ordering::SeqCst);
            let out = std::process::Command::new(dir.join("probe")).arg(mode).arg(dir.join("frame.html")).arg(dir.join("rules")).output().unwrap();
            let text = String::from_utf8_lossy(&out.stdout).to_string();
            assert!(out.status.success(), "{mode}: {text}");
            (text, heard.load(Ordering::SeqCst))
        };
        let (control, control_heard) = run("control");
        eprintln!("control ({control_heard} connections):\n{control}");
        assert!(control.contains(r#""nested":"function""#) && control.contains(r#""sld":true"#), "{control}");
        assert!(control_heard > 0, "the hints must reach the listener without the settings");
        // each layer alone: the rule list (a WebKit without the features),
        // the features (a WebKit before the rule change)
        let (rules, rules_heard) = run("rules");
        eprintln!("rules only ({rules_heard} connections):\n{rules}");
        let (features, features_heard) = run("features");
        eprintln!("features only ({features_heard} connections):\n{features}");
        let (off, off_heard) = run("off");
        eprintln!("off ({off_heard} connections):\n{off}");
        stop.store(true, Ordering::SeqCst);
        t.join().unwrap();
        assert!(rules.contains("rules=on"), "{rules}");
        assert_eq!(rules_heard, 0, "the rule list alone stops the hints");
        assert!(features.contains("hints=off"), "{features}");
        assert_eq!(features_heard, 0, "the features alone stop the hints");
        assert!(off.contains("readback=0"), "{off}");
        assert!(off.contains("hints=off") && off.contains("rules=on"), "{off}");
        assert_eq!(off_heard, 0, "no link hint reached the listener");
        assert!(off.contains(r#""nested":"undefined""#) && off.contains(r#""created":false"#), "{off}");
        assert!(off.contains(r#""frame":"undefined""#), "{off}");
        assert!(off.contains(r#""md":"object""#) && off.contains(r#""speech":"function""#), "{off}");
        // the still copy: the page as drawn, with the typed value, no script, no hint
        assert!(off.contains("still:ok"), "{off}");
        assert!(off.contains("still-has-script:false") && off.contains("still-typed:true") && off.contains("still-canvas-img:true"), "{off}");
        assert!(off.contains("still-has-link:false") && off.contains("still-has-meta:false"), "{off}");
        assert!(control.contains("still-has-iframe:false") && off.contains("still-has-iframe:false"), "the nested frame is left out: {off}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// `__KEY__` is replaced with the WebRTC key, `__FEATURES__` with
    /// `HINT_FEATURES`, `__RULES__` with `HINT_RULES`. Mode `control` leaves
    /// WebKit as it is; `rules` adds the rule list before the first page;
    /// `features` sets the hint features on the live view's preferences after
    /// its first page, before the visual's frame is made; `off` does all of
    /// it and WebRTC (as the hook does).
    #[cfg(target_os = "macos")]
    const PROBE: &str = r##"import Cocoa
import WebKit
let mode = CommandLine.arguments[1]
let frame = try! String(contentsOfFile: CommandLine.arguments[2], encoding: .utf8)
typealias SetF = @convention(c) (AnyObject, Selector, Bool, AnyObject) -> Void
typealias GetF = @convention(c) (AnyObject, Selector, AnyObject) -> Bool
typealias SetB = @convention(c) (AnyObject, Selector, Bool) -> Void
func hintsOff(_ p: WKPreferences) -> Bool {
  let wanted: [String] = [__FEATURES__]
  let all = (WKPreferences.self as AnyObject).perform(NSSelectorFromString("_features"))!.takeUnretainedValue() as! [NSObject]
  let setS = NSSelectorFromString("_setEnabled:forFeature:"), getS = NSSelectorFromString("_isEnabledForFeature:")
  let set = unsafeBitCast(p.method(for: setS), to: SetF.self), get = unsafeBitCast(p.method(for: getS), to: GetF.self)
  var off = 0
  for f in all where wanted.contains(f.value(forKey: "key") as? String ?? "") {
    set(p, setS, false, f)
    if !get(p, getS, f) { off += 1 }
  }
  let dS = NSSelectorFromString("_setDNSPrefetchingEnabled:")
  if p.responds(to: dS) { unsafeBitCast(p.method(for: dS), to: SetB.self)(p, dS, false) }
  return off == wanted.count
}
class H: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
  func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage) {
    let s = "\(m.body)"
    print(s)
    if s.hasPrefix("done") { exit(0) }
  }
  func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
    let p = w.configuration.preferences
    if mode == "off" {
      p.setValue(false, forKey: "__KEY__")
      print("readback=\(String(describing: p.value(forKey: "__KEY__") ?? "nil"))")
    }
    if mode == "off" || mode == "features" {
      print(hintsOff(p) ? "hints=off" : "hints=on")
    }
    w.evaluateJavaScript("go(" + String(data: try! JSONSerialization.data(withJSONObject: [frame], options: []), encoding: .utf8)! + "[0])", completionHandler: nil)
  }
}
let top = """
<!doctype html><html><body><script>
function go(doc){
  var f = document.createElement('iframe');
  f.setAttribute('sandbox','allow-scripts');
  f.srcdoc = doc;
  var out = function(s){ window.webkit.messageHandlers.out.postMessage(s) };
  var n = 0;
  addEventListener('message', function(e){
    var d = e.data;
    if (typeof d === 'string') { out(d); if (++n === 2) f.contentWindow.postMessage({rv:1,type:'still'}, '*'); return }
    if (!d || d.rv !== 1 || d.type !== 'still') return;
    var h = String(d.html || '');
    out('still:' + (h.length > 100 ? 'ok' : 'empty'));
    out('still-has-script:' + /<script/i.test(h));
    out('still-has-link:' + /<link/i.test(h));
    out('still-has-meta:' + /<meta/i.test(h));
    out('still-has-iframe:' + /<iframe/i.test(h));
    out('still-typed:' + /value="typed"/.test(h));
    out('still-canvas-img:' + /<img[^>]*src="data:image.png/.test(h));
    setTimeout(function(){ out('done') }, 2000);
  });
  document.body.appendChild(f);
}
</script></body></html>
"""
let app = NSApplication.shared
let h = H()
let config = WKWebViewConfiguration()
config.userContentController.add(h, name: "out")
let v = WKWebView(frame: NSRect(x: 0, y: 0, width: 600, height: 400), configuration: config)
v.navigationDelegate = h
if mode == "off" || mode == "rules" {
  // as the app does: the rule list on the view's controller
  let store = WKContentRuleListStore(url: URL(fileURLWithPath: CommandLine.arguments[3]))!
  store.compileContentRuleList(forIdentifier: "probe", encodedContentRuleList: #"__RULES__"#) { list, err in
    guard let list = list else { print("rules:error \(String(describing: err))"); exit(1) }
    v.configuration.userContentController.add(list)
    print("rules=on")
    v.loadHTMLString(top, baseURL: URL(string: "https://probe.invalid/"))
  }
} else {
  v.loadHTMLString(top, baseURL: URL(string: "https://probe.invalid/"))
}
DispatchQueue.main.asyncAfter(deadline: .now() + 15) { print("timeout"); exit(1) }
app.run()
"##;
}
