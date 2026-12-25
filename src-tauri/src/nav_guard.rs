//! Keeps the app's own webviews on the app.
//!
//! Chat's click handler stops agent links from navigating the webview, but
//! macOS WKWebView's native context menu ("Open Link") navigates the webview
//! itself without any click event — the remote page then replaced the whole
//! Renviel UI in a chrome-less, trusted-looking window. Every navigation of
//! an app-UI webview (main window, tray popover, session windows) that leaves the app's own
//! origin is cancelled here; an http(s)/mailto target goes to the OS handler
//! instead, since the user asked to open that link — except an agent's
//! visual's own address (`opens_outside`).

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime, Url};

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("nav-guard")
        .on_navigation(|webview, url| {
            // BrowserView.tsx labels its child webviews `browser-<ts>` — the
            // in-app browser must navigate freely
            if crate::browser::is_pane_label(webview.label()) {
                return true;
            }
            // the frontend is served from devUrl only in dev builds
            let dev_url = if tauri::is_dev() {
                webview.config().build.dev_url.clone()
            } else {
                None
            };
            if is_app_url(url, dev_url.as_ref()) {
                return true;
            }
            if opens_outside(url) {
                let _ = crate::open_in_browser(url.as_str());
            }
            false
        })
        .build()
}

/// Does a cancelled navigation go to the OS handler? An http(s) or mailto
/// link the person opened does (the native "Open Link" menu). An address of
/// the agent's visual never does: on macOS WKWebView also asks this guard
/// about the chat's sandboxed visual frame navigating itself, with no frame
/// or gesture to tell it apart, and of the web the app's `frame-src` lets
/// that frame reach only `http://rvvisual.localhost` (a WKWebView probe saw
/// `https:` and `mailto:` refused before the guard, that one passed). A
/// visual's script could otherwise open the person's browser at
/// `http://rvvisual.localhost/?<its data>` with no click, again and again,
/// past VisualCard's ask for links it sends by itself.
fn opens_outside(url: &Url) -> bool {
    match url.scheme() {
        "http" | "https" => !url.host_str().is_some_and(is_visual_host),
        "mailto" => true,
        _ => false,
    }
}

/// The visual's address on Windows (`http://rvvisual.localhost/…`), which
/// exists only inside the app's webviews.
fn is_visual_host(host: &str) -> bool {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    let name = format!("{}.localhost", crate::visuals::SCHEME);
    h == name || h.ends_with(&format!(".{name}"))
}

/// The frontend's own origin: `tauri://localhost` (macOS),
/// `http(s)://tauri.localhost` (Windows, and never with a port: Tauri's own
/// check of a Windows page compares scheme and host only, so a document that
/// anything listening on `http://tauri.localhost:<port>` served would count as
/// the app and reach its commands), devUrl under `tauri dev`.
pub fn is_app_url(url: &Url, dev_url: Option<&Url>) -> bool {
    is_app_url_on(url, dev_url, cfg!(target_os = "windows"))
}

/// `is_app_url` for a platform given by `windows`, so both can be tested.
///
/// An agent's visual (visuals.rs) loads in the chat's sandboxed frame. On
/// macOS WKWebView asks this guard about every frame's navigation, so its
/// `rvvisual://localhost` must pass here; on Windows WebView2 asks only for
/// the top-level document (`NavigationStarting`; frames are
/// `FrameNavigationStarting`, which wry doesn't hook), so its
/// `http://rvvisual.localhost` is NOT the app there: a link to it would have
/// replaced the main webview's page with the agent's document, which Tauri
/// counts as local and hands the IPC key.
fn is_app_url_on(url: &Url, dev_url: Option<&Url>, windows: bool) -> bool {
    let plain = url.port().is_none() && url.username().is_empty() && url.password().is_none();
    match url.scheme() {
        // an empty document carries no remote content
        "about" => url.as_str() == "about:blank",
        // a file the app itself made viewable (FileViewer's PDF frame: a
        // `blob:` URL of the app's own origin). WKWebView asks about frames
        // too, and without this the PDF frame was cancelled on macOS (not
        // seen in the real window; read from wry). Such a document never
        // calls a command (`may_invoke` wants the frontend itself).
        "blob" => Url::parse(url.path()).is_ok_and(|inner| is_app_frontend_on(&inner, dev_url, windows)),
        // an agent's visual in the chat's sandboxed frame: an opaque origin
        // under its own no-network policy (macOS only, see above)
        s if s == crate::visuals::SCHEME => !windows && plain && url.host_str() == Some("localhost"),
        _ => is_app_frontend_on(url, dev_url, windows),
    }
}

/// The app's own frontend, the only document that may call app commands:
/// `tauri://localhost` (macOS), `http(s)://tauri.localhost` without a port
/// (Windows), the devUrl's origin under `tauri dev`. Not `about:blank`, not
/// an agent's visual.
pub fn is_app_frontend_on(url: &Url, dev_url: Option<&Url>, windows: bool) -> bool {
    let plain = url.port().is_none() && url.username().is_empty() && url.password().is_none();
    match url.scheme() {
        "tauri" => plain && url.host_str() == Some("localhost"),
        "http" | "https" => {
            (windows && plain && url.host_str() == Some("tauri.localhost")) || dev_url.is_some_and(|d| d.origin() == url.origin())
        }
        _ => false,
    }
}

/// May the webview with this label, showing `url`, call an app command? Only
/// an app-UI webview (never a `browser-*` pane) whose document is the app's
/// own frontend: a webview that was navigated to anything else (an agent's
/// visual, a page) is refused whatever origin Tauri takes it for.
pub fn may_invoke(label: &str, url: Option<&Url>, dev_url: Option<&Url>, windows: bool) -> bool {
    !crate::browser::is_pane_label(label) && url.is_some_and(|u| is_app_frontend_on(u, dev_url, windows))
}

#[cfg(test)]
mod tests {
    use super::{is_app_url, is_app_url_on};
    use tauri::Url;

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn app_origins_stay_in_the_webview() {
        // macOS: tauri://localhost
        assert!(is_app_url_on(&u("tauri://localhost/"), None, false));
        assert!(is_app_url_on(&u("tauri://localhost/index.html"), None, false));
        // Windows: http(s)://tauri.localhost
        assert!(is_app_url_on(&u("http://tauri.localhost/"), None, true));
        assert!(is_app_url_on(&u("https://tauri.localhost/index.html"), None, true));
        assert!(is_app_url_on(&u("https://tauri.localhost:443/index.html"), None, true), "443 is https' own port");
        // the one for the platform this runs on
        assert!(is_app_url(&u(if cfg!(windows) { "http://tauri.localhost/" } else { "tauri://localhost/" }), None));
        assert!(is_app_url(&u("about:blank"), None));
        let dev = u("http://localhost:1420");
        assert!(is_app_url(&u("http://localhost:1420/"), Some(&dev)));
        assert!(is_app_url(&u("http://localhost:1420/src/main.tsx?t=1"), Some(&dev)));
    }

    /// The http(s) form is the app only on Windows and never with a port or
    /// userinfo: elsewhere `tauri.localhost` is a loopback name any local
    /// listener can serve a page for.
    #[test]
    fn the_http_form_is_the_app_only_on_windows_and_only_without_a_port() {
        for windows in [false, true] {
            for s in [
                "http://tauri.localhost:8080/",
                "https://tauri.localhost:8443/index.html",
                "http://tauri.localhost:1/",
                "http://user@tauri.localhost/",
                "https://user:pw@tauri.localhost/",
                "tauri://localhost:1234/",
                "tauri://user@localhost/",
            ] {
                assert!(!is_app_url_on(&u(s), None, windows), "{s} (windows: {windows})");
            }
        }
        assert!(!is_app_url_on(&u("http://tauri.localhost/"), None, false));
        assert!(!is_app_url_on(&u("https://tauri.localhost/"), None, false));
    }

    /// A session window is an app-UI webview like the main one: its label must not be
    /// the in-app browser's, or the guard would let it navigate anywhere.
    #[test]
    fn session_windows_are_guarded_like_the_main_window() {
        let label = crate::session_window::label_for("3f2b8c1e-9d4a-4f6b-8a7c-1e2d3c4b5a69").unwrap();
        assert!(!crate::browser::is_pane_label(&label));
        for app_ui in ["main", "tray"] {
            assert!(!crate::browser::is_pane_label(app_ui));
        }
    }

    /// An agent's visual is never the app. On Windows
    /// its http form is no top-level navigation (frames don't reach the guard
    /// there); on macOS the frame's own scheme passes (WKWebView asks for
    /// frames too) but a webview showing it may call no command.
    #[test]
    fn an_agents_visual_is_never_the_app() {
        let win = u("http://rvvisual.localhost/s1/v1");
        let mac = u("rvvisual://localhost/s1/v1");
        assert!(!is_app_url_on(&win, None, true));
        assert!(!is_app_url_on(&mac, None, true));
        assert!(is_app_url_on(&mac, None, false), "macOS frames ask the guard too");
        for (url, windows) in [(&win, true), (&mac, false), (&u("about:blank"), false), (&u("about:blank"), true)] {
            assert!(!super::may_invoke("main", Some(url), None, windows), "{url}");
        }
        assert!(super::may_invoke("main", Some(&u("tauri://localhost/index.html")), None, false));
        assert!(super::may_invoke("main", Some(&u("http://tauri.localhost/")), None, true));
        assert!(super::may_invoke("session-x", Some(&u("https://tauri.localhost/?satellite=x")), None, true));
        let dev = u("http://localhost:1420");
        assert!(super::may_invoke("main", Some(&u("http://localhost:1420/")), Some(&dev), false));
        assert!(!super::may_invoke("browser-3", Some(&u("tauri://localhost/")), None, false), "a pane never");
        assert!(!super::may_invoke("main", None, None, false), "an unknown document never");
        assert!(!super::may_invoke("main", Some(&u("http://tauri.localhost:8080/")), None, true));
        assert!(!super::may_invoke("main", Some(&u("https://evil.example/")), None, true));
        // the app's own blob (the PDF frame) may load, never call a command
        let blob = u("blob:tauri://localhost/0b6f-11");
        assert!(is_app_url_on(&blob, None, false));
        assert!(!super::may_invoke("main", Some(&blob), None, false));
        assert!(!is_app_url_on(&u("blob:https://evil.example/0b6f-11"), None, false));
        assert!(!is_app_url_on(&u("blob:null/0b6f-11"), None, false));
    }

    /// What a visual's frame can navigate to past the app's
    /// `frame-src` never opens the person's browser; a link they open does.
    #[test]
    fn a_visual_never_opens_the_system_browser() {
        use super::opens_outside;
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let security = &conf["app"]["security"];
        for key in ["csp", "devCsp"] {
            let csp = security[key].as_str().unwrap();
            let frame_src = csp.split(';').map(str::trim).find_map(|d| d.strip_prefix("frame-src ")).expect(key);
            for source in frame_src.split_whitespace() {
                if source.starts_with("http://") || source.starts_with("https://") {
                    for path in ["/", "/?d=secret", "/s1/v1#x"] {
                        let url = u(&format!("{source}{path}"));
                        assert!(!opens_outside(&url), "{url} ({key})");
                    }
                }
            }
        }
        for s in ["http://RVVISUAL.localhost/?d=1", "https://rvvisual.localhost/", "http://a.rvvisual.localhost/", "rvvisual://localhost/s/v", "blob:null/1", "data:text/html,x"] {
            assert!(!opens_outside(&u(s)), "{s}");
        }
        for s in ["https://example.com/docs", "http://localhost:3000/", "mailto:a@b.c", "https://rvvisual.localhost.example.com/"] {
            assert!(opens_outside(&u(s)), "{s}");
        }
    }

    #[test]
    fn everything_else_leaves_the_webview() {
        let dev = u("http://localhost:1420");
        for s in [
            "https://evil.example/login",
            "http://localhost:1420/", // dev origin only counts in dev builds
            "https://tauri.localhost.evil.example/",
            "tauri://evil.example/",
            "data:text/html,<p>x</p>",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "about:srcdoc",
            "mailto:a@b.c",
        ] {
            assert!(!is_app_url(&u(s), None), "{s}");
        }
        assert!(!is_app_url(&u("http://localhost:1421/"), Some(&dev)));
        assert!(!is_app_url(&u("https://localhost:1420/"), Some(&dev)));
    }
}
