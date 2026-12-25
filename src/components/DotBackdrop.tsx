// The background behind the app (owner, 2026-11-30, approved draft;
// "Backgrounds" since 2026-12-07): one
// canvas on the window's ground and one in the main area, each drawing its
// part of ONE picture the size of the window (lib/dot-pictures.ts works in
// window coordinates), so it reads as a full-screen scene behind the cards
// rather than a pattern in a box. Settings → Appearance → Backgrounds picks
// it: a scene, or a gradient, lines, grain or the person's own picture, all
// in dots. Drawn at the screen's pixel density with WebGL, every dot in one
// draw (lib/dot-gl.ts; a 2D canvas where WebGL isn't there), about 20 frames
// a second while it moves (lib/frame-loop.ts), and only while the window is in front and the
// canvas on screen: behind another window, minimised or hidden it keeps its
// last frame and draws nothing (a frame of a full window is ~40–60 ms of
// script, 2026-12-09). The motion runs on the time the window was in front
// (`frontSeconds`), so it goes on from where it stopped, and both canvases
// share it, so they join. Still with reduced motion, when "still" is chosen,
// and always for your own picture and paper grain: those are drawn once and
// again only on a resize, a theme or a setting. While it moves, the dots under
// the cards (opaque, `[data-card]`) aren't drawn: on the window's ground they
// are ~90 % of it, and a card that moves is followed within a frame (a still
// picture is drawn whole, once). Never takes a click.
import { useEffect, useRef, useState } from "react";
import { drawPicture, isStill, pictureFor, type Covered, type ImageSample } from "@/lib/dot-pictures";
import { loadImageSample } from "@/lib/bg-image";
import { reducedMotion, type Appearance } from "@/lib/appearance";
import { frameLoop, type FrameLoop } from "@/lib/frame-loop";
import { dotGl, type DotGl } from "@/lib/dot-gl";
import { frontSeconds } from "@/lib/window-front";
import { cn } from "@/lib/utils";

const SPEED: Record<Appearance["bg_motion"], number> = { still: 0, slow: 0.7, lively: 2.2 };

/** When the first canvas of this window mounted: the picture comes with the
 *  settings, a moment after the window, so the canvases that come up with it
 *  (the ground's and the main area's, together) fade in (`data-enter`,
 *  styles.css); one that mounts again later (a page closed, a comparison
 *  left) appears at once, as it always did. */
let firstMountAt: number | null = null;
const ENTER_WINDOW_MS = 600;
export function entering(): boolean {
  const now = performance.now();
  if (firstMountAt === null) firstMountAt = now;
  return now - firstMountAt < ENTER_WINDOW_MS;
}

/** frames a second while it moves */
export const BACKDROP_FPS = 20;

/** whether the background is drawn again ~20 times a second */
const isMoving = (l: Appearance) => SPEED[l.bg_motion] > 0 && !isStill(l) && !reducedMotion();

/** the theme's text colour as r, g, b (the "mono" picture's dots) */
function fgRgb(): [number, number, number] {
  const v = getComputedStyle(document.documentElement).getPropertyValue("--foreground").trim();
  const m = v.match(/(\d+(?:\.\d+)?)[ ,]+(\d+(?:\.\d+)?)[ ,]+(\d+(?:\.\d+)?)/);
  return m ? [+m[1], +m[2], +m[3]] : [226, 228, 236];
}

/** how far in from a card's edge it is surely opaque: its corner's radius
 *  (the border, translucent, is inside it), read once per card */
const cardInset = new WeakMap<Element, number>();
function insetOf(el: Element): number {
  let v = cardInset.get(el);
  if (v === undefined) {
    const s = getComputedStyle(el);
    const n = (x: string) => parseFloat(x) || 0;
    v = Math.max(n(s.borderTopLeftRadius), n(s.borderTopRightRadius), n(s.borderBottomLeftRadius), n(s.borderBottomRightRadius)) + n(s.borderTopWidth);
    cardInset.set(el, v);
  }
  return v;
}

/** The cards over `cv` (opaque surfaces, `[data-card]`, not the one it is
 *  in), as boxes in its own px, each inset by its corner. `seen` gets each
 *  card, so a card that moves draws the picture again. */
export function cardsOver(cv: Element, r: DOMRect, seen?: (el: Element) => void): Covered[] {
  const out: Covered[] = [];
  for (const el of document.querySelectorAll("[data-card]")) {
    if (el.contains(cv)) continue;
    seen?.(el);
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height) continue;
    const i = insetOf(el);
    out.push({ x0: b.left - r.left + i, y0: b.top - r.top + i, x1: b.right - r.left - i, y1: b.bottom - r.top - i });
  }
  return out;
}

export function DotBackdrop({ look, soft = 1, className }: { look: Appearance; soft?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const lookRef = useRef(look);
  lookRef.current = look;
  const softRef = useRef(soft);
  softRef.current = soft;
  /** the running loop: asked for a frame when something changes */
  const loopRef = useRef<FrameLoop | null>(null);
  /** drawn in 2D on a canvas of its own: WebGL took the first one and failed */
  const [flat, setFlat] = useState(false);
  // your own picture: its samples, made once per picture (lib/bg-image.ts)
  const [sample, setSample] = useState<ImageSample | null>(null);
  const sampleRef = useRef(sample);
  sampleRef.current = sample;
  const imageUrl = look.bg_picture === "image" ? look.bg_image : "";
  useEffect(() => {
    let live = true;
    if (!imageUrl) setSample(null);
    else void loadImageSample(imageUrl).then((s) => live && setSample(s));
    return () => {
      live = false;
    };
  }, [imageUrl]);
  useEffect(() => {
    const cv = ref.current;
    if (!cv || look.bg_picture === "none") return;
    // the theme's text colour, read when the theme or the palette changes
    // (not per frame: a computed style per frame forced a style pass)
    let fg = fgRgb();
    // set below, once the observer exists (paint runs only after that)
    let watchCard: (el: Element) => void = () => {};
    // WebGL draws all the dots at once (lib/dot-gl.ts: ~10 % of a core
    // where a 2D fill per dot took ~90 %); a 2D canvas where it isn't there
    let again: () => void = () => {};
    const gl: DotGl | null = flat ? null : dotGl(cv, () => again());
    // WebGL took the canvas and then couldn't draw (a context lost as it
    // came): a fresh canvas, drawn in 2D
    if (!gl && !flat && !cv.getContext("2d")) {
      setFlat(true);
      return;
    }
    const paint = (now: number) => {
      const l = lookRef.current;
      const pic = pictureFor(l, sampleRef.current);
      if (!pic) {
        // your own picture before its samples: nothing yet
        if (gl) gl.clear();
        else cv.getContext("2d")?.clearRect(0, 0, cv.width, cv.height);
        return;
      }
      const dpr = window.devicePixelRatio || 1;
      const r = cv.getBoundingClientRect();
      const w = Math.round(r.width);
      const h = Math.round(r.height);
      if (!w || !h) return;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      const c = gl ? null : cv.getContext("2d");
      if (!gl && !c) return;
      c?.setTransform(dpr, 0, 0, dpr, 0, 0);
      const moving = isMoving(l);
      const t = moving ? frontSeconds(now) * SPEED[l.bg_motion] + 3 : 3;
      // moving: the dots under the cards are skipped (the next frame follows
      // a card that moved); a still picture is drawn whole
      const covered = moving ? cardsOver(cv, r, watchCard) : undefined;
      const o = { pitch: l.bg_pitch, size: l.bg_size, amount: l.bg_amount, color: l.bg_color, tint: l.bg_tint, fg, light: !document.documentElement.classList.contains("dark"), soft: softRef.current };
      const box = { ox: r.left, oy: r.top, w, h, W: window.innerWidth, H: window.innerHeight, covered };
      if (gl) gl.draw(pic, o, box, t, dpr);
      else if (c) drawPicture(c, pic, o, box, t);
    };
    // a moving picture ~20 fps while someone can see it, a still one once
    const loop = frameLoop({ fps: BACKDROP_FPS, moving: () => isMoving(lookRef.current), draw: paint, el: cv });
    loopRef.current = loop;
    // a still one redraws on a resize, a theme change or new settings; a
    // resize or a theme at once, past the frame rate (the old bitmap would
    // show stretched for up to a 20th of a second)
    again = () => loop.redraw(true);
    const ro = new ResizeObserver(again);
    ro.observe(cv);
    // the cards the picture skips: one that changes size draws it again
    const cards = new WeakSet<Element>();
    watchCard = (el) => {
      if (cards.has(el)) return;
      cards.add(el);
      ro.observe(el);
    };
    window.addEventListener("resize", again);
    const mo = new MutationObserver(() => {
      fg = fgRgb();
      again();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    return () => {
      loop.stop();
      // unmounted (cleanups run after the canvas left the page): let its
      // WebGL context go; the same canvas with another picture keeps it
      gl?.dispose(!cv.isConnected);
      loopRef.current = null;
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", again);
    };
  }, [look.bg_picture, flat]);
  // new settings (or the picture's samples): draw again at once, and play or
  // stop with the motion setting
  useEffect(() => {
    loopRef.current?.redraw();
    loopRef.current?.sync();
  }, [
    look.bg_pitch, look.bg_size, look.bg_amount, look.bg_color, look.bg_tint, look.bg_motion, soft, sample,
    look.bg_grad_shape, look.bg_grad_angle, look.bg_grad_x, look.bg_grad_y, look.bg_grad_from, look.bg_grad_to,
    look.bg_lines_kind, look.bg_lines_gap, look.bg_lines_angle, look.bg_grain_kind, look.bg_grain_density,
    look.bg_image_contrast, look.bg_image_invert,
  ]);
  if (look.bg_picture === "none") return null;
  return <Canvas key={flat ? "2d" : "gl"} canvasRef={ref} className={className} />;
}

function Canvas({ canvasRef, className }: { canvasRef: React.RefObject<HTMLCanvasElement | null>; className?: string }) {
  const [enter] = useState(entering);
  return <canvas ref={canvasRef} aria-hidden data-dot-backdrop data-enter={enter ? "" : undefined} className={cn("pointer-events-none absolute inset-0 -z-10 block size-full", className)} />;
}
