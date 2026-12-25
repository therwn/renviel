//! The in-app browser (BrowserView.tsx): a native child webview laid over the
//! side panel, so external pages render natively (no X-Frame-Options issues
//! like an iframe). It is created here instead of through the JS webview
//! plugin because:
//! - the page's own navigations must reach the toolbar — links, redirects and
//!   scripts move the page to other sites, and a host label, Reload and "Open
//!   in browser" stuck on the first link showed a trusted host over whatever
//!   the page had become (`on_page_load` → `browser-page` events);
//! - `target=_blank` links and `window.open` load in the same pane
//!   (`popup_target`) instead of vanishing;
//! - no capability has to grant `create-webview`: only the main window may
//!   open a pane, only for http(s), and only `browser-*` webviews can be
//!   moved, hidden or closed through these commands;
//! - a page that can't load at all leaves WKWebView blank without any event,
//!   so `browser_probe` tells the pane why;
//! - on macOS the pane's WKWebView is made from a configuration whose private
//!   `mediaDevicesEnabled` preference is off (`native`), so no frame of a page
//!   has `navigator.mediaDevices` to ask for the microphone with;
//! - the toolbar's Pick button runs an element picker in the page and reads
//!   the pick back from a navigation it cancels (`browser_pick`);
//! - Settings → Advanced → "Developer tools for the in-app browser" makes the
//!   panes opened after it inspectable, and only them (`browser_devtools`):
//!   wry's own devtools switch would need Tauri's `devtools` feature, which
//!   turns the inspector on for every webview of a release build, the app's
//!   main one included.

use serde::{Deserialize, Serialize};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, PermissionKind, PermissionResponse, WebviewBuilder};
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, Rect, Url, Webview, WebviewUrl};

/// Every pane's label starts with this (`browser-<n>`). One constant for the
/// commands here, the navigation guard (`nav_guard`) and the invoke gate
/// (`deny_panes`): they must agree on what a pane is.
pub const PREFIX: &str = "browser-";

/// Is this webview label an in-app browser pane's (`browser-…`)? Wider than
/// `label_seq` on purpose: the guards that keep a pane away from the app
/// refuse anything that merely LOOKS like a pane.
pub fn is_pane_label(label: &str) -> bool {
    label.starts_with(PREFIX)
}

/// Wraps the app's command handler so no pane webview can call an app command.
///
/// The ~160 commands have no ACL of their own (build.rs has no app manifest),
/// so Tauri only gates them by the caller's ORIGIN: a remote URL is refused,
/// a "local" one passes. The pane loads remote pages, and on Windows tauri's
/// `is_local_url` compares scheme and domain only, so a frame at
/// `https://tauri.localhost:<port>/` would be local. Whatever its origin is
/// taken for, a `browser-*` webview never needs an app command (the page is
/// remote, `browser_*` come from the main webview), so the call is answered
/// with a plain error before any command runs. Plugin commands are the
/// capability's job (`default.json` names the `main` webview, not the window
/// the pane shares).
pub fn deny_panes<R, F>(inner: F) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static
where
    R: tauri::Runtime,
    F: Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
{
    move |invoke| {
        let wv = invoke.message.webview_ref();
        if is_pane_label(wv.label()) {
            invoke.resolver.reject("app commands are not available to the in-app browser");
            return true;
        }
        // an app-UI webview whose document isn't the app's own frontend (an
        // agent's visual a link took it to, any page): no command at all,
        // whatever origin Tauri takes it for
        let dev_url = if tauri::is_dev() { wv.config().build.dev_url.clone() } else { None };
        let url = wv.url().ok();
        if !crate::nav_guard::may_invoke(wv.label(), url.as_ref(), dev_url.as_ref(), cfg!(target_os = "windows")) {
            // the scheme only: a page's address is the person's business
            eprintln!(
                "renviel: refused `{}` from webview {} at a {} document",
                invoke.message.command(),
                wv.label(),
                url.as_ref().map(|u| u.scheme().to_string()).unwrap_or_else(|| "unknown".into())
            );
            invoke.resolver.reject("app commands are available only to the app's own pages");
            return true;
        }
        inner(invoke)
    }
}

/// `browser-<n>` → n. The frontend numbers its panes increasingly, so an open
/// can sweep the panes before it without touching a newer one.
fn label_seq(label: &str) -> Option<u64> {
    label.strip_prefix(PREFIX)?.parse().ok()
}

/// The app's own protocols: the frontend, attachments (`asset`), IPC and an
/// agent's visual (a pane at it would show the agent's
/// document under the app's own protocol). Tauri registers each on every
/// webview it builds, the pane too; on macOS the pane's configuration answers
/// them itself first (`native::refuse_app_schemes`), on Windows the pane loses
/// wry's request filters for them (`webview2::refuse_app_schemes`).
const APP_SCHEMES: [&str; 4] = ["tauri", "asset", "ipc", crate::visuals::SCHEME];

/// The app's own protocols. Tauri treats their origins as local and gives
/// them IPC, and a child webview has the same protocols registered — a page
/// that navigated its pane to `tauri://localhost` (macOS) or
/// `http://tauri.localhost` (Windows) would run the app's frontend with the
/// main window's capability. `file:` has no business in a web pane either.
fn is_app_origin(url: &Url) -> bool {
    if APP_SCHEMES.contains(&url.scheme()) || url.scheme() == "file" {
        return true;
    }
    // Windows serves custom protocols as http(s)://<name>.localhost
    url.host_str()
        .map(|h| h.trim_end_matches('.'))
        .and_then(|h| h.strip_suffix(".localhost"))
        .is_some_and(|name| APP_SCHEMES.contains(&name))
}

/// Agent links are untrusted: only real http(s) pages open in the pane.
pub(crate) fn web_url(raw: &str) -> Result<Url, String> {
    let mut url = Url::parse(raw.trim()).map_err(|_| "invalid url".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() || is_app_origin(&url) {
        return Err("only http(s) pages open in the in-app browser".into());
    }
    nsurl_safe(&mut url);
    Ok(url)
}

/// Percent-encodes what the `url` crate leaves bare in a path, query or
/// fragment but macOS 13's `NSURL URLWithString:` returns nil for: `| [ ] { }
/// ^ \` and the backtick. wry's macOS navigation unwraps that result, and a
/// panic is an abort in a release build — the whole app, running turns
/// included, for one link. `%` is left alone (already-encoded input stays
/// as it was), and the host is never touched.
fn nsurl_safe(url: &mut Url) {
    const BARE: [char; 8] = ['|', '[', ']', '{', '}', '^', '\\', '`'];
    let enc = |s: &str| -> Option<String> {
        s.contains(BARE).then(|| s.chars().map(|c| if BARE.contains(&c) { format!("%{:02X}", c as u32) } else { c.to_string() }).collect())
    };
    if let Some(p) = enc(url.path()) {
        url.set_path(&p);
    }
    if let Some(q) = url.query().and_then(enc) {
        url.set_query(Some(&q));
    }
    if let Some(f) = url.fragment().and_then(enc) {
        url.set_fragment(Some(&f));
    }
}

/// Where a `target=_blank` link or `window.open` of the pane goes: the same
/// pane, for a web page only. The pane has no tabs, and handing the URL to
/// the system browser would let any page open tabs outside the app without a
/// click (WebView2 asks us for script popups too); a page can already move
/// itself anywhere with `location.href`, so this gives it nothing new.
/// `about:blank` + scripted writes, app origins, `file:` etc. go nowhere.
fn popup_target(url: &Url) -> Option<Url> {
    web_url(url.as_str()).ok()
}

/// These commands have no ACL of their own (build.rs has no app manifest),
/// so they check the caller: the pane belongs to the main window only.
fn from_main(caller: &Webview) -> Result<(), String> {
    if caller.label() == "main" {
        Ok(())
    } else {
        Err("the in-app browser belongs to the main window".into())
    }
}

/// A live `browser-*` pane — never the main or tray webview.
fn pane(caller: &Webview, label: &str) -> Result<Webview, String> {
    from_main(caller)?;
    if label_seq(label).is_none() {
        return Err("not a browser pane".into());
    }
    caller
        .get_webview(label)
        .ok_or_else(|| "the browser pane is gone".to_string())
}

/// Where the pane goes, in logical px of the main window (the frontend has
/// already scaled its CSS rect by the app's zoom).
#[derive(Deserialize)]
pub struct PaneRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl PaneRect {
    fn rect(&self) -> Rect {
        Rect {
            position: LogicalPosition::new(self.x, self.y).into(),
            size: LogicalSize::new(self.width.max(1.0), self.height.max(1.0)).into(),
        }
    }
}

#[derive(Clone, Serialize)]
struct BrowserPage {
    label: String,
    url: String,
    /// false = a new page was committed (it is now what the pane shows),
    /// true = it finished loading
    finished: bool,
}

/// A page asked for a download and the pane refused (`browser-download-blocked`):
/// enough for a one-line notice. The host and a file name, never a path (the
/// name is the URL's last segment, not the destination the engine proposed).
#[derive(Clone, Serialize, Debug, PartialEq)]
struct BlockedDownload {
    label: String,
    host: String,
    /// the URL's last path segment, cleaned; empty when the URL has none
    name: String,
}

/// At most one notice per pane in this window of time: a page that loops on a
/// download (a script clicking `a[download]`) would otherwise fill the screen.
const NOTICE_GAP: std::time::Duration = std::time::Duration::from_secs(5);

fn blocked_download(label: &str, url: &Url) -> BlockedDownload {
    let host = url.host_str().unwrap_or("").to_string();
    let seg = url.path_segments().and_then(|mut s| s.next_back()).unwrap_or("");
    // percent-decoded, one line, no control characters, bounded
    let decoded = percent_decode(seg);
    let name: String = decoded.chars().filter(|c| !c.is_control()).take(80).collect();
    BlockedDownload { label: label.to_string(), host, name: name.trim().to_string() }
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 3 <= b.len() {
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok());
            if let Some(v) = hex {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// True when this pane may show a notice now; remembers the moment. Entries
/// older than the gap are dropped as it goes, so the map never grows.
fn notice_due(
    last: &mut std::collections::HashMap<String, std::time::Instant>,
    label: &str,
    now: std::time::Instant,
) -> bool {
    last.retain(|_, t| now.saturating_duration_since(*t) < NOTICE_GAP);
    if last.contains_key(label) {
        return false;
    }
    last.insert(label.to_string(), now);
    true
}

fn announce_blocked_download(wv: &Webview, url: &Url) {
    static LAST: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>> =
        std::sync::OnceLock::new();
    let due = LAST
        .get_or_init(Default::default)
        .lock()
        .map(|mut m| notice_due(&mut m, wv.label(), std::time::Instant::now()))
        .unwrap_or(false);
    if due {
        let _ = wv.emit_to("main", "browser-download-blocked", blocked_download(wv.label(), url));
    }
}

/// Creates the pane at `url` over the given logical rect of the main window
/// and closes the panes before it (StrictMode double mounts, HMR, a reloaded
/// main page — child webviews belong to the window and outlive the React
/// tree). Resolves once the webview exists.
// the pane's creation takes what the toolbar knows: one argument each
#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub fn browser_open(
    webview: Webview,
    label: String,
    url: String,
    rect: PaneRect,
    profile: Option<String>,
    session_id: Option<String>,
    claim: Option<String>,
    state: tauri::State<crate::AppState>,
) -> Result<(), String> {
    from_main(&webview)?;
    let seq = label_seq(&label).ok_or("invalid browser pane label")?;
    let url = web_url(&url)?;
    // where the page keeps its cookies (browser_profiles.rs), and whether
    // the person turned the panes' developer tools on (read at creation:
    // a pane keeps what it was made with)
    let (store, devtools) = {
        let st = state.store.lock().unwrap();
        (
            crate::browser_profiles::resolve(profile.as_deref(), session_id.as_deref(), &st.settings)?,
            st.settings.browser_devtools,
        )
    };
    let url_text = url.to_string();
    let window = webview.window();
    for old in window.webviews() {
        // only OLDER panes: a double mount runs two opens concurrently and
        // the newer one must survive whichever finishes first
        if label_seq(old.label()).is_some_and(|s| s < seq) {
            disarm(old.label());
            forget_devtools(old.label());
            crate::agent_browser::forget(old.label());
            let _ = old.close();
        }
    }
    let app = webview.app_handle().clone();
    let pane_label = label.clone();
    let (pick_app, pick_label) = (app.clone(), label.clone());
    let scripts = pane_scripts();
    let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
        // wry's own inspector switch stays off (a debug build turns it on for
        // every webview): the setting is applied by `add_pane`, the same way
        // in debug and release builds
        .devtools(false)
        // wry's macOS delegate GRANTS every capture request of every site with
        // no question unless the webview has a handler (and Renviel holds the
        // microphone permission for dictation). A frame the page script never
        // reached (`srcdoc` before it loads, `javascript:`) started Web Speech
        // recognition and reached that delegate in a probe (macOS 26.6.2).
        // A site that needs the camera or microphone opens
        // in the real browser, which asks.
        .on_permission_request(|_, kind| pane_permission(kind));
    for (js, main_frame_only) in &scripts {
        builder = if *main_frame_only {
            builder.initialization_script(js)
        } else {
            builder.initialization_script_for_all_frames(js)
        };
    }
    let builder = builder
        .on_navigation(move |u| {
            // the element picker's way back (`browser_pick`): read, never loaded
            if is_pick_url(u) {
                take_pick(&pick_app, &pick_label, u);
                return false;
            }
            !is_app_origin(u)
        })
        // with no download handler wry's default accepts EVERY download a page
        // triggers (a response the engine can't show, a script's `a[download]`)
        // and writes it to the Downloads folder with no prompt — a page the
        // person merely opened could drop files there. Nothing downloads in
        // this pane; a file is fetched in the real browser, which asks. The
        // person is told once per few seconds (`browser-download-blocked`),
        // or the page would just look broken.
        .on_download(|wv, event| {
            if let DownloadEvent::Requested { url, .. } = &event {
                announce_blocked_download(&wv, url);
            }
            pane_download(&event)
        })
        // without a handler both engines drop the request silently — links
        // with target=_blank (docs, GitHub, search results) did nothing
        .on_new_window(move |u, _features| {
            if let Some(to) = popup_target(&u) {
                let (app, pane_label) = (app.clone(), pane_label.clone());
                // the handler runs inside the engine's own callback on the
                // main thread: navigate from outside it, once it returned
                tauri::async_runtime::spawn(async move {
                    if let Some(p) = app.get_webview(&pane_label) {
                        let _ = p.navigate(to);
                    }
                });
            }
            NewWindowResponse::Deny
        })
        .on_page_load(|wv, p| {
            // a new document: the picker of the old one went with it (the
            // toolbar turns its button off on this same event)
            if matches!(p.event(), PageLoadEvent::Started) {
                disarm(wv.label());
            }
            crate::agent_browser::page(wv.label(), matches!(p.event(), PageLoadEvent::Finished), p.url().as_str());
            let _ = wv.emit_to(
                "main",
                "browser-page",
                BrowserPage {
                    label: wv.label().to_string(),
                    url: p.url().to_string(),
                    finished: matches!(p.event(), PageLoadEvent::Finished),
                },
            );
        });
    let claimed = url_text.clone();
    // what the toolbar's button needs to tell "made before the setting"
    // from "the engine refused the key" (`devtools_key_off`)
    remember_devtools(&label, devtools);
    // the session on screen beside it: an agent acts only there
    // (agent_browser.rs `on_screen`; BrowserView tells later switches)
    crate::agent_browser::viewer(&label, session_id.as_deref());
    add_pane(&window, builder, rect.rect(), &store, &scripts, devtools).inspect_err(|_| forget_devtools(&label))?;
    // a pane an agent asked for becomes its session's (agent_browser.rs): only
    // with the one-time token of its request, which App's agent-open path
    // passes back (a pane made for the same address any other way is not)
    crate::agent_browser::claim(&label, claim.as_deref(), &claimed);
    Ok(())
}

/// The pane's own document-start scripts, in order: (source, main frame only).
fn pane_scripts() -> Vec<(String, bool)> {
    vec![
        // capture APIs off in every frame the engine runs it in; the native
        // layer (`native`, macOS) and `pane_permission` are what hold
        (NO_CAPTURE_SCRIPT.to_string(), false),
        // before the page's own scripts, so its "Leave site?" listeners come
        // after this one (pick-script.ts PICK_GUARD_SCRIPT)
        (PICK_GUARD_JS.to_string(), true),
        // the page's console, errors and failed requests, kept for the
        // agent's `browser_console` (console-script.ts). In every frame: a
        // frame's keeper tells the top which sites it holds, frames in its
        // shadow roots included, for `browser_screenshot`
        // (WebView2 runs every document-created script in every
        // frame anyway), and wraps nothing there; named `renviel-console.js`
        // for the developer tools (docs/agents/browser.md)
        (crate::agent_browser::console_init_script(), false),
        // counts the person's own clicks and keys, so an agent's turn knows
        // they took the page over (agent_browser.rs `taken_over`)
        (crate::agent_browser::touch_init_script(), true),
    ]
}

/// What the pane answers a page that asks for a device: never the camera,
/// microphone or screen (the person allowed Renviel the microphone for
/// dictation, not every site a link opens); everything else as the engine
/// would.
fn pane_permission(kind: PermissionKind) -> PermissionResponse {
    match kind {
        PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::DisplayCapture => PermissionResponse::Deny,
        _ => PermissionResponse::Default,
    }
}

/// Windows: Tauri registers its protocols on the pane like on any webview,
/// and WebView2 serves them through wry's `WebResourceRequested` filters
/// (`http://<name>.*`): the `asset` handler answers with
/// `Access-Control-Allow-Origin` set to the pane's first origin, so a page
/// could read an attachment whose path it knows, or tell a 403 from a 404
/// under the home folder. So once the view exists, in the
/// same main-thread task (tauri handles `add_child` and `with_webview` inline
/// there, before the event loop delivers anything of the first page), the
/// pane loses those filters (`webview2::refuse_app_schemes`): such a request
/// then goes to the network like any `*.localhost` address. A removal that
/// fails, or a `with_webview` that didn't run inline, closes the pane.
///
/// Tauri's IPC bootstrap (with the per-launch invoke key) still reaches the
/// pane's main frame, as WebView2 offers no way to take back scripts wry
/// added. No frame of the app's webviews can post with it there: wry hears
/// only the top document's `chrome.webview` messages, and a visual can't
/// fetch the IPC protocol (`connect-src 'none'`); the pane itself no longer
/// has the `ipc` protocol either.
#[cfg(not(target_os = "macos"))]
fn add_pane(
    window: &tauri::Window,
    builder: WebviewBuilder<tauri::Wry>,
    r: Rect,
    store: &crate::browser_profiles::Store,
    _scripts: &[(String, bool)],
    devtools: bool,
) -> Result<(), String> {
    let builder = builder
        // a WebView2 data folder per profile, apart from the app's own
        .data_directory(crate::browser_profiles::data_dir(store))
        // wry's filters are `http://<name>.*` with this off; the removal
        // below names exactly those (`app_scheme_filter`)
        .use_https_scheme(false);
    let (tx, rx) = std::sync::mpsc::channel();
    let win = window.clone();
    window
        .run_on_main_thread(move || {
            let res = win.add_child(builder, r.position, r.size).map_err(|e| e.to_string()).and_then(|pane| {
                let (done_tx, done_rx) = std::sync::mpsc::channel();
                let res = pane
                    .with_webview(move |pw| {
                        // F12 / Inspect / `browser_devtools`; wry made the
                        // view with them off. A refusal leaves the pane as
                        // it was (the button then says it failed:
                        // `devtools_key_off`)
                        if devtools {
                            if let Err(e) = webview2::allow_devtools(&pw) {
                                eprintln!("[browser] developer tools stay off: {e}");
                            }
                        }
                        let _ = done_tx.send(webview2::refuse_app_schemes(pw));
                    })
                    .map_err(|e| e.to_string())
                    // not run yet = not inline: the first page could already
                    // be asking, so the pane doesn't stay
                    .and_then(|_| done_rx.try_recv().map_err(|_| SETUP_FAILED.to_string()))
                    .and_then(|r| r);
                if res.is_err() {
                    let _ = pane.close();
                }
                res
            });
            let _ = tx.send(res);
        })
        .map_err(|e| e.to_string())?;
    rx.recv().map_err(|_| "the in-app browser could not be created".to_string())?
}

const SETUP_FAILED: &str = "the in-app browser could not be set up: open the link in your browser";

/// wry's `WebResourceRequested` filter for one of the app's protocols on a
/// webview built with `use_https_scheme(false)` (wry 0.57.4,
/// `custom_protocol_workaround::work_around_uri_prefix` + `*`).
#[cfg(any(target_os = "windows", test))]
fn app_scheme_filter(scheme: &str) -> String {
    format!("http://{scheme}.*")
}

/// The pane's WebView2 side (Windows).
#[cfg(target_os = "windows")]
mod webview2 {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_22, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
    };
    use windows62::core::{Interface, HSTRING};

    /// Removes wry's filter for each of the app's protocols, the way wry
    /// added it (with request source kinds when the runtime has
    /// `ICoreWebView2_22`): WebView2 then never raises `WebResourceRequested`
    /// for them, so Tauri's handlers never see the pane's requests. WebView2
    /// answers a filter it doesn't hold with an error: the pane is refused.
    pub(super) fn refuse_app_schemes(pw: tauri::webview::PlatformWebview) -> Result<(), String> {
        let refused = |scheme: &str| format!("the in-app browser could not keep the app's {scheme} protocol away from pages");
        // Safety: COM calls on the main thread, where `with_webview` runs
        unsafe {
            let core = pw.controller().CoreWebView2().map_err(|_| super::SETUP_FAILED.to_string())?;
            let v22 = core.cast::<ICoreWebView2_22>().ok();
            for scheme in super::APP_SCHEMES {
                let filter = HSTRING::from(super::app_scheme_filter(scheme));
                match &v22 {
                    Some(v) => v.RemoveWebResourceRequestedFilterWithRequestSourceKinds(
                        &filter,
                        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                        COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
                    ),
                    None => core.RemoveWebResourceRequestedFilter(&filter, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL),
                }
                .map_err(|_| refused(scheme))?;
            }
        }
        Ok(())
    }

    /// Settings → the in-app browser's developer tools: F12, the context
    /// menu's Inspect and `OpenDevToolsWindow` for this pane only.
    pub(super) fn allow_devtools(pw: &tauri::webview::PlatformWebview) -> Result<(), String> {
        // Safety: COM calls on the main thread, where `with_webview` runs
        unsafe {
            let core = pw.controller().CoreWebView2().map_err(|e| e.to_string())?;
            core.Settings().and_then(|s| s.SetAreDevToolsEnabled(true)).map_err(|e| e.to_string())
        }
    }

    /// Opens WebView2's DevTools window for the pane's page, when the pane
    /// was made with them (`allow_devtools`; `built_with`: asked for at
    /// creation, see `devtools_key_off`).
    pub(super) fn open_devtools(pw: &tauri::webview::PlatformWebview, built_with: bool) -> Result<(), String> {
        // Safety: COM calls on the main thread, where `with_webview` runs
        unsafe {
            let core = pw.controller().CoreWebView2().map_err(|_| super::DEVTOOLS_FAILED.to_string())?;
            let settings = core.Settings().map_err(|_| super::DEVTOOLS_FAILED.to_string())?;
            let mut on = Default::default();
            settings.AreDevToolsEnabled(&mut on).map_err(|_| super::DEVTOOLS_FAILED.to_string())?;
            if !on.as_bool() {
                return Err(super::devtools_key_off(built_with).into());
            }
            core.OpenDevToolsWindow().map_err(|_| super::DEVTOOLS_FAILED.to_string())
        }
    }
}

/// Neither macOS nor Windows (not a supported system): nothing to take back.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod webview2 {
    pub(super) fn refuse_app_schemes(_pw: tauri::webview::PlatformWebview) -> Result<(), String> {
        Ok(())
    }

    pub(super) fn allow_devtools(_pw: &tauri::webview::PlatformWebview) -> Result<(), String> {
        Err(super::DEVTOOLS_FAILED.into())
    }

    pub(super) fn open_devtools(_pw: &tauri::webview::PlatformWebview, _built_with: bool) -> Result<(), String> {
        Err(super::DEVTOOLS_FAILED.into())
    }
}

/// macOS: the pane is built from its own `WKWebViewConfiguration` (see
/// `native`). That object lives on the main thread, so the whole creation is
/// one main-thread task; tauri's `add_child` inside it runs inline (it is
/// already on the main thread), the path a sync command takes. A
/// configuration that can't be made (the private key refused) refuses the
/// pane: opening it without the native layer would leave only the script.
///
/// Tauri prepares the pane like an app webview: wry adds Tauri's IPC
/// bootstrap to the configuration's user scripts, and that script hands the
/// per-launch invoke key to page-reachable `Headers.prototype.set` / `fetch`.
/// A page that kept the key could pass it on, and on macOS any frame of an
/// app webview (an agent's visual) can post to the IPC handler, where the key
/// is all Tauri checks. So once the view exists, still in
/// this main-thread task and so before its first navigation can even be
/// decided, the pane keeps only its own scripts (`native::own_scripts`).
///
/// With the developer tools setting on, the configuration also has the Web
/// Inspector (`native::developer_extras`) and the view is made inspectable
/// for Safari's Develop menu (`native::inspectable`): this pane only.
#[cfg(target_os = "macos")]
fn add_pane(
    window: &tauri::Window,
    builder: WebviewBuilder<tauri::Wry>,
    r: Rect,
    store: &crate::browser_profiles::Store,
    scripts: &[(String, bool)],
    devtools: bool,
) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let win = window.clone();
    let store = store.clone();
    let scripts = scripts.to_vec();
    let invoke_key = window.app_handle().invoke_key().to_string();
    window
        .run_on_main_thread(move || {
            let res = native::configuration(&store, devtools).and_then(|config| {
                let content = native::content(&config);
                let pane = win
                    .add_child(builder.with_webview_configuration(config), r.position, r.size)
                    .map_err(|e| e.to_string())?;
                native::own_scripts(&content, &scripts, &invoke_key).inspect_err(|_| {
                    let _ = pane.close();
                })?;
                if devtools {
                    // inline: this is the main thread
                    let _ = pane.with_webview(|pw| {
                        // Safety: `inner` is this pane's live WKWebView, on
                        // the main thread where tauri runs the closure
                        let view = unsafe { &*(pw.inner() as *const objc2_web_kit::WKWebView) };
                        if !native::inspectable(view) {
                            eprintln!("[browser] this macOS has no inspectable web views (13.3+): the inspector opens from the toolbar only");
                        }
                    });
                }
                Ok(())
            });
            let _ = tx.send(res);
        })
        .map_err(|e| e.to_string())?;
    rx.recv().map_err(|_| "the in-app browser could not be created".to_string())?
}

/// Tauri's bootstrap among the scripts wry added to a pane: the script that
/// carries the per-launch invoke key. Missing means wry hasn't added Tauri's
/// scripts yet, and taking the store back now would let them in afterwards.
#[cfg(any(target_os = "macos", test))]
fn bootstrap_added(sources: &[String], invoke_key: &str) -> Result<(), String> {
    if invoke_key.is_empty() || !sources.iter().any(|s| s.contains(invoke_key)) {
        return Err(SETUP_FAILED.into());
    }
    Ok(())
}

/// After the take-back: the store holds the pane's own scripts, in order,
/// and nothing that carries the invoke key.
#[cfg(any(target_os = "macos", test))]
fn kept_only_own(sources: &[String], scripts: &[(String, bool)], invoke_key: &str) -> Result<(), String> {
    let own = sources.len() == scripts.len() && sources.iter().zip(scripts).all(|(s, (js, _))| s == js);
    if !own || sources.iter().any(|s| s.contains(invoke_key)) {
        return Err(SETUP_FAILED.into());
    }
    Ok(())
}

/// The pane's native media-capture deny (macOS).
///
/// wry's WKUIDelegate answers every `requestMediaCapturePermission` with
/// Grant, and the page script can't be the only gate: WebKit runs no user
/// script in a frame's initial empty document (`srcdoc` before it loads,
/// `javascript:void(0)`), and that frame's own `navigator.mediaDevices`
/// reached the delegate in a probe (macOS 26.6.2; in the signed app the
/// microphone would have been served). `mediaDevicesEnabled` is a WKPreferences
/// setting of the engine: off, `navigator.mediaDevices` does not exist in ANY
/// frame (`getDisplayMedia` goes with it), so nothing can ask. It is set on
/// the configuration BEFORE the web view exists (changing it after the first
/// navigation started would be a race), through KVC like wry's own private
/// preference keys, and only for `browser-*` panes: the main webview's
/// dictation needs capture. A private key can go away with a macOS release:
/// an exception from the set, or a read-back that says it is still on, is an
/// error (the pane shows it), never a pane that quietly lacks the layer.
///
/// `speechRecognitionEnabled` goes the same way: Web
/// Speech recognition is not part of `navigator.mediaDevices`, and a
/// `srcdoc` / `javascript:` frame's `webkitSpeechRecognition().start()`
/// reached the capture delegate with `mediaDevicesEnabled` off (macOS 26.6.2
/// probe); with the key off no frame has the constructor.
///
/// The configuration also answers the app's own schemes itself
/// (`refuse_app_schemes`), so wry, which leaves a scheme the configuration
/// already handles alone, never gives the pane Tauri's handlers. Tauri's
/// `asset` handler answers with `Access-Control-Allow-Origin` set to the
/// origin the pane was opened on, and a probe page read an attachment's
/// bytes through `fetch` (http) and a `crossOrigin` image drawn to a canvas
/// (https).
#[cfg(target_os = "macos")]
mod native {
    use objc2::exception::catch;
    use objc2::rc::Retained;
    use objc2::runtime::{NSObject, ProtocolObject};
    use objc2::{define_class, msg_send, MainThreadMarker, MainThreadOnly};
    use crate::browser_profiles::{Store, DEFAULT_ID};
    use objc2_foundation::{NSDate, NSError, NSNumber, NSObjectNSKeyValueCoding, NSObjectProtocol, NSString, NSUUID};
    use objc2_web_kit::{
        WKURLSchemeHandler, WKURLSchemeTask, WKUserContentController, WKUserScript, WKUserScriptInjectionTime, WKWebView,
        WKWebViewConfiguration, WKWebsiteDataStore,
    };
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::panic::AssertUnwindSafe;

    /// Private `WKPreferences` boolean keys switched OFF on a pane.
    pub(super) const PRIVATE_PREFS_OFF: [&str; 2] = ["mediaDevicesEnabled", "speechRecognitionEnabled"];

    /// The schemes a pane's configuration answers itself, with a failure.
    pub(super) const REFUSED_SCHEMES: [&str; 4] = super::APP_SCHEMES;

    /// wry's script message handler (`IPC_MESSAGE_HANDLER_NAME`), which the
    /// pane loses with the bootstrap: a page has no app to talk to.
    pub(super) const IPC_HANDLER: &str = "ipc";

    define_class!(
        /// Fails every request of a scheme it is registered for: no response,
        /// so no header, no status a page could read.
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "RenvielPaneSchemeRefusal"]
        struct SchemeRefusal;

        unsafe impl NSObjectProtocol for SchemeRefusal {}

        unsafe impl WKURLSchemeHandler for SchemeRefusal {
            #[unsafe(method(webView:startURLSchemeTask:))]
            fn start(&self, _web_view: &WKWebView, task: &ProtocolObject<dyn WKURLSchemeTask>) {
                // NSURLErrorNoPermissionsToReadFile
                let error = NSError::new(-1102, &NSString::from_str("NSURLErrorDomain"));
                // Safety: the task is WebKit's and still running (stop wasn't called)
                let _ = catch(AssertUnwindSafe(|| unsafe { task.didFailWithError(&error) }));
            }

            #[unsafe(method(webView:stopURLSchemeTask:))]
            fn stop(&self, _web_view: &WKWebView, _task: &ProtocolObject<dyn WKURLSchemeTask>) {}
        }
    );

    /// Registers `SchemeRefusal` for each of the app's schemes. WebKit raises
    /// for a scheme it handles itself or one already taken: an error then,
    /// never a pane that quietly kept Tauri's handler.
    fn refuse_app_schemes(mtm: MainThreadMarker, config: &WKWebViewConfiguration) -> Result<(), String> {
        for scheme in REFUSED_SCHEMES {
            let refusal: Retained<SchemeRefusal> = unsafe { msg_send![super(mtm.alloc::<SchemeRefusal>().set_ivars(())), init] };
            let name = NSString::from_str(scheme);
            // Safety: objc runtime calls on the main thread (`mtm`); the
            // configuration keeps the handler
            catch(AssertUnwindSafe(|| unsafe {
                config.setURLSchemeHandler_forURLScheme(Some(ProtocolObject::from_ref(&*refusal)), &name)
            }))
            .map_err(|_| format!("the in-app browser could not keep the app's {scheme} protocol away from pages"))?;
            if unsafe { config.urlSchemeHandlerForURLScheme(&name) }.is_none() {
                return Err(format!("the in-app browser could not keep the app's {scheme} protocol away from pages"));
            }
        }
        Ok(())
    }

    /// The configuration's script store, which the web view built from it shares.
    pub(super) fn content(config: &WKWebViewConfiguration) -> Retained<WKUserContentController> {
        // Safety: objc runtime call; the caller is on the main thread (it
        // holds a configuration made there)
        unsafe { config.userContentController() }
    }

    /// Run right after the pane's web view exists: drops every user script
    /// wry added (Tauri's bootstrap with the invoke key, its event and plugin
    /// scripts, wry's `window.ipc`) and the IPC message handler, then adds the
    /// pane's own scripts back. The bootstrap must be there first
    /// (`super::bootstrap_added`): without it wry hasn't added Tauri's scripts
    /// yet (wry 0.57.4 adds them inside `add_child`) and would add them after
    /// this, so the pane is refused. Afterwards the store must hold exactly
    /// the pane's scripts and none with the key (`super::kept_only_own`).
    pub(super) fn own_scripts(content: &WKUserContentController, scripts: &[(String, bool)], invoke_key: &str) -> Result<(), String> {
        let mtm = MainThreadMarker::new().ok_or("the in-app browser must be created on the main thread")?;
        // Safety: objc runtime calls on the main thread (`mtm`)
        unsafe {
            super::bootstrap_added(&sources(content), invoke_key)?;
            content.removeAllUserScripts();
            content.removeScriptMessageHandlerForName(&NSString::from_str(IPC_HANDLER));
            for (js, main_frame_only) in scripts {
                let script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly(
                    mtm.alloc::<WKUserScript>(),
                    &NSString::from_str(js),
                    WKUserScriptInjectionTime::AtDocumentStart,
                    *main_frame_only,
                );
                content.addUserScript(&script);
            }
            super::kept_only_own(&sources(content), scripts, invoke_key)
        }
    }

    /// The source of every user script in the store, in order.
    ///
    /// Safety: objc runtime calls; the caller is on the main thread.
    unsafe fn sources(content: &WKUserContentController) -> Vec<String> {
        let list = unsafe { content.userScripts() };
        (0..list.count()).map(|i| unsafe { list.objectAtIndex(i).source() }.to_string()).collect()
    }

    /// The read-back of a key set to false: still true is a failure, one WebKit
    /// can't answer is accepted (the set itself raised nothing).
    pub(super) fn verdict(key: &str, read_back: Option<bool>) -> Result<(), String> {
        match read_back {
            Some(true) => Err(format!("the engine kept {key} on")),
            _ => Ok(()),
        }
    }

    pub(super) fn configuration(store: &Store, devtools: bool) -> Result<Retained<WKWebViewConfiguration>, String> {
        let mtm = MainThreadMarker::new().ok_or("the in-app browser must be created on the main thread")?;
        let data = data_store(mtm, store)?;
        let config = configure(mtm, &PRIVATE_PREFS_OFF)?;
        refuse_app_schemes(mtm, &config)?;
        // the inspector is a convenience: a macOS that refuses the key still
        // gets its pane, without it (`show_inspector` then says it failed:
        // `devtools_key_off`)
        if devtools {
            if let Err(e) = developer_extras(&config) {
                eprintln!("[browser] {e}");
            }
        }
        // Safety: objc runtime call on the main thread (`mtm`)
        unsafe { config.setWebsiteDataStore(&data) };
        Ok(config)
    }

    thread_local! {
        /// the sessions' temporary stores, for this run (main thread only)
        static TEMP: RefCell<HashMap<String, Retained<WKWebsiteDataStore>>> = RefCell::new(HashMap::new());
    }

    /// custom data stores need macOS 14
    fn identified_stores() -> bool {
        objc2::available!(macos = 14.0)
    }

    /// The data store of a profile (browser_profiles.rs).
    pub(super) fn data_store(mtm: MainThreadMarker, store: &Store) -> Result<Retained<WKWebsiteDataStore>, String> {
        // Safety: objc runtime calls on the main thread (`mtm`)
        unsafe {
            Ok(match store {
                Store::Default if identified_stores() => WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(DEFAULT_ID), mtm),
                Store::Default => WKWebsiteDataStore::defaultDataStore(mtm),
                Store::Temp(s) => TEMP.with(|m| m.borrow_mut().entry(s.clone()).or_insert_with(|| WKWebsiteDataStore::nonPersistentDataStore(mtm)).clone()),
                Store::Named(_) if !identified_stores() => return Err("browser-profile:macos14".into()),
                Store::Named(id) => WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(*id), mtm),
            })
        }
    }

    /// Clears a profile's site data; `done` gets the outcome on completion.
    /// macOS 13's default profile is the app's own store: refused.
    pub(super) fn clear(store: &Store, done: impl Fn(Result<(), String>) + 'static) {
        let Some(mtm) = MainThreadMarker::new() else { return done(Err("not on the main thread".into())) };
        if *store == Store::Default && !identified_stores() {
            return done(Err("browser-profile:shared".into()));
        }
        match data_store(mtm, store) {
            Err(e) => done(Err(e)),
            // Safety: objc runtime calls on the main thread (`mtm`)
            Ok(ds) => unsafe {
                let types = WKWebsiteDataStore::allWebsiteDataTypes(mtm);
                let block = block2::RcBlock::new(move || done(Ok(())));
                ds.removeDataOfTypes_modifiedSince_completionHandler(&types, &NSDate::distantPast(), &block);
            },
        }
    }

    /// Deletes a named profile's store (no pane may use it any more).
    pub(super) fn remove(id: [u8; 16], done: impl Fn(Result<(), String>) + 'static) {
        let Some(mtm) = MainThreadMarker::new() else { return done(Err("not on the main thread".into())) };
        if !identified_stores() {
            return done(Ok(()));
        }
        // Safety: objc runtime calls on the main thread (`mtm`); the error
        // pointer is WebKit's, read only while the block runs
        unsafe {
            let block = block2::RcBlock::new(move |err: *mut NSError| {
                done(match err.as_ref() {
                    Some(e) => Err(e.localizedDescription().to_string()),
                    None => Ok(()),
                })
            });
            WKWebsiteDataStore::removeDataStoreForIdentifier_completionHandler(&NSUUID::from_bytes(id), &block, mtm);
        }
    }

    /// Private `WKPreferences` key behind the Web Inspector: the context
    /// menu's Inspect Element and `_inspector`'s window. A probe (macOS
    /// 26.6.2): `show` opened nothing without it, with `isInspectable` alone
    /// too. Set only on a pane's own configuration, and only with the
    /// setting on.
    pub(super) const DEVELOPER_EXTRAS: &str = "developerExtrasEnabled";

    /// Turns the Web Inspector on in a pane's configuration, before the view exists.
    pub(super) fn developer_extras(config: &WKWebViewConfiguration) -> Result<(), String> {
        // Safety: objc runtime calls; the caller holds a configuration made
        // on the main thread, where it runs
        unsafe {
            let prefs = config.preferences();
            let on = NSNumber::numberWithBool(true);
            catch(AssertUnwindSafe(|| prefs.setValue_forKey(Some(&on), &NSString::from_str(DEVELOPER_EXTRAS))))
                .map_err(|_| format!("this macOS does not take the {DEVELOPER_EXTRAS} setting: the in-app browser has no inspector"))
        }
    }

    /// Lets Safari's Develop menu attach to the pane (`isInspectable`, public
    /// since macOS 13.3). False on an older macOS.
    pub(super) fn inspectable(view: &WKWebView) -> bool {
        if !view.respondsToSelector(objc2::sel!(setInspectable:)) {
            return false;
        }
        // Safety: objc runtime call on the main thread (the caller's)
        unsafe { view.setInspectable(true) };
        true
    }

    /// Opens the Web Inspector of a pane made with the developer tools
    /// (`developer_extras`): WebKit's `_inspector` (`_WKInspector`, private),
    /// the call wry's own `open_devtools` makes. It opens in a window of its
    /// own; never `detach` it here: right after `show`, a probe (macOS
    /// 26.6.2) docked it INTO the window and moved the web view. A macOS
    /// without the call: Safari's Develop menu (`DEVTOOLS_SAFARI`). The key
    /// off: `devtools_key_off` (`built_with`: asked for at creation).
    pub(super) fn show_inspector(view: &WKWebView, built_with: bool) -> Result<(), String> {
        let _mtm = MainThreadMarker::new().ok_or(super::DEVTOOLS_FAILED)?;
        // Safety: objc runtime calls on the main thread (`_mtm`); a raised
        // NSException is caught, never unwound through Rust
        unsafe {
            let prefs = view.configuration().preferences();
            let name = NSString::from_str(DEVELOPER_EXTRAS);
            let on = catch(AssertUnwindSafe(|| {
                prefs.valueForKey(&name).and_then(|v| v.downcast_ref::<NSNumber>().map(|n| n.as_bool()))
            }))
            .unwrap_or(None);
            if on != Some(true) {
                return Err(super::devtools_key_off(built_with).into());
            }
            if !view.respondsToSelector(objc2::sel!(_inspector)) {
                return Err(super::DEVTOOLS_SAFARI.into());
            }
            let inspector = catch(AssertUnwindSafe(|| {
                let i: Option<Retained<NSObject>> = msg_send![view, _inspector];
                i
            }))
            .ok()
            .flatten()
            .ok_or(super::DEVTOOLS_SAFARI)?;
            if !inspector.respondsToSelector(objc2::sel!(show)) {
                return Err(super::DEVTOOLS_SAFARI.into());
            }
            catch(AssertUnwindSafe(|| {
                let () = msg_send![&*inspector, show];
            }))
            .map_err(|_| super::DEVTOOLS_SAFARI.to_string())
        }
    }

    /// A fresh configuration with each key of `keys` set to false and read back.
    pub(super) fn configure(mtm: MainThreadMarker, keys: &[&str]) -> Result<Retained<WKWebViewConfiguration>, String> {
        // Safety: objc runtime calls; the main thread is proven by `mtm`
        unsafe {
            let config = WKWebViewConfiguration::new(mtm);
            let prefs = config.preferences();
            let off = NSNumber::numberWithBool(false);
            for &key in keys {
                let name = NSString::from_str(key);
                catch(AssertUnwindSafe(|| prefs.setValue_forKey(Some(&off), &name))).map_err(|_| {
                    format!("this macOS does not take the {key} setting, so the in-app browser cannot block camera and microphone: open the link in your browser")
                })?;
                let read = catch(AssertUnwindSafe(|| {
                    prefs
                        .valueForKey(&name)
                        .and_then(|v| v.downcast_ref::<NSNumber>().map(|n| n.as_bool()))
                }))
                .unwrap_or(None);
                verdict(key, read).map_err(|why| {
                    format!("the in-app browser cannot block camera and microphone ({why}): open the link in your browser")
                })?;
            }
            Ok(config)
        }
    }
}

/// The pane's answer to a download request: no. (`Finished` events of a
/// download the engine started on its own can't happen once requests are
/// refused; the value is ignored for them.)
fn pane_download(_event: &DownloadEvent<'_>) -> bool {
    false
}

const NO_CAPTURE_SCRIPT: &str = r#"(function () {
  try {
    var deny = function () {
      return Promise.reject(new DOMException("Not allowed in this browser", "NotAllowedError"));
    };
    var lock = function (o, k, v) {
      try { Object.defineProperty(o, k, { value: v, configurable: false, writable: false }); } catch (e) {}
    };
    // the prototype too, so MediaDevices.prototype.getUserMedia.call(...) is denied
    if (typeof MediaDevices !== "undefined") {
      lock(MediaDevices.prototype, "getUserMedia", deny);
      lock(MediaDevices.prototype, "getDisplayMedia", deny);
    }
    var md = navigator.mediaDevices;
    if (md) {
      lock(md, "getUserMedia", deny);
      lock(md, "getDisplayMedia", deny);
    }
    var legacy = function (c, ok, err) { if (err) err(new DOMException("Not allowed", "NotAllowedError")); };
    ["getUserMedia", "webkitGetUserMedia", "mozGetUserMedia"].forEach(function (k) {
      try {
        if (typeof Navigator !== "undefined" && Navigator.prototype[k]) lock(Navigator.prototype, k, legacy);
        if (navigator[k]) lock(navigator, k, legacy);
      } catch (e) {}
    });
    // writable + configurable, so `window.SpeechRecognition = window.SpeechRecognition || ...`
    // doesn't throw in strict mode
    ["SpeechRecognition", "webkitSpeechRecognition"].forEach(function (k) {
      try { Object.defineProperty(window, k, { value: undefined, configurable: true, writable: true }); } catch (e) {}
    });
  } catch (e) {}
})();"#;

/// `Some(rect)` = move there and show, `None` = hide. One command so the
/// move always lands before the show — a pane shown first flashed at its
/// old spot (e.g. entering full screen).
#[tauri::command(async)]
pub fn browser_place(webview: Webview, label: String, rect: Option<PaneRect>) -> Result<(), String> {
    let p = pane(&webview, &label)?;
    let shown = rect.is_some();
    match rect {
        Some(r) => p.set_bounds(r.rect()).and_then(|_| p.show()),
        None => p.hide(),
    }
    .map_err(|e| e.to_string())?;
    // the agent's browser_screenshot takes no picture of a hidden pane
    crate::agent_browser::placed(&label, shown);
    Ok(())
}

#[tauri::command(async)]
pub fn browser_close(webview: Webview, label: String) -> Result<(), String> {
    from_main(&webview)?;
    disarm(&label);
    forget_devtools(&label);
    crate::agent_browser::forget(&label);
    pane(&webview, &label)?.close().map_err(|e| e.to_string())
}

/// `browser_devtools` refusals, read by the toolbar (lib/browser-devtools.ts).
/// The setting is off.
const DEVTOOLS_OFF: &str = "browser-devtools:off";
/// The pane was made before the setting was turned on: it opens again
/// (`devtools_key_off`).
const DEVTOOLS_REOPEN: &str = "browser-devtools:reopen";
/// This macOS opens no inspector from the app: Safari's Develop menu does.
#[cfg(any(target_os = "macos", test))]
const DEVTOOLS_SAFARI: &str = "browser-devtools:safari";
/// The engine said no.
const DEVTOOLS_FAILED: &str = "browser-devtools:failed";

/// Opens the developer tools of a pane (the toolbar's button): macOS' Web
/// Inspector in its own window, WebView2's DevTools window on Windows. Only
/// a `browser-*` pane of the main window (`pane`), never the app's own
/// webview, and only while the setting is on.
#[tauri::command(async)]
pub fn browser_devtools(webview: Webview, label: String, state: tauri::State<crate::AppState>) -> Result<(), String> {
    let p = pane(&webview, &label)?;
    if !state.store.lock().unwrap().settings.browser_devtools {
        return Err(DEVTOOLS_OFF.into());
    }
    let built_with = built_with_devtools(&label);
    let (tx, rx) = std::sync::mpsc::channel();
    p.with_webview(move |pw| {
        let _ = tx.send(show_devtools(pw, built_with));
    })
    .map_err(|_| DEVTOOLS_FAILED.to_string())?;
    rx.recv_timeout(std::time::Duration::from_secs(5)).map_err(|_| DEVTOOLS_FAILED.to_string())?
}

#[cfg(target_os = "macos")]
fn show_devtools(pw: tauri::webview::PlatformWebview, built_with: bool) -> Result<(), String> {
    // Safety: `inner` is the pane's live WKWebView, on the main thread where
    // tauri runs `with_webview`'s closure
    let view = unsafe { &*(pw.inner() as *const objc2_web_kit::WKWebView) };
    native::show_inspector(view, built_with)
}

#[cfg(not(target_os = "macos"))]
fn show_devtools(pw: tauri::webview::PlatformWebview, built_with: bool) -> Result<(), String> {
    webview2::open_devtools(&pw, built_with)
}

/// The panes `browser_open` built with the developer tools setting on.
fn devtools_panes() -> std::sync::MutexGuard<'static, std::collections::HashSet<String>> {
    static PANES: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> = std::sync::OnceLock::new();
    PANES.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

fn remember_devtools(label: &str, devtools: bool) {
    if devtools {
        devtools_panes().insert(label.to_string());
    } else {
        devtools_panes().remove(label);
    }
}

fn forget_devtools(label: &str) {
    devtools_panes().remove(label);
}

fn built_with_devtools(label: &str) -> bool {
    devtools_panes().contains(label)
}

/// A pane whose engine has the developer tools key off: one made before the
/// setting was turned on opens again with it (`DEVTOOLS_REOPEN`, the toolbar
/// reloads it); one made WITH the setting had the key refused by the engine
/// (logged at creation), and a new pane would be refused the same way, so
/// it fails (`DEVTOOLS_FAILED`) instead of reloading the page on every click.
fn devtools_key_off(built_with: bool) -> &'static str {
    if built_with {
        DEVTOOLS_FAILED
    } else {
        DEVTOOLS_REOPEN
    }
}

/// Reloads the page the pane is on now (not the link that opened it).
#[tauri::command(async)]
pub fn browser_reload(webview: Webview, label: String) -> Result<(), String> {
    pane(&webview, &label)?.reload().map_err(|e| e.to_string())
}

/// The pane's current URL — in-page navigations (pushState, #hash) fire no
/// page load, so "Open in browser" asks for it at click time.
#[tauri::command(async)]
pub fn browser_url(webview: Webview, label: String) -> Result<String, String> {
    pane(&webview, &label)?
        .url()
        .map(|u| u.to_string())
        .map_err(|e| e.to_string())
}

/// Ok when the server answers at all (any status — the page renders 4xx/5xx
/// bodies itself), else why it can't be reached: refused connection, unknown
/// host, bad certificate, timeout. WKWebView reports none of these — a failed
/// first load just stays blank.
fn probe(url: &str) -> Result<(), String> {
    let url = web_url(url)?;
    match crate::engine::http().head(url.as_str()).call() {
        Ok(_) | Err(ureq::Error::StatusCode(_)) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command(async)]
pub fn browser_probe(webview: Webview, url: String) -> Result<(), String> {
    from_main(&webview)?;
    probe(&url)
}

// ---- the element picker (the toolbar's Pick button)
//
// A pane may never call an app command (`deny_panes`), so the pick comes back
// the one way a page can speak without one: a navigation. The picker
// (src/lib/pick-script.ts, evaluated in the page) goes to
// `https://pick.renviel.invalid/#<json>`; `on_navigation` cancels every
// navigation to that host (`.invalid` never resolves anyway) and, when the
// pane is armed and the message carries this arming's token, reads it once
// and disarms.
//
// The script runs in the page's own world, so the page can read the token and
// send what it likes while the pane is armed: the payload is the PAGE's text.
// It is capped here, cleaned and capped again in the main window
// (lib/pick.ts) and only ever fills the composer: nothing goes to an agent by
// itself, the person reads it and sends it.

/// The pick channel's host: reserved (RFC 2606), never loaded.
const PICK_HOST: &str = "pick.renviel.invalid";
/// The whole encoded message, checked before anything is decoded.
const PICK_MAX_MESSAGE: usize = 64 * 1024;
/// What a pick may carry, in characters (lib/pick.ts `PICK_MAX` mirrors these).
const PICK_MAX_URL: usize = 2000;
const PICK_MAX_SELECTOR: usize = 500;
const PICK_MAX_TAG: usize = 40;
const PICK_MAX_TEXT: usize = 300;
const PICK_MAX_HTML: usize = 3000;
const PICK_MAX_STYLE: usize = 120;
/// The computed styles a pick reports, in this order (the script reads the
/// same names; a name the page sends besides these is dropped).
const PICK_STYLES: [&str; 10] = [
    "display",
    "position",
    "width",
    "height",
    "color",
    "background-color",
    "font-size",
    "font-weight",
    "margin",
    "padding",
];
/// How long arming waits for the script to say it runs.
const PICK_ARM_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

/// pick-script.ts holds the picker and the pane's unload guard as String.raw
/// templates (one text for this module and a real-browser probe); each script
/// is what sits between its two markers. A marker gone is a compile error,
/// never a pane that can't pick.
const PICK_SOURCE: &str = include_str!("../../src/lib/pick-script.ts");
const PICK_JS: &str = between(PICK_SOURCE, "/*<renviel-pick>*/", "/*</renviel-pick>*/");
const PICK_GUARD_JS: &str = between(PICK_SOURCE, "/*<renviel-pick-guard>*/", "/*</renviel-pick-guard>*/");

const fn find(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    let mut i = from;
    while i + needle.len() <= hay.len() {
        let mut j = 0;
        while j < needle.len() && hay[i + j] == needle[j] {
            j += 1;
        }
        if j == needle.len() {
            return Some(i);
        }
        i += 1;
    }
    None
}

/// The text between two markers of a script source (pick-script.ts,
/// console-script.ts), at compile time.
pub(crate) const fn between<'a>(src: &'a str, start: &str, end: &str) -> &'a str {
    let s = src.as_bytes();
    let a = match find(s, start.as_bytes(), 0) {
        Some(i) => i + start.len(),
        None => panic!("a script's start marker is missing"),
    };
    let b = match find(s, end.as_bytes(), a) {
        Some(i) => i,
        None => panic!("a script's end marker is missing"),
    };
    let (_, rest) = s.split_at(a);
    let (mid, _) = rest.split_at(b - a);
    match std::str::from_utf8(mid) {
        Ok(t) => t,
        Err(_) => panic!("a script isn't UTF-8 between its markers"),
    }
}

/// The picker called with this arming's token, or with null: stop only.
fn picker_call(token: Option<&str>) -> String {
    let arg = token.map_or_else(|| "null".to_string(), |t| serde_json::Value::from(t).to_string());
    format!("({PICK_JS})({arg})")
}

/// Armed panes: label → this arming's token.
fn armed() -> std::sync::MutexGuard<'static, std::collections::HashMap<String, String>> {
    static ARMED: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
        std::sync::OnceLock::new();
    ARMED.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

fn disarm(label: &str) {
    armed().remove(label);
}

/// One pick (or one cancel) per arming, only with this arming's token.
fn take_armed(armed: &mut std::collections::HashMap<String, String>, label: &str, token: &str) -> bool {
    match armed.get(label) {
        Some(t) if !t.is_empty() && t == token => {
            armed.remove(label);
            true
        }
        _ => false,
    }
}

/// What the script sends: `{t, el}` for a pick, `{t, cancel: true}` (no
/// `el`) for Esc.
#[derive(Deserialize)]
struct PickMessage {
    t: String,
    #[serde(default)]
    el: Option<RawPick>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawPick {
    selector: String,
    tag: String,
    text: String,
    html: String,
    styles: serde_json::Map<String, serde_json::Value>,
    width: Option<f64>,
    height: Option<f64>,
}

/// `browser-pick` to the main window: the element, or None when the person
/// pressed Esc in the page.
#[derive(Clone, Serialize, Debug, PartialEq)]
struct BrowserPick {
    label: String,
    element: Option<PickedElement>,
}

#[derive(Clone, Serialize, Debug, PartialEq)]
struct PickedElement {
    /// the pane's own URL (not the page's word for it) without userinfo,
    /// query or fragment, which can hold tokens; empty when not http(s)
    url: String,
    selector: String,
    tag: String,
    text: String,
    html: String,
    styles: Vec<PickStyle>,
    width: f64,
    height: f64,
}

#[derive(Clone, Serialize, Debug, PartialEq)]
struct PickStyle {
    /// one of `PICK_STYLES`, never a name from the page
    name: &'static str,
    value: String,
}

fn is_pick_url(url: &Url) -> bool {
    url.host_str().is_some_and(|h| h.trim_end_matches('.').eq_ignore_ascii_case(PICK_HOST))
}

fn read_pick(url: &Url) -> Option<PickMessage> {
    if url.scheme() != "https" || !is_pick_url(url) || url.path() != "/" || url.query().is_some() {
        return None;
    }
    let raw = url.fragment().filter(|f| !f.is_empty() && f.len() <= PICK_MAX_MESSAGE)?;
    serde_json::from_str(&percent_decode(raw)).ok()
}

/// One line (control characters and runs of whitespace become one space), at
/// most `max` characters, a cut marked with an ellipsis.
fn clip(s: &str, max: usize) -> String {
    let flat = s
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if flat.chars().count() <= max {
        return flat;
    }
    let mut cut: String = flat.chars().take(max.saturating_sub(1)).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    cut
}

fn tag_name(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | ':' | '_'))
        .take(PICK_MAX_TAG)
        .collect()
}

fn px(v: Option<f64>) -> f64 {
    v.filter(|x| x.is_finite()).map_or(0.0, |x| x.clamp(0.0, 1_000_000.0).round())
}

/// The page's address for the draft: http(s) only, without userinfo, query
/// or fragment.
fn page_url(url: &Url) -> String {
    if !matches!(url.scheme(), "http" | "https") {
        return String::new();
    }
    let mut u = url.clone();
    let _ = u.set_username("");
    let _ = u.set_password(None);
    u.set_query(None);
    u.set_fragment(None);
    clip(u.as_str(), PICK_MAX_URL)
}

fn clean_pick(raw: RawPick, url: &Url) -> PickedElement {
    let styles = PICK_STYLES
        .iter()
        .filter_map(|&name| {
            let value = clip(raw.styles.get(name)?.as_str()?, PICK_MAX_STYLE);
            (!value.is_empty()).then_some(PickStyle { name, value })
        })
        .collect();
    PickedElement {
        url: page_url(url),
        selector: clip(&raw.selector, PICK_MAX_SELECTOR),
        tag: tag_name(&raw.tag),
        text: clip(&raw.text, PICK_MAX_TEXT),
        html: clip(&raw.html, PICK_MAX_HTML),
        styles,
        width: px(raw.width),
        height: px(raw.height),
    }
}

/// `on_navigation`'s half (inside the engine's callback, on the main thread):
/// a message with this arming's token is taken, the arming with it; anything
/// else is dropped. The rest happens once the callback has returned.
fn take_pick(app: &tauri::AppHandle, label: &str, url: &Url) {
    let Some(msg) = read_pick(url) else { return };
    if !take_armed(&mut armed(), label, &msg.t) {
        return;
    }
    let (app, label) = (app.clone(), label.to_string());
    tauri::async_runtime::spawn(async move { deliver_pick(&app, &label, msg.el) });
}

fn deliver_pick(app: &tauri::AppHandle, label: &str, raw: Option<RawPick>) {
    let element = match raw {
        None => None,
        // where the pane really is: the engine's URL, not the page's word for it
        Some(raw) => match app.get_webview(label).and_then(|p| p.url().ok()) {
            Some(url) => Some(clean_pick(raw, &url)),
            None => return,
        },
    };
    let picked = element.is_some();
    let _ = app.emit_to("main", "browser-pick", BrowserPick { label: label.to_string(), element });
    // the click handed the pane the keyboard: give it back to the app, whose
    // composer now holds the element and is where the person types next
    if picked {
        if let Some(main) = app.get_webview("main") {
            let _ = main.set_focus();
        }
    }
}

/// Arms (`on`) or stops the element picker in a pane. Arming runs
/// pick-script.ts in the page with a fresh token and waits until the script
/// says it runs; a page that takes no script right now (its first page still
/// loading, a busy page) answers `pick:unavailable`, and a picker that got
/// through late is stopped again.
#[tauri::command(async)]
pub fn browser_pick(webview: Webview, label: String, on: bool) -> Result<(), String> {
    let p = pane(&webview, &label)?;
    if !on {
        disarm(&label);
        return p.eval(picker_call(None)).map_err(|e| e.to_string());
    }
    let token = uuid::Uuid::new_v4().simple().to_string();
    armed().insert(label.clone(), token.clone());
    let (tx, rx) = std::sync::mpsc::channel();
    // the answer is JSON: `"armed"` (the script returns nothing but a string,
    // which WKWebView must be able to serialise)
    let started = p
        .eval_with_callback(picker_call(Some(&token)), move |result| {
            let _ = tx.send(result);
        })
        .is_ok()
        && rx.recv_timeout(PICK_ARM_WAIT).is_ok_and(|r| r.trim() == "\"armed\"");
    if started {
        return Ok(());
    }
    {
        let mut a = armed();
        if a.get(&label) == Some(&token) {
            a.remove(&label);
        }
    }
    let _ = p.eval(picker_call(None));
    Err("pick:unavailable".into())
}

#[cfg(test)]
mod tests {
    use super::{deny_panes, is_app_origin, is_pane_label, label_seq, pane_permission, pane_scripts, popup_target, probe, web_url, PREFIX};
    use super::{app_scheme_filter, bootstrap_added, kept_only_own, APP_SCHEMES, NO_CAPTURE_SCRIPT, PICK_GUARD_JS, SETUP_FAILED};
    use super::{built_with_devtools, devtools_key_off, forget_devtools, remember_devtools};
    use super::{DEVTOOLS_FAILED, DEVTOOLS_OFF, DEVTOOLS_REOPEN, DEVTOOLS_SAFARI};
    use tauri::webview::{PermissionKind, PermissionResponse};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use tauri::Url;

    /// runs the script in node's vm against a stub of the DOM pieces it touches
    /// (skipped when node isn't installed)
    #[test]
    fn capture_script_denies_the_prototype_and_keeps_speech_assignable() {
        let driver = r#"
const vm = require('vm'), fs = require('fs');
const code = fs.readFileSync(process.argv[2], 'utf8');
const ctx = vm.createContext({ Promise, DOMException });
vm.runInContext(`
  window = globalThis;
  class MediaDevices { getUserMedia() { return Promise.resolve('real'); } getDisplayMedia() { return Promise.resolve('real'); } }
  class Navigator { webkitGetUserMedia() {} }
  var navigator = new Navigator(); navigator.mediaDevices = new MediaDevices();
`, ctx);
vm.runInContext(code, ctx);
vm.runInContext(`
  'use strict';
  var out = [];
  var viaProto = MediaDevices.prototype.getUserMedia.call(navigator.mediaDevices, {audio: true});
  var disp = MediaDevices.prototype.getDisplayMedia.call(navigator.mediaDevices, {});
  window.SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  var called = 'no';
  Navigator.prototype.webkitGetUserMedia.call(navigator, {}, function () {}, function () { called = 'denied'; });
  Promise.allSettled([viaProto, disp]).then(function (r) { globalThis.RESULT = r.map(function (x) { return x.status; }).join() + ':' + called; });
`, ctx);
setImmediate(() => { console.log(ctx.RESULT); });
"#;
        let script = super::NO_CAPTURE_SCRIPT;
        let dir = std::env::temp_dir().join(format!("renviel-capture-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("s.js"), script).unwrap();
        std::fs::write(dir.join("d.js"), driver).unwrap();
        let out = std::process::Command::new("node")
            .arg(dir.join("d.js"))
            .arg(dir.join("s.js"))
            .output();
        let _ = std::fs::remove_dir_all(&dir);
        let Ok(out) = out else { return };
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success(), "{} {}", text, String::from_utf8_lossy(&out.stderr));
        assert_eq!(text.trim(), "rejected,rejected:denied");
    }

    /// the key list and the read-back rule are the pure part of the native
    /// layer: a `WKWebViewConfiguration` can only be made on the main thread
    /// (WebKit traps anywhere else, a test thread included), so the real
    /// WebKit calls were exercised from a main-thread probe binary built
    /// around this module's text
    #[cfg(target_os = "macos")]
    #[test]
    fn the_native_layer_turns_capture_off_and_distrusts_a_kept_preference() {
        use super::native::{verdict, PRIVATE_PREFS_OFF};
        // Web Speech recognition isn't part of mediaDevices: a fresh frame's
        // `webkitSpeechRecognition` reached the capture delegate without its
        // own key off
        assert_eq!(PRIVATE_PREFS_OFF, ["mediaDevicesEnabled", "speechRecognitionEnabled"]);
        assert!(verdict("k", Some(false)).is_ok());
        // WebKit gave no answer for the key: the set raised nothing, accepted
        assert!(verdict("k", None).is_ok());
        assert!(verdict("mediaDevicesEnabled", Some(true)).unwrap_err().contains("mediaDevicesEnabled"));
    }

    /// The engine-level answer to a device request, on both systems: a
    /// handler that says no (wry's macOS default without one is Grant).
    #[test]
    fn a_pane_never_grants_the_camera_microphone_or_screen() {
        for kind in [PermissionKind::Microphone, PermissionKind::Camera, PermissionKind::DisplayCapture] {
            assert_eq!(pane_permission(kind), PermissionResponse::Deny);
        }
        for kind in [PermissionKind::Geolocation, PermissionKind::Notifications, PermissionKind::ClipboardRead] {
            assert_eq!(pane_permission(kind), PermissionResponse::Default);
        }
        let src = include_str!("browser.rs");
        let open = &src[src.find("pub fn browser_open(").unwrap()..src.find("/// The pane's own document-start scripts").unwrap()];
        assert!(open.contains(".on_permission_request(|_, kind| pane_permission(kind))"), "the pane builder must install the handler");
    }

    /// The pane's scripts are its own, and on macOS they are all it keeps:
    /// Tauri's bootstrap (the invoke key) is dropped right after wry built
    /// the view, in the same main-thread task. The WebKit
    /// side (removal before the first document, the app's schemes refused,
    /// the speech key) was run in a main-thread probe on macOS 26.6.2.
    #[test]
    fn a_pane_keeps_only_its_own_scripts_and_none_of_the_apps_protocols() {
        let scripts = pane_scripts();
        assert_eq!(scripts.len(), 4);
        assert_eq!((scripts[0].0.as_str(), scripts[0].1), (NO_CAPTURE_SCRIPT, false));
        assert_eq!((scripts[1].0.as_str(), scripts[1].1), (PICK_GUARD_JS, true));
        assert_eq!(scripts[2], (crate::agent_browser::console_init_script(), false), "every frame tells the top its sites");
        assert_eq!(scripts[3], (crate::agent_browser::touch_init_script(), true), "the person's own input, in the page");
        for (js, _) in &scripts {
            assert!(!js.contains("__TAURI"), "a pane script must not touch Tauri's globals");
        }
        let src = include_str!("browser.rs");
        let mac = &src[src.find("#[cfg(target_os = \"macos\")]\nfn add_pane(").expect("macOS add_pane")..];
        let mac = &mac[..mac.find("\n}\n").unwrap()];
        let (built, owned) = (mac.find(".add_child(").unwrap(), mac.find("native::own_scripts(&content, &scripts, &invoke_key)").expect("own_scripts"));
        assert!(built < owned, "the scripts are taken back after wry added them");
        assert!(mac.find("native::content(&config)").unwrap() < built, "the store is the configuration's");
        assert!(mac.contains("let _ = pane.close();"), "a pane that kept Tauri's scripts doesn't stay");
        #[cfg(target_os = "macos")]
        {
            assert_eq!(super::native::REFUSED_SCHEMES, APP_SCHEMES);
            assert!(src.contains("        refuse_app_schemes(mtm, &config)?;\n"));
        }
        for scheme in APP_SCHEMES {
            assert!(is_app_origin(&format!("{scheme}://localhost/x").parse().unwrap()), "{scheme}");
        }
    }

    /// macOS: the take-back counts only once Tauri's bootstrap (the script
    /// with the invoke key) is in the store, so a wry that added it later
    /// can't bring it back after the pane kept its own; afterwards the store
    /// holds exactly the pane's scripts.
    #[test]
    fn the_take_back_needs_tauris_bootstrap_first_and_leaves_no_key() {
        let key = "k3y.-:+=^!/*?&<>()[]{}@%$#";
        let boot = format!("const __TAURI_INVOKE_KEY__ = JSON.parse('\"{key}\"')");
        let scripts = pane_scripts();
        let own: Vec<String> = scripts.iter().map(|(js, _)| js.clone()).collect();
        // wry added something, but not the bootstrap yet: refused
        assert_eq!(bootstrap_added(&["window.ipc = {}".into()], key).unwrap_err(), SETUP_FAILED);
        assert!(bootstrap_added(&[], key).is_err());
        assert!(bootstrap_added(&["x".into(), boot.clone()], key).is_ok());
        assert!(bootstrap_added(std::slice::from_ref(&boot), "").is_err(), "no key, nothing proven");
        assert!(kept_only_own(&own, &scripts, key).is_ok());
        let mut extra = own.clone();
        extra.push(boot.clone());
        assert!(kept_only_own(&extra, &scripts, key).is_err(), "the bootstrap came back");
        assert!(kept_only_own(&own[..2], &scripts, key).is_err());
        let mut swapped = own.clone();
        swapped.swap(1, 2);
        assert!(kept_only_own(&swapped, &scripts, key).is_err());
        let src = include_str!("browser.rs");
        let body = &src[src.find("pub(super) fn own_scripts(").unwrap()..];
        let body = &body[..body.find("\n    }\n").unwrap()];
        let (first, removed, last) = (
            body.find("super::bootstrap_added(&sources(content), invoke_key)?").expect("checked first"),
            body.find("content.removeAllUserScripts()").unwrap(),
            body.find("super::kept_only_own(&sources(content), scripts, invoke_key)").expect("checked after"),
        );
        assert!(first < removed && removed < last);
        assert!(src.contains("let invoke_key = window.app_handle().invoke_key().to_string();"));
    }

    /// Windows: the pane loses wry's `WebResourceRequested` filter for each of
    /// the app's protocols in the task that built it, so Tauri's `asset`
    /// handler (CORS for the pane's origin) never answers a page.
    /// Only the source can be checked here (WebView2 runs on
    /// Windows only).
    #[test]
    fn on_windows_the_pane_loses_the_app_protocol_filters() {
        assert_eq!(app_scheme_filter("asset"), "http://asset.*");
        for scheme in APP_SCHEMES {
            assert_eq!(app_scheme_filter(scheme), format!("http://{scheme}.*"));
        }
        let src = include_str!("browser.rs");
        let win = &src[src.find("#[cfg(not(target_os = \"macos\"))]\nfn add_pane(").expect("Windows add_pane")..];
        let win = &win[..win.find("\n}\n").unwrap()];
        assert!(win.contains(".use_https_scheme(false)"), "the filters removed are the http ones");
        let (built, refused) = (
            win.find(".add_child(").unwrap(),
            win.find("webview2::refuse_app_schemes(pw)").expect("filters removed"),
        );
        assert!(built < refused);
        assert!(win.contains(".run_on_main_thread("), "built and stripped in one main-thread task");
        assert!(win.contains("done_rx.try_recv()"), "a with_webview that didn't run inline refuses the pane");
        assert!(win.contains("let _ = pane.close();"));
        let module = &src[src.find("#[cfg(target_os = \"windows\")]\nmod webview2 {").expect("webview2 module")..];
        let module = &module[..module.find("\n}\n").unwrap()];
        assert!(module.contains("for scheme in super::APP_SCHEMES"));
        assert!(module.contains("RemoveWebResourceRequestedFilterWithRequestSourceKinds("));
        assert!(module.contains("COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL"), "removed as wry added it");
        assert!(module.contains("core.RemoveWebResourceRequestedFilter(&filter, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)"));
        assert!(module.contains(".map_err(|_| refused(scheme))?;"), "a filter that stays refuses the pane");
    }

    #[test]
    fn labels_are_numbered_browser_panes_only() {
        assert_eq!(label_seq("browser-1727000000000"), Some(1_727_000_000_000));
        assert_eq!(label_seq("browser-"), None);
        assert_eq!(label_seq("browser-x"), None);
        assert_eq!(label_seq("main"), None);
        assert_eq!(label_seq("tray"), None);
    }

    #[test]
    fn a_pane_is_what_the_prefix_says_and_the_guards_share_it() {
        assert_eq!(PREFIX, "browser-");
        for pane in ["browser-1", "browser-1727000000000", "browser-", "browser-x"] {
            assert!(is_pane_label(pane), "{pane}");
        }
        for app_ui in [
            "main",
            "tray",
            "session-3f2b8c1e-9d4a-4f6b-8a7c-1e2d3c4b5a69",
            "",
            "Browser-1",
            "xbrowser-1",
            " browser-1",
            "browse-1",
        ] {
            assert!(!is_pane_label(app_ui), "{app_ui}");
        }
        // every label `label_seq` calls a pane is one the gate refuses too
        assert!(is_pane_label(&format!("{PREFIX}42")) && label_seq(&format!("{PREFIX}42")).is_some());
        // the navigation guard has no prefix of its own any more
        let guard = include_str!("nav_guard.rs");
        assert!(guard.contains("crate::browser::is_pane_label("));
        assert!(!guard.contains("\"browser-\""), "nav_guard.rs must use browser::PREFIX");
    }

    /// main() must hand the whole command list to the gate: a bare
    /// `.invoke_handler(tauri::generate_handler![...])` would give a pane the
    /// ~160 app commands whenever its origin is taken for a local one.
    #[test]
    fn main_registers_the_gated_handler() {
        let src = include_str!("main.rs");
        let main_fn = &src[src.find("\nfn main() {").expect("fn main")..];
        assert_eq!(main_fn.matches(".invoke_handler(").count(), 1, "one handler");
        assert!(
            main_fn.contains(".invoke_handler(browser::deny_panes(tauri::generate_handler!["),
            "the command list must go through browser::deny_panes"
        );
        let list = &main_fn[main_fn.find("deny_panes(tauri::generate_handler![").unwrap()..];
        assert!(list.contains("        ]))\n        .build(tauri::generate_context!())"), "the gate wraps the whole list");
    }

    /// Plugin commands (dialog, notification, updater, process, zoom, drag,
    /// events) are gated by capabilities, which match a webview by its own
    /// label or by its WINDOW's label (tauri 2.11.6 `RuntimeAuthority::
    /// resolve_access`: `webviews.any(matches(webview)) || windows.any(
    /// matches(window))`). The pane's window is `main`, so only a `webviews`
    /// match keeps it out. Nothing but the main webview may be named there.
    #[test]
    fn the_main_capability_does_not_reach_the_pane() {
        let cap: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        assert_eq!(cap["identifier"], "default");
        assert_eq!(cap["webviews"], serde_json::json!(["main"]));
        assert!(cap.get("windows").is_none(), "windows: [\"main\"] would cover the pane");
        for pattern in cap["webviews"].as_array().unwrap() {
            let pattern = pattern.as_str().unwrap();
            assert!(!is_pane_label(pattern) && !pattern.contains('*'), "{pattern}");
        }
        // the other capabilities name windows of their own, never the main one
        for (name, raw) in [
            ("tray", include_str!("../capabilities/tray.json")),
            ("session-window", include_str!("../capabilities/session-window.json")),
            ("visual-window", include_str!("../capabilities/visual-window.json")),
        ] {
            let c: serde_json::Value = serde_json::from_str(raw).unwrap();
            for w in c["windows"].as_array().unwrap() {
                let w = w.as_str().unwrap();
                assert!(w != "main" && w != "*", "{name}: {w} would reach the main window's webviews");
            }
        }
        // The tray popover hears events, nothing more
        // (core:default carried emit too)
        let tray: serde_json::Value = serde_json::from_str(include_str!("../capabilities/tray.json")).unwrap();
        assert_eq!(tray["permissions"], serde_json::json!(["core:event:allow-listen", "core:event:allow-unlisten"]));
    }

    /// Settings → the in-app browser's developer tools reach the `browser-*`
    /// panes and nothing else: Tauri's `devtools` feature (every webview of a
    /// release build inspectable, the main one too) stays off, wry's own
    /// switch is off on the pane, and the engine calls are made in this file,
    /// on a pane, only with the setting on.
    #[test]
    fn developer_tools_reach_the_panes_only() {
        let cargo = include_str!("../Cargo.toml");
        for line in cargo.lines().filter(|l| l.trim_start().starts_with("tauri =")) {
            assert!(!line.contains("\"devtools\""), "Tauri's devtools feature opens the main webview too: {line}");
        }
        let conf = include_str!("../tauri.conf.json");
        assert!(!conf.contains("devtools"), "no window of the app is made inspectable in its config");
        assert!(!crate::model::Settings::default().browser_devtools, "off by default");
        let model = include_str!("model.rs");
        assert!(model.contains("    #[serde(default)]\n    pub browser_devtools: bool,"), "an old settings file reads as off");

        // the engine calls, spelled so this test doesn't match itself
        let calls = [
            ["setInspect", "able"].concat(),
            ["developerExtras", "Enabled"].concat(),
            ["SetAreDevTools", "Enabled"].concat(),
            ["OpenDevTools", "Window"].concat(),
            [".open_", "devtools("].concat(),
            [".devtools(", "true)"].concat(),
        ];
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_none_or(|e| e != "rs") || path.ends_with("browser.rs") {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for call in &calls {
                assert!(!text.contains(call.as_str()), "{} calls {call}: the inspector is the panes' only", path.display());
            }
        }
        let src = include_str!("browser.rs");
        let src = &src[..src.find("#[cfg(test)]\nmod tests {").unwrap()];
        assert!(!src.contains(&calls[4]) && !src.contains(&calls[5]), "wry's own path stays unused");

        // read at creation from the stored settings; wry's switch off
        let open = &src[src.find("pub fn browser_open(").unwrap()..src.find("/// The pane's own document-start scripts").unwrap()];
        assert!(open.contains("st.settings.browser_devtools,"));
        assert!(open.contains(".devtools(false)"));
        assert!(open.contains("add_pane(&window, builder, rect.rect(), &store, &scripts, devtools).inspect_err("));

        // macOS: the key on the pane's own configuration, then the view
        // inspectable once it kept only its own scripts; nothing without the setting
        let mac = &src[src.find("#[cfg(target_os = \"macos\")]\nfn add_pane(").unwrap()..];
        let mac = &mac[..mac.find("\n}\n").unwrap()];
        let (owned, gate, made) = (
            mac.find("native::own_scripts(&content, &scripts, &invoke_key)").unwrap(),
            mac.find("if devtools {").expect("only with the setting"),
            mac.find("native::inspectable(view)").unwrap(),
        );
        assert!(owned < gate && gate < made, "inspectable after the take-back, inside the gate");
        assert!(mac.contains("native::configuration(&store, devtools)"));
        let config = &src[src.find("pub(super) fn configuration(").unwrap()..];
        let config = &config[..config.find("\n    }\n").unwrap()];
        let (off, gate, extras) = (
            config.find("configure(mtm, &PRIVATE_PREFS_OFF)?").unwrap(),
            config.find("if devtools {").expect("only with the setting"),
            config.find("developer_extras(&config)").unwrap(),
        );
        assert!(off < gate && gate < extras, "the capture keys stay off; the inspector only on request");
        assert!(!config[extras..].contains('?'), "a refused key costs the inspector, never the pane's other layers");

        // Windows: allowed in the task that built the pane, before the
        // filters go, and only with the setting
        let win = &src[src.find("#[cfg(not(target_os = \"macos\"))]\nfn add_pane(").unwrap()..];
        let win = &win[..win.find("\n}\n").unwrap()];
        let (gate, allow, refused) = (
            win.find("if devtools {").expect("only with the setting"),
            win.find("webview2::allow_devtools(&pw)").unwrap(),
            win.find("webview2::refuse_app_schemes(pw)").unwrap(),
        );
        assert!(gate < allow && allow < refused);

        // the command: a pane of the main window only, while the setting is on
        let cmd = &src[src.find("pub fn browser_devtools(").unwrap()..];
        let cmd = &cmd[..cmd.find("\n}\n").unwrap()];
        let (checked, setting, engine) = (
            cmd.find("let p = pane(&webview, &label)?;").expect("the pane gate first"),
            cmd.find("settings.browser_devtools").unwrap(),
            cmd.find("p.with_webview(").unwrap(),
        );
        assert!(checked < setting && setting < engine);
        assert!(pane_label_refused("main") && pane_label_refused("tray") && !pane_label_refused("browser-3"));
        let main_rs = include_str!("main.rs");
        let main_fn = &main_rs[main_rs.find("\nfn main() {").unwrap()..];
        assert!(main_fn.contains("browser::browser_devtools,"));
    }

    /// A label `pane` turns down before looking for a webview.
    fn pane_label_refused(label: &str) -> bool {
        label_seq(label).is_none()
    }

    /// A pane whose engine has the key off reopens only when it was made
    /// before the setting: one made with it (the engine refused the key)
    /// says it failed, never reloads the page on each click.
    #[test]
    fn developer_tools_key_off_reopens_only_panes_made_without_it() {
        assert_eq!(devtools_key_off(false), DEVTOOLS_REOPEN);
        assert_eq!(devtools_key_off(true), DEVTOOLS_FAILED);
        let label = "browser-990001";
        assert!(!built_with_devtools(label), "never opened: made without");
        remember_devtools(label, true);
        assert!(built_with_devtools(label));
        remember_devtools(label, false);
        assert!(!built_with_devtools(label), "the same label made again without the setting");
        remember_devtools(label, true);
        forget_devtools(label);
        assert!(!built_with_devtools(label), "closed");

        let src = include_str!("browser.rs");
        let src = &src[..src.find("#[cfg(test)]\nmod tests {").unwrap()];
        // both engines answer a key that is off through it, nothing else reopens
        assert!(!src.contains(&["Err(super::DEVTOOLS_", "REOPEN"].concat()));
        assert_eq!(src.matches("super::devtools_key_off(built_with)").count(), 2, "macOS and Windows");
        // remembered before the pane exists, forgotten when it fails or closes
        let open = &src[src.find("pub fn browser_open(").unwrap()..src.find("/// The pane's own document-start scripts").unwrap()];
        let (remember, add) = (open.find("remember_devtools(&label, devtools);").unwrap(), open.find("add_pane(").unwrap());
        assert!(remember < add && open[add..].contains(".inspect_err(|_| forget_devtools(&label))?;"));
        let sweep = &open[open.find("for old in window.webviews()").unwrap()..];
        assert!(sweep[..sweep.find("old.close()").unwrap()].contains("forget_devtools(old.label());"));
        let close = &src[src.find("pub fn browser_close(").unwrap()..];
        assert!(close[..close.find("\n}\n").unwrap()].contains("forget_devtools(&label);"));
        let cmd = &src[src.find("pub fn browser_devtools(").unwrap()..];
        assert!(cmd[..cmd.find("\n}\n").unwrap()].contains("show_devtools(pw, built_with)"));
    }

    /// The refusals the toolbar reads (lib/browser-devtools.ts).
    #[test]
    fn developer_tools_refusals_are_codes() {
        let codes = [DEVTOOLS_OFF, DEVTOOLS_REOPEN, DEVTOOLS_SAFARI, DEVTOOLS_FAILED];
        assert_eq!(codes, ["browser-devtools:off", "browser-devtools:reopen", "browser-devtools:safari", "browser-devtools:failed"]);
        let ts = include_str!("../../src/lib/browser-devtools.ts");
        for code in codes {
            assert!(ts.contains(&format!("\"{}\"", code.trim_start_matches("browser-devtools:"))), "{code}");
        }
    }

    #[tauri::command]
    fn gate_probe() -> &'static str {
        "ran"
    }

    /// The gate on a real (mock-runtime) app with the pane's real topology:
    /// the pane is a child webview of the `main` window, so it shares the
    /// window's label. Both callers present the app's own origin, the case
    /// Tauri would let through.
    #[test]
    fn a_pane_webview_cannot_run_an_app_command() {
        use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY};
        use tauri::webview::{InvokeRequest, WebviewBuilder};
        use tauri::{
            ipc::{CallbackFn, InvokeBody, InvokeError, InvokeResponse, InvokeResponseBody},
            LogicalPosition, LogicalSize, WebviewUrl, WebviewWindowBuilder,
        };

        let app = mock_builder()
            .invoke_handler(deny_panes(tauri::generate_handler![gate_probe]))
            .build(mock_context(noop_assets()))
            .unwrap();
        let main = WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let pane = main
            .as_ref()
            .window()
            .add_child(
                WebviewBuilder::new("browser-1", WebviewUrl::App("index.html".into())),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(100.0, 100.0),
            )
            .unwrap();
        assert_eq!(pane.window().label(), "main", "the pane shares the main window's label");
        assert_eq!(pane.label(), "browser-1");

        // `tauri::test::get_ipc_response` takes a window; a child webview is a bare `Webview`
        let ipc = |wv: &tauri::Webview<MockRuntime>, req: InvokeRequest| -> Result<InvokeResponseBody, serde_json::Value> {
            let (tx, rx) = std::sync::mpsc::sync_channel(1);
            wv.clone().on_message(
                req,
                Box::new(move |_wv, _cmd, response, _cb, _err| {
                    tx.send(response).unwrap();
                }),
            );
            match rx.recv().expect("the invoke was never answered") {
                InvokeResponse::Ok(b) => Ok(b),
                InvokeResponse::Err(InvokeError(v)) => Err(v),
            }
        };
        let call = |cmd: &str| InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }.parse().unwrap(),
            body: InvokeBody::default(),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        };

        // the main webview still reaches the command
        let ok = ipc(main.as_ref(), call("gate_probe")).expect("main runs the command");
        assert_eq!(ok.deserialize::<String>().unwrap(), "ran");
        // the pane gets a plain error, and an unknown command is no different
        for cmd in ["gate_probe", "not_a_command"] {
            let err = ipc(&pane, call(cmd)).expect_err("the pane is refused");
            assert_eq!(err, serde_json::json!("app commands are not available to the in-app browser"));
        }
    }

    #[test]
    fn only_web_pages_open() {
        assert!(web_url("https://example.com/a?b=1").is_ok());
        assert!(web_url(" http://localhost:3000 ").is_ok());
        for bad in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "tauri://localhost/index.html",
            "http://tauri.localhost/",
            "https://ipc.localhost/cmd",
            "http://asset.localhost./x",
            // an agent's visual
            "http://rvvisual.localhost/s1/v1",
            "rvvisual://localhost/s1/v1",
            "mailto:a@b.c",
            "data:text/html,hi",
            "not a url",
        ] {
            assert!(web_url(bad).is_err(), "{bad} must be refused");
        }
    }

    /// macOS 13's NSURL refuses these characters bare, and wry unwraps the
    /// result (an abort): they reach the engine encoded, everything else as it was.
    #[test]
    fn characters_old_nsurl_refuses_are_encoded_and_nothing_else_changes() {
        let s = |raw: &str| web_url(raw).unwrap().to_string();
        assert_eq!(s("https://a.test/p|q?x=[1]&y={2}#f^g"), "https://a.test/p%7Cq?x=%5B1%5D&y=%7B2%7D#f%5Eg");
        assert_eq!(s("https://a.test/a[0]/b{c}?q=a|b"), "https://a.test/a%5B0%5D/b%7Bc%7D?q=a%7Cb");
        assert_eq!(s("https://a.test/?q=`x`&r=a\\b#`"), "https://a.test/?q=%60x%60&r=a%5Cb#%60");
        // already encoded, ordinary and IPv6 URLs are left alone (and it is idempotent)
        for same in [
            "https://example.com/a%20b?q=1&r=%7C#top",
            "http://localhost:3000/path?x=1",
            "https://[::1]:8080/x?y=2",
            "https://example.com/",
        ] {
            assert_eq!(s(same), same);
        }
        let once = s("https://a.test/p|q?x=[1]");
        assert_eq!(s(&once), once);
        // no bare character is left for NSURL to refuse
        let out = s("https://a.test/|[]{}^`?|[]{}^`#|[]{}^`");
        assert!(!out.contains(['|', '[', ']', '{', '}', '^', '`']), "{out}");
        // a popup's target takes the same road
        let p = popup_target(&Url::parse("https://a.test/x?y=[1]").unwrap()).unwrap();
        assert_eq!(p.as_str(), "https://a.test/x?y=%5B1%5D");
    }

    #[test]
    fn the_pane_refuses_every_download_and_leaves_the_destination_alone() {
        use super::pane_download;
        use tauri::webview::DownloadEvent;
        let mut dest = std::path::PathBuf::from("/Users/x/Downloads/report.pdf");
        let before = dest.clone();
        let asked = DownloadEvent::Requested { url: Url::parse("https://example.com/report.pdf").unwrap(), destination: &mut dest };
        assert!(!pane_download(&asked));
        drop(asked);
        assert_eq!(dest, before);
    }

    #[test]
    fn a_blocked_download_names_the_host_and_file_never_a_path() {
        use super::blocked_download;
        let b = blocked_download(
            "browser-3",
            &Url::parse("https://files.example.com/a/b/My%20Report.pdf?token=secret#x").unwrap(),
        );
        assert_eq!((b.label.as_str(), b.host.as_str(), b.name.as_str()), ("browser-3", "files.example.com", "My Report.pdf"));
        let json = serde_json::to_string(&b).unwrap();
        assert!(!json.contains("secret") && !json.contains("/a/b"), "{json}");
        // no file segment, a control character, a very long name
        assert_eq!(blocked_download("browser-1", &Url::parse("https://x.test/").unwrap()).name, "");
        let odd = blocked_download("browser-1", &Url::parse("https://x.test/a%0A%00b%E2%82").unwrap());
        assert!(!odd.name.contains(['\n', '\0']), "{:?}", odd.name);
        let long = blocked_download("browser-1", &Url::parse(&format!("https://x.test/{}", "n".repeat(500))).unwrap());
        assert_eq!(long.name.chars().count(), 80);
    }

    #[test]
    fn a_pane_announces_a_blocked_download_once_per_gap() {
        use super::{notice_due, NOTICE_GAP};
        use std::time::Instant;
        let mut last = std::collections::HashMap::new();
        let t0 = Instant::now();
        assert!(notice_due(&mut last, "browser-1", t0));
        assert!(!notice_due(&mut last, "browser-1", t0 + NOTICE_GAP / 2));
        // another pane has its own gap
        assert!(notice_due(&mut last, "browser-2", t0 + NOTICE_GAP / 2));
        // the first pane may speak again after the gap, and old entries are gone
        assert!(notice_due(&mut last, "browser-1", t0 + NOTICE_GAP));
        assert!(last.len() <= 2);
    }

    #[test]
    fn navigation_never_reaches_app_protocols() {
        let u = |s: &str| Url::parse(s).unwrap();
        assert!(is_app_origin(&u("tauri://localhost/")));
        assert!(is_app_origin(&u("asset://localhost/x.png")));
        assert!(is_app_origin(&u("http://TAURI.localhost/")));
        assert!(is_app_origin(&u("file:///tmp/x.html")));
        // the user's own dev servers and ordinary in-page URLs stay allowed
        assert!(!is_app_origin(&u("http://localhost:5173/")));
        assert!(!is_app_origin(&u("http://app.localhost:3000/")));
        assert!(!is_app_origin(&u("about:blank")));
        assert!(!is_app_origin(&u("https://example.com/")));
    }

    #[test]
    fn popups_follow_web_links_only() {
        let u = |s: &str| Url::parse(s).unwrap();
        assert_eq!(
            popup_target(&u("https://docs.example.com/a#b")).map(|t| t.to_string()),
            Some("https://docs.example.com/a#b".to_string())
        );
        assert!(popup_target(&u("http://localhost:3000/x")).is_some());
        // `window.open()` + document.write, app origins and local files stay put
        for bad in [
            "about:blank",
            "tauri://localhost/index.html",
            "http://tauri.localhost/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "mailto:a@b.c",
        ] {
            assert!(popup_target(&u(bad)).is_none(), "{bad} must not load in the pane");
        }
    }

    /// what the picker's `encodeURIComponent` makes of a message
    fn pick_url(json: &str) -> Url {
        let enc: String = json
            .bytes()
            .map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") })
            .collect();
        Url::parse(&format!("https://pick.renviel.invalid/#{enc}")).unwrap()
    }

    #[test]
    fn the_picker_scripts_come_from_pick_script_ts() {
        use super::{picker_call, PICK_GUARD_JS, PICK_HOST, PICK_JS, PICK_STYLES};
        assert!(PICK_JS.starts_with("function (token) {"), "{}", &PICK_JS[..40]);
        assert!(PICK_JS.trim_end().ends_with('}'));
        assert!(PICK_GUARD_JS.starts_with("(function () {") && PICK_GUARD_JS.trim_end().ends_with("})();"));
        for js in [PICK_JS, PICK_GUARD_JS] {
            assert!(!js.contains("renviel-pick>*/") && !js.contains("/*<renviel-pick"), "a marker leaked into the script");
            assert!(!js.contains('`'), "a String.raw template can't hold a backtick");
        }
        // the script, its guard and this module agree on the channel
        assert!(PICK_JS.contains(&format!("\"https://{PICK_HOST}/#\"")));
        assert!(PICK_GUARD_JS.contains(&format!("\"https://{PICK_HOST}/\"")));
        assert!(PICK_JS.contains("window.__renvielPickGo") && PICK_GUARD_JS.contains("\"__renvielPickGo\""));
        // and on the computed styles a pick reports
        for name in &PICK_STYLES[..8] {
            assert!(PICK_JS.contains(&format!("\"{name}\"")), "{name}");
        }
        assert!(PICK_JS.contains("out.margin = ") && PICK_JS.contains("out.padding = "));
        // the token goes in as one JSON string; null only stops a picker
        let call = picker_call(Some("ab\"c"));
        assert!(call.starts_with("(function (token) {"));
        assert!(call.ends_with(r#"})("ab\"c")"#), "{}", &call[call.len() - 20..]);
        assert!(picker_call(None).ends_with("})(null)"));
    }

    #[test]
    fn the_pick_command_is_registered() {
        let src = include_str!("main.rs");
        let main_fn = &src[src.find("\nfn main() {").expect("fn main")..];
        assert!(main_fn.contains("            browser::browser_pick,\n"));
    }

    #[test]
    fn a_pick_is_read_from_its_own_host_and_shape_only() {
        use super::{is_pick_url, read_pick, PICK_MAX_MESSAGE};
        let u = |s: &str| Url::parse(s).unwrap();
        let msg = r##"{"t":"tok","el":{"selector":"#buy","tag":"button","text":"Start","html":"<button id=\"buy\">Start</button>","styles":{"display":"block"},"width":12.4,"height":3}}"##;
        let m = read_pick(&pick_url(msg)).expect("a pick");
        assert_eq!(m.t, "tok");
        let el = m.el.expect("an element");
        assert_eq!((el.selector.as_str(), el.tag.as_str(), el.html.as_str()), ("#buy", "button", "<button id=\"buy\">Start</button>"));
        assert_eq!((el.width, el.height), (Some(12.4), Some(3.0)));
        // Esc: a token and no element
        let c = read_pick(&pick_url(r#"{"t":"tok","cancel":true}"#)).expect("a cancel");
        assert!(c.t == "tok" && c.el.is_none());
        // encodeURIComponent leaves ' ( ) ! * bare, and an engine may re-encode more
        let bare = read_pick(&u("https://pick.renviel.invalid/#%7B%22t%22%3A%22tok%22%2C%22el%22%3A%7B%22text%22%3A%22it's%20(ok)!%22%7D%7D")).unwrap();
        assert_eq!(bare.el.unwrap().text, "it's (ok)!");
        // anything else on that host is cancelled and never read
        for bad in [
            "http://pick.renviel.invalid/#%7B%22t%22%3A%22tok%22%7D",
            "https://pick.renviel.invalid/x#%7B%22t%22%3A%22tok%22%7D",
            "https://pick.renviel.invalid/?q=1#%7B%22t%22%3A%22tok%22%7D",
            "https://pick.renviel.invalid/",
            "https://pick.renviel.invalid/#",
            "https://pick.renviel.invalid/#not%20json",
            "https://pick.renviel.invalid/#%7B%22el%22%3Anull%7D",
            "https://pick.renviel.invalid/#%7B%22t%22%3A%22tok%22%2C%22el%22%3A%7B%22width%22%3A%22wide%22%7D%7D",
        ] {
            assert!(is_pick_url(&u(bad)), "{bad} is on the pick host");
            assert!(read_pick(&u(bad)).is_none(), "{bad} must not be read");
        }
        let huge = format!("https://pick.renviel.invalid/#{}", "a".repeat(PICK_MAX_MESSAGE + 1));
        assert!(read_pick(&u(&huge)).is_none());
        // other hosts are ordinary navigations
        assert!(is_pick_url(&u("https://PICK.renviel.invalid./#x")));
        for other in ["https://pick.renviel.invalid.example.com/#x", "https://renviel.invalid/#x", "https://example.com/#x", "about:blank"] {
            assert!(!is_pick_url(&u(other)), "{other}");
            assert!(read_pick(&u(other)).is_none(), "{other}");
        }
    }

    #[test]
    fn one_pick_per_arming_and_only_with_its_token() {
        use super::take_armed;
        let mut armed = std::collections::HashMap::from([("browser-1".to_string(), "tok".to_string())]);
        assert!(!take_armed(&mut armed, "browser-1", "guess"), "a wrong token");
        assert!(!take_armed(&mut armed, "browser-2", "tok"), "another pane");
        assert!(armed.contains_key("browser-1"), "a wrong guess doesn't disarm");
        assert!(take_armed(&mut armed, "browser-1", "tok"));
        assert!(!take_armed(&mut armed, "browser-1", "tok"), "the arming went with the first pick");
        armed.insert("browser-3".into(), String::new());
        assert!(!take_armed(&mut armed, "browser-3", ""), "an empty token never matches");
    }

    #[test]
    fn a_pick_is_capped_one_line_and_names_only_known_styles() {
        use super::{clean_pick, page_url, RawPick, PICK_MAX_HTML, PICK_MAX_SELECTOR, PICK_MAX_TEXT};
        let mut styles = serde_json::Map::new();
        // the page's order and extra names don't matter; empty and non-text values go
        for (k, v) in [
            ("padding", serde_json::json!("8px\n16px")),
            ("evil", serde_json::json!("x")),
            ("display", serde_json::json!("block")),
            ("color", serde_json::json!("")),
            ("width", serde_json::json!(12)),
            ("font-size", serde_json::json!("x".repeat(500))),
        ] {
            styles.insert(k.into(), v);
        }
        let raw = RawPick {
            selector: format!("main >\n{}", "a".repeat(900)),
            tag: "button<script>".into(),
            text: "  Start\n\tfree  trial ".into(),
            html: format!("<div>\n{}</div>", "x".repeat(5000)),
            styles,
            width: Some(-5.0),
            height: Some(1e12),
        };
        let url = Url::parse("https://user:pw@example.com:8443/a/b?token=x#frag").unwrap();
        let el = clean_pick(raw, &url);
        assert_eq!(el.url, "https://example.com:8443/a/b");
        assert_eq!(el.selector.chars().count(), PICK_MAX_SELECTOR);
        assert!(el.selector.starts_with("main > aaa") && el.selector.ends_with('…'));
        assert_eq!(el.tag, "buttonscript");
        assert_eq!(el.text, "Start free trial");
        assert_eq!(el.html.chars().count(), PICK_MAX_HTML);
        assert!(el.html.starts_with("<div> xxx") && !el.html.contains('\n'));
        let names: Vec<_> = el.styles.iter().map(|s| s.name).collect();
        assert_eq!(names, ["display", "font-size", "padding"]);
        assert_eq!(el.styles[2].value, "8px 16px");
        assert_eq!(el.styles[1].value.chars().count(), 120);
        assert_eq!((el.width, el.height), (0.0, 1_000_000.0));
        let empty = clean_pick(RawPick::default(), &url);
        assert!(empty.text.is_empty() && empty.styles.is_empty() && empty.text.chars().count() <= PICK_MAX_TEXT);
        // only a web page's address is passed on
        for (raw, want) in [
            ("http://localhost:5173/", "http://localhost:5173/"),
            ("https://example.com/p?q=1", "https://example.com/p"),
            ("data:text/html,hi", ""),
            ("about:blank", ""),
        ] {
            assert_eq!(page_url(&Url::parse(raw).unwrap()), want, "{raw}");
        }
    }

    #[test]
    fn the_main_window_gets_the_element_or_a_cancel() {
        use super::{BrowserPick, PickStyle, PickedElement};
        let pick = BrowserPick {
            label: "browser-1".into(),
            element: Some(PickedElement {
                url: "https://example.com/".into(),
                selector: "#buy".into(),
                tag: "button".into(),
                text: "Start".into(),
                html: "<button>Start</button>".into(),
                styles: vec![PickStyle { name: "display", value: "block".into() }],
                width: 120.0,
                height: 36.0,
            }),
        };
        let json = serde_json::to_value(&pick).unwrap();
        assert_eq!(json["element"]["styles"], serde_json::json!([{ "name": "display", "value": "block" }]));
        assert_eq!(json["element"]["width"], 120.0);
        let cancel = serde_json::to_value(BrowserPick { label: "browser-1".into(), element: None }).unwrap();
        assert_eq!(cancel, serde_json::json!({ "label": "browser-1", "element": null }));
    }

    #[test]
    fn probe_reports_unreachable_servers() {
        // bind then drop: the port is closed, the connection is refused
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        assert!(probe(&format!("http://127.0.0.1:{port}/")).is_err());
    }

    #[test]
    fn probe_accepts_any_http_answer() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut buf = [0u8; 1024];
            let _ = s.read(&mut buf);
            // an error status is still a server the page can show
            let _ = s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        });
        assert!(probe(&format!("http://127.0.0.1:{port}/missing")).is_ok());
        server.join().unwrap();
    }
}

/// Waits (on a blocking thread) for a main-thread task that answers once.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn on_main<F>(app: &tauri::AppHandle, task: F) -> Result<(), String>
where
    F: FnOnce(Box<dyn Fn(Result<(), String>)>) + Send + 'static,
{
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    app.run_on_main_thread(move || {
        let tx = std::sync::Mutex::new(Some(tx));
        task(Box::new(move |r| {
            if let Some(tx) = tx.lock().unwrap().take() {
                let _ = tx.send(r);
            }
        }));
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(std::time::Duration::from_secs(15)).map_err(|_| "the browser data didn't answer".to_string())?
}

/// Removes a folder a WebView2 that just closed may still hold for a moment.
#[cfg(not(target_os = "macos"))]
fn remove_dir_soon(dir: &std::path::Path) -> Result<(), String> {
    for _ in 0..20 {
        match std::fs::remove_dir_all(dir) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(250)),
        }
    }
    Err("the browser data is still in use: close the browser panel and try again".into())
}

/// A new named profile; the list as it is now.
#[tauri::command(async)]
pub fn browser_profile_add(
    webview: Webview,
    name: String,
    app: tauri::AppHandle,
    state: tauri::State<crate::AppState>,
) -> Result<crate::model::BrowserProfile, String> {
    from_main(&webview)?;
    crate::store::settings_open()?;
    let mut st = state.store.lock().unwrap();
    let p = crate::browser_profiles::add(&mut st.settings, &name)?;
    st.save_settings()?;
    drop(st);
    let _ = app.emit("settings-changed", ());
    Ok(p)
}

/// Clears a profile's cookies and site data. The panes using it are closed
/// by the webview first (WebView2 holds its folder).
#[tauri::command(async)]
pub fn browser_profile_clear(
    webview: Webview,
    profile: String,
    session_id: Option<String>,
    app: tauri::AppHandle,
    state: tauri::State<crate::AppState>,
) -> Result<(), String> {
    from_main(&webview)?;
    let store = {
        let st = state.store.lock().unwrap();
        crate::browser_profiles::resolve(Some(&profile), session_id.as_deref(), &st.settings)?
    };
    #[cfg(target_os = "macos")]
    {
        on_main(&app, move |done| native::clear(&store, done))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = &app;
        remove_dir_soon(&crate::browser_profiles::data_dir(&store))
    }
}

/// Deletes a named profile and its data.
#[tauri::command(async)]
pub fn browser_profile_remove(
    webview: Webview,
    id: String,
    app: tauri::AppHandle,
    state: tauri::State<crate::AppState>,
) -> Result<(), String> {
    from_main(&webview)?;
    crate::store::settings_open()?;
    let bytes = {
        let mut st = state.store.lock().unwrap();
        let bytes = crate::browser_profiles::resolve(Some(&id), None, &st.settings).ok().and_then(|s| match s {
            crate::browser_profiles::Store::Named(b) => Some(b),
            _ => None,
        });
        let bytes = bytes.ok_or("browser-profile:unknown")?;
        st.settings.browser_profiles.retain(|p| p.id != id);
        st.save_settings()?;
        bytes
    };
    let _ = app.emit("settings-changed", ());
    #[cfg(target_os = "macos")]
    {
        on_main(&app, move |done| native::remove(bytes, done))
    }
    #[cfg(not(target_os = "macos"))]
    {
        remove_dir_soon(&crate::browser_profiles::data_dir(&crate::browser_profiles::Store::Named(bytes)))
    }
}
