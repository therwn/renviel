// Draws the sign-in backdrop (lib/login-scene.ts) on a 2D canvas. Kept out of
// the component so the lifecycle (resize, theme, visibility) and the drawing
// can be read — and exercised — apart.
//
// Two layers: the lattice is baked into one bitmap when the size or theme
// changes; a frame then blits it and draws only the dots that are lit.
// Nothing soft is drawn — light here is dots, and they stay the app's dot size
// (the scale of the site's grid and of Welcome's old one).

import {
  DOT_R,
  NEUTRAL,
  PAL_N,
  PITCH,
  hueRgb,
  sampleScene,
  type Frame,
  type Scene,
} from "./login-scene";

const TAU = Math.PI * 2;
/** the lattice's own alpha — the app's dots are the foreground at 10% on both themes */
const BASE_ALPHA = 0.1;

/** the colours for one theme */
export interface Look {
  dark: boolean;
  /** fills[c] = "rgb(…)" for hue c, fills[PAL_N] = the foreground colour */
  fills: string[];
}

/** "rgb(226, 228, 236)" / "color(srgb …)" → "226,228,236"; anything else → null */
export function parseRgb(css: string): string | null {
  if (!/^(rgba?|color)\(/.test(css)) return null;
  const m = css.match(/-?[\d.]+/g);
  if (!m || m.length < 3) return null;
  const scale = css.startsWith("color(") ? 255 : 1;
  return m
    .slice(0, 3)
    .map((v) => Math.round(+v * scale))
    .join(",");
}

/** `fg` = the theme's foreground as "r,g,b" */
export function lookFor(dark: boolean, fg: string): Look {
  const hues = Array.from({ length: PAL_N }, (_, i) => hueRgb(!dark, i).join(","));
  return { dark, fills: [...hues.map((c) => `rgb(${c})`), `rgb(${fg})`] };
}

function dot(g: CanvasRenderingContext2D, x: number, y: number, r: number) {
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
  g.fill();
}

/** the still lattice, at `dpr` bitmap pixels per CSS px */
export function bakeStill(sc: Scene, w: number, h: number, dpr: number, look: Look): HTMLCanvasElement | null {
  const c = document.createElement("canvas");
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  const g = c.getContext("2d");
  if (!g) return null;
  g.scale(dpr, dpr);
  g.fillStyle = look.fills[PAL_N];
  const base = BASE_ALPHA;
  // the lattice, one path per level of how much the form damps it
  const LEVELS = 8;
  for (let lvl = 0; lvl <= LEVELS; lvl++) {
    g.beginPath();
    let any = false;
    for (let k = 0; k < sc.count; k++) {
      if (Math.round(sc.baseMask[k] * LEVELS) !== lvl) continue;
      const x = sc.x[k];
      const y = sc.y[k];
      if (x < -PITCH || x > w + PITCH || y < -PITCH || y > h + PITCH) continue;
      g.moveTo(x + DOT_R, y);
      g.arc(x, y, DOT_R, 0, TAU);
      any = true;
    }
    if (any) {
      g.globalAlpha = (base * lvl) / LEVELS;
      g.fill();
    }
  }
  return c;
}

/** one frame at time t: the baked layer, then the lit dots */
export function paint(
  ctx: CanvasRenderingContext2D,
  sc: Scene,
  f: Frame,
  still: HTMLCanvasElement,
  look: Look,
  w: number,
  h: number,
  dpr: number,
  t: number,
) {
  sampleScene(sc, t, f);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.drawImage(still, 0, 0, w, h);

  ctx.globalCompositeOperation = "source-over";
  // a path and a fill per lit dot, on purpose: a lone full-turn arc is drawn
  // as an ellipse, which is cheap. Measured 2026-12-09 in WKWebView at
  // 1400×900, 2×, 30 fps: ~7 % of a core with ~1,000 lit dots (~3 % for the
  // frame without them); batched by colour and alpha (lib/dot-batch.ts) the
  // same ~7 %, and ~4 % fainter (few dots share a colour and alpha).
  let lastFill = -1;
  for (let i = 0; i < f.n; i++) {
    const c = f.c[i] === NEUTRAL ? PAL_N : f.c[i];
    if (c !== lastFill) {
      ctx.fillStyle = look.fills[c];
      lastFill = c;
    }
    ctx.globalAlpha = f.a[i];
    dot(ctx, f.x[i], f.y[i], f.r[i]);
  }
  ctx.globalAlpha = 1;
}
