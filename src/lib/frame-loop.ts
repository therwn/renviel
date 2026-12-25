// One way for a canvas to move (2026-12-09: a background was measured at
// 40–60 ms of script per frame, ~1 core at 20 fps, and kept going behind
// other windows; the update card's hills ran for days at the bottom of the
// list). A loop draws a frame only when someone can see it move:
//
// - it plays at most `fps` frames a second, fewer when a frame is slow to
//   draw (at most a fifth of the page's time: `BUDGET`), each one asked for with a timer
//   and drawn in the next animation frame (no requestAnimationFrame spinning
//   at the display's 60 / 120 Hz to skip most of them);
// - it plays only while the window is in front (lib/window-front.ts), the
//   page isn't hidden, the canvas is on screen (IntersectionObserver) and
//   `moving()` says so (the caller folds reduced motion and still pictures
//   in; a change of reduced motion is followed here);
// - otherwise it draws nothing, except one frame when `redraw()` asks (a
//   resize, a theme, a setting): a still picture is drawn once, then only
//   again on such a change. A frame asked for while nobody can see it is drawn
//   when it can be seen again. `redraw(true)` draws in the next animation
//   frame, past the rate (a new size: the old bitmap would show stretched).
import { onMotionChange } from "./appearance";
import { isFront, watchFront } from "./window-front";

export interface FrameLoopOptions {
  /** frames a second at most while it plays */
  fps: number;
  /** whether it moves now; false = no loop, a frame per `redraw()` only */
  moving: () => boolean;
  /** draws one frame (`now` = the animation frame's time, ms) */
  draw: (now: number) => void;
  /** the element that must be on screen for it to play or draw */
  el?: Element | null;
  /** it plays on screen even with another window in front while this says
   *  so (a short motion that must end: the update's dots gathering) */
  behind?: () => boolean;
}

export interface FrameLoop {
  /** draw one frame again soon (at most `fps` a second; when it can be seen);
   *  `now`: in the next animation frame, whatever the rate (a resize) */
  redraw(now?: boolean): void;
  /** look again at whether it should play (after `moving()` changed) */
  sync(): void;
  /** stop for good */
  stop(): void;
}

/** a frame is asked for this long before it is due: the animation frame
 *  that draws it comes up to one display refresh later */
const EARLY_MS = 8;
/** a playing loop spends at most a fifth of the page's time drawing: a frame
 *  that takes 15 ms comes every 75 ms (2026-12-09: a full window's picture
 *  took 5–17 ms to work out at 1440×900; a 5K screen takes ~4× that) */
export const BUDGET = 5;

export function frameLoop(o: FrameLoopOptions): FrameLoop {
  const every = 1000 / Math.max(1, o.fps);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let raf = 0;
  /** a frame is owed: the first one, or something changed */
  let dirty = true;
  let onScreen = true;
  let stopped = false;
  /** when the last frame was drawn */
  let lastDrawn = -Infinity;

  const hidden = () => typeof document !== "undefined" && document.hidden;
  const canSee = () => onScreen && !hidden();
  const playing = () => canSee() && o.moving() && (isFront() || !!o.behind?.());
  /** how long a frame takes to draw, smoothed */
  let cost = 0;
  /** how long until the next frame may be drawn: never more than `fps`, and
   *  a frame that is slow to draw waits `BUDGET` times its cost, so a big
   *  window or a slow machine plays fewer frames, not more of a core */
  const dueIn = () => lastDrawn + Math.max(every, cost * BUDGET) - performance.now() - EARLY_MS;

  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
  const ask = () => {
    timer = null;
    if (!raf) raf = requestAnimationFrame(frame);
  };
  const schedule = (wait: number) => {
    if (stopped || raf || timer !== null) return;
    if (wait <= 0) ask();
    else timer = setTimeout(ask, wait);
  };

  function frame(now: number) {
    raf = 0;
    if (stopped) return;
    const play = playing();
    // nobody can see it: the frame waits (sync asks again when they can)
    if (!canSee() || (!play && !dirty)) return;
    dirty = false;
    lastDrawn = now;
    const t0 = performance.now();
    o.draw(now);
    const took = performance.now() - t0;
    cost = cost ? cost * 0.8 + took * 0.2 : took;
    if (play) schedule(dueIn());
  }

  /** play, draw the one frame that is owed, or wait without a timer */
  function sync() {
    if (stopped) return;
    if (playing() || (dirty && canSee())) schedule(dueIn());
    else cancel();
  }

  const redraw = (now = false) => {
    dirty = true;
    if (!now || stopped || !canSee()) return sync();
    // the waiting timer gives way to the next animation frame
    if (timer !== null) clearTimeout(timer);
    ask();
  };

  const offFront = watchFront(sync);
  const offMotion = typeof document !== "undefined" ? onMotionChange(() => redraw()) : () => {};
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", sync);
  let io: IntersectionObserver | null = null;
  if (o.el && typeof IntersectionObserver !== "undefined") {
    io = new IntersectionObserver((entries) => {
      const e = entries[entries.length - 1];
      if (!e) return;
      onScreen = e.isIntersecting;
      sync();
    });
    io.observe(o.el);
  }
  // the first frame
  sync();

  return {
    redraw,
    sync,
    stop() {
      stopped = true;
      cancel();
      offFront();
      offMotion();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", sync);
      io?.disconnect();
    },
  };
}
