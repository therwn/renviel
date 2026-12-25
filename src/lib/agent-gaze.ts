// The helper agents see the cursor (owner, 2026-11-27, approved draft with
// a 100px field): around each face a small
// field of view; a cursor inside it is followed by the eyes, one that was
// asleep wakes, pointing at the face makes it glad. Left alone a face goes
// back to watching nothing, dozes and falls asleep. One pointer listener for
// every face on screen, measured only on a frame the pointer moved in; the
// faces set their own transforms (AgentAvatar.tsx), React renders only when a
// mood changes.

/** the field of view of a 56px face, in CSS px (owner: 100) */
export const GAZE_FIELD = 100;

/** a face's field: a bit smaller for a small face, a bit bigger for a big one */
export const gazeField = (size: number, base = GAZE_FIELD) => Math.round(base * (0.45 + (0.55 * size) / 56));

/** how far the eyes travel (in the face's 24-unit box) and the body leans */
const EYE_X = 1.8;
const EYE_Y = 1.3;
const LEAN = 5;

/** Where the eyes look and how the body leans for a cursor `dx, dy` px from
 *  the face's centre: toward it, up to the travel, less when it is right on
 *  the face; `near` (0…1) widens the eyes as it comes closer. */
export function gazeOffset(dx: number, dy: number, size: number, field = gazeField(size)): { x: number; y: number; lean: number; near: number } {
  const d = Math.max(1, Math.hypot(dx, dy));
  const k = Math.min(1, d / (size * 0.9));
  return {
    x: (dx / d) * EYE_X * k,
    y: (dy / d) * EYE_Y * k,
    lean: Math.max(-LEAN, Math.min(LEAN, (dx / field) * 6)),
    near: Math.max(0, Math.min(1, 1 - d / field)),
  };
}

export type Mood = "awake" | "watch" | "glad" | "drowsy" | "sleep";

/** left alone for `ms`: watching → awake (4 s) → drowsy (8 s) → asleep (14 s) */
export const MOOD_AFTER = { awake: 4000, drowsy: 8000, sleep: 14_000 } as const;
export function moodAfter(ms: number): Mood {
  return ms >= MOOD_AFTER.sleep ? "sleep" : ms >= MOOD_AFTER.drowsy ? "drowsy" : ms >= MOOD_AFTER.awake ? "awake" : "watch";
}

export interface Gaze {
  /** the cursor from the face's centre, px */
  dx: number;
  dy: number;
  /** inside the field of view */
  inside: boolean;
  /** on the face itself */
  over: boolean;
}

interface Watcher {
  el: Element;
  size: number;
  /** null: no cursor (it left the window, or a touch screen) */
  onGaze: (g: Gaze | null) => void;
}

const watchers = new Set<Watcher>();
let pointer: { x: number; y: number } | null = null;
let raf = 0;

function frame() {
  raf = 0;
  for (const w of watchers) {
    if (!pointer) {
      w.onGaze(null);
      continue;
    }
    const r = w.el.getBoundingClientRect();
    if (!r.width) continue;
    const dx = pointer.x - (r.left + r.width / 2);
    const dy = pointer.y - (r.top + r.height / 2);
    const d = Math.hypot(dx, dy);
    w.onGaze({ dx, dy, inside: d <= gazeField(w.size), over: d <= r.width * 0.5 });
  }
}
const schedule = () => {
  if (!raf) raf = requestAnimationFrame(frame);
};
function onMove(e: PointerEvent) {
  // a finger has no hover: nothing to follow
  if (e.pointerType === "touch") return;
  pointer = { x: e.clientX, y: e.clientY };
  schedule();
}
function onLeave() {
  pointer = null;
  schedule();
}

/** Follow the pointer for one face until the returned function is called. */
export function watchPointer(el: Element, size: number, onGaze: (g: Gaze | null) => void): () => void {
  const w: Watcher = { el, size, onGaze };
  watchers.add(w);
  if (watchers.size === 1 && typeof window !== "undefined") {
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
  }
  // a face that mounts under a resting cursor looks at it at once
  if (pointer) schedule();
  return () => {
    watchers.delete(w);
    if (!watchers.size && typeof window !== "undefined") {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }
  };
}

/** for tests: how many faces are being followed now */
export const watcherCount = () => watchers.size;
