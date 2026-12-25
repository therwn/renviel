// First snow's land (2026-12-24: the snow alone looks real, the houses and
// trees are flat dots): a flat winter picture on one grid of dots, the
// way Renviel draws its other backgrounds. Houses seen from the front, firs of
// stacked triangles, soft hills; a dot's size says how light it is, no shading,
// no perspective. Greys with lamplight as the one colour (no blue, no green).
// It stays far back (the snow is what should be seen): dark on the dark
// theme, pale on the light one, every tone well under the flakes'.
// Painted once per window size and theme; the painted snow (`snow-paint.ts`)
// falls in front of it.
import { clamp01, fbm, hash3, smooth, vnoise } from "./dot-pictures";

type RGB = readonly [number, number, number];
/** the grid's spacing, px */
export const LAND_PITCH = 6;
/** where the main area begins beside the open list: the scene is laid out past it */
export const LAND_LEFT = 330;
/** where the snow meets the sky, of the window's height */
const HORIZON = 0.785;

/** a dot's tone; its size is the other half of how light it reads */
const NIGHT = {
  air: [54, 53, 53], snow: [72, 71, 70], bright: [92, 91, 89], bough: [53, 52, 51], far: [50, 49, 49],
  edge: [95, 94, 92], wall: [66, 56, 49], trunk: [60, 52, 47], lamp: [178, 132, 74], glow: [92, 68, 45],
} satisfies Record<string, RGB>;
const DAY = {
  air: [200, 199, 198], snow: [198, 197, 195], bright: [192, 191, 189], bough: [174, 173, 171], far: [194, 193, 191],
  edge: [178, 177, 175], wall: [188, 175, 165], trunk: [178, 166, 157], lamp: [230, 178, 108], glow: [228, 206, 176],
} satisfies Record<string, RGB>;
/** the smallest dot drawn, of the biggest */
const LEAST = 0.36;
type Tone = keyof typeof NIGHT;

/** The land as cells of the grid: which tone a dot has and its size, 0 (none) … 1. */
export interface Land {
  cols: number;
  rows: number;
  tone: (Tone | "")[];
  size: Float32Array;
}

export function landDots(w: number, h: number, dark: boolean): Land {
  const P = LAND_PITCH;
  const cols = Math.ceil(w / P);
  const rows = Math.ceil(h / P);
  const L: Land = { cols, rows, tone: new Array<Tone | "">(cols * rows).fill(""), size: new Float32Array(cols * rows) };
  const put = (i: number, j: number, tone: Tone | "", size: number) => {
    if (i < 0 || j < 0 || i >= cols || j >= rows) return;
    L.tone[j * cols + i] = tone;
    L.size[j * cols + i] = size;
  };
  // sizes follow the window's height, whole dots
  const u = Math.min(1.25, Math.max(0.62, h / 900)) / P;
  const hor = (h * HORIZON) / P;
  const left = LAND_LEFT / P;
  const right = w / P;

  // the air low over the land, thinning upward
  for (let j = Math.floor(hor - 190 * u); j < rows; j++)
    for (let i = 0; i < cols; i++) put(i, j, "air", 0.24 * smooth(hor - 190 * u, hor, j));

  /** a hill: a light crest, its dots smaller further down */
  const hill = (top: (x: number) => number, deep: number, crest: number, foot: number) => {
    for (let i = 0; i < cols; i++) {
      const y = Math.round(top(i * P));
      for (let j = Math.max(0, y); j < rows; j++) {
        const d = clamp01((j - y) / deep);
        // wide soft waves, so the slope isn't a plain ramp
        const roll = 0.16 * (fbm((i * P) / 260 + deep, (j * P) / 46, 2) - 0.5);
        put(i, j, "snow", Math.max(0.08, crest + (foot - crest) * Math.pow(d, 0.7) + (d > 0 ? roll : 0)));
      }
    }
  };
  /** a fir: triangles one over the other, each with snow on the tips of its
   *  lowest boughs, thinning toward the middle */
  const fir = (x: number, base: number, tall: number, far: boolean, seed = 0) => {
    const cx = Math.round(x);
    const by = Math.round(base);
    const n = Math.max(5, Math.round(tall));
    const half = Math.max(2, Math.round(n * 0.27));
    const tiers = Math.max(2, Math.min(7, Math.round(1.6 + n / 8)));
    const stem = far ? 0 : Math.max(1, Math.round(n * 0.05));
    const span = n - stem;
    const width = (r: number) => {
      const t = Math.min(tiers - 1, Math.floor((r / span) * tiers));
      const ph = (r / span) * tiers - t;
      const out = Math.pow((t + 1) / tiers, 0.85) * half;
      // a tier starts well inside the one above it
      return Math.round(out * (0.42 * Math.min(1, (t + 0.4) / 1.4) + (1 - 0.42 * Math.min(1, (t + 0.4) / 1.4)) * ph));
    };
    for (let q = 0; q < span; q++) {
      const k = width(q);
      const hem = q === span - 1 || width(q + 1) < k;
      const over = q < span - 2 && width(q + 2) < width(q + 1);
      const y = by - n + 1 + q;
      // a bare dot on each side: the shape stands clear of what is behind it
      if (!far) for (const e of [-1, 1]) put(cx + e * (k + 1), y, "", 0);
      for (let d = -k; d <= k; d++) {
        if (far) {
          put(cx + d, y, "far", hem || Math.abs(d) === k ? 0.46 : 0.34);
          continue;
        }
        // how near the bough's tip, 0 … 1
        const tip = k ? Math.abs(d) / k : 1;
        const laden = hem ? 0.34 : over ? 0.7 : 0.95;
        const snowy = tip + 0.3 * (hash3(d, q, seed) - 0.5) > laden || q < 2;
        if (snowy) put(cx + d, y, "bright", dark ? 0.5 + 0.34 * tip : 0.3);
        // the boughs' own dots grow a little toward the hem: a tier reads as one
        else put(cx + d, y, "bough", (dark ? 0.44 : 0.6) + (hem || over ? 0.14 : 0));
      }
    }
    const w = n > 40 ? 1 : 0;
    for (let q = 0; q < stem; q++) for (let d = -w - 1; d <= w + 1; d++) put(cx + d, by - q, Math.abs(d) > w ? "" : "trunk", Math.abs(d) > w ? 0 : 0.6);
  };
  /** a house from the front: a wall, lit windows, a door, snow on the roof */
  const house = (x: number, base: number, wide: number, door: boolean) => {
    const by = Math.round(base);
    const half = Math.max(6, Math.round(wide / 2));
    const cx = Math.round(x);
    const wall = Math.max(5, Math.round(half * 0.56));
    const roof = Math.max(4, Math.round(half * 0.56));
    // the lamps' light on the snow before it
    const gr = half * 1.7;
    const gd = Math.max(3, half * 0.62);
    for (let j = 0; j <= gd; j++)
      for (let d = -Math.ceil(gr); d <= gr; d++) {
        const e = 1 - Math.hypot(d / gr, (j - 1) / gd);
        if (e > 0.04) put(cx + d, by + 1 + j, "glow", 0.18 + 0.5 * e);
      }
    for (let r = -1; r <= wall; r++) for (const s of [-1, 1]) put(cx + s * (half + 1), by - Math.max(0, r), "", 0);
    for (let r = 0; r < wall; r++) for (let d = -half; d <= half; d++) put(cx + d, by - r, "wall", 0.5);
    // the roof: a slab of snow, a dot over the wall on each side
    const top = Math.round(half * 0.56);
    for (let r = 0; r < roof; r++) {
      const k = half + 1 - Math.round(((half + 1 - top) * r) / Math.max(1, roof - 1));
      const y = by - wall - r;
      for (const s of [-1, 1]) put(cx + s * (k + 1), y, "", 0);
      for (let d = -k; d <= k; d++) {
        const rim = r === 0 || r === roof - 1 || Math.abs(d) === k;
        // by day snow is the bare paper: the roof is its outline
        if (dark || rim) put(cx + d, y, "edge", dark ? (r === 0 ? 0.88 : 0.72) : 0.62);
        else put(cx + d, y, "", 0);
      }
    }
    for (let d = -top - 1; d <= top + 1; d++) put(cx + d, by - wall - roof, "", 0);
    // the chimney
    const ch = cx + Math.round(top * 0.5);
    const cw = half > 9 ? 2 : 1;
    const up = Math.max(2, Math.round(half * 0.2));
    for (let r = 0; r < up; r++) for (let d = -1; d <= cw; d++) put(ch + d, by - wall - roof - r, d < 0 || d === cw ? "" : r === up - 1 ? "edge" : "wall", d < 0 || d === cw ? 0 : 0.7);
    // windows, two dots or three, evenly along the wall; the door in the middle
    const s = half > 11 ? 3 : 2;
    const sill = by - wall + 2;
    const spots = door ? [-0.72, -0.36, 0.36, 0.72] : [-0.5, 0.5];
    for (const f of spots) {
      // one side's place, mirrored
      const off = Math.round(Math.abs(f) * half - (s - 1) / 2);
      const x0 = f < 0 ? cx - off - (s - 1) : cx + off;
      for (let a = -1; a <= s; a++) for (let b = -1; b <= s; b++) {
        const inside = a >= 0 && b >= 0 && a < s && b < s;
        // (the wall's own dots, smaller, frame it)
        if (inside) put(x0 + a, sill + b, "lamp", 0.92);
        else if (x0 + a >= 0 && x0 + a < cols && sill + b < rows && Math.abs(x0 + a - cx) <= half && sill + b <= by) L.size[(sill + b) * cols + x0 + a] = 0.34;
      }
    }
    const dw = s === 3 ? 1 : 0;
    const dh = Math.max(3, wall - 3);
    for (let r = 0; r < dh; r++) for (let d = -dw; d <= dw; d++) put(cx + d, by - r, "trunk", 0.86);
    put(cx, by - dh, "lamp", 0.7);
  };

  // from far to near
  hill((x) => hor - 40 * u - 30 * u * vnoise(x / 260, 5), 70 * u, 0.36, 0.2);
  for (let i = 0; i * 3.1 < cols; i++) {
    const x = i * 3.1 + 2 * hash3(i, 5);
    if (vnoise(x / 9, 3) < 0.3) continue;
    fir(x, hor - 22 * u - 28 * u * vnoise((x * P) / 260, 5), (30 + 46 * hash3(i, 7)) * u, true);
  }
  hill((x) => hor - 6 * u + 12 * u * Math.sin(x / 310 + 0.6), 150 * u, 0.46, 0.16);
  const low = 1 - smooth(610, 780, h);
  const shrink = 1 - 0.32 * low;
  const near: [number, number, number][] = [
    [left + 128 * u, 58, 190],
    [left + 36 * u, 92, 318],
    [right - 262 * u, 36, 210],
    [right - 62 * u, 128, 430],
  ];
  const stand = (i: number) => fir(near[i][0], hor + near[i][1] * u, near[i][2] * u, false, i + 1);
  // the inner two stand behind the houses: in a narrow window they meet
  stand(0);
  stand(2);
  // a short window has the starting points where the houses would be: smaller, and further down
  house(left + (right - left) * 0.64, hor + (40 + 62 * low) * u, 104 * u * shrink, false);
  house(left + (right - left) * 0.27, hor + (84 + 52 * low) * u, 178 * u * shrink, true);
  // the bank in front of them, rising to the right
  hill((x) => hor + 156 * u - 26 * u * smooth(0.35, 1, (x / P - left) / (right - left)) + 9 * u * Math.sin(x / 230 + 2), 90 * u, 0.5, 0.2);
  stand(1);
  stand(3);
  // a window nearly all behind a fir goes dark: a light of one dot reads as a mistake
  const lit = L.tone.map((t, k) => t === "lamp" && L.size[k] > 0.9);
  lit.forEach((on, k) => {
    if (!on) return;
    let near = 0;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (lit[k + b * cols + a]) near++;
    if (near < 4) L.tone[k] = "wall";
  });
  return L;
}

/** the land for a window `w`×`h` px, at `q` px per px */
export function paintLand(w: number, h: number, q: number, dark: boolean): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = Math.max(1, Math.round(w * q));
  cv.height = Math.max(1, Math.round(h * q));
  const c = cv.getContext("2d");
  if (!c) return cv;
  c.scale(q, q);
  const T: Record<Tone, RGB> = dark ? NIGHT : DAY;
  const L = landDots(w, h, dark);
  const P = LAND_PITCH;
  // a dot under `LEAST` fades instead of shrinking on, or it would fall between
  // the pixels; one path per tone and fade: a few dozen fills for the window
  const paths = new Map<string, { tone: Tone; a: number; at: number[] }>();
  for (let j = 0, k = 0; j < L.rows; j++)
    for (let i = 0; i < L.cols; i++, k++) {
      const tone = L.tone[k];
      const a = Math.round(Math.min(1, L.size[k] / LEAST) * 10) / 10;
      if (!tone || !a) continue;
      let path = paths.get(tone + a);
      if (!path) paths.set(tone + a, (path = { tone, a, at: [] }));
      path.at.push((i + 0.5) * P, (j + 0.5) * P, Math.max(LEAST, L.size[k]) * P * 0.44);
    }
  for (const { tone, a, at } of paths.values()) {
    c.beginPath();
    for (let k = 0; k < at.length; k += 3) {
      c.moveTo(at[k] + at[k + 2], at[k + 1]);
      c.arc(at[k], at[k + 1], at[k + 2], 0, Math.PI * 2);
    }
    c.fillStyle = `rgb(${T[tone].join(" ")} / ${a})`;
    c.fill();
  }
  return cv;
}
