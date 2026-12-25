// The Dock / taskbar badge: how many sessions need the person while the window
// is not the one they are in. The frontend decides the number (the attention
// layer, src/lib/attention.ts + hooks/useAttention.ts: it is 0 while the window
// is focused) and sends it here; 0 clears the badge.
//
// macOS: the Dock icon's badge (`Window::set_badge_count`).
// Windows: the taskbar button's overlay icon (`Window::set_overlay_icon`) —
// tauri's badge count is unsupported there — a red disc with the number, drawn
// by `overlay_rgba` (nothing is bundled, no font is read).
use tauri::AppHandle;

#[tauri::command]
pub fn set_attention_badge(app: AppHandle, count: u32) {
    // the main WINDOW, whatever webviews it holds (never get_webview_window)
    let Some(w) = crate::main_window(&app) else { return };
    apply(&w, count);
}

#[cfg(not(target_os = "windows"))]
fn apply(w: &tauri::Window, count: u32) {
    // None removes the badge
    let _ = w.set_badge_count(if count == 0 { None } else { Some(i64::from(count)) });
}

#[cfg(target_os = "windows")]
fn apply(w: &tauri::Window, count: u32) {
    let icon = (count > 0).then(|| tauri::image::Image::new_owned(overlay_rgba(count), OVERLAY_SIZE, OVERLAY_SIZE));
    let _ = w.set_overlay_icon(icon);
}

/// The overlay is square; Windows scales it down to the taskbar's 16px (more at
/// a higher scale).
#[cfg(any(target_os = "windows", test))]
const OVERLAY_SIZE: u32 = 32;

/// 3×5 glyphs, one row per entry, the left column in the highest bit: the
/// digits 0-9 and a plus.
#[cfg(any(target_os = "windows", test))]
const FONT: [[u8; 5]; 11] = [
    [0b111, 0b101, 0b101, 0b101, 0b111], // 0
    [0b010, 0b110, 0b010, 0b010, 0b111], // 1
    [0b111, 0b001, 0b111, 0b100, 0b111], // 2
    [0b111, 0b001, 0b111, 0b001, 0b111], // 3
    [0b101, 0b101, 0b111, 0b001, 0b001], // 4
    [0b111, 0b100, 0b111, 0b001, 0b111], // 5
    [0b111, 0b100, 0b111, 0b101, 0b111], // 6
    [0b111, 0b001, 0b001, 0b001, 0b001], // 7
    [0b111, 0b101, 0b111, 0b101, 0b111], // 8
    [0b111, 0b101, 0b111, 0b001, 0b111], // 9
    [0b000, 0b010, 0b111, 0b010, 0b000], // +
];

/// RGBA pixels (OVERLAY_SIZE²) of a red disc with the number in white: 1-9 as
/// one big digit, 10 and more as "9+". Pure, so it is checked on any OS.
#[cfg(any(target_os = "windows", test))]
fn overlay_rgba(count: u32) -> Vec<u8> {
    let size = OVERLAY_SIZE as usize;
    let mut px = vec![0u8; size * size * 4];
    let (cx, cy, r) = (size as f32 / 2.0, size as f32 / 2.0, size as f32 / 2.0 - 1.0);
    // the disc, its edge anti-aliased by the distance from the circle
    for y in 0..size {
        for x in 0..size {
            let d = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
            let a = (r + 0.5 - d).clamp(0.0, 1.0);
            if a > 0.0 {
                let i = (y * size + x) * 4;
                px[i..i + 4].copy_from_slice(&[0xE0, 0x30, 0x30, (a * 255.0) as u8]);
            }
        }
    }
    let glyphs: Vec<usize> = if count >= 10 { vec![9, 10] } else { vec![count as usize] };
    // one glyph big, two a bit smaller so "9+" stays inside the disc
    let scale = if glyphs.len() == 1 { 4 } else { 3 };
    let gap = scale;
    let width = glyphs.len() * 3 * scale + (glyphs.len() - 1) * gap;
    let (x0, y0) = ((size - width) / 2, (size - 5 * scale) / 2);
    for (n, g) in glyphs.iter().enumerate() {
        let gx = x0 + n * (3 * scale + gap);
        for (row, bits) in FONT[*g].iter().enumerate() {
            for col in 0..3 {
                if (*bits >> (2 - col)) & 1 == 0 {
                    continue;
                }
                for dy in 0..scale {
                    for dx in 0..scale {
                        let i = ((y0 + row * scale + dy) * size + gx + col * scale + dx) * 4;
                        px[i..i + 4].copy_from_slice(&[0xFF, 0xFF, 0xFF, 0xFF]);
                    }
                }
            }
        }
    }
    px
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(px: &[u8], x: usize, y: usize) -> [u8; 4] {
        let i = (y * OVERLAY_SIZE as usize + x) * 4;
        [px[i], px[i + 1], px[i + 2], px[i + 3]]
    }
    const WHITE: [u8; 4] = [0xFF; 4];

    fn white(px: &[u8]) -> usize {
        px.chunks(4).filter(|p| *p == WHITE).count()
    }

    #[test]
    fn the_overlay_is_a_red_disc_with_clear_corners() {
        let px = overlay_rgba(3);
        assert_eq!(px.len(), (OVERLAY_SIZE * OVERLAY_SIZE * 4) as usize);
        // the corners are transparent, the edge of the disc is solid red
        assert_eq!(at(&px, 0, 0)[3], 0);
        assert_eq!(at(&px, 31, 31)[3], 0);
        assert_eq!(at(&px, 3, 16), [0xE0, 0x30, 0x30, 0xFF]);
    }

    #[test]
    fn each_digit_is_drawn_and_they_differ() {
        let shapes: Vec<Vec<u8>> = (1..=9).map(overlay_rgba).collect();
        for (i, a) in shapes.iter().enumerate() {
            assert!(white(a) > 40, "digit {} has ink", i + 1);
            for (j, b) in shapes.iter().enumerate() {
                assert_eq!(a == b, i == j, "{} vs {}", i + 1, j + 1);
            }
        }
        // a 1 is thinner than an 8
        assert!(white(&overlay_rgba(1)) < white(&overlay_rgba(8)));
    }

    #[test]
    fn ten_and_more_read_as_nine_plus() {
        let many = overlay_rgba(10);
        assert_eq!(many, overlay_rgba(99));
        assert_eq!(many, overlay_rgba(10_000));
        assert_ne!(many, overlay_rgba(9));
        // two glyphs at the smaller size stay inside the disc
        for y in 0..OVERLAY_SIZE as usize {
            for x in 0..OVERLAY_SIZE as usize {
                if at(&many, x, y) == WHITE {
                    let d = ((x as f32 + 0.5 - 16.0).powi(2) + (y as f32 + 0.5 - 16.0).powi(2)).sqrt();
                    assert!(d < 15.0, "ink at {x},{y} reaches the edge");
                }
            }
        }
    }

    #[test]
    fn the_glyph_is_centred() {
        let px = overlay_rgba(8);
        let (mut min_x, mut max_x) = (usize::MAX, 0);
        let (mut min_y, mut max_y) = (usize::MAX, 0);
        for y in 0..OVERLAY_SIZE as usize {
            for x in 0..OVERLAY_SIZE as usize {
                if at(&px, x, y) == WHITE {
                    min_x = min_x.min(x);
                    max_x = max_x.max(x);
                    min_y = min_y.min(y);
                    max_y = max_y.max(y);
                }
            }
        }
        // 12 × 20 pixels in the middle of 32 × 32
        assert_eq!((min_x, max_x), (10, 21));
        assert_eq!((min_y, max_y), (6, 25));
    }
}
