//! computer_use.rs on macOS: running apps (NSWorkspace), the element list and
//! presses (the Accessibility API), clicks and scrolling (CoreGraphics events
//! at the HID level), keys and typing (CoreGraphics events posted to the
//! app's process), the window's picture (window_capture.rs), and the
//! indicator window (never key, never activating, click-through).
//! Everything but the app list needs the Accessibility permission
//! (`AXIsProcessTrusted`); the picture needs Screen Recording.

use super::{AppId, KeySpec, Node, Shot};
use core_foundation::array::CFArray;
use core_foundation::base::{CFType, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::CFDictionary;
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::event::{CGEvent, CGEventFlags, CGEventTapLocation, CGEventType, CGMouseButton, EventField, ScrollEventUnit};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::{CGPoint, CGSize};
use std::ffi::c_void;
use std::time::{Duration, Instant};

type AXUIElementRef = *const c_void;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
    fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
    fn AXUIElementCopyAttributeValue(e: AXUIElementRef, attr: CFStringRef, value: *mut CFTypeRef) -> i32;
    fn AXUIElementSetAttributeValue(e: AXUIElementRef, attr: CFStringRef, value: CFTypeRef) -> i32;
    fn AXUIElementPerformAction(e: AXUIElementRef, action: CFStringRef) -> i32;
    fn AXUIElementSetMessagingTimeout(e: AXUIElementRef, seconds: f32) -> i32;
    fn AXValueGetValue(v: CFTypeRef, kind: u32, out: *mut c_void) -> bool;
    static kAXTrustedCheckOptionPrompt: CFStringRef;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
    fn CFRelease(cf: CFTypeRef);
}

const AX_POINT: u32 = 1;
const AX_SIZE: u32 = 2;
/// kAXValueCFRangeType
const AX_RANGE: u32 = 4;
/// elements looked at in one snapshot, and its time
const VISIT_CAP: usize = 4000;
const WALK_TIME: Duration = Duration::from_secs(4);

/// A retained Accessibility element; `press` = AXPress makes sense for it.
pub struct Handle {
    el: AXUIElementRef,
    press: bool,
}

// the Accessibility API may be called from any thread
unsafe impl Send for Handle {}

impl Drop for Handle {
    fn drop(&mut self) {
        if !self.el.is_null() {
            unsafe { CFRelease(self.el) };
        }
    }
}

fn s(x: &str) -> CFString {
    CFString::new(x)
}

fn attr(e: AXUIElementRef, name: &str) -> Option<CFType> {
    let mut v: CFTypeRef = std::ptr::null();
    let err = unsafe { AXUIElementCopyAttributeValue(e, s(name).as_concrete_TypeRef(), &mut v) };
    (err == 0 && !v.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(v) })
}

fn text(e: AXUIElementRef, name: &str) -> String {
    attr(e, name).and_then(|v| v.downcast::<CFString>()).map(|s| s.to_string()).unwrap_or_default()
}

fn point(e: AXUIElementRef) -> Option<(f64, f64)> {
    let v = attr(e, "AXPosition")?;
    let mut p = CGPoint::new(0.0, 0.0);
    unsafe { AXValueGetValue(v.as_CFTypeRef(), AX_POINT, &mut p as *mut CGPoint as *mut c_void) }.then_some((p.x, p.y))
}

/// The part of a text element's AXValue on screen (`AXVisibleCharacterRange`),
/// UTF-16 offset and length.
fn visible_range(e: AXUIElementRef) -> Option<(usize, usize)> {
    let v = attr(e, "AXVisibleCharacterRange")?;
    let mut r = core_foundation::base::CFRange { location: 0, length: 0 };
    let ok = unsafe { AXValueGetValue(v.as_CFTypeRef(), AX_RANGE, &mut r as *mut core_foundation::base::CFRange as *mut c_void) };
    (ok && r.location >= 0 && r.length >= 0).then_some((r.location as usize, r.length as usize))
}

fn size(e: AXUIElementRef) -> Option<(f64, f64)> {
    let v = attr(e, "AXSize")?;
    let mut z = CGSize::new(0.0, 0.0);
    unsafe { AXValueGetValue(v.as_CFTypeRef(), AX_SIZE, &mut z as *mut CGSize as *mut c_void) }.then_some((z.width, z.height))
}

pub fn trusted() -> bool {
    unsafe { AXIsProcessTrusted() }
}

pub fn ask_trust() {
    let key = unsafe { CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt) };
    let opts = CFDictionary::from_CFType_pairs(&[(key.as_CFType(), CFBoolean::true_value().as_CFType())]);
    unsafe { AXIsProcessTrustedWithOptions(opts.as_concrete_TypeRef() as *const c_void) };
}

pub fn screen_ok() -> bool {
    crate::window_capture::capture_permission()
}

pub fn ask_screen() {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGRequestScreenCaptureAccess() -> bool;
    }
    unsafe { CGRequestScreenCaptureAccess() };
}

/// The pid of the app owning the front-most window at global point `p` (the
/// window server's list, front to back; the Dock and menus count), looking
/// through the windows in `skip` (Renviel's pill and cursor overlay).
pub fn owner_at(p: (f64, f64), skip: &[u64]) -> Option<u32> {
    let list: Vec<_> = crate::window_capture::on_screen().into_iter().filter(|w| !skip.contains(&w.id)).collect();
    crate::window_capture::owner_in(&list, p)
}

/// The displays in global points (top-left origin, the window server's).
pub fn displays() -> Vec<super::Display> {
    use core_graphics::display::CGDisplay;
    CGDisplay::active_displays()
        .unwrap_or_default()
        .into_iter()
        .map(|id| {
            let b = CGDisplay::new(id).bounds();
            super::Display { x: b.origin.x, y: b.origin.y, w: b.size.width, h: b.size.height, unit: 1.0 }
        })
        .collect()
}

/// The app's focused element: its frame in global points and its name (title,
/// description or placeholder; never its value).
pub fn focused_frame(pid: u32) -> Option<((f64, f64, f64, f64), String)> {
    let app = unsafe { AXUIElementCreateApplication(pid as i32) };
    if app.is_null() {
        return None;
    }
    let _g = Handle { el: app, press: false };
    unsafe { AXUIElementSetMessagingTimeout(app, 0.5) };
    let f = attr(app, "AXFocusedUIElement")?;
    let e = f.as_CFTypeRef() as AXUIElementRef;
    let (x, y) = point(e)?;
    let (w, h) = size(e)?;
    let name = ["AXTitle", "AXDescription", "AXPlaceholderValue"].into_iter().map(|a| text(e, a)).find(|t| !t.trim().is_empty()).unwrap_or_default();
    Some(((x, y, w, h), super::clean(&name, 40)))
}

/// The pid of the app whose window is in front (the window server's order).
pub fn front_pid() -> Option<u32> {
    crate::window_capture::on_screen()
        .into_iter()
        .find(|w| w.layer == 0 && w.alpha > 0.0 && w.width >= 40.0 && w.height >= 30.0)
        .map(|w| w.pid)
}

/// Apps that show a window, with their bundle ids.
pub fn apps() -> Vec<AppId> {
    use objc2_app_kit::{NSApplicationActivationPolicy, NSWorkspace};
    let windows = crate::window_capture::on_screen();
    let front = front_pid();
    let with_window = |pid: u32| windows.iter().any(|w| w.pid == pid && w.layer == 0 && w.width >= 40.0);
    let ws = NSWorkspace::sharedWorkspace();
    let mut out = Vec::new();
    for app in ws.runningApplications().iter() {
        if app.activationPolicy() != NSApplicationActivationPolicy::Regular {
            continue;
        }
        let pid = app.processIdentifier() as u32;
        if !with_window(pid) {
            continue;
        }
        let name = app.localizedName().map(|n| n.to_string()).unwrap_or_default();
        let bundle = app.bundleIdentifier().map(|b| b.to_string()).unwrap_or_else(|| format!("pid:{pid}"));
        out.push(AppId { pid, name: super::clean(&name, 60), bundle, front: Some(pid) == front });
    }
    out
}

/// Brings the app forward: AppKit's activation, else the Accessibility
/// `AXFrontmost` attribute.
pub fn focus(pid: u32) -> Result<(), String> {
    use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};
    if front_pid() == Some(pid) {
        return Ok(());
    }
    if let Some(app) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid as i32) {
        app.activateWithOptions(NSApplicationActivationOptions::ActivateAllWindows);
    }
    std::thread::sleep(Duration::from_millis(150));
    if front_pid() != Some(pid) {
        let el = unsafe { AXUIElementCreateApplication(pid as i32) };
        if !el.is_null() {
            unsafe {
                AXUIElementSetAttributeValue(el, s("AXFrontmost").as_concrete_TypeRef(), CFBoolean::true_value().as_CFTypeRef());
                CFRelease(el);
            }
        }
    }
    Ok(())
}

/// Roles the agent can act on, and those AXPress works for.
fn actionable(role: &str) -> (bool, bool) {
    match role {
        "AXButton" | "AXCheckBox" | "AXRadioButton" | "AXMenuItem" | "AXMenuButton" | "AXPopUpButton" | "AXLink" | "AXDisclosureTriangle"
        | "AXMenuBarItem" | "AXIncrementor" | "AXColorWell" | "AXSegmentedControl" => (true, true),
        "AXTextField" | "AXTextArea" | "AXComboBox" | "AXSlider" | "AXCell" | "AXRow" | "AXTab" | "AXSearchField" | "AXImage" => (true, false),
        _ => (false, false),
    }
}

/// The app's front window as an element list.
pub fn snapshot(pid: u32) -> Result<Shot, String> {
    let app = unsafe { AXUIElementCreateApplication(pid as i32) };
    if app.is_null() {
        return Err("the app couldn't be read".into());
    }
    let _app_guard = Handle { el: app, press: false };
    unsafe { AXUIElementSetMessagingTimeout(app, 1.0) };
    let window = attr(app, "AXFocusedWindow")
        .or_else(|| attr(app, "AXMainWindow"))
        .or_else(|| {
            attr(app, "AXWindows")
                .and_then(|w| w.downcast::<CFArray>())
                .and_then(|a| a.iter().next().map(|first| unsafe { CFType::wrap_under_get_rule(*first as CFTypeRef) }))
        })
        .ok_or("the app has no window to read")?;
    let win = window.as_CFTypeRef() as AXUIElementRef;
    let origin = point(win).unwrap_or((0.0, 0.0));
    let wsize = size(win).unwrap_or((0.0, 0.0));
    let mut nodes = Vec::new();
    let mut refs = Vec::new();
    let mut stack: Vec<(CFType, u16)> = vec![(window.clone(), 0)];
    let start = Instant::now();
    let mut visited = 0usize;
    while let Some((el, depth)) = stack.pop() {
        visited += 1;
        if visited > VISIT_CAP || start.elapsed() > WALK_TIME || nodes.len() >= super::MAX_NODES * 2 {
            break;
        }
        let e = el.as_CFTypeRef() as AXUIElementRef;
        let role = text(e, "AXRole");
        let subrole = text(e, "AXSubrole");
        let secure = subrole == "AXSecureTextField";
        let title = text(e, "AXTitle");
        let desc = text(e, "AXDescription");
        // a password field's value is never read
        let value = if secure { String::new() } else { attr(e, "AXValue").and_then(|v| v.downcast::<CFString>()).map(|s| s.to_string()).unwrap_or_default() };
        let label = [title, desc, value].into_iter().find(|t| !t.trim().is_empty()).unwrap_or_default();
        let (act, press) = actionable(&role);
        let frame = match (point(e), size(e)) {
            (Some((x, y)), Some((w, h))) => (x - origin.0, y - origin.1, w, h),
            _ => (0.0, 0.0, 0.0, 0.0),
        };
        let visible = frame.2 > 1.0 && frame.3 > 1.0;
        let shown_role = if secure { "AXSecureTextField".to_string() } else { role.clone() };
        if act && visible {
            let kept = unsafe { CFRetain(e) };
            refs.push((frame, Handle { el: kept, press }));
            nodes.push(Node { role: shown_role, label: super::clean(&label, 120), frame, depth, actionable: true });
        } else if !label.trim().is_empty() && matches!(role.as_str(), "AXStaticText" | "AXHeading" | "AXWindow" | "AXGroup" | "AXTable" | "AXList" | "AXToolbar" | "AXTabGroup" | "AXSheet" | "AXDialog") {
            nodes.push(Node { role: shown_role, label: super::clean(&label, 160), frame, depth, actionable: false });
        }
        if let Some(children) = attr(e, "AXChildren").and_then(|c| c.downcast::<CFArray>()) {
            let kids: Vec<CFType> = children.iter().map(|c| unsafe { CFType::wrap_under_get_rule(*c as CFTypeRef) }).collect();
            for k in kids.into_iter().rev() {
                stack.push((k, depth.saturating_add(1)));
            }
        }
    }
    Ok(Shot { origin, size: wsize, nodes, refs })
}

/// A picture of the app's front window.
pub fn window_png(pid: u32) -> Option<Vec<u8>> {
    let id = crate::window_capture::on_screen().into_iter().find(|w| w.pid == pid && w.layer == 0 && w.width >= 40.0)?.id;
    crate::window_capture::png_of(id)
}

pub fn press(h: &Handle) -> bool {
    h.press && unsafe { AXUIElementPerformAction(h.el, s("AXPress").as_concrete_TypeRef()) } == 0
}

fn source() -> Result<CGEventSource, String> {
    CGEventSource::new(CGEventSourceStateID::HIDSystemState).map_err(|_| "no event source".to_string())
}

pub fn click(p: (f64, f64), right: bool, double: bool) -> Result<(), String> {
    let at = CGPoint::new(p.0, p.1);
    let (down, up, button) = if right {
        (CGEventType::RightMouseDown, CGEventType::RightMouseUp, CGMouseButton::Right)
    } else {
        (CGEventType::LeftMouseDown, CGEventType::LeftMouseUp, CGMouseButton::Left)
    };
    let mv = CGEvent::new_mouse_event(source()?, CGEventType::MouseMoved, at, button).map_err(|_| "no event")?;
    mv.post(CGEventTapLocation::HID);
    std::thread::sleep(Duration::from_millis(30));
    for n in 1..=(if double { 2 } else { 1 }) {
        for kind in [down, up] {
            let ev = CGEvent::new_mouse_event(source()?, kind, at, button).map_err(|_| "no event")?;
            ev.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, n);
            ev.post(CGEventTapLocation::HID);
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    Ok(())
}

pub fn scroll(p: (f64, f64), lines: i32) -> Result<(), String> {
    let at = CGPoint::new(p.0, p.1);
    let mv = CGEvent::new_mouse_event(source()?, CGEventType::MouseMoved, at, CGMouseButton::Left).map_err(|_| "no event")?;
    mv.post(CGEventTapLocation::HID);
    std::thread::sleep(Duration::from_millis(30));
    // a positive wheel delta scrolls up
    let ev = CGEvent::new_scroll_event(source()?, ScrollEventUnit::LINE, 1, -lines, 0, 0).map_err(|_| "no event")?;
    ev.post(CGEventTapLocation::HID);
    Ok(())
}

/// Keys and typing go to the allowed app's process (`CGEventPostToPid`), not
/// the HID stream: there they reach whatever holds the keyboard, which can be
/// another app's panel above the window `front_pid` sees (a launcher opened
/// by a key like ⌥Space), and fire other apps' global hotkeys.
/// Not yet run against a real app (the agent's shell had no
/// Accessibility grant): whether post-to-pid reaches Chromium/Electron text
/// fields and apps whose key window isn't the main one is unchecked, and a
/// miss is silent. `real_keys_reach_the_app` below is the check; the steps
/// are in docs/agents/agent-tools.md, Computer use.
pub fn type_text(pid: u32, t: &str) -> Result<(), String> {
    let units: Vec<u16> = t.encode_utf16().collect();
    for chunk in units.chunks(16) {
        for down in [true, false] {
            let ev = CGEvent::new_keyboard_event(source()?, 0, down).map_err(|_| "no event")?;
            ev.set_string_from_utf16_unchecked(chunk);
            ev.post_to_pid(pid as i32);
        }
        std::thread::sleep(Duration::from_millis(8));
    }
    Ok(())
}

/// The US-layout key code of a key (where it sits on the keyboard).
pub fn keycode(key: &str) -> Option<u16> {
    Some(match key {
        "enter" => 36,
        "tab" => 48,
        "space" => 49,
        "backspace" => 51,
        "escape" => 53,
        "delete" => 117,
        "home" => 115,
        "end" => 119,
        "pageup" => 116,
        "pagedown" => 121,
        "left" => 123,
        "right" => 124,
        "down" => 125,
        "up" => 126,
        "f1" => 122,
        "f2" => 120,
        "f3" => 99,
        "f4" => 118,
        "f5" => 96,
        "f6" => 97,
        "f7" => 98,
        "f8" => 100,
        "f9" => 101,
        "f10" => 109,
        "f11" => 103,
        "f12" => 111,
        k if k.chars().count() == 1 => {
            let c = k.chars().next()?;
            const MAP: &[(char, u16)] = &[
                ('a', 0), ('s', 1), ('d', 2), ('f', 3), ('h', 4), ('g', 5), ('z', 6), ('x', 7), ('c', 8), ('v', 9), ('b', 11), ('q', 12),
                ('w', 13), ('e', 14), ('r', 15), ('y', 16), ('t', 17), ('1', 18), ('2', 19), ('3', 20), ('4', 21), ('6', 22), ('5', 23),
                ('=', 24), ('9', 25), ('7', 26), ('-', 27), ('8', 28), ('0', 29), (']', 30), ('o', 31), ('u', 32), ('[', 33), ('i', 34),
                ('p', 35), ('l', 37), ('j', 38), ('\'', 39), ('k', 40), (';', 41), ('\\', 42), (',', 43), ('/', 44), ('n', 45), ('m', 46),
                ('.', 47), ('`', 50),
            ];
            MAP.iter().find(|(m, _)| *m == c.to_ascii_lowercase())?.1
        }
        _ => return None,
    })
}

/// A key to the allowed app's process, like `type_text`.
pub fn key(pid: u32, k: &KeySpec) -> Result<(), String> {
    let code = keycode(&k.key).ok_or_else(|| format!("no key code for {}", k.key))?;
    let mut flags = CGEventFlags::CGEventFlagNull;
    if k.cmd {
        flags |= CGEventFlags::CGEventFlagCommand;
    }
    if k.ctrl {
        flags |= CGEventFlags::CGEventFlagControl;
    }
    if k.alt {
        flags |= CGEventFlags::CGEventFlagAlternate;
    }
    if k.shift {
        flags |= CGEventFlags::CGEventFlagShift;
    }
    if matches!(k.key.as_str(), "left" | "right" | "up" | "down" | "home" | "end" | "pageup" | "pagedown" | "delete") {
        flags |= CGEventFlags::CGEventFlagSecondaryFn;
    }
    if matches!(k.key.as_str(), "left" | "right" | "up" | "down") {
        flags |= CGEventFlags::CGEventFlagNumericPad;
    }
    for down in [true, false] {
        let ev = CGEvent::new_keyboard_event(source()?, code, down).map_err(|_| "no event")?;
        ev.set_flags(flags);
        ev.post_to_pid(pid as i32);
        std::thread::sleep(Duration::from_millis(15));
    }
    Ok(())
}

/// The app's focused element is a password field.
pub fn focused_secure(pid: u32) -> bool {
    let app = unsafe { AXUIElementCreateApplication(pid as i32) };
    if app.is_null() {
        return false;
    }
    let _g = Handle { el: app, press: false };
    attr(app, "AXFocusedUIElement").is_some_and(|f| text(f.as_CFTypeRef() as AXUIElementRef, "AXSubrole") == "AXSecureTextField")
}

// ---- a window's text (window_text.rs) ----------------------------------------

/// The text elements of app `pid`'s window shown at `frame` (global points,
/// the window server's) and titled `title`, depth first: the window snapshot's
/// text attachment. A password field's value is never asked for, nor are its
/// children walked. `Err("permission")` without Accessibility, `Err("none")`
/// when none of the app's windows is surely the captured one
/// (`window_text::pick_window`). Every element gets a short messaging
/// timeout, so a busy app can't hold the walk much past `WALK_TIME`. Each
/// element with text, the window and its scroll areas carry their frame, a
/// long value its `AXVisibleCharacterRange`, so `extract` keeps only what is
/// on screen.
pub fn window_text(pid: u32, _id: u64, frame: crate::window_text::Frame, title: &str) -> Result<Vec<crate::window_text::TextNode>, String> {
    use crate::window_text::{is_long, pick_window, TextNode, MAX_NODES};
    if !trusted() {
        return Err("permission".into());
    }
    let app = unsafe { AXUIElementCreateApplication(pid as i32) };
    if app.is_null() {
        return Err("none".into());
    }
    let _app_guard = Handle { el: app, press: false };
    // seconds one AX call into the app may take
    const ELEMENT_TIMEOUT: f32 = 0.5;
    unsafe { AXUIElementSetMessagingTimeout(app, ELEMENT_TIMEOUT) };
    let windows: Vec<CFType> = attr(app, "AXWindows")
        .and_then(|w| w.downcast::<CFArray>())
        .map(|a| a.iter().map(|w| unsafe { CFType::wrap_under_get_rule(*w as CFTypeRef) }).collect())
        .unwrap_or_default();
    let cands: Vec<(String, crate::window_text::Frame)> = windows
        .iter()
        .map(|w| {
            let e = w.as_CFTypeRef() as AXUIElementRef;
            unsafe { AXUIElementSetMessagingTimeout(e, ELEMENT_TIMEOUT) };
            let (x, y) = point(e).unwrap_or((f64::NAN, f64::NAN));
            let (wd, ht) = size(e).unwrap_or((f64::NAN, f64::NAN));
            (text(e, "AXTitle"), (x, y, wd, ht))
        })
        .collect();
    // never the focused window instead: it may be one the person didn't pick
    let window = pick_window(&cands, title, frame).map(|i| windows[i].clone()).ok_or("none")?;
    let mut out = Vec::new();
    let mut stack: Vec<(CFType, u16)> = vec![(window, 0)];
    let start = Instant::now();
    let mut visited = 0usize;
    while let Some((el, depth)) = stack.pop() {
        visited += 1;
        if visited > VISIT_CAP * 2 || start.elapsed() > WALK_TIME || out.len() >= MAX_NODES {
            break;
        }
        let e = el.as_CFTypeRef() as AXUIElementRef;
        // the app element's timeout isn't its children's: each gets its own,
        // or a busy app holds every call for the system's default (~6 s)
        unsafe { AXUIElementSetMessagingTimeout(e, ELEMENT_TIMEOUT) };
        let role = text(e, "AXRole");
        let secure = text(e, "AXSubrole") == "AXSecureTextField" || role == "AXSecureTextField";
        if secure {
            // the field itself is noted (so its depth closes it); nothing of it is read
            out.push(TextNode { depth, role, secure: true, ..Default::default() });
            continue;
        }
        let name = [text(e, "AXTitle"), text(e, "AXDescription")].into_iter().find(|t| !t.trim().is_empty()).unwrap_or_default();
        // only text values: a checkbox's number or a slider's position is no text
        let value = attr(e, "AXValue").and_then(|v| v.downcast::<CFString>()).map(|s| s.to_string()).unwrap_or_default();
        // the window and its scroll areas bound what shows (window_text::extract)
        let clips = depth == 0 || role == "AXScrollArea";
        let has_text = !name.trim().is_empty() || !value.trim().is_empty();
        let frame = if clips || has_text { point(e).zip(size(e)).map(|((x, y), (w, h))| (x, y, w, h)) } else { None };
        // a text view's value is all of it (a terminal's scrollback): the part on screen
        let visible = if is_long(&value) { visible_range(e) } else { None };
        out.push(TextNode { depth, role, name, value, frame, clips, visible, ..Default::default() });
        if let Some(children) = attr(e, "AXChildren").and_then(|c| c.downcast::<CFArray>()) {
            let kids: Vec<CFType> = children.iter().map(|c| unsafe { CFType::wrap_under_get_rule(*c as CFTypeRef) }).collect();
            for k in kids.into_iter().rev() {
                stack.push((k, depth.saturating_add(1)));
            }
        }
    }
    Ok(out)
}

// ---- the indicator window ----------------------------------------------------

fn ns_window(w: &tauri::WebviewWindow) -> Option<&objc2_app_kit::NSWindow> {
    let raw = w.ns_window().ok()?;
    if raw.is_null() {
        return None;
    }
    Some(unsafe { &*(raw as *const objc2_app_kit::NSWindow) })
}

/// What the pill and the cursor overlay share: never key, never activating
/// Renviel (the app in front keeps the keyboard), at `level` on every Space,
/// click-through, left out of screen captures and sharing.
fn float(ns: &objc2_app_kit::NSWindow, level: isize, full_screen: bool) {
    use objc2::runtime::{Bool, Sel};
    use objc2::{msg_send, sel};
    use objc2_app_kit::{NSWindowCollectionBehavior, NSWindowSharingType};
    let set: Sel = sel!(_setPreventsActivation:);
    let can: Bool = unsafe { msg_send![ns, respondsToSelector: set] };
    if can.as_bool() {
        let _: () = unsafe { msg_send![ns, _setPreventsActivation: Bool::YES] };
    }
    ns.setLevel(level);
    let mut behaviour = NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::Stationary | NSWindowCollectionBehavior::IgnoresCycle;
    if full_screen {
        behaviour |= NSWindowCollectionBehavior::FullScreenAuxiliary;
    }
    ns.setCollectionBehavior(behaviour);
    ns.setHasShadow(false);
    ns.setIgnoresMouseEvents(true);
    ns.setSharingType(NSWindowSharingType::None);
}

/// The screen of display `d` (global points; None or no match: the primary,
/// the one with the menu bar) and the primary's height (Cocoa's y is from
/// the primary's bottom).
fn screen_of(mtm: objc2::MainThreadMarker, d: Option<super::Display>) -> Option<(objc2::rc::Retained<objc2_app_kit::NSScreen>, f64)> {
    let screens = objc2_app_kit::NSScreen::screens(mtm);
    let primary_h = screens.firstObject()?.frame().size.height;
    let found = d.and_then(|d| {
        screens.iter().find(|s| {
            let f = s.frame();
            let top = primary_h - (f.origin.y + f.size.height);
            (f.origin.x - d.x).abs() < 1.0 && (top - d.y).abs() < 1.0
        })
    });
    Some((found.or_else(|| screens.firstObject())?, primary_h))
}

/// Runs `f` on the main thread and waits (at most a second) for its result.
fn on_main<T: Send + 'static>(app: &tauri::AppHandle, f: impl FnOnce() -> Option<T> + Send + 'static) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .ok()?;
    rx.recv_timeout(Duration::from_secs(1)).ok().flatten()
}

/// The pill at the top centre of the display holding the app the agent works
/// (`d`; else the primary display, the menu bar's), below the menu bar. Its
/// window number comes back for `owner_at` to look through.
pub fn present_indicator(app: &tauri::AppHandle, w: &tauri::WebviewWindow, width: f64, height: f64, d: Option<super::Display>) -> Option<u64> {
    use objc2_app_kit::NSStatusWindowLevel;
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    let w = w.clone();
    on_main(app, move || {
        let ns = ns_window(&w)?;
        // over a full-screen app too: the pill names the app and says when Esc works
        float(ns, NSStatusWindowLevel, true);
        if let Some((screen, _)) = objc2::MainThreadMarker::new().and_then(|m| screen_of(m, d)) {
            let vf = screen.visibleFrame();
            let x = vf.origin.x + (vf.size.width - width) / 2.0;
            let y = vf.origin.y + vf.size.height - height - 8.0;
            ns.setFrame_display(NSRect::new(NSPoint::new(x, y), NSSize::new(width, height)), true);
        }
        ns.orderFrontRegardless();
        Some(ns.windowNumber() as u64)
    })
}

/// The cursor overlay over the whole of display `d`, above menus (the agent
/// may press a menu item), on full-screen Spaces too. Its window number comes
/// back for `owner_at` to look through.
pub fn present_cursor(app: &tauri::AppHandle, w: &tauri::WebviewWindow, d: super::Display) -> Option<u64> {
    use objc2_app_kit::NSPopUpMenuWindowLevel;
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    let w = w.clone();
    on_main(app, move || {
        let ns = ns_window(&w)?;
        float(ns, NSPopUpMenuWindowLevel + 1, true);
        let (_, primary_h) = screen_of(objc2::MainThreadMarker::new()?, Some(d))?;
        // global top-left → Cocoa's bottom-left
        let y = primary_h - (d.y + d.h);
        ns.setFrame_display(NSRect::new(NSPoint::new(d.x, y), NSSize::new(d.w, d.h)), true);
        ns.orderFrontRegardless();
        Some(ns.windowNumber() as u64)
    })
}

/// The pill or the cursor overlay goes off screen.
pub fn hide_window(app: &tauri::AppHandle, w: &tauri::WebviewWindow) {
    let w = w.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(ns) = ns_window(&w) {
            ns.orderOut(None);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Keyboard events go to the allowed app's process,
    /// never the HID stream (another app's panel or global hotkey)
    #[test]
    fn keys_and_typing_go_to_the_apps_process() {
        let src = include_str!("computer_mac.rs");
        let body = |name: &str| {
            let start = src.find(&format!("pub fn {name}(")).unwrap();
            let end = start + src[start..].find("
}
").unwrap();
            &src[start..end]
        };
        for f in ["key", "type_text"] {
            assert!(body(f).contains(".post_to_pid(pid"), "{f}");
            assert!(!body(f).contains("CGEventTapLocation"), "{f} posts at a tap");
        }
    }

    #[test]
    fn keys_have_codes() {
        assert_eq!(keycode("a"), Some(0));
        assert_eq!(keycode("enter"), Some(36));
        assert_eq!(keycode("left"), Some(123));
        assert_eq!(keycode("€"), None);
    }

    /// On this Mac: the app list reads and a window's picture is taken (no
    /// Accessibility needed for these). `cargo test real_computer_apps -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_computer_apps() {
        let list = apps();
        eprintln!("{list:#?}");
        assert!(!list.is_empty());
        eprintln!("front: {:?}, accessibility: {}", front_pid(), trusted());
    }

    fn cmd(key: &str) -> KeySpec {
        KeySpec { cmd: true, ctrl: false, alt: false, shift: false, key: key.into() }
    }

    /// `wanted` names this app: its name or its bundle id, any case.
    fn same_app(wanted: &str, name: &str, bundle: &str) -> bool {
        let w = wanted.trim();
        !w.is_empty() && (name.eq_ignore_ascii_case(w) || bundle.eq_ignore_ascii_case(w))
    }

    /// Pids of the regular apps named `wanted` that are running at all:
    /// NSWorkspace's list, so an app that is hidden, minimized, on another
    /// Space, in full screen or without a window counts (`apps()` lists only
    /// apps with a window on screen).
    fn running_pids(wanted: &str) -> Vec<u32> {
        use objc2_app_kit::{NSApplicationActivationPolicy, NSWorkspace};
        NSWorkspace::sharedWorkspace()
            .runningApplications()
            .iter()
            .filter(|a| a.activationPolicy() == NSApplicationActivationPolicy::Regular)
            .filter(|a| {
                let name = a.localizedName().map(|n| n.to_string()).unwrap_or_default();
                let bundle = a.bundleIdentifier().map(|b| b.to_string()).unwrap_or_default();
                same_app(wanted, &name, &bundle)
            })
            .map(|a| a.processIdentifier() as u32)
            .collect()
    }

    /// A string attribute of the app's focused element; None when the app
    /// shows no focused element or it has no such string.
    fn focused_text(pid: u32, name: &str) -> Option<String> {
        let app = unsafe { AXUIElementCreateApplication(pid as i32) };
        if app.is_null() {
            return None;
        }
        let _g = Handle { el: app, press: false };
        let f = attr(app, "AXFocusedUIElement")?;
        attr(f.as_CFTypeRef() as AXUIElementRef, name).and_then(|v| v.downcast::<CFString>()).map(|s| s.to_string())
    }

    /// Chromium (Electron) builds its accessibility tree only when asked;
    /// this is the attribute a screen reader sets. It stays on until the app quits.
    fn ask_for_ax_tree(pid: u32) {
        let app = unsafe { AXUIElementCreateApplication(pid as i32) };
        if !app.is_null() {
            unsafe {
                AXUIElementSetAttributeValue(app, s("AXManualAccessibility").as_concrete_TypeRef(), CFBoolean::true_value().as_CFTypeRef());
                CFRelease(app);
            }
        }
    }

    /// What `real_keys_reach_the_app` saw after each step.
    struct Seen {
        /// the focused field's AXValue after `type_text`
        typed: Option<String>,
        /// the focused field's AXSelectedText after ⌘A through `key`
        selected: Option<String>,
        /// the file just before ⌘S, and 2 s after
        before_save: String,
        after_save: String,
    }

    /// Judges each step on its own, so a failure says whether typing
    /// (`type_text`) or keys (`key`) did not arrive. A file that already held
    /// the marker before ⌘S was autosaved, so it can't show ⌘S; then ⌘A is
    /// the only proof for keys.
    fn judge(marker: &str, seen: &Seen) -> Result<Vec<String>, String> {
        let m = marker.trim_end();
        let mut notes = Vec::new();
        let saved_by_cmd_s = !seen.before_save.contains(m) && seen.after_save.contains(m);
        match &seen.typed {
            Some(v) if v.contains(m) => notes.push("typing: the focused field holds the marker".to_string()),
            Some(v) => return Err(format!("typing (type_text) did not arrive: the focused field holds {v:?}")),
            None if seen.after_save.contains(m) => notes.push("typing: the field can't be read, the file holds the marker".to_string()),
            None => {
                return Err("typing (type_text) not shown: the focused field can't be read and the file lacks the marker \
                            (if ⌘S was lost too, the file can't tell)"
                    .to_string())
            }
        }
        match &seen.selected {
            Some(sel) if sel.contains(m) => notes.push("keys: ⌘A selected the typed text".to_string()),
            Some(sel) => return Err(format!("keys (key) did not arrive: after ⌘A the selection is {sel:?}")),
            None if saved_by_cmd_s => notes.push("keys: the selection can't be read, ⌘S wrote the file".to_string()),
            None => {
                return Err("keys (key) not shown: the selection can't be read and the file did not change on ⌘S".to_string())
            }
        }
        if saved_by_cmd_s {
            notes.push("saving: ⌘S wrote the marker".to_string());
        } else if seen.before_save.contains(m) {
            notes.push("saving: the app autosaved before ⌘S, so the file can't show ⌘S".to_string());
        } else {
            return Err("⌘S (key) did not save: the file lacks the marker, though typing and ⌘A arrived".to_string());
        }
        Ok(notes)
    }

    #[test]
    fn same_app_by_name_or_bundle() {
        assert!(same_app("textedit", "TextEdit", "com.apple.TextEdit"));
        assert!(same_app("com.apple.textedit", "TextEdit", "com.apple.TextEdit"));
        assert!(!same_app("Text", "TextEdit", "com.apple.TextEdit"));
        assert!(!same_app("", "", ""));
    }

    /// "was it running" comes from every running app, not
    /// `apps()` (windows on screen only), or the check would quit the
    /// person's own hidden or minimized app
    #[test]
    fn real_check_leaves_a_running_app_open() {
        let src = include_str!("computer_mac.rs");
        // split, so these lines don't find themselves
        let start = src.find(concat!("fn real_keys", "_reach_the_app() {")).unwrap();
        let line = src[start..].lines().find(|l| l.contains(concat!("let was", "_running ="))).unwrap();
        assert!(line.contains("running_pids(") && !line.contains("apps()"), "{line}");
    }

    /// A failure names typing or keys, not both at once
    #[test]
    fn judge_tells_typing_from_keys() {
        let m = "rv-cu 1 ğ ";
        let seen = |typed: Option<&str>, selected: Option<&str>, before: &str, after: &str| Seen {
            typed: typed.map(String::from),
            selected: selected.map(String::from),
            before_save: before.into(),
            after_save: after.into(),
        };
        let full = "rv-cu 1 ğ başla\n";
        assert!(judge(m, &seen(Some(full), Some(full), "başla\n", full)).is_ok());
        let e = judge(m, &seen(Some("başla\n"), Some("başla\n"), "başla\n", "başla\n")).unwrap_err();
        assert!(e.starts_with("typing (type_text) did not arrive"), "{e}");
        let e = judge(m, &seen(Some(full), Some(""), "başla\n", "başla\n")).unwrap_err();
        assert!(e.starts_with("keys (key) did not arrive"), "{e}");
        let e = judge(m, &seen(Some(full), Some(full), "başla\n", "başla\n")).unwrap_err();
        assert!(e.starts_with("⌘S (key) did not save"), "{e}");
        // autosave: the file can't show ⌘S, ⌘A still proves keys
        let notes = judge(m, &seen(Some(full), Some(full), full, full)).unwrap();
        assert!(notes.iter().any(|n| n.contains("autosaved")));
        assert!(judge(m, &seen(Some(full), None, full, full)).unwrap_err().starts_with("keys (key) not shown"));
        // nothing readable: the file alone, when it changed on ⌘S
        assert!(judge(m, &seen(None, None, "başla\n", full)).is_ok());
        assert!(judge(m, &seen(None, None, "başla\n", "başla\n")).unwrap_err().starts_with("typing (type_text) not shown"));
    }

    /// On this Mac, with the terminal that runs it allowed under Privacy &
    /// Security → Accessibility: opens a scratch text file in an app, types
    /// into it (`type_text`), reads the focused field back (AXValue), selects
    /// all with ⌘A (`key`) and reads the selection (AXSelectedText), saves
    /// with ⌘S and reads the file from disk, each step judged on its own
    /// (`judge`). `RENVIEL_CU_APP` names the app by name or bundle id
    /// (default TextEdit; Cursor for an Electron one, where it asks for the
    /// accessibility tree with AXManualAccessibility if the field can't be
    /// read). An app that was running before (even hidden, minimized or
    /// windowless) is left open; one it started is quit. Steps in
    /// docs/agents/agent-tools.md, Computer use.
    /// `cargo test real_keys_reach_the_app -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_keys_reach_the_app() {
        let app = std::env::var("RENVIEL_CU_APP").unwrap_or_else(|_| "TextEdit".into());
        assert!(
            trusted(),
            "this process is not trusted for Accessibility, so macOS drops the posted keys: allow the terminal under \
             System Settings → Privacy & Security → Accessibility, reopen it and run again"
        );
        let was_running = !running_pids(&app).is_empty();
        let file = std::env::temp_dir().join(format!("renviel-cu-{}.txt", std::process::id()));
        // a BOM and a non-ASCII word, so the app opens (and saves) it as UTF-8
        std::fs::write(&file, "\u{feff}başla\n").unwrap();
        let st = std::process::Command::new("open").arg("-a").arg(&app).arg(&file).status().unwrap();
        assert!(st.success(), "open -a {app} failed");
        let until = Instant::now() + Duration::from_secs(20);
        let pid = loop {
            let pids = running_pids(&app);
            if let Some(a) = apps().into_iter().find(|a| pids.contains(&a.pid)) {
                break a.pid;
            }
            assert!(Instant::now() < until, "{app} showed no window");
            std::thread::sleep(Duration::from_millis(200));
        };
        focus(pid).unwrap();
        // the document's window, and (Electron) its editor, need a moment
        std::thread::sleep(Duration::from_secs(3));
        assert_eq!(front_pid(), Some(pid), "{app} is not in front");
        let marker = format!("rv-cu {} ğüşİ é ✓ 🙂 ", std::process::id());
        type_text(pid, &marker).unwrap();
        std::thread::sleep(Duration::from_millis(500));
        let mut typed = focused_text(pid, "AXValue");
        if typed.is_none() {
            ask_for_ax_tree(pid);
            std::thread::sleep(Duration::from_secs(1));
            typed = focused_text(pid, "AXValue");
        }
        key(pid, &cmd("a")).unwrap();
        std::thread::sleep(Duration::from_millis(500));
        let selected = focused_text(pid, "AXSelectedText");
        let before_save = std::fs::read_to_string(&file).unwrap_or_default();
        key(pid, &cmd("s")).unwrap();
        std::thread::sleep(Duration::from_secs(2));
        let after_save = std::fs::read_to_string(&file).unwrap_or_default();
        key(pid, &cmd("w")).unwrap();
        std::thread::sleep(Duration::from_millis(500));
        if !was_running {
            if let Some(a) = objc2_app_kit::NSRunningApplication::runningApplicationWithProcessIdentifier(pid as i32) {
                a.terminate();
            }
        }
        let _ = std::fs::remove_file(&file);
        let os = std::process::Command::new("sw_vers").arg("-productVersion").output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
        let seen = Seen { typed, selected, before_save, after_save };
        eprintln!(
            "macOS {}, {app} (pid {pid}, was running: {was_running}): field {:?}, selection {:?}, file before ⌘S {:?}, after {:?}",
            os.unwrap_or_default(),
            seen.typed,
            seen.selected,
            seen.before_save,
            seen.after_save
        );
        match judge(&marker, &seen) {
            Ok(notes) => eprintln!("{}", notes.join("\n")),
            Err(e) => panic!("{app}: {e}"),
        }
    }
}
