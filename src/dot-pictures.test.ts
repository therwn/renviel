import { describe, expect, it } from "vitest";
import {
  KIND_IDS,
  PICTURES,
  PICTURE_IDS,
  Palette,
  colourOf,
  coverUv,
  drawPicture,
  hslRgb,
  type DrawOpts,
  gradientAt,
  gradientPicture,
  grainPicture,
  hash3,
  imagePicture,
  isStill,
  linesPicture,
  onLine,
  pictureFor,
  sampleAt,
  sampleImage,
  type Cell,
  type Picture,
} from "./lib/dot-pictures";
import { BG_IMAGE_MAX_CHARS, BG_PICTURES, BG_TILES, DEFAULT_APPEARANCE, backdropOn, isStoredBgImage, normalizeAppearance } from "./lib/appearance";
import { BG_IMAGE_SIDE, fitSide, intakeError, smallestFitting } from "./lib/bg-image";
import { dict } from "./i18n";
import appSrc from "./App.tsx?raw";
import css from "./styles.css?raw";
import rs from "../src-tauri/src/appearance.rs?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import settingsSrc from "./components/AppearanceSettings.tsx?raw";
import visualWindowSrc from "./components/VisualWindow.tsx?raw";
import sessionWindowSrc from "./components/SessionWindow.tsx?raw";
import backdropSrc from "./components/DotBackdrop.tsx?raw";
import glSrc from "./lib/dot-gl.ts?raw";

/** a canvas that records where dots land (x, y) */
function recorder() {
  const seen: [number, number][] = [];
  const ctx = { clearRect() {}, beginPath() {}, moveTo() {}, arc(x: number, y: number) { seen.push([x, y]); }, fill() {}, set fillStyle(_v: string) {} } as unknown as CanvasRenderingContext2D;
  return { ctx, seen };
}
const DRAW = { pitch: 10, size: 2, amount: 1, color: "full" as const, tint: 0, fg: [0, 0, 0] as const, light: false };
const cell = (i: number, j: number, n = 100): Cell => ({ i, j, n });

// Owner, 2026-11-30: dot pictures
// behind the app; 2026-12-07 generalised to "Backgrounds" (Settings →
// Appearance → Backgrounds) with kinds the person tunes, all in dots.
describe("dot pictures", () => {
  it("every picture gives a brightness in 0..1 and a hue everywhere, at any time", () => {
    const kinds = KIND_IDS.filter((k) => k !== "image").map((k) => pictureFor({ ...DEFAULT_APPEARANCE, bg_picture: k })!);
    const contours = linesPicture({ kind: "contours", gap: 5, angle: 0 });
    const paper = grainPicture({ kind: "paper", density: 1 });
    const radial = gradientPicture({ shape: "radial", angle: 0, x: 0, y: 1, from: 350, to: 10 });
    for (const pic of [...PICTURE_IDS.map((id) => PICTURES[id]), ...kinds, contours, paper, radial] as Picture[]) {
      for (let i = 0; i < 200; i++) {
        const [I, h, s, jx = 0, jy = 0] = pic((i % 20) / 19, Math.floor(i / 20) / 9, 1.6, i * 0.37, cell(i % 20, Math.floor(i / 20)));
        expect(I).toBeGreaterThanOrEqual(0);
        expect(I).toBeLessThanOrEqual(1);
        expect(Number.isFinite(h) && Number.isFinite(s)).toBe(true);
        expect(Math.abs(jx) <= 0.35 && Math.abs(jy) <= 0.35).toBe(true);
      }
    }
  });

  it("are scenes, not noise: the mountains' sky is brighter than their forest, the night's moon is lit", () => {
    expect(PICTURES.mountains(0.3, 0.35, 1.6, 3)[0]).toBeGreaterThan(PICTURES.mountains(0.3, 0.84, 1.6, 3)[0]);
    expect(PICTURES.night(0.78, 0.2, 1, 0)[0]).toBeGreaterThan(0.9); // the lit side of the crescent
    expect(PICTURES.sunset(0.55, 0.6, 1, 0)[0]).toBe(1);
  });

  it("anchors the grid to the window, so two canvases join without a seam", () => {
    const { ctx, seen } = recorder();
    drawPicture(ctx, PICTURES.nebula, DRAW, { ox: 37, oy: 0, w: 40, h: 10, W: 400, H: 300 }, 0);
    // the first dot sits on the window's grid (x + 37 is a multiple of 10 plus 5)
    expect((((seen[0][0] + 37) % 10) + 10) % 10).toBe(5);
  });

  it("hands each dot its cell on the window's grid: a pattern split over two canvases is the whole one", () => {
    const lit = (ox: number, w: number) => {
      const out = new Set<string>();
      const spy: Picture = (u, v, a, t, g) => {
        const d = linesPicture({ kind: "grid", gap: 4, angle: 0 })(u, v, a, t, g);
        if (d[0] > 0.5) out.add(`${g!.i},${g!.j}`);
        return d;
      };
      drawPicture(recorder().ctx, spy, DRAW, { ox, oy: 0, w, h: 100, W: 200, H: 100 }, 3);
      return out;
    };
    const whole = lit(0, 200);
    const left = lit(0, 73);
    const right = lit(73, 127);
    expect(new Set([...left, ...right])).toEqual(whole);
    expect(whole.has("0,0") && whole.has("4,1") && !whole.has("1,1")).toBe(true);
  });

  // 2026-12-09: the dots are drawn by colour, one path and one fill each;
  // every dot still gets its own colour, the alpha in the canvas's 8-bit
  // steps and the lightness in whole percents
  it("fills every dot in its own colour, one path per colour", () => {
    const want = (o: DrawOpts, I: number, al: number, hue: number, sat: number) => {
      const a = (Math.round(al * 255) / 255).toFixed(3);
      if (o.color === "mono") return `rgba(${o.fg[0]},${o.fg[1]},${o.fg[2]},${a})`;
      const hh = o.color === "tint" ? o.tint : ((Math.round(hue) % 360) + 360) % 360;
      const ss = o.color === "tint" ? 70 : Math.round(sat);
      return `hsla(${hh},${ss}%,${o.light ? 42 : Math.round(58 + I * 14)}%,${a})`;
    };
    for (const color of ["mono", "tint", "full"] as const) {
      for (const light of [false, true]) {
        const o: DrawOpts & { soft: number } = { ...DRAW, color, light, tint: 213, fg: [226, 228, 236], amount: 0.4, soft: 0.3 };
        // each dot's centre → the colour of the fill that drew it
        const got = new Map<string, string>();
        const wanted = new Map<string, string>();
        let style = "";
        let path: string[] = [];
        let fills = 0;
        const ctx = {
          clearRect() {},
          beginPath() {
            path = [];
          },
          moveTo() {},
          arc(x: number, y: number) {
            path.push(`${x},${y}`);
          },
          fill() {
            fills++;
            for (const at of path) got.set(at, style);
          },
          set fillStyle(v: string) {
            style = v;
          },
        } as unknown as CanvasRenderingContext2D;
        const spy: Picture = (u, v, a, t, g) => {
          const d = PICTURES.nebula(u, v, a, t, g);
          const I = d[0] * o.soft;
          const floor = color === "full" ? 0.28 * o.soft : 0.06 * o.soft;
          const al = floor + I * o.amount * (1 - floor);
          // the dot's centre, as drawPicture works it out (no jitter here)
          if (al >= 0.01) wanted.set(`${u * 400 - 13},${v * 300 - 7}`, want(o, I, al, d[1], d[2]));
          return d;
        };
        drawPicture(ctx, spy, o, { ox: 13, oy: 7, w: 120, h: 80, W: 400, H: 300 }, 4.2);
        expect(got.size).toBeGreaterThan(50);
        expect(fills).toBeLessThan(got.size / 2);
        expect([...got.keys()].length).toBe(wanted.size);
        for (const [at, c] of wanted) {
          const [x, y] = at.split(",").map(Number);
          const near = [...got.entries()].find(([k]) => {
            const [gx, gy] = k.split(",").map(Number);
            return Math.abs(gx - x) < 1e-6 && Math.abs(gy - y) < 1e-6;
          });
          expect(near?.[1]).toBe(c);
        }
      }
    }
  });

  // 2026-12-09: a moving background skips the dots under the opaque cards
  // (~90 % of the window's ground); the dots that show must not change
  it("skips only dots wholly under a covering box, and draws the rest call for call", () => {
    const log = () => {
      const calls: string[] = [];
      const disks: { x: number; y: number; r: number }[] = [];
      let style = "";
      const ctx = {
        clearRect() {},
        beginPath() {},
        moveTo() {},
        arc(x: number, y: number, r: number) {
          disks.push({ x, y, r });
          calls.push(`${style}@${x},${y},${r}`);
        },
        fill() {},
        set fillStyle(v: string) {
          style = v;
        },
      } as unknown as CanvasRenderingContext2D;
      return { ctx, calls, disks };
    };
    const box = { x0: 40, y0: 30, x1: 260, y1: 170 };
    for (const [pic, o] of [
      [PICTURES.nebula, { ...DRAW, color: "tint" as const, tint: 213, size: 1, pitch: 6 }],
      [grainPicture({ kind: "film", density: 1 }), { ...DRAW, size: 5, pitch: 4 }],
      [linesPicture({ kind: "contours", gap: 5, angle: 0 }), { ...DRAW, color: "mono" as const, size: 3, pitch: 9 }],
    ] as [Picture, DrawOpts][]) {
      const whole = log();
      const part = log();
      const at = { ox: 13, oy: 7, w: 300, h: 200, W: 900, H: 600 };
      drawPicture(whole.ctx, pic, o, at, 4.2);
      drawPicture(part.ctx, pic, o, { ...at, covered: [box] }, 4.2);
      // the same dots, in the same colours, minus the hidden ones (the
      // colours' order may differ: each colour is drawn at once)
      const kept = new Set(part.calls);
      expect(whole.calls.filter((c) => kept.has(c)).sort()).toEqual([...part.calls].sort());
      expect(part.calls.length).toBeLessThan(whole.calls.length * 0.75);
      // every skipped dot lies wholly inside the box, anti-aliasing included
      whole.disks.forEach((d, k) => {
        if (kept.has(whole.calls[k])) return;
        expect(d.x - d.r - 1 >= box.x0 && d.x + d.r + 1 <= box.x1 && d.y - d.r - 1 >= box.y0 && d.y + d.r + 1 <= box.y1).toBe(true);
      });
    }
  });

  it("works out under a fifth of the dots on the window's ground at 1440×900 while it moves (the cards cover the rest)", () => {
    // the default pitch and size; the strip on top, the rail, the 8 px
    // gutters, one card (2026-12-09: 36,000 dots worked out → 5,536)
    const count = (covered?: { x0: number; y0: number; x1: number; y1: number }[]) => {
      const ctx = { clearRect() {}, beginPath() {}, moveTo() {}, arc() {}, fill() {}, set fillStyle(_v: string) {} } as unknown as CanvasRenderingContext2D;
      let calls = 0;
      const pic: Picture = (u, v, a, t, g) => (calls++, PICTURES.mountains(u, v, a, t, g));
      drawPicture(ctx, pic, { ...DRAW, pitch: DEFAULT_APPEARANCE.bg_pitch, size: DEFAULT_APPEARANCE.bg_size }, { ox: 0, oy: 0, w: 1440, h: 900, W: 1440, H: 900, covered }, 3);
      return calls;
    };
    const all = count();
    // the main card from the rail (52 px) to the gutter, under the 45 px strip,
    // inset by its 12 px corner and 1 px border
    const some = count([{ x0: 52 + 13, y0: 45 + 13, x1: 1432 - 13, y1: 892 - 13 }]);
    expect(all).toBeGreaterThan(35_000);
    expect(some / all).toBeLessThan(0.2);
  });

  it("moves a jittered dot off its grid point, by at most a third of the pitch", () => {
    const { ctx, seen } = recorder();
    drawPicture(ctx, grainPicture({ kind: "film", density: 1 }), DRAW, { ox: 0, oy: 0, w: 200, h: 200, W: 200, H: 200 }, 3);
    const off = seen.map(([x, y]) => [Math.abs(((x - 5) % 10 + 10) % 10), Math.abs(((y - 5) % 10 + 10) % 10)]).map(([a, b]) => Math.max(Math.min(a, 10 - a), Math.min(b, 10 - b)));
    expect(off.some((d) => d > 0.5)).toBe(true);
    expect(Math.max(...off)).toBeLessThanOrEqual(3.5 + 1e-9);
  });

  it("the gradient runs edge to edge along its angle, or falls from its centre, and sits still at the chosen place", () => {
    const lin = { shape: "linear" as const, angle: 0, x: 0.5, y: 0.5, from: 200, to: 330 };
    expect(gradientAt(lin, 0, 0.5, 1.6)).toBeCloseTo(0);
    expect(gradientAt(lin, 1, 0.5, 1.6)).toBeCloseTo(1);
    expect(gradientAt(lin, 0.5, 0.1, 1.6)).toBeCloseTo(0.5);
    // 90° = brighter downward
    expect(gradientAt({ ...lin, angle: 90 }, 0.5, 1, 1.6)).toBeCloseTo(1);
    expect(gradientAt({ ...lin, angle: 90 }, 0.5, 0, 1.6)).toBeCloseTo(0);
    const rad = { ...lin, shape: "radial" as const, x: 0.25, y: 0.5 };
    expect(gradientAt(rad, 0.25, 0.5, 1.6)).toBeCloseTo(1);
    expect(gradientAt(rad, 1, 0, 1.6)).toBeCloseTo(0, 1);
    // a drift moves it a little, never away
    expect(gradientAt(lin, 0.9, 0.5, 1.6, 40)).not.toBeCloseTo(gradientAt(lin, 0.9, 0.5, 1.6, 3), 3);
    expect(gradientAt(rad, 0.25, 0.5, 1.6, 40)).toBeLessThan(1);
    expect(Math.abs(gradientAt(lin, 0.8, 0.5, 1.6, 40) - 0.8)).toBeLessThan(0.15);
    // the dots grow from faint to full, the hue from one colour to the other
    const g = gradientPicture(lin);
    expect(g(0, 0.5, 1.6, 3)[0]).toBeLessThan(0.1);
    expect(g(1, 0.5, 1.6, 3)[0]).toBeCloseTo(1);
    expect(g(0, 0.5, 1.6, 3)[1]).toBeCloseTo(200);
    expect(g(1, 0.5, 1.6, 3)[1]).toBeCloseTo(330);
  });

  it("lines are one dot wide every `gap` dots, a grid crosses brighter, contours are level lines", () => {
    expect(onLine(12, 6)).toBe(1);
    expect(onLine(13, 6)).toBe(0);
    expect(onLine(12.5, 6)).toBeCloseTo(0.5);
    const lines = linesPicture({ kind: "lines", gap: 6, angle: 0 });
    expect(lines(0, 0, 1, 3, cell(12, 5))[0]).toBeGreaterThan(0.7);
    expect(lines(0, 0, 1, 3, cell(13, 5))[0]).toBeLessThan(0.1);
    // 90°: rows instead of columns
    const rows = linesPicture({ kind: "lines", gap: 6, angle: 90 });
    expect(rows(0, 0, 1, 3, cell(13, 6))[0]).toBeGreaterThan(0.7);
    expect(rows(0, 0, 1, 3, cell(12, 7))[0]).toBeLessThan(0.1);
    const grid = linesPicture({ kind: "grid", gap: 6, angle: 0 });
    expect(grid(0, 0, 1, 3, cell(12, 12))[0]).toBeGreaterThan(grid(0, 0, 1, 3, cell(12, 13))[0]);
    expect(grid(0, 0, 1, 3, cell(13, 12))[0]).toBeGreaterThan(0.7);
    // moving, a line slides over to the next dot
    expect(lines(0, 0, 1, 3 + 1 / 0.4, cell(11, 5))[0]).toBeGreaterThan(0.7);
    // ...a whole dot at a time: halfway there it is still sharp on its own dot
    expect(lines(0, 0, 1, 3 + 0.5 / 0.4, cell(12, 5))[0]).toBeGreaterThan(0.7);
    expect(lines(0, 0, 1, 3 + 0.5 / 0.4, cell(11, 5))[0]).toBeLessThan(0.1);
    // so a moving grid never pulses: the same ink and the same brightest dot at any time
    const ink = (t: number) => {
      let sum = 0;
      let top = 0;
      for (let i = 0; i < 60; i++)
        for (let j = 0; j < 60; j++) {
          const I = grid(0, 0, 1, t, cell(i, j))[0];
          sum += I;
          top = Math.max(top, I);
        }
      return [sum, top];
    };
    const [ink0, top0] = ink(3);
    for (const dt of [0.3, 0.625, 1.1, 1.9, 2.4, 3.7]) {
      const [sum, top] = ink(3 + dt);
      expect(Math.abs(sum - ink0) / ink0, `t+${dt}`).toBeLessThan(0.02);
      expect(top).toBe(top0);
    }
    // at a slant too: stepping a whole grid point only moves the lines, so
    // each one keeps its sharpness (stepping a whole dot along the slant made
    // 45° lines thicken and thin)
    for (const kind of ["lines", "grid"] as const) {
      for (const angle of [30, 45, 120]) {
        const pic = linesPicture({ kind, gap: 8, angle });
        const sharp = (t: number) => {
          let n = 0;
          let sum = 0;
          for (let i = 0; i < 140; i++)
            for (let j = 0; j < 140; j++) {
              const I = pic(0, 0, 1, t, cell(i, j))[0];
              sum += I;
              if (I > 0.7) n++;
            }
          return [n, sum];
        };
        const [n0, s0] = sharp(3);
        expect(n0, `${kind} ${angle}°`).toBeGreaterThan(0);
        for (let step = 1; step <= 6; step++) {
          const [n, sum] = sharp(3 + step / 0.4 + 0.1);
          expect(Math.abs(n - n0) / n0, `${kind} ${angle}° step ${step}`).toBeLessThan(0.06);
          expect(Math.abs(sum - s0) / s0, `${kind} ${angle}° step ${step}`).toBeLessThan(0.03);
        }
        // and it does move
        let changed = 0;
        for (let i = 20; i < 60; i++)
          for (let j = 20; j < 60; j++) if (pic(0, 0, 1, 3 + 1 / 0.4 + 0.1, cell(i, j))[0] !== pic(0, 0, 1, 3, cell(i, j))[0]) changed++;
        expect(changed, `${kind} ${angle}° moves`).toBeGreaterThan(50);
      }
    }
    // contours: about `gap` dots apart on average, like the straight lines
    // (a dot is lit where a level line passes it right or down, so about
    // 4/π of a straight line's share of 1/gap)
    const share = (gap: number) => {
      const c = linesPicture({ kind: "contours", gap, angle: 0 });
      let n = 0;
      for (let i = 0; i < 270; i++) for (let j = 0; j < 167; j++) if (c(0, 0, 1.6, 3, cell(i, j, 167))[0] > 0.5) n++;
      return n / (270 * 167);
    };
    for (const gap of [3, 8, 16, 24]) {
      expect(share(gap) * gap, `gap ${gap}`).toBeGreaterThan(0.6);
      expect(share(gap) * gap, `gap ${gap}`).toBeLessThan(2.2);
    }
    expect(share(3)).toBeGreaterThan(share(12));
  });

  it("grain lights about its density's share of dots; film flickers, paper stays", () => {
    const share = (density: number) => {
      const g = grainPicture({ kind: "film", density });
      let n = 0;
      for (let i = 0; i < 100; i++) for (let j = 0; j < 100; j++) if (g(0, 0, 1, 3, cell(i, j))[0] > 0) n++;
      return n / 10000;
    };
    // most dots hold (lit or not); the few fading count as lit, so a little over
    expect(share(0.2)).toBeGreaterThan(0.15);
    expect(share(0.2)).toBeLessThan(0.32);
    expect(share(0.8)).toBeGreaterThan(0.75);
    // film never dims or brightens as a whole: each dot fades on its own phase
    // between two lit values, so the average stays put across a step
    const mean = (density: number, t: number) => {
      const g = grainPicture({ kind: "film", density });
      let sum = 0;
      for (let i = 0; i < 120; i++) for (let j = 0; j < 120; j++) sum += g(0, 0, 1, t, cell(i, j))[0];
      return sum / 14400;
    };
    for (const density of [0.2, 0.45, 0.8]) {
      const m0 = mean(density, 3);
      for (let k = 1; k <= 12; k++) expect(Math.abs(mean(density, 3 + k * 0.137) - m0) / m0, `${density} @${k}`).toBeLessThan(0.05);
    }
    const film = grainPicture({ kind: "film", density: 0.5 });
    const paper = grainPicture({ kind: "paper", density: 0.5 });
    let changed = 0;
    let paperChanged = 0;
    for (let i = 0; i < 200; i++) {
      if (film(0, 0, 1, 3, cell(i, 7))[0] !== film(0, 0, 1, 3 + 1 / 0.6, cell(i, 7))[0]) changed++;
      if (paper(0.3, 0.4, 1, 3, cell(i, 7))[0] !== paper(0.3, 0.4, 1, 50, cell(i, 7))[0]) paperChanged++;
    }
    expect(changed).toBeGreaterThan(50);
    expect(paperChanged).toBe(0);
    // the same cell, the same dot: two canvases agree
    expect(hash3(5, 9, 2)).toBe(hash3(5, 9, 2));
    expect(hash3(5, 9, 2)).not.toBe(hash3(9, 5, 2));
  });

  it("your own picture: samples by luma, hue and saturation; covers the window; contrast and swap", () => {
    // white, red, a transparent white
    const s = sampleImage([255, 255, 255, 255, 255, 0, 0, 255, 255, 255, 255, 0], 3, 1);
    expect(s.lum[0]).toBeCloseTo(1);
    expect(s.lum[1]).toBeCloseTo(0.2126);
    expect(s.hue[1]).toBeCloseTo(0);
    expect(s.sat[1]).toBeCloseTo(100);
    expect(s.sat[0]).toBeCloseTo(0);
    expect(s.lum[2]).toBe(0);
    const blue = sampleImage([0, 0, 255, 255], 1, 1);
    expect(blue.hue[0]).toBeCloseTo(240);
    // a wide window over a square picture: its middle band, nothing stretched
    expect(coverUv(0.5, 0, 2, 1)).toEqual([0.5, 0.25]);
    expect(coverUv(0.5, 1, 2, 1)).toEqual([0.5, 0.75]);
    expect(coverUv(0, 0.5, 0.5, 1)).toEqual([0.25, 0.5]);
    expect(coverUv(0.3, 0.6, 1, 1)).toEqual([0.3, 0.6]);
    // dark left half, bright right half
    const img = sampleImage([40, 40, 40, 255, 220, 220, 220, 255], 2, 1);
    const flat = imagePicture(img, { contrast: 1, invert: false });
    const hard = imagePicture(img, { contrast: 2.5, invert: false });
    const swap = imagePicture(img, { contrast: 1, invert: true });
    expect(flat(0.9, 0.5, 1, 3)[0]).toBeGreaterThan(flat(0.1, 0.5, 1, 3)[0]);
    expect(hard(0.9, 0.5, 1, 3)[0] - hard(0.1, 0.5, 1, 3)[0]).toBeGreaterThan(flat(0.9, 0.5, 1, 3)[0] - flat(0.1, 0.5, 1, 3)[0]);
    expect(swap(0.9, 0.5, 1, 3)[0]).toBeCloseTo(1 - flat(0.9, 0.5, 1, 3)[0]);
    // still: the same at any time
    expect(flat(0.9, 0.5, 1, 99)).toEqual(flat(0.9, 0.5, 1, 3));
    // a grid finer than the copy blends between its pixels instead of repeating one:
    // at a pixel's centre its own value, halfway between two their mean
    const ramp = sampleImage([0, 0, 0, 255, 255, 255, 255, 255], 2, 1);
    expect(sampleAt(ramp, 0.25, 0.5)[0]).toBeCloseTo(0);
    expect(sampleAt(ramp, 0.75, 0.5)[0]).toBeCloseTo(1);
    expect(sampleAt(ramp, 0.5, 0.5)[0]).toBeCloseTo(0.5);
    expect(sampleAt(ramp, 0.4, 0.5)[0]).toBeGreaterThan(0.2);
    expect(sampleAt(ramp, 0.4, 0.5)[0]).toBeLessThan(sampleAt(ramp, 0.6, 0.5)[0]);
    // the edges hold the edge pixel
    expect(sampleAt(ramp, 0, 0.5)[0]).toBeCloseTo(0);
    expect(sampleAt(ramp, 1, 0.5)[0]).toBeCloseTo(1);
    // hues blend the short way round (350° and 10° meet at 0°, not 180°)
    const hues = sampleImage([255, 0, 43, 255, 255, 43, 0, 255], 2, 1);
    const mid = sampleAt(hues, 0.5, 0.5)[1];
    expect(Math.min(mid, 360 - mid)).toBeLessThan(5);
  });

  it("picks the picture a look draws: a scene, a tuned kind, nothing before your picture is read", () => {
    const d = DEFAULT_APPEARANCE;
    expect(pictureFor({ ...d, bg_picture: "mountains" })).toBe(PICTURES.mountains);
    expect(pictureFor({ ...d, bg_picture: "none" })).toBeNull();
    expect(pictureFor({ ...d, bg_picture: "image" })).toBeNull();
    expect(pictureFor({ ...d, bg_picture: "image" }, sampleImage([0, 0, 0, 255], 1, 1))).not.toBeNull();
    // the tuned values are what it draws
    const rows = pictureFor({ ...d, bg_picture: "lines", bg_lines_kind: "lines", bg_lines_gap: 5, bg_lines_angle: 90 })!;
    expect(rows(0, 0, 1, 3, cell(3, 10))[0]).toBeGreaterThan(0.7);
    expect(isStill({ bg_picture: "image", bg_grain_kind: "film" })).toBe(true);
    expect(isStill({ bg_picture: "grain", bg_grain_kind: "paper" })).toBe(true);
    expect(isStill({ bg_picture: "grain", bg_grain_kind: "film" })).toBe(false);
  });
});

describe("Backgrounds in the settings", () => {
  it("labels each tile in the text colour on the window's ground, readable in both themes", () => {
    const label = settingsSrc.slice(settingsSrc.indexOf("<span data-bg-label"), settingsSrc.indexOf("<span data-bg-label") + 300);
    expect(label).toContain("from-[var(--ground)]");
    expect(label).toContain("text-foreground");
    expect(label).not.toContain("text-white");
    expect(label).not.toContain("from-black");
  });

  it("is off until chosen, cleaned of anything out of range, and in every picture list", () => {
    expect(DEFAULT_APPEARANCE.bg_picture).toBe("none");
    const a = normalizeAppearance({ bg_picture: "mountains", bg_pitch: 999, bg_amount: -2, bg_color: "neon" });
    expect(a.bg_picture).toBe("mountains");
    expect(a.bg_pitch).toBe(DEFAULT_APPEARANCE.bg_pitch);
    expect(a.bg_amount).toBe(DEFAULT_APPEARANCE.bg_amount);
    expect(a.bg_color).toBe("tint");
    // the owner's defaults: one colour, 1px dots 6px apart, at 25 %, lively
    expect([DEFAULT_APPEARANCE.bg_size, DEFAULT_APPEARANCE.bg_pitch, DEFAULT_APPEARANCE.bg_amount, DEFAULT_APPEARANCE.bg_motion]).toEqual([1, 6, 0.25, "lively"]);
    expect(BG_PICTURES.filter((x) => x !== "none")).toEqual([...KIND_IDS, ...PICTURE_IDS]);
  });

  it("is turned on and off by a switch, your own picture the first tile (owner, 2026-12-08)", () => {
    // "none" is the switch's off, not a tile
    expect(BG_TILES[0]).toBe("image");
    expect(BG_TILES).not.toContain("none");
    expect([...BG_TILES].sort()).toEqual(BG_PICTURES.filter((x) => x !== "none").sort());
    for (const lang of ["en", "tr"] as const) expect(dict[lang]).not.toHaveProperty("settings.appearance.bg.none");
    // on comes back to the one picked last; your picture only while one is kept
    expect(backdropOn({ bg_last: "", bg_image: "" })).toBe("gradient");
    expect(backdropOn({ bg_last: "flow", bg_image: "" })).toBe("flow");
    expect(backdropOn({ bg_last: "image", bg_image: "" })).toBe("gradient");
    expect(backdropOn({ bg_last: "image", bg_image: "data:image/png;base64,AAAA" })).toBe("image");
    expect(DEFAULT_APPEARANCE.bg_last).toBe("");
    expect(normalizeAppearance({ bg_last: "flow" }).bg_last).toBe("flow");
    for (const bad of ["none", "<x>", 3, null]) expect(normalizeAppearance({ bg_last: bad }).bg_last).toBe("");
    const section = settingsSrc.slice(settingsSrc.indexOf("export function BackdropSection"));
    expect(section).toMatch(/<Switch\s+label=\{T\("settings\.appearance\.bg\.picture"\)\}\s+checked=\{on\}/);
    expect(section).toContain("if (v) onChange({ bg_picture: backdropOn(value) });");
    // off remembers the one showing, so a background picked before the switch
    // (no bg_last stored) comes back too
    expect(section).toContain('else if (value.bg_picture !== "none") onChange({ bg_picture: "none", bg_last: value.bg_picture });');
    // the switch sits in the header, before the tiles
    expect(section.indexOf("<Switch")).toBeLessThan(section.indexOf('data-testid="bg-pictures"'));
    expect(rs).toContain("pub bg_last: String,");
  });

  it("loads every picture stored before the rename unchanged", () => {
    for (const id of ["none", "mountains", "sunset", "night", "waves", "nebula", "dunes", "flow"]) {
      const a = normalizeAppearance({ bg_picture: id, bg_color: "full", bg_tint: 28, bg_motion: "slow" });
      expect([a.bg_picture, a.bg_color, a.bg_tint, a.bg_motion]).toEqual([id, "full", 28, "slow"]);
    }
  });

  it("cleans the kinds' own settings", () => {
    const d = DEFAULT_APPEARANCE;
    const a = normalizeAppearance({
      bg_picture: "lines", bg_grad_shape: "spiral", bg_grad_angle: 400, bg_grad_x: 0.1, bg_grad_y: 2, bg_grad_from: -5, bg_grad_to: 46,
      bg_lines_kind: "dots", bg_lines_gap: 1, bg_lines_angle: 45, bg_grain_kind: "paper", bg_grain_density: 0, bg_image_contrast: 3, bg_image_invert: "yes",
    });
    expect(a.bg_picture).toBe("lines");
    expect([a.bg_grad_shape, a.bg_grad_angle, a.bg_grad_x, a.bg_grad_y, a.bg_grad_from, a.bg_grad_to]).toEqual([d.bg_grad_shape, d.bg_grad_angle, 0.1, d.bg_grad_y, d.bg_grad_from, 46]);
    expect([a.bg_lines_kind, a.bg_lines_gap, a.bg_lines_angle]).toEqual([d.bg_lines_kind, d.bg_lines_gap, 45]);
    expect([a.bg_grain_kind, a.bg_grain_density, a.bg_image_contrast, a.bg_image_invert]).toEqual(["paper", d.bg_grain_density, d.bg_image_contrast, false]);
    // the same ranges as appearance.rs
    for (const f of ["bg_grad_angle", "bg_grad_x", "bg_lines_gap", "bg_lines_angle", "bg_grain_density", "bg_image_contrast"]) expect(rs).toContain(`(&mut a.${f}, `);
  });

  it("keeps only a small picture Renviel made: a base64 JPEG / PNG / WebP data URL", () => {
    const ok = `data:image/jpeg;base64,${"QUJD".repeat(10)}==`;
    expect(normalizeAppearance({ bg_image: ok }).bg_image).toBe(ok);
    for (const bad of [
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:image/gif;base64,R0lGODlh",
      "data:image/jpeg;base64,",
      'data:image/jpeg;base64,QU"JD',
      "/Users/me/Pictures/a.jpg",
      "https://example.com/a.jpg",
      `data:image/png;base64,${"A".repeat(BG_IMAGE_MAX_CHARS)}`,
      42,
    ]) {
      expect(isStoredBgImage(bad)).toBe(false);
      expect(normalizeAppearance({ bg_image: bad }).bg_image).toBe("");
    }
    // the backend keeps the same limit
    expect(rs).toContain(`pub const BG_IMAGE_STORED_MAX: usize = ${BG_IMAGE_MAX_CHARS.toLocaleString("en").replace(/,/g, "_")};`);
  });

  it("takes a picture in through the backend's checks and keeps a small copy", () => {
    expect(fitSide(4000, 3000, BG_IMAGE_SIDE)).toEqual([192, 144]);
    expect(fitSide(100, 50, BG_IMAGE_SIDE)).toEqual([100, 50]); // never up
    expect(fitSide(10, 5000, BG_IMAGE_SIDE)).toEqual([1, 192]);
    expect(fitSide(0, 5, 192)).toEqual([0, 0]);
    // the first encoding that fits, smaller and rougher in turn, or none
    const tried: string[] = [];
    const url = smallestFitting((side, q) => {
      tried.push(`${side}@${q}`);
      return `data:image/jpeg;base64,${"A".repeat(side === 96 ? 1000 : BG_IMAGE_MAX_CHARS)}`;
    });
    expect(url?.length).toBe(23 + 1000);
    expect(tried[0]).toBe("192@0.85");
    expect(tried.at(-1)).toBe("96@0.85");
    expect(smallestFitting(() => "data:image/jpeg;base64,!!")).toBeNull();
    expect(intakeError("too-big")).toBe("too-big");
    expect(intakeError(new Error("not-image"))).toBe("not-image");
    expect(intakeError("EACCES")).toBe("unreadable");
    // the backend reads by the bytes, at most 20 MB, and the command is registered
    expect(rs).toContain("pub const BG_IMAGE_MAX_BYTES: u64 = 20 * 1024 * 1024;");
    expect(rs).toMatch(/fn sniff_image\(/);
    expect(mainRs).toContain("appearance::background_image_read,");
  });

  it("is called Backgrounds / Arka planlar, with no dot picture left", () => {
    expect(dict.en["settings.appearance.bg"]).toBe("Backgrounds");
    expect(dict.tr["settings.appearance.bg"]).toBe("Arka planlar");
    for (const lang of ["en", "tr"] as const) {
      for (const id of BG_TILES) expect(dict[lang][`settings.appearance.bg.${id}` as keyof typeof dict.en], `${lang} ${id}`).toBeTruthy();
      expect(JSON.stringify(dict[lang])).not.toMatch(/Dot picture|Nokta tablosu/);
    }
  });

  it("the picker previews each kind with the person's own settings; the still ones offer no motion", () => {
    expect(settingsSrc).toContain("pictureFor({ ...look, bg_picture: id }, sample)");
    expect(settingsSrc).toContain("{!isStill(value) && (");
    // your own picture, none chosen yet: the tile only opens the dialog, so a
    // cancel keeps the background there was; choose() switches with the picture
    const tile = settingsSrc.slice(settingsSrc.indexOf("onClick={() => {", settingsSrc.indexOf("BG_TILES.map")));
    const click = tile.slice(0, tile.indexOf("}}"));
    expect(click.indexOf('id === "image" && !value.bg_image')).toBeGreaterThan(-1);
    expect(click.indexOf("return;")).toBeLessThan(click.indexOf("onChange({ bg_picture: id, bg_last: id })"));
    expect(click).toContain("intake.clearErr()");
    // ...and a refusal from that tile (the kind is still the old one, so the
    // picture's own rows aren't drawn) or a picture being shrunk still shows:
    // under the picker for every kind but "image", whose row has its own
    const section = settingsSrc.slice(settingsSrc.indexOf("export function BackdropSection"));
    const grid = section.slice(section.indexOf('data-testid="bg-pictures"'), section.indexOf("{on && ("));
    expect(grid).toContain('{value.bg_picture !== "image" && (');
    expect(grid).toContain("<IntakeNote intake={intake} T={T} />");
    const rows = settingsSrc.slice(settingsSrc.indexOf("function KindRows"), settingsSrc.indexOf("export function BackdropSection"));
    const imageRows = rows.slice(rows.indexOf('case "image":'));
    expect(imageRows).toContain("<IntakeNote intake={intake} T={T} />");
    const note = settingsSrc.slice(settingsSrc.indexOf("function IntakeNote"), settingsSrc.indexOf("function KindRows"));
    expect(note).toContain('role="alert"');
    expect(note).toContain('T("settings.appearance.bg.image.busy")');
    // the alert lives in IntakeNote only, not inside the image-only rows
    expect(imageRows).not.toContain('role="alert"');
    for (const lang of ["en", "tr"] as const) expect(dict[lang]["settings.appearance.bg.image.busy"]).toBeTruthy();
    expect(settingsSrc).toContain('onChange({ bg_picture: "image", bg_last: "image", bg_image: await intakeBackgroundImage(path) })');
    // removing the picture leaves no background, not a kind that draws nothing
    expect(settingsSrc).toContain('onChange({ bg_picture: "none", bg_image: "" })');
    // contours say what their spacing means
    expect(settingsSrc).toContain('"settings.appearance.bg.lines.gapContoursDesc"');
    for (const lang of ["en", "tr"] as const) expect(dict[lang]["settings.appearance.bg.lines.gapContoursDesc"]).toBeTruthy();
    // the backdrop never redraws a still one per frame
    expect(backdropSrc).toContain("!isStill(l) && !reducedMotion()");
  });

  it("is drawn on the window's ground and the main area, faded in the start view's middle", () => {
    expect(appSrc).toContain("{snow ? <SnowBackdrop ground /> : appearance.bg_ground && <DotBackdrop look={appearance} />}");
    expect(appSrc).toContain('className={active ? undefined : "start-backdrop"}');
    expect(css).toContain(".start-backdrop {");
  });

  it("the appearance (a picture of up to 96 KiB) is serialised when settings change, not per render", () => {
    expect(appSrc).toContain("const appearanceKey = useMemo(() => JSON.stringify(normalizeAppearance(shownRaw)), [shownRaw]);");
    expect(appSrc).toContain("const savedLookKey = useMemo(() => JSON.stringify(normalizeAppearance(savedRaw)), [savedRaw]);");
    for (const src of [visualWindowSrc, sessionWindowSrc]) {
      expect(src).toContain("const appearance = useMemo(() => (loaded ? JSON.stringify(appearanceOf({ appearance: rawLook })) : null), [loaded, rawLook]);");
      expect(src).not.toContain("settings ? JSON.stringify(appearanceOf(settings))");
    }
  });
});

// 2026-12-09: the window's background draws with WebGL, every dot in one draw
// (measured in WKWebView at pitch 5, 20 fps: ~10 % of a core against ~90 %
// for a 2D fill per dot); the colours come from the same keys as the 2D path
describe("dot colours and the WebGL background", () => {
  it("turns hsl into the rgb CSS gives", () => {
    const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 3));
    near(hslRgb(0, 1, 0.5), [1, 0, 0]);
    near(hslRgb(120, 1, 0.5), [0, 1, 0]);
    near(hslRgb(240, 1, 0.25), [0, 0, 0.5]);
    near(hslRgb(262, 0.7, 0.58), [0.5016, 0.286, 0.874]);
    near(hslRgb(30, 0, 0.42), [0.42, 0.42, 0.42]);
  });

  it("gives a key's colour as the CSS string and as rgba, alike", () => {
    const tint = { color: "tint" as const, tint: 213, fg: [1, 2, 3] as const };
    const key = ((0 * 101 + 0) * 101 + 60) * 256 + 128;
    const c = colourOf(key, tint);
    expect(c.style).toBe("hsla(213,70%,60%,0.502)");
    const [r, g, b] = hslRgb(213, 0.7, 0.6);
    expect(c.rgba).toEqual([r, g, b, 128 / 255]);
    const mono = colourOf(51, { color: "mono", tint: 0, fg: [226, 228, 236] });
    expect(mono.style).toBe("rgba(226,228,236,0.200)");
    expect(mono.rgba[3]).toBeCloseTo(0.2);
    const full = colourOf(((300 * 101 + 80) * 101 + 64) * 256 + 255, { color: "full", tint: 0, fg: [0, 0, 0] });
    expect(full.style).toBe("hsla(300,80%,64%,1.000)");
  });

  it("forgets its colours when the theme's text colour or the colouring changes", () => {
    const p = new Palette();
    const dark = { color: "mono" as const, tint: 0, fg: [226, 228, 236] as const };
    const light = { color: "mono" as const, tint: 0, fg: [20, 21, 26] as const };
    expect(p.use(dark).get(51).style).toBe("rgba(226,228,236,0.200)");
    expect(p.use(light).get(51).style).toBe("rgba(20,21,26,0.200)");
    expect(p.use({ ...light, color: "tint", tint: 10 }).get(((0 * 101 + 0) * 101 + 50) * 256 + 51).style).toBe("hsla(10,70%,50%,0.200)");
  });

  it("draws the background with WebGL where it can, the same disc as the 2D canvas, and 2D where it can't", () => {
    // one draw for all the dots, premultiplied, source-over
    expect(glSrc).toContain("gl.drawArrays(gl.POINTS, 0, n);");
    expect(glSrc).toContain("gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);");
    expect(glSrc).toContain("premultipliedAlpha: true");
    expect(glSrc).toContain("gl_FragColor = vc * clamp(vr - d + 0.5, 0.0, 1.0);");
    expect(glSrc).toContain("layoutDots(pic, o, box, t,");
    // a lost context comes back and draws the frame again
    expect(glSrc).toContain('addEventListener("webglcontextrestored", onRestored)');
    expect(backdropSrc).toContain("const gl: DotGl | null = flat ? null : dotGl(cv, () => again());");
    // WebGL is asked on a throwaway canvas first; a canvas WebGL took and
    // couldn't use is replaced by a fresh one drawn in 2D
    expect(glSrc.indexOf("if (!webglWorks()) return null;")).toBeLessThan(glSrc.indexOf('cv.getContext("webgl", OPTS)'));
    expect(backdropSrc).toContain('if (!gl && !flat && !cv.getContext("2d")) {');
    expect(backdropSrc).toContain('<Canvas key={flat ? "2d" : "gl"}');
    // an unmounted canvas lets its context go (WebKit drops the oldest past
    // 16: the window's ground would go blank)
    expect(glSrc).toContain('if (gone) gl.getExtension("WEBGL_lose_context")?.loseContext();');
    expect(backdropSrc).toContain("if (gl) gl.draw(pic, o, box, t, dpr);");
    expect(backdropSrc).toContain("else if (c) drawPicture(c, pic, o, box, t);");
    expect(backdropSrc).toContain("gl?.dispose(!cv.isConnected);");
  });
});
