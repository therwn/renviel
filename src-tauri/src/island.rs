// The notch island (macOS and Windows; Settings → Notifications, on by
// default): a small always-on-top window at the top centre of the screen, over
// the MacBook notch (Dynamic-Island style; a small pill under the screen's top
// edge where there is none, and always on Windows), that shows the sessions
// worth following while Renviel isn't in front — running (grey), waiting for
// the person (orange), failed (red), the sidebar's attention states
// (src/lib/attention.ts).
//
// Who knows what:
//  - the main window decides the states (the attention layer lives in App) and
//    sends them here with `island_publish` — only the main webview may;
//  - this module keeps the latest list, shows the window while the setting is
//    on and the list holds something, hides it otherwise, and tells the
//    island's webview (label `island`, components/NotchIsland.tsx) through
//    `island-feed` / `island-expanded` events (`emit_to`, nothing else hears);
//  - the island reads `running_turns` itself for each turn's step and time.
//
// Hit-testing: the window is a fixed transparent rectangle the size of the
// expanded panel and IGNORES MOUSE EVENTS while collapsed, so it never takes
// a click from the menu bar. A thread reads the cursor (CoreGraphics, any
// thread) every 60 ms: on the pill → expanded (the window takes clicks), off
// the panel for two reads → collapsed again. Hovering works without the
// window being key or the app active. The window can never become key
// (`focusable(false)`) and a click on it doesn't activate Renviel
// (`prevent_activation`), so it never takes the keyboard from the app the
// person types in; only a row's click brings Renviel forward.
//
// Windows (`os` below): no notch and no menu bar, so the island is always the
// plain pill, 6 px under the primary monitor's top (under a taskbar docked at
// the top). Instead of ignoring the mouse while collapsed, the window is only
// as large as the pill (and room for its shadow) then, and grows to the panel
// while open: tao's click-through makes the window layered, which can't be
// trusted to keep painting a WebView2. `focusable(false)` gives it
// WS_EX_NOACTIVATE (a click doesn't make Renviel the foreground app), and
// WS_EX_TOOLWINDOW keeps it out of Alt+Tab. It hides while a full-screen
// program runs (a game, a video, a presentation: the shell's own "busy" state).
// the geometry and hover rules only run on macOS and Windows (and in the tests)
#![cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

use crate::model::Provider;

pub const LABEL: &str = "island";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum IslandState {
    Running,
    NeedsYou,
    Error,
}

/// One session the island lists (a sidebar row's attention, in short).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct IslandItem {
    pub session_id: String,
    pub title: String,
    /// the account's name, as the sidebar shows it
    #[serde(default)]
    pub label: String,
    pub provider: Provider,
    pub state: IslandState,
    /// lib/attention.ts `AttentionReason` (the line under the title says it)
    #[serde(default)]
    pub reason: Option<String>,
}

/// What the island offers while nothing runs (lib/island.ts `islandIdle`):
/// `setup` = no signed-in account yet, `start` = accounts but no session yet,
/// `idle` = in use, nothing running now.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum IdleKind {
    Setup,
    Start,
    Idle,
}

/// A signed-in account and its tightest limit window (a snapshot).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct IslandAccount {
    pub provider: Provider,
    #[serde(default)]
    pub label: String,
    /// used share, 0–100; None = no limit data
    #[serde(default)]
    pub used: Option<f64>,
    #[serde(default)]
    pub window_minutes: Option<u32>,
    #[serde(default)]
    pub resets_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct IslandRecent {
    pub session_id: String,
    pub title: String,
    #[serde(default)]
    pub label: String,
    pub provider: Provider,
    /// last activity, epoch ms
    #[serde(default)]
    pub at: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct IslandIdle {
    pub kind: IdleKind,
    #[serde(default)]
    pub accounts: Vec<IslandAccount>,
    #[serde(default)]
    pub recent: Vec<IslandRecent>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct IslandFeed {
    pub items: Vec<IslandItem>,
    /// what to offer while `items` is empty (None before the lists loaded)
    #[serde(default)]
    pub idle: Option<IslandIdle>,
}

impl IslandFeed {
    /// anything to show at all
    fn shows(&self) -> bool {
        !self.items.is_empty() || self.idle.is_some()
    }

    /// What the closed island is: `Busy` = sessions followed (the pill with its
    /// wings), `Setup` = a first launch announcing itself (the app's edge light
    /// running round the notch; shown on a screen without a notch too),
    /// `Quiet` = nothing to follow or announce (only the notch itself, nothing on
    /// a screen without one).
    pub fn mode(&self) -> PillMode {
        if !self.items.is_empty() {
            PillMode::Busy
        } else if self.idle.as_ref().is_some_and(|i| i.kind == IdleKind::Setup) {
            PillMode::Setup
        } else {
            PillMode::Quiet
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PillMode {
    Busy,
    Setup,
    Quiet,
}

/// Where the island sits. Cocoa coordinates: points, origin at the bottom-left
/// of the primary screen, y up.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Geometry {
    /// the island's top edge (the screen's top over a notch)
    #[serde(skip)]
    pub top: f64,
    /// the horizontal centre (the notch's centre)
    #[serde(skip)]
    pub centre: f64,
    /// the primary screen's height (turns CoreGraphics' y-down cursor into Cocoa's y-up)
    #[serde(skip)]
    pub primary_h: f64,
    pub pill_w: f64,
    pub pill_h: f64,
    /// the hardware notch in the pill's middle (0 = a screen without one)
    pub notch_w: f64,
    /// the first-launch pill: the notch plus a hairline of room on each side for
    /// the edge light (no wings), the plain pill on a screen without a notch
    pub setup_pill_w: f64,
    pub win_w: f64,
    pub win_h: f64,
}

/// What the island's webview reads when it starts (and after a reload).
#[derive(Clone, Debug, Serialize)]
pub struct IslandView {
    pub feed: IslandFeed,
    pub geometry: Option<Geometry>,
    pub expanded: bool,
}

/// the transparent window: the largest the expanded panel can be
const WIN_W: f64 = 400.0;
const WIN_H: f64 = 420.0;
/// how far the pill reaches past the notch on each side (its dots and count)
const WING: f64 = 46.0;
/// a first launch's edge light (`.holo-stroke`) runs round the notch: the island
/// reaches this far past the notch on its left, right and lower side
const SETUP_LINE: f64 = 3.0;
/// screens without a notch: a small pill under the menu bar's centre
const PLAIN_PILL_W: f64 = 168.0;
const PLAIN_PILL_H: f64 = 26.0;
const PLAIN_GAP: f64 = 6.0;
/// what one feed may hold
const MAX_ITEMS: usize = 30;
const MAX_ACCOUNTS: usize = 6;
const MAX_RECENT: usize = 3;

const REASONS: [&str; 8] = ["approval", "workflow", "queue-limit", "queue-failed", "limit", "error", "running", "unread"];

static FEED: Mutex<IslandFeed> = Mutex::new(IslandFeed { items: Vec::new(), idle: None });
static GEOMETRY: Mutex<Option<Geometry>> = Mutex::new(None);
/// the panel's size the webview reported (points), while expanded
static PANEL: Mutex<(f64, f64)> = Mutex::new((0.0, 0.0));

/// Debug builds: `RENVIEL_ISLAND_DEMO` shows a fixed feed and ignores the main
/// window's, so the real window can be looked at without running turns (the
/// setting still decides whether it shows): `setup`, `start` or `idle` = that
/// idle scenario, anything else = three sessions. Release builds never read it.
fn demo() -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var("RENVIEL_ISLAND_DEMO").ok()
}

fn demo_feed(which: &str) -> IslandFeed {
    // `resets_at` is epoch seconds, as the quota snapshots keep it
    let account = |provider, label: &str, used: Option<f64>, resets_in_min: Option<i64>| IslandAccount {
        provider,
        label: label.into(),
        used,
        window_minutes: used.map(|_| 300),
        resets_at: resets_in_min.map(|m| (chrono::Utc::now().timestamp() + m * 60).to_string()),
    };
    let recent = |id: &str, title: &str, provider, mins: i64| IslandRecent {
        session_id: id.into(),
        title: title.into(),
        label: "Work".into(),
        provider,
        at: chrono::Utc::now().timestamp_millis() - mins * 60_000,
    };
    let idle = |kind| {
        let started = kind != IdleKind::Setup;
        Some(IslandIdle {
            kind,
            accounts: if started {
                vec![
                    account(Provider::Codex, "Work", Some(38.0), Some(130)),
                    account(Provider::Claude, "Personal", Some(91.0), Some(60 * 50)),
                    account(Provider::Copilot, "Team", None, None),
                ]
            } else {
                Vec::new()
            },
            recent: if kind == IdleKind::Idle {
                vec![
                    recent("demo-r1", "Fix the login redirect", Provider::Claude, 4),
                    recent("demo-r2", "Write tests for the parser", Provider::Codex, 75),
                    recent("demo-r3", "Refactor the settings modal", Provider::Codex, 60 * 26),
                ]
            } else {
                Vec::new()
            },
        })
    };
    match which {
        "setup" => return IslandFeed { items: Vec::new(), idle: idle(IdleKind::Setup) },
        "start" => return IslandFeed { items: Vec::new(), idle: idle(IdleKind::Start) },
        "idle" => return IslandFeed { items: Vec::new(), idle: idle(IdleKind::Idle) },
        _ => {}
    }
    let row = |id: &str, title: &str, label: &str, provider, state, reason: &str| IslandItem {
        session_id: id.into(),
        title: title.into(),
        label: label.into(),
        provider,
        state,
        reason: Some(reason.into()),
    };
    IslandFeed {
        items: vec![
            row("demo-1", "Fix the login redirect", "Work", Provider::Claude, IslandState::NeedsYou, "approval"),
            row("demo-2", "Migrate the billing tables", "Personal", Provider::Codex, IslandState::Error, "error"),
            row("demo-3", "Write tests for the parser", "Work", Provider::Codex, IslandState::Running, "running"),
        ],
        idle: idle(IdleKind::Idle),
    }
}

/// At launch (main.rs setup): the demo list, when asked for.
pub fn start_demo(app: &AppHandle) {
    if let Some(which) = demo() {
        *FEED.lock().unwrap() = demo_feed(&which);
        sync(app);
    }
}

fn one_line(s: &str, max: usize) -> String {
    let flat: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let flat = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > max {
        flat.chars().take(max - 1).collect::<String>() + "…"
    } else {
        flat
    }
}

/// a session id the island may hand back to `show_main_window`
fn plain_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// A feed as the main window sent it, made safe to show: a bounded number of
/// rows, one-line bounded text, ids of plain characters, known reasons only.
pub fn clean(feed: IslandFeed) -> IslandFeed {
    let idle = feed.idle.map(|idle| IslandIdle {
        kind: idle.kind,
        accounts: idle
            .accounts
            .into_iter()
            .take(MAX_ACCOUNTS)
            .map(|a| IslandAccount {
                label: one_line(&a.label, 60),
                used: a.used.filter(|u| u.is_finite()).map(|u| u.clamp(0.0, 100.0)),
                resets_at: a.resets_at.map(|r| one_line(&r, 40)).filter(|r| !r.is_empty()),
                ..a
            })
            .collect(),
        recent: idle
            .recent
            .into_iter()
            .filter(|r| plain_id(&r.session_id))
            .take(MAX_RECENT)
            .map(|r| IslandRecent { title: one_line(&r.title, 120), label: one_line(&r.label, 60), ..r })
            .collect(),
    });
    let items = feed
        .items
        .into_iter()
        .filter(|i| plain_id(&i.session_id))
        .take(MAX_ITEMS)
        .map(|i| IslandItem {
            title: one_line(&i.title, 120),
            label: one_line(&i.label, 60),
            reason: i.reason.filter(|r| REASONS.contains(&r.as_str())),
            ..i
        })
        .collect();
    IslandFeed { items, idle }
}

/// Where the island goes on a screen (Cocoa coordinates): `frame` / `visible`
/// = the screen's frame and visible frame as (x, y, w, h); `notch_top` = its
/// top safe-area inset (> 0 only under a notch); `left_w` / `right_w` = the
/// widths of the menu bar's areas beside the notch (`auxiliaryTopLeftArea` /
/// `auxiliaryTopRightArea`; 0 without a notch).
pub fn geometry(
    frame: (f64, f64, f64, f64),
    visible: (f64, f64, f64, f64),
    notch_top: f64,
    left_w: f64,
    right_w: f64,
    primary_h: f64,
) -> Geometry {
    let (x, y, w, h) = frame;
    let screen_top = y + h;
    let notch_w = w - left_w - right_w;
    if notch_top > 0.0 && left_w > 0.0 && right_w > 0.0 && notch_w >= 40.0 && notch_w < w / 2.0 {
        return Geometry {
            top: screen_top,
            centre: x + left_w + notch_w / 2.0,
            primary_h,
            pill_w: notch_w + 2.0 * WING,
            pill_h: notch_top,
            notch_w,
            setup_pill_w: notch_w + 2.0 * SETUP_LINE,
            win_w: WIN_W,
            win_h: WIN_H,
        };
    }
    // no notch: under the menu bar (none when it hides itself)
    let menu_bar = (screen_top - (visible.1 + visible.3)).clamp(0.0, 60.0);
    Geometry {
        top: screen_top - menu_bar - PLAIN_GAP,
        centre: x + w / 2.0,
        primary_h,
        pill_w: PLAIN_PILL_W,
        pill_h: PLAIN_PILL_H,
        notch_w: 0.0,
        setup_pill_w: PLAIN_PILL_W,
        win_w: WIN_W,
        win_h: WIN_H,
    }
}

impl Geometry {
    /// the window's frame (x, y, w, h), Cocoa coordinates
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn window_frame(&self) -> (f64, f64, f64, f64) {
        (self.centre - self.win_w / 2.0, self.top - self.win_h, self.win_w, self.win_h)
    }

    /// a box hanging from the island's top edge, centred
    fn hangs(&self, w: f64, h: f64, (cx, cy): (f64, f64), slack: f64) -> bool {
        (cx - self.centre).abs() <= w / 2.0 + slack && cy <= self.top + slack && cy >= self.top - h - slack
    }
}

/// How wide the hover target is: the pill with its wings while sessions are
/// followed; the notch and the hairline round it while quiet or announcing a
/// first launch (both draw an edge light there; the menu bar beside it must
/// stay the menu bar's), the plain pill on a screen without a notch, where a
/// quiet island isn't shown at all.
pub fn pill_width(g: &Geometry, mode: PillMode) -> f64 {
    match mode {
        PillMode::Busy => g.pill_w,
        PillMode::Setup => g.setup_pill_w,
        PillMode::Quiet if g.notch_w > 0.0 => g.setup_pill_w,
        PillMode::Quiet => 0.0,
    }
}

/// The hover rule, one cursor read (`cursor` in Cocoa coordinates) at a time:
/// collapsed → expanded on the pill (`pill_w` wide, `pill_width`); expanded →
/// collapsed after `outside` reads in a row off both the pill and the panel (a
/// few points of slack, so a cursor on the edge doesn't flicker). Returns the
/// new state.
/// How long the cursor watcher sleeps before it looks again: often while the
/// cursor is near the island's band or the panel is open, rarely when it is far
/// below (it looked every 60 ms for the app's whole life).
/// `y`: the cursor's height as `hover_next` gets it (growing upwards,
/// `g.top` = the island's top edge).
pub fn poll_gap(expanded: bool, y: f64, g: &Geometry) -> std::time::Duration {
    if expanded || g.top - y < g.pill_h + 120.0 {
        std::time::Duration::from_millis(60)
    } else {
        std::time::Duration::from_millis(250)
    }
}

/// how often a shown island is placed again (displays change)
pub const REPLACE_EVERY: std::time::Duration = std::time::Duration::from_secs(3);

pub fn hover_next(
    expanded: bool,
    cursor: (f64, f64),
    g: &Geometry,
    pill_w: f64,
    panel: (f64, f64),
    outside: &mut u32,
) -> bool {
    if !expanded {
        *outside = 0;
        // the notch's own height: a full-screen app's content starts right under
        // it, and a hover target reaching below opened the island over the app
        return pill_w > 0.0 && g.hangs(pill_w, g.pill_h, cursor, 0.0);
    }
    let (pw, ph) = (panel.0.max(pill_w), panel.1.max(g.pill_h));
    if g.hangs(pw, ph, cursor, 4.0) {
        *outside = 0;
        return true;
    }
    *outside += 1;
    *outside < 2
}

/// how much room the closed Windows pill keeps round it for its shadow
/// (components/NotchIsland.tsx: `0 8px 30px`; the rest of the shadow is cut)
const WIN_SHADOW_SIDE: f64 = 16.0;
const WIN_SHADOW_BELOW: f64 = 24.0;

/// Windows: the island on the primary monitor. `monitor` / `work` = its
/// rectangle and work area as GetMonitorInfoW gives them (physical pixels:
/// left, top, right, bottom), `scale` = its DPI / 96. The geometry is in the
/// monitor's logical pixels with y up from its bottom edge, like Cocoa's, so
/// the hover rule is the same; a taskbar docked at the top plays the menu bar.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn win_geometry(monitor: (i32, i32, i32, i32), work: (i32, i32, i32, i32), scale: f64) -> Geometry {
    let s = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let (l, t, r, b) = monitor;
    let (w, h) = (f64::from(r - l) / s, f64::from(b - t) / s);
    let (wl, wt) = (f64::from(work.0 - l) / s, f64::from(work.1 - t) / s);
    let (ww, wh) = (f64::from(work.2 - work.0) / s, f64::from(work.3 - work.1) / s);
    geometry((0.0, 0.0, w, h), (wl, h - wt - wh, ww, wh), 0.0, 0.0, 0.0, h)
}

/// Windows: the island window's rectangle (left, top, width, height) in the
/// monitor's logical pixels, y down from its top: the whole panel while open,
/// the pill (`pill_w`, from `pill_width`) and room for its shadow while
/// closed. The island hangs from the window's top edge either way.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn win_rect(g: &Geometry, expanded: bool, pill_w: f64) -> (f64, f64, f64, f64) {
    let top = g.primary_h - g.top;
    let (w, h) = if expanded {
        (g.win_w, g.win_h)
    } else {
        (pill_w.max(g.pill_w) + 2.0 * WIN_SHADOW_SIDE, g.pill_h + WIN_SHADOW_BELOW)
    };
    (g.centre - w / 2.0, top, w, h)
}

/// Windows: a cursor read (GetCursorPos: physical pixels of the virtual screen)
/// in the island's coordinates, for the monitor at `origin` (physical) and `scale`.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn win_cursor(p: (i32, i32), origin: (i32, i32), scale: f64, g: &Geometry) -> (f64, f64) {
    let s = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    (f64::from(p.0 - origin.0) / s, g.primary_h - f64::from(p.1 - origin.1) / s)
}

/// The island's webview reads what it shows when it starts.
#[tauri::command]
pub fn island_view(webview: tauri::Webview) -> Result<IslandView, String> {
    if webview.label() != LABEL {
        return Err("island only".into());
    }
    // its page is up: the window may come on screen now (`page_ready`); off
    // the main thread this sync command runs on (`sync` takes the store lock)
    if !PAGE_UP.swap(true, std::sync::atomic::Ordering::SeqCst) {
        use tauri::Manager;
        let app = webview.app_handle().clone();
        std::thread::spawn(move || sync(&app));
    }
    Ok(IslandView {
        feed: FEED.lock().unwrap().clone(),
        geometry: *GEOMETRY.lock().unwrap(),
        expanded: os::expanded(),
    })
}

/// The main window's list of sessions to follow. Async: showing the island
/// for the first time builds its window, which must not happen on the main
/// thread inside a command.
#[tauri::command(async)]
pub fn island_publish(webview: tauri::Webview, app: AppHandle, feed: IslandFeed) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("only the main window feeds the island".into());
    }
    if demo().is_some() {
        return Ok(());
    }
    let feed = clean(feed);
    let changed = {
        let mut cur = FEED.lock().unwrap();
        let changed = *cur != feed;
        if changed {
            *cur = feed.clone();
        }
        changed
    };
    if changed {
        let _ = app.emit_to(LABEL, "island-feed", &feed);
    }
    sync(&app);
    Ok(())
}

/// The panel's size (points) as the island's webview laid it out, so the
/// hover rule knows where the panel ends.
#[tauri::command]
pub fn island_panel(webview: tauri::Webview, width: f64, height: f64) -> Result<(), String> {
    if webview.label() != LABEL {
        return Err("island only".into());
    }
    if !(width.is_finite() && height.is_finite()) {
        return Err("bad size".into());
    }
    *PANEL.lock().unwrap() = (width.clamp(0.0, WIN_W), height.clamp(0.0, WIN_H));
    Ok(())
}

/// The island's page has said it is up (its first `island_view`): until then
/// its window stays off screen. A webview paints the app's own ground (the
/// theme's near-black) until the island's code makes the page transparent, so
/// a window put on screen at once showed a dark box the size of the whole
/// window (400 × 420) over the notch for a moment at every launch (owner,
/// 2026-12-08). index.html makes the page transparent from its first frame
/// too; this keeps the window away until there is something to show. A page
/// that never says so is shown after `PAGE_WAIT` anyway.
static PAGE_UP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// when the island's current window was built
static BUILT: Mutex<Option<std::time::Instant>> = Mutex::new(None);
const PAGE_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

/// a new island window: its page has yet to come up; after `PAGE_WAIT` it is
/// shown anyway (if it is still wanted)
fn page_new(app: &AppHandle) {
    use std::sync::atomic::Ordering;
    PAGE_UP.store(false, Ordering::SeqCst);
    *BUILT.lock().unwrap() = Some(std::time::Instant::now());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(PAGE_WAIT);
        if !PAGE_UP.load(Ordering::SeqCst) {
            sync(&app);
        }
    });
}

/// the island's window may be put on screen
fn page_ready() -> bool {
    page_shows(PAGE_UP.load(std::sync::atomic::Ordering::SeqCst), BUILT.lock().unwrap().map(|t| t.elapsed()))
}

/// up, or built `PAGE_WAIT` ago (or never built here: nothing to wait for)
fn page_shows(up: bool, since_built: Option<std::time::Duration>) -> bool {
    up || since_built.is_none_or(|d| d >= PAGE_WAIT)
}

/// Show or hide the island after the feed or the setting changed. Takes the
/// store lock: never call it while holding it.
///
/// Windows: on a thread of its own. The first show builds a webview, and
/// WebView2 can't make one inside a blocking command on the main thread
/// (`update_settings`): it waited for a message loop it was itself holding, so
/// switching the island on in Settings froze the app for good. One at a time,
/// each reading the switch afresh: the last change wins.
#[cfg(target_os = "windows")]
pub fn sync(app: &AppHandle) {
    static ONE: Mutex<()> = Mutex::new(());
    let app = app.clone();
    std::thread::spawn(move || {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        sync_now(&app);
    });
}

#[cfg(not(target_os = "windows"))]
pub fn sync(app: &AppHandle) {
    sync_now(app);
}

fn sync_now(app: &AppHandle) {
    let enabled = {
        use tauri::Manager;
        app.state::<crate::AppState>().store.lock().unwrap().settings.notch_island
    };
    let want = enabled && FEED.lock().unwrap().shows();
    os::sync(app, enabled, want);
}

#[cfg(target_os = "macos")]
mod os {
    use super::*;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSScreen, NSStatusWindowLevel, NSWindow, NSWindowCollectionBehavior};
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;
    use tauri::Manager;

    static SHOWN: AtomicBool = AtomicBool::new(false);
    /// the setting is on and the feed has something (sync); SHOWN can still be
    /// false: a screen without a notch has no idle island
    static WANTED: AtomicBool = AtomicBool::new(false);
    static EXPANDED: AtomicBool = AtomicBool::new(false);
    static POLLER: std::sync::Once = std::sync::Once::new();

    pub fn expanded() -> bool {
        EXPANDED.load(Ordering::SeqCst)
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreate(source: *const std::ffi::c_void) -> *mut std::ffi::c_void;
        fn CGEventGetLocation(event: *mut std::ffi::c_void) -> CGPoint;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const std::ffi::c_void);
    }

    /// The cursor in global CoreGraphics coordinates (points, y down from the
    /// primary screen's top). CoreGraphics may be called from any thread.
    fn cursor() -> Option<(f64, f64)> {
        unsafe {
            let ev = CGEventCreate(std::ptr::null());
            if ev.is_null() {
                return None;
            }
            let p = CGEventGetLocation(ev);
            CFRelease(ev);
            Some((p.x, p.y))
        }
    }

    fn ns_window(w: &tauri::WebviewWindow) -> Option<&NSWindow> {
        let raw = w.ns_window().ok()?;
        if raw.is_null() {
            return None;
        }
        // only touched on the main thread (run_on_main_thread)
        Some(unsafe { &*(raw as *const NSWindow) })
    }

    /// The screen the island belongs on: the one with a notch, else the
    /// primary one (the menu bar's). Main thread only.
    fn measure(mtm: MainThreadMarker) -> Option<Geometry> {
        let screens = NSScreen::screens(mtm);
        let primary_h = screens.firstObject()?.frame().size.height;
        let pick = screens
            .iter()
            .find(|s| s.safeAreaInsets().top > 0.0)
            .or_else(|| screens.firstObject())?;
        let rect = |r: NSRect| (r.origin.x, r.origin.y, r.size.width, r.size.height);
        let insets = pick.safeAreaInsets();
        let (left, right) = if insets.top > 0.0 {
            (pick.auxiliaryTopLeftArea().size.width, pick.auxiliaryTopRightArea().size.width)
        } else {
            (0.0, 0.0)
        };
        Some(geometry(rect(pick.frame()), rect(pick.visibleFrame()), insets.top, left, right, primary_h))
    }

    /// Put the window where the island goes (and keep it there after a screen
    /// change). Main thread only. Tells the webview when the geometry changed.
    fn place(app: &AppHandle, w: &tauri::WebviewWindow) {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let Some(g) = measure(mtm) else { return };
        let Some(ns) = ns_window(w) else { return };
        let changed = {
            let mut cur = GEOMETRY.lock().unwrap();
            let changed = *cur != Some(g);
            *cur = Some(g);
            changed
        };
        let (x, y, fw, fh) = g.window_frame();
        let f = ns.frame();
        if changed || (f.origin.x - x).abs() > 0.5 || (f.origin.y - y).abs() > 0.5 || (f.size.width - fw).abs() > 0.5 {
            ns.setFrame_display(NSRect::new(NSPoint::new(x, y), NSSize::new(fw, fh)), true);
        }
        if changed {
            let _ = app.emit_to(LABEL, "island-geometry", g);
        }
    }

    fn configure(w: &tauri::WebviewWindow) {
        let Some(ns) = ns_window(w) else { return };
        show_on_fullscreen_spaces(ns);
        prevent_activation(ns);
        // above the menu bar (24), on every Space, over full-screen apps, out of ⌘`
        ns.setLevel(NSStatusWindowLevel);
        ns.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle
                | NSWindowCollectionBehavior::FullScreenAuxiliary,
        );
        ns.setHasShadow(false);
        ns.setIgnoresMouseEvents(!EXPANDED.load(Ordering::SeqCst));
    }

    /// The island window, for `is_island` (compared, never dereferenced).
    static ISLAND_WINDOW: std::sync::atomic::AtomicPtr<std::ffi::c_void> =
        std::sync::atomic::AtomicPtr::new(std::ptr::null_mut());

    /// `-_isNonactivatingPanel` of tauri's window class: YES for the island only.
    extern "C-unwind" fn is_island(this: &objc2::runtime::AnyObject, _: objc2::runtime::Sel) -> objc2::runtime::Bool {
        let me = this as *const objc2::runtime::AnyObject as *mut std::ffi::c_void;
        objc2::runtime::Bool::new(me == ISLAND_WINDOW.load(Ordering::SeqCst))
    }

    /// Shown on a full-screen Space too. Checked on macOS 26.6 (2026-10-18): an
    /// NSWindow — whatever its level, collection behaviour or activation flags — is
    /// left off a full-screen Space; one that answers YES to the private
    /// `-_isNonactivatingPanel` (what a non-activating NSPanel answers) is shown.
    /// The answer is added to tauri's window class (`TaoWindow`, shared by every
    /// tauri window), and is YES only for the island's object; the other windows
    /// answer NO as NSWindow does. The object's class is not switched to an NSPanel
    /// subclass: tao's window carries a KVO subclass, and a switched class made
    /// AppKit throw when the island was destroyed (an abort, seen on 26.6). Only
    /// when the class has no answer of its own yet and NSWindow has one to copy
    /// the type encoding from.
    fn show_on_fullscreen_spaces(ns: &NSWindow) {
        use objc2::runtime::{AnyClass, AnyObject, Sel};
        use objc2::{sel, ClassType};
        static ADDED: std::sync::Once = std::sync::Once::new();
        let obj: &AnyObject = ns.as_ref();
        ISLAND_WINDOW.store(obj as *const AnyObject as *mut std::ffi::c_void, Ordering::SeqCst);
        ADDED.call_once(|| {
            let sel: Sel = sel!(_isNonactivatingPanel);
            // tauri's own class, under any KVO subclass AppKit put on top
            let mut cls: Option<&AnyClass> = Some(obj.class());
            while let Some(c) = cls {
                if c.name().to_bytes() == b"TaoWindow" {
                    break;
                }
                cls = c.superclass();
            }
            let Some(tao) = cls else { return };
            unsafe {
                let base = objc2::ffi::class_getInstanceMethod(NSWindow::class(), sel);
                if base.is_null() {
                    return;
                }
                let types = objc2::ffi::method_getTypeEncoding(base);
                let imp: objc2::runtime::Imp = std::mem::transmute(
                    is_island as extern "C-unwind" fn(&AnyObject, Sel) -> objc2::runtime::Bool,
                );
                // false when TaoWindow already answers itself: then nothing changes
                let _ = objc2::ffi::class_addMethod(tao as *const AnyClass as *mut AnyClass, sel, imp, types);
            }
        });
    }

    /// A click on the panel must not make Renviel the active app: `focusable(false)`
    /// only stops the window becoming key, AppKit still activated the app on the
    /// click and took the keyboard from the app the person was in (seen on macOS
    /// 26.6). `_setPreventsActivation:` is the window-server tag a non-activating
    /// NSPanel carries: clicks still reach the webview, the app stays where it was.
    /// Private, so only when AppKit answers to it. A row's click activates Renviel
    /// itself (`show_main_window`).
    fn prevent_activation(ns: &NSWindow) {
        use objc2::runtime::{Bool, Sel};
        use objc2::{msg_send, sel};
        let set: Sel = sel!(_setPreventsActivation:);
        let can: Bool = unsafe { msg_send![ns, respondsToSelector: set] };
        if can.as_bool() {
            let _: () = unsafe { msg_send![ns, _setPreventsActivation: Bool::YES] };
        }
    }

    fn build(app: &AppHandle) -> Option<tauri::WebviewWindow> {
        if let Some(w) = app.get_webview_window(LABEL) {
            return Some(w);
        }
        page_new(app);
        tauri::WebviewWindowBuilder::new(app, LABEL, tauri::WebviewUrl::App("index.html".into()))
            .title("Renviel")
            .inner_size(WIN_W, WIN_H)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .closable(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .skip_taskbar(true)
            .visible_on_all_workspaces(true)
            // never key: the island must not take the keyboard from anything
            .focusable(false)
            .focused(false)
            .accept_first_mouse(true)
            .visible(false)
            .build()
            .ok()
    }

    fn set_expanded(app: &AppHandle, on: bool) {
        EXPANDED.store(on, Ordering::SeqCst);
        let a = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(w) = a.get_webview_window(LABEL) {
                if let Some(ns) = ns_window(&w) {
                    ns.setIgnoresMouseEvents(!on);
                }
            }
        });
        let _ = app.emit_to(LABEL, "island-expanded", on);
    }

    /// The cursor watcher: runs for the whole app life, idles while the
    /// island is hidden; every ~3 s it re-places the window (displays change).
    fn start_poller(app: &AppHandle) {
        POLLER.call_once(|| {
            let app = app.clone();
            std::thread::spawn(move || {
                let mut outside = 0u32;
                let mut idle_ticks = 0u32;
                let mut gap = Duration::from_millis(60);
                let mut placed = std::time::Instant::now();
                loop {
                    if !SHOWN.load(Ordering::SeqCst) {
                        if EXPANDED.load(Ordering::SeqCst) {
                            set_expanded(&app, false);
                        }
                        std::thread::sleep(Duration::from_millis(250));
                        // hidden only for want of a notch: look again every ~3 s
                        idle_ticks = idle_ticks.wrapping_add(1);
                        if WANTED.load(Ordering::SeqCst) && idle_ticks.is_multiple_of(12) {
                            let a = app.clone();
                            let _ = app.run_on_main_thread(move || {
                                if let Some(w) = a.get_webview_window(LABEL) {
                                    present(&a, &w);
                                }
                            });
                        }
                        continue;
                    }
                    std::thread::sleep(gap);
                    if placed.elapsed() >= super::REPLACE_EVERY {
                        placed = std::time::Instant::now();
                        let a = app.clone();
                        let _ = app.run_on_main_thread(move || {
                            if let Some(w) = a.get_webview_window(LABEL) {
                                present(&a, &w);
                            }
                        });
                    }
                    let Some(g) = *GEOMETRY.lock().unwrap() else { continue };
                    let Some((cx, cy)) = cursor() else { continue };
                    let was = EXPANDED.load(Ordering::SeqCst);
                    let panel = *PANEL.lock().unwrap();
                    let mode = FEED.lock().unwrap().mode();
                    let at = (cx, g.primary_h - cy);
                    let now = hover_next(was, at, &g, pill_width(&g, mode), panel, &mut outside);
                    if now != was {
                        set_expanded(&app, now);
                    }
                    gap = super::poll_gap(now, at.1, &g);
                }
            });
        });
    }

    /// Place the window and show or hide it: an idle island lives in the notch,
    /// so a screen without one shows nothing until there are sessions to follow.
    /// Main thread only.
    fn present(app: &AppHandle, w: &tauri::WebviewWindow) {
        place(app, w);
        let Some(ns) = ns_window(w) else { return };
        let notch = GEOMETRY.lock().unwrap().is_some_and(|g| g.notch_w > 0.0);
        let quiet = FEED.lock().unwrap().mode() == PillMode::Quiet;
        if !WANTED.load(Ordering::SeqCst) || (quiet && !notch) {
            if SHOWN.swap(false, Ordering::SeqCst) {
                ns.orderOut(None);
            }
            return;
        }
        // not before its page is up: until then it paints a dark box (`page_ready`)
        if !page_ready() {
            return;
        }
        if !SHOWN.load(Ordering::SeqCst) || !ns.isVisible() {
            // shown without becoming key or activating the app
            ns.orderFrontRegardless();
        }
        SHOWN.store(true, Ordering::SeqCst);
    }

    pub fn sync(app: &AppHandle, enabled: bool, want: bool) {
        WANTED.store(want, Ordering::SeqCst);
        if want {
            let Some(w) = build(app) else { return };
            start_poller(app);
            let a = app.clone();
            let _ = app.run_on_main_thread(move || {
                configure(&w);
                present(&a, &w);
            });
            return;
        }
        SHOWN.store(false, Ordering::SeqCst);
        let Some(w) = app.get_webview_window(LABEL) else { return };
        if enabled {
            // nothing to follow now: hidden, ready for the next turn
            let _ = app.run_on_main_thread(move || {
                if let Some(ns) = ns_window(&w) {
                    ns.orderOut(None);
                }
            });
        } else {
            // switched off: the webview goes too
            ISLAND_WINDOW.store(std::ptr::null_mut(), Ordering::SeqCst);
            let _ = w.destroy();
        }
    }
}

#[cfg(target_os = "windows")]
mod os {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;
    use tauri::Manager;
    use windows_sys::Win32::Foundation::{HWND, POINT};
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND};
    use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTOPRIMARY};
    use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows_sys::Win32::UI::Shell::{
        SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetCursorPos, GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_EXSTYLE, HWND_TOPMOST,
        SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_SHOWWINDOW, SW_HIDE, WS_EX_APPWINDOW, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW,
    };

    static SHOWN: AtomicBool = AtomicBool::new(false);
    /// the setting is on and the feed has something (sync); SHOWN can still be
    /// false: a quiet island isn't shown, nor one under a full-screen program
    static WANTED: AtomicBool = AtomicBool::new(false);
    static EXPANDED: AtomicBool = AtomicBool::new(false);
    /// tauri's own `show` ran once for this window (it makes the webview and
    /// tao agree the window is visible); later shows and hides are Win32's
    static FIRST_SHOWN: AtomicBool = AtomicBool::new(false);
    static POLLER: std::sync::Once = std::sync::Once::new();
    /// the primary monitor's top-left corner (physical pixels) and DPI scale
    static MONITOR: Mutex<Option<((i32, i32), f64)>> = Mutex::new(None);
    /// how long the panel takes to close (NotchIsland.tsx: `duration-200`)
    /// before the window shrinks back to the pill
    const CLOSE_MS: u64 = 240;

    pub fn expanded() -> bool {
        EXPANDED.load(Ordering::SeqCst)
    }

    fn hwnd(w: &tauri::WebviewWindow) -> Option<HWND> {
        let h = w.hwnd().ok()?.0 as HWND;
        (!h.is_null()).then_some(h)
    }

    /// The primary monitor (the taskbar's main one): the island's geometry,
    /// the monitor's corner and its DPI scale. Any thread.
    fn measure() -> Option<(Geometry, (i32, i32), f64)> {
        unsafe {
            let mon = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
            if mon.is_null() {
                return None;
            }
            let mut info: MONITORINFO = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(mon, &mut info) == 0 {
                return None;
            }
            let (mut dx, mut dy) = (96u32, 96u32);
            let scale = if GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, &mut dx, &mut dy) == 0 && dx > 0 {
                f64::from(dx) / 96.0
            } else {
                1.0
            };
            let m = info.rcMonitor;
            let wk = info.rcWork;
            let g = win_geometry((m.left, m.top, m.right, m.bottom), (wk.left, wk.top, wk.right, wk.bottom), scale);
            Some((g, (m.left, m.top), scale))
        }
    }

    /// The cursor in physical pixels of the virtual screen (the process is
    /// per-monitor DPI aware: tao sets it). Any thread.
    fn cursor() -> Option<(i32, i32)> {
        let mut p = POINT { x: 0, y: 0 };
        (unsafe { GetCursorPos(&mut p) } != 0).then_some((p.x, p.y))
    }

    /// A full-screen program is in front (a game, a video in full screen, a
    /// presentation): the shell's own "don't disturb" states.
    fn full_screen_program() -> bool {
        let mut state = 0;
        let ok = unsafe { SHQueryUserNotificationState(&mut state) } == 0;
        ok && matches!(state, QUNS_BUSY | QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_PRESENTATION_MODE)
    }

    /// Out of Alt+Tab and never activated by a click. tao writes the extended
    /// style whole whenever one of its window flags changes (its first `show`
    /// does), so this runs again after that and on every re-placing.
    fn own_style(h: HWND) {
        unsafe {
            let ex = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
            let want = (ex | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) & !WS_EX_APPWINDOW;
            if want != ex {
                SetWindowLongPtrW(h, GWL_EXSTYLE, want as isize);
            }
        }
    }

    fn configure(w: &tauri::WebviewWindow) {
        let Some(h) = hwnd(w) else { return };
        own_style(h);
        // Windows 11 rounds a window's corners itself; the island draws its own
        // shape (an error on Windows 10, which rounds nothing)
        let pref = DWMWCP_DONOTROUND;
        unsafe {
            let _ = DwmSetWindowAttribute(
                h,
                DWMWA_WINDOW_CORNER_PREFERENCE as _,
                &pref as *const _ as *const std::ffi::c_void,
                std::mem::size_of_val(&pref) as u32,
            );
        }
    }

    /// Size and place the window for the island's state (open: the panel;
    /// closed: the pill), topmost, never activating it; `show` also shows it.
    fn apply_rect(w: &tauri::WebviewWindow, show: bool) {
        let Some(h) = hwnd(w) else { return };
        let Some(g) = *GEOMETRY.lock().unwrap() else { return };
        let Some(((ox, oy), scale)) = *MONITOR.lock().unwrap() else { return };
        let mode = FEED.lock().unwrap().mode();
        let (x, y, cw, ch) = win_rect(&g, EXPANDED.load(Ordering::SeqCst), pill_width(&g, mode));
        let px = |v: f64| (v * scale).round() as i32;
        let mut flags = SWP_NOACTIVATE | SWP_NOOWNERZORDER;
        if show {
            flags |= SWP_SHOWWINDOW;
        }
        unsafe {
            SetWindowPos(h, HWND_TOPMOST, ox + px(x), oy + px(y), px(cw), px(ch), flags);
        }
    }

    /// Measure the monitor again (displays and taskbars change) and tell the
    /// webview when the geometry changed.
    fn place(app: &AppHandle) {
        let Some((g, origin, scale)) = measure() else { return };
        *MONITOR.lock().unwrap() = Some((origin, scale));
        let changed = {
            let mut cur = GEOMETRY.lock().unwrap();
            let changed = *cur != Some(g);
            *cur = Some(g);
            changed
        };
        if changed {
            let _ = app.emit_to(LABEL, "island-geometry", g);
        }
    }

    fn build(app: &AppHandle) -> Option<tauri::WebviewWindow> {
        if let Some(w) = app.get_webview_window(LABEL) {
            return Some(w);
        }
        page_new(app);
        FIRST_SHOWN.store(false, Ordering::SeqCst);
        tauri::WebviewWindowBuilder::new(app, LABEL, tauri::WebviewUrl::App("index.html".into()))
            .title("Renviel")
            .inner_size(PLAIN_PILL_W + 2.0 * WIN_SHADOW_SIDE, PLAIN_PILL_H + WIN_SHADOW_BELOW)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .closable(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .skip_taskbar(true)
            .always_on_top(true)
            // WS_EX_NOACTIVATE: the island must not take the keyboard from anything
            .focusable(false)
            .focused(false)
            .visible(false)
            .build()
            .ok()
    }

    /// Open or close the panel: the window grows before the panel opens and
    /// shrinks back once it has closed.
    fn set_expanded(app: &AppHandle, on: bool) {
        EXPANDED.store(on, Ordering::SeqCst);
        let resize = |app: &AppHandle| {
            let a = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(w) = a.get_webview_window(LABEL) {
                    apply_rect(&w, false);
                }
            });
        };
        if on {
            resize(app);
            let _ = app.emit_to(LABEL, "island-expanded", true);
        } else {
            let _ = app.emit_to(LABEL, "island-expanded", false);
            let a = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(CLOSE_MS));
                // opened again meanwhile: apply_rect reads the state itself
                resize(&a);
            });
        }
    }

    /// The cursor watcher: runs for the whole app life, idles while the island
    /// is hidden; every ~3 s it measures again and looks for a full-screen
    /// program.
    fn start_poller(app: &AppHandle) {
        POLLER.call_once(|| {
            let app = app.clone();
            std::thread::spawn(move || {
                let mut outside = 0u32;
                let mut idle_ticks = 0u32;
                let mut gap = Duration::from_millis(60);
                let mut placed = std::time::Instant::now();
                let again = |app: &AppHandle| {
                    let a = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        if let Some(w) = a.get_webview_window(LABEL) {
                            present(&a, &w);
                        }
                    });
                };
                loop {
                    if !SHOWN.load(Ordering::SeqCst) {
                        if EXPANDED.load(Ordering::SeqCst) {
                            set_expanded(&app, false);
                        }
                        std::thread::sleep(Duration::from_millis(250));
                        // hidden for a full-screen program: look again every ~3 s
                        idle_ticks = idle_ticks.wrapping_add(1);
                        if WANTED.load(Ordering::SeqCst) && idle_ticks.is_multiple_of(12) {
                            again(&app);
                        }
                        continue;
                    }
                    std::thread::sleep(gap);
                    if placed.elapsed() >= super::REPLACE_EVERY {
                        placed = std::time::Instant::now();
                        again(&app);
                    }
                    let Some(g) = *GEOMETRY.lock().unwrap() else { continue };
                    let Some((origin, scale)) = *MONITOR.lock().unwrap() else { continue };
                    let Some(p) = cursor() else { continue };
                    let was = EXPANDED.load(Ordering::SeqCst);
                    let panel = *PANEL.lock().unwrap();
                    let mode = FEED.lock().unwrap().mode();
                    let at = win_cursor(p, origin, scale, &g);
                    let now = hover_next(was, at, &g, pill_width(&g, mode), panel, &mut outside);
                    if now != was {
                        set_expanded(&app, now);
                    }
                    gap = super::poll_gap(now, at.1, &g);
                }
            });
        });
    }

    /// Place the window and show or hide it: with nothing to follow (and no
    /// first launch to announce) there is no island, as on a Mac screen without
    /// a notch, nor while a full-screen program is in front. Main thread only.
    fn present(app: &AppHandle, w: &tauri::WebviewWindow) {
        place(app);
        let Some(h) = hwnd(w) else { return };
        let quiet = FEED.lock().unwrap().mode() == PillMode::Quiet;
        if !WANTED.load(Ordering::SeqCst) || quiet || full_screen_program() {
            if SHOWN.swap(false, Ordering::SeqCst) {
                unsafe {
                    ShowWindow(h, SW_HIDE);
                }
            }
            return;
        }
        // not before its page is up: until then it paints a dark box (`page_ready`)
        if !page_ready() {
            return;
        }
        if !FIRST_SHOWN.swap(true, Ordering::SeqCst) {
            // focused(false): tao shows it with SW_SHOWNOACTIVATE
            let _ = w.show();
        }
        own_style(h);
        apply_rect(w, true);
        SHOWN.store(true, Ordering::SeqCst);
    }

    pub fn sync(app: &AppHandle, enabled: bool, want: bool) {
        WANTED.store(want, Ordering::SeqCst);
        if want {
            let Some(w) = build(app) else { return };
            start_poller(app);
            let a = app.clone();
            let _ = app.run_on_main_thread(move || {
                configure(&w);
                present(&a, &w);
            });
            return;
        }
        SHOWN.store(false, Ordering::SeqCst);
        let Some(w) = app.get_webview_window(LABEL) else { return };
        if enabled {
            // nothing to follow now: hidden, ready for the next turn
            let _ = app.run_on_main_thread(move || {
                if let Some(h) = hwnd(&w) {
                    unsafe {
                        ShowWindow(h, SW_HIDE);
                    }
                }
            });
        } else {
            // switched off: the webview goes too
            let _ = w.destroy();
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod os {
    use super::*;

    pub fn expanded() -> bool {
        false
    }

    pub fn sync(_app: &AppHandle, _enabled: bool, _want: bool) {}
}

#[cfg(test)]
mod tests {
    /// The watcher looks often only near the island or with the panel open
    #[test]
    fn the_cursor_watcher_slows_down_far_from_the_island() {
        let g = Geometry { top: 900.0, primary_h: 900.0, pill_h: 32.0, ..Default::default() };
        let fast = std::time::Duration::from_millis(60);
        assert_eq!(super::poll_gap(false, 890.0, &g), fast, "in the band");
        assert_eq!(super::poll_gap(false, 900.0 - 140.0, &g), fast, "just under it");
        assert!(super::poll_gap(false, 300.0, &g) > fast, "far below");
        assert_eq!(super::poll_gap(true, 300.0, &g), fast, "the panel is open");
        let full = include_str!("island.rs");
        let src = &full[..full.rfind("mod tests {").unwrap()];
        assert_eq!(src.matches("gap = super::poll_gap(now, at.1, &g);").count(), 2, "both watchers");
        assert!(!src.contains(concat!("sleep(Duration::from_millis(", "60))")));
    }

    use super::*;

    fn item(id: &str, state: IslandState) -> IslandItem {
        IslandItem {
            session_id: id.into(),
            title: "Fix the login".into(),
            label: "Work".into(),
            provider: Provider::Claude,
            state,
            reason: Some("running".into()),
        }
    }

    /// 14" MacBook Pro: 1512×982 points, a 32 pt notch ~185 pt wide.
    fn notch_screen() -> Geometry {
        geometry((0.0, 0.0, 1512.0, 982.0), (0.0, 0.0, 1512.0, 950.0), 32.0, 663.5, 663.5, 982.0)
    }

    #[test]
    fn the_pill_sits_on_the_notch() {
        let g = notch_screen();
        assert_eq!(g.notch_w, 185.0);
        assert_eq!(g.centre, 756.0);
        assert_eq!(g.top, 982.0);
        assert_eq!(g.pill_h, 32.0);
        assert_eq!(g.pill_w, 185.0 + 2.0 * WING);
        let (x, y, w, h) = g.window_frame();
        assert_eq!((x + w / 2.0, y + h), (756.0, 982.0), "hangs from the screen's top, centred on the notch");
        // what NSScreen answered on a 14" MacBook Pro (2026-10-18, macOS 26.6): the
        // two areas beside the notch are 663 and 664 pt wide
        let real = geometry((0.0, 0.0, 1512.0, 982.0), (0.0, 0.0, 1512.0, 949.0), 32.0, 663.0, 664.0, 982.0);
        assert_eq!((real.notch_w, real.centre, real.pill_h), (185.0, 755.5, 32.0));
    }

    #[test]
    fn a_screen_without_a_notch_gets_a_pill_under_the_menu_bar() {
        // a 1920×1080 display at the right of the primary one, menu bar 25 pt
        let g = geometry((1512.0, 0.0, 1920.0, 1080.0), (1512.0, 0.0, 1920.0, 1055.0), 0.0, 0.0, 0.0, 982.0);
        assert_eq!(g.notch_w, 0.0);
        assert_eq!(g.centre, 1512.0 + 960.0);
        assert_eq!(g.top, 1080.0 - 25.0 - PLAIN_GAP);
        assert_eq!((g.pill_w, g.pill_h), (PLAIN_PILL_W, PLAIN_PILL_H));
        // a menu bar that hides itself: just under the screen's top
        let hidden = geometry((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1080.0), 0.0, 0.0, 0.0, 1080.0);
        assert_eq!(hidden.top, 1080.0 - PLAIN_GAP);
        // a safe-area inset without menu bar areas beside it isn't a notch
        let odd = geometry((0.0, 0.0, 1512.0, 982.0), (0.0, 0.0, 1512.0, 950.0), 32.0, 0.0, 0.0, 982.0);
        assert_eq!(odd.notch_w, 0.0);
    }

    #[test]
    fn on_windows_the_pill_hangs_under_the_primary_monitors_top() {
        // a 2560×1440 monitor at 150%, the taskbar at the bottom (48 px logical)
        let g = win_geometry((0, 0, 2560, 1440), (0, 0, 2560, 1368), 1.5);
        assert_eq!((g.primary_h, g.centre, g.notch_w), (960.0, 853.0 + 1.0 / 3.0, 0.0));
        assert_eq!(g.top, 960.0 - PLAIN_GAP, "6 px under the top edge");
        assert_eq!((g.pill_w, g.pill_h), (PLAIN_PILL_W, PLAIN_PILL_H));
        // closed: the pill and room for its shadow, hanging from the island's top
        let (x, y, w, h) = win_rect(&g, false, pill_width(&g, PillMode::Busy));
        assert_eq!((y, w, h), (PLAIN_GAP, PLAIN_PILL_W + 2.0 * WIN_SHADOW_SIDE, PLAIN_PILL_H + WIN_SHADOW_BELOW));
        assert!((x + w / 2.0 - g.centre).abs() < 1e-9);
        // open: the whole panel, same top, same centre
        let (x2, y2, w2, h2) = win_rect(&g, true, pill_width(&g, PillMode::Busy));
        assert_eq!((y2, w2, h2), (PLAIN_GAP, WIN_W, WIN_H));
        assert!((x2 + w2 / 2.0 - g.centre).abs() < 1e-9);
        // nothing to follow: no island at all (as on a Mac screen without a notch)
        assert_eq!(pill_width(&g, PillMode::Quiet), 0.0);
        assert_eq!(pill_width(&g, PillMode::Setup), PLAIN_PILL_W);
        // a taskbar docked at the top plays the menu bar
        let top_bar = win_geometry((0, 0, 1920, 1080), (0, 40, 1920, 1080), 1.0);
        assert_eq!(top_bar.top, 1080.0 - 40.0 - PLAIN_GAP);
        // a monitor that isn't at the origin of the virtual screen: its own coordinates
        let left = win_geometry((-1920, 0, 0, 1080), (-1920, 0, 0, 1032), 1.0);
        assert_eq!(left.centre, 960.0);
        // the cursor, physical and y down, read in those coordinates: on the pill
        let mut out = 0;
        let on_pill = win_cursor((1280, 9 + 15), (0, 0), 1.5, &g);
        assert!(hover_next(false, on_pill, &g, pill_width(&g, PillMode::Busy), (0.0, 0.0), &mut out));
        // beside it, and at the very top edge above it: not the pill
        assert!(!hover_next(false, win_cursor((300, 20), (0, 0), 1.5, &g), &g, g.pill_w, (0.0, 0.0), &mut out));
        assert!(!hover_next(false, win_cursor((1280, 0), (0, 0), 1.5, &g), &g, g.pill_w, (0.0, 0.0), &mut out));
        // a bad scale is read as 100%
        assert_eq!(win_geometry((0, 0, 1920, 1080), (0, 0, 1920, 1032), 0.0).primary_h, 1080.0);
    }

    #[test]
    fn hovering_the_pill_opens_it_and_leaving_the_panel_closes_it() {
        let g = notch_screen();
        let mut out = 0;
        // the menu bar beside the pill: nothing happens
        assert!(!hover_next(false, (300.0, 970.0), &g, g.pill_w, (0.0, 0.0), &mut out));
        // on the pill (at the very top of the screen too)
        assert!(hover_next(false, (756.0, 975.0), &g, g.pill_w, (0.0, 0.0), &mut out));
        assert!(hover_next(false, (756.0 + g.pill_w / 2.0, 982.0), &g, g.pill_w, (0.0, 0.0), &mut out));
        // below the pill is not the pill
        assert!(!hover_next(false, (756.0, 930.0), &g, g.pill_w, (0.0, 0.0), &mut out));
        // expanded: anywhere on the 360×200 panel keeps it open
        let panel = (360.0, 200.0);
        assert!(hover_next(true, (756.0 + 170.0, 800.0), &g, g.pill_w, panel, &mut out));
        assert_eq!(out, 0);
        // off the panel: one read of grace, closed on the second
        assert!(hover_next(true, (756.0, 700.0), &g, g.pill_w, panel, &mut out));
        assert!(!hover_next(true, (756.0, 700.0), &g, g.pill_w, panel, &mut out));
        // coming back in between resets the grace
        let mut out = 0;
        assert!(hover_next(true, (756.0, 700.0), &g, g.pill_w, panel, &mut out));
        assert!(hover_next(true, (756.0, 900.0), &g, g.pill_w, panel, &mut out));
        assert!(hover_next(true, (756.0, 700.0), &g, g.pill_w, panel, &mut out));
        // before the webview reported a size the pill itself counts
        let mut out = 0;
        assert!(hover_next(true, (756.0, 970.0), &g, g.pill_w, (0.0, 0.0), &mut out));
    }

    #[test]
    fn an_idle_island_is_only_the_notch() {
        let g = notch_screen();
        // the notch and the dim edge light's hairline round it (2026-10-21)
        assert_eq!(pill_width(&g, PillMode::Quiet), g.notch_w + 2.0 * SETUP_LINE);
        assert_eq!(pill_width(&g, PillMode::Busy), g.pill_w);
        let mut out = 0;
        // the menu bar right beside the notch (where the wings would be) stays the menu bar's
        let beside = (756.0 + g.notch_w / 2.0 + 20.0, 975.0);
        // a first launch takes hardly more room than the notch: a hairline for its
        // edge light; the menu bar beside it stays the menu bar's
        assert_eq!(pill_width(&g, PillMode::Setup), g.notch_w + 2.0 * SETUP_LINE);
        assert!(!hover_next(false, beside, &g, pill_width(&g, PillMode::Setup), (0.0, 0.0), &mut out));
        assert!(hover_next(false, (756.0, 982.0 - g.pill_h + 2.0), &g, pill_width(&g, PillMode::Setup), (0.0, 0.0), &mut out));
        // never below the notch (a full-screen app's top edge)
        assert!(!hover_next(false, (756.0, 982.0 - g.pill_h - 2.0), &g, pill_width(&g, PillMode::Setup), (0.0, 0.0), &mut out));
        let plain_g = geometry((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1055.0), 0.0, 0.0, 0.0, 1080.0);
        assert_eq!(pill_width(&plain_g, PillMode::Setup), PLAIN_PILL_W);
        assert!(!hover_next(false, beside, &g, pill_width(&g, PillMode::Quiet), (0.0, 0.0), &mut out));
        assert!(hover_next(false, beside, &g, pill_width(&g, PillMode::Busy), (0.0, 0.0), &mut out));
        // the notch itself opens it
        assert!(hover_next(false, (756.0, 975.0), &g, pill_width(&g, PillMode::Quiet), (0.0, 0.0), &mut out));
        // a screen without a notch has no idle target at all
        let plain = geometry((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1055.0), 0.0, 0.0, 0.0, 1080.0);
        assert_eq!(pill_width(&plain, PillMode::Quiet), 0.0);
        assert!(!hover_next(false, (960.0, 1040.0), &plain, pill_width(&plain, PillMode::Quiet), (0.0, 0.0), &mut out));
    }

    #[test]
    fn an_idle_feed_is_cleaned_too() {
        let account = |used: Option<f64>| IslandAccount {
            provider: Provider::Codex,
            label: "Work\nteam".into(),
            used,
            window_minutes: Some(300),
            resets_at: Some("2026-10-18T17:40:00Z".into()),
        };
        let recent = |id: &str| IslandRecent {
            session_id: id.into(),
            title: "t".repeat(300),
            label: "Work".into(),
            provider: Provider::Claude,
            at: 1,
        };
        let feed = IslandFeed {
            items: Vec::new(),
            idle: Some(IslandIdle {
                kind: IdleKind::Idle,
                accounts: vec![account(Some(140.0)), account(Some(f64::NAN)), account(None)]
                    .into_iter()
                    .chain((0..10).map(|_| account(Some(10.0))))
                    .collect(),
                recent: vec![recent("../x"), recent("a"), recent("b"), recent("c"), recent("d")],
            }),
        };
        assert!(feed.shows());
        let idle = clean(feed).idle.unwrap();
        assert_eq!(idle.accounts.len(), MAX_ACCOUNTS);
        assert_eq!(idle.accounts[0].used, Some(100.0));
        assert_eq!(idle.accounts[1].used, None);
        assert_eq!(idle.accounts[0].label, "Work team");
        assert_eq!(idle.recent.iter().map(|r| r.session_id.as_str()).collect::<Vec<_>>(), ["a", "b", "c"]);
        assert_eq!(idle.recent[0].title.chars().count(), 120);
        // the words lib/island.ts sends
        let v: IslandIdle = serde_json::from_value(serde_json::json!({"kind": "setup"})).unwrap();
        assert_eq!(v.kind, IdleKind::Setup);
        assert!(v.accounts.is_empty() && v.recent.is_empty());
        assert!(!IslandFeed::default().shows());
        // quiet = nothing followed and not a first launch
        let with = |kind| IslandFeed {
            items: Vec::new(),
            idle: Some(IslandIdle { kind, accounts: Vec::new(), recent: Vec::new() }),
        };
        assert_eq!(with(IdleKind::Idle).mode(), PillMode::Quiet);
        assert_eq!(with(IdleKind::Start).mode(), PillMode::Quiet);
        assert_eq!(with(IdleKind::Setup).mode(), PillMode::Setup);
        let mut busy = with(IdleKind::Setup);
        busy.items.push(item("s", IslandState::Running));
        assert_eq!(busy.mode(), PillMode::Busy);
    }

    #[test]
    fn a_feed_is_cleaned_before_it_is_shown() {
        let mut long = item("a-1", IslandState::Running);
        long.title = format!("line one\nline\ttwo {}", "x".repeat(300));
        long.reason = Some("<script>".into());
        let mut bad = item("../etc", IslandState::Error);
        bad.title = "bad id".into();
        let mut items = vec![long, bad];
        items.extend((0..50).map(|n| item(&format!("s{n}"), IslandState::NeedsYou)));
        let out = clean(IslandFeed { items, idle: None });
        assert_eq!(out.items.len(), MAX_ITEMS);
        let first = &out.items[0];
        assert!(first.title.starts_with("line one line two "));
        assert_eq!(first.title.chars().count(), 120);
        assert!(!first.title.contains('\n'));
        assert_eq!(first.reason, None);
        assert!(out.items.iter().all(|i| i.session_id != "../etc"));
        assert_eq!(out.items[1].reason.as_deref(), Some("running"));
    }

    #[test]
    fn states_travel_in_the_attention_layers_words() {
        let v = serde_json::to_value(item("x", IslandState::NeedsYou)).unwrap();
        assert_eq!(v["state"], "needs-you");
        let back: IslandItem = serde_json::from_value(
            serde_json::json!({"session_id": "x", "title": "t", "provider": "codex", "state": "error"}),
        )
        .unwrap();
        assert_eq!(back.state, IslandState::Error);
        assert_eq!(back.label, "");
        assert!(serde_json::from_value::<IslandItem>(
            serde_json::json!({"session_id": "x", "title": "t", "provider": "codex", "state": "idle"})
        )
        .is_err());
    }

    /// The island's capability is the minimum: hear its own events. No window,
    /// webview, emit or dialog permission, and it names its own window only.
    #[test]
    fn the_island_capability_is_minimal() {
        let cap: serde_json::Value = serde_json::from_str(include_str!("../capabilities/island.json")).unwrap();
        assert_eq!(cap["windows"], serde_json::json!([LABEL]));
        assert!(cap.get("webviews").is_none());
        assert_eq!(
            cap["permissions"],
            serde_json::json!(["core:event:allow-listen", "core:event:allow-unlisten"])
        );
        assert!(!crate::browser::is_pane_label(LABEL));
    }

    /// owner, 2026-12-08: a dark box the size of the window over the notch at
    /// launch. The window comes on screen once its page is up, or after a wait
    #[test]
    fn the_island_waits_for_its_page() {
        use std::time::Duration;
        assert!(super::page_shows(true, Some(Duration::ZERO)), "up");
        assert!(!super::page_shows(false, Some(Duration::from_millis(300))), "still loading");
        assert!(super::page_shows(false, Some(super::PAGE_WAIT)), "a page that never says so");
        assert!(super::page_shows(false, None), "nothing built here");
        let full = include_str!("island.rs");
        let src = &full[..full.find(concat!("#[cfg(test)]\nmod ", "tests {")).unwrap()];
        // both OSes: a new window waits again; neither shows it before the page
        assert_eq!(src.matches("page_new(app);").count(), 2);
        assert_eq!(src.matches("if !page_ready() {\n            return;\n        }").count(), 2);
        let mac = src.find("if !page_ready()").unwrap();
        assert!(mac < src.find(concat!("ns.orderFront", "Regardless();")).unwrap());
        let win = src.rfind("if !page_ready()").unwrap();
        assert!(win < src.rfind(concat!("let _ = w.", "show();")).unwrap());
    }
}
