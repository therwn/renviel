//! computer_use.rs's agent cursor on the desktop (docs/agents/agent-tools.md →
//! "Agent cursor", "Computer use"): a transparent window over the display
//! that holds the app the agent works, showing the same dot-arrow drawing
//! the in-app browser and the Device panel use (lib/agent-cursor-draw.ts,
//! mounted by components/ComputerUseCursor.tsx). It is never the person's
//! pointer and never takes a click, the keyboard or the foreground:
//! - macOS: `_setPreventsActivation`, a level above menus, all Spaces and
//!   full-screen ones, `setIgnoresMouseEvents`, `sharingType = none`;
//! - Windows: WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED |
//!   WS_EX_TRANSPARENT, shown with SetWindowPos(SWP_NOACTIVATE |
//!   SWP_SHOWWINDOW), WDA_EXCLUDEFROMCAPTURE.
//!
//! Why a Renviel webview and not native drawing: one drawing for every
//! surface on both OSes (theme, reduced motion, the pill's language), and the
//! indicator pill already proves the window kind on both. The window's native
//! id goes on `own_windows`, which `os::owner_at` skips, so the overlay never
//! reads as a window covering the app. A window snapshot is per window
//! (`screencapture -l`, PrintWindow), so the agent never sees the cursor.

use super::Display;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub const LABEL: &str = "cu-cursor";
/// a fresh window's page may not listen yet: its events are sent again this long
const WARMUP: Duration = Duration::from_secs(3);
/// the drawing hides itself after this long without an event (IDLE_MS)
const IDLE: Duration = Duration::from_secs(10);
/// Run before the page's own scripts in the overlay and the pill: the
/// window is see-through before anything paints (`html.tray-window` in
/// styles.css), not only once React mounted.
pub const CLEAR_FIRST: &str = "document.documentElement.classList.add('tray-window')";

/// The glide's time by distance, as the drawing's `glideMs` (agent-cursor.test.ts
/// checks the two agree): the action waits for the cursor to arrive.
pub fn glide_ms(dist: f64) -> u64 {
    (120.0 + dist * 0.5).clamp(160.0, 450.0) as u64
}

/// Where the overlay is and what it shows.
#[derive(Default)]
struct State {
    /// the display the overlay window covers now
    display: Option<Display>,
    /// the cursor's spot in the overlay's CSS px, and when it last moved
    at: Option<(f64, f64)>,
    last: Option<Instant>,
    /// when the window was made (its page may still be loading)
    built: Option<Instant>,
    /// one number per event; the page drops one it has seen (a re-send)
    seq: u64,
    /// bumped by every step and every hide: a late "take the window away" checks it
    gen: u64,
}

static STATE: Mutex<State> = Mutex::new(State { display: None, at: None, last: None, built: None, seq: 0, gen: 0 });

/// One step the person sees: `kind` is the drawing's event type (move, click,
/// type), `at` the global point (None: where the cursor is), `rect` the field
/// typed into (global), `verb` / `target` the pill's caption parts
/// (ComputerUseCursor builds "Clicking · Save" in the app's language).
pub struct Step<'a> {
    pub kind: &'static str,
    pub at: Option<(f64, f64)>,
    pub rect: Option<(f64, f64, f64, f64)>,
    pub verb: &'static str,
    pub target: &'a str,
}

#[derive(Serialize, Clone)]
struct Payload {
    seq: u64,
    ev: Value,
    verb: &'static str,
    target: String,
    lang: String,
}

/// The display holding `p` (global units), else the nearest one.
pub fn display_of(list: &[Display], p: (f64, f64)) -> Option<Display> {
    let inside = |d: &&Display| p.0 >= d.x && p.0 < d.x + d.w && p.1 >= d.y && p.1 < d.y + d.h;
    if let Some(d) = list.iter().find(inside) {
        return Some(*d);
    }
    let gap = |d: &Display| {
        let dx = (d.x - p.0).max(0.0).max(p.0 - (d.x + d.w));
        let dy = (d.y - p.1).max(0.0).max(p.1 - (d.y + d.h));
        dx * dx + dy * dy
    };
    list.iter().copied().min_by(|a, b| gap(a).total_cmp(&gap(b)))
}

/// A global point → the overlay page's CSS px on display `d`.
pub fn to_local(d: &Display, p: (f64, f64)) -> (f64, f64) {
    ((p.0 - d.x) / d.unit, (p.1 - d.y) / d.unit)
}

fn rect_local(d: &Display, r: (f64, f64, f64, f64)) -> (f64, f64, f64, f64) {
    let (x, y) = to_local(d, (r.0, r.1));
    (x, y, r.2 / d.unit, r.3 / d.unit)
}

fn window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    if let Some(w) = app.get_webview_window(LABEL) {
        return Some(w);
    }
    let built = tauri::WebviewWindowBuilder::new(app, LABEL, tauri::WebviewUrl::App("index.html".into()))
        // clear from the first paint: styles.css paints the body with the
        // theme's background until the page's own code adds `tray-window`,
        // and this window covers the whole display
        .initialization_script(CLEAR_FIRST)
        .title("Renviel")
        .inner_size(320.0, 240.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        // never key, never the foreground: the app the agent works keeps both
        .focusable(false)
        .focused(false)
        .visible(false)
        .build()
        .ok()?;
    STATE.lock().unwrap().built = Some(Instant::now());
    Some(built)
}

fn send(app: &AppHandle, ev: Value, verb: &'static str, target: &str) {
    let (seq, fresh) = {
        let mut st = STATE.lock().unwrap();
        st.seq += 1;
        (st.seq, st.built.map(|b| b + WARMUP))
    };
    let lang = super::settings().map(|s| s.language).unwrap_or_else(|| "system".into());
    let payload = Payload { seq, ev, verb, target: super::clean(target, 60), lang };
    let _ = app.emit_to(LABEL, "cu-cursor", payload.clone());
    // the page of a window made a moment ago may not hear it yet: say it again
    // until it surely loaded (it drops a number it has seen)
    if let Some(until) = fresh.filter(|u| Instant::now() < *u) {
        let app = app.clone();
        std::thread::spawn(move || {
            while Instant::now() < until {
                std::thread::sleep(Duration::from_millis(200));
                if STATE.lock().unwrap().seq != seq {
                    return;
                }
                let _ = app.emit_to(LABEL, "cu-cursor", payload.clone());
            }
        });
    }
}

/// Shows a step and returns once the cursor got there (the glide's time),
/// so the click lands after the person saw where. Nothing on failure: the
/// cursor is a picture, never a condition of the action.
pub fn act(app: &AppHandle, step: Step) {
    let point = step.at;
    let display = match point.or(step.rect.map(|r| (r.0 + r.2 / 2.0, r.1 + r.3 / 2.0))) {
        Some(p) => display_of(&super::os::displays(), p),
        // nothing of its own (typing without a known field): where it is
        None => STATE.lock().unwrap().display,
    };
    let Some(d) = display else { return };
    let Some(w) = window(app) else { return };
    let (moved_display, idle) = {
        let st = STATE.lock().unwrap();
        (st.display != Some(d), st.last.is_none_or(|t| t.elapsed() >= IDLE))
    };
    if moved_display {
        // the old spot is another display's: start afresh at the target
        if STATE.lock().unwrap().display.is_some() {
            send(app, json!({"type": "hide"}), "", "");
        }
        let Some(id) = super::os::present_cursor(app, &w, d) else { return };
        super::remember_own(id);
    }
    let local = point.map(|p| to_local(&d, p));
    let rect = step.rect.map(|r| rect_local(&d, r));
    let mut ev = json!({"type": step.kind});
    if let Some((x, y)) = local {
        ev["x"] = json!(x);
        ev["y"] = json!(y);
    }
    if let Some((x, y, w, h)) = rect {
        ev["rect"] = json!({"x": x, "y": y, "w": w, "h": h});
    }
    if step.kind == "type" && local.is_none() && rect.is_none() {
        // nowhere to outline and no point: a caption where the cursor is
        ev["type"] = json!("rest");
    }
    // where the drawing puts it (a field's left middle when only a rect is given)
    let target_pt = local.or(rect.map(|(x, y, _, h)| (x + 10.0, y + h / 2.0)));
    let wait = {
        let mut st = STATE.lock().unwrap();
        let from = if moved_display || idle { None } else { st.at };
        st.display = Some(d);
        st.gen += 1;
        st.last = Some(Instant::now());
        let wait = match (from, target_pt) {
            (Some(a), Some(b)) => glide_ms(((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt()),
            _ => 0,
        };
        if let Some(p) = target_pt {
            st.at = Some(p);
        }
        wait
    };
    send(app, ev, step.verb, step.target);
    let reduce = super::settings().is_some_and(|s| s.appearance.motion == "reduce");
    if wait > 0 && !reduce {
        std::thread::sleep(Duration::from_millis(wait + 16));
    }
}

/// Between steps: the arrow dims and the pill's dots pulse (only while shown).
pub fn rest(app: &AppHandle) {
    let shown = {
        let mut st = STATE.lock().unwrap();
        if st.display.is_some() {
            st.last = Some(Instant::now());
        }
        st.display.is_some()
    };
    if shown {
        send(app, json!({"type": "rest"}), "", "");
    }
}

/// The turn ended or Esc: the cursor fades, then the window goes (unless a
/// new step came meanwhile).
pub fn hide(app: &AppHandle) {
    let gen = {
        let mut st = STATE.lock().unwrap();
        if st.display.is_none() {
            return;
        }
        st.gen += 1;
        st.gen
    };
    send(app, json!({"type": "hide", "fade": true}), "", "");
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        {
            let mut st = STATE.lock().unwrap();
            if st.gen != gen {
                return;
            }
            st.display = None;
            st.at = None;
            st.last = None;
        }
        if let Some(w) = app.get_webview_window(LABEL) {
            super::os::hide_window(&app, &w);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(x: f64, y: f64, w: f64, h: f64, unit: f64) -> Display {
        Display { x, y, w, h, unit }
    }

    #[test]
    fn a_point_finds_its_display_and_its_css_px() {
        // macOS: points, a second display left of the main one
        let mac = [d(0.0, 0.0, 1512.0, 982.0, 1.0), d(-1920.0, -100.0, 1920.0, 1080.0, 1.0)];
        assert_eq!(display_of(&mac, (100.0, 100.0)), Some(mac[0]));
        let left = display_of(&mac, (-50.0, 0.0)).unwrap();
        assert_eq!(left, mac[1]);
        assert_eq!(to_local(&left, (-50.0, 0.0)), (1870.0, 100.0));
        // Windows: pixels, 150% on the second display
        let win = [d(0.0, 0.0, 1920.0, 1080.0, 1.0), d(1920.0, 0.0, 3840.0, 2160.0, 1.5)];
        let right = display_of(&win, (2220.0, 300.0)).unwrap();
        assert_eq!(to_local(&right, (2220.0, 300.0)), (200.0, 200.0));
        assert_eq!(rect_local(&right, (2220.0, 300.0, 300.0, 60.0)), (200.0, 200.0, 200.0, 40.0));
        // a point off every display goes to the nearest
        assert_eq!(display_of(&win, (9000.0, 10.0)), Some(win[1]));
        assert_eq!(display_of(&[], (0.0, 0.0)), None);
    }

    /// The display-sized overlay (and the pill) never
    /// paint the app's opaque background over the app the agent works
    #[test]
    fn the_windows_are_clear_before_the_first_paint() {
        assert!(CLEAR_FIRST.contains("classList.add('tray-window')"));
        let mine = include_str!("computer_cursor.rs");
        let pill = include_str!("computer_use.rs");
        for src in [mine, pill] {
            let at = src.find("WebviewWindowBuilder::new(app, LABEL").unwrap();
            assert!(src[at..at + 400].contains(".initialization_script(CLEAR_FIRST)") || src[at..at + 400].contains(".initialization_script(super::cursor::CLEAR_FIRST)"), "{}", &src[at..at + 400]);
        }
        let css = include_str!("../../src/styles.css");
        assert!(css.contains("html.tray-window body"));
    }

    #[test]
    fn the_glide_waits_as_long_as_the_drawing() {
        assert_eq!(glide_ms(0.0), 160);
        assert_eq!(glide_ms(200.0), 220);
        assert_eq!(glide_ms(5000.0), 450);
    }
}
