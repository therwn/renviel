// The New Year look behind the app (lib/season.ts): a winter evening, or
// morning on a light theme, drawn in dots (lib/snow-land.ts), and painted snow
// falling in front of it (lib/snow-paint.ts), in place of the person's own
// background while it is on. Like DotBackdrop, one on the window's ground and
// one in the main area, each its part of ONE scene the size of the window. The
// land is a still picture, painted once per size and theme and shared by both.
// Only the main area has falling flakes: they are what costs, so they are
// drawn 24 times a second (14 behind a chat), on a canvas no sharper than soft flakes need, and
// only while the window is in front (lib/frame-loop.ts). With reduced motion
// they hang still. Never takes a click.
import { useEffect, useRef, useState } from "react";
import { reducedMotion } from "@/lib/appearance";
import { useCanvasRestored } from "@/hooks/useCanvasRestored";
import { useDpr } from "@/hooks/useDpr";
import { clamp01 } from "@/lib/dot-pictures";
import { frameLoop } from "@/lib/frame-loop";
import { paintLand } from "@/lib/snow-land";
import { flakeAt, flakeCount, flakeSprites, type Flake } from "@/lib/snow-paint";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { frontSeconds } from "@/lib/window-front";
import { cardsOver, entering } from "./DotBackdrop";

export const SNOW_FPS = 24;
/** behind a chat it is faint, and there all day: fewer frames */
export const SNOW_CHAT_FPS = 14;
/** how much of it shows behind an open chat */
export const SNOW_CHAT = 0.18;
/** a window being dragged to a size keeps its old land, stretched, until it rests this long */
const SETTLE_MS = 180;
/** at most this many pixels in the painted land: 4K is painted dot for dot (a
 *  stretched grid of dots goes soft and uneven), a 5K window a little softer */
const MOST_PX = 9e6;
/** the flakes' canvas: at most this many pixels per px (they are soft, and a
 *  2x canvas costs the graphics process twice as much) */
const AIR_DPR = 1.25;
/** a flake smaller than this turns unseen */
const TURNS = 1.9;
/** the sprites' size: the biggest flake's, sharp on a 2x screen */
const SPRITE = 48;
/** On the start view the land steps back behind the avatar, the greeting, the
 *  box and the starting points: in px, so the quiet part keeps its size. In
 *  the picture itself: a CSS mask would be worked out again for every frame of
 *  the flakes over it. */
function stepBack(c: CanvasRenderingContext2D, w: number, h: number, q: number) {
  c.setTransform(580 * q, 0, 0, 262 * q, (w / 2) * q, (h / 2 + 12) * q);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0.68, "rgba(0,0,0,0.1)");
  g.addColorStop(1, "rgba(0,0,0,1)");
  c.globalCompositeOperation = "destination-in";
  c.fillStyle = g;
  c.fillRect(-99, -99, 198, 198);
  c.globalCompositeOperation = "source-over";
  c.setTransform(1, 0, 0, 1, 0, 0);
}
/** the flakes step back there too: how much of one shows at `x`,`y` from the middle, px */
const inFront = (x: number, y: number) => 0.16 + 0.84 * clamp01((Math.hypot(x / 560, y / 270) - 0.62) / 0.38);

/** the land last painted: both canvases of a window draw from it */
let land: { key: string; cv: HTMLCanvasElement; q: number } | null = null;
const sharp = (w: number, h: number, dpr: number) => Math.min(dpr, 2, Math.sqrt(MOST_PX / (w * h)));
const landKey = (w: number, h: number, dpr: number, dark: boolean) => `${w}x${h}@${sharp(w, h, dpr)}${dark}`;
function landFor(w: number, h: number, dpr: number, dark: boolean) {
  const q = sharp(w, h, dpr);
  const key = landKey(w, h, dpr, dark);
  if (land?.key !== key) land = { key, q, cv: paintLand(w, h, q, dark) };
  return land;
}

export function SnowBackdrop({ soft = 1, start = false, ground = false }: { /** the window's ground: softer, the rail's icons stand on it */ ground?: boolean; /** how much of it shows (behind a chat, little) */ soft?: number; /** the start view: it steps back in the middle */ start?: boolean }) {
  const landRef = useRef<HTMLCanvasElement>(null);
  const airRef = useRef<HTMLCanvasElement>(null);
  const dark = useTheme().resolved === "dark";
  const dpr = useDpr();
  const [enter] = useState(entering);
  // the graphics process restarted: every picture is painted anew
  const landBack = useCanvasRestored(landRef);
  const airBack = useCanvasRestored(airRef);
  const painted = useRef(0);

  // the land: again for a new size, place or theme
  useEffect(() => {
    const cv = landRef.current;
    if (!cv) return;
    if (painted.current !== landBack) {
      painted.current = landBack;
      land = null;
    }
    let timer = 0;
    const draw = () => {
      const r = cv.getBoundingClientRect();
      const w = Math.round(r.width);
      const h = Math.round(r.height);
      if (!w || !h) return;
      const l = landFor(window.innerWidth, window.innerHeight, dpr, dark);
      cv.width = Math.round(w * l.q);
      cv.height = Math.round(h * l.q);
      const c = cv.getContext("2d");
      if (!c) return;
      c.drawImage(l.cv, -r.left * l.q, -r.top * l.q);
      if (start) stepBack(c, w, h, l.q);
    };
    const later = () => {
      window.clearTimeout(timer);
      // only the area changed (the list, a panel): the land is there already
      if (land?.key === landKey(window.innerWidth, window.innerHeight, dpr, dark)) return draw();
      timer = window.setTimeout(draw, SETTLE_MS);
    };
    draw();
    const ro = new ResizeObserver(later);
    ro.observe(cv);
    window.addEventListener("resize", later);
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
      window.removeEventListener("resize", later);
    };
  }, [dark, dpr, start, landBack]);

  // the flakes
  useEffect(() => {
    const cv = airRef.current;
    const c = cv?.getContext("2d");
    if (!cv || !c) return;
    const sprites = flakeSprites(SPRITE, !dark);
    const f: Flake = { x: 0, y: 0, r: 0, a: 0, turn: 0, kind: 0 };
    const draw = (now: number) => {
      const dpr = Math.min(AIR_DPR, window.devicePixelRatio || 1);
      const r = cv.getBoundingClientRect();
      const w = Math.round(r.width);
      const h = Math.round(r.height);
      if (!w || !h) return;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, cv.width, cv.height);
      const W = window.innerWidth;
      const H = window.innerHeight;
      const t = reducedMotion() ? 12 : frontSeconds(now) + 12;
      // nothing under the opaque cards
      const cards = cardsOver(cv, r);
      for (let i = flakeCount(W, H) - 1; i >= 0; i--) {
        flakeAt(i, t, W, H, f);
        const x = f.x - r.left;
        const y = f.y - r.top;
        const s = f.r * 1.45;
        if (x < -s || y < -s || x > w + s || y > h + s) continue;
        if (cards.some((b) => x - s > b.x0 && x + s < b.x1 && y - s > b.y0 && y + s < b.y1)) continue;
        c.globalAlpha = start ? f.a * inFront(x - w / 2, y - h / 2) : f.a;
        if (f.r < TURNS) {
          c.drawImage(sprites[f.kind], (x - s) * dpr, (y - s) * dpr, s * 2 * dpr, s * 2 * dpr);
          continue;
        }
        const cos = Math.cos(f.turn) * dpr;
        const sin = Math.sin(f.turn) * dpr;
        c.setTransform(cos, sin, -sin, cos, x * dpr, y * dpr);
        c.drawImage(sprites[f.kind], -s, -s, s * 2, s * 2);
        c.setTransform(1, 0, 0, 1, 0, 0);
      }
    };
    const loop = frameLoop({ fps: start ? SNOW_FPS : SNOW_CHAT_FPS, moving: () => !reducedMotion(), draw, el: cv });
    const ro = new ResizeObserver(() => loop.redraw(true));
    ro.observe(cv);
    return () => {
      loop.stop();
      ro.disconnect();
    };
  }, [dark, start, airBack]);

  return (
    <div aria-hidden data-dot-backdrop data-snow data-enter={enter ? "" : undefined} className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      {/* its own layer: the entrance (styles.css) ends the outer one at full strength */}
      <div className={cn("absolute inset-0", !ground && "snow-sky")} style={{ opacity: soft }}>
        <canvas ref={landRef} className={cn("absolute inset-0 block size-full", ground && "opacity-40")} />
        {!ground && <canvas ref={airRef} className="absolute inset-0 block size-full" />}
      </div>
    </div>
  );
}
