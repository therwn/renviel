//! A picture of another app's window, attached to a message: the composer's
//! "+" → "Window snapshot…" lists the windows on screen (`capture_windows`)
//! and takes the one picked (`capture_window`), and Settings → Shortcuts'
//! snapshot key takes the frontmost window that isn't Renviel's own
//! (`hotkey`, the main window gets `window-captured`). The PNG goes to
//! `~/.renviel/attachments`, where every attachment lives, and reaches the
//! agent like a pasted picture.
//!
//! macOS: the window list from CoreGraphics (`CGWindowListCopyWindowInfo`),
//! the picture by the system's own `screencapture -l <id>`; both need the
//! Screen Recording permission (without it the list has no titles and the
//! picture is only the desktop), so `capture_window` refuses with
//! `capture:permission` and asks the system for it once. Windows: `EnumWindows`
//! + `PrintWindow(PW_RENDERFULLCONTENT)`, no permission.
//!
//! With Settings → Shortcuts "Also attach the window's text"
//! (`Settings.capture_text`, off by default) the window's accessibility text
//! goes along as a `.txt` next to the PNG (window_text.rs; macOS needs the
//! Accessibility permission, password fields never included). The picture
//! never waits on it: `capture_window` / the hotkey return the picture with
//! `text_pending`, and the frontend asks `capture_window_text` for the text
//! afterwards (the walk can take seconds on a big or busy window); without
//! the text, `text_note` says why.

use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct CaptureWindow {
    pub id: u64,
    pub app: String,
    pub title: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Serialize, Clone, Debug)]
pub struct Captured {
    pub path: String,
    pub app: String,
    pub title: String,
    /// the window's text is wanted and can be had from `capture_window_text`
    /// with this picture's path
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub text_pending: bool,
    /// why the text asked for won't come (see `CapturedText`)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_note: Option<String>,
}

/// The window's text, read after its picture (`capture_window_text`).
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct CapturedText {
    /// the `.txt` next to the picture (window_text.rs)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_path: Option<String>,
    /// why it isn't there: `permission` (macOS Accessibility), `empty`,
    /// `none` (no window surely the captured one), `unsupported`, `failed`
    /// (including a read that took longer than `TEXT_WAIT`)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_note: Option<String>,
}

/// What the OS reports per window, front to back.
#[derive(Clone, Debug, Default)]
pub struct RawWindow {
    pub id: u64,
    pub pid: u32,
    /// 0 = a normal window (macOS layers; Windows tool windows count as 1)
    pub layer: i64,
    pub alpha: f64,
    /// the top-left corner, in the screen's points (macOS) / pixels (Windows)
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub app: String,
    pub title: String,
}

/// The windows worth offering, front to back: normal ones, shown, not tiny,
/// not Renviel's own.
pub fn offered(raw: &[RawWindow], own_pid: u32) -> Vec<CaptureWindow> {
    raw.iter()
        .filter(|w| w.layer == 0 && w.alpha > 0.0 && w.width >= 60.0 && w.height >= 40.0 && w.pid != own_pid && !w.app.is_empty())
        .map(|w| CaptureWindow {
            id: w.id,
            app: w.app.clone(),
            title: w.title.chars().take(200).collect(),
            width: w.width.round() as u32,
            height: w.height.round() as u32,
        })
        .collect()
}

/// `window-<app>-<stamp>.png`, the app part plain ASCII.
pub fn file_name(app: &str, stamp: &str) -> String {
    let mut slug: String = app
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' })
        .collect();
    while slug.contains("--") {
        slug = slug.replace("--", "-");
    }
    let slug = slug.trim_matches('-');
    let slug: String = slug.chars().take(32).collect();
    if slug.is_empty() {
        format!("window-{stamp}.png")
    } else {
        format!("window-{slug}-{stamp}.png")
    }
}

/// `<YYYYMMDD-HHMMSS>-<12 random hex>`: the time for the person, the random
/// part so no page can name a snapshot it wasn't told. The attachments folder
/// is the asset protocol's scope, and a time plus an app name could be
/// guessed second by second; imported and pasted files
/// carry the same 12 hex.
fn stamp(time: &str) -> String {
    format!("{time}-{}", &uuid::Uuid::new_v4().simple().to_string()[..12])
}

fn target_path(app: &str) -> Result<std::path::PathBuf, String> {
    let dir = crate::store::app_dir().join("attachments");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stamp = stamp(&chrono::Local::now().format("%Y%m%d-%H%M%S").to_string());
    let mut path = dir.join(file_name(app, &stamp));
    // two snapshots in one second keep both
    let mut n = 2;
    while path.exists() {
        path = dir.join(file_name(app, &format!("{stamp}-{n}")));
        n += 1;
    }
    Ok(path)
}

/// The window's text as a file next to its picture: (the file, or why not).
fn attach_text(
    png: &std::path::Path,
    app: &str,
    title: &str,
    read: Result<Vec<crate::window_text::TextNode>, String>,
) -> (Option<String>, Option<String>) {
    match read {
        Err(code) => {
            let code = if matches!(code.as_str(), "permission" | "none" | "unsupported") { code } else { "failed".to_string() };
            (None, Some(code))
        }
        Ok(nodes) => match crate::window_text::extract(app, title, &nodes) {
            None => (None, Some("empty".into())),
            Some(text) => match crate::window_text::write_next_to(png, &text) {
                Ok(p) => (Some(p.to_string_lossy().into_owned()), None),
                Err(_) => (None, Some("failed".into())),
            },
        },
    }
}

/// macOS shows its Accessibility prompt once per run at most, the first time
/// the text is wanted without the permission
static ASKED_ACCESSIBILITY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Pictures whose text is still to be read, with the window as it was when
/// the picture was taken: only a path the backend just made is read for, once.
static PENDING: std::sync::Mutex<Vec<(std::path::PathBuf, RawWindow)>> = std::sync::Mutex::new(Vec::new());
/// pictures waiting for their text at most (a frontend that never asks)
const PENDING_MAX: usize = 8;

fn remember(png: &std::path::Path, raw: &RawWindow) {
    let mut p = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    p.push((png.to_path_buf(), raw.clone()));
    let over = p.len().saturating_sub(PENDING_MAX);
    p.drain(..over);
}

fn pending(png: &std::path::Path) -> Option<RawWindow> {
    let mut p = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    let i = p.iter().position(|(path, _)| path == png)?;
    Some(p.remove(i).1)
}

/// How long the person waits for a window's text at most: the OS walk stops
/// itself after 4 s, but a hung app can hold a single call longer.
const TEXT_WAIT: std::time::Duration = std::time::Duration::from_secs(8);

/// `read` on a thread of its own, given up after `wait` (`failed`); the
/// thread ends by itself later and its result is dropped.
fn read_bounded<F>(read: F, wait: std::time::Duration) -> Result<Vec<crate::window_text::TextNode>, String>
where
    F: FnOnce() -> Result<Vec<crate::window_text::TextNode>, String> + Send + 'static,
{
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(read());
    });
    rx.recv_timeout(wait).unwrap_or_else(|_| Err("failed".into()))
}

/// The picture taken by `take`, its text read now (window_text.rs).
fn read_text(png: &std::path::Path, app: &str, title: &str, raw: RawWindow) -> CapturedText {
    let (pid, id, frame, wtitle) = (raw.pid, raw.id, (raw.x, raw.y, raw.width, raw.height), raw.title.clone());
    let read = read_bounded(move || crate::computer_use::window_text_nodes(pid, id, frame, &wtitle), TEXT_WAIT);
    if read.as_ref().is_err_and(|e| e == "permission") && !ASKED_ACCESSIBILITY.swap(true, std::sync::atomic::Ordering::SeqCst) {
        crate::computer_use::ask_accessibility();
    }
    let (text_path, text_note) = attach_text(png, app, title, read);
    CapturedText { text_path, text_note }
}

/// The picture only: the text, when wanted, is read afterwards
/// (`capture_window_text`), so the picture never waits for the walk.
fn take(window: &CaptureWindow, raw: Option<&RawWindow>, with_text: bool) -> Result<Captured, String> {
    let path = target_path(&window.app)?;
    os::capture_png(window.id, &path)?;
    match std::fs::metadata(&path) {
        Ok(m) if m.len() > 0 => {}
        _ => {
            let _ = std::fs::remove_file(&path);
            return Err("capture:failed".into());
        }
    }
    let (text_pending, text_note) = match (with_text, raw) {
        (false, _) => (false, None),
        (true, None) => (false, Some("none".to_string())),
        (true, Some(r)) => {
            remember(&path, r);
            (true, None)
        }
    };
    Ok(Captured { path: path.to_string_lossy().into_owned(), app: window.app.clone(), title: window.title.clone(), text_pending, text_note })
}

/// The text of a window just captured (`Captured.text_pending`), as a `.txt`
/// next to its picture `path`, or why not. Only a picture `take` made and
/// hasn't been asked about yet is read for; anything else is `none`.
#[tauri::command(async)]
pub fn capture_window_text(path: String) -> CapturedText {
    let png = std::path::PathBuf::from(&path);
    match pending(&png) {
        None => CapturedText { text_path: None, text_note: Some("none".into()) },
        Some(raw) => {
            let (app, title) = (raw.app.clone(), raw.title.clone());
            read_text(&png, &app, &title, raw)
        }
    }
}

/// Settings → Shortcuts "Also attach the window's text" (off by default).
fn text_wanted(app: &tauri::AppHandle) -> bool {
    use tauri::Manager;
    app.try_state::<crate::AppState>().and_then(|s| s.store.lock().ok().map(|st| st.settings.capture_text)).unwrap_or(false)
}

fn check_permission() -> Result<(), String> {
    if os::permission() {
        return Ok(());
    }
    // the system's own prompt the first time; later it only opens nothing
    os::ask_permission();
    Err("capture:permission".into())
}

/// Is a snapshot allowed now (macOS Screen Recording)? Asks nothing.
#[tauri::command]
pub fn capture_permission() -> bool {
    os::permission()
}

/// The windows on screen, front to back, Renviel's own left out.
#[tauri::command(async)]
pub fn capture_windows() -> Result<Vec<CaptureWindow>, String> {
    check_permission()?;
    Ok(offered(&os::raw_windows(), std::process::id()))
}

/// A picture of the window `id` (from `capture_windows`), saved as an
/// attachment. The id is looked up in the current list: a window that is gone
/// or Renviel's own is refused.
#[tauri::command(async)]
pub fn capture_window(app: tauri::AppHandle, id: u64) -> Result<Captured, String> {
    check_permission()?;
    let raws = os::raw_windows();
    let list = offered(&raws, std::process::id());
    let w = list.iter().find(|w| w.id == id).ok_or("capture:gone")?;
    take(w, raws.iter().find(|r| r.id == w.id), text_wanted(&app))
}

/// The windows on screen, front to back (computer_use.rs: which app is in
/// front, an app's window to picture).
pub fn on_screen() -> Vec<RawWindow> {
    os::raw_windows()
}

/// A PNG of window `id`, or None without the permission or on a failure
/// (computer_use.rs; kept in a temporary file only while it is read).
pub fn png_of(id: u64) -> Option<Vec<u8>> {
    if !os::permission() {
        return None;
    }
    let dir = crate::store::app_dir().join("tmp");
    std::fs::create_dir_all(&dir).ok()?;
    let path = dir.join(format!("cu-{}-{id}.png", uuid::Uuid::new_v4().simple()));
    let ok = os::capture_png(id, &path).is_ok();
    let bytes = std::fs::read(&path).ok();
    let _ = std::fs::remove_file(&path);
    if ok { bytes.filter(|b| !b.is_empty()) } else { None }
}

/// The snapshot key: the frontmost window that isn't Renviel's.
pub fn capture_front(with_text: bool) -> Result<Captured, String> {
    check_permission()?;
    let raws = os::raw_windows();
    let list = offered(&raws, std::process::id());
    let w = list.first().ok_or("capture:none")?;
    take(w, raws.iter().find(|r| r.id == w.id), with_text)
}

/// Settings → Shortcuts' snapshot key was pressed: off the shortcut thread,
/// the result (or a `capture:*` code) goes to the main window, which adds the
/// picture to the open session's message.
pub fn hotkey(app: &tauri::AppHandle) {
    use tauri::Emitter;
    let app = app.clone();
    std::thread::spawn(move || {
        let payload = match capture_front(text_wanted(&app)) {
            Ok(c) => serde_json::json!({ "ok": c }),
            Err(e) => serde_json::json!({ "error": e }),
        };
        let _ = app.emit_to("main", "window-captured", payload);
    });
}

#[cfg(target_os = "macos")]
mod os {
    use super::RawWindow;
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::number::CFNumber;
    use core_foundation::string::{CFString, CFStringRef};
    use core_graphics::window::{
        copy_window_info, kCGNullWindowID, kCGWindowAlpha, kCGWindowBounds, kCGWindowLayer, kCGWindowListExcludeDesktopElements,
        kCGWindowListOptionOnScreenOnly, kCGWindowName, kCGWindowNumber, kCGWindowOwnerName, kCGWindowOwnerPID,
    };

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }

    pub fn permission() -> bool {
        unsafe { CGPreflightScreenCaptureAccess() }
    }

    pub fn ask_permission() {
        unsafe {
            CGRequestScreenCaptureAccess();
        }
    }

    type Dict = CFDictionary<CFString, CFType>;

    fn key(k: CFStringRef) -> CFString {
        unsafe { CFString::wrap_under_get_rule(k) }
    }

    fn number(d: &Dict, k: &CFString) -> Option<f64> {
        d.find(k)?.downcast::<CFNumber>()?.to_f64()
    }

    fn text(d: &Dict, k: &CFString) -> Option<String> {
        d.find(k)?.downcast::<CFString>().map(|s| s.to_string())
    }

    pub fn raw_windows() -> Vec<RawWindow> {
        let Some(list) = copy_window_info(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID) else {
            return Vec::new();
        };
        let (k_num, k_pid, k_layer, k_alpha, k_bounds, k_owner, k_name) = unsafe {
            (
                key(kCGWindowNumber),
                key(kCGWindowOwnerPID),
                key(kCGWindowLayer),
                key(kCGWindowAlpha),
                key(kCGWindowBounds),
                key(kCGWindowOwnerName),
                key(kCGWindowName),
            )
        };
        let (k_w, k_h) = (CFString::from_static_string("Width"), CFString::from_static_string("Height"));
        let (k_x, k_y) = (CFString::from_static_string("X"), CFString::from_static_string("Y"));
        let mut out = Vec::new();
        for item in list.iter() {
            let d: Dict = unsafe { CFDictionary::wrap_under_get_rule(*item as CFDictionaryRef) };
            let Some(id) = number(&d, &k_num) else { continue };
            let bounds: Option<Dict> = d
                .find(&k_bounds)
                .and_then(|b| b.downcast::<CFDictionary>())
                .map(|b| unsafe { CFDictionary::wrap_under_get_rule(b.as_concrete_TypeRef()) });
            out.push(RawWindow {
                id: id as u64,
                pid: number(&d, &k_pid).unwrap_or(0.0) as u32,
                layer: number(&d, &k_layer).unwrap_or(0.0) as i64,
                alpha: number(&d, &k_alpha).unwrap_or(1.0),
                x: bounds.as_ref().and_then(|b| number(b, &k_x)).unwrap_or(0.0),
                y: bounds.as_ref().and_then(|b| number(b, &k_y)).unwrap_or(0.0),
                width: bounds.as_ref().and_then(|b| number(b, &k_w)).unwrap_or(0.0),
                height: bounds.as_ref().and_then(|b| number(b, &k_h)).unwrap_or(0.0),
                app: text(&d, &k_owner).unwrap_or_default(),
                title: text(&d, &k_name).unwrap_or_default(),
            });
        }
        out
    }

    pub fn capture_png(id: u64, path: &std::path::Path) -> Result<(), String> {
        // -x no sound, -o no shadow, -l the window by its number
        let out = std::process::Command::new("/usr/sbin/screencapture")
            .args(["-x", "-o", "-t", "png"])
            .arg(format!("-l{id}"))
            .arg(path)
            .stdin(std::process::Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(())
        } else {
            Err(format!("capture:failed:{}", String::from_utf8_lossy(&out.stderr).trim()))
        }
    }
}

#[cfg(target_os = "windows")]
mod os {
    use super::RawWindow;
    use windows_sys::Win32::Foundation::{CloseHandle, BOOL, HWND, LPARAM, RECT};
    use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetWindowDC, ReleaseDC, SelectObject, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows_sys::Win32::Storage::Xps::PrintWindow;
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowLongW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible,
        GWL_EXSTYLE, WS_EX_TOOLWINDOW,
    };

    /// render what DirectComposition / DirectX draw too (Windows 8.1+)
    const PW_RENDERFULLCONTENT: u32 = 2;

    pub fn permission() -> bool {
        true
    }

    pub fn ask_permission() {}

    fn process_name(pid: u32) -> String {
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return String::new();
            }
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut len);
            CloseHandle(h);
            if ok == 0 {
                return String::new();
            }
            let full = String::from_utf16_lossy(&buf[..len as usize]);
            std::path::Path::new(&full).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
        }
    }

    unsafe extern "system" fn collect(hwnd: HWND, lp: LPARAM) -> BOOL {
        let out = &mut *(lp as *mut Vec<HWND>);
        out.push(hwnd);
        1
    }

    pub fn raw_windows() -> Vec<RawWindow> {
        let mut hwnds: Vec<HWND> = Vec::new();
        // top-level windows in z-order, the front one first
        unsafe { EnumWindows(Some(collect), &mut hwnds as *mut Vec<HWND> as LPARAM) };
        let mut out = Vec::new();
        for hwnd in hwnds {
            unsafe {
                if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                    continue;
                }
                let mut cloaked: u32 = 0;
                DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED as u32, &mut cloaked as *mut u32 as *mut _, 4);
                if cloaked != 0 {
                    continue;
                }
                let mut r: RECT = std::mem::zeroed();
                if GetWindowRect(hwnd, &mut r) == 0 {
                    continue;
                }
                let mut title = [0u16; 512];
                let n = GetWindowTextW(hwnd, title.as_mut_ptr(), title.len() as i32);
                let title = String::from_utf16_lossy(&title[..n.max(0) as usize]);
                if title.is_empty() {
                    continue;
                }
                let mut pid: u32 = 0;
                GetWindowThreadProcessId(hwnd, &mut pid);
                let tool = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW != 0;
                out.push(RawWindow {
                    id: hwnd as usize as u64,
                    pid,
                    layer: if tool { 1 } else { 0 },
                    alpha: 1.0,
                    x: r.left as f64,
                    y: r.top as f64,
                    width: (r.right - r.left) as f64,
                    height: (r.bottom - r.top) as f64,
                    app: process_name(pid),
                    title,
                });
            }
        }
        out
    }

    pub fn capture_png(id: u64, path: &std::path::Path) -> Result<(), String> {
        let hwnd = id as usize as HWND;
        let (w, h, pixels) = unsafe {
            if IsWindow(hwnd) == 0 {
                return Err("capture:gone".into());
            }
            let mut r: RECT = std::mem::zeroed();
            GetWindowRect(hwnd, &mut r);
            let (w, h) = (r.right - r.left, r.bottom - r.top);
            // checked, and capped: w * h * 4 in i32 overflowed for a huge
            // window rectangle
            let Some(len) = super::capture_len(w, h) else {
                return Err("capture:failed".into());
            };
            let wdc = GetWindowDC(hwnd);
            let mdc = CreateCompatibleDC(wdc);
            let bmp = CreateCompatibleBitmap(wdc, w, h);
            let old = SelectObject(mdc, bmp);
            let printed = PrintWindow(hwnd, mdc, PW_RENDERFULLCONTENT);
            let mut info: BITMAPINFO = std::mem::zeroed();
            info.bmiHeader = BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                // negative: rows top-down
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..std::mem::zeroed()
            };
            let mut buf = vec![0u8; len];
            let rows = GetDIBits(mdc, bmp, 0, h as u32, buf.as_mut_ptr() as *mut _, &mut info, DIB_RGB_COLORS);
            SelectObject(mdc, old);
            DeleteObject(bmp);
            DeleteDC(mdc);
            ReleaseDC(hwnd, wdc);
            if printed == 0 || rows == 0 {
                return Err("capture:failed".into());
            }
            (w as u32, h as u32, buf)
        };
        // BGRA → RGBA, opaque
        let mut rgba = pixels;
        for px in rgba.as_chunks_mut::<4>().0 {
            px.swap(0, 2);
            px[3] = 255;
        }
        let file = std::fs::File::create(path).map_err(|e| e.to_string())?;
        let mut enc = png::Encoder::new(std::io::BufWriter::new(file), w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(&rgba).map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(id: u64, pid: u32, app: &str) -> RawWindow {
        RawWindow { id, pid, layer: 0, alpha: 1.0, x: 0.0, y: 0.0, width: 800.0, height: 600.0, app: app.into(), title: format!("{app} window") }
    }

    #[test]
    fn offers_normal_windows_of_other_apps_front_first() {
        let mut menu = raw(1, 50, "SystemUIServer");
        menu.layer = 25;
        let mut tiny = raw(2, 51, "Dock");
        tiny.height = 20.0;
        let mut hidden = raw(3, 52, "Ghost");
        hidden.alpha = 0.0;
        let own = raw(4, 99, "Renviel");
        let list = vec![menu, tiny, hidden, own, raw(5, 60, "Safari"), raw(6, 61, "Xcode")];
        let got = offered(&list, 99);
        assert_eq!(got.iter().map(|w| w.id).collect::<Vec<_>>(), vec![5, 6]);
        assert_eq!(got[0].app, "Safari");
        assert_eq!((got[0].width, got[0].height), (800, 600));
    }

    #[test]
    fn file_names_are_plain() {
        assert_eq!(file_name("Google Chrome", "20261026-101500"), "window-google-chrome-20261026-101500.png");
        assert_eq!(file_name("Çay/../x", "s"), "window-ay-x-s.png");
        assert_eq!(file_name("日本", "s"), "window-s.png");
    }

    /// a snapshot's name can't be worked out from the moment and the app:
    /// the attachments folder is what the asset protocol serves
    #[test]
    fn snapshot_names_carry_a_random_part() {
        let (a, b) = (stamp("20261202-101500"), stamp("20261202-101500"));
        assert_ne!(a, b);
        for s in [&a, &b] {
            let rand = s.strip_prefix("20261202-101500-").expect(s);
            assert_eq!(rand.len(), 12, "{s}");
            assert!(rand.chars().all(|c| c.is_ascii_hexdigit()), "{s}");
        }
        let src = include_str!("window_capture.rs");
        let target = &src[src.find("fn target_path(").unwrap()..];
        assert!(target[..target.find("\n}\n").unwrap()].contains("let stamp = stamp(&"), "every snapshot name goes through stamp()");
    }

    fn fake_tree() -> Vec<crate::window_text::TextNode> {
        use crate::window_text::TextNode;
        vec![
            TextNode { depth: 0, role: "AXWindow".into(), name: "Login".into(), ..Default::default() },
            TextNode { depth: 1, role: "AXTextField".into(), name: "User".into(), value: "ada".into(), ..Default::default() },
            TextNode { depth: 1, role: "AXTextField".into(), name: "Password".into(), value: "hunter2".into(), secure: true, ..Default::default() },
        ]
    }

    #[test]
    fn the_window_text_goes_next_to_the_picture_or_says_why_not() {
        let dir = std::env::temp_dir().join(format!("rv-captext-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let png = dir.join("window-app-x.png");
        let (path, note) = attach_text(&png, "App", "Login", Ok(fake_tree()));
        assert_eq!(note, None);
        let path = path.unwrap();
        assert!(path.ends_with("window-app-x.txt"), "{path}");
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("User: ada") && !text.contains("hunter2"), "{text}");
        assert_eq!(attach_text(&png, "App", "Login", Err("permission".into())), (None, Some("permission".into())));
        assert_eq!(attach_text(&png, "App", "Login", Err("unsupported".into())), (None, Some("unsupported".into())));
        assert_eq!(attach_text(&png, "App", "Login", Err("AX said -25204".into())), (None, Some("failed".into())), "a raw OS error stays inside");
        assert_eq!(attach_text(&png, "App", "Login", Ok(Vec::new())), (None, Some("empty".into())));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// the text is only read when the setting asks for it
    #[test]
    fn the_text_is_read_only_when_wanted() {
        let src = include_str!("window_capture.rs");
        let take = &src[src.find("fn take(").unwrap()..];
        let take = &take[..take.find("\n}\n").unwrap()];
        assert!(take.contains("(false, _) => (false, None)"), "no setting, no reading");
        for caller in ["pub fn capture_window(", "pub fn capture_front("] {
            let f = &src[src.find(caller).unwrap()..];
            assert!(f[..f.find("\n}\n").unwrap()].contains("take(w, raws.iter()"), "{caller}");
        }
    }

    /// the picture comes back before the walk: `take` only notes the window,
    /// the text is read by its own command
    #[test]
    fn the_picture_never_waits_for_the_text() {
        let src = include_str!("window_capture.rs");
        let take = &src[src.find("fn take(").unwrap()..];
        let take = &take[..take.find("\n}\n").unwrap()];
        for reader in ["window_text_nodes", "read_text(", "read_bounded("] {
            assert!(!take.contains(reader), "take() calls {reader}");
        }
        assert!(take.contains("remember(&path, r)"));
    }

    fn titled(title: &str) -> RawWindow {
        RawWindow { id: 7, pid: 42, title: title.into(), app: "App".into(), ..Default::default() }
    }

    #[test]
    fn only_a_picture_just_taken_is_read_for_and_only_once() {
        let png = std::env::temp_dir().join(format!("rv-pending-{}.png", uuid::Uuid::new_v4().simple()));
        assert_eq!(capture_window_text(png.to_string_lossy().into_owned()), CapturedText { text_path: None, text_note: Some("none".into()) });
        remember(&png, &titled("Inbox"));
        assert_eq!(pending(&png).map(|r| r.title), Some("Inbox".into()));
        assert!(pending(&png).is_none(), "asked once");
        // a frontend that never asks doesn't grow the list
        let first = std::env::temp_dir().join(format!("rv-pending-{}.png", uuid::Uuid::new_v4().simple()));
        remember(&first, &titled("old"));
        for _ in 0..PENDING_MAX {
            remember(&std::env::temp_dir().join(format!("rv-pending-{}.png", uuid::Uuid::new_v4().simple())), &titled("x"));
        }
        assert!(PENDING.lock().unwrap().len() <= PENDING_MAX);
        assert!(pending(&first).is_none(), "the oldest one went");
    }

    #[test]
    fn a_text_read_that_hangs_is_given_up() {
        let t = std::time::Instant::now();
        let r = read_bounded(
            || {
                std::thread::sleep(std::time::Duration::from_secs(3));
                Ok(Vec::new())
            },
            std::time::Duration::from_millis(100),
        );
        assert_eq!(r, Err("failed".into()));
        assert!(t.elapsed() < std::time::Duration::from_secs(2));
        assert_eq!(read_bounded(|| Ok(fake_tree()), std::time::Duration::from_secs(5)), Ok(fake_tree()));
    }

    /// On this Mac with the Accessibility permission: the frontmost window's
    /// text, as the attachment would hold it (printed, nothing kept).
    /// `cargo test real_window_text -- --ignored --nocapture`
    #[test]
    #[ignore]
    #[cfg(target_os = "macos")]
    fn real_window_text() {
        let raws = os::raw_windows();
        let list = offered(&raws, std::process::id());
        let w = list.first().expect("a window on screen");
        let r = raws.iter().find(|r| r.id == w.id).unwrap();
        let nodes = crate::computer_use::window_text_nodes(r.pid, r.id, (r.x, r.y, r.width, r.height), &r.title)
            .expect("grant Accessibility to the terminal running the test");
        let text = crate::window_text::extract(&w.app, &w.title, &nodes);
        eprintln!("{} elements\n{}", nodes.len(), text.as_deref().unwrap_or("(no text)"));
        assert!(!nodes.is_empty());
    }

    /// On this Mac with the Screen Recording permission: the list holds
    /// windows and the frontmost one becomes a PNG.
    /// `cargo test real_window_snapshot -- --ignored --nocapture`
    #[test]
    #[ignore]
    #[cfg(target_os = "macos")]
    fn real_window_snapshot() {
        assert!(os::permission(), "grant Screen Recording to the terminal running the test");
        let list = offered(&os::raw_windows(), std::process::id());
        eprintln!("{list:#?}");
        let w = list.first().expect("a window on screen");
        let dir = std::env::temp_dir().join(format!("rv-snap-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("w.png");
        os::capture_png(w.id, &path).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert!(bytes.starts_with(b"\x89PNG"), "a PNG");
        eprintln!("{} bytes from {} — {}", bytes.len(), w.app, w.title);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

/// the most pixels one window capture may hold (an 8K screen is 33 million)
const CAPTURE_MAX_PIXELS: i64 = 40_000_000;

/// Bytes of a 32-bit `w` × `h` capture, or None when the size is not a real
/// window's (zero, negative, or past `CAPTURE_MAX_PIXELS`).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn capture_len(w: i32, h: i32) -> Option<usize> {
    if w <= 0 || h <= 0 {
        return None;
    }
    let px = i64::from(w).checked_mul(i64::from(h))?;
    if px > CAPTURE_MAX_PIXELS {
        return None;
    }
    usize::try_from(px.checked_mul(4)?).ok()
}

#[cfg(test)]
mod capture_size {
    /// A huge or broken window size is refused, never wrapped
    #[test]
    fn a_capture_size_is_checked() {
        assert_eq!(super::capture_len(1920, 1080), Some(1920 * 1080 * 4));
        assert_eq!(super::capture_len(0, 10), None);
        assert_eq!(super::capture_len(10, -5), None);
        assert_eq!(super::capture_len(40_000, 40_000), None, "1.6 billion pixels");
        assert_eq!(super::capture_len(i32::MAX, i32::MAX), None);
        let src = include_str!("window_capture.rs");
        assert!(!src.contains(concat!("(w * h", " * 4) as usize")));
    }
}

/// The pid owning the front-most shown window at global `p`, from a front-to-
/// back window list (computer use's click check).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn owner_in(windows: &[RawWindow], p: (f64, f64)) -> Option<u32> {
    windows
        .iter()
        .find(|w| w.alpha > 0.0 && p.0 >= w.x && p.0 < w.x + w.width && p.1 >= w.y && p.1 < w.y + w.height)
        .map(|w| w.pid)
}

#[cfg(test)]
mod owner_at_point {
    #[test]
    fn the_front_window_at_a_point_is_found() {
        let w = |pid: u32, x: f64, y: f64, alpha: f64| super::RawWindow { id: 1, pid, layer: 0, alpha, x, y, width: 100.0, height: 100.0, app: String::new(), title: String::new() };
        let list = [w(7, 50.0, 50.0, 1.0), w(9, 0.0, 0.0, 1.0), w(11, 0.0, 0.0, 0.0)];
        assert_eq!(super::owner_in(&list, (60.0, 60.0)), Some(7), "the one in front");
        assert_eq!(super::owner_in(&list, (10.0, 10.0)), Some(9));
        assert_eq!(super::owner_in(&list, (500.0, 500.0)), None);
    }
}

