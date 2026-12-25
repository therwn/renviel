//! Settings → Appearance beyond the theme (src/lib/appearance.ts decides what
//! each choice looks like; the backend only stores it) and the OS accent
//! colour that its "System" accent follows.

use serde::{Deserialize, Serialize};

/// The person's appearance choices. Every field has its own default, so an
/// older settings.json (or one that carries a single key) loads. The values
/// are ids the webview knows; `clean` only keeps them short and plain.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Appearance {
    /// "default" | "contrast" | "oled" | "warm" | "nord" | "catppuccin" | "solarized"
    pub palette: String,
    /// "default" | "system" | one of the colours in lib/appearance.ts `ACCENT_IDS`
    pub accent: String,
    /// "system" (the OS setting) | "reduce"
    pub motion: String,
    /// "narrow" | "medium" | "wide" | "full"
    pub chat_width: String,
    /// the chat's text size, a factor of the default
    pub chat_text: f64,
    /// "auto" | "app" | "github" | "one" | "solarized" | "nord" | "catppuccin"
    pub code_theme: String,
    /// an id of the code font list ("system" = the app's own stack)
    pub code_font: String,
    pub code_ligatures: bool,
    /// the New Year look over the background: "" | "snow", and the day it goes
    /// ("2027-02-01"; src/lib/season.ts decides whether it shows)
    pub season: String,
    pub season_until: String,
    /// the background behind the app (Settings → Appearance → Backgrounds):
    /// "none", a kind ("gradient", "lines", "grain", "image") or a scene of
    /// src/lib/dot-pictures.ts
    pub bg_picture: String,
    /// the background the switch turns back on (the last one picked; "" =
    /// none yet): "none" is the switch, not a choice in the list
    pub bg_last: String,
    /// where it shows: the start view, the chat (soft), the window's ground
    pub bg_start: bool,
    pub bg_chat: bool,
    pub bg_ground: bool,
    /// "mono" | "tint" | "full"
    pub bg_color: String,
    /// the hue for "tint", 0..360
    pub bg_tint: f64,
    /// the grid's pitch and a lit dot's radius, px; how strongly it shows, 0..1
    pub bg_pitch: f64,
    pub bg_size: f64,
    pub bg_amount: f64,
    /// "still" | "slow" | "lively"
    pub bg_motion: String,
    /// the gradient: "linear" | "radial", its angle (degrees), its centre
    /// (0..1 of the window) and its two hues
    pub bg_grad_shape: String,
    pub bg_grad_angle: f64,
    pub bg_grad_x: f64,
    pub bg_grad_y: f64,
    pub bg_grad_from: f64,
    pub bg_grad_to: f64,
    /// "lines" | "grid" | "contours", dots between two lines, their angle
    pub bg_lines_kind: String,
    pub bg_lines_gap: f64,
    pub bg_lines_angle: f64,
    /// "film" | "paper", the share of dots lit
    pub bg_grain_kind: String,
    pub bg_grain_density: f64,
    /// the person's own picture, shrunk by the webview (lib/bg-image.ts) to a
    /// small base64 JPEG / PNG / WebP data URL; "" = none. Kept only here,
    /// never a path, never sent anywhere.
    pub bg_image: String,
    pub bg_image_contrast: f64,
    pub bg_image_invert: bool,
}

impl Default for Appearance {
    fn default() -> Self {
        Self {
            palette: "default".into(),
            accent: "default".into(),
            motion: "system".into(),
            chat_width: "medium".into(),
            chat_text: 1.0,
            code_theme: "auto".into(),
            code_font: "system".into(),
            code_ligatures: true,
            season: String::new(),
            season_until: String::new(),
            bg_picture: "none".into(),
            bg_last: String::new(),
            bg_start: true,
            bg_chat: false,
            bg_ground: true,
            // owner, 2026-11-30: one colour, 1px dots 6px apart, at 25 %, lively
            bg_color: "tint".into(),
            bg_tint: 200.0,
            bg_pitch: 6.0,
            bg_size: 1.0,
            bg_amount: 0.25,
            bg_motion: "lively".into(),
            bg_grad_shape: "linear".into(),
            bg_grad_angle: 135.0,
            bg_grad_x: 0.5,
            bg_grad_y: 0.35,
            bg_grad_from: 200.0,
            bg_grad_to: 330.0,
            bg_lines_kind: "grid".into(),
            bg_lines_gap: 8.0,
            bg_lines_angle: 0.0,
            bg_grain_kind: "film".into(),
            bg_grain_density: 0.45,
            bg_image: String::new(),
            bg_image_contrast: 1.2,
            bg_image_invert: false,
        }
    }
}

/// An id that isn't short, lowercase ASCII and dashes goes back to its
/// default (the webview's `normalizeAppearance` does the real allow-listing).
pub fn clean(a: &mut Appearance) {
    let d = Appearance::default();
    let plain = |s: &str| !s.is_empty() && s.len() <= 32 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    for (v, dv) in [
        (&mut a.palette, d.palette),
        (&mut a.accent, d.accent),
        (&mut a.motion, d.motion),
        (&mut a.chat_width, d.chat_width),
        (&mut a.code_theme, d.code_theme),
        (&mut a.code_font, d.code_font),
        (&mut a.bg_picture, d.bg_picture),
        (&mut a.bg_color, d.bg_color),
        (&mut a.bg_motion, d.bg_motion),
        (&mut a.bg_grad_shape, d.bg_grad_shape),
        (&mut a.bg_lines_kind, d.bg_lines_kind),
        (&mut a.bg_grain_kind, d.bg_grain_kind),
    ] {
        if !plain(v) {
            *v = dv;
        }
    }
    if !a.chat_text.is_finite() || !(0.8..=1.5).contains(&a.chat_text) {
        a.chat_text = d.chat_text;
    }
    for (v, lo, hi, dv) in [
        (&mut a.bg_tint, 0.0, 360.0, d.bg_tint),
        (&mut a.bg_pitch, 4.0, 32.0, d.bg_pitch),
        (&mut a.bg_size, 0.5, 5.0, d.bg_size),
        (&mut a.bg_amount, 0.05, 1.0, d.bg_amount),
        (&mut a.bg_grad_angle, 0.0, 360.0, d.bg_grad_angle),
        (&mut a.bg_grad_x, 0.0, 1.0, d.bg_grad_x),
        (&mut a.bg_grad_y, 0.0, 1.0, d.bg_grad_y),
        (&mut a.bg_grad_from, 0.0, 360.0, d.bg_grad_from),
        (&mut a.bg_grad_to, 0.0, 360.0, d.bg_grad_to),
        (&mut a.bg_lines_gap, 2.0, 24.0, d.bg_lines_gap),
        (&mut a.bg_lines_angle, 0.0, 180.0, d.bg_lines_angle),
        (&mut a.bg_grain_density, 0.05, 1.0, d.bg_grain_density),
        (&mut a.bg_image_contrast, 0.5, 2.5, d.bg_image_contrast),
    ] {
        if !v.is_finite() || !(lo..=hi).contains(v) {
            *v = dv;
        }
    }
    if !a.season.is_empty() && !plain(&a.season) {
        a.season = String::new();
    }
    if !a.season_until.is_empty() && !(a.season_until.len() == 10 && a.season_until.bytes().all(|b| b.is_ascii_digit() || b == b'-')) {
        a.season_until = String::new();
    }
    if !a.bg_last.is_empty() && !plain(&a.bg_last) {
        a.bg_last = String::new();
    }
    if !a.bg_image.is_empty() && !stored_image_ok(&a.bg_image) {
        a.bg_image = String::new();
    }
}

/// The longest stored background picture, in characters (src/lib/appearance.ts
/// `BG_IMAGE_MAX_CHARS` says the same): the webview keeps a small copy, so a
/// big one isn't Renviel's.
pub const BG_IMAGE_STORED_MAX: usize = 98_304;

/// A stored background picture is a base64 JPEG / PNG / WebP data URL the
/// webview made, short enough: never a path or an address that would load
/// something from elsewhere.
fn stored_image_ok(s: &str) -> bool {
    if s.len() > BG_IMAGE_STORED_MAX {
        return false;
    }
    let Some(body) = ["data:image/jpeg;base64,", "data:image/png;base64,", "data:image/webp;base64,"]
        .iter()
        .find_map(|p| s.strip_prefix(p))
    else {
        return false;
    };
    let data = body.trim_end_matches('=');
    !data.is_empty() && body.len() - data.len() <= 2 && data.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
}

/// The biggest picture file Renviel reads for a background (a phone photo
/// fits; the webview shrinks it to a small copy at once).
pub const BG_IMAGE_MAX_BYTES: u64 = 20 * 1024 * 1024;

/// The picture's type by its first bytes, never by its name.
fn sniff_image(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        Some("image/png")
    } else if b.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if b.len() >= 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// Reads the picture the person chose for their background (the open dialog
/// in Settings → Appearance → Backgrounds) as a data URL that the webview
/// shrinks and keeps in the settings. Only a file that IS a PNG, JPEG, GIF or
/// WebP by its bytes, at most `BG_IMAGE_MAX_BYTES`; anything else is refused
/// with "too-big", "not-image" or "unreadable". Nothing is written or sent.
#[tauri::command(async)]
pub fn background_image_read(path: String) -> Result<String, String> {
    read_background_image(std::path::Path::new(&path), BG_IMAGE_MAX_BYTES)
}

fn read_background_image(path: &std::path::Path, max: u64) -> Result<String, String> {
    use base64::Engine;
    use std::io::Read;
    let meta = std::fs::metadata(path).map_err(|_| "unreadable".to_string())?;
    if !meta.is_file() {
        return Err("unreadable".into());
    }
    if meta.len() > max {
        return Err("too-big".into());
    }
    let mut buf = Vec::new();
    // the file may grow after the check: never read past the limit
    std::fs::File::open(path)
        .and_then(|f| f.take(max + 1).read_to_end(&mut buf))
        .map_err(|_| "unreadable".to_string())?;
    if buf.len() as u64 > max {
        return Err("too-big".into());
    }
    let mime = sniff_image(&buf).ok_or_else(|| "not-image".to_string())?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&buf)))
}

/// The OS accent colour as `rgb(r g b)`, or None where it can't be read.
#[tauri::command(async)]
pub fn system_accent() -> Option<String> {
    read_accent().map(|[r, g, b]| format!("rgb({r} {g} {b})"))
}

#[cfg(target_os = "macos")]
fn read_accent() -> Option<[u8; 3]> {
    use objc2_app_kit::{NSColor, NSColorSpace};
    // System Settings → Appearance → Accent colour ("Multicolour" = blue)
    let c = NSColor::controlAccentColor().colorUsingColorSpace(&NSColorSpace::sRGBColorSpace())?;
    let ch = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    Some([ch(c.redComponent()), ch(c.greenComponent()), ch(c.blueComponent())])
}

#[cfg(target_os = "windows")]
fn read_accent() -> Option<[u8; 3]> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    // Settings → Personalisation → Colours: DWM keeps the accent as 0xAABBGGRR
    let key: Vec<u16> = "Software\\Microsoft\\Windows\\DWM\0".encode_utf16().collect();
    let name: Vec<u16> = "AccentColor\0".encode_utf16().collect();
    let mut value: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let rc = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            &mut value as *mut u32 as *mut core::ffi::c_void,
            &mut size,
        )
    };
    (rc == 0).then(|| abgr_to_rgb(value))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn read_accent() -> Option<[u8; 3]> {
    None
}

#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
fn abgr_to_rgb(v: u32) -> [u8; 3] {
    [(v & 0xff) as u8, ((v >> 8) & 0xff) as u8, ((v >> 16) & 0xff) as u8]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dot_picture_out_of_range_goes_back_to_its_default() {
        let mut a: Appearance = serde_json::from_str(r#"{"bg_picture":"night","bg_pitch":900,"bg_amount":-1,"bg_motion":"<x>"}"#).unwrap();
        clean(&mut a);
        assert_eq!(a.bg_picture, "night");
        assert_eq!(a.bg_pitch, 6.0);
        assert_eq!(a.bg_amount, 0.25);
        assert_eq!(a.bg_motion, "lively");
        assert!(a.bg_start && a.bg_ground && !a.bg_chat);
    }

    #[test]
    fn the_new_backgrounds_are_cleaned_like_the_rest() {
        let mut a: Appearance = serde_json::from_str(
            r#"{"bg_picture":"gradient","bg_grad_shape":"Round!","bg_grad_angle":720,"bg_grad_x":0.2,"bg_grad_y":-1,
                "bg_lines_kind":"contours","bg_lines_gap":1,"bg_lines_angle":90,"bg_grain_kind":"paper","bg_grain_density":2,
                "bg_image_contrast":9,"bg_image_invert":true}"#,
        )
        .unwrap();
        clean(&mut a);
        let d = Appearance::default();
        assert_eq!(a.bg_picture, "gradient");
        assert_eq!(a.bg_grad_shape, "linear");
        assert_eq!(a.bg_grad_angle, d.bg_grad_angle);
        assert_eq!(a.bg_grad_x, 0.2);
        assert_eq!(a.bg_grad_y, d.bg_grad_y);
        assert_eq!(a.bg_lines_kind, "contours");
        assert_eq!(a.bg_lines_gap, d.bg_lines_gap);
        assert_eq!(a.bg_lines_angle, 90.0);
        assert_eq!(a.bg_grain_kind, "paper");
        assert_eq!(a.bg_grain_density, d.bg_grain_density);
        assert_eq!(a.bg_image_contrast, d.bg_image_contrast);
        assert!(a.bg_image_invert);
    }

    #[test]
    fn a_dot_picture_stored_before_the_rename_loads_unchanged() {
        // settings saved by 0.0.45 ("Dot picture"): no new field, same picture
        let mut a: Appearance = serde_json::from_str(r#"{"bg_picture":"mountains","bg_color":"full","bg_pitch":9}"#).unwrap();
        clean(&mut a);
        assert_eq!((a.bg_picture.as_str(), a.bg_color.as_str(), a.bg_pitch), ("mountains", "full", 9.0));
        assert_eq!(a.bg_image, "");
        assert_eq!(a.bg_lines_kind, "grid");
    }

    #[test]
    fn only_a_small_picture_data_url_is_kept() {
        let ok = format!("data:image/jpeg;base64,{}==", "QUJD".repeat(10));
        let too_long = format!("data:image/png;base64,{}", "A".repeat(BG_IMAGE_STORED_MAX));
        for (v, keep) in [
            (ok.as_str(), true),
            ("data:image/png;base64,iVBORw0KGgo=", true),
            ("data:image/webp;base64,UklGRg", true),
            ("", true),
            ("data:image/svg+xml;base64,PHN2Zz4=", false),
            ("data:image/gif;base64,R0lGODlh", false),
            ("data:image/jpeg;base64,", false),
            ("data:image/jpeg;base64,QUJD===", false),
            ("data:image/jpeg;base64,QU\"JD", false),
            ("/Users/me/Pictures/a.jpg", false),
            ("https://example.com/a.jpg", false),
            (too_long.as_str(), false),
        ] {
            let mut a = Appearance { bg_image: v.to_string(), ..Appearance::default() };
            clean(&mut a);
            assert_eq!(a.bg_image == v, keep, "{}", &v[..v.len().min(40)]);
            if !keep {
                assert_eq!(a.bg_image, "");
            }
        }
    }

    #[test]
    fn the_background_picture_intake_takes_only_pictures_within_the_limit() {
        let dir = std::env::temp_dir().join(format!("rv-bg-intake-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let png = dir.join("a.txt"); // the name doesn't matter, the bytes do
        std::fs::write(&png, [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]).unwrap();
        let url = read_background_image(&png, 1024).unwrap();
        assert!(url.starts_with("data:image/png;base64,iVBORw0KGgo"), "{url}");
        let jpg = dir.join("b.jpg");
        std::fs::write(&jpg, [0xff, 0xd8, 0xff, 0xe0, 0, 0]).unwrap();
        assert!(read_background_image(&jpg, 1024).unwrap().starts_with("data:image/jpeg;base64,"));
        let webp = dir.join("c.webp");
        std::fs::write(&webp, b"RIFF\0\0\0\0WEBPVP8 ").unwrap();
        assert!(read_background_image(&webp, 1024).unwrap().starts_with("data:image/webp;base64,"));
        let gif = dir.join("d.gif");
        std::fs::write(&gif, b"GIF89a\x01\0").unwrap();
        assert!(read_background_image(&gif, 1024).unwrap().starts_with("data:image/gif;base64,"));
        let svg = dir.join("e.png");
        std::fs::write(&svg, b"<svg onload=alert(1)>").unwrap();
        assert_eq!(read_background_image(&svg, 1024), Err("not-image".into()));
        let big = dir.join("f.png");
        std::fs::write(&big, [0x89u8; 2048]).unwrap();
        assert_eq!(read_background_image(&big, 1024), Err("too-big".into()));
        assert_eq!(read_background_image(&dir, 1024), Err("unreadable".into()));
        assert_eq!(read_background_image(&dir.join("missing.png"), 1024), Err("unreadable".into()));
        assert_eq!(BG_IMAGE_MAX_BYTES, 20 * 1024 * 1024);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// the switch's memory (owner, 2026-12-08): a plain id or nothing
    #[test]
    fn the_background_picked_last_is_kept_plain() {
        let mut a: Appearance = serde_json::from_str(r#"{"bg_picture":"none","bg_last":"flow"}"#).unwrap();
        clean(&mut a);
        assert_eq!((a.bg_picture.as_str(), a.bg_last.as_str()), ("none", "flow"));
        let mut b: Appearance = serde_json::from_str(r#"{"bg_last":"<x> y"}"#).unwrap();
        clean(&mut b);
        assert_eq!(b.bg_last, "");
        assert_eq!(Appearance::default().bg_last, "");
    }

    #[test]
    fn missing_fields_load_with_their_defaults() {
        let a: Appearance = serde_json::from_str(r#"{"palette":"nord"}"#).unwrap();
        assert_eq!(a.palette, "nord");
        assert_eq!(a.chat_width, "medium");
        assert!(a.code_ligatures);
        let empty: Appearance = serde_json::from_str("{}").unwrap();
        assert_eq!(empty, Appearance::default());
    }

    #[test]
    fn clean_puts_odd_values_back() {
        let mut a = Appearance {
            palette: "x\"; } body { display:none".into(),
            accent: "Rose".into(),
            chat_text: f64::NAN,
            code_font: "jetbrains".into(),
            ..Appearance::default()
        };
        clean(&mut a);
        assert_eq!(a.palette, "default");
        assert_eq!(a.accent, "default");
        assert_eq!(a.chat_text, 1.0);
        assert_eq!(a.code_font, "jetbrains");
        let mut big = Appearance { chat_text: 4.0, ..Appearance::default() };
        clean(&mut big);
        assert_eq!(big.chat_text, 1.0);
    }

    #[test]
    fn dwm_keeps_the_accent_as_abgr() {
        // 0xFF_D7_78_00 = alpha FF, blue D7, green 78, red 00 (Windows' default blue)
        assert_eq!(abgr_to_rgb(0xffd7_7800), [0x00, 0x78, 0xd7]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn reads_the_macos_accent() {
        let v = system_accent().expect("controlAccentColor");
        assert!(v.starts_with("rgb(") && v.ends_with(')'), "{v}");
    }
}
