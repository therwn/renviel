// The moving dot pictures on the 2D canvas draw one path and one fill per
// alpha, not per dot (2026-12-09, measured in WKWebView: the update card's
// hills ~8 % → ~5 % of a core at 20 fps, the launch install's field ~32 % →
// ~11 % at 30 fps), with the same dots in the same alphas as before.
import { describe, expect, it } from "vitest";
import { DotBatch, alphaStep, loneInk } from "./lib/dot-batch";
import { drawHills } from "./components/DotHills";
import { drawField, type FieldTiles } from "./components/LaunchUpdate";
import { onMark } from "./components/RenvielMark";
import batchSrc from "./lib/dot-batch.ts?raw";
import hillsSrc from "./components/DotHills.tsx?raw";
import fieldSrc from "./components/LaunchUpdate.tsx?raw";
import loginPaintSrc from "./lib/login-paint.ts?raw";

/** a canvas that records each fill: its style, its alpha and the dots
 *  (x, y, r) of its path, and the rectangles filled */
function recorder() {
  const fills: { style: unknown; alpha: number; dots: [number, number, number][] }[] = [];
  const rects: { style: unknown; x: number; y: number; w: number; h: number }[] = [];
  let path: [number, number, number][] = [];
  let moved = false;
  const g = {
    globalAlpha: 1,
    fillStyle: "ink" as unknown,
    clearRect() {},
    beginPath() {
      path = [];
    },
    moveTo(x: number, y: number) {
      moved = true;
      void x;
      void y;
    },
    arc(x: number, y: number, r: number, a0: number, a1: number) {
      // every dot is its own closed sub-path: moved to first, a whole turn
      expect(moved).toBe(true);
      expect(a0).toBe(0);
      expect(a1).toBeCloseTo(Math.PI * 2, 10);
      moved = false;
      path.push([x, y, r]);
    },
    fill() {
      fills.push({ style: g.fillStyle, alpha: g.globalAlpha, dots: path });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      rects.push({ style: g.fillStyle, x, y, w, h });
    },
  };
  return { g, ctx: g as unknown as CanvasRenderingContext2D, fills, rects };
}

describe("DotBatch", () => {
  it("fills each key once, lowest first, with every dot of that key", () => {
    const b = new DotBatch(8, 2);
    const keys = [5, 1, 5, 7, 1, 1, 0, 5];
    keys.forEach((k, i) => b.add(i * 10, i, 1 + i / 10, k));
    const { ctx, fills } = recorder();
    const seen: number[] = [];
    const n = b.draw(ctx, (k) => seen.push(k));
    expect(seen).toEqual([0, 1, 5, 7]);
    expect(n).toBe(4);
    expect(fills.map((f) => f.dots.map(([x]) => x / 10).sort((p, q) => p - q))).toEqual([[6], [1, 4, 5], [0, 2, 7], [3]]);
    // the radius goes with its dot
    for (const f of fills) for (const [x, , r] of f.dots) expect(r).toBeCloseTo(1 + x / 100, 10);
  });

  it("starts again after clear, and keeps its arrays as it grows", () => {
    const b = new DotBatch(4, 1);
    for (let i = 0; i < 100; i++) b.add(i, 0, 1, i % 4);
    expect(b.n).toBe(100);
    b.clear();
    expect(b.n).toBe(0);
    const { ctx, fills } = recorder();
    expect(b.draw(ctx, () => {})).toBe(0);
    expect(fills).toEqual([]);
    b.add(1, 2, 3, 2);
    expect(b.draw(ctx, () => {})).toBe(1);
    expect(fills[0].dots).toEqual([[1, 2, 3]]);
  });

  it("keeps the alpha in the canvas's 8-bit steps", () => {
    expect(alphaStep(0)).toBe(0);
    expect(alphaStep(1)).toBe(255);
    expect(alphaStep(1.7)).toBe(255);
    expect(alphaStep(-0.2)).toBe(0);
    expect(alphaStep(0.5)).toBe(128);
    expect(alphaStep(0.06)).toBe(15);
  });

  it("measures how a lone dot inked only where there is a canvas", () => {
    // no document here: the alpha stays as it is
    expect(loneInk(1.24, 6.283)).toBe(1);
    expect(loneInk(2.7, Math.PI * 2)).toBe(1);
    // the measurement: the old lone fill against a path as big as the canvas
    expect(batchSrc).toContain("g.arc(x, y, r, 0, turn);");
    expect(batchSrc).toContain("span(g, w, h);");
    // a frame's paths aren't spanned: a full-canvas rasterisation per fill
    const draw = batchSrc.slice(batchSrc.indexOf("  draw(g: CanvasRenderingContext2D"));
    expect(draw).not.toContain("span(");
  });
});

/** the hills' alpha at a dot, as DotHills worked it out before 2026-12-09 */
function hillsAlpha(cc: number, r: number, cols: number, rows: number, t: number) {
  const hash = (a: number, b: number) => {
    const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
    return s - Math.floor(s);
  };
  const per = 5.5;
  const sweep = t > 2.2 ? (((t - 2.2) % per) / per) * (cols + rows + 40) - 20 : -999;
  const u = cc / cols;
  const v = r / rows;
  const near = 0.8 + 0.07 * Math.sin(u * 6 + t * 0.35) + 0.04 * Math.sin(u * 17 - t * 0.25);
  const far = 0.68 + 0.06 * Math.sin(u * 4 + 2 + t * 0.18);
  let a = v > near ? 0.5 : v > far ? 0.2 : 0.06;
  if (a === 0.06 && hash(cc, r) > 0.965) a = 0.12 + 0.3 * Math.abs(Math.sin(t * 1.6 + cc * 0.7 + r));
  const d = cc + r * 0.6 - sweep;
  a += 0.22 * Math.exp((-d * d) / 10) * (a > 0.1 ? 1 : 0.5);
  return Math.min(1, a);
}

describe("the update card's hills", () => {
  it("draw every dot once, in its own alpha, one fill per alpha", () => {
    for (const t of [0, 3.3, 7.9]) {
      const { ctx, fills } = recorder();
      const W = 508;
      const H = 264;
      const D = 2;
      drawHills(ctx, W, H, D, t, false, new DotBatch(256));
      const pitch = 3.6 * D;
      const cols = Math.floor(W / pitch);
      const rows = Math.floor(H / pitch);
      const ox = (W - (cols - 1) * pitch) / 2;
      const oy = (H - (rows - 1) * pitch) / 2;
      const got = new Map<string, number>();
      for (const f of fills) for (const [x, y, r] of f.dots) {
        expect(r).toBeCloseTo(0.62 * D, 10);
        got.set(`${Math.round((x - ox) / pitch)},${Math.round((y - oy) / pitch)}`, f.alpha);
      }
      expect(got.size).toBe(cols * rows);
      for (let r = 0; r < rows; r++)
        for (let cc = 0; cc < cols; cc++) expect(got.get(`${cc},${r}`)).toBe(alphaStep(hillsAlpha(cc, r, cols, rows, t)) / 255);
      // 2,520 dots, a few dozen fills
      expect(fills.length).toBeLessThan(cols * rows / 20);
      expect(new Set(fills.map((f) => f.alpha)).size).toBe(fills.length);
    }
  });
});

/** the field's dots as LaunchUpdate drew them before 2026-12-09 */
function fieldDots(W: number, H: number, D: number, t: number, shown: number, e: number) {
  const out: { x: number; y: number; r: number; a: number }[] = [];
  const pitch = 12 * D;
  const cx = W / 2;
  const cy = H / 2;
  const S = (Math.min(W, H) * 0.3) / 24;
  const edge = shown * (W + 80 * D) - 40 * D;
  for (let y = pitch / 2; y < H; y += pitch) {
    for (let x = pitch / 2; x < W; x += pitch) {
      const wob = Math.sin(y * 0.012 / D + t * 2.2) * 22 * D;
      const dd = edge - x + wob;
      let a = 0.1;
      let r = 0.9 * D;
      if (dd > 0) {
        a = 0.5;
        r = 1.35 * D;
      } else if (dd > -70 * D) {
        const k = 1 + dd / (70 * D);
        a = 0.1 + 0.6 * k * k;
        r = (0.9 + 1.1 * k * k) * D;
      }
      const calm = Math.min(1, Math.hypot((x - cx) / (W * 0.22), (y - cy) / (H * 0.16)));
      a *= 0.25 + 0.75 * calm;
      let px = x;
      let py = y;
      if (e > 0) {
        const on = onMark((x - cx) / S + 12, (y - cy) / S + 12);
        px = x + (cx - x) * e * 0.06;
        py = y + (cy - y) * e * 0.06;
        if (on) {
          a = a + (1 - a) * e;
          r = r + (2.4 * D - r) * e;
        } else a *= 1 - e;
      }
      if (a < 0.01) continue;
      out.push({ x: px, y: py, r, a: Math.min(1, a) });
    }
  }
  return out;
}

describe("the launch install's field", () => {
  const W = 3000;
  const H = 1900;
  const D = 2;
  const full = { full: true } as unknown as CanvasPattern;
  const faint = { faint: true } as unknown as CanvasPattern;
  const tiles: FieldTiles = { full, faint };

  it("draws every dot once, in its own alpha and size, without tiles", () => {
    for (const [t, shown, e] of [
      [0.4, 0.3, 0],
      [5.1, 0.85, 0],
      [9, 1, 0.5],
      [9, 1, 1],
    ]) {
      const { ctx, fills, rects } = recorder();
      drawField(ctx, W, H, D, t, shown, e, false, new DotBatch(256), null);
      expect(rects).toEqual([]);
      const want = fieldDots(W, H, D, t, shown, e);
      const got = fills.flatMap((f) => f.dots.map(([x, y, r]) => ({ x, y, r, a: f.alpha })));
      expect(got.length).toBe(want.length);
      const key = (d: { x: number; y: number }) => `${d.x.toFixed(3)},${d.y.toFixed(3)}`;
      const byAt = new Map(got.map((d) => [key(d), d]));
      for (const d of want) {
        const g = byAt.get(key(d));
        expect(g).toBeDefined();
        expect(g!.r).toBeCloseTo(d.r, 10);
        expect(g!.a).toBe(alphaStep(d.a) / 255);
      }
      expect(fills.length).toBeLessThanOrEqual(256);
    }
  });

  it("lays the plain dots as tiles and draws only the rest, together every dot once", () => {
    for (const [t, shown] of [
      [0.4, 0.3],
      [5.1, 0.85],
      [2, 0],
      [2, 1],
    ]) {
      const { ctx, g, fills, rects } = recorder();
      g.fillStyle = "ink";
      drawField(ctx, W, H, D, t, shown, 0, false, new DotBatch(256), tiles);
      const pitch = 12 * D;
      const want = fieldDots(W, H, D, t, shown, 0);
      // every dot falls in exactly one: a tiled cell or a drawn dot
      const cell = (x: number, y: number) => `${Math.floor(x / pitch)},${Math.floor(y / pitch)}`;
      const tiled = new Map<string, unknown>();
      for (const r of rects) {
        // whole cells of the lattice, one row high
        expect(r.y % pitch).toBe(0);
        expect(r.x % pitch).toBe(0);
        expect(r.w % pitch).toBe(0);
        expect(r.h).toBe(pitch);
        for (let x = r.x; x < r.x + r.w; x += pitch) {
          expect(tiled.has(cell(x, r.y))).toBe(false);
          tiled.set(cell(x, r.y), r.style);
        }
      }
      const drawn = new Set<string>();
      for (const f of fills) {
        // the batch is drawn in the ink, not a tile
        expect(f.style).toBe("ink");
        for (const [x, y] of f.dots) drawn.add(cell(x, y));
      }
      for (const d of want) {
        const c = cell(d.x, d.y);
        expect(tiled.has(c) !== drawn.has(c)).toBe(true);
        // a tile is the plain dot it stands for: full or faint, untouched by
        // the calm middle
        if (tiled.has(c)) {
          if (tiled.get(c) === full) {
            expect(d.a).toBe(0.5);
            expect(d.r).toBeCloseTo(1.35 * D, 10);
          } else {
            expect(tiled.get(c)).toBe(faint);
            expect(d.a).toBeCloseTo(0.1, 10);
            expect(d.r).toBeCloseTo(0.9 * D, 10);
          }
        }
      }
      expect(tiled.size + drawn.size).toBe(want.length);
      // most of the field is tiles
      expect(drawn.size).toBeLessThan(want.length / 2);
      expect(rects.length).toBeLessThan(H / pitch * 6);
    }
  });

  it("gathering into the mark, every dot is drawn", () => {
    const { ctx, rects, fills } = recorder();
    drawField(ctx, W, H, D, 3, 1, 0.4, false, new DotBatch(256), tiles);
    expect(rects).toEqual([]);
    expect(fills.reduce((s, f) => s + f.dots.length, 0)).toBe(fieldDots(W, H, D, 3, 1, 0.4).length);
  });

  it("makes tiles only on whole pixels, the way a dot was drawn alone", () => {
    expect(fieldSrc).toContain("if (!Number.isInteger(pitch) || typeof document === \"undefined\") return null;");
    expect(fieldSrc).toContain("g.arc(pitch / 2, pitch / 2, r, 0, 6.283);");
    expect(fieldSrc).toContain("const full = tile(0.5, 1.35 * D);");
    expect(fieldSrc).toContain("const faint = tile(0.1, 0.9 * D);");
    // made again for a new scale or colour, not per frame
    expect(fieldSrc).toContain("if (tilesFor !== `${D} ${ink}`) {");
  });
});

describe("who batches", () => {
  it("the hills and the field batch; the sign-in backdrop stays a fill per dot", () => {
    expect(hillsSrc).toContain("batch.add(ox + cc * pitch, oy + r * pitch, rad, alphaStep(a * ink));");
    expect(hillsSrc).toContain("const ink = loneInk(rad, 6.283);");
    expect(fieldSrc).toContain("batch.add(px, py, r, alphaStep(a * loneInk(r, 6.283)));");
    for (const src of [hillsSrc, fieldSrc]) {
      expect(src).not.toContain("g.beginPath();\n          g.arc(");
      // one batch per canvas, kept from frame to frame
      expect(src).toMatch(/const batch = new DotBatch\(256, \d+\);/);
    }
    // measured: a lone full turn is an ellipse, cheap; batching gained nothing
    expect(loginPaintSrc).toContain("a path and a fill per lit dot, on purpose");
  });
});
