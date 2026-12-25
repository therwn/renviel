// The picture viewer's arithmetic (components/PictureViewer.tsx), DOM-free:
// how large a picture shows, and where a zoomed one may be moved to.
// A zoom of 1 = one of the picture's pixels per CSS pixel.

export interface Size {
  w: number;
  h: number;
}

/** `z` null = the whole picture in view, following the window's size;
 *  `x`/`y` = how far the picture's centre is from the stage's */
export interface View {
  z: number | null;
  x: number;
  y: number;
}

export const FIT: View = { z: null, x: 0, y: 0 };
/** One step of the + and − buttons. */
export const ZOOM_STEP = 1.4;

/** The zoom at which all of it shows in `room`: its own size at most. */
export function fitZoom(pic: Size, room: Size): number {
  if (!(pic.w > 0) || !(pic.h > 0)) return 1;
  return Math.max(0.01, Math.min(1, room.w / pic.w, room.h / pic.h));
}

/** The largest zoom: four times its size, or what fills the stage when the
 *  picture is tiny. */
export function maxZoom(pic: Size, room: Size): number {
  if (!(pic.w > 0) || !(pic.h > 0)) return 4;
  return Math.max(4, Math.min(room.w / pic.w, room.h / pic.h));
}

/** A picture larger than the stage can be moved until its edge is `EDGE`
 *  inside; one that fits stays in the middle. */
const EDGE = 16;
export function keepInside(v: View, pic: Size, stage: Size, fit: number): View {
  // the window grew past the zoom: the fit again, or "zoom out" enlarged it
  if (v.z === null || v.z <= fit * 1.001) return FIT;
  const hold = (at: number, size: number, room: number) => {
    if (size <= room) return 0;
    const max = (size - room) / 2 + EDGE;
    return Math.max(-max, Math.min(max, at));
  };
  return { z: v.z, x: hold(v.x, pic.w * v.z, stage.w), y: hold(v.y, pic.h * v.z, stage.h) };
}

/** `v` at zoom `z`, with the point under `at` (from the stage's centre)
 *  staying where it is. At the fitting size or below it: the fit. */
export function zoomTo(v: View, z: number, fit: number, max: number, at = { x: 0, y: 0 }): View {
  const old = v.z ?? fit;
  const next = Math.min(max, z);
  if (!Number.isFinite(next) || next <= fit * 1.001) return FIT;
  const k = next / old;
  return { z: next, x: at.x - (at.x - v.x) * k, y: at.y - (at.y - v.y) * k };
}

/** What a wheel event multiplies the zoom by. A pinch comes as ctrl + wheel
 *  with small steps; a mouse's own notch with Ctrl held is ~100, so there the
 *  step is capped at what the plain notch does. */
export function wheelFactor(dy: number, ctrl: boolean): number {
  return Math.exp(ctrl ? Math.max(-0.25, Math.min(0.25, -dy * 0.01)) : -dy * 0.0025);
}

/** The percentage button and a double click: the fit and the picture's own
 *  size in turn (twice its size when all of it already shows at 100%). */
export function toggled(v: View, fit: number): number {
  return v.z !== null ? 0 : fit < 1 ? 1 : 2;
}

/** A file name for "Save": the description's first words, else "picture".
 *  The copy's own name is a hash. */
export function saveName(alt: string | undefined, path: string): string {
  const ext = /\.(png|jpg|gif|webp)$/i.exec(path)?.[1].toLowerCase() ?? "png";
  const words = (alt ?? "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .split(" ")
    .slice(0, 10)
    .join("-")
    .toLowerCase();
  const stem = [...words].slice(0, 60).join("").replace(/-+$/, "");
  // Windows keeps a few device names for itself
  return `${!stem || /^(con|prn|aux|nul|com\d|lpt\d)$/.test(stem) ? "picture" : stem}.${ext}`;
}
