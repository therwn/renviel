// The macOS install window's background (owner, 2026-12-02): the sign-in
// screen's dot field — a 14 pt
// grid of 1 pt dots, a few lit at random, a slow interference across it — a
// calm patch in the ground's colour under each icon and its label, and the
// way from the app to Applications drawn in dots that brighten toward a
// chevron of dots. Plain Node, no dependencies: it rasterises the dots itself
// and writes PNGs with zlib.
//
//   node src-tauri/scripts/dmg-background.mjs
//     → src-tauri/dmg/background.png (660 × 400) and background@2x.png
//       (1320 × 800), then background.tiff with both (tiffutil, macOS), which
//       tauri.conf.json's bundle.macOS.dmg.background names: Finder draws the
//       sharp one on a Retina screen.
//
// The icons' spots live in tauri.conf.json (appPosition /
// applicationFolderPosition) and here (APP / FOLDER): keep them together
// (src/dmg-background.test.ts checks it).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const W = 660;
export const H = 400;
/** the icons' centres (Finder's coordinates: points from the top left).
 *  What is centred is what the eye sees of the icon WITH its label (owner,
 *  2026-12-02: centring the icons alone left the pair low): from the top of
 *  the icon's artwork (y - 52: a macOS icon leaves ~12 pt clear inside its
 *  128 pt box, measured in the real window) to the label pill's foot
 *  (y + 83 + 11), centred in the 400 and lifted 3 pt for the eye. */
export const APP = { x: 180, y: 176 };
export const FOLDER = { x: 480, y: 176 };
/** the top of the icon's artwork above its centre */
export const ART_TOP = 52;
const GROUND = [16, 16, 17];
/** the window: the picture plus Finder's 28 pt title bar (tauri.conf's
 *  windowSize counts it, so a 400 pt picture needs a 428 pt window) */
export const TITLE_BAR = 28;
/** where Finder writes a label: under the icon's centre (128 pt icons) */
export const LABEL_DY = 83;
/** the labels' widths in Finder's 13 pt system font, measured */
const LABEL_W = { app: 51, folder: 88 };

/** the drafts' fixed random, so every build draws the same picture */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** the picture at `scale` (1 or 2) as RGB bytes */
export function render(scale) {
  const w = W * scale;
  const h = H * scale;
  const px = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) px.set(GROUND, i * 3);

  // a round dot of radius r (points) at (x, y), white at alpha a, antialiased
  const dot = (x, y, r, a, col = [255, 255, 255]) => {
    const cx = x * scale;
    const cy = y * scale;
    const R = r * scale;
    for (let yy = Math.floor(cy - R - 1); yy <= Math.ceil(cy + R + 1); yy++) {
      if (yy < 0 || yy >= h) continue;
      for (let xx = Math.floor(cx - R - 1); xx <= Math.ceil(cx + R + 1); xx++) {
        if (xx < 0 || xx >= w) continue;
        const d = Math.hypot(xx + 0.5 - cx, yy + 0.5 - cy);
        const cov = Math.max(0, Math.min(1, R + 0.5 - d));
        if (!cov) continue;
        const k = a * cov;
        const i = (yy * w + xx) * 3;
        for (let c = 0; c < 3; c++) px[i + c] = px[i + c] * (1 - k) + col[c] * k;
      }
    }
  };

  // 1. the dot field (the draft's grid(): pitch 14, r 0.95, alpha 0.14, 5 % lit)
  const R = rng(7);
  const pitch = 14;
  for (let y = pitch / 2; y < H; y += pitch) {
    for (let x = pitch / 2; x < W; x += pitch) {
      let al = 0.14 * (0.7 + 0.45 * (0.5 + 0.5 * Math.sin(x * 0.018 + y * 0.011) * Math.sin(x * 0.007 - y * 0.021 + 1.3)));
      if (R() < 0.05) al = 0.14 + 0.22 + R() * 0.3;
      al *= 0.5 + 0.5 * Math.min(1, (y / H) * 1.6);
      if (al > 0.005) dot(x, y, 0.95, al);
    }
  }

  // 2. a calm patch in the ground's colour under each icon and its label
  for (const c of [APP, FOLDER]) {
    const rx = 92;
    const ry = 88;
    const m = Math.max(rx, ry);
    const gx = c.x;
    const gy = c.y + 18;
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        const dx = ((xx + 0.5) / scale - gx) / (rx / m);
        const dy = ((yy + 0.5) / scale - gy) / (ry / m);
        const d = Math.hypot(dx, dy);
        if (d >= m) continue;
        const t = Math.max(0, (d - 10) / (m - 10));
        const a = t < 0.55 ? 1 - (0.1 * t) / 0.55 : 0.9 * (1 - (t - 0.55) / 0.45);
        const i = (yy * w + xx) * 3;
        for (let k = 0; k < 3; k++) px[i + k] = px[i + k] * (1 - a) + GROUND[k] * a;
      }
    }
  }

  // 3. a light pill under each label: with a picture behind them Finder writes
  // the labels in black, dark theme or not (seen 2026-12-02), so they need a
  // light ground. Centred where Finder puts the label: 83 pt under the icon's
  // centre (128 pt icons); as wide as the name plus 12 pt a side.
  for (const [c, textW] of [
    [APP, LABEL_W.app],
    [FOLDER, LABEL_W.folder],
  ]) pill(c.x, c.y + LABEL_DY, textW + 24, 22, [226, 228, 236], 0.88);

  // 4. the way, in dots that brighten toward a chevron of dots
  const gap = 9;
  const y = APP.y;
  const x0 = APP.x + 74;
  const x1 = FOLDER.x - 74;
  const n = Math.floor((x1 - x0) / gap);
  for (let i = 0; i <= n; i++) {
    const k = i / n;
    dot(x0 + i * gap, y, 1.5 * (0.8 + 0.4 * k), 0.25 + 0.65 * k);
  }
  const tip = x1 + gap * 0.6;
  for (let j = 1; j <= 3; j++) for (const s of [-1, 1]) dot(tip - j * gap * 0.62, y + s * j * gap * 0.62, 1.65, 0.9);
  dot(tip, y, 1.8, 0.9);

  // a pill (a box with fully round ends) centred at (x, y), antialiased
  function pill(x, y, pw, ph, col, a) {
    const r = (ph / 2) * scale;
    const hw = (pw / 2) * scale - r;
    const cx = x * scale;
    const cy = y * scale;
    for (let yy = Math.floor(cy - r - 1); yy <= Math.ceil(cy + r + 1); yy++) {
      for (let xx = Math.floor(cx - hw - r - 1); xx <= Math.ceil(cx + hw + r + 1); xx++) {
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const dx = Math.max(0, Math.abs(xx + 0.5 - cx) - hw);
        const dy = yy + 0.5 - cy;
        const cov = Math.max(0, Math.min(1, r + 0.5 - Math.hypot(dx, dy)));
        if (!cov) continue;
        const k = a * cov;
        const i = (yy * w + xx) * 3;
        for (let c2 = 0; c2 < 3; c2++) px[i + c2] = px[i + c2] * (1 - k) + col[c2] * k;
      }
    }
  }

  const out = Buffer.alloc(w * h * 3);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(255, Math.round(px[i])));
  return { w, h, rgb: out };
}

// ---------------------------------------------------------------- PNG

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** an 8-bit RGB PNG; `dpi` goes into pHYs (144 = a Retina image's 2×) */
export function png({ w, h, rgb }, dpi) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const phys = Buffer.alloc(9);
  const ppm = Math.round(dpi / 0.0254);
  phys.writeUInt32BE(ppm, 0);
  phys.writeUInt32BE(ppm, 4);
  phys[8] = 1; // metres
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("pHYs", phys),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function main() {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dmg");
  fs.mkdirSync(dir, { recursive: true });
  const one = path.join(dir, "background.png");
  const two = path.join(dir, "background@2x.png");
  fs.writeFileSync(one, png(render(1), 72));
  fs.writeFileSync(two, png(render(2), 144));
  // one TIFF holding both: Finder picks the sharp one on a Retina screen
  if (process.platform === "darwin") {
    execFileSync("tiffutil", ["-cathidpicheck", one, two, "-out", path.join(dir, "background.tiff")]);
  }
  console.log(`wrote ${path.relative(process.cwd(), dir)}/background{.png,@2x.png,.tiff}`);
}

const self = fs.realpathSync(fileURLToPath(import.meta.url));
if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === self) main();
