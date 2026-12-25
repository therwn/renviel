import { useEffect, useRef } from "react";
import { DOT_R, LOOP_S, NEUTRAL, PAL_N, PITCH, STILL_T, buildScene, createFrame, sampleScene, type Frame, type Scene } from "@/lib/login-scene";
import { lookFor, parseRgb, type Look } from "@/lib/login-paint";
import { reducedMotion } from "@/lib/appearance";
import { frameLoop, type FrameLoop } from "@/lib/frame-loop";

// The app's dots behind Add account: one unbroken field, under the marks and
// the words too, faint enough that nothing has to be cut out of it (owner,
// 2026-12-24: a hole round each logo read as a patch of another colour). They
// say two things, quietly: the tile under the pointer, and that something is
// being waited for. Still otherwise, so nothing is drawn.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** a dot at rest, and what the tile under the pointer adds */
const REST = { dark: 0.055, light: 0.075 };
const LIT = { dark: 0.15, light: 0.16 };
/** the share of the backdrop's own light that shows while waiting */
const AWAKE = 0.32;

export function SignInDots({ x0, y0, light, awake }: { /** a dot's place in the window: the tiles sit on the grid */ x0: number; y0: number; light: Box | null; awake: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const loop = useRef<FrameLoop | null>(null);
  const want = useRef({ light, awake });
  want.current = { light, awake };

  useEffect(() => {
    const c = ref.current;
    const g = c?.getContext("2d");
    if (!c || !g) return;
    let w = 0;
    let h = 0;
    let look: Look | null = null;
    let sky: { sc: Scene; f: Frame; ox: number; oy: number } | null = null;
    // what is on screen, on its way to what is wanted
    let box: Box | null = null;
    let on = 0;
    let wake = 0;
    const theme = () => {
      const dark = document.documentElement.classList.contains("dark");
      look = lookFor(dark, parseRgb(getComputedStyle(c).color) ?? (dark ? "226,228,236" : "17,17,18"));
    };
    const settled = () => {
      const { light, awake } = want.current;
      return Math.abs(on - (light ? 1 : 0)) < 0.01 && Math.abs(wake - (awake ? 1 : 0)) < 0.01 && (!light || (box !== null && Math.abs(box.x - light.x) + Math.abs(box.y - light.y) < 0.5));
    };
    const size = () => {
      const nw = c.offsetWidth;
      const nh = c.offsetHeight;
      if (nw === w && nh === h) return;
      w = nw;
      h = nh;
      const d = Math.min(window.devicePixelRatio || 1, 2);
      c.width = Math.round(w * d);
      c.height = Math.round(h * d);
      sky = null;
    };
    const draw = (now: number) => {
      size();
      if (!w || !h) return;
      if (!look) theme();
      const l = look!;
      const calm = reducedMotion();
      const { light, awake } = want.current;
      const k = calm ? 1 : 0.24;
      if (light) {
        if (!box || on < 0.03) box = { ...light };
        else for (const p of ["x", "y", "w", "h"] as const) box[p] += (light[p] - box[p]) * k;
      }
      on += ((light ? 1 : 0) - on) * k;
      wake += ((awake ? 1 : 0) - wake) * (calm ? 1 : 0.08);
      const s = c.width / w;
      g.setTransform(s, 0, 0, s, 0, 0);
      g.clearRect(0, 0, w, h);
      const rest = l.dark ? REST.dark : REST.light;
      const lit = l.dark ? LIT.dark : LIT.light;
      const dot = (x: number, y: number, r: number, a: number) => {
        g.globalAlpha = Math.min(1, a);
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
      };
      g.fillStyle = l.fills[PAL_N];
      const first = (v: number) => ((v % PITCH) + PITCH) % PITCH;
      for (let x = first(x0); x < w; x += PITCH)
        for (let y = first(y0); y < h; y += PITCH) {
          // full inside the tile, gone half a step outside it
          const d = box && on > 0.01 ? Math.hypot(Math.max(box.x - x, 0, x - box.x - box.w), Math.max(box.y - y, 0, y - box.y - box.h)) : 99;
          const b = on * Math.max(0, 1 - d / (PITCH / 2));
          dot(x, y, DOT_R + 0.25 * b, rest + lit * b);
        }
      if (wake > 0.01) {
        // a corner of a wider sky: its middle is dimmed for the sign-in screen's form
        if (!sky) {
          const sc = buildScene(w + 900, h, (Math.random() * 2 ** 32) >>> 0);
          sky = { sc, f: createFrame(sc), ox: first(sc.x[0]) - first(x0), oy: first(sc.y[0]) - first(y0) };
        }
        const { sc, f, ox, oy } = sky;
        sampleScene(sc, calm ? STILL_T : (now / 1000) % LOOP_S, f);
        for (let i = 0; i < f.n; i++) {
          const x = f.x[i] - ox;
          const y = f.y[i] - oy;
          if (x < 0 || x > w || y < 0 || y > h) continue;
          g.fillStyle = l.fills[f.c[i] === NEUTRAL ? PAL_N : f.c[i]];
          dot(x, y, f.r[i], f.a[i] * AWAKE * wake);
        }
      }
      g.globalAlpha = 1;
    };
    const lp = frameLoop({ fps: 30, el: c, moving: () => !settled() || (want.current.awake && !reducedMotion()), draw });
    loop.current = lp;
    lp.redraw();
    const ro = new ResizeObserver(() => lp.redraw(true));
    ro.observe(c);
    const mo = new MutationObserver(() => {
      look = null;
      lp.redraw();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => {
      loop.current = null;
      lp.stop();
      ro.disconnect();
      mo.disconnect();
    };
  }, [x0, y0]);

  useEffect(() => {
    loop.current?.sync();
    loop.current?.redraw();
  }, [light, awake]);

  return <canvas ref={ref} aria-hidden className="pointer-events-none absolute inset-0 size-full text-foreground" />;
}
