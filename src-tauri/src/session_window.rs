//! A session in a window of its own (a second screen: the agent on one, the
//! editor and the app on the other).
//!
//! The window is a second page of the same frontend, labelled
//! `session-<session id>`; `main.tsx` renders `SessionWindow` for that label
//! (never `App`: the main window is the one host of everything that sends or
//! notifies by itself, see SessionWindow.tsx). What lives here:
//!
//! - `open_session_window`: the session must exist, an open window is shown
//!   instead of a second one, the main window's own look on macOS (overlay
//!   title bar, the lights where the main window's are), a default size and a
//!   cascade from the main window's corner. Only the main window and session
//!   windows may open one (the commands have no ACL of their own: build.rs has
//!   no app manifest, so they check the caller, like browser.rs).
//! - What closes a window: `delete_session` / `clear_all_sessions` call
//!   `close_for` / `close_all`. The close button just closes it (the main
//!   window only hides itself, see `hide_main_window`; the app's "last window"
//!   is the main window, so a session window never ends the app) and a turn
//!   in it never stops with it: runs belong to the backend, not to a webview.
//! - Two events for the windows: `session-windows` (the full list of session
//!   ids with a window, on every open / close; the sidebar marks them) and
//!   `session-saved` (a session was written to disk, sent only while a window
//!   exists: whichever window did not make the change re-reads the session).
//! - `turn_snapshot`: whether a session's turn runs and which approval cards
//!   wait, as a plain answer. `resync_turns` answers a restarted window with
//!   an event to EVERY window (the main window would toast the same cards
//!   again), so a session window asks this instead.
//!
//! The capability for these windows is capabilities/session-window.json.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::model::StreamEvent;
use crate::AppState;

/// Every session window is labelled `session-<session id>` (labels allow
/// `a-zA-Z0-9-/:_`; session ids are uuids). Not `browser-` (the in-app
/// browser's panes, which the navigation guard lets roam), not `main`, not
/// `tray`.
pub const PREFIX: &str = "session-";

/// Session ids are file names and window labels: plain ones only (the rule of
/// `store::is_plain_id`, which names the session's file), and short.
const MAX_ID_LEN: usize = 100;

/// A window is a whole webview (a few hundred MB): more than this is a mistake.
const MAX_WINDOWS: usize = 8;

/// Logical size a window opens at, and the smallest it can be resized to.
const WIDTH: f64 = 920.0;
const HEIGHT: f64 = 760.0;
const MIN_WIDTH: f64 = 520.0;
const MIN_HEIGHT: f64 = 420.0;
/// How far (logical px) each further window moves from the main window's corner.
const CASCADE_STEP: f64 = 36.0;

pub fn plain_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_ID_LEN && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The label of the window for `session_id` (None: the id can't be one).
pub fn label_for(session_id: &str) -> Option<String> {
    plain_id(session_id).then(|| format!("{PREFIX}{session_id}"))
}

/// The session a window label names (None: not a session window).
pub fn id_of(label: &str) -> Option<&str> {
    label.strip_prefix(PREFIX).filter(|id| plain_id(id))
}

/// A visual in a window of its own: `visual-<session>:<id>`
/// (`:` is a label character no plain id has). It shows the card alone, so
/// it stays beside the chat while the chat moves on.
pub const VISUAL_PREFIX: &str = "visual-";

pub fn visual_label(session_id: &str, id: &str) -> Option<String> {
    (plain_id(session_id) && plain_id(id)).then(|| format!("{VISUAL_PREFIX}{session_id}:{id}"))
}

/// The session and visual a window label names (None: not a visual window).
pub fn visual_of(label: &str) -> Option<(&str, &str)> {
    let (s, id) = label.strip_prefix(VISUAL_PREFIX)?.split_once(':')?;
    (plain_id(s) && plain_id(id)).then_some((s, id))
}

/// Who may open a session window: the main window and the session windows.
/// Never the tray popover, never a browser pane.
pub fn may_open(caller_label: &str) -> bool {
    caller_label == "main" || id_of(caller_label).is_some()
}

/// The OS title of the window: the session's, trimmed, then the product.
pub fn title_for(session_title: &str) -> String {
    let t: String = session_title.trim().chars().filter(|c| !c.is_control()).take(80).collect();
    let t = t.trim();
    if t.is_empty() {
        "Renviel".to_string()
    } else {
        format!("{t} · Renviel")
    }
}

/// A rectangle in physical px.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Where the nth session window's top-left goes: down and right of the main
/// window's corner by one step per window already open (wrapping after eight
/// so a long run of windows doesn't walk off), kept on the monitor.
pub fn cascade(main: Rect, monitor: Rect, size: (f64, f64), step: f64, open: usize) -> (f64, f64) {
    let k = (open % MAX_WINDOWS) as f64 + 1.0;
    let max_x = (monitor.x + monitor.w - size.0).max(monitor.x);
    let max_y = (monitor.y + monitor.h - size.1).max(monitor.y);
    ((main.x + step * k).clamp(monitor.x, max_x), (main.y + step * k).clamp(monitor.y, max_y))
}

/// Session ids that have a window now, sorted. `except` = a window being
/// destroyed (its event can arrive before the manager forgot it).
fn open_ids(app: &AppHandle, except: Option<&str>) -> Vec<String> {
    let mut ids: Vec<String> = app
        .windows()
        .keys()
        .filter(|l| Some(l.as_str()) != except)
        .filter_map(|l| id_of(l).map(str::to_string))
        .collect();
    ids.sort();
    ids
}

/// Tells every window which sessions have a window (the sidebar's marks).
fn announce(app: &AppHandle, except: Option<&str>) {
    let _ = app.emit("session-windows", open_ids(app, except));
}

static APP: OnceLock<AppHandle> = OnceLock::new();

/// The main window shows a second session beside the first (components/SplitPane.tsx):
/// that pane is a session window's host inside the main window, so it needs
/// `session-saved` like a window of its own does.
static SPLIT_PANE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub fn set_split_pane(open: bool) {
    SPLIT_PANE.store(open, std::sync::atomic::Ordering::SeqCst);
}

/// Called once from `setup`: `saved` needs the app from places that have none
/// (the store).
pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

/// A session was written to disk (`Store::save_session`). While a session
/// window exists every window may hold an older copy, so they are told; with
/// none open nothing is sent at all (the common case costs nothing).
pub fn saved(session_id: &str) {
    let Some(app) = APP.get() else { return };
    if open_ids(app, None).is_empty() && !SPLIT_PANE.load(std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let _ = app.emit("session-saved", session_id);
}

/// The session's window goes with the session (delete). Nothing happens when
/// it has none.
pub fn close_for(app: &AppHandle, session_id: &str) {
    if let Some(w) = label_for(session_id).and_then(|l| app.get_window(&l)) {
        let _ = w.destroy();
    }
    // and its visuals' windows
    for (label, w) in app.windows() {
        if visual_of(&label).is_some_and(|(s, _)| s == session_id) {
            let _ = w.destroy();
        }
    }
}

/// "Delete all": every session window goes.
pub fn close_all(app: &AppHandle) {
    for (label, w) in app.windows() {
        if id_of(&label).is_some() || visual_of(&label).is_some() {
            let _ = w.destroy();
        }
    }
}

/// Is a session window the one the person is in? (The phone push and the
/// OS notifications treat that like the main window being in front.)
pub fn any_focused(app: &AppHandle) -> bool {
    app.windows().iter().any(|(label, w)| id_of(label).is_some() && w.is_focused().unwrap_or(false))
}

#[tauri::command]
pub fn session_window_focused(app: AppHandle) -> bool {
    any_focused(&app)
}

/// The session ids that have a window (a window that (re)starts asks once; the
/// `session-windows` event keeps it current).
#[tauri::command]
pub fn session_windows(app: AppHandle) -> Vec<String> {
    open_ids(&app, None)
}

/// A session's turn as the backend sees it now.
#[derive(Serialize)]
pub struct TurnSnapshot {
    /// a turn (or a check) of this session is in flight
    pub running: bool,
    /// the approval cards it waits on, oldest first
    pub approvals: Vec<StreamEvent>,
}

/// `running` = the runs of the backend; second opinions (`<id>::second`) are
/// not turns of the session. Cards are only asked for a running session.
pub fn snapshot_of(
    running: &HashMap<String, crate::RunEntry>,
    session_id: &str,
    cards: impl Fn(&str) -> Vec<StreamEvent>,
) -> TurnSnapshot {
    let on = running.get(session_id).is_some_and(|e| e.is_turn(session_id));
    TurnSnapshot { running: on, approvals: if on { cards(session_id) } else { Vec::new() } }
}

/// What a session window needs to know about its session's turn when it
/// opens, and again from time to time: a plain answer, not an event (see the
/// module docs). It can arrive after a later `done`; the window only applies
/// it when no event came in meanwhile, and asks again.
#[tauri::command]
pub fn turn_snapshot(session_id: String, state: State<AppState>) -> TurnSnapshot {
    let running = state.running.lock().unwrap();
    snapshot_of(&running, &session_id, crate::waiting_cards)
}

fn show(w: &tauri::Window) {
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
}

/// Opens the session's window, or brings the one it has to the front.
#[tauri::command(async)]
pub fn open_session_window(
    window: tauri::Window,
    app: AppHandle,
    state: State<AppState>,
    session_id: String,
) -> Result<(), String> {
    if !may_open(window.label()) {
        return Err("session windows open from the main window".into());
    }
    let label = label_for(&session_id).ok_or("this session can't have a window of its own")?;
    let title = state
        .store
        .lock()
        .unwrap()
        .sessions
        .get(&session_id)
        .map(|s| s.title.clone())
        .ok_or("session not found")?;
    if let Some(w) = app.get_window(&label) {
        show(&w);
        return Ok(());
    }
    let open = open_ids(&app, None).len();
    if open >= MAX_WINDOWS {
        return Err(format!("{MAX_WINDOWS} session windows are open already; close one first"));
    }
    let w = match build(&app, &label, &title) {
        Ok(w) => w,
        Err(e) => {
            // two clicks in a row: the other one made it
            return match app.get_window(&label) {
                Some(w) => {
                    show(&w);
                    Ok(())
                }
                None => Err(e),
            };
        }
    };
    place(&app, &w, open);
    show_when_painted(&w);
    announce(&app, None);
    Ok(())
}

/// Opens a visual's window, or brings the one it has to the front.
#[tauri::command(async)]
pub fn open_visual_window(window: tauri::Window, app: AppHandle, state: State<AppState>, session_id: String, id: String) -> Result<(), String> {
    if !may_open(window.label()) {
        return Err("visual windows open from the app's windows".into());
    }
    let label = visual_label(&session_id, &id).ok_or("visual:missing")?;
    if !state.store.lock().unwrap().sessions.contains_key(&session_id) {
        return Err("session not found".into());
    }
    let title = crate::visuals::title_of(&session_id, &id).ok_or("visual:missing")?;
    if let Some(w) = app.get_window(&label) {
        show(&w);
        return Ok(());
    }
    let open = app.windows().keys().filter(|l| visual_of(l).is_some()).count();
    if open >= MAX_WINDOWS {
        return Err(format!("{MAX_WINDOWS} visual windows are open already; close one first"));
    }
    let size = (VISUAL_WIDTH, VISUAL_HEIGHT);
    let w = match build_sized(&app, &label, &title, size) {
        Ok(w) => w,
        Err(e) => {
            return match app.get_window(&label) {
                Some(w) => {
                    show(&w);
                    Ok(())
                }
                None => Err(e),
            };
        }
    };
    place_sized(&app, &w, open, size);
    show_when_painted(&w);
    Ok(())
}

/// Text a visual's window puts in the message box (rv.send, Ask to fix): its
/// session's draft lives in the main window, which gets it as
/// `visual-draft`. Only from that visual's own window; nothing is sent.
#[tauri::command]
pub fn visual_to_draft(window: tauri::Window, app: AppHandle, session_id: String, text: String) -> Result<(), String> {
    match visual_of(window.label()) {
        Some((s, _)) if s == session_id => {}
        _ => return Err("only a visual's own window".into()),
    }
    let text: String = text.chars().take(4000).collect();
    app.emit_to("main", "visual-draft", serde_json::json!({"session": session_id, "text": text})).map_err(|e| e.to_string())
}

/// The page's colour (styles.css --background: the windows' roots are
/// `bg-background`) for the saved theme.
fn page_color(app: &AppHandle) -> tauri::window::Color {
    page_color_for(app, &crate::saved_theme(app))
}

fn page_color_for(app: &AppHandle, theme: &str) -> tauri::window::Color {
    if crate::theme_is_dark(app, theme) {
        tauri::window::Color(16, 16, 17, 255)
    } else {
        tauri::window::Color(255, 255, 255, 255)
    }
}

/// Every open session and visual window takes the page colour for `theme`
/// (a theme switch in Settings, or the OS's under "system").
pub fn repaint(app: &AppHandle, theme: &str) {
    let c = page_color_for(app, theme);
    for (label, w) in app.webview_windows() {
        if id_of(&label).is_some() || visual_of(&label).is_some() {
            let _ = w.set_background_color(Some(c));
            #[cfg(target_os = "windows")]
            if let Ok(h) = w.hwnd() {
                crate::title_bar_theme(h.0 as _, crate::theme_is_dark(app, theme));
            }
        }
    }
}

/// A new window comes up when its page has loaded (`on_page_load` in
/// `build_sized`); a click must still open something if that never comes.
fn show_when_painted(w: &tauri::WebviewWindow) {
    let w = w.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1500));
        if !w.is_visible().unwrap_or(true) {
            let _ = w.show();
            let _ = w.set_focus();
        }
    });
}

/// A visual's window: about the chat column's width
const VISUAL_WIDTH: f64 = 760.0;
const VISUAL_HEIGHT: f64 = 600.0;

fn build(app: &AppHandle, label: &str, session_title: &str) -> Result<tauri::WebviewWindow, String> {
    build_sized(app, label, session_title, (WIDTH, HEIGHT))
}

fn build_sized(app: &AppHandle, label: &str, session_title: &str, size: (f64, f64)) -> Result<tauri::WebviewWindow, String> {
    let builder = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("index.html".into()))
        .title(title_for(session_title))
        .inner_size(size.0, size.1)
        .min_inner_size(MIN_WIDTH.min(size.0), MIN_HEIGHT.min(size.1))
        .resizable(true)
        // no Ctrl+R, F5 or Ctrl+P of the web view's own (Windows)
        .browser_accelerator_keys(false)
        .visible(false)
        // shown once its page has loaded (`show_when_painted`), in the page's
        // own colour meanwhile: never the webview's white, never a bare frame
        .background_color(page_color(app))
        .on_page_load(|w, p| {
            if matches!(p.event(), tauri::webview::PageLoadEvent::Finished) && !w.is_visible().unwrap_or(true) {
                let _ = w.show();
                let _ = w.set_focus();
            }
        });
    // macOS: the main window's look (tauri.conf.json): the content runs under
    // the title bar and the lights sit where the main window's do, so the
    // frontend's top bar (--topbar-h, centred on the lights) fits unchanged.
    // Windows keeps its native title bar, like the main window.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(20.0, 26.0));
    let w = builder.build().map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    if let Ok(h) = w.hwnd() {
        crate::title_bar_theme(h.0 as _, crate::theme_is_dark(app, &crate::saved_theme(app)));
    }
    // an open / a close changes the sidebar's marks. `Destroyed` can come before
    // the manager has dropped the window: the list leaves it out itself.
    let (app, label) = (app.clone(), label.to_string());
    w.on_window_event(move |e| {
        if matches!(e, tauri::WindowEvent::Destroyed) {
            announce(&app, Some(&label));
        }
    });
    Ok(w)
}

/// Down and right of the main window's corner, on the monitor it is on.
/// Without a main window or a monitor the OS picks the place.
fn place(app: &AppHandle, w: &tauri::WebviewWindow, open: usize) {
    place_sized(app, w, open, (WIDTH, HEIGHT));
}

fn place_sized(app: &AppHandle, w: &tauri::WebviewWindow, open: usize, logical: (f64, f64)) {
    let Some(main) = crate::main_window(app) else { return };
    let (Ok(pos), Ok(size)) = (main.outer_position(), main.outer_size()) else { return };
    let (px, py) = (f64::from(pos.x), f64::from(pos.y));
    let monitor = app.monitor_from_point(px + 1.0, py + 1.0).ok().flatten().or_else(|| app.primary_monitor().ok().flatten());
    let Some(m) = monitor else { return };
    let scale = w.scale_factor().unwrap_or(1.0);
    let main_rect = Rect { x: px, y: py, w: f64::from(size.width), h: f64::from(size.height) };
    let mon = Rect {
        x: f64::from(m.position().x),
        y: f64::from(m.position().y),
        w: f64::from(m.size().width),
        h: f64::from(m.size().height),
    };
    // a small screen: no bigger than the monitor
    let size = ((logical.0 * scale).min(mon.w), (logical.1 * scale).min(mon.h));
    let _ = w.set_size(tauri::PhysicalSize::new(size.0.round() as u32, size.1.round() as u32));
    let (x, y) = cascade(main_rect, mon, size, CASCADE_STEP * scale, open);
    let _ = w.set_position(tauri::PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RunEntry;

    /// A visual's window names its session and visual, and nothing else
    #[test]
    fn a_visual_window_label_names_its_visual() {
        let (s, id) = ("3f2b8c1e-9d4a-4f6b-8a7c-1e2d3c4b5a69", "a1b2c3d4e5f60718");
        let label = visual_label(s, id).unwrap();
        assert_eq!(label, format!("visual-{s}:{id}"));
        assert_eq!(visual_of(&label), Some((s, id)));
        assert_eq!(id_of(&label), None, "not a session window");
        assert!(!crate::browser::is_pane_label(&label));
        for bad in ["visual-x", "visual-a:b:c", "visual-../x:y", "visual-:y", "session-a:b"] {
            assert_eq!(visual_of(bad), None, "{bad}");
        }
        assert_eq!(visual_label("a:b", id), None);
        // only the app's windows open one
        assert!(may_open("main") && may_open(&label_for(s).unwrap()));
        assert!(!may_open(&label) && !may_open("tray") && !may_open("browser-1"));
        let cap: serde_json::Value = serde_json::from_str(include_str!("../capabilities/visual-window.json")).unwrap();
        assert_eq!(cap["windows"], serde_json::json!(["visual-*"]));
    }

    #[test]
    fn a_label_names_one_session_and_back() {
        let id = "3f2b8c1e-9d4a-4f6b-8a7c-1e2d3c4b5a69";
        assert_eq!(label_for(id).as_deref(), Some("session-3f2b8c1e-9d4a-4f6b-8a7c-1e2d3c4b5a69"));
        assert_eq!(id_of(&label_for(id).unwrap()), Some(id));
        // every character is one Tauri allows in a label
        assert!(label_for(id).unwrap().chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        assert_eq!(id_of("session-s1"), Some("s1"));
    }

    #[test]
    fn an_id_that_is_not_plain_gets_no_window() {
        for bad in ["", " ", "a b", "../x", "a/b", "a\\b", "a:b", "é", "a\n", "x.json", &"a".repeat(MAX_ID_LEN + 1)] {
            assert_eq!(label_for(bad), None, "{bad:?}");
        }
        assert!(label_for(&"a".repeat(MAX_ID_LEN)).is_some());
        // and a label that isn't ours names nothing
        for not_ours in ["main", "tray", "browser-1727000000000", "session-", "session-a b", "session", "sessions-x", "Session-x"] {
            assert_eq!(id_of(not_ours), None, "{not_ours:?}");
        }
    }

    /// the same rule that makes a session's file name safe (store.rs), kept in step
    #[test]
    fn it_is_the_stores_plain_id_rule() {
        for id in ["abc", "a-b_c", "0", "3f2b8c1e-9d4a-4f6b-8a7c-1e2d3c4b5a69", "..", "a.b", "", "a/b", "a b", "é"] {
            assert_eq!(plain_id(id), id.len() <= MAX_ID_LEN && crate::store::is_plain_id(id), "{id:?}");
        }
    }

    #[test]
    fn the_prefix_is_nobody_elses() {
        // the navigation guard lets `browser-*` webviews roam: a session window must not be one
        assert!(!PREFIX.starts_with("browser-"));
        assert_ne!(PREFIX, "main");
        assert!(!"main".starts_with(PREFIX) && !"tray".starts_with(PREFIX));
        assert!(PREFIX.chars().all(|c| c.is_ascii_lowercase() || c == '-'));
    }

    #[test]
    fn only_the_main_window_and_session_windows_open_one() {
        assert!(may_open("main"));
        assert!(may_open("session-s1"));
        for no in ["tray", "browser-1", "session-", "session-a b", "", "MAIN", "main2"] {
            assert!(!may_open(no), "{no:?}");
        }
    }

    #[test]
    fn the_os_title_is_the_sessions_and_never_empty() {
        assert_eq!(title_for("Refactor auth"), "Refactor auth · Renviel");
        assert_eq!(title_for("  padded \n title "), "padded  title · Renviel");
        assert_eq!(title_for(""), "Renviel");
        assert_eq!(title_for(" \t\n"), "Renviel");
        assert_eq!(title_for(&"x".repeat(200)), format!("{} · Renviel", "x".repeat(80)));
    }

    #[test]
    fn windows_cascade_from_the_main_window_and_stay_on_the_monitor() {
        let mon = Rect { x: 0.0, y: 0.0, w: 2560.0, h: 1440.0 };
        let main = Rect { x: 100.0, y: 80.0, w: 1600.0, h: 1000.0 };
        let size = (1840.0, 1520.0);
        let small = (900.0, 700.0);
        // one step per window already open
        assert_eq!(cascade(main, mon, small, 36.0, 0), (136.0, 116.0));
        assert_eq!(cascade(main, mon, small, 36.0, 1), (172.0, 152.0));
        // after eight it starts over instead of walking off
        assert_eq!(cascade(main, mon, small, 36.0, 8), cascade(main, mon, small, 36.0, 0));
        // a window as big as the monitor sits in its corner
        assert_eq!(cascade(main, mon, (2560.0, 1440.0), 36.0, 3), (0.0, 0.0));
        // the main window sits low on the right: the new one is pulled back inside
        let low = Rect { x: 2400.0, y: 1300.0, w: 800.0, h: 600.0 };
        assert_eq!(cascade(low, mon, size, 36.0, 2), (720.0, 0.0));
        // a second monitor to the left (negative origin) is respected
        let left = Rect { x: -1920.0, y: 0.0, w: 1920.0, h: 1080.0 };
        let on_left = Rect { x: -1800.0, y: 40.0, w: 1200.0, h: 800.0 };
        let (x, y) = cascade(on_left, left, small, 36.0, 0);
        assert!((-1920.0..=-1920.0 + 1920.0 - small.0).contains(&x), "{x}");
        assert!((0.0..=1080.0 - small.1).contains(&y), "{y}");
    }

    fn running_with(ids: &[&str]) -> HashMap<String, RunEntry> {
        ids.iter().map(|id| (id.to_string(), RunEntry::start("p"))).collect()
    }

    fn card(id: &str) -> StreamEvent {
        StreamEvent::Approval {
            id: id.into(),
            kind: "command".into(),
            title: "npm test".into(),
            body: None,
            cwd: None,
            reason: None,
        }
    }

    #[test]
    fn a_snapshot_says_whether_the_turn_runs_and_what_it_waits_on() {
        let running = running_with(&["s1", "s2"]);
        let cards = |sid: &str| if sid == "s1" { vec![card("1"), card("2")] } else { Vec::new() };
        let s1 = snapshot_of(&running, "s1", cards);
        assert!(s1.running);
        assert_eq!(s1.approvals.len(), 2);
        let s2 = snapshot_of(&running, "s2", cards);
        assert!(s2.running && s2.approvals.is_empty());
        // a session that isn't running has no cards, even if some were left over
        let idle = snapshot_of(&running, "s3", |_| vec![card("9")]);
        assert!(!idle.running && idle.approvals.is_empty());
    }

    #[test]
    fn a_second_opinion_is_not_a_turn_of_the_session() {
        let running = running_with(&["s1::second"]);
        assert!(!snapshot_of(&running, "s1", |_| Vec::new()).running);
        // and the key itself is no session
        assert!(!snapshot_of(&running, "s1::second", |_| Vec::new()).running);
    }

    #[test]
    fn the_snapshot_reaches_the_window_as_json_it_reads() {
        let running = running_with(&["s1"]);
        let v = serde_json::to_value(snapshot_of(&running, "s1", |_| vec![card("7")])).unwrap();
        assert_eq!(v["running"], true);
        assert_eq!(v["approvals"][0]["type"], "approval");
        assert_eq!(v["approvals"][0]["id"], "7");
    }

    /// The window's capability: events, dragging the title bar, its own title
    /// and zoom, the three dialogs the composer uses. Nothing that creates a
    /// window or a webview, notifies, updates, quits or emits.
    #[test]
    fn the_capability_is_the_least_that_works() {
        let cap: serde_json::Value = serde_json::from_str(include_str!("../capabilities/session-window.json")).unwrap();
        assert_eq!(cap["identifier"], "session-window");
        assert_eq!(cap["windows"], serde_json::json!(["session-*"]), "only session windows (and a glob of ours)");
        let perms: Vec<&str> = cap["permissions"].as_array().unwrap().iter().map(|p| p.as_str().unwrap()).collect();
        let mut sorted = perms.clone();
        sorted.sort_unstable();
        assert_eq!(
            sorted,
            [
                "core:event:allow-listen",
                "core:event:allow-unlisten",
                "core:webview:allow-set-webview-zoom",
                "core:window:allow-internal-toggle-maximize",
                "core:window:allow-set-title",
                "core:window:allow-start-dragging",
                "dialog:allow-ask",
                "dialog:allow-open",
                "dialog:allow-save",
            ]
        );
        for p in &perms {
            for banned in ["create", "emit", "notification", "updater", "process", "global-shortcut", "deep-link", ":default", "close", "destroy"] {
                assert!(!p.contains(banned), "{p} contains {banned}");
            }
        }
        // the main window's and the tray's capabilities don't reach session windows, and vice versa
        let main: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        // the main capability names the main WEBVIEW: a `windows: ["main"]` match
        // would also cover the in-app browser's pane, a child webview of that window
        assert_eq!(main["webviews"], serde_json::json!(["main"]));
        assert!(main.get("windows").is_none(), "no window match: the pane shares the main window");
        let tray: serde_json::Value = serde_json::from_str(include_str!("../capabilities/tray.json")).unwrap();
        assert_eq!(tray["windows"], serde_json::json!(["tray"]));
    }

    /// Closing a session window must be a plain close: main.rs hides only the
    /// main window (a session window that hid itself would pile up unseen and
    /// keep its webview).
    #[test]
    fn only_the_main_window_is_hidden_instead_of_closed() {
        let src = include_str!("main.rs");
        let at = src.find("tauri::WindowEvent::CloseRequested").expect("the close handler");
        let handler = &src[at..at + 600];
        assert!(handler.contains("window.label() == \"main\""), "{handler}");
        assert!(!handler.contains("session"), "the close handler must not know session windows");
    }

    /// A deleted session takes its window with it, whichever way it is deleted.
    #[test]
    fn deleting_sessions_closes_their_windows() {
        let src = include_str!("main.rs");
        let body = |name: &str| {
            let at = src.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("{name}"));
            let rest = &src[at..];
            rest[..rest.find("\n}\n").unwrap()].to_string()
        };
        assert!(body("delete_session").contains("session_window::close_for(&app, &id)"));
        assert!(body("clear_all_sessions").contains("session_window::close_all(&app)"));
    }

    /// The store tells the windows what it wrote.
    #[test]
    fn the_store_announces_what_it_saves() {
        let src = include_str!("store.rs");
        let at = src.find("pub fn save_session").expect("save_session");
        assert!(src[at..at + 400].contains("session_window::saved(&session.id)"));
    }

    /// Only the one hook point makes session windows: the invoke handler lists the
    /// commands, nothing else in the backend builds a `session-` label.
    #[test]
    fn the_commands_are_registered() {
        let src = include_str!("main.rs");
        for c in ["session_window::open_session_window", "session_window::session_windows", "session_window::turn_snapshot", "session_window::session_window_focused"] {
            assert!(src.contains(c), "{c}");
        }
    }
}
