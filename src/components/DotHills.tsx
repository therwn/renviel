// The update's picture: rows of dots, two slow hills and a light that sweeps
// across now and then (UpdateCard, owner 2026-12-01). What's new shows the
// version over the same hills (WhatsNewTour, owner 2026-12-02), so the card
// that offered the update and the modal after it look alike.
import { useEffect, useRef } from "react";
import { reducedMotion } from "@/lib/appearance";
import { DotBatch, alphaStep, loneInk } from "@/lib/dot-batch";
import { frameLoop } from "@/lib/frame-loop";
import { frontSeconds } from "@/lib/window-front";

/** frames a second while the hills move */
export const HILLS_FPS = 20;

const hash = (a: number, b: number) => {
  const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return s - Math.floor(s);
};

/** One frame of the hills in a `W`×`H` bitmap at `D` bitmap px per CSS px,
 *  `t` seconds into their motion, in the canvas's fill colour. The dots are
 *  gathered in `batch` and drawn one fill per alpha (lib/dot-batch.ts,
 *  2026-12-09, WKWebView at 2×: a fill per dot cost ~8 % of a core at 20 fps, batched ~5 %, the bare frame ~2.5 %). */
export function drawHills(g: CanvasRenderingContext2D, W: number, H: number, D: number, t: number, still: boolean, batch: DotBatch): void {
  const pitch = 3.6 * D;
  const cols = Math.floor(W / pitch);
  const rows = Math.floor(H / pitch);
  const ox = (W - (cols - 1) * pitch) / 2;
  const oy = (H - (rows - 1) * pitch) / 2;
  const rad = 0.62 * D;
  // the ink a dot had when it was filled on its own (an arc to 6.283)
  const ink = loneInk(rad, 6.283);
  g.clearRect(0, 0, W, H);
  const per = 5.5;
  const sweep = !still && t > 2.2 ? (((t - 2.2) % per) / per) * (cols + rows + 40) - 20 : -999;
  batch.clear();
  for (let r = 0; r < rows; r++) {
    for (let cc = 0; cc < cols; cc++) {
      const u = cc / cols;
      const v = r / rows;
      const near = 0.8 + 0.07 * Math.sin(u * 6 + t * 0.35) + 0.04 * Math.sin(u * 17 - t * 0.25);
      const far = 0.68 + 0.06 * Math.sin(u * 4 + 2 + t * 0.18);
      let a = v > near ? 0.5 : v > far ? 0.2 : 0.06;
      if (a === 0.06 && hash(cc, r) > 0.965) a = 0.12 + 0.3 * Math.abs(Math.sin(t * 1.6 + cc * 0.7 + r));
      const d = cc + r * 0.6 - sweep;
      a += 0.22 * Math.exp((-d * d) / 10) * (a > 0.1 ? 1 : 0.5);
      batch.add(ox + cc * pitch, oy + r * pitch, rad, alphaStep(a * ink));
    }
  }
  batch.draw(g, (A) => (g.globalAlpha = A / 255));
  g.globalAlpha = 1;
}

/** Dotted hills drifting at the bottom of the picture, a few dots twinkling
 *  above, a soft band of light passing now and then. 20 frames a second at
 *  most (lib/frame-loop.ts), and only while the window is in front and the
 *  picture on screen: the card can wait at the bottom of the list for days,
 *  and behind another window, scrolled away or hidden it holds its frame.
 *  One still frame under reduced motion. */
export function DotHills() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const g = c.getContext("2d");
    if (!g) return;
    // the hills' own clock: the time the window was in front since they came
    // up, so they go on from where they stopped
    const t0 = frontSeconds();
    // the dots' colour (text-foreground), read again on a theme change only:
    // a computed style per frame forced a style pass 20 times a second
    let ink = "";
    // the frame's dots, kept from frame to frame
    const batch = new DotBatch(256, 4096);
    const draw = (now: number) => {
      const D = Math.min(2, window.devicePixelRatio || 1);
      const W = Math.round(c.clientWidth * D);
      const H = Math.round(c.clientHeight * D);
      if (!W || !H) return;
      if (c.width !== W || c.height !== H) {
        c.width = W;
        c.height = H;
      }
      const still = reducedMotion();
      const t = still ? 0 : Math.max(0, frontSeconds(now) - t0);
      if (!ink) ink = getComputedStyle(c).color;
      g.fillStyle = ink;
      drawHills(g, W, H, D, t, still, batch);
    };
    const loop = frameLoop({ fps: HILLS_FPS, moving: () => !reducedMotion(), draw, el: c });
    // a new size or theme (the dots are the text colour) draws again at once
    const ro = new ResizeObserver(() => loop.redraw(true));
    ro.observe(c);
    const mo = new MutationObserver(() => {
      ink = "";
      loop.redraw(true);
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    return () => {
      loop.stop();
      ro.disconnect();
      mo.disconnect();
    };
  }, []);
  return <canvas ref={ref} aria-hidden className="absolute inset-0 size-full text-foreground" />;
}
