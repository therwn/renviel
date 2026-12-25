//! computer_use.rs on Windows: apps = top-level windows by program, the
//! picture by PrintWindow (window_capture.rs), clicks / keys / scrolling by
//! SendInput, the element list, presses and the password-field check by UI
//! Automation (IUIAutomation; the walk itself is computer_uia.rs). Window
//! points are the screen's pixels. No permission to ask for. Typechecked
//! only: not yet run on Windows (docs/agents/agent-tools.md, Computer use).

use super::{AppId, KeySpec, Shot};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_WHEEL, MOUSEINPUT, VIRTUAL_KEY, VK_BACK, VK_CONTROL, VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE,
    VK_F1, VK_HOME, VK_LEFT, VK_MENU, VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT, VK_SHIFT, VK_SPACE, VK_TAB, VK_UP,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId, IsIconic, SetCursorPos, SetForegroundWindow, ShowWindow, WindowFromPoint, GA_ROOT, SW_RESTORE,
};

use windows62::core::Interface;
use windows62::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows62::Win32::UI::Accessibility::{
    CUIAutomation, CUIAutomation8, IUIAutomation, IUIAutomation2, IUIAutomationCacheRequest, IUIAutomationElement, IUIAutomationInvokePattern,
    IUIAutomationSelectionItemPattern, IUIAutomationTogglePattern, IUIAutomationTreeWalker, IUIAutomationValuePattern, UIA_BoundingRectanglePropertyId,
    UIA_ControlTypePropertyId, UIA_InvokePatternId, UIA_IsOffscreenPropertyId, UIA_IsPasswordPropertyId, UIA_NamePropertyId, UIA_SelectionItemPatternId,
    UIA_TogglePatternId, UIA_ValuePatternId,
};

/// how long one snapshot may read the tree
const WALK_TIME: Duration = Duration::from_secs(4);
/// one UI Automation call into a hung app (the default is 20 s)
const UIA_TIMEOUT_MS: u32 = 1000;

/// A UI Automation element of the latest snapshot; `press` = Invoke / Toggle /
/// Select makes sense for it.
pub struct Handle {
    el: IUIAutomationElement,
    press: bool,
}

// UI Automation's client objects are free-threaded: a tool call's thread (in
// the COM multithreaded apartment, `com`) may use one another read
unsafe impl Send for Handle {}

impl Drop for Handle {
    fn drop(&mut self) {
        // the element is released after this, on a thread COM knows
        com();
    }
}

thread_local! {
    static COM: () = {
        // RPC_E_CHANGED_MODE (a thread already single-threaded) is fine: UI
        // Automation works there too
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    };
}

/// COM on this thread, once.
fn com() {
    COM.with(|_| {});
}

/// The UI Automation client, with a short timeout for hung apps.
fn automation() -> Option<IUIAutomation> {
    com();
    let auto: IUIAutomation =
        unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).or_else(|_| CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)) }.ok()?;
    if let Ok(a2) = auto.cast::<IUIAutomation2>() {
        unsafe {
            let _ = a2.SetConnectionTimeout(UIA_TIMEOUT_MS);
            let _ = a2.SetTransactionTimeout(UIA_TIMEOUT_MS);
        }
    }
    Some(auto)
}

/// What one walk shares: the control view, and the properties each step
/// fetches with the element (one call per element).
struct Ctx {
    walker: IUIAutomationTreeWalker,
    cache: IUIAutomationCacheRequest,
}

struct El<'a> {
    el: IUIAutomationElement,
    ctx: &'a Ctx,
}

impl super::uia::Element for El<'_> {
    fn control_type(&self) -> i32 {
        unsafe { self.el.CachedControlType() }.map(|c| c.0).unwrap_or(0)
    }
    fn name(&self) -> String {
        unsafe { self.el.CachedName() }.map(|b| b.to_string()).unwrap_or_default()
    }
    fn is_password(&self) -> bool {
        unsafe { self.el.CachedIsPassword() }.is_ok_and(|b| b.as_bool())
    }
    fn value(&self) -> String {
        unsafe { self.el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).and_then(|p| p.CurrentValue()) }
            .map(|b| b.to_string())
            .unwrap_or_default()
    }
    fn rect(&self) -> Option<(f64, f64, f64, f64)> {
        let r = unsafe { self.el.CachedBoundingRectangle() }.ok()?;
        Some((r.left as f64, r.top as f64, r.right as f64, r.bottom as f64))
    }
    fn offscreen(&self) -> bool {
        unsafe { self.el.CachedIsOffscreen() }.is_ok_and(|b| b.as_bool())
    }
    fn children(&self, max: usize) -> Vec<Self> {
        let mut out = Vec::new();
        let mut next = unsafe { self.ctx.walker.GetFirstChildElementBuildCache(&self.el, &self.ctx.cache) };
        while let Ok(el) = next {
            if out.len() >= max {
                break;
            }
            next = unsafe { self.ctx.walker.GetNextSiblingElementBuildCache(&el, &self.ctx.cache) };
            out.push(El { el, ctx: self.ctx });
        }
        out
    }
}

/// an [n] of the list: its frame in window points, and the element
type Numbered = ((f64, f64, f64, f64), Handle);

/// The window `h` as an element list (None: UI Automation couldn't read it,
/// and the agent acts by coordinates as before).
fn read_tree(h: HWND, origin: (f64, f64)) -> Option<(Vec<super::Node>, Vec<Numbered>)> {
    let auto = automation()?;
    let cache = unsafe { auto.CreateCacheRequest() }.ok()?;
    for p in [UIA_ControlTypePropertyId, UIA_NamePropertyId, UIA_IsPasswordPropertyId, UIA_BoundingRectanglePropertyId, UIA_IsOffscreenPropertyId] {
        unsafe { cache.AddProperty(p) }.ok()?;
    }
    let ctx = Ctx { walker: unsafe { auto.ControlViewWalker() }.ok()?, cache };
    let root = unsafe { auto.ElementFromHandle(windows62::Win32::Foundation::HWND(h)) }.ok()?;
    let root = unsafe { root.BuildUpdatedCache(&ctx.cache) }.ok()?;
    let (nodes, found) = super::uia::walk(El { el: root, ctx: &ctx }, origin, Instant::now() + WALK_TIME);
    let refs = found.into_iter().map(|(frame, e, press)| (frame, Handle { el: e.el, press })).collect();
    Some((nodes, refs))
}

pub fn trusted() -> bool {
    true
}

pub fn screen_ok() -> bool {
    true
}

pub fn ask_trust() {}

pub fn ask_screen() {}

/// The pid owning the top-level window at screen point `p`.
/// Renviel's pill and cursor overlay (`skip`) are layered + transparent, so
/// WindowFromPoint passes through them already; should one still come back,
/// the window list (front to back) without them answers instead.
pub fn owner_at(p: (f64, f64), skip: &[u64]) -> Option<u32> {
    let h = unsafe { WindowFromPoint(POINT { x: p.0 as i32, y: p.1 as i32 }) };
    if h.is_null() {
        return None;
    }
    let root = unsafe { GetAncestor(h, GA_ROOT) };
    let top = if root.is_null() { h } else { root };
    if skip.contains(&(top as usize as u64)) {
        let list: Vec<_> = crate::window_capture::on_screen().into_iter().filter(|w| !skip.contains(&w.id)).collect();
        return crate::window_capture::owner_in(&list, p);
    }
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(top, &mut pid) };
    (pid != 0).then_some(pid)
}

/// The displays in screen pixels (Renviel is per-monitor DPI aware), each
/// with its scale (CSS px of a Renviel window there = pixels / scale).
pub fn displays() -> Vec<super::Display> {
    use windows_sys::Win32::Foundation::{BOOL, LPARAM};
    use windows_sys::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO};
    use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    unsafe extern "system" fn each(m: HMONITOR, _dc: HDC, _r: *mut RECT, data: LPARAM) -> BOOL {
        let out = &mut *(data as *mut Vec<super::Display>);
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(m, &mut info) != 0 {
            let (mut dx, mut dy) = (96u32, 96u32);
            let scale = if GetDpiForMonitor(m, MDT_EFFECTIVE_DPI, &mut dx, &mut dy) == 0 && dx > 0 { dx as f64 / 96.0 } else { 1.0 };
            let r = info.rcMonitor;
            out.push(super::Display { x: r.left as f64, y: r.top as f64, w: (r.right - r.left) as f64, h: (r.bottom - r.top) as f64, unit: scale });
        }
        1
    }
    let mut out: Vec<super::Display> = Vec::new();
    unsafe { EnumDisplayMonitors(std::ptr::null_mut(), std::ptr::null(), Some(each), &mut out as *mut Vec<super::Display> as LPARAM) };
    out
}

/// The focused element when it is the app's: its frame (screen pixels) and
/// its name (UI Automation's Name; never its value).
pub fn focused_frame(pid: u32) -> Option<((f64, f64, f64, f64), String)> {
    let auto = automation()?;
    let f = unsafe { auto.GetFocusedElement() }.ok()?;
    if unsafe { f.CurrentProcessId() }.ok()? as u32 != pid {
        return None;
    }
    let r = unsafe { f.CurrentBoundingRectangle() }.ok()?;
    let name = unsafe { f.CurrentName() }.map(|b| b.to_string()).unwrap_or_default();
    Some(((r.left as f64, r.top as f64, (r.right - r.left) as f64, (r.bottom - r.top) as f64), super::clean(&name, 40)))
}

pub fn front_pid() -> Option<u32> {
    let h = unsafe { GetForegroundWindow() };
    if h.is_null() {
        return None;
    }
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(h, &mut pid) };
    (pid != 0).then_some(pid)
}

fn windows() -> Vec<crate::window_capture::RawWindow> {
    crate::window_capture::on_screen().into_iter().filter(|w| w.layer == 0 && w.width >= 40.0 && w.height >= 30.0).collect()
}

/// One entry per program with a window: the program file is its id.
pub fn apps() -> Vec<AppId> {
    let front = front_pid();
    let mut out: Vec<AppId> = Vec::new();
    for w in windows() {
        if out.iter().any(|a| a.pid == w.pid) {
            continue;
        }
        let bundle = format!("{}.exe", w.app.to_lowercase());
        out.push(AppId { pid: w.pid, name: super::clean(&w.app, 60), bundle, front: Some(w.pid) == front });
    }
    out
}

fn first_window(pid: u32) -> Option<HWND> {
    windows().into_iter().find(|w| w.pid == pid).map(|w| w.id as usize as HWND)
}

pub fn focus(pid: u32) -> Result<(), String> {
    if front_pid() == Some(pid) {
        return Ok(());
    }
    let h = first_window(pid).ok_or("the app has no window")?;
    unsafe {
        // only a minimized one: a restore also takes a maximized window down
        if IsIconic(h) != 0 {
            ShowWindow(h, SW_RESTORE);
        }
        SetForegroundWindow(h);
    }
    std::thread::sleep(Duration::from_millis(150));
    Ok(())
}

pub fn snapshot(pid: u32) -> Result<Shot, String> {
    let h = first_window(pid).ok_or("the app has no window")?;
    let mut r: RECT = unsafe { std::mem::zeroed() };
    unsafe { GetWindowRect(h, &mut r) };
    let origin = (r.left as f64, r.top as f64);
    let (nodes, refs) = read_tree(h, origin).unwrap_or_default();
    Ok(Shot { origin, size: ((r.right - r.left) as f64, (r.bottom - r.top) as f64), nodes, refs })
}

pub fn window_png(pid: u32) -> Option<Vec<u8>> {
    let h = first_window(pid)?;
    crate::window_capture::png_of(h as usize as u64)
}

/// Presses a button-like element without the mouse (macOS's AXPress): Invoke,
/// else Toggle (a check box), else Select (a radio button). False = it has
/// none of these, and the caller clicks its centre instead. A pattern that was
/// called counts as pressed even when the call failed (`uia::press_by`: a
/// handler that opens a modal dialog times out after the press went through).
pub fn press(h: &Handle) -> bool {
    if !h.press {
        return false;
    }
    com();
    let el = &h.el;
    unsafe {
        super::uia::press_by(&mut [
            &mut || el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId).ok().map(|p| p.Invoke()),
            &mut || el.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId).ok().map(|p| p.Toggle()),
            &mut || {
                el.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
                    .ok()
                    .map(|p| p.Select())
            },
        ])
    }
}

fn send(inputs: &[INPUT]) -> Result<(), String> {
    let n = unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
    if n as usize == inputs.len() {
        Ok(())
    } else {
        Err("Windows refused the input (another program may be above Renviel's privileges)".into())
    }
}

fn mouse(flags: u32, data: i32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 { mi: MOUSEINPUT { dx: 0, dy: 0, mouseData: data as _, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    }
}

fn keybd(vk: VIRTUAL_KEY, scan: u16, flags: u32) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    }
}

pub fn click(p: (f64, f64), right: bool, double: bool) -> Result<(), String> {
    unsafe { SetCursorPos(p.0.round() as i32, p.1.round() as i32) };
    std::thread::sleep(Duration::from_millis(30));
    let (down, up) = if right { (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP) } else { (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP) };
    for _ in 0..(if double { 2 } else { 1 }) {
        send(&[mouse(down, 0), mouse(up, 0)])?;
        std::thread::sleep(Duration::from_millis(40));
    }
    Ok(())
}

pub fn scroll(p: (f64, f64), lines: i32) -> Result<(), String> {
    unsafe { SetCursorPos(p.0.round() as i32, p.1.round() as i32) };
    std::thread::sleep(Duration::from_millis(30));
    // WHEEL_DELTA (120) per line; a positive delta scrolls up
    send(&[mouse(MOUSEEVENTF_WHEEL, -lines * 120)])
}

/// SendInput reaches the foreground window, which `front_pid`
/// (`GetForegroundWindow`) already checked is the allowed app's; `_pid` is
/// for macOS, which posts to the process.
pub fn type_text(_pid: u32, t: &str) -> Result<(), String> {
    for u in t.encode_utf16() {
        send(&[keybd(0, u, KEYEVENTF_UNICODE), keybd(0, u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)])?;
    }
    Ok(())
}

pub fn vk(key: &str) -> Option<VIRTUAL_KEY> {
    Some(match key {
        "enter" => VK_RETURN,
        "tab" => VK_TAB,
        "space" => VK_SPACE,
        "backspace" => VK_BACK,
        "escape" => VK_ESCAPE,
        "delete" => VK_DELETE,
        "home" => VK_HOME,
        "end" => VK_END,
        "pageup" => VK_PRIOR,
        "pagedown" => VK_NEXT,
        "left" => VK_LEFT,
        "right" => VK_RIGHT,
        "up" => VK_UP,
        "down" => VK_DOWN,
        k if k.starts_with('f') && k.len() > 1 => {
            let n: u16 = k[1..].parse().ok()?;
            if !(1..=12).contains(&n) {
                return None;
            }
            VK_F1 + (n - 1)
        }
        k if k.chars().count() == 1 => {
            let c = k.chars().next()?.to_ascii_uppercase();
            if c.is_ascii_alphanumeric() {
                c as u16
            } else {
                return None;
            }
        }
        _ => return None,
    })
}

pub fn key(_pid: u32, k: &KeySpec) -> Result<(), String> {
    let code = vk(&k.key).ok_or_else(|| format!("no key code for {}", k.key))?;
    let mods: Vec<VIRTUAL_KEY> = [(k.ctrl, VK_CONTROL), (k.alt, VK_MENU), (k.shift, VK_SHIFT)].iter().filter(|(on, _)| *on).map(|(_, v)| *v).collect();
    let mut inputs: Vec<INPUT> = mods.iter().map(|m| keybd(*m, 0, 0)).collect();
    inputs.push(keybd(code, 0, 0));
    inputs.push(keybd(code, 0, KEYEVENTF_KEYUP));
    inputs.extend(mods.iter().rev().map(|m| keybd(*m, 0, KEYEVENTF_KEYUP)));
    send(&inputs)
}

/// The element with the keyboard focus is a password field (UI Automation's
/// IsPassword; macOS: AXSecureTextField). The focus is the system's, and
/// SendInput types into it whichever process owns it, so any owner counts.
/// Unknown (UI Automation unavailable) = false, as on macOS.
pub fn focused_secure(_pid: u32) -> bool {
    let Some(auto) = automation() else { return false };
    unsafe { auto.GetFocusedElement().and_then(|f| f.CurrentIsPassword()) }.is_ok_and(|b| b.as_bool())
}

/// The text elements of window `id` (its HWND) through UI Automation, depth
/// first: the window snapshot's text attachment (window_text.rs). A password
/// field (`IsPassword`) is noted, its value and children never read. Each
/// element carries its bounding rectangle and `IsOffscreen`; a text control's
/// value is only its visible ranges (TextPattern), so a long document or a
/// console's history comes as what shows (`window_text::extract`). On its
/// own thread: UI Automation wants COM there, and the caller's apartment is
/// unknown. Not run on Windows yet (only typechecked here).
pub fn window_text(_pid: u32, id: u64, _frame: crate::window_text::Frame, _title: &str) -> Result<Vec<crate::window_text::TextNode>, String> {
    std::thread::spawn(move || uia_text(id)).join().map_err(|_| "failed".to_string())?
}

fn uia_role(control_type: i32) -> &'static str {
    match control_type {
        50000 => "button",
        50004 => "edit",
        50020 => "text",
        50030 => "document",
        50032 => "window",
        _ => "element",
    }
}

fn uia_text(id: u64) -> Result<Vec<crate::window_text::TextNode>, String> {
    use crate::window_text::{TextNode, MAX_NODES};
    use std::time::Instant;
    use windows62::Win32::Foundation::HWND as Hwnd;
    use windows62::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
    use windows62::core::Interface;
    use windows62::Win32::UI::Accessibility::{
        CUIAutomation, CUIAutomation8, IUIAutomation, IUIAutomation2, IUIAutomationElement, IUIAutomationTextPattern, IUIAutomationValuePattern,
        UIA_TextPatternId, UIA_ValuePatternId,
    };
    const WALK_TIME: Duration = Duration::from_secs(4);
    const SIBLINGS: usize = 2000;
    let init = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let walk = || -> Result<Vec<TextNode>, String> {
        // UI Automation 8 (Windows 8+) lets a call into a hung app give up
        // after a second instead of UIA's default (far longer than the walk's
        // budget); older systems take the plain client
        let uia: IUIAutomation = match unsafe { CoCreateInstance::<_, IUIAutomation2>(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) } {
            Ok(u2) => {
                unsafe {
                    let _ = u2.SetConnectionTimeout(1000);
                    let _ = u2.SetTransactionTimeout(1000);
                }
                u2.cast().map_err(|_| "unsupported".to_string())?
            }
            Err(_) => unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.map_err(|_| "unsupported".to_string())?,
        };
        let root = unsafe { uia.ElementFromHandle(Hwnd(id as usize as *mut std::ffi::c_void)) }.map_err(|_| "none".to_string())?;
        let walker = unsafe { uia.ControlViewWalker() }.map_err(|_| "failed".to_string())?;
        let mut out = Vec::new();
        let mut stack: Vec<(IUIAutomationElement, u16)> = vec![(root, 0)];
        let start = Instant::now();
        while let Some((el, depth)) = stack.pop() {
            if out.len() >= MAX_NODES || start.elapsed() > WALK_TIME {
                break;
            }
            let role = uia_role(unsafe { el.CurrentControlType() }.map(|c| c.0).unwrap_or(0)).to_string();
            if unsafe { el.CurrentIsPassword() }.map(|b| b.as_bool()).unwrap_or(false) {
                out.push(TextNode { depth, role, secure: true, ..Default::default() });
                continue;
            }
            let name = unsafe { el.CurrentName() }.map(|b| b.to_string()).unwrap_or_default();
            // a text control: only the ranges on screen, never its whole document
            let shown = unsafe { el.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId) }
                .ok()
                .and_then(|p| unsafe { p.GetVisibleRanges() }.ok())
                .map(|ranges| {
                    let count = unsafe { ranges.Length() }.unwrap_or(0).max(0);
                    (0..count)
                        .filter_map(|i| unsafe { ranges.GetElement(i) }.ok())
                        .filter_map(|r| unsafe { r.GetText(crate::window_text::MAX_CHARS as i32) }.ok())
                        .map(|b| b.to_string())
                        .collect::<Vec<_>>()
                        .join("\n")
                });
            let visible = shown.as_ref().map(|t| (0, t.encode_utf16().count()));
            let value = shown.unwrap_or_else(|| {
                unsafe { el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) }
                    .ok()
                    .and_then(|p| unsafe { p.CurrentValue() }.ok())
                    .map(|b| b.to_string())
                    .unwrap_or_default()
            });
            let frame = unsafe { el.CurrentBoundingRectangle() }
                .ok()
                .map(|r| (r.left as f64, r.top as f64, (r.right - r.left) as f64, (r.bottom - r.top) as f64));
            let offscreen = unsafe { el.CurrentIsOffscreen() }.map(|b| b.as_bool()).unwrap_or(false);
            let mut kids = Vec::new();
            let mut next = unsafe { walker.GetFirstChildElement(&el) }.ok();
            while let Some(k) = next {
                if kids.len() >= SIBLINGS {
                    break;
                }
                next = unsafe { walker.GetNextSiblingElement(&k) }.ok();
                kids.push(k);
            }
            // the window bounds what shows; inner scrolling is IsOffscreen's
            out.push(TextNode { depth, role, name, value, frame, clips: depth == 0, visible, offscreen, ..Default::default() });
            for k in kids.into_iter().rev() {
                stack.push((k, depth.saturating_add(1)));
            }
        }
        Ok(out)
    };
    // every COM object is gone when `walk` returns
    let r = walk();
    if init.is_ok() {
        unsafe { CoUninitialize() };
    }
    r
}

/// What the pill and the cursor overlay share: click-through (tao's
/// WS_EX_LAYERED | WS_EX_TRANSPARENT), never activated (WS_EX_NOACTIVATE),
/// out of Alt+Tab and the taskbar (WS_EX_TOOLWINDOW), left out of screen
/// captures (WDA_EXCLUDEFROMCAPTURE, Windows 10 2004+), then placed and shown
/// topmost WITHOUT activation: SetWindowPos(SWP_NOACTIVATE | SWP_SHOWWINDOW),
/// never tao's show(), which calls ShowWindow(SW_SHOW) and could take the
/// foreground from the app the agent works.
/// `rect` = screen pixels. On the main thread (tao rewrites the extended
/// style there on its own changes, so ours goes on after them), waited for;
/// the HWND comes back for `owner_at`.
fn float(app: &tauri::AppHandle, w: &tauri::WebviewWindow, rect: (i32, i32, i32, i32)) -> Option<u64> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowDisplayAffinity, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST, SWP_NOACTIVATE, SWP_SHOWWINDOW,
        WDA_EXCLUDEFROMCAPTURE, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
    };
    let w = w.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = w.set_ignore_cursor_events(true);
        let Ok(h) = w.hwnd() else {
            let _ = tx.send(None);
            return;
        };
        let hwnd = h.0 as HWND;
        let (x, y, cx, cy) = rect;
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TRANSPARENT) as isize);
            SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
            SetWindowPos(hwnd, HWND_TOPMOST, x, y, cx, cy, SWP_NOACTIVATE | SWP_SHOWWINDOW);
            // a move to a display of another scale resizes the window by
            // WM_DPICHANGED: the size is set again on the new display
            SetWindowPos(hwnd, HWND_TOPMOST, x, y, cx, cy, SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }
        let _ = tx.send(Some(hwnd as usize as u64));
    })
    .ok()?;
    rx.recv_timeout(Duration::from_secs(1)).ok().flatten()
}

/// The pill at the top centre of the display holding the app the agent works
/// (`d`; else the primary), shown without activation.
pub fn present_indicator(app: &tauri::AppHandle, w: &tauri::WebviewWindow, width: f64, height: f64, d: Option<super::Display>) -> Option<u64> {
    let all = displays();
    let d = d.or_else(|| all.iter().find(|d| d.x == 0.0 && d.y == 0.0).copied()).or_else(|| all.first().copied())?;
    let (cx, cy) = ((width * d.unit).round(), (height * d.unit).round());
    let x = d.x + (d.w - cx) / 2.0;
    let y = d.y + 12.0 * d.unit;
    float(app, w, (x as i32, y as i32, cx as i32, cy as i32))
}

/// The cursor overlay over the whole of display `d`, shown without activation.
pub fn present_cursor(app: &tauri::AppHandle, w: &tauri::WebviewWindow, d: super::Display) -> Option<u64> {
    float(app, w, (d.x as i32, d.y as i32, d.w as i32, d.h as i32))
}

/// The pill or the cursor overlay goes off screen (SW_HIDE: no activation).
pub fn hide_window(app: &tauri::AppHandle, w: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;
    let w = w.clone();
    let _ = app.run_on_main_thread(move || {
        if let Ok(h) = w.hwnd() {
            unsafe { ShowWindow(h.0 as HWND, SW_HIDE) };
        }
        let _ = w.hide();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Waits for a window of `pid` (or, with None, of a program named `exe`).
    fn wait_app(exe: &str, pid: Option<u32>) -> AppId {
        let until = Instant::now() + Duration::from_secs(15);
        loop {
            if let Some(a) = apps().into_iter().find(|a| a.bundle == exe && pid.is_none_or(|p| a.pid == p)) {
                return a;
            }
            assert!(Instant::now() < until, "{exe} showed no window");
            std::thread::sleep(Duration::from_millis(200));
        }
    }

    /// Closes what the check started: the child, and a Notepad that the
    /// Windows 11 launcher handed to another process.
    fn close(child: &mut std::process::Child, pid: u32) {
        if pid != child.id() {
            let _ = std::process::Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).status();
        }
        let _ = child.kill();
        let _ = child.wait();
    }

    /// By hand on Windows (typechecked only on the dev Mac):
    /// `cargo test real_uia_tree -- --ignored --nocapture` with Notepad
    /// closed. Starts Notepad, reads its element list through UI Automation
    /// and checks the text area is numbered and isn't a password field.
    #[test]
    #[ignore]
    fn real_uia_tree_of_notepad() {
        assert!(!apps().iter().any(|a| a.bundle == "notepad.exe"), "close Notepad first: the check starts and quits its own");
        let mut child = std::process::Command::new("notepad.exe").spawn().expect("Notepad didn't start");
        let app = wait_app("notepad.exe", None);
        let result = std::panic::catch_unwind(|| {
            focus(app.pid).unwrap();
            std::thread::sleep(Duration::from_millis(500));
            let shot = snapshot(app.pid).unwrap();
            let text = super::super::render(&app, shot.size, &shot.nodes, None);
            println!("{text}");
            assert!(shot.nodes.iter().any(|n| n.role == "AXWindow"), "no window line");
            assert!(shot.nodes.iter().any(|n| n.actionable && matches!(n.role.as_str(), "AXTextArea" | "AXTextField")), "no numbered text area");
            assert_eq!(shot.refs.len(), shot.nodes.iter().filter(|n| n.actionable).count());
            assert!(!focused_secure(app.pid), "Notepad's text area read as a password field");
        });
        close(&mut child, app.pid);
        if let Err(e) = result {
            std::panic::resume_unwind(e);
        }
    }

    /// By hand on Windows: `cargo test real_uia_password -- --ignored
    /// --nocapture`. A Windows Forms window (PowerShell) with a focused
    /// password box: listed as AXSecureTextField without its text, and
    /// `focused_secure` says so, which makes computer_type refuse.
    #[test]
    #[ignore]
    fn real_uia_password_field() {
        let script = "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object Windows.Forms.Form; $f.Text = 'rv-uia-check'; \
            $t = New-Object Windows.Forms.TextBox; $t.UseSystemPasswordChar = $true; $t.Text = 'rv-secret-123'; $f.Controls.Add($t); \
            $f.Add_Shown({ $f.Activate(); $t.Focus() }); [Windows.Forms.Application]::Run($f)";
        let mut child = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script])
            .spawn()
            .expect("PowerShell didn't start");
        let pid = child.id();
        let app = wait_app("powershell.exe", Some(pid));
        let result = std::panic::catch_unwind(|| {
            focus(app.pid).unwrap();
            std::thread::sleep(Duration::from_millis(500));
            let shot = snapshot(app.pid).unwrap();
            let text = super::super::render(&app, shot.size, &shot.nodes, None);
            println!("{text}");
            assert!(text.contains("AXSecureTextField"), "the password box isn't listed as one");
            assert!(!text.contains("rv-secret-123"), "the password's text was listed");
            assert!(focused_secure(app.pid), "the focused password box wasn't seen");
        });
        close(&mut child, pid);
        if let Err(e) = result {
            std::panic::resume_unwind(e);
        }
    }
}
