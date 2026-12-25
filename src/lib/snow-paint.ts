// First snow, the snow itself (owner, 2026-12-24: only the snow is realistic;
// the land behind it is dots, `snow-land.ts`): the flakes that fall and the
// snow that settles on edges, painted here, no picture file. `flakeAt` is a
// pure function of the time, so two canvases of one window agree.
// `SnowBackdrop.tsx` and `SnowCap.tsx` draw with it.
import { clamp01, fbm, hash3, smooth, vnoise } from "./dot-pictures";

const TAU = Math.PI * 2;

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const cv = document.createElement("canvas");
  cv.width = Math.max(1, Math.round(w));
  cv.height = Math.max(1, Math.round(h));
  const c = cv.getContext("2d")!;
  return [cv, c];
}

// ------------------------------------------------------------------ the flakes

export interface Flake {
  /** its middle, px of the window */
  x: number;
  y: number;
  /** its half size, px */
  r: number;
  /** how much of it shows, 0..1 */
  a: number;
  /** how it is turned, radians */
  turn: number;
  /** which of the sprites */
  kind: number;
}

/** sprites of a flake: the first ones are clumps in focus, the last is a
 *  flake so close it is only a soft light */
export const FLAKE_KINDS = 5;
const SOFT = FLAKE_KINDS - 1;

/** how many fall in a window of this size */
export const flakeCount = (w: number, h: number): number => Math.min(620, Math.round((w * h) / 2900));

/** the wind's way so far, px: a slow drift with gusts in it */
const windAt = (t: number) => 9 * t + 46 * Math.sin(t * 0.11) + 17 * Math.sin(t * 0.29 + 1.3);

/** Flake `i` of a `w`×`h` window at `t` seconds. Far ones are small, slow and
 *  many; a few pass close by, big, fast and out of focus. */
export function flakeAt(i: number, t: number, w: number, h: number, out: Flake): Flake {
  const d = hash3(i, 1, 7);
  const s = hash3(i, 2, 7);
  const p = hash3(i, 3, 7) * TAU;
  const near = d > 0.965;
  const mid = !near && d > 0.68;
  const r = near ? 5 + 9 * s * s : mid ? 1.9 + 2.3 * s * s : 0.9 + 0.95 * s;
  const fall = near ? 105 + 45 * s : mid ? 46 + 26 * s : 22 + 15 * s;
  const carried = near ? 2.1 : mid ? 1.25 : 0.7;
  const pad = 24;
  const H = h + pad * 2;
  const W = w + pad * 2;
  const y = hash3(i, 4, 7) * H + fall * t;
  const sway = (near ? 16 : mid ? 11 : 7) * Math.sin(t * (0.5 + 0.7 * s) + p) + 3 * Math.sin(t * (1.6 + s) + p * 2);
  const x = hash3(i, 5, 7) * W + windAt(t) * carried + sway;
  out.x = (((x % W) + W) % W) - pad;
  out.y = (y % H) - pad;
  out.r = r;
  out.a = near ? 0.3 - 0.13 * s : mid ? 0.84 - 0.3 * s : 0.2 + 0.38 * s;
  out.turn = p + t * (hash3(i, 6, 7) - 0.5) * 1.6;
  out.kind = near ? SOFT : (hash3(i, 8, 7) * SOFT) | 0;
  return out;
}

/** The sprites, `px` wide each: clumps of crystals with an uneven, soft edge */
export function flakeSprites(px: number, light: boolean): HTMLCanvasElement[] {
  const col = light ? [255, 255, 255] : [244, 244, 243];
  return Array.from({ length: FLAKE_KINDS }, (_, kind) => {
    const [cv, c] = canvas(px, px);
    const im = c.createImageData(cv.width, cv.height);
    const n = cv.width;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = ((i + 0.5) / n) * 2 - 1;
        // longer one way than the other, each its own amount
        const y = (((j + 0.5) / n) * 2 - 1) * (kind === SOFT ? 1.06 : 1.12 + 0.16 * kind);
        const d = Math.hypot(x, y);
        let a: number;
        if (kind === SOFT) a = Math.exp(-d * d * (3.1 + 1.2 * vnoise(x * 1.6 + 3, y * 1.6))) * (1 - smooth(0.8, 1, d));
        else {
          const ang = Math.atan2(y, x);
          const edge = 0.5 + 0.22 * vnoise(Math.cos(ang) * 1.7 + kind * 9, Math.sin(ang) * 1.7 + 4) + 0.12 * vnoise(Math.cos(ang) * 4 + kind * 5, Math.sin(ang) * 4);
          a = (1 - smooth(edge - 0.42, edge + 0.32, d)) * (0.78 + 0.3 * vnoise(x * 5 + kind * 7, y * 5));
        }
        const k = (j * n + i) * 4;
        // in the morning a breath of shade round it, white on near white
        const shade = light && kind !== SOFT ? 64 * smooth(0.4, 0.9, d) : 0;
        im.data[k] = col[0] - shade;
        im.data[k + 1] = col[1] - shade;
        im.data[k + 2] = col[2] - shade;
        im.data[k + 3] = 255 * clamp01(a);
      }
    }
    c.putImageData(im, 0, 0);
    return cv;
  });
}

// ------------------------------------------------------------------ settled snow

/** How deep the snow lies on an edge `w` px wide at `x`, in px: soft drifts,
 *  thinning out toward both ends. `most`: the deepest it gets. */
export function snowDepth(x: number, w: number, most = 14, seed = 11): number {
  const d = Math.min(x, w - x);
  const end = Math.min(60, w * 0.3);
  const drift = 0.42 + 0.75 * smooth(0.25, 0.8, fbm(x / 95 + seed, 2.5, 2)) + 0.1 * (vnoise(x / 17 + seed, 3) - 0.5);
  return most * Math.min(1, drift) * Math.pow(smooth(0, end, d), 0.8);
}

/** what lies at `x`: the surface's height, how deep the snow is over it and
 *  how far it hangs down in front of it; null = none */
export type Settle = (x: number) => { y: number; deep: number; lip: number } | null;

/** Paints settled snow into a canvas of `w`×`h` px at `dpr`: a rounded body lit
 *  from above, a fine grain, a soft shadow under its lower edge. */
export function paintSettled(c: CanvasRenderingContext2D, w: number, h: number, dpr: number, at: Settle, dark: boolean, seed = 1): void {
  const W = Math.round(w * dpr);
  const H = Math.round(h * dpr);
  const im = c.createImageData(W, H);
  const D = im.data;
  const top = dark ? 243 : 252;
  const low = dark ? 138 : 212;
  const cast = dark ? 0.42 : 0.13;
  const reach = 5;
  for (let i = 0; i < W; i++) {
    const x = (i + 0.5) / dpr;
    const s = at(x);
    if (!s || s.deep <= 0.35) continue;
    // a powdery, not a ruled, edge
    const y0 = s.y - s.deep + 0.5 * (vnoise(x * 1.4 + seed, 8) - 0.5);
    const y1 = s.y + s.lip + 0.5 * (vnoise(x * 1.1 + seed, 5) - 0.5);
    const body = Math.max(0.5, y1 - y0);
    const e = 1.2;
    const next = at(x + e);
    const prev = at(x - e);
    // how the drift leans: the side toward the light is brighter
    const lean = next && prev ? (next.y - next.deep - (prev.y - prev.deep)) / (2 * e) : 0;
    for (let j = Math.max(0, Math.floor((y0 - 3.5) * dpr)); j < Math.min(H, Math.ceil((y1 + reach) * dpr)); j++) {
      const y = (j + 0.5) / dpr;
      const k = (j * W + i) * 4;
      const inside = clamp01((y - y0) / 1.1 + 0.25) * clamp01((y1 - y) / 0.9 + 0.5);
      const v = clamp01((y - y0) / body);
      // rounded: bright on top, turning away toward the lower edge
      const round = 1 - Math.pow(v, 1.9) * 0.92;
      const grain = (hash3(i, j, seed) - 0.5) * 0.07 + (vnoise(x * 1.1, y * 1.1 + seed) - 0.5) * 0.09;
      const l = clamp01(round + lean * -0.35 * (1 - v) + grain * (0.4 + v));
      const g = low + (top - low) * l;
      // the shadow it casts on what it lies on
      const sh = y > y1 - 1 ? cast * Math.pow(1 - clamp01((y - y1 + 1) / reach), 2) * clamp01(s.deep / 4) : 0;
      // white on white: the light theme's snow gets a breath of shade round it
      const rim = dark ? 0 : 0.17 * Math.pow(clamp01(1 - (y0 - y) / 3), 2) * clamp01(s.deep / 3) * (y < y0 + 1 ? 1 : 0);
      const under = Math.max(sh, rim);
      const a = inside + under * (1 - inside);
      if (a <= 0) continue;
      const m = inside / a;
      D[k] = g * m;
      D[k + 1] = g * m;
      D[k + 2] = (g - 1.5) * m;
      D[k + 3] = 255 * a;
    }
  }
  c.putImageData(im, 0, 0);
}
