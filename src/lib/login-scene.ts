// The moving backdrop of the sign-in screen and, since 2026-10-22, of the
// new-session screen (Welcome), as a pure model (no DOM, no canvas).
//
// The app's dot grid (a 28px pitch, 1px dots, the foreground at 10% — the
// scale Welcome's own drifting grid had) — moving by themselves, at random. Slow
// interference waves drift over the grid and light a soft, ever-changing
// scatter of its dots (a few in the app's spectral tints), and single dots
// twinkle here and there at moments no one can predict. There is no shape and
// no motif — nothing that could be read as an icon, a logo or a picture — and
// the dots keep their size: brightness carries all of the motion.
//
// Everything is a function of the loop phase u = t / LOOP_S (mod 1) built from
// continuous pieces, so the loop has no seam and no state: `sampleScene` fills
// a preallocated `Frame` for any t, and lib/login-paint.ts only draws what it
// finds there (on top of the still lattice, which it bakes once). Waves travel
// a whole number of cycles per loop; every twinkle repeats once or twice per
// loop at its own phase. What sits behind the form is damped by a mask, not
// removed: the lattice runs under the text.

export const LOOP_S = 28; // the loop Welcome's old grid drifted one pitch in
/** the frame shown when motion is reduced */
export const STILL_T = 6;
/** lattice pitch in CSS px — the app's dot grid */
export const PITCH = 28;
/** hues around the loop (sky → violet → fuchsia → mint → sky) */
export const PAL_N = 24;
/** `Frame.c` value for a dot in the foreground colour rather than a hue */
export const NEUTRAL = 255;

/** an unlit dot's radius — a 1px core with a soft rim to 1.5px — and what full
 *  brightness adds: a lit dot ends at ~1.6px */
export const DOT_R = 1.05;
export const R_GAIN = 0.55;
/** brightness under which a dot isn't drawn again on top of the still lattice */
const SHOW = 0.03;

// what the sign-in form covers (its column is max-w-sm = 384px, 336 of it
// text, and ~500px tall): effects fade to a fraction there, the lattice itself
// to a little over half
const COL_HALF_X = 196;
const COL_HALF_Y = 286;
const MASK_RAMP = 84;

/** The interference field: plane waves of these wavelengths (px), each going a
 *  whole number of cycles per loop (signed: which way it travels). Their sum's
 *  crests are what lights the dots. Directions and phases are drawn at random,
 *  from a seed: the sign-in screen picks a new one every time it opens. */
const WAVES = [
  { lam: 300, m: 2 },
  { lam: 210, m: -3 },
  { lam: 360, m: 3 },
  { lam: 175, m: -4 },
  { lam: 260, m: 4 },
];
/** two slower, wider waves that choose the hue of the lit dots */
const HUE_WAVES = [
  { lam: 760, m: 1 },
  { lam: 980, m: -1 },
];
// the sum of five waves (mean level, −1..1) is mostly small: a dot starts to light
// at CREST and is at full at FULL — about one dot in six is lit at any moment
const CREST = 0.02;
const FULL = 0.6;
const WAVE_AMP = 0.85; // brightness of a crest's peak
const TINT_MAX = 0.95; // how much of a bright crest shows in colour

const TWINKLE_SHARE = 0.28; // the share of dots that ever twinkle
const TWINKLE_COLOURED = 0.45; // …and of those, how many in a hue

const TAU = Math.PI * 2;
const frac = (x: number) => x - Math.floor(x);
const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
const smooth = (a: number, b: number, x: number) => {
  const k = clamp((x - a) / (b - a), 0, 1);
  return k * k * (3 - 2 * k);
};

/** small seeded PRNG (mulberry32) — a seed and a size always give the same sky */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── palette ──────────────────────────────────────────────────────────────
// the app's spectral edge (EdgeLight: sky, violet, fuchsia, mint) — pastel
// on the dark theme, deeper on the light one so it still reads on paper
type RGB = [number, number, number];
const STOPS_DARK: RGB[] = [
  [125, 211, 252],
  [196, 181, 253],
  [240, 171, 252],
  [134, 239, 172],
];
const STOPS_LIGHT: RGB[] = [
  [26, 140, 226],
  [115, 84, 232],
  [196, 62, 206],
  [14, 168, 112],
];

/** colour `i` of PAL_N around the loop, blended between the four stops */
export function hueRgb(light: boolean, i: number): RGB {
  const stops = light ? STOPS_LIGHT : STOPS_DARK;
  const p = (frac(i / PAL_N) * stops.length) % stops.length;
  const k = Math.floor(p);
  const f = p - k;
  const a = stops[k];
  const b = stops[(k + 1) % stops.length];
  return [
    Math.round(a[0] + (b[0] - a[0]) * f),
    Math.round(a[1] + (b[1] - a[1]) * f),
    Math.round(a[2] + (b[2] - a[2]) * f),
  ];
}

// ── the scene ────────────────────────────────────────────────────────────
export interface Scene {
  w: number;
  h: number;
  cx: number;
  cy: number;
  /** lattice: cell (i, j) — i, j counted from the window's centre dot — is
   *  index (j - jMin) * cols + (i - iMin) and sits at (x[k], y[k]) */
  iMin: number;
  iMax: number;
  jMin: number;
  jMax: number;
  cols: number;
  rows: number;
  count: number;
  x: Float32Array;
  y: Float32Array;
  /** 1 = clear of the form, less behind it: `baseMask` damps the still
   *  lattice a little, `fxMask` everything that moves a lot */
  baseMask: Float32Array;
  fxMask: Float32Array;
  /** per cell, the phase (radians) of each wave / hue wave there */
  wave: Float32Array;
  hueWave: Float32Array;
  /** dots that twinkle, `m` times a loop, `peak` bright; `hue` = NEUTRAL for white */
  twinkle: { cell: Int32Array; phase: Float32Array; m: Uint8Array; peak: Float32Array; hue: Uint8Array };
  // per-frame scratch
  neu: Float32Array;
  tint: Float32Array;
  hue: Uint8Array;
  tph: Float64Array;
  hph: Float64Array;
}

/** 0 inside the form's box, 1 beyond its soft edge */
function maskAt(cx: number, cy: number, x: number, y: number) {
  const dx = Math.abs(x - cx) - COL_HALF_X;
  const dy = Math.abs(y - cy) - COL_HALF_Y;
  const d = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0);
  return smooth(0, MASK_RAMP, d);
}

/** `seed` picks the sky (the waves' directions and phases, which dots twinkle
 *  when): the same seed and size always give the same one. */
export function buildScene(w: number, h: number, seed = 0x5eed1234): Scene {
  const P = PITCH;
  const cx = w / 2;
  const cy = h / 2;

  // lattice, centred on the window
  const iMin = -Math.ceil(cx / P);
  const iMax = Math.ceil((w - cx) / P);
  const jMin = -Math.ceil(cy / P);
  const jMax = Math.ceil((h - cy) / P);
  const cols = iMax - iMin + 1;
  const rows = jMax - jMin + 1;
  const count = cols * rows;
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const baseMask = new Float32Array(count);
  const fxMask = new Float32Array(count);
  for (let j = jMin; j <= jMax; j++) {
    for (let i = iMin; i <= iMax; i++) {
      const k = (j - jMin) * cols + (i - iMin);
      x[k] = cx + i * P;
      y[k] = cy + j * P;
      const free = maskAt(cx, cy, x[k], y[k]);
      baseMask[k] = 0.55 + 0.45 * free;
      fxMask[k] = 0.2 + 0.8 * free;
    }
  }

  // the waves: random directions and phases (drawn first, so they don't depend
  // on the window's size), and each cell's phase in every one of them
  const rand = rng(seed);
  const K = WAVES.length;
  const H = HUE_WAVES.length;
  const dir = [...WAVES, ...HUE_WAVES].map(() => rand() * TAU);
  const off = [...WAVES, ...HUE_WAVES].map(() => rand() * TAU);
  const wave = new Float32Array(count * K);
  const hueWave = new Float32Array(count * H);
  for (let k = 0; k < count; k++) {
    const rx = x[k] - cx;
    const ry = y[k] - cy;
    for (let q = 0; q < K; q++) {
      wave[k * K + q] = (TAU * (rx * Math.cos(dir[q]) + ry * Math.sin(dir[q]))) / WAVES[q].lam + off[q];
    }
    for (let q = 0; q < H; q++) {
      const d = dir[K + q];
      hueWave[k * H + q] = (TAU * (rx * Math.cos(d) + ry * Math.sin(d))) / HUE_WAVES[q].lam + off[K + q];
    }
  }

  // the twinkles: a share of the dots, each at its own random moment, one to
  // three times a loop; some in a hue that varies smoothly across the window
  const tc: number[] = [];
  const tp: number[] = [];
  const tm: number[] = [];
  const tk: number[] = [];
  const th: number[] = [];
  for (let k = 0; k < count; k++) {
    if (x[k] < 0 || x[k] > w || y[k] < 0 || y[k] > h) continue;
    // the draws are taken for every dot, so the sky doesn't shift when the share changes
    const roll = rand();
    const phase = rand();
    const m = 1 + Math.floor(rand() * 3);
    const peak = 0.45 + 0.55 * rand();
    const tone = rand();
    if (roll >= TWINKLE_SHARE) continue;
    tc.push(k);
    tp.push(phase);
    tm.push(m);
    tk.push(peak);
    th.push(tone < TWINKLE_COLOURED ? Math.floor(frac(0.15 + 0.8 * (x[k] / w) + 0.4 * (y[k] / h)) * PAL_N) % PAL_N : NEUTRAL);
  }

  return {
    w,
    h,
    cx,
    cy,
    iMin,
    iMax,
    jMin,
    jMax,
    cols,
    rows,
    count,
    x,
    y,
    baseMask,
    fxMask,
    wave,
    hueWave,
    twinkle: {
      cell: Int32Array.from(tc),
      phase: Float32Array.from(tp),
      m: Uint8Array.from(tm),
      peak: Float32Array.from(tk),
      hue: Uint8Array.from(th),
    },
    neu: new Float32Array(count),
    tint: new Float32Array(count),
    hue: new Uint8Array(count),
    tph: new Float64Array(K),
    hph: new Float64Array(H),
  };
}

// ── one frame ────────────────────────────────────────────────────────────
export interface Frame {
  /** dots to draw over the still lattice: position, radius, alpha, hue (or NEUTRAL) */
  n: number;
  x: Float32Array;
  y: Float32Array;
  r: Float32Array;
  a: Float32Array;
  c: Uint8Array;
}

export function createFrame(sc: Scene): Frame {
  // a lattice cell can draw two dots (neutral + hued)
  const cap = sc.count * 2 + 16;
  return {
    n: 0,
    x: new Float32Array(cap),
    y: new Float32Array(cap),
    r: new Float32Array(cap),
    a: new Float32Array(cap),
    c: new Uint8Array(cap),
  };
}

function pushDot(f: Frame, x: number, y: number, r: number, a: number, c: number) {
  const i = f.n++;
  f.x[i] = x;
  f.y[i] = y;
  f.r[i] = r;
  f.a[i] = a;
  f.c[i] = c;
}

/** Fills `f` with what the backdrop looks like at time t (seconds), on top of
 *  the still lattice. Periodic in LOOP_S; reuses the scene's and the frame's
 *  buffers, so a frame costs no allocation per dot. */
export function sampleScene(sc: Scene, t: number, f: Frame): void {
  const u = frac(t / LOOP_S);
  const { neu, tint, hue, fxMask, wave, hueWave, tph, hph } = sc;
  const K = WAVES.length;
  const H = HUE_WAVES.length;
  neu.fill(0);
  tint.fill(0);
  f.n = 0;
  for (let q = 0; q < K; q++) tph[q] = TAU * WAVES[q].m * u;
  for (let q = 0; q < H; q++) hph[q] = TAU * HUE_WAVES[q].m * u;

  // the waves: where their sum crests, a dot lights — and in a hue from the
  // slow wide waves where it is brightest
  for (let k = 0; k < sc.count; k++) {
    let sum = 0;
    for (let q = 0; q < K; q++) sum += Math.cos(wave[k * K + q] - tph[q]);
    const b = smooth(0, 1, (sum / K - CREST) / (FULL - CREST));
    const lift = WAVE_AMP * b * fxMask[k];
    if (lift < SHOW) continue;
    let hv = 0.5;
    for (let q = 0; q < H; q++) hv += (0.5 / H) * Math.cos(hueWave[k * H + q] - hph[q]);
    const tinted = TINT_MAX * smooth(0.2, 0.75, b);
    neu[k] += lift * (1 - tinted);
    tint[k] += lift * tinted;
    hue[k] = Math.floor(clamp(hv, 0, 0.999) * PAL_N);
  }

  // the twinkles: a sharp flash and a slow fade, at every dot's own moment
  const tw = sc.twinkle;
  for (let n = 0; n < tw.cell.length; n++) {
    const age = frac(u * tw.m[n] - tw.phase[n]);
    if (age > 0.2) continue;
    const b = age < 0.006 ? age / 0.006 : Math.exp(-(age - 0.006) / 0.032);
    if (b < 0.03) continue;
    const k = tw.cell[n];
    const v = tw.peak[n] * b * fxMask[k];
    if (tw.hue[n] === NEUTRAL) {
      neu[k] += v;
    } else {
      if (v > tint[k]) hue[k] = tw.hue[n];
      tint[k] += v;
    }
  }

  // the lattice: a neutral dot for what is faintly lit, a hued one on top of it
  // for what is coloured (both, where both are). Dots grow only a little.
  for (let k = 0; k < sc.count; k++) {
    const n = neu[k];
    const v = tint[k];
    if (n < SHOW && v < SHOW) continue;
    const r = DOT_R + R_GAIN * Math.min(1, n + v);
    if (n >= SHOW) pushDot(f, sc.x[k], sc.y[k], r, Math.min(1, n), NEUTRAL);
    if (v >= SHOW) pushDot(f, sc.x[k], sc.y[k], r, Math.min(1, v * 0.95), hue[k]);
  }
}
