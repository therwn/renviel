import { describe, expect, it } from "vitest";
import {
  DOT_R,
  LOOP_S,
  NEUTRAL,
  PAL_N,
  PITCH,
  R_GAIN,
  STILL_T,
  buildScene,
  createFrame,
  hueRgb,
  sampleScene,
  type Frame,
} from "./lib/login-scene";
import { parseRgb } from "./lib/login-paint";
// sources, as text (Vite's ?raw) — what the backdrop must stay in step with, and its markup
import backdrop from "./components/LoginBackdrop.tsx?raw";
import layer from "./components/LoginScreen.tsx?raw";
import welcome from "./components/Welcome.tsx?raw";
import sceneSrc from "./lib/login-scene.ts?raw";
import paintSrc from "./lib/login-paint.ts?raw";
import loopSrc from "./lib/frame-loop.ts?raw";

// windows the app can have: the minimum (900×600), the default (1280×840), and bigger
const SIZES: [number, number][] = [
  [900, 600],
  [1280, 840],
  [1920, 1080],
  [2560, 1200],
];

/** a copy of what a frame holds, to compare with another */
function snap(f: Frame) {
  return Array.from(f.x.slice(0, f.n), (_, i) => [f.x[i], f.y[i], f.r[i], f.a[i], f.c[i]]);
}

/** how much light a frame carries (alpha × dot area) — jumps in it are visible */
function energy(f: Frame) {
  let e = 0;
  for (let i = 0; i < f.n; i++) e += f.a[i] * f.r[i] * f.r[i];
  return e;
}

describe("sign-in backdrop scene", () => {
  it("is one seamless loop: a frame LOOP_S later is the same frame", () => {
    for (const [w, h] of SIZES) {
      const sc = buildScene(w, h);
      const a = createFrame(sc);
      const b = createFrame(sc);
      for (const t of [0, 0.37, 5.5, 11.9, LOOP_S - 0.01]) {
        sampleScene(sc, t, a);
        sampleScene(sc, t + LOOP_S, b);
        const x = snap(a);
        const y = snap(b);
        expect(y.length).toBe(x.length);
        x.forEach((d, i) => d.forEach((v, j) => expect(y[i][j]).toBeCloseTo(v, 3)));
      }
    }
  });

  it("has no jumps — not within the loop and not where it wraps", () => {
    const sc = buildScene(1280, 840);
    const f = createFrame(sc);
    // the wrap: the last instant of the loop and the first carry the same light
    sampleScene(sc, LOOP_S - 1e-4, f);
    const before = energy(f);
    sampleScene(sc, LOOP_S, f);
    const after = energy(f);
    expect(Math.abs(after - before) / after).toBeLessThan(0.001);

    // and inside it, a thirtieth of a second never moves the light by more than a few percent
    const es: number[] = [];
    for (let t = 0; t < LOOP_S + 2; t += 1 / 30) {
      sampleScene(sc, t, f);
      es.push(energy(f));
    }
    const top = Math.max(...es);
    let worst = 0;
    for (let i = 1; i < es.length; i++) worst = Math.max(worst, Math.abs(es[i] - es[i - 1]));
    expect(worst / top).toBeLessThan(0.1);
  });

  it("keeps every value drawable", () => {
    for (const [w, h] of SIZES) {
      const sc = buildScene(w, h);
      const f = createFrame(sc);
      for (let t = 0; t < LOOP_S; t += 1.9) {
        sampleScene(sc, t, f);
        expect(f.n).toBeGreaterThan(0);
        expect(f.n).toBeLessThanOrEqual(f.x.length);
        for (let i = 0; i < f.n; i++) {
          expect(Number.isFinite(f.x[i] + f.y[i] + f.r[i] + f.a[i])).toBe(true);
          expect(f.r[i]).toBeGreaterThan(0);
          expect(f.a[i]).toBeGreaterThanOrEqual(0);
          expect(f.a[i]).toBeLessThanOrEqual(1);
          expect(f.c[i] === NEUTRAL || f.c[i] < PAL_N).toBe(true);
        }
      }
    }
  });

  it("moves, and is another sky with another seed", () => {
    const sc = buildScene(1280, 840);
    const a = createFrame(sc);
    const b = createFrame(sc);
    sampleScene(sc, 0, a);
    sampleScene(sc, LOOP_S / 4, b);
    expect(JSON.stringify(snap(a))).not.toBe(JSON.stringify(snap(b)));
    // another seed, another sky (that is what makes each opening different)
    const other = buildScene(1280, 840, 12345);
    const c = createFrame(other);
    sampleScene(other, 0, c);
    expect(JSON.stringify(snap(a))).not.toBe(JSON.stringify(snap(c)));
    // …and the same seed and size, the same one
    const again = buildScene(1280, 840);
    const d = createFrame(again);
    sampleScene(again, 0, d);
    expect(JSON.stringify(snap(a))).toBe(JSON.stringify(snap(d)));
  });

  it("keeps the app's dot scale, and Welcome draws this very backdrop", () => {
    // since 2026-10-22 the new-session screen shows the same moving dots
    // (it had its own drifting grid of this scale: a 28px tile, 1px dots, the
    // foreground at 10%)
    expect(welcome).toContain("<LoginBackdrop />");
    expect(welcome).not.toContain("wl-grid");
    expect(PITCH).toBe(28);
    expect(DOT_R).toBeGreaterThanOrEqual(1);
    expect(DOT_R).toBeLessThanOrEqual(1.25);
    expect(paintSrc).toContain("const BASE_ALPHA = 0.1;");
    // a lit dot stays small: brightness carries the motion (≤ ~1.6px)
    expect(DOT_R + R_GAIN).toBeLessThanOrEqual(1.7);
    for (const [w, h] of SIZES) {
      const sc = buildScene(w, h);
      const f = createFrame(sc);
      for (let t = 0; t < LOOP_S; t += 2.3) {
        sampleScene(sc, t, f);
        for (let i = 0; i < f.n; i++) expect(f.r[i]).toBeLessThanOrEqual(DOT_R + R_GAIN + 1e-6);
      }
    }
  });

  it("puts a lattice dot at the window's centre, PITCH apart", () => {
    const sc = buildScene(1280, 840);
    let nearest = Infinity;
    for (let k = 0; k < sc.count; k++) nearest = Math.min(nearest, Math.hypot(sc.x[k] - sc.cx, sc.y[k] - sc.cy));
    expect(nearest).toBe(0);
    expect(sc.x[1] - sc.x[0]).toBeCloseTo(PITCH, 3);
    expect(sc.y[sc.cols] - sc.y[0]).toBeCloseTo(PITCH, 3);
  });

  it("is never bare and never crowded: some of the grid is lit at every moment, never most of it", () => {
    // every size, and a few skies at the smallest (the likeliest to have an empty moment)
    const cases: [number, number, number | undefined][] = [
      ...SIZES.map(([w, h]): [number, number, undefined] => [w, h, undefined]),
      [900, 600, 7919],
      [900, 600, 15838],
      [900, 600, 23757],
    ];
    for (const [w, h, seed] of cases) {
      const sc = buildScene(w, h, seed);
      const f = createFrame(sc);
      const es: number[] = [];
      for (let t = 0; t < LOOP_S; t += 0.5) {
        sampleScene(sc, t, f);
        es.push(energy(f));
        const lit = new Set<string>();
        for (let i = 0; i < f.n; i++) if (f.a[i] > 0.25) lit.add(`${f.x[i]},${f.y[i]}`);
        expect(lit.size / sc.count).toBeGreaterThan(0.03);
        expect(lit.size / sc.count).toBeLessThan(0.5);
      }
      const mean = es.reduce((a, b) => a + b, 0) / es.length;
      expect(Math.min(...es) / mean).toBeGreaterThan(0.5);
    }
  });

  it("is quieter behind the form", () => {
    const sc = buildScene(1920, 1080);
    const f = createFrame(sc);
    let inside = 0;
    let insideN = 0;
    let outside = 0;
    let outsideN = 0;
    for (let t = 0; t < LOOP_S; t += 1.4) {
      sampleScene(sc, t, f);
      const alpha = new Map<string, number>();
      for (let i = 0; i < f.n; i++) {
        const key = `${f.x[i]},${f.y[i]}`;
        alpha.set(key, (alpha.get(key) ?? 0) + f.a[i]);
      }
      for (let k = 0; k < sc.count; k++) {
        const a = alpha.get(`${sc.x[k]},${sc.y[k]}`) ?? 0;
        // the form's text column: 336px wide, about 460px tall
        const inForm = Math.abs(sc.x[k] - sc.cx) < 168 && Math.abs(sc.y[k] - sc.cy) < 230;
        const clear = Math.abs(sc.x[k] - sc.cx) > 300 || Math.abs(sc.y[k] - sc.cy) > 380;
        if (inForm) {
          inside += a;
          insideN++;
        } else if (clear) {
          outside += a;
          outsideN++;
        }
      }
    }
    expect(inside / insideN).toBeLessThan(0.45 * (outside / outsideN));
  });

  it("survives a window far smaller than the app allows", () => {
    const sc = buildScene(320, 240);
    const f = createFrame(sc);
    for (let t = 0; t < LOOP_S; t += 3) {
      sampleScene(sc, t, f);
      for (let i = 0; i < f.n; i++) expect(Number.isFinite(f.x[i] + f.y[i] + f.r[i] + f.a[i])).toBe(true);
    }
  });

  it("has a colour for every hue, deeper on the light theme", () => {
    for (let i = 0; i < PAL_N; i++) {
      const dark = hueRgb(false, i);
      const light = hueRgb(true, i);
      for (const c of [...dark, ...light]) {
        expect(Number.isInteger(c)).toBe(true);
        expect(c).toBeGreaterThanOrEqual(0);
        expect(c).toBeLessThanOrEqual(255);
      }
      expect(light[0] + light[1] + light[2]).toBeLessThan(dark[0] + dark[1] + dark[2]);
    }
  });

  it("has a moment to hold for reduced motion, with light on it", () => {
    expect(STILL_T).toBeGreaterThanOrEqual(0);
    expect(STILL_T).toBeLessThan(LOOP_S);
    const sc = buildScene(1280, 840);
    const f = createFrame(sc);
    sampleScene(sc, STILL_T, f);
    expect(f.n).toBeGreaterThan(80);
  });

  it("reads the theme's colour from a computed style", () => {
    expect(parseRgb("rgb(226, 228, 236)")).toBe("226,228,236");
    expect(parseRgb("rgba(17, 17, 18, 0.5)")).toBe("17,17,18");
    expect(parseRgb("color(srgb 0.5 1 0)")).toBe("128,255,0");
    // colour spaces it can't read fall back to the theme's own foreground
    expect(parseRgb("oklch(0.9 0.02 250)")).toBeNull();
    expect(parseRgb("")).toBeNull();
  });
});

describe("sign-in backdrop component", () => {
  it("never takes a click or a screen reader's attention", () => {
    expect(backdrop).toContain("pointer-events-none");
    expect(backdrop).toContain("aria-hidden");
  });

  it("stops while the window is hidden or behind another, and holds a still frame under reduce-motion", () => {
    // the shared loop (lib/frame-loop.ts, tested in frame-loop.test.ts) plays
    // ≤ 30 fps only while the page is visible, the window in front and the
    // canvas on screen, and follows the motion setting
    expect(backdrop).toContain("frameLoop({");
    expect(backdrop).toContain("fps: LOGIN_FPS,");
    expect(backdrop).toContain("el: canvas,");
    expect(backdrop).not.toContain("requestAnimationFrame(");
    expect(loopSrc).toContain("document.hidden");
    expect(loopSrc).toContain('addEventListener("visibilitychange", sync)');
    expect(loopSrc).toContain("onMotionChange(() => redraw())");
    // reduce-motion = the OS setting or Settings → Appearance, one attribute (lib/appearance.ts)
    expect(backdrop).toContain("const holdAt = () => frozen ?? (reducedMotion() ? STILL_T : null);");
    expect(backdrop).toContain("moving: () => holdAt() === null,");
  });

  it("sits behind the form, in the sign-in layer", () => {
    // the layer paints it; the screen itself has no opaque background over it
    expect(layer).toContain("<LoginBackdrop />");
    expect(layer).not.toMatch(/relative flex h-full w-full flex-col overflow-y-auto bg-background/);
  });

  it("opens differently every time (a new seed and start), not the same picture", () => {
    expect(backdrop).toContain("Math.random()");
    expect(backdrop).toContain("buildScene(w, h, skyOf())");
  });

  it("is abstract: no provider mark or name in it", () => {
    for (const src of [backdrop, sceneSrc, paintSrc]) {
      for (const name of ["codex", "claude", "gemini", "openai", "anthropic", "cursor", "copilot"]) {
        expect(src.toLowerCase()).not.toContain(name);
      }
    }
  });
});
