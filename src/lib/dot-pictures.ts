// Dot pictures (owner, 2026-11-30): backgrounds made of the app's dot grid —
// every dot of one grid gets a brightness, a size and a colour from a picture
// function, so a mountain range, a sunset or a night sky shows up out of the
// same dots Welcome uses. Pure (no DOM but the canvas it is handed), so the
// pictures are tested and the approved draft drew the same ones.
// `DotBackdrop.tsx` puts them on screen. Since
// 2026-12-07 ("Backgrounds") there are also kinds the person tunes — a
// gradient, lines / grid / contours, grain, their own picture — further down.
//
// A picture is drawn in WINDOW coordinates (u = x / window width), so the
// window's ground and the main card draw one continuous scene: it reads as
// one full-screen picture behind the app, not a pattern inside a box.

/** a dot: brightness 0..1, hue, saturation %, and (optional) how far it sits
 *  off its grid point, in pitches (grain jitters its dots) */
export type Dot = readonly [number, number, number, number?, number?];
/** where a dot sits on the WINDOW's grid: column `i`, row `j` (integers, the
 *  same for both canvases), and `n` = dots per window height. The patterns
 *  (lines, grain) work in dots so they stay crisp at any spacing. */
export interface Cell {
  i: number;
  j: number;
  n: number;
}
export type Picture = (u: number, v: number, a: number, t: number, g?: Cell) => Dot;

// ---- noise (a fixed permutation: the same picture every start)
const PERM = new Uint8Array(512);
(() => {
  const p = [...Array(256).keys()];
  let s = 7;
  for (let i = 255; i > 0; i--) {
    s = (s * 16807) % 2147483647;
    const j = s % (i + 1);
    [p[i], p[j]] = [p[j], p[i]];
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
})();
const fade = (t: number) => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** a hue between two, the short way round the wheel */
const lerpHue = (a: number, b: number, t: number) => {
  const d = ((((b - a) % 360) + 540) % 360) - 180;
  return (a + d * t + 360) % 360;
};
export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
export const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export function vnoise(x: number, y: number): number {
  const X = Math.floor(x);
  const Y = Math.floor(y);
  const h = (i: number, j: number) => PERM[(PERM[(X + i) & 255] + Y + j) & 255] / 255;
  const u = fade(x - X);
  const v = fade(y - Y);
  return lerp(lerp(h(0, 0), h(1, 0), u), lerp(h(0, 1), h(1, 1), u), v);
}
export function fbm(x: number, y: number, oct = 4): number {
  let a = 0;
  let f = 1;
  let w = 0.5;
  let s = 0;
  for (let i = 0; i < oct; i++) {
    a += w * vnoise(x * f, y * f);
    s += w;
    f *= 2;
    w *= 0.5;
  }
  return a / s;
}
/** a sparse star field that twinkles with time */
const star = (x: number, y: number, t: number, density = 0.94) => {
  const n = vnoise(x * 90, y * 90);
  if (n < density) return 0;
  return clamp01((n - density) / (1 - density)) * (0.6 + 0.4 * Math.sin(t * 2 + n * 40));
};
/** a mountain range's skyline at x: sharp peaks (a triangle wave whose
 *  phase and height wander) roughened by noise */
const ridge = (x: number, base: number, amp: number, freq: number, seed: number) => {
  const f = x * freq + fbm(x * 0.7 + seed, seed) * 1.5;
  const tri = 1 - Math.abs(2 * (f - Math.floor(f)) - 1);
  const tall = 0.55 + 0.45 * vnoise(Math.floor(f) + seed, seed);
  return base - amp * (0.7 * tri * tall + 0.3 * fbm(x * freq * 4 + seed, seed * 2, 4));
};

// ---- the pictures --------------------------------------------------------

/** Mountains at dusk: a bright warm sky behind three dark ranges (snow on
 *  the far one), mist between them, a pine forest in front and a still lake
 *  reflecting it all. Light is what the dots draw: the sky glows, the ranges
 *  stand out as silhouettes. */
export const mountains: Picture = (u, v, a, t) => {
  const x = u * a;
  const LAKE = 0.86;
  const scene = (vv: number): Dot => {
    const g = clamp01(vv / 0.6);
    let I = 0.2 + Math.pow(g, 1.2) * 0.62;
    let h = lerp(250, 395, Math.pow(g, 1.3)) % 360;
    let s = lerp(50, 85, g);
    const sun = Math.hypot((u - 0.68) * a, vv - 0.43);
    if (sun < 0.05) return [1, 42, 95];
    if (sun < 0.3) {
      I = Math.max(I, 0.98 - (sun - 0.05) * 2.4);
      h = lerpHue(40, h, clamp01((sun - 0.05) / 0.25));
      s = 90;
    }
    const st = star(x, vv, t);
    if (vv < 0.28 && st) I = Math.max(I, 0.4 + st * 0.6);
    const r1 = ridge(x, 0.62, 0.38, 1.4, 3);
    const r2 = ridge(x, 0.75, 0.11, 2.4, 11);
    const r3 = 0.82 + Math.sin(x * 2.2) * 0.015;
    const pine = Math.abs(((x * 30) % 1) - 0.5) * 2;
    const top = r3 - 0.06 * (1 - pine) * (0.5 + 0.5 * vnoise(Math.floor(x * 30), 3));
    if (vv > top) return [0.05, 160, 30];
    if (vv > r2) return [clamp01(0.24 - (vv - r2) * 0.6), 224, 42];
    // mist hangs just above the near range
    const mist = smooth(0.05, 0, Math.abs(vv - (r2 - 0.025))) * (0.6 + 0.4 * fbm(x * 2 + t * 0.03, 1));
    if (vv > r1) {
      const snow = vv < r1 + 0.06 * (0.5 + 0.5 * vnoise(x * 12, 1)) && r1 < 0.44;
      if (snow) return [0.95, 210, 20];
      // the far range is paler (the air between): an even blue with a little
      // texture, darker toward its foot; the mist over it at the near range
      const rock = 0.5 - (vv - r1) * 0.5 + (vnoise(x * 18, vv * 18) - 0.5) * 0.1;
      return [clamp01(rock + mist * 0.4), mist > 0.3 ? 215 : 232, mist > 0.3 ? 18 : 48];
    }
    return [clamp01(I), h, s];
  };
  if (v < LAKE) return scene(v);
  const ripple = Math.sin(v * 140 + Math.sin(x * 6 + t * 0.6) * 2) * 0.012;
  const [I, h, s] = scene(LAKE - (v - LAKE) * 1.6 + ripple);
  return [clamp01(I * 0.75 + (Math.sin(v * 200 + x * 4 - t) > 0.9 ? 0.14 : 0)), h, s * 0.85];
};

/** Sunset over the sea: banded sky, lit clouds, the sun on the horizon, an
 *  island far off and a path of glitter on the water */
export const sunset: Picture = (u, v, a, t) => {
  const x = u * a;
  const HZ = 0.62;
  const sx = 0.55 * a;
  if (v < HZ) {
    const g = v / HZ;
    const h = g < 0.5 ? lerp(262, 322, g / 0.5) : lerp(330, 405, (g - 0.5) / 0.5) % 360;
    let I = 0.3 + Math.pow(g, 1.1) * 0.6;
    const sun = Math.hypot(x - sx, v - (HZ - 0.02));
    if (sun < 0.075) return [1, 44, 95];
    if (sun < 0.4) I = Math.max(I, 1 - (sun - 0.075) * 1.8);
    // the island on the horizon, left, dark against the glow
    const isl = HZ - 0.05 * smooth(0.17, 0.04, Math.abs(u - 0.2)) - 0.02 * fbm(x * 8, 2);
    if (v > isl && Math.abs(u - 0.2) < 0.17) return [0.08, 262, 35];
    // clouds: long dark bands with a bright lit underside
    const c = fbm(x * 1.4 + t * 0.02, v * 7, 5);
    if (c > 0.56 && v < HZ - 0.07) {
      const under = fbm(x * 1.4 + t * 0.02, (v + 0.012) * 7, 5) < 0.56;
      return under ? [1, lerp(20, 45, g), 95] : [0.16 + g * 0.12, 290 - g * 30, 45];
    }
    return [clamp01(I), h, 80];
  }
  const d = v - HZ;
  const wave = Math.sin(v * 160 - t * 1.5 + Math.sin(x * 14) * 1.6) * 0.5 + 0.5;
  const path = Math.abs(x - sx) < 0.09 + d * 1.1;
  const glit = path ? Math.pow(wave, 2.5) * (1 - d * 1.3) : 0;
  return [clamp01(0.1 + glit + (wave > 0.96 ? 0.12 : 0) + (1 - d * 3) * 0.12), path ? 38 : 268, path ? 92 : 45];
};

/** Night: a swirling sky with a band of stars, a crescent moon with its
 *  halo, hills with village lights, and the moon's path on a lake */
export const night: Picture = (u, v, a, t) => {
  const x = u * a;
  const LAKE = 0.84;
  const sky = (vv: number, reflect: boolean): Dot => {
    const cx = 0.4 * a;
    const cy = 0.3;
    const r = Math.hypot(x - cx, vv - cy);
    const sw = Math.sin(Math.atan2(vv - cy, x - cx) * 2 + r * 11 - t * 0.25 + fbm(x * 2, vv * 2) * 2.2) * 0.5 + 0.5;
    let I = 0.14 + Math.pow(sw, 2.2) * 0.62 * smooth(0.95, 0.05, r);
    let h = 214 + sw * 26;
    let s = 70;
    const band = smooth(0.16, 0, Math.abs(vv - (0.06 + u * 0.38)));
    I += band * 0.3 * fbm(x * 5, vv * 5, 3);
    const st = star(x, vv, t, 0.9 - band * 0.1);
    if (st) {
      I = Math.max(I, 0.5 + st * 0.5);
      s = 12;
    }
    const mx = 0.82 * a;
    const my = 0.2;
    const m = Math.hypot(x - mx, vv - my);
    const cut = Math.hypot(x - mx - 0.032, vv - my + 0.016);
    if (m < 0.065 && cut > 0.058) return [1, 50, 75];
    if (m < 0.26) {
      I = Math.max(I, 0.75 - m * 2.6);
      h = 48;
      s = 45;
    }
    if (reflect) return [clamp01(I), h, s];
    const h1 = 0.68 + Math.sin(x * 2.3 + 1) * 0.04 + fbm(x * 3, 5) * 0.04;
    const h2 = 0.76 + Math.sin(x * 3.7) * 0.03 + fbm(x * 4, 9) * 0.03;
    if (vv > h2) {
      const lit = vnoise(x * 70, vv * 70) > 0.84 && vv < h2 + 0.07;
      return lit ? [0.8 + 0.2 * Math.sin(t * 3 + x * 50), 40, 92] : [0.05, 240, 25];
    }
    if (vv > h1) return [0.12, 232, 30];
    return [clamp01(I), h, s];
  };
  if (v < LAKE) return sky(v, false);
  const [I, h, s] = sky(LAKE - (v - LAKE) * 2, true);
  const path = Math.abs(x - 0.82 * a) < 0.06 + (v - LAKE) * 0.6 && Math.sin(v * 220 - t * 1.2 + Math.sin(x * 20)) > 0.1;
  return [clamp01(I * 0.45 + (path ? 0.75 : 0)), path ? 48 : h, path ? 60 : s];
};

export const waves: Picture = (u, v, a, t) => {
  const y = v * 7 - Math.sin(u * a * 2.4 + t * 0.5) * 0.4 - fbm(u * a * 2, v * 2) * 0.8;
  const crest = Math.pow(Math.sin(y * Math.PI) * 0.5 + 0.5, 6);
  return [clamp01(0.18 + crest * 0.82 * (0.4 + v * 0.7)), 200 - crest * 10, 60];
};

export const nebula: Picture = (u, v, a, t) => {
  const x = u * a * 2.2;
  const y = v * 2.2;
  const w = fbm(x + fbm(x + t * 0.05, y) * 1.5, y + fbm(x, y - t * 0.04) * 1.5, 5);
  const st = star(u * a, v, t, 0.95);
  return [clamp01(st ? 0.9 : Math.pow(w, 1.8) * 2), 260 + w * 130, st ? 10 : 75];
};

export const dunes: Picture = (u, v, a, t) => {
  if (v < 0.3) return [clamp01(0.2 + v * 0.9), 30 + v * 60, 60];
  const y = v * 3 + Math.sin(u * a * 2.2 + t * 0.15) * 0.3 + fbm(u * a * 1.4, v) * 0.7;
  const b = Math.sin(y * 5) * 0.5 + 0.5;
  return [clamp01(0.22 + b * b * 0.78), 28 + b * 8, 70];
};

export const flow: Picture = (u, v, a, t) => {
  const dx = (u - 0.5) * a;
  const dy = v - 0.5;
  const r = Math.hypot(dx, dy);
  const th = Math.atan2(dy, dx);
  const q = Math.sin(th * 3 + r * 18 - t * 0.8 + Math.sin(r * 6) * 1.5) * 0.5 + 0.5;
  return [clamp01(0.08 + Math.pow(q, 2.5) * (1.3 - r)), 170 + r * 150, 70];
};

export const PICTURES = { mountains, sunset, night, waves, nebula, dunes, flow } as const;
export type PictureId = keyof typeof PICTURES;
export const PICTURE_IDS = Object.keys(PICTURES) as PictureId[];

// ---- the kinds the person tunes (2026-12-07: more than dot scenes, and
// each can be adjusted): each is a factory taking its settings and
// returning a Picture on the same grid, so colour, spacing, size, strength and
// motion work for them exactly as for the scenes above. The still frame is
// t = 3 (DotBackdrop), so a drift is measured from there: a still gradient
// sits exactly at the angle or centre chosen.

/** the kinds besides the scenes, in the picker's order */
export const KIND_IDS = ["gradient", "lines", "grain", "image"] as const;
export type KindId = (typeof KIND_IDS)[number];

/** an integer hash of a window cell (and a frame / channel), 0..1 */
export function hash3(i: number, j: number, k = 0): number {
  let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(k | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** a cell for a picture called without one (a test): 100 dots a window high */
const cellOf = (u: number, v: number, a: number, g?: Cell): Cell => g ?? { i: Math.round(u * a * 100), j: Math.round(v * 100), n: 100 };

export interface GradientOpts {
  shape: "linear" | "radial";
  /** linear: the direction it brightens toward, degrees (0 = right, 90 = down) */
  angle: number;
  /** radial: the bright centre, 0..1 of the window */
  x: number;
  y: number;
  /** its own two colours (hues), faint end to bright end */
  from: number;
  to: number;
}

/** 0..1 along a gradient at u, v: linear runs edge to edge of the window
 *  along `angle`, radial falls from the centre to the farthest corner */
export function gradientAt(o: GradientOpts, u: number, v: number, a: number, t = 3): number {
  const d = t - 3;
  if (o.shape === "radial") {
    const cx = o.x + Math.sin(d * 0.13) * 0.05;
    const cy = o.y + Math.sin(d * 0.11) * 0.05;
    const far = Math.max(Math.hypot(cx * a, cy), Math.hypot((1 - cx) * a, cy), Math.hypot(cx * a, 1 - cy), Math.hypot((1 - cx) * a, 1 - cy));
    return 1 - clamp01(Math.hypot((u - cx) * a, v - cy) / Math.max(1e-6, far));
  }
  const th = (o.angle * Math.PI) / 180 + Math.sin(d * 0.15) * 0.14;
  const c = Math.cos(th);
  const s = Math.sin(th);
  const ext = (a * Math.abs(c) + Math.abs(s)) / 2;
  return clamp01(0.5 + ((u - 0.5) * a * c + (v - 0.5) * s) / (2 * Math.max(1e-6, ext)));
}

/** Gradient: the dots grow from faint to full across the window (a halftone),
 *  their hue going from one colour to the other; drifts slowly when it moves */
export const gradientPicture =
  (o: GradientOpts): Picture =>
  (u, v, a, t) => {
    const g = gradientAt(o, u, v, a, t);
    return [0.04 + 0.96 * g * g, lerpHue(o.from, o.to, g), 72];
  };

export interface LinesOpts {
  kind: "lines" | "grid" | "contours";
  /** dots between two lines (contours: on average) */
  gap: number;
  /** lines and grid: the lines' direction, degrees */
  angle: number;
}

/** how lit a dot is by the nearest of lines `gap` dots apart, `p` being its
 *  position across them in dots: the line's own dot full, its neighbours
 *  nothing, a sliding line shared between two */
export const onLine = (p: number, gap: number) => clamp01(1 - Math.abs(p - gap * Math.round(p / gap)));

/** the height field's mean slope (|∇fbm| of 3 octaves, measured), so the
 *  contours' levels can be set from the spacing wanted in dots */
export const CONTOUR_SLOPE = 0.47;
/** the contours' field runs over this many noise cells a window high */
const CONTOUR_SCALE = 1.9;

/** Lines and grid: straight lines of dots every `gap` dots (two sets at right
 *  angles for the grid, brighter where they cross); contours: the level lines
 *  of a smooth height field, on average `gap` dots apart, every fifth one
 *  brighter, like a map. When it moves, the whole pattern steps by one
 *  grid point at a time (a line split between two dots would go faint and
 *  soft half the time) and contours drift. */
export const linesPicture = (o: LinesOpts): Picture => {
  const gap = Math.max(2, o.gap);
  const th = (o.angle * Math.PI) / 180;
  const c = Math.cos(th);
  const s = Math.sin(th);
  // the step: the grid point (−1, 0 or 1 each way) nearest across the lines
  // (for a grid, between its two sets). Moving by a whole grid point only
  // translates the pattern, so at any angle every line keeps the same
  // sharpness; stepping a whole dot ALONG the slant would not (at 45° that
  // is 0.71 of a grid step, and the lines thickened and thinned)
  const [sx, sy] = o.kind === "grid" ? [(c - s) / Math.SQRT2, (s + c) / Math.SQRT2] : [c, s];
  const di = Math.round(sx) || 0;
  const dj = Math.round(sy) || 0;
  return (u, v, a, t, g0) => {
    const { i, j, n } = cellOf(u, v, a, g0);
    const d = t - 3;
    if (o.kind === "contours") {
      // a slope of `levels·SLOPE·SCALE/n` levels per dot puts lines `gap` dots apart
      const levels = n / (gap * CONTOUR_SLOPE * CONTOUR_SCALE);
      const z = (ii: number, jj: number) => fbm((ii / n) * CONTOUR_SCALE + d * 0.02, (jj / n) * CONTOUR_SCALE - d * 0.014, 3) * levels;
      const z0 = z(i, j);
      const k0 = Math.floor(z0);
      const kr = Math.floor(z(i + 1, j));
      const kd = Math.floor(z(i, j + 1));
      const hue = 200 + (z0 / levels) * 120;
      // a level line passes between this dot and the next one right or down
      if (k0 === kr && k0 === kd) return [0.03, hue, 60];
      const k = Math.max(k0, kr, kd);
      return [k % 5 === 0 ? 1 : 0.62, hue, 66];
    }
    // whole grid points only: a line is always on the same dots, never split
    const k = Math.floor(d * 0.4);
    const x = i + k * di;
    const y = j + k * dj;
    const l1 = onLine(x * c + y * s, gap);
    const l2 = o.kind === "grid" ? onLine(-x * s + y * c, gap) : 0;
    // a crossing: this dot is the nearest one to both lines
    const I = Math.max(l1, l2) * (l1 > 0.5 && l2 > 0.5 ? 1 : 0.78);
    return [clamp01(0.03 + I), l2 > l1 ? 250 : 210, 60];
  };
};

export interface GrainOpts {
  /** film: random specks that flicker; paper: fibres and flecks, still */
  kind: "film" | "paper";
  /** the share of dots lit, 0..1 */
  density: number;
}

/** Grain: fine dots of random size a little off their grid point, like film
 *  grain or paper; film flickers slowly when it moves: each dot holds a
 *  random brightness, then fades to its next one, on a phase of its own, so
 *  a few change at any moment and the whole never dims or brightens. */
export const grainPicture =
  (o: GrainOpts): Picture =>
  (u, v, a, t, g0) => {
    const { i, j } = cellOf(u, v, a, g0);
    const dens = clamp01(o.density);
    const jx = (hash3(i, j, 7) - 0.5) * 0.7;
    const jy = (hash3(i, j, 9) - 0.5) * 0.7;
    if (o.kind === "paper") {
      // long soft fibres across the sheet, flecks scattered over them
      const fibre = fbm(u * a * 3 + fbm(u * a * 9, v * 9, 2) * 0.6, v * 22, 3);
      const fleck = hash3(i, j, 1) > 1 - dens * 0.35 ? 0.45 + 0.55 * hash3(i, j, 2) : 0;
      return [clamp01(Math.max(fleck, Math.pow(fibre, 2.2) * dens * 1.6)), 36, 28, jx, jy];
    }
    const lit = (r: number) => (r > 1 - dens ? Math.pow((r - (1 - dens)) / Math.max(1e-6, dens), 0.8) : 0);
    const f = (t - 3) * 0.6 + hash3(i, j, 5);
    const k = Math.floor(f);
    // the fade between two lit values (never between the raw randoms, whose
    // midpoint would fall under the threshold) over the last 40% of a step
    const b = lerp(lit(hash3(i, j, k)), lit(hash3(i, j, k + 1)), smooth(0.6, 1, f - k));
    return [clamp01(b), 30, 12, jx, jy];
  };

/** a picture's samples: brightness 0..1, hue and saturation % per pixel */
export interface ImageSample {
  w: number;
  h: number;
  lum: Float32Array;
  hue: Float32Array;
  sat: Float32Array;
}

/** RGBA pixels (getImageData) to samples: Rec. 709 luma (a transparent pixel
 *  is unlit), and each pixel's hue and saturation. Pure, so it is tested. */
export function sampleImage(data: ArrayLike<number>, w: number, h: number): ImageSample {
  const n = w * h;
  const lum = new Float32Array(n);
  const hue = new Float32Array(n);
  const sat = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const al = data[k * 4 + 3] / 255;
    const r = (data[k * 4] / 255) * al;
    const g = (data[k * 4 + 1] / 255) * al;
    const b = (data[k * 4 + 2] / 255) * al;
    lum[k] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const mx = Math.max(r, g, b);
    const c = mx - Math.min(r, g, b);
    let hh = 0;
    if (c > 1e-6) {
      if (mx === r) hh = ((g - b) / c) % 6;
      else if (mx === g) hh = (b - r) / c + 2;
      else hh = (r - g) / c + 4;
    }
    hue[k] = (hh * 60 + 360) % 360;
    sat[k] = mx > 1e-6 ? (c / mx) * 100 : 0;
  }
  return { w, h, lum, hue, sat };
}

/** Where u, v of a window of aspect `a` falls on a picture of aspect `ia`
 *  when the picture covers the window (cropped at the centre, never
 *  stretched), 0..1 on the picture */
export function coverUv(u: number, v: number, a: number, ia: number): [number, number] {
  if (a > ia) return [u, 0.5 + (v - 0.5) * (ia / a)];
  return [0.5 + (u - 0.5) * (a / ia), v];
}

export interface ImageOpts {
  /** 1 = as it is; more pulls the light and the dark apart */
  contrast: number;
  /** bright parts of the picture get the small dots */
  invert: boolean;
}

/** a sample between pixel centres, blended from the four around it, so a
 *  grid finer than the stored copy shows smooth steps, not blocks */
export function sampleAt(img: ImageSample, x: number, y: number): [number, number, number] {
  const fx = Math.min(img.w - 1, Math.max(0, x * img.w - 0.5));
  const fy = Math.min(img.h - 1, Math.max(0, y * img.h - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(img.w - 1, x0 + 1);
  const y1 = Math.min(img.h - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const k00 = y0 * img.w + x0;
  const k10 = y0 * img.w + x1;
  const k01 = y1 * img.w + x0;
  const k11 = y1 * img.w + x1;
  const mix = (f: Float32Array) => lerp(lerp(f[k00], f[k10], tx), lerp(f[k01], f[k11], tx), ty);
  const hue = lerpHue(lerpHue(img.hue[k00], img.hue[k10], tx), lerpHue(img.hue[k01], img.hue[k11], tx), ty);
  return [mix(img.lum), hue, mix(img.sat)];
}

/** Your own picture as dots: each dot takes the brightness and colour of the
 *  picture under it, the picture covering the window. Still (ignores t); the
 *  samples are made once per picture (lib/bg-image.ts), so a redraw on a
 *  resize only looks them up. */
export const imagePicture = (img: ImageSample, o: ImageOpts): Picture => {
  const ia = img.w / Math.max(1, img.h);
  return (u, v, a) => {
    const [x, y] = coverUv(u, v, a, ia);
    const [lum, hue, sat] = sampleAt(img, x, y);
    const L = clamp01((lum - 0.5) * o.contrast + 0.5);
    return [o.invert ? 1 - L : L, hue, sat];
  };
};

/** The settings a background is made from (Appearance's bg_* fields). */
export interface BgLook {
  bg_picture: string;
  bg_grad_shape: GradientOpts["shape"];
  bg_grad_angle: number;
  bg_grad_x: number;
  bg_grad_y: number;
  bg_grad_from: number;
  bg_grad_to: number;
  bg_lines_kind: LinesOpts["kind"];
  bg_lines_gap: number;
  bg_lines_angle: number;
  bg_grain_kind: GrainOpts["kind"];
  bg_grain_density: number;
  bg_image_contrast: number;
  bg_image_invert: boolean;
}

/** The picture a look draws, or null ("none", an unknown id, or your own
 *  picture before its samples are ready). */
export function pictureFor(l: BgLook, img?: ImageSample | null): Picture | null {
  switch (l.bg_picture) {
    case "gradient":
      return gradientPicture({ shape: l.bg_grad_shape, angle: l.bg_grad_angle, x: l.bg_grad_x, y: l.bg_grad_y, from: l.bg_grad_from, to: l.bg_grad_to });
    case "lines":
      return linesPicture({ kind: l.bg_lines_kind, gap: l.bg_lines_gap, angle: l.bg_lines_angle });
    case "grain":
      return grainPicture({ kind: l.bg_grain_kind, density: l.bg_grain_density });
    case "image":
      return img ? imagePicture(img, { contrast: l.bg_image_contrast, invert: l.bg_image_invert }) : null;
    default:
      return PICTURES[l.bg_picture as PictureId] ?? null;
  }
}

/** a background that never moves, whatever the motion setting: your own
 *  picture, and paper grain */
export const isStill = (l: Pick<BgLook, "bg_picture" | "bg_grain_kind">) => l.bg_picture === "image" || (l.bg_picture === "grain" && l.bg_grain_kind === "paper");

export interface DrawOpts {
  /** the grid's pitch, px */
  pitch: number;
  /** a lit dot's radius, px (an unlit one keeps Welcome's 0.5) */
  size: number;
  /** how strongly the picture shows, 0..1 */
  amount: number;
  /** "mono" = the text colour, "tint" = one hue, "full" = the picture's own */
  color: "mono" | "tint" | "full";
  tint: number;
  /** the theme's text colour as r, g, b (for "mono") */
  fg: readonly [number, number, number];
  light: boolean;
  /** a factor on everything (the chat's background is soft) */
  soft?: number;
}

/** A box in the canvas's own px (from its top left) */
export interface Covered {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Works out the dots of `pic` in the canvas's `w`×`h` box at `ox`,`oy` in a
 *  window `W`×`H` and hands each one to `put`: its centre and radius in the
 *  canvas's px and its colour as a key (`colourOf`). The grid is anchored to
 *  the window, so two canvases join seamlessly. `covered`: boxes an opaque
 *  surface hides (the cards over the window's ground, 2026-12-09: ~90 % of it
 *  at 1440×900); a dot whose every pixel falls inside one, wherever its jitter
 *  and size put it, isn't worked out at all. The colour is the alpha in the
 *  canvas's own 8-bit steps and the lightness in whole percents, so a colour
 *  is shared by many dots and each colour is drawn at once (2026-12-09). */
export function layoutDots(
  pic: Picture,
  o: DrawOpts,
  box: { ox: number; oy: number; w: number; h: number; W: number; H: number; covered?: readonly Covered[] },
  t: number,
  put: (x: number, y: number, r: number, key: number) => void
): void {
  const { ox, oy, w, h, W, H } = box;
  const p = Math.max(4, o.pitch);
  const a = W / Math.max(1, H);
  const soft = o.soft ?? 1;
  const x0 = p / 2 - (ox % p);
  const y0 = p / 2 - (oy % p);
  // the dot's place on the window's grid, the same in both canvases
  const cell: Cell = { i: 0, j: 0, n: H / p };
  // in the picture's own colours every dot carries the picture, like a
  // pointillist canvas: no dot falls under a third of the full size, so
  // the scene fills the window; one colour keeps Welcome's quiet grid
  const full = o.color === "full";
  const floor = full ? 0.28 * soft : 0.06 * soft;
  const r0 = full ? o.size * 0.42 : 0.5;
  // how far a dot's pixels reach from its cell's centre: the jitter (under
  // half a pitch), its radius, a pixel of anti-aliasing
  const reach = p / 2 + Math.max(o.size, r0) + 1;
  const covered = box.covered ?? [];
  // this row's hidden spans of centres, [from, to, from, to, …]
  const spans: number[] = [];
  for (let y = y0; y < h; y += p) {
    cell.j = Math.round((y + oy - p / 2) / p);
    spans.length = 0;
    for (const b of covered) {
      if (y - reach >= b.y0 && y + reach <= b.y1 && b.x1 - b.x0 > 2 * reach) spans.push(b.x0 + reach, b.x1 - reach);
    }
    for (let x = x0; x < w; x += p) {
      if (spans.length && hiddenAt(spans, x)) continue;
      cell.i = Math.round((x + ox - p / 2) / p);
      const [I0, hue, sat, jx = 0, jy = 0] = pic((x + ox) / W, (y + oy) / H, a, t, cell);
      const I = I0 * soft;
      const al = floor + I * o.amount * (1 - floor);
      if (al < 0.01) continue;
      const r = r0 + (o.size - r0) * Math.pow(I, 1.1);
      const A = Math.round(al * 255);
      const L = o.color === "mono" ? 0 : o.light ? 42 : Math.round(58 + I * 14);
      const hu = full ? ((Math.round(hue) % 360) + 360) % 360 : 0;
      const S = full ? Math.round(sat) : 0;
      put(x + jx * p, y + jy * p, r, ((hu * 101 + S) * 101 + L) * 256 + A);
    }
  }
}

/** A colour key's CSS colour and its r, g, b, a in 0..1 (not premultiplied) */
export interface DotColour {
  style: string;
  rgba: readonly [number, number, number, number];
}

/** the colour a key (from `layoutDots`) stands for, in `o`'s colouring */
export function colourOf(key: number, o: Pick<DrawOpts, "color" | "tint" | "fg">): DotColour {
  const A = key % 256;
  const L = Math.floor(key / 256) % 101;
  const S = Math.floor(key / (256 * 101)) % 101;
  const hu = Math.floor(key / (256 * 101 * 101));
  const al = (A / 255).toFixed(3);
  if (o.color === "mono") return { style: `rgba(${o.fg[0]},${o.fg[1]},${o.fg[2]},${al})`, rgba: [o.fg[0] / 255, o.fg[1] / 255, o.fg[2] / 255, A / 255] };
  const [hh, ss] = o.color === "tint" ? [Math.round(o.tint), 70] : [hu, S];
  return { style: `hsla(${hh},${ss}%,${L}%,${al})`, rgba: [...hslRgb(hh, ss / 100, L / 100), A / 255] };
}

/** hsl (hue in degrees, s and l in 0..1) as r, g, b in 0..1, as CSS does it */
export function hslRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const q = s * Math.min(l, 1 - l);
  const f = (n: number) => l - q * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)];
}

/** the colours of one colouring (`colourOf`), made once per colour: `use`
 *  once a frame, then `get` per dot */
export class Palette {
  private sig = "";
  private o: Pick<DrawOpts, "color" | "tint" | "fg"> = { color: "mono", tint: 0, fg: [0, 0, 0] };
  private map = new Map<number, DotColour>();
  use(o: Pick<DrawOpts, "color" | "tint" | "fg">): this {
    const sig = `${o.color}|${o.tint}|${o.fg.join(",")}`;
    if (sig !== this.sig || this.map.size > MAX_COLOURS) {
      this.sig = sig;
      this.map.clear();
    }
    this.o = o;
    return this;
  }
  get(key: number): DotColour {
    let c = this.map.get(key);
    if (!c) this.map.set(key, (c = colourOf(key, this.o)));
    return c;
  }
}
/** past this many colours (the full colouring can make a lot) start over */
const MAX_COLOURS = 4096;

/** Draws `pic` on a 2D canvas (`layoutDots` says which dots): each colour is
 *  one path and one fill (2026-12-09: a fill per dot cost the window's two
 *  processes ~90 % of a core at pitch 5, the graphics one most). The window's
 *  background draws with WebGL (`dot-gl.ts`, ~10 %); this one is for a canvas
 *  without it and the small previews in Settings. */
export function drawPicture(
  c: CanvasRenderingContext2D,
  pic: Picture,
  o: DrawOpts,
  box: { ox: number; oy: number; w: number; h: number; W: number; H: number; covered?: readonly Covered[] },
  t: number
): void {
  c.clearRect(0, 0, box.w, box.h);
  for (const g of groups.values()) g.length = 0;
  if (groups.size > MAX_COLOURS) groups.clear();
  layoutDots(pic, o, box, t, (x, y, r, key) => {
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push(x, y, r);
  });
  palette2d.use(o);
  for (const [key, d] of groups) {
    if (!d.length) continue;
    c.fillStyle = palette2d.get(key).style;
    c.beginPath();
    for (let k = 0; k < d.length; k += 3) {
      // a new circle, not a line from the last one
      c.moveTo(d[k] + d[k + 2], d[k + 1]);
      c.arc(d[k], d[k + 1], d[k + 2], 0, 6.2832);
    }
    c.fill();
  }
}

/** a colour's dots, `[x, y, r, x, y, r, …]`; kept between frames, so a
 *  moving picture doesn't make ~40,000 numbers of garbage 20 times a second */
const groups = new Map<number, number[]>();
const palette2d = new Palette();

function hiddenAt(spans: readonly number[], x: number): boolean {
  for (let k = 0; k < spans.length; k += 2) if (x >= spans[k] && x <= spans[k + 1]) return true;
  return false;
}
