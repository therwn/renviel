//! A visual as a picture: the card's "Save as PNG" and
//! "Copy image". The webview's own pixels inside the visual's frame — what the
//! person sees, whatever the page drew (SVG, canvas or HTML) — so nothing is
//! asked of the agent's script, and the frame stays sealed:
//! - macOS: WKWebView `takeSnapshotWithConfiguration:` with the frame's rect
//!   (points: CSS px × the app's zoom); the NSImage as a PNG; the pasteboard
//!   gets it as public.png.
//! - Windows: WebView2 `CapturePreview` (the whole viewport, a PNG) cut to the
//!   rect × the window's scale; the clipboard gets "PNG" and a CF_DIB.
//!
//! Only what is on screen: the card brings the frame into view first and
//! sends the visible part of it.

use std::sync::mpsc;
use std::time::Duration;

/// the frame's visible rect in the webview, logical px (CSS px × zoom)
#[derive(serde::Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// `r` in an image of `img` pixels taken at `scale` pixels per logical px, in
/// whole pixels and inside the image; None when nothing is left of it
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn crop_px(r: Rect, scale: f64, img: (u32, u32)) -> Option<(u32, u32, u32, u32)> {
    let finite = [r.x, r.y, r.width, r.height, scale].iter().all(|v| v.is_finite());
    if !finite || scale <= 0.0 {
        return None;
    }
    let x0 = (r.x * scale).round().max(0.0);
    let y0 = (r.y * scale).round().max(0.0);
    let x1 = ((r.x + r.width) * scale).round().min(img.0 as f64);
    let y1 = ((r.y + r.height) * scale).round().min(img.1 as f64);
    (x1 > x0 && y1 > y0).then_some((x0 as u32, y0 as u32, (x1 - x0) as u32, (y1 - y0) as u32))
}

/// RGBA rows (top first) as a CF_DIB: a BITMAPINFOHEADER, then 32-bit BGRA
/// rows bottom first, for the programs that don't read the "PNG" format
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn dib(w: u32, h: u32, rgba: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(40 + rgba.len());
    out.extend_from_slice(&40u32.to_le_bytes()); // biSize
    out.extend_from_slice(&(w as i32).to_le_bytes());
    out.extend_from_slice(&(h as i32).to_le_bytes()); // positive: bottom-up
    out.extend_from_slice(&1u16.to_le_bytes()); // planes
    out.extend_from_slice(&32u16.to_le_bytes()); // bits per pixel
    out.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
    out.extend_from_slice(&(w * h * 4).to_le_bytes());
    out.extend_from_slice(&[0u8; 16]); // resolution, palette
    let row = w as usize * 4;
    for y in (0..h as usize).rev() {
        for px in rgba[y * row..(y + 1) * row].as_chunks::<4>().0 {
            out.extend_from_slice(&[px[2], px[1], px[0], px[3]]);
        }
    }
    out
}

/// the PNG of `rect` in `webview`
fn take(webview: &tauri::Webview, rect: Rect) -> Result<Vec<u8>, String> {
    take_sized(webview, rect, None)
}

/// the PNG of `rect` in `webview`, at most `max_px` pixels wide when given
/// (the agent's browser_screenshot: a picture a model reads, not a print)
pub fn take_sized(webview: &tauri::Webview, rect: Rect, max_px: Option<u32>) -> Result<Vec<u8>, String> {
    if !(rect.width >= 1.0 && rect.height >= 1.0) {
        return Err("snapshot:hidden".into());
    }
    // pixels per logical px: Windows' CapturePreview is in pixels; macOS works
    // in points and needs it only to size a picture `max_px` wide
    let scale = webview.window().scale_factor().map_err(|e| e.to_string())?;
    let (tx, rx) = mpsc::channel();
    webview.with_webview(move |pw| platform::start(pw, rect, scale, max_px, tx)).map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "snapshot:timeout".to_string())?
}

/// the width in points to ask WKWebView for, so the picture (points x scale)
/// is at most `max_px` pixels wide; None = the rect's own width
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn snapshot_points(width: f64, scale: f64, max_px: Option<u32>) -> Option<f64> {
    let max = max_px? as f64;
    let scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    (width * scale > max).then(|| (max / scale).floor().max(1.0))
}

/// RGBA rows (top first) scaled down to at most `max_w` pixels wide, the
/// aspect kept: each new pixel the mean of the pixels its box covers
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn shrink(w: u32, h: u32, rgba: &[u8], max_w: u32) -> (u32, u32, Vec<u8>) {
    if w <= max_w || max_w == 0 || h == 0 || rgba.len() < (w as usize * h as usize * 4) {
        return (w, h, rgba.to_vec());
    }
    let nw = max_w;
    let nh = ((h as u64 * nw as u64) / w as u64).max(1) as u32;
    let mut out = Vec::with_capacity(nw as usize * nh as usize * 4);
    for y in 0..nh {
        let y0 = (y as u64 * h as u64 / nh as u64) as usize;
        let y1 = (((y + 1) as u64 * h as u64 / nh as u64) as usize).max(y0 + 1);
        for x in 0..nw {
            let x0 = (x as u64 * w as u64 / nw as u64) as usize;
            let x1 = (((x + 1) as u64 * w as u64 / nw as u64) as usize).max(x0 + 1);
            let mut sum = [0u64; 4];
            for row in y0..y1 {
                let i = (row * w as usize + x0) * 4;
                for px in rgba[i..i + (x1 - x0) * 4].as_chunks::<4>().0 {
                    for (s, &v) in sum.iter_mut().zip(px) {
                        *s += v as u64;
                    }
                }
            }
            let n = ((y1 - y0) * (x1 - x0)) as u64;
            out.extend(sum.iter().map(|s| (s / n) as u8));
        }
    }
    (nw, nh, out)
}

/// "Save as PNG" (`save_to`, a .png the person picked) or "Copy image" (none):
/// the visual's frame as the person sees it.
#[tauri::command(async)]
pub fn visual_snapshot(webview: tauri::Webview, rect: Rect, save_to: Option<String>) -> Result<(), String> {
    if save_to.as_deref().is_some_and(|p| !p.to_ascii_lowercase().ends_with(".png")) {
        return Err("snapshot:png".into());
    }
    let png = take(&webview, rect)?;
    match save_to {
        Some(path) => std::fs::write(&path, &png).map_err(|e| e.to_string()),
        None => copy_png(&webview, png),
    }
}

/// A PNG on the clipboard, as "Copy image" puts it there: from the main
/// thread, where the snapshot was taken.
pub fn copy_png(webview: &tauri::Webview, png: Vec<u8>) -> Result<(), String> {
    let (tx, rx) = mpsc::channel();
    webview.with_webview(move |_| drop(tx.send(platform::copy(&png)))).map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5)).map_err(|_| "snapshot:timeout".to_string())?
}

#[cfg(target_os = "macos")]
mod platform {
    use super::Rect;
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage, NSPasteboard, NSPasteboardTypePNG};
    use objc2_core_foundation::{CGPoint, CGRect, CGSize};
    use objc2_foundation::{NSData, NSDictionary, NSError, NSNumber};
    use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};
    use std::sync::mpsc::Sender;

    pub fn start(pw: tauri::webview::PlatformWebview, r: Rect, scale: f64, max_px: Option<u32>, tx: Sender<Result<Vec<u8>, String>>) {
        // with_webview runs this on the main thread
        let Some(mtm) = MainThreadMarker::new() else {
            let _ = tx.send(Err("snapshot:thread".into()));
            return;
        };
        unsafe {
            let wv: &WKWebView = &*(pw.inner() as *const WKWebView);
            let conf = WKSnapshotConfiguration::new(mtm);
            conf.setRect(CGRect::new(CGPoint::new(r.x, r.y), CGSize::new(r.width, r.height)));
            if let Some(w) = super::snapshot_points(r.width, scale, max_px) {
                conf.setSnapshotWidth(Some(&NSNumber::new_f64(w)));
            }
            let done = RcBlock::new(move |img: *mut NSImage, err: *mut NSError| {
                let out = match img.as_ref() {
                    Some(img) => png_of(img),
                    None => Err(err.as_ref().map(|e| e.localizedDescription().to_string()).unwrap_or_else(|| "snapshot:empty".into())),
                };
                let _ = tx.send(out);
            });
            wv.takeSnapshotWithConfiguration_completionHandler(Some(&conf), &done);
        }
    }

    fn png_of(img: &NSImage) -> Result<Vec<u8>, String> {
        let tiff = img.TIFFRepresentation().ok_or("snapshot:empty")?;
        let rep = NSBitmapImageRep::imageRepWithData(&tiff).ok_or("snapshot:empty")?;
        let png = unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }.ok_or("snapshot:empty")?;
        Ok(png.to_vec())
    }

    pub fn copy(png: &[u8]) -> Result<(), String> {
        let pb = NSPasteboard::generalPasteboard();
        pb.clearContents();
        let data = NSData::with_bytes(png);
        if unsafe { pb.setData_forType(Some(&data), NSPasteboardTypePNG) } {
            Ok(())
        } else {
            Err("snapshot:clipboard".into())
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{crop_px, dib, shrink, Rect};
    use std::sync::mpsc::Sender;
    use webview2_com::CapturePreviewCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
    use windows62::Win32::System::Com::{IStream, STREAM_SEEK_SET};
    use windows62::Win32::UI::Shell::SHCreateMemStream;

    pub fn start(pw: tauri::webview::PlatformWebview, r: Rect, scale: f64, max_px: Option<u32>, tx: Sender<Result<Vec<u8>, String>>) {
        let tx2 = tx.clone();
        let started = (|| -> Result<(), String> {
            unsafe {
                let core = pw.controller().CoreWebView2().map_err(|e| e.to_string())?;
                let stream = SHCreateMemStream(None).ok_or("snapshot:stream")?;
                let read = stream.clone();
                let handler = CapturePreviewCompletedHandler::create(Box::new(move |res| {
                    let out = res.map_err(|e| e.to_string()).and_then(|_| read_all(&read)).and_then(|png| crop(&png, r, scale, max_px));
                    let _ = tx2.send(out);
                    Ok(())
                }));
                core.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &handler).map_err(|e| e.to_string())
            }
        })();
        if let Err(e) = started {
            let _ = tx.send(Err(e));
        }
    }

    fn read_all(s: &IStream) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        let mut buf = vec![0u8; 64 * 1024];
        unsafe {
            s.Seek(0, STREAM_SEEK_SET, None).map_err(|e| e.to_string())?;
            loop {
                let mut n = 0u32;
                s.Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut n)).ok().map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                out.extend_from_slice(&buf[..n as usize]);
            }
        }
        Ok(out)
    }

    /// a PNG as RGBA rows, top first
    fn decode(png_bytes: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
        let mut dec = png::Decoder::new(png_bytes);
        dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut reader = dec.read_info().map_err(|e| e.to_string())?;
        let mut buf = vec![0; reader.output_buffer_size()];
        let info = reader.next_frame(&mut buf).map_err(|e| e.to_string())?;
        let px = &buf[..info.buffer_size()];
        let rgba = match info.color_type {
            png::ColorType::Rgba => px.to_vec(),
            png::ColorType::Rgb => px.as_chunks::<3>().0.iter().flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
            png::ColorType::GrayscaleAlpha => px.as_chunks::<2>().0.iter().flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
            png::ColorType::Grayscale => px.iter().flat_map(|&g| [g, g, g, 255]).collect(),
            png::ColorType::Indexed => return Err("snapshot:format".into()),
        };
        Ok((info.width, info.height, rgba))
    }

    fn encode(w: u32, h: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.write_header().and_then(|mut wr| wr.write_image_data(rgba)).map_err(|e| e.to_string())?;
        Ok(out)
    }

    fn crop(png_bytes: &[u8], r: Rect, scale: f64, max_px: Option<u32>) -> Result<Vec<u8>, String> {
        let (w, h, rgba) = decode(png_bytes)?;
        let (x, y, cw, ch) = crop_px(r, scale, (w, h)).ok_or("snapshot:hidden")?;
        let mut out = Vec::with_capacity((cw * ch * 4) as usize);
        for row in y..y + ch {
            let start = ((row * w + x) * 4) as usize;
            out.extend_from_slice(&rgba[start..start + (cw * 4) as usize]);
        }
        let (cw, ch, out) = match max_px {
            Some(m) => shrink(cw, ch, &out, m),
            None => (cw, ch, out),
        };
        encode(cw, ch, &out)
    }

    pub fn copy(png_bytes: &[u8]) -> Result<(), String> {
        use windows_sys::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW, SetClipboardData};
        use windows_sys::Win32::Foundation::GlobalFree;
        use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
        use windows_sys::Win32::System::Ole::CF_DIB;
        let (w, h, rgba) = decode(png_bytes)?;
        let bitmap = dib(w, h, &rgba);
        let name: Vec<u16> = "PNG\0".encode_utf16().collect();
        unsafe {
            if OpenClipboard(std::ptr::null_mut()) == 0 {
                return Err("snapshot:clipboard".into());
            }
            EmptyClipboard();
            let put = |format: u32, bytes: &[u8]| -> bool {
                let mem = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
                if mem.is_null() {
                    return false;
                }
                let p = GlobalLock(mem) as *mut u8;
                if p.is_null() {
                    GlobalFree(mem);
                    return false;
                }
                std::ptr::copy_nonoverlapping(bytes.as_ptr(), p, bytes.len());
                GlobalUnlock(mem);
                // the clipboard owns it from here; on failure it is ours to free
                if SetClipboardData(format, mem).is_null() {
                    GlobalFree(mem);
                    return false;
                }
                true
            };
            let png_format = RegisterClipboardFormatW(name.as_ptr());
            let ok = (png_format != 0 && put(png_format, png_bytes)) | put(CF_DIB as u32, &bitmap);
            CloseClipboard();
            if ok {
                Ok(())
            } else {
                Err("snapshot:clipboard".into())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_rect_is_cut_in_whole_pixels_inside_the_picture() {
        let r = Rect { x: 10.2, y: 20.0, width: 100.0, height: 50.0 };
        assert_eq!(crop_px(r, 2.0, (1000, 1000)), Some((20, 40, 200, 100)));
        // partly off the picture: only what is in it
        assert_eq!(crop_px(Rect { x: -5.0, y: 990.0, width: 20.0, height: 40.0 }, 1.0, (1000, 1000)), Some((0, 990, 15, 10)));
        // nothing left, or nonsense
        assert_eq!(crop_px(Rect { x: 2000.0, y: 0.0, width: 5.0, height: 5.0 }, 1.0, (1000, 1000)), None);
        assert_eq!(crop_px(Rect { x: f64::NAN, y: 0.0, width: 5.0, height: 5.0 }, 1.0, (10, 10)), None);
        assert_eq!(crop_px(r, 0.0, (10, 10)), None);
    }

    #[test]
    fn a_picture_for_an_agent_is_at_most_so_wide() {
        // macOS: points asked of WKWebView (pixels = points x scale)
        assert_eq!(snapshot_points(800.0, 2.0, Some(1280)), Some(640.0));
        assert_eq!(snapshot_points(600.0, 2.0, Some(1280)), None, "already narrow enough");
        assert_eq!(snapshot_points(1500.0, 1.0, Some(1280)), Some(1280.0));
        assert_eq!(snapshot_points(1500.0, 0.0, Some(1280)), Some(1280.0), "a nonsense scale counts as 1");
        assert_eq!(snapshot_points(1500.0, 2.0, None), None);
        // Windows: the pixels scaled down, the aspect kept, each the mean of its box
        let (w, h) = (4u32, 2u32);
        let mut rgba = Vec::new();
        for y in 0..h {
            for x in 0..w {
                let v = if x < 2 { 0 } else { 200 };
                rgba.extend_from_slice(&[v, (y * 100) as u8, 0, 255]);
            }
        }
        let (nw, nh, px) = shrink(w, h, &rgba, 2);
        assert_eq!((nw, nh), (2, 1));
        assert_eq!(px, vec![0, 50, 0, 255, 200, 50, 0, 255]);
        // narrow enough, or nonsense: untouched
        assert_eq!(shrink(w, h, &rgba, 8), (w, h, rgba.clone()));
        assert_eq!(shrink(w, h, &rgba[..8], 2).0, w, "too few bytes: left alone");
        let (bw, bh, big) = shrink(3000, 2000, &vec![7u8; 3000 * 2000 * 4], 1280);
        assert_eq!((bw, bh, big.len()), (1280, 853, 1280 * 853 * 4));
        assert!(big.iter().all(|&b| b == 7));
    }

    #[test]
    fn a_dib_is_bgra_bottom_up_after_its_header() {
        // two rows: red on top, blue at the bottom
        let rgba = [255, 0, 0, 255, 0, 0, 255, 128];
        let d = dib(1, 2, &rgba);
        assert_eq!(d.len(), 40 + 8);
        assert_eq!(&d[0..4], &40u32.to_le_bytes());
        assert_eq!(&d[8..12], &2i32.to_le_bytes(), "positive height: bottom row first");
        assert_eq!(&d[14..16], &32u16.to_le_bytes());
        assert_eq!(&d[40..44], &[255, 0, 0, 128], "blue first, as BGRA");
        assert_eq!(&d[44..48], &[0, 0, 255, 255]);
    }
}
