import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { LOOP_S, STILL_T, buildScene, createFrame, type Frame, type Scene } from "../lib/login-scene";
import { bakeStill, lookFor, paint, parseRgb, type Look } from "../lib/login-paint";
import { reducedMotion } from "../lib/appearance";
import { frameLoop } from "../lib/frame-loop";
import { frontSeconds } from "../lib/window-front";

// The moving backdrop of the sign-in screen and of the new-session screen
// (Welcome, since 2026-10-22): the app's dot grid, lit at random by drifting
// waves and twinkles —
// abstract on purpose, nothing that could read as an icon or a logo (the model
// is lib/login-scene.ts, the drawing lib/login-paint.ts).
// This is the lifecycle around them: it plays ≤ 30 frames a second, only
// while the window is in front and the canvas on screen (lib/frame-loop.ts:
// behind another window, minimised or in the tray it holds its frame, and its
// clock — the time in front — stands still with it), holds one still frame
// under "reduce motion" (`reducedMotion()`, followed through `onMotionChange(`
// in the loop), follows the theme, and rebuilds when the window is resized.

// The backdrop opens once from the window's centre outwards (a soft-edged
// circle grows over it), then the mask is dropped so a repainting canvas isn't
// masked for good. `--lb-r` is registered so it can animate; without
// @property support it just switches on halfway.
const CSS = `
@property --lb-r{syntax:"<percentage>";inherits:false;initial-value:0%}
.lb{animation:lb-open 2.4s cubic-bezier(.22,.7,.2,1) both;
  -webkit-mask-image:radial-gradient(circle at 50% 50%,#000 calc(var(--lb-r) - 32%),transparent var(--lb-r));
  mask-image:radial-gradient(circle at 50% 50%,#000 calc(var(--lb-r) - 32%),transparent var(--lb-r))}
@keyframes lb-open{from{--lb-r:0%}to{--lb-r:150%}}
.lb[data-open]{animation:none;-webkit-mask-image:none;mask-image:none}
:root[data-motion=reduce] .lb{animation:none;-webkit-mask-image:none;mask-image:none}`;

/** bitmap pixels per CSS pixel: the display's ratio (at most 2), less on a very
 *  large window so the canvas and the baked lattice together stay modest —
 *  8 megapixels each is ~64 MB of video memory */
const MAX_PIXELS = 8e6;
const scaleFor = (w: number, h: number) =>
  Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_PIXELS / Math.max(1, w * h)));

/** frames a second at most (it was ~60 until 2026-12-09: the waves drift
 *  slowly, and half the frames are half the power) */
export const LOGIN_FPS = 30;
/** while a window's edge is being dragged the scene is rebuilt at most this
 *  often (each rebuild redraws the lattice; the last size always lands) */
const REBUILD_MS = 100;

export default function LoginBackdrop({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    let scene: Scene | null = null;
    let frame: Frame | null = null;
    let still: HTMLCanvasElement | null = null;
    let look: Look | null = null;
    let dark = true;
    let w = 0;
    let h = 0;
    let dpr = 1;
    // the sky's clock: the time the window was in front since it came up
    const t0 = frontSeconds();
    // a different sky, at a different point of the loop, every time it opens
    const seed = (Math.random() * 2 ** 32) >>> 0;
    const startAt = Math.random() * LOOP_S;
    const clock = (now?: number) => (startAt + frontSeconds(now) - t0) % LOOP_S;

    // `vite dev` only: ?scene=<seconds> freezes the backdrop at that moment
    const q = import.meta.env.DEV ? new URLSearchParams(location.search).get("scene") : null;
    const frozen = q !== null && q !== "" && Number.isFinite(+q) ? +q : null;
    /** the moment to hold, or null while it should play */
    const holdAt = () => frozen ?? (reducedMotion() ? STILL_T : null);
    // a frozen frame (dev) is the same sky every time
    const skyOf = () => (frozen !== null ? undefined : seed);

    const readTheme = () => {
      dark = document.documentElement.classList.contains("dark");
      const fg = parseRgb(getComputedStyle(canvas).color) ?? (dark ? "226,228,236" : "17,17,18");
      look = lookFor(dark, fg);
    };
    const bake = () => {
      still = scene && look ? bakeStill(scene, w, h, dpr, look) : null;
    };
    const draw = (t: number) => {
      if (scene && frame && still && look) paint(ctx, scene, frame, still, look, w, h, dpr, t);
    };

    // ≤ 30 fps while someone can see it move; one frame held under reduced
    // motion (and the dev freeze); nothing at all while document.hidden or
    // behind another window (the loop follows visibilitychange and the focus)
    const loop = frameLoop({
      fps: LOGIN_FPS,
      moving: () => holdAt() === null,
      el: canvas,
      draw: (now) => {
        // the window moved to a display with another pixel ratio
        if (scaleFor(w, h) !== dpr) resize();
        draw(holdAt() ?? clock(now));
      },
    });

    function resize() {
      const rect = canvas!.getBoundingClientRect();
      const nw = Math.round(rect.width);
      const nh = Math.round(rect.height);
      const nd = scaleFor(nw, nh);
      if (nw === w && nh === h && nd === dpr) return;
      w = nw;
      h = nh;
      dpr = nd;
      if (w < 2 || h < 2) {
        scene = null;
        return;
      }
      canvas!.width = Math.round(w * dpr);
      canvas!.height = Math.round(h * dpr);
      scene = buildScene(w, h, skyOf());
      frame = createFrame(scene);
      bake();
      // resizing cleared the canvas: paint now, not on the next tick
      draw(holdAt() ?? clock());
    }

    readTheme();
    resize();

    let lastBuild = performance.now();
    let pending = 0;
    const ro = new ResizeObserver(() => {
      const wait = REBUILD_MS - (performance.now() - lastBuild);
      clearTimeout(pending);
      const go = () => {
        lastBuild = performance.now();
        resize();
      };
      if (wait <= 0) go();
      else pending = window.setTimeout(go, wait);
    });
    ro.observe(canvas);
    // the theme is a class on <html> (lib/theme.tsx), a palette its inline
    // variables (lib/appearance.ts): both change the dots' foreground, and a
    // Settings preview shows at once
    const mo = new MutationObserver(() => {
      readTheme();
      bake();
      loop.redraw();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });

    return () => {
      loop.stop();
      clearTimeout(pending);
      ro.disconnect();
      mo.disconnect();
      // hand the two big bitmaps back now, not whenever the collector gets to them
      canvas.width = canvas.height = 0;
      if (still) still.width = still.height = 0;
    };
  }, []);

  return (
    <>
      <style>{CSS}</style>
      <canvas
        ref={ref}
        aria-hidden
        onAnimationEnd={(e) => e.currentTarget.setAttribute("data-open", "")}
        className={cn("lb pointer-events-none absolute inset-0 size-full text-foreground", className)}
      />
    </>
  );
}
